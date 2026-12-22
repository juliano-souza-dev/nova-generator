/**
 * Timeline do projeto TikTok dos Learning Moments (Juliano, 21/12/2026):
 * um corte por moment, TODOS referenciando o mesmo vídeo já baixado no
 * início do projeto de produção (in/out por corte — nenhum download
 * novo, nenhum arquivo por corte), com legenda EN + tradução PT
 * simultâneas (caption bilíngue do TTK) dentro da safe area do TikTok.
 *
 * Só os cortes + legendas nascem aqui. A narração da "aula" do TikTok é
 * etapa posterior do agente, com o roteiro aprovado pelo Juliano antes
 * de gerar qualquer voz — por isso cada corte devolve clipId/captionId
 * e os tempos na timeline, para o agente continuar via ops do TTK.
 *
 * Módulo puro (sem Tauri) para ser testável em Node.
 */
import type { ResolvedMomentCut } from "../ihub/didactics";

/** Folga padrão de cada corte (não corta o começo/fim da fala). */
export const TIKTOK_CUT_PAD_MS = 300;
/** Safe area útil do TikTok: x 4–82%, y 15–78% (safe-area.ts do TTK). */
export const TIKTOK_CAPTION = {
  /** Centro do retângulo útil em x: (4+82)/2. */
  x: 43,
  /** Dentro do útil (≤78) e abaixo do centro da ação. */
  y: 68,
  /** Largura % do canvas: 43±38 = 5–81, dentro de 4–82. */
  width: 76,
  fontSize: 44,
} as const;

export type TiktokCutInput = ResolvedMomentCut & {
  textEn: string;
  textPt: string;
};

export type TiktokCutMeta = {
  index: number;
  cueOrder: number;
  cueId: string | null;
  expression: string;
  meaningPt: string;
  clipId: string;
  captionId: string;
  /** In/out exatos do moment na mídia de origem (sem folga). */
  sourceStartMs: number;
  sourceEndMs: number;
  /** In/out do clip na mídia (com folga, clampado à duração). */
  clipSourceStartMs: number;
  clipSourceEndMs: number;
  timelineStartMs: number;
  timelineEndMs: number;
  textEn: string;
  textPt: string;
};

/**
 * Monta o payload da timeline TTK (mesma forma de
 * ttk/legacy/features/timeline/persistence.ts, version 1) com os cortes
 * em sequência (contíguos, na ordem dos moments) e uma caption bilíngue
 * por corte, sincronizada ao trecho da fala dentro do clip.
 * O canvas do projeto TTK já nasce 1080×1920 (9:16); o export enquadra
 * o clip preenchendo o canvas com corte central (comportamento atual
 * do TTK para qualquer clip).
 */
export function buildTiktokTimeline(input: {
  /** Asset do vídeo no projeto TTK (link/cópia única do vídeo de origem). */
  ttkAssetId: string;
  cuts: TiktokCutInput[];
  /** Duração da mídia de origem, para clamp da folga no fim. */
  mediaDurationMs?: number | null;
  padMs?: number;
  createId?: () => string;
}): { payload: Record<string, unknown>; cuts: TiktokCutMeta[]; totalMs: number } {
  const padMs = Math.max(0, Math.min(2000, Math.round(input.padMs ?? TIKTOK_CUT_PAD_MS)));
  const createId = input.createId ?? (() => crypto.randomUUID());
  const durationMs = input.mediaDurationMs && input.mediaDurationMs > 0
    ? input.mediaDurationMs : null;

  const clips: Record<string, unknown>[] = [];
  const captions: Record<string, unknown>[] = [];
  const cuts: TiktokCutMeta[] = [];
  let cursor = 0;

  input.cuts.forEach((cut, index) => {
    const clipSourceStartMs = Math.max(0, cut.startMs - padMs);
    const clipSourceEndMs = Math.max(
      clipSourceStartMs + 300,
      durationMs ? Math.min(durationMs, cut.endMs + padMs) : cut.endMs + padMs,
    );
    const clipDurationMs = clipSourceEndMs - clipSourceStartMs;
    const timelineStartMs = cursor;
    const timelineEndMs = cursor + clipDurationMs;
    cursor = timelineEndMs;

    const clipId = createId();
    const captionId = createId();
    clips.push({
      id: clipId,
      assetId: input.ttkAssetId,
      sourceStartMs: clipSourceStartMs,
      sourceEndMs: clipSourceEndMs,
      sourceDurationMs: durationMs ?? clipSourceEndMs,
      timelineStartMs,
      volume: 100,
      muted: false,
      cameraMotion: "none",
      transitionMs: 0,
      transitionType: "fade-black",
    });
    // Legenda sincronizada à fala (sem a folga): EN + PT simultâneas.
    const captionStartMs = timelineStartMs + (cut.startMs - clipSourceStartMs);
    const captionEndMs = Math.min(timelineEndMs, captionStartMs + (cut.endMs - cut.startMs));
    const textPt = cut.textPt.trim();
    captions.push({
      id: captionId,
      sourceClipId: clipId,
      captionSourceCueId: cut.cueId ?? undefined,
      isCaption: true,
      captionMode: textPt ? "bilingual" : "source",
      captionEnglish: cut.textEn,
      captionSourceLanguage: "en",
      captionTranslationLanguage: textPt ? "pt-BR" : "",
      captionTranslation: textPt,
      captionWords: [],
      captionBackgroundColor: "#000000",
      captionBackgroundOpacity: 0.76,
      captionWidth: TIKTOK_CAPTION.width,
      captionPaddingEm: 0.32,
      text: cut.textEn,
      icon: "",
      fontFamily: "Arial",
      fontWeight: 900,
      textAlign: "center",
      startMs: captionStartMs,
      endMs: Math.max(captionStartMs + 300, captionEndMs),
      durationMs: Math.max(300, captionEndMs - captionStartMs),
      preset: "pop",
      color: "#ffffff",
      accent: "#65d6c0",
      fontSize: TIKTOK_CAPTION.fontSize,
      x: TIKTOK_CAPTION.x,
      y: TIKTOK_CAPTION.y,
      sound: "none",
      soundId: "",
      soundVolume: 80,
    });
    cuts.push({
      index, cueOrder: cut.cueOrder, cueId: cut.cueId,
      expression: cut.expression, meaningPt: cut.meaningPt,
      clipId, captionId,
      sourceStartMs: cut.startMs, sourceEndMs: cut.endMs,
      clipSourceStartMs, clipSourceEndMs,
      timelineStartMs, timelineEndMs,
      textEn: cut.textEn, textPt,
    });
  });

  return {
    payload: {
      version: 1,
      savedAt: Date.now(),
      clips,
      groups: [],
      textLayers: [],
      captions,
      motionOrder: captions.map(c => c.id as string),
      imageOverlays: [],
      motionElements: [],
      precomps: [],
      precompInstances: [],
      captionGlobalStyle: null,
      session: null,
    },
    cuts,
    totalMs: cursor,
  };
}

/** Nome identificável do projeto TikTok (teto de 80 do create_project). */
export function tiktokProjectName(title: string): string {
  return `TikTok — ${title.trim() || "Learning Moments"}`.slice(0, 80);
}
