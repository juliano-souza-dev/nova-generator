import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ArrowLeft, Captions, Check, Clock3, Download, Film, Languages, Pause, Play, Plus, Save, SkipBack, SkipForward, Trash2, X } from "lucide-react";
import { runTrackedTask } from "../tasks/TaskCenter";
import { downloadExternalTranslationPackage, type ExternalTranslationPackage } from "./translationPackage";
import AiEditPanel, { aiEditDefaultOn, useAiEdit } from "../ai-edit/AiEditPanel";
import { applyCueOps } from "../ai-edit/ops-domains";
import { loadProduction, productionStepsAfterTranslate, productionWaitingAgentPatch, subscribeProduction, updateProduction, type AiProduction, type ProductionStep } from "../ai-edit/production";
import { completeAgentRequests, createTranslateRequest, isRequestTranslated, loadAgentRequests, pendingAgentRequests, subscribeAgentRequests, upsertAgentRequest, WAITING_AGENT_MESSAGE, type AgentRequest, type AgentRequestSource } from "../ai-edit/agent-requests";
import SubtitleTimingAdjuster, { type SubtitleTimingCue } from "./SubtitleTimingAdjuster";
import { loadIhubSend, subscribeIhubSend } from "../ihub/ihub";
import type { IhubDidactics, IhubSendState } from "../ihub/didactics";

type Cue = { id: string; startMs: number; endMs: number; text: string; speaker?: string | null; language?: string | null; wordAlignment?: string | null; wordAlignmentHash?: string | null; words?: { text: string; startMs: number; endMs: number }[] };
type AlignmentProgress = { projectId: string; assetId: string; completed: number; total: number; message: string };
type AlignmentResult = { aligned: number; skipped: number; total: number; language?: string | null };
type TranscriptResult = { engine: string; model: string; language?: string | null; durationMs: number; cues: Cue[] };
type TranslationCue = { id: string; startMs: number; endMs: number; text: string };
type Asset = { id: string; name: string; durationMs?: number | null; source?: string; relativePath?: string; sourceVideoId?: string | null; sourceStartMs?: number | null; sourceEndMs?: number | null };
function renderEditorialEnglish(suggestion: any, fallback: string, currentMs: number, cue?: Cue) {
  const text = String(suggestion?.approved_en || fallback || "");
  const wordMatches = [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)];
  if (!wordMatches.length) return text;

  // Prefer the editorial word timings. If their tokenization differs from the
  // displayed English text, fall back to WhisperX's aligned source words.
  const editorialWords = Array.isArray(suggestion?.word_translations) ? suggestion.word_translations : [];
  const alignedWords = Array.isArray(cue?.words) ? cue!.words! : [];
  const toTiming = (items: any[]) => items.map((word: any) => ({
    start: Number(word.start_ms ?? word.startMs),
    end: Number(word.end_ms ?? word.endMs)
  })).filter(word => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start);
  let timings = toTiming(editorialWords);
  if (timings.length !== wordMatches.length) timings = toTiming(alignedWords);

  // Last-resort timing keeps the word-by-word effect working even when an
  // editorial response has a different token count from WhisperX.
  if (timings.length !== wordMatches.length) {
    const start = Number(cue?.startMs ?? 0);
    const end = Number(cue?.endMs ?? start);
    if (end > start) {
      timings = wordMatches.map((_, index) => ({
        start: start + (end - start) * index / wordMatches.length,
        end: start + (end - start) * (index + 1) / wordMatches.length
      }));
    }
  }
  if (!timings.length) return text;

  const activeIndex = timings.findIndex(word => currentMs >= word.start && currentMs < word.end);
  const completedIndex = timings.reduce((last, word, index) => word.end <= currentMs ? index : last, -1);
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]+/gu)];
  const parts: ReactNode[] = [];
  let cursor = 0;
  let wordIndex = 0;
  let previousWordIndex = 0;

  tokens.forEach((token, tokenPosition) => {
    const tokenStart = token.index ?? cursor;
    if (tokenStart > cursor) parts.push(text.slice(cursor, tokenStart));
    const isWord = /^[\p{L}\p{N}]/u.test(token[0]);
    const index = isWord ? wordIndex++ : previousWordIndex;
    if (isWord) previousWordIndex = index;
    const state = index === activeIndex ? "active" : index <= completedIndex ? "complete" : "upcoming";
    const classes = ["subtitle-word"];
    if (!isWord) classes.push("subtitle-punctuation");
    if (state === "active") classes.push("is-active");
    if (state === "complete") classes.push("is-complete");
    parts.push(<span
      key={`karaoke-${tokenPosition}`}
      className={classes.join(" ")}
      data-word-index={index}
      aria-current={state === "active" ? "true" : undefined}
    >{token[0]}</span>);
    cursor = tokenStart + token[0].length;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

const fmt = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0") + "." + String(Math.floor(ms % 1000 / 100));
};

export default function MediaEditor({ projectId, asset, onClose, onExportPackage, onSendToIhub }: { projectId: string; projectName: string; asset: Asset; onClose: () => void; onProjectUpdated?: () => void; onExportPackage?: (path: string | null) => Promise<string | null>; onSendToIhub?: (didactics: IhubDidactics | null) => Promise<IhubSendState> }) {
  const video = useRef<HTMLVideoElement>(null);
  const translationFileInput = useRef<HTMLInputElement>(null);
  const timelineDragMoved = useRef(false);
  const [src, setSrc] = useState("");
  const [cues, setCues] = useState<Cue[]>([]);
  const [translations, setTranslations] = useState<TranslationCue[]>([]);
  const [editorialResult, setEditorialResult] = useState<Record<string, any> | null>(null);
  const [translationDirty, setTranslationDirty] = useState(false);
  const [preparingExternalPackage, setPreparingExternalPackage] = useState(false);
  const [includeWordTranslations, setIncludeWordTranslations] = useState(true);
  const [includeSemanticUnits, setIncludeSemanticUnits] = useState(true);
  const [translationInfo, setTranslationInfo] = useState("");
  const [current, setCurrent] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(asset.durationMs ?? 0);
  const [selected, setSelected] = useState<string | null>(null);
  const [activeTrack, setActiveTrack] = useState<"video" | "transcript" | "translation" | "wordbyword">("video");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [timingAdjusterOpen, setTimingAdjusterOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [transcriptionLanguage, setTranscriptionLanguage] = useState("");
  const [transcriptionModel, setTranscriptionModel] = useState("small");
  const [transcribing, setTranscribing] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [alignmentInfo, setAlignmentInfo] = useState("");
  const [localAsrReady, setLocalAsrReady] = useState(false);
  const [localAsrChecking, setLocalAsrChecking] = useState(true);
  const [installingAsr, setInstallingAsr] = useState(false);
  const [transcriptionInfo, setTranscriptionInfo] = useState("");
  const [production, setProduction] = useState<AiProduction | null>(() => loadProduction());
  useEffect(() => subscribeProduction(setProduction), []);
  const [ihubSend, setIhubSend] = useState<IhubSendState>(() => loadIhubSend());
  useEffect(() => subscribeIhubSend(setIhubSend), []);
  const [job, setJob] = useState<{ kind: string; status: string; percent: number | null; message: string; error: string | null; agentRequestId?: string | null } | null>(null);
  const productionRan = useRef<string | null>(null);
  const productionRunning = useRef(false);
  const completingRequests = useRef(new Set<string>());
  // Pedidos de tradução ao agente (persistidos; sobrevivem à troca de tela).
  const [agentRequests, setAgentRequests] = useState<AgentRequest[]>(() => loadAgentRequests());
  useEffect(() => subscribeAgentRequests(setAgentRequests), []);
  const pendingRequests = agentRequests.filter(r => r.status === "pending" && r.projectId === projectId && r.assetId === asset.id);
  const waitingAgent = pendingRequests.length > 0;
  // Progresso dos jobs (mesmos eventos que o TaskCenter ouve) → estado IA.
  useEffect(() => {
    let disposed = false; const stops: (() => void)[] = [];
    // Sem "translation-progress": tradução é pedido ao agente (waiting_agent),
    // não job de provedor com progresso.
    const kinds: [string, string][] = [["transcription-progress", "transcription"],
      ["alignment-progress", "alignment"]];
    for (const [event, kind] of kinds) {
      listen<{ projectId?: string; assetId?: string; percent?: number; message: string; status?: string; completed?: number; total?: number }>(event, e => {
        const p = e.payload;
        if (p.projectId && p.projectId !== projectId) return;
        if (p.assetId && p.assetId !== asset.id) return;
        const percent = typeof p.percent === "number" ? p.percent
          : p.total ? Math.round((p.completed ?? 0) / p.total * 100) : null;
        setJob({ kind, status: p.status ?? "running", percent, message: p.message, error: null });
        const prod = loadProduction();
        if (prod?.status === "running" && prod.projectId === projectId)
          updateProduction({ percent, message: p.message });
      }).then(fn => { if (disposed) fn(); else stops.push(fn); }).catch(() => undefined);
    }
    return () => { disposed = true; stops.forEach(fn => fn()); };
  }, [projectId, asset.id]);

  // (Havia um segundo loop rAF idêntico aqui; o loop único fica junto do
  // estado de reprodução, mais abaixo.)

  const activeCue = useMemo(() => cues.find(c => current >= c.startMs && current <= c.endMs), [cues, current]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [path, stored, storedTranslations] = await Promise.all([
          invoke<string>("open_project_media", { projectId, assetId: asset.id }),
          invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id }),
          invoke<TranslationCue[]>("load_project_translations", { projectId, assetId: asset.id }).catch(() => [] as TranslationCue[])
        ]);
        const storedEditorial = await invoke<Record<string, any> | null>("load_project_editorial_result", { projectId, assetId: asset.id, cues: stored }).catch(() => null);
        if (!alive) return;
        setSrc(convertFileSrc(path));
        setCues(stored);
        setSaved(stored.length > 0);
        setTranslations(storedTranslations);
        setEditorialResult(storedEditorial);
        if (storedEditorial?.predictions) {
          setIncludeWordTranslations(Boolean(storedEditorial.predictions.word_translations));
          setIncludeSemanticUnits(Boolean(storedEditorial.predictions.semantic_units));
        }
        setSelected(stored[0]?.id ?? null);
        if (stored.length) setActiveTrack("transcript");
      } catch (e) { if (alive) setError(String(e)); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; video.current?.pause(); };
  }, [projectId, asset.id]);


  function seek(ms: number) {
    const next = Math.max(0, Math.min(ms, duration || ms));
    if (video.current) video.current.currentTime = next / 1000;
    setCurrent(next);
  }
  function addCue() {
    const startMs = Math.max(0, Math.floor(current / 100) * 100);
    const endMs = Math.min(duration || startMs + 2500, startMs + 2500);
    const cue: Cue = { id: `cue-${Date.now()}-${cues.length}`, startMs, endMs: Math.max(startMs + 100, endMs), text: "" };
    setCues(items => [...items, cue].sort((a, b) => a.startMs - b.startMs));
    setEditorialResult(null);
    setSelected(cue.id);
    setSaved(false);
    setDirty(true);
  }
  function updateCue(id: string, patch: Partial<Cue>) {
    const invalidatesAlignment = "text" in patch || "startMs" in patch || "endMs" in patch;
    setCues(items => items.map(c => c.id === id ? { ...c, ...patch, ...(invalidatesAlignment ? { words: [], wordAlignment: null, wordAlignmentHash: null } : {}) } : c).sort((a, b) => a.startMs - b.startMs));
    setEditorialResult(null);
    setSaved(false);
    setDirty(true);
  }
  function applyTimelineCueTiming(cueId: string, startMs: number, endMs: number, mode: "move" | "start" | "end", deltaMs: number) {
    const target = cues.find(item => item.id === cueId);
    if (!target) return;
    const nextStart = Math.max(0, Math.round(startMs));
    const nextEnd = Math.min(duration || endMs, Math.round(endMs));
    if (nextEnd - nextStart < 100) return;

    const shiftWord = (word: { text: string; startMs: number; endMs: number }) => ({
      ...word, startMs: word.startMs + deltaMs, endMs: word.endMs + deltaMs
    });
    setCues(items => items.map(item => {
      if (item.id !== cueId) return item;
      let words = item.words ?? [];
      if (mode === "move") words = words.map(shiftWord);
      else if (words.length) {
        words = words.map((word, index) => ({
          ...word,
          ...(mode === "start" && index === 0 ? { startMs: nextStart } : {}),
          ...(mode === "end" && index === words.length - 1 ? { endMs: nextEnd } : {})
        }));
      }
      return { ...item, startMs: nextStart, endMs: nextEnd, words };
    }).sort((a, b) => a.startMs - b.startMs));

    setTranslations(items => items.map(item => item.id === cueId
      ? { ...item, startMs: nextStart, endMs: nextEnd }
      : item));
    setEditorialResult(result => {
      if (!result) return result;
      return {
        ...result,
        approval: "draft",
        suggestions: (result.suggestions ?? []).map((suggestion: any) => {
          if (suggestion.cue_id !== cueId) return suggestion;
          const wordTranslations = (suggestion.word_translations ?? []).map((word: any, index: number, all: any[]) => ({
            ...word,
            ...(mode === "move" ? {
              start_ms: Number(word.start_ms ?? word.startMs) + deltaMs,
              end_ms: Number(word.end_ms ?? word.endMs) + deltaMs
            } : {}),
            ...(mode === "start" && index === 0 ? { start_ms: nextStart } : {}),
            ...(mode === "end" && index === all.length - 1 ? { end_ms: nextEnd } : {})
          }));
          return { ...suggestion, start_ms: nextStart, end_ms: nextEnd, word_translations: wordTranslations };
        })
      };
    });
    setSaved(false);
    setDirty(true);
    setTranslationDirty(true);
  }

  function beginCueDrag(event: ReactPointerEvent<HTMLButtonElement>, cue: Cue, mode: "move" | "start" | "end") {
    if (saving || aligning || !duration) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget.closest("button") as HTMLButtonElement | null;
    const lane = target?.parentElement;
    if (!target || !lane) return;
    const laneWidth = lane.getBoundingClientRect().width;
    if (!laneWidth) return;
    const initialX = event.clientX;
    const initialStart = cue.startMs;
    const initialEnd = cue.endMs;
    let lastStart = initialStart;
    let lastEnd = initialEnd;
    timelineDragMoved.current = false;
    target.setPointerCapture(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      const deltaMs = (moveEvent.clientX - initialX) / laneWidth * duration;
      if (Math.abs(moveEvent.clientX - initialX) > 3) timelineDragMoved.current = true;
      const neighborBefore = cues.filter(item => item.id !== cue.id && item.endMs <= initialStart).sort((a, b) => b.endMs - a.endMs)[0];
      const neighborAfter = cues.filter(item => item.id !== cue.id && item.startMs >= initialEnd).sort((a, b) => a.startMs - b.startMs)[0];
      let nextStart = initialStart;
      let nextEnd = initialEnd;
      if (mode === "move") {
        const clampedDelta = Math.max((neighborBefore?.endMs ?? 0) - initialStart, Math.min((neighborAfter?.startMs ?? duration) - initialEnd, deltaMs));
        nextStart = initialStart + clampedDelta;
        nextEnd = initialEnd + clampedDelta;
      } else if (mode === "start") {
        nextStart = Math.max(neighborBefore?.endMs ?? 0, Math.min(initialEnd - 100, initialStart + deltaMs));
      } else {
        nextEnd = Math.min(neighborAfter?.startMs ?? duration, Math.max(initialStart + 100, initialEnd + deltaMs));
      }
      const incrementalDelta = mode === "move" ? nextStart - lastStart : mode === "start" ? nextStart - lastStart : nextEnd - lastEnd;
      lastStart = nextStart;
      lastEnd = nextEnd;
      applyTimelineCueTiming(cue.id, nextStart, nextEnd, mode, incrementalDelta);
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp, { once: true });
    target.addEventListener("pointercancel", onUp, { once: true });
  }

  async function splitCueAtWord(wordIndex: number) {
    if (!chosen || !chosen.words || wordIndex <= 0 || wordIndex >= chosen.words.length || saving || aligning) return;
    const before = chosen.words[wordIndex - 1];
    const after = chosen.words[wordIndex];
    const rawSplitMs = Math.round((before.endMs + after.startMs) / 2);
    const splitMs = Math.max(chosen.startMs + 1, Math.min(chosen.endMs - 1, rawSplitMs));
    if (!Number.isFinite(splitMs) || splitMs <= chosen.startMs || splitMs >= chosen.endMs) {
      setError("Não foi possível dividir este trecho: os tempos das palavras não permitem criar dois segmentos válidos.");
      return;
    }

    const firstWords = chosen.words.slice(0, wordIndex);
    const secondWords = chosen.words.slice(wordIndex);
    const firstText = firstWords.map(word => word.text.trim()).filter(Boolean).join(" ");
    const secondText = secondWords.map(word => word.text.trim()).filter(Boolean).join(" ");
    if (!firstText || !secondText) {
      setError("Não foi possível dividir: um dos lados ficaria sem texto. Confira o alinhamento das palavras.");
      return;
    }

    const hadTranslation = translations.some(item => item.id === chosen.id);
    try {
      if (editorialResult) {
        await invoke("clear_project_editorial_result", { projectId, assetId: asset.id });
      }
    } catch (e) {
      setError("Não foi possível invalidar o resultado editorial anterior. O trecho não foi dividido: " + String(e));
      return;
    }

    const secondCue: Cue = {
      ...chosen,
      id: `cue-${Date.now()}-${cues.length}-split`,
      startMs: splitMs,
      text: secondText,
      words: secondWords
    };
    const firstCue: Cue = {
      ...chosen,
      endMs: splitMs,
      text: firstText,
      words: firstWords
    };

    setCues(items => items.flatMap(item => item.id === chosen.id ? [firstCue, secondCue] : [item]).sort((a, b) => a.startMs - b.startMs));
    // A tradução do trecho original não pode ser repartida automaticamente sem
    // alterar o sentido. Mantemos as demais traduções e solicitamos nova tradução
    // apenas para os segmentos resultantes na próxima geração.
    setTranslations(items => items.filter(item => item.id !== chosen.id));
    setTranslationDirty(true);
    setEditorialResult(null);
    setSelected(secondCue.id);
    setCurrent(splitMs);
    if (video.current) video.current.currentTime = splitMs / 1000;
    setSaved(false);
    setDirty(true);
    setError("");
    setTranslationInfo(hadTranslation
      ? "Trecho dividido. A tradução anterior desse trecho foi removida para evitar uma associação incorreta. Gere novamente a tradução para os dois novos trechos."
      : "Trecho dividido. Os tempos das palavras foram preservados.");
  }

  async function save(): Promise<boolean> {
    setSaving(true); setError("");
    try {
      await runTrackedTask("export", "Salvar transcrição e tradução", async () => {
        await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues });
        if (editorialResult?.approval === "draft") {
          const approved = { ...editorialResult, suggestions: (editorialResult.suggestions ?? []).map((item: any) => ({
            ...item, approved_pt: translations.find(t => t.id === item.cue_id)?.text ?? item.approved_pt
          })) };
          await invoke("save_project_editorial_result", { projectId, assetId: asset.id, result: approved, cues, includeWordTranslations, includeSemanticUnits });
          setEditorialResult(approved);
        }
        if (translations.length > 0 || translationDirty) {
          await invoke("save_project_translations", { projectId, assetId: asset.id, translations });
        }
      });
      setSaved(true);
      setDirty(false);
      setTranslationDirty(false);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally { setSaving(false); }
  }
  async function persistAdjustedTimings(adjusted: SubtitleTimingCue[]) {
    const adjustedById = new Map(adjusted.map(cue => [cue.id, cue]));
    const nextCues = cues.map(cue => {
      const timing = adjustedById.get(cue.id);
      return timing ? {
        ...cue,
        startMs: timing.startMs,
        endMs: timing.endMs,
        words: timing.words?.map(word => ({ ...word, text: word.text })) ?? cue.words,
      } : cue;
    });
    const nextTranslations = translations.map(item => {
      const timing = adjustedById.get(item.id);
      return timing ? { ...item, startMs: timing.startMs, endMs: timing.endMs } : item;
    });
    const nextEditorial = editorialResult ? {
      ...editorialResult,
      suggestions: (editorialResult.suggestions ?? []).map((suggestion: any) => {
        const timing = adjustedById.get(String(suggestion.cue_id ?? ""));
        const previous = cues.find(cue => cue.id === String(suggestion.cue_id ?? ""));
        if (!timing || !previous || !Array.isArray(suggestion.word_translations)) return suggestion;
        const oldSpan = Math.max(1, previous.endMs - previous.startMs);
        const newSpan = Math.max(1, timing.endMs - timing.startMs);
        let previousEnd = timing.startMs;
        const word_translations = suggestion.word_translations.map((word: any, index: number, all: any[]) => {
          const project = (value: number) => timing.startMs + Math.round(Math.max(0, Math.min(oldSpan, value - previous.startMs)) * newSpan / oldSpan);
          const remaining = all.length - index - 1;
          const start_ms = Math.max(previousEnd, Math.min(project(Number(word.start_ms ?? word.startMs)), timing.endMs - remaining - 1));
          const end_ms = Math.max(start_ms + 1, Math.min(project(Number(word.end_ms ?? word.endMs)), timing.endMs - remaining));
          previousEnd = end_ms;
          return { ...word, start_ms, end_ms };
        });
        return { ...suggestion, word_translations };
      }),
    } : null;

    await runTrackedTask("export", "Salvar sincronização das legendas", async () => {
      await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues: nextCues });
      await invoke("save_project_translations", { projectId, assetId: asset.id, translations: nextTranslations });
      if (nextEditorial) {
        await invoke("save_project_editorial_result", {
          projectId, assetId: asset.id, result: nextEditorial, cues: nextCues,
          includeWordTranslations, includeSemanticUnits
        });
      }
    });
    setCues(nextCues);
    setTranslations(nextTranslations);
    setEditorialResult(nextEditorial);
    setSaved(true);
    setDirty(false);
    setTranslationDirty(false);
    setTimingAdjusterOpen(false);
    setError("");
  }

  async function transcribe(opts?: { skipConfirm?: boolean; language?: string | null; localModel?: string | null }): Promise<boolean> {
    if (transcribing || loading) return false;
    if (!opts?.skipConfirm && cues.length > 0 && !window.confirm("Transcrever de novo apaga as legendas, traduções e edições atuais deste vídeo. Continuar?")) return false;
    if (opts?.language) setTranscriptionLanguage(opts.language);
    if (opts?.localModel) setTranscriptionModel(opts.localModel);
    setTranscribing(true); setError(""); setTranscriptionInfo("");
    try {
      const result = await runTrackedTask("transcription", "Transcrever vídeo", () =>
        invoke<TranscriptResult>("nova_transcribe_media", {
          projectId, assetId: asset.id,
          language: opts?.language ?? transcriptionLanguage ?? null, localModel: opts?.localModel ?? transcriptionModel
        }));
      if (!result.cues.length) { setError("A transcrição não encontrou fala neste vídeo. Nada foi alterado."); return false; }
      const next = result.cues.map(c => ({ ...c, language: result.language ?? (transcriptionLanguage || null), wordAlignment: null, wordAlignmentHash: null, words: c.words ?? [] }));
      setCues(next);
      setTranslations([]);
      setEditorialResult(null);
      setSelected(next[0]?.id ?? null);
      setSaved(false); setDirty(true); setTranslationDirty(false);
      setTranscriptionInfo(`${next.length} legendas geradas por ${"Faster-Whisper (local)"}${result.language ? ` · idioma detectado: ${result.language}` : ""}. Salvando automaticamente...`);
      // Uma nova transcrição invalida traduções e predições vinculadas à versão anterior.
      await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues: next });
      await invoke("save_project_translations", { projectId, assetId: asset.id, translations: [] });
      await invoke("clear_project_editorial_result", { projectId, assetId: asset.id });
      setSaved(true); setDirty(false);
      setTranscriptionInfo(`${next.length} legendas geradas e salvas no projeto por ${"Faster-Whisper (local)"}${result.language ? ` · idioma detectado: ${result.language}` : ""}.`);
      return true;
    } catch (e) { setError(String(e)); throw e; }
    finally { setTranscribing(false); }
  }

  async function alignWords(opts?: { language?: string | null }): Promise<boolean> {
    if (aligning || saving || loading) return false;
    // cues podem ter acabado de ser transcritas (estado ainda não refletido):
    const currentCues = cues.length ? cues : await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id }).catch(() => cues);
    if (!currentCues.length) return false;
    if (opts?.language) setTranscriptionLanguage(opts.language);
    if (dirty || translationDirty) {
      setAlignmentInfo("Salvando as alterações da transcrição e da tradução...");
      const didSave = await save();
      if (!didSave) {
        setAlignmentInfo("Não foi possível salvar as alterações. Corrija o erro e tente alinhar novamente.");
        return false;
      }
    }
    const missingLanguage = currentCues.some(c => c.wordAlignment !== "whisperx" && !(c.language || transcriptionLanguage) && Boolean(c.text.trim()));
    if (missingLanguage) {
      setError("O idioma da fala não está registrado nesta transcrição. Selecione o idioma no campo Idioma antes de alinhar as palavras.");
      setActiveTrack("transcript");
      return false;
    }
    setAligning(true); setError(""); setAlignmentInfo("Iniciando o WhisperX...");
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<AlignmentProgress>("alignment-progress", event => {
        const progress = event.payload;
        if (progress.projectId === projectId && progress.assetId === asset.id) {
          setAlignmentInfo(progress.message + " (" + progress.completed + "/" + progress.total + ")");
        }
      });
      const result = await runTrackedTask("transcription", "Alinhar palavras com WhisperX", () =>
        invoke<AlignmentResult>("align_project_subtitles", {
          projectId, assetId: asset.id, language: opts?.language ?? transcriptionLanguage ?? null
        }));
      const stored = await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id });
      setCues(stored);
      setSaved(true); setDirty(false);
      setAlignmentInfo(result.aligned
        ? result.aligned + " blocos alinhados e salvos; " + result.skipped + " já estavam concluídos."
        : "Todos os blocos já possuíam alinhamento. Nenhum processamento repetido.");
      return true;
    } catch (e) {
      setError(String(e));
      setAlignmentInfo("O alinhamento foi interrompido. Os blocos concluídos anteriormente continuam salvos.");
      try {
        const stored = await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id });
        setCues(stored);
        setSaved(true); setDirty(false);
      } catch { /* Preserve the current editor state if reload fails. */ }
      throw e;
    } finally {
      unlisten?.();
      setAligning(false);
    }
  }

  /**
   * Tradução = pedido ao agente (Jokeborg), sem provedor externo.
   * Cria/reaproveita o AgentRequest pendente (publicado em agentRequests no
   * estado IA, com as cues completas) e deixa job/produção em waiting_agent.
   * Pedido novo limpa as traduções atuais (gerar de novo substitui — e a
   * detecção de conclusão por contagem fica inequívoca); pedido reaproveitado
   * (mesmas cues) preserva traduções parciais que o agente já mandou.
   */
  async function requestAgentTranslation(opts: { source: AgentRequestSource; productionId?: string | null; skipConfirm?: boolean; currentCues?: Cue[] }):
    Promise<{ request: AgentRequest; reused: boolean; cues: Cue[] } | null> {
    if (loading) return null;
    const currentCues = opts.currentCues?.length ? opts.currentCues
      : cues.length ? cues
      : await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id }).catch(() => cues);
    if (!currentCues.length) return null;
    const existing = pendingAgentRequests(projectId, asset.id)[0];
    const sameCues = existing && existing.cues.length === currentCues.length
      && existing.cues.every((c, i) => c.id === currentCues[i].id && c.text === currentCues[i].text);
    if (!sameCues && !opts.skipConfirm && translations.length
      && !window.confirm("Pedir nova tradução ao agente substituirá as traduções atuais. A transcrição original será preservada. Continuar?")) return null;
    const { request, reused } = upsertAgentRequest(createTranslateRequest({
      projectId, assetId: asset.id, cues: currentCues,
      source: opts.source, productionId: opts.productionId ?? null,
    }));
    setError("");
    if (!reused) {
      setTranslations([]);
      setEditorialResult(null);
      setTranslationDirty(true); setDirty(true); setSaved(false);
      try {
        await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues: currentCues });
        await invoke("save_project_translations", { projectId, assetId: asset.id, translations: [] });
        setTranslationDirty(false); setDirty(false); setSaved(true);
      } catch (e) { setError("Pedido criado, mas falhou ao limpar traduções antigas: " + String(e)); }
    }
    setJob({ kind: "translation", status: "waiting_agent", percent: null,
      message: WAITING_AGENT_MESSAGE, error: null, agentRequestId: request.id });
    setTranslationInfo(WAITING_AGENT_MESSAGE
      + " O pedido com as cues está publicado no estado do modo IA (agentRequests); as traduções voltam por ops set_translation.");
    return { request, reused, cues: currentCues };
  }

  /** Botão manual "Traduzir": mesmo pedido, se o modo IA estiver ligado. */
  async function manualTranslate() {
    if (!aiEditDefaultOn("cues")) {
      setError("");
      setTranslationInfo("Ative o modo IA (barra no topo): a tradução é feita pelo agente (Jokeborg). "
        + "Sem modo IA, baixe o TXT para IA externa e importe o JSON devolvido.");
      return;
    }
    await requestAgentTranslation({ source: "manual" });
  }

  /**
   * Pedido(s) concluído(s) — por traduções completas ou complete_agent_request:
   * fecha o job e retoma a produção (export se pedido, senão done/completed).
   */
  async function completeTranslationFlow(completed: AgentRequest[], latestTranslations: TranslationCue[], latestCues: Cue[]) {
    const fresh = completed.filter(r => !completingRequests.current.has(r.id));
    if (!fresh.length) return;
    fresh.forEach(r => completingRequests.current.add(r.id));
    setTranslationInfo(`Tradução concluída pelo agente (Jokeborg): ${latestTranslations.length}/${latestCues.length} trechos.`);
    const prod = loadProduction();
    // Um pendente por projeto+mídia: qualquer pedido concluído aqui retoma
    // a produção que estava esperando tradução neste asset.
    const prodWaiting = prod && prod.projectId === projectId && prod.assetId === asset.id
      && (prod.status === "waiting_agent" || (prod.status === "running" && prod.stage === "translate"));
    if (!prodWaiting || !prod) {
      setJob({ kind: "translation", status: "completed", percent: 100,
        message: "Tradução concluída pelo agente (Jokeborg).", error: null, agentRequestId: fresh[0].id });
      return;
    }
    updateProduction({ translationsCount: latestTranslations.length, cuesCount: latestCues.length,
      agentRequestId: null, error: null, message: "Tradução concluída pelo agente (Jokeborg)." });
    const remaining = productionStepsAfterTranslate(prod);
    if (remaining.length) {
      // Salva antes do export (tradução digitada à mão pode estar só em memória).
      try {
        await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues: latestCues });
        await invoke("save_project_translations", { projectId, assetId: asset.id, translations: latestTranslations });
        setSaved(true); setDirty(false); setTranslationDirty(false);
      } catch (e) { setError("Falha ao salvar traduções antes do export: " + String(e)); }
      await runProductionSteps(prod, remaining);
    } else {
      updateProduction({ stage: "done", status: "completed", percent: 100, error: null,
        message: "Produção concluída: cues e tradução prontas." });
      setJob({ kind: "production", status: "completed", percent: 100, message: "Produção concluída.", error: null });
    }
  }

  async function approveEditorial() {
    if (!editorialResult || editorialResult.approval !== "draft") return;
    if (dirty || translationDirty) {
      setError("Salve a transcrição e as traduções antes de aprovar o resultado editorial.");
      return;
    }
    setError("");
    try {
      const approved = await invoke<Record<string, any>>("approve_project_editorial_result", { projectId, assetId: asset.id, cues });
      setEditorialResult(approved);
      setTranslationInfo("Resultado editorial aprovado. A aprovação humana foi registrada no histórico do projeto.");
    } catch (e) { setError("Não foi possível aprovar o resultado editorial: " + String(e)); }
  }

  async function resetEditorialDraft() {
    if (!editorialResult) return;
    if (!window.confirm("Isso remove o resultado editorial salvo, mas mantém a transcrição e as traduções de linha. Continuar?")) return;
    try {
      await invoke("clear_project_editorial_result", { projectId, assetId: asset.id });
      setEditorialResult(null);
      setTranslationInfo("Rascunho editorial removido. Você pode alterar as predições e gerar um novo resultado.");
      setDirty(true); setSaved(false);
    } catch (e) { setError("Não foi possível reconfigurar as predições: " + String(e)); }
  }

  async function downloadExternalPackage() {
    if (preparingExternalPackage || loading || cues.length === 0) return;
    setPreparingExternalPackage(true); setError("");
    try {
      const pkg = await invoke<ExternalTranslationPackage>("prepare_external_translation_package", {
        projectId, assetId: asset.id, cues, includeWordTranslations, includeSemanticUnits
      });
      const saved = await downloadExternalTranslationPackage(pkg);
      setTranslationInfo(saved
        ? "Entrada TXT enumerada salva. Envie o TXT à IA externa e importe o JSON que ela devolver."
        : "Salvamento cancelado. O pacote não foi gravado.");
    } catch (e) { setError("Não foi possível preparar o pacote externo: " + String(e)); }
    finally { setPreparingExternalPackage(false); }
  }

  function updateTranslation(id: string, text: string) {
    setTranslations(items => items.map(item => item.id === id ? { ...item, text } : item));
    setEditorialResult(current => current ? { ...current, approval: "draft" } : null);
    setTranslationDirty(true); setDirty(true); setSaved(false);
  }

  async function importTranslations(file?: File) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      let normalized = parsed;
      const isExternalEditorial = !Array.isArray(parsed)
        && parsed.contract === "nova-generator-external-editorial-output/1.0";

      if (isExternalEditorial) {
        if (typeof parsed.source_hash !== "string" || !parsed.source_hash) {
          throw new Error("O JSON externo não contém o hash da entrada TXT.");
        }
        if (parsed.predictions?.word_translations !== includeWordTranslations
          || parsed.predictions?.semantic_units !== includeSemanticUnits) {
          throw new Error("As opções predictions do JSON não correspondem às selecionadas para o TXT.");
        }
        if (!Array.isArray(parsed.cues) || parsed.cues.length !== cues.length) {
          throw new Error("O JSON precisa conter exatamente uma tradução para cada legenda do TXT.");
        }

        let nextWordNumber = 0;
        const expectedByCue = cues.map((cue, cueIndex) => {
          const words = (includeWordTranslations ? (cue.words ?? []) : []).map((word, wordIndex) => {
            nextWordNumber += 1;
            const leading = word.text.match(/^\s*/u)?.[0] ?? "";
            return {
              number: nextWordNumber,
              word_id: `${cue.id}:word:${String(wordIndex + 1).padStart(4, "0")}`,
              order: wordIndex + 1,
              leading,
              surface: word.text.slice(leading.length),
              start_ms: word.startMs,
              end_ms: word.endMs
            };
          });
          return { cue, cueNumber: cueIndex + 1, words };
        });

        const externalCueByNumber = new Map<number, any>();
        for (const item of parsed.cues) {
          const number = Number(item?.id);
          if (!Number.isInteger(number) || number < 1 || externalCueByNumber.has(number)) {
            throw new Error("O JSON contém números de legenda inválidos ou duplicados.");
          }
          externalCueByNumber.set(number, item);
        }
        if (externalCueByNumber.size !== cues.length) {
          throw new Error("O JSON contém legendas extras ou ausentes em relação ao TXT.");
        }

        const suggestions = expectedByCue.map(({ cue, cueNumber, words: expectedWords }) => {
          const external = externalCueByNumber.get(cueNumber);
          if (!external) throw new Error(`A legenda ${cueNumber} não foi devolvida pela IA.`);
          const approvedPt = String(external.pt ?? "").trim();
          if (!approvedPt) throw new Error(`A tradução PT da legenda ${cueNumber} está vazia.`);

          const externalWords = Array.isArray(external.words) ? external.words : [];
          const wordByNumber = new Map<number, any>();
          for (const item of externalWords) {
            const number = Number(item?.id);
            if (!Number.isInteger(number) || wordByNumber.has(number)) {
              throw new Error(`A legenda ${cueNumber} contém números de palavra inválidos ou duplicados.`);
            }
            wordByNumber.set(number, item);
          }

          const wordTranslations: any[] = expectedWords.map(expected => {
            const translated = wordByNumber.get(expected.number);
            const pt = String(translated?.pt ?? "").trim();
            if (!pt) throw new Error(`A palavra ${expected.number} está sem tradução PT.`);
            return {
              word_id: expected.word_id,
              order: expected.order,
              leading: expected.leading,
              surface: expected.surface,
              start_ms: expected.start_ms,
              end_ms: expected.end_ms,
              pt
            };
          });
          if (wordByNumber.size !== expectedWords.length) {
            throw new Error(`A quantidade de palavras da legenda ${cueNumber} não corresponde ao TXT.`);
          }

          const externalUnits = includeSemanticUnits
            ? (Array.isArray(external.semantic_units) ? external.semantic_units : [])
            : [];
          if (includeSemanticUnits && !Array.isArray(external.semantic_units)) {
            throw new Error(`A legenda ${cueNumber} não contém semantic_units.`);
          }
          const positions = new Map<number, number>(expectedWords.map((word, index) => [word.number, index] as const));
          const used = new Set<number>();
          const semanticUnits = externalUnits.map((unit: any, unitIndex: number) => {
            const numbers: number[] = Array.isArray(unit.word_ids) ? unit.word_ids.map(Number) : [];
            const groupId = String(unit.id ?? `G${unitIndex + 1}`).trim();
            const pt = String(unit.pt ?? "").trim();
            const en = String(unit.en ?? "").trim();
            if (!groupId || numbers.length < 2 || !pt || !en) {
              throw new Error(`Há um agrupamento semântico incompleto na legenda ${cueNumber}.`);
            }
            const indexes = numbers.map((number: number) => positions.get(number));
            if (indexes.some(index => index === undefined)) {
              throw new Error(`Um agrupamento semântico da legenda ${cueNumber} referencia palavra inexistente ou de outra legenda.`);
            }
            for (let index = 1; index < indexes.length; index++) {
              if (indexes[index] !== (indexes[index - 1] as number) + 1) {
                throw new Error(`O agrupamento "${en}" não contém palavras contíguas.`);
              }
            }
            for (const number of numbers) {
              if (used.has(number)) throw new Error(`A palavra ${number} pertence a mais de um agrupamento semântico.`);
              used.add(number);
            }
            const selectedWords: (typeof expectedWords)[number][] = numbers.map((number: number) => expectedWords[positions.get(number)!]);
            const expectedExpression = selectedWords.map((word: (typeof expectedWords)[number], index: number) => (index === 0 ? word.leading : (word.leading || " ")) + word.surface).join("").trim();
            const normalizeSemanticExpression = (value: string) =>
              (value.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).join(" ").toLowerCase();
            if (normalizeSemanticExpression(en) !== normalizeSemanticExpression(expectedExpression)) {
              throw new Error(`A expressão EN do grupo "${en}" não corresponde às palavras numeradas do TXT. Esperado: "${expectedExpression}". Confira as palavras e a ordem, desconsiderando apenas pontuação e espaços.`);
            }
            const ids = selectedWords.map((word: (typeof expectedWords)[number]) => word.word_id);
            const first = wordTranslations[positions.get(numbers[0])!];
            first.pt_original = first.pt;
            first.pt = pt;
            first.semantic_group_id = groupId;
            first.semantic_group_role = "lead";
            for (const number of numbers.slice(1)) {
              const member = wordTranslations[positions.get(number)!];
              member.pt_original = member.pt;
              member.semantic_group_id = groupId;
              member.semantic_group_role = "member";
            }
            return { semantic_group_id: groupId, word_ids: ids, pt };
          });

          if (typeof external.en !== "string" || external.en.trim() !== cue.text.trim()) {
            throw new Error(`O texto EN da legenda ${cueNumber} foi alterado ou omitido. Preserve o original do TXT.`);
          }
          return {
            cue_id: cue.id,
            approved_en: cue.text,
            approved_pt: approvedPt,
            trailing: "",
            notes: "",
            ...(includeWordTranslations ? { word_translations: wordTranslations } : {}),
            ...(includeSemanticUnits ? { semantic_units: semanticUnits } : {})
          };
        });

        normalized = {
          contract: "nova-generator-editorial-suggestions/1.3",
          approval: "draft",
          source_hash: parsed.source_hash,
          predictions: {
            word_translations: includeWordTranslations,
            semantic_units: includeSemanticUnits
          },
          suggestions
        };
      }

      const isEditorialContract = !Array.isArray(normalized)
        && normalized.contract === "nova-generator-editorial-suggestions/1.3";
      if (!Array.isArray(normalized) && normalized.suggestions && !isEditorialContract) {
        throw new Error("Contrato editorial não reconhecido. Use o JSON retornado a partir do TXT atual.");
      }
      if (isEditorialContract) {
        if (normalized.approval !== "draft") throw new Error("O resultado precisa estar em estado draft para revisão humana.");
        if (typeof normalized.source_hash !== "string" || !normalized.source_hash) throw new Error("O JSON não contém o hash da transcrição do pacote. Gere o resultado usando o TXT atual.");
        if (normalized.predictions?.word_translations !== includeWordTranslations || normalized.predictions?.semantic_units !== includeSemanticUnits) {
          throw new Error("As predições do JSON não correspondem às opções selecionadas. Selecione as mesmas opções usadas na geração do TXT.");
        }
      }
      const items = Array.isArray(normalized) ? normalized : (normalized.translations ?? normalized.suggestions ?? normalized.cues);
      if (!Array.isArray(items)) throw new Error("O JSON precisa conter uma lista de traduções.");
      const byId = new Map<string, string>();
      for (const item of items) {
        const id = String(item.id ?? item.cue_id ?? "");
        const text = String(item.text ?? item.translation ?? item.approved_pt ?? item.pt ?? "");
        if (!id || !text.trim()) continue;
        byId.set(id, text.trim());
      }
      const imported = cues.filter(cue => byId.has(cue.id)).map(cue => ({
        id: cue.id, startMs: cue.startMs, endMs: cue.endMs, text: byId.get(cue.id)!
      }));
      if (!imported.length) throw new Error("Nenhum ID do JSON corresponde aos trechos desta transcrição.");
      if (imported.length !== cues.length) throw new Error("O arquivo contém " + imported.length + " traduções correspondentes para " + cues.length + " trechos. Importe um JSON completo com os mesmos IDs.");
      setTranslations(imported);
      if (isEditorialContract) setEditorialResult(normalized);
      setTranslationDirty(true); setDirty(true); setSaved(false);
      setTranslationInfo(imported.length + " traduções importadas. Revise e salve.");
    } catch (e) { setError("Falha ao importar JSON: " + String(e)); }
    finally { if (translationFileInput.current) translationFileInput.current.value = ""; }
  }

  async function installLocalAsr() {
    setInstallingAsr(true); setError("");
    try {
      const message = await runTrackedTask("installation", "Instalar transcrição local", () =>
        invoke<string>("nova_install_local_asr"));
      setLocalAsrReady(await invoke<boolean>("nova_check_local_asr"));
      setTranscriptionInfo(message);
    } catch (e) { setError(String(e)); }
    finally { setInstallingAsr(false); }
  }

  useEffect(() => {
    let alive = true;
    invoke<boolean>("nova_check_local_asr").then(value => { if (alive) setLocalAsrReady(value); })
      .catch(() => { if (alive) setLocalAsrReady(false); })
      .finally(() => { if (alive) setLocalAsrChecking(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!isPlaying) return;
    let frame = 0;
    let lastPublished = -1;
    const tick = () => {
      const element = video.current;
      if (!element || element.paused || element.ended) {
        setIsPlaying(false);
        return;
      }
      const timeMs = element.currentTime * 1000;
      // Keep word highlighting synchronized to rendered video frames.
      // The native timeupdate event is too sparse for short spoken words.
      // 33ms (~30fps): metade dos re-renders do editor inteiro vs. 60fps,
      // sem perda perceptível no destaque palavra por palavra.
      if (Math.abs(timeMs - lastPublished) >= 33) {
        lastPublished = timeMs;
        setCurrent(timeMs);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isPlaying]);

  const chosen = cues.find(c => c.id === selected) ?? null;
  const currentRef = useRef(0);
  currentRef.current = current;

  useEffect(() => {
    function handleBlockNavigation(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

      const target = event.target as HTMLElement | null;
      if (target && (
        target.isContentEditable
        || ["INPUT", "TEXTAREA", "SELECT", "VIDEO"].includes(target.tagName)
      )) return;
      if (!cues.length || loading || saving || aligning || timingAdjusterOpen) return;

      const direction = event.key === "ArrowRight" ? 1 : -1;
      const selectedIndex = cues.findIndex(cue => cue.id === selected);
      const activeIndex = selectedIndex >= 0
        ? selectedIndex
        : cues.findIndex(cue => currentRef.current >= cue.startMs && currentRef.current <= cue.endMs);

      let nextIndex: number;
      if (activeIndex >= 0) {
        nextIndex = activeIndex + direction;
      } else if (direction > 0) {
        nextIndex = cues.findIndex(cue => cue.startMs > currentRef.current);
        if (nextIndex < 0 && current <= cues[0].startMs) nextIndex = 0;
      } else {
        nextIndex = -1;
        for (let index = cues.length - 1; index >= 0; index--) {
          if (cues[index].endMs < currentRef.current) {
            nextIndex = index;
            break;
          }
        }
        if (nextIndex < 0 && currentRef.current >= cues[cues.length - 1].endMs) nextIndex = cues.length - 1;
      }

      if (nextIndex < 0 || nextIndex >= cues.length) return;
      event.preventDefault();
      const nextCue = cues[nextIndex];
      setActiveTrack("transcript");
      setSelected(nextCue.id);
      seek(nextCue.startMs);
    }

    window.addEventListener("keydown", handleBlockNavigation);
    return () => window.removeEventListener("keydown", handleBlockNavigation);
  }, [cues, selected, duration, loading, saving, aligning, timingAdjusterOpen]);

  const selectedEditorialSuggestion = useMemo(() => {
    if (!chosen || !Array.isArray(editorialResult?.suggestions)) return null;
    return editorialResult.suggestions.find((item: any) => item.cue_id === chosen.id) ?? null;
  }, [chosen, editorialResult]);
  const activeEditorialSuggestion = useMemo(() => {
    if (!activeCue || !Array.isArray(editorialResult?.suggestions)) return null;
    return editorialResult.suggestions.find((item: any) => item.cue_id === activeCue.id) ?? null;
  }, [activeCue, editorialResult]);
  const trackNames = [
    { id: "video" as const, label: "Video", icon: Film },
    { id: "transcript" as const, label: "Transcrição", icon: Captions },
    { id: "translation" as const, label: "Tradução", icon: Languages },
    { id: "wordbyword" as const, label: "WordByWord", icon: Clock3 }
  ];
  const pct = (ms: number) => duration > 0 ? Math.max(0, Math.min(100, ms / duration * 100)) : 0;

  // Faixas pesadas memoizadas: sem isto, centenas de botões de cues/palavras
  // eram reconciliados a cada tick de playback (~30x/s).
  const activeTranslationText = useMemo(() => activeCue ? translations.find(t => t.id === activeCue.id)?.text : undefined, [translations, activeCue]);
  const transcriptLane = useMemo(() => (cues.map(c => <button key={c.id} type="button" className={`media-editor-track-clip transcript-clip ${selected === c.id ? "selected" : ""} media-editor-draggable-clip`} style={{ left: `${pct(c.startMs)}%`, width: `${Math.max(.7, pct(c.endMs - c.startMs))}%`, touchAction: "none", cursor: "grab" }} onClick={() => { if (timelineDragMoved.current) { timelineDragMoved.current = false; return; } setActiveTrack("transcript"); setSelected(c.id); seek(c.startMs); }} onPointerDown={e => beginCueDrag(e, c, "move")} title={c.text || "Trecho sem texto"}><span>{c.text || "Trecho"}</span><span role="presentation" title="Ajustar início" onPointerDown={e => { e.stopPropagation(); beginCueDrag(e as unknown as ReactPointerEvent<HTMLButtonElement>, c, "start"); }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 8, cursor: "ew-resize", zIndex: 2, background: "rgba(255,255,255,.22)", borderRadius: "inherit" }}/><span role="presentation" title="Ajustar fim" onPointerDown={e => { e.stopPropagation(); beginCueDrag(e as unknown as ReactPointerEvent<HTMLButtonElement>, c, "end"); }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 8, cursor: "ew-resize", zIndex: 2, background: "rgba(255,255,255,.22)", borderRadius: "inherit" }}/></button>)), [cues, selected, duration, saving, aligning]);
  const translationLane = useMemo(() => ((translations.length ? translations.map(t => <button key={t.id} className={"media-editor-track-clip translation-clip " + (selected === t.id ? "selected" : "")} style={{ left: pct(t.startMs) + "%", width: Math.max(.7, pct(t.endMs - t.startMs)) + "%" }} onClick={() => { setActiveTrack("translation"); setSelected(t.id); seek(t.startMs); }} title={t.text}><span>{t.text}</span></button>) : <span className="media-editor-track-empty">Traduções aparecerão aqui</span>)), [translations, selected, duration]);
  const wordByWordLane = useMemo(() => ((cues.some(c => c.wordAlignment === "whisperx" && c.words?.length) ? cues.filter(c => c.wordAlignment === "whisperx").flatMap(c => (c.words ?? []).map((word, index) => ({ cue: c, word, index }))).map(({ cue, word, index }) => <button key={cue.id + "-word-" + index} className="media-editor-track-clip wordbyword-clip" style={{ left: pct(word.startMs) + "%", width: Math.max(.35, pct(word.endMs - word.startMs)) + "%" }} onClick={() => { setActiveTrack("wordbyword"); setSelected(cue.id); seek(word.startMs); }} title={word.text}><span>{word.text}</span></button>) : <span className="media-editor-track-empty">Alinhe os blocos para exibir as palavras</span>)), [cues, duration]);

  async function exportPackageViaAi(path: string | null): Promise<string | null> {
    if (!onExportPackage) throw new Error("Exportação indisponível nesta tela.");
    setJob({ kind: "export", status: "running", percent: null, message: "Exportando pacote…", error: null });
    const saved = await onExportPackage(path);
    setJob({ kind: "export", status: saved ? "completed" : "cancelled", percent: saved ? 100 : null,
      message: saved ? `Pacote exportado: ${saved}` : "Exportação cancelada.", error: null });
    return saved;
  }

  // Envio ao iHub: pacote em memória (mesmo export_package) + didática,
  // lição sempre draft; duplicata não é falha nem reenvia didática.
  async function sendToIhubViaAi(didactics: IhubDidactics | null): Promise<IhubSendState> {
    if (!onSendToIhub) throw new Error("Envio ao iHub indisponível nesta tela.");
    setJob({ kind: "send_ihub", status: "running", percent: null, message: "Enviando lição (rascunho) para o iHub…", error: null });
    try {
      const result = await onSendToIhub(didactics);
      setJob({ kind: "send_ihub",
        status: result.status === "error" ? "failed" : "completed",
        percent: result.status === "error" ? null : 100,
        message: result.message ?? "Envio ao iHub concluído.",
        error: result.error });
      return result;
    } catch (e) {
      setJob({ kind: "send_ihub", status: "failed", percent: null, message: "Falha no envio ao iHub.", error: String(e) });
      throw e;
    }
  }

  // Pipeline da produção IA: transcrever → alinhar → traduzir (pedido ao
  // agente: pausa em waiting_agent, sem erro) → exportar. Retomável: ao
  // reabrir o editor, continua da etapa salva; tradução concluída retoma
  // daqui via completeTranslationFlow.
  async function runProductionSteps(prod: AiProduction, steps: ProductionStep[]) {
    if (productionRunning.current || !steps.length) return;
    productionRunning.current = true;
    try {
      for (const step of steps) {
        if (step === "translate") {
          const currentCues = await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id })
            .catch(() => cues);
          if (!currentCues.length) throw new Error("Nada para traduzir (sem cues).");
          const asked = await requestAgentTranslation({
            source: "production", productionId: prod.id, skipConfirm: true, currentCues });
          if (!asked) throw new Error("Nada para traduzir (sem cues).");
          updateProduction(productionWaitingAgentPatch(asked.request.id,
            currentCues.length, asked.reused ? translations.length : 0));
          return; // pausa esperando o agente — não é falha
        }
        updateProduction({ stage: step, status: "running", percent: null, error: null,
          message: { transcribe: "Transcrevendo…", align: "Alinhando palavras…",
            export: "Exportando pacote…", send_ihub: "Enviando lição (rascunho) para o iHub…" }[step as "transcribe" | "align" | "export" | "send_ihub"] });
        setJob({ kind: step, status: "running", percent: null, message: "Executando pela IA…", error: null });
        if (step === "transcribe") {
          const ok = await transcribe({ skipConfirm: true, language: prod.language });
          if (!ok) throw new Error("A transcrição não gerou legendas.");
          const stored = await invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id }).catch(() => []);
          updateProduction({ cuesCount: stored.length, translationsCount: 0 });
        } else if (step === "align") {
          const ok = await alignWords({ language: prod.language });
          if (!ok) throw new Error("Nada para alinhar (sem cues ou idioma).");
        } else if (step === "export") {
          const path = await exportPackageViaAi(prod.exportPath);
          if (!path) throw new Error("Exportação cancelada (sem caminho).");
          updateProduction({ artifacts: [...(loadProduction()?.artifacts ?? []), { kind: "package", path }] });
        } else if (step === "send_ihub") {
          const result = await sendToIhubViaAi(loadProduction()?.didactics ?? prod.didactics ?? null);
          updateProduction({ ihub: result });
          if (result.status === "error")
            throw new Error(result.error ?? "Falha no envio ao iHub.");
          if (result.adminUrl)
            updateProduction({ artifacts: [...(loadProduction()?.artifacts ?? []),
              { kind: result.status === "duplicate" ? "ihub_duplicate" : "ihub_lesson",
                id: result.lessonId != null ? String(result.lessonId) : undefined,
                name: result.adminUrl }] });
        }
      }
      const [storedCues, storedTranslations] = await Promise.all([
        invoke<Cue[]>("load_project_subtitles", { projectId, assetId: asset.id }).catch(() => []),
        invoke<TranslationCue[]>("load_project_translations", { projectId, assetId: asset.id }).catch(() => []),
      ]);
      const ihubFinal = loadProduction()?.ihub;
      updateProduction({ stage: "done", status: "completed", percent: 100, error: null, agentRequestId: null,
        cuesCount: storedCues.length, translationsCount: storedTranslations.length,
        message: ihubFinal?.status === "duplicate"
          ? "Produção concluída: lição já existia no iHub (duplicata bloqueada)."
          : ihubFinal?.status === "created"
            ? "Produção concluída: lição criada como rascunho no iHub."
            : "Produção concluída: cues e tradução prontas." });
      setJob({ kind: "production", status: "completed", percent: 100, message: "Produção concluída.", error: null });
    } catch (e) {
      updateProduction({ stage: "failed", status: "failed", error: String(e), message: "Falha na produção." });
      setJob({ kind: "production", status: "failed", percent: null, message: "Falha na produção.", error: String(e) });
    } finally { productionRunning.current = false; }
  }

  useEffect(() => {
    if (loading) return;
    const prod = loadProduction();
    if (!prod || prod.projectId !== projectId || prod.assetId !== asset.id) return;
    // Esperando o agente: só reflete no job; quem retoma é a conclusão.
    if (prod.status === "waiting_agent") {
      const pending = pendingAgentRequests(projectId, asset.id)[0];
      setJob({ kind: "translation", status: "waiting_agent", percent: null,
        message: WAITING_AGENT_MESSAGE, error: null,
        agentRequestId: pending?.id ?? prod.agentRequestId });
      return;
    }
    if (prod.status !== "running" || !prod.steps.length) return;
    // Reinício no meio da espera (status ainda "running" na etapa translate
    // com pedido pendente): volta para waiting_agent sem recriar o pedido.
    if (prod.stage === "translate") {
      const pending = pendingAgentRequests(projectId, asset.id)[0];
      if (pending) {
        updateProduction(productionWaitingAgentPatch(pending.id, cues.length, translations.length));
        setJob({ kind: "translation", status: "waiting_agent", percent: null,
          message: WAITING_AGENT_MESSAGE, error: null, agentRequestId: pending.id });
        return;
      }
    }
    if (productionRan.current === prod.id) return;
    productionRan.current = prod.id;
    const startAt = prod.steps.indexOf(prod.stage as ProductionStep);
    void runProductionSteps(prod, startAt > 0 ? prod.steps.slice(startAt) : prod.steps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, projectId, asset.id]);

  // Job avulso/manual pendente ao (re)abrir o editor: reflete waiting_agent.
  useEffect(() => {
    if (loading || !waitingAgent) return;
    setJob(current => current?.status === "waiting_agent" ? current : {
      kind: "translation", status: "waiting_agent", percent: null,
      message: WAITING_AGENT_MESSAGE, error: null,
      agentRequestId: pendingRequests[0]?.id ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, waitingAgent]);

  // Conclusão automática: todas as cues do pedido traduzidas
  // (translationsCount == cuesCount, sem texto vazio) ⇒ pedido completed e
  // produção/job seguem. Também mantém as contagens da produção em dia
  // enquanto o agente preenche.
  useEffect(() => {
    if (loading || !cues.length || !pendingRequests.length) return;
    const prod = loadProduction();
    if (prod?.status === "waiting_agent" && prod.projectId === projectId
      && (prod.translationsCount !== translations.length || prod.cuesCount !== cues.length))
      updateProduction({ translationsCount: translations.length, cuesCount: cues.length });
    const ready = pendingRequests.filter(r => isRequestTranslated(r, translations));
    if (!ready.length) return;
    const completed = ready.flatMap(r => completeAgentRequests({ id: r.id }));
    if (completed.length) void completeTranslationFlow(completed, translations, cues);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, cues, translations, agentRequests]);

  // Modo "Editar como IA" (contexto cues, por projeto+mídia): autosave pelos
  // mesmos comandos do botão Salvar; playhead não se move (seek só se pedido).
  const cueAi = useAiEdit({
    context: "cues",
    contextId: `${projectId}-${asset.id}`,
    state: { version: "1.0", context: "cues", projectId, assetId: asset.id, assetName: asset.name,
      production, ihub: production?.ihub ?? ihubSend, job, cuesCount: cues.length, translationsCount: translations.length,
      // Pedidos ao agente com as cues completas: traduzir direto daqui via
      // ops set_translation e fechar com complete_agent_request.
      agentRequests: pendingRequests,
      alignedCues: cues.filter(c => c.wordAlignment === "whisperx").length,
      durationMs: Math.round(duration), playheadMs: Math.round(current), selectedCueId: selected,
      cues: cues.map(c => ({ id: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text,
        speaker: c.speaker ?? null, language: c.language ?? null,
        translation: translations.find(t => t.id === c.id)?.text ?? null,
        words: c.words ?? [] })) },
    onOps: async content => {
      const result = applyCueOps({ cues, translations }, content);
      const errors = [...result.errors];
      if (result.applied > 0) {
        setCues(result.state.cues as Cue[]);
        setTranslations(result.state.translations);
        setEditorialResult(null);
        setDirty(true); setTranslationDirty(true); setSaved(false);
        try {
          await invoke("save_project_subtitles", { projectId, assetId: asset.id, cues: result.state.cues });
          await invoke("save_project_translations", { projectId, assetId: asset.id, translations: result.state.translations });
          setSaved(true); setDirty(false); setTranslationDirty(false);
        } catch (e) { errors.push("autosave: " + String(e)); }
      }
      for (const action of result.actions) {
        try {
          if (action.type === "start_transcription") {
            setJob({ kind: "transcription", status: "running", percent: null, message: "Transcrevendo pela IA…", error: null });
            const ok = await transcribe({ skipConfirm: true, language: action.language as string | null, localModel: action.localModel as string | null });
            setJob({ kind: "transcription", status: ok ? "completed" : "failed", percent: ok ? 100 : null, message: ok ? "Transcrição concluída." : "Transcrição sem legendas.", error: null });
          } else if (action.type === "start_alignment") {
            setJob({ kind: "alignment", status: "running", percent: null, message: "Alinhando pela IA…", error: null });
            const ok = await alignWords({ language: action.language as string | null });
            setJob({ kind: "alignment", status: ok ? "completed" : "failed", percent: ok ? 100 : null, message: ok ? "Alinhamento concluído." : "Nada alinhado.", error: null });
          } else if (action.type === "start_translation") {
            // Job avulso: cria o pedido ao agente e fica waiting_agent;
            // conclui quando as traduções completarem (ou complete_agent_request).
            const asked = await requestAgentTranslation({ source: "job", skipConfirm: true,
              currentCues: result.state.cues as Cue[] });
            if (!asked) {
              errors.push("start_translation: sem cues para traduzir.");
              setJob({ kind: "translation", status: "failed", percent: null, message: "Nada para traduzir.", error: null });
            }
          } else if (action.type === "complete_agent_request") {
            const completed = completeAgentRequests({
              id: action.id as string | null, projectId, assetId: asset.id });
            if (!completed.length && action.id)
              errors.push(`complete_agent_request: pedido "${String(action.id)}" não encontrado ou já concluído.`);
            else if (completed.length)
              await completeTranslationFlow(completed, result.state.translations, result.state.cues as Cue[]);
          } else if (action.type === "export_package") {
            await exportPackageViaAi(action.path as string | null);
          } else if (action.type === "send_to_ihub") {
            const result = await sendToIhubViaAi(action.didactics as IhubDidactics | null);
            if (result.status === "error")
              errors.push(result.error ?? "Falha no envio ao iHub.");
          }
        } catch (e) {
          errors.push(String(e));
          setJob({ kind: String(action.type), status: "failed", percent: null, message: "Falha no job.", error: String(e) });
        }
        if (action.type === "select_cue") {
          setSelected(String(action.cueId));
          if (action.seek) { const cue = result.state.cues.find(c => c.id === action.cueId); if (cue) seek(cue.startMs); }
        }
      }
      return { applied: result.applied, errors };
    },
  });


  return <><div className="media-editor-backdrop">
    <section className="media-editor media-editor-v2" role="dialog" aria-modal="true" aria-label="Editor de mídia">
      <header className="media-editor-header">
        <button className="media-editor-back" onClick={() => { if (!aligning && (!dirty || window.confirm("Há alterações na transcrição ou tradução não salvas. Fechar mesmo assim?"))) onClose(); }} disabled={aligning}><ArrowLeft size={16}/> Biblioteca</button>
        <div className="media-editor-title"><span className="eyebrow">EDITOR DE MÍDIA</span><strong>{asset.name}</strong></div>
        <div className="media-editor-actions">
          {saved && <span className="media-editor-saved"><Check size={13}/> Salvo</span>}
          <button className="primary-button" onClick={() => void save()} disabled={saving || loading}><Save size={15}/> {saving ? "Salvando..." : "Salvar"}</button>
          <button className="icon-button" title="Fechar editor" onClick={() => { if (!aligning && (!dirty || window.confirm("Há alterações na transcrição ou tradução não salvas. Fechar mesmo assim?"))) onClose(); }} disabled={aligning}><X size={18}/></button>
        </div>
      </header>
      {error && <div className="media-editor-error">{error}</div>}
      <div style={{ padding: "0 16px", flex: "none" }}><AiEditPanel agentRequests={pendingRequests} title="Cues da lição" hint="A IA edita cues, timing, speaker e tradução em JSON, com autosave. Editar texto/timing invalida o alinhamento de palavras da cue." ai={cueAi}/></div>
      <div className="media-editor-main media-editor-main-v2">
        <main className="media-editor-workarea">
          <section className="media-editor-preview-v2">
            {loading ? <div className="media-editor-placeholder">Preparando vídeo...</div> : src ? <>
              <div className="media-editor-video-wrap">
                <video ref={video} src={src} controls playsInline preload="metadata"
                  onLoadedMetadata={e => { const ms = e.currentTarget.duration * 1000; setDuration(ms); }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                  onTimeUpdate={e => { if (e.currentTarget.paused) setCurrent(e.currentTarget.currentTime * 1000); }} />
                {activeCue?.text && <div className="media-editor-caption">
                  <div className="video-subtitle-en">{renderEditorialEnglish(activeEditorialSuggestion, activeCue.text, current, activeCue)}</div>
                  {(activeEditorialSuggestion?.approved_pt || activeTranslationText) && <div className="video-subtitle-pt">
                    {activeEditorialSuggestion?.approved_pt || activeTranslationText}
                  </div>}
                </div>}
              </div>
              <div className="media-editor-transport">
                <button title="Voltar 5 segundos" onClick={() => seek(current - 5000)}><SkipBack size={16}/></button>
                <button title="Reproduzir" onClick={() => void video.current?.play()}><Play size={16}/></button>
                <button title="Pausar" onClick={() => video.current?.pause()}><Pause size={16}/></button>
                <button title="Avançar 5 segundos" onClick={() => seek(current + 5000)}><SkipForward size={16}/></button>
                <span>{fmt(current)} <i>/</i> {fmt(duration)}</span>
                <button type="button" className="media-editor-secondary-action media-editor-timing-trigger" title="Abrir editor especializado de sincronização" onClick={() => { video.current?.pause(); setIsPlaying(false); setTimingAdjusterOpen(true); }} disabled={loading || saving || aligning || !src || cues.length === 0}>
                  <Clock3 size={14}/> Ajustar timing
                </button>
              </div>
            </> : <div className="media-editor-placeholder">Não foi possível abrir o vídeo.</div>}
          </section>

          <section className="media-editor-timeline-dock">
            <div className="media-editor-timeline-toolbar">
              <div><span className="eyebrow">LINHA DO TEMPO</span><strong>Composição do projeto</strong></div>
              <span className="media-editor-timecode">{fmt(current)} / {fmt(duration)}</span>
            </div>
            <div className="media-editor-ruler-v2">
              <span>00:00</span><span>{fmt(duration / 4)}</span><span>{fmt(duration / 2)}</span><span>{fmt(duration * .75)}</span><span>{fmt(duration)}</span>
            </div>
            <div className="media-editor-tracks">
              {trackNames.map(({ id, label, icon: Icon }) => <div className={`media-editor-track-row ${activeTrack === id ? "is-active" : ""}`} key={id}>
                <button className="media-editor-track-label" onClick={() => { setActiveTrack(id); if (id === "video" || id === "wordbyword") setSelected(null); else if (id === "transcript" && !selected && cues[0]) setSelected(cues[0].id); else if (id === "translation" && !selected && translations[0]) setSelected(translations[0].id); }}>
                  <Icon size={14}/><span>{label}</span>
                </button>
                <div className="media-editor-track-lane" onClick={() => setActiveTrack(id)}>
                  {id === "video" && <button className={`media-editor-track-clip video-clip ${activeTrack === "video" ? "selected" : ""}`} style={{ left: "0%", width: "100%" }} onClick={() => { setActiveTrack("video"); setSelected(null); seek(0); }} title={asset.name}><Film size={12}/><span>{asset.name}</span></button>}
                  {id === "transcript" && transcriptLane}
                  {id === "translation" && translationLane}
                  {id === "wordbyword" && wordByWordLane}
                  <div className="media-editor-lane-playhead" style={{ left: `${pct(current)}%` }}/>
                </div>
              </div>)}
            </div>
            <input className="media-editor-scrubber" aria-label="Navegar pela timeline" type="range" min="0" max={Math.max(1, duration)} step="50" value={Math.min(current, duration || current)} onChange={e => seek(Number(e.target.value))}/>
          </section>
        </main>

        <aside className="media-editor-inspector">
          <div className="media-editor-inspector-head">
            <span className="eyebrow">PROPRIEDADES</span>
            <h3>{trackNames.find(t => t.id === activeTrack)?.label}</h3>
            <p>Selecione um elemento na timeline para editar suas propriedades.</p>
          </div>

          {activeTrack === "video" && <div className="media-editor-inspector-content">
            <div className="media-editor-inspector-card"><Film size={18}/><strong>{asset.name}</strong><span>Mídia de origem do projeto</span></div>
            <div className="media-editor-property"><span>Duração</span><strong>{fmt(duration)}</strong></div>
            <div className="media-editor-property"><span>Posição atual</span><strong>{fmt(current)}</strong></div>
            <div className="media-editor-inspector-note">O clipe original é preservado. Os recortes e posicionamentos da timeline serão configurados como elementos independentes, sem modificar o arquivo-fonte.</div>
          </div>}

          {activeTrack === "transcript" && <div className="media-editor-inspector-content">
            <div className="media-editor-inspector-section">
              <div className="media-editor-section-title"><strong>Transcrição</strong><div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="media-editor-secondary-action" onClick={() => setTimingAdjusterOpen(true)} disabled={loading || saving || aligning || !src || cues.length === 0}><Clock3 size={13}/> Ajustar sincronização</button><button className="primary-button" onClick={addCue} disabled={loading}><Plus size={13}/> Novo trecho</button></div></div>
              {chosen ? <>
                <div className="media-editor-time-fields">
                  <label>Início (ms)<input type="number" min="0" value={chosen.startMs} onChange={e => updateCue(chosen.id, { startMs: Math.max(0, Math.min(Number(e.target.value), chosen.endMs - 100)) })}/></label>
                  <label>Fim (ms)<input type="number" min="1" value={chosen.endMs} onChange={e => updateCue(chosen.id, { endMs: Math.max(chosen.startMs + 100, Number(e.target.value)) })}/></label>
                </div>
                <label className="media-editor-text-label">Texto reconhecido<textarea value={chosen.text} onChange={e => updateCue(chosen.id, { text: e.target.value })} placeholder="Texto da transcrição..."/></label>
                {chosen.words && chosen.words.length > 1 ? <div className="media-editor-inspector-section" style={{ marginTop: 12 }}>
                  <div className="media-editor-section-title"><strong>Dividir este trecho</strong><span className="media-editor-translation-count">{chosen.words.length} palavras</span></div>
                  <p className="media-editor-translation-help">Escolha a palavra que inicia a próxima fala. O corte será feito entre as palavras e os tempos originais serão preservados.</p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {chosen.words.slice(1).map((word, index) => <button key={chosen.id + "-split-" + index} type="button" className="media-editor-secondary-action" onClick={() => void splitCueAtWord(index + 1)} disabled={saving || aligning} title={`Dividir antes de "${word.text.trim()}"`}>Dividir antes de “{word.text.trim()}”</button>)}
                  </div>
                </div> : <div className="media-editor-inspector-note">Para dividir com precisão, alinhe este trecho com o WhisperX. Depois, escolha a palavra que inicia a próxima fala.</div>}

                <div className="media-editor-cue-buttons"><button onClick={() => seek(chosen.startMs)}><Clock3 size={13}/> Ir ao início</button><button className="danger" onClick={() => { setCues(items => items.filter(c => c.id !== chosen.id)); setEditorialResult(null); setSelected(null); setSaved(false); setDirty(true); }}><Trash2 size={13}/> Excluir trecho</button></div>
                <div className="media-editor-inspector-note">{chosen.wordAlignment === "whisperx" ? (chosen.words?.length ?? 0) + " palavras alinhadas pelo WhisperX." : (chosen.words?.length ?? 0) + " palavras identificadas pelo mecanismo de transcrição. O alinhamento preciso ainda está pendente."}</div>
              </> : <div className="media-editor-no-cue"><Captions size={22}/><strong>Nenhum trecho selecionado</strong><span>Selecione um bloco na faixa ou crie um novo trecho.</span></div>}
            </div>
            <div className="media-editor-inspector-section">
              <div className="media-editor-section-title"><strong>Gerar transcrição</strong></div>
              <div className="media-editor-transcription-options">
                <label>Modo<span className="media-editor-inspector-note">Local (Faster-Whisper)</span></label>
                <label>Idioma<select value={transcriptionLanguage} onChange={e => setTranscriptionLanguage(e.target.value)}><option value="">Detectar automaticamente</option><option value="pt">Português</option><option value="en">Inglês</option><option value="es">Espanhol</option><option value="fr">Francês</option><option value="de">Alemão</option><option value="it">Italiano</option></select></label>
                <label>Modelo local<select value={transcriptionModel} onChange={e => setTranscriptionModel(e.target.value)}><option value="tiny">Tiny · mais rápido</option><option value="base">Base</option><option value="small">Small · equilibrado</option><option value="medium">Medium</option><option value="large-v3">Large v3 · mais preciso</option></select></label>
              </div>
              <div className="media-editor-asr-status"><span>{localAsrChecking ? "Verificando mecanismo local..." : localAsrReady ? "Faster-Whisper instalado" : "Faster-Whisper não instalado"}</span>{!localAsrChecking && !localAsrReady && <button onClick={() => void installLocalAsr()} disabled={installingAsr}>{installingAsr ? "Instalando..." : "Instalar suporte local"}</button>}</div>
              <button className="primary-button media-editor-transcribe-button" onClick={() => void transcribe().catch(() => undefined)} disabled={loading || transcribing || !localAsrReady}><Captions size={15}/>{transcribing ? "Transcrevendo..." : "Iniciar transcrição"}</button>
              {transcriptionInfo && <p className="media-editor-transcription-info">{transcriptionInfo}</p>}
            </div>
          </div>}

          {activeTrack === "translation" && <div className="media-editor-inspector-content">
            <div className="media-editor-inspector-section">
              <div className="media-editor-section-title"><strong>Tradução para PT-BR</strong><span className="media-editor-translation-count">{translations.length}/{cues.length}</span></div>
              <p className="media-editor-translation-help">A tradução é feita pelo agente (Jokeborg) no modo IA: o app publica o pedido com as cues (agentRequests no estado) e as traduções voltam por ops set_translation. Sem modo IA, use o pacote externo abaixo (baixar TXT / importar JSON).</p>
              <div className="media-editor-inspector-note" style={{ marginTop: 6 }}>
                <strong>Quem faz cada etapa</strong><br/>
                Tradução PT-BR: <code>agente (Jokeborg) via modo IA</code><br/>
                Transcrição local: <code>Faster-Whisper {transcriptionModel}</code><br/>
                Alinhamento palavra por palavra: <code>WhisperX</code> (runtime local do Nova Generator)<br/>
                Marcações de palavras/expressões: <code>pacote externo (TXT/JSON)</code><br/>
              </div>
              <div className="media-editor-contract-options">
                <label><input type="checkbox" checked={includeWordTranslations} disabled={Boolean(editorialResult)} onChange={e => { setIncludeWordTranslations(e.target.checked); if (!e.target.checked) setIncludeSemanticUnits(false); }}/> Traduções palavra por palavra</label>
                <label><input type="checkbox" checked={includeSemanticUnits} disabled={!includeWordTranslations || Boolean(editorialResult)} onChange={e => setIncludeSemanticUnits(e.target.checked)}/> Agrupamentos de sentido para tradução</label>
                {editorialResult && <button className="media-editor-inline-link" onClick={() => void resetEditorialDraft()}>Reconfigurar predições</button>}
              </div>
              <button className="primary-button media-editor-transcribe-button" onClick={() => void manualTranslate()} disabled={loading || waitingAgent || cues.length === 0}><Languages size={15}/>{waitingAgent ? WAITING_AGENT_MESSAGE : translations.length ? "Pedir nova tradução ao agente" : "Traduzir (agente Jokeborg)"}</button>
              <button className="media-editor-secondary-action" onClick={() => void downloadExternalPackage()} disabled={loading || preparingExternalPackage || cues.length === 0}><Download size={14}/>{preparingExternalPackage ? "Preparando pacote..." : "Baixar TXT para IA externa"}</button>
              {editorialResult && <div className="media-editor-editorial-status">
                <span>{editorialResult.approval === "approved" ? "Resultado aprovado" : "Resultado aguardando revisão humana"}</span>
                {editorialResult.approval === "draft" && <button className="media-editor-secondary-action" onClick={() => void approveEditorial()} disabled={loading || saving || dirty || translationDirty}>Aprovar resultado revisado</button>}
              </div>}
              <input ref={translationFileInput} type="file" accept=".json,application/json" hidden onChange={e => void importTranslations(e.target.files?.[0])}/>
              <button className="media-editor-secondary-action" onClick={() => translationFileInput.current?.click()} disabled={loading || cues.length === 0}>Importar resultado JSON</button>
              {translationInfo && <p className="media-editor-transcription-info">{translationInfo}</p>}
            </div>
            {chosen ? <div className="media-editor-inspector-section">
              <div className="media-editor-section-title"><strong>Trecho selecionado</strong><button className="media-editor-inline-link" onClick={() => { setActiveTrack("transcript"); seek(chosen.startMs); }}>Ver original</button></div>
              <div className="media-editor-source-text">{selectedEditorialSuggestion?.approved_en || chosen.text}</div>
              {selectedEditorialSuggestion && <div className="media-editor-inspector-section" style={{ marginTop: 12, padding: 12, border: "1px solid var(--border-subtle, #343a46)", borderRadius: 10 }}>
                <div className="media-editor-section-title"><strong>Prévia da tradução editorial</strong><span className="media-editor-translation-count">Contrato editorial</span></div>
                <div className="media-editor-source-text" style={{ marginTop: 8 }}>{selectedEditorialSuggestion.approved_en || chosen.text}</div>
                <div style={{ marginTop: 8, fontSize: 14, lineHeight: 1.5, fontWeight: 600 }}>{selectedEditorialSuggestion.approved_pt || translations.find(t => t.id === chosen.id)?.text || "Tradução ainda não disponível"}</div>
              </div>}
              <label className="media-editor-text-label">Tradução em português<textarea value={translations.find(t => t.id === chosen.id)?.text ?? ""} onChange={e => {
                const existing = translations.find(t => t.id === chosen.id);
                if (existing) updateTranslation(chosen.id, e.target.value);
                else { setTranslations(items => [...items, { id: chosen.id, startMs: chosen.startMs, endMs: chosen.endMs, text: e.target.value }].sort((a,b) => a.startMs-b.startMs)); setEditorialResult(current => current ? { ...current, approval: "draft" } : null); setTranslationDirty(true); setDirty(true); setSaved(false); }
              }} placeholder="A tradução deste trecho aparecerá aqui..."/></label>
              <div className="media-editor-inspector-note">Editar esta tradução não modifica o texto reconhecido nem os tempos da transcrição.</div>
            </div> : <div className="media-editor-no-cue"><Languages size={22}/><strong>Nenhum trecho selecionado</strong><span>Selecione um bloco na faixa de tradução ou na transcrição.</span></div>}
          </div>}
          {activeTrack === "wordbyword" && <div className="media-editor-inspector-content">
            <div className="media-editor-inspector-section">
              <div className="media-editor-section-title"><strong>Sincronização palavra por palavra</strong><span className="media-editor-translation-count">{cues.filter(c => c.wordAlignment === "whisperx").length}/{cues.length} blocos</span></div>
              <p className="media-editor-translation-help">O WhisperX calcula os tempos de cada palavra usando o áudio original e o texto transcrito. Os blocos já alinhados são preservados e ignorados nas próximas execuções.</p>
              <button className="primary-button media-editor-transcribe-button" onClick={() => void alignWords().catch(() => undefined)} disabled={loading || saving || aligning || cues.length === 0}>
                <Clock3 size={15}/>{aligning ? "Alinhando palavras..." : "Alinhar palavras com WhisperX"}
              </button>
              {alignmentInfo && <p className="media-editor-transcription-info">{alignmentInfo}</p>}
              <div className="media-editor-inspector-note">{cues.reduce((total, cue) => total + (cue.wordAlignment === "whisperx" ? cue.words?.length ?? 0 : 0), 0)} palavras sincronizadas. Cada bloco concluído é salvo imediatamente no projeto.</div>
              {chosen && <div className="media-editor-source-text">{chosen.text}</div>}
            </div>
          </div>}
        </aside>
      </div>
    </section>
  </div>{timingAdjusterOpen && src && <SubtitleTimingAdjuster title="Ajustar sincronização das legendas" videoUrl={src} durationMs={Math.max(duration, asset.durationMs ?? 0, ...cues.map(cue => cue.endMs), 1)} cues={cues.map(cue => ({id:cue.id,text:cue.text,translation:translations.find(item=>item.id===cue.id)?.text ?? "",startMs:cue.startMs,endMs:cue.endMs,words:cue.words ?? []}))} selectedCueId={selected} onCancel={() => setTimingAdjusterOpen(false)} onSave={persistAdjustedTimings}/>}</>;
}
