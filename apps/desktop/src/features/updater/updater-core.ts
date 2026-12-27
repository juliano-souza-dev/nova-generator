/**
 * Regras puras do auto-updater (testáveis sem Tauri).
 *
 * Contexto (27/12/2026): o Nova só verificava atualização uma vez, 1,5s
 * após abrir, e qualquer falha era silenciosa. Com o app aberto quando a
 * release saía — ou com aquela única checagem falhando — a atualização
 * nunca chegava e ninguém via o motivo. Agora: rechecagem periódica e ao
 * focar a janela, verificação manual em Configurações, erro visível com
 * "Tentar de novo" e log em arquivo (appdata/updater.log).
 */

/** Evento disparado pela aba Configurações → Atualizações. */
export const CHECK_UPDATES_EVENT = "nova:check-updates";
/** Evento com o estado do updater, para a aba de Configurações exibir. */
export const UPDATER_STATUS_EVENT = "nova:updater-status";

/** Rechecagem automática enquanto o app fica aberto. */
export const RECHECK_INTERVAL_MS = 20 * 60_000;
/** Foco na janela só recheca se a última checagem foi há mais que isso. */
export const FOCUS_RECHECK_MIN_MS = 5 * 60_000;
/** Timeout da checagem: 15s se mostrou curto em rede lenta; 30s é o teto. */
export const CHECK_TIMEOUT_MS = 30_000;

export type UpdaterStatus =
  | { state: "checking" }
  | { state: "up-to-date"; version: string }
  | { state: "downloading"; version: string; percent: number | null }
  | { state: "waiting"; version: string }
  | { state: "installing"; version: string }
  | { state: "error"; message: string };

/**
 * Decide se uma checagem pode rodar agora. Manual sempre pode (desde que
 * não haja outra em andamento); automática respeita o intervalo mínimo
 * desde a última tentativa, para foco/intervalo não virarem martelada.
 */
export function shouldRunCheck(options: {
  manual: boolean;
  busy: boolean;
  lastCheckAt: number;
  now: number;
  minIntervalMs?: number;
}): boolean {
  if (options.busy) return false;
  if (options.manual) return true;
  const min = options.minIntervalMs ?? FOCUS_RECHECK_MIN_MS;
  return options.now - options.lastCheckAt >= min;
}

/** Resumo curto e legível do erro, para o aviso e para o log. */
export function summarizeUpdaterError(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : (() => {
            try {
              return JSON.stringify(error) ?? String(error);
            } catch {
              return String(error);
            }
          })();
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return "erro desconhecido";
  return clean.length > 220 ? `${clean.slice(0, 217)}…` : clean;
}

/** Linha de log com timestamp ISO, gravada em appdata/updater.log. */
export function updaterLogLine(event: string, detail = "", now = new Date()): string {
  const suffix = detail ? ` ${detail.replace(/\s+/g, " ").trim()}` : "";
  return `${now.toISOString()} [updater] ${event}${suffix}`;
}
