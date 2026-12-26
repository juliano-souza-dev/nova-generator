/**
 * Painel de estilos do editor (equivalente ao fluxo demonstrado no
 * reel do Pedro Souza, 25/12/2026): escolher estilo -> identidade
 * (cores/@/CTA/velocidade/karaokê) -> criar. O pacote gerado é só
 * MotionElements comuns da timeline: preview, HyperFrames e export
 * TTK enxergam exatamente os mesmos elementos (preview = export).
 * Reaplicar substitui apenas elementos com `editorPanelStyleId`,
 * nunca o trabalho manual do Juliano.
 */
import { createMotionElement } from "./elements";
import type { MotionElement, MotionElementKind } from "./elements";
import { defaultBackground } from "./backgrounds";
import { IHUB_TOKENS, SAFE_CENTER_X } from "./safe-area";

export type EditorPanelStyleId =
  | "reels-premium" | "motion-2d" | "tela-dividida"
  | "legenda-elementos" | "referencia";

export type EditorPanelSpeed = "calma" | "normal" | "rapida";

export interface EditorPanelIdentity {
  handle: string;
  cta: string;
  primary: string;
  accent: string;
  background: string;
  speed: EditorPanelSpeed;
  karaoke: boolean;
  reference: string;
}

export const DEFAULT_EDITOR_PANEL_IDENTITY: EditorPanelIdentity = {
  handle: "@ihub_english",
  cta: "Salva esse vídeo e segue pra mais",
  primary: "#ffffff",
  accent: IHUB_TOKENS.orange,
  background: IHUB_TOKENS.navy,
  speed: "normal",
  karaoke: true,
  reference: "",
};

export const EDITOR_PANEL_STYLES: Array<{
  id: EditorPanelStyleId; label: string; hint: string;
}> = [
  { id: "reels-premium", label: "Reels Premium", hint: "Fundo vivo, título forte, @ e CTA" },
  { id: "motion-2d", label: "Motion 2D", hint: "Cards animados em sequência" },
  { id: "tela-dividida", label: "Tela dividida", hint: "Cena em cima, explicação embaixo" },
  { id: "legenda-elementos", label: "Legenda + elementos", hint: "Karaokê protagonista, selos discretos" },
  { id: "referencia", label: "A partir de referência", hint: "Estrutura guiada pela sua descrição" },
];

const HEX = /^#[0-9a-f]{6}$/i;
function color(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : fallback;
}

export function normalizeEditorPanelIdentity(raw: unknown): EditorPanelIdentity {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_EDITOR_PANEL_IDENTITY;
  const handle = typeof r.handle === "string" && r.handle.trim()
    ? (r.handle.trim().startsWith("@") ? r.handle.trim() : "@" + r.handle.trim()).slice(0, 40)
    : d.handle;
  return {
    handle,
    cta: typeof r.cta === "string" && r.cta.trim() ? r.cta.trim().slice(0, 90) : d.cta,
    primary: color(r.primary, d.primary),
    accent: color(r.accent, d.accent),
    background: color(r.background, d.background),
    speed: r.speed === "calma" || r.speed === "rapida" ? r.speed : "normal",
    karaoke: r.karaoke !== false,
    reference: typeof r.reference === "string" ? r.reference.trim().slice(0, 240) : "",
  };
}

export function editorPanelEntranceMs(speed: EditorPanelSpeed): number {
  return speed === "calma" ? 750 : speed === "rapida" ? 260 : 450;
}

/** Patch do estilo global de legenda ao aplicar o painel. */
export function editorPanelCaptionStyle(identity: EditorPanelIdentity) {
  return {
    color: identity.primary,
    accent: identity.accent,
    captionBackgroundColor: identity.background,
    captionBackgroundOpacity: 0.88,
    captionMode: identity.karaoke ? "karaoke" as const : "bilingual" as const,
    x: SAFE_CENTER_X,
    y: 74,
    captionWidth: 75,
  };
}

interface Opts {
  y?: number; width?: number; height?: number; fontSize?: number;
  color?: string; accentColor?: string; backgroundColor?: string;
  entrance?: MotionElement["entrance"]; glow?: boolean;
}

function el(
  styleId: EditorPanelStyleId, identity: EditorPanelIdentity,
  kind: MotionElementKind, startMs: number, endMs: number, text: string,
  opts: Opts = {},
): MotionElement {
  return {
    ...createMotionElement(kind, startMs, Math.max(endMs, 1000)),
    editorPanelStyleId: styleId,
    text,
    startMs: Math.max(0, Math.round(startMs)),
    endMs: Math.max(Math.round(startMs) + 300, Math.round(endMs)),
    x: SAFE_CENTER_X,
    y: opts.y ?? 50,
    width: Math.min(810, opts.width ?? 810),
    height: opts.height ?? 200,
    fontSize: opts.fontSize ?? 56,
    color: opts.color ?? identity.primary,
    accentColor: opts.accentColor ?? identity.accent,
    backgroundColor: opts.backgroundColor ?? identity.background,
    entrance: opts.entrance ?? "pop",
    entranceDurationMs: editorPanelEntranceMs(identity.speed),
    glowEnabled: !!opts.glow,
    glowColor: identity.accent,
  };
}

function chrome(
  styleId: EditorPanelStyleId, id: EditorPanelIdentity, total: number,
): MotionElement[] {
  const ctaStart = Math.max(0, total - Math.min(4000, total * 0.22));
  return [
    el(styleId, id, "lower-third", 0, total, id.handle, {
      y: 13, width: 520, height: 84, fontSize: 40, entrance: "fade",
    }),
    el(styleId, id, "progress-bar", 0, total, "", {
      height: 14, color: id.accent, entrance: "none",
    }),
    el(styleId, id, "title", ctaStart, total, id.cta, {
      y: 34, height: 260, fontSize: 64, entrance: "slide-up", glow: true,
    }),
  ];
}

function background(
  styleId: EditorPanelStyleId, id: EditorPanelIdentity, total: number,
  variant: "three-particles" | "gradient" | "grid",
): MotionElement {
  return {
    ...el(styleId, id, "background", 0, total, "Fundo do estilo", { entrance: "none" }),
    width: 1080, height: 1920,
    background: {
      ...defaultBackground(variant),
      baseColor: id.background, baseOpacity: 0,
      particleColor: id.accent,
      gradientColors: [id.background, IHUB_TOKENS.panel, id.accent],
    },
  };
}

export function createEditorPanelElements(
  styleId: EditorPanelStyleId, totalMs: number,
  rawIdentity: Partial<EditorPanelIdentity> = {},
): MotionElement[] {
  const id = normalizeEditorPanelIdentity({ ...DEFAULT_EDITOR_PANEL_IDENTITY, ...rawIdentity });
  const total = Math.max(4000, Math.round(totalMs) || 30000);
  const seg = total / 4;
  const body: MotionElement[] = [];
  switch (styleId) {
    case "reels-premium":
      body.push(
        background(styleId, id, total, "three-particles"),
        el(styleId, id, "title", 0, seg, "Você precisa ver *isso*", { y: 28, height: 300, fontSize: 84, glow: true }),
        el(styleId, id, "lower-third", seg, seg * 2, "O ponto *principal* aqui", { y: 66, height: 170, fontSize: 58, entrance: "slide-left" }),
        el(styleId, id, "lower-third", seg * 2, seg * 3, "E é aqui que *muda tudo*", { y: 66, height: 170, fontSize: 58, entrance: "slide-up" }),
      );
      break;
    case "motion-2d":
      body.push(background(styleId, id, total, "gradient"));
      ["Primeiro, *repara* nisso", "Depois, *compara*", "Agora o *truque*", "Guarda *essa* parte"]
        .forEach((text, i) => body.push(el(styleId, id, "title", seg * i, seg * (i + 1), text, {
          y: 30, height: 300, fontSize: 72, entrance: i % 2 ? "slide-up" : "pop",
        })));
      break;
    case "tela-dividida":
      body.push(
        el(styleId, id, "shape", 0, total, "", { y: 63, height: 620, color: id.background, entrance: "none" }),
        el(styleId, id, "lower-third", 0, seg * 2, "Na cena: *o que acontece*", { y: 58, height: 170, fontSize: 56, entrance: "slide-up" }),
        el(styleId, id, "lower-third", seg * 2, total, "Na prática: *como usar*", { y: 58, height: 170, fontSize: 56, entrance: "slide-up" }),
      );
      break;
    case "legenda-elementos":
      body.push(
        el(styleId, id, "lower-third", 0, seg, "REPARA AQUI", {
          y: 20, width: 430, height: 104, fontSize: 52,
          color: id.background, accentColor: id.background,
          backgroundColor: id.accent, entrance: "pop",
        }),
        el(styleId, id, "shape", seg, seg * 2, "", {
          y: 62, width: 640, height: 64, color: id.accent, entrance: "slide-left",
        }),
      );
      break;
    case "referencia": {
      const ref = id.reference || "descreva a referência no painel";
      body.push(
        background(styleId, id, total, "grid"),
        el(styleId, id, "title", 0, seg, "No estilo da *referência*", { y: 28, height: 280, fontSize: 76 }),
        el(styleId, id, "lower-third", seg, seg * 3, ref, { y: 64, height: 220, fontSize: 46, entrance: "slide-up" }),
      );
      break;
    }
  }
  const all = [...body, ...chrome(styleId, id, total)];
  // Fundo primeiro (atrás), resto na ordem de leitura.
  return [...all.filter(e => e.kind === "background"), ...all.filter(e => e.kind !== "background")];
}

/** Remove só o pacote anterior do painel; trabalho manual fica. */
export function withoutEditorPanelElements(elements: MotionElement[]): MotionElement[] {
  return elements.filter(e => !e.editorPanelStyleId);
}
