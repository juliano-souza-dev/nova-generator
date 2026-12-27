/**
 * Formatos de vídeo do editor TTK (27/12/2026).
 *
 * O editor nasceu vertical (TikTok 1080×1920). A aula longa do YouTube
 * reaproveita a MESMA timeline/legendas/cards/Modo IA/export HyperFrames,
 * mudando só o canvas: 1920×1080 (16:9), safe area de TV/desktop e
 * presets de legenda/card legíveis em horizontal. O formato vem do tipo
 * do projeto ("youtube_lesson"); qualquer outro tipo continua vertical,
 * sem mudar nada do comportamento atual.
 */

export type VideoFormatId = "vertical" | "youtube-lesson";

export type VideoFormat = {
  id: VideoFormatId;
  label: string;
  width: number;
  height: number;
  /** Área útil em % do canvas (guia de preview, nunca exporta). */
  safeArea: { left: number; top: number; right: number; bottom: number };
  /** Padrão inicial de legenda do formato. */
  caption: { x: number; y: number; widthPct: number; fontSize: number };
  /** Largura máxima de card de texto em px do canvas. */
  cardMaxWidthPx: number;
};

export const VIDEO_FORMATS: Record<VideoFormatId, VideoFormat> = {
  vertical: {
    id: "vertical",
    label: "Vertical 9:16 (TikTok)",
    width: 1080,
    height: 1920,
    // Mesma área útil do guia TikTok (safe-area.ts).
    safeArea: { left: 3, top: 10, right: 84, bottom: 83 },
    caption: { x: 50, y: 82, widthPct: 90, fontSize: 48 },
    cardMaxWidthPx: 810,
  },
  "youtube-lesson": {
    id: "youtube-lesson",
    label: "YouTube — Aula longa 16:9",
    width: 1920,
    height: 1080,
    // Margem de 5% (title-safe de TV/desktop); legenda mora acima da
    // barra do player, cards não encostam nas bordas.
    safeArea: { left: 5, top: 5, right: 95, bottom: 92 },
    caption: { x: 50, y: 88, widthPct: 86, fontSize: 54 },
    cardMaxWidthPx: 1440,
  },
};

/** Tipo de projeto -> formato. Só "youtube_lesson" é horizontal. */
export function formatForProjectType(projectType?: string | null): VideoFormat {
  return projectType === "youtube_lesson"
    ? VIDEO_FORMATS["youtube-lesson"]
    : VIDEO_FORMATS.vertical;
}

/* ---------------- Capítulos da aula longa ---------------- */

export type LessonChapter = { startMs: number; title: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Normaliza capítulos vindos do Modo IA/UI: aceita startMs ou startSec,
 * ordena por tempo e descarta entradas sem título/tempo válido.
 */
export function normalizeLessonChapters(raw: unknown): LessonChapter[] {
  if (!Array.isArray(raw)) return [];
  const chapters: LessonChapter[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const startMs = typeof item.startMs === "number" && Number.isFinite(item.startMs)
      ? item.startMs
      : typeof item.startSec === "number" && Number.isFinite(item.startSec)
        ? item.startSec * 1000
        : NaN;
    if (!title || !Number.isFinite(startMs) || startMs < 0) continue;
    chapters.push({ startMs: Math.round(startMs), title });
  }
  return chapters.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Regras de capítulo do YouTube: primeiro em 00:00, pelo menos 3
 * capítulos e pelo menos 10s entre um e outro. Devolve os problemas
 * (vazio = válido pra colar na descrição).
 */
export function validateLessonChapters(chapters: LessonChapter[]): string[] {
  const problems: string[] = [];
  if (chapters.length < 3) problems.push("YouTube exige pelo menos 3 capítulos.");
  if (chapters.length && chapters[0].startMs !== 0) {
    problems.push("O primeiro capítulo precisa começar em 00:00.");
  }
  for (let i = 1; i < chapters.length; i++) {
    if (chapters[i].startMs - chapters[i - 1].startMs < 10_000) {
      problems.push(`Capítulo "${chapters[i].title}" está a menos de 10s do anterior.`);
    }
  }
  return problems;
}

function chapterTimestamp(startMs: number): string {
  const totalSec = Math.floor(startMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Texto de capítulos pronto pra descrição do YouTube. */
export function lessonChaptersText(chapters: LessonChapter[]): string {
  return chapters
    .map(chapter => `${chapterTimestamp(chapter.startMs)} ${chapter.title}`)
    .join("\n");
}

/* ---------------- Cards da aula longa ---------------- */

export type LessonBlockKind =
  | "explanation" | "example" | "shadowing" | "practice" | "cta";

export type LessonBlock = {
  kind: LessonBlockKind;
  startMs: number;
  endMs: number;
  text: string;
};

export type LessonCard = {
  id: string;
  text: string;
  startMs: number;
  endMs: number;
  x: number;
  y: number;
  fontSize: number;
  preset: string;
  color: string;
  accent: string;
};

/** Prefixo dos cards da aula: reaplicar substitui só os marcados. */
export const LESSON_CARD_PREFIX = "yt-lesson-";

/**
 * Layout horizontal dos blocos da aula (cena -> pausa/explicação ->
 * exemplo -> shadowing/prática -> CTA), no padrão Learn English With
 * TV Series adaptado: título de capítulo no topo, explicação/exemplo
 * na parte baixa sem cobrir a legenda, prática/CTA no centro.
 */
const BLOCK_LAYOUT: Record<LessonBlockKind, { y: number; fontSize: number; preset: string; prefix?: string }> = {
  explanation: { y: 68, fontSize: 58, preset: "words" },
  example: { y: 70, fontSize: 62, preset: "words", prefix: "Outro contexto: " },
  shadowing: { y: 66, fontSize: 72, preset: "words", prefix: "REPETE COMIGO\n" },
  practice: { y: 50, fontSize: 76, preset: "pop", prefix: "SUA VEZ\n" },
  cta: { y: 50, fontSize: 68, preset: "pop" },
};

export function lessonCards(
  chapters: LessonChapter[],
  blocks: LessonBlock[],
): LessonCard[] {
  const cards: LessonCard[] = chapters.map((chapter, i) => ({
    id: `${LESSON_CARD_PREFIX}chapter-${i}`,
    text: chapter.title,
    startMs: chapter.startMs,
    // Título de capítulo fica 3,5s (ou até o próximo capítulo).
    endMs: Math.min(
      chapter.startMs + 3500,
      chapters[i + 1]?.startMs ?? chapter.startMs + 3500,
    ),
    x: 50, y: 12, fontSize: 64, preset: "slide",
    color: "#ffffff", accent: "#ff8a1e",
  }));
  blocks.forEach((block, i) => {
    const layout = BLOCK_LAYOUT[block.kind];
    cards.push({
      id: `${LESSON_CARD_PREFIX}${block.kind}-${i}`,
      text: (layout.prefix ?? "") + block.text,
      startMs: block.startMs,
      endMs: Math.max(block.startMs + 300, block.endMs),
      x: 50, y: layout.y, fontSize: layout.fontSize, preset: layout.preset,
      color: "#ffffff", accent: "#ff8a1e",
    });
  });
  return cards;
}

/** Normaliza blocos vindos do Modo IA; descarta inválidos. */
export function normalizeLessonBlocks(raw: unknown): LessonBlock[] {
  if (!Array.isArray(raw)) return [];
  const kinds: LessonBlockKind[] = ["explanation", "example", "shadowing", "practice", "cta"];
  const blocks: LessonBlock[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const kind = kinds.find(k => k === item.kind);
    const text = typeof item.text === "string" ? item.text.trim() : "";
    const num = (ms: unknown, sec: unknown) =>
      typeof ms === "number" && Number.isFinite(ms) ? ms
        : typeof sec === "number" && Number.isFinite(sec) ? sec * 1000
          : NaN;
    const startMs = num(item.startMs, item.startSec);
    const endMs = num(item.endMs, item.endSec);
    if (!kind || !text || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    blocks.push({ kind, text, startMs: Math.round(startMs), endMs: Math.round(endMs) });
  }
  return blocks.sort((a, b) => a.startMs - b.startMs);
}
