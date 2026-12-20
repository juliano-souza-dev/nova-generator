import { Copy, Trash2 } from "lucide-react";
import { MOTION_ELEMENT_LABELS, MOTION_ELEMENT_SHAPE_LABELS } from "./elements";
import KeyframeProperties from "./KeyframeProperties";
import ParentProperties from "./ParentProperties";
import EffectProperties from "./EffectProperties";
import ExpressionProperties from "./ExpressionProperties";
import BackgroundProperties from "./BackgroundProperties";
import { defaultBackground } from "./backgrounds";
import type { AudioClipOption } from "./ExpressionProperties";
import type { MotionElement, MotionElementEntrance, MotionElementShape } from "./elements";
import { defaultVectorShape, isClosedVectorShape, normalizeVectorShape, VECTOR_DIRECTION_LABELS } from "./shapes";
import type { VectorShapeDirection, VectorShapeSpec } from "./shapes";
import { KEYFRAME_EASINGS, KEYFRAME_EASING_LABELS } from "./keyframes";
import type { KeyframeEasing } from "./keyframes";

type Props = {
  element: MotionElement;
  /** Todos os elementos (opções de pai = objetos nulos). */
  elements: MotionElement[];
  playheadMs: number;
  /** Clipes de áudio/vídeo da timeline (pulse-audio). */
  audioClips?: AudioClipOption[];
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
export default function ElementProperties({ element, elements, playheadMs, audioClips, onChange, onDelete, onDuplicate }: Props) {
  const isText = element.kind === "title" || element.kind === "lower-third";
  const isProgress = element.kind === "progress-bar";
  const isNull = element.kind === "null";
  const isBackground = element.kind === "background";
  const durationSeconds = Math.max(0.3, (element.endMs - element.startMs) / 1000);

  return <>
    <div className="editor-panel-head">
      <div>
        <b>{MOTION_ELEMENT_LABELS[element.kind]}</b>
        <small>{isNull ? "Camada invisível de controle — só marcador no preview, nunca no vídeo" : isBackground ? "Partículas, gradiente vivo ou grade — atrás dos outros elementos se for o primeiro da lista" : "Elemento de motion graphics"}</small>
      </div>
    </div>
    <div className="properties-scroll">
      {(isText || isNull) && <details open className="property-section">
        <summary>{isNull ? "Nome" : "Conteúdo"}</summary>
        <label>Texto<textarea
          className="motion-textarea"
          rows={3}
          value={element.text}
          maxLength={500}
          onChange={event => onChange({ text: event.target.value })}
          placeholder={isNull ? "Ex.: Câmera, Fundo, Frente" : "Ex.: Aprenda *inglês* de verdade"}
        /></label>
        {isNull
          ? <small className="mg-hint">Vincule textos, elementos e imagens a este nulo (seção Pai nas propriedades deles) e anime o transform dele — todos os filhos seguem juntos.</small>
          : <small className="mg-hint">Use *asteriscos* ao redor da palavra-chave para destacá-la na cor de destaque.</small>}
      </details>}

      {element.kind === "shape" && <details open className="property-section">
        <summary>Forma</summary>
        <label>Tipo<select
          value={element.shape}
          onChange={event => {
            const shape = event.target.value as MotionElementShape;
            onChange({
              shape,
              vector: element.vector
                ? normalizeVectorShape(element.vector, shape, element.color)
                : undefined,
            });
          }}
        >
          {(Object.keys(MOTION_ELEMENT_SHAPE_LABELS) as MotionElementShape[]).map(shape => (
            <option key={shape} value={shape}>{MOTION_ELEMENT_SHAPE_LABELS[shape]}</option>
          ))}
        </select></label>
      </details>}

      {element.kind === "shape" && <details open className="property-section">
        <summary>Traço e trim paths</summary>
        <label className="mg-checkbox"><input
          type="checkbox" checked={!!element.vector}
          onChange={event => onChange({
            vector: event.target.checked
              ? {
                  ...defaultVectorShape(element.shape, element.color),
                  // Ligar já vem desenhando: trim 0 -> 100% em 0,7 s.
                  trimDurationMs: 700,
                }
              : undefined,
            entrance: event.target.checked ? "none" : element.entrance,
          })}
        /> Forma vetorial desenhável (traço + trim)</label>
        {element.vector && (() => {
          const vector = element.vector;
          const patchVector = (patch: Partial<VectorShapeSpec>) =>
            onChange({ vector: normalizeVectorShape({ ...vector, ...patch }, element.shape, element.color) });
          const closed = isClosedVectorShape(element.shape);
          const animated = vector.trimDurationMs > 0;
          return <>
            <div className="motion-colors">
              <label>Cor do traço<input
                type="color" value={vector.strokeColor}
                onChange={event => patchVector({ strokeColor: event.target.value })}
              /></label>
              {closed && vector.fillEnabled && <label>Preenchimento<input
                type="color" value={vector.fillColor}
                onChange={event => patchVector({ fillColor: event.target.value })}
              /></label>}
            </div>
            <label>Espessura do traço <strong>{Math.round(vector.strokeWidth)} px</strong><input
              type="range" min="2" max="60" step="1" value={vector.strokeWidth}
              onChange={event => patchVector({ strokeWidth: Number(event.target.value) })}
            /></label>
            {element.shape === "rounded-rect" && <label>Raio dos cantos <strong>{Math.round(vector.cornerRadius)} px</strong><input
              type="range" min="0" max="300" step="2" value={vector.cornerRadius}
              onChange={event => patchVector({ cornerRadius: Number(event.target.value) })}
            /></label>}
            {element.shape === "underline" && <label>Curva do sublinhado <strong>{Math.round(vector.curve)} px</strong><input
              type="range" min="0" max="120" step="1" value={vector.curve}
              onChange={event => patchVector({ curve: Number(event.target.value) })}
            /></label>}
            {closed && <>
              <label className="mg-checkbox"><input
                type="checkbox" checked={vector.fillEnabled}
                onChange={event => patchVector({ fillEnabled: event.target.checked })}
              /> Preenchimento</label>
              {vector.fillEnabled && <label>Opacidade do preenchimento <strong>{Math.round(vector.fillOpacity * 100)}%</strong><input
                type="range" min="0" max="100" value={Math.round(vector.fillOpacity * 100)}
                onChange={event => patchVector({ fillOpacity: Number(event.target.value) / 100 })}
              /></label>}
            </>}
            {!closed && <>
              <label className="mg-checkbox"><input
                type="checkbox" checked={vector.arrowHead}
                onChange={event => patchVector({ arrowHead: event.target.checked })}
              /> Ponta de seta</label>
              {vector.arrowHead && <label>Tamanho da ponta <strong>{Math.round(vector.arrowHeadSize)} px</strong><input
                type="range" min="12" max="160" step="2" value={vector.arrowHeadSize}
                onChange={event => patchVector({ arrowHeadSize: Number(event.target.value) })}
              /></label>}
            </>}
            <label className="mg-checkbox"><input
              type="checkbox" checked={vector.roundCap}
              onChange={event => patchVector({ roundCap: event.target.checked })}
            /> Ponta do traço arredondada</label>
            <label>Direção do desenho<select
              value={vector.direction}
              onChange={event => patchVector({ direction: event.target.value as VectorShapeDirection })}
            >
              {(Object.keys(VECTOR_DIRECTION_LABELS) as VectorShapeDirection[]).map(direction => (
                <option key={direction} value={direction}>{VECTOR_DIRECTION_LABELS[direction]}</option>
              ))}
            </select></label>
            <label>Trim início <strong>{Math.round(vector.trimStart * 100)}%</strong><input
              type="range" min="0" max="100" value={Math.round(vector.trimStart * 100)}
              onChange={event => patchVector({ trimStart: Number(event.target.value) / 100 })}
            /></label>
            <label>Trim fim <strong>{Math.round(vector.trimEnd * 100)}%</strong><input
              type="range" min="0" max="100" value={Math.round(vector.trimEnd * 100)}
              onChange={event => patchVector({ trimEnd: Number(event.target.value) / 100 })}
            /></label>
            <label className="mg-checkbox"><input
              type="checkbox" checked={animated}
              onChange={event => patchVector(event.target.checked
                ? { trimDurationMs: 700, trimFromStart: vector.trimStart, trimFromEnd: vector.trimStart }
                : { trimDurationMs: 0 })}
            /> Animar o trim (desenhar)</label>
            {animated && <>
              <label>Atraso do desenho <strong>{(vector.trimDelayMs / 1000).toFixed(2)} s</strong><input
                type="range" min="0" max="3000" step="50" value={vector.trimDelayMs}
                onChange={event => patchVector({ trimDelayMs: Number(event.target.value) })}
              /></label>
              <label>Duração do desenho <strong>{(vector.trimDurationMs / 1000).toFixed(2)} s</strong><input
                type="range" min="100" max="5000" step="50" value={vector.trimDurationMs}
                onChange={event => patchVector({ trimDurationMs: Number(event.target.value) })}
              /></label>
              <label>Curva (easing)<select
                value={vector.trimEasing}
                onChange={event => patchVector({ trimEasing: event.target.value as KeyframeEasing })}
              >
                {KEYFRAME_EASINGS.map(easing => (
                  <option key={easing} value={easing}>{KEYFRAME_EASING_LABELS[easing]}</option>
                ))}
              </select></label>
              <small className="mg-hint">O desenho vai de {Math.round(vector.trimFromStart * 100)}–{Math.round(vector.trimFromEnd * 100)}% até o trim acima. Volte o playhead ao início do elemento para rever.</small>
            </>}
          </>;
        })()}
      </details>}

      {isBackground && <BackgroundProperties
        spec={element.background ?? defaultBackground()}
        onChange={background => onChange({ background })}
      />}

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
        {element.kind !== "title" && !isNull && <>
          <label>Largura <strong>{Math.round(element.width)} px</strong><input
            type="range" min="40" max="1080" step="4" value={element.width}
            onChange={event => onChange({ width: Number(event.target.value) })}
          /></label>
          <label>Altura <strong>{Math.round(element.height)} px</strong><input
            type="range" min="8" max="1920" step="4" value={element.height}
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
        {!isNull && !isBackground && <div className="motion-colors">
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
        </div>}
        <label>Opacidade{isNull ? " (multiplica os filhos)" : ""} <strong>{Math.round(element.opacity * 100)}%</strong><input
          type="range" min={isNull ? "0" : "5"} max="100" value={Math.round(element.opacity * 100)}
          onChange={event => onChange({ opacity: Number(event.target.value) / 100 })}
        /></label>
      </details>

      {isNull && <details open className="property-section">
        <summary>Transform (filhos seguem)</summary>
        <label>Escala <strong>{Math.round((element.scale ?? 1) * 100)}%</strong><input
          type="range" min="0" max="300" step="1" value={Math.round((element.scale ?? 1) * 100)}
          onChange={event => onChange({ scale: Number(event.target.value) / 100 })}
        /></label>
        <label>Rotação <strong>{Math.round(element.rotation ?? 0)}°</strong><input
          type="range" min="-180" max="180" step="1" value={Math.round(element.rotation ?? 0)}
          onChange={event => onChange({ rotation: Number(event.target.value) })}
        /></label>
        <small className="mg-hint">Posição/escala/rotação/opacidade também animam por keyframes (seção abaixo) — é o movimento de câmera dos filhos.</small>
      </details>}

      {!isProgress && <ParentProperties
        childId={element.id}
        parentId={element.parentId}
        elements={elements}
        onChange={parentId => onChange({ parentId })}
      />}

      {!isProgress && !isNull && <details open className="property-section">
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

      {!isProgress && !isNull && !isBackground && <details open className="property-section">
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

      {!isProgress && !isNull && <EffectProperties
        effects={element.effects}
        allowStroke={element.kind === "title"}
        onChange={effects => onChange({ effects })}
      />}

      {!isProgress && <ExpressionProperties
        expressions={element.expressions}
        audioClips={audioClips}
        onChange={expressions => onChange({ expressions })}
      />}

      {!isProgress && <KeyframeProperties
        keyframes={element.keyframes}
        startMs={element.startMs}
        endMs={element.endMs}
        playheadMs={playheadMs}
        baseX={element.x}
        baseY={element.y}
        onChange={keyframes => onChange({ keyframes })}
      />}

      <button type="button" className="secondary-action" onClick={onDuplicate}>
        <Copy size={13}/> Duplicar elemento
      </button>
      <button type="button" className="danger-action property-delete" onClick={onDelete}>
        <Trash2 size={13}/> Excluir elemento
      </button>
    </div>
  </>;
}
