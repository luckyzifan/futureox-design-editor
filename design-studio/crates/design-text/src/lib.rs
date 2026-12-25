//! Pure-Rust font model, OpenType/AAT shaping, and unhinted glyph outline
//! extraction powered by Google Fonts `skrifa` + `harfrust`.
//!
//! Replaces `rustybuzz` and self-referential `ouroboros` font face wrappers with
//! `'static`, zero-`unsafe`, reference-counted `Blob` font instances.

#![forbid(unsafe_code)]

use std::sync::{Arc, OnceLock, RwLock, Weak};

#[cfg(not(target_arch = "wasm32"))]
pub mod local_sources;
pub mod sfnt;
pub mod slug_curves;
pub mod wrap;

pub use harfrust::{
    Buffer as UnicodeBuffer, BufferFlags, ClusterLevel, Direction, Feature, GlyphInfo,
    GlyphPosition, Language, Script, ShapeError, ShapeOptions, ShapePlan, ShaperFont,
};
pub use skrifa::{
    DrawMemory, Font as SkrifaFont, GlyphId, PathSink, ScalerFont, Tag, raw::TableProvider,
};

/// User-space variation-axis coordinate shared by `harfrust` and `skrifa`.
pub type Variation = harfrust::font::Variation;

/// 16-bit OpenType glyph identifier (`glyph.0` matches `ttf_parser::GlyphId`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct GlyphId16(pub u16);

/// `post` underline position and thickness in font design units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnderlineMetrics {
    pub position: i16,
    pub thickness: i16,
}

/// Integer design-unit bounding box of a glyph (`x_min`, `y_min`, `x_max`, `y_max`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GlyphBBox {
    pub x_min: i16,
    pub y_min: i16,
    pub x_max: i16,
    pub y_max: i16,
}

/// Variations axis descriptor (`tag`, `min_value`, `def_value`, `max_value`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VariationAxisInfo {
    pub tag: Tag,
    pub min_value: f32,
    pub def_value: f32,
    pub max_value: f32,
}

/// One bottom-to-top vector layer of an OpenType `COLRv0` color glyph.
/// `rgba` is `None` when `paletteIndex == 0xFFFF` (foreground text color), or
/// `Some([r, g, b, a])` resolved from `CPAL` palette 0.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ColrV0Layer {
    pub glyph_id: GlyphId16,
    pub rgba: Option<[u8; 4]>,
}

/// Owned bitmap glyph payload extracted from `sbix`, `CBDT`/`CBLC`, or
/// `EBDT`/`EBLC`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RasterGlyphData {
    /// Complete PNG bytes as stored in the font bitmap table.
    Png(Vec<u8>),
    /// Premultiplied 32-bit BGRA pixels, row-major, `width * height * 4` bytes.
    Bgra(Vec<u8>),
}

/// One validated bitmap glyph plus its placement metrics in font design units
/// (`x` right, `y` up). `data` is decoded/owned so callers do not borrow the
/// font backing allocation.
#[derive(Clone, Debug, PartialEq)]
pub struct RasterGlyph {
    pub x_min: f32,
    pub y_min: f32,
    pub x_max: f32,
    pub y_max: f32,
    pub width: u32,
    pub height: u32,
    pub ppem_x: f32,
    pub ppem_y: f32,
    pub advance: Option<f32>,
    pub data: RasterGlyphData,
}

const MAX_RASTER_DIMENSION: u32 = 4096;
const MAX_RASTER_PIXELS: u64 = 4_000_000;
const MAX_RASTER_PNG_BYTES: usize = 8 * 1024 * 1024;

fn validate_bitmap_glyph(glyph: &skrifa::bitmap::BitmapGlyph<'_>) -> bool {
    let width = glyph.width;
    let height = glyph.height;
    if width == 0
        || height == 0
        || width > MAX_RASTER_DIMENSION
        || height > MAX_RASTER_DIMENSION
        || u64::from(width) * u64::from(height) > MAX_RASTER_PIXELS
        || !glyph.ppem_x.is_finite()
        || !glyph.ppem_y.is_finite()
        || glyph.ppem_x <= 0.0
        || glyph.ppem_y <= 0.0
        || !glyph.bearing_x.is_finite()
        || !glyph.bearing_y.is_finite()
        || !glyph.inner_bearing_x.is_finite()
        || !glyph.inner_bearing_y.is_finite()
    {
        return false;
    }
    match &glyph.data {
        skrifa::bitmap::BitmapData::Png(bytes) => {
            bytes.len() >= 24
                && bytes.len() <= MAX_RASTER_PNG_BYTES
                && &bytes[..8] == b"\x89PNG\r\n\x1a\n"
                && u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) == width
                && u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]) == height
        }
        skrifa::bitmap::BitmapData::Bgra(bytes) => {
            let expected = u64::from(width) * u64::from(height) * 4;
            usize::try_from(expected).is_ok_and(|expected| bytes.len() >= expected)
        }
        // Unsupported single-channel masks fail closed so callers fall through
        // to a real outline or monochrome sibling instead of painting a blank box.
        skrifa::bitmap::BitmapData::Mask(_) => false,
    }
}

struct ExplicitCloseSink<'a, S> {
    inner: &'a mut S,
    start: Option<(f32, f32)>,
    cur: Option<(f32, f32)>,
}

impl<S: PathSink> PathSink for ExplicitCloseSink<'_, S> {
    #[inline]
    fn move_to(&mut self, x: f32, y: f32) {
        self.start = Some((x, y));
        self.cur = Some((x, y));
        self.inner.move_to(x, y);
    }
    #[inline]
    fn line_to(&mut self, x: f32, y: f32) {
        self.cur = Some((x, y));
        self.inner.line_to(x, y);
    }
    #[inline]
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        self.cur = Some((x, y));
        self.inner.quad_to(cx0, cy0, x, y);
    }
    #[inline]
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        self.cur = Some((x, y));
        self.inner.curve_to(cx0, cy0, cx1, cy1, x, y);
    }
    #[inline]
    fn close(&mut self) {
        if let (Some((sx, sy)), Some((cx, cy))) = (self.start, self.cur)
            && (cx != sx || cy != sy)
        {
            self.inner.line_to(sx, sy);
        }
        self.start = None;
        self.cur = None;
        self.inner.close();
    }
}

fn shared_blob(bytes: &Arc<Vec<u8>>) -> skrifa::font::Blob {
    skrifa::font::Blob::from(Arc::clone(bytes) as Arc<dyn AsRef<[u8]> + Send + Sync>)
}

/// Mask the 4-byte `trak` tag in the SFNT table directory of a copy used solely
/// by `harfrust::ShaperFont` when both `trak` and `STAT` are present.
///
/// `harfrust` automatically applies `trak` at a fallback `12.0pt` whenever a
/// face carries both `trak` and `STAT`, whereas the Futureox layout engine
/// caches size-independent font-unit `ShapedRun`s and applies exact floating-point
/// `aat_zero_track_units(size_pt)` per point size from the untouched backing bytes.
fn strip_sfnt_trak_tag(bytes: &[u8], face_index: u32) -> Option<Vec<u8>> {
    let dir_offset = if bytes.get(..4) == Some(b"ttcf") {
        let count = u32::from_be_bytes(bytes.get(8..12)?.try_into().ok()?);
        if face_index >= count {
            return None;
        }
        let off_pos = 12usize.checked_add((face_index as usize).checked_mul(4)?)?;
        u32::from_be_bytes(bytes.get(off_pos..off_pos + 4)?.try_into().ok()?) as usize
    } else {
        if face_index != 0 {
            return None;
        }
        0usize
    };
    let num_tables = u16::from_be_bytes(
        bytes
            .get(dir_offset.checked_add(4)?..dir_offset.checked_add(6)?)?
            .try_into()
            .ok()?,
    ) as usize;
    let records_start = dir_offset.checked_add(12)?;
    let records_end = records_start.checked_add(num_tables.checked_mul(16)?)?;
    if records_end > bytes.len() {
        return None;
    }
    let mut trak_tag_pos = None;
    for i in 0..num_tables {
        let pos = records_start + i * 16;
        if &bytes[pos..pos + 4] == b"trak" {
            trak_tag_pos = Some(pos);
            break;
        }
    }
    let pos = trak_tag_pos?;
    let mut patched = bytes.to_vec();
    patched[pos..pos + 4].copy_from_slice(b"trkx");
    Some(patched)
}

struct CachedUntrackedBytes {
    source_ptr: usize,
    source_len: usize,
    face_index: u32,
    source_weak: Weak<Vec<u8>>,
    patched: Arc<Vec<u8>>,
}

const MAX_CACHED_UNTRACKED_FONTS: usize = 32;

fn strip_sfnt_trak_tag_cached(bytes: &Arc<Vec<u8>>, face_index: u32) -> Option<Arc<Vec<u8>>> {
    static CACHE: OnceLock<RwLock<Vec<CachedUntrackedBytes>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| RwLock::new(Vec::new()));
    let ptr = Arc::as_ptr(bytes) as usize;
    let len = bytes.len();
    if let Ok(guard) = cache.read() {
        for entry in guard.iter() {
            if entry.source_ptr == ptr
                && entry.source_len == len
                && entry.face_index == face_index
                && entry
                    .source_weak
                    .upgrade()
                    .is_some_and(|alive| Arc::ptr_eq(&alive, bytes))
            {
                return Some(Arc::clone(&entry.patched));
            }
        }
    }
    let patched = Arc::new(strip_sfnt_trak_tag(bytes, face_index)?);
    if let Ok(mut guard) = cache.write() {
        guard.retain(|e| e.source_weak.strong_count() > 0);
        if let Some(existing) = guard.iter().find(|e| {
            e.source_ptr == ptr
                && e.source_len == len
                && e.face_index == face_index
                && e.source_weak
                    .upgrade()
                    .is_some_and(|alive| Arc::ptr_eq(&alive, bytes))
        }) {
            return Some(Arc::clone(&existing.patched));
        }
        if guard.len() >= MAX_CACHED_UNTRACKED_FONTS {
            guard.remove(0);
        }
        guard.push(CachedUntrackedBytes {
            source_ptr: ptr,
            source_len: len,
            face_index,
            source_weak: Arc::downgrade(bytes),
            patched: Arc::clone(&patched),
        });
    }
    Some(patched)
}

fn parse_positioned_font(
    blob: skrifa::font::Blob,
    index: u32,
    variations: &[Variation],
) -> Option<SkrifaFont> {
    let base = SkrifaFont::new(blob, index)?;
    let tables = base.tables();
    if tables.head().is_err() || tables.hhea().is_err() || tables.maxp().is_err() {
        return None;
    }
    let is_var = tables.fvar().is_ok_and(|fvar| fvar.axis_count() > 0);
    if is_var && !variations.is_empty() {
        Some(
            base.instance_builder()
                .variations(variations.iter().copied())
                .build(),
        )
    } else {
        Some(base)
    }
}

/// Owned, `'static`, thread-safe font face at a specific variation coordinate.
///
/// Zero self-referential lifetimes (`ouroboros`-free): shares the caller's
/// `Arc<Vec<u8>>` backing buffer via `skrifa::font::Blob` and retains
/// `harfrust`'s internal `OtCache`/`AatCache`/`CharmapCache` across shaping calls.
pub struct ShapingFace {
    bytes: Arc<Vec<u8>>,
    index: u32,
    font: SkrifaFont,
    scaler: ScalerFont,
    untracked_shaper_font: Option<SkrifaFont>,
    has_bitmap_or_svg: bool,
    has_bitmap: bool,
    has_colr: bool,
    has_cpal: bool,
    is_variable: bool,
}

impl ShapingFace {
    /// Parse face `index` from `bytes` and apply `variations` when the face is variable.
    pub fn parse(bytes: Arc<Vec<u8>>, index: u32, variations: &[Variation]) -> Option<Self> {
        let font = parse_positioned_font(shared_blob(&bytes), index, variations)?;
        let scaler = ScalerFont::force_unhinted(font.clone(), None);
        let raw_ref = skrifa::raw::FontRef::from_index(&bytes, index).ok()?;
        let has_raw = |tag: &[u8; 4]| {
            skrifa::raw::TableProvider::data_for_tag(&raw_ref, Tag::new(tag)).is_some()
        };
        let has_auto_trak = has_raw(b"trak") && has_raw(b"STAT");
        let has_bitmap_or_svg = has_raw(b"sbix")
            || has_raw(b"CBDT")
            || has_raw(b"EBDT")
            || has_raw(b"bdat")
            || has_raw(b"SVG ");
        let has_bitmap = has_raw(b"sbix")
            || (has_raw(b"CBDT") && has_raw(b"CBLC"))
            || (has_raw(b"EBDT") && has_raw(b"EBLC"));
        let has_colr = has_raw(b"COLR");
        let has_cpal = has_raw(b"CPAL");
        let is_variable = font.tables().fvar().is_ok_and(|fvar| fvar.axis_count() > 0);
        let untracked_shaper_font = if has_auto_trak {
            strip_sfnt_trak_tag_cached(&bytes, index).and_then(|patched| {
                parse_positioned_font(shared_blob(&patched), index, variations)
            })
        } else {
            None
        };
        Some(Self {
            bytes,
            index,
            font,
            scaler,
            untracked_shaper_font,
            has_bitmap_or_svg,
            has_bitmap,
            has_colr,
            has_cpal,
            is_variable,
        })
    }

    #[inline]
    pub fn bytes(&self) -> &Arc<Vec<u8>> {
        &self.bytes
    }

    #[inline]
    pub fn face_index(&self) -> u32 {
        self.index
    }

    #[inline]
    fn shaper_target_font(&self) -> &SkrifaFont {
        self.untracked_shaper_font.as_ref().unwrap_or(&self.font)
    }

    #[inline]
    pub fn units_per_em(&self) -> u16 {
        self.font.units_per_em()
    }

    #[inline]
    pub fn is_variable(&self) -> bool {
        self.is_variable
    }

    pub fn variation_axes(&self) -> Vec<VariationAxisInfo> {
        self.font
            .axes()
            .iter()
            .map(|axis| VariationAxisInfo {
                tag: axis.tag(),
                min_value: axis.min_value(),
                def_value: axis.default_value(),
                max_value: axis.max_value(),
            })
            .collect()
    }

    fn mvar_offset(&self, tag: [u8; 4]) -> f32 {
        self.font
            .tables()
            .mvar()
            .ok()
            .and_then(|mvar| mvar.at(self.font.normalized_coords()))
            .and_then(|deltas| deltas.get(Tag::new(&tag)))
            .map(|delta| delta.to_f64() as f32)
            .unwrap_or(0.0)
    }

    fn apply_mvar(&self, tag: [u8; 4], value: i16) -> i16 {
        if !self.is_variable() {
            return value;
        }
        let varied = f32::from(value) + self.mvar_offset(tag);
        if varied >= f32::from(i16::MIN) && varied <= f32::from(i16::MAX) {
            varied as i16
        } else {
            value
        }
    }

    /// Horizontal ascender matching `ttf-parser` 0.25 `Face::ascender` + `MVAR`.
    pub fn ascender(&self) -> i16 {
        use skrifa::raw::tables::os2::SelectionFlags;
        let tables = self.font.tables();
        let os2 = tables.os2().ok();
        if let Some(os2) = os2.as_ref()
            && os2
                .fs_selection()
                .contains(SelectionFlags::USE_TYPO_METRICS)
        {
            return self.apply_mvar(*b"hasc", os2.s_typo_ascender());
        }
        let mut value = tables
            .hhea()
            .map(|hhea| hhea.ascender().to_i16())
            .unwrap_or(0);
        if value == 0
            && let Some(os2) = os2.as_ref()
        {
            value = os2.s_typo_ascender();
            value = if value == 0 {
                self.apply_mvar(*b"hcla", os2.us_win_ascent() as i16)
            } else {
                self.apply_mvar(*b"hasc", value)
            };
        }
        value
    }

    /// Horizontal descender matching `ttf-parser` 0.25 `Face::descender` + `MVAR`.
    pub fn descender(&self) -> i16 {
        use skrifa::raw::tables::os2::SelectionFlags;
        let tables = self.font.tables();
        let os2 = tables.os2().ok();
        if let Some(os2) = os2.as_ref()
            && os2
                .fs_selection()
                .contains(SelectionFlags::USE_TYPO_METRICS)
        {
            return self.apply_mvar(*b"hdsc", os2.s_typo_descender());
        }
        let mut value = tables
            .hhea()
            .map(|hhea| hhea.descender().to_i16())
            .unwrap_or(0);
        if value == 0
            && let Some(os2) = os2.as_ref()
        {
            value = os2.s_typo_descender();
            value = if value == 0 {
                self.apply_mvar(*b"hcld", -(os2.us_win_descent() as i16))
            } else {
                self.apply_mvar(*b"hdsc", value)
            };
        }
        value
    }

    /// Horizontal line gap matching `ttf-parser` 0.25 `Face::line_gap` + `MVAR`.
    pub fn line_gap(&self) -> i16 {
        use skrifa::raw::tables::os2::SelectionFlags;
        let tables = self.font.tables();
        let os2 = tables.os2().ok();
        if let Some(os2) = os2.as_ref()
            && os2
                .fs_selection()
                .contains(SelectionFlags::USE_TYPO_METRICS)
        {
            return self.apply_mvar(*b"hlgp", os2.s_typo_line_gap());
        }
        let hhea = tables.hhea().ok();
        let mut value = hhea.as_ref().map(|h| h.line_gap().to_i16()).unwrap_or(0);
        let (asc, desc) = hhea
            .as_ref()
            .map(|h| (h.ascender().to_i16(), h.descender().to_i16()))
            .unwrap_or((0, 0));
        if (asc == 0 || desc == 0)
            && let Some(os2) = os2.as_ref()
        {
            value = if os2.s_typo_ascender() != 0 || os2.s_typo_descender() != 0 {
                self.apply_mvar(*b"hlgp", os2.s_typo_line_gap())
            } else {
                0
            };
        }
        value
    }

    /// `post` underline `(position, thickness)` with `MVAR` `undo`/`unds`.
    pub fn underline_metrics(&self) -> Option<UnderlineMetrics> {
        let post = self.font.tables().post().ok()?;
        Some(UnderlineMetrics {
            position: self.apply_mvar(*b"undo", post.underline_position().to_i16()),
            thickness: self.apply_mvar(*b"unds", post.underline_thickness().to_i16()),
        })
    }

    /// OS/2 `sCapHeight` with `MVAR` `cpht`.
    pub fn capital_height(&self) -> Option<i16> {
        let os2 = self.font.tables().os2().ok()?;
        Some(self.apply_mvar(*b"cpht", os2.s_cap_height()?))
    }

    /// OS/2 `sxHeight` with `MVAR` `xhgt`.
    pub fn x_height(&self) -> Option<i16> {
        let os2 = self.font.tables().os2().ok()?;
        Some(self.apply_mvar(*b"xhgt", os2.sx_height()?))
    }

    /// OS/2 `usWeightClass` (defaults to `400` when OS/2 is absent).
    pub fn weight_number(&self) -> u16 {
        self.font
            .tables()
            .os2()
            .map(|os2| os2.us_weight_class())
            .unwrap_or(400)
    }

    /// True when OS/2 marks italic/oblique or `post` has a non-zero italic angle.
    pub fn is_slanted(&self) -> bool {
        matches!(
            self.font.default_attributes().style,
            harfrust::font::attribute::Style::Italic | harfrust::font::attribute::Style::Oblique(_)
        ) || self
            .font
            .style_metrics()
            .italic_angle
            .is_some_and(|angle| angle.to_f32() != 0.0)
    }

    /// Map Unicode scalar `c` to a non-`.notdef` 16-bit glyph ID.
    pub fn glyph_index(&self, c: char) -> Option<GlyphId16> {
        let gid = self.font.charmap().map_unicode(c)?;
        u16::try_from(gid.to_u32()).ok().map(GlyphId16)
    }

    /// Horizontal advance in font units at the active variation coordinates.
    pub fn glyph_hor_advance(&self, glyph_id: GlyphId16) -> Option<u16> {
        if self.font.tables().hmtx().is_err() {
            return None;
        }
        let advance = self
            .font
            .glyph_metrics()
            .h_advance(GlyphId::from(glyph_id.0));
        if !advance.is_finite() || advance < 0.0 {
            return None;
        }
        let rounded = advance + 0.5;
        (rounded <= f32::from(u16::MAX)).then_some(rounded as u16)
    }

    /// Design-unit glyph extents (`x_min`, `y_min`, `x_max`, `y_max`).
    pub fn glyph_bounding_box(&self, glyph_id: GlyphId16) -> Option<GlyphBBox> {
        let ext = self
            .font
            .glyph_metrics()
            .extents(GlyphId::from(glyph_id.0))?;
        let to_i16 = |v: f32| v.round().clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16;
        Some(GlyphBBox {
            x_min: to_i16(ext.x_bearing),
            y_min: to_i16(ext.y_bearing - ext.height),
            x_max: to_i16(ext.x_bearing + ext.width),
            y_max: to_i16(ext.y_bearing),
        })
    }

    /// Draw unhinted font-unit outline contours for `glyph_id` into `sink`.
    pub fn outline_glyph(&self, glyph_id: GlyphId16, sink: &mut impl PathSink) -> Option<()> {
        let outline = self.scaler.outline(GlyphId::from(glyph_id.0))?;
        let mut adapter = ExplicitCloseSink {
            inner: sink,
            start: None,
            cur: None,
        };
        outline
            .draw(DrawMemory::Scratch, &mut adapter)
            .ok()
            .map(|_| ())
    }

    /// Zero-copy raw SFNT table bytes from the original untouched font buffer.
    pub fn raw_table(&self, tag: [u8; 4]) -> Option<&[u8]> {
        let font_ref = skrifa::raw::FontRef::from_index(&self.bytes, self.index).ok()?;
        let data = skrifa::raw::TableProvider::data_for_tag(&font_ref, Tag::new(&tag))?;
        Some(data.as_bytes())
    }

    /// True if the face exposes any bitmap or SVG glyph table (`sbix`, `CBDT`, `EBDT`, `bdat`, `SVG `).
    #[inline]
    pub fn has_bitmap_or_svg_tables(&self) -> bool {
        self.has_bitmap_or_svg
    }

    /// True if the face exposes a supported bitmap table pair (`sbix`,
    /// `CBDT`/`CBLC`, or `EBDT`/`EBLC`) containing this glyph with a validated
    /// PNG or 32-bit BGRA payload.
    pub fn has_raster_glyph(&self, glyph_id: GlyphId16) -> bool {
        if !self.has_bitmap {
            return false;
        }
        let Ok(font_ref) = skrifa::raw::FontRef::from_index(&self.bytes, self.index) else {
            return false;
        };
        let strikes = skrifa::bitmap::BitmapStrikes::new(&font_ref);
        strikes
            .glyph_for_size(
                skrifa::instance::Size::unscaled(),
                skrifa::GlyphId::from(glyph_id.0),
            )
            .is_some_and(|glyph| validate_bitmap_glyph(&glyph))
    }

    /// Extract one validated raster glyph with its placement metrics in font
    /// design units. Unsupported SVG-only placeholders, invalid payloads, and
    /// single-channel masks return `None`.
    pub fn raster_glyph(&self, glyph_id: GlyphId16) -> Option<RasterGlyph> {
        if !self.has_bitmap {
            return None;
        }
        let font_ref = skrifa::raw::FontRef::from_index(&self.bytes, self.index).ok()?;
        let strikes = skrifa::bitmap::BitmapStrikes::new(&font_ref);
        let glyph = strikes.glyph_for_size(
            skrifa::instance::Size::unscaled(),
            skrifa::GlyphId::from(glyph_id.0),
        )?;
        if !validate_bitmap_glyph(&glyph) {
            return None;
        }
        let data = match glyph.data {
            skrifa::bitmap::BitmapData::Png(bytes) => RasterGlyphData::Png(bytes.to_vec()),
            skrifa::bitmap::BitmapData::Bgra(bytes) => {
                let len =
                    usize::try_from(u64::from(glyph.width) * u64::from(glyph.height) * 4).ok()?;
                RasterGlyphData::Bgra(bytes.get(..len)?.to_vec())
            }
            skrifa::bitmap::BitmapData::Mask(_) => return None,
        };
        let upem = f32::from(self.units_per_em());
        let px_to_units_x = upem / glyph.ppem_x;
        let px_to_units_y = upem / glyph.ppem_y;
        let x_min = glyph.bearing_x + glyph.inner_bearing_x * px_to_units_x;
        let x_max = x_min + glyph.width as f32 * px_to_units_x;
        let bitmap_height = glyph.height as f32 * px_to_units_y;
        let y_anchor = glyph.bearing_y + glyph.inner_bearing_y * px_to_units_y;
        let (y_min, y_max) = match glyph.placement_origin {
            skrifa::bitmap::Origin::TopLeft => (y_anchor - bitmap_height, y_anchor),
            skrifa::bitmap::Origin::BottomLeft => (y_anchor, y_anchor + bitmap_height),
        };
        if ![x_min, y_min, x_max, y_max].into_iter().all(f32::is_finite) {
            return None;
        }
        Some(RasterGlyph {
            x_min,
            y_min,
            x_max,
            y_max,
            width: glyph.width,
            height: glyph.height,
            ppem_x: glyph.ppem_x,
            ppem_y: glyph.ppem_y,
            advance: glyph.advance,
            data,
        })
    }

    /// True if the face exposes `COLR` or any bitmap/SVG glyph table where
    /// `glyf`/`CFF` entries may be 0-contour placeholders.
    #[inline]
    pub fn has_color_or_non_outline_tables(&self) -> bool {
        self.has_colr || self.has_bitmap_or_svg
    }

    /// True if the face exposes both `COLR` and `CPAL` tables.
    #[inline]
    pub fn has_colr_cpal(&self) -> bool {
        self.has_colr && self.has_cpal
    }

    /// Decompose `glyph_id` into bottom-to-top OpenType `COLRv0` solid vector
    /// layers resolved against `CPAL` palette 0. Returns `None` when the face
    /// lacks `COLR`/`CPAL`, `glyph_id` has no v0 `BaseGlyphRecord`, any offset
    /// or palette index is out of bounds, or no visible layer carries vector
    /// outline contours (failing closed instead of painting a blank box).
    pub fn colr_v0_layers(&self, glyph_id: GlyphId16) -> Option<Vec<ColrV0Layer>> {
        if !self.has_colr_cpal() {
            return None;
        }
        const MAX_COLR_V0_LAYERS: usize = 256;
        let read_u16 = |buf: &[u8], at: usize| -> Option<u16> {
            let b = buf.get(at..at.checked_add(2)?)?;
            Some(u16::from_be_bytes([b[0], b[1]]))
        };
        let read_u32 = |buf: &[u8], at: usize| -> Option<u32> {
            let b = buf.get(at..at.checked_add(4)?)?;
            Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
        };

        let colr = self.raw_table(*b"COLR")?;
        let cpal = self.raw_table(*b"CPAL")?;
        if colr.len() < 14 || cpal.len() < 14 {
            return None;
        }
        let colr_version = read_u16(colr, 0)?;
        if colr_version > 1 {
            return None;
        }
        let num_base = usize::from(read_u16(colr, 2)?);
        if num_base == 0 {
            return None;
        }
        let base_offset = usize::try_from(read_u32(colr, 4)?).ok()?;
        let layer_offset = usize::try_from(read_u32(colr, 8)?).ok()?;
        let num_layers_total = usize::from(read_u16(colr, 12)?);
        let base_bytes = num_base.checked_mul(6)?;
        let base_records = colr.get(base_offset..base_offset.checked_add(base_bytes)?)?;
        let layer_bytes = num_layers_total.checked_mul(4)?;
        let layer_records = colr.get(layer_offset..layer_offset.checked_add(layer_bytes)?)?;

        // Binary-search sorted 6-byte BaseGlyphRecord array for `glyph_id.0`.
        let mut lo = 0usize;
        let mut hi = num_base;
        let mut matched: Option<(usize, usize)> = None;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let rec_at = mid * 6;
            let gid = u16::from_be_bytes([base_records[rec_at], base_records[rec_at + 1]]);
            match gid.cmp(&glyph_id.0) {
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
                std::cmp::Ordering::Equal => {
                    let first = usize::from(u16::from_be_bytes([
                        base_records[rec_at + 2],
                        base_records[rec_at + 3],
                    ]));
                    let count = usize::from(u16::from_be_bytes([
                        base_records[rec_at + 4],
                        base_records[rec_at + 5],
                    ]));
                    matched = Some((first, count));
                    break;
                }
            }
        }
        let (first_layer, layer_count) = matched?;
        if layer_count == 0
            || layer_count > MAX_COLR_V0_LAYERS
            || first_layer.checked_add(layer_count)? > num_layers_total
        {
            return None;
        }

        // Parse CPAL palette 0.
        let cpal_version = read_u16(cpal, 0)?;
        if cpal_version > 1 {
            return None;
        }
        let num_palette_entries = usize::from(read_u16(cpal, 2)?);
        let num_palettes = usize::from(read_u16(cpal, 4)?);
        let num_color_records = usize::from(read_u16(cpal, 6)?);
        if num_palettes == 0 {
            return None;
        }
        let colors_offset = usize::try_from(read_u32(cpal, 8)?).ok()?;
        let indices_end = 12usize.checked_add(num_palettes.checked_mul(2)?)?;
        if indices_end > cpal.len() {
            return None;
        }
        let first_color_index = usize::from(read_u16(cpal, 12)?);
        let color_bytes = num_color_records.checked_mul(4)?;
        let color_records = cpal.get(colors_offset..colors_offset.checked_add(color_bytes)?)?;

        struct NonEmptyProbe(bool);
        impl PathSink for NonEmptyProbe {
            fn move_to(&mut self, _: f32, _: f32) {}
            fn line_to(&mut self, _: f32, _: f32) {
                self.0 = true;
            }
            fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {
                self.0 = true;
            }
            fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {
                self.0 = true;
            }
            fn close(&mut self) {}
        }

        let mut out = Vec::with_capacity(layer_count);
        let mut has_visible_ink = false;
        for idx in first_layer..first_layer + layer_count {
            let at = idx * 4;
            let layer_gid = GlyphId16(u16::from_be_bytes([
                layer_records[at],
                layer_records[at + 1],
            ]));
            let palette_index = u16::from_be_bytes([layer_records[at + 2], layer_records[at + 3]]);
            let rgba = if palette_index == 0xFFFF {
                None
            } else {
                let entry = usize::from(palette_index);
                if entry >= num_palette_entries {
                    return None;
                }
                let record_index = first_color_index.checked_add(entry)?;
                if record_index >= num_color_records {
                    return None;
                }
                let c_at = record_index * 4;
                // CPAL ColorRecord stores BGRA in sRGB.
                let b = color_records[c_at];
                let g = color_records[c_at + 1];
                let r = color_records[c_at + 2];
                let a = color_records[c_at + 3];
                Some([r, g, b, a])
            };
            if rgba.is_none_or(|c| c[3] > 0) {
                let mut probe = NonEmptyProbe(false);
                if self.outline_glyph(layer_gid, &mut probe).is_some() && probe.0 {
                    has_visible_ink = true;
                }
            }
            out.push(ColrV0Layer {
                glyph_id: layer_gid,
                rgba,
            });
        }
        has_visible_ink.then_some(out)
    }

    /// True if `COLR`+`CPAL` defines a layered/paint color glyph for `glyph_id`.
    pub fn is_color_glyph(&self, glyph_id: GlyphId16) -> bool {
        if !self.has_colr_cpal() {
            return false;
        }
        use skrifa::MetadataProvider;
        let Ok(font_ref) = skrifa::raw::FontRef::from_index(&self.bytes, self.index) else {
            return false;
        };
        if skrifa::raw::TableProvider::cpal(&font_ref).is_err() {
            return false;
        }
        font_ref
            .color_glyphs()
            .get(GlyphId::from(glyph_id.0))
            .is_some()
    }

    /// True if `GSUB` contains `tag` with at least one lookup index.
    pub fn supports_gsub_feature(&self, tag: [u8; 4]) -> bool {
        let target = Tag::new(&tag);
        let Ok(gsub) = self.font.tables().gsub() else {
            return false;
        };
        let Ok(feature_list) = gsub.feature_list() else {
            return false;
        };
        let offset_data = feature_list.offset_data();
        feature_list.feature_records().iter().any(|rec| {
            rec.feature_tag() == target
                && rec
                    .feature(offset_data)
                    .is_ok_and(|feat| feat.lookup_index_count() > 0)
        })
    }

    /// Approximate memory residency charge for bounded `ReadCache` eviction.
    pub fn residency_charge(&self, axes_capacity: usize) -> usize {
        let mut bytes = (self.bytes.capacity() / 8)
            .max(64 * 1024)
            .saturating_add(std::mem::size_of::<Self>() + 512)
            .saturating_add(axes_capacity * 36);
        let tables = self.font.tables();
        if let Ok(gsub) = tables.gsub()
            && let Ok(lookups) = gsub.lookup_list()
        {
            bytes = bytes.saturating_add(usize::from(lookups.lookup_count()).max(4) * 384);
        }
        if let Ok(gpos) = tables.gpos()
            && let Ok(lookups) = gpos.lookup_list()
        {
            bytes = bytes.saturating_add(usize::from(lookups.lookup_count()).max(4) * 384);
        }
        bytes
    }

    /// Compile a reusable HarfRust `ShapePlan`.
    pub fn build_shape_plan(
        &self,
        direction: Direction,
        script: Option<Script>,
        language: Option<&Language>,
        features: &[Feature],
    ) -> ShapePlan {
        ShapePlan::new(
            self.shaper_target_font(),
            direction,
            script,
            language,
            features,
        )
    }

    /// Shape `buffer` in place using a cached `ShapePlan` and user `features`.
    pub fn shape_with_plan(
        &self,
        plan: &ShapePlan,
        features: &[Feature],
        buffer: &mut UnicodeBuffer,
    ) -> Result<(), String> {
        let shaper_font = ShaperFont::new(self.shaper_target_font());
        let opts = ShapeOptions::new().plan(Some(plan)).features(features);
        harfrust::shape(&shaper_font, buffer, opts)
            .map_err(|e| format!("HarfRust shape failed: {e:?}"))
    }

    /// Shape `buffer` directly without an external plan cache.
    pub fn shape_direct(
        &self,
        features: &[Feature],
        buffer: &mut UnicodeBuffer,
    ) -> Result<(), String> {
        let shaper_font = ShaperFont::new(self.shaper_target_font());
        let opts = ShapeOptions::new().features(features);
        harfrust::shape(&shaper_font, buffer, opts)
            .map_err(|e| format!("HarfRust shape failed: {e:?}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shaping_face_shapes_and_extracts_outlines_without_ouroboros() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf");
        let bytes = Arc::new(std::fs::read(font_path).expect("bundled Inter-Regular.ttf"));
        let face = ShapingFace::parse(bytes, 0, &[]).expect("valid face");
        assert!(face.units_per_em() > 0);
        assert!(face.ascender() > 0);
        assert!(face.descender() < 0);
        let gid_h = face.glyph_index('H').expect("H mapped");
        assert!(face.glyph_hor_advance(gid_h).unwrap_or(0) > 0);

        struct CounterSink(usize);
        impl PathSink for CounterSink {
            fn move_to(&mut self, _: f32, _: f32) {
                self.0 += 1;
            }
            fn line_to(&mut self, _: f32, _: f32) {
                self.0 += 1;
            }
            fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {
                self.0 += 1;
            }
            fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {
                self.0 += 1;
            }
            fn close(&mut self) {
                self.0 += 1;
            }
        }
        let mut sink = CounterSink(0);
        assert!(face.outline_glyph(gid_h, &mut sink).is_some());
        assert!(sink.0 >= 4);

        let mut buf = UnicodeBuffer::new();
        buf.push_str("Futureox AV");
        buf.guess_segment_properties();
        buf.set_direction(Direction::LeftToRight);
        let plan = face.build_shape_plan(buf.direction(), buf.script(), buf.language(), &[]);
        face.shape_with_plan(&plan, &[], &mut buf).expect("shaped");
        assert!(!buf.glyph_infos().is_empty());
        assert_eq!(buf.glyph_infos().len(), buf.glyph_positions().len());
    }

    fn rebuild_sfnt_with_tables(
        font: &[u8],
        extra: &[([u8; 4], Vec<u8>)],
        zero_contour_gids: &[u16],
    ) -> Vec<u8> {
        let num_tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
        let mut tables = std::collections::BTreeMap::<[u8; 4], Vec<u8>>::new();
        for i in 0..num_tables {
            let rec = 12 + i * 16;
            let tag: [u8; 4] = font[rec..rec + 4].try_into().unwrap();
            let off = u32::from_be_bytes(font[rec + 8..rec + 12].try_into().unwrap()) as usize;
            let len = u32::from_be_bytes(font[rec + 12..rec + 16].try_into().unwrap()) as usize;
            tables.insert(tag, font[off..off + len].to_vec());
        }
        if !zero_contour_gids.is_empty() {
            let index_to_loc_format =
                i16::from_be_bytes(tables[b"head"][50..52].try_into().unwrap());
            let loca = tables[b"loca"].clone();
            let glyf = tables.get_mut(b"glyf").unwrap();
            for &gid in zero_contour_gids {
                let g = usize::from(gid);
                let (start, end) = if index_to_loc_format == 0 {
                    let s = usize::from(u16::from_be_bytes(
                        loca[g * 2..g * 2 + 2].try_into().unwrap(),
                    )) * 2;
                    let e = usize::from(u16::from_be_bytes(
                        loca[g * 2 + 2..g * 2 + 4].try_into().unwrap(),
                    )) * 2;
                    (s, e)
                } else {
                    let s = u32::from_be_bytes(loca[g * 4..g * 4 + 4].try_into().unwrap()) as usize;
                    let e =
                        u32::from_be_bytes(loca[g * 4 + 4..g * 4 + 8].try_into().unwrap()) as usize;
                    (s, e)
                };
                assert!(
                    end >= start + 10,
                    "expected non-empty glyf record to zero contours"
                );
                glyf[start..start + 2].copy_from_slice(&0i16.to_be_bytes());
            }
        }
        for (tag, data) in extra {
            tables.insert(*tag, data.clone());
        }
        let count = tables.len() as u16;
        let selector = count.ilog2() as u16;
        let search_range = (1u16 << selector) * 16;
        let range_shift = count * 16 - search_range;
        let mut out = Vec::new();
        out.extend_from_slice(&font[0..4]);
        out.extend_from_slice(&count.to_be_bytes());
        out.extend_from_slice(&search_range.to_be_bytes());
        out.extend_from_slice(&selector.to_be_bytes());
        out.extend_from_slice(&range_shift.to_be_bytes());
        let dir_end = 12 + usize::from(count) * 16;
        out.resize(dir_end, 0);
        for (idx, (tag, data)) in tables.iter().enumerate() {
            while out.len() % 4 != 0 {
                out.push(0);
            }
            let offset = out.len() as u32;
            let length = data.len() as u32;
            out.extend_from_slice(data);
            let rec = 12 + idx * 16;
            out[rec..rec + 4].copy_from_slice(tag);
            out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
            out[rec + 12..rec + 16].copy_from_slice(&length.to_be_bytes());
        }
        out
    }

    #[test]
    fn colr_v0_extracts_cpal_layers_and_rejects_zero_contour_placeholders() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let raw = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let base_face = ShapingFace::parse(Arc::new(raw.clone()), 0, &[]).unwrap();
        let gid_a = base_face.glyph_index('A').unwrap();
        let gid_b = base_face.glyph_index('B').unwrap();
        let gid_c = base_face.glyph_index('C').unwrap();
        let gid_o = base_face.glyph_index('O').unwrap();
        let gid_i = base_face.glyph_index('I').unwrap();
        assert!(base_face.colr_v0_layers(gid_a).is_none());
        assert!(!base_face.is_color_glyph(gid_a));

        let mut bases = vec![(gid_a.0, 0u16, 2u16), (gid_b.0, 2u16, 1u16)];
        bases.sort_by_key(|entry| entry.0);
        // COLR v0 header (14 bytes) + BaseGlyphRecords (6 * 2 = 12) + LayerRecords (4 * 3 = 12)
        let mut colr = Vec::new();
        colr.extend_from_slice(&0u16.to_be_bytes()); // version 0
        colr.extend_from_slice(&(bases.len() as u16).to_be_bytes());
        colr.extend_from_slice(&14u32.to_be_bytes()); // baseGlyphRecordsOffset
        colr.extend_from_slice(&26u32.to_be_bytes()); // layerRecordsOffset
        colr.extend_from_slice(&3u16.to_be_bytes()); // numLayerRecords
        for (gid, first_layer, num_layers) in bases {
            colr.extend_from_slice(&gid.to_be_bytes());
            colr.extend_from_slice(&first_layer.to_be_bytes());
            colr.extend_from_slice(&num_layers.to_be_bytes());
        }
        for (layer_gid, palette_idx) in [(gid_o.0, 0u16), (gid_i.0, 0xFFFFu16), (gid_b.0, 1u16)] {
            colr.extend_from_slice(&layer_gid.to_be_bytes());
            colr.extend_from_slice(&palette_idx.to_be_bytes());
        }

        // CPAL v0 header (12 bytes + 1 palette index u16 = 14 bytes) + 2 BGRA records (8 bytes)
        let mut cpal = Vec::new();
        cpal.extend_from_slice(&0u16.to_be_bytes()); // version 0
        cpal.extend_from_slice(&2u16.to_be_bytes()); // numPaletteEntries
        cpal.extend_from_slice(&1u16.to_be_bytes()); // numPalettes
        cpal.extend_from_slice(&2u16.to_be_bytes()); // numColorRecords
        cpal.extend_from_slice(&14u32.to_be_bytes()); // colorRecordsArrayOffset
        cpal.extend_from_slice(&0u16.to_be_bytes()); // colorRecordIndices[0]
        // Entry 0: BGRA (0x10, 0x80, 0xF0, 0xFF) -> RGBA (0xF0, 0x80, 0x10, 0xFF)
        cpal.extend_from_slice(&[0x10, 0x80, 0xF0, 0xFF]);
        // Entry 1: BGRA (0x20, 0x40, 0x60, 0x80) -> RGBA (0x60, 0x40, 0x20, 0x80)
        cpal.extend_from_slice(&[0x20, 0x40, 0x60, 0x80]);

        let patched = rebuild_sfnt_with_tables(
            &raw,
            &[(*b"COLR", colr), (*b"CPAL", cpal)],
            &[gid_b.0, gid_c.0],
        );
        let face = ShapingFace::parse(Arc::new(patched), 0, &[]).expect("valid COLR face");
        assert!(face.has_colr_cpal());
        assert!(face.has_color_or_non_outline_tables());

        let layers_a = face.colr_v0_layers(gid_a).expect("COLRv0 layers for A");
        assert_eq!(
            layers_a,
            vec![
                ColrV0Layer {
                    glyph_id: gid_o,
                    rgba: Some([0xF0, 0x80, 0x10, 0xFF]),
                },
                ColrV0Layer {
                    glyph_id: gid_i,
                    rgba: None,
                },
            ]
        );
        // Zero-contour layer fails closed instead of claiming valid COLRv0 ink.
        assert!(face.colr_v0_layers(gid_b).is_none());
        // Non-COLR zero-contour placeholder has no COLR entry and emits zero outline commands.
        assert!(face.colr_v0_layers(gid_c).is_none());
        struct Counter(usize);
        impl PathSink for Counter {
            fn move_to(&mut self, _: f32, _: f32) {
                self.0 += 1;
            }
            fn line_to(&mut self, _: f32, _: f32) {
                self.0 += 1;
            }
            fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {
                self.0 += 1;
            }
            fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {
                self.0 += 1;
            }
            fn close(&mut self) {
                self.0 += 1;
            }
        }
        let mut sink = Counter(0);
        let _ = face.outline_glyph(gid_c, &mut sink);
        assert_eq!(
            sink.0, 0,
            "0-contour placeholder glyf must emit zero outline commands"
        );
    }

    const TEST_ROCKET_PNG: [u8; 75] = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6,
        0, 0, 0, 169, 241, 158, 126, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 175, 160, 240,
        31, 25, 51, 144, 46, 0, 0, 196, 64, 35, 225, 82, 142, 101, 116, 0, 0, 0, 0, 73, 69, 78, 68,
        174, 66, 96, 130,
    ];

    fn sfnt_num_glyphs(font: &[u8]) -> u16 {
        let count = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
        for index in 0..count {
            let rec = 12 + index * 16;
            if &font[rec..rec + 4] == b"maxp" {
                let off = u32::from_be_bytes(font[rec + 8..rec + 12].try_into().unwrap()) as usize;
                return u16::from_be_bytes(font[off + 4..off + 6].try_into().unwrap());
            }
        }
        panic!("font lacks maxp");
    }

    fn build_cmap_format12_rocket(gid: u16) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&0u16.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&3u16.to_be_bytes());
        out.extend_from_slice(&10u16.to_be_bytes());
        out.extend_from_slice(&12u32.to_be_bytes());
        out.extend_from_slice(&12u16.to_be_bytes());
        out.extend_from_slice(&0u16.to_be_bytes());
        out.extend_from_slice(&28u32.to_be_bytes());
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(&1u32.to_be_bytes());
        out.extend_from_slice(&0x1F680u32.to_be_bytes());
        out.extend_from_slice(&0x1F680u32.to_be_bytes());
        out.extend_from_slice(&u32::from(gid).to_be_bytes());
        out
    }

    fn build_sbix(gid: u16, num_glyphs: u16, graphic_type: [u8; 4], png: &[u8]) -> Vec<u8> {
        let header_len = 4 + (usize::from(num_glyphs) + 1) * 4;
        let record_len = 8 + png.len();
        let end = header_len + record_len;
        let mut strike = Vec::new();
        strike.extend_from_slice(&16u16.to_be_bytes());
        strike.extend_from_slice(&72u16.to_be_bytes());
        for index in 0..=usize::from(num_glyphs) {
            let offset = if index <= usize::from(gid) {
                header_len as u32
            } else {
                end as u32
            };
            strike.extend_from_slice(&offset.to_be_bytes());
        }
        strike.extend_from_slice(&0i16.to_be_bytes());
        strike.extend_from_slice(&0i16.to_be_bytes());
        strike.extend_from_slice(&graphic_type);
        strike.extend_from_slice(png);
        let mut sbix = Vec::new();
        sbix.extend_from_slice(&1u16.to_be_bytes());
        sbix.extend_from_slice(&1u16.to_be_bytes());
        sbix.extend_from_slice(&1u32.to_be_bytes());
        sbix.extend_from_slice(&12u32.to_be_bytes());
        sbix.extend_from_slice(&strike);
        sbix
    }

    fn build_cbdt_cblc(gid: u16, png: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut cbdt = Vec::new();
        cbdt.extend_from_slice(&[4, 4, 0, 4, 5]);
        cbdt.extend_from_slice(&(png.len() as u32).to_be_bytes());
        cbdt.extend_from_slice(png);
        let mut cblc = Vec::new();
        cblc.extend_from_slice(&0x0003_0000u32.to_be_bytes());
        cblc.extend_from_slice(&1u32.to_be_bytes());
        cblc.extend_from_slice(&56u32.to_be_bytes());
        cblc.extend_from_slice(&24u32.to_be_bytes());
        cblc.extend_from_slice(&1u32.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
        cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&[16, 16, 32, 1]);
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&gid.to_be_bytes());
        cblc.extend_from_slice(&8u32.to_be_bytes());
        cblc.extend_from_slice(&1u16.to_be_bytes());
        cblc.extend_from_slice(&17u16.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&0u32.to_be_bytes());
        cblc.extend_from_slice(&(cbdt.len() as u32).to_be_bytes());
        (cbdt, cblc)
    }

    #[test]
    fn bitmap_only_emoji_face_covers_rocket_and_extracts_cbdt_raster_metrics() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let raw = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let base = ShapingFace::parse(Arc::new(raw.clone()), 0, &[]).unwrap();
        let target = base.glyph_index('A').unwrap();
        let (cbdt, cblc) = build_cbdt_cblc(target.0, &TEST_ROCKET_PNG);
        let patched = rebuild_sfnt_with_tables(
            &raw,
            &[
                (*b"cmap", build_cmap_format12_rocket(target.0)),
                (*b"CBDT", cbdt),
                (*b"CBLC", cblc),
            ],
            &[],
        );
        let face = ShapingFace::parse(Arc::new(patched), 0, &[]).expect("valid CBDT face");
        assert!(face.has_bitmap_or_svg_tables());
        assert!(face.has_color_or_non_outline_tables());
        assert!(!face.has_colr_cpal());
        let rocket = face.glyph_index('\u{1F680}').expect("rocket cmap entry");
        assert_eq!(rocket, target);
        assert!(face.has_raster_glyph(rocket));
        let raster = face.raster_glyph(rocket).expect("CBDT raster glyph");
        assert_eq!((raster.width, raster.height), (4, 4));
        assert_eq!((raster.ppem_x, raster.ppem_y), (16.0, 16.0));
        assert_eq!(raster.advance, Some(5.0));
        let unit = f32::from(face.units_per_em()) / 16.0;
        assert!((raster.x_min - 0.0).abs() < 1e-4);
        assert!((raster.x_max - 4.0 * unit).abs() < 1e-3);
        assert!((raster.y_min - 0.0).abs() < 1e-4);
        assert!((raster.y_max - 4.0 * unit).abs() < 1e-3);
        assert_eq!(raster.data, RasterGlyphData::Png(TEST_ROCKET_PNG.to_vec()));
        assert!(!face.has_raster_glyph(GlyphId16(0)));
        assert!(face.raster_glyph(GlyphId16(0)).is_none());
    }

    #[test]
    fn sbix_bitmap_face_extracts_png_and_rejects_unsupported_graphic_type() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let raw = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let base = ShapingFace::parse(Arc::new(raw.clone()), 0, &[]).unwrap();
        let target = base.glyph_index('A').unwrap();
        let num_glyphs = sfnt_num_glyphs(&raw);
        let sbix = build_sbix(target.0, num_glyphs, *b"png ", &TEST_ROCKET_PNG);
        let patched = rebuild_sfnt_with_tables(
            &raw,
            &[
                (*b"cmap", build_cmap_format12_rocket(target.0)),
                (*b"sbix", sbix),
            ],
            &[],
        );
        let face = ShapingFace::parse(Arc::new(patched), 0, &[]).expect("valid sbix face");
        let rocket = face.glyph_index('\u{1F680}').expect("rocket cmap entry");
        assert!(face.has_raster_glyph(rocket));
        let raster = face.raster_glyph(rocket).expect("sbix raster glyph");
        assert_eq!((raster.width, raster.height), (4, 4));
        assert_eq!(raster.data, RasterGlyphData::Png(TEST_ROCKET_PNG.to_vec()));
        assert!(raster.x_max > raster.x_min && raster.y_max > raster.y_min);

        let unsupported = build_sbix(target.0, num_glyphs, *b"jpg ", &TEST_ROCKET_PNG);
        let patched = rebuild_sfnt_with_tables(
            &raw,
            &[
                (*b"cmap", build_cmap_format12_rocket(target.0)),
                (*b"sbix", unsupported),
            ],
            &[],
        );
        let face = ShapingFace::parse(Arc::new(patched), 0, &[]).expect("sbix face");
        assert!(face.has_bitmap_or_svg_tables());
        assert!(!face.has_raster_glyph(rocket));
        assert!(face.raster_glyph(rocket).is_none());
    }

    #[test]
    fn svg_only_placeholder_is_not_admitted_as_raster() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let raw = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let base = ShapingFace::parse(Arc::new(raw.clone()), 0, &[]).unwrap();
        let target = base.glyph_index('A').unwrap();
        let patched = rebuild_sfnt_with_tables(
            &raw,
            &[
                (*b"cmap", build_cmap_format12_rocket(target.0)),
                (*b"SVG ", vec![0, 0]),
            ],
            &[target.0],
        );
        let face = ShapingFace::parse(Arc::new(patched), 0, &[]).expect("SVG placeholder face");
        assert!(face.has_bitmap_or_svg_tables());
        assert!(face.has_color_or_non_outline_tables());
        let rocket = face.glyph_index('\u{1F680}').expect("rocket cmap entry");
        assert!(!face.has_raster_glyph(rocket));
        assert!(face.raster_glyph(rocket).is_none());
        struct Probe(bool);
        impl PathSink for Probe {
            fn move_to(&mut self, _: f32, _: f32) {}
            fn line_to(&mut self, _: f32, _: f32) {
                self.0 = true;
            }
            fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {
                self.0 = true;
            }
            fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {
                self.0 = true;
            }
            fn close(&mut self) {}
        }
        let mut probe = Probe(false);
        let _ = face.outline_glyph(rocket, &mut probe);
        let empty_outline = !probe.0;
        assert!(
            empty_outline,
            "SVG-only placeholder glyf must have no outline ink to paint"
        );
    }
}
