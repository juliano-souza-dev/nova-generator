/**
 * Pré-composições (estilo After Effects), modelo puro.
 *
 * Uma **definição** (`PrecompDefinition`) agrupa camadas — textos
 * (`MotionGraphic`, sem legendas), elementos (`MotionElement`, sem barra de
 * progresso; objetos nulos entram e o parenting interno é preservado) e
 * imagens sobrepostas (`ImageOverlay`) — com tempos RELATIVOS ao início da
 * pré-composição (0 = começo dela). Uma definição pode conter instâncias de
 * outras definições (aninhamento), mas nunca de si mesma, direta ou
 * indiretamente: ciclo é rejeitado na validação/ops e removido no normalize
 * da persistência.
 *
 * Uma **instância** (`PrecompInstance`) coloca a definição na timeline:
 * `startMs` + transform próprio (`x`/`y` em % do canvas, `scale`,
 * `rotation` em graus, `opacity` 0..1) + keyframes da instância (tempos
 * relativos ao `startMs` dela, ver keyframes.ts). A mesma definição pode
 * ser instanciada várias vezes (template); editar a definição reflete em
 * todas as instâncias, porque preview e export renderizam pela EXPANSÃO
 * (flatten), nunca por um caminho de render novo.
 *
 * Semântica do transform da instância: ela vira um **pai virtual** (objeto
 * nulo invisível, parenting.ts) com âncora de repouso no centro do canvas
 * (50%, 50%). Com `x: 50, y: 50, scale: 1, rotation: 0` a expansão é
 * identidade — as camadas aparecem onde foram desenhadas. Mover `x`/`y`
 * desloca o conjunto; `scale`/`rotation` giram/ampliam ao redor da âncora
 * atual; escala e opacidade multiplicam as das camadas (preset/entrada e
 * keyframes internos inclusos), rotação soma. Keyframes de `x`/`y` da
 * instância são posições absolutas da âncora (substituem `x`/`y`, como nas
 * camadas); keyframes de `scale`/`opacity` multiplicam a base e os de
 * `rotation` somam. O parenting interno compõe por dentro do pai virtual
 * (camada -> nulo interno -> instância).
 *
 * Expansão determinística (`expandPrecompInstances`): ids derivados
 * estáveis `<instância>::<camada>` (aninhado: `<externa>::<interna>::
 * <camada>`), tempos deslocados pelo `startMs` acumulado das instâncias e
 * `parentId` remapeado para o pai interno derivado ou para o nulo virtual
 * `precomp-instance:<instância>`. `textOverrides` da instância troca o
 * texto de camadas diretas da definição (texto ou título/faixa) por id da
 * camada — é o que permite reusar um card trocando só a expressão.
 *
 * Este módulo é puro (sem React/Tauri). Persistência: campos `precomps` e
 * `precompInstances` do payload da timeline (timeline/persistence.ts);
 * definição/instância inválida cai no normalize sem quebrar a timeline.
 */

import type { MotionGraphic, MotionPreset } from "./model";
import { normalizeStoredMotionElements } from "./elements";
import type { MotionElement } from "./elements";
import type { ImageOverlay } from "../image-overlays/model";
import { normalizeKeyframes } from "./keyframes";
import type { LayerKeyframes } from "./keyframes";
import { normalizeEffects } from "./effects";
import { normalizeColorGrade } from "./color-grade";
import { normalizeRigTag } from "./rig";
import { normalizeExpressions, summarizeExpressions } from "./expressions";
import type { LayerExpression } from "./expressions";
export type { LayerExpression } from "./expressions";
import { normalizeParentLinks } from "./parenting";

export type PrecompLayer =
  | { type: "text"; layer: MotionGraphic }
  | { type: "element"; layer: MotionElement }
  | { type: "image"; layer: ImageOverlay }
  | { type: "precomp"; instance: PrecompInstance };

export type PrecompDefinition = {
  id: string;
  name: string;
  /** Derivada das camadas (maior fim relativo); recalculada no normalize. */
  durationMs: number;
  layers: PrecompLayer[];
};

export type PrecompInstance = {
  id: string;
  precompId: string;
  startMs: number;
  /** Âncora atual em % do canvas; 50/50 = identidade (ver cabeçalho). */
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  visible?: boolean;
  /** Keyframes da instância, tempos relativos ao startMs dela. */
  keyframes?: LayerKeyframes;
  /** Expressões da instância (expressions.ts), via nulo virtual. */
  expressions?: LayerExpression[];
  /** Texto por camada direta da definição: { [layerId]: "novo texto" }. */
  textOverrides?: Record<string, string>;
};

/** Tetos de proteção (persistência/expressões do FFmpeg). */
export const MAX_PRECOMPS = 64;
export const MAX_PRECOMP_LAYERS = 64;
export const MAX_PRECOMP_INSTANCES = 128;
export const MAX_PRECOMP_DEPTH = 4;
export const MAX_EXPANDED_LAYERS = 512;

const MAX_TIME_MS = 24 * 3600 * 1000;
const PRESETS: MotionPreset[] = ["none", "pop", "slide", "zoom", "typewriter", "impact", "composition", "words", "letters", "words-slide"];
const SOUNDS = ["pop", "whoosh", "impact", "click", "none"] as const;
const ENTRANCE_ANIMATIONS = ["none", "fade", "slide-left", "slide-right", "slide-up", "slide-down"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Id derivado estável de uma camada expandida. */
export function expandedLayerId(instanceId: string, layerId: string): string {
  return `${instanceId}::${layerId}`;
}

/** Id do objeto nulo virtual que carrega o transform da instância. */
export function precompVirtualNullId(instancePath: string): string {
  return `precomp-instance:${instancePath}`;
}

export function precompLayerId(layer: PrecompLayer): string {
  return layer.type === "precomp" ? layer.instance.id : layer.layer.id;
}

export function precompLayerStartMs(layer: PrecompLayer): number {
  return layer.type === "precomp" ? layer.instance.startMs : layer.layer.startMs;
}

/* ------------------------------------------------------------------ */
/* Normalize (persistência/ops): inválido cai, o resto fica intacto.  */
/* ------------------------------------------------------------------ */

function normalizeTextLayer(raw: unknown): MotionGraphic | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  if (raw.isCaption === true) return null; // legendas não entram em precomp
  const item = raw as unknown as MotionGraphic;
  const startMs = clamp(Number(item.startMs), 0, MAX_TIME_MS, 0);
  const endMs = Math.max(startMs + 100, clamp(Number(item.endMs), 0, MAX_TIME_MS, startMs + 3000));
  const { sourceClipId: _clip, captionWords: _words, captionEnglish: _en, captionTranslation: _pt, ...rest } = item;
  return {
    ...rest,
    id: item.id,
    isCaption: false,
    text: typeof item.text === "string" ? item.text.slice(0, 1000) : "",
    startMs: Math.round(startMs),
    endMs: Math.round(endMs),
    durationMs: Math.round(endMs - startMs),
    x: clamp(Number(item.x), -100, 200, 50),
    y: clamp(Number(item.y), -100, 200, 50),
    fontSize: clamp(Number(item.fontSize), 8, 400, 72),
    color: typeof item.color === "string" && item.color ? item.color : "#ffffff",
    accent: typeof item.accent === "string" && item.accent ? item.accent : "#65d6c0",
    preset: PRESETS.includes(item.preset) && item.preset !== "composition" ? item.preset : "pop",
    sound: SOUNDS.includes(item.sound) ? item.sound : "none",
    visible: item.visible !== false,
    keyframes: normalizeKeyframes(item.keyframes),
    effects: normalizeEffects(item.effects),
    expressions: normalizeExpressions(item.expressions),
    parentId: typeof item.parentId === "string" && item.parentId ? item.parentId : undefined,
  };
}

function normalizeImageLayer(raw: unknown): ImageOverlay | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  if (typeof raw.assetId !== "string" || !raw.assetId) return null;
  const item = raw as unknown as ImageOverlay;
  const startMs = clamp(Number(item.startMs), 0, MAX_TIME_MS, 0);
  const endMs = Math.max(startMs + 100, clamp(Number(item.endMs), 0, MAX_TIME_MS, startMs + 3000));
  return {
    ...item,
    id: item.id,
    assetId: item.assetId,
    startMs: Math.round(startMs),
    endMs: Math.round(endMs),
    x: clamp(Number(item.x), -100, 200, 50),
    y: clamp(Number(item.y), -100, 200, 50),
    width: clamp(Number(item.width), 8, 2160, 420),
    height: clamp(Number(item.height), 8, 3840, 420),
    soundVolume: clamp(Number(item.soundVolume), 0, 100, 80),
    visible: item.visible !== false,
    entranceAnimation: ENTRANCE_ANIMATIONS.includes(item.entranceAnimation as (typeof ENTRANCE_ANIMATIONS)[number])
      ? item.entranceAnimation
      : "none",
    effects: normalizeEffects(item.effects),
    colorGrade: normalizeColorGrade(item.colorGrade),
    rig: normalizeRigTag(item.rig),
    parentId: typeof item.parentId === "string" && item.parentId ? item.parentId : undefined,
  };
}

/** Instância normalizada; `knownPrecompIds` (quando dado) filtra referência. */
export function normalizePrecompInstance(
  raw: unknown,
  knownPrecompIds?: ReadonlySet<string>,
): PrecompInstance | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || !raw.id) return null;
  if (typeof raw.precompId !== "string" || !raw.precompId) return null;
  if (knownPrecompIds && !knownPrecompIds.has(raw.precompId)) return null;
  let textOverrides: Record<string, string> | undefined;
  if (isRecord(raw.textOverrides)) {
    const entries = Object.entries(raw.textOverrides)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .slice(0, MAX_PRECOMP_LAYERS)
      .map(([key, value]) => [key, value.slice(0, 1000)] as const);
    if (entries.length) textOverrides = Object.fromEntries(entries);
  }
  return {
    id: raw.id,
    precompId: raw.precompId,
    startMs: Math.round(clamp(Number(raw.startMs), 0, MAX_TIME_MS, 0)),
    x: clamp(Number(raw.x), -100, 200, 50),
    y: clamp(Number(raw.y), -100, 200, 50),
    scale: clamp(Number(raw.scale), 0, 10, 1),
    rotation: clamp(Number(raw.rotation), -3600, 3600, 0),
    opacity: clamp(Number(raw.opacity), 0, 1, 1),
    visible: raw.visible !== false,
    keyframes: normalizeKeyframes(raw.keyframes),
    expressions: normalizeExpressions(raw.expressions),
    textOverrides,
  };
}

function normalizeLayers(
  rawLayers: unknown,
  knownPrecompIds: ReadonlySet<string>,
): PrecompLayer[] {
  if (!Array.isArray(rawLayers)) return [];
  const layers: PrecompLayer[] = [];
  const seen = new Set<string>();
  const rawElements: unknown[] = [];
  for (const raw of rawLayers.slice(0, MAX_PRECOMP_LAYERS)) {
    if (!isRecord(raw)) continue;
    if (raw.type === "text") {
      const layer = normalizeTextLayer(raw.layer);
      if (!layer || seen.has(layer.id)) continue;
      seen.add(layer.id);
      layers.push({ type: "text", layer });
    } else if (raw.type === "image") {
      const layer = normalizeImageLayer(raw.layer);
      if (!layer || seen.has(layer.id)) continue;
      seen.add(layer.id);
      layers.push({ type: "image", layer });
    } else if (raw.type === "element") {
      // Normalizados em conjunto abaixo (parenting interno entre elementos).
      if (!isRecord(raw.layer) || typeof raw.layer.id !== "string" || seen.has(raw.layer.id)) continue;
      if (raw.layer.kind === "progress-bar") continue; // barra é do vídeo todo
      seen.add(raw.layer.id);
      rawElements.push(raw.layer);
      layers.push({ type: "element", layer: raw.layer as unknown as MotionElement });
    } else if (raw.type === "precomp") {
      const instance = normalizePrecompInstance(raw.instance, knownPrecompIds);
      if (!instance || seen.has(instance.id)) continue;
      seen.add(instance.id);
      layers.push({ type: "precomp", instance });
    }
  }
  const elements = normalizeStoredMotionElements(rawElements);
  const elementById = new Map(elements.map(element => [element.id, element]));
  const normalized = layers.flatMap((layer): PrecompLayer[] => {
    if (layer.type !== "element") return [layer];
    const element = elementById.get(layer.layer.id);
    return element ? [{ type: "element", layer: element }] : [];
  });
  // Pai só vale se for um nulo INTERNO da definição (parenting externo não
  // entra na pré-composição); inválido/ciclo cai sem derrubar a camada.
  const internalElements = normalized
    .filter((layer): layer is Extract<PrecompLayer, { type: "element" }> => layer.type === "element")
    .map(layer => layer.layer);
  return normalized.map(layer => {
    if (layer.type === "text") {
      return { type: "text", layer: normalizeParentLinks([layer.layer], internalElements)[0] };
    }
    if (layer.type === "image") {
      return { type: "image", layer: normalizeParentLinks([layer.layer], internalElements)[0] };
    }
    return layer;
  });
}

/** Duração derivada (camada aninhada usa a duração da definição dela). */
export function precompDurationMs(
  definition: PrecompDefinition,
  definitionsById: ReadonlyMap<string, PrecompDefinition>,
  seen: ReadonlySet<string> = new Set(),
): number {
  let duration = 0;
  for (const layer of definition.layers) {
    if (layer.type === "precomp") {
      const child = definitionsById.get(layer.instance.precompId);
      if (!child || seen.has(child.id)) continue;
      const childDuration = precompDurationMs(child, definitionsById, new Set([...seen, definition.id]));
      duration = Math.max(duration, layer.instance.startMs + childDuration);
    } else {
      duration = Math.max(duration, layer.layer.endMs);
    }
  }
  return Math.round(duration);
}

/**
 * Caminho do ciclo de aninhamento (ex.: ["a", "b", "a"]) ou null.
 * Definição dentro de si mesma, direta ou indiretamente, é ciclo.
 */
export function findPrecompCycle(
  definitions: ReadonlyArray<PrecompDefinition>,
): string[] | null {
  const byId = new Map(definitions.map(definition => [definition.id, definition]));
  const visit = (id: string, path: string[]): string[] | null => {
    if (path.includes(id)) return [...path, id];
    const definition = byId.get(id);
    if (!definition) return null;
    for (const layer of definition.layers) {
      if (layer.type !== "precomp") continue;
      const cycle = visit(layer.instance.precompId, [...path, id]);
      if (cycle) return cycle;
    }
    return null;
  };
  for (const definition of definitions) {
    const cycle = visit(definition.id, []);
    if (cycle) return cycle;
  }
  return null;
}

export type PrecompValidation = { ok: true } | { ok: false; error: string };

/** Valida uma definição contra as demais (referências e ciclo). */
export function validatePrecompDefinition(
  definition: PrecompDefinition,
  others: ReadonlyArray<PrecompDefinition>,
): PrecompValidation {
  if (!definition.id) return { ok: false, error: "A pré-composição precisa de um id." };
  if (!definition.name.trim()) return { ok: false, error: "A pré-composição precisa de um nome." };
  if (!definition.layers.length) {
    return { ok: false, error: `A pré-composição "${definition.name}" está sem camadas válidas (legendas e barra de progresso não entram).` };
  }
  const known = new Set([...others.map(item => item.id), definition.id]);
  for (const layer of definition.layers) {
    if (layer.type === "precomp" && !known.has(layer.instance.precompId)) {
      return { ok: false, error: `A pré-composição "${definition.name}" referencia "${layer.instance.precompId}", que não existe.` };
    }
  }
  const cycle = findPrecompCycle([...others.filter(item => item.id !== definition.id), definition]);
  if (cycle) {
    return { ok: false, error: `Pré-composição dentro de si mesma criaria um ciclo (${cycle.join(" → ")}).` };
  }
  return { ok: true };
}

/**
 * Normaliza definições persistidas: id/nome/camadas inválidos caem,
 * referência aninhada desconhecida cai, a camada que fecha um ciclo cai
 * (o resto da definição fica) e a duração é recalculada.
 */
export function normalizeStoredPrecomps(parsed: unknown): PrecompDefinition[] {
  if (!Array.isArray(parsed)) return [];
  const rawDefinitions = parsed
    .filter((raw): raw is Record<string, unknown> =>
      isRecord(raw) && typeof raw.id === "string" && !!raw.id)
    .slice(0, MAX_PRECOMPS);
  const knownIds = new Set(rawDefinitions.map(raw => raw.id as string));
  const seen = new Set<string>();
  let definitions: PrecompDefinition[] = [];
  for (const raw of rawDefinitions) {
    const id = raw.id as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const layers = normalizeLayers(raw.layers, knownIds);
    if (!layers.length) continue;
    definitions.push({
      id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.slice(0, 120) : "Pré-composição",
      durationMs: 0,
      layers,
    });
  }
  // Remove, uma a uma, as camadas aninhadas que fecham ciclo.
  for (let guard = 0; guard < MAX_PRECOMPS * MAX_PRECOMP_LAYERS; guard += 1) {
    const cycle = findPrecompCycle(definitions);
    if (!cycle) break;
    const [fromId, , ...rest] = cycle;
    const targetId = rest.length ? cycle[cycle.length - 2] : fromId;
    const closingId = cycle[cycle.length - 1];
    definitions = definitions.map(definition => definition.id === targetId
      ? {
          ...definition,
          layers: definition.layers.filter(layer =>
            !(layer.type === "precomp" && layer.instance.precompId === closingId)),
        }
      : definition);
  }
  definitions = definitions.filter(definition => definition.layers.length > 0);
  const byId = new Map(definitions.map(definition => [definition.id, definition]));
  return definitions.map(definition => ({
    ...definition,
    durationMs: precompDurationMs(definition, byId),
  })).filter(definition => definition.durationMs > 0);
}

/** Instâncias persistidas: referência a definição inexistente cai. */
export function normalizeStoredPrecompInstances(
  parsed: unknown,
  definitions: ReadonlyArray<PrecompDefinition>,
): PrecompInstance[] {
  if (!Array.isArray(parsed)) return [];
  const knownIds = new Set(definitions.map(definition => definition.id));
  const seen = new Set<string>();
  const instances: PrecompInstance[] = [];
  for (const raw of parsed.slice(0, MAX_PRECOMP_INSTANCES)) {
    const instance = normalizePrecompInstance(raw, knownIds);
    if (!instance || seen.has(instance.id)) continue;
    seen.add(instance.id);
    instances.push(instance);
  }
  return instances;
}

/* ------------------------------------------------------------------ */
/* Criação a partir de camadas existentes da timeline.                 */
/* ------------------------------------------------------------------ */

export type PrecompSourceLayers = {
  texts?: MotionGraphic[];
  elements?: MotionElement[];
  overlays?: ImageOverlay[];
};

/**
 * Agrupa camadas existentes numa definição: tempos rebased para o menor
 * `startMs` virar 0 (devolvido em `startMs`, para a instância ocupar o
 * mesmo lugar), keyframes/efeitos/parenting interno preservados, pai
 * externo removido. Legendas e barra de progresso são ignoradas.
 * Devolve null se nenhuma camada válida foi passada.
 */
export function createPrecompFromLayers(
  id: string,
  name: string,
  source: PrecompSourceLayers,
): { definition: PrecompDefinition; startMs: number } | null {
  const texts = (source.texts ?? []).filter(item => !item.isCaption);
  const elements = (source.elements ?? []).filter(item => item.kind !== "progress-bar");
  const overlays = source.overlays ?? [];
  const starts = [...texts, ...elements, ...overlays].map(item => item.startMs);
  if (!starts.length) return null;
  const startMs = Math.min(...starts);
  const shift = <T extends { startMs: number; endMs: number }>(item: T): T => ({
    ...clone(item),
    startMs: Math.round(item.startMs - startMs),
    endMs: Math.round(item.endMs - startMs),
  });
  const rawLayers: PrecompLayer[] = [
    ...elements.map(layer => ({ type: "element" as const, layer: shift(layer) })),
    ...overlays.map(layer => ({ type: "image" as const, layer: shift(layer) })),
    ...texts.map(layer => {
      const shifted = shift(layer);
      return { type: "text" as const, layer: { ...shifted, durationMs: shifted.endMs - shifted.startMs } };
    }),
  ];
  const layers = normalizeLayers(rawLayers, new Set());
  if (!layers.length) return null;
  const definition: PrecompDefinition = { id, name, durationMs: 0, layers };
  definition.durationMs = precompDurationMs(definition, new Map([[id, definition]]));
  if (definition.durationMs <= 0) return null;
  return { definition, startMs: Math.round(startMs) };
}

/** Instância nova com transform neutro (identidade) no tempo dado. */
export function createPrecompInstance(
  id: string,
  precompId: string,
  startMs: number,
): PrecompInstance {
  return {
    id, precompId,
    startMs: Math.max(0, Math.round(startMs)),
    x: 50, y: 50, scale: 1, rotation: 0, opacity: 1, visible: true,
  };
}

/* ------------------------------------------------------------------ */
/* Expansão (flatten) para preview e export.                           */
/* ------------------------------------------------------------------ */

export type ExpandedPrecomps = {
  texts: MotionGraphic[];
  elements: MotionElement[];
  overlays: ImageOverlay[];
  /** Id expandido -> id da instância de topo (seleção no preview). */
  instanceIdByLayerId: Record<string, string>;
  errors: string[];
};

function virtualNullElement(
  instance: PrecompInstance,
  definition: PrecompDefinition,
  instancePath: string,
  absoluteStartMs: number,
  parentNullId: string | undefined,
  durationMs: number,
): MotionElement {
  const keyframes: LayerKeyframes = {
    ...(instance.keyframes ?? {}),
    // Âncora de repouso fixa no centro; x/y (ou keyframes de x/y) são a
    // posição atual da âncora — é isso que desloca o conjunto.
    x: instance.keyframes?.x ?? [{ timeMs: 0, value: instance.x, easing: "linear" }],
    y: instance.keyframes?.y ?? [{ timeMs: 0, value: instance.y, easing: "linear" }],
  };
  return {
    id: precompVirtualNullId(instancePath),
    kind: "null",
    visible: false,
    text: `Pré-composição: ${definition.name}`,
    startMs: absoluteStartMs,
    endMs: absoluteStartMs + Math.max(100, durationMs),
    x: 50,
    y: 50,
    width: 48,
    height: 48,
    fontSize: 64,
    color: "#ffffff",
    accentColor: "#ffd23f",
    backgroundColor: "#6d28d9",
    opacity: instance.opacity,
    shape: "rounded-rect",
    entrance: "none",
    entranceDurationMs: 600,
    progressPosition: "bottom",
    glowEnabled: false,
    glowColor: "#22d3ee",
    glowRadius: 28,
    glowIntensity: 0.85,
    glowPulse: false,
    keyframes: normalizeKeyframes(keyframes),
    expressions: normalizeExpressions(instance.expressions),
    parentId: parentNullId,
    scale: instance.scale,
    rotation: instance.rotation,
  };
}

/**
 * Achata todas as instâncias em camadas comuns (textos/elementos/imagens
 * + um nulo virtual invisível por instância, que carrega o transform via
 * parenting). Preview e export consomem exatamente estas listas junto das
 * camadas soltas — nenhum caminho de render novo. Instância de definição
 * inexistente, ciclo ou aninhamento fundo demais viram erro e são
 * ignorados, sem derrubar o resto.
 */
export function expandPrecompInstances(
  definitions: ReadonlyArray<PrecompDefinition>,
  instances: ReadonlyArray<PrecompInstance>,
): ExpandedPrecomps {
  const byId = new Map(definitions.map(definition => [definition.id, definition]));
  const expanded: ExpandedPrecomps = {
    texts: [], elements: [], overlays: [], instanceIdByLayerId: {}, errors: [],
  };
  let layerCount = 0;

  const expand = (
    instance: PrecompInstance,
    topInstanceId: string,
    instancePath: string,
    timeOffsetMs: number,
    parentNullId: string | undefined,
    ancestorsVisible: boolean,
    chain: string[],
  ) => {
    const definition = byId.get(instance.precompId);
    if (!definition) {
      expanded.errors.push(`Instância "${instance.id}": pré-composição "${instance.precompId}" não existe.`);
      return;
    }
    if (chain.includes(definition.id)) {
      expanded.errors.push(`Pré-composição dentro de si mesma ignorada (${[...chain, definition.id].join(" → ")}).`);
      return;
    }
    if (chain.length >= MAX_PRECOMP_DEPTH) {
      expanded.errors.push(`Aninhamento de pré-composições fundo demais em "${definition.name}" (máximo ${MAX_PRECOMP_DEPTH}).`);
      return;
    }
    const absoluteStartMs = timeOffsetMs + instance.startMs;
    const durationMs = definition.durationMs > 0
      ? definition.durationMs
      : precompDurationMs(definition, byId);
    const nullId = precompVirtualNullId(instancePath);
    expanded.elements.push(virtualNullElement(
      instance, definition, instancePath, absoluteStartMs, parentNullId, durationMs,
    ));
    const visible = ancestorsVisible && instance.visible !== false;
    const parentFor = (internalParentId: string | undefined) => internalParentId
      ? expandedLayerId(instancePath, internalParentId)
      : nullId;

    for (const layer of definition.layers) {
      if (layerCount >= MAX_EXPANDED_LAYERS) {
        expanded.errors.push(`Expansão de pré-composições limitada a ${MAX_EXPANDED_LAYERS} camadas.`);
        return;
      }
      if (layer.type === "precomp") {
        expand(
          layer.instance,
          topInstanceId,
          expandedLayerId(instancePath, layer.instance.id),
          absoluteStartMs,
          nullId,
          visible,
          [...chain, definition.id],
        );
        continue;
      }
      layerCount += 1;
      const derivedId = expandedLayerId(instancePath, layer.layer.id);
      expanded.instanceIdByLayerId[derivedId] = topInstanceId;
      const startMs = absoluteStartMs + layer.layer.startMs;
      const endMs = absoluteStartMs + layer.layer.endMs;
      const layerVisible = visible && layer.layer.visible !== false;
      const override = instance.textOverrides?.[layer.layer.id];
      if (layer.type === "text") {
        expanded.texts.push({
          ...clone(layer.layer),
          id: derivedId,
          text: override ?? layer.layer.text,
          startMs,
          endMs,
          durationMs: endMs - startMs,
          visible: layerVisible,
          parentId: parentFor(layer.layer.parentId),
        });
      } else if (layer.type === "element") {
        expanded.elements.push({
          ...clone(layer.layer),
          id: derivedId,
          text: override ?? layer.layer.text,
          startMs,
          endMs,
          visible: layerVisible,
          parentId: parentFor(layer.layer.parentId),
        });
      } else {
        expanded.overlays.push({
          ...clone(layer.layer),
          id: derivedId,
          startMs,
          endMs,
          visible: layerVisible,
          parentId: parentFor(layer.layer.parentId),
        });
      }
    }
  };

  for (const instance of instances) {
    expand(instance, instance.id, instance.id, 0, undefined, true, []);
  }
  return expanded;
}

/** Resumo de uma definição para o ai-edit-state.json. */
export function summarizePrecomp(definition: PrecompDefinition) {
  return {
    id: definition.id,
    name: definition.name,
    durationMs: definition.durationMs,
    layers: definition.layers.map(layer => layer.type === "precomp"
      ? {
          type: layer.type,
          id: layer.instance.id,
          precompId: layer.instance.precompId,
          startMs: layer.instance.startMs,
        }
      : {
          type: layer.type,
          id: layer.layer.id,
          kind: layer.type === "element" ? layer.layer.kind : undefined,
          text: layer.type === "image" ? undefined : layer.layer.text.slice(0, 80),
          startMs: Math.round(layer.layer.startMs),
          endMs: Math.round(layer.layer.endMs),
          parentId: layer.layer.parentId ?? null,
        }),
  };
}

/** Resumo de uma instância para o ai-edit-state.json. */
export function summarizePrecompInstance(instance: PrecompInstance) {
  return {
    id: instance.id,
    precompId: instance.precompId,
    startMs: Math.round(instance.startMs),
    x: instance.x,
    y: instance.y,
    scale: instance.scale,
    rotation: instance.rotation,
    opacity: instance.opacity,
    visible: instance.visible !== false,
    keyframes: normalizeKeyframes(instance.keyframes),
    expressions: summarizeExpressions(instance.expressions),
    textOverrides: instance.textOverrides,
  };
}
