/**
 * Testes Node de pré-composições (precomp.ts, ops da IA, persistência e
 * payload de export). Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/motion-graphics/precomp.test.ts \
 *     --bundle --platform=node --format=cjs --outfile=/tmp/precomp-test.cjs && node /tmp/precomp-test.cjs
 * (cjs porque o payload de export importa react-dom/server via icon-library)
 */
import assert from "node:assert/strict";
import {
  createPrecompFromLayers,
  createPrecompInstance,
  expandPrecompInstances,
  findPrecompCycle,
  normalizeStoredPrecompInstances,
  normalizeStoredPrecomps,
  precompVirtualNullId,
  validatePrecompDefinition,
} from "./precomp";
import type { PrecompDefinition, PrecompInstance } from "./precomp";
import { createMotionElement } from "./elements";
import type { MotionElement } from "./elements";
import type { MotionGraphic } from "./model";
import { nullParentsById, resolveTransform } from "./parenting";
import { applyAiEditOps } from "../ai-edit/ops";
import { parseTtkTimelinePayload, serializeTtkTimeline } from "../timeline/persistence";
import { buildExportTimelinePayload } from "../export/payload";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const approx = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

const textLayer = (patch: Partial<MotionGraphic> & { id: string }): MotionGraphic => ({
  text: "TAKE A PICTURE", icon: "", fontFamily: "Arial", fontWeight: 900,
  textAlign: "center", startMs: 200, endMs: 2800, durationMs: 2600,
  entranceDurationMs: 700, preset: "words", color: "#ffffff", accent: "#65d6c0",
  fontSize: 72, x: 50, y: 30, sound: "none", visible: true, ...patch,
});
const shapeLayer = (patch: Partial<MotionElement> & { id: string }): MotionElement => ({
  ...createMotionElement("shape", 0, 10000), startMs: 0, endMs: 3000, ...patch,
});

/** Card de expressão do Take: fundo (shape) + texto, 3s. */
const cardDef = (): PrecompDefinition => ({
  id: "card-expressao",
  name: "Card de expressão",
  durationMs: 3000,
  layers: [
    { type: "element", layer: shapeLayer({ id: "fundo", x: 50, y: 50 }) },
    { type: "text", layer: textLayer({ id: "expressao" }) },
  ],
});
const instance = (patch: Partial<PrecompInstance> & { id: string }): PrecompInstance => ({
  ...createPrecompInstance(patch.id, "card-expressao", 0), ...patch,
});

check("expansão: ids derivados estáveis e tempos deslocados pelo startMs", () => {
  const expanded = expandPrecompInstances([cardDef()], [instance({ id: "inst-1", startMs: 5000 })]);
  assert.deepEqual(expanded.errors, []);
  const text = expanded.texts.find(item => item.id === "inst-1::expressao");
  assert.ok(text);
  assert.equal(text.startMs, 5200);
  assert.equal(text.endMs, 7800);
  assert.equal(text.durationMs, 2600);
  const shape = expanded.elements.find(item => item.id === "inst-1::fundo");
  assert.ok(shape);
  assert.equal(shape.startMs, 5000);
  assert.equal(shape.endMs, 8000);
  // Pai virtual invisível carrega o transform da instância.
  const virtualNull = expanded.elements.find(item => item.id === precompVirtualNullId("inst-1"));
  assert.ok(virtualNull);
  assert.equal(virtualNull.kind, "null");
  assert.equal(virtualNull.visible, false);
  assert.equal(text.parentId, virtualNull.id);
  assert.equal(expanded.instanceIdByLayerId["inst-1::expressao"], "inst-1");
  // Determinística: expandir de novo gera os mesmos ids.
  const again = expandPrecompInstances([cardDef()], [instance({ id: "inst-1", startMs: 5000 })]);
  assert.deepEqual(
    again.texts.map(item => item.id),
    expanded.texts.map(item => item.id),
  );
});

check("expansão: transform da instância compõe como pai virtual", () => {
  const expanded = expandPrecompInstances(
    [cardDef()],
    [instance({ id: "inst-1", startMs: 5000, x: 70, y: 50, scale: 2, opacity: 0.5 })],
  );
  const text = expanded.texts[0];
  const resolved = resolveTransform(text, nullParentsById(expanded.elements), 6000);
  // Design (50,30), âncora repouso (50,50) -> atual (70,50), escala 2:
  // x = 70 + 2*(50-50) = 70; y = 50 + 2*(30-50) = 10.
  approx(resolved.x, 70);
  approx(resolved.y, 10);
  approx(resolved.scale, 2);
  approx(resolved.opacity, 0.5);
  // Identidade: x/y 50/50, escala 1 = posição de design.
  const identity = expandPrecompInstances([cardDef()], [instance({ id: "inst-2", startMs: 0 })]);
  const identityResolved = resolveTransform(
    identity.texts[0], nullParentsById(identity.elements), 1000,
  );
  approx(identityResolved.x, 50);
  approx(identityResolved.y, 30);
  approx(identityResolved.scale, 1);
});

check("expansão: rotação da instância gira ao redor da âncora", () => {
  const def = cardDef();
  (def.layers[1] as { layer: MotionGraphic }).layer = textLayer({ id: "expressao", x: 60, y: 50 });
  const expanded = expandPrecompInstances([def], [instance({ id: "inst-1", rotation: 90 })]);
  const resolved = resolveTransform(expanded.texts[0], nullParentsById(expanded.elements), 1000);
  // (60,50) em px (648,960); repouso (540,960); R90 do delta (108,0) = (0,108);
  // mundo (540,1068) -> x 50%, y 55.625%.
  approx(resolved.x, 50);
  approx(resolved.y, 55.625);
  approx(resolved.rotation, 90);
});

check("expansão: keyframes da instância animam o conjunto", () => {
  const expanded = expandPrecompInstances([cardDef()], [instance({
    id: "inst-1",
    startMs: 2000,
    keyframes: {
      scale: [
        { timeMs: 0, value: 1, easing: "linear" },
        { timeMs: 1000, value: 2, easing: "linear" },
      ],
      x: [
        { timeMs: 0, value: 50, easing: "linear" },
        { timeMs: 1000, value: 60, easing: "linear" },
      ],
    },
  })]);
  const parents = nullParentsById(expanded.elements);
  const atStart = resolveTransform(expanded.texts[0], parents, 2000);
  approx(atStart.scale, 1);
  approx(atStart.x, 50);
  const atEnd = resolveTransform(expanded.texts[0], parents, 3000);
  approx(atEnd.scale, 2);
  approx(atEnd.x, 60);
});

check("reuso: mesma definição 3x com textos diferentes (textOverrides)", () => {
  const instances = [
    instance({ id: "take-1", startMs: 0, textOverrides: { expressao: "TAKE A *PICTURE*" } }),
    instance({ id: "take-2", startMs: 4000, textOverrides: { expressao: "TAKE A *BREAK*" } }),
    instance({ id: "take-3", startMs: 8000, textOverrides: { expressao: "TAKE *CARE*" } }),
  ];
  const expanded = expandPrecompInstances([cardDef()], instances);
  assert.deepEqual(
    expanded.texts.map(item => [item.id, item.text, item.startMs]),
    [
      ["take-1::expressao", "TAKE A *PICTURE*", 200],
      ["take-2::expressao", "TAKE A *BREAK*", 4200],
      ["take-3::expressao", "TAKE *CARE*", 8200],
    ],
  );
  assert.equal(expanded.elements.filter(item => item.kind === "shape").length, 3);
  // Editar a definição reflete nas três instâncias.
  const edited = cardDef();
  (edited.layers[0] as { layer: MotionElement }).layer = shapeLayer({ id: "fundo", color: "#ff0000" });
  const reExpanded = expandPrecompInstances([edited], instances);
  assert.ok(reExpanded.elements
    .filter(item => item.kind === "shape")
    .every(item => item.color === "#ff0000"));
});

check("aninhamento: instância dentro de definição acumula tempo e ids", () => {
  const outer: PrecompDefinition = {
    id: "cena",
    name: "Cena",
    durationMs: 6000,
    layers: [
      { type: "precomp", instance: instance({ id: "card-interno", startMs: 1000, x: 60 }) },
      { type: "text", layer: textLayer({ id: "titulo", text: "TAKE", startMs: 0, endMs: 6000 }) },
    ],
  };
  const expanded = expandPrecompInstances(
    [cardDef(), outer],
    [{ ...createPrecompInstance("cena-1", "cena", 10000) }],
  );
  assert.deepEqual(expanded.errors, []);
  const nestedText = expanded.texts.find(item => item.id === "cena-1::card-interno::expressao");
  assert.ok(nestedText);
  assert.equal(nestedText.startMs, 10000 + 1000 + 200);
  assert.equal(nestedText.parentId, precompVirtualNullId("cena-1::card-interno"));
  const innerNull = expanded.elements.find(
    item => item.id === precompVirtualNullId("cena-1::card-interno"),
  );
  assert.equal(innerNull?.parentId, precompVirtualNullId("cena-1"));
  assert.equal(expanded.instanceIdByLayerId["cena-1::card-interno::expressao"], "cena-1");
});

check("ciclo de precomp dentro de precomp é rejeitado", () => {
  const a: PrecompDefinition = {
    id: "a", name: "A", durationMs: 1000,
    layers: [{ type: "precomp", instance: { ...createPrecompInstance("b-inst", "b", 0) } }],
  };
  const b: PrecompDefinition = {
    id: "b", name: "B", durationMs: 1000,
    layers: [{ type: "precomp", instance: { ...createPrecompInstance("a-inst", "a", 0) } }],
  };
  assert.ok(findPrecompCycle([a, b]));
  const validation = validatePrecompDefinition(b, [a]);
  assert.equal(validation.ok, false);
  // Normalize: a camada que fecha o ciclo cai, o resto fica.
  const withText: PrecompDefinition = {
    ...b,
    layers: [...b.layers, { type: "text", layer: textLayer({ id: "txt", startMs: 0, endMs: 1000 }) }],
  };
  const normalized = normalizeStoredPrecomps([a, withText]);
  assert.equal(findPrecompCycle(normalized), null);
  // Expansão também não entra em loop com ciclo montado na mão.
  const expanded = expandPrecompInstances([a, b], [{ ...createPrecompInstance("topo", "a", 0) }]);
  assert.ok(expanded.errors.length > 0);
});

check("normalize: definição/instância inválida cai sem quebrar o resto", () => {
  const definitions = normalizeStoredPrecomps([
    cardDef(),
    { id: "vazia", name: "Vazia", layers: [] },
    { id: "quebrada", name: "Quebrada", layers: [{ type: "text", layer: { id: "x" } }, "lixo", null] },
    "lixo",
    null,
  ]);
  assert.deepEqual(definitions.map(item => item.id), ["card-expressao", "quebrada"]);
  assert.equal(definitions[0].durationMs, 3000);
  const instances = normalizeStoredPrecompInstances([
    instance({ id: "ok" }),
    { id: "orfã", precompId: "nao-existe", startMs: 0 },
    { precompId: "card-expressao" },
    null,
  ], definitions);
  assert.deepEqual(instances.map(item => item.id), ["ok"]);
  assert.equal(instances[0].x, 50);
  assert.equal(instances[0].scale, 1);
});

check("criar da seleção: rebase, parenting interno preservado, externo cai", () => {
  const nullElement: MotionElement = {
    ...createMotionElement("null", 8000, 10000), id: "cam", startMs: 8000, endMs: 11000,
  };
  const child = textLayer({ id: "filho", startMs: 8200, endMs: 10800, parentId: "cam" });
  const orphan = textLayer({ id: "orfao", startMs: 8300, endMs: 9000, parentId: "nulo-de-fora" });
  const caption = textLayer({ id: "legenda", isCaption: true, startMs: 8000, endMs: 9000 });
  const created = createPrecompFromLayers("grupo", "Grupo", {
    texts: [child, orphan, caption],
    elements: [nullElement, { ...createMotionElement("progress-bar", 0, 10000), id: "barra" }],
  });
  assert.ok(created);
  assert.equal(created.startMs, 8000);
  assert.equal(created.definition.durationMs, 3000);
  const layers = created.definition.layers;
  assert.deepEqual(
    layers.map(layer => layer.type === "precomp" ? layer.instance.id : layer.layer.id).sort(),
    ["cam", "filho", "orfao"],
  );
  const filho = layers.find(layer => layer.type === "text" && layer.layer.id === "filho");
  assert.ok(filho?.type === "text");
  assert.equal(filho.layer.startMs, 200);
  assert.equal(filho.layer.parentId, "cam");
  const orfao = layers.find(layer => layer.type === "text" && layer.layer.id === "orfao");
  assert.ok(orfao?.type === "text");
  assert.equal(orfao.layer.parentId, undefined);
  // Expandir no mesmo lugar reproduz os tempos originais.
  const expanded = expandPrecompInstances(
    [created.definition],
    [{ ...createPrecompInstance("grupo-1", "grupo", created.startMs) }],
  );
  assert.equal(expanded.texts.find(item => item.id === "grupo-1::filho")?.startMs, 8200);
  assert.equal(
    expanded.texts.find(item => item.id === "grupo-1::filho")?.parentId,
    "grupo-1::cam",
  );
});

check("persistência: roundtrip e payload antigo sem os campos", () => {
  const state = {
    clips: [], groups: [], textLayers: [], captions: [], motionOrder: [],
    imageOverlays: [], motionElements: [],
    precomps: [cardDef()],
    precompInstances: [instance({ id: "inst-1", startMs: 5000, textOverrides: { expressao: "TAKE *CARE*" } })],
    captionGlobalStyle: null, session: null,
  };
  const parsed = parseTtkTimelinePayload(serializeTtkTimeline(state));
  assert.ok(parsed);
  assert.equal(parsed.precomps.length, 1);
  assert.equal(parsed.precomps[0].durationMs, 3000);
  assert.equal(parsed.precompInstances[0].textOverrides?.expressao, "TAKE *CARE*");
  const legacy = parseTtkTimelinePayload(JSON.stringify({
    version: 1, clips: [], textLayers: [], captions: [], motionElements: [],
  }));
  assert.ok(legacy);
  assert.deepEqual(legacy.precomps, []);
  assert.deepEqual(legacy.precompInstances, []);
});

check("ops IA: define inline + 3 instâncias com override + remove", () => {
  const content = JSON.stringify({
    version: "1.0",
    ops: [
      {
        op: "define_precomp", id: "card-expressao", name: "Card de expressão",
        layers: [
          { type: "element", id: "fundo", kind: "shape", startMs: 0, durationMs: 3000, x: 50, y: 50, width: 860, height: 420, color: "#111827", opacity: 0.92 },
          { type: "text", id: "expressao", text: "TAKE A *PICTURE*", startMs: 200, durationMs: 2600, x: 50, y: 50, fontSize: 84, preset: "words" },
        ],
      },
      { op: "add_precomp_instance", id: "take-1", precompId: "card-expressao", startMs: 0, textOverrides: { expressao: "TAKE A *PICTURE*" } },
      { op: "add_precomp_instance", id: "take-2", precompId: "card-expressao", startMs: 4000, x: 50, y: 55, textOverrides: { expressao: "TAKE A *BREAK*" } },
      { op: "add_precomp_instance", id: "take-3", precompId: "card-expressao", startMs: 8000, scale: 1.1, textOverrides: { expressao: "TAKE *CARE*" } },
      { op: "remove_precomp_instance", id: "take-3" },
      { op: "add_precomp_instance", id: "x", precompId: "nao-existe", startMs: 0 },
    ],
  });
  const result = applyAiEditOps([], content, { clips: [], assets: [], elements: [], overlays: [], precomps: [], precompInstances: [] });
  assert.equal(result.applied, 5);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /nenhuma pré-composição/);
  assert.equal(result.nextPrecomps.length, 1);
  assert.equal(result.nextPrecomps[0].durationMs, 3000);
  assert.deepEqual(result.nextPrecompInstances.map(item => item.id), ["take-1", "take-2"]);
  assert.deepEqual(result.removedPrecompInstanceIds, ["take-3"]);
  const expanded = expandPrecompInstances(result.nextPrecomps, result.nextPrecompInstances);
  assert.deepEqual(
    expanded.texts.map(item => item.text),
    ["TAKE A *PICTURE*", "TAKE A *BREAK*"],
  );
});

check("ops IA: define a partir de ids existentes copia e rebased; redefinir reflete", () => {
  const texts = [textLayer({ id: "expr", startMs: 8200, endMs: 10800 })];
  const elements = [shapeLayer({ id: "fundo", startMs: 8000, endMs: 11000 })];
  const context = { clips: [], assets: [], elements, overlays: [], precomps: [], precompInstances: [] };
  const defined = applyAiEditOps(texts, JSON.stringify({
    version: "1.0",
    ops: [
      { op: "define_precomp", id: "card", name: "Card", layers: ["fundo", { id: "expr" }] },
      { op: "add_precomp_instance", id: "card-1", precompId: "card", startMs: 8000 },
    ],
  }), context);
  assert.deepEqual(defined.errors, []);
  // Originais continuam na timeline (define copia; remover é explícito).
  assert.equal(defined.next.length, 1);
  assert.equal(defined.nextElements.length, 1);
  const def = defined.nextPrecomps[0];
  assert.equal(def.durationMs, 3000);
  const exprLayer = def.layers.find(layer => layer.type === "text");
  assert.ok(exprLayer?.type === "text");
  assert.equal(exprLayer.layer.startMs, 200);
  // Redefinir com o mesmo id substitui e a instância reflete.
  const redefined = applyAiEditOps(defined.next, JSON.stringify({
    version: "1.0",
    ops: [{
      op: "define_precomp", id: "card", name: "Card v2",
      layers: [{ type: "text", id: "expr", text: "TAKE *NOTES*", startMs: 0, durationMs: 2000 }],
    }],
  }), { ...context, elements: defined.nextElements, precomps: defined.nextPrecomps, precompInstances: defined.nextPrecompInstances });
  assert.deepEqual(redefined.errors, []);
  assert.equal(redefined.nextPrecomps.length, 1);
  const expanded = expandPrecompInstances(redefined.nextPrecomps, redefined.nextPrecompInstances);
  assert.equal(expanded.texts[0].text, "TAKE *NOTES*");
  assert.equal(expanded.texts[0].startMs, 8000);
});

check("ops IA: ciclo e set_keyframes na instância", () => {
  const cyclic = applyAiEditOps([], JSON.stringify({
    version: "1.0",
    ops: [{
      op: "define_precomp", id: "loop", name: "Loop",
      layers: [{ type: "precomp", id: "dentro", precompId: "loop", startMs: 0 }],
    }],
  }), { clips: [], assets: [], elements: [], overlays: [], precomps: [], precompInstances: [] });
  assert.equal(cyclic.applied, 0);
  assert.match(cyclic.errors[0], /ciclo/);

  const withInstance = applyAiEditOps([], JSON.stringify({
    version: "1.0",
    ops: [
      { op: "define_precomp", id: "card", name: "Card", layers: [{ type: "text", id: "t", text: "TAKE", startMs: 0, durationMs: 2000 }] },
      { op: "add_precomp_instance", id: "card-1", precompId: "card", startMs: 1000 },
      {
        op: "set_keyframes", id: "card-1", property: "scale",
        keyframes: [
          { timeMs: 0, value: 0.8, easing: "easeOutBack" },
          { timeMs: 400, value: 1, easing: "linear" },
        ],
      },
    ],
  }), { clips: [], assets: [], elements: [], overlays: [], precomps: [], precompInstances: [] });
  assert.deepEqual(withInstance.errors, []);
  assert.equal(withInstance.nextPrecompInstances[0].keyframes?.scale?.length, 2);
  assert.equal(withInstance.lastTouchedPrecompInstanceId, "card-1");
});

check("export: payload expande instâncias nas listas de sempre", () => {
  // O payload mede texto num canvas (icon-layout.ts); stub mínimo p/ Node.
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ getContext: () => null }),
  };
  void (async () => {
    const payload = await buildExportTimelinePayload({
      projectId: "projeto",
      destination: "/tmp/video.mp4",
      clips: [],
      assets: [],
      motion: [],
      textLayers: [],
      imageOverlays: [],
      motionElements: [],
      precomps: [cardDef()],
      precompInstances: [instance({
        id: "take-1", startMs: 4000, scale: 1.2,
        textOverrides: { expressao: "TAKE A *BREAK*" },
      })],
    });
    const motion = payload.motion.find(item => item.id === "take-1::expressao");
    assert.ok(motion);
    assert.equal(motion.text, "TAKE A *BREAK*");
    assert.equal(motion.startMs, 4200);
    // Transform da instância viaja como cadeia de pais (nulo virtual).
    assert.equal(motion.parentChain?.length, 1);
    assert.equal(motion.parentChain?.[0].id, precompVirtualNullId("take-1"));
    approx(motion.parentChain?.[0].scale ?? 0, 1.2);
    const shape = payload.motionElements.find(item => item.id === "take-1::fundo");
    assert.ok(shape);
    assert.equal(shape.startMs, 4000);
    // O nulo virtual em si não renderiza.
    assert.ok(!payload.motionElements.some(item => item.kind === "null"));
    console.log(`\n${passed} testes passaram (export assíncrono incluso).`);
  })();
});
