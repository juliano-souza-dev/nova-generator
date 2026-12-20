/**
 * Color grading por clipe de vídeo/imagem e imagem sobreposta, item 8 da
 * fila "Nova Generator rumo ao After Effects".
 *
 * Formato persistido (campo `colorGrade` de TimelineClip / ImageOverlay):
 *
 *   "colorGrade": {
 *     "enabled": true,
 *     "brightness": 4, "contrast": 12, "saturation": 18,
 *     "temperature": 35, "hue": 0, "gamma": 1.05, "vignette": 20,
 *     "preset": "quente",
 *     "lutPath": "C:\\LUTs\\cinema.cube", "lutName": "cinema.cube",
 *     "lutIntensity": 80
 *   }
 *
 * Convenções (preview, exportação FFmpeg e ops da IA):
 * - brilho/contraste/saturação/temperatura são "pontos" de -100 a 100
 *   (0 = neutro); saturação -100 = preto e branco. Temperatura positiva
 *   esquenta (quente), negativa esfria (frio). Matiz (`hue`) em graus
 *   (-180..180). Gama é multiplicador (1 = neutro, >1 clareia os meios-
 *   tons). Vinheta 0..100 (0 = sem vinheta).
 * - `preset` é só o marcador do último preset aplicado (para a UI
 *   destacar o botão); os parâmetros guardados são a verdade. Ajuste
 *   manual apaga o marcador.
 * - LUT 3D `.cube` importada pelo usuário: guardamos o CAMINHO do arquivo
 *   (`lutPath`, absoluto) + nome + intensidade 0..100. No export o Rust
 *   lê o `.cube`, reamostra para um Hald CLUT 512×512 (64 passos/canal) e
 *   aplica com `haldclut` (export/color_grade.rs). O preview NÃO aplica a
 *   LUT (sem leitura do arquivo no frontend) — a UI avisa; os demais
 *   ajustes aparecem normalmente sobre a imagem sem LUT.
 * - Ordem de aplicação (export): LUT → temperatura → brilho/contraste/
 *   gama/saturação (`eq`) → matiz (`hue`) → vinheta. O grade entra ANTES
 *   da pilha de efeitos (blur/glow/sombra/máscara agem sobre a imagem já
 *   corrigida), igual ao preview (filter do grade antes do filter dos
 *   efeitos no mesmo elemento).
 *
 * Este módulo é puro (sem React/Tauri): tipos, presets, normalize de
 * persistência, validação estrita das ops da IA, conversão para CSS
 * (preview) e para filtros FFmpeg (export). A exportação espelha a
 * conversão FFmpeg em Rust (`ttk/commands/export/color_grade.rs`) — mudar
 * uma conversão aqui exige mudar lá (e vice-versa).
 *
 * Calibragem preview × export (divergências inevitáveis, documentadas
 * também em docs/ai-edit.md):
 * - Brilho: CSS `brightness()` é multiplicativo; `eq brightness` é
 *   aditivo. Mapeamos CSS `1+b/100` × FFmpeg `b/200`, que casam exato no
 *   cinza médio (0.5) e divergem nos extremos (o export levanta mais as
 *   sombras, o preview estoura mais os brancos).
 * - Contraste/saturação: mesmo fator `1+x/100` nos dois (`contrast()`/
 *   `saturate()` × `eq`), mas o `eq` trabalha em YUV limitado e o CSS em
 *   RGB — saturação 0 (P&B) pode diferir alguns níveis por canal.
 * - Gama: exata no export (`eq gamma`, meios-tons sobem com gama > 1);
 *   o CSS não tem gama, então o preview aproxima com `brightness()`
 *   casado no cinza médio (fator `2^(1-1/gama)`), que também mexe nos
 *   brancos que a gama preservaria.
 * - Temperatura: export usa `colortemperature` (Kelvin
 *   `6500 - t*28`, `pl=0.5`); preview aproxima o quente com `sepia()` e
 *   o frio com um véu azul em `mix-blend-mode: soft-light` sobre a
 *   camada (CSS não tem balanço de branco). Direção e força são
 *   parecidas, o tom exato não.
 * - Matiz: `hue-rotate()` (matriz RGB) × `hue` (rotação em YUV) — cores
 *   muito saturadas giram um pouco diferente.
 * - Vinheta: export `vignette` com `angle = v/100 * 1.3` e
 *   `aspect = largura/altura` da caixa; preview é um gradiente radial
 *   elíptico com alfa `v/100 * 0.92`. Cantos casam aproximadamente.
 * - LUT: só no export (ver acima). Intensidade < 100 mistura LUT e
 *   original (`blend normal`, opacidade = intensidade, LUT como
 *   primeiro input) antes dos demais ajustes.
 * - Transição de entrada do clipe (fade) entra depois do grade no
 *   export e como opacidade sobre fundo preto no preview; com brilho
 *   alto o fade pode parecer um pouco diferente.
 */

export type ColorGradePresetId =
  | "vivido" | "cinema" | "quente" | "frio" | "preto-e-branco" | "vintage";

export type ColorGrade = {
  enabled: boolean;
  /** Brilho, -100..100 (0 neutro). */
  brightness: number;
  /** Contraste, -100..100 (0 neutro). */
  contrast: number;
  /** Saturação, -100..100 (-100 = preto e branco). */
  saturation: number;
  /** Temperatura, -100 (frio) .. 100 (quente). */
  temperature: number;
  /** Matiz em graus, -180..180. */
  hue: number;
  /** Gama, 0.2..3 (1 neutro; >1 clareia meios-tons). */
  gamma: number;
  /** Vinheta, 0..100. */
  vignette: number;
  /** Último preset aplicado (marcador de UI; parâmetros mandam). */
  preset?: ColorGradePresetId;
  /** Caminho absoluto do arquivo .cube importado pelo usuário. */
  lutPath?: string;
  /** Nome de exibição da LUT (basename do caminho). */
  lutName?: string;
  /** Intensidade da LUT, 0..100. */
  lutIntensity: number;
};

export const COLOR_GRADE_RANGES = {
  brightness: { min: -100, max: 100 },
  contrast: { min: -100, max: 100 },
  saturation: { min: -100, max: 100 },
  temperature: { min: -100, max: 100 },
  hue: { min: -180, max: 180 },
  gamma: { min: 0.2, max: 3 },
  vignette: { min: 0, max: 100 },
  lutIntensity: { min: 0, max: 100 },
} as const;

export type ColorGradeNumericField = keyof typeof COLOR_GRADE_RANGES;

export const COLOR_GRADE_NUMERIC_FIELDS = Object.keys(
  COLOR_GRADE_RANGES,
) as ColorGradeNumericField[];

/** Grade neutro (sem efeito); campo ausente na camada = isto. */
export const NEUTRAL_COLOR_GRADE: ColorGrade = {
  enabled: true,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  hue: 0,
  gamma: 1,
  vignette: 0,
  lutIntensity: 100,
};

export const COLOR_GRADE_PRESET_IDS: ColorGradePresetId[] = [
  "vivido", "cinema", "quente", "frio", "preto-e-branco", "vintage",
];

export const COLOR_GRADE_PRESETS: Record<
  ColorGradePresetId,
  { label: string; params: Partial<ColorGrade> }
> = {
  "vivido": {
    label: "Vívido",
    params: { brightness: 2, contrast: 14, saturation: 38, temperature: 6, hue: 0, gamma: 1.04, vignette: 12 },
  },
  "cinema": {
    label: "Cinema",
    params: { brightness: -4, contrast: 20, saturation: -20, temperature: -10, hue: -4, gamma: 1.1, vignette: 38 },
  },
  "quente": {
    label: "Quente",
    params: { brightness: 4, contrast: 6, saturation: 12, temperature: 58, hue: 0, gamma: 1.03, vignette: 10 },
  },
  "frio": {
    label: "Frio",
    params: { brightness: -2, contrast: 9, saturation: -6, temperature: -58, hue: 0, gamma: 1.02, vignette: 14 },
  },
  "preto-e-branco": {
    label: "Preto e branco",
    params: { brightness: 0, contrast: 16, saturation: -100, temperature: 0, hue: 0, gamma: 1.06, vignette: 22 },
  },
  "vintage": {
    label: "Vintage",
    params: { brightness: 7, contrast: -13, saturation: -32, temperature: 36, hue: 6, gamma: 0.92, vignette: 46 },
  },
};

/** Apelidos aceitos nas ops da IA (o canônico é o id do preset). */
const PRESET_ALIASES: Record<string, ColorGradePresetId> = {
  "vivido": "vivido", "vívido": "vivido", "vivid": "vivido",
  "cinema": "cinema", "filme": "cinema",
  "quente": "quente", "warm": "quente",
  "frio": "frio", "cold": "frio", "cool": "frio",
  "preto-e-branco": "preto-e-branco", "preto e branco": "preto-e-branco",
  "pb": "preto-e-branco", "bw": "preto-e-branco",
  "monocromatico": "preto-e-branco", "monocromático": "preto-e-branco",
  "vintage": "vintage", "retro": "vintage", "retrô": "vintage",
};

export function resolveColorGradePreset(value: unknown): ColorGradePresetId | null {
  if (typeof value !== "string") return null;
  return PRESET_ALIASES[value.trim().toLowerCase()] ?? null;
}

function clamp(value: number, range: { min: number; max: number }, fallback: number): number {
  return Number.isFinite(value) ? Math.max(range.min, Math.min(range.max, value)) : fallback;
}

const num = (value: number) => Math.round(value * 1000) / 1000;

function lutNameFromPath(path: string): string {
  const base = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return base.slice(0, 120);
}

function safeLutPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim();
  if (!path || path.length > 1024 || /[\u0000-\u001f]/.test(path)) return undefined;
  if (!/\.cube$/i.test(path)) return undefined;
  return path;
}

/** Parâmetros neutros de verdade (sem LUT)? */
export function isNeutralColorGrade(grade: ColorGrade): boolean {
  return grade.brightness === 0 && grade.contrast === 0
    && grade.saturation === 0 && grade.temperature === 0
    && grade.hue === 0 && grade.gamma === 1 && grade.vignette === 0
    && !grade.lutPath;
}

/** Há algo para aplicar no preview/export (ligado e não-neutro)? */
export function hasActiveColorGrade(
  grade: ColorGrade | undefined,
): grade is ColorGrade {
  const normalized = normalizeColorGrade(grade);
  return !!normalized && normalized.enabled && !isNeutralColorGrade(normalized);
}

/**
 * Normaliza um grade persistido: números clampados, preset desconhecido
 * some, LUT sem `.cube` some. Devolve `undefined` quando o resultado é
 * neutro sem LUT (campo ausente = sem grade, como effects/keyframes),
 * para payloads antigos e novos conviverem. Grade desligado com
 * parâmetros é mantido (para religar sem perder o ajuste).
 */
export function normalizeColorGrade(raw: unknown): ColorGrade | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const lutPath = safeLutPath(record.lutPath);
  const grade: ColorGrade = {
    enabled: record.enabled !== false,
    brightness: clamp(Number(record.brightness), COLOR_GRADE_RANGES.brightness, 0),
    contrast: clamp(Number(record.contrast), COLOR_GRADE_RANGES.contrast, 0),
    saturation: clamp(Number(record.saturation), COLOR_GRADE_RANGES.saturation, 0),
    temperature: clamp(Number(record.temperature), COLOR_GRADE_RANGES.temperature, 0),
    hue: clamp(Number(record.hue), COLOR_GRADE_RANGES.hue, 0),
    gamma: clamp(Number(record.gamma), COLOR_GRADE_RANGES.gamma, 1),
    vignette: clamp(Number(record.vignette), COLOR_GRADE_RANGES.vignette, 0),
    lutIntensity: clamp(Number(record.lutIntensity), COLOR_GRADE_RANGES.lutIntensity, 100),
  };
  const preset = resolveColorGradePreset(record.preset);
  if (preset) grade.preset = preset;
  if (lutPath) {
    grade.lutPath = lutPath;
    grade.lutName = typeof record.lutName === "string" && record.lutName.trim()
      ? record.lutName.trim().slice(0, 120)
      : lutNameFromPath(lutPath);
  }
  return isNeutralColorGrade(grade) ? undefined : grade;
}

/** Resumo para o ai-edit-state.json: o grade normalizado (ou ausente). */
export function summarizeColorGrade(
  grade: ColorGrade | undefined,
): ColorGrade | undefined {
  return normalizeColorGrade(grade);
}

/**
 * Aplica um preset sobre o grade atual: substitui os parâmetros, mantém
 * a LUT (caminho/intensidade) e o liga/desliga. É o que o botão de
 * preset da UI e a op `set_color_grade` com `preset` fazem.
 */
export function colorGradeFromPreset(
  preset: ColorGradePresetId,
  current?: ColorGrade,
): ColorGrade {
  const base = normalizeColorGrade(current);
  const grade: ColorGrade = {
    ...NEUTRAL_COLOR_GRADE,
    ...COLOR_GRADE_PRESETS[preset].params,
    enabled: base?.enabled ?? true,
    preset,
    lutIntensity: base?.lutIntensity ?? 100,
  };
  if (base?.lutPath) {
    grade.lutPath = base.lutPath;
    grade.lutName = base.lutName;
  }
  return grade;
}

const PATCH_FIELDS = new Set<string>([
  "preset", "enabled", "lutPath", "lutName", ...COLOR_GRADE_NUMERIC_FIELDS,
]);

/**
 * Validação ESTRITA do patch das ops da IA (e base da UI): campo
 * desconhecido, número não numérico, preset/LUT inválidos viram erro e
 * nada aplica; valor fora da faixa é clampado, como na persistência.
 *
 * Semântica do patch (parcial, sobre o grade atual):
 * - `preset` presente: parte dos parâmetros do preset (mantém a LUT
 *   atual); os demais campos do patch aplicam por cima.
 * - campo numérico sem `preset`: ajusta só ele e apaga o marcador de
 *   preset (os parâmetros divergiram do preset).
 * - `lutPath: null` remove a LUT; `preset: null` só apaga o marcador.
 * - resultado neutro sem LUT devolve `grade: undefined` (limpa o campo).
 */
export function applyColorGradePatch(
  current: ColorGrade | undefined,
  rawPatch: unknown,
): { grade: ColorGrade | undefined } | { error: string } {
  if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
    return { error: `"grade" precisa ser um objeto (ex.: { "contrast": 12, "saturation": 18 } ou { "preset": "quente" }).` };
  }
  const patch = rawPatch as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (!PATCH_FIELDS.has(key)) {
      return { error: `campo desconhecido "${key}" no grade (use ${[...PATCH_FIELDS].join("|")}).` };
    }
  }
  let preset: ColorGradePresetId | null | undefined;
  if (patch.preset !== undefined) {
    if (patch.preset === null) {
      preset = null;
    } else {
      preset = resolveColorGradePreset(patch.preset);
      if (!preset) {
        return { error: `"preset" desconhecido "${String(patch.preset)}" (use ${COLOR_GRADE_PRESET_IDS.join("|")}).` };
      }
    }
  }
  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
    return { error: `"enabled" precisa ser true ou false.` };
  }
  for (const field of COLOR_GRADE_NUMERIC_FIELDS) {
    const value = patch[field];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
      return { error: `"${field}" precisa ser um número.` };
    }
  }
  if (patch.lutPath !== undefined && patch.lutPath !== null
    && !safeLutPath(patch.lutPath)) {
    return { error: `"lutPath" precisa ser o caminho de um arquivo .cube (ou null para remover a LUT).` };
  }
  if (patch.lutName !== undefined && patch.lutName !== null
    && typeof patch.lutName !== "string") {
    return { error: `"lutName" precisa ser um texto.` };
  }

  const base: ColorGrade = preset
    ? colorGradeFromPreset(preset, current)
    : { ...(normalizeColorGrade(current) ?? NEUTRAL_COLOR_GRADE) };
  if (preset === null) delete base.preset;

  let touchedParams = false;
  for (const field of COLOR_GRADE_NUMERIC_FIELDS) {
    if (patch[field] !== undefined) {
      base[field] = clamp(
        patch[field] as number, COLOR_GRADE_RANGES[field], NEUTRAL_COLOR_GRADE[field],
      );
      if (field !== "lutIntensity") touchedParams = true;
    }
  }
  if (touchedParams && !preset) delete base.preset;
  if (patch.enabled !== undefined) base.enabled = patch.enabled as boolean;
  if (patch.lutPath !== undefined) {
    if (patch.lutPath === null) {
      delete base.lutPath;
      delete base.lutName;
    } else {
      base.lutPath = safeLutPath(patch.lutPath);
      base.lutName = typeof patch.lutName === "string" && patch.lutName.trim()
        ? patch.lutName.trim().slice(0, 120)
        : lutNameFromPath(base.lutPath!);
    }
  } else if (typeof patch.lutName === "string" && base.lutPath) {
    base.lutName = patch.lutName.trim().slice(0, 120) || lutNameFromPath(base.lutPath);
  }
  return { grade: normalizeColorGrade(base) };
}

/* ------------------------------ Preview (CSS) ------------------------------ */

export type ColorGradeCss = {
  /** filter CSS da camada (combinar antes do filter dos efeitos). */
  filter?: string;
  /** Véu frio (soft-light) sobre a caixa da camada, se temperatura < 0. */
  tintBackground?: string;
  tintOpacity?: number;
  /** Gradiente radial da vinheta sobre a caixa da camada. */
  vignetteBackground?: string;
  /** Há LUT (não aparece no preview; a UI avisa). */
  hasLut: boolean;
};

/**
 * Converte o grade para o preview. A LUT não entra (documentado no topo
 * do módulo); temperatura quente vira `sepia()`, fria vira véu azul
 * soft-light, gama vira `brightness()` casado no cinza médio e a vinheta
 * vira gradiente radial — o editor desenha véu/vinheta como divs sobre a
 * caixa da camada (clipe = quadro inteiro; imagem = caixa da imagem).
 */
export function colorGradeToCss(grade: ColorGrade | undefined): ColorGradeCss {
  const normalized = normalizeColorGrade(grade);
  if (!normalized || !normalized.enabled) {
    return { hasLut: !!normalized?.lutPath && normalized.lutIntensity > 0 };
  }
  const g = normalized;
  const filters: string[] = [];
  if (g.temperature > 0) {
    filters.push(`sepia(${num(Math.min(0.6, g.temperature / 100 * 0.55))})`);
  }
  const brightnessFactor = Math.max(0, 1 + g.brightness / 100)
    * Math.pow(2, 1 - 1 / g.gamma);
  if (Math.abs(brightnessFactor - 1) > 0.001) {
    filters.push(`brightness(${num(brightnessFactor)})`);
  }
  if (g.contrast !== 0) filters.push(`contrast(${num(1 + g.contrast / 100)})`);
  if (g.saturation !== 0) filters.push(`saturate(${num(1 + g.saturation / 100)})`);
  if (g.hue !== 0) filters.push(`hue-rotate(${num(g.hue)}deg)`);

  const css: ColorGradeCss = { hasLut: !!g.lutPath && g.lutIntensity > 0 };
  if (filters.length) css.filter = filters.join(" ");
  if (g.temperature < 0) {
    css.tintBackground = "rgb(70,130,255)";
    css.tintOpacity = num(Math.min(0.6, -g.temperature / 100 * 0.55));
  }
  if (g.vignette > 0) {
    const alpha = num(Math.min(0.92, g.vignette / 100 * 0.92));
    css.vignetteBackground =
      `radial-gradient(ellipse at center, transparent 52%, rgba(0,0,0,${alpha}) 100%)`;
  }
  return css;
}

/* ------------------------------ Export (FFmpeg) ----------------------------- */

export type ColorGradeFfmpegContext = {
  /** Prefixo dos labels gerados (único no grafo). */
  labelPrefix: string;
  /**
   * Label da entrada Hald CLUT gerada a partir do .cube (ex.: "7:v"),
   * obrigatório quando o grade tem LUT — o Rust prepara o arquivo e a
   * entrada; aqui só montamos o grafo.
   */
  lutLabel?: string;
  /** Caixa da camada (px), p/ o aspect da vinheta casar com o preview. */
  boxWidth?: number;
  boxHeight?: number;
};

export type ColorGradeFfmpegResult = {
  parts: string[];
  outputLabel: string;
  requiredFilters: string[];
};

/** Temperatura (pontos) -> Kelvin do colortemperature. Espelhado no Rust. */
export function colorTemperatureKelvin(temperature: number): number {
  return Math.round(6500 - temperature * 28);
}

/**
 * Converte o grade para partes de filter_complex FFmpeg sobre a fonte da
 * camada (`inputLabel`, com alfa). Espelhado em
 * `ttk/commands/export/color_grade.rs` — mesma estrutura:
 * LUT (`haldclut`, com `blend` se intensidade < 100) →
 * `colortemperature` → `eq` → `hue` → `vignette`, com o alfa original
 * restaurado no fim (a vinheta derruba o alfa; os demais preservam, mas
 * restaurar sempre mantém máscara/glow dos efeitos intactos).
 */
export function colorGradeToFfmpeg(
  grade: ColorGrade | undefined,
  inputLabel: string,
  ctx: ColorGradeFfmpegContext,
): ColorGradeFfmpegResult {
  const normalized = normalizeColorGrade(grade);
  if (!normalized || !normalized.enabled || isNeutralColorGrade(normalized)) {
    return { parts: [], outputLabel: inputLabel, requiredFilters: [] };
  }
  const g = normalized;
  if (g.lutPath && g.lutIntensity > 0 && !ctx.lutLabel) {
    throw new Error(
      "colorGradeToFfmpeg: grade com LUT exige ctx.lutLabel (entrada Hald CLUT).",
    );
  }
  const parts: string[] = [];
  const required = new Set<string>();
  let counter = 0;
  const label = (prefix: string) => `${ctx.labelPrefix}${prefix}${++counter}`;

  const main = label("main"), alphaSource = label("alphasrc");
  required.add("split");
  parts.push(`[${inputLabel}]split[${main}][${alphaSource}]`);
  const alpha = label("alpha");
  required.add("format"); required.add("alphaextract");
  parts.push(`[${alphaSource}]format=rgba,alphaextract[${alpha}]`);

  let current = main;
  if (g.lutPath && g.lutIntensity > 0 && ctx.lutLabel) {
    required.add("haldclut");
    if (g.lutIntensity >= 100) {
      const next = label("lut");
      parts.push(`[${current}][${ctx.lutLabel}]haldclut=interp=tetrahedral[${next}]`);
      current = next;
    } else {
      const base = label("lutbase"), source = label("lutsrc");
      parts.push(`[${current}]split[${base}][${source}]`);
      const lutOut = label("lut");
      parts.push(`[${source}][${ctx.lutLabel}]haldclut=interp=tetrahedral[${lutOut}]`);
      const mixed = label("lutmix");
      required.add("blend");
      parts.push(
        `[${lutOut}][${base}]blend=all_mode=normal:all_opacity=${num(g.lutIntensity / 100)}[${mixed}]`,
      );
      current = mixed;
    }
  }

  const chain: string[] = [];
  if (g.temperature !== 0) {
    required.add("colortemperature");
    chain.push(
      `colortemperature=temperature=${colorTemperatureKelvin(g.temperature)}:mix=1:pl=0.5`,
    );
  }
  if (g.brightness !== 0 || g.contrast !== 0 || g.saturation !== 0 || g.gamma !== 1) {
    required.add("eq");
    chain.push(
      `eq=brightness=${num(g.brightness / 200)}`
      + `:contrast=${num(1 + g.contrast / 100)}`
      + `:saturation=${num(1 + g.saturation / 100)}`
      + `:gamma=${num(g.gamma)}`,
    );
  }
  if (g.hue !== 0) {
    required.add("hue");
    chain.push(`hue=h=${num(g.hue)}`);
  }
  if (g.vignette > 0) {
    required.add("vignette");
    const aspect = ctx.boxWidth && ctx.boxHeight
      ? `:aspect=${num(ctx.boxWidth / ctx.boxHeight)}`
      : "";
    chain.push(`vignette=angle=${num(g.vignette / 100 * 1.3)}${aspect}:dither=1`);
  }
  if (chain.length) {
    const next = label("graded");
    parts.push(`[${current}]format=rgba,${chain.join(",")}[${next}]`);
    current = next;
  }

  const output = label("out");
  required.add("alphamerge");
  parts.push(`[${current}][${alpha}]alphamerge[${output}]`);
  return { parts, outputLabel: output, requiredFilters: [...required] };
}
