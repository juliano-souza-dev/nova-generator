pub(crate) fn resolve_ffmpeg_executable(app: &tauri::AppHandle) -> Result<(std::path::PathBuf, String), String> {
    let tools = crate::media_tools::ensure_media_tools(app)?;
    Ok((tools.ffmpeg, tools.version))
}

pub(super) fn media_has_audio_stream(
    app: &tauri::AppHandle,
    _ffmpeg_path: &std::path::Path,
    media_path: &std::path::Path,
) -> Result<bool, String> {
    let tools = crate::media_tools::ensure_media_tools(app)?;
    let output = crate::process::hidden_command(&tools.ffprobe)
        .args(["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0"])
        .arg(media_path)
        .output()
        .map_err(|error| format!("Não foi possível analisar o áudio do vídeo: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "O FFprobe não conseguiu analisar {}: {}",
            media_path.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(!String::from_utf8_lossy(&output.stdout).trim().is_empty())
}

/// Filter/encoder listing of one FFmpeg binary, cached per process and
/// invalidated when the binary's mtime/length changes. Listing spawns two
/// processes (`-filters`, `-encoders`) and previously ran on every export.
struct Capabilities {
    path: std::path::PathBuf,
    modified: Option<std::time::SystemTime>,
    len: u64,
    filters: std::collections::HashSet<String>,
    has_libx264: bool,
}

static CAPABILITIES_CACHE: std::sync::Mutex<Option<Capabilities>> = std::sync::Mutex::new(None);

fn listing_names(listing: &str) -> std::collections::HashSet<String> {
    listing.lines().filter_map(|line| {
        line.split_whitespace().nth(1).map(str::to_owned)
    }).collect()
}

fn ffmpeg_capabilities(ffmpeg_path: &std::path::Path) -> Result<(std::collections::HashSet<String>, bool), String> {
    let metadata = std::fs::metadata(ffmpeg_path).ok();
    let modified = metadata.as_ref().and_then(|m| m.modified().ok());
    let len = metadata.map(|m| m.len()).unwrap_or(0);
    if let Ok(cache) = CAPABILITIES_CACHE.lock() {
        if let Some(cached) = cache.as_ref() {
            if cached.path == ffmpeg_path && cached.modified == modified && cached.len == len {
                return Ok((cached.filters.clone(), cached.has_libx264));
            }
        }
    }

    let output = crate::process::hidden_command(ffmpeg_path)
        .args(["-hide_banner", "-filters"])
        .output()
        .map_err(|error| format!("Não foi possível consultar os filtros do FFmpeg: {error}"))?;
    if !output.status.success() {
        let details = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Não foi possível listar os filtros do FFmpeg: {}", details.trim()));
    }
    let filters = listing_names(&format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    ));

    let encoders = crate::process::hidden_command(ffmpeg_path)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map_err(|error| format!("Não foi possível consultar os encoders do FFmpeg: {error}"))?;
    let encoder_names = listing_names(&format!(
        "{}\n{}",
        String::from_utf8_lossy(&encoders.stdout),
        String::from_utf8_lossy(&encoders.stderr)
    ));
    let has_libx264 = encoder_names.contains("libx264");

    if let Ok(mut cache) = CAPABILITIES_CACHE.lock() {
        *cache = Some(Capabilities {
            path: ffmpeg_path.to_path_buf(),
            modified,
            len,
            filters: filters.clone(),
            has_libx264,
        });
    }
    Ok((filters, has_libx264))
}

pub(super) fn ensure_ffmpeg_capabilities(
    ffmpeg_path: &std::path::Path,
    required_filters: &[&str],
) -> Result<(), String> {
    let (filters, has_libx264) = ffmpeg_capabilities(ffmpeg_path)?;
    let missing: Vec<&str> = required_filters.iter().copied()
        .filter(|required| !filters.contains(*required))
        .collect();

    if !missing.is_empty() {
        let missing_list = missing.join(", ");
        let hint = if missing.contains(&"drawtext") {
            " O filtro drawtext exige uma compilação do FFmpeg com suporte a FreeType."
        } else {
            ""
        };
        return Err(format!(
            "A instalação do FFmpeg encontrada não oferece os filtros necessários: {missing_list}.{hint}"
        ));
    }

    if !has_libx264 {
        return Err(
            "A instalação do FFmpeg não inclui o encoder libx264, necessário para exportar MP4.".into()
        );
    }

    Ok(())
}

#[tauri::command]

pub async fn check_ffmpeg(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, version) = resolve_ffmpeg_executable(&app)?;
        Ok(version)
    }).await.map_err(|error| format!("A verificação do FFmpeg foi interrompida: {error}"))?
}
