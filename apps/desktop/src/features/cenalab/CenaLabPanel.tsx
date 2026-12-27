import { useEffect, useMemo, useState } from "react";
import { Bot, Clapperboard, Download, FlaskConical, RotateCcw } from "lucide-react";
import {
  ETAPAS, OPERACOES, applyOp, criarProjeto, duracaoTotal,
  gerarEspecificacao, projetoDemoCenaLab, validarProjeto,
} from "./core";
import type { CenaLabProjeto } from "./core";

/**
 * CenaLab dentro do Nova (módulo leve, pedido de Juliano 27/12/2026):
 * pipeline de 9 etapas, fichas, planos com câmera, portões e log do
 * Modo IA — sem servidor separado e sem pesar o editor. O estado vive
 * por projeto (localStorage); o Jokeborg opera pela op `cenalab_op`
 * do Editar como IA, que grava no mesmo estado e reflete aqui.
 */
export const CENALAB_STORAGE_PREFIX = "ttk-creator:cenalab:";

export function loadCenaLabProject(projectId: string): CenaLabProjeto | null {
  try {
    const raw = window.localStorage.getItem(CENALAB_STORAGE_PREFIX + projectId);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function saveCenaLabProject(projectId: string, projeto: CenaLabProjeto) {
  try {
    window.localStorage.setItem(CENALAB_STORAGE_PREFIX + projectId, JSON.stringify(projeto));
  } catch { /* cache only */ }
}

export default function CenaLabPanel({ projectId }: { projectId: string }) {
  const [projeto, setProjeto] = useState<CenaLabProjeto | null>(null);
  const [message, setMessage] = useState("Modo IA ligado: Jokeborg cria a animação completa por operações nomeadas (cenalab_op).");

  useEffect(() => { setProjeto(loadCenaLabProject(projectId)); }, [projectId]);

  // Reflete ops do Modo IA sem F5: relê quando o storage muda / foco volta.
  useEffect(() => {
    const refresh = () => setProjeto(loadCenaLabProject(projectId));
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 2000);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [projectId]);

  const erros = useMemo(() => (projeto ? validarProjeto(projeto) : []), [projeto]);

  function commit(next: CenaLabProjeto, msg: string) {
    saveCenaLabProject(projectId, next);
    setProjeto(next);
    setMessage(msg);
  }
  function run(op: string, params: Record<string, unknown> = {}) {
    if (!projeto) return;
    try {
      commit(applyOp(projeto, { op, params, ator: "juliano" }).projeto, `Operação ${op} aplicada.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }
  function downloadSpec() {
    if (!projeto) return;
    try {
      const blob = new Blob([gerarEspecificacao(projeto)], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "especificacao-cenalab.md"; a.click();
      URL.revokeObjectURL(url);
      setMessage("Especificação por plano gerada (o MP4 do rascunho nunca sobe pro modelo).");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="scene-spec-tools cenalab-panel">
      <div>
        <b><Clapperboard size={15} /> CenaLab</b>
        <small>Animação completa dentro do Nova: roteiro → estilo → fichas → planos 3D → especificação → geração → montagem → áudio → export. Módulo leve, sem servidor separado.</small>
      </div>

      {!projeto && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="primary" type="button" onClick={() =>
            commit(criarProjeto({ nome: "Animação CenaLab", formato: "9:16", duracaoAlvo: 30 }), "Projeto CenaLab criado. Roteiro primeiro; voz só depois de aprovado.")}>
            <Clapperboard size={14} /> Novo projeto CenaLab
          </button>
          <button className="secondary-action" type="button" onClick={() =>
            commit(projetoDemoCenaLab(), "Demo carregada: gigante/filhote, 8 planos, 30s, animatic aprovado.")}>
            <FlaskConical size={14} /> Carregar demo (gigante)
          </button>
        </div>
      )}

      {projeto && (
        <>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} aria-label="Etapas do CenaLab">
            {ETAPAS.map((nome: string, i: number) => (
              <span key={nome} style={{
                padding: "3px 8px", borderRadius: 999, fontSize: 11, fontWeight: 700,
                background: projeto.etapas[i]?.estado === "concluida" ? "#14532d"
                  : i === projeto.etapaAtual ? "#ff8a1e" : "#26313a",
                color: i === projeto.etapaAtual && projeto.etapas[i]?.estado !== "concluida" ? "#111" : "#fff",
              }}>{i + 1}. {nome}</span>
            ))}
          </div>

          <small>
            <b>{projeto.nome}</b> · {projeto.formato} · {projeto.fichas.length} fichas · {projeto.planos.length} planos · {duracaoTotal(projeto)}s
            {" "}· portões: roteiro {projeto.portoes.roteiroAprovado ? "✓" : "—"} fichas {projeto.portoes.fichasVistas ? "✓" : "—"} animatic {projeto.portoes.animaticAprovado ? "✓" : "—"}
            {erros.length ? ` · ⚠ ${erros[0]}` : ""}
          </small>

          {projeto.fichas.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {projeto.fichas.map((f: any) => (
                <span key={f.id} style={{ padding: "3px 8px", borderRadius: 8, fontSize: 11, background: f.cor || "#888", color: "#111", fontWeight: 800 }}>
                  {f.nome} · {f.forma}
                </span>
              ))}
            </div>
          )}

          {projeto.planos.length > 0 && (
            <div style={{ display: "grid", gap: 4 }}>
              {projeto.planos.map((s: any) => (
                <small key={s.id}>
                  Plano {s.ordem}: {s.inicio}–{s.fim}s · {s.lenteMm}mm · {s.movimento?.tipo || "parada"} · {s.entidades?.length || 0} entidades
                </small>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="secondary-action" type="button" onClick={() => run("marcar_fichas_vistas")}>Fichas vistas</button>
            <button className="secondary-action" type="button" onClick={() => run("aprovar_animatic")}>Aprovar animatic</button>
            <button className="secondary-action" type="button" onClick={downloadSpec}><Download size={14} /> Especificação .md</button>
            <button className="secondary-action" type="button" onClick={() => {
              try { window.localStorage.removeItem(CENALAB_STORAGE_PREFIX + projectId); } catch { /* cache */ }
              setProjeto(null); setMessage("Projeto CenaLab limpo neste projeto do Nova.");
            }}><RotateCcw size={14} /> Limpar</button>
          </div>

          {projeto.log.length > 0 && (
            <small><Bot size={12} /> Últimas ops: {projeto.log.slice(-4).map((l: any) => `${l.op} (${l.ator})`).join(" · ")}</small>
          )}
        </>
      )}

      <small role="status">{message}</small>
      <small>Operações do Modo IA: {OPERACOES.length} nomeadas via <code>cenalab_op</code> no Editar como IA.</small>
    </div>
  );
}
