use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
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

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
}

fn fresh_output(source: Option<SystemTime>, output: &Path) -> bool {
    let Some(source) = source else {
        return false;
    };
    std::fs::metadata(output)
        .ok()
        .filter(|meta| meta.len() > 0)
        .and_then(|meta| meta.modified().ok())
        .is_some_and(|output| output >= source)
}

fn compress_asset(raw: &[u8], name: &str, out_dir: &Path) {
    let compressed = miniz_oxide::deflate::compress_to_vec(raw, 7);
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
    let manifest_dir =
        PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let src_dir = manifest_dir.join("src");
    let out_dir = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("texture_noise");
    std::fs::create_dir_all(&out_dir).expect("create OUT_DIR/texture_noise");
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    println!("cargo::rerun-if-changed=build.rs");

    let build_time = modified(&manifest_dir.join("build.rs"));
    let mut source_times = Vec::with_capacity(ASSETS.len());
    let mut stale: Vec<usize> = Vec::new();
    for (index, name) in ASSETS.iter().enumerate() {
        let src = src_dir.join(name);
        println!("cargo::rerun-if-changed={}", src.display());
        let source_time = modified(&src);
        let dst = out_dir.join(format!("{name}.deflate"));
        if !fresh_output(source_time, &dst) {
            stale.push(index);
        }
        source_times.push(source_time);
    }

    let wasm = target_arch == "wasm32";
    let resource_path = out_dir.join("futureox-noise-luts.v1.bin");
    let resource_fresh = !wasm
        && build_time.is_some_and(|build| {
            fresh_output(Some(build), &resource_path)
                && source_times
                    .iter()
                    .all(|source| fresh_output(*source, &resource_path))
        });
    if stale.is_empty() && (wasm || resource_fresh) {
        return;
    }

    let mut raw_assets: Vec<Option<Vec<u8>>> = (0..ASSETS.len()).map(|_| None).collect();
    let mut load = |index: usize| {
        if raw_assets[index].is_none() {
            let src = src_dir.join(ASSETS[index]);
            let raw = std::fs::read(&src)
                .unwrap_or_else(|e| panic!("read texture_noise asset {}: {e}", src.display()));
            raw_assets[index] = Some(raw);
        }
    };
    for &index in &stale {
        load(index);
    }
    if !wasm && !resource_fresh {
        for index in 0..ASSETS.len() {
            load(index);
        }
    }

    // Independent assets compress deterministically. Bound compression workers
    // by both the host parallelism and Cargo's job budget (`NUM_JOBS`) so a
    // clean build does not oversubscribe CPU or peak memory on shared hosts.
    let host_workers = std::thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1);
    let job_workers = std::env::var("NUM_JOBS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|&value| value > 0)
        .or_else(|| {
            std::env::var("CARGO_BUILD_JOBS")
                .ok()
                .and_then(|value| value.parse::<usize>().ok())
                .filter(|&value| value > 0)
        })
        .unwrap_or(host_workers);
    let workers = host_workers.min(job_workers).min(stale.len().max(1));
    if stale.len() > 1 && workers > 1 {
        let chunk_size = stale.len().div_ceil(workers);
        std::thread::scope(|scope| {
            for chunk in stale.chunks(chunk_size) {
                let raw_assets = &raw_assets;
                let out_dir = &out_dir;
                scope.spawn(move || {
                    for &index in chunk {
                        let raw = raw_assets[index].as_deref().expect("stale asset loaded");
                        compress_asset(raw, ASSETS[index], out_dir);
                    }
                });
            }
        });
    } else {
        for &index in &stale {
            let raw = raw_assets[index].as_deref().expect("stale asset loaded");
            compress_asset(raw, ASSETS[index], &out_dir);
        }
    }

    // Shape 2: the single read-only resource file with a SHA-256 manifest.
    // The WASM module never opens this filesystem resource; skip building the
    // ~30 MiB file and its SHA-256 manifest for wasm32 targets.
    if wasm || resource_fresh {
        return;
    }
    let raw_assets: Vec<&[u8]> = raw_assets
        .iter()
        .map(|raw| raw.as_deref().expect("resource asset loaded"))
        .collect();
    let header_bytes = 12 + ASSETS.len() * RECORD_BYTES;
    let payload_bytes: usize = raw_assets.iter().map(|raw| raw.len()).sum();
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
    let tmp = out_dir.join("futureox-noise-luts.v1.bin.tmp");
    std::fs::write(&tmp, &resource).unwrap_or_else(|e| panic!("write {}: {e}", tmp.display()));
    std::fs::rename(&tmp, &resource_path).unwrap_or_else(|e| {
        panic!(
            "rename {} -> {}: {e}",
            tmp.display(),
            resource_path.display()
        )
    });
}
