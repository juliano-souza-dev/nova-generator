import type { MediaAsset } from "../../shared/types";
import type { TimelineClip } from "../timeline/model";
import type { ImageOverlay } from "../image-overlays/model";
import { captionWordsForKaraoke, motionAnimationTiming } from "../motion-graphics/model";
import type { MotionGraphic } from "../motion-graphics/model";
import { getLucideIconExportOffset } from "../motion-graphics/icon-layout";
import { lucideIconLibrary, renderLucideIconPng } from "../motion-graphics/icon-library";
import type { LucideIconName } from "../motion-graphics/icon-library";
import type { MotionElement } from "../motion-graphics/elements";
import { normalizeKeyframes } from "../motion-graphics/keyframes";
import { normalizeEffects } from "../motion-graphics/effects";
import { normalizeColorGrade } from "../motion-graphics/color-grade";
import { normalizeVectorShape } from "../motion-graphics/shapes";
import { normalizeBackground } from "../motion-graphics/backgrounds";
import { expressionsForExport, parentChainForExport } from "../motion-graphics/parenting";
import type { ExportEnvelopeResolver } from "../motion-graphics/parenting";
import { expandPrecompInstances } from "../motion-graphics/precomp";
import type { PrecompDefinition, PrecompInstance } from "../motion-graphics/precomp";

export type ExportTimelineInput = {
  projectId: string;
  destination: string;
  clips: TimelineClip[];
  assets: MediaAsset[];
  motion: MotionGraphic[];
  textLayers: MotionGraphic[];
  imageOverlays: ImageOverlay[];
  motionElements: MotionElement[];
  /** Pré-composições: expandidas aqui e mescladas às camadas soltas. */
  precomps?: PrecompDefinition[];
  precompInstances?: PrecompInstance[];
  /**
   * Envelope amostrado p/ pulse-audio (expressions.ts): o editor resolve
   * clipe/asset e devolve o envelope recortado da janela da camada.
   * Ausente/sem envelope = pulso 0 no export (fallback documentado).
   */
  audioEnvelopeFor?: ExportEnvelopeResolver;
};

/**
 * O drawtext do FFmpeg usa uma única fonte (sem fallback de emoji), então
 * emoji no texto/ícone vira caixa vazia (tofu) no MP4. No export o emoji é
 * omitido de forma limpa — sem caixa e sem espaço sobrando — enquanto o
 * preview continua mostrando. Divergência documentada em docs/ai-edit.md.
 * Ícones Lucide não passam por aqui: viajam como PNG (lucideIconPng).
 */
export function stripEmojiForExport(value: string): string {
  return value
    .replace(/\p{Extended_Pictographic}[\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]*)*/gu, "")
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, "")
    .replace(/[\uFE0F\u20E3\u200D]/g, "")
    .split("\n")
    .map(line => line.replace(/[ \t]{2,}/g, " ").replace(/ +([.,!?;:])/g, "$1").trim())
    .join("\n")
    .trim();
}

export async function buildExportTimelinePayload(input: ExportTimelineInput) {
  // Pré-composições renderizam pela expansão (precomp.ts): as camadas
  // achatadas entram nas mesmas listas de sempre, com o nulo virtual da
  // instância viajando no parentChain — nenhum caminho novo no Rust.
  const expanded = expandPrecompInstances(input.precomps ?? [], input.precompInstances ?? []);
  input = {
    ...input,
    motion: [...input.motion, ...expanded.texts],
    textLayers: [...input.textLayers, ...expanded.texts],
    imageOverlays: [...input.imageOverlays, ...expanded.overlays],
    motionElements: [...input.motionElements, ...expanded.elements],
  };
  const exportClips = input.clips.flatMap(clip => {
    const asset = input.assets.find(item => item.id === clip.assetId);
    return asset ? [{
      id: clip.id,
      assetId: clip.assetId,
      kind: asset.kind,
      sourceStartMs: Math.round(clip.sourceStartMs),
      sourceEndMs: Math.round(clip.sourceEndMs),
      timelineStartMs: Math.round(clip.timelineStartMs),
      volume: clip.volume,
      muted: clip.muted,
      // Sem transição escolhida = sem fade (igual ao preview).
      transitionType: clip.transitionType,
      transitionMs: clip.transitionType ? (clip.transitionMs ?? 0) : 0,
      // Efeitos empilháveis (effects.ts); clipe de áudio não tem.
      effects: asset.kind === "audio" ? undefined : normalizeEffects(clip.effects),
      // Color grading (color-grade.ts); clipe de áudio não tem.
      colorGrade: asset.kind === "audio" ? undefined : normalizeColorGrade(clip.colorGrade),
    }] : [];
  });

  const motion = await Promise.all(input.motion
    .filter(item => item.visible !== false)
    .map(async item => {
      const iconSize = Math.max(24, Math.min(512, Math.round(item.lucideIconSize ?? item.fontSize)));
      const iconName = item.lucideIconName as LucideIconName | undefined;
      const animationTiming = motionAnimationTiming(item);
      return {
        id: item.id,
        // Parenting (parenting.ts): cadeia de nulos p/ o Rust compor o
        // transform final; legendas nunca têm pai.
        parentId: item.isCaption ? undefined : item.parentId,
        parentChain: item.isCaption
          ? undefined
          : parentChainForExport(item, input.motionElements, input.audioEnvelopeFor),
        startMs: Math.round(item.startMs),
        endMs: Math.round(item.endMs),
        entranceDurationMs: animationTiming.entranceDurationMs,
        typewriterDurationMs: animationTiming.typewriterDurationMs,
        preset: item.preset,
        staggerMs: item.staggerMs,
        unitDurationMs: item.unitDurationMs,
        textEasing: item.textEasing,
        risePx: item.risePx,
        exitFade: item.exitFade,
        // Keyframes (relativos ao início); o Rust espelha as curvas em
        // expressões FFmpeg (export/keyframes.rs). Legendas nunca têm.
        keyframes: item.isCaption ? undefined : normalizeKeyframes(item.keyframes),
        effects: item.isCaption ? undefined : normalizeEffects(item.effects),
        // Expressões (expressions.ts); pulse-audio leva o envelope
        // amostrado da janela da camada p/ o Rust interpolar.
        expressions: item.isCaption ? undefined : expressionsForExport(
          item.expressions, item.startMs, 0, item.endMs - item.startMs,
          input.audioEnvelopeFor,
        ),
        accent: item.accent,
        x: item.x,
        y: item.y,
        // Ícone emoji omitido no export (tofu no drawtext); ver stripEmojiForExport.
        text: stripEmojiForExport(item.isCaption
          ? (item.captionMode === "source" ? (item.captionEnglish || item.text) : [item.captionEnglish || item.text, item.captionTranslation].filter(Boolean).join("\n"))
          : item.text),
        color: item.color,
        fontSize: item.fontSize,
        fontFamily: item.fontFamily || "Arial",
        fontWeight: item.fontWeight || 900,
        textAlign: item.textAlign || "center",
        isCaption: !!item.isCaption,
        captionWords: item.isCaption && item.captionMode === "karaoke"
          ? captionWordsForKaraoke(item.captionWords, item.captionEnglish || item.text, item.startMs, item.endMs)
          : [],
        captionAccent: item.accent,
        captionBackgroundColor: item.captionBackgroundColor || "#000000",
        captionBackgroundOpacity: item.captionBackgroundOpacity ?? 0.76,
        captionWidth: item.captionWidth ?? 90,
        captionPaddingEm: item.captionPaddingEm ?? 0.32,
        lucideIconPng: iconName && lucideIconLibrary[iconName]
          ? await renderLucideIconPng(iconName, item.lucideIconColor || item.accent, iconSize)
          : undefined,
        lucideIconAnchor: item.lucideIconAnchor || "left",
        lucideIconSize: iconSize,
        ...getLucideIconExportOffset(item, iconSize),
      };
    }));

  return {
    projectId: input.projectId,
    destination: input.destination,
    clips: exportClips,
    motion,
    imageOverlays: input.imageOverlays.filter(item => item.visible !== false).map(item => ({
      id: item.id,
      parentId: item.parentId,
      parentChain: parentChainForExport(item, input.motionElements, input.audioEnvelopeFor),
      assetId: item.assetId,
      startMs: item.startMs,
      endMs: item.endMs,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      soundId: item.soundId || "",
      soundVolume: item.soundVolume,
      entranceAnimation: item.entranceAnimation || "none",
      entranceDurationMs: Math.min(Math.max(100, Math.min(3000, item.entranceDurationMs ?? 600)), Math.max(1, item.endMs - item.startMs)),
      effects: normalizeEffects(item.effects),
      colorGrade: normalizeColorGrade(item.colorGrade),
    })),
    // Objeto nulo nunca renderiza: só viaja dentro do parentChain dos filhos.
    motionElements: input.motionElements
      .filter(item => item.visible !== false && item.kind !== "null")
      .map(item => ({
      id: item.id,
      parentId: item.kind === "progress-bar" ? undefined : item.parentId,
      parentChain: item.kind === "progress-bar"
        ? undefined
        : parentChainForExport(item, input.motionElements, input.audioEnvelopeFor),
      kind: item.kind,
      text: stripEmojiForExport(item.text),
      startMs: Math.round(item.startMs),
      endMs: Math.round(item.endMs),
      x: item.x,
      y: item.y,
      width: Math.round(item.width),
      height: Math.round(item.height),
      fontSize: Math.round(item.fontSize),
      color: item.color,
      accentColor: item.accentColor,
      backgroundColor: item.backgroundColor,
      opacity: item.opacity,
      shape: item.shape,
      entrance: item.entrance,
      entranceDurationMs: Math.round(item.entranceDurationMs),
      progressPosition: item.progressPosition,
      glowEnabled: item.glowEnabled,
      glowColor: item.glowColor,
      glowRadius: Math.round(item.glowRadius),
      glowIntensity: item.glowIntensity,
      glowPulse: item.glowPulse,
      keyframes: item.kind === "progress-bar" ? undefined : normalizeKeyframes(item.keyframes),
      effects: item.kind === "progress-bar" ? undefined : normalizeEffects(item.effects),
      expressions: item.kind === "progress-bar" ? undefined : expressionsForExport(
        item.expressions, item.startMs, 0, item.endMs - item.startMs,
        input.audioEnvelopeFor,
      ),
      // Shape layer vetorial + trim paths (shapes.ts -> export/shapes.rs).
      vector: item.kind === "shape" ? normalizeVectorShape(item.vector, item.shape, item.color) : undefined,
      // Fundo animado (backgrounds.ts -> export/backgrounds.rs).
      background: item.kind === "background" ? normalizeBackground(item.background) : undefined,
    })),
    soundEffects: [
      ...input.textLayers.filter(item => !!item.soundId).map(item => ({
        soundId: item.soundId!, timelineStartMs: item.startMs, volume: item.soundVolume ?? 80,
      })),
      ...input.imageOverlays.filter(item => !!item.soundId).map(item => ({
        soundId: item.soundId!, timelineStartMs: item.startMs, volume: item.soundVolume,
      })),
    ],
  };
}
