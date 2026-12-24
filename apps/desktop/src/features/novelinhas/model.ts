import type { MotionGraphic } from "../ttk/legacy/features/motion-graphics/model";
import { SAFE_CENTER_X } from "../ttk/legacy/features/motion-graphics/safe-area";
import type { TimelineClip } from "../ttk/legacy/features/timeline/model";
import type { MediaAsset } from "../ttk/legacy/shared/types";

/**
 * Motor "Novelinhas": mini-novelas verticais montadas a partir de trechos
 * CURTOS gerados fora do Nova (um falante por trecho) e juntados aqui.
 *
 * Por que trechos curtos: em clipes longos o gerador de vídeo troca a
 * fisionomia/tamanho/cor do cabelo do personagem e põe a fala na boca de
 * outro. A trava é: gerar SÓ o vídeo, em trechos de no máximo 20 s
 * (preferir 5–10 s), com a "character bible" completa + imagem de
 * referência no prompt, um único falante por trecho (os demais de boca
 * fechada) e NENHUM texto/legenda dentro do vídeo gerado — textos,
 * legendas e animações extras nascem no Nova, na montagem.
 *
 * Módulo puro (sem React/Tauri): tipos, validação, prompt de geração por
 * cena e montagem (clipes sequenciais + legendas na safe area). Quem
 * aplica na timeline é a op `assemble_novelinha` do Modo IA
 * (ttk/legacy/features/ai-edit/ops.ts); formato em docs/ai-edit.md.
 */

/** Teto duro por trecho gerado fora: acima disso o personagem deriva. */
export const NOVELINHA_MAX_CLIP_MS = 20_000;
/** Acima disso já avisa: preferir trechos de 5–10 s. */
export const NOVELINHA_PREFERRED_MAX_CLIP_MS = 10_000;
/** Acima de 3 personagens em cena a consistência (e a boca certa) sofre. */
export const NOVELINHA_MAX_CHARACTERS_PER_SCENE = 3;
/** Ritmo de fala confortável em PT-BR (~150 palavras/min). */
export const NOVELINHA_WORDS_PER_SECOND = 2.5;
/** Prefixo de todo id criado pela montagem (idempotência/replace). */
export const NOVELINHA_ID_PREFIX = "novelinha-";
/** Legenda dentro da safe area do TikTok (x útil 3–84, y útil 10–83). */
export const NOVELINHA_CAPTION = {
  x: SAFE_CENTER_X, // 43.5 — centro do retângulo útil
  y: 78,
  /** Largura % do canvas: 43.5 ± 37.5 = 6–81, dentro do útil e ≤ 75%. */
  width: 75,
  fontSize: 52,
} as const;

/** Cores de reserva por personagem (accent da legenda) quando a bible não traz. */
const FALLBACK_COLORS = ["#ff8a1e", "#2fb9f0", "#b8f34a", "#ff5d8f", "#ffd23f", "#9b7bff"];

/**
 * "Character bible": a ficha que trava a identidade do personagem em
 * TODOS os trechos. appearance/wardrobe/voice/reference são opcionais no
 * tipo para a validação poder avisar o que falta (JSON cru pode vir
 * incompleto), mas na prática são o que segura rosto/cabelo/roupa/voz.
 */
export type NovelinhaCharacter = {
  id: string;
  name: string;
  /** Fisionomia completa: espécie/fruta, rosto, olhos, cabelo (cor/estilo), tamanho relativo. */
  appearance?: string;
  /** Roupa fixa do episódio (não muda entre trechos). */
  wardrobe?: string;
  /** Voz: timbre, idade aparente, sotaque, ritmo. */
  voice?: string;
  /** Cor do personagem (#rrggbb): vira o accent da legenda dele. */
  color?: string;
  /** Nome do asset de referência já na biblioteca (imagem do personagem). */
  referenceAssetName?: string;
  /** Caminho da imagem de referência no PC (para gerar fora do Nova). */
  referencePath?: string;
};

/**
 * Um trecho curto gerado fora do Nova. Um ÚNICO falante (`speakerId`);
 * os demais `characterIds` ficam em cena de boca fechada. O asset é
 * resolvido na montagem por `assetId`, `assetName` ou `path` (path ainda
 * fora da biblioteca é pré-importado pelo editor, como no `add_media`).
 * Duração: `sourceStartMs`+`sourceEndMs` (trim da fonte) ou
 * `durationMs` a partir de `sourceStartMs` (0 se ausente); sem nenhum,
 * usa a duração do asset resolvido.
 */
export type NovelinhaScene = {
  id: string;
  assetId?: string;
  assetName?: string;
  path?: string;
  durationMs?: number;
  sourceStartMs?: number;
  sourceEndMs?: number;
  /** Quem fala neste trecho (um só). Ausente = cena muda/de reação. */
  speakerId?: string;
  /** Todos em cena, incluindo o falante. Ausente = só o falante. */
  characterIds?: string[];
  /** Fala exata do falante (vira legenda no Nova; no prompt, é o que ele diz). */
  dialogue?: string;
  emotion?: string;
  action?: string;
  camera?: string;
  setting?: string;
};

export type NovelinhaPlan = {
  /** Slug do episódio: namespace dos ids (`novelinha-<id>-clip-…`). */
  id?: string;
  title: string;
  episode?: string | number;
  characters: NovelinhaCharacter[];
  scenes: NovelinhaScene[];
  /** Texto curto de abertura sobre o 1º trecho (opcional). */
  hookText?: string;
  /** Texto final sobre o último trecho, ex.: "Continua…" (opcional). */
  endCardText?: string;
  hookDurationMs?: number;
  endCardDurationMs?: number;
  /** Início na timeline; a op decide o padrão quando ausente. */
  startMs?: number;
};

export type NovelinhaValidation = { errors: string[]; warnings: string[] };

export type NovelinhaScenePrompt = { sceneId: string; prompt: string };

export type NovelinhaAssembly = {
  clips: TimelineClip[];
  /** Legendas (isCaption) + hook/end card como textos, preset "none". */
  motion: MotionGraphic[];
  startMs: number;
  /** Fim do último clipe na timeline (startMs + totalMs). */
  endMs: number;
  totalMs: number;
  prompts: NovelinhaScenePrompt[];
  errors: string[];
  warnings: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Slug seguro para id: minúsculas, sem acento, só [a-z0-9-]. */
export function novelinhaSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Prefixo dos ids da montagem: `novelinha-` ou `novelinha-<plano>-`. */
export function novelinhaIdPrefix(plan: Pick<NovelinhaPlan, "id">): string {
  const slug = plan.id ? novelinhaSlug(plan.id) : "";
  return slug ? `${NOVELINHA_ID_PREFIX}${slug}-` : NOVELINHA_ID_PREFIX;
}

function readCharacter(raw: unknown): NovelinhaCharacter | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  if (!id && !name) return null;
  return {
    id: id ?? novelinhaSlug(name ?? ""),
    name: name ?? id ?? "",
    appearance: asString(raw.appearance),
    wardrobe: asString(raw.wardrobe),
    voice: asString(raw.voice),
    color: asString(raw.color),
    referenceAssetName: asString(raw.referenceAssetName),
    referencePath: asString(raw.referencePath) ?? asString(raw.reference),
  };
}

function readScene(raw: unknown, index: number): NovelinhaScene | null {
  if (!isRecord(raw)) return null;
  const characterIds = Array.isArray(raw.characterIds)
    ? raw.characterIds.filter((item): item is string => typeof item === "string" && !!item.trim())
    : Array.isArray(raw.characters)
      ? raw.characters.filter((item): item is string => typeof item === "string" && !!item.trim())
      : undefined;
  return {
    id: asString(raw.id) ?? `cena-${index + 1}`,
    assetId: asString(raw.assetId),
    assetName: asString(raw.assetName),
    path: asString(raw.path),
    durationMs: asNumber(raw.durationMs),
    sourceStartMs: asNumber(raw.sourceStartMs) ?? asNumber(raw.sourceStart),
    sourceEndMs: asNumber(raw.sourceEndMs) ?? asNumber(raw.sourceEnd),
    speakerId: asString(raw.speakerId) ?? asString(raw.speaker),
    characterIds: characterIds?.length ? characterIds : undefined,
    dialogue: asString(raw.dialogue) ?? asString(raw.line),
    emotion: asString(raw.emotion),
    action: asString(raw.action),
    camera: asString(raw.camera),
    setting: asString(raw.setting),
  };
}

/**
 * Lê um plano cru (JSON da op) tolerando aliases; estrutura quebrada vira
 * erro claro e `plan: null` — nunca inventa personagem/cena/asset.
 */
export function parseNovelinhaPlan(raw: unknown): { plan: NovelinhaPlan | null; errors: string[] } {
  if (!isRecord(raw)) {
    return { plan: null, errors: ['plano da novelinha precisa ser um objeto { title, characters, scenes } (em "plan" ou nos campos da própria op).'] };
  }
  const errors: string[] = [];
  const characters: NovelinhaCharacter[] = [];
  if (!Array.isArray(raw.characters) || !raw.characters.length) {
    errors.push('"characters" precisa ser um array com pelo menos 1 personagem (a character bible).');
  } else {
    raw.characters.forEach((item, index) => {
      const character = readCharacter(item);
      if (character) characters.push(character);
      else errors.push(`personagem ${index + 1} inválido (esperado { id, name, appearance, wardrobe, voice, color }).`);
    });
  }
  const scenes: NovelinhaScene[] = [];
  if (!Array.isArray(raw.scenes) || !raw.scenes.length) {
    errors.push('"scenes" precisa ser um array com pelo menos 1 cena/trecho.');
  } else {
    raw.scenes.forEach((item, index) => {
      const scene = readScene(item, index);
      if (scene) scenes.push(scene);
      else errors.push(`cena ${index + 1} inválida (esperado { id, path/assetName, speakerId, dialogue, durationMs }).`);
    });
  }
  if (errors.length) return { plan: null, errors };
  const episode = typeof raw.episode === "string" || typeof raw.episode === "number"
    ? raw.episode
    : undefined;
  return {
    plan: {
      id: asString(raw.id),
      title: asString(raw.title) ?? "",
      episode,
      characters,
      scenes,
      hookText: asString(raw.hookText) ?? asString(raw.hook),
      endCardText: asString(raw.endCardText) ?? asString(raw.endCard),
      hookDurationMs: asNumber(raw.hookDurationMs),
      endCardDurationMs: asNumber(raw.endCardDurationMs),
      startMs: asNumber(raw.startMs),
    },
    errors: [],
  };
}

/** Personagens em cena (characterIds ou só o falante), na ordem declarada. */
export function novelinhaSceneCharacters(
  plan: NovelinhaPlan,
  scene: NovelinhaScene,
): NovelinhaCharacter[] {
  const byId = new Map(plan.characters.map(character => [character.id, character]));
  const ids = scene.characterIds?.length
    ? scene.characterIds
    : scene.speakerId ? [scene.speakerId] : [];
  return ids
    .map(id => byId.get(id))
    .filter((character): character is NovelinhaCharacter => !!character);
}

/** Nome comparável de asset: basename, minúsculas, sem extensão. */
function normalizeAssetName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[^.]+$/, "").trim().toLowerCase();
}

/**
 * Resolve o asset de uma cena SOMENTE entre os já importados (por id,
 * nome ou basename do path). Nunca inventa asset: sem match, undefined.
 */
export function resolveNovelinhaAsset(
  scene: NovelinhaScene,
  assets: MediaAsset[],
): MediaAsset | undefined {
  if (scene.assetId) {
    const byId = assets.find(asset => asset.id === scene.assetId);
    if (byId) return byId;
  }
  const wanted = scene.assetName ?? scene.path;
  if (!wanted) return undefined;
  const normalized = normalizeAssetName(wanted);
  return assets.find(asset =>
    normalizeAssetName(asset.name) === normalized
    || normalizeAssetName(asset.originalName) === normalized
    || asset.relativePath === wanted);
}

/** Trim da fonte da cena: início/fim resolvidos (fim pode faltar sem asset). */
export function novelinhaSceneSourceRange(
  scene: NovelinhaScene,
  asset?: MediaAsset,
): { sourceStartMs: number; sourceEndMs: number | undefined; durationMs: number | undefined } {
  const sourceStartMs = Math.max(0, Math.round(scene.sourceStartMs ?? 0));
  let sourceEndMs: number | undefined;
  if (scene.sourceEndMs !== undefined) sourceEndMs = Math.round(scene.sourceEndMs);
  else if (scene.durationMs !== undefined) sourceEndMs = sourceStartMs + Math.round(scene.durationMs);
  else if (asset?.durationMs && asset.durationMs > 0) sourceEndMs = Math.round(asset.durationMs);
  return {
    sourceStartMs,
    sourceEndMs,
    durationMs: sourceEndMs === undefined ? undefined : sourceEndMs - sourceStartMs,
  };
}

function sceneLabel(scene: NovelinhaScene, index: number): string {
  return `cena ${index + 1} ("${scene.id}")`;
}

/**
 * Valida o plano. Erros = não monta (trecho > 20 s, falante ausente/
 * desconhecido, personagem desconhecido, diálogo vazio com falante,
 * asset ausente quando `assets` é passado). Warnings = monta, mas a
 * consistência sofre (trecho > 10 s, bible incompleta, fala rápida
 * demais para a duração, gente demais em cena).
 *
 * Sem `assets` (fase de gerar os trechos fora), cena sem asset é só
 * warning — o prompt ainda pode ser gerado; na montagem vira erro.
 */
export function validateNovelinhaPlan(
  plan: NovelinhaPlan,
  assets?: MediaAsset[],
): NovelinhaValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!plan.title.trim()) errors.push('plano sem "title".');
  if (!plan.characters.length) errors.push("plano sem personagens (character bible vazia).");
  if (!plan.scenes.length) errors.push("plano sem cenas.");

  const characterIds = new Set<string>();
  for (const character of plan.characters) {
    if (!character.id.trim() || !character.name.trim()) {
      errors.push(`personagem sem "id"/"name" válido: ${JSON.stringify(character)}.`);
      continue;
    }
    if (characterIds.has(character.id)) {
      errors.push(`personagem com id duplicado "${character.id}" na bible.`);
    }
    characterIds.add(character.id);
    const missing = [
      !character.appearance && "appearance (fisionomia/cabelo/tamanho)",
      !character.wardrobe && "wardrobe (roupa fixa)",
      !character.voice && "voice (voz)",
      !character.referenceAssetName && !character.referencePath
        && "referência (referenceAssetName/referencePath)",
    ].filter(Boolean);
    if (missing.length) {
      warnings.push(
        `personagem "${character.name}" (${character.id}) sem ${missing.join(", ")} na bible — `
        + "é isso que segura rosto/cabelo/roupa entre os trechos.");
    }
    if (character.color && !/^#[0-9a-f]{6}$/i.test(character.color)) {
      warnings.push(`personagem "${character.name}" com color "${character.color}" inválida (use #rrggbb); uma cor de reserva será usada na legenda.`);
    }
  }

  const sceneIds = new Set<string>();
  const usedCharacterIds = new Set<string>();
  plan.scenes.forEach((scene, index) => {
    const label = sceneLabel(scene, index);
    if (sceneIds.has(scene.id)) errors.push(`${label}: id de cena duplicado.`);
    sceneIds.add(scene.id);

    const inScene = scene.characterIds?.length
      ? scene.characterIds
      : scene.speakerId ? [scene.speakerId] : [];
    for (const id of inScene) {
      usedCharacterIds.add(id);
      if (!characterIds.has(id)) {
        errors.push(`${label}: personagem "${id}" em cena não existe na bible.`);
      }
    }
    if (scene.speakerId) {
      usedCharacterIds.add(scene.speakerId);
      if (!characterIds.has(scene.speakerId)) {
        errors.push(`${label}: falante "${scene.speakerId}" não existe na bible.`);
      } else if (scene.characterIds?.length && !scene.characterIds.includes(scene.speakerId)) {
        errors.push(`${label}: falante "${scene.speakerId}" não está em characterIds — quem fala precisa estar em cena.`);
      }
      if (!scene.dialogue?.trim()) {
        errors.push(`${label}: falante "${scene.speakerId}" sem "dialogue" — informe a fala exata ou tire o speakerId (cena muda).`);
      }
    } else if (scene.dialogue?.trim()) {
      errors.push(`${label}: tem "dialogue" mas nenhum "speakerId" — um único falante por trecho; diga quem fala.`);
    }
    if (!inScene.length) {
      warnings.push(`${label}: nenhum personagem em cena (characterIds/speakerId vazios).`);
    }
    if (inScene.length > NOVELINHA_MAX_CHARACTERS_PER_SCENE) {
      warnings.push(
        `${label}: ${inScene.length} personagens em cena (máximo recomendado ${NOVELINHA_MAX_CHARACTERS_PER_SCENE}) — `
        + "quanto mais gente, mais o gerador troca rosto/boca; considere dividir o trecho.");
    }

    const asset = assets ? resolveNovelinhaAsset(scene, assets) : undefined;
    const hasAssetRef = !!(scene.assetId || scene.assetName || scene.path);
    if (assets && !asset) {
      errors.push(hasAssetRef
        ? `${label}: asset "${scene.assetName ?? scene.path ?? scene.assetId}" não está na biblioteca (importe o trecho gerado ou corrija o nome/path) — nada foi montado.`
        : `${label}: sem asset (informe "path", "assetName" ou "assetId" do trecho gerado) — nada foi montado.`);
    } else if (!assets && !hasAssetRef) {
      warnings.push(`${label}: ainda sem asset — ok para gerar o prompt, mas a montagem exige o trecho importado.`);
    }
    if (asset?.kind === "audio") {
      errors.push(`${label}: asset "${asset.name}" é áudio; trecho de novelinha precisa ser vídeo (ou imagem).`);
    } else if (asset?.kind === "image") {
      warnings.push(`${label}: asset "${asset.name}" é imagem parada, não vídeo gerado.`);
    }

    const { sourceStartMs, sourceEndMs, durationMs } = novelinhaSceneSourceRange(scene, asset);
    if (scene.sourceEndMs !== undefined && scene.sourceEndMs <= sourceStartMs) {
      errors.push(`${label}: sourceEndMs (${scene.sourceEndMs}) precisa ser maior que sourceStartMs (${sourceStartMs}).`);
    }
    if (durationMs !== undefined && durationMs <= 0) {
      errors.push(`${label}: duração inválida (${durationMs} ms).`);
    }
    if (durationMs !== undefined && durationMs > NOVELINHA_MAX_CLIP_MS) {
      errors.push(
        `${label}: trecho de ${(durationMs / 1000).toFixed(1)}s passa do teto de 20s por trecho — `
        + "divida em trechos menores (um falante por trecho) para o personagem não derivar.");
    } else if (durationMs !== undefined && durationMs > NOVELINHA_PREFERRED_MAX_CLIP_MS) {
      warnings.push(
        `${label}: trecho de ${(durationMs / 1000).toFixed(1)}s; prefira 5–10s por trecho `
        + "(teto 20s) para segurar fisionomia/cabelo/boca certa.");
    }
    if (asset?.durationMs && sourceEndMs !== undefined && sourceEndMs > asset.durationMs) {
      errors.push(
        `${label}: trim pede até ${sourceEndMs} ms, mas o asset "${asset.name}" só tem ${Math.round(asset.durationMs)} ms.`);
    }
    if (durationMs === undefined && assets && asset && !asset.durationMs) {
      errors.push(`${label}: duração desconhecida (asset sem duração e cena sem durationMs/sourceEndMs).`);
    }

    if (scene.dialogue?.trim() && durationMs !== undefined && durationMs > 0) {
      const words = scene.dialogue.trim().split(/\s+/).filter(Boolean).length;
      const rate = words / (durationMs / 1000);
      if (rate > NOVELINHA_WORDS_PER_SECOND * 1.15) {
        warnings.push(
          `${label}: diálogo de ${words} palavras em ${(durationMs / 1000).toFixed(1)}s `
          + `(${rate.toFixed(1)} palavras/s; confortável ≈ ${NOVELINHA_WORDS_PER_SECOND}/s, `
          + `≈ ${(words / NOVELINHA_WORDS_PER_SECOND).toFixed(1)}s de fala) — encurte a fala ou alongue o trecho (≤ 20s).`);
      }
    }
  });

  for (const character of plan.characters) {
    if (!usedCharacterIds.has(character.id)) {
      warnings.push(`personagem "${character.name}" (${character.id}) está na bible mas não aparece em nenhuma cena.`);
    }
  }
  return { errors, warnings };
}

function bibleLines(character: NovelinhaCharacter, isSpeaker: boolean): string[] {
  const lines = [`- ${character.name} (id: ${character.id})${isSpeaker ? " — FALANTE deste trecho" : ""}`];
  if (character.appearance) lines.push(`  Aparência (trava): ${character.appearance}`);
  if (character.wardrobe) lines.push(`  Roupa (trava, não muda): ${character.wardrobe}`);
  if (character.voice) lines.push(`  Voz: ${character.voice}`);
  const reference = character.referencePath ?? character.referenceAssetName;
  if (reference) {
    lines.push(`  Referência visual: use a imagem "${reference}" como trava de identidade deste personagem.`);
  }
  return lines;
}

/**
 * Prompt de geração de UM trecho curto, para gerar fora do Nova (só o
 * vídeo; texto/legenda nascem na montagem). Carrega a bible completa de
 * quem está em cena, a trava de consistência e a regra de boca: só o
 * falante fala e move a boca; os demais, boca fechada e silêncio.
 */
export function buildNovelinhaScenePrompt(plan: NovelinhaPlan, scene: NovelinhaScene): string {
  const characters = novelinhaSceneCharacters(plan, scene);
  const speaker = characters.find(character => character.id === scene.speakerId);
  const others = characters.filter(character => character.id !== scene.speakerId);
  const { durationMs } = novelinhaSceneSourceRange(scene);
  const durationLabel = durationMs !== undefined && durationMs > 0
    ? `${(durationMs / 1000).toFixed(durationMs % 1000 === 0 ? 0 : 1)} segundos`
    : "no máximo 10 segundos";
  const episodeLabel = plan.episode !== undefined ? ` — episódio ${plan.episode}` : "";

  const lines: string[] = [
    `Vídeo vertical 9:16, um único plano contínuo sem cortes, duração alvo de ${durationLabel} (nunca passar de 20s).`,
    `Novelinha "${plan.title}"${episodeLabel}, cena "${scene.id}". Gere SOMENTE o vídeo: sem texto, sem legenda, sem título, sem logo e sem marca d'água na imagem (os textos entram depois, na montagem).`,
  ];
  if (scene.setting) lines.push(`Cenário: ${scene.setting}`);
  if (scene.camera) lines.push(`Câmera: ${scene.camera}`);
  if (scene.action) lines.push(`Ação: ${scene.action}`);
  if (scene.emotion) lines.push(`Emoção do momento: ${scene.emotion}`);
  lines.push("", "Personagens em cena (character bible — siga à risca):");
  for (const character of characters) {
    lines.push(...bibleLines(character, character.id === scene.speakerId));
  }
  lines.push(
    "",
    "TRAVA DE CONSISTÊNCIA: cada personagem mantém exatamente o mesmo rosto/fisionomia, "
    + "mesmo tamanho e proporção do corpo, mesmo cabelo (cor, estilo e comprimento) e mesma roupa "
    + "da bible/referência durante todo o trecho. Não adicione nem remova personagens, não troque "
    + "quem é quem, não mude idade nem espécie de ninguém.",
  );
  if (speaker && scene.dialogue?.trim()) {
    lines.push(
      "",
      `FALA (um único falante): SOMENTE ${speaker.name} fala, dizendo exatamente, em português brasileiro: "${scene.dialogue.trim()}"`,
      `Só a boca de ${speaker.name} se move, sincronizada com essa fala${speaker.voice ? ` (voz: ${speaker.voice})` : ""}.`,
    );
    if (others.length) {
      lines.push(
        `${others.map(character => character.name).join(", ")} NÃO falam: boca fechada o tempo todo, `
        + "em silêncio, apenas reagindo com expressão corporal/facial discreta. Nenhuma outra voz no áudio.",
      );
    }
  } else {
    lines.push(
      "",
      "Cena muda: NINGUÉM fala. Todas as bocas fechadas o tempo todo, sem voz alguma no áudio "
      + "(só ambiente, se houver).",
    );
  }
  return lines.join("\n");
}

/** Prompts de todas as cenas, na ordem do plano. */
export function buildNovelinhaPrompts(plan: NovelinhaPlan): NovelinhaScenePrompt[] {
  return plan.scenes.map(scene => ({
    sceneId: scene.id,
    prompt: buildNovelinhaScenePrompt(plan, scene),
  }));
}

function characterColor(plan: NovelinhaPlan, character: NovelinhaCharacter): string {
  if (character.color && /^#[0-9a-f]{6}$/i.test(character.color)) return character.color;
  const index = Math.max(0, plan.characters.findIndex(item => item.id === character.id));
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function captionLayer(
  id: string,
  clipId: string,
  text: string,
  accent: string,
  startMs: number,
  endMs: number,
): MotionGraphic {
  return {
    id,
    sourceClipId: clipId,
    isCaption: true,
    captionMode: "source",
    captionEnglish: text,
    captionTranslation: "",
    captionWords: [],
    captionBackgroundColor: "#0b1425",
    captionBackgroundOpacity: 0.82,
    captionWidth: NOVELINHA_CAPTION.width,
    captionPaddingEm: 0.32,
    text,
    icon: "",
    fontFamily: "Arial",
    fontWeight: 900,
    textAlign: "center",
    startMs,
    endMs,
    durationMs: endMs - startMs,
    entranceDurationMs: 0,
    preset: "none",
    typewriterDurationMs: 1500,
    color: "#ffffff",
    accent,
    fontSize: NOVELINHA_CAPTION.fontSize,
    x: NOVELINHA_CAPTION.x,
    y: NOVELINHA_CAPTION.y,
    sound: "none",
    soundId: "",
    soundVolume: 80,
    visible: true,
  };
}

function overlayTextLayer(
  id: string,
  text: string,
  accent: string,
  startMs: number,
  endMs: number,
  y: number,
  fontSize: number,
): MotionGraphic {
  return {
    id,
    text,
    icon: "",
    fontFamily: "Arial",
    fontWeight: 900,
    textAlign: "center",
    startMs,
    endMs,
    durationMs: endMs - startMs,
    entranceDurationMs: 0,
    preset: "none",
    typewriterDurationMs: 1500,
    color: "#ffffff",
    accent,
    fontSize,
    x: SAFE_CENTER_X,
    y,
    sound: "none",
    soundId: "",
    soundVolume: 80,
    visible: true,
  };
}

/**
 * Monta a novelinha: clipes sequenciais sem buraco (trim da fonte
 * respeitado), uma legenda estática por fala (nome do falante em destaque
 * na cor dele + diálogo, safe area, `sourceClipId` ligando ao clipe) e
 * hook/end card opcionais como textos sobre o 1º/último trecho.
 *
 * Com qualquer erro de validação, devolve clips/motion vazios — montagem
 * parcial nunca acontece. Ids estáveis prefixados `novelinha-`
 * (namespace do plano quando há `plan.id`) para reenvio idempotente.
 */
export function buildNovelinhaAssembly(
  plan: NovelinhaPlan,
  assets: MediaAsset[],
  options: { startMs?: number } = {},
): NovelinhaAssembly {
  const prompts = buildNovelinhaPrompts(plan);
  const startMs = Math.max(0, Math.round(options.startMs ?? plan.startMs ?? 0));
  const { errors, warnings } = validateNovelinhaPlan(plan, assets);
  if (errors.length) {
    return { clips: [], motion: [], startMs, endMs: startMs, totalMs: 0, prompts, errors, warnings };
  }

  const prefix = novelinhaIdPrefix(plan);
  const byId = new Map(plan.characters.map(character => [character.id, character]));
  const clips: TimelineClip[] = [];
  const motion: MotionGraphic[] = [];
  let cursor = startMs;

  plan.scenes.forEach((scene, index) => {
    const asset = resolveNovelinhaAsset(scene, assets)!;
    const { sourceStartMs, sourceEndMs } = novelinhaSceneSourceRange(scene, asset);
    const end = sourceEndMs!;
    const durationMs = end - sourceStartMs;
    const sceneSlug = novelinhaSlug(scene.id) || `cena-${index + 1}`;
    const clipId = `${prefix}clip-${sceneSlug}`;
    clips.push({
      id: clipId,
      assetId: asset.id,
      sourceStartMs,
      sourceEndMs: end,
      sourceDurationMs: asset.durationMs && asset.durationMs > 0
        ? Math.round(asset.durationMs)
        : end,
      timelineStartMs: cursor,
      volume: 100,
      muted: false,
      cameraMotion: "none",
      transitionMs: 0,
      transitionType: "fade-black",
    });
    const speaker = scene.speakerId ? byId.get(scene.speakerId) : undefined;
    if (speaker && scene.dialogue?.trim()) {
      motion.push(captionLayer(
        `${prefix}caption-${sceneSlug}`,
        clipId,
        `*${speaker.name}:* ${scene.dialogue.trim()}`,
        characterColor(plan, speaker),
        cursor,
        cursor + durationMs,
      ));
    }
    cursor += durationMs;
  });

  const totalMs = cursor - startMs;
  const firstDuration = clips.length
    ? clips[0].sourceEndMs - clips[0].sourceStartMs
    : 0;
  const lastDuration = clips.length
    ? clips[clips.length - 1].sourceEndMs - clips[clips.length - 1].sourceStartMs
    : 0;
  if (plan.hookText?.trim() && clips.length) {
    const hookMs = Math.min(
      firstDuration,
      Math.max(300, Math.round(plan.hookDurationMs ?? 2500)),
    );
    motion.push(overlayTextLayer(
      `${prefix}hook`, plan.hookText.trim(), "#ff8a1e",
      startMs, startMs + hookMs, 15, 64,
    ));
  }
  if (plan.endCardText?.trim() && clips.length) {
    const endMs = Math.min(
      lastDuration,
      Math.max(300, Math.round(plan.endCardDurationMs ?? 2500)),
    );
    motion.push(overlayTextLayer(
      `${prefix}end-card`, plan.endCardText.trim(), "#ff8a1e",
      cursor - endMs, cursor, 20, 64,
    ));
  }

  return { clips, motion, startMs, endMs: cursor, totalMs, prompts, errors: [], warnings };
}
