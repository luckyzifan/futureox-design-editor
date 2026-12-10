use std::path::Path;

/// Deflate-compress the immutable numeric LUTs into OUT_DIR once per build so
/// native executables and the WASM kernel avoid embedding ~29 MiB raw tables
/// while decompressing bit-identically on first use.
fn main() {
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
    let src_dir = Path::new(&std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
        .join("src");
    let out_dir = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("texture_noise");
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
