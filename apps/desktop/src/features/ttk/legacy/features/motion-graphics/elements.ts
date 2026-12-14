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

export type MotionElementKind = "title" | "lower-third" | "shape" | "progress-bar";
export type MotionElementShape = "rounded-rect" | "circle" | "line" | "arrow";
export type MotionElementEntrance = "none" | "fade" | "slide-left" | "slide-up" | "pop";
export type MotionElementProgressPosition = "top" | "bottom";

export type MotionElement = {
  id: string;
  kind: MotionElementKind;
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
};

export const MOTION_ELEMENT_LABELS: Record<MotionElementKind, string> = {
  "title": "Título animado",
  "lower-third": "Faixa de destaque",
  "shape": "Forma",
  "progress-bar": "Barra de progresso",
};

export const MOTION_ELEMENT_SHAPE_LABELS: Record<MotionElementShape, string> = {
  "rounded-rect": "Retângulo arredondado",
  "circle": "Círculo",
  "line": "Linha",
  "arrow": "Seta",
};

const KINDS: MotionElementKind[] = ["title", "lower-third", "shape", "progress-bar"];
const SHAPES: MotionElementShape[] = ["rounded-rect", "circle", "line", "arrow"];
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
    x: 50,
    y: 50,
    width: 640,
    height: 200,
    fontSize: 64,
    color: "#ffffff",
    accentColor: "#ffd23f",
    backgroundColor: "#6d28d9",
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
        y: 30,
        width: 972,
        height: 240,
        fontSize: 96,
        entrance: "pop",
      };
    case "lower-third":
      return {
        ...element,
        text: "Dica *importante*",
        y: 78,
        width: 920,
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
  /** Combined opacity (element opacity × fade progress). */
  opacity: number;
  /** CSS transform suffix appended after translate(-50%,-50%). */
  transform: string;
  /** 0..1 eased entrance progress (1 when finished / no entrance). */
  eased: number;
};

/** Preview entrance state; mirrors the FFmpeg expressions in elements.rs. */
export function motionElementEntranceState(
  element: MotionElement,
  playheadMs: number,
  previewScale: number,
): MotionElementEntranceState {
  const duration = clamp(element.entranceDurationMs, 100, 5000, 600);
  const progress = element.entrance === "none"
    ? 1
    : clamp((playheadMs - element.startMs) / duration, 0, 1, 1);
  const eased = 1 - Math.pow(1 - progress, 3);
  let opacity = clamp(element.opacity, 0, 1, 1);
  let transform = "";
  switch (element.entrance) {
    case "fade":
      opacity *= eased;
      break;
    case "slide-left":
      transform = `translateX(${-(1 - eased) * motionElementSlideDistancePx(element) * previewScale}px)`;
      break;
    case "slide-up":
      transform = `translateY(${(1 - eased) * motionElementSlideDistancePx(element) * previewScale}px)`;
      break;
    case "pop":
      transform = `scale(${0.35 + 0.65 * eased})`;
      break;
    case "none":
      break;
  }
  return { opacity, transform, eased };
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
    const startMs = clamp(Number(record.startMs), 0, 24 * 3600 * 1000, 0);
    const endMs = Math.max(startMs + 300, clamp(Number(record.endMs), 0, 24 * 3600 * 1000, startMs + 3000));
    elements.push({
      id: record.id,
      kind,
      visible: record.visible !== false,
      text: typeof record.text === "string" ? record.text.slice(0, 500) : defaults.text,
      startMs,
      endMs,
      x: clamp(Number(record.x), 0, 100, 50),
      y: clamp(Number(record.y), 0, 100, 50),
      width: clamp(Number(record.width), 8, 1080, defaults.width),
      height: clamp(Number(record.height), 4, 1920, defaults.height),
      fontSize: clamp(Number(record.fontSize), 18, 180, defaults.fontSize),
      color: safeColor(record.color, defaults.color),
      accentColor: safeColor(record.accentColor, defaults.accentColor),
      backgroundColor: safeColor(record.backgroundColor, defaults.backgroundColor),
      opacity: clamp(Number(record.opacity), 0, 1, 1),
      shape: SHAPES.includes(record.shape as MotionElementShape) ? record.shape as MotionElementShape : "rounded-rect",
      entrance: ENTRANCES.includes(record.entrance as MotionElementEntrance) ? record.entrance as MotionElementEntrance : "fade",
      entranceDurationMs: clamp(Number(record.entranceDurationMs), 100, 5000, 600),
      progressPosition: record.progressPosition === "top" ? "top" : "bottom",
      glowEnabled: record.glowEnabled === true,
      glowColor: safeColor(record.glowColor, defaults.glowColor),
      glowRadius: clamp(Number(record.glowRadius), 0, 80, defaults.glowRadius),
      glowIntensity: clamp(Number(record.glowIntensity), 0, 1, defaults.glowIntensity),
      glowPulse: record.glowPulse === true,
    });
  }
  return elements;
}
