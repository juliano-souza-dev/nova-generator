/**
 * Testes Node do painel Animação 2.5D. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/animation-2-5d.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/animation-2-5d-test.mjs && node /tmp/animation-2-5d-test.mjs
 */
import assert from "node:assert/strict";
import {
  ANIM_25D_PRESETS, anim25dTransformAt, applyAnim25d, deriveOnsetMarkers,
  normalizeAnim25dConfig, syncElementsToOnsets,
} from "./animation-2-5d";
import { createMotionElement, motionElementEntranceState, normalizeStoredMotionElements } from "./elements";
import type { MotionGraphic } from "./model";

let passed = 0;
function check(name: string, fn: () => void) { fn(); passed += 1; console.log(`ok - ${name}`); }

check("5 presets nomeados do catálogo", () => {
  assert.deepEqual(ANIM_25D_PRESETS.map(p => p.code),
    ["ANIM-01", "ANIM-06", "ANIM-07", "ANIM-08", "ANIM-09"]);
});

check("config normaliza e Modo IA nasce ligado", () => {
  const c = normalizeAnim25dConfig({ preset: "anim-99", camera: { dolly: 9, parallax: -1 } });
  assert.equal(c.preset, "anim-07");
  assert.equal(c.camera.dolly, 1);
  assert.equal(c.camera.parallax, 0);
  assert.equal(c.aiMode, true);
});

check("parallax: camada perto desloca/escala mais que longe", () => {
  const base = { preset: "anim-07", parallax: 1, dolly: 1, panX: 1, panY: 0, orbit: 0 };
  const near = anim25dTransformAt({ ...base, depthZ: 3 }, 1);
  const far = anim25dTransformAt({ ...base, depthZ: -3 }, 1);
  assert.ok(Math.abs(near.xPx) > Math.abs(far.xPx));
  assert.ok(near.scale > far.scale);
  assert.equal(anim25dTransformAt({ ...base, depthZ: 3 }, 0).scale, 1);
});

check("aplicar preset marca profundidade por tipo sem apagar manual", () => {
  const bg = createMotionElement("background", 0, 10000);
  const card = { ...createMotionElement("lower-third", 2000, 6000), text: "Card" };
  const out = applyAnim25d([bg, card], { preset: "anim-01" });
  assert.equal(out[0].anim25d?.depthZ, -3);
  assert.equal(out[1].anim25d?.depthZ, 2);
  assert.equal(out[1].anim25d?.preset, "anim-01");
  assert.equal(out[1].entrance, "pop");
  assert.equal(out[1].text, "Card");
});

check("refazer só a cena não toca fora do intervalo", () => {
  const a = createMotionElement("title", 0, 4000);
  const b = createMotionElement("title", 5000, 9000);
  const out = applyAnim25d([a, b], { preset: "anim-08" }, { startMs: 4000, endMs: 10000 });
  assert.equal(out[0].anim25d, undefined);
  assert.equal(out[1].anim25d?.preset, "anim-08");
});

check("onsets vêm das palavras alinhadas da legenda", () => {
  const caption = {
    id: "cap1", isCaption: true, text: "I have a reservation", startMs: 1000, endMs: 3000,
    captionWords: [
      { text: "I", startMs: 1000, endMs: 1200 },
      { text: "reservation", startMs: 1800, endMs: 2600 },
    ],
  } as MotionGraphic;
  const markers = deriveOnsetMarkers([caption]);
  assert.deepEqual(markers.map(m => m.atMs), [1000, 1800]);
  assert.equal(markers[1].label, "reservation");
});

check("sincronizar empurra card adiantado pro onset exato", () => {
  const card = { ...createMotionElement("lower-third", 1400, 3600), text: "reservation", startMs: 1400, endMs: 5000 };
  const markers = [{ id: "m1", atMs: 1800, label: "reservation", source: "caption-word" as const }];
  const { elements, corrections } = syncElementsToOnsets([card], markers);
  assert.equal(elements[0].startMs, 1800);
  assert.equal(elements[0].endMs, 5400);
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].fromMs, 1400);
});

check("elemento no onset ou longe dele não mexe", () => {
  const onTime = createMotionElement("title", 1800, 5000);
  const early = createMotionElement("title", 0, 5000);
  const markers = [{ id: "m1", atMs: 1800, label: "x", source: "caption" as const }];
  const { corrections } = syncElementsToOnsets([onTime, early], markers);
  assert.equal(corrections.length, 0);
});

check("tag 2.5D sobrevive ao normalize de persistência", () => {
  const card = applyAnim25d([createMotionElement("title", 0, 5000)], { preset: "anim-09" })[0];
  const restored = normalizeStoredMotionElements([JSON.parse(JSON.stringify(card))]);
  assert.equal(restored[0].anim25d?.preset, "anim-09");
  assert.equal(restored[0].anim25d?.depthZ, 1);
});

check("preview DOM anima parallax ao longo da cena", () => {
  const card = applyAnim25d(
    [{ ...createMotionElement("lower-third", 0, 10000), entrance: "none" as const }],
    { preset: "anim-07", camera: { dolly: 1, panX: 1, panY: 0, orbit: 0, parallax: 1 } },
  )[0];
  const start = motionElementEntranceState(card, 0, 1);
  const end = motionElementEntranceState(card, 10000, 1);
  assert.notEqual(start.transform, end.transform);
  assert.match(end.transform, /scale\(1\.1/);
});

console.log(`\n${passed} testes passaram`);
