import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, DragEvent, PointerEvent as ReactPointerEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { desktopApi, isDesktopRuntime } from "./services/desktop-api";
import { claimAiOps } from "../../ai-edit/AiEditPanel";
import { emitAiActivity } from "../../ai-edit/reactive";
import type { TranscriptResult } from "./services/desktop-api";
import type { useTranscription } from "./features/transcription/useTranscription";
import type { MediaAsset } from "./shared/types";
import { defaultDuration, clipDuration, clipEnd, timeLabel } from "./features/timeline/model";
import type { TimelineClip, TimelineGroup, TrimDrag, ClipMoveDrag, MotionTrimDrag } from "./features/timeline/model";
import { imageOverlayEntranceState } from "./features/image-overlays/model";
import type { ImageOverlay } from "./features/image-overlays/model";
import { createTimelineClip, duplicateTimelineClip, groupMembersFor, memberKeyForClip, memberKeyForMotion, reorderVisualClips, splitTimelineClipAt } from "./features/timeline/operations";
import TimelineClipItem from "./features/timeline/TimelineClipItem";
import { motionPreviewState, textFitScale, captionSemanticGroups, captionWordsForKaraoke } from "./features/motion-graphics/model";
import { TIKTOK_SAFE_AREA, isOutsideTikTokSafeArea, fitFontSizeToSafeBox } from "./features/motion-graphics/safe-area";
import type { MotionGraphic } from "./features/motion-graphics/model";
import { mergeMotionLayers, splitMotionLayers } from "./features/motion-graphics/collection";
import { parseSuperJsonCues, sceneSpecToMotionGraphics, sceneTemplateToMotionGraphics } from "./features/motion-graphics/super-json-import";
import { buildIHubSuperJson } from "./features/motion-graphics/super-json-export";
import { lucideIconLibrary, lucideIconNames, lucideIconPickerNames } from "./features/motion-graphics/icon-library";
import type { LucideIconName } from "./features/motion-graphics/icon-library";
import { adjustCaptionsForClipTrim, captionStyleFrom, duplicateCaption, mergeCaptionJobUpdate, mergeCaptions, shiftCaptionsForClipMove, splitCaption } from "./features/motion-graphics/caption-editing";
import { normalizeStoredClips, normalizeStoredGroups, normalizeStoredMotion, normalizeStoredOverlays, normalizeStoredSession, parseTtkTimelinePayload, serializeTtkTimeline } from "./features/timeline/persistence";
import type { TtkTimelineState } from "./features/timeline/persistence";
import { captionBackgroundRgba } from "./features/motion-graphics/caption-style";
import { createMotionElement, createNeonArrowElement, createTrimUnderlineElement, motionElementLabel, normalizeStoredMotionElements, MOTION_ELEMENT_LABELS } from "./features/motion-graphics/elements";
import type { MotionElement, MotionElementKind } from "./features/motion-graphics/elements";
import { createIhubLearningSequence, createIhubPreset, IHUB_PRESET_LABELS } from "./features/motion-graphics/framelab-presets";
import type { IhubPresetId } from "./features/motion-graphics/framelab-presets";
import { createFramelabStyle, FRAMELAB_STYLES } from "./features/motion-graphics/framelab-styles";
import type { FramelabStyleId } from "./features/motion-graphics/framelab-styles";
import EditorStylePanel from "./features/motion-graphics/EditorStylePanel";
import Animation25dPanel from "./features/motion-graphics/Animation25dPanel";
import RigPreview from "./features/motion-graphics/RigPreview";
import CenaLabPanel from "../../cenalab/CenaLabPanel";
import AnimationArea from "../../animation/AnimationArea";
import { animationModeById, animationStorageKey, type AnimationMode } from "../../animation/catalog";
import { DEFAULT_DEPTH_25D } from "./features/motion-graphics/depth-2-5d";
import { normalizeRigTag } from "./features/motion-graphics/rig";
import { anim25dPreset, applyAnim25d, deriveOnsetMarkers, syncElementsToOnsets } from "./features/motion-graphics/animation-2-5d";
import type { Anim25dConfig } from "./features/motion-graphics/animation-2-5d";
import { createEditorPanelElements, editorPanelCaptionStyle, withoutEditorPanelElements } from "./features/motion-graphics/editor-panel";
import type { EditorPanelIdentity, EditorPanelStyleId } from "./features/motion-graphics/editor-panel";
import ElementPreview from "./features/motion-graphics/ElementPreview";
import ElementProperties from "./features/motion-graphics/ElementProperties";
import KeyframeProperties from "./features/motion-graphics/KeyframeProperties";
import EffectProperties from "./features/motion-graphics/EffectProperties";
import ColorGradeProperties from "./features/motion-graphics/ColorGradeProperties";
import ParentProperties from "./features/motion-graphics/ParentProperties";
import ExpressionProperties from "./features/motion-graphics/ExpressionProperties";
import { sliceEnvelopeForExport, summarizeExpressions } from "./features/motion-graphics/expressions";
import type { AudioEnvelope, LayerExpression } from "./features/motion-graphics/expressions";
import { decodeAudioEnvelope, pulseAssetIds, pulseEnvelopeFor } from "./features/motion-graphics/audio-envelope";
import { inverseTransformVectorPx, normalizeParentLinks, nullParentsById, resolveParentTransform, resolveTransform } from "./features/motion-graphics/parenting";
import { effectsToCss, summarizeEffects } from "./features/motion-graphics/effects";
import { colorGradeToCss, summarizeColorGrade } from "./features/motion-graphics/color-grade";
import { summarizeVectorShape } from "./features/motion-graphics/shapes";
import { normalizeBackground } from "./features/motion-graphics/backgrounds";
import { hasAnyKeyframes, summarizeKeyframes } from "./features/motion-graphics/keyframes";
import { buildExportTimelinePayload } from "./features/export/payload";
import { buildTimelineComposition } from "../../hyperframes/timeline-composition";
import { VIDEO_FORMATS, lessonChaptersText, type VideoFormat } from "./features/video-format";
import { fetchHyperframesStatus, renderHyperframesAndWait, withTimeout } from "../../hyperframes/hyperframes";
import { createPrecompFromLayers, createPrecompInstance, expandPrecompInstances, normalizeStoredPrecompInstances, normalizeStoredPrecomps, summarizePrecomp, summarizePrecompInstance } from "./features/motion-graphics/precomp";
import type { PrecompDefinition, PrecompInstance } from "./features/motion-graphics/precomp";
import { applyAiEditOps, extractAiEditImportPaths } from "./features/ai-edit/ops";
import { transcriptToCaptions } from "./features/motion-graphics/transcript-import";
import { useGlobalSounds } from "./features/sounds/useGlobalSounds";
import SubtitleTimingAdjuster, { type SubtitleTimingCue } from "../../media/SubtitleTimingAdjuster";
export { supportedLucideIconNames } from "./features/motion-graphics/icon-library";

import { AudioLines, Film, Plus, Play, Pause, Trash2, Scissors, Copy, SkipBack, SkipForward, Volume2, VolumeX, Music2, Type, WandSparkles, MousePointer2, ChevronLeft, ChevronRight, Download, LoaderCircle, PanelsTopLeft, FileJson, Upload, Eye, Search, Image, ShieldCheck, Captions, Layers, Clock3, Undo2, Redo2, Shapes, Sparkles, Bot } from "lucide-react";
import { SCENE_TEMPLATES, buildTemplateScene, createSceneSpecFromMotion, validateSceneSpec } from "./shared/scene-spec";

type CaptionGlobalStyle = Required<Pick<MotionGraphic, "fontFamily" | "fontSize" | "fontWeight" | "textAlign" | "x" | "y" | "captionWidth" | "captionBackgroundColor" | "captionBackgroundOpacity" | "captionPaddingEm" | "color" | "accent" | "captionMode">>;
const DEFAULT_CAPTION_GLOBAL_STYLE: CaptionGlobalStyle = { fontFamily: "Arial", fontSize: 48, fontWeight: 900, textAlign: "center", x: 50, y: 82, captionWidth: 90, captionBackgroundColor: "#000000", captionBackgroundOpacity: 0.76, captionPaddingEm: 0.32, color: "#ffffff", accent: "#65d6c0", captionMode: "karaoke" };

type Props = { projectId: string; format?: VideoFormat; assets: MediaAsset[]; onAddMedia: () => void; onAssetsImported?: (imported: MediaAsset[]) => void; onStartTranscription?: (assetId: string | undefined, context: { clipId: string; timelineStartMs: number; sourceStartMs: number; sourceEndMs: number }) => void; transcription: ReturnType<typeof useTranscription> };
// Presets iHub (framelab-presets.ts) expostos na UI: rótulo da biblioteca,
// descrição curta aqui. Ordem = fluxo do vídeo de learning (hang out).
const ihubPresetButtons: { id: IhubPresetId; hint: string }[] = [
  { id: "hook", hint: "Pergunta de abertura no playhead" },
  { id: "repara-aqui", hint: "Selo lime no topo da safe area" },
  { id: "caption-card", hint: "EN em destaque + PT, y 74" },
  { id: "meaning", hint: "Significado completo, sem emendar" },
  { id: "connected-speech", hint: "Forma falada emendada" },
  { id: "new-example", hint: "Frase nova de outro contexto" },
  { id: "final-question", hint: "Pergunta pra comentar" },
  { id: "progress", hint: "Barra laranja, vídeo inteiro" },
  { id: "three-orb", hint: "Fundo 3D atrás de tudo" },
  { id: "three-particles", hint: "Fundo 3D atrás de tudo" },
  { id: "three-wave", hint: "Fundo 3D atrás de tudo" },
  { id: "three-rings", hint: "Fundo 3D atrás de tudo" },
];
const motionPresets = [{id:"none",label:"Sem animação",sound:"none"},{id:"pop",label:"Pop Impact",sound:"pop"},{id:"slide",label:"Slide + Whoosh",sound:"whoosh"},{id:"zoom",label:"Zoom + Impact",sound:"impact"},{id:"typewriter",label:"Typewriter",sound:"click"},{id:"impact",label:"Big Impact",sound:"impact"},{id:"words",label:"Palavra por palavra",sound:"pop"},{id:"letters",label:"Letra por letra",sound:"pop"},{id:"words-slide",label:"Palavras deslizando",sound:"whoosh"}] as const;







export default function EditorWorkspace({ projectId, format = VIDEO_FORMATS.vertical, assets, onAddMedia, onAssetsImported, onStartTranscription, transcription }: Props) {
  const isLesson = format.id === "youtube-lesson";
  const transcriptionTranslationInput = useRef<HTMLInputElement | null>(null);
  const storageKey = `ttk-creator:timeline:${projectId}`;
  const sessionKey = `ttk-creator:session:${projectId}`;
  // Set only after the backend/local load for this project finished. Every
  // persistence effect is gated on it so an empty initial state can never
  // overwrite the stored timeline before the load completes.
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
  const timelineLoaded = loadedProjectId === projectId;
  const [persistenceWarning, setPersistenceWarning] = useState("");
  const backendSaveFailuresRef = useRef(0);
  const backendBrokenRef = useRef(false);
  const [clips, setClips] = useState<TimelineClip[]>([]);
  const groupKey = "ttk-creator:groups:" + projectId;
  const [groups, setGroups] = useState<TimelineGroup[]>([]);
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  // Text layers and captions are persisted independently. The merged list is only
  // a timeline/rendering view, never the source of truth for either domain.
  const motionKey = "ttk-creator:motion:" + projectId;
  const textLayersKey = "ttk-creator:text-layers:" + projectId;
  const captionsKey = "ttk-creator:captions:" + projectId;
  const motionOrderKey = "ttk-creator:motion-order:" + projectId;
  const [textLayers, setTextLayers] = useState<MotionGraphic[]>([]);
  const [captions, setCaptions] = useState<MotionGraphic[]>([]);
  const captionGlobalStyleKey = "ttk-creator:caption-global-style:" + projectId;
  const [captionGlobalStyle, setCaptionGlobalStyle] = useState<CaptionGlobalStyle>({ ...DEFAULT_CAPTION_GLOBAL_STYLE, x: format.caption.x, y: format.caption.y, captionWidth: format.caption.widthPct, fontSize: format.caption.fontSize });
  const captionGlobalStyleRef = useRef<CaptionGlobalStyle>(captionGlobalStyle);
  captionGlobalStyleRef.current = captionGlobalStyle;
  const [motionOrder, setMotionOrder] = useState<string[]>([]);
  const motion = useMemo(
    () => mergeMotionLayers(textLayers, captions, motionOrder),
    [textLayers, captions, motionOrder],
  );
  // Pointer-driven edits can fire several times before React commits a render.
  // Keep the latest merged snapshot synchronously so consecutive moves never
  // rebuild the collections from a stale render and drop a caption.
  const motionRef = useRef<MotionGraphic[]>(motion);
  motionRef.current = motion;
  const setMotion = useCallback((updater: MotionGraphic[] | ((current: MotionGraphic[]) => MotionGraphic[])) => {
    const next = typeof updater === "function" ? updater(motionRef.current) : updater;
    motionRef.current = next;
    const separated = splitMotionLayers(next);
    setTextLayers(separated.textLayers);
    setCaptions(separated.captions);
    setMotionOrder(next.map(item => item.id));
  }, []);
  function appendTextLayers(items: MotionGraphic[]) {
    if (!items.length) return;
    setMotion(current => [...current, ...items]);
  }
  function appendCaptions(items: MotionGraphic[]) {
    if (!items.length) return;
    const styledItems = items.map(item => ({ ...item, ...captionGlobalStyleRef.current }));
    setMotion(current => [...current, ...styledItems]);
  }

  function updateGlobalCaptionStyle(patch: Partial<CaptionGlobalStyle>) {
    const next = { ...captionGlobalStyleRef.current, ...patch };
    captionGlobalStyleRef.current = next;
    setCaptionGlobalStyle(next);
    setMotion(current => current.map(item => item.isCaption ? { ...item, ...next } : item));
  }

  useEffect(() => {
    if (!timelineLoaded) return;
    try { window.localStorage.setItem(captionGlobalStyleKey, JSON.stringify(captionGlobalStyle)); } catch { /* cache only */ }
  }, [captionGlobalStyleKey, captionGlobalStyle, timelineLoaded]);
  const overlayKey = `ttk-creator:image-overlays:${projectId}`;
  const [imageOverlays,setImageOverlays]=useState<ImageOverlay[]>([]);
  const elementKey = `ttk-creator:motion-elements:${projectId}`;
  const [motionElements, setMotionElements] = useState<MotionElement[]>([]);
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  // Pré-composições (precomp.ts): definições reutilizáveis + instâncias na
  // timeline; preview/export renderizam pela expansão das instâncias.
  const precompKey = `ttk-creator:precomps:${projectId}`;
  const precompInstanceKey = `ttk-creator:precomp-instances:${projectId}`;
  const [precomps, setPrecomps] = useState<PrecompDefinition[]>([]);
  const [precompInstances, setPrecompInstances] = useState<PrecompInstance[]>([]);
  const [selectedPrecompInstanceId, setSelectedPrecompInstanceId] = useState<string | null>(null);
  const [markedPrecompLayers, setMarkedPrecompLayers] = useState<string[]>([]);
  const [precompName, setPrecompName] = useState("");
  const [precompMessage, setPrecompMessage] = useState("");
  const [selectedOverlayId,setSelectedOverlayId]=useState<string|null>(null);
  // Envelopes de amplitude do pulse-audio (expressions.ts), por asset:
  // decodificados do arquivo via WebAudio sob demanda e reutilizados no
  // preview e no export. Falha de decode = sem envelope (pulso 0).
  const [audioEnvelopes, setAudioEnvelopes] = useState<Record<string, AudioEnvelope>>({});
  const audioEnvelopeFailedRef = useRef<Set<string>>(new Set());
  const overlayDrag=useRef<{id:string;mode:"move"|"resize";startX:number;startY:number;x:number;y:number;width:number;height:number;ratio:number}|null>(null);
  const overlayTimelineDragRef=useRef<MotionTrimDrag|null>(null);
  const overlayTimelineDidMoveRef=useRef(false);

  const transcriptionJobSnapshotRef = useRef<{ clipId: string; byCueId: Map<string, MotionGraphic> } | null>(null);
  const transcriptionBusy = transcription.transcriptionBusy;
  const transcriptionContextClipId = transcription.transcriptionContext?.clipId;
  const prevTranscriptionBusyRef = useRef(false);
  useEffect(() => {
    const started = transcriptionBusy && !prevTranscriptionBusyRef.current;
    prevTranscriptionBusyRef.current = transcriptionBusy;
    if (!started || !transcriptionContextClipId) return;
    const byCueId = new Map<string, MotionGraphic>();
    for (const item of motionRef.current) {
      if (item.isCaption && item.sourceClipId === transcriptionContextClipId && item.captionSourceCueId) {
        byCueId.set(item.captionSourceCueId, item);
      }
    }
    transcriptionJobSnapshotRef.current = { clipId: transcriptionContextClipId, byCueId };
  }, [transcriptionBusy, transcriptionContextClipId]);

  useEffect(() => {
    const onTranscript = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string; result: TranscriptResult; translations?: Array<{ id: string; text: string }>; context?: { clipId: string; timelineStartMs: number; sourceStartMs: number; sourceEndMs: number } }>).detail;
      if (!detail || detail.projectId !== projectId) return;
      const created = transcriptToCaptions(detail.result, detail.context, undefined, detail.translations ?? []);
      if (!created.length) {
        setSceneSpecMessage("A transcrição não retornou trechos válidos. As legendas existentes foram preservadas.");
        return;
      }
      const clipId = detail.context?.clipId;
      if (!clipId) {
        appendCaptions(created);
        setSelectedMotionId(created[0]?.id ?? null);
        setPlayheadMs(created[0].startMs);
        setActiveTool("captions");
        setSceneSpecMessage("Transcrição adicionada à faixa exclusiva: " + created.length + " legendas.");
        return;
      }
      const existingForClip = motionRef.current.filter(item => item.isCaption && item.sourceClipId === clipId && item.captionSourceCueId);
      const firstCueId = created[0]?.captionSourceCueId;
      const existingFirstId = (firstCueId
        ? existingForClip.find(item => item.captionSourceCueId === firstCueId)?.id
        : undefined) ?? existingForClip[0]?.id;
      const jobSnapshot = transcriptionJobSnapshotRef.current?.clipId === clipId
        ? transcriptionJobSnapshotRef.current.byCueId
        : null;
      transcriptionJobSnapshotRef.current = null;
      setMotion(current => {
        const existing = current.filter(item => item.isCaption && item.sourceClipId === clipId && item.captionSourceCueId);
        const unused = [...existing];
        const reconciled: MotionGraphic[] = created.flatMap((incoming, index): MotionGraphic[] => {
          const exactIndex = unused.findIndex(item => item.captionSourceCueId === incoming.captionSourceCueId);
          const matchIndex = exactIndex >= 0 ? exactIndex : (unused.length ? Math.min(index, unused.length - 1) : -1);
          const match = matchIndex >= 0 ? unused.splice(matchIndex, 1)[0] : undefined;
          if (!match) {
            // The cue existed when the job started but was deleted while it
            // ran: do not resurrect it.
            if (jobSnapshot && incoming.captionSourceCueId && jobSnapshot.has(incoming.captionSourceCueId)) return [];
            return [{ ...incoming, ...captionGlobalStyleRef.current }];
          }
          const base = incoming.captionSourceCueId ? jobSnapshot?.get(incoming.captionSourceCueId) : undefined;
          const merged = mergeCaptionJobUpdate(match, base, incoming);
          return [{
            ...merged,
            sourceClipId: clipId,
            captionSourceCueId: incoming.captionSourceCueId,
            captionSourceLanguage: incoming.captionSourceLanguage,
          }];
        });
        // Reprocessing replaces the generated caption set for this exact clip
        // instance. Existing IDs and visual styling survive reconciliation.
        return [
          ...current.filter(item => !(item.isCaption && item.sourceClipId === clipId && item.captionSourceCueId)),
          ...reconciled,
        ];
      });
      setSelectedMotionId(existingFirstId ?? created[0]?.id ?? null);
      if (created.length) setPlayheadMs(created[0].startMs);
      setActiveTool("captions");
      setSceneSpecMessage((existingForClip.length ? "Transcrição atualizada" : "Transcrição adicionada") + " na faixa exclusiva: " + created.length + " legendas. Revise o texto e os tempos antes de exportar.");
    };
    window.addEventListener("framelab:transcription-ready", onTranscript);
    const onTranscriptUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; result: TranscriptResult; translations?: Array<{ id: string; text: string }>; context?: { clipId: string; timelineStartMs: number; sourceStartMs: number; sourceEndMs: number }; baseResult?: TranscriptResult; baseTranslations?: Array<{ id: string; text: string }> }>).detail;
      if (!detail || detail.projectId !== projectId || !detail.context) return;
      const refreshed = transcriptToCaptions(detail.result, detail.context, () => "", detail.translations ?? []);
      const bySourceCue = new Map(refreshed.map(item => [item.captionSourceCueId, item]));
      // Async jobs carry the snapshot from when they started; fields edited
      // locally since then are preserved instead of overwritten.
      const baseBySourceCue = detail.baseResult
        ? new Map(transcriptToCaptions(detail.baseResult, detail.context, () => "", detail.baseTranslations ?? [])
            .map(item => [item.captionSourceCueId, item]))
        : null;
      setMotion(current => current.map(item => {
        if (!item.isCaption || item.sourceClipId !== detail.context!.clipId || !item.captionSourceCueId) return item;
        const update = bySourceCue.get(item.captionSourceCueId);
        if (!update) return item;
        return mergeCaptionJobUpdate(item, baseBySourceCue?.get(item.captionSourceCueId), update);
      }));
    };
    window.addEventListener("framelab:transcription-update", onTranscriptUpdate);
    return () => {
      window.removeEventListener("framelab:transcription-update", onTranscriptUpdate);
      window.removeEventListener("framelab:transcription-ready", onTranscript);
    };
  }, [projectId]);

  const [selectedMotionId, setSelectedMotionId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<"media" | "audio" | "text" | "captions" | "effects" | "templates" | "ai">("media");
  const [appliedAnimationModeId, setAppliedAnimationModeId] = useState<string | null>(() => { try { return localStorage.getItem(animationStorageKey(projectId)); } catch { return null; } });
  const [sceneSpecMessage, setSceneSpecMessage] = useState("");
  // Modo "Editar como IA": LIGADO POR PADRÃO ao abrir (preferência
  // persistida por contexto); watcher do ai-edit.json + status no painel.
  const [aiEditOn, setAiEditOnState] = useState(() => {
    try { return localStorage.getItem("nova-ai-edit:ttk") !== "off"; } catch { return true; }
  });
  const setAiEditOn = (value: boolean | ((current: boolean) => boolean)) => {
    setAiEditOnState(current => {
      const next = typeof value === "function" ? value(current) : value;
      try { localStorage.setItem("nova-ai-edit:ttk", next ? "on" : "off"); } catch { /* segue */ }
      return next;
    });
  };
  const [aiEditPaths, setAiEditPaths] = useState<{ editPath: string; statePath: string } | null>(null);
  const [aiEditStatus, setAiEditStatus] = useState(() => {
    try { return localStorage.getItem("nova-ai-edit:ttk") === "off" ? "Desligado." : "Ligando o watcher…"; }
    catch { return "Ligando o watcher…"; }
  });
  const [aiEditDetailsOpen, setAiEditDetailsOpen] = useState(false);
  // Snapshots síncronos para o handler assíncrono do modo IA (importação de
  // mídia pode demorar; aplicar sobre o estado mais recente, não o do render).
  const clipsRef = useRef<TimelineClip[]>(clips);
  clipsRef.current = clips;
  const assetsRef = useRef<MediaAsset[]>(assets);
  assetsRef.current = assets;
  const motionElementsRef = useRef<MotionElement[]>(motionElements);
  motionElementsRef.current = motionElements;
  const imageOverlaysRef = useRef<ImageOverlay[]>(imageOverlays);
  imageOverlaysRef.current = imageOverlays;
  const precompsRef = useRef<PrecompDefinition[]>(precomps);
  precompsRef.current = precomps;
  const precompInstancesRef = useRef<PrecompInstance[]>(precompInstances);
  precompInstancesRef.current = precompInstances;
  const onAssetsImportedRef = useRef(onAssetsImported);
  onAssetsImportedRef.current = onAssetsImported;
  const [timingAdjusterOpen, setTimingAdjusterOpen] = useState(false);
  const [iconSearch, setIconSearch] = useState("");
  const [selectedTransition, setSelectedTransition] = useState<TimelineClip["transitionType"] | null>(null);
  const [timelineZoom, setTimelineZoom] = useState(100);
  const lastMotionSounds = useRef<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  // Keep the real media duration independently from the editable clip end.
  // Local imports do not have duration metadata until the browser loads them.
  const [mediaDurations, setMediaDurations] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem(`ttk-creator:media-durations:${projectId}`) || "{}"); } catch { return {}; } });
  useEffect(() => { try { localStorage.setItem(`ttk-creator:media-durations:${projectId}`, JSON.stringify(mediaDurations)); } catch { /* cache apenas */ } }, [mediaDurations, projectId]);
  const measureAsset = (assetId: string, seconds: number) => { const ms = Math.round(seconds * 1000); if (Number.isFinite(ms) && ms > 0) setMediaDurations(current => current[assetId] === ms ? current : { ...current, [assetId]: ms }); };
  const [loadError, setLoadError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportMessage, setExportMessage] = useState("");
  const [hfPreviewHtml, setHfPreviewHtml] = useState<string | null>(null);
  const storageBrokenRef = useRef(false);
  function safeStore(key: string, value: string) {
    if (storageBrokenRef.current) return;
    try { window.localStorage.setItem(key, value); }
    catch { setExportMessage("Não foi possível salvar automaticamente (armazenamento local cheio). Exporte o vídeo/JSON para não perder o trabalho."); }
  }
  const [playing, setPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [timelineInsertAtMs, setTimelineInsertAtMs] = useState<number | null>(null);
  const [previewTick, setPreviewTick] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const [previewScale, setPreviewScale] = useState(420 / format.height);
  // Guia de área segura do TikTok: ligado por padrão (21/12/2026),
  // preferência persistida; só preview, nunca entra no export.
  const [safeAreaGuide, setSafeAreaGuide] = useState(() => { try { return localStorage.getItem("nova-tiktok-safe-area") !== "off"; } catch { return true; } });
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const motionSoundPlayers = useRef<Record<string, HTMLAudioElement>>({});
  const lastTickRef = useRef(0);
  const trimDragRef = useRef<TrimDrag | null>(null);
  const trimCaptionBaseRef = useRef<{ clip: TimelineClip; motion: MotionGraphic[] } | null>(null);
  const clipMoveDragRef = useRef<ClipMoveDrag | null>(null);
  const motionTrimDragRef = useRef<MotionTrimDrag | null>(null);
  const motionTimelineDidMoveRef = useRef(false);

  // Preview = canvas do formato escalado (vertical 1080×1920 ou aula
  // longa 1920×1080). Fontes usam os mesmos px do export, só escalados.
  useEffect(() => {
    const node = previewFrameRef.current;
    if (!node) return;
    const updateScale = () => setPreviewScale(node.clientHeight / format.height);
    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(node);
    return () => observer.disconnect();
  }, [format.height]);

  // ---- Timeline persistence -------------------------------------------------
  // Backend (load_ttk_timeline/save_ttk_timeline) is the source of truth;
  // the legacy localStorage keys remain as cache/fallback and as the
  // migration source for projects saved before the backend existed.
  function readLocalTimeline(): { state: TtkTimelineState; hadLocalData: boolean } {
    const get = (key: string) => window.localStorage.getItem(key);
    const timelineRaw = get(storageKey);
    const groupsRaw = get(groupKey);
    const textRaw = get(textLayersKey);
    const captionsRaw = get(captionsKey);
    const orderRaw = get(motionOrderKey);
    const legacyRaw = get(motionKey);
    const overlayRaw = get(overlayKey);
    const elementRaw = get(elementKey);
    const precompRaw = get(precompKey);
    const precompInstanceRaw = get(precompInstanceKey);
    const sessionRaw = get(sessionKey);
    const styleRaw = get(captionGlobalStyleKey);
    const hadLocalData = [timelineRaw, textRaw, captionsRaw, legacyRaw, overlayRaw, elementRaw, precompRaw, precompInstanceRaw]
      .some(raw => raw !== null && raw !== "[]" && raw !== "");
    const storedText = textRaw ? JSON.parse(textRaw) : [];
    const storedCaptions = captionsRaw ? JSON.parse(captionsRaw) : [];
    const legacy = legacyRaw ? JSON.parse(legacyRaw) : [];
    const separated = [...(Array.isArray(storedText) ? storedText : []), ...(Array.isArray(storedCaptions) ? storedCaptions : [])];
    // The first split release could create empty separated stores while the old
    // combined store still contained the user's layers. Recover that data once,
    // then remove the legacy key so deleted layers are never resurrected.
    const migrateLegacy = orderRaw === null && Array.isArray(legacy) && legacy.length > 0;
    const source = (textRaw !== null || captionsRaw !== null)
      ? (migrateLegacy ? [...legacy, ...separated] : separated)
      : (Array.isArray(legacy) ? legacy : []);
    const normalized = normalizeStoredMotion(source);
    if (migrateLegacy) window.localStorage.removeItem(motionKey);
    const savedOrder = orderRaw ? JSON.parse(orderRaw) : null;
    let captionGlobalStyle: Record<string, unknown> | null = null;
    try { captionGlobalStyle = styleRaw ? JSON.parse(styleRaw) : null; } catch { captionGlobalStyle = null; }
    return {
      hadLocalData,
      state: {
        clips: normalizeStoredClips(timelineRaw ? JSON.parse(timelineRaw) : []),
        groups: normalizeStoredGroups(groupsRaw ? JSON.parse(groupsRaw) : []),
        textLayers: normalized.filter(item => !item.isCaption),
        captions: normalized.filter(item => !!item.isCaption),
        motionOrder: Array.isArray(savedOrder)
          ? savedOrder.filter((id: unknown) => typeof id === "string")
          : normalized.map(item => item.id),
        imageOverlays: normalizeStoredOverlays(overlayRaw ? JSON.parse(overlayRaw) : []),
        motionElements: normalizeStoredMotionElements(elementRaw ? JSON.parse(elementRaw) : []),
        precomps: normalizeStoredPrecomps(precompRaw ? JSON.parse(precompRaw) : []),
        precompInstances: normalizeStoredPrecompInstances(
          precompInstanceRaw ? JSON.parse(precompInstanceRaw) : [],
          normalizeStoredPrecomps(precompRaw ? JSON.parse(precompRaw) : []),
        ),
        captionGlobalStyle,
        session: normalizeStoredSession(sessionRaw ? JSON.parse(sessionRaw) : null),
      },
    };
  }

  function applyTimelineState(state: TtkTimelineState) {
    setClips(state.clips);
    setGroups(state.groups);
    // Pai inválido/ciclo cai na leitura (parenting.ts), qualquer que seja
    // a origem do estado (backend ou cache local).
    setTextLayers(normalizeParentLinks(state.textLayers, state.motionElements));
    setCaptions(state.captions);
    setMotionOrder(state.motionOrder);
    setImageOverlays(normalizeParentLinks(state.imageOverlays, state.motionElements));
    setMotionElements(state.motionElements);
    setPrecomps(state.precomps);
    setPrecompInstances(state.precompInstances);
    setSelectedPrecompInstanceId(null);
    setMarkedPrecompLayers([]);
    setSelectedOverlayId(null);
    setSelectedMembers([]);
    const style = { ...DEFAULT_CAPTION_GLOBAL_STYLE, ...(state.captionGlobalStyle ?? {}) } as CaptionGlobalStyle;
    captionGlobalStyleRef.current = style;
    setCaptionGlobalStyle(style);
    const session = state.session;
    setPlayheadMs(session?.playheadMs ?? 0);
    setTimelineZoom(session?.timelineZoom ?? 100);
    setActiveTool(session && ["media", "audio", "text", "captions", "effects", "templates", "ai"].includes(session.activeTool)
      ? session.activeTool as "media" | "audio" | "text" | "captions" | "effects" | "templates" | "ai"
      : "media");
    setSelectedId(session?.selectedId ?? null);
    setSelectedMotionId(session?.selectedMotionId ?? null);
    setSelectedElementId(session?.selectedElementId ?? null);
  }

  useEffect(() => {
    let cancelled = false;
    backendBrokenRef.current = false;
    storageBrokenRef.current = false;
    backendSaveFailuresRef.current = 0;
    setPersistenceWarning("");
    resetHistory();
    void (async () => {
      let local: { state: TtkTimelineState; hadLocalData: boolean } | null = null;
      const readLocal = () => {
        if (!local) {
          try { local = readLocalTimeline(); }
          catch {
            // Dado salvo corrompido: não sobrescrever com vazio — preservar o
            // original para recuperação manual e pausar o salvamento.
            storageBrokenRef.current = true;
            setExportMessage("Os dados salvos deste projeto estão corrompidos e não foram carregados. O salvamento automático foi pausado para não apagar o original.");
            local = { hadLocalData: false, state: { clips: [], groups: [], textLayers: [], captions: [], motionOrder: [], imageOverlays: [], motionElements: [], precomps: [], precompInstances: [], captionGlobalStyle: null, session: null } };
          }
        }
        return local;
      };
      try {
        if (!isDesktopRuntime) {
          if (!cancelled) applyTimelineState(readLocal().state);
          return;
        }
        let payload: string | null = null;
        let loadFailed = false;
        try {
          payload = await Promise.race([
            desktopApi.loadTtkTimeline(projectId),
            new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), 5000)),
          ]);
        } catch { loadFailed = true; }
        if (cancelled) return;
        if (payload !== null && !loadFailed) {
          const parsed = parseTtkTimelinePayload(payload);
          if (parsed) {
            applyTimelineState(parsed);
          } else {
            // Corrupt backend payload: fall back to the local cache and stop
            // backend saves so the original is preserved for recovery.
            backendBrokenRef.current = true;
            applyTimelineState(readLocal().state);
            setPersistenceWarning("Os dados da timeline no aplicativo estão corrompidos; usando a cópia local e pausando o salvamento no aplicativo para preservar o original.");
          }
          return;
        }
        // Nothing in the backend yet (or it could not be read): use the
        // localStorage cache and migrate it to the backend.
        const { state, hadLocalData } = readLocal();
        applyTimelineState(state);
        if (!loadFailed && hadLocalData && !storageBrokenRef.current) {
          try {
            await desktopApi.saveTtkTimeline(projectId, serializeTtkTimeline(state));
          } catch {
            backendSaveFailuresRef.current += 1;
          }
        }
      } finally {
        if (!cancelled) setLoadedProjectId(projectId);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // localStorage cache/fallback writes (kept in sync after load).
  useEffect(() => {
    if (!timelineLoaded) return;
    safeStore(storageKey, JSON.stringify(clips));
    safeStore(groupKey, JSON.stringify(groups));
  }, [storageKey, groupKey, clips, groups, timelineLoaded]);
  useEffect(() => {
    if (!timelineLoaded) return;
    safeStore(textLayersKey, JSON.stringify(textLayers));
    safeStore(captionsKey, JSON.stringify(captions));
    safeStore(motionOrderKey, JSON.stringify(motionOrder));
  }, [textLayersKey, captionsKey, motionOrderKey, textLayers, captions, motionOrder, timelineLoaded]);
  useEffect(() => {
    if (timelineLoaded) safeStore(overlayKey, JSON.stringify(imageOverlays));
  }, [overlayKey, imageOverlays, timelineLoaded]);
  useEffect(() => {
    if (timelineLoaded) safeStore(elementKey, JSON.stringify(motionElements));
  }, [elementKey, motionElements, timelineLoaded]);
  useEffect(() => {
    if (!timelineLoaded) return;
    safeStore(precompKey, JSON.stringify(precomps));
    safeStore(precompInstanceKey, JSON.stringify(precompInstances));
  }, [precompKey, precompInstanceKey, precomps, precompInstances, timelineLoaded]);
  const lastSessionSaveAt = useRef(0);
  useEffect(() => {
    if (!timelineLoaded) return;
    const now = Date.now();
    if (playing && now - lastSessionSaveAt.current < 5000) return;
    const session = { playheadMs, timelineZoom, activeTool, selectedId, selectedMotionId, selectedElementId, savedAt: now };
    safeStore(sessionKey, JSON.stringify(session));
    lastSessionSaveAt.current = now;
  }, [sessionKey, timelineLoaded, playheadMs, timelineZoom, activeTool, selectedId, selectedMotionId, selectedElementId, playing]);

  // Debounced autosave to the backend. The localStorage cache above is
  // written immediately, so a failing backend never loses the edit; warn
  // discreetly only after repeated failures.
  useEffect(() => {
    // Durante o playback o playhead muda 25x/s e só resetava o debounce
    // (o autosave nunca disparava tocando). Ao pausar, o efeito roda de novo
    // e salva com a posição final.
    if (!timelineLoaded || !isDesktopRuntime || playing) return;
    const timer = window.setTimeout(() => {
      if (storageBrokenRef.current || backendBrokenRef.current) return;
      const payload = serializeTtkTimeline({
        clips, groups, textLayers, captions, motionOrder, imageOverlays, motionElements,
        precomps, precompInstances,
        captionGlobalStyle: captionGlobalStyle as unknown as Record<string, unknown>,
        session: { playheadMs, timelineZoom, activeTool, selectedId, selectedMotionId, selectedElementId },
      });
      void desktopApi.saveTtkTimeline(projectId, payload).then(() => {
        if (backendSaveFailuresRef.current > 0) {
          backendSaveFailuresRef.current = 0;
          setPersistenceWarning("");
        }
      }).catch(() => {
        backendSaveFailuresRef.current += 1;
        if (backendSaveFailuresRef.current >= 3) {
          setPersistenceWarning("Não foi possível salvar a timeline no aplicativo. As alterações estão guardadas na cópia local deste computador.");
        }
      });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [timelineLoaded, projectId, playing, clips, groups, textLayers, captions, motionOrder, imageOverlays, motionElements, precomps, precompInstances, captionGlobalStyle, playheadMs, timelineZoom, activeTool, selectedId, selectedMotionId, selectedElementId]);

  // ---- Undo/redo ------------------------------------------------------------
  // Snapshots of the editable timeline state (clips, groups, text layers,
  // captions, overlays, caption style). Session/selection/playhead are not
  // part of the history. Commits are debounced so a drag registers a single
  // entry; drag-end handlers flush immediately.
  const historySnapshot = useMemo(() => JSON.stringify({
    clips, groups, textLayers, captions, motionOrder, imageOverlays, motionElements,
    precomps, precompInstances, captionGlobalStyle,
  }), [clips, groups, textLayers, captions, motionOrder, imageOverlays, motionElements, precomps, precompInstances, captionGlobalStyle]);
  const historySnapshotRef = useRef(historySnapshot);
  historySnapshotRef.current = historySnapshot;
  const historyPastRef = useRef<string[]>([]);
  const historyFutureRef = useRef<string[]>([]);
  const historyLastCommittedRef = useRef<string | null>(null);
  const historyTimerRef = useRef<number | null>(null);
  const [, setHistoryVersion] = useState(0);
  const canUndo = historyPastRef.current.length > 0
    || (historyLastCommittedRef.current !== null && historySnapshot !== historyLastCommittedRef.current);
  const canRedo = historyFutureRef.current.length > 0;

  function resetHistory() {
    historyPastRef.current = [];
    historyFutureRef.current = [];
    historyLastCommittedRef.current = null;
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = null;
    setHistoryVersion(version => version + 1);
  }

  function commitHistory(current: string) {
    const last = historyLastCommittedRef.current;
    if (last === null) { historyLastCommittedRef.current = current; return; }
    if (current === last) return;
    historyPastRef.current = [...historyPastRef.current.slice(-49), last];
    historyFutureRef.current = [];
    historyLastCommittedRef.current = current;
    setHistoryVersion(version => version + 1);
  }

  function flushHistory() {
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = null;
    if (timelineLoaded) commitHistory(historySnapshotRef.current);
  }

  useEffect(() => {
    if (!timelineLoaded) return;
    if (historyLastCommittedRef.current === null) {
      historyLastCommittedRef.current = historySnapshot;
      return;
    }
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null;
      commitHistory(historySnapshotRef.current);
    }, 500);
    return () => {
      if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historySnapshot, timelineLoaded]);

  function applyHistorySnapshot(snapshot: string) {
    const parsed = JSON.parse(snapshot) as {
      clips: TimelineClip[]; groups: TimelineGroup[]; textLayers: MotionGraphic[];
      captions: MotionGraphic[]; motionOrder: string[]; imageOverlays: ImageOverlay[];
      motionElements?: MotionElement[];
      precomps?: PrecompDefinition[];
      precompInstances?: PrecompInstance[];
      captionGlobalStyle: CaptionGlobalStyle;
    };
    historyLastCommittedRef.current = snapshot;
    setClips(parsed.clips);
    setGroups(parsed.groups);
    setTextLayers(parsed.textLayers);
    setCaptions(parsed.captions);
    setMotionOrder(parsed.motionOrder);
    setImageOverlays(parsed.imageOverlays);
    setMotionElements(parsed.motionElements ?? []);
    setPrecomps(parsed.precomps ?? []);
    setPrecompInstances(parsed.precompInstances ?? []);
    captionGlobalStyleRef.current = parsed.captionGlobalStyle;
    setCaptionGlobalStyle(parsed.captionGlobalStyle);
    setHistoryVersion(version => version + 1);
  }

  function undoHistory() {
    if (!timelineLoaded) return;
    flushHistory();
    const previous = historyPastRef.current[historyPastRef.current.length - 1];
    if (previous === undefined) return;
    historyPastRef.current = historyPastRef.current.slice(0, -1);
    historyFutureRef.current = [...historyFutureRef.current, historyLastCommittedRef.current ?? historySnapshotRef.current];
    applyHistorySnapshot(previous);
  }

  function redoHistory() {
    if (!timelineLoaded) return;
    flushHistory();
    const next = historyFutureRef.current[historyFutureRef.current.length - 1];
    if (next === undefined) return;
    historyFutureRef.current = historyFutureRef.current.slice(0, -1);
    historyPastRef.current = [...historyPastRef.current.slice(-49), historyLastCommittedRef.current ?? historySnapshotRef.current];
    applyHistorySnapshot(next);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const isUndo = key === "z" && !event.shiftKey;
      const isRedo = (key === "z" && event.shiftKey) || key === "y";
      if (!isUndo && !isRedo) return;
      // Keep native text undo inside fields.
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      event.preventDefault();
      if (isUndo) undoHistory(); else redoHistory();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineLoaded]);

  const {
    globalSounds, soundUrls, newSoundName, setNewSoundName,
    soundBusy, soundMessage, setSoundMessage, importGlobalSound, removeGlobalSound,
  } = useGlobalSounds({ setMotion });

  useEffect(() => {
    let cancelled = false;
    async function loadUrls() {
      const missing = assets.filter(asset => mediaUrls[asset.id] === undefined);
      if (!missing.length) return;
      const entries = await Promise.all(missing.map(async asset => {
        try { return [asset.id, convertFileSrc(await desktopApi.getAssetPath(projectId, asset.id))] as const; }
        catch { return [asset.id, ""] as const; }
      }));
      if (!cancelled) setMediaUrls(current => ({ ...current, ...Object.fromEntries(entries) }));
    }
    void loadUrls();
    return () => { cancelled = true; };
  }, [assets, projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pré-composições: preview consome a expansão (precomp.ts) junto das
  // camadas soltas — mesmo caminho de render, ids derivados estáveis.
  const expandedPrecomps = useMemo(
    () => expandPrecompInstances(precomps, precompInstances),
    [precomps, precompInstances],
  );
  const precompInstanceEndMs = (instance: PrecompInstance) =>
    instance.startMs + (precomps.find(item => item.id === instance.precompId)?.durationMs ?? 0);
  const timelineContentEndMs = Math.max(clips.reduce((max, clip) => Math.max(max, clipEnd(clip)), 0), motion.reduce((max, item) => Math.max(max, item.endMs), 0), imageOverlays.filter(item=>item.id!==selectedOverlayId).reduce((max,item)=>Math.max(max,item.endMs),0), motionElements.filter(item=>item.kind!=="progress-bar"&&item.kind!=="null").reduce((max,item)=>Math.max(max,item.endMs),0), precompInstances.reduce((max, item) => Math.max(max, precompInstanceEndMs(item)), 0));
  const totalDuration = Math.max(timelineContentEndMs, imageOverlays.reduce((max,item)=>Math.max(max,item.endMs),0));
  // Expressões (expressions.ts): listas de todas as camadas que podem
  // pulsar com o áudio, p/ saber quais envelopes decodificar.
  const allExpressionLists: Array<LayerExpression[] | undefined> = [
    ...textLayers.map(item => item.expressions),
    ...motionElements.map(item => item.expressions),
    ...precompInstances.map(item => item.expressions),
    ...precomps.flatMap(definition => definition.layers.map(layer =>
      layer.type === "precomp" ? layer.instance.expressions
        : layer.type === "image" ? undefined
        : layer.layer.expressions)),
  ];
  const pulseAssetsKey = pulseAssetIds(allExpressionLists, clips, assets).join(",");
  useEffect(() => {
    const needed = pulseAssetsKey ? pulseAssetsKey.split(",") : [];
    for (const assetId of needed) {
      const url = mediaUrls[assetId];
      if (!url || audioEnvelopes[assetId]
        || audioEnvelopeFailedRef.current.has(assetId)) continue;
      audioEnvelopeFailedRef.current.add(assetId); // evita decode duplicado
      decodeAudioEnvelope(url)
        .then(envelope => {
          audioEnvelopeFailedRef.current.delete(assetId);
          setAudioEnvelopes(current => ({ ...current, [assetId]: envelope }));
        })
        .catch(() => undefined); // fica marcado: pulso 0 (fallback)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulseAssetsKey, mediaUrls]);
  const envelopeForOwner = (ownerStartMs: number) =>
    (expression: Extract<LayerExpression, { type: "pulse-audio" }>) =>
      pulseEnvelopeFor(expression, ownerStartMs, clips, assets, audioEnvelopes);
  const audioClipOptions = clips.flatMap(clip => {
    const asset = assets.find(item => item.id === clip.assetId);
    return asset && asset.kind !== "image"
      ? [{ id: clip.id, label: `${asset.name} · ${timeLabel(clip.timelineStartMs)}` }]
      : [];
  });
  const selectedOverlay=!selectedId&&!selectedMotionId?(imageOverlays.find(item=>item.id===selectedOverlayId)??null):null;
  const activeOverlays=[...imageOverlays, ...expandedPrecomps.overlays].filter(item=>item.visible!==false&&playheadMs>=item.startMs&&playheadMs<item.endMs);
  const selectedMotion = motion.find(item => item.id === selectedMotionId) ?? null;
  const selectedElement = motionElements.find(item => item.id === selectedElementId) ?? null;
  const previewElements = [...motionElements, ...expandedPrecomps.elements];
  const nullParents = nullParentsById(previewElements);
  const activeMotion = [
    ...motion.filter(item => !item.isCaption && item.visible!==false && playheadMs >= item.startMs && playheadMs < item.endMs),
    ...expandedPrecomps.texts.filter(item => item.visible!==false && playheadMs >= item.startMs && playheadMs < item.endMs),
  ];
  const activeCaptions = captions.filter(item => item.visible!==false && playheadMs >= item.startMs && playheadMs < item.endMs);
  // Keep the selected layer visible while editing, even when its timing is adjusted.
  if (!playing && selectedMotion && selectedMotion.visible !== false) {
    if (selectedMotion.isCaption && !activeCaptions.some(item => item.id === selectedMotion.id)) activeCaptions.push(selectedMotion);
    if (!selectedMotion.isCaption && !activeMotion.some(item => item.id === selectedMotion.id)) activeMotion.push(selectedMotion);
  }
  // Captions are rendered from their own source collection, not from the merged
  // text/caption view. This keeps preview rendering independent from layer ordering.
  const previewMotion = [...activeMotion, ...activeCaptions];
  // Do not silently fall back to the first clip: that leaves stale video controls
  // visible after the user clears the selection or selects a different layer type.
  const selectedClip = selectedId ? clips.find(clip => clip.id === selectedId) ?? null : null;
  const selectedAsset = selectedClip ? assets.find(asset => asset.id === selectedClip.assetId) ?? null : null;
  const selectedCaptionClip = selectedMotion?.isCaption && selectedMotion.sourceClipId
    ? clips.find(clip => clip.id === selectedMotion.sourceClipId) ?? null
    : null;
  const contextClip = transcription.transcriptionContext
    ? clips.find(clip => clip.id === transcription.transcriptionContext?.clipId) ?? null
    : null;
  // Explicit clip selection wins; otherwise a selected caption restores its
  // source clip, then the current transcription context is used as a fallback.
  const transcriptionTargetClip = selectedClip ?? selectedCaptionClip ?? contextClip;
  const transcriptionTargetAsset = transcriptionTargetClip
    ? assets.find(asset => asset.id === transcriptionTargetClip.assetId) ?? null
    : null;

  useEffect(() => {
    if (activeTool !== "captions") return;
    const targetClip = transcriptionTargetClip;
    if (!targetClip) {
      if (transcription.transcriptionContext && !clips.some(clip => clip.id === transcription.transcriptionContext?.clipId)) {
        transcription.openTranscriptionForClip(undefined, null);
      }
      return;
    }
    const context = {
      clipId: targetClip.id,
      timelineStartMs: targetClip.timelineStartMs,
      sourceStartMs: targetClip.sourceStartMs,
      sourceEndMs: targetClip.sourceEndMs,
    };
    const sameContext = transcription.transcriptionContext?.clipId === targetClip.id;
    if (transcription.transcriptionBusy) return;

    const existing = captions
      .filter(item => item.isCaption && item.sourceClipId === targetClip.id && item.captionSourceCueId)
      .sort((a, b) => a.startMs - b.startMs);
    if (existing.length) {
      // A fresh ASR result is still being reviewed. Never replace it with the
      // older timeline snapshot before the user commits the refresh.
      if (sameContext && transcription.transcriptionResult && !transcription.transcriptionInserted) return;
      const cues = existing.map(item => ({
        id: item.captionSourceCueId!,
        text: (item.captionEnglish || item.text || "").trim(),
        startMs: Math.max(context.sourceStartMs, context.sourceStartMs + item.startMs - context.timelineStartMs),
        endMs: Math.min(context.sourceEndMs, context.sourceStartMs + item.endMs - context.timelineStartMs),
        words: (item.captionWords ?? []).map(word => ({
          text: word.text,
          startMs: context.sourceStartMs + word.startMs - context.timelineStartMs,
          endMs: context.sourceStartMs + word.endMs - context.timelineStartMs,
        })),
      })).filter(cue => cue.text && cue.endMs > cue.startMs);
      if (!cues.length) return;
      const translations = existing
        .filter(item => (item.captionTranslation || "").trim())
        .map(item => ({ id: item.captionSourceCueId!, translation: item.captionTranslation! }));
      const current = transcription.transcriptionResult;
      const timelineIsCurrent = sameContext
        && transcription.transcriptionInserted
        && !!current
        && current.cues.length === cues.length
        && current.cues.every((cue, index) =>
          cue.id === cues[index].id
          && cue.text === cues[index].text
          && Math.abs(cue.startMs - cues[index].startMs) < 2
          && Math.abs(cue.endMs - cues[index].endMs) < 2
        )
        && transcription.transcriptionTranslations.length === translations.length
        && translations.every(item => transcription.transcriptionTranslations.some(saved => saved.id === item.id && saved.translation === item.translation));
      if (!timelineIsCurrent) {
        const result: TranscriptResult = {
          engine: "timeline",
          model: "existing-captions",
          language: existing[0].captionSourceLanguage || "auto",
          durationMs: Math.max(0, context.sourceEndMs - context.sourceStartMs),
          cues,
        };
        transcription.loadExistingTranscript(result, context, translations, targetClip.assetId);
      }
      return;
    }

    // If the last generated caption was deleted, discard its stale transcript
    // but keep the selected clip ready for a new transcription.
    if (!sameContext || (transcription.transcriptionResult && transcription.transcriptionInserted)) {
      transcription.openTranscriptionForClip(targetClip.assetId, context);
    }
  }, [
    activeTool,
    transcriptionTargetClip?.id,
    transcriptionTargetClip?.assetId,
    transcriptionTargetClip?.timelineStartMs,
    transcriptionTargetClip?.sourceStartMs,
    transcriptionTargetClip?.sourceEndMs,
    captions,
    clips,
    transcription.transcriptionContext?.clipId,
    transcription.transcriptionResult,
    transcription.transcriptionTranslations,
    transcription.transcriptionInserted,
    transcription.transcriptionBusy,
  ]);

  const visualClips = useMemo(() => clips.filter(clip => assets.find(asset => asset.id === clip.assetId)?.kind !== "audio"), [clips, assets]);
  const audioClips = useMemo(() => clips.filter(clip => assets.find(asset => asset.id === clip.assetId)?.kind === "audio"), [clips, assets]);
  const activeVisualClip = visualClips.find(clip => playheadMs >= clip.timelineStartMs && playheadMs < clipEnd(clip)) ?? null;
  const activeVisualAsset = activeVisualClip ? assets.find(asset => asset.id === activeVisualClip.assetId) ?? null : null;
  const timingTargetClip = selectedMotion?.isCaption
    ? (selectedMotion.sourceClipId ? selectedCaptionClip : activeVisualClip)
    : null;
  const timingTargetAsset = timingTargetClip ? assets.find(asset => asset.id === timingTargetClip.assetId) ?? null : null;
  const timingTargetUrl = timingTargetAsset ? mediaUrls[timingTargetAsset.id] : undefined;
  const timingTargetCues = timingTargetClip
    ? (selectedMotion?.sourceClipId
      ? captions.filter(item => item.isCaption && item.sourceClipId === timingTargetClip.id)
      : (selectedMotion ? [selectedMotion] : [])).sort((a, b) => a.startMs - b.startMs)
    : [];

  const visualProgress = activeVisualClip ? Math.max(0, Math.min(1, (playheadMs - activeVisualClip.timelineStartMs) / Math.max(1, clipDuration(activeVisualClip)))) : 0;
  // A clip without an explicitly configured transition must be fully visible.
  // Applying an implicit fade-black here can leave the preview image invisible
  // while its separate audio lane continues playing.
  const transitionType = activeVisualClip?.transitionType;
  const transitionDuration = activeVisualClip?.transitionMs ?? 500;
  const hasVisualTransition = !!activeVisualClip && !!transitionType;
  const transitionProgress = hasVisualTransition && transitionDuration > 0
    ? Math.max(0, Math.min(1, (playheadMs - activeVisualClip!.timelineStartMs) / transitionDuration))
    : 1;
  const previewOpacity = hasVisualTransition && transitionType === "fade-black" ? transitionProgress : 1;
  const transitionWhiteOpacity = hasVisualTransition && (transitionType === "fade-white" || transitionType === "flash") ? 1 - transitionProgress : 0;
  const cameraMotion = activeVisualClip?.cameraMotion ?? "none";
  const cameraTransform = cameraMotion === "zoom-in" ? `scale(${1 + visualProgress * 0.16})` : cameraMotion === "zoom-out" ? `scale(${1.16 - visualProgress * 0.16})` : cameraMotion === "pan-left" ? `scale(1.12) translateX(${-visualProgress * 7}%)` : cameraMotion === "pan-right" ? `scale(1.12) translateX(${visualProgress * 7}%)` : cameraMotion === "pan-up" ? `scale(1.12) translateY(${-visualProgress * 7}%)` : cameraMotion === "pan-down" ? `scale(1.12) translateY(${visualProgress * 7}%)` : "none";
  const previewClip = activeVisualClip ?? selectedClip;
  // Efeitos empilháveis do clipe visual em preview (effects.ts).
  const previewClipEffectsCss = effectsToCss(previewClip?.effects, previewScale);
  // Color grading do clipe visual (color-grade.ts): filter antes dos
  // efeitos, véu frio/vinheta como divs sobre o quadro. LUT só no export.
  const previewClipGradeCss = colorGradeToCss(previewClip?.colorGrade);
  const previewClipFilter = [previewClipGradeCss.filter, previewClipEffectsCss.filter].filter(Boolean).join(" ") || undefined;
  const previewAsset = activeVisualClip ? activeVisualAsset : selectedAsset;
  const previewUrl = previewAsset ? mediaUrls[previewAsset.id] : "";
  const selectedDuration = selectedClip ? clipDuration(selectedClip) : 0;
  const selectedSourceDuration = selectedAsset ? (selectedAsset.kind === "image" ? Math.max(10 * 60 * 1000, selectedClip?.sourceEndMs ?? 0) : Math.max(selectedClip?.sourceDurationMs ?? mediaDurations[selectedAsset.id] ?? defaultDuration(selectedAsset), selectedClip?.sourceEndMs ?? 0)) : 0;
  // Keep the timeline's time-to-pixel scale anchored to the full source duration.
  // If scale followed the trimmed clip end, a 60s clip would visually expand to fill
  // the canvas as soon as it was shortened, making the trim handle impossible to
  // drag back out past the new end.
  const sourceTimelineDuration = clips.reduce((max, clip) => {
    const asset = assets.find(item => item.id === clip.assetId);
    return Math.max(max, asset ? (clip.sourceDurationMs ?? mediaDurations[asset.id] ?? defaultDuration(asset)) : clip.sourceEndMs);
  }, 0);
  const scale = Math.max(totalDuration, sourceTimelineDuration, 10000);
  // Régua memoizada: 1 span por segundo (601 num vídeo de 10min) não precisa
  // ser recriada a cada tick de playback.
  const rulerTicks = useMemo(() => Array.from({length:Math.ceil(scale/1000)+1},(_,second)=>second).map(second=><span key={second} className={second%5===0?"major":""} style={{left:(second*1000/scale*100)+"%"}}>{second%5===0?timeLabel(second*1000):""}</span>), [scale]);

  const stopPlayback = useCallback(() => {
    setPlaying(false);
    videoRef.current?.pause();
    Object.values(audioRefs.current).forEach(node => node?.pause());
    Object.values(motionSoundPlayers.current).forEach(node => { node.pause(); node.currentTime = 0; });
  }, []);

  useEffect(() => () => {
    videoRef.current?.pause();
    Object.values(audioRefs.current).forEach(node => node?.pause());
  }, []);

  // A single timeline clock drives the preview and every audio lane, keeping them aligned.
  useEffect(() => {
    if (playing && totalDuration > 0 && playheadMs >= totalDuration) stopPlayback();
  }, [playing, playheadMs, totalDuration, stopPlayback]);

  useEffect(() => {
    if (!playing) return;
    lastTickRef.current = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const elapsed = now - lastTickRef.current;
      lastTickRef.current = now;
      setPlayheadMs(current => {
        const next = Math.min(totalDuration, current + elapsed);
        const visual = visualClips.find(clip => next >= clip.timelineStartMs && next < clipEnd(clip));
        if (visual) {
          const asset = assets.find(item => item.id === visual.assetId);
          if (asset?.kind === "video" && videoRef.current) {
            const expected = (visual.sourceStartMs + next - visual.timelineStartMs) / 1000;
            // Nunca re-seekar com um seek em andamento: seek a cada tick
            // (40ms) impede o frame de pintar e a prévia fica preta.
            const drift = Math.abs(videoRef.current.currentTime - expected);
            if (!videoRef.current.seeking && drift > 0.35) {
              const limit = Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0 ? videoRef.current.duration - 0.05 : expected;
              videoRef.current.currentTime = Math.max(0, Math.min(expected, limit));
            }
            if (videoRef.current.paused) void videoRef.current.play().catch(() => setLoadError("Não foi possível reproduzir o vídeo."));
          }
        } else {
          videoRef.current?.pause();
        }
        for (const clip of audioClips) {
          const node = audioRefs.current[clip.id];
          if (!node) continue;
          if (next >= clip.timelineStartMs && next < clipEnd(clip)) {
            const expected = (clip.sourceStartMs + next - clip.timelineStartMs) / 1000;
            if (Math.abs(node.currentTime - expected) > 0.22) node.currentTime = expected;
            node.volume = Math.max(0, Math.min(1, clip.volume / 100));
            if (node.paused) void node.play().catch(() => setLoadError("Não foi possível reproduzir o áudio externo."));
          } else if (!node.paused) node.pause();
        }
        return next;
      });
    }, 40);
    return () => window.clearInterval(timer);
  }, [playing, totalDuration, visualClips, audioClips, assets, stopPlayback]);

  useEffect(() => {
    if (!videoRef.current || !previewClip || previewAsset?.kind !== "video") return;
    videoRef.current.volume = Math.max(0, Math.min(1, previewClip.volume / 100));
  }, [previewClip?.id, previewClip?.volume, previewAsset?.id]);

  useEffect(() => {
    if (playing) return;
    const visual = visualClips.find(clip => playheadMs >= clip.timelineStartMs && playheadMs < clipEnd(clip));
    const asset = visual ? assets.find(item => item.id === visual.assetId) : null;
    if (asset?.kind === "video" && videoRef.current) {
      const expected = (visual!.sourceStartMs + playheadMs - visual!.timelineStartMs) / 1000;
      if (!videoRef.current.seeking && Math.abs(videoRef.current.currentTime - expected) > 0.15) {
        const limit = Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0 ? videoRef.current.duration - 0.05 : expected;
        videoRef.current.currentTime = Math.max(0, Math.min(expected, limit));
      }
    }
    for (const clip of audioClips) {
      const node = audioRefs.current[clip.id];
      if (!node) continue;
      node.pause();
      if (playheadMs >= clip.timelineStartMs && playheadMs < clipEnd(clip)) {
        node.currentTime = (clip.sourceStartMs + playheadMs - clip.timelineStartMs) / 1000;
      }
    }
  }, [playheadMs, previewTick, playing, visualClips, audioClips, assets]);

  function exportIHubSuperJson() {
    const payload = buildIHubSuperJson(projectId, captions);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ttk-creator-${projectId}-ihub-super.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setSceneSpecMessage(`Super JSON compatível com iHubEnglish exportado com ${payload.cues.length} legendas.`);
  }


  // HyperFrames real (23/12): a mesma composição HTML/GSAP alimenta o
  // preview (iframe) e o render — preview = export. Sem runtime
  // baixado, cai no export TTK/FFmpeg (fallback documentado).
  async function hyperframesComposition(
    fitToViewport: boolean,
    onProgress?: (message: string) => void,
  ) {
    const usedIds = [...new Set([...clips.map(c => c.assetId), ...imageOverlays.map(o => o.assetId), ...imageOverlays.map(o => o.depth25d?.mapAssetId).filter((id): id is string => !!id)])];
    const assetSrc: Record<string, string> = {};
    const renderAssets: Array<{ sourcePath: string; name: string }> = [];
    let resolved = 0;
    for (const assetId of usedIds) {
      const asset = assets.find(a => a.id === assetId);
      if (!asset) continue;
      // Fase visível (26/12): antes a UI dizia "Renderizando" e ficava
      // em 0% mudo se a resolução de mídia pendurasse aqui.
      onProgress?.(`Preparando composição: resolvendo mídia ${resolved + 1} de ${usedIds.length} (${asset.originalName || asset.name})…`);
      const path = await desktopApi.getAssetPath(projectId, assetId);
      resolved += 1;
      const name = `${assetId}-${asset.originalName || asset.name}`.replace(/[^a-zA-Z0-9._-]/g, "-");
      assetSrc[assetId] = fitToViewport ? convertFileSrc(path) : `assets/${name}`;
      renderAssets.push({ sourcePath: path, name });
    }
    onProgress?.("Preparando composição: montando o HTML da timeline…");
    const expanded = expandPrecompInstances(precomps, precompInstances);
    const html = buildTimelineComposition({
      clips, assets, assetSrc,
      motion: [...motion, ...expanded.texts],
      imageOverlays: [...imageOverlays, ...expanded.overlays],
      motionElements: [...motionElements, ...expanded.elements],
      durationMs: totalDuration,
      format,
      gsapSrc: fitToViewport ? "https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js" : "assets/gsap.min.js",
      fitToViewport,
    });
    return { html, renderAssets };
  }
  async function toggleHyperframesPreview() {
    if (hfPreviewHtml) { setHfPreviewHtml(null); return; }
    stopPlayback();
    try {
      const { html } = await hyperframesComposition(true);
      setHfPreviewHtml(html);
    } catch (error) {
      setExportMessage("Preview HyperFrames falhou: " + String(error));
    }
  }
  async function exportVideo() {
    if (!isDesktopRuntime || exporting) return;
    stopPlayback();
    setExporting(true);
    setExportProgress(0);
    setExportMessage("");
    let unlistenProgress: (() => void) | undefined;
    let unlistenHf: (() => void) | undefined;
    try {
      unlistenProgress = await listen<{ percent: number }>("export-progress", event => {
        setExportProgress(Math.max(0, Math.min(100, event.payload.percent)));
      });
      // HyperFrames não emitia export-progress: a barra ficava em 0% o
      // render inteiro e parecia travado. Mostra a linha atual do CLI.
      unlistenHf = await listen<{ phase: string; message: string }>("hyperframes-progress", event => {
        if (event.payload.phase === "render" && event.payload.message) {
          setExportMessage("Renderizando no HyperFrames: " + event.payload.message);
        }
      });
      await withTimeout(desktopApi.checkFfmpeg(), 30_000, "A verificação do FFmpeg");
      const destination = await save({
        title: "Exportar vídeo",
        defaultPath: "video.mp4",
        filters: [{ name: "Vídeo MP4", extensions: ["mp4"] }],
      });
      if (!destination) {
        setExportMessage("");
        return;
      }
      const hfStatus = await fetchHyperframesStatus();
      if (isLesson && !hfStatus?.installed) {
        // O motor TTK/FFmpeg ainda renderiza só o canvas vertical;
        // exportar a aula longa por ele sairia 9:16 errado. Parar e
        // dizer o caminho, nunca entregar formato trocado em silêncio.
        setExportMessage("Aula longa (16:9) exporta pelo HyperFrames (preview = export). Baixe o runtime em Configurações (~350 MB) e exporte de novo — o motor TTK/FFmpeg ainda é só vertical.");
        return;
      }
      if (hfStatus?.installed) {
        // Watchdog da fase de composição (26/12): teto total além do
        // teto por mídia; erro nomeia a fase e libera o botão Exportar.
        const { html, renderAssets } = await withTimeout(
          hyperframesComposition(false, setExportMessage),
          90_000,
          "A preparação da composição HyperFrames",
        );
        setExportMessage("Composição pronta — renderizando no HyperFrames (preview = export)… progresso na Central de processamento.");
        await renderHyperframesAndWait({
          title: isLesson ? "Export YouTube — Aula longa" : "Export TikTok", html, quality: "delivery", fps: 30,
          assets: renderAssets, destination,
          outputName: destination.split(/[\\/]/).pop() || "video.mp4",
        });
        setExportProgress(100);
        setExportMessage("Vídeo exportado (HyperFrames): " + destination);
        return;
      }
      setExportMessage("HyperFrames ainda não baixado (~350 MB em Configurações) — exportando pelo motor TTK (aproximação do preview).");
      // Pulse-audio: garante os envelopes decodificados antes de montar
      // o payload (o envelope amostrado viaja nele p/ o FFmpeg).
      const exportEnvelopes = { ...audioEnvelopes };
      for (const assetId of pulseAssetIds(allExpressionLists, clips, assets)) {
        if (exportEnvelopes[assetId]) continue;
        try {
          const url = mediaUrls[assetId]
            || convertFileSrc(await desktopApi.getAssetPath(projectId, assetId));
          exportEnvelopes[assetId] = await decodeAudioEnvelope(url);
        } catch { /* sem envelope: pulso 0 no export (fallback) */ }
      }
      setAudioEnvelopes(exportEnvelopes);
      const payload = await buildExportTimelinePayload({
        projectId,
        destination,
        clips,
        assets,
        motion,
        textLayers,
        imageOverlays,
        motionElements,
        precomps,
        precompInstances,
        audioEnvelopeFor: (expression, ownerStartMs, windowStartMs, windowEndMs) => {
          const envelope = pulseEnvelopeFor(
            expression, ownerStartMs, clips, assets, exportEnvelopes,
          );
          return envelope
            ? sliceEnvelopeForExport(
                envelope, windowStartMs, windowEndMs, expression.smoothing,
              )
            : undefined;
        },
      });
      await desktopApi.exportTimeline(payload);
      setExportProgress(100);
      setExportMessage("Vídeo exportado: " + destination);
    } catch (error) {
      setExportMessage("Não foi possível exportar: " + String(error));
    } finally {
      unlistenProgress?.();
      unlistenHf?.();
      setExporting(false);
    }
  }

  async function addImageOverlay(){try{const selected=await open({multiple:false,filters:[{name:"Imagens",extensions:["png","jpg","jpeg","webp","gif"]}]});if(!selected||Array.isArray(selected))return;const imported=await desktopApi.importMediaFiles(projectId,[selected]);const asset=imported.find(item=>item.kind==="image");if(!asset)throw new Error("A mídia selecionada não é uma imagem.");const url=convertFileSrc(await desktopApi.getAssetPath(projectId,asset.id));setMediaUrls(current=>({...current,[asset.id]:url}));const overlay:ImageOverlay={id:crypto.randomUUID(),assetId:asset.id,startMs:playheadMs,endMs:playheadMs+3000,x:50,y:50,width:420,height:420,soundId:"",soundVolume:80,entranceAnimation:"fade",entranceDurationMs:600};setImageOverlays(current=>[...current,overlay]);setSelectedOverlayId(overlay.id);setSelectedMotionId(null);setSelectedId(null);stopPlayback();}catch(error){setExportMessage("Não foi possível adicionar a imagem: "+String(error));}}
  function updateOverlay(id:string,patch:Partial<ImageOverlay>){setImageOverlays(current=>current.map(item=>item.id===id?{...item,...patch}:item));}
  // Seletor da LUT .cube do color grading (caminho guardado na camada;
  // o arquivo é lido pelo Rust na exportação, haldclut).
  async function pickColorGradeLut():Promise<string|null>{try{const selected=await open({multiple:false,filters:[{name:"LUT 3D (.cube)",extensions:["cube"]}]});return typeof selected==="string"?selected:null;}catch{return null;}}
  function moveOverlayLayer(id:string,direction:-1|1){setImageOverlays(current=>{const index=current.findIndex(item=>item.id===id);const next=index+direction;if(index<0||next<0||next>=current.length)return current;const copy=[...current];[copy[index],copy[next]]=[copy[next],copy[index]];return copy;});}
  function moveMotionLayer(id:string,direction:-1|1){setMotion(current=>{const index=current.findIndex(item=>item.id===id);const next=index+direction;if(index<0||next<0||next>=current.length)return current;const copy=[...current];[copy[index],copy[next]]=[copy[next],copy[index]];return copy;});}
  function beginOverlayTimelineTrim(event:ReactPointerEvent<HTMLSpanElement>,item:ImageOverlay,edge:"start"|"end"){
    if(item.locked)return;
    event.preventDefault();event.stopPropagation();event.currentTarget.closest("button")?.setPointerCapture(event.pointerId);overlayTimelineDidMoveRef.current=false;
    overlayTimelineDragRef.current={id:item.id,edge,startX:event.clientX,lastX:event.clientX,startMs:item.startMs,endMs:item.endMs,memberKeys:[item.id],didMove:false};
    setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);
  }
  function beginOverlayTimelineMove(event:ReactPointerEvent<HTMLButtonElement>,item:ImageOverlay){
    if(item.locked||(event.target as HTMLElement).closest(".image-overlay-trim-edge"))return;
    event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);overlayTimelineDidMoveRef.current=false;
    overlayTimelineDragRef.current={id:item.id,edge:"move",startX:event.clientX,lastX:event.clientX,startMs:item.startMs,endMs:item.endMs,memberKeys:[item.id],didMove:false};
    setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);
  }
  function moveOverlayOnTimeline(event:ReactPointerEvent<HTMLElement>){
    const drag=overlayTimelineDragRef.current;if(!drag||!event.currentTarget.hasPointerCapture(event.pointerId))return;
    if (!drag.didMove) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.didMove = true;
      overlayTimelineDidMoveRef.current = true;
      drag.lastX = event.clientX;
      return;
    }
    const rect=event.currentTarget.closest(".timeline-canvas")?.getBoundingClientRect();if(!rect?.width)return;
    if(drag.edge==="move"){
      const delta=(event.clientX-drag.lastX)/rect.width*scale;drag.lastX=event.clientX;
      setImageOverlays(current=>current.map(item=>{if(item.id!==drag.id)return item;const safeDelta=Math.max(-item.startMs,delta);return {...item,startMs:item.startMs+safeDelta,endMs:item.endMs+safeDelta};}));
    }else{
      const delta=(event.clientX-drag.startX)/rect.width*scale;
      if(drag.edge==="start")updateOverlay(drag.id,{startMs:Math.max(0,Math.min(drag.endMs-100,drag.startMs+delta))});
      else updateOverlay(drag.id,{endMs:Math.max(drag.startMs+100,drag.endMs+delta)});
    }
  }
  function endOverlayTimelineDrag(event:ReactPointerEvent<HTMLElement>){
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
    overlayTimelineDragRef.current=null;
    flushHistory();
  }
  function removeOverlay(id:string){setImageOverlays(current=>current.filter(item=>item.id!==id));setSelectedOverlayId(null);}
  function overlayPointerDown(event:ReactPointerEvent<HTMLDivElement>,item:ImageOverlay,mode:"move"|"resize"){if(item.locked)return;event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);overlayDrag.current={id:item.id,mode,startX:event.clientX,startY:event.clientY,x:item.x,y:item.y,width:item.width,height:item.height,ratio:item.width/Math.max(1,item.height)};setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);}
  function overlayPointerMove(event:ReactPointerEvent<HTMLDivElement>){const drag=overlayDrag.current;if(!drag||!event.currentTarget.hasPointerCapture(event.pointerId))return;const rect=previewFrameRef.current?.getBoundingClientRect();if(!rect)return;if(drag.mode==="move"){const overlay=imageOverlaysRef.current.find(item=>item.id===drag.id);const parent=overlay?resolveParentTransform(overlay,nullParentsById(motionElementsRef.current),playheadMs):null;const deltaPx=parent?inverseTransformVectorPx(parent,(event.clientX-drag.startX)/rect.width*format.width,(event.clientY-drag.startY)/rect.height*format.height):{x:(event.clientX-drag.startX)/rect.width*1080,y:(event.clientY-drag.startY)/rect.height*1920};updateOverlay(drag.id,{x:Math.max(0,Math.min(100,drag.x+deltaPx.x/format.width*100)),y:Math.max(0,Math.min(100,drag.y+deltaPx.y/format.height*100))});}else{const dx=(event.clientX-drag.startX)/rect.width*format.width;const dy=(event.clientY-drag.startY)/rect.height*format.height;const delta=Math.abs(dx)>Math.abs(dy*drag.ratio)?dx:dy*drag.ratio;const width=Math.max(60,Math.min(format.width,drag.width+delta));updateOverlay(drag.id,{width,height:width/drag.ratio});}}
  function overlayPointerUp(event:ReactPointerEvent<HTMLDivElement>){overlayDrag.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);flushHistory();}
  function addMotion(preset: MotionGraphic["preset"]) {
    const item: MotionGraphic = { id: crypto.randomUUID(), text: preset === "typewriter" ? "YOUR WORD" : "WATCH", icon: "", fontFamily: "Arial", fontWeight: 900, textAlign: "center", startMs: playheadMs, endMs: playheadMs + 3000, durationMs: 3000, entranceDurationMs: preset === "none" ? 0 : 700, preset, typewriterDurationMs: 1500, color: "#ffffff", accent: "#65d6c0", fontSize: 64, x: 50, y: 50, sound: "none", soundId: "", soundVolume: 80 };
    appendTextLayers([item]); setSelectedMotionId(item.id); stopPlayback();
  }
  function selectElement(item: MotionElement) {
    setSelectedElementId(item.id);
    setSelectedId(null);
    setSelectedMotionId(null);
    setSelectedOverlayId(null);
    setActiveTool("text");
    if (item.kind !== "progress-bar") setPlayheadMs(item.startMs);
    setPreviewTick(value => value + 1);
    stopPlayback();
  }
  function addElement(kind: MotionElementKind) {
    const item = createMotionElement(kind, playheadMs, totalDuration);
    // Fundo animado entra PRIMEIRO na lista (atrás dos outros
    // elementos); os demais entram por cima, como sempre.
    setMotionElements(current => kind === "background" ? [item, ...current] : [...current, item]);
    selectElement(item);
  }
  function addTrimUnderline() {
    const item = createTrimUnderlineElement(playheadMs);
    setMotionElements(current => [...current, item]);
    selectElement(item);
  }
  function addNeonArrow() {
    const item = createNeonArrowElement(playheadMs);
    setMotionElements(current => [...current, item]);
    selectElement(item);
  }
  // Presets iHub (padrão Jokeborg: eixo 43,5, largura 810, safe area).
  // Fundo entra PRIMEIRO na lista (atrás); o resto entra por cima, na
  // ordem da biblioteca. Não move o playhead: fundo/progresso nascem em
  // 0 e puxariam a prévia pro início sem o usuário pedir.
  function insertIhubPresetElements(items: MotionElement[]) {
    if (!items.length) return;
    const backgrounds = items.filter(item => item.kind === "background");
    const rest = items.filter(item => item.kind !== "background");
    setMotionElements(current => [...backgrounds, ...current, ...rest]);
    const focus = rest.find(item => item.kind !== "progress-bar") ?? items[0];
    setSelectedElementId(focus.id);
    setSelectedId(null);
    setSelectedMotionId(null);
    setSelectedOverlayId(null);
    setPreviewTick(value => value + 1);
    stopPlayback();
  }
  function addIhubPreset(id: IhubPresetId) {
    insertIhubPresetElements(createIhubPreset(id, playheadMs, totalDuration));
  }
  function addIhubLearningSequence() {
    insertIhubPresetElements(createIhubLearningSequence(totalDuration));
  }
  // Estilos dos modelos mapeados (framelab-styles.ts): Juliano escolhe
  // o estilo, as regras dele já nascem aplicadas na composição.
  function addFramelabStyle(id: FramelabStyleId) {
    insertIhubPresetElements(createFramelabStyle(id, totalDuration));
  }
  // Painel de estilos: pacote marcado substitui só o pacote anterior;
  // identidade também recolore/liga o karaokê das legendas existentes.
  function applyEditorPanelStyle(styleId: EditorPanelStyleId, identity: EditorPanelIdentity) {
    const items = createEditorPanelElements(styleId, totalDuration, identity);
    const backgrounds = items.filter(item => item.kind === "background");
    const rest = items.filter(item => item.kind !== "background");
    setMotionElements(current => [...backgrounds, ...withoutEditorPanelElements(current), ...rest]);
    updateGlobalCaptionStyle(editorPanelCaptionStyle(identity));
    const focus = rest.find(item => item.kind !== "progress-bar") ?? items[0];
    if (focus) setSelectedElementId(focus.id);
    setSelectedId(null);
    setSelectedMotionId(null);
    setSelectedOverlayId(null);
    setPreviewTick(value => value + 1);
    stopPlayback();
  }
  // Painel Animação 2.5D: marca profundidade/câmera nos elementos;
  // Modo IA sincroniza onsets e refaz só a cena do playhead.
  function applyAnimation25d(config: Anim25dConfig, depthOverrides: Record<string, number>): string {
    setMotionElements(current => applyAnim25d(current, config, undefined, depthOverrides));
    setPreviewTick(value => value + 1);
    stopPlayback();
    const preset = anim25dPreset(config.preset);
    return `${preset.code} ${preset.label} aplicado em ${motionElements.filter(e => e.kind !== "null").length} camada(s) com parallax ${config.camera.parallax.toFixed(2)}.`;
  }
  function applyAnimationMode(mode: AnimationMode): string {
    const preset = anim25dPreset(mode.engine.preset);
    const synced = syncElementsToOnsets(applyAnim25d(motionElements, { preset: mode.engine.preset, camera: preset.camera, aiMode: true }), deriveOnsetMarkers(captions, motionElements));
    setMotionElements(synced.elements);
    const notes: string[] = [`${mode.code} ${mode.name} aplicado`, `preset ${mode.engine.preset}`, `${synced.corrections.length} elemento(s) sincronizado(s) ao onset`];
    if (mode.engine.rigAction) {
      const tag = normalizeRigTag({ character: "rafa", blink: true, cues: [{ startMs: 0, endMs: 6000, action: mode.engine.rigAction, eyes: "centro", brows: "neutra" }] });
      if (tag) { applyRig(tag); notes.push(`rig Rafa “${mode.engine.rigAction}” no playhead`); }
    }
    if (mode.engine.depth) {
      const target = imageOverlays.find(o => o.assetId);
      if (target) { setImageOverlays(current => current.map(o => o.id === target.id ? { ...o, depth25d: { ...DEFAULT_DEPTH_25D } } : o)); notes.push("depth aplicado à primeira imagem"); }
      else notes.push("depth pronto: importe uma imagem e aplique de novo");
    }
    if (mode.engine.cenalab) notes.push("CenaLab abaixo nesta aba");
    try { localStorage.setItem(animationStorageKey(projectId), mode.id); } catch { /* cache */ }
    setAppliedAnimationModeId(mode.id); setPreviewTick(value => value + 1); stopPlayback();
    return notes.join(" · ") + ".";
  }
  // Modo escolhido na Área de Animação abre já aplicado neste projeto.
  useEffect(() => {
    if (!timelineLoaded || !appliedAnimationModeId) return;
    const mode = animationModeById(appliedAnimationModeId);
    if (mode && !motionElements.some(e => e.anim25d?.preset === mode.engine.preset)) applyAnimationMode(mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineLoaded]);
  function applyDepth25d(overlayId: string, tag: import("./features/motion-graphics/depth-2-5d").Depth25dTag | null): string {
    setImageOverlays(current => current.map(o => o.id === overlayId ? { ...o, depth25d: tag ?? undefined } : o));
    setPreviewTick(value => value + 1);
    stopPlayback();
    return tag
      ? `Depth aplicado: mapa ${tag.mapKind}, intensidade ${tag.intensityPx.toFixed(0)}px, caminho ${tag.path}, zoom ${tag.zoom.toFixed(2)}x${tag.invert ? ", invertido" : ""}. Preview = export (mesmo shader).`
      : "Depth removido da imagem; resto da timeline intacto.";
  }
  function applyRig(tag: import("./features/motion-graphics/rig").RigTag | null, overlayId?: string): string {
    setPreviewTick(value => value + 1);
    stopPlayback();
    if (!tag) {
      if (overlayId) setImageOverlays(current => current.map(o => o.id === overlayId ? { ...o, rig: undefined } : o));
      return "Rig removido da camada; resto da timeline intacto.";
    }
    if (overlayId) {
      setImageOverlays(current => current.map(o => o.id === overlayId ? { ...o, rig: tag } : o));
      setSelectedOverlayId(overlayId);
      return `Rig ${tag.character} aplicado na camada (${tag.cues.length} cue(s), troca de assets). Preview = export.`;
    }
    const startMs = Math.round(playheadMs);
    const cueEnd = Math.max(...tag.cues.map(c => c.endMs));
    const id = `rig-${tag.character}-${startMs}`;
    setImageOverlays(current => [...current.filter(o => o.id !== id), {
      id, assetId: "", startMs, endMs: startMs + cueEnd,
      x: 50, y: 58, width: 520, height: 980, soundVolume: 80, rig: tag,
    }]);
    setSelectedOverlayId(id);
    return `Personagem rig ${tag.character} adicionado em ${(startMs / 1000).toFixed(1)}s (${tag.cues.length} cue(s)). Arraste pra posicionar; Modo IA refina com apply_rig.`;
  }
  function syncAnimation25dOnsets(): string {
    const markers = deriveOnsetMarkers(captions, motionElements);
    const { elements, corrections } = syncElementsToOnsets(motionElements, markers);
    if (corrections.length) {
      setMotionElements(elements);
      setPreviewTick(value => value + 1);
    }
    return corrections.length
      ? `Sincronizei ${corrections.length} elemento(s) pro onset da fala: ${corrections.map(c => `“${c.label}” ${(c.fromMs / 1000).toFixed(1)}s → ${(c.toMs / 1000).toFixed(1)}s`).join("; ")}.`
      : `Nada adiantado: ${markers.length} marcador(es) conferidos, elementos já entram no onset.`;
  }
  function redoAnimation25dScene(config: Anim25dConfig): string {
    const sceneStart = Math.max(0, playheadMs - 5000);
    const sceneEnd = playheadMs + 10000;
    setMotionElements(current => applyAnim25d(current, config, { startMs: sceneStart, endMs: sceneEnd }));
    setPreviewTick(value => value + 1);
    stopPlayback();
    return `Cena refeita (${(sceneStart / 1000).toFixed(1)}s–${(sceneEnd / 1000).toFixed(1)}s) com ${anim25dPreset(config.preset).code}; resto da timeline intacto.`;
  }
  function updateElement(id: string, patch: Partial<MotionElement>) {
    setMotionElements(current => current.map(item => {
      if (item.id !== id) return item;
      const next = { ...item, ...patch };
      next.startMs = Math.max(0, next.startMs);
      next.endMs = Math.max(next.startMs + 300, next.endMs);
      return next;
    }));
  }
  function removeElement(id: string) {
    // Remover um objeto nulo desvincula os filhos (sem parentId pendurado).
    setMotionElements(current => current
      .filter(item => item.id !== id)
      .map(item => item.parentId === id ? { ...item, parentId: undefined } : item));
    setMotion(current => current.map(item =>
      item.parentId === id ? { ...item, parentId: undefined } : item));
    setImageOverlays(current => current.map(item =>
      item.parentId === id ? { ...item, parentId: undefined } : item));
    if (selectedElementId === id) setSelectedElementId(null);
  }
  function duplicateElement(item: MotionElement) {
    const copy = { ...item, id: crypto.randomUUID(), startMs: item.startMs + 500, endMs: item.endMs + 500 };
    setMotionElements(current => [...current, copy]);
    selectElement(copy);
  }
  // ---- Pré-composições (precomp.ts) ---------------------------------------
  // Mínimo viável: marcar camadas, criar a definição (as originais saem da
  // timeline e voltam como instância no mesmo lugar), instanciar de novo,
  // ajustar o transform da instância. Editar as camadas da definição é via
  // ops da IA (define_precomp com o mesmo id) — reflete nas instâncias.
  const selectedPrecompInstance = precompInstances.find(item => item.id === selectedPrecompInstanceId) ?? null;
  function toggleMarkedPrecompLayer(key: string) {
    setMarkedPrecompLayers(current => current.includes(key)
      ? current.filter(item => item !== key)
      : [...current, key]);
  }
  function createPrecompFromMarked() {
    const marked = new Set(markedPrecompLayers);
    const texts = textLayers.filter(item => marked.has("text:" + item.id));
    const elements = motionElements.filter(item => marked.has("element:" + item.id) && item.kind !== "progress-bar");
    const overlays = imageOverlays.filter(item => marked.has("image:" + item.id));
    const name = precompName.trim() || `Pré-composição ${precomps.length + 1}`;
    const created = createPrecompFromLayers(crypto.randomUUID(), name, { texts, elements, overlays });
    if (!created) {
      setPrecompMessage("Marque pelo menos uma camada válida (legendas e barra de progresso não entram).");
      return;
    }
    const removedTextIds = new Set(texts.map(item => item.id));
    const removedElementIds = new Set(elements.map(item => item.id));
    const removedOverlayIds = new Set(overlays.map(item => item.id));
    const stripRemovedParent = <T extends { parentId?: string }>(item: T): T =>
      item.parentId && removedElementIds.has(item.parentId) ? { ...item, parentId: undefined } : item;
    setMotion(current => current
      .filter(item => !removedTextIds.has(item.id))
      .map(stripRemovedParent));
    setMotionElements(current => current
      .filter(item => !removedElementIds.has(item.id))
      .map(stripRemovedParent));
    setImageOverlays(current => current
      .filter(item => !removedOverlayIds.has(item.id))
      .map(stripRemovedParent));
    const instance = createPrecompInstance(crypto.randomUUID(), created.definition.id, created.startMs);
    setPrecomps(current => [...current, created.definition]);
    setPrecompInstances(current => [...current, instance]);
    setSelectedPrecompInstanceId(instance.id);
    setSelectedMotionId(null);
    setSelectedElementId(null);
    setSelectedOverlayId(null);
    setMarkedPrecompLayers([]);
    setPrecompName("");
    setPlayheadMs(created.startMs);
    stopPlayback();
    setPrecompMessage(`Pré-composição "${name}" criada com ${created.definition.layers.length} camada(s) e instanciada no mesmo lugar. Use "Adicionar instância" para reutilizar.`);
  }
  function addPrecompInstanceAtPlayhead(definition: PrecompDefinition) {
    const instance = createPrecompInstance(crypto.randomUUID(), definition.id, playheadMs);
    setPrecompInstances(current => [...current, instance]);
    setSelectedPrecompInstanceId(instance.id);
    stopPlayback();
    setPrecompMessage(`Instância de "${definition.name}" adicionada em ${timeLabel(playheadMs)}.`);
  }
  function updatePrecompInstance(id: string, patch: Partial<PrecompInstance>) {
    setPrecompInstances(current => current.map(item => item.id === id ? { ...item, ...patch } : item));
  }
  function removePrecompInstance(id: string) {
    setPrecompInstances(current => current.filter(item => item.id !== id));
    if (selectedPrecompInstanceId === id) setSelectedPrecompInstanceId(null);
  }
  function removePrecompDefinition(definition: PrecompDefinition) {
    setPrecomps(current => current.filter(item => item.id !== definition.id));
    setPrecompInstances(current => current.filter(item => item.precompId !== definition.id));
    if (selectedPrecompInstance?.precompId === definition.id) setSelectedPrecompInstanceId(null);
    setPrecompMessage(`Pré-composição "${definition.name}" e suas instâncias foram excluídas (Ctrl+Z desfaz).`);
  }
  function updateMotion(id: string, patch: Partial<MotionGraphic>) {
    setMotion(current => current.map(item => {
      if (item.id !== id) return item;
      const nextStart = patch.startMs !== undefined ? Math.max(0, patch.startMs) : item.startMs;
      let nextEnd = patch.endMs !== undefined ? patch.endMs : item.endMs;
      nextEnd = Math.max(nextStart + 300, nextEnd);
      return { ...item, ...patch, startMs: nextStart, endMs: nextEnd, durationMs: nextEnd - nextStart };
    }));
  }
  function removeMotion(id: string) {
    setMotion(current => current.filter(item => item.id !== id));
    if (selectedMotionId === id) setSelectedMotionId(null);
  }

  function splitSelectedCaption() {
    if (!selectedMotion?.isCaption) return;
    const result = splitCaption(selectedMotion, playheadMs);
    if (!result.ok) {
      setSceneSpecMessage(result.reason === "too-few-words"
        ? "Adicione pelo menos duas palavras para dividir a legenda."
        : "O trecho é curto demais para ser dividido com segurança.");
      return;
    }
    setCaptions(current => [...current.map(item => item.id === selectedMotion.id ? result.first : item), result.second]);
    setMotionOrder(current => [...current.filter(id => id !== result.second.id), result.second.id]);
    setSelectedMotionId(result.second.id);
    setPlayheadMs(result.splitAtMs);
    setSceneSpecMessage("Legenda dividida em dois blocos.");
  }

  function mergeSelectedCaption(direction: "previous" | "next") {
    if (!selectedMotion?.isCaption) return;
    const ordered = [...captions].sort((a, b) => a.startMs - b.startMs);
    const index = ordered.findIndex(item => item.id === selectedMotion.id);
    const neighbor = ordered[index + (direction === "previous" ? -1 : 1)];
    if (!neighbor) return;
    const first = direction === "previous" ? neighbor : selectedMotion;
    const second = direction === "previous" ? selectedMotion : neighbor;
    const merged = mergeCaptions(first, second);
    setCaptions(current => current
      .filter(item => item.id !== neighbor.id)
      .map(item => item.id === selectedMotion.id ? merged : item));
    setSelectedMotionId(selectedMotion.id);
    setPlayheadMs(merged.startMs);
    setSceneSpecMessage("Legendas mescladas em um único bloco.");
  }

  function duplicateSelectedCaption() {
    if (!selectedMotion?.isCaption) return;
    const duplicate = duplicateCaption(selectedMotion);
    appendCaptions([duplicate]);
    setSelectedMotionId(duplicate.id);
    setPlayheadMs(duplicate.startMs);
  }

  function applySelectedCaptionStyleToSelection() {
    if (!selectedMotion?.isCaption) return;
    const selectedIds = new Set(captions
      .filter(item => selectedMembers.includes("motion:" + item.id))
      .map(item => item.id));
    if (!selectedIds.size) return;
    const style = captionStyleFrom(selectedMotion);
    setCaptions(current => current.map(item => selectedIds.has(item.id) ? { ...item, ...style } : item));
    setSceneSpecMessage("Estilo aplicado às " + selectedIds.size + " legendas selecionadas.");
  }

  function applySelectedCaptionStyleToAll() {
    if (!selectedMotion?.isCaption) return;
    const style = captionStyleFrom(selectedMotion);
    setCaptions(current => current.map(item => ({ ...item, ...style })));
    setSceneSpecMessage("Estilo aplicado a todas as legendas.");
  }

  function applySceneTemplate(templateId: string) {
    try {
      const scene = buildTemplateScene(templateId, playheadMs);
      const created = sceneTemplateToMotionGraphics(scene, playheadMs);
      appendTextLayers(created);
      setSelectedMotionId(created[0]?.id ?? null);
      setActiveTool("text");
      setSceneSpecMessage(`Template "${scene.name}" aplicado: ${created.length} elementos adicionados.`);
      stopPlayback();
    } catch (error) {
      setSceneSpecMessage("Não foi possível aplicar o template: " + String(error));
    }
  }

  function exportSceneSpec() {
    if (!textLayers.length) {
      setSceneSpecMessage("Adicione pelo menos um elemento de texto antes de exportar o Scene Spec.");
      return;
    }
    const spec = createSceneSpecFromMotion(textLayers);
    const blob = new Blob([JSON.stringify(spec, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "framelab-scene-spec.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setSceneSpecMessage("Scene Spec exportado com os elementos atuais da timeline.");
  }

  async function importSceneSpec(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const payload = parsed as Record<string, unknown>;
        const rawCues = Array.isArray(payload.cues) ? payload.cues : Array.isArray(payload.lyrics) ? payload.lyrics : null;
        const isSuperJson = !!rawCues && (
          payload.schema === "immersionhub-super-json"
          || payload.schema_version !== undefined
          || payload.project !== undefined
          || payload.kit !== undefined
        );
        if (isSuperJson && rawCues) {
          const created = parseSuperJsonCues(rawCues, playheadMs);
          if (!created.length) throw new Error("O Super JSON foi reconhecido, mas não contém falas válidas para importar.");
          setCaptions(current => [...current, ...created]);
          setSelectedMotionId(created[0]?.id ?? null);
          setActiveTool("captions");
          const withWords = created.filter(item => item.captionWords?.length).length;
          const withTranslation = created.filter(item => item.captionTranslation).length;
          setSceneSpecMessage(`Super JSON importado: ${created.length} legendas, ${withWords} com sincronização por palavra e ${withTranslation} bilíngues.`);
          stopPlayback();
          return;
        }
      }
      if (!validateSceneSpec(parsed)) {
        throw new Error("JSON incompatível. Confira a versão 1.0 do Scene Spec ou importe um Super JSON do iHubEnglish.");
      }
      const unsupportedIcons = parsed.scenes.flatMap(scene => scene.blocks.map(block => block.iconName).filter((name): name is string => !!name && !lucideIconNames.includes(name as LucideIconName)));
      if (unsupportedIcons.length) {
        throw new Error("O Scene Spec contém ícones Lucide não disponíveis nesta biblioteca: " + [...new Set(unsupportedIcons)].join(", "));
      }
      const created = sceneSpecToMotionGraphics(parsed, playheadMs);
      appendTextLayers(created);
      setSelectedMotionId(created[0]?.id ?? null);
      setActiveTool("text");
      const hasPendingMetadata = parsed.scenes.some(scene => !!scene.audio || !!scene.character || !!scene.captions?.enabled);
      setSceneSpecMessage(`Importação concluída: ${created.length} elementos adicionados.${hasPendingMetadata ? " Observação: áudio, personagem e legendas do JSON serão integrados em etapas posteriores." : ""}`);
      stopPlayback();
    } catch (error) {
      setSceneSpecMessage("Falha ao importar Scene Spec: " + String(error));
    }
  }

  // ---- Modo "Editar como IA" ---------------------------------------------
  // Ligado: o backend vigia ai-edit.json na pasta do projeto e emite
  // `ai-edit:ops`; aqui aplicamos as operações nas camadas de texto (o
  // autosave existente persiste) sem mover o playhead. Desligado: watcher
  // parado, zero custo. Formato: docs/ai-edit.md.
  useEffect(() => {
    if (!aiEditOn) return;
    if (!isDesktopRuntime) {
      setAiEditStatus("Disponível apenas no aplicativo desktop.");
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let pollTimer: number | undefined;
    setAiEditStatus("Ligando o watcher…");
    // Nova reativo (23/12/2026): listener antes do watcher + polling de
    // segurança 1,5s; claimAiOps evita aplicar o mesmo conteúdo 2x.
    const handleContent = (content: string) => {
          if (cancelled || !content.trim()) return;
          if (!claimAiOps("ttk", projectId, content)) return;
          emitAiActivity({ context: "ttk", contextId: projectId, phase: "applying" });
          setAiEditStatus("Aplicando operações da IA…");
          void (async () => {
            // add_media com path: importa primeiro (backend existente) e
            // só então aplica tudo, na ordem escrita pela IA.
            let knownAssets = assetsRef.current;
            const importPaths = extractAiEditImportPaths(content, knownAssets);
            const importErrors: string[] = [];
            if (importPaths.length) {
              try {
                const imported = await desktopApi.importMediaFiles(projectId, importPaths);
                if (imported.length) {
                  knownAssets = [...imported, ...knownAssets.filter(asset => !imported.some(item => item.id === asset.id))];
                  assetsRef.current = knownAssets;
                  onAssetsImportedRef.current?.(imported);
                }
              } catch (error) {
                importErrors.push("Falha ao importar mídia: " + String(error));
              }
            }
            if (cancelled) return;
            const result = applyAiEditOps(motionRef.current, content, {
              clips: clipsRef.current,
              assets: knownAssets,
              elements: motionElementsRef.current,
              overlays: imageOverlaysRef.current,
              precomps: precompsRef.current,
              precompInstances: precompInstancesRef.current,
            });
            const time = new Date().toLocaleTimeString("pt-BR");
            if (result.applied > 0) {
              // Legendas de clipes movidos/aparados acompanham, como no
              // arrastar manual; clipe removido não deixa legenda órfã.
              let nextMotion = result.next;
              for (const change of result.clipChanges) {
                const trimmed = change.after.sourceStartMs !== change.before.sourceStartMs
                  || change.after.sourceEndMs !== change.before.sourceEndMs;
                nextMotion = trimmed
                  ? adjustCaptionsForClipTrim(nextMotion, change.before, change.after)
                  : shiftCaptionsForClipMove(nextMotion, change.before.id, change.after.timelineStartMs - change.before.timelineStartMs);
              }
              if (result.removedClipIds.length) {
                nextMotion = nextMotion.filter(item => !item.sourceClipId || !result.removedClipIds.includes(item.sourceClipId));
              }
              setMotion(nextMotion);
              setClips(result.nextClips);
              clipsRef.current = result.nextClips;
              setMotionElements(result.nextElements);
              motionElementsRef.current = result.nextElements;
              setImageOverlays(result.nextOverlays);
              imageOverlaysRef.current = result.nextOverlays;
              setPrecomps(result.nextPrecomps);
              precompsRef.current = result.nextPrecomps;
              setPrecompInstances(result.nextPrecompInstances);
              precompInstancesRef.current = result.nextPrecompInstances;
              if (result.lastTouchedPrecompInstanceId) {
                setSelectedPrecompInstanceId(result.lastTouchedPrecompInstanceId);
                setSelectedId(null);
                setSelectedMotionId(null);
                setSelectedElementId(null);
                setSelectedOverlayId(null);
              } else if (result.lastTouchedOverlayId) {
                setSelectedOverlayId(result.lastTouchedOverlayId);
                setSelectedId(null);
                setSelectedMotionId(null);
                setSelectedElementId(null);
              } else if (result.lastTouchedElementId) {
                setSelectedElementId(result.lastTouchedElementId);
                setSelectedId(null);
                setSelectedMotionId(null);
                setSelectedOverlayId(null);
              } else if (result.lastTouchedClipId) {
                setSelectedId(result.lastTouchedClipId);
                setSelectedMotionId(null);
              } else if (result.lastTouchedId) {
                setSelectedMotionId(result.lastTouchedId);
              }
              if (result.removedClipIds.length) {
                setSelectedId(current => current && result.removedClipIds.includes(current) ? null : current);
              }
              if (result.removedElementIds.length) {
                setSelectedElementId(current => current && result.removedElementIds.includes(current) ? null : current);
              }
              if (result.removedPrecompInstanceIds.length) {
                setSelectedPrecompInstanceId(current => current && result.removedPrecompInstanceIds.includes(current) ? null : current);
              }
            }
            const parts = [
              result.applied > 0
                ? `Aplicado às ${time}: ${result.applied} operação(ões).`
                : `Nada aplicado às ${time}.`,
              ...importErrors,
              ...result.errors,
            ];
            setAiEditStatus(parts.join(" "));
            emitAiActivity({ context: "ttk", contextId: projectId, phase: "applied",
              applied: result.applied, errors: [...importErrors, ...result.errors] });
          })();
    };
    void (async () => {
      try {
        unlisten = await desktopApi.subscribeToAiEditOps(payload => {
          if (payload.projectId === projectId) handleContent(payload.content);
        });
        if (cancelled) { unlisten(); return; }
        const paths = await desktopApi.aiEditWatchStart(projectId);
        if (cancelled) return;
        pollTimer = window.setInterval(() => {
          void desktopApi.aiEditReadOps(projectId)
            .then(content => { if (content) handleContent(content); })
            .catch(() => undefined);
        }, 1500);
        // LIGADO só com watcher de pé + listener registrado (badge real).
        setAiEditPaths(paths);
        setAiEditStatus("Aguardando operações da IA…");
      } catch (error) {
        if (!cancelled) { setAiEditPaths(null); setAiEditStatus("Não foi possível ligar: " + String(error)); }
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      void desktopApi.aiEditWatchStop().catch(() => undefined);
    };
  }, [aiEditOn, projectId, setMotion]);

  // Publica o resumo da timeline em ai-edit-state.json (debounce) para a IA
  // ler o estado sem screenshot — só com o modo ligado.
  useEffect(() => {
    if (!aiEditOn || !isDesktopRuntime || !timelineLoaded) return;
    const timer = window.setTimeout(() => {
      const lessonChapters = textLayers
        .filter(item => item.id.startsWith("yt-lesson-chapter-"))
        .map(item => ({ startMs: Math.round(item.startMs), title: item.text }))
        .sort((a, b) => a.startMs - b.startMs);
      const summary = {
        version: "1.0",
        projectId,
        format: { id: format.id, label: format.label, width: format.width, height: format.height },
        ...(isLesson ? { lessonChapters, lessonChaptersText: lessonChaptersText(lessonChapters) } : {}),
        updatedAt: new Date().toISOString(),
        playheadMs: Math.round(playheadMs),
        texts: textLayers.map(item => ({
          id: item.id, text: item.text, startMs: Math.round(item.startMs),
          endMs: Math.round(item.endMs), x: item.x, y: item.y,
          fontSize: item.fontSize, color: item.color, accent: item.accent,
          preset: item.preset, visible: item.visible !== false,
          parentId: item.parentId ?? null,
          lucideIconName: item.lucideIconName ?? null,
          lucideIconAnchor: item.lucideIconAnchor ?? null,
          lucideIconSize: item.lucideIconSize ?? null,
          lucideIconColor: item.lucideIconColor ?? null,
          keyframes: summarizeKeyframes(item.keyframes),
          effects: summarizeEffects(item.effects),
          expressions: summarizeExpressions(item.expressions),
        })),
        captionsCount: captions.length,
        clips: clips.map(clip => {
          const asset = assets.find(item => item.id === clip.assetId);
          return {
            id: clip.id, assetId: clip.assetId,
            assetName: asset?.name ?? null,
            kind: asset?.kind ?? null,
            timelineStartMs: Math.round(clip.timelineStartMs),
            sourceStartMs: Math.round(clip.sourceStartMs),
            sourceEndMs: Math.round(clip.sourceEndMs),
            durationMs: Math.round(clipDuration(clip)),
            timelineEndMs: Math.round(clipEnd(clip)),
            effects: summarizeEffects(clip.effects),
            colorGrade: summarizeColorGrade(clip.colorGrade),
          };
        }),
        assets: assets.map(asset => ({
          id: asset.id, name: asset.name, kind: asset.kind,
          durationMs: asset.durationMs ?? null,
        })),
        elements: motionElements.map(item => ({
          id: item.id, kind: item.kind,
          text: item.text.slice(0, 80),
          startMs: Math.round(item.startMs), endMs: Math.round(item.endMs),
          x: item.x, y: item.y, visible: item.visible !== false,
          shape: item.kind === "shape" ? item.shape : undefined,
          parentId: item.parentId ?? null,
          scale: item.kind === "null" ? (item.scale ?? 1) : undefined,
          rotation: item.kind === "null" ? (item.rotation ?? 0) : undefined,
          opacity: item.kind === "null" ? item.opacity : undefined,
          vector: item.kind === "shape" ? summarizeVectorShape(item.vector, item.shape) : undefined,
          background: item.kind === "background" ? normalizeBackground(item.background) : undefined,
          keyframes: summarizeKeyframes(item.keyframes),
          effects: summarizeEffects(item.effects),
          expressions: summarizeExpressions(item.expressions),
        })),
        precomps: precomps.map(summarizePrecomp),
        precompInstances: precompInstances.map(summarizePrecompInstance),
        overlays: imageOverlays.map(item => ({
          id: item.id,
          assetId: item.assetId,
          assetName: assets.find(asset => asset.id === item.assetId)?.name ?? null,
          rig: item.rig ?? null,
          depth25d: item.depth25d ?? null,
          startMs: Math.round(item.startMs), endMs: Math.round(item.endMs),
          x: item.x, y: item.y, width: Math.round(item.width), height: Math.round(item.height),
          visible: item.visible !== false,
          parentId: item.parentId ?? null,
          effects: summarizeEffects(item.effects),
          colorGrade: summarizeColorGrade(item.colorGrade),
        })),
      };
      void desktopApi.aiEditWriteState(projectId, JSON.stringify(summary, null, 2))
        .catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [aiEditOn, timelineLoaded, projectId, format, isLesson, playheadMs, textLayers, captions, clips, assets, motionElements, imageOverlays, precomps, precompInstances]);

  useEffect(() => {
    if (!playing) return;
    for (const item of [...imageOverlays, ...expandedPrecomps.overlays]) {
      if (item.soundId && soundUrls[item.soundId] && playheadMs >= item.startMs && playheadMs < item.startMs + 100 && lastMotionSounds.current[item.id] !== item.startMs) {
        lastMotionSounds.current[item.id] = item.startMs;
        const player = new Audio(soundUrls[item.soundId]);
        player.volume = Math.max(0, Math.min(1, item.soundVolume / 100));
        motionSoundPlayers.current[item.id] = player;
        void player.play().catch(() => setLoadError("Não foi possível reproduzir o efeito sonoro da imagem."));
      }
    }
    for (const item of [...textLayers, ...expandedPrecomps.texts]) {
      if (item.soundId && soundUrls[item.soundId] && playheadMs >= item.startMs && playheadMs < item.startMs + 100 && lastMotionSounds.current[item.id] !== item.startMs) {
        lastMotionSounds.current[item.id] = item.startMs;
        const player = new Audio(soundUrls[item.soundId]);
        player.volume = Math.max(0, Math.min(1, (item.soundVolume ?? 80) / 100));
        motionSoundPlayers.current[item.id] = player;
        void player.play().catch(() => setLoadError("Não foi possível reproduzir o efeito sonoro."));
      }
    }
  }, [playheadMs, playing, motion, imageOverlays, expandedPrecomps, soundUrls]);
  // Captions generated from a clip follow it: pure moves shift them by the
  // same delta; trims (source range changes) realign and clip them to the
  // new interval. `captionBase` lets a trim drag recompute from the state at
  // drag start, so dragging back out restores captions clipped mid-drag.
  function updateClip(
    id: string,
    patch: Partial<TimelineClip>,
    captionBase?: { clip: TimelineClip; motion: MotionGraphic[] },
  ) {
    const capturedBase = captionBase
      ?? (trimCaptionBaseRef.current?.clip.id === id ? trimCaptionBaseRef.current : undefined);
    const before = capturedBase?.clip ?? clips.find(clip => clip.id === id);
    setClips(current => current.map(clip => clip.id === id ? { ...clip, ...patch } : clip));
    if (!before) return;
    const after = { ...before, ...patch };
    const trimmed = after.sourceStartMs !== before.sourceStartMs || after.sourceEndMs !== before.sourceEndMs;
    if (trimmed) {
      if (capturedBase) {
        const adjusted = adjustCaptionsForClipTrim(capturedBase.motion, before, after)
          .filter(item => item.isCaption && item.sourceClipId === id);
        const adjustedById = new Map(adjusted.map(item => [item.id, item]));
        setMotion(current => {
          const kept = current.flatMap(item => {
            if (!item.isCaption || item.sourceClipId !== id) return [item];
            const replacement = adjustedById.get(item.id);
            return replacement ? [replacement] : [];
          });
          const present = new Set(kept.map(item => item.id));
          return [...kept, ...adjusted.filter(item => !present.has(item.id))];
        });
      } else {
        setMotion(current => adjustCaptionsForClipTrim(current, before, after));
      }
    } else if (after.timelineStartMs !== before.timelineStartMs) {
      setMotion(current => shiftCaptionsForClipMove(current, id, after.timelineStartMs - before.timelineStartMs));
    }
  }
  function beginClipTrim(event: ReactPointerEvent<HTMLSpanElement>, clip: TimelineClip, edge: "start" | "end") {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    trimDragRef.current = { clipId: clip.id, edge, startX: event.clientX, sourceStartMs: clip.sourceStartMs, sourceEndMs: clip.sourceEndMs, timelineStartMs: clip.timelineStartMs, scaleMs: scale, didMove: false };
    trimCaptionBaseRef.current = { clip, motion: motionRef.current };
  }
  function moveClipTrim(event: ReactPointerEvent<HTMLSpanElement>) {
    const drag = trimDragRef.current;
    if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!drag.didMove) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.didMove = true;
    }
    const canvas = event.currentTarget.closest(".timeline-canvas");
    const rect = canvas?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const deltaMs = (event.clientX - drag.startX) / rect.width * drag.scaleMs;
    const clip = clips.find(item => item.id === drag.clipId);
    const asset = clip ? assets.find(item => item.id === clip.assetId) : null;
    if (!clip || !asset) return;
    if (drag.edge === "start") {
      const sourceStartMs = Math.max(0, Math.min(drag.sourceEndMs - 250, drag.sourceStartMs + deltaMs));
      const shift = sourceStartMs - drag.sourceStartMs;
      updateClip(drag.clipId, { sourceStartMs, timelineStartMs: Math.max(0, drag.timelineStartMs + shift) }, trimCaptionBaseRef.current ?? undefined);
    } else {
      const maxSourceEndMs = asset.kind === "image" ? 10 * 60 * 1000 : (clip.sourceDurationMs ?? mediaDurations[asset.id] ?? defaultDuration(asset));
      const sourceEndMs = Math.max(drag.sourceStartMs + 250, Math.min(maxSourceEndMs, drag.sourceEndMs + deltaMs));
      updateClip(drag.clipId, { sourceEndMs }, trimCaptionBaseRef.current ?? undefined);
    }
  }
  function endClipTrim(event: ReactPointerEvent<HTMLSpanElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    trimDragRef.current = null;
    trimCaptionBaseRef.current = null;
    flushHistory();
  }

  function toggleMemberSelection(key: string) { setSelectedMembers(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]); }
  function createGroup() {
    const members = [...new Set(selectedMembers)];
    if (members.length < 2) return;
    const group: TimelineGroup = { id: crypto.randomUUID(), name: "Grupo " + (groups.length + 1), members };
    setGroups(current => [...current.filter(item => !item.members.some(member => members.includes(member))), group]);
    setSelectedMembers(members);
  }
  function ungroupSelection() {
    const ids = new Set(groups.filter(group => group.members.some(member => selectedMembers.includes(member))).map(group => group.id));
    setGroups(current => current.filter(group => !ids.has(group.id)));
  }
  function beginClipMove(event: ReactPointerEvent<HTMLDivElement>, clip: TimelineClip) {
    if ((event.target as HTMLElement).closest(".clip-trim-edge,.clip-controls,button")) return;
    event.preventDefault(); event.stopPropagation();
    const key = memberKeyForClip(clip.id);
    if (event.ctrlKey || event.metaKey || event.shiftKey) { toggleMemberSelection(key); setSelectedId(clip.id); setSelectedMotionId(null); return; }
    const memberKeys = groupMembersFor(groups, key);
    event.currentTarget.setPointerCapture(event.pointerId);
    clipMoveDragRef.current = { clipId: clip.id, startX: event.clientX, lastX: event.clientX, timelineStartMs: clip.timelineStartMs, memberKeys, didMove: false };
    setSelectedId(clip.id); setSelectedMotionId(null); setSelectedMembers(memberKeys); stopPlayback();
  }
  function moveClipOnTimeline(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = clipMoveDragRef.current;
    if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!drag.didMove) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.didMove = true;
      drag.lastX = event.clientX;
      return;
    }
    const rect = event.currentTarget.closest(".timeline-canvas")?.getBoundingClientRect();
    if (!rect?.width) return;
    const deltaMs = (event.clientX - drag.lastX) / rect.width * scale;
    drag.lastX = event.clientX;
    const keys = new Set(drag.memberKeys);
    const memberStarts = [...clips.filter(item => keys.has(memberKeyForClip(item.id))).map(item => item.timelineStartMs), ...motion.filter(item => keys.has(memberKeyForMotion(item.id))).map(item => item.startMs)];
    const safeDeltaMs = Math.max(-(memberStarts.length ? Math.min(...memberStarts) : 0), deltaMs);
    setClips(current => current.map(item => keys.has(memberKeyForClip(item.id)) ? { ...item, timelineStartMs: item.timelineStartMs + safeDeltaMs } : item));
    setMotion(current => {
      let next = current.map(item => keys.has(memberKeyForMotion(item.id)) ? (() => { const startMs = item.startMs + safeDeltaMs; return { ...item, startMs, endMs: startMs + (item.endMs - item.startMs), durationMs: item.endMs - item.startMs }; })() : item);
      const movedMotionIds = new Set(next.filter(item => keys.has(memberKeyForMotion(item.id))).map(item => item.id));
      for (const clip of clips) {
        if (keys.has(memberKeyForClip(clip.id))) next = shiftCaptionsForClipMove(next, clip.id, safeDeltaMs, movedMotionIds);
      }
      return next;
    });
  }
  function endClipMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    clipMoveDragRef.current = null;
    flushHistory();
  }
  function selectMotionItem(item: MotionGraphic) {
    setSelectedMotionId(item.id);
    setSelectedId(null);
    setSelectedOverlayId(null);
    setSelectedElementId(null);
    setActiveTool(item.isCaption ? "captions" : "text");
    setPlayheadMs(item.startMs);
    setPreviewTick(value => value + 1);
    stopPlayback();
  }

  function beginMotionTrim(event: ReactPointerEvent<HTMLSpanElement>, item: MotionGraphic, edge: "start" | "end") {
    if(item.locked)return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    motionTrimDragRef.current = { id: item.id, edge, startX: event.clientX, lastX: event.clientX, startMs: item.startMs, endMs: item.endMs, memberKeys: [memberKeyForMotion(item.id)], didMove: false };
    selectMotionItem(item);
  }
  function beginMotionMove(event: ReactPointerEvent<HTMLButtonElement>, item: MotionGraphic) {
    if (item.locked || (event.target as HTMLElement).closest(".motion-trim-edge")) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    motionTimelineDidMoveRef.current = false;
    const key = memberKeyForMotion(item.id);
    if (event.ctrlKey || event.metaKey || event.shiftKey) { toggleMemberSelection(key); setSelectedMotionId(item.id); setSelectedId(null); setSelectedOverlayId(null); setActiveTool(item.isCaption ? "captions" : "text"); return; }
    const memberKeys = groupMembersFor(groups, key);
    motionTrimDragRef.current = { id: item.id, edge: "move", startX: event.clientX, lastX: event.clientX, startMs: item.startMs, endMs: item.endMs, memberKeys, didMove: false };
    setSelectedMotionId(item.id);
    setSelectedId(null);
    setSelectedOverlayId(null);
    setActiveTool(item.isCaption ? "captions" : "text");
    setSelectedMembers(memberKeys);
  }
  function moveMotionOnTimeline(event: ReactPointerEvent<HTMLElement>) {
    const drag = motionTrimDragRef.current;
    if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!drag.didMove) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.didMove = true;
      motionTimelineDidMoveRef.current = true;
      if (drag.edge === "move") { drag.lastX = event.clientX; return; }
    }
    const rect = event.currentTarget.closest(".timeline-canvas")?.getBoundingClientRect();
    if (!rect?.width) return;
    const deltaMs = drag.edge === "move" ? (event.clientX - drag.lastX) / rect.width * scale : (event.clientX - drag.startX) / rect.width * scale;
    if (drag.edge === "move") {
      drag.lastX = event.clientX;
      const keys = new Set(drag.memberKeys);
      const memberStarts = [...clips.filter(item => keys.has(memberKeyForClip(item.id))).map(item => item.timelineStartMs), ...motion.filter(item => keys.has(memberKeyForMotion(item.id))).map(item => item.startMs)];
      const safeDeltaMs = Math.max(-(memberStarts.length ? Math.min(...memberStarts) : 0), deltaMs);
      setClips(current => current.map(item => keys.has(memberKeyForClip(item.id)) ? { ...item, timelineStartMs: item.timelineStartMs + safeDeltaMs } : item));
      setMotion(current => {
        let next = current.map(item => keys.has(memberKeyForMotion(item.id)) ? (() => { const startMs = item.startMs + safeDeltaMs; return { ...item, startMs, endMs: startMs + (item.endMs - item.startMs), durationMs: item.endMs - item.startMs }; })() : item);
        const movedMotionIds = new Set(next.filter(item => keys.has(memberKeyForMotion(item.id))).map(item => item.id));
        for (const clip of clips) {
          if (keys.has(memberKeyForClip(clip.id))) next = shiftCaptionsForClipMove(next, clip.id, safeDeltaMs, movedMotionIds);
        }
        return next;
      });
    } else if (drag.edge === "start") {
      updateMotion(drag.id, { startMs: Math.max(0, Math.min(drag.endMs - 300, drag.startMs + deltaMs)) });
    } else {
      updateMotion(drag.id, { endMs: Math.max(drag.startMs + 300, drag.endMs + deltaMs) });
    }
  }
  function endMotionTrim(event: ReactPointerEvent<HTMLElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const drag = motionTrimDragRef.current;
    if (drag?.didMove) {
      motionTimelineDidMoveRef.current = true;
      if (drag.edge === "move") {
        const moved = motionRef.current.find(item => item.id === drag.id);
        if (moved) setPlayheadMs(moved.startMs);
      }
    }
    motionTrimDragRef.current = null;
    flushHistory();
  }

  function addToTimeline(asset: MediaAsset, atMs?: number) {
    const clip = createTimelineClip(asset, atMs, timelineInsertAtMs, visualClips);
    setClips(current => [...current, clip]);
    setSelectedId(clip.id);
    setTimelineInsertAtMs(null);
    stopPlayback();
  }

  function insertSelectedTransition() {
    if (!selectedTransition) return;
    const targetClip = visualClips.find(clip => playheadMs >= clip.timelineStartMs && playheadMs < clipEnd(clip))
      ?? visualClips.filter(clip => clip.timelineStartMs >= playheadMs).sort((a, b) => a.timelineStartMs - b.timelineStartMs)[0];
    if (!targetClip) {
      setExportMessage("Posicione o marcador sobre um clipe ou antes do próximo clipe para inserir a transição.");
      return;
    }
    updateClip(targetClip.id, {
      transitionType: selectedTransition,
      transitionMs: selectedTransition === "flash" ? 250 : 600
    });
    setSelectedId(targetClip.id);
    setSelectedMotionId(null);
    setSelectedTransition(null);
    setExportMessage("");
    stopPlayback();
  }

  function removeClip(id: string) {
    setClips(current => current.filter(clip => clip.id !== id));
    // Captions generated from this exact timeline instance belong to it.
    // Removing the clip must not leave orphaned subtitles on the timeline.
    setMotion(current => current.filter(item => item.sourceClipId !== id));
    if (selectedId === id) setSelectedId(null);
    if (selectedMotion?.sourceClipId === id) setSelectedMotionId(null);
    if (transcription.transcriptionContext?.clipId === id) {
      transcription.openTranscriptionForClip(undefined, null);
    }
    stopPlayback();
  }

  function moveVisualClip(id: string, direction: -1 | 1) {
    const reordered = reorderVisualClips(visualClips, id, direction);
    if (!reordered) return;
    const byId = new Map(reordered.map(clip => [clip.id, clip]));
    setClips(current => current.map(clip => byId.get(clip.id) ?? clip));
    setMotion(current => {
      let next = current;
      for (const clip of visualClips) {
        const target = byId.get(clip.id);
        if (target) next = shiftCaptionsForClipMove(next, clip.id, target.timelineStartMs - clip.timelineStartMs);
      }
      return next;
    });
    setSelectedId(id);
    setSelectedMotionId(null);
    stopPlayback();
  }

  function duplicateClip(clip: TimelineClip) {
    const copy = duplicateTimelineClip(clip);
    setClips(current => [...current, copy]);
    setSelectedId(copy.id);
    stopPlayback();
  }

  function splitAtPlayhead() {
    // Prefer the selected clip when the playhead is inside it. This makes
    // splitting predictable even when video and audio overlap in the timeline.
    const selectedAtPlayhead = selectedClip
      && playheadMs > selectedClip.timelineStartMs + 250
      && playheadMs < clipEnd(selectedClip) - 250
      ? selectedClip
      : null;
    const clip = selectedAtPlayhead
      ?? activeVisualClip
      ?? audioClips.find(item => playheadMs > item.timelineStartMs + 250 && playheadMs < clipEnd(item) - 250)
      ?? null;
    if (!clip) return;

    // Non-destructive split: both segments keep the same source asset and
    // retain their original timeline positions. Only source ranges change.
    const split = splitTimelineClipAt(clip, playheadMs);
    if (!split) return;
    setClips(current => current.flatMap(item => item.id === clip.id ? [split.left, split.right] : [item]));
    setMotion(current => current.map(item =>
      item.isCaption && item.sourceClipId === clip.id && item.startMs >= playheadMs
        ? { ...item, sourceClipId: split.right.id }
        : item));
    setSelectedId(split.right.id);
    setSelectedMotionId(null);
    setSelectedMembers([]);
    stopPlayback();
  }

  // Seeking only moves the playhead. Selection belongs to the explicit
  // layer/clip click handlers, otherwise seeking an overlay can silently
  // replace its selection with the clip underneath it.
  function seekTo(ms: number) {
    const bounded = Math.max(0, Math.min(totalDuration, ms));
    setPlayheadMs(bounded);
    setPreviewTick(value => value + 1);
  }

  function togglePlayback() {
    if (playing) { stopPlayback(); return; }
    if (!clips.length) return;
    lastMotionSounds.current = {};
    if (playheadMs >= totalDuration) setPlayheadMs(0);
    setPlaying(true);
  }

  function handleTimelineDragOver(event: DragEvent<HTMLDivElement>) {
    // Chromium/Tauri only treats the timeline as a valid drop target when the
    // drag operation is explicitly accepted during dragover.
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleAssetDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const atMs = ratio * scale;
    const customTransitionType = event.dataTransfer.getData("text/transition-type");
    const plainTransitionData = event.dataTransfer.getData("text/plain");
    const transitionType = customTransitionType || (plainTransitionData.startsWith("transition:") ? plainTransitionData.slice("transition:".length) : plainTransitionData);
    if (transitionType && ["fade-black", "fade-white", "flash"].includes(transitionType)) {
      if (event.currentTarget.closest(".audio-track")) return;
      const nextClip = visualClips.filter(clip => clip.timelineStartMs >= atMs - 150).sort((a, b) => a.timelineStartMs - b.timelineStartMs)[0];
      if (!nextClip) { setExportMessage("Solte a transição antes de um clipe para aplicá-la."); return; }
      updateClip(nextClip.id, { transitionType: transitionType as TimelineClip["transitionType"], transitionMs: transitionType === "flash" ? 250 : 600 });
      setSelectedId(nextClip.id); setSelectedMotionId(null); setExportMessage(""); stopPlayback();
      return;
    }
    setTimelineInsertAtMs(atMs);
    setPlayheadMs(atMs);
    const assetId = event.dataTransfer.getData("text/asset-id");
    const clipId = event.dataTransfer.getData("text/timeline-clip-id");
    if (clipId) {
      updateClip(clipId, { timelineStartMs: atMs });
      stopPlayback();
    } else {
      const asset = assets.find(item => item.id === assetId);
      if (asset) addToTimeline(asset, atMs);
    }
  }

  const percentLeft = (clip: TimelineClip) => (clip.timelineStartMs / scale) * 100;
  const percentWidth = (clip: TimelineClip) => Math.max(1.2, (clipDuration(clip) / scale) * 100);


  return <section className="framelab-editor" aria-busy={!timelineLoaded}>
    {!timelineLoaded && <div className="timeline-loading-overlay" role="status"><LoaderCircle className="spin" size={18}/> Carregando timeline…</div>}
    <aside className="editor-tool-rail" aria-label="Ferramentas">
      <button className={activeTool === "media" ? "active" : ""} onClick={() => setActiveTool("media")}><Film size={19}/><small>Mídia</small></button>
      <button className={activeTool === "audio" ? "active" : ""} onClick={() => setActiveTool("audio")}><Music2 size={19}/><small>Áudio</small></button>
      <button className={activeTool === "text" ? "active" : ""} onClick={() => { setActiveTool("text"); if (selectedMotion?.isCaption) setSelectedMotionId(null); setSelectedOverlayId(null); }}><Type size={19}/><small>Texto</small></button>
      <button className={activeTool === "captions" ? "active" : ""} onClick={() => { setActiveTool("captions"); if (selectedMotion && !selectedMotion.isCaption) setSelectedMotionId(null); setSelectedOverlayId(null); }}><Captions size={19}/><small>Legendas</small></button>
      <button className={activeTool === "effects" ? "active" : ""} onClick={() => setActiveTool("effects")}><WandSparkles size={19}/><small>Efeitos</small></button>
      <button className={activeTool === "templates" ? "active" : ""} onClick={() => setActiveTool("templates")}><PanelsTopLeft size={19}/><small>Modelos</small></button>
      <button className={(activeTool === "ai" ? "active " : "") + (aiEditOn ? "ai-edit-on" : "")} onClick={() => setActiveTool("ai")} title={aiEditOn ? "Editar como IA: ligado" : "Editar como IA: desligado"}><Bot size={19}/><small>IA{aiEditOn ? " ●" : ""}</small></button>
          </aside>
    <aside className="editor-content-panel">
      {activeTool === "media" && <>
        <div className="editor-panel-head"><div><b>Biblioteca</b><small>{assets.length} arquivo(s) disponíveis</small></div><button className="secondary-action" onClick={onAddMedia}><Plus size={14}/> Importar</button></div>
        {assets.length ? <div className="editor-media-grid">{assets.map(asset => <article key={asset.id} className="editor-media-card" draggable onDragStart={event => event.dataTransfer.setData("text/asset-id", asset.id)}>
          <div className={"editor-media-thumb " + asset.kind}>{asset.kind === "image" && mediaUrls[asset.id] ? <img src={mediaUrls[asset.id]} alt={asset.name}/> : asset.kind === "video" && mediaUrls[asset.id] ? <video src={mediaUrls[asset.id]} muted preload="auto" playsInline onLoadedMetadata={event => { measureAsset(asset.id, event.currentTarget.duration); const at = Math.min(0.5, Math.max(0.01, event.currentTarget.duration / 2)); if (Number.isFinite(at)) event.currentTarget.currentTime = at; }}/> : asset.kind === "video" ? <Film size={22}/> : <AudioLines size={22}/>}<small>{timeLabel(mediaDurations[asset.id] ?? defaultDuration(asset))}</small></div>
          <b title={asset.name}>{asset.name}</b><button className="icon-action" title="Adicionar à timeline" onClick={() => addToTimeline(asset)}><Plus size={15}/></button>
        </article>)}</div> : <div className="editor-empty"><Film size={24}/><b>Nenhuma mídia importada</b><p>Adicione vídeos, áudios ou imagens para começar.</p><button className="primary" onClick={onAddMedia}><Plus size={14}/> Importar mídia</button></div>}
      </>}
      {activeTool === "audio" && <>
        <div className="editor-panel-head"><div><b>Áudio</b><small>Arquivos de áudio da biblioteca</small></div><button className="secondary-action" onClick={onAddMedia}><Plus size={14}/> Importar</button></div>
        <div className="editor-media-grid">{assets.filter(asset => asset.kind === "audio").map(asset => <article key={asset.id} className="editor-media-card" draggable onDragStart={event => event.dataTransfer.setData("text/asset-id", asset.id)}><div className="editor-media-thumb audio"><AudioLines size={22}/><small>{timeLabel(defaultDuration(asset))}</small></div><b title={asset.name}>{asset.name}</b><button className="icon-action" title="Adicionar à timeline" onClick={() => addToTimeline(asset)}><Plus size={15}/></button></article>)}</div>
        {!assets.some(asset => asset.kind === "audio") && <div className="editor-empty"><AudioLines size={24}/><b>Nenhum áudio importado</b><p>Importe uma faixa para adicioná-la à timeline.</p><button className="primary" onClick={onAddMedia}><Plus size={14}/> Importar áudio</button></div>}
      </>}
      {activeTool === "text" && <>
        <div className="editor-panel-head"><div><b>Textos e composições</b><small>Elementos gráficos independentes das legendas.</small></div><span className="preview-live">{textLayers.length} ELEMENTO(S)</span></div>
        <div className="motion-presets editor-preset-grid">{motionPresets.map(preset => <button key={preset.id} className="motion-preset" onClick={() => addMotion(preset.id)}><b>{preset.label}</b><small>Som: {preset.sound}</small><span>+ Adicionar</span></button>)}</div>
        <div className="editor-panel-head mg-panel-head"><div><b><Shapes size={14}/> Elementos de motion graphics</b><small>Título, faixa, formas, seta neon, fundo animado e barra de progresso — editáveis e exportáveis.</small></div><span className="preview-live">{motionElements.length} ELEMENTO(S)</span></div>
        <div className="motion-presets editor-preset-grid mg-add-grid">
          <button className="motion-preset" onClick={() => addElement("title")}><b>Título animado</b><small>Palavra-chave em destaque</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={() => addElement("lower-third")}><b>Faixa de destaque</b><small>Lower third colorido</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={() => addElement("shape")}><b>Forma</b><small>Retângulo, círculo, linha, seta</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={addTrimUnderline}><b>Sublinhado animado</b><small>Traço que se desenha (trim paths)</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={addNeonArrow}><b><Sparkles size={13}/> Seta neon</b><small>Brilho pulsante</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={() => addElement("progress-bar")}><b>Barra de progresso</b><small>Automática, vídeo inteiro</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={() => addElement("null")}><b>Objeto nulo</b><small>Controle invisível: câmera/parallax dos filhos</small><span>+ Adicionar</span></button>
          <button className="motion-preset" onClick={() => addElement("background")}><b>Fundo animado</b><small>Partículas, gradiente vivo ou grade (primeiro da lista = atrás)</small><span>+ Adicionar</span></button>
        </div>
        <div className="editor-panel-head mg-panel-head"><div><b><Sparkles size={14}/> Estilos FrameLab · modelos mapeados</b><small>Escolha o estilo: layout, safe area, contraste e timing dele já nascem aplicados. Visual primeiro; som só com roteiro aprovado.</small></div><span className="preview-live">ESTILOS</span></div>
        <div className="motion-presets editor-preset-grid mg-add-grid">
          {FRAMELAB_STYLES.map(style => <button key={style.id} type="button" className="motion-preset" style={{ borderColor: "#2fb9f0", background: "linear-gradient(145deg,#101b31,#0b1425)" }} title={style.rules.join(" ")} onClick={() => addFramelabStyle(style.id)}><b>{style.label}</b><small>{style.targetDurationS} · {style.whenUse}</small><span>+ Aplicar estilo</span></button>)}
        </div>
        <div className="editor-panel-head mg-panel-head"><div><b><Sparkles size={14}/> Presets iHub · padrão Jokeborg</b><small>Safe area do TikTok: eixo 43,5, largura 810, contraste navy/laranja. Texto entra no playhead (3 s); fundo 3D e progresso cobrem o vídeo inteiro.</small></div><span className="preview-live">IHUB</span></div>
        <div className="motion-presets editor-preset-grid mg-add-grid">
          <button type="button" className="motion-preset" style={{ borderColor: "#ff8a1e", background: "linear-gradient(145deg,#101b31,#0b1425)" }} title="Fundo 3D + gancho + REPARA AQUI + card EN/PT + significado + connected speech + progresso, distribuídos no vídeo inteiro" onClick={addIhubLearningSequence}><b>Sequência learning completa</b><small>Um clique: fundo, gancho, card, significado, fala emendada e progresso</small><span>+ Adicionar tudo</span></button>
          {ihubPresetButtons.map(preset => <button key={preset.id} type="button" className="motion-preset" onClick={() => addIhubPreset(preset.id)}><b>{IHUB_PRESET_LABELS[preset.id]}</b><small>{preset.hint}</small><span>+ Adicionar</span></button>)}
        </div>
        {motionElements.length > 0 && <div className="mg-element-list">
          {motionElements.map(item => <div key={item.id} className={"layer-manager-row" + (selectedElementId === item.id ? " selected" : "")} onClick={() => selectElement(item)}>
            <Shapes size={14}/><span>{MOTION_ELEMENT_LABELS[item.kind]} · {motionElementLabel(item)}</span>
            <button type="button" title="Visibilidade" onClick={event => { event.stopPropagation(); updateElement(item.id, { visible: item.visible === false }); }}><Eye size={13}/></button>
            <button type="button" title="Excluir elemento" onClick={event => { event.stopPropagation(); removeElement(item.id); }}><Trash2 size={13}/></button>
          </div>)}
        </div>}
        <div className="editor-panel-head mg-panel-head"><div><b><Layers size={14}/> Pré-composições</b><small>Agrupe camadas num template reutilizável (card, lower third…); editar a definição reflete em todas as instâncias.</small></div><span className="preview-live">{precomps.length} DEFINIÇÃO(ÕES)</span></div>
        <div className="mg-element-list">
          {textLayers.map(item => <label key={"text:" + item.id} className="layer-manager-row">
            <input type="checkbox" checked={markedPrecompLayers.includes("text:" + item.id)} onChange={() => toggleMarkedPrecompLayer("text:" + item.id)}/>
            <Type size={14}/><span>Texto · {(item.text || "Texto").slice(0, 28)}</span>
          </label>)}
          {motionElements.filter(item => item.kind !== "progress-bar").map(item => <label key={"element:" + item.id} className="layer-manager-row">
            <input type="checkbox" checked={markedPrecompLayers.includes("element:" + item.id)} onChange={() => toggleMarkedPrecompLayer("element:" + item.id)}/>
            <Shapes size={14}/><span>{MOTION_ELEMENT_LABELS[item.kind]} · {motionElementLabel(item)}</span>
          </label>)}
          {imageOverlays.map(item => <label key={"image:" + item.id} className="layer-manager-row">
            <input type="checkbox" checked={markedPrecompLayers.includes("image:" + item.id)} onChange={() => toggleMarkedPrecompLayer("image:" + item.id)}/>
            <Image size={14}/><span>Imagem · {assets.find(asset => asset.id === item.assetId)?.name || "Imagem sobreposta"}</span>
          </label>)}
          {!textLayers.length && !motionElements.some(item => item.kind !== "progress-bar") && !imageOverlays.length && <small className="layer-empty">Adicione textos, elementos ou imagens para agrupar.</small>}
        </div>
        <div className="motion-fields two">
          <label>Nome da pré-composição<input value={precompName} onChange={event => setPrecompName(event.target.value)} placeholder="Ex.: Card de expressão"/></label>
        </div>
        <button type="button" className="primary" disabled={!markedPrecompLayers.length} onClick={createPrecompFromMarked}>
          <Layers size={14}/> Criar pré-composição da seleção ({markedPrecompLayers.length})
        </button>
        <small>As camadas marcadas saem da timeline e voltam como uma instância no mesmo lugar (Ctrl+Z desfaz). Keyframes, efeitos e pai interno vão junto; legendas e barra de progresso não entram. Para editar as camadas da definição, use as ops da IA (define_precomp com o mesmo id).</small>
        {precomps.length > 0 && <div className="mg-element-list">
          {precomps.map(definition => <div key={definition.id} className="layer-manager-row">
            <Layers size={14}/><span>{definition.name} · {definition.layers.length} camada(s) · {(definition.durationMs / 1000).toFixed(1)}s</span>
            <button type="button" className="secondary-action" title="Adicionar instância na posição do cursor" onClick={() => addPrecompInstanceAtPlayhead(definition)}>Adicionar instância</button>
            <button type="button" title="Excluir definição e suas instâncias" onClick={() => removePrecompDefinition(definition)}><Trash2 size={13}/></button>
          </div>)}
        </div>}
        {precompInstances.length > 0 && <div className="mg-element-list">
          {precompInstances.map(instance => <div key={instance.id} className={"layer-manager-row" + (selectedPrecompInstanceId === instance.id ? " selected" : "")} onClick={() => { setSelectedPrecompInstanceId(instance.id); setPlayheadMs(instance.startMs); stopPlayback(); }}>
            <Layers size={14}/><span>{precomps.find(item => item.id === instance.precompId)?.name || "Pré-composição"} · {timeLabel(instance.startMs)}</span>
            <button type="button" title="Visibilidade" onClick={event => { event.stopPropagation(); updatePrecompInstance(instance.id, { visible: instance.visible === false }); }}><Eye size={13}/></button>
            <button type="button" title="Excluir instância" onClick={event => { event.stopPropagation(); removePrecompInstance(instance.id); }}><Trash2 size={13}/></button>
          </div>)}
        </div>}
        {selectedPrecompInstance && <div className="property-section">
          <b>Instância: {precomps.find(item => item.id === selectedPrecompInstance.precompId)?.name || "Pré-composição"}</b>
          <div className="motion-fields two">
            <label>Início (s)<input type="number" min="0" step="0.1" value={(selectedPrecompInstance.startMs / 1000).toFixed(1)} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { startMs: Math.max(0, Math.round(value * 1000)) }); }}/></label>
            <label>Posição X (%)<input type="number" step="1" value={Math.round(selectedPrecompInstance.x)} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { x: value }); }}/></label>
            <label>Posição Y (%)<input type="number" step="1" value={Math.round(selectedPrecompInstance.y)} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { y: value }); }}/></label>
            <label>Escala<input type="number" min="0" step="0.05" value={selectedPrecompInstance.scale} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { scale: Math.max(0, value) }); }}/></label>
            <label>Rotação (°)<input type="number" step="1" value={Math.round(selectedPrecompInstance.rotation)} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { rotation: value }); }}/></label>
            <label>Opacidade (0–1)<input type="number" min="0" max="1" step="0.05" value={selectedPrecompInstance.opacity} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) updatePrecompInstance(selectedPrecompInstance.id, { opacity: Math.max(0, Math.min(1, value)) }); }}/></label>
          </div>
          <small>X/Y 50/50, escala 1 e rotação 0 = posição original das camadas. Keyframes da instância e troca de texto por instância são via ops da IA (set_keyframes / textOverrides).</small>
          <ExpressionProperties expressions={selectedPrecompInstance.expressions} audioClips={audioClipOptions} onChange={expressions=>updatePrecompInstance(selectedPrecompInstance.id,{expressions})}/>
        </div>}
        {precompMessage && <div className="sound-library-message" role="status">{precompMessage}</div>}
      </>}
      {activeTool === "captions" && <>
        <div className="editor-panel-head"><div><b>Legendas</b><small>Transcreva, traduza, alinhe e edite as legendas neste painel.</small></div><span className="preview-live">{captions.length} LEGENDA(S)</span></div>

        <div className="caption-transcription-panel">
          <div className="caption-transcription-section">
            <div className="caption-transcription-title"><b>1. Preparar transcrição</b><small>Selecione um clipe de vídeo ou áudio na timeline para começar.</small></div>
            <div className="caption-transcription-source">
              <span>CLIPE VINCULADO À LEGENDA</span>
              <strong>{transcriptionTargetAsset && (transcriptionTargetAsset.kind === "video" || transcriptionTargetAsset.kind === "audio") ? transcriptionTargetAsset.name : "Nenhum clipe de áudio ou vídeo selecionado"}</strong>
              {transcription.transcriptionContext && <small>Trecho: {timeLabel(transcription.transcriptionContext.sourceStartMs)} – {timeLabel(transcription.transcriptionContext.sourceEndMs)}</small>}
            </div>
            <div className="caption-transcription-config">
              <label>Processamento<input value="Local · Faster-Whisper" readOnly aria-readonly="true"/></label>
              <label>Idioma<select value={transcription.transcriptionLanguage} onChange={event=>transcription.setTranscriptionLanguage(event.target.value)}><option value="">Detectar automaticamente</option><option value="pt">Português</option><option value="en">Inglês</option><option value="es">Espanhol</option><option value="fr">Francês</option></select></label>
              <label>Modelo local<select value={transcription.transcriptionModel} onChange={event=>transcription.setTranscriptionModel(event.target.value)}><option value="tiny">Tiny · mais rápido</option><option value="base">Base · leve</option><option value="small">Small · equilibrado</option><option value="medium">Medium · mais preciso</option><option value="large-v3">Large v3 · maior qualidade</option></select></label>
            </div>
            <div className="caption-transcription-actions">
              {!transcription.transcriptionContext ? <button className="primary" type="button" disabled={!transcriptionTargetClip||!transcriptionTargetAsset||(transcriptionTargetAsset.kind!=="video"&&transcriptionTargetAsset.kind!=="audio")||transcription.transcriptionBusy} onClick={()=>{if(transcriptionTargetClip&&transcriptionTargetAsset)onStartTranscription?.(transcriptionTargetAsset.id,{clipId:transcriptionTargetClip.id,timelineStartMs:transcriptionTargetClip.timelineStartMs,sourceStartMs:transcriptionTargetClip.sourceStartMs,sourceEndMs:transcriptionTargetClip.sourceEndMs});}}>
                <Captions size={14}/> Usar clipe selecionado
              </button> : <>
                <button className="primary" type="button" disabled={transcription.transcriptionBusy} onClick={()=>void transcription.transcribeSelectedMedia()}>
                  {transcription.transcriptionBusy?<><LoaderCircle className="spin" size={14}/> Transcrevendo...</>:<><Captions size={14}/> {transcription.transcriptionResult?"Reprocessar transcrição":"Transcrever clipe"}</>}
                </button>
                <button className="secondary-action" type="button" disabled={!transcriptionTargetClip||!transcriptionTargetAsset||(transcriptionTargetAsset.kind!=="video"&&transcriptionTargetAsset.kind!=="audio")||transcription.transcriptionBusy} onClick={()=>{if(transcriptionTargetClip&&transcriptionTargetAsset)onStartTranscription?.(transcriptionTargetAsset.id,{clipId:transcriptionTargetClip.id,timelineStartMs:transcriptionTargetClip.timelineStartMs,sourceStartMs:transcriptionTargetClip.sourceStartMs,sourceEndMs:transcriptionTargetClip.sourceEndMs});}}>Trocar clipe</button>
              </>}
              {!transcription.transcriptionResult&&<small>O mecanismo será preparado automaticamente no primeiro uso</small>}
            </div>
          </div>
          {transcription.transcriptionBusy&&transcription.transcriptionProgress&&<div className="transcription-progress"><div className="progress-heading"><b>{transcription.transcriptionProgress.message}</b><span>{Math.round(transcription.transcriptionProgress.percent)}%</span></div><div className="progress-track"><i style={{width:Math.max(0,Math.min(100,transcription.transcriptionProgress.percent))+"%"}}/></div><small>Blocos concluídos: {transcription.transcriptionProgress.completedChunks} de {transcription.transcriptionProgress.totalChunks}</small></div>}
          {transcription.transcriptionResult&&<div className="caption-transcription-section">
            <div className="caption-transcription-title"><b>2. Revisar e processar</b><small>{transcription.transcriptionResult.cues.length} trechos reconhecidos. Revise o texto antes de inserir.</small></div>
            <div className="transcription-review">
              {transcription.transcriptionResult.cues.map((cue,index)=><div className="transcription-review-cue" key={cue.id}>
                <small>{index+1} · {timeLabel(cue.startMs)} – {timeLabel(cue.endMs)}</small>
                <textarea aria-label={"Texto reconhecido "+(index+1)} value={cue.text} onChange={event=>transcription.updateTranscriptionCue(cue.id,event.target.value)}/>
                {transcription.transcriptionTranslations.find(item=>item.id===cue.id)&&<p className="transcription-review-translation">{transcription.transcriptionTranslations.find(item=>item.id===cue.id)?.translation}</p>}
              </div>)}
            </div>
            <button className="primary caption-insert-transcription" type="button" disabled={transcription.transcriptionInserted||transcription.alignmentBusy||transcription.externalPackageBusy} onClick={()=>transcription.insertTranscription()}><Captions size={14}/> {transcription.transcriptionInserted?"Legendas já inseridas na timeline":"3. Inserir legendas na timeline"}</button>
          </div>}
          <div className="caption-transcription-section">
            <div className="caption-transcription-title"><b>3. Tradução e alinhamento</b><small>Exporte o TXT para tradução externa, importe o JSON correspondente ou alinhe cada palavra com WhisperX antes de inserir.</small></div>
            <div className="caption-transcription-actions">
              <button className="secondary-action" type="button" disabled={!transcription.transcriptionResult||!transcription.transcriptionContext||transcription.alignmentBusy} onClick={()=>void transcription.alignTranscriptionWords()}>{transcription.alignmentBusy?<LoaderCircle className="spin" size={14}/>:null} Word by word · WhisperX</button>
              <button className="secondary-action" type="button" disabled={!transcription.transcriptionResult||!transcription.transcriptionContext||transcription.externalPackageBusy||transcription.alignmentBusy} onClick={()=>void transcription.downloadExternalPackage()}>{transcription.externalPackageBusy?<LoaderCircle className="spin" size={14}/>:<Download size={14}/>} Gerar TXT para IA externa</button>
              <button className="secondary-action" type="button" disabled={!transcription.externalSourceHash||transcription.alignmentBusy} onClick={()=>transcriptionTranslationInput.current?.click()}><Upload size={14}/> Importar JSON</button>
              <input ref={transcriptionTranslationInput} type="file" accept=".json,application/json" hidden onChange={event=>{const file=event.target.files?.[0];event.target.value="";void transcription.importExternalTranslation(file);}}/>
            </div>
          </div>
          {transcription.transcriptionMessage&&<div className="sound-library-message" role="status">{transcription.transcriptionMessage}</div>}
          <small className="transcription-privacy">O áudio é processado localmente no computador. O arquivo original não é modificado.</small>
        </div>
      </>}
      {activeTool === "templates" && <>
        <EditorStylePanel
          projectId={projectId}
          captionCount={captions.length}
          exporting={exporting}
          previewOpen={!!hfPreviewHtml}
          onApply={applyEditorPanelStyle}
          onPreview={() => void toggleHyperframesPreview()}
          onExport={() => void exportVideo()}
        />
        <Animation25dPanel
          projectId={projectId}
          elements={motionElements}
          motion={captions}
          playheadMs={playheadMs}
          exporting={exporting}
          previewOpen={!!hfPreviewHtml}
          onApply={applyAnimation25d}
          overlays={imageOverlays}
          assets={assets}
          mediaUrls={mediaUrls}
          onApplyDepth={applyDepth25d}
          onApplyRig={applyRig}
          onSyncOnsets={syncAnimation25dOnsets}
          onRedoScene={redoAnimation25dScene}
          onPreview={() => void toggleHyperframesPreview()}
          onExport={() => void exportVideo()}
        />
        <AnimationArea embedded appliedModeId={appliedAnimationModeId} onApplyMode={applyAnimationMode} />
        <CenaLabPanel projectId={projectId} />
        <div className="editor-panel-head"><div><b>Presets de cena</b><small>Layouts prontos com tipografia e posicionamento definidos.</small></div><span className="preview-live">{SCENE_TEMPLATES.length} MODELOS</span></div>
        <div className="scene-template-list">{SCENE_TEMPLATES.map(template => <article className="scene-template-card" key={template.id}>
          <div className="scene-template-preview" aria-hidden="true">{template.preview}</div>
          <b>{template.name}</b><small>{template.description}</small>
          <button className="primary" type="button" onClick={() => applySceneTemplate(template.id)}><Plus size={14}/> Aplicar na posição {timeLabel(playheadMs)}</button>
        </article>)}</div>
        <div className="scene-spec-tools">
          <div><b><FileJson size={15}/> Scene Spec JSON</b><small>Importe Scene Spec ou Super JSON do iHubEnglish. Legendas e tempos por palavra serão preservados.</small></div>
          <label className="secondary-action scene-spec-import"><Upload size={14}/> Importar JSON<input type="file" accept=".json,application/json" onChange={event => void importSceneSpec(event)}/></label>
          <button className="secondary-action" type="button" onClick={exportSceneSpec}><Download size={14}/> Exportar JSON</button>
        </div>
        {sceneSpecMessage && <div className="sound-library-message" role="status">{sceneSpecMessage}</div>}
      </>}
      {activeTool === "ai" && <>
        <div className="ttk-ai-bar">
          <Bot size={14}/>
          <b>Editar como IA</b>
          <span className="preview-live">{aiEditOn ? (aiEditPaths ? "LIGADO" : "LIGANDO…") : "DESLIGADO"}</span>
          <span className="ttk-ai-bar-status" role="status" title={aiEditStatus}>{aiEditStatus}</span>
          <button type="button" className="secondary-action" aria-expanded={aiEditDetailsOpen} onClick={() => setAiEditDetailsOpen(v => !v)}>{aiEditDetailsOpen ? "Recolher" : "Detalhes"}</button>
          <button type="button" className={aiEditOn ? "secondary-action" : "primary"} onClick={() => {
            if (aiEditOn) { setAiEditOn(false); setAiEditPaths(null); setAiEditStatus("Desligado."); }
            else { setAiEditOn(true); setAiEditStatus("Ligando o watcher…"); }
          }}>{aiEditOn ? "Desligar" : "Ligar modo IA"}</button>
        </div>
        {aiEditDetailsOpen && <div className="ai-edit-panel ttk-ai-details">
          <p>A IA edita a timeline escrevendo JSON — você vê acontecer aqui, sem cliques. Com o modo ligado, as operações em <b>ai-edit.json</b> na pasta deste projeto são aplicadas na hora nos textos, clipes de mídia e elementos animados. O resumo atual da timeline fica em <b>ai-edit-state.json</b> para ela ler.</p>
          {aiEditPaths && <div className="ai-edit-paths">
            <label>Operações (a IA escreve)<code>{aiEditPaths.editPath}</code></label>
            <label>Estado (a IA lê)<code>{aiEditPaths.statePath}</code></label>
          </div>}
          <div className="sound-library-message" role="status">{aiEditStatus}</div>
          <small>Operações: add_text, update, remove, clear_texts, import_scene_spec, move_clip, trim_clip, set_clip, remove_clip, add_media, add_element, update_element, remove_element, clear_elements, set_keyframes, clear_keyframes, set_effects, add_effect, clear_effects, set_parent, define_precomp, add_precomp_instance, remove_precomp_instance, set_expressions, clear_expressions, set_color_grade, clear_color_grade e assemble_novelinha (novelinha: trechos curtos de até 20s, um falante por trecho, legendas na safe area). Formato completo em docs/ai-edit.md. Legendas acompanham o clipe movido/aparado, como no arrastar manual.</small>
        </div>}
      </>}
      {activeTool === "effects" && <>
        <div className="editor-panel-head"><div><b>Transições e sons</b><small>Posicione o marcador na timeline, escolha uma transição e insira.</small></div></div>
        <div className="transition-library">
          {[{id:"fade-black",name:"Fade para preto",detail:"Entrada suave a partir do preto",symbol:"◐"},{id:"fade-white",name:"Fade para branco",detail:"Entrada suave a partir do branco",symbol:"◑"},{id:"flash",name:"Flash branco",detail:"Abertura rápida com clarão",symbol:"✦"}].map(item=><button type="button" key={item.id} className={"transition-library-item"+(selectedTransition===item.id?" selected":"")} onClick={()=>setSelectedTransition(item.id as TimelineClip["transitionType"])}><span>{item.symbol}</span><b>{item.name}</b><small>{item.detail}</small><em>{selectedTransition===item.id?"Selecionada":"Selecionar transição"}</em></button>)}
        </div>
        <div className="transition-insert-panel">
          <small>Posição do marcador: <b>{timeLabel(playheadMs)}</b></small>
          <button className="primary" type="button" onClick={insertSelectedTransition} disabled={!selectedTransition || !visualClips.length}><Plus size={14}/> Inserir transição</button>
        </div>
        <div className="editor-panel-head sound-library-heading"><div><b>Biblioteca de sons</b><small>{globalSounds.length} efeito(s) global(is), disponíveis em todos os projetos</small></div></div>
        <div className="sound-library-import">
          <label>Nome do efeito<input value={newSoundName} onChange={event => setNewSoundName(event.target.value)} placeholder="Ex.: Pop, Check, Whoosh"/></label>
          <button className="primary" onClick={() => void importGlobalSound()} disabled={soundBusy}><Plus size={14}/>{soundBusy ? "Importando..." : "Importar áudio"}</button>
          <small>MP3, WAV, OGG, M4A, AAC ou FLAC. O arquivo será copiado para a biblioteca global.</small>
        </div>
        {soundMessage && <div className="sound-library-message" role="status">{soundMessage}</div>}
        {globalSounds.length ? <div className="sound-library-list">{globalSounds.map(sound => <article className="sound-library-row" key={sound.id}>
          <div className="sound-library-icon"><AudioLines size={18}/></div><div className="sound-library-info"><b>{sound.name}</b><small>{sound.fileName}</small></div>
          <button className="icon-action" title="Ouvir efeito" onClick={() => { const audio = new Audio(soundUrls[sound.id]); void audio.play().catch(() => setSoundMessage("Não foi possível reproduzir este arquivo.")); }} disabled={!soundUrls[sound.id]}><Play size={14}/></button>
          <button className="icon-action danger" title="Excluir efeito" onClick={() => void removeGlobalSound(sound.id)}><Trash2 size={14}/></button>
        </article>)}</div> : <div className="editor-empty"><AudioLines size={24}/><b>Sua biblioteca está vazia</b><p>Importe efeitos reais para usar nas animações de texto.</p></div>}
      </>}
    </aside>
    <section className="editor-center">
      <div className="preview-stage"><div className="preview-media-frame" ref={previewFrameRef} style={isLesson ? { width: "min(680px,100%)", height: "auto", aspectRatio: "16 / 9" } : undefined}>{hfPreviewHtml && <iframe title="Preview HyperFrames (mesma composição do export)" srcDoc={hfPreviewHtml} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, zIndex: 60, background: "#000" }}/>}
        {!previewAsset ? <div className="preview-placeholder"><Play size={27}/><span>Seu vídeo aparecerá aqui</span><small>Adicione uma mídia à timeline para visualizar</small></div> :
          !previewUrl ? <div className="preview-placeholder"><span>Não foi possível carregar esta mídia.</span><small>{loadError || "Verifique se o arquivo continua na pasta do projeto."}</small></div> :
          previewAsset.kind === "video" ? <video key={previewAsset.id} ref={videoRef} src={previewUrl} preload="auto" playsInline muted={!!previewClip?.muted} style={{ objectFit: isLesson ? "contain" : undefined, opacity: previewOpacity, transition: "opacity 40ms linear", filter: previewClipFilter, clipPath: previewClipEffectsCss.clipPath, maskImage: previewClipEffectsCss.maskImage, WebkitMaskImage: previewClipEffectsCss.WebkitMaskImage, maskComposite: previewClipEffectsCss.maskComposite, WebkitMaskComposite: previewClipEffectsCss.WebkitMaskComposite }} onLoadedMetadata={event => { setLoadError(""); const measuredMs = Math.round(event.currentTarget.duration * 1000); if (Number.isFinite(measuredMs) && measuredMs > 0) { setMediaDurations(current => current[previewAsset.id] === measuredMs ? current : { ...current, [previewAsset.id]: measuredMs }); setClips(current => current.map(item => { if (item.assetId !== previewAsset.id) return item; const expand = item.sourceDurationMs == null && item.sourceEndMs === 30000; return { ...item, sourceDurationMs: measuredMs, sourceEndMs: expand ? measuredMs : Math.min(item.sourceEndMs, measuredMs) }; })); } const clip = activeVisualClip?.assetId === previewAsset.id ? activeVisualClip : visualClips.find(item => item.assetId === previewAsset.id && playheadMs >= item.timelineStartMs && playheadMs < clipEnd(item)); if (clip) { const rawTarget = Math.max(0, (clip.sourceStartMs + playheadMs - clip.timelineStartMs) / 1000); const target = measuredMs > 0 ? Math.min(rawTarget, Math.max(0, measuredMs / 1000 - 0.05)) : rawTarget; event.currentTarget.currentTime = Math.min(target + 0.04, Math.max(0.01, (measuredMs || 1000) / 1000 - 0.05)); } }} onCanPlay={event => { const clip = activeVisualClip?.assetId === previewAsset.id ? activeVisualClip : null; if (clip && !playing && !event.currentTarget.seeking) { const rawTarget = Math.max(0, (clip.sourceStartMs + playheadMs - clip.timelineStartMs) / 1000); const target = Number.isFinite(event.currentTarget.duration) && event.currentTarget.duration > 0 ? Math.min(rawTarget, Math.max(0, event.currentTarget.duration - 0.05)) : rawTarget; if (Math.abs(event.currentTarget.currentTime - target) > 0.15 || event.currentTarget.currentTime === 0) event.currentTarget.currentTime = Math.max(0.01, target); } }} onError={() => setLoadError("A prévia não conseguiu carregar este arquivo (caminho/codec). O arquivo continua no projeto; exportar funciona.")}/> :
          previewAsset.kind === "audio" ? <div className="audio-preview"><AudioLines size={48}/><b>{previewAsset.name}</b><span>Áudio na timeline</span></div> :
          <img src={previewUrl} alt={previewAsset.name} style={{ opacity: previewOpacity, transform: cameraTransform, transition: "opacity 40ms linear", filter: previewClipFilter, clipPath: previewClipEffectsCss.clipPath, maskImage: previewClipEffectsCss.maskImage, WebkitMaskImage: previewClipEffectsCss.WebkitMaskImage, maskComposite: previewClipEffectsCss.maskComposite, WebkitMaskComposite: previewClipEffectsCss.WebkitMaskComposite }}/>} {loadError && previewUrl && <div className="preview-load-error" role="alert">{loadError}</div>}
        {transitionWhiteOpacity > 0 && <div className="transition-preview-white" style={{opacity:transitionWhiteOpacity}}/>}
        {previewClipGradeCss.tintBackground && <div className="color-grade-tint" style={{background:previewClipGradeCss.tintBackground,opacity:previewClipGradeCss.tintOpacity}}/>}
        {previewClipGradeCss.vignetteBackground && <div className="color-grade-vignette" style={{background:previewClipGradeCss.vignetteBackground}}/>}
        {activeOverlays.map(item=>{const url=mediaUrls[item.assetId];if(!url&&!item.rig)return null;const entrance=imageOverlayEntranceState(item,playheadMs);const fx=effectsToCss(item.effects,previewScale);const gradeCss=colorGradeToCss(item.colorGrade);const overlayFilter=[gradeCss.filter,fx.filter].filter(Boolean).join(" ")||undefined;const resolved=resolveTransform(item,nullParents,playheadMs,envelopeForOwner);const entranceSlide=entrance.transform.replace("translate(-50%,-50%)","").trim();return <div key={item.id} className={"image-overlay-preview"+(selectedOverlayId===item.id?" selected":"")} style={{left:resolved.x+"%",top:resolved.y+"%",width:item.width*previewScale,height:item.height*previewScale,transform:`translate(-50%,-50%) rotate(${resolved.rotation}deg) scale(${resolved.scale}) ${entranceSlide}`,opacity:entrance.opacity*resolved.opacity}} onPointerDown={event=>{const instanceId=expandedPrecomps.instanceIdByLayerId[item.id];if(instanceId){event.preventDefault();event.stopPropagation();setSelectedPrecompInstanceId(instanceId);setActiveTool("text");return;}overlayPointerDown(event,item,(event.target as HTMLElement).closest(".image-overlay-handle")?"resize":"move");}} onPointerMove={overlayPointerMove} onPointerUp={overlayPointerUp} onPointerCancel={overlayPointerUp} onClick={event=>{event.stopPropagation();const instanceId=expandedPrecomps.instanceIdByLayerId[item.id];if(instanceId){setSelectedPrecompInstanceId(instanceId);setActiveTool("text");return;}setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);}}>{item.rig?<RigPreview tag={item.rig} relMs={playheadMs-item.startMs}/>:<img src={url} alt="Imagem sobreposta" draggable={false} style={{filter:overlayFilter,clipPath:fx.clipPath,maskImage:fx.maskImage,WebkitMaskImage:fx.WebkitMaskImage,maskComposite:fx.maskComposite,WebkitMaskComposite:fx.WebkitMaskComposite}}/>}{gradeCss.tintBackground&&<div className="color-grade-tint" style={{background:gradeCss.tintBackground,opacity:gradeCss.tintOpacity}}/>}{gradeCss.vignetteBackground&&<div className="color-grade-vignette" style={{background:gradeCss.vignetteBackground}}/>}{selectedOverlayId===item.id&&<span className="image-overlay-handle"/>}</div>;})}
        {previewMotion.map(item => {
          const fx = item.isCaption ? {} : effectsToCss(item.effects, previewScale, { allowStroke: true });
          const animationTimeMs = selectedMotion?.id === item.id && !playing && !hasAnyKeyframes(item.keyframes) && !item.expressions?.some(expression => expression.enabled) ? item.endMs : playheadMs;
          const animation = motionPreviewState(item, animationTimeMs, envelopeForOwner(item.startMs));
          // Parenting: centro/rotação/escala/opacidade finais (parenting.ts).
          const resolved = item.isCaption ? null : resolveTransform(item, nullParents, animationTimeMs, envelopeForOwner);
          return <div key={item.id} className={"motion-overlay motion-" + item.preset + (item.isCaption ? " caption-overlay" : "") + (selectedMotionId === item.id ? " motion-selected" : "")} style={{ "--motion-color": item.color, "--motion-accent": item.accent, "--motion-size": (item.fontSize * previewScale) + "px", "--motion-x": (resolved?.hasParent ? resolved.x : item.x) + "%", "--motion-y": (resolved?.hasParent ? resolved.y : item.y) + "%" , width: item.isCaption ? Math.min(format.caption.widthPct, item.captionWidth ?? format.caption.widthPct) + "%" : format.cardMaxWidthPx * previewScale, maxWidth: "100%", transform: item.isCaption ? "translate(-50%,-50%)" : item.textAlign === "left" ? "translate(0,-50%)" : item.textAlign === "right" ? "translate(-100%,-50%)" : "translate(-50%,-50%)" } as CSSProperties}>
            <span className={"motion-content-group anchor-" + (item.lucideIconAnchor || "left")} style={{ display: "block", width: "100%", maxWidth: "100%", whiteSpace: "pre-wrap", overflowWrap: "break-word", alignItems: "center", justifyContent: "center", gap: Math.max(4, (item.lucideIconSize ?? item.fontSize) * previewScale * 0.22), flexDirection: item.lucideIconAnchor === "top" ? "column" : item.lucideIconAnchor === "bottom" ? "column-reverse" : item.lucideIconAnchor === "right" ? "row-reverse" : "row", transform: resolved?.hasParent ? `rotate(${resolved.rotation}deg) scale(${resolved.scale}) ${animation.transform === "none" ? "" : animation.transform}` : `translate(${animation.keyframe.translateXPx * previewScale}px, ${animation.keyframe.translateYPx * previewScale}px) rotate(${animation.keyframe.rotation}deg) ${animation.transform === "none" ? "" : animation.transform} scale(${animation.keyframe.scaleFactor})`, transformOrigin: item.textAlign === "left" ? "left center" : item.textAlign === "right" ? "right center" : "center center", opacity: Math.max(0, Math.min(1, animation.opacity * (resolved?.hasParent ? resolved.opacity : animation.keyframe.opacityFactor))), willChange: "transform,opacity", filter: fx.filter, clipPath: fx.clipPath, maskImage: fx.maskImage, WebkitMaskImage: fx.WebkitMaskImage, maskComposite: fx.maskComposite, WebkitMaskComposite: fx.WebkitMaskComposite, WebkitTextStroke: fx.WebkitTextStroke }} onPointerDown={event => { const instanceId = expandedPrecomps.instanceIdByLayerId[item.id]; if (instanceId) { event.preventDefault(); event.stopPropagation(); setSelectedPrecompInstanceId(instanceId); setActiveTool("text"); return; } if(item.locked)return; selectMotionItem(item); event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return; const rect = event.currentTarget.closest(".preview-media-frame")?.getBoundingClientRect(); if (!rect) return; const pointerX = ((event.clientX - rect.left) / rect.width) * 100; const pointerY = ((event.clientY - rect.top) / rect.height) * 100; if (item.isCaption) { updateMotion(item.id, { y: Math.max(0, Math.min(100, pointerY)) }); return; } const parent = resolveParentTransform(item, nullParents, playheadMs); if (parent.hasParent) { const designPx = inverseTransformVectorPx(parent, pointerX / 100 * format.width - parent.tx, pointerY / 100 * format.height - parent.ty); updateMotion(item.id, { x: Math.max(0, Math.min(100, designPx.x / format.width * 100)), y: Math.max(0, Math.min(100, designPx.y / format.height * 100)) }); return; } updateMotion(item.id, { x: Math.max(0, Math.min(100, pointerX)), y: Math.max(0, Math.min(100, pointerY)) }); }} onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onClick={event=>{event.stopPropagation();const instanceId=expandedPrecomps.instanceIdByLayerId[item.id];if(instanceId){setSelectedPrecompInstanceId(instanceId);setActiveTool("text");return;}selectMotionItem(item);}}>
              {item.lucideIconName && lucideIconLibrary[item.lucideIconName as LucideIconName] && (() => { const IconView = lucideIconLibrary[item.lucideIconName as LucideIconName]; return <IconView size={(item.lucideIconSize ?? item.fontSize) * previewScale} color={item.lucideIconColor || item.accent} strokeWidth={2.2} aria-hidden="true"/>; })()}
              <span className="motion-main-text" style={{fontFamily:item.fontFamily || "Arial",fontWeight:(item.fontWeight || 900) >= 700 ? 700 : 400,fontSize:fitFontSizeToSafeBox(item.text, item.fontSize, format.cardMaxWidthPx - 64) * previewScale,textAlign:item.textAlign || "center",background:item.isCaption ? captionBackgroundRgba(item.captionBackgroundColor,item.captionBackgroundOpacity) : "transparent",padding:item.isCaption ? `${item.captionPaddingEm ?? 0.32}em .55em` : "0",borderRadius:"0",boxDecorationBreak:"clone",WebkitBoxDecorationBreak:"clone",display:"block",width:"100%",maxWidth:"100%",boxSizing:"border-box",whiteSpace:"pre-wrap",overflowWrap:"break-word",lineHeight:1.18,textShadow:item.isCaption ? undefined : "0 3px 18px rgba(0,0,0,.85),0 1px 3px rgba(0,0,0,.9)"}}>{item.captionMode === "karaoke" && item.captionWords?.length ? (() => {
                const previewWords = captionWordsForKaraoke(item.captionWords, item.captionEnglish || item.text, item.startMs, item.endMs);
                const captionPlayheadMs = playheadMs >= item.startMs && playheadMs < item.endMs
                  ? playheadMs
                  : selectedMotion?.id === item.id && !playing ? item.startMs : playheadMs;
                const semanticGroups = captionSemanticGroups(previewWords);
                const activeGroupId = semanticGroups.find(group => captionPlayheadMs >= group.startMs && captionPlayheadMs < group.endMs)?.id;
                return <><span>{previewWords.map((word, index) => {
                  const active = captionPlayheadMs >= word.startMs && captionPlayheadMs < word.endMs;
                  return <span key={index} style={{ color: active ? item.accent : item.color, textShadow: active ? "0 0 12px " + item.accent : "none" }}>{word.text}{index < previewWords.length - 1 ? " " : ""}</span>;
                })}</span>{(semanticGroups.length > 0 || item.captionTranslation) && <><br/><span style={{color:item.color,fontSize:"0.72em"}}>{semanticGroups.length ? semanticGroups.map((group,index) => <span key={group.id} style={{color:group.id===activeGroupId?item.accent:"#d8d4df",textShadow:group.id===activeGroupId?"0 0 10px "+item.accent:"none"}}>{group.text}{index<semanticGroups.length-1?" ":""}</span>) : item.captionTranslation}</span></>}</>;
              })() : item.captionTranslation && item.captionMode !== "source" ? <>{item.captionEnglish || item.text}<br/><span style={{color:item.color,fontSize:"0.72em"}}>{item.captionTranslation}</span></>  : animation.units ? animation.units.map((unit, unitIndex) => unit.lineBreak ? <br key={unitIndex}/> : <span key={unitIndex} style={{ display: "inline-block", whiteSpace: "pre", color: unit.accent ? item.accent : item.color, opacity: unit.opacity, transform: `translate(${unit.translateXPx * previewScale}px, ${unit.translateYPx * previewScale}px) scale(${unit.scale})`, willChange: "transform,opacity" }}>{unit.text}</span>) : animation.segments ? animation.segments.map((seg, segIndex) => <span key={segIndex} style={{ color: seg.accent ? item.accent : item.color }}>{seg.text}</span>) : animation.text}</span>
            </span>
          </div>;
        })}
        <ElementPreview elements={previewElements} playheadMs={playheadMs} previewScale={previewScale} totalDurationMs={totalDuration} selectedElementId={selectedElementId} playing={playing} envelopeFor={envelopeForOwner}/>
        {safeAreaGuide && (isLesson
          ? <div className="tiktok-safe-area" aria-hidden="true"><div className="tiktok-safe-useful" style={{ left: format.safeArea.left + "%", top: format.safeArea.top + "%", width: (format.safeArea.right - format.safeArea.left) + "%", height: (format.safeArea.bottom - format.safeArea.top) + "%" }}><span>área útil 16:9</span></div></div>
          : <div className="tiktok-safe-area" aria-hidden="true">
          {TIKTOK_SAFE_AREA.zones.map(zone => <div key={zone.id} className="tiktok-safe-zone" title={zone.label} style={{ left: zone.left + "%", top: zone.top + "%", width: (zone.right - zone.left) + "%", height: (zone.bottom - zone.top) + "%" }}/>)}
          <div className="tiktok-safe-useful" style={{ left: TIKTOK_SAFE_AREA.useful.left + "%", top: TIKTOK_SAFE_AREA.useful.top + "%", width: (TIKTOK_SAFE_AREA.useful.right - TIKTOK_SAFE_AREA.useful.left) + "%", height: (TIKTOK_SAFE_AREA.useful.bottom - TIKTOK_SAFE_AREA.useful.top) + "%" }}><span>área útil</span></div>
        </div>)}
      </div></div>
      <div className="editor-transport">
        <button className="transport-button" title="Voltar ao início" onClick={() => { stopPlayback(); seekTo(0); }}><SkipBack size={15}/></button>
        <button className="transport-play" onClick={togglePlayback} disabled={!clips.length}>{playing ? <Pause size={17}/> : <Play size={17} fill="currentColor"/>}{playing ? "Pausar" : "Reproduzir"}</button>
        <button className="transport-button" title="Avançar 5 segundos" onClick={() => seekTo(playheadMs + 5000)}><SkipForward size={15}/></button>
        <span className="transport-time">{timeLabel(playheadMs)} / {timeLabel(totalDuration)}</span><button type="button" className="secondary-action" aria-pressed={safeAreaGuide} title={isLesson ? "Guia de área segura 16:9 (só preview, não exporta)" : "Guia de área segura do TikTok (só preview, não exporta)"} onClick={() => { const next = !safeAreaGuide; setSafeAreaGuide(next); try { localStorage.setItem("nova-tiktok-safe-area", next ? "on" : "off"); } catch { /* sem persistência */ } }}>Área segura {safeAreaGuide ? "on" : "off"}</button>{(() => { const outside = isLesson ? 0 : previewMotion.filter(item => !item.isCaption && isOutsideTikTokSafeArea(item.x, item.y)).length; return outside ? <span className="safe-area-warning" title="Texto com centro fora da área útil do TikTok (pode ficar sob a interface)">{outside} texto(s) fora da área útil</span> : null; })()}<button className="secondary-action" onClick={() => void toggleHyperframesPreview()} title="Mesma composição HTML/GSAP do export HyperFrames">{hfPreviewHtml ? "Fechar preview HF" : "Preview HyperFrames"}</button><button className="secondary-action" onClick={exportIHubSuperJson} disabled={!captions.length} title="Exportar legendas, tempos e grupos semânticos para o iHubEnglish"><FileJson size={14}/> Super JSON</button><button className="primary export-inline" onClick={() => void exportVideo()} disabled={exporting || (!clips.length && !motion.length)} title={!visualClips.length ? "Sem vídeo/imagem: exporta com fundo escuro, narração e textos" : undefined}>{exporting ? <LoaderCircle className="spin" size={15}/> : <Download size={15}/>} {exporting ? "Exportando..." : "Exportar MP4"}</button>
      </div>
      {exporting && <div className="export-progress" role="status" aria-label={`Exportando vídeo: ${Math.floor(exportProgress)}%`}><div className="export-progress-track"><div className="export-progress-fill" style={{ width: `${exportProgress}%` }}/></div><span>{Math.floor(exportProgress)}%</span></div>}{exportMessage && <div className="export-status export-error" role="alert">{exportMessage}</div>}
    </section>
    <aside className="editor-properties">
      <div className="editor-panel-head layer-panel-heading"><div><b><Layers size={14}/> Camadas</b><small>Visibilidade, bloqueio e ordem</small></div></div>
      <div className="layer-manager">
        <details className="layer-manager-group"><summary>Imagens</summary>{[...imageOverlays].reverse().map((item,ri)=>{const index=imageOverlays.length-1-ri;return <div key={item.id} className={"layer-manager-row"+(selectedOverlayId===item.id?" selected":"")} onClick={()=>{setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);setSelectedElementId(null);}}><Image size={14}/><span>{assets.find(asset=>asset.id===item.assetId)?.name||"Imagem"}</span><button type="button" title="Visibilidade" onClick={event=>{event.stopPropagation();updateOverlay(item.id,{visible:item.visible===false});}}><Eye size={13}/></button><button type="button" title="Bloquear" onClick={event=>{event.stopPropagation();updateOverlay(item.id,{locked:!item.locked});}}>{item.locked?<ShieldCheck size={13}/>:<MousePointer2 size={13}/>}</button><button type="button" title="Subir camada" disabled={index===imageOverlays.length-1} onClick={event=>{event.stopPropagation();moveOverlayLayer(item.id,1);}}>↑</button><button type="button" title="Descer camada" disabled={index===0} onClick={event=>{event.stopPropagation();moveOverlayLayer(item.id,-1);}}>↓</button></div>;})}{!imageOverlays.length&&<small className="layer-empty">Nenhuma imagem</small>}</details>
        <details className="layer-manager-group"><summary>Textos e composições</summary>{[...textLayers].reverse().map(item=>{const index=motion.findIndex(layer=>layer.id===item.id);return <div key={item.id} className={"layer-manager-row"+(selectedMotionId===item.id?" selected":"")} onClick={()=>selectMotionItem(item)}><Type size={14}/><span>{(item.text||"Texto").slice(0,24)}</span><button type="button" title="Visibilidade" onClick={event=>{event.stopPropagation();updateMotion(item.id,{visible:item.visible===false});}}><Eye size={13}/></button><button type="button" title="Bloquear" onClick={event=>{event.stopPropagation();updateMotion(item.id,{locked:!item.locked});}}>{item.locked?<ShieldCheck size={13}/>:<MousePointer2 size={13}/>}</button><button type="button" title="Subir camada" disabled={index===motion.length-1} onClick={event=>{event.stopPropagation();moveMotionLayer(item.id,1);}}>↑</button><button type="button" title="Descer camada" disabled={index===0} onClick={event=>{event.stopPropagation();moveMotionLayer(item.id,-1);}}>↓</button></div>;})}{!textLayers.length&&<small className="layer-empty">Nenhum texto ou composição</small>}</details>
         <details className="layer-manager-group"><summary>Transcrição e legendas</summary>{[...captions].reverse().map(item=>{const index=motion.findIndex(layer=>layer.id===item.id);return <div key={item.id} className={"layer-manager-row"+(selectedMotionId===item.id?" selected":"")} onClick={()=>selectMotionItem(item)}><Captions size={14}/><span>{(item.captionEnglish||item.text||"Legenda").slice(0,24)}</span><button type="button" title="Visibilidade" onClick={event=>{event.stopPropagation();updateMotion(item.id,{visible:item.visible===false});}}><Eye size={13}/></button><button type="button" title="Bloquear" onClick={event=>{event.stopPropagation();updateMotion(item.id,{locked:!item.locked});}}>{item.locked?<ShieldCheck size={13}/>:<MousePointer2 size={13}/>}</button><button type="button" title="Subir camada" disabled={index===motion.length-1} onClick={event=>{event.stopPropagation();moveMotionLayer(item.id,1);}}>↑</button><button type="button" title="Descer camada" disabled={index===0} onClick={event=>{event.stopPropagation();moveMotionLayer(item.id,-1);}}>↓</button></div>;})}{!captions.length&&<small className="layer-empty">Nenhuma legenda</small>}</details>
        <details className="layer-manager-group"><summary>Elementos de motion graphics</summary>{[...motionElements].reverse().map(item=><div key={item.id} className={"layer-manager-row"+(selectedElementId===item.id?" selected":"")} onClick={()=>selectElement(item)}><Shapes size={14}/><span>{motionElementLabel(item)}</span><button type="button" title="Visibilidade" onClick={event=>{event.stopPropagation();updateElement(item.id,{visible:item.visible===false});}}><Eye size={13}/></button><button type="button" title="Excluir elemento" onClick={event=>{event.stopPropagation();removeElement(item.id);}}><Trash2 size={13}/></button></div>)}{!motionElements.length&&<small className="layer-empty">Nenhum elemento</small>}</details>
      </div>
      {activeTool === "captions" && <details className="property-section caption-global-style"><summary>Estilo global das legendas</summary>
          <small>Uma configuração para todos os blocos, incluindo transcrição e tradução. No modo karaokê, cada palavra muda para a cor de destaque no instante definido pela sincronização. Legendas sem tempo por palavra continuam em texto normal. Também será aplicada às próximas legendas criadas.</small>
          <div className="motion-fields two">
            <label>Modo da legenda<select value={captionGlobalStyle.captionMode} onChange={event=>updateGlobalCaptionStyle({captionMode:event.target.value as MotionGraphic["captionMode"]})}><option value="source">Texto original</option><option value="bilingual">Bilíngue</option><option value="karaoke">Karaokê: destacar palavra sincronizada</option></select></label>
            <label>Fonte<select value={captionGlobalStyle.fontFamily} onChange={event=>updateGlobalCaptionStyle({fontFamily:event.target.value})}><option value="Arial">Arial</option><option value="Georgia">Georgia</option><option value="Impact">Impact</option><option value="Trebuchet MS">Trebuchet MS</option><option value="Verdana">Verdana</option><option value="Courier New">Courier New</option></select></label>
            <label>Tamanho da fonte<input type="number" min="18" max="180" value={captionGlobalStyle.fontSize} onChange={event=>updateGlobalCaptionStyle({fontSize:Math.max(18,Math.min(180,Number(event.target.value)||18))})}/></label>
            <label>Peso<select value={captionGlobalStyle.fontWeight} onChange={event=>updateGlobalCaptionStyle({fontWeight:Number(event.target.value)})}><option value={400}>Normal</option><option value={600}>Semibold</option><option value={700}>Negrito</option><option value={900}>Extra negrito</option></select></label>
            <label>Alinhamento<select value={captionGlobalStyle.textAlign} onChange={event=>updateGlobalCaptionStyle({textAlign:event.target.value as MotionGraphic["textAlign"]})}><option value="left">Esquerda</option><option value="center">Centralizado</option><option value="right">Direita</option></select></label>
          </div>
          <div className="caption-style-controls">
            <label>Posição horizontal <strong>{Math.round(captionGlobalStyle.x)}%</strong><input type="range" min="10" max="90" value={captionGlobalStyle.x} onChange={event=>updateGlobalCaptionStyle({x:Number(event.target.value)})}/></label>
            <label>Posição vertical <strong>{Math.round(captionGlobalStyle.y)}%</strong><input type="range" min="0" max="100" value={captionGlobalStyle.y} onChange={event=>updateGlobalCaptionStyle({y:Number(event.target.value)})}/></label>
            <label>Largura do bloco <strong>{captionGlobalStyle.captionWidth}%</strong><input type="range" min="40" max="100" value={captionGlobalStyle.captionWidth} onChange={event=>updateGlobalCaptionStyle({captionWidth:Number(event.target.value)})}/></label>
            <label>Fundo <input type="color" value={captionGlobalStyle.captionBackgroundColor} onChange={event=>updateGlobalCaptionStyle({captionBackgroundColor:event.target.value})}/></label>
            <label>Opacidade do fundo <strong>{Math.round(captionGlobalStyle.captionBackgroundOpacity*100)}%</strong><input type="range" min="0" max="100" value={Math.round(captionGlobalStyle.captionBackgroundOpacity*100)} onChange={event=>updateGlobalCaptionStyle({captionBackgroundOpacity:Number(event.target.value)/100})}/></label>
            <label>Espaçamento interno <strong>{captionGlobalStyle.captionPaddingEm.toFixed(2)} em</strong><input type="range" min="0" max="1" step="0.02" value={captionGlobalStyle.captionPaddingEm} onChange={event=>updateGlobalCaptionStyle({captionPaddingEm:Number(event.target.value)})}/></label>
          </div>
          <div className="motion-colors"><label>Cor do texto<input type="color" value={captionGlobalStyle.color} onChange={event=>updateGlobalCaptionStyle({color:event.target.value})}/></label><label>Cor do destaque<input type="color" value={captionGlobalStyle.accent} onChange={event=>updateGlobalCaptionStyle({accent:event.target.value})}/></label></div>
          <small>As alterações são aplicadas imediatamente a todas as legendas deste projeto e salvas automaticamente.</small>
        </details>}
      {selectedElement ? <ElementProperties element={selectedElement} elements={motionElements} playheadMs={playheadMs} audioClips={audioClipOptions} onChange={patch => updateElement(selectedElement.id, patch)} onDelete={() => removeElement(selectedElement.id)} onDuplicate={() => duplicateElement(selectedElement)}/> : selectedOverlay ? <><div className="editor-panel-head"><div><b>Imagem sobreposta</b><small>Camada independente</small></div></div><div className="properties-scroll"><div className="property-section"><b>Dimensões proporcionais</b><label>Largura <strong>{Math.round(selectedOverlay.width)} px</strong><input type="range" min="60" max={format.width} value={selectedOverlay.width} onChange={event=>{const width=Number(event.target.value);updateOverlay(selectedOverlay.id,{width,height:width/(selectedOverlay.width/Math.max(1,selectedOverlay.height))});}}/></label><small>Arraste a alça no canto inferior direito para redimensionar diretamente no preview.</small></div><div className="property-section"><b>Animação de entrada</b><label>Estilo<select value={selectedOverlay.entranceAnimation||"none"} onChange={event=>updateOverlay(selectedOverlay.id,{entranceAnimation:event.target.value as ImageOverlay["entranceAnimation"]})}><option value="none">Sem animação</option><option value="fade">Aparecer suavemente</option><option value="slide-left">Entrar pela esquerda</option><option value="slide-right">Entrar pela direita</option><option value="slide-up">Entrar por baixo</option><option value="slide-down">Entrar por cima</option></select></label>{(selectedOverlay.entranceAnimation||"none")!=="none"&&<label>Duração <strong>{((selectedOverlay.entranceDurationMs??600)/1000).toFixed(1)} s</strong><input type="range" min="100" max="2000" step="100" value={selectedOverlay.entranceDurationMs??600} onChange={event=>updateOverlay(selectedOverlay.id,{entranceDurationMs:Number(event.target.value)})}/></label>}</div><div className="property-section"><b>Tempo</b><label>Início (s)<input type="number" min="0" step="0.1" value={(selectedOverlay.startMs/1000).toFixed(1)} onChange={event=>updateOverlay(selectedOverlay.id,{startMs:Math.max(0,Number(event.target.value)*1000)})}/></label><label>Saída (s)<input type="number" min={(selectedOverlay.startMs+100)/1000} step="0.1" value={(selectedOverlay.endMs/1000).toFixed(1)} onChange={event=>{const value=Number(event.target.value);if(Number.isFinite(value))updateOverlay(selectedOverlay.id,{endMs:Math.max(selectedOverlay.startMs+100,value*1000)});}}/></label><div className="overlay-duration-actions"><button type="button" title="Diminuir saída em 0,1 segundo" disabled={selectedOverlay.endMs<=selectedOverlay.startMs+100} onClick={()=>updateOverlay(selectedOverlay.id,{endMs:Math.max(selectedOverlay.startMs+100,selectedOverlay.endMs-100)})}>− 0,1 s</button><button type="button" title="Aumentar saída em 0,1 segundo" onClick={()=>updateOverlay(selectedOverlay.id,{endMs:selectedOverlay.endMs+100})}>+ 0,1 s</button><button type="button" title="Estender a imagem até o fim do restante da timeline" onClick={()=>updateOverlay(selectedOverlay.id,{endMs:Math.max(selectedOverlay.startMs+100,timelineContentEndMs)})}>Até o fim da timeline</button></div></div><div className="property-section"><b>Efeito sonoro da imagem</b><label>Som<select value={selectedOverlay.soundId||""} onChange={event=>updateOverlay(selectedOverlay.id,{soundId:event.target.value})}><option value="">Sem efeito sonoro</option>{globalSounds.map(sound=><option key={sound.id} value={sound.id}>{sound.name}</option>)}</select></label><label>Volume <strong>{selectedOverlay.soundVolume}%</strong><input type="range" min="0" max="100" value={selectedOverlay.soundVolume} onChange={event=>updateOverlay(selectedOverlay.id,{soundVolume:Number(event.target.value)})}/></label></div><div className="property-section"><b>Posição</b><label>Horizontal (%)<input type="range" min="0" max="100" value={selectedOverlay.x} onChange={event=>updateOverlay(selectedOverlay.id,{x:Number(event.target.value)})}/></label><label>Vertical (%)<input type="range" min="0" max="100" value={selectedOverlay.y} onChange={event=>updateOverlay(selectedOverlay.id,{y:Number(event.target.value)})}/></label></div><ParentProperties childId={selectedOverlay.id} parentId={selectedOverlay.parentId} elements={motionElements} onChange={parentId=>updateOverlay(selectedOverlay.id,{parentId})}/><ColorGradeProperties grade={selectedOverlay.colorGrade} onChange={colorGrade=>updateOverlay(selectedOverlay.id,{colorGrade})} onPickLut={pickColorGradeLut}/><EffectProperties effects={selectedOverlay.effects} allowStroke={false} onChange={effects=>updateOverlay(selectedOverlay.id,{effects})}/><button className="danger-action property-delete" onClick={()=>removeOverlay(selectedOverlay.id)}>Excluir imagem</button></div></> : selectedMotion ? <>
        <div className="editor-panel-head"><div><b>{selectedMotion.isCaption ? "Propriedades da legenda" : "Propriedades do texto"}</b><small>{selectedMotion.isCaption ? "Conteúdo falado, estilo, fundo e sincronização." : "Tipografia, composição, animação e efeitos."}</small></div></div>
        {selectedMotion.isCaption && <div className="caption-quick-actions">
          <button type="button" className="secondary-action" onClick={splitSelectedCaption} title="Dividir legenda"><Scissors size={12}/> Dividir</button>
          <button type="button" className="secondary-action" onClick={()=>mergeSelectedCaption("previous")} disabled={!captions.some(item=>item.id!==selectedMotion.id&&item.endMs<=selectedMotion.startMs)} title="Mesclar com a anterior">Mesclar ant.</button>
          <button type="button" className="secondary-action" onClick={()=>mergeSelectedCaption("next")} disabled={!captions.some(item=>item.id!==selectedMotion.id&&item.startMs>=selectedMotion.endMs)} title="Mesclar com a próxima">Mesclar próx.</button>
          <button type="button" className="secondary-action" onClick={duplicateSelectedCaption} title="Duplicar legenda"><Copy size={12}/> Duplicar</button>{timingTargetClip && timingTargetAsset?.kind === "video" && timingTargetUrl && <button type="button" className="secondary-action" onClick={() => setTimingAdjusterOpen(true)} title="Abrir editor especializado de sincronização"><Clock3 size={12}/> Ajustar timing</button>}
        </div>}
        <div className="properties-scroll">
          {selectedMotion.isCaption ? <>
            <details open className="property-section"><summary>Conteúdo e idioma</summary>
                <label>Modo<select value={selectedMotion.captionMode || (selectedMotion.captionTranslation ? "bilingual" : "source")} onChange={event=>updateMotion(selectedMotion.id,{captionMode:event.target.value as MotionGraphic["captionMode"]})}><option value="source">Original</option><option value="bilingual" disabled={!selectedMotion.captionTranslation}>Original + tradução</option><option value="karaoke">Karaoke por palavra</option></select></label>
              <label>Texto original<textarea className="motion-textarea" rows={5} value={selectedMotion.captionEnglish || selectedMotion.text} onChange={event=>updateMotion(selectedMotion.id,{text:event.target.value,captionEnglish:event.target.value})} maxLength={1200}/></label>
              <label>Tradução<textarea className="motion-textarea" rows={3} value={selectedMotion.captionTranslation || ""} onChange={event=>updateMotion(selectedMotion.id,{captionTranslation:event.target.value})} maxLength={1200} placeholder="Texto traduzido"/></label>
            </details>
            <details open className="property-section"><summary>Estilo da legenda</summary>
              <label>Fonte<select value={selectedMotion.fontFamily || "Arial"} onChange={event=>updateMotion(selectedMotion.id,{fontFamily:event.target.value})}><option value="Arial">Arial</option><option value="Georgia">Georgia</option><option value="Impact">Impact</option><option value="Trebuchet MS">Trebuchet MS</option><option value="Verdana">Verdana</option><option value="Courier New">Courier New</option></select></label>
              <label>Tamanho<input type="number" min="18" max="180" value={selectedMotion.fontSize} onChange={event=>updateMotion(selectedMotion.id,{fontSize:Math.max(18,Math.min(180,Number(event.target.value)))})}/></label>
              <label>Peso<select value={selectedMotion.fontWeight || 900} onChange={event=>updateMotion(selectedMotion.id,{fontWeight:Number(event.target.value)})}><option value={400}>Normal</option><option value={600}>Semibold</option><option value={700}>Negrito</option><option value={900}>Extra negrito</option></select></label>
              <label>Alinhamento<select value={selectedMotion.textAlign || "center"} onChange={event=>updateMotion(selectedMotion.id,{textAlign:event.target.value as MotionGraphic["textAlign"]})}><option value="left">Esquerda</option><option value="center">Centralizado</option><option value="right">Direita</option></select></label>
              <div className="motion-colors"><label>Texto<input type="color" value={selectedMotion.color} onChange={event=>updateMotion(selectedMotion.id,{color:event.target.value})}/></label><label>Palavra ativa<input type="color" value={selectedMotion.accent} onChange={event=>updateMotion(selectedMotion.id,{accent:event.target.value})}/></label></div>
              <button type="button" className="secondary-action caption-apply-all" onClick={applySelectedCaptionStyleToAll}><Copy size={13}/> Aplicar este estilo a todas as legendas</button>
              <button type="button" className="secondary-action caption-apply-all" onClick={applySelectedCaptionStyleToSelection} disabled={!captions.some(item=>selectedMembers.includes("motion:"+item.id))}><Copy size={13}/> Aplicar às legendas selecionadas</button>
              <div className="caption-style-controls"><b>Fundo e área</b>
                <label>Cor do fundo<input type="color" value={selectedMotion.captionBackgroundColor || "#000000"} onChange={event=>updateMotion(selectedMotion.id,{captionBackgroundColor:event.target.value})}/></label>
                <label>Opacidade <strong>{Math.round((selectedMotion.captionBackgroundOpacity ?? 0.76)*100)}%</strong><input type="range" min="0" max="100" value={Math.round((selectedMotion.captionBackgroundOpacity ?? 0.76)*100)} onChange={event=>updateMotion(selectedMotion.id,{captionBackgroundOpacity:Number(event.target.value)/100})}/></label>
                <label>Largura <strong>{selectedMotion.captionWidth ?? 90}%</strong><input type="range" min="60" max="100" value={selectedMotion.captionWidth ?? 90} onChange={event=>updateMotion(selectedMotion.id,{captionWidth:Number(event.target.value)})}/></label>
                <label>Espaçamento interno <strong>{(selectedMotion.captionPaddingEm ?? 0.32).toFixed(2)} em</strong><input type="range" min="0" max="1" step="0.02" value={selectedMotion.captionPaddingEm ?? 0.32} onChange={event=>updateMotion(selectedMotion.id,{captionPaddingEm:Number(event.target.value)})}/></label>
              </div>
            </details>
            <details open className="property-section"><summary>Tempo e posição</summary>
              <div className="motion-fields two"><label>Início (s)<input type="number" min="0" step="0.1" value={(selectedMotion.startMs/1000).toFixed(1)} onChange={event=>updateMotion(selectedMotion.id,{startMs:Math.max(0,Number(event.target.value)*1000)})}/></label><label>Saída (s)<input type="number" min={(selectedMotion.startMs/1000+0.3).toFixed(1)} step="0.1" value={(selectedMotion.endMs/1000).toFixed(1)} onChange={event=>updateMotion(selectedMotion.id,{endMs:Math.max(selectedMotion.startMs+300,Number(event.target.value)*1000)})}/></label></div>
              <label>Vertical <strong>{Math.round(selectedMotion.y)}%</strong><input type="range" min="0" max="100" value={selectedMotion.y} onChange={event=>updateMotion(selectedMotion.id,{y:Number(event.target.value)})}/></label>
              <button className="secondary-action" onClick={()=>updateMotion(selectedMotion.id,{y:82})}>Restaurar posição vertical</button>
            </details>
          </> : <>
            <details open className="property-section"><summary>Texto</summary>
              <label>Conteúdo<textarea className="motion-textarea" rows={6} value={selectedMotion.text} onChange={event=>updateMotion(selectedMotion.id,{text:event.target.value})} maxLength={1200} placeholder="Digite sua frase. Use Enter para criar uma nova linha."/></label>
              <details className="lucide-library">
                <summary>Biblioteca de ícones</summary>
                <div className="lucide-library-heading"><b>Biblioteca Lucide SVG</b><small>Ícone vetorial ancorado ao texto</small></div>
                <label className="lucide-search"><Search size={14}/><input value={iconSearch} onChange={event=>setIconSearch(event.target.value)} placeholder="Buscar ícone..."/></label>
                <div className="lucide-icon-grid">{lucideIconPickerNames.filter(name=>name.toLowerCase().includes(iconSearch.trim().toLowerCase())).map(name=>{const IconView=lucideIconLibrary[name];return <button type="button" key={name} className={"lucide-icon-option"+(selectedMotion.lucideIconName===name?" selected":"")} title={name} aria-label={name} onClick={()=>updateMotion(selectedMotion.id,{lucideIconName:selectedMotion.lucideIconName===name?undefined:name})}><IconView size={19}/><small>{name}</small></button>;})}</div>
                {selectedMotion.lucideIconName && <><div className="motion-fields two"><label>Âncora<select value={selectedMotion.lucideIconAnchor || "left"} onChange={event=>updateMotion(selectedMotion.id,{lucideIconAnchor:event.target.value as MotionGraphic["lucideIconAnchor"]})}><option value="left">À esquerda do texto</option><option value="right">À direita do texto</option><option value="top">Acima do texto</option><option value="bottom">Abaixo do texto</option></select></label><label>Tamanho (px)<input type="number" min="12" max="180" value={selectedMotion.lucideIconSize ?? selectedMotion.fontSize} onChange={event=>updateMotion(selectedMotion.id,{lucideIconSize:Math.max(12,Math.min(180,Number(event.target.value)))})}/></label></div><label>Cor do ícone<input type="color" value={selectedMotion.lucideIconColor || selectedMotion.accent} onChange={event=>updateMotion(selectedMotion.id,{lucideIconColor:event.target.value})}/></label><button type="button" className="secondary-action" onClick={()=>updateMotion(selectedMotion.id,{lucideIconName:undefined})}>Remover ícone SVG</button></>}
              </details>
              <label>Emoji ou símbolo (opcional)<input value={selectedMotion.icon || ""} onChange={event=>updateMotion(selectedMotion.id,{icon:event.target.value})} maxLength={12} placeholder="Ex.: ★  →  ✓"/></label>
            </details>
            <details open className="property-section"><summary>Tempo</summary><div className="motion-fields two"><label>Início (s)<input type="number" min="0" step="0.1" value={(selectedMotion.startMs/1000).toFixed(1)} onChange={event=>updateMotion(selectedMotion.id,{startMs:Math.max(0,Number(event.target.value)*1000)})}/></label><label>Saída (s)<input type="number" min={(selectedMotion.startMs/1000+0.3).toFixed(1)} step="0.1" value={(selectedMotion.endMs/1000).toFixed(1)} onChange={event=>updateMotion(selectedMotion.id,{endMs:Math.max(selectedMotion.startMs+300,Number(event.target.value)*1000)})}/></label></div></details>
            <details open className="property-section"><summary>Estilo e animação</summary>
              <label>Fonte<select value={selectedMotion.fontFamily || "Arial"} onChange={event=>updateMotion(selectedMotion.id,{fontFamily:event.target.value})}><option value="Arial">Arial</option><option value="Georgia">Georgia</option><option value="Impact">Impact</option><option value="Trebuchet MS">Trebuchet MS</option><option value="Verdana">Verdana</option><option value="Courier New">Courier New</option></select></label>
              <label>Tamanho<input type="number" min="18" max="180" value={selectedMotion.fontSize} onChange={event=>updateMotion(selectedMotion.id,{fontSize:Math.max(18,Math.min(180,Number(event.target.value)))})}/></label>
              <label>Peso<select value={selectedMotion.fontWeight || 900} onChange={event=>updateMotion(selectedMotion.id,{fontWeight:Number(event.target.value)})}><option value={400}>Normal</option><option value={600}>Semibold</option><option value={700}>Negrito</option><option value={900}>Extra negrito</option></select></label>
              <label>Alinhamento<select value={selectedMotion.textAlign || "center"} onChange={event=>updateMotion(selectedMotion.id,{textAlign:event.target.value as MotionGraphic["textAlign"]})}><option value="left">Esquerda</option><option value="center">Centralizado</option><option value="right">Direita</option></select></label>
              <label>Animação<select value={selectedMotion.preset} onChange={event=>{const preset=event.target.value as MotionGraphic["preset"];updateMotion(selectedMotion.id,{preset,entranceDurationMs:preset==="none"?0:(selectedMotion.entranceDurationMs||700)});}}>{motionPresets.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
              {selectedMotion.preset==="typewriter"
                ? <label>Duração da escrita <strong>{((selectedMotion.typewriterDurationMs ?? 1500)/1000).toFixed(2)} s</strong><input type="range" min="100" max="5000" step="50" value={Math.max(100,Math.min(5000,selectedMotion.typewriterDurationMs ?? 1500))} onChange={event=>updateMotion(selectedMotion.id,{typewriterDurationMs:Number(event.target.value)})}/></label>
                : selectedMotion.preset==="none" ? null
                : <label>Tempo da animação de entrada <strong>{((selectedMotion.entranceDurationMs ?? 700)/1000).toFixed(2)} s</strong><input type="range" min="100" max="5000" step="50" value={Math.max(100,Math.min(5000,selectedMotion.entranceDurationMs ?? 700))} onChange={event=>updateMotion(selectedMotion.id,{entranceDurationMs:Number(event.target.value)})}/></label>}
              {(selectedMotion.preset==="words"||selectedMotion.preset==="letters"||selectedMotion.preset==="words-slide") && <>
                <label>Atraso entre {selectedMotion.preset==="letters"?"letras":"palavras"} <strong>{selectedMotion.staggerMs ?? (selectedMotion.preset==="letters"?45:90)} ms</strong><input type="range" min="0" max="400" step="5" value={selectedMotion.staggerMs ?? (selectedMotion.preset==="letters"?45:90)} onChange={event=>updateMotion(selectedMotion.id,{staggerMs:Number(event.target.value)})}/></label>
                <label>Duração de cada {selectedMotion.preset==="letters"?"letra":"palavra"} <strong>{selectedMotion.unitDurationMs ?? 450} ms</strong><input type="range" min="100" max="1500" step="25" value={selectedMotion.unitDurationMs ?? 450} onChange={event=>updateMotion(selectedMotion.id,{unitDurationMs:Number(event.target.value)})}/></label>
                <label>Curva<select value={selectedMotion.textEasing ?? (selectedMotion.preset==="letters"?"easeOutBack":"easeOutExpo")} onChange={event=>updateMotion(selectedMotion.id,{textEasing:event.target.value as MotionGraphic["textEasing"]})}><option value="easeOutExpo">Suave rápida (expo)</option><option value="easeOutBack">Com overshoot (back)</option><option value="linear">Linear</option></select></label>
                <label>Distância <strong>{selectedMotion.risePx ?? 42} px</strong><input type="range" min="0" max="200" step="2" value={selectedMotion.risePx ?? 42} onChange={event=>updateMotion(selectedMotion.id,{risePx:Number(event.target.value)})}/></label>
                <label>Saída<select value={selectedMotion.exitFade?"fade":"none"} onChange={event=>updateMotion(selectedMotion.id,{exitFade:event.target.value==="fade"})}><option value="none">Corte seco</option><option value="fade">Fade nos últimos 250 ms</option></select></label>
              </>}
              <label>Efeito sonoro<select value={selectedMotion.soundId || ""} onChange={event=>updateMotion(selectedMotion.id,{soundId:event.target.value,sound:"none"})}><option value="">Sem efeito sonoro</option>{globalSounds.map(sound=><option key={sound.id} value={sound.id}>{sound.name}</option>)}</select></label>
              <label>Volume do efeito <strong>{selectedMotion.soundVolume ?? 80}%</strong><input type="range" min="0" max="100" value={selectedMotion.soundVolume ?? 80} onChange={event=>updateMotion(selectedMotion.id,{soundVolume:Number(event.target.value)})}/></label>
              <div className="motion-colors"><label>Texto<input type="color" value={selectedMotion.color} onChange={event=>updateMotion(selectedMotion.id,{color:event.target.value})}/></label><label>Destaque<input type="color" value={selectedMotion.accent} onChange={event=>updateMotion(selectedMotion.id,{accent:event.target.value})}/></label></div>
            </details>
            <details open className="property-section"><summary>Posição</summary><label>Horizontal <strong>{Math.round(selectedMotion.x)}%</strong><input type="range" min="0" max="100" value={selectedMotion.x} onChange={event=>updateMotion(selectedMotion.id,{x:Number(event.target.value)})}/></label><label>Vertical <strong>{Math.round(selectedMotion.y)}%</strong><input type="range" min="0" max="100" value={selectedMotion.y} onChange={event=>updateMotion(selectedMotion.id,{y:Number(event.target.value)})}/></label><button className="secondary-action" onClick={()=>updateMotion(selectedMotion.id,{x:50,y:50})}>Centralizar</button></details>
            {!selectedMotion.isCaption && <ParentProperties childId={selectedMotion.id} parentId={selectedMotion.parentId} elements={motionElements} onChange={parentId=>updateMotion(selectedMotion.id,{parentId})}/>}
            <EffectProperties effects={selectedMotion.effects} allowStroke onChange={effects=>updateMotion(selectedMotion.id,{effects})}/>
            {!selectedMotion.isCaption && <ExpressionProperties expressions={selectedMotion.expressions} audioClips={audioClipOptions} onChange={expressions=>updateMotion(selectedMotion.id,{expressions})}/>}
            <KeyframeProperties keyframes={selectedMotion.keyframes} startMs={selectedMotion.startMs} endMs={selectedMotion.endMs} playheadMs={playheadMs} baseX={selectedMotion.x} baseY={selectedMotion.y} onChange={keyframes=>updateMotion(selectedMotion.id,{keyframes})}/>
          </>}
          <button className="danger-action property-delete" onClick={()=>removeMotion(selectedMotion.id)}>Excluir {selectedMotion.isCaption ? "legenda" : "texto"}</button>
        </div>
      </> : <>
        <div className="editor-panel-head"><div><b>Ajustes do clipe</b><small>{selectedAsset?.name ?? "Selecione um clipe na timeline"}</small></div></div>
        <div className="properties-scroll">
          {selectedClip && selectedAsset ? <>
            <div className="trim-heading"><b><Scissors size={14}/> Ajustes do clipe</b><span>{timeLabel(selectedDuration)}</span></div>
            <label className="property-control">Início do arquivo <strong>{timeLabel(selectedClip.sourceStartMs)}</strong><input type="range" onFocus={() => { trimCaptionBaseRef.current = { clip: selectedClip, motion: motionRef.current }; }} onBlur={() => { trimCaptionBaseRef.current = null; }} min={0} max={Math.max(1000, selectedSourceDuration - 250)} step={100} value={selectedClip.sourceStartMs} onChange={event => updateClip(selectedClip.id, { sourceStartMs: Math.min(Number(event.target.value), selectedClip.sourceEndMs - 250) })}/><input className="numeric-time-input" type="number" min="0" max={Math.max(0, selectedClip.sourceEndMs-250)} step="0.1" value={(selectedClip.sourceStartMs/1000).toFixed(1)} aria-label="Início do arquivo em segundos" onChange={event=>{const value=Number(event.target.value);if(event.target.value!==""&&Number.isFinite(value))updateClip(selectedClip.id,{sourceStartMs:Math.max(0,Math.min(value*1000,selectedClip.sourceEndMs-250))});}}/></label>
            <label className="property-control">Fim do arquivo <strong>{timeLabel(selectedClip.sourceEndMs)}</strong><input type="range" onFocus={() => { trimCaptionBaseRef.current = { clip: selectedClip, motion: motionRef.current }; }} onBlur={() => { trimCaptionBaseRef.current = null; }} min={250} max={Math.max(250, selectedSourceDuration)} step={100} value={Math.min(selectedClip.sourceEndMs, selectedSourceDuration)} onChange={event => updateClip(selectedClip.id, { sourceEndMs: Math.max(Number(event.target.value), selectedClip.sourceStartMs + 250) })}/><input className="numeric-time-input" type="number" min={(selectedClip.sourceStartMs+250)/1000} max={selectedSourceDuration/1000} step="0.1" value={(selectedClip.sourceEndMs/1000).toFixed(1)} aria-label="Fim do arquivo em segundos" onChange={event=>{const value=Number(event.target.value);if(event.target.value!==""&&Number.isFinite(value))updateClip(selectedClip.id,{sourceEndMs:Math.max(selectedClip.sourceStartMs+250,Math.min(value*1000,selectedSourceDuration))});}}/></label>
            <div className="clip-order-controls"><span>Ordem de exibição</span><div><button className="secondary-action" onClick={() => moveVisualClip(selectedClip.id, -1)} disabled={visualClips.slice().sort((a,b)=>a.timelineStartMs-b.timelineStartMs)[0]?.id === selectedClip.id}><ChevronLeft size={14}/> Antes</button><button className="secondary-action" onClick={() => moveVisualClip(selectedClip.id, 1)} disabled={visualClips.slice().sort((a,b)=>a.timelineStartMs-b.timelineStartMs)[visualClips.length - 1]?.id === selectedClip.id}>Depois <ChevronRight size={14}/></button></div></div>
            {selectedAsset.kind === "video" && <div className="clip-toggle-row"><span><Volume2 size={14}/> Áudio original do vídeo</span><button className={selectedClip.muted ? "mute-toggle muted" : "mute-toggle"} onClick={() => updateClip(selectedClip.id, { muted: !selectedClip.muted })}>{selectedClip.muted ? <><VolumeX size={14}/> Silenciado</> : <><Volume2 size={14}/> Com som</>}</button></div>}
            {(selectedAsset.kind === "audio" || selectedAsset.kind === "video") && <label className="volume-control">Volume {selectedAsset.kind === "audio" ? "do áudio" : "do vídeo"} <strong>{selectedClip.volume}%</strong><input type="range" min={0} max={100} value={selectedClip.volume} onChange={event => updateClip(selectedClip.id, { volume: Number(event.target.value) })}/></label>}
            {selectedAsset.kind === "image" && <div className="property-section"><b>Movimento da imagem</b><label className="property-control">Movimento de câmera<select value={selectedClip.cameraMotion ?? "none"} onChange={event => updateClip(selectedClip.id, { cameraMotion: event.target.value as TimelineClip["cameraMotion"] })}><option value="none">Sem movimento</option><option value="zoom-in">Zoom lento de aproximação</option><option value="zoom-out">Zoom lento de afastamento</option><option value="pan-left">Câmera para a esquerda</option><option value="pan-right">Câmera para a direita</option><option value="pan-up">Câmera para cima</option><option value="pan-down">Câmera para baixo</option></select></label></div>}
            {selectedAsset.kind !== "audio" && <div className="property-section"><b>Transição de entrada</b><label className="property-control">Tipo<select value={selectedClip.transitionType ?? "fade-black"} onChange={event=>updateClip(selectedClip.id,{transitionType:event.target.value as TimelineClip["transitionType"]})}><option value="fade-black">Fade para preto</option><option value="fade-white">Fade para branco</option><option value="flash">Flash branco</option></select></label><label className="property-control">Duração <strong>{selectedClip.transitionMs ?? 500} ms</strong><input type="range" min={0} max={2000} step={50} value={selectedClip.transitionMs ?? 500} onChange={event => updateClip(selectedClip.id, { transitionMs: Number(event.target.value) })}/></label><button className="secondary-action" onClick={()=>updateClip(selectedClip.id,{transitionMs:0})}>Remover transição</button></div>}
            {selectedAsset.kind !== "audio" && <ColorGradeProperties grade={selectedClip.colorGrade} onChange={colorGrade=>updateClip(selectedClip.id,{colorGrade})} onPickLut={pickColorGradeLut}/>}
            {selectedAsset.kind !== "audio" && <EffectProperties effects={selectedClip.effects} allowStroke={false} onChange={effects=>updateClip(selectedClip.id,{effects})}/>}
            <label className="property-control">Posição na timeline <strong>{timeLabel(selectedClip.timelineStartMs)}</strong><input type="range" min={0} max={Math.max(1000, totalDuration + 10000)} step={100} value={selectedClip.timelineStartMs} onChange={event => updateClip(selectedClip.id, { timelineStartMs: Number(event.target.value) })}/><input className="numeric-time-input" type="number" min="0" step="0.1" value={(selectedClip.timelineStartMs/1000).toFixed(1)} aria-label="Posição na timeline em segundos" onChange={event=>{const value=Number(event.target.value);if(event.target.value!==""&&Number.isFinite(value))updateClip(selectedClip.id,{timelineStartMs:Math.max(0,value*1000)});}}/></label>
          </> : <div className="editor-empty"><MousePointer2 size={24}/><b>Nenhum clipe selecionado</b><p>Adicione uma mídia à timeline para ajustar seus parâmetros.</p></div>}
        </div>
      </>}
    </aside>
    <section className="editor-timeline">
      <div className="timeline-toolbar">
        <div className="timeline-toolbar-actions">
          <small className="timeline-group-hint">Clique para posicionar a mídia · Ctrl + clique para agrupar</small>
          <button className="secondary-action" onClick={undoHistory} disabled={!canUndo} title="Desfazer (Ctrl+Z)"><Undo2 size={13}/> Desfazer</button>
          <button className="secondary-action" onClick={redoHistory} disabled={!canRedo} title="Refazer (Ctrl+Shift+Z)"><Redo2 size={13}/> Refazer</button>
          {persistenceWarning && <small className="timeline-persistence-warning" role="status">{persistenceWarning}</small>}
          <button className="secondary-action" onClick={()=>void addImageOverlay()}><Image size={13}/> Imagem sobreposta</button>
          <button className="secondary-action" onClick={createGroup} disabled={selectedMembers.length < 2}><Copy size={13}/> Agrupar ({selectedMembers.length})</button>
          <button className="secondary-action" onClick={ungroupSelection} disabled={!groups.some(group => group.members.some(member => selectedMembers.includes(member)))}>Desagrupar</button>
          <button className="secondary-action" onClick={splitAtPlayhead} disabled={!clips.some(clip => playheadMs > clip.timelineStartMs + 250 && playheadMs < clipEnd(clip) - 250)} title="Divide o clipe selecionado ou o clipe sob o cursor, seja vídeo ou áudio"><Scissors size={13}/> Dividir no cursor</button>
          <button className="secondary-action" onClick={() => selectedClip && duplicateClip(selectedClip)} disabled={!selectedClip}><Copy size={13}/> Duplicar</button>
          <button className="secondary-action danger-action" onClick={() => selectedClip && removeClip(selectedClip.id)} disabled={!selectedClip}><Trash2 size={13}/> Excluir selecionado</button>
          <button className="secondary-action" onClick={() => { stopPlayback(); setClips([]); setMotion(current => current.filter(item => !item.sourceClipId)); setSelectedId(null); setPlayheadMs(0); }} disabled={!clips.length}><Trash2 size={13}/> Limpar timeline</button>
        </div>
        <label className="timeline-zoom">Zoom <input type="range" min="50" max="200" step="10" value={timelineZoom} onChange={event => setTimelineZoom(Number(event.target.value))}/></label>
      </div>
      
      <div className="timeline-lanes"><div className="timeline-ruler timeline-grid-ruler"><div className="timeline-track-label-spacer"/><div className="timeline-ruler-canvas" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}}>{rulerTicks}</div></div>
        <div className="timeline-track timeline-positioned-track"><div className="track-label">VÍDEO / IMAGEM</div><div className="track-clips timeline-canvas" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".clip-controls,.clip-trim-edge"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}} onDragOver={handleTimelineDragOver} onDragEnter={handleTimelineDragOver} onDrop={handleAssetDrop}>
          {visualClips.map(clip => {
            const asset = assets.find(item => item.id === clip.assetId);
            if (!asset) return null;
            return <TimelineClipItem
              key={clip.id}
              clip={clip}
              asset={asset}
              left={percentLeft(clip)}
              width={percentWidth(clip)}
              selected={selectedId === clip.id}
              grouped={groups.some(group => group.members.includes(memberKeyForClip(clip.id)))}
              multiSelected={selectedMembers.includes(memberKeyForClip(clip.id))}
              mediaUrl={mediaUrls[asset.id]}
              onPointerDown={event => beginClipMove(event, clip)}
              onPointerMove={moveClipOnTimeline}
              onPointerUp={endClipMove}
              onSelect={() => { setSelectedId(clip.id); setSelectedMotionId(null); setSelectedElementId(null); seekTo(clip.timelineStartMs); }}
              onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedId(clip.id); setSelectedMotionId(null); seekTo(clip.timelineStartMs); } }}
              onTrimStart={(event, edge) => beginClipTrim(event, clip, edge)}
              onTrimMove={moveClipTrim}
              onTrimEnd={endClipTrim}
              onDuplicate={() => duplicateClip(clip)}
              onRemove={() => removeClip(clip.id)}
            />;
          })}
          {!visualClips.length&&<span className="track-hint">Arraste vídeos ou imagens da biblioteca para cá</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="timeline-track timeline-positioned-track audio-track"><div className="track-label">ÁUDIO</div><div className="track-clips timeline-canvas" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".clip-controls,.clip-trim-edge"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}} onDragOver={handleTimelineDragOver} onDragEnter={handleTimelineDragOver} onDrop={handleAssetDrop}>
          {audioClips.map(clip => {
            const asset = assets.find(item => item.id === clip.assetId);
            if (!asset) return null;
            return <TimelineClipItem
              key={clip.id}
              clip={clip}
              asset={asset}
              left={percentLeft(clip)}
              width={percentWidth(clip)}
              selected={selectedId === clip.id}
              grouped={groups.some(group => group.members.includes(memberKeyForClip(clip.id)))}
              multiSelected={selectedMembers.includes(memberKeyForClip(clip.id))}
              audio
              onPointerDown={event => beginClipMove(event, clip)}
              onPointerMove={moveClipOnTimeline}
              onPointerUp={endClipMove}
              onSelect={() => { setSelectedId(clip.id); setSelectedMotionId(null); setSelectedElementId(null); seekTo(clip.timelineStartMs); }}
              onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedId(clip.id); setSelectedMotionId(null); seekTo(clip.timelineStartMs); } }}
              onTrimStart={(event, edge) => beginClipTrim(event, clip, edge)}
              onTrimMove={moveClipTrim}
              onTrimEnd={endClipTrim}
              onDuplicate={() => duplicateClip(clip)}
              onRemove={() => removeClip(clip.id)}
            />;
          })}
          {!audioClips.length&&<span className="track-hint">Arraste um áudio para cá. Ele tocará junto com o vídeo</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="motion-track-row timeline-motion-row image-overlay-track-row"><div className="track-label">IMAGENS LIVRES</div><div className="track-clips timeline-canvas motion-timeline image-overlay-track" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".image-overlay-timeline"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}}>
          {imageOverlays.filter(item=>item.visible!==false).map(item=><button key={item.id} type="button" className={"motion-timeline-clip image-overlay-timeline"+(selectedOverlayId===item.id?" selected":"")} style={{left:item.startMs/scale*100+"%",width:Math.max(3,(item.endMs-item.startMs)/scale*100)+"%",touchAction:"none"}} onPointerDown={event=>beginOverlayTimelineMove(event,item)} onPointerMove={moveOverlayOnTimeline} onPointerUp={endOverlayTimelineDrag} onPointerCancel={endOverlayTimelineDrag} onClick={()=>{if(overlayTimelineDidMoveRef.current){overlayTimelineDidMoveRef.current=false;return;}setSelectedOverlayId(item.id);setSelectedMotionId(null);setSelectedId(null);seekTo(item.startMs);}}><span className="image-overlay-trim-edge left" onPointerDown={event=>beginOverlayTimelineTrim(event,item,"start")} onPointerMove={moveOverlayOnTimeline} onPointerUp={endOverlayTimelineDrag} onPointerCancel={endOverlayTimelineDrag}/><b>▧ {assets.find(asset=>asset.id===item.assetId)?.name||"Imagem livre"}</b><small>{timeLabel(item.endMs-item.startMs)}</small><span className="image-overlay-trim-edge right" onPointerDown={event=>beginOverlayTimelineTrim(event,item,"end")} onPointerMove={moveOverlayOnTimeline} onPointerUp={endOverlayTimelineDrag} onPointerCancel={endOverlayTimelineDrag}/></button>)}
          {!imageOverlays.some(item=>item.visible!==false)&&<span className="track-hint">{imageOverlays.length?"Todas as imagens estão ocultas. Reative-as no painel Camadas.":"Adicione imagens livres para organizá-las nesta faixa"}</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="motion-track-row timeline-motion-row transcript-track-row"><div className="track-label">LEGENDAS</div><div className="track-clips timeline-canvas motion-timeline transcript-timeline" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".motion-timeline-clip"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();const id=event.dataTransfer.getData("text/motion-graphic-id");if(!id)return;const rect=event.currentTarget.getBoundingClientRect();updateMotion(id,{startMs:Math.max(0,(event.clientX-rect.left)/rect.width*scale)});}}>
          {captions.filter(item=>item.visible!==false).map(item=><button key={item.id} type="button" className={"motion-timeline-clip transcript-timeline-clip"+(selectedMotionId===item.id?" selected":"")} style={{left:item.startMs/scale*100+"%",width:Math.max(3,(item.endMs-item.startMs)/scale*100)+"%",touchAction:"none"}} onPointerDown={event=>beginMotionMove(event,item)} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim} onClick={event=>{event.stopPropagation();if(motionTimelineDidMoveRef.current){motionTimelineDidMoveRef.current=false;return;}selectMotionItem(item);}}><span className="motion-trim-edge left" onPointerDown={event=>beginMotionTrim(event,item,"start")} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim}/><b>{item.captionEnglish||item.text}</b><small>{timeLabel(item.startMs)} · {item.captionTranslation?"TRADUZIDA":"ORIGINAL"}</small><span className="motion-trim-edge right" onPointerDown={event=>beginMotionTrim(event,item,"end")} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim}/></button>)}
          {!captions.some(item=>item.visible!==false)&&<span className="track-hint">{captions.length?"Todas as legendas estão ocultas. Reative-as no painel Camadas.":"As legendas transcritas aparecerão nesta faixa exclusiva"}</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="motion-track-row timeline-motion-row"><div className="track-label">COMPOSIÇÕES</div><div className="track-clips timeline-canvas motion-timeline" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".motion-timeline-clip"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();const id=event.dataTransfer.getData("text/motion-graphic-id");if(!id)return;const rect=event.currentTarget.getBoundingClientRect();updateMotion(id,{startMs:Math.max(0,(event.clientX-rect.left)/rect.width*scale)});}}>
          {textLayers.filter(item=>item.visible!==false).map(item=><button key={item.id} className={"motion-timeline-clip"+(selectedMotionId===item.id?" selected":"")+(groups.some(group=>group.members.includes(memberKeyForMotion(item.id)))?" grouped":"")+(selectedMembers.includes(memberKeyForMotion(item.id))?" multi-selected":"")} style={{left:item.startMs/scale*100+"%",width:Math.max(3,(item.endMs-item.startMs)/scale*100)+"%",touchAction:"none"}} onPointerDown={event=>beginMotionMove(event,item)} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim} onClick={()=>{if(motionTimelineDidMoveRef.current){motionTimelineDidMoveRef.current=false;return;}selectMotionItem(item);}}><span className="motion-trim-edge left" onPointerDown={event=>beginMotionTrim(event,item,"start")} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim}/><b>{item.icon ? item.icon + " " : ""}{item.text}</b><small>{item.preset}</small><span className="motion-trim-edge right" onPointerDown={event=>beginMotionTrim(event,item,"end")} onPointerMove={moveMotionOnTimeline} onPointerUp={endMotionTrim} onPointerCancel={endMotionTrim}/></button>)}
          <div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="motion-track-row timeline-motion-row mg-track-row"><div className="track-label">ELEMENTOS</div><div className="track-clips timeline-canvas motion-timeline" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".motion-timeline-clip"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}}>
          {motionElements.filter(item=>item.visible!==false).map(item=><button key={item.id} type="button" className={"motion-timeline-clip mg-timeline-clip"+(selectedElementId===item.id?" selected":"")} style={{left:(item.kind==="progress-bar"?0:item.startMs)/scale*100+"%",width:Math.max(3,((item.kind==="progress-bar"?totalDuration:item.endMs)-(item.kind==="progress-bar"?0:item.startMs))/scale*100)+"%"}} onClick={event=>{event.stopPropagation();selectElement(item);}}><b>{motionElementLabel(item)}</b><small>{MOTION_ELEMENT_LABELS[item.kind]}</small></button>)}
          {!motionElements.some(item=>item.visible!==false)&&<span className="track-hint">{motionElements.length?"Todos os elementos estão ocultos. Reative-os no painel Texto.":"Adicione elementos no painel Texto"}</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
        <div className="motion-track-row timeline-motion-row mg-track-row"><div className="track-label">PRÉ-COMP.</div><div className="track-clips timeline-canvas motion-timeline" style={{width:Math.max(100,timelineZoom)+"%"}} onClick={event=>{if((event.target as HTMLElement).closest(".motion-timeline-clip"))return;const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;const atMs=Math.max(0,Math.min(scale,((event.clientX-rect.left)/rect.width)*scale));setTimelineInsertAtMs(atMs);setPlayheadMs(atMs);setPreviewTick(value=>value+1);stopPlayback();}}>
          {precompInstances.filter(item=>item.visible!==false).map(item=>{const definition=precomps.find(def=>def.id===item.precompId);if(!definition)return null;return <button key={item.id} type="button" className={"motion-timeline-clip mg-timeline-clip"+(selectedPrecompInstanceId===item.id?" selected":"")} style={{left:item.startMs/scale*100+"%",width:Math.max(3,definition.durationMs/scale*100)+"%"}} onClick={event=>{event.stopPropagation();setSelectedPrecompInstanceId(item.id);setActiveTool("text");seekTo(item.startMs);}}><b>{definition.name}</b><small>Pré-composição</small></button>;})}
          {!precompInstances.some(item=>item.visible!==false)&&<span className="track-hint">{precompInstances.length?"Todas as instâncias estão ocultas. Reative-as no painel Texto.":"Crie uma pré-composição no painel Texto"}</span>}<div className="timeline-cursor" style={{left:playheadMs/scale*100+"%"}}/>
        </div></div>
      </div>
      {audioClips.map(clip=>{const asset=assets.find(item=>item.id===clip.assetId);const url=mediaUrls[clip.assetId];return asset&&url?<audio key={clip.id} ref={node=>{audioRefs.current[clip.id]=node;}} src={url} preload="metadata" onLoadedMetadata={event=>{const durationMs=event.currentTarget.duration*1000;if(!Number.isFinite(durationMs)||durationMs<=0)return;const measuredDurationMs=Math.round(durationMs);setMediaDurations(current=>({...current,[asset.id]:measuredDurationMs}));setClips(current=>current.map(item=>{if(item.assetId!==asset.id)return item;const shouldExpandDefault=item.sourceDurationMs==null&&item.sourceEndMs===30000;const shouldClamp=item.sourceEndMs>durationMs;return {...item,sourceDurationMs:measuredDurationMs,sourceEndMs:shouldExpandDefault||shouldClamp?measuredDurationMs:item.sourceEndMs};}));}}/>:null;})}
    </section>
    {timingAdjusterOpen && timingTargetClip && timingTargetAsset?.kind === "video" && timingTargetUrl && timingTargetCues.length > 0 && <SubtitleTimingAdjuster
      title="Ajustar sincronização das legendas"
      videoUrl={timingTargetUrl}
      durationMs={Math.max(1, timingTargetClip.sourceEndMs - timingTargetClip.sourceStartMs)}
      videoOffsetMs={timingTargetClip.sourceStartMs}
      selectedCueId={selectedMotion?.id}
      cues={timingTargetCues.map(item => ({
        id: item.id,
        text: item.captionEnglish || item.text,
        translation: item.captionTranslation || "",
        startMs: Math.max(0, item.startMs - timingTargetClip.timelineStartMs),
        endMs: Math.max(1, item.endMs - timingTargetClip.timelineStartMs),
        words: (item.captionWords ?? []).map(word => ({
          text: word.text,
          startMs: Math.max(0, word.startMs - timingTargetClip.timelineStartMs),
          endMs: Math.max(1, word.endMs - timingTargetClip.timelineStartMs),
        })),
      }))}
      onCancel={() => setTimingAdjusterOpen(false)}
      onSave={async adjusted => {
        const byId = new Map(adjusted.map(item => [item.id, item]));
        const nextMotion = motionRef.current.map(item => {
          const timing = byId.get(item.id);
          if (!timing || !item.isCaption) return item;
          const startMs = timingTargetClip.timelineStartMs + timing.startMs;
          const endMs = timingTargetClip.timelineStartMs + timing.endMs;
          const captionWords = timing.words?.map((word, index) => ({
            ...(item.captionWords?.[index] ?? {}),
            text: word.text,
            startMs: timingTargetClip.timelineStartMs + word.startMs,
            endMs: timingTargetClip.timelineStartMs + word.endMs,
          }));
          return { ...item, startMs, endMs, durationMs: endMs - startMs, captionWords: captionWords ?? item.captionWords };
        });
        const nextCaptions = splitMotionLayers(nextMotion).captions;
        safeStore(captionsKey, JSON.stringify(nextCaptions));
        setMotion(nextMotion);
        setTimingAdjusterOpen(false);
        setSceneSpecMessage("Sincronização das legendas ajustada e salva automaticamente.");
      }}
    />}
  </section>;
}
