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
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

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

/// Um watcher por contexto ("ttk:<projectId>", "voice", "cues:<proj>:<asset>",
/// "projects", "media:<proj>", "settings"): ligar um domínio não desliga outro.
fn watchers() -> &'static Mutex<HashMap<String, WatchHandle>> {
    static WATCHERS: OnceLock<Mutex<HashMap<String, WatchHandle>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn stop_watcher(key: &str) {
    if let Ok(mut map) = watchers().lock() {
        if let Some(handle) = map.remove(key) {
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


fn spawn_watcher(app: AppHandle, key: String, edit_path: PathBuf, event_payload: serde_json::Value) {
    stop_watcher(&key);
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = watchers().lock() {
        map.insert(key, WatchHandle { stop: stop.clone() });
    }
    std::thread::spawn(move || {
        // Ops escritas antes da tela abrir NÃO são baseline perdido
        // (22/12/2026): emite o conteúdo atual ao ligar; o frontend
        // reivindica cada conteúdo uma única vez (claimAiOps).
        let mut last_content: Option<String> = None;
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(POLL_INTERVAL);
            if stop.load(Ordering::SeqCst) { break; }
            let current = read_capped(&edit_path);
            if current != last_content {
                if let Some(content) = &current {
                    if !content.trim().is_empty() {
                        last_content = current.clone();
                        let mut payload = event_payload.clone();
                        payload["content"] = serde_json::Value::String(content.clone());
                        let _ = app.emit("ai-edit:ops", payload);
                    }
                }
            }
        }
    });
}

fn ensure_template(edit_path: &PathBuf) -> Result<(), String> {
    if let Some(parent) = edit_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Não foi possível criar a pasta do modo IA: {e}"))?;
    }
    if !edit_path.is_file() {
        let template = "{\n  \"version\": \"1.0\",\n  \"ops\": []\n}\n";
        crate::fsutil::atomic_write(edit_path, template.as_bytes())
            .map_err(|error| format!("Não foi possível criar o ai-edit.json: {error}"))?;
    }
    Ok(())
}

/// Contextos fora do ttk: app_data/ai-edit/<contexto>[/<id>]/ai-edit.json.
/// Contexto e id são slugs validados (sem path traversal).
fn context_paths(app: &AppHandle, context: &str, context_id: Option<&str>) -> Result<(PathBuf, PathBuf), String> {
    let valid = |v: &str| !v.is_empty() && v.len() <= 80 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid(context) { return Err("Contexto do modo IA inválido.".into()); }
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ai-edit").join(context);
    if let Some(id) = context_id {
        if !valid(id) { return Err("Identificador de contexto do modo IA inválido.".into()); }
        dir = dir.join(id);
    }
    Ok((dir.join("ai-edit.json"), dir.join("ai-edit-state.json")))
}

fn context_key(context: &str, context_id: Option<&str>) -> String {
    match context_id { Some(id) => format!("{context}:{id}"), None => context.to_string() }
}

/// Liga o watcher de um contexto fora do ttk (voice/cues/projects/media/settings).
/// Mesmo contrato do ttk: baseline ao ligar, escrita parcial ignorada,
/// evento `ai-edit:ops` com {context, contextId, content}.
#[tauri::command]
pub fn ai_edit_context_watch_start(
    app: AppHandle,
    context: String,
    context_id: Option<String>,
) -> Result<AiEditPaths, String> {
    let (edit_path, state_path) = context_paths(&app, &context, context_id.as_deref())?;
    ensure_template(&edit_path)?;
    spawn_watcher(app, context_key(&context, context_id.as_deref()), edit_path.clone(),
        serde_json::json!({ "context": context, "contextId": context_id }));
    Ok(AiEditPaths {
        edit_path: edit_path.to_string_lossy().into_owned(),
        state_path: state_path.to_string_lossy().into_owned(),
    })
}

/// Leitura direta do ai-edit.json de um contexto (Nova reativo,
/// 23/12/2026): polling de segurança do frontend — se um evento
/// `ai-edit:ops` se perder, a tela lê o arquivo e aplica sem F5.
/// Dedupe é do frontend (claimAiOps).
#[tauri::command]
pub fn ai_edit_context_read_ops(
    app: AppHandle,
    context: String,
    context_id: Option<String>,
) -> Result<Option<String>, String> {
    let (edit_path, _) = context_paths(&app, &context, context_id.as_deref())?;
    Ok(read_capped(&edit_path).filter(|c| !c.trim().is_empty()))
}

/// Idem para o ai-edit.json do projeto ttk (editor).
#[tauri::command]
pub fn ai_edit_read_ops(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Option<String>, String> {
    let (edit_path, _) = paths(&state, &project_id)?;
    Ok(read_capped(&edit_path).filter(|c| !c.trim().is_empty()))
}

#[tauri::command]
pub fn ai_edit_context_watch_stop(context: String, context_id: Option<String>) {
    stop_watcher(&context_key(&context, context_id.as_deref()));
}

#[tauri::command]
pub fn ai_edit_context_write_state(
    app: AppHandle,
    context: String,
    context_id: Option<String>,
    payload: String,
) -> Result<(), String> {
    if payload.len() as u64 > MAX_AI_EDIT_BYTES {
        return Err("O estado publicado excede o limite de 5 MB.".into());
    }
    serde_json::from_str::<serde_json::Value>(&payload)
        .map_err(|error| format!("O estado publicado não é um JSON válido: {error}"))?;
    let (_, state_path) = context_paths(&app, &context, context_id.as_deref())?;
    if let Some(parent) = state_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    crate::fsutil::atomic_write(&state_path, payload.as_bytes())
        .map_err(|error| format!("Não foi possível gravar o ai-edit-state.json: {error}"))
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
    ensure_template(&edit_path)?;
    spawn_watcher(app, format!("ttk:{project_id}"), edit_path.clone(),
        serde_json::json!({ "context": "ttk", "contextId": project_id, "projectId": project_id }));

    Ok(AiEditPaths {
        edit_path: edit_path.to_string_lossy().into_owned(),
        state_path: state_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn ai_edit_watch_stop() {
    // Compatibilidade: o editor ttk desliga só os watchers ttk, sem derrubar
    // os contextos dos outros domínios.
    if let Ok(mut map) = watchers().lock() {
        let keys: Vec<String> = map.keys().filter(|k| k.starts_with("ttk:")).cloned().collect();
        for key in keys {
            if let Some(handle) = map.remove(&key) { handle.stop.store(true, Ordering::SeqCst); }
        }
    }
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
