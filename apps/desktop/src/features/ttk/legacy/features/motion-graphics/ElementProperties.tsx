import { Copy, Trash2 } from "lucide-react";
import { MOTION_ELEMENT_LABELS, MOTION_ELEMENT_SHAPE_LABELS } from "./elements";
import type { MotionElement, MotionElementEntrance, MotionElementShape } from "./elements";

type Props = {
  element: MotionElement;
  onChange: (patch: Partial<MotionElement>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
};

const POSITION_PRESETS: Array<{ label: string; x: number; y: number }> = [
  { label: "↖", x: 20, y: 16 }, { label: "↑", x: 50, y: 16 }, { label: "↗", x: 80, y: 16 },
  { label: "←", x: 20, y: 50 }, { label: "●", x: 50, y: 50 }, { label: "→", x: 80, y: 50 },
  { label: "↙", x: 20, y: 78 }, { label: "↓", x: 50, y: 78 }, { label: "↘", x: 80, y: 78 },
];

/** Property editor for one motion-graphics element (right panel). */
export default function ElementProperties({ element, onChange, onDelete, onDuplicate }: Props) {
  const isText = element.kind === "title" || element.kind === "lower-third";
  const isProgress = element.kind === "progress-bar";
  const durationSeconds = Math.max(0.3, (element.endMs - element.startMs) / 1000);

  return <>
    <div className="editor-panel-head">
      <div>
        <b>{MOTION_ELEMENT_LABELS[element.kind]}</b>
        <small>Elemento de motion graphics</small>
      </div>
    </div>
    <div className="properties-scroll">
      {isText && <details open className="property-section">
        <summary>Conteúdo</summary>
        <label>Texto<textarea
          className="motion-textarea"
          rows={3}
          value={element.text}
          maxLength={500}
          onChange={event => onChange({ text: event.target.value })}
          placeholder="Ex.: Aprenda *inglês* de verdade"
        /></label>
        <small className="mg-hint">Use *asteriscos* ao redor da palavra-chave para destacá-la na cor de destaque.</small>
      </details>}

      {element.kind === "shape" && <details open className="property-section">
        <summary>Forma</summary>
        <label>Tipo<select
          value={element.shape}
          onChange={event => onChange({ shape: event.target.value as MotionElementShape })}
        >
          {(Object.keys(MOTION_ELEMENT_SHAPE_LABELS) as MotionElementShape[]).map(shape => (
            <option key={shape} value={shape}>{MOTION_ELEMENT_SHAPE_LABELS[shape]}</option>
          ))}
        </select></label>
      </details>}

      <details open className="property-section">
        <summary>Tempo</summary>
        {isProgress
          ? <>
            <small className="mg-hint">Automática: acompanha o vídeo inteiro, do início ao fim.</small>
            <label>Posição<select
              value={element.progressPosition}
              onChange={event => onChange({ progressPosition: event.target.value === "top" ? "top" : "bottom" })}
            >
              <option value="bottom">Base do vídeo</option>
              <option value="top">Topo do vídeo</option>
            </select></label>
          </>
          : <div className="motion-fields two">
            <label>Início (s)<input
              type="number" min="0" step="0.1"
              value={(element.startMs / 1000).toFixed(1)}
              onChange={event => {
                const startMs = Math.max(0, Math.round((Number(event.target.value) || 0) * 1000));
                onChange({ startMs, endMs: startMs + Math.round(durationSeconds * 1000) });
              }}
            /></label>
            <label>Duração (s)<input
              type="number" min="0.3" step="0.1"
              value={durationSeconds.toFixed(1)}
              onChange={event => onChange({
                endMs: element.startMs + Math.max(300, Math.round((Number(event.target.value) || 0.3) * 1000)),
              })}
            /></label>
          </div>}
      </details>

      {!isProgress && <details open className="property-section">
        <summary>Posição e tamanho</summary>
        <div className="mg-position-presets" role="group" aria-label="Posições rápidas">
          {POSITION_PRESETS.map(preset => (
            <button
              key={preset.label}
              type="button"
              className="secondary-action"
              title={`Posição ${preset.x}% × ${preset.y}%`}
              onClick={() => onChange({ x: preset.x, y: preset.y })}
            >{preset.label}</button>
          ))}
        </div>
        <label>Horizontal <strong>{Math.round(element.x)}%</strong><input
          type="range" min="0" max="100" value={element.x}
          onChange={event => onChange({ x: Number(event.target.value) })}
        /></label>
        <label>Vertical <strong>{Math.round(element.y)}%</strong><input
          type="range" min="0" max="100" value={element.y}
          onChange={event => onChange({ y: Number(event.target.value) })}
        /></label>
        {element.kind !== "title" && <>
          <label>Largura <strong>{Math.round(element.width)} px</strong><input
            type="range" min="40" max="1080" step="4" value={element.width}
            onChange={event => onChange({ width: Number(event.target.value) })}
          /></label>
          <label>Altura <strong>{Math.round(element.height)} px</strong><input
            type="range" min="8" max="1200" step="4" value={element.height}
            onChange={event => onChange({ height: Number(event.target.value) })}
          /></label>
        </>}
        {isText && <label>Tamanho da fonte <strong>{Math.round(element.fontSize)} px</strong><input
          type="range" min="24" max="180" step="2" value={element.fontSize}
          onChange={event => onChange({ fontSize: Number(event.target.value) })}
        /></label>}
      </details>}

      {isProgress && <details open className="property-section">
        <summary>Tamanho</summary>
        <label>Espessura <strong>{Math.round(element.height)} px</strong><input
          type="range" min="4" max="60" step="1" value={element.height}
          onChange={event => onChange({ height: Number(event.target.value) })}
        /></label>
      </details>}

      <details open className="property-section">
        <summary>Estilo</summary>
        <div className="motion-colors">
          <label>{element.kind === "shape" ? "Cor" : isProgress ? "Preenchimento" : "Texto"}<input
            type="color" value={element.color}
            onChange={event => onChange({ color: event.target.value })}
          /></label>
          {isText && <label>Destaque<input
            type="color" value={element.accentColor}
            onChange={event => onChange({ accentColor: event.target.value })}
          /></label>}
          {(element.kind === "lower-third" || isProgress) && <label>{isProgress ? "Trilha" : "Faixa"}<input
            type="color" value={element.backgroundColor}
            onChange={event => onChange({ backgroundColor: event.target.value })}
          /></label>}
        </div>
        <label>Opacidade <strong>{Math.round(element.opacity * 100)}%</strong><input
          type="range" min="5" max="100" value={Math.round(element.opacity * 100)}
          onChange={event => onChange({ opacity: Number(event.target.value) / 100 })}
        /></label>
      </details>

      {!isProgress && <details open className="property-section">
        <summary>Animação de entrada</summary>
        <label>Animação<select
          value={element.entrance}
          onChange={event => onChange({ entrance: event.target.value as MotionElementEntrance })}
        >
          <option value="none">Nenhuma</option>
          <option value="fade">Fade (aparecer)</option>
          <option value="slide-left">Slide da esquerda</option>
          <option value="slide-up">Slide de baixo</option>
          <option value="pop">Pop (crescer)</option>
        </select></label>
        {element.entrance !== "none" && <label>Duração da entrada <strong>{(element.entranceDurationMs / 1000).toFixed(2)} s</strong><input
          type="range" min="100" max="3000" step="50" value={element.entranceDurationMs}
          onChange={event => onChange({ entranceDurationMs: Number(event.target.value) })}
        /></label>}
      </details>}

      {!isProgress && <details open className="property-section">
        <summary>Brilho neon</summary>
        <label className="mg-checkbox"><input
          type="checkbox" checked={element.glowEnabled}
          onChange={event => onChange({ glowEnabled: event.target.checked })}
        /> Iluminar elemento (glow)</label>
        {element.glowEnabled && <>
          <div className="motion-colors">
            <label>Cor do brilho<input
              type="color" value={element.glowColor}
              onChange={event => onChange({ glowColor: event.target.value })}
            /></label>
          </div>
          <label>Raio do brilho <strong>{Math.round(element.glowRadius)} px</strong><input
            type="range" min="4" max="80" step="2" value={element.glowRadius}
            onChange={event => onChange({ glowRadius: Number(event.target.value) })}
          /></label>
          <label>Intensidade <strong>{Math.round(element.glowIntensity * 100)}%</strong><input
            type="range" min="10" max="100" value={Math.round(element.glowIntensity * 100)}
            onChange={event => onChange({ glowIntensity: Number(event.target.value) / 100 })}
          /></label>
          <label className="mg-checkbox"><input
            type="checkbox" checked={element.glowPulse}
            onChange={event => onChange({ glowPulse: event.target.checked })}
          /> Pulsação suave</label>
        </>}
      </details>}

      <button type="button" className="secondary-action" onClick={onDuplicate}>
        <Copy size={13}/> Duplicar elemento
      </button>
      <button type="button" className="danger-action property-delete" onClick={onDelete}>
        <Trash2 size={13}/> Excluir elemento
      </button>
    </div>
  </>;
}
