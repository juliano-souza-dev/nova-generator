//! Efeitos empilháveis por camada (blur/glow/sombra/máscara) no export.
//!
//! Espelha `features/motion-graphics/effects.ts` (`effectsToFfmpeg`): a
//! pilha é aplicada em ordem sobre uma fonte já desenhada com alfa —
//! blur = `gblur`; glow/sombra = split + alphaextract/gblur +
//! alphamerge da cor sob a camada (mesma técnica do glow legado do
//! elemento em elements.rs); máscara = máscara estática (geq de 1 frame +
//! loop) multiplicada no alfa via `blend`, sem geq por frame. Stroke não
//! passa por aqui: é `borderw`/`bordercolor` do drawtext.
//!
//! Convenções (iguais ao preview): raios/deslocamentos/feather em px do
//! canvas 1080x1920; máscara x/y/w/h em % da caixa da camada
//! (`mask_box`, em px dentro da fonte); feather centrado na borda.
//! Sigma: blur usa `sigma=radius` (CSS `blur(r)`), glow/sombra usam
//! `sigma=radius/2` / `sigma=blur/2` (CSS `drop-shadow`), como o glow
//! legado do elemento.

use super::elements::hex_ffmpeg;

#[derive(serde::Deserialize, Clone)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub(super) enum ExportEffect {
    Blur {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        radius: f64,
    },
    Glow {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        color: String,
        #[serde(default)]
        radius: f64,
        #[serde(default)]
        intensity: f64,
    },
    Shadow {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
        #[serde(default)]
        blur: f64,
        #[serde(default)]
        color: String,
        #[serde(default)]
        opacity: f64,
    },
    Stroke {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        width: f64,
        #[serde(default)]
        color: String,
    },
    MaskRect {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        x: f64,
        #[serde(default)]
        y: f64,
        #[serde(default)]
        w: f64,
        #[serde(default)]
        h: f64,
        #[serde(default)]
        feather: f64,
    },
    MaskEllipse {
        #[serde(default = "default_enabled")]
        enabled: bool,
        #[serde(default)]
        x: f64,
        #[serde(default)]
        y: f64,
        #[serde(default)]
        w: f64,
        #[serde(default)]
        h: f64,
        #[serde(default)]
        feather: f64,
    },
}

fn default_enabled() -> bool { true }

impl ExportEffect {
    pub(super) fn enabled(&self) -> bool {
        match self {
            Self::Blur { enabled, .. }
            | Self::Glow { enabled, .. }
            | Self::Shadow { enabled, .. }
            | Self::Stroke { enabled, .. }
            | Self::MaskRect { enabled, .. }
            | Self::MaskEllipse { enabled, .. } => *enabled,
        }
    }

    fn is_stroke(&self) -> bool { matches!(self, Self::Stroke { .. }) }
}

/// Há efeito ligado que passa pela cadeia de filtros (stroke não passa)?
pub(super) fn has_chain_effects(effects: &[ExportEffect]) -> bool {
    effects.iter().any(|effect| effect.enabled() && !effect.is_stroke())
}

/// Último stroke ligado: `(largura px, cor ffmpeg)` p/ borderw/bordercolor.
pub(super) fn effective_stroke(effects: &[ExportEffect]) -> Option<(f64, String)> {
    let mut stroke = None;
    for effect in effects {
        if let ExportEffect::Stroke { enabled, width, color } = effect {
            if *enabled && *width > 0.0 {
                stroke = Some((width.clamp(0.0, 40.0), hex_ffmpeg(color, (0, 0, 0))));
            }
        }
    }
    stroke
}

/// Margem p/ glow/sombra não serem cortados pela caixa da fonte.
/// Espelha `effectsPadding` em effects.ts.
pub(super) fn effects_padding(effects: &[ExportEffect]) -> u32 {
    let mut pad = 0u32;
    for effect in effects {
        if !effect.enabled() { continue; }
        match effect {
            ExportEffect::Glow { radius, .. } => {
                pad = pad.max((radius.clamp(0.0, 120.0) * 1.6).ceil() as u32 + 8);
            }
            ExportEffect::Shadow { dx, dy, blur, .. } => {
                let blur = blur.clamp(0.0, 120.0);
                pad = pad.max((dx.abs().min(400.0) + blur * 1.6).ceil() as u32 + 8);
                pad = pad.max((dy.abs().min(400.0) + blur * 1.6).ceil() as u32 + 8);
            }
            _ => {}
        }
    }
    pad.min(260)
}

/// Filtros que a pilha pode exigir (p/ ensure_ffmpeg_capabilities).
pub(super) fn required_effect_filters(effects: &[ExportEffect]) -> Vec<&'static str> {
    if !has_chain_effects(effects) { return Vec::new(); }
    vec![
        "format", "gblur", "split", "alphaextract", "alphamerge",
        "colorchannelmixer", "overlay", "color", "setpts", "geq",
        "loop", "trim", "blend",
    ]
}

pub(super) struct EffectsContext {
    pub box_width: u32,
    pub box_height: u32,
    pub duration_seconds: f64,
    /// Deslocamento de tempo da fonte (s): 0, exceto texto (startMs/1000).
    pub time_offset_seconds: f64,
    /// Caixa da camada dentro da fonte (x, y, w, h em px).
    pub mask_box: (f64, f64, f64, f64),
    pub label_prefix: String,
}

fn num(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    if rounded == rounded.trunc() {
        format!("{}", rounded as i64)
    } else {
        format!("{rounded}")
    }
}

/// Expressão geq do fator de máscara (0..1) em X/Y da fonte.
fn mask_factor_expression(
    ellipse: bool,
    x: f64, y: f64, w: f64, h: f64, feather: f64,
    mask_box: (f64, f64, f64, f64),
) -> String {
    let x0 = mask_box.0 + x.clamp(-100.0, 200.0) / 100.0 * mask_box.2;
    let y0 = mask_box.1 + y.clamp(-100.0, 200.0) / 100.0 * mask_box.3;
    let width = (w.clamp(0.0, 300.0) / 100.0 * mask_box.2).max(1.0);
    let height = (h.clamp(0.0, 300.0) / 100.0 * mask_box.3).max(1.0);
    let distance = if ellipse {
        let cx = x0 + width / 2.0;
        let cy = y0 + height / 2.0;
        let rx = (width / 2.0).max(1.0);
        let ry = (height / 2.0).max(1.0);
        let min_radius = rx.min(ry);
        format!(
            "(sqrt(pow((X-{})/{}\\,2)+pow((Y-{})/{}\\,2))-1)*{}",
            num(cx), num(rx), num(cy), num(ry), num(min_radius),
        )
    } else {
        format!(
            "max(max({}-X\\,X-{})\\,max({}-Y\\,Y-{}))",
            num(x0), num(x0 + width), num(y0), num(y0 + height),
        )
    };
    let feather = feather.clamp(0.0, 200.0);
    if feather > 0.0 {
        format!("clip(0.5-({distance})/{}\\,0\\,1)", num(feather))
    } else {
        format!("lte({distance}\\,0)")
    }
}

/// Aplica a pilha sobre `input_label`, empurrando as partes em `parts` e
/// devolvendo o label de saída (o próprio input se nada aplicar).
/// `counter` garante labels únicos no grafo.
pub(super) fn apply_effects(
    parts: &mut Vec<String>,
    required: &mut Vec<&'static str>,
    input_label: &str,
    effects: &[ExportEffect],
    ctx: &EffectsContext,
    counter: &mut usize,
) -> String {
    let label = |prefix: &str, counter: &mut usize| {
        *counter += 1;
        format!("{}{}{}", ctx.label_prefix, prefix, counter)
    };
    let require = |filter: &'static str, required: &mut Vec<&'static str>| {
        if !required.contains(&filter) { required.push(filter); }
    };
    let duration = ctx.duration_seconds.max(0.001);
    let offset = ctx.time_offset_seconds;
    let mut current = input_label.to_string();

    for effect in effects {
        if !effect.enabled() || effect.is_stroke() { continue; }
        match effect {
            ExportEffect::Blur { radius, .. } => {
                let radius = radius.clamp(0.0, 120.0);
                if radius <= 0.0 { continue; }
                let next = label("blur", counter);
                require("format", required);
                require("gblur", required);
                parts.push(format!("[{current}]format=rgba,gblur=sigma={}[{next}]", num(radius)));
                current = next;
            }
            ExportEffect::Glow { color, radius, intensity, .. }
            | ExportEffect::Shadow { color, blur: radius, opacity: intensity, .. } => {
                let (dx, dy) = match effect {
                    ExportEffect::Shadow { dx, dy, .. } => (
                        dx.clamp(-400.0, 400.0).round() as i64,
                        dy.clamp(-400.0, 400.0).round() as i64,
                    ),
                    _ => (0, 0),
                };
                let alpha = intensity.clamp(0.0, 1.0);
                if alpha <= 0.0 { continue; }
                let sigma = (radius.clamp(0.0, 120.0) / 2.0).max(0.1);
                let main = label("main", counter);
                let halo_source = label("halosrc", counter);
                require("split", required);
                parts.push(format!("[{current}]split[{main}][{halo_source}]"));
                let halo_alpha = label("haloa", counter);
                require("format", required);
                require("alphaextract", required);
                require("gblur", required);
                parts.push(format!(
                    "[{halo_source}]format=rgba,alphaextract,gblur=sigma={}[{halo_alpha}]",
                    num(sigma),
                ));
                let color_label = label("halocol", counter);
                require("color", required);
                require("setpts", required);
                parts.push(format!(
                    "color=c={}:s={}x{}:r=30:d={duration:.3},format=rgba,setpts=PTS-STARTPTS+{offset:.6}/TB[{color_label}]",
                    hex_ffmpeg(color, (0x65, 0xD6, 0xC0)),
                    ctx.box_width, ctx.box_height,
                ));
                let halo = label("halo", counter);
                require("alphamerge", required);
                require("colorchannelmixer", required);
                parts.push(format!(
                    "[{color_label}][{halo_alpha}]alphamerge,colorchannelmixer=aa={}[{halo}]",
                    num(alpha),
                ));
                let base = label("halobase", counter);
                parts.push(format!(
                    "color=c=0x00000000:s={}x{}:r=30:d={duration:.3},format=rgba,setpts=PTS-STARTPTS+{offset:.6}/TB[{base}]",
                    ctx.box_width, ctx.box_height,
                ));
                let with_halo = label("withhalo", counter);
                require("overlay", required);
                parts.push(format!(
                    "[{base}][{halo}]overlay={dx}:{dy}:format=auto:eof_action=pass:shortest=0[{with_halo}]"
                ));
                let combined = label("combined", counter);
                parts.push(format!(
                    "[{with_halo}][{main}]overlay=0:0:format=auto:eof_action=pass:shortest=0[{combined}]"
                ));
                current = combined;
            }
            ExportEffect::MaskRect { x, y, w, h, feather, .. }
            | ExportEffect::MaskEllipse { x, y, w, h, feather, .. } => {
                let ellipse = matches!(effect, ExportEffect::MaskEllipse { .. });
                let main = label("mmain", counter);
                let alpha_source = label("msrc", counter);
                require("split", required);
                parts.push(format!("[{current}]split[{main}][{alpha_source}]"));
                let alpha = label("malpha", counter);
                require("format", required);
                require("alphaextract", required);
                parts.push(format!("[{alpha_source}]format=rgba,alphaextract[{alpha}]"));
                let mask_label = label("mask", counter);
                for filter in ["color", "format", "geq", "loop", "trim", "setpts"] {
                    require(filter, required);
                }
                parts.push(format!(
                    "color=c=white:s={}x{}:r=30:d=0.033,format=gray,geq=lum='255*({})',loop=loop=-1:size=1:start=0,trim=duration={duration:.3},setpts=N/(30*TB)+{offset:.6}/TB[{mask_label}]",
                    ctx.box_width,
                    ctx.box_height,
                    mask_factor_expression(ellipse, *x, *y, *w, *h, *feather, ctx.mask_box),
                ));
                let merged_alpha = label("mmerged", counter);
                require("blend", required);
                parts.push(format!("[{alpha}][{mask_label}]blend=all_mode=multiply[{merged_alpha}]"));
                let next = label("masked", counter);
                require("alphamerge", required);
                parts.push(format!("[{main}][{merged_alpha}]alphamerge[{next}]"));
                current = next;
            }
            ExportEffect::Stroke { .. } => unreachable!("stroke filtrado acima"),
        }
    }
    current
}

#[cfg(test)]
mod tests {
    use super::*;

    fn effects(json: serde_json::Value) -> Vec<ExportEffect> {
        serde_json::from_value(json).expect("effects json")
    }

    #[test]
    fn parses_stack_and_stroke_last_wins() {
        let stack = effects(serde_json::json!([
            { "type": "stroke", "enabled": true, "width": 4, "color": "#111111" },
            { "type": "glow", "enabled": true, "color": "#65d6c0", "radius": 36, "intensity": 0.9 },
            { "type": "stroke", "enabled": true, "width": 8, "color": "#000000" },
            { "type": "blur", "enabled": false, "radius": 12 }
        ]));
        assert!(has_chain_effects(&stack));
        assert_eq!(effective_stroke(&stack), Some((8.0, "0x000000".to_string())));
        assert_eq!(effects_padding(&stack), 66); // ceil(36*1.6)+8
    }

    #[test]
    fn chain_contains_blur_glow_shadow_and_mask() {
        let stack = effects(serde_json::json!([
            { "type": "glow", "enabled": true, "color": "#65d6c0", "radius": 36, "intensity": 0.9 },
            { "type": "shadow", "enabled": true, "dx": 0, "dy": 10, "blur": 24, "color": "#000000", "opacity": 0.55 },
            { "type": "mask-ellipse", "enabled": true, "x": 10, "y": 10, "w": 80, "h": 80, "feather": 24 },
            { "type": "blur", "enabled": true, "radius": 6 }
        ]));
        let mut parts = Vec::new();
        let mut required = Vec::new();
        let mut counter = 0;
        let ctx = EffectsContext {
            box_width: 640,
            box_height: 640,
            duration_seconds: 2.0,
            time_offset_seconds: 0.0,
            mask_box: (0.0, 0.0, 640.0, 640.0),
            label_prefix: "fx".into(),
        };
        let out = apply_effects(&mut parts, &mut required, "src", &stack, &ctx, &mut counter);
        let graph = parts.join(";\n");
        assert!(graph.contains("gblur=sigma=18"), "glow sigma=radius/2: {graph}");
        assert!(graph.contains("gblur=sigma=12"), "shadow sigma=blur/2: {graph}");
        assert!(graph.contains("overlay=0:10"), "shadow offset: {graph}");
        assert!(graph.contains("blend=all_mode=multiply"), "mask blend: {graph}");
        assert!(graph.contains("gblur=sigma=6"), "blur sigma=radius: {graph}");
        assert!(required.contains(&"alphamerge") && required.contains(&"geq"));
        assert_ne!(out, "src");
    }

    #[test]
    fn ffmpeg_renders_effects_stack() {
        // Pilha completa sobre uma fonte com alfa, renderizada no FFmpeg real.
        let stack = effects(serde_json::json!([
            { "type": "glow", "enabled": true, "color": "#65d6c0", "radius": 36, "intensity": 0.9 },
            { "type": "shadow", "enabled": true, "dx": 6, "dy": 10, "blur": 24, "color": "#000000", "opacity": 0.55 },
            { "type": "mask-ellipse", "enabled": true, "x": 10, "y": 10, "w": 80, "h": 80, "feather": 24 },
            { "type": "mask-rect", "enabled": true, "x": 0, "y": 20, "w": 100, "h": 60, "feather": 0 },
            { "type": "blur", "enabled": true, "radius": 4 }
        ]));
        let mut parts = vec![
            "color=c=black:s=320x568:r=30:d=1[base]".to_string(),
            "color=c=0x65d6c0:s=320x568:r=30:d=1,format=rgba,drawbox=x=60:y=184:w=200:h=200:color=white@1:t=fill[src]".to_string(),
        ];
        let mut required = Vec::new();
        let mut counter = 0;
        let ctx = EffectsContext {
            box_width: 320,
            box_height: 568,
            duration_seconds: 1.0,
            time_offset_seconds: 0.0,
            mask_box: (0.0, 0.0, 320.0, 568.0),
            label_prefix: "fx".into(),
        };
        let out = apply_effects(&mut parts, &mut required, "src", &stack, &ctx, &mut counter);
        parts.push(format!("[base][{out}]overlay=0:0:format=auto:eof_action=pass:shortest=0[mix]"));
        parts.push("[mix]format=yuv420p[vout]".to_string());
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(parts.join(";\n"))
            .args(["-map", "[vout]", "-frames:v", "30", "-f", "null", "-"])
            .output();
        let output = match result {
            Ok(output) => output,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => panic!("ffmpeg spawn failed: {error}"),
        };
        assert!(
            output.status.success(),
            "ffmpeg failed: {}\n{}",
            String::from_utf8_lossy(&output.stderr),
            parts.join(";\n"),
        );
    }
}
