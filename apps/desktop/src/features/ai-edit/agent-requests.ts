/**
 * Pedidos ao agente (Jokeborg) no modo IA — etapas editoriais sem interface.
 *
 * Tradução, divisão por falante e didática NÃO são feitas por provedor
 * externo nem na interface: quando o pipeline de produção (ou um job/botão)
 * chega numa dessas etapas, o app cria um AgentRequest pendente com as cues
 * completas, publica no ai-edit-state.json (agentRequests), pausa em
 * waiting_agent e espera. O agente responde no contexto "cues":
 *  - kind "divide": ops split_cue (quantas precisar, pode ser nenhuma) e
 *    fecha com complete_agent_request;
 *  - kind "translate": ops set_translation por cue; sem fechamento
 *    explícito, o app detecta sozinho (todas as cues traduzidas ⇒ completed);
 *  - kind "didactics": op set_didactics com o payload completo e fecha com
 *    complete_agent_request.
 * Ao fechar, o fluxo (produção/job) retoma sozinho da próxima etapa.
 * Speaker/shadowing NÃO entram aqui: continuam manuais do Juliano.
 *
 * Persistido em localStorage: sobrevive à troca de tela (editor → biblioteca
 * → projetos) e ao fechar/reabrir o app/editor (retomada do mesmo ponto).
 */
export type AgentRequestKind = "divide" | "translate" | "didactics";
export type AgentRequestCue = { id: string; startMs: number; endMs: number; text: string;
  /** Tradução atual da cue (pedido de didática: cues já divididas/traduzidas). */
  translation?: string | null };
export type AgentRequestSource = "production" | "job" | "manual";
export type AgentRequest = {
  id: string;
  kind: AgentRequestKind;
  context: "cues";
  projectId: string;
  assetId: string;
  cues: AgentRequestCue[];
  targetLanguage: "pt-BR";
  status: "pending" | "completed";
  createdAt: string;
  /** Quem pediu (produção/job/botão) — só para o app retomar o fluxo certo. */
  source: AgentRequestSource;
  /** Produção dona do pedido, quando source === "production". */
  productionId: string | null;
  completedAt: string | null;
};

export const WAITING_AGENT_MESSAGES: Record<AgentRequestKind, string> = {
  divide: "Aguardando a IA (Jokeborg) dividir por falante…",
  translate: "Aguardando a IA (Jokeborg) traduzir…",
  didactics: "Aguardando a IA (Jokeborg) montar a didática…",
};
export const WAITING_AGENT_MESSAGE = WAITING_AGENT_MESSAGES.translate;
export const waitingAgentMessage = (kind: AgentRequestKind | null | undefined) =>
  WAITING_AGENT_MESSAGES[kind ?? "translate"] ?? WAITING_AGENT_MESSAGE;

const KEY = "nova-ai-agent-requests";
const EVENT = "nova:ai-agent-requests";
const MAX_KEPT = 20;

let counter = 0;

export function createAgentRequest(input: {
  kind: AgentRequestKind;
  projectId: string;
  assetId: string;
  cues: AgentRequestCue[];
  source: AgentRequestSource;
  productionId?: string | null;
}): AgentRequest {
  return {
    id: `agent-req-${Date.now()}-${++counter}`,
    kind: input.kind,
    context: "cues",
    projectId: input.projectId,
    assetId: input.assetId,
    cues: input.cues.map(c => ({ id: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text,
      ...(c.translation !== undefined ? { translation: c.translation } : {}) })),
    targetLanguage: "pt-BR",
    status: "pending",
    createdAt: new Date().toISOString(),
    source: input.source,
    productionId: input.productionId ?? null,
    completedAt: null,
  };
}

export function createTranslateRequest(input: {
  projectId: string;
  assetId: string;
  cues: AgentRequestCue[];
  source: AgentRequestSource;
  productionId?: string | null;
}): AgentRequest {
  return createAgentRequest({ ...input, kind: "translate" });
}

const sameCues = (a: AgentRequestCue[], b: AgentRequestCue[]) =>
  a.length === b.length && a.every((c, i) => c.id === b[i].id && c.text === b[i].text
    && c.startMs === b[i].startMs && c.endMs === b[i].endMs
    && (c.translation ?? null) === (b[i].translation ?? null));

/**
 * Insere o pedido na lista. Se já há um pendente para o mesmo projeto+mídia
 * com as MESMAS cues, devolve o existente (o agente já está trabalhando nele;
 * não duplicar nem apagar traduções parciais). Se as cues mudaram (ex.:
 * retranscrição), o pendente velho é substituído pelo novo.
 * Função pura — quem persiste é saveAgentRequests/upsertAgentRequest.
 */
export function mergeAgentRequest(list: AgentRequest[], request: AgentRequest):
  { list: AgentRequest[]; request: AgentRequest; reused: boolean } {
  const existing = list.find(r => r.status === "pending" && r.kind === request.kind
    && r.projectId === request.projectId && r.assetId === request.assetId);
  if (existing && sameCues(existing.cues, request.cues))
    return { list, request: existing, reused: true };
  const rest = list.filter(r => r !== existing);
  return { list: [...rest, request].slice(-MAX_KEPT), request, reused: false };
}

/** Marca completed (por id, ou todos os pendentes do projeto+mídia). Pura. */
export function completeInList(list: AgentRequest[], match: { id?: string | null; projectId?: string; assetId?: string; kind?: AgentRequestKind }):
  { list: AgentRequest[]; completed: AgentRequest[] } {
  const now = new Date().toISOString();
  const completed: AgentRequest[] = [];
  const next = list.map(r => {
    if (r.status !== "pending") return r;
    if (match.id && r.id !== match.id) return r;
    if (!match.id && match.projectId && r.projectId !== match.projectId) return r;
    if (!match.id && match.assetId && r.assetId !== match.assetId) return r;
    if (match.kind && r.kind !== match.kind) return r;
    const done = { ...r, status: "completed" as const, completedAt: now };
    completed.push(done);
    return done;
  });
  return { list: next, completed };
}

export function pendingFromList(list: AgentRequest[], projectId?: string, assetId?: string): AgentRequest[] {
  return list.filter(r => r.status === "pending"
    && (!projectId || r.projectId === projectId)
    && (!assetId || r.assetId === assetId));
}

/**
 * Todas as cues do pedido traduzidas? Exige tradução não-vazia para cada cue
 * do pedido (equivale a translationsCount == cuesCount quando as traduções
 * são só as das cues atuais, sem contar texto vazio nem id velho).
 */
export function isRequestTranslated(
  request: Pick<AgentRequest, "cues">,
  translations: { id: string; text: string }[],
): boolean {
  if (!request.cues.length) return false;
  const byId = new Map(translations.map(t => [t.id, t.text]));
  return request.cues.every(c => (byId.get(c.id) ?? "").trim().length > 0);
}

/* ---------------- Persistência (localStorage + evento) ---------------- */

export function loadAgentRequests(): AgentRequest[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed as AgentRequest[] : [];
  } catch { return []; }
}

export function saveAgentRequests(list: AgentRequest[]): AgentRequest[] {
  const kept = list.slice(-MAX_KEPT);
  try { localStorage.setItem(KEY, JSON.stringify(kept)); }
  catch { /* localStorage indisponível: segue só em memória/evento */ }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(EVENT, { detail: kept }));
  return kept;
}

export function subscribeAgentRequests(fn: (list: AgentRequest[]) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AgentRequest[]>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** Cria (ou reaproveita) o pedido pendente e persiste. */
export function upsertAgentRequest(request: AgentRequest): { request: AgentRequest; reused: boolean } {
  const merged = mergeAgentRequest(loadAgentRequests(), request);
  if (!merged.reused) saveAgentRequests(merged.list);
  return { request: merged.request, reused: merged.reused };
}

export function pendingAgentRequests(projectId?: string, assetId?: string): AgentRequest[] {
  return pendingFromList(loadAgentRequests(), projectId, assetId);
}

/** Fecha pedido(s) e persiste. Devolve os que foram fechados agora. */
export function completeAgentRequests(match: { id?: string | null; projectId?: string; assetId?: string; kind?: AgentRequestKind }): AgentRequest[] {
  const { list, completed } = completeInList(loadAgentRequests(), match);
  if (completed.length) saveAgentRequests(list);
  return completed;
}
