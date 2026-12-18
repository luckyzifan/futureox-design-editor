use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::SystemTime;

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
const MAX_COMPRESS_WORKERS: usize = 4;

fn up_to_date(src: &Path, dst: &Path) -> bool {
    match (std::fs::metadata(src), std::fs::metadata(dst)) {
        (Ok(s), Ok(d)) if d.len() > 0 => match (s.modified(), d.modified()) {
            (Ok(sm), Ok(dm)) => dm >= sm,
            _ => false,
        },
        _ => false,
    }
}

fn compress_asset(src: &Path, name: &str, out_dir: &Path) {
    let raw = std::fs::read(src)
        .unwrap_or_else(|e| panic!("read texture_noise asset {}: {e}", src.display()));
    let compressed = miniz_oxide::deflate::compress_to_vec(&raw, 7);
    let tmp = out_dir.join(format!("{name}.deflate.tmp"));
    std::fs::write(&tmp, &compressed).unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
    let dst = out_dir.join(format!("{name}.deflate"));
    std::fs::rename(&tmp, &dst)
        .unwrap_or_else(|e| panic!("rename {} -> {}: {e}", tmp.display(), dst.display()));
}

/// Package the immutable numeric LUTs for both delivery shapes:
///
/// 1. Per-asset raw-deflate streams (`.deflate`) embedded by the WASM kernel,
///    which has no filesystem and decompresses bit-identically on first use.
/// 2. One read-only resource file (`futureox-noise-luts.v1.bin`) holding all
///    11 raw tables behind a SHA-256 manifest. Desktop processes map this
///    immutable file so the OS can share its pages, avoiding private heap
///    decompression. Standalone executables retain the embedded tables.
///
/// Both shapes come from the same source bytes, so native mapping and the WASM
/// fallback are bit-identical by construction.
fn main() {
    let src_dir =
        Path::new(&std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR")).join("src");
    let out_dir = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("texture_noise");
    std::fs::create_dir_all(&out_dir).expect("create OUT_DIR/texture_noise");
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();

    let mut stale: Vec<usize> = Vec::new();
    let mut payload_hint = 0usize;
    let mut newest_source: Option<SystemTime> = None;
    let mut all_sources_valid = true;
    // Rebuild the container whenever this script changes its layout or constants.
    let build_script = src_dir.join("..").join("build.rs");
    if let Ok(modified) = std::fs::metadata(&build_script).and_then(|meta| meta.modified()) {
        newest_source = Some(modified);
    } else {
        all_sources_valid = false;
    }
    for (index, name) in ASSETS.iter().enumerate() {
        let src = src_dir.join(name);
        println!("cargo::rerun-if-changed={}", src.display());
        let dst = out_dir.join(format!("{name}.deflate"));
        if !up_to_date(&src, &dst) {
            stale.push(index);
        }
        match std::fs::metadata(&src) {
            Ok(meta) => {
                payload_hint = payload_hint.saturating_add(meta.len() as usize);
                match meta.modified() {
                    Ok(modified) => {
                        newest_source = Some(match newest_source {
                            Some(previous) => previous.max(modified),
                            None => modified,
                        });
                    }
                    Err(_) => all_sources_valid = false,
                }
            }
            Err(_) => all_sources_valid = false,
        }
    }

    // Independent assets compress deterministically. Cap workers to bound the
    // peak build-script memory: each worker holds only its own raw table.
    if !stale.is_empty() {
        let workers = std::thread::available_parallelism()
            .map(|value| value.get())
            .unwrap_or(1)
            .min(MAX_COMPRESS_WORKERS)
            .min(stale.len());
        let chunk_size = stale.len().div_ceil(workers);
        std::thread::scope(|scope| {
            for chunk in stale.chunks(chunk_size) {
                let src_dir = &src_dir;
                let out_dir = &out_dir;
                scope.spawn(move || {
                    for &index in chunk {
                        let name = ASSETS[index];
                        compress_asset(&src_dir.join(name), name, out_dir);
                    }
                });
            }
        });
    }

    // Shape 2: the single read-only resource file with a SHA-256 manifest.
    // The WASM module never opens this filesystem resource; skip building the
    // ~30 MiB file and its SHA-256 manifest for wasm32 targets.
    if target_arch == "wasm32" {
        return;
    }
    let header_bytes = 12 + ASSETS.len() * RECORD_BYTES;
    let dst = out_dir.join("futureox-noise-luts.v1.bin");
    if all_sources_valid
        && let (Ok(meta), Some(newest)) = (std::fs::metadata(&dst), newest_source)
        && meta.len() == (header_bytes + payload_hint) as u64
        && meta.modified().is_ok_and(|modified| modified >= newest)
    {
        return;
    }
    // Build the container in one allocation and fill each manifest record in
    // place while streaming raw assets. This avoids retaining a second ~33 MiB
    // raw_assets copy alongside the ~31 MiB container.
    let mut resource = Vec::with_capacity(header_bytes.saturating_add(payload_hint));
    resource.extend_from_slice(MAGIC);
    resource.extend_from_slice(&VERSION.to_le_bytes());
    resource.extend_from_slice(&(ASSETS.len() as u32).to_le_bytes());
    resource.resize(header_bytes, 0);
    let mut offset = header_bytes as u64;
    for (index, name) in ASSETS.iter().enumerate() {
        let src = src_dir.join(name);
        let raw = std::fs::read(&src)
            .unwrap_or_else(|e| panic!("read texture_noise asset {}: {e}", src.display()));
        let record = 12 + index * RECORD_BYTES;
        resource[record..record + 8].copy_from_slice(&offset.to_le_bytes());
        resource[record + 8..record + 16].copy_from_slice(&(raw.len() as u64).to_le_bytes());
        resource[record + 16..record + 48].copy_from_slice(&Sha256::digest(&raw));
        offset += raw.len() as u64;
        resource.extend_from_slice(&raw);
    }
    debug_assert_eq!(resource.len() as u64, offset);
    let tmp = out_dir.join("futureox-noise-luts.v1.bin.tmp");
    std::fs::write(&tmp, &resource).unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
    std::fs::rename(&tmp, &dst)
        .unwrap_or_else(|e| panic!("rename {} -> {}: {e}", tmp.display(), dst.display()));
}
