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

use super::captions::{estimate_text_width, ffmpeg_escape_expression, ffmpeg_escape_filter_path};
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
}

impl ExportMotionElement {
    pub(super) fn is_progress_bar(&self) -> bool { self.kind == "progress-bar" }
    pub(super) fn end_ms(&self) -> u64 { self.end_ms }
}

fn default_center() -> f64 { 50.0 }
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

fn hex_rgb(color: &str, fallback: (u8, u8, u8)) -> (u8, u8, u8) {
    let raw = color.trim().trim_start_matches('#');
    if raw.len() == 6 {
        if let Ok(value) = u32::from_str_radix(raw, 16) {
            return (((value >> 16) & 0xFF) as u8, ((value >> 8) & 0xFF) as u8, (value & 0xFF) as u8);
        }
    }
    fallback
}

fn hex_ffmpeg(color: &str, fallback: (u8, u8, u8)) -> String {
    let (red, green, blue) = hex_rgb(color, fallback);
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
                    "[{current}]drawtext=fontfile='{font}':textfile='{text_file}':expansion=none:fontcolor={color}:fontsize={font_size}:x={cursor:.1}:y='{line_top:.1}+({line_height:.1}-text_h)/2'[{next}]",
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
        center_x: f64,
        center_y: f64,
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

        // Entrance on the source (its timestamps start at 0).
        let eased_source = format!("(1-pow(1-clip(t/{duration:.6},0,1),3))");
        let animated = self.label("mganim");
        let entrance_filter = match element.entrance.as_str() {
            "fade" => {
                self.require("fade");
                format!("fade=t=in:st=0:d={duration:.6}:alpha=1,")
            }
            "pop" => {
                self.require("scale");
                let scale = ffmpeg_escape_expression(&format!("0.35+0.65*{eased_source}"));
                format!(
                    "scale=w='max(2\\,{box_width}*({scale}))':h='max(2\\,{box_height}*({scale}))':eval=frame,"
                )
            }
            _ => String::new(),
        };
        self.parts.push(format!(
            "[{current}]{entrance_filter}setpts=PTS-STARTPTS+{start:.6}/TB[{animated}]"
        ));

        // Timed overlay; slide offsets use main-timeline time.
        let eased_main = format!("(1-pow(1-clip((t-{start:.6})/{duration:.6},0,1),3))");
        let slide = slide_distance_px(element);
        let mut x_expr = format!("{center_x:.1}-overlay_w*{anchor_x_fraction:.4}");
        let mut y_expr = format!("{center_y:.1}-overlay_h/2");
        match element.entrance.as_str() {
            "slide-left" => x_expr = format!("({x_expr})-(1-{eased_main})*{slide:.0}"),
            "slide-up" => y_expr = format!("({y_expr})+(1-{eased_main})*{slide:.0}"),
            _ => {}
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
        if element.glow_enabled && element.glow_radius > 0 {
            ((element.glow_radius as f64 * 1.6).ceil() as u32 + 8).min(160)
        } else {
            8
        }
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
        let lines = wrap_highlighted_lines(&element.text, font_size, 972.0);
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
        self.composite(previous, &frozen, element, box_width, box_height, center_x / 1080.0, center_x, center_y)
    }

    fn lower_third(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        let width = element.width.clamp(40, 1080);
        let height = element.height.clamp(24, 1920);
        let pad = self.glow_padding(element);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let (red, green, blue) = hex_rgb(&element.background_color, (0x6D, 0x28, 0xD9));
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
        self.composite(previous, &frozen, element, box_width, box_height, 0.5, center_x, center_y)
    }

    fn shape(&mut self, previous: &str, element: &ExportMotionElement) -> String {
        let width = element.width.clamp(8, 1080);
        let height = element.height.clamp(4, 1920);
        let pad = self.glow_padding(element);
        let box_width = width + pad * 2;
        let box_height = height + pad * 2;
        let center_x = element.x.clamp(0.0, 100.0) / 100.0 * 1080.0;
        let center_y = element.y.clamp(0.0, 100.0) / 100.0 * 1920.0;
        let (red, green, blue) = hex_rgb(&element.color, (0x65, 0xD6, 0xC0));
        let (x0, y0, w, h) = (pad as f64, pad as f64, width as f64, height as f64);
        let (cx, cy) = (x0 + w / 2.0, y0 + h / 2.0);
        let inside = match element.shape.as_str() {
            "circle" => format!(
                "lte(pow(X-{cx:.1}\\,2)/{:.1}+pow(Y-{cy:.1}\\,2)/{:.1}\\,1)",
                (w / 2.0).powi(2), (h / 2.0).powi(2),
            ),
            "line" => format!(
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
        self.composite(previous, &frozen, element, box_width, box_height, 0.5, center_x, center_y)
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
            "title" | "lower-third" | "shape" => {
                if element.end_ms <= element.start_ms { continue; }
                match element.kind.as_str() {
                    "title" => builder.title(&previous, element),
                    "lower-third" => builder.lower_third(&previous, element),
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
        let result = std::process::Command::new("ffmpeg")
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
