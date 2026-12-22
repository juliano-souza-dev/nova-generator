import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Clapperboard, Download, Square, Trash2, X } from "lucide-react";
import {
  cancelHyperframesRender, fetchHyperframesStatus, loadHyperframesRenders,
  subscribeHyperframesRenders,
  type HyperframesRender, type HyperframesStatus,
} from "./hyperframes";
import "./HyperframesPanel.css";

const STATUS_LABEL: Record<string, string> = {
  queued: "na fila", running: "renderizando…", done: "MP4 pronto",
  failed: "falhou", cancelled: "cancelado",
};

function mb(bytes: number) {
  return `${Math.round(bytes / 1e6)} MB`;
}

/**
 * Painel do HyperFrames (Configurações): motor motion ao lado do TTK.
 * Download em 1 clique com custo avisado antes (~350 MB), fila de
 * renders ordenada pelo Jokeborg, progresso visível. Sem runtime,
 * o export TTK atual continua sendo o fallback.
 */
export default function HyperframesPanel() {
  const [status, setStatus] = useState<HyperframesStatus | null>(null);
  const [renders, setRenders] = useState<HyperframesRender[]>(() => loadHyperframesRenders());
  const [confirmDownload, setConfirmDownload] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    setStatus(await fetchHyperframesStatus());
  }
  useEffect(() => {
    void refresh();
    const unsub = subscribeHyperframesRenders(setRenders);
    const timer = window.setInterval(() => void refresh(), 3000);
    let unlisten: (() => void) | undefined;
    void listen("hyperframes-progress", () => void refresh()).then(fn => { unlisten = fn; });
    return () => { unsub(); window.clearInterval(timer); unlisten?.(); };
  }, []);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setError("");
    try { await fn(); } catch (e) { setError(String(e)); }
    finally { setBusy(""); void refresh(); }
  }

  const progress = status?.progress;
  const pct = progress && progress.total_bytes > 0
    ? Math.min(100, Math.round((progress.downloaded_bytes / progress.total_bytes) * 100))
    : null;

  return (
    <section className="settings-panel hf-panel">
      <div className="hf-head">
        <Clapperboard size={22} />
        <div>
          <h3>HyperFrames — motor motion</h3>
          <p>Vídeo = HTML animado, render local frame a frame. Grátis (Apache-2.0), sem conta.
            Quem ordena render é o Jokeborg pelo Modo IA; o export atual continua como fallback.</p>
        </div>
      </div>

      {error && <p className="hf-error">{error}</p>}

      {!status?.installed && !status?.downloading && (
        <div className="hf-box">
          <p><b>Ainda não baixado.</b> Custo único: ~{mb(status?.total_estimate_bytes ?? 350_000_000)} —
            Node {status?.node_version ?? "22"} (~35 MB) + HyperFrames {status?.cli_version ?? ""} +
            Chrome headless do render (~286 MB). Fica só neste PC, dá pra apagar quando quiser.</p>
          {!confirmDownload
            ? <button className="primary-button" onClick={() => setConfirmDownload(true)}>
                <Download size={15} /> Baixar HyperFrames (~350 MB)
              </button>
            : <div className="hf-actions">
                <span>Confirmar o download de ~350 MB?</span>
                <button className="primary-button" disabled={!!busy}
                  onClick={() => void act("download", async () => {
                    await invoke("hyperframes_download");
                    setConfirmDownload(false);
                  })}>Sim, baixar</button>
                <button className="secondary-button" onClick={() => setConfirmDownload(false)}>Agora não</button>
              </div>}
        </div>
      )}

      {status?.downloading && (
        <div className="hf-box">
          <p>{progress?.message || "Baixando…"}{pct !== null ? ` · ${pct}%` : ""}</p>
          {pct !== null && <div className="hf-bar"><i style={{ width: `${pct}%` }} /></div>}
          <button className="secondary-button" onClick={() => void act("cancel", () => invoke("hyperframes_cancel_download"))}>
            <X size={15} /> Cancelar download
          </button>
        </div>
      )}

      {status?.installed && (
        <div className="hf-box">
          <p>🟢 <b>Pronto pra renderizar</b> — HyperFrames {status.cli_version} + Node {status.node_version} + Chrome headless, tudo local.</p>
          {!confirmDelete
            ? <button className="secondary-button" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={15} /> Apagar runtime (~350 MB)
              </button>
            : <div className="hf-actions">
                <span>Apagar o runtime inteiro?</span>
                <button className="primary-button" disabled={!!busy}
                  onClick={() => void act("delete", async () => {
                    await invoke("hyperframes_delete");
                    setConfirmDelete(false);
                  })}>Sim, apagar</button>
                <button className="secondary-button" onClick={() => setConfirmDelete(false)}>Manter</button>
              </div>}
        </div>
      )}

      <h4>Fila de renders (ordenada pelo Jokeborg)</h4>
      {renders.length === 0 && <p className="hf-muted">Nenhum render ainda. Peça um vídeo motion pro Jokeborg que ele ordena daqui.</p>}
      <ul className="hf-renders">
        {[...renders].reverse().slice(0, 12).map(render => (
          <li key={render.id}>
            <div>
              <b>{render.title}</b>
              <small>{STATUS_LABEL[render.status] ?? render.status}
                {render.progressMessage ? ` · ${render.progressMessage}` : ""}
                {render.outputPath ? ` · ${render.outputPath}` : ""}
                {render.error ? ` · ${render.error}` : ""}</small>
            </div>
            {(render.status === "queued" || render.status === "running") && (
              <button className="secondary-button" title="Cancelar render"
                onClick={() => cancelHyperframesRender(render.id)}>
                <Square size={14} /> Cancelar
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
