// Template "Porcentagem sem conta" — storyboard parametrizado (Fase 1 Gravitu→Nova).
// Mesmas 6 cenas/tempos do v3 aprovado; números vêm das variáveis.
import storyboardJson from "./storyboard.json";

export type PercentVars = { percent: number; base1: number; base2: number };
export const DEFAULT_VARS: PercentVars = { percent: 30, base1: 250, base2: 340 };
export const DURATION = 60;
export const CHAPTERS = storyboardJson.chapters as { id: string; start: number; end: number; title: string }[];
export const CAMERA = storyboardJson.camera;

export const fmt = (n: number) =>
  Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace(".", ",");

export function derived(v: PercentVars) {
  const percent = Math.max(10, Math.min(90, Math.round(v.percent / 10) * 10));
  const pieces = percent / 10;
  const tenth1 = v.base1 / 10;
  const tenth2 = v.base2 / 10;
  return { percent, pieces, tenth1, tenth2, result1: tenth1 * pieces, result2: tenth2 * pieces };
}

type Caption = { start: number; end: number; text: string; emphasis?: boolean };
export function captionsFor(v: PercentVars): Caption[] {
  const d = derived(v);
  const pieceWord = d.pieces === 1 ? "UM PEDAÇO" : d.pieces === 2 ? "DOIS PEDAÇOS" : d.pieces === 3 ? "TRÊS PEDAÇOS" : `${d.pieces} PEDAÇOS`;
  return [
    { start: 0.4, end: 2.9, text: "PORCENTAGEM", emphasis: true },
    { start: 3.0, end: 5.6, text: "PARTES DE CEM" },
    { start: 5.7, end: 9.8, text: `${d.percent} DE 100`, emphasis: true },
    { start: 10.4, end: 14.2, text: "E AGORA?", emphasis: true },
    { start: 14.3, end: 17.8, text: "SEM CONTA" },
    { start: 18.4, end: 21.0, text: "PASSO 1", emphasis: true },
    { start: 21.1, end: 24.6, text: "CADA DÉCIMO" },
    { start: 24.7, end: 27.4, text: "DIVIDA POR 10" },
    { start: 27.5, end: 29.8, text: `= ${fmt(d.tenth1)}`, emphasis: true },
    { start: 30.4, end: 32.8, text: "PASSO 2", emphasis: true },
    { start: 32.9, end: 36.4, text: pieceWord },
    { start: 36.5, end: 39.8, text: `= ${fmt(d.result1)}`, emphasis: true },
    { start: 40.4, end: 43.4, text: "QUALQUER NÚMERO", emphasis: true },
    { start: 43.5, end: 46.4, text: "DIVIDA POR 10" },
    { start: 46.5, end: 49.8, text: `= ${fmt(d.result2)}`, emphasis: true },
    { start: 50.4, end: 53.6, text: "ACHE 10%" },
    { start: 53.7, end: 57.2, text: `MULTIPLICA POR ${d.pieces}` },
    { start: 57.3, end: 59.9, text: "SALVA AÍ", emphasis: true },
  ];
}
export function captionAt(t: number, v: PercentVars) {
  return captionsFor(v).find((c) => t >= c.start && t < c.end) || null;
}

/** Equação da faixa superior, HTML simples (b = amarelo, .ok = verde). */
export function equationAt(t: number, v: PercentVars): string {
  const d = derived(v);
  if (t < 5.7) return "% = partes de <b>100</b>";
  if (t < 10) {
    const n = Math.max(0, Math.min(d.percent, Math.floor(((t - 5.8) / 3.4) * d.percent)));
    return `<b>${n}</b> de 100 = <span class="ok">${d.percent}%</span>`;
  }
  if (t < 18) return `${d.percent}% de ${fmt(v.base1)} = <b>?</b>`;
  if (t < 24.7) return "PASSO 1 — ache <b>10%</b>";
  if (t < 30) return `${fmt(v.base1)} ÷ 10 = <span class="ok">${fmt(d.tenth1)}</span>`;
  if (t < 36.5) return "PASSO 2 — <b>multiplique</b>";
  if (t < 40) return `${fmt(d.tenth1)} × ${d.pieces} = <span class="ok">${fmt(d.result1)}</span>`;
  if (t < 43.5) return `${d.percent}% de ${fmt(v.base2)} = <b>?</b>`;
  if (t < 46.5) return `${fmt(v.base2)} ÷ 10 = <span class="ok">${fmt(d.tenth2)}</span>`;
  if (t < 50) return `${fmt(d.tenth2)} × ${d.pieces} = <span class="ok">${fmt(d.result2)}</span>`;
  return "";
}
