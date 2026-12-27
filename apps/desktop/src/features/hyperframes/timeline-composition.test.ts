import { describe, expect, it } from "vitest";
import { buildTimelineComposition, inglesEmUmMinutoComposition } from "./timeline-composition";
import { VIDEO_FORMATS } from "../ttk/legacy/features/video-format";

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
  it("aula longa YouTube compõe em 1920×1080; vertical segue 1080×1920", () => {
    const yt = buildTimelineComposition({ ...base, format: VIDEO_FORMATS["youtube-lesson"], fitToViewport: true });
    expect(yt).toContain('data-width="1920" data-height="1080"');
    expect(yt).toContain('data-resolution="landscape"');
    expect(yt).toContain("width:1920px;height:1080px;object-fit:contain");
    expect(yt).toContain("innerWidth / 1920, innerHeight / 1080");
    const ttk = buildTimelineComposition(base);
    expect(ttk).toContain('data-width="1080" data-height="1920"');
    expect(ttk).toContain('data-resolution="portrait"');
  });
  it("karaoke marca cumulativo sem preset de entrada", () => {
    const html = buildTimelineComposition({ ...base, motion: [{ ...base.motion[0], isCaption: true, captionMode: "karaoke" as const, captionEnglish: "shop for girls", captionWords: [
      { text: "shop", startMs: 5820, endMs: 6100 }, { text: "for", startMs: 6100, endMs: 6300 }, { text: "girls", startMs: 6300, endMs: 6800 }] }] });
    expect(html).toContain("kw-0"); expect(html).toContain("#ff8a1e");
  });
  it("depth manual vira canvas WebGL com tween determinístico (preview = export)", () => {
    const overlay = { id: "ov1", assetId: "img1", startMs: 1000, endMs: 5000, x: 50, y: 50,
      width: 810, height: 1000, soundVolume: 0,
      depth25d: { mapKind: "asset" as const, mapAssetId: "map1", intensityPx: 16,
        path: "lateral" as const, zoom: 1.06, smoothing: 0.35, invert: false } };
    const html = buildTimelineComposition({ ...base,
      assetSrc: { ...base.assetSrc, img1: "assets/produto.png", map1: "assets/mapa.png" },
      imageOverlays: [overlay] });
    expect(html).toContain('class="anim depth25d"');
    expect(html).toContain('data-depth-image="assets/produto.png"');
    expect(html).toContain('data-depth-map="assets/mapa.png"');
    expect(html).toContain("window.__depth25d");
    expect(html).toContain("uIntensity");
    // Sem depth, overlay continua <img> comum e sem runtime WebGL.
    const plain = buildTimelineComposition({ ...base,
      assetSrc: { ...base.assetSrc, img1: "assets/produto.png" },
      imageOverlays: [{ ...overlay, depth25d: undefined }] });
    expect(plain).toContain("<img");
    expect(plain).not.toContain("__depth25d");
  });
  it("rig vira canvas de troca de assets sem precisar de arquivo (preview = export)", () => {
    const overlay = { id: "rig1", assetId: "", startMs: 0, endMs: 5000, x: 50, y: 58,
      width: 520, height: 980, soundVolume: 0,
      rig: { character: "rafa" as const, blink: true, cues: [
        { startMs: 0, endMs: 2000, action: "andar" as const },
        { startMs: 2000, endMs: 5000, action: "falar" as const, armDir: "joinha" }] } };
    const html = buildTimelineComposition({ ...base, imageOverlays: [overlay] });
    expect(html).toContain('class="anim rig"');
    expect(html).toContain("window.__rig");
    expect(html).toContain("data-rig-config=");
    expect(html).toContain("data:image/svg+xml");
    const plain = buildTimelineComposition(base);
    expect(plain).not.toContain("__rig");
  });
  it("Inglês em 1 minuto fecha exatos 60s", () => {
    const html = inglesEmUmMinutoComposition({ expression: "shop for", meaningPt: "comprar pra alguém", exampleEn: "I need to shop for my daughter today.", examplePt: "Hoje preciso comprar pra minha filha.", question: "Pra quem é mais difícil shop for?" });
    expect(html).toContain('data-duration="60"');
    expect(html).toContain("INGLÊS EM 1 MINUTO");
  });
});
