import type { TimelineClip, TimelineGroup } from "./model";
import { clipDuration } from "./model";
import type { MotionGraphic } from "../motion-graphics/model";
import type { ImageOverlay } from "../image-overlays/model";
import type { MotionElement } from "../motion-graphics/elements";
import { normalizeStoredMotionElements } from "../motion-graphics/elements";
import { normalizeKeyframes } from "../motion-graphics/keyframes";
import { normalizeEffects } from "../motion-graphics/effects";
import { normalizeDepth25dTag } from "../motion-graphics/depth-2-5d";
import { normalizeRigTag } from "../motion-graphics/rig";
import { normalizeColorGrade } from "../motion-graphics/color-grade";
import { normalizeExpressions } from "../motion-graphics/expressions";
import { normalizeParentLinks } from "../motion-graphics/parenting";
import { normalizeStoredPrecompInstances, normalizeStoredPrecomps } from "../motion-graphics/precomp";
import type { PrecompDefinition, PrecompInstance } from "../motion-graphics/precomp";

/**
 * Serialized TTK timeline state. This is the payload exchanged with the
 * backend through `load_ttk_timeline` / `save_ttk_timeline` (a JSON string)
 * and mirrored to localStorage as an offline cache/fallback.
 */
export type TtkTimelineSession = {
  playheadMs: number;
  timelineZoom: number;
  activeTool: string;
  selectedId: string | null;
  selectedMotionId: string | null;
  selectedElementId: string | null;
};

export type TtkTimelinePayload = {
  version: 1;
  savedAt: number;
  clips: TimelineClip[];
  groups: TimelineGroup[];
  textLayers: MotionGraphic[];
  captions: MotionGraphic[];
  motionOrder: string[];
  imageOverlays: ImageOverlay[];
  /** Motion-graphics elements; absent in payloads saved before they existed. */
  motionElements: MotionElement[];
  /** Pré-composições (precomp.ts); ausentes em payloads antigos. */
  precomps: PrecompDefinition[];
  precompInstances: PrecompInstance[];
  captionGlobalStyle: Record<string, unknown> | null;
  session: TtkTimelineSession | null;
};

export type TtkTimelineState = Omit<TtkTimelinePayload, "version" | "savedAt">;

export function serializeTtkTimeline(state: TtkTimelineState): string {
  const payload: TtkTimelinePayload = { version: 1, savedAt: Date.now(), ...state };
  return JSON.stringify(payload);
}

/** Normalizes clip records, including the legacy startMs/endMs shape. */
export function normalizeStoredClips(parsed: unknown): TimelineClip[] {
  const restored: TimelineClip[] = [];
  let legacyCursor = 0;
  for (const raw of Array.isArray(parsed) ? parsed : []) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.assetId !== "string") continue;
    const oldStart = Number(record.startMs ?? record.sourceStartMs ?? 0);
    const oldEnd = Number(record.endMs ?? record.sourceEndMs ?? 0);
    if (!Number.isFinite(oldStart) || !Number.isFinite(oldEnd) || oldEnd <= oldStart) continue;
    const isNew = Number.isFinite(record.timelineStartMs) && Number.isFinite(record.sourceStartMs) && Number.isFinite(record.sourceEndMs);
    const clip: TimelineClip = {
      id: record.id,
      assetId: record.assetId,
      sourceStartMs: isNew ? Number(record.sourceStartMs) : oldStart,
      sourceEndMs: isNew ? Number(record.sourceEndMs) : oldEnd,
      sourceDurationMs: Number.isFinite(record.sourceDurationMs) ? Math.max(0, Number(record.sourceDurationMs)) : undefined,
      timelineStartMs: isNew ? Math.max(0, Number(record.timelineStartMs)) : legacyCursor,
      volume: Number.isFinite(record.volume) ? Math.max(0, Math.min(100, Number(record.volume))) : 100,
      muted: record.muted === true,
      cameraMotion: ["none", "zoom-in", "zoom-out", "pan-left", "pan-right", "pan-up", "pan-down"].includes(String(record.cameraMotion)) ? record.cameraMotion as TimelineClip["cameraMotion"] : "none",
      transitionMs: Number.isFinite(record.transitionMs) ? Math.max(0, Math.min(2000, Number(record.transitionMs))) : 500,
      transitionType: ["fade-black", "fade-white", "flash"].includes(String(record.transitionType)) ? record.transitionType as TimelineClip["transitionType"] : "fade-black",
      effects: normalizeEffects(record.effects),
      colorGrade: normalizeColorGrade(record.colorGrade),
    };
    restored.push(clip);
    if (!isNew) legacyCursor += clipDuration(clip);
  }
  return restored;
}

export function normalizeStoredGroups(parsed: unknown): TimelineGroup[] {
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((group): group is TimelineGroup =>
    !!group && typeof group === "object"
    && typeof (group as TimelineGroup).id === "string"
    && Array.isArray((group as TimelineGroup).members)
    && (group as TimelineGroup).members.length >= 2);
}

/** Normalizes text layers/captions, including legacy composition/icon fields. */
export function normalizeStoredMotion(source: unknown): MotionGraphic[] {
  const items = Array.isArray(source) ? source : [];
  const unique = [...new Map(
    items.filter((item): item is MotionGraphic => !!item && typeof item === "object" && !!(item as MotionGraphic).id)
      .map(item => [item.id, item] as const),
  ).values()];
  return unique.map(item => {
    const startMs = Math.max(0, Number(item.startMs) || 0);
    const legacyDuration = Math.max(300, Number(item.durationMs) || 1800);
    const endMs = Number.isFinite(item.endMs) ? Math.max(startMs + 300, Number(item.endMs)) : startMs + legacyDuration;
    const legacyComposition = item.preset === "composition";
    const legacyIcon = item.icon || (legacyComposition ? item.elements?.find(element => element.type === "icon")?.content : "");
    const hasWordTiming = item.isCaption && Array.isArray(item.captionWords) && item.captionWords.length > 0;
    const captionMode = item.captionMode || (hasWordTiming ? "karaoke" : item.captionTranslation ? "bilingual" : "source");
    return {
      ...item,
      captionMode,
      preset: legacyComposition ? "pop" as const : item.preset,
      // Preset "none" persiste estático (entrance 0), nunca vira 700/pop.
      entranceDurationMs: item.preset === "none" ? 0 : Math.max(100, Math.min(10000, Number(item.entranceDurationMs) || 700)),
      typewriterDurationMs: Math.max(100, Math.min(10000, Number(item.typewriterDurationMs) || 1500)),
      icon: legacyIcon || "",
      fontFamily: item.fontFamily || "Arial",
      fontWeight: item.fontWeight || 900,
      textAlign: item.textAlign || "center" as const,
      startMs,
      endMs,
      durationMs: endMs - startMs,
      x: Number.isFinite(item.x) ? item.x : 50,
      y: Number.isFinite(item.y) ? item.y : 50,
      // Keyframes inválidos são descartados na leitura; legendas não têm.
      keyframes: item.isCaption ? undefined : normalizeKeyframes(item.keyframes),
      // Efeitos idem: normalize na leitura, legendas não têm.
      effects: item.isCaption ? undefined : normalizeEffects(item.effects),
      // Expressões idem (expressions.ts).
      expressions: item.isCaption ? undefined : normalizeExpressions(item.expressions),
      // Pai (nulo) só em texto; validade/ciclo conferidos com os elementos.
      parentId: !item.isCaption && typeof item.parentId === "string" && item.parentId
        ? item.parentId
        : undefined,
    };
  });
}

export function normalizeStoredOverlays(parsed: unknown): ImageOverlay[] {
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is ImageOverlay =>
      !!item && typeof item === "object"
      && typeof (item as ImageOverlay).id === "string"
      && typeof (item as ImageOverlay).assetId === "string"
      && Number.isFinite((item as ImageOverlay).startMs)
      && Number.isFinite((item as ImageOverlay).endMs))
    .map(item => ({
      ...item,
      effects: normalizeEffects(item.effects),
      colorGrade: normalizeColorGrade(item.colorGrade),
      depth25d: normalizeDepth25dTag(item.depth25d),
      rig: normalizeRigTag(item.rig),
      parentId: typeof item.parentId === "string" && item.parentId ? item.parentId : undefined,
    }));
}

export function normalizeStoredSession(parsed: unknown): TtkTimelineSession | null {
  if (!parsed || typeof parsed !== "object") return null;
  const session = parsed as Record<string, unknown>;
  return {
    playheadMs: Number.isFinite(session.playheadMs) ? Math.max(0, Number(session.playheadMs)) : 0,
    timelineZoom: Number.isFinite(session.timelineZoom) ? Math.max(50, Math.min(200, Number(session.timelineZoom))) : 100,
    activeTool: typeof session.activeTool === "string" ? session.activeTool : "media",
    selectedId: typeof session.selectedId === "string" ? session.selectedId : null,
    selectedMotionId: typeof session.selectedMotionId === "string" ? session.selectedMotionId : null,
    selectedElementId: typeof session.selectedElementId === "string" ? session.selectedElementId : null,
  };
}

/**
 * Parses a backend payload. Returns null when the payload is not a valid
 * timeline document, so the caller can fall back to the localStorage cache
 * without overwriting the stored original.
 */
export function parseTtkTimelinePayload(raw: string): TtkTimelineState | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.clips)) return null;
  const textLayers = normalizeStoredMotion(record.textLayers).filter(item => !item.isCaption);
  const captions = normalizeStoredMotion(record.captions).filter(item => !!item.isCaption);
  const motionOrder = Array.isArray(record.motionOrder)
    ? record.motionOrder.filter((id): id is string => typeof id === "string")
    : [...textLayers, ...captions].map(item => item.id);
  const motionElements = normalizeStoredMotionElements(record.motionElements);
  // Definição/instância inválida cai no normalize (precomp.ts), sem
  // quebrar o resto da timeline.
  const precomps = normalizeStoredPrecomps(record.precomps);
  return {
    clips: normalizeStoredClips(record.clips),
    groups: normalizeStoredGroups(record.groups),
    // Pai inválido/ciclo cai na leitura (parenting.ts).
    textLayers: normalizeParentLinks(textLayers, motionElements),
    captions,
    motionOrder,
    imageOverlays: normalizeParentLinks(normalizeStoredOverlays(record.imageOverlays), motionElements),
    // Safe migration: old payloads have no motionElements field.
    motionElements,
    precomps,
    precompInstances: normalizeStoredPrecompInstances(record.precompInstances, precomps),
    captionGlobalStyle: record.captionGlobalStyle && typeof record.captionGlobalStyle === "object" && !Array.isArray(record.captionGlobalStyle)
      ? record.captionGlobalStyle as Record<string, unknown>
      : null,
    session: normalizeStoredSession(record.session),
  };
}
