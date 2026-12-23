import { describe, expect, it } from "vitest";
import { clampBoxToSafeArea, contrastRatio, ensureContrast, fitFontSizeToSafeBox, isOutsideTikTokSafeArea, SAFE_CENTER_X, SAFE_TEXT_WIDTH_PX, TIKTOK_SAFE_AREA, wrappedLineCount } from "./safe-area";

describe("área segura do TikTok", () => {
  it("centro útil dentro, zonas da UI fora", () => {
    expect(isOutsideTikTokSafeArea(46, 45)).toBe(false);
    expect(isOutsideTikTokSafeArea(50, 8)).toBe(true); // topo (busca até ~9,7% da tela)
    expect(isOutsideTikTokSafeArea(92, 60)).toBe(true); // ações direita (x ≥ 84,3)
    expect(isOutsideTikTokSafeArea(40, 88)).toBe(true); // legenda/rodapé
    expect(TIKTOK_SAFE_AREA.zones).toHaveLength(4);
  });

  it("calibração do print real de 22/12/2026", () => {
    expect(TIKTOK_SAFE_AREA.useful).toEqual({ left: 3, right: 84, top: 10, bottom: 83 });
    // Bordas do retângulo útil contam como dentro.
    expect(isOutsideTikTokSafeArea(84, 83)).toBe(false);
    expect(isOutsideTikTokSafeArea(85, 50)).toBe(true);
    expect(isOutsideTikTokSafeArea(50, 84)).toBe(true);
  });
});

describe("clampBoxToSafeArea + contraste (padrão iHub)", () => {
  it("caixa larga centrada em 50 é reduzida e recentrada na área útil", () => {
    const b = clampBoxToSafeArea(50, 30, 972, 240);
    expect(b.width).toBeLessThanOrEqual(810);
    expect(b.x - b.width / 1080 * 50).toBeGreaterThanOrEqual(3);
    expect(b.x + b.width / 1080 * 50).toBeLessThanOrEqual(84);
    expect(SAFE_CENTER_X).toBe(43.5);
  });
  it("texto longo dos prints quebra e encolhe pra caber, nunca corta", () => {
    const t = "let it all out — botar tudo pra fora";
    expect(wrappedLineCount(t, 84, SAFE_TEXT_WIDTH_PX)).toBeGreaterThan(1);
    const fitted = fitFontSizeToSafeBox(t, 84, SAFE_TEXT_WIDTH_PX, 220, 3);
    expect(fitted).toBeLessThan(84);
    expect(wrappedLineCount(t, fitted, SAFE_TEXT_WIDTH_PX)).toBeLessThanOrEqual(3);
    expect(fitFontSizeToSafeBox("REPARA AQUI", 52, 430, 104, 1)).toBe(52);
  });
  it("texto sem contraste é corrigido pra legível", () => {
    expect(contrastRatio("#ffffff", "#0b1425")).toBeGreaterThan(10);
    expect(ensureContrast("#777777", "#888888")).toBe("#ffffff");
  });
});
