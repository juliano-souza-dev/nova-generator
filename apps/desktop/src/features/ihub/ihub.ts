/**
 * Cliente da conexão Nova → iHub English (frontend).
 *
 * O token nunca vive aqui: salvar/testar manda o valor digitado uma única
 * vez ao backend Rust (que guarda no keyring do sistema operacional) e a
 * tela limpa o campo. Enviar lição só passa pacote + didática ao backend;
 * quem faz HTTP autenticado é o Rust, que lê o token do cofre. Nenhuma
 * resposta de comando contém o token.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  IHUB_IDLE, stripMomentCuts,
  type IhubCueUpdate, type IhubDidactics, type IhubSendState,
} from "./didactics";

export type IhubConnectionStatus = { connected: boolean; baseUrl: string };
export type IhubPing = {
  ok: boolean;
  user: { name: string; email: string };
  scopes: string[];
  baseUrl: string;
};
/** Resultado do backend: created (201) ou duplicate (409, sem didática). */
export type IhubSendResult = {
  status: "created" | "duplicate";
  lessonId: string | number | null;
  slug: string | null;
  title: string | null;
  lessonStatus: string | null;
  adminUrl: string | null;
  message: string;
  didactics: Record<string, unknown> | null;
  didacticsError: string | null;
};

export const ihubConnectionStatus = () =>
  invoke<IhubConnectionStatus>("ihub_connection_status");

/** Salva URL base (+ token, se digitado) no backend; token vai pro keyring. */
export const ihubSaveConnection = (baseUrl: string, token: string | null) =>
  invoke<IhubConnectionStatus>("ihub_save_connection", { baseUrl, token });

/** Ping autenticado: com token digitado testa ele; sem, testa o salvo. */
export const ihubTestConnection = (baseUrl: string, token: string | null) =>
  invoke<IhubPing>("ihub_test_connection", { baseUrl, token });

/** Remove o token do cofre (a URL base fica para reconectar). */
export const ihubDisconnect = () =>
  invoke<IhubConnectionStatus>("ihub_disconnect");

/* Estado do último envio, persistido sem segredo e publicado no modo IA. */
const KEY = "nova-ihub-send";
const EVENT = "nova:ihub-send";

export function loadIhubSend(): IhubSendState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...IHUB_IDLE };
    const parsed = JSON.parse(raw) as Partial<IhubSendState>;
    return { ...IHUB_IDLE, ...parsed };
  } catch { return { ...IHUB_IDLE }; }
}

export function saveIhubSend(state: IhubSendState): IhubSendState {
  const next = { ...state, updatedAt: new Date().toISOString() };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* segue em memória */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  return next;
}

export function subscribeIhubSend(fn: (s: IhubSendState) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<IhubSendState>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/**
 * Envia o pacote (mesmo JSON do export_package) + didática opcional.
 * Duplicata (409) volta como resultado "duplicate" — sem erro e sem
 * didática enviada. Falha de rede/HTTP lança erro já sanitizado pelo
 * backend e o estado publicado vira "error". Sem retry automático:
 * reenviar import poderia duplicar (o servidor bloqueia, mas o Nova
 * não tenta sozinho).
 */
export async function sendPackageToIhub(
  packagePayload: unknown,
  didactics: IhubDidactics | null,
  meta?: { projectId?: string | null; projectName?: string | null },
): Promise<IhubSendState> {
  const origin = { projectId: meta?.projectId ?? null, projectName: meta?.projectName ?? null };
  saveIhubSend({ ...IHUB_IDLE, ...origin, status: "sending", message: "Enviando lição (rascunho) para o iHub…" });
  try {
    const result = await invoke<IhubSendResult>("ihub_send_lesson", {
      package: packagePayload,
      // cut (tempo do corte p/ TikTok) é dado local: não vai para a API.
      didactics: didactics ? stripMomentCuts(didactics) : null,
    });
    if (result.status === "duplicate") {
      return saveIhubSend({
        ...origin,
        status: "duplicate",
        lessonId: result.lessonId,
        adminUrl: result.adminUrl,
        title: result.title,
        message: result.message
          || "Esta lição já existe no iHub (duplicata bloqueada; didática não enviada).",
        error: null,
        didactics: null,
        updatedAt: null,
      });
    }
    if (result.didacticsError) {
      // A lição nasceu draft, mas a didática falhou: estado de erro com o
      // link preservado, para não reenviar o import (viraria duplicata).
      return saveIhubSend({
        ...origin,
        status: "error",
        lessonId: result.lessonId,
        adminUrl: result.adminUrl,
        title: result.title,
        message: result.message,
        error: result.didacticsError,
        didactics: null,
        updatedAt: null,
      });
    }
    return saveIhubSend({
      ...origin,
      status: "created",
      lessonId: result.lessonId,
      adminUrl: result.adminUrl,
      title: result.title,
      message: result.message
        || "Lição criada como rascunho no iHub. Valide e publique no admin.",
      error: null,
      didactics: result.didactics,
      updatedAt: null,
    });
  } catch (e) {
    const message = String(e);
    saveIhubSend({ ...IHUB_IDLE, ...origin, status: "error", error: message, message: null });
    throw new Error(message);
  }
}

/** Resultado do backend na correção de cues (status "updated"). */
export type IhubCuesResult = {
  status: "updated";
  lessonId: string | number | null;
  adminUrl: string | null;
  message: string;
  cues: Record<string, unknown> | null;
  didactics: Record<string, unknown> | null;
  didacticsError: string | null;
};

/**
 * Corrige as cues de uma lição DRAFT existente (op update_ihub_cues):
 * envia as cues atuais do projeto e, se houver didática, reaplica em
 * seguida (moments/ditado/revisão com os cueOrders novos). Lição
 * publicada é recusada pelo servidor (409) e vira estado "error"
 * sanitizado — nunca publica, nunca duplica, sem retry automático.
 * O token continua só no cofre, lido pelo backend Rust.
 */
export async function updateIhubCues(
  lessonId: string,
  cues: IhubCueUpdate[],
  didactics: IhubDidactics | null,
  meta?: { projectId?: string | null; projectName?: string | null },
): Promise<IhubSendState> {
  const origin = { projectId: meta?.projectId ?? null, projectName: meta?.projectName ?? null };
  saveIhubSend({
    ...IHUB_IDLE, ...origin, status: "sending", lessonId,
    message: `Corrigindo as cues da lição ${lessonId} (rascunho) no iHub…`,
  });
  try {
    const result = await invoke<IhubCuesResult>("ihub_update_lesson_cues", {
      lessonId,
      cues,
      didactics: didactics ? stripMomentCuts(didactics) : null,
    });
    if (result.didacticsError) {
      // Cues corrigidas, mas a didática falhou: erro com link e
      // contagens preservados — reenviar a op é seguro (idempotente).
      return saveIhubSend({
        ...origin,
        status: "error",
        lessonId: result.lessonId ?? lessonId,
        adminUrl: result.adminUrl,
        title: null,
        message: result.message,
        error: result.didacticsError,
        didactics: result.cues,
        updatedAt: null,
      });
    }
    return saveIhubSend({
      ...origin,
      status: "updated",
      lessonId: result.lessonId ?? lessonId,
      adminUrl: result.adminUrl,
      title: null,
      message: result.message
        || "Cues da lição (rascunho) corrigidas no iHub. Valide e publique no admin.",
      error: null,
      didactics: result.didactics ?? result.cues,
      updatedAt: null,
    });
  } catch (e) {
    const message = String(e);
    saveIhubSend({
      ...IHUB_IDLE, ...origin, status: "error", lessonId,
      error: message, message: null,
    });
    throw new Error(message);
  }
}
