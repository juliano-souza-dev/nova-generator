/**
 * Testes Node das ops por domínio (voz/cues/projetos/mídia/configurações).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ai-edit/ops-domains.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/ops-domains-test.mjs && node /tmp/ops-domains-test.mjs
 */
import assert from "node:assert/strict";
import { applyCueOps, applyMediaOps, applyProjectOps, applySettingsOps, applyVoiceOps } from "./ops-domains";

const env = (context: string, ops: unknown[]) => JSON.stringify({ version: "1.0", context, ops });

// Voz: segmentos + params + generate + erro isolado
const voice0 = { segments: [], favorites: [], voices: [{ id: "v1", name: "Narrador" }],
  params: { text: "", title: "", voiceId: "", language: "Portuguese", seed: "42",
    accentInstruction: "", cloneConditioning: "full_prompt", accentGuidance: true } };
const v = applyVoiceOps(voice0, env("voice", [
  { op: "add_segment", id: "s1", text: "Olá." },
  { op: "add_segment", id: "s2", text: "Tudo bem?" },
  { op: "reorder_segments", ids: ["s2", "s1"] },
  { op: "update_segment", id: "s1", text: "Olá, pessoal." },
  { op: "select_voice", voiceName: "narrador" },
  { op: "set_params", language: "English", seed: 7 },
  { op: "apply_script" },
  { op: "generate", segmentId: "s1" },
  { op: "remove_segment", id: "inexistente" },
]));
assert.equal(v.applied, 8); assert.equal(v.errors.length, 1);
assert.deepEqual(v.state.segments.map(s => s.id), ["s2", "s1"]);
assert.equal(v.state.params.voiceId, "v1"); assert.equal(v.state.params.seed, "7");
assert.ok(v.state.params.text.includes("Olá, pessoal."));
assert.deepEqual(v.actions, [{ type: "generate", segmentId: "s1" }]);
// contexto errado não aplica nada
assert.equal(applyVoiceOps(voice0, env("cues", [{ op: "clear_segments" }])).applied, 0);

// Cues: add/update/speaker/tradução/split/merge/shift
const cue0 = { cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "You both will be fine.",
    words: [{ text: "You", startMs: 0, endMs: 400 }, { text: "both", startMs: 400, endMs: 800 },
      { text: "will", startMs: 800, endMs: 1200 }, { text: "be", startMs: 1200, endMs: 1500 },
      { text: "fine.", startMs: 1500, endMs: 2000 }] }],
  translations: [] as { id: string; startMs: number; endMs: number; text: string }[] };
const c = applyCueOps(cue0, env("cues", [
  { op: "set_speaker", id: "c1", speaker: "Fiona" },
  { op: "set_translation", id: "c1", text: "Vocês dois vão ficar bem." },
  { op: "split_cue", id: "c1", wordIndex: 2 },
  { op: "add_cue", id: "c3", startMs: 3000, endMs: 4000, text: "Next.", speaker: "Shrek", translation: "Próximo." },
  { op: "shift_cues", deltaMs: 500, fromMs: 3000 },
  { op: "update_cue", id: "c3", endMs: 100 },
]));
assert.equal(c.applied, 5); assert.equal(c.errors.length, 1);
assert.equal(c.state.cues.length, 3);
assert.equal(c.state.cues[0].speaker, "Fiona");
assert.equal(c.state.cues[2].startMs, 3500);
assert.ok(c.state.translations.some(t => t.id === "c3" && t.text === "Próximo."));
const merged = applyCueOps(c.state, env("cues", [{ op: "merge_cues", ids: ["c1", c.state.cues[1].id] }]));
assert.equal(merged.state.cues.length, 2);
assert.equal(applyCueOps(cue0, env("cues", [{ op: "clear_cues" }])).applied, 0); // sem confirm

// Projetos/mídia/configurações: ações + guardas
const p = applyProjectOps({ projects: [{ id: "p1", name: "Take", status: "in_progress", project_type: "ttk_media" }] },
  env("projects", [{ op: "rename_project", name: "take", newName: "Take v2" },
    { op: "delete_project", id: "p1" }, { op: "create_project", name: "Novo", projectType: "original" }]));
assert.equal(p.applied, 2); assert.equal(p.errors.length, 1);
assert.equal(p.actions[0].type, "rename_project");
const m = applyMediaOps({ assets: [{ id: "a1", name: "cena.mp4", kind: "video" }] },
  env("media", [{ op: "import_media", paths: ["C:\\\\x\\\\y.mp4"] }, { op: "open_editor", name: "cena.mp4" }]));
assert.equal(m.applied, 2);
const s = applySettingsOps({ voices: [{ id: "v1", name: "Narrador" }], defaultVoiceId: null },
  env("settings", [{ op: "save_provider", provider: "groq", endpoint: "https://x", model: "m", apiKey: "segredo" },
    { op: "set_default_voice", voiceName: "Narrador" }]));
assert.equal(s.applied, 1); assert.ok(s.errors[0].includes("segredos"));

console.log("ops-domains: todos os testes passaram");
