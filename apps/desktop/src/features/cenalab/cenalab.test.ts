/**
 * Testes Node do CenaLab integrado ao Nova. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/cenalab/cenalab.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/cenalab-test.mjs && node /tmp/cenalab-test.mjs
 */
import assert from "node:assert/strict";
import {
  ETAPAS, OPERACOES, applyOp, criarProjeto, duracaoTotal,
  gerarEspecificacao, projetoDemoCenaLab, validarProjeto,
} from "./core";

let passed = 0;
function check(name: string, fn: () => void) { fn(); passed += 1; console.log(`ok - ${name}`); }

check("pipeline de 9 etapas e operações nomeadas", () => {
  assert.equal(ETAPAS.length, 9);
  assert.ok(OPERACOES.includes("criar_plano"));
  assert.ok(OPERACOES.includes("aprovar_animatic"));
  assert.ok(OPERACOES.length >= 17);
});

check("demo: 8 planos, 30s, corte seco, sem erros", () => {
  const p = projetoDemoCenaLab();
  assert.equal(p.planos.length, 8);
  assert.equal(duracaoTotal(p), 30);
  assert.deepEqual(validarProjeto(p), []);
  assert.equal(p.portoes.animaticAprovado, true);
  assert.ok(p.log.length >= 15);
});

check("portões: plano sem estilo e voz sem roteiro bloqueiam", () => {
  let p = criarProjeto({ nome: "Teste" });
  assert.throws(() => applyOp(p, { op: "criar_plano", params: { plano: { id: "p1", inicio: 0, fim: 4 } } }), /estilo/);
  assert.throws(() => applyOp(p, { op: "definir_audio", params: { audio: {} } }), /roteiro/);
  p = applyOp(p, { op: "definir_roteiro", params: { texto: "Roteiro." } }).projeto;
  p = applyOp(p, { op: "aprovar_roteiro" }).projeto;
  p = applyOp(p, { op: "definir_audio", params: { audio: { perfis: [] } } }).projeto;
  assert.equal(p.etapas[7].estado, "concluida");
});

check("contagem estrita reprova segundo gigante", () => {
  const p = projetoDemoCenaLab();
  assert.throws(() => applyOp(p, {
    op: "adicionar_entidade",
    params: { planoId: "p1", entidade: { fichaId: "gigante" } },
  }), /contagem estrita/);
});

check("especificação por plano sai do animatic aprovado", () => {
  const spec = gerarEspecificacao(projetoDemoCenaLab());
  assert.match(spec, /Plano 1/);
  assert.match(spec, /24 mm/);
  assert.match(spec, /Contagem estrita/);
});

check("operação desconhecida recusada com motivo", () => {
  const p = criarProjeto({ nome: "Teste" });
  assert.throws(() => applyOp(p, { op: "explodir" }), /desconhecida/);
});

console.log(`\n${passed} testes CenaLab passaram`);
