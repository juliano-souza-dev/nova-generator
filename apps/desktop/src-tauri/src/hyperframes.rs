//! HyperFrames no Nova (22/12/2026, pedido do Juliano após ler a docs).
//!
//! Motor de exportação motion AO LADO do TTK atual (fallback intacto):
//! vídeo = HTML animado (GSAP), Chrome headless captura frame a frame,
//! FFmpeg codifica — determinístico, Apache-2.0, grátis, sem conta.
//! Runtime sob demanda: nada baixa sem clique explícito
//! ou op com confirmDownload:true (custo avisado antes: Node 22 ~35 MB +
//! CLI hyperframes + Chrome headless ~286 MB ≈ 350 MB no total).
//! Quem ordena render é o Jokeborg pelo Modo IA (ops hyperframes_*);
//! a fila e o progresso aparecem na Central de processamento.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

pub const CLI_VERSION: &str = "0.10.63";
pub const NODE_VERSION: &str = "22.14.0";
pub const NODE_ASSET: &str = "node-v22.14.0-win-x64.zip";
pub const NODE_URL: &str = "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip";
pub const NODE_BYTES: u64 = 34_906_389;
pub const NODE_SHA256: &str =
    "55b639295920b219bb2acbcfa00f90393a2789095b7323f79475c9f34795f217";
pub const GSAP_URL: &str = "https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js";
pub const GSAP_SHA256: &str =
    "92bb9a96476f983d212a2bc4f54c889039c1696dd4461d40a736860938570fbb";
/// Estimativa honesta mostrada antes do download (medido no teste).
pub const TOTAL_ESTIMATE_BYTES: u64 = 350_000_000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HfProgress {
    pub phase: String, // idle|node|cli|browser|verifying|done|failed|cancelled
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HyperframesStatus {
    pub cli_version: String,
    pub node_version: String,
    pub total_estimate_bytes: u64,
    pub node_installed: bool,
    pub cli_installed: bool,
    pub browser_installed: bool,
    pub installed: bool,
    pub downloading: bool,
    pub rendering: bool,
    pub progress: HfProgress,
}

static PROGRESS: Mutex<HfProgress> = Mutex::new(HfProgress {
    phase: String::new(),
    downloaded_bytes: 0,
    total_bytes: 0,
    message: String::new(),
});
static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static RENDERING: AtomicBool = AtomicBool::new(false);
static CANCEL_RENDER: AtomicBool = AtomicBool::new(false);

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("hyperframes");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn node_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join(format!("node-v{NODE_VERSION}-win-x64")))
}
fn node_exe(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(node_dir(app)?.join("node.exe"))
}
fn cli_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join("cli"))
}
fn cli_entry(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(cli_dir(app)?
        .join("node_modules")
        .join("hyperframes")
        .join("dist")
        .join("cli.js"))
}
fn browser_marker(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join("browser-ready.json"))
}
fn gsap_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(base_dir(app)?.join("assets").join("gsap.min.js"))
}

fn set_progress(app: &tauri::AppHandle, phase: &str, downloaded: u64, total: u64, message: &str) {
    let progress = HfProgress {
        phase: phase.into(),
        downloaded_bytes: downloaded,
        total_bytes: total,
        message: message.into(),
    };
    if let Ok(mut guard) = PROGRESS.lock() {
        *guard = progress.clone();
    }
    let _ = app.emit("hyperframes-progress", progress);
}

pub fn status(app: &tauri::AppHandle) -> Result<HyperframesStatus, String> {
    let node_installed = node_exe(app)?.is_file();
    let cli_installed = cli_entry(app)?.is_file();
    let browser_installed = browser_marker(app)?.is_file();
    Ok(HyperframesStatus {
        cli_version: CLI_VERSION.into(),
        node_version: NODE_VERSION.into(),
        total_estimate_bytes: TOTAL_ESTIMATE_BYTES,
        node_installed,
        cli_installed,
        browser_installed,
        installed: node_installed && cli_installed && browser_installed,
        downloading: DOWNLOADING.load(Ordering::SeqCst),
        rendering: RENDERING.load(Ordering::SeqCst),
        progress: PROGRESS.lock().map(|g| g.clone()).unwrap_or_default(),
    })
}

#[tauri::command]
pub fn hyperframes_status(app: tauri::AppHandle) -> Result<HyperframesStatus, String> {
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

fn download_file(
    app: &tauri::AppHandle,
    url: &str,
    dest: &Path,
    phase: &str,
    expected_total: u64,
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let part = dest.with_extension("part");
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(60 * 60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(url)
        .send()
        .map_err(|e| format!("download falhou: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("download falhou: HTTP {}", response.status()));
    }
    let total = response.content_length().unwrap_or(expected_total);
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut downloaded = 0u64;
    let mut buf = [0u8; 1 << 18];
    let mut last_emit = std::time::Instant::now();
    loop {
        if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
            drop(file);
            let _ = std::fs::remove_file(&part);
            set_progress(app, "cancelled", downloaded, total, "Download cancelado.");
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
    if dest.exists() {
        std::fs::remove_file(dest).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    Ok(())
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

/// Extrai um percentual ("42%", "42.5 %") de uma linha de log do CLI.
pub fn parse_percent(line: &str) -> Option<f64> {
    let bytes = line.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b != b'%' { continue; }
        let mut j = i;
        while j > 0 && bytes[j - 1] == b' ' { j -= 1; }
        let end = j;
        while j > 0 && (bytes[j - 1].is_ascii_digit() || bytes[j - 1] == b'.' || bytes[j - 1] == b',') { j -= 1; }
        if j < end {
            if let Ok(v) = line[j..end].replace(',', ".").parse::<f64>() {
                if (0.0..=100.0).contains(&v) { return Some(v); }
            }
        }
    }
    None
}

/// Roda um comando filho com cancelamento, watchdog e linhas de log.
///
/// Correção 26/12 (export "fica exportando e nunca termina"):
/// - sem teto, um Chrome headless/FFmpeg pendurado segurava o export
///   para sempre (UI em "Exportando..." sem erro nem saída);
/// - `reader.join()` após a saída do filho travava se um neto
///   (Chrome/FFmpeg) herdasse o pipe e continuasse vivo;
/// - cancelar matava só o Node: Chrome/FFmpeg órfãos seguiam segurando
///   arquivos e o próximo render também pendurava.
/// Agora: silêncio > `stall` ou total > `total` mata a ÁRVORE e devolve
/// erro claro; leitores gravam em buffers compartilhados e nunca são
/// aguardados indefinidamente.
fn run_child(
    app: &tauri::AppHandle,
    phase: &str,
    mut command: Command,
    cancel: &AtomicBool,
    stall: std::time::Duration,
    total: std::time::Duration,
) -> Result<String, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::process::hide_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| format!("não consegui executar o processo: {e}"))?;
    let started = std::time::Instant::now();
    let last_activity = Arc::new(Mutex::new(std::time::Instant::now()));
    let lines_buf = Arc::new(Mutex::new(Vec::<String>::new()));
    let err_buf = Arc::new(Mutex::new(String::new()));
    if let Some(out) = child.stdout.take() {
        let app_clone = app.clone();
        let phase_owned = phase.to_string();
        let activity = Arc::clone(&last_activity);
        let sink = Arc::clone(&lines_buf);
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let trimmed = line.trim().to_string();
                if trimmed.is_empty() { continue; }
                if let Ok(mut guard) = activity.lock() { *guard = std::time::Instant::now(); }
                set_progress(&app_clone, &phase_owned, 0, 0, &trimmed);
                // Barra do Exportar MP4: sem isto ela ficava em 0% o
                // render inteiro (só o motor TTK emitia export-progress).
                if phase_owned == "render" {
                    if let Some(percent) = parse_percent(&trimmed) {
                        let _ = app_clone.emit("export-progress", serde_json::json!({ "percent": percent }));
                    }
                }
                if let Ok(mut guard) = sink.lock() { guard.push(trimmed); }
            }
        });
    }
    if let Some(err) = child.stderr.take() {
        let activity = Arc::clone(&last_activity);
        let sink = Arc::clone(&err_buf);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(err);
            let mut chunk = [0u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if let Ok(mut guard) = activity.lock() { *guard = std::time::Instant::now(); }
                        if let Ok(mut guard) = sink.lock() {
                            guard.push_str(&String::from_utf8_lossy(&chunk[..n]));
                        }
                    }
                }
            }
        });
    }
    let exit = loop {
        if cancel.load(Ordering::SeqCst) {
            crate::process::kill_child_tree(&mut child);
            return Err("cancelled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
        let silent = last_activity.lock().map(|g| g.elapsed()).unwrap_or_default();
        if silent > stall {
            crate::process::kill_child_tree(&mut child);
            return Err(format!(
                "o processo travou: {} min sem nenhuma saída e foi interrompido. Tente exportar de novo; se repetir, feche o Nova, reabra e tente um trecho menor.",
                stall.as_secs() / 60
            ));
        }
        if started.elapsed() > total {
            crate::process::kill_child_tree(&mut child);
            return Err(format!(
                "o processo excedeu o tempo limite de {} min e foi interrompido.",
                total.as_secs() / 60
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    };
    // Graça curta p/ drenar o pipe; nunca join() (neto com pipe herdado
    // travaria o retorno mesmo com o filho já morto).
    std::thread::sleep(std::time::Duration::from_millis(400));
    let lines = lines_buf.lock().map(|g| g.clone()).unwrap_or_default();
    let err_text = err_buf.lock().map(|g| g.clone()).unwrap_or_default();
    if !exit.success() {
        let tail: String = err_text
            .lines()
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" · ");
        return Err(if tail.is_empty() {
            format!("processo saiu com código {:?}", exit.code())
        } else {
            tail
        });
    }
    Ok(lines.join("\n"))
}

fn node_command(app: &tauri::AppHandle) -> Result<Command, String> {
    let mut command = crate::process::hidden_command(node_exe(app)?);
    // Cache do Chrome/CLI dentro da pasta do Nova (apagar = apagar tudo).
    command.env("HOME", base_dir(app)?);
    command.env("USERPROFILE", base_dir(app)?);
    command.env("HYPERFRAMES_TELEMETRY", "0");
    command.env("DO_NOT_TRACK", "1");
    Ok(command)
}

fn download_all(app: &tauri::AppHandle) -> Result<(), String> {
    let base = base_dir(app)?;
    // 1) Node 22 portátil (~35 MB), checksum fixo do SHASUMS oficial.
    if !node_exe(app)?.is_file() {
        let zip_path = base.join(NODE_ASSET);
        set_progress(app, "node", 0, NODE_BYTES, "Baixando o Node 22 (~35 MB)…");
        download_file(app, NODE_URL, &zip_path, "node", NODE_BYTES)?;
        set_progress(app, "verifying", NODE_BYTES, NODE_BYTES, "Conferindo o checksum do Node…");
        if sha256_file(&zip_path)? != NODE_SHA256 {
            let _ = std::fs::remove_file(&zip_path);
            return Err("checksum do Node não confere — download descartado.".into());
        }
        extract_zip(&zip_path, &base)?;
        let _ = std::fs::remove_file(&zip_path);
        if !node_exe(app)?.is_file() {
            return Err("node.exe não encontrado no pacote baixado.".into());
        }
    }
    // 2) CLI hyperframes pinado (npm install local, sem global).
    if !cli_entry(app)?.is_file() {
        set_progress(app, "cli", 0, 0, &format!("Instalando o HyperFrames {CLI_VERSION}…"));
        let dir = cli_dir(app)?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(
            dir.join("package.json"),
            format!(
                "{{\"name\":\"nova-hyperframes-runtime\",\"private\":true,\"dependencies\":{{\"hyperframes\":\"{CLI_VERSION}\"}}}}"
            ),
        )
        .map_err(|e| e.to_string())?;
        let npm_cli = node_dir(app)?
            .join("node_modules")
            .join("npm")
            .join("bin")
            .join("npm-cli.js");
        let mut command = node_command(app)?;
        command
            .arg(&npm_cli)
            .arg("install")
            .arg("--no-audit")
            .arg("--no-fund")
            .current_dir(&dir);
        run_child(app, "cli", command, &CANCEL_DOWNLOAD, std::time::Duration::from_secs(10*60), std::time::Duration::from_secs(60*60))?;
        if !cli_entry(app)?.is_file() {
            return Err("CLI do HyperFrames não encontrado após o npm install.".into());
        }
    }
    // 3) GSAP local (composição não depende de CDN pra renderizar).
    let gsap = gsap_path(app)?;
    if !gsap.is_file() || sha256_file(&gsap).map(|h| h != GSAP_SHA256).unwrap_or(true) {
        download_file(app, GSAP_URL, &gsap, "cli", 72_927)?;
        if sha256_file(&gsap)? != GSAP_SHA256 {
            let _ = std::fs::remove_file(&gsap);
            return Err("checksum do GSAP não confere — download descartado.".into());
        }
    }
    // 4) Chrome headless do render (~286 MB) + telemetria desligada.
    if !browser_marker(app)?.is_file() {
        set_progress(app, "browser", 0, 0, "Baixando o Chrome headless do render (~286 MB)…");
        let mut telemetry = node_command(app)?;
        telemetry.arg(cli_entry(app)?).args(["telemetry", "disable"]);
        let _ = run_child(app, "browser", telemetry, &CANCEL_DOWNLOAD, std::time::Duration::from_secs(2*60), std::time::Duration::from_secs(5*60));
        let mut command = node_command(app)?;
        command.arg(cli_entry(app)?).args(["browser", "ensure"]);
        run_child(app, "browser", command, &CANCEL_DOWNLOAD, std::time::Duration::from_secs(10*60), std::time::Duration::from_secs(60*60))?;
        std::fs::write(
            browser_marker(app)?,
            format!("{{\"cli\":\"{CLI_VERSION}\",\"ready\":true}}"),
        )
        .map_err(|e| e.to_string())?;
    }
    set_progress(app, "done", 0, 0, "HyperFrames pronto pra renderizar.");
    Ok(())
}

/// Download sob demanda: SÓ clique explícito ou op confirmDownload:true.
#[tauri::command]
pub fn hyperframes_download(app: tauri::AppHandle) -> Result<HyperframesStatus, String> {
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
        let _ = handle.emit("hyperframes-status", status(&handle).ok());
    });
    status(&app)
}

#[tauri::command]
pub fn hyperframes_cancel_download() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
}

/// Apaga o runtime inteiro (libera ~350 MB). UI/op exigem confirmação.
#[tauri::command]
pub fn hyperframes_delete(app: tauri::AppHandle) -> Result<HyperframesStatus, String> {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
    CANCEL_RENDER.store(true, Ordering::SeqCst);
    let dir = base_dir(&app)?;
    let _ = std::fs::remove_dir_all(&dir);
    set_progress(&app, "idle", 0, 0, "HyperFrames removido.");
    status(&app)
}

#[derive(Debug, Deserialize)]
pub struct RenderRequest {
    /// HTML completo da composição (Jokeborg gera do roteiro aprovado).
    pub html: String,
    /// Nome do arquivo de saída (sem caminho), ex. "moment-9.mp4".
    #[serde(default)]
    pub output_name: Option<String>,
    /// draft | looks | delivery
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub fps: Option<u32>,
    /// Mídias da timeline: copiadas p/ assets/ da composição (preview=export).
    #[serde(default)]
    pub assets: Vec<RenderAsset>,
    /// Destino final do Exportar MP4; o render é copiado pra lá.
    #[serde(default)]
    pub destination: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RenderAsset {
    pub source_path: String,
    pub name: String,
}

/// Nome seguro dentro de assets/: sem caminho, sem traversal.
pub fn safe_asset_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("asset");
    let safe: String = base.chars().filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')).collect();
    if safe.is_empty() || safe.starts_with('.') { "asset.bin".into() } else { safe }
}

#[derive(Debug, Serialize)]
pub struct RenderResult {
    pub output_path: String,
    pub composition_dir: String,
}

/// Renderiza uma composição. Progresso por evento `hyperframes-render`
/// (linhas do CLI); cancelável via hyperframes_cancel_render. O export
/// TTK atual continua sendo o fallback quando o runtime não está baixado.
#[tauri::command]
pub async fn hyperframes_render(
    app: tauri::AppHandle,
    request: RenderRequest,
) -> Result<RenderResult, String> {
    let current = status(&app)?;
    if !current.installed {
        return Err("HyperFrames ainda não baixado (~350 MB) — baixe em Configurações → HyperFrames ou via op hyperframes_download com confirmDownload:true. Fallback: export TTK atual.".into());
    }
    if RENDERING.swap(true, Ordering::SeqCst) {
        return Err("já existe um render HyperFrames em andamento — aguarde ou cancele.".into());
    }
    CANCEL_RENDER.store(false, Ordering::SeqCst);
    // Render fora da thread principal: comando síncrono congelava a UI
    // inteira durante o export (validado no shop for, v0.4.14).
    let app2 = app.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || render_inner(&app2, &request)).await;
    RENDERING.store(false, Ordering::SeqCst);
    let result = joined.map_err(|e| e.to_string())?;
    let _ = app.emit("hyperframes-status", status(&app).ok());
    result
}

fn render_inner(app: &tauri::AppHandle, request: &RenderRequest) -> Result<RenderResult, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = base_dir(app)?.join("renders").join(stamp.to_string());
    std::fs::create_dir_all(dir.join("assets")).map_err(|e| e.to_string())?;
    // GSAP local ao lado da composição: render offline de verdade.
    let gsap_dest = dir.join("assets").join("gsap.min.js");
    std::fs::copy(gsap_path(app)?, &gsap_dest).map_err(|e| e.to_string())?;
    for asset in &request.assets {
        let source = Path::new(&asset.source_path);
        if !source.is_file() {
            return Err(format!("mídia da timeline não encontrada: {}", asset.source_path));
        }
        std::fs::copy(source, dir.join("assets").join(safe_asset_name(&asset.name)))
            .map_err(|e| format!("não consegui copiar {}: {e}", asset.name))?;
    }
    std::fs::write(dir.join("index.html"), &request.html).map_err(|e| e.to_string())?;
    std::fs::write(
        dir.join("package.json"),
        format!(
            "{{\"name\":\"nova-hyperframes-composition\",\"private\":true,\"scripts\":{{\"render\":\"hyperframes render\"}}}}"
        ),
    )
    .map_err(|e| e.to_string())?;
    let output_name = request
        .output_name
        .clone()
        .unwrap_or_else(|| "hyperframes.mp4".into());
    let safe_name: String = output_name
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let output = dir.join(if safe_name.is_empty() { "hyperframes.mp4" } else { &safe_name });
    let quality = match request.quality.as_deref() {
        Some("draft") => "draft",
        Some("delivery") => "delivery",
        _ => "looks",
    };
    let mut command = node_command(app)?;
    command
        .arg(cli_entry(app)?)
        .arg("render")
        .arg(&dir)
        .arg("-o")
        .arg(&output)
        .arg("-q")
        .arg(quality)
        .arg("-f")
        .arg(request.fps.unwrap_or(30).to_string())
        .current_dir(&dir);
    // FFmpeg/FFprobe gerenciados pelo Nova: o CLI exige os dois e não
    // pode depender do PATH do Windows (o app não instala nada global).
    // ensure_media_tools resolve o caminho real (Resources/tools/ffmpeg/…)
    // e provisiona sob demanda se ainda não existir.
    let tools = crate::media_tools::ensure_media_tools(app)?;
    command.env("HYPERFRAMES_FFMPEG_PATH", &tools.ffmpeg);
    command.env("HYPERFRAMES_FFPROBE_PATH", &tools.ffprobe);
    if let Some(bin) = tools.ffmpeg.parent() {
        let path = std::env::var("PATH").unwrap_or_default();
        command.env("PATH", format!("{};{}", bin.display(), path));
    }
    run_child(app, "render", command, &CANCEL_RENDER, std::time::Duration::from_secs(10*60), std::time::Duration::from_secs(90*60))?;
    if !output.is_file() {
        return Err("render terminou sem gerar o MP4 — veja o log na Central de processamento.".into());
    }
    if let Some(destination) = &request.destination {
        if let Some(parent) = Path::new(destination).parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(&output, destination)
            .map_err(|e| format!("render pronto, mas não consegui copiar p/ {destination}: {e}"))?;
    }
    Ok(RenderResult {
        output_path: output.to_string_lossy().into_owned(),
        composition_dir: dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn hyperframes_cancel_render() {
    CANCEL_RENDER.store(true, Ordering::SeqCst);
}

pub fn shutdown() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
    CANCEL_RENDER.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_names_are_safe() {
        assert_eq!(safe_asset_name("friends.mp4"), "friends.mp4");
        assert_eq!(safe_asset_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_asset_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_asset_name(""), "asset.bin");
    }

    #[test]
    fn percent_is_parsed_from_cli_lines() {
        assert_eq!(parse_percent("Rendering 42%"), Some(42.0));
        assert_eq!(parse_percent("frame 100/200 (50.5 %)"), Some(50.5));
        assert_eq!(parse_percent("sem percentual"), None);
        assert_eq!(parse_percent("200%"), None);
    }

    #[test]
    fn catalog_is_pinned() {
        assert_eq!(CLI_VERSION, "0.10.63");
        assert_eq!(NODE_SHA256.len(), 64);
        assert_eq!(GSAP_SHA256.len(), 64);
        assert!(NODE_URL.contains(NODE_VERSION));
        assert!(NODE_URL.contains(NODE_ASSET));
    }
}
