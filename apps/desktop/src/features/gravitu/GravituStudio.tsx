import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Pause, Play, RotateCcw, Sparkles } from "lucide-react";
// @ts-ignore motor JS do Gravitu (porta direta, sem tipos)
import { createCameraRig } from "../../gravitu-engine/camera-rig.ts";
// @ts-ignore cena JS do template (Three.js vendorizado)
import { createWorld } from "./templates/porcentagem/world.ts";
import { CAMERA, CHAPTERS, DEFAULT_VARS, DURATION, captionAt, derived, equationAt, fmt, type PercentVars } from "./templates/porcentagem/storyboard";
import "./gravitu.css";

const easeOutBack = (u: number) => {
  u = Math.max(0, Math.min(1, u));
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
};

export default function GravituStudio({ onBack }: { onBack: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const worldRef = useRef<any>(null);
  const rigRef = useRef<any>(null);
  const [vars, setVars] = useState<PercentVars>(DEFAULT_VARS);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const stateRef = useRef({ time: 0, vars: DEFAULT_VARS, playing: false });
  stateRef.current = { time, vars, playing };
  const d = useMemo(() => derived(vars), [vars]);
  const caption = captionAt(time, vars);
  const equation = equationAt(time, vars);
  const activeChapter = CHAPTERS.find((c) => time >= c.start && time < c.end) || CHAPTERS[CHAPTERS.length - 1];

  function draw(t: number, v: PercentVars) {
    if (!worldRef.current || !rigRef.current) return;
    worldRef.current.renderAt(t, v, rigRef.current.poseAt(t));
    // Contrato do motor Gravitu: __seek(t) determinístico dentro do Nova.
    (window as any).__seek = (tt: number) => draw(tt, stateRef.current.vars);
    (window as any).__vars = { ...v };
  }

  useEffect(() => {
    let cancelled = false;
    try {
      rigRef.current = createCameraRig(CAMERA);
      worldRef.current = createWorld(canvasRef.current);
      worldRef.current.ready.then(() => {
        if (cancelled) return;
        setReady(true);
        draw(stateRef.current.time, stateRef.current.vars);
      });
      draw(0, DEFAULT_VARS);
    } catch (e) {
      setError(String(e));
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (ready) draw(time, vars); }, [vars, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = stateRef.current.time + dt;
      if (next >= DURATION) {
        setTime(DURATION);
        draw(DURATION, stateRef.current.vars);
        setPlaying(false);
        return;
      }
      setTime(next);
      draw(next, stateRef.current.vars);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  function seek(t: number) {
    const clamped = Math.max(0, Math.min(DURATION, t));
    setTime(clamped);
    draw(clamped, vars);
  }
  function updateVar(key: keyof PercentVars, value: number) {
    if (!Number.isFinite(value)) return;
    setVars((v) => ({ ...v, [key]: value }));
  }

  const pop = caption ? easeOutBack((time - caption.start) / 0.15) : 1;

  return (
    <div className="gravitu-shell">
      <header className="workspace-topbar">
        <button className="back-button" onClick={onBack}><ArrowLeft size={17} /> <span>Projetos</span></button>
        <div className="workspace-crumb"><span className="crumb-dot" /> Animação · Gravitu</div>
        <div className="workspace-top-actions">
          <span className="status-pill">Fase 1 · preview vivo</span>
          <span className="gravitu-ia-pill"><Sparkles size={13} /> Modo IA</span>
        </div>
      </header>

      <main className="gravitu-main">
        <aside className="gravitu-panel gravitu-templates">
          <div className="section-label">TEMPLATES</div>
          <button className="gravitu-template active">
            <strong>Porcentagem sem conta</strong>
            <small>Matemática visual · 60s · 9:16</small>
          </button>
          <button className="gravitu-template" disabled>
            <strong>Regra de três sem decorar</strong>
            <small>Fase 3</small>
          </button>
          <button className="gravitu-template" disabled>
            <strong>Quadro-Gelo Contexto</strong>
            <small>ANIM-23 · Fase 3</small>
          </button>
          <div className="section-label gravitu-scenes-label">CENAS</div>
          <div className="gravitu-chapters">
            {CHAPTERS.map((c) => (
              <button key={c.id} className={c.id === activeChapter.id ? "active" : ""} onClick={() => seek(c.start + 0.01)}>
                <span>{c.start.toFixed(0)}s</span>{c.title.replace("30%", `${d.percent}%`).replace("250", fmt(vars.base1)).replace("340", fmt(vars.base2))}
              </button>
            ))}
          </div>
        </aside>

        <section className="gravitu-stage">
          <div className="gravitu-preview" data-width="1080" data-height="1920" data-fps="30" data-duration={DURATION}>
            <canvas ref={canvasRef} width={1080} height={1920} />
            <div className="gravitu-vignette" />
            {caption && (
              <div
                className={caption.emphasis ? "gravitu-caption emphasis" : "gravitu-caption"}
                style={{ transform: `scale(${0.88 + pop * 0.12})`, fontSize: caption.text.length > 13 ? "4.8cqw" : "6.1cqw" }}
              >{caption.text}</div>
            )}
            {equation && (
              <div
                className="gravitu-equation"
                style={{ fontSize: equation.replace(/<[^>]+>/g, "").length > 22 ? "3.9cqw" : "5.4cqw" }}
                dangerouslySetInnerHTML={{ __html: equation }}
              />
            )}
            {!ready && !error && <div className="gravitu-loading">Carregando motor Gravitu…</div>}
            {error && <div className="gravitu-loading error">{error}</div>}
          </div>

          <div className="gravitu-transport">
            <button className="gravitu-play" onClick={() => { if (time >= DURATION) seek(0); setPlaying(!playing); }} title={playing ? "Pausar" : "Tocar"}>
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <button className="gravitu-icon" onClick={() => { setPlaying(false); seek(0); }} title="Voltar ao início"><RotateCcw size={15} /></button>
            <input
              type="range" min={0} max={DURATION} step={1 / 30} value={time}
              onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }}
              aria-label="Linha do tempo"
            />
            <span className="gravitu-time">{time.toFixed(1)}s / {DURATION}s</span>
          </div>
          <p className="gravitu-hint">Preview determinístico via <code>__seek(t)</code> — mesmo t, mesmo frame. Export local chega na Fase 2.</p>
        </section>

        <aside className="gravitu-panel gravitu-vars">
          <div className="section-label">VARIÁVEIS</div>
          <label>
            Porcentagem
            <select value={d.percent} onChange={(e) => updateVar("percent", Number(e.target.value))}>
              {[10, 20, 30, 40, 50, 60, 70, 80, 90].map((p) => <option key={p} value={p}>{p}%</option>)}
            </select>
          </label>
          <label>
            Primeiro exemplo (de quanto?)
            <input type="number" min={10} step={10} value={vars.base1} onChange={(e) => updateVar("base1", Number(e.target.value))} />
          </label>
          <label>
            Segundo exemplo (de quanto?)
            <input type="number" min={10} step={10} value={vars.base2} onChange={(e) => updateVar("base2", Number(e.target.value))} />
          </label>
          <div className="gravitu-results">
            <div><span>10% de {fmt(vars.base1)}</span><strong>{fmt(d.tenth1)}</strong></div>
            <div><span>{d.percent}% de {fmt(vars.base1)}</span><strong className="ok">{fmt(d.result1)}</strong></div>
            <div><span>10% de {fmt(vars.base2)}</span><strong>{fmt(d.tenth2)}</strong></div>
            <div><span>{d.percent}% de {fmt(vars.base2)}</span><strong className="ok">{fmt(d.result2)}</strong></div>
          </div>
          <p className="gravitu-hint">Muda os números e a cena recalcula na hora: grade, blocos, contadores, legenda e placa.</p>
          <button className="secondary-button" onClick={() => setVars(DEFAULT_VARS)}>Voltar ao roteiro aprovado (30% · 250 · 340)</button>
        </aside>
      </main>
    </div>
  );
}
