/**
 * Projeto TikTok dos Learning Moments, criado quieto em segundo plano
 * ao terminar o envio ao iHub (Juliano, 21/12/2026) — ou pela op manual
 * create_tiktok_project para lessons já enviadas.
 *
 * Reusa o vídeo JÁ BAIXADO no início do projeto de produção (melhor
 * resolução): nenhum download novo, nenhum arquivo por corte. O asset
 * do projeto TTK é um link (hardlink, quando a origem está nos dados
 * do app) para esse mesmo arquivo — no pior caso, UMA cópia do vídeo
 * inteiro; os cortes são só referências de tempo (in/out) sobre ele.
 *
 * Nasce só com cortes + legendas EN/PT simultâneas. Narração NÃO é
 * gerada aqui: o agente apresenta o roteiro ao Juliano e espera a
 * aprovação antes de gerar voz/montar a "aula" (regra dele). O estado
 * publicado traz clipId/captionId e tempos de cada corte para o agente
 * continuar via ops do contexto ttk do projeto criado.
 *
 * Idempotente por projeto de origem: reenvio/duplicata não cria outro
 * projeto TikTok (registro persistido + nome como reserva). `force`
 * na op manual cria um novo de propósito.
 */
import { invoke } from "@tauri-apps/api/core";
import { runTrackedTask } from "../tasks/TaskCenter";
import {
  enrichDidacticsWithCuts, loadStoredDidactics, resolveMomentCuts,
  saveStoredDidactics, type IhubDidactics,
} from "../ihub/didactics";
import { buildTiktokTimeline, tiktokProjectName, type TiktokCutMeta } from "./tiktok-timeline";
import type { AiCue } from "./ops-domains";

type Asset = { id: string; name: string; kind: string; durationMs?: number | null;
  sourceStartMs?: number | null; sourceEndMs?: number | null };
type ProjectRow = { id: string; name: string; project_type: string;
  ttk_project_id?: string | null; media_asset_id?: string | null };
type Translation = { id: string; text: string };

export type TiktokProjectState = {
  status: "idle" | "creating" | "created" | "exists" | "error";
  sourceProjectId: string | null;
  sourceProjectName: string | null;
  lessonId: string | number | null;
  /** Projeto Nova (ttk_media) criado/encontrado. */
  ttkProjectId: string | null;
  /** Id interno do editor TTK (contexto ai-edit ttk / timeline). */
  ttkEditorProjectId: string | null;
  name: string | null;
  cutsCount: number;
  totalMs: number;
  cuts: TiktokCutMeta[];
  /** Narração nunca nasce automática: roteiro → aprovação do Juliano. */
  narration: "awaiting_script_approval";
  message: string | null;
  error: string | null;
  updatedAt: string | null;
};

export const TIKTOK_IDLE: TiktokProjectState = {
  status: "idle", sourceProjectId: null, sourceProjectName: null,
  lessonId: null, ttkProjectId: null, ttkEditorProjectId: null,
  name: null, cutsCount: 0, totalMs: 0, cuts: [],
  narration: "awaiting_script_approval",
  message: null, error: null, updatedAt: null,
};

const LAST_KEY = "nova-tiktok-project-last";
const REGISTRY_KEY = "nova-tiktok-projects";
const EVENT = "nova:tiktok-project";

export type TiktokRegistryEntry = {
  sourceProjectId: string; sourceProjectName: string | null;
  lessonId: string | number | null;
  ttkProjectId: string; ttkEditorProjectId: string | null;
  name: string; cutsCount: number; totalMs: number;
  cuts: TiktokCutMeta[]; createdAt: string;
};

export function loadTiktokRegistry(): TiktokRegistryEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed as TiktokRegistryEntry[] : [];
  } catch { return []; }
}
function saveTiktokRegistry(entries: TiktokRegistryEntry[]) {
  try { localStorage.setItem(REGISTRY_KEY, JSON.stringify(entries)); } catch { /* segue */ }
}

export function loadTiktokProjectState(): TiktokProjectState {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    if (!raw) return { ...TIKTOK_IDLE };
    return { ...TIKTOK_IDLE, ...(JSON.parse(raw) as Partial<TiktokProjectState>) };
  } catch { return { ...TIKTOK_IDLE }; }
}
function saveTiktokProjectState(state: TiktokProjectState): TiktokProjectState {
  const next = { ...state, updatedAt: new Date().toISOString() };
  try { localStorage.setItem(LAST_KEY, JSON.stringify(next)); } catch { /* segue */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  return next;
}
export function subscribeTiktokProject(fn: (s: TiktokProjectState) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<TiktokProjectState>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/* Um por vez: envio automático + op manual simultâneos não duplicam. */
let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export type EnsureTiktokInput = {
  sourceProjectId: string;
  sourceProjectName: string | null;
  assetId?: string | null;
  defaultAssetId?: string | null;
  didactics?: IhubDidactics | null;
  lessonId?: string | number | null;
  /** Título da lesson (nome do projeto TikTok); padrão: nome do projeto. */
  title?: string | null;
  padMs?: number;
  force?: boolean;
};

/**
 * Garante o projeto TikTok da lesson (cria se não existir). Nunca abre
 * tela, nunca baixa vídeo. Erro vira estado `error` com mensagem clara
 * (não lança): o envio ao iHub já concluído não falha por causa disto.
 */
export function ensureTiktokProject(input: EnsureTiktokInput): Promise<TiktokProjectState> {
  return enqueue(() => ensureTiktokProjectInner(input));
}

async function ensureTiktokProjectInner(input: EnsureTiktokInput): Promise<TiktokProjectState> {
  const base: TiktokProjectState = {
    ...TIKTOK_IDLE, status: "creating",
    sourceProjectId: input.sourceProjectId,
    sourceProjectName: input.sourceProjectName,
    lessonId: input.lessonId ?? null,
    message: "Criando projeto TikTok dos Learning Moments em segundo plano…",
  };
  saveTiktokProjectState(base);
  let createdProjectId: string | null = null;
  try {
    const name = tiktokProjectName(input.title ?? input.sourceProjectName ?? "");
    // Idempotência: registro persistido primeiro; nome exato como reserva
    // (registro perdido não duplica projeto).
    if (!input.force) {
      const registered = loadTiktokRegistry()
        .find(e => e.sourceProjectId === input.sourceProjectId);
      if (registered) {
        return saveTiktokProjectState({
          ...base, status: "exists",
          lessonId: input.lessonId ?? registered.lessonId,
          ttkProjectId: registered.ttkProjectId,
          ttkEditorProjectId: registered.ttkEditorProjectId,
          name: registered.name, cutsCount: registered.cutsCount,
          totalMs: registered.totalMs, cuts: registered.cuts,
          message: "Projeto TikTok desta lesson já existe (não duplicado).",
        });
      }
      const projects = await invoke<ProjectRow[]>("list_projects").catch(() => [] as ProjectRow[]);
      const byName = projects.find(p => p.project_type === "ttk_media" && p.name === name);
      if (byName) {
        return saveTiktokProjectState({
          ...base, status: "exists",
          ttkProjectId: byName.id,
          ttkEditorProjectId: byName.ttk_project_id ?? null,
          name: byName.name,
          message: "Projeto TikTok desta lesson já existe (não duplicado).",
        });
      }
    }

    // Mídia de origem: o vídeo já baixado no início do projeto.
    const assets = await invoke<Asset[]>("list_project_media", { projectId: input.sourceProjectId });
    const wanted = input.assetId ?? input.defaultAssetId;
    const asset = (wanted ? assets.find(a => a.id === wanted) : undefined)
      ?? (input.assetId ? undefined : assets.find(a => a.kind === "video") ?? assets[0]);
    if (!asset)
      throw new Error(input.assetId
        ? "Mídia (assetId) não encontrada neste projeto."
        : "Projeto sem mídia: o projeto TikTok reusa o vídeo do projeto de origem.");
    if (asset.kind !== "video")
      throw new Error("A mídia do projeto não é vídeo; sem cortes para o TikTok.");

    const [cues, translations] = await Promise.all([
      invoke<AiCue[]>("load_project_subtitles", { projectId: input.sourceProjectId, assetId: asset.id }),
      invoke<Translation[]>("load_project_translations", { projectId: input.sourceProjectId, assetId: asset.id })
        .catch(() => [] as Translation[]),
    ]);
    if (!cues.length)
      throw new Error("Projeto sem cues: sem tempos de corte para os moments.");

    const stored = input.didactics ?? loadStoredDidactics(input.sourceProjectId, asset.id);
    if (!stored || !stored.moments.length)
      throw new Error("Sem didática guardada neste projeto: autorize os Learning Moments (set_didactics) antes de criar o projeto TikTok.");
    // Tempos exatos resolvidos das cues e persistidos junto à didática.
    const didactics = enrichDidacticsWithCuts(stored, cues);
    saveStoredDidactics(input.sourceProjectId, asset.id, didactics);
    const resolved = resolveMomentCuts(didactics, cues);
    if ("error" in resolved) throw new Error(resolved.error);
    const cutInputs = resolved.cuts.map(cut => {
      const cue = cues[cut.cueOrder - 1];
      return {
        ...cut,
        textEn: cue?.text ?? cut.expression,
        textPt: (cue ? translations.find(t => t.id === cue.id)?.text : undefined) ?? "",
      };
    });
    const withoutPt = cutInputs.filter(c => !c.textPt.trim()).length;

    const result = await runTrackedTask("export", "Criar projeto TikTok dos moments (segundo plano)", async () => {
      const project = await invoke<ProjectRow>("create_project", { name, projectType: "ttk_media" });
      createdProjectId = project.id;
      if (!project.ttk_project_id)
        throw new Error("Projeto TikTok nasceu sem editor vinculado.");
      // Mesmo arquivo já baixado: link (hardlink) ou uma cópia única.
      const sourcePath = await invoke<string>("open_project_media",
        { projectId: input.sourceProjectId, assetId: asset.id });
      const imported = await invoke<{ id: string }[]>("import_media_files",
        { projectId: project.ttk_project_id, paths: [sourcePath] });
      const ttkAsset = imported[0];
      if (!ttkAsset) throw new Error("Não foi possível vincular o vídeo ao projeto TikTok.");
      const { payload, cuts, totalMs } = buildTiktokTimeline({
        ttkAssetId: ttkAsset.id,
        cuts: cutInputs,
        mediaDurationMs: asset.durationMs
          ?? (asset.sourceStartMs != null && asset.sourceEndMs != null
            ? asset.sourceEndMs - asset.sourceStartMs : null),
        padMs: input.padMs,
      });
      await invoke("save_ttk_timeline",
        { projectId: project.ttk_project_id, payload: JSON.stringify(payload) });
      return { project, cuts, totalMs };
    });

    const entry: TiktokRegistryEntry = {
      sourceProjectId: input.sourceProjectId,
      sourceProjectName: input.sourceProjectName,
      lessonId: input.lessonId ?? null,
      ttkProjectId: result.project.id,
      ttkEditorProjectId: result.project.ttk_project_id ?? null,
      name, cutsCount: result.cuts.length, totalMs: result.totalMs,
      cuts: result.cuts, createdAt: new Date().toISOString(),
    };
    saveTiktokRegistry([
      ...loadTiktokRegistry().filter(e => e.sourceProjectId !== input.sourceProjectId),
      entry,
    ]);
    return saveTiktokProjectState({
      ...base, status: "created",
      ttkProjectId: entry.ttkProjectId,
      ttkEditorProjectId: entry.ttkEditorProjectId,
      name, cutsCount: entry.cutsCount, totalMs: entry.totalMs, cuts: entry.cuts,
      message: `Projeto TikTok "${name}" criado com ${entry.cutsCount} corte(s) e legendas EN/PT`
        + (withoutPt ? ` (${withoutPt} sem tradução PT da cue)` : "")
        + ". Narração aguarda o roteiro aprovado pelo Juliano.",
    });
  } catch (e) {
    // Não deixa projeto TikTok vazio/órfão para trás.
    if (createdProjectId)
      await invoke("delete_project", { id: createdProjectId }).catch(() => undefined);
    return saveTiktokProjectState({
      ...base, status: "error", message: null, error: String(e),
    });
  }
}
