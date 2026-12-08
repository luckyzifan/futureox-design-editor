//! Lossless 9-patch plateau-compressed alpha blur and content-keyed cache.
//!
//! For any separable box-Gaussian blur of total half-width `S = r1 + r2 + r3`,
//! if a contiguous horizontal band of columns `[x_lo .. x_hi)` has width
//! `> 2 * S + 1` and every column in that band is bit-identical, then after
//! all three separable passes:
//! - columns `0 .. x_lo + S` are bit-identical to blurring a surface whose
//!   flat band is compressed to width `2 * S + 1`;
//! - every column in `x_lo + S .. x_hi - S` is bit-identical to the single
//!   center plateau column `x_lo + S` of the compressed surface;
//! - columns `x_hi - S .. width` are bit-identical to the compressed tail.
//!
//! The same theorem holds independently along Y. Compressing both axes shrinks
//! a large card/button shadow (e.g. `1000 x 600` with `r = 12, sigma = 8`) by
//! 10x-100x while guaranteeing **0 ULP bit-for-bit equality** with full-surface
//! convolution. Blurred compressed patches are memoized in a bounded
//! content-witness cache (never keyed by node ID).

use crate::blend::Surface;
use crate::math::Rect;
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// Upper bound on cached compressed alpha patches (8 MiB, content-free).
const MAX_CACHE_BYTES: usize = 8 * 1024 * 1024;
/// Upper bound on distinct cached compressed patches.
const MAX_CACHE_ENTRIES: usize = 128;
/// Single compressed patch size cap (2 MiB) so one giant patch never thrashes the cache.
const MAX_ENTRY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct AxisPlan {
    /// Original dimension length.
    orig: usize,
    /// Compressed dimension length (`<= orig`).
    comp: usize,
    /// Index in `[0 .. comp)` of the plateau sample repeated on expansion, if compressed.
    plateau: Option<PlateauSpan>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PlateauSpan {
    /// First original coordinate replaced by the plateau sample (`x_lo + S`).
    orig_start: usize,
    /// Exclusive original coordinate where the right/bottom tail resumes (`x_hi - S`).
    orig_end: usize,
    /// Coordinate in compressed space holding the repeated plateau sample (`x_lo + S`).
    comp_plateau: usize,
}

impl AxisPlan {
    fn identity(orig: usize) -> Self {
        Self {
            orig,
            comp: orig,
            plateau: None,
        }
    }

    #[inline]
    fn compressed_to_orig(self, c: usize) -> usize {
        match self.plateau {
            None => c,
            Some(p) => {
                if c <= p.comp_plateau {
                    c
                } else {
                    // Right/bottom tail in compressed space starts at `p.comp_plateau + 1`
                    // and maps to `p.orig_end .. self.orig`? Wait: we keep `S` copies of
                    // the plateau after `p.comp_plateau` so the tail sees `S` identical
                    // plateau neighbors to its left!
                    let removed = p.orig_end - p.orig_start - 1;
                    c + removed
                }
            }
        }
    }
}

/// Find the longest contiguous band `[lo .. hi)` along X whose columns are all
/// bit-identical in alpha, and build a lossless compression plan if `hi - lo > 2 * support + 1`.
fn plan_x(alpha: &Surface, support: usize) -> AxisPlan {
    let w = alpha.rect.w as usize;
    let h = alpha.rect.h as usize;
    let min_flat = 2 * support + 2;
    if w < min_flat || h == 0 {
        return AxisPlan::identity(w);
    }

    let col_eq = |a: usize, b: usize| -> bool {
        for y in 0..h {
            let row = y * w;
            if alpha.pixels[row + a].0[3].to_bits() != alpha.pixels[row + b].0[3].to_bits() {
                return false;
            }
        }
        true
    };

    let mut best_lo = 0usize;
    let mut best_len = 0usize;
    let mut x = 0usize;
    while x < w {
        let mut end = x + 1;
        while end < w && col_eq(x, end) {
            end += 1;
        }
        let len = end - x;
        if len > best_len {
            best_lo = x;
            best_len = len;
        }
        x = end;
    }

    if best_len < min_flat {
        return AxisPlan::identity(w);
    }
    let best_hi = best_lo + best_len;
    let orig_start = best_lo + support;
    let orig_end = best_hi - support;
    // `orig_end - orig_start >= 2`, so removing `orig_end - orig_start - 1`
    // plateau columns leaves exactly `2 * support + 1` identical flat columns.
    let removed = orig_end - orig_start - 1;
    AxisPlan {
        orig: w,
        comp: w - removed,
        plateau: Some(PlateauSpan {
            orig_start,
            orig_end,
            comp_plateau: orig_start,
        }),
    }
}

/// Find the longest contiguous band `[lo .. hi)` along Y whose rows are all
/// bit-identical in alpha, and build a lossless compression plan if `hi - lo > 2 * support + 1`.
fn plan_y(alpha: &Surface, support: usize) -> AxisPlan {
    let w = alpha.rect.w as usize;
    let h = alpha.rect.h as usize;
    let min_flat = 2 * support + 2;
    if h < min_flat || w == 0 {
        return AxisPlan::identity(h);
    }

    let row_eq = |a: usize, b: usize| -> bool {
        let ra = &alpha.pixels[a * w..(a + 1) * w];
        let rb = &alpha.pixels[b * w..(b + 1) * w];
        ra.iter()
            .zip(rb)
            .all(|(pa, pb)| pa.0[3].to_bits() == pb.0[3].to_bits())
    };

    let mut best_lo = 0usize;
    let mut best_len = 0usize;
    let mut y = 0usize;
    while y < h {
        let mut end = y + 1;
        while end < h && row_eq(y, end) {
            end += 1;
        }
        let len = end - y;
        if len > best_len {
            best_lo = y;
            best_len = len;
        }
        y = end;
    }

    if best_len < min_flat {
        return AxisPlan::identity(h);
    }
    let best_hi = best_lo + best_len;
    let orig_start = best_lo + support;
    let orig_end = best_hi - support;
    let removed = orig_end - orig_start - 1;
    AxisPlan {
        orig: h,
        comp: h - removed,
        plateau: Some(PlateauSpan {
            orig_start,
            orig_end,
            comp_plateau: orig_start,
        }),
    }
}

#[derive(Clone, PartialEq, Eq)]
struct PatchKey {
    w: u32,
    h: u32,
    sigma_bits: u64,
    alpha_bits: Vec<u32>,
}

impl Hash for PatchKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.w.hash(state);
        self.h.hash(state);
        self.sigma_bits.hash(state);
        self.alpha_bits.hash(state);
    }
}

struct CachedPatch {
    blurred_alpha: Arc<Vec<f32>>,
    bytes: usize,
    tick: u64,
}

#[derive(Default)]
struct NinePatchCache {
    entries: HashMap<PatchKey, CachedPatch>,
    bytes: usize,
    tick: u64,
    hits: u64,
    misses: u64,
}

impl NinePatchCache {
    fn get(&mut self, key: &PatchKey) -> Option<Arc<Vec<f32>>> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        if let Some(entry) = self.entries.get_mut(key) {
            entry.tick = tick;
            self.hits += 1;
            return Some(entry.blurred_alpha.clone());
        }
        self.misses += 1;
        None
    }

    fn insert(&mut self, key: PatchKey, blurred_alpha: Arc<Vec<f32>>) {
        let bytes = key.alpha_bits.len() * 4 + blurred_alpha.len() * 4 + 128;
        if bytes > MAX_ENTRY_BYTES {
            return;
        }
        if let Some(old) = self.entries.remove(&key) {
            self.bytes = self.bytes.saturating_sub(old.bytes);
        }
        while (self.bytes.saturating_add(bytes) > MAX_CACHE_BYTES
            || self.entries.len() >= MAX_CACHE_ENTRIES)
            && !self.entries.is_empty()
        {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.tick)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub(removed.bytes);
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.bytes = self.bytes.saturating_add(bytes);
        self.entries.insert(
            key,
            CachedPatch {
                blurred_alpha,
                bytes,
                tick: self.tick,
            },
        );
    }
}

thread_local! {
    static PATCH_CACHE: RefCell<NinePatchCache> = RefCell::new(NinePatchCache::default());
}

#[cfg(test)]
pub(crate) fn cache_stats() -> (u64, u64) {
    PATCH_CACHE.with(|c| {
        let c = c.borrow();
        (c.hits, c.misses)
    })
}

#[cfg(test)]
pub(crate) fn clear_cache() {
    PATCH_CACHE.with(|c| {
        *c.borrow_mut() = NinePatchCache::default();
    });
}

/// Expand a blurred compressed alpha grid (`cw x ch`) back into `out` (`w x h`)
/// using the exact plateau spans from `px` and `py`.
fn expand_into(out: &mut Surface, blurred: &[f32], px: AxisPlan, py: AxisPlan) {
    let w = px.orig;
    let cw = px.comp;
    let expand_row = |dst_row: &mut [crate::blend::Pixel], src_row: &[f32]| match px.plateau {
        None => {
            for (dst, &a) in dst_row.iter_mut().zip(src_row) {
                dst.0[3] = a;
            }
        }
        Some(p) => {
            for x in 0..p.orig_start {
                dst_row[x].0[3] = src_row[x];
            }
            let plateau_val = src_row[p.comp_plateau];
            for dst in &mut dst_row[p.orig_start..p.orig_end] {
                dst.0[3] = plateau_val;
            }
            let tail_src = p.comp_plateau + 1;
            let tail_len = w - p.orig_end;
            for i in 0..tail_len {
                dst_row[p.orig_end + i].0[3] = src_row[tail_src + i];
            }
        }
    };

    match py.plateau {
        None => {
            for y in 0..py.orig {
                let src_row = &blurred[y * cw..(y + 1) * cw];
                let dst_row = &mut out.pixels[y * w..(y + 1) * w];
                expand_row(dst_row, src_row);
            }
        }
        Some(p) => {
            for y in 0..p.orig_start {
                let src_row = &blurred[y * cw..(y + 1) * cw];
                let dst_row = &mut out.pixels[y * w..(y + 1) * w];
                expand_row(dst_row, src_row);
            }
            // Expand the plateau row once, then memcpy it into every plateau scanline.
            let plateau_src = &blurred[p.comp_plateau * cw..(p.comp_plateau + 1) * cw];
            expand_row(
                &mut out.pixels[p.orig_start * w..(p.orig_start + 1) * w],
                plateau_src,
            );
            let (head, rest) = out.pixels.split_at_mut((p.orig_start + 1) * w);
            let template = &head[p.orig_start * w..(p.orig_start + 1) * w];
            let repeat_rows = p.orig_end - p.orig_start - 1;
            for r in 0..repeat_rows {
                rest[r * w..(r + 1) * w].copy_from_slice(template);
            }
            let tail_src = p.comp_plateau + 1;
            let tail_len = py.orig - p.orig_end;
            for i in 0..tail_len {
                let src_row = &blurred[(tail_src + i) * cw..(tail_src + i + 1) * cw];
                let y = p.orig_end + i;
                let dst_row = &mut out.pixels[y * w..(y + 1) * w];
                expand_row(dst_row, src_row);
            }
        }
    }
}

/// Attempt lossless 9-patch plateau-compressed Gaussian blur on an alpha plane.
///
/// Returns `Ok(Ok(blurred))` when compression succeeded (bit-for-bit identical
/// to full-surface 3-box Gaussian blur), or `Ok(Err(original_alpha))` when the
/// surface has no worthwhile plateau or cannot allocate the compressed scratch
/// inside a tight test budget (so the caller falls back cleanly).
pub(crate) fn try_blur_alpha_nine_patch(
    mut alpha: Surface,
    sigma: f64,
    blur_fn: impl FnOnce(Surface, f64) -> Result<Surface, String>,
) -> Result<Result<Surface, Surface>, String> {
    let Ok(radii) = crate::effects::gaussian_box_radii(sigma) else {
        return Ok(Err(alpha));
    };
    let support = radii.into_iter().sum::<u32>() as usize;
    let pixels = alpha.rect.pixels();
    // Skip tiny surfaces where scanning overhead exceeds blurring cost.
    if support == 0 || pixels < 4096 {
        return Ok(Err(alpha));
    }
    let px = plan_x(&alpha, support);
    let py = plan_y(&alpha, support);
    if px.plateau.is_none() && py.plateau.is_none() {
        return Ok(Err(alpha));
    }
    let comp_pixels = px.comp * py.comp;
    // Require at least 2x pixel reduction to pay for compression + expansion.
    if comp_pixels * 2 > pixels {
        return Ok(Err(alpha));
    }

    let w = px.orig;
    let cw = px.comp;
    let ch = py.comp;
    let mut alpha_bits = Vec::with_capacity(comp_pixels);
    for cy in 0..ch {
        let oy = py.compressed_to_orig(cy);
        let row = oy * w;
        for cx in 0..cw {
            let ox = px.compressed_to_orig(cx);
            alpha_bits.push(alpha.pixels[row + ox].0[3].to_bits());
        }
    }

    let key = PatchKey {
        w: cw as u32,
        h: ch as u32,
        sigma_bits: sigma.to_bits(),
        alpha_bits,
    };

    if let Some(cached) = PATCH_CACHE.with(|c| c.borrow_mut().get(&key)) {
        expand_into(&mut alpha, &cached, px, py);
        return Ok(Ok(alpha));
    }

    // Allocate the tiny compressed surface within the caller's existing budget.
    // If a strict unit-test budget leaves no room for even the small patch,
    // gracefully decline compression and let the caller run in-place.
    let Ok(mut small) = alpha.new_like(Rect::new(0, 0, cw as u32, ch as u32)) else {
        return Ok(Err(alpha));
    };
    for (dst, &bits) in small.pixels.iter_mut().zip(&key.alpha_bits) {
        dst.0[3] = f32::from_bits(bits);
    }
    let blurred_small = blur_fn(small, sigma)?;
    let blurred_vec: Arc<Vec<f32>> = Arc::new(blurred_small.pixels.iter().map(|p| p.0[3]).collect());
    drop(blurred_small);
    expand_into(&mut alpha, &blurred_vec, px, py);
    PATCH_CACHE.with(|c| c.borrow_mut().insert(key, blurred_vec));
    Ok(Ok(alpha))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blend::Pixel;
    use crate::effects::{BlurFilter, blur_shadow_alpha};

    /// Build a rounded-rectangle alpha silhouette inside a padded shadow rect.
    fn rounded_rect_alpha(
        rect_w: u32,
        rect_h: u32,
        pad: u32,
        radii: [f32; 4],
        subpixel_x: f32,
        subpixel_y: f32,
    ) -> Surface {
        let w = rect_w + 2 * pad;
        let h = rect_h + 2 * pad;
        let mut s = Surface::new(Rect::new(0, 0, w, h)).unwrap();
        let x0 = pad as f32 + subpixel_x;
        let y0 = pad as f32 + subpixel_y;
        let x1 = x0 + rect_w as f32;
        let y1 = y0 + rect_h as f32;
        for y in 0..h {
            for x in 0..w {
                let px = x as f32 + 0.5;
                let py = y as f32 + 0.5;
                // Choose quadrant radius (TL, TR, BR, BL)
                let r = match (px >= (x0 + x1) * 0.5, py >= (y0 + y1) * 0.5) {
                    (false, false) => radii[0],
                    (true, false) => radii[1],
                    (true, true) => radii[2],
                    (false, true) => radii[3],
                };
                let cx = px.clamp(x0 + r, x1 - r);
                let cy = py.clamp(y0 + r, y1 - r);
                let dist = (px - cx).hypot(py - cy) - r;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                s.pixels[(y * w + x) as usize] = Pixel([0., 0., 0., cov]);
            }
        }
        s
    }

    #[test]
    fn nine_patch_blur_is_bit_exact_against_full_surface_convolution() {
        clear_cache();
        for &(rw, rh, pad, radii, sx, sy, sigma) in &[
            (240u32, 140u32, 24u32, [12.0f32; 4], 0.0f32, 0.0f32, 6.0f64),
            (300, 120, 20, [8.0, 16.0, 4.0, 20.0], 0.375, 0.25, 4.5),
            (260, 40, 18, [6.0; 4], 0.125, 0.0, 5.0), // X-only plateau compression
            (40, 260, 18, [6.0; 4], 0.0, 0.625, 5.0), // Y-only plateau compression
        ] {
            let input = rounded_rect_alpha(rw, rh, pad, radii, sx, sy);
            let reference = crate::effects::gaussian_surface(&input, sigma, false).unwrap();
            let actual = blur_shadow_alpha(input.try_clone().unwrap(), BlurFilter::Gaussian(sigma))
                .unwrap();
            assert_eq!(actual.rect, reference.rect);
            for (i, (a, r)) in actual.pixels.iter().zip(&reference.pixels).enumerate() {
                assert_eq!(
                    a.0[3].to_bits(),
                    r.0[3].to_bits(),
                    "bit mismatch at pixel {i} for ({rw}x{rh}, sigma={sigma}): actual={} ref={}",
                    a.0[3],
                    r.0[3]
                );
            }
        }
    }

    #[test]
    fn identical_cards_hit_content_keyed_nine_patch_cache() {
        clear_cache();
        let card1 = rounded_rect_alpha(280, 160, 20, [10.0; 4], 0.25, 0.5);
        // Second card has DIFFERENT overall size (360 x 220) but IDENTICAL corners & subpixel phase!
        let card2 = rounded_rect_alpha(360, 220, 20, [10.0; 4], 0.25, 0.5);
        let _ = blur_shadow_alpha(card1, BlurFilter::Gaussian(5.0)).unwrap();
        let (hits1, misses1) = cache_stats();
        assert_eq!((hits1, misses1), (0, 1));

        let ref2 = crate::effects::gaussian_surface(&card2, 5.0, false).unwrap();
        let out2 = blur_shadow_alpha(card2, BlurFilter::Gaussian(5.0)).unwrap();
        let (hits2, misses2) = cache_stats();
        assert_eq!((hits2, misses2), (1, 1), "different-sized card with same corners/phase must hit cache");
        for (a, r) in out2.pixels.iter().zip(&ref2.pixels) {
            assert_eq!(a.0[3].to_bits(), r.0[3].to_bits());
        }
    }
}
