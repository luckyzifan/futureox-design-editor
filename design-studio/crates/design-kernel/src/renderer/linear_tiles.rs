use super::{Budget, COMPOSITING_BYTES, CpuFramePlan, Engine, Pixel, Rect, RenderOptions, Stats};

impl Engine {
    pub(super) fn render_linear_tiles(
        &mut self,
        options: &RenderOptions,
        png: bool,
    ) -> Result<Vec<Pixel>, String> {
        let mut pixels = vec![Pixel::default(); options.width as usize * options.height as usize];
        let mut stats = Stats::default();
        let tile_side = if options.raster_profile.is_export() {
            256
        } else {
            512
        };
        let mut retried = false;
        let mut plan = (!self.display_degrade
            && (options.width > tile_side || options.height > tile_side))
            .then(CpuFramePlan::new);
        for y in (0..options.height).step_by(tile_side as usize) {
            for x in (0..options.width).step_by(tile_side as usize) {
                let w = (options.width - x).min(tile_side);
                let h = (options.height - y).min(tile_side);
                if x + w == options.width
                    && y + h == options.height
                    && let Some(frame) = &mut plan
                {
                    frame.last_tile();
                }
                let mut part = Rect::new(x as i32, y as i32, w, h);
                let mut pending = Vec::new();
                // Share the original ledger across all retries. Released planes
                // free live bytes, but their cumulative work stays charged.
                let budget = Budget::new(COMPOSITING_BYTES);
                loop {
                    let result = self.linear_rect_pixels_planned(
                        options,
                        part,
                        plan.as_mut(),
                        budget.clone(),
                    );
                    stats.accumulate(&self.stats);
                    if retried {
                        crate::export::check_png_work(&stats)?;
                    }
                    let rect = match result {
                        Ok(rect) => rect,
                        Err(error) if png && !self.display_degrade => {
                            let [a, b] = crate::export::split_png_tile(part, error)?;
                            crate::export::check_png_work(&stats)?;
                            crate::render_cancellation::checkpoint()?;
                            retried = true;
                            pending.push(b);
                            part = a;
                            continue;
                        }
                        Err(error) => return Err(error),
                    };
                    for (row, chunk) in rect.chunks_exact(part.w as usize).enumerate() {
                        let start =
                            (part.y as usize + row) * options.width as usize + part.x as usize;
                        pixels[start..start + part.w as usize].copy_from_slice(chunk);
                    }
                    let Some(sibling) = pending.pop() else { break };
                    crate::render_cancellation::checkpoint()?;
                    part = sibling;
                }
            }
        }
        self.stats = stats;
        Ok(pixels)
    }
}
