import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEPTH_25D, depthCanvasConfig, depthOffsetAt, depthRuntimeScript,
  normalizeDepth25dTag,
} from "./depth-2-5d";

describe("depth 2.5D manual (fase 1)", () => {
  it("normalize clampa intensidade/zoom/suavização e mantém defaults", () => {
    const tag = normalizeDepth25dTag({ mapKind: "gradient", intensityPx: 999, zoom: 3, smoothing: -1 })!;
    expect(tag.intensityPx).toBe(40);
    expect(tag.zoom).toBe(1.15);
    expect(tag.smoothing).toBe(0);
    expect(tag.path).toBe(DEFAULT_DEPTH_25D.path);
    expect(normalizeDepth25dTag(null)).toBeUndefined();
  });
  it("mapa sem fonte cai pro gradiente em vez de quebrar o render", () => {
    expect(normalizeDepth25dTag({ mapKind: "asset" })!.mapKind).toBe("gradient");
    expect(normalizeDepth25dTag({ mapKind: "painted", paintedMap: "http://x" })!.mapKind).toBe("gradient");
    expect(normalizeDepth25dTag({ mapKind: "asset", mapAssetId: "a1" })!.mapKind).toBe("asset");
    expect(normalizeDepth25dTag({ mapKind: "silhouette" })!.mapKind).toBe("silhouette");
  });
  it("loop fecha sem salto e lateral varre -1..1", () => {
    expect(depthOffsetAt("loop", 0).x).toBeCloseTo(0);
    expect(depthOffsetAt("loop", 1).x).toBeCloseTo(0);
    expect(depthOffsetAt("lateral", 0).x).toBe(-1);
    expect(depthOffsetAt("lateral", 1).x).toBe(1);
    expect(depthOffsetAt("rise", 1).y).toBe(1);
  });
  it("config do canvas e runtime carregam o mesmo shader", () => {
    const cfg = depthCanvasConfig({ ...DEFAULT_DEPTH_25D, invert: true });
    expect(cfg.offsets).toHaveLength(61);
    expect(cfg.invert).toBe(true);
    const runtime = depthRuntimeScript();
    expect(runtime).toContain("__depth25d");
    expect(runtime).toContain("uIntensity");
    expect(runtime).toContain("UNPACK_FLIP_Y_WEBGL");
  });
});
