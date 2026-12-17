#[cfg(test)]
mod tests {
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
        let arimo =
            std::path::PathBuf::from("/usr/share/fonts/truetype/croscore/Arimo-Regular.ttf");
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
            let bytes =
                std::fs::read(path).unwrap_or_else(|_| panic!("missing font fixture {path}"));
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
        let stem = local_sources::compact_name(path.file_stem().unwrap().to_str().unwrap());
        let family = local_sources::compact_name("WenQuanYi Micro Hei");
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
                .resolve_sketch_source_fonts_from_dirs(&[std::path::PathBuf::from(
                    "/usr/share/fonts"
                )]),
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
    #[test]
    fn mac_roman_name_table_accepts_printable_ascii_and_keeps_unicode_priority() {
        assert_eq!(
            mac_roman_name_string(1, 0, b"Helvetica"),
            Some("Helvetica".to_owned())
        );
        assert_eq!(mac_roman_name_string(1, 1, b"Helvetica"), None);
        assert_eq!(mac_roman_name_string(3, 1, b"Helvetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b""), None);
        assert_eq!(mac_roman_name_string(1, 0, b"   "), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x00etica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x1fetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x7fetica"), None);
        assert_eq!(mac_roman_name_string(1, 0, b"Helv\x8eetica"), None);
        assert_eq!(
            mac_roman_name_string(1, 0, &[b'A'; 200])
                .as_ref()
                .map(String::len),
            Some(200)
        );
        assert_eq!(mac_roman_name_string(1, 0, &[b'A'; 201]), None);

        let records = vec![
            NameTableRecord {
                language: 1,
                name_id: ttf_parser::name_id::FAMILY,
                unicode: None,
                mac_roman: Some("Helvetica-French".to_owned()),
            },
            NameTableRecord {
                language: 0,
                name_id: ttf_parser::name_id::FAMILY,
                unicode: None,
                mac_roman: Some("Helvetica".to_owned()),
            },
        ];
        assert_eq!(
            pick_name_table_value(&records, &[ttf_parser::name_id::FAMILY], true).as_deref(),
            Some("Helvetica")
        );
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
                },
            ),
            (
                "jp".to_string(),
                FontResource {
                    family: "Noto Sans JP Regular".into(),
                    data: encode(&jp),
                    index: 0,
                    postscript: Some("NotoSansJP-Thin".into()),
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
                "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
            ))
            .unwrap();
        let modern = include_bytes!(
            "../../../../../frontend/design-client/public/fonts/poppins/Poppins-Bold.ttf"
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
                "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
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
                "../../../../../frontend/design-client/public/fonts/poppins/Poppins-Regular.ttf"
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
                "../../../../../frontend/design-client/public/fonts/inter/v3.19/Inter.ttf"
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
                "../../../../../frontend/design-client/public/fonts/inter/v3.19/Inter.ttf"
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
                "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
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
                "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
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
}

#[cfg(test)]
mod glyph_quantization_tests {
    use super::super::*;

    fn text_node(spacing: f64) -> Node {
        serde_json::from_value(serde_json::json!({
            "id":"t", "kind":"text", "text":"iii",
            "width":300, "height":40,
            "fontSize":32, "letterSpacing":spacing,
            "fills":[{"kind":"solid","color":"#112233"}]
        }))
        .unwrap()
    }

    fn move_x_fracts(fonts: &Fonts, node: &Node) -> Vec<f64> {
        let path = fonts.node_path(node).expect("text path");
        path.commands
            .iter()
            .filter_map(|c| match c {
                crate::path::Command::Move(p) => Some(p.x.fract().abs()),
                _ => None,
            })
            .collect()
    }

    fn font_bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap()
    }

    #[test]
    fn quantization_snaps_painted_origins_but_not_layout() {
        let mut fonts = Fonts::new();
        fonts.load(&font_bytes()).expect("font");
        let node = text_node(0.33);
        let default_fracts = move_x_fracts(&fonts, &node);
        let default_layout: Vec<f64> = fonts
            .node_layout(&node, Some(node.width))
            .expect("layout")
            .glyphs
            .iter()
            .map(|g| g.x)
            .collect();
        assert!(
            default_layout.iter().any(|x| x.fract().abs() > 1e-9),
            "fractional letter spacing must produce fractional pen origins"
        );
        assert!(
            default_fracts.len() > 2 && default_fracts.iter().filter(|f| **f > 1e-9).count() >= 2,
            "default painted origins carry the fractional pen"
        );
        fonts.set_glyph_origin_quantization(true);
        let quantized_fracts = move_x_fracts(&fonts, &node);
        let distinct = |fracts: &[f64]| -> usize {
            let mut sorted = fracts.to_vec();
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
            sorted.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
            sorted.len()
        };
        // "i" paints two contours per glyph: with snapped origins only the
        // two per-contour offsets survive as fractional parts.
        assert!(
            distinct(&quantized_fracts) <= 2,
            "quantised contour starts must cluster on the per-contour offsets"
        );
        // Layout never moves: the shaped pen is untouched by the flag.
        let quantized_layout: Vec<f64> = fonts
            .node_layout(&node, Some(node.width))
            .expect("layout")
            .glyphs
            .iter()
            .map(|g| g.x)
            .collect();
        assert_eq!(quantized_layout, default_layout);
        // Toggling off restores the exact default painted path.
        fonts.set_glyph_origin_quantization(false);
        assert_eq!(move_x_fracts(&fonts, &node), default_fracts);
    }
}

#[cfg(test)]
mod shared_path_tests {
    use super::super::*;
    #[test]
    fn text_outline_hits_share_owners_and_font_reload_invalidates_them() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&bytes).unwrap();
        let mut node:Node=serde_json::from_value(serde_json::json!({"id":"text","kind":"text","text":"Cache 中文 ffi","fontSize":24,"width":300,"height":50})).unwrap();
        let a = fonts.node_path_shared(&node).unwrap();
        let b = fonts.node_path_shared(&node).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        assert_eq!(*a, fonts.node_path(&node).unwrap());
        node.id = "moved".into();
        node.transform.0[4] = 17.375;
        node.opacity = 0.5;
        assert!(Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
        node.font_size = 25.;
        assert!(!Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
        node.font_size = 24.;
        fonts.load(&bytes).unwrap();
        assert!(!Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
    }
    #[test]
    fn preloaded_font_engines_share_font_bytes_but_keep_request_state_isolated() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&bytes).unwrap();
        let mut a = crate::Engine::with_fonts(fonts.clone());
        let mut b = crate::Engine::with_fonts(fonts.clone());
        let document = |color: &str| {
            serde_json::json!({"schemaVersion":1,"id":"request","name":"request","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],"nodes":{"r":{"id":"r","kind":"rectangle","width":8,"height":8,"fills":[{"kind":"solid","color":color}]}}}).to_string()
        };
        a.load_document(&document("#ff0000")).unwrap();
        b.load_document(&document("#00ff00")).unwrap();
        assert!(Arc::ptr_eq(&a.fonts.data, &b.fonts.data));
        assert!(Arc::ptr_eq(&fonts.data, &a.fonts.data));
        let options: crate::RenderOptions = serde_json::from_value(
            serde_json::json!({"pageId":"p","width":8,"height":8,"view":{"x":0,"y":0,"zoom":1}}),
        )
        .unwrap();
        assert_eq!(&a.render(&options).unwrap()[..4], &[255, 0, 0, 255]);
        assert_eq!(&b.render(&options).unwrap()[..4], &[0, 255, 0, 255]);
        a.load_font(&bytes).unwrap();
        assert!(!Arc::ptr_eq(&a.fonts.data, &b.fonts.data));
        assert!(Arc::ptr_eq(&fonts.data, &b.fonts.data));
    }
}

#[cfg(test)]
mod persistent_font_cache_tests {
    use super::super::*;

    fn bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap()
    }
    fn fonts() -> Fonts {
        let mut fonts = Fonts::new();
        fonts.load(&bytes()).unwrap();
        fonts
    }
    fn uncached(fonts: &Fonts) -> Fonts {
        let mut result = fonts.clone();
        result.faces = Arc::new(RwLock::new(FontFaceCache {
            inner: crate::read_cache::ReadCache::new(0, 0),
            builds: 0,
        }));
        result.shaped_runs = Arc::new(RwLock::new(ShapedRunCache {
            inner: crate::read_cache::ReadCache::new(0, 0),
            builds: 0,
        }));
        result.shape_plans = Arc::new(RwLock::new(ShapePlanCache {
            inner: crate::read_cache::ReadCache::new(0, 0),
            builds: 0,
        }));
        result.measures = Arc::new(RwLock::new(MeasureCache {
            inner: crate::read_cache::ReadCache::new(0, 0),
            builds: 0,
        }));
        result.outlines = Default::default();
        result.text_paths = Default::default();
        result
    }
    fn node(text: &str, style: serde_json::Value) -> Node {
        serde_json::from_value(serde_json::json!({
            "id":"text", "kind":"text", "text":text,
            "fontSize":19.25, "width":89.5, "height":200,
            "textStyle":style,
        }))
        .unwrap()
    }
    fn assert_layout_equal(cached: &Fonts, reference: &Fonts, node: &Node) {
        let a = cached
            .node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Svg)
            .unwrap();
        let b = reference
            .node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Svg)
            .unwrap();
        assert_eq!(
            serde_json::to_value(&a).unwrap(),
            serde_json::to_value(&b).unwrap()
        );
        assert_eq!(a.path, b.path);
        for offset in [0, node.text.encode_utf16().count()] {
            assert_eq!(
                serde_json::to_value(cached.caret_at(node, offset).unwrap()).unwrap(),
                serde_json::to_value(reference.caret_at(node, offset).unwrap()).unwrap()
            );
        }
    }
    fn shaped_signature(run: &ShapedRun) -> Vec<(u32, u32, i32, i32, i32, i32)> {
        run.infos
            .iter()
            .zip(&run.positions)
            .map(|(i, p)| {
                (
                    i.glyph_id,
                    i.cluster,
                    p.x_advance,
                    p.y_advance,
                    p.x_offset,
                    p.y_offset,
                )
            })
            .collect()
    }
    fn buffer(text: &str, rtl: bool, language: &str) -> futureox_design_text::UnicodeBuffer {
        let mut buffer = futureox_design_text::UnicodeBuffer::new();
        buffer.push_str(text);
        buffer.guess_segment_properties();
        buffer.set_direction(if rtl {
            futureox_design_text::Direction::RightToLeft
        } else {
            futureox_design_text::Direction::LeftToRight
        });
        buffer.set_language(Some(language.parse().unwrap()));
        buffer
    }

    #[test]
    fn repeated_layout_reuses_faces_and_shapes_without_changing_output() {
        let fonts = fonts();
        let reference = uncached(&fonts);
        let cases = [
            node("AV ffi 中 e\u{301} 😀", serde_json::json!({})),
            node(
                "AV ffi 中字",
                serde_json::json!({"weight":725,"features":["-kern","-liga"]}),
            ),
            node(
                "中文AV文字\n下一行",
                serde_json::json!({"wrap":true,"letterSpacing":0.375,"paragraphIndent":7.25,"paragraphSpacing":3.5}),
            ),
            node(
                "中文AV文字下一行",
                serde_json::json!({"writingMode":"vertical","wrap":true}),
            ),
            node(
                "abc שלום العربية 字",
                serde_json::json!({"direction":"rtl"}),
            ),
            node(
                "中文 fallback",
                serde_json::json!({"fontId":"missing","fallbacks":["also-missing"]}),
            ),
            node(
                "aBc ß 中",
                serde_json::json!({"textCase":"upper","align":"center"}),
            ),
        ];
        for n in &cases {
            assert_layout_equal(&fonts, &reference, n);
        }
        let n = &cases[0];
        let before = fonts.shaping_cache_stats();
        for _ in 0..3 {
            fonts.node_layout(n, Some(n.width)).unwrap();
        }
        let after = fonts.shaping_cache_stats();
        assert_eq!(before["faces"]["builds"], after["faces"]["builds"]);
        assert_eq!(before["runs"]["builds"], after["runs"]["builds"]);
        assert!(
            after["faces"]["hits"].as_u64().unwrap() > before["faces"]["hits"].as_u64().unwrap()
        );
        assert!(after["runs"]["hits"].as_u64().unwrap() > before["runs"]["hits"].as_u64().unwrap());
        let mut rich = node("ffi中文AV", serde_json::json!({"letterSpacing":0.25}));
        rich.text_runs = vec![TextRun {
            start: 0,
            end: 3,
            font_size: Some(31.5),
            weight: Some(850.),
            ..Default::default()
        }]
        .into();
        assert_layout_equal(&fonts, &reference, &rich);
    }

    #[test]
    fn shaping_keys_include_axes_features_ranges_direction_script_and_language() {
        let fonts = fonts();
        let a = fonts.face("default", 400.).unwrap();
        assert!(Arc::ptr_eq(
            &a,
            &fonts.clone().face("default", 400.).unwrap()
        ));
        let b = fonts.face("default", 800.).unwrap();
        assert!(!Arc::ptr_eq(&a, &b));
        let axes = [futureox_design_text::Variation {
            tag: futureox_design_text::Tag::new(b"wdth"),
            value: 75.,
        }];
        let c = fonts.face_with("default", 400., &axes).unwrap();
        assert!(!Arc::ptr_eq(&a, &c));
        let text = "AV ffi 字";
        let features = vec![futureox_design_text::Feature::from_str("kern[0:2]=0").unwrap()];
        let first = fonts
            .shape_run(&a, text, &features, buffer(text, false, "en"))
            .unwrap();
        assert!(Arc::ptr_eq(
            &first,
            &fonts
                .shape_run(&a, text, &features, buffer(text, false, "en"))
                .unwrap()
        ));
        let cases = [
            (&a, features.clone(), false, "zh"),
            (&a, features.clone(), true, "en"),
            (&a, vec![], false, "en"),
            (&b, features.clone(), false, "en"),
            (&c, features.clone(), false, "en"),
            (
                &a,
                vec![futureox_design_text::Feature::from_str("kern[1:3]=0").unwrap()],
                false,
                "en",
            ),
        ];
        for (face, features, rtl, language) in cases {
            let cached = fonts
                .shape_run(face, text, &features, buffer(text, rtl, language))
                .unwrap();
            assert!(!Arc::ptr_eq(&first, &cached));
            let mut direct = buffer(text, rtl, language);
            face.borrow_face()
                .shape_direct(&features, &mut direct)
                .unwrap();
            assert_eq!(
                shaped_signature(&cached),
                shaped_signature(&ShapedRun {
                    infos: direct.glyph_infos().to_vec(),
                    positions: direct.glyph_positions().to_vec(),
                })
            );
        }
        let mut changed_script = buffer(text, false, "en");
        changed_script.set_script(Some(futureox_design_text::Script::ARABIC));
        assert!(!Arc::ptr_eq(
            &first,
            &fonts
                .shape_run(&a, text, &features, changed_script)
                .unwrap()
        ));
    }

    #[test]
    fn shape_plans_match_direct_shaping_and_are_reused_across_distinct_strings() {
        let fonts = fonts();
        let samples = [
            "14:37:30",
            "系统名称",
            "36% YoY",
            "Thursday",
            "856,230",
            "指标名称",
            "Hello",
            "中文",
            "AV ffi",
            "...",
        ];
        let face = fonts.face("default", 400.).unwrap();
        for text in samples {
            let cached = fonts
                .shape_run(&face, text, &[], buffer(text, false, "en"))
                .unwrap();
            let mut direct = buffer(text, false, "en");
            face.borrow_face().shape_direct(&[], &mut direct).unwrap();
            assert_eq!(
                shaped_signature(&cached),
                shaped_signature(&ShapedRun {
                    infos: direct.glyph_infos().to_vec(),
                    positions: direct.glyph_positions().to_vec(),
                }),
                "{text}"
            );
        }
        let stats = fonts.shaping_cache_stats();
        let plans = stats["plans"]["builds"].as_u64().unwrap();
        let runs = stats["runs"]["builds"].as_u64().unwrap();
        assert!(runs >= samples.len() as u64, "runs {runs}");
        assert!(plans < runs && plans <= 4, "plans {plans} runs {runs}");
        assert_eq!(fonts.glyph_cache_stats()["builds"].as_u64().unwrap(), 0);
    }

    #[test]
    fn measure_cache_reuses_shaped_layout_and_tracks_typography_changes() {
        let fonts = fonts();
        let reference = uncached(&fonts);
        let sample = node(
            "系统名称 36%",
            serde_json::json!({"wrap":true,"letterSpacing":0.5,"lineHeight":1.4}),
        );
        let measured = fonts.node_measure(&sample, Some(sample.width)).unwrap();
        let fresh = reference.node_measure(&sample, Some(sample.width)).unwrap();
        assert_eq!(
            serde_json::to_value(&measured).unwrap(),
            serde_json::to_value(&fresh).unwrap()
        );
        let builds = fonts.shaping_cache_stats()["measures"]["builds"]
            .as_u64()
            .unwrap();
        let run_builds = fonts.shaping_cache_stats()["runs"]["builds"]
            .as_u64()
            .unwrap();
        let again = fonts.node_measure(&sample, Some(sample.width)).unwrap();
        assert_eq!(
            serde_json::to_value(&measured).unwrap(),
            serde_json::to_value(&again).unwrap()
        );
        let after = fonts.shaping_cache_stats();
        assert_eq!(after["measures"]["builds"].as_u64().unwrap(), builds);
        assert!(after["measures"]["hits"].as_u64().unwrap() >= 1);
        assert_eq!(after["runs"]["builds"].as_u64().unwrap(), run_builds);
        assert_eq!(fonts.glyph_cache_stats()["builds"].as_u64().unwrap(), 0);

        let mut cases = Vec::new();
        let mut sized = sample.clone();
        sized.font_size = 33.;
        cases.push(sized);
        let mut tracked = sample.clone();
        tracked.text_style.as_mut().unwrap().letter_spacing = 4.;
        cases.push(tracked);
        let mut weighted = sample.clone();
        weighted.text_style.as_mut().unwrap().weight = 700.;
        cases.push(weighted);
        let mut rewritten = sample.clone();
        rewritten.text = "别的字".into();
        cases.push(rewritten);
        for case in &cases {
            let cached = fonts.node_measure(case, Some(case.width)).unwrap();
            let expected = reference.node_measure(case, Some(case.width)).unwrap();
            assert_eq!(
                serde_json::to_value(&cached).unwrap(),
                serde_json::to_value(&expected).unwrap()
            );
            assert_ne!(
                serde_json::to_value(&cached).unwrap(),
                serde_json::to_value(&measured).unwrap()
            );
        }
        let mut featured = sample.clone();
        featured.text_style.as_mut().unwrap().features = vec!["-liga".into()];
        assert_eq!(
            serde_json::to_value(fonts.node_measure(&featured, Some(featured.width)).unwrap())
                .unwrap(),
            serde_json::to_value(
                reference
                    .node_measure(&featured, Some(featured.width))
                    .unwrap()
            )
            .unwrap()
        );
        let narrow = fonts.node_measure(&sample, Some(20.)).unwrap();
        let wide = fonts.node_measure(&sample, Some(400.)).unwrap();
        assert!(narrow.lines.len() > wide.lines.len());
        assert_eq!(
            serde_json::to_value(&narrow).unwrap(),
            serde_json::to_value(reference.node_measure(&sample, Some(20.)).unwrap()).unwrap()
        );

        let mut replaced = Fonts::new();
        replaced.load(&bytes()).unwrap();
        replaced.load(&poppins_v2("Regular")).unwrap();
        let mut fresh_poppins = Fonts::new();
        fresh_poppins.load(&poppins_v2("Regular")).unwrap();
        let label = node("AV", serde_json::json!({}));
        assert_eq!(
            serde_json::to_value(replaced.node_measure(&label, Some(label.width)).unwrap())
                .unwrap(),
            serde_json::to_value(
                fresh_poppins
                    .node_measure(&label, Some(label.width))
                    .unwrap()
            )
            .unwrap()
        );
        assert_ne!(
            serde_json::to_value(replaced.node_measure(&label, Some(label.width)).unwrap())
                .unwrap(),
            serde_json::to_value(fonts.node_measure(&label, Some(label.width)).unwrap()).unwrap()
        );
    }

    // Build a small TTC wrapper with two directories sharing all font data,
    // except the second face has an independently stored hhea ascent. This
    // exercises selected collection-face identity without a system font.
    pub(super) fn collection(mut font: Vec<u8>) -> Vec<u8> {
        let tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
        let directory_len = 12 + tables * 16;
        let hhea = (0..tables)
            .map(|i| 12 + i * 16)
            .find(|i| &font[*i..*i + 4] == b"hhea")
            .unwrap();
        let hhea_offset =
            u32::from_be_bytes(font[hhea + 8..hhea + 12].try_into().unwrap()) as usize;
        let hhea_len = u32::from_be_bytes(font[hhea + 12..hhea + 16].try_into().unwrap()) as usize;
        let mut alternate_hhea = font[hhea_offset..hhea_offset + hhea_len].to_vec();
        let ascent = i16::from_be_bytes(alternate_hhea[4..6].try_into().unwrap());
        alternate_hhea[4..6].copy_from_slice(&(ascent - 31).to_be_bytes());
        for i in 0..tables {
            let offset = 12 + i * 16 + 8;
            let value = u32::from_be_bytes(font[offset..offset + 4].try_into().unwrap()) + 20;
            font[offset..offset + 4].copy_from_slice(&value.to_be_bytes());
        }
        let second_offset = (20 + font.len() + 3) & !3;
        let alternate_offset = second_offset + directory_len;
        let mut second = font[..directory_len].to_vec();
        second[hhea + 8..hhea + 12].copy_from_slice(&(alternate_offset as u32).to_be_bytes());
        let mut output = b"ttcf\0\x01\0\0\0\0\0\x02".to_vec();
        output.extend_from_slice(&20u32.to_be_bytes());
        output.extend_from_slice(&(second_offset as u32).to_be_bytes());
        output.extend(font);
        output.resize(second_offset, 0);
        output.extend(second);
        output.extend(alternate_hhea);
        output
    }

    #[test]
    fn font_reload_resource_replacement_and_collection_index_are_isolated() {
        let mut fonts = fonts();
        let original = fonts.clone();
        let a = fonts.face("default", 400.).unwrap();
        let ttc = collection(bytes());
        let resource = |index| FontResource {
            family: "Test".into(),
            data: base64::engine::general_purpose::STANDARD
                .encode(&ttc)
                .into(),
            index,
            postscript: None,
        };
        let mut resources = BTreeMap::from([("named".into(), resource(0))]);
        let first = fonts.with_resources(&resources).unwrap();
        let face0 = first.face("named", 400.).unwrap();
        assert!(Arc::ptr_eq(
            &face0,
            &first
                .with_resources(&resources)
                .unwrap()
                .face("named", 400.)
                .unwrap()
        ));
        resources.insert("named".into(), resource(1));
        let second = first.with_resources(&resources).unwrap();
        let face1 = second.face("named", 400.).unwrap();
        assert!(!Arc::ptr_eq(&face0, &face1));
        assert_ne!(
            face0.borrow_face().ascender(),
            face1.borrow_face().ascender()
        );
        assert_layout_equal(
            &second,
            &uncached(&second),
            &node("中文 AV", serde_json::json!({"fontId":"named"})),
        );
        fonts.load(&ttc).unwrap();
        let replaced = fonts.face("default", 400.).unwrap();
        assert!(!Arc::ptr_eq(&a, &replaced));
        assert!(Arc::ptr_eq(&a, &original.face("default", 400.).unwrap()));
        assert_layout_equal(
            &fonts,
            &uncached(&fonts),
            &node("reload 字", serde_json::json!({})),
        );
        let removed = second.with_resources(&BTreeMap::new()).unwrap();
        assert!(removed.face("named", 400.).is_err());
        assert_layout_equal(
            &removed,
            &uncached(&removed),
            &node("中文", serde_json::json!({"fontId":"named"})),
        );
    }

    #[test]
    fn caches_are_bounded_send_sync_and_eviction_keeps_live_owners_valid() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<Fonts>();
        assert_send_sync::<ParsedFontFace>();
        let mut fonts = fonts();
        fonts.faces = Arc::new(RwLock::new(FontFaceCache {
            inner: crate::read_cache::ReadCache::new(128 * 1024 * 1024, 2),
            builds: 0,
        }));
        fonts.shaped_runs = Arc::new(RwLock::new(ShapedRunCache {
            inner: crate::read_cache::ReadCache::new(4096, 2),
            builds: 0,
        }));
        let weak_bytes = Arc::downgrade(&fonts.data);
        let held = fonts.face("default", 400.).unwrap();
        for weight in [500., 600., 700., 800., 900.] {
            fonts.face("default", weight).unwrap();
        }
        assert_eq!(fonts.shaping_cache_stats()["faces"]["entries"], 2);
        assert!(held.borrow_face().glyph_index('字').is_some());
        let rebuilt = fonts.face("default", 400.).unwrap();
        assert!(!Arc::ptr_eq(&held, &rebuilt));
        for text in ["one", "two", "three", "four"] {
            fonts
                .shape_run(&held, text, &[], buffer(text, false, "en"))
                .unwrap();
        }
        assert_eq!(fonts.shaping_cache_stats()["runs"]["entries"], 2);
        let large = "over budget".repeat(1000);
        let run = fonts
            .shape_run(&held, &large, &[], buffer(&large, false, "en"))
            .unwrap();
        assert!(!run.infos.is_empty());
        assert!(
            fonts.shaping_cache_stats()["runs"]["bytes"]
                .as_u64()
                .unwrap()
                <= 4096
        );
        std::thread::scope(|scope| {
            for _ in 0..4 {
                let fonts = &fonts;
                scope.spawn(move || {
                    fonts.measure("thread 字", 20.).unwrap();
                });
            }
        });
        drop(rebuilt);
        drop(fonts);
        assert!(
            weak_bytes.upgrade().is_some(),
            "live face retains its backing bytes after eviction and Fonts drop"
        );
        assert!(held.borrow_face().glyph_index('字').is_some());
        drop(held);
        assert!(
            weak_bytes.upgrade().is_none(),
            "last face drop releases its backing bytes without a leak"
        );
    }

    fn poppins_v2(style: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-{style}.ttf",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    /// FIG `01有料素材.fig` stored these em advances for "Back to Home"
    /// (textCase UPPER, Poppins Bold digest 45dc28c4…, 13px). They are the
    /// independent reference, not this shaper's previous output.
    const FIG_BACK_TO_HOME: [f64; 12] = [
        0.6740000247955322,
        0.7130000591278076,
        0.7640000581741333,
        0.7200000286102295,
        0.30000001192092896,
        0.6080000400543213,
        0.7880000472068787,
        0.30000001192092896,
        0.7630000114440918,
        0.7880000472068787,
        0.9450000524520874,
        0.5720000267028809,
    ];

    #[test]
    fn poppins_v2_bold_matches_fig_advances_and_keeps_its_own_outline() {
        let mut fonts = Fonts::new();
        fonts.load(&poppins_v2("Bold")).unwrap();
        let mut sized = node(
            "Back to Home",
            serde_json::json!({"weight":700,"fontId":"default","textCase":"upper","wrap":false}),
        );
        sized.font_size = 13.;
        sized.width = 400.;
        let layout = fonts.node_layout(&sized, Some(400.)).unwrap();
        assert_eq!(layout.glyphs.len(), FIG_BACK_TO_HOME.len());
        for (glyph, expected) in layout.glyphs.iter().zip(FIG_BACK_TO_HOME) {
            let em = glyph.advance / 13.;
            assert!(
                (em - expected).abs() <= 0.001,
                "glyph {} em {em} fig {expected}",
                glyph.cluster
            );
        }
        let bold = fonts
            .node_layout(
                &node("B", serde_json::json!({"weight":700,"fontId":"default"})),
                None,
            )
            .unwrap();
        let book = fonts
            .node_layout(
                &node("B", serde_json::json!({"weight":400,"fontId":"default"})),
                None,
            )
            .unwrap();
        assert!(
            bold.path.commands.len() > 4,
            "source outline should contain a contour"
        );
        assert_eq!(
            bold.path.commands.len(),
            book.path.commands.len(),
            "weight 700 on the Bold file must not smear a second copy of the outline"
        );
        let mut other = Fonts::new();
        other
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/poppins/Poppins-Bold.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        let v4 = other.node_layout(&sized, Some(400.)).unwrap();
        let space = v4.glyphs[4].advance / 13.;
        assert!(
            (space - FIG_BACK_TO_HOME[4]).abs() > 0.05,
            "version 4 space {space} must stay distinct from the FIG advance"
        );
    }

    #[test]
    fn poppins_v2_medium_keeps_the_fig_line_break() {
        let mut fonts = Fonts::new();
        fonts.load(&poppins_v2("Medium")).unwrap();
        let text = "To keep connected with us please login with your personal info.";
        let mut sample = node(
            text,
            serde_json::json!({"weight":500,"fontId":"default","wrap":true}),
        );
        sample.font_size = 14.;
        sample.width = 294.;
        let layout = fonts.node_layout(&sample, Some(294.)).unwrap();
        let ends: Vec<usize> = layout.lines.iter().map(|line| line.end).collect();
        assert_eq!(ends, vec![39, text.len()]);
    }

    /// Explicit 150% is the same line box as a 1.5× pixel height. FIG pixel
    /// baselines in `01有料素材.fig` sit on the centered half-leading; a bare
    /// multiplier leaves that space below the baseline.
    #[test]
    fn explicit_percent_line_box_matches_fig_half_leading_pixels() {
        let mut fonts = Fonts::new();
        fonts.load(&poppins_v2("Bold")).unwrap();
        let face = fonts.face("default", 400.).unwrap();
        let face = face.borrow_face();
        let units = f64::from(face.units_per_em());
        let size = 30.;
        let natural =
            f64::from(face.ascender() - face.descender() + face.line_gap()) * size / units;
        let shift = (size * 1.5 - natural) / 2.;
        let mut plain = node(
            "H",
            serde_json::json!({"lineHeight": 1.5, "fontId": "default"}),
        );
        plain.font_size = size;
        plain.width = 80.;
        plain.height = 80.;
        plain.fills = vec![
            serde_json::from_value(serde_json::json!({"kind":"solid","color":"#112233"})).unwrap(),
        ];
        let mut centered = plain.clone();
        centered.text_style.as_mut().unwrap().line_box_baseline = "figma-pixel-leading".into();
        let below = fonts.node_layout(&plain, Some(80.)).unwrap();
        let half = fonts.node_layout(&centered, Some(80.)).unwrap();
        assert!(
            (half.glyphs[0].y - below.glyphs[0].y - shift).abs() < 1e-6,
            "half-leading shift {} measured {}",
            shift,
            half.glyphs[0].y - below.glyphs[0].y
        );

        fn render(sample: &Node, zoom: u32) -> Vec<u8> {
            let mut placed = sample.clone();
            placed.id = "t".into();
            placed.transform = crate::math::Transform([1., 0., 0., 1., 8., 8.]);
            placed.width = 80.;
            placed.height = 80.;
            let doc = serde_json::json!({
                "schemaVersion": 21,
                "id": "d",
                "name": "leading",
                "rasterProfile": "figma",
                "pages": [{"id":"p","name":"p","background":"#ffffff","children":["t"]}],
                "nodes": {"t": placed}
            });
            let mut engine = crate::Engine::new();
            engine.load_font(&poppins_v2("Bold")).unwrap();
            engine.load_document(&doc.to_string()).unwrap();
            let side = 96 * zoom;
            let options = serde_json::from_value(serde_json::json!({
                "pageId": "p",
                "width": side,
                "height": side,
                "view": {"x": 0, "y": 0, "zoom": zoom},
                "transparent": false,
                "grid": false,
                "rasterProfile": "figma"
            }))
            .unwrap();
            let pixels = engine.render(&options).unwrap();
            assert_eq!(pixels.len(), (side as usize).pow(2) * 4);
            pixels
        }
        fn diff(before: &[u8], after: &[u8]) -> (usize, u8) {
            assert_eq!(before.len(), after.len());
            let mut count = 0usize;
            let mut max = 0u8;
            for (left, right) in before.chunks(4).zip(after.chunks(4)) {
                let mut changed = false;
                for (a, b) in left.iter().zip(right) {
                    let delta = a.abs_diff(*b);
                    if delta > max {
                        max = delta;
                    }
                    changed |= delta != 0;
                }
                count += usize::from(changed);
            }
            (count, max)
        }
        fn sha(bytes: &[u8]) -> String {
            use sha2::{Digest, Sha256};
            Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        }
        for zoom in [1u32, 2] {
            let before = render(&plain, zoom);
            let after = render(&centered, zoom);
            let (count, max) = diff(&before, &after);
            eprintln!(
                "percent-leading zoom={zoom} differentPixels={count} maxChannel={max} beforeSha={} afterSha={}",
                sha(&before),
                sha(&after)
            );
            let (expect_count, expect_max, expect_before, expect_after) = match zoom {
                1 => (
                    126usize,
                    238u8,
                    "dc9dc10baf8b5a4f6ff72e09b9fb562f520a30f76a3c667b23d6d1c28937ea7d",
                    "1bfaee31d1b2b7349d6462929de8c6a07fb1ec182b1c5a7fde9de0e1ac565475",
                ),
                2 => (
                    445,
                    238,
                    "1b2948fa5a939f097fb6f0001153b7f15e35850402be3e0fc7ab2e1184bbe8c5",
                    "d4c41dfc7cd200f000756e46d3ebda0aea31d06a1097a6abfd12bfb17be210d4",
                ),
                _ => unreachable!(),
            };
            assert_eq!((count, max), (expect_count, expect_max), "zoom {zoom}");
            assert_eq!(sha(&before), expect_before, "zoom {zoom} uncentered");
            assert_eq!(sha(&after), expect_after, "zoom {zoom} half-leading");
        }
    }
}

#[cfg(test)]
mod figma_typography_fidelity {
    use super::super::*;

    fn noto() -> Fonts {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        fonts
    }
    fn poppins_bold() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap()
    }
    fn sha256(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
    fn cases() -> Vec<serde_json::Value> {
        serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fidelity/text-2026-10-09/cases.json"
            ))
            .unwrap(),
        )
        .unwrap()
    }
    /// Axis-aligned filled rectangles added as Move/Line/Line/Line/Close.
    /// Glyph outlines for these faces are curves, so a thin quad is a decoration.
    fn rule_rects(path: &Path) -> Vec<(f64, f64, f64, f64)> {
        let mut rects = Vec::new();
        let commands = &path.commands;
        for index in 0..commands.len() {
            let Command::Move(a) = commands[index] else {
                continue;
            };
            let Some(Command::Line(b)) = commands.get(index + 1) else {
                continue;
            };
            let Some(Command::Line(c)) = commands.get(index + 2) else {
                continue;
            };
            let Some(Command::Line(d)) = commands.get(index + 3) else {
                continue;
            };
            if !matches!(commands.get(index + 4), Some(Command::Close)) {
                continue;
            }
            let xs = [a.x, b.x, c.x, d.x];
            let ys = [a.y, b.y, c.y, d.y];
            let (min_x, max_x) = xs
                .into_iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
                    (lo.min(v), hi.max(v))
                });
            let (min_y, max_y) = ys
                .into_iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
                    (lo.min(v), hi.max(v))
                });
            let on_box = xs
                .iter()
                .all(|x| (*x - min_x).abs() < 1e-6 || (*x - max_x).abs() < 1e-6)
                && ys
                    .iter()
                    .all(|y| (*y - min_y).abs() < 1e-6 || (*y - max_y).abs() < 1e-6);
            if on_box && max_x > min_x && max_y > min_y {
                rects.push((min_x, min_y, max_x - min_x, max_y - min_y));
            }
        }
        rects
    }
    fn line_box(fonts: &Fonts, size: f64) -> (f64, f64) {
        let parsed = fonts.face("default", 400.).unwrap();
        let face = parsed.borrow_face();
        let units = f64::from(face.units_per_em());
        let natural = (f64::from(face.ascender()) - f64::from(face.descender())
            + f64::from(face.line_gap()))
            * size
            / units;
        let ascent = f64::from(face.ascender()) * size / units;
        (natural, ascent)
    }

    #[test]
    fn text_2026_10_09_keeps_figma_tracking_leading_and_runs() {
        let fonts = noto();
        let cases = cases();
        assert_eq!(cases.len(), 7);
        let loaded: Vec<_> = cases
            .iter()
            .map(|case| {
                let doc: crate::scene::Document =
                    serde_json::from_value(case["document"].clone()).unwrap();
                (case["id"].as_str().unwrap().to_owned(), doc)
            })
            .collect();
        for (id, doc) in &loaded {
            let valid = doc.validate();
            for node in doc.nodes.values().filter(|node| node.kind == "text") {
                let layout = fonts.node_layout(node, Some(node.width)).unwrap();
                let style = node.text_style.as_deref();
                eprintln!(
                    "case={id} node={} font={} lineHeight={:?} auto={:?} lineBox={:?} letterSpacing={:?} runs={} line0h={} line0y={} glyph0y={} glyph0size={} width={} validate={}",
                    node.id,
                    node.font_size,
                    style.map(|s| s.line_height),
                    style.map(|s| s.line_height_auto),
                    style.map(|s| s.line_box_baseline.as_str()),
                    style.map(|s| s.letter_spacing),
                    node.text_runs.len(),
                    layout.lines[0].height,
                    layout.lines[0].y,
                    layout.glyphs[0].y,
                    layout.glyphs[0].size,
                    layout.width,
                    valid.as_ref().map(|_| "ok").unwrap_or("err"),
                );
            }
        }
        for (id, doc) in &loaded {
            let valid = doc.validate();
            assert!(valid.is_ok(), "{id} validate {}", valid.unwrap_err());
            let text = |name: &str| doc.nodes.get(name).unwrap().clone();
            match id.as_str() {
                "text-multiline" => {
                    let node = text("m1");
                    let style = node.text_style.as_deref().expect("140% line box");
                    assert!(
                        (style.line_height - 1.4).abs() < 1e-9,
                        "{}",
                        style.line_height
                    );
                    assert_eq!(style.line_box_baseline, "figma-pixel-leading");
                    assert!(!style.line_height_auto);
                    let layout = fonts.node_layout(&node, Some(node.width)).unwrap();
                    assert!(
                        layout
                            .lines
                            .iter()
                            .all(|line| (line.height - node.font_size * 1.4).abs() < 1e-6)
                    );
                    let mut bare = node.clone();
                    bare.text_style.as_mut().unwrap().line_box_baseline.clear();
                    let bare_y = fonts.node_layout(&bare, Some(bare.width)).unwrap().glyphs[0].y;
                    let (natural, _) = line_box(&fonts, node.font_size);
                    let shift = (node.font_size * 1.4 - natural) / 2.;
                    assert!(
                        (layout.glyphs[0].y - bare_y - shift).abs() < 1e-6,
                        "percent line box baseline {} uncentered {} shift {}",
                        layout.glyphs[0].y,
                        bare_y,
                        shift
                    );
                    assert!(shift.abs() > 0.2, "half-leading {shift}");
                }
                "text-letter-spacing" => {
                    for (name, spacing) in [("l1", 2.5), ("l2", -0.75)] {
                        let node = text(name);
                        let style = node.text_style.as_deref().expect("letter spacing");
                        assert!((style.letter_spacing - spacing).abs() < 1e-9, "{name}");
                        assert!(style.line_height_auto, "{name} still uses Figma Auto");
                        assert_eq!(style.line_box_baseline, "figma-font-metrics");
                        let laid = fonts.node_layout(&node, Some(node.width)).unwrap();
                        let mut bare = node.clone();
                        bare.text_style.as_mut().unwrap().letter_spacing = 0.;
                        let bare_w = fonts.node_layout(&bare, Some(bare.width)).unwrap().width;
                        let gaps = laid.glyphs.len().saturating_sub(1) as f64;
                        assert!(
                            (laid.width - bare_w - spacing * gaps).abs() < 1e-6,
                            "{name} width {} bare {bare_w} gaps {gaps}",
                            laid.width
                        );
                    }
                }
                "text-styled-runs" => {
                    assert!(doc.schema_version >= 4, "run color requires schema 4");
                    let node = text("r1");
                    assert_eq!(node.text_runs.len(), 2);
                    assert_eq!((node.text_runs[0].start, node.text_runs[0].end), (0, 6));
                    assert_eq!(node.text_runs[0].font_size, Some(30.));
                    assert_eq!(node.text_runs[0].color.as_deref(), Some("#c0392b"));
                    assert_eq!((node.text_runs[1].start, node.text_runs[1].end), (6, 17));
                    assert_eq!(node.text_runs[1].font_size, Some(18.));
                    let style = node.text_style.as_deref().unwrap();
                    assert!(style.line_height_auto);
                    assert_eq!(style.line_box_baseline, "figma-font-metrics");
                    let laid = fonts.node_layout(&node, Some(node.width)).unwrap();
                    assert!(laid.glyphs.iter().take(6).all(|glyph| glyph.size == 30.));
                    assert!(laid.glyphs.iter().skip(6).all(|glyph| glyph.size == 18.));
                    assert!(
                        laid.spans
                            .iter()
                            .any(|span| span.color.as_deref() == Some("#c0392b"))
                    );
                }
                _ => {
                    for node in doc.nodes.values().filter(|node| node.kind == "text") {
                        let style = node.text_style.as_deref().expect("Figma Auto line box");
                        assert!(style.line_height_auto, "{}", node.id);
                        assert_eq!(style.line_box_baseline, "figma-font-metrics");
                        assert_eq!(style.letter_spacing, 0.);
                        let laid = fonts.node_layout(node, Some(node.width)).unwrap();
                        let (natural, ascent) = line_box(&fonts, node.font_size);
                        let height = natural.round();
                        assert!(
                            (laid.lines[0].height - height).abs() < 1e-6,
                            "{} height {} expected {height}",
                            node.id,
                            laid.lines[0].height
                        );
                        assert!(
                            (height - node.font_size * 1.35).abs() > 0.5,
                            "{} auto collapsed to 1.35",
                            node.id
                        );
                        let shift = (height - natural) / 2.;
                        assert!(
                            (laid.glyphs[0].y - (ascent + shift)).abs() < 1e-6,
                            "{}",
                            node.id
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn historical_underline_stays_on_the_em_fraction() {
        let fonts = noto();
        let mut node: Node = serde_json::from_value(serde_json::json!({
            "id":"t","kind":"text","text":"H","fontSize":16,"width":40,"height":40,
            "fills":[{"kind":"solid","color":"#112233"}],
            "textRuns":[{"start":0,"end":1,"underline":true}]
        }))
        .unwrap();
        node.text_style = Some(Box::new(TextStyle::default()));
        let layout = fonts.node_layout(&node, Some(node.width)).unwrap();
        let rects = rule_rects(&layout.path);
        assert_eq!(rects.len(), 1, "{rects:?}");
        let (x, y, w, h) = rects[0];
        assert!((x - layout.glyphs[0].x).abs() < 1e-9);
        assert!(
            (y - (layout.glyphs[0].y + 16. * 0.1)).abs() < 1e-9,
            "y {y} baseline {}",
            layout.glyphs[0].y
        );
        assert!((h - 1.).abs() < 1e-9, "h {h}");
        assert!((w - layout.glyphs[0].advance).abs() < 1e-9);
    }

    #[test]
    fn youliao_underline_matches_fig_decoration_rect() {
        let fonts_for_perf = noto();
        let text = "Handgloves ".repeat(16);
        let plain: Node = serde_json::from_value(serde_json::json!({
            "id":"t","kind":"text","text":text,"fontSize":28,"width":4000,"height":80,
            "textStyle":{"lineHeight":1.4,"lineBoxBaseline":"figma-pixel-leading"},
            "fills":[{"kind":"solid","color":"#112233"}]
        }))
        .unwrap();
        let mut underlined = plain.clone();
        underlined.text_runs.push(TextRun {
            start: 0,
            end: text.encode_utf16().count(),
            underline: true,
            ..TextRun::default()
        });
        let time = |sample: &Node| {
            for _ in 0..2 {
                fonts_for_perf
                    .node_layout(sample, Some(sample.width))
                    .unwrap();
            }
            let start = std::time::Instant::now();
            for _ in 0..20 {
                fonts_for_perf
                    .node_layout(sample, Some(sample.width))
                    .unwrap();
            }
            start.elapsed().as_micros()
        };
        // Same constructed nodes on both binaries. Underline is the only branch
        // that reads font post metrics; plain text must stay on the old path.
        eprintln!(
            "perf plain_us={} underline_us={} iters=20 chars={}",
            time(&plain),
            time(&underlined),
            text.len()
        );
        let _ = plain;

        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../testing/fixtures/user-regression-20261109/01有料素材.fig"
        ))
        .unwrap();
        assert!(
            !bytes.starts_with(b"version https://git-lfs"),
            "01有料素材.fig is a Git LFS pointer"
        );
        assert_eq!(
            sha256(&bytes),
            "90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c"
        );
        let doc = crate::interop::import_fig(&bytes).unwrap();
        let hits: Vec<_> = doc
            .nodes
            .values()
            .filter(|node| node.text == "U" && node.text_runs.iter().any(|run| run.underline))
            .collect();
        assert_eq!(hits.len(), 1, "underlined U nodes");
        let node = hits[0];
        let style = node.text_style.as_deref().unwrap();
        eprintln!(
            "imported U font={} weight={} lineHeight={} auto={} lineBox={} runs={:?}",
            node.font_size,
            style.weight,
            style.line_height,
            style.line_height_auto,
            style.line_box_baseline,
            node.text_runs
        );
        assert!((node.font_size - 13.).abs() < 1e-9);
        assert!((style.weight - 700.).abs() < 1e-6);
        assert!(
            (style.line_height - 20. / 13.).abs() < 1e-9,
            "{}",
            style.line_height
        );
        assert!(!style.line_height_auto);
        assert_eq!(style.line_box_baseline, "figma-pixel-leading");
        assert_eq!(style.font_id, "default");
        let mut fonts = Fonts::new();
        fonts.load(&poppins_bold()).unwrap();
        let layout = fonts.node_layout(node, Some(node.width)).unwrap();
        assert_eq!(layout.glyphs.len(), 1);
        let glyph = &layout.glyphs[0];
        let rects = rule_rects(&layout.path);
        eprintln!(
            "underline baseline={} ink_y={} advance={} rects={rects:?}",
            glyph.y,
            glyph.y + glyph.ink_offset.y,
            glyph.advance
        );
        assert_eq!(rects.len(), 1, "{rects:?}");
        let (x, y, w, h) = rects[0];
        let mut placed = node.clone();
        placed.id = "t".into();
        placed.transform = crate::math::Transform([1., 0., 0., 1., 4., 2.]);
        let scene = serde_json::json!({
            "schemaVersion": doc.schema_version.max(4),
            "id": "d",
            "name": "underline",
            "rasterProfile": "figma",
            "pages": [{"id":"p","name":"p","background":"#ffffff","children":["t"]}],
            "nodes": {"t": placed}
        });
        let mut engine = crate::Engine::new();
        engine.load_font(&poppins_bold()).unwrap();
        engine.load_document(&scene.to_string()).unwrap();
        let options = serde_json::from_value(serde_json::json!({
            "pageId": "p", "width": 32, "height": 28,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": false, "grid": false, "rasterProfile": "figma"
        }))
        .unwrap();
        let pixels = engine.render(&options).unwrap();
        eprintln!(
            "underline-raster sha256={} bytes={}",
            sha256(&pixels),
            pixels.len()
        );
        // 01有料素材.fig derivedTextData for this node: baseline position.y
        // 13.835, decoration rect {x:0, y:15.95, w:9.503, h:0.65}. Width follows
        // the shaped advance (0.731em). Height is post.underlineThickness.
        assert!((glyph.y - 13.835).abs() < 1e-4, "baseline {}", glyph.y);
        assert!(
            (glyph.advance / 13. - 0.731).abs() <= 0.001,
            "em {}",
            glyph.advance / 13.
        );
        assert!(x.abs() < 1e-6, "x {x}");
        assert!(
            (w - glyph.advance).abs() < 1e-9,
            "w {w} advance {}",
            glyph.advance
        );
        assert!((y - 15.95).abs() < 1e-6, "top {y}");
        assert!((h - 0.65).abs() < 1e-6, "thickness {h}");
    }
}

#[cfg(test)]
mod list_tests {
    use super::super::*;

    fn fonts() -> Fonts {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        fonts
    }

    fn node(text: &str, style: serde_json::Value, width: f64) -> Node {
        serde_json::from_value(serde_json::json!({
            "id":"t", "kind":"text", "text":text, "fontSize":20,
            "width":width, "height":800, "textStyle":style,
            "fills":[{"kind":"solid","color":"#112233"}]
        }))
        .unwrap()
    }

    fn paragraph(value: TextParagraph) -> TextRun {
        TextRun {
            paragraph: Some(value),
            ..TextRun::default()
        }
    }

    #[test]
    fn a_bullet_item_keeps_its_glyph_table_and_lines_and_paints_a_marker() {
        let fonts = fonts();
        let plain = fonts
            .node_layout(&node("One\nTwo", serde_json::json!({}), 400.), None)
            .unwrap();
        let listed = fonts
            .node_layout(
                &node("One\nTwo", serde_json::json!({"list":"bullet"}), 400.),
                None,
            )
            .unwrap();
        assert!(plain.list_markers.is_empty());
        assert_eq!(
            listed
                .list_markers
                .iter()
                .map(|m| m.text.as_str())
                .collect::<Vec<_>>(),
            ["\u{2022}", "\u{2022}"]
        );
        // The authored text is laid out as before, only further right.
        assert_eq!(listed.glyphs.len(), plain.glyphs.len());
        assert_eq!(listed.glyphs.len(), 6);
        for (a, b) in plain.glyphs.iter().zip(&listed.glyphs) {
            assert_eq!((a.cluster, a.cluster_end), (b.cluster, b.cluster_end));
            assert!(
                (a.y - b.y).abs() < 1e-9 && (a.advance - b.advance).abs() < 1e-9,
                "plain ({}, {}, {}) listed ({}, {}, {})",
                a.cluster,
                a.y,
                a.advance,
                b.cluster,
                b.y,
                b.advance
            );
        }
        let shift = listed.glyphs[0].x - plain.glyphs[0].x;
        assert!(shift > 20. && shift < 60., "marker gutter {shift}");
        for (a, b) in plain.lines.iter().zip(&listed.lines) {
            assert_eq!((a.start, a.end), (b.start, b.end));
            assert!((a.y - b.y).abs() < 1e-9 && (a.height - b.height).abs() < 1e-9);
        }
        for marker in &listed.list_markers {
            assert!(
                marker.x >= 0. && marker.x < listed.glyphs[0].x,
                "the marker precedes its text"
            );
        }
        // Each marker sits on the baseline of its own first line.
        assert!(
            (listed.list_markers[1].y
                - listed.list_markers[0].y
                - (listed.lines[1].y - listed.lines[0].y))
                .abs()
                < 1e-9
        );
        assert!((listed.list_markers[0].y - listed.glyphs[0].y).abs() < 1e-9);
        assert!(listed.width > plain.width);
        assert!(
            listed.path.commands.len() > plain.path.commands.len(),
            "the marker outlines are painted"
        );
    }

    #[test]
    fn a_wrapped_item_starts_every_line_after_the_marker() {
        let fonts = fonts();
        let text = "alpha beta gamma delta epsilon zeta";
        let listed = fonts
            .node_layout(
                &node(
                    text,
                    serde_json::json!({"list":"ordered","wrap":true}),
                    150.,
                ),
                Some(150.),
            )
            .unwrap();
        assert!(listed.lines.len() >= 2, "the item wraps");
        assert_eq!(listed.list_markers.len(), 1);
        assert_eq!(listed.list_markers[0].text, "1.");
        let starts: Vec<f64> = listed
            .lines
            .iter()
            .map(|line| {
                listed
                    .glyphs
                    .iter()
                    .find(|g| g.cluster >= line.start)
                    .unwrap()
                    .x
            })
            .collect();
        assert!(
            starts.windows(2).all(|w| (w[0] - w[1]).abs() < 1e-9),
            "every line starts at the item text: {starts:?}"
        );
        // The text column is narrower than the box by the marker gutter, so the
        // item wraps at least as much as the plain text in the whole box.
        assert!(starts[0] > 0.);
        let plain = fonts
            .node_layout(
                &node(text, serde_json::json!({"wrap":true}), 150.),
                Some(150.),
            )
            .unwrap();
        assert!(
            listed.lines.len() >= plain.lines.len(),
            "{} {}",
            listed.lines.len(),
            plain.lines.len()
        );
    }

    #[test]
    fn ordered_items_are_numbered_until_a_plain_paragraph_or_a_bullet() {
        let fonts = fonts();
        let mut n = node("a\nb\nc\nd\ne", serde_json::json!({"list":"ordered"}), 400.);
        // "c" leaves the list and "d" is a bullet; both restart the numbering.
        n.text_runs = vec![
            TextRun {
                start: 4,
                end: 5,
                ..paragraph(TextParagraph {
                    list: "none".into(),
                    ..TextParagraph::default()
                })
            },
            TextRun {
                start: 6,
                end: 7,
                ..paragraph(TextParagraph {
                    list: "bullet".into(),
                    ..TextParagraph::default()
                })
            },
        ]
        .into();
        let layout = fonts.node_layout(&n, None).unwrap();
        let texts: Vec<_> = layout
            .list_markers
            .iter()
            .map(|m| m.text.as_str())
            .collect();
        assert_eq!(texts, ["1.", "2.", "\u{2022}", "1."]);
    }

    #[test]
    fn a_nested_item_indents_further_and_numbers_its_own_level() {
        let fonts = fonts();
        let mut n = node("a\nb\nc\nd", serde_json::json!({"list":"ordered"}), 400.);
        let nested = || TextParagraph {
            list: "ordered".into(),
            list_level: Some(1),
            ..TextParagraph::default()
        };
        n.text_runs = vec![
            TextRun {
                start: 2,
                end: 3,
                ..paragraph(nested())
            },
            TextRun {
                start: 4,
                end: 5,
                ..paragraph(nested())
            },
        ]
        .into();
        let layout = fonts.node_layout(&n, None).unwrap();
        let markers: Vec<(&str, f64)> = layout
            .list_markers
            .iter()
            .map(|m| (m.text.as_str(), m.x))
            .collect();
        assert_eq!(
            markers.iter().map(|m| m.0).collect::<Vec<_>>(),
            ["1.", "1.", "2.", "2."]
        );
        assert!(
            markers[1].1 > markers[0].1 + 20.,
            "the nested marker sits further right: {markers:?}"
        );
        let x: Vec<f64> = layout
            .lines
            .iter()
            .map(|line| {
                layout
                    .glyphs
                    .iter()
                    .find(|g| g.cluster >= line.start)
                    .unwrap()
                    .x
            })
            .collect();
        assert!(
            x[1] > x[0] + 20.
                && x[2] > x[0] + 20.
                && (x[3] - x[0]).abs() < 1e-9
                && (x[2] - x[1]).abs() < 1e-9,
            "nested items indent and the outer level returns: {x:?}"
        );
    }

    #[test]
    fn a_centred_item_centres_its_text_inside_the_remaining_column() {
        let fonts = fonts();
        let left = fonts
            .node_layout(
                &node("ab", serde_json::json!({"list":"bullet","wrap":true}), 400.),
                Some(400.),
            )
            .unwrap();
        let centre = fonts
            .node_layout(
                &node(
                    "ab",
                    serde_json::json!({"list":"bullet","wrap":true,"align":"center"}),
                    400.,
                ),
                Some(400.),
            )
            .unwrap();
        let indent = left.glyphs[0].x;
        assert!(indent > 0.);
        let first = centre.glyphs[0].x;
        let last = centre
            .glyphs
            .iter()
            .map(|g| g.x + g.advance)
            .fold(0., f64::max);
        assert!(
            ((first + last) / 2. - (indent + 400.) / 2.).abs() < 1e-9,
            "centred after the gutter"
        );
    }

    fn ink(path: &Path) -> Vec<Point> {
        path.commands
            .iter()
            .flat_map(|command| match command {
                crate::path::Command::Move(p) | crate::path::Command::Line(p) => vec![*p],
                crate::path::Command::Quad(a, b) => vec![*a, *b],
                crate::path::Command::Cubic(a, b, c) => vec![*a, *b, *c],
                _ => vec![],
            })
            .collect()
    }

    #[test]
    fn a_marker_of_several_glyphs_is_painted_in_sequence() {
        let fonts = fonts();
        let text = (1..=10)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        let layout = fonts
            .node_layout(
                &node(&text, serde_json::json!({"list":"ordered"}), 400.),
                None,
            )
            .unwrap();
        let marker = layout.list_markers.last().unwrap();
        assert_eq!(marker.text, "10.");
        let period = fonts
            .node_layout(&node(".", serde_json::json!({}), 400.), None)
            .unwrap()
            .glyphs
            .remove(0);
        let line = layout.lines.last().unwrap();
        let text_x = layout
            .glyphs
            .iter()
            .find(|g| g.cluster >= line.start)
            .unwrap()
            .x;
        // The gap after a marker is half an em and the period ends the marker.
        let period_start = text_x - 10. - period.advance;
        let painted: Vec<f64> = ink(&layout.path)
            .into_iter()
            .filter(|p| {
                p.x >= period_start
                    && p.x < text_x - 10.
                    && p.y <= marker.y
                    && p.y > marker.y - period.size / 2.
            })
            .map(|p| p.x)
            .collect();
        assert!(
            !painted.is_empty(),
            "the period is painted after the digits"
        );
        assert!(
            painted.iter().all(|x| *x < period_start + period.advance),
            "the period keeps its advance: {painted:?}"
        );
    }

    #[test]
    fn an_empty_item_keeps_its_number_on_the_baseline_of_its_line() {
        let fonts = fonts();
        let listed = |text: &str| {
            fonts
                .node_layout(
                    &node(text, serde_json::json!({"list":"ordered"}), 400.),
                    None,
                )
                .unwrap()
        };
        let full = listed("a\nb\nc");
        assert_eq!(
            full.list_markers
                .iter()
                .map(|m| m.text.as_str())
                .collect::<Vec<_>>(),
            ["1.", "2.", "3."]
        );
        let expected: Vec<f64> = full.list_markers.iter().map(|m| m.y).collect();
        for text in ["\nb\nc", "a\n\nc", "a\nb\n"] {
            let layout = listed(text);
            assert_eq!(layout.list_markers.len(), 3, "{text:?}");
            assert_eq!(layout.lines.len(), 3, "{text:?}");
            let y: Vec<f64> = layout.list_markers.iter().map(|m| m.y).collect();
            assert!(
                y.iter().zip(&expected).all(|(a, b)| (a - b).abs() < 1e-9),
                "{text:?}: {y:?} vs {expected:?}"
            );
        }
    }

    #[test]
    fn a_marker_takes_the_style_of_its_own_paragraph() {
        let fonts = fonts();
        let mut n = node("ab\ncd", serde_json::json!({"list":"bullet"}), 400.);
        n.text_runs = vec![TextRun {
            start: 3,
            end: 5,
            color: Some("#ff0000".into()),
            ..TextRun::default()
        }]
        .into();
        let layout = fonts.node_layout(&n, None).unwrap();
        let last = layout.spans.last().unwrap();
        assert_eq!(last.color.as_deref(), Some("#ff0000"));
        assert!(
            !last.outline.commands.is_empty(),
            "the red span carries the marker of the second item"
        );
    }

    #[test]
    fn vertical_text_on_a_path_or_right_to_left_keeps_its_layout_without_markers() {
        let fonts = fonts();
        let vertical = fonts
            .node_layout(
                &node(
                    "ab\ncd",
                    serde_json::json!({"list":"bullet","writingMode":"vertical"}),
                    400.,
                ),
                None,
            )
            .unwrap();
        assert!(vertical.list_markers.is_empty());
        let rtl = fonts
            .node_layout(
                &node(
                    "ab\ncd",
                    serde_json::json!({"list":"bullet","direction":"rtl"}),
                    400.,
                ),
                Some(400.),
            )
            .unwrap();
        assert_eq!(rtl.list_markers.len(), 2);
        assert!(
            rtl.list_markers.iter().all(|m| m.x
                > rtl
                    .glyphs
                    .iter()
                    .map(|g| g.x + g.advance)
                    .fold(0., f64::max)),
            "RTL list markers sit in the right gutter after the RTL text"
        );
    }

    #[test]
    fn small_caps_fall_back_to_synthetic_uppercase_when_the_face_has_no_smcp() {
        let fonts = fonts();
        let plain = fonts
            .node_layout(&node("small", serde_json::json!({}), 400.), None)
            .unwrap();
        let upper = fonts
            .node_layout(&node("SMALL", serde_json::json!({}), 400.), None)
            .unwrap();
        let small = fonts
            .node_layout(
                &node("small", serde_json::json!({"textCase":"smallCaps"}), 400.),
                None,
            )
            .unwrap();
        let face = fonts.face("default", 400.).unwrap();
        let face = face.borrow_face();
        assert_eq!(plain.glyphs[0].id, face.glyph_index('s').unwrap().0);
        assert_eq!(small.glyphs[0].id, face.glyph_index('S').unwrap().0);
        // Synthetic small caps scale uppercase advances (not lowercase advances).
        assert!((small.glyphs[0].advance / upper.glyphs[0].advance - 0.8).abs() < 1e-6);
        assert!((small.width / upper.width - 0.8).abs() < 1e-6);
        // The authored lowercase string and line box stay untouched.
        assert_eq!(small.lines.len(), plain.lines.len());
        assert_eq!(small.lines[0].height, plain.lines[0].height);
    }

    #[test]
    fn ending_truncation_cuts_a_single_overlong_unbreakable_line() {
        let fonts = fonts();
        let text = "A".repeat(60);
        let mut node = node(
            &text,
            serde_json::json!({
                "wrap": false, "truncation": "ending", "maxLines": 1, "fontId": "default", "lineHeight": 1.25
            }),
            80.,
        );
        node.height = 24.;
        let mut over = node.clone();
        let over_style = over.text_style.as_mut().unwrap();
        over_style.truncation.clear();
        over_style.max_lines = None;
        let plain = fonts.node_layout(&over, Some(80.)).unwrap();
        assert_eq!(
            plain.lines.len(),
            1,
            "an unbreakable word stays on one line"
        );
        assert!(
            plain.lines[0].width > 80.,
            "fixture overflows: {}",
            plain.lines[0].width
        );
        let layout = fonts.node_layout(&node, Some(80.)).unwrap();
        assert_eq!(layout.lines.len(), 1);
        assert!(
            layout.lines[0].width <= 82.,
            "kept width {}",
            layout.lines[0].width
        );
        assert!(layout.lines[0].end < text.encode_utf16().count());
        let ellipsis = fonts
            .face("default", 400.)
            .unwrap()
            .borrow_face()
            .glyph_index('…')
            .unwrap();
        assert_eq!(layout.glyphs.last().unwrap().id, ellipsis.0);
    }
}

#[cfg(test)]
mod fig_text_flow_tests {
    use super::super::*;

    fn fonts() -> Fonts {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        fonts
    }

    fn sample(text: &str, style: serde_json::Value, width: f64, height: f64) -> Node {
        serde_json::from_value(serde_json::json!({
            "id": "t", "kind": "text", "text": text, "fontSize": 12.0,
            "width": width, "height": height, "textStyle": style,
            "fills": [{"kind": "solid", "color": "#111111"}]
        }))
        .unwrap()
    }

    #[test]
    fn pretty_uses_shaped_advances_to_avoid_an_orphan_without_adding_lines() {
        let fonts = fonts();
        let text = "Alpha delta gamma theta sigma omega alpha delta gamma theta end.";
        let auto = sample(
            text,
            serde_json::json!({"wrap":true,"fontId":"default"}),
            80.,
            120.,
        );
        let mut pretty = auto.clone();
        pretty.text_style.as_mut().unwrap().wrap_style = "pretty".into();
        let mut improved = false;
        for width in (60..110).step_by(4) {
            let width = f64::from(width);
            let original = fonts.node_layout(&auto, Some(width)).unwrap();
            let adjusted = fonts.node_layout(&pretty, Some(width)).unwrap();
            assert_eq!(adjusted.lines.len(), original.lines.len());
            let last = original.lines.last().unwrap();
            let final_line = adjusted.lines.last().unwrap();
            if text[last.start..last.end].split_whitespace().count() == 1
                && text[final_line.start..final_line.end]
                    .split_whitespace()
                    .count()
                    >= 2
            {
                assert!(final_line.width <= width + 1e-5);
                assert_eq!(final_line.end, text.len());
                improved = true;
            }
        }
        assert!(improved);
    }

    #[test]
    fn balance_keeps_the_line_count_and_evens_the_issue_phrase() {
        let fonts = fonts();
        let text = "Alpha Delta Gamma Theta Sigma Omega";
        let auto = sample(
            text,
            serde_json::json!({
                "wrap": true, "fontId": "default", "lineHeight": 1.25,
                "lineBoxBaseline": "figma-pixel-leading"
            }),
            155.,
            30.,
        );
        let mut balance = auto.clone();
        balance.text_style.as_mut().unwrap().wrap_style = "balance".into();
        let auto_layout = fonts.node_layout(&auto, Some(155.)).unwrap();
        let balance_layout = fonts.node_layout(&balance, Some(155.)).unwrap();
        assert_eq!(
            auto_layout.lines.len(),
            2,
            "auto widths {:?}",
            auto_layout
                .lines
                .iter()
                .map(|line| line.width)
                .collect::<Vec<_>>()
        );
        assert_eq!(
            balance_layout.lines.len(),
            2,
            "balance widths {:?}",
            balance_layout
                .lines
                .iter()
                .map(|line| line.width)
                .collect::<Vec<_>>()
        );
        let spread = |layout: &TextLayout| (layout.lines[0].width - layout.lines[1].width).abs();
        let auto_widths: Vec<_> = auto_layout.lines.iter().map(|line| line.width).collect();
        let balance_widths: Vec<_> = balance_layout.lines.iter().map(|line| line.width).collect();
        assert!(
            spread(&balance_layout) < spread(&auto_layout),
            "auto {auto_widths:?} balance {balance_widths:?}"
        );
        assert!(balance_layout.lines[0].width < auto_layout.lines[0].width);
        assert_eq!(
            balance_layout.lines.last().unwrap().end,
            text.encode_utf16().count()
        );
        assert!((balance_layout.height - auto_layout.height).abs() < 1e-6);
        // Hug height follows the balanced line count: the same two lines stay
        // one box, and the breaks themselves are what changed.
        let hugged = fonts.node_measure(&balance, Some(155.)).unwrap();
        assert_eq!(hugged.lines.len(), 2);
        assert!((hugged.height - balance_layout.height).abs() < 1e-6);
    }

    #[test]
    fn ending_truncation_draws_an_ellipsis_and_keeps_the_second_line_out() {
        let fonts = fonts();
        let text = "Parity text Esc QA";
        let node = sample(
            text,
            serde_json::json!({
                "wrap": true, "truncation": "ending", "fontId": "default", "lineHeight": 1.25,
                "lineBoxBaseline": "figma-pixel-leading"
            }),
            55.,
            15.,
        );
        let layout = fonts.node_layout(&node, Some(55.)).unwrap();
        let plain = fonts.node_measure(&node, Some(55.)).unwrap();
        assert!(
            plain.lines.len() > 1,
            "untruncated lines {}",
            plain.lines.len()
        );
        assert_eq!(layout.lines.len(), 1);
        // Fill past the greedy word break, then stop before the string ends.
        assert!(
            layout.lines[0].end > plain.lines[0].end,
            "truncated {} greedy {}",
            layout.lines[0].end,
            plain.lines[0].end
        );
        assert!(layout.lines[0].end < text.encode_utf16().count());
        assert!(layout.lines[0].width <= 55. + 2.);
        assert!(layout.lines[0].end < text.encode_utf16().count());
        let ellipsis = fonts
            .face("default", 400.)
            .unwrap()
            .borrow_face()
            .glyph_index('…')
            .unwrap();
        assert_eq!(layout.glyphs.last().unwrap().id, ellipsis.0);
        assert!(
            layout
                .glyphs
                .iter()
                .all(|glyph| (glyph.y - layout.glyphs[0].y).abs() < 1e-6)
        );
        assert_eq!(node.text, text);

        let mut open = node.clone();
        open.text_style.as_mut().unwrap().truncation.clear();
        let restored = fonts.node_layout(&open, Some(55.)).unwrap();
        assert!(restored.lines.len() > 1);
        assert_ne!(restored.glyphs.last().unwrap().id, ellipsis.0);

        let mut wide = node.clone();
        wide.width = 400.;
        wide.height = 40.;
        let wide_layout = fonts.node_layout(&wide, Some(400.)).unwrap();
        assert_eq!(wide_layout.lines.len(), 1);
        assert_eq!(wide_layout.lines[0].end, text.encode_utf16().count());
        assert_ne!(wide_layout.glyphs.last().unwrap().id, ellipsis.0);

        let short = sample(
            "Hi",
            serde_json::json!({
                "wrap": true, "truncation": "ending", "fontId": "default", "lineHeight": 1.25
            }),
            200.,
            5.,
        );
        let short_layout = fonts.node_layout(&short, Some(200.)).unwrap();
        assert_eq!(short_layout.lines.len(), 1);
        assert_ne!(short_layout.glyphs.last().unwrap().id, ellipsis.0);
    }

    fn platform_fallback_document(text: &str) -> String {
        serde_json::json!({
            "schemaVersion": 16, "id": "platform-fallbacks", "name": "platform fallbacks",
            "pages": [{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
            "nodes": {"t": {
                "id":"t","kind":"text","text":text,"fontSize":36,
                "width":140,"height":64,"transform":[1,0,0,1,8,4],
                "textStyle":{"fontId":"default"},
                "fills":[{"kind":"solid","color":"#111111"}]
            }},
            "fonts": {}
        })
        .to_string()
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn host_platform_fallbacks_cover_missing_glyphs_without_overriding_primary() {
        let abeezee = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
        ))
        .unwrap();
        let noto = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let dir = std::env::temp_dir().join(format!(
            "futureox-platform-fallback-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fallback-cjk.ttf"), &noto).unwrap();
        let mut engine = crate::Engine::new();
        engine.load_font(&abeezee).unwrap();
        engine
            .load_document(&platform_fallback_document("你"))
            .unwrap();
        let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
        let before = engine.fonts.node_measure(node, None).unwrap();
        assert!(before.glyphs.iter().all(|glyph| glyph.font_id == "default"));

        let spec = serde_json::json!({
            "dirs": [dir],
            "families": ["Noto Sans SC"]
        })
        .to_string();
        assert_eq!(engine.fonts.install_platform_fallbacks_json(&spec), 1);

        let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
        let after = engine.fonts.node_measure(node, None).unwrap();
        assert!(
            after
                .glyphs
                .iter()
                .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
        );

        engine
            .load_document(&platform_fallback_document("A"))
            .unwrap();
        let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
        let latin = engine.fonts.node_measure(node, None).unwrap();
        assert!(latin.glyphs.iter().all(|glyph| glyph.font_id == "default"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires the real Windows font directory"]
    fn windows_system_fallback_chain_resolves_regular_faces() {
        let dirs = vec![std::path::PathBuf::from(r"C:\Windows\Fonts")];
        let families = [
            "Microsoft YaHei UI",
            "Microsoft JhengHei UI",
            "Yu Gothic UI",
            "Malgun Gothic",
            "Segoe UI Symbol",
            "Segoe UI Emoji",
            "Segoe UI",
        ];
        let spec = serde_json::json!({ "dirs": dirs, "families": families }).to_string();
        let mut fonts = Fonts::new();
        let installed = fonts.install_platform_fallbacks_json(&spec);
        for family in families {
            eprintln!(
                "{family}: {}",
                if fonts.local_face_id(family).is_some() {
                    "installed"
                } else {
                    "missing"
                }
            );
        }
        assert!(
            installed >= 5,
            "installed only {installed} platform fallbacks"
        );
    }

    #[cfg(windows)]
    #[test]
    fn platform_fallback_declared_order_keeps_later_families_and_skips_bold_only_faces() {
        let abeezee = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
        ))
        .unwrap();
        let bold = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/barlow/Barlow-Bold.ttf"
        ))
        .unwrap();
        let noto = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let dir = std::env::temp_dir().join(format!(
            "futureox-platform-order-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("zbold.ttf"), &bold).unwrap();
        std::fs::write(dir.join("noto.ttf"), &noto).unwrap();
        std::fs::write(dir.join("abeezee.ttf"), &abeezee).unwrap();
        let spec = serde_json::json!({
            "dirs": [dir],
            "families": ["Barlow", "Noto Sans SC", "ABeeZee"]
        })
        .to_string();
        let mut fonts = Fonts::new();
        let installed = fonts.install_platform_fallbacks_json(&spec);
        assert_eq!(
            installed, 2,
            "a bold-only family must not consume a slot or register a fallback key"
        );
        assert!(
            fonts.local_face_id("Barlow").is_none(),
            "a bold sibling must not represent the family for regular text"
        );
        assert!(fonts.local_face_id("Noto Sans SC").is_some());
        assert!(fonts.local_face_id("ABeeZee").is_some());
        let _ = std::fs::remove_dir_all(dir);
    }

    fn platform_face_entry(
        family: &str,
        bytes: &[u8],
        platform_fallback: bool,
    ) -> serde_json::Value {
        let mut entry = serde_json::Map::new();
        entry.insert("family".into(), serde_json::json!(family));
        entry.insert(
            "data".into(),
            serde_json::json!(base64::engine::general_purpose::STANDARD.encode(bytes)),
        );
        entry.insert("index".into(), serde_json::json!(0));
        if platform_fallback {
            entry.insert("platformFallback".into(), serde_json::json!(true));
        }
        serde_json::Value::Object(entry)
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
    fn fallback_test_fonts() -> (Vec<u8>, Vec<u8>) {
        let abeezee = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
        ))
        .unwrap();
        let noto = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        (abeezee, noto)
    }

    /// The WASM renderer receives host fallback faces through
    /// `install_local_fonts`. This is the lane the default canvas uses, so the
    /// payload path must reproduce the native fallback chain and keep its
    /// faces when a later document payload replaces document-scoped faces.
    #[test]
    fn wasm_platform_payload_repairs_uncovered_glyphs_and_survives_document_payloads() {
        let (abeezee, noto) = fallback_test_fonts();
        let payload =
            serde_json::Value::Array(vec![platform_face_entry("Noto Sans SC", &noto, true)])
                .to_string();
        let mut wasm = crate::Engine::new();
        wasm.load_font(&abeezee).unwrap();
        wasm.load_document(&platform_fallback_document("你"))
            .unwrap();
        let (before_rgba, before_png) = render_pair(&mut wasm);
        let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
        assert!(
            wasm.fonts
                .node_measure(node, None)
                .unwrap()
                .glyphs
                .iter()
                .all(|glyph| glyph.font_id == "default")
        );

        // `Engine::install_local_fonts` is the WASM binding entry point; it also
        // invalidates resolved layout so the next frame uses the host face.
        assert_eq!(wasm.install_local_fonts(&payload).unwrap(), 1);
        let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
        let after = wasm.fonts.node_measure(node, None).unwrap();
        assert!(
            after
                .glyphs
                .iter()
                .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX)),
            "WASM payload faces did not join the fallback chain: {:?}",
            after
                .glyphs
                .iter()
                .map(|glyph| &glyph.font_id)
                .collect::<Vec<_>>()
        );
        let (host_rgba, host_png) = render_pair(&mut wasm);
        let diff = strong_differences(&before_rgba, &host_rgba);
        assert!(diff > 20, "platform fallback did not change pixels: {diff}");
        assert_ne!(before_png, host_png);

        // The transfer report is what the host installs in every lane.
        let report = wasm.fonts.host_platform_font_payload_json();
        assert_eq!((report.faces, report.dropped), (1, 0));
        assert!(report.bytes >= noto.len());
        assert!(report.json.contains("\"platformFallback\":true"));
        let mut second_lane = crate::Engine::new();
        second_lane.load_font(&abeezee).unwrap();
        second_lane
            .load_document(&platform_fallback_document("你"))
            .unwrap();
        assert_eq!(second_lane.install_local_fonts(&report.json).unwrap(), 1);
        let (lane_rgba, lane_png) = render_pair(&mut second_lane);
        assert_eq!(
            lane_rgba, host_rgba,
            "WASM payload lane differed from the host lane"
        );
        assert_eq!(lane_png, host_png);

        // A new document payload replaces document faces only.
        assert_eq!(wasm.install_local_fonts("[]").unwrap(), 1);
        let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
        assert!(
            wasm.fonts
                .node_measure(node, None)
                .unwrap()
                .glyphs
                .iter()
                .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX))
        );
        wasm.load_document(&platform_fallback_document("A"))
            .unwrap();
        let node = wasm.doc.as_ref().unwrap().nodes.get("t").unwrap();
        assert!(
            wasm.fonts
                .node_measure(node, None)
                .unwrap()
                .glyphs
                .iter()
                .all(|glyph| glyph.font_id == "default")
        );
    }

    #[test]
    fn platform_payload_reports_faces_the_transfer_budget_cannot_carry() {
        let (abeezee, noto) = fallback_test_fonts();
        let payload = serde_json::Value::Array(vec![
            platform_face_entry("ABeeZee", &abeezee, true),
            platform_face_entry("Noto Sans SC", &noto, true),
        ])
        .to_string();
        let mut fonts = Fonts::new();
        fonts.load(&abeezee).unwrap();
        assert_eq!(fonts.install_local_fonts_json(&payload).unwrap(), 2);
        let full = fonts.host_platform_font_payload_json();
        assert_eq!((full.faces, full.dropped), (2, 0));
        assert_eq!(full.bytes, abeezee.len() + noto.len());

        // One byte short of both faces: the tail is dropped and counted, never
        // truncated silently, and host priority order is preserved.
        let limit = abeezee.len() + noto.len() - 1;
        let tight = fonts.host_platform_font_payload_json_within(limit);
        assert_eq!((tight.faces, tight.dropped), (1, 1));
        assert!(tight.bytes <= limit);
        let entries: serde_json::Value = serde_json::from_str(&tight.json).unwrap();
        assert_eq!(entries.as_array().unwrap().len(), 1);
        assert_eq!(entries[0]["family"], "ABeeZee");
    }

    #[test]
    fn rejected_document_faces_preserve_the_installed_face_set() {
        let (abeezee, _) = fallback_test_fonts();
        let entry = |variant: usize, fallback: bool| {
            let mut bytes = abeezee.clone();
            bytes.extend_from_slice(&variant.to_le_bytes());
            platform_face_entry(&format!("ABeeZee {variant}"), &bytes, fallback)
        };
        let mut fonts = Fonts::new();
        fonts.load(&abeezee).unwrap();
        // Platform fallbacks have their own face budget; document faces never
        // consume it and vice versa.
        let mut original: Vec<_> = (0..MAX_PLATFORM_FONTS - 1)
            .map(|variant| entry(variant, true))
            .collect();
        original.push(entry(MAX_PLATFORM_FONTS - 1, false));
        assert_eq!(
            fonts
                .install_local_fonts_json(&serde_json::Value::Array(original).to_string())
                .unwrap(),
            MAX_PLATFORM_FONTS,
        );
        // A full document payload rides on top of the retained platform set
        // without consuming its face slots.
        let document: Vec<_> = (0..MAX_HOST_FONTS)
            .map(|variant| entry(MAX_PLATFORM_FONTS + variant, false))
            .collect();
        assert_eq!(
            fonts
                .install_local_fonts_json(&serde_json::Value::Array(document).to_string())
                .unwrap(),
            MAX_PLATFORM_FONTS - 1 + MAX_HOST_FONTS,
        );
        let before = fonts.resources_stamp;
        // One document face beyond the document allowance rejects the whole
        // payload and restores the previous face set.
        let oversized: Vec<_> = (0..=MAX_HOST_FONTS)
            .map(|variant| entry(MAX_PLATFORM_FONTS + MAX_HOST_FONTS + variant, false))
            .collect();

        assert!(
            fonts
                .install_local_fonts_json(&serde_json::Value::Array(oversized).to_string())
                .is_err()
        );
        assert_eq!(fonts.resources_stamp, before);
        assert_eq!(
            fonts.local.faces.len(),
            MAX_PLATFORM_FONTS - 1 + MAX_HOST_FONTS
        );
        assert_eq!(fonts.local.platform_fallbacks.len(), MAX_PLATFORM_FONTS - 1);
    }

    fn weighted_text_document(weight: f64) -> String {
        serde_json::json!({
            "schemaVersion": 16, "id": "weight-fallbacks", "name": "weight fallbacks",
            "pages": [{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
            "nodes": {"t": {
                "id":"t","kind":"text","text":"Ж","fontSize":36,
                "width":140,"height":64,"transform":[1,0,0,1,8,4],
                "textStyle":{"fontId":"default","weight":weight},
                "fills":[{"kind":"solid","color":"#111111"}]
            }},
            "fonts": {}
        })
        .to_string()
    }

    /// Lato ships a static Regular (400) and Bold (700) face; ABeeZee covers
    /// neither Cyrillic, so the cluster must resolve through the platform
    /// family. The face nearest the requested weight supplies the glyphs.
    #[test]
    fn platform_family_uses_the_face_nearest_the_requested_weight() {
        let (regular, bold) = bold_fallback_fonts();
        let regular_id = host_font_id(Sha256::digest(&regular).into(), 0);
        let bold_id = host_font_id(Sha256::digest(&bold).into(), 0);
        assert_ne!(regular_id, bold_id);
        let payload = serde_json::Value::Array(vec![
            platform_face_entry("Lato", &regular, true),
            platform_face_entry("Lato", &bold, true),
        ])
        .to_string();
        let ids = |weight: f64| {
            let mut engine = crate::Engine::new();
            engine.load_font(&fallback_test_fonts().0).unwrap();
            engine
                .load_document(&weighted_text_document(weight))
                .unwrap();
            assert_eq!(engine.install_local_fonts(&payload).unwrap(), 2);
            let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
            let layout = engine.fonts.node_measure(node, None).unwrap();
            layout
                .glyphs
                .iter()
                .map(|glyph| glyph.font_id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(400.), vec![regular_id.clone()]);
        assert_eq!(ids(700.), vec![bold_id.clone()]);
        // Halfway weights lean to the closer face; 500 sees both at 100 away
        // and keeps the first (Regular) face.
        assert_eq!(ids(500.), vec![regular_id.clone()]);
        assert_eq!(ids(600.), vec![bold_id.clone()]);
    }

    /// Host family order is shaping priority: the first family that covers the
    /// cluster wins, whether it was installed first or last in the payload.
    #[test]
    fn platform_family_order_follows_the_payload() {
        let (abeezee, noto) = fallback_test_fonts();
        let (lato, _) = bold_fallback_fonts();
        let lato_id = host_font_id(Sha256::digest(&lato).into(), 0);
        let noto_id = host_font_id(Sha256::digest(&noto).into(), 0);
        let chain = |entries: Vec<serde_json::Value>| {
            let mut engine = crate::Engine::new();
            engine.load_font(&abeezee).unwrap();
            engine.load_document(&weighted_text_document(400.)).unwrap();
            assert_eq!(
                engine
                    .install_local_fonts(&serde_json::Value::Array(entries).to_string())
                    .unwrap(),
                2
            );
            let node = engine.doc.as_ref().unwrap().nodes.get("t").unwrap();
            engine
                .fonts
                .node_measure(node, None)
                .unwrap()
                .glyphs
                .iter()
                .map(|glyph| glyph.font_id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            chain(vec![
                platform_face_entry("Lato", &lato, true),
                platform_face_entry("Noto Sans SC", &noto, true),
            ]),
            vec![lato_id],
        );
        assert_eq!(
            chain(vec![
                platform_face_entry("Noto Sans SC", &noto, true),
                platform_face_entry("Lato", &lato, true),
            ]),
            vec![noto_id],
        );
    }

    #[test]
    fn source_choice_slots_prefer_rank_then_nearest_weight() {
        use std::path::PathBuf;
        let choice = |rank: u8, italic: bool, weight: u16, path: &str| SourceFaceChoice {
            rank,
            italic,
            weight,
            path: PathBuf::from(path),
            index: 0,
            keys: BTreeSet::new(),
        };
        // Rank always wins over weight.
        let regular_rank2 = choice(2, false, 400, "regular.ttf");
        let bold_rank3 = choice(3, false, 700, "bold.ttf");
        assert!(!source_choice_preferred(
            true,
            700,
            &bold_rank3,
            &regular_rank2
        ));
        // Same rank: upright beats italic, then the nearest target weight.
        let bold = choice(3, false, 700, "bold.ttf");
        let bold_italic = choice(3, true, 700, "bold-italic.ttf");
        let light = choice(3, false, 300, "light.ttf");
        assert!(source_choice_preferred(true, 700, &bold, &bold_italic));
        assert!(source_choice_preferred(true, 700, &bold, &light));
        assert!(!source_choice_preferred(true, 700, &light, &bold));
        // Document source faces keep the historical rank-then-path order.
        let left = choice(2, true, 700, "a.ttf");
        let right = choice(2, false, 300, "b.ttf");
        assert!(source_choice_preferred(false, 400, &left, &right));
        assert!(!source_choice_preferred(false, 400, &right, &left));
    }

    /// Platform faces arrive as a complete face set; the transfer payload must
    /// carry both weight classes and install them under one family.
    #[test]
    fn platform_payload_keeps_regular_and_bold_in_one_family() {
        let (regular, bold) = bold_fallback_fonts();
        let payload = serde_json::Value::Array(vec![
            platform_face_entry("Lato", &regular, true),
            platform_face_entry("Lato", &bold, true),
        ])
        .to_string();
        let mut fonts = Fonts::new();
        fonts.load(&fallback_test_fonts().0).unwrap();
        assert_eq!(fonts.install_local_fonts_json(&payload).unwrap(), 2);
        assert_eq!(fonts.local.platform_families.len(), 1);
        let family = &fonts.local.platform_families[0];
        let weights: Vec<u16> = family.faces.iter().map(|(weight, _)| *weight).collect();
        assert_eq!(weights, vec![400, 700]);
        // A later document payload keeps both faces and the grouping.
        assert_eq!(fonts.install_local_fonts_json("[]").unwrap(), 2);
        assert_eq!(fonts.local.platform_fallbacks.len(), 2);
        assert_eq!(fonts.local.platform_families.len(), 1);
    }

    /// A TTC carries Regular and Bold in one file. The transfer payload must
    /// carry the bytes once and share the sibling by digest, and both lanes
    /// must end up sharing one resident allocation.
    #[test]
    fn platform_payload_carries_sibling_collection_faces_once() {
        let (lato, _) = bold_fallback_fonts();
        let ttc = super::persistent_font_cache_tests::collection(lato);
        let digest: [u8; 32] = Sha256::digest(&ttc).into();
        let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        let id0 = host_font_id(digest, 0);
        let id1 = host_font_id(digest, 1);
        let full = |index: u32| {
            serde_json::json!({
                "family": "Lato",
                "data": base64::engine::general_purpose::STANDARD.encode(&ttc),
                "index": index,
                "platformFallback": true,
            })
        };
        let mut fonts = Fonts::new();
        fonts.load(&fallback_test_fonts().0).unwrap();
        assert_eq!(
            fonts
                .install_local_fonts_json(
                    &serde_json::Value::Array(vec![full(0), full(1)]).to_string()
                )
                .unwrap(),
            2
        );
        assert!(Arc::ptr_eq(
            &fonts.local.faces[&id0].bytes,
            &fonts.local.faces[&id1].bytes
        ));

        let report = fonts.host_platform_font_payload_json();
        assert_eq!((report.faces, report.dropped), (2, 0));
        assert_eq!(
            report.bytes,
            ttc.len(),
            "sibling faces must be charged once"
        );
        let entries: serde_json::Value = serde_json::from_str(&report.json).unwrap();
        let entries = entries.as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[0].get("data").is_some());
        assert!(entries[1].get("data").is_none());
        assert_eq!(entries[1]["shareDigest"], serde_json::json!(hex));

        let mut wasm = Fonts::new();
        wasm.load(&fallback_test_fonts().0).unwrap();
        assert_eq!(wasm.install_local_fonts_json(&report.json).unwrap(), 2);
        assert_eq!(
            wasm.local.platform_fallbacks,
            vec![id0.clone(), id1.clone()]
        );
        assert!(Arc::ptr_eq(
            &wasm.local.faces[&id0].bytes,
            &wasm.local.faces[&id1].bytes
        ));

        // A dangling shared reference fails closed and keeps the face set.
        let before = wasm.resources_stamp;
        let dangling = serde_json::json!([{
            "family": "Lato", "index": 0, "platformFallback": true,
            "shareDigest": "0".repeat(64)
        }])
        .to_string();
        assert!(wasm.install_local_fonts_json(&dangling).is_err());
        assert_eq!(wasm.resources_stamp, before);
        assert_eq!(wasm.local.faces.len(), 2);
    }

    #[test]
    fn cluster_admission_requires_a_paintable_glyph() {
        let noto = Arc::new(fallback_test_fonts().1);
        let face = futureox_design_text::ShapingFace::parse(noto, 0, &[]).unwrap();
        assert!(Fonts::face_covers_char(&face, '你'));
        assert!(Fonts::face_covers_char(&face, ' '));
        assert!(Fonts::face_covers_char(&face, '\u{200d}'));
        assert!(Fonts::face_covers_char(&face, '\n'));
        assert!(!Fonts::face_covers_char(&face, '\u{e000}'));
    }

    fn bold_fallback_fonts() -> (Vec<u8>, Vec<u8>) {
        let root = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/lato"
        );
        let regular = std::fs::read(format!("{root}/Lato-Regular.ttf")).unwrap();
        let bold = std::fs::read(format!("{root}/Lato-Bold.ttf")).unwrap();
        (regular, bold)
    }

    /// Native and WASM fallback frames must agree once the host has resolved
    /// its platform faces from trusted directories.
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn wasm_platform_payload_reproduces_native_platform_fallback_frames() {
        let (abeezee, noto) = fallback_test_fonts();
        let dir = std::env::temp_dir().join(format!(
            "futureox-wasm-platform-fallback-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fallback-cjk.ttf"), &noto).unwrap();
        let spec = serde_json::json!({
            "dirs": [dir],
            "families": ["Noto Sans SC"]
        })
        .to_string();

        let mut native = crate::Engine::new();
        native.load_font(&abeezee).unwrap();
        native
            .load_document(&platform_fallback_document("你"))
            .unwrap();
        assert_eq!(native.fonts.install_platform_fallbacks_json(&spec), 1);
        let report = native.fonts.host_platform_font_payload_json();
        assert_eq!((report.faces, report.dropped), (1, 0));
        let (native_rgba, native_png) = render_pair(&mut native);

        let mut wasm = crate::Engine::new();
        wasm.load_font(&abeezee).unwrap();
        wasm.load_document(&platform_fallback_document("你"))
            .unwrap();
        assert_eq!(wasm.install_local_fonts(&report.json).unwrap(), 1);
        let (wasm_rgba, wasm_png) = render_pair(&mut wasm);
        assert_eq!(
            wasm_rgba, native_rgba,
            "WASM platform payload RGBA differed from native"
        );
        assert_eq!(
            wasm_png, native_png,
            "WASM platform payload PNG differed from native"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod wave_b1_regressions {
    use super::super::*;

    fn load_bundled(rel: &str) -> Fonts {
        let mut fonts = Fonts::new();
        let full = format!(
            "{}/../../../frontend/design-client/public/fonts/{rel}",
            env!("CARGO_MANIFEST_DIR")
        );
        fonts.load(&std::fs::read(&full).expect(&full)).unwrap();
        fonts
    }

    fn make_text(text: &str, font_size: f64, width: f64, height: f64, style: TextStyle) -> Node {
        let mut node: Node = serde_json::from_value(serde_json::json!({
            "id": "t",
            "kind": "text",
            "name": "t",
            "text": text,
            "fontSize": font_size,
            "width": width,
            "height": height
        }))
        .unwrap();
        node.text_style = Some(Box::new(style));
        node
    }

    fn ink_x_bounds(path: &crate::path::Path) -> (f64, f64) {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut observe = |p: crate::math::Point| {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
        };
        for cmd in &path.commands {
            match *cmd {
                crate::path::Command::Move(p) | crate::path::Command::Line(p) => observe(p),
                crate::path::Command::Quad(a, b) => {
                    observe(a);
                    observe(b);
                }
                crate::path::Command::Cubic(a, b, c) => {
                    observe(a);
                    observe(b);
                    observe(c);
                }
                _ => {}
            }
        }
        (min_x, max_x)
    }

    #[test]
    fn issue_2654_synthetic_small_caps_uses_scaled_uppercase_advances_without_overlap() {
        let fonts = load_bundled("NotoSansSC.ttf");
        let sc_l = make_text(
            "l",
            100.,
            400.,
            150.,
            TextStyle {
                text_case: TextCase::SmallCaps,
                ..TextStyle::default()
            },
        );
        let layout_l = fonts.node_measure(&sc_l, None).unwrap();
        assert_eq!(layout_l.glyphs.len(), 1);
        let glyph_l = &layout_l.glyphs[0];
        let (_min_x, max_x) = ink_x_bounds(&fonts.node_path(&sc_l).unwrap());
        assert!(
            max_x <= glyph_l.advance + 1.5,
            "synthetic small-caps 'l' ink right ({max_x:.2}) must not overflow advance ({:.2})",
            glyph_l.advance
        );
        assert!(
            glyph_l.advance > 35.0,
            "synthetic small-caps 'l' must use 0.8x uppercase 'L' advance, got {:.2}",
            glyph_l.advance
        );

        let sc_illicit = make_text(
            "illicit",
            100.,
            800.,
            150.,
            TextStyle {
                text_case: TextCase::SmallCaps,
                ..TextStyle::default()
            },
        );
        let upper_80 = make_text("ILLICIT", 80., 800., 150., TextStyle::default());
        let w_sc = fonts.node_measure(&sc_illicit, None).unwrap().width;
        let w_upper = fonts.node_measure(&upper_80, None).unwrap().width;
        assert!(
            (w_sc - w_upper).abs() < 2.5,
            "100px smallCaps 'illicit' width ({w_sc:.2}) should match 80px 'ILLICIT' ({w_upper:.2})"
        );
    }

    #[test]
    fn issue_2654_synthetic_small_caps_decomposes_ligatures_and_eszett() {
        for font_rel in ["lora/Lora-Variable.ttf", "dejavu/DejaVuSans.ttf"] {
            let fonts = load_bundled(font_rel);
            let sc = make_text(
                "difficult",
                48.,
                600.,
                100.,
                TextStyle {
                    text_case: TextCase::SmallCaps,
                    ..TextStyle::default()
                },
            );
            let upper = make_text("DIFFICULT", 38.4, 600., 100., TextStyle::default());
            let sc_layout = fonts.node_measure(&sc, None).unwrap();
            let up_layout = fonts.node_measure(&upper, None).unwrap();
            assert_eq!(
                sc_layout.glyphs.len(),
                9,
                "{font_rel}: 'difficult' small caps must decompose fi/ffi ligatures into 9 glyphs"
            );
            let sc_ids: Vec<u16> = sc_layout.glyphs.iter().map(|g| g.id).collect();
            let up_ids: Vec<u16> = up_layout.glyphs.iter().map(|g| g.id).collect();
            assert_eq!(
                sc_ids, up_ids,
                "{font_rel}: glyph IDs should match DIFFICULT"
            );
            assert!(
                sc_layout
                    .glyphs
                    .iter()
                    .all(|g| (g.width_scale - 0.8).abs() < 1e-6),
                "{font_rel}: all lowercase letters should scale to 0.8x"
            );
        }

        let dejavu = load_bundled("dejavu/DejaVuSans.ttf");
        let sz = make_text(
            "Straße",
            48.,
            600.,
            100.,
            TextStyle {
                text_case: TextCase::SmallCaps,
                ..TextStyle::default()
            },
        );
        let sz_layout = dejavu.node_measure(&sz, None).unwrap();
        assert_eq!(
            sz_layout.glyphs.len(),
            7,
            "'Straße' should expand 'ß' into two small-cap 'S' glyphs (7 glyphs total)"
        );
        assert_eq!(sz_layout.glyphs[0].cluster, 0);
        assert_eq!(sz_layout.glyphs[4].cluster, 4);
        assert_eq!(sz_layout.glyphs[5].cluster, 4);
        assert_eq!(sz_layout.glyphs[6].cluster, 5);
    }

    #[test]
    fn issue_2655_rtl_caret_and_hit_test_follow_visual_order_without_collapse() {
        let fonts = load_bundled("dejavu/DejaVuSans.ttf");
        let rtl = make_text(
            "שלום",
            20.,
            200.,
            40.,
            TextStyle {
                direction: "rtl".into(),
                align: "start".into(),
                ..TextStyle::default()
            },
        );
        let xs: Vec<f64> = (0..=4)
            .map(|o| fonts.caret_at(&rtl, o).unwrap().x)
            .collect();
        assert!(
            (xs[0] - 200.0).abs() < 1.0,
            "logical offset 0 must sit at visual right edge (~200), got {:.2}",
            xs[0]
        );
        for i in 0..4 {
            assert!(
                xs[i] > xs[i + 1] + 1.0,
                "RTL caret x must strictly decrease leftwards: {xs:?}"
            );
        }
        assert_eq!(fonts.hit_caret(&rtl, 199.0, 10.0).unwrap(), 0);
        assert_eq!(fonts.hit_caret(&rtl, xs[4] - 5.0, 10.0).unwrap(), 4);
        for o in 0..=4 {
            let c = fonts.caret_at(&rtl, o).unwrap();
            assert_eq!(
                fonts.hit_caret(&rtl, c.x, c.y + c.height * 0.5).unwrap(),
                o,
                "RTL caret offset {o} must round-trip through hit_caret"
            );
        }

        // Mixed bidi caret offsets remain valid and round-trippable without panic.
        let mixed = make_text(
            "abc שלום",
            20.,
            200.,
            40.,
            TextStyle {
                direction: "auto".into(),
                ..TextStyle::default()
            },
        );
        for o in 0..=mixed.text.encode_utf16().count() {
            let c = fonts.caret_at(&mixed, o).unwrap();
            assert!(c.x.is_finite() && c.x >= 0.0 && c.x <= 205.0);
        }
    }

    #[test]
    fn issue_2655_auto_direction_wrapped_rtl_keeps_rtl_across_all_lines() {
        let fonts = load_bundled("dejavu/DejaVuSans.ttf");
        let arabic = make_text(
            "مرحبا بكم في Figma العربية هنا",
            20.,
            140.,
            200.,
            TextStyle {
                wrap: true,
                direction: "auto".into(),
                align: "start".into(),
                ..TextStyle::default()
            },
        );
        let layout = fonts.node_measure(&arabic, Some(140.)).unwrap();
        assert!(
            layout.lines.len() >= 2,
            "expected wrapped lines, got {}",
            layout.lines.len()
        );
        for (idx, line) in layout.lines.iter().enumerate() {
            let line_glyphs: Vec<&Glyph> = layout
                .glyphs
                .iter()
                .filter(|g| g.cluster >= line.start && g.cluster < line.end)
                .collect();
            assert!(!line_glyphs.is_empty());
            let right_edge = line_glyphs
                .iter()
                .map(|g| g.x + g.advance)
                .fold(f64::NEG_INFINITY, f64::max);
            assert!(
                (right_edge - 140.0).abs() < 3.0,
                "wrapped auto-RTL line {idx} must stay right-aligned near 140, got right_edge={right_edge:.2}"
            );
        }
    }

    #[test]
    fn issue_2655_rtl_ending_truncation_keeps_logical_start_with_left_ellipsis() {
        let fonts = load_bundled("dejavu/DejaVuSans.ttf");
        let rtl = make_text(
            "مرحبا بكم في عالم التصميم الجميل",
            20.,
            160.,
            40.,
            TextStyle {
                wrap: true,
                direction: "rtl".into(),
                align: "start".into(),
                truncation: "ending".into(),
                max_lines: Some(1),
                ..TextStyle::default()
            },
        );
        let layout = fonts.node_measure(&rtl, Some(160.)).unwrap();
        assert_eq!(layout.lines.len(), 1);
        assert!(
            layout.glyphs.iter().any(|g| g.cluster == 0),
            "RTL ending truncation must preserve logical start (cluster 0)"
        );
        let max_kept_cluster = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster < rtl.text.encode_utf16().count())
            .map(|g| g.cluster)
            .max()
            .unwrap();
        assert!(
            max_kept_cluster < rtl.text.encode_utf16().count() - 5,
            "RTL ending truncation must drop logical tail, max_kept_cluster={max_kept_cluster}"
        );
        // The ellipsis sits visually to the LEFT of the kept RTL text.
        let ellipsis_cluster = layout.glyphs.iter().map(|g| g.cluster).max().unwrap();
        let ellipsis_max_x = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster == ellipsis_cluster)
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        let kept_min_x = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster < ellipsis_cluster)
            .map(|g| g.x)
            .fold(f64::INFINITY, f64::min);
        assert!(
            ellipsis_max_x <= kept_min_x + 1.0,
            "RTL ellipsis ({ellipsis_max_x:.2}) must sit on visual left of kept glyphs ({kept_min_x:.2})"
        );
    }

    #[test]
    fn issue_2655_rtl_first_line_indent_and_list_markers_stay_inside_box() {
        let fonts = load_bundled("dejavu/DejaVuSans.ttf");
        let indented = make_text(
            "שלום",
            20.,
            200.,
            40.,
            TextStyle {
                direction: "rtl".into(),
                align: "start".into(),
                paragraph_indent: 30.,
                ..TextStyle::default()
            },
        );
        let layout = fonts.node_measure(&indented, Some(200.)).unwrap();
        let max_x = layout
            .glyphs
            .iter()
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            max_x <= 170.5,
            "RTL paragraphIndent=30 in 200px box must indent inward to <=170, got {max_x:.2}"
        );

        let list = make_text(
            "שלום\nעולם",
            20.,
            200.,
            100.,
            TextStyle {
                direction: "rtl".into(),
                align: "start".into(),
                list: "bullet".into(),
                ..TextStyle::default()
            },
        );
        let list_layout = fonts.node_measure(&list, Some(200.)).unwrap();
        assert_eq!(
            list_layout.list_markers.len(),
            2,
            "RTL list must render markers for both items"
        );
        let line0_max_x = list_layout
            .glyphs
            .iter()
            .filter(|g| g.cluster < list_layout.lines[0].end)
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            list_layout.list_markers[0].x >= line0_max_x - 1.0,
            "RTL list marker ({:.2}) must sit in right gutter past text ({line0_max_x:.2})",
            list_layout.list_markers[0].x
        );
    }

    #[test]
    fn issue_2655_cjk_justify_and_hanging_trailing_spaces() {
        let noto = load_bundled("NotoSansSC.ttf");
        let cjk = make_text(
            "今天天气真不错我们一起去公园散步吧",
            20.,
            155.,
            200.,
            TextStyle {
                wrap: true,
                align: "justify".into(),
                ..TextStyle::default()
            },
        );
        let cjk_layout = noto.node_measure(&cjk, Some(155.)).unwrap();
        assert!(cjk_layout.lines.len() >= 2);
        let line0 = &cjk_layout.lines[0];
        let cjk_right = cjk_layout
            .glyphs
            .iter()
            .filter(|g| g.cluster >= line0.start && g.cluster < line0.end)
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            (cjk_right - 155.0).abs() < 2.0,
            "CJK justify line 0 must stretch to 155px, got {cjk_right:.2}"
        );

        let dejavu = load_bundled("dejavu/DejaVuSans.ttf");
        let latin_just = make_text(
            "one two three four five",
            18.,
            145.,
            200.,
            TextStyle {
                wrap: true,
                align: "justify".into(),
                ..TextStyle::default()
            },
        );
        let j_layout = dejavu.node_measure(&latin_just, Some(145.)).unwrap();
        let j0 = &j_layout.lines[0];
        let j_visible_right = j_layout
            .glyphs
            .iter()
            .filter(|g| {
                g.cluster >= j0.start
                    && g.cluster < j0.end
                    && latin_just.text.as_bytes().get(g.cluster) != Some(&b' ')
            })
            .map(|g| g.x + g.advance)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            (j_visible_right - 145.0).abs() < 1.0,
            "Latin justify visible last glyph must hit 145.0 despite trailing space, got {j_visible_right:.2}"
        );

        let center = make_text(
            "Hello World",
            20.,
            85.,
            120.,
            TextStyle {
                wrap: true,
                align: "center".into(),
                ..TextStyle::default()
            },
        );
        let c_layout = dejavu.node_measure(&center, Some(85.)).unwrap();
        assert_eq!(c_layout.lines.len(), 2);
        let c0 = &c_layout.lines[0];
        let visible_c0: Vec<&Glyph> = c_layout
            .glyphs
            .iter()
            .filter(|g| {
                g.cluster >= c0.start
                    && g.cluster < c0.end
                    && center.text.as_bytes().get(g.cluster) != Some(&b' ')
            })
            .collect();
        let left_margin = visible_c0.first().unwrap().x;
        let right_margin =
            85.0 - (visible_c0.last().unwrap().x + visible_c0.last().unwrap().advance);
        assert!(
            (left_margin - right_margin).abs() < 1.0,
            "centered wrapped line must have symmetric margins without hanging space bias ({left_margin:.2} vs {right_margin:.2})"
        );
    }

    #[test]
    fn issue_2655_vertical_wrap_uses_height_and_centers_upright_cjk() {
        let noto = load_bundled("NotoSansSC.ttf");
        let tall = make_text(
            "中文竖排测试文字",
            20.,
            40.,
            300.,
            TextStyle {
                wrap: true,
                writing_mode: "vertical".into(),
                ..TextStyle::default()
            },
        );
        let tall_layout = noto.node_measure(&tall, node_wrap_limit(&tall)).unwrap();
        assert_eq!(
            tall_layout.lines.len(),
            1,
            "40x300 vertical box fits 8x20px chars in 1 column, got {} columns",
            tall_layout.lines.len()
        );
        assert!(
            tall_layout.width <= 24.0 && tall_layout.height >= 150.0,
            "expected single vertical column ~20x160, got {:.1}x{:.1}",
            tall_layout.width,
            tall_layout.height
        );
        for g in &tall_layout.glyphs {
            assert!(
                g.x >= -0.5 && g.x + g.advance <= tall_layout.width + 1.0,
                "upright CJK glyph x={:.2}..{:.2} must stay within column width {:.2}",
                g.x,
                g.x + g.advance,
                tall_layout.width
            );
        }

        let short = make_text(
            "中文竖排测试文字",
            20.,
            200.,
            85.,
            TextStyle {
                wrap: true,
                writing_mode: "vertical".into(),
                ..TextStyle::default()
            },
        );
        let short_layout = noto.node_measure(&short, node_wrap_limit(&short)).unwrap();
        assert_eq!(
            short_layout.lines.len(),
            2,
            "height=85px must wrap 8x20px vertical chars into 2 columns, got {}",
            short_layout.lines.len()
        );
    }

    #[test]
    fn issue_2657_variable_font_auto_opsz_and_no_double_slant() {
        let dmsans = load_bundled("dmsans/DMSans-Variable.ttf");
        let auto_opsz = make_text("Typography Heading", 72., 1200., 120., TextStyle::default());
        let explicit_40 = make_text(
            "Typography Heading",
            72.,
            1200.,
            120.,
            TextStyle {
                variations: vec![TextVariation {
                    tag: "opsz".into(),
                    value: 40.,
                }],
                ..TextStyle::default()
            },
        );
        let explicit_9 = make_text(
            "Typography Heading",
            72.,
            1200.,
            120.,
            TextStyle {
                variations: vec![TextVariation {
                    tag: "opsz".into(),
                    value: 9.,
                }],
                ..TextStyle::default()
            },
        );
        let w_auto = dmsans.node_measure(&auto_opsz, None).unwrap().width;
        let w_40 = dmsans.node_measure(&explicit_40, None).unwrap().width;
        let w_9 = dmsans.node_measure(&explicit_9, None).unwrap().width;
        assert!(
            (w_auto - w_40).abs() < 0.5,
            "72px DM Sans auto-opsz width ({w_auto:.2}) must match explicit opsz=40 ({w_40:.2})"
        );
        assert!(
            w_9 - w_auto > 10.0,
            "auto-opsz ({w_auto:.2}) must differ from opsz=9 minimum ({w_9:.2})"
        );

        // Inter variable slnt=-10 + run.italic=true must NOT double-slant with synthetic 0.2 shear.
        let inter = load_bundled("inter/v3.19/Inter.ttf");
        let slnt_only = make_text(
            "H",
            100.,
            200.,
            150.,
            TextStyle {
                variations: vec![TextVariation {
                    tag: "slnt".into(),
                    value: -10.,
                }],
                ..TextStyle::default()
            },
        );
        let mut slnt_and_italic = slnt_only.clone();
        slnt_and_italic.text_runs = vec![TextRun {
            start: 0,
            end: 1,
            italic: true,
            ..TextRun::default()
        }]
        .into();
        let (a0, a1) = ink_x_bounds(&inter.node_path(&slnt_only).unwrap());
        let (b0, b1) = ink_x_bounds(&inter.node_path(&slnt_and_italic).unwrap());
        assert!(
            ((a1 - a0) - (b1 - b0)).abs() < 0.5,
            "slnt=-10 + italic ({:.2}) must not double-slant past slnt=-10 alone ({:.2})",
            b1 - b0,
            a1 - a0
        );
    }

    #[test]
    fn issue_2657_run_features_empty_overrides_layer_tnum() {
        let inter = load_bundled("inter/v3.19/Inter.ttf");
        let mut node = make_text(
            "11111 11111",
            40.,
            600.,
            80.,
            TextStyle {
                features: vec!["tnum".into()],
                ..TextStyle::default()
            },
        );
        node.text_runs = vec![TextRun {
            start: 6,
            end: 11,
            features: Some(vec![]),
            ..TextRun::default()
        }]
        .into();
        let layout = inter.node_measure(&node, None).unwrap();
        let tabular_adv: f64 = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster < 5)
            .map(|g| g.advance)
            .sum();
        let cleared_adv: f64 = layout
            .glyphs
            .iter()
            .filter(|g| g.cluster >= 6)
            .map(|g| g.advance)
            .sum();
        assert!(
            cleared_adv + 5.0 < tabular_adv,
            "run.features=[] must clear layer tnum and restore proportional '1' width ({cleared_adv:.2} vs tabular {tabular_adv:.2})"
        );
    }
}

#[cfg(test)]
mod issues_2150_2223_regressions {
    use super::super::*;

    fn bundled_font_bytes(rel: &str) -> Vec<u8> {
        let full = format!(
            "{}/../../../frontend/design-client/public/fonts/{rel}",
            env!("CARGO_MANIFEST_DIR")
        );
        std::fs::read(&full).expect(&full)
    }

    fn build_windows_name_table(family: &str) -> Vec<u8> {
        let utf16: Vec<u8> = family.encode_utf16().flat_map(u16::to_be_bytes).collect();
        let len = utf16.len() as u16;
        let mut out = Vec::with_capacity(30 + utf16.len());
        out.extend_from_slice(&0u16.to_be_bytes()); // format 0
        out.extend_from_slice(&2u16.to_be_bytes()); // count 2
        out.extend_from_slice(&30u16.to_be_bytes()); // stringOffset
        for name_id in [1u16, 16u16] {
            out.extend_from_slice(&3u16.to_be_bytes()); // platform Windows
            out.extend_from_slice(&1u16.to_be_bytes()); // Unicode BMP
            out.extend_from_slice(&0x0409u16.to_be_bytes()); // en-US
            out.extend_from_slice(&name_id.to_be_bytes());
            out.extend_from_slice(&len.to_be_bytes());
            out.extend_from_slice(&0u16.to_be_bytes());
        }
        out.extend_from_slice(&utf16);
        out
    }

    fn patch_sfnt_font(
        font: &[u8],
        family_override: Option<&str>,
        weight_override: Option<u16>,
        extra_tables: &[([u8; 4], Vec<u8>)],
        zero_contour_gids: &[u16],
    ) -> Vec<u8> {
        let num_tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
        let mut tables = std::collections::BTreeMap::<[u8; 4], Vec<u8>>::new();
        for i in 0..num_tables {
            let rec = 12 + i * 16;
            let tag: [u8; 4] = font[rec..rec + 4].try_into().unwrap();
            let off = u32::from_be_bytes(font[rec + 8..rec + 12].try_into().unwrap()) as usize;
            let len = u32::from_be_bytes(font[rec + 12..rec + 16].try_into().unwrap()) as usize;
            tables.insert(tag, font[off..off + len].to_vec());
        }
        if let Some(family) = family_override {
            tables.insert(*b"name", build_windows_name_table(family));
        }
        if let Some(us_weight) = weight_override {
            let os2 = tables.get_mut(b"OS/2").expect("OS/2 table");
            os2[4..6].copy_from_slice(&us_weight.to_be_bytes());
        }
        if !zero_contour_gids.is_empty() {
            let index_to_loc_format =
                i16::from_be_bytes(tables[b"head"][50..52].try_into().unwrap());
            let loca = tables[b"loca"].clone();
            let glyf = tables.get_mut(b"glyf").expect("glyf table");
            for &gid in zero_contour_gids {
                let g = usize::from(gid);
                let (start, end) = if index_to_loc_format == 0 {
                    let s = usize::from(u16::from_be_bytes(
                        loca[g * 2..g * 2 + 2].try_into().unwrap(),
                    )) * 2;
                    let e = usize::from(u16::from_be_bytes(
                        loca[g * 2 + 2..g * 2 + 4].try_into().unwrap(),
                    )) * 2;
                    (s, e)
                } else {
                    let s = u32::from_be_bytes(loca[g * 4..g * 4 + 4].try_into().unwrap()) as usize;
                    let e =
                        u32::from_be_bytes(loca[g * 4 + 4..g * 4 + 8].try_into().unwrap()) as usize;
                    (s, e)
                };
                assert!(end >= start + 10);
                glyf[start..start + 2].copy_from_slice(&0i16.to_be_bytes());
            }
        }
        for (tag, data) in extra_tables {
            tables.insert(*tag, data.clone());
        }
        let count = tables.len() as u16;
        let selector = count.ilog2() as u16;
        let search_range = (1u16 << selector) * 16;
        let range_shift = count * 16 - search_range;
        let mut out = Vec::new();
        out.extend_from_slice(&font[0..4]);
        out.extend_from_slice(&count.to_be_bytes());
        out.extend_from_slice(&search_range.to_be_bytes());
        out.extend_from_slice(&selector.to_be_bytes());
        out.extend_from_slice(&range_shift.to_be_bytes());
        let dir_end = 12 + usize::from(count) * 16;
        out.resize(dir_end, 0);
        for (idx, (tag, data)) in tables.iter().enumerate() {
            while out.len() % 4 != 0 {
                out.push(0);
            }
            let offset = out.len() as u32;
            let length = data.len() as u32;
            out.extend_from_slice(data);
            let rec = 12 + idx * 16;
            out[rec..rec + 4].copy_from_slice(tag);
            out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
            out[rec + 12..rec + 16].copy_from_slice(&length.to_be_bytes());
        }
        out
    }

    const TEST_EMOJI_PNG: [u8; 75] = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8,
        6, 0, 0, 0, 169, 241, 158, 126, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 175, 160,
        240, 31, 25, 51, 144, 46, 0, 0, 196, 64, 35, 225, 82, 142, 101, 116, 0, 0, 0, 0, 73, 69,
        78, 68, 174, 66, 96, 130,
    ];

    fn build_cmap_format12_rocket(gid: u16) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&0u16.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&3u16.to_be_bytes());
        out.extend_from_slice(&10u16.to_be_bytes());
        out.extend_from_slice(&12u32.to_be_bytes());
        out.extend_from_slice(&12u16.to_be_bytes());
        out.extend_from_slice(&0u16.to_be_bytes());
        out.extend_from_slice(&28u32.to_be_bytes());
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(&1u32.to_be_bytes());
        out.extend_from_slice(&0x1F680u32.to_be_bytes());
        out.extend_from_slice(&0x1F680u32.to_be_bytes());
        out.extend_from_slice(&u32::from(gid).to_be_bytes());
        out
    }

    fn build_test_cbdt_cblc(gid: u16, png: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut cbdt = Vec::new();
        cbdt.extend_from_slice(&[4, 4, 0, 4, 5]);
        cbdt.extend_from_slice(&(png.len() as u32).to_be_bytes());
        cbdt.extend_from_slice(png);
        let mut cblc = Vec::new();
        cblc.extend_from_slice(&0x0003_0000u32.to_be_bytes());
        cblc.extend_from_slice(&1u32.to_be_bytes());
        cblc.extend_from_slice(&56u32.to_be_bytes());
        cblc.extend_from_slice(&24u32.to_be_bytes());
        cblc.extend_from_slice(&1u32.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
        cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&[16, 16, 32, 1]);
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&8u32.to_be_bytes());
        cblc.extend_from_slice(&1u16.to_be_bytes());
        cblc.extend_from_slice(&17u16.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&(cbdt.len() as u32).to_be_bytes());
        (cbdt, cblc)
    }

    fn make_text_node(text: &str, size: f64, width: f64, height: f64, style: TextStyle) -> Node {
        let mut node: Node = serde_json::from_value(serde_json::json!({
            "id": "t",
            "kind": "text",
            "name": "t",
            "text": text,
            "fontSize": size,
            "width": width,
            "height": height,
            "fills": [{"kind": "solid", "color": "#111111"}]
        }))
        .unwrap();
        node.text_style = Some(Box::new(style));
        node
    }

    #[test]
    fn issue_2150_control_and_default_ignorable_chars_never_paint_notdef_and_break_on_ls_ps() {
        let mut fonts = Fonts::new();
        fonts.load(&bundled_font_bytes("NotoSansSC.ttf")).unwrap();

        let tracked = TextStyle {
            letter_spacing: 8.0,
            wrap: false,
            ..TextStyle::default()
        };
        let baseline = make_text_node(
            "Posted the Assigned task on: Tuesday",
            16.0,
            600.0,
            40.0,
            tracked.clone(),
        );
        let base_layout = fonts.node_measure(&baseline, None).unwrap();
        let base_cmds = fonts.node_path(&baseline).unwrap().commands.len();

        // Every Unicode Default_Ignorable_Code_Point and C0/C1 control before "Tuesday"
        // must produce zero .notdef ink commands and zero extra tracking/advance.
        for (label, ch) in [
            ("ZWSP", '\u{200B}'),
            ("ZWNJ", '\u{200C}'),
            ("ZWJ", '\u{200D}'),
            ("LRM", '\u{200E}'),
            ("RLM", '\u{200F}'),
            ("BOM", '\u{FEFF}'),
            ("WORD_JOINER", '\u{2060}'),
            ("SOFT_HYPHEN", '\u{00AD}'),
            ("CGJ", '\u{034F}'),
            ("LRE", '\u{202A}'),
            ("PDF", '\u{202C}'),
            ("LRI", '\u{2066}'),
            ("PDI", '\u{2069}'),
            ("VS1", '\u{FE00}'),
            ("VS16", '\u{FE0F}'),
            ("C0_BEL", '\u{0007}'),
            ("C0_US", '\u{001F}'),
            ("DEL", '\u{007F}'),
            ("C1_APC", '\u{009F}'),
        ] {
            let text = format!("Posted the Assigned task on: {ch}Tuesday");
            let node = make_text_node(&text, 16.0, 600.0, 40.0, tracked.clone());
            let layout = fonts.node_measure(&node, None).unwrap();
            let cmds = fonts.node_path(&node).unwrap().commands.len();
            assert_eq!(
                cmds, base_cmds,
                "{label} ({ch:?}) painted extra .notdef outline commands ({cmds} vs {base_cmds})"
            );
            assert!(
                (layout.width - base_layout.width).abs() < 0.05,
                "{label} ({ch:?}) altered advance/tracking width ({:.3} vs {:.3})",
                layout.width,
                base_layout.width
            );
        }

        // Tab (\t) is unmapped in NotoSansSC.ttf cmap; it must advance by ~4 spaces
        // and NEVER paint glyph 0 (.notdef).
        let ab = make_text_node("AB", 20.0, 400.0, 40.0, TextStyle::default());
        let a_space_b = make_text_node("A B", 20.0, 400.0, 40.0, TextStyle::default());
        let a_tab_b = make_text_node("A\tB", 20.0, 400.0, 40.0, TextStyle::default());
        let ab_cmds = fonts.node_path(&ab).unwrap().commands.len();
        let tab_cmds = fonts.node_path(&a_tab_b).unwrap().commands.len();
        assert_eq!(
            tab_cmds, ab_cmds,
            "Tab in NotoSansSC.ttf must never paint .notdef outline commands"
        );
        let ab_w = fonts.node_measure(&ab, None).unwrap().width;
        let space_w = fonts.node_measure(&a_space_b, None).unwrap().width - ab_w;
        let tab_w = fonts.node_measure(&a_tab_b, None).unwrap().width - ab_w;
        assert!(
            (tab_w - 4.0 * space_w).abs() < 0.25,
            "Tab advance ({tab_w:.2}) should equal 4x space advance ({:.2})",
            4.0 * space_w
        );

        // U+2028 (LS) is a soft line break: breaks the line without adding paragraphSpacing
        // or a second bullet marker, whereas U+2029 (PS) and \n are paragraph breaks.
        let para_style = TextStyle {
            paragraph_spacing: 24.0,
            list: "bullet".into(),
            wrap: true,
            ..TextStyle::default()
        };
        let soft_ls = make_text_node(
            "Average On Monthly Basis\u{2028}Assigned Tasks",
            16.0,
            400.0,
            120.0,
            para_style.clone(),
        );
        let hard_ps = make_text_node(
            "Average On Monthly Basis\u{2029}Assigned Tasks",
            16.0,
            400.0,
            120.0,
            para_style,
        );
        let ls_layout = fonts.node_measure(&soft_ls, Some(400.0)).unwrap();
        let ps_layout = fonts.node_measure(&hard_ps, Some(400.0)).unwrap();
        assert_eq!(ls_layout.lines.len(), 2);
        assert_eq!(ps_layout.lines.len(), 2);
        assert!(
            ps_layout.height - ls_layout.height >= 23.5,
            "U+2029 PS must add 24px paragraphSpacing while U+2028 LS soft break does not (LS {:.2} vs PS {:.2})",
            ls_layout.height,
            ps_layout.height
        );
        let ls_cmds = fonts.node_path(&soft_ls).unwrap().commands.len();
        let ps_cmds = fonts.node_path(&hard_ps).unwrap().commands.len();
        assert!(
            ls_cmds < ps_cmds,
            "U+2028 LS inside bullet list must not emit a duplicate bullet marker ({ls_cmds} vs {ps_cmds})"
        );
    }

    #[test]
    fn issue_2223_colrv0_emoji_renders_multicolor_layers_and_empty_glyf_placeholders_fall_through()
    {
        use base64::Engine as _;
        let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
        let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
        let base_face =
            futureox_design_text::ShapingFace::parse(Arc::new(dejavu.clone()), 0, &[]).unwrap();
        let gid_heart = base_face
            .glyph_index('\u{2764}')
            .expect("DejaVu U+2764 heart")
            .0;
        let gid_sun = base_face
            .glyph_index('\u{2600}')
            .expect("DejaVu U+2600 sun")
            .0;
        let gid_star = base_face
            .glyph_index('\u{2605}')
            .expect("DejaVu U+2605 star")
            .0;

        // Build COLRv0 + CPAL on synthetic "Segoe UI Emoji":
        // - U+2764 (heart) has 2 colored layers: red heart base + gold star overlay.
        // - U+2600 (sun) is NOT in COLR and has a 0-contour empty glyf record (exact
        //   match for Segoe UI Emoji's 62-byte empty placeholder boxes).
        let mut colr = Vec::new();
        colr.extend_from_slice(&0u16.to_be_bytes());
        colr.extend_from_slice(&1u16.to_be_bytes()); // 1 base glyph record
        colr.extend_from_slice(&14u32.to_be_bytes());
        colr.extend_from_slice(&20u32.to_be_bytes());
        colr.extend_from_slice(&2u16.to_be_bytes()); // 2 layer records
        colr.extend_from_slice(&gid_heart.to_be_bytes());
        colr.extend_from_slice(&0u16.to_be_bytes());
        colr.extend_from_slice(&2u16.to_be_bytes());
        colr.extend_from_slice(&gid_heart.to_be_bytes());
        colr.extend_from_slice(&0u16.to_be_bytes()); // palette[0] = red
        colr.extend_from_slice(&gid_star.to_be_bytes());
        colr.extend_from_slice(&1u16.to_be_bytes()); // palette[1] = gold

        let mut cpal = Vec::new();
        cpal.extend_from_slice(&0u16.to_be_bytes());
        cpal.extend_from_slice(&2u16.to_be_bytes());
        cpal.extend_from_slice(&1u16.to_be_bytes());
        cpal.extend_from_slice(&2u16.to_be_bytes());
        cpal.extend_from_slice(&14u32.to_be_bytes());
        cpal.extend_from_slice(&0u16.to_be_bytes());
        // BGRA for #e81224 (red) and #ffcc00 (gold)
        cpal.extend_from_slice(&[0x24, 0x12, 0xE8, 0xFF]);
        cpal.extend_from_slice(&[0x00, 0xCC, 0xFF, 0xFF]);

        let segoe_emoji = patch_sfnt_font(
            &dejavu,
            Some("Segoe UI Emoji"),
            None,
            &[(*b"COLR", colr), (*b"CPAL", cpal)],
            &[gid_sun],
        );
        let segoe_symbol = patch_sfnt_font(&dejavu, Some("Segoe UI Symbol"), None, &[], &[]);
        let yahei = patch_sfnt_font(&dejavu, Some("Microsoft YaHei UI"), None, &[], &[]);

        // Install Microsoft YaHei UI FIRST, Segoe UI Symbol SECOND, Segoe UI Emoji THIRD
        // to prove emoji codepoints prefer Segoe UI Emoji over CJK and Symbol!
        let payload = serde_json::json!([
            {
                "family": "Microsoft YaHei UI",
                "data": base64::engine::general_purpose::STANDARD.encode(&yahei),
                "index": 0,
                "platformFallback": true
            },
            {
                "family": "Segoe UI Symbol",
                "data": base64::engine::general_purpose::STANDARD.encode(&segoe_symbol),
                "index": 0,
                "platformFallback": true
            },
            {
                "family": "Segoe UI Emoji",
                "data": base64::engine::general_purpose::STANDARD.encode(&segoe_emoji),
                "index": 0,
                "platformFallback": true
            }
        ])
        .to_string();

        // 1) COLRv0 U+2764 + VS16 renders multi-color red + gold pixels through Engine!
        let mut engine = crate::Engine::new();
        engine.load_font(&abeezee).unwrap();
        let doc = serde_json::json!({
            "schemaVersion": 16,
            "id": "colr-test",
            "name": "colr",
            "pages": [{"id": "p", "name": "p", "children": ["heart", "sun"], "background": "#ffffff"}],
            "nodes": {
                "heart": {
                    "id": "heart", "kind": "text", "text": "\u{2764}\u{FE0F}", "fontSize": 64,
                    "width": 96, "height": 80, "transform": [1, 0, 0, 1, 8, 8],
                    "textStyle": {"fontId": "default"},
                    "fills": [{"kind": "solid", "color": "#111111"}]
                },
                "sun": {
                    "id": "sun", "kind": "text", "text": "\u{2600}\u{FE0F}", "fontSize": 48,
                    "width": 80, "height": 72, "transform": [1, 0, 0, 1, 112, 8],
                    "textStyle": {"fontId": "default"},
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            },
            "fonts": {}
        })
        .to_string();
        engine.load_document(&doc).unwrap();
        assert_eq!(engine.install_local_fonts(&payload).unwrap(), 3);

        let options = engine
            .parse_options(serde_json::json!({
                "pageId": "p",
                "width": 200,
                "height": 96,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                "rasterProfile": "analytic"
            }))
            .unwrap();
        let rgba = engine.render(&options).unwrap();
        let mut saw_red = false;
        let mut saw_gold = false;
        let mut sun_dark_ink = 0usize;
        for y in 0..96usize {
            for x in 0..200usize {
                let idx = (y * 200 + x) * 4;
                let (r, g, b) = (rgba[idx], rgba[idx + 1], rgba[idx + 2]);
                if x < 104 {
                    if r > 200 && g < 60 && b < 80 {
                        saw_red = true;
                    }
                    if r > 210 && g > 160 && b < 50 {
                        saw_gold = true;
                    }
                } else if r < 80 && g < 80 && b < 80 {
                    sun_dark_ink += 1;
                }
            }
        }
        assert!(saw_red, "COLRv0 emoji must render CPAL red base layer");
        assert!(saw_gold, "COLRv0 emoji must render CPAL gold top layer");
        assert!(
            sun_dark_ink > 40,
            "0-contour placeholder in Segoe UI Emoji must fall through to Segoe UI Symbol instead of rendering blank (got {sun_dark_ink} ink pixels)"
        );
    }

    #[test]
    fn issue_3801_bitmap_only_noto_color_emoji_fallback_materializes_rocket_image_span() {
        use base64::Engine as _;
        let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
        let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
        let base_face =
            futureox_design_text::ShapingFace::parse(Arc::new(dejavu.clone()), 0, &[]).unwrap();
        let target = base_face.glyph_index('A').expect("DejaVu A glyph");
        let (cbdt, cblc) = build_test_cbdt_cblc(target.0, &TEST_EMOJI_PNG);
        let noto_emoji = patch_sfnt_font(
            &dejavu,
            Some("Noto Color Emoji"),
            None,
            &[
                (*b"cmap", build_cmap_format12_rocket(target.0)),
                (*b"CBDT", cbdt),
                (*b"CBLC", cblc),
            ],
            &[target.0],
        );
        let payload = serde_json::json!([{
            "family": "Noto Color Emoji",
            "data": base64::engine::general_purpose::STANDARD.encode(&noto_emoji),
            "index": 0,
            "platformFallback": true
        }])
        .to_string();

        let mut engine = crate::Engine::new();
        engine.load_font(&abeezee).unwrap();
        let doc = serde_json::json!({
            "schemaVersion": 16,
            "id": "bitmap-emoji-test",
            "name": "bitmap emoji",
            "pages": [{"id": "p", "name": "p", "children": ["title"], "background": "#ffffff"}],
            "nodes": {
                "title": {
                    "id": "title", "kind": "text", "name": "title",
                    "text": "Our Projects \u{1F680}", "fontSize": 24,
                    "width": 240, "height": 40, "transform": [1, 0, 0, 1, 8, 8],
                    "textStyle": {"fontId": "default"},
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            },
            "fonts": {}
        })
        .to_string();
        engine.load_document(&doc).unwrap();
        assert_eq!(engine.install_local_fonts(&payload).unwrap(), 1);

        let options = engine
            .parse_options(serde_json::json!({
                "pageId": "p",
                "width": 300,
                "height": 64,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                "rasterProfile": "analytic"
            }))
            .unwrap();
        let rgba = engine.render(&options).unwrap();
        let mut colored_emoji = 0usize;
        let mut dark_text = 0usize;
        for y in 0..64usize {
            for x in 0..300usize {
                let index = (y * 300 + x) * 4;
                let (r, g, b) = (rgba[index], rgba[index + 1], rgba[index + 2]);
                if r > 180 && g < 120 && b < 120 {
                    colored_emoji += 1;
                } else if r < 80 && g < 80 && b < 80 {
                    dark_text += 1;
                }
            }
        }
        assert!(
            colored_emoji > 20,
            "CBDT Noto Color Emoji fallback must paint the rocket image (colored pixels: {colored_emoji})"
        );
        assert!(
            dark_text > 20,
            "Latin text must still render as vector ink (dark pixels: {dark_text})"
        );
        let resolved = engine.doc.as_ref().expect("resolved document");
        let image_spans: Vec<&Node> = resolved
            .nodes
            .values()
            .filter(|node| {
                node.derived_path.is_some()
                    && node.fills.iter().any(|paint| {
                        paint.kind == "image"
                            && paint
                                .image
                                .as_deref()
                                .is_some_and(|uri| uri.starts_with("data:image/png;base64,"))
                    })
            })
            .collect();
        assert!(
            image_spans.iter().any(|node| node.id.contains("text-span")),
            "bitmap emoji must materialize as a derived image-fill text span"
        );
    }

    #[test]
    fn issue_2223_windows_platform_fallbacks_route_by_unicode_script_and_text_presentation() {
        use base64::Engine as _;
        use sha2::{Digest as _, Sha256};

        let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
        let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
        let noto = bundled_font_bytes("NotoSansSC.ttf");
        let poppins = bundled_font_bytes("poppins/Poppins-Regular.ttf");

        let yahei = patch_sfnt_font(&noto, Some("Microsoft YaHei UI"), None, &[], &[]);
        let segoe_ui = patch_sfnt_font(&dejavu, Some("Segoe UI"), None, &[], &[]);
        let segoe_sym = patch_sfnt_font(&dejavu, Some("Segoe UI Symbol"), None, &[], &[]);
        let segoe_emo = patch_sfnt_font(&dejavu, Some("Segoe UI Emoji"), None, &[], &[]);
        let nirmala = patch_sfnt_font(&poppins, Some("Nirmala UI"), None, &[], &[]);
        let yu_gothic = patch_sfnt_font(&noto, Some("Yu Gothic UI"), None, &[], &[]);

        let id_of = |bytes: &[u8]| host_font_id(Sha256::digest(bytes).into(), 0);
        let yahei_id = id_of(&yahei);
        let segoe_ui_id = id_of(&segoe_ui);
        let segoe_sym_id = id_of(&segoe_sym);
        let segoe_emo_id = id_of(&segoe_emo);
        let nirmala_id = id_of(&nirmala);
        let yu_gothic_id = id_of(&yu_gothic);

        // Install Microsoft YaHei UI FIRST to verify non-Han scripts are NOT hijacked by CJK!
        let entries: Vec<serde_json::Value> = [
            ("Microsoft YaHei UI", &yahei),
            ("Segoe UI", &segoe_ui),
            ("Segoe UI Symbol", &segoe_sym),
            ("Segoe UI Emoji", &segoe_emo),
            ("Nirmala UI", &nirmala),
            ("Yu Gothic UI", &yu_gothic),
        ]
        .into_iter()
        .map(|(family, bytes)| {
            serde_json::json!({
                "family": family,
                "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                "index": 0,
                "platformFallback": true
            })
        })
        .collect();

        let mut fonts = Fonts::new();
        fonts.load(&abeezee).unwrap();
        assert_eq!(
            fonts
                .install_local_fonts_json(&serde_json::Value::Array(entries).to_string())
                .unwrap(),
            6
        );

        let picked_font = |text: &str| -> String {
            let node = make_text_node(text, 24.0, 200.0, 48.0, TextStyle::default());
            let layout = fonts.node_measure(&node, None).unwrap();
            layout
                .glyphs
                .iter()
                .find(|g| !g.skip_ink)
                .expect("visible glyph")
                .font_id
                .clone()
        };

        // Cyrillic & Arabic pick Segoe UI ahead of Microsoft YaHei UI.
        assert_eq!(picked_font("Ж"), segoe_ui_id);
        assert_eq!(picked_font("ع"), segoe_ui_id);
        // Devanagari picks Nirmala UI.
        assert_eq!(picked_font("अ"), nirmala_id);
        // Hiragana picks Yu Gothic UI ahead of Microsoft YaHei UI.
        assert_eq!(picked_font("あ"), yu_gothic_id);
        // Han picks Microsoft YaHei UI (preserving host CJK priority).
        assert_eq!(picked_font("你"), yahei_id);
        // Emoji presentation picks Segoe UI Emoji; VS15 text presentation picks Segoe UI Symbol.
        assert_eq!(picked_font("\u{2764}\u{FE0F}"), segoe_emo_id);
        assert_eq!(picked_font("\u{2764}\u{FE0E}"), segoe_sym_id);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn issue_2223_platform_fallback_discovers_stem_mismatched_bold_and_emboldens_light_and_medium()
    {
        use base64::Engine as _;

        let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
        let fira_light = bundled_font_bytes("firasans/FiraSans-Light.ttf");
        let fira_regular = bundled_font_bytes("firasans/FiraSans-Regular.ttf");
        let fira_medium = bundled_font_bytes("firasans/FiraSans-Medium.ttf");
        let fira_bold = bundled_font_bytes("firasans/FiraSans-Bold.ttf");

        // 1) Windows naming pattern: malgun.ttf (exact stem match for "Malgun") +
        // malgunbd.ttf (stem mismatch, only discoverable via name table).
        let malgun_reg = patch_sfnt_font(&fira_regular, Some("Malgun"), Some(400), &[], &[]);
        let malgun_bold = patch_sfnt_font(&fira_bold, Some("Malgun"), Some(700), &[], &[]);
        let dir = std::env::temp_dir().join(format!(
            "futureox-issue-2223-bold-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("malgun.ttf"), &malgun_reg).unwrap();
        std::fs::write(dir.join("malgunbd.ttf"), &malgun_bold).unwrap();

        let spec = serde_json::json!({
            "dirs": [dir],
            "families": ["Malgun"]
        })
        .to_string();
        let mut host_fonts = Fonts::new();
        host_fonts.load(&abeezee).unwrap();
        assert_eq!(
            host_fonts.install_platform_fallbacks_json(&spec),
            2,
            "both malgun.ttf (Regular) and malgunbd.ttf (Bold) must install"
        );
        let weights: Vec<u16> = host_fonts.local.platform_families[0]
            .faces
            .iter()
            .map(|(w, _)| *w)
            .collect();
        assert_eq!(weights, vec![400, 700]);
        let _ = std::fs::remove_dir_all(&dir);

        // 2) Synthetic bold from non-Regular fallback faces (Light 300 and Medium 500)
        // when no native Bold face exists, and zero synthetic bold when native Bold exists.
        let count_dark_pixels = |face_bytes: &[u8], requested_weight: f64| -> usize {
            let patched = patch_sfnt_font(face_bytes, Some("Segoe UI Historic"), None, &[], &[]);
            let payload = serde_json::json!([{
                "family": "Segoe UI Historic",
                "data": base64::engine::general_purpose::STANDARD.encode(&patched),
                "index": 0,
                "platformFallback": true
            }])
            .to_string();
            let mut engine = crate::Engine::new();
            engine.load_font(&abeezee).unwrap();
            let doc = serde_json::json!({
                "schemaVersion": 16,
                "id": "synth-bold",
                "name": "synth-bold",
                "pages": [{"id": "p", "name": "p", "children": ["t"], "background": "#ffffff"}],
                "nodes": {
                    "t": {
                        "id": "t", "kind": "text", "text": "Ж", "fontSize": 64,
                        "width": 120, "height": 96, "transform": [1, 0, 0, 1, 12, 8],
                        "textStyle": {"fontId": "default", "weight": requested_weight},
                        "fills": [{"kind": "solid", "color": "#111111"}]
                    }
                },
                "fonts": {}
            })
            .to_string();
            engine.load_document(&doc).unwrap();
            engine.install_local_fonts(&payload).unwrap();
            let options = engine
                .parse_options(serde_json::json!({
                    "pageId": "p",
                    "width": 144,
                    "height": 112,
                    "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                    "rasterProfile": "analytic"
                }))
                .unwrap();
            let rgba = engine.render(&options).unwrap();
            rgba.chunks_exact(4)
                .filter(|px| px[0] < 128 && px[1] < 128 && px[2] < 128)
                .count()
        };

        let light_at_300 = count_dark_pixels(&fira_light, 300.0);
        let light_at_700 = count_dark_pixels(&fira_light, 700.0);
        assert!(
            light_at_700 > light_at_300 + 80,
            "Light (300) fallback face requested at Bold (700) must receive synthetic bold ({light_at_700} vs {light_at_300})"
        );

        let medium_at_500 = count_dark_pixels(&fira_medium, 500.0);
        let medium_at_700 = count_dark_pixels(&fira_medium, 700.0);
        assert!(
            medium_at_700 > medium_at_500 + 40,
            "Medium (500) fallback face requested at Bold (700) must receive synthetic bold ({medium_at_700} vs {medium_at_500})"
        );
    }
}
