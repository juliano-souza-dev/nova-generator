use crate::nova_runtime;
use serde::Serialize;
use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, sync::atomic::{AtomicBool, Ordering}};
use tauri::{AppHandle, Manager};

const APPLICATION_ID: &str = "nova-generator";

static DEPENDENCY_SYNC_RUNNING: AtomicBool = AtomicBool::new(false);

/// Registration rewrites the registry file and regenerates `libs.json`
/// from it, and this runs on hot paths (settings/status/media resolution).
/// Skip it while the registry stamp is unchanged since the last successful
/// registration in this process; any install/registry change (in this or
/// another process) changes the stamp and re-registers.
struct RegistrationCache {
    app_root: PathBuf,
    registry_modified: Option<std::time::SystemTime>,
    registry_len: u64,
}

static REGISTRATION_CACHE: std::sync::Mutex<Option<RegistrationCache>> =
    std::sync::Mutex::new(None);

fn registry_stamp() -> Option<(Option<std::time::SystemTime>, u64)> {
    let root = nova_runtime::manager::root().ok()?;
    let metadata = fs::metadata(root.join("registry").join("state.json")).ok()?;
    Some((metadata.modified().ok(), metadata.len()))
}

fn ensure_nova_registration(app: &AppHandle) -> Result<PathBuf, String> {
    let app_root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // Serialize registration attempts; the cache check must be atomic with
    // the registration it may skip.
    let mut cache = REGISTRATION_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(cached) = cache.as_ref() {
        if cached.app_root == app_root
            && registry_stamp() == Some((cached.registry_modified, cached.registry_len))
        {
            return Ok(app_root);
        }
    }
    fs::create_dir_all(&app_root).map_err(|e| e.to_string())?;
    let example = app_root.join("libs-example.json");
    if !example.is_file() {
        fs::write(&example, include_str!("../../../../libs-example.json"))
            .map_err(|e| format!("Não foi possível preparar libs-example.json: {e}"))?;
    }
    nova_runtime::manager::register_app_at_path(
        APPLICATION_ID,
        "Nova Generator",
        &app_root.to_string_lossy(),
    ).map_err(|e| format!("Não foi possível preparar o ambiente do Nova Generator: {e:#}"))?;
    if let Some((modified, len)) = registry_stamp() {
        *cache = Some(RegistrationCache {
            app_root: app_root.clone(),
            registry_modified: modified,
            registry_len: len,
        });
    }
    Ok(app_root)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovaDependencySummary {
    pub id: String,
    pub required: bool,
    pub version: Option<String>,
    pub installed: bool,
    pub path: Option<String>,
}

#[tauri::command]
pub async fn get_nova_settings(app: AppHandle) -> Result<Value, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || get_nova_settings_blocking(app))
        .await
        .map_err(|error| format!("A leitura das configurações foi interrompida: {error}"))?
}

fn get_nova_settings_blocking(app: AppHandle) -> Result<Value, String> {
    ensure_nova_registration(&app)?;
    let example: Value = serde_json::from_str(include_str!("../../../../libs-example.json"))
        .map_err(|e| format!("libs-example.json inválido: {e}"))?;
    let installed = nova_runtime::manager::resources()
        .map_err(|e| format!("Não foi possível listar dependências instaladas: {e:#}"))?;
    let dependencies: Vec<NovaDependencySummary> = example.pointer("/nova/dependencies")
        .and_then(Value::as_array).into_iter().flatten().filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_owned();
            let resource = installed.iter().find(|item| item.id == id);
            Some(NovaDependencySummary {
                id,
                required: entry.get("required").and_then(Value::as_bool).unwrap_or(true),
                version: entry.get("version").and_then(Value::as_str).map(str::to_owned),
                installed: resource.is_some(),
                path: resource.map(|item| item.install_path.clone()),
            })
        }).collect();
    let providers = nova_runtime::api::providers()
        .map_err(|e| format!("Não foi possível listar provedores de API: {e:#}"))?;
    let catalog = nova_runtime::api::provider_catalog()
        .map_err(|e| format!("Não foi possível carregar o catálogo de provedores: {e:#}"))?;
    let voices = nova_runtime::voices::list()
        .map_err(|e| format!("Não foi possível carregar a biblioteca de vozes: {e:#}"))?;
    let queue = nova_runtime::dependency_queue::status()
        .map_err(|e| format!("Não foi possível consultar a fila de dependências: {e:#}"))?;
    let root = nova_runtime::manager::root().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "root": root.to_string_lossy(),
        "dependencies": dependencies,
        "providers": providers,
        "providerCatalog": catalog,
        "voices": voices,
        "queue": queue
    }))
}

#[tauri::command]
pub fn synchronize_nova_dependencies(app: AppHandle) -> Result<(), String> {
    let app_root = ensure_nova_registration(&app)?;
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("A sincronização de dependências já está em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::enqueue_application(
        APPLICATION_ID,
        &app_root.to_string_lossy(),
    ) {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível preparar a sincronização: {error:#}"));
    }
    nova_runtime::dependency_queue::begin_operation();
    std::thread::spawn(|| {
        if let Err(error) = nova_runtime::dependency_queue::process_queue() {
            if nova_runtime::dependency_queue::cancel_requested() {
                let _ = nova_runtime::dependency_queue::mark_cancelled();
            } else {
                let _ = nova_runtime::dependency_queue::set_failure(&format!("{error:#}"));
            }
        }
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[tauri::command]
pub fn nova_dependency_queue_status() -> Result<Value, String> {
    nova_runtime::dependency_queue::status().map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn cancel_nova_dependency_queue() -> Result<(), String> {
    let status = nova_runtime::dependency_queue::status()
        .map_err(|e| format!("Não foi possível consultar o processamento ativo: {e:#}"))?;
    let state = status.get("status").and_then(Value::as_str).unwrap_or("idle");
    let owner_pid = status.get("processId").and_then(Value::as_u64);
    if !matches!(state, "queued" | "installing" | "running" | "cancelling")
        || owner_pid != Some(std::process::id() as u64)
    {
        return Err("Não há processamento ativo que possa ser cancelado.".into());
    }
    nova_runtime::dependency_queue::request_cancel()
        .map_err(|e| format!("Não foi possível solicitar o cancelamento: {e:#}"))
}

/// Catálogo de dependências gerenciadas (tamanhos reais em disco, espaço
/// livre e estado de cada motor/modelo/ferramenta/cache).
#[tauri::command]
pub async fn list_nova_dependency_catalog(
) -> Result<nova_runtime::dependency_catalog::DependencyCatalog, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(nova_runtime::dependency_catalog::list)
        .await
        .map_err(|error| format!("A consulta do catálogo de dependências foi interrompida: {error}"))?
        .map_err(|error| format!("{error:#}"))
}

fn ensure_dependency_queue_idle(action: &str) -> Result<(), String> {
    let queue = nova_runtime::dependency_queue::status()
        .map_err(|error| format!("Não foi possível consultar a fila de dependências: {error:#}"))?;
    if matches!(
        queue.get("status").and_then(Value::as_str),
        Some("installing" | "queued" | "running" | "cancelling")
    ) {
        return Err(format!(
            "Não é possível {action} enquanto existe um processamento ativo. Aguarde a conclusão ou cancele a operação atual."
        ));
    }
    Ok(())
}

/// Records failure/cancellation in the queue unless the installer already
/// did (TADA and extra engines report their own outcome).
fn record_dependency_operation_error(message: &str) {
    let status = nova_runtime::dependency_queue::status()
        .ok()
        .and_then(|queue| queue.get("status").and_then(Value::as_str).map(str::to_owned));
    if matches!(status.as_deref(), Some("error" | "cancelled")) {
        return;
    }
    if nova_runtime::dependency_queue::cancel_requested() {
        let _ = nova_runtime::dependency_queue::mark_cancelled();
    } else {
        let _ = nova_runtime::dependency_queue::set_failure(message);
    }
}

/// Instala/baixa uma dependência do catálogo e devolve o item atualizado
/// (o frontend pode simplesmente recarregar o catálogo).
#[tauri::command]
pub async fn install_nova_dependency(
    app: AppHandle,
    dependency_id: String,
) -> Result<nova_runtime::dependency_catalog::DependencyCatalogItem, String> {
    let name = nova_runtime::dependency_catalog::dependency_name(&dependency_id)
        .ok_or_else(|| format!("Dependência desconhecida: {dependency_id}"))?;
    if !nova_runtime::dependency_catalog::is_downloadable(&dependency_id) {
        return Err(format!("\"{name}\" não tem download direto pelo catálogo."));
    }
    ensure_dependency_queue_idle("instalar uma dependência")?;
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation(
        "dependencies",
        &format!("Instalar {name}"),
    ) {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        nova_runtime::dependency_catalog::install(&app, &dependency_id)
    })
    .await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(Ok(item)) => {
            // Some installers (TADA, extra engines, Faster-Whisper) mark
            // the operation completed themselves; don't record it twice.
            let status = nova_runtime::dependency_queue::status()
                .ok()
                .and_then(|queue| queue.get("status").and_then(Value::as_str).map(str::to_owned));
            if status.as_deref() != Some("completed") {
                let _ = nova_runtime::dependency_queue::mark_operation_completed(&format!(
                    "{name} instalado e pronto para uso"
                ));
            }
            Ok(item)
        }
        Ok(Err(error)) => {
            let message = format!("{error:#}");
            record_dependency_operation_error(&message);
            Err(message)
        }
        Err(error) => {
            let message = format!("A instalação de {name} foi interrompida: {error}");
            record_dependency_operation_error(&message);
            Err(message)
        }
    }
}

/// Remove uma dependência do catálogo (somente os arquivos dela; perfis,
/// projetos e biblioteca de áudios são preservados) e devolve os bytes
/// liberados medidos antes da remoção.
#[tauri::command]
pub async fn delete_nova_dependency(
    dependency_id: String,
) -> Result<nova_runtime::dependency_catalog::DeleteDependencyResult, String> {
    let name = nova_runtime::dependency_catalog::dependency_name(&dependency_id)
        .ok_or_else(|| format!("Dependência desconhecida: {dependency_id}"))?;
    ensure_dependency_queue_idle("remover uma dependência")?;
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation(
        "dependencies",
        &format!("Remover {name}"),
    ) {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar a remoção: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        nova_runtime::dependency_catalog::delete(&dependency_id)
    })
    .await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(Ok(deleted)) => Ok(deleted),
        Ok(Err(error)) => {
            let message = format!("{error:#}");
            record_dependency_operation_error(&message);
            Err(message)
        }
        Err(error) => {
            let message = format!("A remoção de {name} foi interrompida: {error}");
            record_dependency_operation_error(&message);
            Err(message)
        }
    }
}

#[tauri::command]
pub async fn list_nova_voices() -> Result<Value, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || list_nova_voices_blocking())
        .await
        .map_err(|error| format!("A leitura das vozes foi interrompida: {error}"))?
}

fn list_nova_voices_blocking() -> Result<Value, String> {
    nova_runtime::voices::list().map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn set_nova_default_voice(voice_id: String) -> Result<(), String> {
    nova_runtime::voices::set_default(&voice_id).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn preview_nova_voice(voice_id: String, title: String, text: String, language: String, accent_instruction: String, clone_conditioning: String, seed: Option<i64>, accent_guidance: Option<bool>) -> Result<String, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || preview_nova_voice_blocking(voice_id, title, text, language, accent_instruction, clone_conditioning, seed, accent_guidance))
        .await
        .map_err(|error| format!("A prévia de voz foi interrompida: {error}"))?
}

fn preview_nova_voice_blocking(voice_id: String, title: String, text: String, language: String, accent_instruction: String, clone_conditioning: String, seed: Option<i64>, accent_guidance: Option<bool>) -> Result<String, String> {
    if text.trim().is_empty() { return Err("Digite um texto para gerar a prévia.".into()); }
    if text.chars().count() > 3000 { return Err("O texto da prévia deve ter no máximo 3.000 caracteres.".into()); }
    if !matches!(language.as_str(), "Auto" | "English" | "Portuguese" | "Spanish" | "French" | "German" | "Italian" | "Japanese" | "Korean" | "Chinese" | "Russian") {
        return Err("Idioma de síntese inválido.".into());
    }
    if accent_instruction.chars().count() > 300 { return Err("A instrução de sotaque deve ter no máximo 300 caracteres.".into()); }
    if !matches!(clone_conditioning.as_str(), "full_prompt" | "speaker_only") { return Err("Variante de condicionamento vocal inválida.".into()); }
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Gerar prévia de voz") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = nova_runtime::voices::preview(
        &voice_id, &title, text.trim(), &language, accent_instruction.trim(), &clone_conditioning,
        seed, accent_guidance.unwrap_or(true),
    );
    let final_result = match result {
        Ok(path) => {
            if let Err(error) = nova_runtime::dependency_queue::mark_operation_completed("Prévia de voz gerada e salva") {
                let message = format!("O áudio foi gerado, mas não foi possível concluir o registro: {error:#}");
                let _ = nova_runtime::dependency_queue::set_failure(&message);
                Err(message)
            } else {
                Ok(path)
            }
        }
        Err(error) => {
            let message = format!("{error:#}");
            if nova_runtime::dependency_queue::cancel_requested() {
                let _ = nova_runtime::dependency_queue::mark_cancelled();
            } else {
                let _ = nova_runtime::dependency_queue::set_failure(&message);
            }
            Err(message)
        }
    };
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    final_result
}

#[tauri::command]
pub async fn list_nova_audio_library() -> Result<Vec<nova_runtime::voices::SavedAudio>, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || list_nova_audio_library_blocking())
        .await
        .map_err(|error| format!("A leitura da biblioteca de áudios foi interrompida: {error}"))?
}

fn list_nova_audio_library_blocking() -> Result<Vec<nova_runtime::voices::SavedAudio>, String> {
    nova_runtime::voices::list_audio().map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn rename_nova_audio(id: String, title: String) -> Result<(), String> {
    nova_runtime::voices::rename_audio(&id, &title).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn delete_nova_audio(id: String) -> Result<(), String> {
    nova_runtime::voices::delete_audio(&id).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn create_nova_voice_profile(name: String, filename: String, audio_base64: String, reference_text: String, reference_language: Option<String>) -> Result<Value, String> {
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Clonar perfil de voz") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }

    let result = tauri::async_runtime::spawn_blocking(move || {
        match nova_runtime::voices::create_profile(&name, &filename, &audio_base64, &reference_text, reference_language.as_deref().unwrap_or("pt")) {
            Ok(profile) => {
                if let Err(error) = nova_runtime::dependency_queue::mark_operation_completed("Perfil de voz clonado e salvo na biblioteca") {
                    let message = format!("O perfil foi salvo, mas não foi possível concluir o registro da operação: {error:#}");
                    let _ = nova_runtime::dependency_queue::set_failure(&message);
                    return Err(message);
                }
                Ok(profile)
            }
            Err(error) => {
                let message = format!("{error:#}");
                let _ = nova_runtime::dependency_queue::set_failure(&message);
                Err(message)
            }
        }
    }).await;

    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(result) => result,
        Err(error) => {
            let message = format!("A tarefa de criação da voz foi interrompida: {error}");
            let _ = nova_runtime::dependency_queue::set_failure(&message);
            Err(message)
        }
    }
}


#[tauri::command]
pub async fn create_nova_tada_voice_profile(
    name: String, filename: String, audio_base64: String,
    reference_text: String, reference_language: String,
) -> Result<Value, String> {
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Clonar voz com TADA 3B") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        match nova_runtime::voices::create_tada_profile(
            &name, &filename, &audio_base64, &reference_text, &reference_language,
        ) {
            Ok(profile) => {
                if let Err(error) = nova_runtime::dependency_queue::mark_operation_completed("Perfil TADA 3B salvo na biblioteca") {
                    let message = format!("O perfil foi salvo, mas não foi possível concluir o registro: {error:#}");
                    let _ = nova_runtime::dependency_queue::set_failure(&message);
                    return Err(message);
                }
                Ok(profile)
            }
            Err(error) => {
                let message = format!("{error:#}");
                if nova_runtime::dependency_queue::cancel_requested() {
                    let _ = nova_runtime::dependency_queue::mark_cancelled();
                } else {
                    let _ = nova_runtime::dependency_queue::set_failure(&message);
                }
                Err(message)
            }
        }
    }).await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(result) => result,
        Err(error) => {
            let message = format!("A tarefa de clonagem TADA foi interrompida: {error}");
            let _ = nova_runtime::dependency_queue::set_failure(&message);
            Err(message)
        }
    }
}

#[tauri::command]
pub async fn create_nova_voice_design_profile(name: String, instruct: String) -> Result<Value, String> {
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Criar perfil Voice Design") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }

    let result = tauri::async_runtime::spawn_blocking(move || {
        match nova_runtime::voices::create_voice_design_profile(&name, &instruct) {
            Ok(profile) => {
                if let Err(error) = nova_runtime::dependency_queue::mark_operation_completed("Perfil Voice Design criado e salvo na biblioteca") {
                    let message = format!("O perfil foi salvo, mas não foi possível concluir o registro da operação: {error:#}");
                    let _ = nova_runtime::dependency_queue::set_failure(&message);
                    return Err(message);
                }
                Ok(profile)
            }
            Err(error) => {
                let message = format!("{error:#}");
                let _ = nova_runtime::dependency_queue::set_failure(&message);
                Err(message)
            }
        }
    }).await;

    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(result) => result,
        Err(error) => {
            let message = format!("A tarefa de criação da voz foi interrompida: {error}");
            let _ = nova_runtime::dependency_queue::set_failure(&message);
            Err(message)
        }
    }
}


#[tauri::command]
pub async fn get_nova_tada_status() -> Result<nova_runtime::tada::TadaStatus, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || get_nova_tada_status_blocking())
        .await
        .map_err(|error| format!("A consulta do TADA foi interrompida: {error}"))?
}

fn get_nova_tada_status_blocking() -> Result<nova_runtime::tada::TadaStatus, String> {
    nova_runtime::tada::status().map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn install_nova_tada() -> Result<nova_runtime::tada::TadaStatus, String> {
    let queue = nova_runtime::dependency_queue::status().map_err(|error| format!("{error:#}"))?;
    if matches!(queue.get("status").and_then(Value::as_str), Some("installing" | "queued" | "running" | "cancelling")) {
        return Err("Já existe um processamento ativo no Central Processing.".into());
    }
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Instalar TADA 3B Multilingual") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(nova_runtime::tada::install).await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(Ok(status)) => Ok(status),
        Ok(Err(error)) => Err(format!("{error:#}")),
        Err(error) => {
            let message = format!("A instalação do TADA foi interrompida: {error}");
            let _ = nova_runtime::dependency_queue::set_failure(&message);
            Err(message)
        }
    }
}

#[tauri::command]
pub async fn uninstall_nova_tada() -> Result<(), String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || uninstall_nova_tada_blocking())
        .await
        .map_err(|error| format!("A remoção do TADA foi interrompida: {error}"))?
}

fn uninstall_nova_tada_blocking() -> Result<(), String> {
    let queue = nova_runtime::dependency_queue::status().map_err(|error| format!("{error:#}"))?;
    if matches!(queue.get("status").and_then(Value::as_str), Some("installing" | "queued" | "running" | "cancelling")) {
        return Err("Não é possível remover o TADA enquanto existe um processamento ativo.".into());
    }
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Remover TADA 3B Multilingual") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar a remoção: {error:#}"));
    }
    let result = nova_runtime::tada::uninstall().map_err(|error| {
        let message = format!("{error:#}");
        let _ = nova_runtime::dependency_queue::set_failure(&message);
        message
    });
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
pub fn unload_nova_tada() -> Result<String, String> {
    nova_runtime::tada::unload().map_err(|error| format!("{error:#}"))
}


#[tauri::command]
pub async fn get_nova_extra_engine_status(engine_id: String) -> Result<nova_runtime::extra_engines::ExtraEngineStatus, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || get_nova_extra_engine_status_blocking(engine_id))
        .await
        .map_err(|error| format!("A consulta do motor de voz foi interrompida: {error}"))?
}

fn get_nova_extra_engine_status_blocking(engine_id: String) -> Result<nova_runtime::extra_engines::ExtraEngineStatus, String> {
    nova_runtime::extra_engines::status(&engine_id).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn install_nova_extra_engine(engine_id: String) -> Result<nova_runtime::extra_engines::ExtraEngineStatus, String> {
    let queue = nova_runtime::dependency_queue::status().map_err(|error| format!("{error:#}"))?;
    if matches!(queue.get("status").and_then(Value::as_str), Some("installing" | "queued" | "running" | "cancelling")) {
        return Err("Já existe um processamento ativo no Central Processing.".into());
    }
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    let title = if engine_id == nova_runtime::extra_engines::KOKORO_ENGINE_ID {
        "Instalar Kokoro-82M"
    } else {
        "Instalar Chatterbox pt-BR"
    };
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", title) {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        nova_runtime::extra_engines::install(&engine_id)
    }).await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(Ok(status)) => Ok(status),
        Ok(Err(error)) => Err(format!("{error:#}")),
        Err(error) => {
            let message = format!("A instalação do motor de voz foi interrompida: {error}");
            let _ = nova_runtime::dependency_queue::set_failure(&message);
            Err(message)
        }
    }
}

#[tauri::command]
pub async fn uninstall_nova_extra_engine(engine_id: String) -> Result<(), String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || uninstall_nova_extra_engine_blocking(engine_id))
        .await
        .map_err(|error| format!("A remoção do motor de voz foi interrompida: {error}"))?
}

fn uninstall_nova_extra_engine_blocking(engine_id: String) -> Result<(), String> {
    let queue = nova_runtime::dependency_queue::status().map_err(|error| format!("{error:#}"))?;
    if matches!(queue.get("status").and_then(Value::as_str), Some("installing" | "queued" | "running" | "cancelling")) {
        return Err("Não é possível remover o motor enquanto existe um processamento ativo.".into());
    }
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    let title = if engine_id == nova_runtime::extra_engines::KOKORO_ENGINE_ID {
        "Remover Kokoro-82M"
    } else {
        "Remover Chatterbox pt-BR"
    };
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", title) {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar a remoção: {error:#}"));
    }
    let result = nova_runtime::extra_engines::uninstall(&engine_id).map_err(|error| {
        let message = format!("{error:#}");
        let _ = nova_runtime::dependency_queue::set_failure(&message);
        message
    });
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
pub async fn create_nova_kokoro_voice_profile(name: String, preset_voice: String) -> Result<Value, String> {
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Criar voz pronta Kokoro") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        match nova_runtime::voices::create_kokoro_profile(&name, &preset_voice) {
            Ok(profile) => {
                let _ = nova_runtime::dependency_queue::mark_operation_completed("Voz Kokoro salva na biblioteca");
                Ok(profile)
            }
            Err(error) => {
                let message = format!("{error:#}");
                let _ = nova_runtime::dependency_queue::set_failure(&message);
                Err(message)
            }
        }
    }).await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(result) => result,
        Err(error) => Err(format!("A tarefa de criação da voz Kokoro foi interrompida: {error}")),
    }
}

#[tauri::command]
pub async fn create_nova_chatterbox_voice_profile(
    name: String, filename: String, audio_base64: String,
    reference_text: String, reference_language: String,
) -> Result<Value, String> {
    if DEPENDENCY_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Já existe uma operação do ambiente em andamento.".into());
    }
    if let Err(error) = nova_runtime::dependency_queue::begin_tracked_operation("audio", "Clonar voz com Chatterbox pt-BR") {
        DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
        return Err(format!("Não foi possível registrar o processamento: {error:#}"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        match nova_runtime::voices::create_chatterbox_profile(
            &name, &filename, &audio_base64, &reference_text, &reference_language,
        ) {
            Ok(profile) => {
                let _ = nova_runtime::dependency_queue::mark_operation_completed("Perfil Chatterbox salvo na biblioteca");
                Ok(profile)
            }
            Err(error) => {
                let message = format!("{error:#}");
                if nova_runtime::dependency_queue::cancel_requested() {
                    let _ = nova_runtime::dependency_queue::mark_cancelled();
                } else {
                    let _ = nova_runtime::dependency_queue::set_failure(&message);
                }
                Err(message)
            }
        }
    }).await;
    DEPENDENCY_SYNC_RUNNING.store(false, Ordering::SeqCst);
    match result {
        Ok(result) => result,
        Err(error) => Err(format!("A tarefa de clonagem Chatterbox foi interrompida: {error}")),
    }
}

#[tauri::command]
pub fn nova_provider_catalog() -> Result<Value, String> {
    nova_runtime::api::provider_catalog().map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn nova_api_providers() -> Result<Vec<nova_runtime::api::ProviderInfo>, String> {
    nova_runtime::api::providers().map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn save_nova_api_provider(provider: String, name: String, endpoint: String, model: String) -> Result<(), String> {
    nova_runtime::api::add(&provider, &name, &endpoint, &model).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn save_nova_api_key(provider: String, secret: String) -> Result<(), String> {
    nova_runtime::api::set_key(&provider, &secret).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn authorize_nova_api_provider(provider: String) -> Result<(), String> {
    nova_runtime::api::authorize(&provider, APPLICATION_ID).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn revoke_nova_api_provider(provider: String) -> Result<(), String> {
    nova_runtime::api::revoke(&provider, APPLICATION_ID).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn nova_available_api_models(provider: String) -> Result<Vec<String>, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || nova_available_api_models_blocking(provider))
        .await
        .map_err(|error| format!("A consulta de modelos foi interrompida: {error}"))?
}

fn nova_available_api_models_blocking(provider: String) -> Result<Vec<String>, String> {
    nova_runtime::api::available_models(&provider).map_err(|e| format!("{e:#}"))
}


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovaVoiceSummary {
    pub id: String,
    pub name: String,
    pub mode: String,
}

#[derive(Debug, Clone)]
pub(crate) struct VoiceProfileRuntime {
    pub name: String,
    pub python: PathBuf,
    pub runner: PathBuf,
    pub model: PathBuf,
    pub profile: PathBuf,
    pub mode: String,
    pub instruct: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovaProviderSummary {
    pub id: String,
    pub name: String,
    pub endpoint: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovaRuntimeStatus {
    pub configured: bool,
    pub application_id: String,
    pub media_path: String,
    pub media_ready: bool,
    pub forced_alignment_path: Option<String>,
    pub forced_alignment_python_path: Option<String>,
    pub forced_alignment_runner_path: Option<String>,
    pub forced_alignment_ready: bool,
    pub qwen3_tts_path: Option<String>,
    pub qwen3_tts_ready: bool,
    pub default_voice_id: Option<String>,
    pub voices: Vec<NovaVoiceSummary>,
    pub voice_cloning_ready: bool,
    pub providers: Vec<NovaProviderSummary>,
}

fn config_path(_app: &AppHandle) -> Result<PathBuf, String> {
    let root = nova_runtime::manager::root()
        .map_err(|error| format!("Não foi possível localizar os recursos locais do Nova: {error:#}"))?;
    let path = root.join("applications").join(APPLICATION_ID).join("libs.json");
    if path.is_file() {
        Ok(path)
    } else {
        Err("A configuração local do Nova não foi encontrada. Abra o Gerenciador de Recursos e prepare as dependências.".into())
    }
}

/// Parsed `libs.json` cached by file stamp; it is re-read on most media /
/// voice / provider resolutions. A regenerated config changes the stamp.
struct ConfigCache {
    path: PathBuf,
    modified: Option<std::time::SystemTime>,
    len: u64,
    config: Value,
}

static CONFIG_CACHE: std::sync::Mutex<Option<ConfigCache>> = std::sync::Mutex::new(None);

fn load_config(app: &AppHandle) -> Result<(PathBuf, Value), String> {
    let path = config_path(app)?;
    let stamp = fs::metadata(&path).ok()
        .map(|metadata| (metadata.modified().ok(), metadata.len()));
    let cached_config = stamp.and_then(|(modified, len)| {
        let cache = CONFIG_CACHE.lock().ok()?;
        let cached = cache.as_ref()?;
        (cached.path == path && cached.modified == modified && cached.len == len)
            .then(|| cached.config.clone())
    });
    let config: Value = match cached_config {
        Some(config) => config,
        None => {
            let bytes = std::fs::read(&path).map_err(|error| {
                format!("Não foi possível ler o vínculo Nova Generator em {}: {error}", path.display())
            })?;
            serde_json::from_slice(&bytes)
                .map_err(|error| format!("libs.json inválido: {error}"))?
        }
    };

    if config.get("schemaVersion").and_then(Value::as_str) != Some("1.0") {
        return Err("A versão do libs.json não é compatível. Atualize o vínculo pelo Nova Generator.".into());
    }
    if config.pointer("/nova/enabled").and_then(Value::as_bool) != Some(true) {
        return Err("O ambiente local do Nova está desativado para esta aplicação.".into());
    }
    if let Some((modified, len)) = stamp {
        if let Ok(mut cache) = CONFIG_CACHE.lock() {
            *cache = Some(ConfigCache { path: path.clone(), modified, len, config: config.clone() });
        }
    }
    // application.id is project-owned metadata, not the Nova registry key.
    // Nova resources are resolved from this config and API authorization continues
    // to use APPLICATION_ID (the ID used when registering this app in Nova).
    Ok((path, config))
}

/// Resolves the media cache directory from the Nova application's integrated Nova Generator config.
pub(crate) fn resolve_media_nova_directory(app: &AppHandle) -> Result<PathBuf, String> {
    ensure_nova_registration(app)?;
    let (_, config) = load_config(app)?;
    let raw = config.pointer("/nova/directories/media")
        .and_then(Value::as_str)
        .ok_or("A biblioteca local de mídia não foi configurada. Abra Configurações > Biblioteca de dependências e sincronize o ambiente.")?;
    let directory = PathBuf::from(raw);
    if !directory.is_absolute() {
        return Err("O caminho da biblioteca local de mídia precisa ser absoluto.".into());
    }
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Não foi possível preparar a biblioteca local de mídia: {error}"))?;
    Ok(directory)
}

/// Resolve um executável pelo caminho registrado no libs.json do Nova Generator.
pub(crate) fn resolve_media_tool(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    ensure_nova_registration(app)?;
    let (_, config) = load_config(app)?;
    resolve_media_tool_from_config(&config, id)
}

fn resolve_media_tool_from_config(config: &Value, id: &str) -> Result<PathBuf, String> {
    let raw = config.pointer(&format!("/nova/resolvedDependencies/{id}"))
        .or_else(|| config.pointer(&format!("/nova/resources/{id}")))
        .and_then(Value::as_str)
        .ok_or_else(|| format!("A dependência '{id}' ainda não foi instalada. Acesse Configurações > Biblioteca de dependências e sincronize o ambiente."))?;
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(format!("O caminho da dependência '{id}' precisa ser absoluto."));
    }
    if path.is_file() {
        return Ok(path);
    }
    let names = if cfg!(windows) {
        vec![format!("{id}.exe"), format!("{id}.cmd"), format!("{id}.bat")]
    } else {
        vec![id.to_owned()]
    };
    names.into_iter().map(|name| path.join(name))
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| format!("Executável '{id}' não encontrado em {}. Sincronize novamente as dependências.", path.display()))
}

fn provider_settings(
    path: &Path,
    provider_id: &str,
) -> Result<nova_runtime::api::ProviderRuntimeConfig, String> {
    nova_runtime::api::get_provider_settings_from_config(path, APPLICATION_ID, provider_id)
        .map_err(|error| format!("Não foi possível carregar o provedor '{provider_id}' pelo Nova Generator: {error}"))
}

/// Resolve the centrally authorized provider endpoint and model for native consumers.
pub(crate) fn resolve_provider_settings(
    app: &AppHandle,
    provider_id: &str,
) -> Result<nova_runtime::api::ProviderRuntimeConfig, String> {
    let (path, _) = load_config(app)?;
    provider_settings(&path, provider_id)
}

/// Decrypts a provider credential only inside the native backend. Never expose this value to React.
pub(crate) fn resolve_provider_credential(app: &AppHandle, provider_id: &str) -> Result<String, String> {
    let (path, _) = load_config(app)?;
    nova_runtime::api::get_provider_credential_from_config(&path, APPLICATION_ID, provider_id)
        .map_err(|error| format!("Não foi possível descriptografar a credencial de '{provider_id}' pelo Nova Generator: {error}"))
}

#[tauri::command]
pub async fn get_nova_runtime_status(app: AppHandle) -> Result<NovaRuntimeStatus, String> {
    // Heavy/blocking work (disk scans, synthesis, network, directory
    // removal) must not run on the main thread: synchronous Tauri commands
    // freeze the whole UI until they return.
    tauri::async_runtime::spawn_blocking(move || get_nova_runtime_status_blocking(app))
        .await
        .map_err(|error| format!("A consulta do ambiente foi interrompida: {error}"))?
}

fn get_nova_runtime_status_blocking(app: AppHandle) -> Result<NovaRuntimeStatus, String> {
    ensure_nova_registration(&app)?;
    let (path, config) = load_config(&app)?;
    let media_nova = config.pointer("/nova/directories/media")
        .and_then(Value::as_str)
        .ok_or("O Nova Generator não registrou nova.directories.media. Sincronize o vínculo desta aplicação.")?;
    let media_path = PathBuf::from(media_nova);
    if !media_path.is_absolute() {
        return Err("nova.directories.media precisa conter um caminho absoluto.".into());
    }

    let alignment_runtime = config.pointer("/nova/resources/forced-alignment")
        .or_else(|| config.pointer("/nova/resolvedDependencies/forced-alignment"))
        .and_then(Value::as_str).map(PathBuf::from);
    if let Some(runtime) = alignment_runtime.as_ref() {
        if !runtime.is_absolute() {
            return Err("nova.resources.forced-alignment precisa conter um caminho absoluto.".into());
        }
    }
    let alignment_python = alignment_runtime.as_ref().map(|runtime| {
        if cfg!(windows) { runtime.join("venv").join("Scripts").join("python.exe") }
        else { runtime.join("venv").join("bin").join("python") }
    });
    let alignment_runner = alignment_runtime.as_ref().map(|runtime| runtime.join("runner.py"));
    let alignment_ready = alignment_python.as_ref().is_some_and(|python| python.is_file())
        && alignment_runner.as_ref().is_some_and(|runner| runner.is_file());

    let qwen_runtime = config.pointer("/nova/resources/qwen3-tts")
        .or_else(|| config.pointer("/nova/resolvedDependencies/qwen3-tts"))
        .and_then(Value::as_str).map(PathBuf::from);
    let qwen3_tts_ready = qwen_runtime.as_ref().is_some_and(|runtime| {
        let python = if cfg!(windows) { runtime.join("venv").join("Scripts").join("python.exe") } else { runtime.join("venv").join("bin").join("python") };
        let runner = runtime.join("runner.py");
        let manifest = fs::read(runtime.join("runtime.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let model = manifest.as_ref().and_then(|value| value.get("model")).and_then(Value::as_str).map(PathBuf::from);
        python.is_file() && runner.is_file() && model.as_ref().is_some_and(|path| path.join("config.json").is_file())
    });

    let (configured_default_voice_id, configured_voices) = voice_profiles_from_config(&config)?;
    // Only expose profiles whose executor, model and prepared prompt are present.
    let voices: Vec<NovaVoiceSummary> = configured_voices.into_iter()
        .filter_map(|voice| {
            let runtime = voice_profile_runtime(&config, &voice.id).ok()?;
            Some(NovaVoiceSummary { mode: runtime.mode, ..voice })
        })
        .collect();
    let default_voice_id = configured_default_voice_id
        .filter(|id| voices.iter().any(|voice| &voice.id == id));
    let voice_cloning_ready = !voices.is_empty();

    let providers = nova_runtime::api::get_authorized_providers_from_config(&path, APPLICATION_ID)
        .map_err(|error| format!("Não foi possível ler os provedores autorizados pelo Nova Generator: {error}"))?
        .into_iter()
        .map(|provider| NovaProviderSummary {
            id: provider.id,
            name: provider.name,
            endpoint: provider.endpoint,
            model: provider.model,
        })
        .collect();

    Ok(NovaRuntimeStatus {
        configured: true,
        application_id: APPLICATION_ID.into(),
        media_ready: media_path.is_dir(),
        media_path: media_path.to_string_lossy().into_owned(),
        forced_alignment_path: alignment_runtime.map(|value| value.to_string_lossy().into_owned()),
        forced_alignment_python_path: alignment_python.map(|value| value.to_string_lossy().into_owned()),
        forced_alignment_runner_path: alignment_runner.map(|value| value.to_string_lossy().into_owned()),
        forced_alignment_ready: alignment_ready,
        qwen3_tts_path: qwen_runtime.map(|value| value.to_string_lossy().into_owned()),
        qwen3_tts_ready,
        default_voice_id,
        voices,
        voice_cloning_ready,
        providers,
    })
}



/// Read voice names and the default selection from the Nova-owned voice catalog.
fn voice_profiles_from_config(config: &Value) -> Result<(Option<String>, Vec<NovaVoiceSummary>), String> {
    let Some(voices) = config.pointer("/nova/voices") else {
        // Older Nova installations may not have published the voice catalog yet.
        // Keep existing media/alignment features available and expose an empty list.
        return Ok((None, Vec::new()));
    };
    let default_voice_id = voices.get("default").and_then(Value::as_str).map(str::to_owned);
    let entries = voices.get("available").and_then(Value::as_array)
        .ok_or("O catálogo nova.voices.available está ausente ou inválido.")?;
    let mut available = Vec::with_capacity(entries.len());
    let mut seen = std::collections::HashSet::new();
    for entry in entries {
        let id = entry.get("id").and_then(Value::as_str).ok_or("Um perfil de voz não possui identificador.")?;
        let name = entry.get("name").and_then(Value::as_str).ok_or("Um perfil de voz não possui nome.")?;
        if id.trim().is_empty() || name.trim().is_empty() || !seen.insert(id.to_owned()) {
            return Err("O catálogo de vozes contém identificadores ou nomes inválidos/duplicados.".into());
        }
        let mode = if entry.get("model_id").and_then(Value::as_str) == Some("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign") {
            "voice_design"
        } else {
            "voice_clone"
        };
        available.push(NovaVoiceSummary { id: id.to_owned(), name: name.to_owned(), mode: mode.into() });
    }
    if default_voice_id.as_ref().is_some_and(|id| !seen.contains(id)) {
        return Err("A voz padrão informada pelo Nova não existe no catálogo disponível.".into());
    }
    Ok((default_voice_id, available))
}

fn voice_profile_runtime(config: &Value, voice_id: &str) -> Result<VoiceProfileRuntime, String> {
    if voice_id.trim().is_empty() {
        return Err("Selecione uma voz da Biblioteca do Nova Generator.".into());
    }
    let (_, available) = voice_profiles_from_config(config)?;
    let entries = config.pointer("/nova/voices/available").and_then(Value::as_array)
        .ok_or("O catálogo de vozes do Nova está indisponível.")?;
    let entry = entries.iter().find(|entry| entry.get("id").and_then(Value::as_str) == Some(voice_id))
        .ok_or_else(|| format!("A voz '{voice_id}' não está disponível neste computador. Atualize a Biblioteca de vozes no Nova Generator."))?;
    let name = available.iter().find(|voice| voice.id == voice_id).map(|voice| voice.name.clone())
        .ok_or("Não foi possível identificar o nome da voz selecionada.")?;
    let required_path = |field: &str| -> Result<PathBuf, String> {
        let raw = entry.get(field).and_then(Value::as_str)
            .ok_or_else(|| format!("O perfil '{name}' não informa o caminho '{field}'."))?;
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err(format!("O caminho '{field}' do perfil '{name}' precisa ser absoluto."));
        }
        Ok(path)
    };
    let python = required_path("python")?;
    let runner = required_path("runner")?;
    let model = required_path("model_path")?;
    let profile = required_path("profile_path")?;
    let model_id = entry.get("model_id").and_then(Value::as_str).unwrap_or("Qwen/Qwen3-TTS-12Hz-1.7B-Base");
    let (mode, instruct) = if model_id == "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign" {
        let instruction = entry.get("instruct").and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| fs::read_to_string(profile.join("voice_design_instruct.txt")).ok())
            .ok_or_else(|| format!("O perfil VoiceDesign '{name}' não contém a descrição da voz. Abra o Nova Generator e prepare novamente esse perfil."))?;
        if !profile.join("voice_design_instruct.txt").is_file() {
            return Err(format!("O perfil VoiceDesign '{name}' está incompleto. Abra o Nova Generator e prepare novamente essa voz."));
        }
        ("voice_design".to_owned(), Some(instruction))
    } else {
        if !profile.join("voice_clone_prompt.pt").is_file() {
            return Err(format!("O perfil Base '{name}' está incompleto. Abra o Nova Generator e prepare novamente essa voz."));
        }
        ("voice_clone".to_owned(), None)
    };
    if !python.is_file() || !runner.is_file() || !model.join("config.json").is_file() {
        return Err(format!("O perfil '{name}' está incompleto. Abra o Nova Generator e prepare novamente essa voz."));
    }
    Ok(VoiceProfileRuntime { name, python, runner, model, profile, mode, instruct })
}

/// Resolve the executable and model information for either Qwen3-TTS Base cloning or VoiceDesign. 
pub(crate) fn voice_profile_runtime_for_app(app: &AppHandle, voice_id: &str) -> Result<VoiceProfileRuntime, String> {
    let (_, config) = load_config(app)?;
    voice_profile_runtime(&config, voice_id)
}

/// Backward-compatible path resolver for Base voice-cloning integrations.
pub(crate) fn voice_profile_paths(app: &AppHandle, voice_id: &str) -> Result<(PathBuf, PathBuf, PathBuf, PathBuf, String), String> {
    let voice = voice_profile_runtime_for_app(app, voice_id)?;
    if voice.mode != "voice_clone" {
        return Err("Este perfil usa VoiceDesign. Atualize a integração de síntese do Nova Generator.".into());
    }
    Ok((voice.python, voice.runner, voice.model, voice.profile, voice.name))
}

/// Resolve the isolated Qwen3-TTS runtime provisioned and owned by Nova Generator.
pub(crate) fn qwen3_tts_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let (_, config) = load_config(app)?;
    let raw = config.pointer("/nova/resources/qwen3-tts")
        .or_else(|| config.pointer("/nova/resolvedDependencies/qwen3-tts"))
        .and_then(Value::as_str)
        .ok_or("O Qwen3-TTS não está instalado ou vinculado no Nova Generator. Sincronize o Nova Generator e instale a dependência 'qwen3-tts'.")?;
    let runtime = PathBuf::from(raw);
    if !runtime.is_absolute() { return Err("O caminho do Qwen3-TTS no Nova Generator precisa ser absoluto.".into()); }
    let python = if cfg!(windows) { runtime.join("venv").join("Scripts").join("python.exe") } else { runtime.join("venv").join("bin").join("python") };
    let runner = runtime.join("runner.py");
    let manifest_path = runtime.join("runtime.json");
    let manifest: Value = serde_json::from_slice(&fs::read(&manifest_path).map_err(|e| format!("Manifesto Qwen3-TTS indisponível: {e}"))?)
        .map_err(|e| format!("Manifesto Qwen3-TTS inválido: {e}"))?;
    let model = manifest.get("model").and_then(Value::as_str).map(PathBuf::from)
        .ok_or("O manifesto Qwen3-TTS não informa o caminho do modelo.")?;
    if !python.is_file() || !runner.is_file() || !model.join("config.json").is_file() {
        return Err(format!("O runtime Qwen3-TTS está incompleto em {}. Reinstale ou sincronize a dependência pelo Nova Generator.", runtime.display()));
    }
    Ok((python, runner, model))
}

/// Resolve the isolated WhisperX runtime provisioned and owned by Nova Generator.
pub(crate) fn forced_alignment_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let (_, config) = load_config(app)?;
    let runtime = config.pointer("/nova/resources/forced-alignment")
        .or_else(|| config.pointer("/nova/resolvedDependencies/forced-alignment"))
        .and_then(Value::as_str)
        .ok_or("O WhisperX não está instalado ou vinculado no Nova Generator. Instale o recurso 'forced-alignment' e sincronize o Nova Generator.")?;
    let runtime = PathBuf::from(runtime);
    if !runtime.is_absolute() {
        return Err("O caminho do WhisperX no Nova Generator precisa ser absoluto.".into());
    }
    let python = if cfg!(windows) {
        runtime.join("venv").join("Scripts").join("python.exe")
    } else {
        runtime.join("venv").join("bin").join("python")
    };
    let runner = runtime.join("runner.py");
    if !python.is_file() || !runner.is_file() {
        return Err(format!(
            "O runtime do WhisperX está incompleto em {}. Reinstale ou sincronize o recurso forced-alignment pelo Nova Generator.",
            runtime.display()
        ));
    }
    Ok((python, runner))
}
