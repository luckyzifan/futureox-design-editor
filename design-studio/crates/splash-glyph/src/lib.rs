//! Grayscale glyph masks from the bundled FreeType.
//!
//! The load flags match Poppler 24.02 `SplashFTFont`: no hinting, no embedded
//! bitmap, normal (grayscale) render, and a horizontal 26.6 offset of
//! `x_frac * 16` where `x_frac` is a quarter-pixel numerator in 0..4.
//! The kernel has `forbid(unsafe_code)`, so the FreeType calls stay here.
use freetype::freetype::{
    FT_Done_Face, FT_Done_FreeType, FT_Face, FT_Init_FreeType, FT_LOAD_NO_BITMAP,
    FT_LOAD_NO_HINTING, FT_Library, FT_Load_Glyph, FT_Matrix, FT_New_Memory_Face, FT_Pixel_Mode,
    FT_Render_Glyph, FT_Render_Mode, FT_Set_Char_Size, FT_Set_Transform, FT_Vector,
};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::ptr;
use std::sync::Arc;

const MAX_FACE_BYTES: usize = 64 * 1024 * 1024;
const MAX_FACES: usize = 48;
const MAX_GLYPH_ENTRIES: usize = 4096;
const MAX_GLYPH_BYTES: usize = 8 * 1024 * 1024;
const MAX_SINGLE_GLYPH_CACHE_BYTES: usize = 256 * 1024;

pub struct GlyphBitmap {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub rows: i32,
    pub coverage: Arc<[u8]>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct GlyphKey {
    digest: [u8; 32],
    index: u32,
    glyph: u32,
    width_26: u16,
    x_frac: u8,
}

struct CachedGlyph {
    left: i32,
    top: i32,
    width: i32,
    rows: i32,
    coverage: Arc<[u8]>,
    age: u64,
}

struct Entry {
    // FreeType keeps a pointer into this buffer for the life of `face`.
    #[allow(dead_code)]
    bytes: Arc<Vec<u8>>,
    face: FT_Face,
    last_use: u64,
}

impl Drop for Entry {
    fn drop(&mut self) {
        if !self.face.is_null() {
            unsafe { FT_Done_Face(self.face) };
            self.face = ptr::null_mut();
        }
    }
}

struct Cache {
    library: FT_Library,
    faces: HashMap<([u8; 32], u32), Box<Entry>>,
    face_bytes: usize,
    face_clock: u64,
    glyphs: HashMap<GlyphKey, CachedGlyph>,
    glyph_ages: BTreeMap<u64, GlyphKey>,
    glyph_bytes: usize,
    clock: u64,
}

impl Drop for Cache {
    fn drop(&mut self) {
        self.glyphs.clear();
        self.glyph_ages.clear();
        self.faces.clear();
        if !self.library.is_null() {
            unsafe { FT_Done_FreeType(self.library) };
            self.library = ptr::null_mut();
        }
    }
}

thread_local! {
    static CACHE: RefCell<Option<Cache>> = const { RefCell::new(None) };
}

fn ensure_cache(slot: &mut Option<Cache>) -> Option<&mut Cache> {
    if slot.is_none() {
        let mut library = ptr::null_mut();
        let err = unsafe { FT_Init_FreeType(&mut library) };
        if err != 0 || library.is_null() {
            return None;
        }
        *slot = Some(Cache {
            library,
            faces: HashMap::new(),
            face_bytes: 0,
            face_clock: 0,
            glyphs: HashMap::new(),
            glyph_ages: BTreeMap::new(),
            glyph_bytes: 0,
            clock: 0,
        });
    }
    slot.as_mut()
}

fn lookup_cached_glyph(key: GlyphKey) -> Option<GlyphBitmap> {
    CACHE.with(|slot| {
        let mut slot = slot.borrow_mut();
        let cache = slot.as_mut()?;
        let entry = cache.glyphs.get_mut(&key)?;
        cache.clock = cache.clock.wrapping_add(1);
        let next_age = cache.clock;
        let old_age = entry.age;
        entry.age = next_age;
        cache.glyph_ages.remove(&old_age);
        cache.glyph_ages.insert(next_age, key);
        Some(GlyphBitmap {
            left: entry.left,
            top: entry.top,
            width: entry.width,
            rows: entry.rows,
            coverage: Arc::clone(&entry.coverage),
        })
    })
}

fn store_cached_glyph(key: GlyphKey, bitmap: &GlyphBitmap) {
    let entry_bytes = bitmap.coverage.len().saturating_add(64);
    if entry_bytes > MAX_SINGLE_GLYPH_CACHE_BYTES {
        return;
    }
    CACHE.with(|slot| {
        let mut slot = slot.borrow_mut();
        let Some(cache) = slot.as_mut() else {
            return;
        };
        if let Some(old) = cache.glyphs.remove(&key) {
            cache.glyph_ages.remove(&old.age);
            cache.glyph_bytes = cache
                .glyph_bytes
                .saturating_sub(old.coverage.len().saturating_add(64));
        }
        while cache.glyphs.len() >= MAX_GLYPH_ENTRIES
            || cache.glyph_bytes.saturating_add(entry_bytes) > MAX_GLYPH_BYTES
        {
            let Some((_, oldest_key)) = cache.glyph_ages.pop_first() else {
                break;
            };
            if let Some(removed) = cache.glyphs.remove(&oldest_key) {
                cache.glyph_bytes = cache
                    .glyph_bytes
                    .saturating_sub(removed.coverage.len().saturating_add(64));
            }
        }
        cache.clock = cache.clock.wrapping_add(1);
        let age = cache.clock;
        cache.glyph_bytes = cache.glyph_bytes.saturating_add(entry_bytes);
        cache.glyph_ages.insert(age, key);
        cache.glyphs.insert(
            key,
            CachedGlyph {
                left: bitmap.left,
                top: bitmap.top,
                width: bitmap.width,
                rows: bitmap.rows,
                coverage: Arc::clone(&bitmap.coverage),
                age,
            },
        );
    });
}

fn with_face<T>(
    bytes: &Arc<Vec<u8>>,
    digest: [u8; 32],
    index: u32,
    body: impl FnOnce(FT_Face) -> Option<T>,
) -> Option<T> {
    CACHE.with(|slot| {
        let mut slot = slot.borrow_mut();
        let cache = ensure_cache(&mut slot)?;
        let face_key = (digest, index);
        if let Some(entry) = cache.faces.get_mut(&face_key) {
            cache.face_clock = cache.face_clock.wrapping_add(1);
            entry.last_use = cache.face_clock;
            return body(entry.face);
        }
        if bytes.len() > MAX_FACE_BYTES {
            return None;
        }
        while cache.faces.len() >= MAX_FACES
            || cache.face_bytes.saturating_add(bytes.len()) > MAX_FACE_BYTES
        {
            let Some(oldest_key) = cache
                .faces
                .iter()
                .min_by_key(|(_, entry)| entry.last_use)
                .map(|(k, _)| *k)
            else {
                break;
            };
            if let Some(removed) = cache.faces.remove(&oldest_key) {
                cache.face_bytes = cache.face_bytes.saturating_sub(removed.bytes.len());
            }
        }
        let owned = Arc::clone(bytes);
        let mut face = ptr::null_mut();
        let err = unsafe {
            FT_New_Memory_Face(
                cache.library,
                owned.as_ptr(),
                owned.len() as _,
                index as _,
                &mut face,
            )
        };
        if err != 0 || face.is_null() {
            return None;
        }
        cache.face_clock = cache.face_clock.wrapping_add(1);
        cache.face_bytes = cache.face_bytes.saturating_add(owned.len());
        cache.faces.insert(
            face_key,
            Box::new(Entry {
                bytes: owned,
                face,
                last_use: cache.face_clock,
            }),
        );
        body(face)
    })
}

pub fn rasterize(
    bytes: &Arc<Vec<u8>>,
    digest: [u8; 32],
    index: u32,
    glyph: u32,
    size_px: f64,
    x_frac: i32,
) -> Option<GlyphBitmap> {
    if bytes.is_empty()
        || bytes.len() > MAX_FACE_BYTES
        || !(0..4).contains(&x_frac)
        || !(0.5..512.0).contains(&size_px)
    {
        return None;
    }
    let width_26 = (size_px * 64.0).round();
    if !(32.0..32768.0).contains(&width_26) {
        return None;
    }
    let key = GlyphKey {
        digest,
        index,
        glyph,
        width_26: width_26 as u16,
        x_frac: x_frac as u8,
    };
    if let Some(cached) = lookup_cached_glyph(key) {
        return Some(cached);
    }
    let rendered = with_face(bytes, digest, index, |face| unsafe {
        if FT_Set_Char_Size(face, width_26 as _, width_26 as _, 72, 72) != 0 {
            return None;
        }
        let mut matrix = FT_Matrix {
            xx: 0x10000,
            xy: 0,
            yx: 0,
            yy: 0x10000,
        };
        let mut delta = FT_Vector {
            x: (x_frac * 16).into(),
            y: 0,
        };
        FT_Set_Transform(face, &mut matrix, &mut delta);
        let flags = (FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP) as i32;
        if FT_Load_Glyph(face, glyph, flags) != 0 {
            return None;
        }
        let slot = (*face).glyph;
        if slot.is_null() || FT_Render_Glyph(slot, FT_Render_Mode::FT_RENDER_MODE_NORMAL) != 0 {
            return None;
        }
        let bitmap = &(*slot).bitmap;
        if bitmap.pixel_mode != FT_Pixel_Mode::FT_PIXEL_MODE_GRAY as u8 {
            return None;
        }
        let width = i32::try_from(bitmap.width).ok()?;
        let rows = i32::try_from(bitmap.rows).ok()?;
        if width < 0 || rows < 0 || width > 4096 || rows > 4096 {
            return None;
        }
        let pixels = width.checked_mul(rows)? as usize;
        if pixels > 2_000_000 {
            return None;
        }
        let mut coverage = Arc::new_uninit_slice(pixels);
        if width > 0 && rows > 0 {
            if bitmap.buffer.is_null() {
                return None;
            }
            let pitch = bitmap.pitch;
            if pitch.checked_abs()? < width {
                return None;
            }
            let destination = Arc::get_mut(&mut coverage).expect("unique coverage buffer");
            for row in 0..rows {
                let physical_row = if pitch >= 0 { row } else { rows - 1 - row };
                let src_offset = physical_row.checked_mul(pitch.checked_abs()?)? as usize;
                let src = bitmap.buffer.add(src_offset);
                let dst = (row * width) as usize;
                ptr::copy_nonoverlapping(
                    src,
                    destination.as_mut_ptr().add(dst) as *mut u8,
                    width as usize,
                );
            }
        }
        let coverage = coverage.assume_init();
        Some(GlyphBitmap {
            left: (*slot).bitmap_left,
            top: (*slot).bitmap_top,
            width,
            rows,
            coverage,
        })
    })?;
    store_cached_glyph(key, &rendered);
    Some(rendered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn glyph_bitmap_lru_preserves_exact_subpixel_bitmaps_and_bounds() {
        let font_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
        let bytes = Arc::new(std::fs::read(font_path).unwrap());
        let digest = [7u8; 32];
        // Captured from the Vec/Box coverage implementation before sharing.
        let original = [
            (0, 12, 10, 13),
            (1, 12, 9, 13),
            (1, 12, 9, 13),
            (1, 12, 9, 13),
        ];
        let original_coverage: [&[u8]; 4] = [
            &[
                0, 0, 0, 48, 142, 147, 145, 109, 4, 0, 0, 0, 94, 133, 12, 0, 0, 55, 123, 0, 0, 36,
                142, 0, 0, 0, 0, 0, 0, 0, 0, 143, 21, 0, 0, 0, 0, 0, 0, 0, 0, 160, 0, 0, 0, 0, 0,
                0, 0, 0, 0, 162, 0, 0, 0, 0, 0, 0, 0, 0, 0, 160, 0, 0, 0, 0, 0, 0, 0, 0, 0, 162, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 163, 5, 0, 0, 0, 0, 0, 0, 0, 0, 80, 96, 0, 0, 0, 0, 0, 0,
                0, 0, 0, 157, 46, 0, 0, 0, 1, 117, 10, 0, 0, 8, 137, 146, 104, 112, 157, 62, 0, 0,
                0, 0, 0, 10, 43, 32, 0, 0, 0,
            ],
            &[
                0, 0, 22, 129, 149, 143, 132, 19, 0, 0, 47, 162, 29, 0, 0, 25, 151, 2, 4, 169, 5,
                0, 0, 0, 0, 0, 0, 82, 82, 0, 0, 0, 0, 0, 0, 0, 148, 11, 0, 0, 0, 0, 0, 0, 0, 162,
                0, 0, 0, 0, 0, 0, 0, 0, 161, 0, 0, 0, 0, 0, 0, 0, 0, 160, 2, 0, 0, 0, 0, 0, 0, 0,
                113, 54, 0, 0, 0, 0, 0, 0, 0, 24, 151, 0, 0, 0, 0, 0, 0, 0, 0, 111, 93, 0, 0, 0, 0,
                77, 51, 0, 0, 102, 158, 112, 103, 148, 103, 0, 0, 0, 0, 3, 37, 40, 5, 0, 0,
            ],
            &[
                0, 0, 6, 109, 150, 144, 142, 44, 0, 0, 16, 168, 55, 0, 0, 6, 141, 31, 0, 147, 32,
                0, 0, 0, 0, 0, 0, 22, 141, 0, 0, 0, 0, 0, 0, 0, 87, 72, 0, 0, 0, 0, 0, 0, 0, 121,
                41, 0, 0, 0, 0, 0, 0, 0, 125, 35, 0, 0, 0, 0, 0, 0, 0, 104, 58, 0, 0, 0, 0, 0, 0,
                0, 49, 118, 0, 0, 0, 0, 0, 0, 0, 0, 170, 5, 0, 0, 0, 0, 0, 0, 0, 57, 145, 1, 0, 0,
                0, 37, 92, 0, 0, 61, 164, 121, 99, 136, 136, 8, 0, 0, 0, 0, 29, 44, 13, 0, 0,
            ],
            &[
                0, 0, 0, 79, 149, 145, 147, 76, 0, 0, 0, 145, 92, 2, 0, 0, 98, 80, 0, 93, 86, 0, 0,
                0, 0, 0, 0, 0, 164, 0, 0, 0, 0, 0, 0, 0, 23, 136, 0, 0, 0, 0, 0, 0, 0, 57, 105, 0,
                0, 0, 0, 0, 0, 0, 61, 99, 0, 0, 0, 0, 0, 0, 0, 40, 122, 0, 0, 0, 0, 0, 0, 0, 2,
                165, 0, 0, 0, 0, 0, 0, 0, 0, 138, 37, 0, 0, 0, 0, 0, 0, 0, 17, 170, 16, 0, 0, 0,
                12, 117, 0, 0, 29, 157, 133, 100, 125, 152, 29, 0, 0, 0, 0, 18, 45, 22, 0, 0,
            ],
        ];
        for x_frac in 0..4 {
            let cold = rasterize(&bytes, digest, 0, 36, 16.0, x_frac).unwrap();
            let warm = rasterize(&bytes, digest, 0, 36, 16.0, x_frac).unwrap();
            assert_eq!(cold.left, warm.left);
            assert_eq!(cold.top, warm.top);
            assert_eq!(cold.width, warm.width);
            assert_eq!(cold.rows, warm.rows);
            assert_eq!(cold.coverage, warm.coverage);
            assert!(Arc::ptr_eq(&cold.coverage, &warm.coverage));
            let (left, top, width, rows) = original[x_frac as usize];
            assert_eq!(
                (cold.left, cold.top, cold.width, cold.rows),
                (left, top, width, rows)
            );
            assert_eq!(cold.coverage.as_ref(), original_coverage[x_frac as usize]);
        }
        CACHE.with(|slot| {
            let slot = slot.borrow();
            let cache = slot.as_ref().unwrap();
            assert!(cache.glyphs.len() <= MAX_GLYPH_ENTRIES);
            assert!(cache.glyph_bytes <= MAX_GLYPH_BYTES);
        });
    }
}
