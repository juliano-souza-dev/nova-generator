import { useState } from "react";
import { Trash2 } from "lucide-react";
import {
  KEYFRAME_EASINGS,
  KEYFRAME_EASING_LABELS,
  KEYFRAME_PROPERTIES,
  KEYFRAME_PROPERTY_LABELS,
  KEYFRAME_VALUE_RANGES,
  applyKeyframes,
  hasAnyKeyframes,
  normalizeKeyframes,
  removeKeyframe,
  upsertKeyframe,
} from "./keyframes";
import type { KeyframeEasing, KeyframeProperty, LayerKeyframes } from "./keyframes";

type Props = {
  keyframes: LayerKeyframes | undefined;
  /** Início/fim da camada (ms absolutos); keyframes são relativos ao início. */
  startMs: number;
  endMs: number;
  playheadMs: number;
  /** Âncora atual da camada (x/y em %); escala/rotação/opacidade neutras. */
  baseX: number;
  baseY: number;
  onChange: (keyframes: LayerKeyframes | undefined) => void;
};

const VALUE_STEPS: Record<KeyframeProperty, number> = {
  x: 1,
  y: 1,
  scale: 0.05,
  rotation: 5,
  opacity: 0.05,
};

/**
 * Editor mínimo de keyframes (sem editor de curva gráfico): grava os valores
 * atuais no playhead, lista/edita/remove por propriedade. A curva de cada
 * keyframe vale para o trecho até o próximo da mesma propriedade.
 */
export default function KeyframeProperties({
  keyframes, startMs, endMs, playheadMs, baseX, baseY, onChange,
}: Props) {
  const [newEasing, setNewEasing] = useState<KeyframeEasing>("easeOut");
  const durationMs = Math.max(0, endMs - startMs);
  const relativeMs = Math.max(0, Math.min(durationMs, Math.round(playheadMs - startMs)));
  const playheadInside = playheadMs >= startMs && playheadMs <= endMs;

  // Valores efetivos no playhead (o que o botão grava): x/y amostrados ou a
  // âncora, escala/rotação/opacidade amostradas ou neutras.
  const current = applyKeyframes(
    { x: baseX, y: baseY, scale: 1, rotation: 0, opacity: 1 },
    keyframes,
    relativeMs,
  );
  const currentValues: Record<KeyframeProperty, number> = {
    x: round(current.x),
    y: round(current.y),
    scale: round(current.scaleFactor),
    rotation: round(current.rotation),
    opacity: round(current.opacityFactor),
  };

  function recordAll() {
    let next = keyframes;
    for (const property of KEYFRAME_PROPERTIES) {
      next = upsertKeyframe(next, property, {
        timeMs: relativeMs,
        value: currentValues[property],
        easing: newEasing,
      });
    }
    onChange(next);
  }

  function recordOne(property: KeyframeProperty) {
    onChange(upsertKeyframe(keyframes, property, {
      timeMs: relativeMs,
      value: currentValues[property],
      easing: newEasing,
    }));
  }

  function patchKeyframe(
    property: KeyframeProperty,
    timeMs: number,
    patch: Partial<{ value: number; easing: KeyframeEasing }>,
  ) {
    const track = keyframes?.[property] ?? [];
    const existing = track.find(kf => kf.timeMs === timeMs);
    if (!existing) return;
    onChange(upsertKeyframe(keyframes, property, { ...existing, ...patch }));
  }

  return <details open className="property-section">
    <summary>Keyframes</summary>
    <small className="mg-hint">
      Animam posição, escala, rotação e opacidade ao longo da camada, por cima
      da animação de entrada. Tempos relativos ao início da camada.
      {!playheadInside && " O playhead está fora da camada: o keyframe entra na borda mais próxima."}
    </small>
    <label>Curva dos novos keyframes<select
      value={newEasing}
      onChange={event => setNewEasing(event.target.value as KeyframeEasing)}
    >
      {KEYFRAME_EASINGS.map(easing => (
        <option key={easing} value={easing}>{KEYFRAME_EASING_LABELS[easing]}</option>
      ))}
    </select></label>
    <button type="button" className="secondary-action" onClick={recordAll}>
      Adicionar keyframe no playhead ({(relativeMs / 1000).toFixed(2)}s)
    </button>
    {KEYFRAME_PROPERTIES.map(property => {
      const track = keyframes?.[property] ?? [];
      const range = KEYFRAME_VALUE_RANGES[property];
      return <div key={property} style={{ marginTop: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <b style={{ fontSize: 12 }}>{KEYFRAME_PROPERTY_LABELS[property]}</b>
          <button
            type="button"
            className="secondary-action"
            title={`Gravar ${KEYFRAME_PROPERTY_LABELS[property]} atual no playhead`}
            onClick={() => recordOne(property)}
          >+ no playhead</button>
        </div>
        {track.length === 0
          ? <small className="mg-hint">Sem keyframes (valor atual: {currentValues[property]}).</small>
          : track.map(keyframe => <div
            key={keyframe.timeMs}
            style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}
          >
            <span style={{ fontSize: 12, minWidth: 52 }}>{(keyframe.timeMs / 1000).toFixed(2)}s</span>
            <input
              type="number"
              aria-label={`Valor de ${KEYFRAME_PROPERTY_LABELS[property]} em ${(keyframe.timeMs / 1000).toFixed(2)}s`}
              min={range.min}
              max={range.max}
              step={VALUE_STEPS[property]}
              value={keyframe.value}
              style={{ width: 76 }}
              onChange={event => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) patchKeyframe(property, keyframe.timeMs, { value });
              }}
            />
            <select
              aria-label={`Curva a partir de ${(keyframe.timeMs / 1000).toFixed(2)}s`}
              value={keyframe.easing}
              style={{ flex: 1, minWidth: 0 }}
              onChange={event => patchKeyframe(property, keyframe.timeMs, {
                easing: event.target.value as KeyframeEasing,
              })}
            >
              {KEYFRAME_EASINGS.map(easing => (
                <option key={easing} value={easing}>{easing}</option>
              ))}
            </select>
            <button
              type="button"
              className="secondary-action"
              title="Remover keyframe"
              onClick={() => onChange(removeKeyframe(keyframes, property, keyframe.timeMs))}
            ><Trash2 size={12} /></button>
          </div>)}
      </div>;
    })}
    {hasAnyKeyframes(keyframes) && <button
      type="button"
      className="secondary-action"
      style={{ marginTop: 10 }}
      onClick={() => onChange(normalizeKeyframes(undefined))}
    >Limpar todos os keyframes</button>}
  </details>;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
