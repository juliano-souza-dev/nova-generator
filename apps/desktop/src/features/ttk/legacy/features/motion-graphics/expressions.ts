/**
 * Expressões por camada (estilo After Effects, sem código arbitrário),
 * item 6 da fila "Nova Generator rumo ao After Effects".
 *
 * Formato persistido (campo `expressions` de MotionGraphic / MotionElement
 * — inclusive objeto nulo — / PrecompInstance): lista ORDENADA de
 * expressões em linguagem simples; a ordem é a de aplicação (a primeira
 * age sobre o valor, a segunda sobre o resultado…). Exemplo:
 *
 *   "expressions": [
 *     { "property": "y", "type": "wiggle", "enabled": true,
 *       "freqHz": 1.6, "amplitude": 0.8, "seed": 42 },
 *     { "property": "scale", "type": "pulse-audio", "enabled": true,
 *       "assetName": "narracao.mp3", "amount": 0.22, "smoothing": 0.5 },
 *     { "property": "scale", "type": "loop", "enabled": true,
 *       "periodMs": 1400, "from": 0.96, "to": 1.04,
 *       "easing": "easeInOut", "pingpong": true }
 *   ]
 *
 * Propriedades e unidades (as mesmas dos keyframes, ver keyframes.ts):
 * `x`/`y` = posição do centro/âncora em % do canvas 1080x1920;
 * `scale`/`opacity` = multiplicadores (1 = normal); `rotation` = graus
 * (positivo = horário). Tempos são RELATIVOS ao início da camada, como os
 * keyframes: mover a camada move as expressões junto.
 *
 * Ordem de composição (preview e export idênticos):
 *   base da camada -> keyframes -> EXPRESSÕES (na ordem da lista)
 *   -> preset/entrada (escala/opacidade multiplicam, slide soma)
 *   -> pai (objeto nulo / instância de pré-composição; as expressões do
 *      próprio pai já entraram no transform dele)
 * Ou seja: a expressão recebe o valor da propriedade DEPOIS dos keyframes
 * (`baseValue` de `sampleExpression`) e devolve o novo valor. Para
 * `scale`/`opacity` esse valor é o multiplicador dos keyframes (a
 * opacidade/escala base da camada e do pai multiplicam por fora, como já
 * faziam com keyframes).
 *
 * Tipos:
 * - `wiggle { freqHz, amplitude, seed }`: ruído suave determinístico
 *   somado ao valor: `base + amplitude * ruido(t)`, com `ruido` em
 *   [-1, 1] (soma de 3 senos com fases derivadas da seed — função pura
 *   do tempo, igual no preview e no export; NÃO usa Math.random).
 *   Amplitude na unidade da propriedade (x/y em % do canvas, scale
 *   0.04 = ±4%, rotation em graus, opacity 0..1).
 * - `loop { periodMs, from, to, easing, pingpong }`: oscila entre `from`
 *   e `to` (valores ABSOLUTOS da propriedade — substitui o valor vindo
 *   dos keyframes enquanto ligada). Sem pingpong, sobe de `from` a `to`
 *   em `periodMs` e volta de uma vez; com pingpong, vai e volta (o
 *   período inteiro é ida+volta). `easing` é uma curva de keyframe.
 * - `pulse-audio { audioClipId | assetName, amount, smoothing }`: segue
 *   a amplitude de um clipe de áudio/vídeo da timeline. O envelope
 *   (RMS a cada 50 ms, normalizado 0..1) é calculado no frontend a
 *   partir do arquivo (WebAudio, ver audio-envelope.ts) e amostrado no
 *   instante da camada; no export ele viaja amostrado no payload e vira
 *   expressão FFmpeg linear por trechos (export/expressions.rs).
 *   Em `scale`/`opacity`: `base * (1 + amount * envelope)`; em
 *   `x`/`y`/`rotation`: `base + amount * envelope` (amount na unidade
 *   da propriedade). `smoothing` 0..1 suaviza o envelope (média móvel
 *   de até ±3 amostras = ±150 ms). Sem envelope (clipe removido,
 *   arquivo ilegível, ainda calculando) o pulso vale 0 — a camada fica
 *   no valor base, nunca quebra.
 * - `drift { vx, vy }`: velocidade constante em % do canvas por
 *   segundo, somada à posição: expressão em `x` usa `vx`, em `y` usa
 *   `vy` (para diagonal, uma expressão em cada propriedade).
 *
 * Legendas e barra de progresso não aceitam expressões (como keyframes).
 * Este módulo é puro (sem React/Tauri). A exportação espelha a matemática
 * em expressões FFmpeg em `ttk/commands/export/expressions.rs` — mudar
 * uma fórmula aqui exige mudar lá (e vice-versa).
 */

import { KEYFRAME_EASINGS, KEYFRAME_VALUE_RANGES, keyframeEasingValue } from "./keyframes";
import type { KeyframeEasing, KeyframeProperty } from "./keyframes";

export type ExpressionProperty = KeyframeProperty;

export type LayerExpression =
  | {
      property: ExpressionProperty;
      type: "wiggle";
      enabled: boolean;
      /** Oscilações por segundo (0..20). */
      freqHz: number;
      /** Desvio máximo, na unidade da propriedade. */
      amplitude: number;
      /** Semente do ruído (inteiro 0..999999); mesma seed = mesmo tremor. */
      seed: number;
    }
  | {
      property: ExpressionProperty;
      type: "loop";
      enabled: boolean;
      /** Duração do ciclo em ms (ida+volta quando pingpong). */
      periodMs: number;
      /** Valor absoluto inicial da propriedade. */
      from: number;
      /** Valor absoluto final da propriedade. */
      to: number;
      easing: KeyframeEasing;
      pingpong: boolean;
    }
  | {
      property: ExpressionProperty;
      type: "pulse-audio";
      enabled: boolean;
      /** Id do clipe na timeline (preferido: desambigua repetições). */
      audioClipId?: string;
      /** Nome do asset; vale o primeiro clipe dele na timeline. */
      assetName?: string;
      /** Intensidade do pulso (ver cabeçalho). */
      amount: number;
      /** Suavização do envelope, 0..1. */
      smoothing: number;
    }
  | {
      property: "x" | "y";
      type: "drift";
      enabled: boolean;
      /** Velocidade horizontal, % do canvas por segundo. */
      vx: number;
      /** Velocidade vertical, % do canvas por segundo. */
      vy: number;
    };

export type LayerExpressionType = LayerExpression["type"];

export const LAYER_EXPRESSION_TYPES: LayerExpressionType[] = [
  "wiggle", "loop", "pulse-audio", "drift",
];

export const LAYER_EXPRESSION_LABELS: Record<LayerExpressionType, string> = {
  "wiggle": "Tremor suave (wiggle)",
  "loop": "Vai e volta (loop)",
  "pulse-audio": "Pulso com o áudio",
  "drift": "Deriva constante (drift)",
};

/** Teto de expressões por camada (protege persistência/grafo do FFmpeg). */
export const MAX_EXPRESSIONS_PER_LAYER = 12;

/** Passo do envelope de áudio (ms por amostra RMS). */
export const AUDIO_ENVELOPE_STEP_MS = 50;

/**
 * Teto de amostras do envelope que viaja no payload de export (expressão
 * FFmpeg linear por trechos). 600 amostras = 30 s de camada a 50 ms;
 * camadas mais longas reduzem a resolução do envelope só no export.
 */
export const MAX_EXPORT_ENVELOPE_SAMPLES = 600;

export const EXPRESSION_RANGES = {
  freqHz: { min: 0, max: 20 },
  periodMs: { min: 50, max: 60000 },
  smoothing: { min: 0, max: 1 },
  velocity: { min: -100, max: 100 },
  seed: { min: 0, max: 999999 },
} as const;

/** Amplitude/amount máximos por propriedade (normalize/ops clampam). */
const AMPLITUDE_MAX: Record<ExpressionProperty, number> = {
  x: 100, y: 100, scale: 5, rotation: 360, opacity: 1,
};
const AMOUNT_MAX: Record<ExpressionProperty, number> = {
  x: 100, y: 100, scale: 5, rotation: 360, opacity: 5,
};

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function clampRange(
  value: number,
  range: { min: number; max: number },
  fallback: number,
): number {
  return clamp(value, range.min, range.max, fallback);
}

function isProperty(value: unknown): value is ExpressionProperty {
  return value === "x" || value === "y" || value === "scale"
    || value === "rotation" || value === "opacity";
}

/** Expressão nova com defaults visíveis (o que o botão "Adicionar" cria). */
export function createLayerExpression(
  type: LayerExpressionType,
  property: ExpressionProperty = "scale",
): LayerExpression {
  switch (type) {
    case "wiggle":
      return {
        property, type, enabled: true, freqHz: 1.8,
        amplitude: property === "scale" ? 0.04
          : property === "opacity" ? 0.15
          : property === "rotation" ? 3 : 1.2,
        seed: Math.floor(Math.random() * 100000),
      };
    case "loop": {
      const [from, to] = property === "scale" ? [0.95, 1.05]
        : property === "opacity" ? [0.6, 1]
        : property === "rotation" ? [-4, 4]
        : property === "x" ? [46, 54] : [48, 52];
      return {
        property, type, enabled: true, periodMs: 1400, from, to,
        easing: "easeInOut", pingpong: true,
      };
    }
    case "pulse-audio":
      return {
        property, type, enabled: true,
        amount: property === "scale" ? 0.25
          : property === "opacity" ? 0.4
          : property === "rotation" ? 5 : 3,
        smoothing: 0.5,
      };
    case "drift":
      return {
        property: property === "y" ? "y" : "x", type, enabled: true,
        vx: property === "y" ? 0 : 2,
        vy: property === "y" ? 2 : 0,
      };
  }
}

function normalizeOne(raw: Record<string, unknown>): LayerExpression | null {
  if (!isProperty(raw.property)) return null;
  const property = raw.property;
  const enabled = raw.enabled !== false;
  switch (raw.type) {
    case "wiggle":
      return {
        property, type: "wiggle", enabled,
        freqHz: clampRange(Number(raw.freqHz), EXPRESSION_RANGES.freqHz, 1.8),
        amplitude: clamp(
          Number(raw.amplitude), -AMPLITUDE_MAX[property], AMPLITUDE_MAX[property],
          property === "scale" ? 0.04
            : property === "opacity" ? 0.15
            : property === "rotation" ? 3 : 1.2,
        ),
        seed: Math.round(clampRange(Number(raw.seed), EXPRESSION_RANGES.seed, 7)),
      };
    case "loop": {
      const range = KEYFRAME_VALUE_RANGES[property];
      const defaults = createLayerExpression("loop", property) as
        Extract<LayerExpression, { type: "loop" }>;
      return {
        property, type: "loop", enabled,
        periodMs: Math.round(clampRange(Number(raw.periodMs), EXPRESSION_RANGES.periodMs, 1400)),
        from: clamp(Number(raw.from), range.min, range.max, defaults.from),
        to: clamp(Number(raw.to), range.min, range.max, defaults.to),
        easing: KEYFRAME_EASINGS.includes(raw.easing as KeyframeEasing)
          ? raw.easing as KeyframeEasing
          : "easeInOut",
        pingpong: raw.pingpong !== false,
      };
    }
    case "pulse-audio": {
      const audioClipId = typeof raw.audioClipId === "string" && raw.audioClipId
        ? raw.audioClipId.slice(0, 200) : undefined;
      const assetName = typeof raw.assetName === "string" && raw.assetName
        ? raw.assetName.slice(0, 300) : undefined;
      if (!audioClipId && !assetName) return null;
      return {
        property, type: "pulse-audio", enabled, audioClipId, assetName,
        amount: clamp(
          Number(raw.amount), -AMOUNT_MAX[property], AMOUNT_MAX[property], 0.25,
        ),
        smoothing: clampRange(Number(raw.smoothing), EXPRESSION_RANGES.smoothing, 0.5),
      };
    }
    case "drift": {
      if (property !== "x" && property !== "y") return null;
      return {
        property, type: "drift", enabled,
        vx: clampRange(Number(raw.vx), EXPRESSION_RANGES.velocity, 0),
        vy: clampRange(Number(raw.vy), EXPRESSION_RANGES.velocity, 0),
      };
    }
    default:
      return null;
  }
}

/**
 * Normaliza expressões persistidas: tipos/propriedades desconhecidos e
 * pulse sem fonte de áudio são descartados, números clampados. Devolve
 * `undefined` quando não sobra expressão (campo ausente = sem
 * expressões, como keyframes/efeitos).
 */
export function normalizeExpressions(raw: unknown): LayerExpression[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const expressions: LayerExpression[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const expression = normalizeOne(item as Record<string, unknown>);
    if (expression) expressions.push(expression);
    if (expressions.length >= MAX_EXPRESSIONS_PER_LAYER) break;
  }
  return expressions.length ? expressions : undefined;
}

export function hasEnabledExpressions(
  expressions: LayerExpression[] | undefined,
  property?: ExpressionProperty,
): boolean {
  return !!expressions?.some(expression =>
    expression.enabled && (property === undefined || expression.property === property));
}

/** Resumo para o ai-edit-state.json: a lista normalizada (ou ausente). */
export function summarizeExpressions(
  expressions: LayerExpression[] | undefined,
): LayerExpression[] | undefined {
  return normalizeExpressions(expressions);
}

/**
 * Validação estrita das ops da IA (`set_expressions`): estrutura errada
 * vira erro legível e nada aplica (diferente do normalize da
 * persistência, que descarta em silêncio). Valores fora da faixa são
 * clampados, como nos keyframes.
 */
export function validateExpressions(
  raw: unknown,
): { expressions: LayerExpression[] } | { error: string } {
  if (!Array.isArray(raw)) {
    return { error: "\"expressions\" precisa ser um array (use [] ou clear_expressions para limpar)." };
  }
  if (raw.length > MAX_EXPRESSIONS_PER_LAYER) {
    return { error: `no máximo ${MAX_EXPRESSIONS_PER_LAYER} expressões por camada.` };
  }
  const expressions: LayerExpression[] = [];
  for (const [index, item] of raw.entries()) {
    const label = `expressão ${index + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: `${label} inválida (esperado { property, type, ... }).` };
    }
    const record = item as Record<string, unknown>;
    if (!isProperty(record.property)) {
      return { error: `${label}: "property" inválida (use x|y|scale|rotation|opacity).` };
    }
    if (!LAYER_EXPRESSION_TYPES.includes(record.type as LayerExpressionType)) {
      return { error: `${label}: "type" desconhecido "${String(record.type)}" (use ${LAYER_EXPRESSION_TYPES.join("|")}).` };
    }
    const numeric = (field: string): number | null =>
      typeof record[field] === "number" && Number.isFinite(record[field])
        ? record[field] as number
        : null;
    const required: Record<LayerExpressionType, string[]> = {
      "wiggle": ["freqHz", "amplitude"],
      "loop": ["periodMs", "from", "to"],
      "pulse-audio": ["amount"],
      "drift": [],
    };
    for (const field of required[record.type as LayerExpressionType]) {
      if (numeric(field) === null) {
        return { error: `${label} (${String(record.type)}): falta "${field}" numérico.` };
      }
    }
    if (record.type === "loop" && record.easing !== undefined
      && !KEYFRAME_EASINGS.includes(record.easing as KeyframeEasing)) {
      return { error: `${label} (loop): easing "${String(record.easing)}" desconhecido (use ${KEYFRAME_EASINGS.join("|")}).` };
    }
    if (record.type === "pulse-audio"
      && !(typeof record.audioClipId === "string" && record.audioClipId)
      && !(typeof record.assetName === "string" && record.assetName)) {
      return { error: `${label} (pulse-audio): informe "audioClipId" (id do clipe) ou "assetName" (nome do arquivo de áudio).` };
    }
    if (record.type === "drift") {
      if (record.property !== "x" && record.property !== "y") {
        return { error: `${label} (drift): só vale para "property" x ou y (velocidade em %/s).` };
      }
      if (numeric("vx") === null && numeric("vy") === null) {
        return { error: `${label} (drift): informe "vx" e/ou "vy" (% do canvas por segundo).` };
      }
    }
    const normalized = normalizeOne(record);
    if (!normalized) return { error: `${label} inválida.` };
    expressions.push(normalized);
  }
  return { expressions };
}

/* ------------------------------------------------------------------ */
/* Envelope de áudio (pulse-audio)                                    */
/* ------------------------------------------------------------------ */

/**
 * Envelope de amplitude amostrado: `values[i]` é a amplitude normalizada
 * (0..1) no tempo `i * stepMs` da coordenada do envelope (tempo de
 * FONTE do arquivo de áudio). `offsetMs` desloca a amostragem: o valor
 * no tempo relativo da camada `t` é o do envelope em `t + offsetMs`
 * (o resolvedor em audio-envelope.ts monta o offset a partir do clipe:
 * sourceStart + início da camada − início do clipe). Fora de
 * [`validFromMs`, `validToMs`] (trecho do arquivo que está na timeline)
 * o envelope vale 0. `gain` escala o resultado (volume do clipe).
 */
export type AudioEnvelope = {
  stepMs: number;
  values: number[];
  offsetMs?: number;
  validFromMs?: number;
  validToMs?: number;
  gain?: number;
};

/** Raio da média móvel do smoothing (amostras): 0..1 -> 0..3. */
export function envelopeSmoothingRadius(smoothing: number): number {
  return Math.round(clamp(smoothing, 0, 1, 0) * 3);
}

/**
 * Grade do envelope já suavizada (média móvel discreta). Preview e
 * export usam exatamente esta grade — o export recebe os valores
 * suavizados e interpola linearmente entre amostras, como aqui.
 */
export function smoothedEnvelopeValues(
  values: number[],
  smoothing: number,
): number[] {
  const radius = envelopeSmoothingRadius(smoothing);
  if (radius <= 0) return values;
  return values.map((_, index) => {
    let sum = 0;
    let count = 0;
    for (let i = Math.max(0, index - radius); i <= Math.min(values.length - 1, index + radius); i += 1) {
      sum += values[i];
      count += 1;
    }
    return count ? sum / count : 0;
  });
}

/**
 * Amplitude do envelope no tempo RELATIVO da camada (interpolação linear
 * entre amostras de 50 ms sobre a grade suavizada). Sem envelope ou
 * fora do trecho válido = 0.
 */
export function sampleAudioEnvelope(
  envelope: AudioEnvelope | undefined,
  timeMs: number,
  smoothing = 0,
): number {
  if (!envelope || !envelope.values.length) return 0;
  const envelopeMs = timeMs + (envelope.offsetMs ?? 0);
  if (envelope.validFromMs !== undefined && envelopeMs < envelope.validFromMs) return 0;
  if (envelope.validToMs !== undefined && envelopeMs > envelope.validToMs) return 0;
  const stepMs = envelope.stepMs > 0 ? envelope.stepMs : AUDIO_ENVELOPE_STEP_MS;
  const values = smoothedEnvelopeValues(envelope.values, smoothing);
  const position = envelopeMs / stepMs;
  if (position <= 0) return clamp01(values[0] * (envelope.gain ?? 1));
  if (position >= values.length - 1) {
    return clamp01(values[values.length - 1] * (envelope.gain ?? 1));
  }
  const index = Math.floor(position);
  const fraction = position - index;
  const value = values[index] + (values[index + 1] - values[index]) * fraction;
  return clamp01(value * (envelope.gain ?? 1));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/**
 * Envelope pronto para o payload de export: recorta a janela que a
 * camada enxerga ([windowStartMs, windowEndMs] relativos ao início da
 * camada dona da expressão), aplica smoothing+gain nos valores e
 * devolve offset/validade na mesma coordenada — o Rust só interpola.
 * Acima de MAX_EXPORT_ENVELOPE_SAMPLES amostras, reduz a resolução
 * (passo maior) para a expressão FFmpeg não explodir.
 */
export function sliceEnvelopeForExport(
  envelope: AudioEnvelope,
  windowStartMs: number,
  windowEndMs: number,
  smoothing: number,
): AudioEnvelope {
  const stepMs = envelope.stepMs > 0 ? envelope.stepMs : AUDIO_ENVELOPE_STEP_MS;
  const offsetMs = envelope.offsetMs ?? 0;
  const smoothed = smoothedEnvelopeValues(envelope.values, smoothing)
    .map(value => clamp01(value * (envelope.gain ?? 1)));
  // Índices da grade que cobrem a janela, com 1 amostra de margem.
  const firstIndex = Math.max(0, Math.floor((windowStartMs + offsetMs) / stepMs) - 1);
  const lastIndex = Math.min(
    smoothed.length - 1,
    Math.ceil((windowEndMs + offsetMs) / stepMs) + 1,
  );
  let values = smoothed.slice(firstIndex, lastIndex + 1);
  let exportStepMs = stepMs;
  let exportOffsetMs = offsetMs - firstIndex * stepMs;
  if (values.length > MAX_EXPORT_ENVELOPE_SAMPLES) {
    const stride = Math.ceil(values.length / MAX_EXPORT_ENVELOPE_SAMPLES);
    const reduced: number[] = [];
    for (let i = 0; i < values.length; i += stride) reduced.push(values[i]);
    if (reduced[reduced.length - 1] !== values[values.length - 1]) {
      reduced.push(values[values.length - 1]);
    }
    values = reduced;
    exportStepMs = stepMs * stride;
  }
  return {
    stepMs: exportStepMs,
    values: values.map(value => Math.round(value * 10000) / 10000),
    offsetMs: exportOffsetMs,
    // A coordenada do envelope recortado começa em firstIndex*stepMs da
    // original: a validade desloca junto com o offset.
    validFromMs: envelope.validFromMs === undefined
      ? undefined
      : envelope.validFromMs - firstIndex * stepMs,
    validToMs: envelope.validToMs === undefined
      ? undefined
      : envelope.validToMs - firstIndex * stepMs,
  };
}

/* ------------------------------------------------------------------ */
/* Amostragem (função pura do tempo relativo da camada)               */
/* ------------------------------------------------------------------ */

/**
 * Fase do i-ésimo seno do wiggle a partir da seed. Aritmética inteira
 * exata em f64 (seed <= 999999) — o Rust reproduz com u64 e chega ao
 * mesmo double.
 */
export function wigglePhase(seed: number, index: number): number {
  const hashed = (Math.round(seed) * 2654435761 + index * 2246822519) % 6283185;
  return hashed / 1000000;
}

/**
 * Ruído suave do wiggle em [-1, 1]: soma de 3 senos (fundamental +
 * harmônicos não inteiros p/ não repetir óbvio), normalizada por 1.75.
 * Determinístico: mesmo (seed, freqHz, timeMs) = mesmo valor, sempre.
 */
export function wiggleNoise(seed: number, freqHz: number, timeMs: number): number {
  const t = timeMs / 1000;
  const base = 2 * Math.PI * freqHz * t;
  const value = Math.sin(base + wigglePhase(seed, 0))
    + 0.5 * Math.sin(base * 2.17 + wigglePhase(seed, 1))
    + 0.25 * Math.sin(base * 4.31 + wigglePhase(seed, 2));
  return value / 1.75;
}

/** Progresso 0..1 do loop no tempo (pingpong = triângulo ida+volta). */
export function loopProgress(
  periodMs: number,
  pingpong: boolean,
  easing: KeyframeEasing,
  timeMs: number,
): number {
  const period = Math.max(1, periodMs);
  const phase = (((timeMs % period) + period) % period) / period;
  const triangle = pingpong
    ? (phase < 0.5 ? phase * 2 : 2 - 2 * phase)
    : phase;
  return keyframeEasingValue(easing, triangle);
}

/**
 * Valor da propriedade com UMA expressão aplicada sobre `baseValue`
 * (valor depois dos keyframes) no tempo RELATIVO ao início da camada.
 * Expressão desligada devolve a base intacta. `audioEnvelope` só é
 * usado pelo pulse-audio (sem envelope, pulso = 0).
 */
export function sampleExpression(
  expression: LayerExpression,
  timeMs: number,
  baseValue: number,
  audioEnvelope?: AudioEnvelope,
): number {
  if (!expression.enabled) return baseValue;
  switch (expression.type) {
    case "wiggle":
      return baseValue
        + expression.amplitude * wiggleNoise(expression.seed, expression.freqHz, timeMs);
    case "loop": {
      const progress = loopProgress(
        expression.periodMs, expression.pingpong, expression.easing, timeMs,
      );
      return expression.from + (expression.to - expression.from) * progress;
    }
    case "pulse-audio": {
      const amplitude = sampleAudioEnvelope(
        audioEnvelope, timeMs, expression.smoothing,
      );
      return expression.property === "scale" || expression.property === "opacity"
        ? baseValue * (1 + expression.amount * amplitude)
        : baseValue + expression.amount * amplitude;
    }
    case "drift": {
      const velocity = expression.property === "y" ? expression.vy : expression.vx;
      return baseValue + velocity * timeMs / 1000;
    }
  }
}

export type ExpressionValues = Record<ExpressionProperty, number>;

/** Resolve o envelope de um pulse-audio (preview/export montam o seu). */
export type ExpressionEnvelopeResolver = (
  expression: Extract<LayerExpression, { type: "pulse-audio" }>,
) => AudioEnvelope | undefined;

/**
 * Aplica a lista inteira (na ordem) sobre os valores pós-keyframes
 * {x, y, scale, rotation, opacity} no tempo relativo da camada.
 * Escala/opacidade finais são clampadas (>= 0 / 0..1), como nos
 * keyframes; posição/rotação podem sair do canvas (drift).
 */
export function applyExpressions(
  values: ExpressionValues,
  expressions: LayerExpression[] | undefined,
  timeMs: number,
  envelopeFor?: ExpressionEnvelopeResolver,
): ExpressionValues {
  if (!hasEnabledExpressions(expressions)) return values;
  const next = { ...values };
  for (const expression of expressions ?? []) {
    if (!expression.enabled) continue;
    const envelope = expression.type === "pulse-audio"
      ? envelopeFor?.(expression)
      : undefined;
    next[expression.property] = sampleExpression(
      expression, timeMs, next[expression.property], envelope,
    );
  }
  next.scale = Math.max(0, next.scale);
  next.opacity = clamp01(next.opacity);
  return next;
}
