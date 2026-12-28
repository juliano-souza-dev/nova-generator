import { findSecretField, validateDidactics, type IhubDidactics, type IhubSendState } from "../ihub/didactics";
import type { TiktokProjectState } from "./tiktok-project";

/**
 * Produção ponta a ponta pelo modo IA (Mídia e legendas), QUIETA em
 * segundo plano (Juliano, 21/12/2026: "sem abrir telas"): link + recorte →
 * projeto → download → recorte → transcrição → alinhamento → divisão por
 * falante → tradução → didática → envio ao iHub. Divisão/tradução/didática
 * são pedidos ao agente Jokeborg (status "waiting_agent" até as ops de
 * resposta chegarem); speaker/shadowing continuam manuais.
 * Quem executa é o serviço de fundo (background-production.ts), montado no
 * App sem navegar/trocar de tela/roubar foco — progresso só pelo estado
 * publicado (ai-edit-state.json) e pelo indicador discreto do TaskCenter.
 * O estado vive em localStorage (sobrevive a fechar/reabrir o app) e
 * produções novas entram numa fila quando já há uma ativa.
 */
export type ProductionStep =
  | "transcribe" | "align" | "divide" | "translate" | "didactics" | "export" | "send_ihub";
/** Etapas editoriais respondidas pelo agente via agentRequest + ops. */
export const AGENT_STEPS: ProductionStep[] = ["divide", "translate", "didactics"];
export const isAgentStep = (step: ProductionStep) => AGENT_STEPS.includes(step);
export type ProductionStage =
  | "inspect" | "create_project" | "download" | "trim"
  | ProductionStep | "done" | "failed";
export type AiProduction = {
  id: string;
  url: string;
  name: string | null;
  projectId: string | null;
  projectName: string | null;
  assetId: string | null;
  assetName: string | null;
  startMs: number;
  endMs: number | null;
  quality: number;
  language: string | null;
  steps: ProductionStep[];
  exportPath: string | null;
  /** Didática editorial da etapa send_ihub (sem segredo; validada na op). */
  didactics: IhubDidactics | null;
  /** Resultado do envio ao iHub (draft/duplicata/erro; nunca token). */
  ihub: IhubSendState | null;
  /** Projeto TikTok dos moments, criado após o envio ao iHub. */
  tiktok?: TiktokProjectState | null;
  stage: ProductionStage;
  /** waiting_agent: etapa editorial esperando o agente (sem erro).
   *  paused: conflito com tela aberta pelo Juliano (editor do mesmo
   *  projeto) — retoma sozinho quando o conflito some, sem tomar a tela. */
  status: "running" | "waiting_agent" | "paused" | "suspended" | "completed" | "failed" | "cancelled";
  /** suspended: pausada pelo Juliano para alternar de projeto (23/12/2026).
   *  Estado inteiro preservado, fila liberada; suspendedFrom guarda o
   *  status a restaurar ao retomar (waiting_agent mantém o pedido). */
  suspendedFrom?: "running" | "waiting_agent" | "paused" | null;
  /** Pedido ao agente pendente, quando waiting_agent. */
  agentRequestId: string | null;
  percent: number | null;
  message: string;
  error: string | null;
  artifacts: { kind: string; path?: string; id?: string; name?: string }[];
  cuesCount: number | null;
  translationsCount: number | null;
  startedAt: string;
  updatedAt: string;
};

const KEY = "nova-ai-production";
const LIST_KEY = "nova-ai-productions";
const EVENT = "nova:ai-production";
/** Multitarefas (Juliano, 27/12/2026): até 5 criações produzindo ao
 *  mesmo tempo em segundo plano; só uma é visualizada por vez. Fila
 *  serial só para o pesado (exportação/transcrição/word-by-word, no
 *  scheduler de tarefas); o restante roda em paralelo. */
export const MAX_ACTIVE_PRODUCTIONS = 5;
const normalize = (parsed: AiProduction): AiProduction => ({ ...parsed,
  agentRequestId: parsed.agentRequestId ?? null, didactics: parsed.didactics ?? null,
  ihub: parsed.ihub ?? null, tiktok: parsed.tiktok ?? null });
export function loadProductions(): AiProduction[] {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    if (raw) { const l = JSON.parse(raw); if (Array.isArray(l)) return l.map(normalize); }
    const legacy = localStorage.getItem(KEY);
    return legacy ? [normalize(JSON.parse(legacy))] : [];
  } catch { return []; }
}
export function saveProductions(list: AiProduction[]): AiProduction[] {
  // Mantém ativas/pausadas + terminais recentes (histórico curto).
  const keep = [...list.filter(x => !["completed","failed","cancelled"].includes(x.status)),
    ...list.filter(x => ["completed","failed","cancelled"].includes(x.status)).slice(-5)];
  try { localStorage.setItem(LIST_KEY, JSON.stringify(keep)); } catch { /* memória */ }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(EVENT, { detail: loadProductionFrom(keep) }));
  return keep;
}
const loadProductionFrom = (list: AiProduction[]) =>
  list.find(x => x.status === "running" || x.status === "waiting_agent" || x.status === "paused")
  ?? list.find(x => x.status === "suspended") ?? list[list.length - 1] ?? null;
export const activeProductions = (list = loadProductions()) =>
  list.filter(x => x.status === "running" || x.status === "waiting_agent" || x.status === "paused");
export const loadProductionById = (id: string) => loadProductions().find(x => x.id === id) ?? null;
export const loadProductionForProject = (projectId: string) =>
  loadProductions().find(x => x.projectId === projectId) ?? null;
/** Compat: produção "principal" (primeira ativa) p/ telas de uma só. */
export function loadProduction(): AiProduction | null { return loadProductionFrom(loadProductions()); }
export function saveProduction(p: AiProduction | null): AiProduction | null {
  if (!p) { saveProductions([]); return null; }
  const list = loadProductions(); const i = list.findIndex(x => x.id === p.id);
  if (i >= 0) list[i] = p; else list.push(p);
  saveProductions(list); return p;
}
export function updateProductionById(id: string, patch: Partial<AiProduction>): AiProduction | null {
  const current = loadProductionById(id); if (!current) return null;
  if (current.status === "cancelled" && patch.status !== "cancelled") return current;
  if (current.status === "suspended" && patch.status !== "suspended" && patch.status !== "cancelled")
    return current;
  return saveProduction({ ...current, ...patch, updatedAt: new Date().toISOString() });
}
export function updateProduction(patch: Partial<AiProduction>): AiProduction | null {
  const current = loadProduction(); if (!current) return null;
  return updateProductionById(current.id, patch);
}
export function subscribeProduction(fn: (p: AiProduction | null) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AiProduction | null>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
export function subscribeProductions(fn: (l: AiProduction[]) => void): () => void {
  const handler = () => fn(loadProductions());
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** "90", 90, "1:30", "01:02:03.5" → ms. null se inválido. */
export function parseTimeMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0)
    return Math.round(value * 1000);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(parseFloat(text) * 1000);
  const parts = text.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  let seconds = 0;
  for (const part of parts) {
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    seconds = seconds * 60 + parseFloat(part);
  }
  return Math.round(seconds * 1000);
}

export const PRODUCTION_STEPS: ProductionStep[] =
  ["transcribe", "align", "divide", "translate", "didactics", "export", "send_ihub"];
/** Fluxo padrão sem interface (sem steps explícitos, ou atalho "lesson"):
 *  até a lição rascunho no iHub, sem export/diálogo. */
export const DEFAULT_PRODUCTION_STEPS: ProductionStep[] =
  ["transcribe", "align", "divide", "translate", "didactics", "send_ihub"];

/** Valida/normaliza os campos de uma op de produção. Erro = string. */
export function parseProductionFields(op: Record<string, unknown>):
  | { url: string; name: string | null; startMs: number; endMs: number | null;
      quality: number; language: string | null; steps: ProductionStep[]; exportPath: string | null;
      didactics: IhubDidactics | null }
  | { error: string } {
  // Segredo não entra por op, em nenhum nível (token do iHub é UI-only).
  const secret = findSecretField(op);
  if (secret)
    return { error: `campo secreto "${secret}" não entra pelo modo IA — o token do iHub fica só nas Configurações.` };
  const url = typeof op.url === "string" ? op.url.trim() : "";
  if (!url) return { error: "url do vídeo é obrigatória." };
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { error: `url inválida: "${url}".` }; }
  if (!["http:", "https:"].includes(parsed.protocol))
    return { error: "url precisa ser http(s) (link do YouTube etc.)." };
  const startMs = op.startMs !== undefined && typeof op.startMs === "number"
    ? Math.round(op.startMs) : parseTimeMs(op.start) ?? 0;
  if (startMs < 0) return { error: "início do recorte inválido." };
  let endMs: number | null = null;
  if (op.endMs !== undefined && typeof op.endMs === "number") endMs = Math.round(op.endMs);
  else if (op.end !== undefined) {
    endMs = parseTimeMs(op.end);
    if (endMs === null) return { error: "fim do recorte inválido (use segundos ou \"mm:ss\")." };
  }
  if (endMs !== null && endMs - startMs < 300)
    return { error: "recorte precisa ter pelo menos 0,3s (end depois do start)." };
  // Sem steps explícitos: fluxo completo sem interface até o iHub.
  // Com steps explícitos: respeita exatamente o pedido (clássica não envia
  // se send_ihub não estiver na lista). Atalho "lesson"/"full"/"completo"/
  // "aula" na lista = fluxo completo.
  let steps: ProductionStep[] = [...DEFAULT_PRODUCTION_STEPS];
  if (op.steps !== undefined) {
    if (!Array.isArray(op.steps)) return { error: "steps precisa ser uma lista." };
    const aliases: Record<string, ProductionStep> = {
      transcribe: "transcribe", transcription: "transcribe", transcrever: "transcribe",
      align: "align", alignment: "align", alinhar: "align",
      divide: "divide", divide_speakers: "divide", dividir: "divide", split: "divide",
      translate: "translate", translation: "translate", traduzir: "translate",
      didactics: "didactics", didatica: "didactics", "didática": "didactics",
      export: "export", export_package: "export", exportar: "export",
      send_ihub: "send_ihub", send_to_ihub: "send_ihub", ihub: "send_ihub",
      enviar_ihub: "send_ihub",
    };
    steps = [];
    for (const raw of op.steps) {
      const key = typeof raw === "string" ? raw.toLowerCase() : "";
      if (["lesson", "full", "completo", "aula"].includes(key)) {
        steps.push(...DEFAULT_PRODUCTION_STEPS);
        continue;
      }
      const step = aliases[key];
      if (!step) return { error: `step desconhecido: "${String(raw)}" (transcribe|align|divide|translate|didactics|export|send_ihub|lesson).` };
      if (!steps.includes(step)) steps.push(step);
    }
    // ordem canônica do pipeline, independente da ordem pedida
    steps = PRODUCTION_STEPS.filter(s => steps.includes(s));
  }
  // Melhor resolução sempre (Juliano, 21/12/2026: o vídeo também vira
  // mídia TikTok): sem quality = 0 = melhor disponível na fonte.
  // quality explícito (altura máxima 144–2160, ou "best") é respeitado.
  let quality = 0;
  if (op.quality !== undefined && op.quality !== null) {
    if (typeof op.quality === "string"
      && ["best", "melhor", "max", "máxima", "maxima"].includes(op.quality.trim().toLowerCase())) {
      quality = 0;
    } else if (typeof op.quality === "number" && Number.isFinite(op.quality)) {
      quality = Math.round(op.quality);
      if (quality !== 0 && (quality < 144 || quality > 2160))
        return { error: "quality precisa ser 0/\"best\" (melhor resolução) ou altura máxima entre 144 e 2160." };
    } else {
      return { error: "quality precisa ser número (altura máxima) ou \"best\" (melhor resolução)." };
    }
  }
  let didactics: IhubDidactics | null = null;
  if (op.didactics !== undefined && op.didactics !== null) {
    const validated = validateDidactics(op.didactics);
    if ("error" in validated) return { error: validated.error };
    didactics = validated.didactics;
    // Didática pronta na op: não precisa pedir de novo na etapa didactics.
    steps = steps.filter(s => s !== "didactics");
    // Didática só faz sentido enviando: implica a etapa send_ihub.
    if (!steps.includes("send_ihub"))
      steps = PRODUCTION_STEPS.filter(s => s === "send_ihub" || steps.includes(s));
  }
  return {
    url,
    name: typeof op.name === "string" && op.name.trim() ? op.name.trim().slice(0, 80) : null,
    startMs, endMs, quality,
    language: typeof op.language === "string" && op.language.trim() ? op.language.trim() : null,
    steps,
    exportPath: typeof op.exportPath === "string" && op.exportPath.trim() ? op.exportPath.trim() : null,
    didactics,
  };
}

export type ProductionFields = Exclude<ReturnType<typeof parseProductionFields>, { error: string }>;

export function newProduction(fields: ProductionFields): AiProduction {
  const f = fields;
  const now = new Date().toISOString();
  return {
    id: `prod-${Date.now()}`, url: f.url, name: f.name,
    projectId: null, projectName: null, assetId: null, assetName: null,
    startMs: f.startMs, endMs: f.endMs, quality: f.quality, language: f.language,
    steps: f.steps, exportPath: f.exportPath,
    didactics: f.didactics ?? null,
    ihub: f.steps.includes("send_ihub")
      ? { status: "idle", lessonId: null, adminUrl: null, title: null,
          message: null, error: null, didactics: null, updatedAt: null }
      : null,
    stage: "inspect", status: "running", agentRequestId: null, percent: null,
    message: "Consultando o vídeo…", error: null, artifacts: [],
    cuesCount: null, translationsCount: null, startedAt: now, updatedAt: now,
  };
}

/** Patch ao entrar na espera pelo agente numa etapa editorial (sem erro). */
export function productionWaitingAgentPatch(
  stage: ProductionStep, agentRequestId: string, cuesCount: number, translationsCount: number,
  message: string,
): Partial<AiProduction> {
  return {
    stage, status: "waiting_agent", agentRequestId,
    percent: null, error: null, cuesCount, translationsCount, message,
  };
}

/** O que falta depois de uma etapa: os steps pedidos depois dela. */
export function productionStepsAfter(
  step: ProductionStep, prod: Pick<AiProduction, "steps">,
): ProductionStep[] {
  const at = prod.steps.indexOf(step);
  return at < 0 ? [] : prod.steps.slice(at + 1);
}

/* ---------------- Fila de produções (segundo plano) ----------------
 * Uma produção ativa por vez; create_production com outra ativa entra na
 * fila (persistida) e começa sozinha quando a atual termina/falha — sem
 * abrir tela nenhuma. A fila guarda os campos já validados da op. */
export type QueuedProduction = {
  id: string;
  fields: ProductionFields;
  /** Projeto destino quando a op veio do contexto media (import_from_url). */
  projectId: string | null;
  projectName: string | null;
  queuedAt: string;
};
const QUEUE_KEY = "nova-ai-production-queue";
const QUEUE_EVENT = "nova:ai-production-queue";

export function loadProductionQueue(): QueuedProduction[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed as QueuedProduction[] : [];
  } catch { return []; }
}
export function saveProductionQueue(queue: QueuedProduction[]): QueuedProduction[] {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch { /* segue em memória */ }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(QUEUE_EVENT, { detail: queue }));
  return queue;
}
export function subscribeProductionQueue(fn: (q: QueuedProduction[]) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<QueuedProduction[]>).detail);
  window.addEventListener(QUEUE_EVENT, handler);
  return () => window.removeEventListener(QUEUE_EVENT, handler);
}
export function enqueueProduction(
  fields: QueuedProduction["fields"], projectId: string | null, projectName: string | null,
): QueuedProduction {
  const item: QueuedProduction = {
    id: `prod-queue-${Date.now()}`, fields, projectId, projectName,
    queuedAt: new Date().toISOString(),
  };
  saveProductionQueue([...loadProductionQueue(), item]);
  return item;
}
export function dequeueProduction(): QueuedProduction | null {
  const [first, ...rest] = loadProductionQueue();
  if (!first) return null;
  saveProductionQueue(rest);
  return first;
}
/** Produção ativa = rodando, esperando agente ou pausada por conflito. */
export const isProductionActive = (p: AiProduction | null) =>
  !!p && (p.status === "running" || p.status === "waiting_agent" || p.status === "paused");

/* ---------------- Pausar / alternar produções ----------------
 * Juliano, 23/12/2026: "não devo ser obrigado a me manter em um projeto.
 * O que não posso é trabalhar simultaneamente em vários, mas não há
 * problema algum em alternar entre eles." Pausar preserva o estado
 * inteiro (etapa, cues, pedido ao agente) e LIBERA a fila: a próxima
 * produção começa. Retomar uma pausada com outra ativa alterna — a
 * ativa é pausada e guardada, nunca duas rodando ao mesmo tempo. */
const PARKED_KEY = "nova-ai-production-parked";
const PARKED_EVENT = "nova:ai-production-parked";

export function loadParkedProductions(): AiProduction[] {
  try {
    const raw = localStorage.getItem(PARKED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed as AiProduction[] : [];
  } catch { return []; }
}
export function saveParkedProductions(list: AiProduction[]): AiProduction[] {
  try { localStorage.setItem(PARKED_KEY, JSON.stringify(list)); } catch { /* segue em memória */ }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(PARKED_EVENT, { detail: list }));
  return list;
}
export function subscribeParkedProductions(fn: (l: AiProduction[]) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AiProduction[]>).detail);
  window.addEventListener(PARKED_EVENT, handler);
  return () => window.removeEventListener(PARKED_EVENT, handler);
}
/** Guarda uma produção pausada fora do slot ativo (sem duplicar id). */
export function parkProduction(prod: AiProduction): AiProduction[] {
  const rest = loadParkedProductions().filter(p => p.id !== prod.id);
  return saveParkedProductions([...rest, prod]);
}
const suspendedCopy = (prod: AiProduction): AiProduction => ({
  ...prod, status: "suspended",
  suspendedFrom: prod.status === "suspended" ? (prod.suspendedFrom ?? null)
    : (prod.status as "running" | "waiting_agent" | "paused"),
  percent: null, error: null,
  message: "Produção pausada por você — estado preservado, fila liberada. Retome quando quiser.",
  updatedAt: new Date().toISOString(),
});
/** Pausa a produção ativa sem deletar nada; libera a fila. */
export function pauseProduction(id?: string): AiProduction | null {
  const current = id ? loadProductionById(id) : loadProduction();
  if (!current || !isProductionActive(current)) return null;
  return saveProduction(suspendedCopy(current));
}
const restoredCopy = (prod: AiProduction): AiProduction => ({
  ...prod,
  status: prod.suspendedFrom ?? (prod.agentRequestId ? "waiting_agent" : "running"),
  suspendedFrom: null, error: null,
  message: "Produção retomada — continuando de onde parou.",
  updatedAt: new Date().toISOString(),
});
/** Retoma produção pausada (slot ou guardada, por id/nome ou a mais
 *  recente). Com outra ativa, alterna: a ativa é pausada e guardada. */
export function resumeParkedProduction(idOrName?: string | null): AiProduction | null {
  const current = loadProduction();
  const wanted = (p: AiProduction) => !idOrName || p.id === idOrName
    || (p.projectName ?? p.name ?? "").toLowerCase() === idOrName.toLowerCase();
  if (current?.status === "suspended" && wanted(current))
    return saveProduction(restoredCopy(current));
  const parked = loadParkedProductions();
  const target = [...parked].reverse().find(wanted);
  if (!target) return null;
  saveParkedProductions(parked.filter(p => p.id !== target.id));
  // Multitarefas: com vaga (<5 ativas) retoma sem pausar ninguém;
  // lotado, alterna pausando a principal (comportamento anterior).
  if (current && isProductionActive(current)
    && activeProductions().length >= MAX_ACTIVE_PRODUCTIONS)
    parkProduction(suspendedCopy(current));
  return saveProduction(restoredCopy(target));
}
/** Encerra uma produção guardada/pausada sem tocar na ativa. */
export function cancelParkedProduction(id: string): boolean {
  const parked = loadParkedProductions();
  if (!parked.some(p => p.id === id)) return false;
  saveParkedProductions(parked.filter(p => p.id !== id));
  return true;
}

/** Encerra a produção ativa (Juliano, 23/12/2026: não havia como encerrar).
 *  Estado terminal: não bloqueia atualização nem fila; passos em voo não
 *  ressuscitam (guarda em updateProduction). clearQueue também esvazia a
 *  fila — usado ao encerrar para instalar atualização. */
export function cancelProduction(clearQueue = false, id?: string): AiProduction | null {
  const current = id ? loadProductionById(id) : loadProduction();
  if (clearQueue) { saveProductionQueue([]);
    for (const p of activeProductions()) saveProduction({ ...p, status: "cancelled",
      agentRequestId: null, percent: null, message: "Produção encerrada por você.",
      updatedAt: new Date().toISOString() }); }
  if (!current || (!isProductionActive(current) && current.status !== "suspended")) return current;
  return saveProduction({ ...current, status: "cancelled", agentRequestId: null,
    percent: null, error: null, message: "Produção encerrada por você.",
    updatedAt: new Date().toISOString() });
}
