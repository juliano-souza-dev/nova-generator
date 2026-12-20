import {
  COLOR_GRADE_PRESETS,
  COLOR_GRADE_PRESET_IDS,
  COLOR_GRADE_RANGES,
  NEUTRAL_COLOR_GRADE,
  applyColorGradePatch,
  colorGradeFromPreset,
  normalizeColorGrade,
} from "./color-grade";
import type {
  ColorGrade,
  ColorGradeNumericField,
  ColorGradePresetId,
} from "./color-grade";

type Props = {
  grade: ColorGrade | undefined;
  onChange: (grade: ColorGrade | undefined) => void;
  /** Abre o seletor de arquivo .cube (o editor injeta o dialog do Tauri). */
  onPickLut?: () => Promise<string | null>;
};

/**
 * Editor mínimo de color grading (clipe de vídeo/imagem e imagem
 * sobreposta): presets rápidos, sliders de brilho/contraste/saturação/
 * temperatura/matiz/gama/vinheta, LUT 3D .cube importada e reset.
 * A LUT só entra no export (haldclut); o preview mostra os demais
 * ajustes — o aviso fica visível quando há LUT ativa.
 */
export default function ColorGradeProperties({ grade, onChange, onPickLut }: Props) {
  const current = normalizeColorGrade(grade) ?? NEUTRAL_COLOR_GRADE;
  const hasGrade = !!normalizeColorGrade(grade);

  function patch(change: Record<string, unknown>) {
    const result = applyColorGradePatch(grade, change);
    if ("grade" in result) onChange(result.grade);
  }

  function slider(
    label: string,
    field: ColorGradeNumericField,
    step: number,
    format: (value: number) => string,
    hint?: string,
  ) {
    const range = COLOR_GRADE_RANGES[field];
    const value = current[field];
    return <label key={field}>{label} <strong>{format(value)}</strong><input
      type="range" min={range.min} max={range.max} step={step} value={value}
      disabled={!current.enabled}
      onChange={event => patch({ [field]: Number(event.target.value) })}
    />{hint && <small className="mg-hint">{hint}</small>}</label>;
  }

  const signed = (value: number) => (value > 0 ? `+${Math.round(value)}` : `${Math.round(value)}`);

  async function pickLut() {
    if (!onPickLut) return;
    const path = await onPickLut();
    if (path) patch({ enabled: true, lutPath: path, lutIntensity: current.lutIntensity || 100 });
  }

  return <details open className="property-section">
    <summary>Cor (color grading)</summary>
    <div className="motion-fields two">
      {COLOR_GRADE_PRESET_IDS.map((preset: ColorGradePresetId) =>
        <button
          key={preset} type="button"
          className={"secondary-action" + (current.preset === preset ? " selected" : "")}
          aria-pressed={current.preset === preset}
          onClick={() => onChange({ ...colorGradeFromPreset(preset, grade), enabled: true })}
        >{COLOR_GRADE_PRESETS[preset].label}</button>)}
    </div>
    {hasGrade && <label className="mg-checkbox"><input
      type="checkbox" checked={current.enabled}
      onChange={event => patch({ enabled: event.target.checked })}
    /> Ajuste de cor ativado</label>}
    {slider("Brilho", "brightness", 1, signed)}
    {slider("Contraste", "contrast", 1, signed)}
    {slider("Saturação", "saturation", 1, signed, "−100 = preto e branco")}
    {slider("Temperatura", "temperature", 1,
      value => value === 0 ? "neutra" : value > 0 ? `quente ${signed(value)}` : `fria ${signed(value)}`)}
    {slider("Matiz", "hue", 1, value => `${Math.round(value)}°`)}
    {slider("Gama", "gamma", 0.05, value => value.toFixed(2))}
    {slider("Vinheta", "vignette", 1, value => `${Math.round(value)}%`)}
    <div className="property-section">
      <b>LUT 3D (.cube)</b>
      {current.lutPath ? <>
        <small className="mg-hint">
          {current.lutName ?? current.lutPath}
          {current.lutIntensity > 0
            ? " — aplicada na exportação; o preview não mostra a LUT."
            : " — intensidade 0, sem efeito."}
        </small>
        {slider("Intensidade da LUT", "lutIntensity", 1, value => `${Math.round(value)}%`)}
        <div className="motion-fields two">
          <button type="button" className="secondary-action" onClick={() => void pickLut()}>
            Trocar LUT…
          </button>
          <button type="button" className="secondary-action"
            onClick={() => patch({ lutPath: null })}>
            Remover LUT
          </button>
        </div>
      </> : <>
        <small className="mg-hint">
          Importe um arquivo .cube; ele é aplicado na exportação
          (o preview não mostra a LUT).
        </small>
        <button type="button" className="secondary-action" onClick={() => void pickLut()}>
          Importar LUT .cube…
        </button>
      </>}
    </div>
    {hasGrade && <button type="button" className="secondary-action"
      onClick={() => onChange(undefined)}>
      Resetar cor
    </button>}
  </details>;
}
