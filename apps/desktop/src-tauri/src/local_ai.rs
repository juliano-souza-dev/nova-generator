//! IA local do Nova (22/12/2026, pedido do Juliano).
//!
//! Um modelo pequeno (Qwen3 4B Q4_K_M, Apache-2.0) rodando 100% no PC dele
//! via llama.cpp (llama-server em 127.0.0.1), como "mini IA" interna.
//! Quem ordena é o Jokeborg pelo Modo IA (ops local_ai_*): ele pede
//! rascunhos (tradução, moments, roteiro), a IA local rascunha offline e o
//! Jokeborg revisa/aplica. Nada baixa sem ação explícita (clique na UI ou
//! op com confirmDownload:true) — o custo (~2,5 GB modelo + ~25 MB runtime)
//! é mostrado antes. Sem modelo, a produção segue como hoje (Jokeborg direto).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

pub const MODEL_NAME: &str = "Qwen3-4B-Q4_K_M";
pub const MODEL_FILE: &str = "Qwen3-4B-Q4_K_M.gguf";
pub const MODEL_URL: &str =
    "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf";
pub const MODEL_BYTES: u64 = 2_497_280_256;
pub const MODEL_SHA256: &str =
    "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5";
pub const RUNTIME_TAG: &str = "b12223";
pub const RUNTIME_ASSET: &str = "llama-b12223-bin-win-cpu-x64.zip";
pub const RUNTIME_URL: &str =
    "https://github.com/ggml-org/llama.cpp/releases/download/b12223/llama-b12223-bin-win-cpu-x64.zip";
pub const RUNTIME_API: &str =
    "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b12223";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DownloadProgress {
    pub phase: String, // idle|runtime|model|verifying|done|failed|cancelled
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiStatus {
    pub model_name: String,
    pub model_bytes: u64,
    pub runtime_tag: String,
    pub runtime_installed: bool,
    pub model_installed: bool,
    pub model_on_disk_bytes: u64,
    pub loaded: bool,
    pub port: Option<u16>,
    pub downloading: bool,
    pub server_pid: Option<u32>,
    pub memory_bytes: Option<u64>,
    pub progress: DownloadProgress,
}

struct ServerState {
    child: Option<Child>,
    port: Option<u16>,
}

static SERVER: Mutex<ServerState> = Mutex::new(ServerState { child: None, port: None });
static PROGRESS: Mutex<DownloadProgress> = Mutex::new(DownloadProgress {
    phase: String::new(),
    downloaded_bytes: 0,
    total_bytes: 0,
    message: String::new(),
});
static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("local-ai");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn model_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join(MODEL_FILE))
}

fn runtime_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join(format!("llama.cpp-{RUNTIME_TAG}")))
}

/// Procura o llama-server(.exe) recursivamente na pasta do runtime extraído.
fn find_server_binary(dir: &Path) -> Option<PathBuf> {
    let names = ["llama-server.exe", "llama-server"];
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| names.contains(&n))
                .unwrap_or(false)
            {
                return Some(path);
            }
        }
    }
    None
}

fn set_progress(app: &tauri::AppHandle, phase: &str, downloaded: u64, total: u64, message: &str) {
    let progress = DownloadProgress {
        phase: phase.into(),
        downloaded_bytes: downloaded,
        total_bytes: total,
        message: message.into(),
    };
    if let Ok(mut guard) = PROGRESS.lock() {
        *guard = progress.clone();
    }
    let _ = app.emit("local-ai-progress", progress);
}

pub fn status(app: &tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let model = model_path(app)?;
    let on_disk = std::fs::metadata(&model).map(|m| m.len()).unwrap_or(0);
    let runtime_installed = find_server_binary(&runtime_dir(app)?).is_some();
    let (loaded, port) = {
        let mut guard = SERVER.lock().map_err(|e| e.to_string())?;
        // Se o processo morreu sozinho, reflete no status.
        if let Some(child) = guard.child.as_mut() {
            if let Ok(Some(_)) = child.try_wait() {
                guard.child = None;
                guard.port = None;
            }
        }
        (guard.child.is_some(), guard.port)
    };
    let server_pid = {
        let mut guard = SERVER.lock().map_err(|e| e.to_string())?;
        guard.child.as_mut().map(|c| c.id())
    };
    let memory_bytes = server_pid.and_then(process_memory_bytes);
    let progress = PROGRESS.lock().map(|g| g.clone()).unwrap_or_default();
    Ok(LocalAiStatus {
        model_name: MODEL_NAME.into(),
        model_bytes: MODEL_BYTES,
        runtime_tag: RUNTIME_TAG.into(),
        runtime_installed,
        model_installed: on_disk == MODEL_BYTES,
        model_on_disk_bytes: on_disk,
        loaded,
        port,
        downloading: DOWNLOADING.load(Ordering::SeqCst),
        server_pid,
        memory_bytes,
        progress,
    })
}

#[tauri::command]
pub fn local_ai_status(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    status(&app)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Baixa um arquivo com progresso + cancelamento. Retoma de .part quando o
/// servidor aceita Range (modelo grande: não recomeçar do zero à toa).
fn download_file(
    app: &tauri::AppHandle,
    url: &str,
    dest: &Path,
    phase: &str,
    expected_total: u64,
) -> Result<(), String> {
    let part = dest.with_extension("part");
    let existing = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(60 * 60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.get(url);
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request.send().map_err(|e| format!("download falhou: {e}"))?;
    let resumed = existing > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if !response.status().is_success() {
        return Err(format!("download falhou: HTTP {}", response.status()));
    }
    let start = if resumed { existing } else { 0 };
    let total = response
        .content_length()
        .map(|len| len + start)
        .unwrap_or(expected_total);
    let mut file = if resumed {
        std::fs::OpenOptions::new().append(true).open(&part)
    } else {
        std::fs::File::create(&part)
    }
    .map_err(|e| e.to_string())?;
    let mut downloaded = start;
    let mut buf = [0u8; 1 << 18];
    let mut last_emit = std::time::Instant::now();
    loop {
        if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
            drop(file);
            set_progress(app, "cancelled", downloaded, total, "Download cancelado (parcial guardado pra retomar).");
            return Err("cancelled".into());
        }
        let n = response.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        downloaded += n as u64;
        if last_emit.elapsed() > std::time::Duration::from_millis(400) {
            last_emit = std::time::Instant::now();
            set_progress(app, phase, downloaded, total, "");
        }
    }
    drop(file);
    set_progress(app, phase, downloaded, total, "");
    if dest.exists() {
        std::fs::remove_file(dest).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    Ok(())
}

/// Checksum do runtime publicado pela API do GitHub (digest do asset).
fn runtime_expected_sha256() -> Option<String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent("nova-generator")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;
    let value: serde_json::Value = client.get(RUNTIME_API).send().ok()?.json().ok()?;
    value
        .get("assets")?
        .as_array()?
        .iter()
        .find(|a| a.get("name").and_then(|n| n.as_str()) == Some(RUNTIME_ASSET))?
        .get("digest")?
        .as_str()?
        .strip_prefix("sha256:")
        .map(|s| s.to_lowercase())
}

fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else { continue };
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut target = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn download_all(app: &tauri::AppHandle) -> Result<(), String> {
    // 1) Runtime llama.cpp (~25 MB), com checksum da API do GitHub.
    let rdir = runtime_dir(app)?;
    if find_server_binary(&rdir).is_none() {
        let zip_path = base_dir(app)?.join(RUNTIME_ASSET);
        set_progress(app, "runtime", 0, 0, "Baixando o motor llama.cpp (~25 MB)…");
        download_file(app, RUNTIME_URL, &zip_path, "runtime", 26_000_000)?;
        if let Some(expected) = runtime_expected_sha256() {
            set_progress(app, "verifying", 0, 0, "Conferindo o checksum do motor…");
            let actual = sha256_file(&zip_path)?;
            if actual != expected {
                let _ = std::fs::remove_file(&zip_path);
                return Err("checksum do llama.cpp não confere — download descartado.".into());
            }
        }
        extract_zip(&zip_path, &rdir)?;
        let _ = std::fs::remove_file(&zip_path);
        if find_server_binary(&rdir).is_none() {
            return Err("llama-server não encontrado no pacote baixado.".into());
        }
    }
    // 2) Modelo Qwen3 4B Q4_K_M (~2,5 GB), checksum fixo conhecido.
    let model = model_path(app)?;
    let on_disk = std::fs::metadata(&model).map(|m| m.len()).unwrap_or(0);
    if on_disk != MODEL_BYTES {
        set_progress(app, "model", 0, MODEL_BYTES, "Baixando o modelo Qwen3 4B (~2,5 GB)…");
        download_file(app, MODEL_URL, &model, "model", MODEL_BYTES)?;
    }
    set_progress(app, "verifying", MODEL_BYTES, MODEL_BYTES, "Conferindo o checksum do modelo…");
    let actual = sha256_file(&model)?;
    if actual != MODEL_SHA256 {
        let _ = std::fs::remove_file(&model);
        return Err("checksum do modelo não confere — arquivo descartado, tente baixar de novo.".into());
    }
    set_progress(app, "done", MODEL_BYTES, MODEL_BYTES, "IA local pronta pra carregar.");
    Ok(())
}

/// Download sob demanda: SÓ é chamado por clique explícito na UI ou op do
/// Modo IA com confirmDownload:true (custo avisado antes). Roda em thread,
/// progresso por evento `local-ai-progress`, cancelável.
#[tauri::command]
pub fn local_ai_download(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return status(&app);
    }
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = download_all(&handle);
        DOWNLOADING.store(false, Ordering::SeqCst);
        if let Err(error) = result {
            if error != "cancelled" {
                set_progress(&handle, "failed", 0, 0, &error);
            }
        }
        let _ = handle.emit("local-ai-status", status(&handle).ok());
    });
    status(&app)
}

#[tauri::command]
pub fn local_ai_cancel_download() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
}

fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    Ok(listener.local_addr().map_err(|e| e.to_string())?.port())
}

/// Carrega o modelo: sobe o llama-server só em 127.0.0.1 e espera /health.
#[tauri::command]
pub fn local_ai_load(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let current = status(&app)?;
    if current.loaded {
        return Ok(current);
    }
    if !current.runtime_installed || !current.model_installed {
        return Err("IA local ainda não baixada — baixe o modelo primeiro (botão na tela ou op local_ai_download com confirmDownload:true). Sem ela, a produção segue com o Jokeborg direto.".into());
    }
    let binary = find_server_binary(&runtime_dir(&app)?).ok_or("llama-server não encontrado.")?;
    let port = free_port()?;
    let mut command = Command::new(&binary);
    command
        .arg("-m").arg(model_path(&app)?)
        .arg("--host").arg("127.0.0.1")
        .arg("--port").arg(port.to_string())
        .arg("-c").arg("8192")
        .arg("--jinja")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = command.spawn().map_err(|e| format!("não consegui subir o llama-server: {e}"))?;
    {
        let mut guard = SERVER.lock().map_err(|e| e.to_string())?;
        guard.child = Some(child);
        guard.port = Some(port);
    }
    // Espera ficar saudável (carregar 2,5 GB em CPU leva segundos/minutos).
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    loop {
        if let Ok(resp) = client.get(format!("http://127.0.0.1:{port}/health")).send() {
            if resp.status().is_success() {
                break;
            }
        }
        let alive = {
            let mut guard = SERVER.lock().map_err(|e| e.to_string())?;
            match guard.child.as_mut() {
                Some(child) => !matches!(child.try_wait(), Ok(Some(_))),
                None => false,
            }
        };
        if !alive {
            unload();
            return Err("llama-server encerrou ao carregar o modelo (memória insuficiente?).".into());
        }
        if std::time::Instant::now() > deadline {
            unload();
            return Err("llama-server demorou demais pra carregar o modelo.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(700));
    }
    let _ = app.emit("local-ai-status", status(&app).ok());
    status(&app)
}

fn unload() {
    if let Ok(mut guard) = SERVER.lock() {
        if let Some(mut child) = guard.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        guard.port = None;
    }
}

#[tauri::command]
pub fn local_ai_unload(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    unload();
    let _ = app.emit("local-ai-status", status(&app).ok());
    status(&app)
}

/// Apaga modelo + runtime (libera ~2,5 GB). UI/op exigem confirmação.
#[tauri::command]
pub fn local_ai_delete(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    unload();
    let dir = base_dir(&app)?;
    let _ = std::fs::remove_file(dir.join(MODEL_FILE));
    let _ = std::fs::remove_file(dir.join(MODEL_FILE).with_extension("part"));
    let _ = std::fs::remove_dir_all(runtime_dir(&app)?);
    set_progress(&app, "idle", 0, 0, "IA local removida.");
    status(&app)
}

#[derive(Debug, Deserialize)]
pub struct ChatRequest {
    pub system: String,
    pub user: String,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub temperature: Option<f32>,
}

#[derive(Debug, Serialize)]
pub struct ChatResponse {
    pub text: String,
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
}

/// Uma conversa com a IA local (rascunho). Quem monta o prompt e revisa o
/// resultado é o Jokeborg (Modo IA) — aqui é só o motor.
#[tauri::command]
pub fn local_ai_chat(app: tauri::AppHandle, request: ChatRequest) -> Result<ChatResponse, String> {
    let current = status(&app)?;
    let Some(port) = current.port.filter(|_| current.loaded) else {
        return Err("IA local não está carregada — carregue antes (local_ai_load) ou siga com o Jokeborg direto.".into());
    };
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(900))
        .build()
        .map_err(|e| e.to_string())?;
    let body = serde_json::json!({
        "model": MODEL_NAME,
        "messages": [
            { "role": "system", "content": request.system },
            { "role": "user", "content": request.user },
        ],
        "max_tokens": request.max_tokens.unwrap_or(2048),
        "temperature": request.temperature.unwrap_or(0.3),
        "stream": false,
        // Qwen3 sem raciocínio: o thinking comia os tokens e o lote
        // voltava vazio (teste de 22/12/2026).
        "chat_template_kwargs": { "enable_thinking": false },
    });
    let response = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&body)
        .send()
        .map_err(|e| format!("IA local não respondeu: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("IA local retornou HTTP {}", response.status()));
    }
    let value: serde_json::Value = response.json().map_err(|e| e.to_string())?;
    let text = value
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if text.is_empty() {
        return Err("IA local respondeu vazio.".into());
    }
    Ok(ChatResponse {
        text,
        prompt_tokens: value.pointer("/usage/prompt_tokens").and_then(|v| v.as_u64()),
        completion_tokens: value.pointer("/usage/completion_tokens").and_then(|v| v.as_u64()),
    })
}

/// RAM do processo do llama-server (visibilidade pro Juliano).
fn process_memory_bytes(pid: u32) -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        let output = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        // "llama-server.exe","1234","Console","1","3.456.789 K"
        let mem = text.rsplit(',').next()?.trim().trim_matches('"');
        let kb: u64 = mem.trim_end_matches('K').trim().replace(['.', ','], "").parse().ok()?;
        Some(kb * 1024)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
        None
    }
}

pub fn shutdown() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
    unload();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_pinned() {
        assert_eq!(MODEL_BYTES, 2_497_280_256);
        assert_eq!(MODEL_SHA256.len(), 64);
        assert!(MODEL_URL.contains("Qwen3-4B-Q4_K_M.gguf"));
        assert!(RUNTIME_URL.contains(RUNTIME_TAG));
        assert!(RUNTIME_URL.contains(RUNTIME_ASSET));
    }

    #[test]
    fn finds_server_binary_recursively() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("bin");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("llama-server.exe"), b"x").unwrap();
        assert_eq!(find_server_binary(dir.path()), Some(nested.join("llama-server.exe")));
        assert_eq!(find_server_binary(&dir.path().join("nope")), None);
    }
}
