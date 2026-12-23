import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, X } from "lucide-react";
import type { Update } from "@tauri-apps/plugin-updater";
import {
  cancelProduction,
  loadProduction,
  subscribeProduction,
  subscribeProductionQueue,
} from "../ai-edit/production";
import { subscribeAgentRequests } from "../ai-edit/agent-requests";

type Phase = "idle" | "downloading" | "waiting" | "installing" | "error";

/** Só trabalho REALMENTE executando agora segura a instalação.
 *  waiting_agent/paused/fila/pedidos pendentes são estado persistido e
 *  ocioso: sobrevivem ao reinício e retomam sozinhos — bloquear neles
 *  travava a atualização para sempre (produção esperando o agente nunca
 *  "termina" sozinha; Juliano, 23/12/2026). Running sem atualização há
 *  mais de 15 min é tratado como travado e também não bloqueia. */
function workInProgress(): boolean {
  const production = loadProduction();
  if (!production || production.status !== "running") return false;
  const updated = Date.parse(production.updatedAt);
  return Number.isNaN(updated) || Date.now() - updated < 15 * 60_000;
}

/**
 * Auto-atualização do app instalado.
 *
 * Ao abrir, verifica o manifesto da release mais recente no GitHub, baixa a
 * versão nova em segundo plano e instala/reinicia sem bloquear o uso. Só uma
 * produção executando de verdade adia a instalação (com botões "Instalar
 * agora" e "Encerrar produção" no aviso); espera ociosa não bloqueia.
 * Falha de rede/verificação é silenciosa: o Nova abre normalmente e tenta de
 * novo na próxima abertura. Em modo dev, não faz nada.
 */
export default function AutoUpdater() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [version, setVersion] = useState("");
  const [percent, setPercent] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const startedRef = useRef(false);
  const updateRef = useRef<Update | null>(null);
  const downloadedRef = useRef(false);
  const installingRef = useRef(false);

  async function installWhenIdle(force = false) {
    const update = updateRef.current;
    if (!update || !downloadedRef.current || installingRef.current) return;
    if (!force && workInProgress()) {
      setPhase("waiting");
      return;
    }
    installingRef.current = true;
    setPhase("installing");
    try {
      // No Windows, install() encerra o app e o instalador NSIS reabre a
      // versão nova (restartAfterInstall). Nas demais plataformas, relaunch
      // faz a troca. Se install() já encerrou o processo, a linha seguinte
      // simplesmente não executa.
      await update.install({ restartAfterInstall: true });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (error) {
      installingRef.current = false;
      console.warn("[updater] falha ao instalar atualização", error);
      setPhase("error");
    }
  }

  useEffect(() => {
    if (import.meta.env.DEV || startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const { check } = await import("@tauri-apps/plugin-updater");
          const update = await check({ timeout: 15_000 });
          if (!update || cancelled) return;
          updateRef.current = update;
          setVersion(update.version);
          setPhase("downloading");

          let total = 0;
          let received = 0;
          await update.download((event) => {
            if (event.event === "Started") {
              total = event.data.contentLength ?? 0;
            } else if (event.event === "Progress") {
              received += event.data.chunkLength;
              if (total > 0) {
                setPercent(Math.min(100, Math.round((received / total) * 100)));
              }
            } else if (event.event === "Finished") {
              setPercent(100);
            }
          });
          downloadedRef.current = true;
          await installWhenIdle();
        } catch (error) {
          // Sem rede, sem release ainda ou manifesto indisponível: silêncio.
          console.warn("[updater] verificação de atualização ignorada", error);
          if (!cancelled) setPhase("idle");
        }
      })();
    }, 1_500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // installWhenIdle usa refs/estado estável o bastante para rodar uma vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Se a instalação ficou esperando uma produção, tenta de novo quando o
  // trabalho termina (produção/fila/pedidos ao agente mudam de estado).
  useEffect(() => {
    const retry = () => { void installWhenIdle(); };
    const unsubscribes = [
      subscribeProduction(retry),
      subscribeProductionQueue(retry),
      subscribeAgentRequests(retry),
    ];
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (phase === "idle" || dismissed) return null;

  const message =
    phase === "downloading"
      ? `Atualização ${version} disponível — baixando${percent !== null ? ` (${percent}%)` : "…"}`
      : phase === "waiting"
        ? `Atualização ${version} baixada — instala quando a produção terminar`
        : phase === "installing"
          ? `Instalando a atualização ${version} e reiniciando…`
          : "Não foi possível instalar a atualização agora. Tentaremos na próxima abertura.";

  return (
    <div className="auto-updater-notice" role="status" aria-live="polite">
      {phase === "installing" ? <RefreshCw size={15} className="auto-updater-spin" /> : <Download size={15} />}
      <span>{message}</span>
      {phase === "waiting" && (
        <>
          <button type="button" className="auto-updater-action"
            onClick={() => { void installWhenIdle(true); }}>
            Instalar agora
          </button>
          <button type="button" className="auto-updater-action"
            onClick={() => { cancelProduction(true); void installWhenIdle(true); }}>
            Encerrar produção
          </button>
        </>
      )}
      {phase === "error" && (
        <button type="button" aria-label="Fechar aviso" onClick={() => setDismissed(true)}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
