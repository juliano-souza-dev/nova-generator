import { useMemo, useState } from "react";
import { Clapperboard, Play, Plus, Search, Sparkles, X } from "lucide-react";
import { ANIMATION_MODES, type AnimationMode } from "./catalog";
import "./AnimationArea.css";

export interface AnimationProjectOption { id: string; name: string; ttkProjectId?: string | null }

export default function AnimationArea({ projects = [], embedded = false, appliedModeId, onApplyMode, onApplyToProject, onCreateProject }: {
  projects?: AnimationProjectOption[];
  embedded?: boolean;
  appliedModeId?: string | null;
  onApplyMode?: (mode: AnimationMode) => string;
  onApplyToProject?: (mode: AnimationMode, project: AnimationProjectOption) => void;
  onCreateProject?: (mode: AnimationMode) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("Todos");
  const [selected, setSelected] = useState<AnimationMode | null>(null);
  const [projectId, setProjectId] = useState("");
  const [message, setMessage] = useState("");
  const categories = useMemo(() => ["Todos", ...Array.from(new Set(ANIMATION_MODES.map(m => m.category)))], []);
  const modes = ANIMATION_MODES.filter(m =>
    (category === "Todos" || m.category === category) &&
    `${m.code} ${m.name} ${m.description} ${m.use}`.toLowerCase().includes(query.toLowerCase()));
  const project = projects.find(p => p.id === projectId) ?? projects[0];

  function apply(mode: AnimationMode) {
    if (onApplyMode) { setMessage(onApplyMode(mode)); return; }
    if (project && onApplyToProject) { onApplyToProject(mode, project); return; }
    setMessage("Crie um projeto neste modo ou escolha um projeto de vídeo.");
  }

  return <section className={`animation-area${embedded ? " embedded" : ""}`}>
    <header className="animation-head">
      <div><span className="animation-eyebrow"><Clapperboard size={14}/> ÁREA DE ANIMAÇÃO</span>
        <h2>Todos os modos, um motor</h2>
        <p>ANIM-01 a ANIM-19, ANIM-08B, depth, LoRA e Caju Anima Engine. Cada card tem prévia e especificação; aplicar liga preset, sincronia e rig/depth do modo no projeto.</p></div>
      <span className="animation-count">{ANIMATION_MODES.length} modos</span>
    </header>
    {!embedded && projects.length > 0 && <label className="animation-project">Projeto de destino
      <select value={project?.id ?? ""} onChange={e => setProjectId(e.target.value)}>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>}
    <div className="animation-tools">
      <label><Search size={15}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar ANIM, nome ou uso"/></label>
      <div>{categories.map(c => <button key={c} className={category === c ? "active" : ""} onClick={() => setCategory(c)}>{c}</button>)}</div>
    </div>
    {message && <div className="animation-message" role="status">{message}</div>}
    <div className="animation-grid">
      {modes.map(mode => <article key={mode.id} className={`animation-card${appliedModeId === mode.id ? " applied" : ""}`} style={{ ["--accent" as string]: mode.accent }}>
        <button className="animation-preview" onClick={() => setSelected(mode)} aria-label={`Ver especificação ${mode.code} ${mode.name}`}>
          <img src={mode.preview} alt={`Prévia ${mode.code} ${mode.name}`}/><span><Play size={14}/> {mode.code}</span>
        </button>
        <div className="animation-card-copy"><small>{mode.category}{appliedModeId === mode.id ? " · aplicado" : ""}</small>
          <h3>{mode.name}</h3><p>{mode.description}</p>
          <div className="animation-engine"><span>{mode.engine.preset}</span>{mode.engine.rigAction && <span>rig {mode.engine.rigAction}</span>}{mode.engine.depth && <span>depth</span>}{mode.engine.cenalab && <span>CenaLab</span>}<span>onsets</span></div>
        </div>
        <div className="animation-actions">
          <button onClick={() => setSelected(mode)}>Especificação</button>
          <button className="primary" onClick={() => apply(mode)}><Sparkles size={14}/> Aplicar</button>
          {!embedded && onCreateProject && <button onClick={() => onCreateProject(mode)} title="Criar projeto novo neste modo"><Plus size={14}/></button>}
        </div>
      </article>)}
    </div>
    {selected && <div className="animation-detail-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setSelected(null); }}>
      <article className="animation-detail" style={{ ["--accent" as string]: selected.accent }}>
        <button className="animation-close" onClick={() => setSelected(null)} aria-label="Fechar"><X size={18}/></button>
        <img src={selected.preview} alt={`Prévia ${selected.code} ${selected.name}`}/>
        <small>{selected.code} · {selected.category}</small><h2>{selected.name}</h2><p>{selected.description}</p>
        <h3>Uso ideal</h3><p>{selected.use}</p>
        <h3>Estrutura</h3><ol>{selected.structure.map(s => <li key={s}>{s}</li>)}</ol>
        <h3>Sincronia</h3><p>{selected.sync} Roteiro aprovado antes da voz; nada entrega a resposta antes da fala.</p>
        <h3>Direção de arte</h3><p>{selected.visual} Boca, mãos, olhos, cabeça e pose de verdade quando houver personagem; gesto contido, sem imagem estática tremendo.</p>
        <h3>Motor no Nova</h3><p>Preset {selected.engine.preset}, sincronia de onsets{selected.engine.rigAction ? `, rig inicial “${selected.engine.rigAction}”` : ""}{selected.engine.depth ? ", depth na imagem overlay" : ""}{selected.engine.cenalab ? ", CenaLab disponível no projeto" : ""}. Spec completa em <code>docs/animacoes/{selected.id}.md</code>.</p>
        <h3>QA</h3><p>{selected.qa}</p>
        <button className="animation-apply-big" onClick={() => { apply(selected); setSelected(null); }}><Sparkles size={16}/> Aplicar este modo</button>
      </article>
    </div>}
  </section>;
}
