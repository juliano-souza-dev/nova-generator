/**
 * Efeitos empilháveis por camada (estilo After Effects), item 2 da fila
 * "Nova Generator rumo ao After Effects".
 *
 * Formato persistido (campo `effects` de MotionGraphic / MotionElement /
 * TimelineClip / ImageOverlay): lista ORDENADA de efeitos; a ordem é a de
 * aplicação (o primeiro age sobre a camada, o segundo sobre o resultado…),
 * igual à pilha de efeitos do AE. Exemplo:
 *
 *   "effects": [
 *     { "type": "glow",   "enabled": true, "color": "#65d6c0", "radius": 36, "intensity": 0.9 },
 *     { "type": "shadow", "enabled": true, "dx": 0, "dy": 10, "blur": 24, "color": "#000000", "opacity": 0.55 },
 *     { "type": "mask-ellipse", "enabled": true, "x": 10, "y": 10, "w": 80, "h": 80, "feather": 24 }
 *   ]
 *
 * Convenções (valem para preview, exportação FFmpeg e ops da IA):
 * - `radius`/`blur`/`dx`/`dy`/`width`/`feather` são px do canvas 1080x1920
 *   (o preview escala por previewScale, como fontSize/glowRadius).
 * - Máscara `x`/`y`/`w`/`h` são % da CAIXA da camada (clipe = canvas
 *   inteiro; imagem sobreposta/elemento = largura×altura da camada; texto =
 *   caixa do conteúdo). `feather` suaviza a borda centrado nela (metade
 *   para dentro, metade para fora), igual no preview e no export.
 * - `stroke` (contorno) só existe para texto (camada de texto e elemento
 *   título): no preview vira `-webkit-text-stroke`, no export vira
 *   `borderw`/`bordercolor` do drawtext. Como os dois renderizadores só
 *   têm UM contorno, se a pilha tiver vários `stroke` vale o ÚLTIMO ligado.
 * - Legendas (isCaption), barra de progresso e clipes de áudio não aceitam
 *   efeitos (como keyframes). O glow legado do elemento (glowEnabled/…)
 *   continua existindo e é aplicado ANTES da pilha de efeitos.
 *
 * Este módulo é puro (sem React/Tauri): tipos, defaults, normalize de
 * persistência, validação estrita das ops da IA, conversão para CSS
 * (preview) e para filtros FFmpeg (export). A exportação espelha a
 * conversão FFmpeg em Rust (`ttk/commands/export/effects.rs`) — mudar uma
 * conversão aqui exige mudar lá (e vice-versa).
 *
 * Divergências preview × export inevitáveis (documentadas também em
 * docs/ai-edit.md):
 * - Blur/glow/sombra: CSS `blur(r)` tem desvio ≈ r e `drop-shadow(… r …)`
 *   tem desvio ≈ r/2; o export usa `gblur=sigma=r` no blur e
 *   `sigma=radius/2` (glow) / `sigma=blur/2` (sombra) para casar. Ainda
 *   assim a queda do halo não é idêntica pixel a pixel.
 * - Stroke: o preview centra o contorno no glifo (metade come o
 *   preenchimento); o drawtext desenha o contorno para fora.
 * - Máscara em texto: a caixa do conteúdo é medida pelo DOM no preview e
 *   ESTIMADA (largura média de caractere) no export, então a % pode
 *   deslocar alguns px. Ícone Lucide ancorado não recebe efeitos no export
 *   (no preview recebe, pois está dentro do grupo filtrado).
 * - Seta (shape arrow) com máscara: preview mantém o clip-path da seta e
 *   aplica a máscara via mask-image; export recorta os dois no alfa.
 */

export type LayerEffect =
  | { type: "blur"; enabled: boolean; radius: number }
  | { type: "glow"; enabled: boolean; color: string; radius: number; intensity: number }
  | { type: "shadow"; enabled: boolean; dx: number; dy: number; blur: number; color: string; opacity: number }
  | { type: "stroke"; enabled: boolean; width: number; color: string }
  | { type: "mask-rect"; enabled: boolean; x: number; y: number; w: number; h: number; feather: number }
  | { type: "mask-ellipse"; enabled: boolean; x: number; y: number; w: number; h: number; feather: number };

export type LayerEffectType = LayerEffect["type"];
export type MaskEffect = Extract<LayerEffect, { type: "mask-rect" | "mask-ellipse" }>;

export const LAYER_EFFECT_TYPES: LayerEffectType[] = [
  "blur", "glow", "shadow", "stroke", "mask-rect", "mask-ellipse",
];

export const LAYER_EFFECT_LABELS: Record<LayerEffectType, string> = {
  "blur": "Desfoque (blur)",
  "glow": "Brilho (glow)",
  "shadow": "Sombra",
  "stroke": "Contorno (stroke)",
  "mask-rect": "Máscara retangular",
  "mask-ellipse": "Máscara circular/elíptica",
};

/** Teto de efeitos por camada (protege persistência/grafo do FFmpeg). */
export const MAX_EFFECTS_PER_LAYER = 12;

/** Faixas aceitas por parâmetro (normalize/ops clampam dentro delas). */
export const EFFECT_RANGES = {
  blurRadius: { min: 0, max: 120 },
  glowRadius: { min: 0, max: 120 },
  glowIntensity: { min: 0, max: 1 },
  shadowOffset: { min: -400, max: 400 },
  shadowBlur: { min: 0, max: 120 },
  shadowOpacity: { min: 0, max: 1 },
  strokeWidth: { min: 0, max: 40 },
  maskPercent: { min: -100, max: 200 },
  maskSize: { min: 0, max: 300 },
  maskFeather: { min: 0, max: 200 },
} as const;

function clamp(value: number, range: { min: number; max: number }, fallback: number): number {
  return Number.isFinite(value) ? Math.max(range.min, Math.min(range.max, value)) : fallback;
}

function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

/** Efeito novo com defaults visíveis (o que o botão "Adicionar" cria). */
export function createLayerEffect(type: LayerEffectType): LayerEffect {
  switch (type) {
    case "blur": return { type, enabled: true, radius: 12 };
    case "glow": return { type, enabled: true, color: "#65d6c0", radius: 36, intensity: 0.9 };
    case "shadow": return { type, enabled: true, dx: 0, dy: 10, blur: 24, color: "#000000", opacity: 0.55 };
    case "stroke": return { type, enabled: true, width: 6, color: "#000000" };
    case "mask-rect": return { type, enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 0 };
    case "mask-ellipse": return { type, enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 24 };
  }
}

function normalizeOne(raw: Record<string, unknown>): LayerEffect | null {
  const enabled = raw.enabled !== false;
  switch (raw.type) {
    case "blur":
      return { type: "blur", enabled, radius: clamp(Number(raw.radius), EFFECT_RANGES.blurRadius, 12) };
    case "glow":
      return {
        type: "glow", enabled,
        color: safeColor(raw.color, "#65d6c0"),
        radius: clamp(Number(raw.radius), EFFECT_RANGES.glowRadius, 36),
        intensity: clamp(Number(raw.intensity), EFFECT_RANGES.glowIntensity, 0.9),
      };
    case "shadow":
      return {
        type: "shadow", enabled,
        dx: clamp(Number(raw.dx), EFFECT_RANGES.shadowOffset, 0),
        dy: clamp(Number(raw.dy), EFFECT_RANGES.shadowOffset, 10),
        blur: clamp(Number(raw.blur), EFFECT_RANGES.shadowBlur, 24),
        color: safeColor(raw.color, "#000000"),
        opacity: clamp(Number(raw.opacity), EFFECT_RANGES.shadowOpacity, 0.55),
      };
    case "stroke":
      return {
        type: "stroke", enabled,
        width: clamp(Number(raw.width), EFFECT_RANGES.strokeWidth, 6),
        color: safeColor(raw.color, "#000000"),
      };
    case "mask-rect":
    case "mask-ellipse":
      return {
        type: raw.type, enabled,
        x: clamp(Number(raw.x), EFFECT_RANGES.maskPercent, 10),
        y: clamp(Number(raw.y), EFFECT_RANGES.maskPercent, 10),
        w: clamp(Number(raw.w), EFFECT_RANGES.maskSize, 80),
        h: clamp(Number(raw.h), EFFECT_RANGES.maskSize, 80),
        feather: clamp(Number(raw.feather), EFFECT_RANGES.maskFeather, 0),
      };
    default:
      return null;
  }
}

/**
 * Normaliza efeitos persistidos: tipos desconhecidos/lixo são descartados,
 * números clampados, cores inválidas viram o default do efeito. Devolve
 * `undefined` quando não sobra efeito (campo ausente = sem efeitos, como
 * keyframes), para payloads antigos e novos conviverem.
 */
export function normalizeEffects(raw: unknown): LayerEffect[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const effects: LayerEffect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const effect = normalizeOne(item as Record<string, unknown>);
    if (effect) effects.push(effect);
    if (effects.length >= MAX_EFFECTS_PER_LAYER) break;
  }
  return effects.length ? effects : undefined;
}

export function hasEnabledEffects(effects: LayerEffect[] | undefined): boolean {
  return !!effects?.some(effect => effect.enabled);
}

/** Resumo para o ai-edit-state.json: a pilha normalizada (ou ausente). */
export function summarizeEffects(
  effects: LayerEffect[] | undefined,
): LayerEffect[] | undefined {
  return normalizeEffects(effects);
}

/**
 * Validação ESTRITA para as ops da IA: estrutura errada (tipo desconhecido,
 * parâmetro não numérico, cor fora de #rrggbb, pilha grande demais) vira
 * erro e nada aplica; parâmetro ausente assume o default do efeito e
 * valor fora da faixa é clampado, como na persistência.
 */
export function validateEffects(
  raw: unknown,
): { effects: LayerEffect[] } | { error: string } {
  if (!Array.isArray(raw)) {
    return { error: `"effects" precisa ser um array de efeitos (tipos: ${LAYER_EFFECT_TYPES.join("|")}).` };
  }
  if (raw.length > MAX_EFFECTS_PER_LAYER) {
    return { error: `no máximo ${MAX_EFFECTS_PER_LAYER} efeitos por camada.` };
  }
  const effects: LayerEffect[] = [];
  for (const [index, item] of raw.entries()) {
    const label = `efeito ${index + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { error: `${label} inválido (esperado { "type": "glow", … }).` };
    }
    const record = item as Record<string, unknown>;
    if (!LAYER_EFFECT_TYPES.includes(record.type as LayerEffectType)) {
      return { error: `${label} com "type" desconhecido "${String(record.type)}" (use ${LAYER_EFFECT_TYPES.join("|")}).` };
    }
    if (record.enabled !== undefined && typeof record.enabled !== "boolean") {
      return { error: `${label}: "enabled" precisa ser true ou false.` };
    }
    const numericFields: Record<LayerEffectType, string[]> = {
      "blur": ["radius"],
      "glow": ["radius", "intensity"],
      "shadow": ["dx", "dy", "blur", "opacity"],
      "stroke": ["width"],
      "mask-rect": ["x", "y", "w", "h", "feather"],
      "mask-ellipse": ["x", "y", "w", "h", "feather"],
    };
    for (const field of numericFields[record.type as LayerEffectType]) {
      const value = record[field];
      if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
        return { error: `${label}: "${field}" precisa ser um número.` };
      }
    }
    if (record.color !== undefined
      && (typeof record.color !== "string" || !/^#[0-9a-f]{6}$/i.test(record.color))) {
      return { error: `${label}: "color" precisa ser "#rrggbb".` };
    }
    const defaults = createLayerEffect(record.type as LayerEffectType) as unknown as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...defaults };
    for (const [key, value] of Object.entries(record)) {
      if (value !== undefined) merged[key] = value;
    }
    const effect = normalizeOne(merged);
    if (!effect) return { error: `${label} inválido.` };
    effects.push(effect);
  }
  return { effects };
}

/** Último stroke ligado da pilha (preview/export só têm um contorno). */
export function effectiveStroke(
  effects: LayerEffect[] | undefined,
): Extract<LayerEffect, { type: "stroke" }> | undefined {
  let stroke: Extract<LayerEffect, { type: "stroke" }> | undefined;
  for (const effect of effects ?? []) {
    if (effect.type === "stroke" && effect.enabled && effect.width > 0) stroke = effect;
  }
  return stroke;
}

/**
 * Margem (px do canvas) para glow/sombra não serem cortados pela caixa da
 * fonte no export (elemento/imagem sobreposta). Espelhado em effects.rs.
 */
export function effectsPadding(effects: LayerEffect[] | undefined): number {
  let pad = 0;
  for (const effect of effects ?? []) {
    if (!effect.enabled) continue;
    if (effect.type === "glow") {
      pad = Math.max(pad, Math.ceil(effect.radius * 1.6) + 8);
    } else if (effect.type === "shadow") {
      pad = Math.max(
        pad,
        Math.ceil(Math.abs(effect.dx) + effect.blur * 1.6) + 8,
        Math.ceil(Math.abs(effect.dy) + effect.blur * 1.6) + 8,
      );
    }
  }
  return Math.min(pad, 260);
}

/* ------------------------------ Preview (CSS) ------------------------------ */

export type EffectsCss = {
  filter?: string;
  clipPath?: string;
  maskImage?: string;
  WebkitMaskImage?: string;
  maskComposite?: string;
  WebkitMaskComposite?: string;
  WebkitTextStroke?: string;
};

function rgba(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 0xff, g = (value >> 8) & 0xff, b = value & 0xff;
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

const num = (value: number) => Math.round(value * 100) / 100;

/** Gradientes de uma máscara (para mask-image com intersect). */
function maskGradients(mask: MaskEffect, scale: number): string[] {
  const featherPx = mask.feather * scale;
  const half = featherPx / 2;
  if (mask.type === "mask-ellipse") {
    const cx = mask.x + mask.w / 2, cy = mask.y + mask.h / 2;
    const stop = featherPx > 0
      ? `#000 calc(100% - ${num(half)}px), transparent calc(100% + ${num(half)}px)`
      : "#000 100%, transparent 100%";
    return [`radial-gradient(ellipse ${num(mask.w / 2)}% ${num(mask.h / 2)}% at ${num(cx)}% ${num(cy)}%, ${stop})`];
  }
  const x0 = mask.x, x1 = mask.x + mask.w, y0 = mask.y, y1 = mask.y + mask.h;
  const horizontal = featherPx > 0
    ? `linear-gradient(to right, transparent calc(${num(x0)}% - ${num(half)}px), #000 calc(${num(x0)}% + ${num(half)}px), #000 calc(${num(x1)}% - ${num(half)}px), transparent calc(${num(x1)}% + ${num(half)}px))`
    : `linear-gradient(to right, transparent ${num(x0)}%, #000 ${num(x0)}%, #000 ${num(x1)}%, transparent ${num(x1)}%)`;
  const vertical = featherPx > 0
    ? `linear-gradient(to bottom, transparent calc(${num(y0)}% - ${num(half)}px), #000 calc(${num(y0)}% + ${num(half)}px), #000 calc(${num(y1)}% - ${num(half)}px), transparent calc(${num(y1)}% + ${num(half)}px))`
    : `linear-gradient(to bottom, transparent ${num(y0)}%, #000 ${num(y0)}%, #000 ${num(y1)}%, transparent ${num(y1)}%)`;
  return [horizontal, vertical];
}

/**
 * Converte a pilha para CSS do preview. `scale` = px do editor por px do
 * canvas (previewScale). A ordem da lista `filter` segue a pilha
 * (blur/glow/sombra); máscaras intersectam (clip-path quando é uma só sem
 * feather; mask-image nos demais casos, ou quando `forceMaskImage` —
 * ex.: seta que já usa clip-path). Stroke só quando `allowStroke`.
 */
export function effectsToCss(
  effects: LayerEffect[] | undefined,
  scale = 1,
  options: { allowStroke?: boolean; forceMaskImage?: boolean } = {},
): EffectsCss {
  const css: EffectsCss = {};
  const enabled = (effects ?? []).filter(effect => effect.enabled);
  if (!enabled.length) return css;

  const filters: string[] = [];
  for (const effect of enabled) {
    switch (effect.type) {
      case "blur":
        if (effect.radius > 0) filters.push(`blur(${num(effect.radius * scale)}px)`);
        break;
      case "glow":
        if (effect.radius > 0 && effect.intensity > 0) {
          filters.push(`drop-shadow(0 0 ${num(effect.radius * scale)}px ${rgba(effect.color, effect.intensity)})`);
        }
        break;
      case "shadow":
        if (effect.opacity > 0) {
          filters.push(
            `drop-shadow(${num(effect.dx * scale)}px ${num(effect.dy * scale)}px ${num(effect.blur * scale)}px ${rgba(effect.color, effect.opacity)})`,
          );
        }
        break;
      default:
        break;
    }
  }
  if (filters.length) css.filter = filters.join(" ");

  const masks = enabled.filter(
    (effect): effect is MaskEffect => effect.type === "mask-rect" || effect.type === "mask-ellipse",
  );
  if (masks.length === 1 && masks[0].feather <= 0 && !options.forceMaskImage) {
    const mask = masks[0];
    css.clipPath = mask.type === "mask-rect"
      ? `inset(${num(mask.y)}% ${num(100 - mask.x - mask.w)}% ${num(100 - mask.y - mask.h)}% ${num(mask.x)}%)`
      : `ellipse(${num(mask.w / 2)}% ${num(mask.h / 2)}% at ${num(mask.x + mask.w / 2)}% ${num(mask.y + mask.h / 2)}%)`;
  } else if (masks.length) {
    const layers = masks.flatMap(mask => maskGradients(mask, scale));
    css.maskImage = layers.join(", ");
    css.WebkitMaskImage = css.maskImage;
    if (layers.length > 1) {
      css.maskComposite = layers.map(() => "intersect").join(", ");
      css.WebkitMaskComposite = layers.map(() => "source-in").join(", ");
    }
  }

  if (options.allowStroke) {
    const stroke = effectiveStroke(enabled);
    if (stroke) css.WebkitTextStroke = `${num(stroke.width * scale)}px ${stroke.color}`;
  }
  return css;
}

/* ------------------------------ Export (FFmpeg) ----------------------------- */

export type EffectsFfmpegContext = {
  /** Tamanho da fonte transparente/opaca onde a camada já foi desenhada. */
  boxWidth: number;
  boxHeight: number;
  /** Duração da janela da camada (s), p/ fontes de cor/máscara. */
  durationSeconds: number;
  /** Deslocamento de tempo da fonte (s): 0, exceto texto (startMs/1000). */
  timeOffsetSeconds?: number;
  /** Caixa da camada dentro da fonte (px); máscara % é relativa a ela. */
  maskBox: { x: number; y: number; width: number; height: number };
  /** Prefixo dos labels gerados (único no grafo). */
  labelPrefix: string;
};

export type EffectsFfmpegResult = {
  parts: string[];
  outputLabel: string;
  requiredFilters: string[];
};

function ffmpegColor(hex: string): string {
  return "0x" + hex.slice(1).toLowerCase();
}

/** Expressão geq do fator de máscara (0..1) em X/Y da fonte. */
function maskFactorExpression(mask: MaskEffect, ctx: EffectsFfmpegContext): string {
  const { maskBox } = ctx;
  const x0 = maskBox.x + mask.x / 100 * maskBox.width;
  const y0 = maskBox.y + mask.y / 100 * maskBox.height;
  const w = Math.max(1, mask.w / 100 * maskBox.width);
  const h = Math.max(1, mask.h / 100 * maskBox.height);
  let distance: string;
  if (mask.type === "mask-ellipse") {
    const cx = x0 + w / 2, cy = y0 + h / 2;
    const rx = Math.max(1, w / 2), ry = Math.max(1, h / 2);
    const minRadius = Math.min(rx, ry);
    distance = `(sqrt(pow((X-${num(cx)})/${num(rx)}\\,2)+pow((Y-${num(cy)})/${num(ry)}\\,2))-1)*${num(minRadius)}`;
  } else {
    distance = `max(max(${num(x0)}-X\\,X-${num(x0 + w)})\\,max(${num(y0)}-Y\\,Y-${num(y0 + h)}))`;
  }
  return mask.feather > 0
    ? `clip(0.5-(${distance})/${num(mask.feather)}\\,0\\,1)`
    : `lte(${distance}\\,0)`;
}

/**
 * Converte a pilha para partes de filter_complex FFmpeg sobre uma fonte já
 * desenhada (`inputLabel`, com alfa). Espelhado em
 * `ttk/commands/export/effects.rs` — mesma estrutura de filtros:
 * blur = gblur; glow/sombra = split + alphaextract/gblur + alphamerge da
 * cor sob a camada; máscara = máscara estática (geq 1 frame + loop)
 * multiplicada no alfa via blend (sem geq por frame). Stroke não entra
 * aqui: é parâmetro do drawtext (borderw/bordercolor).
 */
export function effectsToFfmpeg(
  effects: LayerEffect[] | undefined,
  inputLabel: string,
  ctx: EffectsFfmpegContext,
): EffectsFfmpegResult {
  const parts: string[] = [];
  const required = new Set<string>();
  let counter = 0;
  const label = (prefix: string) => `${ctx.labelPrefix}${prefix}${++counter}`;
  const offset = ctx.timeOffsetSeconds ?? 0;
  const duration = Math.max(0.001, ctx.durationSeconds);
  let current = inputLabel;

  for (const effect of effects ?? []) {
    if (!effect.enabled || effect.type === "stroke") continue;
    if (effect.type === "blur") {
      if (effect.radius <= 0) continue;
      const next = label("blur");
      required.add("format"); required.add("gblur");
      parts.push(`[${current}]format=rgba,gblur=sigma=${num(effect.radius)}[${next}]`);
      current = next;
      continue;
    }
    if (effect.type === "glow" || effect.type === "shadow") {
      const radius = effect.type === "glow" ? effect.radius : effect.blur;
      const alpha = effect.type === "glow" ? effect.intensity : effect.opacity;
      if (alpha <= 0) continue;
      const dx = effect.type === "shadow" ? Math.round(effect.dx) : 0;
      const dy = effect.type === "shadow" ? Math.round(effect.dy) : 0;
      const main = label("main"), haloSource = label("halosrc");
      required.add("split");
      parts.push(`[${current}]split[${main}][${haloSource}]`);
      const haloAlpha = label("haloa");
      required.add("format"); required.add("alphaextract"); required.add("gblur");
      parts.push(`[${haloSource}]format=rgba,alphaextract,gblur=sigma=${num(Math.max(0.1, radius / 2))}[${haloAlpha}]`);
      const colorLabel = label("halocol");
      required.add("color"); required.add("setpts");
      parts.push(`color=c=${ffmpegColor(effect.color)}:s=${ctx.boxWidth}x${ctx.boxHeight}:r=30:d=${duration.toFixed(3)},format=rgba,setpts=PTS-STARTPTS+${offset.toFixed(6)}/TB[${colorLabel}]`);
      const halo = label("halo");
      required.add("alphamerge"); required.add("colorchannelmixer");
      parts.push(`[${colorLabel}][${haloAlpha}]alphamerge,colorchannelmixer=aa=${num(alpha)}[${halo}]`);
      const base = label("halobase");
      parts.push(`color=c=0x00000000:s=${ctx.boxWidth}x${ctx.boxHeight}:r=30:d=${duration.toFixed(3)},format=rgba,setpts=PTS-STARTPTS+${offset.toFixed(6)}/TB[${base}]`);
      const withHalo = label("withhalo");
      required.add("overlay");
      parts.push(`[${base}][${halo}]overlay=${dx}:${dy}:format=auto:eof_action=pass:shortest=0[${withHalo}]`);
      const combined = label("combined");
      parts.push(`[${withHalo}][${main}]overlay=0:0:format=auto:eof_action=pass:shortest=0[${combined}]`);
      current = combined;
      continue;
    }
    // mask-rect | mask-ellipse
    const main = label("mmain"), alphaSource = label("msrc");
    required.add("split");
    parts.push(`[${current}]split[${main}][${alphaSource}]`);
    const alpha = label("malpha");
    required.add("format"); required.add("alphaextract");
    parts.push(`[${alphaSource}]format=rgba,alphaextract[${alpha}]`);
    const maskLabel = label("mask");
    required.add("color"); required.add("geq"); required.add("loop");
    required.add("trim"); required.add("setpts");
    parts.push(
      `color=c=white:s=${ctx.boxWidth}x${ctx.boxHeight}:r=30:d=0.033,format=gray,`
      + `geq=lum='255*(${maskFactorExpression(effect, ctx)})',`
      + `loop=loop=-1:size=1:start=0,trim=duration=${duration.toFixed(3)},setpts=N/(30*TB)+${offset.toFixed(6)}/TB[${maskLabel}]`,
    );
    const mergedAlpha = label("mmerged");
    required.add("blend");
    parts.push(`[${alpha}][${maskLabel}]blend=all_mode=multiply[${mergedAlpha}]`);
    const next = label("masked");
    required.add("alphamerge");
    parts.push(`[${main}][${mergedAlpha}]alphamerge[${next}]`);
    current = next;
  }

  return { parts, outputLabel: current, requiredFilters: [...required] };
}
