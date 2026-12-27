/**
 * Testes Node do formato de vídeo / aula longa. Rodar da raiz do repo:
 *   node_modules/.bin/esbuild apps/desktop/src/features/ttk/legacy/features/video-format.test.ts \
 *     --bundle --platform=node --format=esm --outfile=/tmp/video-format-test.mjs && node /tmp/video-format-test.mjs
 */
import assert from "node:assert/strict";
import {
  VIDEO_FORMATS, formatForProjectType, lessonCards, lessonChaptersText,
  normalizeLessonBlocks, normalizeLessonChapters, validateLessonChapters,
} from "./video-format";

// Formato vem do tipo do projeto; o resto continua vertical.
assert.equal(formatForProjectType("youtube_lesson").width, 1920);
assert.equal(formatForProjectType("youtube_lesson").height, 1080);
assert.equal(formatForProjectType("ttk_media").width, 1080);
assert.equal(formatForProjectType("novelinha").height, 1920);
assert.equal(formatForProjectType(undefined).id, "vertical");
assert.equal(VIDEO_FORMATS["youtube-lesson"].caption.y, 88);

// Capítulos: normaliza startSec, ordena, descarta inválidos.
const chapters = normalizeLessonChapters([
  { startSec: 95, title: "Vocabulário" },
  { startMs: 0, title: "Intro" },
  { startMs: 42000, title: "A cena" },
  { startMs: -5, title: "inválido" },
  { title: "sem tempo" },
  "lixo",
]);
assert.deepEqual(chapters.map(c => c.title), ["Intro", "A cena", "Vocabulário"]);
assert.equal(lessonChaptersText(chapters), "00:00 Intro\n00:42 A cena\n01:35 Vocabulário");
assert.deepEqual(validateLessonChapters(chapters), []);

// Regras do YouTube: 3+, primeiro em 00:00, 10s entre capítulos.
assert.ok(validateLessonChapters(chapters.slice(0, 2)).length > 0);
assert.ok(validateLessonChapters([
  { startMs: 5000, title: "A" }, { startMs: 20000, title: "B" }, { startMs: 40000, title: "C" },
]).some(p => p.includes("00:00")));
assert.ok(validateLessonChapters([
  { startMs: 0, title: "A" }, { startMs: 5000, title: "B" }, { startMs: 40000, title: "C" },
]).some(p => p.includes("10s")));
// Aula de mais de 1h usa h:mm:ss.
assert.equal(lessonChaptersText([{ startMs: 3723000, title: "Final" }]), "1:02:03 Final");

// Blocos + cards horizontais marcados p/ reaplicação.
const blocks = normalizeLessonBlocks([
  { kind: "shadowing", startSec: 120, endSec: 128, text: "much obliged" },
  { kind: "explanation", startMs: 100000, endMs: 115000, text: "forma formal de thank you" },
  { kind: "banana", startMs: 0, endMs: 1000, text: "x" },
  { kind: "cta", startMs: 200000, endMs: 190000, text: "invertido" },
]);
assert.deepEqual(blocks.map(b => b.kind), ["explanation", "shadowing"]);
const cards = lessonCards(chapters, blocks);
assert.ok(cards.every(c => c.id.startsWith("yt-lesson-")));
assert.equal(cards[0].y, 12); // título de capítulo no topo
assert.ok(cards.find(c => c.id.includes("shadowing"))!.text.startsWith("REPETE COMIGO"));
assert.ok(cards.every(c => c.endMs > c.startMs));

console.log("video-format: ok");
