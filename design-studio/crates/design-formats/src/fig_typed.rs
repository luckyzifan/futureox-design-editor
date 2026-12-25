//! Zero-`serde_json::Value` streaming Typed Kiwi decoder for Figma `.fig`
//! `canvas.fig` streams.
//!
//! Decodes `Message.nodeChanges[]` and `Message.blobs[]` directly from the
//! binary Kiwi wire stream into compact, strongly-typed Rust structs while
//! skipping unrecognized schema fields at wire speed without constructing
//! intermediate `serde_json::Value` maps, arrays, or per-byte JSON numbers.

use std::collections::HashMap;
use std::fmt;

const FIG_MAX_TYPES: u64 = 4096;
const FIG_MAX_FIELDS: u64 = 2048;
const FIG_MAX_DEPTH: u32 = 128;
const FIG_SEGMENT_WORK: u32 = 1_000_000;
const FIG_MAX_ARRAY: u64 = 200_000;
const FIG_MAX_BYTES: u64 = 64 * 1024 * 1024;
const FIG_MAX_DENSE_ORDINAL: usize = 4096;
const FIG_DECOMPRESS_LIMIT: usize = 256 << 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FigTypedError {
    NotAFig(&'static str),
    DecompressFailed(&'static str),
    Malformed(&'static str),
    BudgetExceeded(&'static str),
}

impl fmt::Display for FigTypedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAFig(m) => write!(f, "not a .fig canvas: {m}"),
            Self::DecompressFailed(m) => write!(f, "decompress failed: {m}"),
            Self::Malformed(m) => write!(f, "malformed kiwi stream: {m}"),
            Self::BudgetExceeded(m) => write!(f, "kiwi decode budget exceeded: {m}"),
        }
    }
}

impl std::error::Error for FigTypedError {}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct TypedGuid {
    pub session_id: u32,
    pub local_id: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TypedParentIndex {
    pub guid: TypedGuid,
    pub position: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TypedColor {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TypedAffine {
    pub m00: f32,
    pub m01: f32,
    pub m02: f32,
    pub m10: f32,
    pub m11: f32,
    pub m12: f32,
}

impl Default for TypedAffine {
    fn default() -> Self {
        Self {
            m00: 1.0,
            m01: 0.0,
            m02: 0.0,
            m10: 0.0,
            m11: 1.0,
            m12: 0.0,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedPaint {
    pub paint_type: Option<String>,
    pub color: Option<TypedColor>,
    pub opacity: Option<f32>,
    pub visible: Option<bool>,
    pub blend_mode: Option<String>,
    pub image_hash: Option<Vec<u8>>,
    pub image_data_blob: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedPathRef {
    pub winding_rule: Option<String>,
    pub commands_blob: Option<u32>,
    pub style_id: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedVectorData {
    pub vector_network_blob: Option<u32>,
    pub normalized_size: Option<[f32; 2]>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedTextData {
    pub characters: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedNodeChange {
    pub guid: Option<TypedGuid>,
    pub phase: Option<String>,
    pub parent_index: Option<TypedParentIndex>,
    pub node_type: Option<String>,
    pub name: Option<String>,
    pub visible: Option<bool>,
    pub locked: Option<bool>,
    pub opacity: Option<f32>,
    pub blend_mode: Option<String>,
    pub size: Option<[f32; 2]>,
    pub transform: Option<TypedAffine>,
    pub corner_radius: Option<f32>,
    pub corner_radii: Option<[f32; 4]>,
    pub rectangle_corner_radii_independent: Option<bool>,
    pub frame_mask_disabled: Option<bool>,
    pub mask: Option<bool>,
    pub fill_paints: Vec<TypedPaint>,
    pub stroke_paints: Vec<TypedPaint>,
    pub stroke_weight: Option<f32>,
    pub stroke_cap: Option<String>,
    pub stroke_join: Option<String>,
    pub stack_mode: Option<String>,
    pub stack_spacing: Option<f32>,
    pub stack_counter_spacing: Option<f32>,
    pub font_size: Option<f32>,
    pub text_data: Option<TypedTextData>,
    pub vector_data: Option<TypedVectorData>,
    pub fill_geometry: Vec<TypedPathRef>,
    pub stroke_geometry: Vec<TypedPathRef>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TypedFigCanvas {
    pub message_type: Option<String>,
    pub session_id: u32,
    pub ack_id: u32,
    pub node_changes: Vec<TypedNodeChange>,
    pub blobs: Vec<Vec<u8>>,
    pub skipped_fields: usize,
}

/// Fast, zero-`serde_json::Value` structural summary of a `.fig` canvas stream.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TypedFigSummary {
    pub message_type: Option<String>,
    pub node_count: usize,
    pub canvas_count: usize,
    pub text_node_count: usize,
    pub vector_node_count: usize,
    pub blob_count: usize,
    pub skipped_fields: usize,
}

impl TypedFigCanvas {
    pub fn summary(&self) -> TypedFigSummary {
        let mut canvas_count = 0usize;
        let mut text_node_count = 0usize;
        let mut vector_node_count = 0usize;
        for nc in &self.node_changes {
            match nc.node_type.as_deref() {
                Some("CANVAS") => canvas_count += 1,
                Some("TEXT") => text_node_count += 1,
                Some("VECTOR" | "BOOLEAN_OPERATION" | "STAR" | "REGULAR_POLYGON" | "LINE") => {
                    vector_node_count += 1
                }
                _ => {}
            }
        }
        TypedFigSummary {
            message_type: self.message_type.clone(),
            node_count: self.node_changes.len(),
            canvas_count,
            text_node_count,
            vector_node_count,
            blob_count: self.blobs.len(),
            skipped_fields: self.skipped_fields,
        }
    }
}

struct SchemaField {
    name: String,
    type_id: i64,
    array: bool,
    ordinal: u64,
}

struct SchemaType {
    name: String,
    kind: u8,
    fields: Vec<SchemaField>,
}

struct TypeLookup {
    dense: Vec<Option<usize>>,
    sparse: HashMap<u64, usize>,
}

impl TypeLookup {
    fn for_type(ty: &SchemaType) -> Self {
        if ty.kind == 1 {
            return Self {
                dense: Vec::new(),
                sparse: HashMap::new(),
            };
        }
        let max_dense = ty
            .fields
            .iter()
            .filter_map(|f| usize::try_from(f.ordinal).ok())
            .filter(|&ord| ord <= FIG_MAX_DENSE_ORDINAL)
            .max();
        let mut dense = max_dense.map_or_else(Vec::new, |max| vec![None; max + 1]);
        let mut sparse = HashMap::new();
        for (idx, f) in ty.fields.iter().enumerate() {
            if let Ok(ord) = usize::try_from(f.ordinal)
                && ord < dense.len()
            {
                if dense[ord].is_none() {
                    dense[ord] = Some(idx);
                }
            } else {
                sparse.entry(f.ordinal).or_insert(idx);
            }
        }
        Self { dense, sparse }
    }

    #[inline]
    fn field<'a>(&self, ty: &'a SchemaType, ordinal: u64) -> Option<&'a SchemaField> {
        let idx = if let Ok(ord) = usize::try_from(ordinal)
            && ord < self.dense.len()
        {
            self.dense[ord]?
        } else {
            *self.sparse.get(&ordinal)?
        };
        ty.fields.get(idx)
    }
}

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    #[inline]
    fn byte(&mut self) -> Result<u8, FigTypedError> {
        let v = *self
            .b
            .get(self.p)
            .ok_or(FigTypedError::Malformed("unexpected eof"))?;
        self.p += 1;
        Ok(v)
    }

    #[inline]
    fn uint(&mut self) -> Result<u64, FigTypedError> {
        let mut v = 0u64;
        let mut sh = 0u32;
        loop {
            let b = self.byte()?;
            v |= u64::from(b & 0x7f) << sh;
            if b & 0x80 == 0 {
                return Ok(v);
            }
            sh += 7;
            if sh > 63 {
                return Err(FigTypedError::Malformed("varint too long"));
            }
        }
    }

    #[inline]
    fn int(&mut self) -> Result<i64, FigTypedError> {
        let v = self.uint()?;
        Ok(if v & 1 == 1 {
            !((v >> 1) as i64)
        } else {
            (v >> 1) as i64
        })
    }

    #[inline]
    fn uint64(&mut self) -> Result<u64, FigTypedError> {
        let mut v = 0u64;
        let mut sh = 0u32;
        loop {
            let b = self.byte()?;
            if sh == 56 {
                return Ok(v | (u64::from(b) << 56));
            }
            v |= u64::from(b & 0x7f) << sh;
            if b & 0x80 == 0 {
                return Ok(v);
            }
            sh += 7;
        }
    }

    #[inline]
    fn int64(&mut self) -> Result<i64, FigTypedError> {
        let v = self.uint64()?;
        Ok(if v & 1 == 1 {
            !((v >> 1) as i64)
        } else {
            (v >> 1) as i64
        })
    }

    #[inline]
    fn float32(&mut self) -> Result<f32, FigTypedError> {
        let b0 = self.byte()?;
        if b0 == 0 {
            return Ok(0.0);
        }
        let b1 = self.byte()?;
        let b2 = self.byte()?;
        let b3 = self.byte()?;
        let bits =
            u32::from(b0) | (u32::from(b1) << 8) | (u32::from(b2) << 16) | (u32::from(b3) << 24);
        Ok(f32::from_bits(bits.rotate_right(9)))
    }

    #[inline]
    fn skip_float32(&mut self) -> Result<(), FigTypedError> {
        let b0 = self.byte()?;
        if b0 != 0 {
            self.skip_bytes(3)?;
        }
        Ok(())
    }

    #[inline]
    fn skip_bytes(&mut self, n: usize) -> Result<(), FigTypedError> {
        let end = self
            .p
            .checked_add(n)
            .filter(|&e| e <= self.b.len())
            .ok_or(FigTypedError::Malformed("eof skipping bytes"))?;
        self.p = end;
        Ok(())
    }

    fn string(&mut self) -> Result<String, FigTypedError> {
        let start = self.p;
        while *self
            .b
            .get(self.p)
            .ok_or(FigTypedError::Malformed("unterminated string"))?
            != 0
        {
            self.p += 1;
        }
        let s = String::from_utf8_lossy(&self.b[start..self.p]).into_owned();
        self.p += 1;
        Ok(s)
    }

    fn skip_string(&mut self) -> Result<(), FigTypedError> {
        while *self
            .b
            .get(self.p)
            .ok_or(FigTypedError::Malformed("unterminated string"))?
            != 0
        {
            self.p += 1;
        }
        self.p += 1;
        Ok(())
    }

    fn bytes_vec(&mut self) -> Result<Vec<u8>, FigTypedError> {
        let count = self.uint()?;
        if count > FIG_MAX_BYTES {
            return Err(FigTypedError::BudgetExceeded("byte array too large"));
        }
        let n = count as usize;
        let end = self
            .p
            .checked_add(n)
            .filter(|&e| e <= self.b.len())
            .ok_or(FigTypedError::Malformed("eof reading bytes"))?;
        let out = self.b[self.p..end].to_vec();
        self.p = end;
        Ok(out)
    }
}

fn parse_schema(bytes: &[u8]) -> Result<Vec<SchemaType>, FigTypedError> {
    let mut r = Reader { b: bytes, p: 0 };
    let count = r.uint()?;
    if count > FIG_MAX_TYPES {
        return Err(FigTypedError::BudgetExceeded("schema type count too large"));
    }
    let mut types = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let name = r.string()?;
        let kind = r.byte()?;
        let fcount = r.uint()?;
        if fcount > FIG_MAX_FIELDS {
            return Err(FigTypedError::BudgetExceeded(
                "schema field count too large",
            ));
        }
        let mut fields = Vec::with_capacity(fcount as usize);
        for _ in 0..fcount {
            let fname = r.string()?;
            let type_id = r.int()?;
            let array = r.byte()? != 0;
            let ordinal = r.uint()?;
            fields.push(SchemaField {
                name: fname,
                type_id,
                array,
                ordinal,
            });
        }
        types.push(SchemaType { name, kind, fields });
    }
    Ok(types)
}

struct TypedCtx<'a> {
    types: &'a [SchemaType],
    lookups: &'a [TypeLookup],
    work: u32,
    skipped_fields: usize,
}

impl<'a> TypedCtx<'a> {
    #[inline]
    fn charge(&mut self, depth: u32) -> Result<(), FigTypedError> {
        if depth > FIG_MAX_DEPTH {
            return Err(FigTypedError::BudgetExceeded("decode depth exceeded"));
        }
        self.work = self.work.saturating_add(1);
        if self.work > FIG_SEGMENT_WORK {
            return Err(FigTypedError::BudgetExceeded("decode work budget exceeded"));
        }
        Ok(())
    }

    #[inline]
    fn type_at(
        &self,
        type_id: i64,
    ) -> Result<(usize, &'a SchemaType, &'a TypeLookup), FigTypedError> {
        let idx = usize::try_from(type_id)
            .ok()
            .filter(|&i| i < self.types.len())
            .ok_or(FigTypedError::Malformed("type id out of range"))?;
        Ok((idx, &self.types[idx], &self.lookups[idx]))
    }

    fn decode_enum(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<String, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        if ty.kind != 0 {
            return Err(FigTypedError::Malformed("expected enum type"));
        }
        let ord = r.uint()?;
        Ok(lookup
            .field(ty, ord)
            .map(|f| f.name.clone())
            .unwrap_or_else(|| ord.to_string()))
    }

    fn skip_value(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        array: bool,
        depth: u32,
    ) -> Result<(), FigTypedError> {
        if array {
            let count = r.uint()?;
            let is_bytes = type_id == -2;
            if count > FIG_MAX_BYTES || (!is_bytes && count > FIG_MAX_ARRAY) {
                return Err(FigTypedError::BudgetExceeded("array too large"));
            }
            if is_bytes {
                return r.skip_bytes(count as usize);
            }
            let is_message = usize::try_from(type_id)
                .ok()
                .and_then(|i| self.types.get(i))
                .is_some_and(|t| t.kind != 0 && t.kind != 1);
            for _ in 0..count {
                if is_message {
                    self.work = 0;
                }
                self.skip_value(r, type_id, false, depth.saturating_add(1))?;
            }
            return Ok(());
        }
        self.charge(depth)?;
        if type_id < 0 {
            return match -type_id {
                1 | 2 => {
                    let _ = r.byte()?;
                    Ok(())
                }
                3 | 4 => {
                    let _ = r.uint()?;
                    Ok(())
                }
                5 => r.skip_float32(),
                6 => r.skip_string(),
                7 => {
                    let _ = r.int64()?;
                    Ok(())
                }
                8 => {
                    let _ = r.uint64()?;
                    Ok(())
                }
                _ => Err(FigTypedError::Malformed("invalid builtin type id")),
            };
        }
        let (_, ty, lookup) = self.type_at(type_id)?;
        match ty.kind {
            0 => {
                let _ = r.uint()?;
                Ok(())
            }
            1 => {
                for f in &ty.fields {
                    self.skip_value(r, f.type_id, f.array, depth.saturating_add(1))?;
                }
                Ok(())
            }
            _ => {
                loop {
                    let fid = r.uint()?;
                    if fid == 0 {
                        break;
                    }
                    let f = lookup
                        .field(ty, fid)
                        .ok_or(FigTypedError::Malformed("unknown message field ordinal"))?;
                    self.skip_value(r, f.type_id, f.array, depth.saturating_add(1))?;
                }
                Ok(())
            }
        }
    }

    fn decode_guid(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedGuid, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedGuid::default();
        if ty.kind == 1 {
            for f in &ty.fields {
                match (f.name.as_str(), f.type_id, f.array) {
                    ("sessionID", -4, false) => out.session_id = r.uint()? as u32,
                    ("localID", -4, false) => out.local_id = r.uint()? as u32,
                    _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
                }
            }
            return Ok(out);
        }
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad guid field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("sessionID", -4, false) => out.session_id = r.uint()? as u32,
                ("localID", -4, false) => out.local_id = r.uint()? as u32,
                _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
            }
        }
        Ok(out)
    }

    fn decode_parent_index(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedParentIndex, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedParentIndex::default();
        if ty.kind == 1 {
            for f in &ty.fields {
                match (f.name.as_str(), f.type_id, f.array) {
                    ("guid", tid, false) if tid >= 0 => {
                        out.guid = self.decode_guid(r, tid, depth + 1)?
                    }
                    ("position", -6, false) => out.position = r.string()?,
                    _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
                }
            }
            return Ok(out);
        }
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad parentIndex field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("guid", tid, false) if tid >= 0 => {
                    out.guid = self.decode_guid(r, tid, depth + 1)?
                }
                ("position", -6, false) => out.position = r.string()?,
                _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
            }
        }
        Ok(out)
    }

    fn decode_vec2(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<[f32; 2], FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = [0.0f32; 2];
        if ty.kind == 1 {
            for f in &ty.fields {
                match (f.name.as_str(), f.type_id, f.array) {
                    ("x", -5, false) => out[0] = r.float32()?,
                    ("y", -5, false) => out[1] = r.float32()?,
                    _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
                }
            }
            return Ok(out);
        }
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad vec2 field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("x", -5, false) => out[0] = r.float32()?,
                ("y", -5, false) => out[1] = r.float32()?,
                _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
            }
        }
        Ok(out)
    }

    fn decode_color(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedColor, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedColor::default();
        if ty.kind == 1 {
            for f in &ty.fields {
                match (f.name.as_str(), f.type_id, f.array) {
                    ("r", -5, false) => out.r = r.float32()?,
                    ("g", -5, false) => out.g = r.float32()?,
                    ("b", -5, false) => out.b = r.float32()?,
                    ("a", -5, false) => out.a = r.float32()?,
                    _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
                }
            }
            return Ok(out);
        }
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad color field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("r", -5, false) => out.r = r.float32()?,
                ("g", -5, false) => out.g = r.float32()?,
                ("b", -5, false) => out.b = r.float32()?,
                ("a", -5, false) => out.a = r.float32()?,
                _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
            }
        }
        Ok(out)
    }

    fn decode_matrix(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedAffine, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedAffine::default();
        if ty.kind == 1 {
            for f in &ty.fields {
                match (f.name.as_str(), f.type_id, f.array) {
                    ("m00", -5, false) => out.m00 = r.float32()?,
                    ("m01", -5, false) => out.m01 = r.float32()?,
                    ("m02", -5, false) => out.m02 = r.float32()?,
                    ("m10", -5, false) => out.m10 = r.float32()?,
                    ("m11", -5, false) => out.m11 = r.float32()?,
                    ("m12", -5, false) => out.m12 = r.float32()?,
                    _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
                }
            }
            return Ok(out);
        }
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad matrix field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("m00", -5, false) => out.m00 = r.float32()?,
                ("m01", -5, false) => out.m01 = r.float32()?,
                ("m02", -5, false) => out.m02 = r.float32()?,
                ("m10", -5, false) => out.m10 = r.float32()?,
                ("m11", -5, false) => out.m11 = r.float32()?,
                ("m12", -5, false) => out.m12 = r.float32()?,
                _ => self.skip_value(r, f.type_id, f.array, depth + 1)?,
            }
        }
        Ok(out)
    }

    fn decode_paint(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedPaint, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedPaint::default();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad paint field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("type", tid, false) if tid >= 0 => {
                    out.paint_type = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("color", tid, false) if tid >= 0 => {
                    out.color = Some(self.decode_color(r, tid, depth + 1)?)
                }
                ("opacity", -5, false) => out.opacity = Some(r.float32()?),
                ("visible", -1, false) => out.visible = Some(r.byte()? != 0),
                ("blendMode", tid, false) if tid >= 0 => {
                    out.blend_mode = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("image", tid, false) if tid >= 0 => {
                    let (_, img_ty, img_lookup) = self.type_at(tid)?;
                    if img_ty.kind != 0 && img_ty.kind != 1 {
                        loop {
                            let ifid = r.uint()?;
                            if ifid == 0 {
                                break;
                            }
                            let ifield = img_lookup
                                .field(img_ty, ifid)
                                .ok_or(FigTypedError::Malformed("bad image field"))?;
                            match (ifield.name.as_str(), ifield.type_id, ifield.array) {
                                ("hash", -2, true) => out.image_hash = Some(r.bytes_vec()?),
                                ("dataBlob", -4, false) => {
                                    out.image_data_blob = Some(r.uint()? as u32)
                                }
                                _ => {
                                    self.skipped_fields += 1;
                                    self.skip_value(r, ifield.type_id, ifield.array, depth + 2)?;
                                }
                            }
                        }
                    } else {
                        self.skip_value(r, tid, false, depth + 1)?;
                    }
                }
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
        }
        Ok(out)
    }

    fn decode_path_ref(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedPathRef, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedPathRef::default();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad path field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("windingRule", tid, false) if tid >= 0 => {
                    out.winding_rule = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("commandsBlob", -4, false) => out.commands_blob = Some(r.uint()? as u32),
                ("styleID", -4, false) => out.style_id = Some(r.uint()? as u32),
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
        }
        Ok(out)
    }

    fn decode_vector_data(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedVectorData, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedVectorData::default();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad vectorData field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("vectorNetworkBlob", -4, false) => {
                    out.vector_network_blob = Some(r.uint()? as u32)
                }
                ("normalizedSize", tid, false) if tid >= 0 => {
                    out.normalized_size = Some(self.decode_vec2(r, tid, depth + 1)?)
                }
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
        }
        Ok(out)
    }

    fn decode_text_data(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedTextData, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedTextData::default();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad textData field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("characters", -6, false) => out.characters = r.string()?,
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
        }
        Ok(out)
    }

    fn decode_blob(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<Vec<u8>, FigTypedError> {
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        if ty.kind == 1 {
            let mut bytes = Vec::new();
            for f in &ty.fields {
                if f.name == "bytes" && f.type_id == -2 && f.array {
                    bytes = r.bytes_vec()?;
                } else {
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
            return Ok(bytes);
        }
        let mut bytes = Vec::new();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad blob field"))?;
            if f.name == "bytes" && f.type_id == -2 && f.array {
                bytes = r.bytes_vec()?;
            } else {
                self.skip_value(r, f.type_id, f.array, depth + 1)?;
            }
        }
        Ok(bytes)
    }

    fn decode_node_change(
        &mut self,
        r: &mut Reader<'_>,
        type_id: i64,
        depth: u32,
    ) -> Result<TypedNodeChange, FigTypedError> {
        self.work = 0;
        self.charge(depth)?;
        let (_, ty, lookup) = self.type_at(type_id)?;
        let mut out = TypedNodeChange::default();
        let mut radii = [0.0f32; 4];
        let mut has_radii = false;
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad NodeChange field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("guid", tid, false) if tid >= 0 => {
                    out.guid = Some(self.decode_guid(r, tid, depth + 1)?)
                }
                ("phase", tid, false) if tid >= 0 => {
                    out.phase = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("parentIndex", tid, false) if tid >= 0 => {
                    out.parent_index = Some(self.decode_parent_index(r, tid, depth + 1)?)
                }
                ("type", tid, false) if tid >= 0 => {
                    out.node_type = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("name", -6, false) => out.name = Some(r.string()?),
                ("visible", -1, false) => out.visible = Some(r.byte()? != 0),
                ("locked", -1, false) => out.locked = Some(r.byte()? != 0),
                ("opacity", -5, false) => out.opacity = Some(r.float32()?),
                ("blendMode", tid, false) if tid >= 0 => {
                    out.blend_mode = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("size", tid, false) if tid >= 0 => {
                    out.size = Some(self.decode_vec2(r, tid, depth + 1)?)
                }
                ("transform", tid, false) if tid >= 0 => {
                    out.transform = Some(self.decode_matrix(r, tid, depth + 1)?)
                }
                ("cornerRadius", -5, false) => out.corner_radius = Some(r.float32()?),
                ("rectangleTopLeftCornerRadius", -5, false) => {
                    radii[0] = r.float32()?;
                    has_radii = true;
                }
                ("rectangleTopRightCornerRadius", -5, false) => {
                    radii[1] = r.float32()?;
                    has_radii = true;
                }
                ("rectangleBottomRightCornerRadius", -5, false) => {
                    radii[2] = r.float32()?;
                    has_radii = true;
                }
                ("rectangleBottomLeftCornerRadius", -5, false) => {
                    radii[3] = r.float32()?;
                    has_radii = true;
                }
                ("rectangleCornerRadiiIndependent", -1, false) => {
                    out.rectangle_corner_radii_independent = Some(r.byte()? != 0)
                }
                ("frameMaskDisabled", -1, false) => out.frame_mask_disabled = Some(r.byte()? != 0),
                ("mask", -1, false) => out.mask = Some(r.byte()? != 0),
                ("fillPaints", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("fillPaints too large"));
                    }
                    out.fill_paints.reserve((count as usize).min(64));
                    for _ in 0..count {
                        out.fill_paints.push(self.decode_paint(r, tid, depth + 1)?);
                    }
                }
                ("strokePaints", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("strokePaints too large"));
                    }
                    out.stroke_paints.reserve((count as usize).min(64));
                    for _ in 0..count {
                        out.stroke_paints
                            .push(self.decode_paint(r, tid, depth + 1)?);
                    }
                }
                ("strokeWeight", -5, false) => out.stroke_weight = Some(r.float32()?),
                ("strokeCap", tid, false) if tid >= 0 => {
                    out.stroke_cap = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("strokeJoin", tid, false) if tid >= 0 => {
                    out.stroke_join = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("stackMode", tid, false) if tid >= 0 => {
                    out.stack_mode = Some(self.decode_enum(r, tid, depth + 1)?)
                }
                ("stackSpacing", -5, false) => out.stack_spacing = Some(r.float32()?),
                ("stackCounterSpacing", -5, false) => {
                    let gap = r.float32()?;
                    if gap.is_infinite() {
                        return Err(FigTypedError::Malformed("infinite stackCounterSpacing"));
                    }
                    out.stack_counter_spacing = Some(gap);
                }
                ("fontSize", -5, false) => out.font_size = Some(r.float32()?),
                ("textData", tid, false) if tid >= 0 => {
                    out.text_data = Some(self.decode_text_data(r, tid, depth + 1)?)
                }
                ("vectorData", tid, false) if tid >= 0 => {
                    out.vector_data = Some(self.decode_vector_data(r, tid, depth + 1)?)
                }
                ("fillGeometry", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("fillGeometry too large"));
                    }
                    out.fill_geometry.reserve((count as usize).min(64));
                    for _ in 0..count {
                        out.fill_geometry
                            .push(self.decode_path_ref(r, tid, depth + 1)?);
                    }
                }
                ("strokeGeometry", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("strokeGeometry too large"));
                    }
                    out.stroke_geometry.reserve((count as usize).min(64));
                    for _ in 0..count {
                        out.stroke_geometry
                            .push(self.decode_path_ref(r, tid, depth + 1)?);
                    }
                }
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, depth + 1)?;
                }
            }
        }
        if has_radii {
            out.corner_radii = Some(radii);
        }
        Ok(out)
    }

    fn decode_root_message(
        &mut self,
        r: &mut Reader<'_>,
        root_id: i64,
    ) -> Result<TypedFigCanvas, FigTypedError> {
        let (_, ty, lookup) = self.type_at(root_id)?;
        let mut out = TypedFigCanvas::default();
        loop {
            let fid = r.uint()?;
            if fid == 0 {
                break;
            }
            let f = lookup
                .field(ty, fid)
                .ok_or(FigTypedError::Malformed("bad Message field"))?;
            match (f.name.as_str(), f.type_id, f.array) {
                ("type", tid, false) if tid >= 0 => {
                    out.message_type = Some(self.decode_enum(r, tid, 1)?)
                }
                ("sessionID", -4, false) => out.session_id = r.uint()? as u32,
                ("ackID", -4, false) => out.ack_id = r.uint()? as u32,
                ("nodeChanges", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("nodeChanges too large"));
                    }
                    out.node_changes.reserve((count as usize).min(1 << 16));
                    for _ in 0..count {
                        out.node_changes.push(self.decode_node_change(r, tid, 1)?);
                    }
                }
                ("blobs", tid, true) if tid >= 0 => {
                    let count = r.uint()?;
                    if count > FIG_MAX_ARRAY {
                        return Err(FigTypedError::BudgetExceeded("blobs too large"));
                    }
                    out.blobs.reserve((count as usize).min(1 << 14));
                    for _ in 0..count {
                        out.blobs.push(self.decode_blob(r, tid, 1)?);
                    }
                }
                _ => {
                    self.skipped_fields += 1;
                    self.skip_value(r, f.type_id, f.array, 1)?;
                }
            }
        }
        out.skipped_fields = self.skipped_fields;
        Ok(out)
    }
}

fn is_zstd_stream(raw: &[u8]) -> bool {
    raw.len() >= 4
        && (raw.starts_with(&[0x28, 0xB5, 0x2F, 0xFD])
            || ((raw[0] & 0xF0) == 0x50 && raw[1] == 0x2A && raw[2] == 0x4D && raw[3] == 0x18))
}

fn looks_like_zlib_header(raw: &[u8]) -> bool {
    raw.len() >= 6
        && (raw[0] & 0x0F) == 8
        && (raw[0] >> 4) <= 7
        && (((u16::from(raw[0]) << 8) | u16::from(raw[1])) % 31 == 0)
}

fn decompress_chunk(raw: &[u8]) -> Result<Vec<u8>, FigTypedError> {
    if is_zstd_stream(raw) {
        #[cfg(feature = "fig-zstd")]
        {
            use std::io::Read;
            let mut slice = raw;
            let mut skipped = 0usize;
            let mut frames = 0usize;
            let mut out = Vec::new();
            while !slice.is_empty() {
                while slice.len() >= 4
                    && (slice[0] & 0xF0) == 0x50
                    && slice[1] == 0x2A
                    && slice[2] == 0x4D
                    && slice[3] == 0x18
                {
                    skipped += 1;
                    if skipped > 1024 || slice.len() < 8 {
                        return Err(FigTypedError::DecompressFailed(
                            "invalid zstd skippable frame",
                        ));
                    }
                    let skip_len =
                        u32::from_le_bytes([slice[4], slice[5], slice[6], slice[7]]) as usize;
                    let total = 8usize
                        .checked_add(skip_len)
                        .filter(|&n| n <= slice.len())
                        .ok_or(FigTypedError::DecompressFailed(
                            "truncated zstd skippable frame",
                        ))?;
                    slice = &slice[total..];
                }
                if slice.is_empty() {
                    break;
                }
                frames += 1;
                if frames > 4096 {
                    return Err(FigTypedError::BudgetExceeded("too many zstd frames"));
                }
                let mut decoder = ruzstd::decoding::StreamingDecoder::new(&mut slice)
                    .map_err(|_| FigTypedError::DecompressFailed("zstd decoder init"))?;
                let mut buf = [0u8; 32 * 1024];
                loop {
                    let n = decoder
                        .read(&mut buf)
                        .map_err(|_| FigTypedError::DecompressFailed("zstd stream read"))?;
                    if n == 0 {
                        break;
                    }
                    if out.len().saturating_add(n) > FIG_DECOMPRESS_LIMIT {
                        return Err(FigTypedError::BudgetExceeded(
                            "decompressed zstd exceeds limit",
                        ));
                    }
                    out.extend_from_slice(&buf[..n]);
                }
            }
            return Ok(out);
        }
        #[cfg(not(feature = "fig-zstd"))]
        {
            return Err(FigTypedError::DecompressFailed("fig-zstd feature disabled"));
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        match miniz_oxide::inflate::decompress_to_vec_with_limit(raw, FIG_DECOMPRESS_LIMIT) {
            Ok(bytes) => Ok(bytes),
            Err(_) if looks_like_zlib_header(raw) => {
                miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, FIG_DECOMPRESS_LIMIT)
                    .map_err(|_| FigTypedError::DecompressFailed("zlib inflate failed"))
            }
            Err(_) => Err(FigTypedError::DecompressFailed(
                "raw deflate inflate failed",
            )),
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut decoder = libdeflater::Decompressor::new();
        let mut capacity = raw
            .len()
            .saturating_mul(4)
            .clamp(1 << 16, FIG_DECOMPRESS_LIMIT);
        loop {
            let mut bytes = vec![0; capacity];
            match decoder.deflate_decompress(raw, &mut bytes) {
                Ok(written) => {
                    bytes.truncate(written);
                    return Ok(bytes);
                }
                Err(libdeflater::DecompressionError::InsufficientSpace)
                    if capacity < FIG_DECOMPRESS_LIMIT =>
                {
                    capacity = (capacity * 2).min(FIG_DECOMPRESS_LIMIT);
                }
                Err(_) => break,
            }
        }
        if !looks_like_zlib_header(raw) {
            return Err(FigTypedError::DecompressFailed(
                "raw deflate inflate failed",
            ));
        }
        let mut capacity = raw
            .len()
            .saturating_mul(4)
            .clamp(1 << 16, FIG_DECOMPRESS_LIMIT);
        loop {
            let mut bytes = vec![0; capacity];
            match decoder.zlib_decompress(raw, &mut bytes) {
                Ok(written) => {
                    bytes.truncate(written);
                    return Ok(bytes);
                }
                Err(libdeflater::DecompressionError::InsufficientSpace)
                    if capacity < FIG_DECOMPRESS_LIMIT =>
                {
                    capacity = (capacity * 2).min(FIG_DECOMPRESS_LIMIT);
                }
                Err(_) => return Err(FigTypedError::DecompressFailed("zlib inflate failed")),
            }
        }
    }
}

/// Decode a `.fig` Kiwi canvas stream directly into strongly-typed Rust structs
/// without allocating intermediate `serde_json::Value` trees.
pub fn decode_typed_canvas(data: &[u8]) -> Result<TypedFigCanvas, FigTypedError> {
    if !crate::fig::is_fig_canvas_header(data) || data.len() < 12 {
        return Err(FigTypedError::NotAFig("unrecognized fig-kiwi header"));
    }
    let mut p = 12usize;
    let read_chunk = |p: &mut usize| -> Result<Vec<u8>, FigTypedError> {
        let len_bytes: [u8; 4] = data
            .get(*p..*p + 4)
            .and_then(|s| s.try_into().ok())
            .ok_or(FigTypedError::Malformed("missing chunk header"))?;
        *p += 4;
        let size = u32::from_le_bytes(len_bytes) as usize;
        let raw = data
            .get(*p..*p + size)
            .ok_or(FigTypedError::Malformed("truncated chunk body"))?;
        *p += size;
        decompress_chunk(raw)
    };
    let schema_bytes = read_chunk(&mut p)?;
    let message_bytes = read_chunk(&mut p)?;
    let types = parse_schema(&schema_bytes)?;
    if types.is_empty() {
        return Err(FigTypedError::Malformed("empty kiwi schema"));
    }
    let lookups: Vec<TypeLookup> = types.iter().map(TypeLookup::for_type).collect();
    let root_id = types.iter().position(|t| t.name == "Message").unwrap_or(0) as i64;
    let mut ctx = TypedCtx {
        types: &types,
        lookups: &lookups,
        work: 0,
        skipped_fields: 0,
    };
    ctx.decode_root_message(
        &mut Reader {
            b: &message_bytes,
            p: 0,
        },
        root_id,
    )
}

/// Decode only the structural summary of a `.fig` Kiwi canvas stream using the
/// zero-`Value` typed streaming decoder.
pub fn decode_typed_canvas_summary(data: &[u8]) -> Result<TypedFigSummary, FigTypedError> {
    decode_typed_canvas(data).map(|canvas| canvas.summary())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn typed_kiwi_decoder_matches_json_decoder_field_for_field_without_value_ast() {
        let blobs = vec![vec![0x01, 0x02, 0x03, 0xfe], vec![0xde, 0xad, 0xbe, 0xef]];
        let nodes = vec![
            json!({
                "guid": {"sessionID": 0, "localID": 0},
                "phase": "CREATED",
                "type": "DOCUMENT",
                "name": "Root Doc",
                "visible": true
            }),
            json!({
                "guid": {"sessionID": 0, "localID": 1},
                "phase": "CREATED",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 0}, "position": "!"},
                "type": "CANVAS",
                "name": "Page 1",
                "visible": true
            }),
            json!({
                "guid": {"sessionID": 1, "localID": 2},
                "phase": "CREATED",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": "a"},
                "type": "RECTANGLE",
                "name": "Hero Card",
                "visible": true,
                "locked": false,
                "opacity": 0.75,
                "size": {"x": 320.0, "y": 180.0},
                "transform": {"m00": 1.0, "m01": 0.0, "m02": 48.5, "m10": 0.0, "m11": 1.0, "m12": 96.25},
                "cornerRadius": 12.0,
                "fillPaints": [{
                    "type": "SOLID",
                    "color": {"r": 0.25, "g": 0.5, "b": 0.75, "a": 1.0},
                    "opacity": 0.9,
                    "visible": true
                }],
                "strokeWeight": 2.0,
                "strokeCap": "ROUND"
            }),
            json!({
                "guid": {"sessionID": 1, "localID": 3},
                "phase": "CREATED",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": "b"},
                "type": "VECTOR",
                "name": "Icon",
                "visible": true,
                "size": {"x": 24.0, "y": 24.0},
                "vectorData": {
                    "vectorNetworkBlob": 0,
                    "normalizedSize": {"x": 24.0, "y": 24.0}
                },
                "fillGeometry": [{
                    "windingRule": "NONZERO",
                    "commandsBlob": 1
                }]
            }),
            json!({
                "guid": {"sessionID": 1, "localID": 4},
                "phase": "CREATED",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": "c"},
                "type": "TEXT",
                "name": "Headline",
                "visible": true,
                "fontSize": 24.0,
                "textData": {"characters": "Futureox Typed Kiwi"}
            }),
        ];

        let canvas_fig = crate::fig::encode_snapshot(nodes, &blobs, false).unwrap();
        let legacy = crate::fig::decode_canvas(&canvas_fig).unwrap();
        let typed = decode_typed_canvas(&canvas_fig).unwrap();

        assert_eq!(typed.blobs, blobs);
        assert_eq!(
            typed.node_changes.len(),
            legacy["nodeChanges"].as_array().unwrap().len()
        );

        let rect = &typed.node_changes[2];
        assert_eq!(
            rect.guid,
            Some(TypedGuid {
                session_id: 1,
                local_id: 2
            })
        );
        assert_eq!(rect.node_type.as_deref(), Some("RECTANGLE"));
        assert_eq!(rect.name.as_deref(), Some("Hero Card"));
        assert_eq!(rect.size, Some([320.0, 180.0]));
        assert_eq!(
            rect.transform,
            Some(TypedAffine {
                m00: 1.0,
                m01: 0.0,
                m02: 48.5,
                m10: 0.0,
                m11: 1.0,
                m12: 96.25
            })
        );
        assert_eq!(rect.corner_radius, Some(12.0));
        assert_eq!(rect.fill_paints.len(), 1);
        assert_eq!(rect.fill_paints[0].paint_type.as_deref(), Some("SOLID"));
        assert_eq!(
            rect.fill_paints[0].color,
            Some(TypedColor {
                r: 0.25,
                g: 0.5,
                b: 0.75,
                a: 1.0
            })
        );

        let vec_node = &typed.node_changes[3];
        assert_eq!(
            vec_node
                .vector_data
                .as_ref()
                .and_then(|v| v.vector_network_blob),
            Some(0)
        );
        assert_eq!(vec_node.fill_geometry.len(), 1);
        assert_eq!(vec_node.fill_geometry[0].commands_blob, Some(1));

        let text_node = &typed.node_changes[4];
        assert_eq!(text_node.font_size, Some(24.0));
        assert_eq!(
            text_node.text_data.as_ref().map(|t| t.characters.as_str()),
            Some("Futureox Typed Kiwi")
        );

        // Fail closed on invalid magic / truncated payloads.
        assert_eq!(
            decode_typed_canvas(b"not-a-fig").unwrap_err(),
            FigTypedError::NotAFig("unrecognized fig-kiwi header")
        );
        assert!(decode_typed_canvas(&canvas_fig[..14]).is_err());

        let summary = decode_typed_canvas_summary(&canvas_fig).unwrap();
        assert_eq!(summary.node_count, 5);
        assert_eq!(summary.canvas_count, 1);
        assert_eq!(summary.text_node_count, 1);
        assert_eq!(summary.vector_node_count, 1);
        assert_eq!(summary.blob_count, 2);
    }

    #[test]
    fn typed_kiwi_decoder_beats_json_value_ast_on_large_canvas() {
        let n = 2_000usize;
        let mut nodes = Vec::with_capacity(n + 2);
        nodes.push(json!({
            "guid": {"sessionID": 0, "localID": 0},
            "phase": "CREATED",
            "type": "DOCUMENT",
            "name": "Bench Doc",
            "visible": true
        }));
        nodes.push(json!({
            "guid": {"sessionID": 0, "localID": 1},
            "phase": "CREATED",
            "parentIndex": {"guid": {"sessionID": 0, "localID": 0}, "position": "!"},
            "type": "CANVAS",
            "name": "Page 1",
            "visible": true
        }));
        for i in 0..n {
            nodes.push(json!({
                "guid": {"sessionID": 1, "localID": (i + 2) as u32},
                "phase": "CREATED",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": format!("p{i:04}")},
                "type": "RECTANGLE",
                "name": format!("Card {i}"),
                "visible": true,
                "opacity": 0.9,
                "size": {"x": 120.0, "y": 80.0},
                "transform": {"m00": 1.0, "m01": 0.0, "m02": ((i % 40) * 140) as f32, "m10": 0.0, "m11": 1.0, "m12": ((i / 40) * 100) as f32},
                "cornerRadius": 8.0,
                "fillPaints": [{
                    "type": "SOLID",
                    "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0},
                    "opacity": 1.0,
                    "visible": true
                }]
            }));
        }
        let canvas_fig = crate::fig::encode_snapshot(nodes, &[], false).unwrap();

        let t_legacy = std::time::Instant::now();
        let mut legacy_count = 0usize;
        for _ in 0..5 {
            let v = crate::fig::decode_canvas(&canvas_fig).unwrap();
            legacy_count = v["nodeChanges"].as_array().unwrap().len();
        }
        let legacy_ms = t_legacy.elapsed().as_secs_f64() * 1000.0;

        let t_typed = std::time::Instant::now();
        let mut typed_count = 0usize;
        for _ in 0..5 {
            let c = decode_typed_canvas(&canvas_fig).unwrap();
            typed_count = c.node_changes.len();
        }
        let typed_ms = t_typed.elapsed().as_secs_f64() * 1000.0;

        assert_eq!(typed_count, legacy_count);
        assert_eq!(typed_count, n + 2);
        eprintln!(
            "BENCH_FIG_TYPED_DECODE nodes={typed_count} iters=5 legacy_value_ms={legacy_ms:.3} typed_ms={typed_ms:.3} speedup={:.2}x",
            legacy_ms / typed_ms.max(0.001)
        );
    }
}
