/**
 * Testes Node das ops por domínio (voz/cues/projetos/mídia/configurações).
 * Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ai-edit/ops-domains.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/ops-domains-test.mjs && node /tmp/ops-domains-test.mjs
 */
import assert from "node:assert/strict";
import { applyCueOps, applyMediaOps, applyProjectOps, applySettingsOps, applyVoiceOps } from "./ops-domains";
import { completeInList, createAgentRequest, createTranslateRequest, isRequestTranslated, mergeAgentRequest, pendingFromList, WAITING_AGENT_MESSAGE, waitingAgentMessage } from "./agent-requests";
import { DEFAULT_PRODUCTION_STEPS, isProductionActive, parseProductionFields, productionStepsAfter, productionWaitingAgentPatch } from "./production";
import { buildCueUpdatePayload, enrichDidacticsWithCuts, findSecretField, resolveMomentCuts, stripMomentCuts, validateDidactics, validateIhubBaseUrl, validateIhubTokenFormat } from "../ihub/didactics";
import { buildMomentVideoTimeline, buildTiktokTimeline, tiktokProjectName } from "./tiktok-timeline";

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
  env("settings", [{ op: "save_provider", provider: "externo", endpoint: "https://x", model: "m", apiKey: "segredo" },
    { op: "set_default_voice", voiceName: "Narrador" }]));
assert.equal(s.applied, 1); assert.ok(s.errors[0].includes("segredos"));

// Produção ponta a ponta: link + recorte, validações e jobs
const prod = applyProjectOps({ projects: [] }, env("projects", [
  { op: "create_production", url: "https://www.youtube.com/watch?v=pPjBSdhN5ow", start: "0:00", end: "0:58" },
  { op: "create_production", url: "não é url", start: 0, end: 10 },
  { op: "create_production", url: "https://youtu.be/x", start: "1:00", end: "0:30" },
  { op: "import_from_url", url: "https://youtu.be/x", startMs: 5000, endMs: 20000, name: "Cena", steps: ["translate", "transcribe"] },
]));
assert.equal(prod.applied, 2); assert.equal(prod.errors.length, 2);
assert.equal(prod.actions[0].startMs, 0); assert.equal(prod.actions[0].endMs, 58000);
assert.deepEqual(prod.actions[0].steps, DEFAULT_PRODUCTION_STEPS); // sem steps: fluxo completo sem interface
assert.deepEqual(prod.actions[1].steps, ["transcribe", "translate"]); // ordem canônica
const mediaProd = applyMediaOps({ assets: [] }, env("media", [
  { op: "import_from_url", url: "https://www.youtube.com/watch?v=x", start: 10, end: "1:10", steps: ["transcribe"] },
  { op: "import_media", paths: ["C:\\a.mp4", "C:\\b.mp4"] },
]));
assert.equal(mediaProd.applied, 1); assert.ok(mediaProd.errors[0].includes("uma mídia só"));
const jobs = applyCueOps(cue0, env("cues", [
  { op: "start_transcription" }, { op: "start_alignment" },
  { op: "start_translation" }, { op: "export_package", path: "C:\\saida.json" },
]));
assert.equal(jobs.applied, 3); assert.equal(jobs.errors.length, 1); // retranscrever sem confirm
assert.deepEqual(jobs.actions.map(a => a.type), ["start_alignment", "start_translation", "export_package"]);

// Pedidos ao agente: tradução sem provedor (produção/job/manual)
const reqCues = [
  { id: "c1", startMs: 0, endMs: 2000, text: "You both will be fine." },
  { id: "c2", startMs: 2000, endMs: 3500, text: "Trust me." },
];
const req = createTranslateRequest({ projectId: "p1", assetId: "a1", cues: reqCues, source: "production", productionId: "prod-1" });
assert.equal(req.kind, "translate"); assert.equal(req.context, "cues");
assert.equal(req.targetLanguage, "pt-BR"); assert.equal(req.status, "pending");
assert.deepEqual(req.cues, reqCues); assert.ok(req.id && req.createdAt);
// reaproveita pendente com as mesmas cues; cues novas substituem o pendente
const merged1 = mergeAgentRequest([], req);
assert.equal(merged1.reused, false);
const again = createTranslateRequest({ projectId: "p1", assetId: "a1", cues: reqCues, source: "job" });
const merged2 = mergeAgentRequest(merged1.list, again);
assert.equal(merged2.reused, true); assert.equal(merged2.request.id, req.id);
assert.equal(merged2.list.length, 1);
const changed = createTranslateRequest({ projectId: "p1", assetId: "a1", source: "job",
  cues: [{ id: "c9", startMs: 0, endMs: 1000, text: "New line." }] });
const merged3 = mergeAgentRequest(merged1.list, changed);
assert.equal(merged3.reused, false); assert.equal(merged3.list.length, 1);
assert.equal(merged3.list[0].id, changed.id);
assert.equal(pendingFromList(merged3.list, "p1", "a1").length, 1);
assert.equal(pendingFromList(merged3.list, "outro").length, 0);
// produção aguardando agente: waiting_agent, sem erro, mensagem certa
const waiting = productionWaitingAgentPatch("translate", req.id, 2, 0, WAITING_AGENT_MESSAGE);
assert.equal(waiting.stage, "translate"); assert.equal(waiting.status, "waiting_agent");
assert.equal(waiting.agentRequestId, req.id); assert.equal(waiting.error, null);
assert.equal(waiting.message, WAITING_AGENT_MESSAGE);
assert.ok(waiting.message!.includes("Aguardando a IA (Jokeborg)"));
// depois de cada etapa: o que falta no pipeline
assert.deepEqual(productionStepsAfter("translate", { steps: ["transcribe", "align", "translate", "export"] }), ["export"]);
assert.deepEqual(productionStepsAfter("translate", { steps: ["transcribe", "translate"] }), []);
assert.deepEqual(productionStepsAfter("divide", { steps: DEFAULT_PRODUCTION_STEPS }),
  ["translate", "didactics", "send_ihub"]);
assert.deepEqual(productionStepsAfter("didactics", { steps: DEFAULT_PRODUCTION_STEPS }), ["send_ihub"]);
// conclusão automática por traduções completas (contagem + texto não-vazio)
assert.equal(isRequestTranslated(req, []), false);
assert.equal(isRequestTranslated(req, [{ id: "c1", text: "Vocês vão ficar bem." }]), false);
assert.equal(isRequestTranslated(req, [
  { id: "c1", text: "Vocês vão ficar bem." }, { id: "c2", text: "  " }]), false);
assert.equal(isRequestTranslated(req, [
  { id: "c1", text: "Vocês vão ficar bem." }, { id: "c2", text: "Confia em mim." }]), true);
// agente traduz via set_translation e o pedido fecha pela detecção
const translated = applyCueOps({ cues: reqCues, translations: [] }, env("cues", [
  { op: "set_translation", id: "c1", text: "Vocês vão ficar bem." },
  { op: "set_translation", id: "c2", text: "Confia em mim." },
]));
assert.equal(translated.applied, 2);
assert.equal(isRequestTranslated(req, translated.state.translations), true);
const autoDone = completeInList([req], { id: req.id });
assert.equal(autoDone.completed.length, 1);
assert.equal(autoDone.list[0].status, "completed"); assert.ok(autoDone.list[0].completedAt);
assert.equal(completeInList(autoDone.list, { id: req.id }).completed.length, 0); // idempotente
// conclusão explícita por complete_agent_request (com e sem id)
const explicit = applyCueOps({ cues: reqCues, translations: [] }, env("cues", [
  { op: "complete_agent_request", id: req.id },
  { op: "complete_agent_request" },
]));
assert.equal(explicit.applied, 2); assert.equal(explicit.errors.length, 0);
assert.deepEqual(explicit.actions, [
  { type: "complete_agent_request", id: req.id },
  { type: "complete_agent_request", id: null },
]);
const byScope = completeInList([req], { projectId: "p1", assetId: "a1" });
assert.equal(byScope.completed.length, 1);
assert.equal(completeInList([req], { id: "inexistente" }).completed.length, 0);

// Conexão iHub: op send_to_ihub, etapa send_ihub e guarda de segredos
const didactics = {
  moments: [{ cueOrder: 1, expression: "while", meaningPt: "enquanto",
    explanation: "Liga duas ações ao mesmo tempo.", structure: "while + sujeito + verbo",
    examples: [{ en: "Wait while I cook.", pt: "Espera enquanto eu cozinho." }] }],
  dictation: { cueOrders: [1, 2] },
  review: { fromMoments: true },
};
assert.ok("didactics" in validateDidactics(didactics));
assert.ok("error" in validateDidactics({ moments: [{ cueOrder: 0 }] }));
assert.ok("error" in validateDidactics({ moments: [], token: "x" }));
assert.equal(findSecretField({ a: [{ access_token: "x" }] }), "a[0].access_token");
assert.equal(findSecretField(didactics), null);
const sendCues = applyCueOps(cue0, env("cues", [
  { op: "send_to_ihub", didactics },
  { op: "send_to_ihub" },
  { op: "send_to_ihub", didactics: { moments: [], apiKey: "segredo" } },
  { op: "send_to_ihub", token: "ihub_pat_nao-pode" },
]));
assert.equal(sendCues.applied, 2); assert.equal(sendCues.errors.length, 2);
assert.equal(sendCues.actions[0].type, "send_to_ihub");
assert.deepEqual(sendCues.actions[0].didactics, didactics);
assert.equal(sendCues.actions[1].didactics, null);
const sendMedia = applyMediaOps({ assets: [{ id: "a1", name: "cena.mp4", kind: "video" }] },
  env("media", [{ op: "send_to_ihub", didactics }, { op: "send_to_ihub", didactics: { moments: "não" } }]));
assert.equal(sendMedia.applied, 1); assert.equal(sendMedia.errors.length, 1);
// create_production: send_ihub explícito, didactics implica a etapa,
// padrão clássico não envia, segredo em qualquer nível rejeita
const prodSend = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30,
  steps: ["transcribe", "translate", "send_ihub"], didactics });
assert.ok(!("error" in prodSend));
if (!("error" in prodSend)) {
  assert.deepEqual(prodSend.steps, ["transcribe", "translate", "send_ihub"]);
  assert.deepEqual(prodSend.didactics, didactics);
}
const prodImplied = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30, didactics });
assert.ok(!("error" in prodImplied));
if (!("error" in prodImplied))
  // padrão completo, mas didática pronta na op dispensa a etapa didactics
  assert.deepEqual(prodImplied.steps, ["transcribe", "align", "divide", "translate", "send_ihub"]);
const prodClassic = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30 });
assert.ok(!("error" in prodClassic));
if (!("error" in prodClassic)) {
  assert.deepEqual(prodClassic.steps, DEFAULT_PRODUCTION_STEPS);
  assert.equal(prodClassic.didactics, null);
}
// steps explícitos clássicos: respeita exatamente, sem enviar ao iHub
const prodExplicit = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30,
  steps: ["transcribe", "align", "translate", "export"] });
assert.ok(!("error" in prodExplicit));
if (!("error" in prodExplicit))
  assert.deepEqual(prodExplicit.steps, ["transcribe", "align", "translate", "export"]);
assert.ok("error" in parseProductionFields({ url: "https://youtu.be/x", didactics: { moments: [], review: { password: "x" } } }));
assert.deepEqual(productionStepsAfter("translate", { steps: ["translate", "export", "send_ihub"] }),
  ["export", "send_ihub"]);
// URL/token da conexão (validação espelhada no Rust)
assert.deepEqual(validateIhubBaseUrl("https://ihubenglish.com/"), { baseUrl: "https://ihubenglish.com" });
assert.ok("error" in validateIhubBaseUrl("http://ihubenglish.com"));
assert.ok(!("error" in validateIhubBaseUrl("http://localhost:3000")));
assert.ok("error" in validateIhubBaseUrl("https://user:pass@ihubenglish.com"));
assert.ok("ok" in validateIhubTokenFormat("ihub_pat_abcDEF123456"));
assert.ok("error" in validateIhubTokenFormat("outra-coisa-qualquer"));

// Etapas divide/didactics: pedidos ao agente, ordem canônica, atalho lesson
const prodLesson = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30, steps: ["lesson"] });
assert.ok(!("error" in prodLesson));
if (!("error" in prodLesson)) assert.deepEqual(prodLesson.steps, DEFAULT_PRODUCTION_STEPS);
const prodOrder = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30,
  steps: ["send_ihub", "didactics", "translate", "divide", "align", "transcribe"] });
assert.ok(!("error" in prodOrder));
if (!("error" in prodOrder)) assert.deepEqual(prodOrder.steps, DEFAULT_PRODUCTION_STEPS);
assert.ok("error" in parseProductionFields({ url: "https://youtu.be/x", steps: ["voar"] }));
const divideReq = createAgentRequest({ kind: "divide", projectId: "p1", assetId: "a1",
  cues: reqCues, source: "production", productionId: "prod-1" });
assert.equal(divideReq.kind, "divide");
assert.equal(waitingAgentMessage("divide"), "Aguardando a IA (Jokeborg) dividir por falante…");
assert.equal(waitingAgentMessage("didactics"), "Aguardando a IA (Jokeborg) montar a didática…");
// divide e translate pendentes coexistem (um por kind); fechar um não fecha o outro
const both = mergeAgentRequest(mergeAgentRequest([], divideReq).list, req).list;
assert.equal(pendingFromList(both, "p1", "a1").length, 2);
const closedDivide = completeInList(both, { id: divideReq.id });
assert.equal(closedDivide.completed.length, 1);
assert.equal(pendingFromList(closedDivide.list, "p1", "a1")[0].kind, "translate");
// fechamento sem splits é válido (agente só fecha o pedido)
const noSplit = applyCueOps({ cues: reqCues, translations: [] }, env("cues", [
  { op: "complete_agent_request", id: divideReq.id },
]));
assert.equal(noSplit.applied, 1); assert.equal(noSplit.errors.length, 0);
// pedido de didática carrega cues traduzidas
const didacticsReq = createAgentRequest({ kind: "didactics", projectId: "p1", assetId: "a1",
  source: "production", productionId: "prod-1",
  cues: reqCues.map(c => ({ ...c, translation: "tradução" })) });
assert.equal(didacticsReq.cues[0].translation, "tradução");
// op set_didactics: válida, inválida e segredo rejeitado
const setDid = applyCueOps(cue0, env("cues", [
  { op: "set_didactics", didactics },
  { op: "set_didactics", didactics: { moments: "não" } },
  { op: "set_didactics", didactics: { moments: [], token: "segredo" } },
  { op: "set_didactics" },
]));
assert.equal(setDid.applied, 1); assert.equal(setDid.errors.length, 3);
assert.equal(setDid.actions[0].type, "set_didactics");
assert.deepEqual(setDid.actions[0].didactics, didactics);
// fila/segundo plano: ativa = running/waiting_agent/paused
assert.equal(isProductionActive(null), false);
assert.equal(isProductionActive({ status: "waiting_agent" } as never), true);
assert.equal(isProductionActive({ status: "paused" } as never), true);
assert.equal(isProductionActive({ status: "completed" } as never), false);

// Envio headless por projeto (contexto projects): qualquer projeto
// existente, sem abrir tela; didática omitida = guardada (serviço resolve)
const sendProjectsState = { projects: [
  { id: "suits-1", name: "Donna's Salary Is Actually Insane | Suits", status: "completed",
    project_type: "original", media_asset_id: "asset-1" },
  { id: "ttk-1", name: "Vídeo TTK", status: "in_progress", project_type: "ttk_media" },
] };
const sendProj = applyProjectOps(sendProjectsState, env("projects", [
  { op: "send_to_ihub", projectId: "suits-1", didactics },
  { op: "send_to_ihub", projectId: "suits-1" }, // sem didática: usa a guardada
  { op: "send_to_ihub", name: "donna's salary is actually insane | suits", assetId: "asset-1" },
  { op: "send_to_ihub", projectId: "inexistente" },
  { op: "send_to_ihub" },
  { op: "send_to_ihub", projectId: "ttk-1" },
  { op: "send_to_ihub", projectId: "suits-1", token: "ihub_pat_nao-pode" },
  { op: "send_to_ihub", projectId: "suits-1", didactics: { moments: [], review: { apiKey: "segredo" } } },
  { op: "send_to_ihub", projectId: "suits-1", didactics: { moments: "não" } },
]));
assert.equal(sendProj.applied, 3); assert.equal(sendProj.errors.length, 6);
assert.deepEqual(sendProj.actions[0], { type: "send_to_ihub_project", projectId: "suits-1",
  projectName: "Donna's Salary Is Actually Insane | Suits", assetId: null,
  defaultAssetId: "asset-1", didactics });
assert.equal(sendProj.actions[1].didactics, null); // omitida → guardada por projeto
assert.equal(sendProj.actions[2].assetId, "asset-1");
assert.ok(sendProj.errors[0].includes("projeto não encontrado"));
assert.ok(sendProj.errors[2].includes("ttk_media"));
assert.ok(sendProj.errors[3].includes("campo secreto"));
assert.ok(sendProj.errors[4].includes("campo secreto"));

// Correção de cues de draft existente (update_ihub_cues): lessonId
// obrigatório, didactics opcional, segredo rejeitado — cues e projects
const updCues = applyCueOps(cue0, env("cues", [
  { op: "update_ihub_cues", lessonId: 9, didactics },
  { op: "update_ihub_cues", lessonId: "9" },
  { op: "update_ihub_cues" },
  { op: "update_ihub_cues", lessonId: 0 },
  { op: "update_ihub_cues", lessonId: 9, token: "ihub_pat_nao-pode" },
  { op: "update_ihub_cues", lessonId: 9, didactics: { moments: "não" } },
]));
assert.equal(updCues.applied, 2); assert.equal(updCues.errors.length, 4);
assert.deepEqual(updCues.actions[0], { type: "update_ihub_cues", lessonId: "9", didactics });
assert.equal(updCues.actions[1].didactics, null);
assert.ok(updCues.errors[0].includes("lessonId é obrigatório"));
assert.ok(updCues.errors[2].includes("campo secreto"));
const updProj = applyProjectOps(sendProjectsState, env("projects", [
  { op: "update_ihub_cues", projectId: "suits-1", lessonId: 9, didactics },
  { op: "update_ihub_cues", projectId: "suits-1", lessonId: 9 },
  { op: "update_ihub_cues", projectId: "suits-1" },
  { op: "update_ihub_cues", projectId: "inexistente", lessonId: 9 },
  { op: "update_ihub_cues", projectId: "ttk-1", lessonId: 9 },
  { op: "update_ihub_cues", projectId: "suits-1", lessonId: 9, apiKey: "segredo" },
]));
assert.equal(updProj.applied, 2); assert.equal(updProj.errors.length, 4);
assert.deepEqual(updProj.actions[0], { type: "update_ihub_cues_project", projectId: "suits-1",
  projectName: "Donna's Salary Is Actually Insane | Suits", assetId: null,
  defaultAssetId: "asset-1", lessonId: "9", didactics });
assert.equal(updProj.actions[1].didactics, null);
// payload das cues do projeto: ordem sequencial, PT/speaker, regra 84/15
const cuePayload = buildCueUpdatePayload([
  { id: "b", startMs: 2000, endMs: 3500, text: "You heard me.", speaker: "Harvey" },
  { id: "a", startMs: 0, endMs: 1800, text: "Wait, what?", speaker: "Mike" },
], [{ id: "a", text: "Espera, o quê?" }]);
assert.ok(!("error" in cuePayload));
if (!("error" in cuePayload)) assert.deepEqual(cuePayload.cues, [
  { order: 1, startMs: 0, endMs: 1800, textEn: "Wait, what?", textPt: "Espera, o quê?", speaker: "Mike" },
  { order: 2, startMs: 2000, endMs: 3500, textEn: "You heard me.", textPt: null, speaker: "Harvey" },
]);
assert.ok("error" in buildCueUpdatePayload([], []));
assert.ok("error" in buildCueUpdatePayload(
  [{ id: "x", startMs: 0, endMs: 9000, text: "a".repeat(85) }], []));
assert.ok("error" in buildCueUpdatePayload(
  [{ id: "x", startMs: 0, endMs: 9000, text: Array(16).fill("word").join(" ") }], []));
assert.ok("error" in buildCueUpdatePayload(
  [{ id: "x", startMs: 0, endMs: 1000, text: "  " }], []));


// Melhor resolução sempre: sem quality = 0 (melhor); explícito respeitado
const prodBest = parseProductionFields({ url: "https://youtu.be/x", start: 0, end: 30 });
assert.ok(!("error" in prodBest));
if (!("error" in prodBest)) assert.equal(prodBest.quality, 0);
const prod720 = parseProductionFields({ url: "https://youtu.be/x", quality: 720 });
assert.ok(!("error" in prod720));
if (!("error" in prod720)) assert.equal(prod720.quality, 720);
const prodBestWord = parseProductionFields({ url: "https://youtu.be/x", quality: "best" });
assert.ok(!("error" in prodBestWord));
if (!("error" in prodBestWord)) assert.equal(prodBestWord.quality, 0);
assert.ok("error" in parseProductionFields({ url: "https://youtu.be/x", quality: 100 }));
assert.ok("error" in parseProductionFields({ url: "https://youtu.be/x", quality: "alta" }));

// Cortes dos moments: tempo exato resolvido das cues, persistido na
// didática guardada e removido antes de enviar ao iHub
const momentCues = [
  { id: "c1", startMs: 1000, endMs: 3000, text: "Wait while I cook." },
  { id: "c2", startMs: 3500, endMs: 5000, text: "Trust me." },
];
const enriched = enrichDidacticsWithCuts(didactics, momentCues);
assert.deepEqual(enriched.moments[0].cut, { cueId: "c1", startMs: 1000, endMs: 3000 });
assert.ok("didactics" in validateDidactics(enriched));
assert.ok("error" in validateDidactics({ moments: [{ ...didactics.moments[0], cut: { startMs: 5000, endMs: 1000 } }] }));
const resolvedCuts = resolveMomentCuts(enriched, []);
assert.ok(!("error" in resolvedCuts));
if (!("error" in resolvedCuts)) {
  assert.equal(resolvedCuts.cuts[0].startMs, 1000);
  assert.equal(resolvedCuts.cuts[0].cueId, "c1");
}
// didática antiga sem cut: resolve das cues persistidas; cue ausente = erro
const resolvedOld = resolveMomentCuts(didactics, momentCues);
assert.ok(!("error" in resolvedOld));
if (!("error" in resolvedOld)) assert.equal(resolvedOld.cuts[0].endMs, 3000);
assert.ok("error" in resolveMomentCuts(didactics, []));
assert.equal(stripMomentCuts(enriched).moments[0].cut, undefined);

// Timeline TikTok: cortes sequenciais sobre a MESMA mídia, folga com
// clamp, legenda EN+PT simultânea dentro da safe area (x 4–82, y 15–78)
let idSeq = 0;
const timeline = buildTiktokTimeline({
  ttkAssetId: "asset-ttk-1",
  mediaDurationMs: 6000,
  createId: () => `id-${++idSeq}`,
  cuts: [
    { cueOrder: 1, cueId: "c1", startMs: 1000, endMs: 3000, expression: "while",
      meaningPt: "enquanto", textEn: "Wait while I cook.", textPt: "Espera enquanto eu cozinho." },
    { cueOrder: 2, cueId: "c2", startMs: 5800, endMs: 6000, expression: "trust me",
      meaningPt: "confia em mim", textEn: "Trust me.", textPt: "" },
  ],
});
const payload = timeline.payload as { clips: any[]; captions: any[]; version: number };
assert.equal(payload.version, 1);
assert.equal(payload.clips.length, 2);
assert.ok(payload.clips.every(c => c.assetId === "asset-ttk-1")); // um vídeo só
assert.equal(payload.clips[0].sourceStartMs, 700); // folga de 300ms
assert.equal(payload.clips[0].sourceEndMs, 3300);
assert.equal(payload.clips[1].timelineStartMs, payload.clips[0].sourceEndMs - payload.clips[0].sourceStartMs);
assert.equal(payload.clips[1].sourceEndMs, 6000); // clamp na duração
assert.equal(payload.captions[0].captionMode, "bilingual");
assert.equal(payload.captions[0].captionEnglish, "Wait while I cook.");
assert.equal(payload.captions[0].captionTranslation, "Espera enquanto eu cozinho.");
assert.equal(payload.captions[0].startMs, 300); // sincronizada à fala, sem a folga
assert.equal(payload.captions[1].captionMode, "source"); // sem PT: só EN
for (const caption of payload.captions) {
  assert.ok(caption.x - caption.captionWidth / 2 >= 4);
  assert.ok(caption.x + caption.captionWidth / 2 <= 82);
  assert.ok(caption.y >= 15 && caption.y <= 78);
}
assert.equal(timeline.cuts[0].clipId, payload.clips[0].id);
assert.equal(timeline.cuts[0].captionId, payload.captions[0].id);
assert.equal(timeline.cuts[0].sourceStartMs, 1000); // tempo exato, sem folga
assert.equal(tiktokProjectName("Donna's Salary | Suits"), "TikTok — Donna's Salary | Suits");
assert.ok(tiktokProjectName("x".repeat(200)).length <= 80);

// Op manual create_tiktok_project: válida, inválida, ttk_media, segredo
const ttkOp = applyProjectOps(sendProjectsState, env("projects", [
  { op: "create_tiktok_project", projectId: "suits-1" },
  { op: "create_tiktok_project", name: "donna's salary is actually insane | suits", padMs: 500, force: true },
  { op: "create_tiktok_project", projectId: "inexistente" },
  { op: "create_tiktok_project" },
  { op: "create_tiktok_project", projectId: "ttk-1" },
  { op: "create_tiktok_project", projectId: "suits-1", padMs: 9999 },
  { op: "create_tiktok_project", projectId: "suits-1", token: "segredo" },
]));
assert.equal(ttkOp.applied, 2); assert.equal(ttkOp.errors.length, 5);
assert.deepEqual(ttkOp.actions[0], { type: "create_tiktok_project", projectId: "suits-1",
  projectName: "Donna's Salary Is Actually Insane | Suits", assetId: null,
  defaultAssetId: "asset-1", title: null, padMs: null, force: false });
assert.equal(ttkOp.actions[1].padMs, 500);
assert.equal(ttkOp.actions[1].force, true);
assert.ok(ttkOp.errors[2].includes("ttk_media"));
assert.ok(ttkOp.errors[4].includes("campo secreto"));


// Op build_tiktok_moment_project: válida (editor id e projectId), inválidas
const momentState = { projects: [
  { id: "ttk-proj", name: "TikTok — Suits", status: "in_progress",
    project_type: "ttk_media", ttk_project_id: "editor-1" },
  { id: "suits-1", name: "Suits", status: "completed", project_type: "original" },
] };
const momentOp = { op: "build_tiktok_moment_project", cutIndex: 8,
  hookText: "Gancho?", hookAudioPath: "C:\\hook.mp3",
  expressionText: "what you're getting yourself into",
  explanationAudioPath: "C:\\expl.mp3",
  closingText: "Link na bio", closingAudioPath: "C:\\close.mp3" };
const moment = applyProjectOps(momentState, env("projects", [
  { ...momentOp, ttkEditorProjectId: "editor-1" },
  { ...momentOp, projectId: "ttk-proj", open: false },
  { ...momentOp, projectId: "suits-1" },
  { ...momentOp, ttkEditorProjectId: "editor-1", cutIndex: undefined },
  { ...momentOp, ttkEditorProjectId: "editor-1", hookAudioPath: "" },
  { ...momentOp, ttkEditorProjectId: "editor-1", token: "segredo" },
]));
assert.equal(moment.applied, 2); assert.equal(moment.errors.length, 4);
assert.equal(moment.actions[0].type, "build_tiktok_moment_project");
assert.equal(moment.actions[0].sourceTtkEditorProjectId, "editor-1");
assert.equal(moment.actions[0].open, true);
assert.equal(moment.actions[1].open, false);
assert.ok(moment.errors[3].includes("campo secreto"));

// Builder do vídeo do moment: partes, caption deslocada, mudo sob narração
let mid = 0;
const momentTimeline = buildMomentVideoTimeline({
  videoAssetId: "video-1", sceneSourceStartMs: 76120, sceneSourceEndMs: 80760,
  mediaDurationMs: 86002,
  caption: { id: "cap-old", sourceClipId: "clip-8", isCaption: true,
    captionMode: "bilingual", captionEnglish: "EN", captionTranslation: "PT",
    startMs: 30180, endMs: 34220 },
  sourceClipTimelineStartMs: 29880,
  hookText: "Gancho?", hookAudio: { assetId: "a-hook", durationMs: 4280 },
  expressionText: "expr", explanationAudio: { assetId: "a-expl", durationMs: 7200 },
  closingText: "CTA", closingAudio: { assetId: "a-close", durationMs: 4240 },
  createId: () => `m-${++mid}`,
});
assert.deepEqual(momentTimeline.parts.map(p => [p.kind, p.startMs, p.endMs]), [
  ["hook", 0, 4280], ["scene", 4580, 9220],
  ["explanation", 9520, 16720], ["closing", 17020, 21260],
]);
assert.equal(momentTimeline.totalMs, 21260);
const mPayload = momentTimeline.payload as { clips: Record<string, unknown>[];
  captions: Record<string, unknown>[]; textLayers: Record<string, unknown>[] };
assert.equal(mPayload.captions.length, 1);
assert.equal(mPayload.captions[0].startMs, 4880); // 30180-29880+4580
assert.equal(mPayload.captions[0].endMs, 8920);
assert.equal(mPayload.textLayers.length, 3);
const sceneClips = mPayload.clips.filter(c => c.assetId === "video-1");
assert.ok(sceneClips.some(c => c.muted === false && c.timelineStartMs === 4580));
assert.ok(sceneClips.filter(c => c.timelineStartMs !== 4580).every(c => c.muted === true));
const audioStarts = mPayload.clips.filter(c => String(c.assetId).startsWith("a-"))
  .map(c => c.timelineStartMs).sort((a, b) => Number(a) - Number(b));
assert.deepEqual(audioStarts, [0, 9520, 17020]);

console.log("ops-domains: todos os testes passaram");

// Navegação 100% interna (22/12/2026)
const nav = applyProjectOps({ projects: [{ id: "p1", name: "Megamind", status: "in_progress", project_type: "original" }] },
  env("projects", [{ op: "open_editor", projectId: "p1" }, { op: "navigate", view: "settings" },
    { op: "focus_production" }, { op: "close_editor" }, { op: "resume_production" },
    { op: "navigate", view: "banana" }, { op: "open_editor", projectId: "sumiu" }]));
assert.equal(nav.applied, 5); assert.equal(nav.errors.length, 2);
assert.deepEqual(nav.actions.map(a => a.type),
  ["open_editor_project", "navigate", "focus_production", "close_editor", "resume_production"]);

// IA local APOSENTADA (22/12/2026): só status/limpeza; resto erro claro
const localAi = applyProjectOps({ projects: [] }, env("projects", [
  { op: "local_ai_status" },
  { op: "local_ai_download", confirmDownload: true }, // aposentada
  { op: "local_ai_load" }, // aposentada
  { op: "local_ai_task", kind: "translate_draft", cues: [{ id: "c1", text: "Hello there." }] }, // aposentada
  { op: "local_ai_cancel_task", taskId: "local-ai-1" }, // aposentada
  { op: "local_ai_delete" }, // sem confirm: recusada
  { op: "local_ai_delete", confirm: true },
  { op: "local_ai_unload" }, // aposentada
]));
assert.equal(localAi.applied, 2); assert.equal(localAi.errors.length, 6);
assert.deepEqual(localAi.actions.map(a => a.type),
  ["local_ai_status", "local_ai_delete"]);
assert.ok(localAi.errors.every(e => e.includes("aposentada") || e.includes("confirm:true")));
console.log("local-ai ops (aposentada): testes passaram");

// HyperFrames: motor motion ordenado pelo Jokeborg (22/12/2026)
const hf = applyProjectOps({ projects: [] }, env("projects", [
  { op: "hyperframes_status" },
  { op: "hyperframes_download" }, // sem confirmDownload: recusada (custo)
  { op: "hyperframes_download", confirmDownload: true },
  { op: "hyperframes_render", template: { expression: "put your past behind you", meaningPt: "deixar o passado pra trás", connected: { a: "put", b: "your", spoken: "putchór" } } },
  { op: "hyperframes_render" }, // sem html/template: recusada
  { op: "hyperframes_render", html: "<html></html>", quality: "banana" }, // quality inválida
  { op: "hyperframes_cancel_render", renderId: "hyperframes-1" },
  { op: "hyperframes_delete" }, // sem confirm: recusada
]));
assert.equal(hf.applied, 4); assert.equal(hf.errors.length, 4);
assert.deepEqual(hf.actions.map(a => a.type),
  ["hyperframes_status", "hyperframes_download", "hyperframes_render", "hyperframes_cancel_render"]);
console.log("hyperframes ops: testes passaram");

// Novelinha: create_project aceito; é projeto de vídeo (abre com
// open_project, sem open_editor/iHub/cues/create_tiktok_project) e não
// é fonte de build_tiktok_moment_project (só ttk_media dos moments)
const novState = { projects: [
  { id: "nov-1", name: "Novelinha — Ep. 1", status: "in_progress",
    project_type: "novelinha", ttk_project_id: "editor-nov" },
] };
const nov = applyProjectOps(novState, env("projects", [
  { op: "create_project", name: "Novelinha — Ep. 2", projectType: "novelinha" },
  { op: "create_project", name: "X", projectType: "banana" },
  { op: "open_project", id: "nov-1" },
  { op: "open_editor", id: "nov-1" },
  { op: "send_to_ihub", projectId: "nov-1" },
  { op: "update_ihub_cues", projectId: "nov-1", lessonId: 9 },
  { op: "create_tiktok_project", projectId: "nov-1" },
  { ...momentOp, projectId: "nov-1" },
]));
assert.equal(nov.applied, 2); assert.equal(nov.errors.length, 6);
assert.deepEqual(nov.actions[0], { type: "create_project",
  name: "Novelinha — Ep. 2", projectType: "novelinha", open: true });
assert.deepEqual(nov.actions[1], { type: "open_project", id: "nov-1" });
assert.ok(nov.errors[0].includes("ttk_media | novelinha | youtube_lesson | original"));
assert.ok(nov.errors[1].includes("novelinha abre com open_project"));
assert.ok(nov.errors[2].includes("novelinha") && nov.errors[2].includes("send_to_ihub"));
assert.ok(nov.errors[3].includes("novelinha") && nov.errors[3].includes("update_ihub_cues"));
assert.ok(nov.errors[4].includes("novelinha") && nov.errors[4].includes("create_tiktok_project"));
assert.ok(nov.errors[5].includes("ttk_media"));
console.log("novelinha ops: testes passaram");
