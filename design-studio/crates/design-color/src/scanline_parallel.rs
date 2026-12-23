//! Parallel scanline bands for the CPU painter.
//!
//! Each worker owns a contiguous run of rows and writes only those pixels.
//! Small regions stay on the calling thread. Wasm has no worker threads.
//! Native helpers are reused across frames without moving the caller to the pool.
use std::cell::Cell;

#[cfg(not(target_arch = "wasm32"))]
const MIN_ROWS: u32 = 32;
#[cfg(not(target_arch = "wasm32"))]
const MIN_PIXELS: u64 = 262_144;

std::thread_local! {
    static FORCE_SERIAL: Cell<bool> = const { Cell::new(false) };
}

pub struct ForceSerial {
    previous: bool,
    // Restore the same thread-local slot that was changed on entry.
    _thread_bound: std::marker::PhantomData<std::rc::Rc<()>>,
}

impl ForceSerial {
    pub fn new() -> Self {
        Self {
            previous: FORCE_SERIAL.with(|flag| flag.replace(true)),
            _thread_bound: std::marker::PhantomData,
        }
    }
}

impl Drop for ForceSerial {
    fn drop(&mut self) {
        FORCE_SERIAL.with(|flag| flag.set(self.previous));
    }
}

pub fn worth(pixels: u64, rows: u32) -> bool {
    if FORCE_SERIAL.with(|flag| flag.get()) {
        return false;
    }
    static SERIAL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *SERIAL.get_or_init(|| std::env::var_os("CPU_SCANLINE_SERIAL").is_some()) {
        return false;
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (pixels, rows);
        false
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        rows >= MIN_ROWS && pixels >= MIN_PIXELS && workers() >= 2
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn resolve_worker_count(
    perf_core_count: Option<usize>,
    available_parallelism: Option<usize>,
) -> usize {
    let cap = if cfg!(any(target_os = "macos", target_os = "ios")) {
        12
    } else {
        16
    };
    perf_core_count
        .filter(|&count| count > 0)
        .or_else(|| available_parallelism.filter(|&count| count > 0))
        .unwrap_or(1)
        .clamp(1, cap)
}

pub fn workers() -> usize {
    // `worth` asks this for every candidate region, and the native host query
    // reads OS CPU topology. Heterogeneous performance-core counts are fixed
    // for the process lifetime, so the first resolved count is cached here
    // instead of re-querying topology per composite.
    static COUNT: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *COUNT.get_or_init(|| {
        #[cfg(target_arch = "wasm32")]
        {
            1
        }
        // All native hosts bind the persistent scanline pool to physical
        // performance cores through the shared detector: Apple Silicon P-cores
        // (`hw.perflevel0.physicalcpu`), Linux highest-`cpu_capacity` physical
        // cores (affinity-aware), and Windows highest efficiency-class cores.
        // If topology is unavailable, fall back to logical
        // `available_parallelism()`. Caps remain 12 on macOS/iOS and 16 on
        // Linux/Windows.
        #[cfg(not(target_arch = "wasm32"))]
        {
            resolve_worker_count(
                futureox_design_native_accel::host_perf_core_count(),
                std::thread::available_parallelism()
                    .ok()
                    .map(|count| count.get()),
            )
        }
    })
}

/// Run `f(local_row, row_pixels)` over `pixels`, split into whole rows of `stride`.
/// The final band stays on the calling thread with its cancellation probe.
pub fn map_rows<E, F>(pixels: &mut [crate::blend::Pixel], stride: usize, f: F) -> Result<(), E>
where
    E: Send,
    F: Fn(usize, &mut [crate::blend::Pixel]) -> Result<(), E> + Sync + Send,
{
    map_rows_with(pixels, stride, || (), |start, (), row| f(start, row))
}

/// [`map_rows`] with state that every band owns alone. `make` runs on the
/// calling thread once per band and `f` receives that band's state by
/// reference, so nothing is shared between helpers. Use it when one row needs
/// sampling state that cannot be shared across threads.
pub fn map_rows_with<T, E, M, F>(
    pixels: &mut [crate::blend::Pixel],
    stride: usize,
    make: M,
    f: F,
) -> Result<(), E>
where
    T: Send,
    E: Send,
    M: Fn() -> T,
    F: Fn(usize, &T, &mut [crate::blend::Pixel]) -> Result<(), E> + Sync + Send,
{
    if stride == 0 || pixels.is_empty() {
        return Ok(());
    }
    let height = pixels.len() / stride;
    if height == 0 || pixels.len() != height * stride {
        return Ok(());
    }
    let apply_rows = |start, state: &T, band: &mut [crate::blend::Pixel]| {
        for (offset, row) in band.chunks_mut(stride).enumerate() {
            f(start + offset, state, row)?;
        }
        Ok(())
    };

    #[cfg(not(target_arch = "wasm32"))]
    if worth(pixels.len() as u64, height as u32)
        && let Some(pool) = scanline_pool()
    {
        let band_rows = height.div_ceil(workers().min(height));
        let mut bands: Vec<_> = pixels.chunks_mut(band_rows * stride).collect();
        let caller = bands.pop();
        let caller_start = bands.len() * band_rows;
        let mut states: Vec<T> = (0..=bands.len()).map(|_| make()).collect();
        let caller_state = states.pop();
        let mut failures: Vec<_> = bands.iter().map(|_| None).collect();
        let apply_rows = &apply_rows;
        // in_place_scope runs the final band here and lets the bounded pool
        // execute only the helper bands on disjoint rows.
        let failure = pool.in_place_scope(|scope| {
            for (((index, band), state), failure) in
                bands.into_iter().enumerate().zip(states).zip(&mut failures)
            {
                scope.spawn(move |_| {
                    *failure = apply_rows(index * band_rows, &state, band).err();
                });
            }
            caller
                .zip(caller_state)
                .and_then(|(band, state)| apply_rows(caller_start, &state, band).err())
        });
        // Preserve precedence: caller first, then helper errors in row order.
        return failure
            .or_else(|| failures.into_iter().flatten().next())
            .map_or(Ok(()), Err);
    }

    apply_rows(0, &make(), pixels)
}

/// Execute `f(band_index, band, is_caller)` across pre-partitioned disjoint
/// bands on the persistent bounded `scanline_pool`, keeping the final band on
/// the calling thread (`is_caller = true`) so thread-local cancellation probes
/// run without spawning/joining OS threads per call.
pub fn run_bands<T, E, F>(bands: Vec<T>, parallel: bool, f: F) -> Result<(), E>
where
    T: Send,
    E: Send,
    F: Fn(usize, T, bool) -> Result<(), E> + Sync + Send,
{
    if bands.is_empty() {
        return Ok(());
    }
    if bands.len() == 1 || !parallel {
        for (index, band) in bands.into_iter().enumerate() {
            f(index, band, true)?;
        }
        return Ok(());
    }
    #[cfg(not(target_arch = "wasm32"))]
    if !FORCE_SERIAL.with(|flag| flag.get())
        && let Some(pool) = scanline_pool()
    {
        let mut bands = bands;
        let caller = bands.pop();
        let caller_index = bands.len();
        let mut failures: Vec<Option<E>> = (0..bands.len()).map(|_| None).collect();
        let f_ref = &f;
        let caller_failure = pool.in_place_scope(|scope| {
            for ((index, band), slot) in bands.into_iter().enumerate().zip(&mut failures) {
                scope.spawn(move |_| {
                    *slot = f_ref(index, band, false).err();
                });
            }
            caller.and_then(|band| f_ref(caller_index, band, true).err())
        });
        return caller_failure
            .or_else(|| failures.into_iter().flatten().next())
            .map_or(Ok(()), Err);
    }
    for (index, band) in bands.into_iter().enumerate() {
        f(index, band, true)?;
    }
    Ok(())
}

/// Dedicated helpers leave the application's global Rayon configuration alone.
/// A host without enough resources for helpers can still render exact rows.
#[cfg(not(target_arch = "wasm32"))]
fn scanline_pool() -> Option<&'static rayon::ThreadPool> {
    static POOL: std::sync::OnceLock<Option<rayon::ThreadPool>> = std::sync::OnceLock::new();
    POOL.get_or_init(|| {
        rayon::ThreadPoolBuilder::new()
            .num_threads(workers().saturating_sub(1).max(1))
            .thread_name(|index| format!("futureox-scanline-{index}"))
            .build()
            .ok()
    })
    .as_ref()
}

#[cfg(test)]
mod tests {
    use super::{map_rows, workers};
    use crate::blend::Pixel;

    #[test]
    fn nested_serial_bands_restore_the_outer_worker_state() {
        let before = super::worth(512 * 512, 512);
        {
            let _outer = super::ForceSerial::new();
            {
                let _inner = super::ForceSerial::new();
                assert!(!super::worth(512 * 512, 512));
            }
            assert!(!super::worth(512 * 512, 512));
            assert_eq!(
                std::thread::spawn(|| super::worth(512 * 512, 512))
                    .join()
                    .unwrap(),
                before
            );
        }
        assert_eq!(super::worth(512 * 512, 512), before);
    }

    #[test]
    fn worker_count_respects_platform_cap() {
        let count = workers();
        assert!(count >= 1);
        #[cfg(target_arch = "wasm32")]
        assert_eq!(count, 1);
        #[cfg(all(
            not(target_arch = "wasm32"),
            any(target_os = "macos", target_os = "ios")
        ))]
        assert!(count <= 12);
        #[cfg(not(any(target_arch = "wasm32", target_os = "macos", target_os = "ios")))]
        assert!(count <= 16);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn worker_count_prefers_perf_cores_and_falls_back_safely() {
        let cap = if cfg!(any(target_os = "macos", target_os = "ios")) {
            12
        } else {
            16
        };
        assert_eq!(super::resolve_worker_count(Some(6), Some(10)), 6);
        assert_eq!(super::resolve_worker_count(None, Some(8)), 8);
        assert_eq!(super::resolve_worker_count(Some(0), Some(8)), 8);
        assert_eq!(super::resolve_worker_count(None, Some(0)), 1);
        assert_eq!(super::resolve_worker_count(None, None), 1);
        assert_eq!(super::resolve_worker_count(Some(1), Some(8)), 1);
        assert_eq!(super::resolve_worker_count(Some(99), Some(99)), cap);
        assert_eq!(super::resolve_worker_count(Some(99), None), cap);
        assert_eq!(super::resolve_worker_count(None, Some(99)), cap);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn worker_count_matches_cached_host_resolution() {
        let expected = super::resolve_worker_count(
            futureox_design_native_accel::host_perf_core_count(),
            std::thread::available_parallelism()
                .ok()
                .map(|count| count.get()),
        );
        assert_eq!(workers(), expected);
        assert_eq!(workers(), expected, "cached worker count stays stable");
    }

    fn row_value(y: usize, x: usize) -> Pixel {
        Pixel([y as f32 / 4096., x as f32 / 4096., 0.5, 1.])
    }

    #[test]
    fn parallel_map_rows_matches_serial_and_visits_every_row_once() {
        let stride = 1024usize;
        let height = 512usize;
        let mut parallel = vec![Pixel([0.; 4]); stride * height];
        map_rows(&mut parallel, stride, |y, row| {
            for (x, pixel) in row.iter_mut().enumerate() {
                *pixel = row_value(y, x);
            }
            Ok::<(), String>(())
        })
        .unwrap();
        for (y, row) in parallel.chunks(stride).enumerate() {
            for (x, pixel) in row.iter().enumerate() {
                assert_eq!(*pixel, row_value(y, x), "row {y} column {x}");
            }
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn caller_band_preserves_cancellation_and_error_precedence() {
        use futureox_design_foundation::render_cancellation;
        use std::sync::atomic::{AtomicBool, Ordering};

        let stride = 1024;
        let height = 512;
        let mut pixels = vec![Pixel([0.; 4]); stride * height];
        let caller = std::thread::current().id();
        let helper_seen = AtomicBool::new(false);
        let parallel =
            super::worth(pixels.len() as u64, height as u32) && super::scanline_pool().is_some();
        let result = render_cancellation::with_probe(
            || true,
            || {
                map_rows(&mut pixels, stride, |y, _| {
                    if std::thread::current().id() == caller {
                        render_cancellation::checkpoint()
                    } else {
                        helper_seen.store(true, Ordering::Relaxed);
                        if y == 0 {
                            Err("first helper failed".into())
                        } else {
                            Ok(())
                        }
                    }
                })
            },
        );
        assert_eq!(result.unwrap_err(), "PREVIEW_CANCELLED");
        assert_eq!(helper_seen.load(Ordering::Relaxed), parallel);
        assert!(render_cancellation::checkpoint().is_ok());
    }

    #[test]
    fn map_rows_propagates_row_errors() {
        let stride = 1024usize;
        let height = 512usize;
        let mut pixels = vec![Pixel([0.; 4]); stride * height];
        let error = map_rows(&mut pixels, stride, |y, _row| {
            if y == 300 {
                Err("row 300 failed".to_string())
            } else {
                Ok(())
            }
        });
        assert_eq!(error.unwrap_err(), "row 300 failed");
    }

    #[test]
    fn map_rows_with_keeps_one_state_per_band() {
        use std::cell::Cell;

        let stride = 1024usize;
        let height = 512usize;
        let run = || {
            let mut pixels = vec![Pixel([0.; 4]); stride * height];
            let next = Cell::new(0usize);
            super::map_rows_with(
                &mut pixels,
                stride,
                || {
                    next.set(next.get() + 1);
                    next.get()
                },
                |y, state: &usize, row: &mut [Pixel]| {
                    row[0] = Pixel([*state as f32, y as f32, 0., 1.]);
                    Ok::<(), String>(())
                },
            )
            .unwrap();
            (next.get(), pixels)
        };
        let (parallel_states, pixels) = run();
        let mut bands = Vec::new();
        for (y, row) in pixels.chunks_exact(stride).enumerate() {
            let [state, visited, _, _] = row[0].0;
            assert_eq!(visited, y as f32);
            if bands.last() != Some(&(state as usize)) {
                bands.push(state as usize);
            }
        }
        assert_eq!(bands.len(), parallel_states);
        assert!(
            bands
                .iter()
                .all(|state| (1..=parallel_states).contains(state))
        );
        assert!(
            bands.windows(2).all(|pair| pair[0] != pair[1]),
            "adjacent bands must not share a state"
        );
        let _serial = super::ForceSerial::new();
        let (serial_states, serial) = run();
        assert_eq!(serial_states, 1);
        assert!(serial.chunks_exact(stride).all(|row| row[0].0[0] == 1.));
    }

    #[test]
    fn empty_and_ragged_buffers_stay_serial() {
        let mut empty: Vec<Pixel> = Vec::new();
        map_rows(&mut empty, 16, |_, _| Ok::<(), String>(())).unwrap();
        // Not a whole number of rows: the historical contract returns Ok
        // without touching the buffer.
        let mut ragged = vec![Pixel([1.; 4]); 17];
        map_rows(&mut ragged, 16, |_, _| -> Result<(), String> {
            panic!("must not run")
        })
        .unwrap();
        assert!(ragged.iter().all(|pixel| *pixel == Pixel([1.; 4])));
    }
}
