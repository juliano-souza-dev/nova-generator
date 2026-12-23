import { describe, expect, it } from "vitest";
import { createFramelabStyle, FRAMELAB_STYLES } from "./framelab-styles";
import { SAFE_CENTER_X } from "./safe-area";

describe("estilos FrameLab (modelos mapeados 22/12)", () => {
  it("os 4 modelos estão selecionáveis com regras", () => {
    expect(FRAMELAB_STYLES.map(s => s.id)).toEqual([
      "expressao-em-contextos",
      "tente-falar-pronuncia",
      "historia-escolha-cliffhanger",
      "cena-de-filme-explicada",
    ]);
    for (const style of FRAMELAB_STYLES) expect(style.rules.length).toBeGreaterThanOrEqual(4);
  });

  it("todo elemento nasce na safe area, largura ≤810, timing dentro do vídeo", () => {
    for (const style of FRAMELAB_STYLES) {
      const items = createFramelabStyle(style.id, 30000);
      expect(items.length).toBeGreaterThan(3);
      for (const item of items) {
        expect(item.x).toBe(SAFE_CENTER_X);
        expect(item.width).toBeLessThanOrEqual(810);
        expect(item.y).toBeGreaterThanOrEqual(10);
        expect(item.y).toBeLessThanOrEqual(83);
        expect(item.startMs).toBeGreaterThanOrEqual(0);
        expect(item.endMs).toBeGreaterThan(item.startMs);
        expect(item.endMs).toBeLessThanOrEqual(30000);
      }
    }
  });

  it("expressão em contextos: cards fixos o vídeo inteiro, 4 contextos", () => {
    const items = createFramelabStyle("expressao-em-contextos", 12000);
    const fixed = items.filter(i => i.startMs === 0 && i.endMs === 12000);
    expect(fixed.length).toBeGreaterThanOrEqual(2);
    expect(items.filter(i => i.text.startsWith("contexto"))).toHaveLength(4);
  });

  it("tente falar: 5 frases com pronúncia e pausa sua vez", () => {
    const items = createFramelabStyle("tente-falar-pronuncia", 28000);
    expect(items.filter(i => i.text === "sua vez!")).toHaveLength(5);
    expect(items.some(i => i.text.includes("ai gara gou"))).toBe(true);
  });

  it("história termina em cliffhanger; cena explicada tem registro", () => {
    const historia = createFramelabStyle("historia-escolha-cliffhanger", 114000);
    expect(historia.some(i => i.text.includes("Parte 2") && i.endMs === 114000)).toBe(true);
    const cena = createFramelabStyle("cena-de-filme-explicada", 30000);
    expect(cena.some(i => i.text.startsWith("Registro:"))).toBe(true);
    expect(cena.some(i => i.text.includes("Parte 1"))).toBe(true);
  });
});
