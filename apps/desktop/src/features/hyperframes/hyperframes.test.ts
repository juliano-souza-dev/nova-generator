/**
 * Teste Node do template iHub HyperFrames.
 *   node_modules/.bin/esbuild apps/desktop/src/features/hyperframes/hyperframes.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/hf-test.mjs && node /tmp/hf-test.mjs
 * (invoke/TaskCenter são importados mas não executados neste teste.)
 */
import assert from "node:assert/strict";
import { ihubMomentComposition } from "./hyperframes";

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

console.log("hyperframes template: testes passaram");
