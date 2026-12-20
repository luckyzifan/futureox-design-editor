//! Disposable converted source windows. Source revisions and edit baselines
//! remain authoritative; this cache never publishes or owns authored changes.
use super::*;
use futureox_design_kernel::{scene::Document, scene_store};
use std::sync::{Arc, atomic::AtomicUsize};

struct Cached {
    path: PathBuf,
    descriptor: scene_store::Descriptor,
}
impl Drop for Cached {
    // A parallel conversion reader keeps its file until the last lease ends.
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}
type Key = (usize, usize);
#[derive(Default)]
pub(super) struct Windows {
    revision: Option<u64>,
    directory: Option<PathBuf>,
    entries: BTreeMap<Key, Arc<Cached>>,
    lru: VecDeque<Key>,
    retained_bytes: u64,
    pub conversions: u64,
    pub retained_reads: u64,
    #[cfg(test)]
    pub hits: usize,
}
impl Windows {
    #[cfg(test)]
    pub fn files(&self) -> Vec<PathBuf> {
        self.entries
            .values()
            .map(|entry| entry.path.clone())
            .collect()
    }
    fn clear(&mut self) {
        // Remove only files minted by this cache, never a source directory or
        // arbitrary contents introduced by another process.
        self.entries.clear();
        self.lru.clear();
        self.retained_bytes = 0;
        if let Some(path) = self.directory.take() {
            let _ = fs::remove_dir(path);
        }
    }
    fn begin(&mut self, revision: u64) {
        if self.revision != Some(revision) {
            self.clear();
            self.revision = Some(revision);
        }
    }
    fn touch(&mut self, key: Key) -> Option<Arc<Cached>> {
        let retained = self.entries.get(&key)?.clone();
        self.lru.retain(|old| *old != key);
        self.lru.push_back(key);
        Some(retained)
    }
    fn remove(&mut self, key: Key) {
        if let Some(old) = self.entries.remove(&key) {
            self.retained_bytes -= old.descriptor.bytes;
            self.lru.retain(|old| *old != key);
        }
    }
    fn retain(&mut self, key: Key, entry: Cached, limit: u64) {
        if entry.descriptor.bytes > limit {
            return;
        }
        self.remove(key);
        while self.retained_bytes.saturating_add(entry.descriptor.bytes) > limit
            || self.entries.len() >= 128
        {
            let Some(old) = self.lru.front().copied() else {
                break;
            };
            self.remove(old);
        }
        self.retained_bytes += entry.descriptor.bytes;
        self.lru.push_back(key);
        self.entries.insert(key, Arc::new(entry));
    }
    fn directory(&mut self, s: &Session) -> io::Result<&Path> {
        if self.directory.is_none() {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = s
                .directory
                .parent()
                .ok_or_else(|| io::Error::other("Source cache has no parent"))?
                .join(format!(
                    "converted-{}-{}-{}",
                    std::process::id(),
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_err(io::Error::other)?
                        .as_nanos(),
                    NEXT.fetch_add(1, Ordering::Relaxed)
                ));
            fs::create_dir(&path)?;
            self.directory = Some(path);
        }
        Ok(self.directory.as_deref().unwrap())
    }
}
impl Drop for Windows {
    fn drop(&mut self) {
        self.clear();
    }
}

fn read(entry: &Cached, cancel: &AtomicBool) -> Result<(Document, Vec<String>)> {
    scene_store::Reader::open(&entry.path, &entry.descriptor, cancel)
        .and_then(|reader| reader.into_document(cancel))
        .map_err(issue)
}
fn write(
    path: &Path,
    generation: &str,
    doc: &Document,
    warnings: &[String],
    cancel: &AtomicBool,
) -> io::Result<Cached> {
    let descriptor = scene_store::write(path, generation, doc, warnings, cancel)?;
    Ok(Cached {
        path: path.into(),
        descriptor,
    })
}

pub(super) fn convert(
    s: &Session,
    p: usize,
    n: usize,
    cancel: &AtomicBool,
    context: &projection::SketchContext,
) -> Result<(Document, Vec<String>)> {
    check_cancel(cancel).map_err(issue)?;
    let cached = {
        let mut cache = s.converted_windows.lock().map_err(issue)?;
        cache.begin(s.revision);
        cache.touch((p, n))
    };
    if let Some(cached) = cached {
        match read(&cached, cancel) {
            Ok(value) => {
                let mut cache = s.converted_windows.lock().map_err(issue)?;
                cache.retained_reads += 1;
                #[cfg(test)]
                {
                    cache.hits += 1;
                }
                return Ok(value);
            }
            Err(_) => {
                check_cancel(cancel).map_err(issue)?;
                let mut cache = s.converted_windows.lock().map_err(issue)?;
                if cache
                    .entries
                    .get(&(p, n))
                    .is_some_and(|e| Arc::ptr_eq(e, &cached))
                {
                    cache.remove((p, n));
                }
            }
        }
    }
    let (document, warnings) = projection::sketch_window_in(
        s,
        p,
        n,
        projection::CONVERSION_WINDOW_LIMIT,
        context,
        cancel,
    )?;
    check_cancel(cancel).map_err(issue)?;
    s.converted_windows.lock().map_err(issue)?.conversions += 1;
    let path = {
        let mut cache = s.converted_windows.lock().map_err(issue)?;
        cache
            .directory(s)
            .ok()
            .map(|directory| directory.join(format!("{p}-{n}-{}.scene", crate::unique_id())))
    };
    if let Some(path) = path {
        let generation = format!(
            "{}:{}:{}:{p}:{n}",
            s.owner.document_id, s.owner.session_epoch, s.revision
        );
        if let Ok(entry) = write(&path, &generation, &document, &warnings, cancel) {
            check_cancel(cancel).map_err(issue)?;
            let limit = (futureox_design_kernel::capacity::memory_budget_bytes() / 4)
                .min(512 * 1024 * 1024);
            s.converted_windows
                .lock()
                .map_err(issue)?
                .retain((p, n), entry, limit);
        }
    }
    check_cancel(cancel).map_err(issue)?;
    Ok((document, warnings))
}

#[cfg(test)]
mod tests {
    use super::{Cached, Windows, fs, scene_store};
    #[test]
    fn viewport_eviction_is_byte_bounded_and_readers_keep_their_files() {
        let root = std::env::temp_dir().join(crate::unique_id());
        fs::create_dir(&root).unwrap();
        let cache_file = |i: u32, bytes: u64| {
            let path = root.join(i.to_string());
            fs::write(&path, [0u8; 8]).unwrap();
            Cached {
                path,
                descriptor: scene_store::Descriptor {
                    generation: i.to_string(),
                    document_id: String::new(),
                    nodes: 1,
                    bytes,
                    footer_hash: [0; 32],
                },
            }
        };
        let mut windows = Windows::default();
        windows.begin(1);
        windows.retain((0, 1), cache_file(1, 8), 16);
        windows.retain((0, 2), cache_file(2, 8), 16);
        let reader = windows.touch((0, 1)).unwrap();
        windows.retain((0, 3), cache_file(3, 8), 16);
        assert!(!root.join("2").exists());
        windows.retain((0, 4), cache_file(4, 32), 16);
        assert!(!root.join("4").exists());
        assert_eq!(windows.retained_bytes, 16);
        windows.begin(2);
        assert_eq!(windows.retained_bytes, 0);
        assert!(reader.path.exists());
        drop(reader);
        fs::remove_dir(root).unwrap();
    }
}
