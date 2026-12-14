use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    ffi::OsStr,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    io::{Read, Write},
    thread,
    sync::mpsc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MODEL_ID: &str = "Qwen/Qwen3-TTS-12Hz-1.7B-Base";
const VOICE_DESIGN_MODEL_ID: &str = "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign";

fn run_cancellable(command: &mut Command, description: &str) -> Result<()> {
    if super::dependency_queue::cancel_requested() { bail!("Operação cancelada pelo usuário."); }
    if command.get_args().any(|argument| argument == "pip") {
        let cache = root()?.join("cache/pip");
        fs::create_dir_all(&cache)?;
        command.env("PIP_CACHE_DIR", cache);
        command.env("PIP_PROGRESS_BAR", "on");
        command.env("PYTHONUNBUFFERED", "1");
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("Não foi possível iniciar {description}"))?;

    // Drain both pipes concurrently and stream installer output into Central Processing.
    let (sender, receiver) = mpsc::channel::<(&'static str, String)>();
    let stdout_reader = child.stdout.take().map(|mut pipe| {
        let sender = sender.clone();
        thread::spawn(move || {
            let mut buffer = [0u8; 2048];
            loop {
                match pipe.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        if sender.send(("stdout", String::from_utf8_lossy(&buffer[..count]).into_owned())).is_err() { break; }
                    }
                }
            }
        })
    });
    let stderr_reader = child.stderr.take().map(|mut pipe| {
        let sender = sender.clone();
        thread::spawn(move || {
            let mut buffer = [0u8; 2048];
            loop {
                match pipe.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        if sender.send(("stderr", String::from_utf8_lossy(&buffer[..count]).into_owned())).is_err() { break; }
                    }
                }
            }
        })
    });
    drop(sender);

    let mut last_activity = Instant::now();
    let mut last_report = Instant::now();
    let mut diagnostics = String::new();
    loop {
        while let Ok((channel, chunk)) = receiver.try_recv() {
            let line = chunk.trim();
            if !line.is_empty() {
                let _ = super::dependency_queue::report_install_log(channel, line);
                diagnostics.push_str(line);
                diagnostics.push('\n');
                if diagnostics.len() > 12000 {
                    let excess = diagnostics.len() - 12000;
                    diagnostics.drain(..excess);
                }
                last_activity = Instant::now();
            }
        }

        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(reader) = stdout_reader { let _ = reader.join(); }
            if let Some(reader) = stderr_reader { let _ = reader.join(); }
            let _ = super::dependency_queue::mark_cancelled();
            bail!("Operação cancelada pelo usuário durante {description}.");
        }

        if let Some(status) = child.try_wait()? {
            if let Some(reader) = stdout_reader { let _ = reader.join(); }
            if let Some(reader) = stderr_reader { let _ = reader.join(); }
            while let Ok((channel, chunk)) = receiver.try_recv() {
                let line = chunk.trim();
                if !line.is_empty() {
                    let _ = super::dependency_queue::report_install_log(channel, line);
                    diagnostics.push_str(line);
                    diagnostics.push('\n');
                }
            }
            let _ = super::dependency_queue::report_process_finished();
            if status.success() {
                return Ok(());
            }
            let detail: String = diagnostics.chars().rev().take(8000).collect::<String>().chars().rev().collect();
            bail!("{description} terminou com código de saída {status}. Diagnóstico:\n{}", if detail.trim().is_empty() { "O instalador terminou sem fornecer saída.".to_owned() } else { detail });
        }

        if last_report.elapsed() >= Duration::from_secs(5) {
            let source = format!("Executando {description}");
            let _ = super::dependency_queue::report_process_activity(&source, last_activity.elapsed().as_secs());
            last_report = Instant::now();
        }

        match receiver.recv_timeout(Duration::from_millis(250)) {
            Ok((channel, chunk)) => {
                let line = chunk.trim();
                if !line.is_empty() {
                    let _ = super::dependency_queue::report_install_log(channel, line);
                    diagnostics.push_str(line);
                    diagnostics.push('\n');
                    if diagnostics.len() > 12000 {
                        let excess = diagnostics.len() - 12000;
                        diagnostics.drain(..excess);
                    }
                    last_activity = Instant::now();
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {}
        }
    }
}

fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0; };
    entries.filter_map(Result::ok).map(|entry| {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => directory_size(&path),
            Ok(kind) if kind.is_file() || kind.is_symlink() => entry.metadata().map(|metadata| metadata.len()).unwrap_or(0),
            _ => 0,
        }
    }).sum()
}

fn silent_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let _ = super::manager::configure_huggingface_command(&mut command);
    command
}


#[derive(Debug, Clone, Serialize, Deserialize)]
struct VoiceProfile {
    id: String,
    name: String,
    profile_path: String,
    source_audio: String,
    reference_text: String,
    #[serde(default)]
    reference_language: String,
    #[serde(default)]
    instruct: String,
    duration_seconds: f64,
    created_at: u64,
    model_id: String,
    runtime_path: String,
    model_path: String,
    runner: String,
    python: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedAudio {
    pub id: String,
    pub title: String,
    pub voice_id: String,
    pub voice_name: String,
    pub model_id: String,
    pub language: String,
    pub accent_instruction: String,
    pub text: String,
    pub path: String,
    pub created_at: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct AudioRegistry {
    schema_version: String,
    items: Vec<SavedAudio>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct VoiceRegistry {
    schema_version: String,
    default_voice_id: Option<String>,
    voices: Vec<VoiceProfile>,
}

fn root() -> Result<PathBuf> { super::manager::root() }
fn registry_path(root: &Path) -> PathBuf { root.join("registry/voices.json") }
fn audio_registry_path(root: &Path) -> PathBuf { root.join("registry/audio-library.json") }

fn read_audio_registry(root: &Path) -> Result<AudioRegistry> {
    let path = audio_registry_path(root);
    if !path.is_file() { return Ok(AudioRegistry { schema_version: "1.0".into(), ..AudioRegistry::default() }); }
    serde_json::from_slice(&fs::read(path)?).context("A biblioteca de áudio contém um JSON inválido")
}

fn write_audio_registry(root: &Path, registry: &AudioRegistry) -> Result<()> {
    let path = audio_registry_path(root);
    fs::create_dir_all(path.parent().unwrap())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(registry)?)?;
    if path.exists() { fs::remove_file(&path)?; }
    fs::rename(temporary, path)?;
    Ok(())
}


fn read_registry(root: &Path) -> Result<VoiceRegistry> {
    let path = registry_path(root);
    if !path.is_file() {
        return Ok(VoiceRegistry { schema_version: "1.0".into(), ..VoiceRegistry::default() });
    }
    serde_json::from_slice(&fs::read(&path)?).context("A biblioteca de vozes contém um JSON inválido")
}

fn write_registry(root: &Path, registry: &VoiceRegistry) -> Result<()> {
    let path = registry_path(root);
    fs::create_dir_all(path.parent().unwrap())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(registry)?)?;
    if path.exists() { fs::remove_file(&path)?; }
    fs::rename(temporary, path)?;
    Ok(())
}

fn find_file(directory: &Path, filename: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(directory).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file(&path, filename) { return Some(found); }
        } else if path.file_name().and_then(|v| v.to_str()).is_some_and(|v| v.eq_ignore_ascii_case(filename)) {
            return Some(path);
        }
    }
    None
}

fn executable(root: &Path, name: &str) -> Result<PathBuf> {
    let filename = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    find_file(&root.join("tools"), &filename)
        .or_else(|| {
            let output = if cfg!(windows) {
                silent_command("where").arg(&filename).output().ok()?
            } else {
                silent_command("which").arg(&filename).output().ok()?
            };
            if !output.status.success() { return None; }
            let found = String::from_utf8_lossy(&output.stdout).lines().next()?.trim().to_owned();
            (!found.is_empty()).then(|| PathBuf::from(found))
        })
        .ok_or_else(|| anyhow!("{name} não está disponível. Instale FFmpeg e FFprobe pela Biblioteca de dependências."))
}

fn runtime_info(root: &Path) -> Result<(PathBuf, PathBuf, PathBuf)> {
    let runtime = root.join("runtimes/qwen3-tts-clone");
    let manifest_path = runtime.join("runtime.json");
    if !manifest_path.is_file() {
        bail!("O runtime de clonagem Qwen3-TTS Base não está instalado. Instale 'Qwen3-TTS Base · Voice Cloning' na Biblioteca de dependências.");
    }
    let manifest: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
    let python = manifest.get("python").and_then(Value::as_str).ok_or_else(|| anyhow!("Runtime sem caminho do Python"))?;
    let runner = PathBuf::from(manifest.get("runner").and_then(Value::as_str).ok_or_else(|| anyhow!("Runtime sem caminho do executor"))?);
    let model = PathBuf::from(manifest.get("model").and_then(Value::as_str).ok_or_else(|| anyhow!("Runtime sem caminho do modelo"))?);
    let python = PathBuf::from(python);
    // Keep already-installed Nova runtimes in sync with the bundled worker after app updates.
    let source = include_str!("assets/qwen3_tts/voice_runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(source) {
        fs::write(&runner, source).with_context(|| format!("Não foi possível atualizar o executor em {}", runner.display()))?;
    }
    sync_text_normalization(&runner)?;
    Ok((python, runner, model))
}

fn diagnostic_excerpt(value: &str, limit: usize) -> String {
    let trimmed = value.trim();
    let mut chars = trimmed.chars();
    let mut excerpt: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        excerpt.push_str("\n... [saída truncada]");
    }
    excerpt
}

fn parse_worker_response(stdout: &str) -> Result<(Value, String)> {
    // Python libraries may print warnings to stdout before the worker's JSON.
    for (offset, character) in stdout.char_indices() {
        if character != '{' {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(&stdout[offset..]) {
            if value.is_object() {
                return Ok((value, stdout[..offset].trim().to_owned()));
            }
        }
    }
    bail!("Nenhum objeto JSON válido foi encontrado na saída do executor.")
}

fn run_worker(python: &Path, runner: &Path, model: &Path, profile: &Path, request: Value) -> Result<Value> {
    let mut child = silent_command(python)
        .arg(runner).arg(model).arg(profile)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().context("Não foi possível iniciar o executor Qwen3-TTS Base")?;
    child.stdin.take().ok_or_else(|| anyhow!("Entrada do executor indisponível"))?
        .write_all(format!("{}\n", serde_json::to_string(&request)?).as_bytes())?;
    let stdout_pipe = child.stdout.take().ok_or_else(|| anyhow!("Saída do executor Qwen indisponível"))?;
    let stderr_pipe = child.stderr.take().ok_or_else(|| anyhow!("Diagnóstico do executor Qwen indisponível"))?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stdout_pipe), &mut bytes);
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stderr_pipe), &mut bytes);
        bytes
    });
    let status = loop {
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            bail!("Operação cancelada pelo usuário.");
        }
        if let Some(status) = child.try_wait()? { break status; }
        thread::sleep(Duration::from_millis(250));
    };
    let output = std::process::Output {
        status,
        stdout: stdout_reader.join().unwrap_or_default(),
        stderr: stderr_reader.join().unwrap_or_default(),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let (response, stdout_warning) = parse_worker_response(&stdout).with_context(|| {
        let stdout_detail = diagnostic_excerpt(&stdout, 6000);
        let stderr_detail = diagnostic_excerpt(&stderr, 6000);
        format!(
            "O executor Qwen3-TTS Base não retornou um objeto JSON válido. Código de saída: {}.\nstdout: {}\nstderr: {}",
            output.status,
            if stdout_detail.is_empty() { "<vazio>" } else { &stdout_detail },
            if stderr_detail.is_empty() { "<vazio>" } else { &stderr_detail },
        )
    })?;

    if !stdout_warning.is_empty() {
        eprintln!("Aviso do executor Qwen3-TTS Base: {}", diagnostic_excerpt(&stdout_warning, 2000));
    }

    let response_status = response.get("status").and_then(Value::as_str).unwrap_or("desconhecido");
    if !output.status.success() || response_status != "completed" {
        let stage = response.get("stage").and_then(Value::as_str).unwrap_or("não informada");
        let operation = response.get("operation").and_then(Value::as_str).unwrap_or("não informada");
        let error_type = response.get("error_type").and_then(Value::as_str).unwrap_or("não informado");
        let error = response.get("error").and_then(Value::as_str).unwrap_or("O worker não informou a causa.");
        let traceback = response.get("traceback").and_then(Value::as_str).unwrap_or("");
        let mut detail = format!(
            "Falha no executor Qwen3-TTS Base. Etapa: {stage}. Operação: {operation}. Tipo: {error_type}. Código de saída: {}.\nCausa: {error}",
            output.status
        );
        if !traceback.trim().is_empty() {
            detail.push_str("\n\nRastreamento Python:\n");
            detail.push_str(&diagnostic_excerpt(traceback, 10000));
        }
        if !stderr.trim().is_empty() {
            detail.push_str("\n\nDiagnóstico (stderr):\n");
            detail.push_str(&diagnostic_excerpt(&stderr, 6000));
        }
        bail!("{detail}");
    }
    Ok(response)
}


fn run_tada_worker(
    python: &Path, runner: &Path, model: &Path, codec: &Path,
    tokenizer: &Path, profile: &Path, request: Value,
) -> Result<Value> {
    let mut child = silent_command(python)
        .arg(runner).arg(model).arg(codec).arg(tokenizer).arg(profile)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().context("Não foi possível iniciar o executor TADA 3B")?;
    child.stdin.take().ok_or_else(|| anyhow!("Entrada do executor TADA indisponível"))?
        .write_all(format!("{}\n", serde_json::to_string(&request)?).as_bytes())?;
    let stdout_pipe = child.stdout.take().ok_or_else(|| anyhow!("Saída do executor TADA indisponível"))?;
    let stderr_pipe = child.stderr.take().ok_or_else(|| anyhow!("Diagnóstico do executor TADA indisponível"))?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stdout_pipe), &mut bytes);
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stderr_pipe), &mut bytes);
        bytes
    });
    let status = loop {
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            bail!("Operação TADA cancelada pelo usuário.");
        }
        if let Some(status) = child.try_wait()? { break status; }
        thread::sleep(Duration::from_millis(250));
    };
    let output = std::process::Output {
        status,
        stdout: stdout_reader.join().unwrap_or_default(),
        stderr: stderr_reader.join().unwrap_or_default(),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let (response, stdout_warning) = parse_worker_response(&stdout).with_context(|| {
        format!(
            "O executor TADA não retornou JSON válido. Código: {}.\nstdout: {}\nstderr: {}",
            output.status,
            diagnostic_excerpt(&stdout, 5000),
            diagnostic_excerpt(&stderr, 5000),
        )
    })?;
    if !stdout_warning.is_empty() {
        eprintln!("Aviso do executor TADA: {}", diagnostic_excerpt(&stdout_warning, 1500));
    }
    if !output.status.success() || response.get("status").and_then(Value::as_str) != Some("completed") {
        let error = response.get("error").and_then(Value::as_str).unwrap_or("O worker não informou a causa.");
        let traceback = response.get("traceback").and_then(Value::as_str).unwrap_or("");
        let mut detail = format!("Falha no executor TADA 3B. Código: {}.\nCausa: {error}", output.status);
        if !traceback.trim().is_empty() {
            detail.push_str("\n\nRastreamento Python:\n");
            detail.push_str(&diagnostic_excerpt(traceback, 8000));
        }
        if !stderr.trim().is_empty() {
            detail.push_str("\n\nDiagnóstico (stderr):\n");
            detail.push_str(&diagnostic_excerpt(&stderr, 5000));
        }
        bail!("{detail}");
    }
    Ok(response)
}


fn sync_text_normalization(runner: &Path) -> Result<()> {
    if let Some(directory) = runner.parent() {
        let target = directory.join("text_normalization.py");
        let source = include_str!("assets/shared/text_normalization.py");
        if !target.is_file() || fs::read_to_string(&target).ok().as_deref() != Some(source) {
            fs::write(&target, source)
                .with_context(|| format!("Não foi possível atualizar {}", target.display()))?;
        }
    }
    Ok(())
}

/// Generic JSON-lines worker used by the optional Kokoro/Chatterbox engines:
/// `python voice_runner.py <model-dir> <profile-dir>` with one request on stdin.
fn run_simple_worker(python: &Path, runner: &Path, model: &Path, profile: &Path, request: Value, label: &str) -> Result<Value> {
    let mut child = silent_command(python)
        .arg(runner).arg(model).arg(profile)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().with_context(|| format!("Não foi possível iniciar o executor {label}"))?;
    child.stdin.take().ok_or_else(|| anyhow!("Entrada do executor {label} indisponível"))?
        .write_all(format!("{}\n", serde_json::to_string(&request)?).as_bytes())?;
    let stdout_pipe = child.stdout.take().ok_or_else(|| anyhow!("Saída do executor {label} indisponível"))?;
    let stderr_pipe = child.stderr.take().ok_or_else(|| anyhow!("Diagnóstico do executor {label} indisponível"))?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stdout_pipe), &mut bytes);
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut std::io::BufReader::new(stderr_pipe), &mut bytes);
        bytes
    });
    let status = loop {
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            bail!("Operação cancelada pelo usuário.");
        }
        if let Some(status) = child.try_wait()? { break status; }
        thread::sleep(Duration::from_millis(250));
    };
    let stdout = String::from_utf8_lossy(&stdout_reader.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&stderr_reader.join().unwrap_or_default()).into_owned();
    let (response, _) = parse_worker_response(&stdout).with_context(|| {
        format!("O executor {label} não retornou JSON válido. Código: {status}.\nstdout: {}\nstderr: {}",
            diagnostic_excerpt(&stdout, 5000), diagnostic_excerpt(&stderr, 5000))
    })?;
    if !status.success() || response.get("status").and_then(Value::as_str) != Some("completed") {
        let error = response.get("error").and_then(Value::as_str).unwrap_or("O worker não informou a causa.");
        let traceback = response.get("traceback").and_then(Value::as_str).unwrap_or("");
        let mut detail = format!("Falha no executor {label}. Código: {status}.\nCausa: {error}");
        if !traceback.trim().is_empty() {
            detail.push_str("\n\nRastreamento Python:\n");
            detail.push_str(&diagnostic_excerpt(traceback, 8000));
        }
        bail!("{detail}");
    }
    Ok(response)
}

pub fn list() -> Result<Value> {
    let root = root()?;
    // Refresh the installed worker whenever the voice library is opened.
    let _ = runtime_info(&root);
    let registry = read_registry(&root)?;
    Ok(json!({ "default_voice_id": registry.default_voice_id, "voices": registry.voices }))
}

pub fn create_profile(name: &str, filename: &str, audio_base64: &str, reference_text: &str, reference_language: &str) -> Result<Value> {
    let name = name.trim();
    let reference_text = reference_text.trim();
    if name.is_empty() { bail!("Informe um nome para a voz."); }
    if reference_text.is_empty() { bail!("Informe a transcrição exata do áudio de referência."); }
    let reference_language = reference_language.trim().to_ascii_lowercase();
    if !["zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"].contains(&reference_language.as_str()) {
        bail!("Idioma de referência inválido para o Qwen3-TTS Base.");
    }
    let extension = Path::new(filename).extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["mp3", "wav", "m4a", "flac", "ogg", "aac", "wma"].contains(&extension.as_str()) {
        bail!("Formato de áudio não suportado. Use MP3, WAV, M4A, FLAC, OGG, AAC ou WMA.");
    }
    let bytes = STANDARD.decode(audio_base64).context("O áudio enviado não está em Base64 válido")?;
    if bytes.is_empty() || bytes.len() > 100 * 1024 * 1024 { bail!("O arquivo está vazio ou excede o limite de 100 MB."); }

    if super::dependency_queue::cancel_requested() { bail!("Operação cancelada pelo usuário."); }
    let root = root()?;
    let _ = super::dependency_queue::report_operation_log("Validando os recursos de áudio e o runtime de clonagem");
    let ffmpeg = executable(&root, "ffmpeg")?;
    let ffprobe = executable(&root, "ffprobe")?;
    // Voice cloning is an on-demand capability: provision the runtime before validating it.
    // This keeps first-time use on the same tracked processing operation instead of failing
    // with an installation instruction that requires a manual trip to the dependency library.
    let _runtime = ensure_runtime(&root)?;
    let (python, runner, model) = runtime_info(&root)?;
    let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let now = clock.as_secs();
    let unique_stamp = clock.as_millis();
    let slug: String = name.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let slug = slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let id = format!("{}-{}", if slug.is_empty() { "voice" } else { &slug }, unique_stamp);
    let profile = root.join("voices").join(&id);
    fs::create_dir_all(&profile)?;
    let source = profile.join(format!("reference.{extension}"));
    fs::write(&source, bytes)?;
    let _ = super::dependency_queue::report_operation_log("Analisando duração e integridade do áudio de referência");
    let duration_output = silent_command(&ffprobe).args([
        "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1",
    ]).arg(&source).output().context("Não foi possível analisar a duração do áudio")?;
    if super::dependency_queue::cancel_requested() { let _ = fs::remove_dir_all(&profile); bail!("Operação cancelada pelo usuário."); }
    if !duration_output.status.success() { bail!("O arquivo enviado não contém um áudio válido."); }
    let duration: f64 = String::from_utf8_lossy(&duration_output.stdout).trim().parse()
        .context("Não foi possível determinar a duração do áudio")?;
    if !(10.0..=200.0).contains(&duration) {
        let _ = fs::remove_dir_all(&profile);
        bail!("O áudio precisa ter entre 10 e 200 segundos. Duração detectada: {:.1}s.", duration);
    }
    let normalized = profile.join("reference.wav");
    let already_normalized = extension == "wav" && {
        let probe = silent_command(&ffprobe).args(["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels", "-of", "csv=p=0"]).arg(&source).output();
        probe.ok().filter(|output| output.status.success()).map(|output| {
            let probe_text = String::from_utf8_lossy(&output.stdout);
            let parts: Vec<&str> = probe_text.trim().split(',').collect();
            parts.len() >= 2 && parts[0].trim() == "24000" && parts[1].trim() == "1"
        }).unwrap_or(false)
    };
    if already_normalized {
        // source já é o próprio reference.wav (upload WAV 24 kHz mono):
        // copiar o arquivo sobre si mesmo falha no Windows (os error 32).
    } else {
        let _ = super::dependency_queue::report_operation_log("Convertendo áudio de referência para WAV mono a 24 kHz");
        let convert_target = if source == normalized { profile.join("reference-convert.tmp.wav") } else { normalized.clone() };
        let normalize = silent_command(&ffmpeg).args(["-y", "-i"]).arg(&source)
            .args(["-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"])
            .arg(&convert_target).output().context("Não foi possível preparar o áudio de referência")?;
        if !normalize.status.success() {
            let _ = fs::remove_dir_all(&profile);
            bail!("Falha ao converter o áudio: {}", String::from_utf8_lossy(&normalize.stderr).trim());
        }
        if convert_target != normalized {
            fs::rename(&convert_target, &normalized).context("Não foi possível preservar o WAV de referência")?;
        }
    }
    if super::dependency_queue::cancel_requested() { let _ = fs::remove_dir_all(&profile); bail!("Operação cancelada pelo usuário."); }
    let _ = super::dependency_queue::report_operation_log("Preparando a identidade vocal com Qwen3-TTS Base");
    let prepared = match run_worker(&python, &runner, &model, &profile, json!({
        "operation": "prepare_voice",
        "reference_audio": normalized,
        "reference_text": reference_text
    })) {
        Ok(value) => value,
        Err(error) => {
            let _ = fs::remove_dir_all(&profile);
            return Err(error);
        }
    };
    if prepared.get("status").and_then(Value::as_str) != Some("completed") {
        let _ = fs::remove_dir_all(&profile);
        bail!("O modelo não conseguiu preparar a voz: {}", prepared.get("error").and_then(Value::as_str).unwrap_or("erro desconhecido"));
    }
    let voice = VoiceProfile {
        id: id.clone(), name: name.to_owned(), profile_path: profile.display().to_string(),
        source_audio: source.display().to_string(), reference_text: reference_text.to_owned(), reference_language, instruct: String::new(),
        duration_seconds: duration, created_at: now, model_id: MODEL_ID.to_owned(),
        runtime_path: root.join("runtimes/qwen3-tts-clone").display().to_string(),
        model_path: model.display().to_string(), runner: runner.display().to_string(), python: python.display().to_string(),
    };
    let _ = super::dependency_queue::report_operation_log("Salvando o novo perfil na biblioteca de vozes");
    let mut registry = read_registry(&root)?;
    registry.schema_version = "1.0".into();
    if registry.default_voice_id.is_none() { registry.default_voice_id = Some(id.clone()); }
    registry.voices.push(voice.clone());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(serde_json::to_value(voice)?)
}



pub fn create_tada_profile(
    name: &str, filename: &str, audio_base64: &str,
    reference_text: &str, reference_language: &str,
) -> Result<Value> {
    let name = name.trim();
    let reference_text = reference_text.trim();
    let language = reference_language.trim().to_ascii_lowercase();
    if name.is_empty() { bail!("Informe um nome para a voz."); }
    if reference_text.is_empty() { bail!("Informe a transcrição exata do áudio de referência."); }
    if !["en", "ar", "zh", "de", "es", "fr", "it", "ja", "pl", "pt"].contains(&language.as_str()) {
        bail!("Idioma de referência inválido para o TADA 3B.");
    }
    let extension = Path::new(filename).extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["mp3", "wav", "m4a", "flac", "ogg", "aac", "wma"].contains(&extension.as_str()) {
        bail!("Formato de áudio não suportado. Use MP3, WAV, M4A, FLAC, OGG, AAC ou WMA.");
    }
    let bytes = STANDARD.decode(audio_base64).context("O áudio enviado não está em Base64 válido")?;
    if bytes.is_empty() || bytes.len() > 100 * 1024 * 1024 { bail!("O arquivo está vazio ou excede o limite de 100 MB."); }
    if super::dependency_queue::cancel_requested() { bail!("Operação cancelada pelo usuário."); }

    let root = root()?;
    let installed = super::tada::status()?;
    if !installed.installed {
        bail!("O TADA 3B Multilingual ainda não está instalado. Instale-o em Audio Studio > Mecanismos de voz.");
    }
    let _tada_activity = super::tada::begin_activity()?;
    let (runtime, model, codec, tokenizer) = (
        PathBuf::from(&installed.runtime_path), PathBuf::from(&installed.model_path),
        PathBuf::from(&installed.codec_path), PathBuf::from(&installed.tokenizer_path),
    );
    let manifest: Value = serde_json::from_slice(&fs::read(runtime.join("manifest.json"))
        .context("Manifesto do runtime TADA não encontrado")?)?;
    let python = PathBuf::from(manifest.get("python").and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Runtime TADA sem caminho do Python"))?);
    let runner = runtime.join("voice_runner.py");
    let runner_source = include_str!("assets/tada/voice_runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(runner_source) {
        fs::write(&runner, runner_source)?;
    }

    let ffmpeg = executable(&root, "ffmpeg")?;
    let ffprobe = executable(&root, "ffprobe")?;
    let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let now = clock.as_secs();
    let slug: String = name.to_ascii_lowercase().chars().map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' }).collect();
    let slug = slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let id = format!("{}-{}", if slug.is_empty() { "voice" } else { &slug }, clock.as_millis());
    let profile = root.join("voices").join(&id);
    fs::create_dir_all(&profile)?;
    let source = profile.join(format!("reference.{extension}"));
    fs::write(&source, bytes)?;

    let duration_output = silent_command(&ffprobe).args([
        "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
    ]).arg(&source).output().context("Não foi possível analisar a duração do áudio")?;
    if !duration_output.status.success() {
        let _ = fs::remove_dir_all(&profile);
        bail!("O arquivo enviado não contém um áudio válido.");
    }
    let duration: f64 = String::from_utf8_lossy(&duration_output.stdout).trim().parse()
        .context("Não foi possível determinar a duração do áudio")?;
    if !(10.0..=200.0).contains(&duration) {
        let _ = fs::remove_dir_all(&profile);
        bail!("O áudio precisa ter entre 10 e 200 segundos. Duração detectada: {:.1}s.", duration);
    }

    let normalized = profile.join("reference.wav");
    // Upload WAV: source e normalized são o mesmo arquivo; o ffmpeg não pode
    // ler e escrever o mesmo caminho (Windows: os error 32). Converte para um
    // temporário e renomeia por cima.
    let convert_target = if source == normalized { profile.join("reference-convert.tmp.wav") } else { normalized.clone() };
    let normalize = silent_command(&ffmpeg).args(["-y", "-i"]).arg(&source)
        .args(["-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"])
        .arg(&convert_target).output().context("Não foi possível preparar o áudio de referência")?;
    if !normalize.status.success() {
        let _ = fs::remove_dir_all(&profile);
        bail!("Falha ao converter o áudio: {}", String::from_utf8_lossy(&normalize.stderr).trim());
    }
    if convert_target != normalized {
        fs::rename(&convert_target, &normalized).context("Não foi possível preservar o WAV de referência")?;
    }

    let _ = super::dependency_queue::report_operation_log(&format!("Preparando prompt vocal TADA em {language}"));
    let prepared = match run_tada_worker(&python, &runner, &model, &codec, &tokenizer, &profile, json!({
        "operation": "prepare_voice",
        "reference_audio": normalized,
        "reference_text": reference_text,
        "reference_language": language
    })) {
        Ok(value) => value,
        Err(error) => {
            let _ = fs::remove_dir_all(&profile);
            return Err(error);
        }
    };
    if prepared.get("status").and_then(Value::as_str) != Some("completed") {
        let _ = fs::remove_dir_all(&profile);
        bail!("O TADA não conseguiu preparar a referência vocal.");
    }

    let voice = VoiceProfile {
        id: id.clone(), name: name.to_owned(), profile_path: profile.display().to_string(),
        source_audio: source.display().to_string(), reference_text: reference_text.to_owned(),
        reference_language: language, instruct: String::new(), duration_seconds: duration,
        created_at: now, model_id: "HumeAI/tada-3b-ml".to_owned(),
        runtime_path: runtime.display().to_string(), model_path: model.display().to_string(),
        runner: runner.display().to_string(), python: python.display().to_string(),
    };
    let mut registry = read_registry(&root)?;
    registry.schema_version = "1.0".into();
    if registry.default_voice_id.is_none() { registry.default_voice_id = Some(id); }
    registry.voices.push(voice.clone());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(serde_json::to_value(voice)?)
}

pub fn create_voice_design_profile(name: &str, instruct: &str) -> Result<Value> {
    let name = name.trim();
    let instruct = instruct.trim();
    if name.is_empty() { bail!("Informe um nome para a voz."); }
    if !(10..=800).contains(&instruct.chars().count()) { bail!("A descrição da voz precisa ter entre 10 e 800 caracteres."); }
    let root = root()?;
    let _ = super::dependency_queue::report_operation_log("Preparando ambiente para Voice Design");
    let runtime = ensure_voice_design_runtime(&root)?;
    let manifest: Value = serde_json::from_slice(&fs::read(runtime.join("runtime.json")).context("Não foi possível carregar o runtime Qwen3-TTS.")?)?;
    let python = PathBuf::from(manifest.get("python").and_then(Value::as_str).ok_or_else(|| anyhow!("Runtime sem Python"))?);
    let runner = runtime.join("voice_runner.py");
    let source = include_str!("assets/qwen3_tts/voice_runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(source) { fs::write(&runner, source)?; }
    sync_text_normalization(&runner)?;
    let model = root.join("models/qwen3-tts-voice-design/1.7B-VoiceDesign");
    if !python.is_file() {
        bail!("O executável Python do runtime Qwen3-TTS não foi encontrado: {}", python.display());
    }
    if !runner.is_file() {
        bail!("O executor Qwen3-TTS não foi encontrado: {}", runner.display());
    }
    let model_config = model.join("config.json");
    let model_weights = model.join("model.safetensors");
    let model_index = model.join("model.safetensors.index.json");
    // A config can be present after an interrupted/partial snapshot download.
    // Do not treat that as an installed model: the worker also needs its weights.
    if !model_config.is_file() || !(model_weights.is_file() || model_index.is_file()) {
        bail!(
            "O modelo VoiceDesign está incompleto. Arquivos verificados: config.json={}, model.safetensors={}, model.safetensors.index.json={}. Tente novamente para retomar o download.",
            model_config.is_file(),
            model_weights.is_file(),
            model_index.is_file(),
        );
    }
    let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let slug = name.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>();
    let slug = slug.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let id = format!("{}-{}", if slug.is_empty() { "voice" } else { &slug }, clock.as_millis());
    let profile = root.join("voices").join(&id);
    fs::create_dir_all(&profile)?;
    // VoiceDesign profile creation is metadata-only. Do not start the Qwen worker
    // or load the 1.7B model just to persist the text instruction; synthesis loads
    // the model later, when the user actually requests an audio preview.
    fs::write(profile.join("voice_design_instruct.txt"), instruct)
        .context("Não foi possível salvar a descrição da identidade vocal")?;
    let voice = VoiceProfile {
        id: id.clone(), name: name.to_owned(), profile_path: profile.display().to_string(),
        source_audio: String::new(), reference_text: String::new(), reference_language: "en".into(), instruct: instruct.to_owned(),
        duration_seconds: 0.0, created_at: clock.as_secs(), model_id: VOICE_DESIGN_MODEL_ID.to_owned(),
        runtime_path: runtime.display().to_string(), model_path: model.display().to_string(),
        runner: runner.display().to_string(), python: python.display().to_string(),
    };
    let _ = super::dependency_queue::report_operation_log("Salvando o perfil Voice Design na biblioteca");
    let mut registry = read_registry(&root)?;
    registry.schema_version = "1.0".into();
    if registry.default_voice_id.is_none() { registry.default_voice_id = Some(id); }
    registry.voices.push(voice.clone());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(serde_json::to_value(voice)?)
}


/// Kokoro preset voices offered in the Audio Studio (id, language code).
pub const KOKORO_PRESET_VOICES: &[(&str, &str)] = &[
    ("pf_dora", "pt-br"), ("pm_alex", "pt-br"), ("pm_santa", "pt-br"),
    ("af_heart", "en-us"), ("af_bella", "en-us"), ("af_nicole", "en-us"),
    ("af_sarah", "en-us"), ("am_adam", "en-us"), ("am_michael", "en-us"),
    ("am_onyx", "en-us"), ("bf_emma", "en-gb"), ("bf_isabella", "en-gb"),
    ("bm_george", "en-gb"), ("bm_lewis", "en-gb"),
];

pub fn create_kokoro_profile(name: &str, preset_voice: &str) -> Result<Value> {
    let name = name.trim();
    if name.is_empty() { bail!("Informe um nome para a voz."); }
    let preset = preset_voice.trim();
    let language = KOKORO_PRESET_VOICES.iter()
        .find(|(id, _)| *id == preset)
        .map(|(_, language)| *language)
        .ok_or_else(|| anyhow!("Voz pronta do Kokoro desconhecida: {preset}"))?;
    let root = root()?;
    let (python, runner, model) = super::extra_engines::runtime_paths(super::extra_engines::KOKORO_ENGINE_ID)?;
    let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let slug = name.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>();
    let slug = slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let id = format!("{}-{}", if slug.is_empty() { "voice" } else { &slug }, clock.as_millis());
    let profile = root.join("voices").join(&id);
    fs::create_dir_all(&profile)?;
    fs::write(profile.join("kokoro_preset.txt"), preset)?;
    let voice = VoiceProfile {
        id: id.clone(), name: name.to_owned(), profile_path: profile.display().to_string(),
        source_audio: String::new(), reference_text: String::new(),
        reference_language: language.to_owned(), instruct: preset.to_owned(),
        duration_seconds: 0.0, created_at: clock.as_secs(),
        model_id: super::extra_engines::KOKORO_MODEL_ID.to_owned(),
        runtime_path: root.join("runtimes/kokoro-82m").display().to_string(),
        model_path: model.display().to_string(), runner: runner.display().to_string(),
        python: python.display().to_string(),
    };
    let mut registry = read_registry(&root)?;
    registry.schema_version = "1.0".into();
    if registry.default_voice_id.is_none() { registry.default_voice_id = Some(id); }
    registry.voices.push(voice.clone());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(serde_json::to_value(voice)?)
}

pub fn create_chatterbox_profile(
    name: &str, filename: &str, audio_base64: &str,
    reference_text: &str, reference_language: &str,
) -> Result<Value> {
    let name = name.trim();
    let reference_text = reference_text.trim();
    let language = reference_language.trim().to_ascii_lowercase();
    if name.is_empty() { bail!("Informe um nome para a voz."); }
    if reference_text.is_empty() { bail!("Informe a transcrição exata do áudio de referência."); }
    if !["ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh"].contains(&language.as_str()) {
        bail!("Idioma de referência inválido para o Chatterbox.");
    }
    let extension = Path::new(filename).extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["mp3", "wav", "m4a", "flac", "ogg", "aac", "wma"].contains(&extension.as_str()) {
        bail!("Formato de áudio não suportado. Use MP3, WAV, M4A, FLAC, OGG, AAC ou WMA.");
    }
    let bytes = STANDARD.decode(audio_base64).context("O áudio enviado não está em Base64 válido")?;
    if bytes.is_empty() || bytes.len() > 100 * 1024 * 1024 { bail!("O arquivo está vazio ou excede o limite de 100 MB."); }
    if super::dependency_queue::cancel_requested() { bail!("Operação cancelada pelo usuário."); }
    let root = root()?;
    let (python, runner, model) = super::extra_engines::runtime_paths(super::extra_engines::CHATTERBOX_ENGINE_ID)?;
    let ffmpeg = executable(&root, "ffmpeg")?;
    let ffprobe = executable(&root, "ffprobe")?;
    let clock = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let slug = name.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>();
    let slug = slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let id = format!("{}-{}", if slug.is_empty() { "voice" } else { &slug }, clock.as_millis());
    let profile = root.join("voices").join(&id);
    fs::create_dir_all(&profile)?;
    let source = profile.join(format!("reference.{extension}"));
    fs::write(&source, bytes)?;
    let duration_output = silent_command(&ffprobe).args([
        "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
    ]).arg(&source).output().context("Não foi possível analisar a duração do áudio")?;
    if !duration_output.status.success() {
        let _ = fs::remove_dir_all(&profile);
        bail!("O arquivo enviado não contém um áudio válido.");
    }
    let duration: f64 = String::from_utf8_lossy(&duration_output.stdout).trim().parse()
        .context("Não foi possível determinar a duração do áudio")?;
    if !(5.0..=200.0).contains(&duration) {
        let _ = fs::remove_dir_all(&profile);
        bail!("O áudio precisa ter entre 5 e 200 segundos. Duração detectada: {:.1}s.", duration);
    }
    let normalized = profile.join("reference.wav");
    // Upload WAV: source e normalized são o mesmo arquivo; o ffmpeg não pode
    // ler e escrever o mesmo caminho (Windows: os error 32). Converte para um
    // temporário e renomeia por cima.
    let convert_target = if source == normalized { profile.join("reference-convert.tmp.wav") } else { normalized.clone() };
    let normalize = silent_command(&ffmpeg).args(["-y", "-i"]).arg(&source)
        .args(["-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"])
        .arg(&convert_target).output().context("Não foi possível preparar o áudio de referência")?;
    if !normalize.status.success() {
        let _ = fs::remove_dir_all(&profile);
        bail!("Falha ao converter o áudio: {}", String::from_utf8_lossy(&normalize.stderr).trim());
    }
    if convert_target != normalized {
        fs::rename(&convert_target, &normalized).context("Não foi possível preservar o WAV de referência")?;
    }
    // Chatterbox clones zero-shot from the reference clip at synthesis time,
    // so profile creation is metadata + normalized reference only.
    let voice = VoiceProfile {
        id: id.clone(), name: name.to_owned(), profile_path: profile.display().to_string(),
        source_audio: source.display().to_string(), reference_text: reference_text.to_owned(),
        reference_language: language, instruct: String::new(), duration_seconds: duration,
        created_at: clock.as_secs(),
        model_id: super::extra_engines::CHATTERBOX_MODEL_ID.to_owned(),
        runtime_path: root.join("runtimes/chatterbox-pt-br").display().to_string(),
        model_path: model.display().to_string(), runner: runner.display().to_string(),
        python: python.display().to_string(),
    };
    let mut registry = read_registry(&root)?;
    registry.schema_version = "1.0".into();
    if registry.default_voice_id.is_none() { registry.default_voice_id = Some(id); }
    registry.voices.push(voice.clone());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(serde_json::to_value(voice)?)
}

pub fn set_default(id: &str) -> Result<()> {
    let root = root()?;
    let mut registry = read_registry(&root)?;
    if !registry.voices.iter().any(|voice| voice.id == id) { bail!("A voz selecionada não existe na biblioteca."); }
    registry.default_voice_id = Some(id.to_owned());
    write_registry(&root, &registry)?;
    super::manager::refresh_application_configs(&root)?;
    Ok(())
}

pub fn preview(id: &str, title: &str, text: &str, language: &str, accent_instruction: &str, clone_conditioning: &str, seed: Option<i64>, accent_guidance: bool) -> Result<String> {
    let root = root()?;
    let registry = read_registry(&root)?;
    let voice = registry.voices.iter().find(|voice| voice.id == id)
        .ok_or_else(|| anyhow!("Voz não encontrada: {id}"))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let created_at = now.as_secs();
    let item_id = format!("audio-{}-{}", now.as_nanos(), std::process::id());
    let library = root.join("audio-library");
    fs::create_dir_all(&library)?;
    let output = library.join(format!("{item_id}.wav"));
    let is_design = voice.model_id == VOICE_DESIGN_MODEL_ID;
    let is_tada = voice.model_id == "HumeAI/tada-3b-ml";
    let is_kokoro = voice.model_id == super::extra_engines::KOKORO_MODEL_ID;
    let is_chatterbox = voice.model_id == super::extra_engines::CHATTERBOX_MODEL_ID;
    if is_tada && !super::tada::status()?.installed {
        bail!("Este perfil TADA foi preservado, mas o motor foi removido. Reinstale o TADA 3B em Audio Studio para gerar novos áudios com ele.");
    }
    let _tada_activity = if is_tada { Some(super::tada::begin_activity()?) } else { None };
    let request = json!({
        "operation": "synthesize", "text": text, "language": language, "output_path": output,
        "voice_mode": if is_design { "voice_design" } else { "voice_clone" },
        "instruct": voice.instruct, "style_instruct": accent_instruction, "reference_audio": PathBuf::from(&voice.profile_path).join("reference.wav"),
        "reference_text": voice.reference_text, "clone_conditioning": clone_conditioning,
        "seed": seed, "accent_guidance": accent_guidance, "normalize_text": true,
        "max_chunk_chars": 260
    });
    let result = if is_kokoro {
        let (python, runner, model) = super::extra_engines::runtime_paths(super::extra_engines::KOKORO_ENGINE_ID)?;
        // The preset voice fixes the pronunciation language (pt-BR/en-US/en-GB);
        // an explicit UI language only overrides within the same family.
        let kokoro_language = match language {
            "Portuguese" => "pt-br",
            "English" => if voice.reference_language == "en-gb" { "en-gb" } else { "en-us" },
            _ => voice.reference_language.as_str(),
        };
        run_simple_worker(&python, &runner, &model, Path::new(&voice.profile_path), json!({
            "operation": "synthesize", "text": text, "voice": voice.instruct,
            "language": kokoro_language, "output_path": output, "normalize_text": true
        }), "Kokoro-82M")?
    } else if is_chatterbox {
        let (python, runner, model) = super::extra_engines::runtime_paths(super::extra_engines::CHATTERBOX_ENGINE_ID)?;
        let language_id = match language {
            "Auto" => if voice.reference_language.is_empty() { "pt" } else { voice.reference_language.as_str() },
            "English" => "en", "Portuguese" => "pt", "Spanish" => "es",
            "French" => "fr", "German" => "de", "Italian" => "it",
            "Japanese" => "ja", "Korean" => "ko", "Chinese" => "zh", "Russian" => "ru",
            _ => bail!("Idioma não suportado pelo Chatterbox."),
        };
        run_simple_worker(&python, &runner, &model, Path::new(&voice.profile_path), json!({
            "operation": "synthesize", "text": text, "language_id": language_id,
            "reference_language": voice.reference_language,
            "reference_audio": PathBuf::from(&voice.profile_path).join("reference.wav"),
            "output_path": output, "seed": seed, "normalize_text": true
        }), "Chatterbox pt-BR")?
    } else if is_tada {
        let tada_runner = Path::new(&voice.runner);
        let tada_source = include_str!("assets/tada/voice_runner.py");
        if !tada_runner.is_file() || fs::read_to_string(tada_runner).ok().as_deref() != Some(tada_source) {
            fs::write(tada_runner, tada_source)
                .with_context(|| format!("Não foi possível atualizar o executor TADA em {}", tada_runner.display()))?;
        }
        let language_code = match language {
            "Auto" => "auto",
            "English" => "en", "Portuguese" => "pt", "Spanish" => "es",
            "French" => "fr", "German" => "de", "Italian" => "it",
            "Japanese" => "ja", "Chinese" => "zh",
            _ => bail!("Idioma não suportado pelo TADA 3B."),
        };
        run_tada_worker(
            Path::new(&voice.python), Path::new(&voice.runner), Path::new(&voice.model_path),
            &root.join("models/tada-codec"), &root.join("models/tada-tokenizer"),
            Path::new(&voice.profile_path),
            json!({
                "operation": "synthesize", "text": text, "language": language_code,
                "reference_language": voice.reference_language, "output_path": output
            }),
        )?
    } else {
        let qwen_source = include_str!("assets/qwen3_tts/voice_runner.py");
        let qwen_runner = Path::new(&voice.runner);
        if !qwen_runner.is_file() || fs::read_to_string(qwen_runner).ok().as_deref() != Some(qwen_source) {
            fs::write(qwen_runner, qwen_source)
                .with_context(|| format!("Não foi possível atualizar o executor Qwen em {}", qwen_runner.display()))?;
        }
        sync_text_normalization(qwen_runner)?;
        run_worker(Path::new(&voice.python), Path::new(&voice.runner), Path::new(&voice.model_path),
            Path::new(&voice.profile_path), request)?
    };
    if result.get("status").and_then(Value::as_str) != Some("completed") {
        bail!("Falha ao gerar prévia: {}", result.get("error").and_then(Value::as_str).unwrap_or("erro desconhecido"));
    }
    let metadata = fs::metadata(&output)
        .with_context(|| format!("O executor informou sucesso, mas não criou o arquivo de áudio: {}", output.display()))?;
    if metadata.len() <= 44 {
        bail!("A prévia foi criada, mas o arquivo WAV está vazio ou incompleto ({} bytes).", metadata.len());
    }
    let mut header = [0u8; 12];
    fs::File::open(&output)?.read_exact(&mut header)
        .context("Não foi possível validar o cabeçalho do áudio gerado")?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        bail!("O arquivo gerado não possui um cabeçalho WAV válido.");
    }
    let saved = SavedAudio {
        id: item_id,
        title: if title.trim().is_empty() { format!("{} — {}", voice.name, created_at) } else { title.trim().to_owned() },
        voice_id: voice.id.clone(),
        voice_name: voice.name.clone(),
        model_id: voice.model_id.clone(),
        language: language.to_owned(),
        accent_instruction: accent_instruction.to_owned(),
        text: text.to_owned(),
        path: output.display().to_string(),
        created_at,
        size_bytes: metadata.len(),
    };
    let mut audio_registry = read_audio_registry(&root)?;
    audio_registry.schema_version = "1.0".into();
    audio_registry.items.insert(0, saved);
    write_audio_registry(&root, &audio_registry)?;
    Ok(output.display().to_string())
}

pub fn list_audio() -> Result<Vec<SavedAudio>> {
    let root = root()?;
    let registry = read_audio_registry(&root)?;
    Ok(registry.items.into_iter().filter(|item| Path::new(&item.path).is_file()).collect())
}

pub fn rename_audio(id: &str, title: &str) -> Result<()> {
    if title.trim().is_empty() || title.chars().count() > 120 { bail!("O nome deve ter entre 1 e 120 caracteres."); }
    let root = root()?;
    let mut registry = read_audio_registry(&root)?;
    let item = registry.items.iter_mut().find(|item| item.id == id).ok_or_else(|| anyhow!("Áudio não encontrado."))?;
    item.title = title.trim().to_owned();
    write_audio_registry(&root, &registry)
}

pub fn delete_audio(id: &str) -> Result<()> {
    let root = root()?;
    let mut registry = read_audio_registry(&root)?;
    let index = registry.items.iter().position(|item| item.id == id).ok_or_else(|| anyhow!("Áudio não encontrado."))?;
    let item = registry.items.remove(index);
    let path = PathBuf::from(&item.path);
    if path.exists() { fs::remove_file(&path).context("Não foi possível excluir o arquivo de áudio.")?; }
    write_audio_registry(&root, &registry)
}

pub(crate) fn config_for_consumers(root: &Path) -> Result<Value> {
    let registry = read_registry(root)?;
    let available: Vec<Value> = registry.voices.iter().map(|voice| json!({
        "id": voice.id, "name": voice.name, "profile_path": voice.profile_path,
        "runtime_path": voice.runtime_path, "model_path": voice.model_path,
        "runner": voice.runner, "python": voice.python, "model_id": voice.model_id, "reference_language": voice.reference_language, "instruct": voice.instruct
    })).collect();
    Ok(json!({ "default": registry.default_voice_id, "available": available }))
}


pub(crate) fn ensure_voice_design_runtime(root: &Path) -> Result<PathBuf> {
    let runtime = ensure_runtime(root)?;
    let manifest: Value = serde_json::from_slice(&fs::read(runtime.join("runtime.json"))?)?;
    let python = PathBuf::from(manifest.get("python").and_then(Value::as_str).ok_or_else(|| anyhow!("Runtime sem Python"))?);
    let model = root.join("models/qwen3-tts-voice-design/1.7B-VoiceDesign");
    let cache = super::manager::huggingface_hub_cache()?;
    fs::create_dir_all(&model)?;
    fs::create_dir_all(&cache)?;
    let model_config = model.join("config.json");
    let model_weights = model.join("model.safetensors");
    let model_index = model.join("model.safetensors.index.json");
    if !model_config.is_file() || !(model_weights.is_file() || model_index.is_file()) {
        super::dependency_queue::report_install_progress(5, "Baixando ou retomando Qwen3-TTS 1.7B VoiceDesign")?;
        let script = "import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id='Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign', local_dir=sys.argv[1], cache_dir=sys.argv[2])";
        let mut child = silent_command(&python).arg("-c").arg(script).arg(&model).arg(&cache)
            .env("HF_HUB_DISABLE_TELEMETRY", "1").stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().context("Não foi possível iniciar o download do Qwen3-TTS VoiceDesign")?;
        loop {
            if super::dependency_queue::cancel_requested() { let _ = child.kill(); let _ = child.wait(); bail!("Operação cancelada pelo usuário."); }
            if let Some(status) = child.try_wait()? {
                if !status.success() { bail!("Falha ao baixar o modelo Qwen3-TTS VoiceDesign (código {status})."); }
                break;
            }
            thread::sleep(Duration::from_secs(1));
            super::dependency_queue::report_install_activity("Baixando Qwen3-TTS 1.7B VoiceDesign", directory_size(&model), 0)?;
        }
    }
    if !model_config.is_file() || !(model_weights.is_file() || model_index.is_file()) {
        bail!(
            "O download do VoiceDesign terminou incompleto. Arquivos verificados: config.json={}, model.safetensors={}, model.safetensors.index.json={}.",
            model_config.is_file(),
            model_weights.is_file(),
            model_index.is_file(),
        );
    }
    super::dependency_queue::report_install_progress(100, "Qwen3-TTS VoiceDesign pronto")?;
    // Callers need the runtime directory (runtime.json, Python and worker),
    // not the model directory downloaded above.
    Ok(runtime)
}

pub(crate) fn ensure_runtime(root: &Path) -> Result<PathBuf> {
    super::dependency_queue::report_install_progress(5, "Preparando o runtime Qwen3-TTS Base para clonagem")?;
    let runtime = root.join("runtimes/qwen3-tts-clone");
    let model = root.join("models/qwen3-tts-clone/1.7B-Base");
    let cache = super::manager::huggingface_hub_cache()?;
    fs::create_dir_all(&runtime)?; fs::create_dir_all(&model)?; fs::create_dir_all(&cache)?;
    let python = super::dependency_manager::ensure_runtime_venv(&runtime)
        .context("Não foi possível preparar o ambiente Python 3.12 do Qwen3-TTS Base")?;
    let cpu_check = "import torch; assert torch.version.cuda is None and not torch.cuda.is_available()";
    let check = silent_command(&python).args(["-c", cpu_check]).status().map(|s| s.success()).unwrap_or(false);
    if !check {
        run_cancellable(silent_command(&python).args(["-m", "pip", "install", "--upgrade", "pip"]), "preparação do pip")
            .context("Falha ao preparar pip para Qwen3-TTS Base.")?;
        run_cancellable(silent_command(&python).args(["-m", "pip", "install", "--force-reinstall", "torch==2.8.0", "torchaudio==2.8.0", "--index-url", "https://download.pytorch.org/whl/cpu"]), "instalação do PyTorch CPU")
            .context("Falha ao instalar PyTorch CPU para Qwen3-TTS Base.")?;
    }
    let package_check = silent_command(&python).args([
        "-c",
        "import importlib.metadata as m; import qwen_tts, soundfile; assert m.version('qwen-tts') == '0.1.1'",
    ]).status().map(|s| s.success()).unwrap_or(false);
    if !package_check {
        super::dependency_queue::report_install_progress(42, "Instalando Qwen3-TTS Base e dependências de áudio")?;
        run_cancellable(silent_command(&python).args(["-m", "pip", "install", "qwen-tts==0.1.1", "soundfile"]), "instalação do Qwen3-TTS e dependências")
            .context("Falha ao instalar qwen-tts e soundfile.")?;
    }
    let pedalboard_available = silent_command(&python)
        .args(["-c", "import pedalboard"])
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    if !pedalboard_available {
        super::dependency_queue::report_install_progress(48, "Instalando o processador de efeitos de áudio")?;
        run_cancellable(
            silent_command(&python).args(["-m", "pip", "install", "pedalboard>=0.9,<1"]),
            "instalação do processador de efeitos",
        )
        .context("Falha ao instalar o processador de efeitos de áudio.")?;
    }
    let cpu_still_valid = silent_command(&python).args(["-c", cpu_check]).status().map(|s| s.success()).unwrap_or(false);
    if !cpu_still_valid {
        super::dependency_queue::report_install_progress(58, "Restaurando PyTorch CPU após instalar o Qwen3-TTS")?;
        run_cancellable(silent_command(&python).args(["-m", "pip", "install", "--force-reinstall", "torch==2.8.0", "torchaudio==2.8.0", "--index-url", "https://download.pytorch.org/whl/cpu"]), "restauração do PyTorch CPU")
            .context("Falha ao restaurar PyTorch CPU.")?;
    }
    let model_config = model.join("config.json");
    let model_weights = model.join("model.safetensors");
    let model_index = model.join("model.safetensors.index.json");
    if !model_config.is_file() || !(model_weights.is_file() || model_index.is_file()) {
        super::dependency_queue::report_install_progress(0, "Baixando o modelo oficial Qwen3-TTS 1.7B Base")?;
        let script = "import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id='Qwen/Qwen3-TTS-12Hz-1.7B-Base', local_dir=sys.argv[1], cache_dir=sys.argv[2])";
        let mut child = silent_command(&python)
            .arg("-c").arg(script).arg(&model).arg(&cache)
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
            .stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().context("Não foi possível iniciar o download do modelo Qwen3-TTS Base")?;
        let mut previous_bytes = directory_size(&model);
        let mut previous_at = Instant::now();
        loop {
            if super::dependency_queue::cancel_requested() {
                let _ = child.kill();
                let _ = child.wait();
                bail!("Operação cancelada pelo usuário.");
            }
            if let Some(status) = child.try_wait()? {
                if !status.success() { bail!("Falha ao baixar o modelo Qwen3-TTS 1.7B Base (código {status})."); }
                break;
            }
            thread::sleep(Duration::from_secs(1));
            let now = Instant::now();
            let downloaded = directory_size(&model);
            let elapsed = now.duration_since(previous_at).as_secs_f64().max(0.001);
            let speed = (downloaded.saturating_sub(previous_bytes) as f64 / elapsed) as u64;
            super::dependency_queue::report_install_activity(
                "Baixando o modelo oficial Qwen3-TTS 1.7B Base",
                downloaded,
                speed,
            )?;
            previous_bytes = downloaded;
            previous_at = now;
        }
    }
    if !model_config.is_file() || !(model_weights.is_file() || model_index.is_file()) {
        bail!("O download do Qwen3-TTS Base terminou sem todos os arquivos do modelo.");
    }
    super::dependency_queue::report_install_progress(94, "Preparando o executor de clonagem de voz")?;
    let runner = runtime.join("voice_runner.py");
    let source = include_str!("assets/qwen3_tts/voice_runner.py");
    fs::write(&runner, source)?;
    let manifest = json!({"schemaVersion":"1.0","runtime":"qwen3-tts-clone","python":python,"runner":runner,"device":"cpu","dtype":"float32","modelId":MODEL_ID,"model":model,"supportsVoiceCloning":true});
    fs::write(runtime.join("runtime.json"), serde_json::to_vec_pretty(&manifest)?)?;
    super::dependency_queue::report_install_progress(100, "Qwen3-TTS Base pronto para criar perfis de voz")?;
    Ok(runtime)
}
