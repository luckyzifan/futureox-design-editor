//! Parallel scanline bands for the CPU painter.
//!
//! Each worker owns a contiguous run of rows and writes only those pixels.
//! Small regions stay on the calling thread. Wasm has no worker threads.
//!
//! Native bands run on a persistent, bounded rayon pool instead of spawning
//! and joining OS threads on every call. Rows are independent and the per-row
//! function is unchanged, so parallel output stays byte-identical to the
//! serial path; error precedence (final band first, then earliest band) is
//! preserved as well.
use std::cell::Cell;

const MIN_ROWS: u32 = 32;
const MIN_PIXELS: u64 = 262_144;

std::thread_local! {
    static FORCE_SERIAL: Cell<bool> = const { Cell::new(false) };
}

pub struct ForceSerial;

impl ForceSerial {
    pub fn new() -> Self {
        FORCE_SERIAL.with(|flag| flag.set(true));
        Self
    }
}

impl Drop for ForceSerial {
    fn drop(&mut self) {
        FORCE_SERIAL.with(|flag| flag.set(false));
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

pub fn workers() -> usize {
    #[cfg(target_arch = "wasm32")]
    {
        1
    }
    // Windows desktops are commonly 16-24 logical cores, but this pool was
    // capped at four threads. Rows are independent (blur/present reduce to the
    // same bytes as the serial path), and `worth` still keeps small regions on
    // the caller, so the cap follows the machine. Other platforms keep their
    // measured four-thread cap.
    #[cfg(all(not(target_arch = "wasm32"), windows))]
    {
        std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1)
            .clamp(1, 16)
    }
    #[cfg(all(not(target_arch = "wasm32"), not(windows)))]
    {
        std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1)
            .clamp(1, 4)
    }
}

/// Run `f(local_row, row_pixels)` over `pixels`, split into whole rows of `stride`.
/// The serial path is the calling thread, in order. The parallel path uses the
/// same per-row function on disjoint rows.
pub fn map_rows<E, F>(pixels: &mut [crate::blend::Pixel], stride: usize, f: F) -> Result<(), E>
where
    E: Send,
    F: Fn(usize, &mut [crate::blend::Pixel]) -> Result<(), E> + Sync + Send,
{
    if stride == 0 || pixels.is_empty() {
        return Ok(());
    }
    let height = pixels.len() / stride;
    if height == 0 || pixels.len() != height * stride {
        return Ok(());
    }
    if !worth((height * stride) as u64, height as u32) {
        for (y, row) in pixels.chunks_mut(stride).enumerate() {
            f(y, row)?;
        }
        return Ok(());
    }
    #[cfg(target_arch = "wasm32")]
    {
        for (y, row) in pixels.chunks_mut(stride).enumerate() {
            f(y, row)?;
        }
        Ok(())
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let worker_count = workers().min(height);
        let band_rows = height.div_ceil(worker_count);
        let f = &f;
        ensure_pool();
        let mut bands: Vec<&mut [crate::blend::Pixel]> =
            pixels.chunks_mut(band_rows * stride).collect();
        let caller = bands.pop();
        let slots: Vec<std::sync::Mutex<Option<Result<(), E>>>> =
            bands.iter().map(|_| std::sync::Mutex::new(None)).collect();
        let mut failure: Option<E> = None;
        // Scoped fan-out on the persistent global pool: helper bands run on
        // parked pool threads (no per-call OS thread creation), the caller
        // keeps its own band and its thread-local cancellation probe, and
        // rayon propagates helper panics when the scope exits.
        rayon::scope(|scope| {
            for ((band_index, band), slot) in bands.into_iter().enumerate().zip(&slots) {
                scope.spawn(move |_| {
                    let start = band_index * band_rows;
                    let mut result = Ok(());
                    for (offset, row) in band.chunks_mut(stride).enumerate() {
                        if let Err(error) = f(start + offset, row) {
                            result = Err(error);
                            break;
                        }
                    }
                    *slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(result);
                });
            }
            if let Some(band) = caller {
                let start = slots.len() * band_rows;
                for (offset, row) in band.chunks_mut(stride).enumerate() {
                    if let Err(error) = f(start + offset, row) {
                        failure = Some(error);
                        break;
                    }
                }
            }
        });
        // Historical precedence: the caller (final) band's error wins, then
        // the earliest helper band error in row order.
        for slot in slots {
            if let Some(Err(error)) = slot
                .into_inner()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
            {
                if failure.is_none() {
                    failure = Some(error);
                }
            }
        }
        match failure {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

/// Initialize the persistent global rayon pool once, capped at `workers() - 1`
/// helpers so the participating caller stays within the measured platform cap.
/// Distinct from the runtime `WorkerPool` (which serves 'static batch jobs);
/// both park when idle and stay within their measured caps. If another
/// component already built the global pool, that pool is used unchanged.
#[cfg(not(target_arch = "wasm32"))]
fn ensure_pool() {
    static INIT: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    INIT.get_or_init(|| {
        let helpers = workers().saturating_sub(1).max(1);
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(helpers)
            .thread_name(|index| format!("futureox-scanline-{index}"))
            .build_global();
    });
}

#[cfg(test)]
mod tests {
    use super::{map_rows, workers};
    use crate::blend::Pixel;

    #[test]
    fn worker_count_respects_platform_cap() {
        let count = workers();
        assert!(count >= 1);
        #[cfg(windows)]
        assert!(count <= 16);
        #[cfg(not(any(windows, target_arch = "wasm32")))]
        assert!(count <= 4);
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
