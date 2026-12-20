import {
  BACKGROUND_VARIANT_LABELS,
  MAX_EXPORT_PARTICLES,
  MAX_PARTICLES,
  normalizeBackground,
} from "./backgrounds";
import type { BackgroundSpec, BackgroundVariant } from "./backgrounds";

type Props = {
  spec: BackgroundSpec;
  onChange: (spec: BackgroundSpec) => void;
};

/**
 * Propriedades do fundo animado (backgrounds.ts): variante e os
 * parâmetros principais dela. Os parâmetros das outras variantes
 * ficam guardados na spec ao trocar de variante.
 */
export default function BackgroundProperties({ spec, onChange }: Props) {
  const patch = (partial: Partial<BackgroundSpec>) =>
    onChange(normalizeBackground({ ...spec, ...partial }));
  const percent = (value: number) => Math.round(value * 100);

  return <details open className="property-section">
    <summary>Fundo animado</summary>
    <label>Variante<select
      value={spec.variant}
      onChange={event => patch({ variant: event.target.value as BackgroundVariant })}
    >
      {(Object.keys(BACKGROUND_VARIANT_LABELS) as BackgroundVariant[]).map(variant => (
        <option key={variant} value={variant}>{BACKGROUND_VARIANT_LABELS[variant]}</option>
      ))}
    </select></label>
    <small className="mg-hint">
      A ordem na lista de elementos manda: deixe o fundo primeiro para ficar
      atrás dos outros elementos. Textos e imagens ficam abaixo dos elementos,
      então gradiente opaco cobre texto — use um título depois do fundo ou
      opacidade parcial.
    </small>

    {spec.variant === "particles" && <>
      <label>Quantidade <strong>{spec.particleCount}</strong><input
        type="range" min="0" max={MAX_PARTICLES} step="1" value={spec.particleCount}
        onChange={event => patch({ particleCount: Number(event.target.value) })}
      /></label>
      {spec.particleCount > MAX_EXPORT_PARTICLES && <small className="mg-hint">
        No export entram no máximo {MAX_EXPORT_PARTICLES} partículas (custo do
        FFmpeg); o preview mostra todas.
      </small>}
      <div className="motion-colors">
        <label>Cor das partículas<input
          type="color" value={spec.particleColor}
          onChange={event => patch({ particleColor: event.target.value })}
        /></label>
      </div>
      <label>Tamanho (raio) <strong>{Math.round(spec.particleSize)} px</strong><input
        type="range" min="1" max="40" step="1" value={spec.particleSize}
        onChange={event => patch({ particleSize: Number(event.target.value) })}
      /></label>
      <label>Opacidade das partículas <strong>{percent(spec.particleOpacity)}%</strong><input
        type="range" min="0" max="100" value={percent(spec.particleOpacity)}
        onChange={event => patch({ particleOpacity: Number(event.target.value) / 100 })}
      /></label>
      <label>Velocidade de subida <strong>{Math.round(spec.particleSpeed)} px/s</strong><input
        type="range" min="0" max="400" step="5" value={spec.particleSpeed}
        onChange={event => patch({ particleSpeed: Number(event.target.value) })}
      /></label>
      <label>Dispersão <strong>{percent(spec.particleSpread)}%</strong><input
        type="range" min="0" max="100" value={percent(spec.particleSpread)}
        onChange={event => patch({ particleSpread: Number(event.target.value) / 100 })}
      /></label>
      <label>Semente (seed)<input
        type="number" min="0" max="999999" step="1" value={spec.seed}
        onChange={event => patch({ seed: Number(event.target.value) || 0 })}
      /></label>
      <small className="mg-hint">Mesma semente = mesmas partículas, no preview e no MP4. Troque para variar o desenho.</small>
    </>}

    {spec.variant === "gradient" && <>
      <div className="motion-colors">
        {spec.gradientColors.map((color, index) => (
          <label key={index}>Cor {index + 1}<input
            type="color" value={color}
            onChange={event => {
              const gradientColors = [...spec.gradientColors];
              gradientColors[index] = event.target.value;
              patch({ gradientColors });
            }}
          /></label>
        ))}
      </div>
      <label className="mg-checkbox"><input
        type="checkbox" checked={spec.gradientColors.length === 3}
        onChange={event => patch({
          gradientColors: event.target.checked
            ? [...spec.gradientColors, "#0f766e"]
            : spec.gradientColors.slice(0, 2),
        })}
      /> Terceira cor (no meio)</label>
      <label>Ângulo <strong>{Math.round(spec.gradientAngle)}°</strong><input
        type="range" min="0" max="360" step="1" value={((spec.gradientAngle % 360) + 360) % 360}
        onChange={event => patch({ gradientAngle: Number(event.target.value) })}
      /></label>
      <label>Giro do ângulo <strong>{spec.gradientSpeed}°/s</strong><input
        type="range" min="-30" max="30" step="1" value={spec.gradientSpeed}
        onChange={event => patch({ gradientSpeed: Number(event.target.value) })}
      /></label>
      <label>Opacidade do gradiente <strong>{percent(spec.gradientOpacity)}%</strong><input
        type="range" min="0" max="100" value={percent(spec.gradientOpacity)}
        onChange={event => patch({ gradientOpacity: Number(event.target.value) / 100 })}
      /></label>
    </>}

    {spec.variant === "grid" && <>
      <div className="motion-colors">
        <label>Cor da grade<input
          type="color" value={spec.gridColor}
          onChange={event => patch({ gridColor: event.target.value })}
        /></label>
      </div>
      <label>Espaçamento <strong>{Math.round(spec.gridSpacing)} px</strong><input
        type="range" min="24" max="400" step="2" value={spec.gridSpacing}
        onChange={event => patch({ gridSpacing: Number(event.target.value) })}
      /></label>
      <label>Espessura da linha <strong>{spec.gridThickness} px</strong><input
        type="range" min="1" max="12" step="1" value={spec.gridThickness}
        onChange={event => patch({ gridThickness: Number(event.target.value) })}
      /></label>
      <label>Opacidade da grade <strong>{percent(spec.gridOpacity)}%</strong><input
        type="range" min="0" max="100" value={percent(spec.gridOpacity)}
        onChange={event => patch({ gridOpacity: Number(event.target.value) / 100 })}
      /></label>
      <label>Velocidade <strong>{Math.round(spec.gridSpeed)} px/s</strong><input
        type="range" min="0" max="400" step="5" value={spec.gridSpeed}
        onChange={event => patch({ gridSpeed: Number(event.target.value) })}
      /></label>
      <label>Direção do movimento<select
        value={String(((spec.gridDirection % 360) + 360) % 360)}
        onChange={event => patch({ gridDirection: Number(event.target.value) })}
      >
        <option value="0">Para a direita →</option>
        <option value="45">Diagonal ↘</option>
        <option value="90">Para baixo ↓</option>
        <option value="135">Diagonal ↙</option>
        <option value="180">Para a esquerda ←</option>
        <option value="225">Diagonal ↖</option>
        <option value="270">Para cima ↑</option>
        <option value="315">Diagonal ↗</option>
      </select></label>
    </>}

    <div className="motion-colors">
      <label>Cor de base<input
        type="color" value={spec.baseColor}
        onChange={event => patch({ baseColor: event.target.value })}
      /></label>
    </div>
    <label>Opacidade da base <strong>{percent(spec.baseOpacity)}%</strong><input
      type="range" min="0" max="100" value={percent(spec.baseOpacity)}
      onChange={event => patch({ baseOpacity: Number(event.target.value) / 100 })}
    /></label>
    <small className="mg-hint">Base 0% = transparente: o clipe/quadro atrás aparece (partículas suaves sobre o quadro branco).</small>
  </details>;
}
