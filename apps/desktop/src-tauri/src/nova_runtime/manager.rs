use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const REGISTRY_FILE: &str = "registry/state.json";
const SOX_URL: &str = "https://sourceforge.net/projects/sox/files/sox/14.4.2/sox-14.4.2-win32.zip/download";
const SOX_VERSION: &str = "14.4.2";
const SOX_SHA1: &str = "825b218c275687a38e96bf838dcfdd2e9bd55a25";
const USER_AGENT: &str = "JulianoDev-NovaGenerator/1.0";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Registry {
    schema_version: u32,
    applications: BTreeMap<String, Application>,
    resources: BTreeMap<String, Resource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Application {
    name: String,
    registered_at: u64,
    #[serde(default)]
    installation_path: String,
    resources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Resource {
    version: String,
    install_path: String,
    installed_at: u64,
    files: BTreeMap<String, String>,
    source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApplicationInfo {
    pub id: String,
    pub name: String,
    pub registered_at: u64,
    pub installation_path: String,
    pub config_path: String,
    pub resources: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResourceInfo {
    pub id: String,
    pub version: String,
    pub install_path: String,
    pub installed_at: u64,
}

struct RegistryLock {
    path: PathBuf,
    _file: File,
}

impl Drop for RegistryLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn migrate_legacy_directory(source: &Path, destination: &Path) -> Result<()> {
    if !source.exists() {
        return Ok(());
    }
    if !destination.exists() {
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(source, destination).with_context(|| {
            format!("Could not migrate legacy resources from {} to {}", source.display(), destination.display())
        })?;
        return Ok(());
    }
    if source.is_dir() && destination.is_dir() {
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            let from = entry.path();
            let to = destination.join(entry.file_name());
            if to.exists() {
                if from.is_dir() && to.is_dir() {
                    migrate_legacy_directory(&from, &to)?;
                }
                // Never overwrite a newer Nova resource with a legacy file.
            } else {
                fs::rename(&from, &to).with_context(|| {
                    format!("Could not migrate resource {} to {}", from.display(), to.display())
                })?;
            }
        }
        let _ = fs::remove_dir(source);
    }
    Ok(())
}

pub fn root() -> Result<PathBuf> {
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .context("LOCALAPPDATA is not defined")?;

    #[cfg(not(windows))]
    let base = dirs::data_local_dir().context("Could not determine the local data directory")?;

    let vendor_root = base.join("JulianoDev");
    let legacy_root = vendor_root.join("SharedRuntime");
    let nova_root = vendor_root.join("NovaGenerator").join("Resources");

    // One-time, non-destructive migration: preserve existing models, voices,
    // providers, tools, media and queue history when moving to Nova-owned storage.
    if legacy_root.is_dir() {
        fs::create_dir_all(&nova_root)?;
        for name in ["registry", "applications", "cache", "tools", "runtimes", "models", "voices"] {
            migrate_legacy_directory(&legacy_root.join(name), &nova_root.join(name))?;
        }
        migrate_legacy_directory(&legacy_root.join("media-shared"), &nova_root.join("media"))?;
        if fs::read_dir(&legacy_root)?.next().is_none() {
            let _ = fs::remove_dir(&legacy_root);
        }
    }

    Ok(nova_root)
}

/// Returns the per-user Hugging Face Hub cache without creating or moving its contents.
pub fn huggingface_hub_cache() -> Result<PathBuf> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .context("Could not determine the current user's home directory")?;

    #[cfg(not(windows))]
    let home = dirs::home_dir().context("Could not determine the current user's home directory")?;

    Ok(home.join(".cache").join("huggingface").join("hub"))
}

/// Applies one consistent Hugging Face cache location to every managed Python process.
pub fn configure_huggingface_command(command: &mut std::process::Command) -> Result<()> {
    let hub_cache = huggingface_hub_cache()?;
    let hf_home = hub_cache
        .parent()
        .context("Hugging Face Hub cache has no parent directory")?;
    command
        .env("HF_HOME", hf_home)
        .env("HF_HUB_CACHE", &hub_cache)
        .env("HUGGINGFACE_HUB_CACHE", &hub_cache)
        .env("HF_HUB_DISABLE_TELEMETRY", "1");
    Ok(())
}

fn ensure_layout() -> Result<PathBuf> {
    let base = root()?;
    for directory in ["registry", "applications", "cache", "tools", "runtimes", "models", "media", "voices"] {
        fs::create_dir_all(base.join(directory))?;
    }
    Ok(base)
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn validate_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 64
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        bail!("Invalid identifier '{value}'. Use up to 64 letters, numbers, '-' or '_'.");
    }
    Ok(())
}

fn lock_registry(base: &Path) -> Result<RegistryLock> {
    let path = base.join("registry/manager.lock");
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .with_context(|| {
            format!(
                "Registry is busy (lock: {}). If no manager is running, remove this stale lock file.",
                path.display()
            )
        })?;
    Ok(RegistryLock { path, _file: file })
}

fn read_registry(base: &Path) -> Result<Registry> {
    let path = base.join(REGISTRY_FILE);
    if !path.exists() {
        return Ok(Registry {
            schema_version: 1,
            ..Registry::default()
        });
    }
    let bytes = fs::read(&path).with_context(|| format!("Could not read {}", path.display()))?;
    let registry: Registry =
        serde_json::from_slice(&bytes).context("Registry file is invalid JSON")?;
    if registry.schema_version != 1 {
        bail!(
            "Unsupported registry schema version: {}",
            registry.schema_version
        );
    }
    Ok(registry)
}

fn write_registry(base: &Path, registry: &Registry) -> Result<()> {
    let target = base.join(REGISTRY_FILE);
    let temporary = target.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(registry)?;
    {
        let mut file = File::create(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if target.exists() {
        fs::remove_file(&target)?;
    }
    fs::rename(&temporary, &target)?;
    Ok(())
}

pub fn register_app(app_id: &str, name: &str) -> Result<()> {
    validate_id(app_id)?;
    if name.trim().is_empty() {
        bail!("Application name cannot be empty.");
    }
    let base = ensure_layout()?;
    let _lock = lock_registry(&base)?;
    let mut registry = read_registry(&base)?;
    match registry.applications.get_mut(app_id) {
        Some(app) => app.name = name.trim().to_owned(),
        None => {
            registry.applications.insert(
                app_id.to_owned(),
                Application {
                    name: name.trim().to_owned(),
                    registered_at: timestamp(),
                    installation_path: String::new(),
                    resources: Vec::new(),
                },
            );
        }
    }
    write_registry(&base, &registry)?;
    println!("Application registered: {app_id} ({})", name.trim());
    Ok(())
}


/// Register an application and provision its centrally nova configuration file.
pub fn register_app_at_path(app_id: &str, name: &str, installation_path: &str) -> Result<()> {
    validate_id(app_id)?;
    if name.trim().is_empty() {
        bail!("Application name cannot be empty.");
    }
    let requested_path = PathBuf::from(installation_path.trim());
    if !requested_path.is_absolute() {
        bail!("Application installation path must be absolute.");
    }
    if !requested_path.is_dir() {
        bail!("Application installation directory does not exist: {}", requested_path.display());
    }
    let canonical_path = requested_path.canonicalize()
        .with_context(|| format!("Could not resolve Nova application directory: {}", requested_path.display()))?;
    let base = ensure_layout()?;
    let _lock = lock_registry(&base)?;
    let mut registry = read_registry(&base)?;
    let app = registry.applications.entry(app_id.to_owned()).or_insert_with(|| Application {
        name: name.trim().to_owned(),
        registered_at: timestamp(),
        installation_path: canonical_path.display().to_string(),
        resources: Vec::new(),
    });
    app.name = name.trim().to_owned();
    app.installation_path = canonical_path.display().to_string();
    let app_snapshot = app.clone();
    write_registry(&base, &registry)?;
    write_application_config(&base, app_id, &app_snapshot)?;
    println!("Application registered and configured: {app_id} ({})", name.trim());
    println!("Configuration: {}", application_config_path(&base, app_id).display());
    Ok(())
}

fn application_config_path(nova_root: &Path, app_id: &str) -> PathBuf {
    nova_root.join("applications").join(app_id).join("libs.json")
}

/// Refresh generated configuration files after the Nova resource registry changes.
pub(crate) fn refresh_application_configs(nova_root: &Path) -> Result<()> {
    let registry = read_registry(nova_root)?;
    for (app_id, app) in &registry.applications {
        write_application_config(nova_root, app_id, app)?;
    }
    Ok(())
}

fn write_application_config(nova_root: &Path, app_id: &str, app: &Application) -> Result<()> {
    if app.installation_path.is_empty() {
        return Ok(());
    }
    let app_root = PathBuf::from(&app.installation_path);
    if !app_root.is_dir() {
        bail!("Registered application directory is no longer available: {}", app_root.display());
    }
    let config_path = application_config_path(nova_root, app_id);
    fs::create_dir_all(config_path.parent().expect("central config has a parent"))?;
    let mut document: serde_json::Value = if config_path.exists() {
        let bytes = fs::read(&config_path)
            .with_context(|| format!("Could not read existing {}", config_path.display()))?;
        serde_json::from_slice(&bytes)
            .with_context(|| format!("Existing {} contains invalid JSON; refusing to overwrite it", config_path.display()))?
    } else if app_root.join("libs.json").is_file() || app_root.join("nova.config.json").is_file() {
        // One-time migration path: preserve existing project-local settings when
        // moving an older registration into the Nova resource directory.
        let legacy_path = if app_root.join("libs.json").is_file() { app_root.join("libs.json") } else { app_root.join("nova.config.json") };
        serde_json::from_slice(&fs::read(&legacy_path)
            .with_context(|| format!("Could not read legacy config {}", legacy_path.display()))?)
            .with_context(|| format!("Legacy config {} contains invalid JSON", legacy_path.display()))?
    } else {
        let template_path = [
            app_root.join("libs-example.json"),
            app_root.join("nova-example.config.json"),
            app_root.join("nova.config.example.json"),
        ].into_iter().find(|path| path.is_file());
        if let Some(template_path) = template_path {
            serde_json::from_slice(&fs::read(&template_path)
                .with_context(|| format!("Could not read {}", template_path.display()))?)
                .with_context(|| format!("{} contains invalid JSON", template_path.display()))?
        } else {
            serde_json::json!({})
        }
    };
    if !document.is_object() {
        bail!("{} must contain a JSON object at its root.", config_path.display());
    }

    let resource_registry = read_registry(nova_root)?;
    let mut installed_resources: BTreeMap<String, String> = app.resources.iter()
        .filter_map(|id| resource_registry.resources.get(id).map(|resource| (id.clone(), resource.install_path.clone())))
        .collect();

    // The Nova registry identity (app_id) is independent from the identity
    // declared by the consuming project's config. Never rewrite application.id
    // or application.name here: repositories may intentionally reuse a config
    // created for another app (for example, ihub-generator inside nova-generator).
    let application = document.get("application").cloned()
        .filter(|value| value.is_object()).unwrap_or_else(|| serde_json::json!({}));

    // Preserve declarations from existing installations that still use the legacy key.
    let mut nova = match document.get("nova").or_else(|| document.get("shared")) {
        Some(value) if value.is_object() => value.clone(),
        Some(_) => bail!("{} has an invalid 'nova' section; refusing to replace application declarations.", config_path.display()),
        None => serde_json::json!({}),
    };
    if !nova.as_object().is_some_and(|object| object.contains_key("dependencies")) {
        nova["dependencies"] = serde_json::json!([]);
    }
    if !nova.as_object().is_some_and(|object| object.contains_key("providers")) {
        nova["providers"] = serde_json::json!([]);
    }

    // Always merge the checked-in template before resolving resources. This is
    // important when an existing local config predates a newly required resource
    // or when its application.id differs from the Nova registry key.
    let mut template_config = serde_json::json!({ "nova": nova });
    super::dependency_queue::merge_example_dependencies(
        &app_root.display().to_string(),
        &mut template_config,
    )?;
    nova = template_config["nova"].clone();

    // Declarations for providers removed from the catalog are dropped
    // silently so configs written by older versions keep loading.
    if let Some(known) = super::api::catalog_provider_ids() {
        if let Some(providers) = nova.get_mut("providers").and_then(serde_json::Value::as_array_mut) {
            providers.retain(|entry| match entry.get("id").and_then(serde_json::Value::as_str) {
                Some(id) => known.contains(id),
                None => true,
            });
        }
    }

    validate_declarations(&nova, "dependencies")?;
    validate_declarations(&nova, "providers")?;

    // Resolve only resources explicitly declared by this application. Optional
    // resources become visible after an explicit Nova installation.
    let declared_ids: std::collections::BTreeSet<String> = nova["dependencies"]
        .as_array().into_iter().flatten()
        .filter_map(|entry| entry.get("id").and_then(serde_json::Value::as_str).map(str::to_owned))
        .collect();
    let resolved_path = nova_root.join("registry/resolved-dependencies.json");
    if resolved_path.is_file() {
        let resolved: serde_json::Value = serde_json::from_slice(&fs::read(&resolved_path)?)
            .context("Resolved dependency registry contains invalid JSON")?;
        if let Some(entries) = resolved.as_object() {
            for id in declared_ids {
                if let Some(path) = entries.get(&id).and_then(serde_json::Value::as_str) {
                    if Path::new(path).is_absolute() && Path::new(path).exists() {
                        installed_resources.insert(id, path.to_owned());
                    }
                }
            }
        }
    }

    // Nova-owned fields are refreshed from the central registry.
    nova["enabled"] = serde_json::Value::Bool(true);
    nova["root"] = serde_json::Value::String(nova_root.display().to_string());
    nova["directories"] = serde_json::json!({
        "tools": nova_root.join("tools").display().to_string(),
        "runtimes": nova_root.join("runtimes").display().to_string(),
        "models": nova_root.join("models").display().to_string(),
        "cache": nova_root.join("cache").display().to_string(),
        "registry": nova_root.join("registry").display().to_string(),
        "media": nova_root.join("media").display().to_string(),
        "voices": nova_root.join("voices").display().to_string()
    });
    nova["files"] = serde_json::json!({
        "applications": nova_root.join(REGISTRY_FILE).display().to_string(),
        "apiProviders": nova_root.join("registry/apis.json").display().to_string(),
        "voicesRegistry": nova_root.join("registry/voices.json").display().to_string()
    });
    nova["resources"] = serde_json::to_value(&installed_resources)?;
    nova["resolvedDependencies"] = serde_json::to_value(installed_resources)?;
    // API providers are Nova-owned and are materialized only for authorized applications.
    nova["apiProviders"] = serde_json::to_value(super::api::providers_for_app(app_id)?)?;
    // Nova-owned voice profiles are centrally stored and exposed by absolute path.
    nova["voices"] = super::voices::config_for_consumers(nova_root)?;

    document["schemaVersion"] = serde_json::Value::String("1.0".to_owned());
    document["application"] = application;
    document["nova"] = nova;
    if let Some(object) = document.as_object_mut() { object.remove("shared"); }

    let temporary = config_path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&document)?;
    {
        let mut file = File::create(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if config_path.exists() {
        fs::remove_file(&config_path)?;
    }
    fs::rename(&temporary, &config_path)
        .with_context(|| format!("Could not replace {}", config_path.display()))?;
    Ok(())
}

/// Validate application-declared dependency/provider entries.
fn validate_declarations(nova: &serde_json::Value, field: &str) -> Result<()> {
    let entries = nova.get(field)
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| anyhow!("nova.{field} must be an array"))?;
    let mut seen = std::collections::BTreeSet::new();
    for (index, entry) in entries.iter().enumerate() {
        let id = entry.get("id").and_then(serde_json::Value::as_str)
            .ok_or_else(|| anyhow!("nova.{field}[{index}].id must be a string"))?;
        validate_id(id).with_context(|| format!("Invalid ID in nova.{field}[{index}]"))?;
        if !seen.insert(id) {
            bail!("Duplicate ID '{id}' in nova.{field}.");
        }
        if let Some(required) = entry.get("required") {
            if !required.is_boolean() {
                bail!("nova.{field}[{index}].required must be a boolean.");
            }
        }
        if let Some(version) = entry.get("version") {
            if !version.is_string() {
                bail!("nova.{field}[{index}].version must be a string.");
            }
        }
    }
    Ok(())
}

pub fn applications() -> Result<Vec<ApplicationInfo>> {
    let base = ensure_layout()?;
    let registry = read_registry(&base)?;
    let mut output = Vec::new();
    for (id, app) in registry.applications {
        let config_path = if app.installation_path.is_empty() {
            String::new()
        } else {
            application_config_path(&base, &id).display().to_string()
        };
        let mut linked = app.resources.clone();
        if !config_path.is_empty() {
            if let Ok(bytes) = fs::read(&config_path) {
                if let Ok(config) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                    if let Some(resolved) = config.pointer("/nova/resolvedDependencies").and_then(serde_json::Value::as_object) {
                        linked.extend(resolved.keys().cloned());
                    }
                    if let Some(resources) = config.pointer("/nova/resources").and_then(serde_json::Value::as_object) {
                        linked.extend(resources.keys().cloned());
                    }
                    let top = config.get("dependencies").and_then(serde_json::Value::as_array);
                    let nova = config.pointer("/nova/dependencies").and_then(serde_json::Value::as_array);
                    linked.extend(top.into_iter().flatten().chain(nova.into_iter().flatten()).filter_map(|entry| {
                        if entry.get("required").and_then(serde_json::Value::as_bool).unwrap_or(true) {
                            entry.get("id").and_then(serde_json::Value::as_str).map(str::to_owned)
                        } else { None }
                    }));
                }
            }
        }
        linked.sort();
        linked.dedup();
        output.push(ApplicationInfo {
            id,
            name: app.name,
            registered_at: app.registered_at,
            installation_path: app.installation_path,
            config_path,
            resources: linked,
        });
    }
    Ok(output)
}

pub fn resources() -> Result<Vec<ResourceInfo>> {
    let base = ensure_layout()?;
    let registry = read_registry(&base)?;
    let mut installed: BTreeMap<String, ResourceInfo> = registry.resources.into_iter()
        .filter_map(|(id, resource)| {
            let path = PathBuf::from(&resource.install_path);
            path.exists().then_some((id.clone(), ResourceInfo {
                id, version: resource.version, install_path: resource.install_path,
                installed_at: resource.installed_at,
            }))
        }).collect();

    // Include dependencies provisioned by the asynchronous nova queue, regardless
    // of which application originally requested them.
    let resolved_path = base.join("registry/resolved-dependencies.json");
    if resolved_path.is_file() {
        let resolved: serde_json::Value = serde_json::from_slice(&fs::read(&resolved_path)?)
            .context("Resolved dependency registry contains invalid JSON")?;
        if let Some(entries) = resolved.as_object() {
            for (id, value) in entries {
                let Some(path) = value.as_str() else { continue; };
                if Path::new(path).is_absolute() && !Path::new(path).exists() { continue; }
                installed.entry(id.clone()).or_insert_with(|| ResourceInfo {
                    id: id.clone(), version: "Gerenciado pelo Nova".to_owned(),
                    install_path: path.to_owned(), installed_at: 0,
                });
            }
        }
    }
    Ok(installed.into_values().collect())
}

/// Removes a centrally managed dependency only when no registered application declares it.
pub fn delete_resource(resource_id: &str) -> Result<()> {
    validate_id(resource_id)?;
    let base = ensure_layout()?;
    let _lock = lock_registry(&base)?;
    let mut registry = read_registry(&base)?;

    let mut users = Vec::new();
    for (app_id, app) in &registry.applications {
        if app.resources.iter().any(|linked| linked == resource_id) {
            users.push(format!("{} ({})", app.name, app_id));
            continue;
        }
        if app.installation_path.is_empty() { continue; }
        let config_path = application_config_path(&base, app_id);
        let Ok(bytes) = fs::read(&config_path) else { continue; };
        let Ok(config) = serde_json::from_slice::<serde_json::Value>(&bytes) else { continue; };
        let top = config.get("dependencies").and_then(serde_json::Value::as_array);
        let nova = config.pointer("/nova/dependencies").and_then(serde_json::Value::as_array);
        let declared_in_use = top.into_iter().flatten().chain(nova.into_iter().flatten()).any(|entry| {
            entry.get("required").and_then(serde_json::Value::as_bool).unwrap_or(true)
                && entry.get("id").and_then(serde_json::Value::as_str) == Some(resource_id)
        });
        let already_linked = config.pointer("/nova/resolvedDependencies")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|items| items.contains_key(resource_id));
        let legacy_config_linked = config.pointer("/nova/resources")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|items| items.contains_key(resource_id));
        let in_use = declared_in_use || already_linked || legacy_config_linked;
        if in_use { users.push(format!("{} ({})", app.name, app_id)); }
    }
    if !users.is_empty() {
        bail!("Cannot delete dependency '{resource_id}'. It is still declared by: {}. Remove the dependency from those applications and synchronize them first.", users.join(", "));
    }

    let queue_path = base.join("registry/dependency-queue.json");
    if queue_path.is_file() {
        let queue: serde_json::Value = serde_json::from_slice(&fs::read(&queue_path)?)?;
        let queued = queue.get("items").and_then(serde_json::Value::as_array)
            .into_iter().flatten().any(|item| {
                item.get("dependencies").and_then(serde_json::Value::as_array)
                    .into_iter().flatten().any(|dependency| dependency.as_str() == Some(resource_id))
            });
        if queued {
            bail!("Cannot delete dependency '{resource_id}' while it is waiting in the installation queue.");
        }
    }

    let resolved_path = base.join("registry/resolved-dependencies.json");
    let mut resolved: serde_json::Value = if resolved_path.is_file() {
        serde_json::from_slice(&fs::read(&resolved_path)?)?
    } else {
        serde_json::json!({})
    };
    let resolved_value = resolved.get(resource_id).and_then(serde_json::Value::as_str).map(str::to_owned);
    let legacy_value = registry.resources.get(resource_id).map(|item| item.install_path.clone());
    let stored_path = resolved_value.or(legacy_value)
        .ok_or_else(|| anyhow!("Dependency '{resource_id}' is not present in the central inventory."))?;
    let candidate = PathBuf::from(&stored_path);
    if !candidate.is_absolute() {
        bail!("Dependency '{resource_id}' resolves outside the managed Nova directory ('{stored_path}'). It cannot be safely deleted by Nova.");
    }
    let canonical_root = base.canonicalize()?;
    let canonical_candidate = candidate.canonicalize()
        .with_context(|| format!("Dependency path does not exist: {}", candidate.display()))?;
    if !canonical_candidate.starts_with(&canonical_root) {
        bail!("Dependency '{resource_id}' is outside the Nova resource directory and will not be deleted.");
    }

    match resource_id {
        "ffmpeg" | "ffprobe" => {
            let executable = if cfg!(windows) {
                if resource_id == "ffmpeg" { "ffmpeg.exe" } else { "ffprobe.exe" }
            } else if resource_id == "ffmpeg" { "ffmpeg" } else { "ffprobe" };
            let target = if canonical_candidate.is_dir() { canonical_candidate.join(executable) } else { canonical_candidate.clone() };
            if target.exists() { fs::remove_file(&target)?; }
            if let Some(parent) = target.parent() {
                if parent.starts_with(&canonical_root) && fs::read_dir(parent)?.next().is_none() {
                    fs::remove_dir(parent)?;
                }
            }
        }
        "yt-dlp" => {
            if canonical_candidate.is_dir() { fs::remove_dir_all(&canonical_candidate)?; }
            else { fs::remove_file(&canonical_candidate)?; }
        }
        "whisper-models" | "forced-alignment" => {
            if canonical_candidate.is_dir() { fs::remove_dir_all(&canonical_candidate)?; }
            else { fs::remove_file(&canonical_candidate)?; }
            if resource_id == "forced-alignment" {
                let model_cache = canonical_root.join("models/forced-alignment");
                if model_cache.is_dir() { fs::remove_dir_all(model_cache)?; }
            }
        }
        "piper-tts" | "qwen3-tts" | "qwen3-tts-base-clone" => {
            if canonical_candidate.is_dir() { fs::remove_dir_all(&canonical_candidate)?; }
            else { fs::remove_file(&canonical_candidate)?; }
            let model_dir = if resource_id == "qwen3-tts-base-clone" { "qwen3-tts-clone" } else { resource_id };
            let model_cache = canonical_root.join("models").join(model_dir);
            if model_cache.is_dir() { fs::remove_dir_all(model_cache)?; }
        }
        _ => {
            bail!("Dependency '{resource_id}' is not stored as a safely removable resource inside Nova. Its installation is managed externally.");
        }
    }

    if let Some(entries) = resolved.as_object_mut() { entries.remove(resource_id); }
    let temporary = resolved_path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(&resolved)?)?;
    if resolved_path.exists() { fs::remove_file(&resolved_path)?; }
    fs::rename(&temporary, &resolved_path)?;
    registry.resources.remove(resource_id);
    for app in registry.applications.values_mut() {
        app.resources.retain(|item| item != resource_id);
    }
    write_registry(&base, &registry)?;
    println!("Nova dependency removed: {resource_id}");
    Ok(())
}

pub fn list_apps() -> Result<()> {
    let base = ensure_layout()?;
    let registry = read_registry(&base)?;
    if registry.applications.is_empty() {
        println!("No applications registered yet.");
    }
    for (id, app) in registry.applications {
        println!("{id}\t{}\t{} resource(s)", app.name, app.resources.len());
    }
    Ok(())
}

pub fn install(resource: &str, app_id: Option<&str>) -> Result<()> {
    match resource {
        "ffmpeg" => bail!("FFmpeg e FFprobe são instalados juntos, sob demanda, pelo gerenciador de recursos do Nova. Inicie uma tarefa que utilize mídia para provisioná-los."),
        "sox" => install_sox(app_id),
        "forced-alignment" | "piper-tts" | "qwen3-tts" | "qwen3-tts-base-clone" => super::dependency_queue::install_dependency(resource, app_id),
        other => bail!("Unknown resource '{other}'. Available resources: sox, forced-alignment, piper-tts, qwen3-tts."),
    }
}

fn validate_app_link(registry: &Registry, app_id: Option<&str>) -> Result<()> {
    if let Some(id) = app_id {
        validate_id(id)?;
        if !registry.applications.contains_key(id) {
            bail!("Application '{id}' is not registered. register the application from Nova Generator settings");
        }
    }
    Ok(())
}

fn link_resource(registry: &mut Registry, resource_id: &str, app_id: Option<&str>) {
    if let Some(id) = app_id {
        let app = registry.applications.get_mut(id).expect("validated above");
        if !app.resources.iter().any(|item| item == resource_id) {
            app.resources.push(resource_id.to_owned());
        }
    }
}

fn install_sox(app_id: Option<&str>) -> Result<()> {
    #[cfg(not(windows))]
    {
        let _ = app_id;
        bail!("The current SoX package is a Windows x86 build. This command is only available on Windows.");
    }

    #[cfg(windows)]
    {
        let base = ensure_layout()?;
        let _lock = lock_registry(&base)?;
        let mut registry = read_registry(&base)?;
        validate_app_link(&registry, app_id)?;

        let cache = base.join("cache/sox-14.4.2-win32.zip");
        if !cache.exists() {
            println!("Downloading SoX {SOX_VERSION} from SourceForge...");
            download(SOX_URL, &cache)?;
        }
        let archive_hash = sha1_file(&cache)?;
        if archive_hash != SOX_SHA1 {
            let _ = fs::remove_file(&cache);
            bail!("SoX archive checksum mismatch. The cached download was removed; refusing to install it.");
        }

        let destination = base.join("tools/sox").join(SOX_VERSION);
        let staging = base
            .join("tools/sox")
            .join(format!(".staging-{}", timestamp()));
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir_all(&staging)?;
        if let Err(error) = extract_zip_safely(&cache, &staging) {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
        replace_directory(&staging, &destination)?;

        let executable = find_file(&destination, "sox.exe")?
            .ok_or_else(|| anyhow!("The SoX archive did not contain sox.exe."))?;
        let install_path = executable
            .parent()
            .ok_or_else(|| anyhow!("Could not determine the SoX installation directory."))?;
        let files = collect_hashes(install_path)?;
        let relative_install_path = install_path.strip_prefix(&destination)
            .context("SoX executable resolved outside its installation directory")?;
        let registered_path = if relative_install_path.as_os_str().is_empty() {
            destination.clone()
        } else {
            destination.join(relative_install_path)
        };

        registry.resources.insert(
            "sox".to_owned(),
            Resource {
                version: SOX_VERSION.to_owned(),
                install_path: registered_path.to_string_lossy().into_owned(),
                installed_at: timestamp(),
                files,
                source: SOX_URL.to_owned(),
            },
        );
        link_resource(&mut registry, "sox", app_id);
        write_registry(&base, &registry)?;
        refresh_application_configs(&base)?;
        println!("SoX {SOX_VERSION} is ready: {}", registered_path.display());
        if let Some(id) = app_id {
            println!("Linked resource 'sox' to application '{id}'.");
        }
        Ok(())
    }
}

fn replace_directory(staging: &Path, destination: &Path) -> Result<()> {
    if destination.exists() {
        let backup = destination.with_extension(format!("backup-{}", timestamp()));
        fs::rename(destination, &backup)
            .with_context(|| format!("Could not move existing installation to {}", backup.display()))?;
        if let Err(error) = fs::rename(staging, destination) {
            let _ = fs::rename(&backup, destination);
            return Err(error.into());
        }
        fs::remove_dir_all(backup)?;
    } else {
        fs::rename(staging, destination)?;
    }
    Ok(())
}

fn download(url: &str, destination: &Path) -> Result<()> {
    let response = reqwest::blocking::Client::builder()
        .user_agent(USER_AGENT)
        .build()?
        .get(url)
        .send()
        .context("Could not connect to the resource download server")?
        .error_for_status()
        .context("The resource server returned an unsuccessful status")?;
    let temporary = destination.with_extension("download");
    let mut output = File::create(&temporary)?;
    let mut response = response;
    std::io::copy(&mut response, &mut output)?;
    output.sync_all()?;
    if destination.exists() {
        fs::remove_file(destination)?;
    }
    fs::rename(temporary, destination)?;
    Ok(())
}

fn extract_ffmpeg_binaries(archive: &Path, destination: &Path) -> Result<()> {
    let file = File::open(archive).context("Could not open the FFmpeg archive")?;
    let mut zip =
        zip::ZipArchive::new(file).context("Downloaded FFmpeg archive is not a valid ZIP")?;
    let mut found = 0;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        let filename = name.file_name().and_then(|v| v.to_str()).unwrap_or("");
        if (filename == "ffmpeg.exe" || filename == "ffprobe.exe")
            && name.components().any(|part| part.as_os_str() == "bin")
        {
            let target = destination.join(filename);
            let mut output = File::create(target)?;
            std::io::copy(&mut entry, &mut output)?;
            found += 1;
        }
    }
    if found != 2 {
        bail!("The archive did not contain both ffmpeg.exe and ffprobe.exe in a bin folder.");
    }
    Ok(())
}

fn extract_zip_safely(archive: &Path, destination: &Path) -> Result<()> {
    let file = File::open(archive).context("Could not open the SoX archive")?;
    let mut zip =
        zip::ZipArchive::new(file).context("Downloaded SoX archive is not a valid ZIP")?;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            continue;
        }
        let target = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = File::create(target)?;
        std::io::copy(&mut entry, &mut output)?;
    }
    Ok(())
}

fn find_file(directory: &Path, filename: &str) -> Result<Option<PathBuf>> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file(&path, filename)? {
                return Ok(Some(found));
            }
        } else if path.file_name().and_then(|name| name.to_str()) == Some(filename) {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

fn collect_hashes(directory: &Path) -> Result<BTreeMap<String, String>> {
    let mut hashes = BTreeMap::new();
    collect_hashes_recursive(directory, directory, &mut hashes)?;
    Ok(hashes)
}

fn collect_hashes_recursive(
    root: &Path,
    directory: &Path,
    hashes: &mut BTreeMap<String, String>,
) -> Result<()> {
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path.is_dir() {
            collect_hashes_recursive(root, &path, hashes)?;
        } else if path.is_file() {
            let relative = path.strip_prefix(root)?;
            hashes.insert(
                relative.to_string_lossy().into_owned(),
                sha256_file(&path)?,
            );
        }
    }
    Ok(())
}

fn sha1_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha1::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn list_resources() -> Result<()> {
    let base = ensure_layout()?;
    let registry = read_registry(&base)?;
    if registry.resources.is_empty() {
        println!("No Nova resources installed yet.");
    }
    for (id, resource) in registry.resources {
        println!("{id}\t{}\t{}", resource.version, resource.install_path);
    }
    Ok(())
}

pub fn resolve(resource_id: &str, app_id: Option<&str>) -> Result<()> {
    validate_id(resource_id)?;
    let base = ensure_layout()?;
    let registry = read_registry(&base)?;
    let resource = registry
        .resources
        .get(resource_id)
        .ok_or_else(|| anyhow!("Resource '{resource_id}' is not installed."))?;

    if let Some(id) = app_id {
        validate_id(id)?;
        let app = registry
            .applications
            .get(id)
            .ok_or_else(|| anyhow!("Application '{id}' is not registered."))?;
        if !app.resources.iter().any(|item| item == resource_id) {
            bail!("Application '{id}' is not linked to resource '{resource_id}'.");
        }
    }

    let path = PathBuf::from(&resource.install_path);
    if !path.exists() {
        bail!("Registry points to a missing installation: {}", path.display());
    }
    for (filename, expected_hash) in &resource.files {
        let file = path.join(filename);
        if !file.exists() || sha256_file(&file)? != *expected_hash {
            bail!("Integrity check failed for {}. Reinstall the resource.", file.display());
        }
    }
    println!("{}", path.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_safe_ids() {
        assert!(validate_id("ttk-media").is_ok());
        assert!(validate_id("nova_generator2").is_ok());
    }

    #[test]
    fn rejects_unsafe_ids() {
        assert!(validate_id("").is_err());
        assert!(validate_id("../outside").is_err());
        assert!(validate_id("app name").is_err());
        assert!(validate_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn validates_dependency_and_provider_declarations() {
        let valid = serde_json::json!({
            "dependencies": [
                {"id": "ffmpeg", "required": true, "version": ">=7"}
            ],
            "providers": [{"id": "openai", "required": false}]
        });
        assert!(validate_declarations(&valid, "dependencies").is_ok());
        assert!(validate_declarations(&valid, "providers").is_ok());

        let duplicate = serde_json::json!({
            "dependencies": [{"id": "ffmpeg"}, {"id": "ffmpeg"}]
        });
        assert!(validate_declarations(&duplicate, "dependencies").is_err());

        let invalid = serde_json::json!({
            "dependencies": [{"id": "../outside"}]
        });
        assert!(validate_declarations(&invalid, "dependencies").is_err());
    }

    #[test]
    fn registry_round_trips_json() {
        let mut registry = Registry {
            schema_version: 1,
            ..Registry::default()
        };
        registry.applications.insert(
            "ttk-media".to_owned(),
            Application {
                name: "TTK Media".to_owned(),
                registered_at: 123,
                installation_path: String::new(),
                resources: vec!["sox".to_owned()],
            },
        );
        let encoded = serde_json::to_vec(&registry).unwrap();
        let decoded: Registry = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(decoded.applications["ttk-media"].resources, vec!["sox"]);
    }
}


/// Unregisters a project from Nova Generator without deleting the project directory or user data.
/// Only the generated libs.json is removed.
pub fn unregister_application(app_id: &str) -> Result<()> {
    validate_id(app_id)?;
    let base = ensure_layout()?;
    let _lock = lock_registry(&base)?;
    let mut registry = read_registry(&base)?;
    let app = registry.applications.remove(app_id)
        .ok_or_else(|| anyhow!("Application '{app_id}' is not registered."))?;
    write_registry(&base, &registry)?;
    if !app.installation_path.is_empty() {
        let config = application_config_path(&base, app_id);
        if config.is_file() {
            fs::remove_file(&config)
                .with_context(|| format!("Could not remove generated config {}", config.display()))?;
        }
    }
    refresh_application_configs(&base)?;
    println!("Application unregistered: {app_id}. Project files were preserved.");
    Ok(())
}
