use crate::blend::{Pixel, Surface};
use crate::memory::Budget;
use std::sync::Arc;

/// Resolve four synchronized sample planes into a single surface. When `p0`
/// is uniquely owned, averages in-place and immediately releases `p1..p3`
/// without reserving a fifth full-extent surface.
pub(super) fn resolve_owned(
    planes: [Arc<Surface>; 4],
    compatible: bool,
    budget: &Budget,
) -> Result<Surface, String> {
    let [p0, p1, p2, p3] = planes;
    if Arc::ptr_eq(&p0, &p1) && Arc::ptr_eq(&p0, &p2) && Arc::ptr_eq(&p0, &p3) {
        drop((p1, p2, p3));
        return match Arc::try_unwrap(p0) {
            Ok(surface) => Ok(surface),
            Err(shared) => shared.try_clone(),
        };
    }
    let (mut resolved, tail): (Surface, Option<Arc<Surface>>) = match Arc::try_unwrap(p0) {
        Ok(surface) => (surface, None),
        Err(shared) => (Surface::new_in(shared.rect, budget)?, Some(shared)),
    };
    let s0 = tail.as_deref();
    for i in 0..resolved.pixels.len() {
        let a = s0.map_or(resolved.pixels[i], |s| s.pixels[i]);
        let ps = [a, p1.pixels[i], p2.pixels[i], p3.pixels[i]];
        resolved.pixels[i] = if !compatible {
            Pixel(std::array::from_fn(|c| ps.iter().map(|p| p.0[c] * 0.25).sum()))
        } else {
            let mut sum = [0_u32; 4];
            for p in ps {
                for (c, value) in sum.iter_mut().enumerate() {
                    *value += (p.0[c].clamp(0., 1.) * 255.).round_ties_even() as u32;
                }
            }
            Pixel(sum.map(|v| ((v + 2) / 4) as f32 / 255.))
        };
    }
    Ok(resolved)
}
