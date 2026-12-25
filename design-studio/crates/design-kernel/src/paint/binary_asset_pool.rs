//! Content-addressed SHA-256 binary asset pool (`asset://<64-hex-sha256>`).
//!
//! Eliminates +33% base64 Data-URI bloat and base64 encode/decode CPU overhead
//! for binary image payloads while staying strictly memory-bounded and
//! fail-closed (`AGENTS.md` Rules 2–5).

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
    let digest = futureox_design_native_accel::sha256_digest(bytes);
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

    /// Materialize a pooled `asset://<sha256>` URI into a portable `data:image/...;base64,...`
    /// URI solely for portable `.fd`/JSON/external exports.
    pub fn materialize_data_uri(&self, uri: &str) -> Result<String, AssetPoolError> {
        let bytes = self.resolve(uri)?;
        crate::interop::try_image_data_uri(bytes).ok_or(AssetPoolError::InvalidAssetUri)
    }
}

/// Replace all `asset://<sha256>` paint URIs in `doc` with portable base64 data URIs.
pub fn materialize_document_assets(
    doc: &mut crate::scene::Document,
    pool: &BinaryAssetPool,
) -> Result<usize, AssetPoolError> {
    let mut cache: HashMap<Arc<str>, Arc<str>> = HashMap::new();
    let mut replaced = 0usize;
    for node in doc.nodes.values_mut() {
        for paint in node
            .fills
            .iter_mut()
            .chain(node.strokes.iter_mut().map(|s| &mut s.paint))
        {
            if let Some(uri) = paint.image.as_ref().filter(|u| is_asset_uri(u)).cloned() {
                let data_uri = if let Some(cached) = cache.get(&uri) {
                    Arc::clone(cached)
                } else {
                    let built: Arc<str> = Arc::from(pool.materialize_data_uri(&uri)?);
                    cache.insert(Arc::clone(&uri), Arc::clone(&built));
                    built
                };
                paint.image = Some(data_uri);
                replaced += 1;
            }
        }
    }
    Ok(replaced)
}

/// Intern embedded `data:image/...;base64,...` paint URIs in `doc` into `pool`,
/// replacing them with compact `asset://<sha256>` references for zero-clone decoding.
pub fn intern_document_images(
    doc: &mut crate::scene::Document,
    pool: &mut BinaryAssetPool,
) -> Result<usize, AssetPoolError> {
    let mut seen: HashMap<Arc<str>, Arc<str>> = HashMap::new();
    let mut interned = 0usize;
    for node in doc.nodes.values_mut() {
        for paint in node
            .fills
            .iter_mut()
            .chain(node.strokes.iter_mut().map(|s| &mut s.paint))
        {
            let Some(uri) = paint.image.as_ref().filter(|u| u.starts_with("data:image/")).cloned()
            else {
                continue;
            };
            if let Some(existing) = seen.get(&uri) {
                paint.image = Some(Arc::clone(existing));
                interned += 1;
                continue;
            }
            let Some((_, b64)) = uri.split_once(";base64,") else {
                continue;
            };
            let Ok(bytes) = crate::data_uri::decode_base64_exact(b64) else {
                continue;
            };
            if bytes.is_empty() || bytes.len() > MAX_SINGLE_ASSET_BYTES {
                continue;
            }
            let asset_uri = pool.insert(bytes)?;
            seen.insert(uri, Arc::clone(&asset_uri));
            paint.image = Some(asset_uri);
            interned += 1;
        }
    }
    Ok(interned)
}

/// Validate that every `asset://` image URI in `doc` resolves inside the
/// host-owned `pool` and passes embedded raster image admission.
pub fn validate_pooled_document_assets(
    doc: &crate::scene::Document,
    pool: &BinaryAssetPool,
) -> Result<(), String> {
    let display_p3 = doc
        .color_management
        .is_some_and(|c| c.document_space == crate::color::ColorSpace::DisplayP3);
    let mut checked: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for node in doc.nodes.values() {
        for paint in node
            .fills
            .iter()
            .chain(node.strokes.iter().map(|s| &s.paint))
        {
            if let Some(uri) = paint.image.as_deref().filter(|u| is_asset_uri(u)) {
                if paint.kind != "image" {
                    return Err("Asset image URI requires image paint".into());
                }
                if checked.insert(uri) {
                    let bytes = pool.resolve(uri).map_err(|e| e.to_string())?;
                    crate::scene::validate_embedded_image_bytes(bytes, display_p3, false)?;
                }
            }
        }
    }
    Ok(())
}

impl crate::Engine {
    /// Attach or detach a host-bounded [`BinaryAssetPool`] for zero-clone
    /// `asset://<sha256>` image decoding.
    pub fn set_binary_asset_pool(&mut self, pool: Option<Arc<BinaryAssetPool>>) {
        self.images.set_binary_asset_pool(pool);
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

    #[test]
    fn binary_asset_pool_roundtrips_document_and_beats_base64_path() {
        let mut raw_png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut raw_png, 128, 128);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut writer = enc.write_header().unwrap();
            let mut state = 0x1234_5678u32;
            let pixels: Vec<u8> = (0..128 * 128 * 4)
                .map(|_| {
                    state ^= state << 13;
                    state ^= state >> 17;
                    state ^= state << 5;
                    (state & 0xff) as u8
                })
                .collect();
            writer.write_image_data(&pixels).unwrap();
        }
        let mut pool = BinaryAssetPool::new();
        let asset_uri = pool.insert(raw_png).unwrap();
        let data_uri = pool.materialize_data_uri(&asset_uri).unwrap();
        assert!(data_uri.starts_with("data:image/png;base64,"));
        assert!(asset_uri.len() * 100 < data_uri.len());

        // Test interning + Engine attachment + fig export/pooled-import roundtrip!
        let mut doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 20,
            "id": "pool-doc",
            "name": "pool-doc",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["r1"]}],
            "nodes": {
                "r1": {
                    "id": "r1",
                    "kind": "rectangle",
                    "width": 128,
                    "height": 128,
                    "fills": [{"kind": "image", "color": "#000000", "image": data_uri.as_str(), "fit": "cover"}]
                }
            }
        }))
        .unwrap();
        let mut doc_pool = BinaryAssetPool::new();
        assert_eq!(intern_document_images(&mut doc, &mut doc_pool).unwrap(), 1);
        validate_pooled_document_assets(&doc, &doc_pool).unwrap();
        let interned_uri = doc.nodes.get("r1").unwrap().fills[0].image.as_deref().unwrap();
        assert!(is_asset_uri(interned_uri));
        let doc_pool = Arc::new(doc_pool);
        let mut engine = crate::Engine::new();
        engine.set_binary_asset_pool(Some(Arc::clone(&doc_pool)));
        let fig_bytes = crate::fig::export_fig_with_asset_pool(&doc, None, Some(Arc::clone(&doc_pool))).unwrap();
        let (reimported, reimported_pool) = crate::fig::import_fig_native_pooled(&fig_bytes).unwrap();
        assert!(!reimported_pool.is_empty());
        let has_asset = reimported
            .nodes
            .values()
            .any(|n| n.fills.iter().any(|f| f.image.as_deref().is_some_and(is_asset_uri)));
        assert!(has_asset, "pooled .fig import must emit asset://<sha256> URIs");
        let mut materialized = doc.clone();
        assert_eq!(materialize_document_assets(&mut materialized, &doc_pool).unwrap(), 1);
        assert_eq!(materialized.nodes.get("r1").unwrap().fills[0].image.as_deref(), Some(data_uri.as_str()));

        let pool = Arc::new(pool);
        let t_b64 = std::time::Instant::now();
        for _ in 0..40 {
            let mut imgs = Images::default();
            let _ = imgs.image(&data_uri).unwrap();
        }
        let b64_ms = t_b64.elapsed().as_secs_f64() * 1000.0;
        let t_pool = std::time::Instant::now();
        for _ in 0..40 {
            let mut imgs = Images::default();
            imgs.set_binary_asset_pool(Some(Arc::clone(&pool)));
            let _ = imgs.image(&asset_uri).unwrap();
        }
        let pool_ms = t_pool.elapsed().as_secs_f64() * 1000.0;
        eprintln!(
            "BENCH_BINARY_ASSET_POOL_ZERO_CLONE b64_ms={b64_ms:.3} pool_ms={pool_ms:.3} speedup={:.2}x uri_b64_bytes={} uri_asset_bytes={}",
            b64_ms / pool_ms.max(0.001),
            data_uri.len(),
            asset_uri.len()
        );
        let mut a = Images::default();
        let mut b = Images::default();
        b.set_binary_asset_pool(Some(pool));
        let sa = a.image(&data_uri).unwrap();
        let sb = b.image(&asset_uri).unwrap();
        assert_eq!(sa.pixels, sb.pixels);
    }
}
