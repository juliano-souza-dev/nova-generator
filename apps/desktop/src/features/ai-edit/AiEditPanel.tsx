import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Bot } from "lucide-react";
import "./AiEditPanel.css";

/**
 * Painel "Editar como IA" compartilhado (mesmo contrato do editor ttk):
 * LIGADO POR PADRÃO ao abrir a tela (Juliano, 2026-12-20) — publica o
 * estado em ai-edit-state.json e aplica o que a IA escrever em
 * ai-edit.json; conteúdo já presente ao abrir é baseline (não reaplica).
 * Desligar persiste a preferência por contexto neste aparelho.
 */
export function aiEditDefaultOn(context: string): boolean {
  try { return localStorage.getItem(`nova-ai-edit:${context}`) !== "off"; }
  catch { return true; }
}
export function aiEditPersist(context: string, on: boolean) {
  try { localStorage.setItem(`nova-ai-edit:${context}`, on ? "on" : "off"); } catch { /* segue */ }
}
export function useAiEdit(opts: {
  context: string;
  contextId?: string | null;
  /** Resumo serializável publicado para a IA ler. */
  state: unknown;
  /** Aplica o conteúdo do ai-edit.json; devolve status para o painel. */
  onOps: (content: string) => { applied: number; errors: string[] } | Promise<{ applied: number; errors: string[] }>;
}) {
  const [on, setOnState] = useState(() => aiEditDefaultOn(opts.context));
  const setOn = (value: boolean) => { aiEditPersist(opts.context, value); setOnState(value); };
  const [paths, setPaths] = useState<{ editPath: string; statePath: string } | null>(null);
  const [status, setStatus] = useState(() => aiEditDefaultOn(opts.context) ? "Ligando o watcher…" : "Desligado.");
  const onOpsRef = useRef(opts.onOps);
  onOpsRef.current = opts.onOps;
  const { context, contextId } = opts;

  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    setStatus("Ligando o watcher…");
    (async () => {
      try {
        const result = await invoke<{ editPath: string; statePath: string }>(
          "ai_edit_context_watch_start", { context, contextId: contextId ?? null });
        if (cancelled) return;
        setPaths(result);
        setStatus("Aguardando operações da IA…");
        unlisten = await listen<{ context: string; contextId: string | null; content: string }>(
          "ai-edit:ops", async event => {
            const payload = event.payload;
            if (payload.context !== context || (payload.contextId ?? null) !== (contextId ?? null)) return;
            try {
              const result = await onOpsRef.current(payload.content);
              const parts = [`${result.applied} operação(ões) aplicada(s).`];
              if (result.errors.length) parts.push("Erros: " + result.errors.join(" · "));
              setStatus(parts.join(" "));
            } catch (error) { setStatus("Falha ao aplicar: " + String(error)); }
          });
        if (cancelled) unlisten();
      } catch (error) {
        if (!cancelled) setStatus("Não foi possível ligar: " + String(error));
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      void invoke("ai_edit_context_watch_stop", { context, contextId: contextId ?? null }).catch(() => undefined);
    };
  }, [on, context, contextId]);

  const stateJson = JSON.stringify(opts.state, null, 2);
  useEffect(() => {
    if (!on || !paths) return;
    const timer = window.setTimeout(() => {
      void invoke("ai_edit_context_write_state", { context, contextId: contextId ?? null, payload: stateJson })
        .catch(error => setStatus("Falha ao publicar estado: " + String(error)));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [on, paths, context, contextId, stateJson]);

  return { on, setOn, paths, status, setStatus };
}

export default function AiEditPanel({ title, hint, ai }: {
  title: string; hint: string;
  ai: ReturnType<typeof useAiEdit>;
}) {
  return <section className="ai-edit-panel" aria-label="Editar como IA">
    <div className="ai-edit-head">
      <div><b><Bot size={15}/> Editar como IA — {title}</b><small>{hint}</small></div>
      <span className={ai.on ? "ai-edit-badge on" : "ai-edit-badge"}>{ai.on ? "LIGADO" : "DESLIGADO"}</span>
    </div>
    <button type="button" className={ai.on ? "ai-edit-toggle secondary" : "ai-edit-toggle"}
      onClick={() => ai.setOn(!ai.on)}>
      <Bot size={14}/> {ai.on ? "Desligar modo IA" : "Ligar modo IA"}
    </button>
    {ai.paths && <div className="ai-edit-paths">
      <label>Operações (a IA escreve)<code>{ai.paths.editPath}</code></label>
      <label>Estado (a IA lê)<code>{ai.paths.statePath}</code></label>
    </div>}
    <div className="ai-edit-status" role="status">{ai.status}</div>
  </section>;
}
