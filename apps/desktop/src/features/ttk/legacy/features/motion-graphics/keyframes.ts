/**
 * Keyframes com easing por camada (texto e elemento), estilo After Effects.
 *
 * Formato persistido (campo `keyframes` de MotionGraphic/MotionElement):
 *
 *   {
 *     "scale": [
 *       { "timeMs": 0,   "value": 0.8,  "easing": "easeOutBack" },
 *       { "timeMs": 350, "value": 1.05, "easing": "easeOut" },
 *       { "timeMs": 600, "value": 1,    "easing": "linear" }
 *     ],
 *     "y": [ ... ]
 *   }
 *
 * Convenções (valem para preview, exportação FFmpeg e ops da IA):
 * - `timeMs` é RELATIVO ao início da camada (`startMs`), nunca absoluto.
 *   Mover a camada na timeline move os keyframes junto.
 * - `easing` de um keyframe é a curva do trecho que SAI dele até o próximo
 *   keyframe da mesma track (o easing do último é ignorado).
 * - Antes do primeiro / depois do último keyframe o valor segura (hold).
 * - Valores: `x`/`y` = posição absoluta do centro/âncora em % do canvas
 *   1080x1920 (substituem o x/y da camada); `scale` = multiplicador
 *   (1 = tamanho normal); `rotation` = graus, positivo = horário (igual ao
 *   CSS `rotate()` e ao filtro `rotate` do FFmpeg); `opacity` =
 *   multiplicador 0..1.
 * - Composição com o preset/entrada: escala e opacidade do preset
 *   MULTIPLICAM os keyframes; o deslocamento do preset (slide/rise) SOMA ao
 *   deslocamento dos keyframes; rotação soma à base (0). Camada sem
 *   keyframes renderiza exatamente como antes.
 *
 * Este módulo é puro (sem React/Tauri). A exportação espelha estas curvas em
 * expressões FFmpeg em `ttk/commands/export/keyframes.rs` — mudar uma curva
 * aqui exige mudar lá (e vice-versa).
 */

export type KeyframeEasing =
  | "linear"
  | "easeIn"
  | "easeOut"
  | "easeInOut"
  | "easeOutExpo"
  | "easeOutBack";

export type KeyframeProperty = "x" | "y" | "scale" | "rotation" | "opacity";

export type LayerKeyframe = {
  /** Ms relativos ao início da camada (>= 0). */
  timeMs: number;
  value: number;
  /** Curva do trecho até o próximo keyframe. */
  easing: KeyframeEasing;
};

export type LayerKeyframes = Partial<Record<KeyframeProperty, LayerKeyframe[]>>;

export const KEYFRAME_PROPERTIES: KeyframeProperty[] = [
  "x", "y", "scale", "rotation", "opacity",
];

export const KEYFRAME_EASINGS: KeyframeEasing[] = [
  "linear", "easeIn", "easeOut", "easeInOut", "easeOutExpo", "easeOutBack",
];

export const KEYFRAME_PROPERTY_LABELS: Record<KeyframeProperty, string> = {
  x: "Posição X (%)",
  y: "Posição Y (%)",
  scale: "Escala",
  rotation: "Rotação (°)",
  opacity: "Opacidade",
};

export const KEYFRAME_EASING_LABELS: Record<KeyframeEasing, string> = {
  linear: "Linear",
  easeIn: "Suave no início (easeIn)",
  easeOut: "Suave no fim (easeOut)",
  easeInOut: "Suave nos dois (easeInOut)",
  easeOutExpo: "Rápida e suave (easeOutExpo)",
  easeOutBack: "Com overshoot (easeOutBack)",
};

/** Faixas aceitas por propriedade (normalize/ops clampam dentro delas). */
export const KEYFRAME_VALUE_RANGES: Record<KeyframeProperty, { min: number; max: number }> = {
  x: { min: -100, max: 200 },
  y: { min: -100, max: 200 },
  scale: { min: 0, max: 10 },
  rotation: { min: -3600, max: 3600 },
  opacity: { min: 0, max: 1 },
};

/** Teto de keyframes por track (protege persistência/expressões do FFmpeg). */
export const MAX_KEYFRAMES_PER_TRACK = 64;

/** Valor neutro de cada propriedade (sem keyframe = este valor). */
export const KEYFRAME_NEUTRAL_VALUES: Record<KeyframeProperty, number> = {
  x: 50,
  y: 50,
  scale: 1,
  rotation: 0,
  opacity: 1,
};

/**
 * Curvas de easing: t em [0,1] -> progresso. easeOutBack passa de 1 no meio
 * (overshoot ~1.10) e volta a 1 no fim — é o "pop" elástico.
 */
export function keyframeEasingValue(easing: KeyframeEasing, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (easing) {
    case "linear":
      return x;
    case "easeIn":
      return x * x * x;
    case "easeOut":
      return 1 - Math.pow(1 - x, 3);
    case "easeInOut":
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case "easeOutExpo":
      return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
    case "easeOutBack": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
    }
  }
}

/**
 * Amostra uma track em `timeMs` (relativo ao início da camada).
 * Track vazia/ausente -> undefined. Fora do intervalo segura as pontas.
 * A track é assumida ordenada (normalizeKeyframes garante); mesmo assim a
 * busca não depende de ordem perfeita para os extremos.
 */
export function sampleKeyframes(
  track: LayerKeyframe[] | undefined,
  timeMs: number,
): number | undefined {
  if (!track || !track.length) return undefined;
  const sorted = track.length > 1 && track.some((kf, i) => i > 0 && kf.timeMs < track[i - 1].timeMs)
    ? [...track].sort((a, b) => a.timeMs - b.timeMs)
    : track;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (timeMs <= first.timeMs) return first.value;
  if (timeMs >= last.timeMs) return last.value;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const from = sorted[i];
    const to = sorted[i + 1];
    if (timeMs < from.timeMs || timeMs > to.timeMs) continue;
    const span = to.timeMs - from.timeMs;
    if (span <= 0) return to.value;
    const progress = keyframeEasingValue(from.easing, (timeMs - from.timeMs) / span);
    return from.value + (to.value - from.value) * progress;
  }
  return last.value;
}

export type KeyframeBase = {
  /** Posição/âncora da camada em % do canvas. */
  x: number;
  y: number;
  /** Escala do preset/entrada (1 = neutra). */
  scale: number;
  /** Rotação base em graus (normalmente 0). */
  rotation: number;
  /** Opacidade do preset/entrada já com a opacidade da camada (0..1). */
  opacity: number;
};

export type KeyframeState = {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  /** Deslocamento dos keyframes vs. a âncora base, em px do canvas. */
  translateXPx: number;
  translateYPx: number;
  /** Multiplicadores crus dos keyframes (1 = sem track). */
  scaleFactor: number;
  opacityFactor: number;
  hasKeyframes: boolean;
};

/**
 * Compõe keyframes sobre a base (camada + preset/entrada) num instante
 * RELATIVO ao início da camada:
 * - x/y dos keyframes substituem a âncora (o deslocamento em px sai em
 *   translateXPx/YPx para somar com o deslocamento do preset);
 * - scale/opacity multiplicam a base;
 * - rotation soma à base.
 * Sem keyframes devolve a base intacta.
 */
export function applyKeyframes(
  base: KeyframeBase,
  keyframes: LayerKeyframes | undefined,
  timeMs: number,
): KeyframeState {
  const sampledX = sampleKeyframes(keyframes?.x, timeMs);
  const sampledY = sampleKeyframes(keyframes?.y, timeMs);
  const sampledScale = sampleKeyframes(keyframes?.scale, timeMs);
  const sampledRotation = sampleKeyframes(keyframes?.rotation, timeMs);
  const sampledOpacity = sampleKeyframes(keyframes?.opacity, timeMs);
  const x = sampledX ?? base.x;
  const y = sampledY ?? base.y;
  const scaleFactor = sampledScale ?? 1;
  const opacityFactor = sampledOpacity ?? 1;
  return {
    x,
    y,
    // Overshoot pode empurrar a escala para baixo de 0 (ex.: 1 -> 0 com
    // easeOutBack); clamp em 0 mantém paridade com o fontsize do FFmpeg.
    scale: Math.max(0, base.scale * scaleFactor),
    rotation: base.rotation + (sampledRotation ?? 0),
    opacity: Math.max(0, Math.min(1, base.opacity * opacityFactor)),
    translateXPx: (x - base.x) / 100 * 1080,
    translateYPx: (y - base.y) / 100 * 1920,
    scaleFactor: Math.max(0, scaleFactor),
    opacityFactor,
    hasKeyframes: hasAnyKeyframes(keyframes),
  };
}

export function hasAnyKeyframes(keyframes: LayerKeyframes | undefined): boolean {
  if (!keyframes) return false;
  return KEYFRAME_PROPERTIES.some(property => (keyframes[property]?.length ?? 0) > 0);
}

function clampValue(property: KeyframeProperty, value: number): number {
  const range = KEYFRAME_VALUE_RANGES[property];
  return Math.max(range.min, Math.min(range.max, value));
}

/**
 * Normaliza keyframes vindos da persistência/ops: descarta tracks e
 * keyframes inválidos (tempo/valor não numéricos, easing desconhecido),
 * clampa valores, ordena por tempo, dedupe de mesmo tempo (último vence) e
 * limita a quantidade por track. Sem nenhum keyframe válido -> undefined,
 * para camadas antigas continuarem sem o campo.
 */
export function normalizeKeyframes(raw: unknown): LayerKeyframes | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const normalized: LayerKeyframes = {};
  for (const property of KEYFRAME_PROPERTIES) {
    const rawTrack = record[property];
    if (!Array.isArray(rawTrack)) continue;
    const byTime = new Map<number, LayerKeyframe>();
    for (const rawKeyframe of rawTrack) {
      if (!rawKeyframe || typeof rawKeyframe !== "object") continue;
      const candidate = rawKeyframe as Record<string, unknown>;
      const timeMs = candidate.timeMs;
      const value = candidate.value;
      const easing = candidate.easing;
      if (typeof timeMs !== "number" || !Number.isFinite(timeMs)) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      if (!KEYFRAME_EASINGS.includes(easing as KeyframeEasing)) continue;
      const roundedTime = Math.max(0, Math.round(timeMs));
      byTime.set(roundedTime, {
        timeMs: roundedTime,
        value: clampValue(property, value),
        easing: easing as KeyframeEasing,
      });
    }
    const track = [...byTime.values()]
      .sort((a, b) => a.timeMs - b.timeMs)
      .slice(0, MAX_KEYFRAMES_PER_TRACK);
    if (track.length) normalized[property] = track;
  }
  return hasAnyKeyframes(normalized) ? normalized : undefined;
}

/**
 * Resumo para o ai-edit-state.json: as tracks normalizadas (já limitadas),
 * ou undefined quando a camada não tem keyframes.
 */
export function summarizeKeyframes(
  keyframes: LayerKeyframes | undefined,
): LayerKeyframes | undefined {
  return normalizeKeyframes(keyframes);
}

/**
 * Insere/substitui um keyframe numa track (mesmo tempo = substitui),
 * devolvendo um novo objeto de keyframes normalizado.
 */
export function upsertKeyframe(
  keyframes: LayerKeyframes | undefined,
  property: KeyframeProperty,
  keyframe: LayerKeyframe,
): LayerKeyframes | undefined {
  const next: LayerKeyframes = { ...(keyframes ?? {}) };
  const track = [...(next[property] ?? [])];
  const index = track.findIndex(existing => existing.timeMs === Math.round(keyframe.timeMs));
  if (index >= 0) track[index] = keyframe;
  else track.push(keyframe);
  next[property] = track;
  return normalizeKeyframes(next);
}

/** Remove um keyframe (por tempo) ou a track inteira quando timeMs é null. */
export function removeKeyframe(
  keyframes: LayerKeyframes | undefined,
  property: KeyframeProperty,
  timeMs: number | null,
): LayerKeyframes | undefined {
  if (!keyframes) return undefined;
  const next: LayerKeyframes = { ...keyframes };
  if (timeMs === null) {
    delete next[property];
  } else {
    next[property] = (next[property] ?? []).filter(kf => kf.timeMs !== Math.round(timeMs));
  }
  return normalizeKeyframes(next);
}
