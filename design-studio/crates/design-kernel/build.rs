use std::path::Path;
#[path = "src/preparation_protocol_source.rs"]
mod preparation_protocol_source;

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=src/preparation_protocol_source.rs");
    generate_preparation_methods();
    compress_texture_noise_assets();
    let manifest = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../..");
    let card = manifest.join("testing/fixtures/design/fig-card-corners.bin");
    let posting = manifest.join("testing/fixtures/design/fig-posting-corners.bin");
    optional_cfg(
        "futureox_has_fig_corner_blobs",
        &card,
        card.is_file() && posting.is_file(),
    );
    rerun_if_optional_path_changes(&posting);
    let official = manifest.join("testing/fixtures/sketch-official/reference-files/files");
    optional_cfg(
        "futureox_has_sketch_official_files",
        &official,
        official.is_dir(),
    );
}

fn method_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z'))
        && bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn generate_preparation_methods() {
    let path = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("../../../frontend/design-desktop/src/preparation-methods-v1.ts");
    println!("cargo::rerun-if-changed={}", path.display());
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("preparation protocol {}: {error}", path.display()));
    let value: serde_json::Value =
        serde_json::from_str(&preparation_protocol_source::protocol_json(&text)).expect("preparation protocol json");
    let root = value.as_object().expect("preparation protocol object");
    let keys: Vec<_> = root.keys().cloned().collect();
    assert!(
        keys.len() == 3
            && ["codecMethods", "methods", "protocol"]
                .iter()
                .all(|key| root.contains_key(*key)),
        "preparation protocol keys"
    );
    assert_eq!(root["protocol"], 1, "preparation protocol version");
    let methods = root["methods"].as_array().expect("preparation methods");
    assert!(!methods.is_empty(), "preparation methods");
    let mut names = std::collections::BTreeSet::new();
    let mut generated = String::from("pub static PREPARATION_METHODS: &[&str] = &[\n");
    for (index, method) in methods.iter().enumerate() {
        let fields = method.as_object().expect("preparation method");
        let field_names: Vec<_> = fields.keys().cloned().collect();
        assert!(
            field_names.len() == 5
                && ["browser", "code", "dispatch", "host", "name"]
                    .iter()
                    .all(|key| fields.contains_key(*key)),
            "preparation method fields"
        );
        let name = fields["name"].as_str().expect("preparation method name");
        assert!(method_name(name), "preparation method name {name}");
        assert!(names.insert(name), "duplicate preparation method {name}");
        assert_eq!(
            fields["code"],
            index as u64 + 1,
            "preparation method code {name}"
        );
        let dispatch = fields["dispatch"].as_str().expect("dispatch");
        assert!(
            dispatch == "all" || dispatch == "native",
            "preparation dispatch {name}"
        );
        let browser = fields["browser"].as_bool().expect("browser");
        let host = fields["host"].as_str().expect("host");
        assert!(
            host == "renderer" || host == "private" || host == "none",
            "preparation host {name}"
        );
        assert!(
            !(browser && (host != "renderer" || dispatch != "all")),
            "browser preparation method {name} requires shared renderer admission"
        );
        generated.push_str(&format!("    \"{name}\",\n"));
    }
    let codecs = root["codecMethods"].as_array().expect("codec methods");
    assert!(!codecs.is_empty(), "codec methods");
    let mut codec_names = std::collections::BTreeSet::new();
    for codec in codecs {
        let name = codec.as_str().expect("codec method");
        assert!(method_name(name), "codec method {name}");
        assert!(
            !names.contains(name) && codec_names.insert(name),
            "codec method {name}"
        );
    }
    generated.push_str("];\npub fn known_preparation_method(method: &str) -> bool {\n    PREPARATION_METHODS.contains(&method)\n}\n");
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("preparation_methods.rs");
    write_if_changed(&out, generated.as_bytes());
}

fn write_if_changed(path: &Path, contents: &[u8]) {
    if std::fs::read(path).ok().as_deref() == Some(contents) {
        return;
    }
    std::fs::write(path, contents)
        .unwrap_or_else(|error| panic!("write {}: {error}", path.display()));
}

/// Emit `cargo::rerun-if-changed` without pointing Cargo at a missing path.
/// Cargo treats any non-existent `rerun-if-changed` target as permanently stale,
/// forcing `build.rs` and downstream crates to rebuild on every invocation.
/// When an optional fixture is absent, watch its nearest existing ancestor
/// directory so adding the fixture still invalidates the build cleanly.
fn rerun_if_optional_path_changes(path: &Path) {
    let mut watched = Some(path);
    while let Some(candidate) = watched {
        if candidate.exists() {
            println!("cargo::rerun-if-changed={}", candidate.display());
            return;
        }
        watched = candidate.parent();
    }
}

fn optional_cfg(name: &str, path: &Path, present: bool) {
    rerun_if_optional_path_changes(path);
    println!("cargo::rustc-check-cfg=cfg({name})");
    if present {
        println!("cargo::rustc-cfg={name}");
    }
}

/// Deflate-compress the immutable numeric LUTs into OUT_DIR once per build so
/// native executables and the WASM kernel avoid embedding ~29 MiB raw tables
/// while decompressing bit-identically on first use.
fn compress_texture_noise_assets() {
    const ASSETS: &[&str] = &[
        "sine-q19.bin",
        "q22-complete-residual-3bit.bin",
        "gradient-low-q25-3bit.bin",
        "coordinate-low-q22-3bit.bin",
        "coordinate-composed-q22-3bit.bin",
        "positive-exponent--2-3bit.bin",
        "positive-exponent--1-3bit.bin",
        "positive-exponent-0-3bit.bin",
        "positive-exponent-1-3bit.bin",
        "rsqrt-residual.bin",
        "clip-residual-4bit.bin",
    ];
    let src_dir = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("src/texture_noise");
    let out_dir = Path::new(&std::env::var("OUT_DIR").unwrap()).join("texture_noise");
    std::fs::create_dir_all(&out_dir).expect("create OUT_DIR/texture_noise");
    for name in ASSETS {
        let src = src_dir.join(name);
        println!("cargo::rerun-if-changed={}", src.display());
        let dst = out_dir.join(format!("{name}.deflate"));
        let up_to_date = match (std::fs::metadata(&src), std::fs::metadata(&dst)) {
            (Ok(s), Ok(d)) if d.len() > 0 => match (s.modified(), d.modified()) {
                (Ok(sm), Ok(dm)) => dm >= sm,
                _ => false,
            },
            _ => false,
        };
        if up_to_date {
            continue;
        }
        let raw = std::fs::read(&src)
            .unwrap_or_else(|e| panic!("read texture_noise asset {}: {e}", src.display()));
        let compressed = miniz_oxide::deflate::compress_to_vec(&raw, 7);
        let tmp = out_dir.join(format!("{name}.deflate.tmp"));
        std::fs::write(&tmp, &compressed)
            .unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
        std::fs::rename(&tmp, &dst)
            .unwrap_or_else(|e| panic!("rename {} -> {}: {e}", tmp.display(), dst.display()));
    }
}
