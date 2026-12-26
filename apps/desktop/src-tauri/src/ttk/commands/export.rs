mod backgrounds;
mod color_grade;
mod captions;
mod effects;
mod elements;
mod expressions;
mod keyframes;
mod parenting;
mod shapes;
pub mod ffmpeg;

use color_grade::{
    apply_color_grade, prepare_hald_input, required_color_grade_filters,
    ExportColorGrade, HALD_SIZE,
};
use captions::{
    ass_caption_script, caption_background_geometry, ffmpeg_escape_expression,
    ffmpeg_escape_filter_path, wrap_text_for_export,
};
use effects::{apply_effects, effective_stroke, effects_padding, has_chain_effects, required_effect_filters, EffectsContext, ExportEffect};
use elements::{motion_element_filters, resolve_element_font_file, ExportMotionElement};
use expressions::{expression_value, has_enabled_expression, ExportExpression};
use keyframes::{keyframe_expression, ExportKeyframes};
use parenting::{chain_has_rotation, parent_expressions, ExportParentNull};
use ffmpeg::{ensure_ffmpeg_capabilities, media_has_audio_stream};
pub use ffmpeg::check_ffmpeg;
pub(crate) use ffmpeg::resolve_ffmpeg_executable;

use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};
use crate::{infrastructure::sound_library::read_sound_manifest, state::AppState};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClip {
    id: String,
    asset_id: String,
    kind: String,
    source_start_ms: u64,
    source_end_ms: u64,
    timeline_start_ms: u64,
    volume: f64,
    muted: Option<bool>,
    #[serde(default)]
    transition_type: String,
    #[serde(default)]
    transition_ms: u64,
    /// Efeitos empilháveis (effects.ts/effects.rs); áudio ignora.
    #[serde(default)]
    effects: Vec<ExportEffect>,
    /// Color grading (color-grade.ts/color_grade.rs); áudio ignora.
    #[serde(default)]
    color_grade: Option<ExportColorGrade>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportCaptionWord {
    text: String,
    start_ms: u64,
    end_ms: u64,
    #[serde(default)]
    pt: String,
    #[serde(default)]
    pt_group: String,
    #[serde(default)]
    pt_group_role: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMotion {
    text: String,
    start_ms: u64,
    end_ms: u64,
    color: String,
    font_size: u32,
    x: f64,
    y: f64,
    #[serde(default)]
    font_family: String,
    #[serde(default)]
    font_weight: u32,
    #[serde(default)]
    text_align: String,
    #[serde(default)]
    preset: String,
    #[serde(default = "default_motion_entrance_duration")]
    entrance_duration_ms: u64,
    #[serde(default)]
    typewriter_duration_ms: u64,
    #[serde(default)]
    stagger_ms: Option<u64>,
    #[serde(default)]
    unit_duration_ms: Option<u64>,
    #[serde(default)]
    text_easing: String,
    #[serde(default)]
    rise_px: Option<f64>,
    #[serde(default)]
    exit_fade: bool,
    #[serde(default)]
    accent: String,
    #[serde(default)]
    is_caption: bool,
    #[serde(default)]
    caption_words: Vec<ExportCaptionWord>,
    #[serde(default)]
    caption_accent: String,
    #[serde(default)]
    caption_background_color: String,
    #[serde(default)]
    caption_background_opacity: f64,
    #[serde(default)]
    caption_width: f64,
    #[serde(default)]
    caption_padding_em: f64,
    #[serde(default)]
    lucide_icon_png: Option<String>,
    #[serde(default)]
    lucide_icon_anchor: String,
    #[serde(default)]
    lucide_icon_size: u32,
    #[serde(default)]
    lucide_icon_offset_x: f64,
    #[serde(default)]
    lucide_icon_offset_y: f64,
    /// Keyframes com easing (relativos ao início da camada).
    #[serde(default)]
    keyframes: ExportKeyframes,
    /// Efeitos empilháveis (effects.ts/effects.rs); legendas não têm.
    #[serde(default)]
    effects: Vec<ExportEffect>,
    /// Parenting (parenting.ts/parenting.rs): cadeia de nulos do pai.
    #[serde(default)]
    parent_chain: Vec<ExportParentNull>,
    /// Expressões (expressions.ts/expressions.rs); legendas não têm.
    #[serde(default)]
    expressions: Vec<ExportExpression>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportImageOverlay {
    #[serde(default)]
    id: String,
    asset_id:String, start_ms:u64, end_ms:u64, x:f64, y:f64, width:u32, height:u32,
    #[serde(default = "default_overlay_animation")]
    entrance_animation: String,
    #[serde(default = "default_overlay_animation_duration")]
    entrance_duration_ms: u64,
    /// Efeitos empilháveis (effects.ts/effects.rs).
    #[serde(default)]
    effects: Vec<ExportEffect>,
    /// Color grading (color-grade.ts/color_grade.rs).
    #[serde(default)]
    color_grade: Option<ExportColorGrade>,
    /// Parenting (parenting.ts/parenting.rs): cadeia de nulos do pai.
    #[serde(default)]
    parent_chain: Vec<ExportParentNull>,
}



/// Fecha a cadeia de drawtext de uma camada de texto. Sem rotação nem
/// efeitos devolve a cadeia como está (desenhada direto sobre `previous`).
/// Com efeitos empilháveis, a cadeia foi desenhada numa fonte transparente
/// 1080x1920: aplica a pilha (effects.rs; máscara % da caixa estimada do
/// texto) e sobrepõe em 0:0 na janela da camada. Com rotação de keyframe,
/// rotaciona a fonte (depois dos efeitos, como filter+transform do
/// preview) compensando o deslocamento da âncora em relação ao centro da
/// fonte — mesmo resultado do `rotate()` do preview.
#[allow(clippy::too_many_arguments)]
fn finish_text_chain(
    filter_parts: &mut Vec<String>,
    current: String,
    previous: &str,
    index: usize,
    start: f64,
    end: f64,
    rotation_deg: Option<String>,
    target_x_expr: &str,
    target_y_expr: &str,
    anchor_offset_x: f64,
    effects: &[ExportEffect],
    mask_box: (f64, f64, f64, f64),
) -> String {
    let mut required = Vec::new();
    let mut counter = 0usize;
    let ctx = EffectsContext {
        box_width: 1080,
        box_height: 1920,
        duration_seconds: (end - start).max(0.001),
        time_offset_seconds: start,
        mask_box,
        label_prefix: format!("textfx{index}"),
    };
    let current = apply_effects(filter_parts, &mut required, &current, effects, &ctx, &mut counter);
    let Some(rotation_deg) = rotation_deg else {
        if !has_chain_effects(effects) {
            return current;
        }
        let next = format!("text{index}");
        let enable = ffmpeg_escape_expression(&format!("gte(t,{start:.6})*lt(t,{end:.6})"));
        filter_parts.push(format!(
            "[{previous}][{current}]overlay=0:0:format=auto:eof_action=pass:shortest=0:enable='{enable}'[{next}]"
        ));
        return next;
    };
    let theta = format!("({rotation_deg})*PI/180");
    let rotated = format!("textrot{index}");
    let angle = ffmpeg_escape_expression(&theta);
    filter_parts.push(format!(
        "[{current}]format=rgba,rotate=a='{angle}':ow='ceil(sqrt(iw*iw+ih*ih))':oh='ceil(sqrt(iw*iw+ih*ih))':c=0x00000000[{rotated}]"
    ));
    let next = format!("text{index}");
    let x_expr = ffmpeg_escape_expression(&format!(
        "({target_x_expr})-overlay_w/2-({anchor_offset_x:.1})*cos({theta})"
    ));
    let y_expr = ffmpeg_escape_expression(&format!(
        "({target_y_expr})-overlay_h/2-({anchor_offset_x:.1})*sin({theta})"
    ));
    let enable = ffmpeg_escape_expression(&format!("gte(t,{start:.6})*lt(t,{end:.6})"));
    filter_parts.push(format!(
        "[{previous}][{rotated}]overlay=x='{x_expr}':y='{y_expr}':format=auto:eof_action=pass:shortest=0:enable='{enable}'[{next}]"
    ));
    next
}

/// Animador de texto (words/letters/words-slide): espelha
/// textAnimatorUnits() em features/motion-graphics/model.ts — mesmos
/// tempos, easings e deslocamentos, uma drawtext por unidade.
fn animator_units(text: &str, by_letter: bool) -> Vec<Vec<(String, bool)>> {
    // Segmentos *destaque*, depois linhas -> unidades (texto, accent).
    let mut segments: Vec<(String, bool)> = Vec::new();
    let mut rest = text;
    loop {
        match rest.find('*') {
            None => { if !rest.is_empty() { segments.push((rest.to_string(), false)); } break; }
            Some(open) => {
                match rest[open + 1..].find('*') {
                    None => { segments.push((rest.to_string(), false)); break; }
                    Some(rel) => {
                        let close = open + 1 + rel;
                        if open > 0 { segments.push((rest[..open].to_string(), false)); }
                        if close > open + 1 { segments.push((rest[open + 1..close].to_string(), true)); }
                        rest = &rest[close + 1..];
                        if rest.is_empty() { break; }
                    }
                }
            }
        }
    }
    let mut lines: Vec<Vec<(String, bool)>> = vec![Vec::new()];
    for (segment, accent) in segments {
        for part in segment.split_inclusive('\n') {
            let (chunk, newline) = match part.strip_suffix('\n') {
                Some(stripped) => (stripped, true),
                None => (part, false),
            };
            if by_letter {
                for ch in chunk.chars() {
                    lines.last_mut().unwrap().push((ch.to_string(), accent));
                }
            } else {
                // Palavras e espaços como unidades separadas (espaço só ocupa largura).
                let mut current = String::new();
                let mut current_space: Option<bool> = None;
                for ch in chunk.chars() {
                    let is_space = ch.is_whitespace();
                    if current_space == Some(is_space) || current.is_empty() {
                        current.push(ch); current_space = Some(is_space);
                    } else {
                        lines.last_mut().unwrap().push((std::mem::take(&mut current), accent));
                        current.push(ch); current_space = Some(is_space);
                    }
                }
                if !current.is_empty() { lines.last_mut().unwrap().push((current, accent)); }
            }
            if newline { lines.push(Vec::new()); }
        }
    }
    lines
}


/// Desenha linhas de segmentos (texto, accent) — *destaque* nos presets
/// não-animadores (pop/slide/zoom/impact/composition/typewriter), que
/// antes vazavam os asteriscos crus no export (WHILE, 21/12/2026).
#[allow(clippy::too_many_arguments)]
fn draw_accent_lines(
    filter_parts: &mut Vec<String>,
    chain_start: &str,
    label_prefix: &str,
    lines: &[Vec<(String, bool)>],
    font_file: &str,
    color: &str,
    accent_color: &str,
    font_size: f64,
    scale_expr: &str,
    alpha_expr: &str,
    stroke_part: &str,
    anchor_x: f64,
    y_base_expr: &str,
    text_align: &str,
    slide_factor_expr: &str,
    dx_expr: &str,
    enable_expr: &str,
    temp_files: &mut Vec<PathBuf>,
) -> Result<String, String> {
    let line_height = font_size * 1.25;
    let total_height = line_height * lines.len().max(1) as f64;
    let mut current = chain_start.to_string();
    let mut seq = 0usize;
    for (line_index, line) in lines.iter().enumerate() {
        let line_width: f64 = line.iter().map(|(t, _)| animator_text_width(t, font_size)).sum();
        let line_start = match text_align {
            "left" => anchor_x,
            "right" => anchor_x - line_width,
            _ => anchor_x - line_width / 2.0,
        };
        let mut offset = 0.0;
        for (seg_text, seg_accent) in line {
            let seg_width = animator_text_width(seg_text, font_size);
            if !seg_text.trim().is_empty() {
                let text_file = write_motion_text_file(seg_text, temp_files)?;
                let seg_color = if *seg_accent { accent_color } else { color };
                // x escala com a fonte (pop/zoom/impact) ao redor da âncora;
                // slide desloca a linha inteira por line_width*(1-eased).
                let x_expr = ffmpeg_escape_expression(&format!(
                    "{anchor_x:.2}+({:.2})*({scale_expr})+{line_width:.2}*({slide_factor_expr})+({dx_expr})",
                    line_start + offset - anchor_x
                ));
                let y_expr = ffmpeg_escape_expression(&format!(
                    "({y_base_expr})+({:.2})*({scale_expr})",
                    -total_height / 2.0 + line_index as f64 * line_height
                ));
                let next = format!("{label_prefix}_{seq}");
                seq += 1;
                filter_parts.push(format!("[{current}]drawtext=fontfile='{font_file}':textfile='{text_file}':expansion=none:fontcolor={seg_color}:fontsize='max(1\\,{font_size:.1}*({scale_expr}))'{stroke_part}:alpha='{alpha_expr}':x='{x_expr}':y='{y_expr}':enable='{enable_expr}'[{next}]"));
                current = next;
            }
            offset += seg_width;
        }
    }
    Ok(current)
}

fn animator_char_width(ch: char, font_size: f64) -> f64 {
    let factor = match ch {
        ' ' => 0.32,
        'i' | 'l' | 'j' | 'I' | '|' | '.' | ',' | ':' | ';' | '!' | '\'' => 0.30,
        'm' | 'w' | 'M' | 'W' => 0.92,
        c if c.is_uppercase() => 0.72,
        c if c.is_ascii_digit() => 0.58,
        _ => 0.58,
    };
    factor * font_size
}

fn animator_text_width(text: &str, font_size: f64) -> f64 {
    text.chars().map(|ch| animator_char_width(ch, font_size)).sum()
}

fn default_motion_entrance_duration() -> u64 { 700 }

fn write_motion_text_file(value: &str, temp_files: &mut Vec<PathBuf>) -> Result<String, String> {
    let path = std::env::temp_dir()
        .join(format!("framelab-motion-text-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, value.as_bytes())
        .map_err(|error| format!("Não foi possível preparar o texto para exportação: {error}"))?;
    temp_files.push(path.clone());
    Ok(ffmpeg_escape_filter_path(&path))
}

fn default_overlay_animation() -> String { "none".into() }
fn default_overlay_animation_duration() -> u64 { 600 }

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSoundEffect {
    sound_id: String,
    timeline_start_ms: u64,
    volume: f64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    project_id: String,
    destination: String,
    clips: Vec<ExportClip>,
    motion: Vec<ExportMotion>,
    #[serde(default)]
    image_overlays: Vec<ExportImageOverlay>,
    #[serde(default)]
    sound_effects: Vec<ExportSoundEffect>,
    #[serde(default)]
    motion_elements: Vec<ExportMotionElement>,
}

#[derive(Clone, serde::Serialize)]
struct ExportProgress {
    percent: f64,
}

#[tauri::command]
pub async fn export_timeline(
    app: AppHandle,
    request: ExportRequest,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let assets = state.media.list(&request.project_id)?;
    let storage = state.media_storage.clone();
    let sound_directory = state.sound_library_directory.clone();

    let runtime_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use std::{io::{BufRead, BufReader, Read}, path::PathBuf, process::Stdio, thread};

        if request.clips.is_empty() && request.motion.is_empty() && request.motion_elements.is_empty() {
            return Err("Adicione narração, mídia ou textos à timeline antes de exportar.".to_string());
        }
        let destination = PathBuf::from(&request.destination);
        if destination.extension().and_then(|value| value.to_str()).map(|value| !value.eq_ignore_ascii_case("mp4")).unwrap_or(true) {
            return Err("O arquivo de destino precisa ter a extensão .mp4.".into());
        }
        let mut args: Vec<String> = vec!["-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into()];
        let mut filter_parts: Vec<String> = Vec::new();
        let mut visual_inputs: Vec<(usize, &ExportClip)> = Vec::new();
        let mut audio_inputs: Vec<(usize, &ExportClip)> = Vec::new();
        let mut sound_inputs: Vec<(usize, &ExportSoundEffect)> = Vec::new();
        let mut overlay_inputs: Vec<(usize, &ExportImageOverlay)> = Vec::new();
        let mut icon_temp_files: Vec<PathBuf> = Vec::new();
        let mut lut_temp_files: Vec<PathBuf> = Vec::new();
        // Entrada Hald CLUT por camada com LUT ativa ("clip:<id>" /
        // "overlay:<id>" -> índice de entrada do FFmpeg).
        let mut lut_input_by_owner: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        let mut text_temp_files: Vec<PathBuf> = Vec::new();
        let mut icon_inputs: Vec<(usize, usize, &ExportMotion)> = Vec::new();
        let mut total_ms = 0u64;

        // Canonicalized once; previously repeated for every clip/overlay.
        let project_dir = if request.clips.is_empty() && request.image_overlays.is_empty() {
            None
        } else {
            let media_dir = storage.project_media_directory(&request.project_id)?;
            Some(media_dir.parent().ok_or("Diretório do projeto inválido.")?
                .canonicalize().map_err(|error| error.to_string())?)
        };
        let project_dir = project_dir.as_ref();

        for clip in &request.clips {
            if clip.source_end_ms <= clip.source_start_ms {
                continue;
            }
            let asset = assets.iter().find(|asset| asset.id == clip.asset_id)
                .ok_or_else(|| format!("A mídia do clipe {} não está mais na biblioteca.", clip.id))?;
            let relative = PathBuf::from(&asset.relative_path);
            if relative.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
                return Err("Caminho de mídia inválido durante a exportação.".into());
            }
            let project_dir = project_dir.ok_or("Diretório do projeto inválido.")?;
            let file_path = project_dir.join(relative).canonicalize().map_err(|error| format!("Arquivo de mídia não encontrado: {error}"))?;
            if !file_path.starts_with(&project_dir) || !file_path.is_file() {
                return Err("Um arquivo da timeline não pertence a este projeto.".into());
            }
            let duration_ms = clip.source_end_ms - clip.source_start_ms;
            total_ms = total_ms.max(clip.timeline_start_ms + duration_ms);
            if clip.kind == "image" {
                args.extend(["-loop".into(), "1".into(), "-framerate".into(), "30".into(), "-t".into(), format!("{:.3}", duration_ms as f64 / 1000.0), "-i".into(), file_path.to_string_lossy().into_owned()]);
            } else {
                args.extend(["-ss".into(), format!("{:.3}", clip.source_start_ms as f64 / 1000.0), "-t".into(), format!("{:.3}", duration_ms as f64 / 1000.0), "-i".into(), file_path.to_string_lossy().into_owned()]);
            }
            let input_index = visual_inputs.len() + audio_inputs.len();
            if clip.kind == "audio" {
                audio_inputs.push((input_index, clip));
            } else {
                visual_inputs.push((input_index, clip));
            }
        }

        // Sem vídeo/imagem (micro-aula só com narração + textos/legendas):
        // o fundo sólido 1080x1920 já é a base do grafo, então exporta igual.
        let (ffmpeg_path, _) = resolve_ffmpeg_executable(&runtime_app)?;
        let mut video_audio_inputs: Vec<(usize, &ExportClip)> = Vec::new();
        for (input_index, clip) in &visual_inputs {
            if clip.kind != "video" || clip.muted.unwrap_or(false) {
                continue;
            }
            let asset = assets.iter().find(|asset| asset.id == clip.asset_id)
                .ok_or_else(|| format!("A mídia do clipe {} não está mais na biblioteca.", clip.id))?;
            let relative = PathBuf::from(&asset.relative_path);
            let project_dir = project_dir.ok_or("Diretório do projeto inválido.")?;
            let media_path = project_dir.join(relative).canonicalize()
                .map_err(|error| format!("Arquivo de vídeo não encontrado: {error}"))?;
            if media_has_audio_stream(&runtime_app, &ffmpeg_path, &media_path)? {
                video_audio_inputs.push((*input_index, *clip));
            }
        }
        let registered_sounds = read_sound_manifest(&sound_directory)?;
        for sound in &request.sound_effects {
            let registered = registered_sounds.iter().find(|item| item.id == sound.sound_id)
                .ok_or_else(|| format!("O efeito sonoro {} não está mais na biblioteca global.", sound.sound_id))?;
            let path = sound_directory.join(&registered.file_name).canonicalize()
                .map_err(|error| format!("Arquivo de efeito sonoro não encontrado: {error}"))?;
            let canonical_directory = sound_directory.canonicalize().map_err(|error| error.to_string())?;
            if !path.starts_with(&canonical_directory) || !path.is_file() {
                return Err("Caminho de efeito sonoro inválido.".into());
            }
            let input_index = visual_inputs.len() + audio_inputs.len() + sound_inputs.len();
            args.extend(["-i".into(), path.to_string_lossy().into_owned()]);
            sound_inputs.push((input_index, sound));
        }

        for overlay in &request.image_overlays {
            if overlay.end_ms <= overlay.start_ms { continue; }
            let asset=assets.iter().find(|asset|asset.id==overlay.asset_id).ok_or_else(||format!("Imagem sobreposta {} não encontrada na biblioteca.",overlay.asset_id))?;
            if asset.kind!="image" { return Err("A camada sobreposta precisa ser uma imagem.".into()); }
            let relative=PathBuf::from(&asset.relative_path);
            if relative.components().any(|part|!matches!(part,std::path::Component::Normal(_))){return Err("Caminho de imagem sobreposta inválido.".into());}
            let project_dir=project_dir.ok_or("Diretório do projeto inválido.")?;
            let file_path=project_dir.join(relative).canonicalize().map_err(|error|format!("Imagem sobreposta não encontrada: {error}"))?;
            if !file_path.starts_with(&project_dir)||!file_path.is_file(){return Err("A imagem sobreposta não pertence a este projeto.".into());}
            let duration=(overlay.end_ms-overlay.start_ms) as f64/1000.0;
            args.extend(["-loop".into(),"1".into(),"-framerate".into(),"30".into(),"-t".into(),format!("{duration:.3}"),"-i".into(),file_path.to_string_lossy().into_owned()]);
            let input_index=visual_inputs.len()+audio_inputs.len()+sound_inputs.len()+overlay_inputs.len();
            overlay_inputs.push((input_index,overlay));
            total_ms=total_ms.max(overlay.end_ms);
        }

        for (motion_index, item) in request.motion.iter().enumerate() {
            let Some(data_url) = item.lucide_icon_png.as_deref() else { continue; };
            let encoded = data_url.strip_prefix("data:image/png;base64,")
                .ok_or("Imagem Lucide inválida: esperado PNG em base64.")?;
            use base64::Engine as _;
            let bytes = base64::engine::general_purpose::STANDARD.decode(encoded)
                .map_err(|_| "Não foi possível decodificar a imagem do ícone Lucide.")?;
            if bytes.len() > 2 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err("Imagem Lucide inválida ou maior que 2 MB.".into());
            }
            let icon_path = std::env::temp_dir().join(format!("framelab-icon-{}.png", uuid::Uuid::new_v4()));
            std::fs::write(&icon_path, &bytes).map_err(|error| format!("Não foi possível preparar o ícone: {error}"))?;
            let input_index = visual_inputs.len() + audio_inputs.len() + sound_inputs.len() + overlay_inputs.len() + icon_inputs.len();
            let duration = item.end_ms.saturating_sub(item.start_ms).max(1) as f64 / 1000.0;
            args.extend(["-loop".into(), "1".into(), "-framerate".into(), "30".into(), "-t".into(), format!("{duration:.3}"), "-i".into(), icon_path.to_string_lossy().into_owned()]);
            icon_temp_files.push(icon_path);
            icon_inputs.push((input_index, motion_index, item));
        }

        // LUTs .cube do color grading: cada camada com LUT ativa ganha
        // uma entrada Hald CLUT (color_grade.rs lê o .cube e reamostra);
        // o mesmo arquivo é preparado uma vez e reusado como entrada.
        {
            let mut hald_by_path: std::collections::HashMap<String, PathBuf> =
                std::collections::HashMap::new();
            let mut lut_owners: Vec<(String, String)> = Vec::new();
            for clip in &request.clips {
                if clip.kind == "audio" || clip.source_end_ms <= clip.source_start_ms {
                    continue;
                }
                if let Some(path) = clip
                    .color_grade
                    .as_ref()
                    .and_then(|grade| grade.active_lut_path())
                {
                    lut_owners.push((format!("clip:{}", clip.id), path));
                }
            }
            for overlay in &request.image_overlays {
                if overlay.end_ms <= overlay.start_ms {
                    continue;
                }
                if let Some(path) = overlay
                    .color_grade
                    .as_ref()
                    .and_then(|grade| grade.active_lut_path())
                {
                    lut_owners.push((format!("overlay:{}", overlay.id), path));
                }
            }
            for (owner, lut_path) in lut_owners {
                let hald_path = match hald_by_path.get(&lut_path) {
                    Some(path) => path.clone(),
                    None => match prepare_hald_input(&lut_path) {
                        Ok(path) => {
                            lut_temp_files.push(path.clone());
                            hald_by_path.insert(lut_path.clone(), path.clone());
                            path
                        }
                        Err(error) => {
                            for path in &icon_temp_files { let _ = std::fs::remove_file(path); }
                            for path in &text_temp_files { let _ = std::fs::remove_file(path); }
                            for path in &lut_temp_files { let _ = std::fs::remove_file(path); }
                            return Err(error);
                        }
                    },
                };
                let input_index = visual_inputs.len()
                    + audio_inputs.len()
                    + sound_inputs.len()
                    + overlay_inputs.len()
                    + icon_inputs.len()
                    + lut_input_by_owner.len();
                args.extend([
                    "-f".into(), "rawvideo".into(),
                    "-pix_fmt".into(), "rgb24".into(),
                    "-s".into(), format!("{HALD_SIZE}x{HALD_SIZE}"),
                    "-framerate".into(), "30".into(),
                    "-i".into(), hald_path.to_string_lossy().into_owned(),
                ]);
                lut_input_by_owner.insert(owner, input_index);
            }
        }

        for item in &request.motion {
            total_ms = total_ms.max(item.end_ms);
        }
        for item in &request.motion_elements {
            // The progress bar follows the video; it never extends it.
            // Null objects never render nor extend it either.
            if !item.is_progress_bar() && !item.is_null() {
                total_ms = total_ms.max(item.end_ms());
            }
        }
        if total_ms == 0 {
            return Err("A duração da timeline é inválida.".into());
        }

        filter_parts.push(format!("color=c=black:s=1080x1920:r=30:d={:.3}[base0]", total_ms as f64 / 1000.0));
        let mut previous = "base0".to_string();
        for (position, (input_index, clip)) in visual_inputs.iter().enumerate() {
            let label = format!("visual{position}");
            let start = clip.timeline_start_ms as f64 / 1000.0;
            let transition_ms = clip.transition_ms.min(2000);
            let transition_filter = if transition_ms == 0 { String::new() } else {
                let color = match clip.transition_type.as_str() { "fade-white" | "flash" => "white", _ => "black" };
                let duration = transition_ms as f64 / 1000.0;
                format!("fade=t=in:st=0:d={duration:.3}:color={color},")
            };
            let grade_active = clip
                .color_grade
                .as_ref()
                .map(|grade| grade.active())
                .unwrap_or(false);
            if has_chain_effects(&clip.effects) || grade_active {
                // Color grading e depois efeitos sobre o quadro 1080x1920
                // (máscara % do canvas), antes do setpts: fontes de
                // cor/máscara começam em 0. A transição (fade) entra
                // depois do grade, como a opacidade do preview.
                let raw_label = format!("visualraw{position}");
                filter_parts.push(format!("[{input_index}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,format=rgba[{raw_label}]"));
                let mut current = raw_label;
                if grade_active {
                    let lut_label = lut_input_by_owner
                        .get(&format!("clip:{}", clip.id))
                        .map(|index| format!("{index}:v"));
                    let mut counter = 0usize;
                    current = apply_color_grade(
                        &mut filter_parts,
                        &current,
                        clip.color_grade.as_ref().unwrap(),
                        lut_label.as_deref(),
                        1080,
                        1920,
                        &format!("clipgrade{position}"),
                        &mut counter,
                    )?;
                }
                if !transition_filter.is_empty() {
                    let faded = format!("visualfade{position}");
                    let fade = transition_filter.trim_end_matches(',');
                    filter_parts.push(format!("[{current}]{fade}[{faded}]"));
                    current = faded;
                }
                let mut required = Vec::new();
                let mut counter = 0usize;
                let ctx = EffectsContext {
                    box_width: 1080,
                    box_height: 1920,
                    duration_seconds: (clip.source_end_ms - clip.source_start_ms) as f64 / 1000.0,
                    time_offset_seconds: 0.0,
                    mask_box: (0.0, 0.0, 1080.0, 1920.0),
                    label_prefix: format!("clipfx{position}"),
                };
                let effected = apply_effects(&mut filter_parts, &mut required, &current, &clip.effects, &ctx, &mut counter);
                filter_parts.push(format!("[{effected}]setpts=PTS-STARTPTS+{start:.3}/TB[{label}]"));
            } else {
                filter_parts.push(format!("[{input_index}:v]{transition_filter}scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,setpts=PTS-STARTPTS+{start:.3}/TB[{label}]"));
            }
            let next = format!("base{}", position + 1);
            let end = (clip.timeline_start_ms + clip.source_end_ms - clip.source_start_ms) as f64 / 1000.0;
            let enable = ffmpeg_escape_expression(&format!("gte(t,{start:.6})*lt(t,{end:.6})"));
            filter_parts.push(format!("[{previous}][{label}]overlay=0:0:eof_action=pass:shortest=0:enable='{enable}'[{next}]"));
            previous = next;
        }

        for (position,(input_index,overlay)) in overlay_inputs.iter().enumerate() {
            let start=overlay.start_ms as f64/1000.0;
            let end=overlay.end_ms as f64/1000.0;
            let width=overlay.width.clamp(1,1080);
            let height=overlay.height.clamp(1,1920);
            let source=format!("image_overlay_source{position}");
            let entrance_duration = (overlay.entrance_duration_ms.clamp(100, 3000) as f64 / 1000.0).min(end - start);
            let entrance_filter = match overlay.entrance_animation.as_str() {
                "fade" => format!(",fade=t=in:st=0:d={entrance_duration:.3}:alpha=1"),
                _ => String::new(),
            };
            // Pad p/ glow/sombra não serem cortados pela caixa da imagem;
            // a posição do overlay compensa o pad. Máscara % da caixa
            // original (offset pelo pad). Fade de entrada depois dos
            // efeitos, como opacity+filter do preview.
            let fx_pad = effects_padding(&overlay.effects);
            let box_width = width + fx_pad * 2;
            let box_height = height + fx_pad * 2;
            // Parenting (parenting.rs): opacidade (geq) -> rotação ->
            // escala na fonte (começa em 0; offset = start). geq/rotate
            // rejeitam mudança de tamanho, por isso antes do scale.
            let parent_filter = {
                let parent_t = parent_expressions(&overlay.parent_chain, "t", start);
                let parent_geq = parent_expressions(&overlay.parent_chain, "T", start);
                match (parent_t, parent_geq) {
                    (Some(parent), Some(parent_geq)) => {
                        let (source_w, source_h) = if has_chain_effects(&overlay.effects) {
                            (box_width, box_height)
                        } else {
                            (width, height)
                        };
                        let opacity = ffmpeg_escape_expression(&parent_geq.opacity);
                        let mut filter = format!(
                            ",format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*({opacity})'"
                        );
                        if let Some(rotation) = &parent.rotation {
                            let angle = ffmpeg_escape_expression(&format!("({rotation})*PI/180"));
                            filter.push_str(&format!(
                                ",rotate=a='{angle}':ow='ceil(sqrt(iw*iw+ih*ih))':oh='ceil(sqrt(iw*iw+ih*ih))':c=0x00000000"
                            ));
                            // Depois do rotate a caixa é a diagonal.
                            let diagonal = ((source_w as f64).powi(2) + (source_h as f64).powi(2)).sqrt().ceil() as u32;
                            let scale = ffmpeg_escape_expression(&parent.scale);
                            filter.push_str(&format!(
                                ",scale=w='max(2\\,{diagonal}*({scale}))':h='max(2\\,{diagonal}*({scale}))':eval=frame"
                            ));
                        } else {
                            let scale = ffmpeg_escape_expression(&parent.scale);
                            filter.push_str(&format!(
                                ",scale=w='max(2\\,{source_w}*({scale}))':h='max(2\\,{source_h}*({scale}))':eval=frame"
                            ));
                        }
                        filter
                    }
                    _ => String::new(),
                }
            };
            // Color grading na caixa da imagem (vinheta % da caixa, como
            // o preview), antes do pad dos efeitos e da pilha.
            let grade_active = overlay
                .color_grade
                .as_ref()
                .map(|grade| grade.active())
                .unwrap_or(false);
            if has_chain_effects(&overlay.effects) || grade_active {
                let graded_source=format!("image_overlay_graded{position}");
                filter_parts.push(format!("[{input_index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba[{graded_source}]"));
                let mut current = graded_source;
                if grade_active {
                    let lut_label = lut_input_by_owner
                        .get(&format!("overlay:{}", overlay.id))
                        .map(|index| format!("{index}:v"));
                    let mut counter = 0usize;
                    current = apply_color_grade(
                        &mut filter_parts,
                        &current,
                        overlay.color_grade.as_ref().unwrap(),
                        lut_label.as_deref(),
                        width,
                        height,
                        &format!("overlaygrade{position}"),
                        &mut counter,
                    )?;
                }
                if has_chain_effects(&overlay.effects) {
                    let raw_source=format!("image_overlay_raw{position}");
                    filter_parts.push(format!("[{current}]format=rgba,pad={box_width}:{box_height}:{fx_pad}:{fx_pad}:color=0x00000000[{raw_source}]"));
                    let mut required = Vec::new();
                    let mut counter = 0usize;
                    let ctx = EffectsContext {
                        box_width,
                        box_height,
                        duration_seconds: end - start,
                        time_offset_seconds: 0.0,
                        mask_box: (fx_pad as f64, fx_pad as f64, width as f64, height as f64),
                        label_prefix: format!("overlayfx{position}"),
                    };
                    current = apply_effects(&mut filter_parts, &mut required, &raw_source, &overlay.effects, &ctx, &mut counter);
                }
                filter_parts.push(format!("[{current}]format=rgba{entrance_filter}{parent_filter},setpts=PTS-STARTPTS+{start:.6}/TB[{source}]"));
            } else {
                filter_parts.push(format!("[{input_index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba{entrance_filter}{parent_filter},setpts=PTS-STARTPTS+{start:.6}/TB[{source}]"));
            }
            let next=format!("image_overlay_mix{position}");
            let x=(overlay.x.clamp(0.0,100.0)/100.0)*1080.0-width as f64/2.0-fx_pad as f64;
            let y=(overlay.y.clamp(0.0,100.0)/100.0)*1920.0-height as f64/2.0-fx_pad as f64;
            let slide_progress = format!("(1-pow(1-min(1\\,max(0\\,(t-{start:.6})/{entrance_duration:.3}))\\,3))");
            let animated_x = match overlay.entrance_animation.as_str() {
                "slide-left" => format!("{x:.2}-(1-({slide_progress}))*{width}"),
                "slide-right" => format!("{x:.2}+(1-({slide_progress}))*{width}"),
                _ => format!("{x:.2}"),
            };
            let animated_y = match overlay.entrance_animation.as_str() {
                "slide-up" => format!("{y:.2}+(1-({slide_progress}))*{height}"),
                "slide-down" => format!("{y:.2}-(1-({slide_progress}))*{height}"),
                _ => format!("{y:.2}"),
            };
            // Com pai: centro de design (+ slide local) passa pelo
            // transform dos pais; a caixa já escalada/rotacionada centra
            // no ponto final (overlay_w/h incluem pad e diagonal).
            let (animated_x, animated_y) = match parent_expressions(&overlay.parent_chain, "t", 0.0) {
                Some(parent) => {
                    let center_x = (overlay.x.clamp(0.0, 100.0) / 100.0) * 1080.0;
                    let center_y = (overlay.y.clamp(0.0, 100.0) / 100.0) * 1920.0;
                    let slide_x = match overlay.entrance_animation.as_str() {
                        "slide-left" => format!("-(1-({slide_progress}))*{width}"),
                        "slide-right" => format!("(1-({slide_progress}))*{width}"),
                        _ => "0".to_string(),
                    };
                    let slide_y = match overlay.entrance_animation.as_str() {
                        "slide-up" => format!("(1-({slide_progress}))*{height}"),
                        "slide-down" => format!("-(1-({slide_progress}))*{height}"),
                        _ => "0".to_string(),
                    };
                    let (world_x, world_y) = parent.transform_point(
                        &format!("{center_x:.2}+({slide_x})"),
                        &format!("{center_y:.2}+({slide_y})"),
                    );
                    (
                        ffmpeg_escape_expression(&format!("({world_x})-overlay_w/2")),
                        ffmpeg_escape_expression(&format!("({world_y})-overlay_h/2")),
                    )
                }
                None => (animated_x, animated_y),
            };
            let enable = ffmpeg_escape_expression(&format!("gte(t,{start:.6})*lt(t,{end:.6})"));
            filter_parts.push(format!("[{previous}][{source}]overlay=x='{animated_x}':y='{animated_y}':format=auto:eof_action=pass:shortest=0:enable='{enable}'[{next}]"));
            previous=next;
        }

        for (index, item) in request.motion.iter().enumerate() {
            if item.is_caption {
                let start = item.start_ms as f64 / 1000.0;
                let end = item.end_ms as f64 / 1000.0;
                if end <= start { continue; }
                if let Some((x, y, width, height, color)) = caption_background_geometry(item) {
                    let background_label = format!("caption_background{index}");
                    filter_parts.push(format!(
                        "[{previous}]drawbox=x={x:.2}:y={y:.2}:w={width:.2}:h={height:.2}:color={color}:t=fill:enable='between(t\\,{start:.6}\\,{end:.6})'[{background_label}]"
                    ));
                    previous = background_label;
                }
                let subtitle_path = std::env::temp_dir().join(format!("framelab-caption-{}.ass", uuid::Uuid::new_v4()));
                std::fs::write(&subtitle_path, ass_caption_script(item).as_bytes())
                    .map_err(|error| format!("Não foi possível preparar a legenda karaoke: {error}"))?;
                text_temp_files.push(subtitle_path.clone());
                let subtitle_label = format!("caption_ass{index}");
                filter_parts.push(format!(
                    "[{previous}]ass=filename='{}'[{subtitle_label}]",
                    ffmpeg_escape_filter_path(&subtitle_path)
                ));
                previous = subtitle_label;
                continue;
            }
            let color = if item.color.starts_with('#') && item.color.len() == 7 { format!("0x{}", &item.color[1..]) } else { "white".into() };
            let (font_name, bold_suffix) = match item.font_family.as_str() {
                "Georgia" => ("georgia", "bd"), "Impact" => ("impact", ""),
                "Trebuchet MS" => ("trebuc", "bd"), "Verdana" => ("verdana", "bd"),
                "Courier New" => ("cour", "bd"), _ => ("arial", "bd"),
            };
            let font_suffix = if item.font_weight >= 700 { bold_suffix } else { "" };
            let font_file = format!("C\\:/Windows/Fonts/{font_name}{font_suffix}.ttf");
            // Use the same normalized 0-100% anchor as the editor preview.
            // The preview frame clips overflow, so do not silently shift text inward.
            let anchor_x = (item.x.clamp(0.0, 100.0) / 100.0) * 1080.0;
            let anchor_y = (item.y.clamp(0.0, 100.0) / 100.0) * 1920.0;
            let start = item.start_ms as f64 / 1000.0;
            let end = item.end_ms as f64 / 1000.0;
            let entrance_duration_ms = item.entrance_duration_ms.clamp(100, 10000);
            let duration = entrance_duration_ms as f64 / 1000.0;
            let writing_duration = item.typewriter_duration_ms.clamp(100, 10000) as f64 / 1000.0;

            // Keyframes (espelho de keyframes.ts): escala/opacidade
            // multiplicam o preset, x/y substituem a âncora. Com rotação a
            // camada é desenhada numa fonte transparente e rotacionada no
            // fechamento (finish_text_chain); sem rotação, direto na cadeia.
            // Parenting (parenting.rs) compõe por cima: alvo final =
            // transform dos pais sobre o alvo de design, escala/opacidade
            // multiplicam, rotação soma. Com pai + efeitos, força a fonte
            // transparente p/ a máscara continuar nas coords de design.
            let parent_main = parent_expressions(&item.parent_chain, "t", 0.0);
            // Expressões (expressions.rs) aplicam depois dos keyframes,
            // no relógio da camada; preset/pai compõem por cima.
            let own_rotation = if item.keyframes.rotation.is_empty()
                && !has_enabled_expression(&item.expressions, "rotation")
            {
                None
            } else {
                Some(expression_value(
                    &item.expressions,
                    "rotation",
                    keyframe_expression(&item.keyframes.rotation, "t", start)
                        .unwrap_or_else(|| "0".to_string()),
                    "t",
                    start,
                ))
            };
            let kf_rotation_deg = match (
                own_rotation,
                parent_main.as_ref().and_then(|parent| parent.rotation.clone()),
            ) {
                (Some(own), Some(parent)) => Some(format!("({own})+({parent})")),
                (Some(own), None) => Some(own),
                (None, parent) => parent,
            };
            let fx_chain_early = has_chain_effects(&item.effects);
            let kf_rotate = kf_rotation_deg.is_some()
                || (parent_main.is_some() && fx_chain_early);
            let kf_rotation_deg = if kf_rotate && kf_rotation_deg.is_none() {
                Some("0".to_string())
            } else {
                kf_rotation_deg
            };
            let mut kf_scale_factor = format!(
                "max(0,{})",
                expression_value(
                    &item.expressions,
                    "scale",
                    keyframe_expression(&item.keyframes.scale, "t", start)
                        .unwrap_or_else(|| "1".to_string()),
                    "t",
                    start,
                )
            );
            let mut kf_opacity_factor = format!(
                "clip({},0,1)",
                expression_value(
                    &item.expressions,
                    "opacity",
                    keyframe_expression(&item.keyframes.opacity, "t", start)
                        .unwrap_or_else(|| "1".to_string()),
                    "t",
                    start,
                )
            );
            if let Some(parent) = &parent_main {
                kf_scale_factor = format!("({kf_scale_factor})*({})", parent.scale);
                kf_opacity_factor = format!("({kf_opacity_factor})*({})", parent.opacity);
            }
            let design_x_pct = expression_value(
                &item.expressions,
                "x",
                keyframe_expression(&item.keyframes.x, "t", start)
                    .unwrap_or_else(|| format!("{:.6}", item.x.clamp(0.0, 100.0))),
                "t",
                start,
            );
            let design_y_pct = expression_value(
                &item.expressions,
                "y",
                keyframe_expression(&item.keyframes.y, "t", start)
                    .unwrap_or_else(|| format!("{:.6}", item.y.clamp(0.0, 100.0))),
                "t",
                start,
            );
            let design_target_x_expr = format!("({design_x_pct})*10.8");
            let design_target_y_expr = format!("({design_y_pct})*19.2");
            let (kf_target_x_expr, kf_target_y_expr) = match &parent_main {
                Some(parent) => parent.transform_point(&design_target_x_expr, &design_target_y_expr),
                None => (design_target_x_expr, design_target_y_expr),
            };
            let kf_dx_expr = if kf_rotate {
                "0".to_string()
            } else {
                format!("(({design_x_pct})-{})*10.8", item.x.clamp(0.0, 100.0))
            };
            let kf_dy_expr = if kf_rotate {
                "0".to_string()
            } else {
                format!("(({design_y_pct})-{})*19.2", item.y.clamp(0.0, 100.0))
            };
            // Efeitos empilháveis (exceto stroke, que é do drawtext) exigem
            // fonte transparente própria, como a rotação de keyframe.
            let fx_chain = fx_chain_early;
            let (draw_anchor_x_expr, draw_anchor_y_expr, draw_anchor_y, chain_start) = if kf_rotate && !fx_chain {
                let wrapped_lines = wrap_text_for_export(&item.text, item.font_size).matches('\n').count() + 1;
                let animator_lines = if matches!(item.preset.as_str(), "words" | "letters" | "words-slide") {
                    animator_units(&item.text, item.preset == "letters").len()
                } else {
                    1
                };
                let lines = wrapped_lines.max(animator_lines).max(1) as f64;
                let source_height = (item.font_size.clamp(18, 180) as f64 * 1.4 * lines + 80.0)
                    .clamp(160.0, 1920.0) as u32;
                let source = format!("textsrc{index}");
                filter_parts.push(format!(
                    "color=c=0x00000000:s=1080x{source_height}:r=30:d={:.3},format=rgba,setpts=PTS-STARTPTS+{start:.6}/TB[{source}]",
                    (end - start).max(0.001),
                ));
                (
                    format!("{anchor_x}"),
                    format!("{:.1}", source_height as f64 / 2.0),
                    source_height as f64 / 2.0,
                    source,
                )
            } else if kf_rotate || fx_chain {
                // Fonte 1080x1920: com rotação desenha na âncora/centro
                // (finish compensa); sem rotação, nas coordenadas reais e
                // finish sobrepõe em 0:0 depois dos efeitos.
                let source = format!("textsrc{index}");
                filter_parts.push(format!(
                    "color=c=0x00000000:s=1080x1920:r=30:d={:.3},format=rgba,setpts=PTS-STARTPTS+{start:.6}/TB[{source}]",
                    (end - start).max(0.001),
                ));
                if kf_rotate {
                    (format!("{anchor_x}"), "960".to_string(), 960.0, source)
                } else {
                    (kf_target_x_expr.clone(), kf_target_y_expr.clone(), anchor_y, source)
                }
            } else {
                (kf_target_x_expr.clone(), kf_target_y_expr.clone(), anchor_y, previous.clone())
            };
            // Caixa estimada do conteúdo: máscara % é relativa a ela (o
            // preview mede a caixa real no DOM — divergência de poucos px).
            let text_mask_box = {
                let font_size = item.font_size.clamp(18, 180) as f64;
                let wrapped = wrap_text_for_export(&item.text, item.font_size).replace('*', "");
                let lines: Vec<&str> = wrapped.lines().collect();
                let text_width = lines.iter()
                    .map(|line| animator_text_width(line, font_size))
                    .fold(1.0f64, f64::max);
                let text_height = (lines.len().max(1) as f64 * font_size * 1.25).max(1.0);
                let mask_x = match item.text_align.as_str() {
                    "left" => anchor_x,
                    "right" => anchor_x - text_width,
                    _ => anchor_x - text_width / 2.0,
                };
                (mask_x, anchor_y - text_height / 2.0, text_width, text_height)
            };
            // Contorno (stroke): último ligado vira borderw/bordercolor.
            let stroke_part = effective_stroke(&item.effects)
                .map(|(width, color)| format!(":borderw={width:.1}:bordercolor={color}"))
                .unwrap_or_default();
            let base_x = match item.text_align.as_str() {
                "left" => format!("({draw_anchor_x_expr})"),
                "right" => format!("({draw_anchor_x_expr})-text_w"),
                _ => format!("({draw_anchor_x_expr})-text_w/2"),
            };

            if matches!(item.preset.as_str(), "words" | "letters" | "words-slide") {
                let by_letter = item.preset == "letters";
                let stagger = item.stagger_ms.unwrap_or(if by_letter { 45 } else { 90 }).min(2000) as f64 / 1000.0;
                let unit_duration = item.unit_duration_ms.unwrap_or(450).clamp(50, 5000) as f64 / 1000.0;
                let rise = item.rise_px.unwrap_or(42.0).clamp(0.0, 600.0);
                let font_size = item.font_size.clamp(18, 180) as f64;
                let accent_color = if item.accent.starts_with('#') && item.accent.len() == 7 {
                    format!("0x{}", &item.accent[1..])
                } else { color.clone() };
                let lines = animator_units(&item.text, by_letter);
                // Uma linha só: se estourar 92% do canvas, reduz a fonte.
                let widest = lines.iter().map(|line| line.iter().map(|(t, _)| animator_text_width(t, font_size)).sum::<f64>()).fold(1.0f64, f64::max);
                let font_size = font_size * (1080.0 * 0.92 / widest).min(1.0);
                let line_height = font_size * 1.25;
                let total_height = line_height * lines.len().max(1) as f64;
                let mut current = chain_start.clone();
                let mut unit_index = 0usize;
                for (line_index, line) in lines.iter().enumerate() {
                    let line_width: f64 = line.iter().map(|(text, _)| animator_text_width(text, font_size)).sum();
                    let line_start_x = match item.text_align.as_str() {
                        "left" => anchor_x,
                        "right" => anchor_x - line_width,
                        _ => anchor_x - line_width / 2.0,
                    };
                    let mut offset_x = 0.0;
                    for (unit_text, unit_accent) in line {
                        let unit_width = animator_text_width(unit_text, font_size);
                        if unit_text.trim().is_empty() { offset_x += unit_width; continue; }
                        let unit_start = start + unit_index as f64 * stagger;
                        unit_index += 1;
                        let progress = format!("clip((t-{unit_start:.6})/{unit_duration:.6},0,1)");
                        let eased = match item.text_easing.as_str() {
                            "linear" => progress.clone(),
                            "easeOutBack" => format!("(1+2.70158*pow({progress}-1,3)+1.70158*pow({progress}-1,2))"),
                            "easeOutExpo" => format!("(1-pow(2,-10*{progress}))"),
                            _ if by_letter => format!("(1+2.70158*pow({progress}-1,3)+1.70158*pow({progress}-1,2))"),
                            _ => format!("(1-pow(2,-10*{progress}))"),
                        };
                        let (scale, tx, ty) = match item.preset.as_str() {
                            "words-slide" => (
                                format!("(0.96+0.04*{eased})"),
                                format!("(-(1-{eased})*{:.2})", rise.max(90.0)),
                                "0".to_string(),
                            ),
                            "letters" => (
                                format!("max(0.01,0.3+0.7*{eased})"),
                                "0".to_string(),
                                format!("((1-{eased})*{:.2})", rise * 0.55),
                            ),
                            _ => (
                                format!("(0.92+0.08*{eased})"),
                                "0".to_string(),
                                format!("((1-{eased})*{rise:.2})"),
                            ),
                        };
                        let exit = if item.exit_fade {
                            format!("*clip(({end:.6}-t)/0.25,0,1)")
                        } else { String::new() };
                        let alpha = format!("min(1,{progress}*1.6){exit}*({kf_opacity_factor})");
                        let scale = format!("({scale})*({kf_scale_factor})");
                        let unit_x = line_start_x + offset_x;
                        let unit_y = draw_anchor_y - total_height / 2.0 + line_index as f64 * line_height;
                        let text_file = write_motion_text_file(unit_text, &mut text_temp_files)?;
                        let next = format!("animator{index}_{unit_index}");
                        let scale_expr = ffmpeg_escape_expression(&scale);
                        let alpha_expr = ffmpeg_escape_expression(&alpha);
                        // Parenting: sem rotação, o centro de cada unidade
                        // passa pelo transform dos pais; com rotação/fonte,
                        // as unidades são desenhadas ao redor da âncora com
                        // offsets escalados pelo pai e o finish gira/leva
                        // ao alvo final (kf_dx/dy já são 0 nesse caminho).
                        let (x_expr, y_expr) = match &parent_main {
                            Some(parent) if !kf_rotate => {
                                let center_x = unit_x + unit_width / 2.0;
                                let center_y = unit_y + line_height / 2.0;
                                let (world_x, world_y) = parent.transform_point(
                                    &format!("{center_x:.2}+{tx}+({kf_dx_expr})"),
                                    &format!("{center_y:.2}+{ty}+({kf_dy_expr})"),
                                );
                                (
                                    ffmpeg_escape_expression(&format!("({world_x})-text_w/2")),
                                    ffmpeg_escape_expression(&format!("({world_y})-text_h/2")),
                                )
                            }
                            Some(parent) => (
                                ffmpeg_escape_expression(&format!(
                                    "{anchor_x:.2}+({:.2})*({})-text_w/2+({tx})*({})",
                                    unit_x + unit_width / 2.0 - anchor_x,
                                    parent.scale,
                                    parent.scale,
                                )),
                                ffmpeg_escape_expression(&format!(
                                    "{draw_anchor_y:.2}+({:.2})*({})-text_h/2+({ty})*({})",
                                    unit_y + line_height / 2.0 - draw_anchor_y,
                                    parent.scale,
                                    parent.scale,
                                )),
                            ),
                            None => (
                                ffmpeg_escape_expression(&format!("{unit_x:.2}-text_w/2+{unit_width:.2}/2+{tx}+({kf_dx_expr})")),
                                ffmpeg_escape_expression(&format!("{unit_y:.2}+{ty}+({kf_dy_expr})")),
                            ),
                        };
                        let unit_color = if *unit_accent { &accent_color } else { &color };
                        filter_parts.push(format!("[{current}]drawtext=fontfile='{font_file}':textfile='{text_file}':expansion=none:fontcolor={unit_color}:fontsize='max(1\\,{font_size:.1}*({scale_expr}))'{stroke_part}:alpha='{alpha_expr}':x='{x_expr}':y='{y_expr}':enable='between(t\\,{start:.3}\\,{end:.3})'[{next}]"));
                        current = next;
                        offset_x += unit_width;
                    }
                }
                previous = finish_text_chain(
                    &mut filter_parts, current, &previous, index, start, end,
                    kf_rotation_deg.clone(), &kf_target_x_expr, &kf_target_y_expr,
                    anchor_x - 540.0, &item.effects, text_mask_box,
                );
                continue;
            }
            if item.preset == "typewriter" {
                // Render successive text prefixes in non-overlapping time slices. This
                // produces a true character-by-character reveal in the exported frames.
                // *destaque* também no typewriter: caracteres puros com
                // flag de accent; asteriscos nunca vão pro frame.
                let accent_lines = animator_units(&item.text, false);
                let has_accent = accent_lines.iter().flatten().any(|(_, a)| *a);
                let wrapped_text = if has_accent {
                    accent_lines.iter().map(|line| line.iter().map(|(t, _)| t.as_str()).collect::<String>()).collect::<Vec<_>>().join("\n")
                } else {
                    wrap_text_for_export(&item.text, item.font_size)
                };
                let characters: Vec<char> = wrapped_text.chars().collect();
                if characters.is_empty() { continue; }
                // A video is rendered at 30 fps. Creating one time slice per
                // character can make late slices shorter than a frame, so FFmpeg
                // may never evaluate the final prefixes. Reveal at most one prefix
                // per output frame, grouping characters when the text is longer.
                let frame_count = ((writing_duration * 30.0).floor() as usize).max(1);
                let steps = characters.len().min(frame_count).max(1);
                let mut current = chain_start.clone();
                for step in 0..steps {
                    let visible_count = ((step + 1) * characters.len() + steps - 1) / steps;
                    let prefix: String = characters[..visible_count].iter().collect();
                    let step_start = start + writing_duration * (step as f64 / steps as f64);
                    let step_end = start + writing_duration * ((step + 1) as f64 / steps as f64);
                    let next = format!("typewriter{index}_{step}");
                    // The preview removes the element exactly at endMs. Keep
                    // the final prefix bounded by that same lifetime instead of
                    // leaving it on screen for the rest of the exported video.
                    let enable = if step + 1 == steps {
                        format!("gte(t,{step_start:.6})*lt(t,{end:.6})")
                    } else {
                        format!("gte(t,{step_start:.6})*lt(t,{step_end:.6})")
                    };
                    let enable = ffmpeg_escape_expression(&enable);
                    let fontsize = if item.keyframes.scale.is_empty()
                        && !has_enabled_expression(&item.expressions, "scale")
                        && parent_main.is_none() {
                        format!("{}", item.font_size.clamp(18, 180))
                    } else {
                        format!("'max(1\\,{}*({}))'", item.font_size.clamp(18, 180), ffmpeg_escape_expression(&kf_scale_factor))
                    };
                    let alpha_part = if item.keyframes.opacity.is_empty()
                        && !has_enabled_expression(&item.expressions, "opacity")
                        && parent_main.is_none() {
                        String::new()
                    } else {
                        format!(":alpha='{}'", ffmpeg_escape_expression(&kf_opacity_factor))
                    };
                    if has_accent {
                        // Prefixo visível recortado dos segmentos accent.
                        let mut remaining = visible_count;
                        let mut prefix_lines: Vec<Vec<(String, bool)>> = Vec::new();
                        for line in &accent_lines {
                            if remaining == 0 { break; }
                            let mut out_line: Vec<(String, bool)> = Vec::new();
                            for (seg_text, seg_accent) in line {
                                if remaining == 0 { break; }
                                let take: String = seg_text.chars().take(remaining).collect();
                                remaining -= take.chars().count();
                                if !take.is_empty() { out_line.push((take, *seg_accent)); }
                            }
                            prefix_lines.push(out_line);
                            if remaining > 0 { remaining -= 1; } // a quebra de linha
                        }
                        let accent_color = if item.accent.starts_with('#') && item.accent.len() == 7 {
                            format!("0x{}", &item.accent[1..])
                        } else { color.clone() };
                        let alpha_expr = if alpha_part.is_empty() { "1".to_string() } else { ffmpeg_escape_expression(&kf_opacity_factor) };
                        current = draw_accent_lines(
                            &mut filter_parts, &current, &format!("typewriter{index}_{step}"),
                            &prefix_lines, &font_file, &color, &accent_color,
                            item.font_size.clamp(18, 180) as f64,
                            &kf_scale_factor, &alpha_expr, &stroke_part,
                            anchor_x, &draw_anchor_y_expr, &item.text_align,
                            "0", &kf_dx_expr, &enable, &mut text_temp_files,
                        )?;
                    } else {
                        let text_file = write_motion_text_file(&prefix, &mut text_temp_files)?;
                        let x_expr = ffmpeg_escape_expression(&base_x);
                        let y_expr = ffmpeg_escape_expression(&format!("({draw_anchor_y_expr})-text_h/2"));
                        filter_parts.push(format!("[{current}]drawtext=fontfile='{font_file}':textfile='{text_file}':expansion=none:fontcolor={color}:fontsize={fontsize}{stroke_part}{alpha_part}:x='{x_expr}':y='{y_expr}':enable='{enable}'[{next}]"));
                        current = next;
                    }
                }
                previous = finish_text_chain(
                    &mut filter_parts, current, &previous, index, start, end,
                    kf_rotation_deg.clone(), &kf_target_x_expr, &kf_target_y_expr,
                    anchor_x - 540.0, &item.effects, text_mask_box,
                );
                continue;
            }

            // Keep these curves in sync with motionPreviewState() in EditorWorkspace.tsx.
            let progress = format!("clip((t-{start:.6})/{duration:.6},0,1)");
            let eased = format!("(1-pow(1-{progress},3))");
            let (scale, x, alpha) = match item.preset.as_str() {
                // "none": estático desde o primeiro frame, sem entrance
                // (karaoke palavra a palavra; entrance_duration_ms pode vir 0,
                // o clamp acima só protege a divisão do progress).
                "none" => ("1".to_string(), base_x.clone(), "1".to_string()),
                "pop" => (format!("0.35+0.65*{eased}"), base_x.clone(), "1".to_string()),
                "slide" => ("1".to_string(), format!("({base_x})+text_w*(1-{eased})"), "1".to_string()),
                "zoom" => (format!("2.4-1.4*{eased}"), base_x.clone(), format!("min(1,{progress}*4)")),
                "impact" => (format!("if(lt({progress},0.65),3-2.12*({progress}/0.65),0.88+0.12*(({progress}-0.65)/0.35))"), base_x.clone(), format!("min(1,{progress}*4)")),
                _ => ("1".to_string(), base_x.clone(), "1".to_string()),
            };
            let scale = format!("({scale})*({kf_scale_factor})");
            let alpha = format!("({alpha})*({kf_opacity_factor})");
            let scale_expr = ffmpeg_escape_expression(&scale);
            let alpha_expr = ffmpeg_escape_expression(&alpha);
            let x_expr = ffmpeg_escape_expression(&x);
            let accent_lines = animator_units(&item.text, false);
            let has_accent = accent_lines.iter().flatten().any(|(_, a)| *a);
            let drawn = if has_accent {
                let accent_color = if item.accent.starts_with('#') && item.accent.len() == 7 {
                    format!("0x{}", &item.accent[1..])
                } else { color.clone() };
                let slide_factor = if item.preset == "slide" { format!("(1-{eased})") } else { "0".to_string() };
                let enable = ffmpeg_escape_expression(&format!("between(t,{start:.3},{end:.3})"));
                draw_accent_lines(
                    &mut filter_parts, &chain_start, &format!("textdraw{index}"),
                    &accent_lines, &font_file, &color, &accent_color,
                    item.font_size.clamp(18, 180) as f64,
                    &scale, &alpha, &stroke_part,
                    anchor_x, &draw_anchor_y_expr, &item.text_align,
                    &slide_factor, &kf_dx_expr, &enable, &mut text_temp_files,
                )?
            } else {
                let wrapped_text = wrap_text_for_export(&item.text, item.font_size);
                let text_file = write_motion_text_file(&wrapped_text, &mut text_temp_files)?;
                let drawn = format!("textdraw{index}");
                let y_expr = ffmpeg_escape_expression(&format!("({draw_anchor_y_expr})-text_h/2"));
                filter_parts.push(format!("[{chain_start}]drawtext=fontfile='{font_file}':textfile='{text_file}':expansion=none:fontcolor={color}:fontsize='max(1\\,{}*({scale_expr}))'{stroke_part}:alpha='{alpha_expr}':x='{x_expr}':y='{y_expr}':enable='between(t\\,{start:.3}\\,{end:.3})'[{drawn}]", item.font_size.clamp(18, 180)));
                drawn
            };
            previous = finish_text_chain(
                &mut filter_parts, drawn, &previous, index, start, end,
                kf_rotation_deg.clone(), &kf_target_x_expr, &kf_target_y_expr,
                anchor_x - 540.0, &item.effects, text_mask_box,
            );
        }
        for (icon_position, (input_index, motion_index, item)) in icon_inputs.iter().enumerate() {
            let anchor_x = (item.x.clamp(0.0, 100.0) / 100.0) * 1080.0;
            let anchor_y = (item.y.clamp(0.0, 100.0) / 100.0) * 1920.0;
            let icon_size = item.lucide_icon_size.clamp(24, 512).max(24) as f64;
            let duration = item.entrance_duration_ms.clamp(100, 10000) as f64 / 1000.0;
            let progress = format!("clip(t/{duration:.6},0,1)");
            let eased = format!("(1-pow(1-{progress},3))");
            let (scale, fade_alpha) = match item.preset.as_str() {
                "none" => ("1".to_string(), false),
                "pop" => (format!("0.35+0.65*{eased}"), false),
                "zoom" => (format!("2.4-1.4*{eased}"), true),
                "impact" => (format!("if(lt({progress},0.65),3-2.12*({progress}/0.65),0.88+0.12*(({progress}-0.65)/0.35))"), true),
                _ => ("1".to_string(), false),
            };
            let icon_stream = format!("icon_source{icon_position}_{motion_index}");
            // Keyframes acompanham o ícone (escala/opacidade/posição); a
            // rotação própria do ícone não é aplicada na exportação (o
            // texto gira), mas a rotação do pai gira o ícone junto.
            // Fonte do ícone começa em 0: tempos relativos direto em t/T,
            // com offset = start p/ os keyframes do pai.
            let item_start_early = item.start_ms as f64 / 1000.0;
            let parent_icon = parent_expressions(&item.parent_chain, "t", item_start_early);
            let parent_icon_geq = parent_expressions(&item.parent_chain, "T", item_start_early);
            let icon_kf_scale = format!(
                "max(0,{})",
                expression_value(
                    &item.expressions,
                    "scale",
                    keyframe_expression(&item.keyframes.scale, "t", 0.0)
                        .unwrap_or_else(|| "1".to_string()),
                    "t",
                    0.0,
                )
            );
            let mut scale = format!("({scale})*({icon_kf_scale})");
            if let Some(parent) = &parent_icon {
                scale = format!("({scale})*({})", parent.scale);
            }
            let scale_expr = ffmpeg_escape_expression(&scale);
            let fade_filter = if fade_alpha {
                let start = item.start_ms as f64 / 1000.0;
                let fade_duration = (duration * 0.25).max(0.001);
                format!(",fade=t=in:st={start:.6}:d={fade_duration:.6}:alpha=1")
            } else {
                String::new()
            };
            // geq rejeita mudança de tamanho: opacidade antes do scale.
            let own_opacity = if item.keyframes.opacity.is_empty()
                && !has_enabled_expression(&item.expressions, "opacity")
            {
                None
            } else {
                Some(format!(
                    "clip({},0,1)",
                    expression_value(
                        &item.expressions,
                        "opacity",
                        keyframe_expression(&item.keyframes.opacity, "T", 0.0)
                            .unwrap_or_else(|| "1".to_string()),
                        "T",
                        0.0,
                    )
                ))
            };
            let total_opacity = match (own_opacity, parent_icon_geq.as_ref()) {
                (Some(own), Some(parent)) => Some(format!("({own})*({})", parent.opacity)),
                (Some(own), None) => Some(own),
                (None, Some(parent)) => Some(parent.opacity.clone()),
                (None, None) => None,
            };
            let opacity_filter = total_opacity
                .map(|expr| {
                    let opacity = ffmpeg_escape_expression(&expr);
                    format!(",geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*({opacity})'")
                })
                .unwrap_or_default();
            // Rotação do pai antes do scale (rotate rejeita tamanho
            // variável): gira o ícone quadrado e escala a diagonal.
            let parent_rotation = parent_icon
                .as_ref()
                .and_then(|parent| parent.rotation.clone());
            if let Some(rotation) = &parent_rotation {
                let angle = ffmpeg_escape_expression(&format!("({rotation})*PI/180"));
                let diagonal = (icon_size * std::f64::consts::SQRT_2).ceil();
                filter_parts.push(format!("[{input_index}:v]format=rgba{opacity_filter},rotate=a='{angle}':ow='ceil(sqrt(iw*iw+ih*ih))':oh='ceil(sqrt(iw*iw+ih*ih))':c=0x00000000,scale=w='max(1\\,{diagonal:.1}*({scale_expr}))':h='max(1\\,{diagonal:.1}*({scale_expr}))':eval=frame,format=rgba{fade_filter}[{icon_stream}]"));
            } else if opacity_filter.is_empty() {
                filter_parts.push(format!("[{input_index}:v]scale=w='max(1\\,{icon_size}*({scale_expr}))':h='max(1\\,{icon_size}*({scale_expr}))':eval=frame,format=rgba{fade_filter}[{icon_stream}]"));
            } else {
                filter_parts.push(format!("[{input_index}:v]format=rgba{opacity_filter},scale=w='max(1\\,{icon_size}*({scale_expr}))':h='max(1\\,{icon_size}*({scale_expr}))':eval=frame,format=rgba{fade_filter}[{icon_stream}]"));
            }
            let item_start = item.start_ms as f64 / 1000.0;
            let kf_dx = format!(
                "(({})-{})*10.8",
                expression_value(
                    &item.expressions,
                    "x",
                    keyframe_expression(&item.keyframes.x, "t", item_start)
                        .unwrap_or_else(|| format!("{:.6}", item.x.clamp(0.0, 100.0))),
                    "t",
                    item_start,
                ),
                item.x.clamp(0.0, 100.0)
            );
            let kf_dy = format!(
                "(({})-{})*19.2",
                expression_value(
                    &item.expressions,
                    "y",
                    keyframe_expression(&item.keyframes.y, "t", item_start)
                        .unwrap_or_else(|| format!("{:.6}", item.y.clamp(0.0, 100.0))),
                    "t",
                    item_start,
                ),
                item.y.clamp(0.0, 100.0)
            );
            let (x, y) = match parent_expressions(&item.parent_chain, "t", 0.0) {
                Some(parent) => {
                    // Centro de design do ícone -> centro final; a caixa
                    // (escalada/rotacionada) centra nele.
                    let center_x = anchor_x + item.lucide_icon_offset_x + icon_size / 2.0;
                    let center_y = anchor_y + item.lucide_icon_offset_y + icon_size / 2.0;
                    let (world_x, world_y) = parent.transform_point(
                        &format!("{center_x:.2}+({kf_dx})"),
                        &format!("{center_y:.2}+({kf_dy})"),
                    );
                    (
                        format!("({world_x})-overlay_w/2"),
                        format!("({world_y})-overlay_h/2"),
                    )
                }
                None => (
                    format!("{anchor_x}+({})+({icon_size}-overlay_w)/2+({kf_dx})", item.lucide_icon_offset_x),
                    format!("{anchor_y}+({})+({icon_size}-overlay_h)/2+({kf_dy})", item.lucide_icon_offset_y),
                ),
            };
            let next = format!("icon{icon_position}_{motion_index}");
            let x_expr = ffmpeg_escape_expression(&x);
            let y_expr = ffmpeg_escape_expression(&y);
            let enable = ffmpeg_escape_expression(&format!("gte(t,{:.6})*lt(t,{:.6})", item.start_ms as f64 / 1000.0, item.end_ms as f64 / 1000.0));
            filter_parts.push(format!("[{previous}][{icon_stream}]overlay=x='{x_expr}':y='{y_expr}':format=auto:eof_action=pass:shortest=0:enable='{enable}'[{next}]"));
            previous = next;
        }
        let mut element_required_filters: Vec<&'static str> = Vec::new();
        if !request.motion_elements.is_empty() {
            let font_file = resolve_element_font_file();
            let output = motion_element_filters(&request.motion_elements, total_ms, &previous, &font_file);
            for (path, content) in &output.text_files {
                if let Err(error) = std::fs::write(path, content.as_bytes()) {
                    for path in &icon_temp_files { let _ = std::fs::remove_file(path); }
                    for path in &text_temp_files { let _ = std::fs::remove_file(path); }
                    return Err(format!("Não foi possível preparar o texto do elemento para exportação: {error}"));
                }
                text_temp_files.push(path.clone());
            }
            filter_parts.extend(output.parts);
            previous = output.label;
            element_required_filters = output.required_filters;
        }
        filter_parts.push(format!("[{previous}]format=yuv420p[vout]"));

        let mut audio_labels = Vec::new();
        for (index, (input_index, clip)) in audio_inputs.iter().enumerate() {
            let label = format!("audio{index}");
            let delay = clip.timeline_start_ms;
            let volume = if clip.muted.unwrap_or(false) { 0.0 } else { clip.volume.clamp(0.0, 100.0) / 100.0 };
            filter_parts.push(format!("[{input_index}:a]asetpts=PTS-STARTPTS,volume={volume:.3},adelay={delay}|{delay}[{label}]"));
            audio_labels.push(format!("[{label}]"));
        }
        for (index, (input_index, clip)) in video_audio_inputs.iter().enumerate() {
            let label = format!("videoaudio{index}");
            let delay = clip.timeline_start_ms;
            let volume = clip.volume.clamp(0.0, 100.0) / 100.0;
            filter_parts.push(format!("[{input_index}:a]asetpts=PTS-STARTPTS,volume={volume:.3},adelay={delay}|{delay}[{label}]"));
            audio_labels.push(format!("[{label}]"));
        }
        for (index, (input_index, sound)) in sound_inputs.iter().enumerate() {
            let label = format!("sfx{index}");
            let delay = sound.timeline_start_ms;
            let volume = sound.volume.clamp(0.0, 100.0) / 100.0;
            filter_parts.push(format!("[{input_index}:a]asetpts=PTS-STARTPTS,volume={volume:.3},adelay={delay}|{delay}[{label}]"));
            audio_labels.push(format!("[{label}]"));
        }
        if !audio_labels.is_empty() {
            filter_parts.push(format!("{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95,atrim=duration={:.3}[aout]", audio_labels.join(""), audio_labels.len(), total_ms as f64 / 1000.0));
        }

        // Valide os recursos reais do binário antes de iniciar a exportação.
        // Builds do FFmpeg podem existir sem filtros opcionais, como drawtext.
        let (ffmpeg_path, ffmpeg_version) = resolve_ffmpeg_executable(&runtime_app)?;
        let mut required_filters = vec![
            "color", "scale", "crop", "fps", "setsar", "setpts", "overlay", "format", "fade",
        ];
        if request.motion.iter().any(|item| !item.is_caption) {
            required_filters.push("drawtext");
        }
        if request.motion.iter().any(|item| item.is_caption) {
            required_filters.extend(["ass", "drawbox"]);
        }
        if !icon_inputs.is_empty() {
            required_filters.push("colorchannelmixer");
        }
        if request.motion.iter().any(|item| {
                item.keyframes.has_rotation()
                    || has_enabled_expression(&item.expressions, "rotation")
                    || chain_has_rotation(&item.parent_chain)
            })
            || request.motion_elements.iter().any(|item| item.has_rotation_keyframes())
            || request.image_overlays.iter().any(|overlay| chain_has_rotation(&overlay.parent_chain))
        {
            required_filters.push("rotate");
        }
        if request.motion.iter().any(|item| {
            item.lucide_icon_png.is_some()
                && (!item.keyframes.opacity.is_empty()
                    || has_enabled_expression(&item.expressions, "opacity")
                    || !item.parent_chain.is_empty())
        }) || request.image_overlays.iter().any(|overlay| !overlay.parent_chain.is_empty())
        {
            required_filters.push("geq");
        }
        for filter in element_required_filters {
            if !required_filters.contains(&filter) {
                required_filters.push(filter);
            }
        }
        // Efeitos empilháveis de clipes/textos/imagens (elementos já
        // reportam os seus via element_required_filters).
        for effects in request.clips.iter().map(|clip| &clip.effects)
            .chain(request.motion.iter().map(|item| &item.effects))
            .chain(request.image_overlays.iter().map(|overlay| &overlay.effects))
        {
            for filter in required_effect_filters(effects) {
                if !required_filters.contains(&filter) {
                    required_filters.push(filter);
                }
            }
        }
        // Color grading de clipes/imagens (eq/hue/colortemperature/
        // vignette/haldclut conforme o grade de cada camada).
        for grade in request.clips.iter().filter_map(|clip| clip.color_grade.as_ref())
            .chain(request.image_overlays.iter().filter_map(|overlay| overlay.color_grade.as_ref()))
        {
            for filter in required_color_grade_filters(grade) {
                if !required_filters.contains(&filter) {
                    required_filters.push(filter);
                }
            }
        }
        if !audio_labels.is_empty() {
            required_filters.extend(["asetpts", "volume", "adelay", "amix", "alimiter", "atrim"]);
        }
        if let Err(error) = ensure_ffmpeg_capabilities(&ffmpeg_path, &required_filters) {
            for path in &icon_temp_files { let _ = std::fs::remove_file(path); }
            for path in &text_temp_files { let _ = std::fs::remove_file(path); }
            for path in &lut_temp_files { let _ = std::fs::remove_file(path); }
            return Err(error);
        }

        // O grafo pode ficar muito grande (principalmente com typewriter,
        // que cria uma etapa drawtext por caractere). No Windows, passar todo
        // esse conteúdo como argumento pode ultrapassar o limite do CreateProcess.
        // Grave-o em arquivo e use a sintaxe compatível com a versão do FFmpeg.
        let filter_script_path = std::env::temp_dir()
            .join(format!("framelab-filter-{}.txt", uuid::Uuid::new_v4()));
        let filter_script = filter_parts.join(";\n");
        if let Err(error) = std::fs::write(&filter_script_path, filter_script.as_bytes()) {
            for path in &icon_temp_files { let _ = std::fs::remove_file(path); }
            for path in &text_temp_files { let _ = std::fs::remove_file(path); }
            for path in &lut_temp_files { let _ = std::fs::remove_file(path); }
            return Err(format!("Não foi possível preparar os filtros de exportação: {error}"));
        }

        // FFmpeg 8.0 removed the deprecated -filter_complex_script option.
        // Newer versions load option values from files with the /option syntax.
        let ffmpeg_major = ffmpeg_version
            .split("version ")
            .nth(1)
            .and_then(|value| value.split('.').next())
            .and_then(|value| value.trim_start_matches('n').parse::<u32>().ok())
            .unwrap_or(0);
        // Nightly builds may report a git hash instead of a semantic FFmpeg
        // version. libavcodec 63 is the ABI shipped with FFmpeg 8.
        let libavcodec_major = ffmpeg_version
            .split("libavcodec")
            .nth(1)
            .and_then(|value| value.trim().split('.').next())
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
        let filter_file_option = if ffmpeg_major >= 8 || libavcodec_major >= 63 {
            "-/filter_complex"
        } else {
            "-filter_complex_script"
        };

        args.extend([
            filter_file_option.into(),
            filter_script_path.to_string_lossy().into_owned(),
            "-map".into(),
            "[vout]".into(),
        ]);
        if !audio_labels.is_empty() {
            args.extend(["-map".into(), "[aout]".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
        } else {
            args.push("-an".into());
        }
        // veryfast + CRF 20: ~2.5x faster than medium at the same CRF in
        // local 1080x1920 benchmarks, quality-equivalent for TikTok upload
        // (which re-encodes anyway). No -threads: libx264 defaults to auto.
        args.extend(["-t".into(), format!("{:.3}", total_ms as f64 / 1000.0), "-c:v".into(), "libx264".into(), "-preset".into(), "veryfast".into(), "-crf".into(), "20".into(), "-pix_fmt".into(), "yuv420p".into(), "-movflags".into(), "+faststart".into(), "-progress".into(), "pipe:1".into(), "-nostats".into(), destination.to_string_lossy().into_owned()]);

        let output_result = crate::process::hidden_command(&ffmpeg_path)
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let mut child = match output_result {
            Ok(child) => child,
            Err(error) => {
                let _ = std::fs::remove_file(&filter_script_path);
                for path in &icon_temp_files { let _ = std::fs::remove_file(path); }
                for path in &text_temp_files { let _ = std::fs::remove_file(path); }
                for path in &lut_temp_files { let _ = std::fs::remove_file(path); }
                return Err(format!(
                    "Não foi possível iniciar o FFmpeg em {}: {error}",
                    ffmpeg_path.display()
                ));
            }
        };
        // stderr drenado em buffer compartilhado (sem join() infinito:
        // neto com pipe herdado travava o export mesmo após o FFmpeg sair).
        let stderr_buffer = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        if let Some(mut pipe) = child.stderr.take() {
            let sink = std::sync::Arc::clone(&stderr_buffer);
            thread::spawn(move || {
                let mut chunk = [0u8; 8192];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut guard) = sink.lock() {
                                guard.push_str(&String::from_utf8_lossy(&chunk[..n]));
                            }
                        }
                    }
                }
            });
        }
        // Watchdog (26/12): FFmpeg pendurado = "Exportando..." para sempre.
        // Progresso vem por -progress pipe:1; 10 min sem nenhuma linha
        // mata a árvore e devolve erro claro em vez de esperar eternamente.
        let (line_tx, line_rx) = std::sync::mpsc::channel::<String>();
        if let Some(stdout) = child.stdout.take() {
            thread::spawn(move || {
                for line in BufReader::new(stdout).lines().flatten() {
                    if line_tx.send(line).is_err() { break; }
                }
            });
        }
        let cleanup_temps = |filter_script_path: &std::path::Path,
                             icon_temp_files: &[PathBuf],
                             text_temp_files: &[PathBuf],
                             lut_temp_files: &[PathBuf]| {
            let _ = std::fs::remove_file(filter_script_path);
            for path in icon_temp_files { let _ = std::fs::remove_file(path); }
            for path in text_temp_files { let _ = std::fs::remove_file(path); }
            for path in lut_temp_files { let _ = std::fs::remove_file(path); }
        };
        let mut last_activity = std::time::Instant::now();
        let status = loop {
            match line_rx.recv_timeout(std::time::Duration::from_millis(500)) {
                Ok(line) => {
                    last_activity = std::time::Instant::now();
                    if let Some(value) = line.strip_prefix("out_time_us=") {
                        if let Ok(elapsed_us) = value.parse::<u64>() {
                            let total_us = total_ms.saturating_mul(1000).max(1);
                            let percent = ((elapsed_us as f64 / total_us as f64) * 100.0).clamp(0.0, 99.0);
                            let _ = app.emit("export-progress", ExportProgress { percent });
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {}
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {}
                Err(error) => {
                    cleanup_temps(&filter_script_path, &icon_temp_files, &text_temp_files, &lut_temp_files);
                    return Err(format!("Não foi possível aguardar o FFmpeg: {error}"));
                }
            }
            if last_activity.elapsed() > std::time::Duration::from_secs(10 * 60) {
                crate::process::kill_child_tree(&mut child);
                cleanup_temps(&filter_script_path, &icon_temp_files, &text_temp_files, &lut_temp_files);
                return Err("A exportação travou: o FFmpeg ficou 10 min sem progresso e foi interrompido. Tente exportar de novo; se repetir, tente um trecho menor.".into());
            }
        };
        cleanup_temps(&filter_script_path, &icon_temp_files, &text_temp_files, &lut_temp_files);
        std::thread::sleep(std::time::Duration::from_millis(400));
        let stderr = stderr_buffer.lock().map(|g| g.clone()).unwrap_or_default();
        if !status.success() {
            let stderr = stderr.as_str();
            // Preserve o contexto do erro. A última linha isolada ("Filter not
            // found", por exemplo) esconde a causa útil ("No such filter: drawtext").
            let detail = stderr.lines().rev().take(12).collect::<Vec<_>>()
                .into_iter().rev().collect::<Vec<_>>().join("\n");
            let detail = if detail.trim().is_empty() {
                "O FFmpeg encerrou com erro, mas não forneceu detalhes.".to_string()
            } else {
                detail
            };
            return Err(format!("Falha ao exportar o vídeo:\n{detail}"));
        }
        let _ = app.emit("export-progress", ExportProgress { percent: 100.0 });
        Ok(destination.to_string_lossy().into_owned())
    }).await.map_err(|error| format!("A exportação foi interrompida: {error}"))?
}

#[cfg(test)]
mod tests {
    #[test]
    fn accent_markup_never_leaks_asterisks() {
        // Bug WHILE 21/12/2026: "5 · *MEANWHILE*" vazava cru.
        let lines = super::animator_units("5 \u{00b7} *MEANWHILE*", false);
        let flat: String = lines.iter().flatten().map(|(t, _)| t.as_str()).collect();
        assert!(!flat.contains('*'), "asterisco vazou: {flat}");
        assert!(lines.iter().flatten().any(|(t, a)| *a && t == "MEANWHILE"));
        let lines = super::animator_units("*MEANWHILE*, I'LL\nWASH", false);
        assert!(lines.iter().flatten().all(|(t, _)| !t.contains('*')));
    }

    use super::*;

    #[test]
    fn ffmpeg_renders_keyframed_text_chains() {
        // Camada 1: pop + keyframes de escala/opacidade/y sem rotação
        // (drawtext direto). Camada 2: fonte transparente + rotação de
        // keyframe via finish_text_chain. Renderiza no FFmpeg real.
        let font = resolve_element_font_file();
        let font_path = font.replace("\\:", ":");
        if !std::path::Path::new(&font_path).is_file() { return; }
        let keyframes: ExportKeyframes = serde_json::from_value(serde_json::json!({
            "scale": [
                { "timeMs": 0, "value": 0.8, "easing": "easeOutBack" },
                { "timeMs": 350, "value": 1.05, "easing": "easeOut" },
                { "timeMs": 600, "value": 1, "easing": "linear" }
            ],
            "opacity": [
                { "timeMs": 0, "value": 0, "easing": "easeOutExpo" },
                { "timeMs": 400, "value": 1, "easing": "linear" }
            ],
            "y": [
                { "timeMs": 0, "value": 78, "easing": "easeOutExpo" },
                { "timeMs": 500, "value": 68, "easing": "linear" }
            ],
            "rotation": [
                { "timeMs": 0, "value": -8, "easing": "easeInOut" },
                { "timeMs": 600, "value": 0, "easing": "linear" }
            ]
        })).expect("keyframes json");
        let start = 0.2;
        let scale_factor = format!("max(0,{})", keyframe_expression(&keyframes.scale, "t", start).unwrap());
        let opacity_factor = format!("clip({},0,1)", keyframe_expression(&keyframes.opacity, "t", start).unwrap());
        let target_y = format!("({})*19.2", keyframe_expression(&keyframes.y, "t", start).unwrap());
        let rotation = keyframe_expression(&keyframes.rotation, "t", start);

        let mut parts = vec!["color=c=black:s=1080x1920:r=30:d=1.2[base0]".to_string()];
        // Camada sem rotação.
        let scale_expr = ffmpeg_escape_expression(&format!("(0.35+0.65*(1-pow(1-clip((t-{start})/0.7,0,1),3)))*({scale_factor})"));
        let alpha_expr = ffmpeg_escape_expression(&opacity_factor);
        let y_expr = ffmpeg_escape_expression(&format!("({target_y})-text_h/2"));
        parts.push(format!(
            "[base0]drawtext=fontfile='{font}':text='TAKE':expansion=none:fontcolor=white:fontsize='max(1\\,120*({scale_expr}))':alpha='{alpha_expr}':x='540-text_w/2':y='{y_expr}':enable='between(t\\,0.2\\,1.2)'[textdraw0]"
        ));
        // Camada com rotação: fonte transparente, drawtext no centro, fecha
        // com finish_text_chain mirando x=50% e o y dos keyframes.
        parts.push(
            "color=c=0x00000000:s=1080x248:r=30:d=1,format=rgba,setpts=PTS-STARTPTS+0.2/TB[textsrc1]".to_string(),
        );
        parts.push(format!(
            "[textsrc1]drawtext=fontfile='{font}':text='TAKE A PICTURE':expansion=none:fontcolor=white:fontsize='max(1\\,84*({scale_expr}))':alpha='{alpha_expr}':x='540-text_w/2':y='124-text_h/2':enable='between(t\\,0.2\\,1.2)'[textdraw1]"
        ));
        let label = finish_text_chain(
            &mut parts, "textdraw1".to_string(), "textdraw0", 1, start, 1.2,
            rotation, "540", &target_y, 0.0, &[], (0.0, 0.0, 1080.0, 248.0),
        );
        parts.push(format!("[{label}]format=yuv420p[vout]"));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "36", "-f", "null", "-"])
            .output();
        let output = match result {
            Ok(output) => output,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => panic!("ffmpeg spawn failed: {error}"),
        };
        assert!(
            output.status.success(),
            "ffmpeg failed: {}",
            String::from_utf8_lossy(&output.stderr),
        );
    }
}
