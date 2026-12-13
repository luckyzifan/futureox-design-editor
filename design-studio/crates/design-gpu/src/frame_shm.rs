//! Opt-in shared frame slot (FRS1): the Electron host pre-creates one
//! fixed-size file, the renderer stores raw RGBA at offset 0, and only then
//! writes the pixel-free stdout reply. Off by default; the batch path and the
//! default FRB1 serve path never open a slot.
//!
//! The slot is a pre-allocated file mapped once via `design-native-accel`'s
//! audited C11 shared-memory wrapper (`MappedFrameBuffer`: POSIX `mmap` on
//! macOS/Linux, Win32 `CreateFileMappingW` + `MapViewOfFile` on Windows) so
//! this crate remains `#![forbid(unsafe_code)]` while replacing per-frame
//! `lseek` + `write` VFS syscalls with direct virtual memory copies and an
//! atomic release fence before the control pipe reply.
use futureox_design_kernel::native_accel::MappedFrameBuffer;
use std::fs::OpenOptions;
use std::path::Path;

/// One 4096x3072 RGBA frame: the smallest slot the host may hand over, and the
/// same budget `serve_protocol::MAX_RGBA_BYTES` enforces on a frame.
pub const MIN_SLOT_BYTES: u64 = 48 * 1024 * 1024;

pub struct FrameShm {
    mapping: MappedFrameBuffer,
    len: u64,
}

impl FrameShm {
    /// Open the host-owned slot read/write without creating or truncating it.
    /// A missing, relative, non-regular or undersized path is a startup error
    /// so a misconfigured transport fails closed instead of streaming pixels
    /// nowhere.
    pub fn open(path: &Path) -> Result<Self, String> {
        if !path.is_absolute() {
            return Err("Frame shared memory path must be absolute".into());
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|error| format!("Frame shared memory could not be opened: {error}"))?;
        let metadata = file
            .metadata()
            .map_err(|error| format!("Frame shared memory could not be inspected: {error}"))?;
        if !metadata.is_file() {
            return Err("Frame shared memory must be a regular file".into());
        }
        let len = metadata.len();
        if len < MIN_SLOT_BYTES {
            return Err(format!(
                "Frame shared memory must be preallocated to at least {MIN_SLOT_BYTES} bytes"
            ));
        }
        let map_len = usize::try_from(len)
            .map_err(|_| "Frame shared memory exceeds process address space".to_string())?;
        let mapping = MappedFrameBuffer::map_read_write(&file, map_len)?;
        Ok(Self { mapping, len })
    }

    /// Capacity of the host slot in bytes (never smaller than one 48 MiB frame).
    pub fn capacity(&self) -> u64 {
        self.len
    }

    /// Store one already-validated frame at offset 0. The caller writes the
    /// FRS1 header only after this returns, and the bridge keeps one request in
    /// flight, so a single slot needs no handshake. The mapped write lands
    /// directly in the shared OS page cache with a release fence; durability is
    /// deliberately not requested because an fsync per frame would defeat the
    /// transport.
    pub fn write_frame(&mut self, rgba: &[u8]) -> Result<(), String> {
        if rgba.is_empty() || rgba.len() as u64 > self.len {
            return Err("Frame shared memory slot is too small".into());
        }
        self.mapping.write_at(0, rgba)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Unique, cleaned-up temporary slot; the suite never uses GPU resources.
    struct TempSlot(PathBuf);

    impl TempSlot {
        fn new(size: u64) -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "futureox-frame-shm-{}-{}.rgba",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let file = File::create(&path).unwrap();
            file.set_len(size).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempSlot {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn pixels(len: usize) -> Vec<u8> {
        (0..len).map(|n| (n * 31 + n / 251) as u8).collect()
    }

    #[test]
    fn preallocated_slot_round_trips_pixels_at_offset_zero() {
        let slot = TempSlot::new(MIN_SLOT_BYTES);
        let mut shm = FrameShm::open(slot.path()).unwrap();
        assert_eq!(shm.capacity(), MIN_SLOT_BYTES);
        // A second frame replaces the first from the very first byte.
        for len in [16_usize, 6 * 4, 4096] {
            let rgba = pixels(len);
            shm.write_frame(&rgba).unwrap();
            let mut tail = vec![0_u8; 8];
            let mut verifier = File::open(slot.path()).unwrap();
            verifier.seek(SeekFrom::Start(len as u64)).unwrap();
            verifier.read_exact(&mut tail).unwrap();
            assert_eq!(tail, vec![0_u8; 8], "stale pixels past the frame");

            let mut stored = vec![0_u8; len];
            let mut reader = File::open(slot.path()).unwrap();
            reader.read_exact(&mut stored).unwrap();
            assert_eq!(stored, rgba);
        }
    }

    #[test]
    fn opening_fails_closed_for_missing_relative_small_and_directory_slots() {
        let missing = std::env::temp_dir().join("futureox-frame-shm-does-not-exist.rgba");
        let _ = std::fs::remove_file(&missing);
        assert!(FrameShm::open(&missing).is_err());
        assert!(FrameShm::open(Path::new("frame.rgba")).is_err());
        let small = TempSlot::new(MIN_SLOT_BYTES - 1);
        assert!(FrameShm::open(small.path()).is_err());
        let directory = TempSlot(PathBuf::from(std::env::temp_dir()));
        assert!(FrameShm::open(directory.path()).is_err());
        // The failed opens never created the missing file.
        assert!(!missing.exists());
    }

    #[test]
    fn writes_reject_empty_and_oversized_frames_without_touching_the_slot() {
        let slot = TempSlot::new(MIN_SLOT_BYTES);
        let mut writer = File::options().write(true).open(slot.path()).unwrap();
        writer.write_all(b"sentinel").unwrap();
        writer.sync_all().unwrap();
        drop(writer);

        let mut shm = FrameShm::open(slot.path()).unwrap();
        assert!(shm.write_frame(&[]).is_err());
        let too_large = vec![7_u8; MIN_SLOT_BYTES as usize + 1];
        assert!(shm.write_frame(&too_large).is_err());

        let mut stored = [0_u8; 8];
        File::open(slot.path()).unwrap().read_exact(&mut stored).unwrap();
        assert_eq!(&stored, b"sentinel");
    }
}