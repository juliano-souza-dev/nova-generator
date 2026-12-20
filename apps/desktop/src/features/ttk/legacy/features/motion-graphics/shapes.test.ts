/**
 * Testes Node das shape layers + trim paths (geometria, trim no tempo,
 * dash, ponta de seta, normalize/persistência e ops da IA).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/shapes.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/shapes-test.mjs && node /tmp/shapes-test.mjs
 */
import assert from "node:assert/strict";
import {
  arrowHeadPoints,
  defaultVectorShape,
  normalizeVectorShape,
  trimAtTime,
  trimDash,
  vectorGeometry,
  vectorPathD,
  vectorPointAt,
} from "./shapes";
import type { VectorShapeSpec } from "./shapes";
import { createTrimUnderlineElement, normalizeStoredMotionElements } from "./elements";
import type { MotionElement } from "./elements";
import { applyAiEditOps } from "../ai-edit/ops";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const approx = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

const opsJson = (ops: unknown[]) => JSON.stringify({ version: "1.0", ops });

const spec = (patch: Partial<VectorShapeSpec> = {}): VectorShapeSpec => ({
  ...defaultVectorShape("underline", "#65a30d"),
  ...patch,
});

check("comprimento: linha desconta o inset do traço", () => {
  const geo = vectorGeometry("line", spec({ strokeWidth: 12 }), 640, 64);
  approx(geo.inset, 6);
  approx(geo.length, 628);
});

check("comprimento: círculo bate com 2*pi*r; elipse entre os dois raios", () => {
  const circle = vectorGeometry("circle", spec({ strokeWidth: 10 }), 320, 320);
  approx(circle.length, 2 * Math.PI * 155, 0.01);
  const ellipse = vectorGeometry("circle", spec({ strokeWidth: 10 }), 640, 320);
  assert.ok(ellipse.length > 2 * Math.PI * 155 && ellipse.length < 2 * Math.PI * 315);
});

check("comprimento: retângulo arredondado = perímetro com cantos em arco", () => {
  const geo = vectorGeometry("rounded-rect", spec({ strokeWidth: 8, cornerRadius: 40 }), 560, 240);
  // inner 552x232; 2*(552+232) - 8*40 + 2*pi*40
  approx(geo.length, 2 * (552 + 232) - 320 + 80 * Math.PI, 0.001);
  const sharp = vectorGeometry("rounded-rect", spec({ strokeWidth: 8, cornerRadius: 0 }), 560, 240);
  approx(sharp.length, 2 * (552 + 232), 0.001);
});

check("comprimento: sublinhado curvo é maior que o reto; curva 0 = linha", () => {
  const curved = vectorGeometry("underline", spec({ strokeWidth: 12, curve: 16 }), 640, 64);
  const straight = vectorGeometry("underline", spec({ strokeWidth: 12, curve: 0 }), 640, 64);
  approx(straight.length, 628, 0.001);
  assert.ok(curved.length > straight.length && curved.length < straight.length + 4);
});

check("path SVG: sublinhado é Bezier quadrática, círculo começa no topo", () => {
  assert.match(vectorPathD("underline", spec({ curve: 16 }), 640, 64), /^M 6 24 Q 320 56 634 24$/);
  assert.match(vectorPathD("circle", spec({ strokeWidth: 10 }), 320, 320), /^M 160 5 A 155 155/);
  assert.match(vectorPathD("line", spec({ strokeWidth: 12 }), 640, 64), /^M 6 32 L 634 32$/);
});

check("pointAt: retângulo anda horário a partir da aresta superior", () => {
  const rect = spec({ strokeWidth: 8, cornerRadius: 40 });
  const start = vectorPointAt("rounded-rect", rect, 560, 240, 0);
  approx(start.x, 44); approx(start.y, 4);
  const geo = vectorGeometry("rounded-rect", rect, 560, 240);
  const topEnd = vectorPointAt("rounded-rect", rect, 560, 240, (552 - 80) / geo.length);
  approx(topEnd.x, 516, 0.01); approx(topEnd.y, 4, 0.01);
  const half = vectorPointAt("rounded-rect", rect, 560, 240, 0.5);
  approx(half.x, 516, 1); approx(half.y, 236, 1);
});

check("trim estático ignora o tempo", () => {
  const still = spec({ trimStart: 0.1, trimEnd: 0.6, trimDurationMs: 0 });
  assert.deepEqual(
    (({ start, end }) => ({ start, end }))(trimAtTime(still, 5000)),
    { start: 0.1, end: 0.6 },
  );
});

check("trim animado: delay segura, easing acelera, fim trava em 100%", () => {
  const drawing = spec({
    trimStart: 0, trimEnd: 1, trimFromStart: 0, trimFromEnd: 0,
    trimDelayMs: 200, trimDurationMs: 700, trimEasing: "easeOut",
  });
  approx(trimAtTime(drawing, 0).end, 0);
  approx(trimAtTime(drawing, 200).end, 0);
  const mid = trimAtTime(drawing, 550); // metade do tempo, easeOut adianta
  assert.ok(mid.end > 0.8 && mid.end < 0.9, `mid=${mid.end}`);
  approx(trimAtTime(drawing, 900).end, 1);
  approx(trimAtTime(drawing, 10000).end, 1);
});

check("trim animado: janela deslizante (from/to) e clamp do overshoot", () => {
  const sliding = spec({
    trimStart: 0.5, trimEnd: 1, trimFromStart: 0, trimFromEnd: 0.5,
    trimDurationMs: 1000, trimEasing: "linear",
  });
  const mid = trimAtTime(sliding, 500);
  approx(mid.start, 0.25); approx(mid.end, 0.75);
  const back = spec({ trimDurationMs: 1000, trimEasing: "easeOutBack" });
  assert.ok(trimAtTime(back, 700).end <= 1);
});

check("dash: forward e reverse espelham o intervalo visível", () => {
  const forward = trimDash("line", spec({ strokeWidth: 10, trimStart: 0.25, trimEnd: 0.75 }), 510, 40, 0);
  approx(forward.length, 500);
  approx(forward.visibleLength, 250);
  approx(forward.fromPx, 125);
  assert.equal(forward.strokeDasharray, "250 500");
  approx(forward.strokeDashoffset, -125);
  const reverse = trimDash("line", spec({ strokeWidth: 10, trimStart: 0.25, trimEnd: 0.75, direction: "reverse" }), 510, 40, 0);
  approx(reverse.fromPx, 125); // simétrico neste caso
  const reverseDraw = trimDash("line", spec({ strokeWidth: 10, trimEnd: 0.25, direction: "reverse" }), 510, 40, 0);
  approx(reverseDraw.fromPx, 375); // desenha a partir da direita
  approx(reverseDraw.toPx, 500);
});

check("ponta de seta: na borda dianteira, cresce e inverte no reverse", () => {
  const arrow = spec({ strokeWidth: 10, arrowHead: true, arrowHeadSize: 48 });
  assert.equal(arrowHeadPoints("line", arrow, 510, 120, 0)?.length, 3);
  const full = arrowHeadPoints("line", arrow, 510, 120, 0)!;
  approx(full[0].x, 505); approx(full[0].y, 60); // ponta no fim do caminho
  assert.ok(full[1].x < full[0].x && full[2].x < full[0].x);
  const none = spec({ strokeWidth: 10, arrowHead: true, trimEnd: 0 });
  assert.equal(arrowHeadPoints("line", none, 510, 120, 0), null);
  const reverse = arrowHeadPoints("line", { ...arrow, direction: "reverse" }, 510, 120, 0)!;
  approx(reverse[0].x, 5); // ponta na esquerda, apontando para a esquerda
  assert.ok(reverse[1].x > reverse[0].x);
  assert.equal(arrowHeadPoints("circle", arrow, 320, 320, 0), null);
});

check("normalize: clampa, ordena trim e desliga o que não se aplica", () => {
  const normalized = normalizeVectorShape({
    strokeColor: "verde", strokeWidth: 999, trimStart: 0.8, trimEnd: 0.2,
    fillEnabled: true, arrowHead: true, trimEasing: "bounce",
  }, "line", "#65a30d")!;
  assert.equal(normalized.strokeColor, "#65a30d");
  assert.equal(normalized.strokeWidth, 120);
  approx(normalized.trimStart, 0.2); approx(normalized.trimEnd, 0.8);
  assert.equal(normalized.fillEnabled, false); // linha não preenche
  assert.equal(normalized.arrowHead, true);
  assert.equal(normalized.trimEasing, "easeOut");
  const circle = normalizeVectorShape({ arrowHead: true, fillEnabled: true }, "circle")!;
  assert.equal(circle.arrowHead, false);
  assert.equal(circle.fillEnabled, true);
  assert.equal(normalizeVectorShape(null, "line"), undefined);
  assert.equal(normalizeVectorShape("x", "line"), undefined);
});

check("persistência: vector sobrevive ao normalize; legado continua sem vector", () => {
  const underline = createTrimUnderlineElement(1000);
  const [restored] = normalizeStoredMotionElements([JSON.parse(JSON.stringify(underline))]);
  assert.equal(restored.shape, "underline");
  assert.equal(restored.vector?.strokeColor, "#65a30d");
  assert.equal(restored.vector?.trimDurationMs, 700);
  const legacy = { ...underline, id: "legado", shape: "circle", vector: undefined };
  const [legacyRestored] = normalizeStoredMotionElements([JSON.parse(JSON.stringify(legacy))]);
  assert.equal(legacyRestored.vector, undefined);
  // vector em kind que não é shape é descartado
  const title = { ...underline, id: "titulo", kind: "title" };
  const [titleRestored] = normalizeStoredMotionElements([JSON.parse(JSON.stringify(title))]);
  assert.equal(titleRestored.vector, undefined);
});

check("ops IA: add_element com vector, update parcial mescla, null desliga", () => {
  const added = applyAiEditOps([], opsJson([{
    op: "add_element", id: "sublinhado-take", kind: "shape", shape: "underline",
    startMs: 800, durationMs: 3000, x: 50, y: 62, width: 640, height: 64,
    entrance: "none",
    vector: {
      strokeColor: "#65a30d", strokeWidth: 12, curve: 16,
      trimDurationMs: 700, trimEasing: "easeOut",
    },
  }]), { clips: [], assets: [], elements: [] });
  assert.deepEqual(added.errors, []);
  const element = added.nextElements[0];
  assert.equal(element.shape, "underline");
  assert.equal(element.vector?.trimEnd, 1);
  assert.equal(element.vector?.trimFromEnd, 0);

  const updated = applyAiEditOps([], opsJson([{
    op: "update_element", id: "sublinhado-take",
    patch: { vector: { trimEnd: 0.5, direction: "reverse" } },
  }]), { clips: [], assets: [], elements: added.nextElements });
  assert.deepEqual(updated.errors, []);
  const patched = updated.nextElements[0];
  assert.equal(patched.vector?.trimEnd, 0.5);
  assert.equal(patched.vector?.direction, "reverse");
  assert.equal(patched.vector?.strokeColor, "#65a30d"); // mesclou, não resetou
  assert.equal(patched.vector?.trimDurationMs, 700);

  const removed = applyAiEditOps([], opsJson([{
    op: "update_element", id: "sublinhado-take", patch: { vector: null },
  }]), { clips: [], assets: [], elements: updated.nextElements });
  assert.deepEqual(removed.errors, []);
  assert.equal(removed.nextElements[0].vector, undefined);
});

check("ops IA: círculo trim e seta apontando (exemplos do Take)", () => {
  const result = applyAiEditOps([], opsJson([
    {
      op: "add_element", id: "circulo-icone", kind: "shape", shape: "circle",
      startMs: 1200, durationMs: 2500, x: 50, y: 40, width: 320, height: 320,
      entrance: "none",
      vector: { strokeColor: "#ffd23f", strokeWidth: 10, trimDurationMs: 900, trimEasing: "easeInOut" },
    },
    {
      op: "add_element", id: "seta-icone", kind: "shape", shape: "line",
      startMs: 1500, durationMs: 2000, x: 72, y: 40, width: 360, height: 120,
      entrance: "none",
      vector: {
        strokeColor: "#ffffff", strokeWidth: 10, arrowHead: true, arrowHeadSize: 48,
        direction: "reverse", trimDurationMs: 500, trimEasing: "easeOut",
      },
    },
  ]), { clips: [], assets: [], elements: [] });
  assert.deepEqual(result.errors, []);
  assert.equal(result.nextElements.length, 2);
  assert.equal(result.nextElements[1].vector?.arrowHead, true);
  // elemento sem vector continua válido (forma legada)
  const legacy = applyAiEditOps([], opsJson([{
    op: "add_element", id: "forma", kind: "shape", shape: "rounded-rect", startMs: 0,
  }]), { clips: [], assets: [], elements: [] });
  assert.deepEqual(legacy.errors, []);
  assert.equal((legacy.nextElements[0] as MotionElement).vector, undefined);
});

console.log(`\n${passed} testes passaram`);
