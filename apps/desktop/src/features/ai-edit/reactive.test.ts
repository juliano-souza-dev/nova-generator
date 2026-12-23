/**
 * Nova reativo: atividade do Modo IA recarrega só a tela tocada.
 * Rodar da raiz:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ai-edit/reactive.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/reactive-test.mjs && node /tmp/reactive-test.mjs
 */
import assert from "node:assert/strict";
import { activityTouchesProject, emitAiActivity, subscribeAiActivity, type AiActivity } from "./reactive";

const act = (context: string, contextId: string | null, phase: AiActivity["phase"] = "applied"): AiActivity =>
  ({ context, contextId, phase, at: 0 });

assert.equal(activityTouchesProject(act("media", "p1"), "p1"), true);
assert.equal(activityTouchesProject(act("cues", "p1-a1"), "p1"), true);
assert.equal(activityTouchesProject(act("ttk", "p1"), "p1"), true);
assert.equal(activityTouchesProject(act("projects", null), "p1"), true);
assert.equal(activityTouchesProject(act("media", "p2"), "p1"), false);
assert.equal(activityTouchesProject(act("cues", "p2-a1"), "p1"), false);
assert.equal(activityTouchesProject(act("media", "p1", "applying"), "p1"), false);
assert.equal(activityTouchesProject(act("voice", null), "p1"), false);

// Barramento entrega em tempo real e unsubscribe corta.
(globalThis as Record<string, unknown>).window = new EventTarget();
const seen: string[] = [];
const off = subscribeAiActivity(a => seen.push(`${a.context}:${a.phase}`));
emitAiActivity({ context: "media", contextId: "p1", phase: "applying" });
emitAiActivity({ context: "media", contextId: "p1", phase: "applied", applied: 2 });
off();
emitAiActivity({ context: "media", contextId: "p1", phase: "applied" });
assert.deepEqual(seen, ["media:applying", "media:applied"]);

console.log("reactive.test.ts OK");
