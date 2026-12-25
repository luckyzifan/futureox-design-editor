use super::{Error, strip_image_ext};
use crate::paint::BinaryAssetPool;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
struct ActiveImportCaches {
    uri_cache: HashMap<(usize, usize), Option<Arc<str>>>,
    dims_cache: HashMap<(usize, usize), Option<(u32, u32)>>,
    validated: HashSet<(usize, usize, bool, bool)>,
    pool: Option<BinaryAssetPool>,
}

thread_local! {
    static IMPORT_CACHES: RefCell<Option<ActiveImportCaches>> = const { RefCell::new(None) };
    static EXPORT_POOL: RefCell<Option<Arc<BinaryAssetPool>>> = const { RefCell::new(None) };
}

/// RAII scope guard that enables per-import image validation, base64 data-URI,
/// and header-dimension memoization keyed by `(slice_ptr, slice_len)` for slices
/// borrowed from the immutable `FigImporter` storage during one `.fig` import.
/// Drops all cached entries on scope exit so nothing is retained globally.
pub(super) struct FigImportCacheGuard {
    prev: Option<ActiveImportCaches>,
}

impl FigImportCacheGuard {
    pub(super) fn enter() -> Self {
        let prev =
            IMPORT_CACHES.with(|slot| slot.borrow_mut().replace(ActiveImportCaches::default()));
        Self { prev }
    }

    pub(super) fn enter_pooled() -> Self {
        let prev = IMPORT_CACHES.with(|slot| {
            slot.borrow_mut().replace(ActiveImportCaches {
                pool: Some(BinaryAssetPool::new()),
                ..ActiveImportCaches::default()
            })
        });
        Self { prev }
    }

    pub(super) fn take_pool(&mut self) -> BinaryAssetPool {
        IMPORT_CACHES
            .with(|slot| slot.borrow_mut().as_mut().and_then(|c| c.pool.take()))
            .unwrap_or_default()
    }
}

pub(super) fn resolve_export_asset(uri: &str) -> Option<Vec<u8>> {
    EXPORT_POOL.with(|slot| {
        slot.borrow()
            .as_ref()
            .and_then(|pool| pool.resolve(uri).ok().map(|b| b.as_ref().clone()))
    })
}

pub fn export_fig_with_asset_pool(
    doc: &crate::scene::Document,
    page_id: Option<&str>,
    pool: Option<Arc<BinaryAssetPool>>,
) -> Result<Vec<u8>, Error> {
    with_export_asset_pool(pool, || match page_id {
        Some(pid) => super::export_fig_page(doc.clone(), pid),
        None => super::export_fig(doc),
    })
}

pub(super) fn with_export_asset_pool<R>(
    pool: Option<Arc<BinaryAssetPool>>,
    f: impl FnOnce() -> R,
) -> R {
    struct Reset(Option<Arc<BinaryAssetPool>>);
    impl Drop for Reset {
        fn drop(&mut self) {
            let prev = self.0.take();
            EXPORT_POOL.with(|slot| *slot.borrow_mut() = prev);
        }
    }
    let prev = EXPORT_POOL.with(|slot| std::mem::replace(&mut *slot.borrow_mut(), pool));
    let _reset = Reset(prev);
    f()
}

impl Drop for FigImportCacheGuard {
    fn drop(&mut self) {
        let prev = self.prev.take();
        IMPORT_CACHES.with(|slot| {
            *slot.borrow_mut() = prev;
        });
    }
}

pub(super) fn validate_embedded_cached(
    bytes: &[u8],
    display_p3: bool,
    allow_svg: bool,
) -> Result<(), Error> {
    let k = (bytes.as_ptr() as usize, bytes.len(), display_p3, allow_svg);
    let hit = IMPORT_CACHES.with(|slot| {
        slot.borrow()
            .as_ref()
            .is_some_and(|c| c.validated.contains(&k))
    });
    if hit {
        return Ok(());
    }
    crate::scene::validate_embedded_image_bytes(bytes, display_p3, allow_svg)
        .map_err(Error::Unsupported)?;
    IMPORT_CACHES.with(|slot| {
        if let Some(c) = slot.borrow_mut().as_mut() {
            c.validated.insert(k);
        }
    });
    Ok(())
}

pub(super) fn image_data_uri_cached(bytes: &[u8]) -> Option<Arc<str>> {
    let k = (bytes.as_ptr() as usize, bytes.len());
    let cached = IMPORT_CACHES.with(|slot| {
        slot.borrow()
            .as_ref()
            .and_then(|c| c.uri_cache.get(&k).cloned())
    });
    if let Some(hit) = cached {
        return hit;
    }
    let pooled = IMPORT_CACHES.with(|slot| {
        let mut borrow = slot.borrow_mut();
        let caches = borrow.as_mut()?;
        let pool = caches.pool.as_mut()?;
        crate::interop::try_sniff_image_mime(bytes)?;
        let uri = pool.insert(bytes.to_vec()).ok()?;
        caches.uri_cache.insert(k, Some(Arc::clone(&uri)));
        Some(uri)
    });
    if let Some(uri) = pooled {
        return Some(uri);
    }
    let encoded = crate::interop::try_image_data_uri(bytes).map(Arc::<str>::from);
    IMPORT_CACHES.with(|slot| {
        if let Some(c) = slot.borrow_mut().as_mut() {
            c.uri_cache.insert(k, encoded.clone());
        }
    });
    encoded
}

pub(super) fn image_dimensions_cached(bytes: &[u8]) -> Option<(u32, u32)> {
    let k = (bytes.as_ptr() as usize, bytes.len());
    let cached = IMPORT_CACHES.with(|slot| {
        slot.borrow()
            .as_ref()
            .and_then(|c| c.dims_cache.get(&k).copied())
    });
    if let Some(hit) = cached {
        return hit;
    }
    let dims = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.into_dimensions().ok())
        .filter(|&(w, h)| w > 0 && h > 0);
    IMPORT_CACHES.with(|slot| {
        if let Some(c) = slot.borrow_mut().as_mut() {
            c.dims_cache.insert(k, dims);
        }
    });
    dims
}

/// Extract all `images/*` entries from a `.fig` ZIP archive with zero byte
/// clones across exact, lowercased, and extension-stripped alias keys.
pub(super) fn take_archive_images_shared(
    files: BTreeMap<String, Vec<u8>>,
) -> BTreeMap<String, Arc<Vec<u8>>> {
    let mut out = BTreeMap::new();
    for (name, data) in files {
        let rest = if name.len() > 7 && name[..7].eq_ignore_ascii_case("images/") {
            &name[7..]
        } else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }
        // Arc::new(data) moves the Vec<u8> allocation without copying bytes.
        let shared = Arc::new(data);
        let lower = rest.to_ascii_lowercase();
        let stem = strip_image_ext(&lower).to_string();
        if stem != lower {
            out.entry(stem).or_insert_with(|| Arc::clone(&shared));
        }
        if lower != rest {
            out.entry(lower).or_insert_with(|| Arc::clone(&shared));
        }
        out.insert(rest.to_owned(), shared);
    }
    out
}
