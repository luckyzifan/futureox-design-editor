//! Fast text cache keys, zero-allocation borrowed cache lookup wrappers,
//! per-font PDF outline capability caching, and single-pass wrapped-line
//! glyph slicing using HarfRust's `unsafe_to_break` certificate.

use super::{FontFaceKey, Glyph, ShapePlanKey, ShapedRunKey};
use serde::Serialize;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::ops::Range;
use std::sync::{OnceLock, RwLock};

// ── 1. Canonical collision-free binary key serializer ──────────────────────

#[derive(Debug)]
pub(super) struct BinaryKeyError;

impl std::fmt::Display for BinaryKeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("binary cache key serialization failed")
    }
}

impl std::error::Error for BinaryKeyError {}

impl serde::ser::Error for BinaryKeyError {
    fn custom<T: std::fmt::Display>(_msg: T) -> Self {
        BinaryKeyError
    }
}

struct BinaryKeySerializer<'a> {
    out: &'a mut Vec<u8>,
}

impl<'a> BinaryKeySerializer<'a> {
    #[inline]
    fn push_tag(&mut self, tag: u8) {
        self.out.push(tag);
    }
    #[inline]
    fn push_len(&mut self, len: usize) {
        let len = u32::try_from(len).unwrap_or(u32::MAX);
        self.out.extend_from_slice(&len.to_le_bytes());
    }
}

/// Serialize any `Serialize` value into a canonical, length-prefixed,
/// bit-exact binary key (preserving IEEE-754 float bits including `-0.0` vs
/// `+0.0`, with zero JSON quoting, escaping, or decimal float formatting).
#[inline]
pub(super) fn encode_binary_key<T: Serialize + ?Sized>(
    value: &T,
    out: &mut Vec<u8>,
) -> Result<(), BinaryKeyError> {
    out.clear();
    value.serialize(&mut BinaryKeySerializer { out })
}

impl<'a> serde::Serializer for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    #[inline]
    fn serialize_bool(self, v: bool) -> Result<(), BinaryKeyError> {
        self.out.push(if v { 0x02 } else { 0x01 });
        Ok(())
    }
    #[inline]
    fn serialize_i8(self, v: i8) -> Result<(), BinaryKeyError> {
        self.push_tag(0x03);
        self.out.push(v as u8);
        Ok(())
    }
    #[inline]
    fn serialize_i16(self, v: i16) -> Result<(), BinaryKeyError> {
        self.push_tag(0x04);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_i32(self, v: i32) -> Result<(), BinaryKeyError> {
        self.push_tag(0x05);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_i64(self, v: i64) -> Result<(), BinaryKeyError> {
        self.push_tag(0x06);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_u8(self, v: u8) -> Result<(), BinaryKeyError> {
        self.push_tag(0x07);
        self.out.push(v);
        Ok(())
    }
    #[inline]
    fn serialize_u16(self, v: u16) -> Result<(), BinaryKeyError> {
        self.push_tag(0x08);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_u32(self, v: u32) -> Result<(), BinaryKeyError> {
        self.push_tag(0x09);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_u64(self, v: u64) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0a);
        self.out.extend_from_slice(&v.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_f32(self, v: f32) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0b);
        self.out.extend_from_slice(&v.to_bits().to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_f64(self, v: f64) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0c);
        self.out.extend_from_slice(&v.to_bits().to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_char(self, v: char) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0d);
        self.out.extend_from_slice(&(v as u32).to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_str(self, v: &str) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0e);
        self.push_len(v.len());
        self.out.extend_from_slice(v.as_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_bytes(self, v: &[u8]) -> Result<(), BinaryKeyError> {
        self.push_tag(0x0f);
        self.push_len(v.len());
        self.out.extend_from_slice(v);
        Ok(())
    }
    #[inline]
    fn serialize_none(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0x10);
        Ok(())
    }
    #[inline]
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), BinaryKeyError> {
        self.push_tag(0x11);
        value.serialize(self)
    }
    #[inline]
    fn serialize_unit(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0x12);
        Ok(())
    }
    #[inline]
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), BinaryKeyError> {
        self.push_tag(0x13);
        Ok(())
    }
    #[inline]
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        variant_index: u32,
        _variant: &'static str,
    ) -> Result<(), BinaryKeyError> {
        self.push_tag(0x14);
        self.out.extend_from_slice(&variant_index.to_le_bytes());
        Ok(())
    }
    #[inline]
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), BinaryKeyError> {
        self.push_tag(0x15);
        value.serialize(self)
    }
    #[inline]
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        variant_index: u32,
        _variant: &'static str,
        value: &T,
    ) -> Result<(), BinaryKeyError> {
        self.push_tag(0x16);
        self.out.extend_from_slice(&variant_index.to_le_bytes());
        value.serialize(self)
    }
    #[inline]
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x17);
        Ok(self)
    }
    #[inline]
    fn serialize_tuple(self, _len: usize) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x18);
        Ok(self)
    }
    #[inline]
    fn serialize_tuple_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x19);
        Ok(self)
    }
    #[inline]
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x1a);
        self.out.extend_from_slice(&variant_index.to_le_bytes());
        Ok(self)
    }
    #[inline]
    fn serialize_map(self, _len: Option<usize>) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x1b);
        Ok(self)
    }
    #[inline]
    fn serialize_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x1c);
        Ok(self)
    }
    #[inline]
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self, BinaryKeyError> {
        self.push_tag(0x1d);
        self.out.extend_from_slice(&variant_index.to_le_bytes());
        Ok(self)
    }
}

impl<'a> serde::ser::SerializeSeq for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xfe);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeTuple for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xfd);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeTupleStruct for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xfc);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeTupleVariant for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xfb);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeMap for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), BinaryKeyError> {
        key.serialize(&mut **self)
    }
    #[inline]
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xfa);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeStruct for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xf9);
        Ok(())
    }
}

impl<'a> serde::ser::SerializeStructVariant for &mut BinaryKeySerializer<'a> {
    type Ok = ();
    type Error = BinaryKeyError;
    #[inline]
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), BinaryKeyError> {
        value.serialize(&mut **self)
    }
    #[inline]
    fn end(self) -> Result<(), BinaryKeyError> {
        self.push_tag(0xf8);
        Ok(())
    }
}

// ── 2. Zero-allocation borrowed lookup keys for ReadCache::get_with ────────

pub(super) struct FontFaceKeyRef<'a> {
    pub font: [u8; 32],
    pub index: u32,
    pub weight: u32,
    pub axes: &'a [futureox_design_text::Variation],
}

impl Hash for FontFaceKeyRef<'_> {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.font.hash(state);
        self.index.hash(state);
        self.weight.hash(state);
        // Must match `<Vec<([u8; 4], u32)> as Hash>` exactly: slice length + elements.
        self.axes.len().hash(state);
        for v in self.axes {
            (v.tag.to_be_bytes(), v.value.to_bits()).hash(state);
        }
    }
}

impl FontFaceKeyRef<'_> {
    #[inline]
    pub(super) fn eq_owned(&self, owned: &FontFaceKey) -> bool {
        self.font == owned.font
            && self.index == owned.index
            && self.weight == owned.weight
            && self.axes.len() == owned.axes.len()
            && self.axes.iter().zip(&owned.axes).all(|(a, (tag, bits))| {
                a.tag.to_be_bytes() == *tag && a.value.to_bits() == *bits
            })
    }

    pub(super) fn to_owned(&self) -> FontFaceKey {
        FontFaceKey {
            font: self.font,
            index: self.index,
            weight: self.weight,
            axes: self
                .axes
                .iter()
                .map(|v| (v.tag.to_be_bytes(), v.value.to_bits()))
                .collect(),
        }
    }
}

pub(super) struct ShapedRunKeyRef<'a> {
    pub face: &'a FontFaceKey,
    pub text: &'a str,
    pub features: &'a [futureox_design_text::Feature],
    pub direction: u8,
    pub script: Option<futureox_design_text::Script>,
    pub language: Option<&'a futureox_design_text::Language>,
    pub flags: u32,
    pub cluster_level: u8,
}

impl Hash for ShapedRunKeyRef<'_> {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.face.hash(state);
        self.text.hash(state);
        self.features.len().hash(state);
        for f in self.features {
            (f.tag.to_be_bytes(), f.value, f.start, f.end).hash(state);
        }
        self.direction.hash(state);
        self.script.hash(state);
        self.language.hash(state);
        self.flags.hash(state);
        self.cluster_level.hash(state);
    }
}

impl ShapedRunKeyRef<'_> {
    #[inline]
    pub(super) fn eq_owned(&self, owned: &ShapedRunKey) -> bool {
        self.direction == owned.direction
            && self.flags == owned.flags
            && self.cluster_level == owned.cluster_level
            && self.script == owned.script
            && self.text == owned.text
            && self.language == owned.language.as_ref()
            && self.features.len() == owned.features.len()
            && self.face == &owned.face
            && self
                .features
                .iter()
                .zip(&owned.features)
                .all(|(f, (tag, val, start, end))| {
                    f.tag.to_be_bytes() == *tag
                        && f.value == *val
                        && f.start == *start
                        && f.end == *end
                })
    }

    pub(super) fn to_owned(&self) -> ShapedRunKey {
        ShapedRunKey {
            face: self.face.clone(),
            text: self.text.to_owned(),
            features: self
                .features
                .iter()
                .map(|f| (f.tag.to_be_bytes(), f.value, f.start, f.end))
                .collect(),
            direction: self.direction,
            script: self.script,
            language: self.language.cloned(),
            flags: self.flags,
            cluster_level: self.cluster_level,
        }
    }
}

pub(super) struct ShapePlanKeyRef<'a> {
    pub face: &'a FontFaceKey,
    pub features: &'a [futureox_design_text::Feature],
    pub direction: futureox_design_text::Direction,
    pub script: Option<futureox_design_text::Script>,
    pub language: Option<&'a futureox_design_text::Language>,
}

impl Hash for ShapePlanKeyRef<'_> {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.face.hash(state);
        self.features.len().hash(state);
        for f in self.features {
            (f.tag.to_be_bytes(), f.value, f.start, f.end).hash(state);
        }
        self.direction.hash(state);
        self.script.hash(state);
        self.language.hash(state);
    }
}

impl ShapePlanKeyRef<'_> {
    #[inline]
    pub(super) fn eq_owned(&self, owned: &ShapePlanKey) -> bool {
        self.direction == owned.direction
            && self.script == owned.script
            && self.language == owned.language.as_ref()
            && self.features.len() == owned.features.len()
            && self.face == &owned.face
            && self
                .features
                .iter()
                .zip(&owned.features)
                .all(|(f, (tag, val, start, end))| {
                    f.tag.to_be_bytes() == *tag
                        && f.value == *val
                        && f.start == *start
                        && f.end == *end
                })
    }

    pub(super) fn to_owned(&self) -> ShapePlanKey {
        ShapePlanKey {
            face: self.face.clone(),
            features: self
                .features
                .iter()
                .map(|f| (f.tag.to_be_bytes(), f.value, f.start, f.end))
                .collect(),
            direction: self.direction,
            script: self.script,
            language: self.language.cloned(),
        }
    }
}

// ── 3. Per-font cached PDF outline capability flags ────────────────────────

#[derive(Clone, Copy)]
struct PdfFaceMeta {
    force_outline: bool,
    has_colr: bool,
    wght_default: Option<f32>,
    face_weight: f32,
}

const MAX_PDF_FACE_META: usize = 256;

fn cached_pdf_face_meta(digest: [u8; 32], bytes: &[u8]) -> PdfFaceMeta {
    static CACHE: OnceLock<RwLock<HashMap<[u8; 32], PdfFaceMeta>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| RwLock::new(HashMap::new()));
    if let Ok(guard) = cache.read()
        && let Some(&meta) = guard.get(&digest)
    {
        return meta;
    }
    let meta = match ttf_parser::Face::parse(bytes, 0) {
        Ok(face) => {
            let tables = face.tables();
            let force_outline = tables.cff2.is_some()
                || tables.sbix.is_some()
                || tables.cbdt.is_some()
                || tables.ebdt.is_some();
            let has_colr = tables.colr.is_some();
            let wght_default = face
                .variation_axes()
                .into_iter()
                .find(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"))
                .map(|axis| axis.def_value);
            let face_weight = f32::from(face.weight().to_number());
            PdfFaceMeta {
                force_outline,
                has_colr,
                wght_default,
                face_weight,
            }
        }
        Err(_) => PdfFaceMeta {
            force_outline: true,
            has_colr: false,
            wght_default: None,
            face_weight: 400.0,
        },
    };
    if let Ok(mut guard) = cache.write() {
        if guard.len() >= MAX_PDF_FACE_META {
            guard.clear();
        }
        guard.insert(digest, meta);
    }
    meta
}

pub(super) fn glyph_needs_outline_for_pdf(
    fonts: &super::Fonts,
    glyph: &Glyph,
    bytes: &[u8],
    digest: [u8; 32],
    face_index: u32,
) -> bool {
    if bytes.starts_with(b"ttcf") || face_index != 0 || !glyph.vars.is_empty() {
        return true;
    }
    let meta = cached_pdf_face_meta(digest, bytes);
    if meta.force_outline {
        return true;
    }
    if meta.has_colr
        && ttf_parser::Face::parse(bytes, 0)
            .is_ok_and(|face| face.is_color_glyph(ttf_parser::GlyphId(glyph.id)))
    {
        return true;
    }
    if let Some(def_value) = meta.wght_default {
        let default_weight = if glyph.font_id == "default" {
            400.0
        } else {
            def_value
        };
        return (glyph.weight - default_weight).abs() > 0.5;
    }
    fonts.synthetic_bold_delta(false, meta.face_weight, glyph.weight, glyph.size) > 0.0
}

// ── 4. Single-pass wrapped-line glyph slicing using HarfRust unsafe_to_break

/// Slice pre-shaped paragraph glyphs for a wrapped LTR line when HarfRust's
/// `UNSAFE_TO_BREAK` flags certify that splitting at `range.start` and
/// `range.end` produces bit-identical glyph IDs, positions, and advances.
pub(super) fn try_slice_wrapped_line(
    initial: &[Glyph],
    text: &str,
    paragraph: &Range<usize>,
    range: &Range<usize>,
    is_rtl: bool,
    vertical: bool,
    quartz_advances: bool,
) -> Option<Vec<Glyph>> {
    if is_rtl || vertical || quartz_advances || !text[paragraph.clone()].is_ascii() {
        return None;
    }
    if initial.is_empty() || range.is_empty() {
        return None;
    }
    // Verify glyphs are strictly non-decreasing in logical byte offset (pure LTR).
    if initial.windows(2).any(|w| w[0].byte > w[1].byte) {
        return None;
    }
    let start_idx = initial.partition_point(|g| g.byte < range.start);
    let end_idx = initial.partition_point(|g| g.byte < range.end);
    if start_idx >= end_idx {
        return None;
    }
    // At the start of a wrapped sub-line, both the last glyph before the break
    // and the first glyph of the new line must be certified safe-to-break.
    if range.start > paragraph.start {
        if start_idx == 0 {
            return None;
        }
        if initial[start_idx].byte != range.start {
            return None;
        }
        if initial[start_idx].unsafe_to_break || initial[start_idx - 1].unsafe_to_break {
            return None;
        }
    }
    // At the end of a wrapped sub-line, the last glyph on this line and the
    // first glyph on the following line must both be certified safe-to-break.
    if range.end < paragraph.end && end_idx < initial.len() {
        if initial[end_idx].byte != range.end {
            return None;
        }
        if initial[end_idx].unsafe_to_break || initial[end_idx - 1].unsafe_to_break {
            return None;
        }
    }
    Some(initial[start_idx..end_idx].to_vec())
}

#[cfg(test)]
mod tests {
    use super::{
        FontFaceKeyRef, ShapePlanKeyRef, ShapedRunKeyRef, encode_binary_key,
    };
    use crate::font::{FontFaceKey, Fonts, ShapePlanKey, ShapedRunKey, TextStyle};
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    fn hash_of<T: Hash>(value: &T) -> u64 {
        let mut h = DefaultHasher::new();
        value.hash(&mut h);
        h.finish()
    }

    #[test]
    fn binary_key_encoder_distinguishes_signed_zero_and_beats_json_serialization() {
        let mut k_pos = Vec::new();
        let mut k_neg = Vec::new();
        encode_binary_key(&("hello", 0.0_f64), &mut k_pos).unwrap();
        encode_binary_key(&("hello", -0.0_f64), &mut k_neg).unwrap();
        assert_ne!(k_pos, k_neg, "binary key must preserve signed-zero bit identity");

        let style = TextStyle::default();
        let payload = ("The quick brown fox jumps over the lazy dog", 16.0_f64.to_bits(), Some(320.0_f64.to_bits()), &style);
        let mut bin_buf = Vec::new();
        let mut json_buf = Vec::new();
        let t_json = std::time::Instant::now();
        for _ in 0..5000 {
            json_buf.clear();
            serde_json::to_writer(&mut json_buf, &payload).unwrap();
        }
        let json_ms = t_json.elapsed().as_secs_f64() * 1000.0;
        let t_bin = std::time::Instant::now();
        for _ in 0..5000 {
            encode_binary_key(&payload, &mut bin_buf).unwrap();
        }
        let bin_ms = t_bin.elapsed().as_secs_f64() * 1000.0;
        assert!(bin_buf.len() < json_buf.len(), "binary key must be more compact than JSON");
        eprintln!(
            "BENCH_TEXT_CACHE_KEY_5000 json_ms={json_ms:.3} bin_ms={bin_ms:.3} speedup={:.2}x json_bytes={} bin_bytes={}",
            json_ms / bin_ms.max(0.001),
            json_buf.len(),
            bin_buf.len()
        );
    }

    #[test]
    fn borrowed_font_cache_keys_hash_identically_to_owned_keys() {
        let vars = [
            futureox_design_text::Variation {
                tag: futureox_design_text::Tag::new(b"opsz"),
                value: 16.0,
            },
            futureox_design_text::Variation {
                tag: futureox_design_text::Tag::new(b"wdth"),
                value: 100.0,
            },
        ];
        let face_ref = FontFaceKeyRef {
            font: [7u8; 32],
            index: 1,
            weight: 600.0_f32.to_bits(),
            axes: &vars,
        };
        let face_owned: FontFaceKey = face_ref.to_owned();
        assert_eq!(hash_of(&face_ref), hash_of(&face_owned));
        assert!(face_ref.eq_owned(&face_owned));

        let features = [
            std::str::FromStr::from_str("liga").unwrap(),
            std::str::FromStr::from_str("kern").unwrap(),
        ];
        let run_ref = ShapedRunKeyRef {
            face: &face_owned,
            text: "Hello Typography",
            features: &features,
            direction: 4,
            script: Some(futureox_design_text::Script::LATIN),
            language: None,
            flags: 3,
            cluster_level: 0,
        };
        let run_owned: ShapedRunKey = run_ref.to_owned();
        assert_eq!(hash_of(&run_ref), hash_of(&run_owned));
        assert!(run_ref.eq_owned(&run_owned));

        let plan_ref = ShapePlanKeyRef {
            face: &face_owned,
            features: &features,
            direction: futureox_design_text::Direction::LeftToRight,
            script: Some(futureox_design_text::Script::LATIN),
            language: None,
        };
        let plan_owned: ShapePlanKey = plan_ref.to_owned();
        assert_eq!(hash_of(&plan_ref), hash_of(&plan_owned));
        assert!(plan_ref.eq_owned(&plan_owned));
    }

    #[test]
    fn wrapped_ltr_paragraph_layout_preserves_exact_metrics_and_cached_pdf_outline_flags() {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        let text = "Typography layout performance requires exact glyph advances and zero drift across wrapped paragraphs in design tools.";
        let style = TextStyle {
            wrap: true,
            ..TextStyle::default()
        };
        let layout = fonts
            .layout_shared(
                text,
                16.0,
                &style,
                &[],
                Some(220.0),
                crate::font::OutlineOutput::None,
                None,
                false,
                None,
                false,
                None,
            )
            .unwrap();
        assert!(layout.lines.len() >= 3, "expected wrapped multi-line layout");
        assert!(!layout.glyphs.is_empty());
        // Verify single-pass safe-to-break slicing matches fresh re-shaping bit-for-bit.
        let utf16: Vec<usize> = (0..=text.len()).collect();
        let full = fonts
            .shape(text, 0, 16.0, &style, &[], &utf16, false, None)
            .unwrap();
        let paragraph = 0..text.len();
        let mut sliced_lines = 0usize;
        for line in &layout.lines {
            let range = line.start..line.end;
            let line_slice = &text[range.clone()];
            if let Some(sliced) =
                super::try_slice_wrapped_line(&full, text, &paragraph, &range, false, false, false)
            {
                let reshaped = fonts
                    .shape(line_slice, line.start, 16.0, &style, &[], &utf16, false, None)
                    .unwrap();
                assert_eq!(sliced.len(), reshaped.len(), "glyph count mismatch on line {line_slice:?}");
                for (a, b) in sliced.iter().zip(&reshaped) {
                    assert_eq!(a.id, b.id);
                    assert_eq!(a.font_id, b.font_id);
                    assert_eq!(a.byte, b.byte);
                    assert_eq!(a.cluster, b.cluster);
                    assert_eq!(a.cluster_end, b.cluster_end);
                    assert_eq!(a.advance.to_bits(), b.advance.to_bits());
                    assert_eq!(a.wrap_advance.to_bits(), b.wrap_advance.to_bits());
                    assert_eq!(a.x.to_bits(), b.x.to_bits());
                    assert_eq!(a.y.to_bits(), b.y.to_bits());
                }
                sliced_lines += 1;
            }
        }
        assert!(sliced_lines >= 2, "expected single-pass line slicing to activate on ASCII LTR lines");
        for g in &layout.glyphs {
            // Confirm cached PDF outline capability never panics and is deterministic.
            let a = fonts.glyph_needs_outline_for_pdf(g);
            let b = fonts.glyph_needs_outline_for_pdf(g);
            assert_eq!(a, b);
        }
    }
}
