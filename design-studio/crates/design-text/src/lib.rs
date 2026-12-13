//! Pure-Rust font model, OpenType/AAT shaping, and unhinted glyph outline
//! extraction powered by Google Fonts `skrifa` + `harfrust`.
//!
//! Replaces `rustybuzz` and self-referential `ouroboros` font face wrappers with
//! `'static`, zero-`unsafe`, reference-counted `Blob` font instances.

#![forbid(unsafe_code)]

use std::sync::Arc;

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
    untracked_shaper_font: Option<SkrifaFont>,
}

impl ShapingFace {
    /// Parse face `index` from `bytes` and apply `variations` when the face is variable.
    pub fn parse(bytes: Arc<Vec<u8>>, index: u32, variations: &[Variation]) -> Option<Self> {
        let font = parse_positioned_font(shared_blob(&bytes), index, variations)?;
        let has_auto_trak = font.tables().data_for_tag(Tag::new(b"trak")).is_some()
            && font.tables().data_for_tag(Tag::new(b"STAT")).is_some();
        let untracked_shaper_font = if has_auto_trak {
            strip_sfnt_trak_tag(&bytes, index).and_then(|patched| {
                parse_positioned_font(skrifa::font::Blob::from(patched), index, variations)
            })
        } else {
            None
        };
        Some(Self {
            bytes,
            index,
            font,
            untracked_shaper_font,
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
    pub fn skrifa_font(&self) -> &SkrifaFont {
        &self.font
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
        self.font
            .tables()
            .fvar()
            .is_ok_and(|fvar| fvar.axis_count() > 0)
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

    pub fn has_axis(&self, tag: [u8; 4]) -> bool {
        let target = Tag::new(&tag);
        self.font.axes().iter().any(|axis| axis.tag() == target)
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
            && os2.fs_selection().contains(SelectionFlags::USE_TYPO_METRICS)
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
            && os2.fs_selection().contains(SelectionFlags::USE_TYPO_METRICS)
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
            && os2.fs_selection().contains(SelectionFlags::USE_TYPO_METRICS)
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
            harfrust::font::attribute::Style::Italic
                | harfrust::font::attribute::Style::Oblique(_)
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
        let advance = self.font.glyph_metrics().h_advance(GlyphId::from(glyph_id.0));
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
        let scaler = ScalerFont::force_unhinted(self.font.clone(), None);
        let outline = scaler.outline(GlyphId::from(glyph_id.0))?;
        let mut adapter = ExplicitCloseSink {
            inner: sink,
            start: None,
            cur: None,
        };
        outline.draw(DrawMemory::Scratch, &mut adapter).ok().map(|_| ())
    }

    /// Zero-copy raw SFNT table bytes from the original untouched font buffer.
    pub fn raw_table(&self, tag: [u8; 4]) -> Option<&[u8]> {
        let font_ref = skrifa::raw::FontRef::from_index(&self.bytes, self.index).ok()?;
        let data = skrifa::raw::TableProvider::data_for_tag(&font_ref, Tag::new(&tag))?;
        Some(data.as_bytes())
    }

    /// True if the face exposes any bitmap or SVG glyph table (`sbix`, `CBDT`, `EBDT`, `bdat`, `SVG `).
    pub fn has_bitmap_or_svg_tables(&self) -> bool {
        let tables = self.font.tables();
        tables.data_for_tag(Tag::new(b"sbix")).is_some()
            || tables.data_for_tag(Tag::new(b"CBDT")).is_some()
            || tables.data_for_tag(Tag::new(b"EBDT")).is_some()
            || tables.data_for_tag(Tag::new(b"bdat")).is_some()
            || tables.data_for_tag(Tag::new(b"SVG ")).is_some()
    }

    /// True if `COLR`+`CPAL` defines a layered/paint color glyph for `glyph_id`.
    pub fn is_color_glyph(&self, glyph_id: GlyphId16) -> bool {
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
        harfrust::shape(&shaper_font, buffer, opts).map_err(|e| format!("HarfRust shape failed: {e:?}"))
    }

    /// Shape `buffer` directly without an external plan cache.
    pub fn shape_direct(
        &self,
        features: &[Feature],
        buffer: &mut UnicodeBuffer,
    ) -> Result<(), String> {
        let shaper_font = ShaperFont::new(self.shaper_target_font());
        let opts = ShapeOptions::new().features(features);
        harfrust::shape(&shaper_font, buffer, opts).map_err(|e| format!("HarfRust shape failed: {e:?}"))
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
}
