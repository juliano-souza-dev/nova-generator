/**
 * Null objects + parenting (estilo After Effects), modelo puro.
 *
 * Um **objeto nulo** é um elemento `kind: "null"` (ver elements.ts): camada
 * invisível — só um marcador no preview do editor, nunca desenhada no
 * export — com transform próprio (`x`/`y` em % do canvas 1080x1920,
 * `scale`, `rotation` em graus, `opacity` 0..1) e keyframes nas cinco
 * propriedades (keyframes.ts, tempos relativos ao `startMs` do nulo).
 *
 * **Parenting**: texto, elemento (exceto barra de progresso) e imagem
 * sobreposta podem ter `parentId` apontando para um nulo — e um nulo pode
 * ter outro nulo como pai (cadeia). Restringir o pai a nulos simplifica a
 * validação e evita pai com entrada/preset próprios; é a prática comum de
 * "null de câmera/controle" do After Effects.
 *
 * Semântica do transform (preview e export FFmpeg usam exatamente isto;
 * o export espelha em `ttk/commands/export/parenting.rs`):
 * - O `x`/`y` (e os keyframes de x/y) do filho continuam sendo a posição
 *   de *design* no canvas. O pai define um transform afim ao redor da sua
 *   âncora de repouso (o `x`/`y` base do nulo):
 *     mundo = âncoraAtual + R(rotação) · S(escala) · (design − âncoraRepouso)
 *   onde âncoraAtual/escala/rotação/opacidade já incluem os keyframes do
 *   nulo no instante. Com o nulo parado (escala 1, rotação 0, sem keyframe
 *   de posição) o transform é identidade: vincular não faz o filho pular.
 *   Mover o nulo (keyframe de x/y) desloca os filhos junto; escalar gira/
 *   amplia ao redor da âncora; a posição do filho é, portanto, relativa
 *   ao pai. Escala e opacidade do pai MULTIPLICAM as do filho (keyframe e
 *   preset/entrada inclusos); rotação SOMA.
 * - Cadeia: o transform do avô compõe sobre o do pai
 *   (`mundo = T_avô ∘ T_pai (design)`), então keyframes de qualquer
 *   ancestral animam todos os descendentes.
 * - O transform do pai vale durante toda a janela do filho, mesmo fora da
 *   janela do nulo na timeline (os keyframes seguram as pontas, como em
 *   keyframes.ts) e mesmo com o nulo oculto (`visible: false` só esconde
 *   o marcador). Quem limita a visibilidade é a janela do próprio filho.
 * - Ciclos e pai inválido (inexistente, não-nulo, o próprio filho, cadeia
 *   longa demais) são rejeitados na validação e removidos no normalize da
 *   persistência — nunca quebram o render.
 *
 * Truque de parallax / câmera falsa: crie dois nulos (ex.: "câmera-fundo"
 * e "câmera-frente"), vincule o fundo/imagem ao primeiro e os textos ao
 * segundo, e anime keyframes de x/y nos dois na mesma direção com
 * amplitudes diferentes (fundo anda pouco, frente anda mais — ou o
 * contrário). Como cada grupo segue o seu nulo, a cena ganha profundidade
 * sem mover camada por camada. Um único nulo "câmera" com todos os filhos
 * faz o pan/zoom conjunto da cena inteira.
 *
 * Este módulo é puro (sem React/Tauri) e estrutural: não importa os tipos
 * das camadas, só exige os campos abaixo — assim texto, elemento e imagem
 * reutilizam o mesmo `resolveTransform` no preview e no payload de export.
 */

import { sampleKeyframes } from "./keyframes";
import type { LayerKeyframes } from "./keyframes";
import { applyExpressions } from "./expressions";
import type {
  AudioEnvelope,
  ExpressionEnvelopeResolver,
  LayerExpression,
} from "./expressions";
export type { LayerExpression } from "./expressions";

export const CANVAS_WIDTH = 1080;
export const CANVAS_HEIGHT = 1920;

/** Teto da cadeia de pais (protege expressões do FFmpeg e ciclos). */
export const MAX_PARENT_DEPTH = 8;

/** Campos mínimos de um nulo (MotionElement com kind "null" satisfaz). */
export type NullLayer = {
  id: string;
  kind?: string;
  parentId?: string;
  /** Âncora de repouso, % do canvas. */
  x: number;
  y: number;
  startMs: number;
  /** Escala base (1 = neutra); keyframe de scale multiplica. */
  scale?: number;
  /** Rotação base em graus; keyframe de rotation soma. */
  rotation?: number;
  /** Opacidade base 0..1; keyframe de opacity multiplica. */
  opacity?: number;
  keyframes?: LayerKeyframes;
  /** Expressões do nulo (expressions.ts): entram no transform dele. */
  expressions?: LayerExpression[];
};

/** Campos mínimos de uma camada que pode ter pai. */
export type ParentableLayer = {
  id: string;
  parentId?: string;
  x: number;
  y: number;
  startMs: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
  keyframes?: LayerKeyframes;
  /** Expressões próprias (expressions.ts), antes do pai. */
  expressions?: LayerExpression[];
};

export type ParentsById = ReadonlyMap<string, NullLayer> | Record<string, NullLayer | undefined>;

/** Mapa id -> nulo a partir dos elementos (só kind "null" entra). */
export function nullParentsById(
  elements: ReadonlyArray<NullLayer & { kind?: string }>,
): Map<string, NullLayer> {
  const map = new Map<string, NullLayer>();
  for (const element of elements) {
    if (element.kind === "null") map.set(element.id, element);
  }
  return map;
}

function lookup(parentsById: ParentsById, id: string): NullLayer | undefined {
  return parentsById instanceof Map
    ? parentsById.get(id)
    : (parentsById as Record<string, NullLayer | undefined>)[id];
}

/**
 * Cadeia de pais do filho, do pai imediato até a raiz. Para em pai
 * inválido (inexistente/não-nulo), ciclo ou teto de profundidade —
 * o trecho válido até ali é o que compõe (normalize remove o resto).
 */
export function collectParentChain(
  layer: Pick<ParentableLayer, "id" | "parentId">,
  parentsById: ParentsById,
): NullLayer[] {
  const chain: NullLayer[] = [];
  const seen = new Set<string>([layer.id]);
  let parentId = layer.parentId;
  while (parentId && chain.length < MAX_PARENT_DEPTH) {
    if (seen.has(parentId)) break;
    const parent = lookup(parentsById, parentId);
    if (!parent || (parent.kind !== undefined && parent.kind !== "null")) break;
    seen.add(parent.id);
    chain.push(parent);
    parentId = parent.parentId;
  }
  return chain;
}

export type ParentValidation = { ok: true } | { ok: false; error: string };

/**
 * Valida vincular `childId` a `parentId` (null/undefined = desvincular,
 * sempre ok). Pai precisa ser um nulo existente, diferente do filho, sem
 * criar ciclo e sem estourar a profundidade máxima.
 */
export function validateParentAssignment(
  childId: string,
  parentId: string | null | undefined,
  parentsById: ParentsById,
): ParentValidation {
  if (!parentId) return { ok: true };
  if (parentId === childId) {
    return { ok: false, error: "Uma camada não pode ser pai dela mesma." };
  }
  const parent = lookup(parentsById, parentId);
  if (!parent || (parent.kind !== undefined && parent.kind !== "null")) {
    return { ok: false, error: `O pai "${parentId}" não é um objeto nulo existente.` };
  }
  const chain = collectParentChain({ id: childId, parentId }, parentsById);
  // Se a cadeia parou antes de esgotar os ancestrais, houve ciclo/teto.
  const last = chain[chain.length - 1];
  if (last?.parentId) {
    const next = lookup(parentsById, last.parentId);
    if (!next || (next.kind !== undefined && next.kind !== "null")) {
      return { ok: false, error: `A cadeia de pais contém um pai inválido ("${last.parentId}").` };
    }
    const rest = collectParentChain({ id: "__probe__", parentId: last.parentId }, parentsById);
    if (rest.some(item => item.id === childId) || last.parentId === childId) {
      return { ok: false, error: "Esse vínculo criaria um ciclo de pais." };
    }
    if (chain.length >= MAX_PARENT_DEPTH) {
      return { ok: false, error: `Cadeia de pais longa demais (máximo ${MAX_PARENT_DEPTH}).` };
    }
    return { ok: false, error: "Esse vínculo criaria um ciclo de pais." };
  }
  return { ok: true };
}

/** Transform afim composto dos pais: mundo(px) = [a b; c d]·design(px) + [tx, ty]. */
export type ParentTransform = {
  hasParent: boolean;
  /** Ids da cadeia, pai imediato primeiro. */
  chainIds: string[];
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
  /** Escala uniforme composta (produto das escalas dos pais). */
  scale: number;
  /** Rotação composta em graus (soma das rotações dos pais). */
  rotation: number;
  /** Opacidade composta 0..1 (produto das opacidades dos pais). */
  opacity: number;
};

const IDENTITY: ParentTransform = {
  hasParent: false, chainIds: [], a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0,
  scale: 1, rotation: 0, opacity: 1,
};

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

/**
 * Resolve o envelope de um pulse-audio para a camada dona que começa em
 * `ownerStartMs` (absoluto) — preview/export montam a partir dos clipes
 * (audio-envelope.ts). Sem resolvedor, pulse-audio vale 0.
 */
export type EnvelopeResolverForOwner = (
  ownerStartMs: number,
) => ExpressionEnvelopeResolver;

/** Transform de um único nulo no instante absoluto `timeMs`. */
function nullTransformAt(
  nullLayer: NullLayer,
  timeMs: number,
  envelopeFor?: EnvelopeResolverForOwner,
): ParentTransform {
  const relativeMs = timeMs - nullLayer.startMs;
  const keyframes = nullLayer.keyframes;
  // Base -> keyframes -> expressões do nulo (expressions.ts).
  const expressed = applyExpressions(
    {
      x: sampleKeyframes(keyframes?.x, relativeMs) ?? nullLayer.x,
      y: sampleKeyframes(keyframes?.y, relativeMs) ?? nullLayer.y,
      scale: sampleKeyframes(keyframes?.scale, relativeMs) ?? 1,
      rotation: (nullLayer.rotation ?? 0)
        + (sampleKeyframes(keyframes?.rotation, relativeMs) ?? 0),
      opacity: sampleKeyframes(keyframes?.opacity, relativeMs) ?? 1,
    },
    nullLayer.expressions,
    relativeMs,
    envelopeFor?.(nullLayer.startMs),
  );
  const currentX = expressed.x;
  const currentY = expressed.y;
  const scale = Math.max(0, (nullLayer.scale ?? 1) * expressed.scale);
  const rotation = expressed.rotation;
  const opacity = clamp01(nullLayer.opacity ?? 1) * clamp01(expressed.opacity);
  const theta = rotation * Math.PI / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const a = scale * cos;
  const b = -scale * sin;
  const c = scale * sin;
  const d = scale * cos;
  const restXPx = nullLayer.x / 100 * CANVAS_WIDTH;
  const restYPx = nullLayer.y / 100 * CANVAS_HEIGHT;
  const currentXPx = currentX / 100 * CANVAS_WIDTH;
  const currentYPx = currentY / 100 * CANVAS_HEIGHT;
  return {
    hasParent: true,
    chainIds: [nullLayer.id],
    a, b, c, d,
    tx: currentXPx - (a * restXPx + b * restYPx),
    ty: currentYPx - (c * restXPx + d * restYPx),
    scale,
    rotation,
    opacity,
  };
}

/** Compõe `outer ∘ inner` (aplica inner primeiro, depois outer). */
function composeTransforms(outer: ParentTransform, inner: ParentTransform): ParentTransform {
  return {
    hasParent: true,
    chainIds: [...inner.chainIds, ...outer.chainIds],
    a: outer.a * inner.a + outer.b * inner.c,
    b: outer.a * inner.b + outer.b * inner.d,
    c: outer.c * inner.a + outer.d * inner.c,
    d: outer.c * inner.b + outer.d * inner.d,
    tx: outer.a * inner.tx + outer.b * inner.ty + outer.tx,
    ty: outer.c * inner.tx + outer.d * inner.ty + outer.ty,
    scale: outer.scale * inner.scale,
    rotation: outer.rotation + inner.rotation,
    opacity: outer.opacity * inner.opacity,
  };
}

/**
 * Transform composto de todos os pais do filho no instante absoluto
 * `timeMs` da timeline (cada nulo amostra os próprios keyframes relativos
 * ao seu `startMs`). Sem pai válido, devolve a identidade.
 */
export function resolveParentTransform(
  layer: Pick<ParentableLayer, "id" | "parentId">,
  parentsById: ParentsById,
  timeMs: number,
  envelopeFor?: EnvelopeResolverForOwner,
): ParentTransform {
  const chain = collectParentChain(layer, parentsById);
  if (!chain.length) return { ...IDENTITY, chainIds: [] };
  // Pai imediato primeiro; cada ancestral compõe por fora.
  let composed = nullTransformAt(chain[0], timeMs, envelopeFor);
  for (let index = 1; index < chain.length; index += 1) {
    composed = composeTransforms(
      nullTransformAt(chain[index], timeMs, envelopeFor), composed,
    );
  }
  return composed;
}

/** Ponto de design (% do canvas) -> ponto de mundo (% do canvas). */
export function transformPointPercent(
  parent: ParentTransform,
  xPercent: number,
  yPercent: number,
): { x: number; y: number } {
  const xPx = xPercent / 100 * CANVAS_WIDTH;
  const yPx = yPercent / 100 * CANVAS_HEIGHT;
  return {
    x: (parent.a * xPx + parent.b * yPx + parent.tx) / CANVAS_WIDTH * 100,
    y: (parent.c * xPx + parent.d * yPx + parent.ty) / CANVAS_HEIGHT * 100,
  };
}

/** Vetor de deslocamento em px do canvas sob a parte linear do pai. */
export function transformVectorPx(
  parent: ParentTransform,
  dxPx: number,
  dyPx: number,
): { x: number; y: number } {
  return { x: parent.a * dxPx + parent.b * dyPx, y: parent.c * dxPx + parent.d * dyPx };
}

/** Vetor inverso (arrastar no preview: delta de tela -> delta de design). */
export function inverseTransformVectorPx(
  parent: ParentTransform,
  dxPx: number,
  dyPx: number,
): { x: number; y: number } {
  const determinant = parent.a * parent.d - parent.b * parent.c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) {
    return { x: dxPx, y: dyPx };
  }
  return {
    x: (parent.d * dxPx - parent.b * dyPx) / determinant,
    y: (-parent.c * dxPx + parent.a * dyPx) / determinant,
  };
}

export type ResolvedTransform = {
  /** Centro/âncora final no canvas, % (design + keyframes x/y + pais). */
  x: number;
  y: number;
  /** Centro de design antes dos pais (x/y base ou keyframe), %. */
  designX: number;
  designY: number;
  /**
   * Escala final do conteúdo: base da camada × keyframe de scale × pais.
   * Preset/entrada do filho multiplica por cima, como já fazia.
   */
  scale: number;
  /** Rotação final em graus: base + keyframe + pais. */
  rotation: number;
  /**
   * Opacidade final 0..1: base da camada (se houver) × keyframe de
   * opacity × pais. Fade de entrada/preset multiplica por cima.
   */
  opacity: number;
  hasParent: boolean;
  chainIds: string[];
  /** Transform só dos pais (p/ deslocamentos locais, ex.: slide). */
  parent: ParentTransform;
};

/**
 * Transform final de uma camada num instante absoluto da timeline:
 * compõe base + keyframes próprios (relativos ao `startMs` dela) com a
 * cadeia de pais. É a função reutilizável por preview e export — o
 * export usa a mesma composição em expressões FFmpeg
 * (`export/parenting.rs`), porque lá o instante é a variável `t`.
 */
export function resolveTransform(
  layer: ParentableLayer,
  parentsById: ParentsById,
  timeMs: number,
  envelopeFor?: EnvelopeResolverForOwner,
): ResolvedTransform {
  const relativeMs = timeMs - layer.startMs;
  const keyframes = layer.keyframes;
  // Base -> keyframes -> expressões próprias -> pai (expressions.ts).
  const expressed = applyExpressions(
    {
      x: sampleKeyframes(keyframes?.x, relativeMs) ?? layer.x,
      y: sampleKeyframes(keyframes?.y, relativeMs) ?? layer.y,
      scale: sampleKeyframes(keyframes?.scale, relativeMs) ?? 1,
      rotation: (layer.rotation ?? 0)
        + (sampleKeyframes(keyframes?.rotation, relativeMs) ?? 0),
      opacity: sampleKeyframes(keyframes?.opacity, relativeMs) ?? 1,
    },
    layer.expressions,
    relativeMs,
    envelopeFor?.(layer.startMs),
  );
  const designX = expressed.x;
  const designY = expressed.y;
  const ownScale = Math.max(0, (layer.scale ?? 1) * expressed.scale);
  const ownRotation = expressed.rotation;
  const ownOpacity = clamp01(layer.opacity ?? 1) * clamp01(expressed.opacity);
  const parent = resolveParentTransform(layer, parentsById, timeMs, envelopeFor);
  const world = transformPointPercent(parent, designX, designY);
  return {
    x: world.x,
    y: world.y,
    designX,
    designY,
    scale: ownScale * parent.scale,
    rotation: ownRotation + parent.rotation,
    opacity: clamp01(ownOpacity * parent.opacity),
    hasParent: parent.hasParent,
    chainIds: parent.chainIds,
    parent,
  };
}

/**
 * Remove `parentId` inválido/ciclo de uma coleção (persistência/ops).
 * `nulls` é a coleção de nulos de referência (os elementos); camadas sem
 * pai ou com pai válido passam intactas (mesma referência quando nada
 * muda). Legendas/barra de progresso devem ser filtradas pelo chamador —
 * aqui só entra quem pode ter pai.
 */
export function normalizeParentLinks<T extends { id: string; parentId?: string }>(
  layers: T[],
  nulls: ReadonlyArray<NullLayer & { kind?: string }>,
): T[] {
  const parentsById = nullParentsById(nulls);
  let changed = false;
  const normalized = layers.map(layer => {
    if (!layer.parentId) return layer;
    if (validateParentAssignment(layer.id, layer.parentId, parentsById).ok) return layer;
    changed = true;
    const { parentId: _dropped, ...rest } = layer;
    return rest as T;
  });
  return changed ? normalized : layers;
}

/** Expressão serializada p/ export: pulse-audio leva o envelope amostrado. */
export type ExportLayerExpression = LayerExpression & {
  envelope?: AudioEnvelope;
};

/** Nulo serializado para o export (espelho em export/parenting.rs). */
export type ExportParentNull = {
  id: string;
  x: number;
  y: number;
  startMs: number;
  scale: number;
  rotation: number;
  opacity: number;
  keyframes?: LayerKeyframes;
  expressions?: ExportLayerExpression[];
};

/**
 * Envelope de export de um pulse-audio: janela [windowStartMs,
 * windowEndMs] RELATIVA ao início da camada dona da expressão.
 */
export type ExportEnvelopeResolver = (
  expression: Extract<LayerExpression, { type: "pulse-audio" }>,
  ownerStartMs: number,
  windowStartMs: number,
  windowEndMs: number,
) => AudioEnvelope | undefined;

/** Anexa o envelope amostrado aos pulse-audio de uma lista (export). */
export function expressionsForExport(
  expressions: LayerExpression[] | undefined,
  ownerStartMs: number,
  windowStartMs: number,
  windowEndMs: number,
  envelopeFor?: ExportEnvelopeResolver,
): ExportLayerExpression[] | undefined {
  if (!expressions?.length) return undefined;
  return expressions.map(expression => expression.type === "pulse-audio"
    ? {
        ...expression,
        envelope: envelopeFor?.(
          expression, ownerStartMs, windowStartMs, windowEndMs,
        ),
      }
    : expression);
}

/**
 * Cadeia de pais pronta para o payload de exportação (pai imediato
 * primeiro), ou undefined sem pai válido. O Rust compõe as mesmas
 * expressões de `resolveParentTransform` com `t` variável.
 */
export function parentChainForExport(
  layer: Pick<ParentableLayer, "id" | "parentId"> & {
    startMs?: number;
    endMs?: number;
  },
  elements: ReadonlyArray<NullLayer & { kind?: string }>,
  envelopeFor?: ExportEnvelopeResolver,
): ExportParentNull[] | undefined {
  const chain = collectParentChain(layer, nullParentsById(elements));
  if (!chain.length) return undefined;
  return chain.map(nullLayer => ({
    id: nullLayer.id,
    x: nullLayer.x,
    y: nullLayer.y,
    startMs: Math.round(nullLayer.startMs),
    scale: nullLayer.scale ?? 1,
    rotation: nullLayer.rotation ?? 0,
    opacity: nullLayer.opacity ?? 1,
    keyframes: nullLayer.keyframes,
    // Expressões do nulo; o envelope recorta a janela do filho vista
    // pelo relógio do nulo (é quando o transform dele é amostrado).
    expressions: expressionsForExport(
      nullLayer.expressions,
      nullLayer.startMs,
      (layer.startMs ?? nullLayer.startMs) - nullLayer.startMs,
      (layer.endMs ?? layer.startMs ?? nullLayer.startMs) - nullLayer.startMs,
      envelopeFor,
    ),
  }));
}
