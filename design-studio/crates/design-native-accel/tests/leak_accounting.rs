//! Deterministic Rust-heap leak accounting for native-accelerator wrappers.
//!
//! The native C/C++ kernels are allocation-free; the Rust wrappers must leave
//! exactly the caller-owned allocations with the caller after return/drop.

use futureox_design_native_accel::gpu_buffer_simd::{
    append_strided_rows, unorm8_to_f32_vec,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

struct CountingAllocator;

static LIVE_BYTES: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: delegates to the system allocator with the caller's layout.
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            LIVE_BYTES.fetch_add(layout.size() as isize, Ordering::SeqCst);
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: delegates to the system allocator with the caller's layout.
        unsafe { System.dealloc(ptr, layout) };
        LIVE_BYTES.fetch_sub(layout.size() as isize, Ordering::SeqCst);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        // SAFETY: delegates to the system allocator with the caller's layout.
        let out = unsafe { System.realloc(ptr, layout, new_size) };
        if !out.is_null() {
            LIVE_BYTES.fetch_add(
                new_size as isize - layout.size() as isize,
                Ordering::SeqCst,
            );
        }
        out
    }
}

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

#[test]
fn unorm_and_strided_packing_wrappers_release_temporary_allocations() {
    let bytes: Vec<u8> = (0..(1usize << 16))
        .map(|i| ((i * 73 + 19) & 0xFF) as u8)
        .collect();
    let rows = 257usize;
    let row_bytes = 259usize;
    let stride = 320usize;
    let packed: Vec<u8> = (0..rows * stride)
        .map(|i| ((i * 29 + 7) & 0xFF) as u8)
        .collect();

    // Warm lazy one-time state before reading the live-byte baseline.
    let _ = unorm8_to_f32_vec(&bytes);
    let mut prefix = Vec::new();
    append_strided_rows(&packed, stride, row_bytes, rows, &mut prefix).unwrap();
    drop(prefix);

    let baseline = LIVE_BYTES.load(Ordering::SeqCst);
    for _ in 0..24 {
        let floats = unorm8_to_f32_vec(&bytes);
        assert_eq!(floats.len(), bytes.len());
        drop(floats);

        let mut out = Vec::with_capacity(128);
        out.extend_from_slice(&[1, 2, 3]);
        append_strided_rows(&packed, stride, row_bytes, rows, &mut out).unwrap();
        assert_eq!(out.len(), 3 + rows * row_bytes);
        drop(out);
    }
    let after = LIVE_BYTES.load(Ordering::SeqCst);
    assert_eq!(
        after, baseline,
        "live Rust allocation bytes drifted by {} after balanced wrapper cycles",
        after - baseline
    );
}
