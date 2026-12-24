import { describe, expect, it } from "vitest";
import type { MediaAsset } from "../ttk/legacy/shared/types";
import {
  applyAiEditOps,
  extractAiEditImportPaths,
} from "../ttk/legacy/features/ai-edit/ops";
import {
  buildNovelinhaAssembly,
  buildNovelinhaScenePrompt,
  parseNovelinhaPlan,
  validateNovelinhaPlan,
} from "./model";
import type { NovelinhaPlan } from "./model";

function asset(id: string, name: string, durationMs: number): MediaAsset {
  return {
    id,
    name,
    originalName: name,
    kind: "video",
    mimeType: "video/mp4",
    sizeBytes: 1024,
    relativePath: `media/${name}`,
    source: "local",
    durationMs,
    width: 1080,
    height: 1920,
    createdAt: "2026-12-24T00:00:00.000Z",
  };
}

const ASSETS = [
  asset("asset-1", "cena-01.mp4", 8000),
  asset("asset-2", "cena-02.mp4", 9000),
  asset("asset-3", "cena-03.mp4", 7000),
];

function plan(overrides: Partial<NovelinhaPlan> = {}): NovelinhaPlan {
  return {
    id: "ep1",
    title: "A Laranja Ciumenta",
    episode: 1,
    hookText: "Ela viu TUDO 👀",
    endCardText: "Continua…",
    characters: [
      {
        id: "laranja",
        name: "Laranja",
        appearance: "laranja redonda e baixinha, olhos grandes castanhos, cabelo castanho curto com franja",
        wardrobe: "vestido verde de bolinhas brancas",
        voice: "voz feminina jovem, aguda e dramática",
        color: "#ff8a1e",
        referencePath: "C:\\refs\\laranja.png",
      },
      {
        id: "limao",
        name: "Limão",
        appearance: "limão oval e alto, olhos verdes, cabelo preto espetado",
        wardrobe: "camiseta azul-marinho",
        voice: "voz masculina grave e calma",
        color: "#b8f34a",
        referenceAssetName: "limao-ref.png",
      },
    ],
    scenes: [
      {
        id: "abertura",
        assetName: "cena-01.mp4",
        durationMs: 6000,
        speakerId: "laranja",
        characterIds: ["laranja", "limao"],
        dialogue: "Limão, você estava com a Melancia de novo?!",
        setting: "cozinha ensolarada",
        camera: "plano médio fixo",
        emotion: "ciúme",
      },
      {
        id: "defesa",
        path: "C:\\novelinha\\cena-02.mp4",
        sourceStartMs: 1000,
        sourceEndMs: 8000,
        speakerId: "limao",
        characterIds: ["laranja", "limao"],
        dialogue: "Eu só fui comprar açúcar, amor.",
      },
      {
        id: "gancho",
        assetId: "asset-3",
        durationMs: 5000,
        speakerId: "laranja",
        dialogue: "Então explica esse batom na sua casca!",
      },
    ],
    ...overrides,
  };
}

describe("validateNovelinhaPlan", () => {
  it("plano válido monta sem erros nem warnings", () => {
    const { errors, warnings } = validateNovelinhaPlan(plan(), ASSETS);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("rejeita trecho acima de 20s", () => {
    const p = plan();
    p.scenes[0] = { ...p.scenes[0], durationMs: 20_001 };
    const { errors } = validateNovelinhaPlan(p, [
      asset("asset-1", "cena-01.mp4", 30_000), ...ASSETS.slice(1),
    ]);
    expect(errors.some(e => e.includes("teto de 20s"))).toBe(true);
  });

  it("avisa trecho acima de 10s, bible incompleta e fala rápida demais", () => {
    const p = plan();
    p.characters[0] = { id: "laranja", name: "Laranja" };
    p.scenes[0] = {
      ...p.scenes[0],
      durationMs: 12_000,
      dialogue: Array.from({ length: 60 }, () => "palavra").join(" "),
    };
    const { errors, warnings } = validateNovelinhaPlan(p, [
      asset("asset-1", "cena-01.mp4", 30_000), ...ASSETS.slice(1),
    ]);
    expect(errors).toEqual([]);
    expect(warnings.some(w => w.includes("prefira 5–10s"))).toBe(true);
    expect(warnings.some(w => w.includes("appearance"))).toBe(true);
    expect(warnings.some(w => w.includes("palavras/s"))).toBe(true);
  });

  it("erros claros: falante desconhecido, personagem desconhecido, diálogo vazio, diálogo sem falante", () => {
    const p = plan();
    p.scenes = [
      { id: "a", assetName: "cena-01.mp4", durationMs: 5000, speakerId: "melancia", dialogue: "Oi" },
      { id: "b", assetName: "cena-02.mp4", durationMs: 5000, speakerId: "laranja", characterIds: ["laranja", "uva"], dialogue: "Oi" },
      { id: "c", assetName: "cena-03.mp4", durationMs: 5000, speakerId: "limao", dialogue: "  " },
      { id: "d", assetName: "cena-01.mp4", durationMs: 5000, dialogue: "Quem falou isso?" },
    ];
    const { errors } = validateNovelinhaPlan(p, ASSETS);
    expect(errors.some(e => e.includes('falante "melancia" não existe'))).toBe(true);
    expect(errors.some(e => e.includes('personagem "uva"'))).toBe(true);
    expect(errors.some(e => e.includes('sem "dialogue"'))).toBe(true);
    expect(errors.some(e => e.includes('nenhum "speakerId"'))).toBe(true);
  });

  it("asset ausente é erro na montagem e só warning sem assets (fase do prompt)", () => {
    const p = plan();
    p.scenes[0] = { ...p.scenes[0], assetName: "nao-existe.mp4" };
    expect(validateNovelinhaPlan(p, ASSETS).errors
      .some(e => e.includes("não está na biblioteca"))).toBe(true);
    const semAsset = plan();
    delete semAsset.scenes[0].assetName;
    expect(validateNovelinhaPlan(semAsset).errors).toEqual([]);
    expect(validateNovelinhaPlan(semAsset).warnings
      .some(w => w.includes("ainda sem asset"))).toBe(true);
    expect(validateNovelinhaPlan(semAsset, ASSETS).errors
      .some(e => e.includes("sem asset"))).toBe(true);
  });
});

describe("buildNovelinhaScenePrompt", () => {
  it("trava bible, referência e boca: só o falante fala", () => {
    const p = plan();
    const prompt = buildNovelinhaScenePrompt(p, p.scenes[0]);
    // Bible completa de quem está em cena + referência.
    expect(prompt).toContain("laranja redonda e baixinha");
    expect(prompt).toContain("vestido verde de bolinhas brancas");
    expect(prompt).toContain("limão oval e alto");
    expect(prompt).toContain("camiseta azul-marinho");
    expect(prompt).toContain("laranja.png");
    expect(prompt).toContain("limao-ref.png");
    // Trava de consistência.
    expect(prompt).toContain("mesmo rosto/fisionomia");
    expect(prompt).toContain("mesmo cabelo");
    // Um falante, boca dos outros fechada, fala exata.
    expect(prompt).toContain("SOMENTE Laranja fala");
    expect(prompt).toContain('"Limão, você estava com a Melancia de novo?!"');
    expect(prompt).toContain("Limão NÃO falam: boca fechada");
    expect(prompt).toContain("voz feminina jovem");
    // Só vídeo: vertical, sem texto/legenda, duração alvo.
    expect(prompt).toContain("9:16");
    expect(prompt).toContain("sem legenda");
    expect(prompt).toContain("6 segundos");
  });

  it("cena muda: ninguém fala, todas as bocas fechadas", () => {
    const p = plan();
    const muda = { ...p.scenes[0], speakerId: undefined, dialogue: undefined };
    const prompt = buildNovelinhaScenePrompt(p, muda);
    expect(prompt).toContain("NINGUÉM fala");
    expect(prompt).not.toContain("SOMENTE Laranja fala");
  });
});

describe("buildNovelinhaAssembly", () => {
  it("monta 3 clipes sequenciais sem buraco, com trim da fonte", () => {
    const assembly = buildNovelinhaAssembly(plan(), ASSETS);
    expect(assembly.errors).toEqual([]);
    expect(assembly.clips.map(c => [c.timelineStartMs, c.sourceStartMs, c.sourceEndMs])).toEqual([
      [0, 0, 6000],
      [6000, 1000, 8000],
      [13000, 0, 5000],
    ]);
    expect(assembly.totalMs).toBe(18_000);
    expect(assembly.endMs).toBe(18_000);
    expect(assembly.clips.map(c => c.id)).toEqual([
      "novelinha-ep1-clip-abertura",
      "novelinha-ep1-clip-defesa",
      "novelinha-ep1-clip-gancho",
    ]);
    expect(assembly.prompts).toHaveLength(3);
  });

  it("legendas estáticas na safe area, ligadas ao clipe, cor do falante", () => {
    const assembly = buildNovelinhaAssembly(plan(), ASSETS);
    const captions = assembly.motion.filter(item => item.isCaption);
    expect(captions).toHaveLength(3);
    for (const caption of captions) {
      expect(caption.preset).toBe("none");
      expect(caption.entranceDurationMs).toBe(0);
      expect(caption.x).toBe(43.5);
      expect(caption.y).toBeGreaterThanOrEqual(76);
      expect(caption.y).toBeLessThanOrEqual(80);
      expect(caption.captionWidth).toBeLessThanOrEqual(75);
      expect(assembly.clips.some(clip => clip.id === caption.sourceClipId)).toBe(true);
    }
    expect(captions[0].text).toBe("*Laranja:* Limão, você estava com a Melancia de novo?!");
    expect(captions[0].accent).toBe("#ff8a1e");
    expect(captions[0].startMs).toBe(0);
    expect(captions[0].endMs).toBe(6000);
    expect(captions[1].text).toContain("*Limão:*");
    expect(captions[1].accent).toBe("#b8f34a");
    expect(captions[1].startMs).toBe(6000);
  });

  it("hook sobre o 1º trecho e end card sobre o último, como textos", () => {
    const assembly = buildNovelinhaAssembly(plan(), ASSETS);
    const hook = assembly.motion.find(item => item.id === "novelinha-ep1-hook");
    const end = assembly.motion.find(item => item.id === "novelinha-ep1-end-card");
    expect(hook?.isCaption).toBeFalsy();
    expect([hook?.startMs, hook?.endMs]).toEqual([0, 2500]);
    expect(end?.text).toBe("Continua…");
    expect([end?.startMs, end?.endMs]).toEqual([15_500, 18_000]);
  });

  it("asset ausente: erro e nenhuma montagem parcial", () => {
    const p = plan();
    p.scenes[1] = { ...p.scenes[1], path: "C:\\novelinha\\sumiu.mp4" };
    const assembly = buildNovelinhaAssembly(p, ASSETS);
    expect(assembly.errors.length).toBeGreaterThan(0);
    expect(assembly.clips).toEqual([]);
    expect(assembly.motion).toEqual([]);
  });
});

describe("parseNovelinhaPlan", () => {
  it("aceita aliases e rejeita estrutura quebrada sem inventar nada", () => {
    const { plan: parsed, errors } = parseNovelinhaPlan({
      title: "Teste",
      characters: [{ id: "a", name: "Ana" }],
      scenes: [{ speaker: "a", line: "Oi!", sourceStart: 0, sourceEnd: 4000 }],
    });
    expect(errors).toEqual([]);
    expect(parsed?.scenes[0]).toMatchObject({
      id: "cena-1", speakerId: "a", dialogue: "Oi!", sourceEndMs: 4000,
    });
    expect(parseNovelinhaPlan({ title: "x" }).plan).toBeNull();
    expect(parseNovelinhaPlan("nada").plan).toBeNull();
  });
});

describe("op assemble_novelinha", () => {
  const opsJson = (ops: unknown[]) => JSON.stringify({ version: "1.0", ops });
  const context = (clips: never[] = []) => ({ clips, assets: ASSETS });

  it("aplica plano inline, preserva manual e reenvio não duplica (replace padrão)", () => {
    const manualText = {
      id: "manual-1", text: "meu texto", fontFamily: "Arial", fontWeight: 900,
      textAlign: "center" as const, startMs: 0, endMs: 1000, durationMs: 1000,
      preset: "pop" as const, color: "#ffffff", accent: "#ffffff", fontSize: 72,
      x: 50, y: 30, sound: "none" as const,
    };
    const content = opsJson([{ op: "assemble_novelinha", plan: plan() }]);
    const first = applyAiEditOps([manualText], content, context());
    expect(first.applied).toBe(1);
    expect(first.errors).toEqual([]);
    expect(first.nextClips).toHaveLength(3);
    expect(first.next.some(item => item.id === "manual-1")).toBe(true);
    expect(first.next.filter(item => item.isCaption)).toHaveLength(3);
    // Sem clipChanges: legenda nova já nasce no tempo final.
    expect(first.clipChanges).toEqual([]);
    expect(first.removedClipIds).toEqual([]);

    const second = applyAiEditOps(first.next, content, {
      clips: first.nextClips, assets: ASSETS,
    });
    expect(second.applied).toBe(1);
    expect(second.nextClips.map(c => c.id)).toEqual(first.nextClips.map(c => c.id));
    expect(second.next).toHaveLength(first.next.length);
    expect(second.next.filter(item => item.isCaption)).toHaveLength(3);
    // Id recriado NÃO entra em removedClipIds (editor apagaria a legenda nova).
    expect(second.removedClipIds).toEqual([]);
  });

  it("replace removendo cena: clipe some vai p/ removedClipIds, legenda órfã sai", () => {
    const first = applyAiEditOps([], opsJson([{ op: "assemble_novelinha", plan: plan() }]), context());
    const menor = plan({ scenes: plan().scenes.slice(0, 2), endCardText: undefined });
    const second = applyAiEditOps(first.next, opsJson([{ op: "assemble_novelinha", plan: menor }]), {
      clips: first.nextClips, assets: ASSETS,
    });
    expect(second.nextClips).toHaveLength(2);
    expect(second.removedClipIds).toEqual(["novelinha-ep1-clip-gancho"]);
    expect(second.next.some(item => item.sourceClipId === "novelinha-ep1-clip-gancho")).toBe(false);
    expect(second.next.some(item => item.id === "novelinha-ep1-end-card")).toBe(false);
  });

  it("erro de validação não aplica parcialmente e devolve erro claro", () => {
    const ruim = plan();
    ruim.scenes[0] = { ...ruim.scenes[0], assetName: "sumiu.mp4" };
    const result = applyAiEditOps([], opsJson([{ op: "assemble_novelinha", plan: ruim }]), context());
    expect(result.applied).toBe(0);
    expect(result.nextClips).toEqual([]);
    expect(result.next).toEqual([]);
    expect(result.errors.some(e => e.includes("assemble_novelinha"))).toBe(true);
  });

  it("aceita campos do plano no topo da op e warnings viram aviso sem bloquear", () => {
    const p = plan();
    p.characters[0] = { id: "laranja", name: "Laranja" };
    const result = applyAiEditOps([], opsJson([{ op: "assemble_novelinha", ...p }]), context());
    expect(result.applied).toBe(1);
    expect(result.nextClips).toHaveLength(3);
    expect(result.errors.some(e => e.startsWith("aviso"))).toBe(true);
  });

  it("replace:false mantém outra novelinha e anexa episódio novo após o fim", () => {
    const first = applyAiEditOps([], opsJson([{ op: "assemble_novelinha", plan: plan() }]), context());
    const ep2 = plan({ id: "ep2", title: "Episódio 2" });
    const second = applyAiEditOps(first.next, opsJson([
      { op: "assemble_novelinha", replace: false, plan: ep2 },
    ]), { clips: first.nextClips, assets: ASSETS });
    expect(second.nextClips).toHaveLength(6);
    const ep2Clips = second.nextClips.filter(c => c.id.startsWith("novelinha-ep2-"));
    expect(ep2Clips[0].timelineStartMs).toBe(18_000);
    expect(second.removedClipIds).toEqual([]);
    // Reenvio do mesmo episódio com replace:false também não duplica.
    const third = applyAiEditOps(second.next, opsJson([
      { op: "assemble_novelinha", replace: false, plan: ep2 },
    ]), { clips: second.nextClips, assets: ASSETS });
    expect(third.nextClips).toHaveLength(6);
    expect(third.nextClips.filter(c => c.id.startsWith("novelinha-ep2-"))[0].timelineStartMs)
      .toBe(18_000);
  });

  it("extractAiEditImportPaths coleta path das cenas (não a referência da bible)", () => {
    const content = opsJson([{ op: "assemble_novelinha", plan: plan() }]);
    // cena-02 já está na biblioteca; referência laranja.png não entra.
    expect(extractAiEditImportPaths(content, ASSETS)).toEqual([]);
    expect(extractAiEditImportPaths(content, [])).toEqual(["C:\\novelinha\\cena-02.mp4"]);
  });
});
