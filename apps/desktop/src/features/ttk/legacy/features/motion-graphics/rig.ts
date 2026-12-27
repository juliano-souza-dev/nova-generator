/**
 * Rig de personagem por programação — animação por TROCA DE ASSETS
 * (pedido do Juliano 27/12/2026: "animar é trocar assets em tempo de
 * renderização de modo que ele literalmente ganhe expressões,
 * movimentos; feito através de programação, forma mais fácil de
 * montar pelo Modo IA").
 *
 * Modelo: tag opcional num overlay de imagem (igual depth25d). A tag
 * guarda personagem + cues (beats) com tempos relativos ao início do
 * overlay; cada cue fixa olhos/sobrancelha/boca/braços/pernas e/ou uma
 * ação contínua (andar, falar, acenar, escrever, pular). A função pura
 * rigPoseAt(tag, relMs) decide as partes visíveis em qualquer instante
 * — preview DOM, mini-preview do painel e composição HyperFrames
 * (preview iframe = export MP4) chamam a MESMA função, então a troca
 * de asset é idêntica nos três. Assets: SVG gerado por código em
 * rig-assets.ts (biblioteca Rafa/Sam, canvas 520×980 alinhado).
 */

import {
  RIG_ARM_POSES, RIG_BROWS, RIG_EYES, RIG_LEG_POSES, RIG_MOUTHS,
  rigPartDataUri, rigPartSvgInner,
} from "./rig-assets";
import type { RigCharacter } from "./rig-assets";

export type { RigCharacter } from "./rig-assets";
export { RIG_ARM_POSES, RIG_BROWS, RIG_EYES, RIG_LEG_POSES, RIG_MOUTHS } from "./rig-assets";

export type RigAction = "idle" | "andar" | "falar" | "acenar" | "escrever" | "pular" | "comemorar";
export const RIG_ACTIONS: Array<{ id: RigAction; label: string; hint: string }> = [
  { id: "idle", label: "Parado (vivo)", hint: "Piscada + respiração de pose, sem balançar recorte" },
  { id: "andar", label: "Andar", hint: "Ciclo de 8 poses, braços em oposição" },
  { id: "falar", label: "Falar", hint: "Visemas trocando no ritmo da fala" },
  { id: "acenar", label: "Acenar", hint: "Braço direito alterna aceno_a/aceno_b" },
  { id: "escrever", label: "Escrever no bloco", hint: "Sam: bloco/caneta + escreve_a/escreve_b" },
  { id: "pular", label: "Pular", hint: "Pernas pulo + sobe/desce o corpo" },
  { id: "comemorar", label: "Comemorar", hint: "Braços pra cima + pulinhos" },
];

export interface RigCue {
  /** Tempos relativos ao início do overlay (ms). */
  startMs: number;
  endMs: number;
  action?: RigAction;
  eyes?: string;
  brows?: string;
  mouth?: string;
  armEsq?: string;
  armDir?: string;
  legs?: string;
  /** Fala: amplitudes 0..1 por janela de ~90ms (lip-sync medido do áudio). */
  speakAmps?: number[];
}

export interface RigTag {
  character: RigCharacter;
  cues: RigCue[];
  /** Piscada automática a cada ~3,4s (olhos_piscada por 120ms). */
  blink: boolean;
  /** Mostrar bloco/caneta (Sam). */
  notepad?: boolean;
}

export const DEFAULT_RIG: RigTag = {
  character: "rafa", blink: true,
  cues: [{ startMs: 0, endMs: 4000, action: "falar", eyes: "centro", brows: "neutra" }],
};

const pick = (v: unknown, allowed: readonly string[]) =>
  typeof v === "string" && allowed.includes(v) ? v : undefined;
const clampMs = (v: unknown, fb: number) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(600_000, Math.round(n))) : fb;
};

export function normalizeRigTag(raw: unknown): RigTag | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const character: RigCharacter = r.character === "sam" ? "sam" : "rafa";
  const rawCues = Array.isArray(r.cues) ? r.cues.slice(0, 200) : [];
  const cues: RigCue[] = rawCues
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map(c => {
      const startMs = clampMs(c.startMs, 0);
      const endMs = Math.max(startMs + 40, clampMs(c.endMs, startMs + 1000));
      const amps = Array.isArray(c.speakAmps)
        ? c.speakAmps.slice(0, 2000).map(a => {
            const n = Number(a);
            return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
          })
        : undefined;
      return {
        startMs, endMs,
        action: pick(c.action, RIG_ACTIONS.map(a => a.id)) as RigAction | undefined,
        eyes: pick(c.eyes, RIG_EYES), brows: pick(c.brows, RIG_BROWS),
        mouth: pick(c.mouth, RIG_MOUTHS),
        armEsq: pick(c.armEsq, RIG_ARM_POSES), armDir: pick(c.armDir, RIG_ARM_POSES),
        legs: pick(c.legs, RIG_LEG_POSES),
        speakAmps: amps && amps.length ? amps : undefined,
      };
    })
    .sort((a, b) => a.startMs - b.startMs);
  return {
    character,
    cues: cues.length ? cues : [{ ...DEFAULT_RIG.cues[0] }],
    blink: r.blink !== false,
    notepad: r.notepad === true || undefined,
  };
}

export interface RigPose {
  /** Nomes das partes (assets) visíveis, em ordem de desenho. */
  parts: string[];
  /** Deslocamento vertical do corpo inteiro (pulo), fração da altura. */
  liftY: number;
  eyes: string; brows: string; mouth: string;
  armEsq: string; armDir: string; legs: string;
  action: RigAction;
}

const SPEAK_VISEMES = ["fechada", "e", "aberta_pequena", "aberta_grande", "o"];
function visemeAt(cue: RigCue, relMs: number): string {
  const t = relMs - cue.startMs;
  if (cue.speakAmps?.length) {
    const idx = Math.min(cue.speakAmps.length - 1, Math.floor(t / 90));
    const amp = cue.speakAmps[Math.max(0, idx)];
    // Amplitude real do áudio -> visema (igual render.py do protótipo).
    return amp < 0.08 ? "fechada" : amp < 0.3 ? "e" : amp < 0.55 ? "aberta_pequena"
      : amp < 0.8 ? "aberta_grande" : "o";
  }
  // Sem amps medidos: padrão determinístico de fala (troca a cada 110ms).
  const seq = [2, 3, 1, 4, 2, 0, 3, 2, 1, 3];
  return SPEAK_VISEMES[seq[Math.floor(t / 110) % seq.length]];
}

/**
 * Pose (conjunto de assets) num instante relativo ao overlay.
 * Determinística: mesmo relMs = mesmos assets, em qualquer render.
 */
export function rigPoseAt(tag: RigTag, relMs: number): RigPose {
  const cue = tag.cues.find(c => relMs >= c.startMs && relMs < c.endMs)
    ?? (relMs < tag.cues[0].startMs ? tag.cues[0] : tag.cues[tag.cues.length - 1]);
  const action: RigAction = cue.action ?? "idle";
  const t = Math.max(0, relMs - cue.startMs);
  let eyes = cue.eyes ?? "centro";
  let brows = cue.brows ?? "neutra";
  let mouth = cue.mouth ?? "sorriso";
  let armEsq = cue.armEsq ?? "baixo";
  let armDir = cue.armDir ?? "baixo";
  let legs = cue.legs ?? "parado";
  let liftY = 0;

  if (action === "andar") {
    // Ciclo de 8 poses a ~9 quadros/s; braços em oposição às pernas
    // (balanco_a quando perna esq apoia, balanco_b no apoio dir).
    const frame = Math.floor(t / 115) % 8;
    legs = "anda_" + (frame + 1);
    if (!cue.armEsq && !cue.armDir) {
      armEsq = frame < 4 ? "balanco_a" : "balanco_b";
      armDir = armEsq;
    }
    liftY = frame === 2 || frame === 6 ? -0.006 : 0; // sobe na passagem
  } else if (action === "falar") {
    if (!cue.mouth) mouth = visemeAt(cue, relMs);
  } else if (action === "acenar") {
    if (!cue.armDir) armDir = Math.floor(t / 260) % 2 ? "aceno_b" : "aceno_a";
    if (!cue.mouth) mouth = "sorrisao";
    if (!cue.eyes) eyes = "feliz";
  } else if (action === "escrever") {
    if (!cue.armEsq) armEsq = "segura";
    if (!cue.armDir) armDir = Math.floor(t / 300) % 2 ? "escreve_b" : "escreve_a";
    if (!cue.eyes) eyes = "baixo";
  } else if (action === "pular" || action === "comemorar") {
    const cycle = (t % 640) / 640;
    liftY = -Math.sin(cycle * Math.PI) * 0.055;
    legs = cycle > 0.12 && cycle < 0.88 ? "pulo" : "parado";
    if (action === "comemorar") {
      if (!cue.armEsq) armEsq = "comemora";
      if (!cue.armDir) armDir = "comemora";
      if (!cue.mouth) mouth = "sorrisao";
      if (!cue.eyes) eyes = "feliz";
      if (!cue.brows) brows = "feliz";
    }
  }

  // Piscada programada (não por cima de olho já expressivo fechado).
  if (tag.blink && eyes !== "feliz" && eyes !== "piscada") {
    const phase = relMs % 3400;
    if (phase > 3200 && phase < 3320) eyes = "piscada";
  }

  const parts = [
    "pernas_" + legs,
    "braco_esq_" + armEsq,
    "torso",
    ...(tag.notepad || action === "escrever" ? ["bloco_caneta"] : []),
    "braco_dir_" + armDir,
    "cabeca",
    "sobrancelha_" + brows,
    "olhos_" + eyes,
    "boca_" + mouth,
  ];
  return { parts, liftY, eyes, brows, mouth, armEsq, armDir, legs, action };
}

/** SVG único do personagem inteiro na pose do instante (preview/export). */
export function rigSvgAt(tag: RigTag, relMs: number): string {
  const pose = rigPoseAt(tag, relMs);
  const lift = pose.liftY * 980;
  const inner = pose.parts.map(p => rigPartSvgInner(tag.character, p)).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 980" width="520" height="980">`
    + (lift ? `<g transform="translate(0 ${lift.toFixed(1)})">${inner}</g>` : inner) + `</svg>`;
}

export function rigDataUriAt(tag: RigTag, relMs: number): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(rigSvgAt(tag, relMs));
}

/**
 * Runtime JS da composição HyperFrames: window.__rig.draw(canvas, ms)
 * troca os assets conforme rigPoseAt pré-calculado em amostras de
 * 40ms (config serializada) — seek determinístico, frame do preview
 * = frame do export. Cada amostra é um SVG data URI do personagem
 * inteiro; o runtime só troca a imagem (asset swap de verdade).
 */
export function rigCanvasConfig(tag: RigTag, durationMs: number) {
  const stepMs = 40;
  const count = Math.max(2, Math.min(4000, Math.ceil(durationMs / stepMs) + 1));
  const frames: string[] = [];
  let last = "";
  for (let i = 0; i < count; i++) {
    const uri = rigDataUriAt(tag, i * stepMs);
    frames.push(uri === last ? "" : uri); // "" = repete anterior
    last = uri;
  }
  return { stepMs, frames };
}

export function rigRuntimeScript(): string {
  return `
window.__rig = (function(){
  var cache = new WeakMap();
  function setup(canvas){
    var cfg = JSON.parse(canvas.getAttribute("data-rig-config") || "{}");
    var state = { cfg: cfg, images: {}, lastIdx: -1, lastMs: 0 };
    cache.set(canvas, state);
    return state;
  }
  function draw(canvas, ms){
    var state = cache.get(canvas) || setup(canvas);
    state.lastMs = ms;
    var cfg = state.cfg;
    if (!cfg.frames || !cfg.frames.length) return;
    var idx = Math.max(0, Math.min(cfg.frames.length - 1, Math.floor(ms / (cfg.stepMs || 40))));
    // Resolve repetição ("") andando pra trás até um frame real.
    var real = idx;
    while (real > 0 && !cfg.frames[real]) real--;
    if (real === state.lastIdx) return;
    var src = cfg.frames[real];
    if (!src) return;
    var img = state.images[real];
    if (!img) {
      img = new Image();
      img.onload = function(){ if (state.lastIdx === real || state.pending === real) paint(canvas, state, real); };
      img.src = src;
      state.images[real] = img;
    }
    state.pending = real;
    if (img.complete && img.naturalWidth) paint(canvas, state, real);
  }
  function paint(canvas, state, idx){
    var img = state.images[idx];
    if (!img || !img.naturalWidth) return;
    state.lastIdx = idx;
    var ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  return { draw: draw };
})();`;
}

/** Partes exercitadas pelas cues (prova de troca / QA). */
export function rigExercisedParts(tag: RigTag, durationMs: number): Set<string> {
  const seen = new Set<string>();
  for (let ms = 0; ms <= durationMs; ms += 40)
    for (const p of rigPoseAt(tag, ms).parts) seen.add(p);
  return seen;
}

export { rigPartDataUri };
