/**
 * Testes Node dos keyframes (interpolação, composição, ops, persistência).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/keyframes.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/keyframes-test.mjs && node /tmp/keyframes-test.mjs
 */
import assert from "node:assert/strict";
import {
  applyKeyframes,
  keyframeEasingValue,
  normalizeKeyframes,
  removeKeyframe,
  sampleKeyframes,
  upsertKeyframe,
} from "./keyframes";
import type { LayerKeyframes } from "./keyframes";
import { motionPreviewState } from "./model";
import type { MotionGraphic } from "./model";
import { motionElementEntranceState, normalizeStoredMotionElements } from "./elements";
import type { MotionElement } from "./elements";
import { applyAiEditOps } from "../ai-edit/ops";
import { parseTtkTimelinePayload, serializeTtkTimeline } from "../timeline/persistence";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const approx = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

// ---------- easings ----------
check("easings: pontas 0 e 1", () => {
  for (const easing of ["linear", "easeIn", "easeOut", "easeInOut", "easeOutExpo", "easeOutBack"] as const) {
    approx(keyframeEasingValue(easing, 0), 0, 1e-9);
    approx(keyframeEasingValue(easing, 1), 1, 1e-9);
    approx(keyframeEasingValue(easing, -1), 0, 1e-9);
    approx(keyframeEasingValue(easing, 2), 1, 1e-9);
  }
});
check("easings: valores conhecidos", () => {
  approx(keyframeEasingValue("linear", 0.3), 0.3);
  approx(keyframeEasingValue("easeIn", 0.5), 0.125);
  approx(keyframeEasingValue("easeOut", 0.5), 0.875);
  approx(keyframeEasingValue("easeInOut", 0.5), 0.5);
  approx(keyframeEasingValue("easeInOut", 0.25), 0.0625);
  assert.ok(keyframeEasingValue("easeOutExpo", 0.3) > 0.85, "expo sobe rápido");
});
check("easeOutBack: overshoot > 1 no meio", () => {
  const peak = Math.max(...Array.from({ length: 101 }, (_, i) => keyframeEasingValue("easeOutBack", i / 100)));
  assert.ok(peak > 1.09 && peak < 1.11, `pico ${peak}`);
});

// ---------- sampleKeyframes ----------
const takeScale = [
  { timeMs: 0, value: 0.8, easing: "easeOutBack" as const },
  { timeMs: 350, value: 1.05, easing: "easeOut" as const },
  { timeMs: 600, value: 1, easing: "linear" as const },
];
check("sample: antes/entre/depois (TAKE 0.8 -> 1.05 -> 1)", () => {
  assert.equal(sampleKeyframes(undefined, 0), undefined);
  assert.equal(sampleKeyframes([], 0), undefined);
  approx(sampleKeyframes(takeScale, -100)!, 0.8);
  approx(sampleKeyframes(takeScale, 0)!, 0.8);
  assert.ok(sampleKeyframes(takeScale, 245)! > 1.05, "overshoot passa do alvo");
  approx(sampleKeyframes(takeScale, 350)!, 1.05);
  const settling = sampleKeyframes(takeScale, 475)!;
  assert.ok(settling < 1.05 && settling > 1, `assentando: ${settling}`);
  approx(sampleKeyframes(takeScale, 600)!, 1);
  approx(sampleKeyframes(takeScale, 5000)!, 1);
});
check("sample: easing é do keyframe de saída", () => {
  const track = [
    { timeMs: 0, value: 0, easing: "easeIn" as const },
    { timeMs: 1000, value: 10, easing: "linear" as const },
  ];
  approx(sampleKeyframes(track, 500)!, 1.25);
});
check("sample: track de 1 keyframe é constante", () => {
  const track = [{ timeMs: 200, value: 42, easing: "linear" as const }];
  approx(sampleKeyframes(track, 0)!, 42);
  approx(sampleKeyframes(track, 9999)!, 42);
});

// ---------- applyKeyframes / composição ----------
check("apply: sem keyframes devolve a base intacta", () => {
  const state = applyKeyframes({ x: 50, y: 72, scale: 0.5, rotation: 0, opacity: 0.8 }, undefined, 100);
  assert.deepEqual(
    { x: state.x, y: state.y, scale: state.scale, rotation: state.rotation, opacity: state.opacity },
    { x: 50, y: 72, scale: 0.5, rotation: 0, opacity: 0.8 },
  );
  assert.equal(state.hasKeyframes, false);
});
check("apply: escala/opacidade multiplicam, x/y substituem, rotação soma", () => {
  const keyframes: LayerKeyframes = {
    scale: takeScale,
    opacity: [
      { timeMs: 0, value: 0, easing: "easeOutExpo" },
      { timeMs: 400, value: 1, easing: "linear" },
    ],
    y: [
      { timeMs: 0, value: 78, easing: "easeOutExpo" },
      { timeMs: 500, value: 68, easing: "linear" },
    ],
    rotation: [
      { timeMs: 0, value: -8, easing: "easeInOut" },
      { timeMs: 600, value: 0, easing: "linear" },
    ],
  };
  // Base = preset pop no meio da entrada (escala 0.675) + fade parcial.
  const state = applyKeyframes({ x: 50, y: 68, scale: 0.675, rotation: 0, opacity: 0.5 }, keyframes, 350);
  approx(state.scale, 0.675 * 1.05);
  approx(state.opacity, 0.5 * sampleKeyframes(keyframes.opacity, 350)!);
  assert.ok(state.y > 68 && state.y < 69, `y quase no alvo: ${state.y}`);
  approx(state.translateYPx, (state.y - 68) / 100 * 1920);
  assert.ok(state.rotation < 0 && state.rotation > -8);
  assert.equal(state.hasKeyframes, true);
});
check("apply: overshoot não gera escala/opacidade fora da faixa", () => {
  const keyframes: LayerKeyframes = {
    scale: [
      { timeMs: 0, value: 1, easing: "easeOutBack" },
      { timeMs: 500, value: 0, easing: "linear" },
    ],
    opacity: [
      { timeMs: 0, value: 0, easing: "easeOutBack" },
      { timeMs: 500, value: 1, easing: "linear" },
    ],
  };
  const state = applyKeyframes({ x: 50, y: 50, scale: 1, rotation: 0, opacity: 1 }, keyframes, 350);
  assert.ok(state.scale >= 0, `escala ${state.scale}`);
  assert.ok(state.opacity <= 1, `opacidade ${state.opacity}`);
});

// ---------- normalize / upsert / remove ----------
check("normalize: descarta inválidos, ordena, dedupe, clampa", () => {
  const normalized = normalizeKeyframes({
    scale: [
      { timeMs: 500, value: 99, easing: "linear" },
      { timeMs: 0, value: 0.8, easing: "easeOutBack" },
      { timeMs: 500, value: 1.2, easing: "easeOut" },
      { timeMs: -50, value: 1, easing: "linear" },
      { timeMs: "x", value: 1, easing: "linear" },
      { timeMs: 100, value: Number.NaN, easing: "linear" },
      { timeMs: 100, value: 1, easing: "bounce" },
      "lixo",
    ],
    opacity: [{ timeMs: 0, value: 7, easing: "linear" }],
    bogus: [{ timeMs: 0, value: 1, easing: "linear" }],
  });
  assert.deepEqual(normalized?.scale, [
    { timeMs: 0, value: 1, easing: "linear" },
    { timeMs: 500, value: 1.2, easing: "easeOut" },
  ]);
  assert.deepEqual(normalized?.opacity, [{ timeMs: 0, value: 1, easing: "linear" }]);
  assert.equal(normalizeKeyframes(undefined), undefined);
  assert.equal(normalizeKeyframes({ scale: [] }), undefined);
  assert.equal(normalizeKeyframes("x"), undefined);
});
check("upsert/remove", () => {
  let keyframes = upsertKeyframe(undefined, "scale", { timeMs: 0, value: 0.8, easing: "easeOutBack" });
  keyframes = upsertKeyframe(keyframes, "scale", { timeMs: 350, value: 1.05, easing: "easeOut" });
  keyframes = upsertKeyframe(keyframes, "scale", { timeMs: 350, value: 1.1, easing: "linear" });
  assert.equal(keyframes?.scale?.length, 2);
  approx(keyframes!.scale![1].value, 1.1);
  keyframes = removeKeyframe(keyframes, "scale", 0);
  assert.equal(keyframes?.scale?.length, 1);
  assert.equal(removeKeyframe(keyframes, "scale", null), undefined);
});

// ---------- preview de texto ----------
function textLayer(patch: Partial<MotionGraphic>): MotionGraphic {
  return {
    id: "take", text: "TAKE", startMs: 1000, endMs: 4000, durationMs: 3000,
    preset: "pop", color: "#fff", accent: "#0f0", fontSize: 120, x: 50, y: 50,
    sound: "none", ...patch,
  };
}
check("preview texto: keyframes compõem com pop sem quebrar sem keyframes", () => {
  const plain = motionPreviewState(textLayer({}), 1000);
  assert.equal(plain.keyframe.hasKeyframes, false);
  approx(plain.keyframe.scaleFactor, 1);
  const animated = motionPreviewState(textLayer({ keyframes: { scale: takeScale } }), 1350);
  approx(animated.keyframe.scaleFactor, 1.05);
  assert.ok(animated.transform.includes("scale("), "preset continua no transform");
  const words = motionPreviewState(
    textLayer({ preset: "words", text: "take a picture", keyframes: { scale: takeScale } }),
    1350,
  );
  assert.ok(words.units && words.units.length > 0, "animador por palavra intacto");
  approx(words.keyframe.scaleFactor, 1.05);
});

// ---------- preview de elemento ----------
function element(patch: Partial<MotionElement>): MotionElement {
  return {
    id: "el", kind: "title", text: "TAKE", startMs: 0, endMs: 3000, x: 50, y: 30,
    width: 972, height: 240, fontSize: 96, color: "#fff", accentColor: "#ff0",
    backgroundColor: "#000", opacity: 1, shape: "rounded-rect", entrance: "pop",
    entranceDurationMs: 600, progressPosition: "bottom", glowEnabled: false,
    glowColor: "#22d3ee", glowRadius: 28, glowIntensity: 0.85, glowPulse: false,
    ...patch,
  };
}
check("preview elemento: pop × escala de keyframe, slide + y de keyframe", () => {
  const plain = motionElementEntranceState(element({}), 300, 0.25);
  assert.ok(plain.transform.includes("scale(0.91875)"), plain.transform);
  const animated = motionElementEntranceState(
    element({ keyframes: { scale: takeScale, rotation: [{ timeMs: 0, value: -6, easing: "linear" }, { timeMs: 600, value: 0, easing: "linear" }] } }),
    350, 0.25,
  );
  assert.ok(animated.transform.includes("rotate(-2.5deg)"), animated.transform);
  const popAt350 = 0.35 + 0.65 * (1 - Math.pow(1 - 350 / 600, 3));
  assert.ok(animated.transform.includes(`scale(${popAt350 * 1.05})`), animated.transform);
  const faded = motionElementEntranceState(
    element({ entrance: "fade", opacity: 0.8, keyframes: { opacity: [{ timeMs: 0, value: 0.5, easing: "linear" }] } }),
    600, 0.25,
  );
  approx(faded.opacity, 0.4);
});

// ---------- ops da IA ----------
check("ops: set_keyframes/clear_keyframes em texto e elemento", () => {
  const result = applyAiEditOps(
    [textLayer({})],
    JSON.stringify({
      version: "1.0",
      ops: [
        { op: "set_keyframes", id: "take", property: "scale", keyframes: takeScale },
        { op: "set_keyframes", id: "titulo", property: "y", keyframes: [
          { timeMs: 0, value: 36, easing: "easeOutExpo" },
          { timeMs: 500, value: 30 },
        ] },
      ],
    }),
    { clips: [], assets: [], elements: [element({ id: "titulo" })] },
  );
  assert.equal(result.applied, 2);
  assert.deepEqual(result.errors, []);
  assert.equal(result.next[0].keyframes?.scale?.length, 3);
  assert.equal(result.nextElements[0].keyframes?.y?.[1].easing, "easeOut", "easing ausente assume easeOut");
  assert.equal(result.lastTouchedId, "take");
  assert.equal(result.lastTouchedElementId, "titulo");

  const cleared = applyAiEditOps(
    result.next,
    JSON.stringify({ ops: [
      { op: "clear_keyframes", id: "take", property: "scale" },
      { op: "clear_keyframes", id: "titulo" },
    ] }),
    { clips: [], assets: [], elements: result.nextElements },
  );
  assert.equal(cleared.applied, 2);
  assert.equal(cleared.next[0].keyframes, undefined);
  assert.equal(cleared.nextElements[0].keyframes, undefined);
});
check("ops: erros de validação não aplicam nem derrubam", () => {
  const result = applyAiEditOps(
    [textLayer({})],
    JSON.stringify({ ops: [
      { op: "set_keyframes", id: "sumiu", property: "scale", keyframes: takeScale },
      { op: "set_keyframes", id: "take", property: "cor", keyframes: takeScale },
      { op: "set_keyframes", id: "take", property: "scale", keyframes: [] },
      { op: "set_keyframes", id: "take", property: "scale", keyframes: [{ timeMs: -1, value: 1, easing: "linear" }] },
      { op: "set_keyframes", id: "take", property: "scale", keyframes: [{ timeMs: 0, value: 1, easing: "bounce" }] },
      { op: "set_keyframes", id: "barra", property: "scale", keyframes: takeScale },
      { op: "clear_keyframes", property: "scale" },
    ] }),
    { clips: [], assets: [], elements: [element({ id: "barra", kind: "progress-bar" })] },
  );
  assert.equal(result.applied, 0);
  assert.equal(result.errors.length, 7, result.errors.join(" | "));
  assert.equal(result.next[0].keyframes, undefined);
});

// ---------- persistência ----------
check("persistência: keyframes sobrevivem serialize/parse, inválidos caem", () => {
  const raw = serializeTtkTimeline({
    clips: [], groups: [],
    textLayers: [textLayer({ keyframes: { scale: takeScale } })],
    captions: [],
    motionOrder: ["take"],
    imageOverlays: [],
    motionElements: [element({ id: "titulo", keyframes: { y: [{ timeMs: 0, value: 36, easing: "easeOutExpo" }] } })],
    captionGlobalStyle: null,
    session: null,
  });
  const parsed = parseTtkTimelinePayload(raw);
  assert.equal(parsed?.textLayers[0].keyframes?.scale?.length, 3);
  assert.equal(parsed?.motionElements[0].keyframes?.y?.[0].value, 36);

  const dirty = JSON.parse(raw);
  dirty.textLayers[0].keyframes = { scale: [{ timeMs: "x", value: 1, easing: "linear" }] };
  dirty.motionElements[0].keyframes = { rotation: [{ timeMs: 0, value: 99999, easing: "linear" }] };
  const reparsed = parseTtkTimelinePayload(JSON.stringify(dirty));
  assert.equal(reparsed?.textLayers[0].keyframes, undefined);
  assert.equal(reparsed?.motionElements[0].keyframes?.rotation?.[0].value, 3600);
  assert.equal(normalizeStoredMotionElements([{ ...element({}), keyframes: { scale: takeScale } }])[0].keyframes?.scale?.length, 3);
});

console.log(`\n${passed} testes passaram`);
