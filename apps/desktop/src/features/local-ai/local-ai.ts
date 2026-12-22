/**
 * IA local do Nova — APOSENTADA (22/12/2026, decisão do Juliano).
 *
 * O Qwen3 4B em CPU era lento demais pro uso real ("a economia não se
 * paga"): a produção voltou 100% pro Jokeborg direto, sem rascunho local.
 * Restou só a limpeza: status do que ainda ocupa disco (~2,5 GB de
 * modelo + motor) e o apagar confirmado. Ops antigas de download/carga/
 * tarefa respondem erro claro de aposentadoria (ops-domains.ts).
 */
import { invoke } from "@tauri-apps/api/core";

export type LocalAiStatus = {
  retired: true;
  model_name: string;
  model_bytes: number;
  model_on_disk_bytes: number;
  runtime_on_disk_bytes: number;
  total_on_disk_bytes: number;
  installed: boolean;
};

export async function fetchLocalAiStatus(): Promise<LocalAiStatus | null> {
  try { return await invoke<LocalAiStatus>("local_ai_status"); } catch { return null; }
}

/** Apaga modelo + motor antigos e devolve o status já limpo. */
export async function deleteLocalAi(): Promise<LocalAiStatus> {
  return invoke<LocalAiStatus>("local_ai_delete");
}
