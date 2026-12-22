//! IA local do Nova — APOSENTADA (22/12/2026, decisão do Juliano).
//!
//! O Qwen3 4B em CPU era lento demais pro uso real: "muito lento se for
//! comparar o que usamos dela, a economia não se paga". A produção voltou
//! 100% pro Jokeborg direto (tradução/moments/roteiro sem rascunho local).
//!
//! Este módulo existe só pra LIMPEZA: informar quanto o modelo/motor
//! antigos ocupam em disco (~2,5 GB) e apagá-los quando o Juliano pedir
//! (painel em Configurações → IA local, ou op `local_ai_delete` com
//! confirm:true). Nada baixa, nada carrega, nenhum processo sobe.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Manager;

pub const MODEL_NAME: &str = "Qwen3-4B-Q4_K_M";
pub const MODEL_FILE: &str = "Qwen3-4B-Q4_K_M.gguf";
pub const MODEL_BYTES: u64 = 2_497_280_256;

#[derive(Debug, Clone, Serialize)]
pub struct LocalAiStatus {
    /// Sempre true: a IA local foi aposentada, só resta a limpeza.
    pub retired: bool,
    pub model_name: String,
    /// Tamanho esperado do modelo antigo (referência).
    pub model_bytes: u64,
    /// Bytes do arquivo do modelo ainda em disco (0 = já apagado).
    pub model_on_disk_bytes: u64,
    /// Bytes do motor llama.cpp antigo ainda em disco.
    pub runtime_on_disk_bytes: u64,
    /// Total liberável apagando (modelo + motor + parciais).
    pub total_on_disk_bytes: u64,
    pub installed: bool,
}

fn base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("local-ai"))
}

/// Soma recursiva dos arquivos de uma pasta (0 se não existir).
fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    total
}

pub fn status(app: &tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let dir = base_dir(app)?;
    let model_on_disk_bytes = std::fs::metadata(dir.join(MODEL_FILE))
        .map(|m| m.len())
        .unwrap_or(0);
    let total_on_disk_bytes = dir_size(&dir);
    Ok(LocalAiStatus {
        retired: true,
        model_name: MODEL_NAME.into(),
        model_bytes: MODEL_BYTES,
        model_on_disk_bytes,
        runtime_on_disk_bytes: total_on_disk_bytes.saturating_sub(model_on_disk_bytes),
        total_on_disk_bytes,
        installed: total_on_disk_bytes > 0,
    })
}

#[tauri::command]
pub fn local_ai_status(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    status(&app)
}

/// Apaga modelo + motor + parciais (libera ~2,5 GB). UI/op exigem
/// confirmação explícita. Idempotente: sem nada em disco, só confirma.
#[tauri::command]
pub fn local_ai_delete(app: tauri::AppHandle) -> Result<LocalAiStatus, String> {
    let dir = base_dir(&app)?;
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    status(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dir_size_sums_recursively_and_tolerates_missing() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("llama.cpp-b12223").join("bin");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(dir.path().join(MODEL_FILE), vec![0u8; 100]).unwrap();
        std::fs::write(nested.join("llama-server.exe"), vec![0u8; 23]).unwrap();
        assert_eq!(dir_size(dir.path()), 123);
        assert_eq!(dir_size(&dir.path().join("nope")), 0);
    }

    #[test]
    fn model_reference_is_the_retired_qwen() {
        assert_eq!(MODEL_BYTES, 2_497_280_256);
        assert!(MODEL_FILE.contains("Qwen3-4B"));
    }
}
