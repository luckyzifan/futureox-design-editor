//! Reuse of one decoded image placement across later device pans.
//! A stored texel is copied only when its source-coordinate bits match.
//! Any other placement is shaded again from the decoded bitmap.

use crate::blend::{Pixel, Surface};
use std::sync::{
    Arc, Weak,
    atomic::{AtomicU64, Ordering},
};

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
    let mut floor = value.floor();
    let mut fract = value - floor;
    if fract >= 1.0 {
        floor += 1.0;
        fract = 0.0;
    } else if fract == 0.0 {
        fract = 0.0;
    }
    if !(i32::MIN as f64..=i32::MAX as f64).contains(&floor) {
        return None;
    }
    Some((floor as i32, fract.to_bits()))
}

pub struct ImagePlaneCache {
    slots: [Option<Plane>; SLOTS],
    clock: AtomicU64,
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
    used: AtomicU64,
}

/// A cache plane resolved once for a paint. The borrow must end before
/// [`ImagePlaneCache::store`] mutates the cache.
pub struct PlaneLookup<'a> {
    plane: &'a Plane,
}

impl PlaneLookup<'_> {
    /// Whether every pixel of `area` is already present with matching source
    /// coordinate bits. A fully covered placement needs no replacement capture.
    pub fn covers(
        &self,
        area: crate::math::Rect,
        floor_x: i32,
        floor_y: i32,
        x_bits: impl Fn(usize) -> u64,
        y_bits: impl Fn(i32) -> u64,
    ) -> bool {
        if area.empty() {
            return false;
        }
        let (Some(right), Some(bottom)) = (area.checked_right(), area.checked_bottom()) else {
            return false;
        };
        for y in area.y..bottom {
            let Some(iy) = y.checked_sub(floor_y) else {
                return false;
            };
            let Some(row) = self.row(iy, y_bits(y)) else {
                return false;
            };
            for (i, x) in (area.x..right).enumerate() {
                let Some(ix) = x.checked_sub(floor_x) else {
                    return false;
                };
                if row.pixel(ix, x_bits(i)).is_none() {
                    return false;
                }
            }
        }
        true
    }

    /// Resolve one row by its device-relative coordinate and source-y bits.
    pub fn row(&self, iy: i32, qy: u64) -> Option<PlaneRow<'_>> {
        let plane = self.plane;
        let y = iy.checked_sub(plane.origin_y)?;
        if y < 0 || y as u32 >= plane.height || plane.qy.get(y as usize) != Some(&qy) {
            return None;
        }
        let width = plane.width as usize;
        let start = y as usize * width;
        Some(PlaneRow {
            origin_x: plane.origin_x,
            width: plane.width,
            qx: &plane.qx[..width],
            pixels: &plane.pixels[start..start + width],
        })
    }
}

/// One validated cached row, ready for repeated per-pixel reuse checks.
pub struct PlaneRow<'a> {
    origin_x: i32,
    width: u32,
    qx: &'a [u64],
    pixels: &'a [Pixel],
}

impl PlaneRow<'_> {
    #[inline(always)]
    pub fn pixel(&self, ix: i32, qx: u64) -> Option<Pixel> {
        let x = ix.checked_sub(self.origin_x)?;
        if x < 0 || x as u32 >= self.width {
            return None;
        }
        let x = x as usize;
        (self.qx.get(x) == Some(&qx)).then(|| self.pixels[x])
    }
}

impl Default for ImagePlaneCache {
    fn default() -> Self {
        Self {
            slots: [None, None],
            clock: AtomicU64::new(0),
        }
    }
}

impl ImagePlaneCache {
    fn tick(&self) -> u64 {
        self.clock.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }

    fn find_plane(&self, image: &Arc<Surface>, key: &PlaneKey) -> Option<&Plane> {
        self.slots.iter().flatten().find(|plane| {
            plane.key == *key
                && plane
                    .image
                    .upgrade()
                    .is_some_and(|stored| Arc::ptr_eq(&stored, image))
        })
    }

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

    /// Resolve the matching cache plane once and refresh its LRU recency.
    /// The returned borrow must end before [`Self::store`] mutates the slots.
    pub fn lookup(&self, image: &Arc<Surface>, key: &PlaneKey) -> Option<PlaneLookup<'_>> {
        let plane = self.find_plane(image, key)?;
        plane.used.store(self.tick(), Ordering::Relaxed);
        Some(PlaneLookup { plane })
    }

    pub fn lookup_translated(
        &self,
        image: &Arc<Surface>,
        key: &PlaneKey,
        phase_x: Option<(i32, u64)>,
        phase_y: Option<(i32, u64)>,
    ) -> Option<(PlaneLookup<'_>, i32, i32)> {
        let (floor_x, _) = phase_x?;
        let (floor_y, _) = phase_y?;
        Some((self.lookup(image, key)?, floor_x, floor_y))
    }

    pub fn has(&self, image: &Arc<Surface>, key: &PlaneKey) -> bool {
        self.find_plane(image, key).is_some()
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
        self.lookup(image, key)?.row(iy, qy)?.pixel(ix, qx)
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
        let used = AtomicU64::new(self.tick());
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
                    .min_by_key(|(_, slot)| {
                        slot.as_ref()
                            .map(|plane| plane.used.load(Ordering::Relaxed))
                            .unwrap_or(0)
                    })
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

    #[test]
    fn resolved_plane_row_matches_reuse_and_rejects_phase_or_bounds_misses() {
        let mut cache = ImagePlaneCache::default();
        let image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let key = key();
        let pixels = vec![
            Pixel([0., 1., 2., 1.]),
            Pixel([1., 1., 2., 1.]),
            Pixel([2., 1., 2., 1.]),
            Pixel([3., 1., 2., 1.]),
        ];
        cache.store(
            Arc::clone(&image),
            key,
            -3,
            5,
            2,
            2,
            pixels.clone(),
            vec![11, 12],
            vec![21, 22],
        );
        let plane = cache.lookup(&image, &key).expect("matching image and key");
        let row = plane.row(6, 22).expect("matching row phase");
        assert_eq!(row.pixel(-2, 12), Some(pixels[3]));
        assert_eq!(cache.reuse(&image, &key, -2, 6, 12, 22), Some(pixels[3]));
        assert_eq!(cache.reuse(&image, &key, -3, 5, 11, 21), Some(pixels[0]));

        // Source-coordinate bit mismatches fall back instead of reusing.
        assert!(plane.row(6, 23).is_none());
        assert_eq!(row.pixel(-2, 13), None);
        assert_eq!(cache.reuse(&image, &key, -2, 6, 13, 22), None);
        assert_eq!(cache.reuse(&image, &key, -2, 6, 12, 23), None);

        // Coordinate underflow and out-of-extent offsets fall back too.
        assert_eq!(row.pixel(-4, 11), None);
        assert_eq!(row.pixel(0, 12), None);
        assert_eq!(row.pixel(i32::MAX, 12), None);
        assert!(plane.row(4, 22).is_none());
        assert!(plane.row(7, 22).is_none());
        assert!(plane.row(i32::MIN, 22).is_none());
        assert_eq!(cache.reuse(&image, &key, -4, 6, 11, 22), None);
        assert_eq!(cache.reuse(&image, &key, 0, 6, 12, 22), None);
        assert_eq!(cache.reuse(&image, &key, -2, 4, 12, 21), None);
        assert_eq!(cache.reuse(&image, &key, -2, 7, 12, 22), None);

        let mut other_key = key;
        other_key.opacity = 2;
        assert!(cache.lookup(&image, &other_key).is_none());
        let other_image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        assert!(cache.lookup(&other_image, &key).is_none());
    }

    #[test]
    fn lru_clock_survives_more_than_256_stores() {
        let mut cache = ImagePlaneCache::default();
        let image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        for index in 0..260u64 {
            let mut key = key();
            key.fract_x = index;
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
        }
        let mut oldest_kept = key();
        oldest_kept.fract_x = 258;
        let mut newest = key();
        newest.fract_x = 259;
        assert!(cache.has(&image, &oldest_kept));
        assert!(cache.has(&image, &newest));
        let mut evicted = key();
        evicted.fract_x = 257;
        assert!(!cache.has(&image, &evicted));
    }

    #[test]
    fn covers_rejects_x_underflow_empty_and_overflowing_rects_without_aliasing() {
        let mut cache = ImagePlaneCache::default();
        let image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let key = key();
        cache.store(
            Arc::clone(&image),
            key,
            i32::MIN,
            0,
            2,
            1,
            vec![Pixel([1., 0., 0., 1.]), Pixel([0., 1., 0., 1.])],
            vec![77, 88],
            vec![99],
        );
        let lookup = cache.lookup(&image, &key).expect("stored plane");
        // Underflow on x - floor_x must fail closed instead of aliasing to i32::MIN.
        assert!(!lookup.covers(
            Rect::new(i32::MIN + 5, 0, 1, 1),
            10,
            0,
            |_| 77,
            |_| 99,
        ));
        // Empty and overflowing Rects must return false without panicking.
        assert!(!lookup.covers(Rect::new(0, 0, 0, 0), 0, 0, |_| 77, |_| 99));
        assert!(!lookup.covers(Rect::new(i32::MAX, 0, 10, 1), 0, 0, |_| 77, |_| 99));
        // Negative control: exact in-bounds coordinates still cover.
        assert!(lookup.covers(
            Rect::new(i32::MIN, 0, 2, 1),
            0,
            0,
            |i| [77, 88][i],
            |_| 99,
        ));
    }

    #[test]
    fn translation_phase_normalizes_sub_ulp_negative_rounding_to_zero() {
        assert_eq!(translation_phase(-1e-17), Some((0, 0.0_f64.to_bits())));
        assert_eq!(translation_phase(-0.0), Some((0, 0.0_f64.to_bits())));
        assert_eq!(translation_phase(0.0), Some((0, 0.0_f64.to_bits())));
        let (floor, bits) = translation_phase(-0.25).unwrap();
        assert_eq!(floor, -1);
        assert_eq!(f64::from_bits(bits), 0.75);
        assert!(translation_phase(f64::NAN).is_none());
        assert!(translation_phase(f64::INFINITY).is_none());
    }

    #[test]
    fn lookup_refreshes_lru_recency_so_hot_slot_survives_eviction() {
        let mut cache = ImagePlaneCache::default();
        let image = Arc::new(Surface::new(Rect::new(0, 0, 2, 2)).unwrap());
        let mut k0 = key();
        k0.fract_x = 1;
        let mut k1 = key();
        k1.fract_x = 2;
        let mut k2 = key();
        k2.fract_x = 3;
        cache.store(Arc::clone(&image), k0, 0, 0, 1, 1, vec![Pixel::default()], vec![0], vec![0]);
        cache.store(Arc::clone(&image), k1, 0, 0, 1, 1, vec![Pixel::default()], vec![0], vec![0]);
        for _ in 0..5 {
            assert!(cache.lookup(&image, &k0).is_some());
        }
        cache.store(Arc::clone(&image), k2, 0, 0, 1, 1, vec![Pixel::default()], vec![0], vec![0]);
        assert!(cache.has(&image, &k0), "hot k0 must survive LRU eviction");
        assert!(cache.has(&image, &k2));
        assert!(!cache.has(&image, &k1), "cold k1 must be evicted");
    }
}
