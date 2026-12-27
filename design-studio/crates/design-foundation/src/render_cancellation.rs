//! Stateless render preparation may stop between bounded units of work.
//! The caller retains the physical request fence until this scope returns.
use std::cell::{Cell, RefCell};
use std::marker::PhantomData;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

struct SharedEntry {
    id: u64,
    flag: Arc<AtomicBool>,
}

thread_local! {
    static PROBE: RefCell<Option<Rc<dyn Fn() -> bool>>> = RefCell::new(None);
    // Worker threads cannot see the caller's probe. A parallel tile batch
    // publishes one flag here so an in-flight tile stops at its next checkpoint.
    static SHARED_STACK: RefCell<Vec<SharedEntry>> = const { RefCell::new(Vec::new()) };
    static NEXT_GUARD_ID: Cell<u64> = const { Cell::new(1) };
    static ACTIVE: Cell<u8> = const { Cell::new(0) };
}

pub fn checkpoint() -> Result<(), String> {
    let flags = ACTIVE.with(Cell::get);
    if flags == 0 {
        return Ok(());
    }
    let shared = flags & 1 != 0
        && SHARED_STACK.with(|slot| {
            slot.borrow()
                .last()
                .is_some_and(|entry| entry.flag.load(Ordering::Acquire))
        });
    if shared {
        return Err(crate::error_codes::PREVIEW_CANCELLED.into());
    }
    let probe = if flags & 2 != 0 {
        // Clone the Rc and drop the RefCell borrow before invoking user code
        // so re-entrant `with_probe` calls inside a probe never panic.
        PROBE.with(|slot| slot.borrow().clone())
    } else {
        None
    };
    if probe.is_some_and(|probe| probe()) {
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
///
/// Explicitly `!Send` and `!Sync`: dropping on another thread would corrupt
/// thread-local state and leak the originating thread's cancellation flag.
pub struct SharedCancelGuard {
    id: u64,
    _not_send: PhantomData<*const ()>,
}

impl SharedCancelGuard {
    pub fn bind(flag: Arc<AtomicBool>) -> Self {
        let id = NEXT_GUARD_ID.with(|next| {
            let current = next.get();
            next.set(current.wrapping_add(1).max(1));
            current
        });
        SHARED_STACK.with(|slot| slot.borrow_mut().push(SharedEntry { id, flag }));
        ACTIVE.with(|active| active.set(active.get() | 1));
        Self {
            id,
            _not_send: PhantomData,
        }
    }
}

impl Drop for SharedCancelGuard {
    fn drop(&mut self) {
        let present = SHARED_STACK.with(|slot| {
            let mut stack = slot.borrow_mut();
            if let Some(pos) = stack.iter().rposition(|entry| entry.id == self.id) {
                stack.remove(pos);
            }
            !stack.is_empty()
        });
        ACTIVE.with(|active| active.set((active.get() & !1) | u8::from(present)));
    }
}

pub fn with_probe<T>(probe: impl Fn() -> bool + 'static, work: impl FnOnce() -> T) -> T {
    struct Restore(Option<Rc<dyn Fn() -> bool>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let previous = self.0.take();
            let present = previous.is_some();
            PROBE.with(|slot| *slot.borrow_mut() = previous);
            ACTIVE.with(|active| active.set((active.get() & !2) | (u8::from(present) << 1)));
        }
    }
    let _restore = Restore(PROBE.with(|slot| slot.replace(Some(Rc::new(probe)))));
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
    #[test]
    fn out_of_order_guard_drop_preserves_live_inner_guard_and_never_poisons_thread() {
        assert!(!is_cancellable());
        let outer = Arc::new(AtomicBool::new(true));
        let inner = Arc::new(AtomicBool::new(false));
        let g_outer = SharedCancelGuard::bind(Arc::clone(&outer));
        let g_inner = SharedCancelGuard::bind(Arc::clone(&inner));
        assert!(is_cancellable());
        assert!(checkpoint().is_ok());
        // Drop outer first (non-LIFO): inner guard must remain active.
        drop(g_outer);
        assert!(is_cancellable());
        assert!(checkpoint().is_ok());
        inner.store(true, Ordering::Release);
        assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
        // Drop inner: thread must be completely clean, never poisoned with outer.
        drop(g_inner);
        assert!(!is_cancellable());
        assert!(checkpoint().is_ok());
    }
    #[test]
    fn reentrant_with_probe_inside_probe_callback_does_not_panic() {
        let called = std::rc::Rc::new(Cell::new(false));
        let called_clone = Rc::clone(&called);
        with_probe(
            move || {
                called_clone.set(true);
                with_probe(|| false, || assert!(checkpoint().is_ok()));
                true
            },
            || {
                assert_eq!(checkpoint().unwrap_err(), "PREVIEW_CANCELLED");
                assert!(called.get());
            },
        );
        assert!(!is_cancellable());
        assert!(checkpoint().is_ok());
    }
    #[test]
    fn shared_cancel_guard_is_not_send() {
        trait IsNotSend {
            fn is_send(&self) -> bool {
                false
            }
        }
        impl<T> IsNotSend for std::marker::PhantomData<T> {}
        struct Check<T>(std::marker::PhantomData<T>);
        impl<T: Send> Check<T> {
            fn is_send(&self) -> bool {
                true
            }
        }
        impl<T> std::ops::Deref for Check<T> {
            type Target = std::marker::PhantomData<T>;
            fn deref(&self) -> &Self::Target {
                &self.0
            }
        }
        assert!(!Check::<SharedCancelGuard>(PhantomData).is_send());
        assert!(Check::<Arc<AtomicBool>>(PhantomData).is_send());
    }
}
