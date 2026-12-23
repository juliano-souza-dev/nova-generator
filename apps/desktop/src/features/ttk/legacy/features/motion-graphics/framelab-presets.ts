/**
 * Biblioteca de elementos FrameLab no padrão Jokeborg/iHub — muitos
 * elementos prontos pra montar vídeo de learning sem começar do zero:
 * gancho, REPARA AQUI, card de legenda EN/PT, significado, connected
 * speech, exemplo novo, pergunta final, fundos Three.js e ornamentos.
 *
 * Regras embutidas (hang out/shadowing): eixo x = centro da safe area
 * (43,5), largura máx 810px, texto branco/navy com contraste, destaque
 * laranja, fundo navy translúcido. Quem normaliza (elements.ts) trava
 * a caixa inteira na safe area e garante contraste — preset nenhum
 * sai sob a UI do TikTok.
 */
import { createMotionElement, createNeonArrowElement, createTrimUnderlineElement } from "./elements";
import type { MotionElement } from "./elements";
import { defaultBackground } from "./backgrounds";
import type { BackgroundVariant } from "./backgrounds";
import { IHUB_TOKENS, SAFE_CENTER_X } from "./safe-area";

export type IhubPresetId =
  | "hook" | "repara-aqui" | "caption-card" | "meaning" | "connected-speech"
  | "new-example" | "final-question" | "progress" | "neon-arrow"
  | "trim-underline" | "three-orb" | "three-particles" | "three-wave" | "three-rings";

export const IHUB_PRESET_LABELS: Record<IhubPresetId, string> = {
  "hook": "Gancho iHub",
  "repara-aqui": "Selo REPARA AQUI",
  "caption-card": "Card legenda EN/PT",
  "meaning": "Significado",
  "connected-speech": "Connected speech",
  "new-example": "Outro exemplo",
  "final-question": "Pergunta final",
  "progress": "Progresso iHub",
  "neon-arrow": "Seta neon",
  "trim-underline": "Sublinhado que desenha",
  "three-orb": "3D · Orbe + anéis",
  "three-particles": "3D · Partículas em profundidade",
  "three-wave": "3D · Malha ondulando",
  "three-rings": "3D · Anéis pulsando",
};

function title(startMs: number, totalMs: number, text: string, y: number, fontSize = 72): MotionElement {
  return {
    ...createMotionElement("title", startMs, totalMs),
    text, x: SAFE_CENTER_X, y, width: 810, height: 300, fontSize,
    color: IHUB_TOKENS.text, accentColor: IHUB_TOKENS.orange,
    backgroundColor: IHUB_TOKENS.panel, entrance: "pop", entranceDurationMs: 450,
  };
}

function card(startMs: number, totalMs: number, text: string, y = 74): MotionElement {
  return {
    ...createMotionElement("lower-third", startMs, totalMs),
    text, x: SAFE_CENTER_X, y, width: 810, height: 230, fontSize: 50,
    color: IHUB_TOKENS.text, accentColor: IHUB_TOKENS.orange,
    backgroundColor: IHUB_TOKENS.panel, entrance: "slide-up", entranceDurationMs: 500,
  };
}

function threeBackground(variant: BackgroundVariant, totalMs: number): MotionElement {
  return {
    ...createMotionElement("background", 0, totalMs),
    text: IHUB_PRESET_LABELS[variant as IhubPresetId] ?? "Fundo 3D",
    background: {
      ...defaultBackground(variant),
      baseColor: IHUB_TOKENS.navy, baseOpacity: 0,
      particleColor: IHUB_TOKENS.orange,
      gradientColors: [IHUB_TOKENS.navy, IHUB_TOKENS.panel, IHUB_TOKENS.blue],
    },
  };
}

/** Um preset = lista de elementos pronta pra inserir na timeline. */
export function createIhubPreset(id: IhubPresetId, startMs: number, totalMs: number): MotionElement[] {
  switch (id) {
    case "hook":
      return [title(startMs, totalMs, "Você já cantou isso *sem saber* o que significa?", 22, 78)];
    case "repara-aqui":
      return [{
        ...card(startMs, totalMs, "REPARA AQUI", 16),
        width: 430, height: 104, fontSize: 52,
        color: IHUB_TOKENS.navy, accentColor: IHUB_TOKENS.navy,
        backgroundColor: IHUB_TOKENS.lime, entrance: "pop",
      }];
    case "caption-card":
      return [card(startMs, totalMs, "*let it all out*\nbotar tudo pra fora")];
    case "meaning":
      return [title(startMs, totalMs, "*let it all out*\né botar tudo pra fora", 30, 68)];
    case "connected-speech":
      return [card(startMs, totalMs, "emendado: *lé-ti-tól-aut*", 66)];
    case "new-example":
      return [card(startMs, totalMs, "After a hard week, I just need to *let it all out*.")];
    case "final-question":
      return [title(startMs, totalMs, "Qual música você canta *sem entender* a letra?", 34, 76)];
    case "progress":
      return [{
        ...createMotionElement("progress-bar", 0, totalMs),
        color: IHUB_TOKENS.orange, backgroundColor: IHUB_TOKENS.panel, height: 14,
      }];
    case "neon-arrow":
      return [{ ...createNeonArrowElement(startMs), x: SAFE_CENTER_X }];
    case "trim-underline":
      return [{ ...createTrimUnderlineElement(startMs), x: SAFE_CENTER_X, color: IHUB_TOKENS.lime }];
    case "three-orb":
    case "three-particles":
    case "three-wave":
    case "three-rings":
      return [threeBackground(id, totalMs)];
  }
}

/** Sequência completa de learning (padrão hang out) num clique. */
export function createIhubLearningSequence(totalMs: number): MotionElement[] {
  const third = Math.max(3000, Math.round(totalMs / 3));
  return [
    ...createIhubPreset("three-orb", 0, totalMs),
    ...createIhubPreset("hook", 0, totalMs),
    ...createIhubPreset("repara-aqui", third, totalMs),
    ...createIhubPreset("caption-card", third, totalMs),
    ...createIhubPreset("meaning", third * 2, totalMs),
    // Sem connected speech na sequência padrão (corte do Juliano 23/12):
    // significado limpo primeiro; pronúncia emendada é preset opcional.
    ...createIhubPreset("progress", 0, totalMs),
  ];
}
