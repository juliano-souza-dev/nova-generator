/**
 * Testes Node de null objects + parenting (parenting.ts, elements.ts,
 * persistência e ops da IA). Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/parenting.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/parenting-test.mjs && node /tmp/parenting-test.mjs
 */
import assert from "node:assert/strict";
import {
  collectParentChain,
  normalizeParentLinks,
  nullParentsById,
  resolveParentTransform,
  resolveTransform,
  validateParentAssignment,
} from "./parenting";
import type { NullLayer, ParentableLayer } from "./parenting";
import {
  createMotionElement,
  motionElementEntranceState,
  normalizeStoredMotionElements,
} from "./elements";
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

const nullLayer = (patch: Partial<NullLayer> & { id: string }): NullLayer => ({
  kind: "null", x: 50, y: 50, startMs: 0, scale: 1, rotation: 0, opacity: 1, ...patch,
});
const child = (patch: Partial<ParentableLayer> = {}): ParentableLayer => ({
  id: "filho", x: 50, y: 30, startMs: 0, ...patch,
});

// ---------- identidade / sem pai ----------
check("sem pai: resolveTransform é a própria camada + keyframes", () => {
  const resolved = resolveTransform(child({
    keyframes: {
      y: [{ timeMs: 0, value: 78, easing: "linear" }, { timeMs: 500, value: 68, easing: "linear" }],
      scale: [{ timeMs: 0, value: 0.8, easing: "linear" }],
      rotation: [{ timeMs: 0, value: 10, easing: "linear" }],
      opacity: [{ timeMs: 0, value: 0.5, easing: "linear" }],
    },
  }), {}, 250);
  approx(resolved.x, 50);
  approx(resolved.y, 73);
  approx(resolved.scale, 0.8);
  approx(resolved.rotation, 10);
  approx(resolved.opacity, 0.5);
  assert.equal(resolved.hasParent, false);
});

check("nulo parado (escala 1, rotação 0): vincular não faz pular", () => {
  const parents = nullParentsById([nullLayer({ id: "cam", x: 20, y: 80 })]);
  const resolved = resolveTransform(child({ parentId: "cam" }), parents, 1000);
  approx(resolved.x, 50);
  approx(resolved.y, 30);
  approx(resolved.scale, 1);
  approx(resolved.opacity, 1);
});

// ---------- movimento / escala / rotação / opacidade do pai ----------
check("keyframe x/y do pai desloca o filho junto (câmera)", () => {
  const parents = nullParentsById([nullLayer({
    id: "cam",
    keyframes: {
      x: [{ timeMs: 0, value: 50, easing: "linear" }, { timeMs: 1000, value: 40, easing: "linear" }],
      y: [{ timeMs: 0, value: 50, easing: "linear" }, { timeMs: 1000, value: 55, easing: "linear" }],
    },
  })]);
  const mid = resolveTransform(child({ parentId: "cam" }), parents, 500);
  approx(mid.x, 45);
  approx(mid.y, 32.5);
  // Depois do último keyframe segura; antes do primeiro também.
  approx(resolveTransform(child({ parentId: "cam" }), parents, 5000).x, 40);
  approx(resolveTransform(child({ parentId: "cam" }), parents, -500).x, 50);
});

check("escala do pai amplia ao redor da âncora e multiplica a do filho", () => {
  const parents = nullParentsById([nullLayer({ id: "cam", scale: 2, opacity: 0.5 })]);
  // Filho 10% à direita e 20% acima da âncora (50,50): dobra o afastamento.
  const resolved = resolveTransform(child({
    parentId: "cam", x: 60, y: 30,
    keyframes: {
      scale: [{ timeMs: 0, value: 1.5, easing: "linear" }],
      opacity: [{ timeMs: 0, value: 0.8, easing: "linear" }],
    },
  }), parents, 0);
  approx(resolved.x, 70);
  approx(resolved.y, 10);
  approx(resolved.scale, 3);
  approx(resolved.opacity, 0.4);
});

check("rotação do pai gira a posição ao redor da âncora e soma à do filho", () => {
  const parents = nullParentsById([nullLayer({ id: "cam", rotation: 90 })]);
  // Filho no centro-x, 20% de altura acima da âncora: 0.2*1920=384px acima.
  // Girar 90° horário leva para 384px à direita: x = 50 + 384/1080*100.
  const resolved = resolveTransform(child({
    parentId: "cam", x: 50, y: 30,
    keyframes: { rotation: [{ timeMs: 0, value: 15, easing: "linear" }] },
  }), parents, 0);
  approx(resolved.x, 50 + 384 / 1080 * 100, 1e-9);
  approx(resolved.y, 50, 1e-9);
  approx(resolved.rotation, 105);
});

check("tempos relativos: keyframe do pai conta do startMs dele", () => {
  const parents = nullParentsById([nullLayer({
    id: "cam", startMs: 2000,
    keyframes: {
      x: [{ timeMs: 0, value: 50, easing: "linear" }, { timeMs: 1000, value: 60, easing: "linear" }],
    },
  })]);
  // Filho começa em 0; em t=2500 o pai está a 500ms do próprio início.
  approx(resolveTransform(child({ parentId: "cam" }), parents, 2500).x, 55);
  approx(resolveTransform(child({ parentId: "cam" }), parents, 1000).x, 50);
});

// ---------- cadeia ----------
check("cadeia: avô compõe sobre o pai (parallax em dois níveis)", () => {
  const parents = nullParentsById([
    nullLayer({
      id: "fundo", x: 50, y: 50,
      keyframes: { x: [{ timeMs: 0, value: 50, easing: "linear" }, { timeMs: 1000, value: 46, easing: "linear" }] },
    }),
    nullLayer({
      id: "frente", x: 50, y: 50, parentId: "fundo",
      keyframes: { x: [{ timeMs: 0, value: 50, easing: "linear" }, { timeMs: 1000, value: 42, easing: "linear" }] },
    }),
  ]);
  assert.deepEqual(
    collectParentChain(child({ parentId: "frente" }), parents).map(item => item.id),
    ["frente", "fundo"],
  );
  // Frente anda -8, fundo anda -4: filho da frente anda -12 no total.
  approx(resolveTransform(child({ parentId: "frente" }), parents, 1000).x, 38);
  approx(resolveTransform(child({ parentId: "fundo" }), parents, 1000).x, 46);
  const parent = resolveParentTransform(child({ parentId: "frente" }), parents, 1000);
  assert.deepEqual(parent.chainIds, ["frente", "fundo"]);
});

check("cadeia com escala nos dois níveis multiplica", () => {
  const parents = nullParentsById([
    nullLayer({ id: "avo", scale: 2 }),
    nullLayer({ id: "pai", scale: 1.5, parentId: "avo" }),
  ]);
  const resolved = resolveTransform(child({ parentId: "pai", x: 60, y: 50 }), parents, 0);
  approx(resolved.scale, 3);
  approx(resolved.x, 80); // 10% de afastamento × 3
});

// ---------- ciclo / inválido ----------
check("validação: pai inexistente, não-nulo, ele mesmo e ciclo", () => {
  const parents = nullParentsById([
    nullLayer({ id: "a", parentId: "b" }),
    nullLayer({ id: "b", parentId: "a" }),
    nullLayer({ id: "solto" }),
    { id: "titulo", kind: "title", x: 50, y: 50, startMs: 0 },
  ]);
  assert.equal(validateParentAssignment("filho", null, parents).ok, true);
  assert.equal(validateParentAssignment("filho", "solto", parents).ok, true);
  assert.equal(validateParentAssignment("filho", "nada", parents).ok, false);
  assert.equal(validateParentAssignment("filho", "titulo", parents).ok, false);
  assert.equal(validateParentAssignment("solto", "solto", parents).ok, false);
  // a <-> b já é ciclo: vincular qualquer um ao outro, ou entrar no ciclo.
  assert.equal(validateParentAssignment("a", "b", parents).ok, false);
  assert.equal(validateParentAssignment("filho", "a", parents).ok, false);
  // Resolver com ciclo não trava: compõe só o trecho válido.
  const resolved = resolveTransform(child({ parentId: "a" }), parents, 0);
  assert.deepEqual(resolved.chainIds, ["a", "b"]);
});

check("normalizeParentLinks: inválido/ciclo cai, válido fica", () => {
  const nulls = [
    nullLayer({ id: "a", parentId: "b" }),
    nullLayer({ id: "b", parentId: "a" }),
    nullLayer({ id: "cam" }),
  ];
  const layers = [
    { id: "t1", parentId: "cam" },
    { id: "t2", parentId: "sumiu" },
    { id: "t3", parentId: "a" },
    { id: "t4" },
  ];
  const normalized = normalizeParentLinks(layers, nulls);
  assert.equal(normalized[0].parentId, "cam");
  assert.equal(normalized[1].parentId, undefined);
  assert.equal(normalized[2].parentId, undefined);
  assert.equal(normalized[3], layers[3]);
});

// ---------- elemento nulo / persistência ----------
check("createMotionElement null: invisível, sem entrada, transform neutro", () => {
  const item = createMotionElement("null", 1000, 10000);
  assert.equal(item.kind, "null");
  assert.equal(item.entrance, "none");
  assert.equal(item.scale, 1);
  assert.equal(item.rotation, 0);
  assert.equal(item.startMs, 1000);
});

check("normalize de elementos: nulo sobrevive, pai inválido cai, barra sem pai", () => {
  const base = createMotionElement("title", 0, 10000);
  const cam = { ...createMotionElement("null", 0, 10000), id: "cam", text: "Câmera" };
  const stored = JSON.parse(JSON.stringify([
    cam,
    { ...base, id: "titulo", parentId: "cam" },
    { ...base, id: "orfao", parentId: "sumiu" },
    { ...createMotionElement("progress-bar", 0, 10000), id: "barra", parentId: "cam" },
    { ...cam, id: "cam2", parentId: "cam", scale: 99, rotation: 45, effects: [{ type: "blur", radius: 10 }] },
  ]));
  const normalized = normalizeStoredMotionElements(stored);
  const byId = new Map(normalized.map(item => [item.id, item]));
  assert.equal(byId.get("cam")?.kind, "null");
  assert.equal(byId.get("titulo")?.parentId, "cam");
  assert.equal(byId.get("orfao")?.parentId, undefined);
  assert.equal(byId.get("barra")?.parentId, undefined);
  assert.equal(byId.get("cam2")?.parentId, "cam");
  assert.equal(byId.get("cam2")?.scale, 10); // clamp
  assert.equal(byId.get("cam2")?.rotation, 45);
  assert.equal(byId.get("cam2")?.effects, undefined); // nulo não tem efeitos
});

check("entrance do elemento compõe com o pai (centro, escala, opacidade)", () => {
  const cam: MotionElement = {
    ...createMotionElement("null", 0, 10000), id: "cam", scale: 2, opacity: 0.5,
    keyframes: { x: [{ timeMs: 0, value: 60, easing: "linear" }] },
  };
  const title: MotionElement = {
    ...createMotionElement("title", 0, 10000), id: "titulo", parentId: "cam",
    x: 50, y: 50, entrance: "none", opacity: 0.8,
  };
  const state = motionElementEntranceState(title, 0, 0.25, nullParentsById([cam]));
  approx(state.centerX, 60); // âncora do pai foi p/ 60, filho no centro dela
  approx(state.centerY, 50);
  approx(state.opacity, 0.4);
  assert.ok(state.transform.includes("scale(2)"), state.transform);
  // Sem pai: centro é o design, como antes.
  const solo = motionElementEntranceState({ ...title, parentId: undefined }, 0, 0.25, {});
  approx(solo.centerX, 50);
  approx(solo.opacity, 0.8);
});

check("persistência: parentId de texto/imagem sobrevive; ciclo cai na leitura", () => {
  const cam = { ...createMotionElement("null", 0, 10000), id: "cam" };
  const payload = serializeTtkTimeline({
    clips: [], groups: [],
    textLayers: [{
      id: "t1", text: "TAKE", startMs: 0, endMs: 3000, durationMs: 3000,
      preset: "pop", color: "#ffffff", accent: "#65d6c0", fontSize: 64,
      x: 50, y: 50, sound: "none", parentId: "cam",
    }, {
      id: "t2", text: "X", startMs: 0, endMs: 3000, durationMs: 3000,
      preset: "pop", color: "#ffffff", accent: "#65d6c0", fontSize: 64,
      x: 50, y: 50, sound: "none", parentId: "sumiu",
    }],
    captions: [], motionOrder: ["t1", "t2"],
    imageOverlays: [{
      id: "img1", assetId: "a1", startMs: 0, endMs: 3000, x: 50, y: 50,
      width: 400, height: 400, soundVolume: 80, parentId: "cam",
    }],
    motionElements: [cam],
    captionGlobalStyle: null, session: null,
  });
  const parsed = parseTtkTimelinePayload(payload)!;
  assert.equal(parsed.textLayers[0].parentId, "cam");
  assert.equal(parsed.textLayers[1].parentId, undefined);
  assert.equal(parsed.imageOverlays[0].parentId, "cam");
  assert.equal(parsed.motionElements[0].kind, "null");
});

// ---------- ops da IA ----------
check("ops: add_element null + set_parent + desvincular + ciclo rejeitado", () => {
  const result = applyAiEditOps([], JSON.stringify({
    version: "1.0",
    ops: [
      { op: "add_element", id: "cam", kind: "null", text: "Câmera", startMs: 0, durationMs: 5000, x: 50, y: 50 },
      { op: "add_element", id: "titulo", kind: "title", text: "TAKE", startMs: 0, durationMs: 3000 },
      { op: "set_parent", id: "titulo", parentId: "cam" },
      { op: "set_keyframes", id: "cam", property: "x", keyframes: [
        { timeMs: 0, value: 50, easing: "easeInOut" },
        { timeMs: 2000, value: 42, easing: "linear" },
      ] },
    ],
  }), { clips: [], assets: [], elements: [], overlays: [] });
  assert.deepEqual(result.errors, []);
  assert.equal(result.applied, 4);
  const cam = result.nextElements.find(item => item.id === "cam")!;
  const title = result.nextElements.find(item => item.id === "titulo")!;
  assert.equal(cam.kind, "null");
  assert.equal(title.parentId, "cam");
  assert.equal(cam.keyframes?.x?.length, 2);

  const unlinked = applyAiEditOps([], JSON.stringify({
    version: "1.0",
    ops: [
      { op: "set_parent", id: "titulo", parentId: null },
      { op: "set_parent", id: "cam", parentId: "cam" },
      { op: "set_parent", id: "titulo", parentId: "sumiu" },
    ],
  }), { clips: [], assets: [], elements: result.nextElements, overlays: [] });
  assert.equal(unlinked.applied, 1);
  assert.equal(unlinked.errors.length, 2);
  assert.equal(
    unlinked.nextElements.find(item => item.id === "titulo")?.parentId,
    undefined,
  );
});

console.log(`\n${passed} testes de parenting passaram.`);
