/**
 * Produção em SEGUNDO PLANO, quieta (Juliano, 21/12/2026: "quero quieto em
 * segundo plano, sem abrir telas").
 *
 * Este serviço é montado uma vez no App (invisível) e executa o pipeline
 * inteiro sem navegar, sem abrir projeto/editor, sem roubar foco e sem
 * diálogos: consultar → criar projeto → baixar → recortar → transcrever →
 * alinhar → dividir por falante (pedido ao agente) → traduzir (pedido) →
 * didática (pedido) → enviar ao iHub (rascunho). Progresso só pelo estado
 * publicado (ai-edit-state.json) e pelo indicador discreto do TaskCenter.
 *
 * Ops de resposta do agente (split_cue/set_translation/set_didactics/
 * complete_agent_request/send_to_ihub) são aplicadas aqui, sem editor
 * aberto, pelo watcher do contexto cues da produção. E a op
 * send_to_ihub do contexto projects envia QUALQUER projeto existente
 * (concluído/fechado inclusive) pelo mesmo caminho quieto
 * (sendProjectToIhubHeadless). Se o Juliano estiver
 * com o editor DESTE projeto aberto (escolha dele), quem aplica é o editor
 * (presença registrada) e o serviço só retoma quando o pedido fecha;
 * etapas que mutam cues (transcrever/alinhar) pausam com status claro em
 * vez de atrapalhar a tela dele, e retomam sozinhas ao fechar o editor.
 * Speaker/shadowing continuam manuais.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { runTrackedTask } from "../tasks/TaskCenter";
import { claimAiOps } from "./AiEditPanel";
import { emitAiActivity } from "./reactive";
import { emit } from "@tauri-apps/api/event";
import { applyCueOps, type AiCue } from "./ops-domains";
import {
  activeProductions, dequeueProduction, enqueueProduction, isAgentStep,
  loadProduction, loadProductionById, loadProductions, loadProductionQueue,
  MAX_ACTIVE_PRODUCTIONS, newProduction, pauseProduction, productionStepsAfter, resumeParkedProduction,
  productionWaitingAgentPatch, saveProduction, subscribeProduction,
  subscribeProductionQueue, updateProductionById,
  type AiProduction, type ProductionStep, type QueuedProduction,
} from "./production";
import {
  completeAgentRequests, createAgentRequest, loadAgentRequests,
  pendingAgentRequests, subscribeAgentRequests, upsertAgentRequest,
  waitingAgentMessage, type AgentRequestKind,
} from "./agent-requests";
import { buildCueUpdatePayload, enrichDidacticsWithCuts, loadStoredDidactics, saveStoredDidactics, type IhubDidactics, type IhubSendState } from "../ihub/didactics";
import { ensureTiktokProject, loadTiktokProjectState, type TiktokProjectState } from "./tiktok-project";
import { loadIhubSend, saveIhubSend, sendPackageToIhub, updateIhubCues } from "../ihub/ihub";

type Asset = { id: string; name: string; kind: string; sizeBytes: number; source: string;
  relativePath: string; durationMs?: number | null; sourceVideoId?: string | null;
  sourceStartMs?: number | null; sourceEndMs?: number | null };
type Translation = { id: string; startMs: number; endMs: number; text: string };

/* ---------------- Presença do editor (conflito com a tela dele) ---------------- */
const editorsPresent = new Set<string>();
const presenceListeners = new Set<() => void>();
const presenceKey = (projectId: string, assetId: string) => `${projectId}:${assetId}`;
export function registerEditorPresence(projectId: string, assetId: string): () => void {
  const key = presenceKey(projectId, assetId);
  editorsPresent.add(key);
  presenceListeners.forEach(fn => fn());
  return () => { editorsPresent.delete(key); presenceListeners.forEach(fn => fn()); };
}
export const isEditorPresent = (projectId: string, assetId: string) =>
  editorsPresent.has(presenceKey(projectId, assetId));

/* ---------------- Última produção concluída (para a fila não apagar) ---------------- */
export type ProductionSummary = { id: string; projectName: string | null; status: string;
  message: string; ihub: AiProduction["ihub"]; finishedAt: string };
const LAST_KEY = "nova-ai-production-last";
export function loadLastProductionSummary(): ProductionSummary | null {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    return raw ? JSON.parse(raw) as ProductionSummary : null;
  } catch { return null; }
}
function saveLastProductionSummary(prod: AiProduction) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({
      id: prod.id, projectName: prod.projectName, status: prod.status,
      message: prod.message, ihub: prod.ihub, finishedAt: new Date().toISOString(),
    } satisfies ProductionSummary));
  } catch { /* segue sem resumo */ }
}

/* ---------------- Entrada pública: iniciar ou enfileirar ---------------- */
/** Inicia já (até 5 simultâneas) ou enfileira. Nunca navega/abre tela. */
export function startOrQueueProduction(
  fields: QueuedProduction["fields"], projectId: string | null, projectName: string | null,
): { queued: boolean; position: number } {
  if (activeProductions().length >= MAX_ACTIVE_PRODUCTIONS) {
    enqueueProduction(fields, projectId, projectName);
    return { queued: true, position: loadProductionQueue().length };
  }
  beginProduction(fields, projectId, projectName);
  return { queued: false, position: 0 };
}

function beginProduction(
  fields: QueuedProduction["fields"], projectId: string | null, projectName: string | null,
) {
  const prod = newProduction(fields as never);
  saveProduction({ ...prod, projectId, projectName,
    stage: projectId ? "download" : "inspect",
    message: "Produção em segundo plano iniciada…" });
  scheduleEvaluate();
}

/* ---------------- Serviço ---------------- */
let started = false;
const runningKeys = new Set<string>();
let evaluating = false;
let evaluatePending = false;
let evaluateTimer: number | undefined;
const watcherKeys = new Set<string>();
const lastPublishKeys = new Map<string,string>();
let lastOpsErrors: string[] = [];

export function startBackgroundProduction() {
  if (started) return;
  started = true;
  subscribeProduction(() => scheduleEvaluate());
  subscribeAgentRequests(() => scheduleEvaluate());
  subscribeProductionQueue(() => scheduleEvaluate());
  presenceListeners.add(() => scheduleEvaluate());
  void listen<{ context: string; contextId: string | null; content: string }>(
    "ai-edit:ops", event => { void onCuesOps(event.payload); });
  // Progresso discreto (TaskCenter/estado), sem tocar na tela.
  for (const eventName of ["media-task-progress", "transcription-progress", "alignment-progress"]) {
    void listen<{ projectId?: string; assetId?: string; percent?: number;
      message?: string; completed?: number; total?: number }>(eventName, event => {
      const prod = activeProductions().find(x => x.status === "running"
        && (!event.payload.projectId || x.projectId === event.payload.projectId));
      if (!prod) return;
      const percent = typeof event.payload.percent === "number" ? event.payload.percent
        : event.payload.total ? Math.round((event.payload.completed ?? 0) / event.payload.total * 100) : null;
      updateProductionById(prod.id, { percent, ...(event.payload.message ? { message: event.payload.message } : {}) });
    });
  }
  scheduleEvaluate();
}

function scheduleEvaluate() {
  evaluatePending = true;
  window.clearTimeout(evaluateTimer);
  evaluateTimer = window.setTimeout(() => { void evaluate(); }, 150);
}

async function evaluate() {
  if (evaluating) { evaluatePending = true; return; }
  evaluating = true; evaluatePending = false;
  try {
    // Preenche vagas (até 5) com a fila; terminais viram resumo.
    for (const prod of loadProductions())
      if (["completed","failed","cancelled"].includes(prod.status)) saveLastProductionSummary(prod);
    while (activeProductions().length < MAX_ACTIVE_PRODUCTIONS) {
      const next = dequeueProduction(); if (!next) break;
      beginProduction(next.fields, next.projectId, next.projectName);
    }
    // Lança cada ativa sem esperar as outras: leves em paralelo,
    // pesado serializado pelo scheduler de tarefas (runTrackedTask).
    for (const prod of activeProductions()) {
      if (prod.projectId && prod.assetId) void ensureCuesWatcher(prod);
      if (prod.status === "waiting_agent") {
        const pending = pendingAgentRequests(prod.projectId ?? undefined, prod.assetId ?? undefined);
        const still = pending.some(r => r.id === prod.agentRequestId)
          || pending.some(r => r.kind === prod.stage && r.productionId === prod.id);
        if (!still && isAgentStep(prod.stage as ProductionStep)) {
          const remaining = productionStepsAfter(prod.stage as ProductionStep, prod);
          updateProductionById(prod.id, { agentRequestId: null, error: null, status: "running" });
          const fresh = loadProductionById(prod.id)!;
          void (remaining.length ? runSteps(fresh, remaining) : Promise.resolve(finishProduction(fresh)))
            .catch(e => failProduction(prod.id, e));
        }
        continue;
      }
      if (prod.status === "paused")
        updateProductionById(prod.id, { status: "running", error: null, message: "Retomando produção em segundo plano…" });
      void runFromCurrentStage(loadProductionById(prod.id) ?? prod)
        .catch(e => failProduction(prod.id, e));
    }
  } finally { evaluating = false; if (evaluatePending) scheduleEvaluate(); }
}
function failProduction(id: string, e: unknown) {
  const prod = loadProductionById(id);
  if (prod && !["completed","cancelled","suspended"].includes(prod.status))
    updateProductionById(id, { stage: "failed", status: "failed", error: String(e),
      message: "Falha na produção em segundo plano." });
  scheduleEvaluate();
}

async function runFromCurrentStage(prod: AiProduction) {
  const key = `${prod.id}:runner`;
  if (runningKeys.has(key)) return;
  runningKeys.add(key);
  try { await runFromCurrentStageInner(prod); } finally { runningKeys.delete(key); scheduleEvaluate(); }
}
async function runFromCurrentStageInner(prod: AiProduction) {
  // Etapas iniciais (inspect→trim) e retomada após fechar o app.
  if (["inspect", "create_project", "download", "trim"].includes(prod.stage) || !prod.assetId) {
    await runPipelineStart(prod);
    return;
  }
  const at = prod.steps.indexOf(prod.stage as ProductionStep);
  await runSteps(prod, at >= 0 ? prod.steps.slice(at) : prod.steps);
}

/** inspect → criar projeto (se preciso) → baixar → recortar. Sem navegar. */
async function runPipelineStart(prod: AiProduction) {
  const key = `${prod.id}:start`;
  if (runningKeys.has(key)) return;
  runningKeys.add(key);
  try {
    // Trecho já pronto neste projeto (mesmo vídeo/recorte, qualidade que
    // satisfaz o pedido — 0 = melhor resolução p/ mídia TikTok): pula
    // inspect/download/trim inteiros em vez de baixar de novo.
    if (prod.projectId && !prod.assetId && prod.endMs !== null) {
      const reusable = await invoke<Asset | null>("nova_find_reusable_clip", {
        projectId: prod.projectId, url: prod.url,
        startMs: prod.startMs, endMs: prod.endMs, maxHeight: prod.quality,
      }).catch(() => null);
      if (reusable) {
        updateProductionById(prod.id, { assetId: reusable.id, assetName: reusable.name,
          stage: "trim", status: "running", error: null, percent: null,
          message: "Trecho já disponível no projeto — reutilizando sem baixar de novo.",
          artifacts: [{ kind: "clip", id: reusable.id, name: reusable.name }] });
        const fresh = loadProductionById(prod.id)!;
        if (!fresh.steps.length) { finishProduction(fresh); return; }
        runningKeys.delete(key);
        await runSteps(fresh, fresh.steps);
        return;
      }
    }
    if (prod.assetId) { // mídia já associada: nada de inspect à toa
      const fresh = loadProductionById(prod.id)!;
      if (!fresh.steps.length) { finishProduction(fresh); return; }
      runningKeys.delete(key);
      await runSteps(fresh, fresh.steps);
      return;
    }
    updateProductionById(prod.id, { stage: "inspect", status: "running", error: null, message: "Consultando o vídeo…" });
    const info = await runTrackedTask("download", "Consultar vídeo (produção em segundo plano)",
      () => invoke<{ title: string; durationMs?: number | null }>("nova_inspect_youtube", { url: prod.url }));
    const endMs = prod.endMs ?? info.durationMs ?? null;
    if (endMs === null || endMs - prod.startMs < 300)
      throw new Error("Recorte inválido para a duração do vídeo.");
    let projectId = prod.projectId;
    let projectName = prod.projectName;
    if (!projectId) {
      projectName = (prod.name ?? info.title ?? "Produção").slice(0, 80);
      updateProductionById(prod.id, { stage: "create_project", message: `Criando projeto "${projectName}"…` });
      const project = await invoke<{ id: string }>("create_project",
        { name: projectName, projectType: "original" });
      projectId = project.id;
      updateProductionById(prod.id, { projectId, projectName });
    }
    let assetId = prod.assetId;
    let assetName = prod.assetName;
    if (!assetId) {
      updateProductionById(prod.id, { stage: "download", percent: 1, message: `Baixando "${info.title}"…` });
      const cached = await runTrackedTask("download", "Baixar vídeo original (segundo plano)",
        () => invoke<{ videoId: string; title: string }>("nova_prepare_youtube_cache",
          { projectId, url: prod.url, maxHeight: prod.quality }));
      updateProductionById(prod.id, { stage: "trim", percent: null, message: "Recortando o trecho…",
        artifacts: [{ kind: "video_original", id: cached.videoId, name: cached.title }] });
      const asset = await runTrackedTask("trim", "Recortar vídeo (segundo plano)",
        () => invoke<Asset>("nova_trim_youtube_cache",
          { projectId, videoId: cached.videoId, startMs: prod.startMs, endMs }));
      assetId = asset.id; assetName = asset.name;
      updateProductionById(prod.id, { assetId, assetName,
        artifacts: [{ kind: "video_original", id: cached.videoId, name: cached.title },
          { kind: "clip", id: asset.id, name: asset.name }] });
    }
    const fresh = loadProductionById(prod.id)!;
    if (!fresh.steps.length) { finishProduction(fresh); return; }
    runningKeys.delete(key);
    await runSteps(fresh, fresh.steps);
  } finally {
    runningKeys.delete(key);
  }
}

const loadCuesFor = (projectId: string, assetId: string) =>
  invoke<AiCue[]>("load_project_subtitles", { projectId, assetId });
const loadTranslationsFor = (projectId: string, assetId: string) =>
  invoke<Translation[]>("load_project_translations", { projectId, assetId })
    .catch(() => [] as Translation[]);
const loadCues = (prod: AiProduction) => loadCuesFor(prod.projectId!, prod.assetId!);
const loadTranslations = (prod: AiProduction) =>
  loadTranslationsFor(prod.projectId!, prod.assetId!);

async function runSteps(prodIn: AiProduction, steps: ProductionStep[]) {
  const key = `${prodIn.id}:steps:${steps.join(",")}`;
  if (runningKeys.has(key)) return;
  runningKeys.add(key);
  try {
    for (const step of steps) {
      const slot = loadProductionById(prodIn.id);
      if (!slot || slot.id !== prodIn.id || slot.status === "suspended" || slot.status === "cancelled")
        return; // pausada/alternada no meio: não avança nem toca na outra
      const prod = slot;
      if (!prod.projectId || !prod.assetId) throw new Error("Produção sem projeto/mídia.");
      // Editor aberto não pausa nada (22/12/2026): o serviço aplica no
      // estado persistido e avisa a tela pra recarregar.
      if (isAgentStep(step)) {
        const asked = await requestAgentStage(prod, step as AgentRequestKind);
        if (asked === "skip") continue; // didática já autorada
        return; // waiting_agent — retoma quando o pedido fechar
      }
      updateProductionById(prod.id, { stage: step, status: "running", percent: null, error: null,
        message: { transcribe: "Transcrevendo…", align: "Alinhando palavras…",
          export: "Exportando pacote…", send_ihub: "Enviando lição (rascunho) para o iHub…" }[step as "transcribe" | "align" | "export" | "send_ihub"] });
      if (step === "transcribe") {
        const result = await runTrackedTask("transcription", "Transcrever vídeo (segundo plano)",
          () => invoke<{ cues: AiCue[]; language?: string | null }>("nova_transcribe_media", {
            projectId: prod.projectId, assetId: prod.assetId,
            language: prod.language, localModel: "small",
          }));
        if (!result.cues.length) throw new Error("A transcrição não encontrou fala neste vídeo.");
        const cues = result.cues.map(c => ({ ...c,
          language: result.language ?? prod.language ?? null,
          wordAlignment: null, wordAlignmentHash: null, words: c.words ?? [] }));
        await invoke("save_project_subtitles", { projectId: prod.projectId, assetId: prod.assetId, cues });
        await invoke("save_project_translations", { projectId: prod.projectId, assetId: prod.assetId, translations: [] });
        await invoke("clear_project_editorial_result", { projectId: prod.projectId, assetId: prod.assetId })
          .catch(() => undefined);
        updateProductionById(prod.id, { cuesCount: cues.length, translationsCount: 0 });
      } else if (step === "align") {
        const cues = await loadCues(prod);
        if (!cues.length) throw new Error("Nada para alinhar (sem cues).");
        const language = prod.language ?? cues.find(c => c.language)?.language ?? null;
        if (!language && cues.some(c => c.wordAlignment !== "whisperx" && c.text.trim()))
          throw new Error("Idioma da fala não registrado: informe language na op de produção para alinhar em segundo plano.");
        await runTrackedTask("transcription", "Alinhar palavras com WhisperX (segundo plano)",
          () => invoke("align_project_subtitles",
            { projectId: prod.projectId, assetId: prod.assetId, language }));
      } else if (step === "export") {
        if (!prod.exportPath)
          throw new Error("Export em segundo plano exige exportPath na op (sem diálogo de salvar).");
        const payload = await buildPackage(prod);
        const bytes = Array.from(new TextEncoder().encode(JSON.stringify(payload, null, 2)));
        await runTrackedTask("export", "Exportar pacote (segundo plano)",
          () => invoke("save_generated_json", { path: prod.exportPath, bytes }));
        updateProductionById(prod.id, { artifacts: [...(loadProductionById(prod.id)?.artifacts ?? []),
          { kind: "package", path: prod.exportPath }] });
      } else if (step === "send_ihub") {
        const rawDidactics = prod.didactics
          ?? loadStoredDidactics(prod.projectId, prod.assetId);
        // Tempos exatos dos cortes persistidos junto à didática.
        const didactics = rawDidactics
          ? enrichDidacticsWithCuts(rawDidactics, await loadCues(prod)) : null;
        if (didactics) {
          saveStoredDidactics(prod.projectId, prod.assetId, didactics);
          updateProductionById(prod.id, { didactics });
        }
        const result = await enqueueIhubSend(async () =>
          sendPackageToIhub(await buildPackage(prod), didactics,
            { projectId: prod.projectId, projectName: prod.projectName }));
        updateProductionById(prod.id, { ihub: result });
        if (result.status === "error")
          throw new Error(result.error ?? "Falha no envio ao iHub.");
        if (result.adminUrl)
          updateProductionById(prod.id, { artifacts: [...(loadProductionById(prod.id)?.artifacts ?? []),
            { kind: result.status === "duplicate" ? "ihub_duplicate" : "ihub_lesson",
              id: result.lessonId != null ? String(result.lessonId) : undefined,
              name: result.adminUrl }] });
        // Job continua: projeto TikTok dos moments (quieto, idempotente).
        updateProductionById(prod.id, { stage: "send_ihub", percent: null,
          message: "Criando projeto TikTok dos Learning Moments…" });
        const tiktok = await afterIhubSend(result,
          { projectId: prod.projectId, projectName: prod.projectName, assetId: prod.assetId },
          didactics);
        if (tiktok) {
          updateProductionById(prod.id, { tiktok,
            artifacts: [...(loadProductionById(prod.id)?.artifacts ?? []),
              ...(tiktok.ttkProjectId
                ? [{ kind: "tiktok_project", id: tiktok.ttkProjectId, name: tiktok.name ?? undefined }]
                : [])] });
        }
      }
    }
    finishProduction(loadProductionById(prodIn.id) ?? prodIn);
  } finally {
    runningKeys.delete(key);
  }
}

function finishProduction(prod: AiProduction) {
  const current = loadProductionById(prod.id);
  if (!current || current.status === "suspended") return;
  const ihub = current?.ihub ?? prod.ihub;
  const tiktok = current?.tiktok ?? prod.tiktok ?? null;
  const tiktokNote = tiktok?.status === "created"
    ? ` Projeto TikTok criado com ${tiktok.cutsCount} corte(s); narração aguarda roteiro aprovado.`
    : tiktok?.status === "exists"
      ? " Projeto TikTok já existia (não duplicado)."
      : tiktok?.status === "error"
        ? ` Projeto TikTok não criado: ${tiktok.error}`
        : "";
  updateProductionById(prod.id, { stage: "done", status: "completed", percent: 100, error: null,
    agentRequestId: null,
    message: (ihub?.status === "duplicate"
      ? "Produção concluída: lição já existia no iHub (duplicata bloqueada)."
      : ihub?.status === "created"
        ? "Produção concluída: lição criada como rascunho no iHub."
        : "Produção concluída em segundo plano.") + tiktokNote });
  const done = loadProductionById(prod.id);
  if (done) saveLastProductionSummary(done);
  scheduleEvaluate(); // próxima da fila, se houver
}

/** Cria/reaproveita o pedido da etapa e pausa em waiting_agent. */
async function requestAgentStage(
  prod: AiProduction, kind: AgentRequestKind,
): Promise<"waiting" | "skip"> {
  const cues = await loadCues(prod);
  if (!cues.length) throw new Error("Sem cues para a etapa do agente.");
  const translations = await loadTranslations(prod);
  if (kind === "didactics" && prod.didactics) return "skip"; // já autorada nesta produção
  const requestCues = cues.map(c => ({ id: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text,
    ...(kind === "didactics"
      ? { translation: translations.find(t => t.id === c.id)?.text ?? null } : {}) }));
  const { request, reused } = upsertAgentRequest(createAgentRequest({
    kind, projectId: prod.projectId!, assetId: prod.assetId!, cues: requestCues,
    source: "production", productionId: prod.id,
  }));
  if (kind === "translate" && !reused) {
    // Pedido novo de tradução substitui traduções atuais (detecção inequívoca).
    await invoke("save_project_translations",
      { projectId: prod.projectId, assetId: prod.assetId, translations: [] }).catch(() => undefined);
  }
  updateProductionById(prod.id, productionWaitingAgentPatch(kind, request.id, cues.length,
    kind === "translate" && !reused ? 0 : translations.length, waitingAgentMessage(kind)));
  void ensureCuesWatcher(loadProductionById(prod.id) ?? prod);
  return "waiting";
}

/* ---------------- Pacote iHub (mesmo payload do export_package) ---------------- */
async function buildPackageFor(
  projectId: string, projectName: string | null, assetId?: string | null,
  strictAsset = false,
): Promise<{ payload: unknown; asset: Asset; cuesCount: number }> {
  const assets = await invoke<Asset[]>("list_project_media", { projectId });
  // assetId explícito (op) é estrito; assetId preferido (mídia do projeto)
  // cai para o primeiro vídeo se estiver defasado.
  const asset = (assetId ? assets.find(a => a.id === assetId) : undefined)
    ?? (strictAsset && assetId ? undefined
      : assets.find(a => a.kind === "video") ?? assets[0]);
  if (!asset)
    throw new Error(assetId
      ? "Mídia (assetId) não encontrada neste projeto."
      : "Este projeto ainda não tem mídia associada.");
  const [cues, translations] = await Promise.all([
    loadCuesFor(projectId, asset.id), loadTranslationsFor(projectId, asset.id)]);
  const editorial = await invoke<{ suggestions?: any[] } | null>("load_project_editorial_result",
    { projectId, assetId: asset.id, cues }).catch(() => null);
  const suggestions = Array.isArray(editorial?.suggestions) ? editorial.suggestions : [];
  const captions = cues.map((cue, index) => {
    const suggestion = suggestions.find((item: any) => item.cue_id === cue.id);
    const lineTranslation = translations.find(t => t.id === cue.id);
    return {
      id: cue.id, order: index + 1, start_ms: cue.startMs, end_ms: cue.endMs,
      language: cue.language ?? null, text: cue.text,
      word_alignment_engine: cue.wordAlignment ?? null,
      translation_pt: suggestion?.approved_pt ?? lineTranslation?.text ?? "",
      word_alignment: (cue.words ?? []).map(w => ({ text: w.text, start_ms: w.startMs, end_ms: w.endMs })),
      word_translations: Array.isArray(suggestion?.word_translations)
        ? suggestion.word_translations.map((w: any) => ({
            word_id: w.word_id, order: w.order, leading: w.leading ?? "",
            text: w.surface, start_ms: w.start_ms, end_ms: w.end_ms, translation_pt: w.pt }))
        : [],
    };
  });
  const payload = {
    contract: "nova-generator-media-editor/1.0", version: 1,
    project: { id: projectId, name: projectName },
    assets: [{
      asset_id: asset.id, file_name: asset.name, kind: asset.kind, size_bytes: asset.sizeBytes,
      relative_path: asset.relativePath, source: asset.source,
      duration_ms: asset.durationMs ?? null, source_video_id: asset.sourceVideoId ?? null,
      source_start_ms: asset.sourceStartMs ?? null, source_end_ms: asset.sourceEndMs ?? null,
      subtitles: { language: cues.find(c => c.language)?.language ?? null, captions },
    }],
    generated_at: new Date().toISOString(),
  };
  return { payload, asset, cuesCount: cues.length };
}

async function buildPackage(prod: AiProduction): Promise<unknown> {
  const { payload } = await buildPackageFor(prod.projectId!, prod.projectName, prod.assetId);
  return payload;
}

/* ---------------- Envio ao iHub: um por vez, sem retry ---------------- */
// Serializa TODOS os envios (etapa da produção, op no editor de cues e
// envio headless por projeto): nunca dois imports em voo, nunca retry
// automático — duplicata volta como estado, erro como estado sanitizado.
let ihubSendChain: Promise<unknown> = Promise.resolve();
function enqueueIhubSend<T>(fn: () => Promise<T>): Promise<T> {
  const run = ihubSendChain.then(fn, fn);
  ihubSendChain = run.then(() => undefined, () => undefined);
  return run;
}


/**
 * Continuação do job pós-iHub (Juliano, 21/12/2026): envio criado (ou
 * duplicata — lesson já existe) com Learning Moments gera o projeto
 * TikTok dos cortes, quieto, reusando o vídeo já baixado. Idempotente:
 * duplicata/reenvio não cria outro projeto. Falha aqui NÃO desfaz nem
 * reprova o envio ao iHub — vira estado `tiktok` com o erro. Sem
 * didática/moments, não há cortes: pula sem ruído. Narração nunca é
 * gerada aqui (roteiro → aprovação do Juliano → voz).
 */
async function afterIhubSend(
  result: IhubSendState,
  origin: { projectId: string; projectName: string | null; assetId?: string | null },
  didactics: IhubDidactics | null,
): Promise<TiktokProjectState | null> {
  if (result.status !== "created" && result.status !== "duplicate") return null;
  if (!didactics?.moments.length) return null;
  return ensureTiktokProject({
    sourceProjectId: origin.projectId,
    sourceProjectName: origin.projectName,
    assetId: origin.assetId ?? null,
    didactics,
    lessonId: result.lessonId,
    title: result.title ?? origin.projectName,
  });
}

/**
 * Envio HEADLESS de qualquer projeto existente (concluído ou não, aberto
 * ou fechado) — op send_to_ihub no contexto projects. Roda aqui, no
 * serviço de fundo: zero navegação, zero abertura de tela, zero foco,
 * zero diálogo. A op só é aplicada pelo App (contexto projects), então
 * não há aplicação dupla mesmo com o editor do projeto aberto (o
 * registro de presença segue decidindo quem aplica ops de cues: editor
 * ou serviço); nesse caso o pacote lê as cues persistidas, que o
 * editor salva a cada edição.
 * Didática omitida = guardada por projeto+mídia (set_didactics), se
 * houver; didática informada fica guardada para reenvios futuros.
 * Resultado sempre no estado publicado (ihub), nunca exceção para a tela.
 */
export function sendProjectToIhubHeadless(input: {
  projectId: string; projectName: string | null;
  assetId?: string | null; defaultAssetId?: string | null;
  didactics?: IhubDidactics | null;
}): Promise<IhubSendState> {
  const origin = { projectId: input.projectId, projectName: input.projectName };
  return enqueueIhubSend(async () => {
    try {
      const { payload, asset, cuesCount } = await buildPackageFor(
        input.projectId, input.projectName,
        input.assetId ?? input.defaultAssetId, !!input.assetId);
      if (!cuesCount)
        throw new Error("Projeto sem cues: transcreva (e traduza) antes de enviar ao iHub.");
      const rawDidactics = input.didactics
        ?? loadStoredDidactics(input.projectId, asset.id);
      const didactics = rawDidactics
        ? enrichDidacticsWithCuts(rawDidactics, await loadCuesFor(input.projectId, asset.id))
        : null;
      if (didactics) saveStoredDidactics(input.projectId, asset.id, didactics);
      const result = await runTrackedTask("export", "Enviar lição ao iHub (segundo plano)",
        () => sendPackageToIhub(payload, didactics, origin));
      // Job continua: projeto TikTok dos moments (quieto, idempotente).
      await afterIhubSend(result,
        { projectId: input.projectId, projectName: input.projectName, assetId: asset.id },
        didactics);
      return result;
    } catch (e) {
      // sendPackageToIhub já gravou o estado de erro; erros anteriores ao
      // envio (sem mídia/cues) gravam aqui. Mensagem sanitizada, sem token.
      const current = loadIhubSend();
      if (current.status === "error" && current.projectId === input.projectId) return current;
      return saveIhubSend({
        status: "error", lessonId: null, adminUrl: null, title: input.projectName,
        message: null, error: String(e), didactics: null, updatedAt: null, ...origin,
      });
    }
  });
}

/**
 * Correção HEADLESS das cues de uma lição draft existente — op
 * update_ihub_cues no contexto projects. Lê as cues persistidas do
 * projeto (editor salva a cada edição), envia ao endpoint de cues e,
 * com didática (da op ou guardada por projeto+mídia), reaplica em
 * seguida com os cueOrders novos. Quieto: zero navegação/foco/diálogo;
 * resultado (updated/error sanitizado) no estado publicado (ihub).
 * Lição publicada é recusada pelo servidor (409) — nunca publica.
 */
export function updateProjectIhubCuesHeadless(input: {
  projectId: string; projectName: string | null;
  assetId?: string | null; defaultAssetId?: string | null;
  lessonId: string; didactics?: IhubDidactics | null;
}): Promise<IhubSendState> {
  const origin = { projectId: input.projectId, projectName: input.projectName };
  return enqueueIhubSend(async () => {
    try {
      const { asset } = await buildPackageFor(
        input.projectId, input.projectName,
        input.assetId ?? input.defaultAssetId, !!input.assetId);
      const [cues, translations] = await Promise.all([
        loadCuesFor(input.projectId, asset.id),
        loadTranslationsFor(input.projectId, asset.id)]);
      const payload = buildCueUpdatePayload(cues, translations);
      if ("error" in payload) throw new Error(payload.error);
      const rawDidactics = input.didactics
        ?? loadStoredDidactics(input.projectId, asset.id);
      const didactics = rawDidactics
        ? enrichDidacticsWithCuts(rawDidactics, cues) : null;
      if (didactics) saveStoredDidactics(input.projectId, asset.id, didactics);
      return await runTrackedTask("export", "Corrigir cues da lição no iHub (segundo plano)",
        () => updateIhubCues(input.lessonId, payload.cues, didactics, origin));
    } catch (e) {
      const current = loadIhubSend();
      if (current.status === "error" && current.projectId === input.projectId
        && String(current.lessonId) === input.lessonId) return current;
      return saveIhubSend({
        status: "error", lessonId: input.lessonId, adminUrl: null,
        title: input.projectName, message: null, error: String(e),
        didactics: null, updatedAt: null, ...origin,
      });
    }
  });
}

/* ---------------- Watcher de cues headless (ops de resposta) ---------------- */
async function ensureCuesWatcher(prod: AiProduction) {
  if (!prod.projectId || !prod.assetId) return;
  const contextId = `${prod.projectId}-${prod.assetId}`;
  if (!watcherKeys.has(contextId)) {
    watcherKeys.add(contextId);
    try { await invoke("ai_edit_context_watch_start", { context: "cues", contextId }); }
    catch { watcherKeys.delete(contextId); return; }
  }
  await publishCuesState(prod);
}

async function publishCuesState(prod: AiProduction, force = false) {
  if (!prod.projectId || !prod.assetId) return;
  if (isEditorPresent(prod.projectId, prod.assetId)) return; // editor publica
  const publishKey = [prod.id, prod.stage, prod.status, prod.agentRequestId,
    prod.cuesCount, prod.translationsCount, lastOpsErrors.join("|"),
    prod.ihub?.status, prod.tiktok?.status, prod.tiktok?.ttkProjectId].join(":");
  if (!force && publishKey === lastPublishKeys.get(prod.id)) return;
  lastPublishKeys.set(prod.id, publishKey);
  const [cues, translations] = await Promise.all([
    loadCues(prod).catch(() => [] as AiCue[]), loadTranslations(prod)]);
  const state = {
    version: "1.0", context: "cues", projectId: prod.projectId, assetId: prod.assetId,
    assetName: prod.assetName, background: true,
    production: loadProductionById(prod.id), productions: loadProductions(),
    ihub: loadProductionById(prod.id)?.ihub ?? loadIhubSend(),
    tiktok: loadProductionById(prod.id)?.tiktok ?? loadTiktokProjectState(),
    momentCuts: (loadStoredDidactics(prod.projectId, prod.assetId)?.moments ?? [])
      .map(m => ({ cueOrder: m.cueOrder, expression: m.expression,
        meaningPt: m.meaningPt, startMs: m.cut?.startMs ?? null, endMs: m.cut?.endMs ?? null })),
    agentRequests: pendingAgentRequests(prod.projectId, prod.assetId),
    cuesCount: cues.length, translationsCount: translations.length,
    alignedCues: cues.filter(c => c.wordAlignment === "whisperx").length,
    lastOpsErrors,
    cues: cues.map(c => ({ id: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text,
      speaker: c.speaker ?? null, language: c.language ?? null,
      translation: translations.find(t => t.id === c.id)?.text ?? null, words: c.words ?? [] })),
  };
  await invoke("ai_edit_context_write_state", {
    context: "cues", contextId: `${prod.projectId}-${prod.assetId}`,
    payload: JSON.stringify(state, null, 2),
  }).catch(() => undefined);
}

async function onCuesOps(payload: { context: string; contextId: string | null; content: string }) {
  if (payload.context !== "cues") return;
  const prod = loadProductions().find(x => x.projectId && x.assetId
    && payload.contextId === `${x.projectId}-${x.assetId}`);
  if (!prod?.projectId || !prod.assetId) return;
  if (!claimAiOps("cues", payload.contextId, payload.content)) return;
  emitAiActivity({ context: "cues", contextId: payload.contextId, phase: "applying" });
  const [cues, translations] = await Promise.all([loadCues(prod), loadTranslations(prod)]);
  const result = applyCueOps({ cues, translations }, payload.content);
  const errors = [...result.errors];
  if (result.applied > 0) {
    try {
      await invoke("save_project_subtitles",
        { projectId: prod.projectId, assetId: prod.assetId, cues: result.state.cues });
      await invoke("save_project_translations",
        { projectId: prod.projectId, assetId: prod.assetId, translations: result.state.translations });
    } catch (e) { errors.push("autosave: " + String(e)); }
  }
  for (const action of result.actions) {
    try {
      if (action.type === "set_didactics") {
        // Tempos exatos dos cortes salvos junto à didática (TikTok).
        const didactics = enrichDidacticsWithCuts(
          action.didactics as IhubDidactics, result.state.cues);
        saveStoredDidactics(prod.projectId, prod.assetId, didactics);
        updateProductionById(prod.id, { didactics });
      } else if (action.type === "complete_agent_request") {
        const pending = pendingAgentRequests(prod.projectId, prod.assetId);
        const target = action.id
          ? pending.filter(r => r.id === action.id) : pending;
        // Didática só fecha com set_didactics recebido (senão o pedido
        // continua pendente e o agente corrige sem perder o ponto).
        const blocked = target.filter(r => r.kind === "didactics"
          && !loadProductionById(prod.id)?.didactics
          && !loadStoredDidactics(prod.projectId!, prod.assetId!));
        if (blocked.length)
          errors.push("complete_agent_request: envie set_didactics antes de fechar o pedido de didática.");
        const completable = target.filter(r => !blocked.includes(r));
        if (!completable.length && action.id && !blocked.length)
          errors.push(`complete_agent_request: pedido "${String(action.id)}" não encontrado ou já concluído.`);
        completable.forEach(r => completeAgentRequests({ id: r.id }));
      } else if (action.type === "send_to_ihub") {
        const rawDidactics = (action.didactics as IhubDidactics | null)
          ?? loadProductionById(prod.id)?.didactics
          ?? loadStoredDidactics(prod.projectId, prod.assetId);
        const didactics = rawDidactics
          ? enrichDidacticsWithCuts(rawDidactics, result.state.cues) : null;
        if (didactics) saveStoredDidactics(prod.projectId, prod.assetId, didactics);
        const sendResult = await enqueueIhubSend(async () =>
          sendPackageToIhub(await buildPackage(prod), didactics,
            { projectId: prod.projectId, projectName: prod.projectName }));
        updateProductionById(prod.id, { ihub: sendResult });
        if (sendResult.status === "error") errors.push(sendResult.error ?? "Falha no envio ao iHub.");
        const tiktok = await afterIhubSend(sendResult,
          { projectId: prod.projectId, projectName: prod.projectName, assetId: prod.assetId },
          didactics);
        if (tiktok) updateProductionById(prod.id, { tiktok });
      } else if (action.type === "update_ihub_cues") {
        // Correção de draft existente com as cues já corrigidas aqui
        // (split_cue/set_translation das ops anteriores já aplicadas).
        const payload = buildCueUpdatePayload(result.state.cues, result.state.translations);
        if ("error" in payload) throw new Error(payload.error);
        const rawDidactics = (action.didactics as IhubDidactics | null)
          ?? loadProductionById(prod.id)?.didactics
          ?? loadStoredDidactics(prod.projectId, prod.assetId);
        const didactics = rawDidactics
          ? enrichDidacticsWithCuts(rawDidactics, result.state.cues) : null;
        if (didactics) saveStoredDidactics(prod.projectId, prod.assetId, didactics);
        const updateResult = await enqueueIhubSend(async () =>
          updateIhubCues(String(action.lessonId), payload.cues, didactics,
            { projectId: prod.projectId, projectName: prod.projectName }));
        updateProductionById(prod.id, { ihub: updateResult });
        if (updateResult.status === "error")
          errors.push(updateResult.error ?? "Falha ao corrigir as cues no iHub.");
      } else if (action.type === "export_package") {
        if (!action.path) errors.push("export_package em segundo plano exige path (sem diálogo).");
        else {
          const bytes = Array.from(new TextEncoder()
            .encode(JSON.stringify(await buildPackage(prod), null, 2)));
          await invoke("save_generated_json", { path: action.path, bytes });
        }
      }
      // Jobs avulsos fora da produção continuam na tela do editor
      // (documentado); aqui, aviso no estado para o agente não esperar.
      else if (["start_transcription", "start_alignment", "start_translation"].includes(String(action.type))) {
        errors.push(`${String(action.type)}: job avulso fora de produção roda no editor; na produção, use create_production.`);
      }
    } catch (e) { errors.push(String(e)); }
  }
  lastOpsErrors = errors;
  void emit("ai-edit:cues-applied", { projectId: prod.projectId, assetId: prod.assetId }).catch(() => undefined);
  // Nova reativo: tela aberta (projeto/editor) recarrega na hora, sem F5.
  emitAiActivity({ context: "cues", contextId: payload.contextId, phase: "applied",
    applied: result.applied, errors });
  // Tradução completa sem fechamento explícito também fecha o pedido.
  const freshTranslations = result.state.translations;
  const ready = pendingAgentRequests(prod.projectId, prod.assetId)
    .filter(r => r.kind === "translate" && r.cues.length > 0
      && r.cues.every(c => (freshTranslations.find(t => t.id === c.id)?.text ?? "").trim().length > 0));
  ready.forEach(r => completeAgentRequests({ id: r.id }));
  const current = loadProductionById(prod.id);
  if (current?.status === "waiting_agent")
    updateProductionById(prod.id, { cuesCount: result.state.cues.length,
      translationsCount: freshTranslations.length });
  if (current) await publishCuesState(current, true);
  scheduleEvaluate();
}

/** Op pause_production: pausa sem deletar, libera a fila (alternar). */
export function pauseActiveProduction(): boolean {
  if (!pauseProduction()) return false;
  scheduleEvaluate(); // próxima da fila começa
  return true;
}

/** Op resume_production: retoma pausada (alternando se houver ativa),
 *  pausada por conflito ou falha, sem clique. id/name opcionais. */
export function resumeProduction(idOrName?: string | null): boolean {
  const prod = loadProduction();
  if (prod?.status === "suspended" || idOrName) {
    if (!resumeParkedProduction(idOrName ?? null)) return false;
    scheduleEvaluate();
    return true;
  }
  if (!prod || prod.status === "completed") {
    if (!resumeParkedProduction(null)) return false;
    scheduleEvaluate();
    return true;
  }
  if (prod.status === "paused" || prod.status === "failed")
    updateProductionById(prod.id, { status: "running", error: null, message: "Retomando produção pelo modo IA…" });
  scheduleEvaluate();
  return true;
}
