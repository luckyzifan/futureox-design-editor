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
#[cfg(any(target_os = "macos", target_os = "ios"))]
use futureox_design_kernel::native_accel::AppleIoSurfaceSlot;
#[cfg(any(target_os = "linux", target_os = "android"))]
use futureox_design_kernel::native_accel::LinuxDmaBufSlot;
#[cfg(windows)]
use futureox_design_kernel::native_accel::WinDxgiSharedSlot;
use futureox_design_kernel::native_accel::{
    MappedFrameBuffer, parse_dmabuf_fd, validate_dxgi_shm_name,
};
use std::fs::OpenOptions;
use std::path::Path;

/// One 4096x3072 RGBA frame: the smallest slot the host may hand over, and the
/// same budget `serve_protocol::MAX_RGBA_BYTES` enforces on a frame.
pub const MIN_SLOT_BYTES: u64 = 48 * 1024 * 1024;

enum FrameSlotStorage {
    MappedFile(MappedFrameBuffer),
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    IoSurface(AppleIoSurfaceSlot),
    #[cfg(windows)]
    WinDxgi(WinDxgiSharedSlot),
    #[cfg(any(target_os = "linux", target_os = "android"))]
    LinuxDmaBuf(LinuxDmaBufSlot),
}

pub struct FrameShm {
    storage: FrameSlotStorage,
    len: u64,
}

impl FrameShm {
    /// Open either a host-created `iosurface://<u32>` GPU-shareable slot (on
    /// macOS/iOS) or a host-preallocated file slot read/write without creating
    /// or truncating it. Fails closed on missing, relative, non-regular,
    /// undersized, or unsupported descriptors.
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(spec) = path.to_str() {
            if let Some(raw_id) = spec.strip_prefix("iosurface://") {
                return Self::open_iosurface_spec(raw_id);
            }
            if let Some(raw_name) = spec.strip_prefix("dxgi-shm://") {
                return Self::open_dxgi_shm_spec(raw_name);
            }
            if let Some(raw_fd) = spec.strip_prefix("dmabuf://") {
                return Self::open_dmabuf_spec(raw_fd);
            }
        }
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
        Ok(Self {
            storage: FrameSlotStorage::MappedFile(mapping),
            len,
        })
    }

    fn open_iosurface_spec(raw_id: &str) -> Result<Self, String> {
        if raw_id.is_empty() || !raw_id.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Invalid IOSurface frame slot identifier".into());
        }
        let surface_id: u32 = raw_id
            .parse()
            .map_err(|_| "IOSurface frame slot ID out of u32 range".to_string())?;
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        {
            let slot = AppleIoSurfaceSlot::lookup_rgba8(surface_id)?;
            let len = slot.logical_capacity() as u64;
            if len < MIN_SLOT_BYTES {
                return Err(format!(
                    "IOSurface frame slot logical capacity ({len} B) must be at least {MIN_SLOT_BYTES} bytes"
                ));
            }
            return Ok(Self {
                storage: FrameSlotStorage::IoSurface(slot),
                len,
            });
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        {
            let _ = surface_id;
            Err("IOSurface frame slots are only supported on macOS and iOS".into())
        }
    }

    fn open_dxgi_shm_spec(raw_name: &str) -> Result<Self, String> {
        let validated = validate_dxgi_shm_name(raw_name)?;
        #[cfg(windows)]
        {
            let slot = WinDxgiSharedSlot::open(validated)?;
            let len = slot.capacity() as u64;
            if len < MIN_SLOT_BYTES {
                return Err(format!(
                    "Windows DXGI shared frame slot ({len} B) must be at least {MIN_SLOT_BYTES} bytes"
                ));
            }
            return Ok(Self {
                storage: FrameSlotStorage::WinDxgi(slot),
                len,
            });
        }
        #[cfg(not(windows))]
        {
            let _ = validated;
            Err("Windows DXGI shared frame slots are only supported on Windows".into())
        }
    }

    fn open_dmabuf_spec(raw_fd: &str) -> Result<Self, String> {
        let fd = parse_dmabuf_fd(raw_fd)?;
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            let slot = LinuxDmaBufSlot::import_fd(fd)?;
            let len = slot.capacity() as u64;
            if len < MIN_SLOT_BYTES {
                return Err(format!(
                    "Linux dma-buf frame slot ({len} B) must be at least {MIN_SLOT_BYTES} bytes"
                ));
            }
            return Ok(Self {
                storage: FrameSlotStorage::LinuxDmaBuf(slot),
                len,
            });
        }
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        {
            let _ = fd;
            Err("Linux dma-buf frame slots are only supported on Linux and Android".into())
        }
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
        match &mut self.storage {
            FrameSlotStorage::MappedFile(mapping) => mapping.write_at(0, rgba),
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            FrameSlotStorage::IoSurface(surface) => surface.write_linear_rgba8(rgba),
            #[cfg(windows)]
            FrameSlotStorage::WinDxgi(slot) => slot.write_rgba8(rgba),
            #[cfg(any(target_os = "linux", target_os = "android"))]
            FrameSlotStorage::LinuxDmaBuf(slot) => slot.write_rgba8(rgba),
        }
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
        assert!(FrameShm::open(Path::new("iosurface://")).is_err());
        assert!(FrameShm::open(Path::new("iosurface://0")).is_err());
        assert!(FrameShm::open(Path::new("iosurface://abc")).is_err());
        assert!(FrameShm::open(Path::new("dxgi-shm://")).is_err());
        assert!(FrameShm::open(Path::new("dxgi-shm://Global\\escape")).is_err());
        assert!(FrameShm::open(Path::new("dmabuf://")).is_err());
        assert!(FrameShm::open(Path::new("dmabuf://0")).is_err());
        assert!(FrameShm::open(Path::new("dmabuf://2")).is_err());
        assert!(FrameShm::open(Path::new("dmabuf://abc")).is_err());
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn iosurface_frame_shm_roundtrips_zero_vfs_frames_and_rejects_undersized_surfaces() {
        let small = AppleIoSurfaceSlot::create_rgba8(64, 64).unwrap();
        let small_uri = format!("iosurface://{}", small.surface_id());
        assert!(FrameShm::open(Path::new(&small_uri)).is_err());

        // 4096 x 3072 RGBA8 == 48 MiB == MIN_SLOT_BYTES
        let host_surface = AppleIoSurfaceSlot::create_rgba8(4096, 3072).unwrap();
        let uri = format!("iosurface://{}", host_surface.surface_id());
        let mut renderer_shm = FrameShm::open(Path::new(&uri)).unwrap();
        assert_eq!(renderer_shm.capacity(), MIN_SLOT_BYTES);

        let frame = pixels(8192);
        renderer_shm.write_frame(&frame).unwrap();

        let mut readback = vec![0_u8; frame.len()];
        host_surface.read_linear_rgba8(&mut readback).unwrap();
        assert_eq!(readback, frame);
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