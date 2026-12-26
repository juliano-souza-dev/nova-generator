/**
 * Timeout nomeado para awaits do caminho de export.
 *
 * Correção 26/12 (v0.4.19): o export do Bora monetizar e do Situations
 * ficava em "Exportando... 0%" para sempre, sem erro e sem processo de
 * render — algum invoke anterior ao enqueue nunca resolvia e a UI não
 * tinha como dizer onde travou. Todo await dessa fase agora tem teto e
 * o erro nomeia a etapa, liberando o usuário em vez de pendurar mudo.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(
            `${label} não respondeu em ${Math.round(timeoutMs / 1000)}s e foi interrompido. ` +
            "Feche e reabra o Nova e tente exportar de novo; se repetir, o problema está nessa etapa.",
          ));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Render enfileirado que não começa: fila bloqueada por render anterior. */
export const QUEUED_STALL_MS = 90_000;

export function isQueuedStalled(status: string, queuedForMs: number): boolean {
  return status === "queued" && queuedForMs > QUEUED_STALL_MS;
}
