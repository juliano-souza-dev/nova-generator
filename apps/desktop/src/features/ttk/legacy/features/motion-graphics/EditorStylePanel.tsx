import { useEffect, useState } from "react";
import { Clapperboard, Download, Eye, WandSparkles } from "lucide-react";
import {
  DEFAULT_EDITOR_PANEL_IDENTITY, EDITOR_PANEL_STYLES,
  normalizeEditorPanelIdentity,
} from "./editor-panel";
import type {
  EditorPanelIdentity, EditorPanelSpeed, EditorPanelStyleId,
} from "./editor-panel";

type Props = {
  projectId: string;
  captionCount: number;
  exporting: boolean;
  previewOpen: boolean;
  onApply: (styleId: EditorPanelStyleId, identity: EditorPanelIdentity) => void;
  onPreview: () => void;
  onExport: () => void;
};

/**
 * Painel de estilos (fluxo do reel): estilo -> identidade -> criar.
 * Identidade fica salva por projeto; aplicar monta o pacote na
 * timeline (substituindo só o pacote anterior) e o render continua
 * sendo o Preview/Export HyperFrames do editor — preview = export.
 */
export default function EditorStylePanel({
  projectId, captionCount, exporting, previewOpen, onApply, onPreview, onExport,
}: Props) {
  const storageKey = "ttk-creator:editor-panel:" + projectId;
  const [styleId, setStyleId] = useState<EditorPanelStyleId>("reels-premium");
  const [identity, setIdentity] = useState<EditorPanelIdentity>(DEFAULT_EDITOR_PANEL_IDENTITY);
  const [applied, setApplied] = useState("");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { styleId?: string; identity?: unknown };
        if (EDITOR_PANEL_STYLES.some(s => s.id === parsed.styleId)) {
          setStyleId(parsed.styleId as EditorPanelStyleId);
        }
        setIdentity(normalizeEditorPanelIdentity(parsed.identity));
      }
    } catch { /* cache only */ }
  }, [storageKey]);

  function patch(next: Partial<EditorPanelIdentity>) {
    setIdentity(current => ({ ...current, ...next }));
  }

  function apply() {
    const normalized = normalizeEditorPanelIdentity(identity);
    setIdentity(normalized);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ styleId, identity: normalized }));
    } catch { /* cache only */ }
    onApply(styleId, normalized);
    setApplied(
      `Estilo ${EDITOR_PANEL_STYLES.find(s => s.id === styleId)?.label} aplicado` +
      (normalized.karaoke
        ? captionCount
          ? ` · karaokê ligado em ${captionCount} legenda(s)`
          : " · karaokê ligado (transcreva em Legendas pra gerar as palavras)"
        : " · legenda bilíngue"),
    );
  }

  return (
    <div className="scene-spec-tools editor-style-panel">
      <div>
        <b><Clapperboard size={15} /> Painel de estilos</b>
        <small>Escolha o estilo, ajuste a identidade e clique em criar.
          Reaplicar troca só o pacote do painel — seu trabalho manual fica.</small>
      </div>
      <div className="motion-presets editor-preset-grid" role="radiogroup" aria-label="Estilo do vídeo">
        {EDITOR_PANEL_STYLES.map(style => (
          <button
            key={style.id} type="button" role="radio" aria-checked={styleId === style.id}
            className="motion-preset"
            style={styleId === style.id
              ? { borderColor: identity.accent, background: "linear-gradient(145deg,#101b31,#0b1425)" }
              : undefined}
            onClick={() => setStyleId(style.id)}
          >
            <b>{style.label}</b><small>{style.hint}</small>
            <span>{styleId === style.id ? "● Selecionado" : "Selecionar"}</span>
          </button>
        ))}
      </div>
      <div className="motion-fields two">
        <label>@ do canal
          <input value={identity.handle} onChange={e => patch({ handle: e.target.value })} placeholder="@ihub_english" />
        </label>
        <label>CTA final
          <input value={identity.cta} onChange={e => patch({ cta: e.target.value })} placeholder="Salva e segue pra mais" />
        </label>
        <label>Cor do texto
          <input type="color" value={identity.primary} onChange={e => patch({ primary: e.target.value })} />
        </label>
        <label>Cor de destaque
          <input type="color" value={identity.accent} onChange={e => patch({ accent: e.target.value })} />
        </label>
        <label>Cor de fundo
          <input type="color" value={identity.background} onChange={e => patch({ background: e.target.value })} />
        </label>
        <label>Velocidade das animações
          <select value={identity.speed} onChange={e => patch({ speed: e.target.value as EditorPanelSpeed })}>
            <option value="calma">Calma</option>
            <option value="normal">Normal</option>
            <option value="rapida">Rápida</option>
          </select>
        </label>
        <label>Legenda karaokê palavra a palavra
          <select value={identity.karaoke ? "on" : "off"} onChange={e => patch({ karaoke: e.target.value === "on" })}>
            <option value="on">Ligada</option>
            <option value="off">Desligada (bilíngue)</option>
          </select>
        </label>
        {styleId === "referencia" && (
          <label>Referência (descreva o visual)
            <input value={identity.reference} onChange={e => patch({ reference: e.target.value })}
              placeholder="Ex.: letra gigante amarela, corte seco" />
          </label>
        )}
      </div>
      <button type="button" className="primary" onClick={apply}>
        <WandSparkles size={14} /> Criar com este estilo
      </button>
      <div className="caption-transcription-actions">
        <button type="button" className="secondary-action" onClick={onPreview}>
          <Eye size={14} /> {previewOpen ? "Fechar preview" : "Preview (igual ao export)"}
        </button>
        <button type="button" className="secondary-action" disabled={exporting} onClick={onExport}>
          <Download size={14} /> {exporting ? "Renderizando…" : "Renderizar MP4"}
        </button>
      </div>
      {applied && <div className="sound-library-message" role="status">{applied}</div>}
    </div>
  );
}
