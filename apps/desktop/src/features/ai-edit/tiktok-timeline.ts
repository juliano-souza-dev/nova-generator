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

/**
 * Timeline de UM vídeo TikTok de um único Learning Moment (Juliano,
 * 21/12/2026): gancho (narração + texto) → cena do moment com a caption
 * bilíngue EN/PT original → explicação (narração + expressão em
 * destaque) → fechamento (narração + CTA). O visual durante as
 * narrações é o próprio corte da cena repetido e mudo (mesmo arquivo
 * já baixado, nenhum download novo); o áudio original só toca na cena,
 * nunca por cima da narração. Projeto editável: tudo vira clipe,
 * caption e camada de texto normais do editor TTK.
 */
export type MomentVideoPart = { kind: "hook" | "scene" | "explanation" | "closing";
  startMs: number; endMs: number };

export function buildMomentVideoTimeline(input: {
  /** Asset do vídeo no projeto TTK novo (link/cópia do já baixado). */
  videoAssetId: string;
  /** Corte da cena na mídia de origem (com a folga, como no projeto dos moments). */
  sceneSourceStartMs: number;
  sceneSourceEndMs: number;
  mediaDurationMs?: number | null;
  /** Caption bilíngue original do corte (objeto da timeline de origem). */
  caption: Record<string, unknown> | null;
  /** Início do clipe na timeline de origem, p/ deslocar a caption. */
  sourceClipTimelineStartMs: number;
  hookText: string;
  hookAudio: { assetId: string; durationMs: number };
  expressionText: string;
  explanationAudio: { assetId: string; durationMs: number };
  closingText: string;
  closingAudio: { assetId: string; durationMs: number };
  /** Pausa entre as partes (padrão 300ms). */
  gapMs?: number;
  createId?: () => string;
}): { payload: Record<string, unknown>; parts: MomentVideoPart[]; totalMs: number } {
  const gapMs = Math.max(0, Math.min(2000, Math.round(input.gapMs ?? 300)));
  const createId = input.createId ?? (() => crypto.randomUUID());
  const sceneDur = Math.max(300, input.sceneSourceEndMs - input.sceneSourceStartMs);
  const hookDur = Math.max(300, Math.round(input.hookAudio.durationMs));
  const explDur = Math.max(300, Math.round(input.explanationAudio.durationMs));
  const closingDur = Math.max(300, Math.round(input.closingAudio.durationMs));

  const sceneStart = hookDur + gapMs;
  const sceneEnd = sceneStart + sceneDur;
  const explStart = sceneEnd + gapMs;
  const closingStart = explStart + explDur + gapMs;
  const totalMs = closingStart + closingDur;
  const parts: MomentVideoPart[] = [
    { kind: "hook", startMs: 0, endMs: hookDur },
    { kind: "scene", startMs: sceneStart, endMs: sceneEnd },
    { kind: "explanation", startMs: explStart, endMs: explStart + explDur },
    { kind: "closing", startMs: closingStart, endMs: totalMs },
  ];

  const clips: Record<string, unknown>[] = [];
  // Visual: o corte repetido e mudo sob as narrações; na cena, o clipe
  // inteiro com o áudio original.
  const visual = (timelineStartMs: number, durationMs: number, muted: boolean) => {
    let cursor = timelineStartMs;
    let remaining = durationMs;
    while (remaining > 0) {
      const take = Math.min(remaining, sceneDur);
      clips.push({
        id: createId(), assetId: input.videoAssetId,
        sourceStartMs: input.sceneSourceStartMs,
        sourceEndMs: input.sceneSourceStartMs + take,
        sourceDurationMs: input.mediaDurationMs ?? input.sceneSourceEndMs,
        timelineStartMs: cursor, volume: 100, muted,
        cameraMotion: "none", transitionMs: 0, transitionType: "fade-black",
      });
      cursor += take; remaining -= take;
    }
  };
  visual(0, sceneStart, true);
  visual(sceneStart, sceneDur, false);
  visual(sceneEnd, totalMs - sceneEnd, true);
  // Narrações (áudio) nos seus tempos; nunca sobre a fala da cena.
  const audio = (assetId: string, durationMs: number, timelineStartMs: number) => {
    clips.push({
      id: createId(), assetId, sourceStartMs: 0, sourceEndMs: durationMs,
      sourceDurationMs: durationMs, timelineStartMs, volume: 100, muted: false,
      cameraMotion: "none", transitionMs: 0, transitionType: "fade-black",
    });
  };
  audio(input.hookAudio.assetId, hookDur, 0);
  audio(input.explanationAudio.assetId, explDur, explStart);
  audio(input.closingAudio.assetId, closingDur, closingStart);

  const captions: Record<string, unknown>[] = [];
  if (input.caption) {
    const shift = sceneStart - input.sourceClipTimelineStartMs;
    const startMs = Math.max(sceneStart, Number(input.caption.startMs ?? 0) + shift);
    const endMs = Math.min(sceneEnd, Number(input.caption.endMs ?? 0) + shift);
    captions.push({
      ...input.caption, id: createId(), sourceClipId: undefined,
      startMs, endMs: Math.max(startMs + 300, endMs),
      durationMs: Math.max(300, endMs - startMs),
    });
  }

  const text = (value: string, startMs: number, endMs: number,
    fontSize: number, color: string, accent: string) => ({
    id: createId(), text: value, icon: "", fontFamily: "Arial", fontWeight: 900,
    textAlign: "center", startMs, endMs, durationMs: endMs - startMs,
    preset: "pop", color, accent, fontSize,
    // Safe area útil do TikTok: centro x=43% (4–82%), texto no topo útil.
    x: TIKTOK_CAPTION.x, y: 24, sound: "none", soundId: "", soundVolume: 80,
  });
  const textLayers = [
    text(input.hookText, 0, sceneStart, 64, "#ffffff", "#B8F34A"),
    text(input.expressionText, explStart, closingStart, 72, "#65d6c0", "#65d6c0"),
    text(input.closingText, closingStart, totalMs, 64, "#ffffff", "#B8F34A"),
  ];

  return {
    payload: {
      version: 1, savedAt: Date.now(), clips, groups: [], textLayers, captions,
      motionOrder: [...captions, ...textLayers].map(c => c.id as string),
      imageOverlays: [], motionElements: [], precomps: [], precompInstances: [],
      captionGlobalStyle: null, session: null,
    },
    parts, totalMs,
  };
}
