use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, time::{SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Emitter, Manager};

const TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String, pub name: String, pub original_name: String, pub kind: String,
    pub mime_type: String, pub size_bytes: u64, pub relative_path: String, pub source: String,
    pub source_url: Option<String>, pub source_video_id: Option<String>,
    pub source_start_ms: Option<u64>, pub source_end_ms: Option<u64>,
    pub duration_ms: Option<u64>, pub created_at: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeInspection {
    pub video_id: String, pub url: String, pub title: String, pub channel: Option<String>,
    pub duration_ms: Option<u64>, pub thumbnail: Option<String>, pub qualities: Vec<u32>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeCacheEntry {
    pub video_id: String, pub title: String, pub duration_ms: Option<u64>,
    pub file_path: String, pub updated_at: u64, pub expires_at: u64, pub reused: bool,
    /// Altura máxima pedida no download (0 = melhor resolução). O reuso
    /// só vale se o cache satisfaz o pedido — nunca degradar em silêncio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_height: Option<u32>,
}

/// O cache satisfaz o pedido? 0 = melhor resolução (só cache 0 serve);
/// pedido com teto aceita cache 0 ou teto maior/igual. Manifesto antigo
/// sem maxHeight assume 1080 (padrão histórico dos dois caminhos).
pub(crate) fn cache_satisfies_height(cached: Option<u32>, requested: u32) -> bool {
    let cached = cached.unwrap_or(1080);
    if requested == 0 { cached == 0 } else { cached == 0 || cached >= requested }
}
/// ID do vídeo direto da URL (watch?v=, youtu.be/, shorts/, embed/),
/// sem consultar o YouTube — é o que permite reusar cache/trecho local
/// pulando inspect/download quando a qualidade já serve.
pub(crate) fn youtube_video_id(raw: &str) -> Option<String> {
    let url = validate_youtube_url(raw).ok()?;
    let valid = |id: &str| id.len() == 11
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if let Some(query) = url.split('?').nth(1) {
        for pair in query.split('&') {
            if let Some(id) = pair.strip_prefix("v=") {
                let id = id.split(['#', '/']).next().unwrap_or("");
                if valid(id) { return Some(id.to_string()); }
            }
        }
    }
    for marker in ["youtu.be/", "/shorts/", "/embed/", "/live/"] {
        if let Some(rest) = url.split(marker).nth(1) {
            let id = rest.split(['?', '#', '/', '&']).next().unwrap_or("");
            if valid(id) { return Some(id.to_string()); }
        }
    }
    None
}

/// Cache local válido e com qualidade suficiente? Devolve a entrada
/// reusável sem tocar na rede. Expirado ou qualidade menor = None
/// (baixa de novo na maior qualidade pedida, nunca degrada em silêncio).
fn reusable_cache_entry(media: &Path, video_id: &str, height: u32) -> Option<YoutubeCacheEntry> {
    let video = media.join(format!("{video_id}.mp4"));
    if !video.is_file() || fs::metadata(&video).map(|m| m.len()).unwrap_or(0) == 0 { return None; }
    let manifest = fs::read(media.join(format!("{video_id}.json"))).ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())?;
    let expires_at = manifest.get("expiresAt").and_then(Value::as_u64)?;
    if expires_at <= now_ms() { return None; }
    let max_height = manifest.get("maxHeight").and_then(Value::as_u64).map(|h| h as u32);
    if !cache_satisfies_height(max_height, height) { return None; }
    Some(YoutubeCacheEntry {
        video_id: video_id.to_string(),
        title: manifest.get("title").and_then(Value::as_str).unwrap_or("Vídeo do YouTube").to_string(),
        duration_ms: manifest.get("durationMs").and_then(Value::as_u64),
        file_path: video.to_string_lossy().into_owned(),
        updated_at: now_ms(), expires_at, reused: true,
        max_height: Some(max_height.unwrap_or(1080)),
    })
}

/// Trecho já recortado neste projeto, do mesmo vídeo/recorte e com
/// qualidade que satisfaz o pedido (0 = melhor resolução). Existindo,
/// a produção pula inspect/download/trim inteiros.
#[tauri::command]
pub fn nova_find_reusable_clip(app: AppHandle, project_id: String, url: String,
    start_ms: u64, end_ms: u64, max_height: Option<u32>) -> Result<Option<MediaAsset>, String> {
    let Some(video_id) = youtube_video_id(&url) else { return Ok(None) };
    let height = max_height.unwrap_or(0);
    let root = project_dir(&app, &project_id)?;
    let assets = read_assets(&root)?;
    let Some(asset) = assets.into_iter().find(|a| a.kind == "video"
        && a.source_video_id.as_deref() == Some(video_id.as_str())
        && a.source_start_ms == Some(start_ms) && a.source_end_ms == Some(end_ms)) else {
        return Ok(None);
    };
    let file = root.join(&asset.relative_path);
    if !file.is_file() || fs::metadata(&file).map(|m| m.len()).unwrap_or(0) == 0 { return Ok(None); }
    // Qualidade do trecho = qualidade do cache que o gerou (manifesto).
    // Sem manifesto, assume o padrão histórico 1080 — pedido "melhor
    // resolução" (0) então baixa de novo em vez de reusar menor.
    let media = crate::nova_runtime::manager::root()
        .map_err(|e| format!("Armazenamento do Nova indisponível: {e:#}"))?.join("media");
    let manifest_height = fs::read(media.join(format!("{video_id}.json"))).ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|v| v.get("maxHeight").and_then(Value::as_u64).map(|h| h as u32));
    if !cache_satisfies_height(manifest_height, height) { return Ok(None); }
    Ok(Some(asset))
}

fn now_ms() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn valid_id(v: &str) -> bool { !v.is_empty() && v.len() <= 64 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') }
fn project_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) { return Err("Identificador de projeto inválido.".into()); }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("projects").join(id);
    fs::create_dir_all(dir.join("media")).map_err(|e| e.to_string())?; Ok(dir)
}
fn read_assets(dir: &Path) -> Result<Vec<MediaAsset>, String> {
    let file = dir.join("media.json"); if !file.exists() { return Ok(Vec::new()); }
    let raw = fs::read_to_string(file).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() { return Ok(Vec::new()); }
    serde_json::from_str(&raw).map_err(|e| format!("Biblioteca de mídia inválida: {e}"))
}
fn save_assets(dir: &Path, items: &[MediaAsset]) -> Result<(), String> {
    crate::fsutil::atomic_write(&dir.join("media.json"),
        &serde_json::to_vec_pretty(items).map_err(|e| e.to_string())?)
}
fn append_assets(dir: &Path, added: &[MediaAsset]) -> Result<(), String> {
    let mut all = read_assets(dir)?;
    for item in added { if !all.iter().any(|old| old.id == item.id) { all.insert(0, item.clone()); } }
    save_assets(dir, &all)
}

struct NovaMediaResources { media: PathBuf, ytdlp: PathBuf, app: AppHandle }

fn nova_media_resources(app: &AppHandle) -> Result<NovaMediaResources, String> {
    let root = crate::nova_runtime::manager::root()
        .map_err(|error| format!("Não foi possível localizar o armazenamento do Nova: {error:#}"))?;
    let media = root.join("media");
    fs::create_dir_all(&media)
        .map_err(|error| format!("Não foi possível preparar a biblioteca local de mídia: {error}"))?;
    let ytdlp = crate::nova_runtime::dependency_manager::ensure_dependency(&root, "yt-dlp")
        .map_err(|error| format!("Não foi possível preparar o yt-dlp: {error:#}"))?;
    Ok(NovaMediaResources { media, ytdlp, app: app.clone() })
}

pub fn nova_ffmpeg_path(app: &AppHandle) -> Result<PathBuf, String> {
    crate::media_tools::ensure_media_tools(app).map(|tools| tools.ffmpeg)
}

#[tauri::command]
pub fn nova_authorize_youtube_preview(app: AppHandle, video_id: String) -> Result<String, String> {
    if video_id.len() != 11 || !video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("ID do vídeo inválido.".into());
    }
    let s = nova_media_resources(&app)?;
    let canonical_root = s.media.canonicalize().map_err(|e| format!("Biblioteca local de mídia indisponível: {e}"))?;
    let canonical_video = s.media.join(format!("{video_id}.mp4")).canonicalize()
        .map_err(|_| "Vídeo original não encontrado na biblioteca local.".to_string())?;
    if !canonical_video.starts_with(&canonical_root) || !canonical_video.is_file() {
        return Err("Arquivo de pré-visualização inválido.".into());
    }
    app.asset_protocol_scope().allow_file(&canonical_video)
        .map_err(|e| format!("Não foi possível liberar a pré-visualização do vídeo: {e}"))?;
    Ok(crate::fsutil::webview_path(&canonical_video))
}

fn run_ytdlp(s: &NovaMediaResources, args: &[String], timeout: std::time::Duration) -> Result<std::process::Output, String> {
    let mut cmd = crate::process::hidden_command(&s.ytdlp);
    // Metadata inspection does not require FFmpeg. Download and media-processing
    // operations provision the complete pair before yt-dlp starts.
    // --ffmpeg-location must come BEFORE args: callers end args with
    // "--" + URL, and anything appended after "--" is treated by yt-dlp as
    // another URL to download (the Windows path then fails as scheme "c").
    if !args.iter().any(|argument| argument == "--skip-download") {
        let tools = crate::media_tools::ensure_media_tools(&s.app)?;
        if let Some(parent) = tools.ffmpeg.parent() {
            cmd.arg("--ffmpeg-location").arg(parent);
        }
    }
    cmd.args(args);
    // Sem teto, um download pendurado segurava a tarefa para sempre.
    crate::process::output_with_timeout(&mut cmd, timeout, "O yt-dlp", false)
}
/// Aceita só URLs http(s) de hosts do YouTube. Sem isso, um texto colado
/// começando com "-" seria interpretado pelo yt-dlp como opção de linha de
/// comando (ex.: --exec, --batch-file, --cookies-from-browser).
fn validate_youtube_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    if url.is_empty() { return Err("Cole um link do YouTube.".into()); }
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))
        .ok_or("Cole um link válido do YouTube (começando com https://).")?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("")
        .rsplit('@').next().unwrap_or("")
        .split(':').next().unwrap_or("")
        .to_ascii_lowercase();
    const HOSTS: [&str; 8] = [
        "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
        "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be", "www.youtu.be",
    ];
    if !HOSTS.contains(&host.as_str()) {
        return Err("Esse link não é do YouTube. Cole um link de youtube.com ou youtu.be.".into());
    }
    Ok(url.to_string())
}

fn inspect(s: &NovaMediaResources, raw: &str) -> Result<YoutubeInspection, String> {
    let url = validate_youtube_url(raw)?;
    let out = run_ytdlp(s, &vec!["--dump-single-json".into(), "--skip-download".into(), "--no-playlist".into(), "--no-warnings".into(), "--socket-timeout".into(), "20".into(), "--".into(), url], crate::process::YTDLP_INSPECT_TIMEOUT)?;
    if !out.status.success() { return Err(format!("Não foi possível consultar o vídeo: {}", String::from_utf8_lossy(&out.stderr).trim())); }
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|e| format!("Metadados do YouTube inválidos: {e}"))?;
    let id = v.get("id").and_then(Value::as_str).ok_or("O YouTube não informou o ID do vídeo.")?.to_string();
    if id.len() != 11 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') { return Err("ID de vídeo inválido.".into()); }
    let mut heights = std::collections::BTreeSet::new();
    if let Some(formats) = v.get("formats").and_then(Value::as_array) {
        for f in formats {
            if f.get("vcodec").and_then(Value::as_str).is_some_and(|c| c != "none") {
                if let Some(h) = f.get("height").and_then(Value::as_u64) { if h > 0 && h <= 2160 { heights.insert(h as u32); } }
            }
        }
    }
    let mut qualities: Vec<u32> = heights.into_iter().collect(); qualities.reverse();
    Ok(YoutubeInspection {
        video_id: id.clone(), url: format!("https://www.youtube.com/watch?v={id}"),
        title: v.get("title").and_then(Value::as_str).unwrap_or("Vídeo do YouTube").to_string(),
        channel: v.get("channel").or_else(|| v.get("uploader")).and_then(Value::as_str).map(str::to_string),
        duration_ms: v.get("duration").and_then(Value::as_f64).map(|n| (n * 1000.0) as u64),
        thumbnail: v.get("thumbnail").and_then(Value::as_str).map(str::to_string), qualities
    })
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress { project_id: String, status: String, percent: f32, message: String }

#[tauri::command]
pub async fn nova_inspect_youtube(app: AppHandle, url: String) -> Result<YoutubeInspection, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(&nova_media_resources(&app)?, &url)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn nova_prepare_youtube_cache(app: AppHandle, project_id: String, url: String, max_height: Option<u32>) -> Result<YoutubeCacheEntry, String> {
    let emitter = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let send = |status: &str, percent: f32, message: &str| {
            let _ = emitter.emit("media-task-progress", Progress { project_id: project_id.clone(), status: status.into(), percent, message: message.into() });
        };
        send("running", 2.0, "Verificando a biblioteca local...");
        let s = nova_media_resources(&app)?;
        // Cache que já satisfaz a qualidade pedida dispensa inspect E
        // download (era o engasgo: consultar/baixar de novo com o vídeo
        // já disponível). Qualidade menor que a pedida não reusa.
        let height = max_height.unwrap_or(0);
        if height != 0 && !(144..=2160).contains(&height) { return Err("Qualidade selecionada inválida.".into()); }
        if let Some(video_id) = youtube_video_id(&url) {
            let video_lock = crate::infrastructure::youtube_cache::shared_video_lock(&video_id);
            let _video_guard = crate::infrastructure::youtube_cache::lock_guard(&video_lock);
            if let Some(entry) = reusable_cache_entry(&s.media, &video_id, height) {
                // Renova o lease de 7 dias sem tocar na rede.
                let renewed = YoutubeCacheEntry { updated_at: now_ms(),
                    expires_at: now_ms().saturating_add(TTL_MS), ..entry };
                crate::fsutil::atomic_write(&s.media.join(format!("{video_id}.json")),
                    &serde_json::to_vec_pretty(&renewed).map_err(|e| e.to_string())?)?;
                send("completed", 100.0, "Vídeo original reutilizado na biblioteca local.");
                return Ok(renewed);
            }
        }
        send("running", 4.0, "Consultando o vídeo...");
        let info = inspect(&s, &url)?;
        if !s.media.is_dir() { return Err("A biblioteca local de mídia do Nova ainda não está disponível.".into()); }
        let video = s.media.join(format!("{}.mp4", info.video_id));
        let manifest = s.media.join(format!("{}.json", info.video_id));
        // Mesmo lock por vídeo do cache TTK: os dois caminhos gravam os mesmos
        // arquivos, então preparar o mesmo vídeo em paralelo não baixa 2x.
        let video_lock = crate::infrastructure::youtube_cache::shared_video_lock(&info.video_id);
        let _video_guard = crate::infrastructure::youtube_cache::lock_guard(&video_lock);
        // TTL na leitura: só reutiliza dentro do lease de 7 dias. Expirado ou
        // sem manifesto válido, apaga e baixa de novo (antes reutilizava para
        // sempre, renovando o manifesto a cada acesso).
        // Melhor resolução sempre (o vídeo também vira mídia TikTok):
        // sem max_height = 0 = melhor disponível na fonte.
        let height = max_height.unwrap_or(0);
        if height != 0 && !(144..=2160).contains(&height) { return Err("Qualidade selecionada inválida.".into()); }
        let manifest_value = fs::read(&manifest).ok()
            .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
        let manifest_expires_at = manifest_value.as_ref()
            .and_then(|value| value.get("expiresAt").and_then(Value::as_u64));
        let manifest_max_height = manifest_value.as_ref()
            .and_then(|value| value.get("maxHeight").and_then(Value::as_u64))
            .map(|h| h as u32);
        let mut reused = video.is_file() && fs::metadata(&video).map(|m| m.len() > 0).unwrap_or(false)
            && manifest_expires_at.is_some_and(|expires_at| expires_at > now_ms())
            && cache_satisfies_height(manifest_max_height, height);
        if !reused && video.is_file() {
            let _ = fs::remove_file(&video);
            let _ = fs::remove_file(&manifest);
            reused = false;
        }
        if !reused {
            send("running", 8.0, if height == 0 { "Baixando o vídeo original na melhor resolução..." } else { "Baixando o vídeo original..." });
            // Prefere H.264: VP9/AV1 remuxado em MP4 não reproduz no preview (WebView2) nem no TikTok.
            let selector = if height == 0 { "bv*[vcodec^=avc1]+ba/bv*+ba/b".to_string() } else { format!("bv*[vcodec^=avc1][height<={height}]+ba/bv*[height<={height}]+ba/b[height<={height}]") };
            let template = s.media.join(format!(".{}.download.%(ext)s", info.video_id));
            let out = match run_ytdlp(&s, &vec!["--no-warnings".into(), "--no-playlist".into(), "--format".into(), selector,
                "--merge-output-format".into(), "mp4".into(), "--remux-video".into(), "mp4".into(),
                "--output".into(), template.to_string_lossy().into_owned(), "--".into(), info.url.clone()], crate::process::YTDLP_DOWNLOAD_TIMEOUT) {
                Ok(out) => out,
                Err(error) => {
                    crate::infrastructure::youtube_cache::remove_download_partials(&s.media, &info.video_id);
                    return Err(error);
                }
            };
            if !out.status.success() {
                crate::infrastructure::youtube_cache::remove_download_partials(&s.media, &info.video_id);
                return Err(format!("Falha no download: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            let downloaded = fs::read_dir(&s.media).map_err(|e| e.to_string())?.filter_map(Result::ok).map(|e| e.path()).find(|p| {
                p.file_name().and_then(|v| v.to_str()).is_some_and(|n| n.starts_with(&format!(".{}.download.", info.video_id))) &&
                p.extension().and_then(|v| v.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
            }).ok_or("O download terminou, mas o MP4 não foi encontrado na biblioteca local.")?;
            if video.exists() { let _ = fs::remove_file(&video); }
            fs::rename(downloaded, &video).map_err(|e| format!("Não foi possível concluir o arquivo original: {e}"))?;
        }
        // Nova Generator owns this cache and its seven-day retention metadata.
        let now = now_ms();
        let entry = YoutubeCacheEntry { video_id: info.video_id, title: info.title, duration_ms: info.duration_ms,
            file_path: video.to_string_lossy().into_owned(), updated_at: now, expires_at: now.saturating_add(TTL_MS), reused,
            max_height: Some(if reused { manifest_max_height.unwrap_or(1080) } else { height }) };
        crate::fsutil::atomic_write(&manifest,
            &serde_json::to_vec_pretty(&entry).map_err(|e| e.to_string())?)?;
        send("completed", 100.0, if reused { "Vídeo original reutilizado na biblioteca local." } else { "Download concluído. Selecione o trecho." });
        Ok(entry)
    }).await.map_err(|e| format!("O download foi interrompido: {e}"))?
}

#[tauri::command]
pub fn list_project_media(app: AppHandle, project_id: String) -> Result<Vec<MediaAsset>, String> { read_assets(&project_dir(&app, &project_id)?) }

#[tauri::command]
pub async fn nova_import_media_files(app: AppHandle, project_id: String, paths: Vec<String>) -> Result<Vec<MediaAsset>, String> {
    // File copies of up to 100 media files must not block the main thread.
    tauri::async_runtime::spawn_blocking(move || nova_import_media_files_blocking(app, project_id, paths))
        .await
        .map_err(|error| format!("A importação foi interrompida: {error}"))?
}

fn nova_import_media_files_blocking(app: AppHandle, project_id: String, paths: Vec<String>) -> Result<Vec<MediaAsset>, String> {
    if paths.len() > 100 { return Err("Importe até 100 arquivos por vez.".into()); }
    let root = project_dir(&app, &project_id)?; let mut created: Vec<PathBuf> = Vec::new(); let mut assets = Vec::new();
    // Qualquer falha no meio da importação remove os arquivos já copiados:
    // sem isso, cada erro deixava órfãos invisíveis ocupando disco.
    let import_result = (|| -> Result<(), String> {
    for raw in paths {
        let src = PathBuf::from(&raw).canonicalize().map_err(|e| format!("Não foi possível acessar {raw}: {e}"))?;
        if !src.is_file() { return Err("Um item selecionado não é arquivo.".into()); }
        let name = src.file_name().and_then(|v| v.to_str()).unwrap_or("media").to_string();
        let ext = src.extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
        let (kind, mime) = match ext.as_str() {
            "mp4"=>("video","video/mp4"), "mov"=>("video","video/quicktime"), "mkv"=>("video","video/x-matroska"), "webm"=>("video","video/webm"),
            "mp3"=>("audio","audio/mpeg"), "wav"=>("audio","audio/wav"), "m4a"=>("audio","audio/mp4"), "aac"=>("audio","audio/aac"), "ogg"=>("audio","audio/ogg"), "flac"=>("audio","audio/flac"),
            "jpg"|"jpeg"=>("image","image/jpeg"), "png"=>("image","image/png"), "webp"=>("image","image/webp"), "gif"=>("image","image/gif"),
            _=>return Err(format!("Formato não suportado: {name}"))
        };
        let id = uuid::Uuid::new_v4().to_string(); let dest = root.join("media").join(format!("{id}.{ext}"));
        fs::copy(&src, &dest).map_err(|e| format!("Falha ao importar {name}: {e}"))?; created.push(dest.clone());
        assets.push(MediaAsset { id: id.clone(), name: name.clone(), original_name: name, kind: kind.into(), mime_type: mime.into(),
            size_bytes: fs::metadata(&dest).map_err(|e| e.to_string())?.len(), relative_path: format!("media/{id}.{ext}"),
            source: "local".into(), source_url: None, source_video_id: None, source_start_ms: None, source_end_ms: None,
            duration_ms: None, created_at: now_ms() });
    }
    append_assets(&root, &assets)
    })();
    if let Err(e) = import_result { for p in created { let _ = fs::remove_file(p); } return Err(e); }
    // Mídia única do projeto: a importada (vídeo preferido) associa direto.
    if let Some(asset) = assets.iter().find(|a| a.kind == "video").or_else(|| assets.first()) {
        let _ = crate::set_project_media_internal(&app, &project_id, &asset.id);
    }
    Ok(assets)
}

#[tauri::command]
pub async fn nova_trim_youtube_cache(app: AppHandle, project_id: String, video_id: String, start_ms: u64, end_ms: u64) -> Result<MediaAsset, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if end_ms <= start_ms || end_ms - start_ms < 300 { return Err("Selecione um trecho de pelo menos 0,3 segundo.".into()); }
        let s = nova_media_resources(&app)?;
        if video_id.len() != 11 || !video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') { return Err("ID do vídeo inválido.".into()); }
        // Segura o lock do vídeo durante o recorte p/ a limpeza de TTL não
        // apagar a fonte no meio do FFmpeg.
        let video_lock = crate::infrastructure::youtube_cache::shared_video_lock(&video_id);
        let _video_guard = crate::infrastructure::youtube_cache::lock_guard(&video_lock);
        let source = s.media.join(format!("{video_id}.mp4"));
        let canonical_root = s.media.canonicalize().map_err(|e| e.to_string())?;
        let canonical_source = source.canonicalize().map_err(|_| "Vídeo original ausente na biblioteca local. Prepare-o novamente.".to_string())?;
        if !canonical_source.starts_with(&canonical_root) || !canonical_source.is_file() { return Err("Arquivo original inválido.".into()); }
        let root = project_dir(&app, &project_id)?;
        let meta = s.media.join(format!("{video_id}.json"));
        if meta.is_file() {
            // Manifesto genérico: o cache TTK escreve outro esquema no mesmo
            // arquivo; durationMs/expiresAt existem nos dois.
            if let Ok(data) = serde_json::from_slice::<Value>(&fs::read(&meta).map_err(|e| e.to_string())?) {
                if data.get("expiresAt").and_then(Value::as_u64).is_some_and(|expires_at| expires_at <= now_ms()) {
                    let _ = fs::remove_file(&canonical_source);
                    let _ = fs::remove_file(&meta);
                    return Err("O cache deste vídeo expirou. Prepare-o novamente.".into());
                }
                if data.get("durationMs").and_then(Value::as_u64).is_some_and(|duration| end_ms > duration) { return Err("O fim do trecho ultrapassa a duração do vídeo.".into()); }
            }
        }
        let id = uuid::Uuid::new_v4().to_string(); let output = root.join("media").join(format!("{id}.mp4"));
        let ffmpeg = nova_ffmpeg_path(&app)?;
        let mut command = crate::process::hidden_command(&ffmpeg);
        command.args(["-y","-hide_banner","-loglevel","error","-ss"])
            .arg(format!("{:.3}", start_ms as f64 / 1000.0)).arg("-i").arg(&canonical_source)
            .arg("-t").arg(format!("{:.3}", (end_ms-start_ms) as f64 / 1000.0))
            .args(["-map","0:v:0","-map","0:a?","-c:v","libx264","-preset","veryfast","-crf","20","-pix_fmt","yuv420p","-c:a","aac","-b:a","192k","-movflags","+faststart"])
            .arg(&output);
        let trim_timeout = std::time::Duration::from_secs(5 * 60)
            .saturating_add(std::time::Duration::from_millis((end_ms - start_ms).saturating_mul(5)));
        let result = match crate::process::output_with_timeout(&mut command, trim_timeout, "O recorte do vídeo", false) {
            Ok(result) => result,
            Err(error) => { let _ = fs::remove_file(&output); return Err(error); }
        };
        if !result.status.success() { let _ = fs::remove_file(&output); return Err(format!("Falha ao criar trecho: {}", String::from_utf8_lossy(&result.stderr).trim())); }
        let size = fs::metadata(&output).map_err(|e| e.to_string())?.len();
        if size == 0 { let _ = fs::remove_file(&output); return Err("O trecho gerado está vazio.".into()); }
        let asset = MediaAsset { id: id.clone(), name: "Trecho do YouTube".into(), original_name: format!("{id}.mp4"), kind: "video".into(), mime_type: "video/mp4".into(),
            size_bytes: size, relative_path: format!("media/{id}.mp4"), source: "youtube".into(),
            source_url: Some(format!("https://www.youtube.com/watch?v={video_id}")), source_video_id: Some(video_id),
            source_start_ms: Some(start_ms), source_end_ms: Some(end_ms), duration_ms: Some(end_ms-start_ms), created_at: now_ms() };
        if let Err(e) = append_assets(&root, std::slice::from_ref(&asset)) { let _ = fs::remove_file(output); return Err(e); }
        // O trecho recortado é a mídia única do projeto.
        let _ = crate::set_project_media_internal(&app, &project_id, &asset.id);
        Ok(asset)
    }).await.map_err(|e| format!("O recorte foi interrompido: {e}"))?
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCue {
    pub id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<crate::nova_transcription::TranscriptWord>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_alignment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_alignment_hash: Option<String>,
    /// Quem fala nesta cue (opcional; editável pelo modo IA e pela UI).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
}

#[tauri::command]
pub fn rename_project_media(app: AppHandle, project_id: String, asset_id: String, name: String) -> Result<MediaAsset, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 160 { return Err("Informe um nome de até 160 caracteres.".into()); }
    let root = project_dir(&app, &project_id)?;
    let mut assets = read_assets(&root)?;
    let asset = assets.iter_mut().find(|item| item.id == asset_id).ok_or("Mídia não encontrada neste projeto.")?;
    asset.name = name.to_string();
    let updated = asset.clone();
    save_assets(&root, &assets)?;
    Ok(updated)
}

#[tauri::command]
pub fn open_project_media(app: AppHandle, project_id: String, asset_id: String) -> Result<String, String> {
    let root = project_dir(&app, &project_id)?;
    let assets = read_assets(&root)?;
    let asset = assets.iter().find(|item| item.id == asset_id).ok_or("Mídia não encontrada neste projeto.")?;
    if asset.kind != "video" { return Err("O editor visual está disponível para vídeos.".into()); }
    let relative = Path::new(&asset.relative_path);
    if relative.is_absolute() || relative.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err("Caminho da mídia inválido.".into());
    }
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let canonical_file = root.join(relative).canonicalize().map_err(|_| "O arquivo de vídeo não foi encontrado no projeto.".to_string())?;
    if !canonical_file.starts_with(&canonical_root) || !canonical_file.is_file() {
        return Err("O arquivo selecionado não pertence à pasta deste projeto.".into());
    }
    app.asset_protocol_scope().allow_file(&canonical_file)
        .map_err(|e| format!("Não foi possível liberar a reprodução do vídeo: {e}"))?;
    Ok(crate::fsutil::webview_path(&canonical_file))
}

fn subtitle_file(app: &AppHandle, project_id: &str, asset_id: &str) -> Result<PathBuf, String> {
    if !valid_id(asset_id) { return Err("Identificador de mídia inválido.".into()); }
    let root = project_dir(app, project_id)?;
    let assets = read_assets(&root)?;
    if !assets.iter().any(|item| item.id == asset_id) { return Err("Mídia não encontrada neste projeto.".into()); }
    let dir = root.join("captions");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{asset_id}.json")))
}

#[tauri::command]
pub fn load_project_subtitles(app: AppHandle, project_id: String, asset_id: String) -> Result<Vec<SubtitleCue>, String> {
    let path = subtitle_file(&app, &project_id, &asset_id)?;
    if !path.exists() { return Ok(Vec::new()); }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() { return Ok(Vec::new()); }
    serde_json::from_str(&raw).map_err(|e| format!("Não foi possível ler as legendas salvas: {e}"))
}

#[tauri::command]
pub fn save_project_subtitles(app: AppHandle, project_id: String, asset_id: String, cues: Vec<SubtitleCue>) -> Result<(), String> {
    if cues.len() > 5000 { return Err("O projeto excede o limite de 5.000 legendas.".into()); }
    let path = subtitle_file(&app, &project_id, &asset_id)?;
    let mut previous_start = 0;
    for cue in &cues {
        if cue.id.is_empty() || cue.id.len() > 80 || cue.text.len() > 2000 || cue.end_ms <= cue.start_ms {
            return Err("Uma legenda contém dados inválidos.".into());
        }
        if cue.start_ms < previous_start { return Err("As legendas precisam estar ordenadas pelo início.".into()); }
        previous_start = cue.start_ms;
    }
    let bytes = serde_json::to_vec_pretty(&cues).map_err(|e| e.to_string())?;
    crate::fsutil::atomic_write(&path, &bytes)
}



pub(crate) fn project_media_root(app: &AppHandle, project_id: &str) -> Result<PathBuf, String> {
    project_dir(app, project_id)
}

#[cfg(test)]
mod cache_height_tests {
    use super::{cache_satisfies_height, youtube_video_id};

    #[test]
    fn video_id_from_url_without_inspect() {
        assert_eq!(youtube_video_id("https://www.youtube.com/watch?v=221F55VPp2M&t=4").as_deref(), Some("221F55VPp2M"));
        assert_eq!(youtube_video_id("https://youtu.be/zsCD5XCu6CM?si=x").as_deref(), Some("zsCD5XCu6CM"));
        assert_eq!(youtube_video_id("https://www.youtube.com/shorts/zsCD5XCu6CM").as_deref(), Some("zsCD5XCu6CM"));
        assert_eq!(youtube_video_id("https://example.com/watch?v=221F55VPp2M"), None);
    }

    #[test]
    fn best_resolution_never_reuses_lower_cache() {
        assert!(cache_satisfies_height(Some(0), 0));
        assert!(!cache_satisfies_height(Some(1080), 0));
        assert!(!cache_satisfies_height(None, 0)); // manifesto antigo = 1080
    }

    #[test]
    fn capped_request_accepts_best_or_higher_cache() {
        assert!(cache_satisfies_height(Some(0), 720));
        assert!(cache_satisfies_height(Some(1080), 720));
        assert!(cache_satisfies_height(None, 1080));
        assert!(!cache_satisfies_height(Some(720), 1080));
    }
}
