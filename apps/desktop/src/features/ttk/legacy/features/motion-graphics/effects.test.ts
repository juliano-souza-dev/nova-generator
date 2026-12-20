/**
 * Testes Node dos efeitos empilháveis (modelo, CSS, FFmpeg, ops,
 * persistência). Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/effects.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/effects-test.mjs && node /tmp/effects-test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  MAX_EFFECTS_PER_LAYER,
  createLayerEffect,
  effectiveStroke,
  effectsPadding,
  effectsToCss,
  effectsToFfmpeg,
  normalizeEffects,
  validateEffects,
} from "./effects";
import type { LayerEffect } from "./effects";
import { normalizeStoredMotionElements } from "./elements";
import { applyAiEditOps } from "../ai-edit/ops";
import { parseTtkTimelinePayload, serializeTtkTimeline } from "../timeline/persistence";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ---------- defaults / normalize ----------
check("defaults visíveis por tipo", () => {
  assert.deepEqual(createLayerEffect("glow"),
    { type: "glow", enabled: true, color: "#65d6c0", radius: 36, intensity: 0.9 });
  assert.equal(createLayerEffect("mask-ellipse").type, "mask-ellipse");
});

check("normalize descarta lixo, clampa e some quando vazio", () => {
  assert.equal(normalizeEffects(undefined), undefined);
  assert.equal(normalizeEffects("glow"), undefined);
  assert.equal(normalizeEffects([{ type: "nope" }, 42, null]), undefined);
  const effects = normalizeEffects([
    { type: "blur", radius: 9999 },
    { type: "glow", color: "verde", radius: -5, intensity: 7, enabled: false },
    { type: "mask-rect", x: 10, y: 20, w: 80, h: 60, feather: 999 },
  ])!;
  assert.deepEqual(effects[0], { type: "blur", enabled: true, radius: 120 });
  assert.deepEqual(effects[1],
    { type: "glow", enabled: false, color: "#65d6c0", radius: 0, intensity: 1 });
  assert.equal((effects[2] as { feather: number }).feather, 200);
  const many = normalizeEffects(
    Array.from({ length: 30 }, () => ({ type: "blur", radius: 1 })),
  )!;
  assert.equal(many.length, MAX_EFFECTS_PER_LAYER);
});

check("stroke: último ligado vence; padding cobre glow/sombra", () => {
  const stack: LayerEffect[] = [
    { type: "stroke", enabled: true, width: 4, color: "#111111" },
    { type: "stroke", enabled: true, width: 8, color: "#000000" },
    { type: "stroke", enabled: false, width: 20, color: "#222222" },
  ];
  assert.equal(effectiveStroke(stack)?.width, 8);
  assert.equal(effectsPadding([{ type: "glow", enabled: true, color: "#65d6c0", radius: 36, intensity: 1 }]), 66);
  assert.equal(effectsPadding([
    { type: "shadow", enabled: true, dx: 0, dy: 10, blur: 24, color: "#000000", opacity: 0.5 },
  ]), 57); // ceil(10 + 24*1.6) + 8
  assert.equal(effectsPadding(undefined), 0);
});

// ---------- validação das ops ----------
check("validateEffects: defaults p/ ausentes, erro p/ estrutura inválida", () => {
  const ok = validateEffects([{ type: "glow", color: "#B8F34A" }]);
  assert.ok("effects" in ok);
  if ("effects" in ok) {
    assert.deepEqual(ok.effects[0],
      { type: "glow", enabled: true, color: "#b8f34a", radius: 36, intensity: 0.9 });
  }
  for (const raw of [
    "glow",
    [{ type: "brilho" }],
    [{ type: "blur", radius: "muito" }],
    [{ type: "glow", color: "verde" }],
    [{ type: "shadow", enabled: "sim" }],
    Array.from({ length: MAX_EFFECTS_PER_LAYER + 1 }, () => ({ type: "blur" })),
  ]) {
    const result = validateEffects(raw);
    assert.ok("error" in result, JSON.stringify(raw));
  }
});

// ---------- CSS ----------
check("CSS: filter na ordem da pilha, desligado fora, escala aplicada", () => {
  const css = effectsToCss([
    { type: "shadow", enabled: true, dx: 0, dy: 10, blur: 24, color: "#000000", opacity: 0.55 },
    { type: "glow", enabled: true, color: "#65d6c0", radius: 36, intensity: 0.9 },
    { type: "blur", enabled: false, radius: 12 },
  ], 0.5);
  assert.equal(css.filter,
    "drop-shadow(0px 5px 12px rgba(0,0,0,0.55)) drop-shadow(0 0 18px rgba(101,214,192,0.9))");
  assert.equal(effectsToCss(undefined).filter, undefined);
});

check("CSS: máscara única sem feather = clip-path; com feather/várias = mask-image", () => {
  const rect = effectsToCss([
    { type: "mask-rect", enabled: true, x: 10, y: 20, w: 80, h: 60, feather: 0 },
  ]);
  assert.equal(rect.clipPath, "inset(20% 10% 20% 10%)");
  const ellipse = effectsToCss([
    { type: "mask-ellipse", enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 0 },
  ]);
  assert.equal(ellipse.clipPath, "ellipse(40% 40% at 50% 50%)");
  const feathered = effectsToCss([
    { type: "mask-ellipse", enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 24 },
  ], 0.5);
  assert.ok(feathered.maskImage?.includes("radial-gradient(ellipse 40% 40% at 50% 50%"));
  assert.ok(feathered.maskImage?.includes("calc(100% - 6px)"));
  const both = effectsToCss([
    { type: "mask-rect", enabled: true, x: 0, y: 20, w: 100, h: 60, feather: 0 },
    { type: "mask-ellipse", enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 0 },
  ]);
  assert.ok(both.maskImage && both.maskComposite?.includes("intersect"));
});

check("CSS: stroke só com allowStroke", () => {
  const stack: LayerEffect[] = [{ type: "stroke", enabled: true, width: 6, color: "#000000" }];
  assert.equal(effectsToCss(stack, 0.5).WebkitTextStroke, undefined);
  assert.equal(effectsToCss(stack, 0.5, { allowStroke: true }).WebkitTextStroke, "3px #000000");
});

// ---------- FFmpeg ----------
const takeStack: LayerEffect[] = [
  { type: "glow", enabled: true, color: "#65d6c0", radius: 36, intensity: 0.9 },
  { type: "shadow", enabled: true, dx: 0, dy: 10, blur: 24, color: "#000000", opacity: 0.55 },
  { type: "mask-ellipse", enabled: true, x: 10, y: 10, w: 80, h: 80, feather: 24 },
  { type: "blur", enabled: true, radius: 6 },
];

check("FFmpeg: gblur/alphamerge/blend espelham effects.rs", () => {
  const { parts, outputLabel, requiredFilters } = effectsToFfmpeg(takeStack, "src", {
    boxWidth: 640, boxHeight: 640, durationSeconds: 2,
    maskBox: { x: 0, y: 0, width: 640, height: 640 }, labelPrefix: "fx",
  });
  const graph = parts.join(";\n");
  assert.ok(graph.includes("gblur=sigma=18"), "glow sigma=radius/2");
  assert.ok(graph.includes("gblur=sigma=12"), "shadow sigma=blur/2");
  assert.ok(graph.includes("overlay=0:10"), "shadow offset");
  assert.ok(graph.includes("blend=all_mode=multiply"), "mask blend");
  assert.ok(graph.includes("gblur=sigma=6"), "blur sigma=radius");
  assert.ok(requiredFilters.includes("alphamerge") && requiredFilters.includes("geq"));
  assert.notEqual(outputLabel, "src");
  const empty = effectsToFfmpeg(
    [{ type: "stroke", enabled: true, width: 6, color: "#000000" }], "src",
    { boxWidth: 10, boxHeight: 10, durationSeconds: 1, maskBox: { x: 0, y: 0, width: 10, height: 10 }, labelPrefix: "fx" },
  );
  assert.equal(empty.parts.length, 0);
  assert.equal(empty.outputLabel, "src");
});

check("FFmpeg real renderiza a pilha gerada pelo TS", () => {
  const { parts, outputLabel } = effectsToFfmpeg(takeStack, "src", {
    boxWidth: 320, boxHeight: 568, durationSeconds: 1,
    maskBox: { x: 0, y: 0, width: 320, height: 568 }, labelPrefix: "fx",
  });
  const graph = [
    "color=c=black:s=320x568:r=30:d=1[base]",
    "color=c=0x65d6c0:s=320x568:r=30:d=1,format=rgba,drawbox=x=60:y=184:w=200:h=200:color=white@1:t=fill[src]",
    ...parts,
    `[base][${outputLabel}]overlay=0:0:format=auto:eof_action=pass:shortest=0[mix]`,
    "[mix]format=yuv420p[vout]",
  ].join(";\n");
  try {
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-filter_complex", graph,
      "-map", "[vout]", "-frames:v", "30", "-f", "null", "-",
    ], { stdio: "pipe" });
  } catch (error) {
    const err = error as { code?: string; stderr?: Buffer };
    if (err.code === "ENOENT") return; // sem ffmpeg na máquina: pula
    throw new Error(`ffmpeg falhou: ${err.stderr?.toString()}\n${graph}`);
  }
});

// ---------- ops da IA ----------
function opsFixture() {
  const text = {
    id: "take", text: "TAKE", startMs: 0, endMs: 2000, durationMs: 2000,
    preset: "letters" as const, color: "#ffffff", accent: "#65d6c0",
    fontSize: 120, x: 50, y: 40, sound: "none" as const,
  };
  const caption = { ...text, id: "cap1", isCaption: true };
  const elements = normalizeStoredMotionElements([
    { id: "titulo", kind: "title", text: "Oi", startMs: 0, endMs: 3000 },
    { id: "barra", kind: "progress-bar", text: "", startMs: 0, endMs: 10000 },
    { id: "forma", kind: "shape", text: "", startMs: 0, endMs: 3000 },
  ]);
  const clips = [{
    id: "clip-img", assetId: "a1", sourceStartMs: 0, sourceEndMs: 5000,
    timelineStartMs: 0, volume: 100,
  }, {
    id: "clip-audio", assetId: "a2", sourceStartMs: 0, sourceEndMs: 5000,
    timelineStartMs: 0, volume: 100,
  }];
  const assets = [
    { id: "a1", name: "cena.jpg", kind: "image" },
    { id: "a2", name: "narracao.mp3", kind: "audio" },
  ] as never[];
  const overlays = [{
    id: "img1", assetId: "a1", startMs: 0, endMs: 3000,
    x: 50, y: 50, width: 480, height: 480, soundVolume: 80,
  }];
  return { texts: [text, caption], elements, clips, assets, overlays };
}

check("ops set/add/clear_effects em texto, elemento, clipe e imagem", () => {
  const f = opsFixture();
  const content = JSON.stringify({ version: "1.0", ops: [
    { op: "set_effects", id: "take", effects: [
      { type: "glow", color: "#65d6c0", radius: 36, intensity: 0.9 },
      { type: "stroke", width: 6, color: "#000000" },
    ] },
    { op: "add_effect", id: "take", effect: { type: "shadow", dy: 10 } },
    { op: "set_effects", id: "img1", effects: [
      { type: "mask-ellipse", x: 5, y: 5, w: 90, h: 90, feather: 24 },
    ] },
    { op: "add_effect", id: "clip-img", effect: { type: "blur", radius: 8 } },
    { op: "set_effects", id: "titulo", effects: [{ type: "stroke", width: 4 }] },
    { op: "clear_effects", id: "forma" },
  ] });
  const result = applyAiEditOps(f.texts as never, content, {
    clips: f.clips as never, assets: f.assets,
    elements: f.elements, overlays: f.overlays as never,
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.applied, 6);
  const take = result.next.find(item => item.id === "take")!;
  assert.equal(take.effects?.length, 3);
  assert.equal(take.effects?.[2].type, "shadow");
  assert.equal(result.nextOverlays[0].effects?.[0].type, "mask-ellipse");
  assert.equal(result.lastTouchedOverlayId, "img1");
  assert.equal(result.nextClips[0].effects?.[0].type, "blur");
  assert.equal(result.nextElements.find(item => item.id === "titulo")?.effects?.[0].type, "stroke");
});

check("ops de efeitos: erros claros e nada aplica", () => {
  const f = opsFixture();
  const cases: Array<[unknown, RegExp]> = [
    [{ op: "set_effects", id: "nada", effects: [] }, /nenhum texto/],
    [{ op: "set_effects", id: "cap1", effects: [] }, /legendas não aceitam/],
    [{ op: "set_effects", id: "barra", effects: [] }, /barra de progresso/],
    [{ op: "set_effects", id: "clip-audio", effects: [] }, /áudio não aceita/],
    [{ op: "add_effect", id: "img1", effect: { type: "stroke", width: 4 } }, /contorno.*só vale/],
    [{ op: "set_effects", id: "take", effects: [{ type: "brilho" }] }, /desconhecido/],
    [{ op: "add_effect", id: "take" }, /falta o "effect"/],
    [{ op: "clear_effects" }, /falta o "id"/],
  ];
  for (const [op, pattern] of cases) {
    const result = applyAiEditOps(f.texts as never,
      JSON.stringify({ version: "1.0", ops: [op] }),
      { clips: f.clips as never, assets: f.assets, elements: f.elements, overlays: f.overlays as never });
    assert.equal(result.applied, 0, JSON.stringify(op));
    assert.ok(pattern.test(result.errors.join(" ")), `${JSON.stringify(op)} -> ${result.errors}`);
  }
});

// ---------- persistência ----------
check("persistência: efeitos sobrevivem ao round-trip e normalize na leitura", () => {
  const f = opsFixture();
  const raw = serializeTtkTimeline({
    clips: [{ ...f.clips[0], effects: [{ type: "blur", enabled: true, radius: 999 }] }] as never,
    groups: [],
    textLayers: [{ ...f.texts[0], effects: takeStack }] as never,
    captions: [{ ...f.texts[1], effects: takeStack }] as never,
    motionOrder: ["take", "cap1"],
    imageOverlays: [{ ...f.overlays[0], effects: [{ type: "mask-ellipse", enabled: true, x: 5, y: 5, w: 90, h: 90, feather: 24 }] }] as never,
    motionElements: f.elements.map(item => item.id === "forma"
      ? { ...item, effects: [{ type: "glow", enabled: true, color: "#65d6c0", radius: 36, intensity: 0.9 }] as LayerEffect[] }
      : item),
    captionGlobalStyle: null,
    session: null,
  });
  const parsed = parseTtkTimelinePayload(raw)!;
  assert.equal(parsed.textLayers[0].effects?.length, 4);
  assert.equal(parsed.captions[0].effects, undefined, "legenda perde efeitos na leitura");
  assert.equal((parsed.clips[0].effects?.[0] as { radius: number }).radius, 120, "clamp na leitura");
  assert.equal(parsed.imageOverlays[0].effects?.[0].type, "mask-ellipse");
  assert.equal(parsed.motionElements.find(item => item.id === "forma")?.effects?.[0].type, "glow");
  assert.equal(parsed.motionElements.find(item => item.id === "barra")?.effects, undefined);
});

console.log(`\n${passed} testes de efeitos passaram.`);
