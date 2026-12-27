import { describe, expect, it } from "vitest";
import {
  normalizeRigTag, rigCanvasConfig, rigExercisedParts, rigPoseAt, rigSvgAt,
} from "./rig";
import { rigPartNames } from "./rig-assets";

const tag = normalizeRigTag({
  character: "rafa",
  cues: [
    { startMs: 0, endMs: 2000, action: "andar" },
    { startMs: 2000, endMs: 4000, action: "falar", eyes: "centro" },
    { startMs: 4000, endMs: 5000, armDir: "joinha", mouth: "sorrisao", eyes: "feliz" },
  ],
})!;

describe("rig troca de assets", () => {
  it("biblioteca completa por personagem", () => {
    expect(rigPartNames("rafa").length).toBeGreaterThanOrEqual(68);
    expect(rigPartNames("sam")).toContain("bloco_caneta");
  });

  it("andar troca as 8 poses de perna e braços em oposição", () => {
    const legs = new Set<string>();
    const arms = new Set<string>();
    for (let ms = 0; ms < 2000; ms += 40) {
      const pose = rigPoseAt(tag, ms);
      legs.add(pose.legs);
      arms.add(pose.armEsq);
    }
    expect([...legs].sort()).toEqual(
      ["anda_1", "anda_2", "anda_3", "anda_4", "anda_5", "anda_6", "anda_7", "anda_8"]);
    expect(arms).toEqual(new Set(["balanco_a", "balanco_b"]));
  });

  it("falar troca visemas; joinha fixa a pose da mão beleza", () => {
    const mouths = new Set<string>();
    for (let ms = 2000; ms < 4000; ms += 40) mouths.add(rigPoseAt(tag, ms).mouth);
    expect(mouths.size).toBeGreaterThanOrEqual(4);
    const pose = rigPoseAt(tag, 4500);
    expect(pose.armDir).toBe("joinha");
    expect(pose.parts).toContain("braco_dir_joinha");
    expect(rigSvgAt(tag, 4500)).toContain("<svg");
  });

  it("piscada automática e determinismo", () => {
    const idle = normalizeRigTag({ character: "sam", cues: [{ startMs: 0, endMs: 9000 }] })!;
    expect(rigPoseAt(idle, 3260).eyes).toBe("piscada");
    expect(rigPoseAt(tag, 1234)).toEqual(rigPoseAt(tag, 1234));
  });

  it("normalize descarta pose inválida e ordena cues", () => {
    const t = normalizeRigTag({ character: "x", cues: [
      { startMs: 1000, endMs: 500, armDir: "dedo_meio", eyes: "centro" },
      { startMs: 0, endMs: 900 },
    ] })!;
    expect(t.character).toBe("rafa");
    expect(t.cues[0].startMs).toBe(0);
    expect(t.cues[1].armDir).toBeUndefined();
    expect(t.cues[1].endMs).toBeGreaterThan(t.cues[1].startMs);
  });

  it("config do canvas amostra a troca (frames mudam)", () => {
    const cfg = rigCanvasConfig(tag, 5000);
    const real = cfg.frames.filter(Boolean);
    expect(real.length).toBeGreaterThan(10);
    expect(new Set(real).size).toBeGreaterThan(10);
    expect(rigExercisedParts(tag, 5000).size).toBeGreaterThan(15);
  });
});
