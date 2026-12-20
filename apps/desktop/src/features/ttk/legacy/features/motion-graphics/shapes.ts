/**
 * Shape layers vetoriais + Trim Paths (estilo After Effects), item 3 da fila
 * "Nova Generator rumo ao After Effects".
 *
 * Decisão de modelo (a menos invasiva): NÃO há kind novo. O elemento
 * `kind: "shape"` ganha um campo OPCIONAL `vector`; sem ele, a forma legada
 * preenchida (retângulo/círculo/linha/seta sólidos) renderiza exatamente
 * como antes. Com ele, a mesma forma vira um TRAÇO desenhável:
 *
 *   "vector": {
 *     "strokeColor": "#65a30d", "strokeWidth": 12,
 *     "fillEnabled": false, "fillColor": "#65a30d", "fillOpacity": 0.25,
 *     "cornerRadius": 28, "curve": 16,
 *     "arrowHead": false, "arrowHeadSize": 44, "roundCap": true,
 *     "direction": "forward",
 *     "trimStart": 0, "trimEnd": 1,
 *     "trimFromStart": 0, "trimFromEnd": 0,
 *     "trimDelayMs": 0, "trimDurationMs": 700, "trimEasing": "easeOut"
 *   }
 *
 * Formas (`element.shape`): `line` (reta, seta opcional via arrowHead),
 * `underline` (sublinhado: reta com leve curva para baixo, `curve` px de
 * flecha no meio), `circle` (elipse quando width != height),
 * `rounded-rect` (cantos `cornerRadius`) e `arrow` (legado sólido; com
 * `vector` vira linha + ponta de seta). Preenchimento só vale nas formas
 * fechadas (circle/rounded-rect); ponta de seta só nas abertas
 * (line/underline/arrow) — o normalize desliga o que não se aplica.
 *
 * Convenções (preview, exportação FFmpeg e ops da IA):
 * - `width`/`height` do elemento são a caixa do desenho INCLUINDO o traço:
 *   o caminho é insetado de strokeWidth/2, então o traço nunca vaza da
 *   caixa (a ponta da seta pode vazar na perpendicular; preview usa
 *   overflow visível e o export reserva padding).
 * - Trim Paths: só o trecho [trimStart, trimEnd] do comprimento do caminho
 *   aparece (0..1). Com `trimDurationMs > 0`, start/end animam de
 *   trimFromStart/trimFromEnd até trimStart/trimEnd ao longo de
 *   trimDurationMs (após trimDelayMs), tempos RELATIVOS ao startMs do
 *   elemento, com o easing de keyframes.ts. O padrão from 0/0 -> 0/1 é o
 *   "desenhar" clássico. trimStart <= trimEnd sempre (sem wrap do AE; o
 *   normalize ordena o par). easeOutBack pode passar de 1 no meio: os
 *   valores são clampados em 0..1.
 * - `direction: "reverse"` mede o trim a partir da outra ponta (linha
 *   desenha da direita para a esquerda; formas fechadas, anti-horário).
 *   Formas fechadas começam no topo (elipse) / início da aresta superior
 *   (retângulo), sentido horário no forward.
 * - Preenchimento é independente do trim (como no AE): aparece inteiro,
 *   com fillOpacity, mesmo enquanto o traço ainda desenha.
 * - A ponta da seta fica na borda dianteira do trecho visível e cresce
 *   junto com ele no começo do desenho.
 *
 * Este módulo é puro (sem React/Tauri): geometria/comprimento do caminho,
 * dasharray/dashoffset do SVG do preview e o trim como função do tempo.
 * A exportação espelha a MESMA geometria em expressões `geq` em
 * `ttk/commands/export/shapes.rs` (distância ao caminho + posição de arco
 * s(X,Y) + janela de trim em função de T) — mudar uma regra aqui exige
 * mudar lá (e vice-versa).
 *
 * Divergências preview x export inevitáveis:
 * - Elipse: o preview corta pelo comprimento de arco real (dash do SVG);
 *   o export parametriza pelo ângulo (exato no círculo, levemente
 *   adiantado/atrasado nos trechos mais curvos da elipse).
 * - Sublinhado: o export mede s proporcional a X e a distância vertical à
 *   curva (a curva é leve, o erro é subpixel na prática).
 * - Ponta arredondada: o preview usa linecap redondo exato; o export
 *   estende a janela de s de strokeWidth/2 para cada lado (a tampa segue
 *   a curvatura do caminho — visualmente equivalente).
 */

import { keyframeEasingValue, KEYFRAME_EASINGS } from "./keyframes";
import type { KeyframeEasing } from "./keyframes";
import type { MotionElementShape } from "./elements";

export type VectorShapeDirection = "forward" | "reverse";

export type VectorShapeSpec = {
  /** Cor do traço (#rrggbb). */
  strokeColor: string;
  /** Espessura do traço, px do canvas 1080x1920. */
  strokeWidth: number;
  /** Preenchimento (só circle/rounded-rect). */
  fillEnabled: boolean;
  fillColor: string;
  /** 0..1 */
  fillOpacity: number;
  /** Raio dos cantos do rounded-rect, px. */
  cornerRadius: number;
  /** Flecha da curva do underline no meio, px (0 = reto). */
  curve: number;
  /** Ponta de seta na borda dianteira (só line/underline/arrow). */
  arrowHead: boolean;
  /** Comprimento da ponta de seta, px. */
  arrowHeadSize: number;
  /** Ponta do traço arredondada (false = reta). */
  roundCap: boolean;
  direction: VectorShapeDirection;
  /** Trecho visível final/estático, 0..1 do comprimento. */
  trimStart: number;
  trimEnd: number;
  /** Trecho inicial da animação de trim (trimDurationMs > 0). */
  trimFromStart: number;
  trimFromEnd: number;
  /** Atraso e duração da animação de trim, ms relativos ao startMs. */
  trimDelayMs: number;
  /** 0 = trim estático (sem animação). */
  trimDurationMs: number;
  trimEasing: KeyframeEasing;
};

export const VECTOR_DIRECTION_LABELS: Record<VectorShapeDirection, string> = {
  forward: "Normal (esquerda → direita / horário)",
  reverse: "Invertida (direita → esquerda / anti-horário)",
};

export function isClosedVectorShape(shape: MotionElementShape): boolean {
  return shape === "circle" || shape === "rounded-rect";
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

/** Spec padrão ao ligar o modo vetorial (trim estático, caminho inteiro). */
export function defaultVectorShape(
  shape: MotionElementShape,
  fallbackColor = "#65d6c0",
): VectorShapeSpec {
  return {
    strokeColor: safeColor(fallbackColor, "#65d6c0"),
    strokeWidth: 12,
    fillEnabled: false,
    fillColor: safeColor(fallbackColor, "#65d6c0"),
    fillOpacity: 0.25,
    cornerRadius: 28,
    curve: shape === "underline" ? 16 : 0,
    arrowHead: shape === "arrow",
    arrowHeadSize: 44,
    roundCap: true,
    direction: "forward",
    trimStart: 0,
    trimEnd: 1,
    trimFromStart: 0,
    trimFromEnd: 0,
    trimDelayMs: 0,
    trimDurationMs: 0,
    trimEasing: "easeOut",
  };
}

/**
 * Normaliza um spec cru (persistência/ops/UI): clampa tudo, desliga
 * preenchimento em forma aberta e ponta de seta em forma fechada, ordena
 * os pares de trim. Entrada que não é objeto -> undefined (forma legada).
 */
export function normalizeVectorShape(
  raw: unknown,
  shape: MotionElementShape,
  fallbackColor = "#65d6c0",
): VectorShapeSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const defaults = defaultVectorShape(shape, fallbackColor);
  const num = (field: keyof VectorShapeSpec, min: number, max: number) =>
    clamp(Number(record[field]), min, max, defaults[field] as number);
  const trimStart = num("trimStart", 0, 1);
  const trimEnd = num("trimEnd", 0, 1);
  const trimFromStart = num("trimFromStart", 0, 1);
  const trimFromEnd = num("trimFromEnd", 0, 1);
  const closed = isClosedVectorShape(shape);
  return {
    strokeColor: safeColor(record.strokeColor, defaults.strokeColor),
    strokeWidth: num("strokeWidth", 1, 120),
    fillEnabled: closed && record.fillEnabled === true,
    fillColor: safeColor(record.fillColor, defaults.fillColor),
    fillOpacity: num("fillOpacity", 0, 1),
    cornerRadius: num("cornerRadius", 0, 600),
    curve: num("curve", 0, 400),
    arrowHead: !closed && (record.arrowHead === true || shape === "arrow"),
    arrowHeadSize: num("arrowHeadSize", 8, 240),
    roundCap: record.roundCap !== false,
    direction: record.direction === "reverse" ? "reverse" : "forward",
    trimStart: Math.min(trimStart, trimEnd),
    trimEnd: Math.max(trimStart, trimEnd),
    trimFromStart: Math.min(trimFromStart, trimFromEnd),
    trimFromEnd: Math.max(trimFromStart, trimFromEnd),
    trimDelayMs: Math.round(num("trimDelayMs", 0, 60000)),
    trimDurationMs: Math.round(num("trimDurationMs", 0, 60000)),
    trimEasing: KEYFRAME_EASINGS.includes(record.trimEasing as KeyframeEasing)
      ? record.trimEasing as KeyframeEasing
      : defaults.trimEasing,
  };
}

/** Resumo para o ai-edit-state.json (spec normalizado ou undefined). */
export function summarizeVectorShape(
  vector: VectorShapeSpec | undefined,
  shape: MotionElementShape,
): VectorShapeSpec | undefined {
  return normalizeVectorShape(vector, shape);
}

// ---------------------------------------------------------------------------
// Geometria do caminho (coordenadas locais da caixa width x height)
// ---------------------------------------------------------------------------

export type VectorGeometry = {
  /** Inset do caminho a partir da borda da caixa (= strokeWidth/2). */
  inset: number;
  /** Comprimento total do caminho, px. */
  length: number;
  /** Raio de canto efetivo (rounded-rect) / flecha efetiva (underline). */
  cornerRadius: number;
  curve: number;
  /** Raios da elipse (circle). */
  rx: number;
  ry: number;
};

export function vectorGeometry(
  shape: MotionElementShape,
  spec: VectorShapeSpec,
  width: number,
  height: number,
): VectorGeometry {
  const w = Math.max(2, width);
  const h = Math.max(2, height);
  const inset = Math.min(spec.strokeWidth / 2, w / 2, h / 2);
  const innerW = Math.max(1, w - inset * 2);
  const innerH = Math.max(1, h - inset * 2);
  const cornerRadius = Math.min(spec.cornerRadius, innerW / 2, innerH / 2);
  const curve = Math.min(spec.curve, Math.max(0, h - spec.strokeWidth));
  const rx = Math.max(0.5, innerW / 2);
  const ry = Math.max(0.5, innerH / 2);
  let length: number;
  switch (shape) {
    case "circle": {
      // Ramanujan II — precisão bem abaixo de 1px nas elipses do editor.
      const a = rx;
      const b = ry;
      const hR = Math.pow((a - b) / (a + b), 2);
      length = Math.PI * (a + b) * (1 + (3 * hR) / (10 + Math.sqrt(4 - 3 * hR)));
      break;
    }
    case "rounded-rect":
      length = 2 * (innerW + innerH) - 8 * cornerRadius + 2 * Math.PI * cornerRadius;
      break;
    case "underline": {
      // Bezier quadrática com controle centrado: dx/du é constante
      // (innerW) e y(u) = y0 + 4*curve*u*(1-u); integra numericamente.
      const steps = 64;
      let sum = 0;
      for (let i = 0; i <= steps; i += 1) {
        const u = i / steps;
        const dy = 4 * curve * (1 - 2 * u);
        const weight = i === 0 || i === steps ? 1 : i % 2 === 1 ? 4 : 2;
        sum += weight * Math.hypot(innerW, dy);
      }
      length = sum / (3 * steps);
      break;
    }
    default: // line | arrow
      length = innerW;
  }
  return { inset, length: Math.max(1, length), cornerRadius, curve, rx, ry };
}

const fmt = (value: number) => Math.round(value * 100) / 100;

/** Atributo `d` do caminho SVG (forward; o reverse entra via dash). */
export function vectorPathD(
  shape: MotionElementShape,
  spec: VectorShapeSpec,
  width: number,
  height: number,
): string {
  const w = Math.max(2, width);
  const h = Math.max(2, height);
  const geo = vectorGeometry(shape, spec, w, h);
  const i = geo.inset;
  switch (shape) {
    case "circle": {
      const cx = w / 2;
      const cy = h / 2;
      // Começa no topo, sentido horário (y para baixo): dois arcos.
      return `M ${fmt(cx)} ${fmt(cy - geo.ry)} A ${fmt(geo.rx)} ${fmt(geo.ry)} 0 1 1 ${fmt(cx)} ${fmt(cy + geo.ry)} A ${fmt(geo.rx)} ${fmt(geo.ry)} 0 1 1 ${fmt(cx)} ${fmt(cy - geo.ry)} Z`;
    }
    case "rounded-rect": {
      const r = geo.cornerRadius;
      const x1 = w - i;
      const y1 = h - i;
      return [
        `M ${fmt(i + r)} ${fmt(i)}`,
        `L ${fmt(x1 - r)} ${fmt(i)} A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1)} ${fmt(i + r)}`,
        `L ${fmt(x1)} ${fmt(y1 - r)} A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1 - r)} ${fmt(y1)}`,
        `L ${fmt(i + r)} ${fmt(y1)} A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(i)} ${fmt(y1 - r)}`,
        `L ${fmt(i)} ${fmt(i + r)} A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(i + r)} ${fmt(i)} Z`,
      ].join(" ");
    }
    case "underline": {
      const y0 = h / 2 - geo.curve / 2;
      return `M ${fmt(i)} ${fmt(y0)} Q ${fmt(w / 2)} ${fmt(y0 + 2 * geo.curve)} ${fmt(w - i)} ${fmt(y0)}`;
    }
    default: // line | arrow
      return `M ${fmt(i)} ${fmt(h / 2)} L ${fmt(w - i)} ${fmt(h / 2)}`;
  }
}

/**
 * Ponto do caminho (forward) na fração `frac` do comprimento.
 * Exato em line/rounded-rect; na elipse parametriza pelo ângulo e no
 * underline pelo parâmetro da Bezier (aproximações documentadas no topo —
 * o uso real é a ponta da seta nas formas abertas).
 */
export function vectorPointAt(
  shape: MotionElementShape,
  spec: VectorShapeSpec,
  width: number,
  height: number,
  frac: number,
): { x: number; y: number } {
  const w = Math.max(2, width);
  const h = Math.max(2, height);
  const geo = vectorGeometry(shape, spec, w, h);
  const i = geo.inset;
  const f = Math.max(0, Math.min(1, frac));
  switch (shape) {
    case "circle": {
      const angle = -Math.PI / 2 + f * 2 * Math.PI;
      return { x: w / 2 + geo.rx * Math.cos(angle), y: h / 2 + geo.ry * Math.sin(angle) };
    }
    case "rounded-rect": {
      const r = geo.cornerRadius;
      const innerW = Math.max(1, w - i * 2);
      const innerH = Math.max(1, h - i * 2);
      const arc = (Math.PI * r) / 2;
      const segments: Array<{ len: number; at: (s: number) => { x: number; y: number } }> = [
        { len: innerW - 2 * r, at: s => ({ x: i + r + s, y: i }) },
        { len: arc, at: s => { const a = -Math.PI / 2 + (r ? s / r : 0); return { x: w - i - r + r * Math.cos(a), y: i + r + r * Math.sin(a) }; } },
        { len: innerH - 2 * r, at: s => ({ x: w - i, y: i + r + s }) },
        { len: arc, at: s => { const a = r ? s / r : 0; return { x: w - i - r + r * Math.cos(a), y: h - i - r + r * Math.sin(a) }; } },
        { len: innerW - 2 * r, at: s => ({ x: w - i - r - s, y: h - i }) },
        { len: arc, at: s => { const a = Math.PI / 2 + (r ? s / r : 0); return { x: i + r + r * Math.cos(a), y: h - i - r + r * Math.sin(a) }; } },
        { len: innerH - 2 * r, at: s => ({ x: i, y: h - i - r - s }) },
        { len: arc, at: s => { const a = Math.PI + (r ? s / r : 0); return { x: i + r + r * Math.cos(a), y: i + r + r * Math.sin(a) }; } },
      ];
      let remaining = f * geo.length;
      for (const segment of segments) {
        if (remaining <= segment.len) return segment.at(Math.max(0, remaining));
        remaining -= segment.len;
      }
      return segments[0].at(0);
    }
    case "underline": {
      const y0 = h / 2 - geo.curve / 2;
      return {
        x: i + f * Math.max(1, w - i * 2),
        y: y0 + 4 * geo.curve * f * (1 - f),
      };
    }
    default:
      return { x: i + f * Math.max(1, w - i * 2), y: h / 2 };
  }
}

// ---------------------------------------------------------------------------
// Trim como função do tempo
// ---------------------------------------------------------------------------

export type TrimState = {
  /** Trecho visível 0..1 (já com easing/clamp). */
  start: number;
  end: number;
  /** Progresso eased da animação (1 = estático ou terminada). */
  progress: number;
  animated: boolean;
};

/** Trim num instante RELATIVO ao startMs do elemento. */
export function trimAtTime(spec: VectorShapeSpec, relativeMs: number): TrimState {
  if (spec.trimDurationMs <= 0) {
    return { start: spec.trimStart, end: spec.trimEnd, progress: 1, animated: false };
  }
  const raw = Math.max(0, Math.min(1, (relativeMs - spec.trimDelayMs) / spec.trimDurationMs));
  const progress = keyframeEasingValue(spec.trimEasing, raw);
  const lerp = (from: number, to: number) =>
    Math.max(0, Math.min(1, from + (to - from) * progress));
  const start = lerp(spec.trimFromStart, spec.trimStart);
  const end = lerp(spec.trimFromEnd, spec.trimEnd);
  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
    progress,
    animated: true,
  };
}

export type TrimDash = {
  length: number;
  /** Comprimento visível em px (0 = nada desenhado). */
  visibleLength: number;
  /** Intervalo visível em coordenadas forward do caminho, px. */
  fromPx: number;
  toPx: number;
  strokeDasharray: string;
  strokeDashoffset: number;
  trim: TrimState;
};

/**
 * Dash do SVG para o instante: um único segmento visível. No reverse o
 * intervalo [start,end] medido da outra ponta vira [L-end, L-start] nas
 * coordenadas forward do `d`.
 */
export function trimDash(
  shape: MotionElementShape,
  spec: VectorShapeSpec,
  width: number,
  height: number,
  relativeMs: number,
): TrimDash {
  const { length } = vectorGeometry(shape, spec, width, height);
  const trim = trimAtTime(spec, relativeMs);
  const a = trim.start * length;
  const b = trim.end * length;
  const fromPx = spec.direction === "reverse" ? length - b : a;
  const toPx = spec.direction === "reverse" ? length - a : b;
  const visibleLength = Math.max(0, b - a);
  return {
    length,
    visibleLength,
    fromPx,
    toPx,
    strokeDasharray: `${fmt(visibleLength)} ${fmt(length)}`,
    strokeDashoffset: fmt(-fromPx),
    trim,
  };
}

/**
 * Polígono da ponta da seta (3 pontos) na borda dianteira do trecho
 * visível, ou null quando não há seta/trecho. A ponta cresce com o trecho
 * no começo do desenho (escala até 1 quando o trecho passa de ~1.2x o
 * tamanho da ponta).
 */
export function arrowHeadPoints(
  shape: MotionElementShape,
  spec: VectorShapeSpec,
  width: number,
  height: number,
  relativeMs: number,
): Array<{ x: number; y: number }> | null {
  if (!spec.arrowHead || isClosedVectorShape(shape)) return null;
  const dash = trimDash(shape, spec, width, height, relativeMs);
  if (dash.visibleLength <= 0.5) return null;
  const forward = spec.direction === "forward";
  const headFrac = forward ? dash.trim.end : 1 - dash.trim.end;
  const tip = vectorPointAt(shape, spec, width, height, headFrac);
  const eps = 0.01;
  const before = vectorPointAt(shape, spec, width, height, headFrac - eps);
  const after = vectorPointAt(shape, spec, width, height, headFrac + eps);
  let dx = after.x - before.x;
  let dy = after.y - before.y;
  const norm = Math.hypot(dx, dy) || 1;
  dx /= norm;
  dy /= norm;
  if (!forward) { dx = -dx; dy = -dy; }
  const scale = Math.min(1, dash.visibleLength / (spec.arrowHeadSize * 1.2));
  const headLen = spec.arrowHeadSize * scale;
  const headHalf = headLen * 0.42;
  const baseX = tip.x - dx * headLen;
  const baseY = tip.y - dy * headLen;
  return [
    tip,
    { x: baseX - dy * headHalf, y: baseY + dx * headHalf },
    { x: baseX + dy * headHalf, y: baseY - dx * headHalf },
  ];
}
