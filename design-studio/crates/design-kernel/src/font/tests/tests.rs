use super::super::sfnt::ascii_mac_roman_name;
use super::super::*;

fn font_bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap()
}
fn fonts() -> Fonts {
    let mut fonts = Fonts::new();
    fonts.load(&font_bytes()).unwrap();
    fonts
}
#[cfg(windows)]
#[test]
fn windows_system_platform_fallbacks_resolve() {
    let windir = std::env::var_os("WINDIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"));
    let spec = serde_json::json!({
        "dirs": [windir.join("Fonts")],
        "families": ["Segoe UI"]
    })
    .to_string();
    let mut fonts = Fonts::new();
    assert!(
        fonts.install_platform_fallbacks_json(&spec) > 0,
        "Segoe UI should resolve from the Windows font directory"
    );
}
#[test]
fn mac_roman_name_fallback_requires_checked_ascii() {
    use ttf_parser::{PlatformId, name::Name};
    let record = Name {
        platform_id: PlatformId::Macintosh,
        encoding_id: 0,
        language_id: 0,
        name_id: ttf_parser::name_id::FAMILY,
        name: b"  Helvetica  ",
    };
    assert_eq!(ascii_mac_roman_name(record), Some("Helvetica"));
    assert_eq!(
        ascii_mac_roman_name(Name {
            platform_id: PlatformId::Windows,
            ..record
        }),
        None
    );
    assert_eq!(
        ascii_mac_roman_name(Name {
            encoding_id: 1,
            ..record
        }),
        None
    );
    for bytes in [
        b"".as_slice(),
        b"   ",
        b"Helvetica\x80",
        b"Hel\0vetica",
        b"\nHelvetica",
        b"Helvetica\x7f",
        &[b'A'; 201],
    ] {
        assert_eq!(
            ascii_mac_roman_name(Name {
                name: bytes,
                ..record
            }),
            None
        );
    }
}
fn host_document(name: &str) -> String {
    host_text_document(name, "Ag", 36.)
}
fn host_text_document(name: &str, text: &str, size: f64) -> String {
    serde_json::json!({
        "schemaVersion": 16, "id": "host-fonts", "name": "host fonts",
        "pages": [{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
        "nodes": {"t": {
            "id":"t","kind":"text","text":text,"fontSize":size,
            "width":140,"height":64,"transform":[1,0,0,1,8,4],
            "textStyle":{"fontId":"default"},
            "fills":[{"kind":"solid","color":"#111111"}]
        }},
        "designSystem": {"sketchContainers": {"nodeMetadata": {"t": {"bindings": {
            "sketchSourceFonts": serde_json::json!({"style": name}).to_string()
        }}}}},
        "fonts": {}
    })
    .to_string()
}
fn render_pair(engine: &mut crate::Engine) -> (Vec<u8>, Vec<u8>) {
    let options = engine
        .parse_options(serde_json::json!({
            "pageId":"p","width":160,"height":72,
            "view":{"x":0.0,"y":0.0,"zoom":1.0},"rasterProfile":"analytic"
        }))
        .unwrap();
    (
        engine.render(&options).unwrap(),
        engine.render_png(&options).unwrap(),
    )
}
fn ink_pixels(bytes: &[u8]) -> usize {
    bytes
        .chunks(4)
        .filter(|pixel| pixel.iter().any(|channel| *channel < 250))
        .count()
}
fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest as _;
    let digest: [u8; 32] = sha2::Sha256::digest(bytes).into();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}
fn strong_differences(left: &[u8], right: &[u8]) -> usize {
    assert_eq!(left.len(), right.len());
    left.chunks(4)
        .zip(right.chunks(4))
        .filter(|(a, b)| {
            a.iter()
                .zip(*b)
                .any(|(left, right)| left.abs_diff(*right) > 16)
        })
        .count()
}
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn each_document_gets_its_own_host_face_and_the_png_changes() {
    let regular = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let italic = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Italic.ttf"
    ))
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "futureox-host-fonts-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ABeeZee-Regular.ttf"), &regular).unwrap();
    std::fs::write(dir.join("ABeeZee-Italic.ttf"), &italic).unwrap();
    let mut portable = crate::Engine::new();
    portable.load_font(&font_bytes()).unwrap();
    portable
        .load_document(&host_document("ABeeZee-Regular"))
        .unwrap();
    let (noto_rgba, noto_png) = render_pair(&mut portable);
    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine.fonts.enable_local_source_fonts();
    assert!(engine.fonts.local_source_fonts_enabled());
    engine
        .load_document(&host_document("ABeeZee-Regular"))
        .unwrap();
    assert_eq!(
        engine
            .fonts
            .resolve_sketch_source_fonts_from_dirs(&[dir.clone()]),
        1
    );
    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let regular_layout = engine.fonts.node_measure(node, None).unwrap();
    assert!(
        regular_layout
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
    );
    assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    assert!(engine.authored_document().unwrap().fonts.is_empty());
    let regular_payload: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    assert_eq!(regular_payload.as_array().unwrap().len(), 1);
    assert_eq!(regular_payload[0]["postscript"], "ABeeZee-Regular");
    let (regular_rgba, regular_png) = render_pair(&mut engine);
    engine
        .load_document(&host_document("ABeeZee-Italic"))
        .unwrap();
    assert_eq!(
        engine
            .fonts
            .resolve_sketch_source_fonts_from_dirs(&[dir.clone()]),
        1
    );
    let italic_payload: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    assert_eq!(italic_payload[0]["postscript"], "ABeeZee-Italic");
    assert!(!italic_payload.to_string().contains("ABeeZee-Regular"));
    let italic_node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let italic_layout = engine.fonts.node_measure(italic_node, None).unwrap();
    assert_ne!(
        regular_layout.glyphs[0].font_id,
        italic_layout.glyphs[0].font_id
    );
    let (italic_rgba, italic_png) = render_pair(&mut engine);
    let _ = std::fs::remove_dir_all(&dir);
    let regular_vs_noto = strong_differences(&regular_rgba, &noto_rgba);
    let italic_vs_regular = strong_differences(&italic_rgba, &regular_rgba);
    eprintln!(
        "HOST_FONT_PIXELS ink_noto={} ink_regular={} ink_italic={} regular_vs_noto={} italic_vs_regular={} png_regular_bytes={} png_italic_bytes={} png_noto_bytes={} png_regular_sha256={} png_italic_sha256={} png_noto_sha256={} rgba_regular_sha256={} rgba_italic_sha256={} rgba_noto_sha256={}",
        ink_pixels(&noto_rgba),
        ink_pixels(&regular_rgba),
        ink_pixels(&italic_rgba),
        regular_vs_noto,
        italic_vs_regular,
        regular_png.len(),
        italic_png.len(),
        noto_png.len(),
        sha256_hex(&regular_png),
        sha256_hex(&italic_png),
        sha256_hex(&noto_png),
        sha256_hex(&regular_rgba),
        sha256_hex(&italic_rgba),
        sha256_hex(&noto_rgba)
    );
    assert!(ink_pixels(&regular_rgba) > 20, "host face produced no ink");
    assert!(
        regular_vs_noto > 20,
        "regular host face did not change pixels versus Noto"
    );
    assert!(
        italic_vs_regular > 20,
        "second document reused the first host face"
    );
    assert_ne!(regular_png, noto_png);
    assert_ne!(italic_png, regular_png);
    let replaced = engine
        .fonts
        .install_local_fonts_json(
            &serde_json::json!([{
                "family": "ABeeZee",
                "postscript": "ABeeZee-Regular",
                "data": base64::engine::general_purpose::STANDARD.encode(&regular),
                "index": 0
            }])
            .to_string(),
        )
        .unwrap();
    assert_eq!(replaced, 1);
    assert!(engine.fonts.local_face_id("ABeeZee-Italic").is_none());
    assert!(engine.fonts.local_face_id("ABeeZee-Regular").is_some());
    assert_eq!(engine.fonts.install_local_fonts_json("[]").unwrap(), 0);
    assert!(engine.fonts.local_face_id("ABeeZee-Regular").is_none());
}
#[cfg(target_os = "linux")]
#[test]
fn linux_system_index_resolves_each_loaded_document() {
    let dejavu = std::path::PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf");
    let arimo = std::path::PathBuf::from("/usr/share/fonts/truetype/croscore/Arimo-Regular.ttf");
    assert!(
        dejavu.is_file() && arimo.is_file(),
        "this Linux pixel check needs DejaVu Sans and Arimo"
    );
    let mut noto = crate::Engine::new();
    noto.load_font(&font_bytes()).unwrap();
    noto.load_document(&host_document("DejaVu Sans")).unwrap();
    let (noto_rgba, _) = render_pair(&mut noto);
    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine.fonts.enable_local_source_fonts();
    engine.load_document(&host_document("DejaVu Sans")).unwrap();
    let first: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    assert_eq!(
        first.as_array().unwrap().len(),
        1,
        "DejaVu Sans was not resolved from the system index"
    );
    assert_eq!(first[0]["postscript"], "DejaVuSans");
    let (dejavu_rgba, dejavu_png) = render_pair(&mut engine);
    engine.load_document(&host_document("Arimo")).unwrap();
    let second: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    assert_eq!(second[0]["postscript"], "Arimo");
    assert!(!second.to_string().contains("DejaVuSans"));
    let (arimo_rgba, arimo_png) = render_pair(&mut engine);
    let dejavu_vs_noto = strong_differences(&dejavu_rgba, &noto_rgba);
    let arimo_vs_dejavu = strong_differences(&arimo_rgba, &dejavu_rgba);
    eprintln!(
        "SYSTEM_FONT_PIXELS dejavu_vs_noto={} arimo_vs_dejavu={} dejavu_png_bytes={} arimo_png_bytes={} dejavu_png_sha256={} arimo_png_sha256={} dejavu_rgba_sha256={} arimo_rgba_sha256={} noto_rgba_sha256={}",
        dejavu_vs_noto,
        arimo_vs_dejavu,
        dejavu_png.len(),
        arimo_png.len(),
        sha256_hex(&dejavu_png),
        sha256_hex(&arimo_png),
        sha256_hex(&dejavu_rgba),
        sha256_hex(&arimo_rgba),
        sha256_hex(&noto_rgba)
    );
    assert!(
        dejavu_vs_noto > 20,
        "system DejaVu did not change production pixels"
    );
    assert!(
        arimo_vs_dejavu > 20,
        "second system face was not installed for the second document"
    );
    assert_ne!(dejavu_png, arimo_png);
}
fn parsed_face_name_keys(bytes: &[u8]) -> BTreeSet<String> {
    let count = ttf_parser::fonts_in_collection(bytes).unwrap_or(1).min(64);
    let mut keys = BTreeSet::new();
    for index in 0..count {
        let face = ttf_parser::Face::parse(bytes, index).unwrap();
        keys.extend(face_name_keys(&face));
    }
    keys
}
#[test]
fn name_table_reader_matches_parsed_faces_without_reading_the_body() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let paths: &[&str] = &[
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
        ),
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ),
        #[cfg(target_os = "linux")]
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        #[cfg(target_os = "linux")]
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        #[cfg(target_os = "linux")]
        "/usr/share/fonts/truetype/noto/NotoSerifNyiakengPuachueHmong-Regular.ttf",
        #[cfg(target_os = "macos")]
        "/System/Library/Fonts/Helvetica.ttc",
        #[cfg(target_os = "macos")]
        "/System/Library/Fonts/HelveticaNeue.ttc",
    ];
    for &path in paths {
        let bytes = std::fs::read(path).unwrap_or_else(|_| panic!("missing font fixture {path}"));
        let counter = AtomicUsize::new(0);
        let found = local_sources::name_keys_of_file(std::path::Path::new(path), &counter);
        let read = counter.load(Ordering::Relaxed);
        assert_eq!(found, parsed_face_name_keys(&bytes), "{path}");
        assert!(
            read < bytes.len(),
            "{path} name discovery read {read} of {}",
            bytes.len()
        );
        if bytes.len() > 1024 * 1024 {
            assert!(read < 256 * 1024, "{path} name discovery read {read} bytes");
        }
    }
}
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn renamed_source_face_is_found_by_its_name_table_and_the_png_matches() {
    let regular = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let italic = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Italic.ttf"
    ))
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "futureox-renamed-face-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    // A same-stem impostor must not block the real face, and a versioned
    // filename like Alibaba PuHuiTi 2.0 must still resolve.
    std::fs::write(dir.join("ABeeZee-Regular.ttf"), &italic).unwrap();
    std::fs::write(dir.join("AlibabaPuHuiTi-2-65-Medium.ttf"), &regular).unwrap();
    std::fs::write(dir.join("优设标题黑.ttf"), &regular).unwrap();
    std::fs::write(dir.join("blank.ttf"), vec![0u8; 256 * 1024]).unwrap();
    let named = std::env::temp_dir().join(format!(
        "futureox-named-face-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&named).unwrap();
    std::fs::write(named.join("ABeeZee-Regular.ttf"), &regular).unwrap();
    let stem_index = local_sources::index(&[named.clone()]);
    let mut wanted = BTreeSet::new();
    wanted.insert("ABeeZee-Regular".to_string());
    assert_eq!(stem_index.candidates(&wanted).len(), 1);
    assert_eq!(
        stem_index.name_bytes_read(),
        0,
        "a stem hit must not read name tables"
    );
    let index = local_sources::index(&[dir.clone()]);
    assert!(
        index
            .candidates(&wanted)
            .iter()
            .all(|(_, path)| path.ends_with("ABeeZee-Regular.ttf"))
    );
    let mut portable = crate::Engine::new();
    portable.load_font(&font_bytes()).unwrap();
    portable
        .load_document(&host_document("ABeeZee-Regular"))
        .unwrap();
    let (noto_rgba, noto_png) = render_pair(&mut portable);
    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    // Adopt the source name first. Enabling resolution afterwards keeps this
    // check on the private directory instead of the process-wide font index.
    engine
        .load_document(&host_document("ABeeZee-Regular"))
        .unwrap();
    engine.fonts.enable_local_source_fonts();
    assert_eq!(
        engine
            .fonts
            .resolve_sketch_source_fonts_from_dirs(&[dir.clone()]),
        1
    );
    let payload = engine.fonts.host_font_payload_json();
    let parsed: serde_json::Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(parsed[0]["postscript"], "ABeeZee-Regular");
    assert!(!payload.contains("ABeeZee-Italic"));
    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    assert!(engine.authored_document().unwrap().fonts.is_empty());
    let (host_rgba, host_png) = render_pair(&mut engine);
    let mut wasm_install = crate::Engine::new();
    wasm_install.load_font(&font_bytes()).unwrap();
    wasm_install
        .load_document(&host_document("ABeeZee-Regular"))
        .unwrap();
    assert_eq!(
        wasm_install
            .fonts
            .install_local_fonts_json(&payload)
            .unwrap(),
        1
    );
    let (installed_rgba, installed_png) = render_pair(&mut wasm_install);
    assert_eq!(
        installed_rgba, host_rgba,
        "WASM load_local_fonts did not reproduce the host face"
    );
    assert_eq!(installed_png, host_png);
    assert!(strong_differences(&host_rgba, &noto_rgba) > 20);
    assert_ne!(host_png, noto_png);
    let matched = index.name_table_candidates(&wanted);
    assert!(
        matched
            .iter()
            .any(|(_, path)| path.ends_with("AlibabaPuHuiTi-2-65-Medium.ttf"))
    );
    assert!(
        matched
            .iter()
            .any(|(_, path)| path.file_name().and_then(|name| name.to_str())
                == Some("优设标题黑.ttf"))
    );
    let read = index.name_bytes_read();
    let _ = index.name_table_candidates(&wanted);
    assert_eq!(
        index.name_bytes_read(),
        read,
        "cached name tables were read again"
    );
    assert!(
        read < 64 * 1024,
        "name discovery read {read} bytes, including a 256 KiB decoy"
    );
    let mut missing = crate::Engine::new();
    missing.load_font(&font_bytes()).unwrap();
    missing
        .load_document(&host_document("YouSheBiaoTiHei"))
        .unwrap();
    missing.fonts.enable_local_source_fonts();
    assert_eq!(
        missing
            .fonts
            .resolve_sketch_source_fonts_from_dirs(&[dir.clone()]),
        0
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&named);
}
#[cfg(target_os = "linux")]
#[test]
fn linux_wenquanyi_file_name_misses_the_family_and_the_png_uses_the_face() {
    use std::time::Instant;
    let path = std::path::PathBuf::from("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc");
    assert!(path.is_file(), "this Linux check needs WenQuanYi Micro Hei");
    let stem = compact_font_name(path.file_stem().unwrap().to_str().unwrap());
    let family = compact_font_name("WenQuanYi Micro Hei");
    assert!(
        !stem.contains(&family) && !family.contains(&stem),
        "stem {stem} unexpectedly matches {family}"
    );
    let wqy_dir = path.parent().unwrap().to_path_buf();
    let wqy_index = local_sources::index(&[wqy_dir]);
    let mut wqy_names = BTreeSet::new();
    wqy_names.insert("WenQuanYi Micro Hei".to_string());
    assert!(
        wqy_index.candidates(&wqy_names).is_empty(),
        "file stem matched WenQuanYi"
    );
    assert_eq!(wqy_index.name_bytes_read(), 0);
    assert!(
        wqy_index
            .name_table_candidates(&wqy_names)
            .iter()
            .any(|(_, font)| font.ends_with("wqy-microhei.ttc"))
    );
    let wqy_read = wqy_index.name_bytes_read();
    let _ = wqy_index.name_table_candidates(&wqy_names);
    assert_eq!(wqy_index.name_bytes_read(), wqy_read);
    assert!(
        wqy_read < 64 * 1024,
        "WenQuanYi name table read {wqy_read} bytes"
    );
    let roots = local_sources::index(&[std::path::PathBuf::from("/usr/share/fonts")]);
    let mut dejavu_names = BTreeSet::new();
    dejavu_names.insert("DejaVu Sans".to_string());
    assert!(!roots.candidates(&dejavu_names).is_empty());
    assert_eq!(
        roots.name_bytes_read(),
        0,
        "DejaVu stem hit read name tables"
    );
    let mut missing_names = BTreeSet::new();
    missing_names.insert("YouSheBiaoTiHei".to_string());
    let started = Instant::now();
    assert!(roots.name_table_candidates(&missing_names).is_empty());
    let cold = started.elapsed();
    let scanned = roots.name_bytes_read();
    let warm_started = Instant::now();
    assert!(roots.name_table_candidates(&missing_names).is_empty());
    let warm = warm_started.elapsed();
    assert_eq!(roots.name_bytes_read(), scanned);
    assert!(
        scanned < 4 * 1024 * 1024,
        "system name scan read {scanned} bytes"
    );
    let document = host_text_document("WenQuanYi Micro Hei", "称", 40.);
    let mut noto = crate::Engine::new();
    noto.load_font(&font_bytes()).unwrap();
    noto.load_document(&document).unwrap();
    let (noto_rgba, noto_png) = render_pair(&mut noto);
    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine.load_document(&document).unwrap();
    engine.fonts.enable_local_source_fonts();
    assert_eq!(
        engine
            .fonts
            .resolve_sketch_source_fonts_from_dirs(&[std::path::PathBuf::from("/usr/share/fonts")]),
        1
    );
    let payload: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    assert_eq!(payload.as_array().unwrap().len(), 1);
    assert_eq!(payload[0]["postscript"], "WenQuanYiMicroHei");
    let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let layout = engine.fonts.node_measure(node, None).unwrap();
    assert!(
        layout
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
    );
    assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    assert!(engine.authored_document().unwrap().fonts.is_empty());
    let (host_rgba, host_png) = render_pair(&mut engine);
    let diff = strong_differences(&host_rgba, &noto_rgba);
    eprintln!(
        "WENQUANYI_PIXELS diff={} cold_ms={} warm_ms={} name_bytes={} wqy_name_bytes={} host_png_sha256={} noto_png_sha256={} host_rgba_sha256={} noto_rgba_sha256={}",
        diff,
        cold.as_millis(),
        warm.as_millis(),
        scanned,
        wqy_read,
        sha256_hex(&host_png),
        sha256_hex(&noto_png),
        sha256_hex(&host_rgba),
        sha256_hex(&noto_rgba)
    );
    assert!(
        diff > 20,
        "WenQuanYi did not change the production PNG versus Noto"
    );
    assert_ne!(host_png, noto_png);
}
#[cfg(target_os = "macos")]
#[test]
fn macos_helvetica_ttc_platform_one_name_resolves_and_matches_wasm_local_fonts() {
    let path = std::path::Path::new("/System/Library/Fonts/Helvetica.ttc");
    let bytes = std::fs::read(path).expect("macOS /System/Library/Fonts/Helvetica.ttc");
    let face0 = ttf_parser::Face::parse(&bytes, 0).expect("parse Helvetica.ttc face 0");
    assert!(
        face0
            .names()
            .into_iter()
            .filter(|n| matches!(
                n.name_id,
                ttf_parser::name_id::FAMILY | ttf_parser::name_id::POST_SCRIPT_NAME
            ))
            .all(|n| n.to_string().is_none()),
        "Helvetica.ttc face 0 family/PostScript names are Macintosh platform 1 encoding 0"
    );
    let parsed_keys = face_name_keys(&face0);
    assert!(parsed_keys.contains("helvetica"), "{parsed_keys:?}");
    assert!(parsed_keys.contains("helveticaregular"), "{parsed_keys:?}");

    let mut portable = crate::Engine::new();
    portable.load_font(&font_bytes()).unwrap();
    portable.load_document(&host_document("Helvetica")).unwrap();
    let (noto_rgba, noto_png) = render_pair(&mut portable);

    let mut host = crate::Engine::new();
    host.load_font(&font_bytes()).unwrap();
    host.fonts.enable_local_source_fonts();
    host.load_document(&host_document("Helvetica")).unwrap();
    let node = host.doc.as_ref().unwrap().nodes.get("t").unwrap();
    let layout = host.fonts.node_measure(node, None).unwrap();
    assert!(
        layout
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX)),
        "expected Helvetica host face, got {:?}",
        layout.glyphs.iter().map(|g| &g.font_id).collect::<Vec<_>>()
    );
    assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    assert!(host.authored_document().unwrap().fonts.is_empty());

    let (host_rgba, host_png) = render_pair(&mut host);
    let diff = strong_differences(&host_rgba, &noto_rgba);
    assert!(
        diff > 20,
        "Helvetica.ttc did not change rendered pixels vs NotoSansSC (diff={diff})"
    );
    assert_ne!(host_png, noto_png);

    let payload = host.fonts.host_font_payload_json();
    let mut wasm_lane = crate::Engine::new();
    wasm_lane.load_font(&font_bytes()).unwrap();
    wasm_lane
        .load_document(&host_document("Helvetica"))
        .unwrap();
    assert_eq!(
        wasm_lane.fonts.install_local_fonts_json(&payload).unwrap(),
        1
    );
    let (wasm_rgba, wasm_png) = render_pair(&mut wasm_lane);
    assert_eq!(
        wasm_rgba, host_rgba,
        "WASM load_local_fonts RGBA differed from native Helvetica.ttc"
    );
    assert_eq!(
        wasm_png, host_png,
        "WASM load_local_fonts PNG differed from native Helvetica.ttc"
    );
}
#[cfg(target_os = "macos")]
#[test]
fn local_sketch_regular_han_uses_coretext_advances_without_exporting_the_face() {
    let mut local = fonts();
    let text = "系统";
    let utf16: Vec<_> = (0..=text.len()).map(|byte| byte / 3).collect();
    let style = TextStyle::default();
    let original = local
        .shape(text, 0, 46., &style, &[], &utf16, true, None)
        .unwrap();
    assert!(original.iter().all(|glyph| glyph.font_id == "default"));
    local.enable_local_sketch_ui();
    let glyphs = local
        .shape(text, 0, 46., &style, &[], &utf16, true, None)
        .unwrap();
    if system_sketch_ui_face(SKETCH_UI_DISPLAY_ID).is_none() {
        assert!(glyphs.iter().all(|glyph| glyph.font_id == "default"));
        return;
    }
    assert_eq!(glyphs.len(), 2);
    for glyph in glyphs {
        assert_eq!(glyph.font_id, SKETCH_UI_DISPLAY_ID);
        assert!(
            (glyph.advance - 43.4492481203).abs() < 0.002,
            "{}",
            glyph.advance
        );
        assert!(!local.glyph_outline(&glyph).unwrap().commands.is_empty());
    }
    assert!(local.owned_face_bytes(SKETCH_UI_DISPLAY_ID).is_none());
    assert!(local.bytes(SKETCH_UI_DISPLAY_ID).is_err());
    assert!(local.named.is_empty());
    assert!(!valid_font_id(SKETCH_UI_DISPLAY_ID));
    let portable = local
        .shape(text, 0, 46., &style, &[], &utf16, false, None)
        .unwrap();
    assert!(portable.iter().all(|glyph| glyph.font_id == "default"));
}

fn node(text: &str, style: serde_json::Value, width: f64) -> Node {
    serde_json::from_value(serde_json::json!({
        "id":"t", "kind":"text", "text":text, "fontSize":20,
        "width":width, "height":800, "textStyle":style,
        "fills":[{"kind":"solid","color":"#112233"}]
    }))
    .unwrap()
}
fn line_glyphs<'a>(layout: &'a TextLayout, line: &TextLine) -> Vec<&'a Glyph> {
    layout
        .glyphs
        .iter()
        .filter(|g| line.start <= g.cluster && g.cluster < line.end)
        .collect()
}
#[test]
fn measurement_uses_the_first_cap_and_last_baseline_after_vertical_alignment() {
    let fonts = fonts();
    let node = node(
        "H\nH",
        serde_json::json!({ "verticalAlign": "bottom" }),
        200.,
    );
    let layout = fonts.node_layout(&node, Some(node.width)).unwrap();
    let measurement = fonts.node_text_measurement(&node).unwrap().unwrap();
    assert_eq!(measurement.baseline_y, layout.glyphs.last().unwrap().y);
    // Noto Sans SC: 733 cap-height units on a 1000-unit em.
    assert!((measurement.cap_y.unwrap() - (layout.glyphs[0].y - 20. * 0.733)).abs() < 1e-9);
    assert!(measurement.cap_y.unwrap() > 0.);
    assert!(measurement.baseline_y < node.height);
}
#[test]
fn horizontal_fragment_metrics_preserve_offset_and_utf16_clusters() {
    let f = fonts();
    let n = node(
        "A😀\u{2028}中文",
        serde_json::json!({"verticalAlign":"bottom","align":"center"}),
        290.,
    );
    let layout = f.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(layout.lines.len(), 2);
    assert_eq!((layout.lines[0].start, layout.lines[0].end), (0, 3));
    assert_eq!((layout.lines[1].start, layout.lines[1].end), (4, 6));
    let stored: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&layout).unwrap()).unwrap();
    let mut query: serde_json::Value = serde_json::from_str(&layout.query_json().unwrap()).unwrap();
    for (row, line) in query["lines"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(&layout.lines)
    {
        let fields = row.as_object_mut().unwrap();
        assert_eq!(
            fields.remove("inlineStart"),
            Some(serde_json::json!(line.inline_start))
        );
        assert_eq!(
            fields.remove("baselineOffset"),
            Some(serde_json::json!(line.baseline_offset))
        );
    }
    assert_eq!(stored, query);
    for line in &layout.lines {
        let baseline = line.y + line.height - line.baseline_offset.unwrap();
        let glyphs = line_glyphs(&layout, line);
        assert!(line.inline_start.unwrap() > 0.);
        assert!(!glyphs.is_empty());
        assert!(glyphs.iter().any(|glyph| (glyph.y - baseline).abs() < 1e-9));
    }
}
#[test]
fn explicit_pixel_line_height_does_not_scale_with_the_font() {
    let fonts = fonts();
    let mut fixed = node(
        "A\nB",
        serde_json::json!({
            "lineHeight": 1.5,
            "lineHeightPixels": 30.,
            "lineBoxBaseline": "figma-pixel-leading",
        }),
        200.,
    );
    let advance = |n: &Node| fonts.node_layout(n, Some(n.width)).unwrap().lines[0].height;
    assert_eq!(advance(&fixed), 30.);
    fixed.font_size = 40.;
    assert_eq!(advance(&fixed), 30.);
    fixed.text_style.as_mut().unwrap().line_height_pixels = None;
    assert_eq!(advance(&fixed), 60.);
}

#[test]
fn authored_list_spacing_only_separates_neighboring_list_items() {
    let fonts = fonts();
    let text = "A\nB\nC";
    let plain = node(text, serde_json::json!({"listSpacing": 7.}), 200.);
    let default = node(text, serde_json::json!({}), 200.);
    let line_positions = |n: &Node| {
        fonts
            .node_layout(n, Some(n.width))
            .unwrap()
            .lines
            .into_iter()
            .map(|line| line.y)
            .collect::<Vec<_>>()
    };
    assert_eq!(line_positions(&plain), line_positions(&default));

    let mut list = node(
        text,
        serde_json::json!({"list":"bullet", "listSpacing": 7.}),
        200.,
    );
    list.text_runs = vec![TextRun {
        start: 4,
        end: 5,
        paragraph: Some(TextParagraph {
            list: "none".into(),
            ..Default::default()
        }),
        ..Default::default()
    }]
    .into();
    let spaced = line_positions(&list);
    list.text_style.as_mut().unwrap().list_spacing = None;
    let base = line_positions(&list);
    assert_eq!(
        spaced
            .iter()
            .zip(base)
            .map(|(a, b)| a - b)
            .collect::<Vec<_>>(),
        [0., 7., 7.]
    );
}

#[test]
fn figma_black_heading_snaps_the_baseline_but_preserves_the_fixed_advance() {
    let fonts = fonts();
    for (size, advance, text) in [(42.33, 50.764, "标题"), (40., 51.52, "12,345")] {
        let mut n = node(
            text,
            serde_json::json!({
                "lineHeight": advance / size, "lineHeightPixels": advance,
                "lineBoxBaseline": "figma-pixel-leading", "weight": 900
            }),
            200.,
        );
        n.font_size = size;
        n.text_runs = vec![TextRun {
            start: 0,
            end: text.encode_utf16().count(),
            paragraph: Some(TextParagraph {
                minimum_line_height: advance,
                maximum_line_height: advance,
                ..Default::default()
            }),
            ..Default::default()
        }]
        .into();
        let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
        assert_eq!(layout.lines[0].height, advance);
        assert!(layout.glyphs.iter().all(|g| g.y == size.round()));
        n.text_runs[0].weight = Some(500.);
        let regular = fonts.node_layout(&n, Some(n.width)).unwrap();
        assert!(regular.glyphs[0].y > size);
        n.text_runs.clear();
        let plain = fonts.node_layout(&n, Some(n.width)).unwrap();
        assert!(plain.glyphs[0].y > size);
    }
}

#[test]
fn figma_han_fallback_uses_the_primary_medium_face_baseline() {
    let base = fonts();
    let bytes = include_bytes!(
        "../../../../../../frontend/design-client/public/fonts/barlow/Barlow-Medium.ttf"
    );
    let fonts = base
        .with_resources(&BTreeMap::from([(
            "latin".into(),
            FontResource {
                family: "Barlow".into(),
                data: base64::engine::general_purpose::STANDARD
                    .encode(bytes)
                    .into(),
                index: 0,
                postscript: Some("Barlow-Medium".into()),
                style: None,
            },
        )]))
        .unwrap();
    let mut n = node(
        "指标名称",
        serde_json::json!({
            "lineHeight": 1.2, "lineHeightPixels": 26.4, "fontId": "latin",
            "lineBoxBaseline": "figma-pixel-leading", "weight": 500
        }),
        88.,
    );
    n.font_size = 22.;
    n.text_runs = vec![TextRun {
        start: 0,
        end: 4,
        paragraph: Some(TextParagraph {
            minimum_line_height: 26.4,
            maximum_line_height: 26.4,
            ..Default::default()
        }),
        ..Default::default()
    }]
    .into();
    let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(layout.lines[0].height, 26.4);
    assert_eq!(layout.glyphs.len(), 4);
    assert!(layout.glyphs.iter().all(|g| g.y == 22.));
    n.text_runs[0].weight = Some(400.);
    let overridden = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert!(overridden.glyphs[0].y > 22.);
}

#[test]
fn figma_pixel_line_box_keeps_fractional_half_leading() {
    let fonts = fonts();
    let ordinary = node("H", serde_json::json!({ "lineHeight": 1.05 }), 200.);
    let figma = node(
        "H",
        serde_json::json!({
            "lineHeight": 1.05,
            "lineBoxBaseline": "figma-pixel-leading"
        }),
        200.,
    );
    let face = fonts.face("default", 400.).unwrap();
    let face = face.borrow_face();
    let units = f64::from(face.units_per_em());
    let natural = f64::from(face.ascender() - face.descender() + face.line_gap()) * 20. / units;
    let a = fonts.node_layout(&ordinary, Some(ordinary.width)).unwrap();
    let b = fonts.node_layout(&figma, Some(figma.width)).unwrap();
    assert_eq!(a.lines[0].height, 21.);
    assert_eq!(b.lines[0].height, a.lines[0].height);
    assert_eq!(b.glyphs[0].x, a.glyphs[0].x);
    assert!((b.glyphs[0].y - a.glyphs[0].y - (21. - natural) / 2.).abs() < 1e-9);
}

#[test]
fn bundled_regional_noto_faces_resolve_as_distinct_document_resources() {
    // Both files fit the 24 MiB document budget together (11.9 + 9.6 MiB),
    // exactly as the client pre-check assumes; the regionally divergent
    // glyphs must come from the new face, not the built-in SC default.
    let read = |name: &str| {
        std::fs::read(format!(
            "{}/../../../frontend/design-client/public/fonts/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    };
    let tc = read("notosanstc/NotoSansTC-Variable.ttf");
    let jp = read("notosansjp/NotoSansJP-Variable.ttf");
    let encode = |bytes: &[u8]| -> Arc<str> {
        base64::engine::general_purpose::STANDARD
            .encode(bytes)
            .into()
    };
    let resources = BTreeMap::from([
        (
            "tc".to_string(),
            FontResource {
                family: "Noto Sans TC Regular".into(),
                data: encode(&tc),
                index: 0,
                postscript: Some("NotoSansTC-Thin".into()),
                style: None,
            },
        ),
        (
            "jp".to_string(),
            FontResource {
                family: "Noto Sans JP Regular".into(),
                data: encode(&jp),
                index: 0,
                postscript: Some("NotoSansJP-Thin".into()),
                style: None,
            },
        ),
    ]);
    let fonts = fonts().with_resources(&resources).unwrap();
    let sc = fonts.face("default", 400.).unwrap();
    let tc_face = fonts.face("tc", 400.).unwrap();
    let jp_face = fonts.face("jp", 400.).unwrap();
    for face in [&sc, &tc_face, &jp_face] {
        for ch in ['骨', '直'] {
            assert!(
                face.borrow_face().glyph_index(ch).is_some(),
                "face lacks {ch}"
            );
        }
    }
    // Both regional faces stay distinct document resources with their own
    // bytes, so the kernel never collapses them onto the SC default.
    let tc_bytes = fonts.bytes("tc").unwrap();
    let jp_bytes = fonts.bytes("jp").unwrap();
    assert_ne!(tc_bytes, jp_bytes);
    assert!(tc_bytes.len() as u64 > 10_000_000);
    assert!(jp_bytes.len() as u64 > 9_000_000);
}

#[test]
fn figma_auto_line_box_follows_the_faces_used_on_each_line() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let modern = include_bytes!(
        "../../../../../../frontend/design-client/public/fonts/poppins/Poppins-Bold.ttf"
    );
    let fonts = fonts
        .with_resources(&BTreeMap::from([(
            "modern".into(),
            FontResource {
                family: "Poppins Bold".into(),
                data: base64::engine::general_purpose::STANDARD
                    .encode(modern)
                    .into(),
                index: 0,
                postscript: Some("Poppins-Bold".into()),
                style: None,
            },
        )]))
        .unwrap();
    let mut n = node(
        "B\nB",
        serde_json::json!({
            "lineHeight": 1.0,
            "lineHeightAuto": true,
            "lineBoxBaseline": "figma-font-metrics",
        }),
        200.,
    );
    n.font_size = 30.;
    let original = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(original.height, 98.);
    assert!((original.glyphs[0].y - 33.35).abs() < 1e-9);
    assert!((original.glyphs[1].y - 82.35).abs() < 1e-9);
    n.text_runs = vec![TextRun {
        start: 0,
        end: 3,
        font_id: Some("modern".into()),
        ..Default::default()
    }]
    .into();
    let changed = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(changed.height, 90.);
    assert!(changed.glyphs[0].y < original.glyphs[0].y);
    n.text_style.as_mut().unwrap().line_height_auto = false;
    assert_eq!(fonts.node_layout(&n, Some(n.width)).unwrap().height, 60.);
}

#[test]
fn figma_explicit_line_advances_and_soft_breaks_keep_the_authored_baselines() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut n = node(
        "A\nB\u{2028}C\nD\u{2028}E",
        serde_json::json!({
            "lineHeight": 30. / 14.,
            "paragraphSpacing": 5.,
            "lineBoxBaseline": "figma-pixel-leading",
        }),
        200.,
    );
    n.font_size = 14.;
    n.text_runs = vec![
        TextRun {
            start: 0,
            end: 2,
            line_height: Some(30. / 14.),
            ..Default::default()
        },
        TextRun {
            start: 2,
            end: 9,
            line_height: Some(22. / 14.),
            ..Default::default()
        },
    ]
    .into();
    let layout = fonts.node_layout(&n, Some(n.width)).unwrap();
    let baselines: Vec<_> = layout
        .lines
        .iter()
        .map(|line| line_glyphs(&layout, line)[0].y)
        .collect();
    assert_eq!(baselines.len(), 5);
    for ([a, b], advance) in baselines.array_windows().copied().zip([27., 22., 27., 22.]) {
        assert!((b - a - advance).abs() < 1e-8, "baselines: {baselines:?}");
    }
}

#[test]
fn figma_explicit_height_centers_the_glyph_body_without_the_font_gap() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/poppins/Poppins-Regular.ttf"
        ))
        .unwrap();
    let mut explicit = node(
        "H\nH",
        serde_json::json!({
            "lineHeight": 20. / 14.,
            "lineHeightPixels": 20.,
            "lineBoxBaseline": "figma-pixel-leading",
        }),
        200.,
    );
    explicit.font_size = 14.;
    let measured = fonts.node_layout(&explicit, Some(explicit.width)).unwrap();
    assert_eq!(measured.lines[0].height, 20.);
    assert!((measured.glyphs[0].y - 14.9).abs() < 1e-9);
    assert!((measured.glyphs[1].y - 34.9).abs() < 1e-9);

    let style = explicit.text_style.as_mut().unwrap();
    style.line_height_pixels = None;
    style.line_height_auto = true;
    style.line_box_baseline = "figma-font-metrics".into();
    let automatic = fonts.node_layout(&explicit, Some(explicit.width)).unwrap();
    assert_eq!(automatic.lines[0].height, 21.);
    assert!((automatic.glyphs[0].y - 14.7).abs() < 1e-9);
}

#[test]
fn figma_inter_keeps_the_positioning_adjustment_on_the_em_grid() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/inter/v3.19/Inter.ttf"
        ))
        .unwrap();
    let mut text = node(
        "Button",
        serde_json::json!({
            "lineBoxBaseline": "figma-font-metrics",
            "lineHeightAuto": true,
        }),
        200.,
    );
    text.font_size = 16.;
    let layout = fonts.node_layout(&text, Some(text.width)).unwrap();
    let xs = layout
        .glyphs
        .iter()
        .map(|glyph| glyph.x)
        .collect::<Vec<_>>();
    assert_eq!(
        xs,
        [0., 10.40625, 19.703125, 25.515625, 31.234375, 40.78125]
    );
    assert!((layout.glyphs[0].y - 15.318181818181818).abs() < 1e-9);
}

#[test]
fn figma_inter_applies_variable_kerning_from_the_pair_set() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/inter/v3.19/Inter.ttf"
        ))
        .unwrap();
    let mut price = node(
        "$9.99",
        serde_json::json!({
            "align": "center",
            "weight": 900,
            "wrap": false,
            "lineBoxBaseline": "figma-pixel-leading",
            "lineHeight": 24. / 14.,
            "lineHeightPixels": 24.,
        }),
        42.,
    );
    price.font_size = 14.;
    let layout = fonts.node_layout(&price, Some(price.width)).unwrap();
    // Positions recorded in the public prototyping_swaps_and_instances FIG, fig-14-63.
    let xs = layout
        .glyphs
        .iter()
        .map(|glyph| glyph.x)
        .collect::<Vec<_>>();
    assert_eq!(
        xs,
        [
            0.123046875,
            9.447265625,
            18.580078125,
            22.708984375,
            32.29296875
        ]
    );
    assert!(
        layout
            .glyphs
            .iter()
            .all(|glyph| (glyph.y - 17.090909957885742).abs() <= 2.1e-6)
    );
}

#[test]
fn figma_advances_follow_source_grid_before_tracking() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut n = node(
        "Pro",
        serde_json::json!({
            "letterSpacing": 1.,
            "lineBoxBaseline": "figma-pixel-leading",
        }),
        200.,
    );
    n.font_size = 30.;
    let figma = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(figma.glyphs[1].x, 20.130859375);
    assert_eq!(figma.glyphs[2].x, 33.845703125);
    n.text_style.as_mut().unwrap().line_box_baseline.clear();
    let plain = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert!((plain.glyphs[1].x - 20.14).abs() < 1e-9);
}

#[test]
fn figma_ink_rounds_the_baseline_without_moving_the_layout() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let mut n = node(
        "P",
        serde_json::json!({
            "lineHeight": 1.0,
            "lineHeightAuto": true,
            "lineBoxBaseline": "figma-font-metrics",
        }),
        200.,
    );
    n.font_size = 30.;
    n.height = 49.;
    let snapped = fonts.node_layout(&n, Some(n.width)).unwrap();
    n.text_style.as_mut().unwrap().vertical_align = "bottom".into();
    let continuous = fonts.node_layout(&n, Some(n.width)).unwrap();
    assert!((snapped.glyphs[0].y - 33.35).abs() < 1e-9);
    assert_eq!(snapped.glyphs[0].y, continuous.glyphs[0].y);
    assert_eq!(snapped.height, continuous.height);
    let (Some(Command::Move(a)), Some(Command::Move(b))) = (
        snapped.path.commands.first(),
        continuous.path.commands.first(),
    ) else {
        panic!("Poppins P has an outline");
    };
    assert_eq!(a.x, b.x);
    assert!((a.y - b.y + 0.35).abs() < 1e-9);
}

#[test]
fn bundled_noto_sans_sc_reports_variable_weight_axis() {
    let faces: Vec<serde_json::Value> =
        serde_json::from_str(&faces_json(&font_bytes()).unwrap()).unwrap();
    assert_eq!(faces.len(), 1);
    let face = &faces[0];
    // Legacy name ID 1 stays available for existing importers.
    assert!(face["family"].as_str().unwrap_or("").contains("Noto Sans"));
    assert_eq!(face["variable"], true);
    assert!(
        face["typographicFamily"]
            .as_str()
            .unwrap_or("")
            .contains("Noto Sans")
    );
    let wght = face["axes"]
        .as_array()
        .and_then(|axes| axes.iter().find(|axis| axis["tag"] == "wght"))
        .expect("wght axis");
    assert!(wght["min"].as_f64().unwrap() <= 200.);
    assert!(wght["max"].as_f64().unwrap() >= 700.);
    assert!((1..=1000).contains(&face["weight"].as_u64().unwrap()));
}
fn round_trip(fonts: &Fonts, node: &Node, offset: usize) {
    let caret = fonts.caret_at(node, offset).unwrap();
    let hit = fonts
        .hit_caret(node, caret.x, caret.y + caret.height / 2.)
        .unwrap();
    assert_eq!(hit, offset, "caret at offset {offset} round trips");
}

#[test]
fn run_tracking_and_line_height_override_node_metrics() {
    let fonts = fonts();
    let plain = node(
        "AB",
        serde_json::json!({"letterSpacing": 0, "lineHeight": 1.35}),
        400.,
    );
    let base = fonts.node_layout(&plain, Some(400.)).unwrap();
    let mut tracked = plain.clone();
    tracked.text_runs.push(TextRun {
        start: 0,
        end: 1,
        letter_spacing: Some(8.),
        ..TextRun::default()
    });
    let layout = fonts.node_layout(&tracked, Some(400.)).unwrap();
    assert!(
        (layout.lines[0].width - base.lines[0].width - 8.).abs() < 1e-6,
        "tracking on the first cluster widens the line by that many pixels"
    );
    let mut tall = plain.clone();
    tall.text_runs.push(TextRun {
        start: 1,
        end: 2,
        line_height: Some(2.),
        ..TextRun::default()
    });
    let layout = fonts.node_layout(&tall, Some(400.)).unwrap();
    assert!((base.lines[0].height - 27.).abs() < 1e-6);
    assert!(
        (layout.lines[0].height - 40.).abs() < 1e-6,
        "a 2× run override replaces the 1.35 node floor"
    );
}

#[test]
fn missing_coverage_degrades_instead_of_failing_the_canvas() {
    let fonts = fonts();
    // NotoSansSC carries no emoji: the cluster must shape as .notdef on
    // the default face instead of erroring the whole render.
    let emoji = node("😀字", serde_json::json!({}), 200.);
    let layout = fonts.node_layout(&emoji, Some(200.)).unwrap();
    assert_eq!(layout.glyphs.len(), 2, "both clusters shape");
    // A style pointing at a resource that vanished from the document
    // falls back to the embedded default rather than hard-failing.
    let missing = node("中文", serde_json::json!({"fontId":"nope"}), 200.);
    let layout = fonts.node_layout(&missing, Some(200.)).unwrap();
    assert!(
        layout.glyphs.iter().all(|g| g.font_id == "default"),
        "missing resource degrades to the default face"
    );
}

#[test]
fn vertical_wrap_breaks_a_long_run_into_columns() {
    let fonts = fonts();
    let text = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸";
    let mut n = node(
        text,
        serde_json::json!({"writingMode":"vertical","wrap":true}),
        100.,
    );
    n.height = 100.;
    let layout = fonts.node_layout(&n, node_wrap_limit(&n)).unwrap();
    // Pinned NotoSansSC CJK advance of 20: five glyphs per 100-unit
    // column budget, four columns for twenty glyphs.
    assert_eq!(layout.lines.len(), 4);
    assert!(
        layout.lines.iter().all(|l| l.y == 0.),
        "wrapped columns start at the top"
    );
    let total: f64 = layout.lines.iter().map(|l| l.width).sum();
    assert!(
        (layout.width - total).abs() < 1e-6,
        "layout width is the full column extent"
    );
    for line in &layout.lines {
        assert!(line.height <= 100. + 1e-6, "column honors the budget");
        let column = line_glyphs(&layout, line);
        assert!(!column.is_empty());
        // Upright baselines sit one ascent into their column, so the
        // assertion is separation, not containment: every glyph of a
        // column precedes every glyph of the next.
        let maximum = column.iter().map(|g| g.x).fold(f64::MIN, f64::max);
        let next = layout
            .glyphs
            .iter()
            .filter(|g| line.end <= g.cluster && g.cluster < text.encode_utf16().count())
            .map(|g| g.x)
            .fold(f64::MAX, f64::min);
        if next < f64::MAX {
            assert!(
                maximum < next,
                "column glyphs precede the next column ({maximum} < {next})"
            );
        }
        for pair in column.windows(2) {
            assert!(pair[1].y > pair[0].y, "flow advances downward");
        }
    }
}

#[test]
fn issue_3805_fallback_font_titles_overflow_instead_of_splitting_mid_token() {
    for (text, size, width, height, tracking) in [
        ("400+", 350., 617., 399., 0.),
        ("GRADIENTS", 75., 596., 83., 33.75),
    ] {
        let mut style = serde_json::json!({
            "wrap": true,
            "fontId": "default",
            "weight": 700,
            "lineHeight": height / size,
            "lineBoxBaseline": "figma-pixel-leading",
        });
        if tracking > 0. {
            style["letterSpacing"] = serde_json::json!(tracking);
        }
        let mut n = node(text, style, width);
        n.font_size = size;
        n.height = height;
        let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 4,
            "id": "issue-3805",
            "name": "fallback metrics",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["t"]}],
            "nodes": {"t": n},
            "designSystem": {
                "fontSources": {
                    "t": {"style": "MarkaziText-Bold"}
                }
            }
        }))
        .unwrap();
        let mut fonts = fonts();
        assert!(fonts.adopt_sketch_source_fonts(&doc));
        let layout = fonts.node_layout(&doc.nodes["t"], Some(width)).unwrap();
        assert_eq!(layout.lines.len(), 1, "{text}");
        assert_eq!(
            (layout.lines[0].start, layout.lines[0].end),
            (0, text.encode_utf16().count()),
            "{text}"
        );
        assert_eq!(layout.glyphs.len(), text.len(), "{text}");
        assert!(
            layout.width > width,
            "{text}: fixture must exercise fallback overflow ({} <= {width})",
            layout.width
        );
        assert!(
            (layout.height - height).abs() < 1e-9,
            "{text}: second line would overlap the next layer ({})",
            layout.height
        );
    }
}

#[test]
fn horizontal_caret_round_trips_start_middle_and_end() {
    let fonts = fonts();
    let text = "中文排版换行测试";
    let n = node(text, serde_json::json!({"wrap":true}), 40.);
    let layout = fonts.node_layout(&n, Some(40.)).unwrap();
    assert!(layout.lines.len() >= 2, "text wraps first");
    for offset in [
        0,
        1,
        layout.lines[0].end,
        layout.lines[1].end,
        text.encode_utf16().count(),
    ] {
        round_trip(&fonts, &n, offset);
    }
}

#[test]
fn vertical_caret_round_trips_top_middle_and_bottom() {
    let fonts = fonts();
    let text = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸";
    let mut n = node(
        text,
        serde_json::json!({"writingMode":"vertical","wrap":true}),
        100.,
    );
    n.height = 100.;
    let layout = fonts.node_layout(&n, node_wrap_limit(&n)).unwrap();
    assert!(layout.lines.len() >= 2, "text wraps first");
    for offset in [0, 2, layout.lines[0].end, text.encode_utf16().count()] {
        round_trip(&fonts, &n, offset);
    }
}

#[test]
fn caret_tilt_marks_rotated_latin_and_invalid_inputs_error() {
    let fonts = fonts();
    let mixed = node(
        "测试AV设计",
        serde_json::json!({"writingMode":"vertical"}),
        500.,
    );
    assert!(
        !fonts.caret_at(&mixed, 1).unwrap().tilt,
        "CJK boundary is upright"
    );
    assert!(
        fonts.caret_at(&mixed, 3).unwrap().tilt,
        "Latin run boundary tilts"
    );
    assert!(fonts.caret_at(&mixed, 99).is_err());
    assert!(fonts.hit_caret(&mixed, f64::NAN, 0.).is_err());
    assert!(fonts.hit_caret(&mixed, 0., f64::INFINITY).is_err());
    // Empty text still yields a usable caret: a degenerate line box at
    // the origin with the default line height.
    let empty = node("", serde_json::json!({}), 40.);
    assert_eq!(fonts.hit_caret(&empty, 3., 4.).unwrap(), 0);
    let caret = fonts.caret_at(&empty, 0).unwrap();
    assert_eq!((caret.x, caret.y), (0., 0.));
    assert_eq!(caret.height, 20. * 1.35);
}

#[test]
fn versioned_sketch_source_font_aliases_match_installed_weight_without_aliasing_italic() {
    let regular = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine.fonts.enable_local_source_fonts();
    engine
        .fonts
        .install_local_fonts_json(
            &serde_json::json!([
                {
                    "family": "Alibaba PuHuiTi",
                    "postscript": "AlibabaPuHuiTi-Medium",
                    "data": base64::engine::general_purpose::STANDARD.encode(&regular),
                    "index": 0
                }
            ])
            .to_string(),
        )
        .unwrap();
    assert!(
        engine
            .fonts
            .local_face_id("AlibabaPuHuiTi-2-65-Medium")
            .is_some()
    );
    assert!(
        engine
            .fonts
            .local_face_id("AlibabaPuHuiTi-3-55-Regular")
            .is_some()
    );
    assert!(
        engine
            .fonts
            .local_face_id("AlibabaPuHuiTi-Italic")
            .is_none()
    );
    assert!(
        engine
            .fonts
            .local_face_id("AlibabaPuHuiTi-2-85-Bold")
            .is_none()
    );
}

#[test]
fn cross_platform_sketch_system_fallback_index_installs_latin_and_cjk_in_order() {
    let regular = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ))
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "futureox-sketch-sys-fallback-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ABeeZee-Regular.ttf"), &regular).unwrap();
    let index = local_sources::index(&[dir.clone()]);

    let mut engine = crate::Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine
        .load_document(&host_document("YouSheBiaoTiHei"))
        .unwrap();
    engine.fonts.enable_local_source_fonts();
    let installed = engine.fonts.install_sketch_system_fallbacks_from_index(
        &index,
        &["NonExistentUI", "ABeeZee"],
        &["MissingCJK"],
    );
    assert_eq!(installed, 1);
    let payload: serde_json::Value =
        serde_json::from_str(&engine.fonts.host_font_payload_json()).unwrap();
    let items = payload.as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["postscript"], "ABeeZee-Regular");
    assert_eq!(items[0]["sketchSystemFallback"], true);
    let _ = std::fs::remove_dir_all(&dir);
}
