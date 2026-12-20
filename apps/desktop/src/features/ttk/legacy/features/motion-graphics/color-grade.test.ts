/**
 * Testes Node do color grading (modelo, presets, CSS, FFmpeg, ops,
 * persistência). Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/color-grade.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/color-grade-test.mjs && node /tmp/color-grade-test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
  COLOR_GRADE_PRESET_IDS,
  COLOR_GRADE_PRESETS,
  NEUTRAL_COLOR_GRADE,
  applyColorGradePatch,
  colorGradeFromPreset,
  colorGradeToCss,
  colorGradeToFfmpeg,
  colorTemperatureKelvin,
  hasActiveColorGrade,
  normalizeColorGrade,
  resolveColorGradePreset,
} from "./color-grade";
import { applyAiEditOps } from "../ai-edit/ops";
import { parseTtkTimelinePayload, serializeTtkTimeline } from "../timeline/persistence";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ---------- presets / normalize ----------
check("presets completos, não-neutros e com rótulo pt-BR", () => {
  assert.deepEqual(COLOR_GRADE_PRESET_IDS,
    ["vivido", "cinema", "quente", "frio", "preto-e-branco", "vintage"]);
  for (const id of COLOR_GRADE_PRESET_IDS) {
    const grade = colorGradeFromPreset(id);
    assert.equal(grade.preset, id);
    assert.ok(hasActiveColorGrade(grade), id);
    assert.ok(COLOR_GRADE_PRESETS[id].label.length > 2);
    assert.deepEqual(normalizeColorGrade(grade), grade);
  }
  assert.equal(colorGradeFromPreset("preto-e-branco").saturation, -100);
  assert.ok(colorGradeFromPreset("quente").temperature > 0);
  assert.ok(colorGradeFromPreset("frio").temperature < 0);
  // Preset mantém a LUT atual.
  const withLut = normalizeColorGrade({
    contrast: 5, lutPath: "C:\\LUTs\\cinema.cube", lutIntensity: 70,
  })!;
  const preset = colorGradeFromPreset("vivido", withLut);
  assert.equal(preset.lutPath, "C:\\LUTs\\cinema.cube");
  assert.equal(preset.lutName, "cinema.cube");
  assert.equal(preset.lutIntensity, 70);
  assert.equal(resolveColorGradePreset("Vívido"), "vivido");
  assert.equal(resolveColorGradePreset("pb"), "preto-e-branco");
  assert.equal(resolveColorGradePreset("nope"), null);
});

check("normalize clampa, descarta lixo e some quando neutro", () => {
  assert.equal(normalizeColorGrade(undefined), undefined);
  assert.equal(normalizeColorGrade("quente"), undefined);
  assert.equal(normalizeColorGrade({}), undefined);
  assert.equal(normalizeColorGrade({ brightness: 0, gamma: 1 }), undefined);
  const grade = normalizeColorGrade({
    brightness: 999, contrast: -999, saturation: "muita", temperature: 40,
    hue: 720, gamma: 99, vignette: -5, preset: "desconhecido",
    lutPath: "C:/luts/nao-e-cube.png", lutIntensity: 250,
  })!;
  assert.equal(grade.brightness, 100);
  assert.equal(grade.contrast, -100);
  assert.equal(grade.saturation, 0);
  assert.equal(grade.hue, 180);
  assert.equal(grade.gamma, 3);
  assert.equal(grade.vignette, 0);
  assert.equal(grade.preset, undefined);
  assert.equal(grade.lutPath, undefined);
  assert.equal(grade.lutIntensity, 100);
  // Desligado com parâmetros fica (religar sem perder o ajuste).
  const off = normalizeColorGrade({ enabled: false, contrast: 20 })!;
  assert.equal(off.enabled, false);
  assert.equal(hasActiveColorGrade(off), false);
  // Só LUT já é grade ativo.
  assert.ok(hasActiveColorGrade(normalizeColorGrade({ lutPath: "/tmp/a.cube" })));
});

// ---------- patch das ops ----------
check("applyColorGradePatch: parcial, preset, LUT e erros estritos", () => {
  const base = colorGradeFromPreset("quente");
  const tweaked = applyColorGradePatch(base, { contrast: 30 });
  assert.ok("grade" in tweaked);
  if ("grade" in tweaked) {
    assert.equal(tweaked.grade?.contrast, 30);
    assert.equal(tweaked.grade?.temperature, base.temperature);
    assert.equal(tweaked.grade?.preset, undefined); // divergiu do preset
  }
  const fromPreset = applyColorGradePatch(base, { preset: "cinema", vignette: 10 });
  assert.ok("grade" in fromPreset);
  if ("grade" in fromPreset) {
    assert.equal(fromPreset.grade?.preset, "cinema");
    assert.equal(fromPreset.grade?.vignette, 10);
    assert.equal(fromPreset.grade?.saturation,
      COLOR_GRADE_PRESETS.cinema.params.saturation);
  }
  const lut = applyColorGradePatch(undefined,
    { lutPath: "D:/luts/filme.cube", lutIntensity: 60 });
  assert.ok("grade" in lut);
  if ("grade" in lut) {
    assert.equal(lut.grade?.lutName, "filme.cube");
    assert.equal(lut.grade?.lutIntensity, 60);
  }
  const removed = applyColorGradePatch(
    "grade" in lut ? lut.grade : undefined, { lutPath: null });
  assert.ok("grade" in removed && removed.grade === undefined);
  for (const bad of [
    { brilho: 10 }, { contrast: "alto" }, { preset: "neon" },
    { lutPath: "filme.png" }, { enabled: "sim" }, "quente", null,
  ]) {
    const result = applyColorGradePatch(undefined, bad);
    assert.ok("error" in result, JSON.stringify(bad));
  }
});

// ---------- preview CSS ----------
check("colorGradeToCss: filter, véu frio, vinheta e LUT fora do preview", () => {
  assert.deepEqual(colorGradeToCss(undefined), { hasLut: false });
  const warm = colorGradeToCss(colorGradeFromPreset("quente"));
  assert.ok(warm.filter?.includes("sepia("), warm.filter);
  assert.ok(warm.filter?.includes("saturate(1.12)"), warm.filter);
  assert.ok(warm.vignetteBackground?.includes("radial-gradient"));
  assert.equal(warm.tintBackground, undefined);
  const cold = colorGradeToCss(colorGradeFromPreset("frio"));
  assert.equal(cold.tintBackground, "rgb(70,130,255)");
  assert.ok((cold.tintOpacity ?? 0) > 0.2);
  assert.ok(!cold.filter?.includes("sepia"));
  const bw = colorGradeToCss(colorGradeFromPreset("preto-e-branco"));
  assert.ok(bw.filter?.includes("saturate(0)"), bw.filter);
  const lutOnly = colorGradeToCss(normalizeColorGrade({ lutPath: "/tmp/a.cube" }));
  assert.equal(lutOnly.hasLut, true);
  assert.equal(lutOnly.filter, undefined);
  // Gama 2 -> brightness casado no cinza médio (2^(1-1/2) = 1.414).
  const gamma = colorGradeToCss(normalizeColorGrade({ gamma: 2 }));
  assert.ok(gamma.filter?.includes("brightness(1.414)"), gamma.filter);
  // Desligado não gera filter, mas avisa a LUT.
  const off = colorGradeToCss(normalizeColorGrade({
    enabled: false, contrast: 30, lutPath: "/tmp/a.cube",
  }));
  assert.equal(off.filter, undefined);
  assert.equal(off.hasLut, true);
});

// ---------- export FFmpeg (grafo) ----------
check("colorGradeToFfmpeg: eq/hue/temperatura/vinheta/haldclut + alfa", () => {
  const grade = normalizeColorGrade({
    brightness: 10, contrast: 20, saturation: -100, temperature: 50,
    hue: 15, gamma: 1.2, vignette: 40,
  });
  const { parts, outputLabel, requiredFilters } = colorGradeToFfmpeg(
    grade, "visualraw0", { labelPrefix: "clipgrade0", boxWidth: 1080, boxHeight: 1920 },
  );
  const graph = parts.join(";\n");
  assert.ok(graph.includes("colortemperature=temperature=5100:mix=1:pl=0.5"), graph);
  assert.ok(graph.includes("eq=brightness=0.05:contrast=1.2:saturation=0:gamma=1.2"), graph);
  assert.ok(graph.includes("hue=h=15"), graph);
  assert.ok(graph.includes("vignette=angle=0.52:aspect=0.563:dither=1"), graph);
  assert.ok(graph.includes("alphaextract") && graph.includes("alphamerge"), graph);
  assert.notEqual(outputLabel, "visualraw0");
  for (const filter of ["eq", "hue", "colortemperature", "vignette", "alphamerge"]) {
    assert.ok(requiredFilters.includes(filter), filter);
  }
  assert.equal(colorTemperatureKelvin(0), 6500);
  assert.ok(colorTemperatureKelvin(100) < 4000);
  assert.ok(colorTemperatureKelvin(-100) > 9000);

  // Neutro/desligado: grafo vazio.
  for (const empty of [undefined, NEUTRAL_COLOR_GRADE,
    normalizeColorGrade({ enabled: false, contrast: 30 })]) {
    const result = colorGradeToFfmpeg(empty, "src", { labelPrefix: "g" });
    assert.equal(result.parts.length, 0);
    assert.equal(result.outputLabel, "src");
  }

  // LUT com intensidade mistura (LUT = primeiro input do blend).
  const lutGrade = normalizeColorGrade({ lutPath: "/tmp/a.cube", lutIntensity: 80 });
  assert.throws(
    () => colorGradeToFfmpeg(lutGrade, "src", { labelPrefix: "g" }),
    /lutLabel/,
  );
  const lut = colorGradeToFfmpeg(lutGrade, "src",
    { labelPrefix: "g", lutLabel: "7:v" });
  const lutGraph = lut.parts.join(";\n");
  assert.ok(lutGraph.includes("[7:v]haldclut=interp=tetrahedral"), lutGraph);
  assert.ok(lutGraph.includes("blend=all_mode=normal:all_opacity=0.8"), lutGraph);
  assert.ok(lut.requiredFilters.includes("haldclut"));
});

check("FFmpeg real renderiza o grafo do TS (LUT swap + grade + alfa)", () => {
  // Hald 512x512 que troca R<->B (o que o Rust gera a partir do .cube).
  const hald = Buffer.alloc(512 * 512 * 3);
  let offset = 0;
  for (let b = 0; b < 64; b += 1) {
    for (let g = 0; g < 64; g += 1) {
      for (let r = 0; r < 64; r += 1) {
        hald[offset] = Math.round(b * 255 / 63);
        hald[offset + 1] = Math.round(g * 255 / 63);
        hald[offset + 2] = Math.round(r * 255 / 63);
        offset += 3;
      }
    }
  }
  const haldPath = "/tmp/color-grade-test-hald.raw";
  writeFileSync(haldPath, hald);
  const grade = normalizeColorGrade({
    brightness: 5, contrast: 10, saturation: 20, temperature: 40,
    gamma: 1.1, vignette: 50, lutPath: "/tmp/swap.cube", lutIntensity: 80,
  });
  const { parts, outputLabel } = colorGradeToFfmpeg(grade, "src",
    { labelPrefix: "grade", lutLabel: "0:v", boxWidth: 64, boxHeight: 64 });
  const graph = [
    "color=c=0xff8000:s=64x64:r=30:d=0.2,format=rgba,colorchannelmixer=aa=0.5[src]",
    ...parts,
    `[${outputLabel}]format=rgba[vout]`,
  ].join(";\n");
  let stdout: Buffer;
  try {
    stdout = execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "512x512",
      "-framerate", "30", "-i", haldPath,
      "-filter_complex", graph,
      "-map", "[vout]", "-frames:v", "3",
      "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ], { stdio: "pipe", maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const err = error as { code?: string; stderr?: Buffer };
    if (err.code === "ENOENT") return; // sem ffmpeg na máquina: pula
    throw new Error(`ffmpeg falhou: ${err.stderr?.toString()}\n${graph}`);
  }
  assert.equal(stdout.length, 3 * 64 * 64 * 4);
  const center = (32 * 64 + 32) * 4;
  const pixel = [...stdout.subarray(center, center + 4)];
  assert.ok(Math.abs(pixel[3] - 128) <= 2, `alfa preservado: ${pixel}`);
  assert.ok(pixel[2] > 60, `azul da LUT swap: ${pixel}`);
});

// ---------- ops da IA ----------
function opsFixture() {
  const text = {
    id: "take", text: "TAKE", startMs: 0, endMs: 2000, durationMs: 2000,
    preset: "letters" as const, color: "#ffffff", accent: "#65d6c0",
    fontSize: 120, x: 50, y: 40, sound: "none" as const,
  };
  const caption = { ...text, id: "cap1", isCaption: true };
  const clips = [{
    id: "clip-fundo", assetId: "a1", sourceStartMs: 0, sourceEndMs: 5000,
    timelineStartMs: 0, volume: 100,
  }, {
    id: "clip-audio", assetId: "a2", sourceStartMs: 0, sourceEndMs: 5000,
    timelineStartMs: 0, volume: 100,
  }];
  const assets = [
    { id: "a1", name: "fundo-quadro.jpg", kind: "image" },
    { id: "a2", name: "narracao.mp3", kind: "audio" },
  ] as never[];
  const overlays = [{
    id: "img1", assetId: "a1", startMs: 0, endMs: 3000,
    x: 50, y: 50, width: 480, height: 480, soundVolume: 80,
  }];
  return { texts: [text, caption], clips, assets, overlays };
}

check("ops set/clear_color_grade em clipe e imagem (preset, grade, LUT)", () => {
  const f = opsFixture();
  const content = JSON.stringify({ version: "1.0", ops: [
    { op: "set_color_grade", id: "clip-fundo", preset: "quente" },
    { op: "set_color_grade", id: "clip-fundo", grade: { contrast: 18 } },
    { op: "set_color_grade", id: "img1",
      grade: { saturation: 25, vignette: 20, lutPath: "C:/luts/cinema.cube", lutIntensity: 70 } },
  ] });
  const result = applyAiEditOps(f.texts as never[], content, {
    clips: f.clips as never[], assets: f.assets, overlays: f.overlays as never[],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.applied, 3);
  const clip = result.nextClips.find(item => item.id === "clip-fundo")!;
  assert.equal(clip.colorGrade?.temperature,
    COLOR_GRADE_PRESETS.quente.params.temperature);
  assert.equal(clip.colorGrade?.contrast, 18);
  assert.equal(clip.colorGrade?.preset, undefined);
  const overlay = result.nextOverlays.find(item => item.id === "img1")!;
  assert.equal(overlay.colorGrade?.saturation, 25);
  assert.equal(overlay.colorGrade?.lutName, "cinema.cube");
  assert.equal(result.lastTouchedOverlayId, "img1");

  const cleared = applyAiEditOps(f.texts as never[], JSON.stringify({
    version: "1.0",
    ops: [{ op: "clear_color_grade", id: "clip-fundo" }],
  }), {
    clips: result.nextClips, assets: f.assets, overlays: result.nextOverlays,
  });
  assert.deepEqual(cleared.errors, []);
  assert.equal(
    cleared.nextClips.find(item => item.id === "clip-fundo")?.colorGrade,
    undefined,
  );
});

check("ops de grade rejeitam texto/legenda/áudio/id inválido/preset inválido", () => {
  const f = opsFixture();
  const content = JSON.stringify({ version: "1.0", ops: [
    { op: "set_color_grade", id: "take", preset: "quente" },
    { op: "set_color_grade", id: "cap1", preset: "quente" },
    { op: "set_color_grade", id: "clip-audio", preset: "quente" },
    { op: "set_color_grade", id: "nada", preset: "quente" },
    { op: "set_color_grade", id: "clip-fundo", preset: "neon" },
    { op: "set_color_grade", id: "clip-fundo" },
    { op: "clear_color_grade", id: "take" },
  ] });
  const result = applyAiEditOps(f.texts as never[], content, {
    clips: f.clips as never[], assets: f.assets, overlays: f.overlays as never[],
  });
  assert.equal(result.applied, 0);
  assert.equal(result.errors.length, 7);
  assert.ok(result.nextClips.every(clip => !clip.colorGrade));
});

// ---------- persistência ----------
check("persistência: grade de clipe/imagem sobrevive ao round-trip", () => {
  const state = {
    playheadMs: 0, timelineZoom: 100, activeTool: "media",
    selectedId: null, selectedMotionId: null, selectedElementId: null,
  };
  const raw = serializeTtkTimeline({
    clips: [{
      id: "c1", assetId: "a1", sourceStartMs: 0, sourceEndMs: 5000,
      timelineStartMs: 0, volume: 100,
      colorGrade: colorGradeFromPreset("cinema"),
    }],
    groups: [], textLayers: [], captions: [], motionOrder: [],
    imageOverlays: [{
      id: "o1", assetId: "a1", startMs: 0, endMs: 3000, x: 50, y: 50,
      width: 480, height: 480, soundVolume: 80,
      colorGrade: normalizeColorGrade({ temperature: 30, lutPath: "/tmp/x.cube" }),
    }],
    motionElements: [], precomps: [], precompInstances: [],
    captionGlobalStyle: null, session: state,
  } as never);
  const parsed = parseTtkTimelinePayload(raw)!;
  assert.equal(parsed.clips[0].colorGrade?.preset, "cinema");
  assert.equal(parsed.clips[0].colorGrade?.vignette,
    COLOR_GRADE_PRESETS.cinema.params.vignette);
  assert.equal(parsed.imageOverlays[0].colorGrade?.temperature, 30);
  assert.equal(parsed.imageOverlays[0].colorGrade?.lutName, "x.cube");
  // Payload antigo sem o campo continua válido.
  const legacy = JSON.parse(raw) as Record<string, unknown>;
  for (const clip of legacy.clips as Array<Record<string, unknown>>) {
    delete clip.colorGrade;
  }
  const parsedLegacy = parseTtkTimelinePayload(JSON.stringify(legacy))!;
  assert.equal(parsedLegacy.clips[0].colorGrade, undefined);
});

console.log(`\n${passed} testes passaram`);
