import { useState } from "react";
import { Trash2 } from "lucide-react";
import {
  LAYER_EXPRESSION_LABELS,
  LAYER_EXPRESSION_TYPES,
  MAX_EXPRESSIONS_PER_LAYER,
  createLayerExpression,
  normalizeExpressions,
} from "./expressions";
import type {
  ExpressionProperty,
  LayerExpression,
  LayerExpressionType,
} from "./expressions";
import { KEYFRAME_EASINGS, KEYFRAME_PROPERTY_LABELS } from "./keyframes";
import type { KeyframeEasing } from "./keyframes";

export type AudioClipOption = { id: string; label: string };

type Props = {
  expressions: LayerExpression[] | undefined;
  /** Clipes de áudio/vídeo da timeline (fonte do pulse-audio). */
  audioClips?: AudioClipOption[];
  onChange: (expressions: LayerExpression[] | undefined) => void;
};

const PROPERTIES: ExpressionProperty[] = ["x", "y", "scale", "rotation", "opacity"];

/**
 * Editor mínimo de expressões (expressions.ts): adiciona por tipo +
 * propriedade, edita os parâmetros principais, liga/desliga e remove.
 * A ordem da lista é a ordem de aplicação, depois dos keyframes.
 */
export default function ExpressionProperties({
  expressions, audioClips = [], onChange,
}: Props) {
  const [newType, setNewType] = useState<LayerExpressionType>("wiggle");
  const [newProperty, setNewProperty] = useState<ExpressionProperty>("scale");
  const list = expressions ?? [];

  function patch(index: number, next: LayerExpression) {
    onChange(normalizeExpressions(
      list.map((expression, i) => (i === index ? next : expression)),
    ));
  }

  function add() {
    const expression = createLayerExpression(newType, newProperty);
    if (expression.type === "pulse-audio" && audioClips.length) {
      expression.audioClipId = audioClips[0].id;
    }
    onChange(normalizeExpressions([...list, expression]));
  }

  const numberField = (
    label: string,
    value: number,
    step: number,
    onValue: (value: number) => void,
  ) => <label>{label}<input
    type="number"
    step={step}
    value={value}
    onChange={event => {
      const next = Number(event.target.value);
      if (Number.isFinite(next)) onValue(next);
    }}
  /></label>;

  return <details open className="property-section">
    <summary>Expressões</summary>
    <small className="mg-hint">
      Animação automática depois dos keyframes: tremor suave, vai e volta,
      pulso seguindo o áudio da narração ou deriva constante. A ordem da
      lista é a ordem de aplicação.
    </small>
    {list.map((expression, index) => <div
      key={index}
      style={{
        border: "1px solid var(--border, #3f3f46)", borderRadius: 8,
        padding: 8, marginTop: 8,
      }}
    >
      <div style={{
        display: "flex", justifyContent: "space-between",
        alignItems: "center", gap: 8,
      }}>
        <label className="mg-checkbox">
          <input
            type="checkbox"
            checked={expression.enabled}
            onChange={event => patch(index, {
              ...expression, enabled: event.target.checked,
            })}
          />
          <b style={{ fontSize: 12 }}>
            {LAYER_EXPRESSION_LABELS[expression.type]} ·{" "}
            {KEYFRAME_PROPERTY_LABELS[expression.property]}
          </b>
        </label>
        <button
          type="button"
          className="secondary-action"
          title="Remover expressão"
          onClick={() => onChange(normalizeExpressions(
            list.filter((_, i) => i !== index),
          ))}
        ><Trash2 size={12} /></button>
      </div>
      <label>Propriedade<select
        value={expression.property}
        onChange={event => {
          const property = event.target.value as ExpressionProperty;
          // Drift só existe em x/y; trocar p/ outra propriedade mantém
          // o tipo trocando para wiggle (não some sem aviso visual).
          if (expression.type === "drift" && property !== "x" && property !== "y") {
            patch(index, {
              ...createLayerExpression("wiggle", property),
              enabled: expression.enabled,
            });
          } else {
            patch(index, { ...expression, property } as LayerExpression);
          }
        }}
      >
        {PROPERTIES.map(property => (
          <option key={property} value={property}>
            {KEYFRAME_PROPERTY_LABELS[property]}
          </option>
        ))}
      </select></label>
      {expression.type === "wiggle" && <div className="motion-fields two">
        {numberField("Frequência (Hz)", expression.freqHz, 0.1,
          value => patch(index, { ...expression, freqHz: value }))}
        {numberField("Amplitude", expression.amplitude, 0.05,
          value => patch(index, { ...expression, amplitude: value }))}
        {numberField("Semente (seed)", expression.seed, 1,
          value => patch(index, { ...expression, seed: Math.round(value) }))}
      </div>}
      {expression.type === "loop" && <>
        <div className="motion-fields two">
          {numberField("Período (ms)", expression.periodMs, 50,
            value => patch(index, { ...expression, periodMs: Math.round(value) }))}
          {numberField("De (from)", expression.from, 0.05,
            value => patch(index, { ...expression, from: value }))}
          {numberField("Até (to)", expression.to, 0.05,
            value => patch(index, { ...expression, to: value }))}
        </div>
        <label>Curva<select
          value={expression.easing}
          onChange={event => patch(index, {
            ...expression, easing: event.target.value as KeyframeEasing,
          })}
        >
          {KEYFRAME_EASINGS.map(easing => (
            <option key={easing} value={easing}>{easing}</option>
          ))}
        </select></label>
        <label className="mg-checkbox">
          <input
            type="checkbox"
            checked={expression.pingpong}
            onChange={event => patch(index, {
              ...expression, pingpong: event.target.checked,
            })}
          /> Vai e volta (pingpong)
        </label>
      </>}
      {expression.type === "pulse-audio" && <>
        <label>Áudio que pulsa<select
          value={expression.audioClipId ?? ""}
          onChange={event => patch(index, {
            ...expression,
            audioClipId: event.target.value || undefined,
            assetName: event.target.value ? undefined : expression.assetName,
          })}
        >
          <option value="">
            {expression.assetName
              ? `Arquivo: ${expression.assetName}`
              : "Selecione um clipe de áudio"}
          </option>
          {audioClips.map(clip => (
            <option key={clip.id} value={clip.id}>{clip.label}</option>
          ))}
        </select></label>
        {!audioClips.length && <small className="mg-hint">
          Nenhum clipe de áudio/vídeo na timeline: adicione a narração
          para o pulso funcionar (sem áudio, a camada fica no valor base).
        </small>}
        <div className="motion-fields two">
          {numberField("Intensidade (amount)", expression.amount, 0.05,
            value => patch(index, { ...expression, amount: value }))}
          {numberField("Suavização (0–1)", expression.smoothing, 0.1,
            value => patch(index, { ...expression, smoothing: value }))}
        </div>
      </>}
      {expression.type === "drift" && <div className="motion-fields two">
        {numberField("Velocidade X (%/s)", expression.vx, 0.5,
          value => patch(index, { ...expression, vx: value }))}
        {numberField("Velocidade Y (%/s)", expression.vy, 0.5,
          value => patch(index, { ...expression, vy: value }))}
      </div>}
    </div>)}
    {list.length < MAX_EXPRESSIONS_PER_LAYER && <>
      <div className="motion-fields two" style={{ marginTop: 10 }}>
        <label>Tipo<select
          value={newType}
          onChange={event => setNewType(event.target.value as LayerExpressionType)}
        >
          {LAYER_EXPRESSION_TYPES.map(type => (
            <option key={type} value={type}>{LAYER_EXPRESSION_LABELS[type]}</option>
          ))}
        </select></label>
        <label>Propriedade<select
          value={newProperty}
          onChange={event => setNewProperty(event.target.value as ExpressionProperty)}
        >
          {PROPERTIES
            .filter(property => newType !== "drift" || property === "x" || property === "y")
            .map(property => (
              <option key={property} value={property}>
                {KEYFRAME_PROPERTY_LABELS[property]}
              </option>
            ))}
        </select></label>
      </div>
      <button type="button" className="secondary-action" onClick={add}>
        Adicionar expressão
      </button>
    </>}
  </details>;
}
