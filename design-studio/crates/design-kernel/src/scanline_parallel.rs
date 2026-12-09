//! Parallel scanline bands for the CPU painter.
//!
//! Each worker owns a contiguous run of rows and writes only those pixels.
//! Small regions stay on the calling thread. Wasm has no worker threads.
use std::cell::Cell;

const MIN_ROWS: u32 = 32;
const MIN_PIXELS: u64 = 262_144;

std::thread_local! {
    static FORCE_SERIAL: Cell<bool> = const { Cell::new(false) };
}

pub(crate) struct ForceSerial;

impl ForceSerial {
    pub(crate) fn new() -> Self {
        FORCE_SERIAL.with(|flag| flag.set(true));
        Self
    }
}

impl Drop for ForceSerial {
    fn drop(&mut self) {
        FORCE_SERIAL.with(|flag| flag.set(false));
    }
}

pub(crate) fn worth(pixels: u64, rows: u32) -> bool {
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

pub(crate) fn workers() -> usize {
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
pub(crate) fn map_rows<E, F>(pixels: &mut [crate::blend::Pixel], stride: usize, f: F) -> Result<(), E>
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
        let mut failure: Option<E> = None;
        let f = &f;
        std::thread::scope(|scope| {
            let mut bands: Vec<&mut [crate::blend::Pixel]> =
                pixels.chunks_mut(band_rows * stride).collect();
            let mut joins = Vec::with_capacity(bands.len().saturating_sub(1));
            let caller = bands.pop();
            for (band_index, band) in bands.into_iter().enumerate() {
                let start = band_index * band_rows;
                joins.push(scope.spawn(move || -> Result<(), E> {
                    for (offset, row) in band.chunks_mut(stride).enumerate() {
                        f(start + offset, row)?;
                    }
                    Ok(())
                }));
            }
            if let Some(band) = caller {
                let start = joins.len() * band_rows;
                for (offset, row) in band.chunks_mut(stride).enumerate() {
                    if let Err(error) = f(start + offset, row) {
                        failure = Some(error);
                        break;
                    }
                }
            }
            for join in joins {
                if let Err(error) = join.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)) {
                    if failure.is_none() {
                        failure = Some(error);
                    }
                }
            }
        });
        match failure {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ForceSerial, workers};
    use crate::blend::{Pixel, Surface};
    use crate::math::Rect;

    #[test]
    fn worker_count_respects_platform_cap() {
        let count = workers();
        assert!(count >= 1);
        #[cfg(windows)]
        assert!(count <= 16);
        #[cfg(not(any(windows, target_arch = "wasm32")))]
        assert!(count <= 4);
    }

    #[test]
    fn parallel_box_blur_matches_serial_scanlines() {
        let rect = Rect::new(-4, 7, 640, 420);
        let mut surface = Surface::new(rect).unwrap();
        for (index, pixel) in surface.pixels.iter_mut().enumerate() {
            let value = ((index * 17) % 251) as f32 / 255.;
            *pixel = Pixel([value, 1. - value, 0.25, if index % 11 == 0 { 0. } else { 1. }]);
        }
        let parallel = crate::effects::blur(&surface, 6.5).unwrap();
        let _serial = ForceSerial::new();
        let serial = crate::effects::blur(&surface, 6.5).unwrap();
        assert_eq!(parallel.pixels, serial.pixels);
    }

    #[test]
    fn parallel_present_matches_serial_pixels() {
        let document = r##"{"schemaVersion":1,"id":"scan","name":"scan","pages":[{"id":"p","name":"p","children":["grad","solid","blur"],"background":"#efeae2"}],"nodes":{"grad":{"id":"grad","kind":"rectangle","width":700,"height":460,"transform":[1,0,0,1,-30,-20],"opacity":0.9,"fills":[{"kind":"linear","color":"#ffffff","angle":28,"stops":[{"offset":0,"color":"#14325c"},{"offset":0.45,"color":"#e8d7a2"},{"offset":1,"color":"#9c2f2f"}]}]},"solid":{"id":"solid","kind":"ellipse","width":520,"height":340,"transform":[1,0,0,1,60,40],"fills":[{"kind":"solid","color":"#2f9d72","opacity":0.55}]},"blur":{"id":"blur","kind":"rectangle","width":360,"height":240,"transform":[1,0,0,1,90,70],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.8}],"effects":[{"kind":"background-blur","radius":7,"color":"#000000"}]}}}"##;
        let mut engine = crate::Engine::new();
        engine.load_document(document).expect("document");
        let options: crate::RenderOptions = serde_json::from_str(
            r#"{"pageId":"p","width":640,"height":420,"view":{"x":0,"y":0,"zoom":1},"transparent":false,"grid":false,"rasterProfile":"analytic"}"#,
        )
        .unwrap();
        let parallel = engine.render_unretained(&options).expect("parallel");
        let _serial = ForceSerial::new();
        let serial = engine.render_unretained(&options).expect("serial");
        assert_eq!(parallel, serial);
    }
}
