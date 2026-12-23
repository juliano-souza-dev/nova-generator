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
//! - fundos 3D (`three-*`, preview Three.js em ThreePreview.tsx): o
//!   FFmpeg não tem WebGL, então o export desenha o equivalente
//!   determinístico com as MESMAS constantes do preview (câmera
//!   fov 55 a z=9, raios, cores, opacidades, hash/seed, frequências):
//!   anéis/orbe-base são uma máscara `geq` de UM frame em meia
//!   resolução (código por camada + lutrgb/lut de cor/alfa) repetida
//!   com `loop` — pulso/bob entram em scale/overlay por frame, nunca
//!   em geq por frame (medido: geq 1/4 com sqrt/trig por pixel passa
//!   de 5 s por segundo de vídeo); meridianos do orbe são tiles de
//!   anel com scale x em função de t (varredura da esfera); partículas
//!   3D são discos com overlay em projeção perspectiva exata (teto
//!   MAX_EXPORT_THREE_PARTICLES, priorizando as que entram no quadro);
//!   a malha ondulando vira barras verticais/horizontais oscilando com
//!   a fase/amplitude da projeção. É aproximação visual fiel (mesma
//!   composição/cores/movimento), não o mesmo rasterizador: a malha
//!   triangulada do orbe vira lat/long e os anéis orbitais têm
//!   orientação fixa. Centro focal em 43,5% x 46,5% da caixa (centro
//!   da safe area útil x 3–84 / y 10–83), igual ao preview.
//! A montagem da fonte (base + marca via alphamerge/overlay, entrada,
//! keyframes, efeitos, pai) fica em `elements.rs::background`, que
//! reusa o `composite` dos outros elementos.

use super::elements::hex_rgb_pub;

/// Teto de partículas no export (custo do geq cresce com a quantidade).
pub(super) const MAX_EXPORT_PARTICLES: usize = 120;

/// Teto de partículas 3D no export (preview gera até 900, mas só
/// ~1/4 cai no quadro; a seleção prioriza as visíveis).
pub(super) const MAX_EXPORT_THREE_PARTICLES: usize = 160;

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
fn default_particle_color() -> String { "#ff8a1e".into() }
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
        if !matches!(
            self.variant.as_str(),
            "particles" | "gradient" | "grid" | "three-orb" | "three-particles" | "three-wave" | "three-rings"
        ) {
            self.variant = "particles".into();
        }
        if self.base_color.is_empty() { self.base_color = "#ffffff".into(); }
        self.base_opacity = clamp(self.base_opacity, 0.0, 1.0, 0.0);
        self.particle_count = clamp(self.particle_count, 0.0, 300.0, 60.0);
        self.particle_size = clamp(self.particle_size, 1.0, 40.0, 7.0);
        if self.particle_color.is_empty() { self.particle_color = "#ff8a1e".into(); }
        self.particle_opacity = clamp(self.particle_opacity, 0.0, 1.0, 0.55);
        self.particle_speed = clamp(self.particle_speed, 0.0, 400.0, 55.0);
        self.particle_spread = clamp(self.particle_spread, 0.0, 1.0, 0.7);
        self.seed = clamp(self.seed, 0.0, 999999.0, 42.0).round();
        let defaults = ["#0b1425", "#101b31", "#2fb9f0"];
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

// ---------------------------------------------------------------------
// Fundos 3D (three-*): equivalente determinístico do ThreePreview.tsx.
// Constantes espelham o preview: câmera PerspectiveCamera(55, aspect,
// 0.1, 100) em z=9, então a altura visível no plano z=0 é
// 2*9*tan(27,5°) = 9,3702 unidades; px/unidade = altura/9,3702.
// Centro focal deslocado pro centro da safe area útil (x 3–84%,
// y 10–83% => 43,5% / 46,5% da caixa), igual ao offset do preview:
// o orbe (raio 2,1) cabe inteiro na área útil de um fundo 1080x1920
// e texto/card continuam travados por clampBoxToSafeArea.
// ---------------------------------------------------------------------

pub(super) const THREE_SAFE_CENTER_X: f64 = 0.435;
pub(super) const THREE_SAFE_CENTER_Y: f64 = 0.465;
const THREE_VISIBLE_HEIGHT: f64 = 9.3702;

/// Px do canvas por unidade 3D no plano z=0.
pub(super) fn three_px_per_unit(height: f64) -> f64 {
    height / THREE_VISIBLE_HEIGHT
}

/// Centro focal (px da caixa) dos fundos 3D.
pub(super) fn three_center(width: f64, height: f64) -> (f64, f64) {
    (width * THREE_SAFE_CENTER_X, height * THREE_SAFE_CENTER_Y)
}

/// Cores do preview: [particleColor, ...gradientColors].
fn three_colors(spec: &ExportBackground) -> Vec<String> {
    let mut colors = vec![spec.particle_color.clone()];
    colors.extend(spec.gradient_colors.iter().cloned());
    colors
}

/// Camada da máscara composta: `code` é o valor lum que o geq grava
/// onde a camada é a de cima; cor/alfa saem por lut (ver abaixo).
pub(super) struct ThreeLayer {
    pub code: f64,
    pub color: String,
    pub alpha: f64,
}

/// Expressão lut (em `val`) que mapeia código -> valor da camada,
/// interpolando por trechos clip() como `gradient_lut_exprs`. O ponto
/// (0, first) cobre o fundo transparente: para alfa first=0, para cor
/// first=cor da primeira camada (não importa, alfa 0).
pub(super) fn three_lut_expr(layers: &[ThreeLayer], first: f64, pick: impl Fn(&ThreeLayer) -> f64) -> String {
    let mut points: Vec<(f64, f64)> = vec![(0.0, first)];
    for layer in layers {
        points.push((layer.code, pick(layer)));
    }
    let mut expr = format!("{:.2}", points[0].1);
    for pair in points.windows(2) {
        let (x0, y0) = pair[0];
        let (x1, y1) = pair[1];
        if (y1 - y0).abs() > 0.001 {
            expr += &format!("+{:.2}*clip((val-{x0:.1})/{:.1},0,1)", y1 - y0, x1 - x0);
        }
    }
    expr
}

fn nested_max(terms: &[String]) -> String {
    // max() do FFmpeg só aceita 2 argumentos.
    let mut expr = terms[0].clone();
    for term in &terms[1..] {
        expr = format!("max({expr},{term})");
    }
    expr
}

/// Coordenadas 3D (u direita, v baixo, em unidades) do pixel da
/// máscara composta, que é renderizada em meia resolução.
fn three_uv(width: f64, height: f64) -> (String, String) {
    let (cx, cy) = three_center(width, height);
    let scale = three_px_per_unit(height);
    (
        format!("((X-{cx:.2})/{scale:.4})"),
        format!("((Y-{cy:.2})/{scale:.4})"),
    )
}

/// Máscara de um frame dos anéis concêntricos (three-rings): raios
/// 0,9+i*0,62, tubo 0,05, cores do ciclo, alfa 0,95-i*0,1 — igual ao
/// preview. O pulso (1+0,06*sin(2t-i*0,55)) e o tilt do grupo viram
/// scale global da camada em elements.rs (fase por anel é o preço da
/// máscara única; a respiração continua).
pub(super) fn three_rings_mask(spec: &ExportBackground, width: f64, height: f64) -> (String, Vec<ThreeLayer>) {
    let colors = three_colors(spec);
    let (u, v) = three_uv(width, height);
    let mut terms = Vec::new();
    let mut layers = Vec::new();
    for i in 0..6 {
        let radius = 0.9 + i as f64 * 0.62;
        let code = 36.0 * (i + 1) as f64;
        terms.push(format!(
            "{code:.0}*gt(0.05-abs(sqrt({u}^2+{v}^2)-{radius:.2}),0)"
        ));
        layers.push(ThreeLayer {
            code,
            color: colors[i % colors.len()].clone(),
            alpha: (0.95 - i as f64 * 0.1) * 255.0,
        });
    }
    (nested_max(&terms), layers)
}

/// Máscara de um frame da base do orbe (three-orb): núcleo translúcido
/// (raio 1,35, colors[2], alfa 0,28), 3 anéis orbitais como elipses
/// horizontais (raio 2,9+i*0,45, tubo 0,035, achatamento
/// |cos(1,1+i*0,5)|, cores[(i+1)%n], alfa 0,9) e latitudes da esfera
/// wireframe (raio 2,1, colors[0], alfa 0,85). Meridianos + contorno
/// são tiles animados em elements.rs (varredura/pulso/bob).
pub(super) fn three_orb_base_mask(spec: &ExportBackground, width: f64, height: f64) -> (String, Vec<ThreeLayer>) {
    let colors = three_colors(spec);
    let (u, v) = three_uv(width, height);
    let mut terms = Vec::new();
    let mut layers = Vec::new();
    // Núcleo.
    terms.push(format!("36*gt(1.35-sqrt({u}^2+{v}^2),0)"));
    layers.push(ThreeLayer {
        code: 36.0,
        color: colors.get(2).cloned().unwrap_or_else(|| "#101b31".into()),
        alpha: 0.28 * 255.0,
    });
    // Anéis orbitais (elipses giradas; distância aproximada por
    // |q-1|*b, exata no eixo menor e suficiente pra banda fina).
    for i in 0..3 {
        let a = 2.9 + i as f64 * 0.45;
        let b = a * (1.1 + i as f64 * 0.5).cos().abs().max(0.20);
        let code = 36.0 * (i + 2) as f64;
        terms.push(format!(
            "{code:.0}*gt(0.035-abs(sqrt(({u}/{a:.3})^2+({v}/{b:.3})^2)-1)*{b:.3},0)"
        ));
        layers.push(ThreeLayer {
            code,
            color: colors[(i + 1) % colors.len()].clone(),
            alpha: 0.9 * 255.0,
        });
    }
    // Latitudes da esfera (lat/long no lugar da malha triangulada).
    let mut latitudes = Vec::new();
    for lat_deg in [-60.0f64, -30.0, 0.0, 30.0, 60.0] {
        let lat = lat_deg.to_radians();
        let a = 2.1 * lat.cos();
        let b = (a * 0.16).max(0.08);
        let v0 = -2.1 * lat.sin();
        latitudes.push(format!(
            "gt(0.010-abs(sqrt(({u}/{a:.3})^2+(({v}-{v0:.3})/{b:.3})^2)-1)*{b:.3},0)"
        ));
    }
    terms.push(format!("180*{}", nested_max(&latitudes)));
    layers.push(ThreeLayer {
        code: 180.0,
        color: colors[0].clone(),
        alpha: 0.85 * 255.0,
    });
    (nested_max(&terms), layers)
}

/// Partícula 3D do preview: posição no cubo x±5,5 y±8,5 z±3,5 pelo
/// mesmo hash (sais 11/12/13), disco e alfa da projeção em t=0.
pub(super) struct ThreeParticle {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub diameter: f64,
    pub alpha: f64,
}

/// Seleção do export: mesma contagem do preview
/// (min(900, max(80, particleCount*6))), priorizando partículas perto
/// do quadro visível e cortando em MAX_EXPORT_THREE_PARTICLES — sem
/// isso o teto cru deixaria o MP4 bem mais vazio que o preview, já
/// que a maioria do cubo nasce fora da tela.
pub(super) fn three_particles(spec: &ExportBackground, height: f64) -> Vec<ThreeParticle> {
    let preview_count = ((spec.particle_count * 6.0).round() as usize).clamp(80, 900);
    let seed = spec.seed as u32;
    let mut all: Vec<(bool, ThreeParticle)> = (0..preview_count)
        .map(|i| {
            let index = i as u32;
            let x = (particle_hash01(seed, index, 11) - 0.5) * 11.0;
            let y = (particle_hash01(seed, index, 12) - 0.5) * 17.0;
            let z = (particle_hash01(seed, index, 13) - 0.5) * 7.0;
            // PointsMaterial size=particleSize/90 com sizeAttenuation:
            // diâmetro px = size * (altura/2) / profundidade.
            let diameter = (spec.particle_size / 90.0 * (height / 2.0) / (9.0 - z)).clamp(3.0, 24.0);
            let near_frame = x.abs() < 3.4 && y.abs() < 5.6;
            (near_frame, ThreeParticle {
                x,
                y,
                z,
                diameter,
                alpha: (spec.particle_opacity + 0.25).clamp(0.0, 1.0) * 255.0,
            })
        })
        .collect();
    // Estável: visíveis primeiro, ordem do hash dentro de cada grupo.
    all.sort_by_key(|(near_frame, _)| !*near_frame);
    all.truncate(MAX_EXPORT_THREE_PARTICLES);
    all.into_iter().map(|(_, particle)| particle).collect()
}

/// Posição do canto do disco da partícula 3D para o overlay, em
/// função de t: rotação Y de 0,07 rad/s + bob sin(0,5t)*0,35 e
/// projeção perspectiva da câmera (z=9), igual ao preview.
pub(super) fn three_particle_overlay_xy(
    particle: &ThreeParticle,
    width: f64,
    height: f64,
    pad: f64,
) -> (String, String) {
    let (cx, cy) = three_center(width, height);
    let scale = three_px_per_unit(height);
    let radius = particle.diameter / 2.0;
    // xr = x*cos+z*sin; profundidade = 9-(-x*sin+z*cos); tela =
    // centro + xr*scale*9/profundidade (y invertido + bob pra cima).
    let x_expr = format!(
        "{:.2}+{:.2}*({:.4}*cos(0.07*t)+{:.4}*sin(0.07*t))/(9+{:.4}*sin(0.07*t)-{:.4}*cos(0.07*t))-{radius:.2}",
        cx + pad,
        scale * 9.0,
        particle.x,
        particle.z,
        particle.x,
        particle.z,
    );
    let y_expr = format!(
        "{:.2}-{:.2}*({:.4}+0.35*sin(0.5*t))/(9+{:.4}*sin(0.07*t)-{:.4}*cos(0.07*t))-{radius:.2}",
        cy + pad,
        scale * 9.0,
        particle.y,
        particle.x,
        particle.z,
    );
    (x_expr, y_expr)
}

/// Barra da malha ondulando (three-wave): linha da grade do plano
/// 11x17 (42x64 segmentos) projetada, oscilando com a fase/amplitude
/// do deslocamento z do preview.
pub(super) struct ThreeWaveLine {
    pub vertical: bool,
    /// Posição base (px da caixa) da linha.
    pub position: f64,
    pub amplitude: f64,
    pub phase: f64,
    /// true = amplitude*cos(freq*t+phase); false = sin.
    pub cosine: bool,
    pub frequency: f64,
}

pub(super) fn three_wave_lines(width: f64, height: f64) -> Vec<ThreeWaveLine> {
    let (cx, cy) = three_center(width, height);
    let scale = three_px_per_unit(height);
    let mut lines = Vec::new();
    // Verticais: x de -5,5 a 5,5 a cada 11/42; só as que cruzam a
    // caixa. O deslocamento z=0,45*sin(0,9x+1,6t)+... muda a escala
    // perspectiva: amplitude em tela ≈ |x|*scale*0,45/9.
    let step_x = 11.0 / 42.0;
    let mut i = 0;
    loop {
        let x = -5.5 + i as f64 * step_x;
        if x > 5.5 { break; }
        let position = cx + x * scale;
        if position > -60.0 && position < width + 60.0 {
            lines.push(ThreeWaveLine {
                vertical: true,
                position,
                amplitude: x.abs() * scale * 0.05,
                phase: 0.9 * x,
                cosine: false,
                frequency: 1.6,
            });
        }
        i += 1;
    }
    // Horizontais: y de -8,5 a 8,5 a cada 17/64, com o plano girado
    // rotation.x=-0,35 (topo mais longe, espaçamento comprimido) e
    // projeção perspectiva. Deslocamento z tem o termo
    // 0,45*cos(0,7y+1,1t): amplitude ≈ |y|*scale*0,05.
    let step_y = 17.0 / 64.0;
    let mut j = 0;
    loop {
        let y = -8.5 + j as f64 * step_y;
        if y > 8.5 { break; }
        let y_rot = y * (-0.35f64).cos();
        let z_rot = y * (-0.35f64).sin();
        let position = cy - y_rot * scale * 9.0 / (9.0 - z_rot);
        if position > -60.0 && position < height + 60.0 {
            lines.push(ThreeWaveLine {
                vertical: false,
                position,
                amplitude: y.abs() * scale * 0.05,
                phase: 0.7 * y,
                cosine: true,
                frequency: 1.1,
            });
        }
        j += 1;
    }
    lines
}

/// Cor da malha: última cor do gradiente (azul iHub). O preview
/// usava colors[2] (painel navy, quase invisível sobre navy); os dois
/// lados passaram pra colors[3] juntos.
pub(super) fn three_wave_color(spec: &ExportBackground) -> String {
    three_colors(spec)
        .get(3)
        .cloned()
        .unwrap_or_else(|| "#2fb9f0".into())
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

    #[test]
    fn three_variants_survive_normalize() {
        // Regressão do item 1: three-* caía em "particles" no export.
        for variant in ["three-orb", "three-particles", "three-wave", "three-rings"] {
            let bg = spec(serde_json::json!({ "variant": variant }));
            assert_eq!(bg.variant, variant);
        }
        let bg = spec(serde_json::json!({ "variant": "three-orb" }));
        assert_eq!(bg.particle_color, "#ff8a1e");
        // Sem cores no payload, normalize completa com os defaults
        // iHub (mínimo de 2, igual ao TS).
        assert_eq!(bg.gradient_colors, ["#0b1425", "#101b31"]);
    }

    #[test]
    fn three_masks_encode_layers_and_lut_maps_them() {
        let bg = spec(serde_json::json!({ "variant": "three-rings" }));
        let (mask, layers) = three_rings_mask(&bg, 540.0, 960.0);
        assert_eq!(layers.len(), 6);
        assert!(mask.contains("216*gt("), "anel externo é a camada de cima: {mask}");
        assert_eq!(layers[0].color, "#ff8a1e");
        assert!((layers[0].alpha - 0.95 * 255.0).abs() < 0.01);
        let alpha_lut = three_lut_expr(&layers, 0.0, |layer| layer.alpha);
        assert!(alpha_lut.starts_with("0.00+"), "fundo transparente: {alpha_lut}");
        assert!(alpha_lut.contains("clip((val-0.0)/36.0"), "{alpha_lut}");

        let bg = spec(serde_json::json!({ "variant": "three-orb" }));
        let (mask, layers) = three_orb_base_mask(&bg, 540.0, 960.0);
        assert_eq!(layers.len(), 5, "núcleo + 3 orbitais + latitudes");
        assert!(mask.contains("180*"), "latitudes por cima: {mask}");
        assert_eq!(layers[4].color, "#ff8a1e");
    }

    #[test]
    fn three_particles_mirror_preview_hash_and_cap() {
        let bg = spec(serde_json::json!({
            "variant": "three-particles", "particleCount": 60, "seed": 42
        }));
        let particles = three_particles(&bg, 1920.0);
        assert_eq!(particles.len(), MAX_EXPORT_THREE_PARTICLES);
        // Partícula 0 do preview (hash sais 11/12/13) está na seleção
        // com a mesma posição 3D.
        let expected_x = (particle_hash01(42, 0, 11) - 0.5) * 11.0;
        assert!(particles.iter().any(|p| (p.x - expected_x).abs() < 1e-9));
        let (x, y) = three_particle_overlay_xy(&particles[0], 1080.0, 1920.0, 0.0);
        assert!(x.contains("cos(0.07*t)") && y.contains("sin(0.5*t)"), "{x} {y}");
        // Centro focal na safe area: 43,5% de 1080 = 469,8.
        let (cx, cy) = three_center(1080.0, 1920.0);
        assert!((cx - 469.8).abs() < 0.01 && (cy - 892.8).abs() < 0.01);
    }

    #[test]
    fn three_wave_lines_cover_the_box() {
        let lines = three_wave_lines(1080.0, 1920.0);
        let vertical = lines.iter().filter(|line| line.vertical).count();
        let horizontal = lines.iter().filter(|line| !line.vertical).count();
        assert!((18..=24).contains(&vertical), "verticais: {vertical}");
        assert!((30..=42).contains(&horizontal), "horizontais: {horizontal}");
        assert!(lines.iter().all(|line| line.amplitude >= 0.0));
    }
}
