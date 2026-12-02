use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    io::Read,
    sync::{atomic::{AtomicBool, Ordering}, mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

const RUNTIME_ID: &str = "tada-3b-ml";
const MODEL_REPO: &str = "HumeAI/tada-3b-ml";
const CODEC_REPO: &str = "HumeAI/tada-codec";
const TOKENIZER_REPO: &str = "unsloth/Llama-3.2-1B";
static OPERATION_LOCK: Mutex<()> = Mutex::new(());
static TADA_ACTIVE: AtomicBool = AtomicBool::new(false);

pub struct TadaActivityGuard;

impl Drop for TadaActivityGuard {
    fn drop(&mut self) { TADA_ACTIVE.store(false, Ordering::SeqCst); }
}

pub fn begin_activity() -> Result<TadaActivityGuard> {
    let _lock = OPERATION_LOCK.lock().map_err(|_| anyhow!("O gerenciador TADA está ocupado."))?;
    if !status()?.installed {
        bail!("Os recursos do TADA não estão instalados ou estão incompletos. Reinstale o motor.");
    }
    TADA_ACTIVE.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| anyhow!("O TADA já está executando outra tarefa."))?;
    Ok(TadaActivityGuard)
}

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
    if !path.join("config.json").is_file() {
        return false;
    }
    if path.join("model.safetensors").is_file() {
        return true;
    }
    let index_path = path.join("model.safetensors.index.json");
    let Ok(index) = fs::read(&index_path) else { return false; };
    let Ok(index): std::result::Result<serde_json::Value, _> = serde_json::from_slice(&index) else {
        return false;
    };
    let Some(weight_map) = index.get("weight_map").and_then(serde_json::Value::as_object) else {
        return false;
    };
    let shards = weight_map.values().filter_map(serde_json::Value::as_str)
        .collect::<std::collections::BTreeSet<_>>();
    !shards.is_empty() && shards.iter().all(|shard| path.join(*shard).is_file())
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

pub fn status() -> Result<TadaStatus> {
    let (runtime, model, codec, tokenizer) = paths()?;
    let runtime_ready = runtime.join("venv").is_dir()
        && runtime.join("voice_runner.py").is_file()
        && runtime.join("manifest.json").is_file();
    let model_ready = has_weights(&model);
    let codec_ready = has_weights(&codec.join("encoder"));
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

fn run_checked(command: &mut Command, label: &str, track_download: bool) -> Result<()> {
    let (runtime, _, _, _) = paths()?;
    let hf_home = runtime.join("hf-home");
    let global_hub_cache = super::manager::huggingface_hub_cache()?;
    let hf_token_path = global_hub_cache.parent()
        .ok_or_else(|| anyhow!("Não foi possível resolver o diretório de autenticação Hugging Face"))?
        .join("token");
    command
        .env("PIP_CACHE_DIR", runtime.join("pip-cache"))
        .env("HF_HOME", &hf_home)
        .env("HF_HUB_CACHE", hf_home.join("hub"))
        .env("HUGGINGFACE_HUB_CACHE", hf_home.join("hub"))
        .env("HF_TOKEN_PATH", hf_token_path)
        .env("HF_HUB_DISABLE_TELEMETRY", "1")
        .stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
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
    let mut last_bytes = if track_download {
        let (_, model, codec, tokenizer) = paths()?;
        directory_size(&model) + directory_size(&codec) + directory_size(&tokenizer)
    } else { 0 };
    let mut last_at = Instant::now();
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

        if track_download {
            let (_, model, codec, tokenizer) = paths()?;
            let bytes = directory_size(&model) + directory_size(&codec) + directory_size(&tokenizer);
            let elapsed = last_at.elapsed().as_secs_f64().max(0.001);
            let speed = (bytes.saturating_sub(last_bytes) as f64 / elapsed) as u64;
            // The TADA 3B weights + codec are approximately 9 GB. Keep the
            // indicator capped below completion; validation determines 100%.
            let percent = ((bytes as f64 / 9_000_000_000.0) * 100.0).floor().clamp(0.0, 99.0) as u32;
            let detail = format!("Baixando recursos TADA · {:.2} GB recebidos (estimativa total ~9 GB)", bytes as f64 / 1_073_741_824.0);
            let _ = super::dependency_queue::report_package_download_progress(
                percent, &detail, Some(bytes), Some(speed),
            );
            last_bytes = bytes;
            last_at = Instant::now();
        } else {
            let _ = super::dependency_queue::report_process_activity(label, started.elapsed().as_secs());
        }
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

pub fn install() -> Result<TadaStatus> {
    let _guard = OPERATION_LOCK.lock().map_err(|_| anyhow!("Uma operação TADA já está em andamento."))?;
    let (runtime, model, codec, tokenizer) = paths()?;
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(&model)?;
    fs::create_dir_all(&codec)?;
    fs::create_dir_all(&tokenizer)?;
    let result = (|| -> Result<()> {
        report("Preparando ambiente Python isolado do TADA 3B")?;
        let interpreter = super::dependency_manager::ensure_runtime_venv(&runtime)?;
        let python = interpreter.to_string_lossy().into_owned();

        let torch_check = "import torch, torchaudio, torchvision; assert torch.version.cuda is None and not torch.cuda.is_available(); assert torch.__version__.startswith('2.8.') and torchaudio.__version__.startswith('2.8.') and torchvision.__version__.startswith('0.23.')";
        if !python_script_succeeds(&interpreter, torch_check) {
            report("Instalando PyTorch e torchaudio para CPU no ambiente exclusivo do TADA")?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install", "--upgrade", "pip"
                ]),
                "preparação do pip TADA", false,
            )?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install", "--index-url",
                    "https://download.pytorch.org/whl/cpu",
                    "torch==2.8.0", "torchaudio==2.8.0", "torchvision==0.23.0"
                ]),
                "instalação PyTorch CPU TADA", false,
            )?;
        }

        let packages_check = "import numpy, soundfile, huggingface_hub, transformers, accelerate, tada";
        if !python_script_succeeds(&interpreter, packages_check) {
            report("Instalando dependências do TADA sem alterar o ambiente Qwen")?;
            run_checked(
                Command::new(&interpreter).args([
                    "-m", "pip", "install",
                    "numpy>=1.24,<2", "soundfile>=0.12",
                    "huggingface_hub>=0.20", "transformers>=4.36,<=4.57.6",
                    "accelerate>=0.26", "safetensors>=0.4", "librosa>=0.10"
                ]),
                "instalação das dependências TADA", false,
            )?;
        }

        let tada_check = "import tada, torchvision";
        if !python_script_succeeds(&interpreter, tada_check) {
            report("Instalando hume-tada no ambiente isolado")?;
            run_checked(
                Command::new(&interpreter).args(["-m", "pip", "install", "--no-deps", "hume-tada"]),
                "instalação hume-tada", false,
            )?;
        }

        let pip_cache = runtime.join("pip-cache");
        if pip_cache.exists() { fs::remove_dir_all(&pip_cache)?; }

        let runner = runtime.join("voice_runner.py");
        let source = include_str!("assets/tada/voice_runner.py");
        fs::write(&runner, source)?;

        let script = r#"import sys
from huggingface_hub import snapshot_download
jobs = [
    (sys.argv[1], sys.argv[2], None),
    (sys.argv[3], sys.argv[4], None),
    (sys.argv[5], sys.argv[6], ["tokenizer*", "special_tokens*", "added_tokens.json", "config.json", "vocab.*", "merges.txt"]),
]
for repo, target, patterns in jobs:
    print("Baixando " + repo, flush=True)
    options = {} if patterns is None else {"allow_patterns": patterns}
    snapshot_download(repo_id=repo, local_dir=target, **options)
"#;
        report("Baixando modelo TADA 3B, codec de áudio e tokenizer. O download é grande e pode ser retomado.")?;
        run_checked(
            Command::new(&interpreter).args([
                "-c", script,
                MODEL_REPO, model.to_str().unwrap_or_default(),
                CODEC_REPO, codec.to_str().unwrap_or_default(),
                TOKENIZER_REPO, tokenizer.to_str().unwrap_or_default()
            ]),
            "download dos recursos TADA", true,
        )?;

        if !has_weights(&model) || !has_weights(&codec.join("encoder"))
            || !tokenizer.join("tokenizer.json").is_file()
        {
            bail!("Os arquivos baixados do TADA não passaram na validação de integridade.");
        }
        let hf_home = runtime.join("hf-home");
        if hf_home.exists() { fs::remove_dir_all(&hf_home)?; }
        report("Validando os módulos de inferência e o alinhador multilíngue TADA")?;
        let validation = r#"import runpy, sys
worker = runpy.run_path(sys.argv[1])
worker["install_dac_shim"]()
from tada.modules.aligner import AlignerConfig
from tada.modules.encoder import Encoder, EncoderOutput
from tada.modules.tada import TadaConfig, TadaForCausalLM
assert Encoder is not None and EncoderOutput is not None
assert TadaConfig is not None and TadaForCausalLM is not None
"#;
        run_checked(
            Command::new(&interpreter).args(["-c", validation, runner.to_str().unwrap_or_default()]),
            "validação do runtime TADA", false,
        )?;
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
    if TADA_ACTIVE.load(Ordering::SeqCst) {
        bail!("Não é possível remover o TADA enquanto uma voz está sendo preparada ou sintetizada.");
    }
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
