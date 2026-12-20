import type { MotionGraphic } from "../motion-graphics/model";
import { sceneSpecToMotionGraphics } from "../motion-graphics/super-json-import";
import { validateSceneSpec } from "../../shared/scene-spec";
import type { MediaAsset } from "../../shared/types";
import type { TimelineClip } from "../timeline/model";
import { clipEnd, defaultDuration } from "../timeline/model";
import {
  createMotionElement,
  normalizeStoredMotionElements,
} from "../motion-graphics/elements";
import type {
  MotionElement,
  MotionElementEntrance,
  MotionElementKind,
  MotionElementProgressPosition,
  MotionElementShape,
} from "../motion-graphics/elements";

/**
 * Modo "Editar como IA": operações de texto que a IA escreve em
 * ai-edit.json e o editor aplica em tempo real. Formato documentado em
 * docs/ai-edit.md. Este módulo é puro: recebe as camadas atuais e devolve
 * as próximas, sem tocar em React/Tauri — erros viram mensagens, nunca
 * exceção que derrube o editor.
 *
 * Escopo: camadas de texto (textLayers), clipes de mídia da timeline
 * (move/trim/remove/add) e elementos animados (motionElements:
 * add_element/update_element/remove_element/clear_elements). Legendas
 * (isCaption) nunca são criadas/alteradas/
 * removidas diretamente por aqui — o editor realinha as legendas de um clipe
 * movido/aparado usando `clipChanges`, como faz no arrastar manual.
 * `add_media` com `path` depende de importação assíncrona no backend: o
 * editor pré-importa os caminhos (extractAiEditImportPaths) e passa os
 * assets resultantes no contexto, então aqui tudo continua síncrono/puro.
 */

export type AiEditClipContext = {
  clips: TimelineClip[];
  assets: MediaAsset[];
  /** Elementos animados atuais (título/faixa/forma/barra); opcional p/ compat. */
  elements?: MotionElement[];
};

export type AiEditResult = {
  next: MotionGraphic[];
  applied: number;
  errors: string[];
  /** Último elemento de texto criado/alterado, para seleção no editor. */
  lastTouchedId: string | null;
  /** Clipes após as ops (igual ao contexto se nenhuma op de clipe aplicou). */
  nextClips: TimelineClip[];
  /** Último clipe criado/alterado, para seleção no editor. */
  lastTouchedClipId: string | null;
  /** Antes/depois de cada clipe movido/aparado (realinhar legendas). */
  clipChanges: Array<{ before: TimelineClip; after: TimelineClip }>;
  /** Clipe removidos (limpar legendas órfãs/seleção no editor). */
  removedClipIds: string[];
  /** Elementos animados após as ops (igual ao contexto se nenhuma aplicou). */
  nextElements: MotionElement[];
  /** Último elemento criado/alterado, para seleção no editor. */
  lastTouchedElementId: string | null;
  /** Elementos removidos (limpar seleção no editor). */
  removedElementIds: string[];
};

const PRESETS = ["pop", "slide", "zoom", "typewriter", "impact", "composition"] as const;
const SOUNDS = ["pop", "whoosh", "impact", "click", "none"] as const;
const ALIGNS = ["left", "center", "right"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Patch parcial válido de um MotionGraphic a partir de campos crus da IA. */
function readPatch(raw: Record<string, unknown>): Partial<MotionGraphic> {
  const patch: Partial<MotionGraphic> = {};
  if (typeof raw.text === "string") patch.text = raw.text;
  if (typeof raw.icon === "string") patch.icon = raw.icon;
  const startMs = asNumber(raw.startMs);
  if (startMs !== undefined) patch.startMs = Math.max(0, Math.round(startMs));
  const endMs = asNumber(raw.endMs);
  if (endMs !== undefined) patch.endMs = Math.max(0, Math.round(endMs));
  const durationMs = asNumber(raw.durationMs);
  if (durationMs !== undefined && patch.endMs === undefined) {
    const base = patch.startMs ?? 0;
    patch.endMs = base + Math.max(100, Math.round(durationMs));
  }
  const x = asNumber(raw.x);
  if (x !== undefined) patch.x = clamp(x, 0, 100);
  const y = asNumber(raw.y);
  if (y !== undefined) patch.y = clamp(y, 0, 100);
  const fontSize = asNumber(raw.fontSize);
  if (fontSize !== undefined) patch.fontSize = clamp(Math.round(fontSize), 8, 400);
  const fontWeight = asNumber(raw.fontWeight);
  if (fontWeight !== undefined) patch.fontWeight = clamp(Math.round(fontWeight), 100, 1000);
  const color = asString(raw.color);
  if (color) patch.color = color;
  const accent = asString(raw.accent);
  if (accent) patch.accent = accent;
  const fontFamily = asString(raw.fontFamily);
  if (fontFamily) patch.fontFamily = fontFamily;
  if (ALIGNS.includes(raw.textAlign as (typeof ALIGNS)[number])) {
    patch.textAlign = raw.textAlign as MotionGraphic["textAlign"];
  }
  if (PRESETS.includes(raw.preset as (typeof PRESETS)[number])) {
    patch.preset = raw.preset as MotionGraphic["preset"];
  }
  if (SOUNDS.includes(raw.sound as (typeof SOUNDS)[number])) {
    patch.sound = raw.sound as MotionGraphic["sound"];
  }
  const entrance = asNumber(raw.entranceDurationMs);
  if (entrance !== undefined) patch.entranceDurationMs = clamp(Math.round(entrance), 100, 10000);
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  return patch;
}

function normalizeTiming(item: MotionGraphic): MotionGraphic {
  const startMs = Math.max(0, Math.round(item.startMs));
  const endMs = Math.max(startMs + 100, Math.round(item.endMs));
  return { ...item, startMs, endMs, durationMs: endMs - startMs };
}

function newTextLayer(id: string, raw: Record<string, unknown>): MotionGraphic {
  const patch = readPatch(raw);
  const startMs = patch.startMs ?? 0;
  return normalizeTiming({
    id,
    text: patch.text ?? "TEXTO",
    icon: patch.icon ?? "",
    fontFamily: patch.fontFamily ?? "Arial",
    fontWeight: patch.fontWeight ?? 900,
    textAlign: patch.textAlign ?? "center",
    startMs,
    endMs: patch.endMs ?? startMs + 3000,
    durationMs: 3000,
    entranceDurationMs: patch.entranceDurationMs ?? 700,
    preset: patch.preset ?? "pop",
    typewriterDurationMs: 1500,
    color: patch.color ?? "#ffffff",
    accent: patch.accent ?? "#B8F34A",
    fontSize: patch.fontSize ?? 72,
    x: patch.x ?? 50,
    y: patch.y ?? 72,
    sound: patch.sound ?? "none",
    soundId: "",
    soundVolume: 80,
    visible: patch.visible ?? true,
  });
}

/** Nome comparável: basename, minúsculas, sem extensão. */
export function normalizeAssetName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[^.]+$/, "").trim().toLowerCase();
}

function findAssetByName(assets: MediaAsset[], name: string): MediaAsset | undefined {
  const wanted = normalizeAssetName(name);
  return assets.find(asset =>
    normalizeAssetName(asset.name) === wanted
    || normalizeAssetName(asset.originalName) === wanted);
}

/**
 * Caminhos de `add_media` com `path` que ainda não estão na biblioteca —
 * o editor importa esses arquivos antes de aplicar as ops.
 */
export function extractAiEditImportPaths(content: string, assets: MediaAsset[]): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.ops)) return [];
  const paths: string[] = [];
  for (const rawOp of parsed.ops) {
    if (!isRecord(rawOp) || rawOp.op !== "add_media") continue;
    const path = asString(rawOp.path);
    if (path && !findAssetByName(assets, path) && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

const MAX_IMAGE_CLIP_MS = 10 * 60 * 1000; // mesmo teto do trim manual
const MIN_CLIP_MS = 100;

/** Normaliza tempos de um clipe: inteiros, >= 0, duração mínima, teto por tipo. */
function normalizeClip(clip: TimelineClip, asset: MediaAsset | undefined): TimelineClip {
  const timelineStartMs = Math.max(0, Math.round(clip.timelineStartMs));
  const sourceStartMs = Math.max(0, Math.round(clip.sourceStartMs));
  let sourceEndMs = Math.round(clip.sourceEndMs);
  const knownDuration = clip.sourceDurationMs ?? asset?.durationMs ?? undefined;
  const maxEnd = asset?.kind === "image"
    ? sourceStartMs + MAX_IMAGE_CLIP_MS
    : knownDuration && knownDuration > 0 ? knownDuration : undefined;
  if (maxEnd !== undefined) sourceEndMs = Math.min(sourceEndMs, maxEnd);
  sourceEndMs = Math.max(sourceStartMs + MIN_CLIP_MS, sourceEndMs);
  return { ...clip, timelineStartMs, sourceStartMs, sourceEndMs };
}

/** Patch de tempos de clipe a partir de campos crus (move/trim/set/add). */
function readClipPatch(raw: Record<string, unknown>, clip: TimelineClip): Partial<TimelineClip> {
  const patch: Partial<TimelineClip> = {};
  const timelineStartMs = asNumber(raw.timelineStartMs);
  if (timelineStartMs !== undefined) patch.timelineStartMs = timelineStartMs;
  const sourceStartMs = asNumber(raw.sourceStartMs);
  if (sourceStartMs !== undefined) patch.sourceStartMs = sourceStartMs;
  const sourceEndMs = asNumber(raw.sourceEndMs);
  if (sourceEndMs !== undefined) patch.sourceEndMs = sourceEndMs;
  const durationMs = asNumber(raw.durationMs);
  if (durationMs !== undefined && patch.sourceEndMs === undefined) {
    patch.sourceEndMs = (patch.sourceStartMs ?? clip.sourceStartMs) + Math.max(MIN_CLIP_MS, durationMs);
  }
  const volume = asNumber(raw.volume);
  if (volume !== undefined) patch.volume = clamp(Math.round(volume), 0, 100);
  if (typeof raw.muted === "boolean") patch.muted = raw.muted;
  return patch;
}

const ELEMENT_KINDS: MotionElementKind[] = ["title", "lower-third", "shape", "progress-bar"];
const ELEMENT_SHAPES: MotionElementShape[] = ["rounded-rect", "circle", "line", "arrow"];
const ELEMENT_ENTRANCES: MotionElementEntrance[] = ["none", "fade", "slide-left", "slide-up", "pop"];
const ELEMENT_PROGRESS_POSITIONS: MotionElementProgressPosition[] = ["top", "bottom"];

/**
 * Patch parcial válido de um MotionElement a partir de campos crus da IA.
 * `fallbackStartMs` ancora `durationMs` quando a op não traz `startMs`
 * (start atual no update; 0 na criação). Valores fora da faixa são
 * clampados depois por normalizeStoredMotionElements, como na persistência.
 */
function readElementPatch(
  raw: Record<string, unknown>,
  fallbackStartMs: number,
): Partial<MotionElement> {
  const patch: Partial<MotionElement> = {};
  if (ELEMENT_KINDS.includes(raw.kind as MotionElementKind)) {
    patch.kind = raw.kind as MotionElementKind;
  }
  if (typeof raw.text === "string") patch.text = raw.text;
  const startMs = asNumber(raw.startMs);
  if (startMs !== undefined) patch.startMs = Math.max(0, Math.round(startMs));
  const endMs = asNumber(raw.endMs);
  if (endMs !== undefined) patch.endMs = Math.max(0, Math.round(endMs));
  const durationMs = asNumber(raw.durationMs);
  if (durationMs !== undefined && patch.endMs === undefined) {
    patch.endMs = (patch.startMs ?? fallbackStartMs) + Math.max(300, Math.round(durationMs));
  }
  const numeric = [
    "x", "y", "width", "height", "fontSize", "opacity",
    "entranceDurationMs", "glowRadius", "glowIntensity",
  ] as const;
  for (const field of numeric) {
    const value = asNumber(raw[field]);
    if (value !== undefined) patch[field] = value;
  }
  const color = asString(raw.color);
  if (color) patch.color = color;
  // `accent` é o nome usado nas camadas de texto; aceito como alias.
  const accentColor = asString(raw.accentColor) ?? asString(raw.accent);
  if (accentColor) patch.accentColor = accentColor;
  const backgroundColor = asString(raw.backgroundColor);
  if (backgroundColor) patch.backgroundColor = backgroundColor;
  const glowColor = asString(raw.glowColor);
  if (glowColor) patch.glowColor = glowColor;
  if (ELEMENT_SHAPES.includes(raw.shape as MotionElementShape)) {
    patch.shape = raw.shape as MotionElementShape;
  }
  if (ELEMENT_ENTRANCES.includes(raw.entrance as MotionElementEntrance)) {
    patch.entrance = raw.entrance as MotionElementEntrance;
  }
  if (ELEMENT_PROGRESS_POSITIONS.includes(raw.progressPosition as MotionElementProgressPosition)) {
    patch.progressPosition = raw.progressPosition as MotionElementProgressPosition;
  }
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  if (typeof raw.glowEnabled === "boolean") patch.glowEnabled = raw.glowEnabled;
  if (typeof raw.glowPulse === "boolean") patch.glowPulse = raw.glowPulse;
  return patch;
}

/** Clampa um elemento candidato com as mesmas regras da persistência. */
function normalizeElement(candidate: MotionElement): MotionElement {
  return normalizeStoredMotionElements([candidate])[0] ?? candidate;
}

/** Texto comparável: sem `*` de destaque, minúsculas e sem acentos. */
function normalizeElementText(text: string): string {
  return text
    .replace(/\*/g, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

export function applyAiEditOps(
  current: MotionGraphic[],
  content: string,
  clipContext?: AiEditClipContext,
): AiEditResult {
  const errors: string[] = [];
  const emptyClips = {
    nextClips: clipContext?.clips ?? [],
    lastTouchedClipId: null,
    clipChanges: [] as AiEditResult["clipChanges"],
    removedClipIds: [] as string[],
    nextElements: clipContext?.elements ?? [],
    lastTouchedElementId: null,
    removedElementIds: [] as string[],
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return { next: current, applied: 0, errors: [`JSON inválido: ${String(error)}`], lastTouchedId: null, ...emptyClips };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.ops)) {
    return {
      next: current,
      applied: 0,
      errors: ['Formato esperado: { "version": "1.0", "ops": [ ... ] }.'],
      lastTouchedId: null,
      ...emptyClips,
    };
  }
  if (parsed.version !== undefined && parsed.version !== "1.0") {
    errors.push(`Versão "${String(parsed.version)}" desconhecida; tentando aplicar mesmo assim.`);
  }

  let next = [...current];
  let applied = 0;
  let lastTouchedId: string | null = null;
  let nextClips = [...(clipContext?.clips ?? [])];
  const assets = clipContext?.assets ?? [];
  let lastTouchedClipId: string | null = null;
  const clipChanges: AiEditResult["clipChanges"] = [];
  const removedClipIds: string[] = [];
  let nextElements = [...(clipContext?.elements ?? [])];
  let lastTouchedElementId: string | null = null;
  const removedElementIds: string[] = [];

  const upsertElement = (item: MotionElement) => {
    const index = nextElements.findIndex(existing => existing.id === item.id);
    if (index >= 0) nextElements[index] = item;
    else nextElements = [...nextElements, item];
    lastTouchedElementId = item.id;
  };

  const assetOf = (clip: TimelineClip) => assets.find(asset => asset.id === clip.assetId);

  /** Resolve um clipe por id ou assetName; registra erro e devolve null. */
  const resolveClip = (rawOp: Record<string, unknown>, label: string): TimelineClip | null => {
    const id = asString(rawOp.id);
    if (id) {
      const clip = nextClips.find(item => item.id === id);
      if (!clip) errors.push(`${label}: nenhum clipe com id "${id}".`);
      return clip ?? null;
    }
    const assetName = asString(rawOp.assetName);
    if (assetName) {
      const asset = findAssetByName(assets, assetName);
      if (!asset) {
        errors.push(`${label}: nenhum asset chamado "${assetName}" na biblioteca.`);
        return null;
      }
      const matches = nextClips.filter(item => item.assetId === asset.id);
      if (!matches.length) {
        errors.push(`${label}: "${assetName}" está na biblioteca, mas sem clipe na timeline (use add_media).`);
        return null;
      }
      if (matches.length > 1) {
        errors.push(`${label}: "${assetName}" tem ${matches.length} clipes na timeline; informe o "id" do clipe (veja ai-edit-state.json).`);
        return null;
      }
      return matches[0];
    }
    errors.push(`${label}: informe "id" ou "assetName" do clipe.`);
    return null;
  };

  const patchClip = (clip: TimelineClip, rawOp: Record<string, unknown>) => {
    const after = normalizeClip({ ...clip, ...readClipPatch(rawOp, clip) }, assetOf(clip));
    nextClips = nextClips.map(item => item.id === clip.id ? after : item);
    clipChanges.push({ before: clip, after });
    lastTouchedClipId = clip.id;
    applied += 1;
  };

  const upsert = (item: MotionGraphic) => {
    const index = next.findIndex(existing => existing.id === item.id && !existing.isCaption);
    if (index >= 0) next[index] = item;
    else next = [...next, item];
    lastTouchedId = item.id;
  };

  parsed.ops.forEach((rawOp, opIndex) => {
    const label = `op ${opIndex + 1}`;
    if (!isRecord(rawOp) || typeof rawOp.op !== "string") {
      errors.push(`${label}: sem campo "op" válido, ignorada.`);
      return;
    }
    switch (rawOp.op) {
      case "add_text": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existing = next.find(item => item.id === id && !item.isCaption);
        // add com id existente = update (idempotente para reenvios da IA).
        upsert(existing ? normalizeTiming({ ...existing, ...readPatch(rawOp), id }) : newTextLayer(id, rawOp));
        applied += 1;
        break;
      }
      case "update": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (update): falta o "id".`);
          return;
        }
        const existing = next.find(item => item.id === id && !item.isCaption);
        if (!existing) {
          errors.push(`${label} (update): nenhum texto com id "${id}".`);
          return;
        }
        const patch = isRecord(rawOp.patch) ? readPatch(rawOp.patch) : readPatch(rawOp);
        upsert(normalizeTiming({ ...existing, ...patch, id }));
        applied += 1;
        break;
      }
      case "remove": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (remove): falta o "id".`);
          return;
        }
        const before = next.length;
        next = next.filter(item => item.id !== id || item.isCaption);
        if (next.length === before) {
          errors.push(`${label} (remove): nenhum texto com id "${id}".`);
          return;
        }
        if (lastTouchedId === id) lastTouchedId = null;
        applied += 1;
        break;
      }
      case "clear_texts": {
        next = next.filter(item => item.isCaption);
        lastTouchedId = null;
        applied += 1;
        break;
      }
      case "import_scene_spec": {
        const spec = rawOp.spec ?? rawOp.sceneSpec;
        if (!validateSceneSpec(spec)) {
          errors.push(`${label} (import_scene_spec): Scene Spec inválido (versão 1.0).`);
          return;
        }
        // playhead 0: startOffsetMs dos blocos é o tempo absoluto na
        // timeline. Os ids dos blocos são preservados para update/remove
        // posteriores por id estável.
        const created = sceneSpecToMotionGraphics(spec, 0);
        const blockIds = spec.scenes.flatMap(scene => scene.blocks.map(block => block.id));
        created.forEach((item, index) => {
          upsert(normalizeTiming({ ...item, id: blockIds[index] ?? item.id }));
        });
        applied += 1;
        break;
      }
      case "move_clip":
      case "trim_clip":
      case "set_clip": {
        const clip = resolveClip(rawOp, `${label} (${rawOp.op})`);
        if (clip) patchClip(clip, rawOp);
        break;
      }
      case "remove_clip": {
        const clip = resolveClip(rawOp, `${label} (remove_clip)`);
        if (!clip) break;
        nextClips = nextClips.filter(item => item.id !== clip.id);
        removedClipIds.push(clip.id);
        if (lastTouchedClipId === clip.id) lastTouchedClipId = null;
        applied += 1;
        break;
      }
      case "add_media": {
        const path = asString(rawOp.path);
        const assetName = asString(rawOp.assetName);
        const assetId = asString(rawOp.assetId);
        const asset = assetId
          ? assets.find(item => item.id === assetId)
          : findAssetByName(assets, assetName ?? path ?? "");
        if (!asset) {
          errors.push(path
            ? `${label} (add_media): não foi possível importar "${path}" (arquivo não encontrado ou formato não suportado).`
            : `${label} (add_media): nenhum asset chamado "${assetName ?? assetId ?? ""}" na biblioteca.`);
          break;
        }
        // Idempotente: se já há clipe desse asset, reposiciona/apara em vez
        // de duplicar (reenvio do mesmo arquivo de ops não empilha clipes).
        const existing = nextClips.find(item => item.assetId === asset.id);
        if (existing) {
          patchClip(existing, rawOp);
          break;
        }
        const visualEnd = nextClips
          .filter(item => assetOf(item)?.kind !== "audio")
          .reduce((max, item) => Math.max(max, clipEnd(item)), 0);
        const base: TimelineClip = {
          id: asString(rawOp.id) ?? crypto.randomUUID(),
          assetId: asset.id,
          sourceStartMs: 0,
          sourceEndMs: defaultDuration(asset),
          timelineStartMs: asset.kind === "audio" ? 0 : visualEnd,
          volume: 100,
          muted: false,
        };
        const clip = normalizeClip({ ...base, ...readClipPatch(rawOp, base) }, asset);
        nextClips = [...nextClips, clip];
        lastTouchedClipId = clip.id;
        applied += 1;
        break;
      }
      case "add_element": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existing = nextElements.find(item => item.id === id);
        if (existing) {
          // add com id existente = update (idempotente para reenvios da IA).
          const patch = readElementPatch(rawOp, existing.startMs);
          upsertElement(normalizeElement({ ...existing, ...patch, id }));
          applied += 1;
          break;
        }
        if (!ELEMENT_KINDS.includes(rawOp.kind as MotionElementKind)) {
          errors.push(`${label} (add_element): "kind" inválido ou ausente (use ${ELEMENT_KINDS.join("|")}).`);
          break;
        }
        const kind = rawOp.kind as MotionElementKind;
        const patch = readElementPatch(rawOp, 0);
        // Defaults do editor por kind (texto/posição/entrada); a op sobrescreve.
        const base = createMotionElement(kind, patch.startMs ?? 0, patch.endMs ?? 10000);
        upsertElement(normalizeElement({ ...base, ...patch, id, kind }));
        applied += 1;
        break;
      }
      case "update_element": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (update_element): falta o "id".`);
          break;
        }
        const existing = nextElements.find(item => item.id === id);
        if (!existing) {
          errors.push(`${label} (update_element): nenhum elemento com id "${id}".`);
          break;
        }
        const rawPatch = isRecord(rawOp.patch) ? rawOp.patch : rawOp;
        const patch = readElementPatch(rawPatch, existing.startMs);
        upsertElement(normalizeElement({ ...existing, ...patch, id }));
        applied += 1;
        break;
      }
      case "remove_element": {
        const id = asString(rawOp.id);
        const textContains = asString(rawOp.textContains);
        if (rawOp.kind !== undefined && !ELEMENT_KINDS.includes(rawOp.kind as MotionElementKind)) {
          errors.push(`${label} (remove_element): "kind" inválido (use ${ELEMENT_KINDS.join("|")}).`);
          break;
        }
        const kind = rawOp.kind as MotionElementKind | undefined;
        if (!id && !textContains) {
          errors.push(`${label} (remove_element): informe "id" ou "textContains".`);
          break;
        }
        const needle = textContains ? normalizeElementText(textContains) : "";
        const matches = nextElements.filter(item =>
          (!id || item.id === id)
          && (!kind || item.kind === kind)
          && (!needle || normalizeElementText(item.text).includes(needle)));
        if (!matches.length) {
          errors.push(id
            ? `${label} (remove_element): nenhum elemento com id "${id}".`
            : `${label} (remove_element): nenhum elemento com texto contendo "${textContains}".`);
          break;
        }
        const matchIds = new Set(matches.map(item => item.id));
        nextElements = nextElements.filter(item => !matchIds.has(item.id));
        removedElementIds.push(...matchIds);
        if (lastTouchedElementId && matchIds.has(lastTouchedElementId)) {
          lastTouchedElementId = null;
        }
        applied += 1;
        break;
      }
      case "clear_elements": {
        removedElementIds.push(...nextElements.map(item => item.id));
        nextElements = [];
        lastTouchedElementId = null;
        applied += 1;
        break;
      }
      default:
        errors.push(`${label}: operação desconhecida "${rawOp.op}".`);
    }
  });

  return {
    next, applied, errors, lastTouchedId,
    nextClips, lastTouchedClipId, clipChanges, removedClipIds,
    nextElements, lastTouchedElementId, removedElementIds,
  };
}
