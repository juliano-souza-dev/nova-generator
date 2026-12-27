import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Clapperboard, Download, Eye, Layers, RefreshCcw, WandSparkles } from "lucide-react";
import {
  ANIM_25D_PRESETS, anim25dPreset, anim25dTransformAt, defaultDepthZ,
  deriveOnsetMarkers, normalizeAnim25dConfig,
} from "./animation-2-5d";
import type { Anim25dConfig, Anim25dPresetId } from "./animation-2-5d";
import type { MotionElement } from "./elements";
import type { MotionGraphic } from "./model";
import Depth25dPreview from "./Depth25dPreview";
import RigPreview from "./RigPreview";
import { DEFAULT_RIG, RIG_ACTIONS, normalizeRigTag } from "./rig";
import type { RigAction, RigCharacter, RigTag } from "./rig";
import { DEFAULT_DEPTH_25D, DEPTH_PATHS, normalizeDepth25dTag } from "./depth-2-5d";
import type { Depth25dTag, DepthMapKind, DepthPath } from "./depth-2-5d";
import type { ImageOverlay } from "../image-overlays/model";
import type { MediaAsset } from "../../shared/types";

type Props = {
  projectId: string;
  elements: MotionElement[];
  motion: MotionGraphic[];
  playheadMs: number;
  exporting: boolean;
  previewOpen: boolean;
  onApply: (config: Anim25dConfig, depthOverrides: Record<string, number>) => string;
  overlays: ImageOverlay[];
  assets: MediaAsset[];
  mediaUrls: Record<string, string>;
  onApplyDepth: (overlayId: string, tag: Depth25dTag | null) => string;
  onApplyRig: (tag: RigTag | null, overlayId?: string) => string;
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
  onApply, overlays, assets, mediaUrls, onApplyDepth, onApplyRig, onSyncOnsets, onRedoScene, onPreview, onExport,
}: Props) {
  const storageKey = "ttk-creator:anim-2-5d:" + projectId;
  const [config, setConfig] = useState<Anim25dConfig>(() => normalizeAnim25dConfig(null));
  const [depths, setDepths] = useState<Record<string, number>>({});
  const [log, setLog] = useState<string[]>(["Modo IA ligado: pronto pra aplicar preset, câmera e sincronia."]);
  const [progress, setProgress] = useState(0);
  const [mode, setMode] = useState<"layers" | "depth" | "rig">("layers");
  const [rigTag, setRigTag] = useState<RigTag>(() => normalizeRigTag(DEFAULT_RIG) ?? DEFAULT_RIG);
  const [rigTargetId, setRigTargetId] = useState<string>("");
  const rigTarget = overlays.find(o => o.id === rigTargetId);
  function patchRigCue(patch: Partial<RigTag["cues"][number]>) {
    setRigTag(current => normalizeRigTag({
      ...current,
      cues: [{ ...current.cues[0], ...patch, startMs: 0, endMs: Math.max(1000, current.cues[0]?.endMs ?? 4000) }],
    }) ?? current);
  }
  const [depthTag, setDepthTag] = useState<Depth25dTag>({ ...DEFAULT_DEPTH_25D });
  const [depthTargetId, setDepthTargetId] = useState<string>("");
  const [brush, setBrush] = useState("#f2f2f2");
  const paintRef = useRef<HTMLCanvasElement>(null);
  const painting = useRef(false);
  const depthTarget = overlays.find(o => o.id === depthTargetId) ?? overlays[0];
  const imageAssets = assets.filter(a => a.kind === "image");
  const depthMapUrl = depthTag.mapKind === "asset" && depthTag.mapAssetId
    ? mediaUrls[depthTag.mapAssetId]
    : depthTag.mapKind === "painted" ? depthTag.paintedMap : undefined;
  function patchDepth(patch: Partial<Depth25dTag>) {
    setDepthTag(current => normalizeDepth25dTag({ ...current, ...patch }) ?? current);
  }
  function paintAt(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = paintRef.current; if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    ctx.fillStyle = brush;
    ctx.beginPath();
    ctx.arc((event.clientX - rect.left) / rect.width * canvas.width,
      (event.clientY - rect.top) / rect.height * canvas.height, 22, 0, Math.PI * 2);
    ctx.fill();
    patchDepth({ mapKind: "painted", paintedMap: canvas.toDataURL("image/png") });
  }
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

      <div className="caption-transcription-actions" role="radiogroup" aria-label="Modo 2.5D">
        <button type="button" className="secondary-action" aria-checked={mode === "layers"}
          style={mode === "layers" ? { borderColor: "#ff8a1e" } : undefined}
          onClick={() => setMode("layers")}><Layers size={14} /> Camadas</button>
        <button type="button" className="secondary-action" aria-checked={mode === "depth"}
          style={mode === "depth" ? { borderColor: "#ff8a1e" } : undefined}
          onClick={() => setMode("depth")}><Clapperboard size={14} /> Imagem única (depth)</button>
        <button type="button" className="secondary-action" aria-checked={mode === "rig"}
          style={mode === "rig" ? { borderColor: "#ff8a1e" } : undefined}
          onClick={() => setMode("rig")}><Bot size={14} /> Personagem (rig)</button>
      </div>

      {mode === "rig" && (
        <div>
          <small>Animação por programação: o personagem troca os assets (olhos, boca,
            braços, pernas) em tempo de render. Preview = export, sem arquivo externo.
            Modo IA monta as cues completas com a op apply_rig.</small>
          <div style={{ height: 240, marginTop: 8, borderRadius: 12, overflow: "hidden",
            background: "linear-gradient(180deg,#16283d,#0b1425)", border: "1px solid #26313a" }}>
            <RigPreview tag={rigTag} relMs={progress * 4000} />
          </div>
          <div className="motion-fields two" style={{ marginTop: 8 }}>
            <label>Personagem
              <select value={rigTag.character} style={{ width: "100%" }}
                onChange={e => setRigTag(current => normalizeRigTag({ ...current, character: e.target.value as RigCharacter }) ?? current)}>
                <option value="rafa">Rafa</option>
                <option value="sam">Sam</option>
              </select></label>
            <label>Ação
              <select value={rigTag.cues[0]?.action ?? "idle"} style={{ width: "100%" }}
                onChange={e => patchRigCue({ action: e.target.value as RigAction })}>
                {RIG_ACTIONS.map(a => <option key={a.id} value={a.id}>{a.label} — {a.hint}</option>)}
              </select></label>
            <label>Mão direita (pose)
              <select value={rigTag.cues[0]?.armDir ?? ""} style={{ width: "100%" }}
                onChange={e => patchRigCue({ armDir: e.target.value || undefined })}>
                <option value="">Automática da ação</option>
                <option value="joinha">Beleza (joinha)</option>
                <option value="aponta">Apontar</option>
                <option value="cocar">Coçar a cabeça</option>
                <option value="pensando">Pensando</option>
                <option value="baixo">Baixo</option>
              </select></label>
            <label>Expressão
              <select value={rigTag.cues[0]?.eyes ?? "centro"} style={{ width: "100%" }}
                onChange={e => patchRigCue({ eyes: e.target.value })}>
                <option value="centro">Neutra</option>
                <option value="feliz">Feliz</option>
                <option value="arregalado">Arregalado</option>
                <option value="preocupado">Preocupado</option>
                <option value="direita">Olhando pra direita</option>
                <option value="esquerda">Olhando pra esquerda</option>
              </select></label>
          </div>
          <label style={{ display: "block", marginTop: 6 }}>Aplicar em
            <select value={rigTargetId} style={{ width: "100%" }}
              onChange={e => {
                setRigTargetId(e.target.value);
                const found = overlays.find(o => o.id === e.target.value);
                if (found?.rig) setRigTag(found.rig);
              }}>
              <option value="">Novo personagem na timeline (no playhead)</option>
              {overlays.map(o => (
                <option key={o.id} value={o.id}>
                  {(o.rig ? "Rig " + o.rig.character : assets.find(a => a.id === o.assetId)?.originalName || o.assetId || "imagem").slice(0, 40)}
                  {" · "}{(o.startMs / 1000).toFixed(1)}s{o.rig ? " · rig aplicado" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="caption-transcription-actions" style={{ marginTop: 8 }}>
            <button type="button" className="primary"
              onClick={() => pushLog(onApplyRig(rigTag, rigTarget?.id))}>
              <WandSparkles size={14} /> {rigTarget ? "Aplicar rig na camada" : "Adicionar personagem rig"}
            </button>
            <button type="button" className="secondary-action" disabled={!rigTarget?.rig}
              onClick={() => rigTarget && pushLog(onApplyRig(null, rigTarget.id))}>
              Remover rig
            </button>
          </div>
        </div>
      )}

      {mode === "depth" && (
        <div>
          <small>Foto única ganha profundidade pelo mapa (branco = perto, preto = longe).
            Texto/preço ficam em camadas separadas pra não entortar. Sem modelo, sem download.</small>
          <label style={{ display: "block", marginTop: 6 }}>Imagem alvo
            <select value={depthTarget?.id ?? ""} onChange={e => {
              setDepthTargetId(e.target.value);
              const found = overlays.find(o => o.id === e.target.value);
              if (found?.depth25d) setDepthTag(found.depth25d);
            }} style={{ width: "100%" }}>
              {overlays.length === 0 && <option value="">Nenhuma imagem sobreposta</option>}
              {overlays.map(o => (
                <option key={o.id} value={o.id}>
                  {(assets.find(a => a.id === o.assetId)?.originalName || o.assetId).slice(0, 40)}
                  {" · "}{(o.startMs / 1000).toFixed(1)}s{o.depth25d ? " · depth aplicado" : ""}
                </option>
              ))}
            </select>
          </label>
          <Depth25dPreview imageUrl={depthTarget ? mediaUrls[depthTarget.assetId] : undefined}
            mapUrl={depthMapUrl} tag={depthTag} progress={progress} />
          <div className="caption-transcription-actions" role="radiogroup" aria-label="Fonte do mapa de profundidade" style={{ marginTop: 8 }}>
            {([["gradient", "Gradiente"], ["silhouette", "Silhueta (alfa)"], ["asset", "Mapa importado"], ["painted", "Pintar mapa"]] as Array<[DepthMapKind, string]>).map(([kind, label]) => (
              <button key={kind} type="button" className="secondary-action" aria-checked={depthTag.mapKind === kind}
                style={depthTag.mapKind === kind ? { borderColor: "#ff8a1e" } : undefined}
                onClick={() => patchDepth({ mapKind: kind })}>{label}</button>
            ))}
          </div>
          {depthTag.mapKind === "asset" && (
            <label style={{ display: "block", marginTop: 6 }}>Mapa em escala de cinza (asset de imagem)
              <select value={depthTag.mapAssetId ?? ""} style={{ width: "100%" }}
                onChange={e => patchDepth({ mapAssetId: e.target.value })}>
                <option value="">Escolha o mapa…</option>
                {imageAssets.map(a => <option key={a.id} value={a.id}>{(a.originalName || a.name).slice(0, 48)}</option>)}
              </select>
            </label>
          )}
          {depthTag.mapKind === "painted" && (
            <div style={{ marginTop: 6 }}>
              <small>Pinte os planos: branco = perto (produto), cinza = meio, preto = fundo.</small>
              <div className="caption-transcription-actions">
                {[["#f2f2f2", "Perto"], ["#808080", "Meio"], ["#101010", "Fundo"]].map(([color, label]) => (
                  <button key={color} type="button" className="secondary-action"
                    style={brush === color ? { borderColor: "#ff8a1e" } : undefined}
                    onClick={() => setBrush(color)}>{label}</button>
                ))}
                <button type="button" className="secondary-action" onClick={() => {
                  const canvas = paintRef.current; const ctx = canvas?.getContext("2d");
                  if (canvas && ctx) { ctx.fillStyle = "#404040"; ctx.fillRect(0, 0, canvas.width, canvas.height);
                    patchDepth({ paintedMap: canvas.toDataURL("image/png") }); }
                }}>Limpar</button>
              </div>
              <canvas ref={paintRef} width={216} height={384} aria-label="Pintar mapa de profundidade"
                style={{ width: "100%", height: 220, borderRadius: 12, background: "#404040", border: "1px solid #26313a", touchAction: "none" }}
                onPointerDown={e => { painting.current = true; paintAt(e); }}
                onPointerMove={e => { if (painting.current) paintAt(e); }}
                onPointerUp={() => { painting.current = false; }}
                onPointerLeave={() => { painting.current = false; }} />
            </div>
          )}
          <div className="motion-fields two">
            <label>Intensidade: {depthTag.intensityPx.toFixed(0)}px (seguro 10–24)
              <input type="range" min={0} max={40} step={1} value={depthTag.intensityPx}
                onChange={e => patchDepth({ intensityPx: Number(e.target.value) })} /></label>
            <label>Zoom de segurança: {depthTag.zoom.toFixed(2)}x
              <input type="range" min={1} max={1.15} step={0.01} value={depthTag.zoom}
                onChange={e => patchDepth({ zoom: Number(e.target.value) })} /></label>
            <label>Suavização do mapa: {depthTag.smoothing.toFixed(2)}
              <input type="range" min={0} max={1} step={0.05} value={depthTag.smoothing}
                onChange={e => patchDepth({ smoothing: Number(e.target.value) })} /></label>
            <label>Caminho da câmera
              <select value={depthTag.path} style={{ width: "100%" }}
                onChange={e => patchDepth({ path: e.target.value as DepthPath })}>
                {DEPTH_PATHS.map(p => <option key={p.id} value={p.id}>{p.label} — {p.hint}</option>)}
              </select></label>
          </div>
          <label style={{ display: "block", marginTop: 6 }}>
            <input type="checkbox" checked={depthTag.invert}
              onChange={e => patchDepth({ invert: e.target.checked })} /> Inverter profundidade (mapa veio preto = perto)
          </label>
          <div className="caption-transcription-actions" style={{ marginTop: 8 }}>
            <button type="button" className="primary" disabled={!depthTarget}
              onClick={() => depthTarget && pushLog(onApplyDepth(depthTarget.id, depthTag))}>
              <WandSparkles size={14} /> Aplicar depth na imagem
            </button>
            <button type="button" className="secondary-action" disabled={!depthTarget?.depth25d}
              onClick={() => depthTarget && pushLog(onApplyDepth(depthTarget.id, null))}>
              Remover depth
            </button>
          </div>
        </div>
      )}

      {mode === "layers" && (<>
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

      </>)}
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

      {mode === "layers" && (
        <button type="button" className="primary" onClick={() => pushLog(onApply(config, depths))}>
          <WandSparkles size={14} /> Aplicar {preset.code} na timeline
        </button>
      )}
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
