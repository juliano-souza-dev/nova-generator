//! Keyframes com easing na exportação: espelha
//! `features/motion-graphics/keyframes.ts` (preview) em expressões FFmpeg.
//!
//! Convenções idênticas às do frontend: `timeMs` relativo ao início da
//! camada, `easing` é a curva do trecho que sai do keyframe, fora do
//! intervalo o valor segura as pontas, x/y em % do canvas 1080x1920,
//! scale/opacity são multiplicadores e rotation é em graus (positivo =
//! horário, como CSS e o filtro `rotate`). Mudar uma curva aqui exige mudar
//! lá (e vice-versa); os testes abaixo fixam os valores de referência.

#[derive(serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportKeyframes {
    #[serde(default)]
    pub x: Vec<ExportKeyframe>,
    #[serde(default)]
    pub y: Vec<ExportKeyframe>,
    #[serde(default)]
    pub scale: Vec<ExportKeyframe>,
    #[serde(default)]
    pub rotation: Vec<ExportKeyframe>,
    #[serde(default)]
    pub opacity: Vec<ExportKeyframe>,
}

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportKeyframe {
    pub time_ms: f64,
    pub value: f64,
    #[serde(default)]
    pub easing: String,
}

impl ExportKeyframes {
    pub(super) fn has_rotation(&self) -> bool {
        !self.rotation.is_empty()
    }
}

/// Track ordenada por tempo, dedupe de mesmo tempo (último vence) e sem
/// valores não finitos — o payload já vem normalizado do frontend, isto é
/// só defesa para payloads antigos/manuais.
fn sorted_track(track: &[ExportKeyframe]) -> Vec<ExportKeyframe> {
    let mut sorted: Vec<ExportKeyframe> = track
        .iter()
        .filter(|kf| kf.time_ms.is_finite() && kf.value.is_finite())
        .cloned()
        .collect();
    sorted.sort_by(|a, b| a.time_ms.partial_cmp(&b.time_ms).unwrap_or(std::cmp::Ordering::Equal));
    sorted.dedup_by(|later, earlier| {
        if (later.time_ms - earlier.time_ms).abs() < f64::EPSILON {
            earlier.value = later.value;
            earlier.easing = later.easing.clone();
            true
        } else {
            false
        }
    });
    sorted
}

fn fmt(value: f64) -> String {
    // Precisão suficiente para tempos/valores; zeros à direita são aceitos
    // pelo parser de expressões do FFmpeg.
    format!("{value:.6}")
}

/// Expressão da curva de easing sobre o progresso `p` (já parenthesizado).
/// Mesmas fórmulas de `keyframeEasingValue` no frontend.
pub(super) fn easing_expression(easing: &str, p: &str) -> String {
    match easing {
        "easeIn" => format!("pow({p},3)"),
        "easeOut" => format!("(1-pow(1-{p},3))"),
        "easeInOut" => format!("if(lt({p},0.5),4*pow({p},3),1-pow(-2*{p}+2,3)/2)"),
        "easeOutExpo" => format!("if(gte({p},1),1,1-pow(2,-10*{p}))"),
        "easeOutBack" => format!("(1+2.70158*pow({p}-1,3)+1.70158*pow({p}-1,2))"),
        // "linear" e qualquer easing desconhecido (payload antigo).
        _ => p.to_string(),
    }
}

/// Expressão FFmpeg que amostra a track no tempo da camada.
///
/// `time_var` é a variável de tempo do filtro destino ("t" na maioria,
/// "T" no geq) e `layer_start_s` é o início da camada na timeline quando
/// `time_var` é absoluto; passe 0 quando o stream já começa no início da
/// camada (fontes de elemento/ícone antes do setpts). `None` = sem track.
pub(super) fn keyframe_expression(
    track: &[ExportKeyframe],
    time_var: &str,
    layer_start_s: f64,
) -> Option<String> {
    let sorted = sorted_track(track);
    let first = sorted.first()?;
    if sorted.len() == 1 {
        return Some(fmt(first.value));
    }
    // layer_start_s pode ser negativo (fonte da camada começa depois do
    // início do pai, parenting.rs): (t+2) em vez de (t--2).
    let relative = if layer_start_s.abs() < f64::EPSILON {
        time_var.to_string()
    } else if layer_start_s < 0.0 {
        format!("({time_var}+{})", fmt(-layer_start_s))
    } else {
        format!("({time_var}-{})", fmt(layer_start_s))
    };
    // if(lt(rel,t1), v0, if(lt(rel,t2), interp0, ... vN))
    let mut expression = fmt(sorted.last().unwrap().value);
    for pair in sorted.windows(2).rev() {
        let (from, to) = (&pair[0], &pair[1]);
        let from_s = from.time_ms.max(0.0) / 1000.0;
        let to_s = to.time_ms.max(0.0) / 1000.0;
        let span = (to_s - from_s).max(0.001);
        let progress = format!("clip(({relative}-{})/{},0,1)", fmt(from_s), fmt(span));
        let eased = easing_expression(&from.easing, &format!("({progress})"));
        let interpolated = format!(
            "{}+({})*({eased})",
            fmt(from.value),
            fmt(to.value - from.value),
        );
        expression = format!("if(lt({relative},{}),{interpolated},{expression})", fmt(to_s));
    }
    Some(expression)
}

/// Amostra a track em Rust (mesma semântica do `sampleKeyframes` do
/// frontend). Usado nos testes de paridade das curvas.
#[cfg(test)]
pub(super) fn sample_keyframes(track: &[ExportKeyframe], time_ms: f64) -> Option<f64> {
    let sorted = sorted_track(track);
    let first = sorted.first()?;
    let last = sorted.last().unwrap();
    if time_ms <= first.time_ms {
        return Some(first.value);
    }
    if time_ms >= last.time_ms {
        return Some(last.value);
    }
    for pair in sorted.windows(2) {
        let (from, to) = (&pair[0], &pair[1]);
        if time_ms < from.time_ms || time_ms > to.time_ms {
            continue;
        }
        let span = to.time_ms - from.time_ms;
        if span <= 0.0 {
            return Some(to.value);
        }
        let t = ((time_ms - from.time_ms) / span).clamp(0.0, 1.0);
        let eased = match from.easing.as_str() {
            "easeIn" => t * t * t,
            "easeOut" => 1.0 - (1.0 - t).powi(3),
            "easeInOut" => {
                if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(3) / 2.0 }
            }
            "easeOutExpo" => if t >= 1.0 { 1.0 } else { 1.0 - 2f64.powf(-10.0 * t) },
            "easeOutBack" => 1.0 + 2.70158 * (t - 1.0).powi(3) + 1.70158 * (t - 1.0).powi(2),
            _ => t,
        };
        return Some(from.value + (to.value - from.value) * eased);
    }
    Some(last.value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kf(time_ms: f64, value: f64, easing: &str) -> ExportKeyframe {
        ExportKeyframe { time_ms, value, easing: easing.to_string() }
    }

    #[test]
    fn empty_track_has_no_expression() {
        assert!(keyframe_expression(&[], "t", 0.0).is_none());
        assert!(sample_keyframes(&[], 0.0).is_none());
    }

    #[test]
    fn single_keyframe_is_constant() {
        let track = [kf(200.0, 1.5, "easeOutBack")];
        assert_eq!(keyframe_expression(&track, "t", 1.0).unwrap(), "1.500000");
        assert_eq!(sample_keyframes(&track, 0.0), Some(1.5));
        assert_eq!(sample_keyframes(&track, 9999.0), Some(1.5));
    }

    #[test]
    fn expression_is_piecewise_with_relative_time() {
        let track = [kf(0.0, 0.8, "easeOutBack"), kf(350.0, 1.05, "easeOut"), kf(600.0, 1.0, "linear")];
        let expr = keyframe_expression(&track, "t", 2.0).unwrap();
        assert!(expr.contains("(t-2.000000)"), "tempo relativo: {expr}");
        assert!(expr.contains("2.70158*pow("), "easeOutBack: {expr}");
        assert!(expr.contains("1-pow(1-("), "easeOut: {expr}");
        assert!(expr.starts_with("if(lt((t-2.000000),0.350000),"), "{expr}");
        assert!(expr.ends_with(",1.000000))"), "segura o último valor: {expr}");
    }

    #[test]
    fn sampling_matches_the_frontend_curves() {
        // TAKE gigante: 0.8 -> 1.05 (easeOutBack, overshoot > 1.05) -> 1.
        let track = [kf(0.0, 0.8, "easeOutBack"), kf(350.0, 1.05, "easeOut"), kf(600.0, 1.0, "linear")];
        assert_eq!(sample_keyframes(&track, -100.0), Some(0.8));
        let mid = sample_keyframes(&track, 245.0).unwrap(); // t=0.7 do 1º trecho
        assert!(mid > 1.05, "overshoot acima do alvo: {mid}");
        assert!((sample_keyframes(&track, 350.0).unwrap() - 1.05).abs() < 1e-9);
        assert_eq!(sample_keyframes(&track, 600.0), Some(1.0));
        assert_eq!(sample_keyframes(&track, 5000.0), Some(1.0));

        // easeOutExpo sobe rápido: em 30% do trecho já passou de 85%.
        let rise = [kf(0.0, 78.0, "easeOutExpo"), kf(500.0, 68.0, "linear")];
        let y = sample_keyframes(&rise, 150.0).unwrap();
        assert!(y < 78.0 - 0.85 * 10.0, "y={y}");

        // easeInOut é simétrica no meio.
        let sym = [kf(0.0, 0.0, "easeInOut"), kf(1000.0, 10.0, "linear")];
        assert!((sample_keyframes(&sym, 500.0).unwrap() - 5.0).abs() < 1e-9);
    }

    #[test]
    fn unsorted_and_duplicate_times_are_normalized() {
        let track = [kf(500.0, 2.0, "linear"), kf(0.0, 1.0, "linear"), kf(500.0, 3.0, "linear")];
        assert_eq!(sample_keyframes(&track, 500.0), Some(3.0));
        assert_eq!(sample_keyframes(&track, 250.0), Some(2.0));
    }
}
