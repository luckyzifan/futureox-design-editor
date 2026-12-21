//! Native read-only delivery of the 11 numeric LUTs.
//!
//! build.rs packages the raw tables into one resource file
//! (`futureox-noise-luts.v1.bin`) behind a SHA-256 manifest. Every native
//! process maps that single file read-only, so the OS page cache holds one
//! physical copy shared by the desktop roles without a per-process heap
//! allocation for the inflated tables. The resource is verified against the same published SHA-256
//! constants the WASM path's assets carry; any mismatch fails closed.
//!
//! Lookup order (first hit wins):
//! 1. beside the executable (`<exe dir>/futureox-noise-luts.v1.bin`);
//! 2. one directory up (`<exe dir>/../futureox-noise-luts.v1.bin`) — the dev
//!    `dist/` root and the packaged `Contents/Resources/` root, so the sidecar
//!    and `bin/` children share exactly one file;
//! 3. the crate's build output (`OUT_DIR/texture_noise/…`) — present on the
//!    build machine, covering `cargo test`, benches, and direct target runs.
//!
//! The resource is installed by atomic rename and never rewritten in place;
//! see `ReadOnlyMapping`'s safety contract in design-native-accel.

use crate::{LUT_BYTES, LUT_SHA256, RESIDUAL_ASSETS, clip_weight};
use futureox_design_native_accel::{ReadOnlyMapping, sha256_digest};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const RESOURCE_FILE: &str = "futureox-noise-luts.v1.bin";
const MAGIC: &[u8; 4] = b"FNL1";
const VERSION: u32 = 1;
pub const ASSET_COUNT: usize = 11;
const RECORD_BYTES: usize = 48;
const HEADER_BYTES: usize = 12 + ASSET_COUNT * RECORD_BYTES;
const RESOURCE_BYTES: usize = HEADER_BYTES + crate::TOTAL_MATH_BYTES + clip_weight::RESIDUAL_BYTES;

/// Canonical asset order; must match build.rs exactly.
const ASSET_NAMES: [&str; ASSET_COUNT] = [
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

struct Verified {
    mapping: ReadOnlyMapping,
    records: [(usize, usize); ASSET_COUNT],
}

static RESOURCE: OnceLock<Result<Option<Verified>, &'static str>> = OnceLock::new();
static SLICES: [OnceLock<Option<&'static [u8]>>; ASSET_COUNT] =
    [const { OnceLock::new() }; ASSET_COUNT];

/// A standalone executable can use its identical embedded tables when none
/// of the resource locations exist. A present invalid resource fails closed.
pub fn asset(index: usize) -> Option<&'static [u8]> {
    *SLICES[index].get_or_init(|| {
        let verified = RESOURCE
            .get_or_init(load)
            .as_ref()
            .unwrap_or_else(|reason| panic!("texture noise LUT resource unavailable: {reason}"))
            .as_ref()?;
        let (offset, len) = verified.records[index];
        Some(&verified.mapping.bytes()[offset..offset + len])
    })
}

fn candidate_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        paths.push(dir.join(RESOURCE_FILE));
        if let Some(parent) = dir.parent() {
            paths.push(parent.join(RESOURCE_FILE));
        }
    }
    paths.push(
        Path::new(env!("OUT_DIR"))
            .join("texture_noise")
            .join(RESOURCE_FILE),
    );
    paths
}

fn load() -> Result<Option<Verified>, &'static str> {
    for path in candidate_paths() {
        let Some(mapping) = ReadOnlyMapping::open(&path, RESOURCE_BYTES as u64)
            .map_err(|_| "resource is unreadable or has the wrong type or size")?
        else {
            continue;
        };
        let records = validate(mapping.bytes())?;
        return Ok(Some(Verified { mapping, records }));
    }
    Ok(None)
}

/// The published SHA-256 for each asset, from the same constants the WASM
/// assets and backend upload contracts use (single source of truth).
fn expected_sha256(index: usize) -> &'static str {
    match index {
        0 => LUT_SHA256,
        10 => clip_weight::RESIDUAL_SHA256,
        _ => RESIDUAL_ASSETS
            .iter()
            .find(|asset| asset.name == ASSET_NAMES[index])
            .map(|asset| asset.sha256)
            .expect("every residual asset publishes a SHA-256"),
    }
}

fn hex(bytes: &[u8]) -> String {
    futureox_design_foundation::hex::encode_lower(bytes)
}

/// Parse and verify the resource manifest. Pure over the mapped bytes so the
/// failure modes are unit-testable without touching the shared file.
fn validate(bytes: &[u8]) -> Result<[(usize, usize); ASSET_COUNT], &'static str> {
    if bytes.len() < HEADER_BYTES || &bytes[..4] != MAGIC {
        return Err("bad magic or truncated header");
    }
    let version = u32::from_le_bytes(bytes[4..8].try_into().expect("header version"));
    let count = u32::from_le_bytes(bytes[8..12].try_into().expect("header count"));
    if version != VERSION || count as usize != ASSET_COUNT {
        return Err("unsupported resource version or asset count");
    }
    let mut records = [(0usize, 0usize); ASSET_COUNT];
    let mut expected_offset = HEADER_BYTES;
    for (index, record) in records.iter_mut().enumerate() {
        let base = 12 + index * RECORD_BYTES;
        let raw = &bytes[base..base + RECORD_BYTES];
        let offset = usize::try_from(u64::from_le_bytes(raw[0..8].try_into().expect("offset")))
            .map_err(|_| "manifest offset overflow")?;
        let len = usize::try_from(u64::from_le_bytes(raw[8..16].try_into().expect("length")))
            .map_err(|_| "manifest length overflow")?;
        let manifest_sha = &raw[16..48];
        let end = offset.checked_add(len).ok_or("manifest offset overflow")?;
        if offset != expected_offset || len == 0 || end > bytes.len() {
            return Err("manifest layout is not a dense in-bounds concatenation");
        }
        let payload = &bytes[offset..end];
        let digest = sha256_digest(payload);
        if &digest[..] != manifest_sha {
            return Err("payload does not match the manifest SHA-256");
        }
        if hex(&digest) != expected_sha256(index) {
            return Err("payload does not match the published asset SHA-256");
        }
        // Published length contracts, where they exist.
        if index == 0 && len != LUT_BYTES {
            return Err("sine table length differs from LUT_BYTES");
        }
        if index == 10 && len != clip_weight::RESIDUAL_BYTES {
            return Err("clip residual length differs from RESIDUAL_BYTES");
        }
        *record = (offset, len);
        expected_offset = end;
    }
    if expected_offset != bytes.len() {
        return Err("resource carries trailing bytes after the last asset");
    }
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    /// Raw authored sources, embedded only into the test binary.
    const RAW: [&[u8]; ASSET_COUNT] = [
        include_bytes!("sine-q19.bin"),
        include_bytes!("q22-complete-residual-3bit.bin"),
        include_bytes!("gradient-low-q25-3bit.bin"),
        include_bytes!("coordinate-low-q22-3bit.bin"),
        include_bytes!("coordinate-composed-q22-3bit.bin"),
        include_bytes!("positive-exponent--2-3bit.bin"),
        include_bytes!("positive-exponent--1-3bit.bin"),
        include_bytes!("positive-exponent-0-3bit.bin"),
        include_bytes!("positive-exponent-1-3bit.bin"),
        include_bytes!("rsqrt-residual.bin"),
        include_bytes!("clip-residual-4bit.bin"),
    ];

    #[test]
    fn mapped_resource_is_bit_identical_to_authored_sources_and_wasm_deflate() {
        for index in 0..ASSET_COUNT {
            let mapped = asset(index).expect("Cargo publishes the mapped resource");
            assert_eq!(
                mapped, RAW[index],
                "asset {index} differs from the authored source"
            );
            // The WASM path inflates these same deflate streams; equality here
            // proves the native mapping and the WASM fallback agree byte-for-byte.
            let compressed: &[u8] = match index {
                0 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/sine-q19.bin.deflate"
                )),
                1 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/q22-complete-residual-3bit.bin.deflate"
                )),
                2 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/gradient-low-q25-3bit.bin.deflate"
                )),
                3 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/coordinate-low-q22-3bit.bin.deflate"
                )),
                4 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/coordinate-composed-q22-3bit.bin.deflate"
                )),
                5 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/positive-exponent--2-3bit.bin.deflate"
                )),
                6 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/positive-exponent--1-3bit.bin.deflate"
                )),
                7 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/positive-exponent-0-3bit.bin.deflate"
                )),
                8 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/positive-exponent-1-3bit.bin.deflate"
                )),
                9 => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/rsqrt-residual.bin.deflate"
                )),
                _ => include_bytes!(concat!(
                    env!("OUT_DIR"),
                    "/texture_noise/clip-residual-4bit.bin.deflate"
                )),
            };
            let inflated =
                miniz_oxide::inflate::decompress_to_vec(compressed).expect("test deflate stream");
            assert_eq!(
                mapped,
                inflated.as_slice(),
                "asset {index} differs from the WASM deflate path"
            );
        }
    }

    /// Rebuild a valid in-memory resource from the raw sources.
    fn synthetic() -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&(ASSET_COUNT as u32).to_le_bytes());
        let mut offset = HEADER_BYTES as u64;
        for raw in RAW {
            out.extend_from_slice(&offset.to_le_bytes());
            out.extend_from_slice(&(raw.len() as u64).to_le_bytes());
            out.extend_from_slice(&Sha256::digest(raw));
            offset += raw.len() as u64;
        }
        for raw in RAW {
            out.extend_from_slice(raw);
        }
        out
    }

    #[test]
    fn validate_accepts_the_canonical_layout() {
        let bytes = synthetic();
        let records = validate(&bytes).expect("canonical resource");
        let mut offset = HEADER_BYTES;
        for (index, (off, len)) in records.iter().enumerate() {
            assert_eq!(*off, offset);
            assert_eq!(*len, RAW[index].len());
            offset += len;
        }
        assert_eq!(offset, bytes.len());
    }

    #[test]
    fn validate_fails_closed_on_corruption() {
        // Bad magic.
        let mut bytes = synthetic();
        bytes[0] = b'X';
        assert!(validate(&bytes).is_err());
        // Unsupported version.
        let mut bytes = synthetic();
        bytes[4] = 2;
        assert!(validate(&bytes).is_err());
        // Wrong asset count.
        let mut bytes = synthetic();
        bytes[8] = 10;
        assert!(validate(&bytes).is_err());
        // Truncated header.
        assert!(validate(&synthetic()[..HEADER_BYTES - 1]).is_err());
        // One flipped payload byte breaks the manifest SHA-256.
        let mut bytes = synthetic();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        assert!(validate(&bytes).is_err());
        // Trailing bytes are rejected.
        let mut bytes = synthetic();
        bytes.push(0);
        assert!(validate(&bytes).is_err());
        // A non-dense manifest (offset gap) is rejected.
        let mut bytes = synthetic();
        bytes[12] = bytes[12].wrapping_add(1);
        assert!(validate(&bytes).is_err());
    }
}
