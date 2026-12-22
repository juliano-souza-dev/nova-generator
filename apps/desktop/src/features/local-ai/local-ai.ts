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
};

type StoredTask = LocalAiTask & { cues?: LocalAiCue[]; text?: string | null };

const KEY = "nova-local-ai-tasks";
const ENABLED_KEY = "nova-local-ai-enabled";
const EVENT = "nova:local-ai-tasks";
const MAX_KEPT = 30;
const CUES_PER_BATCH = 20;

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
    return list.map(t => t.status === "running" ? { ...t, status: "queued" as const, startedAt: null } : t);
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

async function runTask(task: StoredTask): Promise<void> {
  const status = await fetchLocalAiStatus();
  if (!status?.model_installed || !status.runtime_installed)
    throw new Error("IA local não baixada — baixe o modelo (~2,5 GB) na tela ou via op local_ai_download com confirmDownload:true. Fallback: Jokeborg direto.");
  if (!status.loaded)
    await invoke("local_ai_load");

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
  for (const batch of batches) {
    const current = loadStored().find(t => t.id === task.id);
    if (current?.status === "cancelled") return;
    const { system, user } = buildPrompt(task, batch);
    const response = await invoke<{ text: string }>("local_ai_chat", {
      request: { system, user, max_tokens: 2048, temperature: 0.3 },
    });
    results.push(parseDraftJson(response.text));
  }
  const current = loadStored().find(t => t.id === task.id);
  if (current?.status === "cancelled") return;
  updateTask(task.id, {
    status: "done",
    finishedAt: new Date().toISOString(),
    result: mergeBatchResults(task.kind, results),
    error: null,
  });
}

/** Runner sequencial da fila (um rascunho por vez; CPU não aguenta dois). */
export async function runQueue(): Promise<void> {
  if (running || !localAiEnabled()) return;
  running = true;
  try {
    for (;;) {
      const next = loadStored().find(t => t.status === "queued");
      if (!next) break;
      updateTask(next.id, { status: "running", startedAt: new Date().toISOString() });
      try {
        await runTask(next);
      } catch (e) {
        const current = loadStored().find(t => t.id === next.id);
        if (current?.status !== "cancelled")
          updateTask(next.id, { status: "failed", finishedAt: new Date().toISOString(), error: String(e) });
      }
    }
  } finally {
    running = false;
  }
}
