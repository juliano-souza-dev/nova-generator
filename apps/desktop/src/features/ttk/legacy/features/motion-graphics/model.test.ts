import { describe, expect, it } from "vitest";
import { motionAnimationTiming, motionPreviewState, parseAccentSegments } from "./model";
import type { MotionGraphic } from "./model";

const base: MotionGraphic = {
  id: "t", text: "5 · *MEANWHILE*", startMs: 0, endMs: 3000, durationMs: 3000,
  entranceDurationMs: 700, typewriterDurationMs: 1500, preset: "pop",
  color: "#ffffff", accent: "#B8F34A", fontSize: 64, x: 50, y: 40,
  sound: "none", soundVolume: 80,
};

describe("*destaque* em todos os presets (bug WHILE 21/12)", () => {
  it.each(["pop", "slide", "zoom", "impact", "composition", "typewriter"] as const)(
    "%s não vaza asteriscos e marca o destaque",
    preset => {
      const state = motionPreviewState({ ...base, preset }, 3000);
      expect(state.text).not.toContain("*");
      expect(state.segments?.some(seg => seg.accent && seg.text === "MEANWHILE")).toBe(true);
    },
  );
  it.each(["words", "letters", "words-slide"] as const)("%s idem", preset => {
    const state = motionPreviewState({ ...base, preset }, 3000);
    expect(state.units?.map(u => u.text).join("")).not.toContain("*");
    expect(state.units?.some(u => u.accent)).toBe(true);
  });
  it("none é estático desde o primeiro frame (karaoke sem piscar)", () => {
    const item = { ...base, preset: "none" as const, entranceDurationMs: 0 };
    for (const at of [0, 100, 3000]) {
      const state = motionPreviewState(item, at);
      expect(state.transform).toBe("none");
      expect(state.opacity).toBe(1);
      expect(state.segments?.some(seg => seg.accent && seg.text === "MEANWHILE")).toBe(true);
    }
    expect(motionAnimationTiming(item).entranceDurationMs).toBe(0);
    expect(motionAnimationTiming(base).entranceDurationMs).toBe(700);
  });
  it("asterisco sem par continua literal", () => {
    expect(parseAccentSegments("2 * 3")).toEqual([{ text: "2 * 3", accent: false }]);
  });
});
