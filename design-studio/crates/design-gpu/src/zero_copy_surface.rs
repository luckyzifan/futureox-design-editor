//! Phase 3B Zero-Copy GPU-to-GPU Direct Surface Presentation, Apple Silicon MSL
//! Tile-Memory Policy, and Bounded Content-Free Pipeline Binary Disk Cache.
//!
//! Safety & policy contract (`#![forbid(unsafe_code)]`, `AGENTS.md` Rules 2–5):
//! - All native OS/Metal/D3D12/DMA-BUF FFI stays isolated inside
//!   `futureox-design-native-accel`.
//! - Both `DESIGN_GPU_DIRECT_SURFACE=1` and `DESIGN_GPU_MSL_TILE_BLEND=1` are
//!   strictly host opt-in with default-OFF negative controls and unconditionally
//!   reject exact export, PNG readback, and HDR lanes.
//! - The binary PSO disk cache is content-free (keyed only by SHA-256 hex),
//!   memory/disk bounded, and atomic via write-temp-rename.

use sha2::{Digest, Sha256};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

pub const DIRECT_SURFACE_ENV: &str = "DESIGN_GPU_DIRECT_SURFACE";
pub const MSL_TILE_BLEND_ENV: &str = "DESIGN_GPU_MSL_TILE_BLEND";
pub const MAX_PIPELINE_CACHE_BLOB_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_PIPELINE_CACHE_ENTRIES: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectSurfacePurpose {
    InteractivePresent,
    ExactExport,
    Readback,
    Hdr,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DirectSurfacePolicy {
    pub direct_surface_opt_in: bool,
    pub msl_tile_blend_opt_in: bool,
}

impl DirectSurfacePolicy {
    pub fn from_host_env() -> Self {
        Self::from_env_values(
            std::env::var(DIRECT_SURFACE_ENV).ok().as_deref(),
            std::env::var(MSL_TILE_BLEND_ENV).ok().as_deref(),
        )
    }

    pub fn from_env_values(direct_surface: Option<&str>, msl_tile_blend: Option<&str>) -> Self {
        Self {
            direct_surface_opt_in: direct_surface == Some("1"),
            msl_tile_blend_opt_in: msl_tile_blend == Some("1"),
        }
    }

    pub fn allows_direct_surface(self, purpose: DirectSurfacePurpose) -> bool {
        self.direct_surface_opt_in && purpose == DirectSurfacePurpose::InteractivePresent
    }

    pub fn allows_msl_tile_blend(self, purpose: DirectSurfacePurpose) -> bool {
        self.msl_tile_blend_opt_in && purpose == DirectSurfacePurpose::InteractivePresent
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PipelineCacheError {
    InvalidKey,
    BlobTooLarge,
    EntryBudgetExceeded,
    IoFailed,
}

impl fmt::Display for PipelineCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidKey => write!(f, "Pipeline cache key must be non-empty"),
            Self::BlobTooLarge => write!(f, "Pipeline cache blob exceeds bounded size limit"),
            Self::EntryBudgetExceeded => write!(f, "Pipeline cache entry limit reached"),
            Self::IoFailed => write!(f, "Pipeline binary cache I/O failed"),
        }
    }
}

impl std::error::Error for PipelineCacheError {}

/// Content-free, SHA-256-keyed, atomic binary PSO disk cache suitable for
/// DX12 (`D3D12_CACHED_PIPELINE_STATE`), Metal binary archives, and Vulkan
/// `VkPipelineCache` blobs.
pub struct PipelineBinaryDiskCache {
    dir: PathBuf,
    max_entries: usize,
    max_blob_bytes: usize,
}

impl PipelineBinaryDiskCache {
    pub fn new(dir: impl AsRef<Path>) -> Self {
        Self {
            dir: dir.as_ref().to_path_buf(),
            max_entries: MAX_PIPELINE_CACHE_ENTRIES,
            max_blob_bytes: MAX_PIPELINE_CACHE_BLOB_BYTES,
        }
    }

    pub fn with_bounds(dir: impl AsRef<Path>, max_entries: usize, max_blob_bytes: usize) -> Self {
        Self {
            dir: dir.as_ref().to_path_buf(),
            max_entries: max_entries.clamp(1, MAX_PIPELINE_CACHE_ENTRIES),
            max_blob_bytes: max_blob_bytes.clamp(64, MAX_PIPELINE_CACHE_BLOB_BYTES),
        }
    }

    /// Derive a content-free 64-char SHA-256 cache key from adapter fingerprint,
    /// backend tag, and shader/state descriptor bytes.
    pub fn compute_key(adapter_tag: &str, backend_tag: &str, descriptor_bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(b"futureox-pso-v1\0");
        hasher.update(adapter_tag.as_bytes());
        hasher.update(b"\0");
        hasher.update(backend_tag.as_bytes());
        hasher.update(b"\0");
        hasher.update(descriptor_bytes);
        let digest = hasher.finalize();
        let mut hex = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write as _;
            let _ = write!(&mut hex, "{b:02x}");
        }
        hex
    }

    fn entry_path(&self, key_hex: &str) -> Result<PathBuf, PipelineCacheError> {
        if key_hex.len() != 64 || !key_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(PipelineCacheError::InvalidKey);
        }
        Ok(self.dir.join(format!("{key_hex}.pso")))
    }

    pub fn load(&self, key_hex: &str) -> Result<Option<Vec<u8>>, PipelineCacheError> {
        let path = self.entry_path(key_hex)?;
        let meta = match fs::metadata(&path) {
            Ok(m) => m,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(PipelineCacheError::IoFailed),
        };
        if meta.len() as usize > self.max_blob_bytes {
            return Err(PipelineCacheError::BlobTooLarge);
        }
        fs::read(&path)
            .map(Some)
            .map_err(|_| PipelineCacheError::IoFailed)
    }

    pub fn store(&self, key_hex: &str, blob: &[u8]) -> Result<(), PipelineCacheError> {
        if blob.is_empty() || blob.len() > self.max_blob_bytes {
            return Err(PipelineCacheError::BlobTooLarge);
        }
        let target = self.entry_path(key_hex)?;
        fs::create_dir_all(&self.dir).map_err(|_| PipelineCacheError::IoFailed)?;
        if !target.exists() {
            let count = fs::read_dir(&self.dir)
                .map_err(|_| PipelineCacheError::IoFailed)?
                .filter_map(Result::ok)
                .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("pso"))
                .count();
            if count >= self.max_entries {
                return Err(PipelineCacheError::EntryBudgetExceeded);
            }
        }
        let tmp = self
            .dir
            .join(format!(".{key_hex}.{}.tmp", std::process::id()));
        fs::write(&tmp, blob).map_err(|_| PipelineCacheError::IoFailed)?;
        fs::rename(&tmp, &target).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            PipelineCacheError::IoFailed
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use futureox_design_native_accel::zero_copy_surface::{
    AppleMetalIoSurfaceTarget, TileBlendMode, ZeroCopySurfaceError,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_surface_and_msl_tile_policies_default_off_and_reject_exact_lanes() {
        let def = DirectSurfacePolicy::from_env_values(None, None);
        assert!(!def.allows_direct_surface(DirectSurfacePurpose::InteractivePresent));
        assert!(!def.allows_msl_tile_blend(DirectSurfacePurpose::InteractivePresent));

        let on = DirectSurfacePolicy::from_env_values(Some("1"), Some("1"));
        assert!(on.allows_direct_surface(DirectSurfacePurpose::InteractivePresent));
        assert!(on.allows_msl_tile_blend(DirectSurfacePurpose::InteractivePresent));
        for exact in [
            DirectSurfacePurpose::ExactExport,
            DirectSurfacePurpose::Readback,
            DirectSurfacePurpose::Hdr,
        ] {
            assert!(!on.allows_direct_surface(exact));
            assert!(!on.allows_msl_tile_blend(exact));
        }
    }

    #[test]
    fn pipeline_binary_disk_cache_is_atomic_bounded_and_content_free() {
        let dir =
            std::env::temp_dir().join(format!("futureox-pso-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let cache = PipelineBinaryDiskCache::with_bounds(&dir, 2, 1024);

        let key1 = PipelineBinaryDiskCache::compute_key("apple-m2", "metal", b"shader-a");
        let key2 = PipelineBinaryDiskCache::compute_key("apple-m2", "metal", b"shader-b");
        let key3 = PipelineBinaryDiskCache::compute_key("apple-m2", "metal", b"shader-c");
        assert_eq!(key1.len(), 64);
        assert_ne!(key1, key2);

        assert_eq!(cache.load(&key1).unwrap(), None);
        cache.store(&key1, b"PSO-BINARY-A").unwrap();
        assert_eq!(
            cache.load(&key1).unwrap().as_deref(),
            Some(&b"PSO-BINARY-A"[..])
        );

        assert_eq!(
            cache.store("not-hex", b"x").unwrap_err(),
            PipelineCacheError::InvalidKey
        );
        assert_eq!(
            cache.store(&key2, &vec![0u8; 2048]).unwrap_err(),
            PipelineCacheError::BlobTooLarge
        );

        cache.store(&key2, b"PSO-BINARY-B").unwrap();
        assert_eq!(
            cache.store(&key3, b"PSO-BINARY-C").unwrap_err(),
            PipelineCacheError::EntryBudgetExceeded
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn safe_design_gpu_wrapper_drives_metal_iosurface_tile_blend() {
        let policy = DirectSurfacePolicy::from_env_values(Some("1"), Some("1"));
        assert!(policy.allows_direct_surface(DirectSurfacePurpose::InteractivePresent));
        assert!(policy.allows_msl_tile_blend(DirectSurfacePurpose::InteractivePresent));
        let mut target = AppleMetalIoSurfaceTarget::create_rgba8(16, 16).unwrap();
        assert_ne!(target.surface_id(), 0);
        if target.supports_tile_memory() {
            target
                .render_tile_blend(
                    [0.5, 0.5, 0.5, 1.0],
                    [0.5, 0.5, 0.5, 1.0],
                    TileBlendMode::Multiply,
                )
                .unwrap();
            let rgba = target.readback_rgba8().unwrap();
            assert!(rgba[0].abs_diff(64) <= 1);
            assert_eq!(rgba[3], 255);
        }
    }
}
