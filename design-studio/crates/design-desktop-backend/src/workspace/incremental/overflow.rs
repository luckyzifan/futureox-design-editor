//! An anonymous, disposable backing for admitted deltas that would exceed
//! the in-memory LRU. Persistence is still exclusively the SQLite transaction.
//! A backing is private to a consumed head. No snapshot can observe a partial
//! rewrite, and any abandoned file disappears with its last handle.
use super::{Cache, Image, STRIDE, Span};
use crate::workspace::{CachedDeltaHead, blocks, corrupt};
use crate::{Result, hash};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::Arc;

pub(super) struct Backing {
    file: File,
    size: usize,
    checks: Vec<String>,
}

impl Backing {
    fn create(bytes: &[u8]) -> Option<Self> {
        let mut file = tempfile::tempfile().ok()?;
        file.write_all(bytes).ok()?;
        Some(Self {
            file,
            size: bytes.len(),
            checks: bytes.chunks(STRIDE).map(hash).collect(),
        })
    }

    pub(super) fn update(&mut self, edits: &[(Span, Vec<u8>)]) -> bool {
        for (r, data) in edits {
            if r.end > self.size
                || data.len() != r.len()
                || self
                    .file
                    .seek(SeekFrom::Start(r.start as u64))
                    .and_then(|_| self.file.write_all(data))
                    .is_err()
            {
                return false;
            }
            for checksum in &mut self.checks[r.start / STRIDE..r.end.div_ceil(STRIDE)] {
                checksum.clear();
            }
        }
        true
    }

    // The consumed revision already verified every prefix page. After a
    // length-changing replacement only the shifted suffix needs new bytes
    // and checksums. A failed update drops the cache, never the transaction.
    pub(super) fn rewrite_suffix(&mut self, first: usize, bytes: &[u8]) -> bool {
        let Some(suffix) = bytes.get(first..) else {
            return false;
        };
        if first > self.size || bytes.len() > crate::workspace_snapshot::snapshot_byte_limit() {
            return false;
        }
        if bytes.len() > self.size {
            let growth = (bytes.len() - self.size) as u64;
            let Ok(free) = fs2::available_space(std::env::temp_dir()) else {
                return false;
            };
            if free < growth.saturating_mul(4).saturating_add(64 * 1024 * 1024) {
                return false;
            }
        }
        if self
            .file
            .seek(SeekFrom::Start(first as u64))
            .and_then(|_| self.file.write_all(suffix))
            .and_then(|_| self.file.set_len(bytes.len() as u64))
            .is_err()
        {
            return false;
        }
        self.size = bytes.len();
        self.checks.truncate(first / STRIDE);
        self.checks
            .resize_with(bytes.len().div_ceil(STRIDE), String::new);
        true
    }

    fn read(&mut self) -> Result<Arc<Vec<u8>>> {
        let bad = || corrupt("Invalid temporary workspace image");
        if self.size > crate::workspace_snapshot::snapshot_byte_limit()
            || self.file.metadata().map_err(|_| bad())?.len() != self.size as u64
            || self.checks.len() != self.size.div_ceil(STRIDE)
        {
            return Err(bad());
        }
        self.file.rewind().map_err(|_| bad())?;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(
                self.size
                    .saturating_add(4096)
                    .min(crate::workspace_snapshot::snapshot_byte_limit()),
            )
            .map_err(|_| bad())?;
        bytes.resize(self.size, 0);
        for (block, expected) in bytes.chunks_mut(STRIDE).zip(&self.checks) {
            self.file.read_exact(block).map_err(|_| bad())?;
            if hash(block) != *expected {
                return Err(bad());
            }
        }
        Ok(Arc::new(bytes))
    }
    fn charge(&self) -> usize {
        self.checks.capacity() * std::mem::size_of::<String>()
            + self.checks.iter().map(String::capacity).sum::<usize>()
    }
}

impl Image {
    fn park(&mut self) -> Option<usize> {
        if let Some(backing) = &mut self.backing {
            if backing.size != self.bytes.len() {
                return None;
            }
            for (check, data) in backing.checks.iter_mut().zip(self.bytes.chunks(STRIDE)) {
                if check.is_empty() {
                    *check = hash(data);
                }
            }
        } else {
            self.backing = Some(Backing::create(&self.bytes)?);
        }
        self.bytes = Arc::default();
        Some(self.backing.as_ref()?.charge())
    }

    fn resume(&mut self) -> Result<()> {
        if let Some(backing) = &mut self.backing {
            self.bytes = backing.read()?;
        }
        Ok(())
    }
}

impl Cache {
    pub(in crate::workspace) fn parked(&self) -> bool {
        self.private.backing.is_some()
    }

    pub(in crate::workspace) fn resume(&mut self, document: &mut serde_json::Value) -> Result<()> {
        self.private.resume()?;
        if let Some(public) = &mut self.public {
            public.resume()?;
        }
        if document.is_null() {
            let image = self.public.as_ref().unwrap_or(&self.private);
            *document = serde_json::from_slice(&image.bytes[image.body.clone()])
                .map_err(|_| corrupt("Temporary document failed validation"))?;
        }
        Ok(())
    }

    fn park(&mut self) -> Option<usize> {
        let needed = std::iter::once(&self.private)
            .chain(self.public.iter())
            .filter(|image| image.backing.is_none())
            .map(|image| image.bytes.len() as u64)
            .sum::<u64>();
        // Never spend the workspace's recovery reserve on an acceleration.
        if needed > 0
            && fs2::available_space(std::env::temp_dir()).ok()?
                < needed.saturating_mul(4).saturating_add(64 * 1024 * 1024)
        {
            return None;
        }
        let mut retained = self.private.park()?;
        if let Some(public) = &mut self.public {
            retained += public.park()?;
        }
        Some(self.charge().saturating_add(retained))
    }
}

impl CachedDeltaHead {
    fn metadata_charge(&self) -> usize {
        let mut total = self.directory.as_ref().map_or(0, blocks::Directory::bytes);
        for (path, (digest, _)) in &self.pointer_assets {
            total = total.saturating_add(path.capacity() + digest.capacity() + 128);
        }
        for (digest, _) in &self.verified_assets {
            total = total.saturating_add(digest.capacity() + 96);
        }
        total
    }

    pub(in crate::workspace) async fn fit(mut self, limit: usize) -> Option<(usize, Self)> {
        let meta = self.metadata_charge();
        let base = meta.saturating_add(self.encoded_size);
        let charge = base.saturating_add(self.encoding.as_ref().map_or(0, Cache::charge));
        if charge <= limit {
            if let Some(cache) = &mut self.encoding {
                cache.private.backing = None;
                if let Some(public) = &mut cache.public {
                    public.backing = None;
                }
            }
            return Some((charge, self));
        }
        if meta >= limit || self.encoding.is_none() {
            return None;
        }
        // Optional cache admission is after the durable commit. A temporary
        // storage failure simply leaves this revision cold on the next edit.
        tokio::task::spawn_blocking(move || {
            let bytes = meta.checked_add(self.encoding.as_mut()?.park()?)?;
            if bytes > limit {
                return None;
            }
            if self.encoded_size <= limit - bytes {
                Some((bytes + self.encoded_size, self))
            } else {
                self.opened.document = serde_json::Value::Null;
                Some((bytes, self))
            }
        })
        .await
        .ok()
        .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::Backing;
    use std::io::{Seek, SeekFrom, Write};

    #[test]
    fn suffix_growth_and_shrink_keep_verified_prefix_pages_and_recheck_boundary() {
        let source = vec![15; super::STRIDE * 2 + 33];
        let mut backing = Backing::create(&source).unwrap();
        let prefix = backing.checks[0].clone();
        let first = super::STRIDE + 3;
        for length in [3 * super::STRIDE + 40, first + 1] {
            let mut bytes = source[..first].to_vec();
            bytes.resize(length, 41);
            assert!(backing.rewrite_suffix(first, &bytes));
            assert_eq!(backing.checks[0], prefix);
            assert!(backing.checks[1..].iter().all(String::is_empty));
            assert!(backing.read().is_err());
            for (check, data) in backing.checks.iter_mut().zip(bytes.chunks(super::STRIDE)) {
                if check.is_empty() {
                    *check = crate::hash(data);
                }
            }
            assert_eq!(&**backing.read().unwrap(), &bytes);
        }
    }

    #[test]
    fn rejects_corrupt_or_truncated_pages_before_any_cached_offsets_are_used() {
        let bytes = vec![19u8; super::STRIDE + 200];
        let mut file = Backing::create(&bytes).unwrap();
        assert_eq!(&**file.read().unwrap(), &bytes);
        file.file.seek(SeekFrom::End(-3)).unwrap();
        file.file.write_all(&[18]).unwrap();
        assert_eq!(file.read().unwrap_err().code, "WORKSPACE_CORRUPT");
        file.file.set_len(1).unwrap();
        assert_eq!(file.read().unwrap_err().code, "WORKSPACE_CORRUPT");
    }
}
