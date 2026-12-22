import { describe, expect, it } from "vitest";
import { isOutsideTikTokSafeArea, TIKTOK_SAFE_AREA } from "./safe-area";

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
