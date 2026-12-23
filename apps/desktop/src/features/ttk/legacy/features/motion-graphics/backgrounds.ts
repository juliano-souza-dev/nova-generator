/**
 * Fundo animado (partículas / gradiente vivo / grade em movimento),
 * item 7 da fila "Nova Generator rumo ao After Effects".
 *
 * Modelo: elemento novo `kind: "background"` (ver elements.ts) com um
 * campo `background` (BackgroundSpec). É uma camada como as outras:
 * a ORDEM na lista de elementos manda no z-order — coloque o fundo
 * PRIMEIRO na lista para ficar atrás dos outros elementos (título,
 * formas...). Textos/imagens/clipes vivem abaixo da pilha de elementos
 * (preview e export), então um gradiente opaco cobre camadas de texto:
 * para "gradiente escuro atrás do TAKE", crie o TAKE como elemento
 * título DEPOIS do fundo, ou use `gradientOpacity` parcial. Partículas
 * e grade têm fundo transparente por padrão (`baseOpacity: 0`), então
 * funcionam sobre o quadro branco/clipe sem esconder nada.
 *
 * Tudo aqui é função pura do tempo RELATIVO ao início do elemento
 * (playheadMs - startMs): preview (canvas, BackgroundPreview.tsx) e
 * exportação FFmpeg (ttk/commands/export/backgrounds.rs, máscaras
 * `geq`) usam exatamente as mesmas fórmulas — scrub e export batem,
 * sem relógio próprio. Mudar uma regra aqui exige mudar lá.
 *
 * Partículas: a partícula i nasce numa posição pseudo-aleatória
 * determinística (hash de seed+i, sem Math.random), sobe com
 * velocidade própria e deriva lateral senoidal; `particleSpread`
 * (dispersão 0..1) controla quanto tamanho/velocidade/opacidade/
 * deriva variam entre partículas (0 = todas iguais). Ao sair pelo
 * topo, reaparece embaixo (wrap no eixo Y, com margem do raio para
 * não "pular" na borda); o wrap também vale no eixo X da deriva.
 *
 * Gradiente: linear de 2–3 cores (paradas em 0 / 0.5 / 1), ângulo no
 * padrão CSS (0° = para cima, 90° = para a direita, sentido horário)
 * girando devagar com `gradientSpeed` graus/s (pode ser negativo).
 *
 * Grade: linhas verticais/horizontais a cada `gridSpacing` px,
 * deslocando na direção `gridDirection` (0° = direita, 90° = baixo,
 * padrão de tela) com `gridSpeed` px/s; o offset é módulo do
 * espaçamento, então o movimento é contínuo e sem salto.
 *
 * Custo no export (medido no FFmpeg real, 1080x1920 a 30 fps):
 * partículas são um overlay por disco (~0,7 s por segundo de vídeo
 * com 60), a grade é um tile deslizando (~0,8 s/s) e o gradiente é
 * geq de luminância em 1/4 de resolução + lutrgb (~1,3 s/s) — tudo
 * perto de tempo real. Partículas custam proporcional à quantidade:
 * o preview aceita até 300, mas o export usa no máximo
 * MAX_EXPORT_PARTICLES (120) — acima disso o MP4 tem menos
 * partículas que o preview (documentado na UI e nas ops).
 *
 * Variantes three-* (ThreePreview.tsx): o export desenha o
 * equivalente determinístico no FFmpeg com as mesmas constantes do
 * preview (câmera fov 55/z=9, raios, cores, opacidades, hash,
 * frequências, centro focal 43,5% x 46,5% da safe area) — máscara
 * composta de um frame + scale/overlay por frame pros anéis/orbe,
 * discos em projeção perspectiva pras partículas 3D (teto de 160,
 * priorizando as que entram no quadro) e barras oscilando pra
 * malha. Mesma composição/movimento, rasterizador aproximado.
 */

export type BackgroundVariant = "particles" | "gradient" | "grid" | "three-orb" | "three-particles" | "three-wave" | "three-rings";

export type BackgroundSpec = {
  variant: BackgroundVariant;
  /** Cor sólida atrás do efeito (partículas/grade/gradiente parcial). */
  baseColor: string;
  /** 0..1 — 0 = transparente (mostra clipe/quadro atrás). */
  baseOpacity: number;
  /* Partículas */
  /** 0..300 no preview; export usa no máximo 120. */
  particleCount: number;
  /** Raio base, px do canvas 1080x1920. */
  particleSize: number;
  particleColor: string;
  /** 0..1 */
  particleOpacity: number;
  /** Velocidade de subida, px/s. */
  particleSpeed: number;
  /** Dispersão 0..1: variação de tamanho/velocidade/opacidade/deriva. */
  particleSpread: number;
  /** Semente inteira do hash determinístico. */
  seed: number;
  /* Gradiente */
  /** 2–3 cores #rrggbb, paradas igualmente espaçadas. */
  gradientColors: string[];
  /** Ângulo CSS em graus (0 = cima, 90 = direita). */
  gradientAngle: number;
  /** Rotação do ângulo, graus/s (negativo gira ao contrário). */
  gradientSpeed: number;
  /** 0..1 */
  gradientOpacity: number;
  /* Grade */
  /** Espaçamento entre linhas, px do canvas. */
  gridSpacing: number;
  gridColor: string;
  /** 0..1 */
  gridOpacity: number;
  /** Espessura da linha, px. */
  gridThickness: number;
  /** Velocidade do deslocamento, px/s. */
  gridSpeed: number;
  /** Direção do movimento em graus de tela (0 = direita, 90 = baixo). */
  gridDirection: number;
};

export const BACKGROUND_VARIANT_LABELS: Record<BackgroundVariant, string> = {
  particles: "Partículas",
  gradient: "Gradiente vivo",
  grid: "Grade em movimento",
  "three-orb": "3D · Orbe + anéis",
  "three-particles": "3D · Partículas em profundidade",
  "three-wave": "3D · Malha ondulando",
  "three-rings": "3D · Anéis pulsando",
};

export const MAX_PARTICLES = 300;
/** Teto de partículas no export FFmpeg (custo do geq por partícula). */
export const MAX_EXPORT_PARTICLES = 120;

export function defaultBackground(variant: BackgroundVariant = "particles"): BackgroundSpec {
  return {
    variant,
    baseColor: "#ffffff",
    baseOpacity: 0,
    particleCount: 60,
    particleSize: 7,
    particleColor: "#ff8a1e",
    particleOpacity: 0.55,
    particleSpeed: 55,
    particleSpread: 0.7,
    seed: 42,
    gradientColors: ["#0b1425", "#101b31", "#2fb9f0"],
    gradientAngle: 135,
    gradientSpeed: 4,
    gradientOpacity: 1,
    gridSpacing: 90,
    gridColor: "#ffffff",
    gridOpacity: 0.18,
    gridThickness: 2,
    gridSpeed: 30,
    gridDirection: 90,
  };
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

const VARIANTS: BackgroundVariant[] = ["particles", "gradient", "grid", "three-orb", "three-particles", "three-wave", "three-rings"];

/**
 * Normaliza um `background` persistido/cru das ops: variante inválida
 * cai em partículas, números clampados, cores #rrggbb, gradiente
 * sempre com 2–3 cores. Ausente/não-objeto devolve o padrão — um
 * elemento `kind: "background"` sempre tem spec completa.
 */
export function normalizeBackground(raw: unknown): BackgroundSpec {
  const defaults = defaultBackground();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const record = raw as Record<string, unknown>;
  const variant = VARIANTS.includes(record.variant as BackgroundVariant)
    ? record.variant as BackgroundVariant
    : "particles";
  const rawColors = Array.isArray(record.gradientColors) ? record.gradientColors : [];
  const gradientColors = rawColors
    .slice(0, 3)
    .map((color, index) => safeColor(color, defaults.gradientColors[index] ?? "#000000"));
  while (gradientColors.length < 2) {
    gradientColors.push(defaults.gradientColors[gradientColors.length]);
  }
  return {
    variant,
    baseColor: safeColor(record.baseColor, defaults.baseColor),
    baseOpacity: clamp(Number(record.baseOpacity), 0, 1, defaults.baseOpacity),
    particleCount: Math.round(clamp(Number(record.particleCount), 0, MAX_PARTICLES, defaults.particleCount)),
    particleSize: clamp(Number(record.particleSize), 1, 40, defaults.particleSize),
    particleColor: safeColor(record.particleColor, defaults.particleColor),
    particleOpacity: clamp(Number(record.particleOpacity), 0, 1, defaults.particleOpacity),
    particleSpeed: clamp(Number(record.particleSpeed), 0, 400, defaults.particleSpeed),
    particleSpread: clamp(Number(record.particleSpread), 0, 1, defaults.particleSpread),
    seed: Math.round(clamp(Number(record.seed), 0, 999999, defaults.seed)),
    gradientColors,
    gradientAngle: clamp(Number(record.gradientAngle), -360, 360, defaults.gradientAngle),
    gradientSpeed: clamp(Number(record.gradientSpeed), -90, 90, defaults.gradientSpeed),
    gradientOpacity: clamp(Number(record.gradientOpacity), 0, 1, defaults.gradientOpacity),
    gridSpacing: clamp(Number(record.gridSpacing), 24, 400, defaults.gridSpacing),
    gridColor: safeColor(record.gridColor, defaults.gridColor),
    gridOpacity: clamp(Number(record.gridOpacity), 0, 1, defaults.gridOpacity),
    gridThickness: clamp(Number(record.gridThickness), 1, 12, defaults.gridThickness),
    gridSpeed: clamp(Number(record.gridSpeed), 0, 400, defaults.gridSpeed),
    gridDirection: clamp(Number(record.gridDirection), -360, 360, defaults.gridDirection),
  };
}

/** Wrap positivo: resultado sempre em [0, modulus). */
export function wrap(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/**
 * Hash determinístico (seed, índice, sal) -> [0, 1). Aritmética
 * inteira de 32 bits (Math.imul) espelhada em backgrounds.rs com
 * wrapping_mul — os mesmos valores no preview e no MP4.
 */
export function particleHash01(seed: number, index: number, salt: number): number {
  let h = (seed | 0)
    ^ Math.imul(index + 1, 0x9e3779b1)
    ^ Math.imul(salt + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export type ParticleState = {
  /** Centro em px da caixa do elemento. */
  x: number;
  y: number;
  radius: number;
  /** 0..1 (já com a variação da dispersão). */
  opacity: number;
  /** Velocidade de subida desta partícula, px/s. */
  speed: number;
};

/**
 * Posição da partícula `index` no tempo relativo `timeMs`, numa caixa
 * width x height. Função pura: mesmo (spec, index, tempo) = mesmo
 * resultado, em qualquer ordem de scrub.
 */
export function particleAt(
  spec: BackgroundSpec,
  index: number,
  timeMs: number,
  width: number,
  height: number,
): ParticleState {
  const t = Math.max(0, timeMs) / 1000;
  const spread = spec.particleSpread;
  const hash = (salt: number) => particleHash01(spec.seed, index, salt);
  const baseX = hash(1) * width;
  const baseY = hash(2) * height;
  const radius = Math.max(0.5, spec.particleSize * (1 + spread * (hash(3) * 2 - 1) * 0.7));
  const speed = spec.particleSpeed * (1 + spread * (hash(4) * 2 - 1) * 0.8);
  const opacity = spec.particleOpacity * (1 - spread * 0.45 * hash(7));
  const driftAmplitude = spread * 60;
  const driftPhase = hash(5) * Math.PI * 2;
  const driftHz = 0.05 + 0.1 * hash(6);
  const driftX = Math.sin(2 * Math.PI * driftHz * t + driftPhase) * driftAmplitude;
  return {
    x: wrap(baseX + driftX + radius, width + radius * 2) - radius,
    y: wrap(baseY - speed * t + radius, height + radius * 2) - radius,
    radius,
    opacity,
    speed,
  };
}

export function particlesAt(
  spec: BackgroundSpec,
  timeMs: number,
  width: number,
  height: number,
): ParticleState[] {
  const count = Math.max(0, Math.min(MAX_PARTICLES, Math.round(spec.particleCount)));
  return Array.from({ length: count }, (_, index) => particleAt(spec, index, timeMs, width, height));
}

/** Ângulo do gradiente (graus CSS) no tempo relativo. */
export function gradientAngleAt(spec: BackgroundSpec, timeMs: number): number {
  return spec.gradientAngle + spec.gradientSpeed * (Math.max(0, timeMs) / 1000);
}

export type Rgb = { r: number; g: number; b: number };

export function hexToRgb(color: string): Rgb {
  const raw = safeColor(color, "#000000").slice(1);
  const value = parseInt(raw, 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

/** Cor do gradiente na posição u (0..1 ao longo da linha do gradiente). */
export function gradientColorAt(spec: BackgroundSpec, u: number): Rgb {
  const colors = spec.gradientColors.map(hexToRgb);
  const clamped = Math.max(0, Math.min(1, u));
  if (colors.length === 1) return colors[0];
  const scaled = clamped * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  const from = colors[index];
  const to = colors[index + 1];
  return {
    r: from.r + (to.r - from.r) * fraction,
    g: from.g + (to.g - from.g) * fraction,
    b: from.b + (to.b - from.b) * fraction,
  };
}

/**
 * Geometria da linha do gradiente (padrão CSS): direção unitária e
 * comprimento para uma caixa width x height no tempo dado. O preview
 * desenha de centro - dir*L/2 até centro + dir*L/2; o export projeta
 * cada pixel nessa linha (u = 0.5 + dot(p - centro, dir) / L).
 */
export function gradientLineAt(spec: BackgroundSpec, timeMs: number, width: number, height: number) {
  const radians = gradientAngleAt(spec, timeMs) * Math.PI / 180;
  const dirX = Math.sin(radians);
  const dirY = -Math.cos(radians);
  const length = Math.abs(width * dirX) + Math.abs(height * dirY);
  return { angleDeg: gradientAngleAt(spec, timeMs), dirX, dirY, length };
}

/**
 * Offset da grade no tempo relativo: linhas verticais em
 * x = offset.x + k*gridSpacing, horizontais em y = offset.y +
 * k*gridSpacing. Sempre em [0, gridSpacing).
 */
export function gridOffsetAt(spec: BackgroundSpec, timeMs: number): { x: number; y: number } {
  const t = Math.max(0, timeMs) / 1000;
  const radians = spec.gridDirection * Math.PI / 180;
  const distance = spec.gridSpeed * t;
  return {
    x: wrap(distance * Math.cos(radians), spec.gridSpacing),
    y: wrap(distance * Math.sin(radians), spec.gridSpacing),
  };
}
