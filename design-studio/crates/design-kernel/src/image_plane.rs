//! Reuse of one decoded image placement across later device pans.
//! A stored texel is copied only when its source-coordinate bits match.
//! Any other placement is shaded again from the decoded bitmap.

use crate::blend::{Pixel, Surface};
use std::sync::Arc;

const SLOTS: usize = 2;
const MAX_PIXELS: u64 = 2_500_000;

pub(crate) fn cache_pixel_count(width: u32, height: u32) -> Option<usize> {
    let count = u64::from(width) * u64::from(height);
    (count > 0 && count <= MAX_PIXELS).then_some(count as usize)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct PlaneKey {
    pub fract_x: u64,
    pub fract_y: u64,
    pub opacity: u32,
    pub contain: bool,
    pub integer_mag: bool,
    pub linear: bool,
    pub x_ratio_mode: bool,
    pub y_ratio_mode: bool,
    pub x_m: u64,
    pub x_size: u64,
    pub x_image: u64,
    pub x_ratio: u64,
    pub x_inset: u64,
    pub y_m: u64,
    pub y_size: u64,
    pub y_image: u64,
    pub y_ratio: u64,
    pub y_inset: u64,
}

pub(crate) fn translation_phase(value: f64) -> Option<(i32, u64)> {
    if !value.is_finite() {
        return None;
    }
    let floor = value.floor();
    if !(i32::MIN as f64..=i32::MAX as f64).contains(&floor) {
        return None;
    }
    Some((floor as i32, (value - floor).to_bits()))
}

pub(crate) struct ImagePlaneCache {
    slots: [Option<Plane>; SLOTS],
    clock: u8,
}

struct Plane {
    image: Arc<Surface>,
    key: PlaneKey,
    origin_x: i32,
    origin_y: i32,
    width: u32,
    height: u32,
    pixels: Vec<Pixel>,
    qx: Vec<u64>,
    qy: Vec<u64>,
    used: u8,
}

impl Default for ImagePlaneCache {
    fn default() -> Self {
        Self {
            slots: [None, None],
            clock: 0,
        }
    }
}

impl ImagePlaneCache {
    pub(crate) fn has(&self, image: &Arc<Surface>, key: &PlaneKey) -> bool {
        self.slots
            .iter()
            .flatten()
            .any(|plane| Arc::ptr_eq(&plane.image, image) && plane.key == *key)
    }

    pub(crate) fn reuse(
        &self,
        image: &Arc<Surface>,
        key: &PlaneKey,
        ix: i32,
        iy: i32,
        qx: u64,
        qy: u64,
    ) -> Option<Pixel> {
        let plane = self
            .slots
            .iter()
            .flatten()
            .find(|plane| Arc::ptr_eq(&plane.image, image) && plane.key == *key)?;
        let x = ix.checked_sub(plane.origin_x)?;
        let y = iy.checked_sub(plane.origin_y)?;
        if x < 0 || y < 0 || x as u32 >= plane.width || y as u32 >= plane.height {
            return None;
        }
        (plane.qx.get(x as usize) == Some(&qx) && plane.qy.get(y as usize) == Some(&qy))
            .then(|| plane.pixels[y as usize * plane.width as usize + x as usize])
    }

    pub(crate) fn store(
        &mut self,
        image: Arc<Surface>,
        key: PlaneKey,
        origin_x: i32,
        origin_y: i32,
        width: u32,
        height: u32,
        pixels: Vec<Pixel>,
        qx: Vec<u64>,
        qy: Vec<u64>,
    ) {
        if cache_pixel_count(width, height) != Some(pixels.len())
            || qx.len() != width as usize
            || qy.len() != height as usize
        {
            return;
        }
        self.clock = self.clock.wrapping_add(1);
        let used = self.clock;
        let replacement = Plane {
            image,
            key,
            origin_x,
            origin_y,
            width,
            height,
            pixels,
            qx,
            qy,
            used,
        };
        if let Some(slot) = self.slots.iter_mut().find(|slot| {
            slot.as_ref().is_some_and(|plane| {
                Arc::ptr_eq(&plane.image, &replacement.image) && plane.key == replacement.key
            })
        }) {
            *slot = Some(replacement);
            return;
        }
        let index = self
            .slots
            .iter()
            .position(|slot| slot.is_none())
            .unwrap_or_else(|| {
                self.slots
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, slot)| slot.as_ref().map(|plane| plane.used).unwrap_or(0))
                    .map(|(index, _)| index)
                    .unwrap_or(0)
            });
        self.slots[index] = Some(replacement);
    }
}
