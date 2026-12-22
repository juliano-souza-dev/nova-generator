//! Null objects + parenting na exportação: espelha
//! `features/motion-graphics/parenting.ts` em expressões FFmpeg.
//!
//! O frontend manda, por camada filha, a `parentChain` (nulos do pai
//! imediato até a raiz, já validada/sem ciclo). Aqui compomos o transform
//! afim dos pais como expressões na variável de tempo do filtro destino:
//!
//!   mundo(px) = [a b; c d] · design(px) + [tx, ty]
//!
//! onde cada nulo contribui `âncoraAtual + R(rotação)·S(escala)·
//! (design − âncoraRepouso)` com os próprios keyframes (relativos ao
//! `startMs` dele) e o avô compõe por fora (`T_avô ∘ T_pai`). Escala e
//! opacidade compostas multiplicam as do filho; rotação soma. Nulo parado
//! (escala 1, rotação 0, sem keyframe de posição) é identidade.
//!
//! O nulo em si nunca renderiza: ele só existe dentro da cadeia dos
//! filhos (o payload nem o inclui em `motionElements`).

use super::expressions::{expression_value, has_enabled_expression, ExportExpression};
use super::keyframes::{keyframe_expression, ExportKeyframes};

/// Teto da cadeia (mesmo `MAX_PARENT_DEPTH` do frontend).
const MAX_PARENT_DEPTH: usize = 8;

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportParentNull {
    #[serde(default)]
    pub id: String,
    #[serde(default = "default_center")]
    pub x: f64,
    #[serde(default = "default_center")]
    pub y: f64,
    #[serde(default)]
    pub start_ms: f64,
    #[serde(default = "default_one")]
    pub scale: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub keyframes: ExportKeyframes,
    /// Expressões do nulo (expressions.ts/expressions.rs).
    #[serde(default)]
    pub expressions: Vec<ExportExpression>,
}

fn default_center() -> f64 { 50.0 }
fn default_one() -> f64 { 1.0 }

/// Expressões do transform composto dos pais num tempo de filtro.
pub(super) struct ParentExpressions {
    /// Escala uniforme composta (multiplica a do filho).
    pub scale: String,
    /// Rotação composta em graus; `None` = identicamente zero.
    pub rotation: Option<String>,
    /// Opacidade composta 0..1 (multiplica a do filho).
    pub opacity: String,
    a: String,
    b: String,
    c: String,
    d: String,
    tx: String,
    ty: String,
}

impl ParentExpressions {
    /// Ponto de design (px, expressões) -> ponto de mundo (px).
    pub(super) fn transform_point(&self, x_expr: &str, y_expr: &str) -> (String, String) {
        (
            format!("({})*({x_expr})+({})*({y_expr})+({})", self.a, self.b, self.tx),
            format!("({})*({x_expr})+({})*({y_expr})+({})", self.c, self.d, self.ty),
        )
    }

    /// Vetor de deslocamento local (px) sob a parte linear dos pais
    /// (slide de entrada gira/escala junto com o pai).
    pub(super) fn transform_vector(&self, x_expr: &str, y_expr: &str) -> (String, String) {
        (
            format!("({})*({x_expr})+({})*({y_expr})", self.a, self.b),
            format!("({})*({x_expr})+({})*({y_expr})", self.c, self.d),
        )
    }

    pub(super) fn has_rotation(&self) -> bool {
        self.rotation.is_some()
    }
}

fn fmt(value: f64) -> String {
    format!("{value:.6}")
}

/// Expressões de um único nulo. `time_offset_s` é quanto somar à variável
/// de tempo para chegar ao tempo absoluto da timeline (0 na cadeia
/// principal; `start` da camada nas fontes que começam em 0).
fn null_expressions(
    null: &ExportParentNull,
    time_var: &str,
    time_offset_s: f64,
) -> ParentExpressions {
    // Keyframes do nulo são relativos ao startMs dele; na variável do
    // filtro isso vira (time_var - (start - offset)). Expressões do nulo
    // aplicam depois dos keyframes dele (expressions.rs), no mesmo relógio.
    let layer_start_s = null.start_ms / 1000.0 - time_offset_s;
    let expressed = |property: &str, base: String| {
        expression_value(&null.expressions, property, base, time_var, layer_start_s)
    };
    let current_x_pct = expressed(
        "x",
        keyframe_expression(&null.keyframes.x, time_var, layer_start_s)
            .unwrap_or_else(|| fmt(null.x)),
    );
    let current_y_pct = expressed(
        "y",
        keyframe_expression(&null.keyframes.y, time_var, layer_start_s)
            .unwrap_or_else(|| fmt(null.y)),
    );
    let keyframe_scale = expressed(
        "scale",
        keyframe_expression(&null.keyframes.scale, time_var, layer_start_s)
            .unwrap_or_else(|| "1".to_string()),
    );
    let scale = format!("max(0,{}*({keyframe_scale}))", fmt(null.scale));
    let keyframe_rotation =
        keyframe_expression(&null.keyframes.rotation, time_var, layer_start_s);
    let has_rotation = null.rotation.abs() > f64::EPSILON
        || keyframe_rotation.is_some()
        || has_enabled_expression(&null.expressions, "rotation");
    let rotation = if has_rotation {
        Some(expressed(
            "rotation",
            format!(
                "{}+({})",
                fmt(null.rotation),
                keyframe_rotation.unwrap_or_else(|| "0".to_string()),
            ),
        ))
    } else {
        None
    };
    let keyframe_opacity = expressed(
        "opacity",
        keyframe_expression(&null.keyframes.opacity, time_var, layer_start_s)
            .unwrap_or_else(|| "1".to_string()),
    );
    let opacity = format!(
        "clip({},0,1)*clip({keyframe_opacity},0,1)",
        fmt(null.opacity),
    );
    let theta = format!(
        "({})*PI/180",
        rotation.clone().unwrap_or_else(|| "0".to_string()),
    );
    let a = format!("({scale})*cos({theta})");
    let b = format!("(-({scale})*sin({theta}))");
    let c = format!("({scale})*sin({theta})");
    let d = format!("({scale})*cos({theta})");
    let rest_x_px = null.x / 100.0 * 1080.0;
    let rest_y_px = null.y / 100.0 * 1920.0;
    let tx = format!(
        "({current_x_pct})*10.8-(({a})*{}+({b})*{})",
        fmt(rest_x_px),
        fmt(rest_y_px),
    );
    let ty = format!(
        "({current_y_pct})*19.2-(({c})*{}+({d})*{})",
        fmt(rest_x_px),
        fmt(rest_y_px),
    );
    ParentExpressions { scale, rotation, opacity, a, b, c, d, tx, ty }
}

/// Compõe `outer ∘ inner` (aplica inner primeiro, depois outer).
fn compose(outer: ParentExpressions, inner: ParentExpressions) -> ParentExpressions {
    let rotation = match (outer.rotation, inner.rotation) {
        (Some(outer), Some(inner)) => Some(format!("({outer})+({inner})")),
        (Some(outer), None) => Some(outer),
        (None, Some(inner)) => Some(inner),
        (None, None) => None,
    };
    ParentExpressions {
        scale: format!("({})*({})", outer.scale, inner.scale),
        rotation,
        opacity: format!("({})*({})", outer.opacity, inner.opacity),
        a: format!("({})*({})+({})*({})", outer.a, inner.a, outer.b, inner.c),
        b: format!("({})*({})+({})*({})", outer.a, inner.b, outer.b, inner.d),
        c: format!("({})*({})+({})*({})", outer.c, inner.a, outer.d, inner.c),
        d: format!("({})*({})+({})*({})", outer.c, inner.b, outer.d, inner.d),
        tx: format!("({})*({})+({})*({})+({})", outer.a, inner.tx, outer.b, inner.ty, outer.tx),
        ty: format!("({})*({})+({})*({})+({})", outer.c, inner.tx, outer.d, inner.ty, outer.ty),
    }
}

/// Transform composto da cadeia (pai imediato primeiro) ou `None` sem pai.
/// `time_offset_s`: tempo absoluto = `time_var + time_offset_s`.
pub(super) fn parent_expressions(
    chain: &[ExportParentNull],
    time_var: &str,
    time_offset_s: f64,
) -> Option<ParentExpressions> {
    let mut iter = chain.iter().take(MAX_PARENT_DEPTH);
    let first = iter.next()?;
    let mut composed = null_expressions(first, time_var, time_offset_s);
    for ancestor in iter {
        composed = compose(null_expressions(ancestor, time_var, time_offset_s), composed);
    }
    Some(composed)
}

/// A cadeia tem alguma rotação (base ou keyframe)? Decide o filtro rotate.
pub(super) fn chain_has_rotation(chain: &[ExportParentNull]) -> bool {
    chain.iter().take(MAX_PARENT_DEPTH).any(|null| {
        null.rotation.abs() > f64::EPSILON
            || null.keyframes.has_rotation()
            || has_enabled_expression(&null.expressions, "rotation")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::keyframes::sample_keyframes;

    fn null(json: serde_json::Value) -> ExportParentNull {
        serde_json::from_value(json).expect("null json")
    }

    /// Espelho numérico de resolveParentTransform (parenting.ts) p/ paridade.
    fn sample_chain(chain: &[ExportParentNull], time_ms: f64, x_pct: f64, y_pct: f64) -> (f64, f64, f64, f64) {
        // (x%, y%, scale, rotation) do ponto de design sob a cadeia.
        let mut point = (x_pct / 100.0 * 1080.0, y_pct / 100.0 * 1920.0);
        let mut scale = 1.0;
        let mut rotation = 0.0;
        for null in chain.iter().take(MAX_PARENT_DEPTH) {
            let rel = time_ms - null.start_ms;
            let cur_x = sample_keyframes(&null.keyframes.x, rel).unwrap_or(null.x);
            let cur_y = sample_keyframes(&null.keyframes.y, rel).unwrap_or(null.y);
            let s = (null.scale * sample_keyframes(&null.keyframes.scale, rel).unwrap_or(1.0)).max(0.0);
            let rot = null.rotation + sample_keyframes(&null.keyframes.rotation, rel).unwrap_or(0.0);
            let theta = rot * std::f64::consts::PI / 180.0;
            let rest = (null.x / 100.0 * 1080.0, null.y / 100.0 * 1920.0);
            let dx = point.0 - rest.0;
            let dy = point.1 - rest.1;
            point = (
                cur_x / 100.0 * 1080.0 + s * (theta.cos() * dx - theta.sin() * dy),
                cur_y / 100.0 * 1920.0 + s * (theta.sin() * dx + theta.cos() * dy),
            );
            scale *= s;
            rotation += rot;
        }
        (point.0 / 1080.0 * 100.0, point.1 / 1920.0 * 100.0, scale, rotation)
    }

    #[test]
    fn empty_chain_has_no_expressions() {
        assert!(parent_expressions(&[], "t", 0.0).is_none());
        assert!(!chain_has_rotation(&[]));
    }

    #[test]
    fn resting_null_is_identity_in_expressions_and_numbers() {
        let chain = [null(serde_json::json!({
            "id": "cam", "x": 20, "y": 80, "startMs": 0,
            "scale": 1, "rotation": 0, "opacity": 1,
        }))];
        let expr = parent_expressions(&chain, "t", 0.0).unwrap();
        assert!(!expr.has_rotation());
        let (x, y, scale, rotation) = sample_chain(&chain, 1000.0, 50.0, 30.0);
        assert!((x - 50.0).abs() < 1e-9 && (y - 30.0).abs() < 1e-9);
        assert!((scale - 1.0).abs() < 1e-9 && rotation.abs() < 1e-9);
    }

    #[test]
    fn camera_keyframes_and_parallax_chain_match_frontend() {
        // Mesmos números do parenting.test.ts: frente -8, fundo -4 => -12.
        let chain = [
            null(serde_json::json!({
                "id": "frente", "x": 50, "y": 50, "startMs": 0, "parentId": "fundo",
                "keyframes": { "x": [
                    { "timeMs": 0, "value": 50, "easing": "linear" },
                    { "timeMs": 1000, "value": 42, "easing": "linear" },
                ] },
            })),
            null(serde_json::json!({
                "id": "fundo", "x": 50, "y": 50, "startMs": 0,
                "keyframes": { "x": [
                    { "timeMs": 0, "value": 50, "easing": "linear" },
                    { "timeMs": 1000, "value": 46, "easing": "linear" },
                ] },
            })),
        ];
        let (x, _, _, _) = sample_chain(&chain, 1000.0, 50.0, 30.0);
        assert!((x - 38.0).abs() < 1e-9, "x={x}");
        let expr = parent_expressions(&chain, "t", 0.0).unwrap();
        let (x_expr, _) = expr.transform_point("540", "576");
        // As duas tracks de x aparecem compostas na expressão final.
        assert!(x_expr.contains("42.000000"), "{x_expr}");
        assert!(x_expr.contains("46.000000"), "{x_expr}");
    }

    #[test]
    fn rotation_and_scale_compose_like_frontend() {
        // Filho 20% de altura acima da âncora, pai gira 90°: vai p/ direita.
        let chain = [null(serde_json::json!({
            "id": "cam", "x": 50, "y": 50, "startMs": 0,
            "scale": 1, "rotation": 90, "opacity": 0.5,
        }))];
        assert!(chain_has_rotation(&chain));
        let (x, y, _, rotation) = sample_chain(&chain, 0.0, 50.0, 30.0);
        assert!((x - (50.0 + 384.0 / 1080.0 * 100.0)).abs() < 1e-9, "x={x}");
        assert!((y - 50.0).abs() < 1e-9, "y={y}");
        assert!((rotation - 90.0).abs() < 1e-9);
        let expr = parent_expressions(&chain, "t", 0.0).unwrap();
        assert_eq!(expr.rotation.as_deref(), Some("90.000000+(0)"));
        assert!(expr.opacity.contains("clip(0.500000,0,1)"), "{}", expr.opacity);
    }

    #[test]
    fn ffmpeg_renders_parented_overlay_expressions() {
        // Mesmo encadeamento do export de imagem sobreposta filha de uma
        // câmera (geq opacidade -> rotate -> scale eval -> overlay no
        // centro final): as expressões precisam renderizar no FFmpeg real.
        use super::super::captions::ffmpeg_escape_expression;
        let chain = [null(serde_json::json!({
            "id": "cam", "x": 50, "y": 50, "startMs": 0,
            "scale": 1, "rotation": 0, "opacity": 1,
            "keyframes": {
                "x": [
                    { "timeMs": 0, "value": 50, "easing": "easeInOut" },
                    { "timeMs": 1000, "value": 42, "easing": "linear" }
                ],
                "scale": [
                    { "timeMs": 0, "value": 1, "easing": "easeOut" },
                    { "timeMs": 1000, "value": 1.2, "easing": "linear" }
                ],
                "rotation": [
                    { "timeMs": 0, "value": 0, "easing": "easeInOut" },
                    { "timeMs": 1000, "value": -6, "easing": "linear" }
                ],
                "opacity": [
                    { "timeMs": 0, "value": 0.5, "easing": "easeOut" },
                    { "timeMs": 500, "value": 1, "easing": "linear" }
                ]
            }
        }))];
        let parent = parent_expressions(&chain, "t", 0.0).unwrap();
        let parent_geq = parent_expressions(&chain, "T", 0.0).unwrap();
        let opacity = ffmpeg_escape_expression(&parent_geq.opacity);
        let angle = ffmpeg_escape_expression(
            &format!("({})*PI/180", parent.rotation.clone().unwrap()),
        );
        let scale = ffmpeg_escape_expression(&parent.scale);
        let (world_x, world_y) = parent.transform_point("540", "960");
        let x_expr = ffmpeg_escape_expression(&format!("({world_x})-overlay_w/2"));
        let y_expr = ffmpeg_escape_expression(&format!("({world_y})-overlay_h/2"));
        let graph = format!(
            "color=c=black:s=1080x1920:r=30:d=1.2[base];\
             color=c=0x65d6c0:s=400x400:r=30:d=1.2,format=rgba,\
             geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*({opacity})',\
             rotate=a='{angle}':ow='ceil(sqrt(iw*iw+ih*ih))':oh='ceil(sqrt(iw*iw+ih*ih))':c=0x00000000,\
             scale=w='max(2\\,566*({scale}))':h='max(2\\,566*({scale}))':eval=frame[src];\
             [base][src]overlay=x='{x_expr}':y='{y_expr}':format=auto:eof_action=pass:shortest=0,format=yuv420p[vout]"
        );
        let result = crate::process::hidden_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error", "-filter_complex"])
            .arg(&graph)
            .args(["-map", "[vout]", "-frames:v", "36", "-f", "null", "-"])
            .output();
        let output = match result {
            Ok(output) => output,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => panic!("ffmpeg spawn failed: {error}"),
        };
        assert!(
            output.status.success(),
            "ffmpeg failed: {}\ngraph: {graph}",
            String::from_utf8_lossy(&output.stderr),
        );
    }

    #[test]
    fn source_time_offset_shifts_parent_keyframes() {
        // Fonte da camada começa em 0 mas a camada entra em t=2s; o pai
        // começa em 3s: na variável da fonte, o relativo é (t-1).
        let chain = [null(serde_json::json!({
            "id": "cam", "x": 50, "y": 50, "startMs": 3000,
            "keyframes": { "x": [
                { "timeMs": 0, "value": 50, "easing": "linear" },
                { "timeMs": 1000, "value": 60, "easing": "linear" },
            ] },
        }))];
        let expr = parent_expressions(&chain, "t", 2.0).unwrap();
        let (x_expr, _) = expr.transform_point("540", "960");
        assert!(x_expr.contains("(t-1.000000)"), "{x_expr}");
        // Pai antes do início da fonte: layer_start negativo vira (t+...).
        let early = [null(serde_json::json!({
            "id": "cam", "x": 50, "y": 50, "startMs": 0,
            "keyframes": { "x": [
                { "timeMs": 0, "value": 50, "easing": "linear" },
                { "timeMs": 1000, "value": 60, "easing": "linear" },
            ] },
        }))];
        let expr = parent_expressions(&early, "t", 2.0).unwrap();
        let (x_expr, _) = expr.transform_point("540", "960");
        assert!(x_expr.contains("(t+2.000000)"), "{x_expr}");
        assert!(!x_expr.contains("(t--"), "{x_expr}");
    }
}
