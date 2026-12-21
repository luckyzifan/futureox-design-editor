//! Stateless render preparation may stop between bounded units of work.
//! The caller retains the physical request fence until this scope returns.
use std::cell::{Cell, RefCell};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
thread_local! {
    static PROBE: RefCell<Option<Box<dyn Fn() -> bool>>> = RefCell::new(None);
    // Worker threads cannot see the caller's probe. A parallel tile batch
    // publishes one flag here so an in-flight tile stops at its next checkpoint.
    static SHARED: RefCell<Option<Arc<AtomicBool>>> = RefCell::new(None);
    static ACTIVE: Cell<u8> = const { Cell::new(0) };
}
pub fn checkpoint() -> Result<(), String> {
    let flags = ACTIVE.with(Cell::get);
    if flags == 0 {
        return Ok(());
    }
    let shared = flags & 1 != 0
        && SHARED.with(|slot| {
            slot.borrow()
                .as_ref()
                .is_some_and(|flag| flag.load(Ordering::Acquire))
        });
    if shared
        || (flags & 2 != 0
            && PROBE.with(|probe| probe.borrow().as_ref().is_some_and(|probe| probe())))
    {
        Err(crate::error_codes::PREVIEW_CANCELLED.into())
    } else {
        Ok(())
    }
}

pub fn is_cancellable() -> bool {
    ACTIVE.with(Cell::get) != 0
}

/// Install `flag` on this thread until the guard drops. The parallel tile
/// batch sets the flag when the calling thread's probe fires.
pub struct SharedCancelGuard {
    previous: Option<Arc<AtomicBool>>,
}
impl SharedCancelGuard {
    pub fn bind(flag: Arc<AtomicBool>) -> Self {
        let previous = SHARED.with(|slot| slot.borrow_mut().replace(flag));
        ACTIVE.with(|active| active.set(active.get() | 1));
        Self { previous }
    }
}
impl Drop for SharedCancelGuard {
    fn drop(&mut self) {
        let previous = self.previous.take();
        let present = previous.is_some();
        SHARED.with(|slot| *slot.borrow_mut() = previous);
        ACTIVE.with(|active| active.set((active.get() & !1) | u8::from(present)));
    }
}
pub fn with_probe<T>(probe: impl Fn() -> bool + 'static, work: impl FnOnce() -> T) -> T {
    struct Restore(Option<Box<dyn Fn() -> bool>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let previous = self.0.take();
            let present = previous.is_some();
            PROBE.with(|slot| *slot.borrow_mut() = previous);
            ACTIVE.with(|active| active.set((active.get() & !2) | (u8::from(present) << 1)));
        }
    }
    let _restore = Restore(PROBE.with(|slot| slot.replace(Some(Box::new(probe)))));
    ACTIVE.with(|active| active.set(active.get() | 2));
    work()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_scoped_and_nested_consumers_restore_their_owner() {
        with_probe(
            || true,
            || {
                assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
                with_probe(|| false, || assert!(checkpoint().is_ok()));
                assert!(checkpoint().is_err());
            },
        );
        assert!(checkpoint().is_ok());
    }
    #[test]
    fn shared_cancel_stops_this_thread_without_replacing_the_probe() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};
        let flag = Arc::new(AtomicBool::new(false));
        let guard = SharedCancelGuard::bind(Arc::clone(&flag));
        assert!(checkpoint().is_ok());
        flag.store(true, Ordering::Release);
        assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
        drop(guard);
        assert!(checkpoint().is_ok());
    }
    #[test]
    fn nested_guards_keep_fast_flags_and_cancellation_scope_exact() {
        assert!(!is_cancellable());
        let outer = Arc::new(AtomicBool::new(true));
        let guard = SharedCancelGuard::bind(outer);
        assert!(is_cancellable());
        with_probe(
            || false,
            || {
                let inner = Arc::new(AtomicBool::new(false));
                {
                    let _nested = SharedCancelGuard::bind(inner);
                    assert!(is_cancellable());
                    assert!(checkpoint().is_ok());
                }
                assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
                with_probe(|| true, || assert!(checkpoint().is_err()));
                assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
            },
        );
        assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
        drop(guard);
        assert!(!is_cancellable());
        assert!(checkpoint().is_ok());
    }
}
