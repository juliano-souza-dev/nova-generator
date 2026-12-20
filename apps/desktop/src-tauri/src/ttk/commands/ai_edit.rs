// Modo "Editar como IA": canal de edição da timeline por texto/JSON.
//
// A IA escreve operações em projects/<id>/ai-edit.json; enquanto o modo está
// ligado no editor, um watcher por polling (sem dependência nova) detecta a
// mudança e emite o evento Tauri `ai-edit:ops` com o conteúdo bruto — quem
// valida/aplica é o frontend, que já conhece o modelo da timeline. O estado
// atual resumido é publicado pelo frontend em ai-edit-state.json para a IA
// ler a timeline sem screenshot. Formato das ops: docs/ai-edit.md.
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::state::AppState;

/// Teto do ai-edit.json / ai-edit-state.json (ops e resumo são pequenos).
const MAX_AI_EDIT_BYTES: u64 = 5 * 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(400);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiEditPaths {
    pub edit_path: String,
    pub state_path: String,
}

struct WatchHandle {
    stop: Arc<AtomicBool>,
}

fn watcher() -> &'static Mutex<Option<WatchHandle>> {
    static WATCHER: OnceLock<Mutex<Option<WatchHandle>>> = OnceLock::new();
    WATCHER.get_or_init(|| Mutex::new(None))
}

fn stop_current_watcher() {
    if let Ok(mut slot) = watcher().lock() {
        if let Some(handle) = slot.take() {
            handle.stop.store(true, Ordering::SeqCst);
        }
    }
}

fn paths(state: &AppState, project_id: &str) -> Result<(PathBuf, PathBuf), String> {
    Ok((
        state.media_storage.ai_edit_path(project_id)?,
        state.media_storage.ai_edit_state_path(project_id)?,
    ))
}

fn read_capped(path: &PathBuf) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_AI_EDIT_BYTES {
        return None;
    }
    fs::read_to_string(path).ok()
}

/// Liga o watcher do projeto e devolve os caminhos dos dois arquivos.
/// O conteúdo que já estiver no ai-edit.json ao ligar vira baseline e NÃO é
/// reaplicado (evita repetir ops antigas a cada vez que o modo é ligado);
/// só mudanças posteriores geram evento.
#[tauri::command]
pub fn ai_edit_watch_start(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AiEditPaths, String> {
    let (edit_path, state_path) = paths(&state, &project_id)?;
    if !edit_path.is_file() {
        // Arquivo inicial para a IA encontrar o formato esperado no lugar.
        let template = "{\n  \"version\": \"1.0\",\n  \"ops\": []\n}\n";
        crate::fsutil::atomic_write(&edit_path, template.as_bytes())
            .map_err(|error| format!("Não foi possível criar o ai-edit.json: {error}"))?;
    }

    stop_current_watcher();
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut slot) = watcher().lock() {
        *slot = Some(WatchHandle { stop: stop.clone() });
    }

    let watched_path = edit_path.clone();
    std::thread::spawn(move || {
        let mut last_content = read_capped(&watched_path);
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(POLL_INTERVAL);
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let current = read_capped(&watched_path);
            if current != last_content {
                // Só avança o baseline com conteúdo legível e não vazio: uma
                // escrita parcial (arquivo truncado no meio) é ignorada e a
                // próxima leitura completa ainda gera o evento.
                if let Some(content) = &current {
                    if !content.trim().is_empty() {
                        last_content = current.clone();
                        let _ = app.emit(
                            "ai-edit:ops",
                            serde_json::json!({
                                "projectId": project_id,
                                "content": content,
                            }),
                        );
                    }
                }
            }
        }
    });

    Ok(AiEditPaths {
        edit_path: edit_path.to_string_lossy().into_owned(),
        state_path: state_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn ai_edit_watch_stop() {
    stop_current_watcher();
}

/// Publica o resumo da timeline (montado pelo frontend) em
/// ai-edit-state.json para a IA ler. JSON inválido ou grande demais é
/// recusado sem tocar no arquivo anterior.
#[tauri::command]
pub fn ai_edit_write_state(
    state: State<'_, AppState>,
    project_id: String,
    payload: String,
) -> Result<(), String> {
    if payload.len() as u64 > MAX_AI_EDIT_BYTES {
        return Err("O estado publicado excede o limite de 5 MB.".into());
    }
    serde_json::from_str::<serde_json::Value>(&payload)
        .map_err(|error| format!("O estado publicado não é um JSON válido: {error}"))?;
    let (_, state_path) = paths(&state, &project_id)?;
    crate::fsutil::atomic_write(&state_path, payload.as_bytes())
        .map_err(|error| format!("Não foi possível gravar o ai-edit-state.json: {error}"))
}
