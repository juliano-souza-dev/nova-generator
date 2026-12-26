/**
 * Teste Node do template iHub HyperFrames.
 *   node_modules/.bin/esbuild apps/desktop/src/features/hyperframes/hyperframes.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/hf-test.mjs && node /tmp/hf-test.mjs
 * (invoke/TaskCenter são importados mas não executados neste teste.)
 */
import assert from "node:assert/strict";
import { ihubMomentComposition, pruneStoredRenders } from "./hyperframes";
import { isQueuedStalled, QUEUED_STALL_MS, withTimeout } from "./with-timeout";

const html = ihubMomentComposition({
  expression: "put your past behind you",
  highlight: ["past", "behind", "you"],
  meaningPt: "deixar o passado pra trás",
  connected: { a: "put", b: "your", spoken: "putchór" },
  exampleEn: "You have to put your past behind you.",
  examplePt: "Você precisa deixar o passado pra trás.",
});

assert.ok(html.includes('data-width="1080"'));
assert.ok(html.includes("assets/gsap.min.js"), "GSAP local, render offline");
assert.ok(!html.includes("https://cdn"), "sem CDN na composição");
assert.ok(html.includes("putchór"));
assert.ok(html.includes("CONNECTED SPEECH"));
assert.ok(html.includes("left:32px;right:173px;top:192px;bottom:326px"), "safe area calibrada x3–84/y10–83");
assert.equal((html.match(/class="w hl"/g) ?? []).length, 3);
assert.ok((html.match(/class="kw"/g) ?? []).length >= 8, "karaoke palavra a palavra");

// Escape: expressão com HTML não quebra a composição.
const evil = ihubMomentComposition({ expression: "<script>alert(1)</script>", meaningPt: "x" });
assert.ok(!evil.includes("<script>alert(1)</script>"));

// Timeout nomeado (v0.4.19): resolve rápido passa, pendurado vira erro
// que nomeia a etapa em vez de export mudo em 0%.
assert.equal(await withTimeout(Promise.resolve(42), 1000, "Etapa X"), 42);
await assert.rejects(
  withTimeout(new Promise(() => undefined), 20, "A resolução do caminho da mídia fundo.png"),
  /A resolução do caminho da mídia fundo\.png não respondeu/,
);
await assert.rejects(
  withTimeout(Promise.reject(new Error("falha original")), 1000, "Etapa Y"),
  /falha original/,
);

// Fila travada: só "queued" além do teto conta como stall.
assert.equal(isQueuedStalled("queued", QUEUED_STALL_MS + 1), true);
assert.equal(isQueuedStalled("queued", QUEUED_STALL_MS - 1), false);
assert.equal(isQueuedStalled("running", QUEUED_STALL_MS + 60_000), false);

// Poda da fila (v0.4.20): terminal perde payload, ativo mantém, teto
// respeitado — quota do localStorage não pode mais engolir o render.
const fila = [
  { id: "a", status: "done", html: "<html>a</html>", assets: [1] },
  { id: "b", status: "failed", html: "<html>b</html>", assets: [2] },
  { id: "c", status: "queued", html: "<html>c</html>", assets: [3] },
  { id: "d", status: "running", html: "<html>d</html>", assets: [4] },
];
const podada = pruneStoredRenders(fila, 3);
assert.deepEqual(podada.map(r => r.id), ["b", "c", "d"]);
assert.equal(podada[0].html, undefined);
assert.equal(podada[0].assets, undefined);
assert.equal(podada[1].html, "<html>c</html>");
assert.equal(podada[2].html, "<html>d</html>");
assert.deepEqual(pruneStoredRenders(fila, 2).map(r => r.id), ["c", "d"]);

console.log("hyperframes template: testes passaram");
