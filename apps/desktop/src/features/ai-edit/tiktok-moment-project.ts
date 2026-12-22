/**
 * Vídeo TikTok de UM Learning Moment como projeto TTK editável
 * (Juliano, 21/12/2026): depois do roteiro aprovado, o agente monta
 * gancho + cena (caption bilíngue EN/PT original) + narração +
 * fechamento num projeto de vídeo próprio e — pedido expresso dele —
 * o projeto ABRE no editor TikTok para ele validar lá mesmo.
 *
 * Reusa o vídeo já baixado (asset do projeto TikTok dos moments, via
 * hardlink/cópia única na importação); nenhum download novo. As
 * narrações chegam como arquivos de áudio já gerados (paths absolutos
 * no PC) e são importadas para a biblioteca do projeto novo.
 */
import { invoke } from "@tauri-apps/api/core";
import { runTrackedTask } from "../tasks/TaskCenter";
import { buildMomentVideoTimeline, type MomentVideoPart } from "./tiktok-timeline";

type Asset = { id: string; name: string; originalName?: string; kind: string;
  durationMs?: number | null };
type ProjectRow = { id: string; name: string; project_type: string;
  ttk_project_id?: string | null };
type RawClip = { id: string; assetId: string; sourceStartMs: number;
  sourceEndMs: number; sourceDurationMs?: number; timelineStartMs: number };

export type TiktokMomentProjectState = {
  status: "idle" | "building" | "created" | "error";
  name: string | null;
  ttkProjectId: string | null;
  ttkEditorProjectId: string | null;
  sourceTtkEditorProjectId: string | null;
  cutIndex: number | null;
  clipId: string | null;
  totalMs: number;
  parts: MomentVideoPart[];
  opened: boolean;
  message: string | null;
  error: string | null;
  updatedAt: string | null;
};

export const TIKTOK_MOMENT_IDLE: TiktokMomentProjectState = {
  status: "idle", name: null, ttkProjectId: null, ttkEditorProjectId: null,
  sourceTtkEditorProjectId: null, cutIndex: null, clipId: null,
  totalMs: 0, parts: [], opened: false, message: null, error: null,
  updatedAt: null,
};

const LAST_KEY = "nova-tiktok-moment-project-last";
const EVENT = "nova:tiktok-moment-project";

export function loadTiktokMomentProjectState(): TiktokMomentProjectState {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    if (!raw) return { ...TIKTOK_MOMENT_IDLE };
    return { ...TIKTOK_MOMENT_IDLE, ...(JSON.parse(raw) as Partial<TiktokMomentProjectState>) };
  } catch { return { ...TIKTOK_MOMENT_IDLE }; }
}
function saveState(state: TiktokMomentProjectState): TiktokMomentProjectState {
  const next = { ...state, updatedAt: new Date().toISOString() };
  try { localStorage.setItem(LAST_KEY, JSON.stringify(next)); } catch { /* segue */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  return next;
}
export function subscribeTiktokMomentProject(
  fn: (s: TiktokMomentProjectState) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<TiktokMomentProjectState>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export type BuildMomentInput = {
  /** Editor TTK de origem: o projeto TikTok dos moments da lesson. */
  sourceTtkEditorProjectId: string;
  cutIndex?: number | null;
  clipId?: string | null;
  name?: string | null;
  hookText: string;
  hookAudioPath: string;
  expressionText: string;
  explanationAudioPath: string;
  closingText: string;
  closingAudioPath: string;
  gapMs?: number | null;
  /** Abrir no editor ao terminar (pedido do Juliano p/ validar lá). */
  open?: boolean;
};

const baseName = (path: string) => path.split(/[\\/]/).pop()?.toLowerCase() ?? "";

/**
 * Monta o projeto editável do moment. Não lança: erro vira estado
 * `error` com motivo claro e projeto vazio criado no caminho é
 * removido (sem órfão). Quem abre a tela é o App, ao ver `created`
 * com `opened` — aqui nenhum foco é roubado por conta própria.
 */
export function buildTiktokMomentProject(
  input: BuildMomentInput): Promise<TiktokMomentProjectState> {
  return enqueue(() => buildInner(input));
}

async function buildInner(input: BuildMomentInput): Promise<TiktokMomentProjectState> {
  const name = (input.name?.trim()
    || `TikTok — ${input.expressionText.trim()}`).slice(0, 80);
  const base: TiktokMomentProjectState = {
    ...TIKTOK_MOMENT_IDLE, status: "building", name,
    sourceTtkEditorProjectId: input.sourceTtkEditorProjectId,
    cutIndex: input.cutIndex ?? null, clipId: input.clipId ?? null,
    opened: input.open !== false,
    message: "Montando o vídeo do moment em segundo plano…",
  };
  saveState(base);
  let createdProjectId: string | null = null;
  try {
    const raw = await invoke<string | null>("load_ttk_timeline",
      { projectId: input.sourceTtkEditorProjectId });
    if (!raw)
      throw new Error("Projeto TikTok de origem sem timeline: crie-o antes (create_tiktok_project).");
    const timeline = JSON.parse(raw) as {
      clips?: RawClip[]; captions?: Record<string, unknown>[] };
    const clips = [...(timeline.clips ?? [])]
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    if (!clips.length)
      throw new Error("Timeline de origem sem cortes.");
    const clip = input.clipId
      ? clips.find(c => c.id === input.clipId)
      : clips[input.cutIndex ?? -1];
    if (!clip)
      throw new Error(input.clipId
        ? "clipId não encontrado na timeline de origem."
        : `cutIndex fora da faixa (0–${clips.length - 1}).`);
    const caption = (timeline.captions ?? [])
      .find(c => c.sourceClipId === clip.id) ?? null;

    const result = await runTrackedTask("export",
      "Montar vídeo TikTok do moment (segundo plano)", async () => {
        const videoPath = await invoke<string>("get_project_asset_path",
          { projectId: input.sourceTtkEditorProjectId, assetId: clip.assetId });
        const project = await invoke<ProjectRow>("create_project",
          { name, projectType: "ttk_media" });
        createdProjectId = project.id;
        if (!project.ttk_project_id)
          throw new Error("Projeto do moment nasceu sem editor vinculado.");
        const editorId = project.ttk_project_id;
        // Mesmo vídeo já baixado (hardlink/cópia única) + narrações.
        const imported = await invoke<Asset[]>("import_media_files", {
          projectId: editorId,
          paths: [videoPath, input.hookAudioPath,
            input.explanationAudioPath, input.closingAudioPath],
        });
        const byPath = (path: string) => imported.find(a =>
          (a.originalName ?? a.name).toLowerCase() === baseName(path));
        const video = imported.find(a => a.kind === "video");
        const hook = byPath(input.hookAudioPath);
        const explanation = byPath(input.explanationAudioPath);
        const closing = byPath(input.closingAudioPath);
        if (!video || !hook || !explanation || !closing)
          throw new Error("Não foi possível importar o vídeo/narrações para o projeto do moment.");
        const dur = (a: Asset, label: string) => {
          if (!a.durationMs || a.durationMs <= 0)
            throw new Error(`Narração (${label}) sem duração conhecida: gere o áudio de novo.`);
          return a.durationMs;
        };
        const { payload, parts, totalMs } = buildMomentVideoTimeline({
          videoAssetId: video.id,
          sceneSourceStartMs: clip.sourceStartMs,
          sceneSourceEndMs: clip.sourceEndMs,
          mediaDurationMs: clip.sourceDurationMs ?? null,
          caption,
          sourceClipTimelineStartMs: clip.timelineStartMs,
          hookText: input.hookText,
          hookAudio: { assetId: hook.id, durationMs: dur(hook, "gancho") },
          expressionText: input.expressionText,
          explanationAudio: { assetId: explanation.id, durationMs: dur(explanation, "explicação") },
          closingText: input.closingText,
          closingAudio: { assetId: closing.id, durationMs: dur(closing, "fechamento") },
          gapMs: input.gapMs ?? undefined,
        });
        await invoke("save_ttk_timeline",
          { projectId: editorId, payload: JSON.stringify(payload) });
        return { project, editorId, parts, totalMs };
      });

    return saveState({
      ...base, status: "created",
      ttkProjectId: result.project.id,
      ttkEditorProjectId: result.editorId,
      clipId: clip.id,
      totalMs: result.totalMs, parts: result.parts,
      message: `Projeto "${name}" montado (${Math.round(result.totalMs / 100) / 10}s): `
        + "gancho → cena com legendas EN/PT → explicação → fechamento. "
        + (base.opened ? "Abrindo no editor para validar." : "Pronto para abrir no editor."),
    });
  } catch (e) {
    if (createdProjectId)
      await invoke("delete_project", { id: createdProjectId }).catch(() => undefined);
    return saveState({ ...base, status: "error", message: null, error: String(e) });
  }
}
