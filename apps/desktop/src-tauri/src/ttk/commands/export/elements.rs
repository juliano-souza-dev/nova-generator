//! FFmpeg rendering of motion-graphics elements (title, lower third, shapes,
//! progress bar) with optional neon glow.
//!
//! Geometry/animation mirror the editor preview
//! (`features/motion-graphics/elements.ts` + `ElementPreview.tsx`): `x`/`y`
//! are the element center in percent of the 1080x1920 canvas, sizes are
//! canvas pixels, entrance easing is easeOutCubic and the slide distance
//! formula is shared. Each element is rendered on its own transparent source
//! (drawtext for text, geq alpha masks for shapes/bars) so fade/slide/pop and
//! the glow (alphaextract + gblur + alphamerge tint) compose uniformly, then
//! overlaid on the main chain inside its time window. The progress bar is
//! drawn directly with drawbox over the whole video.
//!
//! Text goes through `textfile=` + `expansion=none`, so accents, `:`, quotes
//! and `%` in pt-BR text are rendered literally with no escaping pitfalls.

use super::backgrounds::{
    gradient_lum_expr, gradient_lut_exprs, grid_overlay_xy, grid_tile_mask_expr,
    particle_disc_alpha_expr, particle_overlay_xy, particle_params, three_center,
    three_lut_expr, three_orb_base_mask, three_particle_overlay_xy, three_particles,
    three_px_per_unit, three_rings_mask, three_wave_color, three_wave_lines,
    ExportBackground, ThreeLayer, MAX_EXPORT_PARTICLES,
};
use super::captions::{estimate_text_width, ffmpeg_escape_expression, ffmpeg_escape_filter_path};
use super::effects::{apply_effects, effective_stroke, effects_padding, EffectsContext, ExportEffect};
use super::expressions::{expression_value, has_enabled_expression, ExportExpression};
use super::keyframes::{keyframe_expression, ExportKeyframes};
use super::parenting::{chain_has_rotation, parent_expressions, ExportParentNull};
use super::shapes::{vector_geq_expressions, ExportVectorShape};
use std::path::PathBuf;

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportMotionElement {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    start_ms: u64,
    #[serde(default)]
    end_ms: u64,
    #[serde(default = "default_center")]
    x: f64,
    #[serde(default = "default_center")]
    y: f64,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    font_size: u32,
    #[serde(default)]
    color: String,
    #[serde(default)]
    accent_color: String,
    #[serde(default)]
    background_color: String,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(default)]
    shape: String,
    #[serde(default)]
    entrance: String,
    #[serde(default = "default_entrance_duration")]
    entrance_duration_ms: u64,
    #[serde(default)]
    progress_position: String,
    #[serde(default)]
    glow_enabled: bool,
    #[serde(default)]
    glow_color: String,
    #[serde(default)]
    glow_radius: u32,
    #[serde(default)]
    glow_intensity: f64,
    #[serde(default)]
    glow_pulse: bool,
    /// Keyframes com easing (relativos ao início); barra de progresso ignora.
    #[serde(default)]
    keyframes: ExportKeyframes,
    /// Efeitos empilháveis (effects.ts/effects.rs); barra ignora.
    #[serde(default)]
    effects: Vec<ExportEffect>,
    /// Shape layer vetorial + trim paths (shapes.ts/shapes.rs); só "shape".
    #[serde(default)]
    vector: Option<ExportVectorShape>,
    /// Parenting (parenting.ts/parenting.rs): cadeia de nulos do pai.
    #[serde(default)]
    parent_chain: Vec<ExportParentNull>,
    /// Expressões (expressions.ts/expressions.rs); barra ignora.
    #[serde(default)]
    expressions: Vec<ExportExpression>,
    /// Fundo animado (backgrounds.ts/backgrounds.rs); só "background".
    #[serde(default)]
    background: Option<ExportBackground>,
}

impl ExportMotionElement {
    pub(super) fn is_progress_bar(&self) -> bool { self.kind == "progress-bar" }
    pub(super) fn is_null(&self) -> bool { self.kind == "null" }
    pub(super) fn has_rotation_keyframes(&self) -> bool {
        self.keyframes.has_rotation()
            || has_enabled_expression(&self.expressions, "rotation")
            || chain_has_rotation(&self.parent_chain)
    }
    pub(super) fn end_ms(&self) -> u64 { self.end_ms }
}

fn default_center() -> f64 { 50.0 }

/// Posição base do elemento em % (clampada como o centro em px).
fn fmt_pct(value: f64) -> String {
    format!("{:.6}", value.clamp(0.0, 100.0))
}
fn default_opacity() -> f64 { 1.0 }
fn default_entrance_duration() -> u64 { 600 }

pub(super) struct ElementFilterOutput {
    pub parts: Vec<String>,
    pub label: String,
    /// (path, content) pairs the caller must write before running FFmpeg.
    pub text_files: Vec<(PathBuf, String)>,
    pub required_filters: Vec<&'static str>,
}

/// Same Arial Bold the text-layer export uses on Windows; falls back to
/// common bold sans fonts elsewhere so exports/tests also work off Windows.
pub(super) fn resolve_element_font_file() -> String {
    let candidates = [
        "C:/Windows/Fonts/arialbd.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    ];
    for candidate in candidates {
        if std::path::Path::new(candidate).is_file() {
            return ffmpeg_escape_filter_path(std::path::Path::new(candidate));
        }
    }
    ffmpeg_escape_filter_path(std::path::Path::new(candidates[0]))
}

pub(super) fn hex_rgb_pub(color: &str, fallback: (u8, u8, u8)) -> (u8, u8, u8) {
    let raw = color.trim().trim_start_matches('#');
    if raw.len() == 6 {
        if let Ok(value) = u32::from_str_radix(raw, 16) {
            return (((value >> 16) & 0xFF) as u8, ((value >> 8) & 0xFF) as u8, (value & 0xFF) as u8);
        }
    }
    fallback
}

pub(super) fn hex_ffmpeg(color: &str, fallback: (u8, u8, u8)) -> String {
    let (red, green, blue) = hex_rgb_pub(color, fallback);
    format!("0x{red:02x}{green:02x}{blue:02x}")
}

/// Mirrors `parseHighlightedText` in elements.ts: `*trecho*` = highlighted,
/// unmatched `*` and `**` stay literal, adjacent same-style runs merge.
fn parse_highlight_segments(text: &str) -> Vec<(String, bool)> {
    let chars: Vec<char> = text.chars().collect();
    let mut segments: Vec<(String, bool)> = Vec::new();
    let mut current = String::new();
    let mut highlighted = false;
    let push = |current: &mut String, highlighted: bool, segments: &mut Vec<(String, bool)>| {
        if current.is_empty() { return; }
        if let Some(last) = segments.last_mut() {
            if last.1 == highlighted {
                last.0.push_str(current);
                current.clear();
                return;
            }
        }
        segments.push((std::mem::take(current), highlighted));
    };
    for (index, char) in chars.iter().enumerate() {
        if *char == '*' {
            if !highlighted {
                if !chars[index + 1..].contains(&'*') {
                    current.push('*');
                    continue;
                }
                push(&mut current, highlighted, &mut segments);
                highlighted = true;
                continue;
            }
            if current.is_empty() {
                highlighted = false;
                current = "**".to_string();
                continue;
            }
            push(&mut current, highlighted, &mut segments);
            highlighted = false;
            continue;
        }
        current.push(*char);
    }
    push(&mut current, highlighted, &mut segments);
    if segments.is_empty() { segments.push((String::new(), false)); }
    segments
}

/// Wraps highlighted text into lines of (run, highlighted) using estimated
/// glyph widths. Run positions derive from the same estimates, so spacing may
/// drift slightly from the preview but highlighted words never ghost/overlap
/// a base copy.
fn wrap_highlighted_lines(text: &str, font_size: u32, max_width: f64) -> Vec<Vec<(String, bool)>> {
    let mut lines: Vec<Vec<(String, bool)>> = Vec::new();
    for paragraph in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let mut words: Vec<(String, bool)> = Vec::new();
        for (segment, highlighted) in parse_highlight_segments(paragraph) {
            for word in segment.split_whitespace() {
                // Break over-long tokens so they cannot overflow the frame.
                let mut chunk = String::new();
                for char in word.chars() {
                    let candidate = format!("{chunk}{char}");
                    if !chunk.is_empty() && estimate_text_width(&candidate, font_size) > max_width {
                        words.push((std::mem::take(&mut chunk), highlighted));
                    }
                    chunk.push(char);
                }
                if !chunk.is_empty() { words.push((chunk, highlighted)); }
            }
        }
        if words.is_empty() {
            lines.push(Vec::new());
            continue;
        }
        let space_width = estimate_text_width(" ", font_size);
        let mut line: Vec<(String, bool)> = Vec::new();
        let mut line_width = 0.0;
        for (word, highlighted) in words {
            let word_width = estimate_text_width(&word, font_size);
            let extra = if line.is_empty() { word_width } else { space_width + word_width };
            if !line.is_empty() && line_width + extra > max_width {
                lines.push(std::mem::take(&mut line));
                line_width = 0.0;
            }
            if !line.is_empty() { line_width += space_width; }
            line_width += word_width;
            if let Some(last) = line.last_mut() {
                if last.1 == highlighted {
                    last.0.push(' ');
                    last.0.push_str(&word);
                    continue;
                }
            }
            line.push((word, highlighted));
        }
        if !line.is_empty() { lines.push(line); }
    }
    if lines.is_empty() { lines.push(Vec::new()); }
    lines
}

fn line_width(line: &[(String, bool)], font_size: u32) -> f64 {
    let space_width = estimate_text_width(" ", font_size);
    line.iter().enumerate().map(|(index, (run, _))| {
        estimate_text_width(run, font_size) + if index + 1 < line.len() { space_width } else { 0.0 }
    }).sum()
}

/// Slide travel distance in canvas pixels; same formula as the preview.
fn slide_distance_px(element: &ExportMotionElement) -> f64 {
    if element.kind == "title" { return 200.0; }
    (element.width as f64 * 0.55).clamp(160.0, 560.0).round()
}

struct Builder<'a> {
    parts: Vec<String>,
    text_files: Vec<(PathBuf, String)>,
    required: Vec<&'static str>,
    font_file: &'a str,
    counter: usize,
}

impl<'a> Builder<'a> {
    fn label(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}{}", self.counter)
    }

    fn require(&mut self, filter: &'static str) {
        if !self.required.contains(&filter) { self.required.push(filter); }
    }

    fn text_file(&mut self, content: &str) -> String {
        let path = std::env::temp_dir()
            .join(format!("framelab-element-text-{}.txt", uuid::Uuid::new_v4()));
        self.text_files.push((path.clone(), content.to_string()));
        ffmpeg_escape_filter_path(&path)
    }

    /// drawtext filters for wrapped highlighted lines inside a source box.
    /// `center_x`/`center_y` are box coordinates; lines are centered.
    fn drawtext_lines(
        &mut self,
        source_label: &str,
        lines: &[Vec<(String, bool)>],
        element: &ExportMotionElement,
        center_x: f64,
        center_y: f64,
        line_height_factor: f64,
    ) -> String {
        // Contorno (stroke) só no título; faixa não aceita (ops/UI barram).
        let stroke_part = if element.kind == "title" {
            effective_stroke(&element.effects)
                .map(|(width, color)| format!(":borderw={width:.1}:bordercolor={color}"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        let font_size = element.font_size.clamp(18, 180);
        let line_height = font_size as f64 * line_height_factor;
        let total_height = line_height * lines.len() as f64;
        let space_width = estimate_text_width(" ", font_size);
        let mut current = source_label.to_string();
        for (line_index, line) in lines.iter().enumerate() {
            let mut cursor = center_x - line_width(line, font_size) / 2.0;
            let line_top = center_y - total_height / 2.0 + line_index as f64 * line_height;
            for (run, highlighted) in line {
                if run.trim().is_empty() {
                    cursor += estimate_text_width(run, font_size) + space_width;
                    continue;
                }
                let color = if *highlighted {
                    hex_ffmpeg(&element.accent_color, (0xFF, 0xD2, 0x3F))
                } else {
                    hex_ffmpeg(&element.color, (0xFF, 0xFF, 0xFF))
                };
                let text_file = self.text_file(run);
                let next = self.label("mgtext");
                self.require("drawtext");
                self.parts.push(format!(
                    "[{current}]drawtext=fontfile='{font}':textfile='{text_file}':expansion=none:fontcolor={color}:fontsize={font_size}{stroke_part}:x={cursor:.1}:y='{line_top:.1}+({line_height:.1}-text_h)/2'[{next}]",
                    font = self.font_file,
                ));
                current = next;
                cursor += estimate_text_width(run, font_size) + space_width;
            }
        }
        current
    }

    /// Wraps an element source with glow (optional), entrance animation and
    /// the timed overlay onto `previous`. Returns the new chain label.
    fn composite(
        &mut self,
        previous: &str,
        source_label: &str,
        element: &ExportMotionElement,
        box_width: u32,
        box_height: u32,
        anchor_x_fraction: f64,
        _center_x: f64,
        _center_y: f64,
        mask_box: (f64, f64, f64, f64),
    ) -> String {
        let start = element.start_ms as f64 / 1000.0;
        let end = element.end_ms as f64 / 1000.0;
        let duration = (element.entrance_duration_ms.clamp(100, 5000) as f64 / 1000.0)
            .min((end - start).max(0.001));
        let mut current = source_label.to_string();

        let glow = element.glow_enabled && element.glow_radius > 0 && element.glow_intensity > 0.0;
        if glow {
            let main_label = self.label("mgmain");
            let glow_source = self.label("mggsrc");
            self.require("split");
            self.parts.push(format!("[{current}]split[{main_label}][{glow_source}]"));
            let glow_color_label = self.label("mggcol");
            self.parts.push(format!(
                "color=c={}:s={box_width}x{box_height}:r=30:d={:.3},format=rgba[{glow_color_label}]",
                hex_ffmpeg(&element.glow_color, (0x22, 0xD3, 0xEE)),
                end - start,
            ));
            let glow_alpha = self.label("mgga");
            let sigma = (element.glow_radius as f64 / 2.0).clamp(1.0, 40.0);
            self.require("alphaextract");
            self.require("gblur");
            self.parts.push(format!("[{glow_source}]format=rgba,alphaextract,gblur=sigma={sigma:.1}[{glow_alpha}]"));
            let glow_label = self.label("mgglow");
            let intensity = element.glow_intensity.clamp(0.0, 1.0);
            let pulse = if element.glow_pulse {
                self.require("geq");
                ",geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*(0.75+0.25*sin(2*PI*T/1.6))'"
            } else { "" };
            self.require("alphamerge");
            self.require("colorchannelmixer");
            self.parts.push(format!(
                "[{glow_color_label}][{glow_alpha}]alphamerge,colorchannelmixer=aa={intensity:.3}{pulse}[{glow_label}]"
            ));
            let base_label = self.label("mggbase");
            self.parts.push(format!(
                "color=c=0x00000000:s={box_width}x{box_height}:r=30:d={:.3},format=rgba[{base_label}]",
                end - start,
            ));
            let with_glow = self.label("mgwithglow");
            self.parts.push(format!(
                "[{base_label}][{glow_label}]overlay=0:0:format=auto:eof_action=pass:shortest=0[{with_glow}]"
            ));
            let combined = self.label("mgcombined");
            self.parts.push(format!(
                "[{with_glow}][{main_label}]overlay=0:0:format=auto:eof_action=pass:shortest=0[{combined}]"
            ));
            current = combined;
        }

        // Efeitos empilháveis depois do glow legado, antes da
        // entrada/keyframes (escala/rotação transformam o resultado,
        // como o filter+transform do preview).
        if !element.effects.is_empty() {
            let ctx = EffectsContext {
                box_width,
                box_height,
                duration_seconds: (end - start).max(0.001),
                time_offset_seconds: 0.0,
                mask_box,
                label_prefix: "mgfx".into(),
            };
            current = apply_effects(
                &mut self.parts, &mut self.required, &current,
                &element.effects, &ctx, &mut self.counter,
            );
        }

        // Entrance + keyframes on the source (its timestamps start at 0, so
        // keyframe times are already relative). Composition mirrors the
        // preview: pop scale and fade opacity multiply the keyframe
        // scale/opacity, slide displacement adds to the keyframe x/y.
        // Filter order matters: geq (opacity) and rotate reject input size
        // changes, so they run before the per-frame scale.
        let eased_source = format!("(1-pow(1-clip(t/{duration:.6},0,1),3))");
        let animated = self.label("mganim");
        let mut source_filter = String::new();
        if element.entrance == "fade" {
            self.require("fade");
            source_filter.push_str(&format!("fade=t=in:st=0:d={duration:.6}:alpha=1,"));
        }
        // Parenting: a fonte começa em 0, então o tempo absoluto é
        // t + start (offset). Opacidade/escala/rotação do pai compõem com
        // as do elemento; o centro/slide compõem no overlay (tempo main).
        let parent_source = parent_expressions(&element.parent_chain, "t", start);
        let parent_source_geq = parent_expressions(&element.parent_chain, "T", start);
        let own_opacity = if element.keyframes.opacity.is_empty()
            && !has_enabled_expression(&element.expressions, "opacity")
        {
            None
        } else {
            Some(format!(
                "clip({},0,1)",
                expression_value(
                    &element.expressions,
                    "opacity",
                    keyframe_expression(&element.keyframes.opacity, "T", 0.0)
                        .unwrap_or_else(|| "1".to_string()),
                    "T",
                    0.0,
                )
            ))
        };
        let total_opacity = match (own_opacity, parent_source_geq.as_ref()) {
            (Some(own), Some(parent)) => Some(format!("({own})*({})", parent.opacity)),
            (Some(own), None) => Some(own),
            (None, Some(parent)) => Some(parent.opacity.clone()),
            (None, None) => None,
        };
        if let Some(opacity) = total_opacity {
            self.require("geq");
            let opacity = ffmpeg_escape_expression(&opacity);
            source_filter.push_str(&format!(
                "format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*({opacity})',"
            ));
        }
        let own_rotation_source = if element.keyframes.rotation.is_empty()
            && !has_enabled_expression(&element.expressions, "rotation")
        {
            None
        } else {
            Some(expression_value(
                &element.expressions,
                "rotation",
                keyframe_expression(&element.keyframes.rotation, "t", 0.0)
                    .unwrap_or_else(|| "0".to_string()),
                "t",
                0.0,
            ))
        };
        let rotation_deg = match (
            own_rotation_source,
            parent_source.as_ref().and_then(|parent| parent.rotation.clone()),
        ) {
            (Some(own), Some(parent)) => Some(format!("({own})+({parent})")),
            (Some(own), None) => Some(own),
            (None, parent) => parent,
        };
        let (mut scale_box_width, mut scale_box_height) = (box_width, box_height);
        if let Some(rotation) = &rotation_deg {
            self.require("rotate");
            let angle = ffmpeg_escape_expression(&format!("({rotation})*PI/180"));
            let diagonal = ((box_width as f64).powi(2) + (box_height as f64).powi(2)).sqrt().ceil() as u32;
            source_filter.push_str(&format!(
                "format=rgba,rotate=a='{angle}':ow={diagonal}:oh={diagonal}:c=0x00000000,"
            ));
            scale_box_width = diagonal;
            scale_box_height = diagonal;
        }
        let entrance_scale = if element.entrance == "pop" {
            Some(format!("0.35+0.65*{eased_source}"))
        } else {
            None
        };
        let keyframe_scale = if element.keyframes.scale.is_empty()
            && !has_enabled_expression(&element.expressions, "scale")
        {
            None
        } else {
            Some(format!(
                "max(0,{})",
                expression_value(
                    &element.expressions,
                    "scale",
                    keyframe_expression(&element.keyframes.scale, "t", 0.0)
                        .unwrap_or_else(|| "1".to_string()),
                    "t",
                    0.0,
                )
            ))
        };
        let parent_scale = parent_source.as_ref().map(|parent| parent.scale.clone());
        if entrance_scale.is_some() || keyframe_scale.is_some() || parent_scale.is_some() {
            self.require("scale");
            let mut factor = match (entrance_scale, keyframe_scale) {
                (Some(entrance), Some(keyframe)) => format!("({entrance})*({keyframe})"),
                (Some(entrance), None) => format!("({entrance})"),
                (None, Some(keyframe)) => format!("({keyframe})"),
                (None, None) => "1".to_string(),
            };
            if let Some(parent) = parent_scale {
                factor = format!("({factor})*({parent})");
            }
            let factor = ffmpeg_escape_expression(&factor);
            source_filter.push_str(&format!(
                "scale=w='max(2\\,{scale_box_width}*({factor}))':h='max(2\\,{scale_box_height}*({factor}))':eval=frame,"
            ));
        }
        self.parts.push(format!(
            "[{current}]{source_filter}setpts=PTS-STARTPTS+{start:.6}/TB[{animated}]"
        ));

        // Timed overlay; slide offsets and keyframe x/y use main-timeline
        // time. Keyframe x/y replace the anchor center; with rotation the
        // anchor point offset from the box center rotates with the content,
        // so the overlay position compensates it (scaled by keyframe scale).
        let eased_main = format!("(1-pow(1-clip((t-{start:.6})/{duration:.6},0,1),3))");
        let slide = slide_distance_px(element);
        let design_center_x_expr = format!(
            "({})*10.8",
            expression_value(
                &element.expressions,
                "x",
                keyframe_expression(&element.keyframes.x, "t", start)
                    .unwrap_or_else(|| fmt_pct(element.x)),
                "t",
                start,
            )
        );
        let design_center_y_expr = format!(
            "({})*19.2",
            expression_value(
                &element.expressions,
                "y",
                keyframe_expression(&element.keyframes.y, "t", start)
                    .unwrap_or_else(|| fmt_pct(element.y)),
                "t",
                start,
            )
        );
        // Centro final = transform dos pais sobre o centro de design.
        let parent_main = parent_expressions(&element.parent_chain, "t", 0.0);
        let (center_x_expr, center_y_expr) = match &parent_main {
            Some(parent) => parent.transform_point(&design_center_x_expr, &design_center_y_expr),
            None => (design_center_x_expr, design_center_y_expr),
        };
        let (mut x_expr, mut y_expr) = if rotation_deg.is_some() {
            let own_rotation = if element.keyframes.rotation.is_empty()
                && !has_enabled_expression(&element.expressions, "rotation")
            {
                None
            } else {
                Some(expression_value(
                    &element.expressions,
                    "rotation",
                    keyframe_expression(&element.keyframes.rotation, "t", start)
                        .unwrap_or_else(|| "0".to_string()),
                    "t",
                    start,
                ))
            };
            let parent_rotation = parent_main
                .as_ref()
                .and_then(|parent| parent.rotation.clone());
            let total_rotation = match (own_rotation, parent_rotation) {
                (Some(own), Some(parent)) => format!("({own})+({parent})"),
                (Some(own), None) => own,
                (None, Some(parent)) => parent,
                (None, None) => "0".to_string(),
            };
            let theta = format!("({total_rotation})*PI/180");
            let anchor_offset_x = (anchor_x_fraction - 0.5) * box_width as f64;
            let keyframe_factor = format!(
                "max(0,{})",
                expression_value(
                    &element.expressions,
                    "scale",
                    keyframe_expression(&element.keyframes.scale, "t", start)
                        .unwrap_or_else(|| "1".to_string()),
                    "t",
                    start,
                )
            );
            // The anchor offset scales with entrance pop too, not only
            // keyframes — and with the parent scale.
            let mut scale_factor = if element.entrance == "pop" {
                format!("(0.35+0.65*{eased_main})*({keyframe_factor})")
            } else {
                keyframe_factor
            };
            if let Some(parent) = &parent_main {
                scale_factor = format!("({scale_factor})*({})", parent.scale);
            }
            (
                format!("({center_x_expr})-overlay_w/2-({anchor_offset_x:.1})*({scale_factor})*cos({theta})"),
                format!("({center_y_expr})-overlay_h/2-({anchor_offset_x:.1})*({scale_factor})*sin({theta})"),
            )
        } else {
            (
                format!("({center_x_expr})-overlay_w*{anchor_x_fraction:.4}"),
                format!("({center_y_expr})-overlay_h/2"),
            )
        };
        // Slide de entrada é deslocamento local: gira/escala com o pai.
        let slide_vector = match element.entrance.as_str() {
            "slide-left" => Some((format!("-(1-{eased_main})*{slide:.0}"), "0".to_string())),
            "slide-up" => Some(("0".to_string(), format!("(1-{eased_main})*{slide:.0}"))),
            _ => None,
        };
        if let Some((slide_x, slide_y)) = slide_vector {
            let (slide_x, slide_y) = match &parent_main {
                Some(parent) => parent.transform_vector(&slide_x, &slide_y),
                None => (slide_x, slide_y),
            };
            x_expr = format!("({x_expr})+({slide_x})");
            y_expr = format!("({y_expr})+({slide_y})");
        }
        let next = self.label("mgel");
        self.require("overlay");
        self.parts.push(format!(
            "[{previous}][{animated}]overlay=x='{}':y='{}':format=auto:eof_action=pass:shortest=0:enable='{}'[{next}]",
            ffmpeg_escape_expression(&x_expr),
            ffmpeg_escape_expression(&y_expr),
            ffmpeg_escape_expression(&format!("gte(t,{start:.6})*lt(t,{end:.6})")),
        ));
        next
    }

    /// Element sources are static (drawtext/geq masks never change between
    /// frames), so they are rendered as a single frame and looped to the
    /// element duration. Without this, `geq` re-evaluates its per-pixel
    /// expression at 30 fps for the whole window — measured ~35 s vs ~9 s
    /// for a 10 s lower-third-sized mask. Entrance/glow animation happens
    /// afterwards in `composite`, on the looped stream, unchanged.
    fn freeze_static(&mut self, source_label: &str, element: &ExportMotionElement) -> String {
        let duration = (element.end_ms - element.start_ms) as f64 / 1000.0;
        let frozen = self.label("mgfrozen");
        self.require("loop");
        self.require("trim");
        self.require("setpts");
        self.parts.push(format!(
            "[{source_label}]loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)[{frozen}]"
        ));
        frozen
    }

    fn glow_padding(&self, element: &ExportMotionElement) -> u32 {
        let legacy = if element.glow_enabled && element.glow_radius > 0 {
            ((element.glow_radius as f64 * 1.6).ceil() as u32 + 8).min(160)
        } else {
            8
        };
        legacy.max(effects_padding(&element.effects))
    }

    fn opacity_filter(&mut self, element: &ExportMotionElement) -> String {
        let opacity = element.opacity.clamp(0.0, 1.0);
        if opacity < 0.999 {
            self.require("colorchannelmixer");
            format!(",colorchannelmixer=aa={opacity:.3}")
        } else {
            String::new()
        }
    }

    fn title(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        let font_size = element.font_size.clamp(18, 180);
        let lines = wrap_highlighted_lines(&element.text, font_size, (element.width.clamp(40, 810) as f64 - 64.0).max(120.0));
        let pad = self.glow_padding(element);
        let box_width = 1080u32;
        let text_height = (font_size as f64 * 1.12 * lines.len() as f64).ceil() as u32;
        let box_height = text_height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let source = self.label("mgtitle");
        self.parts.push(format!(
            // Single static frame; freeze_static loops it to full duration.
            "color=c=0x00000000:s={box_width}x{box_height}:r=30:d=0.033,format=rgba[{source}]"
        ));
        let drawn = self.drawtext_lines(&source, &lines, element, center_x, box_height as f64 / 2.0, 1.12);
        let faded = self.label("mgtitleop");
        let opacity = self.opacity_filter(element);
        self.parts.push(format!("[{drawn}]format=rgba{opacity}[{faded}]"));
        let frozen = self.freeze_static(&faded, element);
        let mask_box = (center_x - element.width.clamp(40, 810) as f64 / 2.0, pad as f64, element.width.clamp(40, 810) as f64, text_height as f64);
        self.composite(previous, &frozen, element, box_width, box_height, center_x / 1080.0, center_x, center_y, mask_box)
    }

    fn lower_third(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        let width = element.width.clamp(40, 810);
        let height = element.height.clamp(24, 1920);
        let pad = self.glow_padding(element);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let (red, green, blue) = hex_rgb_pub(&element.background_color, (0x6D, 0x28, 0xD9));
        let radius = 18.0f64.min(height as f64 / 2.0);
        let inside = rounded_rect_test(pad as f64, pad as f64, width as f64, height as f64, radius);
        let source = self.label("mglower");
        self.require("geq");
        self.parts.push(format!(
            "color=c=0x00000000:s={box_width}x{box_height}:r=30:d=0.033,format=rgba,geq=r={red}:g={green}:b={blue}:a='if({inside}\\,255\\,0)'[{source}]",
        ));
        // Accent stripe, then text, then re-clip to the rounded bar.
        let striped = self.label("mgstripe");
        self.require("drawbox");
        self.parts.push(format!(
            "[{source}]drawbox=x={pad}:y={pad}:w=14:h={height}:color={}@1:t=fill[{striped}]",
            hex_ffmpeg(&element.accent_color, (0xFF, 0xD2, 0x3F)),
        ));
        let font_size = element.font_size.clamp(18, 180);
        let text_max_width = (width as f64 - 14.0 - 72.0).max(80.0);
        let lines = wrap_highlighted_lines(&element.text, font_size, text_max_width);
        let text_center_x = pad as f64 + 14.0 + (width as f64 - 14.0) / 2.0;
        let drawn = self.drawtext_lines(&striped, &lines, element, text_center_x, box_height as f64 / 2.0, 1.15);
        let clipped = self.label("mglowerclip");
        let opacity = self.opacity_filter(element);
        self.parts.push(format!(
            "[{drawn}]geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='if({inside}\\,alpha(X\\,Y)\\,0)'{opacity}[{clipped}]"
        ));
        let frozen = self.freeze_static(&clipped, element);
        let mask_box = (pad as f64, pad as f64, width as f64, height as f64);
        self.composite(previous, &frozen, element, box_width, box_height, 0.5, center_x, center_y, mask_box)
    }

    fn shape(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        if let Some(vector) = &element.vector {
            return self.vector_shape(previous, element, vector);
        }
        let width = element.width.clamp(8, 1080);
        let height = element.height.clamp(4, 1920);
        let pad = self.glow_padding(element);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let (red, green, blue) = hex_rgb_pub(&element.color, (0x65, 0xD6, 0xC0));
        let (x0, y0, w, h) = (pad as f64, pad as f64, width as f64, height as f64);
        let (cx, cy) = (x0 + w / 2.0, y0 + h / 2.0);
        let inside = match element.shape.as_str() {
            "circle" => format!(
                "lte(pow(X-{cx:.1}\\,2)/{:.1}+pow(Y-{cy:.1}\\,2)/{:.1}\\,1)",
                (w / 2.0).powi(2), (h / 2.0).powi(2),
            ),
            "line" | "underline" => format!(
                "lte(pow(max(abs(X-{cx:.1})-{:.1}\\,0)\\,2)+pow(Y-{cy:.1}\\,2)\\,{:.1})",
                (w / 2.0 - h / 2.0).max(0.0), (h / 2.0).powi(2),
            ),
            "arrow" => {
                let shaft = format!(
                    "gte(X\\,{x0:.1})*lte(X\\,{:.1})*lte(abs(Y-{cy:.1})\\,{:.1})",
                    x0 + w * 0.60, h * 0.18,
                );
                let head = format!(
                    "gte(X\\,{:.1})*lte(X\\,{:.1})*lte(abs(Y-{cy:.1})\\,({:.1})*({:.1}-X)/{:.1})",
                    x0 + w * 0.52, x0 + w, h / 2.0, x0 + w, w * 0.48,
                );
                format!("gt(({shaft})+({head})\\,0)")
            }
            _ => rounded_rect_test(x0, y0, w, h, 28.0f64.min(h / 2.0).min(w / 2.0)),
        };
        let source = self.label("mgshape");
        self.require("geq");
        let opacity = self.opacity_filter(element);
        self.parts.push(format!(
            "color=c=0x00000000:s={box_width}x{box_height}:r=30:d=0.033,format=rgba,geq=r={red}:g={green}:b={blue}:a='if({inside}\\,255\\,0)'{opacity}[{source}]",
        ));
        let frozen = self.freeze_static(&source, element);
        let mask_box = (pad as f64, pad as f64, width as f64, height as f64);
        self.composite(previous, &frozen, element, box_width, box_height, 0.5, center_x, center_y, mask_box)
    }

    /// Shape layer vetorial + trim paths (shapes.rs): fonte geq com a
    /// janela de trim em função de T. Trim animado roda geq só até o fim
    /// do desenho e clona o último frame (tpad) pelo resto da janela —
    /// sem isso o geq reavalia por pixel a 30 fps o elemento inteiro.
    /// Trim estático congela um frame, como as formas legadas. Glow,
    /// efeitos, entrada e keyframes compõem depois, sem mudança.
    fn vector_shape(
        &mut self,
        previous: &str,
        element: &ExportMotionElement,
        vector: &ExportVectorShape,
    ) -> String {
        let width = element.width.clamp(8, 1080);
        let height = element.height.clamp(4, 1920);
        let pad = self.glow_padding(element).max(vector.required_padding());
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let (red, green, blue, alpha) = vector_geq_expressions(
            &element.shape,
            vector,
            pad as f64,
            pad as f64,
            width as f64,
            height as f64,
        );
        let escape = ffmpeg_escape_expression;
        let source = self.label("mgvector");
        self.require("geq");
        let opacity = self.opacity_filter(element);
        let element_seconds = ((element.end_ms - element.start_ms) as f64 / 1000.0).max(0.034);
        let source_seconds = if vector.animated() {
            vector.animated_window_seconds(element_seconds)
        } else {
            0.033
        };
        self.parts.push(format!(
            "color=c=0x00000000:s={box_width}x{box_height}:r=30:d={source_seconds:.3},format=rgba,geq=r='{}':g='{}':b='{}':a='{}'{opacity}[{source}]",
            escape(&red), escape(&green), escape(&blue), escape(&alpha),
        ));
        let ready = if vector.animated() {
            let padded = self.label("mgvectorpad");
            self.require("trim");
            self.require("setpts");
            let clone = if source_seconds < element_seconds - 0.001 {
                self.require("tpad");
                format!("tpad=stop_mode=clone:stop_duration={:.3},", element_seconds - source_seconds)
            } else {
                String::new()
            };
            self.parts.push(format!(
                "[{source}]{clone}trim=duration={element_seconds:.3},setpts=N/(30*TB)[{padded}]"
            ));
            padded
        } else {
            self.freeze_static(&source, element)
        };
        let mask_box = (pad as f64, pad as f64, width as f64, height as f64);
        self.composite(previous, &ready, element, box_width, box_height, 0.5, center_x, center_y, mask_box)
    }

    /// Fundo animado (backgrounds.rs): estratégias baratas medidas no
    /// FFmpeg real (overlay por partícula, tile de grade deslizando,
    /// gradiente lum em 1/4 de resolução + lutrgb), base sólida
    /// opcional embaixo e composite comum (entrada, keyframes,
    /// efeitos, pai). Glow não se aplica ao fundo. Tempos das fontes
    /// começam em 0 = relativo ao elemento, igual ao preview.
    fn background(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        let spec = element
            .background
            .clone()
            .unwrap_or_else(|| serde_json::from_value(serde_json::json!({})).expect("background default"))
            .normalized();
        let width = element.width.clamp(8, 1080);
        let height = element.height.clamp(4, 1920);
        let pad = effects_padding(&element.effects);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let duration = ((element.end_ms - element.start_ms) as f64 / 1000.0).max(0.034);
        let escape = ffmpeg_escape_expression;

        // Canvas da caixa: base sólida (baseOpacity > 0) ou
        // transparente (o clipe/quadro atrás aparece).
        let canvas = |builder: &mut Self| -> String {
            let label = builder.label("mgcanvas");
            let color = if spec.base_opacity > 0.001 {
                format!(
                    "{}@{:.3}",
                    hex_ffmpeg(&spec.base_color, (0xFF, 0xFF, 0xFF)),
                    spec.base_opacity.clamp(0.0, 1.0),
                )
            } else {
                "0x00000000".to_string()
            };
            builder.parts.push(format!(
                "color=c={color}:s={box_width}x{box_height}:r=30:d={duration:.3},format=rgba[{label}]"
            ));
            label
        };

        let ready = match spec.variant.as_str() {
            "gradient" => {
                // lum em 1/4 de resolução + lutrgb + scale (geometria
                // exata do preview, custo ~1,3 s por segundo de vídeo).
                let quarter_w = (width / 4).max(2);
                let quarter_h = (height / 4).max(2);
                let lum = gradient_lum_expr(&spec, quarter_w as f64, quarter_h as f64);
                let (lut_r, lut_g, lut_b) = gradient_lut_exprs(&spec);
                let alpha = if spec.gradient_opacity < 0.999 {
                    self.require("colorchannelmixer");
                    format!(",colorchannelmixer=aa={:.3}", spec.gradient_opacity.clamp(0.0, 1.0))
                } else {
                    String::new()
                };
                let mark = self.label("mggrad");
                self.require("geq");
                self.require("lutrgb");
                self.require("scale");
                self.require("pad");
                self.parts.push(format!(
                    "color=c=black:s={quarter_w}x{quarter_h}:r=30:d={duration:.3},format=gray,geq=lum='{}',format=rgb24,lutrgb=r='{}':g='{}':b='{}',scale={width}:{height},format=rgba{alpha},pad={box_width}:{box_height}:{pad}:{pad}:color=0x00000000[{mark}]",
                    escape(&lum), escape(&lut_r), escape(&lut_g), escape(&lut_b),
                ));
                if spec.base_opacity > 0.001 {
                    let base = canvas(self);
                    let combined = self.label("mgwithbase");
                    self.require("overlay");
                    self.parts.push(format!(
                        "[{base}][{mark}]overlay=0:0:format=auto:eof_action=pass:shortest=0[{combined}]"
                    ));
                    combined
                } else {
                    mark
                }
            }
            "grid" => {
                // Tile estático (caixa + um espaçamento) deslizando.
                let spacing = spec.grid_spacing.ceil() as u32;
                let tile_w = box_width + spacing;
                let tile_h = box_height + spacing;
                let mask_label = self.label("mggridmask");
                self.require("geq");
                self.require("loop");
                self.require("trim");
                self.require("setpts");
                self.parts.push(format!(
                    "color=c=black:s={tile_w}x{tile_h}:r=30:d=0.033,format=gray,geq=lum='{}',loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)[{mask_label}]",
                    escape(&grid_tile_mask_expr(&spec)),
                ));
                let color_label = self.label("mggridcolor");
                self.parts.push(format!(
                    "color=c={}:s={tile_w}x{tile_h}:r=30:d={duration:.3},format=rgba[{color_label}]",
                    hex_ffmpeg(&spec.grid_color, (0xFF, 0xFF, 0xFF)),
                ));
                let tile = self.label("mggridtile");
                self.require("alphamerge");
                self.parts.push(format!("[{color_label}][{mask_label}]alphamerge[{tile}]"));
                let base = canvas(self);
                let (x, y) = grid_overlay_xy(&spec);
                // O tile nasce com linhas em múltiplos do espaçamento;
                // desloca pelo pad para alinhar com a caixa do elemento.
                let combined = self.label("mggrid");
                self.require("overlay");
                self.parts.push(format!(
                    "[{base}][{tile}]overlay=x='{}+{pad}':y='{}+{pad}':format=auto:eof_action=pass:shortest=0[{combined}]",
                    escape(&x), escape(&y),
                ));
                combined
            }
            "three-rings" => {
                // Anéis concêntricos: máscara composta de um frame +
                // pulso/tilt como scale global da camada (crop mantém
                // a caixa; margem de 6% cobre o vale do pulso).
                let base = canvas(self);
                let (mask, layers) = three_rings_mask(&spec, (width / 2) as f64, (height / 2) as f64);
                let layer = self.three_composed_layer(mask, &layers, width, height, pad, duration);
                let pulsed = self.label("mgthree");
                self.require("scale");
                self.require("crop");
                self.parts.push(format!(
                    "[{layer}]scale=w='{:.1}*(1+0.03*sin(2*t))':h='{:.1}*(1+0.03*sin(2*t))*cos(0.22*sin(0.7*t))':eval=frame,crop={box_width}:{box_height}:x='(iw-{box_width})/2':y='(ih-{box_height})/2'[{pulsed}]",
                    box_width as f64 * 1.06,
                    box_height as f64 * 1.06,
                ));
                let combined = self.label("mgthree");
                self.require("overlay");
                self.parts.push(format!(
                    "[{base}][{pulsed}]overlay=0:0:format=auto:eof_action=pass:shortest=0[{combined}]"
                ));
                combined
            }
            "three-orb" => {
                // Orbe: base composta (núcleo + anéis orbitais +
                // latitudes) balançando no overlay + meridianos e
                // contorno como tiles de anel com scale em t
                // (varredura da esfera, pulso 1+0,045*sin(2,2t)).
                let base = canvas(self);
                let (mask, layers) = three_orb_base_mask(&spec, (width / 2) as f64, (height / 2) as f64);
                let layer = self.three_composed_layer(mask, &layers, width, height, pad, duration);
                let bob = 0.18 * three_px_per_unit(height as f64);
                let mut current = self.label("mgthree");
                self.require("overlay");
                self.parts.push(format!(
                    "[{base}][{layer}]overlay=x=0:y='{bob:.2}*sin(1.1*t)':format=auto:eof_action=pass:shortest=0[{current}]"
                ));
                let (cx, cy) = three_center(width as f64, height as f64);
                let radius = 2.1 * three_px_per_unit(height as f64);
                let disc = ((radius * 2.0).ceil() as u32) + 8;
                let (red, green, blue) = hex_rgb_pub(&spec.particle_color, (0xFF, 0x8A, 0x1E));
                // Contorno (largura fixa) + 6 meridianos varrendo.
                let mut widths: Vec<String> = vec![format!("{disc}*(1+0.045*sin(2.2*t))")];
                for k in 0..6 {
                    widths.push(format!(
                        "max(8,{disc}*abs(cos(0.45*t+{:.4}))*(1+0.045*sin(2.2*t)))",
                        k as f64 * std::f64::consts::PI / 6.0
                    ));
                }
                for width_expr in widths {
                    let tile = self.label("mgmeridian");
                    self.require("geq");
                    self.require("loop");
                    self.require("trim");
                    self.require("setpts");
                    self.require("scale");
                    self.parts.push(format!(
                        "color=c=0x00000000:s={disc}x{disc}:r=30:d=0.033,format=rgba,geq=r={red}:g={green}:b={blue}:a='{}',loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB),scale=w='{width_expr}':h='{disc}*(1+0.045*sin(2.2*t))':eval=frame[{tile}]",
                        escape(&format!(
                            "217*clip(2.5-abs(sqrt((X-{:.1})^2+(Y-{:.1})^2)-{radius:.2}),0,1)",
                            disc as f64 / 2.0,
                            disc as f64 / 2.0,
                        )),
                    ));
                    let next = self.label("mgthree");
                    self.require("overlay");
                    self.parts.push(format!(
                        "[{current}][{tile}]overlay=x='{:.2}-overlay_w/2':y='{:.2}+{bob:.2}*sin(1.1*t)-overlay_h/2':format=auto:eof_action=pass:shortest=0[{next}]",
                        cx + pad as f64,
                        cy + pad as f64,
                    ));
                    current = next;
                }
                current
            }
            "three-particles" => {
                // Nuvem 3D: discos com overlay em projeção
                // perspectiva (rotação Y + bob), seleção com teto em
                // backgrounds.rs::three_particles.
                let mut current = canvas(self);
                let (red, green, blue) = hex_rgb_pub(&spec.particle_color, (0xFF, 0x8A, 0x1E));
                for particle in three_particles(&spec, height as f64) {
                    let disc = (particle.diameter.ceil() as u32).max(2);
                    let disc_label = self.label("mgthreeparticle");
                    self.require("geq");
                    self.require("loop");
                    self.require("trim");
                    self.require("setpts");
                    self.parts.push(format!(
                        "color=c=0x00000000:s={disc}x{disc}:r=30:d=0.033,format=rgba,geq=r={red}:g={green}:b={blue}:a='{}',loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)[{disc_label}]",
                        escape(&particle_disc_alpha_expr(
                            particle.diameter / 2.0,
                            particle.alpha,
                            disc as f64,
                        )),
                    ));
                    let (x, y) = three_particle_overlay_xy(
                        &particle,
                        width as f64,
                        height as f64,
                        pad as f64,
                    );
                    let next = self.label("mgthree");
                    self.require("overlay");
                    self.parts.push(format!(
                        "[{current}][{disc_label}]overlay=x='{}':y='{}':format=auto:eof_action=pass:shortest=0[{next}]",
                        escape(&x),
                        escape(&y),
                    ));
                    current = next;
                }
                current
            }
            "three-wave" => {
                // Malha ondulando: barras da grade projetada
                // oscilando (fase/amplitude do deslocamento z),
                // cor azul do gradiente com alfa 0,5 do preview.
                let mut current = canvas(self);
                let color = hex_ffmpeg(&three_wave_color(&spec), (0x2F, 0xB9, 0xF0));
                for line in three_wave_lines(width as f64, height as f64) {
                    let bar = self.label("mgwavebar");
                    let (bar_w, bar_h) = if line.vertical { (3, height) } else { (width, 3) };
                    self.parts.push(format!(
                        "color=c={color}@0.5:s={bar_w}x{bar_h}:r=30:d={duration:.3},format=rgba[{bar}]"
                    ));
                    let wave = if line.cosine { "cos" } else { "sin" };
                    let offset = format!(
                        "{:.2}+{:.2}*{wave}({:.2}*t+{:.4})",
                        line.position + pad as f64,
                        line.amplitude,
                        line.frequency,
                        line.phase,
                    );
                    let (x, y) = if line.vertical {
                        (offset, format!("{pad}"))
                    } else {
                        (format!("{pad}"), offset)
                    };
                    let next = self.label("mgthree");
                    self.require("overlay");
                    self.parts.push(format!(
                        "[{current}][{bar}]overlay=x='{x}':y='{y}':format=auto:eof_action=pass:shortest=0[{next}]"
                    ));
                    current = next;
                }
                current
            }
            _ => {
                // Partículas: disco estático por partícula + overlay
                // com posição em função de t (teto do export).
                let mut current = canvas(self);
                let count = (spec.particle_count.round() as usize).min(MAX_EXPORT_PARTICLES);
                let (red, green, blue) = hex_rgb_pub(&spec.particle_color, (0x65, 0xA3, 0x0D));
                for index in 0..count {
                    let params = particle_params(&spec, index, width as f64, height as f64);
                    if params.alpha < 0.5 {
                        continue;
                    }
                    let disc = ((params.radius * 2.0).ceil() as u32).max(2);
                    let disc_label = self.label("mgparticle");
                    self.require("geq");
                    self.require("loop");
                    self.require("trim");
                    self.require("setpts");
                    self.parts.push(format!(
                        "color=c=0x00000000:s={disc}x{disc}:r=30:d=0.033,format=rgba,geq=r={red}:g={green}:b={blue}:a='{}',loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)[{disc_label}]",
                        escape(&particle_disc_alpha_expr(params.radius, params.alpha, disc as f64)),
                    ));
                    let (x, y) = particle_overlay_xy(
                        &spec, index, width as f64, height as f64, pad as f64,
                    );
                    let next = self.label("mgparticles");
                    self.require("overlay");
                    self.parts.push(format!(
                        "[{current}][{disc_label}]overlay=x='{}':y='{}':format=auto:eof_action=pass:shortest=0[{next}]",
                        escape(&x), escape(&y),
                    ));
                    current = next;
                }
                current
            }
        };

        let faded = self.label("mgbackgroundop");
        let opacity = self.opacity_filter(element);
        self.parts.push(format!("[{ready}]format=rgba{opacity}[{faded}]"));
        let mask_box = (pad as f64, pad as f64, width as f64, height as f64);
        // Glow desligado no fundo (normalize do TS já desliga; defesa).
        let mut element = element.clone();
        element.glow_enabled = false;
        self.composite(previous, &faded, &element, box_width, box_height, 0.5, center_x, center_y, mask_box)
    }

    /// Camada composta dos fundos 3D: máscara geq de UM frame em meia
    /// resolução (código por camada), cor/alfa por lutrgb/lut,
    /// alphamerge, scale pra caixa + pad dos efeitos, loop pela
    /// duração. Animar fica por conta de scale/overlay de quem chama
    /// — geq por frame com sqrt/trig custa >5 s/s (medido).
    fn three_composed_layer(
        &mut self,
        mask: String,
        layers: &[ThreeLayer],
        width: u32,
        height: u32,
        pad: u32,
        duration: f64,
    ) -> String {
        let escape = ffmpeg_escape_expression;
        let half_w = (width / 2).max(2);
        let half_h = (height / 2).max(2);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let channel = |pick: fn(&(u8, u8, u8)) -> u8| -> String {
            let first = layers
                .first()
                .map(|layer| pick(&hex_rgb_pub(&layer.color, (0, 0, 0))) as f64)
                .unwrap_or(0.0);
            three_lut_expr(layers, first, |layer| {
                pick(&hex_rgb_pub(&layer.color, (0, 0, 0))) as f64
            })
        };
        let lut_r = channel(|c| c.0);
        let lut_g = channel(|c| c.1);
        let lut_b = channel(|c| c.2);
        let lut_a = three_lut_expr(layers, 0.0, |layer| layer.alpha);
        let color_label = self.label("mgthreecolor");
        let alpha_label = self.label("mgthreealpha");
        let layer = self.label("mgthreelayer");
        for filter in ["geq", "split", "lutrgb", "lut", "alphamerge", "scale", "pad", "loop", "trim", "setpts"] {
            self.require(filter);
        }
        self.parts.push(format!(
            "color=c=black:s={half_w}x{half_h}:r=30:d=0.033,format=gray,geq=lum='{}',split[{color_label}src][{alpha_label}src]",
            escape(&mask),
        ));
        self.parts.push(format!(
            "[{color_label}src]format=rgb24,lutrgb=r='{}':g='{}':b='{}'[{color_label}]",
            escape(&lut_r),
            escape(&lut_g),
            escape(&lut_b),
        ));
        self.parts.push(format!(
            "[{alpha_label}src]lut=y='{}'[{alpha_label}]",
            escape(&lut_a),
        ));
        self.parts.push(format!(
            "[{color_label}][{alpha_label}]alphamerge,scale={width}:{height},format=rgba,pad={box_width}:{box_height}:{pad}:{pad}:color=0x00000000,loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)[{layer}]"
        ));
        layer
    }

    fn progress_bar(&mut self, previous: &str, element: &ExportMotionElement, total_ms: u64) -> String {
        if total_ms == 0 { return previous.to_string(); }
        let thickness = element.height.clamp(4, 60);
        let y = if element.progress_position == "top" { 0 } else { 1920 - thickness };
        let opacity = element.opacity.clamp(0.0, 1.0);
        let track = self.label("mgprogtrack");
        self.require("drawbox");
        self.parts.push(format!(
            "[{previous}]drawbox=x=0:y={y}:w=1080:h={thickness}:color={}@{opacity:.3}:t=fill[{track}]",
            hex_ffmpeg(&element.background_color, (0x3F, 0x3F, 0x46)),
        ));
        let fill = self.label("mgprogfill");
        let total_seconds = total_ms as f64 / 1000.0;
        self.parts.push(format!(
            "[{track}]drawbox=x=0:y={y}:w='1080*clip(t/{total_seconds:.6}\\,0\\,1)':h={thickness}:color={}@{opacity:.3}:t=fill[{fill}]",
            hex_ffmpeg(&element.color, (0xFF, 0xD2, 0x3F)),
        ));
        fill
    }
}

fn rounded_rect_test(x0: f64, y0: f64, width: f64, height: f64, radius: f64) -> String {
    let cx = x0 + width / 2.0;
    let cy = y0 + height / 2.0;
    format!(
        "lte(pow(max(abs(X-{cx:.1})-{:.1}\\,0)\\,2)+pow(max(abs(Y-{cy:.1})-{:.1}\\,0)\\,2)\\,{:.1})",
        (width / 2.0 - radius).max(0.0),
        (height / 2.0 - radius).max(0.0),
        radius * radius,
    )
}

/// Builds filter parts drawing every element on top of `start_label`.
/// Unknown kinds and empty time windows are skipped, never fatal.
pub(super) fn motion_element_filters(
    elements: &[ExportMotionElement],
    total_ms: u64,
    start_label: &str,
    font_file: &str,
) -> ElementFilterOutput {
    let mut builder = Builder {
        parts: Vec::new(),
        text_files: Vec::new(),
        required: Vec::new(),
        font_file,
        counter: 0,
    };
    let mut previous = start_label.to_string();
    for element in elements {
        previous = match element.kind.as_str() {
            "progress-bar" => builder.progress_bar(&previous, element, total_ms),
            "title" | "lower-third" | "shape" | "background" => {
                if element.end_ms <= element.start_ms { continue; }
                match element.kind.as_str() {
                    "title" => builder.title(&previous, element),
                    "lower-third" => builder.lower_third(&previous, element),
                    "background" => builder.background(&previous, element),
                    _ => builder.shape(&previous, element),
                }
            }
            _ => continue,
        };
    }
    ElementFilterOutput {
        parts: builder.parts,
        label: previous,
        text_files: builder.text_files,
        required_filters: builder.required,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn element(kind: &str) -> ExportMotionElement {
        serde_json::from_value(serde_json::json!({
            "kind": kind, "text": "Aprenda *inglês*: 100% 'certo'", "startMs": 100, "endMs": 1100,
            "x": 50, "y": 30, "width": 920, "height": 150, "fontSize": 64,
            "color": "#ffffff", "accentColor": "#ffd23f", "backgroundColor": "#6d28d9",
            "opacity": 1, "shape": "arrow", "entrance": "pop", "entranceDurationMs": 600,
            "progressPosition": "bottom",
            "glowEnabled": true, "glowColor": "#22d3ee", "glowRadius": 36,
            "glowIntensity": 1, "glowPulse": true,
        })).expect("element json")
    }

    #[test]
    fn highlight_segments_mirror_the_editor() {
        assert_eq!(
            parse_highlight_segments("Aprenda *inglês* de verdade"),
            vec![("Aprenda ".into(), false), ("inglês".into(), true), (" de verdade".into(), false)],
        );
        assert_eq!(parse_highlight_segments("sem fechar *x"), vec![("sem fechar *x".into(), false)]);
        assert_eq!(parse_highlight_segments("a ** b"), vec![("a ** b".into(), false)]);
    }

    #[test]
    fn invalid_colors_fall_back() {
        assert_eq!(hex_ffmpeg("red", (1, 2, 3)), "0x010203");
        assert_eq!(hex_ffmpeg("#22D3EE", (0, 0, 0)), "0x22d3ee");
    }

    #[test]
    fn unknown_kinds_and_empty_windows_are_skipped() {
        let mut bad = element("nope");
        bad.kind = "nope".into();
        let mut empty = element("title");
        empty.end_ms = empty.start_ms;
        let output = motion_element_filters(&[bad, empty], 2000, "base0", "font.ttf");
        assert!(output.parts.is_empty());
        assert_eq!(output.label, "base0");
    }

    #[test]
    fn glow_title_and_progress_filters_are_generated() {
        let output = motion_element_filters(
            &[element("title"), element("lower-third"), element("shape"), element("progress-bar")],
            2000, "base0", "font.ttf",
        );
        let graph = output.parts.join(";\n");
        assert!(graph.contains("expansion=none"), "literal text rendering");
        assert!(graph.contains("gblur=sigma=18.0"), "glow blur from radius/2");
        assert!(graph.contains("loop=loop=-1:size=1:start=0"), "static sources rendered once and looped");
        assert!(graph.contains("alphamerge"), "glow tint");
        assert!(graph.contains("sin(2*PI*T/1.6)"), "glow pulse");
        assert!(graph.contains("geq="), "shape/lower masks");
        assert!(graph.contains("1080*clip(t/2.000000"), "progress fill follows total duration");
        assert!(graph.contains("enable='gte(t\\,0.100000)*lt(t\\,1.100000)'"), "timed overlay");
        // Text files carry the raw segment (accents/%/quotes unescaped).
        let contents: Vec<&str> = output.text_files.iter().map(|(_, c)| c.as_str()).collect();
        assert!(contents.iter().any(|c| c.contains("inglês")), "accented run: {contents:?}");
        assert!(contents.iter().any(|c| c.contains("100%")), "percent run: {contents:?}");
        for filter in ["drawtext", "drawbox", "geq", "gblur", "alphamerge", "alphaextract"] {
            assert!(output.required_filters.contains(&filter), "requires {filter}");
        }
    }

    #[test]
    fn ffmpeg_renders_keyframed_elements() {
        // Título com escala easeOutBack + rotação + opacidade + y, forma com
        // pop de entrada composto com rotação/escala de keyframe: o grafo
        // precisa renderizar no FFmpeg real (geq -> rotate -> scale).
        let font = resolve_element_font_file();
        let font_path = font.replace("\\:", ":");
        if !std::path::Path::new(&font_path).is_file() { return; }
        let keyframes = |json: serde_json::Value| {
            serde_json::from_value(json).expect("keyframes json")
        };
        let mut title = element("title");
        title.keyframes = keyframes(serde_json::json!({
            "scale": [
                { "timeMs": 0, "value": 0.8, "easing": "easeOutBack" },
                { "timeMs": 350, "value": 1.05, "easing": "easeOut" },
                { "timeMs": 600, "value": 1, "easing": "linear" }
            ],
            "rotation": [
                { "timeMs": 0, "value": -6, "easing": "easeInOut" },
                { "timeMs": 600, "value": 0, "easing": "linear" }
            ],
            "opacity": [
                { "timeMs": 0, "value": 0, "easing": "easeOutExpo" },
                { "timeMs": 400, "value": 1, "easing": "linear" }
            ],
            "y": [
                { "timeMs": 0, "value": 36, "easing": "easeOutExpo" },
                { "timeMs": 500, "value": 30, "easing": "linear" }
            ]
        }));
        let mut shape = element("shape");
        shape.keyframes = keyframes(serde_json::json!({
            "scale": [
                { "timeMs": 0, "value": 0.5, "easing": "easeOut" },
                { "timeMs": 500, "value": 1.2, "easing": "linear" }
            ],
            "rotation": [
                { "timeMs": 0, "value": 0, "easing": "easeIn" },
                { "timeMs": 800, "value": 45, "easing": "linear" }
            ],
            "x": [
                { "timeMs": 0, "value": 30, "easing": "easeInOut" },
                { "timeMs": 800, "value": 70, "easing": "linear" }
            ]
        }));
        let output = motion_element_filters(&[title, shape], 1200, "base0", &font);
        let graph = output.parts.join(";\n");
        assert!(graph.contains("rotate=a='"), "rotação de keyframe: {graph}");
        assert!(graph.contains("geq="), "opacidade de keyframe via geq");
        for (path, content) in &output.text_files {
            std::fs::write(path, content).expect("write text file");
        }
        let mut parts = vec!["color=c=black:s=1080x1920:r=30:d=1.2[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "36", "-f", "null", "-"])
            .output();
        for (path, _) in &output.text_files { let _ = std::fs::remove_file(path); }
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

    #[test]
    fn ffmpeg_renders_parented_elements_and_skips_null() {
        // Filho de um nulo "câmera" (x/y/escala/rotação/opacidade com
        // keyframes) + o próprio nulo na lista (nunca renderiza): o grafo
        // precisa renderizar no FFmpeg real.
        let font = resolve_element_font_file();
        let font_path = font.replace("\\:", ":");
        if !std::path::Path::new(&font_path).is_file() { return; }
        let parent_chain: Vec<ExportParentNull> = serde_json::from_value(serde_json::json!([{
            "id": "cam", "x": 50, "y": 50, "startMs": 0,
            "scale": 1, "rotation": 0, "opacity": 1,
            "keyframes": {
                "x": [
                    { "timeMs": 0, "value": 50, "easing": "easeInOut" },
                    { "timeMs": 1000, "value": 42, "easing": "linear" }
                ],
                "y": [
                    { "timeMs": 0, "value": 50, "easing": "easeInOut" },
                    { "timeMs": 1000, "value": 54, "easing": "linear" }
                ],
                "scale": [
                    { "timeMs": 0, "value": 1, "easing": "easeOut" },
                    { "timeMs": 1000, "value": 1.15, "easing": "linear" }
                ],
                "rotation": [
                    { "timeMs": 0, "value": 0, "easing": "easeInOut" },
                    { "timeMs": 1000, "value": -4, "easing": "linear" }
                ],
                "opacity": [
                    { "timeMs": 0, "value": 0.6, "easing": "easeOut" },
                    { "timeMs": 500, "value": 1, "easing": "linear" }
                ]
            }
        }])).expect("parent chain json");
        let mut title = element("title");
        title.parent_chain = parent_chain.clone();
        let mut shape = element("shape");
        shape.parent_chain = parent_chain;
        let null = element("null");
        let output = motion_element_filters(&[title, shape, null], 1200, "base0", &font);
        let graph = output.parts.join(";\n");
        assert!(graph.contains("rotate=a='"), "rotação do pai: {graph}");
        assert!(graph.contains("42.000000"), "keyframe x do pai no overlay: {graph}");
        for filter in ["rotate", "geq", "scale", "overlay"] {
            assert!(output.required_filters.contains(&filter), "requires {filter}");
        }
        for (path, content) in &output.text_files {
            std::fs::write(path, content).expect("write text file");
        }
        let mut parts = vec!["color=c=black:s=1080x1920:r=30:d=1.2[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "36", "-f", "null", "-"])
            .output();
        for (path, _) in &output.text_files { let _ = std::fs::remove_file(path); }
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

    fn background_element(background: serde_json::Value) -> ExportMotionElement {
        serde_json::from_value(serde_json::json!({
            "kind": "background", "text": "Fundo animado", "startMs": 0, "endMs": 2000,
            "x": 50, "y": 50, "width": 1080, "height": 1920, "fontSize": 64,
            "color": "#ffffff", "accentColor": "#ffd23f", "backgroundColor": "#6d28d9",
            "opacity": 1, "shape": "rounded-rect", "entrance": "none",
            "entranceDurationMs": 600, "progressPosition": "bottom",
            "glowEnabled": true, "glowColor": "#22d3ee", "glowRadius": 36,
            "glowIntensity": 1, "glowPulse": false,
            "background": background,
        })).expect("background element json")
    }

    #[test]
    fn ffmpeg_renders_animated_backgrounds() {
        // Gradiente vivo (meia resolução) + partículas sobre base +
        // grade em movimento, empilhados na ordem da lista: o grafo
        // precisa renderizar no FFmpeg real. Glow ligado no payload é
        // ignorado no fundo.
        let font = resolve_element_font_file();
        let gradient = background_element(serde_json::json!({
            "variant": "gradient",
            "gradientColors": ["#0b1026", "#3b0764", "#0f766e"],
            "gradientAngle": 135, "gradientSpeed": 4, "gradientOpacity": 1,
            "baseOpacity": 0
        }));
        let particles = background_element(serde_json::json!({
            "variant": "particles", "particleCount": 60, "particleSize": 7,
            "particleColor": "#b8f34a", "particleOpacity": 0.55,
            "particleSpeed": 55, "particleSpread": 0.7, "seed": 42,
            "baseColor": "#ffffff", "baseOpacity": 0
        }));
        let grid = background_element(serde_json::json!({
            "variant": "grid", "gridSpacing": 90, "gridColor": "#ffffff",
            "gridOpacity": 0.18, "gridThickness": 2, "gridSpeed": 30,
            "gridDirection": 90, "baseOpacity": 0
        }));
        let output = motion_element_filters(&[gradient, particles, grid], 2000, "base0", &font);
        let graph = output.parts.join(";\n");
        assert!(graph.contains("geq=lum='"), "máscara alfa das partículas/grade");
        assert!(graph.contains("alphamerge"), "marca sobre a base");
        assert!(graph.contains("s=270x480"), "gradiente em 1/4 de resolução: {graph}");
        assert!(!graph.contains("gblur"), "glow não se aplica ao fundo");
        for filter in ["geq", "alphamerge", "overlay", "scale", "pad", "lutrgb", "loop"] {
            assert!(output.required_filters.contains(&filter), "requires {filter}");
        }
        let mut parts = vec!["color=c=white:s=1080x1920:r=30:d=2[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "60", "-f", "null", "-"])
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

    #[test]
    fn ffmpeg_renders_three_backgrounds() {
        // Item 1: as 4 variantes three-* precisam sair no MP4 (antes
        // caíam em partículas 2D). Grafo com os marcadores de cada
        // equivalente + render real de 15 frames no FFmpeg.
        let font = resolve_element_font_file();
        let elements: Vec<ExportMotionElement> = [
            "three-orb",
            "three-particles",
            "three-wave",
            "three-rings",
        ]
        .iter()
        .map(|variant| {
            let mut element = background_element(serde_json::json!({
                "variant": variant,
                "baseColor": "#0b1425", "baseOpacity": 1,
                "particleColor": "#ff8a1e", "particleCount": 60,
                "particleSize": 7, "particleOpacity": 0.55, "seed": 42,
                "gradientColors": ["#0b1425", "#101b31", "#2fb9f0"]
            }));
            element.end_ms = 1000;
            element
        })
        .collect();
        let output = motion_element_filters(&elements, 1000, "base0", &font);
        let graph = output.parts.join(";\n");
        assert!(graph.contains("cos(0.45*t"), "meridianos do orbe: {graph}");
        assert!(graph.contains("cos(0.07*t)"), "partículas 3D em perspectiva");
        assert!(graph.contains("0x2fb9f0@0.5"), "malha azul translúcida");
        assert!(graph.contains("crop=1080:1920"), "pulso dos anéis");
        for filter in ["geq", "split", "lutrgb", "lut", "alphamerge", "crop", "scale", "overlay", "loop"] {
            assert!(output.required_filters.contains(&filter), "requires {filter}");
        }
        let mut parts = vec!["color=c=0x0b1425:s=1080x1920:r=30:d=1[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "15", "-f", "null", "-"])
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

    fn vector_element(shape: &str, vector: serde_json::Value) -> ExportMotionElement {
        vector_element_sized(shape, 640, 360, vector)
    }

    fn vector_element_sized(shape: &str, width: u32, height: u32, vector: serde_json::Value) -> ExportMotionElement {
        serde_json::from_value(serde_json::json!({
            "kind": "shape", "text": "", "startMs": 0, "endMs": 2000,
            "x": 50, "y": 50, "width": width, "height": height, "fontSize": 64,
            "color": "#65a30d", "accentColor": "#ffd23f", "backgroundColor": "#6d28d9",
            "opacity": 1, "shape": shape, "entrance": "none", "entranceDurationMs": 600,
            "progressPosition": "bottom",
            "glowEnabled": false, "glowColor": "#22d3ee", "glowRadius": 36,
            "glowIntensity": 1, "glowPulse": false,
            "vector": vector,
        })).expect("vector element json")
    }

    #[test]
    fn vector_trim_filters_animate_only_the_draw_window() {
        let animated = vector_element("underline", serde_json::json!({
            "strokeColor": "#65a30d", "strokeWidth": 12, "curve": 16,
            "trimStart": 0, "trimEnd": 1, "trimFromStart": 0, "trimFromEnd": 0,
            "trimDelayMs": 0, "trimDurationMs": 700, "trimEasing": "easeOut",
        }));
        let output = motion_element_filters(&[animated], 2000, "base0", "font.ttf");
        let graph = output.parts.join(";");
        assert!(graph.contains("geq="), "máscara vetorial via geq");
        assert!(graph.contains("clip((T-"), "trim em função de T: {graph}");
        assert!(graph.contains("tpad=stop_mode=clone"), "clone após desenhar");
        assert!(output.required_filters.contains(&"tpad"));

        // Trim estático congela um frame (loop), sem tpad nem T.
        let static_trim = vector_element_sized("circle", 320, 320, serde_json::json!({
            "strokeColor": "#65a30d", "strokeWidth": 10,
            "trimStart": 0.1, "trimEnd": 0.6, "trimDurationMs": 0,
        }));
        let output = motion_element_filters(&[static_trim], 2000, "base0", "font.ttf");
        let graph = output.parts.join(";");
        assert!(graph.contains("loop=loop=-1"), "estático congela: {graph}");
        assert!(!graph.contains("tpad"), "estático sem tpad");
    }

    #[test]
    fn ffmpeg_renders_vector_trim_shapes() {
        // Sublinhado desenhando + círculo trim com preenchimento + linha
        // com seta reverse + retângulo trim: o grafo inteiro no FFmpeg real.
        let elements = vec![
            vector_element_sized("underline", 640, 64, serde_json::json!({
                "strokeColor": "#65a30d", "strokeWidth": 12, "curve": 16,
                "trimDurationMs": 700, "trimEasing": "easeOut",
            })),
            vector_element_sized("circle", 320, 320, serde_json::json!({
                "strokeColor": "#ffd23f", "strokeWidth": 10,
                "fillEnabled": true, "fillColor": "#ffd23f", "fillOpacity": 0.25,
                "trimDurationMs": 900, "trimEasing": "easeInOut",
            })),
            vector_element_sized("line", 480, 120, serde_json::json!({
                "strokeColor": "#ffffff", "strokeWidth": 10, "arrowHead": true,
                "arrowHeadSize": 48, "direction": "reverse",
                "trimDurationMs": 600, "trimEasing": "linear",
            })),
            vector_element_sized("rounded-rect", 560, 240, serde_json::json!({
                "strokeColor": "#22d3ee", "strokeWidth": 8, "cornerRadius": 40,
                "trimStart": 0.05, "trimEnd": 0.85, "trimFromStart": 0.05,
                "trimFromEnd": 0.05, "trimDurationMs": 800, "trimEasing": "easeOutExpo",
            })),
        ];
        let output = motion_element_filters(&elements, 2000, "base0", "font.ttf");
        let mut parts = vec!["color=c=black:s=1080x1920:r=30:d=2[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let script = std::env::temp_dir().join(format!("framelab-vector-test-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&script, parts.join(";\n")).expect("write filter script");
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-/filter_complex"])
            .arg(&script)
            .args(["-map", "[vout]", "-frames:v", "60", "-f", "null", "-"])
            .output();
        let _ = std::fs::remove_file(&script);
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

    #[test]
    fn ffmpeg_renders_all_element_kinds_with_glow() {
        // Integration check with the real binary; skipped where FFmpeg or a
        // usable font is unavailable (e.g. a Windows dev box without PATH).
        let font = resolve_element_font_file();
        let font_path = font.replace("\\:", ":");
        if !std::path::Path::new(&font_path).is_file() { return; }
        let output = motion_element_filters(
            &[element("title"), element("lower-third"), element("shape"), element("progress-bar")],
            1200, "base0", &font,
        );
        for (path, content) in &output.text_files {
            std::fs::write(path, content).expect("write text file");
        }
        let mut parts = vec!["color=c=black:s=1080x1920:r=30:d=1.2[base0]".to_string()];
        parts.extend(output.parts.iter().cloned());
        parts.push(format!("[{}]format=yuv420p[vout]", output.label));
        let script = std::env::temp_dir().join(format!("framelab-elements-test-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&script, parts.join(";\n")).expect("write filter script");
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex_script"])
            .arg(&script)
            .args(["-map", "[vout]", "-frames:v", "36", "-f", "null", "-"])
            .output();
        for (path, _) in &output.text_files { let _ = std::fs::remove_file(path); }
        let _ = std::fs::remove_file(&script);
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
