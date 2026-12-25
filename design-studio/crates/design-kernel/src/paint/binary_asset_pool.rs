//! Content-addressed SHA-256 binary asset pool (`asset://<64-hex-sha256>`).
//!
//! Eliminates +33% base64 Data-URI bloat and base64 encode/decode CPU overhead
//! for binary image payloads while staying strictly memory-bounded and
//! fail-closed (`AGENTS.md` Rules 2–5).

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;

pub const ASSET_URI_PREFIX: &str = "asset://";
pub const DEFAULT_MAX_POOL_BYTES: usize = 256 * 1024 * 1024;
pub const MAX_SINGLE_ASSET_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetPoolError {
    EmptyPayload,
    AssetTooLarge,
    PoolBudgetExceeded,
    InvalidAssetUri,
    AssetNotFound,
}

impl fmt::Display for AssetPoolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyPayload => write!(f, "Binary asset payload must be non-empty"),
            Self::AssetTooLarge => write!(f, "Binary asset exceeds single-asset byte limit"),
            Self::PoolBudgetExceeded => write!(f, "Binary asset pool memory budget exceeded"),
            Self::InvalidAssetUri => write!(f, "Invalid content-addressed asset URI"),
            Self::AssetNotFound => write!(f, "Content-addressed binary asset not found in pool"),
        }
    }
}

impl std::error::Error for AssetPoolError {}

#[inline]
pub fn is_asset_uri(uri: &str) -> bool {
    uri.starts_with(ASSET_URI_PREFIX)
}

pub fn parse_asset_hash_hex(uri: &str) -> Result<&str, AssetPoolError> {
    let hex = uri
        .strip_prefix(ASSET_URI_PREFIX)
        .ok_or(AssetPoolError::InvalidAssetUri)?;
    if hex.len() != 64 || !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(AssetPoolError::InvalidAssetUri);
    }
    Ok(hex)
}

pub fn compute_asset_uri(bytes: &[u8]) -> Arc<str> {
    let digest = Sha256::digest(bytes);
    let mut uri = String::with_capacity(ASSET_URI_PREFIX.len() + 64);
    uri.push_str(ASSET_URI_PREFIX);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut uri, "{b:02x}");
    }
    Arc::from(uri)
}

/// Deduplicated, content-addressed, byte-bounded binary asset store.
#[derive(Clone, Debug)]
pub struct BinaryAssetPool {
    entries: HashMap<Arc<str>, Arc<Vec<u8>>>,
    total_bytes: usize,
    max_bytes: usize,
}

impl Default for BinaryAssetPool {
    fn default() -> Self {
        Self::new()
    }
}

impl BinaryAssetPool {
    pub fn new() -> Self {
        Self::with_budget(DEFAULT_MAX_POOL_BYTES)
    }

    pub fn with_budget(max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes: max_bytes.min(DEFAULT_MAX_POOL_BYTES),
        }
    }

    /// Insert owned bytes, moving the `Vec<u8>` into an `Arc<Vec<u8>>` with zero
    /// copy and deduplicating identical payloads by SHA-256 hash.
    pub fn insert(&mut self, bytes: Vec<u8>) -> Result<Arc<str>, AssetPoolError> {
        self.insert_shared(Arc::new(bytes))
    }

    /// Insert an already-shared `Arc<Vec<u8>>` with zero byte copy.
    pub fn insert_shared(&mut self, bytes: Arc<Vec<u8>>) -> Result<Arc<str>, AssetPoolError> {
        if bytes.is_empty() {
            return Err(AssetPoolError::EmptyPayload);
        }
        if bytes.len() > MAX_SINGLE_ASSET_BYTES {
            return Err(AssetPoolError::AssetTooLarge);
        }
        let uri = compute_asset_uri(&bytes);
        if let Some((existing_uri, _)) = self.entries.get_key_value(&uri) {
            return Ok(Arc::clone(existing_uri));
        }
        let next_total = self
            .total_bytes
            .checked_add(bytes.len())
            .filter(|&n| n <= self.max_bytes)
            .ok_or(AssetPoolError::PoolBudgetExceeded)?;
        self.total_bytes = next_total;
        self.entries.insert(Arc::clone(&uri), bytes);
        Ok(uri)
    }

    pub fn resolve(&self, uri: &str) -> Result<&Arc<Vec<u8>>, AssetPoolError> {
        let _ = parse_asset_hash_hex(uri)?;
        self.entries.get(uri).ok_or(AssetPoolError::AssetNotFound)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::Images;
    use base64::Engine as _;

    // Minimal valid 1x1 red opaque PNG.
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0xF8,
        0xCF, 0xC0, 0xF0, 0x1F, 0x00, 0x05, 0x00, 0x01, 0xFF, 0x89, 0x99, 0x3D, 0x1D, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn binary_asset_pool_deduplicates_enforces_budget_and_matches_base64_decode_pixels() {
        let mut pool = BinaryAssetPool::with_budget(256);
        let uri1 = pool.insert(PNG_1X1.to_vec()).unwrap();
        let uri2 = pool.insert(PNG_1X1.to_vec()).unwrap();
        assert_eq!(uri1, uri2);
        assert!(Arc::ptr_eq(&uri1, &uri2));
        assert_eq!(pool.len(), 1);
        assert_eq!(pool.total_bytes(), PNG_1X1.len());

        // Over-budget insert fails closed without mutating pool.
        assert_eq!(
            pool.insert(vec![7u8; 300]).unwrap_err(),
            AssetPoolError::PoolBudgetExceeded
        );
        assert_eq!(pool.len(), 1);
        assert_eq!(
            pool.resolve("asset://not-a-sha256").unwrap_err(),
            AssetPoolError::InvalidAssetUri
        );

        // Images::image resolves `asset://<sha256>` directly from binary pool with
        // zero base64 encoding and exact pixel parity against `data:image/png;base64,...`.
        let mut pooled_images = Images::default();
        pooled_images.set_binary_asset_pool(Some(Arc::new(pool)));
        let pooled_surface = pooled_images.image(&uri1).unwrap();

        let data_uri = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(PNG_1X1)
        );
        let mut b64_images = Images::default();
        let b64_surface = b64_images.image(&data_uri).unwrap();

        assert_eq!(pooled_surface.rect, b64_surface.rect);
        assert_eq!(pooled_surface.pixels, b64_surface.pixels);
    }
}
