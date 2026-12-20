/**
 * Envelope de amplitude para o pulse-audio (expressions.ts).
 *
 * Não existia waveform/amplitude real no editor (a "waveform" da
 * timeline é decorativa), então o envelope é calculado aqui, no
 * frontend, a partir do arquivo do asset: fetch da URL do Tauri
 * (`convertFileSrc`) + `AudioContext.decodeAudioData` + RMS a cada
 * 50 ms normalizado 0..1. O mesmo envelope alimenta o preview
 * (amostrado no playhead) e o export (recortado/amostrado no payload,
 * ver sliceEnvelopeForExport) — preview e MP4 pulsam igual.
 *
 * Fallback documentado: se o arquivo não decodificar (formato que o
 * WebView não lê, asset removido), o envelope fica ausente e o
 * pulse-audio vale 0 (camada no valor base) no preview e no export.
 */

import { AUDIO_ENVELOPE_STEP_MS } from "./expressions";
import type { AudioEnvelope, LayerExpression } from "./expressions";
import type { TimelineClip } from "../timeline/model";
import { clipDuration } from "../timeline/model";
import type { MediaAsset } from "../../shared/types";

/**
 * RMS por janela de `stepMs` sobre os canais decodificados, normalizado
 * pelo pico e com curva ^0.7 (levanta trechos baixos da narração sem
 * estourar os altos). Puro — testável sem WebAudio.
 */
export function computeAudioEnvelope(
  channels: ReadonlyArray<Float32Array | number[]>,
  sampleRate: number,
  stepMs: number = AUDIO_ENVELOPE_STEP_MS,
): AudioEnvelope {
  const length = channels.reduce((max, channel) => Math.max(max, channel.length), 0);
  if (!length || !(sampleRate > 0)) return { stepMs, values: [] };
  const windowSamples = Math.max(1, Math.round(sampleRate * stepMs / 1000));
  const values: number[] = [];
  let peak = 0;
  for (let start = 0; start < length; start += windowSamples) {
    const end = Math.min(length, start + windowSamples);
    let sumSquares = 0;
    let count = 0;
    for (const channel of channels) {
      for (let i = start; i < Math.min(end, channel.length); i += 1) {
        sumSquares += channel[i] * channel[i];
        count += 1;
      }
    }
    const rms = count ? Math.sqrt(sumSquares / count) : 0;
    values.push(rms);
    if (rms > peak) peak = rms;
  }
  if (peak <= 0) return { stepMs, values: values.map(() => 0) };
  return {
    stepMs,
    values: values.map(value => Math.pow(value / peak, 0.7)),
  };
}

/**
 * Decodifica o arquivo (áudio ou vídeo com trilha de áudio) e devolve o
 * envelope. Lança em erro de fetch/decode — o chamador trata como
 * "sem envelope" (fallback acima).
 */
export async function decodeAudioEnvelope(url: string): Promise<AudioEnvelope> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const AudioContextCtor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextCtor) throw new Error("WebAudio indisponível neste WebView.");
  const context = new AudioContextCtor();
  try {
    const decoded = await context.decodeAudioData(buffer);
    const channels: Float32Array[] = [];
    for (let i = 0; i < decoded.numberOfChannels; i += 1) {
      channels.push(decoded.getChannelData(i));
    }
    return computeAudioEnvelope(channels, decoded.sampleRate);
  } finally {
    void context.close().catch(() => undefined);
  }
}

type PulseExpression = Extract<LayerExpression, { type: "pulse-audio" }>;

/**
 * Clipe que alimenta um pulse-audio: por `audioClipId` exato, ou pelo
 * primeiro clipe cujo asset tem o nome `assetName` (name/originalName,
 * sem diferenciar caixa). Clipe mudo não pulsa (amplitude inaudível).
 */
export function resolvePulseClip(
  expression: PulseExpression,
  clips: TimelineClip[],
  assets: MediaAsset[],
): TimelineClip | undefined {
  if (expression.audioClipId) {
    const clip = clips.find(item => item.id === expression.audioClipId);
    return clip && !clip.muted ? clip : undefined;
  }
  if (expression.assetName) {
    const wanted = expression.assetName.trim().toLowerCase();
    const asset = assets.find(item =>
      item.name.toLowerCase() === wanted
      || item.originalName.toLowerCase() === wanted);
    if (!asset) return undefined;
    return clips.find(item => item.assetId === asset.id && !item.muted);
  }
  return undefined;
}

/**
 * Envelope posicionado para uma camada dona da expressão que começa em
 * `ownerStartMs` (absoluto): offset/validade traduzem tempo relativo da
 * camada -> tempo de fonte do arquivo, e o gain é o volume do clipe.
 * `envelopesByAssetId` é o cache de envelopes decodificados por asset.
 */
export function pulseEnvelopeFor(
  expression: PulseExpression,
  ownerStartMs: number,
  clips: TimelineClip[],
  assets: MediaAsset[],
  envelopesByAssetId: Readonly<Record<string, AudioEnvelope | undefined>>,
): AudioEnvelope | undefined {
  const clip = resolvePulseClip(expression, clips, assets);
  if (!clip) return undefined;
  const envelope = envelopesByAssetId[clip.assetId];
  if (!envelope || !envelope.values.length) return undefined;
  return {
    stepMs: envelope.stepMs,
    values: envelope.values,
    offsetMs: clip.sourceStartMs + ownerStartMs - clip.timelineStartMs,
    validFromMs: clip.sourceStartMs,
    validToMs: clip.sourceStartMs + clipDuration(clip),
    gain: Math.max(0, Math.min(100, clip.volume)) / 100,
  };
}

/** Asset ids que algum pulse-audio (ligado) das listas referencia. */
export function pulseAssetIds(
  expressionLists: ReadonlyArray<LayerExpression[] | undefined>,
  clips: TimelineClip[],
  assets: MediaAsset[],
): string[] {
  const ids = new Set<string>();
  for (const expressions of expressionLists) {
    for (const expression of expressions ?? []) {
      if (expression.type !== "pulse-audio" || !expression.enabled) continue;
      const clip = resolvePulseClip(expression, clips, assets);
      if (clip) ids.add(clip.assetId);
    }
  }
  return [...ids];
}
