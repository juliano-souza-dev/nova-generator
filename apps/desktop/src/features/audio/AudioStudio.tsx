// Audio Studio — interface inspirada no Voicebox (https://github.com/jamiepine/voicebox,
// MIT License): barra lateral de navegação, caixa de geração flutuante sobre o
// histórico, grade de vozes com inspetor, catálogo de modelos com download
// opt-in e configurações de geração. Layout e fluxos adaptados ao Nova
// Generator, mantendo a paleta e os motores existentes. Ver THIRD_PARTY_NOTICES.md.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft, AudioLines, Box, Check, ChevronRight, CircleCheck, CircleX, Download,
  History, LoaderCircle, Mic2, Play, Plus, RefreshCw, RotateCcw, Search, Settings,
  SlidersHorizontal, Sparkles, Star, Trash2, Volume2, WandSparkles, X,
} from "lucide-react";
import { runTrackedTask } from "../tasks/TaskCenter";
import { formatBytes } from "../../format";
import AiEditPanel, { useAiEdit } from "../ai-edit/AiEditPanel";
import { applyVoiceOps, type VoiceSegment } from "../ai-edit/ops-domains";
import { deleteDependency, installDependency, listDependencyCatalog, type DependencyCatalog } from "../../dependencies";
import "./AudioStudio.css";

type Voice = { id: string; name: string; duration_seconds?: number; model_id?: string };
type Queue = { status?: string; taskTitle?: string; progress?: number | null; current?: string; logs?: Array<{ channel?: string; message?: string }> };
type SavedAudio = { id: string; title: string; voice_id: string; voice_name: string; model_id: string; language: string; accent_instruction: string; text: string; path: string; created_at: number; size_bytes: number };
type Snapshot = { voices: { default_voice_id?: string | null; voices?: Voice[] }; queue: Queue };
type TadaStatus = { installed: boolean; runtimeReady: boolean; modelReady: boolean; codecReady: boolean; tokenizerReady: boolean; diskUsageBytes: number };
type ExtraEngineStatus = { engineId: string; installed: boolean; runtimeReady: boolean; modelReady: boolean; diskUsageBytes: number };
type Tab = "generate" | "voices" | "models" | "settings";
type EngineId = "qwen-base" | "qwen-design" | "kokoro-82m" | "chatterbox-pt-br" | "tada-3b-ml";

const kokoroPresets = [
  { id: "pf_dora", label: "Dora · pt-BR feminina" },
  { id: "pm_alex", label: "Alex · pt-BR masculina" },
  { id: "pm_santa", label: "Santa · pt-BR masculina" },
  { id: "af_heart", label: "Heart · inglês americano feminina" },
  { id: "af_bella", label: "Bella · inglês americano feminina" },
  { id: "af_nicole", label: "Nicole · inglês americano feminina" },
  { id: "af_sarah", label: "Sarah · inglês americano feminina" },
  { id: "am_adam", label: "Adam · inglês americano masculina" },
  { id: "am_michael", label: "Michael · inglês americano masculina" },
  { id: "am_onyx", label: "Onyx · inglês americano masculina" },
  { id: "bf_emma", label: "Emma · inglês britânico feminina" },
  { id: "bf_isabella", label: "Isabella · inglês britânico feminina" },
  { id: "bm_george", label: "George · inglês britânico masculina" },
  { id: "bm_lewis", label: "Lewis · inglês britânico masculina" },
];

function engineLabel(modelId?: string) {
  if (!modelId) return "Qwen3-TTS Base";
  if (modelId.includes("VoiceDesign")) return "Qwen VoiceDesign";
  if (modelId.includes("tada-3b-ml")) return "TADA 3B Multilingual";
  if (modelId.includes("Kokoro-82M")) return "Kokoro-82M";
  if (modelId.includes("Chatterbox")) return "Chatterbox pt-BR";
  return "Qwen3-TTS Base";
}

function engineIdOf(modelId?: string): EngineId {
  if (modelId?.includes("VoiceDesign")) return "qwen-design";
  if (modelId?.includes("tada-3b-ml")) return "tada-3b-ml";
  if (modelId?.includes("Kokoro-82M")) return "kokoro-82m";
  if (modelId?.includes("Chatterbox")) return "chatterbox-pt-br";
  return "qwen-base";
}

const languages = ["Auto", "English", "Portuguese", "Spanish", "French", "German", "Italian", "Japanese", "Korean", "Chinese", "Russian"];
const languageLabel = (item: string) => item === "Auto" ? "Automático" : item;

type EngineCatalogEntry = {
  id: EngineId;
  // Id correspondente no catálogo de dependências do backend.
  dependencyId: string;
  section: string;
  name: string;
  repo: string;
  licence: string;
  commercial: boolean;
  description: string;
  details: string[];
  downloadLabel: string;
};

// Catálogo de modelos no padrão do Voicebox: seções por capacidade, status,
// tamanho, licença e download opt-in com progresso.
const engineCatalog: EngineCatalogEntry[] = [
  {
    id: "qwen-base", dependencyId: "qwen3-tts-base-clone", section: "Clonagem de voz", name: "Qwen3-TTS 1.7B Base",
    repo: "Qwen/Qwen3-TTS-12Hz-1.7B-Base", licence: "Apache-2.0", commercial: true,
    description: "Motor principal de clonagem a partir de áudio de referência, com guia automática de sotaque.",
    details: ["Referência limpa de 15 a 30 segundos no idioma-alvo rende o melhor sotaque.", "Pode ser removido para liberar espaço e baixado de novo quando precisar; o runtime compartilhado do Qwen é um item separado em Configurações → Biblioteca de dependências."],
    downloadLabel: "Motor principal",
  },
  {
    id: "chatterbox-pt-br", dependencyId: "chatterbox-pt-br", section: "Clonagem de voz", name: "Chatterbox Multilingual pt-BR",
    repo: "ResembleAI/Chatterbox-Multilingual-pt-br", licence: "MIT", commercial: true,
    description: "Clonagem zero-shot com finetune dedicado ao português brasileiro.",
    details: ["Referência no mesmo idioma do texto de saída rende o melhor sotaque.", "Ao clonar entre idiomas, o Nova reduz a transferência de sotaque da referência.", "Em CPU a geração é mais lenta; GPU é detectada automaticamente quando presente."],
    downloadLabel: "Download opcional",
  },
  {
    id: "tada-3b-ml", dependencyId: "tada-3b-ml", section: "Clonagem de voz", name: "TADA 3B Multilingual",
    repo: "HumeAI/tada-3b-ml", licence: "Llama 3.2 Community", commercial: false,
    description: "Clonagem multilíngue de longa duração a partir de referência de áudio.",
    details: ["Reserve cerca de 9 GB para os modelos, além das dependências Python.", "Execução em CPU FP32 exige aproximadamente 20 GB de RAM livre.", "O download pode exigir login no Hugging Face e aceite dos termos do modelo.", "Runtime isolado: ao terminar, o processo é encerrado e a RAM é liberada."],
    downloadLabel: "~9 GB · opcional",
  },
  {
    id: "qwen-design", dependencyId: "qwen3-tts-voice-design", section: "Design de voz", name: "Qwen3-TTS VoiceDesign",
    repo: "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign", licence: "Apache-2.0", commercial: true,
    description: "Cria uma voz a partir de uma descrição em texto, sem áudio de referência.",
    details: ["Descreva idade, timbre, sotaque e interpretação para melhores resultados.", "Pode ser removido para liberar espaço e baixado de novo quando precisar; o runtime compartilhado do Qwen é um item separado em Configurações → Biblioteca de dependências."],
    downloadLabel: "Motor principal",
  },
  {
    id: "kokoro-82m", dependencyId: "kokoro-82m", section: "Vozes prontas", name: "Kokoro-82M",
    repo: "hexgrad/Kokoro-82M", licence: "Apache-2.0", commercial: true,
    description: "Vozes prontas leves com pronúncia consistente: pt-BR nativo (Dora, Alex, Santa) e inglês americano/britânico.",
    details: ["Roda rápido em CPU e 100% offline depois do download.", "Ideal para narração de aulas: sotaque estável em português e inglês."],
    downloadLabel: "~340 MB · opcional",
  },
];

const SETTINGS_KEY = "nova-audio-studio-settings";
const FAVORITES_KEY = "nova-audio-studio-favorites";

type StudioSettings = { language: string; seed: string; accentGuidance: boolean; cloneConditioning: "full_prompt" | "speaker_only"; autoPlay: boolean };
const defaultSettings: StudioSettings = { language: "Portuguese", seed: "42", accentGuidance: true, cloneConditioning: "full_prompt", autoPlay: true };

function loadSettings(): StudioSettings {
  try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") }; }
  catch { return defaultSettings; }
}
function loadFavorites(): string[] {
  try { const parsed = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]"); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

export default function AudioStudio({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("generate");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [tadaStatus, setTadaStatus] = useState<TadaStatus | null>(null);
  const [kokoroStatus, setKokoroStatus] = useState<ExtraEngineStatus | null>(null);
  const [chatterboxStatus, setChatterboxStatus] = useState<ExtraEngineStatus | null>(null);
  const [dependencyCatalog, setDependencyCatalog] = useState<DependencyCatalog | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [installingEngine, setInstallingEngine] = useState<EngineId | null>(null);
  const [engineDetail, setEngineDetail] = useState<EngineCatalogEntry | null>(null);
  const [kokoroPreset, setKokoroPreset] = useState("pf_dora");
  const [cloneEngine, setCloneEngine] = useState<"qwen3-tts-base" | "tada-3b-ml" | "chatterbox-pt-br">("qwen3-tts-base");
  const [referenceLanguage, setReferenceLanguage] = useState("pt");
  const [audioLibrary, setAudioLibrary] = useState<SavedAudio[]>([]);
  const [favorites, setFavorites] = useState<string[]>(loadFavorites);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [voiceSearch, setVoiceSearch] = useState("");
  const [voiceFilter, setVoiceFilter] = useState<"all" | EngineId>("all");
  const [audioTitle, setAudioTitle] = useState("");
  const [mode, setMode] = useState<"design" | "clone" | "preset">("design");
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [audio, setAudio] = useState<File | null>(null);
  const [referenceText, setReferenceText] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState("");
  const [settings, setSettings] = useState<StudioSettings>(loadSettings);
  const [language, setLanguage] = useState(settings.language);
  const [accentInstruction, setAccentInstruction] = useState("");
  const [cloneConditioning, setCloneConditioning] = useState(settings.cloneConditioning);
  const [accentGuidance, setAccentGuidance] = useState(settings.accentGuidance);
  const [seed, setSeed] = useState(settings.seed);
  const [segments, setSegments] = useState<VoiceSegment[]>(() => {
    try { const v = JSON.parse(localStorage.getItem("nova-voice-segments") ?? "[]"); return Array.isArray(v) ? v : []; }
    catch { return []; }
  });
  useEffect(() => { localStorage.setItem("nova-voice-segments", JSON.stringify(segments)); }, [segments]);
  const [sampleText, setSampleText] = useState("Olá! É um prazer conhecer você. Sobre o que você gostaria de conversar hoje?");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewPath, setPreviewPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const previewRef = useRef<HTMLAudioElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [data, tada, kokoro, chatterbox, catalog] = await Promise.all([
        invoke<Snapshot>("get_nova_settings"),
        invoke<TadaStatus>("get_nova_tada_status"),
        invoke<ExtraEngineStatus>("get_nova_extra_engine_status", { engineId: "kokoro-82m" }),
        invoke<ExtraEngineStatus>("get_nova_extra_engine_status", { engineId: "chatterbox-pt-br" }),
        // Catálogo é complementar aqui (tamanhos do Qwen): se falhar, o
        // estúdio continua funcionando com os status dos demais motores.
        listDependencyCatalog().catch(() => null),
      ]);
      setSnapshot(data);
      setTadaStatus(tada);
      setKokoroStatus(kokoro);
      setChatterboxStatus(chatterbox);
      setDependencyCatalog(catalog);
      const savedAudio = await invoke<SavedAudio[]>("list_nova_audio_library");
      setAudioLibrary(savedAudio);
      const available = data.voices.voices ?? [];
      setSelectedVoice(current => available.some(v => v.id === current) ? current : data.voices.default_voice_id && available.some(v => v.id === data.voices.default_voice_id) ? data.voices.default_voice_id : available[0]?.id ?? "");
    } catch (e) { setError(String(e)); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Fila de geração no padrão do Voicebox: chip de status com polling enquanto
  // há trabalho ativo no Central Processing.
  const queueJsonRef = useRef("");
  const applyQueue = useCallback((status: Queue) => {
    // Evita setState (e re-render do estúdio inteiro) quando nada mudou.
    const json = JSON.stringify(status);
    if (json === queueJsonRef.current) return;
    queueJsonRef.current = json;
    setQueue(status);
  }, []);
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    async function poll() {
      if (cancelled) return;
      if (document.hidden) { timer = window.setTimeout(poll, 5000); return; }
      let delay = busy ? 1200 : 8000;
      try {
        const status = await invoke<Queue>("nova_dependency_queue_status");
        if (!cancelled) {
          applyQueue(status);
          const active = ["queued", "installing", "running", "cancelling"].includes(status.status ?? "");
          delay = busy || active ? 1200 : 8000;
        }
      } catch { /* fila indisponível fora do Tauri */ }
      if (!cancelled) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [busy, applyQueue]);

  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }, [settings]);
  useEffect(() => { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); }, [favorites]);
  useEffect(() => {
    if (previewPath && settings.autoPlay) void previewRef.current?.play().catch(() => undefined);
  }, [previewPath, settings.autoPlay]);

  async function waitForAudioQueue(report: (message: string, progress?: number | null, log?: string) => void, expectedTitle?: string) {
    let previousLogCount = 0;
    let waitingForStart = 0;
    while (true) {
      const queueStatus = await invoke<Queue>("nova_dependency_queue_status");
      applyQueue(queueStatus);
      if (expectedTitle && queueStatus.taskTitle !== expectedTitle) {
        const state = queueStatus.status ?? "idle";
        if (["installing", "queued", "running", "cancelling"].includes(state)) {
          throw new Error("Outro processamento está ativo no Central Processing.");
        }
        waitingForStart += 1;
        if (waitingForStart > 10) throw new Error("O processamento não foi iniciado no Central Processing.");
        await new Promise(resolve => window.setTimeout(resolve, 200));
        continue;
      }
      waitingForStart = 0;
      const logs = queueStatus.logs ?? [];
      for (const entry of logs.slice(previousLogCount)) {
        if (entry.message?.trim()) report(queueStatus.current || "Processando áudio...", queueStatus.progress ?? null, `${entry.channel === "stderr" ? "ERRO" : "LOG"}: ${entry.message.trim()}`);
      }
      previousLogCount = logs.length;
      const status = queueStatus.status ?? "idle";
      report(queueStatus.current || "Processando áudio...", queueStatus.progress ?? null);
      if (status === "completed") return;
      if (["error", "failed", "cancelled", "interrupted"].includes(status)) {
        throw new Error(logs.slice(-6).map(entry => entry.message).filter(Boolean).join("\n") || queueStatus.current || "O processamento de áudio não foi concluído.");
      }
      await new Promise(resolve => window.setTimeout(resolve, 900));
    }
  }

  async function fileToBase64(file: File) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(new Error("Não foi possível ler o arquivo de áudio."));
      reader.readAsDataURL(file);
    });
  }

  async function handleReferenceAudioChange(file: File | null) {
    setAudio(file);
    setReferenceText("");
    setError("");
    setNotice("");
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      setAudio(null);
      setError("O áudio excede o limite de 100 MB.");
      return;
    }
    setTranscribing(true);
    setNotice("Transcrevendo o áudio localmente. Na primeira utilização, o mecanismo de reconhecimento pode precisar ser preparado.");
    try {
      const transcript = await runTrackedTask("transcription", "Transcrever áudio de referência vocal", async report => {
        const audioBase64 = await fileToBase64(file);
        const [transcript] = await Promise.all([
          invoke<string>("nova_transcribe_voice_reference", { audioBase64, filename: file.name }),
          waitForAudioQueue(report, "Transcrever áudio de referência vocal"),
        ]);
        return transcript;
      });
      if (!transcript.trim()) throw new Error("Não foi possível identificar fala no áudio.");
      setReferenceText(transcript.trim());
      setNotice("Transcrição concluída. Revise o texto antes de criar o perfil de voz.");
    } catch (e) {
      setError(`Não foi possível transcrever o áudio: ${String(e)}`);
      setNotice("");
    } finally {
      setTranscribing(false);
    }
  }

  // --- Gerenciamento de motores (download opt-in, status, remoção) ---
  // TADA/Kokoro/Chatterbox usam os comandos próprios (modelo + ambiente
  // Python isolado); Qwen Base/VoiceDesign usam o catálogo de dependências,
  // que mede o tamanho real e permite baixar/remover cada modelo. O runtime
  // compartilhado do Qwen (qwen-clone-runtime) é um item separado do
  // catálogo e não é removido junto com o modelo.
  type EngineStatus = { installed: boolean; partial: boolean; diskUsageBytes: number; estimatedBytes: number | null; downloadable: boolean; deletable: boolean; known: boolean };
  function engineStatus(id: EngineId): EngineStatus {
    if (id === "tada-3b-ml") return { installed: !!tadaStatus?.installed, partial: !tadaStatus?.installed && (tadaStatus?.diskUsageBytes ?? 0) > 0, diskUsageBytes: tadaStatus?.diskUsageBytes ?? 0, estimatedBytes: null, downloadable: true, deletable: true, known: tadaStatus !== null };
    if (id === "kokoro-82m") return { installed: !!kokoroStatus?.installed, partial: !kokoroStatus?.installed && (kokoroStatus?.diskUsageBytes ?? 0) > 0, diskUsageBytes: kokoroStatus?.diskUsageBytes ?? 0, estimatedBytes: null, downloadable: true, deletable: true, known: kokoroStatus !== null };
    if (id === "chatterbox-pt-br") return { installed: !!chatterboxStatus?.installed, partial: !chatterboxStatus?.installed && (chatterboxStatus?.diskUsageBytes ?? 0) > 0, diskUsageBytes: chatterboxStatus?.diskUsageBytes ?? 0, estimatedBytes: null, downloadable: true, deletable: true, known: chatterboxStatus !== null };
    const entry = engineCatalog.find(item => item.id === id);
    const catalogItem = dependencyCatalog?.items.find(item => item.id === entry?.dependencyId);
    if (!catalogItem) return { installed: false, partial: false, diskUsageBytes: 0, estimatedBytes: null, downloadable: true, deletable: false, known: false };
    return { installed: catalogItem.installed, partial: catalogItem.partial, diskUsageBytes: catalogItem.diskUsageBytes, estimatedBytes: catalogItem.estimatedBytes, downloadable: catalogItem.downloadable, deletable: catalogItem.deletable, known: true };
  }

  const isQwenEngine = (id: EngineId) => id === "qwen-base" || id === "qwen-design";

  // Espera a fila terminar sem exigir um título específico (o título da
  // tarefa do catálogo é definido pelo backend).
  async function waitForQueueIdle(report: (message: string, progress?: number | null, log?: string) => void) {
    let previousLogCount = 0;
    while (true) {
      const queueStatus = await invoke<Queue>("nova_dependency_queue_status");
      applyQueue(queueStatus);
      const logs = queueStatus.logs ?? [];
      for (const entry of logs.slice(previousLogCount)) {
        if (entry.message?.trim()) report(queueStatus.current || "Baixando modelo...", queueStatus.progress ?? null, `${entry.channel === "stderr" ? "ERRO" : "LOG"}: ${entry.message.trim()}`);
      }
      previousLogCount = logs.length;
      const status = queueStatus.status ?? "idle";
      if (!["installing", "queued", "running", "cancelling"].includes(status)) {
        if (["error", "failed", "cancelled", "interrupted"].includes(status)) {
          throw new Error(logs.slice(-6).map(entry => entry.message).filter(Boolean).join("\n") || queueStatus.current || "O download não foi concluído.");
        }
        return;
      }
      report(queueStatus.current || "Baixando modelo...", queueStatus.progress ?? null);
      await new Promise(resolve => window.setTimeout(resolve, 900));
    }
  }

  async function installEngine(entry: EngineCatalogEntry) {
    if (busy) return;
    const status = engineStatus(entry.id);
    const sizeNote = entry.id === "tada-3b-ml"
      ? "cerca de 9 GB de modelos, além das dependências Python"
      : entry.id === "kokoro-82m"
        ? "cerca de 340 MB de modelo, além das dependências Python"
        : isQwenEngine(entry.id)
          ? status.estimatedBytes != null ? `aproximadamente ${formatBytes(status.estimatedBytes)} de modelo` : "o modelo Qwen"
          : "o modelo pt-BR e as dependências Python (PyTorch CPU)";
    const runtimeNote = isQwenEngine(entry.id) ? " Se o runtime compartilhado do Qwen ainda não estiver instalado, ele também será preparado." : "";
    if (!window.confirm(`O ${entry.name} baixa ${sizeNote}. O download é local, opcional e pode ser retomado se for interrompido.${runtimeNote} Deseja continuar?`)) return;
    setBusy(true); setError(""); setNotice(""); setInstallingEngine(entry.id);
    const title = entry.id === "tada-3b-ml" ? "Instalar TADA 3B Multilingual" : `Instalar ${entry.name.split(" Multilingual")[0]}`;
    try {
      await runTrackedTask("voice", title, async report => {
        if (isQwenEngine(entry.id)) {
          // O comando pode bloquear até o fim ou só enfileirar; nos dois
          // casos a fila é acompanhada até ficar ociosa.
          let settled = false;
          const install = installDependency(entry.dependencyId).finally(() => { settled = true; });
          void install.catch(() => undefined); // o erro é tratado no await abaixo
          while (!settled) {
            const queueStatus = await invoke<Queue>("nova_dependency_queue_status").catch(() => null);
            if (queueStatus && !settled) {
              applyQueue(queueStatus);
              report(queueStatus.current || `Baixando ${entry.name}...`, queueStatus.progress ?? null);
            }
            if (!settled) await new Promise(resolve => window.setTimeout(resolve, 900));
          }
          await install;
          await waitForQueueIdle(report);
        } else {
          const install = entry.id === "tada-3b-ml"
            ? invoke<TadaStatus>("install_nova_tada")
            : invoke<ExtraEngineStatus>("install_nova_extra_engine", { engineId: entry.id });
          await Promise.all([install, waitForAudioQueue(report, title)]);
        }
      });
      await refresh();
      setNotice(`${entry.name} instalado e validado. Os demais motores continuam disponíveis.`);
    } catch (e) { setError(String(e)); await refresh(); }
    finally { setBusy(false); setInstallingEngine(null); }
  }

  async function uninstallEngine(entry: EngineCatalogEntry) {
    if (busy) return;
    const status = engineStatus(entry.id);
    const sizeNote = status.diskUsageBytes > 0 ? ` e liberar aproximadamente ${formatBytes(status.diskUsageBytes)}` : "";
    const runtimeNote = isQwenEngine(entry.id)
      ? "\n\nSomente o modelo é removido: o runtime compartilhado do Qwen continua instalado (ele também pode ser removido em Configurações → Biblioteca de dependências)."
      : " e seu ambiente Python";
    if (!window.confirm(`Remover o ${entry.name}${isQwenEngine(entry.id) ? "" : runtimeNote}${sizeNote}? Os perfis de voz, áudios e projetos serão preservados e você pode baixar de novo quando precisar.${isQwenEngine(entry.id) ? runtimeNote : ""}`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (isQwenEngine(entry.id)) {
        const result = await deleteDependency(entry.dependencyId);
        await refresh();
        setNotice(`${entry.name} removido. ${formatBytes(result.freedBytes)} liberados; perfis, áudios e projetos foram preservados.`);
      } else {
        if (entry.id === "tada-3b-ml") await invoke("uninstall_nova_tada");
        else await invoke("uninstall_nova_extra_engine", { engineId: entry.id });
        await refresh();
        setNotice(`Recursos exclusivos do ${entry.name} removidos. Seus perfis e projetos foram preservados.`);
      }
    } catch (e) { setError(String(e)); await refresh(); }
    finally { setBusy(false); }
  }

  async function createVoice() {
    if (!name.trim() || busy || preparing || transcribing) return;
    setBusy(true); setError(""); setNotice("");
    setPreparing(true);
    try {
      await runTrackedTask("voice", mode === "design" ? "Criar perfil Voice Design" : mode === "preset" ? "Criar voz pronta Kokoro" : "Clonar perfil de voz", async report => {
        let created: Voice;
        if (mode === "preset") {
          if (!kokoroStatus?.installed) throw new Error("Instale o Kokoro-82M na aba Modelos antes de criar uma voz pronta.");
          report("Salvando a voz pronta Kokoro na biblioteca...");
          created = await invoke<Voice>("create_nova_kokoro_voice_profile", { name: name.trim(), presetVoice: kokoroPreset });
        } else if (mode === "design") {
          if (engineStatus("qwen-design").known && !engineStatus("qwen-design").installed) throw new Error("Baixe o Qwen3-TTS VoiceDesign na aba Modelos antes de criar uma voz por descrição.");
          if (instruction.trim().length < 10) throw new Error("Descreva a voz com pelo menos 10 caracteres.");
          report("Criando perfil Voice Design e salvando na biblioteca...");
          created = await invoke<Voice>("create_nova_voice_design_profile", { name: name.trim(), instruct: instruction.trim() });
        } else {
          if (!audio) throw new Error("Selecione um áudio de referência.");
          if (!referenceText.trim()) throw new Error("A transcrição do áudio está vazia. Selecione novamente o arquivo de referência.");
          if (audio.size > 100 * 1024 * 1024) throw new Error("O áudio excede o limite de 100 MB.");
          report("Preparando a clonagem e salvando o perfil na biblioteca...");
          if (cloneEngine === "qwen3-tts-base" && engineStatus("qwen-base").known && !engineStatus("qwen-base").installed) throw new Error("Baixe o Qwen3-TTS Base na aba Modelos antes de clonar uma voz com esse motor.");
          const audioBase64 = await fileToBase64(audio);
          if (cloneEngine === "tada-3b-ml") {
            if (!tadaStatus?.installed) throw new Error("Instale o TADA 3B na aba Modelos antes de criar um perfil com esse motor.");
            created = await invoke<Voice>("create_nova_tada_voice_profile", {
              name: name.trim(), filename: audio.name, audioBase64,
              referenceText: referenceText.trim(), referenceLanguage,
            });
          } else if (cloneEngine === "chatterbox-pt-br") {
            if (!chatterboxStatus?.installed) throw new Error("Instale o Chatterbox pt-BR na aba Modelos antes de criar um perfil com esse motor.");
            created = await invoke<Voice>("create_nova_chatterbox_voice_profile", {
              name: name.trim(), filename: audio.name, audioBase64,
              referenceText: referenceText.trim(), referenceLanguage,
            });
          } else {
            created = await invoke<Voice>("create_nova_voice_profile", {
              name: name.trim(), filename: audio.name, audioBase64,
              referenceText: referenceText.trim(), referenceLanguage,
            });
          }
        }
        if (!created?.id || !created?.name) throw new Error("A operação terminou, mas o backend não confirmou o perfil salvo.");
        report("Perfil salvo. Atualizando a biblioteca...", 95);
        await refresh();
        setSelectedVoice(created.id);
      });
      setNotice("Perfil de voz criado e disponível na biblioteca.");
      setName(""); setInstruction(""); setReferenceText(""); setAudio(null);
    } catch (e) { setError(String(e)); }
    finally { setPreparing(false); setBusy(false); }
  }

  async function generate(overrides?: { voiceId?: string; text?: string; language?: string; seed?: string; title?: string }) {
    const voiceId = overrides?.voiceId ?? selectedVoice;
    const text = (overrides?.text ?? sampleText).trim();
    if (!voiceId || !text || busy) return;
    setBusy(true); setError(""); setNotice(""); setPreviewPath("");
    try {
      const path = await runTrackedTask("voice", "Gerar prévia de voz", async report => {
        report("Sintetizando áudio localmente...");
        const seedValue = overrides?.seed ?? seed;
        const output = await invoke<string>("preview_nova_voice", {
          voiceId,
          title: (overrides?.title ?? audioTitle).trim(),
          text,
          language: overrides?.language ?? language,
          accentInstruction: accentInstruction.trim(),
          cloneConditioning,
          seed: seedValue.trim() === "" ? null : Number(seedValue),
          accentGuidance,
        });
        report("Áudio sintetizado e salvo.", 100);
        return output;
      });
      setPreviewPath(convertFileSrc(path));
      if (!overrides) setAudioTitle("");
      await refresh();
      setNotice("Áudio salvo permanentemente no histórico.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  // "Take" no padrão do Voicebox: regenera o mesmo texto/voz com seed nova.
  async function newTake(item: SavedAudio) {
    const takeSeed = String(Math.floor(Math.random() * 1_000_000));
    setSelectedVoice(item.voice_id);
    setSampleText(item.text);
    setLanguage(item.language || "Auto");
    setSeed(takeSeed);
    setTab("generate");
    await generate({ voiceId: item.voice_id, text: item.text, language: item.language || "Auto", seed: takeSeed, title: `${item.title} · take` });
  }

  async function renameAudio(item: SavedAudio) {
    const title = window.prompt("Novo nome para o áudio:", item.title);
    if (title === null || !title.trim()) return;
    try { await invoke("rename_nova_audio", { id: item.id, title: title.trim() }); await refresh(); setNotice("Áudio renomeado."); }
    catch (e) { setError(String(e)); }
  }

  async function deleteAudio(item: SavedAudio) {
    if (!window.confirm(`Excluir definitivamente "${item.title}"? O perfil de voz será preservado.`)) return;
    try { await invoke("delete_nova_audio", { id: item.id }); await refresh(); setNotice("Arquivo removido do histórico."); }
    catch (e) { setError(String(e)); }
  }

  function toggleFavorite(id: string) {
    setFavorites(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  }

  async function setDefault(id: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("set_nova_default_voice", { voiceId: id });
      await refresh();
      setNotice("Voz padrão atualizada.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  const voices = snapshot?.voices.voices ?? [];
  const defaultVoice = snapshot?.voices.default_voice_id ?? "";
  const selectedVoiceProfile = voices.find(voice => voice.id === selectedVoice);
  const selectedEngine = engineIdOf(selectedVoiceProfile?.model_id);
  const queueActive = ["installing", "queued", "running", "cancelling"].includes(queue?.status ?? "");
  // Soma dos cinco modelos exibidos na aba Modelos, incluindo o Qwen medido
  // pelo catálogo (o runtime compartilhado do Qwen fica fora: é item
  // separado, gerenciado em Configurações → Biblioteca de dependências).
  const totalDisk = engineCatalog.reduce((sum, entry) => sum + engineStatus(entry.id).diskUsageBytes, 0);

  useEffect(() => {
    if (selectedVoiceProfile?.model_id?.includes("tada-3b-ml") && language !== "Auto") setLanguage("Auto");
  }, [selectedVoiceProfile?.model_id, language]);

  const visibleHistory = useMemo(() => audioLibrary.filter(item => {
    if (onlyFavorites && !favorites.includes(item.id)) return false;
    const query = historySearch.trim().toLowerCase();
    return !query || item.title.toLowerCase().includes(query) || item.text.toLowerCase().includes(query) || item.voice_name.toLowerCase().includes(query);
  }), [audioLibrary, favorites, onlyFavorites, historySearch]);

  const visibleVoices = useMemo(() => voices.filter(voice => {
    if (voiceFilter !== "all" && engineIdOf(voice.model_id) !== voiceFilter) return false;
    const query = voiceSearch.trim().toLowerCase();
    return !query || voice.name.toLowerCase().includes(query) || engineLabel(voice.model_id).toLowerCase().includes(query);
  }), [voices, voiceFilter, voiceSearch]);

  const modelSections = useMemo(() => {
    const sections = new Map<string, EngineCatalogEntry[]>();
    for (const entry of engineCatalog) sections.set(entry.section, [...(sections.get(entry.section) ?? []), entry]);
    return [...sections.entries()];
  }, []);

  function formatAudioDate(timestamp: number) {
    return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(timestamp * 1000));
  }

  const navItems: Array<{ id: Tab; label: string; icon: typeof Volume2; badge?: number }> = [
    { id: "generate", label: "Gerar", icon: Volume2 },
    { id: "voices", label: "Vozes", icon: Mic2, badge: voices.length },
    { id: "models", label: "Modelos", icon: Box },
    { id: "settings", label: "Configurações", icon: Settings },
  ];

  // Modo "Editar como IA" (contexto voice): segmentos, parâmetros, voz, gerar.
  const voiceAi = useAiEdit({
    context: "voice",
    state: { version: "1.0", context: "voice", segments,
      params: { text: sampleText, title: audioTitle, voiceId: selectedVoice, language, seed,
        accentInstruction, cloneConditioning, accentGuidance },
      voices: voices.map(v => ({ id: v.id, name: v.name, modelId: v.model_id ?? null })),
      defaultVoiceId: defaultVoice || null, favorites,
      library: audioLibrary.map(a => ({ id: a.id, title: a.title, voiceName: a.voice_name })) },
    onOps: async content => {
      const result = applyVoiceOps({ segments,
        params: { text: sampleText, title: audioTitle, voiceId: selectedVoice, language, seed,
          accentInstruction, cloneConditioning, accentGuidance },
        voices: voices.map(v => ({ id: v.id, name: v.name })), favorites }, content);
      setSegments(result.state.segments);
      setSampleText(result.state.params.text); setAudioTitle(result.state.params.title);
      setSelectedVoice(result.state.params.voiceId); setLanguage(result.state.params.language);
      setSeed(result.state.params.seed); setAccentInstruction(result.state.params.accentInstruction);
      setCloneConditioning(result.state.params.cloneConditioning as "full_prompt" | "speaker_only");
      setAccentGuidance(result.state.params.accentGuidance);
      setFavorites(result.state.favorites);
      const errors = [...result.errors];
      for (const action of result.actions) {
        try {
          if (action.type === "generate") {
            const seg = result.state.segments.find(x => x.id === action.segmentId);
            await generate(seg ? { voiceId: seg.voiceId || result.state.params.voiceId,
              text: seg.text, language: seg.language || result.state.params.language,
              seed: seg.seed ?? result.state.params.seed, title: seg.title || result.state.params.title }
              : { voiceId: result.state.params.voiceId, text: result.state.params.text,
                  language: result.state.params.language, seed: result.state.params.seed,
                  title: result.state.params.title });
          } else if (action.type === "set_default_voice") await setDefault(String(action.voiceId));
          else if (action.type === "rename_audio") {
            await invoke("rename_nova_audio", { id: action.audioId, title: action.title }); await refresh();
          }
        } catch (e) { errors.push(String(e)); }
      }
      return { applied: result.applied, errors };
    },
  });


  return <div className="vs-shell">
    <aside className="vs-sidebar">
      <button className="vs-back" onClick={onBack}><ArrowLeft size={15}/> <span>Projetos</span></button>
      <div className="vs-brand"><div className="vs-brand-mark"><AudioLines size={17}/></div><div><strong>Audio Studio</strong><small>NOVA GENERATOR</small></div></div>
      <nav className="vs-nav">
        {navItems.map(item => {
          const Icon = item.icon;
          return <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}>
            <Icon size={16}/><span>{item.label}</span>
            {item.badge !== undefined && item.badge > 0 && <b>{item.badge}</b>}
          </button>;
        })}
      </nav>
      <div className="vs-sidebar-foot">
        <span className="vs-local"><i/> 100% local</span>
        <span>{formatBytes(totalDisk)} em motores de voz</span>
      </div>
    </aside>

    <main className="vs-main">
      <header className="vs-header">
        <div>
          <h1>{tab === "generate" ? "Gerar fala" : tab === "voices" ? "Vozes" : tab === "models" ? "Modelos" : "Configurações"}</h1>
          <p>{tab === "generate" ? "Escreva, escolha a voz e gere. Cada geração entra no histórico." : tab === "voices" ? "Perfis de voz reutilizáveis nos projetos do Nova." : tab === "models" ? "Baixe e gerencie os motores de voz. Nada é baixado sem você pedir." : "Padrões de geração e armazenamento do Audio Studio."}</p>
        </div>
        <div className="vs-header-actions">
          {(queueActive || busy) && <button className="vs-queue-chip" onClick={() => setQueueOpen(open => !open)}>
            <LoaderCircle size={13} className="vs-spin"/>
            {queue?.taskTitle || "Processando"}{queue?.progress != null ? ` · ${Math.round(queue.progress)}%` : ""}
          </button>}
          <button className="vs-icon-button" onClick={() => void refresh()} title="Atualizar"><RefreshCw size={15}/></button>
        </div>
      </header>

      {queueOpen && queue && <section className="vs-queue-panel">
        <div className="vs-queue-head"><strong>{queue.taskTitle || "Fila de processamento"}</strong><span>{queue.status ?? "idle"}{queue.current ? ` · ${queue.current}` : ""}</span><button onClick={() => setQueueOpen(false)}><X size={14}/></button></div>
        {queue.progress != null && <div className="vs-progress"><i style={{ width: `${Math.min(100, Math.max(0, queue.progress))}%` }}/></div>}
        {!!queue.logs?.length && <div className="vs-queue-logs">{queue.logs.slice(-8).map((entry, index) => <p key={index}>{entry.channel === "stderr" ? "ERRO: " : ""}{entry.message}</p>)}</div>}
      </section>}

      {error && <div className="vs-alert error">{error}<button onClick={() => setError("")}><X size={13}/></button></div>}
      {notice && <div className="vs-alert success">{notice}<button onClick={() => setNotice("")}><X size={13}/></button></div>}

      <AiEditPanel title="Audio Studio" hint="A IA escreve segmentos, parâmetros e comandos de geração em JSON — você vê acontecer aqui. Segmentos ficam salvos neste aparelho." ai={voiceAi}/>
      {segments.length > 0 && <section className="vs-history"><div className="vs-history-toolbar"><span className="vs-history-title">Segmentos do roteiro <b>{segments.length}</b></span></div>
        <div className="vs-history-list">{segments.map((seg, i) => <article className="vs-history-item" key={seg.id}><div className="vs-history-copy"><strong>{i + 1}. {seg.title || seg.id}</strong><span>{seg.text}</span></div></article>)}</div></section>}
      {tab === "generate" && <>
        <section className="vs-history">
          <div className="vs-history-toolbar">
            <span className="vs-history-title"><History size={14}/> Histórico <b>{audioLibrary.length}</b></span>
            <label className="vs-search"><Search size={13}/><input value={historySearch} onChange={e => setHistorySearch(e.target.value)} placeholder="Buscar no histórico..."/></label>
            <button className={onlyFavorites ? "vs-chip active" : "vs-chip"} onClick={() => setOnlyFavorites(value => !value)}><Star size={12}/> Favoritos</button>
          </div>
          {visibleHistory.length ? <div className="vs-history-list">{visibleHistory.map(item => <article className="vs-history-item" key={item.id}>
            <div className="vs-history-icon"><AudioLines size={17}/></div>
            <div className="vs-history-copy">
              <strong>{item.title}</strong>
              <span>{item.voice_name} · {languageLabel(item.language)} · {engineLabel(item.model_id)} · {formatAudioDate(item.created_at)} · {formatBytes(item.size_bytes)}</span>
              <details><summary>Texto produzido</summary><p>{item.text}</p></details>
            </div>
            <div className="vs-history-actions">
              <button title={favorites.includes(item.id) ? "Remover dos favoritos" : "Favoritar"} className={favorites.includes(item.id) ? "fav" : ""} onClick={() => toggleFavorite(item.id)}><Star size={14}/></button>
              <button title="Novo take (mesmo texto, seed nova)" disabled={busy} onClick={() => void newTake(item)}><RotateCcw size={14}/></button>
              <a href={convertFileSrc(item.path)} download={item.title.replace(/[^a-z0-9-_ ]/gi, "").trim().replace(/\s+/g, "-") + ".wav"} title="Baixar áudio"><Download size={14}/></a>
              <button title="Renomear" onClick={() => void renameAudio(item)}>✎</button>
              <button title="Excluir arquivo" onClick={() => void deleteAudio(item)}><Trash2 size={14}/></button>
            </div>
            <audio controls preload="none" src={convertFileSrc(item.path)}>Seu navegador não oferece suporte à reprodução de áudio.</audio>
          </article>)}</div> : <div className="vs-empty">
            <AudioLines size={22}/><strong>{audioLibrary.length ? "Nada encontrado" : "Nenhuma geração ainda"}</strong>
            <span>{audioLibrary.length ? "Ajuste a busca ou o filtro de favoritos." : voices.length ? "Escreva um texto na caixa abaixo e gere a primeira fala." : "Crie um perfil na aba Vozes para começar a gerar."}</span>
            {!voices.length && <button className="vs-primary" onClick={() => setTab("voices")}><Plus size={14}/> Criar voz</button>}
          </div>}
        </section>

        <section className="vs-composer">
          {previewPath && <div className="vs-preview">
            <span><AudioLines size={15}/> Última geração</span>
            <audio ref={previewRef} controls preload="metadata" src={previewPath} onError={() => { setPreviewPath(""); setError("O áudio foi sintetizado, mas o player não conseguiu abrir o arquivo."); }}>Seu navegador não oferece suporte à reprodução de áudio.</audio>
          </div>}
          <textarea
            className="vs-composer-text"
            rows={3}
            maxLength={3000}
            value={sampleText}
            onChange={e => setSampleText(e.target.value)}
            placeholder={selectedVoiceProfile ? `Digite o texto para ${selectedVoiceProfile.name} falar...` : "Selecione uma voz para gerar"}
          />
          <div className="vs-composer-row">
            <select className="vs-composer-voice" value={selectedVoice} onChange={e => { setSelectedVoice(e.target.value); setPreviewPath(""); }} title="Perfil de voz">
              <option value="">Selecione uma voz</option>
              {voices.map(voice => <option value={voice.id} key={voice.id}>{voice.name} · {engineLabel(voice.model_id)}</option>)}
            </select>
            <select value={language} onChange={e => setLanguage(e.target.value)} title="Idioma da fala">
              {languages.map(item => <option key={item} value={item} disabled={selectedEngine === "tada-3b-ml" && item !== "Auto"}>{languageLabel(item)}</option>)}
            </select>
            <button className={advancedOpen ? "vs-chip active" : "vs-chip"} onClick={() => setAdvancedOpen(open => !open)}><SlidersHorizontal size={12}/> Opções</button>
            <span className="vs-char-count">{sampleText.length}/3000</span>
            <button className="vs-generate" onClick={() => void generate()} disabled={busy || !selectedVoice || !sampleText.trim()}>
              {busy ? <LoaderCircle size={15} className="vs-spin"/> : <Play size={15}/>} {busy ? "Gerando..." : "Gerar"}
            </button>
          </div>
          {advancedOpen && <div className="vs-composer-advanced">
            <label>Nome da produção (opcional)<input value={audioTitle} onChange={e => setAudioTitle(e.target.value)} maxLength={120} placeholder="Ex.: Aula 01 — Apresentação"/></label>
            <label>Seed (vazio = aleatória)<input inputMode="numeric" value={seed} onChange={e => setSeed(e.target.value.replace(/[^0-9-]/g, ""))} placeholder="42"/></label>
            {(selectedEngine === "qwen-base" || selectedEngine === "qwen-design") && <>
              <label>Sotaque ou pronúncia (opcional)<input value={accentInstruction} onChange={e => setAccentInstruction(e.target.value)} placeholder="Ex.: Speak English with a natural British accent."/></label>
              <label>Guia automática de sotaque
                <select value={accentGuidance ? "on" : "off"} onChange={e => setAccentGuidance(e.target.value === "on")}>
                  <option value="on">Ligada — pt-BR / inglês americano conforme o idioma</option>
                  <option value="off">Desligada — somente a referência/descrição</option>
                </select>
              </label>
              {selectedEngine === "qwen-base" && <label>Condicionamento da voz (A/B)
                <select value={cloneConditioning} onChange={e => setCloneConditioning(e.target.value as "full_prompt" | "speaker_only")}>
                  <option value="full_prompt">A — Referência completa</option>
                  <option value="speaker_only">B — Apenas identidade vocal</option>
                </select>
              </label>}
            </>}
            <p className="vs-hint">
              {selectedEngine === "kokoro-82m" && "Voz pronta Kokoro: a pronúncia segue o idioma da voz. Números, moeda e abreviações são expandidos automaticamente."}
              {selectedEngine === "chatterbox-pt-br" && "Chatterbox pt-BR: escolha o idioma de saída explicitamente; referência no mesmo idioma rende o melhor sotaque."}
              {selectedEngine === "tada-3b-ml" && "TADA usa a referência como identidade vocal e detecta o idioma pelo texto (Automático)."}
              {(selectedEngine === "qwen-base" || selectedEngine === "qwen-design") && "Idioma explícito rende sotaque mais consistente que Automático. Mesma seed + mesmo texto = mesma amostra."}
            </p>
          </div>}
        </section>
      </>}

      {tab === "voices" && <div className="vs-voices-layout">
        <section className="vs-voices-main">
          <div className="vs-history-toolbar">
            <label className="vs-search"><Search size={13}/><input value={voiceSearch} onChange={e => setVoiceSearch(e.target.value)} placeholder="Buscar vozes..."/></label>
            <select className="vs-filter" value={voiceFilter} onChange={e => setVoiceFilter(e.target.value as "all" | EngineId)}>
              <option value="all">Todos os motores</option>
              {engineCatalog.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </div>
          {visibleVoices.length ? <div className="vs-voice-grid">{visibleVoices.map(voice => <button
            key={voice.id}
            className={selectedVoice === voice.id ? "vs-voice-card active" : "vs-voice-card"}
            onClick={() => setSelectedVoice(voice.id)}
          >
            <span className="vs-voice-avatar"><Volume2 size={17}/></span>
            <strong>{voice.name}</strong>
            <small>{engineLabel(voice.model_id)}{voice.duration_seconds ? ` · ${Math.round(voice.duration_seconds)}s de referência` : ""}</small>
            {defaultVoice === voice.id && <span className="vs-default-badge"><Check size={11}/> Padrão</span>}
          </button>)}</div> : <div className="vs-empty"><Mic2 size={22}/><strong>{voices.length ? "Nenhuma voz encontrada" : "Sua biblioteca está vazia"}</strong><span>{voices.length ? "Ajuste a busca ou o filtro de motor." : "Clone uma voz, descreva uma nova ou use uma voz pronta Kokoro no formulário ao lado."}</span></div>}

          <section className="vs-panel">
            <div className="vs-panel-title"><div className="vs-panel-icon"><WandSparkles size={17}/></div><div><h2>Nova voz</h2><p>Clone a partir de uma gravação, descreva uma voz ou use uma pronta.</p></div></div>
            <div className="vs-mode-tabs">
              <button className={mode === "clone" ? "active" : ""} onClick={() => setMode("clone")}><Mic2 size={14}/> Clonar</button>
              <button className={mode === "design" ? "active" : ""} onClick={() => setMode("design")}><Sparkles size={14}/> Descrever</button>
              <button className={mode === "preset" ? "active" : ""} onClick={() => setMode("preset")}><Volume2 size={14}/> Voz pronta</button>
            </div>
            <div className="vs-fields">
              <label>Nome da voz<input value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Narrador americano"/></label>
              {mode === "preset" ? <>
                <label>Voz pronta Kokoro
                  <select value={kokoroPreset} onChange={e => setKokoroPreset(e.target.value)}>{kokoroPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select>
                </label>
                <p className="vs-hint">{kokoroStatus?.installed ? "A voz pronta define o idioma de pronúncia (pt-BR, inglês americano ou britânico)." : "Instale o Kokoro-82M na aba Modelos para usar vozes prontas."}</p>
              </> : mode === "design" ? <>
                <label>Descrição vocal<textarea rows={4} value={instruction} onChange={e => setInstruction(e.target.value)} placeholder="Ex.: A warm, deep male voice in its mid-thirties, with a relaxed American accent, clear articulation and a calm, confident delivery."/></label>
              </> : <>
                <label>Motor de clonagem
                  <select value={cloneEngine} onChange={e => setCloneEngine(e.target.value as "qwen3-tts-base" | "tada-3b-ml" | "chatterbox-pt-br")}>
                    <option value="qwen3-tts-base" disabled={engineStatus("qwen-base").known && !engineStatus("qwen-base").installed}>Qwen3-TTS Base{engineStatus("qwen-base").known && !engineStatus("qwen-base").installed ? " · instalar em Modelos" : ""}</option>
                    <option value="chatterbox-pt-br" disabled={!chatterboxStatus?.installed}>Chatterbox pt-BR{chatterboxStatus?.installed ? "" : " · instalar em Modelos"}</option>
                    <option value="tada-3b-ml" disabled={!tadaStatus?.installed}>TADA 3B Multilingual{tadaStatus?.installed ? "" : " · instalar em Modelos"}</option>
                  </select>
                </label>
                <label>Idioma do áudio de referência
                  <select value={referenceLanguage} onChange={e => setReferenceLanguage(e.target.value)}>
                    <option value="pt">Português</option><option value="en">Inglês</option><option value="es">Espanhol</option><option value="fr">Francês</option><option value="de">Alemão</option><option value="it">Italiano</option><option value="ja">Japonês</option><option value="zh">Chinês</option><option value="ar">Árabe</option><option value="pl">Polonês</option>
                  </select>
                </label>
                <p className="vs-hint">Referência limpa de 15 a 30 segundos no idioma-alvo melhora muito o sotaque; a transcrição precisa estar nesse mesmo idioma.</p>
                <label>Áudio de referência (10 a 200 segundos)<input type="file" accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.wma,audio/*" onChange={e => void handleReferenceAudioChange(e.target.files?.[0] ?? null)}/></label>
                {audio && <p className="vs-hint">Arquivo selecionado: {audio.name}</p>}
                <label>Transcrição automática
                  {transcribing
                    ? <span className="vs-transcribing"><LoaderCircle size={15} className="vs-spin"/> Transcrevendo o áudio...</span>
                    : <textarea rows={4} value={referenceText} onChange={e => setReferenceText(e.target.value)} placeholder="A transcrição aparecerá aqui após selecionar o áudio."/>}
                </label>
                <p className="vs-hint">A transcrição é feita localmente. Revise e corrija o texto antes de criar o perfil.</p>
              </>}
            </div>
            <button className="vs-primary" onClick={() => void createVoice()} disabled={busy || preparing || transcribing || !name.trim() || (mode === "clone" && (!audio || !referenceText.trim())) || (mode === "preset" && !kokoroStatus?.installed)}>
              <WandSparkles size={15}/>{transcribing ? "Transcrevendo áudio..." : busy ? "Processando..." : preparing ? "Preparando voz..." : "Criar perfil de voz"}
            </button>
          </section>
        </section>

        <aside className="vs-inspector">
          {selectedVoiceProfile ? <>
            <div className="vs-inspector-avatar"><Volume2 size={22}/></div>
            <h2>{selectedVoiceProfile.name}</h2>
            <span className="vs-engine-badge">{engineLabel(selectedVoiceProfile.model_id)}</span>
            <dl className="vs-inspector-meta">
              <div><dt>Motor</dt><dd>{engineCatalog.find(entry => entry.id === selectedEngine)?.name}</dd></div>
              {selectedVoiceProfile.duration_seconds ? <div><dt>Referência</dt><dd>{Math.round(selectedVoiceProfile.duration_seconds)}s de áudio</dd></div> : null}
              <div><dt>Gerações</dt><dd>{audioLibrary.filter(item => item.voice_id === selectedVoiceProfile.id).length}</dd></div>
              <div><dt>Status</dt><dd>{defaultVoice === selectedVoiceProfile.id ? "Voz padrão" : "Disponível"}</dd></div>
            </dl>
            <button className="vs-primary vs-inspector-action" onClick={() => setTab("generate")}><Play size={14}/> Gerar com esta voz</button>
            {defaultVoice !== selectedVoiceProfile.id && <button className="vs-secondary vs-inspector-action" disabled={busy} onClick={() => void setDefault(selectedVoiceProfile.id)}>Definir como padrão</button>}
          </> : <div className="vs-empty"><Mic2 size={22}/><strong>Nenhuma voz selecionada</strong><span>Crie ou selecione um perfil para ver os detalhes.</span></div>}
        </aside>
      </div>}

      {tab === "models" && <section className="vs-models">
        <div className="vs-storage-bar">
          <div><span>Armazenamento dos motores de voz</span><strong>{formatBytes(totalDisk)}</strong></div>
          <button className="vs-chip" onClick={() => void refresh()} disabled={busy}><RefreshCw size={12}/> Verificar instalações</button>
        </div>
        {modelSections.map(([section, entries]) => <div className="vs-model-section" key={section}>
          <h2>{section}</h2>
          <div className="vs-model-list">
            {entries.map(entry => {
              const status = engineStatus(entry.id);
              const downloading = installingEngine === entry.id && queueActive;
              return <button key={entry.id} className="vs-model-row" onClick={() => setEngineDetail(entry)}>
                <span className="vs-model-status">
                  {downloading ? <LoaderCircle size={16} className="vs-spin"/>
                    : status.installed && !status.partial ? <CircleCheck size={16} className="ok"/>
                    : <Download size={16} className={status.partial ? "partial" : "pending"}/>}
                </span>
                <span className="vs-model-copy">
                  <span className="vs-model-name">{entry.name}<span className={entry.commercial ? "vs-licence" : "vs-licence warn"}>{entry.licence}</span></span>
                  <small>{entry.description}</small>
                  {downloading && <span className="vs-model-progress">
                    <span className="vs-progress"><i style={{ width: `${Math.min(100, Math.max(2, queue?.progress ?? 2))}%` }}/></span>
                    <small>{queue?.current || "Baixando..."}{queue?.progress != null ? ` · ${Math.round(queue.progress)}%` : ""}</small>
                  </span>}
                </span>
                <span className="vs-model-side">
                  {status.diskUsageBytes > 0
                    ? <small>{formatBytes(status.diskUsageBytes)}</small>
                    : <small>{status.estimatedBytes != null ? `~${formatBytes(status.estimatedBytes)}` : entry.downloadLabel}</small>}
                  {status.partial
                    ? <span className="vs-pending-badge">Parcial</span>
                    : status.installed && <span className="vs-installed-badge">Instalado</span>}
                  <ChevronRight size={15}/>
                </span>
              </button>;
            })}
          </div>
        </div>)}
        <p className="vs-hint">Todos os motores podem ser removidos para liberar espaço e baixados de novo depois, sem afetar perfis, áudios ou projetos. Remover um modelo Qwen não remove o runtime compartilhado dele — isso é feito em Configurações → Biblioteca de dependências. O download pode ser retomado se for interrompido.</p>
      </section>}

      {tab === "settings" && <section className="vs-settings">
        <div className="vs-panel">
          <div className="vs-panel-title"><div className="vs-panel-icon"><SlidersHorizontal size={17}/></div><div><h2>Geração</h2><p>Padrões aplicados ao abrir o Audio Studio. Ficam salvos neste computador.</p></div></div>
          <div className="vs-fields">
            <label>Idioma padrão
              <select value={settings.language} onChange={e => { setSettings(current => ({ ...current, language: e.target.value })); setLanguage(e.target.value); }}>
                {languages.map(item => <option key={item} value={item}>{languageLabel(item)}</option>)}
              </select>
            </label>
            <label>Seed padrão (vazio = aleatória)
              <input inputMode="numeric" value={settings.seed} onChange={e => { const value = e.target.value.replace(/[^0-9-]/g, ""); setSettings(current => ({ ...current, seed: value })); setSeed(value); }} placeholder="42"/>
            </label>
            <label>Guia automática de sotaque (Qwen)
              <select value={settings.accentGuidance ? "on" : "off"} onChange={e => { const value = e.target.value === "on"; setSettings(current => ({ ...current, accentGuidance: value })); setAccentGuidance(value); }}>
                <option value="on">Ligada — pt-BR / inglês americano conforme o idioma</option>
                <option value="off">Desligada</option>
              </select>
            </label>
            <label>Condicionamento padrão da clonagem (Qwen)
              <select value={settings.cloneConditioning} onChange={e => { const value = e.target.value as "full_prompt" | "speaker_only"; setSettings(current => ({ ...current, cloneConditioning: value })); setCloneConditioning(value); }}>
                <option value="full_prompt">A — Referência completa</option>
                <option value="speaker_only">B — Apenas identidade vocal</option>
              </select>
            </label>
            <label>Reproduzir ao terminar de gerar
              <select value={settings.autoPlay ? "on" : "off"} onChange={e => setSettings(current => ({ ...current, autoPlay: e.target.value === "on" }))}>
                <option value="on">Sim, tocar automaticamente</option>
                <option value="off">Não, aguardar o play</option>
              </select>
            </label>
          </div>
        </div>
        <div className="vs-panel">
          <div className="vs-panel-title"><div className="vs-panel-icon"><Box size={17}/></div><div><h2>Armazenamento</h2><p>Espaço ocupado pelos motores de voz instalados.</p></div></div>
          <dl className="vs-storage-meta">
            {engineCatalog.map(entry => <div key={entry.id}>
              <dt>{entry.name}</dt>
              <dd>{engineStatus(entry.id).diskUsageBytes > 0 ? formatBytes(engineStatus(entry.id).diskUsageBytes) + (engineStatus(entry.id).partial ? " · parcial" : "") : engineStatus(entry.id).known ? "Não instalado" : "—"}</dd>
            </div>)}
            <div><dt>Histórico de áudios</dt><dd>{audioLibrary.length} arquivos · {formatBytes(audioLibrary.reduce((sum, item) => sum + item.size_bytes, 0))}</dd></div>
          </dl>
          <button className="vs-secondary" onClick={() => setTab("models")}><Box size={14}/> Gerenciar modelos</button>
        </div>
      </section>}
    </main>

    {engineDetail && <div className="vs-modal-backdrop" onClick={() => setEngineDetail(null)}>
      <div className="vs-modal" onClick={e => e.stopPropagation()}>
        <div className="vs-modal-head">
          <div><h2>{engineDetail.name}</h2><small>{engineDetail.repo}</small></div>
          <button className="vs-icon-button" onClick={() => setEngineDetail(null)}><X size={15}/></button>
        </div>
        <div className="vs-modal-badges">
          <span className={engineDetail.commercial ? "vs-licence" : "vs-licence warn"}>{engineDetail.licence}</span>
          {engineStatus(engineDetail.id).partial
            ? <span className="vs-pending-badge"><CircleX size={12}/> Parcial · {formatBytes(engineStatus(engineDetail.id).diskUsageBytes)}</span>
            : engineStatus(engineDetail.id).installed
              ? <span className="vs-installed-badge"><CircleCheck size={12}/> Instalado · {formatBytes(engineStatus(engineDetail.id).diskUsageBytes)}</span>
              : <span className="vs-pending-badge"><CircleX size={12}/> Não instalado</span>}
          <span className="vs-licence">{engineDetail.downloadLabel}</span>
        </div>
        <p className="vs-modal-description">{engineDetail.description}</p>
        <ul className="vs-modal-details">{engineDetail.details.map(detail => <li key={detail}>{detail}</li>)}</ul>
        {installingEngine === engineDetail.id && queueActive && <div className="vs-model-progress">
          <span className="vs-progress"><i style={{ width: `${Math.min(100, Math.max(2, queue?.progress ?? 2))}%` }}/></span>
          <small>{queue?.current || "Baixando..."}{queue?.progress != null ? ` · ${Math.round(queue.progress)}%` : ""}</small>
        </div>}
        {queueActive && !busy && <p className="vs-hint">Há um processamento em andamento na fila. Aguarde ele terminar para baixar ou remover modelos.</p>}
        <div className="vs-modal-actions">
          {!engineStatus(engineDetail.id).installed && engineStatus(engineDetail.id).downloadable && <button className="vs-primary" disabled={busy || queueActive} onClick={() => void installEngine(engineDetail)}><Download size={14}/>{busy ? "Processando..." : engineStatus(engineDetail.id).partial ? "Completar download" : "Baixar e instalar"}</button>}
          {engineStatus(engineDetail.id).diskUsageBytes > 0 && engineStatus(engineDetail.id).deletable && <button className="vs-danger" disabled={busy || queueActive} onClick={() => void uninstallEngine(engineDetail)}><Trash2 size={14}/> {engineStatus(engineDetail.id).partial ? "Limpar parcial e liberar espaço" : "Remover e liberar espaço"}</button>}
          <button className="vs-secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14}/> Verificar</button>
        </div>
      </div>
    </div>}
  </div>;
}
