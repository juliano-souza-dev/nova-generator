import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Bot, ChevronDown, ChevronUp, Hourglass } from "lucide-react";
import { waitingAgentMessage, type AgentRequest } from "./agent-requests";
import { emitAiActivity } from "./reactive";
import "./AiEditPanel.css";

/**
 * Painel "Editar como IA" compartilhado (mesmo contrato do editor ttk):
 * LIGADO POR PADRÃO ao abrir a tela (Juliano, 2026-12-20) — publica o
 * estado em ai-edit-state.json e aplica o que a IA escrever em
 * ai-edit.json; conteúdo já presente ao abrir é baseline (não reaplica).
 * Desligar persiste a preferência por contexto neste aparelho.
 *
 * Layout (Juliano, 2026-12-20): barra fina NO TOPO da tela, nunca no lugar
 * do preview/player. Recolhida por padrão; expandir abre overlay sobre o
 * conteúdo (altura limitada, scroll interno) sem empurrar nada.
 *
 * O badge reflete o watcher REAL (starting/watching/error/off), não só a
 * preferência: LIGADO só quando o watcher está de pé e publicando.
 */
export function aiEditDefaultOn(context: string): boolean {
  try { return localStorage.getItem(`nova-ai-edit:${context}`) !== "off"; }
  catch { return true; }
}
export function aiEditPersist(context: string, on: boolean) {
  try { localStorage.setItem(`nova-ai-edit:${context}`, on ? "on" : "off"); } catch { /* segue */ }
}

export type AiWatcherState = "off" | "starting" | "watching" | "error";

/**
 * Dedupe de ops (correção 22/12/2026): ops escritas ANTES da tela abrir
 * não podem virar "baseline" e sumir — o watcher emite o conteúdo atual
 * ao ligar e quem aplica reivindica o hash uma única vez (persistido).
 * Retorna false se este conteúdo já foi aplicado neste contexto.
 */
export function claimAiOps(context: string, contextId: string | null, content: string): boolean {
  let hash = 5381;
  for (let i = 0; i < content.length; i++) hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0;
  const key = `nova-ai-edit-applied:${context}|${contextId ?? ""}`;
  const value = `${hash}:${content.length}`;
  try {
    if (localStorage.getItem(key) === value) return false;
    localStorage.setItem(key, value);
  } catch { /* sem storage: aplica (comportamento antigo) */ }
  return true;
}

// Evita a corrida desligar→ligar (ou troca de contextId): o watch_stop do
// efeito antigo é adiado e cancelado se um watch_start do mesmo contexto
// acontecer logo em seguida — senão o stop tardio mataria o watcher novo e
// o badge diria LIGADO com o watcher morto (ou o contrário).
const pendingStops = new Map<string, number>();
function scheduleWatchStop(key: string, context: string, contextId: string | null) {
  const timer = window.setTimeout(() => {
    pendingStops.delete(key);
    void invoke("ai_edit_context_watch_stop", { context, contextId }).catch(() => undefined);
  }, 400);
  pendingStops.set(key, timer);
}
function cancelWatchStop(key: string) {
  const timer = pendingStops.get(key);
  if (timer !== undefined) { window.clearTimeout(timer); pendingStops.delete(key); }
}

export function useAiEdit(opts: {
  context: string;
  contextId?: string | null;
  /** Resumo serializável publicado para a IA ler. */
  state: unknown;
  /** Aplica o conteúdo do ai-edit.json; devolve status para o painel. */
  onOps: (content: string) => { applied: number; errors: string[] } | Promise<{ applied: number; errors: string[] }>;
  /** Outro aplicador (serviço de fundo) cuida destas ops: não reivindica. */
  delegateOps?: () => boolean;
}) {
  const [on, setOnState] = useState(() => aiEditDefaultOn(opts.context));
  const [watcher, setWatcher] = useState<AiWatcherState>(() => aiEditDefaultOn(opts.context) ? "starting" : "off");
  const [paths, setPaths] = useState<{ editPath: string; statePath: string } | null>(null);
  const [status, setStatus] = useState(() => aiEditDefaultOn(opts.context) ? "Ligando o watcher…" : "Desligado.");
  const setOn = (value: boolean) => {
    aiEditPersist(opts.context, value);
    setOnState(value);
    if (!value) { // desligar limpa tudo na hora: badge/status/paths coerentes
      setWatcher("off"); setPaths(null); setStatus("Desligado.");
    } else {
      setWatcher("starting"); setStatus("Ligando o watcher…");
    }
  };
  const onOpsRef = useRef(opts.onOps);
  onOpsRef.current = opts.onOps;
  const delegateRef = useRef(opts.delegateOps);
  delegateRef.current = opts.delegateOps;
  const { context, contextId } = opts;

  useEffect(() => {
    if (!on) return;
    const key = `${context}|${contextId ?? ""}`;
    cancelWatchStop(key);
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let pollTimer: number | undefined;
    setWatcher("starting");
    setStatus("Ligando o watcher…");
    // Nova reativo (23/12/2026): listener ANTES de ligar o watcher (nenhuma
    // emissão se perde na corrida) + polling de segurança do arquivo a cada
    // 1,5s — se um evento Tauri se perder, a tela aplica mesmo assim, sem
    // F5. claimAiOps garante aplicação única entre evento e polling.
    const handleContent = async (content: string) => {
      if (cancelled || !content.trim()) return;
      if (delegateRef.current?.()) return; // serviço de fundo aplica e emite atividade
      if (!claimAiOps(context, contextId ?? null, content)) return;
      emitAiActivity({ context, contextId: contextId ?? null, phase: "applying" });
      setStatus("Aplicando operações da IA…");
      try {
        const applied = await onOpsRef.current(content);
        const time = new Date().toLocaleTimeString("pt-BR");
        const parts = [`${applied.applied} operação(ões) aplicada(s) às ${time}.`];
        if (applied.errors.length) parts.push("Erros: " + applied.errors.join(" · "));
        setWatcher("watching"); // op aplicada = watcher vivo, com certeza
        setStatus(parts.join(" "));
        emitAiActivity({ context, contextId: contextId ?? null, phase: "applied",
          applied: applied.applied, errors: applied.errors });
      } catch (error) {
        setStatus("Falha ao aplicar: " + String(error));
        emitAiActivity({ context, contextId: contextId ?? null, phase: "error",
          errors: [String(error)] });
      }
    };
    (async () => {
      try {
        unlisten = await listen<{ context: string; contextId: string | null; content: string }>(
          "ai-edit:ops", event => {
            const payload = event.payload;
            if (payload.context !== context || (payload.contextId ?? null) !== (contextId ?? null)) return;
            void handleContent(payload.content);
          });
        if (cancelled) { unlisten(); return; }
        const result = await invoke<{ editPath: string; statePath: string }>(
          "ai_edit_context_watch_start", { context, contextId: contextId ?? null });
        if (cancelled) return;
        pollTimer = window.setInterval(() => {
          void invoke<string | null>("ai_edit_context_read_ops",
            { context, contextId: contextId ?? null })
            .then(content => { if (content) void handleContent(content); })
            .catch(() => undefined);
        }, 1500);
        // Só agora é LIGADO de verdade: watcher de pé + listener registrado.
        setPaths(result);
        setWatcher("watching");
        setStatus("Aguardando operações da IA…");
      } catch (error) {
        if (!cancelled) {
          setWatcher("error"); setPaths(null);
          setStatus("Não foi possível ligar: " + String(error));
        }
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      scheduleWatchStop(key, context, contextId ?? null);
    };
  }, [on, context, contextId]);

  const stateJson = JSON.stringify(opts.state, null, 2);
  useEffect(() => {
    if (!on || watcher !== "watching" || !paths) return;
    const timer = window.setTimeout(() => {
      void invoke("ai_edit_context_write_state", { context, contextId: contextId ?? null, payload: stateJson })
        .catch(error => setStatus("Falha ao publicar estado: " + String(error)));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [on, watcher, paths, context, contextId, stateJson]);

  return { on, setOn, paths, status, setStatus, watcher };
}

export default function AiEditPanel({ title, hint, ai, agentRequests }: {
  title: string; hint: string;
  ai: ReturnType<typeof useAiEdit>;
  /** Pedidos pendentes ao agente (divide/translate/didactics) — chip de espera. */
  agentRequests?: AgentRequest[];
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = (agentRequests ?? []).filter(r => r.status === "pending");
  const waiting = pending.length > 0;
  const waitingKind = pending[0]?.kind;
  const waitingDetail = waitingKind === "divide"
    ? <>responda com ops <code>split_cue</code> (ou nenhuma) e feche com <code>complete_agent_request</code>.</>
    : waitingKind === "didactics"
      ? <>responda com a op <code>set_didactics</code> e feche com <code>complete_agent_request</code>.</>
      : <>a tradução volta por ops <code>set_translation</code>.</>;
  const badge = ai.watcher === "watching" ? "LIGADO"
    : ai.watcher === "starting" ? "LIGANDO…"
    : ai.watcher === "error" ? "ERRO" : "DESLIGADO";
  return <section className="ai-edit-bar" aria-label="Editar como IA">
    <Bot size={15} className="ai-edit-bar-icon"/>
    <b className="ai-edit-bar-title">Editar como IA — {title}</b>
    <span className={`ai-edit-badge ${ai.watcher === "watching" ? "on" : ai.watcher === "error" ? "error" : ""}`}>{badge}</span>
    {waiting && <span className="ai-edit-waiting" role="status"><Hourglass size={12}/> {waitingAgentMessage(waitingKind)}</span>}
    <span className={`ai-edit-bar-status ${ai.watcher === "error" ? "error" : ""}`} role="status" title={ai.status}>{ai.status}</span>
    <button type="button" className="ai-edit-bar-btn" aria-expanded={expanded}
      onClick={() => setExpanded(v => !v)}>
      {expanded ? <ChevronUp size={13}/> : <ChevronDown size={13}/>} Detalhes
    </button>
    <button type="button" className="ai-edit-bar-btn" onClick={() => ai.setOn(!ai.on)}>
      {ai.on ? "Desligar" : "Ligar modo IA"}
    </button>
    {expanded && <div className="ai-edit-details">
      <small className="ai-edit-hint">{hint}</small>
      {waiting && <div className="ai-edit-waiting-detail" role="status">
        <Hourglass size={13}/> {waitingAgentMessage(waitingKind)} O pedido com as cues está em
        <code> agentRequests </code> no estado publicado; {waitingDetail}
      </div>}
      {ai.paths
        ? <div className="ai-edit-paths">
            <label>Operações (a IA escreve)<code>{ai.paths.editPath}</code></label>
            <label>Estado (a IA lê)<code>{ai.paths.statePath}</code></label>
          </div>
        : <small className="ai-edit-hint">{ai.on ? "Watcher ainda não subiu — sem paths por enquanto." : "Modo IA desligado nesta tela (preferência salva neste aparelho)."}</small>}
      <div className="ai-edit-status" role="status">{ai.status}</div>
    </div>}
  </section>;
}
