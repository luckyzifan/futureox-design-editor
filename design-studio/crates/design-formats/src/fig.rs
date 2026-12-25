//! FIG Kiwi primitive, schema, message and canvas codecs.
//! Kiwi wire format:
//! - varint: 7-bit little-endian groups; int = zigzag
//! - string: NUL-terminated UTF-8; float: 0x00 → 0.0 else 4-byte LE f32
//! - schema: uvarint type count; per type { nstr name, byte kind,
//!   uvarint field count, per field { nstr name, zigzag type id, byte array,
//!   uvarint ordinal } }
//! - builtin type ids -1..-8 map to
//!   (bool, byte, int, uint, float, string, int64, uint64)
//! - message: loop `fid = uvarint()` until 0, then decode field `fid`
//! - struct: every field in ordinal order; enum(kind 0): uvarint → name
//! - arrays: uvarint count then items
use serde_json::Value;
use std::collections::{HashMap, HashSet};

mod schema;
pub use schema::{OPEN_TYPE_FEATURES, encode_snapshot};

pub fn f64_of(v: Option<&Value>, key: &str) -> f64 {
    v.and_then(|v| v.get(key)).and_then(f64_value).unwrap_or(0.)
}

/// serde_json cannot store non-finite numbers. +Infinity is Figma's explicit
/// "no maximum" sentinel and must not collapse to null/0.
pub fn f64_value(value: &Value) -> Option<f64> {
    match value {
        Value::String(text) if text == "+Infinity" => Some(f64::INFINITY),
        Value::String(text) if text == "-Infinity" => Some(f64::NEG_INFINITY),
        other => other.as_f64(),
    }
}

fn json_float(value: f64) -> Value {
    if value.is_nan() {
        Value::Null
    } else if value == f64::INFINITY {
        Value::String("+Infinity".into())
    } else if value == f64::NEG_INFINITY {
        Value::String("-Infinity".into())
    } else {
        Value::from(value)
    }
}

#[derive(Debug)]
pub enum Error {
    NotAFig(String),
    Io(String),
    Malformed(String),
    Unsupported(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::NotAFig(m) => write!(f, "not a .fig bundle: {m}"),
            Error::Io(m) => write!(f, "io: {m}"),
            Error::Malformed(m) => write!(f, "malformed kiwi stream: {m}"),
            Error::Unsupported(m) => write!(f, "unsupported: {m}"),
        }
    }
}
impl std::error::Error for Error {}

// ---------------------------------------------------------------------------
// kiwi reader
// ---------------------------------------------------------------------------

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    fn byte(&mut self) -> Result<u8, Error> {
        let v = *self
            .b
            .get(self.p)
            .ok_or_else(|| Error::Malformed("eof".into()))?;
        self.p += 1;
        Ok(v)
    }
    fn uint(&mut self) -> Result<u64, Error> {
        let mut v = 0u64;
        let mut sh = 0;
        loop {
            let b = self.byte()?;
            v |= u64::from(b & 0x7f) << sh;
            if b & 0x80 == 0 {
                return Ok(v);
            }
            sh += 7;
            if sh > 63 {
                return Err(Error::Malformed("varint too long".into()));
            }
        }
    }
    fn int(&mut self) -> Result<i64, Error> {
        let v = self.uint()?;
        Ok(if v & 1 == 1 {
            !((v >> 1) as i64)
        } else {
            (v >> 1) as i64
        })
    }
    /// Kiwi `uint64`: up to eight 7-bit continuation bytes, followed by a raw
    /// 8-bit 9th byte at shift 56 (`ByteBuffer.readVarUint64`).
    fn uint64(&mut self) -> Result<u64, Error> {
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
    fn int64(&mut self) -> Result<i64, Error> {
        let v = self.uint64()?;
        Ok(if v & 1 == 1 {
            !((v >> 1) as i64)
        } else {
            (v >> 1) as i64
        })
    }
    fn float(&mut self) -> Result<f64, Error> {
        let first = self.byte()?;
        if first == 0 {
            return Ok(0.0);
        }
        let mut bits = u32::from(first);
        for sh in [8, 16, 24] {
            bits |= u32::from(self.byte()?) << sh;
        }
        // kiwi varfloat: the wire carries the f32 bits rotated left by 9
        // (figformat/kiwi.py `float` and kiwi-schema ByteBuffer.readVarFloat
        // both rotate the 4 LE bytes back before reinterpreting them)
        Ok(f32::from_bits(bits.rotate_left(23)) as f64)
    }
    fn string(&mut self) -> Result<String, Error> {
        let tail = self
            .b
            .get(self.p..)
            .ok_or_else(|| Error::Malformed("unterminated string".into()))?;
        let len = memchr::memchr(0, tail)
            .ok_or_else(|| Error::Malformed("unterminated string".into()))?;
        // SIMD UTF-8 validation (simdjson algorithm) plus one allocation, matching
        // the previous `String::from_utf8(to_vec())` result and rejection set.
        let s = simdutf8::basic::from_utf8(&tail[..len])
            .map_err(|_| Error::Malformed("bad utf8".into()))?;
        self.p += len + 1;
        Ok(s.to_owned())
    }
}

#[derive(Clone, Debug)]
pub struct FieldDef {
    pub(super) name: String,
    pub(super) type_id: i64,
    pub(super) array: bool,
    pub(super) ordinal: u64,
}

#[derive(Clone, Debug)]
pub struct TypeDef {
    pub(super) name: String,
    pub(super) kind: u8, // 0 enum, 1 struct, 2 message
    pub(super) fields: Vec<FieldDef>,
}

const FIG_MAX_SCHEMA_TYPES: usize = 65_536;
const FIG_MAX_SCHEMA_FIELDS: usize = 4_096;
const FIG_MAX_SCHEMA_TOTAL_FIELDS: usize = 262_144;

fn parse_schema(data: &[u8]) -> Result<Vec<TypeDef>, Error> {
    let mut r = Reader { b: data, p: 0 };
    let count = usize::try_from(r.uint()?)
        .ok()
        .filter(|&n| n <= FIG_MAX_SCHEMA_TYPES)
        .ok_or_else(|| Error::Malformed("FIG schema type count exceeds limit".into()))?;
    let mut types = Vec::with_capacity(count.min(4096));
    let mut total_fields = 0usize;
    for _ in 0..count {
        let name = r.string()?;
        let kind = r.byte()?;
        let field_count = usize::try_from(r.uint()?)
            .ok()
            .filter(|&n| n <= FIG_MAX_SCHEMA_FIELDS)
            .ok_or_else(|| Error::Malformed("FIG schema field count exceeds limit".into()))?;
        total_fields = total_fields
            .checked_add(field_count)
            .filter(|&n| n <= FIG_MAX_SCHEMA_TOTAL_FIELDS)
            .ok_or_else(|| Error::Malformed("FIG schema total field count exceeds limit".into()))?;
        let mut fields = Vec::with_capacity(field_count.min(256));
        for _ in 0..field_count {
            let name = r.string()?;
            let type_id = r.int()?;
            // Reject out-of-range schema ids while parsing. Negative ids name
            // kiwi builtins; non-negative ids must fit this file's type table.
            // Converting an arbitrary positive i64 to usize at lookup would
            // truncate on wasm32 and resolve a different TypeDef.
            if type_id >= 0 && (type_id as u64) >= count as u64 {
                return Err(Error::Malformed("FIG schema type id out of range".into()));
            }
            fields.push(FieldDef {
                name,
                type_id,
                array: r.byte()? != 0,
                ordinal: r.uint()?,
            });
        }
        types.push(TypeDef { name, kind, fields });
    }
    Ok(types)
}

/// Per-segment kiwi read budget. This is the untrusted read ceiling for one
/// complete value; it is not raised for a large legitimate file. Message
/// fields and message-array elements are segment boundaries. A value that
/// crosses the ceiling restarts on a fresh segment. A value that cannot fit
/// in an empty segment still rejects. Byte arrays stay one value: each byte
/// is payload, not another read.
const FIG_SEGMENT_WORK: u32 = 2_000_000;
const FIG_MAX_DEPTH: u32 = 128;
const FIG_MAX_ARRAY: u64 = 200_000;
const FIG_MAX_BYTES: u64 = 64 * 1024 * 1024;
const FIG_BUDGET: &str = "decode budget exceeded";
const FIG_DEPTH: &str = "decode depth exceeded";

struct DecodeBudget {
    work: u32,
}

fn work_budget(err: &Error) -> bool {
    matches!(err, Error::Malformed(message) if message == FIG_BUDGET)
}

fn charge(budget: &mut DecodeBudget, depth: u32) -> Result<(), Error> {
    if depth > FIG_MAX_DEPTH {
        return Err(Error::Malformed(FIG_DEPTH.into()));
    }
    budget.work = budget.work.saturating_add(1);
    if budget.work > FIG_SEGMENT_WORK {
        return Err(Error::Malformed(FIG_BUDGET.into()));
    }
    Ok(())
}

const FIG_MAX_DENSE_ORDINAL: usize = 4096;

struct TypeLookup {
    dense: Vec<Option<usize>>,
    sparse: std::collections::HashMap<u64, usize>,
}

impl TypeLookup {
    fn for_type(ty: &TypeDef) -> Self {
        if ty.kind == 1 {
            return Self {
                dense: Vec::new(),
                sparse: std::collections::HashMap::new(),
            };
        }
        let max_dense = ty
            .fields
            .iter()
            .filter_map(|f| usize::try_from(f.ordinal).ok())
            .filter(|&ord| ord <= FIG_MAX_DENSE_ORDINAL)
            .max();
        let mut dense = max_dense.map_or_else(Vec::new, |max| vec![None; max + 1]);
        let mut sparse = std::collections::HashMap::new();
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
    fn field<'a>(&self, ty: &'a TypeDef, ordinal: u64) -> Option<&'a FieldDef> {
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

struct DecodeCtx<'a, 'b> {
    types: &'a [TypeDef],
    lookups: &'a [TypeLookup],
    budget: DecodeBudget,
    blobs: Option<&'b mut Vec<Vec<u8>>>,
}

#[cfg(test)]
fn decode_value(
    r: &mut Reader<'_>,
    types: &[TypeDef],
    type_id: i64,
    array: bool,
) -> Result<Value, Error> {
    let lookups: Vec<TypeLookup> = types.iter().map(TypeLookup::for_type).collect();
    let mut ctx = DecodeCtx {
        types,
        lookups: &lookups,
        budget: DecodeBudget { work: 0 },
        blobs: None,
    };
    decode_value_limited(r, &mut ctx, type_id, array, 0, false)
}

fn decode_value_limited(
    r: &mut Reader<'_>,
    ctx: &mut DecodeCtx<'_, '_>,
    type_id: i64,
    array: bool,
    depth: u32,
    in_top_blobs: bool,
) -> Result<Value, Error> {
    if array {
        return decode_array(r, ctx, type_id, depth, in_top_blobs);
    }
    charge(&mut ctx.budget, depth)?;
    if type_id < 0 {
        // builtins: -1 bool, -2 byte, -3 int, -4 uint, -5 float, -6 string,
        //           -7 int64, -8 uint64
        return Ok(match -type_id {
            1 => Value::Bool(r.byte()? != 0),
            2 => Value::from(r.byte()? as i64),
            3 => Value::from(r.int()?),
            4 => Value::from(r.uint()?),
            5 => json_float(r.float()?),
            6 => Value::from(r.string()?),
            7 => Value::from(r.int64()?),
            8 => Value::from(r.uint64()?),
            _ => return Err(Error::Malformed(format!("bad builtin {type_id}"))),
        });
    }
    let idx = usize::try_from(type_id)
        .ok()
        .filter(|&i| i < ctx.types.len())
        .ok_or_else(|| Error::Malformed(format!("type {type_id} out of range")))?;
    let ty = &ctx.types[idx];
    let lookup = &ctx.lookups[idx];
    match ty.kind {
        0 => {
            // enum: uvarint → member name
            let v = r.uint()?;
            let name = lookup
                .field(ty, v)
                .map(|f| f.name.clone())
                .unwrap_or_else(|| format!("{v}"));
            Ok(Value::from(name))
        }
        1 => {
            // Struct fields stay in one segment. A struct is one value, so a
            // single over-budget struct still rejects instead of being split.
            let is_blob_struct = in_top_blobs && ty.name == "Blob";
            if is_blob_struct
                && ctx.blobs.is_some()
                && ty.fields.len() == 1
                && ty.fields[0].name == "bytes"
                && ty.fields[0].type_id == -2
                && ty.fields[0].array
            {
                let _ = decode_array(r, ctx, -2, depth.saturating_add(1), true)?;
                return Ok(Value::Null);
            }
            let mut map = serde_json::Map::new();
            for f in &ty.fields {
                let child_in_top_blobs =
                    is_blob_struct && f.name == "bytes" && f.type_id == -2 && f.array;
                map.insert(
                    f.name.clone(),
                    decode_value_limited(
                        r,
                        ctx,
                        f.type_id,
                        f.array,
                        depth.saturating_add(1),
                        child_in_top_blobs,
                    )?,
                );
            }
            Ok(Value::Object(map))
        }
        _ => decode_message(r, ctx, idx, depth, in_top_blobs),
    }
}

fn decode_array(
    r: &mut Reader<'_>,
    ctx: &mut DecodeCtx<'_, '_>,
    type_id: i64,
    element_depth: u32,
    in_top_blobs: bool,
) -> Result<Value, Error> {
    let count = r.uint()?;
    let bytes = type_id == -2;
    if count > FIG_MAX_BYTES || (!bytes && count > FIG_MAX_ARRAY) {
        return Err(Error::Malformed("array too large".into()));
    }
    let count = count as usize;
    if bytes {
        let end =
            r.p.checked_add(count)
                .filter(|end| *end <= r.b.len())
                .ok_or_else(|| Error::Malformed("eof".into()))?;
        let slice = &r.b[r.p..end];
        r.p = end;
        if in_top_blobs && let Some(out_blobs) = ctx.blobs.as_deref_mut() {
            out_blobs.push(slice.to_vec());
            return Ok(Value::Null);
        }
        let items = slice
            .iter()
            .map(|byte| Value::from(i64::from(*byte)))
            .collect();
        return Ok(Value::Array(items));
    }
    let message = usize::try_from(type_id)
        .ok()
        .and_then(|index| ctx.types.get(index))
        .is_some_and(|ty| ty.kind != 0 && ty.kind != 1);
    let mut items = Vec::with_capacity(count.min(1 << 20));
    for _ in 0..count {
        if !message {
            items.push(decode_value_limited(
                r,
                ctx,
                type_id,
                false,
                element_depth,
                in_top_blobs,
            )?);
            continue;
        }
        let at = r.p;
        let spent = ctx.budget.work;
        let saved_blobs_len = ctx.blobs.as_ref().map(|b| b.len());
        match decode_value_limited(r, ctx, type_id, false, element_depth, in_top_blobs) {
            Ok(value) => items.push(value),
            Err(err) if work_budget(&err) && spent > 0 => {
                r.p = at;
                ctx.budget.work = 0;
                if let (Some(out), Some(len)) = (ctx.blobs.as_deref_mut(), saved_blobs_len) {
                    out.truncate(len);
                }
                items.push(decode_value_limited(
                    r,
                    ctx,
                    type_id,
                    false,
                    element_depth,
                    in_top_blobs,
                )?);
            }
            Err(err) => return Err(err),
        }
    }
    Ok(Value::Array(items))
}

fn decode_message(
    r: &mut Reader<'_>,
    ctx: &mut DecodeCtx<'_, '_>,
    type_idx: usize,
    depth: u32,
    in_top_blobs: bool,
) -> Result<Value, Error> {
    let ty = &ctx.types[type_idx];
    let lookup = &ctx.lookups[type_idx];
    let mut map = serde_json::Map::new();
    let is_node_change = ty.name == "NodeChange";
    let is_root_message = depth == 0 && ty.name == "Message";
    let is_blob_entry = in_top_blobs && ty.name == "Blob";
    let mut saw_blob_bytes = false;
    loop {
        let tag_at = r.p;
        let spent = ctx.budget.work;
        let fid = r.uint()?;
        if fid == 0 {
            break;
        }
        let Some(field) = lookup.field(ty, fid) else {
            return Err(Error::Malformed(format!("field {fid} not in {}", ty.name)));
        };
        let child_depth = depth.saturating_add(1);
        let spacing = is_node_change
            && field.name == "stackCounterSpacing"
            && field.type_id == -5
            && !field.array;
        let type_id = field.type_id;
        let is_array = field.array;
        let child_in_top_blobs = (is_root_message && field.name == "blobs")
            || (is_blob_entry && field.name == "bytes" && type_id == -2 && is_array);
        let saved_blobs_len = ctx.blobs.as_ref().map(|b| b.len());
        let read_field = |r: &mut Reader, ctx: &mut DecodeCtx<'_, '_>| -> Result<Value, Error> {
            if spacing {
                // Same one-read charge as any other scalar field.
                charge(&mut ctx.budget, child_depth)?;
                let gap = r.float()?;
                if gap.is_infinite() {
                    return Err(Error::Malformed("Infinite stackCounterSpacing".into()));
                }
                // Kiwi encodes an inherited wrap gap as NaN. JSON has no NaN;
                // preserve that one sentinel without accepting infinite spacing.
                return Ok(json_float(gap));
            }
            decode_value_limited(r, ctx, type_id, is_array, child_depth, child_in_top_blobs)
        };
        match read_field(r, ctx) {
            Ok(value) => {
                if is_blob_entry && field.name == "bytes" && type_id == -2 && is_array {
                    saw_blob_bytes = true;
                }
                map.insert(field.name.clone(), value);
            }
            Err(err) if work_budget(&err) && spent > 0 => {
                r.p = tag_at;
                ctx.budget.work = 0;
                if let (Some(out), Some(len)) = (ctx.blobs.as_deref_mut(), saved_blobs_len) {
                    out.truncate(len);
                }
                let retried = r.uint()?;
                if retried != fid {
                    return Err(Error::Malformed(format!(
                        "field {fid} retry saw {retried} in {}",
                        ty.name
                    )));
                }
                let value = read_field(r, ctx)?;
                if is_blob_entry && field.name == "bytes" && type_id == -2 && is_array {
                    saw_blob_bytes = true;
                }
                map.insert(field.name.clone(), value);
            }
            Err(err) => return Err(err),
        }
    }
    if is_blob_entry
        && !saw_blob_bytes
        && let Some(out_blobs) = ctx.blobs.as_deref_mut()
    {
        out_blobs.push(Vec::new());
    }
    Ok(Value::Object(map))
}

/// Recognized 8-byte Figma Kiwi canvas stream headers across the Figma product family.
pub const FIG_CANVAS_HEADERS: [&[u8; 8]; 5] = [
    b"fig-kiwi",
    b"fig-jam.",
    b"fig-deck",
    b"fig-buzz",
    b"fig-site",
];

/// Returns true when `data` begins with a recognized Figma Kiwi canvas stream header.
pub fn is_fig_canvas_header(data: &[u8]) -> bool {
    data.len() >= 8 && FIG_CANVAS_HEADERS.iter().any(|h| &data[..8] == *h)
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

/// Decode `canvas.fig` bytes (Kiwi stream) into a JSON value tree.
pub fn decode_canvas(data: &[u8]) -> Result<Value, Error> {
    decode_canvas_inner(data, None)
}

/// Streaming variant of `decode_canvas` that extracts root `Message.blobs[i].bytes`
/// directly into `Vec<Vec<u8>>` instead of inflating every blob byte into a 24-byte
/// `serde_json::Value::Number`.
pub fn decode_canvas_with_blobs(data: &[u8]) -> Result<(Value, Vec<Vec<u8>>), Error> {
    let mut blobs = Vec::new();
    let tree = decode_canvas_inner(data, Some(&mut blobs))?;
    Ok((tree, blobs))
}

fn decode_canvas_inner(data: &[u8], blobs: Option<&mut Vec<Vec<u8>>>) -> Result<Value, Error> {
    if data.len() < 16 || !is_fig_canvas_header(data) {
        return Err(Error::NotAFig("canvas.fig magic missing".into()));
    }
    let version = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
    if version < 15 {
        return Err(Error::Unsupported(format!(
            ".fig version {version} older than minimum supported (15)"
        )));
    }
    // Versions newer than 106 still attempt best-effort Kiwi decoding without
    // writing library-level stderr noise on the non-error decode path.
    let mut p = 12usize;
    let seg = |p: &mut usize| -> Result<Vec<u8>, Error> {
        let size = u32::from_le_bytes(
            data.get(*p..*p + 4)
                .and_then(|s| s.try_into().ok())
                .ok_or_else(|| Error::Malformed("segment header".into()))?,
        ) as usize;
        *p += 4;
        let raw = data
            .get(*p..*p + size)
            .ok_or_else(|| Error::Malformed("segment body".into()))?;
        *p += size;
        if is_zstd_stream(raw) {
            zstd_decompress(raw)
        } else {
            zlib_inflate(raw)
        }
    };
    let schema_data = seg(&mut p)?;
    let data_blob = seg(&mut p)?;
    let types = parse_schema(&schema_data)?;
    if types.is_empty() {
        return Err(Error::Malformed("empty schema".into()));
    }
    // the root message is located by name (figformat/kiwi.py filters
    // schema.types for the "Message" entry before decoding)
    let root_id = types.iter().position(|t| t.name == "Message").unwrap_or(0) as i64;
    let lookups: Vec<TypeLookup> = types.iter().map(TypeLookup::for_type).collect();
    let mut ctx = DecodeCtx {
        types: &types,
        lookups: &lookups,
        budget: DecodeBudget { work: 0 },
        blobs,
    };
    decode_value_limited(
        &mut Reader {
            b: &data_blob,
            p: 0,
        },
        &mut ctx,
        root_id,
        false,
        0,
        false,
    )
}

fn zlib_inflate(raw: &[u8]) -> Result<Vec<u8>, Error> {
    const LIMIT: usize = 256 << 20;
    #[cfg(target_arch = "wasm32")]
    {
        match miniz_oxide::inflate::decompress_to_vec_with_limit(raw, LIMIT) {
            Ok(bytes) => Ok(bytes),
            Err(raw_err) if looks_like_zlib_header(raw) => {
                miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, LIMIT)
                    .map_err(|error| Error::Io(format!("inflate: {error:?} (raw: {raw_err:?})")))
            }
            Err(error) => Err(Error::Io(format!("inflate: {error:?}"))),
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Kiwi chunks are normally raw DEFLATE, though third-party exporters occasionally wrap
        // them in an RFC 1950 zlib envelope. Try raw DEFLATE first, then zlib if header matches.
        let mut decoder = libdeflater::Decompressor::new();
        let mut capacity = raw.len().saturating_mul(4).clamp(1 << 16, LIMIT);
        let raw_err = loop {
            let mut bytes = vec![0; capacity];
            match decoder.deflate_decompress(raw, &mut bytes) {
                Ok(written) => {
                    bytes.truncate(written);
                    return Ok(bytes);
                }
                Err(libdeflater::DecompressionError::InsufficientSpace) if capacity < LIMIT => {
                    capacity = (capacity * 2).min(LIMIT);
                }
                Err(error) => break error,
            }
        };
        if !looks_like_zlib_header(raw) {
            return Err(Error::Io(format!("inflate: {raw_err:?}")));
        }
        let mut capacity = raw.len().saturating_mul(4).clamp(1 << 16, LIMIT);
        loop {
            let mut bytes = vec![0; capacity];
            match decoder.zlib_decompress(raw, &mut bytes) {
                Ok(written) => {
                    bytes.truncate(written);
                    return Ok(bytes);
                }
                Err(libdeflater::DecompressionError::InsufficientSpace) if capacity < LIMIT => {
                    capacity = (capacity * 2).min(LIMIT);
                }
                Err(error) => return Err(Error::Io(format!("inflate: {error:?}"))),
            }
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn native_fig_inflater_matches_raw_deflate_reference() {
    // The same raw stream is read by miniz on WASM. The repeated payload also
    // requires the native decoder to grow its first output buffer.
    let expected = b"kiwi canvas bytes".repeat(20_000);
    let raw = miniz_oxide::deflate::compress_to_vec(&expected, 6);
    let oracle = miniz_oxide::inflate::decompress_to_vec_with_limit(&raw, 256 << 20).unwrap();
    assert_eq!(zlib_inflate(&raw).unwrap(), oracle);
    assert!(zlib_inflate(&raw[..raw.len() / 2]).is_err());
}

/// Decompress a `.fig` message chunk in a single streaming pass with a hard
/// output ceiling (`RUSTSEC-2026-0344` decompression-bomb guard). Multi-frame
/// concatenated Zstandard streams and skippable metadata frames decode in one
/// pass without doubling retry allocations or re-decoding from byte 0.
fn zstd_decompress_bounded(raw: &[u8], limit: usize) -> Result<Vec<u8>, Error> {
    #[cfg(feature = "fig-zstd")]
    {
        use std::io::Read;
        const MAX_SKIPPABLE_FRAMES: usize = 1024;
        const MAX_FRAMES: usize = 4096;
        let mut slice = raw;
        let mut skipped = 0usize;
        let mut frames = 0usize;
        let mut out = Vec::new();
        while !slice.is_empty() {
            // Skip skippable frames with an explicit count cap so adversarial
            // streams cannot spin through millions of 8-byte empty headers.
            while slice.len() >= 4
                && (slice[0] & 0xF0) == 0x50
                && slice[1] == 0x2A
                && slice[2] == 0x4D
                && slice[3] == 0x18
            {
                skipped += 1;
                if skipped > MAX_SKIPPABLE_FRAMES {
                    return Err(Error::Malformed("too many zstd skippable frames".into()));
                }
                if slice.len() < 8 {
                    return Err(Error::Io("zstd: truncated skippable frame header".into()));
                }
                let len = u32::from_le_bytes([slice[4], slice[5], slice[6], slice[7]]) as usize;
                let end = 8usize
                    .checked_add(len)
                    .filter(|&e| e <= slice.len())
                    .ok_or_else(|| Error::Io("zstd: truncated skippable frame payload".into()))?;
                slice = &slice[end..];
            }
            if slice.is_empty() {
                break;
            }
            frames += 1;
            if frames > MAX_FRAMES {
                return Err(Error::Malformed("too many concatenated zstd frames".into()));
            }
            let remaining = limit.saturating_sub(out.len());
            let decoder = ruzstd::decoding::StreamingDecoder::new(&mut slice)
                .map_err(|e| Error::Io(format!("zstd: {e}")))?;
            decoder
                .take((remaining as u64).saturating_add(1))
                .read_to_end(&mut out)
                .map_err(|e| Error::Io(format!("zstd: {e}")))?;
            if out.len() > limit {
                return Err(Error::Io(format!("zstd: frame exceeds {limit} byte limit")));
            }
        }
        Ok(out)
    }
    #[cfg(not(feature = "fig-zstd"))]
    {
        let _ = (raw, limit);
        Err(Error::Io(
            "FIG Zstandard decompression is disabled in this kernel build".into(),
        ))
    }
}

fn zstd_decompress(raw: &[u8]) -> Result<Vec<u8>, Error> {
    zstd_decompress_bounded(raw, 256 << 20)
}

// ---------------------------------------------------------------------------
// .fig writer: re-encode the message against the file's own embedded schema.
// The embedded schema chunk travels verbatim, so a rewritten canvas.fig keeps
// the exact type table of its source. The message chunk is deflate-compressed
// (the reader accepts both zlib and zstd; external Figma tooling expects zstd,
// which needs a zstd encoder dependency and stays an explicit follow-up).
// ---------------------------------------------------------------------------

struct Writer(Vec<u8>);

impl Writer {
    fn byte(&mut self, b: u8) {
        self.0.push(b);
    }
    fn uint(&mut self, mut v: u64) {
        let mut buf = [0u8; 10];
        let mut len = 0;
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                buf[len] = b;
                len += 1;
                break;
            }
            buf[len] = b | 0x80;
            len += 1;
        }
        self.0.extend_from_slice(&buf[..len]);
    }
    fn int(&mut self, v: i64) {
        self.uint(((v << 1) ^ (v >> 63)) as u64);
    }
    fn uint64(&mut self, mut v: u64) {
        let mut buf = [0u8; 9];
        let mut len = 0;
        for _ in 0..8 {
            if v <= 0x7f {
                break;
            }
            buf[len] = ((v as u8) & 0x7f) | 0x80;
            len += 1;
            v >>= 7;
        }
        buf[len] = v as u8;
        len += 1;
        self.0.extend_from_slice(&buf[..len]);
    }
    fn int64(&mut self, v: i64) {
        self.uint64(((v << 1) ^ (v >> 63)) as u64);
    }
    fn float(&mut self, v: f64) {
        let bits = (v as f32).to_bits();
        if bits == 0 {
            self.byte(0);
            return;
        }
        let rotated = bits.rotate_left(9);
        if rotated & 0xff == 0 {
            // kiwi's lossy escape: a zero low byte decodes back as 0.0
            self.byte(0);
            return;
        }
        self.0.extend_from_slice(&rotated.to_le_bytes());
    }
    fn string(&mut self, s: &str) {
        self.0.extend_from_slice(s.as_bytes());
        self.byte(0);
    }
}

struct TypeEncodePlan<'a> {
    ordered: Vec<&'a FieldDef>,
    strict_names: Option<HashSet<&'a str>>,
    enum_ordinals: HashMap<&'a str, u64>,
    /// Message field name → index into `ordered`. Only built when every name
    /// in the type is unique, so a duplicate-name schema keeps the linear scan.
    message_index: Option<HashMap<&'a str, usize>>,
}

impl<'a> TypeEncodePlan<'a> {
    fn new(ty: &'a TypeDef, strict_fields: bool) -> Self {
        let mut ordered: Vec<&FieldDef> = ty.fields.iter().collect();
        // Stable sort matches the original per-value sort for equal ordinals.
        ordered.sort_by_key(|f| f.ordinal);
        let strict_names = (strict_fields && ty.kind != 0).then(|| {
            let mut names = HashSet::with_capacity(ordered.len());
            names.extend(ordered.iter().map(|f| f.name.as_str()));
            names
        });
        let enum_ordinals = if ty.kind == 0 {
            let mut members = HashMap::with_capacity(ordered.len());
            for f in &ordered {
                members.entry(f.name.as_str()).or_insert(f.ordinal);
            }
            members
        } else {
            HashMap::new()
        };
        let message_index = (ty.kind != 0 && ty.kind != 1).then(|| {
            let mut index = HashMap::with_capacity(ordered.len());
            for (position, f) in ordered.iter().enumerate() {
                if index.insert(f.name.as_str(), position).is_some() {
                    return None;
                }
            }
            Some(index)
        });
        Self {
            ordered,
            strict_names,
            enum_ordinals,
            message_index: message_index.flatten(),
        }
    }
}

struct EncodePlan<'a> {
    types: &'a [TypeDef],
    type_plans: Vec<TypeEncodePlan<'a>>,
}

impl<'a> EncodePlan<'a> {
    fn new(types: &'a [TypeDef], strict_fields: bool) -> Self {
        Self {
            types,
            type_plans: types
                .iter()
                .map(|ty| TypeEncodePlan::new(ty, strict_fields))
                .collect(),
        }
    }
}

fn encode_value(
    w: &mut Writer,
    plan: &EncodePlan<'_>,
    type_id: i64,
    array: bool,
    v: &Value,
) -> Result<(), Error> {
    if array {
        let items = v
            .as_array()
            .ok_or_else(|| Error::Malformed("expected array".into()))?;
        w.uint(items.len() as u64);
        for item in items {
            encode_value(w, plan, type_id, false, item)?;
        }
        return Ok(());
    }
    if type_id < 0 {
        match -type_id {
            1 => w.byte(u8::from(v.as_bool().unwrap_or(false))),
            2 => w.byte((v.as_i64().unwrap_or(0).rem_euclid(256)) as u8),
            3 => w.int(
                v.as_i64()
                    .ok_or_else(|| Error::Malformed("expected int".into()))?,
            ),
            4 => w.uint(
                v.as_u64()
                    .ok_or_else(|| Error::Malformed("expected uint".into()))?,
            ),
            7 => w.int64(
                v.as_i64()
                    .ok_or_else(|| Error::Malformed("expected int64".into()))?,
            ),
            8 => w.uint64(
                v.as_u64()
                    .ok_or_else(|| Error::Malformed("expected uint64".into()))?,
            ),
            5 => w.float(f64_value(v).unwrap_or(0.)),
            6 => w.string(
                v.as_str()
                    .ok_or_else(|| Error::Malformed("expected string".into()))?,
            ),
            other => return Err(Error::Malformed(format!("bad builtin {other}"))),
        }
        return Ok(());
    }
    let index = usize::try_from(type_id)
        .ok()
        .filter(|&index| index < plan.types.len())
        .ok_or_else(|| Error::Malformed(format!("type {type_id} out of range")))?;
    let ty = &plan.types[index];
    let type_plan = &plan.type_plans[index];
    if let Some(names) = type_plan.strict_names.as_ref() {
        let fields = v
            .as_object()
            .ok_or_else(|| Error::Malformed(format!("expected {}", ty.name)))?;
        if let Some(key) = fields.keys().find(|key| !names.contains(key.as_str())) {
            return Err(Error::Unsupported(format!(
                "FIG schema cannot encode {}.{key}",
                ty.name
            )));
        }
    }
    match ty.kind {
        0 => {
            let name = v.as_str().unwrap_or("");
            let ordinal = type_plan.enum_ordinals.get(name).copied().ok_or_else(|| {
                Error::Malformed(format!("enum member {name} not in {}", ty.name))
            })?;
            w.uint(ordinal);
        }
        1 => {
            for f in &type_plan.ordered {
                let value = v.get(&f.name).ok_or_else(|| {
                    Error::Malformed(format!("struct field {} missing in {}", f.name, ty.name))
                })?;
                encode_value(w, plan, f.type_id, f.array, value)?;
            }
        }
        _ => {
            // A message writes the fields its value actually carries, in schema
            // order. Indexing by the value's own keys avoids one lookup per
            // schema field for every node in the tree.
            if let (Some(index), Some(fields)) = (type_plan.message_index.as_ref(), v.as_object()) {
                let mut present: Vec<(usize, &Value)> =
                    Vec::with_capacity(fields.len().min(type_plan.ordered.len()));
                present.extend(
                    fields
                        .iter()
                        .filter_map(|(key, value)| index.get(key.as_str()).map(|&at| (at, value))),
                );
                // Distinct schema positions, so this reproduces the ordered walk.
                present.sort_unstable_by_key(|&(at, _)| at);
                for (at, value) in present {
                    let f = type_plan.ordered[at];
                    w.uint(f.ordinal);
                    encode_value(w, plan, f.type_id, f.array, value)?;
                }
            } else {
                for f in &type_plan.ordered {
                    if let Some(value) = v.get(&f.name) {
                        w.uint(f.ordinal);
                        encode_value(w, plan, f.type_id, f.array, value)?;
                    }
                }
            }
            w.uint(0);
        }
    }
    Ok(())
}

pub(super) fn encode_schema(types: &[TypeDef]) -> Vec<u8> {
    let mut w = Writer(Vec::new());
    w.uint(types.len() as u64);
    for ty in types {
        w.string(&ty.name);
        w.byte(ty.kind);
        w.uint(ty.fields.len() as u64);
        for f in &ty.fields {
            w.string(&f.name);
            w.int(if ty.kind == 0 { 0 } else { f.type_id });
            w.byte(u8::from(f.array));
            w.uint(f.ordinal);
        }
    }
    w.0
}

/// Encode a decoded canvas tree back into the kiwi message body.
pub fn encode_canvas_message(types: &[TypeDef], tree: &Value) -> Result<Vec<u8>, Error> {
    let root_id = types.iter().position(|t| t.name == "Message").unwrap_or(0) as i64;
    let plan = EncodePlan::new(types, false);
    let mut w = Writer(Vec::new());
    encode_value(&mut w, &plan, root_id, false, tree)?;
    Ok(w.0)
}

/// Re-encode `tree` into a canvas.fig binary that keeps the source file's
/// embedded schema chunk byte-for-byte. Trailing chunks pass through.
pub fn rewrite_canvas(original: &[u8], tree: &Value) -> Result<Vec<u8>, Error> {
    if original.len() < 16 || !is_fig_canvas_header(original) {
        return Err(Error::NotAFig("canvas.fig magic missing".into()));
    }
    let header = &original[..8];
    let version = u32::from_le_bytes([original[8], original[9], original[10], original[11]]);
    let segment = |p: &mut usize| -> Result<&[u8], Error> {
        let size = u32::from_le_bytes(
            original
                .get(*p..*p + 4)
                .and_then(|s| s.try_into().ok())
                .ok_or_else(|| Error::Malformed("segment header".into()))?,
        ) as usize;
        *p += 4;
        let raw = original
            .get(*p..*p + size)
            .ok_or_else(|| Error::Malformed("segment body".into()))?;
        *p += size;
        Ok(raw)
    };
    let mut p = 12usize;
    let schema_raw = segment(&mut p)?;
    let _message_raw = segment(&mut p)?;
    let schema_data = if is_zstd_stream(schema_raw) {
        zstd_decompress(schema_raw)?
    } else {
        zlib_inflate(schema_raw)?
    };
    let types = parse_schema(&schema_data)?;
    if types.is_empty() {
        return Err(Error::Malformed("empty schema".into()));
    }
    let message = encode_canvas_message(&types, tree)?;
    let mut out = Vec::with_capacity(original.len());
    out.extend_from_slice(header);
    out.extend_from_slice(&version.to_le_bytes());
    out.extend_from_slice(&(schema_raw.len() as u32).to_le_bytes());
    out.extend_from_slice(schema_raw);
    let deflated = miniz_oxide::deflate::compress_to_vec(&message, 6);
    out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
    out.extend_from_slice(&deflated);
    out.extend_from_slice(&original[p..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_kiwi_primitives() {
        let mut r = Reader {
            b: &[0xAC, 0x02],
            p: 0,
        };
        assert_eq!(r.uint().unwrap(), 300);
    }

    #[test]
    fn rejects_bad_magic() {
        assert!(matches!(
            decode_canvas(b"not-kiwi-at-all!!"),
            Err(Error::NotAFig(_))
        ));
    }

    fn push_uvar(out: &mut Vec<u8>, mut value: u64) {
        loop {
            let byte = (value & 0x7f) as u8;
            value >>= 7;
            if value == 0 {
                out.push(byte);
                return;
            }
            out.push(byte | 0x80);
        }
    }

    fn field_def(name: &str, type_id: i64, array: bool, ordinal: u64) -> FieldDef {
        FieldDef {
            name: name.into(),
            type_id,
            array,
            ordinal,
        }
    }

    fn item_message_types() -> Vec<TypeDef> {
        vec![
            TypeDef {
                name: "Item".into(),
                kind: 2,
                fields: vec![field_def("values", -4, true, 1)],
            },
            TypeDef {
                name: "Message".into(),
                kind: 2,
                fields: vec![
                    field_def("items", 0, true, 1),
                    field_def("tail", -4, true, 2),
                ],
            },
        ]
    }

    /// Many message elements whose combined reads exceed one segment, each
    /// element well under the segment ceiling, plus a following field.
    #[test]
    fn segmented_message_array_keeps_every_element_and_the_following_field() {
        let types = item_message_types();
        let items = 2_900u64;
        let values = 700u64;
        let mut bytes = Vec::with_capacity((items * (values + 4) + 16) as usize);
        push_uvar(&mut bytes, 1);
        push_uvar(&mut bytes, items);
        for index in 0..items {
            push_uvar(&mut bytes, 1);
            push_uvar(&mut bytes, values);
            for _ in 0..values {
                push_uvar(&mut bytes, index + 1);
            }
            push_uvar(&mut bytes, 0);
        }
        push_uvar(&mut bytes, 2);
        push_uvar(&mut bytes, 3);
        bytes.extend_from_slice(&[9, 8, 7]);
        push_uvar(&mut bytes, 0);
        let mut reader = Reader { b: &bytes, p: 0 };
        let value = decode_value(&mut reader, &types, 1, false).unwrap();
        assert_eq!(reader.p, bytes.len());
        let decoded = value["items"].as_array().unwrap();
        assert_eq!(decoded.len(), items as usize);
        assert_eq!(
            decoded[0]["values"].as_array().unwrap().len(),
            values as usize
        );
        assert_eq!(decoded[0]["values"][0], Value::from(1));
        assert_eq!(
            decoded[items as usize - 1]["values"][values as usize - 1],
            Value::from(items)
        );
        assert_eq!(
            value["tail"].as_array().unwrap(),
            &vec![Value::from(9), Value::from(8), Value::from(7)]
        );
        // 2_900 messages × (1 message read + 700 uint reads) exceeds one segment.
        assert!(1 + items * (1 + values) > u64::from(FIG_SEGMENT_WORK));
    }

    #[test]
    fn one_struct_over_the_segment_budget_still_rejects() {
        let mut fields = Vec::new();
        for index in 0..11 {
            fields.push(field_def(&format!("column{index}"), -4, true, index));
        }
        let types = vec![
            TypeDef {
                name: "Heavy".into(),
                kind: 1,
                fields,
            },
            TypeDef {
                name: "Item".into(),
                kind: 2,
                fields: vec![field_def("payload", 0, false, 1)],
            },
            TypeDef {
                name: "Message".into(),
                kind: 2,
                fields: vec![field_def("items", 1, true, 1)],
            },
        ];
        let columns = 190_000u64;
        let mut bytes = Vec::new();
        push_uvar(&mut bytes, 1);
        push_uvar(&mut bytes, 1);
        push_uvar(&mut bytes, 1);
        for _ in 0..11 {
            push_uvar(&mut bytes, columns);
            bytes.extend(std::iter::repeat(1u8).take(columns as usize));
        }
        push_uvar(&mut bytes, 0);
        push_uvar(&mut bytes, 0);
        let mut reader = Reader { b: &bytes, p: 0 };
        let error = decode_value(&mut reader, &types, 2, false).unwrap_err();
        assert!(work_budget(&error), "{error}");
        assert_eq!(FIG_SEGMENT_WORK, 2_000_000);
    }

    #[test]
    fn decode_depth_limit_still_rejects_and_the_maximum_depth_decodes() {
        let types = vec![TypeDef {
            name: "Message".into(),
            kind: 2,
            fields: vec![field_def("child", 0, false, 1)],
        }];
        let mut allowed = vec![1u8; FIG_MAX_DEPTH as usize];
        allowed.extend(std::iter::repeat(0u8).take(FIG_MAX_DEPTH as usize + 1));
        let mut reader = Reader { b: &allowed, p: 0 };
        decode_value(&mut reader, &types, 0, false).unwrap();
        assert_eq!(reader.p, allowed.len());
        let mut too_deep = vec![1u8; FIG_MAX_DEPTH as usize + 1];
        too_deep.push(0);
        let mut reader = Reader { b: &too_deep, p: 0 };
        let error = decode_value(&mut reader, &types, 0, false).unwrap_err();
        assert!(
            matches!(error, Error::Malformed(ref message) if message == FIG_DEPTH),
            "{error}"
        );
    }

    #[test]
    fn positive_infinity_float_is_preserved_instead_of_becoming_zero() {
        let types = vec![TypeDef {
            name: "Message".into(),
            kind: 2,
            fields: vec![field_def("value", -5, false, 1)],
        }];
        let mut bytes = Vec::new();
        push_uvar(&mut bytes, 1);
        bytes.extend_from_slice(&f32::INFINITY.to_bits().rotate_left(9).to_le_bytes());
        push_uvar(&mut bytes, 0);
        let mut reader = Reader { b: &bytes, p: 0 };
        let value = decode_value(&mut reader, &types, 0, false).unwrap();
        assert_eq!(value["value"], Value::String("+Infinity".into()));
        assert_eq!(f64_of(Some(&value), "value"), f64::INFINITY);
    }

    #[test]
    fn byte_arrays_do_not_consume_the_segment_per_byte_and_overlong_arrays_reject() {
        let types = vec![TypeDef {
            name: "Message".into(),
            kind: 2,
            fields: vec![field_def("blob", -2, true, 1)],
        }];
        let count = FIG_SEGMENT_WORK as usize + 1;
        let mut bytes = Vec::with_capacity(count + 8);
        push_uvar(&mut bytes, 1);
        push_uvar(&mut bytes, count as u64);
        bytes.resize(bytes.len() + count, 0);
        push_uvar(&mut bytes, 0);
        let mut reader = Reader { b: &bytes, p: 0 };
        let value = decode_value(&mut reader, &types, 0, false).unwrap();
        assert_eq!(value["blob"].as_array().unwrap().len(), count);
        let mut too_many = Vec::new();
        push_uvar(&mut too_many, 1);
        push_uvar(&mut too_many, FIG_MAX_ARRAY + 1);
        let mut reader = Reader { b: &too_many, p: 0 };
        let uints = vec![TypeDef {
            name: "Message".into(),
            kind: 2,
            fields: vec![field_def("values", -4, true, 1)],
        }];
        let error = decode_value(&mut reader, &uints, 0, false).unwrap_err();
        assert!(
            matches!(error, Error::Malformed(ref message) if message == "array too large"),
            "{error}"
        );
    }

    // ---------------- float wire format ----------------

    #[test]
    fn varfloat_decodes_with_kiwi_rotation() {
        // 3.0: f32 bits 0x40400000; kiwi writeVarFloat rotates left by 9
        // → 0x80000080 → wire bytes 80 00 00 80 (verified against
        // kiwi-schema's ByteBuffer.writeVarFloat/readVarFloat pair)
        let mut r = Reader {
            b: &[0x80, 0x00, 0x00, 0x80],
            p: 0,
        };
        assert_eq!(r.float().unwrap(), 3.0);
    }

    #[test]
    fn varfloat_zero_is_single_byte() {
        let mut r = Reader {
            b: &[0x00, 0x81],
            p: 0,
        };
        assert_eq!(r.float().unwrap(), 0.0);
    }

    #[test]
    fn real_world_color_value_decodes() {
        // 0.8509804010391235 as f32 (a real fill from the native fixture)
        let mut w = Writer(Vec::new());
        w.float(0.8509804010391235);
        let mut r = Reader { b: &w.0, p: 0 };
        assert!((r.float().unwrap() - 0.8509804).abs() < 1e-6);
    }

    #[test]
    fn issue_2032_parse_schema_rejects_huge_type_and_field_counts() {
        // 0xffffffffffff0f encodes > 2^40 types in a 7-byte varint.
        let huge_types = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f];
        let err = parse_schema(&huge_types).expect_err("huge type count must fail closed");
        assert!(
            matches!(err, Error::Malformed(_)),
            "expected Malformed for huge type count, got {err:?}"
        );
        // 1 type named "A" (kind=2=MESSAGE) with a huge field count varint.
        let huge_fields = [1u8, b'A', 0, 2, 0xff, 0xff, 0xff, 0xff, 0x0f];
        let err = parse_schema(&huge_fields).expect_err("huge field count must fail closed");
        assert!(
            matches!(err, Error::Malformed(_)),
            "expected Malformed for huge field count, got {err:?}"
        );
    }

    #[test]
    fn issue_r13_schema_type_id_never_truncates_on_32_bit() {
        fn varint(mut value: u64, out: &mut Vec<u8>) {
            loop {
                let mut byte = (value & 0x7f) as u8;
                value >>= 7;
                if value != 0 {
                    byte |= 0x80
                }
                out.push(byte);
                if value == 0 {
                    break;
                }
            }
        }
        // One STRUCT type with one field; the field type is a zigzag varint.
        fn schema_with_encoded_type(encoded: u64) -> Vec<u8> {
            let mut bytes = vec![1u8, b'A', 0, 1];
            varint(1, &mut bytes);
            bytes.extend_from_slice(b"x\0");
            varint(encoded, &mut bytes);
            bytes.push(0);
            varint(1, &mut bytes);
            bytes
        }
        let valid = parse_schema(&schema_with_encoded_type(0));
        assert!(valid.is_ok(), "valid schema rejected: {valid:?}");
        // 9 decodes to -5, a kiwi builtin (float), which must stay legal.
        let builtin = parse_schema(&schema_with_encoded_type(9));
        assert!(builtin.is_ok(), "builtin schema rejected: {builtin:?}");
        for encoded in [2, (u64::from(u32::MAX) + 4) << 1] {
            let err = parse_schema(&schema_with_encoded_type(encoded))
                .expect_err("out-of-range schema type id must fail closed");
            assert!(
                matches!(err, Error::Malformed(_)),
                "expected Malformed for encoded type id {encoded}, got {err:?}"
            );
        }
    }

    #[test]
    fn issue_2817_2818_ecosystem_headers_zlib_and_skippable_zstd() {
        let types = item_message_types();
        let schema = encode_schema(&types);
        let tree = serde_json::json!({ "items": [{ "values": [1, 2, 3] }] });
        let message = encode_canvas_message(&types, &tree).unwrap();
        let schema_zlib = miniz_oxide::deflate::compress_to_vec_zlib(&schema, 6);
        let msg_zlib = miniz_oxide::deflate::compress_to_vec_zlib(&message, 6);
        for header in FIG_CANVAS_HEADERS {
            let mut canvas = Vec::new();
            canvas.extend_from_slice(header);
            canvas.extend_from_slice(&106u32.to_le_bytes());
            canvas.extend_from_slice(&(schema_zlib.len() as u32).to_le_bytes());
            canvas.extend_from_slice(&schema_zlib);
            canvas.extend_from_slice(&(msg_zlib.len() as u32).to_le_bytes());
            canvas.extend_from_slice(&msg_zlib);
            let decoded = decode_canvas(&canvas).expect("ecosystem header + zlib must decode");
            assert_eq!(decoded, tree);
            let rewritten = rewrite_canvas(&canvas, &tree).expect("rewrite must preserve header");
            assert_eq!(&rewritten[..8], header);
            assert_eq!(decode_canvas(&rewritten).unwrap(), tree);
        }

        // Skippable Zstd frame (0x184D2A50) followed by raw-block Zstd frame.
        #[cfg(feature = "fig-zstd")]
        {
            fn zstd_raw_frame(payload: &[u8]) -> Vec<u8> {
                let mut f = vec![0x28, 0xB5, 0x2F, 0xFD, 0x20, payload.len() as u8];
                let block_hdr = ((payload.len() as u32) << 3) | 1; // last=1, type=0 (raw)
                f.push((block_hdr & 0xff) as u8);
                f.push(((block_hdr >> 8) & 0xff) as u8);
                f.push(((block_hdr >> 16) & 0xff) as u8);
                f.extend_from_slice(payload);
                f
            }
            let mut stream = Vec::new();
            stream.extend_from_slice(&0x184D_2A50u32.to_le_bytes());
            stream.extend_from_slice(&3u32.to_le_bytes());
            stream.extend_from_slice(b"abc");
            stream.extend_from_slice(&zstd_raw_frame(&schema));
            assert!(is_zstd_stream(&stream));
            assert_eq!(zstd_decompress(&stream).unwrap(), schema);

            // Multi-frame concatenated Zstd stream + hard byte ceiling enforcement.
            let mut multi = zstd_raw_frame(&message[..2]);
            multi.extend_from_slice(&zstd_raw_frame(&message[2..]));
            assert_eq!(zstd_decompress(&multi).unwrap(), message);

            let payload = b"Futureox-Zstd-Streaming-Test-Payload!";
            let bounded = zstd_raw_frame(payload);
            assert_eq!(zstd_decompress_bounded(&bounded, 64).unwrap(), payload);
            let err = zstd_decompress_bounded(&bounded, 16).unwrap_err();
            assert!(format!("{err:?}").contains("exceeds 16 byte limit"));
        }
    }

    #[test]
    fn encode_plan_preserves_stable_field_order_enum_lookup_and_strict_errors() {
        let types = vec![
            TypeDef {
                name: "Choice".into(),
                kind: 0,
                fields: vec![field_def("B", 0, false, 0), field_def("A", 0, false, 1)],
            },
            TypeDef {
                name: "Message".into(),
                kind: 2,
                fields: vec![
                    field_def("second", -4, false, 1),
                    field_def("first", -4, false, 1),
                    field_def("choice", 0, false, 2),
                ],
            },
        ];
        let tree = serde_json::json!({"second": 1, "first": 2, "choice": "A"});
        let message = encode_canvas_message(&types, &tree).unwrap();
        // Equal ordinals keep schema order: second, first, then enum choice A.
        assert_eq!(message, vec![1, 1, 1, 2, 2, 1, 0]);

        let plan = EncodePlan::new(&types, true);
        let mut w = Writer(Vec::new());
        let invalid = serde_json::json!({"second": 1, "first": 2, "zzz": 9, "aaa": 8});
        let err = encode_value(&mut w, &plan, 1, false, &invalid).unwrap_err();
        assert!(
            matches!(err, Error::Unsupported(ref message) if message == "FIG schema cannot encode Message.aaa")
        );
        assert!(w.0.is_empty());

        let invalid = serde_json::json!({"second": 1, "first": 2, "choice": "C"});
        let err = encode_value(&mut w, &plan, 1, false, &invalid).unwrap_err();
        assert!(
            matches!(err, Error::Malformed(ref message) if message == "enum member C not in Choice")
        );
    }

    #[test]
    fn decode_canvas_with_blobs_extracts_binary_blobs_without_json_inflation() {
        for blob_kind in [1u8, 2u8] {
            let types = vec![
                TypeDef {
                    name: "Blob".into(),
                    kind: blob_kind,
                    fields: vec![field_def("bytes", -2, true, 1)],
                },
                TypeDef {
                    name: "Message".into(),
                    kind: 2,
                    fields: vec![
                        field_def("blobs", 0, true, 1),
                        field_def("name", -6, false, 2),
                    ],
                },
            ];
            let payload_a: Vec<u8> = (0u8..64).collect();
            let payload_b: Vec<u8> = vec![0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0xFF];
            let tree = serde_json::json!({
                "blobs": [
                    {"bytes": payload_a},
                    {"bytes": payload_b},
                ],
                "name": "kiwi-fast",
            });
            let schema_bytes = encode_schema(&types);
            let msg_bytes = encode_canvas_message(&types, &tree).unwrap();
            let mut fig = Vec::new();
            fig.extend_from_slice(b"fig-kiwi");
            fig.extend_from_slice(&48u32.to_le_bytes());
            let comp_schema = miniz_oxide::deflate::compress_to_vec(&schema_bytes, 6);
            let comp_msg = miniz_oxide::deflate::compress_to_vec(&msg_bytes, 6);
            fig.extend_from_slice(&(comp_schema.len() as u32).to_le_bytes());
            fig.extend_from_slice(&comp_schema);
            fig.extend_from_slice(&(comp_msg.len() as u32).to_le_bytes());
            fig.extend_from_slice(&comp_msg);

            let legacy = decode_canvas(&fig).unwrap();
            let (streamed, blobs) = decode_canvas_with_blobs(&fig).unwrap();
            assert_eq!(blobs, vec![payload_a, payload_b], "blob kind {blob_kind}");
            assert_eq!(streamed["name"], legacy["name"]);
            if blob_kind == 1 {
                assert!(streamed["blobs"][0].is_null());
                assert!(streamed["blobs"][1].is_null());
            } else {
                assert!(streamed["blobs"][0]["bytes"].is_null());
                assert!(streamed["blobs"][1]["bytes"].is_null());
            }
        }
    }
}
