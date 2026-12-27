use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
const MAX_PIPELINE_JOURNAL_BYTES: usize = 64 * 1024;

/// Safe, bounded, content-free host journal recording which lazy shader modes
/// have compiled for this `(adapter, driver, compiler, shader_digest)` tuple.
/// Keeps `design-gpu` strictly `#![forbid(unsafe_code)]` while giving the host
/// deterministic per-compiler cache keying across runs.
pub(super) struct PipelineCompileJournal {
    path: PathBuf,
    dirty: std::cell::Cell<bool>,
    #[cfg(windows)]
    startup: std::cell::Cell<Option<(std::time::Instant, wgpu::Backend)>>,
    entries: std::cell::RefCell<std::collections::BTreeMap<String, u64>>,
}

impl PipelineCompileJournal {
    pub(super) fn open(path: PathBuf) -> Self {
        let entries = load_pipeline_journal(&path).unwrap_or_default();
        Self {
            path,
            dirty: std::cell::Cell::new(false),
            #[cfg(windows)]
            startup: Default::default(),
            entries: std::cell::RefCell::new(entries),
        }
    }

    pub(super) fn record(&self, label: &str, elapsed: Duration) {
        let mut entries = self.entries.borrow_mut();
        if entries.len() < 512 || entries.contains_key(label) {
            entries.insert(label.to_owned(), elapsed.as_millis() as u64);
            self.dirty.set(true);
        }
        drop(entries);
        // NTFS/antivirus can stall a draw for each create/rename. Windows
        // batches the timing journal once per frame and on device shutdown.
        if !cfg!(windows) {
            self.persist();
        }
    }

    #[cfg(windows)]
    pub(super) fn arm_first_submit(&self, start: std::time::Instant, api: wgpu::Backend) {
        self.startup.set(Some((start, api)));
    }

    #[cfg(windows)]
    pub(super) fn first_submit(&self, compile: Duration) {
        if let Some((start, api)) = self.startup.take() {
            let (total, lazy) = match api {
                wgpu::Backend::Vulkan => ("vk_first_submit", "vk_lazy_before_submit"),
                wgpu::Backend::Dx12 => ("dx12_first_submit", "dx12_lazy_before_submit"),
                _ => return,
            };
            self.record(total, start.elapsed());
            self.record(lazy, compile);
        }
    }

    pub(super) fn persist(&self) {
        if cfg!(windows) && !self.dirty.replace(false) {
            return;
        }
        let Ok(data) = serde_json::to_vec(&*self.entries.borrow()) else {
            return;
        };
        if data.is_empty() || data.len() > MAX_PIPELINE_JOURNAL_BYTES {
            return;
        }
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = self
            .path
            .with_extension(format!("tmp.{}", std::process::id()));
        if std::fs::write(&tmp, &data).is_ok() && std::fs::rename(&tmp, &self.path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

impl Drop for PipelineCompileJournal {
    fn drop(&mut self) {
        self.persist();
    }
}

pub(super) fn pipeline_cache_filename(
    vendor: u32,
    device: u32,
    backend: wgpu::Backend,
    driver: &str,
    driver_info: &str,
    shader_compiler: Option<&str>,
    shader_parts: &[&str],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(vendor.to_le_bytes());
    hasher.update(device.to_le_bytes());
    hasher.update(format!("{backend:?}").as_bytes());
    hasher.update(b"\0");
    hasher.update(driver.as_bytes());
    hasher.update(b"\0");
    hasher.update(driver_info.as_bytes());
    hasher.update(b"\0");
    if let Some(compiler) = shader_compiler {
        hasher.update(compiler.as_bytes());
    }
    for part in shader_parts {
        hasher.update(b"\0");
        hasher.update(part.as_bytes());
    }
    let digest = hasher.finalize();
    let hex = futureox_design_foundation::hex::encode_lower(&digest[..8]);
    format!("pipeline-cache-{hex}.json")
}

fn load_pipeline_journal(path: &Path) -> Option<std::collections::BTreeMap<String, u64>> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > MAX_PIPELINE_JOURNAL_BYTES as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}
