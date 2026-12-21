//! Recompile a previously proved flat, translation-only rectangle batch.
//! Records use the existing binary64 analytic coverage compiler. No pixels,
//! resources, display policy or document mutations cross this interface.
use crate::{
    area_program::{AreaProgram, RectangleCompile},
    math::{Point, Rect, Transform},
    path::Contour,
};

const LIMIT: usize = 16_384;
const WORDS: usize = 32;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn viewport_rectangle_programs(
    world: &[f64],
    view: &[f64],
    window: &[i32],
) -> Option<Vec<f32>> {
    if world.is_empty() || !world.len().is_multiple_of(4) || world.len() > LIMIT * 4 {
        return None;
    }
    let &[tx, ty, zoom] = view else {
        return None;
    };
    let &[x, y, w, h] = window else {
        return None;
    };
    if !(0.001..=1024.).contains(&zoom)
        || !tx.is_finite()
        || !ty.is_finite()
        || x.unsigned_abs() > 1_048_576
        || y.unsigned_abs() > 1_048_576
        || !(1..=8192).contains(&w)
        || !(1..=8192).contains(&h)
        || i64::from(w) * i64::from(h) > 8_388_608
    {
        return None;
    }
    let camera = Transform([zoom, 0., 0., zoom, tx, ty]);
    let extent = Rect::new(x, y, w as u32, h as u32);
    let mut words = vec![0.; world.len() / 4 * WORDS];
    let mut shape = Contour {
        points: vec![Point::new(0., 0.); 4],
        closed: true,
    };
    for (source, target) in world.chunks_exact(4).zip(words.chunks_exact_mut(WORDS)) {
        let &[left, top, width, height] = source else {
            return None;
        };
        if width <= 0. || height <= 0. || !source.iter().all(|v| v.is_finite() && v.abs() <= 1e7) {
            return None;
        }
        let transform = camera.concat(Transform([1., 0., 0., 1., left, top]));
        for (slot, (x, y)) in
            shape
                .points
                .iter_mut()
                .zip([(0., 0.), (width, 0.), (width, height), (0., height)])
        {
            *slot = transform.point(Point::new(x, y));
            if !slot.finite() || slot.x.abs() > 1_048_576. || slot.y.abs() > 1_048_576. {
                return None;
            }
        }
        let out: &mut [f32; 28] = (&mut target[4..]).try_into().ok()?;
        let rect =
            match AreaProgram::compile_rectangle_into(std::slice::from_ref(&shape), extent, out)
                .ok()?
            {
                RectangleCompile::Empty => continue,
                RectangleCompile::NotRectangle => return None,
                RectangleCompile::Encoded(rect) => rect,
            };
        target[..4].copy_from_slice(&[rect.x as f32, rect.y as f32, rect.w as f32, rect.h as f32]);
    }
    Some(words)
}

#[cfg(test)]
mod tests {
    use super::viewport_rectangle_programs;
    #[test]
    fn keeps_fractional_edges_culls_outside_and_rejects_invalid_batches() {
        let win = [-2, -2, 200, 220];
        let a = viewport_rectangle_programs(
            &[1.25, 4., 10., 20., 1000., 0., 40., 40.],
            &[0., 0., 1.],
            &win,
        )
        .unwrap();
        assert_eq!(a.len(), 64);
        assert_eq!(&a[..5], &[0., 3., 13., 22., 1.]);
        assert!(a[32..].iter().all(|v| *v == 0.));
        assert!(viewport_rectangle_programs(&[1., 0., 0., 2.], &[0., 0., 1.], &win).is_none());
        assert!(
            viewport_rectangle_programs(&[1., 0., 1., 2.], &[0., 0., f64::NAN], &win).is_none()
        );
        assert!(viewport_rectangle_programs(&[0.; 3], &[0., 0., 1.], &win).is_none());
    }
}
