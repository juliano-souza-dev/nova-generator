//! Fundo animado (partículas / gradiente vivo / grade em movimento):
//! espelho FFmpeg de `features/motion-graphics/backgrounds.ts`.
//!
//! Tempo da fonte começa em 0 = tempo relativo ao início do elemento,
//! igual ao preview em canvas. Estratégias medidas no FFmpeg real
//! (1080x1920, 30 fps): máscara `geq` em tela cheia recalculando
//! sin/mod por pixel é lenta demais (gradiente em meia resolução:
//! ~28 s por segundo de vídeo), então cada variante usa o caminho
//! barato equivalente:
//! - partículas: um disco estático por partícula (geq 1 frame +
//!   loop) composto com `overlay` cuja posição x/y é expressão em t
//!   (centro determinístico pelo mesmo hash inteiro do TS, subida +
//!   deriva senoidal, wrap) — ~0,7 s por segundo com 60 partículas.
//!   Teto de MAX_EXPORT_PARTICLES no export (preview aceita 300).
//! - grade: tile estático maior que a caixa (linhas via geq 1 frame)
//!   deslizando com `overlay` x/y modular — ~0,8 s/s.
//! - gradiente: `geq` só do canal lum (u projetado na linha do
//!   gradiente, ângulo CSS girando) em 1/4 de resolução + `lutrgb`
//!   para as cores + scale — ~1,3 s/s, geometria exata.
//! A montagem da fonte (base + marca via alphamerge/overlay, entrada,
//! keyframes, efeitos, pai) fica em `elements.rs::background`, que
//! reusa o `composite` dos outros elementos.

use super::elements::hex_rgb_pub;

/// Teto de partículas no export (custo do geq cresce com a quantidade).
pub(super) const MAX_EXPORT_PARTICLES: usize = 120;

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportBackground {
    #[serde(default)]
    pub variant: String,
    #[serde(default = "default_base_color")]
    pub base_color: String,
    #[serde(default)]
    pub base_opacity: f64,
    #[serde(default = "default_particle_count")]
    pub particle_count: f64,
    #[serde(default = "default_particle_size")]
    pub particle_size: f64,
    #[serde(default = "default_particle_color")]
    pub particle_color: String,
    #[serde(default = "default_particle_opacity")]
    pub particle_opacity: f64,
    #[serde(default = "default_particle_speed")]
    pub particle_speed: f64,
    #[serde(default = "default_particle_spread")]
    pub particle_spread: f64,
    #[serde(default = "default_seed")]
    pub seed: f64,
    #[serde(default)]
    pub gradient_colors: Vec<String>,
    #[serde(default = "default_gradient_angle")]
    pub gradient_angle: f64,
    #[serde(default = "default_gradient_speed")]
    pub gradient_speed: f64,
    #[serde(default = "default_one")]
    pub gradient_opacity: f64,
    #[serde(default = "default_grid_spacing")]
    pub grid_spacing: f64,
    #[serde(default = "default_grid_color")]
    pub grid_color: String,
    #[serde(default = "default_grid_opacity")]
    pub grid_opacity: f64,
    #[serde(default = "default_grid_thickness")]
    pub grid_thickness: f64,
    #[serde(default = "default_grid_speed")]
    pub grid_speed: f64,
    #[serde(default = "default_grid_direction")]
    pub grid_direction: f64,
}

fn default_one() -> f64 { 1.0 }
// Defaults de campo = defaultBackground() no TS.
fn default_base_color() -> String { "#ffffff".into() }
fn default_particle_count() -> f64 { 60.0 }
fn default_particle_size() -> f64 { 7.0 }
fn default_particle_color() -> String { "#65a30d".into() }
fn default_particle_opacity() -> f64 { 0.55 }
fn default_particle_speed() -> f64 { 55.0 }
fn default_particle_spread() -> f64 { 0.7 }
fn default_seed() -> f64 { 42.0 }
fn default_gradient_angle() -> f64 { 135.0 }
fn default_gradient_speed() -> f64 { 4.0 }
fn default_grid_spacing() -> f64 { 90.0 }
fn default_grid_color() -> String { "#ffffff".into() }
fn default_grid_opacity() -> f64 { 0.18 }
fn default_grid_thickness() -> f64 { 2.0 }
fn default_grid_speed() -> f64 { 30.0 }
fn default_grid_direction() -> f64 { 90.0 }

fn clamp(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if value.is_finite() { value.clamp(min, max) } else { fallback }
}

impl ExportBackground {
    /// Mesmos clamps/padrões de `normalizeBackground` no TS (defesa:
    /// o payload já vem normalizado, mas o Rust não confia).
    pub(super) fn normalized(mut self) -> Self {
        if !matches!(self.variant.as_str(), "particles" | "gradient" | "grid") {
            self.variant = "particles".into();
        }
        if self.base_color.is_empty() { self.base_color = "#ffffff".into(); }
        self.base_opacity = clamp(self.base_opacity, 0.0, 1.0, 0.0);
        self.particle_count = clamp(self.particle_count, 0.0, 300.0, 60.0);
        self.particle_size = clamp(self.particle_size, 1.0, 40.0, 7.0);
        if self.particle_color.is_empty() { self.particle_color = "#65a30d".into(); }
        self.particle_opacity = clamp(self.particle_opacity, 0.0, 1.0, 0.55);
        self.particle_speed = clamp(self.particle_speed, 0.0, 400.0, 55.0);
        self.particle_spread = clamp(self.particle_spread, 0.0, 1.0, 0.7);
        self.seed = clamp(self.seed, 0.0, 999999.0, 42.0).round();
        let defaults = ["#0b1026", "#3b0764", "#0f766e"];
        self.gradient_colors.truncate(3);
        for (index, color) in self.gradient_colors.iter_mut().enumerate() {
            if color.is_empty() { *color = defaults[index].into(); }
        }
        while self.gradient_colors.len() < 2 {
            let index = self.gradient_colors.len();
            self.gradient_colors.push(defaults[index].into());
        }
        self.gradient_angle = clamp(self.gradient_angle, -360.0, 360.0, 135.0);
        self.gradient_speed = clamp(self.gradient_speed, -90.0, 90.0, 4.0);
        self.gradient_opacity = clamp(self.gradient_opacity, 0.0, 1.0, 1.0);
        self.grid_spacing = clamp(self.grid_spacing, 24.0, 400.0, 90.0);
        if self.grid_color.is_empty() { self.grid_color = "#ffffff".into(); }
        self.grid_opacity = clamp(self.grid_opacity, 0.0, 1.0, 0.18);
        self.grid_thickness = clamp(self.grid_thickness, 1.0, 12.0, 2.0);
        self.grid_speed = clamp(self.grid_speed, 0.0, 400.0, 30.0);
        self.grid_direction = clamp(self.grid_direction, -360.0, 360.0, 90.0);
        self
    }
}

/// Hash determinístico (seed, índice, sal) -> [0, 1): espelho exato de
/// `particleHash01` no TS (aritmética u32 com wrapping).
pub(super) fn particle_hash01(seed: u32, index: u32, salt: u32) -> f64 {
    let mut h = seed
        ^ (index.wrapping_add(1)).wrapping_mul(0x9e37_79b1)
        ^ (salt.wrapping_add(1)).wrapping_mul(0x85eb_ca6b);
    h = (h ^ (h >> 15)).wrapping_mul(0x2c1b_3c6d);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297a_2d39);
    h ^= h >> 15;
    h as f64 / 4294967296.0
}

/// Parâmetros constantes da partícula i (o movimento entra na
/// expressão): posição base, raio, velocidade, alfa 0..255 e deriva.
pub(super) struct ParticleParams {
    pub base_x: f64,
    pub base_y: f64,
    pub radius: f64,
    pub speed: f64,
    pub alpha: f64,
    pub drift_amplitude: f64,
    pub drift_phase: f64,
    pub drift_hz: f64,
}

pub(super) fn particle_params(
    spec: &ExportBackground,
    index: usize,
    width: f64,
    height: f64,
) -> ParticleParams {
    let seed = spec.seed as u32;
    let i = index as u32;
    let hash = |salt: u32| particle_hash01(seed, i, salt);
    let spread = spec.particle_spread;
    ParticleParams {
        base_x: hash(1) * width,
        base_y: hash(2) * height,
        radius: (spec.particle_size * (1.0 + spread * (hash(3) * 2.0 - 1.0) * 0.7)).max(0.5),
        speed: spec.particle_speed * (1.0 + spread * (hash(4) * 2.0 - 1.0) * 0.8),
        alpha: spec.particle_opacity * (1.0 - spread * 0.45 * hash(7)) * 255.0,
        drift_amplitude: spread * 60.0,
        drift_phase: hash(5) * std::f64::consts::TAU,
        drift_hz: 0.05 + 0.1 * hash(6),
    }
}

/// Wrap positivo em expressão FFmpeg (o mod() do FFmpeg já é
/// euclidiano: mod(-1, 90) = 89, conferido no binário).
fn wrap_expr(value: &str, modulus: f64) -> String {
    format!("mod({value},{modulus:.4})")
}

/// Posição (x, y) do canto do disco da partícula i para o `overlay`,
/// em função de t (tempo da fonte = relativo ao elemento). Centro =
/// mesma fórmula de `particleAt` no TS (wrap com margem do raio).
pub(super) fn particle_overlay_xy(
    spec: &ExportBackground,
    index: usize,
    width: f64,
    height: f64,
    pad: f64,
) -> (String, String) {
    let p = particle_params(spec, index, width, height);
    let r = p.radius;
    let cx = if p.drift_amplitude > 0.001 {
        format!(
            "{}-{r:.4}",
            wrap_expr(
                &format!(
                    "{:.4}+{:.4}*sin({:.6}*t+{:.6})+{r:.4}",
                    p.base_x,
                    p.drift_amplitude,
                    std::f64::consts::TAU * p.drift_hz,
                    p.drift_phase,
                ),
                width + r * 2.0,
            )
        )
    } else {
        format!("{:.4}", p.base_x)
    };
    let cy = if p.speed.abs() > 0.001 {
        format!(
            "{}-{r:.4}",
            wrap_expr(
                &format!("{:.4}-{:.4}*t+{r:.4}", p.base_y, p.speed),
                height + r * 2.0,
            )
        )
    } else {
        format!("{:.4}", p.base_y)
    };
    (
        format!("({cx})-{r:.4}+{pad:.1}"),
        format!("({cy})-{r:.4}+{pad:.1}"),
    )
}

/// Alfa (0..255) do disco estático de uma partícula, numa fonte
/// quadrada de `disc` px: círculo com borda suave de ~1.5 px (o
/// canvas do preview faz antialiasing equivalente).
pub(super) fn particle_disc_alpha_expr(radius: f64, alpha: f64, disc: f64) -> String {
    let center = disc / 2.0;
    let inner = (radius - 1.5).max(0.0);
    let denom = (radius * radius - inner * inner).max(0.01);
    format!(
        "{alpha:.2}*clip(({:.4}-((X-{center:.2})^2+(Y-{center:.2})^2))/{denom:.4},0,1)",
        radius * radius,
    )
}

/// Máscara alfa (0..255) ESTÁTICA do tile da grade: distância modular
/// às linhas (o movimento vem do overlay deslizando o tile).
pub(super) fn grid_tile_mask_expr(spec: &ExportBackground) -> String {
    if spec.grid_opacity <= 0.0 {
        return "0".to_string();
    }
    let spacing = spec.grid_spacing;
    let axis = |coord: &str| -> String {
        let f = wrap_expr(coord, spacing);
        format!("min({f},{spacing:.4}-({f}))")
    };
    let half = spec.grid_thickness / 2.0 + 0.5;
    format!(
        "{:.2}*max(clip({half:.4}-({}),0,1),clip({half:.4}-({}),0,1))",
        spec.grid_opacity * 255.0,
        axis("X"),
        axis("Y"),
    )
}

/// Posição do tile da grade para o `overlay`: desliza em
/// [-spacing, 0] com wrap, então as linhas caem em
/// offset(t) + k*spacing, igual ao preview (`gridOffsetAt`).
pub(super) fn grid_overlay_xy(spec: &ExportBackground) -> (String, String) {
    let spacing = spec.grid_spacing;
    let radians = spec.grid_direction.to_radians();
    let axis = |phase: f64| -> String {
        if phase.abs() > 0.001 {
            format!("-{spacing:.4}+{}", wrap_expr(&format!("{phase:.4}*t"), spacing))
        } else {
            format!("-{spacing:.4}")
        }
    };
    (
        axis(spec.grid_speed * radians.cos()),
        axis(spec.grid_speed * radians.sin()),
    )
}

/// Expressão lum (0..255) do gradiente numa fonte de `width` x
/// `height` (1/4 de resolução na prática): u projeta o pixel na linha
/// do gradiente (ângulo CSS girando com T), como `gradientLineAt`.
pub(super) fn gradient_lum_expr(spec: &ExportBackground, width: f64, height: f64) -> String {
    let angle = format!(
        "({:.6}+{:.6}*T)*PI/180",
        spec.gradient_angle, spec.gradient_speed
    );
    let dir_x = format!("sin({angle})");
    let dir_y = format!("-cos({angle})");
    let length = format!("abs({width:.1}*({dir_x}))+abs({height:.1}*({dir_y}))");
    format!(
        "255*clip(0.5+((X-{:.2})*({dir_x})+(Y-{:.2})*({dir_y}))/({length}),0,1)",
        width / 2.0,
        height / 2.0,
    )
}

/// Expressões `lutrgb` (em `val`, 0..255) das cores do gradiente:
/// paradas em 0 / 0.5 / 1 interpoladas como `gradientColorAt`.
pub(super) fn gradient_lut_exprs(spec: &ExportBackground) -> (String, String, String) {
    let colors: Vec<(u8, u8, u8)> = spec
        .gradient_colors
        .iter()
        .map(|color| hex_rgb_pub(color, (0, 0, 0)))
        .collect();
    let channel = |pick: fn(&(u8, u8, u8)) -> u8| -> String {
        let values: Vec<f64> = colors.iter().map(|c| pick(c) as f64).collect();
        if values.len() >= 3 {
            format!(
                "{:.1}+{:.1}*clip(val/127.5,0,1)+{:.1}*clip(val/127.5-1,0,1)",
                values[0],
                values[1] - values[0],
                values[2] - values[1],
            )
        } else {
            format!("{:.1}+{:.1}*val/255", values[0], values[1] - values[0])
        }
    };
    (channel(|c| c.0), channel(|c| c.1), channel(|c| c.2))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(json: serde_json::Value) -> ExportBackground {
        serde_json::from_value::<ExportBackground>(json)
            .expect("background json")
            .normalized()
    }

    #[test]
    fn hash_mirrors_the_typescript_values() {
        // Vetores exatos de particleHash01 (backgrounds.ts/test.ts):
        // se um lado mudar o hash, preview e MP4 divergem.
        let cases = [
            (42u32, 0u32, 1u32, 0.18876113463193178f64),
            (42, 0, 2, 0.2876248399261385),
            (42, 1, 1, 0.6648027277551591),
            (7, 5, 3, 0.1745457116048783),
        ];
        for (seed, index, salt, expected) in cases {
            let value = particle_hash01(seed, index, salt);
            assert!((value - expected).abs() < 1e-12, "{seed}/{index}/{salt}: {value} != {expected}");
        }
    }

    #[test]
    fn normalize_clamps_and_completes() {
        let bg = spec(serde_json::json!({
            "variant": "nope", "particleCount": 9999, "particleSize": 0,
            "gradientColors": ["#ff0000"], "gridSpacing": 1, "seed": -5
        }));
        assert_eq!(bg.variant, "particles");
        assert_eq!(bg.particle_count, 300.0);
        assert_eq!(bg.particle_size, 1.0);
        assert_eq!(bg.gradient_colors.len(), 2);
        assert_eq!(bg.grid_spacing, 24.0);
        assert_eq!(bg.seed, 0.0);
    }

    #[test]
    fn particle_overlay_wraps_and_moves() {
        let bg = spec(serde_json::json!({
            "variant": "particles", "particleCount": 300, "seed": 42
        }));
        let (x, y) = particle_overlay_xy(&bg, 0, 1080.0, 1920.0, 0.0);
        assert!(x.contains("mod(") && x.contains("sin("), "deriva com wrap: {x}");
        assert!(y.contains("mod(") && y.contains("*t"), "subida com wrap: {y}");
        // Centro da partícula 0 em t=0 espelha o TS (y=552.24, r=9.26):
        // o overlay posiciona o canto (centro - raio).
        let params = particle_params(&bg, 0, 1080.0, 1920.0);
        assert!((params.base_y - 552.239692658186).abs() < 1e-6, "{}", params.base_y);
        assert!((params.radius - 9.262921527298168).abs() < 1e-9);
        let disc = particle_disc_alpha_expr(params.radius, params.alpha, 20.0);
        assert!(disc.contains("clip("), "disco com borda suave: {disc}");
    }

    #[test]
    fn grid_tile_is_static_and_overlay_moves() {
        let bg = spec(serde_json::json!({
            "variant": "grid", "gridSpacing": 90, "gridSpeed": 30, "gridDirection": 90
        }));
        let mask = grid_tile_mask_expr(&bg);
        assert!(!mask.contains("*t") && !mask.contains("*T"), "tile estático: {mask}");
        assert!(mask.contains("min("), "distância modular");
        let (x, y) = grid_overlay_xy(&bg);
        assert!(y.contains("mod(") && y.contains("*t"), "grade anda no overlay: {y}");
        assert!(!x.contains("*t"), "direção 90 não anda em x: {x}");
        let still = spec(serde_json::json!({ "variant": "grid", "gridSpeed": 0 }));
        let (sx, sy) = grid_overlay_xy(&still);
        assert!(!sx.contains("*t") && !sy.contains("*t"));
    }

    #[test]
    fn gradient_lum_rotates_and_lut_interpolates() {
        let bg = spec(serde_json::json!({
            "variant": "gradient",
            "gradientColors": ["#000000", "#ff0000", "#ffffff"],
            "gradientAngle": 135, "gradientSpeed": 4
        }));
        let lum = gradient_lum_expr(&bg, 270.0, 480.0);
        assert!(lum.contains("sin(") && lum.contains("*T"), "ângulo vivo: {lum}");
        let (r, g, _b) = gradient_lut_exprs(&bg);
        assert!(r.contains("clip(val/127.5"), "paradas interpoladas: {r}");
        assert!(g.contains("255"), "canal verde chega ao branco");
        let two = spec(serde_json::json!({
            "variant": "gradient", "gradientColors": ["#000000", "#ffffff"],
            "gradientSpeed": 0
        }));
        let (r2, _, _) = gradient_lut_exprs(&two);
        assert!(!r2.contains("127.5"), "2 cores sem segundo trecho: {r2}");
    }
}
