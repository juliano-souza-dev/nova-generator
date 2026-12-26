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
pub async fn list_project_assets(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<MediaAsset>, String> {
    // Leitura de banco/disco fora da thread principal (26/12): comando
    // síncrono roda na main thread e qualquer pendurada aqui congela a
    // UI inteira, inclusive a resposta dos outros invokes.
    let media = state.media.clone();
    tauri::async_runtime::spawn_blocking(move || media.list(&project_id))
        .await
        .map_err(|error| format!("A listagem de mídias foi interrompida: {error}"))?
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

/// Caminho relativo de mídia só pode ter componentes normais (sem
/// `..`, raiz ou prefixo): é a trava contra path traversal do asset.
fn validate_relative_asset_path(relative: &std::path::Path) -> Result<(), String> {
    use std::path::Component;
    if relative.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err("Caminho de mídia inválido.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_project_asset_path(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    asset_id: String,
) -> Result<String, String> {
    // Correção 26/12 (v0.4.19): este comando era síncrono — rodava na
    // main thread fazendo listagem no SQLite, canonicalize e
    // allow_file. Se qualquer etapa pendurasse, o export ficava mudo
    // em 0% antes do enqueue (Bora/Situations) e a UI inteira travava
    // junto. Agora roda em spawn_blocking, com log e tempo de cada
    // etapa pra próxima pendurada dizer exatamente onde parou.
    let media = state.media.clone();
    let media_storage = state.media_storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let step = |name: &str| {
            tracing::info!(
                project_id = %project_id,
                asset_id = %asset_id,
                step = name,
                elapsed_ms = started.elapsed().as_millis() as u64,
                "get_project_asset_path"
            );
        };
        step("list");
        let asset = media.list(&project_id)?.into_iter()
            .find(|item| item.id == asset_id)
            .ok_or_else(|| "Mídia não encontrada neste projeto.".to_string())?;
        let relative = std::path::PathBuf::from(&asset.relative_path);
        validate_relative_asset_path(&relative)?;
        step("canonicalize");
        let media_directory = media_storage.project_media_directory(&project_id)?;
        let project_directory = media_directory.parent()
            .ok_or_else(|| "Diretório do projeto inválido.".to_string())?
            .canonicalize().map_err(|error| error.to_string())?;
        let file_path = project_directory.join(relative).canonicalize()
            .map_err(|error| format!("Arquivo de mídia não encontrado: {error}"))?;
        if !file_path.starts_with(&project_directory) || !file_path.is_file() {
            return Err("O arquivo solicitado não pertence a este projeto.".into());
        }
        step("allow_file");
        // Libera o arquivo exato no asset protocol (o escopo $APPDATA/**
        // nem sempre casa com o caminho canonicalizado no Windows) e
        // devolve o caminho sem o prefixo verbatim \\?\ — sem isso o
        // webview recebe 403 e a prévia fica preta (codec H.264 ok).
        app.asset_protocol_scope().allow_file(&file_path)
            .map_err(|error| format!("Não foi possível liberar a prévia do vídeo: {error}"))?;
        step("done");
        Ok(crate::fsutil::webview_path(&file_path))
    })
    .await
    .map_err(|error| format!("A resolução do caminho da mídia foi interrompida: {error}"))?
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

#[cfg(test)]
mod tests {
    use super::validate_relative_asset_path;
    use std::path::Path;

    #[test]
    fn relative_asset_path_accepts_normal_components() {
        assert!(validate_relative_asset_path(Path::new("media/abc.mp4")).is_ok());
        assert!(validate_relative_asset_path(Path::new("media/fundo.png")).is_ok());
    }

    #[test]
    fn relative_asset_path_rejects_traversal() {
        assert!(validate_relative_asset_path(Path::new("../segredo.txt")).is_err());
        assert!(validate_relative_asset_path(Path::new("media/../../segredo.txt")).is_err());
    }
}
