//! Persistência de traduções e do resultado editorial.
//!
//! Não há tradução automática via provedor externo: no modo IA o agente
//! traduz a partir dos pedidos/pacote de tradução externa
//! (`translation_contract`), e o resultado volta por
//! `save_project_editorial_result` para revisão e aprovação humanas.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, fs, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCue { pub id: String, pub start_ms: u64, pub end_ms: u64, pub text: String }

fn project_asset_file(app: &AppHandle, project_id: &str, asset_id: &str, folder: &str) -> Result<PathBuf, String> {
    if asset_id.is_empty() || asset_id.len() > 64 || !asset_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Identificador de mídia inválido.".into());
    }
    let assets = crate::media::list_project_media(app.clone(), project_id.to_string())?;
    if !assets.iter().any(|asset| asset.id == asset_id) { return Err("Mídia não encontrada neste projeto.".into()); }
    let dir = crate::media::project_media_root(app, project_id)?.join(folder);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{asset_id}.json")))
}
fn translation_file(app: &AppHandle, project_id: &str, asset_id: &str) -> Result<PathBuf, String> {
    project_asset_file(app, project_id, asset_id, "translations")
}
fn editorial_file(app: &AppHandle, project_id: &str, asset_id: &str) -> Result<PathBuf, String> {
    project_asset_file(app, project_id, asset_id, "editorial")
}
fn atomic_write(path: &PathBuf, bytes: &[u8]) -> Result<(), String> {
    crate::fsutil::atomic_write(path, bytes)
}
fn source_hash(input: &Value) -> Result<String, String> { crate::translation_contract::input_hash(input) }
fn now_ms() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() }

fn validate_editorial_result(result: &Value, cues: &[crate::media::SubtitleCue], include_words: bool, include_units: bool) -> Result<Vec<Value>, String> {
    if result.get("contract").and_then(Value::as_str) != Some(crate::translation_contract::OUTPUT_CONTRACT) {
        return Err("O JSON não corresponde ao contrato editorial 1.3.".into());
    }
    if result.get("approval").and_then(Value::as_str) != Some("draft") {
        return Err("O resultado precisa permanecer como rascunho para revisão humana.".into());
    }
    if result.pointer("/predictions/word_translations").and_then(Value::as_bool) != Some(include_words)
        || result.pointer("/predictions/semantic_units").and_then(Value::as_bool) != Some(include_units) {
        return Err("As predições do JSON não correspondem às opções selecionadas para este contrato.".into());
    }
    let suggestions = result.get("suggestions").and_then(Value::as_array).ok_or("O JSON não contém a lista suggestions.")?;
    if suggestions.len() != cues.len() { return Err(format!("O resultado contém {} sugestões para {} trechos.", suggestions.len(), cues.len())); }

    let input = crate::translation_contract::build_editorial_input("", "", cues, include_words, include_units)?;
    let input_cues = input["cues"].as_array().ok_or("Não foi possível montar a entrada editorial.")?;
    let source_by_id = input_cues.iter().filter_map(|c| Some((c["cue_id"].as_str()?.to_string(), c))).collect::<HashMap<_, _>>();
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();

    for suggestion in suggestions {
        let cue_id = suggestion.get("cue_id").and_then(Value::as_str).ok_or("Uma sugestão não contém cue_id.")?;
        if !seen.insert(cue_id.to_string()) { return Err(format!("O cue_id '{cue_id}' está duplicado.")); }
        let source = source_by_id.get(cue_id).ok_or_else(|| format!("O cue_id '{cue_id}' não pertence à transcrição atual."))?;
        for field in ["approved_en", "approved_pt", "trailing", "notes"] {
            if suggestion.get(field).and_then(Value::as_str).is_none() { return Err(format!("A sugestão '{cue_id}' não contém '{field}'.")); }
        }
        if suggestion["approved_en"].as_str().unwrap_or("").trim().is_empty() {
            return Err(format!("A revisão em inglês de '{cue_id}' está vazia."));
        }
        if suggestion["approved_pt"].as_str().unwrap_or("").trim().is_empty() {
            return Err(format!("A tradução de '{cue_id}' está vazia."));
        }

        let expected_words = source["words"].as_array().cloned().unwrap_or_default();
        if include_words {
            let words = suggestion.get("word_translations").and_then(Value::as_array).ok_or_else(|| format!("A sugestão '{cue_id}' não contém word_translations."))?;
            if words.len() != expected_words.len() { return Err(format!("A quantidade de palavras traduzidas em '{cue_id}' não corresponde à transcrição.")); }
            let mut word_ids = HashSet::new();
            for (word, expected) in words.iter().zip(expected_words.iter()) {
                for field in ["word_id", "order", "surface", "start_ms", "end_ms"] {
                    if word.get(field) != expected.get(field) { return Err(format!("A palavra do trecho '{cue_id}' alterou '{field}'. IDs, ordem e tempos são imutáveis.")); }
                }
                // "leading" é só o espaço antes da palavra; o alinhamento pode
                // normalizá-lo (ex.: primeira palavra de um trecho dividido).
                // Aceita qualquer whitespace e normaliza ao persistir.
                let leading = word.get("leading").and_then(Value::as_str).unwrap_or("\0");
                if !leading.chars().all(char::is_whitespace) {
                    return Err(format!("A palavra do trecho '{cue_id}' alterou 'leading'. IDs, ordem e tempos são imutáveis."));
                }
                let id = word["word_id"].as_str().unwrap_or("");
                if id.is_empty() || !word_ids.insert(id.to_string()) || word["pt"].as_str().unwrap_or("").trim().is_empty() {
                    return Err(format!("Há tradução vazia ou ID duplicado em word_translations de '{cue_id}'."));
                }
            }
        }

        if include_units {
            let units = suggestion.get("semantic_units").and_then(Value::as_array).ok_or_else(|| format!("A sugestão '{cue_id}' não contém semantic_units."))?;
            let positions = expected_words.iter().enumerate().filter_map(|(i,w)| Some((w["word_id"].as_str()?.to_string(), i))).collect::<HashMap<_,_>>();
            let mut used = HashSet::new();
            let mut groups = HashSet::new();
            for unit in units {
                let group_id = unit["semantic_group_id"].as_str().unwrap_or("");
                let ids = unit["word_ids"].as_array().ok_or("Uma unidade semântica não contém word_ids.")?;
                if group_id.is_empty() || !groups.insert(group_id.to_string()) || ids.len() < 2 || unit["pt"].as_str().unwrap_or("").trim().is_empty() {
                    return Err(format!("Unidade semântica incompleta em '{cue_id}'."));
                }
                let word_items = suggestion.get("word_translations").and_then(Value::as_array).cloned().unwrap_or_default();
                let mut previous: Option<usize> = None;
                for (member_index, id) in ids.iter().enumerate() {
                    let id = id.as_str().ok_or("word_id inválido em unidade semântica.")?;
                    let pos = *positions.get(id).ok_or_else(|| format!("Unidade '{group_id}' referencia palavra inexistente."))?;
                    if !used.insert(id.to_string()) || previous.map(|p| pos != p + 1).unwrap_or(false) {
                        return Err(format!("Unidade '{group_id}' não é contígua ou sobrepõe outro grupo."));
                    }
                    let word = word_items.iter().find(|word| word["word_id"].as_str() == Some(id))
                        .ok_or_else(|| format!("A palavra '{id}' da unidade semântica não existe em word_translations."))?;
                    let expected_role = if member_index == 0 { "lead" } else { "member" };
                    if word["semantic_group_id"].as_str() != Some(group_id) || word["semantic_group_role"].as_str() != Some(expected_role) {
                        return Err(format!("A palavra '{id}' não respeita o papel '{expected_role}' do grupo '{group_id}'."));
                    }
                    if member_index == 0 {
                        if word["pt"].as_str() != unit["pt"].as_str() {
                            return Err(format!("A palavra líder do grupo '{group_id}' deve conter a tradução completa da unidade em pt."));
                        }
                    } else if word["pt_original"].as_str().unwrap_or("").trim().is_empty() {
                        return Err(format!("A palavra membro '{id}' precisa preservar sua tradução individual em pt_original."));
                    }
                    previous = Some(pos);
                }
            }
        }
        let mut suggestion = suggestion.clone();
        if include_words {
            if let Some(words) = suggestion.get_mut("word_translations").and_then(Value::as_array_mut) {
                for (word, expected) in words.iter_mut().zip(expected_words.iter()) {
                    if let (Some(word), Some(leading)) = (word.as_object_mut(), expected.get("leading")) {
                        word.insert("leading".into(), leading.clone());
                    }
                }
            }
        }
        normalized.push(suggestion);
    }
    if seen.len() != cues.len() { return Err("Há trechos sem sugestão editorial.".into()); }
    normalized.sort_by_key(|s| cues.iter().position(|c| s["cue_id"].as_str() == Some(c.id.as_str())).unwrap_or(usize::MAX));
    Ok(normalized)
}

fn persist_editorial_result(app: &AppHandle, project_id: &str, asset_id: &str, result: &Value, cues: &[crate::media::SubtitleCue], include_words: bool, include_units: bool) -> Result<(), String> {
    let suggestions = validate_editorial_result(result, cues, include_words, include_units)?;
    let input = crate::translation_contract::build_editorial_input(project_id, asset_id, cues, include_words, include_units)?;
    let hash = source_hash(&input)?;
    if result.get("source_hash").and_then(Value::as_str) != Some(hash.as_str()) {
        return Err("Este resultado pertence a outra versão da transcrição. Gere novamente o pacote ou a tradução.".into());
    }
    let path = editorial_file(app, project_id, asset_id)?;
    let previous = if path.exists() {
        fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).unwrap_or_else(|| json!({}))
    } else { json!({}) };
    let revision = previous.get("revision").and_then(Value::as_u64).unwrap_or(0) + 1;
    let mut audit = previous.get("audit").and_then(Value::as_array).cloned().unwrap_or_default();
    audit.push(json!({"revision":revision,"action":"save_draft","at_ms":now_ms()}));
    let stored = json!({
        "contract": crate::translation_contract::OUTPUT_CONTRACT,
        "approval": "draft",
        "revision": revision,
        "source_hash": hash,
        "predictions": {"word_translations": include_words, "semantic_units": include_units},
        "suggestions": suggestions,
        "audit": audit
    });
    atomic_write(&path, &serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?)
}

#[tauri::command]
pub fn load_project_translations(app: AppHandle, project_id: String, asset_id: String) -> Result<Vec<TranslationCue>, String> {
    let path = translation_file(&app, &project_id, &asset_id)?;
    if !path.exists() { return Ok(Vec::new()); }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() { return Ok(Vec::new()); }
    serde_json::from_str(&raw).map_err(|e| format!("Não foi possível ler as traduções salvas: {e}"))
}

#[tauri::command]
pub fn load_project_editorial_result(app: AppHandle, project_id: String, asset_id: String, cues: Vec<crate::media::SubtitleCue>) -> Result<Option<Value>, String> {
    let path = editorial_file(&app, &project_id, &asset_id)?;
    if !path.exists() { return Ok(None); }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let stored: Value = serde_json::from_str(&raw).map_err(|e| format!("Resultado editorial salvo inválido: {e}"))?;
    let include_words = stored.pointer("/predictions/word_translations").and_then(Value::as_bool).unwrap_or(false);
    let include_units = stored.pointer("/predictions/semantic_units").and_then(Value::as_bool).unwrap_or(false);
    let input = crate::translation_contract::build_editorial_input(&project_id, &asset_id, &cues, include_words, include_units)?;
    let current_hash = source_hash(&input)?;
    if stored.get("source_hash").and_then(Value::as_str) != Some(current_hash.as_str()) {
        return Ok(None);
    }
    Ok(Some(stored))
}

#[tauri::command]
pub fn save_project_editorial_result(app: AppHandle, project_id: String, asset_id: String, result: Value, cues: Vec<crate::media::SubtitleCue>, include_word_translations: bool, include_semantic_units: bool) -> Result<(), String> {
    persist_editorial_result(&app, &project_id, &asset_id, &result, &cues, include_word_translations, include_semantic_units)
}

#[tauri::command]
pub fn clear_project_editorial_result(app: AppHandle, project_id: String, asset_id: String) -> Result<(), String> {
    let path = editorial_file(&app, &project_id, &asset_id)?;
    if path.exists() { fs::remove_file(path).map_err(|e| format!("Não foi possível remover o rascunho editorial: {e}"))?; }
    Ok(())
}

#[tauri::command]
pub fn approve_project_editorial_result(app: AppHandle, project_id: String, asset_id: String, cues: Vec<crate::media::SubtitleCue>) -> Result<Value, String> {
    let path = editorial_file(&app, &project_id, &asset_id)?;
    if !path.exists() { return Err("Não há resultado editorial para aprovar.".into()); }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut stored: Value = serde_json::from_str(&raw).map_err(|e| format!("Rascunho editorial inválido: {e}"))?;
    if stored.get("approval").and_then(Value::as_str) != Some("draft") {
        return Err("Este resultado não está em estado de rascunho.".into());
    }
    let include_words = stored.pointer("/predictions/word_translations").and_then(Value::as_bool).unwrap_or(false);
    let include_units = stored.pointer("/predictions/semantic_units").and_then(Value::as_bool).unwrap_or(false);
    let input = crate::translation_contract::build_editorial_input(&project_id, &asset_id, &cues, include_words, include_units)?;
    let current_hash = source_hash(&input)?;
    if stored.get("source_hash").and_then(Value::as_str) != Some(current_hash.as_str()) {
        return Err("A transcrição mudou desde a geração. Gere novamente as predições antes de aprovar.".into());
    }
    let _ = validate_editorial_result(&stored, &cues, include_words, include_units)?;
    let revision = stored.get("revision").and_then(Value::as_u64).unwrap_or(0) + 1;
    let mut audit = stored.get("audit").and_then(Value::as_array).cloned().unwrap_or_default();
    audit.push(json!({"revision":revision,"action":"human_approved","at_ms":now_ms()}));
    stored["approval"] = json!("approved");
    stored["revision"] = json!(revision);
    stored["approved_at_ms"] = json!(now_ms());
    stored["audit"] = json!(audit);
    atomic_write(&path, &serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?)?;
    Ok(stored)
}

#[tauri::command]
pub fn save_project_translations(app: AppHandle, project_id: String, asset_id: String, translations: Vec<TranslationCue>) -> Result<(), String> {
    if translations.len() > 5000 { return Err("O projeto excede o limite de 5.000 traduções.".into()); }
    let path = translation_file(&app, &project_id, &asset_id)?;
    let mut previous_start = 0;
    for cue in &translations {
        if cue.id.is_empty() || cue.id.len() > 80 || cue.text.len() > 4000 || cue.end_ms <= cue.start_ms { return Err("Uma tradução contém dados inválidos.".into()); }
        if cue.start_ms < previous_start { return Err("As traduções precisam estar ordenadas pelo início.".into()); }
        previous_start = cue.start_ms;
    }
    atomic_write(&path, &serde_json::to_vec_pretty(&translations).map_err(|e| e.to_string())?)
}

