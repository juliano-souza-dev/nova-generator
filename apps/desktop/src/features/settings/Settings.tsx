import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, AudioLines, Brain, Check, ChevronRight, Cloud, Download, GraduationCap, HardDrive, KeyRound, LoaderCircle, RefreshCw, Settings2, ShieldCheck, Trash2, Volume2, WandSparkles } from "lucide-react";
import AiEditPanel, { useAiEdit } from "../ai-edit/AiEditPanel";
import { applySettingsOps } from "../ai-edit/ops-domains";
import { runTrackedTask } from "../tasks/TaskCenter";
import { formatBytes } from "../../format";
import { deleteDependency, installDependency, listDependencyCatalog, type DependencyCatalog, type DependencyCatalogItem } from "../../dependencies";
import { ihubConnectionStatus, ihubDisconnect, ihubSaveConnection, ihubTestConnection, type IhubPing } from "../ihub/ihub";
import { IHUB_DEFAULT_BASE_URL, validateIhubBaseUrl, validateIhubTokenFormat } from "../ihub/didactics";
import LocalAiPanel from "../local-ai/LocalAiPanel";
import HyperframesPanel from "../hyperframes/HyperframesPanel";
import { CHECK_UPDATES_EVENT, UPDATER_STATUS_EVENT, type UpdaterStatus } from "../updater/updater-core";
import "./Settings.css";

type Dependency = { id: string; required: boolean; version?: string | null; installed: boolean; path?: string | null };
type Provider = { id: string; name: string; endpoint: string; model: string; authorized_apps: string[]; updated_at: number };
type Voice = { id: string; name: string; duration_seconds?: number; model_id?: string };
type Queue = { status?: string; progress?: number | null; progressMode?: "determinate" | "indeterminate"; current?: string; downloadedBytes?: number | null; speedBytesPerSecond?: number | null; completed?: number | null; total?: number | null; activityState?: "active" | "waiting" | "possible_stall" | "finished" | "interrupted"; activitySource?: string; inactiveSeconds?: number; processAlive?: boolean; logs?: Array<{channel?:string;message?:string}>; results?: Array<{id?:string;status?:string;message?:string}> };
type CatalogProvider = { id: string; name: string; endpoint: string; defaultModel: string; models?: string[]; keyUrl?: string };
type Snapshot = { root: string; dependencies: Dependency[]; providers: Provider[]; providerCatalog: { providers: CatalogProvider[] }; voices: { default_voice_id?: string | null; voices?: Voice[] }; queue: Queue };

type Tab = "dependencies" | "voices" | "providers" | "ihub" | "local-ai" | "hyperframes" | "updates";

export default function Settings({ onBack, initialTab }: { onBack: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? "voices");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [catalog, setCatalog] = useState<DependencyCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [freeSpaceOpen, setFreeSpaceOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [providerId, setProviderId] = useState("");
  const [providerName, setProviderName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [voiceMode, setVoiceMode] = useState<"clone" | "design">("clone");
  const [voiceName, setVoiceName] = useState("");
  const [voiceInstruction, setVoiceInstruction] = useState("");
  const [voiceAudio, setVoiceAudio] = useState<File | null>(null);
  const [voiceReferenceText, setVoiceReferenceText] = useState("");
  const [transcribingReference, setTranscribingReference] = useState(false);
  // Conexão iHub (UI-only): o token digitado vai uma vez ao backend, que
  // guarda no cofre do sistema; o campo é limpo ao salvar/testar e o valor
  // nunca volta para esta tela.
  const [ihubBaseUrl, setIhubBaseUrl] = useState(IHUB_DEFAULT_BASE_URL);
  const [ihubToken, setIhubToken] = useState("");
  const [ihubConnected, setIhubConnected] = useState(false);
  const [ihubPing, setIhubPing] = useState<IhubPing | null>(null);
  const [ihubBusy, setIhubBusy] = useState(false);
  const [appVersion, setAppVersion] = useState("");
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus | null>(null);

  useEffect(() => {
    void import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then(setAppVersion)
      .catch(() => setAppVersion(""));
    const onStatus = (event: Event) => {
      setUpdaterStatus((event as CustomEvent<UpdaterStatus>).detail);
    };
    window.addEventListener(UPDATER_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(UPDATER_STATUS_EVENT, onStatus);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await invoke<Snapshot>("get_nova_settings");
      setSnapshot(data);
    } catch (e) { setError(String(e)); }
  }, []);

  const refreshCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError("");
    try {
      setCatalog(await listDependencyCatalog());
    } catch (e) { setError(String(e)); }
    finally { setCatalogLoading(false); }
  }, []);

  const refreshAll = useCallback(async () => {
    setError("");
    await Promise.all([refresh(), refreshCatalog()]);
  }, [refresh, refreshCatalog]);

  useEffect(() => { void refresh(); }, [refresh]);

  const refreshIhub = useCallback(async () => {
    try {
      const status = await ihubConnectionStatus();
      setIhubConnected(status.connected);
      setIhubBaseUrl(status.baseUrl);
    } catch (e) { setError(String(e)); }
  }, []);
  useEffect(() => { void refreshIhub(); }, [refreshIhub]);

  // O catálogo mede o disco: só carrega ao abrir a aba (e recarrega a cada
  // visita, para refletir downloads/remoções feitos em outras telas).
  useEffect(() => {
    if (tab === "dependencies") void refreshCatalog();
  }, [tab, refreshCatalog]);

  useEffect(() => {
    if (providerId || !snapshot?.providerCatalog.providers.length) return;
    selectProvider(snapshot.providerCatalog.providers[0].id);
  }, [snapshot, providerId]);

  const queue = snapshot?.queue;
  const queueActive = queue?.status === "queued" || queue?.status === "installing" || queue?.status === "running" || queue?.status === "cancelling";
  useEffect(() => {
    if (!queueActive) return;
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const next = await invoke<Queue>("nova_dependency_queue_status");
        setSnapshot(current => !current || JSON.stringify(current.queue) === JSON.stringify(next) ? current : { ...current, queue: next });
        if (next.status === "completed" || next.status === "error" || next.status === "cancelled") {
          if (tab === "dependencies") await refreshAll(); else await refresh();
        }
      } catch { /* the next poll retries */ }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [queueActive, refresh, refreshAll, tab]);

  const selectedCatalog = useMemo(() => snapshot?.providerCatalog.providers.find(item => item.id === providerId), [snapshot, providerId]);
  function selectProvider(id: string) {
    setProviderId(id);
    const item = snapshot?.providerCatalog.providers.find(provider => provider.id === id);
    if (!item) return;
    setProviderName(item.name);
    setEndpoint(item.endpoint);
    setModel(item.defaultModel);
    setApiKey("");
  }

  async function synchronize() {
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("synchronize_nova_dependencies");
      setNotice("Sincronização iniciada. O Nova está preparando as dependências necessárias.");
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  const actionsDisabled = busy || queueActive || busyItemId !== null;

  async function installItem(item: DependencyCatalogItem) {
    if (actionsDisabled) return;
    const sizeNote = item.estimatedBytes != null ? ` de aproximadamente ${formatBytes(item.estimatedBytes)}` : "";
    const freeNote = catalog?.freeBytes != null ? `\nEspaço livre no disco: ${formatBytes(catalog.freeBytes)}.` : "";
    if (!window.confirm(`${item.partial ? "Completar o download de" : "Baixar"} ${item.name}${sizeNote}? O download é local e pode ser interrompido e retomado depois.${freeNote}`)) return;
    setBusyItemId(item.id); setError(""); setNotice("");
    // O comando pode bloquear até o fim ou só enfileirar: enquanto ele não
    // retorna, acompanha a fila para o bloco de progresso aparecer.
    let settled = false;
    const install = installDependency(item.id).finally(() => { settled = true; });
    void install.catch(() => undefined); // o erro é tratado no await abaixo
    try {
      while (!settled) {
        try {
          const next = await invoke<Queue>("nova_dependency_queue_status");
          if (!settled) setSnapshot(current => !current || JSON.stringify(current.queue) === JSON.stringify(next) ? current : { ...current, queue: next });
        } catch { /* a próxima consulta tenta de novo */ }
        if (!settled) await new Promise(resolve => window.setTimeout(resolve, 1200));
      }
      await install;
      const queueNow = await invoke<Queue>("nova_dependency_queue_status").catch(() => null);
      const stillRunning = ["queued", "installing", "running", "cancelling"].includes(queueNow?.status ?? "");
      if (queueNow) setSnapshot(current => current ? { ...current, queue: queueNow } : current);
      await refreshAll();
      setNotice(stillRunning
        ? `Download de ${item.name} iniciado. Acompanhe o progresso abaixo ou na Central de processamento.`
        : `${item.name} baixado e pronto para uso.`);
    } catch (e) { await refreshAll(); setError(String(e)); }
    finally { setBusyItemId(null); }
  }

  async function deleteItem(item: DependencyCatalogItem) {
    if (actionsDisabled) return;
    if (!window.confirm(`Deletar ${item.name} e liberar aproximadamente ${formatBytes(item.diskUsageBytes)}?\n\nSeus projetos, vozes e áudios são preservados. Você pode baixar de novo quando precisar.`)) return;
    setBusyItemId(item.id); setError(""); setNotice("");
    try {
      const result = await deleteDependency(item.id);
      await refreshAll();
      setNotice(`${item.name} deletado. ${formatBytes(result.freedBytes)} liberados; seus projetos, vozes e áudios foram preservados.`);
    } catch (e) { await refreshAll(); setError(String(e)); }
    finally { setBusyItemId(null); }
  }

  // Agrupa por categoria na ordem de aparição (itens já vêm por tamanho desc).
  const catalogGroups = useMemo(() => {
    const groups = new Map<string, DependencyCatalogItem[]>();
    for (const item of catalog?.items ?? []) groups.set(item.category, [...(groups.get(item.category) ?? []), item]);
    return [...groups.entries()];
  }, [catalog]);

  // Candidatos a liberar espaço: caches primeiro (são recriados sozinhos),
  // depois os maiores itens deletáveis. Nada é deletado automaticamente.
  const freeSpaceCandidates = useMemo(() => {
    const isCache = (item: DependencyCatalogItem) => /cache/i.test(`${item.id} ${item.name} ${item.category}`);
    return (catalog?.items ?? [])
      .filter(item => item.deletable && item.diskUsageBytes > 0)
      .sort((a, b) => Number(isCache(b)) - Number(isCache(a)) || b.diskUsageBytes - a.diskUsageBytes)
      .slice(0, 8);
  }, [catalog]);
  const freeSpaceTotal = freeSpaceCandidates.reduce((sum, item) => sum + item.diskUsageBytes, 0);
  const candidateIds = useMemo(() => new Set(freeSpaceCandidates.map(item => item.id)), [freeSpaceCandidates]);

  async function saveProvider() {
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("save_nova_api_provider", { provider: providerId, name: providerName, endpoint, model });
      if (apiKey.trim()) await invoke("save_nova_api_key", { provider: providerId, secret: apiKey.trim() });
      await invoke("authorize_nova_api_provider", { provider: providerId });
      setApiKey("");
      setNotice("Provedor salvo e autorizado para uso no Nova Generator.");
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function transcribeVoiceReference() {
    if (!voiceAudio || transcribingReference) return;
    setTranscribingReference(true);
    setError("");
    setNotice("");
    try {
      const audioBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("Não foi possível ler o áudio selecionado."));
        reader.readAsDataURL(voiceAudio);
      });
      const transcript = await runTrackedTask("transcription", "Transcrever áudio de referência", () =>
        invoke<string>("nova_transcribe_voice_reference", {
          audioBase64,
          filename: voiceAudio.name,
        }));
      if (!transcript.trim()) throw new Error("A transcrição retornou vazia.");
      setVoiceReferenceText(transcript.trim());
      setNotice("Transcrição preenchida. Revise o texto antes de preparar o perfil de voz.");
    } catch (e) {
      setError("Não foi possível transcrever o áudio: " + String(e));
    } finally {
      setTranscribingReference(false);
    }
  }

  async function createVoice() {
    if (!voiceName.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await runTrackedTask("voice", "Preparar perfil de voz", async () => {
        if (voiceMode === "design") {
          if (!voiceInstruction.trim()) throw new Error("Descreva a voz que deseja criar.");
          await invoke("create_nova_voice_design_profile", { name: voiceName.trim(), instruct: voiceInstruction.trim() });
        } else {
          if (!voiceAudio) throw new Error("Selecione um áudio de referência.");
          if (!voiceReferenceText.trim()) throw new Error("Informe a transcrição exata do áudio.");
          if (voiceAudio.size > 100 * 1024 * 1024) throw new Error("O áudio excede o limite de 100 MB.");
          const audioBase64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
            reader.onerror = () => reject(new Error("Não foi possível ler o áudio selecionado."));
            reader.readAsDataURL(voiceAudio);
          });
          await invoke("create_nova_voice_profile", { name: voiceName.trim(), filename: voiceAudio.name, audioBase64, referenceText: voiceReferenceText.trim() });
        }
        });
      setSnapshot(current => current ? { ...current, queue: { status: "running", current: "Preparando perfil de voz..." } } : current);
      setNotice("Preparação da voz iniciada. O perfil aparecerá na biblioteca quando estiver pronto.");
      setVoiceName(""); setVoiceInstruction(""); setVoiceReferenceText(""); setVoiceAudio(null);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function setDefaultVoice(id: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("set_nova_default_voice", { voiceId: id });
      setNotice("Voz padrão atualizada.");
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function saveIhub() {
    const url = validateIhubBaseUrl(ihubBaseUrl);
    if ("error" in url) { setError(url.error); return; }
    const token = ihubToken.trim();
    if (token) {
      const format = validateIhubTokenFormat(token);
      if ("error" in format) { setError(format.error); return; }
    } else if (!ihubConnected) {
      setError("Cole o token pessoal do iHub para conectar.");
      return;
    }
    setIhubBusy(true); setError(""); setNotice("");
    try {
      const status = await ihubSaveConnection(url.baseUrl, token || null);
      setIhubConnected(status.connected);
      setIhubBaseUrl(status.baseUrl);
      setIhubPing(null);
      setNotice('Conexão iHub salva. O token ficou no cofre do sistema e não é exibido de novo. Use "Testar conexão" para confirmar.');
    } catch (e) { setError(String(e)); }
    finally { setIhubToken(""); setIhubBusy(false); }
  }

  async function testIhub() {
    const url = validateIhubBaseUrl(ihubBaseUrl);
    if ("error" in url) { setError(url.error); return; }
    const token = ihubToken.trim();
    if (token) {
      const format = validateIhubTokenFormat(token);
      if ("error" in format) { setError(format.error); return; }
    } else if (!ihubConnected) {
      setError("Cole o token pessoal do iHub (ou salve a conexão antes de testar).");
      return;
    }
    setIhubBusy(true); setError(""); setNotice("");
    try {
      const ping = await ihubTestConnection(url.baseUrl, token || null);
      setIhubPing(ping);
      setNotice(token
        ? "Token válido. Salve a conexão para guardar o token no cofre (o campo foi limpo por segurança)."
        : "Conexão iHub funcionando.");
    } catch (e) { setIhubPing(null); setError(String(e)); }
    finally { setIhubToken(""); setIhubBusy(false); }
  }

  async function disconnectIhub() {
    if (!window.confirm("Desconectar o iHub? O token será removido do cofre deste computador. As lições já criadas no iHub não são afetadas.")) return;
    setIhubBusy(true); setError(""); setNotice("");
    try {
      const status = await ihubDisconnect();
      setIhubConnected(status.connected);
      setIhubPing(null);
      setNotice("iHub desconectado. O token foi removido do cofre.");
    } catch (e) { setError(String(e)); }
    finally { setIhubToken(""); setIhubBusy(false); }
  }

  const voices = snapshot?.voices.voices ?? [];
  const defaultVoice = snapshot?.voices.default_voice_id ?? "";

  const settingsAi = useAiEdit({
    context: "settings",
    state: { version: "1.0", context: "settings", tab,
      voices: (snapshot?.voices.voices ?? []).map(v => ({ id: v.id, name: v.name })),
      defaultVoiceId: snapshot?.voices.default_voice_id ?? null,
      providers: (snapshot?.providers ?? []).map(p => ({ id: p.id, name: p.name, endpoint: p.endpoint, model: p.model })),
      ihub: { connected: ihubConnected, baseUrl: ihubBaseUrl } },
    onOps: async content => {
      const result = applySettingsOps({ voices: snapshot?.voices.voices ?? [],
        defaultVoiceId: snapshot?.voices.default_voice_id ?? null }, content);
      const errors = [...result.errors];
      for (const action of result.actions) {
        try {
          if (action.type === "set_default_voice") { await invoke("set_nova_default_voice", { voiceId: action.voiceId }); await refresh(); }
          else if (action.type === "create_voice_design") {
            await invoke("create_nova_voice_design_profile", { name: action.name, instruct: action.instruction }); await refresh();
          } else if (action.type === "save_provider") {
            await invoke("save_nova_api_provider", { provider: action.provider, name: action.name, endpoint: action.endpoint, model: action.model });
            await refresh();
          } else if (action.type === "select_tab") setTab(action.tab as Tab);
        } catch (e) { errors.push(String(e)); }
      }
      return { applied: result.applied, errors };
    },
  });


  return <div className="settings-shell">
    <header className="settings-heading">
      <div className="settings-heading-main"><button className="settings-back" onClick={onBack}><ArrowLeft size={16}/> Voltar aos projetos</button><div className="eyebrow">AMBIENTE DO NOVA</div><h1>Configurações</h1><p>Gerencie os recursos locais, as vozes e os serviços de inteligência artificial.</p></div>
      <button className="settings-refresh" onClick={() => void (tab === "dependencies" ? refreshAll() : refresh())} title="Atualizar"><RefreshCw size={16}/></button>
    </header>

    <nav className="settings-tabs">
      <button className={tab === "voices" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("voices")}><AudioLines size={16}/> Biblioteca de vozes</button>
      <button className={tab === "dependencies" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("dependencies")}><Download size={16}/> Biblioteca de dependências</button>
      <button className={tab === "local-ai" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("local-ai")}><Brain size={16}/> IA local</button>
      <button className={tab === "hyperframes" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("hyperframes")}><WandSparkles size={16}/> HyperFrames</button>
      <button className={tab === "providers" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("providers")}><Cloud size={16}/> Provedores de API</button>
      <button className={tab === "ihub" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("ihub")}><GraduationCap size={16}/> Conexão iHub</button>
      <button className={tab === "updates" ? "settings-tab active" : "settings-tab"} onClick={() => setTab("updates")}><RefreshCw size={16}/> Atualizações</button>
    </nav>

    <AiEditPanel title="Configurações" hint="A IA ajusta voz padrão, cria voz por descrição e salva provedor (sem chave) em JSON. Chaves e dependências ficam na UI, de propósito." ai={settingsAi}/>
    {error && <div className="settings-alert error">{error}</div>}
    {notice && <div className="settings-alert success">{notice}</div>}

    {tab === "local-ai" && <LocalAiPanel />}
    {tab === "hyperframes" && <HyperframesPanel />}

    {tab === "updates" && <section className="settings-panel">
      <div className="settings-panel-head"><div><span className="eyebrow">NOVA GENERATOR</span><h2>Atualizações</h2><p>Versão instalada: <strong>{appVersion || "—"}</strong>. O Nova verifica ao abrir, a cada 20 minutos e ao focar a janela; se houver versão nova, baixa e instala sozinho (produção rodando adia a instalação). Falhas aparecem aqui e ficam registradas em appdata/updater.log.</p></div><button className="primary-button" onClick={() => window.dispatchEvent(new CustomEvent(CHECK_UPDATES_EVENT))} disabled={updaterStatus?.state === "checking" || updaterStatus?.state === "downloading" || updaterStatus?.state === "installing"}><RefreshCw size={15} className={updaterStatus?.state === "checking" ? "spin" : undefined}/>{updaterStatus?.state === "checking" ? "Verificando..." : "Verificar atualização"}</button></div>
      {updaterStatus?.state === "up-to-date" && <div className="settings-alert success">Nova já está na versão mais recente{updaterStatus.version ? ` (${updaterStatus.version})` : ""}.</div>}
      {updaterStatus?.state === "downloading" && <div className="settings-alert success">Atualização {updaterStatus.version} encontrada — baixando{updaterStatus.percent !== null ? ` (${updaterStatus.percent}%)` : "…"}.</div>}
      {updaterStatus?.state === "waiting" && <div className="settings-alert success">Atualização {updaterStatus.version} baixada — instala quando a produção terminar.</div>}
      {updaterStatus?.state === "installing" && <div className="settings-alert success">Instalando a atualização {updaterStatus.version} e reiniciando…</div>}
      {updaterStatus?.state === "error" && <div className="settings-alert error">Não foi possível verificar a atualização: {updaterStatus.message} <button className="text-action" onClick={() => window.dispatchEvent(new CustomEvent(CHECK_UPDATES_EVENT))}>Tentar de novo</button></div>}
    </section>}

    {tab === "dependencies" && <section className="settings-panel">
      <div className="settings-panel-head"><div><span className="eyebrow">RECURSOS DO SISTEMA</span><h2>Biblioteca de dependências</h2><p>Veja quanto cada modelo e recurso ocupa, delete o que não estiver usando e baixe de novo quando precisar. Projetos, vozes e áudios nunca são apagados aqui.</p></div><button className="primary-button" onClick={() => void synchronize()} disabled={busy || queueActive || busyItemId !== null}><RefreshCw size={15}/>{queueActive ? "Sincronizando..." : "Sincronizar dependências"}</button></div>

      <div className="dependency-summary">
        <div className="dependency-summary-stats">
          <div><span>Espaço ocupado pelas dependências</span><strong>{catalog ? formatBytes(catalog.totalBytes) : "—"}</strong></div>
          {catalog?.freeBytes != null && <div><span>Espaço livre no disco</span><strong>{formatBytes(catalog.freeBytes)}</strong></div>}
        </div>
        <div className="dependency-summary-actions">
          <button className="text-action" onClick={() => void refreshAll()} disabled={catalogLoading || actionsDisabled}><RefreshCw size={13} className={catalogLoading ? "spin" : undefined}/> Atualizar</button>
          <button className={freeSpaceOpen ? "text-action active" : "text-action"} onClick={() => setFreeSpaceOpen(open => !open)} disabled={!catalog}><HardDrive size={13}/> Liberar espaço</button>
        </div>
      </div>

      {freeSpaceOpen && catalog && <div className="free-space-panel">
        <div className="free-space-head"><strong>Candidatos a liberar espaço</strong><span>Até {formatBytes(freeSpaceTotal)} nos itens abaixo. Nada é deletado automaticamente: cada remoção pede a sua confirmação e tudo pode ser baixado de novo depois.</span></div>
        {freeSpaceCandidates.length ? <div className="free-space-list">{freeSpaceCandidates.map(item => <div className="free-space-row" key={item.id}>
          <div className="free-space-copy"><strong>{item.name}</strong><span>{/cache/i.test(`${item.id} ${item.name} ${item.category}`) ? "Cache · recriado automaticamente quando necessário" : item.diskUsageBytes >= 1024 ** 3 ? "Modelo grande · baixe de novo quando for usar" : item.category}</span></div>
          <span className="dependency-size">{formatBytes(item.diskUsageBytes)}</span>
          <button className="dependency-action danger" onClick={() => void deleteItem(item)} disabled={actionsDisabled}>{busyItemId === item.id ? <LoaderCircle size={13} className="spin"/> : <Trash2 size={13}/>} Deletar</button>
        </div>)}</div> : <p className="free-space-empty">Nenhum item deletável ocupando espaço no momento.</p>}
      </div>}

      {(queueActive || queue?.status === "interrupted" || (queue?.logs?.length ?? 0) > 0) && <div className="sync-progress"><div className="sync-progress-top"><strong>{queue?.current || "Preparando ambiente..."}</strong><span>{queue?.progress == null ? "—" : queue.progress + "%"}</span></div><div className="sync-progress-track"><i style={{width: queue?.progress == null ? "0%" : queue.progress + "%"}}/></div>{queueActive && queue?.activityState && <div className={"installer-activity " + queue.activityState}><span className="installer-activity-dot"/><span>{queue.activityState === "active" ? "Atividade detectada" : queue.activityState === "waiting" ? "Sem atualização recente · processo em execução há " + (queue.inactiveSeconds ?? 0) + "s" : queue.activityState === "possible_stall" ? "Nenhuma atividade detectada há " + (queue.inactiveSeconds ?? 0) + "s · possível travamento" : queue.activityState === "interrupted" ? "Aplicativo fechado durante a instalação · sincronize para retomar" : "Processo finalizado"}</span>{queue?.activitySource && <small>{queue.activitySource}</small>}</div>}{(queue?.downloadedBytes != null || queue?.speedBytesPerSecond != null) && <div className="installer-metrics"><span>{queue?.downloadedBytes != null ? formatBytes(queue.downloadedBytes) + " baixados" : ""}</span><span>{queue?.speedBytesPerSecond != null ? formatBytes(queue.speedBytesPerSecond) + "/s" : ""}</span></div>}{(queue?.logs?.length ?? 0) > 0 && <div className="installer-log" aria-live="polite">{queue?.logs?.map((entry, index) => <div className="installer-log-line" key={index + "-" + entry.channel}><span>{entry.channel === "stderr" ? "ERRO" : "LOG"}</span><code>{entry.message}</code></div>)}</div>}</div>}

      {catalogLoading && !catalog ? <div className="settings-empty"><LoaderCircle size={24} className="spin"/><strong>Medindo o espaço das dependências...</strong><span>Isso pode levar alguns segundos em discos com muitos arquivos.</span></div>
      : !catalog ? <div className="settings-empty"><HardDrive size={24}/><strong>Não foi possível carregar o catálogo</strong><span>Confira o erro acima e tente atualizar.</span><button className="text-action" onClick={() => void refreshAll()}><RefreshCw size={13}/> Tentar de novo</button></div>
      : catalog.items.length === 0 ? <div className="settings-empty"><HardDrive size={24}/><strong>Nenhuma dependência no catálogo</strong><span>Sincronize as dependências para preparar o ambiente do Nova.</span></div>
      : catalogGroups.map(([category, items]) => <div className="dependency-group" key={category}>
          <h3 className="dependency-group-title">{category}<span>{formatBytes(items.reduce((sum, item) => sum + item.diskUsageBytes, 0))}</span></h3>
          <div className="dependency-list">{items.map(item => <article className={"dependency-row" + (freeSpaceOpen && candidateIds.has(item.id) ? " candidate" : "")} key={item.id}>
            <div className="dependency-icon"><Settings2 size={17}/></div>
            <div className="dependency-copy">
              <strong>{item.name}{freeSpaceOpen && candidateIds.has(item.id) && <span className="candidate-badge">Candidato a liberar</span>}</strong>
              <span>{item.description}</span>
              {item.note && <span className="dependency-note">{item.note}</span>}
              {item.lastModifiedAt != null && <small>Última modificação: {new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(item.lastModifiedAt * 1000))}</small>}
            </div>
            <div className="dependency-side">
              <span className="dependency-size">{item.diskUsageBytes > 0 ? formatBytes(item.diskUsageBytes) : item.estimatedBytes != null ? `~${formatBytes(item.estimatedBytes)} de download` : "—"}{item.partial && item.estimatedBytes != null && item.diskUsageBytes > 0 ? <small> de ~{formatBytes(item.estimatedBytes)}</small> : null}</span>
              <span className={item.partial ? "resource-status partial" : item.installed ? "resource-status ready" : "resource-status pending"}>{item.partial ? "Parcial" : item.installed ? <><Check size={13}/> Instalado</> : "Não instalado"}</span>
            </div>
            <div className="dependency-actions">
              {item.downloadable && !item.installed && <button className="dependency-action" onClick={() => void installItem(item)} disabled={actionsDisabled}>{busyItemId === item.id ? <LoaderCircle size={13} className="spin"/> : <Download size={13}/>} {item.partial ? "Completar download" : "Baixar"}</button>}
              {item.deletable && item.diskUsageBytes > 0 && <button className="dependency-action danger" onClick={() => void deleteItem(item)} disabled={actionsDisabled}>{busyItemId === item.id ? <LoaderCircle size={13} className="spin"/> : <Trash2 size={13}/>} {item.partial ? "Limpar parcial" : "Deletar"}</button>}
            </div>
          </article>)}</div>
        </div>)}

      <div className="settings-footnote">Diretório de recursos: <code>{catalog?.root ?? snapshot?.root ?? "Detectando..."}</code></div>
    </section>}

    {tab === "voices" && <section className="settings-panel">
      <div className="settings-panel-head"><div><span className="eyebrow">SÍNTESE DE ÁUDIO</span><h2>Biblioteca de vozes</h2><p>Perfis preparados pelo Qwen3-TTS e disponibilizados aos módulos do Nova.</p></div><span className="settings-count">{voices.length} {voices.length === 1 ? "voz" : "vozes"}</span></div>
      <div className="voice-create"><div className="voice-create-head"><div><strong>Adicionar perfil de voz</strong><span>Crie uma voz por clonagem de áudio ou por descrição.</span></div><div className="voice-mode-tabs"><button className={voiceMode === "clone" ? "active" : ""} onClick={() => setVoiceMode("clone")}>Clonar voz</button><button className={voiceMode === "design" ? "active" : ""} onClick={() => setVoiceMode("design")}>Voice Design</button></div></div><div className="voice-create-fields"><label>Nome do perfil</label><input value={voiceName} onChange={e => setVoiceName(e.target.value)} placeholder="Ex.: Minha voz em inglês"/>{voiceMode === "clone" ? <><label>Áudio de referência (10 a 200 segundos)</label><input type="file" accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.wma,audio/*" onChange={e => setVoiceAudio(e.target.files?.[0] ?? null)}/><label>Transcrição exata do áudio</label><textarea rows={3} value={voiceReferenceText} onChange={e => setVoiceReferenceText(e.target.value)} placeholder="A transcrição aparecerá aqui. Revise e corrija o que for necessário."/><button type="button" className="voice-transcribe-button" onClick={() => void transcribeVoiceReference()} disabled={!voiceAudio || transcribingReference || busy}>{transcribingReference ? <><LoaderCircle size={14} className="spin"/> Transcrevendo...</> : <><AudioLines size={14}/> Transcrever áudio</>}</button></> : <><label>Descrição da voz</label><textarea rows={3} value={voiceInstruction} onChange={e => setVoiceInstruction(e.target.value)} placeholder="Descreva idioma, timbre, ritmo, idade vocal percebida e estilo de fala."/></>}</div><button className="primary-button voice-create-button" onClick={() => void createVoice()} disabled={busy || transcribingReference || !voiceName.trim()}><WandSparkles size={15}/>{busy ? "Preparando..." : "Preparar perfil"}</button></div>{voices.length ? <div className="voice-list">{voices.map(voice => <article className="voice-row" key={voice.id}><div className="voice-avatar"><Volume2 size={18}/></div><div className="voice-copy"><strong>{voice.name}</strong><span>{voice.model_id?.includes("VoiceDesign") ? "Voice Design" : "Clonagem de voz"}{voice.duration_seconds ? ` · ${Math.round(voice.duration_seconds)}s de referência` : ""}</span></div>{defaultVoice === voice.id ? <span className="default-voice"><Check size={13}/> Padrão</span> : <button className="text-action" onClick={() => void setDefaultVoice(voice.id)} disabled={busy}>Definir como padrão</button>}</article>)}</div> : <div className="settings-empty"><AudioLines size={24}/><strong>Nenhuma voz preparada</strong><span>Sincronize as dependências de áudio para preparar e adicionar perfis à biblioteca.</span></div>}
    </section>}

    {tab === "providers" && <section className="settings-panel">
      <div className="settings-panel-head"><div><span className="eyebrow">INTELIGÊNCIA ARTIFICIAL</span><h2>Provedores de API</h2><p>Configure endpoints, modelos e credenciais usados pelos módulos do Nova.</p></div><span className="settings-count">{snapshot?.providers.length ?? 0} configurados</span></div>
      <div className="provider-layout">
        <div className="provider-list">{(snapshot?.providers ?? []).map(provider => <article className="provider-row" key={provider.id}><div className="provider-logo"><Cloud size={17}/></div><div className="provider-copy"><strong>{provider.name}</strong><span>{provider.model}</span><small>{provider.endpoint}</small></div>{provider.authorized_apps.includes("nova-generator") ? <span className="default-voice"><ShieldCheck size={13}/> Autorizado</span> : <span className="resource-status pending">Não autorizado</span>}</article>)}{!snapshot?.providers.length && <div className="settings-empty compact">Nenhum provedor configurado.</div>}</div>
        <div className="provider-form">
          <div className="form-title"><KeyRound size={16}/> Configurar provedor</div>
          <label>Serviço</label><select value={providerId} onChange={e => selectProvider(e.target.value)}>{(snapshot?.providerCatalog.providers ?? []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          <label>Nome de exibição</label><input value={providerName} onChange={e => setProviderName(e.target.value)}/>
          <label>Endpoint</label><input value={endpoint} onChange={e => setEndpoint(e.target.value)}/>
          <label>Modelo</label><input list="provider-models" value={model} onChange={e => setModel(e.target.value)}/><datalist id="provider-models">{(selectedCatalog?.models ?? []).map(item => <option key={item} value={item}/>)}</datalist>
          <label>Chave de API</label><input type="password" autoComplete="off" placeholder="Cole sua chave de API" value={apiKey} onChange={e => setApiKey(e.target.value)}/>
          <button className="primary-button provider-save" onClick={() => void saveProvider()} disabled={busy || !providerName.trim() || !endpoint.trim() || !model.trim()}><Check size={15}/> Salvar e autorizar no Nova</button>
          {selectedCatalog?.keyUrl && <a href={selectedCatalog.keyUrl} target="_blank" rel="noreferrer">Obter chave de API <ChevronRight size={13}/></a>}
        </div>
      </div>
      <p className="settings-footnote">As chaves são armazenadas pelo gerenciador seguro do sistema operacional. Elas não são exibidas novamente nesta tela.</p>
    </section>}

    {tab === "ihub" && <section className="settings-panel">
      <div className="settings-panel-head"><div><span className="eyebrow">IHUB ENGLISH</span><h2>Conexão iHub</h2><p>Envie lições do Nova direto para o iHub como <strong>rascunho</strong>, com a didática completa (exceto speaker/shadowing, que continuam seus). Você valida e publica no admin do iHub — o Nova nunca publica.</p></div><span className="settings-count">{ihubConnected ? "Conectado" : "Não conectado"}</span></div>
      <div className="provider-layout">
        <div className="provider-list">
          <article className="provider-row"><div className="provider-logo"><GraduationCap size={17}/></div><div className="provider-copy"><strong>iHub English</strong><span>{ihubBaseUrl}</span><small>Token pessoal de admin · escopos lessons:import e lessons:didactics</small></div>{ihubConnected ? <span className="default-voice"><ShieldCheck size={13}/> Conectado</span> : <span className="resource-status pending">Não conectado</span>}</article>
          {ihubPing && <article className="provider-row"><div className="provider-logo"><Check size={17}/></div><div className="provider-copy"><strong>{ihubPing.user.name || "Usuário do iHub"}</strong><span>{ihubPing.user.email}</span><small>Escopos: {ihubPing.scopes.length ? ihubPing.scopes.join(", ") : "nenhum informado"}</small></div><span className="default-voice"><Check size={13}/> Ping OK</span></article>}
          <p className="settings-footnote">Como conectar: no admin do iHub, gere um token pessoal com os escopos <code>lessons:import</code> e <code>lessons:didactics</code>, cole aqui e salve. O token fica no cofre do Windows (Credential Manager), nunca em arquivo, log ou estado do modo IA — e não é exibido de novo. Sem conexão, o envio avisa para conectar aqui.</p>
        </div>
        <div className="provider-form">
          <div className="form-title"><KeyRound size={16}/> Token pessoal do iHub</div>
          <label>URL base</label><input value={ihubBaseUrl} onChange={e => setIhubBaseUrl(e.target.value)} placeholder={IHUB_DEFAULT_BASE_URL} autoComplete="off"/>
          <label>Token (ihub_pat_…)</label><input type="password" autoComplete="off" placeholder={ihubConnected ? "Token salvo no cofre — cole outro para trocar" : "Cole o token gerado no admin do iHub"} value={ihubToken} onChange={e => setIhubToken(e.target.value)}/>
          <button className="primary-button provider-save" onClick={() => void saveIhub()} disabled={ihubBusy || !ihubBaseUrl.trim()}>{ihubBusy ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} Salvar conexão</button>
          <button className="text-action" onClick={() => void testIhub()} disabled={ihubBusy || !ihubBaseUrl.trim()}>Testar conexão</button>
          {ihubConnected && <button className="text-action" onClick={() => void disconnectIhub()} disabled={ihubBusy}>Desconectar</button>}
        </div>
      </div>
      <p className="settings-footnote">A URL precisa ser HTTPS (http só para localhost, em desenvolvimento). Testar com um token colado valida sem salvar e limpa o campo; para guardar, salve primeiro e depois teste a conexão salva. Duplicata é bloqueada pelo iHub: se a lição já existir, nada é reenviado.</p>
    </section>}
  </div>;
}
