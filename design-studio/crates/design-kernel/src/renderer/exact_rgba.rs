use super::{Engine, ExactViewportKey, RenderOptions, Stats, TiledAssembly, display_pressure};

impl Engine {
    /// Byte display. An integer analytic camera used to rebuild world tiles
    /// even when a pan missed most of them. On real 117.sketch that cold batch
    /// disagreed with the exact viewport by one channel, so the exact frame is
    /// the certified display. Recent cameras stay cached within one shared
    /// byte budget, so a repeat or a reversal copies them. A later analytic
    /// camera with the same sample phase and an integer device-pixel
    /// translation reuses that frame and rasters only the exposed band plus
    /// effect support. Figma subpixel keeps the tiled batch. Export profiles
    /// and screen-anchored checkerboards keep their own sampling. Analytic
    /// pressure falls through to that batch.
    pub(crate) fn render_exact(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        if self.off_bucket_analytic_exact_display(options) {
            // Reuse only the exact same camera; never shift or resample this
            // off-bucket frame. First miss only remembers the key, and the
            // second consecutive miss admits bytes into the existing cap.
            crate::render_cancellation::checkpoint()?;
            if let Some(bytes) = self.recall_exact_viewport(options) {
                crate::render_cancellation::checkpoint()?;
                self.settled_off_bucket_exact = None;
                self.stats = Stats::default();
                return Ok(bytes);
            }
            let key = ExactViewportKey::from_options(self.content_revision(), options);
            let repeated = key.as_ref().is_some_and(|key| self.settled_off_bucket_exact.as_ref() == Some(key));
            let bytes = self.render_unretained(options)?;
            crate::render_cancellation::checkpoint()?;
            let current = ExactViewportKey::from_options(self.content_revision(), options);
            if repeated && key == current {
                self.remember_exact_viewport(options, &bytes)?;
                self.settled_off_bucket_exact = None;
            } else {
                self.settled_off_bucket_exact = current;
            }
            return Ok(bytes);
        }
        self.settled_off_bucket_exact = None;
        if self.analytic_exact_display(options) {
            crate::render_cancellation::checkpoint()?;
            if let Some(bytes) = self.recall_exact_viewport(options) {
                crate::render_cancellation::checkpoint()?;
                // Replaying RGBA bytes does no painter work for this frame.
                self.stats = Stats::default();
                return Ok(bytes);
            }
            if let Ok(Some(bytes)) = self.shift_exact_pan(options) {
                crate::render_cancellation::checkpoint()?;
                self.remember_exact_viewport(options, &bytes)?;
                return Ok(bytes);
            }
            match self.render_unretained(options) {
                Ok(bytes) => {
                    crate::render_cancellation::checkpoint()?;
                    self.remember_exact_viewport(options, &bytes)?;
                    return Ok(bytes);
                }
                Err(error)
                    if error == crate::export::BACKDROP_PADDING_BUDGET_ERROR
                        || display_pressure(&error) =>
                {
                    crate::render_cancellation::checkpoint()?;
                }
                Err(error) => return Err(error),
            }
        }
        if self.integer_bucket_residency(options) {
            match self.assemble_tiled_frame(options, None, TiledAssembly::BudgetFallback) {
                Ok(frame) => return Ok(frame.rgba),
                // The tiled route must admit the support of complete world
                // tiles. The existing viewport renderer can still paint a
                // smaller certified dependency region and keeps its own cap.
                Err(error)
                    if error == crate::export::BACKDROP_PADDING_BUDGET_ERROR
                        || (options.raster_profile.is_device_export()
                            && error == "Compositing memory budget exceeded") => {}
                Err(error) => return Err(error),
            }
        }
        self.render_unretained(options)
    }
}
