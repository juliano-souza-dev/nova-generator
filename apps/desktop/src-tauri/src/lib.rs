mod fsutil;
mod ihub;
mod hyperframes;
mod local_ai;
mod media;
mod media_tools;
mod alignment;
mod runtime;
mod nova_runtime;
#[path = "transcription.rs"] mod nova_transcription;
#[path = "translation.rs"] mod nova_translation;
mod translation_contract;
mod voice_system;
pub(crate) mod process;
pub mod ttk;
pub use ttk::{application, commands, domain, infrastructure, logging, state};
pub use ttk::transcription as ttk_transcription;
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};
use tauri::Manager;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Project {
    id: String,
    name: String,
    status: String,
    #[serde(default = "default_project_type")]
    project_type: String,
    #[serde(default)]
    ttk_project_id: Option<String>,
    /// Mídia única do projeto "Mídia e legendas" (um vídeo = uma mídia).
    /// Projetos antigos com vários arquivos vinculados: a primeira mídia
    /// (vídeo preferido) vira esta; as demais ficam preservadas em
    /// media.json como legado, sem perda de dados.
    #[serde(default)]
    media_asset_id: Option<String>,
    created_at: String,
    updated_at: String,
}

fn default_project_type() -> String { "original".into() }

/// Projetos de vídeo (timeline TTK): "ttk_media" (TikTok vertical),
/// "novelinha" (clipes curtos gerados fora) e "youtube_lesson" (aula
/// longa 16:9 no mesmo editor, canvas 1920x1080). Todos nascem com
/// ttk_project_id e nunca são projeto de mídia única.
fn is_video_project_type(project_type: &str) -> bool {
    matches!(project_type, "ttk_media" | "novelinha" | "youtube_lesson")
}

fn projects_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    dir.push("projects.json");
    Ok(dir)
}

fn read_projects(app: &tauri::AppHandle) -> Result<Vec<Project>, String> {
    let path = projects_file(app)?;
    if !path.exists() { return Ok(Vec::new()); }
    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if content.trim().is_empty() { return Ok(Vec::new()); }
    serde_json::from_str(&content).map_err(|e| format!("Não foi possível ler a lista de projetos: {e}"))
}

fn write_projects(app: &tauri::AppHandle, projects: &[Project]) -> Result<(), String> {
    let path = projects_file(app)?;
    let content = serde_json::to_string_pretty(projects).map_err(|e| e.to_string())?;
    fsutil::atomic_write(&path, content.as_bytes())
        .map_err(|e| format!("Não foi possível salvar os projetos: {e}"))
}

fn now() -> String {
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let millis = duration.as_millis();
    let seconds = (millis / 1000) as i64;
    let days = seconds / 86400;
    let day_seconds = seconds % 86400;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe/1460 + doe/36524 - doe/146096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365*yoe + yoe/4 - yoe/100);
    let mp = (5*doy + 2)/153;
    let day = doy - (153*mp+2)/5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += if month <= 2 { 1 } else { 0 };
    let hour = day_seconds / 3600;
    let minute = (day_seconds % 3600) / 60;
    let second = day_seconds % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", millis % 1000)
}

fn new_id() -> String {
    // UUID: o relógio em nanossegundos colide se dois projetos nascerem no
    // mesmo tick (ou o relógio do sistema for ajustado para trás).
    uuid::Uuid::new_v4().simple().to_string()
}

/// Migração segura p/ mídia única: projeto comum sem media_asset_id mas com
/// arquivos vinculados antigos ganha a primeira mídia (vídeo preferido)
/// associada direto; nada é apagado — excedentes seguem em media.json.
fn migrate_project_media(app: &tauri::AppHandle, projects: &mut [Project]) -> bool {
    let mut changed = false;
    for project in projects.iter_mut() {
        if is_video_project_type(&project.project_type) || project.media_asset_id.is_some() { continue; }
        let file = match app.path().app_data_dir() {
            Ok(dir) => dir.join("projects").join(&project.id).join("media.json"),
            Err(_) => continue,
        };
        let Ok(raw) = fs::read_to_string(&file) else { continue };
        let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(&raw) else { continue };
        let pick = items.iter().find(|i| i.get("kind").and_then(|v| v.as_str()) == Some("video"))
            .or_else(|| items.first());
        if let Some(id) = pick.and_then(|i| i.get("id")).and_then(|v| v.as_str()) {
            project.media_asset_id = Some(id.to_string());
            changed = true;
        }
    }
    changed
}

pub(crate) fn set_project_media_internal(app: &tauri::AppHandle, project_id: &str, asset_id: &str) -> Result<(), String> {
    let mut projects = read_projects(app)?;
    let project = projects.iter_mut().find(|p| p.id == project_id).ok_or("Projeto não encontrado.")?;
    project.media_asset_id = Some(asset_id.to_string());
    project.updated_at = now();
    write_projects(app, &projects)
}

#[tauri::command]
fn set_project_media(app: tauri::AppHandle, project_id: String, asset_id: String) -> Result<(), String> {
    set_project_media_internal(&app, &project_id, &asset_id)
}

#[tauri::command]
fn list_projects(app: tauri::AppHandle) -> Result<Vec<Project>, String> {
    let mut projects = read_projects(&app)?;
    if migrate_project_media(&app, &mut projects) {
        let _ = write_projects(&app, &projects);
    }
    projects.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(projects)
}

#[tauri::command]
fn create_project(app: tauri::AppHandle, name: String, project_type: String) -> Result<Project, String> {
    let name = name.trim();
    if name.is_empty() { return Err("Informe um nome para o projeto.".into()); }
    if name.chars().count() > 80 { return Err("O nome deve ter no máximo 80 caracteres.".into()); }
    if !["ttk_media", "novelinha", "youtube_lesson", "original"].contains(&project_type.as_str()) { return Err("Tipo de projeto inválido.".into()); }
    let ttk_project_id = if is_video_project_type(&project_type) {
        Some(app.state::<state::AppState>().projects.create(name)?.id)
    } else { None };
    let timestamp = now();
    let project = Project {
        id: new_id(), name: name.to_string(), status: "in_progress".into(),
        project_type, ttk_project_id, media_asset_id: None, created_at: timestamp.clone(), updated_at: timestamp,
    };
    let mut projects = read_projects(&app)?;
    projects.push(project.clone());
    write_projects(&app, &projects)?;
    Ok(project)
}

#[tauri::command]
fn duplicate_project(app: tauri::AppHandle, id: String) -> Result<Project, String> {
    let mut projects = read_projects(&app)?;
    let original = projects.iter().find(|p| p.id == id).cloned().ok_or("Projeto não encontrado.")?;
    let timestamp = now();
    let copy_name = format!("{} (cópia)", original.name);
    let ttk_project_id = if is_video_project_type(&original.project_type) {
        Some(app.state::<state::AppState>().projects.create(&copy_name)?.id)
    } else { None };
    let copy = Project {
        id: new_id(), name: copy_name, status: "in_progress".into(),
        project_type: original.project_type.clone(), ttk_project_id, media_asset_id: None,
        created_at: timestamp.clone(), updated_at: timestamp,
    };
    projects.push(copy.clone());
    write_projects(&app, &projects)?;
    Ok(copy)
}

/// Apaga app_data/projects/<id> (mídias/legendas do projeto comum) com as
/// mesmas garantias do storage TTK: id validado, alvo filho direto do
/// diretório de projetos, symlink removido como link (nunca seguido).
fn remove_common_project_directory(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64
        || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Identificador de projeto inválido.".into());
    }
    let projects_directory = app.path().app_data_dir().map_err(|e| e.to_string())?.join("projects");
    let target = projects_directory.join(id);
    let metadata = match fs::symlink_metadata(&target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Não foi possível acessar a pasta do projeto: {error}")),
    };
    if metadata.file_type().is_symlink() {
        return fs::remove_file(&target)
            .map_err(|error| format!("Não foi possível remover o link da pasta do projeto: {error}"));
    }
    let canonical_parent = projects_directory.canonicalize()
        .map_err(|error| format!("Não foi possível acessar o diretório de projetos: {error}"))?;
    let canonical_target = target.canonicalize()
        .map_err(|error| format!("Não foi possível acessar a pasta do projeto: {error}"))?;
    if canonical_target.parent() != Some(canonical_parent.as_path()) {
        return Err("A pasta do projeto está fora do diretório de dados do aplicativo.".into());
    }
    fs::remove_dir_all(&canonical_target)
        .map_err(|error| format!("Não foi possível apagar os arquivos do projeto: {error}"))
}

#[tauri::command]
fn delete_project(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let mut projects = read_projects(&app)?;
    let target = projects.iter().find(|p| p.id == id).cloned()
        .ok_or("Projeto não encontrado.")?;
    projects.retain(|p| p.id != id);
    write_projects(&app, &projects)?;

    // Projeto fora da lista: agora apaga os arquivos do disco (antes ficavam
    // órfãos para sempre). Projeto de vídeo (ttk_media/novelinha, via
    // ttk_project_id) sai também do SQLite + pasta TTK (mídias e timeline.json).
    let mut failures = Vec::new();
    if let Err(error) = remove_common_project_directory(&app, &target.id) {
        failures.push(error);
    }
    if let Some(ttk_project_id) = &target.ttk_project_id {
        let state = app.state::<state::AppState>();
        if let Err(error) = state.projects.delete(ttk_project_id) {
            // Linha TTK já ausente (órfão antigo): tenta ao menos a pasta.
            if let Err(storage_error) = state.media_storage.remove_project_directory(ttk_project_id) {
                failures.push(format!("{error} ({storage_error})"));
            }
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "O projeto foi excluído, mas alguns arquivos não puderam ser apagados: {}",
            failures.join("; ")
        ))
    }
}

#[tauri::command]
fn update_project_status(app: tauri::AppHandle, id: String, status: String) -> Result<Project, String> {
    if status != "in_progress" && status != "completed" {
        return Err("Status de projeto inválido.".into());
    }
    let mut projects = read_projects(&app)?;
    let project = projects.iter_mut().find(|p| p.id == id).ok_or("Projeto não encontrado.")?;
    project.status = status;
    project.updated_at = now();
    let updated = project.clone();
    write_projects(&app, &projects)?;
    Ok(updated)
}

#[tauri::command]
fn rename_project(app: tauri::AppHandle, id: String, name: String) -> Result<Project, String> {
    let name = name.trim();
    if name.is_empty() { return Err("Informe um nome para o projeto.".into()); }
    if name.chars().count() > 80 { return Err("O nome deve ter no máximo 80 caracteres.".into()); }
    let mut projects = read_projects(&app)?;
    let project = projects.iter_mut().find(|p| p.id == id).ok_or("Projeto não encontrado.")?;
    project.name = name.to_string();
    project.updated_at = now();
    let updated = project.clone();
    write_projects(&app, &projects)?;
    Ok(updated)
}

#[tauri::command]
fn save_external_translation_package(path: String, bytes: Vec<u8>) -> Result<(), String> {
    if !path.to_ascii_lowercase().ends_with(".txt") {
        return Err("A entrada editorial precisa ser salva como arquivo .txt.".into());
    }
    if bytes.is_empty() || bytes.len() > 20 * 1024 * 1024 {
        return Err("O arquivo TXT está vazio ou excede o limite de 20 MB.".into());
    }
    fsutil::atomic_write(std::path::Path::new(&path), &bytes)
        .map_err(|e| format!("Não foi possível gravar o arquivo TXT: {e}"))
}

#[tauri::command]
fn save_generated_json(path: String, bytes: Vec<u8>) -> Result<(), String> {
    if !path.to_ascii_lowercase().ends_with(".json") {
        return Err("O arquivo de exportação precisa usar a extensão .json.".into());
    }
    if bytes.is_empty() || bytes.len() > 50 * 1024 * 1024 {
        return Err("O JSON está vazio ou excede o limite de 50 MB.".into());
    }
    // Não grava pacote corrompido em silêncio: valida o JSON antes.
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .map_err(|e| format!("O conteúdo gerado não é um JSON válido: {e}"))?;
    fsutil::atomic_write(std::path::Path::new(&path), &bytes)
        .map_err(|e| format!("Não foi possível gravar o JSON: {e}"))
}

/// Log do auto-updater em appdata/updater.log. Antes a falha de
/// verificação era silenciosa (console.warn) e a atualização simplesmente
/// nunca chegava sem deixar rastro (27/12/2026). Mantém o arquivo limitado:
/// acima de 512 KB, conserva só as últimas ~200 linhas.
#[tauri::command]
fn nova_updater_log(app: tauri::AppHandle, line: String) -> Result<(), String> {
    use std::io::Write;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("appdata indisponível: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("não foi possível criar appdata: {e}"))?;
    let path = dir.join("updater.log");
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > 512 * 1024 {
            if let Ok(content) = fs::read_to_string(&path) {
                let tail: Vec<&str> = content.lines().rev().take(200).collect();
                let kept: Vec<&str> = tail.into_iter().rev().collect();
                let _ = fs::write(&path, format!("{}\n", kept.join("\n")));
            }
        }
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("não foi possível abrir updater.log: {e}"))?;
    writeln!(file, "{}", line.replace(['\n', '\r'], " "))
        .map_err(|e| format!("não foi possível gravar updater.log: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| { ttk::setup(app)?; Ok(()) })
        .invoke_handler(tauri::generate_handler![
            list_projects, create_project, duplicate_project, delete_project, update_project_status, rename_project, set_project_media, save_external_translation_package, save_generated_json, nova_updater_log,
            hyperframes::hyperframes_status, hyperframes::hyperframes_download, hyperframes::hyperframes_cancel_download, hyperframes::hyperframes_delete, hyperframes::hyperframes_render, hyperframes::hyperframes_cancel_render,
            local_ai::local_ai_status, local_ai::local_ai_delete,
            ihub::ihub_connection_status, ihub::ihub_save_connection, ihub::ihub_test_connection, ihub::ihub_disconnect, ihub::ihub_send_lesson, ihub::ihub_set_lesson_format, ihub::ihub_update_lesson_cues,
            voice_system::list_voice_engines, voice_system::list_voice_effects,
            media::nova_inspect_youtube, media::nova_prepare_youtube_cache, media::nova_find_reusable_clip, media::nova_authorize_youtube_preview, media::list_project_media,
            media::nova_import_media_files, media::nova_trim_youtube_cache,
            media::rename_project_media, media::open_project_media, media::load_project_subtitles, media::save_project_subtitles,
            alignment::align_project_subtitles, alignment::align_timeline_clip_cues,
            runtime::get_nova_runtime_status,
            runtime::get_nova_settings,
            runtime::synchronize_nova_dependencies,
            runtime::nova_dependency_queue_status,
            runtime::cancel_nova_dependency_queue,
            runtime::list_nova_dependency_catalog,
            runtime::install_nova_dependency,
            runtime::delete_nova_dependency,
            runtime::list_nova_voices,
            runtime::set_nova_default_voice,
            runtime::preview_nova_voice,
            runtime::list_nova_audio_library,
            runtime::rename_nova_audio,
            runtime::delete_nova_audio,
            runtime::create_nova_voice_profile,
            runtime::create_nova_tada_voice_profile,
            runtime::create_nova_voice_design_profile,
            runtime::get_nova_tada_status,
            runtime::install_nova_tada,
            runtime::uninstall_nova_tada,
            runtime::unload_nova_tada,
            runtime::get_nova_extra_engine_status,
            runtime::install_nova_extra_engine,
            runtime::uninstall_nova_extra_engine,
            runtime::create_nova_kokoro_voice_profile,
            runtime::create_nova_chatterbox_voice_profile,
            runtime::nova_provider_catalog,
            runtime::nova_api_providers,
            runtime::save_nova_api_provider,
            runtime::save_nova_api_key,
            runtime::authorize_nova_api_provider,
            runtime::revoke_nova_api_provider,
            runtime::nova_available_api_models,
            nova_transcription::nova_transcribe_media, nova_transcription::nova_transcribe_voice_reference, nova_transcription::nova_check_local_asr, nova_transcription::nova_install_local_asr,
            nova_translation::load_project_translations, nova_translation::save_project_translations,
            nova_translation::load_project_editorial_result, nova_translation::save_project_editorial_result, nova_translation::clear_project_editorial_result, nova_translation::approve_project_editorial_result,
            translation_contract::prepare_external_translation_package, translation_contract::prepare_timeline_clip_external_translation_package,
            ttk::commands::media::projects::ttk_list_projects,
            ttk::commands::media::projects::ttk_create_project,
            ttk::commands::media::projects::ttk_delete_project,
            ttk::commands::media::projects::load_ttk_timeline,
            ttk::commands::media::projects::save_ttk_timeline,
            ttk::commands::media::projects::open_project,
            ttk::commands::media::projects::list_project_assets,
            ttk::commands::media::projects::get_project_asset_path,
            ttk::commands::media::projects::import_media_files,
            ttk::commands::media::youtube::inspect_youtube,
            ttk::commands::media::youtube::download_youtube,
            ttk::commands::media::youtube::prepare_youtube_cache,
            ttk::commands::media::youtube::trim_youtube_cache,
            ttk::commands::export::ffmpeg::check_ffmpeg,
            ttk::commands::sounds::list_global_sounds,
            ttk::commands::sounds::import_global_sound,
            ttk::commands::sounds::get_global_sound_path,
            ttk::commands::sounds::delete_global_sound,
            ttk::commands::transcription::transcribe_media,
            ttk::commands::transcription::check_local_asr,
            ttk::commands::transcription::install_local_asr,
            ttk::commands::export::export_timeline,
            ttk::commands::ai_edit::ai_edit_watch_start,
            ttk::commands::ai_edit::ai_edit_watch_stop,
            ttk::commands::ai_edit::ai_edit_write_state,
            ttk::commands::ai_edit::ai_edit_context_watch_start,
            ttk::commands::ai_edit::ai_edit_context_watch_stop,
            ttk::commands::ai_edit::ai_edit_context_write_state,
            ttk::commands::ai_edit::ai_edit_context_read_ops,
            ttk::commands::ai_edit::ai_edit_read_ops,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Nova Generator")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                // Encerra os workers TTS persistentes (modelo em memória) de forma limpa.
                nova_runtime::voices::shutdown_persistent_workers_matching("");
                hyperframes::shutdown();
            }
        });
}
