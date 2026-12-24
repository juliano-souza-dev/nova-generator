import { describe, expect, it } from "vitest";
import { buildTimelineComposition, inglesEmUmMinutoComposition } from "./timeline-composition";

const base = {
  clips: [{ id: "c1", assetId: "v1", sourceStartMs: 39200, sourceEndMs: 55500, timelineStartMs: 0, volume: 100 }],
  assets: [{ id: "v1", name: "friends.mp4", originalName: "friends.mp4", kind: "video" as const, mimeType: "video/mp4", sizeBytes: 1, relativePath: "friends.mp4", source: "local" as const, createdAt: "" }],
  assetSrc: { v1: "assets/friends.mp4" },
  motion: [{ id: "m1", text: "Man, it is so hard to *shop for* girls.", startMs: 5820, endMs: 9000, durationMs: 3180, preset: "none" as const, color: "#fff", accent: "#ff8a1e", fontSize: 44, x: 43.5, y: 63, sound: "none" as const }],
  imageOverlays: [], motionElements: [], durationMs: 60000,
};

describe("timeline -> HyperFrames", () => {
  it("preview e export são a mesma composição (só o driver muda)", () => {
    const exp = buildTimelineComposition(base);
    const prev = buildTimelineComposition({ ...base, fitToViewport: true, gsapSrc: "https://cdn.example/gsap.js" });
    for (const html of [exp, prev]) {
      expect(html).toContain('data-duration="60"');
      expect(html).toContain('data-media-start="39.2"');
      expect(html).toContain("shop for");
      expect(html).toContain('window.__timelines["main"]');
    }
    expect(exp).toContain("assets/gsap.min.js");
    expect(exp).not.toContain("previewDriver");
    expect(prev).toContain("previewDriver");
  });
  it("karaoke marca cumulativo sem preset de entrada", () => {
    const html = buildTimelineComposition({ ...base, motion: [{ ...base.motion[0], isCaption: true, captionMode: "karaoke" as const, captionEnglish: "shop for girls", captionWords: [
      { text: "shop", startMs: 5820, endMs: 6100 }, { text: "for", startMs: 6100, endMs: 6300 }, { text: "girls", startMs: 6300, endMs: 6800 }] }] });
    expect(html).toContain("kw-0"); expect(html).toContain("#ff8a1e");
  });
  it("Inglês em 1 minuto fecha exatos 60s", () => {
    const html = inglesEmUmMinutoComposition({ expression: "shop for", meaningPt: "comprar pra alguém", exampleEn: "I need to shop for my daughter today.", examplePt: "Hoje preciso comprar pra minha filha.", question: "Pra quem é mais difícil shop for?" });
    expect(html).toContain('data-duration="60"');
    expect(html).toContain("INGLÊS EM 1 MINUTO");
  });
});
