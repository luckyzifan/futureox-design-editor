//! Fused coherent-plane assembly and mask lifetime release helpers on
//! [`Compositor`]. Every fused helper replays four per-plane draws that shared
//! one rectangle, one uniform block, and one stream position with a single MRT
//! draw; callers keep the historical per-plane path whenever the invariant does
//! not hold.

use super::{Compositor, Frame, GpuPaint, GpuPath, MaskKey, Pixel, Rect, Surface, blend, parameters, rgb};

impl Compositor<'_, '_, '_> {
    pub(super) fn release_path_mask(&mut self, path: &GpuPath) {
        let Some(key) = self.mask_lifetimes.single_use_key(path) else {
            return;
        };
        let mut released = [Surface {
            id: 0,
            rect: Rect::default(),
        }; 5];
        let mut len = 0usize;
        for sample in 0..=4 {
            if let Some(surface) = self.masks.remove(&key.to_mask_key(sample)) {
                released[len] = surface;
                len += 1;
            }
        }
        if len > 0 {
            self.frame.release(&released[..len]);
        }
    }

    pub(super) fn mask_planes(&mut self, p: &GpuPath) -> Result<[Surface; 4], String> {
        if self.plane_fusion()
            && !self.scene.float_compositing
            && let Some(area) = &p.area
        {
            let keys = [
                MaskKey::area(0, area.first, area.count, p.rect),
                MaskKey::area(1, area.first, area.count, p.rect),
                MaskKey::area(2, area.first, area.count, p.rect),
                MaskKey::area(3, area.first, area.count, p.rect),
            ];
            if let (Some(&m0), Some(&m1), Some(&m2), Some(&m3)) = (
                self.masks.get(&keys[0]),
                self.masks.get(&keys[1]),
                self.masks.get(&keys[2]),
                self.masks.get(&keys[3]),
            ) {
                return Ok([m0, m1, m2, m3]);
            }
            if keys.iter().all(|k| !self.masks.contains_key(k)) {
                let out = if p.count == 0 {
                    self.frame.empty_planes(p.rect)?
                } else {
                    self.frame.area_mask_planes(p.rect, area.first)?
                };
                for i in 0..4 {
                    self.masks.insert(keys[i], out[i]);
                }
                return Ok(out);
            }
        }
        Ok([
            self.mask(p, 0)?,
            self.mask(p, 1)?,
            self.mask(p, 2)?,
            self.mask(p, 3)?,
        ])
    }

    pub(super) fn combine_planes(
        &mut self,
        a: [Surface; 4],
        b: [Surface; 4],
        r: Rect,
        outside: bool,
    ) -> Result<[Surface; 4], String> {
        if self.plane_fusion()
            && !self.scene.float_compositing
            && a.iter().all(|s| s.rect == a[0].rect)
            && b.iter().all(|s| s.rect == b[0].rect)
        {
            return self.frame.combine_planes(a, b, r, outside);
        }
        Ok([
            self.combine(a[0], b[0], r, outside)?,
            self.combine(a[1], b[1], r, outside)?,
            self.combine(a[2], b[2], r, outside)?,
            self.combine(a[3], b[3], r, outside)?,
        ])
    }

    pub(super) fn plane_fusion(&self) -> bool {
        self.frame.plane_fusion()
    }

    pub(super) fn plane_set(surfaces: &[Surface]) -> Option<[Surface; 4]> {
        Frame::plane_set(surfaces)
    }

    /// Mode-35 constant-paint over for four coherent planes. `None` keeps the
    /// historical per-plane `paint_over` sequence. `planes` may be
    /// `blank_planes()` when starting a fresh layer of size `rect`.
    pub(super) fn paint_over_planes(
        &mut self,
        paint: &GpuPaint,
        masks: &[Surface; 4],
        planes: [Surface; 4],
        rect: Rect,
    ) -> Result<Option<[Surface; 4]>, String> {
        if self.scene.float_compositing || paint.blend != "normal" {
            return Ok(None);
        }
        let Some(color) = paint.constant_color() else {
            return Ok(None);
        };
        let rgb = rgb(self.scene, color)?;
        let alpha = self.scene.colors.get(color).map_or(1., |c| c[3]);
        let source = Pixel::rgba(rgb[0], rgb[1], rgb[2], alpha).opacity(paint.opacity as f32);
        let mut u = parameters(rect, &[planes[0], masks[0]]);
        u[16] = 35.;
        u[28..32].copy_from_slice(&source.0);
        Ok(Some(
            self.frame.solid_over_planes(rect, planes, *masks, u)?,
        ))
    }

    /// Mode-3 compose of four coherent planes.
    pub(super) fn compose_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        mode: &str,
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        let b = blend(mode)?;
        let mut inputs = vec![sources[0], destinations[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16] = 3.;
        u[17] = b;
        u[18] = opacity as f32;
        u[19] = f32::from(masks.is_some());
        let masks = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame.compose3_planes(sources, destinations, masks, u)
    }

    /// Mode-28/29 region replacement of four coherent planes: one fused copy
    /// of the backdrop snapshots, then one fused replace draw.
    pub(super) fn replace_region_planes(
        &mut self,
        mode: f32,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        let mut region = sources[0].rect.intersect(destinations[0].rect);
        if let Some(masks) = masks {
            region = region.intersect(masks[0].rect);
        }
        if region.empty() || opacity <= 0. {
            return Ok(destinations);
        }
        let snapshots = self.frame.snapshot_planes_rect(destinations, region)?;
        let mut inputs = vec![sources[0], snapshots[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16..20].copy_from_slice(&[
            mode,
            if mode == 28. { 1. } else { 0. },
            opacity as f32,
            f32::from(masks.is_some()),
        ]);
        let masks = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame
            .replace_planes(sources, snapshots, masks, destinations, u, region)?;
        self.frame.release(&snapshots);
        Ok(destinations)
    }

    pub(super) fn interpolate_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        self.replace_region_planes(28., sources, destinations, opacity, masks)
    }

    /// Same decision tree as `merge`, replayed as one MRT draw. `None` keeps
    /// the historical per-plane loop (float surfaces).
    pub(super) fn merge_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        mode: &str,
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<Option<[Surface; 4]>, String> {
        if self.scene.float_compositing {
            return Ok(None);
        }
        if self.scene.integrated_blur && mode == "normal" {
            return Ok(Some(self.replace_region_planes(
                29.,
                sources,
                destinations,
                opacity,
                masks,
            )?));
        }
        if mode != "normal" {
            return Ok(Some(self.compose_planes(
                sources,
                destinations,
                mode,
                opacity,
                masks,
            )?));
        }
        let mut inputs = vec![sources[0], sources[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16..20].copy_from_slice(&[15., 0., opacity as f32, f32::from(masks.is_some())]);
        let mut region = sources[0].rect.intersect(destinations[0].rect);
        if let Some(masks) = masks {
            region = region.intersect(masks[0].rect);
        }
        if region.empty() {
            return Ok(Some(destinations));
        }
        let mask_planes = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame
            .merge15_planes(sources, mask_planes, destinations, u, Some(region))?;
        Ok(Some(destinations))
    }
}
