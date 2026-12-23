//! Safe cross-platform RAII shared-memory frame mapping backed by
//! `csrc/platform_shm.c` (POSIX `mmap` on macOS/Linux, Win32
//! `CreateFileMappingW` + `MapViewOfFile` on Windows).
//!
//! Keeps downstream crates (`design-gpu`) `#![forbid(unsafe_code)]` while
//! replacing per-frame `lseek` + `write` VFS syscalls with direct virtual
//! memory copies + acquire/release fences.

#[cfg(not(target_arch = "wasm32"))]
use std::{ffi::c_void, fs::File, ptr::NonNull};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    #[cfg(windows)]
    fn futureox_mapped_frame_map_handle_rw(os_file_handle: isize, length: usize) -> *mut c_void;
    #[cfg(not(windows))]
    fn futureox_mapped_frame_map_fd_rw(fd: i32, length: usize) -> *mut c_void;

    fn futureox_mapped_frame_destroy(frame: *mut c_void);
    fn futureox_mapped_frame_capacity(frame: *const c_void) -> usize;
    fn futureox_mapped_frame_write(
        frame: *mut c_void,
        offset: usize,
        src: *const u8,
        len: usize,
    ) -> i32;
    fn futureox_mapped_frame_read(
        frame: *const c_void,
        offset: usize,
        dst: *mut u8,
        len: usize,
    ) -> i32;
    fn futureox_os_page_size() -> usize;
    fn futureox_host_perf_core_count() -> usize;
    #[cfg(any(target_os = "macos", windows))]
    fn futureox_host_available_memory_bytes() -> u64;
}

/// Available physical memory from the platform OS query: Mach free + inactive
/// bytes on macOS, or `GlobalMemoryStatusEx` available physical bytes on
/// Windows. Returns `None` when the kernel query fails or on other targets.
#[inline]
pub fn host_available_memory_bytes() -> Option<u64> {
    #[cfg(any(target_os = "macos", windows))]
    {
        // SAFETY: Read-only OS memory statistics query with no pointer arguments.
        let bytes = unsafe { futureox_host_available_memory_bytes() };
        (bytes > 0).then_some(bytes)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        None
    }
}

/// Virtual memory page granularity in bytes (65536 on `wasm32`).
#[inline]
pub fn os_page_size() -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Read-only OS page-size query with no pointer arguments.
        unsafe { futureox_os_page_size() }
    }
    #[cfg(target_arch = "wasm32")]
    {
        65_536
    }
}

/// Highest-performance physical core count on heterogeneous hosts, used to
/// size native worker pools without oversubscribing efficiency cores:
/// - macOS/iOS: Apple Silicon P-cores (`hw.perflevel0.physicalcpu`, falling
///   back to `hw.physicalcpu` then online logical processors).
/// - Linux: unique physical cores at the highest positive `cpu_capacity` from
///   sysfs (`cpu_capacity` + `topology/core_id`/`physical_package_id`),
///   honoring `sched_getaffinity` and falling back to online logical CPUs when
///   sysfs topology is unavailable.
/// - Windows: physical cores at the highest `EfficiencyClass` from
///   `GetLogicalProcessorInformationEx`, falling back to logical processors.
///
/// The result is bounded by [`std::thread::available_parallelism`] so affinity
/// or cgroup quotas are never exceeded. Returns `None` on `wasm32` or if the
/// OS query returns `0`. The scanline pool caches the resolved worker count
/// once per process; this helper itself performs a read-only topology query.
#[inline]
pub fn host_perf_core_count() -> Option<usize> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Thread-safe read-only OS CPU topology query with no pointer arguments.
        let detected = unsafe { futureox_host_perf_core_count() };
        if detected == 0 {
            None
        } else {
            let available = std::thread::available_parallelism()
                .ok()
                .map(|count| count.get());
            Some(available.map_or(detected, |cap| detected.min(cap)))
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        None
    }
}

/// Persistent read/write shared memory mapping over a host-preallocated frame slot file.
#[cfg(not(target_arch = "wasm32"))]
pub struct MappedFrameBuffer {
    handle: NonNull<c_void>,
}

// SAFETY: The C mapping object owns its `MAP_SHARED` / `MapViewOfFile` virtual
// address range until `Drop`. Mutable writes require `&mut self` (exclusive
// Rust borrow), preventing data races within this process, and C11 release /
// acquire fences order cross-process visibility around the control pipe header.
#[cfg(not(target_arch = "wasm32"))]
unsafe impl Send for MappedFrameBuffer {}
#[cfg(not(target_arch = "wasm32"))]
unsafe impl Sync for MappedFrameBuffer {}

#[cfg(not(target_arch = "wasm32"))]
impl MappedFrameBuffer {
    /// Map `len` bytes (`len > 0`) of an open read/write regular `file`.
    pub fn map_read_write(file: &File, len: usize) -> Result<Self, String> {
        if len == 0 {
            return Err("Shared frame mapping length must be non-zero".into());
        }
        #[cfg(unix)]
        let raw = {
            use std::os::fd::AsRawFd as _;
            // SAFETY: `file` stays open for the mapping call; the C object retains the mapping.
            unsafe { futureox_mapped_frame_map_fd_rw(file.as_raw_fd(), len) }
        };
        #[cfg(windows)]
        let raw = {
            use std::os::windows::io::AsRawHandle as _;
            // SAFETY: `file` stays open for the mapping call; the C object retains the mapping.
            unsafe { futureox_mapped_frame_map_handle_rw(file.as_raw_handle() as isize, len) }
        };
        let handle =
            NonNull::new(raw).ok_or_else(|| "Shared frame memory mapping failed".to_string())?;
        Ok(Self { handle })
    }

    #[inline]
    pub fn capacity(&self) -> usize {
        // SAFETY: `self.handle` is a live mapping object returned by the C bridge.
        unsafe { futureox_mapped_frame_capacity(self.handle.as_ptr()) }
    }

    /// Write `src` at `offset` inside the mapped slot with a release memory fence.
    pub fn write_at(&mut self, offset: usize, src: &[u8]) -> Result<(), String> {
        // SAFETY: `self.handle` owns a writable mapping and `src` is valid for its length.
        let ok = unsafe {
            futureox_mapped_frame_write(self.handle.as_ptr(), offset, src.as_ptr(), src.len())
        };
        if ok != 0 {
            Ok(())
        } else {
            Err("Frame shared memory write out of bounds".into())
        }
    }

    /// Read `dst.len()` bytes starting at `offset` with an acquire memory fence.
    pub fn read_at(&self, offset: usize, dst: &mut [u8]) -> Result<(), String> {
        // SAFETY: `self.handle` owns a readable mapping and `dst` is valid for its length.
        let ok = unsafe {
            futureox_mapped_frame_read(self.handle.as_ptr(), offset, dst.as_mut_ptr(), dst.len())
        };
        if ok != 0 {
            Ok(())
        } else {
            Err("Frame shared memory read out of bounds".into())
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for MappedFrameBuffer {
    fn drop(&mut self) {
        // SAFETY: `self.handle` was returned by `futureox_mapped_frame_map_*_rw`.
        unsafe {
            futureox_mapped_frame_destroy(self.handle.as_ptr());
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::io::{Read, Seek, SeekFrom};
    use std::sync::atomic::{AtomicU32, Ordering};

    #[test]
    fn host_available_memory_matches_platform_support() {
        if cfg!(any(target_os = "macos", windows)) {
            let bytes = host_available_memory_bytes().expect("OS memory statistics are readable");
            assert!(bytes > 0);
        } else {
            assert_eq!(host_available_memory_bytes(), None);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn host_perf_core_count_is_positive_bounded_and_stable() {
        let perf =
            host_perf_core_count().expect("native host must report a performance-core count");
        assert!(perf > 0);
        let available = std::thread::available_parallelism()
            .expect("native host must report available parallelism")
            .get();
        assert!(
            perf <= available,
            "perf core count {perf} must not exceed available parallelism {available}"
        );
        assert_eq!(host_perf_core_count(), Some(perf));
        assert!(os_page_size() >= 4096);
    }

    #[test]
    fn mapped_frame_buffer_roundtrips_with_file_cache_and_enforces_bounds() {
        assert!(os_page_size() >= 4096);
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let path = std::env::temp_dir().join(format!(
            "futureox-platform-shm-test-{}-{}.bin",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        file.set_len(8192).unwrap();

        assert!(MappedFrameBuffer::map_read_write(&file, 0).is_err());
        let mut mapped = MappedFrameBuffer::map_read_write(&file, 8192).unwrap();
        assert_eq!(mapped.capacity(), 8192);

        let payload: Vec<u8> = (0..4096).map(|i| ((i * 29 + 7) & 0xFF) as u8).collect();
        mapped.write_at(0, &payload).unwrap();

        let mut read_back = vec![0_u8; 4096];
        mapped.read_at(0, &mut read_back).unwrap();
        assert_eq!(read_back, payload);

        // Verify cross-FD / positioned OS file read observes the exact mapped bytes immediately.
        let mut file_bytes = vec![0_u8; 4096];
        file.seek(SeekFrom::Start(0)).unwrap();
        file.read_exact(&mut file_bytes).unwrap();
        assert_eq!(file_bytes, payload);

        // Out-of-bounds writes/reads fail closed without partial mutation.
        assert!(mapped.write_at(4097, &payload).is_err());
        assert!(mapped.read_at(4097, &mut read_back).is_err());

        drop(mapped);
        drop(file);
        let _ = std::fs::remove_file(&path);
    }
}
