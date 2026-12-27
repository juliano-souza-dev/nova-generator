import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CheckCircle2, Download, RefreshCw, X } from "lucide-react";
import type { Update } from "@tauri-apps/plugin-updater";
import {
  cancelProduction,
  loadProduction,
  subscribeProduction,
  subscribeProductionQueue,
} from "../ai-edit/production";
import { subscribeAgentRequests } from "../ai-edit/agent-requests";
import {
  CHECK_TIMEOUT_MS,
  CHECK_UPDATES_EVENT,
  RECHECK_INTERVAL_MS,
  UPDATER_STATUS_EVENT,
  shouldRunCheck,
  summarizeUpdaterError,
  updaterLogLine,
  type UpdaterStatus,
} from "./updater-core";

type Phase = "idle" | "checking" | "uptodate" | "downloading" | "waiting" | "installing" | "error";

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

/** Log em arquivo (appdata/updater.log): falha de atualização nunca mais
 *  fica invisível. Se o comando não existir (dev/build antigo), ignora. */
function logUpdater(event: string, detail = "") {
  const line = updaterLogLine(event, detail);
  console.info(line);
  void invoke("nova_updater_log", { line }).catch(() => undefined);
}

function publishStatus(status: UpdaterStatus) {
  window.dispatchEvent(new CustomEvent(UPDATER_STATUS_EVENT, { detail: status }));
}

/**
 * Auto-atualização do app instalado.
 *
 * Verifica o manifesto da release mais recente no GitHub ao abrir, a cada
 * 20 minutos com o app aberto, ao focar a janela (com respiro de 5 min) e
 * quando Juliano pede em Configurações → Atualizações. Baixa em segundo
 * plano e instala/reinicia sem bloquear o uso; só uma produção executando
 * de verdade adia a instalação. Falha NÃO é mais silenciosa (27/12/2026:
 * a checagem única falhou sem aviso e a v0.4.26 nunca chegou): mostra o
 * erro resumido com "Tentar de novo" e grava tudo em appdata/updater.log.
 * Em modo dev, não faz nada.
 */
export default function AutoUpdater() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [version, setVersion] = useState("");
  const [currentVersion, setCurrentVersion] = useState("");
  const [percent, setPercent] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const updateRef = useRef<Update | null>(null);
  const downloadedRef = useRef(false);
  const installingRef = useRef(false);
  const busyRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const dismissedErrorRef = useRef(false);

  const installWhenIdle = useCallback(async (force = false) => {
    const update = updateRef.current;
    if (!update || !downloadedRef.current || installingRef.current) return;
    if (!force && workInProgress()) {
      setPhase("waiting");
      publishStatus({ state: "waiting", version: update.version });
      return;
    }
    installingRef.current = true;
    setPhase("installing");
    publishStatus({ state: "installing", version: update.version });
    logUpdater("install-started", `version=${update.version} force=${force}`);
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
      const message = summarizeUpdaterError(error);
      logUpdater("install-failed", message);
      setErrorMessage(message);
      dismissedErrorRef.current = false;
      setDismissed(false);
      setPhase("error");
      publishStatus({ state: "error", message });
    }
  }, []);

  const checkForUpdate = useCallback(async (manual: boolean) => {
    if (import.meta.env.DEV) return;
    if (!shouldRunCheck({ manual, busy: busyRef.current, lastCheckAt: lastCheckAtRef.current, now: Date.now() })) {
      return;
    }
    busyRef.current = true;
    lastCheckAtRef.current = Date.now();
    if (manual) {
      dismissedErrorRef.current = false;
      setDismissed(false);
      setPhase("checking");
    }
    publishStatus({ state: "checking" });
    logUpdater("check-started", manual ? "manual" : "automatic");
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check({ timeout: CHECK_TIMEOUT_MS });
      if (!update) {
        logUpdater("check-up-to-date");
        let current = "";
        try {
          const { getVersion } = await import("@tauri-apps/api/app");
          current = await getVersion();
        } catch {
          current = "";
        }
        setCurrentVersion(current);
        publishStatus({ state: "up-to-date", version: current });
        if (manual) {
          setPhase("uptodate");
          window.setTimeout(() => {
            setPhase((phase) => (phase === "uptodate" ? "idle" : phase));
          }, 6_000);
        } else {
          setPhase((phase) => (phase === "checking" ? "idle" : phase));
        }
        return;
      }
      updateRef.current = update;
      downloadedRef.current = false;
      setVersion(update.version);
      setPercent(null);
      setDismissed(false);
      setPhase("downloading");
      publishStatus({ state: "downloading", version: update.version, percent: null });
      logUpdater("update-found", `version=${update.version} current=${update.currentVersion}`);

      let total = 0;
      let received = 0;
      await update.download((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          if (total > 0) {
            const value = Math.min(100, Math.round((received / total) * 100));
            setPercent(value);
            publishStatus({ state: "downloading", version: update.version, percent: value });
          }
        } else if (event.event === "Finished") {
          setPercent(100);
        }
      });
      downloadedRef.current = true;
      logUpdater("download-finished", `version=${update.version}`);
      await installWhenIdle();
    } catch (error) {
      const message = summarizeUpdaterError(error);
      logUpdater("check-failed", message);
      setErrorMessage(message);
      publishStatus({ state: "error", message });
      // Erro visível com retry — mas se Juliano já fechou o aviso, a
      // rechecagem automática não reabre o banner a cada ciclo; a manual
      // (Configurações ou "Tentar de novo") sempre mostra.
      if (manual || !dismissedErrorRef.current) {
        setDismissed(false);
        setPhase("error");
      } else {
        setPhase((phase) => (phase === "checking" ? "idle" : phase));
      }
    } finally {
      busyRef.current = false;
    }
  }, [installWhenIdle]);

  // Checagem ao abrir + periódica + ao focar a janela + manual (evento da
  // aba Configurações → Atualizações).
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const initial = window.setTimeout(() => { void checkForUpdate(false); }, 1_500);
    const interval = window.setInterval(() => { void checkForUpdate(false); }, RECHECK_INTERVAL_MS);
    const onFocus = () => { void checkForUpdate(false); };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void checkForUpdate(false);
    };
    const onManual = () => { void checkForUpdate(true); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(CHECK_UPDATES_EVENT, onManual);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(CHECK_UPDATES_EVENT, onManual);
    };
  }, [checkForUpdate]);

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
  }, [installWhenIdle]);

  if (phase === "idle" || dismissed) return null;

  const message =
    phase === "checking"
      ? "Verificando atualizações…"
      : phase === "uptodate"
        ? `Nova já está na versão mais recente${currentVersion ? ` (${currentVersion})` : ""}.`
        : phase === "downloading"
          ? `Atualização ${version} disponível — baixando${percent !== null ? ` (${percent}%)` : "…"}`
          : phase === "waiting"
            ? `Atualização ${version} baixada — instala quando a produção terminar`
            : phase === "installing"
              ? `Instalando a atualização ${version} e reiniciando…`
              : `Não foi possível verificar a atualização: ${errorMessage}`;

  return (
    <div className="auto-updater-notice" role="status" aria-live="polite">
      {phase === "installing" || phase === "checking" ? (
        <RefreshCw size={15} className="auto-updater-spin" />
      ) : phase === "uptodate" ? (
        <CheckCircle2 size={15} />
      ) : (
        <Download size={15} />
      )}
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
        <>
          <button type="button" className="auto-updater-action"
            onClick={() => { void checkForUpdate(true); }}>
            Tentar de novo
          </button>
          <button type="button" aria-label="Fechar aviso"
            onClick={() => { dismissedErrorRef.current = true; setDismissed(true); }}>
            <X size={14} />
          </button>
        </>
      )}
      {phase === "uptodate" && (
        <button type="button" aria-label="Fechar aviso" onClick={() => setDismissed(true)}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
