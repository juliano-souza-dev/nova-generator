//! Expressões por camada na exportação: espelha
//! `features/motion-graphics/expressions.ts` (preview) em expressões
//! FFmpeg — NÃO é amostragem densa em keyframes: wiggle/loop/drift viram
//! a mesma fórmula fechada do frontend na variável de tempo do filtro, e
//! o pulse-audio vira interpolação linear por trechos sobre o envelope
//! amostrado (50 ms) que o frontend manda no payload já recortado,
//! suavizado e com gain aplicado (sliceEnvelopeForExport).
//!
//! Convenções idênticas às do frontend: tempos relativos ao início da
//! camada dona da expressão, x/y em % do canvas, scale/opacity são
//! multiplicadores, rotation em graus. A expressão recebe a string do
//! valor pós-keyframes e devolve a string do novo valor; a lista aplica
//! na ordem. Mudar uma fórmula aqui exige mudar lá (e vice-versa); os
//! testes abaixo fixam valores de referência compartilhados.

use super::keyframes::easing_expression;

#[derive(serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportAudioEnvelope {
    #[serde(default = "default_step_ms")]
    pub step_ms: f64,
    #[serde(default)]
    pub values: Vec<f64>,
    #[serde(default)]
    pub offset_ms: f64,
    #[serde(default)]
    pub valid_from_ms: Option<f64>,
    #[serde(default)]
    pub valid_to_ms: Option<f64>,
}

fn default_step_ms() -> f64 {
    50.0
}

#[derive(serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportExpression {
    #[serde(default)]
    pub property: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    // wiggle
    #[serde(default)]
    pub freq_hz: f64,
    #[serde(default)]
    pub amplitude: f64,
    #[serde(default)]
    pub seed: f64,
    // loop
    #[serde(default)]
    pub period_ms: f64,
    #[serde(default)]
    pub from: f64,
    #[serde(default)]
    pub to: f64,
    #[serde(default)]
    pub easing: String,
    #[serde(default)]
    pub pingpong: bool,
    // pulse-audio
    #[serde(default)]
    pub amount: f64,
    #[serde(default)]
    pub envelope: Option<ExportAudioEnvelope>,
    // drift
    #[serde(default)]
    pub vx: f64,
    #[serde(default)]
    pub vy: f64,
}

fn default_true() -> bool {
    true
}

/// Alguma expressão ligada nesta propriedade? (decide rotate/geq/scale)
pub(super) fn has_enabled_expression(
    expressions: &[ExportExpression],
    property: &str,
) -> bool {
    expressions
        .iter()
        .any(|expression| expression.enabled && expression.property == property)
}

fn fmt(value: f64) -> String {
    format!("{value:.6}")
}

/// Tempo relativo à camada em segundos, na variável do filtro.
/// `layer_start_s` pode ser negativo (fonte começa depois do pai etc.):
/// (t+2) em vez de (t--2) — mesmo cuidado de keyframes.rs.
fn relative_time(time_var: &str, layer_start_s: f64) -> String {
    if layer_start_s.abs() < f64::EPSILON {
        time_var.to_string()
    } else if layer_start_s < 0.0 {
        format!("({time_var}+{})", fmt(-layer_start_s))
    } else {
        format!("({time_var}-{})", fmt(layer_start_s))
    }
}

/// Fase do i-ésimo seno do wiggle (mesma aritmética inteira do TS).
fn wiggle_phase(seed: f64, index: u64) -> f64 {
    let seed = seed.round().clamp(0.0, 999_999.0) as u64;
    ((seed * 2_654_435_761 + index * 2_246_822_519) % 6_283_185) as f64 / 1_000_000.0
}

/// Ruído do wiggle em [-1, 1] como expressão FFmpeg sobre o tempo
/// relativo em segundos (`rel_s`, já parenthesizado se preciso).
fn wiggle_noise_expression(seed: f64, freq_hz: f64, rel_s: &str) -> String {
    let base = format!("(2*PI*{}*{rel_s})", fmt(freq_hz.clamp(0.0, 20.0)));
    format!(
        "((sin({base}+{})+0.5*sin({base}*2.17+{})+0.25*sin({base}*4.31+{}))/1.75)",
        fmt(wiggle_phase(seed, 0)),
        fmt(wiggle_phase(seed, 1)),
        fmt(wiggle_phase(seed, 2)),
    )
}

/// Progresso 0..1 do loop como expressão FFmpeg (mesma curva do TS:
/// fase no período, triângulo se pingpong, easing de keyframe por cima).
fn loop_progress_expression(expression: &ExportExpression, rel_s: &str) -> String {
    let period_s = (expression.period_ms.clamp(50.0, 60_000.0)) / 1000.0;
    // mod() do FFmpeg segue o sinal do dividendo; o TS normaliza p/ [0,1).
    let phase = format!(
        "((mod({rel_s},{})+{})/{})",
        fmt(period_s),
        fmt(period_s),
        fmt(period_s),
    );
    // phase em [0, 2) por causa do +periodo: mod 1 volta p/ [0, 1).
    let phase = format!("mod({phase},1)");
    let triangle = if expression.pingpong {
        format!("if(lt({phase},0.5),{phase}*2,2-2*{phase})")
    } else {
        phase
    };
    let easing = if expression.easing.is_empty() {
        "easeInOut"
    } else {
        expression.easing.as_str()
    };
    easing_expression(easing, &format!("({triangle})"))
}

/// Envelope do pulse-audio como expressão linear por trechos sobre o
/// tempo relativo em segundos. Sem envelope/valores = 0 (fallback).
/// Fora de [validFromMs, validToMs] (coordenada do envelope) vale 0,
/// igual ao sampleAudioEnvelope do frontend.
fn envelope_expression(envelope: &ExportAudioEnvelope, rel_s: &str) -> String {
    let values: Vec<f64> = envelope
        .values
        .iter()
        .map(|value| {
            if value.is_finite() {
                value.clamp(0.0, 1.0)
            } else {
                0.0
            }
        })
        .collect();
    if values.is_empty() {
        return "0".to_string();
    }
    let step_s = if envelope.step_ms > 0.0 {
        envelope.step_ms / 1000.0
    } else {
        0.05
    };
    // Tempo na coordenada do envelope: rel + offset.
    let offset_s = envelope.offset_ms / 1000.0;
    let env_t = if offset_s.abs() < f64::EPSILON {
        rel_s.to_string()
    } else if offset_s < 0.0 {
        format!("({rel_s}-{})", fmt(-offset_s))
    } else {
        format!("({rel_s}+{})", fmt(offset_s))
    };
    // Árvore binária de ifs (profundidade ~log2(n)): o geq avalia a
    // expressão por pixel, uma cadeia linear de 600 trechos pesaria.
    fn build(values: &[f64], first_index: usize, step_s: f64, env_t: &str) -> String {
        if values.len() == 1 {
            return fmt(values[0]);
        }
        if values.len() == 2 {
            let from_s = first_index as f64 * step_s;
            return format!(
                "{}+({})*clip(({env_t}-{})/{},0,1)",
                fmt(values[0]),
                fmt(values[1] - values[0]),
                fmt(from_s),
                fmt(step_s),
            );
        }
        let mid = values.len() / 2;
        // O trecho [mid-1, mid] fica no ramo esquerdo (inclui values[mid]
        // como ponta), o direito começa em values[mid].
        let left = build(&values[..=mid], first_index, step_s, env_t);
        let right = build(&values[mid..], first_index + mid, step_s, env_t);
        let mid_s = (first_index + mid) as f64 * step_s;
        format!("if(lt({env_t},{}),{left},{right})", fmt(mid_s))
    }
    let expression = build(&values, 0, step_s, &env_t);
    // Antes da primeira amostra segura o primeiro valor (como o TS),
    // mas fora do trecho válido o envelope é 0.
    let mut guarded = expression;
    if let Some(valid_from) = envelope.valid_from_ms {
        guarded = format!(
            "if(lt({env_t},{}),0,{guarded})",
            fmt(valid_from / 1000.0)
        );
    }
    if let Some(valid_to) = envelope.valid_to_ms {
        guarded = format!(
            "if(gt({env_t},{}),0,{guarded})",
            fmt(valid_to / 1000.0)
        );
    }
    format!("clip({guarded},0,1)")
}

/// Uma expressão aplicada sobre a string do valor base.
fn apply_one(
    expression: &ExportExpression,
    base: &str,
    rel_s: &str,
) -> String {
    match expression.kind.as_str() {
        "wiggle" => format!(
            "({base})+{}*{}",
            fmt(expression.amplitude),
            wiggle_noise_expression(expression.seed, expression.freq_hz, rel_s),
        ),
        "loop" => {
            let progress = loop_progress_expression(expression, rel_s);
            format!(
                "{}+({})*({progress})",
                fmt(expression.from),
                fmt(expression.to - expression.from),
            )
        }
        "pulse-audio" => {
            let amplitude = expression
                .envelope
                .as_ref()
                .map(|envelope| envelope_expression(envelope, rel_s))
                .unwrap_or_else(|| "0".to_string());
            if expression.property == "scale" || expression.property == "opacity" {
                format!("({base})*(1+{}*({amplitude}))", fmt(expression.amount))
            } else {
                format!("({base})+{}*({amplitude})", fmt(expression.amount))
            }
        }
        "drift" => {
            let velocity = if expression.property == "y" {
                expression.vy
            } else {
                expression.vx
            };
            format!("({base})+{}*{rel_s}", fmt(velocity.clamp(-100.0, 100.0)))
        }
        // Tipo desconhecido (payload antigo/manual): ignora.
        _ => base.to_string(),
    }
}

/// Valor da propriedade depois das expressões ligadas dela, na ordem da
/// lista. `base` é a expressão do valor pós-keyframes; `layer_start_s`
/// é o início da camada dona na variável `time_var` (0 quando a fonte
/// já começa no início da camada). Sem expressão na propriedade,
/// devolve `base` intacta.
pub(super) fn expression_value(
    expressions: &[ExportExpression],
    property: &str,
    base: String,
    time_var: &str,
    layer_start_s: f64,
) -> String {
    let mut value = base;
    let mut rel_s: Option<String> = None;
    for expression in expressions {
        if !expression.enabled || expression.property != property {
            continue;
        }
        let rel = rel_s.get_or_insert_with(|| relative_time(time_var, layer_start_s));
        value = apply_one(expression, &value, rel);
    }
    value
}

/// Amostra uma expressão em Rust (mesma semântica do `sampleExpression`
/// do frontend, sem envelope já suavizado — aqui os valores já vêm
/// suavizados do payload). Só p/ testes de paridade.
#[cfg(test)]
pub(super) fn sample_expression(
    expression: &ExportExpression,
    time_ms: f64,
    base_value: f64,
) -> f64 {
    if !expression.enabled {
        return base_value;
    }
    match expression.kind.as_str() {
        "wiggle" => {
            let t = time_ms / 1000.0;
            let base = 2.0 * std::f64::consts::PI * expression.freq_hz * t;
            let noise = ((base + wiggle_phase(expression.seed, 0)).sin()
                + 0.5 * (base * 2.17 + wiggle_phase(expression.seed, 1)).sin()
                + 0.25 * (base * 4.31 + wiggle_phase(expression.seed, 2)).sin())
                / 1.75;
            base_value + expression.amplitude * noise
        }
        "loop" => {
            let period = expression.period_ms.max(1.0);
            let phase = ((time_ms % period) + period) % period / period;
            let triangle = if expression.pingpong {
                if phase < 0.5 {
                    phase * 2.0
                } else {
                    2.0 - 2.0 * phase
                }
            } else {
                phase
            };
            let eased = match expression.easing.as_str() {
                "linear" => triangle,
                "easeIn" => triangle.powi(3),
                "easeOut" => 1.0 - (1.0 - triangle).powi(3),
                "easeOutExpo" => {
                    if triangle >= 1.0 {
                        1.0
                    } else {
                        1.0 - 2f64.powf(-10.0 * triangle)
                    }
                }
                "easeOutBack" => {
                    1.0 + 2.70158 * (triangle - 1.0).powi(3)
                        + 1.70158 * (triangle - 1.0).powi(2)
                }
                // easeInOut (default do loop) e desconhecidos.
                _ => {
                    if triangle < 0.5 {
                        4.0 * triangle.powi(3)
                    } else {
                        1.0 - (-2.0 * triangle + 2.0).powi(3) / 2.0
                    }
                }
            };
            expression.from + (expression.to - expression.from) * eased
        }
        "pulse-audio" => {
            let amplitude = expression
                .envelope
                .as_ref()
                .map(|envelope| sample_envelope(envelope, time_ms))
                .unwrap_or(0.0);
            if expression.property == "scale" || expression.property == "opacity" {
                base_value * (1.0 + expression.amount * amplitude)
            } else {
                base_value + expression.amount * amplitude
            }
        }
        "drift" => {
            let velocity = if expression.property == "y" {
                expression.vy
            } else {
                expression.vx
            };
            base_value + velocity * time_ms / 1000.0
        }
        _ => base_value,
    }
}

#[cfg(test)]
fn sample_envelope(envelope: &ExportAudioEnvelope, time_ms: f64) -> f64 {
    if envelope.values.is_empty() {
        return 0.0;
    }
    let envelope_ms = time_ms + envelope.offset_ms;
    if let Some(valid_from) = envelope.valid_from_ms {
        if envelope_ms < valid_from {
            return 0.0;
        }
    }
    if let Some(valid_to) = envelope.valid_to_ms {
        if envelope_ms > valid_to {
            return 0.0;
        }
    }
    let step_ms = if envelope.step_ms > 0.0 {
        envelope.step_ms
    } else {
        50.0
    };
    let position = envelope_ms / step_ms;
    let values = &envelope.values;
    let value = if position <= 0.0 {
        values[0]
    } else if position >= (values.len() - 1) as f64 {
        values[values.len() - 1]
    } else {
        let index = position.floor() as usize;
        let fraction = position - index as f64;
        values[index] + (values[index + 1] - values[index]) * fraction
    };
    value.clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expr(json: serde_json::Value) -> ExportExpression {
        serde_json::from_value(json).expect("expression json")
    }

    #[test]
    fn wiggle_is_deterministic_and_bounded_by_amplitude() {
        let wiggle = expr(serde_json::json!({
            "property": "y", "type": "wiggle", "enabled": true,
            "freqHz": 1.6, "amplitude": 0.8, "seed": 42,
        }));
        for time_ms in (0..5000).step_by(37) {
            let value = sample_expression(&wiggle, time_ms as f64, 50.0);
            assert!((value - 50.0).abs() <= 0.8 + 1e-9, "t={time_ms} v={value}");
            // Determinístico: mesma entrada, mesmo valor.
            assert_eq!(value, sample_expression(&wiggle, time_ms as f64, 50.0));
        }
        let text = expression_value(&[wiggle], "y", "50".into(), "t", 1.0);
        assert!(text.contains("sin((2*PI*1.600000*(t-1.000000))"), "{text}");
        assert!(text.contains("/1.75"), "{text}");
    }

    #[test]
    fn loop_pingpong_goes_and_returns() {
        let loop_expr = expr(serde_json::json!({
            "property": "scale", "type": "loop", "enabled": true,
            "periodMs": 1400, "from": 0.96, "to": 1.04,
            "easing": "linear", "pingpong": true,
        }));
        assert!((sample_expression(&loop_expr, 0.0, 1.0) - 0.96).abs() < 1e-9);
        assert!((sample_expression(&loop_expr, 700.0, 1.0) - 1.04).abs() < 1e-9);
        assert!((sample_expression(&loop_expr, 1400.0, 1.0) - 0.96).abs() < 1e-9);
        // Meio da ida = meio do caminho (linear).
        assert!((sample_expression(&loop_expr, 350.0, 1.0) - 1.0).abs() < 1e-9);
        let text = expression_value(&[loop_expr], "scale", "1".into(), "t", 0.0);
        assert!(text.contains("mod("), "{text}");
        assert!(text.contains("0.960000+(0.080000)"), "{text}");
    }

    #[test]
    fn pulse_follows_synthetic_envelope() {
        let pulse = expr(serde_json::json!({
            "property": "scale", "type": "pulse-audio", "enabled": true,
            "amount": 0.25, "smoothing": 0.5,
            "envelope": {
                "stepMs": 50, "values": [0.0, 1.0, 0.0],
                "offsetMs": 0, "validFromMs": 0, "validToMs": 100,
            },
        }));
        assert!((sample_expression(&pulse, 0.0, 1.0) - 1.0).abs() < 1e-9);
        assert!((sample_expression(&pulse, 50.0, 1.0) - 1.25).abs() < 1e-9);
        assert!((sample_expression(&pulse, 25.0, 1.0) - 1.125).abs() < 1e-9);
        // Fora do trecho válido: pulso 0.
        assert!((sample_expression(&pulse, 500.0, 1.0) - 1.0).abs() < 1e-9);
        let text = expression_value(&[pulse], "scale", "1".into(), "t", 2.0);
        assert!(text.contains("(t-2.000000)"), "{text}");
        assert!(text.contains("clip("), "{text}");
    }

    #[test]
    fn drift_and_disabled_and_other_property_are_noops() {
        let drift = expr(serde_json::json!({
            "property": "x", "type": "drift", "enabled": true,
            "vx": 2.0, "vy": 5.0,
        }));
        assert!((sample_expression(&drift, 3000.0, 50.0) - 56.0).abs() < 1e-9);
        // Outra propriedade: base intacta.
        assert_eq!(
            expression_value(&[drift.clone()], "y", "50".into(), "t", 0.0),
            "50",
        );
        let disabled = expr(serde_json::json!({
            "property": "x", "type": "drift", "enabled": false, "vx": 2.0,
        }));
        assert_eq!(
            expression_value(&[disabled], "x", "50".into(), "t", 0.0),
            "50",
        );
        assert!(!has_enabled_expression(&[drift], "rotation"));
    }

    #[test]
    fn ffmpeg_renders_expression_graph() {
        // Mesmo encadeamento de um elemento com wiggle em y, loop em
        // scale, pulse em opacity e drift em x: as expressões precisam
        // renderizar no FFmpeg real.
        use super::super::captions::ffmpeg_escape_expression;
        let expressions = vec![
            expr(serde_json::json!({
                "property": "y", "type": "wiggle", "enabled": true,
                "freqHz": 1.6, "amplitude": 0.8, "seed": 42,
            })),
            expr(serde_json::json!({
                "property": "scale", "type": "loop", "enabled": true,
                "periodMs": 1400, "from": 0.96, "to": 1.04,
                "easing": "easeInOut", "pingpong": true,
            })),
            expr(serde_json::json!({
                "property": "opacity", "type": "pulse-audio", "enabled": true,
                "amount": 0.4,
                "envelope": {
                    "stepMs": 50,
                    "values": [0.1, 0.9, 0.3, 1.0, 0.2, 0.8, 0.4, 0.6],
                    "offsetMs": 100, "validFromMs": 0, "validToMs": 400,
                },
            })),
            expr(serde_json::json!({
                "property": "x", "type": "drift", "enabled": true, "vx": 1.5,
            })),
            expr(serde_json::json!({
                "property": "rotation", "type": "wiggle", "enabled": true,
                "freqHz": 2.0, "amplitude": 3.0, "seed": 7,
            })),
        ];
        let start = 0.5;
        let y = expression_value(&expressions, "y", "50".into(), "t", start);
        let x = expression_value(&expressions, "x", "50".into(), "t", start);
        let scale = expression_value(&expressions, "scale", "1".into(), "t", 0.0);
        let opacity = expression_value(&expressions, "opacity", "1".into(), "T", 0.0);
        let rotation = expression_value(&expressions, "rotation", "0".into(), "t", 0.0);
        let graph = format!(
            "color=c=black:s=1080x1920:r=30:d=1.2[base];\
             color=c=0x65d6c0:s=400x200:r=30:d=1.2,format=rgba,\
             geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*clip({opacity},0,1)',\
             rotate=a='{angle}':ow='ceil(sqrt(iw*iw+ih*ih))':oh='ceil(sqrt(iw*iw+ih*ih))':c=0x00000000,\
             scale=w='max(2\\,447*max(0,{scale}))':h='max(2\\,447*max(0,{scale}))':eval=frame,\
             setpts=PTS-STARTPTS+0.5/TB[src];\
             [base][src]overlay=x='{x_expr}':y='{y_expr}':format=auto:eof_action=pass:shortest=0,format=yuv420p[vout]",
            opacity = ffmpeg_escape_expression(&opacity),
            angle = ffmpeg_escape_expression(&format!("({rotation})*PI/180")),
            scale = ffmpeg_escape_expression(&scale),
            x_expr = ffmpeg_escape_expression(&format!("({x})*10.8-overlay_w/2")),
            y_expr = ffmpeg_escape_expression(&format!("({y})*19.2-overlay_h/2")),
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
}
