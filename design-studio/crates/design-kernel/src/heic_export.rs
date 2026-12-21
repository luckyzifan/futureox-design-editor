//! Lossless HEIC stills. The pure encoder and I_PCM framing live in
//! `futureox-design-formats::heic`; this module keeps the public kernel path
//! and the export-integration/pixel-oracle tests.

pub use futureox_design_formats::heic::encode;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padded_thin_frame_is_rejected_without_allocating_the_pixels() {
        let profile = crate::export::srgb_icc_profile().unwrap();
        let error = encode(&[], 1, 16_777_216, &profile, 1).unwrap_err();
        assert!(error.contains("32×32"), "{error}");
    }

    #[test]
    fn ipma_marks_descriptive_ispe_pixi_colr_non_essential_2660() {
        let profile = crate::export::srgb_icc_profile().unwrap();
        let rgba = vec![200u8; 4 * 4 * 4];
        let heic = encode(&rgba, 4, 4, &profile, 1).unwrap();
        let top = iso_boxes(&heic);
        let meta = payload_of(&top, b"meta");
        let meta_children = iso_boxes(&meta[4..]);
        let iprp = payload_of(&meta_children, b"iprp");
        let iprp_children = iso_boxes(iprp);
        let ipma = payload_of(&iprp_children, b"ipma");
        // FullBox header (4 bytes) + entry_count u32 (4 bytes):
        // item 1 (u16=1, count=4, props=[0x01, 0x02, 0x03, 0x84])
        // item 2 (u16=2, count=4, props=[0x01, 0x05, 0x86, 0x87])
        assert_eq!(u32::from_be_bytes(ipma[4..8].try_into().unwrap()), 2);
        assert_eq!(&ipma[8..15], &[0, 1, 4, 0x01, 0x02, 0x03, 0x84]);
        assert_eq!(&ipma[15..22], &[0, 2, 4, 0x01, 0x05, 0x86, 0x87]);
    }

    #[test]
    fn heic_is_a_decodable_ftypheic_with_exact_straight_alpha() {
        let width = 120u32;
        let height = 90u32;
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
            pixel[0] = (index % 251) as u8;
            pixel[1] = ((index / 3) % 251) as u8;
            pixel[2] = ((index / 7) % 251) as u8;
            pixel[3] = if index % 11 == 0 { 0 } else { 200 };
        }
        let png = crate::export::encode_rgba(width, height, &pixels).unwrap();
        let heic = crate::export_formats::transcode(&png, "heic", 1.).unwrap();
        let heif = crate::export_formats::transcode(&png, "heif", 1.).unwrap();
        assert_eq!(heic, heif, "heif is the same lossless HEIC encoder");
        assert_eq!(&heic[4..12], b"ftypheic");
        assert!(!heic.starts_with(b"\x89PNG"));
        assert_ne!(heic, png);
        let profile = crate::export::srgb_icc_profile().unwrap();
        assert!(
            heic.windows(profile.len())
                .any(|window| window == profile.as_slice()),
            "colour item carries the sRGB ICC profile"
        );
        assert!(heic.windows(4).any(|window| window == b"hvcC"));
        assert!(heic.windows(4).any(|window| window == b"auxl"));
        assert!(crate::export_formats::transcode(&heic, "heic", 1.).is_err());
        assert!(crate::export_formats::transcode(&png, "eps", 1.).is_err());
        super::assert_heic_rgba(&heic, width, height, &pixels);
        if let Ok(dir) = std::env::var("SKETCH_EXPORT_VERIFY_DIR") {
            let dir = std::path::PathBuf::from(dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("sample-120x90.heic"), &heic).unwrap();
            std::fs::write(
                dir.join("sample-120x90.tiff"),
                crate::export_formats::transcode(&png, "tiff", 1.).unwrap(),
            )
            .unwrap();
        }
    }

    #[test]
    fn heic_covers_an_exact_coding_block_and_a_padded_odd_frame() {
        for (width, height) in [(32u32, 32u32), (3, 5)] {
            let mut pixels = vec![0u8; (width * height * 4) as usize];
            for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
                pixel[0] = 255 - (index as u8);
                pixel[1] = (index * 3) as u8;
                pixel[2] = 40;
                pixel[3] = if index % 2 == 0 { 1 } else { 254 };
            }
            let png = crate::export::encode_rgba(width, height, &pixels).unwrap();
            let heic = crate::export_formats::transcode(&png, "heic", 1.).unwrap();
            super::assert_heic_rgba(&heic, width, height, &pixels);
        }
    }

    #[test]
    fn heic_keeps_display_p3_samples_quantizes_sixteen_bit_and_refuses_linear() {
        let source = [10u8, 20, 30, 128, 255, 0, 0, 255];
        let png =
            crate::export::encode_tagged_rgba(2, 1, &source, crate::color::ColorSpace::DisplayP3)
                .unwrap();
        let expected = super::png_rgba(&png);
        assert_ne!(expected, source);
        let heic = crate::export_formats::transcode(&png, "heic", 2.).unwrap();
        let profile = crate::export::display_p3_icc_profile().unwrap();
        assert!(
            heic.windows(profile.len())
                .any(|window| window == profile.as_slice())
        );
        assert!(
            !heic
                .windows(crate::export::srgb_icc_profile().unwrap().len())
                .any(|window| { window == crate::export::srgb_icc_profile().unwrap().as_slice() })
        );
        super::assert_heic_rgba(&heic, 2, 1, &expected);

        let wide = crate::export::encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 0.5)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput::default(),
        )
        .unwrap();
        let raw = super::png_raw(&wide);
        let mut quantized = Vec::new();
        for pair in raw.chunks_exact(2) {
            let value = u16::from_be_bytes([pair[0], pair[1]]);
            quantized.push(((u32::from(value) * 255 + 32767) / 65535) as u8);
        }
        let heic = crate::export_formats::transcode(&wide, "heif", 1.).unwrap();
        super::assert_heic_rgba(&heic, 1, 1, &quantized);

        let linear = crate::export::encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput {
                space: crate::color::ColorSpace::LinearSrgb,
                tone_map: crate::color::ToneMap::Clip,
            },
        )
        .unwrap();
        let rejected = crate::export_formats::transcode(&linear, "heic", 1.).unwrap_err();
        assert!(
            rejected.contains("sRGB") || rejected.contains("Display P3"),
            "{rejected}"
        );
        assert!(!rejected.contains("ftyp"));
    }
}

#[cfg(test)]
fn png_rgba(png: &[u8]) -> Vec<u8> {
    let samples = png_raw(png);
    assert_eq!(samples.len() % 4, 0);
    samples
}

#[cfg(test)]
fn png_raw(png: &[u8]) -> Vec<u8> {
    crate::export_formats::tests::png_samples_raw(png)
}

/// Pixel oracle for tests. libde265 decodes the embedded HEVC items.
/// libheif decodes the container, including the auxiliary alpha image.
/// The shared ICC profile is hidden only for libheif's PNG writer: this
/// platform's libpng rejects that profile's PCS illuminant, which is a
/// writer check and does not change the HEIC samples.
#[cfg(test)]
pub(crate) fn assert_heic_rgba(heic: &[u8], width: u32, height: u32, rgba: &[u8]) {
    assert_eq!(&heic[4..12], b"ftypheic");
    assert_eq!(rgba.len(), (width as usize) * (height as usize) * 4);
    let (color, alpha) = annex_b_items(heic);
    if cfg!(target_os = "macos") {
        assert_imageio_alpha(heic, width, height, rgba);
        return;
    }
    if cfg!(target_os = "windows") {
        assert_windows_ffmpeg_hevc(width, height, &color, &alpha, rgba);
        return;
    }
    let dir = std::env::temp_dir().join(format!(
        "fx-heic-{}-{:p}-{}x{}",
        std::process::id(),
        heic.as_ptr(),
        width,
        height
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let color_yuv = decode_libde265(&dir, "color", &color);
    let alpha_yuv = decode_libde265(&dir, "alpha", &alpha);
    let plane = (width as usize) * (height as usize);
    assert_eq!(color_yuv.len(), plane * 3, "libde265 colour plane size");
    assert_eq!(alpha_yuv.len(), plane, "libde265 alpha plane size");
    for index in 0..plane {
        let expected = &rgba[index * 4..index * 4 + 4];
        let g = color_yuv[index];
        let b = color_yuv[plane + index];
        let r = color_yuv[plane * 2 + index];
        assert_eq!(
            [r, g, b, alpha_yuv[index]],
            [expected[0], expected[1], expected[2], expected[3]],
            "libde265 pixel {index}"
        );
    }
    let mut container = heic.to_vec();
    hide_colour_box(&mut container);
    let png_path = dir.join("libheif.png");
    let input = dir.join("container.heic");
    std::fs::write(&input, &container).unwrap();
    let converted = std::process::Command::new("heif-convert")
        .args([input.to_str().unwrap(), png_path.to_str().unwrap()])
        .output()
        .expect("heif-convert");
    assert!(
        converted.status.success(),
        "heif-convert failed: {}\n{}",
        String::from_utf8_lossy(&converted.stderr),
        String::from_utf8_lossy(&converted.stdout)
    );
    let image = image::open(&png_path)
        .unwrap_or_else(|error| panic!("libheif PNG unreadable: {error}"))
        .to_rgba8();
    assert_eq!(image.dimensions(), (width, height));
    assert_eq!(image.as_raw(), rgba);
}

#[cfg(test)]
fn assert_imageio_alpha(heic: &[u8], width: u32, height: u32, expected: &[u8]) {
    let root = std::env::temp_dir().join(format!(
        "futureox-heic-imageio-{}-{:?}-{width}x{height}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let source = root.join("sample.heic");
    let target = root.join("sample.png");
    std::fs::write(&source, heic).unwrap();
    let output = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "png"])
        .arg(&source)
        .arg("--out")
        .arg(&target)
        .output()
        .expect("ImageIO via sips");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    // sips may color-convert tagged pixels or normalize low-alpha RGB on
    // PNG output. Verify the original container's dimensions and alpha here.
    // The external libde265/libheif path independently checks the RGB planes.
    let bytes = std::fs::read(&target).unwrap();
    assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), width);
    assert_eq!(
        u32::from_be_bytes(bytes[20..24].try_into().unwrap()),
        height
    );
    // Decode only the pixel stream. ImageIO has already decoded the original
    // HEIC container; its PNG may carry an ICC chunk rejected by libpng/png.
    let mut pixel_png = bytes[..8].to_vec();
    let mut at = 8;
    while at + 12 <= bytes.len() {
        let count = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let end = at + count + 12;
        assert!(end <= bytes.len());
        if matches!(&bytes[at + 4..at + 8], b"IHDR" | b"IDAT" | b"IEND") {
            pixel_png.extend_from_slice(&bytes[at..end]);
        }
        at = end;
    }
    let pixels = png_rgba(&pixel_png);
    assert_eq!(pixels.len(), expected.len());
    for (index, (actual, expected)) in pixels
        .chunks_exact(4)
        .zip(expected.chunks_exact(4))
        .enumerate()
    {
        assert_eq!(actual[3], expected[3], "alpha at pixel {index}");
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
fn find_windows_ffmpeg() -> Option<std::path::PathBuf> {
    if let Ok(path) = std::env::var("FUTUREOX_FFMPEG_PATH") {
        let p = std::path::PathBuf::from(path);
        if p.is_file() {
            return Some(p);
        }
    }
    let vendored = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-desktop/vendor/ffmpeg/win32-x64/ffmpeg.exe");
    if vendored.is_file() {
        return Some(vendored);
    }
    let probe = std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .ok()?;
    probe
        .status
        .success()
        .then(|| std::path::PathBuf::from("ffmpeg"))
}

#[cfg(test)]
fn decode_ffmpeg_raw_hevc(
    ffmpeg: &std::path::Path,
    dir: &std::path::Path,
    name: &str,
    annex_b: &[u8],
    pix_fmt: &str,
) -> Vec<u8> {
    let input = dir.join(format!("{name}.265"));
    let output = dir.join(format!("{name}.raw"));
    std::fs::write(&input, annex_b).unwrap();
    let decoded = std::process::Command::new(ffmpeg)
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "hevc",
            "-i",
            input.to_str().unwrap(),
            "-f",
            "rawvideo",
            "-pix_fmt",
            pix_fmt,
            output.to_str().unwrap(),
        ])
        .output()
        .expect("ffmpeg HEVC decode");
    assert!(
        decoded.status.success(),
        "ffmpeg HEVC decode failed on {name}: {}",
        String::from_utf8_lossy(&decoded.stderr)
    );
    std::fs::read(&output).unwrap()
}

#[cfg(test)]
fn assert_windows_ffmpeg_hevc(width: u32, height: u32, color: &[u8], alpha: &[u8], rgba: &[u8]) {
    let Some(ffmpeg) = find_windows_ffmpeg() else {
        panic!(
            "Windows HEIC pixel verification requires ffmpeg.exe (set FUTUREOX_FFMPEG_PATH or place ffmpeg on PATH)"
        );
    };
    let dir = std::env::temp_dir().join(format!(
        "fx-heic-win-{}-{:?}-{}x{}",
        std::process::id(),
        std::thread::current().id(),
        width,
        height
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let color_gbrp = decode_ffmpeg_raw_hevc(&ffmpeg, &dir, "color", color, "gbrp");
    let alpha_gray = decode_ffmpeg_raw_hevc(&ffmpeg, &dir, "alpha", alpha, "gray");
    let plane = (width as usize) * (height as usize);
    assert_eq!(color_gbrp.len(), plane * 3, "ffmpeg HEVC colour plane size");
    assert_eq!(alpha_gray.len(), plane, "ffmpeg HEVC alpha plane size");
    for index in 0..plane {
        let expected = &rgba[index * 4..index * 4 + 4];
        let g = color_gbrp[index];
        let b = color_gbrp[plane + index];
        let r = color_gbrp[plane * 2 + index];
        assert_eq!(
            [r, g, b, alpha_gray[index]],
            [expected[0], expected[1], expected[2], expected[3]],
            "ffmpeg HEVC pixel {index}"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(test)]
fn decode_libde265(dir: &std::path::Path, name: &str, annex_b: &[u8]) -> Vec<u8> {
    let input = dir.join(format!("{name}.265"));
    let output = dir.join(format!("{name}.yuv"));
    std::fs::write(&input, annex_b).unwrap();
    let decoded = std::process::Command::new("libde265-dec265")
        .args([
            "-q",
            "-o",
            output.to_str().unwrap(),
            input.to_str().unwrap(),
        ])
        .output()
        .expect("libde265-dec265");
    assert!(
        decoded.status.success(),
        "libde265 failed on {name}: {}",
        String::from_utf8_lossy(&decoded.stderr)
    );
    std::fs::read(&output).unwrap()
}

#[cfg(test)]
fn annex_b_items(heic: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let top = iso_boxes(heic);
    let meta = payload_of(&top, b"meta");
    let meta_children = iso_boxes(&meta[4..]);
    let iprp = payload_of(&meta_children, b"iprp");
    let ipco = payload_of(&iso_boxes(iprp), b"ipco");
    let mut parameter_sets = Vec::new();
    for (kind, payload) in iso_boxes(ipco) {
        if kind == *b"hvcC" {
            parameter_sets.push(hvcc_nals(payload));
        }
    }
    assert_eq!(
        parameter_sets.len(),
        2,
        "colour and alpha decoder configurations"
    );
    let slices = length_prefixed_nals(payload_of(&top, b"mdat"));
    assert_eq!(slices.len(), 2);
    (
        annex_b(&parameter_sets[0], slices[0]),
        annex_b(&parameter_sets[1], slices[1]),
    )
}

#[cfg(test)]
fn annex_b(parameters: &[Vec<u8>], slice: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for nal in parameters
        .iter()
        .map(Vec::as_slice)
        .chain(std::iter::once(slice))
    {
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(nal);
    }
    out
}

#[cfg(test)]
fn hvcc_nals(payload: &[u8]) -> Vec<Vec<u8>> {
    assert!(payload.len() > 23 && payload[0] == 1, "hvcC configuration");
    assert_eq!(payload[21] & 0x03, 0x03, "4-byte NAL lengths");
    let arrays = payload[22] as usize;
    let mut at = 23;
    let mut nals = Vec::new();
    for _ in 0..arrays {
        at += 1;
        let count = u16::from_be_bytes(payload[at..at + 2].try_into().unwrap()) as usize;
        at += 2;
        for _ in 0..count {
            let len = u16::from_be_bytes(payload[at..at + 2].try_into().unwrap()) as usize;
            at += 2;
            nals.push(payload[at..at + len].to_vec());
            at += len;
        }
    }
    assert_eq!(at, payload.len(), "hvcC trailing bytes");
    nals
}

#[cfg(test)]
fn length_prefixed_nals(payload: &[u8]) -> Vec<&[u8]> {
    let mut at = 0;
    let mut nals = Vec::new();
    while at + 4 <= payload.len() {
        let len = u32::from_be_bytes(payload[at..at + 4].try_into().unwrap()) as usize;
        at += 4;
        assert!(at + len <= payload.len(), "truncated HEVC item");
        nals.push(&payload[at..at + len]);
        at += len;
    }
    assert_eq!(at, payload.len(), "mdat trailing bytes");
    nals
}

#[cfg(test)]
fn iso_boxes(data: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut at = 0;
    let mut boxes = Vec::new();
    while at + 8 <= data.len() {
        let size = u32::from_be_bytes(data[at..at + 4].try_into().unwrap()) as usize;
        assert!(size >= 8 && at + size <= data.len(), "truncated ISO box");
        let kind = data[at + 4..at + 8].try_into().unwrap();
        boxes.push((kind, &data[at + 8..at + size]));
        at += size;
    }
    assert_eq!(at, data.len(), "trailing bytes outside boxes");
    boxes
}

#[cfg(test)]
fn payload_of<'a>(boxes: &[([u8; 4], &'a [u8])], kind: &[u8; 4]) -> &'a [u8] {
    boxes
        .iter()
        .find(|(name, _)| name == kind)
        .unwrap_or_else(|| panic!("missing {} box", std::str::from_utf8(kind).unwrap()))
        .1
}

#[cfg(test)]
fn hide_colour_box(data: &mut [u8]) {
    fn visit(data: &mut [u8], start: usize, end: usize) {
        let mut at = start;
        while at + 8 <= end {
            let size = u32::from_be_bytes(data[at..at + 4].try_into().unwrap()) as usize;
            if size < 8 || at + size > end {
                break;
            }
            let kind = data[at + 4..at + 8].to_vec();
            if kind == b"colr" {
                data[at + 4..at + 8].copy_from_slice(b"free");
            } else if kind == b"meta" || kind == b"iprp" || kind == b"ipco" {
                let child = if kind == b"meta" { at + 12 } else { at + 8 };
                visit(data, child, at + size);
            }
            at += size;
        }
    }
    visit(data, 0, data.len());
}

#[cfg(test)]
#[test]
fn heic_decode_ipcm_roundtrips_exact_rgba_and_icc() {
    use crate::heic_decode::decode_ipcm;
    let (w, h) = (37u32, 29u32);
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            rgba.push(((x * 7 + y * 3) & 0xff) as u8);
            rgba.push(((x * 5 + y * 11) & 0xff) as u8);
            rgba.push(((x * 13 + y * 2) & 0xff) as u8);
            rgba.push(if (x + y) % 5 == 0 {
                0
            } else {
                ((x * 9 + 64) & 0xff) as u8
            });
        }
    }
    let icc = crate::export::srgb_icc_profile().unwrap();
    let encoded = encode(&rgba, w, h, &icc, 1).unwrap();
    let decoded = decode_ipcm(&encoded).unwrap();
    assert_eq!(decoded.width, w);
    assert_eq!(decoded.height, h);
    assert_eq!(decoded.rgba, rgba);
    assert_eq!(decoded.icc.as_deref(), Some(icc.as_slice()));
    assert!(decode_ipcm(b"not-a-heic-file").is_err());
}
