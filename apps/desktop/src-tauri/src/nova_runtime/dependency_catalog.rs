//! Catálogo de dependências gerenciadas pelo Nova Generator.
//!
//! Lista, instala e remove os recursos pesados (motores de voz, modelos,
//! ferramentas e caches) que vivem sob `manager::root()` e, para alguns
//! modelos, no cache compartilhado do Hugging Face
//! (`manager::huggingface_hub_cache()`).
//!
//! Invariantes de segurança:
//! - Cada item declara explicitamente os caminhos que possui; os conjuntos
//!   de caminhos dos itens formam uma partição (sem sobreposição), para o
//!   tamanho total nunca contar bytes duas vezes.
//! - A remoção só apaga caminhos declarados pelo item e validados por
//!   [`validate_deletable_path`]: nada fora da raiz do Nova (exceto o
//!   diretório `models--<org>--<repo>` específico do item no hub do HF) e
//!   nunca `voices/`, `audio-library/`, `applications/` ou `registry/`
//!   (exceção: os arquivos `registry/ffmpeg.json*` do item ffmpeg, e
//!   `media/` inteiro apenas para o item cache-youtube).
//! - Dados do usuário (perfis de voz, biblioteca de áudios, projetos) não
//!   fazem parte de nenhum item.

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyCatalog {
    pub root: String,
    pub total_bytes: u64,
    pub free_bytes: Option<u64>,
    pub items: Vec<DependencyCatalogItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyCatalogItem {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub installed: bool,
    pub partial: bool,
    pub disk_usage_bytes: u64,
    pub estimated_bytes: Option<u64>,
    pub downloadable: bool,
    pub deletable: bool,
    pub last_modified_at: Option<i64>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDependencyResult {
    pub freed_bytes: u64,
}

/// Which directories inside the shared Hugging Face hub an item may own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HfRule {
    None,
    /// Exactly this `models--<org>--<repo>` directory.
    Exact(&'static str),
    /// Any hub directory whose name starts with this prefix.
    Prefix(&'static str),
    /// Any hub directory whose lowercased name contains this fragment.
    ContainsLower(&'static str),
}

impl HfRule {
    fn matches(&self, dir_name: &str) -> bool {
        match self {
            HfRule::None => false,
            HfRule::Exact(name) => dir_name == *name,
            HfRule::Prefix(prefix) => dir_name.starts_with(prefix),
            HfRule::ContainsLower(fragment) => {
                dir_name.to_ascii_lowercase().contains(fragment)
            }
        }
    }
}

#[derive(Debug, Clone)]
struct ItemDef {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    category: &'static str,
    estimated_bytes: Option<u64>,
    downloadable: bool,
    deletable: bool,
    note: Option<String>,
    /// Every path this item owns (inside root, or a specific HF hub dir).
    paths: Vec<PathBuf>,
    hf_rule: HfRule,
    /// Keys removed from registry/resolved-dependencies.json and
    /// registry/state.json when this item is deleted.
    registry_keys: &'static [&'static str],
}

const GB: u64 = 1_000_000_000;
const MB: u64 = 1_000_000;

fn hf_dirs_matching(hub: &Path, rule: HfRule) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Ok(entries) = fs::read_dir(hub) {
        for entry in entries.filter_map(std::result::Result::ok) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("models--") && rule.matches(&name) {
                found.push(entry.path());
            }
        }
    }
    found.sort();
    found
}

/// Builds the item definitions for a given Nova root and HF hub cache.
/// Pure with respect to the filesystem except for scanning the hub for the
/// dynamic items (whisper-models, align-models), so tests can point it at
/// temporary directories.
fn definitions(root: &Path, hub: &Path, python_detected: Option<&str>) -> Vec<ItemDef> {
    let r = |relative: &str| root.join(relative);
    let hf = |name: &str| hub.join(name);

    let whisper_rule = HfRule::Prefix("models--Systran--faster-whisper-");
    let mut whisper_paths = vec![r("models/whisper")];
    whisper_paths.extend(hf_dirs_matching(hub, whisper_rule));

    // WhisperX alignment models: the runner points TORCH_HOME/XDG cache at
    // models/forced-alignment + cache/forced-alignment, but the backend
    // exports HF_HOME for the worker, so wav2vec2 HF snapshots land in the
    // shared hub. All three locations belong to align-models (the
    // forced-alignment item owns only its venv runtime).
    let align_rule = HfRule::ContainsLower("wav2vec");
    let mut align_paths = vec![r("models/forced-alignment"), r("cache/forced-alignment")];
    align_paths.extend(hf_dirs_matching(hub, align_rule));

    vec![
        ItemDef {
            id: "qwen3-tts",
            name: "Qwen3-TTS CustomVoice",
            description: "Motor de voz principal com vozes prontas (modelo 1.7B CustomVoice e ambiente Python isolado).",
            category: "Voz (TTS)",
            estimated_bytes: Some(11 * GB / 2),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![
                r("runtimes/qwen3-tts"),
                r("models/qwen3-tts"),
                hf("models--Qwen--Qwen3-TTS-12Hz-1.7B-CustomVoice"),
            ],
            hf_rule: HfRule::Exact("models--Qwen--Qwen3-TTS-12Hz-1.7B-CustomVoice"),
            registry_keys: &["qwen3-tts"],
        },
        ItemDef {
            id: "qwen3-tts-base-clone",
            name: "Qwen3-TTS Base (clonagem)",
            description: "Modelo Base 1.7B usado para clonar vozes a partir de uma gravação de referência.",
            category: "Voz (TTS)",
            estimated_bytes: Some(9 * GB / 2),
            downloadable: true,
            deletable: true,
            note: Some("Usa o ambiente compartilhado de clonagem (item separado). Instalar este modelo também prepara esse ambiente, se ele ainda não existir.".into()),
            paths: vec![
                r("models/qwen3-tts-clone"),
                hf("models--Qwen--Qwen3-TTS-12Hz-1.7B-Base"),
            ],
            hf_rule: HfRule::Exact("models--Qwen--Qwen3-TTS-12Hz-1.7B-Base"),
            registry_keys: &["qwen3-tts-base-clone"],
        },
        ItemDef {
            id: "qwen3-tts-voice-design",
            name: "Qwen3-TTS VoiceDesign",
            description: "Modelo VoiceDesign 1.7B que cria vozes a partir de uma descrição em texto.",
            category: "Voz (TTS)",
            estimated_bytes: Some(9 * GB / 2),
            downloadable: true,
            deletable: true,
            note: Some("Usa o ambiente compartilhado de clonagem. Instalar também baixa o modelo Base e prepara o ambiente, se ainda não existirem.".into()),
            paths: vec![
                r("models/qwen3-tts-voice-design"),
                hf("models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign"),
            ],
            hf_rule: HfRule::Exact("models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign"),
            registry_keys: &["qwen3-tts-voice-design"],
        },
        ItemDef {
            id: "qwen-clone-runtime",
            name: "Ambiente Qwen de clonagem/design",
            description: "Ambiente Python isolado (venv com PyTorch) compartilhado pelos modelos Base e VoiceDesign.",
            category: "Voz (TTS)",
            estimated_bytes: Some(3 * GB / 2),
            downloadable: true,
            deletable: true,
            note: Some("Sem este ambiente, a clonagem e o VoiceDesign não funcionam mesmo com os modelos baixados. Instalar também baixa o modelo Base.".into()),
            paths: vec![r("runtimes/qwen3-tts-clone")],
            hf_rule: HfRule::None,
            registry_keys: &["qwen3-tts-base-clone", "qwen3-tts-voice-design"],
        },
        ItemDef {
            id: "tada-3b-ml",
            name: "TADA 3B Multilingual",
            description: "Motor de voz opcional da Hume AI (modelo 3B, codec de áudio, tokenizer e ambiente isolado).",
            category: "Voz (TTS)",
            estimated_bytes: Some(10 * GB),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![
                r("runtimes/tada-3b-ml"),
                r("models/tada-3b-ml"),
                r("models/tada-codec"),
                r("models/tada-tokenizer"),
            ],
            hf_rule: HfRule::None,
            registry_keys: &["tada-3b-ml"],
        },
        ItemDef {
            id: "kokoro-82m",
            name: "Kokoro-82M",
            description: "Motor de voz leve com vozes prontas, incluindo português brasileiro (ONNX, CPU).",
            category: "Voz (TTS)",
            estimated_bytes: Some(550 * MB),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![r("runtimes/kokoro-82m"), r("models/kokoro-82m")],
            hf_rule: HfRule::None,
            registry_keys: &["kokoro-82m"],
        },
        ItemDef {
            id: "chatterbox-pt-br",
            name: "Chatterbox pt-BR",
            description: "Motor opcional de clonagem de voz com finetune em português brasileiro.",
            category: "Voz (TTS)",
            estimated_bytes: Some(7 * GB / 2),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![
                r("runtimes/chatterbox-pt-br"),
                r("models/chatterbox-pt-br"),
                hf("models--ResembleAI--Chatterbox-Multilingual-pt-br"),
            ],
            hf_rule: HfRule::Exact("models--ResembleAI--Chatterbox-Multilingual-pt-br"),
            registry_keys: &["chatterbox-pt-br"],
        },
        ItemDef {
            id: "piper-tts",
            name: "Piper TTS",
            description: "Motor de voz leve e rápido (ONNX, CPU) com a voz padrão em inglês.",
            category: "Voz (TTS)",
            estimated_bytes: Some(260 * MB),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![r("runtimes/piper-tts"), r("models/piper-tts")],
            hf_rule: HfRule::None,
            registry_keys: &["piper-tts"],
        },
        ItemDef {
            id: "faster-whisper",
            name: "Faster-Whisper (transcrição)",
            description: "Ambiente isolado do mecanismo de transcrição local de áudio e vídeo.",
            category: "Transcrição e alinhamento",
            estimated_bytes: Some(450 * MB),
            downloadable: true,
            deletable: true,
            note: Some("Os modelos de transcrição ficam no item \"Modelos Whisper\".".into()),
            paths: vec![r("runtimes/faster-whisper")],
            hf_rule: HfRule::None,
            registry_keys: &["faster-whisper", "pyav"],
        },
        ItemDef {
            id: "whisper-models",
            name: "Modelos Whisper",
            description: "Modelos de transcrição Systran (tiny, base, small, medium, large) no cache do Hugging Face.",
            category: "Transcrição e alinhamento",
            estimated_bytes: None,
            downloadable: true,
            deletable: true,
            note: Some("Instalar baixa o modelo \"small\". Os demais tamanhos são baixados automaticamente ao transcrever com eles.".into()),
            paths: whisper_paths,
            hf_rule: whisper_rule,
            registry_keys: &["whisper-models"],
        },
        ItemDef {
            id: "forced-alignment",
            name: "WhisperX (alinhamento)",
            description: "Ambiente isolado do WhisperX, que alinha cada palavra da transcrição ao áudio.",
            category: "Transcrição e alinhamento",
            estimated_bytes: Some(9 * GB / 2),
            downloadable: true,
            deletable: true,
            note: Some("Os modelos acústicos de alinhamento ficam no item \"Modelos de alinhamento\".".into()),
            paths: vec![r("runtimes/forced-alignment")],
            hf_rule: HfRule::None,
            registry_keys: &["forced-alignment"],
        },
        ItemDef {
            id: "align-models",
            name: "Modelos de alinhamento",
            description: "Modelos acústicos wav2vec2 usados pelo WhisperX para alinhar palavras por idioma.",
            category: "Transcrição e alinhamento",
            estimated_bytes: None,
            downloadable: false,
            deletable: true,
            note: Some("Baixados automaticamente no primeiro alinhamento de cada idioma.".into()),
            paths: align_paths,
            hf_rule: align_rule,
            registry_keys: &[],
        },
        ItemDef {
            id: "ffmpeg",
            name: "FFmpeg e FFprobe",
            description: "Ferramentas de áudio e vídeo usadas em importação, cortes, transcrição e exportação.",
            category: "Ferramentas",
            estimated_bytes: Some(350 * MB),
            downloadable: true,
            deletable: true,
            note: None,
            paths: vec![
                r("tools/ffmpeg"),
                r("cache/ffmpeg-release-essentials.zip"),
                r("cache/ffmpeg-release-essentials.zip.sha256"),
                r("registry/ffmpeg.json"),
                r("registry/ffmpeg.json.previous"),
                r("registry/ffmpeg.json.tmp"),
            ],
            hf_rule: HfRule::None,
            registry_keys: &["ffmpeg", "ffprobe"],
        },
        ItemDef {
            id: "yt-dlp",
            name: "yt-dlp",
            description: "Baixa vídeos e áudios do YouTube para os projetos.",
            category: "Ferramentas",
            estimated_bytes: Some(30 * MB),
            downloadable: true,
            deletable: true,
            note: Some("Conta apenas a cópia gerenciada pelo Nova. Se houver um yt-dlp instalado no sistema (PATH), ele é usado e não é removido aqui.".into()),
            paths: vec![r("tools/yt-dlp")],
            hf_rule: HfRule::None,
            registry_keys: &["yt-dlp"],
        },
        ItemDef {
            id: "cache-pip",
            name: "Cache de pacotes Python (pip)",
            description: "Pacotes Python já baixados, reutilizados ao preparar os ambientes. Pode ser limpo sem perder nada instalado.",
            category: "Cache",
            estimated_bytes: None,
            downloadable: false,
            deletable: true,
            note: Some("Limpar só faz a próxima instalação baixar os pacotes de novo.".into()),
            paths: vec![r("cache/pip")],
            hf_rule: HfRule::None,
            registry_keys: &[],
        },
        ItemDef {
            id: "cache-youtube",
            name: "Cache de mídia (YouTube)",
            description: "Vídeos e áudios baixados do YouTube que ainda não foram importados para um projeto.",
            category: "Cache",
            estimated_bytes: None,
            downloadable: false,
            deletable: true,
            note: Some("Mídia já importada para projetos não é afetada.".into()),
            paths: vec![r("media")],
            hf_rule: HfRule::None,
            registry_keys: &[],
        },
        ItemDef {
            id: "python",
            name: "Python 3.12 do sistema",
            description: "Interpretador usado para criar os ambientes isolados dos motores.",
            category: "Sistema",
            estimated_bytes: None,
            downloadable: false,
            deletable: false,
            note: Some(match python_detected {
                Some(command) => format!(
                    "Detectado no sistema (comando \"{command}\"). É gerenciado pelo sistema operacional, não pelo Nova, por isso não pode ser removido nem baixado por aqui."
                ),
                None => "Não detectado no sistema. Instale o Python 3.12 (no Windows, a sincronização de dependências tenta instalar via winget); ele é gerenciado pelo sistema, não pelo Nova.".into(),
            }),
            paths: Vec::new(),
            hf_rule: HfRule::None,
            registry_keys: &[],
        },
    ]
}

fn definition(root: &Path, hub: &Path, id: &str) -> Option<ItemDef> {
    definitions(root, hub, None).into_iter().find(|def| def.id == id)
}

/// Display name for an item id, for queue titles. Static, no disk access.
pub fn dependency_name(id: &str) -> Option<&'static str> {
    // Keep in sync with `definitions`.
    Some(match id {
        "qwen3-tts" => "Qwen3-TTS CustomVoice",
        "qwen3-tts-base-clone" => "Qwen3-TTS Base (clonagem)",
        "qwen3-tts-voice-design" => "Qwen3-TTS VoiceDesign",
        "qwen-clone-runtime" => "Ambiente Qwen de clonagem/design",
        "tada-3b-ml" => "TADA 3B Multilingual",
        "kokoro-82m" => "Kokoro-82M",
        "chatterbox-pt-br" => "Chatterbox pt-BR",
        "piper-tts" => "Piper TTS",
        "faster-whisper" => "Faster-Whisper (transcrição)",
        "whisper-models" => "Modelos Whisper",
        "forced-alignment" => "WhisperX (alinhamento)",
        "align-models" => "Modelos de alinhamento",
        "ffmpeg" => "FFmpeg e FFprobe",
        "yt-dlp" => "yt-dlp",
        "cache-pip" => "Cache de pacotes Python (pip)",
        "cache-youtube" => "Cache de mídia (YouTube)",
        "python" => "Python 3.12 do sistema",
        _ => return None,
    })
}

/// Whether the catalog offers a download/install action for this id.
pub fn is_downloadable(id: &str) -> bool {
    !matches!(id, "align-models" | "cache-pip" | "cache-youtube" | "python")
        && dependency_name(id).is_some()
}

/// Measures a file or directory tree without following symlinked dirs
/// (HF snapshots symlink into `blobs/`, which is counted directly).
/// Returns (bytes, most recent mtime as epoch seconds).
fn measure_path(path: &Path) -> (u64, Option<i64>) {
    let mut total: u64 = 0;
    let mut latest: Option<i64> = None;
    let mut stack = vec![path.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(metadata) = fs::symlink_metadata(&current) else { continue };
        if let Ok(modified) = metadata.modified() {
            if let Ok(elapsed) = modified.duration_since(UNIX_EPOCH) {
                let secs = elapsed.as_secs() as i64;
                latest = Some(latest.map_or(secs, |previous: i64| previous.max(secs)));
            }
        }
        let kind = metadata.file_type();
        if kind.is_dir() {
            if let Ok(entries) = fs::read_dir(&current) {
                stack.extend(entries.filter_map(std::result::Result::ok).map(|e| e.path()));
            }
        } else if kind.is_file() {
            total = total.saturating_add(metadata.len());
        }
        // Symlinks contribute only their (tiny) link size, which we skip:
        // the target bytes are counted where the real file lives.
    }
    (total, latest)
}

fn venv_python_exists(runtime: &Path) -> bool {
    runtime.join("venv/Scripts/python.exe").is_file()
        || runtime.join("venv/bin/python").is_file()
}

/// Looks for an installed package inside a runtime venv without spawning
/// Python (catalog listing must stay cheap).
fn venv_has_package(runtime: &Path, package: &str) -> bool {
    let mut site_packages = vec![runtime.join("venv/Lib/site-packages")];
    if let Ok(entries) = fs::read_dir(runtime.join("venv/lib")) {
        for entry in entries.filter_map(std::result::Result::ok) {
            site_packages.push(entry.path().join("site-packages"));
        }
    }
    site_packages.iter().any(|dir| {
        dir.join(package).is_dir() || dir.join(format!("{package}.py")).is_file()
    })
}

fn has_model_weights(model: &Path) -> bool {
    model.join("config.json").is_file()
        && (model.join("model.safetensors").is_file()
            || model.join("model.safetensors.index.json").is_file())
}

fn find_file_named(dir: &Path, names: &[&str], max_depth: usize) -> bool {
    if max_depth == 0 {
        return false;
    }
    let Ok(entries) = fs::read_dir(dir) else { return false };
    for entry in entries.filter_map(std::result::Result::ok) {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        match entry.file_type() {
            Ok(kind) if kind.is_file() && names.contains(&name.as_str()) => return true,
            Ok(kind) if kind.is_dir() && find_file_named(&path, names, max_depth - 1) => {
                return true;
            }
            _ => {}
        }
    }
    false
}

fn ffmpeg_installed(root: &Path) -> bool {
    if let Ok(bytes) = fs::read(root.join("registry/ffmpeg.json")) {
        if let Ok(manifest) = serde_json::from_slice::<Value>(&bytes) {
            let ffmpeg = manifest.get("ffmpeg_path").and_then(Value::as_str);
            let ffprobe = manifest.get("ffprobe_path").and_then(Value::as_str);
            if let (Some(ffmpeg), Some(ffprobe)) = (ffmpeg, ffprobe) {
                if Path::new(ffmpeg).is_file() && Path::new(ffprobe).is_file() {
                    return true;
                }
            }
        }
    }
    find_file_named(&root.join("tools/ffmpeg"), &["ffmpeg.exe", "ffmpeg"], 5)
}

/// Filesystem-only installed check per item. Mirrors the validation each
/// installer performs; `list()` additionally overrides TADA/extra engines
/// with their authoritative `status()` checks.
fn item_installed(def: &ItemDef, root: &Path, disk_usage_bytes: u64, python_detected: Option<&str>) -> bool {
    match def.id {
        "qwen3-tts" => {
            venv_python_exists(&root.join("runtimes/qwen3-tts"))
                && has_model_weights(&root.join("models/qwen3-tts/1.7B-CustomVoice"))
        }
        "qwen3-tts-base-clone" => has_model_weights(&root.join("models/qwen3-tts-clone/1.7B-Base")),
        "qwen3-tts-voice-design" => {
            has_model_weights(&root.join("models/qwen3-tts-voice-design/1.7B-VoiceDesign"))
        }
        "qwen-clone-runtime" => {
            let runtime = root.join("runtimes/qwen3-tts-clone");
            venv_python_exists(&runtime)
                && runtime.join("runtime.json").is_file()
                && runtime.join("voice_runner.py").is_file()
        }
        "tada-3b-ml" => {
            let runtime = root.join("runtimes/tada-3b-ml");
            runtime.join("venv").is_dir()
                && runtime.join("voice_runner.py").is_file()
                && runtime.join("manifest.json").is_file()
                && has_model_weights(&root.join("models/tada-3b-ml"))
                && has_model_weights(&root.join("models/tada-codec/encoder"))
                && root.join("models/tada-tokenizer/tokenizer.json").is_file()
        }
        "kokoro-82m" => {
            let runtime = root.join("runtimes/kokoro-82m");
            let model = root.join("models/kokoro-82m");
            venv_python_exists(&runtime)
                && runtime.join("manifest.json").is_file()
                && model.join("kokoro-v1.0.onnx").is_file()
                && model.join("voices-v1.0.bin").is_file()
        }
        "chatterbox-pt-br" => {
            let runtime = root.join("runtimes/chatterbox-pt-br");
            let model = root.join("models/chatterbox-pt-br");
            let has_weights = fs::read_dir(&model).map(|entries| {
                entries.filter_map(std::result::Result::ok).any(|entry| {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    (name.ends_with(".safetensors") || name.ends_with(".pt"))
                        && entry.metadata().map(|m| m.len() > 1_000_000).unwrap_or(false)
                })
            }).unwrap_or(false);
            venv_python_exists(&runtime) && runtime.join("manifest.json").is_file() && has_weights
        }
        "piper-tts" => {
            venv_python_exists(&root.join("runtimes/piper-tts"))
                && find_file_named(&root.join("models/piper-tts"), &["en_US-mike-medium.onnx"], 2)
        }
        "faster-whisper" => {
            let runtime = root.join("runtimes/faster-whisper");
            venv_python_exists(&runtime)
                && venv_has_package(&runtime, "faster_whisper")
                && venv_has_package(&runtime, "av")
        }
        "whisper-models" => def.paths.iter().any(|path| find_file_named(path, &["model.bin"], 5)),
        "forced-alignment" => {
            let runtime = root.join("runtimes/forced-alignment");
            venv_python_exists(&runtime)
                && runtime.join("runner.py").is_file()
                && venv_has_package(&runtime, "whisperx")
        }
        // Caches and alignment models have no installer validation: any
        // content present counts as installed (so partial stays false).
        "align-models" | "cache-pip" | "cache-youtube" => disk_usage_bytes > 0,
        "ffmpeg" => ffmpeg_installed(root),
        "yt-dlp" => {
            let dir = root.join("tools/yt-dlp");
            dir.join("yt-dlp.exe").is_file() || dir.join("yt-dlp").is_file()
        }
        "python" => python_detected.is_some(),
        _ => false,
    }
}

/// Builds the catalog for explicit root/hub paths (testable).
fn build_catalog(root: &Path, hub: &Path, python_detected: Option<&str>) -> DependencyCatalog {
    let mut items: Vec<DependencyCatalogItem> = definitions(root, hub, python_detected)
        .iter()
        .map(|def| {
            let mut disk_usage_bytes: u64 = 0;
            let mut last_modified_at: Option<i64> = None;
            for path in &def.paths {
                let (bytes, modified) = measure_path(path);
                disk_usage_bytes = disk_usage_bytes.saturating_add(bytes);
                if let Some(secs) = modified {
                    last_modified_at =
                        Some(last_modified_at.map_or(secs, |prev: i64| prev.max(secs)));
                }
            }
            let installed = item_installed(def, root, disk_usage_bytes, python_detected);
            DependencyCatalogItem {
                id: def.id.to_owned(),
                name: def.name.to_owned(),
                description: def.description.to_owned(),
                category: def.category.to_owned(),
                installed,
                partial: !installed && disk_usage_bytes > 0,
                disk_usage_bytes,
                estimated_bytes: def.estimated_bytes,
                downloadable: def.downloadable,
                deletable: def.deletable,
                last_modified_at,
                note: def.note.clone(),
            }
        })
        .collect();
    items.sort_by(|a, b| {
        b.disk_usage_bytes
            .cmp(&a.disk_usage_bytes)
            .then_with(|| a.name.cmp(&b.name))
    });
    let total_bytes = items.iter().map(|item| item.disk_usage_bytes).sum();
    DependencyCatalog {
        root: root.to_string_lossy().into_owned(),
        total_bytes,
        free_bytes: free_bytes_for(root),
        items,
    }
}

/// Full catalog against the real Nova root and HF hub.
pub fn list() -> Result<DependencyCatalog> {
    let root = super::manager::root()?;
    let hub = super::manager::huggingface_hub_cache()?;
    let python = super::dependency_manager::detected_python_312();
    let mut catalog = build_catalog(&root, &hub, python.as_deref());

    // Authoritative installed checks where the engines already expose one.
    let overrides: Vec<(&str, bool)> = [
        super::tada::status().ok().map(|s| ("tada-3b-ml", s.installed)),
        super::extra_engines::status(super::extra_engines::KOKORO_ENGINE_ID)
            .ok()
            .map(|s| ("kokoro-82m", s.installed)),
        super::extra_engines::status(super::extra_engines::CHATTERBOX_ENGINE_ID)
            .ok()
            .map(|s| ("chatterbox-pt-br", s.installed)),
    ]
    .into_iter()
    .flatten()
    .collect();
    for (id, installed) in overrides {
        if let Some(item) = catalog.items.iter_mut().find(|item| item.id == id) {
            item.installed = installed;
            item.partial = !installed && item.disk_usage_bytes > 0;
        }
    }
    Ok(catalog)
}

/// One updated item after an install (same shape as catalog entries).
fn current_item(id: &str) -> Result<DependencyCatalogItem> {
    list()?
        .items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| anyhow::anyhow!("Dependência desconhecida: {id}"))
}

// ---------------------------------------------------------------------------
// Free disk space
// ---------------------------------------------------------------------------

fn nearest_existing_ancestor(path: &Path) -> PathBuf {
    let mut current = path.to_path_buf();
    loop {
        if current.exists() {
            return current;
        }
        if !current.pop() {
            return PathBuf::from(".");
        }
    }
}

#[cfg(windows)]
fn free_bytes_for(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let ancestor = nearest_existing_ancestor(path);
    let wide: Vec<u16> = ancestor
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_available: u64 = 0;
    let success = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if success != 0 {
        Some(free_available)
    } else {
        None
    }
}

#[cfg(not(windows))]
fn free_bytes_for(path: &Path) -> Option<u64> {
    let ancestor = nearest_existing_ancestor(path);
    let output = std::process::Command::new("df")
        .args(["-k", "-P"])
        .arg(&ancestor)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_df_available_kib(&String::from_utf8_lossy(&output.stdout))
        .map(|kib| kib.saturating_mul(1024))
}

/// Parses `df -k -P` output: the Available column is the token right
/// before the capacity percentage (filesystem/mount names may contain
/// spaces, so anchor on the `%` token).
#[cfg(not(windows))]
fn parse_df_available_kib(output: &str) -> Option<u64> {
    let line = output.lines().nth(1)?;
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let capacity_index = tokens.iter().position(|token| token.ends_with('%'))?;
    tokens.get(capacity_index.checked_sub(1)?)?.parse().ok()
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

/// Validates that `path` may be deleted as part of `def`. This is a second
/// line of defense: deletion only ever iterates the item's declared paths,
/// but every path is re-checked here before removal.
fn validate_deletable_path(root: &Path, hub: &Path, def: &ItemDef, path: &Path) -> Result<()> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        bail!("Caminho recusado por conter \"..\": {}", path.display());
    }
    if path == root || path == hub {
        bail!("Caminho recusado (raiz protegida): {}", path.display());
    }

    // Inside the shared HF hub: only the item's specific models--* dir,
    // directly under the hub. Never the hub itself or the HF token.
    if let Ok(relative) = path.strip_prefix(hub) {
        let mut components = relative.components();
        let only = match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None) => name.to_string_lossy().into_owned(),
            _ => bail!("Caminho recusado no cache Hugging Face: {}", path.display()),
        };
        if !only.starts_with("models--") || !def.hf_rule.matches(&only) {
            bail!(
                "Caminho recusado no cache Hugging Face (não pertence a {}): {}",
                def.id,
                path.display()
            );
        }
        return validate_canonical_within(hub, path);
    }

    let relative = path.strip_prefix(root).map_err(|_| {
        anyhow::anyhow!("Caminho fora da pasta do Nova recusado: {}", path.display())
    })?;
    let parts: Vec<String> = relative
        .components()
        .map(|c| match c {
            Component::Normal(name) => name.to_string_lossy().into_owned(),
            _ => String::new(),
        })
        .collect();
    let allowed = match parts.first().map(String::as_str) {
        // Pure resource trees owned by catalog items.
        Some("runtimes" | "models" | "tools" | "cache") => parts.len() >= 2,
        // The YouTube/media cache is exactly ROOT/media.
        Some("media") => def.id == "cache-youtube" && parts.len() == 1,
        // Only the FFmpeg manifest files inside registry/.
        Some("registry") => {
            def.id == "ffmpeg"
                && parts.len() == 2
                && matches!(
                    parts[1].as_str(),
                    "ffmpeg.json" | "ffmpeg.json.previous" | "ffmpeg.json.tmp"
                )
        }
        // voices/, audio-library/, applications/ and everything else in
        // registry/ are user data / mixed state: never deletable.
        _ => false,
    };
    if !allowed {
        bail!("Caminho protegido recusado: {}", path.display());
    }
    validate_canonical_within(root, path)
}

/// If the path exists, its canonical form must stay inside the canonical
/// base (guards against symlinked directories pointing outside).
fn validate_canonical_within(base: &Path, path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    let canonical_base = base
        .canonicalize()
        .with_context(|| format!("Não foi possível resolver {}", base.display()))?;
    let canonical_path = path
        .canonicalize()
        .with_context(|| format!("Não foi possível resolver {}", path.display()))?;
    if canonical_path == canonical_base || !canonical_path.starts_with(&canonical_base) {
        bail!("Caminho recusado (aponta para fora da área gerenciada): {}", path.display());
    }
    Ok(())
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(value)?)?;
    if path.exists() {
        fs::remove_file(path)?;
    }
    fs::rename(&temporary, path)?;
    Ok(())
}

/// Removes the item's keys from resolved-dependencies.json and state.json
/// (resources + per-application links) without deleting the files.
fn cleanup_registry_entries(root: &Path, keys: &[&str]) -> Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    let resolved_path = root.join("registry/resolved-dependencies.json");
    if resolved_path.is_file() {
        let mut resolved: Value = serde_json::from_slice(&fs::read(&resolved_path)?)
            .context("registry/resolved-dependencies.json contém JSON inválido")?;
        if let Some(entries) = resolved.as_object_mut() {
            let before = entries.len();
            for key in keys {
                entries.remove(*key);
            }
            if entries.len() != before {
                write_json_atomic(&resolved_path, &resolved)?;
            }
        }
    }
    let state_path = root.join("registry/state.json");
    if state_path.is_file() {
        let mut state: Value = serde_json::from_slice(&fs::read(&state_path)?)
            .context("registry/state.json contém JSON inválido")?;
        let mut changed = false;
        if let Some(resources) = state.get_mut("resources").and_then(Value::as_object_mut) {
            for key in keys {
                changed |= resources.remove(*key).is_some();
            }
        }
        if let Some(applications) = state.get_mut("applications").and_then(Value::as_object_mut) {
            for app in applications.values_mut() {
                if let Some(linked) = app.get_mut("resources").and_then(Value::as_array_mut) {
                    let before = linked.len();
                    linked.retain(|entry| {
                        entry.as_str().map(|id| !keys.contains(&id)).unwrap_or(true)
                    });
                    changed |= linked.len() != before;
                }
            }
        }
        if changed {
            write_json_atomic(&state_path, &state)?;
        }
    }
    Ok(())
}

/// Deletes one catalog item. `live` enables the real-engine uninstallers,
/// persistent-worker shutdown and queue reporting; tests pass `false` and
/// exercise the generic removal against temporary directories.
///
/// TADA / Kokoro / Chatterbox reuse their existing `uninstall()`, which
/// already reports progress and marks the tracked operation completed; in
/// that case this function does not mark completion a second time (it only
/// removes any remaining declared paths, e.g. the Chatterbox HF cache dir
/// the engine uninstaller leaves behind, plus registry cleanup). If that
/// extra cleanup fails, the error propagates and the caller records the
/// failure over the completed status.
fn delete_at(root: &Path, hub: &Path, id: &str, live: bool) -> Result<DeleteDependencyResult> {
    let def = definition(root, hub, id)
        .ok_or_else(|| anyhow::anyhow!("Dependência desconhecida: {id}"))?;
    if !def.deletable {
        bail!("\"{}\" não pode ser removido pelo Nova Generator.", def.name);
    }
    for path in &def.paths {
        validate_deletable_path(root, hub, &def, path)?;
    }
    let freed_bytes: u64 = def.paths.iter().map(|path| measure_path(path).0).sum();

    if live {
        // A persistent worker holds runtime/model files open on Windows.
        for path in &def.paths {
            super::voices::shutdown_persistent_workers_matching(&path.to_string_lossy());
        }
        let _ = super::dependency_queue::report_operation_log(&format!(
            "Removendo {}…",
            def.name
        ));
    }

    let mut already_completed = false;
    let mut remaining: Vec<PathBuf> = def.paths.clone();
    if live {
        match id {
            "tada-3b-ml" => {
                super::tada::uninstall()?;
                already_completed = true;
                remaining.clear();
            }
            "kokoro-82m" | "chatterbox-pt-br" => {
                super::extra_engines::uninstall(id)?;
                already_completed = true;
                // The engine uninstaller removes runtime+model; anything
                // else declared (Chatterbox HF cache) is removed below.
                remaining.retain(|path| path.exists());
            }
            _ => {}
        }
    }

    let mut failures: Vec<String> = Vec::new();
    for path in &remaining {
        if !path.exists() && fs::symlink_metadata(path).is_err() {
            continue;
        }
        let result = if path.is_dir() && !path.is_symlink() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        };
        if let Err(error) = result {
            failures.push(format!("{} ({error})", path.display()));
        }
    }

    // Registry cleanup is best-effort: the files are already gone, and a
    // stale/corrupt registry entry is recoverable on the next sync, so it
    // must not turn a successful removal into a reported failure.
    if let Err(error) = cleanup_registry_entries(root, def.registry_keys) {
        if live {
            let _ = super::dependency_queue::report_operation_log(&format!(
                "Aviso: não foi possível limpar as entradas de {} no registro ({error:#}). A próxima sincronização corrige isso.",
                def.name
            ));
        }
    }
    // Regenerate application configs so resolved dependencies drop the
    // removed item; tolerant because a stale config is recoverable on the
    // next synchronization.
    let _ = super::manager::refresh_application_configs(root);

    if !failures.is_empty() {
        bail!(
            "Não foi possível remover tudo de \"{}\". Restou: {}. Feche programas que possam estar usando esses arquivos e tente de novo.",
            def.name,
            failures.join("; ")
        );
    }
    if live && !already_completed {
        super::dependency_queue::mark_operation_completed(&format!(
            "{} removido. Perfis, projetos e demais dados foram preservados.",
            def.name
        ))?;
    }
    Ok(DeleteDependencyResult { freed_bytes })
}

/// Deletes a catalog item from the real Nova root / HF hub. The caller
/// (Tauri command) owns queue-idle checks and the tracked operation.
pub fn delete(id: &str) -> Result<DeleteDependencyResult> {
    let root = super::manager::root()?;
    let hub = super::manager::huggingface_hub_cache()?;
    delete_at(&root, &hub, id, true)
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

fn record_resolved(root: &Path, entries: &[(&str, PathBuf)]) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let resolved_path = root.join("registry/resolved-dependencies.json");
    let mut resolved: Value = if resolved_path.is_file() {
        serde_json::from_slice(&fs::read(&resolved_path)?)
            .context("registry/resolved-dependencies.json contém JSON inválido")?
    } else {
        Value::Object(Default::default())
    };
    if !resolved.is_object() {
        resolved = Value::Object(Default::default());
    }
    if let Some(object) = resolved.as_object_mut() {
        for (key, path) in entries {
            object.insert(
                (*key).to_owned(),
                Value::String(path.to_string_lossy().into_owned()),
            );
        }
    }
    write_json_atomic(&resolved_path, &resolved)?;
    let _ = super::manager::refresh_application_configs(root);
    Ok(())
}

/// Downloads the default Whisper model ("small") through the isolated
/// Faster-Whisper venv, into the shared HF hub — the same place
/// transcription looks for it.
fn download_whisper_small_model() -> Result<()> {
    let python = super::dependency_manager::ensure_faster_whisper_runtime()?;
    // ensure_faster_whisper_runtime marks the tracked operation completed;
    // reopen it so the queue keeps showing activity during the download.
    super::dependency_queue::begin_tracked_operation(
        "dependencies",
        "Baixar modelo Whisper \"small\"",
    )?;
    let _ = super::dependency_queue::report_operation_log(
        "Baixando o modelo Whisper \"small\" (pode ser retomado se interrompido)…",
    );
    let script = "from faster_whisper import WhisperModel; \
                  WhisperModel('small', device='cpu', compute_type='int8'); \
                  print('modelo pronto')";
    let mut command = std::process::Command::new(&python);
    command
        .args(["-c", script])
        .env("HF_HUB_DISABLE_PROGRESS_BARS", "1")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    super::manager::configure_huggingface_command(&mut command)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .context("Não foi possível iniciar o download do modelo Whisper")?;
    let stderr_reader = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let status = loop {
        if super::dependency_queue::cancel_requested() {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Operação cancelada pelo usuário.");
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    };
    let stderr = stderr_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    if !status.success() {
        let detail: String = stderr.chars().rev().take(2000).collect::<String>().chars().rev().collect();
        bail!(
            "O download do modelo Whisper \"small\" falhou (código {}). {}",
            status.code().unwrap_or(-1),
            detail.trim()
        );
    }
    Ok(())
}

/// Installs/downloads one catalog item and returns its updated entry.
/// The caller owns queue-idle checks and the tracked operation; some
/// installers (TADA, extra engines, Faster-Whisper runtime) mark the
/// operation completed themselves, the caller checks the queue status
/// before marking completion to avoid duplicate history entries.
pub fn install(app: &tauri::AppHandle, id: &str) -> Result<DependencyCatalogItem> {
    let root = super::manager::root()?;
    let name = dependency_name(id)
        .ok_or_else(|| anyhow::anyhow!("Dependência desconhecida: {id}"))?;
    if !is_downloadable(id) {
        bail!("\"{name}\" não tem download direto pelo catálogo.");
    }

    let mut resolved: Vec<(&str, PathBuf)> = Vec::new();
    match id {
        "qwen3-tts" | "qwen3-tts-base-clone" | "qwen3-tts-voice-design" | "piper-tts"
        | "forced-alignment" | "yt-dlp" => {
            let path = super::dependency_manager::ensure_dependency(&root, id)?;
            resolved.push((id, path));
        }
        "qwen-clone-runtime" => {
            // ensure_runtime also downloads the Base model, so the Base
            // resolved entry becomes valid too.
            let runtime = super::voices::ensure_runtime(&root)?;
            resolved.push(("qwen3-tts-base-clone", runtime));
        }
        "tada-3b-ml" => {
            super::tada::install()?;
        }
        "kokoro-82m" | "chatterbox-pt-br" => {
            super::extra_engines::install(id)?;
        }
        "faster-whisper" => {
            let python = super::dependency_manager::ensure_faster_whisper_runtime()?;
            resolved.push(("faster-whisper", python.clone()));
            resolved.push(("pyav", python));
        }
        "whisper-models" => {
            download_whisper_small_model()?;
            let directory = root.join("models/whisper");
            fs::create_dir_all(&directory)?;
            resolved.push(("whisper-models", directory));
        }
        "ffmpeg" => {
            let tools = crate::media_tools::ensure_media_tools(app)
                .map_err(|error| anyhow::anyhow!(error))?;
            resolved.push(("ffmpeg", tools.ffmpeg));
            resolved.push(("ffprobe", tools.ffprobe));
        }
        _ => bail!("\"{name}\" não tem download direto pelo catálogo."),
    }
    record_resolved(&root, &resolved)?;
    current_item(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write_file(path: &Path, bytes: usize) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = fs::File::create(path).unwrap();
        file.write_all(&vec![b'x'; bytes]).unwrap();
    }

    fn fake_layout() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("Resources");
        let hub = temp.path().join("hub");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&hub).unwrap();
        (temp, root, hub)
    }

    #[test]
    fn item_paths_form_a_partition_without_overlap() {
        let (_temp, root, hub) = fake_layout();
        // Dynamic HF items only appear when the dirs exist.
        fs::create_dir_all(hub.join("models--Systran--faster-whisper-small")).unwrap();
        fs::create_dir_all(hub.join("models--facebook--wav2vec2-large-xlsr-53-portuguese")).unwrap();

        let defs = definitions(&root, &hub, None);
        let mut all: Vec<(&str, &PathBuf)> = Vec::new();
        for def in &defs {
            for path in &def.paths {
                all.push((def.id, path));
            }
        }
        for (index, (id_a, path_a)) in all.iter().enumerate() {
            for (id_b, path_b) in all.iter().skip(index + 1) {
                assert!(
                    !path_a.starts_with(path_b) && !path_b.starts_with(path_a),
                    "paths overlap: {id_a} {} vs {id_b} {}",
                    path_a.display(),
                    path_b.display()
                );
            }
        }
        // User data is never owned by any item.
        for (_, path) in &all {
            let text = path.to_string_lossy();
            assert!(!text.contains("voices"), "protected path owned: {text}");
            assert!(!text.contains("audio-library"), "protected path owned: {text}");
            assert!(!text.contains("applications"), "protected path owned: {text}");
        }
    }

    #[test]
    fn validate_deletable_path_accepts_owned_and_rejects_protected() {
        let (_temp, root, hub) = fake_layout();
        let defs = definitions(&root, &hub, None);
        let get = |id: &str| defs.iter().find(|def| def.id == id).unwrap();

        assert!(validate_deletable_path(&root, &hub, get("piper-tts"), &root.join("runtimes/piper-tts")).is_ok());
        assert!(validate_deletable_path(&root, &hub, get("cache-youtube"), &root.join("media")).is_ok());
        assert!(validate_deletable_path(&root, &hub, get("ffmpeg"), &root.join("registry/ffmpeg.json")).is_ok());
        assert!(validate_deletable_path(
            &root,
            &hub,
            get("qwen3-tts"),
            &hub.join("models--Qwen--Qwen3-TTS-12Hz-1.7B-CustomVoice")
        )
        .is_ok());

        // Protected areas and escapes.
        for (id, path) in [
            ("piper-tts", root.clone()),
            ("piper-tts", root.join("voices")),
            ("piper-tts", root.join("voices/perfil-1")),
            ("piper-tts", root.join("audio-library")),
            ("piper-tts", root.join("applications/nova-generator")),
            ("ffmpeg", root.join("registry/state.json")),
            ("piper-tts", root.join("registry/resolved-dependencies.json")),
            ("piper-tts", root.join("media")),
            ("cache-youtube", root.join("media/subpasta")),
            ("qwen3-tts", hub.clone()),
            ("qwen3-tts", hub.join("models--Qwen--Qwen3-TTS-12Hz-1.7B-Base")),
            ("qwen3-tts", hub.parent().unwrap().join("token")),
            ("piper-tts", root.join("../outside")),
            ("piper-tts", PathBuf::from("/tmp/fora-do-nova")),
        ] {
            assert!(
                validate_deletable_path(&root, &hub, get(id), &path).is_err(),
                "should reject {id} {}",
                path.display()
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn validate_deletable_path_rejects_symlink_escape() {
        let (temp, root, hub) = fake_layout();
        let outside = temp.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(root.join("runtimes")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("runtimes/piper-tts")).unwrap();
        let defs = definitions(&root, &hub, None);
        let piper = defs.iter().find(|def| def.id == "piper-tts").unwrap();
        assert!(validate_deletable_path(&root, &hub, piper, &root.join("runtimes/piper-tts")).is_err());
    }

    #[test]
    fn catalog_measures_partial_and_sorts_by_size() {
        let (_temp, root, hub) = fake_layout();
        // Partial Qwen: model file only, no venv.
        write_file(&root.join("models/qwen3-tts/1.7B-CustomVoice/model.safetensors"), 5000);
        write_file(&root.join("cache/pip/pacote.whl"), 9000);
        write_file(&root.join("tools/yt-dlp/yt-dlp"), 100);

        let catalog = build_catalog(&root, &hub, Some("python3"));
        let item = |id: &str| catalog.items.iter().find(|item| item.id == id).unwrap();

        let qwen = item("qwen3-tts");
        assert!(!qwen.installed && qwen.partial);
        assert_eq!(qwen.disk_usage_bytes, 5000);
        assert!(qwen.last_modified_at.is_some());

        let cache = item("cache-pip");
        assert!(cache.installed && !cache.partial);
        assert_eq!(cache.disk_usage_bytes, 9000);

        assert!(item("yt-dlp").installed);
        assert!(item("python").installed);
        assert!(!item("python").deletable && !item("python").downloadable);
        assert_eq!(item("tada-3b-ml").disk_usage_bytes, 0);
        assert!(item("tada-3b-ml").last_modified_at.is_none());

        // Sorted by size desc and total is the plain sum (partition).
        assert_eq!(catalog.items[0].id, "cache-pip");
        let sum: u64 = catalog.items.iter().map(|item| item.disk_usage_bytes).sum();
        assert_eq!(catalog.total_bytes, sum);
        assert_eq!(catalog.total_bytes, 14100);
    }

    #[test]
    fn catalog_discovers_whisper_and_align_hf_models() {
        let (_temp, root, hub) = fake_layout();
        write_file(
            &hub.join("models--Systran--faster-whisper-small/snapshots/abc/model.bin"),
            4000,
        );
        write_file(
            &hub.join("models--facebook--wav2vec2-large-xlsr-53-portuguese/snapshots/abc/model.safetensors"),
            3000,
        );
        write_file(&root.join("models/forced-alignment/torch/hub/model.pt"), 2000);

        let catalog = build_catalog(&root, &hub, None);
        let item = |id: &str| catalog.items.iter().find(|item| item.id == id).unwrap();
        assert!(item("whisper-models").installed);
        assert_eq!(item("whisper-models").disk_usage_bytes, 4000);
        assert!(item("align-models").installed);
        assert_eq!(item("align-models").disk_usage_bytes, 5000);
        assert!(!item("align-models").downloadable);
    }

    #[test]
    fn delete_removes_only_item_paths_and_registry_entries() {
        let (_temp, root, hub) = fake_layout();
        write_file(&root.join("runtimes/piper-tts/venv/bin/python"), 100);
        write_file(&root.join("models/piper-tts/en_US-mike-medium.onnx"), 200);
        write_file(&root.join("voices/perfil-1/profile.json"), 50);
        write_file(&root.join("registry/resolved-dependencies.json"), 0);
        fs::write(
            root.join("registry/resolved-dependencies.json"),
            r#"{"piper-tts":"/x/runtimes/piper-tts","yt-dlp":"/x/tools/yt-dlp"}"#,
        )
        .unwrap();
        fs::write(
            root.join("registry/state.json"),
            r#"{"schema_version":1,"applications":{"nova-generator":{"name":"Nova","registered_at":1,"installation_path":"","resources":["piper-tts"]}},"resources":{"piper-tts":{"version":"1","install_path":"/x","installed_at":1,"files":{},"source":"test"}}}"#,
        )
        .unwrap();

        let result = delete_at(&root, &hub, "piper-tts", false).unwrap();
        assert_eq!(result.freed_bytes, 300);
        assert!(!root.join("runtimes/piper-tts").exists());
        assert!(!root.join("models/piper-tts").exists());
        // User data and registry files survive; only entries are cleaned.
        assert!(root.join("voices/perfil-1/profile.json").is_file());
        let resolved: Value = serde_json::from_slice(
            &fs::read(root.join("registry/resolved-dependencies.json")).unwrap(),
        )
        .unwrap();
        assert!(resolved.get("piper-tts").is_none());
        assert!(resolved.get("yt-dlp").is_some());
        let state: Value =
            serde_json::from_slice(&fs::read(root.join("registry/state.json")).unwrap()).unwrap();
        assert!(state.pointer("/resources/piper-tts").is_none());
        assert_eq!(
            state.pointer("/applications/nova-generator/resources").unwrap(),
            &serde_json::json!([])
        );
    }

    #[test]
    fn delete_ffmpeg_cleans_old_versions_and_manifest_only() {
        let (_temp, root, hub) = fake_layout();
        write_file(&root.join("tools/ffmpeg/versao-antiga/bin/ffmpeg.exe"), 100);
        write_file(&root.join("tools/ffmpeg/versao-nova/bin/ffmpeg.exe"), 100);
        write_file(&root.join("cache/ffmpeg-release-essentials.zip"), 500);
        write_file(&root.join("registry/ffmpeg.json"), 10);
        fs::write(root.join("registry/state.json"), r#"{"schema_version":1,"applications":{},"resources":{}}"#).unwrap();
        write_file(&root.join("cache/pip/pacote.whl"), 70);

        let result = delete_at(&root, &hub, "ffmpeg", false).unwrap();
        assert_eq!(result.freed_bytes, 710);
        assert!(!root.join("tools/ffmpeg").exists());
        assert!(!root.join("registry/ffmpeg.json").exists());
        assert!(root.join("registry/state.json").is_file());
        assert!(root.join("cache/pip/pacote.whl").is_file());
    }

    #[test]
    fn delete_whisper_models_keeps_other_hf_dirs() {
        let (_temp, root, hub) = fake_layout();
        write_file(&hub.join("models--Systran--faster-whisper-small/blobs/modelo"), 400);
        write_file(&hub.join("models--Qwen--Qwen3-TTS-12Hz-1.7B-Base/blobs/modelo"), 900);
        write_file(&hub.parent().unwrap().join("token"), 10);

        let result = delete_at(&root, &hub, "whisper-models", false).unwrap();
        assert_eq!(result.freed_bytes, 400);
        assert!(!hub.join("models--Systran--faster-whisper-small").exists());
        assert!(hub.join("models--Qwen--Qwen3-TTS-12Hz-1.7B-Base").exists());
        assert!(hub.parent().unwrap().join("token").is_file());
    }

    #[test]
    fn delete_rejects_python_and_unknown_ids() {
        let (_temp, root, hub) = fake_layout();
        assert!(delete_at(&root, &hub, "python", false).is_err());
        assert!(delete_at(&root, &hub, "nao-existe", false).is_err());
    }

    #[test]
    fn catalog_serializes_with_contract_field_names() {
        let (_temp, root, hub) = fake_layout();
        let catalog = build_catalog(&root, &hub, None);
        let value = serde_json::to_value(&catalog).unwrap();
        let mut keys: Vec<&str> = value.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["freeBytes", "items", "root", "totalBytes"]);
        let item = &value["items"][0];
        let mut item_keys: Vec<&str> =
            item.as_object().unwrap().keys().map(String::as_str).collect();
        item_keys.sort_unstable();
        assert_eq!(
            item_keys,
            [
                "category",
                "deletable",
                "description",
                "diskUsageBytes",
                "downloadable",
                "estimatedBytes",
                "id",
                "installed",
                "lastModifiedAt",
                "name",
                "note",
                "partial",
            ]
        );
        let ids: Vec<&str> = catalog.items.iter().map(|item| item.id.as_str()).collect();
        for expected in [
            "qwen3-tts", "qwen3-tts-base-clone", "qwen3-tts-voice-design",
            "qwen-clone-runtime", "tada-3b-ml", "kokoro-82m", "chatterbox-pt-br",
            "piper-tts", "faster-whisper", "whisper-models", "forced-alignment",
            "align-models", "ffmpeg", "yt-dlp", "cache-pip", "cache-youtube", "python",
        ] {
            assert!(ids.contains(&expected), "missing catalog id {expected}");
        }
        assert_eq!(ids.len(), 17);
    }

    #[cfg(not(windows))]
    #[test]
    fn parses_df_available_column() {
        let output = "Filesystem     1024-blocks    Used Available Capacity Mounted on\n\
                      /dev/sda1        100000000 40000000  60000000      40% /\n";
        assert_eq!(parse_df_available_kib(output), Some(60_000_000));
        assert_eq!(parse_df_available_kib("lixo"), None);
    }
}
