//! A revision-owned derived locator, not source authority. Small catalogs stay
//! in RAM; larger ones spill to a bounded-memory, open-addressed disk table.
//! Keys are compared in full after hashing, and the first source occurrence
//! wins. No mmap, detached worker, database runtime or source rewrite is used.
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
#[cfg(not(any(unix, windows)))]
use std::io::{Read, Seek, SeekFrom, Write};

const MEMORY_BYTES: usize = 4 * 1024 * 1024;
const ROW_BYTES: u64 = 72;
type Location = (usize, usize);
enum Storage {
    Memory(HashMap<String, Location>),
    Disk(Disk),
}
pub(super) struct Symbols {
    storage: Storage,
    bytes: usize,
    directory: PathBuf,
}
impl Symbols {
    pub(super) fn new(directory: &Path) -> Self {
        Self {
            storage: Storage::Memory(HashMap::new()),
            bytes: 0,
            directory: directory.into(),
        }
    }
    pub(super) fn insert(
        &mut self,
        key: String,
        location: Location,
        count: impl FnOnce() -> io::Result<u64>,
        cancel: &AtomicBool,
    ) -> io::Result<()> {
        super::check_cancel(cancel)?;
        let Storage::Memory(map) = &mut self.storage else {
            if let Storage::Disk(disk) = &mut self.storage {
                disk.insert(&key, location, cancel)?;
            }
            return Ok(());
        };
        if map.contains_key(&key) {
            return Ok(());
        }
        let bytes = self
            .bytes
            .checked_add(key.len())
            .and_then(|n| n.checked_add(128))
            .ok_or_else(|| invalid("Symbol memory accounting overflow"))?;
        if bytes <= MEMORY_BYTES {
            map.insert(key, location);
            self.bytes = bytes;
            return Ok(());
        }
        let mut disk = Disk::new(&self.directory, count()?)?;
        for (key, location) in map.iter() {
            disk.insert(key, *location, cancel)?;
        }
        disk.insert(&key, location, cancel)?;
        self.storage = Storage::Disk(disk);
        self.bytes = 0;
        Ok(())
    }
    pub(super) fn get(&self, key: &str, cancel: &AtomicBool) -> io::Result<Option<Location>> {
        super::check_cancel(cancel)?;
        match &self.storage {
            Storage::Memory(map) => Ok(map.get(key).copied()),
            Storage::Disk(disk) => disk.get(key, cancel),
        }
    }
    pub(super) fn on_disk(&self) -> bool {
        matches!(&self.storage, Storage::Disk(_))
    }
}
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
/// Non-cryptographic 128-bit content fingerprint for the temporary locator
/// table. Full key equality is still verified on every probe; collisions only
/// lengthen the linear probe chain.
fn key_hash(key: &str, cancel: &AtomicBool) -> io::Result<[u8; 32]> {
    const FNV_OFFSET: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x100000001b3;
    let mut a = FNV_OFFSET;
    let mut b = FNV_OFFSET ^ 0x9e3779b97f4a7c15;
    for bytes in key.as_bytes().chunks(64 * 1024) {
        super::check_cancel(cancel)?;
        for &byte in bytes {
            a = (a ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
            b = (b.rotate_left(13) ^ u64::from(byte)).wrapping_mul(0x9e3779b97f4a7c15);
        }
    }
    let mix = |mut value: u64| {
        value ^= value >> 30;
        value = value.wrapping_mul(0xbf58476d1ce4e5b9);
        value ^= value >> 27;
        value = value.wrapping_mul(0x94d049bb133111eb);
        value ^ (value >> 31)
    };
    let first = mix(a);
    let second = mix(b);
    let mut hash = [0u8; 32];
    hash[..8].copy_from_slice(&first.to_le_bytes());
    hash[8..16].copy_from_slice(&second.to_le_bytes());
    hash[16..24].copy_from_slice(&(first ^ second.rotate_left(29)).to_le_bytes());
    hash[24..32].copy_from_slice(&first.wrapping_add(second).to_le_bytes());
    Ok(hash)
}

#[cfg(unix)]
fn read_exact_at(file: &File, mut buffer: &mut [u8], mut offset: u64) -> io::Result<()> {
    use std::os::unix::fs::FileExt;
    while !buffer.is_empty() {
        match file.read_at(buffer, offset) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(count) => {
                offset = offset
                    .checked_add(count as u64)
                    .ok_or_else(|| invalid("Symbol locator offset overflow"))?;
                buffer = &mut buffer[count..];
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
#[cfg(windows)]
fn read_exact_at(file: &File, mut buffer: &mut [u8], mut offset: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buffer.is_empty() {
        match file.seek_read(buffer, offset) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(count) => {
                offset = offset
                    .checked_add(count as u64)
                    .ok_or_else(|| invalid("Symbol locator offset overflow"))?;
                buffer = &mut buffer[count..];
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
#[cfg(not(any(unix, windows)))]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<()> {
    let mut file = file.try_clone()?;
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(buffer)
}
fn write_all_at(file: &File, mut buffer: &[u8], mut offset: u64) -> io::Result<()> {
    while !buffer.is_empty() {
        #[cfg(unix)]
        let written = {
            use std::os::unix::fs::FileExt;
            match file.write_at(buffer, offset) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        };
        #[cfg(windows)]
        let written = {
            use std::os::windows::fs::FileExt;
            match file.seek_write(buffer, offset) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        };
        #[cfg(not(any(unix, windows)))]
        let written = {
            let cloned = file.try_clone()?;
            let mut cloned = cloned;
            cloned.seek(SeekFrom::Start(offset))?;
            cloned.write(buffer)?
        };
        if written == 0 {
            return Err(io::ErrorKind::WriteZero.into());
        }
        offset = offset
            .checked_add(written as u64)
            .ok_or_else(|| invalid("Symbol locator offset overflow"))?;
        buffer = &buffer[written..];
    }
    Ok(())
}
fn open_private(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create_new(true).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}
struct Files {
    table: File,
    keys: File,
    key_end: u64,
}
struct Disk {
    files: Mutex<Option<Files>>,
    paths: [PathBuf; 2],
    slots: u64,
}
impl Disk {
    fn new(directory: &Path, count: u64) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let slots = count
            .max(1)
            .checked_mul(2)
            .and_then(u64::checked_next_power_of_two)
            .ok_or_else(|| invalid("Symbol table size overflow"))?;
        let bytes = slots
            .checked_mul(ROW_BYTES)
            .ok_or_else(|| invalid("Symbol table byte overflow"))?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let stem = format!(
            "symbol-locator-{}-{stamp}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let paths = [
            directory.join(format!("{stem}.rows")),
            directory.join(format!("{stem}.keys")),
        ];
        let table = open_private(&paths[0])?;
        let keys = match open_private(&paths[1]) {
            Ok(file) => file,
            Err(error) => {
                drop(table);
                let _ = fs::remove_file(&paths[0]);
                return Err(error);
            }
        };
        let result = Self {
            files: Mutex::new(Some(Files {
                table,
                keys,
                key_end: 0,
            })),
            paths,
            slots,
        };
        // New sparse table bytes read as zero. Occupancy is explicit, so empty
        // symbol strings and an all-zero digest are still valid stored keys.
        result
            .files
            .lock()
            .map_err(|_| invalid("Symbol table lock poisoned"))?
            .as_ref()
            .unwrap()
            .table
            .set_len(bytes)?;
        Ok(result)
    }
    fn insert(&mut self, key: &str, (part, node): Location, cancel: &AtomicBool) -> io::Result<()> {
        let files = self
            .files
            .get_mut()
            .map_err(|_| invalid("Symbol table lock poisoned"))?
            .as_mut()
            .unwrap();
        let hash = key_hash(key, cancel)?;
        let (slot, old) = probe(files, self.slots, key, &hash, cancel)?;
        if old.is_some() {
            return Ok(());
        }
        let start = files.key_end;
        let len = u64::try_from(key.len()).map_err(|_| invalid("Symbol key size overflow"))?;
        let end = start
            .checked_add(len)
            .ok_or_else(|| invalid("Symbol key range overflow"))?;
        let mut at = start;
        for bytes in key.as_bytes().chunks(64 * 1024) {
            super::check_cancel(cancel)?;
            write_all_at(&files.keys, bytes, at)?;
            at = at
                .checked_add(bytes.len() as u64)
                .ok_or_else(|| invalid("Symbol key range overflow"))?;
        }
        let mut row = [0u8; ROW_BYTES as usize];
        row[..8].copy_from_slice(&1u64.to_le_bytes());
        row[8..40].copy_from_slice(&hash);
        for (at, value) in [
            (40, start),
            (48, len),
            (
                56,
                u64::try_from(part).map_err(|_| invalid("Symbol part overflow"))?,
            ),
            (
                64,
                u64::try_from(node).map_err(|_| invalid("Symbol node overflow"))?,
            ),
        ] {
            row[at..at + 8].copy_from_slice(&value.to_le_bytes());
        }
        write_all_at(&files.table, &row, slot.wrapping_mul(ROW_BYTES))?;
        files.key_end = end;
        Ok(())
    }
    fn get(&self, key: &str, cancel: &AtomicBool) -> io::Result<Option<Location>> {
        let mut guard = self
            .files
            .lock()
            .map_err(|_| invalid("Symbol table lock poisoned"))?;
        let files = guard
            .as_mut()
            .ok_or_else(|| invalid("Retired symbol table"))?;
        let hash = key_hash(key, cancel)?;
        Ok(probe(files, self.slots, key, &hash, cancel)?.1)
    }
}
fn word(row: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(row[at..at + 8].try_into().unwrap())
}
fn probe(
    files: &mut Files,
    slots: u64,
    key: &str,
    hash: &[u8; 32],
    cancel: &AtomicBool,
) -> io::Result<(u64, Option<Location>)> {
    let first = u64::from_le_bytes(hash[..8].try_into().unwrap()) & (slots - 1);
    let mut row = [0u8; ROW_BYTES as usize];
    for step in 0..slots {
        super::check_cancel(cancel)?;
        let slot = first.wrapping_add(step) & (slots - 1);
        let row_offset = slot
            .checked_mul(ROW_BYTES)
            .ok_or_else(|| invalid("Symbol locator row offset overflow"))?;
        read_exact_at(&files.table, &mut row, row_offset)?;
        match word(&row, 0) {
            0 => return Ok((slot, None)),
            1 => (),
            _ => return Err(invalid("Invalid symbol locator row")),
        }
        if &row[8..40] != hash || word(&row, 48) != key.len() as u64 {
            continue;
        }
        let start = word(&row, 40);
        let end = start
            .checked_add(word(&row, 48))
            .ok_or_else(|| invalid("Invalid symbol key range"))?;
        if end > files.key_end {
            return Err(invalid("Truncated symbol key store"));
        }
        let mut buffer = [0u8; 4096];
        let mut equal = true;
        let mut offset = start;
        for expected in key.as_bytes().chunks(buffer.len()) {
            super::check_cancel(cancel)?;
            read_exact_at(&files.keys, &mut buffer[..expected.len()], offset)?;
            offset = offset
                .checked_add(expected.len() as u64)
                .ok_or_else(|| invalid("Symbol key range overflow"))?;
            if &buffer[..expected.len()] != expected {
                equal = false;
                break;
            }
        }
        if equal {
            return Ok((
                slot,
                Some((
                    usize::try_from(word(&row, 56)).map_err(|_| invalid("Symbol part overflow"))?,
                    usize::try_from(word(&row, 64)).map_err(|_| invalid("Symbol node overflow"))?,
                )),
            ));
        }
    }
    Err(invalid("Symbol locator table is full"))
}
impl Drop for Disk {
    fn drop(&mut self) {
        // Close handles before unlinking on every platform, including Windows.
        drop(
            self.files
                .get_mut()
                .unwrap_or_else(|error| error.into_inner())
                .take(),
        );
        for path in &self.paths {
            let _ = fs::remove_file(path);
        }
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn directory(label: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "futureox-symbol-index-{label}-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        path
    }

    #[test]
    fn memory_and_disk_spills_preserve_first_occurrence_and_full_key_equality() {
        let dir = directory("spill");
        let cancel = AtomicBool::new(false);
        let mut symbols = Symbols::new(&dir);
        for index in 0..32u64 {
            symbols
                .insert(format!("symbol-key-{index:04}"), (index as usize, index as usize + 7), || Ok(64), &cancel)
                .unwrap();
        }
        // Force the next insert across the strict RAM budget to exercise the
        // disk migration and positioned probe/read paths.
        symbols.bytes = MEMORY_BYTES;
        let overflow = "overflow-".repeat(40);
        symbols
            .insert(overflow.clone(), (99, 123), || Ok(64), &cancel)
            .unwrap();
        assert!(symbols.on_disk());
        for index in 0..32u64 {
            assert_eq!(
                symbols.get(&format!("symbol-key-{index:04}"), &cancel).unwrap(),
                Some((index as usize, index as usize + 7))
            );
        }
        assert_eq!(symbols.get(&overflow, &cancel).unwrap(), Some((99, 123)));
        // Duplicate keys never replace the first authored location.
        symbols
            .insert("symbol-key-0000".into(), (1, 1), || Ok(64), &cancel)
            .unwrap();
        assert_eq!(symbols.get("symbol-key-0000", &cancel).unwrap(), Some((0, 7)));
        // A full-key mismatch sharing the same length must stay a miss.
        let collision_like = overflow.replacen("overflow-", "0verflow-", 1);
        assert_eq!(symbols.get(&collision_like, &cancel).unwrap(), None);
        drop(symbols);
        let _ = fs::remove_dir(&dir);
    }

    #[test]
    fn fast_key_hash_is_deterministic_and_distinguishes_similar_keys() {
        let cancel = AtomicBool::new(false);
        let a = key_hash("symbol-a", &cancel).unwrap();
        let again = key_hash("symbol-a", &cancel).unwrap();
        let b = key_hash("symbol-b", &cancel).unwrap();
        assert_eq!(a, again);
        assert_ne!(a, b);
    }
}
