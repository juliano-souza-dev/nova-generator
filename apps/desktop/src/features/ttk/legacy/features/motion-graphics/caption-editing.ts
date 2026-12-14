import type { MotionGraphic } from "./model";
import type { TimelineClip } from "../timeline/model";
import { clipEnd } from "../timeline/model";

export type CaptionSplitResult =
  | { ok: true; first: MotionGraphic; second: MotionGraphic; splitAtMs: number }
  | { ok: false; reason: "too-few-words" | "too-short" };

export function splitCaption(
  item: MotionGraphic,
  requestedSplitAtMs?: number,
  createId: () => string = () => crypto.randomUUID(),
): CaptionSplitResult {
  const sourceText = (item.captionEnglish || item.text || "").trim();
  const parts = sourceText.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { ok: false, reason: "too-few-words" };

  const words = item.captionWords || [];
  const hasRequestedPosition = Number.isFinite(requestedSplitAtMs);
  let splitIndex: number;
  let splitAtMs: number;

  if (hasRequestedPosition) {
    const requested = requestedSplitAtMs as number;
    if (requested <= item.startMs || requested >= item.endMs) {
      return { ok: false, reason: "too-short" };
    }

    if (words.length >= 2) {
      // Snap the playhead to the closest word boundary so a word is never
      // split between the two caption blocks.
      const boundaries = words.slice(1).map((word, index) => ({
        index: index + 1,
        at: word.startMs,
      }));
      const boundary = boundaries.reduce((closest, current) =>
        Math.abs(current.at - requested) < Math.abs(closest.at - requested) ? current : closest
      );
      splitIndex = Math.max(1, Math.min(parts.length - 1,
        Math.round(boundary.index * parts.length / words.length)));
      splitAtMs = boundary.at;
    } else {
      const ratio = (requested - item.startMs) / (item.endMs - item.startMs);
      splitIndex = Math.max(1, Math.min(parts.length - 1, Math.round(parts.length * ratio)));
      splitAtMs = requested;
    }
  } else {
    splitIndex = Math.max(1, Math.floor(parts.length / 2));
    splitAtMs = words.length > 1
      ? words[Math.min(words.length - 1, Math.max(1, Math.floor(words.length / 2)))].startMs
      : item.startMs + Math.round((item.endMs - item.startMs) * splitIndex / parts.length);
  }

  if (splitAtMs < item.startMs + 150 || splitAtMs >= item.endMs - 150) {
    return { ok: false, reason: "too-short" };
  }

  const firstText = parts.slice(0, splitIndex).join(" ");
  const secondText = parts.slice(splitIndex).join(" ");
  const wordSplitIndex = words.length
    ? Math.max(0, Math.min(words.length, Math.round(splitIndex * words.length / parts.length)))
    : 0;
  const firstWords = words.slice(0, wordSplitIndex);
  const secondWords = words.slice(wordSplitIndex);

  const translatedParts = (item.captionTranslation || "").trim().split(/\s+/).filter(Boolean);
  const translatedSplit = translatedParts.length > 1
    ? Math.max(1, Math.min(translatedParts.length - 1, Math.round(translatedParts.length * splitIndex / parts.length)))
    : 0;
  const firstTranslation = translatedSplit
    ? translatedParts.slice(0, translatedSplit).join(" ")
    : (item.captionTranslation || "");
  const secondTranslation = translatedSplit ? translatedParts.slice(translatedSplit).join(" ") : "";

  const second: MotionGraphic = {
    ...item,
    id: createId(),
    text: secondText,
    captionEnglish: secondText,
    captionTranslation: secondTranslation,
    captionWords: secondWords,
    startMs: splitAtMs,
    endMs: item.endMs,
    durationMs: item.endMs - splitAtMs,
  };
  const first: MotionGraphic = {
    ...item,
    text: firstText,
    captionEnglish: firstText,
    captionTranslation: firstTranslation,
    captionWords: firstWords,
    endMs: splitAtMs,
    durationMs: splitAtMs - item.startMs,
  };
  return { ok: true, first, second, splitAtMs };
}

export function mergeCaptions(first: MotionGraphic, second: MotionGraphic): MotionGraphic {
  const firstText = (first.captionEnglish || first.text || "").trim();
  const secondText = (second.captionEnglish || second.text || "").trim();
  const firstTranslation = (first.captionTranslation || "").trim();
  const secondTranslation = (second.captionTranslation || "").trim();
  const mergedWords = [...(first.captionWords || []), ...(second.captionWords || [])]
    .sort((a, b) => a.startMs - b.startMs);
  const startMs = Math.min(first.startMs, second.startMs);
  const endMs = Math.max(first.endMs, second.endMs);
  const mergedText = [firstText, secondText].filter(Boolean).join(" ");
  const mergedTranslation = [firstTranslation, secondTranslation].filter(Boolean).join(" ");
  return {
    ...first,
    text: mergedText,
    captionEnglish: mergedText,
    captionTranslation: mergedTranslation,
    captionWords: mergedWords,
    startMs,
    endMs,
    durationMs: endMs - startMs,
  };
}

export function duplicateCaption(item: MotionGraphic, createId: () => string = () => crypto.randomUUID()): MotionGraphic {
  const duration = item.endMs - item.startMs;
  return {
    ...item,
    id: createId(),
    startMs: item.endMs,
    endMs: item.endMs + duration,
    durationMs: duration,
    captionWords: (item.captionWords || []).map(word => ({
      ...word,
      startMs: word.startMs + duration,
      endMs: word.endMs + duration,
    })),
  };
}

export function captionStyleFrom(item: MotionGraphic): Partial<MotionGraphic> {
  return {
    fontFamily: item.fontFamily,
    fontWeight: item.fontWeight,
    textAlign: item.textAlign,
    color: item.color,
    accent: item.accent,
    fontSize: item.fontSize,
    captionBackgroundColor: item.captionBackgroundColor,
    captionBackgroundOpacity: item.captionBackgroundOpacity,
    captionWidth: item.captionWidth,
    captionPaddingEm: item.captionPaddingEm,
    y: item.y,
  };
}

/** Shifts a caption (and its word timings) by a timeline delta. */
export function shiftCaption(item: MotionGraphic, deltaMs: number): MotionGraphic {
  if (!deltaMs) return item;
  const startMs = Math.max(0, item.startMs + deltaMs);
  const applied = startMs - item.startMs;
  return {
    ...item,
    startMs,
    endMs: item.endMs + applied,
    durationMs: item.endMs - item.startMs,
    captionWords: (item.captionWords || []).map(word => ({
      ...word,
      startMs: word.startMs + applied,
      endMs: word.endMs + applied,
    })),
  };
}

/**
 * Moves the captions generated from a clip together with the clip.
 * Captions already moved as explicit group members (excludeIds) are skipped
 * so a group drag never shifts them twice.
 */
export function shiftCaptionsForClipMove(
  items: MotionGraphic[],
  clipId: string,
  deltaMs: number,
  excludeIds?: ReadonlySet<string>,
): MotionGraphic[] {
  if (!deltaMs) return items;
  return items.map(item =>
    item.isCaption && item.sourceClipId === clipId && !excludeIds?.has(item.id)
      ? shiftCaption(item, deltaMs)
      : item);
}

/**
 * Keeps a clip's captions aligned after a trim (source range change).
 *
 * A caption at timeline T covers source time sourceStart + (T - timelineStart),
 * so the alignment delta is (newTimelineStart - newSourceStart) minus
 * (oldTimelineStart - oldSourceStart). This covers both trim styles in the
 * editor: dragging the start edge (timelineStart moves with the cut, delta 0,
 * captions stay put) and the property sliders (timelineStart fixed, content
 * shifts under the captions). Captions left entirely outside the new clip
 * interval are removed; partially overlapping ones are clipped to the
 * interval, including their word timings. Word text is preserved even when
 * the visible window shrinks.
 */
export function adjustCaptionsForClipTrim(
  items: MotionGraphic[],
  before: TimelineClip,
  after: TimelineClip,
): MotionGraphic[] {
  const deltaMs = (after.timelineStartMs - after.sourceStartMs)
    - (before.timelineStartMs - before.sourceStartMs);
  const intervalStart = after.timelineStartMs;
  const intervalEnd = clipEnd(after);
  const result: MotionGraphic[] = [];
  for (const item of items) {
    if (!item.isCaption || item.sourceClipId !== after.id) {
      result.push(item);
      continue;
    }
    const shifted = shiftCaption(item, deltaMs);
    if (shifted.endMs <= intervalStart || shifted.startMs >= intervalEnd) continue;
    const startMs = Math.max(intervalStart, shifted.startMs);
    const endMs = Math.min(intervalEnd, shifted.endMs);
    if (endMs - startMs < 1) continue;
    const words = (shifted.captionWords || [])
      .filter(word => word.endMs > startMs && word.startMs < endMs)
      .map(word => ({
        ...word,
        startMs: Math.max(startMs, word.startMs),
        endMs: Math.min(endMs, word.endMs),
      }))
      .filter(word => word.endMs > word.startMs);
    result.push({ ...shifted, startMs, endMs, durationMs: endMs - startMs, captionWords: words });
  }
  return result;
}

/**
 * Field-level merge for an asynchronous caption job (alignment/translation):
 * `base` is the caption as it was when the job started, `incoming` is the
 * job result and `current` is the caption now. Fields the user edited while
 * the job ran (current differs from base) win over the job result; untouched
 * fields take the incoming value. Aligned word timings are only applied when
 * the text was not edited (they would no longer match), and are shifted by
 * the local timing delta when the user moved the caption during the job.
 */
export function mergeCaptionJobUpdate(
  current: MotionGraphic,
  base: MotionGraphic | undefined,
  incoming: MotionGraphic,
): MotionGraphic {
  if (!base) {
    return {
      ...current,
      captionEnglish: incoming.captionEnglish,
      captionTranslation: incoming.captionTranslation,
      captionTranslationLanguage: incoming.captionTranslationLanguage,
      captionMode: incoming.captionMode,
      captionWords: incoming.captionWords,
      text: incoming.text,
      startMs: incoming.startMs,
      endMs: incoming.endMs,
      durationMs: incoming.durationMs,
    };
  }
  const textEdited = (current.captionEnglish || current.text) !== (base.captionEnglish || base.text);
  const translationEdited = (current.captionTranslation || "") !== (base.captionTranslation || "");
  const timingEdited = Math.abs(current.startMs - base.startMs) >= 1
    || Math.abs(current.endMs - base.endMs) >= 1;
  const startMs = timingEdited ? current.startMs : incoming.startMs;
  const endMs = timingEdited ? current.endMs : incoming.endMs;
  let captionWords = current.captionWords;
  if (!textEdited && incoming.captionWords) {
    const wordShift = timingEdited ? current.startMs - incoming.startMs : 0;
    captionWords = incoming.captionWords.map(word => ({
      ...word,
      startMs: word.startMs + wordShift,
      endMs: word.endMs + wordShift,
    }));
  }
  return {
    ...current,
    captionEnglish: textEdited ? current.captionEnglish : incoming.captionEnglish,
    text: textEdited ? current.text : incoming.text,
    captionTranslation: translationEdited ? current.captionTranslation : incoming.captionTranslation,
    captionTranslationLanguage: translationEdited
      ? current.captionTranslationLanguage
      : incoming.captionTranslationLanguage,
    captionMode: textEdited ? current.captionMode : incoming.captionMode,
    captionWords,
    startMs,
    endMs,
    durationMs: endMs - startMs,
  };
}
