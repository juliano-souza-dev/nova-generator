//! Color grading de clipe visual/imagem sobreposta no export.
//!
//! Espelha `features/motion-graphics/color-grade.ts`
//! (`colorGradeToFfmpeg`): LUT (`haldclut`) → `colortemperature` → `eq`
//! (brilho/contraste/saturação/gama) → `hue` (matiz) → `vignette`, com o
//! alfa original restaurado no fim (a vinheta derruba o alfa; restaurar
//! sempre mantém máscara/glow da pilha de efeitos, aplicada depois).
//!
//! LUT 3D `.cube` importada pelo usuário: o arquivo é lido aqui, o cubo é
//! reamostrado (trilinear, respeitando `DOMAIN_MIN`/`DOMAIN_MAX`) para um
//! Hald CLUT 512×512 em rawvideo RGB24 (64 passos por canal, ordem
//! r→g→b em raster) gravado em arquivo temporário e adicionado como
//! entrada extra do FFmpeg; o grafo aplica com
//! `haldclut=interp=tetrahedral` (intensidade < 100 mistura com o
//! original via `blend`). O preview do editor não aplica a LUT — só os
//! demais ajustes (documentado em color-grade.ts e docs/ai-edit.md).

/// Passos por canal do Hald gerado (imagem 512×512 = 64³ amostras).
const HALD_STEPS: usize = 64;
pub(super) const HALD_SIZE: u32 = 512;
/// Teto de leitura do .cube (um 64³ típico tem ~8 MB de texto).
const MAX_CUBE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct ExportColorGrade {
    enabled: bool,
    brightness: f64,
    contrast: f64,
    saturation: f64,
    temperature: f64,
    hue: f64,
    gamma: f64,
    vignette: f64,
    preset: Option<String>,
    lut_path: Option<String>,
    lut_name: Option<String>,
    lut_intensity: f64,
}

impl Default for ExportColorGrade {
    fn default() -> Self {
        Self {
            enabled: true,
            brightness: 0.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            hue: 0.0,
            gamma: 1.0,
            vignette: 0.0,
            preset: None,
            lut_path: None,
            lut_name: None,
            lut_intensity: 100.0,
        }
    }
}

fn clamp(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

impl ExportColorGrade {
    /// Grade normalizado (clamps iguais aos de color-grade.ts). O payload
    /// já vem normalizado do frontend; isto é defesa em profundidade.
    fn normalized(&self) -> Self {
        let lut_path = self.lut_path.as_ref().and_then(|path| {
            let path = path.trim();
            if path.is_empty()
                || path.len() > 1024
                || path.chars().any(|ch| ch.is_control())
                || !path.to_lowercase().ends_with(".cube")
            {
                None
            } else {
                Some(path.to_string())
            }
        });
        Self {
            enabled: self.enabled,
            brightness: clamp(self.brightness, -100.0, 100.0, 0.0),
            contrast: clamp(self.contrast, -100.0, 100.0, 0.0),
            saturation: clamp(self.saturation, -100.0, 100.0, 0.0),
            temperature: clamp(self.temperature, -100.0, 100.0, 0.0),
            hue: clamp(self.hue, -180.0, 180.0, 0.0),
            gamma: clamp(self.gamma, 0.2, 3.0, 1.0),
            vignette: clamp(self.vignette, 0.0, 100.0, 0.0),
            preset: self.preset.clone(),
            lut_path,
            lut_name: self.lut_name.clone(),
            lut_intensity: clamp(self.lut_intensity, 0.0, 100.0, 100.0),
        }
    }

    fn is_neutral(&self) -> bool {
        self.brightness == 0.0
            && self.contrast == 0.0
            && self.saturation == 0.0
            && self.temperature == 0.0
            && self.hue == 0.0
            && self.gamma == 1.0
            && self.vignette == 0.0
            && self.lut_path.is_none()
    }

    /// Há grade para aplicar? (`enabled` vem sempre no payload
    /// normalizado; grade desligado mantém os parâmetros e não aplica.)
    pub(super) fn active(&self) -> bool {
        let grade = self.normalized();
        grade.enabled && !grade.is_neutral()
    }

    /// Caminho da LUT a preparar como entrada Hald, se ativa.
    pub(super) fn active_lut_path(&self) -> Option<String> {
        if !self.active() {
            return None;
        }
        let grade = self.normalized();
        if grade.lut_intensity > 0.0 {
            grade.lut_path
        } else {
            None
        }
    }
}

/// Filtros que o grade pode exigir (p/ ensure_ffmpeg_capabilities).
pub(super) fn required_color_grade_filters(
    grade: &ExportColorGrade,
) -> Vec<&'static str> {
    if !grade.active() {
        return Vec::new();
    }
    let grade = grade.normalized();
    let mut filters = vec!["split", "format", "alphaextract", "alphamerge"];
    if grade.active_lut_path().is_some() {
        filters.push("haldclut");
        if grade.lut_intensity < 100.0 {
            filters.push("blend");
        }
    }
    if grade.temperature != 0.0 {
        filters.push("colortemperature");
    }
    if grade.brightness != 0.0
        || grade.contrast != 0.0
        || grade.saturation != 0.0
        || grade.gamma != 1.0
    {
        filters.push("eq");
    }
    if grade.hue != 0.0 {
        filters.push("hue");
    }
    if grade.vignette > 0.0 {
        filters.push("vignette");
    }
    filters
}

fn num(value: f64) -> String {
    let rounded = (value * 1000.0).round() / 1000.0;
    if rounded == rounded.trunc() {
        format!("{}", rounded as i64)
    } else {
        format!("{rounded}")
    }
}

/// Aplica o grade sobre `input_label` e devolve o label de saída.
/// `lut_label` é a entrada Hald preparada (ex.: "7:v"), obrigatória
/// quando o grade tem LUT ativa. Espelha `colorGradeToFfmpeg`.
#[allow(clippy::too_many_arguments)]
pub(super) fn apply_color_grade(
    filter_parts: &mut Vec<String>,
    input_label: &str,
    grade: &ExportColorGrade,
    lut_label: Option<&str>,
    box_width: u32,
    box_height: u32,
    label_prefix: &str,
    counter: &mut usize,
) -> Result<String, String> {
    if !grade.active() {
        return Ok(input_label.to_string());
    }
    let grade = grade.normalized();
    if grade.active_lut_path().is_some() && lut_label.is_none() {
        return Err(
            "Color grading com LUT sem entrada Hald preparada (erro interno de exportação)."
                .into(),
        );
    }
    let mut label = |prefix: &str, counter: &mut usize| {
        *counter += 1;
        format!("{label_prefix}{prefix}{counter}")
    };

    let main = label("main", counter);
    let alpha_source = label("alphasrc", counter);
    filter_parts.push(format!("[{input_label}]split[{main}][{alpha_source}]"));
    let alpha = label("alpha", counter);
    filter_parts.push(format!("[{alpha_source}]format=rgba,alphaextract[{alpha}]"));

    let mut current = main;
    if let (Some(_), Some(lut_label)) = (grade.active_lut_path(), lut_label) {
        if grade.lut_intensity >= 100.0 {
            let next = label("lut", counter);
            filter_parts.push(format!(
                "[{current}][{lut_label}]haldclut=interp=tetrahedral[{next}]"
            ));
            current = next;
        } else {
            let base = label("lutbase", counter);
            let source = label("lutsrc", counter);
            filter_parts.push(format!("[{current}]split[{base}][{source}]"));
            let lut_out = label("lut", counter);
            filter_parts.push(format!(
                "[{source}][{lut_label}]haldclut=interp=tetrahedral[{lut_out}]"
            ));
            let mixed = label("lutmix", counter);
            // blend: all_opacity pesa o PRIMEIRO input (a LUT).
            filter_parts.push(format!(
                "[{lut_out}][{base}]blend=all_mode=normal:all_opacity={}[{mixed}]",
                num(grade.lut_intensity / 100.0)
            ));
            current = mixed;
        }
    }

    let mut chain: Vec<String> = Vec::new();
    if grade.temperature != 0.0 {
        let kelvin = (6500.0 - grade.temperature * 28.0).round() as i64;
        chain.push(format!(
            "colortemperature=temperature={kelvin}:mix=1:pl=0.5"
        ));
    }
    if grade.brightness != 0.0
        || grade.contrast != 0.0
        || grade.saturation != 0.0
        || grade.gamma != 1.0
    {
        chain.push(format!(
            "eq=brightness={}:contrast={}:saturation={}:gamma={}",
            num(grade.brightness / 200.0),
            num(1.0 + grade.contrast / 100.0),
            num(1.0 + grade.saturation / 100.0),
            num(grade.gamma),
        ));
    }
    if grade.hue != 0.0 {
        chain.push(format!("hue=h={}", num(grade.hue)));
    }
    if grade.vignette > 0.0 {
        let aspect = if box_width > 0 && box_height > 0 {
            format!(":aspect={}", num(box_width as f64 / box_height as f64))
        } else {
            String::new()
        };
        chain.push(format!(
            "vignette=angle={}{aspect}:dither=1",
            num(grade.vignette / 100.0 * 1.3)
        ));
    }
    if !chain.is_empty() {
        let next = label("graded", counter);
        filter_parts.push(format!(
            "[{current}]format=rgba,{}[{next}]",
            chain.join(",")
        ));
        current = next;
    }

    let output = label("out", counter);
    filter_parts.push(format!("[{current}][{alpha}]alphamerge[{output}]"));
    Ok(output)
}

/* --------------------------- .cube -> Hald --------------------------- */

struct CubeLut {
    size: usize,
    domain_min: [f64; 3],
    domain_max: [f64; 3],
    /// size³ amostras RGB, ordem r mais rápido, depois g, depois b.
    data: Vec<[f64; 3]>,
}

/// Parser mínimo de LUT 3D `.cube` (formato Adobe/Resolve): comentários
/// `#`, `TITLE`, `LUT_3D_SIZE`, `DOMAIN_MIN`/`DOMAIN_MAX` e size³ linhas
/// de 3 floats. LUT 1D não é suportada (erro claro, nada aplica).
fn parse_cube_lut(text: &str) -> Result<CubeLut, String> {
    let mut size: Option<usize> = None;
    let mut domain_min = [0.0; 3];
    let mut domain_max = [1.0; 3];
    let mut data: Vec<[f64; 3]> = Vec::new();
    for (index, raw_line) in text.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let head = parts.next().unwrap_or("");
        match head.to_uppercase().as_str() {
            "TITLE" => continue,
            "LUT_1D_SIZE" | "LUT_1D_INPUT_RANGE" => {
                return Err(
                    "A LUT é 1D; importe uma LUT 3D .cube (LUT_3D_SIZE).".into(),
                );
            }
            "LUT_3D_SIZE" => {
                let value: usize = parts
                    .next()
                    .and_then(|value| value.parse().ok())
                    .ok_or_else(|| {
                        format!("LUT .cube inválida: LUT_3D_SIZE na linha {}.", index + 1)
                    })?;
                if !(2..=128).contains(&value) {
                    return Err(format!(
                        "LUT .cube com LUT_3D_SIZE {value} fora do suportado (2–128)."
                    ));
                }
                size = Some(value);
            }
            "DOMAIN_MIN" | "DOMAIN_MAX" => {
                let values: Vec<f64> = parts
                    .filter_map(|value| value.parse::<f64>().ok())
                    .collect();
                if values.len() != 3 || values.iter().any(|value| !value.is_finite()) {
                    return Err(format!(
                        "LUT .cube inválida: {head} na linha {}.",
                        index + 1
                    ));
                }
                if head.eq_ignore_ascii_case("DOMAIN_MIN") {
                    domain_min = [values[0], values[1], values[2]];
                } else {
                    domain_max = [values[0], values[1], values[2]];
                }
            }
            "LUT_3D_INPUT_RANGE" => continue,
            _ => {
                let values: Vec<f64> = line
                    .split_whitespace()
                    .filter_map(|value| value.parse::<f64>().ok())
                    .collect();
                if values.len() != 3 || values.iter().any(|value| !value.is_finite()) {
                    return Err(format!(
                        "LUT .cube inválida na linha {}: esperado \"r g b\".",
                        index + 1
                    ));
                }
                data.push([values[0], values[1], values[2]]);
            }
        }
    }
    let size = size.ok_or("LUT .cube sem LUT_3D_SIZE (não é uma LUT 3D).")?;
    let expected = size * size * size;
    if data.len() != expected {
        return Err(format!(
            "LUT .cube incompleta: LUT_3D_SIZE {size} pede {expected} amostras, arquivo tem {}.",
            data.len()
        ));
    }
    Ok(CubeLut { size, domain_min, domain_max, data })
}

impl CubeLut {
    /// Amostra trilinear em coordenadas de entrada 0..1 por canal.
    fn sample(&self, input: [f64; 3]) -> [f64; 3] {
        let size = self.size;
        let mut coords = [0.0; 3];
        for channel in 0..3 {
            let span = self.domain_max[channel] - self.domain_min[channel];
            let normalized = if span.abs() > f64::EPSILON {
                (input[channel] - self.domain_min[channel]) / span
            } else {
                0.0
            };
            coords[channel] = normalized.clamp(0.0, 1.0) * (size - 1) as f64;
        }
        let base = [
            (coords[0].floor() as usize).min(size - 2),
            (coords[1].floor() as usize).min(size - 2),
            (coords[2].floor() as usize).min(size - 2),
        ];
        let frac = [
            coords[0] - base[0] as f64,
            coords[1] - base[1] as f64,
            coords[2] - base[2] as f64,
        ];
        let at = |r: usize, g: usize, b: usize| self.data[(b * size + g) * size + r];
        let mut out = [0.0; 3];
        for dr in 0..2 {
            for dg in 0..2 {
                for db in 0..2 {
                    let weight = (if dr == 1 { frac[0] } else { 1.0 - frac[0] })
                        * (if dg == 1 { frac[1] } else { 1.0 - frac[1] })
                        * (if db == 1 { frac[2] } else { 1.0 - frac[2] });
                    let sample = at(base[0] + dr, base[1] + dg, base[2] + db);
                    for channel in 0..3 {
                        out[channel] += sample[channel] * weight;
                    }
                }
            }
        }
        out
    }
}

/// Bytes rawvideo RGB24 do Hald 512×512 (r mais rápido, depois g, b).
fn hald_raw_bytes(cube: &CubeLut) -> Vec<u8> {
    let mut bytes = Vec::with_capacity((HALD_SIZE * HALD_SIZE * 3) as usize);
    for b in 0..HALD_STEPS {
        for g in 0..HALD_STEPS {
            for r in 0..HALD_STEPS {
                let sample = cube.sample([
                    r as f64 / (HALD_STEPS - 1) as f64,
                    g as f64 / (HALD_STEPS - 1) as f64,
                    b as f64 / (HALD_STEPS - 1) as f64,
                ]);
                for channel in sample {
                    bytes.push((channel.clamp(0.0, 1.0) * 255.0).round() as u8);
                }
            }
        }
    }
    bytes
}

/// Lê o `.cube` do caminho guardado na camada e grava o Hald temporário
/// que vira entrada extra do FFmpeg. Erro claro se o arquivo sumiu ou é
/// inválido (a exportação para, nada sai com cor errada em silêncio).
pub(super) fn prepare_hald_input(
    lut_path: &str,
) -> Result<std::path::PathBuf, String> {
    let path = std::path::Path::new(lut_path);
    let metadata = std::fs::metadata(path).map_err(|_| {
        format!(
            "A LUT \"{}\" não foi encontrada. Reimporte o arquivo .cube ou remova a LUT da camada.",
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| lut_path.to_string())
        )
    })?;
    if !metadata.is_file() || metadata.len() > MAX_CUBE_BYTES {
        return Err("Arquivo de LUT inválido ou grande demais (máx. 64 MB).".into());
    }
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("Não foi possível ler a LUT .cube: {error}"))?;
    let cube = parse_cube_lut(&text)?;
    let hald_path = std::env::temp_dir()
        .join(format!("framelab-hald-{}.raw", uuid::Uuid::new_v4()));
    std::fs::write(&hald_path, hald_raw_bytes(&cube))
        .map_err(|error| format!("Não foi possível preparar a LUT: {error}"))?;
    Ok(hald_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity_cube(size: usize) -> String {
        let mut text = format!("TITLE \"id\"\nLUT_3D_SIZE {size}\n");
        for b in 0..size {
            for g in 0..size {
                for r in 0..size {
                    text.push_str(&format!(
                        "{} {} {}\n",
                        r as f64 / (size - 1) as f64,
                        g as f64 / (size - 1) as f64,
                        b as f64 / (size - 1) as f64
                    ));
                }
            }
        }
        text
    }

    #[test]
    fn parses_cube_and_rejects_invalid() {
        let cube = parse_cube_lut(&identity_cube(4)).expect("identity cube");
        assert_eq!(cube.size, 4);
        assert_eq!(cube.data.len(), 64);
        let mid = cube.sample([0.5, 0.25, 1.0]);
        assert!((mid[0] - 0.5).abs() < 1e-9);
        assert!((mid[1] - 0.25).abs() < 1e-9);
        assert!((mid[2] - 1.0).abs() < 1e-9);

        assert!(parse_cube_lut("LUT_1D_SIZE 16\n0 0 0\n").is_err());
        assert!(parse_cube_lut("0 0 0\n1 1 1\n").is_err());
        assert!(parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n").is_err());
        assert!(parse_cube_lut("LUT_3D_SIZE 2\n0 0 x\n").is_err());

        // DOMAIN deslocado: entrada 0.5 cai no meio do domínio 0..1 após
        // remapear (0.5 - 0) / (2 - 0) = 0.25 do cubo identidade.
        let mut domain = identity_cube(2);
        domain = domain.replace(
            "LUT_3D_SIZE 2",
            "LUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2",
        );
        let cube = parse_cube_lut(&domain).expect("domain cube");
        let sample = cube.sample([1.0, 1.0, 1.0]);
        assert!((sample[0] - 0.5).abs() < 1e-9);
    }

    #[test]
    fn hald_bytes_are_identity_raster() {
        let cube = parse_cube_lut(&identity_cube(2)).expect("cube");
        let bytes = hald_raw_bytes(&cube);
        assert_eq!(bytes.len(), 512 * 512 * 3);
        // Primeiro pixel = preto, último = branco, pixel r=63 = vermelho.
        assert_eq!(&bytes[0..3], &[0, 0, 0]);
        assert_eq!(&bytes[bytes.len() - 3..], &[255, 255, 255]);
        assert_eq!(&bytes[63 * 3..63 * 3 + 3], &[255, 0, 0]);
        // Início da segunda fileira de g (índice 64) = verde mínimo.
        assert_eq!(&bytes[64 * 3..64 * 3 + 3], &[0, 4, 0]);
    }

    #[test]
    fn grade_graph_mirrors_typescript() {
        let grade: ExportColorGrade = serde_json::from_value(serde_json::json!({
            "enabled": true, "brightness": 10, "contrast": 20,
            "saturation": -100, "temperature": 50, "hue": 15,
            "gamma": 1.2, "vignette": 40, "lutIntensity": 100
        }))
        .expect("grade json");
        assert!(grade.active());
        let mut parts = Vec::new();
        let mut counter = 0;
        let out = apply_color_grade(
            &mut parts, "visualraw0", &grade, None, 1080, 1920, "clipgrade0", &mut counter,
        )
        .expect("apply");
        let graph = parts.join(";\n");
        assert!(graph.contains("split"), "{graph}");
        assert!(graph.contains("colortemperature=temperature=5100:mix=1:pl=0.5"), "{graph}");
        assert!(graph.contains("eq=brightness=0.05:contrast=1.2:saturation=0:gamma=1.2"), "{graph}");
        assert!(graph.contains("hue=h=15"), "{graph}");
        assert!(graph.contains("vignette=angle=0.52:aspect=0.563:dither=1"), "{graph}");
        assert!(graph.contains("alphamerge"), "{graph}");
        assert_eq!(out, format!("clipgrade0out{counter}"));

        // Neutro/desligado não gera grafo.
        let neutral: ExportColorGrade = serde_json::from_value(serde_json::json!({
            "enabled": true, "gamma": 1, "lutIntensity": 100
        }))
        .expect("neutral");
        assert!(!neutral.active());
        let disabled: ExportColorGrade = serde_json::from_value(serde_json::json!({
            "enabled": false, "contrast": 30, "gamma": 1, "lutIntensity": 100
        }))
        .expect("disabled");
        assert!(!disabled.active());

        // LUT sem entrada preparada é erro, nunca omissão silenciosa.
        let with_lut: ExportColorGrade = serde_json::from_value(serde_json::json!({
            "enabled": true, "gamma": 1, "lutPath": "C:/luts/cinema.cube",
            "lutIntensity": 80
        }))
        .expect("lut grade");
        assert_eq!(with_lut.active_lut_path().as_deref(), Some("C:/luts/cinema.cube"));
        let mut parts = Vec::new();
        let mut counter = 0;
        assert!(apply_color_grade(
            &mut parts, "in", &with_lut, None, 1080, 1920, "g", &mut counter,
        )
        .is_err());
        let out = apply_color_grade(
            &mut parts, "in", &with_lut, Some("7:v"), 1080, 1920, "g", &mut counter,
        )
        .expect("apply lut");
        let graph = parts.join(";\n");
        assert!(graph.contains("[7:v]haldclut=interp=tetrahedral"), "{graph}");
        assert!(graph.contains("blend=all_mode=normal:all_opacity=0.8"), "{graph}");
        assert!(!out.is_empty());
        assert!(required_color_grade_filters(&with_lut).contains(&"haldclut"));
    }

    #[test]
    fn ffmpeg_renders_grade_with_hald_lut_and_alpha() {
        // Cubo que troca R<->B; grafo completo (LUT 80% + temperatura +
        // eq + vinheta) sobre fonte com alfa 128: o alfa precisa sair
        // intacto e a cor precisa mudar. Pula sem ffmpeg no PATH.
        let mut cube_text = String::from("LUT_3D_SIZE 2\n");
        for b in 0..2 {
            for g in 0..2 {
                for r in 0..2 {
                    cube_text.push_str(&format!("{b} {g} {r}\n"));
                }
            }
        }
        let dir = std::env::temp_dir();
        let cube_path = dir.join(format!("framelab-test-{}.cube", uuid::Uuid::new_v4()));
        std::fs::write(&cube_path, &cube_text).expect("write cube");
        let hald_path = prepare_hald_input(&cube_path.to_string_lossy())
            .expect("prepare hald");
        let _ = std::fs::remove_file(&cube_path);

        let grade: ExportColorGrade = serde_json::from_value(serde_json::json!({
            "enabled": true, "brightness": 5, "contrast": 10,
            "saturation": 20, "temperature": 40, "hue": 0, "gamma": 1.1,
            "vignette": 50, "lutPath": "swap.cube", "lutIntensity": 80
        }))
        .expect("grade");
        let mut parts = vec![
            "color=c=0xff8000:s=64x64:r=30:d=0.2,format=rgba,colorchannelmixer=aa=0.5[src]"
                .to_string(),
        ];
        let mut counter = 0;
        let out = apply_color_grade(
            &mut parts, "src", &grade, Some("0:v"), 64, 64, "grade", &mut counter,
        )
        .expect("apply");
        parts.push(format!("[{out}]format=rgba[vout]"));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "512x512"])
            .arg("-i")
            .arg(&hald_path)
            .args(["-filter_complex"])
            .arg(parts.join(";\n"))
            .args([
                "-map", "[vout]", "-frames:v", "3", "-f", "rawvideo",
                "-pix_fmt", "rgba", "-",
            ])
            .output();
        let _ = std::fs::remove_file(&hald_path);
        let output = match result {
            Ok(output) => output,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => panic!("ffmpeg spawn failed: {error}"),
        };
        assert!(
            output.status.success(),
            "ffmpeg failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        // 3 frames 64x64 RGBA; centro do 1º frame: alfa ~128 preservado
        // mesmo com vinheta, e azul presente (LUT trocou R<->B).
        assert_eq!(output.stdout.len(), 3 * 64 * 64 * 4);
        let center = (32 * 64 + 32) * 4;
        let pixel = &output.stdout[center..center + 4];
        assert!((pixel[3] as i32 - 128).abs() <= 2, "alpha {pixel:?}");
        assert!(pixel[2] > 60, "blue from LUT swap {pixel:?}");
    }
}
