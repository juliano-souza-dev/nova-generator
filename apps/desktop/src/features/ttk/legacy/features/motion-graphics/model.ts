export type CaptionWord = {
  text: string; startMs: number; endMs: number; translation?: string; pt?: string;
  ptGroup?: string; ptGroupRole?: "lead" | "member" | "";
  originalStartMs?: number; originalEndMs?: number; confidenceScore?: number | null;
  reviewStatus?: "pending" | "aligned" | "approved" | "flagged";
  alignmentSource?: "auto" | "manual" | "estimated" | "none" | "translation_timing";
};
export function captionWordsForTimeline(words: CaptionWord[], captionStartMs: number, captionEndMs: number): CaptionWord[] {
  if (!words.length || captionStartMs <= 0) return words;
  const duration = Math.max(0, captionEndMs - captionStartMs);
  const hasRelativeTimes = words.some(word => word.startMs < captionStartMs - 250)
    && Math.max(...words.map(word => word.endMs)) <= duration + 500;
  if (!hasRelativeTimes) return words;
  return words.map(word => ({ ...word, startMs: word.startMs + captionStartMs, endMs: word.endMs + captionStartMs }));
}

/**
 * Produces timeline-aligned words for karaoke rendering.
 * When word-level timestamps are unavailable, estimate them proportionally
 * across the caption duration so the karaoke mode still has a usable fallback.
 */
export function captionWordsForKaraoke(
  words: CaptionWord[] | undefined,
  text: string,
  captionStartMs: number,
  captionEndMs: number,
): CaptionWord[] {
  const validWords = (words || []).filter(word =>
    word.text?.trim()
    && Number.isFinite(word.startMs)
    && Number.isFinite(word.endMs)
    && word.endMs > word.startMs
  );
  if (validWords.length) {
    return captionWordsForTimeline(validWords, captionStartMs, captionEndMs);
  }

  const tokens = text.trim().match(/\S+/g) || [];
  const duration = Math.max(0, captionEndMs - captionStartMs);
  if (!tokens.length || duration <= 0) return [];

  const totalWeight = tokens.reduce((sum, token) => sum + Math.max(1, token.length), 0);
  let elapsedWeight = 0;
  return tokens.map(token => {
    const startMs = captionStartMs + duration * elapsedWeight / totalWeight;
    elapsedWeight += Math.max(1, token.length);
    const endMs = captionStartMs + duration * elapsedWeight / totalWeight;
    return { text: token, startMs, endMs, alignmentSource: "estimated" };
  });
}

export type CaptionSemanticGroup = { id: string; text: string; startMs: number; endMs: number; firstWordIndex: number; lastWordIndex: number };
export function captionSemanticGroups(words: CaptionWord[]): CaptionSemanticGroup[] {
  const completeMapping = words.every(word => !!word.ptGroup?.trim() || !!word.pt?.trim() || !!word.translation?.trim());
  if (!completeMapping) return [];
  const grouped = new Map<string, CaptionSemanticGroup>();
  words.forEach((word, index) => {
    const text = (word.pt || word.translation || "").trim();
    const id = word.ptGroup?.trim() || (text ? `__word_${index}` : "");
    if (!id) return;
    const current = grouped.get(id);
    if (!current) grouped.set(id, { id, text, startMs: word.startMs, endMs: word.endMs, firstWordIndex: index, lastWordIndex: index });
    else {
      current.startMs = Math.min(current.startMs, word.startMs);
      current.endMs = Math.max(current.endMs, word.endMs);
      current.firstWordIndex = Math.min(current.firstWordIndex, index);
      current.lastWordIndex = Math.max(current.lastWordIndex, index);
      if (!current.text && text) current.text = text;
    }
  });
  return [...grouped.values()].filter(group => group.text && group.endMs > group.startMs).sort((a,b) => a.startMs-b.startMs);
}

import { applyKeyframes } from "./keyframes";
import type { KeyframeState, LayerKeyframes } from "./keyframes";
export type { KeyframeState, LayerKeyframes } from "./keyframes";
import type { LayerEffect } from "./effects";
export type { LayerEffect } from "./effects";
import { applyExpressions } from "./expressions";
import type { ExpressionEnvelopeResolver, LayerExpression } from "./expressions";
export type { LayerExpression } from "./expressions";

export type MotionPreset = "none" | "pop" | "slide" | "zoom" | "typewriter" | "impact" | "composition" | "words" | "letters" | "words-slide";
export type TextAnimatorEasing = "easeOutExpo" | "easeOutBack" | "linear";
export type MotionGraphic = { id: string; sourceClipId?: string; visible?: boolean; locked?: boolean; isCaption?: boolean; captionSourceLanguage?: string; captionTranslationLanguage?: string; captionMode?: "source" | "bilingual" | "karaoke"; captionEnglish?: string; captionTranslation?: string; captionSourceCueId?: string; captionWords?: CaptionWord[]; captionBackgroundColor?: string; captionBackgroundOpacity?: number; captionWidth?: number; captionPaddingEm?: number; text: string; icon?: string; lucideIconName?: string; lucideIconAnchor?: "left" | "right" | "top" | "bottom"; lucideIconSize?: number; lucideIconColor?: string; elements?: Array<{ type: string; content: string }>; fontFamily?: string; fontWeight?: number; textAlign?: "left" | "center" | "right"; startMs: number; endMs: number; durationMs: number; entranceDurationMs?: number; preset: MotionPreset; typewriterDurationMs?: number; staggerMs?: number; unitDurationMs?: number; textEasing?: TextAnimatorEasing; risePx?: number; exitFade?: boolean; color: string; accent: string; fontSize: number; x: number; y: number; sound: "pop" | "whoosh" | "impact" | "click" | "none"; soundId?: string; soundVolume?: number; keyframes?: LayerKeyframes; effects?: LayerEffect[]; /** Expressões (expressions.ts); legendas não aceitam. */ expressions?: LayerExpression[]; /** Pai (objeto nulo, parenting.ts); legendas não aceitam. */ parentId?: string };

export function motionAnimationTiming(item: Pick<MotionGraphic, "entranceDurationMs" | "typewriterDurationMs" | "preset">) {
  // Entrance speed is independent from how long the layer remains on screen.
  // Preset "none" é estático: sem animação de entrada, entrance 0 (karaoke
  // palavra a palavra usa dezenas de camadas; slide/pop a cada palavra
  // pisca e dificulta a leitura — o destaque acumulado já marca o ritmo).
  const configuredEntrance = Number.isFinite(item.entranceDurationMs) && (item.entranceDurationMs ?? 0) > 0
    ? item.entranceDurationMs!
    : 700;
  const entranceDurationMs = item.preset === "none"
    ? 0
    : Math.max(100, Math.min(10000, configuredEntrance));
  const configuredWriting = Number.isFinite(item.typewriterDurationMs) && (item.typewriterDurationMs ?? 0) > 0
    ? item.typewriterDurationMs!
    : 1500;
  const typewriterDurationMs = Math.max(100, Math.min(10000, configuredWriting));
  return { entranceDurationMs, typewriterDurationMs };
}

export function motionPreviewState(
  item: MotionGraphic,
  playheadMs: number,
  envelopeFor?: ExpressionEnvelopeResolver,
) {
  // Keyframes compõem sobre o preset (ver keyframes.ts): o estado sai à
  // parte para o preview montar translate/rotate/scale ao redor do preset.
  // Expressões (expressions.ts) aplicam DEPOIS dos keyframes, na ordem da
  // lista, sobre x/y/escala/rotação/opacidade — o preset multiplica/soma
  // por cima, como já fazia. Legendas não têm keyframes nem expressões.
  const relativeMs = playheadMs - item.startMs;
  const keyframed: KeyframeState = applyKeyframes(
    { x: item.x, y: item.y, scale: 1, rotation: 0, opacity: 1 },
    item.isCaption ? undefined : item.keyframes,
    relativeMs,
  );
  const expressed = applyExpressions(
    {
      x: keyframed.x, y: keyframed.y, scale: keyframed.scaleFactor,
      rotation: keyframed.rotation, opacity: keyframed.opacityFactor,
    },
    item.isCaption ? undefined : item.expressions,
    relativeMs,
    envelopeFor,
  );
  const keyframe: KeyframeState = {
    ...keyframed,
    x: expressed.x,
    y: expressed.y,
    scale: Math.max(0, expressed.scale),
    rotation: expressed.rotation,
    opacity: Math.max(0, Math.min(1, expressed.opacity)),
    translateXPx: (expressed.x - item.x) / 100 * 1080,
    translateYPx: (expressed.y - item.y) / 100 * 1920,
    scaleFactor: Math.max(0, expressed.scale),
    opacityFactor: expressed.opacity,
  };
  if (item.isCaption) return { text: item.captionEnglish || item.text, transform: "none", opacity: 1, units: undefined as TextAnimatorUnit[] | undefined, segments: undefined as AnimatorSegment[] | undefined, keyframe };
  if (isTextAnimatorPreset(item.preset)) {
    return { text: item.text, transform: "none", opacity: 1, units: textAnimatorUnits(item, playheadMs), segments: undefined as AnimatorSegment[] | undefined, keyframe };
  }
  const { entranceDurationMs: entranceDuration, typewriterDurationMs: writingDuration } = motionAnimationTiming(item);
  const progress = entranceDuration > 0 ? Math.max(0, Math.min(1, (playheadMs - item.startMs) / entranceDuration)) : 1;
  const writingProgress = Math.max(0, Math.min(1, (playheadMs - item.startMs) / writingDuration));
  const eased = 1 - Math.pow(1 - progress, 3);
  let transform = "none";
  let opacity = 1;
  // *destaque* vale para TODOS os presets (antes só o animador por
  // palavra/letra interpretava; pop/slide/zoom/impact/typewriter
  // vazavam os asteriscos crus no preview e no export — WHILE 21/12).
  let segments = parseAccentSegments((item.icon ? item.icon + " " : "") + item.text);
  let text = segments.map(seg => seg.text).join("");

  switch (item.preset) {
    case "none":
      // Estático desde o primeiro frame: transform "none", opacity 1.
      break;
    case "typewriter": {
      const characters = Array.from(text);
      const visible = characters.length ? Math.min(characters.length, Math.floor(writingProgress * characters.length) + 1) : 0;
      text = characters.slice(0, visible).join("");
      let remaining = visible;
      segments = segments.flatMap(seg => {
        if (remaining <= 0) return [];
        const take = Array.from(seg.text).slice(0, remaining).join("");
        remaining -= Array.from(take).length;
        return take ? [{ text: take, accent: seg.accent }] : [];
      });
      break;
    }
    case "pop":
      transform = `scale(${0.35 + 0.65 * eased})`;
      break;
    case "slide":
      transform = `translateX(${(1 - eased) * 100}%)`;
      break;
    case "zoom":
      transform = `scale(${2.4 - 1.4 * eased})`;
      opacity = Math.min(1, progress * 4);
      break;
    case "impact": {
      const scale = progress < 0.65
        ? 3 - 2.12 * (progress / 0.65)
        : 0.88 + 0.12 * ((progress - 0.65) / 0.35);
      transform = `scale(${scale})`;
      opacity = Math.min(1, progress * 4);
      break;
    }
  }
  return { text, transform, opacity, units: undefined as TextAnimatorUnit[] | undefined, segments, keyframe };
}

/* ---------- Animador de texto por palavra/letra (estilo After Effects) ---------- */

export function isTextAnimatorPreset(preset: MotionPreset): boolean {
  return preset === "words" || preset === "letters" || preset === "words-slide";
}

export function textAnimatorEasingValue(easing: TextAnimatorEasing, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  if (easing === "linear") return x;
  if (easing === "easeOutBack") {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x); // easeOutExpo
}

export type TextAnimatorUnit = {
  text: string;
  accent: boolean;
  /** Espaço/quebra: ocupa layout, não anima. */
  whitespace: boolean;
  lineBreak: boolean;
  index: number;
  /** Início da entrada desta unidade (ms absolutos na timeline). */
  startMs: number;
  progress: number;
  eased: number;
  opacity: number;
  /** Deslocamentos em px do canvas 1080x1920 (preview escala). */
  translateXPx: number;
  translateYPx: number;
  scale: number;
  transform: string;
};

type AnimatorSegment = { text: string; accent: boolean };

/** Divide em segmentos respeitando *destaque*; asterisco sem par é literal. */
export function parseAccentSegments(text: string): AnimatorSegment[] {
  const segments: AnimatorSegment[] = [];
  let rest = text;
  while (rest.length) {
    const open = rest.indexOf("*");
    if (open < 0) { segments.push({ text: rest, accent: false }); break; }
    const close = rest.indexOf("*", open + 1);
    if (close < 0) { segments.push({ text: rest, accent: false }); break; }
    if (open > 0) segments.push({ text: rest.slice(0, open), accent: false });
    if (close > open + 1) segments.push({ text: rest.slice(open + 1, close), accent: true });
    rest = rest.slice(close + 1);
  }
  return segments.filter(seg => seg.text.length > 0);
}

export function textAnimatorDefaults(item: Pick<MotionGraphic, "preset" | "staggerMs" | "unitDurationMs" | "textEasing" | "risePx">) {
  return {
    staggerMs: Math.max(0, Math.min(2000, item.staggerMs ?? (item.preset === "letters" ? 45 : 90))),
    unitDurationMs: Math.max(50, Math.min(5000, item.unitDurationMs ?? 450)),
    easing: item.textEasing ?? (item.preset === "letters" ? "easeOutBack" as const : "easeOutExpo" as const),
    risePx: Math.max(0, Math.min(600, item.risePx ?? 42)),
  };
}

/**
 * Função pura do animador: dado a camada e o playhead, devolve cada
 * palavra/letra com transform/opacity. Preview (DOM) e export (FFmpeg,
 * espelhado em export.rs) usam exatamente estas curvas/tempos.
 */
/** Largura estimada (px do canvas 1080) da linha mais larga, sem *destaque*. */
export function estimateTextLineWidth(text: string, fontSize: number): number {
  const plain = parseAccentSegments(text).map(seg => seg.text).join("");
  return Math.max(1, ...plain.split("\n").map(line => Array.from(line).reduce((sum, ch) => {
    const factor = ch === " " ? 0.32 : "iljI|.,:;!'".includes(ch) ? 0.30 : "mwMW".includes(ch) ? 0.92 : ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? 0.72 : 0.58;
    return sum + factor * fontSize;
  }, 0)));
}

/** Escala p/ caber em 92% da largura do canvas sem quebrar a linha. */
export function textFitScale(text: string, fontSize: number): number {
  return Math.min(1, (1080 * 0.92) / estimateTextLineWidth(text, fontSize));
}

export function textAnimatorUnits(item: MotionGraphic, playheadMs: number): TextAnimatorUnit[] {
  const { staggerMs, unitDurationMs, easing, risePx } = textAnimatorDefaults(item);
  const byLetter = item.preset === "letters";
  const exitOpacity = item.exitFade
    ? Math.max(0, Math.min(1, (item.endMs - playheadMs) / 250))
    : 1;
  const raw: Array<{ text: string; accent: boolean; whitespace: boolean; lineBreak: boolean }> = [];
  const source = (item.icon ? item.icon + " " : "") + item.text;
  for (const segment of parseAccentSegments(source)) {
    const tokens = segment.text.match(/\n|\s+|\S+/g) || [];
    for (const token of tokens) {
      if (token === "\n") raw.push({ text: token, accent: false, whitespace: true, lineBreak: true });
      else if (/^\s+$/.test(token)) raw.push({ text: token, accent: false, whitespace: true, lineBreak: false });
      else if (byLetter) for (const ch of Array.from(token)) raw.push({ text: ch, accent: segment.accent, whitespace: false, lineBreak: false });
      else raw.push({ text: token, accent: segment.accent, whitespace: false, lineBreak: false });
    }
  }
  let index = 0;
  return raw.map(unit => {
    if (unit.whitespace) {
      return { ...unit, index: -1, startMs: item.startMs, progress: 1, eased: 1, opacity: exitOpacity, translateXPx: 0, translateYPx: 0, scale: 1, transform: "none" };
    }
    const unitIndex = index++;
    const startMs = item.startMs + unitIndex * staggerMs;
    const progress = Math.max(0, Math.min(1, (playheadMs - startMs) / unitDurationMs));
    const eased = textAnimatorEasingValue(easing, progress);
    const fade = Math.min(1, progress * 1.6);
    let translateXPx = 0, translateYPx = 0, scale = 1;
    if (item.preset === "words-slide") {
      translateXPx = -(1 - eased) * Math.max(risePx, 90);
      scale = 0.96 + 0.04 * eased;
    } else if (byLetter) {
      translateYPx = (1 - eased) * risePx * 0.55;
      scale = Math.max(0.01, 0.3 + 0.7 * eased);
    } else {
      translateYPx = (1 - eased) * risePx;
      scale = 0.92 + 0.08 * eased;
    }
    return {
      ...unit, index: unitIndex, startMs, progress, eased,
      opacity: fade * exitOpacity, translateXPx, translateYPx, scale,
      transform: `translate(${translateXPx}px, ${translateYPx}px) scale(${scale})`,
    };
  });
}
