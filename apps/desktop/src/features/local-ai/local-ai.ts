/**
 * IA local do Nova — fila de rascunhos ordenada pelo Jokeborg (Modo IA).
 *
 * Arquitetura (Juliano, 22/12/2026): no Modo IA, quem ordena a IA interna
 * é o Jokeborg. Ele enfileira tarefas (ops local_ai_task), a IA local
 * (Qwen3 4B via llama.cpp, 100% offline) rascunha, e o resultado é
 * publicado no estado (localAi.tasks) marcado "rascunho IA local" para o
 * Jokeborg revisar/aplicar. Nada é aplicado sozinho; roteiro continua
 * precisando da aprovação do Juliano antes de qualquer voz. Sem modelo
 * baixado/carregado, a tarefa falha com mensagem honesta e a produção
 * segue como hoje (Jokeborg direto).
 */
import { invoke } from "@tauri-apps/api/core";
import { publishTaskEvent } from "../tasks/TaskCenter";

export type LocalAiProgress = {
  phase: string;
  downloaded_bytes: number;
  total_bytes: number;
  message: string;
};

export type LocalAiStatus = {
  model_name: string;
  model_bytes: number;
  runtime_tag: string;
  runtime_installed: boolean;
  model_installed: boolean;
  model_on_disk_bytes: number;
  loaded: boolean;
  port: number | null;
  downloading: boolean;
  server_pid: number | null;
  memory_bytes: number | null;
  progress: LocalAiProgress;
};

export type LocalAiTaskKind = "translate_draft" | "moment_candidates" | "script_draft" | "free";
export type LocalAiTaskStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export type LocalAiCue = { id: string; startMs?: number; endMs?: number; text: string; translation?: string | null };

export type LocalAiTask = {
  id: string;
  kind: LocalAiTaskKind;
  status: LocalAiTaskStatus;
  projectId: string | null;
  instructions: string | null;
  cuesCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Resultado SEMPRE marcado como rascunho — Jokeborg revisa antes de aplicar. */
  result: unknown;
  error: string | null;
  /** Visibilidade (Juliano, 22/12): progresso ao vivo da tarefa. */
  progressDone: number;
  progressTotal: number;
  progressMessage: string | null;
};

type StoredTask = LocalAiTask & { cues?: LocalAiCue[]; text?: string | null };

const KEY = "nova-local-ai-tasks";
const ENABLED_KEY = "nova-local-ai-enabled";
const EVENT = "nova:local-ai-tasks";
const MAX_KEPT = 30;
// Blocos de 5: lote de 10 voltava vazio no teste real (22/12/2026).
const CUES_PER_BATCH = 5;

let counter = 0;
let running = false;

export function localAiEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== "off"; } catch { return true; }
}
export function setLocalAiEnabled(on: boolean) {
  try { localStorage.setItem(ENABLED_KEY, on ? "on" : "off"); } catch { /* ignore */ }
  emit();
}

function loadStored(): StoredTask[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) as StoredTask[] : [];
    // Tarefa "running" de uma sessão anterior morreu com o app: volta pra fila.
    return list.map(t => {
      const merged = { ...t,
        ...(t.status === "running" ? { status: "queued" as const, startedAt: null } : {}) };
      // Defaults pra tarefas salvas antes dos campos de progresso existirem.
      return { ...merged,
        progressDone: merged.progressDone ?? 0,
        progressTotal: merged.progressTotal ?? merged.cuesCount ?? 0,
        progressMessage: merged.progressMessage ?? null };
    });
  } catch { return []; }
}

function save(list: StoredTask[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_KEPT))); } catch { /* ignore */ }
  emit();
}

function emit() {
  try { window.dispatchEvent(new CustomEvent(EVENT)); } catch { /* ignore */ }
}

export function loadLocalAiTasks(): LocalAiTask[] {
  return loadStored().map(({ cues: _cues, text: _text, ...task }) => task);
}

export function subscribeLocalAiTasks(cb: (tasks: LocalAiTask[]) => void): () => void {
  const handler = () => cb(loadLocalAiTasks());
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

export async function fetchLocalAiStatus(): Promise<LocalAiStatus | null> {
  try { return await invoke<LocalAiStatus>("local_ai_status"); } catch { return null; }
}

/* ---------------- Prompts (rascunho; revisão é do Jokeborg) ---------------- */

const SYSTEM = [
  "Você é a IA local do Nova Generator, assistente de rascunho do Jokeborg.",
  "Responda SOMENTE com JSON válido, sem markdown, sem comentários.",
  "Português brasileiro falado, natural, nunca traduzido ao pé da letra.",
  "/no_think",
].join("\n");

export function buildPrompt(task: StoredTask, cues: LocalAiCue[]): { system: string; user: string } {
  const extra = task.instructions ? `\nInstruções do Jokeborg: ${task.instructions}` : "";
  switch (task.kind) {
    case "translate_draft":
      return { system: SYSTEM, user:
        `Traduza cada fala do inglês para pt-BR falado, mantendo o contexto da cena.${extra}\n` +
        `Responda {"translations":[{"id":"...","text":"..."}]} com TODOS os ids, na ordem.\n` +
        `Falas:\n${JSON.stringify(cues.map(c => ({ id: c.id, text: c.text })))}` };
    case "moment_candidates":
      return { system: SYSTEM, user:
        `Escolha as expressões em inglês mais úteis pra um aluno brasileiro aprender nesta cena ` +
        `(chunks naturais, phrasal verbs, expressões do dia a dia; evite nomes próprios).${extra}\n` +
        `Responda {"candidates":[{"expression":"...","cueId":"...","meaningPt":"...","why":"..."}]} com no máximo 12.\n` +
        `Falas:\n${JSON.stringify(cues.map(c => ({ id: c.id, text: c.text, translation: c.translation ?? null })))}` };
    case "script_draft":
      return { system: SYSTEM, user:
        `Escreva um RASCUNHO de roteiro de explicação narrada em pt-BR para as expressões abaixo: ` +
        `significado completo primeiro, depois como soa de verdade (connected speech, ligações de palavras), ` +
        `depois um exemplo novo em outro contexto. Frases completas, fluxo natural, tom de professor amigo.${extra}\n` +
        `Responda {"scripts":[{"expression":"...","script":"..."}]}.\n` +
        `Material:\n${task.text ?? JSON.stringify(cues)}` };
    default:
      return { system: SYSTEM, user: `${task.text ?? ""}${extra}\nResponda {"result":"..."}.` };
  }
}

/** Extrai o primeiro objeto JSON da resposta (modelo pequeno às vezes enrola). */
export function parseDraftJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { raw: text };
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return { raw: text }; }
}

function mergeBatchResults(kind: LocalAiTaskKind, batches: unknown[]): unknown {
  if (kind === "translate_draft") {
    const translations = batches.flatMap(b =>
      Array.isArray((b as { translations?: unknown[] })?.translations)
        ? (b as { translations: unknown[] }).translations : []);
    return { draft: true, source: "local-ai", translations };
  }
  if (kind === "moment_candidates") {
    const candidates = batches.flatMap(b =>
      Array.isArray((b as { candidates?: unknown[] })?.candidates)
        ? (b as { candidates: unknown[] }).candidates : []);
    return { draft: true, source: "local-ai", candidates };
  }
  return { draft: true, source: "local-ai", batches };
}

/* ---------------- Fila ---------------- */

export const LOCAL_AI_KIND_LABEL: Record<string, string> = {
  translate_draft: "Rascunho de tradução",
  moment_candidates: "Candidatos a moment",
  script_draft: "Rascunho de roteiro",
  free: "Tarefa livre",
};

/** Espelha a tarefa na Central de processamento (visível na tela dele). */
function publishToTaskCenter(task: StoredTask, type: "started" | "progress" | "completed" | "failed", message: string) {
  const total = task.progressTotal || task.cuesCount;
  const pct = type === "completed" ? 100
    : total > 0 ? Math.round((task.progressDone / total) * 100) : null;
  publishTaskEvent({
    type, id: task.id, kind: "local-ai",
    title: `IA local — ${LOCAL_AI_KIND_LABEL[task.kind] ?? task.kind}${task.projectId ? ` · projeto ${task.projectId.slice(0, 8)}` : ""}`,
    message, progress: pct, timestamp: Date.now(),
  });
}

export function enqueueLocalAiTask(input: {
  kind: LocalAiTaskKind;
  projectId?: string | null;
  instructions?: string | null;
  cues?: LocalAiCue[];
  text?: string | null;
}): LocalAiTask {
  const task: StoredTask = {
    id: `local-ai-${Date.now()}-${++counter}`,
    kind: input.kind,
    status: "queued",
    projectId: input.projectId ?? null,
    instructions: input.instructions ?? null,
    cuesCount: input.cues?.length ?? 0,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    result: null,
    error: null,
    progressDone: 0,
    progressTotal: input.cues?.length ?? 0,
    progressMessage: "na fila",
    cues: input.cues,
    text: input.text ?? null,
  };
  save([...loadStored(), task]);
  void runQueue();
  const { cues: _c, text: _t, ...publicTask } = task;
  return publicTask;
}

export function cancelLocalAiTask(id: string): boolean {
  const list = loadStored();
  const task = list.find(t => t.id === id);
  if (!task || (task.status !== "queued" && task.status !== "running")) return false;
  // Rodando: marca cancelada; o runner descarta o resultado ao voltar.
  task.status = "cancelled";
  task.finishedAt = new Date().toISOString();
  save(list);
  return true;
}

function updateTask(id: string, patch: Partial<StoredTask>) {
  const list = loadStored();
  const task = list.find(t => t.id === id);
  if (!task) return;
  Object.assign(task, patch);
  save(list);
}

async function chatBatch(task: StoredTask, batch: LocalAiCue[]): Promise<unknown> {
  const { system, user } = buildPrompt(task, batch);
  const response = await invoke<{ text: string }>("local_ai_chat", {
    request: { system, user, max_tokens: 1536, temperature: 0.3 },
  });
  return parseDraftJson(response.text);
}

function batchItems(kind: LocalAiTaskKind, result: unknown): unknown[] {
  const key = kind === "translate_draft" ? "translations" : "candidates";
  const items = (result as Record<string, unknown>)?.[key];
  return Array.isArray(items) ? items : [];
}

/**
 * Um bloco de até 5 cues. Se voltar vazio/incompleto (lote de 10 voltava
 * vazio no teste de 22/12), tenta de novo cue a cue antes de desistir.
 */
async function runBatch(task: StoredTask, batch: LocalAiCue[]): Promise<unknown> {
  const first = await chatBatch(task, batch);
  if (task.kind !== "translate_draft" && task.kind !== "moment_candidates") return first;
  const items = batchItems(task.kind, first);
  const covered = task.kind === "translate_draft"
    ? new Set(items.map(i => String((i as { id?: unknown })?.id ?? "")))
    : null;
  const missing = covered ? batch.filter(c => !covered.has(c.id)) : (items.length ? [] : batch);
  if (!missing.length) return first;
  const key = task.kind === "translate_draft" ? "translations" : "candidates";
  const extra: unknown[] = [];
  for (const cue of missing) {
    const retry = await chatBatch(task, [cue]);
    extra.push(...batchItems(task.kind, retry));
  }
  return { [key]: [...items, ...extra] };
}

async function runTask(task: StoredTask): Promise<void> {
  const status = await fetchLocalAiStatus();
  if (!status?.model_installed || !status.runtime_installed)
    throw new Error("IA local não baixada — baixe o modelo (~2,5 GB) na tela ou via op local_ai_download com confirmDownload:true. Fallback: Jokeborg direto.");
  if (!status.loaded) {
    updateTask(task.id, { progressMessage: "carregando o modelo…" });
    publishToTaskCenter({ ...task, progressMessage: "carregando o modelo…" }, "progress", "Carregando o modelo Qwen3 4B…");
    await invoke("local_ai_load");
  }

  const cues = task.cues ?? [];
  const batches: LocalAiCue[][] = [];
  if (task.kind === "translate_draft" || task.kind === "moment_candidates") {
    for (let i = 0; i < cues.length; i += CUES_PER_BATCH)
      batches.push(cues.slice(i, i + CUES_PER_BATCH));
    if (!batches.length) batches.push([]);
  } else {
    batches.push(cues);
  }

  const results: unknown[] = [];
  let done = 0;
  for (const batch of batches) {
    const current = loadStored().find(t => t.id === task.id);
    if (current?.status === "cancelled") return;
    const total = cues.length;
    const message = total > 0
      ? `rascunhando cues ${done + 1}–${Math.min(done + batch.length, total)} de ${total}…`
      : "rascunhando…";
    updateTask(task.id, { progressDone: done, progressTotal: total, progressMessage: message });
    publishToTaskCenter({ ...task, progressDone: done, progressTotal: total }, "progress", message);
    results.push(await runBatch(task, batch));
    done += batch.length;
    // Resultado parcial visível já, sem esperar a tarefa inteira.
    updateTask(task.id, {
      progressDone: done,
      progressMessage: total > 0 ? `${done}/${total} cues rascunhadas` : "rascunho pronto",
      result: mergeBatchResults(task.kind, results),
    });
    publishToTaskCenter({ ...task, progressDone: done, progressTotal: total }, "progress",
      total > 0 ? `${done}/${total} cues rascunhadas` : "rascunho pronto");
  }
  const current = loadStored().find(t => t.id === task.id);
  if (current?.status === "cancelled") return;
  const result = mergeBatchResults(task.kind, results);
  const empty = (task.kind === "translate_draft" || task.kind === "moment_candidates")
    && batchItems(task.kind, result).length === 0;
  if (empty) throw new Error("IA local respondeu vazio mesmo em blocos de 5 e cue a cue — rascunho descartado, Jokeborg faz direto.");
  updateTask(task.id, {
    status: "done",
    finishedAt: new Date().toISOString(),
    progressDone: cues.length,
    progressMessage: "pronto pra revisão do Jokeborg",
    result,
    error: null,
  });
  publishToTaskCenter({ ...task, progressDone: cues.length, progressTotal: cues.length },
    "completed", "Rascunho pronto pra revisão do Jokeborg (nada aplicado sozinho).");
}

/** Runner sequencial da fila (um rascunho por vez; CPU não aguenta dois). */
export async function runQueue(): Promise<void> {
  if (running || !localAiEnabled()) return;
  running = true;
  try {
    for (;;) {
      const next = loadStored().find(t => t.status === "queued");
      if (!next) break;
      updateTask(next.id, { status: "running", startedAt: new Date().toISOString(), progressMessage: "começando…" });
      publishToTaskCenter(next, "started",
        `${LOCAL_AI_KIND_LABEL[next.kind] ?? next.kind}${next.cuesCount ? ` · ${next.cuesCount} cues` : ""} — IA local rascunhando, Jokeborg revisa depois.`);
      try {
        await runTask(next);
      } catch (e) {
        const current = loadStored().find(t => t.id === next.id);
        if (current?.status !== "cancelled") {
          updateTask(next.id, { status: "failed", finishedAt: new Date().toISOString(), error: String(e), progressMessage: "falhou" });
          publishToTaskCenter(next, "failed", `Falhou: ${String(e)}`);
        }
      }
    }
  } finally {
    running = false;
  }
}
