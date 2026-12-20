import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  EFFECT_RANGES,
  LAYER_EFFECT_LABELS,
  LAYER_EFFECT_TYPES,
  MAX_EFFECTS_PER_LAYER,
  createLayerEffect,
  normalizeEffects,
} from "./effects";
import type { LayerEffect, LayerEffectType } from "./effects";

type Props = {
  effects: LayerEffect[] | undefined;
  /** Contorno só para texto (camada de texto / elemento título). */
  allowStroke: boolean;
  onChange: (effects: LayerEffect[] | undefined) => void;
};

/**
 * Editor mínimo da pilha de efeitos (estilo After Effects): adicionar,
 * ligar/desligar, reordenar (↑/↓ = ordem de aplicação), ajustar os
 * parâmetros principais e remover. A lista é a ordem de aplicação.
 */
export default function EffectProperties({ effects, allowStroke, onChange }: Props) {
  const [newType, setNewType] = useState<LayerEffectType>("glow");
  const list = normalizeEffects(effects) ?? [];
  const availableTypes = LAYER_EFFECT_TYPES.filter(type => allowStroke || type !== "stroke");

  function commit(next: LayerEffect[]) {
    onChange(next.length ? next : undefined);
  }

  function patch(index: number, change: Partial<LayerEffect>) {
    commit(list.map((effect, i) => i === index ? { ...effect, ...change } as LayerEffect : effect));
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    commit(next);
  }

  function numberField(
    index: number,
    label: string,
    field: string,
    value: number,
    range: { min: number; max: number },
    step = 1,
    suffix = "",
  ) {
    return <label key={field}>{label} <strong>{Math.round(value * 100) / 100}{suffix}</strong><input
      type="range" min={range.min} max={range.max} step={step} value={value}
      onChange={event => patch(index, { [field]: Number(event.target.value) } as Partial<LayerEffect>)}
    /></label>;
  }

  function colorField(index: number, label: string, value: string) {
    return <div className="motion-colors"><label>{label}<input
      type="color" value={value}
      onChange={event => patch(index, { color: event.target.value } as Partial<LayerEffect>)}
    /></label></div>;
  }

  function params(effect: LayerEffect, index: number) {
    switch (effect.type) {
      case "blur":
        return numberField(index, "Raio", "radius", effect.radius, EFFECT_RANGES.blurRadius, 1, " px");
      case "glow":
        return <>
          {colorField(index, "Cor do brilho", effect.color)}
          {numberField(index, "Raio", "radius", effect.radius, EFFECT_RANGES.glowRadius, 1, " px")}
          {numberField(index, "Intensidade", "intensity", effect.intensity, EFFECT_RANGES.glowIntensity, 0.05)}
        </>;
      case "shadow":
        return <>
          {colorField(index, "Cor da sombra", effect.color)}
          <div className="motion-fields two">
            {numberField(index, "Desloc. X", "dx", effect.dx, { min: -200, max: 200 }, 1, " px")}
            {numberField(index, "Desloc. Y", "dy", effect.dy, { min: -200, max: 200 }, 1, " px")}
          </div>
          {numberField(index, "Desfoque da sombra", "blur", effect.blur, EFFECT_RANGES.shadowBlur, 1, " px")}
          {numberField(index, "Opacidade", "opacity", effect.opacity, EFFECT_RANGES.shadowOpacity, 0.05)}
        </>;
      case "stroke":
        return <>
          {colorField(index, "Cor do contorno", effect.color)}
          {numberField(index, "Largura", "width", effect.width, EFFECT_RANGES.strokeWidth, 0.5, " px")}
        </>;
      case "mask-rect":
      case "mask-ellipse":
        return <>
          <div className="motion-fields two">
            {numberField(index, "X", "x", effect.x, { min: -50, max: 100 }, 1, "%")}
            {numberField(index, "Y", "y", effect.y, { min: -50, max: 100 }, 1, "%")}
            {numberField(index, "Largura", "w", effect.w, { min: 0, max: 200 }, 1, "%")}
            {numberField(index, "Altura", "h", effect.h, { min: 0, max: 200 }, 1, "%")}
          </div>
          {numberField(index, "Suavização da borda (feather)", "feather", effect.feather, EFFECT_RANGES.maskFeather, 1, " px")}
        </>;
    }
  }

  return <details open className="property-section">
    <summary>Efeitos</summary>
    <small className="mg-hint">
      Pilha aplicada de cima para baixo, como no After Effects.
      Máscara em % da caixa da camada.
    </small>
    {list.map((effect, index) => <div key={index} className="property-section">
      <div className="clip-toggle-row">
        <label className="mg-checkbox"><input
          type="checkbox" checked={effect.enabled}
          onChange={event => patch(index, { enabled: event.target.checked })}
        /> {LAYER_EFFECT_LABELS[effect.type]}</label>
        <span>
          <button type="button" className="secondary-action" title="Aplicar antes (subir na pilha)"
            disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
          <button type="button" className="secondary-action" title="Aplicar depois (descer na pilha)"
            disabled={index === list.length - 1} onClick={() => move(index, 1)}>↓</button>
          <button type="button" className="secondary-action" title="Remover efeito"
            onClick={() => commit(list.filter((_, i) => i !== index))}><Trash2 size={13}/></button>
        </span>
      </div>
      {effect.enabled && params(effect, index)}
    </div>)}
    {!list.length && <small className="mg-hint">Nenhum efeito nesta camada.</small>}
    <div className="motion-fields two">
      <label>Novo efeito<select
        value={availableTypes.includes(newType) ? newType : availableTypes[0]}
        onChange={event => setNewType(event.target.value as LayerEffectType)}
      >
        {availableTypes.map(type => <option key={type} value={type}>{LAYER_EFFECT_LABELS[type]}</option>)}
      </select></label>
      <button type="button" className="secondary-action"
        disabled={list.length >= MAX_EFFECTS_PER_LAYER}
        onClick={() => commit([...list, createLayerEffect(
          availableTypes.includes(newType) ? newType : availableTypes[0],
        )])}>
        <Plus size={13}/> Adicionar efeito
      </button>
    </div>
  </details>;
}
