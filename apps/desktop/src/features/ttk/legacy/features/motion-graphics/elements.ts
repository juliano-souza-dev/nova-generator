/**
 * Motion-graphics elements (title, lower third, shapes, progress bar).
 *
 * These are independent from text layers/captions: they live in their own
 * persisted collection (`motionElements` in the timeline payload), enter the
 * undo/redo snapshot, render as an overlay in the 9:16 preview and are drawn
 * by FFmpeg on export (see `ttk/commands/export/elements.rs`, which mirrors
 * the geometry/animation rules defined here).
 *
 * Coordinates follow the editor convention: `x`/`y` are the element center in
 * percent of the 1080x1920 canvas; `width`/`height`/`fontSize`/`glowRadius`
 * are pixels of that same canvas (the preview scales them by previewScale).
 * In title/lower-third text, `*trecho*` marks the highlighted keyword.
 */

import { normalizeKeyframes } from "./keyframes";
import type { LayerKeyframes } from "./keyframes";
export type { LayerKeyframes } from "./keyframes";
import { normalizeEffects } from "./effects";
import type { LayerEffect } from "./effects";
export type { LayerEffect } from "./effects";
import { normalizeExpressions } from "./expressions";
import type { ExpressionEnvelopeResolver, LayerExpression } from "./expressions";
export type { LayerExpression } from "./expressions";
import { defaultVectorShape, normalizeVectorShape } from "./shapes";
import { normalizeParentLinks, resolveTransform, transformVectorPx } from "./parenting";
import { BACKGROUND_VARIANT_LABELS, defaultBackground, normalizeBackground } from "./backgrounds";
import { clampBoxToSafeArea, ensureContrast, IHUB_TOKENS, SAFE_CENTER_X } from "./safe-area";
import type { BackgroundSpec } from "./backgrounds";
export type { BackgroundSpec, BackgroundVariant } from "./backgrounds";
import type { ParentsById } from "./parenting";
export type { ParentsById } from "./parenting";
import type { VectorShapeSpec } from "./shapes";
export type { VectorShapeSpec } from "./shapes";

export type MotionElementKind = "title" | "lower-third" | "shape" | "progress-bar" | "null" | "background";
export type MotionElementShape = "rounded-rect" | "circle" | "line" | "arrow" | "underline";
export type MotionElementEntrance = "none" | "fade" | "slide-left" | "slide-up" | "pop";
export type MotionElementProgressPosition = "top" | "bottom";

/** Marca do painel Animação 2.5D (animation-2-5d.ts): profundidade + câmera. */
export type Anim25dTag = {
  preset: string;
  /** -3 fundo longe .. 3 primeiro plano. */
  depthZ: number;
  parallax: number;
  dolly: number;
  panX: number;
  panY: number;
  orbit: number;
};

export function normalizeAnim25dTag(raw: unknown): Anim25dTag | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, min: number, max: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };
  return {
    preset: typeof r.preset === "string" && r.preset ? r.preset.slice(0, 20) : "anim-07",
    depthZ: num(r.depthZ, -3, 3, 0),
    parallax: num(r.parallax, 0, 2, 1),
    dolly: num(r.dolly, -1, 1, 0),
    panX: num(r.panX, -1, 1, 0),
    panY: num(r.panY, -1, 1, 0),
    orbit: num(r.orbit, -1, 1, 0),
  };
}

export type MotionElement = {
  id: string;
  kind: MotionElementKind;
  /** Pacote gerado pelo painel de estilos (editor-panel.ts); reaplicar substitui só estes. */
  editorPanelStyleId?: string;
  /** Painel Animação 2.5D: profundidade/parallax/câmera desta camada. */
  anim25d?: Anim25dTag;
  visible?: boolean;
  /** Title/lower-third text; `*palavra*` = highlighted keyword. */
  text: string;
  startMs: number;
  endMs: number;
  /** Center position, percent of the 1080x1920 canvas. */
  x: number;
  y: number;
  /** Pixels of the 1080x1920 canvas (shape/lower-third box; progress thickness = height). */
  width: number;
  height: number;
  fontSize: number;
  /** Main color (text / shape fill / progress fill). */
  color: string;
  /** Highlighted keyword color (title/lower-third). */
  accentColor: string;
  /** Lower-third bar / progress track color. */
  backgroundColor: string;
  /** 0..1 */
  opacity: number;
  shape: MotionElementShape;
  entrance: MotionElementEntrance;
  entranceDurationMs: number;
  progressPosition: MotionElementProgressPosition;
  /** Neon glow (title/lower-third/shape; not applied to the progress bar). */
  glowEnabled: boolean;
  glowColor: string;
  /** Glow radius in canvas pixels. */
  glowRadius: number;
  /** 0..1 */
  glowIntensity: number;
  glowPulse: boolean;
  /** Keyframes com easing (ver keyframes.ts); barra de progresso ignora. */
  keyframes?: LayerKeyframes;
  /** Efeitos empilháveis (ver effects.ts); barra de progresso ignora. */
  effects?: LayerEffect[];
  /** Expressões (ver expressions.ts); barra de progresso ignora. */
  expressions?: LayerExpression[];
  /**
   * Shape layer vetorial + Trim Paths (ver shapes.ts). Só kind "shape";
   * ausente = forma sólida legada, exatamente como antes.
   */
  vector?: VectorShapeSpec;
  /**
   * Pai (objeto nulo) — ver parenting.ts. Só aponta para kind "null";
   * barra de progresso não aceita pai. Inválido/ciclo cai no normalize.
   */
  parentId?: string;
  /** Escala base; só kind "null" (keyframe de scale multiplica). */
  scale?: number;
  /** Rotação base em graus; só kind "null" (keyframe de rotation soma). */
  rotation?: number;
  /**
   * Fundo animado (backgrounds.ts). Só kind "background"; sempre
   * presente nesse kind (normalize completa com os padrões). A ordem
   * na lista manda no z-order: fundo primeiro = atrás dos elementos.
   */
  background?: BackgroundSpec;
};

export const MOTION_ELEMENT_LABELS: Record<MotionElementKind, string> = {
  "title": "Título animado",
  "lower-third": "Faixa de destaque",
  "shape": "Forma",
  "progress-bar": "Barra de progresso",
  "null": "Objeto nulo",
  "background": "Fundo animado",
};

export const MOTION_ELEMENT_SHAPE_LABELS: Record<MotionElementShape, string> = {
  "rounded-rect": "Retângulo arredondado",
  "circle": "Círculo",
  "line": "Linha",
  "arrow": "Seta",
  "underline": "Sublinhado",
};

const KINDS: MotionElementKind[] = ["title", "lower-third", "shape", "progress-bar", "null", "background"];
const SHAPES: MotionElementShape[] = ["rounded-rect", "circle", "line", "arrow", "underline"];
const ENTRANCES: MotionElementEntrance[] = ["none", "fade", "slide-left", "slide-up", "pop"];

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

/** Defaults shared by every kind; `createMotionElement` overrides per kind. */
function baseElement(kind: MotionElementKind, startMs: number): MotionElement {
  return {
    id: crypto.randomUUID(),
    kind,
    visible: true,
    text: "",
    startMs: Math.max(0, Math.round(startMs)),
    endMs: Math.max(0, Math.round(startMs)) + 3000,
    x: SAFE_CENTER_X,
    y: 50,
    width: 640,
    height: 200,
    fontSize: 64,
    color: "#ffffff",
    accentColor: IHUB_TOKENS.orange,
    backgroundColor: IHUB_TOKENS.panel,
    opacity: 1,
    shape: "rounded-rect",
    entrance: "fade",
    entranceDurationMs: 600,
    progressPosition: "bottom",
    glowEnabled: false,
    glowColor: "#22d3ee",
    glowRadius: 28,
    glowIntensity: 0.85,
    glowPulse: false,
  };
}

export function createMotionElement(kind: MotionElementKind, startMs: number, totalMs: number): MotionElement {
  const element = baseElement(kind, startMs);
  switch (kind) {
    case "title":
      return {
        ...element,
        text: "Aprenda *inglês* de verdade",
        y: 24,
        width: 810,
        height: 240,
        fontSize: 96,
        entrance: "pop",
      };
    case "lower-third":
      return {
        ...element,
        text: "Dica *importante*",
        y: 74,
        width: 810,
        height: 150,
        fontSize: 56,
        entrance: "slide-left",
      };
    case "shape":
      return {
        ...element,
        width: 480,
        height: 300,
        color: "#65d6c0",
        opacity: 0.85,
        entrance: "fade",
      };
    case "null":
      // Camada invisível de controle (parenting.ts): o texto é o nome do
      // nulo (marcador no preview/listas); entrada nenhuma, quem anima são
      // os keyframes do transform.
      return {
        ...element,
        text: "Objeto nulo",
        width: 48,
        height: 48,
        entrance: "none",
        scale: 1,
        rotation: 0,
      };
    case "background":
      // Fundo animado (backgrounds.ts): tela cheia, vídeo inteiro por
      // padrão, sem entrada (quem anima é a variante). Entra no fim da
      // lista; a ordem manda — para ficar atrás dos outros elementos,
      // ele deve ser o primeiro (ver backgrounds.ts).
      return {
        ...element,
        text: "Fundo animado",
        startMs: 0,
        endMs: Math.max(1000, Math.round(totalMs) || 10000),
        width: 1080,
        height: 1920,
        entrance: "none",
        background: defaultBackground("particles"),
      };
    case "progress-bar":
      return {
        ...element,
        startMs: 0,
        endMs: Math.max(1000, Math.round(totalMs) || 10000),
        width: 1080,
        height: 14,
        color: "#ffd23f",
        backgroundColor: "#3f3f46",
        entrance: "none",
      };
  }
}

/** Neon arrow preset: bright core + cyan glow with soft pulse. */
export function createNeonArrowElement(startMs: number): MotionElement {
  return {
    ...baseElement("shape", startMs),
    shape: "arrow",
    width: 520,
    height: 260,
    color: "#ecfeff",
    opacity: 1,
    entrance: "slide-left",
    glowEnabled: true,
    glowColor: "#22d3ee",
    glowRadius: 36,
    glowIntensity: 1,
    glowPulse: true,
  };
}

/**
 * Sublinhado vetorial que se desenha (trim paths): traço verde com leve
 * curva, 0 -> 100% em 700 ms com easeOut, ponta arredondada. Entrada
 * "none" porque quem anima é o trim.
 */
export function createTrimUnderlineElement(startMs: number): MotionElement {
  return {
    ...baseElement("shape", startMs),
    shape: "underline",
    width: 640,
    height: 64,
    y: 62,
    color: "#65a30d",
    opacity: 1,
    entrance: "none",
    vector: {
      ...defaultVectorShape("underline", "#65a30d"),
      strokeWidth: 12,
      curve: 16,
      trimDurationMs: 700,
      trimEasing: "easeOut",
    },
  };
}

export type HighlightSegment = { text: string; highlight: boolean };

/**
 * Splits `*trecho*` markers into segments. An unmatched `*` stays literal,
 * and empty markers (`**`) are kept as literal text instead of vanishing.
 * Mirrored by `parse_highlight_segments` in the Rust export.
 */
export function parseHighlightedText(text: string): HighlightSegment[] {
  const segments: HighlightSegment[] = [];
  let current = "";
  let highlighted = false;
  const push = () => {
    if (!current) return;
    const last = segments[segments.length - 1];
    if (last && last.highlight === highlighted) last.text += current;
    else segments.push({ text: current, highlight: highlighted });
    current = "";
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "*") {
      if (!highlighted) {
        // Opening marker only counts if a closing one exists later.
        if (text.indexOf("*", index + 1) === -1) {
          current += char;
          continue;
        }
        push();
        highlighted = true;
        continue;
      }
      if (current === "") {
        // `**`: keep both asterisks literal.
        highlighted = false;
        current = "**";
        continue;
      }
      push();
      highlighted = false;
      continue;
    }
    current += char;
  }
  push();
  return segments.length ? segments : [{ text: "", highlight: false }];
}

export function motionElementLabel(element: MotionElement): string {
  if (element.kind === "background") {
    return `Fundo · ${BACKGROUND_VARIANT_LABELS[element.background?.variant ?? "particles"]}`;
  }
  if (element.kind === "null") return element.text.trim() || MOTION_ELEMENT_LABELS[element.kind];
  if (element.kind === "shape") return MOTION_ELEMENT_SHAPE_LABELS[element.shape];
  if (element.kind === "progress-bar") return MOTION_ELEMENT_LABELS[element.kind];
  const plain = element.text.replace(/\*/g, "").trim();
  return plain ? plain.slice(0, 28) : MOTION_ELEMENT_LABELS[element.kind];
}

/**
 * Slide entrance travel distance in canvas pixels. The Rust export uses the
 * same formula so preview and MP4 move the same amount.
 */
export function motionElementSlideDistancePx(element: MotionElement): number {
  if (element.kind === "title") return 200;
  return Math.round(Math.min(560, Math.max(160, element.width * 0.55)));
}

export type MotionElementEntranceState = {
  /** Combined opacity (element opacity × fade × keyframes × pai). */
  opacity: number;
  /** CSS transform suffix appended after translate(-50%,-50%). */
  transform: string;
  /** 0..1 eased entrance progress (1 when finished / no entrance). */
  eased: number;
  /** Centro final no canvas (%): design + keyframes x/y + pai. */
  centerX: number;
  centerY: number;
};

/**
 * Preview entrance state composed with keyframes (keyframes.ts): entrance
 * slide displacement adds to the keyframe displacement, entrance pop scale
 * and fade opacity multiply the keyframe scale/opacity. Mirrors the FFmpeg
 * expressions in elements.rs + keyframes.rs.
 */
export function motionElementEntranceState(
  element: MotionElement,
  playheadMs: number,
  previewScale: number,
  parentsById?: ParentsById,
  envelopeFor?: (ownerStartMs: number) => ExpressionEnvelopeResolver,
): MotionElementEntranceState {
  const duration = clamp(element.entranceDurationMs, 100, 5000, 600);
  const progress = element.entrance === "none"
    ? 1
    : clamp((playheadMs - element.startMs) / duration, 0, 1, 1);
  const eased = 1 - Math.pow(1 - progress, 3);
  let entranceScale = 1;
  let slideXPx = 0;
  let slideYPx = 0;
  switch (element.entrance) {
    case "fade":
      break; // fator aplicado na opacidade final, abaixo

    case "slide-left":
      slideXPx = -(1 - eased) * motionElementSlideDistancePx(element);
      break;
    case "slide-up":
      slideYPx = (1 - eased) * motionElementSlideDistancePx(element);
      break;
    case "pop":
      entranceScale = 0.35 + 0.65 * eased;
      break;
    case "none":
      break;
  }
  // Keyframes próprios + cadeia de pais (parenting.ts): o centro final já
  // inclui o deslocamento dos keyframes x/y e o transform do pai; o slide
  // de entrada é deslocamento local, então gira/escala junto com o pai.
  // Sem pai, equivale à composição anterior (centro = keyframe x/y).
  const resolved = resolveTransform(
    element.kind === "progress-bar"
      ? { ...element, parentId: undefined, keyframes: undefined, expressions: undefined }
      : element,
    parentsById ?? {},
    playheadMs,
    envelopeFor,
  );
  const slide = transformVectorPx(resolved.parent, slideXPx, slideYPx);
  // Painel 2.5D: parallax/câmera ao longo da cena (mesma fórmula do
  // export HyperFrames em animation-2-5d.ts, duplicada aqui p/ não
  // criar ciclo de import com elements.ts).
  let camX = 0, camY = 0, camScale = 1;
  if (element.anim25d && element.kind !== "progress-bar") {
    const tag = element.anim25d;
    const span = Math.max(1, element.endMs - element.startMs);
    const p = Math.max(0, Math.min(1, (playheadMs - element.startMs) / span));
    const easedCam = p * p * (3 - 2 * p);
    const depth = (Math.max(-3, Math.min(3, tag.depthZ)) + 3) / 6;
    const amount = Math.max(0, Math.min(2, tag.parallax)) * (0.25 + 0.75 * depth);
    const sweep = (easedCam - 0.5) * 2;
    camX = -(tag.panX + tag.orbit * 0.8) * 90 * amount * sweep;
    camY = -tag.panY * 70 * amount * sweep;
    camScale = 1 + tag.dolly * 0.14 * (0.3 + 0.7 * depth) * easedCam;
  }
  const translateX = (slide.x + camX) * previewScale;
  const translateY = (slide.y + camY) * previewScale;
  const scale = Math.max(0, entranceScale * resolved.scale * camScale);
  const parts: string[] = [];
  if (translateX || translateY) parts.push(`translate(${translateX}px, ${translateY}px)`);
  if (resolved.rotation) parts.push(`rotate(${resolved.rotation}deg)`);
  if (scale !== 1) parts.push(`scale(${scale})`);
  return {
    // resolved.opacity já traz opacity da camada × keyframe × pai;
    // o fade de entrada multiplica por cima.
    opacity: Math.max(0, Math.min(1, resolved.opacity
      * (element.entrance === "fade" ? eased : 1))),
    transform: parts.join(" "),
    eased,
    centerX: resolved.x,
    centerY: resolved.y,
  };
}

/**
 * Normalizes persisted elements. Unknown kinds/ids are dropped, every numeric
 * field is clamped and missing fields (payloads saved before an option
 * existed, e.g. glow) fall back to the defaults.
 */
export function normalizeStoredMotionElements(parsed: unknown): MotionElement[] {
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const elements: MotionElement[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id || seen.has(record.id)) continue;
    if (!KINDS.includes(record.kind as MotionElementKind)) continue;
    seen.add(record.id);
    const kind = record.kind as MotionElementKind;
    const defaults = baseElement(kind, 0);
    const shape = SHAPES.includes(record.shape as MotionElementShape) ? record.shape as MotionElementShape : "rounded-rect";
    const startMs = clamp(Number(record.startMs), 0, 24 * 3600 * 1000, 0);
    const endMs = Math.max(startMs + 300, clamp(Number(record.endMs), 0, 24 * 3600 * 1000, startMs + 3000));
    const rawBox = { x: clamp(Number(record.x), 0, 100, SAFE_CENTER_X), y: clamp(Number(record.y), 0, 100, 50),
      width: clamp(Number(record.width), 8, 1080, defaults.width), height: clamp(Number(record.height), 4, 1920, defaults.height) };
    const box = (kind === "background" || kind === "null" || kind === "progress-bar") ? rawBox
      : clampBoxToSafeArea(rawBox.x, rawBox.y, rawBox.width, rawBox.height);
    elements.push({
      id: record.id,
      kind,
      editorPanelStyleId: typeof record.editorPanelStyleId === "string" && record.editorPanelStyleId
        ? record.editorPanelStyleId.slice(0, 60) : undefined,
      anim25d: kind === "null" ? undefined : normalizeAnim25dTag(record.anim25d),
      visible: record.visible !== false,
      text: typeof record.text === "string" ? record.text.slice(0, 500) : defaults.text,
      startMs,
      endMs,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      fontSize: clamp(Number(record.fontSize), 18, 180, defaults.fontSize),
      color: kind === "title" || kind === "lower-third" ? ensureContrast(safeColor(record.color, defaults.color), safeColor(record.backgroundColor, defaults.backgroundColor)) : safeColor(record.color, defaults.color),
      accentColor: safeColor(record.accentColor, defaults.accentColor),
      backgroundColor: safeColor(record.backgroundColor, defaults.backgroundColor),
      opacity: clamp(Number(record.opacity), 0, 1, 1),
      shape,
      entrance: ENTRANCES.includes(record.entrance as MotionElementEntrance) ? record.entrance as MotionElementEntrance : "fade",
      entranceDurationMs: clamp(Number(record.entranceDurationMs), 100, 5000, 600),
      progressPosition: record.progressPosition === "top" ? "top" : "bottom",
      glowEnabled: kind !== "background" && record.glowEnabled === true,
      glowColor: safeColor(record.glowColor, defaults.glowColor),
      glowRadius: clamp(Number(record.glowRadius), 0, 80, defaults.glowRadius),
      glowIntensity: clamp(Number(record.glowIntensity), 0, 1, defaults.glowIntensity),
      glowPulse: record.glowPulse === true,
      keyframes: kind === "progress-bar" ? undefined : normalizeKeyframes(record.keyframes),
      effects: kind === "progress-bar" || kind === "null" ? undefined : normalizeEffects(record.effects),
      expressions: kind === "progress-bar" ? undefined : normalizeExpressions(record.expressions),
      vector: kind === "shape"
        ? normalizeVectorShape(record.vector, shape, safeColor(record.color, defaults.color))
        : undefined,
      parentId: kind !== "progress-bar" && typeof record.parentId === "string" && record.parentId
        ? record.parentId
        : undefined,
      // Transform base só do nulo; nos outros kinds é ruído de payload.
      scale: kind === "null" ? clamp(Number(record.scale), 0, 10, 1) : undefined,
      rotation: kind === "null" ? clamp(Number(record.rotation), -3600, 3600, 0) : undefined,
      // Fundo animado só no kind próprio; nele, spec sempre completa.
      background: kind === "background" ? normalizeBackground(record.background) : undefined,
    });
  }
  // Pai inválido (inexistente/não-nulo/ciclo) cai; o resto fica intacto.
  return normalizeParentLinks(elements, elements);
}
