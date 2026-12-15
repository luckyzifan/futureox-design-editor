
use crate::device::RenderedFrame;
use futureox_design_kernel::tiled_renderer::UpdateStatus;
use futureox_design_kernel::{Engine, RenderOptions};
use serde::Serialize;
use std::time::Instant;

/// Honest counters for the host path, mirroring `TileCacheStats`' role.
#[derive(Clone, Debug, Default, Serialize)]
pub struct TiledHostStats {
    pub frames: usize,
    /// Frames served from tile or exact-viewport residency without a single
    /// rasterisation.
    pub unchanged_frames: usize,
    pub tiles_rasterised: usize,
    pub tiles_cached: usize,
    /// Frames presented from viewport pixels, including pixel previews.
    pub full_frames: usize,
    /// Viewport frames served from cached exact viewport bytes without a
    /// single viewport rasterisation.
    pub exact_viewport_reused_frames: usize,
    /// Viewport frames that rasterised pixels (cold or shifted exact viewport,
    /// an uncacheable mode, or a pixel preview).
    pub exact_viewport_rasterised_frames: usize,
    /// Legacy diagnostic counter. Settled host requests use their exact lattice.
    pub resampled_frames: usize,
    pub full_frame_reasons: Vec<&'static str>,
    pub raster_ms: f64,
    pub assemble_ms: f64,
    pub render_ms: f64,
}

pub struct TiledFrameHost {
    stats: TiledHostStats,
    /// Cumulative telemetry counter already booked into `stats` — the
    /// report's rasterisation axis is cumulative, the host books deltas.
    booked_rasterisation: u64,
}

impl Default for TiledFrameHost {
    fn default() -> Self {
        Self::new()
    }
}

impl TiledFrameHost {
    pub fn new() -> Self {
        TiledFrameHost {
            stats: TiledHostStats::default(),
            booked_rasterisation: 0,
        }
    }

    pub fn stats(&self) -> &TiledHostStats {
        &self.stats
    }

    /// Drop the kernel renderer state (device loss, document swap).
    pub fn clear(&mut self, engine: &mut Engine) {
        engine
            .tiled_renderer_mut()
            .remove_all_tiles_and_clear_dirty_regions();
        self.stats = TiledHostStats::default();
    }

    /// Render one frame through the kernel tiled renderer. `damage` is the
    /// world-space patch damage (`full` damage passes `None`).
    pub fn render(
        &mut self,
        engine: &mut Engine,
        options: &RenderOptions,
        damage: Option<&[[f64; 4]]>,
    ) -> Result<RenderedFrame, String> {
        let started = Instant::now();
        self.stats.frames += 1;
        if options.pixel_preview.is_some() {
            return self.full_frame(engine, options, "pixel preview", started);
        }
        let raster_started = Instant::now();
        let assembled = engine.render_tiled_frame(options, damage)?;
        if assembled.exact_viewport {
            self.stats.full_frames += 1;
            if assembled.exact_viewport_reused {
                self.stats.exact_viewport_reused_frames += 1;
            } else {
                self.stats.exact_viewport_rasterised_frames += 1;
            }
            let aligned = options.view.zoom == assembled.level_scale
                && options.view.x.fract() == 0.
                && options.view.y.fract() == 0.;
            self.stats.full_frame_reasons.push(if aligned { "viewport-dependent backdrop" } else { "unaligned camera" });
        }
        self.stats.raster_ms += raster_started.elapsed().as_secs_f64() * 1000.;
        if matches!(assembled.status, UpdateStatus::NoChange)
            && (!assembled.exact_viewport || assembled.exact_viewport_reused)
        {
            self.stats.unchanged_frames += 1;
        }
        let assemble_started = Instant::now();
        let rgba = assembled.rgba;
        self.stats.assemble_ms += assemble_started.elapsed().as_secs_f64() * 1000.;
        let rasterised_delta =
            (assembled.telemetry.rasterisation_count - self.booked_rasterisation) as usize;
        self.booked_rasterisation = assembled.telemetry.rasterisation_count;
        self.stats.tiles_rasterised += rasterised_delta;
        self.stats.tiles_cached += assembled.visible_tiles.saturating_sub(rasterised_delta);
        let render_ms = started.elapsed().as_secs_f64() * 1000.;
        self.stats.render_ms += render_ms;
        Ok(RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear: None,
            draw_calls: 0,
            submissions: 0,
            peak_texture_bytes: 0,
            render_ms,
            encode_ms: 0.,
            readback_ms: 0.,
        })
    }

    fn full_frame(
        &mut self,
        engine: &mut Engine,
        options: &RenderOptions,
        reason: &'static str,
        started: Instant,
    ) -> Result<RenderedFrame, String> {
        self.stats.full_frames += 1;
        self.stats.exact_viewport_rasterised_frames += 1;
        self.stats.full_frame_reasons.push(reason);
        let rgba = engine.render(options)?;
        let render_ms = started.elapsed().as_secs_f64() * 1000.;
        self.stats.render_ms += render_ms;
        Ok(RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear: None,
            draw_calls: 0,
            submissions: 0,
            peak_texture_bytes: 0,
            render_ms,
            encode_ms: 0.,
            readback_ms: 0.,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::fidelity::RasterProfile;
    use futureox_design_kernel::View;
    use serde_json::json;

    fn test_engine(with_backdrop: bool) -> Engine {
        let mut engine = Engine::new();
        let doc = if with_backdrop {
            json!({
                "schemaVersion": 1, "id": "d", "name": "tiled-host-backdrop",
                "pages": [{"id": "p", "name": "p", "children": ["ink", "blur"], "background": "#f7f4ee"}],
                "nodes": {
                    "ink": {"id": "ink", "kind": "rectangle", "width": 120, "height": 80,
                        "transform": [1, 0, 0, 1, 10, 12],
                        "fills": [{"kind": "solid", "color": "#467aee", "opacity": 0.65}]},
                    "blur": {"id": "blur", "kind": "rectangle", "width": 60, "height": 40,
                        "transform": [1, 0, 0, 1, 24, 18], "fills": [],
                        "effects": [{"kind": "background-blur", "radius": 4, "color": "#000000", "visible": true}]}
                }
            })
        } else {
            json!({
                "schemaVersion": 1, "id": "d", "name": "tiled-host",
                "pages": [{"id": "p", "name": "p", "children": ["r", "e"], "background": "#ffffff"}],
                "nodes": {
                    "r": {"id": "r", "kind": "rectangle", "width": 64, "height": 48,
                        "transform": [1, 0, 0, 1, 12, 16],
                        "fills": [{"kind": "solid", "color": "#467aee", "opacity": 0.65}]},
                    "e": {"id": "e", "kind": "ellipse", "width": 44, "height": 44,
                        "transform": [1, 0, 0, 1, 40, 24],
                        "fills": [{"kind": "solid", "color": "#d4532b", "opacity": 0.7}]}
                }
            })
        };
        engine.load_document(&doc.to_string()).unwrap();
        engine
    }

    fn options(zoom: f64) -> RenderOptions {
        RenderOptions {
            page_id: "p".into(),
            width: 160,
            height: 112,
            view: View {
                x: -11.,
                y: -7.,
                zoom,
            },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        }
    }

    #[test]
    fn stationary_off_bucket_analytic_settles_then_reuses_with_honest_stats() {
        let mut engine = test_engine(false);
        let mut host = TiledFrameHost::new();
        let opts = options(1.25);
        let expected = engine.render_unretained(&opts).unwrap();

        for index in 0..8 {
            let rendered = host.render(&mut engine, &opts, None).unwrap();
            assert_eq!(rendered.rgba, expected);
            let stats = host.stats();
            assert_eq!(stats.frames, index + 1);
            assert_eq!(stats.full_frames, index + 1);
            assert_eq!(
                stats.exact_viewport_rasterised_frames,
                (index + 1).min(2),
                "two consecutive misses may rasterise before admission"
            );
            assert_eq!(stats.exact_viewport_reused_frames, index.saturating_sub(1));
            assert_eq!(stats.unchanged_frames, index.saturating_sub(1));
        }
        let stats = host.stats();
        assert_eq!(
            stats.full_frames,
            stats.exact_viewport_reused_frames + stats.exact_viewport_rasterised_frames
        );
    }

    #[test]
    fn uncacheable_off_bucket_exact_viewports_are_never_counted_as_unchanged() {
        for (label, mut opts) in [
            ("checkerboard", {
                let mut o = options(1.25);
                o.checkerboard = true;
                o
            }),
            ("figma-subpixel", {
                let mut o = options(1.25);
                o.raster_profile = RasterProfile::FigmaSubpixel;
                o
            }),
        ] {
            let mut engine = test_engine(false);
            let mut host = TiledFrameHost::new();
            let expected = engine.render_unretained(&opts).unwrap();

            for _ in 0..4 {
                let rendered = host.render(&mut engine, &opts, None).unwrap();
                assert_eq!(rendered.rgba, expected, "{label}");
            }

            let stats = host.stats();
            assert_eq!(stats.frames, 4, "{label}");
            assert_eq!(stats.full_frames, 4, "{label}");
            assert_eq!(stats.exact_viewport_rasterised_frames, 4, "{label}");
            assert_eq!(stats.exact_viewport_reused_frames, 0, "{label}");
            assert_eq!(
                stats.unchanged_frames, 0,
                "{label}: re-rasterised exact viewport must not be counted as unchanged"
            );
            opts.pixel_preview = Some(1);
            let _ = host.render(&mut engine, &opts, None).unwrap();
            let stats = host.stats();
            assert_eq!(stats.full_frames, 5, "{label}");
            assert_eq!(stats.exact_viewport_rasterised_frames, 5, "{label}");
            assert_eq!(stats.exact_viewport_reused_frames, 0, "{label}");
            assert_eq!(stats.unchanged_frames, 0, "{label}");
        }
    }

    #[test]
    fn stationary_backdrop_off_bucket_settles_then_reuses_exact_viewport() {
        let mut engine = test_engine(true);
        let mut host = TiledFrameHost::new();
        let opts = options(1.25);
        let expected = engine.render_unretained(&opts).unwrap();

        for index in 0..6 {
            let rendered = host.render(&mut engine, &opts, None).unwrap();
            assert_eq!(rendered.rgba, expected);
            assert_eq!(
                host.stats().exact_viewport_rasterised_frames,
                (index + 1).min(2)
            );
            assert_eq!(host.stats().exact_viewport_reused_frames, index.saturating_sub(1));
            assert_eq!(host.stats().unchanged_frames, index.saturating_sub(1));
        }

        let stats = host.stats();
        assert_eq!(stats.frames, 6);
        assert_eq!(stats.full_frames, 6);
        assert_eq!(stats.full_frame_reasons.len(), 6);
    }

    #[test]
    fn aligned_bucket_tiled_residency_keeps_its_original_stats() {
        let mut engine = test_engine(false);
        let mut host = TiledFrameHost::new();
        let opts = options(1.);

        for _ in 0..4 {
            let _ = host.render(&mut engine, &opts, None).unwrap();
        }

        let stats = host.stats();
        assert_eq!(stats.frames, 4);
        assert_eq!(stats.full_frames, 0);
        assert_eq!(stats.exact_viewport_reused_frames, 0);
        assert_eq!(stats.exact_viewport_rasterised_frames, 0);
        assert_eq!(stats.unchanged_frames, 3);
    }
}
