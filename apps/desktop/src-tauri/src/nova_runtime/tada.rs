use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    io::Read,
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const RUNTIME_ID: &str = "tada-3b-ml";
const MODEL_REPO: &str = "HumeAI/tada-3b-ml";
const CODEC_REPO: &str = "HumeAI/tada-codec";
const TOKENIZER_REPO: &str = "unsloth/Llama-3.2-1B";
static OPERATION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TadaStatus {
    pub installed: bool,
    pub runtime_ready: bool,
    pub model_ready: bool,
    pub codec_ready: bool,
    pub tokenizer_ready: bool,
    pub runtime_path: String,
    pub model_path: String,
    pub codec_path: String,
    pub tokenizer_path: String,
    pub disk_usage_bytes: u64,
    pub model_id: &'static str,
}

fn paths() -> Result<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    let root = super::manager::root()?;
    Ok((
        root.join("runtimes/tada-3b-ml"),
        root.join("models/tada-3b-ml"),
        root.join("models/tada-codec"),
        root.join("models/tada-tokenizer"),
    ))
}

fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0; };
    entries.filter_map(Result::ok).map(|entry| {
        let path = entry.path();
        if path.is_dir() { directory_size(&path) }
        else { entry.metadata().map(|metadata| metadata.len()).unwrap_or(0) }
    }).sum()
}

fn has_weights(path: &Path) -> bool {
    path.join("config.json").is_file()
        && (path.join("model.safetensors").is_file()
            || path.join("model.safetensors.index.json").is_file())
}

pub fn status() -> Result<TadaStatus> {
    let (runtime, model, codec, tokenizer) = paths()?;
    let runtime_ready = runtime.join("venv").is_dir()
        && runtime.join("voice_runner.py").is_file()
        && runtime.join("manifest.json").is_file();
    let model_ready = has_weights(&model);
    let codec_ready = codec.join("encoder").join("config.json").is_file()
        && (codec.join("encoder").join("model.safetensors").is_file()
            || codec.join("encoder").join("model.safetensors.index.json").is_file());
    let tokenizer_ready = tokenizer.join("tokenizer.json").is_file()
        && tokenizer.join("tokenizer_config.json").is_file();
    let disk_usage_bytes = directory_size(&runtime) + directory_size(&model)
        + directory_size(&codec) + directory_size(&tokenizer);
    Ok(TadaStatus {
        installed: runtime_ready && model_ready && codec_ready && tokenizer_ready,
        runtime_ready, model_ready, codec_ready, tokenizer_ready,
        runtime_path: runtime.to_string_lossy().into_owned(),
        model_path: model.to_string_lossy().into_owned(),
        codec_path: codec.to_string_lossy().into_owned(),
        tokenizer_path: tokenizer.to_string_lossy().into_owned(),
        disk_usage_bytes,
        model_id: MODEL_REPO,
    })
}

fn report(message: &str) -> Result<()> {
    super::dependency_queue::report_operation_log(message)?;
    super::dependency_queue::report_install_progress(0, message)?;
    Ok(())
}

fn run_checked(command: &mut Command, label: &str) -> Result<()> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().with_context(|| format!("Não foi possível iniciar {label}"))?;
    let stdout_reader = child.stdout.take().map(|mut pipe| thread::spawn(move || {
        let mut output = String::new();
        let _ = pipe.read_to_string(&mut output);
        output
    }));
    let stderr_reader = child.stderr.take().map(|mut pipe| thread::spawn(move || {
        let mut output = String::new();
        let _ = pipe.read_to_string(&mut output);
        output
    }));
    let started = Instant::now();
    let status = loop {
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
    let stdout = stdout_reader.and_then(|reader| reader.join().ok()).unwrap_or_default();
    let stderr = stderr_reader.and_then(|reader| reader.join().ok()).unwrap_or_default();
    let _ = super::dependency_queue::report_process_finished();
    let details = if !stderr.trim().is_empty() { stderr.trim() } else { stdout.trim() };
    for line in details.lines().rev().take(12).rev() {
        let _ = super::dependency_queue::report_install_log("stderr", line);
    }
    if !status.success() {
        let detail = details.chars().rev().take(5000).collect::<String>().chars().rev().collect::<String>();
        bail!("{label} falhou (código {}). {}", status.code().unwrap_or(-1),
            if detail.trim().is_empty() { "Sem diagnóstico adicional.".to_owned() } else { detail });
    }
    Ok(())
}

pub fn install() -> Result<TadaStatus> {
    let _guard = OPERATION_LOCK.lock().map_err(|_| anyhow!("Uma operação TADA já está em andamento."))?;
    let (runtime, model, codec, tokenizer) = paths()?;
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(&model)?;
    fs::create_dir_all(&codec)?;
    fs::create_dir_all(&tokenizer)?;
    super::dependency_queue::begin_operation();

    let result = (|| -> Result<()> {
        report("Preparando ambiente Python isolado do TADA 3B")?;
        let interpreter = super::dependency_manager::ensure_runtime_venv(&runtime)?;
        let python = interpreter.to_string_lossy().into_owned();

        let torch_check = "import torch, torchaudio, torchvision; assert torch.__version__.startswith('2.8.') and torchaudio.__version__.startswith('2.8.') and torchvision.__version__.startswith('0.23.')";
        let check = Command::new(&interpreter).args(["-c", torch_check]).output();
        if !check.is_ok_and(|output| output.status.success()) {
            report("Instalando PyTorch e torchaudio para CPU no ambiente exclusivo do TADA")?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install", "--upgrade", "pip"
                ]),
                "preparação do pip TADA",
            )?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install", "--index-url",
                    "https://download.pytorch.org/whl/cpu",
                    "torch==2.8.0", "torchaudio==2.8.0", "torchvision==0.23.0"
                ]),
                "instalação PyTorch CPU TADA",
            )?;
        }

        let packages_check = "import numpy, soundfile, huggingface_hub, transformers, accelerate, tada";
        let check = Command::new(&interpreter).args(["-c", packages_check]).output();
        if !check.is_ok_and(|output| output.status.success()) {
            report("Instalando dependências do TADA sem alterar o ambiente Qwen")?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install",
                    "numpy>=1.24,<2", "soundfile>=0.12",
                    "huggingface_hub>=0.20", "transformers>=4.36,<=4.57.6",
                    "accelerate>=0.26", "safetensors>=0.4", "librosa>=0.10"
                ]),
                "instalação das dependências TADA",
            )?;
        }

        let tada_check = "import tada, torchvision";
        let check = Command::new(&interpreter).args(["-c", tada_check]).output();
        if !check.is_ok_and(|output| output.status.success()) {
            report("Instalando hume-tada no ambiente isolado")?;
            run_checked(
                Command::new(&interpreter).args(["-m", "pip", "install", "--no-deps", "hume-tada"]),
                "instalação hume-tada",
            )?;
        }

        let runner = runtime.join("voice_runner.py");
        let source = include_str!("assets/tada/voice_runner.py");
        fs::write(&runner, source)?;

        let script = r#"import sys
from huggingface_hub import snapshot_download
jobs = [
    (sys.argv[1], sys.argv[2], ["*.safetensors", "*.json", "*.txt", "*.bin", "*.model"]),
    (sys.argv[3], sys.argv[4], ["*.safetensors", "*.json", "*.txt", "*.bin"]),
    (sys.argv[5], sys.argv[6], ["tokenizer*", "special_tokens*"]),
]
for repo, target, patterns in jobs:
    print("Baixando " + repo, flush=True)
    snapshot_download(repo_id=repo, local_dir=target, allow_patterns=patterns)
"#;
        report("Baixando modelo TADA 3B, codec de áudio e tokenizer. O download é grande e pode ser retomado.")?;
        run_checked(
            Command::new(&interpreter).args([
                "-c", script,
                MODEL_REPO, model.to_str().unwrap_or_default(),
                CODEC_REPO, codec.to_str().unwrap_or_default(),
                TOKENIZER_REPO, tokenizer.to_str().unwrap_or_default()
            ]),
            "download dos recursos TADA",
        )?;

        if !has_weights(&model) || !codec.join("encoder").join("config.json").is_file()
            || !tokenizer.join("tokenizer.json").is_file()
        {
            bail!("Os arquivos baixados do TADA não passaram na validação de integridade.");
        }
        fs::write(runtime.join("manifest.json"), serde_json::to_vec_pretty(&serde_json::json!({
            "schemaVersion": "1.0",
            "engine": RUNTIME_ID,
            "python": python,
            "runner": runner,
            "model": model,
            "codec": codec,
            "tokenizer": tokenizer,
            "device": "cpu",
            "license": "Llama 3.2 Community License"
        }))?)?;
        Ok(())
    })();

    match result {
        Ok(()) => {
            super::dependency_queue::mark_operation_completed("TADA 3B Multilingual instalado e validado")?;
            status()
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

pub fn uninstall() -> Result<()> {
    let _guard = OPERATION_LOCK.lock().map_err(|_| anyhow!("Uma operação TADA já está em andamento."))?;
    let queue = super::dependency_queue::status()?;
    let active = matches!(queue.get("status").and_then(serde_json::Value::as_str), Some("installing" | "queued" | "running" | "cancelling"));
    let owner_pid = queue.get("processId").and_then(serde_json::Value::as_u64);
    if active && owner_pid != Some(std::process::id() as u64) {
        bail!("Não é possível remover o TADA enquanto existe outro processamento ativo.");
    }
    let (runtime, model, codec, tokenizer) = paths()?;
    report("Removendo somente os recursos exclusivos do TADA 3B")?;
    for path in [&runtime, &model, &codec, &tokenizer] {
        if path.exists() {
            fs::remove_dir_all(path).with_context(|| format!("Não foi possível remover {}", path.display()))?;
        }
    }
    super::dependency_queue::mark_operation_completed("Recursos do TADA removidos. Perfis e projetos foram preservados.")
}

pub fn unload() -> Result<String> {
    // Nova launches a short-lived Python worker per inference task. The process
    // exits after generation, so model RAM is already released automatically.
    Ok("O TADA não mantém um processo residente. A memória é liberada ao terminar cada execução.".into())
}
