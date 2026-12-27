//! Serialize driver discovery and device opening across render processes in
//! this Windows session. The Vulkan loader can visit the Intel ICD even
//! when a discrete adapter is requested. Integrated DX12 uses this same lock
//! to avoid overlapping that discovery. Do not serialize frame submission.
use std::time::Instant;
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{
        CreateMutexExW, MUTEX_MODIFY_STATE, ReleaseMutex, SYNCHRONIZATION_SYNCHRONIZE,
        WaitForSingleObject,
    },
};

struct StartupMutex {
    handle: HANDLE,
    held: bool,
}

impl Drop for StartupMutex {
    fn drop(&mut self) {
        // SAFETY: The guard never leaves the acquiring thread. The handle is
        // unique to this call, valid and closed exactly once, even on panic.
        unsafe {
            if self.held {
                ReleaseMutex(self.handle);
            }
            CloseHandle(self.handle);
        }
    }
}

/// Call only on the dedicated, synchronous renderer initialization thread.
/// The caller's existing deadline covers both admission and device creation.
pub fn with_vulkan_startup<T>(
    deadline: Instant,
    open: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    // SAFETY: fixed session-local UTF-16 name, no inherited handle, no
    // initial ownership. Only wait and release permissions are requested.
    let handle = unsafe {
        CreateMutexExW(
            std::ptr::null(),
            windows_sys::w!("Local\\Futureox.Design.Render.VulkanStartup.1"),
            0,
            MUTEX_MODIFY_STATE | SYNCHRONIZATION_SYNCHRONIZE,
        )
    };
    if handle.is_null() {
        return Err("Native GPU initialization lock unavailable".into());
    }
    let mut guard = StartupMutex { handle, held: false };
    let remaining = deadline.saturating_duration_since(Instant::now());
    let millis = remaining.as_millis().min(u128::from(u32::MAX - 1)) as u32;
    // SAFETY: No other owner of this handle. A dead owner's mutex protects
    // no shared data, only the overlap interval, so ownership is sufficient.
    match unsafe { WaitForSingleObject(guard.handle, millis) } {
        WAIT_OBJECT_0 | WAIT_ABANDONED => guard.held = true,
        WAIT_TIMEOUT => return Err("Native GPU initialization lock timed out".into()),
        _ => return Err("Native GPU initialization lock failed".into()),
    }
    if Instant::now() >= deadline {
        return Err("Native GPU initialization deadline elapsed".into());
    }
    open()
}

#[test]
fn startup_lock_preserves_deadline_and_releases_on_failure() {
    use std::time::Duration;
    let until = || Instant::now() + Duration::from_secs(10);
    assert!(with_vulkan_startup::<()>(Instant::now(), || panic!()).is_err());
    let outcome = with_vulkan_startup::<()>(until(), || {
        let denied = std::thread::spawn(|| {
            with_vulkan_startup(Instant::now() + Duration::from_millis(40), || Ok(1))
        })
        .join()
        .unwrap();
        assert!(denied.unwrap_err().ends_with("timed out"));
        Err("test".into())
    });
    assert_eq!(outcome, Err("test".into()));
    assert_eq!(with_vulkan_startup(until(), || Ok(5)), Ok(5));
}
