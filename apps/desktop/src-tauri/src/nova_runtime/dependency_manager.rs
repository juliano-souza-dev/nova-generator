use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    ffi::OsStr,
    fs::{self, File},
    io::{Read, Write},
    process::{Child, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
    path::{Path, PathBuf},
    process::Command,
};

const USER_AGENT: &str = "JulianoDev-NovaGeneratorRuntime/0.5";
static FASTER_WHISPER_INSTALL_LOCK: Mutex<()> = Mutex::new(());
const YT_DLP_WINDOWS: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const YT_DLP_LINUX: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";


/// Spawn dependency tools without opening a separate Windows console window.
/// All stdout/stderr handling stays inside the Nova Generator runtime.
fn silent_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let _ = super::manager::configure_huggingface_command(&mut command);
    command
}

const DEFAULT_DEPENDENCIES: &[(&str, bool)] = &[
    ("piper-tts", false),
    ("qwen3-tts", false),
    ("yt-dlp", true),
    ("python", true),
    ("faster-whisper", true),
    ("pyav", true),
    ("whisper-models", true),
    ("forced-alignment", false),
];

fn nova_root() -> Result<PathBuf> {
    super::manager::root()
}

fn nova_resource_root() -> Result<PathBuf> {
    super::manager::root()
}

fn download(url: &str, destination: &Path) -> Result<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let response = reqwest::blocking::Client::builder()
        .user_agent(USER_AGENT)
        .build()?
        .get(url)
        .send()
        .with_context(|| format!("Could not download dependency from {url}"))?
        .error_for_status()?;
    let temporary = destination.with_extension("download");
    let mut output = File::create(&temporary)?;
    let mut response = response;
    std::io::copy(&mut response, &mut output)?;
    output.sync_all()?;
    if destination.exists() {
        fs::remove_file(destination)?;
    }
    fs::rename(temporary, destination)?;
    Ok(())
}

fn command_output(command: &str, argument: &str) -> Option<String> {
    #[cfg(windows)]
    let output = silent_command("where").arg(command).output().ok()?;
    #[cfg(not(windows))]
    let output = silent_command("which").arg(command).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let found = text.lines().next()?.trim().to_owned();
    if found.is_empty() {
        None
    } else if argument == "path" {
        Some(found)
    } else {
        Some(found)
    }
}

fn command_exists(command: &str) -> bool {
    command_output(command, "path").is_some()
}

fn find_existing_binary(directory: &Path, filename: &str) -> Result<Option<PathBuf>> {
    if !directory.is_dir() {
        return Ok(None);
    }
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        let name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
        if name.starts_with(".staging") || name.contains(".backup-") {
            continue;
        }
        if path.is_dir() {
            if let Some(found) = find_existing_binary(&path, filename)? {
                return Ok(Some(found));
            }
        } else if name.eq_ignore_ascii_case(filename) {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

fn find_python() -> Option<String> {
    const CHECK: &str = "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)";
    for candidate in ["python", "python3", "python3.12", "py"] {
        if !command_exists(candidate) {
            continue;
        }
        let check = if candidate == "py" {
            silent_command(candidate).args(["-3.12", "-c", CHECK]).output()
        } else {
            silent_command(candidate).args(["-c", CHECK]).output()
        };
        if check.map(|output| output.status.success()).unwrap_or(false) {
            return Some(candidate.to_owned());
        }
    }
    None
}

fn wait_for_runtime_child(mut child: Child, description: &str) -> Result<std::process::ExitStatus> {
    let started = Instant::now();
    let mut last_report = Instant::now();
    loop {
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = super::dependency_queue::mark_cancelled();
            bail!("Preparação do runtime cancelada durante: {description}");
        }
        if let Some(status) = child.try_wait().context("Não foi possível acompanhar o processo de preparação do runtime")? { return Ok(status); }
        if last_report.elapsed() >= Duration::from_secs(5) {
            let source = format!("Preparando runtime: {description}");
            let _ = super::dependency_queue::report_process_waiting(&source, started.elapsed().as_secs());
            last_report = Instant::now();
        }
        thread::sleep(Duration::from_millis(250));
    }
}
/// The detected system Python 3.12 command, if any (no installation).
/// Used by the dependency catalog to report the system Python item.
pub(crate) fn detected_python_312() -> Option<String> {
    find_python()
}

fn ensure_python() -> Result<String> {
    if let Some(python) = find_python() {
        return Ok(python);
    }

    #[cfg(windows)]
    {
        if command_exists("winget") {
            println!("Compatible Python 3.12 was not found. Installing Python 3.12 through Windows Package Manager...");
            let child = silent_command("winget")
                .args([
                    "install", "--id", "Python.Python.3.12", "--exact",
                    "--silent", "--accept-package-agreements", "--accept-source-agreements",
                ])
                .spawn()
                .context("Could not start winget to install Python")?;
            let status = wait_for_runtime_child(child, "instalação do Python 3.12 pelo Windows Package Manager")?;
            if !status.success() {
                bail!("Python installation through winget failed. Install Python and run registration again.");
            }
            if let Some(python) = find_python() {
                return Ok(python);
            }
        }
    }
    bail!("Python 3.12 was not found and could not be provisioned automatically. Install Python 3.12 and run dependency registration again.")
}

fn run_python(python: &str, args: &[&str]) -> Result<()> {
    let output = if python == "py" {
        silent_command(python).arg("-3.12").args(args).output()?
    } else {
        silent_command(python).args(args).output()?
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let combined = format!("STDERR:\n{}\nSTDOUT:\n{}", stderr.trim(), stdout.trim());
        let detail = if stderr.trim().is_empty() && stdout.trim().is_empty() {
            "O processo terminou sem fornecer detalhes em stdout ou stderr.".to_owned()
        } else {
            let tail = combined.chars().rev().take(8000).collect::<String>();
            tail.chars().rev().collect::<String>()
        };
        bail!(
            "Falha ao executar Python: {} (código de saída: {}).\nDetalhes do processo:\n{}",
            args.join(" "),
            output.status.code().map(|code| code.to_string()).unwrap_or_else(|| "desconhecido".to_owned()),
            detail
        );
    }
    Ok(())
}

fn python_import_exists(python: &str, module: &str) -> bool {
    let script = format!("import {module}");
    let output = if python == "py" {
        silent_command(python).args(["-3.12", "-c", &script]).output()
    } else {
        silent_command(python).args(["-c", &script]).output()
    };
    output.map(|result| result.status.success()).unwrap_or(false)
}

fn ensure_python_package(python: &str, module: &str, package: &str) -> Result<()> {
    if python_import_exists(python, module) {
        println!("{package} is already available; keeping the installed version.");
        return Ok(());
    }
    println!("Installing missing Python package: {package}");
    run_python(python, &["-m", "pip", "install", package])
        .with_context(|| format!("Could not install missing Python package {package}"))
}

fn ytdlp_executable_name() -> &'static str {
    if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" }
}

/// The yt-dlp executable inside a tools directory, if present.
///
/// `ensure_yt_dlp` used to return the containing directory itself, which made
/// the backend try to execute a directory as yt-dlp. On Windows that fails
/// with "Acesso negado (os error 5)". Callers always need the file, never
/// the directory, so every return path below resolves to the executable.
fn ytdlp_executable_in(directory: &Path) -> Option<PathBuf> {
    let candidate = directory.join(ytdlp_executable_name());
    if candidate.is_file() { Some(candidate) } else { None }
}

fn valid_ytdlp_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    silent_command(path)
        .arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn ensure_yt_dlp(root: &Path) -> Result<PathBuf> {
    let executable = ytdlp_executable_name();
    if let Some(found) = command_output(executable, "path") {
        let path = PathBuf::from(found);
        if valid_ytdlp_executable(&path) {
            println!("yt-dlp is already available on PATH; keeping the existing installation.");
            return Ok(path);
        }
        println!("yt-dlp found on PATH did not pass validation; falling back to the Nova-managed copy.");
    }
    let directory = root.join("tools/yt-dlp");
    if let Some(existing) = find_existing_binary(&root.join("tools"), executable)? {
        if valid_ytdlp_executable(&existing) {
            println!("yt-dlp already exists in the Nova tools directory; keeping the existing installation.");
            return Ok(existing);
        }
        println!("Existing yt-dlp copy did not pass validation; downloading a fresh copy.");
        let _ = fs::remove_file(&existing);
    }
    if let Some(target) = ytdlp_executable_in(&directory) {
        if valid_ytdlp_executable(&target) {
            println!("yt-dlp already exists; keeping the existing installation.");
            return Ok(target);
        }
        let _ = fs::remove_file(&target);
    }
    let target = directory.join(executable);
    let url = if cfg!(windows) { YT_DLP_WINDOWS } else { YT_DLP_LINUX };
    download(url, &target)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755))?;
    }
    if !valid_ytdlp_executable(&target) {
        bail!("O yt-dlp baixado não pôde ser executado. Verifique se o antivírus/Windows Defender não está bloqueando {} e tente novamente.", target.display());
    }
    Ok(target)
}

fn python_command(python: &str, args: &[&str]) -> Result<()> {
    let child = if python == "py" {
        silent_command(python).arg("-3.12").args(args).spawn()?
    } else {
        silent_command(python).args(args).spawn()?
    };
    let status = wait_for_runtime_child(child, "criação do ambiente Python isolado")?;
    if !status.success() {
        bail!("Python 3.12 command failed: {}", args.join(" "));
    }
    Ok(())
}

fn venv_python(venv: &Path) -> PathBuf {
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

fn python_module_exists(python: &Path, module: &str) -> bool {
    // Check package discoverability without importing native extensions (CTranslate2,
    // PyAV, OpenMP), which can take a long time or hang on some Windows machines.
    let script = format!(
        "import importlib.util; spec = importlib.util.find_spec({module:?}); assert spec is not None, 'Module not installed: {module}'"
    );
    let mut child = match silent_command(python)
        .arg("-c")
        .arg(script)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return false,
    };
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn python_script_succeeds(python: &Path, script: &str) -> bool {
    let child = match silent_command(python)
        .arg("-c")
        .arg(script)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return false,
    };
    wait_for_runtime_child(child, "validação do interpretador Python")
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Provisions WhisperX in a Nova-owned virtual environment. The application's
/// own Python installation and site-packages are never modified.
const QWEN3_TTS_MODEL_ID: &str = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice";
const PIPER_DEFAULT_VOICE: &str = "en_US-mike-medium";


fn parse_pip_size(value: &str) -> Option<u64> {
    let value = value.trim().to_ascii_uppercase();
    let split = value.find(|ch: char| !ch.is_ascii_digit() && ch != '.')?;
    let amount: f64 = value[..split].trim().parse().ok()?;
    let multiplier = match value[split..].trim() {
        "B" => 1.0, "K" | "KB" | "KIB" => 1024.0,
        "M" | "MB" | "MIB" => 1024.0_f64.powi(2),
        "G" | "GB" | "GIB" => 1024.0_f64.powi(3),
        "T" | "TB" | "TIB" => 1024.0_f64.powi(4), _ => return None,
    };
    Some((amount * multiplier) as u64)
}

fn report_pip_output(channel: &str, chunk: &str, package: &mut String) {
    for raw in chunk.split(['\r', '\n']) {
        let line = raw.trim();
        if line.is_empty() { continue; }
        if let Some(name) = line.strip_prefix("Collecting ") {
            *package = format!("Preparando pacote {}", name.split_whitespace().next().unwrap_or(name));
        } else if let Some(name) = line.strip_prefix("Downloading ") {
            *package = format!("Baixando {}", name.split_whitespace().next().unwrap_or(name));
        } else if line.starts_with("Installing collected packages") {
            *package = "Instalando pacotes baixados".to_owned();
        } else if line.starts_with("Successfully installed") {
            *package = "Pacotes instalados; validando dependências".to_owned();
        }
        let _ = super::dependency_queue::report_install_log(channel, line);
        if let Some(marker) = line.find("%|") {
            let pct = line[..marker].trim().trim_start_matches(|ch: char| !ch.is_ascii_digit() && ch != '.');
            if let Ok(percent_value) = pct.parse::<f64>() {
                let percent = percent_value.round().clamp(0.0, 100.0) as u32;
                let parts: Vec<&str> = line.split('|').collect();
                let (downloaded, speed) = if parts.len() >= 3 {
                    let metrics: Vec<&str> = parts[2].split_whitespace().collect();
                    let downloaded = metrics.first().and_then(|v| v.split_once('/'))
                        .and_then(|(done, total)| {
                            let unit_start = total.find(|ch: char| !ch.is_ascii_digit() && ch != '.')?;
                            parse_pip_size(&format!("{done}{}", &total[unit_start..]))
                        });
                    let speed = metrics.iter().find_map(|v| {
                        let value = v.trim_end_matches(|ch: char| ch == ']' || ch == ')');
                        value.strip_suffix("/s").and_then(parse_pip_size)
                    });
                    (downloaded, speed)
                } else { (None, None) };
                let _ = super::dependency_queue::report_package_download_progress(percent, package, downloaded, speed);
            }
        } else if line.starts_with("Collecting ") || line.starts_with("Downloading ")
            || line.starts_with("Installing collected packages") || line.starts_with("Successfully installed") {
            let _ = super::dependency_queue::report_install_progress(0, package);
        }
    }
}

fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else { return 0; };
    entries.filter_map(std::result::Result::ok).map(|entry| {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => directory_size(&path),
            Ok(kind) if kind.is_file() => entry.metadata().map(|metadata| metadata.len()).unwrap_or(0),
            _ => 0,
        }
    }).sum()
}

fn run_venv_command(python: &Path, args: &[&str], description: &str) -> Result<()> {
    let mut command = silent_command(python);
    let pip_cache = if args.first() == Some(&"-m") && args.get(1) == Some(&"pip") {
        let path = nova_resource_root()?.join("cache/pip");
        fs::create_dir_all(&path)?;
        command.env("PIP_CACHE_DIR", &path);
        command.env("PIP_PROGRESS_BAR", "on");
        command.args(args);
        Some(path)
    } else {
        command.args(args);
        None
    };
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("Could not start {description}"))?;
    let stdout = child.stdout.take().context("Could not capture installer stdout")?;
    let stderr = child.stderr.take().context("Could not capture installer stderr")?;
    let (sender, receiver) = mpsc::channel::<(&'static str, String)>();
    let out_sender = sender.clone();
    let stdout_thread = thread::spawn(move || {
        let mut reader = stdout;
        let mut buffer = [0u8; 2048];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let chunk = String::from_utf8_lossy(&buffer[..count]).into_owned();
                    if out_sender.send(("stdout", chunk)).is_err() { break; }
                }
            }
        }
    });
    let stderr_thread = thread::spawn(move || {
        let mut reader = stderr;
        let mut buffer = [0u8; 2048];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let chunk = String::from_utf8_lossy(&buffer[..count]).into_owned();
                    if sender.send(("stderr", chunk)).is_err() { break; }
                }
            }
        }
    });

    let mut diagnostics = std::collections::VecDeque::<String>::new();
    let mut package = description.to_owned();
    let mut last_activity = std::time::Instant::now();
    let mut last_cache_check = std::time::Instant::now();
    let mut last_cache_size = pip_cache.as_deref().map(directory_size).unwrap_or(0);
    let mut activity_source = "processo em execução";
    let status = loop {
        while let Ok((channel, line)) = receiver.try_recv() {
            report_pip_output(channel, &line, &mut package);
            last_activity = std::time::Instant::now();
            activity_source = "saída do instalador";
            diagnostics.push_back(format!("{channel}: {line}"));
            if diagnostics.len() > 100 { diagnostics.pop_front(); }
        }
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_thread.join();
            let _ = stderr_thread.join();
            let _ = super::dependency_queue::report_process_finished();
            let _ = super::dependency_queue::mark_cancelled();
            bail!("{description} cancelled by user.");
        }
        if last_cache_check.elapsed() >= Duration::from_secs(5) {
            if let Some(cache) = pip_cache.as_deref() {
                let current_size = directory_size(cache);
                if current_size > last_cache_size {
                    last_activity = std::time::Instant::now();
                    activity_source = "gravação no cache persistente do pip";
                    last_cache_size = current_size;
                }
            }
            let _ = super::dependency_queue::report_process_activity(
                activity_source,
                last_activity.elapsed().as_secs(),
            );
            last_cache_check = std::time::Instant::now();
        }
        if let Some(status) = child.try_wait().context("Could not monitor installer process")? {
            break status;
        }
        match receiver.recv_timeout(Duration::from_millis(250)) {
            Ok((channel, line)) => {
                report_pip_output(channel, &line, &mut package);
                last_activity = std::time::Instant::now();
                activity_source = "saída do instalador";
                diagnostics.push_back(format!("{channel}: {line}"));
                if diagnostics.len() > 100 { diagnostics.pop_front(); }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {}
        }
    };
    let _ = stdout_thread.join();
    let _ = stderr_thread.join();
    while let Ok((channel, line)) = receiver.try_recv() {
        report_pip_output(channel, &line, &mut package);
        diagnostics.push_back(format!("{channel}: {line}"));
        if diagnostics.len() > 100 { diagnostics.pop_front(); }
    }
    let _ = super::dependency_queue::report_process_finished();
    if !status.success() {
        let detail = diagnostics.into_iter().collect::<Vec<_>>().join("\n");
        bail!("{description} failed (exit code: {}). Last installer output:\n{}",
            status.code().map(|code| code.to_string()).unwrap_or_else(|| "unknown".to_owned()),
            if detail.is_empty() { "The process returned no output.".to_owned() } else { detail });
    }
    Ok(())
}

/// Prepares the isolated Faster-Whisper runtime only when transcription is requested.
pub(crate) fn ensure_faster_whisper_runtime() -> Result<PathBuf> {
    let _guard = FASTER_WHISPER_INSTALL_LOCK.lock().map_err(|_| anyhow!("A preparação do Faster-Whisper já está em andamento."))?;
    let root = nova_resource_root()?;
    let runtime = root.join("runtimes/faster-whisper");
    fs::create_dir_all(&runtime)?;
    super::dependency_queue::report_install_progress(5, "Preparando o ambiente isolado da transcrição local")?;
    let interpreter = ensure_runtime_venv(&runtime)
        .context("Não foi possível preparar o ambiente Python da transcrição local")?;

    let ready = python_module_exists(&interpreter, "faster_whisper")
        && python_module_exists(&interpreter, "av");
    if !ready {
        super::dependency_queue::report_install_progress(20, "Baixando Faster-Whisper e dependências de áudio")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "--upgrade", "pip"],
            "Preparação do instalador Faster-Whisper",
        )?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "faster-whisper>=1.1,<2", "av>=11,<19"],
            "Instalação do Faster-Whisper",
        )?;
    }

    super::dependency_queue::report_install_progress(95, "Validando o mecanismo de transcrição local")?;
    if !python_module_exists(&interpreter, "faster_whisper")
        || !python_module_exists(&interpreter, "av")
    {
        bail!("O Faster-Whisper não passou na validação do ambiente isolado.");
    }
    if super::dependency_queue::cancel_requested() {
        super::dependency_queue::mark_cancelled()?;
        bail!("Preparação do Faster-Whisper cancelada pelo usuário.");
    }
    super::dependency_queue::mark_operation_completed("Mecanismo de transcrição local preparado")?;
    Ok(interpreter)
}

pub(crate) fn check_faster_whisper_runtime() -> bool {
    let Ok(root) = nova_resource_root() else { return false; };
    let runtime = root.join("runtimes/faster-whisper");
    let interpreter = venv_python(&runtime.join("venv"));
    interpreter.is_file()
        && python_module_exists(&interpreter, "faster_whisper")
        && python_module_exists(&interpreter, "av")
}

pub(crate) fn ensure_runtime_venv(runtime: &Path) -> Result<PathBuf> {
    let venv = runtime.join("venv");
    let interpreter = venv_python(&venv);
    let is_python_312 = |python: &Path| {
        python_script_succeeds(
            python,
            "import sys; assert sys.version_info[:2] == (3, 12), f'Expected Python 3.12, found {sys.version.split()[0]}'",
        )
    };

    super::dependency_queue::report_install_progress(8, "Verificando o ambiente Python 3.12 do Qwen3-TTS")?;
    if interpreter.is_file() && is_python_312(&interpreter) {
        super::dependency_queue::report_install_progress(15, "Ambiente Python 3.12 já disponível")?;
        return Ok(interpreter);
    }

    super::dependency_queue::report_install_progress(10, "Localizando o Python 3.12 para preparar o runtime")?;
    // Resolve a supported base interpreter before touching an existing environment.
    // If Python 3.12 cannot be provisioned, the old venv remains intact for recovery.
    let base_python = ensure_python()?;

    if venv.exists() {
        println!(
            "Recreating incompatible Python environment at {} (models and caches will be preserved).",
            venv.display()
        );
        fs::remove_dir_all(&venv)
            .with_context(|| format!("Could not recreate incompatible virtual environment {}", venv.display()))?;
    }

    super::dependency_queue::report_install_progress(18, "Criando o ambiente virtual isolado do Qwen3-TTS")?;
    let venv_path = venv.to_string_lossy().into_owned();
    python_command(&base_python, &["-m", "venv", &venv_path])?;

    super::dependency_queue::report_install_progress(25, "Validando o ambiente Python isolado")?;
    if !interpreter.is_file() || !is_python_312(&interpreter) {
        bail!(
            "The isolated Python 3.12 environment could not be created or validated: {}",
            interpreter.display()
        );
    }
    Ok(interpreter)
}

fn write_runtime_manifest(runtime: &Path, manifest: &Value) -> Result<()> {
    let path = runtime.join("runtime.json");
    fs::write(&path, serde_json::to_vec_pretty(manifest)?)
        .with_context(|| format!("Could not write runtime manifest {}", path.display()))?;
    Ok(())
}

fn ensure_piper_tts(root: &Path) -> Result<PathBuf> {
    let runtime = root.join("runtimes/piper-tts");
    let voices = root.join("models/piper-tts");
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(&voices)?;
    super::dependency_queue::report_install_progress(5, "Preparando o ambiente isolado do Piper TTS")?;

    let interpreter = ensure_runtime_venv(&runtime)?;
    if !python_module_exists(&interpreter, "piper") {
        super::dependency_queue::report_install_progress(25, "Instalando Piper TTS e o mecanismo ONNX para CPU")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "--upgrade", "pip"],
            "Piper pip preparation",
        )?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "piper-tts>=1.5"],
            "Piper TTS installation",
        )?;
    }

    let model = voices.join(format!("{PIPER_DEFAULT_VOICE}.onnx"));
    let model_config = voices.join(format!("{PIPER_DEFAULT_VOICE}.onnx.json"));
    if !(model.is_file() && model_config.is_file()) {
        super::dependency_queue::report_install_progress(65, "Baixando a voz inglesa padrão do Piper")?;
        let voice_dir = voices.to_string_lossy().into_owned();
        run_venv_command(
            &interpreter,
            &["-m", "piper.download_voices", "--data-dir", &voice_dir, PIPER_DEFAULT_VOICE],
            "Piper English voice download",
        )?;
    }

    super::dependency_queue::report_install_progress(90, "Preparando o executor de síntese Piper")?;
    let runner = runtime.join("runner.py");
    let source = include_str!("assets/piper_tts/runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(source) {
        fs::write(&runner, source)?;
    }
    if !python_module_exists(&interpreter, "onnxruntime") || !(model.is_file() && model_config.is_file()) {
        bail!("Piper TTS did not pass validation. Check the isolated Python environment and voice files.");
    }
    let providers_script = "import onnxruntime as ort; providers = ort.get_available_providers(); assert 'CPUExecutionProvider' in providers; assert 'CUDAExecutionProvider' not in providers";
    run_venv_command(&interpreter, &["-c", providers_script], "Piper CPU provider validation")?;

    write_runtime_manifest(&runtime, &json!({
        "schemaVersion": "1.0",
        "runtime": "piper-tts",
        "python": interpreter,
        "runner": runner,
        "device": "cpu",
        "voice": PIPER_DEFAULT_VOICE,
        "model": model,
        "modelConfig": model_config,
        "language": "en"
    }))?;
    super::dependency_queue::report_install_progress(100, "Piper TTS pronto para uso em CPU")?;
    println!("Piper TTS CPU runtime is ready: {}", runtime.display());
    Ok(runtime)
}

fn format_download_size(bytes: u64) -> String {
    const GIB: f64 = 1_073_741_824.0;
    if bytes as f64 >= GIB {
        format!("{:.2} GB", bytes as f64 / GIB)
    } else {
        format!("{:.0} MB", bytes as f64 / 1_048_576.0)
    }
}

fn ensure_qwen3_tts(root: &Path) -> Result<PathBuf> {
    let runtime = root.join("runtimes/qwen3-tts");
    let model = root.join("models/qwen3-tts/1.7B-CustomVoice");
    let cache = super::manager::huggingface_hub_cache()?;
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(&model)?;
    fs::create_dir_all(&cache)?;
    super::dependency_queue::report_install_progress(5, "Preparando o ambiente isolado do Qwen3-TTS 1.7B")?;

    let interpreter = ensure_runtime_venv(&runtime)?;
    let cpu_torch_check = "import torch; assert torch.version.cuda is None; assert torch.cuda.is_available() is False";
    if !python_script_succeeds(&interpreter, cpu_torch_check) {
        super::dependency_queue::report_install_progress(20, "Instalando PyTorch exclusivamente para CPU, sem CUDA")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "--upgrade", "pip"],
            "Qwen3-TTS pip preparation",
        )?;
        run_venv_command(
            &interpreter,
            &[
                "-m", "pip", "install", "--force-reinstall", "torch==2.8.0", "torchaudio==2.8.0",
                "--index-url", "https://download.pytorch.org/whl/cpu",
            ],
            "PyTorch CPU installation",
        )?;
    }

    let qwen_version_check = "import importlib.metadata as m; assert m.version('qwen-tts') == '0.1.1'";
    if !python_script_succeeds(&interpreter, qwen_version_check) {
        super::dependency_queue::report_install_progress(45, "Instalando Qwen3-TTS e dependências de síntese")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "qwen-tts==0.1.1"],
            "Qwen3-TTS package installation",
        )?;
    }

    // Re-check after package installation because pip may have changed the Torch build.
    if !python_script_succeeds(&interpreter, cpu_torch_check) {
        super::dependency_queue::report_install_progress(60, "Restaurando PyTorch CPU após resolver as dependências do Qwen3-TTS")?;
        run_venv_command(
            &interpreter,
            &[
                "-m", "pip", "install", "--force-reinstall", "torch==2.8.0", "torchaudio==2.8.0",
                "--index-url", "https://download.pytorch.org/whl/cpu",
            ],
            "PyTorch CPU-only restoration",
        )?;
    }

    let model_config = model.join("config.json");
    let model_weights = model.join("model.safetensors");
    if !(model_config.is_file() && model_weights.is_file()) {
        super::dependency_queue::report_install_progress(70, "Baixando o modelo Qwen3-TTS 1.7B CustomVoice. O download ocupa aproximadamente 4,5 GB.")?;
        let model_path = model.to_string_lossy().into_owned();
        let cache_path = cache.to_string_lossy().into_owned();
        let script = "import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id=sys.argv[1], local_dir=sys.argv[2], cache_dir=sys.argv[3])";
        let model_cache = cache.join("models--Qwen--Qwen3-TTS-12Hz-1.7B-CustomVoice/blobs");
        fs::create_dir_all(&model_cache)?;
        let mut child = silent_command(&interpreter)
            .arg("-c")
            .arg(script)
            .arg(QWEN3_TTS_MODEL_ID)
            .arg(&model_path)
            .arg(&cache_path)
            .env("HF_HUB_DISABLE_TELEMETRY", "1")
            .env("HF_HUB_DISABLE_PROGRESS_BARS", "0")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("Could not start the Qwen3-TTS model download")?;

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

        let mut last_bytes = directory_size(&model_cache);
        let mut last_change = Instant::now();
        let mut last_report = Instant::now();
        let mut last_speed = 0_u64;

        let status = loop {
            if super::dependency_queue::cancel_requested() {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.and_then(|reader| reader.join().ok());
                let _ = stderr_reader.and_then(|reader| reader.join().ok());
                let _ = super::dependency_queue::report_process_finished();
                bail!("Operação cancelada pelo usuário.");
            }

            if let Some(status) = child.try_wait()? {
                break status;
            }

            thread::sleep(Duration::from_secs(1));
            let now = Instant::now();
            let downloaded = directory_size(&model_cache);
            if downloaded > last_bytes {
                let elapsed = now.duration_since(last_change).as_secs_f64().max(0.001);
                last_speed = ((downloaded - last_bytes) as f64 / elapsed) as u64;
                last_bytes = downloaded;
                last_change = now;
            } else if now.duration_since(last_change).as_secs() >= 5 {
                last_speed = 0;
            }

            if now.duration_since(last_report).as_secs() >= 1 {
                let inactive = now.duration_since(last_change).as_secs();
                let detail = format!(
                    "Baixando o modelo Qwen3-TTS 1.7B CustomVoice · {} recebidos de aproximadamente 4,5 GB",
                    format_download_size(downloaded)
                );
                super::dependency_queue::report_install_activity(&detail, downloaded, last_speed)?;
                super::dependency_queue::report_process_activity("arquivos do modelo", inactive)?;
                last_report = now;
            }

        };

        let stdout = stdout_reader.and_then(|reader| reader.join().ok()).unwrap_or_default();
        let stderr = stderr_reader.and_then(|reader| reader.join().ok()).unwrap_or_default();
        let _ = super::dependency_queue::report_process_finished();

        if !status.success() {
            let detail = if !stderr.trim().is_empty() { stderr.trim() } else { stdout.trim() };
            let detail: String = detail.chars().rev().take(4000).collect::<String>().chars().rev().collect();
            bail!(
                "Qwen3-TTS model download failed (exit code {}). {}",
                status.code().map(|code| code.to_string()).unwrap_or_else(|| "unknown".to_owned()),
                if detail.is_empty() { "The downloader returned no diagnostic output.".to_owned() } else { detail }
            );
        }
    }

    super::dependency_queue::report_install_progress(92, "Preparando e validando o executor Qwen3-TTS para CPU")?;
    let runner = runtime.join("runner.py");
    let source = include_str!("assets/qwen3_tts/runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(source) {
        fs::write(&runner, source)?;
    }
    if !python_module_exists(&interpreter, "qwen_tts")
        || !python_module_exists(&interpreter, "soundfile")
        || !(model_config.is_file() && model_weights.is_file())
    {
        bail!("Qwen3-TTS did not pass validation. Check the isolated Python environment and model files.");
    }
    let cpu_script = "import torch; assert torch.version.cuda is None, 'CUDA-enabled PyTorch detected'; assert torch.cuda.is_available() is False";
    run_venv_command(&interpreter, &["-c", cpu_script], "Qwen3-TTS CPU-only validation")?;

    write_runtime_manifest(&runtime, &json!({
        "schemaVersion": "1.0",
        "runtime": "qwen3-tts",
        "python": interpreter,
        "runner": runner,
        "device": "cpu",
        "dtype": "float32",
        "modelId": QWEN3_TTS_MODEL_ID,
        "model": model,
        "defaultLanguage": "English",
        "defaultSpeaker": "Aiden",
        "supportsVoiceCloning": false,
        "supportsCustomVoice": true
    }))?;
    super::dependency_queue::report_install_progress(100, "Qwen3-TTS 1.7B pronto para uso em CPU")?;
    println!("Qwen3-TTS 1.7B CPU runtime is ready: {}", runtime.display());
    Ok(runtime)
}

fn ensure_forced_alignment(root: &Path) -> Result<PathBuf> {
    let runtime = root.join("runtimes/forced-alignment");
    fs::create_dir_all(&runtime)?;
    fs::create_dir_all(root.join("models/forced-alignment"))?;

    super::dependency_queue::report_install_progress(5, "Preparando o ambiente isolado do WhisperX")?;
    let interpreter = ensure_runtime_venv(&runtime)
        .context("Não foi possível preparar o ambiente Python 3.12 do WhisperX")?;

    super::dependency_queue::report_install_progress(35, "Verificando a versão instalada do WhisperX")?;
    let whisperx_version_check = "import importlib.metadata as m; import whisperx; assert m.version('whisperx') == '3.8.6'";
    if !python_script_succeeds(&interpreter, whisperx_version_check) {
        super::dependency_queue::report_install_progress(40, "Instalando WhisperX, PyTorch e dependências. Esta etapa pode demorar.")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "--upgrade", "pip"],
            "Preparação do pip para WhisperX",
        ).context("Não foi possível atualizar o pip no ambiente isolado do WhisperX")?;
        super::dependency_queue::report_install_progress(50, "Baixando e instalando WhisperX e dependências de alinhamento")?;
        run_venv_command(
            &interpreter,
            &["-m", "pip", "install", "whisperx==3.8.6"],
            "Instalação do WhisperX 3.8.6",
        ).context("A instalação do WhisperX 3.8.6 falhou")?;
    }

    super::dependency_queue::report_install_progress(90, "Preparando o executor de alinhamento do Nova Generator")?;
    let runner = runtime.join("runner.py");
    let runner_source = include_str!("assets/forced_alignment/runner.py");
    if !runner.is_file() || fs::read_to_string(&runner).ok().as_deref() != Some(runner_source) {
        fs::write(&runner, runner_source)
            .with_context(|| format!("Não foi possível preparar {}", runner.display()))?;
    }

    super::dependency_queue::report_install_progress(98, "Validando o runtime local do WhisperX")?;
    if !interpreter.is_file() || !runner.is_file() || !python_module_exists(&interpreter, "whisperx") {
        bail!("O runtime do WhisperX não passou na validação final. Verifique a instalação do Python e tente novamente.");
    }
    println!("Forced Alignment runtime is ready: {}", runtime.display());
    Ok(runtime)
}

pub(crate) fn ensure_dependency(root: &Path, id: &str) -> Result<PathBuf> {
    match id {
        "ffmpeg" | "ffprobe" => bail!("FFmpeg e FFprobe são provisionados em conjunto pelo gerenciador de recursos do Nova, quando uma tarefa precisar deles."),
        "yt-dlp" => ensure_yt_dlp(root),
        "python" => {
            let python = ensure_python()?;
            Ok(PathBuf::from(python))
        }
        "faster-whisper" | "pyav" => {
            let python = ensure_python()?;
            if id == "faster-whisper" {
                ensure_python_package(&python, "faster_whisper", "faster-whisper")?;
            } else {
                ensure_python_package(&python, "av", "av")?;
            }
            Ok(PathBuf::from(python))
        }
        "whisper-models" => {
            let directory = root.join("models/whisper");
            fs::create_dir_all(&directory)?;
            Ok(directory)
        }
        "forced-alignment" => ensure_forced_alignment(root),
        "piper-tts" => ensure_piper_tts(root),
        "qwen3-tts" => ensure_qwen3_tts(root),
        "qwen3-tts-base-clone" => super::voices::ensure_runtime(root),
        "qwen3-tts-voice-design" => super::voices::ensure_voice_design_runtime(root),
        other => bail!("Unknown dependency '{other}'. No installer is registered in the Nova catalog."),
    }
}

fn default_contract() -> Value {
    json!({
        "dependencies": DEFAULT_DEPENDENCIES.iter().map(|(id, required)| {
            json!({ "id": id, "required": required })
        }).collect::<Vec<_>>()
    })
}

fn atomic_write(path: &Path, value: &Value) -> Result<()> {
    let temporary = path.with_extension("json.tmp");
    let mut file = File::create(&temporary)?;
    file.write_all(&serde_json::to_vec_pretty(value)?)?;
    file.sync_all()?;
    if path.exists() {
        fs::remove_file(path)?;
    }
    fs::rename(temporary, path)?;
    Ok(())
}

/// Reads the application's dependency contract and provisions only missing resources.
/// Existing resources are never version-compared or replaced.
pub fn provision_application(app_id: &str, installation_path: &str) -> Result<()> {
    let app_root = PathBuf::from(installation_path);
    let config_path = app_root.join("nova.config.json");
    if !config_path.is_file() {
        bail!("Nova configuration file was not created: {}", config_path.display());
    }

    let mut config: Value = serde_json::from_slice(&fs::read(&config_path)?)
        .context("nova.config.json contains invalid JSON")?;
    if !config.is_object() {
        bail!("nova.config.json root must be a JSON object.");
    }

    let declared = config.get("nova")
        .and_then(|nova| nova.get("dependencies"))
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| config.get("dependencies").and_then(Value::as_array).cloned())
        .unwrap_or_else(|| default_contract()["dependencies"].as_array().unwrap().clone());

    // Keep the public root contract and the Nova-owned declaration section in sync.
    config["dependencies"] = Value::Array(declared.clone());
    config["nova"]["dependencies"] = Value::Array(declared.clone());
    let dependencies = declared;

    let root = nova_root()?;
    for directory in ["tools", "runtimes", "models", "cache", "registry"] {
        fs::create_dir_all(root.join(directory))?;
    }

    let mut resolved = BTreeMap::<String, String>::new();
    for dependency in dependencies {
        let id = dependency.get("id").and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Every dependency must contain a string id."))?;
        let required = dependency.get("required").and_then(Value::as_bool).unwrap_or(false);
        if !required || id == "ffmpeg" || id == "ffprobe" {
            // Media tools are a single on-demand resource pair owned by Nova.
            // They are resolved by media_tools::ensure_media_tools at task start.
            continue;
        }
        let path = ensure_dependency(&root, id)
            .with_context(|| format!("Could not provision required dependency '{id}'"))?;
        resolved.insert(id.to_owned(), path.to_string_lossy().into_owned());
    }

    // Application-owned data is deliberately kept outside the Nova resource directories.
    let data_root = app_root.join("data");
    let mut app_data = BTreeMap::<String, String>::new();
    for name in ["projects", "database", "sounds", "logs", "user-files"] {
        let directory = data_root.join(name);
        fs::create_dir_all(&directory)?;
        app_data.insert(name.to_owned(), directory.to_string_lossy().into_owned());
    }

    config["nova"]["resolvedDependencies"] = serde_json::to_value(resolved)?;
    config["application"]["data"] = serde_json::to_value(app_data)?;
    atomic_write(&config_path, &config)?;

    println!("Dependencies provisioned for application '{app_id}'.");
    println!("Nova configuration updated: {}", config_path.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_contract_does_not_install_media_tools_eagerly() {
        let dependencies = default_contract()["dependencies"].as_array().unwrap().clone();
        let ids: Vec<&str> = dependencies.iter().filter_map(|item| item["id"].as_str()).collect();
        assert!(!ids.contains(&"ffmpeg"));
        assert!(!ids.contains(&"ffprobe"));
    }

    #[test]
    fn piper_and_qwen3_tts_are_optional_by_default() {
        let dependencies = default_contract()["dependencies"].as_array().unwrap().clone();
        for id in ["piper-tts", "qwen3-tts"] {
            let dependency = dependencies.iter().find(|item| item["id"] == id).unwrap();
            assert_eq!(dependency["required"], false);
        }
    }

    #[test]
    fn forced_alignment_is_optional_by_default() {
        let dependencies = default_contract()["dependencies"].as_array().unwrap().clone();
        let alignment = dependencies.iter().find(|item| item["id"] == "forced-alignment").unwrap();
        assert_eq!(alignment["required"], false);
    }

    #[test]
    fn default_contract_contains_requested_python_dependencies() {
        let dependencies = default_contract()["dependencies"].as_array().unwrap().clone();
        let ids: Vec<&str> = dependencies.iter().filter_map(|item| item["id"].as_str()).collect();
        for id in ["yt-dlp", "python", "faster-whisper", "pyav", "whisper-models"] {
            assert!(ids.contains(&id));
        }
    }

    #[test]
    fn ytdlp_executable_in_returns_the_file_not_the_directory() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(ytdlp_executable_in(dir.path()), None);
        let exe = dir.path().join(ytdlp_executable_name());
        fs::write(&exe, b"fake").unwrap();
        assert_eq!(ytdlp_executable_in(dir.path()), Some(exe));
    }
}
