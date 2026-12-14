//! Optional extra voice engines that live next to Qwen and TADA.
//!
//! Both engines are strictly opt-in: nothing is downloaded until the user
//! installs them from the Audio Studio, synthesis is offline afterwards, and
//! removing an engine preserves voice profiles and saved audio.
//!
//! - Kokoro-82M (`kokoro-82m`): preset voices, including native pt-BR
//!   (pf_dora, pm_alex, pm_santa) and en-US/en-GB, via kokoro-onnx on CPU.
//! - Chatterbox Multilingual pt-BR (`chatterbox-pt-br`): zero-shot cloning
//!   with the dedicated Brazilian Portuguese finetune, next to TADA.

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

pub const KOKORO_ENGINE_ID: &str = "kokoro-82m";
pub const KOKORO_MODEL_ID: &str = "hexgrad/Kokoro-82M";
pub const CHATTERBOX_ENGINE_ID: &str = "chatterbox-pt-br";
pub const CHATTERBOX_MODEL_ID: &str = "ResembleAI/Chatterbox-Multilingual-pt-br";

static OPERATION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraEngineStatus {
    pub engine_id: &'static str,
    pub installed: bool,
    pub runtime_ready: bool,
    pub model_ready: bool,
    pub runtime_path: String,
    pub model_path: String,
    pub disk_usage_bytes: u64,
    pub model_id: &'static str,
}

fn paths(engine_id: &str) -> Result<(PathBuf, PathBuf)> {
    let root = super::manager::root()?;
    Ok(match engine_id {
        KOKORO_ENGINE_ID => (root.join("runtimes/kokoro-82m"), root.join("models/kokoro-82m")),
        CHATTERBOX_ENGINE_ID => (
            root.join("runtimes/chatterbox-pt-br"),
            root.join("models/chatterbox-pt-br"),
        ),
        _ => bail!("Motor de voz adicional desconhecido: {engine_id}"),
    })
}

fn model_id(engine_id: &str) -> &'static str {
    if engine_id == KOKORO_ENGINE_ID { KOKORO_MODEL_ID } else { CHATTERBOX_MODEL_ID }
}

fn runner_source(engine_id: &str) -> &'static str {
    if engine_id == KOKORO_ENGINE_ID {
        include_str!("assets/kokoro_tts/voice_runner.py")
    } else {
        include_str!("assets/chatterbox/voice_runner.py")
    }
}

fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0; };
    entries.filter_map(Result::ok).map(|entry| {
        let path = entry.path();
        if path.is_dir() { directory_size(&path) }
        else { entry.metadata().map(|metadata| metadata.len()).unwrap_or(0) }
    }).sum()
}

fn model_ready(engine_id: &str, model: &Path) -> bool {
    match engine_id {
        KOKORO_ENGINE_ID => {
            model.join("kokoro-v1.0.onnx").is_file() && model.join("voices-v1.0.bin").is_file()
        }
        _ => {
            // Chatterbox checkpoint directories ship several .safetensors/.pt
            // shards; require at least one substantial weight file.
            let Ok(entries) = fs::read_dir(model) else { return false; };
            entries.filter_map(Result::ok).any(|entry| {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                (name.ends_with(".safetensors") || name.ends_with(".pt"))
                    && entry.metadata().map(|metadata| metadata.len() > 1_000_000).unwrap_or(false)
            })
        }
    }
}

pub fn status(engine_id: &str) -> Result<ExtraEngineStatus> {
    let (runtime, model) = paths(engine_id)?;
    let runtime_ready = runtime.join("venv").is_dir()
        && runtime.join("voice_runner.py").is_file()
        && runtime.join("manifest.json").is_file();
    let ready = model_ready(engine_id, &model);
    Ok(ExtraEngineStatus {
        engine_id: if engine_id == KOKORO_ENGINE_ID { KOKORO_ENGINE_ID } else { CHATTERBOX_ENGINE_ID },
        installed: runtime_ready && ready,
        runtime_ready,
        model_ready: ready,
        runtime_path: runtime.to_string_lossy().into_owned(),
        model_path: model.to_string_lossy().into_owned(),
        disk_usage_bytes: directory_size(&runtime) + directory_size(&model),
        model_id: model_id(engine_id),
    })
}

/// Keeps the installed worker and shared text normalization in sync with the
/// bundled assets after app updates. Returns (python, runner, model).
pub fn runtime_paths(engine_id: &str) -> Result<(PathBuf, PathBuf, PathBuf)> {
    let current = status(engine_id)?;
    if !current.installed {
        bail!("O motor {} ainda não está instalado. Instale-o em Audio Studio > Motores de voz.", engine_id);
    }
    let (runtime, model) = paths(engine_id)?;
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read(runtime.join("manifest.json")).context("Manifesto do motor de voz não encontrado")?,
    )?;
    let python = PathBuf::from(
        manifest.get("python").and_then(serde_json::Value::as_str)
            .ok_or_else(|| anyhow!("Runtime sem caminho do Python"))?,
    );
    let runner = runtime.join("voice_runner.py");
    sync_runner_files(engine_id, &runtime)?;
    Ok((python, runner, model))
}

fn sync_runner_files(engine_id: &str, runtime: &Path) -> Result<()> {
    fs::create_dir_all(runtime)?;
    let runner = runtime.join("voice_runner.py");
    let source = runner_source(engine_id);
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(source) {
        fs::write(&runner, source)?;
    }
    let normalization = runtime.join("text_normalization.py");
    let normalization_source = include_str!("assets/shared/text_normalization.py");
    if !normalization.is_file()
        || fs::read_to_string(&normalization).ok().as_deref() != Some(normalization_source)
    {
        fs::write(&normalization, normalization_source)?;
    }
    Ok(())
}

fn report(message: &str) -> Result<()> {
    super::dependency_queue::report_operation_log(message)?;
    super::dependency_queue::report_install_progress(0, message)?;
    Ok(())
}

fn python_script_succeeds(python: &Path, script: &str) -> bool {
    let mut command = Command::new(python);
    command.args(["-c", script]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.output().is_ok_and(|output| output.status.success())
}

fn run_checked(command: &mut Command, label: &str) -> Result<()> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let _ = super::manager::configure_huggingface_command(command);
    command.env("HF_HUB_DISABLE_TELEMETRY", "1");
    let mut child = command.spawn().with_context(|| format!("Não foi possível iniciar {label}"))?;
    let (sender, receiver) = mpsc::channel::<(&'static str, String)>();
    let stdout_reader = child.stdout.take().map(|mut pipe| {
        let sender = sender.clone();
        thread::spawn(move || {
            let mut buffer = [0u8; 2048];
            loop {
                match pipe.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => if sender.send(("stdout", String::from_utf8_lossy(&buffer[..count]).into_owned())).is_err() { break; }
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
                    Ok(count) => if sender.send(("stderr", String::from_utf8_lossy(&buffer[..count]).into_owned())).is_err() { break; }
                }
            }
        })
    });
    drop(sender);
    let started = Instant::now();
    let mut diagnostics = String::new();
    let status = loop {
        while let Ok((channel, chunk)) = receiver.try_recv() {
            let chunk = chunk.trim();
            if !chunk.is_empty() {
                let _ = super::dependency_queue::report_install_log(channel, chunk);
                diagnostics.push_str(chunk);
                diagnostics.push('\n');
                if diagnostics.len() > 12000 {
                    let excess = diagnostics.len() - 12000;
                    diagnostics.drain(..excess);
                }
            }
        }
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(reader) = stdout_reader { let _ = reader.join(); }
            if let Some(reader) = stderr_reader { let _ = reader.join(); }
            let _ = super::dependency_queue::report_process_finished();
            bail!("Operação cancelada pelo usuário durante {label}.");
        }
        if let Some(status) = child.try_wait()? { break status; }
        let _ = super::dependency_queue::report_process_activity(label, started.elapsed().as_secs());
        thread::sleep(Duration::from_millis(500));
    };
    if let Some(reader) = stdout_reader { let _ = reader.join(); }
    if let Some(reader) = stderr_reader { let _ = reader.join(); }
    while let Ok((channel, chunk)) = receiver.try_recv() {
        let chunk = chunk.trim();
        if !chunk.is_empty() {
            let _ = super::dependency_queue::report_install_log(channel, chunk);
            diagnostics.push_str(chunk);
            diagnostics.push('\n');
        }
    }
    let _ = super::dependency_queue::report_process_finished();
    if !status.success() {
        let detail: String = diagnostics.chars().rev().take(8000).collect::<String>().chars().rev().collect();
        bail!("{label} falhou (código {}). {}", status.code().unwrap_or(-1),
            if detail.trim().is_empty() { "Sem diagnóstico adicional.".to_owned() } else { detail });
    }
    Ok(())
}

pub fn install(engine_id: &str) -> Result<ExtraEngineStatus> {
    let _guard = OPERATION_LOCK.lock().map_err(|_| anyhow!("Uma instalação de motor de voz já está em andamento."))?;
    let (runtime, model) = paths(engine_id)?;
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(&model)?;
    let label = if engine_id == KOKORO_ENGINE_ID { "Kokoro-82M" } else { "Chatterbox pt-BR" };
    let result = (|| -> Result<()> {
        report(&format!("Preparando ambiente Python isolado do {label}"))?;
        let interpreter = super::dependency_manager::ensure_runtime_venv(&runtime)?;
        run_checked(
            Command::new(&interpreter).args(["-m", "pip", "install", "--upgrade", "pip"]),
            &format!("preparação do pip {label}"),
        )?;
        if engine_id == KOKORO_ENGINE_ID {
            if !python_script_succeeds(&interpreter, "import kokoro_onnx, soundfile") {
                report("Instalando kokoro-onnx (ONNX Runtime, sem PyTorch)")?;
                run_checked(
                    Command::new(&interpreter).args([
                        "-m", "pip", "install", "kokoro-onnx>=0.4", "soundfile>=0.12",
                    ]),
                    "instalação do kokoro-onnx",
                )?;
            }
            if !model_ready(engine_id, &model) {
                report("Baixando o modelo Kokoro-82M e o pacote de vozes (~340 MB, uma única vez)")?;
                let script = r#"import sys, urllib.request
from pathlib import Path
target = Path(sys.argv[1]); target.mkdir(parents=True, exist_ok=True)
base = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/"
for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
    destination = target / name
    if destination.is_file() and destination.stat().st_size > 1_000_000:
        continue
    print("Baixando " + name, flush=True)
    temporary = destination.with_suffix(destination.suffix + ".part")
    urllib.request.urlretrieve(base + name, temporary)
    temporary.replace(destination)
"#;
                run_checked(
                    Command::new(&interpreter).args(["-c", script, model.to_str().unwrap_or_default()]),
                    "download do modelo Kokoro-82M",
                )?;
            }
        } else {
            // Default stays CPU; NOVA_TTS_GPU=1 at install time opts in to
            // the CUDA wheel so the runner's CUDA detection can activate.
            let gpu_requested = super::voices::gpu_install_requested();
            let torch_check = if gpu_requested {
                "import torch; assert torch.cuda.is_available()"
            } else {
                "import torch; assert torch.version.cuda is None"
            };
            if !python_script_succeeds(&interpreter, torch_check) {
                report(if gpu_requested {
                    "Instalando PyTorch CUDA (GPU) no ambiente exclusivo do Chatterbox"
                } else {
                    "Instalando PyTorch para CPU no ambiente exclusivo do Chatterbox"
                })?;
                run_checked(
                    Command::new(&interpreter).args([
                        "-m", "pip", "install", "--index-url",
                        if gpu_requested { "https://download.pytorch.org/whl/cu128" } else { "https://download.pytorch.org/whl/cpu" },
                        "torch==2.8.0", "torchaudio==2.8.0",
                    ]),
                    if gpu_requested { "instalação PyTorch CUDA Chatterbox" } else { "instalação PyTorch CPU Chatterbox" },
                )?;
            }
            if !python_script_succeeds(&interpreter, "import chatterbox.mtl_tts, soundfile") {
                report("Instalando chatterbox-tts sem alterar os ambientes Qwen/TADA")?;
                run_checked(
                    Command::new(&interpreter).args([
                        "-m", "pip", "install", "chatterbox-tts", "soundfile>=0.12",
                    ]),
                    "instalação do chatterbox-tts",
                )?;
            }
            if !model_ready(engine_id, &model) {
                report("Baixando o finetune Chatterbox Multilingual pt-BR (pode ser retomado)")?;
                let script = r#"import sys
from huggingface_hub import snapshot_download
print("Baixando ResembleAI/Chatterbox-Multilingual-pt-br", flush=True)
snapshot_download(repo_id="ResembleAI/Chatterbox-Multilingual-pt-br", local_dir=sys.argv[1])
"#;
                run_checked(
                    Command::new(&interpreter).args(["-c", script, model.to_str().unwrap_or_default()]),
                    "download do modelo Chatterbox pt-BR",
                )?;
            }
        }
        if !model_ready(engine_id, &model) {
            bail!("Os arquivos baixados do {label} não passaram na validação de integridade.");
        }
        sync_runner_files(engine_id, &runtime)?;
        report(&format!("Validando o runtime do {label}"))?;
        let validation = if engine_id == KOKORO_ENGINE_ID {
            "import kokoro_onnx, soundfile"
        } else {
            "import chatterbox.mtl_tts, soundfile"
        };
        run_checked(
            Command::new(&interpreter).args(["-c", validation]),
            &format!("validação do runtime {label}"),
        )?;
        fs::write(runtime.join("manifest.json"), serde_json::to_vec_pretty(&serde_json::json!({
            "schemaVersion": "1.0",
            "engine": engine_id,
            "python": interpreter.to_string_lossy(),
            "runner": runtime.join("voice_runner.py"),
            "model": model,
            "device": if engine_id == CHATTERBOX_ENGINE_ID && super::voices::gpu_install_requested() { "cuda" } else { "cpu" },
            "license": if engine_id == KOKORO_ENGINE_ID { "Apache-2.0" } else { "MIT" },
        }))?)?;
        Ok(())
    })();
    match result {
        Ok(()) => {
            super::dependency_queue::mark_operation_completed(&format!("{label} instalado e validado"))?;
            status(engine_id)
        }
        Err(error) => {
            if super::dependency_queue::cancel_requested() {
                let _ = super::dependency_queue::mark_cancelled();
            } else {
                let _ = super::dependency_queue::set_failure(&format!("{error:#}"));
            }
            Err(error)
        }
    }
}

pub fn uninstall(engine_id: &str) -> Result<()> {
    let _guard = OPERATION_LOCK.lock().map_err(|_| anyhow!("Uma operação de motor de voz já está em andamento."))?;
    let label = if engine_id == KOKORO_ENGINE_ID { "Kokoro-82M" } else { "Chatterbox pt-BR" };
    let (runtime, model) = paths(engine_id)?;
    // A persistent worker holds the runtime's Python/model files open;
    // stop it first or removal fails on Windows with locked files.
    super::voices::shutdown_persistent_workers_matching(&runtime.to_string_lossy());
    report(&format!("Removendo somente os recursos exclusivos do {label}"))?;
    for path in [&runtime, &model] {
        if path.exists() {
            fs::remove_dir_all(path)
                .with_context(|| format!("Não foi possível remover {}", path.display()))?;
        }
    }
    super::dependency_queue::mark_operation_completed(
        &format!("Recursos do {label} removidos. Perfis e projetos foram preservados."),
    )
}
