/**
 * Testes da Área de Animação. Rodar da raiz:
 * node_modules/.bin/esbuild apps/desktop/src/features/animation/catalog.test.ts --bundle --platform=node --format=esm --loader:.svg=dataurl --outfile=/tmp/animation-test.mjs && node /tmp/animation-test.mjs
 */
import assert from "node:assert/strict";
import { ANIMATION_MODES, animationModeById } from "./catalog";

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`ok - ${name}`); };

check("23 modos: ANIM-01..19, 08B e 3 técnicas", () => {
  assert.equal(ANIMATION_MODES.length, 23);
  for (let i = 1; i <= 19; i++) assert.ok(animationModeById(`anim-${String(i).padStart(2, "0")}`), `anim-${i}`);
  assert.ok(animationModeById("ANIM-08B"));
  assert.ok(animationModeById("tecnica-depth"));
  assert.ok(animationModeById("tecnica-lora"));
  assert.ok(animationModeById("tecnica-caju"));
});
check("cada modo tem prévia, spec e motor", () => {
  for (const m of ANIMATION_MODES) {
    assert.ok(m.preview.length > 20, m.id);
    assert.ok(m.structure.length >= 4, m.id);
    assert.ok(m.sync && m.visual && m.qa, m.id);
    assert.ok(["anim-01", "anim-06", "anim-07", "anim-08", "anim-09"].includes(m.engine.preset), m.id);
    assert.equal(m.engine.syncOnsets, true, m.id);
  }
});
check("ids únicos e busca por código", () => {
  assert.equal(new Set(ANIMATION_MODES.map(m => m.id)).size, 23);
  assert.equal(animationModeById("ANIM-13")?.name, "Produto Animado");
  assert.equal(animationModeById("anim-99"), null);
});
console.log(`\n${passed} testes Área de Animação passaram`);
