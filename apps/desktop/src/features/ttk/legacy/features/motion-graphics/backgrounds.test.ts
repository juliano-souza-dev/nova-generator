/**
 * Testes Node do fundo animado (determinismo das partículas, wrap,
 * gradiente/grade no tempo, normalize/persistência e ops da IA).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/backgrounds.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/backgrounds-test.mjs && node /tmp/backgrounds-test.mjs
 */
import assert from "node:assert/strict";
import {
  defaultBackground,
  gradientAngleAt,
  gradientColorAt,
  gradientLineAt,
  gridOffsetAt,
  normalizeBackground,
  particleAt,
  particleHash01,
  particlesAt,
  wrap,
} from "./backgrounds";
import type { BackgroundSpec } from "./backgrounds";
import { createMotionElement, motionElementLabel, normalizeStoredMotionElements } from "./elements";
import { applyAiEditOps } from "../ai-edit/ops";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const approx = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

const spec = (patch: Partial<BackgroundSpec> = {}): BackgroundSpec => ({
  ...defaultBackground(),
  ...patch,
});
const opsJson = (ops: unknown[]) => JSON.stringify({ version: "1.0", ops });

check("hash determinístico e vetores espelhados no Rust", () => {
  // Mesmos valores de backgrounds.rs (particle_hash01).
  approx(particleHash01(42, 0, 1), 0.18876113463193178, 1e-12);
  approx(particleHash01(42, 0, 2), 0.2876248399261385, 1e-12);
  approx(particleHash01(42, 1, 1), 0.6648027277551591, 1e-12);
  approx(particleHash01(7, 5, 3), 0.1745457116048783, 1e-12);
  assert.equal(particleHash01(42, 0, 1), particleHash01(42, 0, 1));
  assert.notEqual(particleHash01(42, 0, 1), particleHash01(43, 0, 1));
  for (let i = 0; i < 200; i += 1) {
    const value = particleHash01(123, i, 4);
    assert.ok(value >= 0 && value < 1);
  }
});

check("wrap sempre positivo", () => {
  approx(wrap(-1, 90), 89);
  approx(wrap(90, 90), 0);
  approx(wrap(185, 90), 5);
  approx(wrap(-185, 90), 85);
});

check("partícula: mesma entrada, mesmo resultado (scrub em qualquer ordem)", () => {
  const a = particleAt(spec(), 0, 5000, 1080, 1920);
  particleAt(spec(), 3, 9000, 1080, 1920); // outra consulta no meio
  const b = particleAt(spec(), 0, 5000, 1080, 1920);
  assert.deepEqual(a, b);
  // Vetores do padrão (seed 42) conferidos com o espelho Rust.
  const at0 = particleAt(spec(), 0, 0, 1080, 1920);
  approx(at0.y, 552.239692658186, 1e-9);
  approx(at0.radius, 9.262921527298168, 1e-9);
  approx(at0.speed, 67.46693403981627, 1e-9);
});

check("partícula sobe e faz wrap pelo topo", () => {
  const s = spec({ particleSpread: 0, particleSpeed: 100, particleSize: 5 });
  const start = particleAt(s, 0, 0, 1080, 1920);
  const later = particleAt(s, 0, 1000, 1080, 1920);
  approx(start.y - later.y, 100, 1e-9); // subiu 100 px em 1 s
  // Tempo enorme: continua dentro da caixa (com margem do raio).
  for (const timeMs of [0, 12345, 60000, 3600000]) {
    const p = particleAt(s, 7, timeMs, 1080, 1920);
    assert.ok(p.y >= -p.radius && p.y <= 1920 + p.radius, `y=${p.y}`);
    assert.ok(p.x >= -p.radius && p.x <= 1080 + p.radius, `x=${p.x}`);
  }
  // Cruzou o topo -> reaparece embaixo (y grande), sem salto de velocidade.
  const periodMs = (1920 + 10) / 100 * 1000;
  const wrapped = particleAt(s, 0, periodMs, 1080, 1920);
  approx(wrapped.y, start.y, 1e-6); // período completo volta ao início
});

check("dispersão 0 = partículas uniformes; dispersão varia", () => {
  const uniform = particlesAt(spec({ particleSpread: 0, particleCount: 20 }), 0, 1080, 1920);
  assert.ok(uniform.every(p => p.radius === spec().particleSize));
  assert.ok(uniform.every(p => p.speed === spec().particleSpeed));
  assert.ok(uniform.every(p => p.opacity === spec().particleOpacity));
  const varied = particlesAt(spec({ particleSpread: 1, particleCount: 20 }), 0, 1080, 1920);
  assert.ok(new Set(varied.map(p => p.radius.toFixed(3))).size > 5);
  assert.ok(varied.every(p => p.radius >= 0.5 && p.opacity > 0));
});

check("quantidade clampada em 300", () => {
  assert.equal(particlesAt(spec({ particleCount: 999 }), 0, 1080, 1920).length, 300);
  assert.equal(particlesAt(spec({ particleCount: 0 }), 0, 1080, 1920).length, 0);
});

check("gradiente: ângulo gira com o tempo e cores interpolam", () => {
  const s = spec({ gradientAngle: 135, gradientSpeed: 4 });
  approx(gradientAngleAt(s, 0), 135);
  approx(gradientAngleAt(s, 10000), 175);
  approx(gradientAngleAt(spec({ gradientSpeed: -4 }), 10000), 95);
  const colors = spec({ gradientColors: ["#000000", "#ff0000", "#ffffff"] });
  assert.deepEqual(gradientColorAt(colors, 0), { r: 0, g: 0, b: 0 });
  assert.deepEqual(gradientColorAt(colors, 0.5), { r: 255, g: 0, b: 0 });
  assert.deepEqual(gradientColorAt(colors, 1), { r: 255, g: 255, b: 255 });
  assert.deepEqual(gradientColorAt(colors, 0.25), { r: 127.5, g: 0, b: 0 });
  assert.deepEqual(gradientColorAt(colors, -1), { r: 0, g: 0, b: 0 }); // clamp
  const two = spec({ gradientColors: ["#000000", "#ffffff"] });
  assert.deepEqual(gradientColorAt(two, 0.5), { r: 127.5, g: 127.5, b: 127.5 });
});

check("gradiente: linha CSS (0° cima, 90° direita)", () => {
  const up = gradientLineAt(spec({ gradientAngle: 0, gradientSpeed: 0 }), 0, 1080, 1920);
  approx(up.dirX, 0, 1e-12);
  approx(up.dirY, -1, 1e-12);
  approx(up.length, 1920);
  const right = gradientLineAt(spec({ gradientAngle: 90, gradientSpeed: 0 }), 0, 1080, 1920);
  approx(right.dirX, 1, 1e-12);
  approx(right.dirY, 0, 1e-12);
  approx(right.length, 1080);
});

check("grade: offset anda na direção e faz wrap no espaçamento", () => {
  const down = spec({ gridSpacing: 90, gridSpeed: 30, gridDirection: 90 });
  assert.deepEqual(gridOffsetAt(down, 0), { x: 0, y: 0 });
  const at1s = gridOffsetAt(down, 1000);
  approx(at1s.x, 0, 1e-9);
  approx(at1s.y, 30);
  approx(gridOffsetAt(down, 3000).y, 0); // 90 px = um espaçamento
  const right = spec({ gridSpacing: 90, gridSpeed: 45, gridDirection: 0 });
  approx(gridOffsetAt(right, 1000).x, 45);
  approx(gridOffsetAt(right, 1000).y, 0, 1e-9);
  const up = spec({ gridSpacing: 90, gridSpeed: 30, gridDirection: 270 });
  approx(gridOffsetAt(up, 1000).y, 60); // -30 mod 90
  for (const timeMs of [0, 777, 60000]) {
    const offset = gridOffsetAt(spec({ gridDirection: 45 }), timeMs);
    assert.ok(offset.x >= 0 && offset.x < 90 && offset.y >= 0 && offset.y < 90);
  }
});

check("normalize completa, clampa e corrige cores/variante", () => {
  const normalized = normalizeBackground({
    variant: "nope",
    particleCount: 9999,
    particleSize: 0,
    particleColor: "verde",
    gradientColors: ["#FF0000"],
    gridSpacing: 1,
    seed: -5,
    baseOpacity: 7,
  });
  assert.equal(normalized.variant, "particles");
  assert.equal(normalized.particleCount, 300);
  assert.equal(normalized.particleSize, 1);
  assert.equal(normalized.particleColor, "#65a30d");
  assert.deepEqual(normalized.gradientColors, ["#ff0000", "#3b0764"]);
  assert.equal(normalized.gridSpacing, 24);
  assert.equal(normalized.seed, 0);
  assert.equal(normalized.baseOpacity, 1);
  assert.deepEqual(normalizeBackground(undefined), defaultBackground());
  assert.deepEqual(normalizeBackground("x"), defaultBackground());
  const three = normalizeBackground({ gradientColors: ["#000000", "#111111", "#222222", "#333333"] });
  assert.equal(three.gradientColors.length, 3);
});

check("elemento background: criação, rótulo e persistência", () => {
  const element = createMotionElement("background", 5000, 39000);
  assert.equal(element.kind, "background");
  assert.equal(element.startMs, 0); // vídeo inteiro por padrão
  assert.equal(element.endMs, 39000);
  assert.equal(element.width, 1080);
  assert.equal(element.height, 1920);
  assert.equal(element.background?.variant, "particles");
  assert.equal(motionElementLabel(element), "Fundo · Partículas");

  const stored = JSON.parse(JSON.stringify([element])) as unknown;
  const [restored] = normalizeStoredMotionElements(stored);
  assert.deepEqual(restored.background, element.background);

  // Payload antigo/sem spec: completa; glow desligado no fundo;
  // background em outro kind é descartado.
  const [legacy] = normalizeStoredMotionElements([
    { id: "f1", kind: "background", startMs: 0, endMs: 3000, glowEnabled: true },
  ]);
  assert.equal(legacy.background?.variant, "particles");
  assert.equal(legacy.glowEnabled, false);
  const [title] = normalizeStoredMotionElements([
    { id: "t1", kind: "title", startMs: 0, endMs: 3000, background: { variant: "grid" } },
  ]);
  assert.equal(title.background, undefined);
});

check("ops IA: add_element background + update parcial + null reseta", () => {
  const added = applyAiEditOps([], opsJson([
    {
      op: "add_element", id: "fundo-take", kind: "background",
      startMs: 0, durationMs: 39000,
      background: {
        variant: "particles", particleColor: "#84cc16",
        particleOpacity: 0.35, particleCount: 45, seed: 7,
      },
    },
  ]), { clips: [], assets: [], elements: [] });
  assert.deepEqual(added.errors, []);
  assert.equal(added.nextElements.length, 1);
  const fundo = added.nextElements[0];
  assert.equal(fundo.kind, "background");
  assert.equal(fundo.endMs, 39000);
  assert.equal(fundo.background?.particleColor, "#84cc16");
  assert.equal(fundo.background?.particleCount, 45);
  assert.equal(fundo.background?.seed, 7);
  assert.equal(fundo.background?.baseOpacity, 0); // padrão transparente

  const updated = applyAiEditOps([], opsJson([
    { op: "update_element", id: "fundo-take", patch: { background: { variant: "gradient", gradientSpeed: -6 } } },
  ]), { clips: [], assets: [], elements: added.nextElements });
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.nextElements[0].background?.variant, "gradient");
  assert.equal(updated.nextElements[0].background?.gradientSpeed, -6);
  // Parâmetros das partículas sobrevivem à troca de variante.
  assert.equal(updated.nextElements[0].background?.particleCount, 45);

  const reset = applyAiEditOps([], opsJson([
    { op: "update_element", id: "fundo-take", patch: { background: null } },
  ]), { clips: [], assets: [], elements: updated.nextElements });
  assert.deepEqual(reset.errors, []);
  assert.deepEqual(reset.nextElements[0].background, defaultBackground());

  // add com id existente = update (idempotente), sem duplicar.
  const again = applyAiEditOps([], opsJson([
    { op: "add_element", id: "fundo-take", kind: "background", background: { variant: "grid" } },
  ]), { clips: [], assets: [], elements: reset.nextElements });
  assert.equal(again.nextElements.length, 1);
  assert.equal(again.nextElements[0].background?.variant, "grid");
});

console.log(`\n${passed} testes passaram`);
