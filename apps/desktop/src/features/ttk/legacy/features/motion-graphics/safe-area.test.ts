import { describe, expect, it } from "vitest";
import { isOutsideTikTokSafeArea, TIKTOK_SAFE_AREA } from "./safe-area";

describe("área segura do TikTok", () => {
  it("centro útil dentro, zonas da UI fora", () => {
    expect(isOutsideTikTokSafeArea(46, 45)).toBe(false);
    expect(isOutsideTikTokSafeArea(50, 8)).toBe(true); // topo
    expect(isOutsideTikTokSafeArea(92, 60)).toBe(true); // ações direita
    expect(isOutsideTikTokSafeArea(40, 88)).toBe(true); // legenda
    expect(TIKTOK_SAFE_AREA.zones).toHaveLength(4);
  });
});
