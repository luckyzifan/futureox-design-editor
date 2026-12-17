//! Measurement-only freehand fitting benchmark. Feeds synthetic pointer
//! samples through the binary packed WASM ABI used by the live stroke preview
//! and reports timing, allocation counts and a bit-exact output hash.
use futureox_design_kernel::freehand::fit_packed;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

struct Counting;
static ALLOCS: AtomicU64 = AtomicU64::new(0);
static REALLOCS: AtomicU64 = AtomicU64::new(0);
static BYTES: AtomicU64 = AtomicU64::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        BYTES.fetch_add(layout.size() as u64, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        REALLOCS.fetch_add(1, Ordering::Relaxed);
        BYTES.fetch_add(
            new_size.saturating_sub(layout.size()) as u64,
            Ordering::Relaxed,
        );
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

fn samples(count: usize) -> Vec<f64> {
    let mut out = Vec::with_capacity(count * 3);
    for i in 0..count {
        let t = i as f64 * (36.0 / count as f64);
        let x = t * 18.0 + (t * 1.7).sin() * 12.0;
        let y = (t * 0.9).cos() * 24.0 + (t * 3.1).sin() * 3.5;
        let pressure = (0.25 + 0.65 * (t * 2.3).sin().abs()).clamp(0.0, 1.0);
        out.extend_from_slice(&[x, y, pressure]);
    }
    out
}

fn hash_words(words: &[f64]) -> String {
    let mut digest = Sha256::new();
    for word in words {
        digest.update(word.to_bits().to_le_bytes());
    }
    digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn percentiles(samples: &mut [f64]) -> (f64, f64) {
    samples.sort_by(f64::total_cmp);
    (
        samples[samples.len() / 2],
        samples[(samples.len() * 95).div_ceil(100) - 1],
    )
}

fn run(name: &str, count: usize, tolerance: f64, iterations: usize) -> Value {
    let triples = samples(count);
    let warm = fit_packed(&triples, tolerance, 0.015).unwrap();
    let expected = hash_words(&warm);
    let mut samples_ms = Vec::with_capacity(iterations);
    let mut hash = String::new();
    let mut words = 0;
    for _ in 0..iterations {
        let start = Instant::now();
        let fitted = fit_packed(&triples, tolerance, 0.015).unwrap();
        samples_ms.push(start.elapsed().as_secs_f64() * 1000.);
        hash = hash_words(&fitted);
        words = fitted.len();
    }
    assert_eq!(hash, expected, "output hash drifted for {name}");
    ALLOCS.store(0, Ordering::Relaxed);
    REALLOCS.store(0, Ordering::Relaxed);
    BYTES.store(0, Ordering::Relaxed);
    let fitted = fit_packed(&triples, tolerance, 0.015).unwrap();
    let allocs = ALLOCS.load(Ordering::Relaxed);
    let reallocs = REALLOCS.load(Ordering::Relaxed);
    let bytes = BYTES.load(Ordering::Relaxed);
    assert_eq!(hash_words(&fitted), expected);
    let (p50, p95) = percentiles(&mut samples_ms);
    json!({
        "name": name,
        "inputSamples": count,
        "outputWords": words,
        "iterations": iterations,
        "p50Ms": p50,
        "p95Ms": p95,
        "allocsPerCall": allocs,
        "reallocsPerCall": reallocs,
        "requestedBytesPerCall": bytes,
        "outputHash": hash,
    })
}

fn main() {
    let scenarios = vec![
        run("dot-1", 1, 0.8, 2000),
        run("short-64", 64, 0.8, 500),
        run("preview-320", 320, 0.8, 300),
        run("long-1024", 1024, 0.8, 100),
        run("dense-2048", 2048, 0.8, 50),
    ];
    println!(
        "{}",
        json!({"benchmark": "freehand_fit_packed", "scenarios": scenarios})
    );
}
