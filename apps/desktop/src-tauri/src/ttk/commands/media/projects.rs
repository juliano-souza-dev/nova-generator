use tauri::{AppHandle, Manager, State};
use crate::{domain::models::{MediaAsset, ProjectSummary}, state::AppState};

#[tauri::command]
pub fn ttk_list_projects(state: State<'_, AppState>) -> Result<Vec<ProjectSummary>, String> {
    state.projects.list()
}

#[tauri::command]
pub fn open_project(state: State<'_, AppState>, project_id: String) -> Result<ProjectSummary, String> {
    state.projects.open(&project_id)
}

#[tauri::command]
pub fn ttk_create_project(state: State<'_, AppState>, name: String) -> Result<ProjectSummary, String> {
    state.projects.create(&name)
}

#[tauri::command]
pub fn list_project_assets(state: State<'_, AppState>, project_id: String) -> Result<Vec<MediaAsset>, String> {
    state.media.list(&project_id)
}

#[tauri::command]
pub async fn import_media_files(
    state: State<'_, AppState>,
    project_id: String,
    paths: Vec<String>,
) -> Result<Vec<MediaAsset>, String> {
    // File copies must not block the main thread (synchronous commands do).
    let media = state.media.clone();
    tauri::async_runtime::spawn_blocking(move || media.import_local(&project_id, &paths))
        .await
        .map_err(|error| format!("A importação foi interrompida: {error}"))?
}

#[tauri::command]
pub fn get_project_asset_path(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
) -> Result<String, String> {
    use std::path::Component;

    let asset = state.media.list(&project_id)?.into_iter()
        .find(|item| item.id == asset_id)
        .ok_or_else(|| "Mídia não encontrada neste projeto.".to_string())?;
    let relative = std::path::PathBuf::from(&asset.relative_path);
    if relative.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("Caminho de mídia inválido.".into());
    }
    let media_directory = state.media_storage.project_media_directory(&project_id)?;
    let project_directory = media_directory.parent()
        .ok_or_else(|| "Diretório do projeto inválido.".to_string())?
        .canonicalize().map_err(|error| error.to_string())?;
    let file_path = project_directory.join(relative).canonicalize()
        .map_err(|error| format!("Arquivo de mídia não encontrado: {error}"))?;
    if !file_path.starts_with(&project_directory) || !file_path.is_file() {
        return Err("O arquivo solicitado não pertence a este projeto.".into());
    }
    // Libera o arquivo exato no asset protocol (o escopo $APPDATA/** nem
    // sempre casa com o caminho canonicalizado no Windows) e devolve o
    // caminho sem o prefixo verbatim \\?\ — sem isso o webview recebe
    // 403 e a prévia fica preta (codec H.264 estava ok).
    app.asset_protocol_scope().allow_file(&file_path)
        .map_err(|error| format!("Não foi possível liberar a prévia do vídeo: {error}"))?;
    Ok(crate::fsutil::webview_path(&file_path))
}

#[tauri::command]
pub fn load_ttk_timeline(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Option<String>, String> {
    state.projects.load_timeline(&project_id)
}

#[tauri::command]
pub fn save_ttk_timeline(
    state: State<'_, AppState>,
    project_id: String,
    payload: String,
) -> Result<(), String> {
    state.projects.save_timeline(&project_id, &payload)
}

#[tauri::command]
pub fn ttk_delete_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), String> {
    state.projects.delete(&project_id)
}
