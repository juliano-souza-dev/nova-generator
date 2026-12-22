import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Brain, Download, Play, Square, Trash2, X } from "lucide-react";
import {
  cancelLocalAiTask, fetchLocalAiStatus, loadLocalAiTasks, localAiEnabled,
  runQueue, setLocalAiEnabled, subscribeLocalAiTasks,
  type LocalAiStatus, type LocalAiTask,
} from "./local-ai";
import "./LocalAiPanel.css";

const KIND_LABEL: Record<string, string> = {
  translate_draft: "Rascunho de tradução",
  moment_candidates: "Candidatos a moment",
  script_draft: "Rascunho de roteiro",
  free: "Tarefa livre",
};
const STATUS_LABEL: Record<string, string> = {
  queued: "na fila", running: "rascunhando…", done: "pronto p/ revisão",
  failed: "falhou", cancelled: "cancelada",
};

function gb(bytes: number) {
  return `${(bytes / 1e9).toFixed(2).replace(".", ",")} GB`;
}

/**
 * Painel da IA local: status, download em 1 clique (custo avisado antes),
 * carregar/descarregar, fila de rascunhos ordenada pelo Jokeborg.
 */
export default function LocalAiPanel() {
  const [status, setStatus] = useState<LocalAiStatus | null>(null);
  const [tasks, setTasks] = useState<LocalAiTask[]>(() => loadLocalAiTasks());
  const [enabled, setEnabled] = useState(localAiEnabled());
  const [confirmDownload, setConfirmDownload] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    setStatus(await fetchLocalAiStatus());
  }
  useEffect(() => {
    void refresh();
    const unsub = subscribeLocalAiTasks(setTasks);
    const timer = window.setInterval(() => void refresh(), 3000);
    let unlisten: (() => void) | undefined;
    void listen("local-ai-progress", () => void refresh()).then(fn => { unlisten = fn; });
    return () => { unsub(); window.clearInterval(timer); unlisten?.(); };
  }, []);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setError("");
    try { await fn(); } catch (e) { setError(String(e)); }
    finally { setBusy(""); void refresh(); }
  }

  const progress = status?.progress;
  const pct = progress && progress.total_bytes > 0
    ? Math.min(100, Math.round((progress.downloaded_bytes / progress.total_bytes) * 100)) : 0;
  const installed = !!status?.model_installed && !!status?.runtime_installed;

  return (
    <section className="local-ai-panel">
      <header>
        <div className="local-ai-title"><Brain size={17} />
          <div>
            <strong>IA local do Nova</strong>
            <small>Qwen3 4B rodando no teu PC, offline — rascunha, o Jokeborg revisa</small>
          </div>
        </div>
        <label className="local-ai-toggle">
          <input type="checkbox" checked={enabled} onChange={e => {
            setEnabled(e.target.checked);
            setLocalAiEnabled(e.target.checked);
            if (e.target.checked) void runQueue();
          }} />
          {enabled ? "Ligada" : "Desligada"}
        </label>
      </header>

      {error && <div className="error-banner">{error}</div>}

      {!installed && !status?.downloading && (
        <div className="local-ai-box">
          <p>Ainda não baixada. Custo único: <strong>~2,5 GB</strong> de download (modelo) + ~25 MB (motor llama.cpp),
            ocupando esse espaço em disco e ~4 GB de RAM quando carregada. Depois roda 100% offline, sem custo por uso.</p>
          {!confirmDownload
            ? <button className="primary-button" onClick={() => setConfirmDownload(true)}>
                <Download size={15} /> Baixar IA local (~2,5 GB)</button>
            : <div className="local-ai-row">
                <span>Confirmar o download de ~2,5 GB?</span>
                <button className="primary-button" disabled={!!busy} onClick={() => {
                  setConfirmDownload(false);
                  void act("download", () => invoke("local_ai_download"));
                }}>Sim, baixar</button>
                <button className="secondary-button" onClick={() => setConfirmDownload(false)}>Agora não</button>
              </div>}
        </div>
      )}

      {status?.downloading && progress && (
        <div className="local-ai-box">
          <p>{progress.message || (progress.phase === "runtime" ? "Baixando o motor…" : "Baixando o modelo…")}
            {progress.total_bytes > 0 && <> {gb(progress.downloaded_bytes)} de {gb(progress.total_bytes)} ({pct}%)</>}</p>
          <div className="local-ai-bar"><i style={{ width: `${pct}%` }} /></div>
          <button className="secondary-button" onClick={() => void act("cancel", () => invoke("local_ai_cancel_download"))}>
            <X size={14} /> Cancelar download</button>
        </div>
      )}

      {progress?.phase === "failed" && <div className="error-banner">{progress.message}</div>}

      {installed && (
        <div className="local-ai-row">
          <span className={status?.loaded ? "status-pill completed" : "status-pill"}>
            {status?.loaded ? "Carregada e pronta" : "Baixada, descarregada"}</span>
          {!status?.loaded
            ? <button className="primary-button" disabled={!!busy}
                onClick={() => void act("load", () => invoke("local_ai_load"))}>
                <Play size={14} /> {busy === "load" ? "Carregando…" : "Carregar"}</button>
            : <button className="secondary-button" disabled={!!busy}
                onClick={() => void act("unload", () => invoke("local_ai_unload"))}>
                <Square size={14} /> Descarregar (libera RAM)</button>}
          {!confirmDelete
            ? <button className="secondary-button" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={14} /> Apagar (~2,5 GB)</button>
            : <>
                <span>Apagar modelo e motor?</span>
                <button className="primary-button" onClick={() => {
                  setConfirmDelete(false);
                  void act("delete", () => invoke("local_ai_delete"));
                }}>Apagar</button>
                <button className="secondary-button" onClick={() => setConfirmDelete(false)}>Manter</button>
              </>}
        </div>
      )}

      {tasks.length > 0 && (
        <div className="local-ai-queue">
          <div className="section-label">FILA DE RASCUNHOS (ordenada pelo Jokeborg)</div>
          {[...tasks].reverse().slice(0, 8).map(task => (
            <div key={task.id} className="local-ai-task">
              <span>{KIND_LABEL[task.kind] ?? task.kind}
                {task.cuesCount > 0 && <> · {task.cuesCount} cues</>}</span>
              <small>{STATUS_LABEL[task.status] ?? task.status}
                {task.error && <> — {task.error}</>}</small>
              {(task.status === "queued" || task.status === "running") && (
                <button title="Cancelar" onClick={() => cancelLocalAiTask(task.id)}><X size={13} /></button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
