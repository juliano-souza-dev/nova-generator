use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};

const PADDING_MS: u64 = 350;
const ALIGNMENT_MODEL_KEY: &str = "whisperx-default-aligner-v1";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AlignmentProgress {
    project_id: String,
    asset_id: String,
    completed: usize,
    total: usize,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignmentResult {
    pub aligned: usize,
    pub skipped: usize,
    pub total: usize,
    pub language: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerResponse {
    request_id: Option<String>,
    status: String,
    error: Option<String>,
    #[serde(default)]
    words: Vec<AlignedWord>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AlignedWord {
    text: String,
    start_ms: u64,
    end_ms: u64,
}

struct AlignmentWorker {
    child: Child,
    input: ChildStdin,
    // Linhas do worker chegam por canal (thread leitora): ler direto do pipe
    // bloquearia para sempre num worker pendurado, sem chance de timeout.
    output: mpsc::Receiver<std::io::Result<Vec<u8>>>,
    requests_done: usize,
}

/// Teto por bloco do WhisperX. O primeiro bloco inclui baixar/carregar o
/// modelo de alinhamento; os seguintes são só inferência sobre um trecho
/// curto, então o teto é bem menor. Proporcional à duração do bloco.
fn alignment_timeout(block_duration_ms: u64, first_request: bool) -> Duration {
    let base = if first_request { 20 * 60 } else { 5 * 60 };
    Duration::from_secs(base)
        .saturating_add(Duration::from_millis(block_duration_ms.saturating_mul(5)))
}

impl AlignmentWorker {
    fn start(python: &Path, runner: &Path, ffmpeg: &Path) -> Result<Self, String> {
        let mut command = crate::process::hidden_command(python);

        // WhisperX loads each FLAC through its own subprocess and invokes
        // "ffmpeg" by executable name. Make Nova's managed FFmpeg available
        // to that child process without depending on a system-wide install.
        let ffmpeg_directory = ffmpeg.parent()
            .ok_or("Não foi possível localizar a pasta do FFmpeg gerenciado.")?;
        let current_path = std::env::var_os("PATH").unwrap_or_default();
        let runtime_path = std::env::join_paths(
            std::iter::once(ffmpeg_directory.to_path_buf())
                .chain(std::env::split_paths(&current_path))
        ).map_err(|error| format!("Não foi possível preparar o PATH do WhisperX: {error}"))?;
        command.env("PATH", runtime_path);
        crate::nova_runtime::manager::configure_huggingface_command(&mut command)
            .map_err(|error| format!("Não foi possível configurar o cache Hugging Face: {error}"))?;
        let mut child = command
            .arg("-u")
            .arg(runner)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Não foi possível iniciar o worker local do WhisperX: {e}"))?;
        let input = child.stdin.take().ok_or("Não foi possível abrir a entrada do WhisperX.")?;
        let stdout = child.stdout.take().ok_or("Não foi possível abrir a saída do WhisperX.")?;
        let (sender, output) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut bytes = Vec::new();
                match reader.read_until(b'\n', &mut bytes) {
                    Ok(0) => break,
                    Ok(_) => {
                        if sender.send(Ok(bytes)).is_err() { break; }
                    }
                    Err(error) => {
                        let _ = sender.send(Err(error));
                        break;
                    }
                }
            }
        });
        Ok(Self { child, input, output, requests_done: 0 })
    }

    fn align(&mut self, audio: &Path, text: &str, language: &str, block_duration_ms: u64) -> Result<Vec<AlignedWord>, String> {
        let request_id = uuid::Uuid::new_v4().to_string();
        let request = json!({
            "requestId": request_id,
            "audioPath": audio.to_string_lossy(),
            "text": text,
            "language": language
        });
        serde_json::to_writer(&mut self.input, &request).map_err(|e| e.to_string())?;
        writeln!(self.input).map_err(|e| format!("Falha ao enviar bloco ao WhisperX: {e}"))?;
        self.input.flush().map_err(|e| format!("Falha ao enviar bloco ao WhisperX: {e}"))?;

        let timeout = alignment_timeout(block_duration_ms, self.requests_done == 0);
        let deadline = Instant::now() + timeout;
        let mut diagnostics = Vec::new();
        let response: WorkerResponse = loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let received = match self.output.recv_timeout(remaining) {
                Ok(received) => received,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Worker pendurado: mata a árvore em vez de travar o
                    // alinhamento (e a tarefa) para sempre.
                    crate::process::kill_child_tree(&mut self.child);
                    return Err(format!(
                        "O WhisperX excedeu o tempo limite de {} min neste bloco e foi interrompido. \
                         Tente novamente; se persistir, verifique o modelo de alinhamento.",
                        timeout.as_secs() / 60
                    ));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => Ok(Vec::new()),
            };
            let bytes = received
                .map_err(|e| format!("Falha ao receber alinhamento do WhisperX: {e}"))?;
            if bytes.is_empty() {
                let status = self.child.try_wait().ok().flatten()
                    .map(|s| s.to_string()).unwrap_or_else(|| "processo encerrou sem resposta".into());
                let detail = if diagnostics.is_empty() {
                    String::new()
                } else {
                    format!(" Saída não protocolar: {}", diagnostics.join(" | "))
                };
                return Err(format!("O worker do WhisperX encerrou inesperadamente ({status}).{detail}"));
            }
            if bytes.len() > 1_048_576 {
                return Err("O WhisperX enviou uma linha de resposta maior que o limite permitido.".into());
            }

            // Decode lossily only for locating the JSON envelope. The JSON
            // payload itself is still parsed strictly by serde_json.
            let line = String::from_utf8_lossy(&bytes);
            let Some(json_start) = line.find('{') else {
                if !line.trim().is_empty() && diagnostics.len() < 5 {
                    diagnostics.push(line.trim().chars().take(160).collect::<String>());
                }
                continue;
            };
            let Some(json_end) = line.rfind('}') else {
                if diagnostics.len() < 5 {
                    diagnostics.push(line.trim().chars().take(160).collect::<String>());
                }
                continue;
            };
            if json_end < json_start {
                continue;
            }
            match serde_json::from_str::<WorkerResponse>(&line[json_start..=json_end]) {
                Ok(response) => break response,
                Err(error) => {
                    if diagnostics.len() < 5 {
                        diagnostics.push(format!("{error}: {}", line.chars().take(160).collect::<String>()));
                    }
                }
            }
        };
        if response.request_id.as_deref() != Some(request_id.as_str()) {
            return Err("O WhisperX retornou uma resposta associada a outro bloco.".into());
        }
        if response.status != "completed" {
            return Err(response.error.unwrap_or_else(|| "O WhisperX não conseguiu alinhar este bloco.".into()));
        }
        self.requests_done += 1;
        Ok(response.words)
    }
}

impl Drop for AlignmentWorker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn language_code(raw: &str) -> Result<String, String> {
    let value = raw.trim().to_ascii_lowercase().replace('_', "-");
    let code = match value.as_str() {
        "portuguese" | "português" | "pt-br" | "pt-pt" => "pt",
        "english" | "inglês" | "en-us" | "en-gb" => "en",
        "spanish" | "español" | "espanhol" => "es",
        "french" | "français" | "francês" => "fr",
        "german" | "deutsch" | "alemão" => "de",
        "italian" | "italiano" => "it",
        "dutch" | "nederlands" => "nl",
        "japanese" | "日本語" => "ja",
        "chinese" | "中文" => "zh",
        "korean" | "한국어" => "ko",
        _ if value.len() == 2 && value.bytes().all(|b| b.is_ascii_lowercase()) => value.as_str(),
        _ => return Err(format!("Idioma '{raw}' não reconhecido para alinhamento. Informe um código de idioma compatível, como pt ou en.")),
    };
    Ok(code.to_string())
}

fn project_source(app: &AppHandle, project_id: &str, asset_id: &str) -> Result<PathBuf, String> {
    let root = crate::media::project_media_root(app, project_id)?;
    let assets = crate::media::list_project_media(app.clone(), project_id.to_string())?;
    let asset = assets.iter().find(|item| item.id == asset_id)
        .ok_or("Mídia não encontrada neste projeto.")?;
    if asset.kind != "video" && asset.kind != "audio" {
        return Err("O alinhamento exige um arquivo de vídeo ou áudio.".into());
    }
    let relative = Path::new(&asset.relative_path);
    if relative.is_absolute() || relative.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("Caminho da mídia inválido.".into());
    }
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let source = root.join(relative).canonicalize()
        .map_err(|e| format!("Arquivo de mídia não encontrado: {e}"))?;
    if !source.starts_with(&canonical_root) || !source.is_file() {
        return Err("O arquivo de mídia não pertence a este projeto.".into());
    }
    Ok(source)
}

// TTK-Creator is integrated into Nova Generator but keeps its own project/media
// repository under app_data/ttk/projects. Do not resolve its asset IDs through
// the legacy Nova media registry (crate::media), which belongs to another store.
fn ttk_project_source(
    media: &crate::application::services::MediaService,
    storage: &crate::infrastructure::media_storage::MediaStorage,
    project_id: &str,
    asset_id: &str,
) -> Result<PathBuf, String> {
    let assets = media.list(project_id)?;
    let asset = assets.iter().find(|item| item.id == asset_id)
        .ok_or("Mídia não encontrada neste projeto TTK.")?;
    if asset.kind != "video" && asset.kind != "audio" {
        return Err("O alinhamento exige um arquivo de vídeo ou áudio.".into());
    }
    let relative = Path::new(&asset.relative_path);
    if relative.is_absolute() || relative.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("Caminho da mídia inválido.".into());
    }
    let media_directory = storage.project_media_directory(project_id)?;
    let project_root = media_directory.parent()
        .ok_or_else(|| "Diretório do projeto TTK inválido.".to_string())?
        .canonicalize().map_err(|e| e.to_string())?;
    let source = project_root.join(relative).canonicalize()
        .map_err(|e| format!("Arquivo de mídia TTK não encontrado: {e}"))?;
    if !source.starts_with(&project_root) || !source.is_file() {
        return Err("O arquivo de mídia não pertence a este projeto TTK.".into());
    }
    Ok(source)
}

fn extract_block(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    start_ms: u64,
    end_ms: u64,
) -> Result<(), String> {
    if end_ms <= start_ms {
        return Err("O bloco possui duração inválida.".into());
    }
    let duration = (end_ms - start_ms) as f64 / 1000.0;
    let start = start_ms as f64 / 1000.0;
    let mut command = crate::process::hidden_command(ffmpeg);
    command
        .args(["-y", "-hide_banner", "-loglevel", "error", "-ss"])
        .arg(format!("{start:.3}"))
        .arg("-i")
        .arg(source)
        .arg("-t")
        .arg(format!("{duration:.3}"))
        .args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "flac"])
        .arg(output);
    let timeout = Duration::from_secs(2 * 60)
        .saturating_add(Duration::from_millis((end_ms - start_ms).saturating_mul(2)));
    let result = crate::process::output_with_timeout(&mut command, timeout, "A extração do bloco de áudio", false)?;
    if !result.status.success() {
        return Err(format!(
            "Falha ao extrair o áudio do bloco: {}",
            String::from_utf8_lossy(&result.stderr).chars().take(500).collect::<String>()
        ));
    }
    Ok(())
}

fn block_fingerprint(
    audio: &Path,
    text: &str,
    language: &str,
    start_ms: u64,
    end_ms: u64,
    runner_bytes: &[u8],
) -> Result<String, String> {
    let audio_bytes = fs::read(audio).map_err(|e| format!("Não foi possível calcular a impressão digital do áudio: {e}"))?;
    let mut digest = Sha256::new();
    digest.update(ALIGNMENT_MODEL_KEY.as_bytes());
    digest.update([0]);
    digest.update(language.as_bytes());
    digest.update([0]);
    digest.update(text.as_bytes());
    digest.update([0]);
    digest.update(start_ms.to_le_bytes());
    digest.update(end_ms.to_le_bytes());
    digest.update([0]);
    digest.update(&audio_bytes);
    digest.update([0]);
    digest.update(runner_bytes);
    Ok(format!("{:x}", digest.finalize()))
}

fn emit_progress(app: &AppHandle, project_id: &str, asset_id: &str, completed: usize, total: usize, message: &str) {
    let _ = app.emit("alignment-progress", AlignmentProgress {
        project_id: project_id.into(),
        asset_id: asset_id.into(),
        completed,
        total,
        message: message.into(),
    });
}


#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipCue {
    pub id: String,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipWord {
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipAlignedCue {
    pub id: String,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub words: Vec<TimelineClipWord>,
    pub word_alignment: String,
}

#[tauri::command]
pub async fn align_timeline_clip_cues(
    app: AppHandle,
    state: State<'_, crate::state::AppState>,
    project_id: String,
    asset_id: String,
    source_start_ms: u64,
    source_end_ms: u64,
    language: String,
    cues: Vec<TimelineClipCue>,
) -> Result<Vec<TimelineClipAlignedCue>, String> {
    let app = app.clone();
    let media = state.media.clone();
    let media_storage = state.media_storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if source_end_ms <= source_start_ms { return Err("O intervalo do clipe é inválido.".into()); }
        if cues.is_empty() { return Err("Não há legendas para alinhar.".into()); }
        let lang = language_code(&language)?;
        // Resolve the asset from the integrated TTK media library, not the
        // legacy Nova media registry. The IDs are scoped to the TTK project.
        let source = ttk_project_source(&media, &media_storage, &project_id, &asset_id)?;
        let (python, runner) = crate::runtime::forced_alignment_paths(&app)?;
        let runner_bytes = fs::read(&runner).map_err(|e| format!("Não foi possível verificar a versão do alinhador: {e}"))?;
        let ffmpeg = crate::media::nova_ffmpeg_path(&app)?;
        let temp = std::env::temp_dir().join(format!("nova-ttk-clip-alignment-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp).map_err(|e| e.to_string())?;
        let result = (|| {
            let mut worker: Option<AlignmentWorker> = None;
            let mut output = Vec::with_capacity(cues.len());
            for (index, cue) in cues.into_iter().enumerate() {
                if cue.text.trim().is_empty() { continue; }
                if cue.start_ms < source_start_ms || cue.end_ms > source_end_ms || cue.end_ms <= cue.start_ms {
                    return Err(format!("A legenda {} está fora do intervalo do clipe.", index + 1));
                }
                let block_start = cue.start_ms.saturating_sub(PADDING_MS).max(source_start_ms);
                let block_end = cue.end_ms.saturating_add(PADDING_MS).min(source_end_ms);
                let audio = temp.join(format!("clip-cue-{index:05}.flac"));
                extract_block(&ffmpeg, &source, &audio, block_start, block_end)?;
                if worker.is_none() { worker = Some(AlignmentWorker::start(&python, &runner, &ffmpeg)?); }
                let words = worker.as_mut().expect("worker inicializado").align(&audio, &cue.text, &lang, block_end - block_start)?;
                if words.is_empty() { return Err(format!("O WhisperX não encontrou palavras alinháveis na legenda {}.", index + 1)); }
                let mapped = words.into_iter().filter_map(|word| {
                    let start = block_start.saturating_add(word.start_ms).max(cue.start_ms).min(cue.end_ms.saturating_sub(1));
                    let end = block_start.saturating_add(word.end_ms).min(cue.end_ms).max(start.saturating_add(1));
                    if end <= start || word.text.trim().is_empty() { return None; }
                    Some(TimelineClipWord { text: word.text, start_ms: start, end_ms: end })
                }).collect::<Vec<_>>();
                if mapped.is_empty() { return Err(format!("O alinhamento da legenda {} não produziu tempos válidos.", index + 1)); }
                output.push(TimelineClipAlignedCue { id: cue.id, text: cue.text, start_ms: cue.start_ms, end_ms: cue.end_ms, words: mapped, word_alignment: "whisperx".into() });
                let _ = fs::remove_file(audio);
                emit_progress(&app, &project_id, &asset_id, index + 1, output.len().max(1), &format!("Legenda {} alinhada com WhisperX", index + 1));
            }
            Ok(output)
        })();
        let _ = fs::remove_dir_all(temp);
        result
    }).await.map_err(|e| format!("O alinhamento foi interrompido: {e}"))?
}

#[tauri::command]
pub async fn align_project_subtitles(
    app: AppHandle,
    project_id: String,
    asset_id: String,
    language: Option<String>,
) -> Result<AlignmentResult, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cues = crate::media::load_project_subtitles(app.clone(), project_id.clone(), asset_id.clone())?;
        if cues.is_empty() {
            return Err("Este projeto ainda não possui blocos de transcrição para alinhar.".into());
        }
        let total = cues.iter().filter(|cue| !cue.text.trim().is_empty()).count();
        if total == 0 {
            return Err("Não há blocos com texto para alinhar.".into());
        }

        // Resolve every language before starting so a missing language cannot
        // interrupt the sequence after some blocks have already been processed.
        let mut languages = vec![None::<String>; cues.len()];
        for (index, cue) in cues.iter().enumerate() {
            if cue.text.trim().is_empty() { continue; }
            let raw_language = language.as_deref()
                .filter(|value| !value.trim().is_empty())
                .or(cue.language.as_deref())
                .ok_or_else(|| format!("O bloco {} não possui idioma registrado. Selecione o idioma da fala e tente novamente.", index + 1))?;
            languages[index] = Some(language_code(raw_language)?);
        }

        let (python, runner) = crate::runtime::forced_alignment_paths(&app)?;
        let runner_bytes = fs::read(&runner).map_err(|e| format!("Não foi possível verificar a versão do alinhador: {e}"))?;
        let ffmpeg = crate::media::nova_ffmpeg_path(&app)?;
        let source = project_source(&app, &project_id, &asset_id)?;
        let temp = std::env::temp_dir().join(format!("nova-alignment-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp).map_err(|e| e.to_string())?;

        let result = (|| {
            let mut worker: Option<AlignmentWorker> = None;
            let mut aligned = 0usize;
            let mut skipped = 0usize;
            let mut processed = 0usize;
            let mut resolved_language = None::<String>;

            for index in 0..cues.len() {
                if cues[index].text.trim().is_empty() { continue; }
                let lang = languages[index].as_ref().expect("language validated").clone();
                resolved_language = Some(lang.clone());
                let clip_start = cues[index].start_ms.saturating_sub(PADDING_MS);
                let clip_end = cues[index].end_ms.saturating_add(PADDING_MS);
                let clip = temp.join(format!("block-{index:05}.flac"));

                emit_progress(
                    &app,
                    &project_id,
                    &asset_id,
                    processed,
                    total,
                    &format!("Preparando bloco {} de {}", processed + 1, total),
                );
                extract_block(&ffmpeg, &source, &clip, clip_start, clip_end)?;
                let fingerprint = block_fingerprint(
                    &clip,
                    &cues[index].text,
                    &lang,
                    cues[index].start_ms,
                    cues[index].end_ms,
                    &runner_bytes,
                )?;

                let reusable = cues[index].word_alignment.as_deref() == Some("whisperx")
                    && cues[index].word_alignment_hash.as_deref() == Some(fingerprint.as_str())
                    && cues[index].words.as_ref().is_some_and(|words| !words.is_empty());

                if reusable {
                    skipped += 1;
                } else {
                    // Never leave stale WhisperX timestamps visible when the
                    // audio, text, timing, language or alignment runner changed.
                    if cues[index].word_alignment.as_deref() == Some("whisperx") {
                        cues[index].words = None;
                        cues[index].word_alignment = None;
                        cues[index].word_alignment_hash = None;
                        crate::media::save_project_subtitles(app.clone(), project_id.clone(), asset_id.clone(), cues.clone())?;
                    }

                    if worker.is_none() {
                        worker = Some(AlignmentWorker::start(&python, &runner, &ffmpeg)?);
                    }
                    let words = worker.as_mut().expect("worker initialized")
                        .align(&clip, &cues[index].text, &lang, clip_end - clip_start)?;
                    if words.is_empty() {
                        return Err(format!("O WhisperX não encontrou palavras alinháveis no bloco {}. Os blocos concluídos anteriormente permanecem salvos.", index + 1));
                    }

                    let cue_start = cues[index].start_ms;
                    let cue_end = cues[index].end_ms;
                    let mut mapped = Vec::with_capacity(words.len());
                    for word in words {
                        let start = clip_start.saturating_add(word.start_ms).max(cue_start).min(cue_end.saturating_sub(1));
                        let end = clip_start.saturating_add(word.end_ms).min(cue_end).max(start.saturating_add(1));
                        if end <= start || word.text.trim().is_empty() { continue; }
                        mapped.push(crate::nova_transcription::TranscriptWord {
                            text: word.text,
                            start_ms: start,
                            end_ms: end,
                        });
                    }
                    if mapped.is_empty() {
                        return Err(format!("O alinhamento do bloco {} não produziu tempos válidos dentro do trecho.", index + 1));
                    }

                    cues[index].words = Some(mapped);
                    cues[index].language = Some(lang.clone());
                    cues[index].word_alignment = Some("whisperx".into());
                    cues[index].word_alignment_hash = Some(fingerprint);
                    crate::media::save_project_subtitles(app.clone(), project_id.clone(), asset_id.clone(), cues.clone())?;
                    aligned += 1;
                }

                processed += 1;
                let message = if reusable {
                    format!("Bloco {} de {} reutilizado", processed, total)
                } else {
                    format!("Bloco {} de {} alinhado e salvo", processed, total)
                };
                emit_progress(&app, &project_id, &asset_id, processed, total, &message);
                let _ = fs::remove_file(&clip);
            }

            Ok(AlignmentResult {
                aligned,
                skipped,
                total,
                language: resolved_language.or(language),
            })
        })();

        let _ = fs::remove_dir_all(temp);
        if let Ok(summary) = &result {
            emit_progress(
                &app,
                &project_id,
                &asset_id,
                summary.total,
                summary.total,
                "Alinhamento concluído. Os blocos processados foram salvos.",
            );
        }
        result
    }).await.map_err(|e| format!("O alinhamento foi interrompido: {e}"))?
}
