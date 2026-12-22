use std::{fs, path::{Path, PathBuf}};
use uuid::Uuid;

use crate::domain::models::{timestamp_millis, MediaAsset};

/// Teto do payload da timeline (JSON opaco do frontend).
pub const MAX_TIMELINE_BYTES: usize = 20 * 1024 * 1024;

#[derive(Clone)]
pub struct MediaStorage {
    projects_directory: PathBuf,
}

impl MediaStorage {
    pub fn new(app_data_directory: PathBuf) -> Self {
        Self { projects_directory: app_data_directory.join("projects") }
    }

    pub fn create_project_directory(&self, project_id: &str) -> Result<PathBuf, String> {
        validate_project_id(project_id)?;
        let directory = self.projects_directory.join(project_id);
        fs::create_dir_all(directory.join("media")).map_err(|error| error.to_string())?;
        Ok(directory)
    }

    /// Apaga a pasta do projeto (mídias + timeline.json) com segurança: o id
    /// precisa ser UUID (sem path traversal), o alvo precisa ser filho direto
    /// do diretório de projetos e um symlink é removido como link, nunca
    /// seguido até o destino.
    pub fn remove_project_directory(&self, project_id: &str) -> Result<(), String> {
        validate_project_id(project_id)?;
        let target = self.projects_directory.join(project_id);
        let metadata = match fs::symlink_metadata(&target) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("Não foi possível acessar a pasta do projeto: {error}")),
        };
        if metadata.file_type().is_symlink() {
            return fs::remove_file(&target)
                .map_err(|error| format!("Não foi possível remover o link da pasta do projeto: {error}"));
        }
        let canonical_parent = self.projects_directory.canonicalize()
            .map_err(|error| format!("Não foi possível acessar o diretório de projetos: {error}"))?;
        let canonical_target = target.canonicalize()
            .map_err(|error| format!("Não foi possível acessar a pasta do projeto: {error}"))?;
        if canonical_target.parent() != Some(canonical_parent.as_path()) {
            return Err("A pasta do projeto está fora do diretório de dados do aplicativo.".into());
        }
        fs::remove_dir_all(&canonical_target)
            .map_err(|error| format!("Não foi possível apagar os arquivos do projeto: {error}"))
    }

    fn timeline_path(&self, project_id: &str) -> Result<PathBuf, String> {
        validate_project_id(project_id)?;
        Ok(self.projects_directory.join(project_id).join("timeline.json"))
    }

    /// Timeline persistida do projeto (JSON opaco do frontend) em
    /// projects/<id>/timeline.json, junto às mídias. None = nunca salva.
    pub fn load_timeline(&self, project_id: &str) -> Result<Option<String>, String> {
        let path = self.timeline_path(project_id)?;
        if !path.is_file() {
            return Ok(None);
        }
        let size = fs::metadata(&path).map_err(|error| error.to_string())?.len();
        if size > MAX_TIMELINE_BYTES as u64 {
            return Err("A timeline salva excede o limite de 20 MB e não foi carregada.".into());
        }
        let payload = fs::read_to_string(&path)
            .map_err(|error| format!("Não foi possível ler a timeline salva: {error}"))?;
        if payload.trim().is_empty() {
            return Ok(None);
        }
        serde_json::from_str::<serde_json::Value>(&payload)
            .map_err(|error| format!("A timeline salva está corrompida (JSON inválido): {error}"))?;
        Ok(Some(payload))
    }

    pub fn save_timeline(&self, project_id: &str, payload: &str) -> Result<(), String> {
        if payload.len() > MAX_TIMELINE_BYTES {
            return Err("A timeline excede o limite de 20 MB e não foi salva.".into());
        }
        // Não grava payload corrompido por cima de uma timeline boa.
        serde_json::from_str::<serde_json::Value>(payload)
            .map_err(|error| format!("A timeline não é um JSON válido: {error}"))?;
        // Garante a pasta (projeto pode ter perdido o diretório) sem aceitar
        // id arbitrário: create_project_directory valida o UUID.
        self.create_project_directory(project_id)?;
        let path = self.timeline_path(project_id)?;
        crate::fsutil::atomic_write(&path, payload.as_bytes())
            .map_err(|error| format!("Não foi possível salvar a timeline: {error}"))
    }

    /// Pasta do projeto (projects/<id>/), onde vivem timeline.json, media/
    /// e os arquivos do modo "Editar como IA" (ai-edit.json /
    /// ai-edit-state.json). Cria a pasta se ela tiver sumido, sempre com o
    /// id validado como UUID (sem path traversal).
    pub fn project_directory(&self, project_id: &str) -> Result<PathBuf, String> {
        self.create_project_directory(project_id)
    }

    pub fn ai_edit_path(&self, project_id: &str) -> Result<PathBuf, String> {
        Ok(self.project_directory(project_id)?.join("ai-edit.json"))
    }

    pub fn ai_edit_state_path(&self, project_id: &str) -> Result<PathBuf, String> {
        Ok(self.project_directory(project_id)?.join("ai-edit-state.json"))
    }

    pub fn project_media_directory(&self, project_id: &str) -> Result<PathBuf, String> {
        validate_project_id(project_id)?;
        let directory = self.projects_directory.join(project_id);
        if !directory.is_dir() {
            return Err("A pasta deste projeto não foi encontrada.".into());
        }
        let media = directory.join("media");
        fs::create_dir_all(&media).map_err(|error| error.to_string())?;
        Ok(media)
    }

    pub fn copy_local_files(&self, project_id: &str, paths: &[String]) -> Result<(Vec<MediaAsset>, Vec<PathBuf>), String> {
        if paths.len() > 100 {
            return Err("Importe até 100 arquivos por vez.".into());
        }

        let media_directory = self.project_media_directory(project_id)?;
        let mut assets = Vec::with_capacity(paths.len());
        let mut copied = Vec::with_capacity(paths.len());

        for raw_path in paths {
            let result = self.copy_one(&media_directory, raw_path);
            match result {
                Ok((asset, destination)) => {
                    assets.push(asset);
                    copied.push(destination);
                }
                Err(error) => {
                    self.remove_files(&copied);
                    return Err(error);
                }
            }
        }
        Ok((assets, copied))
    }

    fn copy_one(&self, media_directory: &Path, raw_path: &str) -> Result<(MediaAsset, PathBuf), String> {
        let source = PathBuf::from(raw_path).canonicalize()
            .map_err(|error| format!("Não foi possível acessar o arquivo selecionado: {error}"))?;
        if !source.is_file() {
            return Err("Um dos itens selecionados não é um arquivo.".into());
        }

        let original_name = source.file_name().and_then(|value| value.to_str())
            .ok_or("Nome de arquivo inválido.")?.to_string();
        let extension = source.extension().and_then(|value| value.to_str()).unwrap_or("");
        let (kind, mime_type) = classify_extension(extension)
            .ok_or_else(|| format!("Formato não suportado: .{extension}"))?;

        let id = Uuid::new_v4().to_string();
        let extension = extension.to_ascii_lowercase();
        let filename = format!("{id}.{extension}");
        let destination = media_directory.join(&filename);
        // Mídia que já vive nos dados do app (ex.: vídeo baixado no
        // projeto de produção reusado no projeto TikTok) entra por
        // hardlink: mesmo arquivo, zero duplicação em disco e nenhum
        // download novo. Fora dos dados do app, ou se o link falhar
        // (outro volume/filesystem), cai para uma cópia única.
        let app_data = self.projects_directory.parent()
            .and_then(|parent| parent.canonicalize().ok());
        let linked = app_data.is_some_and(|root| source.starts_with(&root))
            && fs::hard_link(&source, &destination).is_ok();
        if !linked {
            fs::copy(&source, &destination)
                .map_err(|error| format!("Falha ao copiar {original_name}: {error}"))?;
        }
        let size_bytes = fs::metadata(&destination).map_err(|error| error.to_string())?.len();

        let asset = MediaAsset {
            id, name: original_name.clone(), original_name, kind: kind.into(),
            mime_type: mime_type.into(), size_bytes, relative_path: format!("media/{filename}"),
            source: "local".into(), source_url: None, duration_ms: None,
            width: None, height: None, created_at: timestamp_millis(),
        };
        Ok((asset, destination))
    }

    pub fn create_youtube_target(&self, project_id: &str) -> Result<(String, PathBuf, PathBuf), String> {
        let directory = self.project_media_directory(project_id)?;
        let id = Uuid::new_v4().to_string();
        let template = directory.join(format!("{id}.%(ext)s"));
        let final_path = directory.join(format!("{id}.mp4"));
        Ok((id, template, final_path))
    }

    pub fn remove_files(&self, paths: &[PathBuf]) {
        for path in paths {
            let _ = fs::remove_file(path);
        }
    }
}

fn validate_project_id(project_id: &str) -> Result<(), String> {
    Uuid::parse_str(project_id)
        .map(|_| ())
        .map_err(|_| "Identificador de projeto inválido.".into())
}

fn classify_extension(extension: &str) -> Option<(&'static str, &'static str)> {
    match extension.to_ascii_lowercase().as_str() {
        "mp4" => Some(("video", "video/mp4")),
        "mov" => Some(("video", "video/quicktime")),
        "m4v" => Some(("video", "video/x-m4v")),
        "mkv" => Some(("video", "video/x-matroska")),
        "webm" => Some(("video", "video/webm")),
        "avi" => Some(("video", "video/x-msvideo")),
        "mp3" => Some(("audio", "audio/mpeg")),
        "wav" => Some(("audio", "audio/wav")),
        "m4a" => Some(("audio", "audio/mp4")),
        "aac" => Some(("audio", "audio/aac")),
        "flac" => Some(("audio", "audio/flac")),
        "ogg" => Some(("audio", "audio/ogg")),
        "opus" => Some(("audio", "audio/opus")),
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "webp" => Some(("image", "image/webp")),
        "gif" => Some(("image", "image/gif")),
        "bmp" => Some(("image", "image/bmp")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn storage() -> (tempfile::TempDir, MediaStorage) {
        let directory = tempfile::tempdir().unwrap();
        let storage = MediaStorage::new(directory.path().to_path_buf());
        (directory, storage)
    }

    #[test]
    fn timeline_roundtrip_and_missing_is_none() {
        let (_directory, storage) = storage();
        let id = Uuid::new_v4().to_string();
        storage.create_project_directory(&id).unwrap();
        assert_eq!(storage.load_timeline(&id).unwrap(), None);
        storage.save_timeline(&id, r#"{"version":1,"clips":[]}"#).unwrap();
        assert_eq!(
            storage.load_timeline(&id).unwrap().as_deref(),
            Some(r#"{"version":1,"clips":[]}"#)
        );
    }

    #[test]
    fn timeline_rejects_invalid_json_and_traversal_ids() {
        let (_directory, storage) = storage();
        let id = Uuid::new_v4().to_string();
        storage.create_project_directory(&id).unwrap();
        assert!(storage.save_timeline(&id, "não é json").is_err());
        assert!(storage.save_timeline("../fora", "{}").is_err());
        assert!(storage.load_timeline("../../etc").is_err());
        assert!(storage.remove_project_directory("../fora").is_err());
    }

    #[test]
    fn remove_project_directory_deletes_only_the_project() {
        let (directory, storage) = storage();
        let id = Uuid::new_v4().to_string();
        let other = Uuid::new_v4().to_string();
        storage.create_project_directory(&id).unwrap();
        storage.create_project_directory(&other).unwrap();
        storage.save_timeline(&id, "{}").unwrap();
        storage.remove_project_directory(&id).unwrap();
        assert!(!directory.path().join("projects").join(&id).exists());
        assert!(directory.path().join("projects").join(&other).is_dir());
        // Remover de novo é no-op, não erro.
        storage.remove_project_directory(&id).unwrap();
    }
}
