/**
 * Painel Animação 2.5D (aprovado por Juliano 26/12/2026, mockup
 * mockup-painel-2-5d-nova): camadas com profundidade z + parallax,
 * câmera virtual (dolly/pan/órbita simulada), marcadores de onset
 * ligados à fala real e presets nomeados do catálogo ANIM.
 * Módulo puro: painel, Modo IA (ops) e composição HyperFrames usam
 * exatamente as mesmas regras — preview = export.
 * Regra de sincronia (ANIM-07 Narração Manda): elemento entra quando
 * a fala correspondente começa, nunca antes entregando a resposta.
 */
import type { Anim25dTag, MotionElement } from "./elements";
import type { MotionGraphic } from "./model";

export type Anim25dPresetId = "anim-01" | "anim-06" | "anim-07" | "anim-08" | "anim-09";

export interface Anim25dCamera {
  /** -1 afasta, +1 aproxima (dolly). */
  dolly: number;
  /** -1..1 deslocamento horizontal da câmera. */
  panX: number;
  /** -1..1 deslocamento vertical da câmera. */
  panY: number;
  /** -1..1 órbita simulada por parallax. */
  orbit: number;
  /** 0..2 intensidade geral do parallax. */
  parallax: number;
}

export interface Anim25dConfig {
  preset: Anim25dPresetId;
  camera: Anim25dCamera;
  /** Modo IA do Jokeborg ligado por padrão; nunca some do painel. */
  aiMode: boolean;
}

export const ANIM_25D_PRESETS: Array<{
  id: Anim25dPresetId; code: string; label: string; hint: string;
  camera: Anim25dCamera; entrance: MotionElement["entrance"]; entranceDurationMs: number;
}> = [
  { id: "anim-01", code: "ANIM-01", label: "Pausa do Guia", hint: "Diálogo → trava → cards → retomada",
    camera: { dolly: 0.45, panX: 0, panY: 0.1, orbit: 0.25, parallax: 1 }, entrance: "pop", entranceDurationMs: 320 },
  { id: "anim-06", code: "ANIM-06", label: "Motion da Palavra", hint: "Tipografia palavra a palavra",
    camera: { dolly: 0.25, panX: 0.15, panY: 0, orbit: 0.1, parallax: 0.7 }, entrance: "slide-up", entranceDurationMs: 300 },
  { id: "anim-07", code: "ANIM-07", label: "Narração Manda", hint: "Elemento entra quando é citado",
    camera: { dolly: 0.35, panX: 0.2, panY: 0.05, orbit: 0.35, parallax: 1 }, entrance: "pop", entranceDurationMs: 300 },
  { id: "anim-08", code: "ANIM-08", label: "3D Cena a Cena", hint: "Câmera sempre viva, cena refazível",
    camera: { dolly: 0.6, panX: 0.3, panY: 0.15, orbit: 0.7, parallax: 1.4 }, entrance: "slide-left", entranceDurationMs: 380 },
  { id: "anim-09", code: "ANIM-09", label: "E Se Narrado", hint: "Números-objeto, causa cena a cena",
    camera: { dolly: 0.5, panX: 0, panY: -0.35, orbit: 0.4, parallax: 1.2 }, entrance: "pop", entranceDurationMs: 300 },
];

export const DEFAULT_ANIM_25D_CONFIG: Anim25dConfig = {
  preset: "anim-07",
  camera: { ...ANIM_25D_PRESETS[2].camera },
  aiMode: true,
};

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

export function normalizeAnim25dCamera(raw: unknown, base: Anim25dCamera = DEFAULT_ANIM_25D_CONFIG.camera): Anim25dCamera {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    dolly: clamp(r.dolly, -1, 1, base.dolly),
    panX: clamp(r.panX, -1, 1, base.panX),
    panY: clamp(r.panY, -1, 1, base.panY),
    orbit: clamp(r.orbit, -1, 1, base.orbit),
    parallax: clamp(r.parallax, 0, 2, base.parallax),
  };
}

export function normalizeAnim25dConfig(raw: unknown): Anim25dConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const preset = ANIM_25D_PRESETS.some(p => p.id === r.preset)
    ? r.preset as Anim25dPresetId : DEFAULT_ANIM_25D_CONFIG.preset;
  const presetCamera = ANIM_25D_PRESETS.find(p => p.id === preset)!.camera;
  return {
    preset,
    camera: normalizeAnim25dCamera(r.camera, presetCamera),
    aiMode: r.aiMode !== false,
  };
}

export function anim25dPreset(id: Anim25dPresetId) {
  return ANIM_25D_PRESETS.find(p => p.id === id) ?? ANIM_25D_PRESETS[2];
}

/** Profundidade padrão por tipo de camada: fundo longe, cards perto. */
export function defaultDepthZ(element: Pick<MotionElement, "kind">): number {
  switch (element.kind) {
    case "background": return -3;
    case "shape": return -1;
    case "null": return 0;
    case "title": return 1;
    case "lower-third": return 2;
    case "progress-bar": return 3;
  }
}

/**
 * Transform 2.5D num progresso 0..1 da cena. Camada perto (z alto)
 * desloca e escala mais que camada longe: é o parallax. Mesma fórmula
 * no preview DOM e no tween GSAP do export HyperFrames.
 */
export function anim25dTransformAt(tag: Anim25dTag, progress: number) {
  const p = Math.max(0, Math.min(1, progress));
  const eased = p * p * (3 - 2 * p); // smoothstep, câmera sem tranco
  const depth = (clamp(tag.depthZ, -3, 3, 0) + 3) / 6; // 0 longe .. 1 perto
  const amount = clamp(tag.parallax, 0, 2, 1) * (0.25 + 0.75 * depth);
  const sweep = (eased - 0.5) * 2; // -1 .. 1 ao longo da cena
  return {
    xPx: -(tag.panX + tag.orbit * 0.8) * 90 * amount * sweep,
    yPx: -tag.panY * 70 * amount * sweep,
    scale: 1 + tag.dolly * 0.14 * (0.3 + 0.7 * depth) * eased,
  };
}

function tagFor(element: MotionElement, config: Anim25dConfig, depthOverrides?: Record<string, number>): Anim25dTag {
  const c = config.camera;
  return {
    preset: config.preset,
    depthZ: clamp(depthOverrides?.[element.id] ?? element.anim25d?.depthZ ?? defaultDepthZ(element), -3, 3, 0),
    parallax: c.parallax, dolly: c.dolly, panX: c.panX, panY: c.panY, orbit: c.orbit,
  };
}

/**
 * Aplica o preset 2.5D aos elementos (todos, ou só os da cena
 * [sceneStartMs, sceneEndMs) para refazer só a cena ruim). Não cria
 * nem apaga elementos: marca profundidade/câmera e ajusta a entrada.
 */
export function applyAnim25d(
  elements: MotionElement[], rawConfig: unknown,
  scene?: { startMs: number; endMs: number },
  depthOverrides?: Record<string, number>,
): MotionElement[] {
  const config = normalizeAnim25dConfig(rawConfig);
  const preset = anim25dPreset(config.preset);
  return elements.map(element => {
    if (element.kind === "null") return element;
    if (scene && (element.startMs < scene.startMs || element.startMs >= scene.endMs)) return element;
    return {
      ...element,
      anim25d: tagFor(element, config, depthOverrides),
      entrance: element.kind === "background" || element.kind === "progress-bar"
        ? element.entrance : preset.entrance,
      entranceDurationMs: element.kind === "background" || element.kind === "progress-bar"
        ? element.entranceDurationMs : preset.entranceDurationMs,
    };
  });
}

export interface OnsetMarker {
  id: string;
  atMs: number;
  label: string;
  source: "caption-word" | "caption" | "element";
}

/** Marcadores de sincronia a partir da fala real (palavras alinhadas). */
export function deriveOnsetMarkers(
  motion: MotionGraphic[], elements: MotionElement[] = [],
): OnsetMarker[] {
  const markers: OnsetMarker[] = [];
  for (const item of motion) {
    if (item.isCaption && item.captionWords?.length) {
      for (const word of item.captionWords) {
        if (word.text?.trim() && Number.isFinite(word.startMs)) {
          markers.push({ id: `w-${item.id}-${Math.round(word.startMs)}`, atMs: Math.round(word.startMs), label: word.text.trim(), source: "caption-word" });
        }
      }
    } else if (item.isCaption) {
      markers.push({ id: `c-${item.id}`, atMs: item.startMs, label: (item.captionEnglish || item.text).slice(0, 32), source: "caption" });
    }
  }
  if (!markers.length) {
    for (const element of elements) {
      if (element.kind !== "background" && element.kind !== "progress-bar" && element.kind !== "null") {
        markers.push({ id: `e-${element.id}`, atMs: element.startMs, label: element.text.slice(0, 32) || element.kind, source: "element" });
      }
    }
  }
  return markers.sort((a, b) => a.atMs - b.atMs);
}

export interface OnsetCorrection { elementId: string; label: string; fromMs: number; toMs: number }

/**
 * Sincroniza marcadores: elemento que entra adiantado (até 1,2s antes
 * do onset da fala) é empurrado para o onset exato — card nunca
 * entrega a resposta antes da narração citar. Elemento já no onset
 * ou depois dele fica como está.
 */
export function syncElementsToOnsets(
  elements: MotionElement[], markers: OnsetMarker[], windowMs = 1200,
): { elements: MotionElement[]; corrections: OnsetCorrection[] } {
  const corrections: OnsetCorrection[] = [];
  const next = elements.map(element => {
    if (element.kind === "background" || element.kind === "progress-bar" || element.kind === "null") return element;
    const onset = markers.find(m => m.atMs > element.startMs && m.atMs - element.startMs <= windowMs);
    if (!onset) return element;
    const shift = onset.atMs - element.startMs;
    corrections.push({ elementId: element.id, label: element.text.slice(0, 40) || element.kind, fromMs: element.startMs, toMs: onset.atMs });
    return { ...element, startMs: onset.atMs, endMs: element.endMs + shift };
  });
  return { elements: next, corrections };
}
