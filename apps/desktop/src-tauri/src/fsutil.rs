use std::{fs, io::Write, path::Path};

/// Escrita atômica: grava em temporário único no mesmo diretório, sincroniza
/// e renomeia por cima do destino. Nunca apaga o original antes do rename —
/// se algo falhar no meio, o arquivo anterior continua intacto. O nome único
/// evita que salvamentos concorrentes disputem o mesmo temporário.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("Caminho de destino inválido.")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file_name = path.file_name().and_then(|v| v.to_str()).unwrap_or("arquivo");
    let temp = dir.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        let mut file = fs::File::create(&temp).map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        // fs::rename substitui o destino também no Windows (MoveFileEx com
        // MOVEFILE_REPLACE_EXISTING), sem janela sem arquivo.
        fs::rename(&temp, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
