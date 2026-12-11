use std::path::Path;
use sha2::{Digest, Sha256};

/// The immutable numeric LUTs, in canonical resource order.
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

/// Resource container magic + version ("Futureox Noise LUTs", format 1).
const MAGIC: &[u8; 4] = b"FNL1";
const VERSION: u32 = 1;
/// Per-asset manifest record: offset u64, length u64, SHA-256 [u8; 32].
const RECORD_BYTES: usize = 48;

/// Package the immutable numeric LUTs for both delivery shapes:
///
/// 1. Per-asset raw-deflate streams (`.deflate`) embedded by the WASM kernel,
///    which has no filesystem and decompresses bit-identically on first use.
/// 2. One read-only resource file (`futureox-noise-luts.v1.bin`) holding all
///    11 raw tables behind a SHA-256 manifest. Native processes map this single
///    file read-only (memmap2), so the OS shares one physical copy of the
///    ~29 MiB tables across every role instead of each binary embedding a
///    compressed .rodata copy and decompressing it into private heap.
///
/// Both shapes come from the same source bytes, so native mapping and the WASM
/// fallback are bit-identical by construction.
fn main() {
    let src_dir = Path::new(&std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
        .join("src");
    let out_dir = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("texture_noise");
    std::fs::create_dir_all(&out_dir).expect("create OUT_DIR/texture_noise");

    let mut raw_assets: Vec<Vec<u8>> = Vec::with_capacity(ASSETS.len());
    for name in ASSETS {
        let src = src_dir.join(name);
        println!("cargo::rerun-if-changed={}", src.display());
        let raw = std::fs::read(&src)
            .unwrap_or_else(|e| panic!("read texture_noise asset {}: {e}", src.display()));

        // Shape 1: per-asset deflate for the embedded (WASM) path.
        let dst = out_dir.join(format!("{name}.deflate"));
        let up_to_date = match (std::fs::metadata(&src), std::fs::metadata(&dst)) {
            (Ok(s), Ok(d)) if d.len() > 0 => match (s.modified(), d.modified()) {
                (Ok(sm), Ok(dm)) => dm >= sm,
                _ => false,
            },
            _ => false,
        };
        if !up_to_date {
            let compressed = miniz_oxide::deflate::compress_to_vec(&raw, 7);
            let tmp = out_dir.join(format!("{name}.deflate.tmp"));
            std::fs::write(&tmp, &compressed)
                .unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
            std::fs::rename(&tmp, &dst)
                .unwrap_or_else(|e| panic!("rename {} -> {}: {e}", tmp.display(), dst.display()));
        }
        raw_assets.push(raw);
    }

    // Shape 2: the single read-only resource file with a SHA-256 manifest.
    let header_bytes = 12 + ASSETS.len() * RECORD_BYTES;
    let payload_bytes: usize = raw_assets.iter().map(Vec::len).sum();
    let mut resource = Vec::with_capacity(header_bytes + payload_bytes);
    resource.extend_from_slice(MAGIC);
    resource.extend_from_slice(&VERSION.to_le_bytes());
    resource.extend_from_slice(&(ASSETS.len() as u32).to_le_bytes());
    let mut offset = header_bytes as u64;
    for raw in &raw_assets {
        resource.extend_from_slice(&offset.to_le_bytes());
        resource.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        resource.extend_from_slice(&Sha256::digest(raw));
        offset += raw.len() as u64;
    }
    debug_assert_eq!(resource.len(), header_bytes);
    for raw in &raw_assets {
        resource.extend_from_slice(raw);
    }
    debug_assert_eq!(resource.len(), header_bytes + payload_bytes);
    let dst = out_dir.join("futureox-noise-luts.v1.bin");
    let tmp = out_dir.join("futureox-noise-luts.v1.bin.tmp");
    std::fs::write(&tmp, &resource)
        .unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
    std::fs::rename(&tmp, &dst)
        .unwrap_or_else(|e| panic!("rename {} -> {}: {e}", tmp.display(), dst.display()));
}
