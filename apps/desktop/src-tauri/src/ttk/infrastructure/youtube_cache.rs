use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::{
    domain::models::YoutubeInspection,
    infrastructure::youtube_downloader::YoutubeDownloader,
};

const TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeCacheEntry {
    pub video_id: String,
    pub title: String,
    pub duration_ms: Option<u64>,
    pub file_path: String,
    pub last_attempt_at: u64,
    pub expires_at: u64,
    /// Altura máxima pedida no download (0 = melhor resolução); o reuso
    /// só vale se satisfaz o pedido (ver media::cache_satisfies_height).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_height: Option<u32>,
}

// ---------------------------------------------------------------------------
// Lock por vídeo
//
// O cache é compartilhado por dois caminhos (TTK aqui e Nova em media.rs) que
// gravam o mesmo <videoId>.mp4/<videoId>.json. Antes um lock global
// serializava tudo: preparar um vídeo bloqueava recorte/limpeza de qualquer
// outro, e o caminho do Nova nem participava do lock (download duplicado do
// mesmo vídeo era possível). Agora cada vídeo tem seu Mutex, compartilhado
// pelos dois caminhos via este registro estático.
// ---------------------------------------------------------------------------

fn video_locks() -> &'static Mutex<HashMap<String, Arc<Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Mutex do vídeo no cache compartilhado. Quem for baixar, recortar, renovar
/// ou apagar os arquivos de um vídeo segura este lock durante a operação.
pub(crate) fn shared_video_lock(video_id: &str) -> Arc<Mutex<()>> {
    let mut locks = video_locks().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // Poda entradas sem dono para o mapa não crescer para sempre.
    locks.retain(|id, lock| id == video_id || Arc::strong_count(lock) > 1);
    Arc::clone(
        locks
            .entry(video_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

/// Trava o Mutex de um vídeo, tolerando poison (um panic anterior não pode
/// inutilizar o cache pelo resto da sessão). Uso:
/// `let lock = shared_video_lock(id); let _guard = lock_guard(&lock);`
pub(crate) fn lock_guard(lock: &Arc<Mutex<()>>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Lê o manifesto de forma tolerante aos dois esquemas que escrevem no cache
/// (TTK: lastAttemptAt; Nova/media.rs: updatedAt+reused). Ambos têm videoId,
/// title, durationMs, filePath e expiresAt — é só disso que o TTL precisa.
fn read_manifest(path: &Path) -> Option<YoutubeCacheEntry> {
    let raw = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    Some(YoutubeCacheEntry {
        video_id: value.get("videoId")?.as_str()?.to_string(),
        title: value.get("title").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
        duration_ms: value.get("durationMs").and_then(|v| v.as_u64()),
        file_path: value.get("filePath").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
        last_attempt_at: value
            .get("lastAttemptAt")
            .or_else(|| value.get("updatedAt"))
            .and_then(|v| v.as_u64())
            .unwrap_or_default(),
        expires_at: value.get("expiresAt")?.as_u64()?,
        max_height: value.get("maxHeight").and_then(|v| v.as_u64()).map(|h| h as u32),
    })
}

fn remove_entry_files(root: &Path, video_id: &str) -> Result<(), String> {
    let video = root.join(format!("{video_id}.mp4"));
    if video.is_file() {
        fs::remove_file(&video).map_err(|e| {
            format!("Não foi possível remover o vídeo expirado {}: {e}", video.display())
        })?;
    }
    let metadata = root.join(format!("{video_id}.json"));
    if metadata.is_file() {
        fs::remove_file(&metadata).map_err(|e| {
            format!("Não foi possível remover o registro expirado {}: {e}", metadata.display())
        })?;
    }
    Ok(())
}

/// Remove parciais de download (.{videoId}.download.<ext>[.part]) após falha
/// ou timeout, para não acumular órfãos no diretório compartilhado.
pub(crate) fn remove_download_partials(root: &Path, video_id: &str) {
    let prefix = format!(".{video_id}.download.");
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(&prefix) && entry.path().is_file() {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

#[derive(Clone)]
pub struct YoutubeCache {
    root: Option<PathBuf>,
}

impl YoutubeCache {
    /// The directory is supplied by Nova Generator through nova.directories.media.
    /// None means the application is not linked to a valid Nova Generator configuration.
    pub fn new(root: Option<PathBuf>) -> Self {
        Self { root }
    }

    fn root(&self) -> Result<&Path, String> {
        self.root.as_deref().ok_or_else(|| {
            "O Nova Generator não forneceu nova.directories.media. Registre ou sincronize esta aplicação no Nova Generator Manager.".to_string()
        })
    }

    /// Apaga entradas expiradas (TTL de 7 dias). Vídeos em uso (lock ocupado
    /// por download/recorte) são pulados e reavaliados na próxima limpeza;
    /// após adquirir o lock, o manifesto é relido porque o lease pode ter
    /// sido renovado entre a varredura e a aquisição.
    pub fn cleanup_expired(&self) -> Result<(), String> {
        if self.root.is_none() {
            return Ok(());
        }
        let root = self.root()?;
        fs::create_dir_all(root).map_err(|e| {
            format!("Não foi possível acessar biblioteca local de mídia ({}): {e}", root.display())
        })?;

        let now = now_ms();
        for item in fs::read_dir(root).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let path = item.path();
            if !item.file_type().map_err(|e| e.to_string())?.is_file()
                || path.extension().and_then(|value| value.to_str()) != Some("json")
            {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else { continue };
            if !is_valid_video_id(stem) {
                continue;
            }
            let Some(entry) = read_manifest(&path) else { continue };
            if entry.video_id != stem || entry.expires_at > now {
                continue;
            }

            let lock = shared_video_lock(stem);
            let Ok(_guard) = lock.try_lock() else { continue };
            match read_manifest(&path) {
                Some(current) if current.video_id == stem && current.expires_at <= now_ms() => {
                    remove_entry_files(root, stem)?;
                }
                _ => continue,
            }
        }
        Ok(())
    }

    pub fn prepare(&self, url: &str, max_height: u32) -> Result<YoutubeCacheEntry, String> {
        let root = self.root()?.to_path_buf();
        let video_id = extract_video_id(url)?;
        // Um download por vídeo: chamadas simultâneas do mesmo vídeo esperam
        // aqui e depois reaproveitam o resultado, sem baixar em duplicidade.
        let video_lock = shared_video_lock(&video_id);
        let _video_guard = lock_guard(&video_lock);
        // TTL oportunista dos demais vídeos (este está com o lock ocupado e é
        // tratado abaixo).
        if let Err(error) = self.cleanup_expired() {
            tracing::warn!(%error, "Could not clean expired YouTube cache entries");
        }
        fs::create_dir_all(&root).map_err(|e| {
            format!("Não foi possível criar/acessar o diretório biblioteca local de mídia ({}): {e}", root.display())
        })?;

        let video = root.join(format!("{video_id}.mp4"));
        let metadata = root.join(format!("{video_id}.json"));
        let now = now_ms();

        if video.is_file() && fs::metadata(&video).map(|m| m.len() > 0).unwrap_or(false) {
            if let Some(mut cached) = read_manifest(&metadata) {
                if cached.video_id == video_id && cached.expires_at > now
                    && crate::media::cache_satisfies_height(cached.max_height, max_height) {
                    cached.file_path = video.to_string_lossy().into_owned();
                    cached.last_attempt_at = now;
                    cached.expires_at = now.saturating_add(TTL_MS);
                    write_manifest(&metadata, &cached)?;
                    return Ok(cached);
                }
            }
            // Expirado ou sem manifesto válido: apaga antes de baixar, para
            // uma falha no download não deixar vídeo velho com lease novo.
            remove_entry_files(&root, &video_id)?;
        }

        let info = YoutubeDownloader::inspect(url)?;
        if info.video_id != video_id {
            return Err("O YouTube retornou um identificador diferente do link informado.".into());
        }

        // Write the lease before downloading so interrupted downloads can be cleaned
        // by the same seven-day expiration policy on a later cache access.
        let pending = entry_from(&info, &video, now, max_height);
        write_manifest(&metadata, &pending)?;

        let (program, prefix) = ytdlp_command()?;
        // Prefere H.264: VP9/AV1 remuxado em MP4 não reproduz no preview
        // (WebView2) — mesmo seletor do caminho de produção (media.rs).
        let selector = if max_height == 0 {
            "bv*[vcodec^=avc1]+ba/bv*+ba/b".to_string()
        } else {
            format!("bv*[vcodec^=avc1][height<={max_height}]+ba/bv*[height<={max_height}]+ba/b[height<={max_height}]")
        };
        let output_template = root.join(format!(".{video_id}.download.%(ext)s"));
        let mut command = crate::process::hidden_command(program);
        command
            .args(prefix)
            .args([
                "--no-warnings",
                "--no-playlist",
                "--format",
                &selector,
                "--merge-output-format",
                "mp4",
                "--remux-video",
                "mp4",
                "--output",
            ])
            .arg(output_template.to_string_lossy().to_string())
            .arg("--")
            .arg(&info.url);
        let output = match crate::process::output_with_timeout(
            &mut command,
            crate::process::YTDLP_DOWNLOAD_TIMEOUT,
            "O download do YouTube",
            false,
        ) {
            Ok(output) => output,
            Err(error) => {
                remove_download_partials(&root, &video_id);
                return Err(error);
            }
        };

        if !output.status.success() {
            remove_download_partials(&root, &video_id);
            return Err(format!(
                "Falha no download do YouTube: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }

        let downloaded = fs::read_dir(&root)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|path| {
                path.file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(|name| name.starts_with(&format!(".{video_id}.download.")))
                    && path.extension().and_then(|value| value.to_str())
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("mp4"))
            })
            .ok_or("O download terminou, mas o MP4 não foi encontrado em biblioteca local de mídia.")?;

        if video.exists() {
            fs::remove_file(&video).map_err(|e| e.to_string())?;
        }
        fs::rename(&downloaded, &video).map_err(|e| e.to_string())?;

        let entry = entry_from(&info, &video, now, max_height);
        write_manifest(&metadata, &entry)?;
        Ok(entry)
    }

    /// Valida e renova o lease. Quem chama deve segurar `lock_video(video_id)`
    /// durante o uso do arquivo (o recorte faz isso), para a limpeza de TTL
    /// não apagar o vídeo no meio da operação. Entrada expirada é apagada na
    /// leitura, não só recusada.
    pub fn validate_entry(&self, video_id: &str) -> Result<YoutubeCacheEntry, String> {
        if !is_valid_video_id(video_id) {
            return Err("Identificador de vídeo inválido.".into());
        }

        let root = self.root()?;
        let canonical_root = root
            .canonicalize()
            .map_err(|e| format!("O diretório biblioteca local de mídia não está disponível: {e}"))?;
        let video = root.join(format!("{video_id}.mp4"));
        let canonical_video = video
            .canonicalize()
            .map_err(|_| "O vídeo não está mais no cache compartilhado. Prepare-o novamente.".to_string())?;

        if !canonical_video.starts_with(&canonical_root) || !canonical_video.is_file() {
            return Err("Caminho do vídeo no cache compartilhado é inválido.".into());
        }

        let metadata = root.join(format!("{video_id}.json"));
        let mut entry = read_manifest(&metadata)
            .ok_or("Dados de retenção do cache compartilhado não encontrados ou inválidos. Prepare o vídeo novamente.")?;

        if entry.video_id != video_id {
            return Err("O registro do cache não corresponde ao ID do vídeo.".into());
        }
        if entry.expires_at <= now_ms() {
            remove_entry_files(root, video_id)?;
            return Err("O cache deste vídeo expirou. Prepare-o novamente.".into());
        }

        // Renew the seven-day lease whenever a cached video is consumed.
        let now = now_ms();
        entry.file_path = canonical_video.to_string_lossy().into_owned();
        entry.last_attempt_at = now;
        entry.expires_at = now.saturating_add(TTL_MS);
        write_manifest(&metadata, &entry)?;

        Ok(entry)
    }
}

fn is_valid_video_id(value: &str) -> bool {
    value.len() == 11
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-')
}

fn extract_video_id(raw: &str) -> Result<String, String> {
    let candidate = raw.trim();
    let value = if candidate.contains("://") {
        candidate.to_string()
    } else {
        format!("https://{candidate}")
    };
    let parsed = url::Url::parse(&value).map_err(|_| "Link do YouTube inválido.".to_string())?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let segments: Vec<&str> = parsed.path_segments().map(|parts| parts.collect()).unwrap_or_default();

    let id = if host == "youtu.be" {
        segments.first().map(|value| (*value).to_string())
    } else if [
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    ]
    .contains(&host.as_str())
    {
        if parsed.path() == "/watch" {
            parsed.query_pairs()
                .find(|(key, _)| key == "v")
                .map(|(_, value)| value.into_owned())
        } else if segments.len() >= 2 && ["embed", "shorts", "live", "v"].contains(&segments[0]) {
            segments.get(1).map(|value| (*value).to_string())
        } else {
            None
        }
    } else {
        return Err("O link precisa ser de um vídeo do YouTube.".into());
    }
    .ok_or("Não foi possível identificar o vídeo neste link.")?;

    if !is_valid_video_id(&id) {
        return Err("O identificador do vídeo do YouTube é inválido.".into());
    }
    Ok(id)
}

fn entry_from(info: &YoutubeInspection, path: &Path, now: u64, max_height: u32) -> YoutubeCacheEntry {
    YoutubeCacheEntry {
        video_id: info.video_id.clone(),
        title: info.title.clone(),
        duration_ms: info.duration_ms,
        file_path: path.to_string_lossy().into_owned(),
        last_attempt_at: now,
        expires_at: now.saturating_add(TTL_MS),
        max_height: Some(max_height),
    }
}

fn write_manifest(path: &Path, entry: &YoutubeCacheEntry) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(entry).map_err(|e| e.to_string())?;
    crate::fsutil::atomic_write(path, &bytes)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ytdlp_command() -> Result<(String, Vec<String>), String> {
    for (program, prefix) in [
        ("yt-dlp", vec![]),
        ("yt-dlp.exe", vec![]),
        ("py", vec!["-m", "yt_dlp"]),
        ("python", vec!["-m", "yt_dlp"]),
        ("python3", vec!["-m", "yt_dlp"]),
    ] {
        let mut probe = crate::process::hidden_command(program);
        probe.args(&prefix).arg("--version");
        if crate::process::output_with_timeout(
            &mut probe,
            crate::process::TOOL_PROBE_TIMEOUT,
            "A sondagem do yt-dlp",
            false,
        )
        .map(|output| output.status.success())
        .unwrap_or(false)
        {
            return Ok((program.into(), prefix.into_iter().map(str::to_string).collect()));
        }
    }
    Err("yt-dlp não foi encontrado. Instale com: py -m pip install --upgrade yt-dlp".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_ttl_is_seven_days() {
        assert_eq!(TTL_MS, 604_800_000);
        let now = 1000;
        let entry = YoutubeCacheEntry {
            video_id: "abcdefghijk".into(),
            title: "x".into(),
            duration_ms: None,
            file_path: "x".into(),
            last_attempt_at: now,
            expires_at: now + TTL_MS,
            max_height: Some(0),
        };
        assert_eq!(entry.expires_at - entry.last_attempt_at, 7 * 24 * 60 * 60 * 1000);
    }

    #[test]
    fn video_ids_are_safe_for_shared_file_names() {
        assert!(is_valid_video_id("dQw4w9WgXcQ"));
        assert!(!is_valid_video_id("../secret"));
        assert!(!is_valid_video_id("short"));
    }

    #[test]
    fn same_video_shares_one_lock() {
        let first = shared_video_lock("dQw4w9WgXcQ");
        let second = shared_video_lock("dQw4w9WgXcQ");
        assert!(Arc::ptr_eq(&first, &second));
        let other = shared_video_lock("abcdefghijk");
        assert!(!Arc::ptr_eq(&first, &other));
    }

    #[test]
    fn manifest_reads_both_writer_schemas() {
        let directory = tempfile::tempdir().unwrap();
        let ttk_manifest = directory.path().join("abcdefghijk.json");
        fs::write(&ttk_manifest, r#"{"videoId":"abcdefghijk","title":"T","durationMs":10,"filePath":"x.mp4","lastAttemptAt":5,"expiresAt":99}"#).unwrap();
        let nova_manifest = directory.path().join("dQw4w9WgXcQ.json");
        fs::write(&nova_manifest, r#"{"videoId":"dQw4w9WgXcQ","title":"N","durationMs":20,"filePath":"y.mp4","updatedAt":6,"expiresAt":100,"reused":true}"#).unwrap();
        assert_eq!(read_manifest(&ttk_manifest).unwrap().expires_at, 99);
        let nova = read_manifest(&nova_manifest).unwrap();
        assert_eq!(nova.expires_at, 100);
        assert_eq!(nova.last_attempt_at, 6);
    }

    #[test]
    fn cleanup_removes_only_expired_entries() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        for (id, expires_at) in [("abcdefghijk", 1_u64), ("dQw4w9WgXcQ", now_ms() + TTL_MS)] {
            fs::write(root.join(format!("{id}.mp4")), b"video").unwrap();
            fs::write(
                root.join(format!("{id}.json")),
                format!(r#"{{"videoId":"{id}","title":"T","durationMs":1,"filePath":"x","updatedAt":1,"expiresAt":{expires_at},"reused":false}}"#),
            )
            .unwrap();
        }
        let cache = YoutubeCache::new(Some(root.to_path_buf()));
        cache.cleanup_expired().unwrap();
        assert!(!root.join("abcdefghijk.mp4").exists());
        assert!(!root.join("abcdefghijk.json").exists());
        assert!(root.join("dQw4w9WgXcQ.mp4").exists());
        assert!(root.join("dQw4w9WgXcQ.json").exists());
    }
}
