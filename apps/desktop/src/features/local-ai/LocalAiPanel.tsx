import { useEffect, useState } from "react";
import { Brain, Trash2 } from "lucide-react";
import { deleteLocalAi, fetchLocalAiStatus, type LocalAiStatus } from "./local-ai";
import "./LocalAiPanel.css";

function gb(bytes: number) {
  return `${(bytes / 1e9).toFixed(2).replace(".", ",")} GB`;
}

/**
 * IA local APOSENTADA (22/12/2026): painel só de limpeza — mostra quanto
 * o modelo/motor antigos ainda ocupam e apaga com confirmação.
 */
export default function LocalAiPanel() {
  const [status, setStatus] = useState<LocalAiStatus | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => { void fetchLocalAiStatus().then(setStatus); }, []);

  async function apagar() {
    setBusy(true); setError(""); setConfirmDelete(false);
    try {
      setStatus(await deleteLocalAi());
      setDone(true);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  const ocupando = status?.total_on_disk_bytes ?? 0;

  return (
    <section className="local-ai-panel">
      <header>
        <div className="local-ai-title"><Brain size={17} />
          <div>
            <strong>IA local do Nova — aposentada</strong>
            <small>Era lenta demais pro uso real; a produção voltou pro Jokeborg direto</small>
          </div>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className="local-ai-box">
        {status === null
          ? <p>Conferindo o disco…</p>
          : ocupando > 0
            ? <>
                <p>O modelo antigo (Qwen3 4B) e o motor ainda ocupam{" "}
                  <strong>{gb(ocupando)}</strong> em disco
                  {status.model_on_disk_bytes > 0 && <> (modelo {gb(status.model_on_disk_bytes)}</>}
                  {status.runtime_on_disk_bytes > 0 && <>, motor e parciais {gb(status.runtime_on_disk_bytes)}</>}
                  {status.model_on_disk_bytes > 0 && <>)</>}.
                  Apagar libera esse espaço de uma vez — projetos e lições não são tocados.</p>
                {!confirmDelete
                  ? <button className="primary-button" disabled={busy} onClick={() => setConfirmDelete(true)}>
                      <Trash2 size={14} /> Apagar e liberar {gb(ocupando)}</button>
                  : <div className="local-ai-row">
                      <span>Apagar modelo e motor pra sempre?</span>
                      <button className="primary-button" disabled={busy} onClick={() => void apagar()}>
                        {busy ? "Apagando…" : "Sim, apagar"}</button>
                      <button className="secondary-button" disabled={busy} onClick={() => setConfirmDelete(false)}>
                        Manter</button>
                    </div>}
              </>
            : <p>{done
                ? "Pronto — modelo e motor apagados, espaço liberado. 🎉"
                : "Nada pra apagar: o modelo antigo já não está em disco."}</p>}
      </div>
    </section>
  );
}
