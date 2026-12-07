//! Kernel worker-count policy.
//!
//! One count feeds every native CPU fan-out — the persistent worker pool, the
//! tile rasteriser and the scanline painter — so a batch split on one path
//! matches the others. It is derived from the host's available parallelism,
//! never from a document, a render option or an RPC field, and the launching
//! host may pin it once through `CORE_KERNEL_WORKERS`.
//!
//! The count only changes how work is split. Every split produces the same
//! bytes: tile results, scanline rows and indexed batch results are written to
//! fixed positions and assembled in a fixed order.

use std::sync::OnceLock;

/// Environment variable a trusted host (the desktop launcher, a benchmark
/// driver) may set to pin the worker count. Invalid values fail closed to the
/// detected count instead of widening it.
pub(crate) const WORKERS_ENV: &str = "CORE_KERNEL_WORKERS";

/// Sanity bound on threads the kernel will start on one host. It keeps a
/// malformed or absurd override from exhausting thread stacks; it is not a
/// performance target.
pub(crate) const MAX_WORKERS: usize = 64;

/// Resolve the worker count from a hardware reading and an optional override.
///
/// `0` hardware readings (unknown) mean one worker. An override outside
/// `1..=MAX_WORKERS` or unparsable keeps the detected count: a policy value
/// that cannot be honoured is not silently promoted to a different one.
pub(crate) fn resolve(available: usize, override_text: Option<&str>) -> usize {
    let detected = available.clamp(1, MAX_WORKERS);
    match override_text {
        Some(text) => text
            .trim()
            .parse::<usize>()
            .ok()
            .filter(|workers| (1..=MAX_WORKERS).contains(workers))
            .unwrap_or(detected),
        None => detected,
    }
}

static WORKERS: OnceLock<usize> = OnceLock::new();

/// Worker count for the current process, read once.
pub(crate) fn workers() -> usize {
    *WORKERS.get_or_init(|| {
        let available = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1);
        let override_text = std::env::var(WORKERS_ENV).ok();
        resolve(available, override_text.as_deref())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_count_follows_the_host_and_fails_closed_on_bad_overrides() {
        // No override: the hardware reading, bounded by the sanity limit.
        assert_eq!(resolve(4, None), 4);
        assert_eq!(resolve(1, None), 1);
        assert_eq!(resolve(0, None), 1, "an unknown reading means one worker");
        assert_eq!(resolve(usize::MAX, None), MAX_WORKERS);
        // A valid override wins, including surrounding whitespace.
        assert_eq!(resolve(4, Some("2")), 2);
        assert_eq!(resolve(4, Some("3")), 3);
        assert_eq!(resolve(4, Some(" 3 ")), 3);
        assert_eq!(resolve(4, Some("64")), MAX_WORKERS);
        // Anything else keeps the detected count: never zero, never wider.
        for invalid in ["0", "-1", "lots", "", "65", "999999999999999999999"] {
            assert_eq!(resolve(4, Some(invalid)), 4, "override {invalid:?} was honoured");
        }
    }

    #[test]
    fn every_native_fan_out_reads_the_same_count() {
        let expected = workers();
        assert!((1..=MAX_WORKERS).contains(&expected));
        assert_eq!(crate::scanline_parallel::workers(), expected);
        assert_eq!(crate::parallelism::workers(), expected);
        assert_eq!(
            crate::worker_pool::global().concurrency().min(MAX_WORKERS),
            expected.min(MAX_WORKERS),
            "the pool participates with one calling thread plus its helpers"
        );
    }
}