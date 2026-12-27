import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Clapperboard, Download, Eye, Layers, RefreshCcw, WandSparkles } from "lucide-react";
import {
  ANIM_25D_PRESETS, anim25dPreset, anim25dTransformAt, defaultDepthZ,
  deriveOnsetMarkers, normalizeAnim25dConfig,
} from "./animation-2-5d";
import type { Anim25dConfig, Anim25dPresetId } from "./animation-2-5d";
import type { MotionElement } from "./elements";
import type { MotionGraphic } from "./model";

type Props = {
  projectId: string;
  elements: MotionElement[];
  motion: MotionGraphic[];
  playheadMs: number;
  exporting: boolean;
  previewOpen: boolean;
  onApply: (config: Anim25dConfig, depthOverrides: Record<string, number>) => string;
  onSyncOnsets: () => string;
  onRedoScene: (config: Anim25dConfig) => string;
  onPreview: () => void;
  onExport: () => void;
};

/**
 * Painel Animação 2.5D (mockup aprovado 26/12/2026): presets ANIM,
 * câmera virtual, camadas com profundidade, marcadores de onset e
 * Modo IA do Jokeborg ligado por padrão, compacto sem substituir o
 * preview do editor. Aplicar marca os elementos da timeline
 * (anim25d) — preview DOM e export HyperFrames usam a mesma fórmula.
 */
export default function Animation25dPanel({
  projectId, elements, motion, playheadMs, exporting, previewOpen,
  onApply, onSyncOnsets, onRedoScene, onPreview, onExport,
}: Props) {
  const storageKey = "ttk-creator:anim-2-5d:" + projectId;
  const [config, setConfig] = useState<Anim25dConfig>(() => normalizeAnim25dConfig(null));
  const [depths, setDepths] = useState<Record<string, number>>({});
  const [log, setLog] = useState<string[]>(["Modo IA ligado: pronto pra aplicar preset, câmera e sincronia."]);
  const [progress, setProgress] = useState(0);
  const raf = useRef(0);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) setConfig(normalizeAnim25dConfig(JSON.parse(raw)));
    } catch { /* cache only */ }
  }, [storageKey]);

  // Mini-preview vivo: loop de câmera sobre as camadas da cena.
  useEffect(() => {
    const started = performance.now();
    const tick = (now: number) => {
      setProgress(((now - started) / 4000) % 1);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, []);

  const markers = useMemo(() => deriveOnsetMarkers(motion, elements), [motion, elements]);
  const layers = elements.filter(e => e.kind !== "null").slice(0, 8);
  const preset = anim25dPreset(config.preset);

  function save(next: Anim25dConfig) {
    setConfig(next);
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* cache only */ }
  }
  function choosePreset(id: Anim25dPresetId) {
    const p = anim25dPreset(id);
    save({ ...config, preset: id, camera: { ...p.camera } });
    pushLog(`Preset ${p.code} ${p.label} selecionado (câmera do preset).`);
  }
  function patchCamera(patch: Partial<Anim25dConfig["camera"]>) {
    save({ ...config, camera: { ...config.camera, ...patch } });
  }
  function pushLog(line: string) {
    setLog(current => [line, ...current].slice(0, 6));
  }

  const demoLayers = [
    { label: "Fundo", depthZ: -3, color: "#16283d", top: "6%", height: "88%" },
    { label: "Cenário", depthZ: -1, color: "#1d3a2a", top: "34%", height: "60%" },
    { label: "Balcão/objetos", depthZ: 1, color: "#8a5a2b", top: "62%", height: "30%" },
    { label: "Personagens", depthZ: 2, color: "#2f7d4f", top: "44%", height: "44%" },
    { label: "Cards/balões", depthZ: 3, color: "#ff8a1e", top: "16%", height: "18%" },
  ];

  return (
    <div className="scene-spec-tools animation-25d-panel">
      <div>
        <b><Clapperboard size={15} /> Animação 2.5D</b>
        <small>Camadas com profundidade, câmera viva e sincronia pela fala.
          {preset.code} · {preset.label} — {preset.hint}.</small>
      </div>

      <div aria-label="Pré-visualização 2.5D" style={{
        position: "relative", height: 190, borderRadius: 14, overflow: "hidden",
        background: "linear-gradient(180deg,#0b1425,#101b31)", border: "1px solid #26313a",
      }}>
        {demoLayers.map(layer => {
          const t = anim25dTransformAt({
            preset: config.preset, depthZ: depths[layer.label] ?? layer.depthZ,
            parallax: config.camera.parallax, dolly: config.camera.dolly,
            panX: config.camera.panX, panY: config.camera.panY, orbit: config.camera.orbit,
          }, progress);
          return (
            <div key={layer.label} style={{
              position: "absolute", left: "8%", width: "84%", top: layer.top, height: layer.height,
              background: layer.color, borderRadius: 12, opacity: 0.92,
              transform: `translate(${t.xPx * 0.35}px, ${t.yPx * 0.35}px) scale(${t.scale})`,
              display: "flex", alignItems: "flex-start", padding: "4px 8px",
              color: "#fff", fontSize: 11, fontWeight: 700,
            }}>{layer.label} · z {depths[layer.label] ?? layer.depthZ}</div>
          );
        })}
        <span style={{ position: "absolute", right: 8, top: 8, background: "#ff8a1e", color: "#111", borderRadius: 999, padding: "2px 8px", fontSize: 11, fontWeight: 900 }}>
          {preset.code}
        </span>
      </div>

      <div className="motion-presets editor-preset-grid" role="radiogroup" aria-label="Preset de animação">
        {ANIM_25D_PRESETS.map(p => (
          <button key={p.id} type="button" role="radio" aria-checked={config.preset === p.id}
            className="motion-preset"
            style={config.preset === p.id ? { borderColor: "#ff8a1e", background: "linear-gradient(145deg,#101b31,#0b1425)" } : undefined}
            onClick={() => choosePreset(p.id)}>
            <b>{p.code} · {p.label}</b><small>{p.hint}</small>
            <span>{config.preset === p.id ? "● Selecionado" : "Selecionar"}</span>
          </button>
        ))}
      </div>

      <div className="motion-fields two">
        {([
          ["dolly", "Dolly (aproximar/afastar)", -1, 1, 0.05],
          ["panX", "Pan horizontal", -1, 1, 0.05],
          ["panY", "Pan vertical", -1, 1, 0.05],
          ["orbit", "Órbita simulada", -1, 1, 0.05],
          ["parallax", "Intensidade do parallax", 0, 2, 0.05],
        ] as const).map(([key, label, min, max, step]) => (
          <label key={key}>{label}: {config.camera[key].toFixed(2)}
            <input type="range" min={min} max={max} step={step} value={config.camera[key]}
              onChange={e => patchCamera({ [key]: Number(e.target.value) })} />
          </label>
        ))}
      </div>

      <div>
        <b><Layers size={14} /> Camadas e profundidade</b>
        {layers.length === 0 && <small> Sem elementos na timeline ainda — adicione título, faixa, forma ou fundo.</small>}
        {layers.map(element => (
          <label key={element.id} style={{ display: "block", marginTop: 6 }}>
            {(element.text || element.kind).slice(0, 36)} · z {depths[element.id] ?? element.anim25d?.depthZ ?? defaultDepthZ(element)}
            <input type="range" min={-3} max={3} step={1}
              value={depths[element.id] ?? element.anim25d?.depthZ ?? defaultDepthZ(element)}
              onChange={e => setDepths(current => ({ ...current, [element.id]: Number(e.target.value) }))} />
          </label>
        ))}
      </div>

      <div>
        <b>Marcadores de sincronia (onsets da fala)</b>
        <small> {markers.length} marcador(es){markers.length ? `: ${markers.slice(0, 6).map(m => `${(m.atMs / 1000).toFixed(1)}s “${m.label}”`).join(" · ")}` : " — transcreva/alinhe legendas pra gerar"}</small>
      </div>

      <div style={{ border: "1px solid #26313a", borderRadius: 12, padding: 10 }}>
        <b><Bot size={14} /> Modo IA — Jokeborg</b>
        <span className="preview-live" style={{ marginLeft: 8 }}>{config.aiMode ? "LIGADO" : "DESLIGADO"}</span>
        <label style={{ display: "block", marginTop: 6 }}>
          <input type="checkbox" checked={config.aiMode}
            onChange={e => save({ ...config, aiMode: e.target.checked })} /> Comandos internos do muso nesta cena
        </label>
        <div className="caption-transcription-actions" style={{ marginTop: 8 }}>
          <button type="button" className="secondary-action" disabled={!config.aiMode}
            onClick={() => pushLog(onSyncOnsets())}>
            <WandSparkles size={14} /> Sincronizar marcadores
          </button>
          <button type="button" className="secondary-action" disabled={!config.aiMode}
            onClick={() => pushLog(onRedoScene(config))}>
            <RefreshCcw size={14} /> Refazer só esta cena ({(playheadMs / 1000).toFixed(1)}s)
          </button>
        </div>
        <div role="status" aria-label="Registro do Modo IA">
          {log.map((line, i) => <small key={i} style={{ display: "block", marginTop: 4 }}>• {line}</small>)}
        </div>
      </div>

      <button type="button" className="primary" onClick={() => pushLog(onApply(config, depths))}>
        <WandSparkles size={14} /> Aplicar {preset.code} na timeline
      </button>
      <div className="caption-transcription-actions">
        <button type="button" className="secondary-action" onClick={onPreview}>
          <Eye size={14} /> {previewOpen ? "Fechar preview" : "Preview (igual ao export)"}
        </button>
        <button type="button" className="secondary-action" disabled={exporting} onClick={onExport}>
          <Download size={14} /> {exporting ? "Renderizando…" : "Renderizar MP4"}
        </button>
      </div>
    </div>
  );
}
