import type { MotionGraphic } from "../motion-graphics/model";
import { sceneSpecToMotionGraphics } from "../motion-graphics/super-json-import";
import { validateSceneSpec } from "../../shared/scene-spec";
import type { MediaAsset } from "../../shared/types";
import type { TimelineClip } from "../timeline/model";
import { clipEnd, defaultDuration } from "../timeline/model";

/**
 * Modo "Editar como IA": operações de texto que a IA escreve em
 * ai-edit.json e o editor aplica em tempo real. Formato documentado em
 * docs/ai-edit.md. Este módulo é puro: recebe as camadas atuais e devolve
 * as próximas, sem tocar em React/Tauri — erros viram mensagens, nunca
 * exceção que derrube o editor.
 *
 * Escopo: camadas de texto (textLayers) e clipes de mídia da timeline
 * (move/trim/remove/add). Legendas (isCaption) nunca são criadas/alteradas/
 * removidas diretamente por aqui — o editor realinha as legendas de um clipe
 * movido/aparado usando `clipChanges`, como faz no arrastar manual.
 * `add_media` com `path` depende de importação assíncrona no backend: o
 * editor pré-importa os caminhos (extractAiEditImportPaths) e passa os
 * assets resultantes no contexto, então aqui tudo continua síncrono/puro.
 */

export type AiEditClipContext = {
  clips: TimelineClip[];
  assets: MediaAsset[];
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
      default:
        errors.push(`${label}: operação desconhecida "${rawOp.op}".`);
    }
  });

  return { next, applied, errors, lastTouchedId, nextClips, lastTouchedClipId, clipChanges, removedClipIds };
}
