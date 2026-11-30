import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { ArrowLeft, AudioLines, Check, LoaderCircle, Mic2, Play, RefreshCw, Sparkles, Volume2, WandSparkles } from "lucide-react";
import { runTrackedTask } from "../tasks/TaskCenter";
import "./AudioStudio.css";

type Voice = { id: string; name: string; duration_seconds?: number; model_id?: string };
type Queue = { status?: string; progress?: number | null; current?: string; logs?: Array<{ channel?: string; message?: string }> };
type Snapshot = { voices: { default_voice_id?: string | null; voices?: Voice[] }; queue: Queue };

const languages = ["English", "Portuguese", "Spanish", "French", "German", "Italian", "Japanese", "Korean", "Chinese", "Russian"];

export default function AudioStudio({ onBack }: { onBack: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [mode, setMode] = useState<"design" | "clone">("design");
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [audio, setAudio] = useState<File | null>(null);
  const [referenceText, setReferenceText] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState("");
  const [language, setLanguage] = useState("English");
  const [sampleText, setSampleText] = useState("Hello! It's a pleasure to meet you. What would you like to talk about today?");
  const [previewPath, setPreviewPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await invoke<Snapshot>("get_nova_settings");
      setSnapshot(data);
      const available = data.voices.voices ?? [];
      setSelectedVoice(current => available.some(v => v.id === current) ? current : data.voices.default_voice_id && available.some(v => v.id === data.voices.default_voice_id) ? data.voices.default_voice_id : available[0]?.id ?? "");
    } catch (e) { setError(String(e)); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const queueActive = ["queued", "installing", "running", "cancelling"].includes(snapshot?.queue?.status ?? "");
  useEffect(() => {
    if (!queueActive) return;
    const timer = window.setInterval(async () => {
      try {
        const queue = await invoke<Queue>("nova_dependency_queue_status");
        setSnapshot(current => current ? { ...current, queue } : current);
        if (["completed", "error", "cancelled"].includes(queue.status ?? "")) {
          await refresh();
          setPreparing(false);
          if (queue.status === "completed") setNotice("A voz foi preparada e já está disponível na biblioteca.");
          else if (queue.status === "error") setError(queue.logs?.slice(-4).map(item => item.message).join("\n") || "Não foi possível preparar a voz.");
        }
      } catch { /* próxima consulta tenta novamente */ }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [queueActive, refresh]);

  async function waitForAudioQueue(report: (message: string, progress?: number | null, log?: string) => void) {
    let previousLogCount = 0;
    while (true) {
      const queue = await invoke<Queue>("nova_dependency_queue_status");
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
        const result = invoke<string>("nova_transcribe_voice_reference", {
          audioBase64: await fileToBase64(file),
          filename: file.name,
        });
        await waitForAudioQueue(report);
        return result;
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

  async function createVoice() {
    if (!name.trim() || busy || preparing || transcribing) return;
    setBusy(true); setError(""); setNotice("");
    setPreparing(true);
    try {
      await runTrackedTask("voice", mode === "design" ? "Criar perfil Voice Design" : "Clonar perfil de voz", async report => {
        if (mode === "design") {
          if (instruction.trim().length < 10) throw new Error("Descreva a voz com pelo menos 10 caracteres.");
          await invoke("create_nova_voice_design_profile", { name: name.trim(), instruct: instruction.trim() });
        } else {
          if (!audio) throw new Error("Selecione um áudio de referência.");
          if (!referenceText.trim()) throw new Error("A transcrição do áudio está vazia. Selecione novamente o arquivo de referência.");
          if (audio.size > 100 * 1024 * 1024) throw new Error("O áudio excede o limite de 100 MB.");
          await invoke("create_nova_voice_profile", { name: name.trim(), filename: audio.name, audioBase64: await fileToBase64(audio), referenceText: referenceText.trim() });
        }
        await waitForAudioQueue(report);
      });
      setNotice("Perfil de voz criado e disponível na biblioteca.");
      setName(""); setInstruction(""); setReferenceText(""); setAudio(null);
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setPreparing(false); setBusy(false); }
  }

  async function generatePreview() {
    if (!selectedVoice || !sampleText.trim() || busy) return;
    setBusy(true); setError(""); setNotice(""); setPreviewPath("");
    try {
      const path = await runTrackedTask("voice", "Gerar prévia de voz", async report => {
        report("Sintetizando áudio localmente...");
        const output = await invoke<string>("preview_nova_voice", { voiceId: selectedVoice, text: sampleText.trim(), language });
        report("Áudio sintetizado e salvo.", 100);
        return output;
      });
      setPreviewPath(convertFileSrc(path));
      setNotice("Áudio gerado. Você já pode ouvir a prévia.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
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

  return <div className="audio-studio-shell">
    <header className="audio-studio-header">
      <div><button className="audio-studio-back" onClick={onBack}><ArrowLeft size={16}/> Voltar aos projetos</button><div className="eyebrow">NOVA GENERATOR · ÁUDIO</div><h1>Audio Studio</h1><p>Crie, teste e organize vozes sem precisar abrir um projeto.</p></div>
      <button className="audio-studio-refresh" onClick={() => void refresh()} title="Atualizar biblioteca"><RefreshCw size={16}/></button>
    </header>

    {error && <div className="audio-studio-alert error">{error}</div>}
    {notice && <div className="audio-studio-alert success">{notice}</div>}

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><WandSparkles size={18}/></div><div><span className="eyebrow">CRIAR VOZ</span><h2>Nova identidade vocal</h2><p>Gere uma voz a partir de uma descrição ou de uma gravação de referência.</p></div></div>
      <div className="audio-studio-mode"><button className={mode === "design" ? "active" : ""} onClick={() => setMode("design")}><Sparkles size={15}/> Voice Design</button><button className={mode === "clone" ? "active" : ""} onClick={() => setMode("clone")}><Mic2 size={15}/> Clonar voz</button></div>
      <div className="audio-studio-fields">
        <label htmlFor="audio-voice-name">Nome da voz</label><input id="audio-voice-name" value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Narrador americano"/>
        {mode === "design" ? <><label htmlFor="audio-voice-instruction">Descrição vocal</label><textarea id="audio-voice-instruction" rows={4} value={instruction} onChange={e => setInstruction(e.target.value)} placeholder="Ex.: A warm, deep male voice in its mid-thirties, with a relaxed American accent, clear articulation and a calm, confident delivery."/></> : <><label htmlFor="audio-reference-file">Áudio de referência (10 a 200 segundos)</label><input id="audio-reference-file" type="file" accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.wma,audio/*" onChange={e => void handleReferenceAudioChange(e.target.files?.[0] ?? null)}/>{audio && <span className="audio-studio-char-count">Arquivo selecionado: {audio.name}</span>}<label htmlFor="audio-reference-text">Transcrição automática</label>{transcribing ? <div className="audio-studio-transcribing"><LoaderCircle size={16} className="audio-studio-spinner"/> Transcrevendo o áudio...</div> : <textarea id="audio-reference-text" rows={4} value={referenceText} onChange={e => setReferenceText(e.target.value)} placeholder="A transcrição aparecerá aqui após selecionar o áudio."/>}<span className="audio-studio-char-count">A transcrição é feita localmente. Você pode revisar e corrigir o texto antes de criar o perfil.</span></>}
      </div>
      <button className="audio-studio-primary" onClick={() => void createVoice()} disabled={busy || preparing || transcribing || !name.trim() || (mode === "clone" && (!audio || !referenceText.trim()))}><WandSparkles size={16}/>{transcribing ? "Transcrevendo áudio..." : busy ? "Processando..." : preparing ? "Preparando voz..." : "Criar perfil de voz"}</button>
    </section>

    {queueActive && <section className="audio-studio-progress"><div className="audio-studio-progress-head"><strong>{snapshot?.queue.current || "Preparando ambiente de voz..."}</strong><span>{snapshot?.queue.progress == null ? "Em andamento" : snapshot.queue.progress + "%"}</span></div><div className="audio-studio-progress-track"><i style={{ width: snapshot?.queue.progress == null ? "30%" : snapshot.queue.progress + "%" }}/></div><div className="audio-studio-log">{(snapshot?.queue.logs ?? []).slice(-8).map((line, index) => <p key={index}>{line.message}</p>)}</div></section>}

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><Volume2 size={18}/></div><div><span className="eyebrow">GERAÇÃO DE FALA</span><h2>Testar uma voz</h2><p>Escolha um perfil, defina o idioma e gere uma amostra de áudio.</p></div></div>
      <div className="audio-studio-fields audio-studio-preview-fields">
        <label htmlFor="audio-selected-voice">Perfil de voz</label><select id="audio-selected-voice" value={selectedVoice} onChange={e => { setSelectedVoice(e.target.value); setPreviewPath(""); }}><option value="">Selecione uma voz</option>{voices.map(voice => <option value={voice.id} key={voice.id}>{voice.name}</option>)}</select>
        <label htmlFor="audio-language">Idioma da fala</label><select id="audio-language" value={language} onChange={e => setLanguage(e.target.value)}>{languages.map(item => <option key={item} value={item}>{item}</option>)}</select>
        <label htmlFor="audio-sample-text">Texto para sintetizar</label><textarea id="audio-sample-text" rows={4} maxLength={3000} value={sampleText} onChange={e => setSampleText(e.target.value)} placeholder="Digite o texto que deseja transformar em fala."/><span className="audio-studio-char-count">{sampleText.length}/3000 caracteres</span>
      </div>
      <button className="audio-studio-primary" onClick={() => void generatePreview()} disabled={busy || !selectedVoice || !sampleText.trim()}><Play size={16}/>{busy ? "Gerando áudio..." : "Gerar áudio"}</button>
      {previewPath && <div className="audio-studio-player"><div><AudioLines size={18}/><span>Prévia gerada</span></div><audio controls src={previewPath}>Seu navegador não oferece suporte à reprodução de áudio.</audio></div>}
      {!voices.length && <div className="audio-studio-empty"><AudioLines size={22}/><strong>Nenhuma voz disponível ainda</strong><span>Crie um perfil acima. Se as dependências não estiverem instaladas, prepare-as em Configurações.</span></div>}
    </section>

    <section className="audio-studio-panel">
      <div className="audio-studio-section-title"><div className="audio-studio-icon"><AudioLines size={18}/></div><div><span className="eyebrow">BIBLIOTECA</span><h2>Seus perfis de voz</h2><p>Vozes que podem ser reutilizadas nos projetos do Nova.</p></div><span className="audio-studio-count">{voices.length}</span></div>
      {voices.length ? <div className="audio-studio-voice-list">{voices.map(voice => <article className="audio-studio-voice" key={voice.id}><div className="audio-studio-voice-icon"><Volume2 size={18}/></div><div className="audio-studio-voice-copy"><strong>{voice.name}</strong><span>{voice.model_id?.includes("VoiceDesign") ? "Voice Design" : "Clonagem de voz"}{voice.duration_seconds ? " · " + Math.round(voice.duration_seconds) + "s de referência" : ""}</span></div>{defaultVoice === voice.id ? <span className="audio-studio-default"><Check size={13}/> Padrão</span> : <button className="audio-studio-set-default" disabled={busy} onClick={() => void setDefault(voice.id)}>Definir como padrão</button>}</article>)}</div> : <div className="audio-studio-empty"><AudioLines size={22}/><strong>Sua biblioteca está vazia</strong><span>Os perfis criados ficarão disponíveis aqui.</span></div>}
    </section>
  </div>;
}
