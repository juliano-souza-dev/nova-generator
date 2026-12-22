use std::{env, fs::File, io::{BufReader, BufWriter}, path::PathBuf};

/// O `icon.png` legado é paletizado e o `tauri::generate_context!` exige
/// PNG RGBA (erro `icon is not RGBA` que derrubava a CI). A fonte do ícone é
/// `icons/icon.svg` (`npm run icons` gera o conjunto completo); esta
/// normalização garante que um checkout limpo compile mesmo antes de gerar
/// os ícones, convertendo o PNG legado para RGBA uma única vez.
fn normalize_legacy_icon() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let icon_path = manifest_dir.join("icons").join("icon.png");
    println!("cargo:rerun-if-changed={}", icon_path.display());
    if !icon_path.exists() {
        return;
    }

    let file = File::open(&icon_path).expect("abrir icons/icon.png");
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::STRIP_16 | png::Transformations::ALPHA,
    );
    let mut reader = decoder.read_info().expect("ler icons/icon.png");
    if reader.info().color_type == png::ColorType::Rgba
        && reader.info().bit_depth == png::BitDepth::Eight
    {
        return;
    }
    let mut buffer = vec![0; reader.output_buffer_size().expect("tamanho do ícone")];
    let info = reader.next_frame(&mut buffer).expect("decodificar icons/icon.png");
    let pixels = &buffer[..info.buffer_size()];

    let rgba: Vec<u8> = match info.color_type {
        png::ColorType::Rgba => pixels.to_vec(),
        png::ColorType::Rgb => pixels
            .chunks_exact(3)
            .flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => pixels
            .chunks_exact(2)
            .flat_map(|pixel| [pixel[0], pixel[0], pixel[0], pixel[1]])
            .collect(),
        png::ColorType::Grayscale => pixels
            .iter()
            .flat_map(|value| [*value, *value, *value, 255])
            .collect(),
        other => panic!("icons/icon.png com color type não suportado: {other:?}"),
    };

    let temp_path = icon_path.with_extension("png.tmp");
    let output = File::create(&temp_path).expect("criar ícone RGBA temporário");
    let mut encoder = png::Encoder::new(BufWriter::new(output), info.width, info.height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().expect("escrever cabeçalho do ícone");
    writer.write_image_data(&rgba).expect("escrever ícone RGBA");
    writer.finish().expect("finalizar ícone RGBA");
    std::fs::rename(&temp_path, &icon_path).expect("substituir icons/icon.png pelo RGBA");
}

fn main() {
    normalize_legacy_icon();
    tauri_build::build()
}
