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
import {
  KEYFRAME_EASINGS,
  KEYFRAME_PROPERTIES,
  MAX_KEYFRAMES_PER_TRACK,
  normalizeKeyframes,
} from "../motion-graphics/keyframes";
import type {
  KeyframeEasing,
  KeyframeProperty,
  LayerKeyframe,
  LayerKeyframes,
} from "../motion-graphics/keyframes";
import type {
  MotionElement,
  MotionElementEntrance,
  MotionElementKind,
  MotionElementProgressPosition,
  MotionElementShape,
} from "../motion-graphics/elements";
import {
  MAX_EFFECTS_PER_LAYER,
  normalizeEffects,
  validateEffects,
} from "../motion-graphics/effects";
import type { LayerEffect } from "../motion-graphics/effects";
import { applyColorGradePatch } from "../motion-graphics/color-grade";
import type { ColorGrade } from "../motion-graphics/color-grade";
import { normalizeVectorShape } from "../motion-graphics/shapes";
import { normalizeBackground } from "../motion-graphics/backgrounds";
import {
  normalizeExpressions,
  validateExpressions,
} from "../motion-graphics/expressions";
import type { ImageOverlay } from "../image-overlays/model";
import { normalizeParentLinks, nullParentsById, validateParentAssignment } from "../motion-graphics/parenting";
import {
  normalizePrecompInstance,
  normalizeStoredPrecomps,
  precompDurationMs,
  validatePrecompDefinition,
} from "../motion-graphics/precomp";
import type {
  PrecompDefinition,
  PrecompInstance,
  PrecompLayer,
} from "../motion-graphics/precomp";
import {
  createEditorPanelElements, EDITOR_PANEL_STYLES, withoutEditorPanelElements,
} from "../motion-graphics/editor-panel";
import {
  applyOp as cenalabApplyOp, criarProjeto as cenalabCriarProjeto,
  projetoDemoCenaLab, OPERACOES as CENALAB_OPERACOES,
} from "../../../../cenalab/core";
import type { EditorPanelStyleId } from "../motion-graphics/editor-panel";
import {
  ANIM_25D_PRESETS, applyAnim25d, deriveOnsetMarkers, syncElementsToOnsets,
} from "../motion-graphics/animation-2-5d";
import { normalizeDepth25dTag } from "../motion-graphics/depth-2-5d";
import { normalizeRigTag } from "../motion-graphics/rig";
import { animationModeById, ANIMATION_MODES } from "../../../../animation/catalog";
import { DEFAULT_DEPTH_25D } from "../motion-graphics/depth-2-5d";
import {
  LESSON_CARD_PREFIX, lessonCards, normalizeLessonBlocks,
  normalizeLessonChapters, validateLessonChapters,
} from "../video-format";
import {
  buildNovelinhaAssembly,
  NOVELINHA_ID_PREFIX,
  parseNovelinhaPlan,
} from "../../../../novelinhas/model";

/**
 * Modo "Editar como IA": operações de texto que a IA escreve em
 * ai-edit.json e o editor aplica em tempo real. Formato documentado em
 * docs/ai-edit.md. Este módulo é puro: recebe as camadas atuais e devolve
 * as próximas, sem tocar em React/Tauri — erros viram mensagens, nunca
 * exceção que derrube o editor.
 *
 * Escopo: camadas de texto (textLayers), clipes de mídia da timeline
 * (move/trim/remove/add), elementos animados (motionElements:
 * add_element/update_element/remove_element/clear_elements), keyframes
 * com easing de textos/elementos (set_keyframes/clear_keyframes, tempos
 * relativos ao início da camada — ver features/motion-graphics/keyframes.ts)
 * efeitos empilháveis de texto/elemento/clipe visual/imagem sobreposta
 * (set_effects/add_effect/clear_effects — ver
 * features/motion-graphics/effects.ts) e null objects + parenting
 * (add_element kind "null", set_parent — ver
 * features/motion-graphics/parenting.ts; pai só pode ser um nulo) e
 * fundo animado (add_element kind "background" + campo background —
 * ver features/motion-graphics/backgrounds.ts; ordem na lista manda
 * no z-order, fundo primeiro = atrás dos outros elementos),
 * pré-composições (define_precomp/add_precomp_instance/
 * remove_precomp_instance — ver features/motion-graphics/precomp.ts;
 * set_keyframes também aceita o id de uma instância) e expressões
 * (set_expressions/clear_expressions — wiggle/loop/pulse-audio/drift,
 * ver features/motion-graphics/expressions.ts; também aceita instância) e
 * color grading de clipe visual/imagem sobreposta
 * (set_color_grade/clear_color_grade — presets, ajustes e LUT .cube, ver
 * features/motion-graphics/color-grade.ts) e montagem de novelinha
 * (assemble_novelinha — trechos curtos de até 20s gerados fora, um
 * falante por trecho, bible de personagens, legendas na safe area; ver
 * features/novelinhas/model.ts).
 * Legendas
 * (isCaption) nunca são criadas/alteradas/
 * removidas diretamente por aqui — o editor realinha as legendas de um clipe
 * movido/aparado usando `clipChanges`, como faz no arrastar manual. A
 * única exceção é assemble_novelinha, que cria as legendas das falas já
 * ligadas ao clipe (sourceClipId) e nos tempos finais: por isso ela NÃO
 * emite clipChanges dos clipes novelinha (o editor deslocaria/apararia
 * as legendas recém-criadas) e só põe em removedClipIds os clipes
 * novelinha removidos que NÃO foram recriados com o mesmo id (senão o
 * editor apagaria as legendas novas pelo sourceClipId).
 * `add_media` com `path` depende de importação assíncrona no backend: o
 * editor pré-importa os caminhos (extractAiEditImportPaths) e passa os
 * assets resultantes no contexto, então aqui tudo continua síncrono/puro.
 * O mesmo vale para os `path` das cenas de assemble_novelinha.
 */

export type AiEditClipContext = {
  clips: TimelineClip[];
  assets: MediaAsset[];
  /** Elementos animados atuais (título/faixa/forma/barra); opcional p/ compat. */
  elements?: MotionElement[];
  /** Imagens sobrepostas atuais; opcional p/ compat. (efeitos por id). */
  overlays?: ImageOverlay[];
  /** Definições de pré-composição atuais; opcional p/ compat. */
  precomps?: PrecompDefinition[];
  /** Instâncias de pré-composição atuais; opcional p/ compat. */
  precompInstances?: PrecompInstance[];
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
  /** Imagens sobrepostas após as ops (efeitos; igual ao contexto se nada aplicou). */
  nextOverlays: ImageOverlay[];
  /** Última imagem sobreposta alterada, para seleção no editor. */
  lastTouchedOverlayId: string | null;
  /** Definições de pré-composição após as ops. */
  nextPrecomps: PrecompDefinition[];
  /** Instâncias de pré-composição após as ops. */
  nextPrecompInstances: PrecompInstance[];
  /** Última definição criada/alterada. */
  lastTouchedPrecompId: string | null;
  /** Última instância criada/alterada, para seleção no editor. */
  lastTouchedPrecompInstanceId: string | null;
  /** Instâncias removidas (limpar seleção no editor). */
  removedPrecompInstanceIds: string[];
};

const PRESETS = ["none", "pop", "slide", "zoom", "typewriter", "impact", "composition", "words", "letters", "words-slide"] as const;
const TEXT_EASINGS = ["easeOutExpo", "easeOutBack", "linear"] as const;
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
  // Ícone Lucide (aparece no preview E no export como PNG; emoji é só preview).
  if (typeof raw.lucideIconName === "string") patch.lucideIconName = raw.lucideIconName.trim() || undefined;
  if (["left","right","top","bottom"].includes(raw.lucideIconAnchor as string)) {
    patch.lucideIconAnchor = raw.lucideIconAnchor as MotionGraphic["lucideIconAnchor"];
  }
  const lucideSize = asNumber(raw.lucideIconSize);
  if (lucideSize !== undefined) patch.lucideIconSize = clamp(Math.round(lucideSize), 12, 512);
  const lucideColor = asString(raw.lucideIconColor);
  if (lucideColor) patch.lucideIconColor = lucideColor;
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
  // 0 é válido: preset "none" (estático) não tem animação de entrada.
  if (entrance !== undefined) patch.entranceDurationMs = clamp(Math.round(entrance), 0, 10000);
  if (patch.preset === "none" && patch.entranceDurationMs === undefined) {
    patch.entranceDurationMs = 0;
  }
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  const stagger = asNumber(raw.staggerMs);
  if (stagger !== undefined) patch.staggerMs = clamp(Math.round(stagger), 0, 2000);
  const unitDuration = asNumber(raw.unitDurationMs);
  if (unitDuration !== undefined) patch.unitDurationMs = clamp(Math.round(unitDuration), 50, 5000);
  if (TEXT_EASINGS.includes(raw.textEasing as (typeof TEXT_EASINGS)[number])) {
    patch.textEasing = raw.textEasing as MotionGraphic["textEasing"];
  }
  const rise = asNumber(raw.risePx);
  if (rise !== undefined) patch.risePx = clamp(Math.round(rise), 0, 600);
  if (typeof raw.exitFade === "boolean") patch.exitFade = raw.exitFade;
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
    lucideIconName: patch.lucideIconName,
    lucideIconAnchor: patch.lucideIconAnchor,
    lucideIconSize: patch.lucideIconSize,
    lucideIconColor: patch.lucideIconColor,
    fontFamily: patch.fontFamily ?? "Arial",
    fontWeight: patch.fontWeight ?? 900,
    textAlign: patch.textAlign ?? "center",
    startMs,
    endMs: patch.endMs ?? startMs + 3000,
    durationMs: 3000,
    entranceDurationMs: patch.entranceDurationMs ?? (patch.preset === "none" ? 0 : 700),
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
    staggerMs: patch.staggerMs,
    unitDurationMs: patch.unitDurationMs,
    textEasing: patch.textEasing,
    risePx: patch.risePx,
    exitFade: patch.exitFade,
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
 * Caminhos de `add_media` com `path` (e das cenas de
 * `assemble_novelinha`, em `plan.scenes[].path` ou `scenes[].path`) que
 * ainda não estão na biblioteca — o editor importa esses arquivos antes
 * de aplicar as ops. A imagem de referência da bible
 * (referencePath/referenceAssetName) NÃO entra: ela serve para gerar o
 * trecho fora do Nova, não para a timeline.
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
  const collect = (path: string | undefined) => {
    if (path && !findAssetByName(assets, path) && !paths.includes(path)) paths.push(path);
  };
  for (const rawOp of parsed.ops) {
    if (!isRecord(rawOp)) continue;
    if (rawOp.op === "add_media") {
      collect(asString(rawOp.path));
    } else if (rawOp.op === "assemble_novelinha") {
      const plan = isRecord(rawOp.plan) ? rawOp.plan : rawOp;
      if (Array.isArray(plan.scenes)) {
        for (const scene of plan.scenes) {
          if (isRecord(scene)) collect(asString(scene.path));
        }
      }
    }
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

const ELEMENT_KINDS: MotionElementKind[] = ["title", "lower-third", "shape", "progress-bar", "null", "background"];
const ELEMENT_SHAPES: MotionElementShape[] = ["rounded-rect", "circle", "line", "arrow", "underline"];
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
  existing?: MotionElement,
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
    // Transform base do objeto nulo (outros kinds ignoram no normalize).
    "scale", "rotation",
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
  // Shape layer vetorial + trim paths (shapes.ts): objeto parcial mescla
  // com o vector atual (update) e completa com os defaults (add); null
  // desliga e volta para a forma sólida legada. O normalize final (com a
  // shape resultante) roda em normalizeStoredMotionElements.
  if (raw.vector === null) {
    patch.vector = undefined;
  } else if (raw.vector && typeof raw.vector === "object" && !Array.isArray(raw.vector)) {
    const shape = patch.shape ?? existing?.shape ?? "rounded-rect";
    patch.vector = normalizeVectorShape(
      { ...(existing?.vector ?? {}), ...(raw.vector as Record<string, unknown>) },
      shape,
      patch.color ?? existing?.color,
    );
  }
  // Shape layer vetorial + trim paths (shapes.ts): objeto parcial mescla
  // com o vector atual (update) e completa com os defaults (add); null
  // desliga e volta para a forma sólida legada. O normalize final (com a
  // shape resultante) roda em normalizeStoredMotionElements.
  if (raw.vector === null) {
    patch.vector = undefined;
  } else if (raw.vector && typeof raw.vector === "object" && !Array.isArray(raw.vector)) {
    const shape = patch.shape ?? existing?.shape ?? "rounded-rect";
    patch.vector = normalizeVectorShape(
      { ...(existing?.vector ?? {}), ...(raw.vector as Record<string, unknown>) },
      shape,
      patch.color ?? existing?.color,
    );
  }
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  if (typeof raw.glowEnabled === "boolean") patch.glowEnabled = raw.glowEnabled;
  if (typeof raw.glowPulse === "boolean") patch.glowPulse = raw.glowPulse;
  // Fundo animado (backgrounds.ts): objeto parcial mescla com o
  // background atual (update) e completa com os padrões (add);
  // null reseta para a spec padrão. O normalize final roda em
  // normalizeStoredMotionElements (só kind "background" guarda).
  if (raw.background === null) {
    patch.background = undefined;
  } else if (raw.background && typeof raw.background === "object" && !Array.isArray(raw.background)) {
    patch.background = normalizeBackground({
      ...(existing?.background ?? {}),
      ...(raw.background as Record<string, unknown>),
    });
  }
  return patch;
}

/** Clampa um elemento candidato com as mesmas regras da persistência. */
function normalizeElement(candidate: MotionElement): MotionElement {
  const normalized = normalizeStoredMotionElements([candidate])[0] ?? candidate;
  // O normalize isolado não enxerga o nulo pai (outro elemento) e droparia
  // o parentId; preserva aqui e valida contra a coleção no fim das ops.
  return candidate.parentId ? { ...normalized, parentId: candidate.parentId } : normalized;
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


/**
 * Valida a track crua de um set_keyframes. Estrutura inválida (não-array,
 * vazio, tempo negativo/não numérico, valor não numérico, easing
 * desconhecido, mais de MAX_KEYFRAMES_PER_TRACK) vira erro e nada aplica;
 * valores fora da faixa da propriedade são clampados pelo normalize, como
 * na persistência. `easing` ausente assume "easeOut".
 */
function readKeyframeTrack(
  raw: unknown,
  property: KeyframeProperty,
  label: string,
  errors: string[],
): LayerKeyframe[] | null {
  if (!Array.isArray(raw) || !raw.length) {
    errors.push(`${label} (set_keyframes): "keyframes" precisa ser um array com pelo menos 1 keyframe.`);
    return null;
  }
  if (raw.length > MAX_KEYFRAMES_PER_TRACK) {
    errors.push(`${label} (set_keyframes): no máximo ${MAX_KEYFRAMES_PER_TRACK} keyframes por propriedade.`);
    return null;
  }
  const track: LayerKeyframe[] = [];
  for (const [index, rawKeyframe] of raw.entries()) {
    if (!isRecord(rawKeyframe)) {
      errors.push(`${label} (set_keyframes): keyframe ${index + 1} inválido (esperado { timeMs, value, easing }).`);
      return null;
    }
    const timeMs = asNumber(rawKeyframe.timeMs);
    if (timeMs === undefined || timeMs < 0) {
      errors.push(`${label} (set_keyframes): keyframe ${index + 1} com "timeMs" inválido (ms >= 0, relativo ao início da camada).`);
      return null;
    }
    const value = asNumber(rawKeyframe.value);
    if (value === undefined) {
      errors.push(`${label} (set_keyframes): keyframe ${index + 1} sem "value" numérico.`);
      return null;
    }
    const easing = rawKeyframe.easing === undefined ? "easeOut" : rawKeyframe.easing;
    if (!KEYFRAME_EASINGS.includes(easing as KeyframeEasing)) {
      errors.push(`${label} (set_keyframes): easing "${String(rawKeyframe.easing)}" desconhecido (use ${KEYFRAME_EASINGS.join("|")}).`);
      return null;
    }
    track.push({ timeMs: Math.round(timeMs), value, easing: easing as KeyframeEasing });
  }
  // Ordena/dedupe/clampa com as mesmas regras da persistência.
  return normalizeKeyframes({ [property]: track })?.[property] ?? null;
}


/** Patch de instância de pré-composição a partir de campos crus da IA. */
function readPrecompInstancePatch(
  raw: Record<string, unknown>,
  existing?: PrecompInstance,
): Partial<PrecompInstance> {
  const patch: Partial<PrecompInstance> = {};
  const startMs = asNumber(raw.startMs);
  if (startMs !== undefined) patch.startMs = Math.max(0, Math.round(startMs));
  const x = asNumber(raw.x);
  if (x !== undefined) patch.x = clamp(x, -100, 200);
  const y = asNumber(raw.y);
  if (y !== undefined) patch.y = clamp(y, -100, 200);
  const scale = asNumber(raw.scale);
  if (scale !== undefined) patch.scale = clamp(scale, 0, 10);
  const rotation = asNumber(raw.rotation);
  if (rotation !== undefined) patch.rotation = clamp(rotation, -3600, 3600);
  const opacity = asNumber(raw.opacity);
  if (opacity !== undefined) patch.opacity = clamp(opacity, 0, 1);
  if (typeof raw.visible === "boolean") patch.visible = raw.visible;
  if (raw.keyframes !== undefined) {
    patch.keyframes = raw.keyframes === null ? undefined : normalizeKeyframes(raw.keyframes);
  }
  if (raw.expressions !== undefined) {
    patch.expressions = raw.expressions === null
      ? undefined
      : normalizeExpressions(raw.expressions);
  }
  if (raw.textOverrides !== undefined) {
    if (raw.textOverrides === null) patch.textOverrides = undefined;
    else if (isRecord(raw.textOverrides)) {
      const entries = Object.entries(raw.textOverrides)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string");
      patch.textOverrides = entries.length ? Object.fromEntries(entries) : undefined;
    }
  }
  void existing;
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
    nextElements: clipContext?.elements ?? [],
    lastTouchedElementId: null,
    removedElementIds: [] as string[],
    nextOverlays: clipContext?.overlays ?? [],
    lastTouchedOverlayId: null,
    nextPrecomps: clipContext?.precomps ?? [],
    nextPrecompInstances: clipContext?.precompInstances ?? [],
    lastTouchedPrecompId: null,
    lastTouchedPrecompInstanceId: null,
    removedPrecompInstanceIds: [] as string[],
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
  let nextOverlays = [...(clipContext?.overlays ?? [])];
  let lastTouchedOverlayId: string | null = null;
  let nextPrecomps = [...(clipContext?.precomps ?? [])];
  let nextPrecompInstances = [...(clipContext?.precompInstances ?? [])];
  let lastTouchedPrecompId: string | null = null;
  let lastTouchedPrecompInstanceId: string | null = null;
  const removedPrecompInstanceIds: string[] = [];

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
      case "apply_editor_style": {
        // Painel de estilos via Modo IA: mesmo pacote do botão Criar.
        // Reaplicar substitui só elementos marcados do painel.
        const styleId = asString(rawOp.style) ?? asString(rawOp.styleId);
        if (!styleId || !EDITOR_PANEL_STYLES.some(s => s.id === styleId)) {
          errors.push(`${label} (apply_editor_style): "style" inválido (use ${EDITOR_PANEL_STYLES.map(s => s.id).join("|")}).`);
          break;
        }
        const identityRaw = isRecord(rawOp.identity) ? rawOp.identity : rawOp;
        const totalMs = typeof rawOp.totalMs === "number" && rawOp.totalMs > 0
          ? rawOp.totalMs
          : Math.max(4000,
              ...nextClips.map(clip => clipEnd(clip)),
              ...next.map(item => item.endMs),
              ...nextElements.map(item => item.endMs));
        const items = createEditorPanelElements(
          styleId as EditorPanelStyleId, totalMs, identityRaw as never,
        );
        removedElementIds.push(
          ...nextElements.filter(item => item.editorPanelStyleId).map(item => item.id),
        );
        const backgrounds = items.filter(item => item.kind === "background");
        const rest = items.filter(item => item.kind !== "background");
        nextElements = [...backgrounds, ...withoutEditorPanelElements(nextElements), ...rest];
        lastTouchedElementId = rest[0]?.id ?? items[0]?.id ?? null;
        applied += 1;
        break;
      }
      case "apply_youtube_lesson": {
        // Aula longa YouTube (16:9): capítulos + blocos cena/explicação/
        // exemplo/shadowing/prática/CTA viram cards horizontais marcados
        // (yt-lesson-*); reaplicar substitui só os marcados, sem tocar
        // legendas nem textos manuais. Capítulos fora das regras do
        // YouTube geram aviso, mas os cards entram mesmo assim.
        const chapters = normalizeLessonChapters(rawOp.chapters);
        const blocks = normalizeLessonBlocks(rawOp.blocks);
        if (!chapters.length && !blocks.length) {
          errors.push(`${label} (apply_youtube_lesson): informe "chapters" e/ou "blocks" válidos.`);
          break;
        }
        for (const problem of validateLessonChapters(chapters)) {
          errors.push(`${label} (apply_youtube_lesson) aviso de capítulo: ${problem}`);
        }
        next = next.filter(item => item.isCaption || !item.id.startsWith(LESSON_CARD_PREFIX));
        for (const card of lessonCards(chapters, blocks)) {
          upsert(newTextLayer(card.id, { ...card }));
        }
        applied += 1;
        break;
      }
      case "apply_animation_mode": {
        // Área de Animação: um modo ANIM/técnica configura preset 2.5D,
        // sincronia de onsets e rig/depth quando a spec do modo pede.
        const mode = animationModeById(asString(rawOp.mode) ?? asString(rawOp.preset));
        if (!mode) {
          errors.push(`${label} (apply_animation_mode): "mode" inválido (use ${ANIMATION_MODES.map(m => m.id).join("|")}).`);
          break;
        }
        const preset = ANIM_25D_PRESETS.find(p => p.id === mode.engine.preset)!;
        nextElements = applyAnim25d(nextElements, { preset: mode.engine.preset, camera: isRecord(rawOp.camera) ? rawOp.camera : preset.camera, aiMode: true });
        nextElements = syncElementsToOnsets(nextElements, deriveOnsetMarkers(next, nextElements)).elements;
        if (mode.engine.rigAction && rawOp.rig !== false) {
          const tag = normalizeRigTag(isRecord(rawOp.rig) ? rawOp.rig : { character: "rafa", blink: true, cues: [{ startMs: 0, endMs: 6000, action: mode.engine.rigAction, eyes: "centro", brows: "neutra" }] });
          const startMs = typeof rawOp.startMs === "number" ? Math.max(0, rawOp.startMs) : 0;
          const id = `rig-animacao-${mode.id}-${startMs}`;
          if (tag) {
            nextOverlays = [...nextOverlays.filter(o => o.id !== id), { id, assetId: "", startMs, endMs: startMs + 6000, x: 50, y: 58, width: 520, height: 980, soundVolume: 80, rig: tag }];
            lastTouchedOverlayId = id;
          }
        }
        if (mode.engine.depth && rawOp.depth !== false) {
          const target = nextOverlays.find(o => o.assetId);
          if (target) nextOverlays = nextOverlays.map(o => o.id === target.id ? { ...o, depth25d: normalizeDepth25dTag(isRecord(rawOp.depth) ? rawOp.depth : DEFAULT_DEPTH_25D) } : o);
        }
        try { (globalThis as any).localStorage?.setItem(`nova:animation-mode:${asString(rawOp.projectId) ?? "default"}`, mode.id); } catch { /* cache */ }
        lastTouchedElementId = nextElements.find(e => e.anim25d)?.id ?? lastTouchedElementId;
        applied += 1;
        break;
      }
      case "apply_anim_2_5d": {
        // Painel Animação 2.5D via Modo IA: preset ANIM + câmera.
        const preset = asString(rawOp.preset) ?? asString(rawOp.style);
        if (!preset || !ANIM_25D_PRESETS.some(p => p.id === preset)) {
          errors.push(`${label} (apply_anim_2_5d): "preset" inválido (use ${ANIM_25D_PRESETS.map(p => p.id).join("|")}).`);
          break;
        }
        const depths = isRecord(rawOp.depths) ? rawOp.depths as Record<string, number> : undefined;
        nextElements = applyAnim25d(nextElements, {
          preset, camera: isRecord(rawOp.camera) ? rawOp.camera : undefined, aiMode: true,
        }, undefined, depths);
        lastTouchedElementId = nextElements.find(e => e.anim25d)?.id ?? null;
        applied += 1;
        break;
      }
      case "apply_depth_2_5d": {
        // Imagem única (depth) fase 1 manual: displacement por mapa de
        // profundidade no overlay de imagem (mesmo shader preview/export).
        const overlayId = asString(rawOp.overlayId) ?? asString(rawOp.id);
        const assetId = asString(rawOp.assetId);
        const targets = nextOverlays.filter(o =>
          overlayId ? o.id === overlayId : assetId ? o.assetId === assetId : true);
        if (!targets.length) {
          errors.push(`${label} (apply_depth_2_5d): nenhum overlay de imagem alvo (overlayId/assetId).`);
          break;
        }
        const remove = rawOp.depth === null || rawOp.remove === true;
        const tag = remove ? undefined
          : normalizeDepth25dTag(isRecord(rawOp.depth) ? rawOp.depth : rawOp);
        if (!remove && !tag) {
          errors.push(`${label} (apply_depth_2_5d): "depth" inválido.`);
          break;
        }
        const startMs = typeof rawOp.startMs === "number" ? Math.max(0, rawOp.startMs) : undefined;
        const targetIds = new Set(targets.map(o => o.id));
        nextOverlays = nextOverlays.map(o => {
          if (!targetIds.has(o.id)) return o;
          const duration = Math.max(300, o.endMs - o.startMs);
          return { ...o, depth25d: tag,
            ...(startMs !== undefined ? { startMs, endMs: startMs + duration } : {}) };
        });
        lastTouchedOverlayId = targets[0].id;
        applied += 1;
        break;
      }
      case "apply_rig": {
        // Rig de personagem por programação: troca de assets em tempo
        // de render (olhos/boca/braços/pernas), preview = export.
        // Sem overlayId/assetId: cria overlay novo do personagem
        // (assetId "" — arte gerada por código, sem arquivo).
        const overlayId = asString(rawOp.overlayId) ?? asString(rawOp.id);
        const assetId = asString(rawOp.assetId);
        const remove = rawOp.rig === null || rawOp.remove === true;
        const tag = remove ? undefined
          : normalizeRigTag(isRecord(rawOp.rig) ? rawOp.rig : rawOp);
        if (!remove && !tag) {
          errors.push(`${label} (apply_rig): "rig" inválido.`);
          break;
        }
        const num = (v: unknown, fb: number) =>
          typeof v === "number" && Number.isFinite(v) ? v : fb;
        const startMs = Math.max(0, num(rawOp.startMs, 0));
        const cueEnd = tag ? Math.max(...tag.cues.map(c => c.endMs)) : 4000;
        const endMs = Math.max(startMs + 300, num(rawOp.endMs, startMs + cueEnd));
        let targets = nextOverlays.filter(o =>
          overlayId ? o.id === overlayId : assetId ? o.assetId === assetId : false);
        if (!targets.length && !remove && tag) {
          const created = {
            id: overlayId ?? `rig-${tag.character}-${startMs}`,
            assetId: assetId ?? "", startMs, endMs,
            x: num(rawOp.x, 50), y: num(rawOp.y, 58),
            width: num(rawOp.width, 520), height: num(rawOp.height, 980),
            soundVolume: 80, rig: tag,
          };
          nextOverlays = [...nextOverlays, created];
          targets = [created];
        }
        if (!targets.length) {
          errors.push(`${label} (apply_rig): nenhum overlay alvo pra remover (overlayId/assetId).`);
          break;
        }
        const targetIds = new Set(targets.map(o => o.id));
        nextOverlays = nextOverlays.map(o => targetIds.has(o.id)
          ? { ...o, rig: tag,
              ...(typeof rawOp.startMs === "number" ? { startMs } : {}),
              ...(typeof rawOp.endMs === "number" ? { endMs } : {}),
              ...(typeof rawOp.x === "number" ? { x: rawOp.x } : {}),
              ...(typeof rawOp.y === "number" ? { y: rawOp.y } : {}),
              ...(typeof rawOp.width === "number" ? { width: rawOp.width } : {}),
              ...(typeof rawOp.height === "number" ? { height: rawOp.height } : {}) }
          : o);
        lastTouchedOverlayId = targets[0].id;
        applied += 1;
        break;
      }
      case "sync_onsets": {
        // Narração manda: elemento adiantado entra no onset da fala.
        const markers = deriveOnsetMarkers(next, nextElements);
        const synced = syncElementsToOnsets(nextElements, markers);
        nextElements = synced.elements;
        applied += 1;
        break;
      }
      case "redo_scene_2_5d": {
        const preset = asString(rawOp.preset) ?? "anim-07";
        if (!ANIM_25D_PRESETS.some(p => p.id === preset)) {
          errors.push(`${label} (redo_scene_2_5d): "preset" inválido (use ${ANIM_25D_PRESETS.map(p => p.id).join("|")}).`);
          break;
        }
        const startMs = typeof rawOp.startMs === "number" ? Math.max(0, rawOp.startMs) : 0;
        const endMs = typeof rawOp.endMs === "number" && rawOp.endMs > startMs ? rawOp.endMs : startMs + 10000;
        nextElements = applyAnim25d(nextElements, {
          preset, camera: isRecord(rawOp.camera) ? rawOp.camera : undefined, aiMode: true,
        }, { startMs, endMs });
        applied += 1;
        break;
      }
      case "cenalab_op": {
        // CenaLab integrado: operação nomeada do Modo IA sobre o projeto
        // CenaLab deste projeto do Nova (mesmo estado do painel, sem F5).
        // op: "criar_projeto" | "demo" | qualquer operação do núcleo CenaLab.
        const cenalabOp = asString(rawOp.cenalabOp) ?? asString(rawOp.operation);
        if (!cenalabOp) {
          errors.push(`${label} (cenalab_op): falta "cenalabOp" (criar_projeto|demo|${CENALAB_OPERACOES.join("|")}).`);
          break;
        }
        try {
          const storageKey = "ttk-creator:cenalab:" + (asString(rawOp.projectId) ?? "default");
          const store = (globalThis as any).localStorage as Storage | undefined;
          let projeto: any = null;
          try { const raw = store?.getItem(storageKey); projeto = raw ? JSON.parse(raw) : null; } catch { projeto = null; }
          if (cenalabOp === "criar_projeto") {
            projeto = cenalabCriarProjeto(isRecord(rawOp.params) ? rawOp.params : { nome: "Animação CenaLab" });
          } else if (cenalabOp === "demo") {
            projeto = projetoDemoCenaLab();
          } else {
            if (!projeto) projeto = cenalabCriarProjeto({ nome: "Animação CenaLab" });
            projeto = cenalabApplyOp(projeto, {
              op: cenalabOp,
              params: isRecord(rawOp.params) ? rawOp.params : {},
              ator: "jokeborg",
            }).projeto;
          }
          try { store?.setItem(storageKey, JSON.stringify(projeto)); } catch { /* cache */ }
          // Planos viram cartões na timeline: câmera/tempo visíveis no editor.
          for (const plano of projeto.planos ?? []) {
            const id = `cenalab-${plano.id}`;
            const base = createMotionElement("lower-third", Math.round(plano.inicio * 1000), Math.round(plano.fim * 1000));
            upsertElement(normalizeElement({
              ...base, id, kind: "lower-third",
              text: `CenaLab · Plano ${plano.ordem} · ${plano.lenteMm}mm · ${plano.movimento?.tipo || "parada"}`,
            } as never));
            lastTouchedElementId = id;
          }
          applied += 1;
        } catch (error) {
          errors.push(`${label} (cenalab_op): ${error instanceof Error ? error.message : String(error)}`);
        }
        break;
      }
      case "add_element": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existing = nextElements.find(item => item.id === id);
        if (existing) {
          // add com id existente = update (idempotente para reenvios da IA).
          const patch = readElementPatch(rawOp, existing.startMs, existing);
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
        const patch = readElementPatch(rawPatch, existing.startMs, existing);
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
      case "set_keyframes":
      case "clear_keyframes": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (${rawOp.op}): falta o "id" do texto ou elemento.`);
          break;
        }
        let property: KeyframeProperty | undefined;
        if (rawOp.property !== undefined) {
          if (!KEYFRAME_PROPERTIES.includes(rawOp.property as KeyframeProperty)) {
            errors.push(`${label} (${rawOp.op}): "property" inválida (use ${KEYFRAME_PROPERTIES.join("|")}).`);
            break;
          }
          property = rawOp.property as KeyframeProperty;
        }
        if (rawOp.op === "set_keyframes" && !property) {
          errors.push(`${label} (set_keyframes): falta a "property" (${KEYFRAME_PROPERTIES.join("|")}).`);
          break;
        }
        const text = next.find(item => item.id === id && !item.isCaption);
        const element = nextElements.find(item => item.id === id);
        const instance = nextPrecompInstances.find(item => item.id === id);
        if ([text, element, instance].filter(Boolean).length > 1) {
          errors.push(`${label} (${rawOp.op}): id "${id}" existe em mais de uma coleção (texto/elemento/instância de pré-composição); renomeie um deles.`);
          break;
        }
        if (!text && !element && !instance) {
          errors.push(`${label} (${rawOp.op}): nenhum texto, elemento ou instância de pré-composição com id "${id}".`);
          break;
        }
        if (element?.kind === "progress-bar") {
          errors.push(`${label} (${rawOp.op}): a barra de progresso não aceita keyframes.`);
          break;
        }
        const current: LayerKeyframes = { ...((text ?? element ?? instance)!.keyframes ?? {}) };
        if (rawOp.op === "set_keyframes") {
          const track = readKeyframeTrack(rawOp.keyframes, property!, label, errors);
          if (!track) break;
          current[property!] = track;
        } else if (property) {
          delete current[property];
        }
        const keyframes = rawOp.op === "clear_keyframes" && !property
          ? undefined
          : normalizeKeyframes(current);
        if (text) upsert({ ...text, keyframes });
        else if (element) upsertElement(normalizeElement({ ...element, keyframes }));
        else if (instance) {
          nextPrecompInstances = nextPrecompInstances.map(item =>
            item.id === instance.id ? { ...item, keyframes } : item);
          lastTouchedPrecompInstanceId = instance.id;
        }
        applied += 1;
        break;
      }
      case "set_expressions":
      case "clear_expressions": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (${rawOp.op}): falta o "id" do texto, elemento ou instância de pré-composição.`);
          break;
        }
        const text = next.find(item => item.id === id && !item.isCaption);
        const caption = next.find(item => item.id === id && item.isCaption);
        const element = nextElements.find(item => item.id === id);
        const instance = nextPrecompInstances.find(item => item.id === id);
        if ([text, element, instance].filter(Boolean).length > 1) {
          errors.push(`${label} (${rawOp.op}): id "${id}" existe em mais de uma coleção (texto/elemento/instância de pré-composição); renomeie um deles.`);
          break;
        }
        if (!text && !element && !instance) {
          errors.push(caption
            ? `${label} (${rawOp.op}): legendas não aceitam expressões.`
            : `${label} (${rawOp.op}): nenhum texto, elemento ou instância de pré-composição com id "${id}" (veja ai-edit-state.json).`);
          break;
        }
        if (element?.kind === "progress-bar") {
          errors.push(`${label} (${rawOp.op}): a barra de progresso não aceita expressões.`);
          break;
        }
        let expressions = undefined as ReturnType<typeof normalizeExpressions>;
        if (rawOp.op === "set_expressions") {
          const validated = validateExpressions(rawOp.expressions);
          if ("error" in validated) {
            errors.push(`${label} (set_expressions): ${validated.error}`);
            break;
          }
          // pulse-audio precisa apontar p/ um clipe/asset existente,
          // senão o pulso seria silenciosamente 0.
          const badPulse = validated.expressions.find(expression =>
            expression.type === "pulse-audio" && (
              (expression.audioClipId
                && !nextClips.some(clip => clip.id === expression.audioClipId))
              || (expression.assetName && !assets.some(asset =>
                asset.name.toLowerCase() === expression.assetName!.toLowerCase()
                || asset.originalName.toLowerCase()
                  === expression.assetName!.toLowerCase()))
            ));
          if (badPulse && badPulse.type === "pulse-audio") {
            errors.push(badPulse.audioClipId
              ? `${label} (set_expressions): pulse-audio com "audioClipId" "${badPulse.audioClipId}" não é um clipe da timeline (veja clips no ai-edit-state.json).`
              : `${label} (set_expressions): pulse-audio com "assetName" "${badPulse.assetName}" não está na biblioteca (veja assets no ai-edit-state.json).`);
            break;
          }
          expressions = validated.expressions.length
            ? validated.expressions
            : undefined;
        }
        if (text) upsert({ ...text, expressions });
        else if (element) upsertElement(normalizeElement({ ...element, expressions }));
        else if (instance) {
          nextPrecompInstances = nextPrecompInstances.map(item =>
            item.id === instance.id ? { ...item, expressions } : item);
          lastTouchedPrecompInstanceId = instance.id;
        }
        applied += 1;
        break;
      }
      case "set_effects":
      case "add_effect":
      case "clear_effects": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (${rawOp.op}): falta o "id" do texto, elemento, clipe ou imagem sobreposta.`);
          break;
        }
        const text = next.find(item => item.id === id && !item.isCaption);
        const caption = next.find(item => item.id === id && item.isCaption);
        const element = nextElements.find(item => item.id === id);
        const clip = nextClips.find(item => item.id === id);
        const overlay = nextOverlays.find(item => item.id === id);
        const found = [text, element, clip, overlay].filter(Boolean).length;
        if (found > 1) {
          errors.push(`${label} (${rawOp.op}): id "${id}" existe em mais de uma coleção (texto/elemento/clipe/imagem); renomeie um deles.`);
          break;
        }
        if (!found) {
          errors.push(caption
            ? `${label} (${rawOp.op}): legendas não aceitam efeitos.`
            : `${label} (${rawOp.op}): nenhum texto, elemento, clipe ou imagem sobreposta com id "${id}" (veja ai-edit-state.json).`);
          break;
        }
        if (element?.kind === "progress-bar") {
          errors.push(`${label} (${rawOp.op}): a barra de progresso não aceita efeitos.`);
          break;
        }
        if (element?.kind === "null") {
          errors.push(`${label} (${rawOp.op}): objeto nulo é invisível e não aceita efeitos.`);
          break;
        }
        if (clip && assetOf(clip)?.kind === "audio") {
          errors.push(`${label} (${rawOp.op}): clipe de áudio não aceita efeitos visuais.`);
          break;
        }
        let incoming: LayerEffect[] = [];
        if (rawOp.op === "set_effects") {
          const validated = validateEffects(rawOp.effects);
          if ("error" in validated) {
            errors.push(`${label} (set_effects): ${validated.error}`);
            break;
          }
          incoming = validated.effects;
        } else if (rawOp.op === "add_effect") {
          if (!isRecord(rawOp.effect)) {
            errors.push(`${label} (add_effect): falta o "effect" (ex.: { "type": "glow", "color": "#65d6c0", "radius": 36 }).`);
            break;
          }
          const validated = validateEffects([rawOp.effect]);
          if ("error" in validated) {
            errors.push(`${label} (add_effect): ${validated.error}`);
            break;
          }
          incoming = validated.effects;
        }
        const strokeAllowed = !!text || element?.kind === "title";
        if (!strokeAllowed && incoming.some(effect => effect.type === "stroke")) {
          errors.push(`${label} (${rawOp.op}): contorno (stroke) só vale para camada de texto ou elemento título.`);
          break;
        }
        const currentEffects = normalizeEffects((text ?? element ?? clip ?? overlay)!.effects) ?? [];
        if (rawOp.op === "add_effect" && currentEffects.length >= MAX_EFFECTS_PER_LAYER) {
          errors.push(`${label} (add_effect): a camada já tem ${MAX_EFFECTS_PER_LAYER} efeitos (máximo).`);
          break;
        }
        const nextEffects = rawOp.op === "clear_effects"
          ? undefined
          : rawOp.op === "add_effect"
            ? [...currentEffects, ...incoming]
            : incoming.length ? incoming : undefined;
        if (text) upsert({ ...text, effects: nextEffects });
        else if (element) upsertElement(normalizeElement({ ...element, effects: nextEffects }));
        else if (clip) {
          nextClips = nextClips.map(item => item.id === clip.id ? { ...item, effects: nextEffects } : item);
          lastTouchedClipId = clip.id;
        } else if (overlay) {
          nextOverlays = nextOverlays.map(item => item.id === overlay.id ? { ...item, effects: nextEffects } : item);
          lastTouchedOverlayId = overlay.id;
        }
        applied += 1;
        break;
      }
      case "set_color_grade":
      case "clear_color_grade": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (${rawOp.op}): falta o "id" do clipe ou imagem sobreposta.`);
          break;
        }
        const text = next.find(item => item.id === id && !item.isCaption);
        const caption = next.find(item => item.id === id && item.isCaption);
        const element = nextElements.find(item => item.id === id);
        const clip = nextClips.find(item => item.id === id);
        const overlay = nextOverlays.find(item => item.id === id);
        const found = [text, element, clip, overlay].filter(Boolean).length;
        if (found > 1) {
          errors.push(`${label} (${rawOp.op}): id "${id}" existe em mais de uma coleção (texto/elemento/clipe/imagem); renomeie um deles.`);
          break;
        }
        if (!clip && !overlay) {
          errors.push(caption
            ? `${label} (${rawOp.op}): legendas não aceitam color grading.`
            : text || element
              ? `${label} (${rawOp.op}): color grading vale para clipe de vídeo/imagem ou imagem sobreposta, não para texto/elemento.`
              : `${label} (${rawOp.op}): nenhum clipe ou imagem sobreposta com id "${id}" (veja ai-edit-state.json).`);
          break;
        }
        if (clip && assetOf(clip)?.kind === "audio") {
          errors.push(`${label} (${rawOp.op}): clipe de áudio não aceita color grading.`);
          break;
        }
        let colorGrade: ColorGrade | undefined;
        if (rawOp.op === "set_color_grade") {
          // Aceita { grade: {...} }, { preset: "quente" } ou os campos
          // direto na op; grade e preset podem vir juntos (preset é a
          // base, grade ajusta por cima).
          const patch: Record<string, unknown> = {};
          if (rawOp.preset !== undefined) patch.preset = rawOp.preset;
          if (rawOp.grade !== undefined) {
            if (!isRecord(rawOp.grade)) {
              errors.push(`${label} (set_color_grade): "grade" precisa ser um objeto (ex.: { "contrast": 12 } ou { "preset": "quente" }).`);
              break;
            }
            Object.assign(patch, rawOp.grade);
            if (rawOp.preset !== undefined && rawOp.grade.preset === undefined) {
              patch.preset = rawOp.preset;
            }
          }
          for (const field of ["enabled", "brightness", "contrast", "saturation",
            "temperature", "hue", "gamma", "vignette", "lutPath", "lutName",
            "lutIntensity"]) {
            if (rawOp[field] !== undefined) patch[field] = rawOp[field];
          }
          if (!Object.keys(patch).length) {
            errors.push(`${label} (set_color_grade): informe "grade" ({ "contrast": 12, ... }) ou "preset" ("vivido"|"cinema"|"quente"|"frio"|"preto-e-branco"|"vintage").`);
            break;
          }
          const validated = applyColorGradePatch(
            (clip ?? overlay)!.colorGrade, patch,
          );
          if ("error" in validated) {
            errors.push(`${label} (set_color_grade): ${validated.error}`);
            break;
          }
          colorGrade = validated.grade;
        }
        if (clip) {
          nextClips = nextClips.map(item =>
            item.id === clip.id ? { ...item, colorGrade } : item);
          lastTouchedClipId = clip.id;
        } else if (overlay) {
          nextOverlays = nextOverlays.map(item =>
            item.id === overlay.id ? { ...item, colorGrade } : item);
          lastTouchedOverlayId = overlay.id;
        }
        applied += 1;
        break;
      }
      case "set_parent": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (set_parent): falta o "id" do texto, elemento ou imagem sobreposta.`);
          break;
        }
        if (rawOp.parentId !== null && typeof rawOp.parentId !== "string") {
          errors.push(`${label} (set_parent): "parentId" precisa ser o id de um objeto nulo ou null (desvincular).`);
          break;
        }
        const parentId = rawOp.parentId as string | null;
        const text = next.find(item => item.id === id && !item.isCaption);
        const caption = next.find(item => item.id === id && item.isCaption);
        const element = nextElements.find(item => item.id === id);
        const overlay = nextOverlays.find(item => item.id === id);
        const found = [text, element, overlay].filter(Boolean).length;
        if (found > 1) {
          errors.push(`${label} (set_parent): id "${id}" existe em mais de uma coleção (texto/elemento/imagem); renomeie um deles.`);
          break;
        }
        if (!found) {
          errors.push(caption
            ? `${label} (set_parent): legendas não aceitam pai.`
            : `${label} (set_parent): nenhum texto, elemento ou imagem sobreposta com id "${id}" (veja ai-edit-state.json).`);
          break;
        }
        if (element?.kind === "progress-bar") {
          errors.push(`${label} (set_parent): a barra de progresso não aceita pai.`);
          break;
        }
        const validation = validateParentAssignment(
          id, parentId, nullParentsById(nextElements),
        );
        if (!validation.ok) {
          errors.push(`${label} (set_parent): ${validation.error}`);
          break;
        }
        const nextParentId = parentId ?? undefined;
        if (text) upsert({ ...text, parentId: nextParentId });
        else if (element) upsertElement(normalizeElement({ ...element, parentId: nextParentId }));
        else if (overlay) {
          nextOverlays = nextOverlays.map(item =>
            item.id === overlay.id ? { ...item, parentId: nextParentId } : item);
          lastTouchedOverlayId = overlay.id;
        }
        applied += 1;
        break;
      }

      case "define_precomp": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existingDef = nextPrecomps.find(item => item.id === id);
        const name = asString(rawOp.name) ?? existingDef?.name ?? id;
        if (!Array.isArray(rawOp.layers) || !rawOp.layers.length) {
          errors.push(`${label} (define_precomp): "layers" precisa ser um array com pelo menos 1 camada (id existente ou definição inline).`);
          break;
        }
        // Referências a camadas existentes são copiadas e rebased pelo
        // menor startMs entre elas; camadas inline já nascem com tempos
        // relativos ao início da pré-composição.
        const findReferenced = (refId: string) => {
          const text = next.find(item => item.id === refId && !item.isCaption);
          const element = nextElements.find(item => item.id === refId);
          const overlay = nextOverlays.find(item => item.id === refId);
          return { text, element, overlay, count: [text, element, overlay].filter(Boolean).length };
        };
        const isReference = (raw: unknown): raw is string | Record<string, unknown> => {
          if (typeof raw === "string") return true;
          if (!isRecord(raw) || raw.type !== undefined) return false;
          if (typeof raw.precompId === "string" || typeof raw.kind === "string"
            || typeof raw.assetId === "string" || typeof raw.text === "string") return false;
          return typeof raw.id === "string";
        };
        let offsetMs = Number.POSITIVE_INFINITY;
        for (const rawLayer of rawOp.layers) {
          if (!isReference(rawLayer)) continue;
          const refId = typeof rawLayer === "string" ? rawLayer : String(rawLayer.id);
          const found = findReferenced(refId);
          const layer = found.text ?? found.element ?? found.overlay;
          if (layer) offsetMs = Math.min(offsetMs, layer.startMs);
        }
        if (!Number.isFinite(offsetMs)) offsetMs = 0;
        const layers: PrecompLayer[] = [];
        let layerError: string | null = null;
        const inlineId = (raw: Record<string, unknown>, index: number) =>
          asString(raw.id) ?? `camada-${index + 1}`;
        const readInlineExtras = (raw: Record<string, unknown>) => ({
          keyframes: raw.keyframes === undefined ? undefined : normalizeKeyframes(raw.keyframes),
          effects: raw.effects === undefined ? undefined : normalizeEffects(raw.effects),
          expressions: raw.expressions === undefined
            ? undefined
            : normalizeExpressions(raw.expressions),
          parentId: asString(raw.parentId),
        });
        for (const [index, rawLayer] of rawOp.layers.entries()) {
          if (layerError) break;
          if (isReference(rawLayer)) {
            const refId = typeof rawLayer === "string" ? rawLayer : String(rawLayer.id);
            const found = findReferenced(refId);
            if (found.count > 1) {
              layerError = `id "${refId}" existe em mais de uma coleção (texto/elemento/imagem); renomeie um deles.`;
              break;
            }
            if (!found.count) {
              layerError = `nenhuma camada com id "${refId}" para copiar (veja ai-edit-state.json).`;
              break;
            }
            if (found.element?.kind === "progress-bar") {
              layerError = "a barra de progresso não entra em pré-composição.";
              break;
            }
            const shift = <T extends { startMs: number; endMs: number }>(item: T): T => ({
              ...JSON.parse(JSON.stringify(item)) as T,
              startMs: Math.round(item.startMs - offsetMs),
              endMs: Math.round(item.endMs - offsetMs),
            });
            if (found.text) {
              const layer = shift(found.text);
              layers.push({ type: "text", layer: { ...layer, durationMs: layer.endMs - layer.startMs } });
            } else if (found.element) layers.push({ type: "element", layer: shift(found.element) });
            else if (found.overlay) layers.push({ type: "image", layer: shift(found.overlay) });
            continue;
          }
          if (!isRecord(rawLayer)) {
            layerError = `camada ${index + 1} inválida (esperado id existente ou objeto inline).`;
            break;
          }
          const type = typeof rawLayer.type === "string" ? rawLayer.type
            : typeof rawLayer.precompId === "string" ? "precomp"
            : typeof rawLayer.kind === "string" ? "element"
            : typeof rawLayer.assetId === "string" ? "image"
            : "text";
          const layerId = inlineId(rawLayer, index);
          if (type === "text") {
            const extras = readInlineExtras(rawLayer);
            layers.push({
              type: "text",
              layer: { ...newTextLayer(layerId, rawLayer), ...extras },
            });
          } else if (type === "element") {
            if (!ELEMENT_KINDS.includes(rawLayer.kind as MotionElementKind)) {
              layerError = `camada ${index + 1}: "kind" inválido ou ausente (use ${ELEMENT_KINDS.join("|")}).`;
              break;
            }
            if (rawLayer.kind === "progress-bar") {
              layerError = "a barra de progresso não entra em pré-composição.";
              break;
            }
            const kind = rawLayer.kind as MotionElementKind;
            const patch = readElementPatch(rawLayer, 0);
            const base = createMotionElement(kind, patch.startMs ?? 0, patch.endMs ?? 10000);
            const extras = readInlineExtras(rawLayer);
            layers.push({
              type: "element",
              layer: normalizeElement({
                ...base, ...patch, id: layerId, kind,
                keyframes: extras.keyframes, effects: extras.effects,
                expressions: extras.expressions, parentId: extras.parentId,
              }),
            });
          } else if (type === "image") {
            const assetId = asString(rawLayer.assetId);
            if (!assetId) {
              layerError = `camada ${index + 1}: imagem inline precisa de "assetId" (veja assets no ai-edit-state.json).`;
              break;
            }
            if (assets.length && !assets.some(asset => asset.id === assetId)) {
              layerError = `camada ${index + 1}: nenhum asset com id "${assetId}" na biblioteca.`;
              break;
            }
            const startMs = Math.max(0, Math.round(asNumber(rawLayer.startMs) ?? 0));
            const endMs = Math.max(startMs + 100, Math.round(
              asNumber(rawLayer.endMs) ?? startMs + (asNumber(rawLayer.durationMs) ?? 3000)));
            const extras = readInlineExtras(rawLayer);
            layers.push({
              type: "image",
              layer: {
                id: layerId, assetId, startMs, endMs,
                x: clamp(asNumber(rawLayer.x) ?? 50, -100, 200),
                y: clamp(asNumber(rawLayer.y) ?? 50, -100, 200),
                width: clamp(asNumber(rawLayer.width) ?? 420, 8, 2160),
                height: clamp(asNumber(rawLayer.height) ?? 420, 8, 3840),
                soundId: asString(rawLayer.soundId) ?? "",
                soundVolume: clamp(asNumber(rawLayer.soundVolume) ?? 80, 0, 100),
                visible: rawLayer.visible !== false,
                entranceAnimation: "fade",
                entranceDurationMs: 600,
                effects: extras.effects,
                parentId: extras.parentId,
              },
            });
          } else if (type === "precomp") {
            const instance = normalizePrecompInstance({ ...rawLayer, id: layerId });
            if (!instance) {
              layerError = `camada ${index + 1}: instância aninhada precisa de "precompId".`;
              break;
            }
            layers.push({ type: "precomp", instance });
          } else {
            layerError = `camada ${index + 1}: "type" desconhecido "${type}" (use text|element|image|precomp).`;
          }
        }
        if (layerError) {
          errors.push(`${label} (define_precomp): ${layerError}`);
          break;
        }
        const candidate: PrecompDefinition = { id, name, durationMs: 0, layers };
        const others = nextPrecomps.filter(item => item.id !== id);
        const validation = validatePrecompDefinition(candidate, others);
        if (!validation.ok) {
          errors.push(`${label} (define_precomp): ${validation.error}`);
          break;
        }
        // Normalize com as mesmas regras da persistência (pai interno,
        // clamps, duração derivada). Definir de novo com o mesmo id
        // substitui a definição — as instâncias refletem na hora.
        const normalized = normalizeStoredPrecomps([...others, candidate])
          .find(item => item.id === id);
        if (!normalized) {
          errors.push(`${label} (define_precomp): nenhuma camada válida sobrou no normalize.`);
          break;
        }
        const byId = new Map([...others, normalized].map(item => [item.id, item]));
        const definition = { ...normalized, durationMs: precompDurationMs(normalized, byId) };
        nextPrecomps = existingDef
          ? nextPrecomps.map(item => item.id === id ? definition : item)
          : [...nextPrecomps, definition];
        lastTouchedPrecompId = id;
        applied += 1;
        break;
      }
      case "add_precomp_instance": {
        const id = asString(rawOp.id) ?? crypto.randomUUID();
        const existing = nextPrecompInstances.find(item => item.id === id);
        const precompId = asString(rawOp.precompId) ?? existing?.precompId;
        if (!precompId) {
          errors.push(`${label} (add_precomp_instance): falta o "precompId".`);
          break;
        }
        if (!nextPrecomps.some(item => item.id === precompId)) {
          errors.push(`${label} (add_precomp_instance): nenhuma pré-composição com id "${precompId}" (defina antes com define_precomp).`);
          break;
        }
        if (rawOp.textOverrides !== undefined && rawOp.textOverrides !== null
          && !isRecord(rawOp.textOverrides)) {
          errors.push(`${label} (add_precomp_instance): "textOverrides" precisa ser um objeto { idDaCamada: "texto" }.`);
          break;
        }
        const base: PrecompInstance = existing ?? {
          id, precompId, startMs: 0, x: 50, y: 50,
          scale: 1, rotation: 0, opacity: 1, visible: true,
        };
        const instance = normalizePrecompInstance({
          ...base, ...readPrecompInstancePatch(rawOp, existing), id, precompId,
        });
        if (!instance) {
          errors.push(`${label} (add_precomp_instance): instância inválida.`);
          break;
        }
        nextPrecompInstances = existing
          ? nextPrecompInstances.map(item => item.id === id ? instance : item)
          : [...nextPrecompInstances, instance];
        lastTouchedPrecompInstanceId = id;
        applied += 1;
        break;
      }
      case "remove_precomp_instance": {
        const id = asString(rawOp.id);
        if (!id) {
          errors.push(`${label} (remove_precomp_instance): falta o "id" da instância.`);
          break;
        }
        if (!nextPrecompInstances.some(item => item.id === id)) {
          errors.push(`${label} (remove_precomp_instance): nenhuma instância com id "${id}".`);
          break;
        }
        nextPrecompInstances = nextPrecompInstances.filter(item => item.id !== id);
        removedPrecompInstanceIds.push(id);
        if (lastTouchedPrecompInstanceId === id) lastTouchedPrecompInstanceId = null;
        applied += 1;
        break;
      }
      case "assemble_novelinha": {
        // Plano inline em "plan" ou nos campos da própria op
        // (title/characters/scenes/hookText/endCardText...).
        const { plan, errors: parseErrors } = parseNovelinhaPlan(
          isRecord(rawOp.plan) ? rawOp.plan : rawOp,
        );
        if (!plan) {
          for (const message of parseErrors) {
            errors.push(`${label} (assemble_novelinha): ${message}`);
          }
          break;
        }
        // replace (padrão true): substitui TODA a montagem novelinha
        // anterior (ids prefixados novelinha-) preservando o trabalho
        // manual não-novelinha — reenvio idempotente, sem duplicar.
        // replace:false: mantém as outras novelinhas e só atualiza os
        // ids deste plano (outro plan.id = episódio novo, anexado após
        // o fim visual). startMs explícito (op ou plano) manda no início.
        const replace = rawOp.replace !== false;
        const explicitStartMs = asNumber(rawOp.startMs) ?? plan.startMs;
        // Montagem tentativa em 0 só para conhecer ids/duração e decidir
        // o início real sem duplicar a lógica do motor.
        const probe = buildNovelinhaAssembly(plan, assets, { startMs: 0 });
        if (probe.errors.length) {
          // Erro de validação/asset: nada aplica, nem parcialmente.
          for (const message of probe.errors) {
            errors.push(`${label} (assemble_novelinha): ${message}`);
          }
          break;
        }
        const newClipIds = new Set(probe.clips.map(clip => clip.id));
        const visualEnd = (clips: TimelineClip[]) => clips
          .filter(clip => assetOf(clip)?.kind !== "audio")
          .reduce((max, clip) => Math.max(max, clipEnd(clip)), 0);
        let startMs: number;
        if (explicitStartMs !== undefined) {
          startMs = Math.max(0, Math.round(explicitStartMs));
        } else if (replace) {
          // Após o trabalho manual que fica (clipes não-novelinha).
          startMs = visualEnd(nextClips.filter(
            clip => !clip.id.startsWith(NOVELINHA_ID_PREFIX)));
        } else {
          const existingSame = nextClips.filter(clip => newClipIds.has(clip.id));
          startMs = existingSame.length
            ? Math.min(...existingSame.map(clip => clip.timelineStartMs))
            : visualEnd(nextClips);
        }
        const assembly = startMs === 0
          ? probe
          : buildNovelinhaAssembly(plan, assets, { startMs });
        for (const warning of assembly.warnings) {
          errors.push(`aviso ${label} (assemble_novelinha): ${warning}`);
        }
        const newMotionIds = new Set(assembly.motion.map(item => item.id));
        // Clipe novelinha removido e NÃO recriado: entra em
        // removedClipIds p/ o editor limpar legenda órfã/seleção. Id
        // recriado fica fora — senão o editor apagaria pelo
        // sourceClipId as legendas novas que já estão em result.next.
        const removedNovelinhaClipIds = nextClips
          .filter(clip => clip.id.startsWith(NOVELINHA_ID_PREFIX)
            && (replace || newClipIds.has(clip.id))
            && !newClipIds.has(clip.id))
          .map(clip => clip.id);
        for (const id of removedNovelinhaClipIds) {
          if (!removedClipIds.includes(id)) removedClipIds.push(id);
        }
        const removedClipIdSet = new Set(removedNovelinhaClipIds);
        nextClips = [
          ...nextClips.filter(clip => replace
            ? !clip.id.startsWith(NOVELINHA_ID_PREFIX)
            : !newClipIds.has(clip.id)),
          ...assembly.clips,
        ];
        next = [
          ...next.filter(item => {
            if (newMotionIds.has(item.id)) return false;
            if (item.sourceClipId && removedClipIdSet.has(item.sourceClipId)) return false;
            if (replace && item.id.startsWith(NOVELINHA_ID_PREFIX)) return false;
            // Legenda antiga de clipe recriado (replace:false): a nova
            // já vem na montagem; a velha não pode ficar órfã/duplicada.
            if (!replace && item.sourceClipId && newClipIds.has(item.sourceClipId)) return false;
            return true;
          }),
          ...assembly.motion,
        ];
        // Sem clipChanges de propósito: as legendas já nascem nos tempos
        // finais; o realinhamento do editor as deslocaria de novo.
        lastTouchedClipId = assembly.clips[0]?.id ?? null;
        lastTouchedId = assembly.motion[0]?.id ?? null;
        applied += 1;
        break;
      }
      default:
        errors.push(`${label}: operação desconhecida "${rawOp.op}".`);
    }
  });

  // Remover um nulo (remove_element/clear_elements) desvincula os filhos
  // em vez de deixar parentId pendurado; ciclo criado por update também cai.
  nextElements = normalizeParentLinks(nextElements, nextElements);
  next = normalizeParentLinks(
    next.map(item => item.isCaption && item.parentId ? { ...item, parentId: undefined } : item),
    nextElements,
  );
  nextOverlays = normalizeParentLinks(nextOverlays, nextElements);

  return {
    next, applied, errors, lastTouchedId,
    nextClips, lastTouchedClipId, clipChanges, removedClipIds,
    nextElements, lastTouchedElementId, removedElementIds,
    nextOverlays, lastTouchedOverlayId,
    nextPrecomps, nextPrecompInstances,
    lastTouchedPrecompId, lastTouchedPrecompInstanceId,
    removedPrecompInstanceIds,
  };
}
