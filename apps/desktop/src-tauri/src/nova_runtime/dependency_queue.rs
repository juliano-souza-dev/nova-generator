use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, Ordering}, Mutex}};

static QUEUE_LOCK: Mutex<()> = Mutex::new(());
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

pub fn begin_operation() { CANCEL_REQUESTED.store(false, Ordering::SeqCst); }

pub fn begin_tracked_operation(kind: &str, title: &str) -> Result<()> {
    CANCEL_REQUESTED.store(false, Ordering::SeqCst);
    let root = root()?;
    let status = json!({
        "status": "installing",
        "progress": Value::Null,
        "progressMode": "indeterminate",
        "current": title,
        "taskKind": kind,
        "taskTitle": title,
        "logs": [{"channel":"stdout","message":format!("{title}: iniciado")}],
        "processAlive": true,
        "processId": std::process::id(),
        "activityState": "active",
        "activitySource": "audio-studio",
        "lastActivityAt": unix_timestamp()
    });
    write_json(&status_path(&root), &status)
}

pub fn report_operation_log(message: &str) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["current"] = json!(message);
    status["lastActivityAt"] = json!(unix_timestamp());
    status["processAlive"] = json!(true);
    if let Some(logs) = status["logs"].as_array_mut() {
        logs.push(json!({"channel":"stdout","message":message}));
        if logs.len() > 120 { let excess = logs.len() - 120; logs.drain(0..excess); }
    } else {
        status["logs"] = json!([{"channel":"stdout","message":message}]);
    }
    write_json(&path, &status)
}
pub fn cancel_requested() -> bool { CANCEL_REQUESTED.load(Ordering::SeqCst) }
pub fn request_cancel() -> Result<()> {
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("cancelling");
    status["current"] = json!("Solicitando cancelamento da operação...");
    write_json(&path, &status)
}
pub fn mark_cancelled() -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    if status.get("status").and_then(Value::as_str) == Some("cancelled") {
        return Ok(());
    }
    status["status"] = json!("cancelled");
    status["progress"] = Value::Null;
    status["progressMode"] = json!("indeterminate");
    status["current"] = json!("Operação cancelada pelo usuário");
    status["processAlive"] = json!(false);
    status["activityState"] = json!("cancelled");
    status["lastActivityAt"] = json!(unix_timestamp());
    status.as_object_mut().map(|object| { object.remove("downloadedBytes"); object.remove("speedBytesPerSecond"); });
    write_json(&path, &status)?;
    record_history()
}

pub fn mark_operation_completed(message: &str) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("completed");
    status["progress"] = json!(100);
    status["progressMode"] = json!("determinate");
    status["current"] = json!(message);
    status["processAlive"] = json!(false);
    status["activityState"] = json!("finished");
    status["lastActivityAt"] = json!(unix_timestamp());
    status.as_object_mut().map(|object| {
        object.remove("downloadedBytes");
        object.remove("speedBytesPerSecond");
    });
    write_json(&path, &status)?;
    record_history()
}

fn root() -> Result<PathBuf> { super::manager::root() }
fn queue_path(root: &Path) -> PathBuf { root.join("registry/dependency-queue.json") }
fn status_path(root: &Path) -> PathBuf { root.join("registry/dependency-queue-status.json") }
fn history_path(root: &Path) -> PathBuf { root.join("registry/processing-history.json") }
fn resolved_path(root: &Path) -> PathBuf { root.join("registry/resolved-dependencies.json") }

fn write_json(path: &Path, value: &Value) -> Result<()> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent)?; }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_vec_pretty(value)?)?;
    if path.exists() { fs::remove_file(path)?; }
    fs::rename(temp, path)?;
    Ok(())
}
fn read_json(path: &Path) -> Result<Value> {
    if !path.exists() { return Ok(json!({"items":[]})); }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
fn dependencies_for(config: &Value) -> Vec<String> {
    let top = config.get("dependencies").and_then(Value::as_array);
    let nova = config.pointer("/nova/dependencies").and_then(Value::as_array);
    let declared_count = top.map(|items| items.len()).unwrap_or(0) + nova.map(|items| items.len()).unwrap_or(0);
    let mut ids = BTreeSet::new();
    for value in top.into_iter().flatten().chain(nova.into_iter().flatten()) {
        if value.get("required").and_then(Value::as_bool).unwrap_or(true) {
            if let Some(id) = value.get("id").and_then(Value::as_str) { ids.insert(id.to_owned()); }
        }
    }
    if declared_count == 0 {
        ["ffmpeg","ffprobe","yt-dlp","python","faster-whisper","pyav","whisper-models"].iter().map(|s| s.to_string()).collect()
    } else { ids.into_iter().collect() }
}

/// Merge dependency declarations from the application's checked-in example into its
/// generated local config. Existing custom dependencies are preserved; matching IDs
/// inherit the template's required/version policy so changed requirements take effect
/// on both first registration and later synchronization.
pub(crate) fn merge_example_dependencies(installation_path: &str, config: &mut Value) -> Result<()> {
    let project_root = PathBuf::from(installation_path);
    let Some(example_path) = [
        project_root.join("libs-example.json"),
        project_root.join("nova-example.config.json"),
        project_root.join("nova.config.example.json"),
    ].into_iter().find(|path| path.is_file()) else {
        return Ok(());
    };
    let example: Value = serde_json::from_slice(&fs::read(&example_path)
        .with_context(|| format!("Could not read {}", example_path.display()))?)
        .with_context(|| format!("{} contains invalid JSON", example_path.display()))?;
    let Some(template_dependencies) = example.pointer("/nova/dependencies").and_then(Value::as_array) else {
        return Ok(());
    };

    if !config.get("nova").is_some_and(Value::is_object) {
        config["nova"] = json!({});
    }
    if !config.pointer("/nova/dependencies").is_some_and(Value::is_array) {
        config["nova"]["dependencies"] = json!([]);
    }
    let current = config["nova"]["dependencies"].as_array_mut()
        .expect("dependencies array was initialized above");

    for template in template_dependencies {
        let Some(id) = template.get("id").and_then(Value::as_str) else { continue };
        if let Some(existing) = current.iter_mut()
            .find(|entry| entry.get("id").and_then(Value::as_str) == Some(id))
        {
            for field in ["required", "version"] {
                if let Some(value) = template.get(field) {
                    existing[field] = value.clone();
                }
            }
        } else {
            current.push(template.clone());
        }
    }
    Ok(())
}

/// Adds a project to the durable queue without attempting to install dependencies.
pub fn enqueue_application(app_id: &str, installation_path: &str) -> Result<()> {
    let _guard = QUEUE_LOCK.lock().map_err(|_| anyhow::anyhow!("Dependency queue is busy"))?;
    let root = root()?;
    let config_path = root.join("applications").join(app_id).join("libs.json");
    fs::create_dir_all(config_path.parent().expect("central config has a parent"))?;
    let mut config: Value = serde_json::from_slice(&fs::read(&config_path)
        .with_context(|| format!("Could not read {}", config_path.display()))?)?;
    merge_example_dependencies(installation_path, &mut config)?;
    let dependencies = dependencies_for(&config);
    // Keep the root compatibility list limited to auto-installed requirements,
    // but preserve the full application-owned nova.dependencies declarations,
    // including optional resources that can be installed explicitly later.
    config["dependencies"] = Value::Array(dependencies.iter().map(|id| json!({"id":id,"required":true})).collect());
    let data_root = PathBuf::from(installation_path).join("data");
    let mut app_data = BTreeMap::<String, String>::new();
    for name in ["projects", "database", "sounds", "logs", "user-files"] {
        let directory = data_root.join(name);
        fs::create_dir_all(&directory)?;
        app_data.insert(name.to_owned(), directory.to_string_lossy().into_owned());
    }
    config["application"]["data"] = serde_json::to_value(app_data)?;
    write_json(&config_path, &config)?;
    let path = queue_path(&root);
    let mut queue = read_json(&path)?;
    let items = queue.get_mut("items").and_then(Value::as_array_mut);
    let items = items.ok_or_else(|| anyhow::anyhow!("Dependency queue has an invalid format"))?;
    items.retain(|item| item.get("app_id").and_then(Value::as_str) != Some(app_id));
    items.push(json!({"app_id":app_id,"installation_path":installation_path,"dependencies":dependencies,"status":"queued"}));
    write_json(&path, &queue)?;
    write_json(&status_path(&root), &json!({
        "status":"queued","progress":0,"current":"Aguardando instalação das dependências",
        "application":app_id,"processId":std::process::id(),"results":[]
    }))?;
    Ok(())
}

/// Installs each Nova dependency once, records individual outcomes, then refreshes
/// every registered project's config with the paths for dependencies it declares.
pub fn process_queue() -> Result<()> {
    let _guard = QUEUE_LOCK.lock().map_err(|_| anyhow::anyhow!("Dependency queue is busy"))?;
    let root = root()?;
    let queue = read_json(&queue_path(&root))?;
    let items = queue.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut unique = BTreeSet::new();
    for item in &items {
        if let Some(deps) = item.get("dependencies").and_then(Value::as_array) {
            for dep in deps { if let Some(id) = dep.as_str() { unique.insert(id.to_owned()); } }
        }
    }
    let total = unique.len().max(1);
    let resolved_file = resolved_path(&root);
    let mut resolved: Value = if resolved_file.exists() { serde_json::from_slice(&fs::read(&resolved_file)?)? } else { json!({}) };
    if !resolved.is_object() { resolved = json!({}); }
    let mut results = Vec::new();
    for (index, id) in unique.iter().enumerate() {
        if cancel_requested() { bail!("Operação cancelada pelo usuário."); }
        write_json(&status_path(&root), &json!({
            "status":"installing","progress":((index * 100) / total),"progressMode":"determinate",
            "current":format!("Instalando {id}"),"completed":index,"total":total,
            "processId":std::process::id(),"results":results
        }))?;
        match super::dependency_manager::ensure_dependency(&root, id) {
            Ok(path) => {
                let value = path.to_string_lossy().into_owned();
                resolved[id.as_str()] = Value::String(value.clone());
                results.push(json!({"id":id,"status":"installed","path":value,"message":"Instalado ou já disponível"}));
                write_json(&resolved_path(&root), &resolved)?;
                refresh_registered_configs(&root, &resolved)?;
            }
            Err(error) => {
                let detail = format!("{error:#}");
                results.push(json!({"id":id,"status":"error","message":detail}));
            }
        }
        if cancel_requested() { bail!("Operação cancelada pelo usuário."); }
        write_json(&status_path(&root), &json!({
            "status":"installing","progress":(((index + 1) * 100) / total),"progressMode":"determinate",
            "current":format!("Processado: {id}"),"completed":index+1,"total":total,
            "results":results
        }))?;
    }
    refresh_registered_configs(&root, &resolved)?;
    let failed_items: Vec<&Value> = results.iter()
        .filter(|item| item.get("status").and_then(Value::as_str) == Some("error"))
        .collect();
    let failed = !failed_items.is_empty();
    let failed_ids = failed_items.iter()
        .filter_map(|item| item.get("id").and_then(Value::as_str))
        .collect::<Vec<_>>();
    let failure_detail = failed_items.iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str).unwrap_or("dependência desconhecida");
            let message = item.get("message").and_then(Value::as_str).unwrap_or("Erro sem detalhes.");
            Some(format!("{id}: {message}"))
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    if !failed { write_json(&queue_path(&root), &json!({"items":[]}))?; }
    let final_logs = read_json(&status_path(&root))?.get("logs").cloned().unwrap_or_else(|| json!([]));
    write_json(&status_path(&root), &json!({
        "status":if failed { "error" } else { "completed" },
        "progress":if failed { 0 } else { 100 },
        "progressMode":"determinate",
        "current":if failed {
            format!("Falha na instalação: {}", failed_ids.join(", "))
        } else { "Processamento concluído".to_owned() },
        "failedDependencies":failed_ids,
        "error":if failed { Value::String(failure_detail) } else { Value::Null },
        "completed":total,"total":total,"results":results,"logs":final_logs,
        "processAlive":false,"activityState":if failed { "failed" } else { "finished" },
        "lastActivityAt":unix_timestamp()
    }))?;
    record_history()?;
    Ok(())
}

fn refresh_registered_configs(root: &Path, resolved: &Value) -> Result<()> {
    let registry_path = root.join("registry/state.json");
    let registry = read_json(&registry_path)?;
    let applications = registry.get("applications").and_then(Value::as_object)
        .cloned().unwrap_or_default();
    for (app_id, app) in applications {
        let installation = app.get("installation_path").and_then(Value::as_str).unwrap_or("");
        if installation.is_empty() { continue; }
        let config_path = root.join("applications").join(&app_id).join("nova.config.json");
        if !config_path.is_file() { continue; }
        let mut config: Value = match serde_json::from_slice::<Value>(&fs::read(&config_path)?) {
            Ok(value) if value.is_object() => value,
            _ => continue,
        };
        let deps = dependencies_for_without_default(&config);
        let mut app_resolved = BTreeMap::<String,String>::new();
        for id in deps {
            if let Some(path) = resolved.get(&id).and_then(Value::as_str) {
                app_resolved.insert(id, path.to_owned());
            }
        }
        let resolved_count = app_resolved.len();
        let mut nova_resources = config.pointer("/nova/resources")
            .filter(|value| value.is_object()).cloned().unwrap_or_else(|| json!({}));
        for (id, path) in &app_resolved {
            nova_resources[id] = Value::String(path.clone());
        }
        config["nova"]["resources"] = nova_resources;
        config["nova"]["resolvedDependencies"] = serde_json::to_value(app_resolved)?;
        config["nova"]["dependencyStatus"] = json!({
            "updatedAt": chrono_placeholder_timestamp(),
            "resolved": resolved_count
        });
        write_json(&config_path, &config)
            .with_context(|| format!("Could not refresh config for application {app_id}"))?;
    }
    Ok(())
}
fn dependencies_for_without_default(config: &Value) -> Vec<String> {
    let top = config.get("dependencies").and_then(Value::as_array);
    let nova = config.pointer("/nova/dependencies").and_then(Value::as_array);
    let mut ids = BTreeSet::new();
    for value in top.into_iter().flatten().chain(nova.into_iter().flatten()) {
        // Link optional declarations too, but only when their resource is installed.
        if let Some(id) = value.get("id").and_then(Value::as_str) {
            ids.insert(id.to_owned());
        }
    }
    ids.into_iter().collect()
}
fn chrono_placeholder_timestamp() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}
/// Installs an optional Nova resource on demand and links it to every
/// registered application that declares it in nova.dependencies.
pub fn install_dependency(resource_id: &str, app_id: Option<&str>) -> Result<()> {
    let _guard = QUEUE_LOCK.lock().map_err(|_| anyhow::anyhow!("Dependency queue is busy"))?;
    let root = root()?;
    let registry = read_json(&root.join("registry/state.json"))?;
    if let Some(id) = app_id {
        registry.pointer(&format!("/applications/{id}"))
            .ok_or_else(|| anyhow::anyhow!("Application '{id}' is not registered in Nova Generator"))?;
        let config_path = root.join("applications").join(id).join("nova.config.json");
        let config: Value = serde_json::from_slice(&fs::read(&config_path)
            .with_context(|| format!("Could not read {}", config_path.display()))?)?;
        let declared = config.pointer("/nova/dependencies").and_then(Value::as_array)
            .into_iter().flatten().any(|entry| entry.get("id").and_then(Value::as_str) == Some(resource_id));
        if !declared {
            anyhow::bail!("Application '{id}' does not declare '{resource_id}' in nova.dependencies.");
        }
    }

    if cancel_requested() { anyhow::bail!("Operação cancelada pelo usuário."); }
    let installed_path = super::dependency_manager::ensure_dependency(&root, resource_id)?;
    if cancel_requested() { anyhow::bail!("Operação cancelada pelo usuário."); }
    let resolved_file = resolved_path(&root);
    let mut resolved = read_json(&resolved_file)?;
    if !resolved.is_object() { resolved = json!({}); }
    resolved[resource_id] = Value::String(installed_path.to_string_lossy().into_owned());
    write_json(&resolved_file, &resolved)?;
    refresh_registered_configs(&root, &resolved)?;
    println!("Nova resource '{resource_id}' is ready: {}", installed_path.display());
    Ok(())
}

pub fn status() -> Result<Value> {
    let root = root()?;
    let status_file = status_path(&root);
    let mut current = read_json(&status_file)?;
    if matches!(current.get("status").and_then(Value::as_str), Some("installing" | "queued" | "cancelling")) {
        let owner_pid = current.get("processId").and_then(Value::as_u64);
        if owner_pid != Some(std::process::id() as u64) {
            current["status"] = json!("interrupted");
            current["processAlive"] = json!(false);
            current["activityState"] = json!("interrupted");
            current["current"] = json!("Instalação interrompida. Os pacotes já armazenados no cache foram preservados; sincronize para continuar.");
            current["error"] = json!("O aplicativo foi fechado antes da conclusão da instalação.");
            write_json(&status_file, &current)?;
        } else {
            current["processAlive"] = json!(true);
            let last = current.get("lastActivityAt").and_then(Value::as_u64).unwrap_or_else(unix_timestamp);
            let inactive = unix_timestamp().saturating_sub(last);
            current["inactiveSeconds"] = json!(inactive);
            let state = if current.get("status").and_then(Value::as_str) == Some("cancelling") {
                "cancelling"
            } else if inactive >= 120 {
                "possible_stall"
            } else if inactive >= 20 {
                "waiting"
            } else {
                "active"
            };
            current["activityState"] = json!(state);
        }
    }
    let path = history_path(&root);
    current["history"] = if path.exists() { serde_json::from_slice(&fs::read(path)?)? } else { json!([]) };
    Ok(current)
}

pub fn record_history() -> Result<()> {
    let root = root()?;
    let mut entry = read_json(&status_path(&root))?;
    let state = entry.get("status").and_then(Value::as_str).unwrap_or("idle");
    if !["completed", "error", "cancelled"].contains(&state) { return Ok(()); }
    let path = history_path(&root);
    let mut history: Value = if path.exists() { serde_json::from_slice(&fs::read(&path)?)? } else { json!([]) };
    if !history.is_array() { history = json!([]); }
    entry["finishedAt"] = json!(chrono_placeholder_timestamp());
    if let Some(object) = entry.as_object_mut() {
        object.remove("history");
        object.remove("downloadedBytes");
        object.remove("speedBytesPerSecond");
    }
    let items = history.as_array_mut().expect("history array initialized");
    items.insert(0, entry);
    items.truncate(20);
    write_json(&path, &history)
}

/// Update the visible progress while a single nova resource is being provisioned.
fn unix_timestamp() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

pub(crate) fn report_install_progress(_progress: u32, current: &str) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("installing");
    status["progress"] = Value::Null;
    status["progressMode"] = json!("indeterminate");
    status["current"] = json!(current);
    status["lastActivityAt"] = json!(unix_timestamp());
    status["processAlive"] = json!(true);
    if let Some(logs) = status["logs"].as_array_mut() {
        if logs.last().and_then(|entry| entry.get("message")).and_then(Value::as_str) != Some(current) {
            logs.push(json!({"channel":"stdout","message":current}));
            if logs.len() > 120 { let excess = logs.len() - 120; logs.drain(0..excess); }
        }
    } else {
        status["logs"] = json!([{"channel":"stdout","message":current}]);
    }
    status["completed"] = Value::Null;
    status["total"] = Value::Null;
    status["activityState"] = json!("active");
    status["activitySource"] = json!("stage");
    status["lastActivityAt"] = json!(unix_timestamp());
    status["processAlive"] = json!(true);
    status["processId"] = json!(std::process::id());
    status.as_object_mut().map(|object| { object.remove("downloadedBytes"); object.remove("speedBytesPerSecond"); });
    write_json(&path, &status)
}

pub(crate) fn report_process_waiting(source: &str, elapsed_seconds: u64) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["processAlive"] = json!(true);
    status["processId"] = json!(std::process::id());
    status["inactiveSeconds"] = json!(elapsed_seconds);
    status["activityState"] = json!("waiting");
    status["activitySource"] = json!(source);
    status["lastHeartbeatAt"] = json!(unix_timestamp());
    write_json(&path, &status)
}

pub(crate) fn report_process_activity(source: &str, inactive_seconds: u64) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["processAlive"] = json!(true);
    status["processId"] = json!(std::process::id());
    status["inactiveSeconds"] = json!(inactive_seconds);
    status["activityState"] = json!(if inactive_seconds >= 120 { "possible_stall" } else if inactive_seconds >= 20 { "waiting" } else { "active" });
    status["activitySource"] = json!(source);
    write_json(&path, &status)
}

pub(crate) fn report_process_finished() -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["processAlive"] = json!(false);
    status["activityState"] = json!("finished");
    write_json(&path, &status)
}



pub(crate) fn report_package_download_progress(
    percent: u32,
    current: &str,
    downloaded_bytes: Option<u64>,
    speed_bytes_per_second: Option<u64>,
) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("installing");
    status["progress"] = json!(percent.min(100));
    status["progressMode"] = json!("determinate");
    status["current"] = json!(current);
    status["downloadedBytes"] = downloaded_bytes.map(Value::from).unwrap_or(Value::Null);
    status["speedBytesPerSecond"] = speed_bytes_per_second.map(Value::from).unwrap_or(Value::Null);
    status["lastActivityAt"] = json!(unix_timestamp());
    status["activityState"] = json!("active");
    status["activitySource"] = json!("download-progress");
    status["processAlive"] = json!(true);
    status["processId"] = json!(std::process::id());
    write_json(&path, &status)
}

/// Append one installer output line to the live queue status. Keep a bounded tail
/// so verbose package installers cannot grow the status file or memory indefinitely.
pub(crate) fn report_install_log(channel: &str, line: &str) -> Result<()> {
    let line = line.trim();
    if line.is_empty() { return Ok(()); }
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    if !status["logs"].is_array() {
        status["logs"] = json!([]);
    }
    {
        let logs = status["logs"].as_array_mut().expect("logs array initialized");
        logs.push(json!({"channel": channel, "message": line}));
        if logs.len() > 120 {
            let excess = logs.len() - 120;
            logs.drain(0..excess);
        }
    }
    status["lastActivityAt"] = json!(unix_timestamp());
    status["activityState"] = json!("active");
    status["activitySource"] = json!("installer-output");
    write_json(&path, &status)
}

pub(crate) fn report_install_activity(current: &str, downloaded_bytes: u64, speed_bytes_per_second: u64) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("installing");
    status["progress"] = Value::Null;
    status["progressMode"] = json!("indeterminate");
    status["current"] = json!(current);
    status["downloadedBytes"] = json!(downloaded_bytes);
    status["speedBytesPerSecond"] = json!(speed_bytes_per_second);
    status["completed"] = json!(0);
    status["total"] = json!(1);
    status["lastActivityAt"] = json!(unix_timestamp());
    status["activityState"] = json!("active");
    status["activitySource"] = json!("download-cache");
    status["processAlive"] = json!(true);
    status["processId"] = json!(std::process::id());
    write_json(&path, &status)
}

pub fn remove_application(app_id: &str) -> Result<()> {
    let root = root()?;
    let path = queue_path(&root);
    let mut queue = read_json(&path)?;
    if let Some(items) = queue.get_mut("items").and_then(Value::as_array_mut) {
        items.retain(|item| item.get("app_id").and_then(Value::as_str) != Some(app_id));
    }
    write_json(&path, &queue)?;
    Ok(())
}

pub fn set_failure(message: &str) -> Result<()> {
    let root = root()?;
    let path = status_path(&root);
    let mut status = read_json(&path)?;
    status["status"] = json!("error");
    status["progress"] = Value::Null;
    status["progressMode"] = json!("indeterminate");
    status["current"] = json!("Falha no processamento");
    status["error"] = json!(message);
    status["processAlive"] = json!(false);
    status["activityState"] = json!("failed");
    status["lastActivityAt"] = json!(unix_timestamp());
    if let Some(logs) = status["logs"].as_array_mut() {
        logs.push(json!({"channel":"stderr","message":message}));
        if logs.len() > 120 { let excess = logs.len() - 120; logs.drain(0..excess); }
    } else {
        status["logs"] = json!([{"channel":"stderr","message":message}]);
    }
    write_json(&path, &status)?;
    record_history()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_resources_are_not_queued_but_can_be_linked_when_installed() {
        let config = json!({
            "dependencies": [
                {"id": "ffmpeg", "required": true}
            ],
            "nova": {
                "dependencies": [
                    {"id": "ffmpeg", "required": true},
                    {"id": "forced-alignment", "required": false},
                    {"id": "piper-tts", "required": false},
                    {"id": "qwen3-tts", "required": false}
                ]
            }
        });

        assert_eq!(dependencies_for(&config), vec!["ffmpeg".to_owned()]);
        let linked = dependencies_for_without_default(&config);
        assert!(linked.contains(&"forced-alignment".to_owned()));
        assert!(linked.contains(&"piper-tts".to_owned()));
        assert!(linked.contains(&"qwen3-tts".to_owned()));
    }

    #[test]
    fn example_template_promotes_forced_alignment_and_preserves_custom_dependencies() {
        let directory = std::env::temp_dir().join(format!(
            "nova-runtime-template-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("nova.config.example.json"),
            json!({
                "nova": {
                    "dependencies": [
                        {"id": "forced-alignment", "required": true},
                        {"id": "ffmpeg", "required": true}
                    ]
                }
            }).to_string()
        ).unwrap();

        let mut config = json!({
            "nova": {
                "dependencies": [
                    {"id": "forced-alignment", "required": false},
                    {"id": "custom-tool", "required": true}
                ]
            }
        });
        merge_example_dependencies(directory.to_str().unwrap(), &mut config).unwrap();

        assert_eq!(
            config.pointer("/nova/dependencies/0/required"),
            Some(&Value::Bool(true))
        );
        assert!(config.pointer("/nova/dependencies/1/id")
            .and_then(Value::as_str) == Some("custom-tool"));
        assert!(dependencies_for(&config).contains(&"forced-alignment".to_owned()));

        fs::remove_dir_all(directory).unwrap();
    }
}
