/**
 * Testes Node das expressões (wiggle/loop/pulse-audio/drift, envelope,
 * composição com keyframes/preset/pai/precomp, ops e persistência).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/expressions.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/expressions-test.mjs && node /tmp/expressions-test.mjs
 */
import assert from "node:assert/strict";
import {
  applyExpressions,
  loopProgress,
  normalizeExpressions,
  sampleAudioEnvelope,
  sampleExpression,
  sliceEnvelopeForExport,
  validateExpressions,
  wiggleNoise,
} from "./expressions";
import type { AudioEnvelope, LayerExpression } from "./expressions";
import {
  computeAudioEnvelope,
  pulseAssetIds,
  pulseEnvelopeFor,
} from "./audio-envelope";
import { motionPreviewState } from "./model";
import type { MotionGraphic } from "./model";
import {
  createMotionElement,
  motionElementEntranceState,
  normalizeStoredMotionElements,
} from "./elements";
import { nullParentsById, parentChainForExport, resolveTransform } from "./parenting";
import {
  createPrecompInstance,
  expandPrecompInstances,
  normalizeStoredPrecompInstances,
  normalizeStoredPrecomps,
} from "./precomp";
import type { PrecompDefinition } from "./precomp";
import { applyAiEditOps } from "../ai-edit/ops";
import { parseTtkTimelinePayload, serializeTtkTimeline } from "../timeline/persistence";
import type { TimelineClip } from "../timeline/model";
import type { MediaAsset } from "../../shared/types";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const approx = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

const wiggleY: LayerExpression = {
  property: "y", type: "wiggle", enabled: true,
  freqHz: 1.6, amplitude: 0.8, seed: 42,
};

// ---------- wiggle ----------
check("wiggle: determinístico (mesma seed/tempo = mesmo valor)", () => {
  for (const timeMs of [0, 123, 999, 4321]) {
    assert.equal(wiggleNoise(42, 1.6, timeMs), wiggleNoise(42, 1.6, timeMs));
    assert.equal(
      sampleExpression(wiggleY, timeMs, 50),
      sampleExpression(wiggleY, timeMs, 50),
    );
  }
  // Seed diferente = tremor diferente (em algum instante).
  const differs = [0, 100, 200, 300, 400].some(
    timeMs => wiggleNoise(42, 1.6, timeMs) !== wiggleNoise(7, 1.6, timeMs),
  );
  assert.ok(differs);
});

check("wiggle: limitado à amplitude e suave (sem saltos)", () => {
  let previous = sampleExpression(wiggleY, 0, 50);
  for (let timeMs = 0; timeMs <= 10000; timeMs += 16) {
    const value = sampleExpression(wiggleY, timeMs, 50);
    assert.ok(Math.abs(value - 50) <= 0.8 + 1e-9, `t=${timeMs} v=${value}`);
    // Suavidade: em 16 ms o valor anda pouco (ruído, não aleatório).
    assert.ok(Math.abs(value - previous) < 0.3, `salto em ${timeMs}`);
    previous = value;
  }
});

check("wiggle desligado / amplitude 0: base intacta", () => {
  assert.equal(sampleExpression({ ...wiggleY, enabled: false }, 500, 50), 50);
  assert.equal(sampleExpression({ ...wiggleY, amplitude: 0 }, 500, 50), 50);
});

// ---------- loop ----------
const loopScale: LayerExpression = {
  property: "scale", type: "loop", enabled: true, periodMs: 1400,
  from: 0.96, to: 1.04, easing: "linear", pingpong: true,
};
check("loop pingpong: vai, volta e repete (período = ida+volta)", () => {
  approx(sampleExpression(loopScale, 0, 1), 0.96);
  approx(sampleExpression(loopScale, 350, 1), 1.0);
  approx(sampleExpression(loopScale, 700, 1), 1.04);
  approx(sampleExpression(loopScale, 1050, 1), 1.0);
  approx(sampleExpression(loopScale, 1400, 1), 0.96);
  approx(sampleExpression(loopScale, 2100, 1), 1.04);
  // Substitui a base (valor absoluto), não soma.
  approx(sampleExpression(loopScale, 700, 5), 1.04);
});

check("loop sem pingpong: sobe e volta de uma vez; easing aplicado", () => {
  const rising: LayerExpression = { ...loopScale, pingpong: false };
  approx(sampleExpression(rising, 0, 1), 0.96);
  approx(sampleExpression(rising, 700, 1), 1.0);
  approx(sampleExpression(rising, 1399, 1), 1.04, 0.001);
  approx(sampleExpression(rising, 1400, 1), 0.96);
  // easeInOut no meio do caminho continua no meio (simetria).
  approx(loopProgress(1400, true, "easeInOut", 350), 0.5);
  assert.ok(loopProgress(1400, true, "easeInOut", 175) < 0.25);
});

// ---------- pulse-audio ----------
const synthetic: AudioEnvelope = {
  stepMs: 50, values: [0, 1, 0], offsetMs: 0, validFromMs: 0, validToMs: 100,
};
const pulseScale: LayerExpression = {
  property: "scale", type: "pulse-audio", enabled: true,
  assetName: "narracao.mp3", amount: 0.25, smoothing: 0,
};
check("pulse-audio: escala segue o envelope sintético", () => {
  approx(sampleExpression(pulseScale, 0, 1, synthetic), 1);
  approx(sampleExpression(pulseScale, 25, 1, synthetic), 1.125);
  approx(sampleExpression(pulseScale, 50, 1, synthetic), 1.25);
  approx(sampleExpression(pulseScale, 100, 1, synthetic), 1);
  // Fora do trecho válido e sem envelope: pulso 0 (fallback).
  approx(sampleExpression(pulseScale, 500, 1, synthetic), 1);
  approx(sampleExpression(pulseScale, 50, 1, undefined), 1);
  // Multiplica a base pós-keyframes.
  approx(sampleExpression(pulseScale, 50, 2, synthetic), 2.5);
});

check("pulse-audio em x soma amount*envelope; smoothing suaviza a grade", () => {
  const pulseX: LayerExpression = { ...pulseScale, property: "x", amount: 4 };
  approx(sampleExpression(pulseX, 50, 50, synthetic), 54);
  const spiky: AudioEnvelope = { stepMs: 50, values: [0, 0, 1, 0, 0] };
  const raw = sampleAudioEnvelope(spiky, 100, 0);
  const smoothed = sampleAudioEnvelope(spiky, 100, 1);
  approx(raw, 1);
  assert.ok(smoothed < raw && smoothed > 0, `smoothed=${smoothed}`);
  // Vizinhos ganham amplitude com smoothing.
  assert.ok(sampleAudioEnvelope(spiky, 50, 1) > 0);
});

check("envelope: RMS normalizado a partir dos canais (puro)", () => {
  const sampleRate = 1000; // 50 amostras por janela de 50 ms
  const quiet = new Float32Array(50).fill(0.1);
  const loud = new Float32Array(50).fill(0.5);
  const channel = new Float32Array([...quiet, ...loud, ...quiet]);
  const envelope = computeAudioEnvelope([channel], sampleRate);
  assert.equal(envelope.stepMs, 50);
  assert.equal(envelope.values.length, 3);
  approx(envelope.values[1], 1);
  assert.ok(envelope.values[0] > 0 && envelope.values[0] < envelope.values[1]);
  assert.deepEqual(computeAudioEnvelope([], sampleRate).values, []);
});

const narrationAsset: MediaAsset = {
  id: "asset-narracao", name: "narracao.mp3", originalName: "narracao.mp3",
  kind: "audio", mimeType: "audio/mpeg", sizeBytes: 1, relativePath: "a.mp3",
  source: "local", durationMs: 10000, createdAt: "",
};
const narrationClip: TimelineClip = {
  id: "clip-narracao", assetId: "asset-narracao",
  sourceStartMs: 2000, sourceEndMs: 8000, timelineStartMs: 1000, volume: 50,
};
check("pulseEnvelopeFor: offset/validade/gain a partir do clipe", () => {
  const envelopes = { "asset-narracao": { stepMs: 50, values: [0.5, 1] } };
  // Camada começa em 3000 (2 s depois do início do clipe na timeline,
  // que já cortou 2 s da fonte): rel 0 = fonte 4000.
  const envelope = pulseEnvelopeFor(
    pulseScale, 3000, [narrationClip], [narrationAsset], envelopes,
  )!;
  assert.equal(envelope.offsetMs, 4000);
  assert.equal(envelope.validFromMs, 2000);
  assert.equal(envelope.validToMs, 8000);
  approx(envelope.gain!, 0.5);
  // Clipe mudo / asset desconhecido: sem envelope.
  assert.equal(pulseEnvelopeFor(
    pulseScale, 0, [{ ...narrationClip, muted: true }], [narrationAsset], envelopes,
  ), undefined);
  assert.deepEqual(
    pulseAssetIds([[pulseScale]], [narrationClip], [narrationAsset]),
    ["asset-narracao"],
  );
});

check("sliceEnvelopeForExport: recorta janela, aplica smoothing/gain", () => {
  const envelope: AudioEnvelope = {
    stepMs: 50,
    values: Array.from({ length: 200 }, (_, i) => (i === 60 ? 1 : 0)),
    offsetMs: 2000, validFromMs: 2000, validToMs: 8000, gain: 0.5,
  };
  const sliced = sliceEnvelopeForExport(envelope, 0, 2000, 0);
  // Janela rel 0..2000 = fonte 2000..4000 (índices 40..80 + margem).
  assert.ok(sliced.values.length <= 45, `${sliced.values.length}`);
  // O pico (índice 60 da fonte = rel 1000) continua amostrável igual.
  approx(sampleAudioEnvelope(sliced, 1000, 0), 0.5);
  approx(sampleAudioEnvelope(sliced, 0, 0), 0);
  assert.equal(sliced.validFromMs, 50); // 2000 - 39 amostras*50ms
});

// ---------- drift ----------
check("drift: velocidade constante em %/s (x usa vx, y usa vy)", () => {
  const driftX: LayerExpression = {
    property: "x", type: "drift", enabled: true, vx: 2, vy: 5,
  };
  approx(sampleExpression(driftX, 3000, 50), 56);
  approx(sampleExpression({ ...driftX, property: "y" }, 3000, 50), 65);
  approx(sampleExpression(driftX, 0, 50), 50);
});

// ---------- composição ----------
check("applyExpressions: ordem da lista + clamps de escala/opacidade", () => {
  const values = { x: 50, y: 50, scale: 1, rotation: 0, opacity: 1 };
  const loopThenWiggle = applyExpressions(values, [
    { ...loopScale, easing: "linear" },
    { property: "scale", type: "wiggle", enabled: true, freqHz: 1, amplitude: 0, seed: 1 },
  ], 700);
  approx(loopThenWiggle.scale, 1.04);
  const clamped = applyExpressions(values, [
    { property: "opacity", type: "loop", enabled: true, periodMs: 1000, from: 2, to: 2, easing: "linear", pingpong: false },
    { property: "scale", type: "drift", enabled: true, vx: 0, vy: 0 },
  ], 0);
  // Loop de opacity clampado no normalize p/ 1; aqui direto: clamp final.
  approx(clamped.opacity, 1);
  // Sem expressões: devolve os valores intactos (mesma referência).
  assert.equal(applyExpressions(values, undefined, 0), values);
});

const textLayer = (patch: Partial<MotionGraphic> = {}): MotionGraphic => ({
  id: "take", text: "TAKE", startMs: 1000, endMs: 5000, durationMs: 4000,
  preset: "pop", color: "#ffffff", accent: "#65d6c0", fontSize: 120,
  x: 50, y: 40, sound: "none", ...patch,
});
check("preview texto: expressão depois dos keyframes, preset por cima", () => {
  const item = textLayer({
    keyframes: { y: [{ timeMs: 0, value: 60, easing: "linear" }] },
    expressions: [{ ...wiggleY, amplitude: 0 }],
  });
  // y do keyframe (60) + wiggle 0; translate vs âncora 40 = +20% de 1920.
  const state = motionPreviewState(item, 1000);
  approx(state.keyframe.y, 60);
  approx(state.keyframe.translateYPx, 0.2 * 1920);
  const looped = motionPreviewState(textLayer({
    expressions: [{ ...loopScale, periodMs: 1000, from: 1, to: 2, pingpong: false }],
  }), 1500);
  approx(looped.keyframe.scaleFactor, 1.5);
  // Legenda ignora expressões.
  const caption = motionPreviewState(textLayer({
    isCaption: true, expressions: [loopScale],
  }), 1500);
  approx(caption.keyframe.scaleFactor, 1);
});

check("preview elemento + pai: expressão própria antes do pai, nulo com wiggle move filho", () => {
  const nullElement = {
    ...createMotionElement("null", 0, 10000),
    id: "cam", x: 50, y: 50,
    expressions: [{
      property: "x", type: "drift", enabled: true, vx: 10, vy: 0,
    } as LayerExpression],
  };
  const shape = {
    ...createMotionElement("shape", 0, 10000),
    id: "forma", x: 50, y: 50, entrance: "none" as const, parentId: "cam",
    expressions: [{ ...loopScale, periodMs: 1000, from: 1, to: 2, pingpong: false }],
  };
  const elements = [nullElement, shape];
  const state = motionElementEntranceState(
    shape, 1000, 0.25, nullParentsById(elements),
  );
  // Pai derivou +10% em 1 s: centro do filho acompanha.
  approx(state.centerX, 60);
  // Loop próprio em scale=2 no fim do período (rel 1000 -> volta a 1)...
  const mid = motionElementEntranceState(shape, 500, 0.25, nullParentsById(elements));
  approx(mid.centerX, 55);
  assert.ok(mid.transform.includes("scale(1.5)"), mid.transform);
});

check("precomp: expressão da instância viaja no nulo virtual e move o conjunto", () => {
  const definition: PrecompDefinition = {
    id: "card", name: "Card", durationMs: 3000,
    layers: [{
      type: "text",
      layer: textLayer({ id: "expressao", startMs: 0, endMs: 3000, durationMs: 3000 }),
    }],
  };
  const instance = {
    ...createPrecompInstance("inst", "card", 2000),
    expressions: [{
      property: "y", type: "loop", enabled: true, periodMs: 1000,
      from: 50, to: 60, easing: "linear", pingpong: false,
    } as LayerExpression],
  };
  const expanded = expandPrecompInstances([definition], [instance]);
  const virtualNull = expanded.elements.find(item => item.kind === "null")!;
  assert.equal(virtualNull.expressions?.[0].type, "loop");
  const resolved = resolveTransform(
    expanded.texts[0], nullParentsById(expanded.elements), 2500,
  );
  // Âncora da instância em y=55 no meio do loop: texto (y=40) desce +5.
  approx(resolved.y, 45);
  // E a cadeia de export carrega as expressões do nulo virtual.
  const chain = parentChainForExport(expanded.texts[0], expanded.elements)!;
  assert.equal(chain[0].expressions?.[0].type, "loop");
});

// ---------- normalize / validate ----------
check("normalize: lixo cai, valores clampam, pulse sem fonte cai", () => {
  const normalized = normalizeExpressions([
    { property: "y", type: "wiggle", freqHz: 99, amplitude: 500, seed: 42.6 },
    { property: "scale", type: "pulse-audio", amount: 0.2 },
    { property: "scale", type: "drift", vx: 1 },
    { property: "zzz", type: "wiggle" },
    "lixo",
  ])!;
  assert.equal(normalized.length, 1);
  const wiggle = normalized[0] as Extract<LayerExpression, { type: "wiggle" }>;
  assert.equal(wiggle.freqHz, 20);
  assert.equal(wiggle.amplitude, 100);
  assert.equal(wiggle.seed, 43);
  assert.equal(normalizeExpressions([]), undefined);
  assert.equal(normalizeExpressions("x"), undefined);
});

check("validate (ops): erros legíveis, defaults de easing/pingpong", () => {
  assert.ok("error" in validateExpressions("x"));
  assert.ok("error" in validateExpressions([{ property: "scale", type: "wiggle" }]));
  assert.ok("error" in validateExpressions([
    { property: "scale", type: "pulse-audio", amount: 0.2 },
  ]));
  assert.ok("error" in validateExpressions([
    { property: "scale", type: "drift", vx: 1 },
  ]));
  const ok = validateExpressions([
    { property: "scale", type: "loop", periodMs: 1400, from: 0.96, to: 1.04 },
  ]);
  assert.ok("expressions" in ok);
  if ("expressions" in ok) {
    const loop = ok.expressions[0] as Extract<LayerExpression, { type: "loop" }>;
    assert.equal(loop.easing, "easeInOut");
    assert.equal(loop.pingpong, true);
    assert.equal(loop.enabled, true);
  }
});

// ---------- ops da IA ----------
check("ops set_expressions/clear_expressions: texto, elemento e instância", () => {
  const element = { ...createMotionElement("shape", 0, 10000), id: "sublinhado" };
  const definition: PrecompDefinition = {
    id: "card", name: "Card", durationMs: 3000,
    layers: [{ type: "text", layer: textLayer({ id: "expressao", startMs: 0, endMs: 3000 }) }],
  };
  const instance = createPrecompInstance("inst", "card", 0);
  const context = {
    clips: [narrationClip], assets: [narrationAsset], elements: [element],
    overlays: [], precomps: [definition], precompInstances: [instance],
  };
  const result = applyAiEditOps([textLayer()], JSON.stringify({
    version: "1.0",
    ops: [
      { op: "set_expressions", id: "take", expressions: [
        { property: "y", type: "wiggle", freqHz: 1.6, amplitude: 0.8, seed: 42 },
        { property: "scale", type: "pulse-audio", assetName: "narracao.mp3", amount: 0.22, smoothing: 0.5 },
      ] },
      { op: "set_expressions", id: "sublinhado", expressions: [
        { property: "scale", type: "loop", periodMs: 1400, from: 0.96, to: 1.04 },
      ] },
      { op: "set_expressions", id: "inst", expressions: [
        { property: "x", type: "drift", vx: 1.5, vy: 0 },
      ] },
    ],
  }), context);
  assert.deepEqual(result.errors, []);
  assert.equal(result.applied, 3);
  assert.equal(result.next[0].expressions?.length, 2);
  assert.equal(result.nextElements[0].expressions?.[0].type, "loop");
  assert.equal(result.nextPrecompInstances[0].expressions?.[0].type, "drift");

  const cleared = applyAiEditOps(result.next, JSON.stringify({
    version: "1.0",
    ops: [{ op: "clear_expressions", id: "take" }],
  }), { ...context, elements: result.nextElements, precompInstances: result.nextPrecompInstances });
  assert.equal(cleared.next[0].expressions, undefined);
});

check("ops set_expressions: erros (id inexistente, pulse sem clipe, barra)", () => {
  const bar = { ...createMotionElement("progress-bar", 0, 10000), id: "barra" };
  const context = {
    clips: [], assets: [], elements: [bar], overlays: [],
    precomps: [], precompInstances: [],
  };
  const missing = applyAiEditOps([], JSON.stringify({
    ops: [{ op: "set_expressions", id: "nada", expressions: [] }],
  }), context);
  assert.ok(missing.errors[0].includes("nenhum texto"));
  const badPulse = applyAiEditOps([textLayer()], JSON.stringify({
    ops: [{ op: "set_expressions", id: "take", expressions: [
      { property: "scale", type: "pulse-audio", assetName: "sumiu.mp3", amount: 0.2 },
    ] }],
  }), context);
  assert.ok(badPulse.errors[0].includes("assetName"), badPulse.errors[0]);
  assert.equal(badPulse.next[0].expressions, undefined);
  const progress = applyAiEditOps([], JSON.stringify({
    ops: [{ op: "set_expressions", id: "barra", expressions: [
      { property: "scale", type: "loop", periodMs: 1000, from: 1, to: 2 },
    ] }],
  }), context);
  assert.ok(progress.errors[0].includes("barra de progresso"));
});

// ---------- persistência ----------
check("persistência: roundtrip de expressões (texto/elemento/instância)", () => {
  const element = {
    ...createMotionElement("shape", 0, 10000), id: "forma",
    expressions: [loopScale],
  };
  const definition: PrecompDefinition = {
    id: "card", name: "Card", durationMs: 3000,
    layers: [{ type: "text", layer: textLayer({ id: "expressao", startMs: 0, endMs: 3000, expressions: [wiggleY] }) }],
  };
  const instance = { ...createPrecompInstance("inst", "card", 0), expressions: [pulseScale] };
  const raw = serializeTtkTimeline({
    playheadMs: 0, timelineZoom: 100, activeTool: "text",
    selectedId: null, selectedMotionId: null, selectedElementId: null,
    clips: [], groups: [],
    textLayers: [textLayer({ expressions: [wiggleY, pulseScale] })],
    captions: [], motionOrder: ["take"], imageOverlays: [],
    motionElements: [element],
    precomps: [definition], precompInstances: [instance],
    captionGlobalStyle: null, session: null,
  });
  const parsed = parseTtkTimelinePayload(raw)!;
  assert.equal(parsed.textLayers[0].expressions?.length, 2);
  assert.equal(parsed.motionElements[0].expressions?.[0].type, "loop");
  assert.equal(parsed.precompInstances[0].expressions?.[0].type, "pulse-audio");
  const inner = parsed.precomps[0].layers[0];
  assert.ok(inner.type === "text" && inner.layer.expressions?.[0].type === "wiggle");
  // Payload antigo sem o campo continua válido.
  const legacy = parseTtkTimelinePayload(JSON.stringify({
    version: 1, clips: [], textLayers: [textLayer()], motionElements: [],
  }))!;
  assert.equal(legacy.textLayers[0].expressions, undefined);
  // Normalize isolado de elemento/instância também preserva.
  assert.equal(normalizeStoredMotionElements([element])[0].expressions?.length, 1);
  assert.equal(
    normalizeStoredPrecompInstances([instance], normalizeStoredPrecomps([definition]))[0]
      .expressions?.length,
    1,
  );
});

console.log(`\n${passed} testes passaram`);
