//! Reuse of one decoded image placement across later device pans.
//! A stored texel is copied only when its source-coordinate bits match.
//! Any other placement is shaded again from the decoded bitmap.

use crate::blend::{Pixel, Surface};
use std::sync::{Arc, Weak};

const SLOTS: usize = 2;
const MAX_PIXELS: u64 = 2_500_000;

pub fn cache_pixel_count(width: u32, height: u32) -> Option<usize> {
    let count = u64::from(width) * u64::from(height);
    (count > 0 && count <= MAX_PIXELS).then_some(count as usize)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct PlaneKey {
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

pub fn translation_phase(value: f64) -> Option<(i32, u64)> {
    if !value.is_finite() {
        return None;
    }
    let floor = value.floor();
    if !(i32::MIN as f64..=i32::MAX as f64).contains(&floor) {
        return None;
    }
    Some((floor as i32, (value - floor).to_bits()))
}

pub struct ImagePlaneCache {
    slots: [Option<Plane>; SLOTS],
    clock: u8,
}

struct Plane {
    image: Weak<Surface>,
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
    /// Drop cached planes whose decoded source surface is gone. Weak slots used
    /// to keep their pixel buffers until overwritten by a later qualifying pan.
    pub fn prune(&mut self) {
        for slot in &mut self.slots {
            if slot
                .as_ref()
                .is_some_and(|plane| plane.image.strong_count() == 0)
            {
                *slot = None;
            }
        }
    }

    pub fn has(&self, image: &Arc<Surface>, key: &PlaneKey) -> bool {
        self.slots.iter().flatten().any(|plane| {
            plane.key == *key
                && plane
                    .image
                    .upgrade()
                    .is_some_and(|stored| Arc::ptr_eq(&stored, image))
        })
    }

    pub fn reuse(
        &self,
        image: &Arc<Surface>,
        key: &PlaneKey,
        ix: i32,
        iy: i32,
        qx: u64,
        qy: u64,
    ) -> Option<Pixel> {
        let plane = self.slots.iter().flatten().find(|plane| {
            plane.key == *key
                && plane
                    .image
                    .upgrade()
                    .is_some_and(|stored| Arc::ptr_eq(&stored, image))
        })?;
        let x = ix.checked_sub(plane.origin_x)?;
        let y = iy.checked_sub(plane.origin_y)?;
        if x < 0 || y < 0 || x as u32 >= plane.width || y as u32 >= plane.height {
            return None;
        }
        (plane.qx.get(x as usize) == Some(&qx) && plane.qy.get(y as usize) == Some(&qy))
            .then(|| plane.pixels[y as usize * plane.width as usize + x as usize])
    }

    pub fn store(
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
        self.prune();
        self.clock = self.clock.wrapping_add(1);
        let used = self.clock;
        let replacement = Plane {
            image: Arc::downgrade(&image),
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
                Weak::ptr_eq(&plane.image, &replacement.image) && plane.key == replacement.key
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blend::Pixel;
    use crate::math::Rect;

    fn key() -> PlaneKey {
        PlaneKey {
            fract_x: 0,
            fract_y: 0,
            opacity: 1,
            contain: false,
            integer_mag: false,
            linear: false,
            x_ratio_mode: false,
            y_ratio_mode: false,
            x_m: 0,
            x_size: 2,
            x_image: 2,
            x_ratio: 0,
            x_inset: 0,
            y_m: 0,
            y_size: 2,
            y_image: 2,
            y_ratio: 0,
            y_inset: 0,
        }
    }

    #[test]
    fn cached_plane_does_not_pin_decoded_surface_allocation() {
        let mut cache = ImagePlaneCache::default();
        let image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let key = key();
        assert!(!cache.has(&image, &key));
        cache.store(
            Arc::clone(&image),
            key,
            0,
            0,
            1,
            1,
            vec![Pixel::default()],
            vec![0],
            vec![0],
        );
        assert!(cache.has(&image, &key));
        assert_eq!(
            cache.reuse(&image, &key, 0, 0, 0, 0),
            Some(Pixel::default())
        );
        let weak = Arc::downgrade(&image);
        drop(image);
        assert!(
            weak.upgrade().is_none(),
            "the decoration cache must not keep the decoded image resident"
        );
        let replacement = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        assert!(!cache.has(&replacement, &key));
        assert_eq!(cache.reuse(&replacement, &key, 0, 0, 0, 0), None);
    }

    #[test]
    fn prune_drops_planes_for_dead_sources_and_keeps_live_ones() {
        let mut cache = ImagePlaneCache::default();
        let live = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let dead = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let key = key();
        cache.store(
            Arc::clone(&live),
            key,
            0,
            0,
            1,
            1,
            vec![Pixel::default()],
            vec![0],
            vec![0],
        );
        cache.store(
            Arc::clone(&dead),
            key,
            0,
            0,
            1,
            1,
            vec![Pixel::default()],
            vec![0],
            vec![0],
        );
        drop(dead);
        cache.prune();
        let live_slots = cache
            .slots
            .iter()
            .flatten()
            .filter(|plane| plane.image.strong_count() > 0)
            .count();
        assert_eq!(live_slots, 1);
        assert!(cache.has(&live, &key));
    }
}
