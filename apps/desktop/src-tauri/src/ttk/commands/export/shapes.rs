//! Shape layers vetoriais + Trim Paths na exportação: espelha
//! `features/motion-graphics/shapes.ts` (preview) em expressões `geq`.
//!
//! Como as formas legadas, o elemento é rasterizado numa fonte própria
//! (caixa width x height + padding) e depois composto (glow/efeitos/
//! entrada/keyframes) por `elements.rs`. A diferença: a máscara não é um
//! "dentro/fora" estático — cada pixel calcula a distância ao caminho e a
//! posição de arco s(X,Y), e o alpha do traço só liga quando s cai na
//! janela de trim [trimStart, trimEnd] * comprimento, com trimStart/End
//! como função do tempo T da fonte (que começa no início do elemento).
//! Com trim animado a fonte roda em geq só até o fim do desenho e o
//! último frame é clonado (tpad) pelo resto da janela; trim estático
//! congela um frame só, como as formas legadas.
//!
//! Geometria idêntica à do frontend: caixa inclui o traço (caminho
//! insetado de strokeWidth/2), formas fechadas começam no topo/início da
//! aresta superior em sentido horário, `direction: "reverse"` mede s da
//! outra ponta. Divergências documentadas em shapes.ts (elipse por
//! ângulo, sublinhado s proporcional a X, tampa arredondada por extensão
//! da janela de s).
//!
//! As expressões saem com vírgulas cruas; quem embute no filtro escapa
//! com `ffmpeg_escape_expression`.

use super::elements::hex_rgb_pub;
use super::keyframes::easing_expression;

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportVectorShape {
    #[serde(default)]
    pub stroke_color: String,
    #[serde(default = "default_stroke_width")]
    pub stroke_width: f64,
    #[serde(default)]
    pub fill_enabled: bool,
    #[serde(default)]
    pub fill_color: String,
    #[serde(default = "default_fill_opacity")]
    pub fill_opacity: f64,
    #[serde(default = "default_corner_radius")]
    pub corner_radius: f64,
    #[serde(default)]
    pub curve: f64,
    #[serde(default)]
    pub arrow_head: bool,
    #[serde(default = "default_arrow_head_size")]
    pub arrow_head_size: f64,
    #[serde(default = "default_true")]
    pub round_cap: bool,
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub trim_start: f64,
    #[serde(default = "default_trim_end")]
    pub trim_end: f64,
    #[serde(default)]
    pub trim_from_start: f64,
    #[serde(default)]
    pub trim_from_end: f64,
    #[serde(default)]
    pub trim_delay_ms: f64,
    #[serde(default)]
    pub trim_duration_ms: f64,
    #[serde(default)]
    pub trim_easing: String,
}

fn default_stroke_width() -> f64 { 12.0 }
fn default_fill_opacity() -> f64 { 0.25 }
fn default_corner_radius() -> f64 { 28.0 }
fn default_arrow_head_size() -> f64 { 44.0 }
fn default_true() -> bool { true }
fn default_trim_end() -> f64 { 1.0 }

impl ExportVectorShape {
    pub fn animated(&self) -> bool {
        self.trim_duration_ms > 0.0
    }

    /// Segundos de fonte geq animada: até o fim do desenho (+1 frame para
    /// garantir um frame já no estado final), sem passar da janela do
    /// elemento. O resto é clone do último frame (tpad em elements.rs).
    pub fn animated_window_seconds(&self, element_seconds: f64) -> f64 {
        let draw_end = (self.trim_delay_ms.max(0.0) + self.trim_duration_ms.max(0.0)) / 1000.0;
        (draw_end + 0.034).min(element_seconds.max(0.034))
    }

    /// Padding mínimo da caixa da fonte para o traço/ponta não cortarem.
    pub fn required_padding(&self) -> u32 {
        let stroke = (self.stroke_width.clamp(1.0, 120.0) / 2.0).ceil() as u32 + 2;
        let head = if self.arrow_head {
            (self.arrow_head_size.clamp(8.0, 240.0) / 2.0).ceil() as u32 + 2
        } else {
            0
        };
        stroke.max(head)
    }
}

fn fmt(value: f64) -> String {
    format!("{value:.4}")
}

fn clamp01(value: f64) -> f64 {
    if value.is_finite() { value.clamp(0.0, 1.0) } else { 0.0 }
}

/// Expressões geq (r, g, b, a) da forma vetorial na caixa da fonte.
/// `shape` é o `element.shape`; (origin_x, origin_y) é o canto da caixa
/// do elemento dentro da fonte (o padding), width/height em px do canvas.
pub(super) fn vector_geq_expressions(
    shape: &str,
    spec: &ExportVectorShape,
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
) -> (String, String, String, String) {
    let w = width.max(2.0);
    let h = height.max(2.0);
    let stroke_width = spec.stroke_width.clamp(1.0, 120.0);
    let inset = (stroke_width / 2.0).min(w / 2.0).min(h / 2.0);
    let inner_w = (w - inset * 2.0).max(1.0);
    let inner_h = (h - inset * 2.0).max(1.0);
    let cx = origin_x + w / 2.0;
    let cy = origin_y + h / 2.0;
    let x0 = origin_x + inset;
    let y0 = origin_y + inset;
    let x1 = origin_x + w - inset;
    let y1 = origin_y + h - inset;
    let corner_radius = spec.corner_radius.clamp(0.0, 600.0).min(inner_w / 2.0).min(inner_h / 2.0);
    let curve = spec.curve.clamp(0.0, 400.0).min((h - stroke_width).max(0.0));
    let rx = (inner_w / 2.0).max(0.5);
    let ry = (inner_h / 2.0).max(0.5);
    let closed = shape == "circle" || shape == "rounded-rect";

    // Comprimento do caminho — mesmas fórmulas de vectorGeometry (TS).
    let length = match shape {
        "circle" => {
            let hr = ((rx - ry) / (rx + ry)).powi(2);
            std::f64::consts::PI * (rx + ry) * (1.0 + 3.0 * hr / (10.0 + (4.0 - 3.0 * hr).sqrt()))
        }
        "rounded-rect" => {
            2.0 * (inner_w + inner_h) - 8.0 * corner_radius
                + 2.0 * std::f64::consts::PI * corner_radius
        }
        "underline" => {
            let steps = 64;
            let mut sum = 0.0;
            for i in 0..=steps {
                let u = i as f64 / steps as f64;
                let dy = 4.0 * curve * (1.0 - 2.0 * u);
                let weight = if i == 0 || i == steps { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
                sum += weight * (inner_w * inner_w + dy * dy).sqrt();
            }
            sum / (3.0 * steps as f64)
        }
        _ => inner_w,
    }
    .max(1.0);

    // Distância ao caminho e posição de arco s(X,Y) (forward).
    let (distance, arc) = match shape {
        "circle" => {
            let theta = format!("atan2(Y-{cy:.2},X-{cx:.2})");
            // Distância radial sem atan2: r(theta) via dx/dy normalizados.
            let dx = format!("(X-{cx:.2})");
            let dy = format!("(Y-{cy:.2})");
            let radius_at = format!(
                "{:.2}*hypot({dx},{dy})/sqrt(({ry:.2}*{dx})*({ry:.2}*{dx})+({rx:.2}*{dy})*({rx:.2}*{dy}))",
                rx * ry,
            );
            let distance = format!("abs(hypot({dx},{dy})-({radius_at}))");
            // Começa no topo (-PI/2), sentido horário com y para baixo.
            let arc = format!("mod({theta}+{:.6},{:.6})/{:.6}*{}", std::f64::consts::FRAC_PI_2, 2.0 * std::f64::consts::PI, 2.0 * std::f64::consts::PI, fmt(length));
            (distance, arc)
        }
        "rounded-rect" => {
            let r = corner_radius;
            let qx = format!("abs(X-{cx:.2})-{:.2}", (inner_w / 2.0 - r).max(0.0));
            let qy = format!("abs(Y-{cy:.2})-{:.2}", (inner_h / 2.0 - r).max(0.0));
            let distance = format!(
                "abs(hypot(max({qx},0),max({qy},0))+min(max({qx},{qy}),0)-{r:.2})"
            );
            let top = (inner_w - 2.0 * r).max(0.0);
            let side = (inner_h - 2.0 * r).max(0.0);
            let arc_len = std::f64::consts::PI * r / 2.0;
            let pi = std::f64::consts::PI;
            // Regiões na ordem do desenho (horário a partir da aresta
            // superior); só importa perto do caminho, onde a região é a
            // do trecho mais próximo.
            let arc = format!(
                "if(lte(Y,{:.2})*gte(X,{:.2})*lte(X,{:.2}),X-{:.2},\
                 if(gt(X,{:.2})*lt(Y,{:.2}),{:.2}+(atan2(Y-{:.2},X-{:.2})+{:.6})*{r:.2},\
                 if(gte(X,{:.2})*gte(Y,{:.2})*lte(Y,{:.2}),{:.2}+Y-{:.2},\
                 if(gt(X,{:.2})*gt(Y,{:.2}),{:.2}+atan2(Y-{:.2},X-{:.2})*{r:.2},\
                 if(gte(Y,{:.2})*gte(X,{:.2})*lte(X,{:.2}),{:.2}+{:.2}-X,\
                 if(lt(X,{:.2})*gt(Y,{:.2}),{:.2}+(atan2(Y-{:.2},X-{:.2})-{:.6})*{r:.2},\
                 if(lte(X,{:.2})*gte(Y,{:.2})*lte(Y,{:.2}),{:.2}+{:.2}-Y,\
                 {:.2}+(atan2(Y-{:.2},X-{:.2})+{pi:.6})*{r:.2})))))))",
                y0 + r, x0 + r, x1 - r, x0 + r,
                x1 - r, y0 + r, top, y0 + r, x1 - r, pi / 2.0,
                x1 - r, y0 + r, y1 - r, top + arc_len, y0 + r,
                x1 - r, y1 - r, top + arc_len + side, y1 - r, x1 - r,
                y1 - r, x0 + r, x1 - r, top + 2.0 * arc_len + side, x1 - r,
                x0 + r, y1 - r, 2.0 * top + 2.0 * arc_len + side, y1 - r, x0 + r, pi / 2.0,
                x0 + r, y0 + r, y1 - r, 2.0 * top + 3.0 * arc_len + side, y1 - r,
                2.0 * top + 2.0 * side + 3.0 * arc_len, y0 + r, x0 + r,
            );
            (distance, arc)
        }
        "underline" => {
            let u = format!("(X-{x0:.2})/{inner_w:.2}");
            let base_y = cy - curve / 2.0;
            let curve_y = format!("{base_y:.2}+{:.2}*({u})*(1-({u}))", 4.0 * curve);
            let distance = format!("abs(Y-({curve_y}))");
            let arc = format!("({u})*{}", fmt(length));
            (distance, arc)
        }
        _ => {
            // line | arrow: distância ao segmento (tampa redonda natural).
            let distance = format!(
                "hypot(max(abs(X-{cx:.2})-{:.2},0),Y-{cy:.2})",
                inner_w / 2.0,
            );
            let arc = format!("X-{x0:.2}");
            (distance, arc)
        }
    };

    // Trim como função de T (tempo da fonte = relativo ao início).
    let (trim_start, trim_end) = trim_expressions(spec);
    let a = format!("({trim_start})*{}", fmt(length));
    let b = format!("({trim_end})*{}", fmt(length));
    let effective_arc = if spec.direction == "reverse" {
        format!("{}-({arc})", fmt(length))
    } else {
        format!("({arc})")
    };
    let cap = if spec.round_cap { stroke_width / 2.0 } else { 0.0 };
    // st/ld do eval do FFmpeg: distância (3), janela de trim em px (0/1)
    // e trimEnd (2) são calculados uma vez por pixel e reusados — sem o
    // cache, a curva de easing reavalia dezenas de vezes por pixel.
    let stroke_cond = format!(
        "lte(ld(3),{:.2})*gte({effective_arc},ld(0)-{cap:.2})*lte({effective_arc},ld(1)+{cap:.2})*gt(ld(1)-ld(0),0.01)",
        stroke_width / 2.0,
    );

    // Ponta da seta na borda dianteira (só formas abertas).
    let head_cond = if spec.arrow_head && !closed {
        arrow_head_condition(shape, spec, x0, cy, inner_w, curve, "ld(2)", "ld(0)", "ld(1)")
    } else {
        "0".to_string()
    };
    let solid_cond = format!("gt(({stroke_cond})+({head_cond}),0)");
    // Gate de banda: longe do caminho (distância > banda) o pixel é só
    // preenchimento/transparente e o geq nem avalia arco/trim/seta —
    // sem isso a expressão inteira roda por pixel e o export arrasta.
    // A banda cobre o traço e as asas da ponta da seta.
    let band = stroke_width / 2.0
        + if spec.arrow_head && !closed {
            spec.arrow_head_size.clamp(8.0, 240.0) * 0.6
        } else {
            0.0
        };
    // Prefixo de cada canal: guarda a distância e, só perto do caminho,
    // a janela de trim; `solid` é a condição já com os caches lidos.
    let near_path = format!("lte(ld(3),{band:.2})");
    let cache_trim = format!("st(0,{a});st(1,{b});st(2,{trim_end});");
    let wrap = |near_value: String, far_value: String| {
        format!("st(3,{distance});if({near_path},({cache_trim}{near_value}),{far_value})")
    };

    let (sr, sg, sb) = hex_rgb_pub(&spec.stroke_color, (0x65, 0xD6, 0xC0));
    if spec.fill_enabled && closed {
        let (fr, fg, fb) = hex_rgb_pub(&spec.fill_color, (0x65, 0xD6, 0xC0));
        let fill_inside = if shape == "circle" {
            format!(
                "lte(pow(X-{cx:.2},2)/{:.2}+pow(Y-{cy:.2},2)/{:.2},1)",
                rx * rx,
                ry * ry,
            )
        } else {
            // SDF do retângulo arredondado <= 0 (mesma conta da distância,
            // sem o abs).
            let r = corner_radius;
            let qx = format!("abs(X-{cx:.2})-{:.2}", (inner_w / 2.0 - r).max(0.0));
            let qy = format!("abs(Y-{cy:.2})-{:.2}", (inner_h / 2.0 - r).max(0.0));
            format!("lte(hypot(max({qx},0),max({qy},0))+min(max({qx},{qy}),0)-{r:.2},0)")
        };
        let fill_alpha = 255.0 * spec.fill_opacity.clamp(0.0, 1.0);
        (
            wrap(format!("if({solid_cond},{sr},{fr})"), fr.to_string()),
            wrap(format!("if({solid_cond},{sg},{fg})"), fg.to_string()),
            wrap(format!("if({solid_cond},{sb},{fb})"), fb.to_string()),
            wrap(
                format!("if({solid_cond},255,if({fill_inside},{fill_alpha:.1},0))"),
                format!("if({fill_inside},{fill_alpha:.1},0)"),
            ),
        )
    } else {
        (
            sr.to_string(),
            sg.to_string(),
            sb.to_string(),
            wrap(format!("if({solid_cond},255,0)"), "0".to_string()),
        )
    }
}

/// (trimStart(T), trimEnd(T)) como expressões; constantes quando estático.
/// Mesma semântica de `trimAtTime` (shapes.ts): lerp com easing entre
/// from/to, clamp 0..1 (easeOutBack passa de 1 no meio).
fn trim_expressions(spec: &ExportVectorShape) -> (String, String) {
    let start = clamp01(spec.trim_start);
    let end = clamp01(spec.trim_end);
    let (start, end) = (start.min(end), start.max(end));
    if !spec.animated() {
        return (fmt(start), fmt(end));
    }
    let from_start = clamp01(spec.trim_from_start);
    let from_end = clamp01(spec.trim_from_end);
    let (from_start, from_end) = (from_start.min(from_end), from_start.max(from_end));
    let delay = spec.trim_delay_ms.max(0.0) / 1000.0;
    let duration = (spec.trim_duration_ms.max(1.0)) / 1000.0;
    let progress = format!("clip((T-{delay:.6})/{duration:.6},0,1)");
    let eased = easing_expression(&spec.trim_easing, &format!("({progress})"));
    let lerp = |from: f64, to: f64| {
        if (to - from).abs() < f64::EPSILON {
            fmt(to)
        } else {
            format!("clip({}+({})*({eased}),0,1)", fmt(from), fmt(to - from))
        }
    };
    (lerp(from_start, start), lerp(from_end, end))
}

/// Triângulo da ponta da seta como condição geq (sinais dos produtos
/// vetoriais consistentes). Vértices espelham `arrowHeadPoints` (TS):
/// ponta na borda dianteira do trim, asas para trás, escala crescendo
/// com o trecho visível no começo do desenho.
#[allow(clippy::too_many_arguments)]
fn arrow_head_condition(
    shape: &str,
    spec: &ExportVectorShape,
    x0: f64,
    cy: f64,
    inner_w: f64,
    curve: f64,
    trim_end: &str,
    a: &str,
    b: &str,
) -> String {
    let forward = spec.direction != "reverse";
    let sign = if forward { 1.0 } else { -1.0 };
    // Fração forward da borda dianteira.
    let frac = if forward {
        format!("({trim_end})")
    } else {
        format!("1-({trim_end})")
    };
    let tip_x = format!("{x0:.2}+({frac})*{inner_w:.2}");
    let (tip_y, dir_x, dir_y) = if shape == "underline" {
        let base_y = cy - curve / 2.0;
        let tip_y = format!("{base_y:.2}+{:.2}*({frac})*(1-({frac}))", 4.0 * curve);
        // dy/dx da parábola; direção unitária do deslocamento.
        let slope = format!("{:.4}*(1-2*({frac}))", 4.0 * curve / inner_w);
        let norm = format!("hypot(1,{slope})");
        (
            tip_y,
            format!("{sign:.0}/({norm})"),
            format!("{sign:.0}*({slope})/({norm})"),
        )
    } else {
        (format!("{cy:.2}"), format!("{sign:.0}"), "0".to_string())
    };
    let head_size = spec.arrow_head_size.clamp(8.0, 240.0);
    let scale = format!("clip((({b})-({a}))/{:.2},0,1)", head_size * 1.2);
    let head_len = format!("{head_size:.2}*({scale})");
    let head_half = format!("({head_len})*0.42");
    let base_x = format!("({tip_x})-({dir_x})*({head_len})");
    let base_y = format!("({tip_y})-({dir_y})*({head_len})");
    let wing1 = (
        format!("({base_x})-({dir_y})*({head_half})"),
        format!("({base_y})+({dir_x})*({head_half})"),
    );
    let wing2 = (
        format!("({base_x})+({dir_y})*({head_half})"),
        format!("({base_y})-({dir_x})*({head_half})"),
    );
    let cross = |px: &str, py: &str, qx: &str, qy: &str| {
        format!("(X-({px}))*(({qy})-({py}))-(Y-({py}))*(({qx})-({px}))")
    };
    let c1 = cross(&tip_x, &tip_y, &wing1.0, &wing1.1);
    let c2 = cross(&wing1.0, &wing1.1, &wing2.0, &wing2.1);
    let c3 = cross(&wing2.0, &wing2.1, &tip_x, &tip_y);
    format!(
        "gt(gte({c1},0)*gte({c2},0)*gte({c3},0)+lte({c1},0)*lte({c2},0)*lte({c3},0),0)*gt(({b})-({a}),0.5)"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(json: serde_json::Value) -> ExportVectorShape {
        serde_json::from_value(json).expect("spec")
    }

    #[test]
    fn static_trim_is_constant_and_animated_uses_time() {
        let (start, end) = trim_expressions(&spec(serde_json::json!({
            "trimStart": 0.25, "trimEnd": 0.75,
        })));
        assert_eq!(start, "0.2500");
        assert_eq!(end, "0.7500");

        let (start, end) = trim_expressions(&spec(serde_json::json!({
            "trimStart": 0, "trimEnd": 1, "trimFromStart": 0, "trimFromEnd": 0,
            "trimDelayMs": 200, "trimDurationMs": 700, "trimEasing": "easeOut",
        })));
        assert_eq!(start, "0.0000");
        assert!(end.contains("clip((T-0.200000)/0.700000,0,1)"), "{end}");
        assert!(end.contains("pow(1-"), "easeOut: {end}");
    }

    #[test]
    fn expressions_cover_each_shape() {
        for shape in ["line", "underline", "circle", "rounded-rect", "arrow"] {
            let (r, _g, _b, a) = vector_geq_expressions(
                shape,
                &spec(serde_json::json!({
                    "strokeColor": "#65a30d", "strokeWidth": 12, "curve": 16,
                    "arrowHead": true, "fillEnabled": true,
                    "trimDurationMs": 700, "trimEasing": "easeOut",
                })),
                30.0, 30.0, 640.0, 300.0,
            );
            assert!(a.contains("lte("), "{shape}: {a}");
            assert!(r.contains("101") || r == "101", "{shape}: {r}");
        }
    }

    #[test]
    fn animated_window_caps_at_element() {
        let animated = spec(serde_json::json!({ "trimDelayMs": 200, "trimDurationMs": 700 }));
        assert!((animated.animated_window_seconds(3.0) - 0.934).abs() < 0.001);
        assert!((animated.animated_window_seconds(0.5) - 0.5).abs() < 0.001);
    }
}
