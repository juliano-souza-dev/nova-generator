import { useEffect, useMemo, useState } from "react";
import MediaWorkspace from "./features/media/MediaWorkspace";
import TtkMediaModule from "./features/ttk/TtkMediaModule";
import TaskCenter from "./features/tasks/TaskCenter";
import AutoUpdater from "./features/updater/AutoUpdater";
import Settings from "./features/settings/Settings";
import AudioStudio from "./features/audio/AudioStudio";
import AnimationArea from "./features/animation/AnimationArea";
import GravituStudio from "./features/gravitu/GravituStudio";
import { animationStorageKey, type AnimationMode } from "./features/animation/catalog";
import AiEditPanel, { useAiEdit } from "./features/ai-edit/AiEditPanel";
import { applyProjectOps } from "./features/ai-edit/ops-domains";
import { subscribeAiActivity } from "./features/ai-edit/reactive";
import { loadProduction, loadProductionQueue, subscribeProduction, subscribeProductionQueue, type AiProduction, type QueuedProduction } from "./features/ai-edit/production";
import { loadLastProductionSummary, pauseActiveProduction, resumeProduction, sendProjectToIhubHeadless, startBackgroundProduction, startOrQueueProduction, updateProjectIhubCuesHeadless } from "./features/ai-edit/background-production";
import { ensureTiktokProject, loadTiktokProjectState, loadTiktokRegistry, subscribeTiktokProject, type TiktokProjectState } from "./features/ai-edit/tiktok-project";
import { buildTiktokMomentProject, loadTiktokMomentProjectState, subscribeTiktokMomentProject, type TiktokMomentProjectState } from "./features/ai-edit/tiktok-moment-project";
import { loadAgentRequests, pendingFromList, subscribeAgentRequests, type AgentRequest } from "./features/ai-edit/agent-requests";
import { loadIhubSend, subscribeIhubSend } from "./features/ihub/ihub";
import { cancelHyperframesRender, enqueueHyperframesRender, fetchHyperframesStatus, ihubMomentComposition, loadHyperframesRenders, runRenderQueue, subscribeHyperframesRenders, type HyperframesRender, type HyperframesStatus, type IhubMomentVars } from "./features/hyperframes/hyperframes";
import type { IhubSendState } from "./features/ihub/didactics";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft, ArrowRight, Check, Clock3, Copy, FolderKanban, Layers3,
  Plus, Search, Sparkles, Trash2, X, LayoutGrid, AudioLines, Settings2, Clapperboard
} from "lucide-react";

type ProjectStatus = "in_progress" | "completed";
type Project = {
  id: string;
  name: string;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
  project_type: "materials" | "ttk_media" | "novelinha" | "youtube_lesson" | "original";
  ttk_project_id?: string | null;
  media_asset_id?: string | null;
};
type View = "home" | "project" | "settings" | "audio" | "animation" | "gravitu";

function dateLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Agora";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(date);
}
function timeLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Agora";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
}

function AppContent() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [view, setView] = useState<View>("home");
  const [settingsTab, setSettingsTab] = useState<"voices" | "local-ai" | "hyperframes">("voices");
  const [filter, setFilter] = useState<"all" | ProjectStatus>("all");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectType, setProjectType] = useState<"original" | "ttk_media" | "novelinha" | "youtube_lesson">("ttk_media");
  const [busy, setBusy] = useState(false);
  // AudioStudio só monta na primeira visita (antes montava oculto na home e
  // em Configurações, com polling da fila a cada 4s e 5 invokes no startup).
  // Depois de visitado, continua montado oculto para preservar estado/geração.
  const [audioVisited, setAudioVisited] = useState(false);
  // Pedido interno (modo IA) de abrir/fechar o editor de cues sem clique.
  const [editorRequest, setEditorRequest] = useState<{ projectId: string; assetId: string | null; open: boolean; nonce: number } | null>(null);
  const [error, setError] = useState("");
  const [production, setProduction] = useState<AiProduction | null>(() => loadProduction());
  useEffect(() => subscribeProduction(setProduction), []);
  const [productionQueue, setProductionQueue] = useState<QueuedProduction[]>(() => loadProductionQueue());
  useEffect(() => subscribeProductionQueue(setProductionQueue), []);
  // Produção QUIETA em segundo plano: serviço invisível, sem navegar,
  // sem abrir projeto/editor, sem roubar foco (Juliano, 21/12/2026).
  useEffect(() => { startBackgroundProduction(); }, []);
  const [agentRequests, setAgentRequests] = useState<AgentRequest[]>(() => loadAgentRequests());
  useEffect(() => subscribeAgentRequests(setAgentRequests), []);
  const pendingRequests = pendingFromList(agentRequests);
  const [ihubSend, setIhubSend] = useState<IhubSendState>(() => loadIhubSend());
  useEffect(() => subscribeIhubSend(setIhubSend), []);
  const [tiktok, setTiktok] = useState<TiktokProjectState>(() => loadTiktokProjectState());
  useEffect(() => subscribeTiktokProject(setTiktok), []);
  // Projeto TikTok criado em segundo plano entra na lista sem abrir tela.
  useEffect(() => { if (tiktok.status === "created") void refreshProjects(); }, [tiktok.status, tiktok.ttkProjectId]);
  const [tiktokMoment, setTiktokMoment] = useState<TiktokMomentProjectState>(() => loadTiktokMomentProjectState());
  useEffect(() => subscribeTiktokMomentProject(setTiktokMoment), []);
  // HyperFrames: status + fila de renders publicados pro Jokeborg
  // ordenar/acompanhar pelo Modo IA (state.hyperframes).
  const [hyperframesStatus, setHyperframesStatus] = useState<HyperframesStatus | null>(null);
  const [hyperframesRenders, setHyperframesRenders] = useState<HyperframesRender[]>(() => loadHyperframesRenders());
  useEffect(() => subscribeHyperframesRenders(setHyperframesRenders), []);
  useEffect(() => {
    const refresh = () => { void fetchHyperframesStatus().then(setHyperframesStatus); };
    refresh();
    const timer = window.setInterval(refresh, 4000);
    void runRenderQueue(); // retoma fila de renders de sessão anterior
    return () => window.clearInterval(timer);
  }, []);

  async function refreshProjects() {
    try {
      const items = await invoke<Project[]>("list_projects");
      setProjects(items);
      setActiveProject(current => current ? items.find(item => item.id === current.id) ?? current : null);
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => { void refreshProjects(); }, []);
  // Nova reativo (23/12/2026): cada ação aplicada do Modo IA e cada
  // mudança de produção atualizam a lista/projeto aberto na hora, sem F5.
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void refreshProjects(); }, 250);
    };
    const offActivity = subscribeAiActivity(a => { if (a.phase === "applied") schedule(); });
    const offProduction = subscribeProduction(() => schedule());
    return () => { window.clearTimeout(timer); offActivity(); offProduction(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sorted = useMemo(() => [...projects].sort((a, b) => b.updated_at.localeCompare(a.updated_at)), [projects]);
  const inProgress = useMemo(() => sorted.filter(p => p.status === "in_progress"), [sorted]);
  const completed = useMemo(() => sorted.filter(p => p.status === "completed"), [sorted]);
  const filtered = useMemo(() => sorted.filter(p => (filter === "all" || p.status === filter) && p.name.toLowerCase().includes(search.toLowerCase())), [sorted, filter, search]);

  async function createProject() {
    const name = projectName.trim();
    if (!name || busy) return;
    setBusy(true); setError("");
    try {
      const project = await invoke<Project>("create_project", { name, projectType });
      await refreshProjects();
      setProjectName(""); setCreateOpen(false);
      setActiveProject(project); setView("project");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function duplicateProject(project: Project) {
    if (busy) return;
    if (project.project_type === "ttk_media" || project.project_type === "novelinha" || project.project_type === "youtube_lesson") {
      // A cópia nasceria vazia (timeline/assets não são copiados): avisar em
      // vez de fingir que duplicou. Vale p/ TikTok e Novelinha (vídeo).
      setError("Duplicar projeto de vídeo ainda não copia a timeline e as mídias. Crie um projeto novo e importe os arquivos.");
      return;
    }
    setBusy(true);
    try {
      const copy = await invoke<Project>("duplicate_project", { id: project.id });
      await refreshProjects();
      setActiveProject(copy); setView("project");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function deleteProject(project: Project) {
    if (!window.confirm("Excluir “" + project.name + "”? Essa ação não poderá ser desfeita.")) return;
    try {
      await invoke("delete_project", { id: project.id });
      if (activeProject?.id === project.id) { setActiveProject(null); setView("home"); }
      await refreshProjects();
    } catch (e) { setError(String(e)); }
  }
  async function toggleStatus(project: Project) {
    const status: ProjectStatus = project.status === "completed" ? "in_progress" : "completed";
    try {
      const updated = await invoke<Project>("update_project_status", { id: project.id, status });
      if (activeProject?.id === project.id) setActiveProject(updated);
      await refreshProjects();
    } catch (e) { setError(String(e)); }
  }
  function openProject(project: Project) {
    setActiveProject(project); setView("project");
  }

  function applyAnimationToProject(mode: AnimationMode, project: Project) {
    const key = project.ttk_project_id ?? project.id;
    try { localStorage.setItem(animationStorageKey(key), mode.id); } catch { /* cache */ }
    openProject(project);
  }
  async function createAnimationProject(mode: AnimationMode) {
    if (busy) return; setBusy(true); setError("");
    try {
      const project = await invoke<Project>("create_project", { name: `${mode.code} — ${mode.name}`, projectType: "ttk_media" });
      await refreshProjects();
      applyAnimationToProject(mode, project);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  const projectsAi = useAiEdit({
    context: "projects",
    state: { version: "1.0", context: "projects", view, production, background: true,
      productionQueue: productionQueue.map(q => ({ id: q.id, url: q.fields.url, name: q.fields.name,
        steps: q.fields.steps, projectId: q.projectId, queuedAt: q.queuedAt, status: "queued" })),
      lastProduction: loadLastProductionSummary(),
      // Envio mais recente vence: etapa da produção ou envio headless
      // por projeto (send_to_ihub no contexto projects).
      ihub: [production?.ihub, ihubSend]
        .filter((x): x is IhubSendState => !!x)
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0] ?? ihubSend,
      agentRequests: pendingRequests,
      // IA local aposentada (22/12/2026): marcador pro agente não ordenar rascunhos locais.
      localAi: { retired: true },
      hyperframes: { status: hyperframesStatus, renders: hyperframesRenders },
      // Projeto TikTok dos Learning Moments (pós-iHub ou op manual):
      // cortes com clipId/captionId/tempos para o agente montar a
      // narração DEPOIS do roteiro aprovado pelo Juliano.
      tiktok,
      tiktokMomentProject: tiktokMoment,
      tiktokProjects: loadTiktokRegistry().map(e => ({ sourceProjectId: e.sourceProjectId,
        lessonId: e.lessonId, ttkProjectId: e.ttkProjectId,
        ttkEditorProjectId: e.ttkEditorProjectId, name: e.name,
        cutsCount: e.cutsCount, totalMs: e.totalMs })),
      projects: projects.map(p => ({ id: p.id, name: p.name, status: p.status, project_type: p.project_type, mediaAssetId: p.media_asset_id ?? null, ttkProjectId: p.ttk_project_id ?? null })) },
    onOps: async content => {
      const result = applyProjectOps({ projects }, content);
      const errors = [...result.errors];
      for (const action of result.actions) {
        try {
          if (action.type === "create_project") {
            const project = await invoke<Project>("create_project", { name: action.name, projectType: action.projectType });
            await refreshProjects();
            if (action.open) { setActiveProject(project); setView("project"); }
          } else if (action.type === "rename_project") {
            await invoke("rename_project", { id: action.id, name: action.name }); await refreshProjects();
          } else if (action.type === "set_project_status") {
            await invoke("update_project_status", { id: action.id, status: action.status }); await refreshProjects();
          } else if (action.type === "open_project") {
            const items = await invoke<Project[]>("list_projects").catch(() => projects);
            const project = items.find(p => p.id === action.id);
            if (project) { setProjects(items); openProject(project); } else errors.push("projeto sumiu da lista.");
          } else if (action.type === "navigate") {
            if (action.view === "home") { setView("home"); setActiveProject(null); }
            else if (action.view === "settings") setView("settings");
            else if (action.view === "audio") { setAudioVisited(true); setView("audio"); }
            else if (action.view === "project") {
              const items = await invoke<Project[]>("list_projects").catch(() => projects);
              const project = items.find(p => p.id === action.id);
              if (project) { setProjects(items); openProject(project); } else errors.push("projeto sumiu da lista.");
            } else if (action.view === "production") {
              const prod = loadProduction();
              if (!prod?.projectId) errors.push("nenhuma produção ativa.");
              else {
                const items = await invoke<Project[]>("list_projects").catch(() => projects);
                const project = items.find(p => p.id === prod.projectId);
                if (project) { setProjects(items); openProject(project);
                  setEditorRequest({ projectId: project.id, assetId: prod.assetId ?? null, open: true, nonce: Date.now() });
                } else errors.push("projeto da produção sumiu da lista.");
              }
            }
          } else if (action.type === "open_editor_project" || action.type === "focus_production") {
            const prod = action.type === "focus_production" ? loadProduction() : null;
            const wantedId = action.type === "focus_production" ? prod?.projectId : action.id;
            if (!wantedId) errors.push("nenhuma produção ativa.");
            else {
              const items = await invoke<Project[]>("list_projects").catch(() => projects);
              const project = items.find(p => p.id === wantedId);
              if (project) { setProjects(items); openProject(project);
                setEditorRequest({ projectId: project.id,
                  assetId: (action.assetId as string | null) ?? prod?.assetId ?? null,
                  open: true, nonce: Date.now() });
              } else errors.push("projeto sumiu da lista.");
            }
          } else if (action.type === "close_editor") {
            setEditorRequest(r => r ? { ...r, open: false, nonce: Date.now() }
              : activeProject ? { projectId: activeProject.id, assetId: null, open: false, nonce: Date.now() } : null);
          } else if (action.type === "pause_production") {
            if (!pauseActiveProduction()) errors.push("nenhuma produção ativa para pausar.");
          } else if (action.type === "resume_production") {
            if (!resumeProduction(typeof action.target === "string" ? action.target : null))
              errors.push("nenhuma produção pausada para retomar.");
          } else if (action.type === "set_ml_guided") {
            await invoke("ihub_set_lesson_format", { lessonId: action.lessonId, guided: action.enabled });
          } else if (action.type === "create_production") {
            // Produção em segundo plano, sem abrir telas: cria o projeto e
            // roda o pipeline quieta (ou enfileira, se já houver uma ativa).
            // A tela atual do Juliano não muda; progresso só pelo estado
            // publicado e pelo indicador discreto do TaskCenter.
            startOrQueueProduction(action as never, null, null);
          } else if (action.type === "send_to_ihub_project") {
            // Envio headless de projeto existente, quieto em segundo
            // plano: sem abrir projeto/editor, sem foco, sem diálogo.
            // Resultado (created/duplicate/error) no estado publicado.
            const result = await sendProjectToIhubHeadless(action as never);
            if (result.status === "error")
              errors.push(result.error ?? "Falha no envio ao iHub.");
          } else if (action.type === "update_ihub_cues_project") {
            // Correção headless das cues de uma draft existente com as
            // cues persistidas do projeto: quieto, sem abrir tela.
            // Resultado (updated/error) no estado publicado.
            const result = await updateProjectIhubCuesHeadless(action as never);
            if (result.status === "error")
              errors.push(result.error ?? "Falha ao corrigir as cues no iHub.");
          } else if (action.type === "create_tiktok_project") {
            // Projeto TikTok dos moments de lesson já existente, quieto:
            // reusa o vídeo já baixado, sem download novo, sem abrir tela.
            const result = await ensureTiktokProject({
              sourceProjectId: String(action.projectId),
              sourceProjectName: (action.projectName as string | null) ?? null,
              assetId: (action.assetId as string | null) ?? null,
              defaultAssetId: (action.defaultAssetId as string | null) ?? null,
              title: (action.title as string | null) ?? null,
              padMs: typeof action.padMs === "number" ? action.padMs : undefined,
              force: action.force === true,
            });
            if (result.status === "error")
              errors.push(result.error ?? "Falha ao criar o projeto TikTok.");
            await refreshProjects();
          } else if (action.type === "build_tiktok_moment_project") {
            // Vídeo de UM moment como projeto TTK editável; ao terminar,
            // ABRE no editor TikTok (pedido do Juliano p/ validar lá),
            // salvo open:false na op.
            const result = await buildTiktokMomentProject(action as never);
            if (result.status === "error")
              errors.push(result.error ?? "Falha ao montar o vídeo do moment.");
            await refreshProjects();
            if (result.status === "created" && result.opened && result.ttkProjectId) {
              const items = await invoke<Project[]>("list_projects").catch(() => [] as Project[]);
              const project = items.find(p => p.id === result.ttkProjectId);
              if (project) openProject(project);
            }
          } else if (action.type === "local_ai_status") {
            await invoke("local_ai_status"); // aposentada: só limpeza em disco
          } else if (action.type === "local_ai_delete") {
            await invoke("local_ai_delete");
          } else if (action.type === "hyperframes_status") {
            setHyperframesStatus(await fetchHyperframesStatus());
          } else if (action.type === "hyperframes_download") {
            await invoke("hyperframes_download"); setHyperframesStatus(await fetchHyperframesStatus());
          } else if (action.type === "hyperframes_cancel_download") {
            await invoke("hyperframes_cancel_download");
          } else if (action.type === "hyperframes_delete") {
            await invoke("hyperframes_delete"); setHyperframesStatus(await fetchHyperframesStatus());
          } else if (action.type === "hyperframes_render") {
            const html = typeof action.html === "string" && action.html.trim()
              ? action.html
              : ihubMomentComposition(action.template as IhubMomentVars);
            enqueueHyperframesRender({
              title: (action.title as string | null) ?? null,
              html,
              outputName: (action.outputName as string | null) ?? null,
              quality: (action.quality as string | null) ?? null,
              fps: (action.fps as number | null) ?? null,
            });
          } else if (action.type === "hyperframes_cancel_render") {
            if (!cancelHyperframesRender(String(action.renderId))) errors.push("render HyperFrames não encontrado ou já encerrado.");
          } else if (action.type === "delete_project") {
            await invoke("delete_project", { id: action.id }); await refreshProjects();
          }
        } catch (e) { errors.push(String(e)); }
      }
      return { applied: result.applied, errors };
    },
  });


  if (view === "animation") {
    const videoProjects = projects.filter(p => p.ttk_project_id && (p.project_type === "ttk_media" || p.project_type === "novelinha" || p.project_type === "youtube_lesson"));
    return <div className="home-shell"><TaskCenter />
      <header className="home-topbar"><div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>NOVA<span>GENERATOR</span></strong><small>ESTÚDIO DE CRIAÇÃO</small></div></div>
      <div className="home-top-actions"><button className="secondary-button" onClick={() => setView("home")}><ArrowLeft size={15}/> Projetos</button><button className="primary-button" onClick={() => setCreateOpen(true)}><Plus size={17}/> Novo projeto</button></div></header>
      <main className="home-content">{error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={15}/></button></div>}
      <AnimationArea projects={videoProjects.map(p => ({ id: p.id, name: p.name, ttkProjectId: p.ttk_project_id }))}
        onApplyToProject={(mode, option) => { const project = videoProjects.find(p => p.id === option.id); if (project) applyAnimationToProject(mode, project); }}
        onCreateProject={mode => void createAnimationProject(mode)} /></main></div>;
  }
  if (view === "gravitu") {
    return <div className="home-shell"><TaskCenter /><GravituStudio onBack={() => setView("home")} /></div>;
  }
  if (view === "settings") {
    return <div className="home-shell"><TaskCenter />{audioVisited && <div style={{ display: "none" }} aria-hidden="true"><AudioStudio onBack={() => setView("home")} /></div>}<header className="home-topbar"><div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>NOVA<span>GENERATOR</span></strong><small>ESTÚDIO DE CRIAÇÃO</small></div></div></header><Settings onBack={() => setView("home")} initialTab={settingsTab} /></div>;
  }

  if (view === "audio") {
    return <div className="home-shell"><TaskCenter /><div><AudioStudio onBack={() => setView("home")} /></div><header className="home-topbar"><div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>NOVA<span>GENERATOR</span></strong><small>ESTÚDIO DE CRIAÇÃO</small></div></div></header></div>;
  }

  // Projeto de vídeo (TikTok ou Novelinha): abre no editor de timeline.
  const activeIsVideo = activeProject?.project_type === "ttk_media" || activeProject?.project_type === "novelinha" || activeProject?.project_type === "youtube_lesson";
  if (view === "project" && activeProject && activeIsVideo && activeProject.ttk_project_id) {
    return <><TaskCenter /><TtkMediaModule
      key={activeProject.id}
      projectId={activeProject.ttk_project_id}
      projectType={activeProject.project_type}
      onBack={() => { setActiveProject(null); setView("home"); void refreshProjects(); }}
    /></>;
  }

  if (view === "project" && activeProject && activeIsVideo && !activeProject.ttk_project_id) {
    return <div className="home-shell"><main className="home-content"><div className="empty-projects"><h3>Projeto de vídeo incompleto</h3><p>Este projeto não tem o editor de vídeo vinculado e não pode ser aberto. Exclua-o e crie um novo.</p><button className="primary-button" onClick={() => { setActiveProject(null); setView("home"); }}><ArrowLeft size={16}/> Voltar</button></div></main></div>;
  }

  if (view === "project" && activeProject) {
    return <div className="workspace-shell">
      <TaskCenter />
      <header className="workspace-topbar">
        <button className="back-button" onClick={() => { setView("home"); setActiveProject(null); void refreshProjects(); }}><ArrowLeft size={17}/> <span>Projetos</span></button>
        <div className="workspace-crumb"><span className="crumb-dot"/>{activeProject.name}</div>
        <div className="workspace-top-actions">
          <span className={activeProject.status === "completed" ? "status-pill completed" : "status-pill"}>{activeProject.status === "completed" ? "Concluído" : "Em andamento"}</span>
          <button className="icon-button" title="Duplicar projeto" onClick={() => void duplicateProject(activeProject)}><Copy size={16}/></button>
        </div>
      </header>
      <main className="project-workspace">
        {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={15}/></button></div>}
        <div className="project-heading">
          <div><div className="eyebrow">ESPAÇO DO PROJETO</div><h1>{activeProject.name}</h1><p>Criado em {dateLabel(activeProject.created_at)} · Última alteração {timeLabel(activeProject.updated_at)}</p></div>
          <div className="project-heading-actions"><button className="complete-button" onClick={() => void toggleStatus(activeProject)}>{activeProject.status === "completed" ? <Clock3 size={16}/> : <Check size={16}/>} {activeProject.status === "completed" ? "Reabrir projeto" : "Marcar como concluído"}</button></div>
        </div>
        <MediaWorkspace projectId={activeProject.id} projectName={activeProject.name} mediaAssetId={activeProject.media_asset_id ?? null} editorRequest={editorRequest} onProjectUpdated={() => void refreshProjects()} />
      </main>
    </div>;
  }

  return <div className="home-shell">
    {audioVisited && <div style={{ display: "none" }} aria-hidden="true"><AudioStudio onBack={() => setView("home")} /></div>}
    <header className="home-topbar">
      <div className="brand"><div className="brand-mark"><Sparkles size={18}/></div><div><strong>NOVA<span>GENERATOR</span></strong><small>ESTÚDIO DE CRIAÇÃO</small></div></div>
      <div className="home-top-actions"><span className="local-status"><i/> Ambiente local</span><button className="secondary-button" onClick={() => setView("animation")}><Clapperboard size={15}/> Animação</button><button className="secondary-button" onClick={() => setView("gravitu")}><Sparkles size={15}/> Animação · Gravitu</button><button className="secondary-button" onClick={() => { setAudioVisited(true); setView("audio"); }}><AudioLines size={15}/> Audio Studio</button><button className="secondary-button" onClick={() => { setSettingsTab("voices"); setView("settings"); }}><Settings2 size={15}/> Configurações</button><TaskCenter inline /><button className="primary-button" onClick={() => setCreateOpen(true)}><Plus size={17}/> Novo projeto</button></div>
    </header>
    <main className="home-content">
      <section className="overview-head">
        <div><div className="eyebrow">SEU ESTÚDIO</div><h1>Projetos</h1><p>Continue de onde parou ou comece uma nova criação.</p></div>
        <div className="overview-count"><span>{projects.length}</span><small>{projects.length === 1 ? "projeto" : "projetos"} no estúdio</small></div>
      </section>

      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={15}/></button></div>}
      <AiEditPanel agentRequests={pendingRequests} title="Projetos" hint="A IA cria, renomeia, conclui e abre projetos em JSON. Excluir exige confirm:true na op." ai={projectsAi}/>

      {sorted.length > 0 && <section className="featured-section">
        <div className="section-label"><span>RETOMAR CRIAÇÃO</span><span className="subtle-label">MAIS RECENTE</span></div>
        <button className="featured-project" onClick={() => openProject(sorted[0])}>
          <div className="featured-art"><div className="art-shape shape-one"/><div className="art-shape shape-two"/><Layers3 size={30}/></div>
          <div className="featured-info"><span className="project-kicker">{sorted[0].status === "completed" ? "CONCLUÍDO" : "EM ANDAMENTO"}</span><h2>{sorted[0].name}</h2><p>Última atividade em {timeLabel(sorted[0].updated_at)}</p></div>
          <span className="featured-open">Abrir projeto <ArrowRight size={16}/></span>
        </button>
      </section>}

      <section className="projects-section">
        <div className="projects-toolbar"><div><div className="section-label">SEU TRABALHO</div><h2>Todos os projetos</h2></div><div className="project-controls"><div className="search-box"><Search size={15}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar projeto"/></div></div></div>
        <div className="filter-tabs">
          <button className={filter === "all" ? "filter-tab active" : "filter-tab"} onClick={() => setFilter("all")}>Todos <span>{projects.length}</span></button>
          <button className={filter === "in_progress" ? "filter-tab active" : "filter-tab"} onClick={() => setFilter("in_progress")}>Em andamento <span>{inProgress.length}</span></button>
          <button className={filter === "completed" ? "filter-tab active" : "filter-tab"} onClick={() => setFilter("completed")}>Concluídos <span>{completed.length}</span></button>
        </div>
        {filtered.length > 0 ? <div className="project-grid">{filtered.map(project => <article className="project-card" key={project.id}>
          <button className="project-card-main" onClick={() => openProject(project)}><div className="project-card-art"><FolderKanban size={22}/><span className={project.status === "completed" ? "mini-status completed" : "mini-status"}/></div><div className="project-card-copy"><h3>{project.name}</h3><p>Atualizado {dateLabel(project.updated_at)}</p></div></button>
          <div className="project-card-footer"><span className={project.status === "completed" ? "status-text completed" : "status-text"}>{project.status === "completed" ? "Concluído" : "Em andamento"}</span><div className="card-actions"><button title="Duplicar" onClick={() => void duplicateProject(project)}><Copy size={15}/></button><button title="Excluir" onClick={() => void deleteProject(project)}><Trash2 size={15}/></button><button title="Abrir" onClick={() => openProject(project)}><ArrowRight size={16}/></button></div></div>
        </article>)}</div> : <div className="empty-projects"><div className="empty-icon"><LayoutGrid size={22}/></div><h3>{search ? "Nenhum projeto encontrado" : filter === "completed" ? "Nenhum projeto concluído" : filter === "in_progress" ? "Nenhum projeto em andamento" : "Seu estúdio está pronto"}</h3><p>{search ? "Tente buscar por outro nome." : "Crie seu primeiro projeto para começar a organizar suas produções."}</p>{!search && filter !== "completed" && <button className="primary-button" onClick={() => setCreateOpen(true)}><Plus size={16}/> Criar projeto</button>}</div>}
      </section>
    </main>
    {createOpen && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setCreateOpen(false); }}><form className="create-modal" style={{ width: "min(580px, 100%)" }} onSubmit={e => { e.preventDefault(); void createProject(); }}><div className="modal-top"><div className="modal-icon"><Plus size={19}/></div><button type="button" className="icon-button" onClick={() => setCreateOpen(false)}><X size={17}/></button></div><h2>Novo projeto</h2><p>Dê um nome para sua próxima criação. Você poderá organizar as etapas dentro do projeto.</p><label htmlFor="project-name">Nome do projeto</label><input id="project-name" autoFocus value={projectName} onChange={e => setProjectName(e.target.value)} placeholder="Ex.: Microaula sobre phrasal verbs" maxLength={80}/><label style={{ marginTop: 16 }}>Tipo de projeto</label><div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 9 }}>{([["ttk_media", "Vídeo vertical (TikTok)", "Timeline 9:16, legendas e exportação de vídeo"], ["youtube_lesson", "YouTube — Aula longa", "Mesmo editor em 16:9 (1920×1080): cena, explicação, exemplo, shadowing e capítulos"], ["novelinha", "Novelinha", "Clipes curtos de até 20s gerados fora, com personagens consistentes; montagem, legendas e animações no Nova"], ["original", "Mídia e legendas", "Importar mídia, transcrever e gerar pacote pro iHub"]] as const).map(([value, title, hint]) => <button key={value} type="button" onClick={() => setProjectType(value)} style={{ textAlign: "left", padding: "11px 12px", borderRadius: 8, cursor: "pointer", border: projectType === value ? "1px solid #a98bed" : "1px solid #403a49", background: projectType === value ? "#2c2439" : "#17161b", color: "#e8e2f2" }}><strong style={{ display: "block", fontSize: 12, marginBottom: 4 }}>{title}</strong><span style={{ display: "block", fontSize: 10, color: "#9792a0", lineHeight: 1.5 }}>{hint}</span></button>)}</div>{error && <div className="error-banner" style={{ margin: "14px 0 0" }}><span>{error}</span></div>}<div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setCreateOpen(false)}>Cancelar</button><button type="submit" className="primary-button" disabled={!projectName.trim() || busy}>{busy ? "Criando..." : "Criar projeto"} <ArrowRight size={16}/></button></div></form></div>}
  </div>;
}


export default function App() {
  return <><AutoUpdater /><AppContent /></>;
}
