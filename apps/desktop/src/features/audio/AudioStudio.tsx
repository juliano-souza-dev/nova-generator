import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { ArrowLeft, AudioLines, Check, Download, LoaderCircle, Mic2, Play, RefreshCw, Sparkles, Trash2, Volume2, WandSparkles } from "lucide-react";
import { runTrackedTask } from "../tasks/TaskCenter";
import "./AudioStudio.css";

type Voice = { id: string; name: string; duration_seconds?: number; model_id?: string };
type Queue = { status?: string; taskTitle?: string; progress?: number | null; current?: string; logs?: Array<{ channel?: string; message?: string }> };
type SavedAudio = { id: string; title: string; voice_id: string; voice_name: string; model_id: string; language: string; accent_instruction: string; text: string; path: string; created_at: number; size_bytes: number };
type Snapshot = { voices: { default_voice_id?: string | null; voices?: Voice[] }; queue: Queue };
type TadaStatus = { installed: boolean; runtimeReady: boolean; modelReady: boolean; codecReady: boolean; tokenizerReady: boolean; diskUsageBytes: number };
type ExtraEngineStatus = { engineId: string; installed: boolean; runtimeReady: boolean; modelReady: boolean; diskUsageBytes: number };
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
  if (modelId.includes("VoiceDesign")) return "Voice Design";
  if (modelId.includes("tada-3b-ml")) return "TADA 3B Multilingual";
  if (modelId.includes("Kokoro-82M")) return "Kokoro-82M";
  if (modelId.includes("Chatterbox")) return "Chatterbox pt-BR";
  return "Qwen3-TTS Base";
}

const languages = ["Auto", "English", "Portuguese", "Spanish", "French", "German", "Italian", "Japanese", "Korean", "Chinese", "Russian"];

export default function AudioStudio({ onBack }: { onBack: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [tadaStatus, setTadaStatus] = useState<TadaStatus | null>(null);
  const [kokoroStatus, setKokoroStatus] = useState<ExtraEngineStatus | null>(null);
  const [chatterboxStatus, setChatterboxStatus] = useState<ExtraEngineStatus | null>(null);
  const [kokoroPreset, setKokoroPreset] = useState("pf_dora");
  const [cloneEngine, setCloneEngine] = useState<"qwen3-tts-base" | "tada-3b-ml" | "chatterbox-pt-br">("qwen3-tts-base");
  const [referenceLanguage, setReferenceLanguage] = useState("pt");
  const [audioLibrary, setAudioLibrary] = useState<SavedAudio[]>([]);
  const [audioTitle, setAudioTitle] = useState("");
  const [mode, setMode] = useState<"design" | "clone" | "preset">("design");
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [audio, setAudio] = useState<File | null>(null);
  const [referenceText, setReferenceText] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState("");
  const [language, setLanguage] = useState("Portuguese");
  const [accentInstruction, setAccentInstruction] = useState("");
  const [cloneConditioning, setCloneConditioning] = useState<"full_prompt" | "speaker_only">("full_prompt");
  const [accentGuidance, setAccentGuidance] = useState(true);
  const [seed, setSeed] = useState("42");
  const [sampleText, setSampleText] = useState("Olá! É um prazer conhecer você. Sobre o que você gostaria de conversar hoje?");
  const [previewPath, setPreviewPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [data, tada, kokoro, chatterbox] = await Promise.all([
        invoke<Snapshot>("get_nova_settings"),
        invoke<TadaStatus>("get_nova_tada_status"),
        invoke<ExtraEngineStatus>("get_nova_extra_engine_status", { engineId: "kokoro-82m" }),
        invoke<ExtraEngineStatus>("get_nova_extra_engine_status", { engineId: "chatterbox-pt-br" }),
      ]);
      setSnapshot(data);
      setTadaStatus(tada);
      setKokoroStatus(kokoro);
      setChatterboxStatus(chatterbox);
      const savedAudio = await invoke<SavedAudio[]>("list_nova_audio_library");
      setAudioLibrary(savedAudio);
      const available = data.voices.voices ?? [];
      setSelectedVoice(current => available.some(v => v.id === current) ? current : data.voices.default_voice_id && available.some(v => v.id === data.voices.default_voice_id) ? data.voices.default_voice_id : available[0]?.id ?? "");
    } catch (e) { setError(String(e)); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function waitForAudioQueue(report: (message: string, progress?: number | null, log?: string) => void, expectedTitle?: string) {
    let previousLogCount = 0;
    let waitingForStart = 0;
    while (true) {
      const queue = await invoke<Queue>("nova_dependency_queue_status");
      if (expectedTitle && queue.taskTitle !== expectedTitle) {
        const state = queue.status ?? "idle";
        if (["installing", "queued", "running", "cancelling"].includes(state)) {
          throw new Error("Outro processamento está ativo no Central Processing.");
        }
        waitingForStart += 1;
        if (waitingForStart > 10) throw new Error("O processamento não foi iniciado no Central Processing.");
        await new Promise(resolve => window.setTimeout(resolve, 200));
        continue;
      }
      waitingForStart = 0;
      const logs = queue.logs ?? [];
      for (const entry of logs.slice(previousLogCount)) {
        if (entry.message?.trim()) report(queue.current || "Processando áudio...", queue.progress ?? null, `${entry.channel === "stderr" ? "ERRO" : "LOG"}: ${entry.message.trim()}`);
      }
      previousLogCount = logs.length;
      const status = queue.status ?? "idle";
      report(queue.current || "Processando áudio...", queue.progress ?? null);
      if (status === "completed") return;
      if (["error", "failed", "cancelled", "interrupted"].includes(status)) {
        throw new Error(logs.slice(-6).map(entry => entry.message).filter(Boolean).join("\n") || queue.current || "O processamento de áudio não foi concluído.");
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
          invoke<string>("nova_transcribe_voice_reference", {
            audioBase64,
            filename: file.name,
          }),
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

  async function installTada() {
    if (busy || !window.confirm("O TADA 3B baixa cerca de 9 GB de modelos, além das dependências Python. O download é local e pode ser retomado se for interrompido. Deseja continuar?")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await runTrackedTask("voice", "Instalar TADA 3B Multilingual", async report => {
        const install = invoke<TadaStatus>("install_nova_tada");
        await Promise.all([install, waitForAudioQueue(report, "Instalar TADA 3B Multilingual")]);
      });
      await refresh();
      setNotice("TADA 3B Multilingual instalado e validado. O Qwen continua disponível.");
    } catch (e) { setError(String(e)); await refresh(); }
    finally { setBusy(false); }
  }

  async function uninstallTada() {
    if (busy || !window.confirm("Remover o TADA 3B, o codec, o tokenizer e seu ambiente Python? Os perfis de voz, áudios e projetos serão preservados.")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("uninstall_nova_tada");
      await refresh();
      setNotice("Recursos exclusivos do TADA removidos. Seus perfis e projetos foram preservados.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function installExtraEngine(engineId: "kokoro-82m" | "chatterbox-pt-br") {
    const label = engineId === "kokoro-82m" ? "Kokoro-82M" : "Chatterbox pt-BR";
    const size = engineId === "kokoro-82m" ? "cerca de 340 MB de modelo, além das dependências Python" : "o modelo pt-BR e as dependências Python (PyTorch CPU)";
    if (busy || !window.confirm(`O ${label} baixa ${size}. O download é local, opcional e pode ser retomado. Deseja continuar?`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await runTrackedTask("voice", `Instalar ${label}`, async report => {
        const install = invoke<ExtraEngineStatus>("install_nova_extra_engine", { engineId });
        await Promise.all([install, waitForAudioQueue(report, `Instalar ${label}`)]);
      });
      await refresh();
      setNotice(`${label} instalado e validado. Os demais motores continuam disponíveis.`);
    } catch (e) { setError(String(e)); await refresh(); }
    finally { setBusy(false); }
  }

  async function uninstallExtraEngine(engineId: "kokoro-82m" | "chatterbox-pt-br") {
    const label = engineId === "kokoro-82m" ? "Kokoro-82M" : "Chatterbox pt-BR";
    if (busy || !window.confirm(`Remover o ${label} e seu ambiente Python? Os perfis de voz, áudios e projetos serão preservados.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await invoke("uninstall_nova_extra_engine", { engineId });
      await refresh();
      setNotice(`Recursos exclusivos do ${label} removidos. Seus perfis e projetos foram preservados.`);
    } catch (e) { setError(String(e)); }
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
          if (!kokoroStatus?.installed) throw new Error("Instale o Kokoro-82M na seção de motores antes de criar uma voz pronta.");
          report("Salvando a voz pronta Kokoro na biblioteca...");
          created = await invoke<Voice>("create_nova_kokoro_voice_profile", { name: name.trim(), presetVoice: kokoroPreset });
        } else if (mode === "design") {
          if (instruction.trim().length < 10) throw new Error("Descreva a voz com pelo menos 10 caracteres.");
          report("Criando perfil Voice Design e salvando na biblioteca...");
          created = await invoke<Voice>("create_nova_voice_design_profile", { name: name.trim(), instruct: instruction.trim() });
        } else {
          if (!audio) throw new Error("Selecione um áudio de referência.");
          if (!referenceText.trim()) throw new Error("A transcrição do áudio está vazia. Selecione novamente o arquivo de referência.");
          if (audio.size > 100 * 1024 * 1024) throw new Error("O áudio excede o limite de 100 MB.");
          report("Preparando a clonagem e salvando o perfil na biblioteca...");
          const audioBase64 = await fileToBase64(audio);
          if (cloneEngine === "tada-3b-ml") {
            if (!tadaStatus?.installed) throw new Error("Instale o TADA 3B na seção de mecanismos antes de criar um perfil com esse motor.");
            created = await invoke<Voice>("create_nova_tada_voice_profile", {
              name: name.trim(), filename: audio.name, audioBase64,
              referenceText: referenceText.trim(), referenceLanguage,
            });
          } else if (cloneEngine === "chatterbox-pt-br") {
            if (!chatterboxStatus?.installed) throw new Error("Instale o Chatterbox pt-BR na seção de motores antes de criar um perfil com esse motor.");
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

  async function generatePreview() {
    if (!selectedVoice || !sampleText.trim() || busy) return;
    setBusy(true); setError(""); setNotice(""); setPreviewPath("");
    try {
      const path = await runTrackedTask("voice", "Gerar prévia de voz", async report => {
        report("Sintetizando áudio localmente...");
        const output = await invoke<string>("preview_nova_voice", { voiceId: selectedVoice, title: audioTitle.trim(), text: sampleText.trim(), language, accentInstruction: accentInstruction.trim(), cloneConditioning: cloneConditioning, seed: seed.trim() === "" ? null : Number(seed), accentGuidance });
        report("Áudio sintetizado e salvo.", 100);
        return output;
      });
      setPreviewPath(convertFileSrc(path));
      setAudioTitle("");
      await refresh();
      setNotice("Áudio salvo permanentemente na biblioteca. Você já pode ouvir a produção.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function renameAudio(item: SavedAudio) {
    const title = window.prompt("Novo nome para o áudio:", item.title);
    if (title === null || !title.trim()) return;
    try { await invoke("rename_nova_audio", { id: item.id, title: title.trim() }); await refresh(); setNotice("Áudio renomeado."); }
    catch (e) { setError(String(e)); }
  }

  async function deleteAudio(item: SavedAudio) {
    if (!window.confirm(`Excluir definitivamente "${item.title}"? O perfil de voz será preservado.`)) return;
    try { await invoke("delete_nova_audio", { id: item.id }); await refresh(); setNotice("Arquivo removido da biblioteca."); }
    catch (e) { setError(String(e)); }
  }

  function formatAudioDate(timestamp: number) {
    return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(timestamp * 1000));
  }

  function formatAudioSize(bytes: number) {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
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

  useEffect(() => {
    if (selectedVoiceProfile?.model_id?.includes("tada-3b-ml") && language !== "Auto") {
      setLanguage("Auto");
    }
  }, [selectedVoiceProfile?.model_id, language]);

  return <div className="audio-studio-shell">
    <header className="audio-studio-header">
      <div><button className="audio-studio-back" onClick={onBack}><ArrowLeft size={16}/> Voltar aos projetos</button><div className="eyebrow">NOVA GENERATOR · ÁUDIO</div><h1>Audio Studio</h1><p>Crie, teste e organize vozes sem precisar abrir um projeto.</p></div>
      <button className="audio-studio-refresh" onClick={() => void refresh()} title="Atualizar biblioteca"><RefreshCw size={16}/></button>
    </header>

    {error && <div className="audio-studio-alert error">{error}</div>}
    {notice && <div className="audio-studio-alert success">{notice}</div>}


    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">MOTORES DE VOZ</span><h2>TADA 3B Multilingual</h2><p>Motor adicional de clonagem multilíngue, executado localmente. Não substitui o Qwen e não é baixado automaticamente.</p></div></div>
      <div className="audio-studio-fields">
        <span className="audio-studio-char-count">
          {tadaStatus?.installed
            ? "Instalado · " + (tadaStatus.diskUsageBytes / 1024 / 1024 / 1024).toFixed(2) + " GB ocupados"
            : "Não instalado · download opcional"}
        </span>
        <span className="audio-studio-char-count">Modelo: HumeAI/tada-3b-ml · Codec: HumeAI/tada-codec · Tokenizer independente. Reserve cerca de 9 GB para os modelos, além das dependências.</span>
        <span className="audio-studio-char-count">A execução em CPU usa FP32 e exige aproximadamente 20 GB de RAM livre. Se não houver memória suficiente, o Nova bloqueará a geração com um aviso, sem comprometer o restante do sistema.</span>
        <span className="audio-studio-char-count">Os pesos seguem a Llama 3.2 Community License. O download pode exigir que você entre no Hugging Face e aceite os termos do modelo antes da instalação.</span>
      </div>
      <div className="audio-studio-mode">
        {!tadaStatus?.installed && <button className="active" onClick={() => void installTada()} disabled={busy}><Download size={15}/>{busy ? "Processando..." : "Baixar e instalar TADA"}</button>}
        {(tadaStatus?.installed || (tadaStatus?.diskUsageBytes ?? 0) > 0) && <button onClick={() => void uninstallTada()} disabled={busy}><Trash2 size={15}/> Remover recursos e liberar espaço</button>}
        <button onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> Verificar instalação</button>
      </div>
      <span className="audio-studio-char-count">O runtime é isolado do Qwen. Ao terminar uma geração, o processo TADA é encerrado e a memória RAM é liberada automaticamente. A remoção apaga somente os recursos exclusivos do TADA.</span>
    </section>


    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">MOTORES DE VOZ</span><h2>Kokoro-82M · vozes prontas</h2><p>Vozes prontas leves com pronúncia consistente, incluindo pt-BR nativo (Dora, Alex, Santa) e inglês americano/britânico. Roda em CPU, sem clonagem, e não substitui os demais motores.</p></div></div>
      <div className="audio-studio-fields">
        <span className="audio-studio-char-count">{kokoroStatus?.installed ? "Instalado · " + (kokoroStatus.diskUsageBytes / 1024 / 1024).toFixed(0) + " MB ocupados" : "Não instalado · download opcional de ~340 MB"}</span>
        <span className="audio-studio-char-count">Ideal para narração de aulas: sotaque estável em português e inglês, geração rápida e 100% offline depois do download.</span>
      </div>
      <div className="audio-studio-mode">
        {!kokoroStatus?.installed && <button className="active" onClick={() => void installExtraEngine("kokoro-82m")} disabled={busy}><Download size={15}/>{busy ? "Processando..." : "Baixar e instalar Kokoro"}</button>}
        {(kokoroStatus?.installed || (kokoroStatus?.diskUsageBytes ?? 0) > 0) && <button onClick={() => void uninstallExtraEngine("kokoro-82m")} disabled={busy}><Trash2 size={15}/> Remover recursos e liberar espaço</button>}
        <button onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> Verificar instalação</button>
      </div>
    </section>

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">MOTORES DE VOZ</span><h2>Chatterbox Multilingual pt-BR</h2><p>Clonagem zero-shot com finetune dedicado ao português brasileiro, ao lado do Qwen e do TADA. Instalação opcional e local; em CPU a geração é mais lenta.</p></div></div>
      <div className="audio-studio-fields">
        <span className="audio-studio-char-count">{chatterboxStatus?.installed ? "Instalado · " + (chatterboxStatus.diskUsageBytes / 1024 / 1024 / 1024).toFixed(2) + " GB ocupados" : "Não instalado · download opcional"}</span>
        <span className="audio-studio-char-count">Para melhor sotaque, use referência no mesmo idioma do texto de saída. Ao clonar entre idiomas, o Nova reduz automaticamente a transferência de sotaque da referência.</span>
      </div>
      <div className="audio-studio-mode">
        {!chatterboxStatus?.installed && <button className="active" onClick={() => void installExtraEngine("chatterbox-pt-br")} disabled={busy}><Download size={15}/>{busy ? "Processando..." : "Baixar e instalar Chatterbox"}</button>}
        {(chatterboxStatus?.installed || (chatterboxStatus?.diskUsageBytes ?? 0) > 0) && <button onClick={() => void uninstallExtraEngine("chatterbox-pt-br")} disabled={busy}><Trash2 size={15}/> Remover recursos e liberar espaço</button>}
        <button onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> Verificar instalação</button>
      </div>
    </section>

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><WandSparkles size={18}/></div><div><span className="eyebrow">CRIAR VOZ</span><h2>Nova identidade vocal</h2><p>Gere uma voz a partir de uma descrição ou de uma gravação de referência.</p></div></div>
      <div className="audio-studio-mode"><button className={mode === "design" ? "active" : ""} onClick={() => setMode("design")}><Sparkles size={15}/> Voice Design</button><button className={mode === "clone" ? "active" : ""} onClick={() => setMode("clone")}><Mic2 size={15}/> Clonar voz</button><button className={mode === "preset" ? "active" : ""} onClick={() => setMode("preset")}><Volume2 size={15}/> Voz pronta Kokoro</button></div>
      <div className="audio-studio-fields">
        <label htmlFor="audio-voice-name">Nome da voz</label><input id="audio-voice-name" value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Narrador americano"/>
        {mode === "preset" ? <><label htmlFor="audio-kokoro-preset">Voz pronta</label><select id="audio-kokoro-preset" value={kokoroPreset} onChange={e => setKokoroPreset(e.target.value)}>{kokoroPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select><span className="audio-studio-char-count">{kokoroStatus?.installed ? "A voz pronta define o idioma de pronúncia (pt-BR, inglês americano ou britânico)." : "Instale o Kokoro-82M na seção de motores para usar vozes prontas."}</span></> : mode === "design" ? <><label htmlFor="audio-voice-instruction">Descrição vocal</label><textarea id="audio-voice-instruction" rows={4} value={instruction} onChange={e => setInstruction(e.target.value)} placeholder="Ex.: A warm, deep male voice in its mid-thirties, with a relaxed American accent, clear articulation and a calm, confident delivery."/></> : <>
          <label htmlFor="audio-clone-engine">Motor de clonagem</label>
          <select id="audio-clone-engine" value={cloneEngine} onChange={e => setCloneEngine(e.target.value as "qwen3-tts-base" | "tada-3b-ml" | "chatterbox-pt-br")}>
            <option value="qwen3-tts-base">Qwen3-TTS Base</option>
            <option value="tada-3b-ml" disabled={!tadaStatus?.installed}>TADA 3B Multilingual{tadaStatus?.installed ? "" : " · instalar primeiro"}</option>
            <option value="chatterbox-pt-br" disabled={!chatterboxStatus?.installed}>Chatterbox pt-BR{chatterboxStatus?.installed ? "" : " · instalar primeiro"}</option>
          </select>
          {<>
            <label htmlFor="audio-reference-language">Idioma do áudio de referência</label>
            <select id="audio-reference-language" value={referenceLanguage} onChange={e => setReferenceLanguage(e.target.value)}>
              <option value="pt">Português</option><option value="en">Inglês</option><option value="es">Espanhol</option><option value="fr">Francês</option><option value="de">Alemão</option><option value="it">Italiano</option><option value="ja">Japonês</option><option value="zh">Chinês</option><option value="ar">Árabe</option><option value="pl">Polonês</option>
            </select>
            <span className="audio-studio-char-count">Selecione o idioma falado na gravação. Referência limpa de 15 a 30 segundos no idioma-alvo melhora muito o sotaque; a transcrição precisa estar nesse mesmo idioma.</span>
          </>}
          <label htmlFor="audio-reference-file">Áudio de referência (10 a 200 segundos)</label><input id="audio-reference-file" type="file" accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.wma,audio/*" onChange={e => void handleReferenceAudioChange(e.target.files?.[0] ?? null)}/>{audio && <span className="audio-studio-char-count">Arquivo selecionado: {audio.name}</span>}<label htmlFor="audio-reference-text">Transcrição automática</label>{transcribing ? <div className="audio-studio-transcribing"><LoaderCircle size={16} className="audio-studio-spinner"/> Transcrevendo o áudio...</div> : <textarea id="audio-reference-text" rows={4} value={referenceText} onChange={e => setReferenceText(e.target.value)} placeholder="A transcrição aparecerá aqui após selecionar o áudio."/>}<span className="audio-studio-char-count">A transcrição é feita localmente. Você pode revisar e corrigir o texto antes de criar o perfil.</span></>}
      </div>
      <button className="audio-studio-primary" onClick={() => void createVoice()} disabled={busy || preparing || transcribing || !name.trim() || (mode === "clone" && (!audio || !referenceText.trim())) || (mode === "preset" && !kokoroStatus?.installed)}><WandSparkles size={16}/>{transcribing ? "Transcrevendo áudio..." : busy ? "Processando..." : preparing ? "Preparando voz..." : "Criar perfil de voz"}</button>
    </section>


    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><Volume2 size={18}/></div><div><span className="eyebrow">GERAÇÃO DE FALA</span><h2>Testar uma voz</h2><p>Escolha um perfil, defina o idioma e gere uma amostra de áudio.</p></div></div>
      <div className="audio-studio-fields audio-studio-preview-fields">
        <label htmlFor="audio-selected-voice">Perfil de voz</label><select id="audio-selected-voice" value={selectedVoice} onChange={e => { setSelectedVoice(e.target.value); setPreviewPath(""); }}><option value="">Selecione uma voz</option>{voices.map(voice => <option value={voice.id} key={voice.id}>{voice.name}</option>)}</select>
        <label htmlFor="audio-language">Idioma da fala</label><select id="audio-language" value={language} onChange={e => setLanguage(e.target.value)}>{languages.map(item => <option key={item} value={item} disabled={selectedVoiceProfile?.model_id?.includes("tada-3b-ml") && item !== "Auto"}>{item === "Auto" ? "Automático (detectar pelo texto)" : item}</option>)}</select>
        {selectedVoiceProfile?.model_id?.includes("Kokoro-82M") ? <span className="audio-studio-char-count">Voz pronta Kokoro: a pronúncia segue o idioma da voz escolhida (pt-BR, inglês americano ou britânico). Números, moeda e abreviações são expandidos automaticamente antes da síntese.</span> : selectedVoiceProfile?.model_id?.includes("Chatterbox") ? <span className="audio-studio-char-count">Chatterbox pt-BR clona a partir da referência. Escolha o idioma de saída explicitamente; referência no mesmo idioma rende o melhor sotaque.</span> : selectedVoiceProfile?.model_id?.includes("tada-3b-ml") ? <span className="audio-studio-char-count">TADA 3B Multilingual usa a gravação de referência como identidade vocal. O idioma de saída é identificado pelo texto (deixe em Automático); instruções de sotaque e condicionamento A/B do Qwen não se aplicam.</span> : <><label htmlFor="audio-accent-instruction">Sotaque ou pronúncia (opcional)</label><input id="audio-accent-instruction" value={accentInstruction} onChange={e => setAccentInstruction(e.target.value)} placeholder="Ex.: Speak English with a natural British accent."/><label htmlFor="audio-accent-guidance">Guia automática de sotaque (teste A/B)</label><select id="audio-accent-guidance" value={accentGuidance ? "on" : "off"} onChange={e => setAccentGuidance(e.target.value === "on")}><option value="on">Ligada — português brasileiro / inglês americano conforme o idioma</option><option value="off">Desligada — somente a referência/descrição da voz</option></select>{!selectedVoiceProfile?.model_id?.includes("VoiceDesign") && <><label htmlFor="audio-clone-conditioning">Condicionamento da voz (teste A/B)</label><select id="audio-clone-conditioning" value={cloneConditioning} onChange={e => setCloneConditioning(e.target.value as "full_prompt" | "speaker_only")}><option value="full_prompt">A — Referência completa (atual)</option><option value="speaker_only">B — Apenas identidade vocal (Speaker-only)</option></select></>}<span className="audio-studio-char-count">Idioma explícito (Portuguese/English) rende sotaque mais consistente que Automático. A guia automática pode ser comparada com o mesmo texto e seed.</span></>}
        <label htmlFor="audio-seed">Seed (reprodutibilidade)</label><input id="audio-seed" inputMode="numeric" value={seed} onChange={e => setSeed(e.target.value.replace(/[^0-9-]/g, ""))} placeholder="Vazio = aleatória"/><span className="audio-studio-char-count">Mesma seed + mesmo texto = mesma amostra, ideal para comparar motores e o A/B de sotaque.</span>
        <label htmlFor="audio-output-title">Nome desta produção (opcional)</label><input id="audio-output-title" value={audioTitle} onChange={e => setAudioTitle(e.target.value)} maxLength={120} placeholder="Ex.: Aula 01 — Apresentação"/>
        <label htmlFor="audio-sample-text">Texto para sintetizar</label><textarea id="audio-sample-text" rows={4} maxLength={3000} value={sampleText} onChange={e => setSampleText(e.target.value)} placeholder="Digite o texto que deseja transformar em fala."/><span className="audio-studio-char-count">{sampleText.length}/3000 caracteres</span>
      </div>
      <button className="audio-studio-primary" onClick={() => void generatePreview()} disabled={busy || !selectedVoice || !sampleText.trim()}><Play size={16}/>{busy ? "Gerando áudio..." : "Gerar áudio"}</button>
      {previewPath && <div className="audio-studio-player"><div><AudioLines size={18}/><span>Prévia gerada</span></div><audio controls preload="metadata" src={previewPath} onError={() => { setPreviewPath(""); setError("O áudio foi sintetizado, mas o player não conseguiu abrir o arquivo. Verifique as permissões de acesso ao arquivo e gere a prévia novamente."); }}>Seu navegador não oferece suporte à reprodução de áudio.</audio></div>}
      {!voices.length && <div className="audio-studio-empty"><AudioLines size={22}/><strong>Nenhuma voz disponível ainda</strong><span>Crie um perfil acima. Se as dependências não estiverem instaladas, prepare-as em Configurações.</span></div>}
    </section>

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">PRODUÇÕES SALVAS</span><h2>Biblioteca de áudio</h2><p>Histórico permanente das gerações. Cada arquivo é independente do perfil vocal.</p></div><span className="audio-studio-count">{audioLibrary.length}</span></div>
      {audioLibrary.length ? <div className="audio-studio-audio-list">{audioLibrary.map(item => <article className="audio-studio-audio-item" key={item.id}>
        <div className="audio-studio-audio-icon"><AudioLines size={19}/></div>
        <div className="audio-studio-audio-copy"><strong>{item.title}</strong><span>{item.voice_name} · {item.language} · {engineLabel(item.model_id)}</span><span>{formatAudioDate(item.created_at)} · WAV · {formatAudioSize(item.size_bytes)}</span><details><summary>Texto produzido</summary><p>{item.text}</p></details></div>
        <div className="audio-studio-audio-actions"><a href={convertFileSrc(item.path)} download={item.title.replace(/[^a-z0-9-_ ]/gi, "").trim().replace(/\s+/g, "-") + ".wav"} title="Baixar áudio"><Download size={16}/></a><button title="Renomear" onClick={() => void renameAudio(item)}>✎</button><button title="Excluir arquivo" onClick={() => void deleteAudio(item)}><Trash2 size={15}/></button></div>
        <audio controls preload="none" src={convertFileSrc(item.path)}>Seu navegador não oferece suporte à reprodução de áudio.</audio>
      </article>)}</div> : <div className="audio-studio-empty"><AudioLines size={22}/><strong>Nenhuma produção salva</strong><span>Os áudios gerados serão armazenados aqui, mesmo depois de fechar o Audio Studio.</span></div>}
    </section>

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">BIBLIOTECA</span><h2>Seus perfis de voz</h2><p>Vozes que podem ser reutilizadas nos projetos do Nova.</p></div><span className="audio-studio-count">{voices.length}</span></div>
      {voices.length ? <div className="audio-studio-voice-list">{voices.map(voice => <article className="audio-studio-voice" key={voice.id}><div className="audio-studio-voice-icon"><Volume2 size={18}/></div><div className="audio-studio-voice-copy"><strong>{voice.name}</strong><span>{engineLabel(voice.model_id)}{voice.duration_seconds ? " · " + Math.round(voice.duration_seconds) + "s de referência" : ""}</span></div>{defaultVoice === voice.id ? <span className="audio-studio-default"><Check size={13}/> Padrão</span> : <button className="audio-studio-set-default" disabled={busy} onClick={() => void setDefault(voice.id)}>Definir como padrão</button>}</article>)}</div> : <div className="audio-studio-empty"><AudioLines size={22}/><strong>Sua biblioteca está vazia</strong><span>Os perfis criados ficarão disponíveis aqui.</span></div>}
    </section>
  </div>;
}
