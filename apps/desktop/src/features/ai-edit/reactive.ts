/**
 * Nova reativo (Juliano, 23/12/2026): cada ação do Modo IA reflete na
 * interface em tempo real, sem F5. Quem aplica ops (tela ou serviço de
 * fundo) emite atividade neste barramento; telas abertas assinam e
 * recarregam só o que a ação tocou.
 */
export type AiActivityPhase = "applying" | "applied" | "error";
export interface AiActivity {
  context: string;
  contextId: string | null;
  phase: AiActivityPhase;
  applied?: number;
  errors?: string[];
  at: number;
}

const EVENT = "nova:ai-activity";

export function emitAiActivity(activity: Omit<AiActivity, "at">): void {
  try {
    window.dispatchEvent(new CustomEvent<AiActivity>(EVENT, {
      detail: { ...activity, at: Date.now() },
    }));
  } catch { /* sem window (testes): segue */ }
}

export function subscribeAiActivity(fn: (activity: AiActivity) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AiActivity>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** Contextos cuja ação muda mídia/projeto visível na tela do projeto. */
export function activityTouchesProject(activity: AiActivity, projectId: string): boolean {
  if (activity.phase !== "applied") return false;
  if (activity.context === "projects") return true;
  if (activity.context === "media") return activity.contextId === projectId;
  if (activity.context === "cues") return (activity.contextId ?? "").startsWith(`${projectId}-`);
  if (activity.context === "ttk") return activity.contextId === projectId;
  return false;
}
