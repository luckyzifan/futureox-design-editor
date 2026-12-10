//! Native Figma `.fig` import — a Rust reader for the `.fig` container,
//! following the semantics of the public `fig2sketch`/`figformat` reader
//! stack.
//!
//! Pipeline: `.fig` zip → `canvas.fig` (self-describing Kiwi binary:
//! "fig-kiwi" magic + versioned schema + zlib/zstd payload) → `NODE_CHANGES`
//! message → parent/child tree assembly → kernel [`Document`].
//!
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
mod components;
mod document;
mod export;
mod text_indices;
mod properties;
mod singular;
mod spatial;
pub(crate) mod weight;
pub(crate) mod face;
pub use export::{export_fig, export_fig_page};
pub use spatial::fig_spatial_from_json;
#[cfg(target_arch = "wasm32")]
pub(crate) use export::export_fig_owned;
#[cfg(target_arch = "wasm32")]
pub(crate) use singular::{singular_container_decision, SingularRequest};

use crate::math::Transform;
use crate::scene::{Document, Effect, Node, Page, Paint, Stroke};
use crate::stroke::Marker;
use serde_json::Value;
use std::collections::BTreeMap;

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
        let v = *self.b.get(self.p).ok_or(Error::Malformed("eof".into()))?;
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
        let end = self.b[self.p..]
            .iter()
            .position(|&c| c == 0)
            .map(|i| self.p + i)
            .ok_or(Error::Malformed("unterminated string".into()))?;
        let s = String::from_utf8(self.b[self.p..end].to_vec())
            .map_err(|_| Error::Malformed("bad utf8".into()))?;
        self.p = end + 1;
        Ok(s)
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
            fields.push(FieldDef {
                name: r.string()?,
                type_id: r.int()?,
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

fn decode_value(
    r: &mut Reader<'_>,
    types: &[TypeDef],
    type_id: i64,
    array: bool,
) -> Result<Value, Error> {
    decode_value_limited(r, types, type_id, array, &mut DecodeBudget { work: 0 }, 0)
}

fn decode_value_limited(
    r: &mut Reader<'_>,
    types: &[TypeDef],
    type_id: i64,
    array: bool,
    budget: &mut DecodeBudget,
    depth: u32,
) -> Result<Value, Error> {
    if array {
        return decode_array(r, types, type_id, budget, depth);
    }
    charge(budget, depth)?;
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
    let ty = usize::try_from(type_id)
        .ok()
        .and_then(|i| types.get(i))
        .ok_or_else(|| Error::Malformed(format!("type {type_id} out of range")))?;
    match ty.kind {
        0 => {
            // enum: uvarint → member name
            let v = r.uint()?;
            let name = ty
                .fields
                .iter()
                .find(|f| f.ordinal == v)
                .map(|f| f.name.clone())
                .unwrap_or_else(|| format!("{v}"));
            Ok(Value::from(name))
        }
        1 => {
            // Struct fields stay in one segment. A struct is one value, so a
            // single over-budget struct still rejects instead of being split.
            let mut map = serde_json::Map::new();
            for f in &ty.fields {
                map.insert(
                    f.name.clone(),
                    decode_value_limited(
                        r,
                        types,
                        f.type_id,
                        f.array,
                        budget,
                        depth.saturating_add(1),
                    )?,
                );
            }
            Ok(Value::Object(map))
        }
        _ => decode_message(r, types, ty, budget, depth),
    }
}

fn decode_array(
    r: &mut Reader<'_>,
    types: &[TypeDef],
    type_id: i64,
    budget: &mut DecodeBudget,
    element_depth: u32,
) -> Result<Value, Error> {
    let count = r.uint()?;
    let bytes = type_id == -2;
    if count > FIG_MAX_BYTES || (!bytes && count > FIG_MAX_ARRAY) {
        return Err(Error::Malformed("array too large".into()));
    }
    let count = count as usize;
    if bytes {
        let end = r
            .p
            .checked_add(count)
            .filter(|end| *end <= r.b.len())
            .ok_or_else(|| Error::Malformed("eof".into()))?;
        let items = r.b[r.p..end]
            .iter()
            .map(|byte| Value::from(i64::from(*byte)))
            .collect();
        r.p = end;
        return Ok(Value::Array(items));
    }
    let message = type_id >= 0
        && types
            .get(type_id as usize)
            .is_some_and(|ty| ty.kind != 0 && ty.kind != 1);
    let mut items = Vec::with_capacity(count.min(1 << 20));
    for _ in 0..count {
        if !message {
            items.push(decode_value_limited(
                r, types, type_id, false, budget, element_depth,
            )?);
            continue;
        }
        let at = r.p;
        let spent = budget.work;
        match decode_value_limited(r, types, type_id, false, budget, element_depth) {
            Ok(value) => items.push(value),
            Err(err) if work_budget(&err) && spent > 0 => {
                r.p = at;
                budget.work = 0;
                items.push(decode_value_limited(
                    r, types, type_id, false, budget, element_depth,
                )?);
            }
            Err(err) => return Err(err),
        }
    }
    Ok(Value::Array(items))
}

fn decode_message(
    r: &mut Reader<'_>,
    types: &[TypeDef],
    ty: &TypeDef,
    budget: &mut DecodeBudget,
    depth: u32,
) -> Result<Value, Error> {
    let mut map = serde_json::Map::new();
    loop {
        let tag_at = r.p;
        let spent = budget.work;
        let fid = r.uint()?;
        if fid == 0 {
            break;
        }
        let Some(field) = ty.fields.iter().find(|f| f.ordinal == fid) else {
            return Err(Error::Malformed(format!("field {fid} not in {}", ty.name)));
        };
        let child_depth = depth.saturating_add(1);
        let spacing = ty.name == "NodeChange"
            && field.name == "stackCounterSpacing"
            && field.type_id == -5
            && !field.array;
        let type_id = field.type_id;
        let is_array = field.array;
        let read_field = |r: &mut Reader, budget: &mut DecodeBudget| -> Result<Value, Error> {
            if spacing {
                // Same one-read charge as any other scalar field.
                charge(budget, child_depth)?;
                    let gap = r.float()?;
                    if gap.is_infinite() {
                        return Err(Error::Malformed("Infinite stackCounterSpacing".into()));
                    }
                    // Kiwi encodes an inherited wrap gap as NaN. JSON has no NaN;
                    // preserve that one sentinel without accepting infinite spacing.
                    return Ok(json_float(gap));
            }
            decode_value_limited(r, types, type_id, is_array, budget, child_depth)
        };
        match read_field(r, budget) {
            Ok(value) => {
                map.insert(field.name.clone(), value);
            }
            Err(err) if work_budget(&err) && spent > 0 => {
                r.p = tag_at;
                budget.work = 0;
                let retried = r.uint()?;
                if retried != fid {
                    return Err(Error::Malformed(format!(
                        "field {fid} retry saw {retried} in {}",
                        ty.name
                    )));
                }
                map.insert(field.name.clone(), read_field(r, budget)?);
            }
            Err(err) => return Err(err),
        }
    }
    Ok(Value::Object(map))
}

/// Decode `canvas.fig` bytes (Kiwi stream) into a JSON value tree.
pub fn decode_canvas(data: &[u8]) -> Result<Value, Error> {
    if data.len() < 16 || &data[..8] != b"fig-kiwi" {
        return Err(Error::NotAFig("canvas.fig magic missing".into()));
    }
    let version = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
    if version < 15 {
        return Err(Error::Unsupported(format!(
            ".fig version {version} older than minimum supported (15)"
        )));
    }
    if version > 106 {
        // figformat/kiwi.py only warns above MAX_SUPPORTED_VERSION: newer
        // files usually decode with degraded coverage
        eprintln!("[fig] version {version} newer than tested (106); decoding anyway");
    }
    let mut p = 12usize;
    let seg = |p: &mut usize| -> Result<Vec<u8>, Error> {
        let size = u32::from_le_bytes(
            data.get(*p..*p + 4)
                .and_then(|s| s.try_into().ok())
                .ok_or(Error::Malformed("segment header".into()))?,
        ) as usize;
        *p += 4;
        let raw = data
            .get(*p..*p + size)
            .ok_or(Error::Malformed("segment body".into()))?
            .to_vec();
        *p += size;
        if raw.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
            zstd_decompress(&raw)
        } else {
            zlib_inflate(&raw)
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
    decode_value(
        &mut Reader {
            b: &data_blob,
            p: 0,
        },
        &types,
        root_id,
        false,
    )
}

fn zlib_inflate(raw: &[u8]) -> Result<Vec<u8>, Error> {
    miniz_oxide::inflate::decompress_to_vec_with_limit(raw, 256 << 20)
        .map_err(|e| Error::Io(format!("inflate: {e:?}")))
}

/// Decompress a `.fig` message chunk with a hard output ceiling (the zlib
/// path has always been capped; ruzstd <0.9.1 plus an unbounded read was the
/// RUSTSEC-2026-0344 decompression-bomb window). The decoder writes into a
/// caller-sized buffer, so a tiny input can never allocate past the cap.
fn zstd_decompress(raw: &[u8]) -> Result<Vec<u8>, Error> {
    use ruzstd::decoding::FrameDecoder;
    const LIMIT: usize = 256 << 20;
    let mut decoder = FrameDecoder::new();
    let mut capacity = 1usize << 20;
    loop {
        let mut out = vec![0u8; capacity];
        match decoder.decode_all(raw, &mut out) {
            Ok(written) => {
                out.truncate(written);
                return Ok(out);
            }
            Err(ruzstd::decoding::errors::FrameDecoderError::TargetTooSmall) if capacity < LIMIT => {
                capacity = (capacity * 2).min(LIMIT);
            }
            Err(e) => return Err(Error::Io(format!("zstd: {e}"))),
        }
    }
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
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                self.byte(b);
                return;
            }
            self.byte(b | 0x80);
        }
    }
    fn int(&mut self, v: i64) {
        self.uint(((v << 1) ^ (v >> 63)) as u64);
    }
    fn uint64(&mut self, mut v: u64) {
        for _ in 0..8 {
            if v <= 0x7f {
                break;
            }
            self.byte(((v as u8) & 0x7f) | 0x80);
            v >>= 7;
        }
        self.byte(v as u8);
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
        self.byte((rotated & 0xff) as u8);
        self.byte(((rotated >> 8) & 0xff) as u8);
        self.byte(((rotated >> 16) & 0xff) as u8);
        self.byte(((rotated >> 24) & 0xff) as u8);
    }
    fn string(&mut self, s: &str) {
        self.0.extend_from_slice(s.as_bytes());
        self.byte(0);
    }
}

fn encode_value(
    w: &mut Writer,
    types: &[TypeDef],
    type_id: i64,
    array: bool,
    v: &Value,
    strict_fields: bool,
) -> Result<(), Error> {
    if array {
        let items = v
            .as_array()
            .ok_or_else(|| Error::Malformed("expected array".into()))?;
        w.uint(items.len() as u64);
        for item in items {
            encode_value(w, types, type_id, false, item, strict_fields)?;
        }
        return Ok(());
    }
    if type_id < 0 {
        match -type_id {
            1 => w.byte(u8::from(v.as_bool().unwrap_or(false))),
            2 => w.byte((v.as_i64().unwrap_or(0).rem_euclid(256)) as u8),
            3 => w.int(v.as_i64().ok_or_else(|| Error::Malformed("expected int".into()))?),
            4 => w.uint(v.as_u64().ok_or_else(|| Error::Malformed("expected uint".into()))?),
            7 => w.int64(v.as_i64().ok_or_else(|| Error::Malformed("expected int64".into()))?),
            8 => w.uint64(v.as_u64().ok_or_else(|| Error::Malformed("expected uint64".into()))?),
            5 => w.float(f64_value(v).unwrap_or(0.)),
            6 => w.string(v.as_str().ok_or_else(|| Error::Malformed("expected string".into()))?),
            other => return Err(Error::Malformed(format!("bad builtin {other}"))),
        }
        return Ok(());
    }
    let ty = types
        .get(type_id as usize)
        .ok_or_else(|| Error::Malformed(format!("type {type_id} out of range")))?;
    if strict_fields && ty.kind != 0 {
        let fields = v.as_object().ok_or_else(|| Error::Malformed(format!("expected {}", ty.name)))?;
        if let Some(key) = fields.keys().find(|key| !ty.fields.iter().any(|f| &f.name == *key)) {
            return Err(Error::Unsupported(format!("FIG schema cannot encode {}.{key}", ty.name)));
        }
    }
    let mut ordered: Vec<&FieldDef> = ty.fields.iter().collect();
    ordered.sort_by_key(|f| f.ordinal);
    match ty.kind {
        0 => {
            let name = v.as_str().unwrap_or("");
            let ordinal = ordered
                .iter()
                .find(|f| f.name == name)
                .map(|f| f.ordinal)
                .ok_or_else(|| Error::Malformed(format!("enum member {name} not in {}", ty.name)))?;
            w.uint(ordinal);
        }
        1 => {
            for f in ordered {
                let value = v
                    .get(&f.name)
                    .ok_or_else(|| Error::Malformed(format!("struct field {} missing in {}", f.name, ty.name)))?;
                encode_value(w, types, f.type_id, f.array, value, strict_fields)?;
            }
        }
        _ => {
            for f in ordered {
                if let Some(value) = v.get(&f.name) {
                    w.uint(f.ordinal);
                    encode_value(w, types, f.type_id, f.array, value, strict_fields)?;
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
    let root_id = types
        .iter()
        .position(|t| t.name == "Message")
        .unwrap_or(0) as i64;
    let mut w = Writer(Vec::new());
    encode_value(&mut w, types, root_id, false, tree, false)?;
    Ok(w.0)
}

/// Re-encode `tree` into a canvas.fig binary that keeps the source file's
/// embedded schema chunk byte-for-byte. Trailing chunks pass through.
pub fn rewrite_canvas(original: &[u8], tree: &Value) -> Result<Vec<u8>, Error> {
    if original.len() < 16 || &original[..8] != b"fig-kiwi" {
        return Err(Error::NotAFig("canvas.fig magic missing".into()));
    }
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
    let schema_raw = segment(&mut p)?.to_vec();
    let _message_raw = segment(&mut p)?;
    let schema_data = if schema_raw.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
        zstd_decompress(&schema_raw)?
    } else {
        zlib_inflate(&schema_raw)?
    };
    let types = parse_schema(&schema_data)?;
    if types.is_empty() {
        return Err(Error::Malformed("empty schema".into()));
    }
    let message = encode_canvas_message(&types, tree)?;
    let mut out = Vec::with_capacity(original.len());
    out.extend_from_slice(b"fig-kiwi");
    out.extend_from_slice(&version.to_le_bytes());
    out.extend_from_slice(&(schema_raw.len() as u32).to_le_bytes());
    out.extend_from_slice(&schema_raw);
    let deflated = miniz_oxide::deflate::compress_to_vec(&message, 6);
    out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
    out.extend_from_slice(&deflated);
    out.extend_from_slice(&original[p..]);
    Ok(out)
}

/// Full `.fig` rewrite: decode, re-encode the canvas message against the
/// file's own schema, and rebuild the bundle with every other entry verbatim.
/// This closes a byte-level FIG round trip through this codec without a
/// document-model mapping; `import_fig_native` on the output must reproduce
/// the same document.
pub fn rewrite_fig(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let (tree, _, _) = read_fig(bytes)?;
    if bytes.starts_with(b"fig-kiwi") {
        return rewrite_canvas(bytes, &tree);
    }
    let files = crate::interop::read_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))?;
    let canvas = files
        .get("canvas.fig")
        .ok_or_else(|| Error::NotAFig("canvas.fig missing".into()))?;
    let rewritten = rewrite_canvas(canvas, &tree)?;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in &files {
        let payload = if name == "canvas.fig" { &rewritten } else { data };
        zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())
            .map_err(|e| Error::Io(e.to_string()))?;
        std::io::Write::write_all(&mut zip, payload).map_err(|e| Error::Io(e.to_string()))?;
    }
    Ok(zip
        .finish()
        .map_err(|e| Error::Io(e.to_string()))?
        .into_inner())
}

// ---------------------------------------------------------------------------
// .fig container
// ---------------------------------------------------------------------------

/// Read a `.fig` bundle: returns the decoded canvas tree and the raw image
/// blobs (zip `images/` entries + kiwi `blobs` payload), keyed by sha1 name.
#[allow(clippy::type_complexity)]
pub fn read_fig(bytes: &[u8]) -> Result<(Value, BTreeMap<String, Vec<u8>>, Vec<Vec<u8>>), Error> {
    let (tree, images, blobs, _) = parse_fig_archive(bytes)?;
    Ok((tree, images, blobs))
}

type FigArchive = (Value, BTreeMap<String, Vec<u8>>, Vec<Vec<u8>>, Option<String>);
fn parse_fig_archive(bytes: &[u8]) -> Result<FigArchive, Error> {
    let files = if bytes.starts_with(b"fig-kiwi") {
        BTreeMap::from([("canvas.fig".into(), bytes.to_vec())])
    } else { crate::interop::read_zip_public(bytes).map_err(|e| Error::Io(e.to_string()))? };
    let name = files.get("meta.json").filter(|bytes| bytes.len() <= 64 * 1024)
        .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
        .and_then(|meta| meta["file_name"].as_str().filter(|name|
            !name.trim().is_empty() && name.encode_utf16().count() <= 200).map(str::to_owned));
    let canvas = files
        .get("canvas.fig")
        .ok_or(Error::NotAFig("canvas.fig missing".into()))?;
    let tree = decode_canvas(canvas)?;
    let mut images = BTreeMap::new();
    for (name, data) in &files {
        if let Some(id) = name.strip_prefix("images/") {
            images.insert(id.to_string(), data.clone());
        }
    }
    // kiwi blobs: {bytes: [u8]} entries carrying vector networks etc.
    let mut kiwi_blobs = Vec::new();
    if let Some(blobs) = tree.get("blobs").and_then(Value::as_array) {
        for blob in blobs {
            if let Some(arr) = blob.get("bytes").and_then(Value::as_array) {
                kiwi_blobs.push(
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|b| b as u8))
                        .collect(),
                );
            }
        }
    }
    Ok((tree, images, kiwi_blobs, name))
}

// ---------------------------------------------------------------------------
// nodeChanges → Document
// ---------------------------------------------------------------------------
//
// Field names and enum members below come from the schema embedded in each
// canvas.fig (fig-kiwi v48/v106). Semantic reference:
// frontend/design-client/src/import-fig.ts.

use crate::layout::{
    Align, Anchor, Constraints, Flow, GridTrack, Layout, SizeMode, Sizing, StackingOrder,
};

fn f64_of(v: Option<&Value>, key: &str) -> f64 {
    v.and_then(|v| v.get(key)).and_then(f64_value).unwrap_or(0.)
}

/// serde_json cannot store non-finite numbers. +Infinity is Figma's explicit
/// "no maximum" sentinel and must not collapse to null/0.
fn f64_value(value: &Value) -> Option<f64> {
    match value {
        Value::String(text) if text == "+Infinity" => Some(f64::INFINITY),
        Value::String(text) if text == "-Infinity" => Some(f64::NEG_INFINITY),
        other => other.as_f64(),
    }
}

/// REST calls this `blurType`; kiwi calls it `blurOpType` and numbers
/// NORMAL=0, PROGRESSIVE=1. Both arrive as the embedded schema's names.
fn fig_progressive_flag(effect: &Value) -> Result<bool, &'static str> {
    let marker = |key: &str, allow_int: bool| -> Option<Result<bool, ()>> {
        let value = effect.get(key)?;
        Some(match value {
            Value::String(text) if text == "PROGRESSIVE" => Ok(true),
            Value::String(text) if text == "NORMAL" => Ok(false),
            Value::Number(number) if allow_int && number.as_i64() == Some(1) => Ok(true),
            Value::Number(number) if allow_int && number.as_i64() == Some(0) => Ok(false),
            _ => Err(()),
        })
    };
    match (marker("blurType", false), marker("blurOpType", true)) {
        (None, None) => Ok(false),
        (Some(Err(())), _) | (_, Some(Err(()))) => Err("progressive-background-blur-marker-unknown"),
        (Some(Ok(left)), Some(Ok(right))) if left != right => Err("progressive-background-blur-marker-conflict"),
        (Some(Ok(value)), _) | (_, Some(Ok(value))) => Ok(value),
    }
}

fn fig_offset(effect: &Value, key: &str, size: [f64; 2]) -> Option<[f64; 2]> {
    let point = effect.get(key)?;
    let x = point.get("x")?.as_f64()?;
    let y = point.get("y")?.as_f64()?;
    (x.is_finite() && y.is_finite()).then_some([x * size[0], y * size[1]])
}

enum FigProgressive {
    NotProgressive,
    Uniform(f64),
    Ramp(crate::scene::GradientBlurParameters),
}

/// Official background progressive blur: `radius` is the end radius,
/// `startRadius` the start radius, and offsets are normalized object space.
/// Differing radii that fit the strength field become that field with base
/// radius 1. Equal radii stay uniform. Nothing here is a framebuffer oracle.
fn fig_background_progressive(effect: &Value, size: Option<[f64; 2]>) -> Result<FigProgressive, &'static str> {
    if !fig_progressive_flag(effect)? {
        return Ok(FigProgressive::NotProgressive);
    }
    let finite = |key: &str| effect.get(key).and_then(Value::as_f64).filter(|value| value.is_finite() && *value >= 0.);
    let end_radius = finite("radius").ok_or("progressive-background-blur-radius-outside-model")?;
    let start_radius = finite("startRadius").ok_or("progressive-background-blur-start-radius-missing")?;
    let (start, end) = if start_radius == end_radius {
        ([0., 0.], [1., 0.])
    } else {
        let Some(size) = size else {
            return Err("progressive-background-blur-needs-layer-bounds");
        };
        (
            fig_offset(effect, "startOffset", size).ok_or("progressive-background-blur-endpoints-missing")?,
            fig_offset(effect, "endOffset", size).ok_or("progressive-background-blur-endpoints-missing")?,
        )
    };
    match crate::gradient_blur::admit_two_end_progressive(start, end, start_radius, end_radius) {
        Ok(crate::gradient_blur::TwoEndAdmission::Uniform(radius)) => Ok(FigProgressive::Uniform(radius)),
        Ok(crate::gradient_blur::TwoEndAdmission::Ramp(params)) => Ok(FigProgressive::Ramp(params)),
        Err(crate::gradient_blur::TwoEndReject::Endpoints) => Err("progressive-background-blur-endpoints-missing"),
        Err(crate::gradient_blur::TwoEndReject::OutsideModel) => Err("progressive-background-blur-radius-outside-model"),
    }
}

/// Editor FIG import calls this through WASM. A missing layer box cannot place
/// normalized ends, so differing radii stay on the uniform radius and name why.
pub(crate) fn progressive_background_import(effect: &Value, size: Option<[f64; 2]>, kind: &str) -> Value {
    let mut out = serde_json::Map::new();
    let note = |out: &mut serde_json::Map<String, Value>, message: &str| {
        out.insert("note".into(), Value::String(message.into()));
    };
    if kind == "background-blur" {
        match fig_background_progressive(effect, size) {
            Ok(FigProgressive::NotProgressive) => {}
            Ok(FigProgressive::Uniform(radius)) => {
                out.insert("radius".into(), Value::from(radius));
                note(&mut out, "progressive-background-blur-equal-radii-kept-uniform");
            }
            Ok(FigProgressive::Ramp(params)) => {
                out.insert("radius".into(), Value::from(1.));
                out.insert(
                    "gradientBlur".into(),
                    serde_json::to_value(params).expect("gradient parameters serialize"),
                );
            }
            Err(message) => note(&mut out, message),
        }
    } else if kind == "blur" {
        match fig_progressive_flag(effect) {
            Ok(true) => note(&mut out, "progressive-layer-blur-outside-background-scope"),
            Err(message) => note(&mut out, message),
            Ok(false) => {}
        }
    }
    Value::Object(out)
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

/// A zero or non-finite FIG normalized axis is a hairline, not a scale.
fn positive_axis_scale(extent: f64, source: f64) -> f64 {
    let value = extent / source;
    if value.is_finite() && value > 0. {
        value
    } else {
        1.
    }
}

fn finite_number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite())
}

/// A present tile scalar must be a finite number. Absence uses `default`.
fn tile_scalar(paint: &Value, key: &str, default: f64) -> Result<f64, Error> {
    match paint.get(key) {
        None => Ok(default),
        Some(value) => finite_number(value).ok_or_else(|| {
            Error::Unsupported(format!(
                "FIG image tile {key} is not a finite number; the source file was not modified"
            ))
        }),
    }
}

/// `spacing` is one gap on both axes. `patternSpacing` wins when present;
/// a missing vector component is zero, not the scalar gap.
fn tile_gap(paint: &Value) -> Result<(f64, f64), Error> {
    if let Some(spacing) = paint.get("patternSpacing") {
        let axes = spacing.as_object().ok_or_else(|| {
            Error::Unsupported(
                "FIG image tile patternSpacing is not a vector; the source file was not modified"
                    .into(),
            )
        })?;
        let axis = |key: &str| match axes.get(key) {
            None => Ok(0.),
            Some(value) => finite_number(value).ok_or_else(|| {
                Error::Unsupported(format!(
                    "FIG image tile patternSpacing.{key} is not a finite number; the source file was not modified"
                ))
            }),
        };
        return Ok((axis("x")?, axis("y")?));
    }
    match paint.get("spacing") {
        None => Ok((0., 0.)),
        Some(value) => {
            let gap = finite_number(value).ok_or_else(|| {
                Error::Unsupported(
                    "FIG image tile spacing is not a finite number; the source file was not modified"
                        .into(),
                )
            })?;
            Ok((gap, gap))
        }
    }
}

/// Non-default TILE scale, rotation, spacing and alignment are imported.
/// Values outside the pattern-tile contract still reject the whole file.
fn reject_unrepresentable_tile(paint: &Value) -> Result<(), Error> {
    if str_of(paint, "imageScaleMode") != Some("TILE") {
        return Ok(());
    }
    let scale = tile_scalar(paint, "scale", 1.)?;
    let rotation = tile_scalar(paint, "rotation", 0.)?;
    let (gap_x, gap_y) = tile_gap(paint)?;
    if !(scale > 0. && scale <= 1e6)
        || rotation.abs() > 1e6
        || ![gap_x, gap_y].iter().all(|value| *value >= 0. && *value <= 1e7)
    {
        return Err(Error::Unsupported(
            "FIG image tile spacing/scale/rotation is out of range; the source file was not modified"
                .into(),
        ));
    }
    for key in ["horizontalAlignment", "verticalAlignment"] {
        if paint.get(key).is_some() && !matches!(str_of(paint, key), Some("START" | "CENTER" | "END")) {
            let value = paint.get(key).map(|item| item.to_string()).unwrap_or_default();
            return Err(Error::Unsupported(format!(
                "FIG image tile {key}={value} is not supported; the source file was not modified"
            )));
        }
    }
    if paint.get("patternTileType").is_some()
        && !matches!(
            str_of(paint, "patternTileType"),
            Some("RECTANGULAR" | "HORIZONTAL_HEXAGONAL" | "VERTICAL_HEXAGONAL")
        )
    {
        let mode = paint.get("patternTileType").map(|item| item.to_string()).unwrap_or_default();
        return Err(Error::Unsupported(format!("patternTileType={mode}")));
    }
    Ok(())
}
fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}
fn bool_of(v: &Value, key: &str) -> Option<bool> {
    v.get(key).and_then(Value::as_bool)
}

/// Node types with a lossless (or explicitly partial) kernel mapping.
///
/// Everything else is *rejected* by name — never silently coerced to a group.
const KNOWN_KINDS: &[(&str, &str)] = &[
    ("FRAME", "frame"),
    ("GROUP", "group"),
    ("BOOLEAN_OPERATION", "vector"),
    ("VECTOR", "vector"),
    ("BRUSH", "vector"),
    ("LINE", "line"),
    ("ELLIPSE", "ellipse"),
    ("RECTANGLE", "rectangle"),
    ("ROUNDED_RECTANGLE", "rectangle"),
    ("REGULAR_POLYGON", "polygon"),
    ("STAR", "star"),
    ("TEXT", "text"),
    ("SLICE", "slice"),
    ("SECTION", "section"),
    // fig's component master is `SYMBOL`; it keeps its own paint/children/
    // autolayout, so it maps to a frame carrying a component binding rather
    // than a bare group.
    ("SYMBOL", "frame"),
    ("INSTANCE", "frame"),
    // 21 号 gap list, whiteboard family: stickies and code blocks ride on
    // the kernel BoardContent; connectors map onto the vector connector
    // facet; table cells are plain text nodes under a table board frame.
    ("STICKY", "frame"),
    ("CODE_BLOCK", "group"),
    ("CONNECTOR", "vector"),
    ("TABLE_CELL", "text"),
    ("SHAPE_WITH_TEXT", "group"),
    ("TABLE", "frame"),
    // Additional supported Figma node types:
    ("EMBED", "frame"),
    ("MEDIA", "frame"),
    ("GIF", "frame"),
    ("VIDEO", "frame"),
    ("HOTSPOT", "frame"),
    ("ANNOTATION", "text"),
    ("HIGHLIGHT", "rectangle"),
    ("WASHI_TAPE", "rectangle"),
    ("LIKE", "ellipse"),
    ("MARK", "ellipse"),
    ("STAMP", "group"),
    ("SHAPE_WITH_NODES", "group"),
    ("CODE_SANDBOX", "frame"),
    ("CODE_LAYER", "frame"),
    ("INTERACTIVE_CODE_LAYER", "frame"),
    ("COMPONENT_SET", "frame"),
    ("MINI_MAP", "frame"),
    ("TRANSFORM", "group"),
    ("TEXT_PATH", "text"),
];

fn kind_of(fig_type: &str) -> Option<&'static str> {
    KNOWN_KINDS
        .iter()
        .find(|(t, _)| *t == fig_type)
        .map(|(_, k)| *k)
}

fn blend_name(v: &Value) -> String {
    match v.as_str().unwrap_or("PASS_THROUGH") {
        "PASS_THROUGH" => "pass-through",
        "LINEAR_BURN" | "PLUS_DARKER" => "linear-burn",
        "LINEAR_DODGE" => "linear-dodge",
        "PLUS_LIGHTER" => "plus-lighter",
        "MULTIPLY" => "multiply",
        "DARKEN" => "darken",
        "COLOR_BURN" => "color-burn",
        "LIGHTEN" => "lighten",
        "SCREEN" => "screen",
        "COLOR_DODGE" => "color-dodge",
        "OVERLAY" => "overlay",
        "SOFT_LIGHT" => "soft-light",
        "HARD_LIGHT" => "hard-light",
        "DIFFERENCE" => "difference",
        "EXCLUSION" => "exclusion",
        "HUE" => "hue",
        "SATURATION" => "saturation",
        "COLOR" => "color",
        "LUMINOSITY" => "luminosity",
        _ => "normal",
    }
    .into()
}

fn effect_blend_name(mode: Option<&str>, untranslated: &mut Vec<String>) -> String {
    let Some(raw) = mode else {
        return "normal".into();
    };
    if matches!(raw, "NORMAL" | "PASS_THROUGH") {
        return "normal".into();
    }
    let mapped = blend_name(&Value::String(raw.to_owned()));
    if mapped == "normal" {
        untranslated.push(format!("effectBlendMode={raw}"));
    }
    mapped
}

/// Missing or exactly the SVG/Figma default stays 4. Anything else in range
/// is executable. Out of range is reported instead of silently using 4.
pub(crate) fn authored_miter_limit(value: Option<&Value>) -> Result<f64, String> {
    let Some(value) = value else {
        return Ok(4.);
    };
    match value.as_f64() {
        Some(limit) if limit.is_finite() && (1. ..=crate::stroke::MITER_LIMIT_MAX).contains(&limit) => {
            Ok(limit)
        }
        _ => Err(format!("miterLimit={value}")),
    }
}

fn page_background(record: &Value, display_p3: bool) -> Result<String, Error> {
    let enabled = match record.get("backgroundEnabled") {
        None => true,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            return Err(Error::Malformed(
                "FIG backgroundEnabled is not a boolean".into(),
            ))
        }
    };
    let opacity = match record.get("backgroundOpacity") {
        None => 1.,
        Some(value) => value
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=1.).contains(v))
            .ok_or_else(|| Error::Malformed("FIG backgroundOpacity is out of range".into()))?,
    };
    let color = record.get("backgroundColor");
    let color_alpha = match color.and_then(|c| c.get("a")) {
        None => 1.,
        Some(value) => value
            .as_f64()
            .filter(|v| v.is_finite() && (0. ..=1.).contains(v))
            .ok_or_else(|| Error::Malformed("FIG backgroundColor.a is out of range".into()))?,
    };
    // Figma paints backgroundColor.a * backgroundOpacity, and paints nothing
    // when the page background is switched off.
    let alpha = if enabled { color_alpha * opacity } else { 0. };
    let fallback = serde_json::json!({"r": 1.0, "g": 1.0, "b": 1.0});
    Ok(fig_color(color.unwrap_or(&fallback), display_p3, alpha))
}

fn fig_color(color: &Value, display_p3: bool, alpha: f64) -> String {
    let rgb = ["r", "g", "b"].map(|key| f64_of(Some(color), key));
    if !display_p3 && alpha == 1. && rgb.iter().all(|v| (0. ..=1.).contains(v) && (v * 255.).round() / 255. == *v) {
        let [r,g,b] = rgb.map(|v| (v * 255.).round() as u8);
        format!("#{r:02x}{g:02x}{b:02x}")
    } else {
        let space = if display_p3 { "display-p3" } else { "srgb" };
        format!("color({space} {} {} {} / {alpha})", rgb[0], rgb[1], rgb[2])
    }
}

fn alpha_of(color: Option<&Value>) -> f64 {
    color
        .and_then(|c| c.get("a"))
        .and_then(Value::as_f64)
        .unwrap_or(1.)
        .clamp(0., 1.)
}

fn blank_paint(kind: &str) -> Paint {
    crate::scene::Paint {
        transform: None,
        id: String::new(),
        kind: kind.into(),
        color: "#000000".into(),
        opacity: 1.,
        visible: true,
        angle: 0.,
        stops: Vec::new(),
        image: None,
        video: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        color_interpolation: None,
        mesh: None,
    }
}

/// Whether a fig `FontName.style` or PostScript font name denotes an italic/oblique cut.
pub(crate) fn style_italic(fig_style: &str) -> bool {
    let lower = fig_style.to_ascii_lowercase();
    lower.contains("italic") || lower.contains("oblique")
}

/// Numeric CSS-like font weight for a fig `FontName.style` string
/// ("Bold", "Semi Bold", "Light Italic", "Italic", …). `None` keeps the base weight.
pub(crate) fn style_weight(fig_style: &str) -> Option<f32> {
    let raw = fig_style.to_ascii_lowercase().replace([' ', '-', '_'], "");
    if raw.is_empty() {
        return None;
    }
    let has_italic = raw.contains("italic") || raw.contains("oblique");
    let stripped = raw
        .replace("italic", "")
        .replace("oblique", "")
        .replace("condensed", "")
        .replace("narrow", "")
        .replace("expanded", "")
        .replace("extended", "");
    Some(match stripped.as_str() {
        "" if has_italic => 400.,
        "hairline" | "thin" => 100.,
        "extralight" | "ultralight" => 200.,
        "light" => 300.,
        "regular" | "normal" | "book" | "roman" => 400.,
        "medium" => 500.,
        "semibold" | "demibold" => 600.,
        "bold" => 700.,
        "extrabold" | "ultrabold" => 800.,
        "heavy" | "black" => 900.,
        "extrablack" | "ultrablack" => 950.,
        _ => return None,
    })
}

fn line_height_multiplier(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => (font_size >= 1.).then_some(value / font_size),
        Some("PERCENT") => Some(value / 100.),
        Some("RAW") => Some(value),
        _ => None,
    }
}

fn has_fig_automatic_line_height(change: &Value, size: f64) -> bool {
    let height = &change["lineHeight"];
    if str_of(height, "units") != Some("PERCENT") || height["value"].as_f64() != Some(100.)
        || !matches!(str_of(change, "textAutoResize"), Some("WIDTH_AND_HEIGHT" | "HEIGHT"))
        || change["textData"]["styleOverrideTable"].as_array()
            .is_some_and(|runs| runs.iter().any(|run| run.get("lineHeight").is_some()))
    {
        return false;
    }
    let derived = &change["derivedTextData"];
    let Some(faces) = derived["fontMetaData"].as_array().filter(|faces| faces.len() == 1) else {
        return false;
    };
    let Some(intrinsic) = faces[0]["fontLineHeight"].as_f64().map(|height| height * size) else {
        return false;
    };
    let Some(lines) = derived["baselines"].as_array().filter(|lines| !lines.is_empty()) else {
        return false;
    };
    let advance = intrinsic.round();
    advance > 0. && (advance - size).abs() > 0.5
        && derived["layoutSize"]["y"].as_f64().is_some_and(|height|
            (height - lines.len() as f64 * advance).abs() < 1e-3)
        && lines.iter().enumerate().all(|(index, line)|
            line["lineHeight"].as_f64().is_some_and(|height|
                (height - intrinsic).abs() < 1e-3 || (height - advance).abs() < 1e-3)
                && line["lineY"].as_f64().is_some_and(|y| (y - index as f64 * advance).abs() < 1e-3))
}

/// `Number { value, units }` → letter spacing in px, per fig2sketch
/// `kerning`: PIXELS passes through, PERCENT scales with the font size.
fn letter_spacing_px(number: &Value, font_size: f64) -> Option<f64> {
    let value = number.get("value").and_then(Value::as_f64)?;
    match str_of(number, "units") {
        Some("PIXELS") => Some(value),
        Some("PERCENT") => Some(font_size * value / 100.),
        _ => None,
    }
}

fn align_of_stack_justify(v: &str) -> Result<Align, Error> {
    Ok(match v {
        "MIN" => Align::Start,
        "CENTER" => Align::UnsafeCenter,
        "MAX" => Align::UnsafeEnd,
        "SPACE_BETWEEN" => Align::SpaceBetween,
        "SPACE_EVENLY" => Align::SpaceEvenly,
        "SPACE_AROUND" => Align::SpaceAround,
        other => return Err(layout_unsupported("stackPrimaryAlignItems", other)),
    })
}

fn align_of_stack_align(v: &str) -> Result<Align, Error> {
    Ok(match v {
        "MIN" => Align::Start,
        "CENTER" => Align::UnsafeCenter,
        "MAX" => Align::UnsafeEnd,
        "BASELINE" => Align::Baseline,
        other => return Err(layout_unsupported("stackCounterAlignItems", other)),
    })
}

fn anchor_of_constraint(v: &str) -> Result<Anchor, Error> {
    Ok(match v {
        "MIN" => Anchor::Start,
        "CENTER" => Anchor::Center,
        "MAX" => Anchor::End,
        "STRETCH" => Anchor::Stretch,
        "SCALE" => Anchor::Scale,
        other => return Err(layout_unsupported("constraint", other)),
    })
}

/// The six kiwi `TextCase` members (wire names; ordinals 0-5).
const TEXT_CASES: [&str; 6] = [
    "ORIGINAL",
    "UPPER",
    "LOWER",
    "TITLE",
    "SMALL_CAPS",
    "SMALL_CAPS_FORCED",
];

fn apply_fig_text_flow(
    style: &mut crate::font::TextStyle,
    change: &Value,
    untranslated: &mut Vec<String>,
) {
    match str_of(change, "textWrapStyle") {
        None | Some("AUTO") => {}
        Some("BALANCE") => style.wrap_style = "balance".into(),
        Some(other) => untranslated.push(format!("textWrapStyle={other}")),
    }
    match str_of(change, "textTruncation") {
        None | Some("DISABLED") => {}
        Some("ENDING") => style.truncation = "ending".into(),
        Some(other) => untranslated.push(format!("textTruncation={other}")),
    }
}

fn text_case_of(v: Option<&str>) -> Option<crate::font::TextCase> {
    Some(match v? {
        "ORIGINAL" => crate::font::TextCase::Original,
        "UPPER" => crate::font::TextCase::Upper,
        "LOWER" => crate::font::TextCase::Lower,
        "TITLE" => crate::font::TextCase::Title,
        "SMALL_CAPS" => crate::font::TextCase::SmallCaps,
        "SMALL_CAPS_FORCED" => crate::font::TextCase::SmallCapsForced,
        _ => return None,
    })
}

fn size_mode_of(v: &str) -> Result<SizeMode, Error> {
    Ok(match v {
        "FIXED" => SizeMode::Fixed,
        "RESIZE_TO_FIT" | "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE" => SizeMode::Hug,
        other => return Err(layout_unsupported("stackSizing", other)),
    })
}

fn layout_unsupported(field: &str, value: &str) -> Error {
    Error::Unsupported(format!(
        "FIG layout field {field}={value} cannot be imported losslessly; \
         the source file was not modified"
    ))
}

/// Bounded non-negative distance as validated by the TS importer
/// (finite, 0..=1e5).
fn distance(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, 0.)
}

/// Stack spacing may be negative (authored overlap). Padding uses [`distance`].
fn spacing(record: &Value, field: &str) -> Result<f64, Error> {
    signed_distance(record, field, -1e5)
}

fn signed_distance(record: &Value, field: &str, minimum: f64) -> Result<f64, Error> {
    let v = record.get(field).and_then(f64_value).unwrap_or(0.);
    if !v.is_finite() || !(minimum..=1e5).contains(&v) {
        return Err(layout_unsupported(field, &v.to_string()));
    }
    Ok(v)
}

fn enum_str<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    str_of(record, field)
}

struct FigImporter {
    display_p3: bool,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
}

impl FigImporter {
    fn kiwi_blob(&self, index: u64) -> Option<&[u8]> {
        usize::try_from(index)
            .ok()
            .and_then(|i| self.kiwi_blobs.get(i))
            .map(Vec::as_slice)
    }
}

/// Shared by the native importer and the browser's Kiwi reader.
pub(crate) const STROKE_CAPS: &[(&str, &str, Marker)] = &[
    ("NONE", "butt", Marker::None),
    ("BUTT", "butt", Marker::None),
    ("ROUND", "round", Marker::None),
    ("SQUARE", "square", Marker::None),
    ("ARROW_LINES", "butt", Marker::Arrow),
    ("ARROW_EQUILATERAL", "butt", Marker::Arrow),
    ("TRIANGLE_FILLED", "butt", Marker::Triangle),
    ("DIAMOND_FILLED", "butt", Marker::Diamond),
    ("CIRCLE_FILLED", "butt", Marker::Circle),
];

impl FigImporter {
    pub(super) fn image_bytes<'a>(&'a self, paint: &Value) -> Result<&'a [u8], Error> {
        let image = &paint["image"];
        let hash = image.get("hash").and_then(Value::as_array).map(|xs| {
            xs.iter().map(|v| v.as_u64().filter(|v| *v <= 255).map(|v| format!("{v:02x}")))
                .collect::<Option<String>>()
        }).flatten();
        for name in [hash.as_deref(), str_of(image, "dataRef"), str_of(image, "bytesRef")].into_iter().flatten() {
            if let Some(bytes) = self.images.get(name) { return Ok(bytes); }
        }
        if let Some(index) = image.get("dataBlob").and_then(Value::as_u64) {
            if let Some(bytes) = self.kiwi_blob(index) { return Ok(bytes); }
        }
        Err(Error::Malformed("FIG image resource missing (hash/dataBlob)".into()))
    }

    // Inspect nested paints/overrides as well as node fields before publishing.
    fn validate_record(&self, value: &Value) -> Result<(), Error> {
        self.validate_record_value(value, false)
    }

    fn validate_record_value(&self, value: &Value, in_symbol_data: bool) -> Result<(), Error> {
        match value {
            Value::Array(xs) => for x in xs { self.validate_record_value(x, in_symbol_data)?; },
            Value::Object(fields) => {
                if let Some(space) = str_of(value, "interpolationColorSpace") {
                    if space != "DEFAULT" { return Err(Error::Unsupported(format!("interpolationColorSpace={space}"))); }
                }
                if let Some(mode) = str_of(value, "blendMode") {
                    let mapped = match mode {
                        "PLUS_DARKER" => "linear-burn".to_string(),
                        "PLUS_LIGHTER" => "plus-lighter".to_string(),
                        _ => mode.to_ascii_lowercase().replace('_', "-"),
                    };
                    if mode != "PASS_THROUGH" && !crate::blend::valid_mode(&mapped) {
                        return Err(Error::Unsupported(format!("blendMode={mode}")));
                    }
                }
                if bool_of(value, "mask").unwrap_or(false) {
                    if let Some(kind) = str_of(value, "maskType") {
                        if !matches!(kind, "ALPHA" | "LUMINANCE" | "OUTLINE") { return Err(Error::Unsupported(format!("maskType={kind}"))); }
                    }
                }
                for key in ["fillPaints", "strokePaints", "backgroundPaints"] {
                    for paint in value.get(key).and_then(Value::as_array).into_iter().flatten() {
                        let kind = str_of(paint, "type").unwrap_or("SOLID");
                        if matches!(kind, "PATTERN" | "VIDEO" | "EMOJI") || document::has_shader_paint_metadata(paint) {
                            continue;
                        }
                        if !matches!(kind, "SOLID" | "IMAGE" | "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND") {
                            return Err(Error::Unsupported(format!("paintType={kind}")));
                        }
                        if kind == "IMAGE" {
                            if !in_symbol_data {
                                self.image_bytes(paint)?;
                            }
                            reject_unrepresentable_tile(paint)?;
                        }
                        if let Some(filter)=paint.get("paintFilter").or_else(||paint.get("filterColorAdjust")) {
                            for (key,value) in filter.as_object().into_iter().flatten() {
                                if value.as_f64().is_none_or(|v|!v.is_finite() || v.abs()>1.) {
                                    return Err(Error::Malformed(format!("paintFilter.{key}")));
                                }
                                if !["exposure","contrast","vibrance","temperature","tint","highlights","shadows"].contains(&key.as_str()) && value.as_f64()!=Some(0.) {
                                    return Err(Error::Unsupported(format!("paintFilter.{key} is not rendered")));
                                }
                            }
                        }
                        if let Some(mode) = str_of(paint, "imageScaleMode") {
                            if !matches!(mode, "STRETCH" | "FIT" | "FILL" | "TILE" | "CROP") { return Err(Error::Unsupported(format!("imageScaleMode={mode}"))); }
                        }
                    }
                }
                for effect in value.get("effects").and_then(Value::as_array).into_iter().flatten() {
                    let kind = str_of(effect, "type").unwrap_or("");
                    if !matches!(kind, "DROP_SHADOW" | "INNER_SHADOW" | "FOREGROUND_BLUR" | "LAYER_BLUR" | "BACKGROUND_BLUR" | "GLASS" | "GRAIN" | "NOISE") {
                        return Err(Error::Unsupported(format!("effectType={kind}")));
                    }
                }
                for (k, field) in fields {
                    self.validate_record_value(field, in_symbol_data || k == "symbolData")?;
                }
            },
            _ => {},
        }
        Ok(())
    }

    fn paint(&self, p: &Value, untranslated: &mut Vec<String>) -> Option<Paint> {
        let visible = p.get("visible").and_then(Value::as_bool).unwrap_or(true);
        let opacity = p.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        let blend = p
            .get("blendMode")
            .map(blend_name)
            .unwrap_or_else(|| "normal".into());
        let kind = p.get("type").and_then(Value::as_str).unwrap_or("SOLID");
        if document::has_shader_paint_metadata(p) {
            // Figma 2026 Shader Fills are not executed; drop fail-closed and emit a
            // content-free unsupported_feature diagnostic instead of silently flattening.
            untranslated.push("unsupported_feature:figma_shader_fill".into());
            return None;
        }
        let mut paint = match kind {
            "SOLID" => {
                let mut paint = blank_paint("solid");
                paint.color = p
                    .get("color")
                    .map(|c| fig_color(c, self.display_p3, 1.))
                    .unwrap_or_else(|| "#000000".into());
                paint.opacity = alpha_of(p.get("color"));
                paint
            }
            "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND" => {
                let mut paint = blank_paint(match kind {
                    "GRADIENT_RADIAL" => "radial",
                    "GRADIENT_ANGULAR" => "angular",
                    "GRADIENT_DIAMOND" => "diamond",
                    _ => "linear",
                });
                if let Some(stops) = p.get("stops").and_then(Value::as_array) {
                    for s in stops {
                        paint.stops.push(crate::scene::Stop {
                            offset: f64_of(Some(s), "position"),
                            color: s
                                .get("color")
                                .map(|c| fig_color(c, self.display_p3, alpha_of(Some(c))))
                                .unwrap_or_else(|| "#000000".into()),
                        });
                    }
                }
                // FIG's linear transform maps node UV into gradient space.
                // Paint stores gradient space → node UV, so invert once.
                if let Some(matrix) = p.get("transform") {
                    let transform = Transform([
                        f64_of(Some(matrix), "m00"),
                        f64_of(Some(matrix), "m10"),
                        f64_of(Some(matrix), "m01"),
                        f64_of(Some(matrix), "m11"),
                        f64_of(Some(matrix), "m02"),
                        f64_of(Some(matrix), "m12"),
                    ]);
                    paint.transform = if kind == "GRADIENT_LINEAR" {
                        match transform.inverse() {
                            Ok(value)=>Some(value),
                            Err(_)=>{untranslated.push("singular linear gradient transform".into());return None;}
                        }
                    } else {Some(transform)};
                }
                paint
            }
            "IMAGE" => {
                let mut paint = blank_paint("image");
                if let Ok(bytes) = self.image_bytes(p) {
                    paint.image = Some(crate::interop::image_data_uri_public(bytes).into());
                }
                // v106 has STRETCH=0, FIT=1, FILL=2, TILE=3. Older writers also named CROP.
                let scale_mode = str_of(p, "imageScaleMode");
                paint.fit = match scale_mode {
                    Some("STRETCH" | "CROP") => "stretch".into(),
                    Some("FIT") => "contain".into(),
                    Some("TILE") => {
                        // TILE renders through the pattern-fill pipeline.
                        // scale multiplies the image's native cell, rotation
                        // is degrees about the alignment pin, and
                        // spacing/patternSpacing is the transparent gap after
                        // the image. Alignment pins that image box to the fill.
                        let mut tile = crate::pattern_fill::PatternTile::native();
                        if let Some(mode) = str_of(p, "patternTileType") {
                            tile.mode = match mode {
                                "RECTANGULAR" => crate::pattern_fill::GRID.into(),
                                "HORIZONTAL_HEXAGONAL" => {
                                    crate::pattern_fill::STAGGER_HORIZONTAL.into()
                                }
                                "VERTICAL_HEXAGONAL" => {
                                    crate::pattern_fill::STAGGER_VERTICAL.into()
                                }
                                other => {
                                    untranslated.push(format!("patternTileType={other}"));
                                    crate::pattern_fill::GRID.into()
                                }
                            };
                        }
                        tile.scale = p.get("scale").and_then(Value::as_f64).unwrap_or(1.);
                        tile.rotation = f64_of(Some(p), "rotation");
                        let (gap_x, gap_y) = tile_gap(p).unwrap_or_else(|error| {
                            untranslated.push(error.to_string());
                            (0., 0.)
                        });
                        tile.spacing = [gap_x, gap_y];
                        let mut alignment_of = |key: &str| {
                            str_of(p, key)
                                .map(|v| match v {
                                    "START" => crate::pattern_fill::ALIGN_START.to_string(),
                                    "CENTER" => crate::pattern_fill::ALIGN_CENTER.to_string(),
                                    "END" => crate::pattern_fill::ALIGN_END.to_string(),
                                    other => {
                                        untranslated.push(format!("{key}={other}"));
                                        crate::pattern_fill::ALIGN_START.to_string()
                                    }
                                })
                                .unwrap_or_else(|| crate::pattern_fill::ALIGN_START.into())
                        };
                        tile.alignment = [
                            alignment_of("horizontalAlignment"),
                            alignment_of("verticalAlignment"),
                        ];
                        paint.tile = Some(tile);
                        "cover".into()
                    }
                    _ => "cover".into(),
                };
                // FIG's IMAGE transform maps normalized node [0,1]^2 -> image UV [0,1]^2;
                // kernel Paint.transform stores image UV [0,1]^2 -> normalized node [0,1]^2.
                if matches!(scale_mode, Some("CROP" | "STRETCH"))
                    && let Some(matrix) = p.get("transform")
                {
                    let transform = Transform([
                        f64_of(Some(matrix), "m00"),
                        f64_of(Some(matrix), "m10"),
                        f64_of(Some(matrix), "m01"),
                        f64_of(Some(matrix), "m11"),
                        f64_of(Some(matrix), "m02"),
                        f64_of(Some(matrix), "m12"),
                    ]);
                    match transform.inverse() {
                        Ok(inv)
                            if inv.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
                                && inv.inverse().is_ok() =>
                        {
                            if scale_mode == Some("CROP") || inv != Transform::default() {
                                paint.transform = Some(inv);
                            }
                        }
                        _ => {
                            untranslated.push("singular image crop transform".into());
                            return None;
                        }
                    }
                }
                // Verified by plugin -> native FIG -> exported pixel centers.
                // Native negative contrast is already scaled; do not apply
                // the public plugin slider's 0.3 conversion a second time.
                if let Some(filter) = p.get("paintFilter").or_else(|| p.get("filterColorAdjust")) {
                    let value = |key: &str| filter.get(key).and_then(Value::as_f64).unwrap_or(0.);
                    let adjust = crate::image_adjust::ImageAdjust {
                        exposure: value("exposure"),
                        contrast: value("contrast"),
                        color: value("vibrance"),
                        temperature: value("temperature"),
                        tint: value("tint"),
                        highlights: value("highlights"),
                        shadows: value("shadows"),
                        highlight_shadow_threshold: 0.5,
                        detail: value("detail"),
                        vignette: value("vignette"),
                        brightness: value("brightness"),
                    };
                    if adjust.validate() && !adjust.is_identity() {
                        paint.adjust = Some(adjust);
                    }
                    if !adjust.validate() {
                        untranslated.push(format!("invalid paintFilter={filter}"));
                    }
                    if let Some(fields) = filter.as_object() {
                        for (key, v) in fields {
                            if ![
                                "exposure",
                                "contrast",
                                "vibrance",
                                "temperature",
                                "tint",
                                "highlights",
                                "shadows",
                                "detail",
                                "vignette",
                                "brightness",
                            ]
                            .contains(&key.as_str())
                                && v.as_f64() != Some(0.)
                            {
                                untranslated.push(format!("paintFilter.{key}={v}"));
                            }
                        }
                    }
                }
                paint
            }
            // EMOJI paints carry code points rendered glyph-wise, VIDEO
            // paints are animated fills — the kernel has neither entity, so
            // the paint is dropped WITH a report instead of masquerading as
            // a solid color.
            other => {
                untranslated.push(format!("paintType={other}"));
                return None;
            }
        };
        paint.opacity *= opacity;
        paint.visible = visible;
        paint.blend = blend;
        Some(paint)
    }

    /// Stroke cap → kernel cap + optional end marker. Decorative caps with no
    /// kernel equivalent are returned as the untranslated marker name instead
    /// of being dropped or misnamed.
    fn stroke_cap(cap: Option<&str>) -> (&'static str, crate::stroke::Marker, Option<String>) {
        let name = cap.unwrap_or("NONE");
        match STROKE_CAPS.iter().find(|(source, _, _)| *source == name) {
            Some(&(_, cap, marker)) => (cap, marker, None),
            None => ("butt", Marker::None, Some(name.to_owned())),
        }
    }

    fn node(&self, change: &Value, untranslated: &mut Vec<String>) -> Result<Node, Error> {
        let fig_type = str_of(change, "type").unwrap_or("GROUP");
        // Native resize-to-fit FRAME records without a stack are groups,
        // not clipping frames. Keep component sets and auto-layout frames distinct.
        let native_group = fig_type == "FRAME" && bool_of(change, "resizeToFit") == Some(true)
            && bool_of(change, "isStateGroup") != Some(true)
            && matches!(str_of(change, "stackMode"), None | Some("NONE"));
        let kind = if native_group { "group" } else { kind_of(fig_type).unwrap_or("group") };
        if document::is_code_layer_record(change) {
            untranslated.push("unsupported_feature:figma_code_layer".into());
        }
        let id = guid_string(change.get("guid").unwrap_or(&Value::Null));
        let mut node = crate::facet::sample_node(&id, kind);
        node.name = str_of(change, "name").unwrap_or_default().into();
        node.visible = bool_of(change, "visible").unwrap_or(true);
        node.locked = bool_of(change, "locked").unwrap_or(false);
        node.opacity = change.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        node.blend = change
            .get("blendMode")
            .map(blend_name)
            .unwrap_or_else(|| "normal".into());
        let size = change.get("size").cloned().unwrap_or(Value::Null);
        if change.get("size").is_some() {
            node.width = f64_of(Some(&size), "x").max(0.);
            node.height = f64_of(Some(&size), "y").max(0.);
        }
        if fig_type == "LINE" && (node.width == 0. || node.height == 0.) {
            let (w, h) = (node.width, node.height);
            node.kind = "vector".into();
            node.width = w.max(0.01);
            node.height = h.max(0.01);
            node.network = Some(serde_json::from_value(serde_json::json!({
                "vertices":[{"id":"0","x":0.,"y":0.},{"id":"1","x":w,"y":h}],
                "edges":[{"id":"0","from":"0","to":"1"}],"fillRule":"nonzero"
            })).expect("static line network"));
        }
        if fig_type == "VECTOR"
            && (node.width == 0. || node.height == 0.)
            && node.width.max(node.height) > 0.
        {
            node.width = node.width.max(0.01);
            node.height = node.height.max(0.01);
            untranslated.push(
                "zero-size vector kept with a minimum positive layout box".into(),
            );
        }
        if node.width >= 0. && node.height >= 0. && (node.width < 0.01 || node.height < 0.01) {
            untranslated.push(format!("size={},{}", node.width, node.height));
            node.width = node.width.max(0.01);
            node.height = node.height.max(0.01);
        }
        if let Some(m) = change.get("transform") {
            let unresolved_transform = ["m00", "m01", "m10", "m11"]
                .iter()
                .all(|key| m.get(*key) == Some(&Value::Null));
            if unresolved_transform {
                untranslated.push("transform=NaN".into());
                node.transform = Transform([
                    1.,
                    0.,
                    0.,
                    1.,
                    f64_of(Some(m), "m02"),
                    f64_of(Some(m), "m12"),
                ]);
            } else {
                node.transform = Transform([
                    f64_of(Some(m), "m00"),
                    f64_of(Some(m), "m10"),
                    f64_of(Some(m), "m01"),
                    f64_of(Some(m), "m11"),
                    f64_of(Some(m), "m02"),
                    f64_of(Some(m), "m12"),
                ]);
            }
        }
        node.mask = bool_of(change, "mask").unwrap_or(false);
        if str_of(change, "maskType") == Some("OUTLINE") {
            node.mask_type=Some("outline".into());
        } else if str_of(change, "maskType") == Some("LUMINANCE") {
            node.mask_type = Some("luminance".into());
        } else if let Some(mt) = str_of(change, "maskType").filter(|mt| *mt != "ALPHA") {
            untranslated.push(format!("maskType={mt}"));
        }
        if kind == "frame" {
            node.clip = bool_of(change, "frameMaskDisabled").map_or_else(
                || bool_of(change, "clipsContent").unwrap_or(true),
                |disabled| !disabled,
            );
            if let Some(value) = change.get("layoutGrids") {
                let (grids, incomplete) = properties::layout_grids(value);
                node.layout_grids = grids.into();
                if incomplete { untranslated.push("layoutGrids(partial)".into()); }
            }
            if let Some(value) = change.get("scrollDirection") {
                node.prototype_overflow = properties::prototype_overflow(value);
                if node.prototype_overflow.is_none() { untranslated.push(format!("scrollDirection={value}")); }
            }
        }
        if let Some(value) = change.get("exportSettings") {
            let (settings, retained_fields, incomplete) = properties::export_settings(value);
            node.export_settings = settings.into();
            if !retained_fields.is_empty() {
                node.bindings.insert(
                    "sketchExportFormatFields".into(),
                    serde_json::to_string(&retained_fields).expect("valid export fields json"),
                );
            }
            if incomplete { untranslated.push("exportSettings(partial)".into()); }
        }
        if let Some(behavior) = str_of(change, "scrollBehavior").filter(|value| !matches!(*value, "SCROLLS" | "SCROLLS_WITH_PARENT")) {
            node.bindings.insert("figScrollBehavior".into(), behavior.into());
            if matches!(behavior, "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME" | "FIXED_WHEN_SCROLLING") {
                node.fixed_to_viewport = Some(true);
            } else if behavior == "STICKY_SCROLLS" {
                node.sticky_scroll = Some(true);
            } else {
                untranslated.push(format!("scrollBehavior={behavior} retained as non-executable source metadata"));
            }
        }

        // corners: per-corner radii with the scalar as fallback (TS :557-563).
        // kernel `corner_radius` is polygon/star corner rounding only
        // (authoring_shapes::validate); rectangles keep rounding in `radii`.
        let mut clamp_radius = |raw: f64| -> f64 {
            if !raw.is_finite() {
                0.
            } else if raw > 1e7 {
                untranslated.push(format!("cornerRadius={raw}->1e7"));
                1e7
            } else {
                raw.max(0.)
            }
        };
        let scalar_radius = clamp_radius(f64_of(Some(change), "cornerRadius"));
        if matches!(fig_type, "STAR" | "REGULAR_POLYGON") {
            node.corner_radius = scalar_radius;
        }
        node.radii = [
            change
                .get("rectangleTopLeftCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleTopRightCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleBottomRightCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
            change
                .get("rectangleBottomLeftCornerRadius")
                .and_then(Value::as_f64)
                .map(&mut clamp_radius)
                .unwrap_or(scalar_radius),
        ];
        node.smoothing = change
            .get("cornerSmoothing")
            .and_then(Value::as_f64)
            .unwrap_or(0.);

        if let Some(paints) = change.get("fillPaints").and_then(Value::as_array) {
            for p in paints {
                if let Some(paint) = self.paint(p, untranslated) {
                    node.fills.push(paint);
                }
            }
        }
        if let Some(paints) = change.get("strokePaints").and_then(Value::as_array) {
            let clamp_border = |v: f64| if v.is_finite() { v.clamp(0., 10000.) } else { 0. };
            let mut weight = change
                .get("strokeWeight")
                .and_then(Value::as_f64)
                .map(clamp_border)
                .unwrap_or(1.);
            if bool_of(change, "borderStrokeWeightsIndependent").unwrap_or(false) {
                let borders = [
                    change
                        .get("borderTopWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderRightWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderBottomWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                    change
                        .get("borderLeftWeight")
                        .and_then(Value::as_f64)
                        .map(clamp_border)
                        .unwrap_or(weight),
                ];
                if borders.iter().all(|v| (v - borders[0]).abs() < 1e-9) {
                    weight = borders[0];
                } else if crate::individual_stroke::supports_node(&node) {
                    node.stroke_weights = Some(Box::new(borders));
                } else {
                    untranslated.push("borderStrokeWeightsIndependent(non-uniform)".into());
                }
            }
            let cap = Self::stroke_cap(str_of(change, "strokeCap"));
            if let Some(marker) = &cap.2 {
                untranslated.push(format!("strokeCap={marker}"));
            }
            let join = match str_of(change, "strokeJoin").unwrap_or("MITER") {
                "ROUND" => "round",
                "BEVEL" => "bevel",
                _ => "miter",
            };
            let miter_limit = match authored_miter_limit(change.get("miterLimit")) {
                Ok(limit) => limit,
                Err(note) => {
                    untranslated.push(note);
                    4.
                }
            };
            let dash = change
                .get("dashPattern")
                .and_then(Value::as_array)
                .map(|xs| {
                    let vals: Vec<f64> = xs
                        .iter()
                        .filter_map(|v| v.as_f64())
                        .map(|v| {
                            if v > 0. && v < 1e-6 {
                                if v >= 5e-7 { 1e-6 } else { 0. }
                            } else {
                                v
                            }
                        })
                        .collect();
                    if vals.iter().all(|&v| v == 0.) {
                        String::new()
                    } else {
                        vals.into_iter().map(|v| format!("{v}")).collect::<Vec<_>>().join(" ")
                    }
                })
                .unwrap_or_default();
            for p in paints {
                if let Some(paint) = self.paint(p, untranslated) {
                    node.strokes.push(Stroke {
                        side_weights: None,
                        start_marker: Default::default(),
                        end_marker: cap.1,
                        id: String::new(),
                        paint,
                        width: weight,
                        align: match str_of(change, "strokeAlign") {
                            Some("INSIDE") => "inside",
                            Some("OUTSIDE") => "outside",
                            _ => "center",
                        }
                        .into(),
                        cap: cap.0.into(),
                        join: join.into(),
                        miter_limit,
                        dash: dash.clone(),
                        dash_offset: 0.,
                        center_dashes: false,
                        visible: true,
                        width_profile: Vec::new(),
                    });
                }
            }
        }
        if let Some(effects) = change.get("effects").and_then(Value::as_array) {
            for e in effects {
                let etype = str_of(e, "type").unwrap_or("");
                // Native FOREGROUND_BLUR is the layer blur. Older kiwi schemas
                // and the REST/plugin name LAYER_BLUR are the same kernel blur.
                // Other effect types must be modeled or rejected by validate_record.
                let kind = match etype {
                    "DROP_SHADOW" => "shadow",
                    "INNER_SHADOW" => "inner-shadow",
                    "FOREGROUND_BLUR" | "LAYER_BLUR" => "blur",
                    "BACKGROUND_BLUR" => "background-blur",
                    "GLASS" => "glass",
                    "GRAIN" => "texture",
                    "NOISE" => "noise",
                    _ => continue,
                };
                let (ox, oy) = e
                    .get("offset")
                    .map(|o| (f64_of(Some(o), "x"), f64_of(Some(o), "y")))
                    .unwrap_or((0., 0.));
                let blend = effect_blend_name(str_of(e, "blendMode"), untranslated);
                let show_shadow_behind_node = (kind == "shadow")
                    .then(|| bool_of(e, "showShadowBehindNode").unwrap_or(false));
                let mut radius = f64_of(Some(e), "radius");
                let mut gradient_blur = None;
                if kind == "background-blur" || kind == "blur" {
                    let decision = progressive_background_import(e, Some([node.width, node.height]), kind);
                    if let Some(value) = decision.get("radius").and_then(Value::as_f64) {
                        radius = value;
                    }
                    if let Some(params) = decision.get("gradientBlur") {
                        gradient_blur = Some(serde_json::from_value(params.clone()).expect("admitted gradient blur"));
                    }
                    if let Some(note) = decision.get("note").and_then(Value::as_str) {
                        untranslated.push(note.to_owned());
                    }
                }
                let (noise_params, opacity) = if kind == "noise" {
                    let noise_mode = match str_of(e, "noiseType").unwrap_or("MULTITONE") {
                        "MONOTONE" => "monotone",
                        "DUOTONE" => "duotone",
                        "MULTITONE" => "multitone",
                        other => {
                            untranslated.push(format!("noiseType={other}"));
                            "multitone"
                        }
                    };
                    let density = e
                        .get("density")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or(1.)
                        .clamp(0., 1.);
                    let noise_size = match e.get("noiseSize") {
                        Some(Value::Number(num)) => {
                            let s = num
                                .as_f64()
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(1.)
                                .clamp(0.001, 10_000.);
                            [s, s]
                        }
                        Some(ns) if ns.is_object() => {
                            let sx = ns
                                .get("x")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(1.)
                                .clamp(0.001, 10_000.);
                            let sy = ns
                                .get("y")
                                .and_then(Value::as_f64)
                                .filter(|v| v.is_finite() && *v > 0.)
                                .unwrap_or(sx)
                                .clamp(0.001, 10_000.);
                            [sx, sy]
                        }
                        _ => [1., 1.],
                    };
                    let secondary_color = (noise_mode == "duotone").then(|| {
                        e.get("secondaryColor")
                            .map(|c| fig_color(c, self.display_p3, alpha_of(Some(c))))
                            .unwrap_or_else(|| "#ffffff".into())
                    });
                    let seed = e.get("seed").and_then(|v| {
                        v.as_u64()
                            .map(|n| n as u32)
                            .or_else(|| v.as_i64().map(|n| n as u32))
                    });
                    // Kiwi NoiseEffectMultitone stores `opacity` directly, whereas
                    // Monotone/Duotone keep a dormant default `opacity: 0.15` while
                    // carrying their authored opacity in `color.a`.
                    let op = if noise_mode == "multitone" {
                        e.get("opacity")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite())
                            .unwrap_or_else(|| alpha_of(e.get("color")))
                            .clamp(0., 1.)
                    } else if e
                        .get("color")
                        .and_then(|c| c.get("a"))
                        .and_then(Value::as_f64)
                        .is_some()
                    {
                        alpha_of(e.get("color"))
                    } else {
                        e.get("opacity")
                            .and_then(Value::as_f64)
                            .filter(|v| v.is_finite())
                            .unwrap_or(1.)
                            .clamp(0., 1.)
                    };
                    (
                        Some(crate::scene::NoiseParameters {
                            mode: noise_mode.into(),
                            density,
                            noise_size,
                            secondary_color,
                            seed,
                        }),
                        op,
                    )
                } else {
                    (None, alpha_of(e.get("color")))
                };
                node.effects.push(Effect {
                    id: String::new(),
                    kind: kind.into(),
                    visible: bool_of(e, "visible").unwrap_or(true),
                    radius: if kind == "noise" { 0. } else { radius },
                    x: ox,
                    y: oy,
                    spread: f64_of(Some(e), "spread"),
                    color: e
                        .get("color")
                        .map(|c| fig_color(c, self.display_p3, 1.))
                        .unwrap_or_else(|| "#000000".into()),
                    opacity,
                    blend,
                    amount: if kind == "noise" {
                        noise_params.as_ref().map_or(0., |np| np.density)
                    } else {
                        0.
                    },
                    glass: if kind == "glass" { Some(crate::scene::GlassParameters {
                        bevel_size: e.get("bevelSize").and_then(Value::as_f64),
                        splay: e.get("reflectionDistance").and_then(Value::as_f64).filter(|value| *value != 0.),
                        depth: f64_of(Some(e), "refractionRadius"),
                        refraction: f64_of(Some(e), "refractionIntensity"),
                        dispersion: f64_of(Some(e), "chromaticAberration"),
                        light_angle: f64_of(Some(e), "specularAngle"),
                        light_intensity: f64_of(Some(e), "specularIntensity"),
                    }) } else { None },
                    texture: if kind == "texture" { Some(crate::scene::TextureParameters {
                        noise_size: e.get("noiseSize")
                            .map(|ns| [
                                f64_of(Some(ns), "x").clamp(0.001, 10_000.),
                                f64_of(Some(ns), "y").clamp(0.001, 10_000.),
                            ])
                            .unwrap_or([8., 8.]),
                        clip_to_shape: bool_of(e, "clipToShape").unwrap_or(false),
                        noise: None,
                    }) } else { None },
                    noise: noise_params,
                    gradient_blur,
                    inactive_gradient_blur: None,
                    show_shadow_behind_node,
                    shadow_knockout: false,
                    sketch_backdrop: false,
                    color_controls: None,
                    zoom_blur: None, motion_angle: 0., motion_zoom_origin: None,
                });
            }
        }

        // Prototype reactions are assembled after node ids exist. See
        // fig_prototype::install_fig_prototype. `reactions` is not a kiwi field.

        match fig_type {
            "TEXT" | "TABLE_CELL" | "TEXT_PATH" => {
                if fig_type == "TEXT_PATH" {
                    untranslated.push("TEXT_PATH imported as editable text".into());
                }
                self.import_text(&mut node, change, untranslated);
            }
            "TRANSFORM" => {
                if let Some(modifiers) = change.get("transformModifiers").and_then(Value::as_array)
                    && !modifiers.is_empty()
                {
                    untranslated.push(format!("transformModifiers={}", modifiers.len()));
                }
            }
            "ELLIPSE" => {
                if let Some(arc)=change.get("arcData") {
                    let start=f64_of(Some(arc),"startingAngle");
                    let mut sweep=f64_of(Some(arc),"endingAngle")-start;
                    if sweep.abs()==(std::f64::consts::TAU as f32) as f64 {sweep=std::f64::consts::TAU.copysign(sweep);}
                    node.arc=Some(crate::scene::EllipseArc {start_angle:start,sweep_angle:sweep,inner_radius:f64_of(Some(arc),"innerRadius")});
                }
            }
            "STAR" | "REGULAR_POLYGON" => {
                node.points = change.get("count").and_then(Value::as_u64).unwrap_or(5) as usize;
                // the native schema calls it starInnerScale
                node.inner_radius = change
                    .get("starInnerScale")
                    .and_then(Value::as_f64)
                    .unwrap_or_default();
            }
            "BOOLEAN_OPERATION" => {
                node.boolean_operation = match str_of(change, "booleanOperation") {
                    Some("INTERSECT") => Some(crate::boolean::Operation::Intersect),
                    Some("SUBTRACT") => Some(crate::boolean::Operation::Subtract),
                    Some("XOR") => Some(crate::boolean::Operation::Exclude),
                    None | Some("UNION") => Some(crate::boolean::Operation::Union),
                    Some(other) => return Err(Error::Unsupported(format!("booleanOperation={other}"))),
                };
                let baked = |field: &str| change[field].as_array().is_some_and(|items| !items.is_empty());
                if baked("strokeGeometry")
                    && !node.fills.iter().any(|p| p.visible && p.opacity > 0.)
                    && node.strokes.iter().any(|s| s.paint.visible && s.paint.opacity > 0.)
                {
                    node.fills = node.strokes.drain(..).map(|s| s.paint).collect();
                    node.bindings.insert("figBooleanStrokeOperands".into(), "true".into());
                } else if node.boolean_operation == Some(crate::boolean::Operation::Union)
                    && !baked("fillGeometry") && !baked("strokeGeometry")
                {
                    node.bindings.insert("figBooleanStrokeOperands".into(), "unbaked-union".into());
                }
            }
            "SYMBOL" => {
                if let Some(g) = change.get("guid") {
                    node.bindings.insert("symbolID".into(), guid_string(g));
                }
                node.component = Some((crate::components::Component::default()).into());
            }
            "INSTANCE" => {
                // Resolve references and literal values after tree assembly.
                node.instance = Some((crate::components::Instance {
                    component_id: String::new(), overrides: BTreeMap::new(),
                    property_values: BTreeMap::new(), slot_contents: Default::default(),
                }).into());
            }
            "STICKY" => {
                // Whiteboard sticky: frame + BoardContent{sticky}; the
                // characters survive as node text.
                node.board = Some((crate::scene::BoardContent {
                    language: None,
                    kind: "sticky".into(),
                    rows: None,
                    columns: None,
                }).into());
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
                if let Some(size) = change.get("fontSize").and_then(Value::as_f64) {
                    node.font_size = size.max(1.);
                }
                // Per-segment styles (21 号 gap list): the sticky textData
                // carries the same characterStyleIDs/styleOverrideTable the
                // TEXT pipeline decodes, so runs import verbatim; without a
                // style table the whole string keeps the node-level style
                // (整段回退). Rendering v1 still draws the whole string —
                // storage stays faithful for the per-run renderer.
                if !node.text.is_empty() {
                    node.text_runs = styled_text_runs(
                        &td,
                        &node.text,
                        self.display_p3,
                        node.font_size,
                        str_of(change, "textDecoration"),
                        untranslated,
                        &mut weight::WeightSlots::default(),
                    )
                    .into();
                }
            }
            "CODE_BLOCK" => {
                // Code block: language maps onto the kernel board language
                // set; unsupported languages degrade to plain with a note.
                let language = match str_of(change, "codeBlockLanguage") {
                    Some("JAVASCRIPT") => Some("javascript".to_string()),
                    Some("TYPESCRIPT") => Some("typescript".to_string()),
                    Some("JSON") => Some("json".to_string()),
                    Some("PYTHON") => Some("python".to_string()),
                    Some("RUST") => Some("rust".to_string()),
                    Some("PLAINTEXT") => Some("plain".to_string()),
                    Some(other) => {
                        untranslated.push(format!("codeBlockLanguage={other}"));
                        None
                    }
                    None => None,
                };
                node.board = Some((crate::scene::BoardContent {
                    language,
                    kind: "code-block".into(),
                    rows: None,
                    columns: None,
                }).into());
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
            }
            "SHAPE_WITH_TEXT" => {
                // Six whiteboard shapes have kernel board kinds; the rest of
                // the fig shape family is rejected by name upstream.
                let kind = match str_of(change, "shapeWithTextType") {
                    Some("SQUARE") => "shape-whiteboard-square",
                    Some("ELLIPSE") => "shape-whiteboard-ellipse",
                    Some("DIAMOND") => "shape-whiteboard-diamond",
                    Some("TRIANGLE_UP") => "shape-whiteboard-triangle-up",
                    Some("TRIANGLE_DOWN") => "shape-whiteboard-triangle-down",
                    Some("ROUNDED_RECTANGLE") => "shape-whiteboard-rounded-rectangle",
                    _ => unreachable!("classification pass filters unsupported shapes"),
                };
                node.board = Some((crate::scene::BoardContent {
                    language: None,
                    kind: kind.into(),
                    rows: None,
                    columns: None,
                }).into());
                let td = change.get("textData").cloned().unwrap_or(Value::Null);
                if let Some(text) = str_of(&td, "characters") {
                    node.text = text.into();
                }
            }
            "TABLE" => {
                // Table dimensions come from the row/column size maps; the
                // kernel board enforces 1..=50 rows × 1..=30 columns with a
                // 600-cell budget, checked by the classification pass.
                let count = |field: &str| -> usize {
                    change
                        .get(field)
                        .and_then(|m| m.get("entries"))
                        .and_then(Value::as_array)
                        .map(Vec::len)
                        .unwrap_or(0)
                };
                node.board = Some((crate::scene::BoardContent {
                    language: None,
                    kind: "table".into(),
                    rows: Some(count("tableRowHeights") as u32),
                    columns: Some(count("tableColumnWidths") as u32),
                }).into());
            }
            "CONNECTOR" => {
                // Connector endpoints: fig ConnectorEndpoint{endpointNodeID,
                // position, magnet} → kernel Endpoint{node_id, point}. The
                // kernel requires an anchor for attached endpoints, so the
                // magnet edge maps onto the unit-side anchor point.
                let magnet_anchor = |magnet: &str| -> (Option<crate::math::Point>, bool) {
                    match magnet {
                        "TOP" => (Some(crate::math::Point::new(0.5, 0.)), false),
                        "BOTTOM" => (Some(crate::math::Point::new(0.5, 1.)), false),
                        "LEFT" => (Some(crate::math::Point::new(0., 0.5)), false),
                        "RIGHT" => (Some(crate::math::Point::new(1., 0.5)), false),
                        "CENTER" => (Some(crate::math::Point::new(0.5, 0.5)), false),
                        // AUTO picks the nearest edge automatically; the
                        // nearest kernel approximation is the center anchor
                        "AUTO" => (Some(crate::math::Point::new(0.5, 0.5)), true),
                        // NONE magnets only float freely; attached endpoints
                        // still need an anchor, so degrade to center
                        _ => (Some(crate::math::Point::new(0.5, 0.5)), true),
                    }
                };
                let endpoint = |v: &Value, untranslated: &mut Vec<String>| {
                    let pos = v.get("position").cloned().unwrap_or(Value::Null);
                    let magnet = str_of(v, "magnet").unwrap_or("AUTO");
                    let (anchor, approximate) = magnet_anchor(magnet);
                    if approximate {
                        untranslated.push(format!("connectorMagnet={magnet}->center"));
                    }
                    crate::connectors::Endpoint {
                        point: crate::math::Point::new(
                            f64_of(Some(&pos), "x"),
                            f64_of(Some(&pos), "y"),
                        ),
                        node_id: v.get("endpointNodeID").map(guid_string),
                        anchor,
                    }
                };
                let style = match str_of(change, "connectorLineStyle") {
                    Some("ELBOWED") => "elbow",
                    Some("CURVED") => {
                        untranslated.push("connectorLineStyle=CURVED".into());
                        "straight"
                    }
                    _ => "straight",
                };
                let (from, to) = (
                    change
                        .get("connectorStart")
                        .map(|v| endpoint(v, untranslated))
                        .unwrap_or_else(|| crate::connectors::Endpoint {
                            point: crate::math::Point::new(0., 0.),
                            node_id: None,
                            anchor: None,
                        }),
                    change
                        .get("connectorEnd")
                        .map(|v| endpoint(v, untranslated))
                        .unwrap_or_else(|| crate::connectors::Endpoint {
                            point: crate::math::Point::new(0., 0.),
                            node_id: None,
                            anchor: None,
                        }),
                );
                node.connector = Some((crate::connectors::Connector {
                    from,
                    to,
                    style: style.into(),
                }).into());
            }
            _ => {}
        }
        // vector networks: blob index → binary network → kernel geometry
        if matches!(fig_type, "VECTOR" | "BRUSH")
            && let Some(vd) = change.get("vectorData")
            && let Some(blob_id) = vd.get("vectorNetworkBlob").and_then(Value::as_u64)
        {
            let scale = vd
                .get("normalizedSize")
                .map(|size| {
                    (
                        positive_axis_scale(node.width, f64_of(Some(size), "x")),
                        positive_axis_scale(node.height, f64_of(Some(size), "y")),
                    )
                })
                .unwrap_or((1., 1.));
            let blob = self
                .kiwi_blob(blob_id)
                .ok_or_else(|| Error::Malformed("FIG vector blob is missing".into()))?;
            let mut decoded = crate::fig_geometry::decode_network(blob, scale.0, scale.1)
                .or_else(|err| {
                    if change["fillGeometry"].as_array().is_none_or(Vec::is_empty) {
                        return Err(err);
                    }
                    let stroke = crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)?;
                    untranslated.push(format!("using baked fill contours for vector network: {err}"));
                    Ok(stroke)
                }).map_err(Error::Malformed)?;
            if scalar_radius>0.||vd.get("styleOverrideTable").is_some(){
                if !crate::fig_geometry::round_network(&mut decoded,scalar_radius,node.smoothing,
                    vd.get("styleOverrideTable").unwrap_or(&Value::Null)).map_err(Error::Malformed)? {
                    untranslated.push("vector corner styles require unsupported contour/smoothing semantics".into());
                }
            }
            if decoded
                .vertex_styles
                .iter()
                .chain(&decoded.region_styles)
                .any(|id| *id != 0)
            {
                untranslated.push(
                    "vector vertex/region style overrides require source style mapping".into(),
                );
            }
            node.network = decoded.network.map(Into::into);
            node.vector_geometry = decoded.vector_geometry;
            if let Some(name) = decoded.stroke_cap.as_deref() {
                let cap = Self::stroke_cap(Some(name));
                for stroke in &mut node.strokes {
                    stroke.cap = cap.0.into();
                    stroke.end_marker = cap.1;
                }
            }
            if let Some(name) = decoded.stroke_join.as_deref() {
                let join = match name {
                    "ROUND" => "round",
                    "BEVEL" => "bevel",
                    _ => "miter",
                };
                for stroke in &mut node.strokes {
                    stroke.join = join.into();
                }
            }
        }
        if matches!(fig_type, "VECTOR" | "BRUSH")
            && let Some(entries) = change
                .get("fillGeometry")
                .and_then(Value::as_array)
                .filter(|v| !v.is_empty())
        {
            let (fill, rule) = self.baked_geometry(entries)?;
            let stroke = if change.get("strokeBrushGuid").is_some()
                || fig_type == "BRUSH" && node.strokes.is_empty()
            {
                fill.clone()
            } else if let Some(geometry) = &node.vector_geometry {
                geometry.paths().map_err(Error::Malformed)?.1
            } else if let Some(network) = &node.network {
                network.paths().map_err(Error::Malformed)?.1
            } else if node.strokes.iter().any(|s| s.visible && s.width > 0.) {
                return Err(Error::Unsupported(
                    "FIG fill outline has no corresponding stroke path".into(),
                ));
            } else {
                fill.clone()
            };
            let mut geometry = crate::vector_geometry::VectorGeometry::from_paths(&fill, &stroke, rule)
                .map_err(Error::Malformed)?;
            if fig_type == "VECTOR" && change.get("strokeBrushGuid").is_none() {
                geometry.corner_source = node.vector_geometry.as_ref().and_then(|g| g.corner_source.clone());
            }
            node.vector_geometry = Some(geometry.into());
            node.network = None;
        }
        if fig_type == "BRUSH" {
            let btype = str_of(change, "brushType").unwrap_or("unknown");
            if !matches!(btype, "STRETCH" | "SCATTER") {
                untranslated.push(format!("brushType={btype}"));
            }
            if node.vector_geometry.is_none() && node.network.is_none() {
                untranslated.push(format!("Brush preset {:?} has no usable outline", node.name));
            }
        }
        Self::import_dynamic_stroke(&mut node, change, untranslated);
        Self::import_variable_width_points(&mut node, change, untranslated);
        if change.get("scene3d").is_some() || change.get("transform3d").is_some() || change.get("transformOrigin").is_some() {
            let decision = spatial::decide_fig_spatial(&spatial::FigSpatialInput {
                kind: &node.kind,
                graphic: node.graphic,
                width: node.width,
                height: node.height,
                scene3d: change.get("scene3d"),
                transform3d: change.get("transform3d"),
                transform_origin: change.get("transformOrigin"),
            });
            if let Some(effects) = decision.spatial {
                node.spatial = Some(Box::new(effects));
            }
            untranslated.extend(decision.notes);
        }
        Ok(node)
    }

    fn baked_geometry(&self, entries: &[Value]) -> Result<(crate::path::Path, &'static str), Error> {
        let winding = |entry: &Value| match str_of(entry, "windingRule") {
            Some("ODD" | "EVENODD") => "evenodd",
            _ => "nonzero",
        };
        let rule = entries.first().map_or("nonzero", winding);
        let mut fill = crate::path::Path::default();
        for entry in entries {
            if winding(entry) != rule {
                return Err(Error::Unsupported("Mixed FIG fill winding requires separate paint geometry".into()));
            }
            let blob = entry.get("commandsBlob").and_then(Value::as_u64)
                .and_then(|index| usize::try_from(index).ok())
                .and_then(|index| self.kiwi_blobs.get(index))
                .ok_or_else(|| Error::Malformed("FIG baked geometry blob unavailable".into()))?;
            let path = crate::fig_geometry::decode_fill_commands(blob).map_err(Error::Malformed)?;
            if fill.commands.len() + path.commands.len() > crate::vector_geometry::MAX_COMMANDS {
                return Err(Error::Malformed("FIG baked geometry exceeds its command allowance".into()));
            }
            fill.commands.extend(path.commands);
        }
        Ok((fill, rule))
    }

    fn styled_mixed_vector(&self, record: &Value, notes: &mut Vec<String>) -> Result<Option<(Node, Vec<Node>)>, Error> {
        let Some(entries) = record["fillGeometry"].as_array().filter(|entries|
            entries.iter().any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
            && entries.iter().any(|entry| str_of(entry, "windingRule") == Some("NONZERO")))
        else { return Ok(None) };
        if str_of(record, "type") != Some("VECTOR") { return Ok(None) }
        if bool_of(record, "mask") == Some(true) || record.get("strokeBrushGuid").is_some() {
            return Err(Error::Unsupported("Mixed FIG fill geometry requires an ordinary vector layer".into()));
        }
        let source = &record["vectorData"];
        let blob = source["vectorNetworkBlob"].as_u64().and_then(|id| self.kiwi_blob(id))
            .ok_or_else(|| Error::Malformed("Mixed FIG fill geometry has no source network".into()))?;
        let mut without_geometry = record.clone();
        if let Some(fields) = without_geometry.as_object_mut() {
            fields.remove("fillGeometry");
            fields.remove("vectorData");
        }
        let mut layer = self.node(&without_geometry, notes)?;
        let normalized = source.get("normalizedSize");
        let scale = normalized.map(|size| (
            positive_axis_scale(layer.width, f64_of(Some(size), "x")),
            positive_axis_scale(layer.height, f64_of(Some(size), "y")),
        )).unwrap_or((1., 1.));
        let decoded = crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)
            .map_err(Error::Malformed)?;
        if decoded.region_styles.len() != entries.len() {
            return Err(Error::Unsupported("Mixed FIG fill geometry does not cover every source region".into()));
        }
        let mut children = Vec::with_capacity(entries.len() + 1);
        let mut commands = 0usize;
        for (index, entry) in entries.iter().enumerate() {
            let style = entry["styleID"].as_u64().unwrap_or(0);
            let (path, rule) = self.baked_geometry(std::slice::from_ref(entry))?;
            if u64::from(decoded.region_styles[index]) != style || decoded.region_windings[index] != rule {
                return Err(Error::Unsupported("Mixed FIG baked fill does not match its source region".into()));
            }
            commands += path.commands.len();
            if commands > crate::vector_geometry::MAX_COMMANDS {
                return Err(Error::Malformed("FIG baked geometry exceeds its command allowance".into()));
            }
            let paints = if style == 0 {
                layer.fills.clone()
            } else {
                let table = source["styleOverrideTable"].as_array().into_iter().flatten();
                let mut matches = table.filter(|entry| entry["styleID"].as_u64() == Some(style));
                let definition = matches.next().filter(|_| matches.next().is_none())
                    .ok_or_else(|| Error::Unsupported("Mixed FIG region has no unique paint style".into()))?;
                if let Some(link) = definition.get("inheritFillStyleID")
                    && !(link["sessionID"].as_u64() == Some(u64::from(u32::MAX))
                        && link["localID"].as_u64() == Some(u64::from(u32::MAX))) {
                    return Err(Error::Unsupported("Mixed FIG regions with inherited paint styles are not supported".into()));
                }
                if let Some(raw_paints) = definition.get("fillPaints") {
                    let source_paints = raw_paints.as_array()
                        .ok_or_else(|| Error::Unsupported("Mixed FIG region has no literal fill paints".into()))?;
                    let paints: Vec<_> = source_paints.iter().filter_map(|paint| self.paint(paint, notes)).collect();
                    if paints.len() != source_paints.len() {
                        return Err(Error::Unsupported("Mixed FIG region fill cannot be represented".into()));
                    }
                    paints
                } else {
                    layer.fills.clone()
                }
            };
            let mut fill = crate::facet::sample_node(&format!("{}:region:{index}", layer.id), "vector");
            fill.name = format!("Fill region {}", index + 1);
            fill.width = layer.width;
            fill.height = layer.height;
            fill.fills = paints;
            fill.vector_geometry = Some(crate::vector_geometry::VectorGeometry::from_paths(&path, &path, rule)
                .map_err(Error::Malformed)?.into());
            children.push(fill);
        }
        if !layer.strokes.is_empty() {
            let mut stroke = crate::facet::sample_node(&format!("{}:region-stroke", layer.id), "vector");
            stroke.name = "Source stroke".into();
            stroke.width = layer.width;
            stroke.height = layer.height;
            stroke.strokes = std::mem::take(&mut layer.strokes);
            stroke.vector_geometry = decoded.vector_geometry;
            children.push(stroke);
        }
        layer.kind = "group".into();
        layer.fills.clear();
        Ok(Some((layer, children)))
    }

    fn import_dynamic_stroke(node: &mut Node, change: &Value, untranslated: &mut Vec<String>) {
        let settings = if let Some(dyn_val) = change.get("dynamicStrokeSettings") {
            Some(dyn_val)
        } else if let Some(complex) = change.get("complexStrokeProperties") {
            let entry = complex
                .as_array()
                .and_then(|arr| {
                    arr.iter()
                        .find(|item| matches!(str_of(item, "type"), None | Some("DYNAMIC")))
                        .or_else(|| arr.first())
                })
                .unwrap_or(complex);
            let inner = entry.get("dynamicStrokeSettings").unwrap_or(entry);
            match str_of(entry, "type") {
                None | Some("DYNAMIC") => Some(inner),
                Some(other) => {
                    untranslated.push(format!("complexStrokeProperties.type={other}"));
                    None
                }
            }
        } else {
            None
        };
        let Some(settings) = settings else { return; };
        let frequency = f64_of(Some(settings), "frequency").clamp(0., 100.);
        let wiggle = f64_of(Some(settings), "wiggle").clamp(0., 100.);
        let smoothen = f64_of(Some(settings), "smoothen").clamp(0., 1.);
        let seed = change
            .get("strokeSeed")
            .and_then(Value::as_u64)
            .map(|v| (v ^ (v >> 32)) as u32);
        let dyn_stroke = crate::vector_brush::DynamicStroke {
            frequency,
            wiggle,
            smoothen,
            seed,
        };
        if matches!(node.kind.as_str(), "text" | "slice")
            || node.boolean_operation.is_some()
            || dyn_stroke.validate().is_err()
        {
            untranslated.push("dynamicStrokeSettings requires a non-boolean vector or shape".into());
            return;
        }
        node.dynamic_stroke = Some(Box::new(dyn_stroke));
    }

    fn import_variable_width_points(node: &mut Node, change: &Value, untranslated: &mut Vec<String>) {
        let Some(entries) = change
            .get("variableWidthPoints")
            .and_then(Value::as_array)
            .filter(|v| !v.is_empty() && v.len() <= 512)
        else {
            return;
        };
        if node.strokes.is_empty() || node.kind == "text" {
            return;
        }
        let seg_count = node
            .network
            .as_ref()
            .map(|g| g.edges.len().max(1))
            .unwrap_or_else(|| if node.kind == "ellipse" { 4 } else { 1 });
        let multi_seg = seg_count > 1
            && entries
                .iter()
                .any(|e| e.get("segmentId").and_then(Value::as_i64).unwrap_or(0) > 0);
        let mut points: Vec<crate::stroke::WidthPoint> = entries
            .iter()
            .filter_map(|entry| {
                let raw_pos = entry.get("position").and_then(Value::as_f64)?;
                if !raw_pos.is_finite() {
                    return None;
                }
                let seg = entry
                    .get("segmentId")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .max(0) as usize;
                let position = if multi_seg {
                    ((seg.min(seg_count - 1) as f64 + raw_pos.clamp(0., 1.)) / seg_count as f64)
                        .clamp(0., 1.)
                } else {
                    raw_pos.clamp(0., 1.)
                };
                let ascent = entry.get("ascent").and_then(Value::as_f64).unwrap_or(0.5);
                let descent = entry.get("descent").and_then(Value::as_f64).unwrap_or(0.5);
                Some(crate::stroke::WidthPoint {
                    position,
                    left: (ascent * 2.).clamp(0., 4.),
                    right: (descent * 2.).clamp(0., 4.),
                })
            })
            .collect();
        if points.is_empty() {
            return;
        }
        points.sort_by(|a, b| a.position.total_cmp(&b.position));
        points.dedup_by(|b, a| (b.position - a.position).abs() < 1e-5);
        if points.len() == 1 && points[0].position > 1e-4 && points[0].position < 1. - 1e-4 {
            points.insert(
                0,
                crate::stroke::WidthPoint {
                    position: 0.,
                    left: 1.,
                    right: 1.,
                },
            );
            points.push(crate::stroke::WidthPoint {
                position: 1.,
                left: 1.,
                right: 1.,
            });
        } else if let (Some(first), Some(last)) = (points.first().copied(), points.last().copied())
            && first.position == 0.
            && last.position == 1.
            && ((first.left - last.left).abs() > 1e-9 || (first.right - last.right).abs() > 1e-9)
        {
            if let Ok((_, path)) = node.paths()
                && path
                    .commands
                    .iter()
                    .any(|c| matches!(c, crate::path::Command::Close))
            {
                let last_mut = points.last_mut().unwrap();
                last_mut.left = first.left;
                last_mut.right = first.right;
            }
        }
        for stroke in &mut node.strokes {
            stroke.width_profile = points.clone();
        }
        if node.validate_strokes().is_err() {
            for stroke in &mut node.strokes {
                stroke.width_profile.clear();
            }
            untranslated.push("variableWidthPoints requires an unbranched stroke path".into());
        }
    }

    fn path_to_guide_network(path: &crate::path::Path, fill_rule: &str) -> Option<crate::scene::Network> {
        use crate::path::Command;
        let mut vertices = Vec::new();
        let mut edges = Vec::new();
        let add_vertex = |vertices: &mut Vec<crate::scene::Vertex>, p: crate::math::Point| -> usize {
            let idx = vertices.len();
            vertices.push(crate::scene::Vertex {
                id: format!("v{idx}"),
                x: p.x,
                y: p.y,
            });
            idx
        };
        let mut start: Option<usize> = None;
        let mut cur: Option<usize> = None;
        for cmd in &path.commands {
            if vertices.len() > 4096 || edges.len() > 4096 {
                return None;
            }
            match *cmd {
                Command::Move(p) => {
                    let idx = add_vertex(&mut vertices, p);
                    start = Some(idx);
                    cur = Some(idx);
                }
                Command::Line(p) => {
                    let from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    if from != to {
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                    cur = Some(to);
                }
                Command::Quad(ctrl, p) => {
                    let from = cur?;
                    let a_pt = vertices[from].point();
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    edges.push(crate::scene::Edge {
                        id: format!("e{}", edges.len()),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(a_pt.lerp(ctrl, 2. / 3.)),
                        c2: Some(p.lerp(ctrl, 2. / 3.)),
                    });
                    cur = Some(to);
                }
                Command::Cubic(c1, c2, p) => {
                    let from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let to = if (p - fp).length() <= 1e-9 && from != first {
                        first
                    } else {
                        add_vertex(&mut vertices, p)
                    };
                    edges.push(crate::scene::Edge {
                        id: format!("e{}", edges.len()),
                        from: format!("v{from}"),
                        to: format!("v{to}"),
                        c1: Some(c1),
                        c2: Some(c2),
                    });
                    cur = Some(to);
                }
                Command::Arc {
                    center,
                    radius,
                    start: a_start,
                    sweep,
                } => {
                    let mut from = cur?;
                    let first = start?;
                    let fp = vertices[first].point();
                    let steps = ((sweep.abs() / std::f64::consts::FRAC_PI_4).ceil().max(1.) as usize).min(64);
                    let da = sweep / steps as f64;
                    let alpha = 4. / 3. * (da * 0.25).tan();
                    for step in 0..steps {
                        let a0 = a_start + step as f64 * da;
                        let a1 = a0 + da;
                        let (s0, c0) = a0.sin_cos();
                        let (s1, c1_ang) = a1.sin_cos();
                        let p0 = crate::math::Point::new(center.x + radius.x * c0, center.y + radius.y * s0);
                        let p3 = crate::math::Point::new(center.x + radius.x * c1_ang, center.y + radius.y * s1);
                        let ctrl1 = crate::math::Point::new(p0.x - alpha * radius.x * s0, p0.y + alpha * radius.y * c0);
                        let ctrl2 = crate::math::Point::new(p3.x + alpha * radius.x * s1, p3.y - alpha * radius.y * c1_ang);
                        let to = if step + 1 == steps && (p3 - fp).length() <= 1e-6 && from != first {
                            first
                        } else {
                            add_vertex(&mut vertices, p3)
                        };
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: Some(ctrl1),
                            c2: Some(ctrl2),
                        });
                        from = to;
                    }
                    cur = Some(from);
                }
                Command::Close => {
                    let (from, to) = (cur?, start?);
                    if from != to {
                        edges.push(crate::scene::Edge {
                            id: format!("e{}", edges.len()),
                            from: format!("v{from}"),
                            to: format!("v{to}"),
                            c1: None,
                            c2: None,
                        });
                    }
                    cur = Some(to);
                }
                _ => return None,
            }
        }
        if vertices.is_empty() || edges.is_empty() || vertices.len() > 4096 || edges.len() > 4096 {
            return None;
        }
        Some(crate::scene::Network {
            vertices,
            edges,
            fill_rule: if fill_rule == "evenodd" { "evenodd" } else { "nonzero" }.into(),
            filled_faces: None,
            curve_modes: None,
        })
    }

    fn brush_source_network(&self, brush_node: &Node, brush_record: &Value) -> Option<crate::scene::Network> {
        if brush_record
            .get("fillPaints")
            .and_then(Value::as_array)
            .is_some_and(|paints| paints.iter().filter(|p| bool_of(p, "visible").unwrap_or(true)).count() > 1)
        {
            return None;
        }
        if let Some(entries) = brush_record.get("fillGeometry").and_then(Value::as_array)
            && entries.len() > 1
            && entries
                .iter()
                .any(|e| e.get("styleID").and_then(Value::as_u64).unwrap_or(0) != 0)
        {
            return None;
        }
        if let Some(geom) = &brush_node.vector_geometry {
            if let Ok(net) = geom.network(4096)
                && net.edges.len() <= 4096
            {
                return Some(net);
            }
            if let Ok((fill, _)) = geom.paths()
                && let Some(net) = Self::path_to_guide_network(&fill, &geom.fill_rule)
            {
                return Some(net);
            }
        }
        if let Some(net) = &brush_node.network
            && net.vertices.len() <= 4096
            && net.edges.len() <= 4096
        {
            return Some((**net).clone());
        }
        None
    }

    fn sanitize_brush_guide(mut net: crate::scene::Network) -> Option<crate::scene::Network> {
        net.filled_faces = None;
        let by_id: std::collections::HashMap<&str, crate::math::Point> = net
            .vertices
            .iter()
            .map(|v| (v.id.as_str(), v.point()))
            .collect();
        let mut remap: std::collections::HashMap<String, String> = net
            .vertices
            .iter()
            .map(|v| (v.id.clone(), v.id.clone()))
            .collect();
        let resolve = |id: &str, map: &std::collections::HashMap<String, String>| {
            let mut cur = id;
            for _ in 0..net.vertices.len() {
                match map.get(cur) {
                    Some(next) if next != cur => cur = next.as_str(),
                    _ => break,
                }
            }
            cur.to_string()
        };
        let mut clean_edges = Vec::with_capacity(net.edges.len());
        for mut edge in net.edges {
            let a = resolve(&edge.from, &remap);
            let b = resolve(&edge.to, &remap);
            let (Some(&pa), Some(&pb)) = (by_id.get(a.as_str()), by_id.get(b.as_str())) else {
                return None;
            };
            let chord = (pb - pa).length();
            let span = chord
                .max(edge.c1.map_or(0., |c| (c - pa).length()))
                .max(edge.c2.map_or(0., |c| (c - pb).length()));
            if chord <= 1e-4 && span <= 4.0 {
                if a != b {
                    remap.insert(b, a);
                }
                continue;
            }
            edge.from = a;
            edge.to = b;
            clean_edges.push(edge);
        }
        if clean_edges.is_empty() {
            return None;
        }
        let used: std::collections::HashSet<&str> = clean_edges
            .iter()
            .flat_map(|e| [e.from.as_str(), e.to.as_str()])
            .collect();
        net.vertices.retain(|v| used.contains(v.id.as_str()));
        net.edges = clean_edges;
        Some(net)
    }

    fn guide_network_for_brush(&self, node: &Node, change: &Value) -> Option<crate::scene::Network> {
        let fig_type = str_of(change, "type").unwrap_or("");
        if fig_type == "VECTOR" {
            let vd = change.get("vectorData")?;
            let blob_id = vd.get("vectorNetworkBlob").and_then(Value::as_u64)?;
            if let Some(net) = &node.network
                && net.vertices.len() <= 4096
                && net.edges.len() <= 4096
            {
                return Self::sanitize_brush_guide((**net).clone());
            }
            let scale = vd
                .get("normalizedSize")
                .map(|size| {
                    (
                        positive_axis_scale(node.width, f64_of(Some(size), "x")),
                        positive_axis_scale(node.height, f64_of(Some(size), "y")),
                    )
                })
                .unwrap_or((1., 1.));
            let blob = self.kiwi_blob(blob_id)?;
            let decoded = crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1).ok()?;
            if let Some(net) = decoded.network
                && net.vertices.len() <= 4096
                && net.edges.len() <= 4096
            {
                return Self::sanitize_brush_guide(net);
            }
            if let Some(geom) = decoded.vector_geometry
                && let Ok((_, stroke_path)) = geom.paths()
            {
                return Self::path_to_guide_network(&stroke_path, "nonzero")
                    .and_then(Self::sanitize_brush_guide);
            }
            return None;
        }
        if let Some(net) = &node.network
            && net.vertices.len() <= 4096
            && net.edges.len() <= 4096
            && node.children.is_empty()
        {
            return Self::sanitize_brush_guide((**net).clone());
        }
        if matches!(node.kind.as_str(), "line" | "ellipse" | "rectangle" | "polygon" | "star")
            && node.children.is_empty()
        {
            let mut plain = node.clone();
            plain.dynamic_stroke = None;
            plain.vector_brush = None;
            let (_, stroke_path) = plain.paths().ok()?;
            return Self::path_to_guide_network(&stroke_path, "nonzero")
                .and_then(Self::sanitize_brush_guide);
        }
        None
    }

    fn try_parametric_brush_stroke(
        &self,
        node: &mut Node,
        change: &Value,
        brush_node: &Node,
        brush_record: &Value,
    ) -> Option<Vec<Node>> {
        if node.strokes.len() != 1
            || !node.children.is_empty()
            || node.mask
            || node.boolean_operation.is_some()
            || change.get("inheritFillStyleID").is_some()
        {
            return None;
        }
        let btype = str_of(brush_record, "brushType")?;
        if !matches!(btype, "STRETCH" | "SCATTER") {
            return None;
        }
        let source = self.brush_source_network(brush_node, brush_record)?;
        let guide = self.guide_network_for_brush(node, change)?;
        let stroke = &node.strokes[0];
        if !stroke.visible || stroke.width <= 0. {
            return None;
        }
        let width = stroke.width.clamp(0.001, 10000.);
        let seed = change
            .get("strokeSeed")
            .and_then(Value::as_u64)
            .map(|v| (v ^ (v >> 32)) as u32)
            .unwrap_or(1);
        let direction = match change
            .get("stretchStrokeSettings")
            .and_then(|s| str_of(s, "orientation"))
            .or_else(|| {
                brush_record
                    .get("stretchStrokeSettings")
                    .and_then(|s| str_of(s, "orientation"))
            }) {
            Some("REVERSE") => Some("backward".into()),
            Some("FORWARD") => Some("forward".into()),
            _ => None,
        };
        let brush = if btype == "STRETCH" {
            crate::vector_brush::VectorBrush {
                source,
                mode: "stretch".into(),
                direction,
                width,
                spacing: 24.,
                seed,
                rotation: 0.,
                rotation_variance: 0.,
                scale_variance: 0.,
                scatter: 0.,
                follow_tangent: true,
                source_bounds: None,
                layers: Vec::new(),
                tilt_angle: 0.,
                tilt_scale: 0.,
                tilt_samples: Vec::new(),
            }
        } else {
            let settings = change
                .get("scatterStrokeSettings")
                .or_else(|| brush_record.get("scatterStrokeSettings"));
            let raw_gap = f64_of(settings, "gap");
            let gap = if raw_gap > 0. { raw_gap } else { 0.5 };
            let spacing = (width * gap).clamp(0.001, 1e7);
            let scatter = (width * f64_of(settings, "wiggle").max(0.)).clamp(0., 10000.);
            let rotation = f64_of(settings, "rotation")
                .to_radians()
                .clamp(-std::f64::consts::TAU, std::f64::consts::TAU);
            let rotation_variance = f64_of(settings, "angularJitter")
                .abs()
                .to_radians()
                .clamp(0., std::f64::consts::TAU);
            let scale_variance = f64_of(settings, "sizeJitter").clamp(0., 0.99);
            crate::vector_brush::VectorBrush {
                source,
                mode: "scatter".into(),
                direction,
                width,
                spacing,
                seed,
                rotation,
                rotation_variance,
                scale_variance,
                scatter,
                follow_tangent: true,
                source_bounds: None,
                layers: Vec::new(),
                tilt_angle: 0.,
                tilt_scale: 0.,
                tilt_samples: Vec::new(),
            }
        };
        if brush.validate().is_err()
            || crate::vector_brush::node_paths(
                &guide,
                &brush,
                &stroke.width_profile,
                node.dynamic_stroke.as_deref(),
                stroke.width,
            )
            .is_err()
        {
            return None;
        }
        let mut hidden_stroke = node.strokes.remove(0);
        hidden_stroke.visible = false;
        let brush_paint = hidden_stroke.paint.clone();
        if node.fills.is_empty()
            && matches!(
                node.kind.as_str(),
                "vector" | "line" | "ellipse" | "rectangle" | "polygon" | "star"
            )
        {
            node.kind = "vector".into();
            node.radii = [0.; 4];
            node.smoothing = 0.;
            node.arc = None;
            node.corner_radius = 0.;
            node.fills = vec![brush_paint];
            node.strokes = vec![hidden_stroke];
            node.network = Some(guide.into());
            node.vector_geometry = None;
            node.vector_brush = Some(Box::new(brush));
            return Some(Vec::new());
        }
        let dyn_stroke = node.dynamic_stroke.take();
        let mut fill = crate::facet::sample_node(&format!("{}:brush-fill", node.id), &node.kind);
        fill.name = "Original fill".into();
        fill.width = node.width;
        fill.height = node.height;
        fill.radii = node.radii;
        fill.smoothing = node.smoothing;
        fill.arc = node.arc;
        fill.points = node.points;
        fill.inner_radius = node.inner_radius;
        fill.corner_radius = node.corner_radius;
        fill.fills = std::mem::take(&mut node.fills);
        fill.network = node.network.take();
        fill.vector_geometry = node.vector_geometry.take();

        let mut stroke_child = crate::facet::sample_node(&format!("{}:brush-stroke", node.id), "vector");
        stroke_child.name = brush_node.name.clone();
        if stroke_child.name.is_empty() {
            stroke_child.name = "Brush stroke".into();
        }
        stroke_child.width = node.width;
        stroke_child.height = node.height;
        stroke_child.fills = vec![brush_paint];
        stroke_child.strokes = vec![hidden_stroke];
        stroke_child.network = Some(guide.into());
        stroke_child.vector_brush = Some(Box::new(brush));
        stroke_child.dynamic_stroke = dyn_stroke;

        node.kind = "group".into();
        node.radii = [0.; 4];
        node.smoothing = 0.;
        node.arc = None;
        node.corner_radius = 0.;
        node.children.push(fill.id.clone());
        node.children.push(stroke_child.id.clone());
        Some(vec![fill, stroke_child])
    }

    fn stroke_override_paints(&self, style_id: u64, defaults: &[Paint], change: &Value, notes: &mut Vec<String>) -> Vec<Paint> {
        if style_id == 0 {
            return defaults.to_vec();
        }
        let Some(table) = change
            .get("vectorData")
            .and_then(|vd| vd.get("styleOverrideTable"))
            .and_then(Value::as_array)
        else {
            return defaults.to_vec();
        };
        let Some(def) = table
            .iter()
            .find(|entry| entry.get("styleID").and_then(Value::as_u64) == Some(style_id))
        else {
            return defaults.to_vec();
        };
        for field in ["strokePaints", "fillPaints"] {
            if let Some(arr) = def.get(field).and_then(Value::as_array).filter(|a| !a.is_empty()) {
                let resolved: Vec<Paint> = arr.iter().filter_map(|p| self.paint(p, notes)).collect();
                if !resolved.is_empty() {
                    return resolved;
                }
            }
        }
        defaults.to_vec()
    }

    fn bake_brush_stroke(
        &self,
        node: &mut Node,
        change: &Value,
        notes: &mut Vec<String>,
    ) -> Option<(Option<Node>, Vec<(Node, bool)>)> {
        let reference = guid_string(change.get("strokeBrushGuid")?);
        if node.strokes.is_empty() {
            return None;
        }
        let paints: Vec<_> = std::mem::take(&mut node.strokes)
            .into_iter()
            .map(|s| s.paint)
            .collect();
        let vector_leaf =
            node.kind == "vector" && node.children.is_empty() && change.get("inheritFillStyleID").is_none();
        let container = matches!(node.kind.as_str(), "frame" | "group" | "section");
        if !(vector_leaf || container)
            || (node.mask && node.mask_type.as_deref() == Some("outline"))
        {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        }
        let Some(entries) = change
            .get("strokeGeometry")
            .and_then(Value::as_array)
            .filter(|e| !e.is_empty())
        else {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        };
        let all_zero_style = entries
            .iter()
            .all(|e| e.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0);
        let mut pieces: Vec<(crate::vector_geometry::VectorGeometry, Vec<Paint>)> = Vec::new();
        if all_zero_style
            && let Ok((fill, rule)) = self.baked_geometry(entries)
            && !fill.commands.is_empty()
            && let Ok(geom) = crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
        {
            pieces.push((geom, paints.clone()));
        } else {
            for entry in entries {
                let style_id = entry.get("styleID").and_then(Value::as_u64).unwrap_or(0);
                if let Ok((fill, rule)) = self.baked_geometry(std::slice::from_ref(entry))
                    && !fill.commands.is_empty()
                    && let Ok(geom) =
                        crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
                {
                    let entry_paints = self.stroke_override_paints(style_id, &paints, change, notes);
                    pieces.push((geom, entry_paints));
                }
            }
        }
        if pieces.is_empty() {
            notes.push(format!(
                "Brush on {:?} ({reference}) has no usable outline; ordinary fills were kept",
                node.name
            ));
            return None;
        }
        notes.push(format!(
            "Brush on {:?} ({reference}) was imported as its editable outline",
            node.name
        ));
        if pieces.len() == 1 && vector_leaf && node.fills.is_empty() && !node.clip {
            let (outline, entry_paints) = pieces.pop().unwrap();
            node.dynamic_stroke = None;
            node.fills = entry_paints;
            node.vector_geometry = Some(outline.into());
            node.network = None;
            return None;
        }
        let fill = vector_leaf.then(|| {
            let mut fill = crate::facet::sample_node(&format!("{}:brush-fill", node.id), "vector");
            fill.name = "Original fill".into();
            fill.width = node.width;
            fill.height = node.height;
            fill.fills = std::mem::take(&mut node.fills);
            fill.network = node.network.take();
            fill.vector_geometry = node.vector_geometry.take();
            node.dynamic_stroke = None;
            node.kind = "group".into();
            node.children.push(fill.id.clone());
            fill
        });
        let place_outside_clipped_container = container
            && (node.clip || node.layout.as_ref().is_some_and(|l| l.mode != crate::layout::Flow::None))
            && !(node.clip
                && str_of(change, "strokeAlign") == Some("INSIDE")
                && node.layout.as_ref().is_none_or(|l| l.mode == crate::layout::Flow::None));
        let mut outlines = Vec::with_capacity(pieces.len());
        for (idx, (outline, entry_paints)) in pieces.into_iter().enumerate() {
            let suffix = if idx == 0 {
                format!("{}:brush-outline", node.id)
            } else {
                format!("{}:brush-outline:{idx}", node.id)
            };
            let mut child = crate::facet::sample_node(&suffix, "vector");
            child.name = "Brush outline".into();
            child.width = node.width;
            child.height = node.height;
            child.fills = entry_paints;
            child.vector_geometry = Some(outline.into());
            if place_outside_clipped_container {
                child.transform = node.transform;
                outlines.push((child, true));
            } else {
                node.children.push(child.id.clone());
                outlines.push((child, false));
            }
        }
        Some((fill, outlines))
    }

    /// Text: node-level style plus per-segment runs recovered from
    /// `characterStyleIDs` + `styleOverrideTable` (entries are NodeChange
    /// partials keyed by their own `styleID` field).
    fn import_text(&self, node: &mut Node, change: &Value, untranslated: &mut Vec<String>) {
        let td = change.get("textData").cloned().unwrap_or(Value::Null);
        node.text = str_of(&td, "characters").unwrap_or_default().into();
        let font_size = change
            .get("fontSize")
            .and_then(Value::as_f64)
            .unwrap_or(16.);
        node.font_size = font_size.max(1.);
        let mut style = crate::font::TextStyle {
            wrap: str_of(change,"textAutoResize") != Some("WIDTH_AND_HEIGHT"),
            ..Default::default()
        };
        apply_fig_text_flow(&mut style, change, untranslated);
        style.paragraph_spacing = change
            .get("paragraphSpacing")
            .and_then(Value::as_f64)
            .unwrap_or(0.);
        style.paragraph_indent = change
            .get("paragraphIndent")
            .and_then(Value::as_f64)
            .unwrap_or(0.);
        style.list_spacing = change.get("listSpacing").and_then(Value::as_f64)
            .filter(|value| (0. ..=10000.).contains(value));
        style.align = match str_of(change, "textAlignHorizontal") {
            Some("CENTER") => "center",
            Some("RIGHT") => "end",
            Some("JUSTIFIED") => "justify",
            _ => "start",
        }
        .into();
        if let Some(font_name) = change.get("fontName") {
            if let Some(weight) = str_of(font_name, "style").and_then(style_weight) {
                style.weight = weight;
            }
            // the kernel only resolves fonts registered as resources; keep
            // the original family visible for later matching
            let family = str_of(font_name, "family").unwrap_or_default();
            if !family.is_empty() {
                untranslated.push(format!("fontName.family={family}"));
            }
        }
        if let Some(lh) = change.get("lineHeight") {
            match line_height_multiplier(lh, node.font_size) {
                Some(m) if m.is_finite() => {
                    if !(0.1..=10.).contains(&m) {
                        untranslated.push(format!("lineHeight={lh}"));
                    }
                    style.line_height = m.clamp(0.1, 10.);
                    if str_of(lh, "units") == Some("PIXELS") {
                        style.line_height_pixels = lh["value"].as_f64().filter(|value| (0.1..=40960.).contains(value));
                    }
                    if has_fig_automatic_line_height(change, node.font_size) {
                        style.line_height_auto = true;
                        style.line_box_baseline = "figma-font-metrics".into();
                    } else {
                        // Explicit PIXELS, PERCENT, and RAW boxes use the same
                        // centered half-leading as a Figma pixel line box.
                        // Auto stays on the rounded font line box above.
                        style.line_box_baseline = "figma-pixel-leading".into();
                    }
                }
                _ => untranslated.push(format!("lineHeight={lh}")),
            }
        }
        if let Some(ls) = change.get("letterSpacing") {
            match letter_spacing_px(ls, node.font_size) {
                Some(px) => style.letter_spacing = px,
                None => untranslated.push(format!("letterSpacing={ls}")),
            }
        }
        match text_case_of(str_of(change, "textCase")) {
            Some(case) => style.text_case = case,
            None if str_of(change, "textCase").is_some() => {
                untranslated.push(format!(
                    "textCase={}",
                    str_of(change, "textCase").unwrap_or_default()
                ));
            }
            _ => {}
        }
        // TOP is the kernel default. CENTER/BOTTOM are schema 20 and already drawn.
        match str_of(change, "textAlignVertical") {
            None | Some("TOP") => {}
            Some("CENTER") => style.vertical_align = "center".into(),
            Some("BOTTOM") => style.vertical_align = "bottom".into(),
            Some(other) => untranslated.push(format!("textAlignVertical={other}")),
        }
        // 21 号/23 号 C1 font_features: toggled OpenType features map
        // directly onto the kernel's harfbuzz-syntax toggle list ("liga" on,
        // "-liga" off); the fig enum carries plain uppercase tags.
        for (field, on) in [
            ("toggledOnOTFeatures", true),
            ("toggledOffOTFeatures", false),
        ] {
            if let Some(tags) = change.get(field).and_then(Value::as_array) {
                for tag in tags {
                    if let Some(tag) = tag.as_str() {
                        let tag = tag.to_ascii_lowercase();
                        style
                            .features
                            .push(if on { tag } else { format!("-{tag}") });
                    }
                }
            }
        }
        // variable-font axes: FontVariation{axisTag(u32), value} → the
        // kernel's four-char tag + value (the reserved wght axis follows the
        // authored weight instead).
        if let Some(variations) = change.get("fontVariations").and_then(Value::as_array) {
            for variation in variations {
                let Some(value) = variation.get("value").and_then(Value::as_f64) else {
                    continue;
                };
                let tag = variation
                    .get("axisTag")
                    .and_then(Value::as_u64)
                    .map(|bits| {
                        // the axis tag is a big-endian u32 of four ASCII
                        // chars ("wght" = 0x77676874)
                        let bytes = (bits as u32).to_be_bytes();
                        String::from_utf8_lossy(&bytes).to_string()
                    })
                    .or_else(|| {
                        variation
                            .get("axisName")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
                if let Some(tag) = tag
                    && tag.len() == 4
                    && tag != "wght"
                {
                    style
                        .variations
                        .push(crate::font::TextVariation { tag, value });
                }
            }
        }
        let named_weight = style.weight;
        let mut weights = weight::WeightSlots::default();
        weights.names.layer = face::Name::parse(&change["fontName"]);
        if let Some(items) = change.get("fontVariations") {
            if let Some((_, Some((slot, value)))) = range_font_variations(items) {
                style.weight = value;
                weights.layer = Some(slot);
            } else if items.as_array().is_some_and(|axes| axes.iter().any(|a|
                a["axisTag"] == 0x77676874u32 || a["axisName"] == "wght")) {
                push_note(untranslated, "fontVariations.wght");
            }
        }
        let characters = node.text.clone();
        let base_decoration = str_of(change, "textDecoration");
        let mut runs = if characters.is_empty() {
            Vec::new()
        } else {
            styled_text_runs(
                &td,
                &characters,
                self.display_p3,
                node.font_size,
                base_decoration,
                untranslated,
                &mut weights,
            )
        };
        if weights.layer.is_some() {
            // An explicit replacement without wght uses the named instance
            // weight. Only a missing vector inherits the layer override.
            for run in &mut runs {
                if run.variations.is_some() && run.weight.is_none() {
                    run.weight = Some(named_weight);
                }
            }
        }
        // Node-level decoration applies across the whole string when there are
        // no per-character overrides; when overrides exist, `styled_text_runs`
        // already inherited `base_decoration` onto un-overridden segments and
        // filled `styleID == 0` character gaps.
        if !characters.is_empty() && runs.is_empty() {
            if matches!(base_decoration, Some("UNDERLINE" | "STRIKETHROUGH")) {
                let underline = base_decoration == Some("UNDERLINE");
                runs.push(crate::font::TextRun {
                    underline,
                    strikethrough: !underline,
                    start: 0,
                    end: characters.encode_utf16().count(),
                    ..crate::font::TextRun::default()
                });
            }
        }
        apply_fig_text_lists(&mut style, &mut runs, &characters, &td, change, untranslated);
        node.text_runs = runs.into();
        node.text_style = Some(style.into());
        if !weights.names.empty() && serde_json::to_vec(&weights.names)
            .is_ok_and(|raw| raw.len() > 64 * 1024) {
            weights.names.ranges.clear();
            push_note(untranslated, "font name range storage limit; keep source FIG");
        }
        weights.store(node);
    }
}

/// Per-segment runs recovered from a kiwi `textData` payload
/// (`characterStyleIDs` + `styleOverrideTable`), shared by TEXT/TABLE_CELL
/// nodes and STICKY boards: whiteboard stickies carry the same per-segment
/// style fields on their textData. Runs merge adjacent characters that share
/// one style id; entries are NodeChange partials keyed by `styleID`. Keys
/// with no kernel home are reported instead of vanishing.
pub(crate) fn styled_text_runs(
    td: &Value,
    characters: &str,
    display_p3: bool,
    font_size: f64,
    base_decoration: Option<&str>,
    untranslated: &mut Vec<String>,
    weights: &mut weight::WeightSlots,
) -> Vec<crate::font::TextRun> {
    let style_ids = text_indices::utf16_ids(
        characters,
        td.get("characterStyleIDs").and_then(Value::as_array).map_or(&[], Vec::as_slice),
    );
    let empty_table = Vec::new();
    let table = td
        .get("styleOverrideTable")
        .and_then(Value::as_array)
        .unwrap_or(&empty_table);
    let entry_of = |id: &Value| -> Option<&Value> {
        let id = id.as_u64()?;
        if id == 0 {
            return None;
        }
        table
            .iter()
            .find(|e| e.get("styleID").and_then(Value::as_u64) == Some(id))
    };
    let mut runs = Vec::new();
    let mut dropped: Vec<String> = Vec::new();
    let mut utf16 = 0usize;
    use unicode_segmentation::UnicodeSegmentation;
    let mut graphemes = characters.graphemes(true).peekable();
    while let Some(g) = graphemes.next() {
        let len: usize = g.encode_utf16().count();
        let entry = style_ids.get(utf16).and_then(entry_of);
        if entry.is_none() {
            utf16 += len;
            continue;
        }
        let start = utf16;
        let mut end = utf16 + len;
        // extend the run while subsequent graphemes share the same style id
        while let Some(next) = graphemes.peek() {
            let next_len: usize = next.encode_utf16().count();
            let next_id = style_ids.get(end);
            let cur_id = style_ids.get(start);
            if next_id.is_some() && next_id == cur_id {
                end += next_len;
                graphemes.next();
            } else {
                break;
            }
        }
        utf16 = end;
        let entry = entry.expect("checked");
        if let Some(name) = face::Name::parse(&entry["fontName"])
            && style_ids.get(start..end).is_some_and(|ids| ids.iter().all(|v| v == &ids[0])) {
            weights.names.ranges.push((start,end,name));
        }
        let variations = entry.get("fontVariations").and_then(|items| {
            // A UTF-16 style change inside a grapheme cannot become a
            // whole-grapheme axis override.
            let axes = style_ids.get(start..end)
                .filter(|ids| ids.iter().all(|v| v == &ids[0]))
                .and_then(|_| range_font_variations(items));
            if axes.is_none() {
                dropped.push("fontVariations".into());
            }
            axes
        });
        let (axes, axis_weight) = match variations {
            Some((axes, weight)) => (Some(axes), weight),
            None => (None, None),
        };
        let run_style = entry.get("fontName").and_then(|f| str_of(f, "style"));
        let mut run = crate::font::TextRun {
            variations: axes,
            features: None,
            paragraph: None,
            text_case: text_case_of(str_of(entry, "textCase")),
            color: None,
            underline: false,
            italic: run_style.is_some_and(style_italic),
            strikethrough: false,
            link: None,
            start,
            end,
            font_id: None,
            font_size: None,
            weight: None,
            letter_spacing: None,
            line_height: None,
        };
        if let Some(size) = entry.get("fontSize").and_then(Value::as_f64) {
            run.font_size = Some(size.max(1.));
        }
        if let Some(weight) = run_style.and_then(style_weight) {
            run.weight = Some(weight);
        }
        if let Some((slot, value)) = axis_weight {
            run.weight = Some(value);
            weights.ranges.push([start,end,slot]);
        }
        if let Some(paint) = entry
            .get("fillPaints")
            .and_then(Value::as_array)
            .and_then(|ps| ps.first())
            && let Some(color) = paint.get("color")
        {
            let mut color=color.clone();
            color["a"]=Value::from(alpha_of(Some(&color))*paint.get("opacity").and_then(Value::as_f64).unwrap_or(1.));
            run.color = Some(fig_color(&color, display_p3, alpha_of(Some(&color))));
        }
        match str_of(entry, "textDecoration").or(base_decoration) {
            Some("UNDERLINE") => run.underline = true,
            Some("STRIKETHROUGH") => run.strikethrough = true,
            _ => {}
        }
        let metric_size = run.font_size.unwrap_or(font_size).max(1.);
        if let Some(v) = entry.get("lineHeight").filter(|v| !v.is_null()) {
            match line_height_multiplier(v, metric_size) {
                Some(multiplier) if (0.1..=10.).contains(&multiplier) => {
                    run.line_height = Some(multiplier)
                }
                _ => dropped.push(format!("lineHeight={v}")),
            }
        }
        if let Some(v) = entry.get("letterSpacing").filter(|v| !v.is_null()) {
            match letter_spacing_px(v, metric_size) {
                Some(pixels) if pixels.is_finite() && pixels.abs() <= 1000. => {
                    run.letter_spacing = Some(pixels)
                }
                _ => dropped.push(format!("letterSpacing={v}")),
            }
        }
        // keys with no kernel home must not vanish
        if let Some(v) = entry.get("textAlignHorizontal").filter(|v| !v.is_null()) {
            dropped.push(format!("textAlignHorizontal={v}"));
        }
        if let Some(case) = str_of(entry, "textCase").filter(|c| !TEXT_CASES.contains(c)) {
            dropped.push(format!("textCase={case}"));
        }
        if entry.get("toggledOnOTFeatures").is_some() || entry.get("toggledOffOTFeatures").is_some() {
            if style_ids.get(start..end).is_some_and(|ids| ids.iter().all(|v| v == &ids[0])) {
                let mut run_features = Vec::new();
                let mut valid_ot = true;
                for (field, on) in [("toggledOnOTFeatures", true), ("toggledOffOTFeatures", false)] {
                    if let Some(tags) = entry.get(field) {
                        if let Some(arr) = tags.as_array() {
                            for tag in arr {
                                if let Some(s) = tag.as_str() {
                                    let low = s.to_ascii_lowercase();
                                    let feat = if on { low } else { format!("-{low}") };
                                    if feat.parse::<rustybuzz::Feature>().is_ok() {
                                        run_features.push(feat);
                                    } else {
                                        valid_ot = false;
                                    }
                                } else {
                                    valid_ot = false;
                                }
                            }
                        } else {
                            valid_ot = false;
                        }
                    }
                }
                if valid_ot && run_features.len() <= 16 {
                    if !run_features.is_empty() {
                        run.features = Some(run_features);
                    }
                } else {
                    dropped.push("openTypeFeatures".into());
                }
            } else {
                dropped.push("openTypeFeatures".into());
            }
        }
        runs.push(run);
    }
    if !runs.is_empty() && matches!(base_decoration, Some("UNDERLINE" | "STRIKETHROUGH")) {
        let underline = base_decoration == Some("UNDERLINE");
        let total_utf16 = utf16;
        let mut with_gaps = Vec::with_capacity(runs.len() * 2 + 1);
        let mut cursor = 0usize;
        for run in runs {
            if cursor < run.start {
                with_gaps.push(crate::font::TextRun {
                    underline,
                    strikethrough: !underline,
                    start: cursor,
                    end: run.start,
                    ..crate::font::TextRun::default()
                });
            }
            cursor = run.end;
            with_gaps.push(run);
        }
        if cursor < total_utf16 {
            with_gaps.push(crate::font::TextRun {
                underline,
                strikethrough: !underline,
                start: cursor,
                end: total_utf16,
                ..crate::font::TextRun::default()
            });
        }
        runs = with_gaps;
    }
    if !dropped.is_empty() {
        let mut seen: Vec<&String> = Vec::new();
        for d in &dropped {
            if !seen.contains(&d) {
                seen.push(d);
            }
        }
        untranslated.push(format!(
            "textSegments[{}]",
            seen.into_iter().cloned().collect::<Vec<_>>().join(",")
        ));
    }
    runs
}

/// A range may replace all inherited axes, including with an empty list.
/// Keep malformed records out of the replacement path.
fn range_font_variations(items: &Value) -> Option<(Vec<crate::font::TextVariation>, Option<(usize, f32)>)> {
    let items = items.as_array().filter(|v| v.len() <= 17)?;
    let mut axes: Vec<_> = items.iter().map(|item| {
        let tag = if let Some(raw) = item.get("axisTag") {
            let bytes = u32::try_from(raw.as_u64()?).ok()?.to_be_bytes();
            std::str::from_utf8(&bytes).ok()?.to_owned()
        } else {
            item.get("axisName")?.as_str().filter(|v| v.len() == 4)?.to_owned()
        };
        Some(crate::font::TextVariation { tag, value: item.get("value")?.as_f64()? })
    }).collect::<Option<_>>()?;
    let weight = if let Some(slot) = axes.iter().position(|axis| axis.tag == "wght") {
        let value = axes.remove(slot).value;
        if !(1. ..=1000.).contains(&value) { return None; }
        Some((slot, value as f32))
    } else { None };
    crate::font::valid_run_variations(&axes).then_some((axes,weight))
}

fn push_note(notes: &mut Vec<String>, message: &str) {
    if notes.iter().all(|note| note != message) {
        notes.push(message.to_owned());
    }
}

fn paragraph_byte_ranges(text: &str) -> Vec<std::ops::Range<usize>> {
    let mut paragraphs = Vec::new();
    let mut start = 0usize;
    for (byte, character) in text.char_indices() {
        if matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            if character == '\n' && byte > 0 && text.as_bytes()[byte - 1] == b'\r' {
                start = byte + 1;
                continue;
            }
            paragraphs.push(start..byte);
            start = byte + character.len_utf8();
        }
    }
    paragraphs.push(start..text.len());
    paragraphs
}

fn utf16_prefix(text: &str, byte: usize) -> usize {
    text.get(..byte).map(|prefix| prefix.encode_utf16().count()).unwrap_or(0)
}

fn indentation_level(value: &Value, notes: &mut Vec<String>) -> u8 {
    let Some(level) = value.get("indentationLevel").and_then(Value::as_i64) else {
        if value.get("indentationLevel").is_some() {
            push_note(notes, "indentationLevel is not an integer and was ignored");
        }
        return 0;
    };
    if (0..=4).contains(&level) {
        return level as u8;
    }
    push_note(notes, &format!("indentationLevel={level} is outside 0..=4; the list uses the nearest supported level"));
    level.clamp(0, 4) as u8
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FigListKind {
    Plain,
    Bullet,
    Ordered,
}

fn line_list_kind(line_type: &str, notes: &mut Vec<String>) -> FigListKind {
    match line_type {
        "PLAIN" => FigListKind::Plain,
        "ORDERED_LIST" => FigListKind::Ordered,
        "UNORDERED_LIST" => FigListKind::Bullet,
        "CHECKLIST" => {
            push_note(notes, "lineType=CHECKLIST is not drawn; checked state was not imported");
            FigListKind::Plain
        }
        other => {
            push_note(notes, &format!("lineType={other} is not applied"));
            FigListKind::Plain
        }
    }
}

fn listed_paragraph(style: &crate::font::TextStyle, list: &str, level: u8) -> crate::font::TextParagraph {
    crate::font::TextParagraph {
        align: style.align.clone(),
        spacing: style.paragraph_spacing,
        indent: style.paragraph_indent,
        list: list.into(),
        list_level: (level > 0).then_some(level),
        ..crate::font::TextParagraph::default()
    }
}

fn attach_paragraph(runs: &mut Vec<crate::font::TextRun>, start: usize, end: usize, paragraph: crate::font::TextParagraph) {
    if start >= end {
        return;
    }
    runs.sort_by_key(|run| run.start);
    if let Some(index) = runs.iter().position(|run| run.start <= start && start < run.end) {
        if runs[index].start == start {
            if runs[index].paragraph.is_none() {
                runs[index].paragraph = Some(paragraph);
            }
            return;
        }
        let mut right = runs[index].clone();
        runs[index].end = start;
        right.start = start;
        right.paragraph = Some(paragraph);
        runs.insert(index + 1, right);
        return;
    }
    let next = runs.iter().find(|run| run.start > start).map(|run| run.start).unwrap_or(end);
    let run_end = next.min(end);
    if run_end > start {
        runs.push(crate::font::TextRun {
            paragraph: Some(paragraph),
            start,
            end: run_end,
            ..crate::font::TextRun::default()
        });
        runs.sort_by_key(|run| run.start);
    }
}

fn paragraph_coverage(text: &str, range: std::ops::Range<usize>) -> Option<(usize, usize)> {
    let start = utf16_prefix(text, range.start);
    if range.end > range.start {
        let end = utf16_prefix(text, range.end);
        return (end > start).then_some((start, end));
    }
    let next = text.get(range.start..)?.chars().next()?;
    let end = start + next.len_utf16();
    (end > start).then_some((start, end))
}

fn apply_line_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    let lines = text_data.get("lines").and_then(Value::as_array);
    if text_data.get("lines").is_some() && lines.is_none() {
        push_note(notes, "textData.lines is not an array and was not applied");
    }
    if let Some(lines) = lines.filter(|lines| !lines.is_empty()) {
        let paragraphs = paragraph_byte_ranges(characters);
        if lines.len() != paragraphs.len() {
            push_note(notes, &format!(
                "textData.lines ({}) does not match paragraphs ({}); list styles were not applied",
                lines.len(),
                paragraphs.len()
            ));
            return;
        }
        let mut items = Vec::with_capacity(lines.len());
        for (index, line) in lines.iter().enumerate() {
            let kind = line_list_kind(str_of(line, "lineType").unwrap_or("PLAIN"), notes);
            if kind == FigListKind::Ordered
                && line.get("listStartOffset").and_then(Value::as_i64).is_some_and(|offset| offset != 0)
            {
                let offset = line.get("listStartOffset").and_then(Value::as_i64).unwrap_or(0);
                push_note(notes, &format!("listStartOffset={offset} is not applied; ordered items start at 1"));
            }
            if kind == FigListKind::Ordered
                && bool_of(line, "isFirstLineOfList") == Some(true)
                && index > 0
                && str_of(&lines[index - 1], "lineType") == Some("ORDERED_LIST")
            {
                push_note(notes, "isFirstLineOfList is not applied; ordered numbering continues");
            }
            items.push((kind, indentation_level(line, notes)));
        }
        let executable: Vec<Option<(&str, u8)>> = items.iter().map(|(kind, level)| match kind {
            FigListKind::Bullet => Some(("bullet", *level)),
            FigListKind::Ordered => Some(("ordered", *level)),
            FigListKind::Plain => None,
        }).collect();
        let listed: Vec<(&str, u8)> = executable.iter().copied().flatten().collect();
        if !listed.is_empty() && executable.iter().all(Option::is_some) && listed.iter().all(|item| *item == listed[0]) {
            style.list = listed[0].0.into();
            style.list_level = (listed[0].1 > 0).then_some(listed[0].1);
            return;
        }
        style.list.clear();
        style.list_level = None;
        if listed.is_empty() {
            return;
        }
        for (paragraph, item) in paragraphs.iter().zip(&executable) {
            let Some((kind, level)) = item else { continue };
            let Some((start, end)) = paragraph_coverage(characters, paragraph.clone()) else {
                push_note(notes, "an empty trailing list item was not styled");
                continue;
            };
            attach_paragraph(runs, start, end, listed_paragraph(style, kind, *level));
        }
        return;
    }
    let Some(data) = change.get("textListData") else { return };
    let level = indentation_level(data, notes);
    match str_of(data, "bulletType") {
        Some("ORDERED") => {
            style.list = "ordered".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("UNORDERED") => {
            style.list = "bullet".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("INDENT") => push_note(notes, "textListData.bulletType=INDENT is not drawn as a list marker"),
        Some("NO_LIST") | None => {}
        Some(other) => push_note(notes, &format!("textListData.bulletType={other} is not applied")),
    }
    if let Some(number) = data.get("lineNumber").and_then(Value::as_i64)
        && number != 0
        && number != 1
    {
        push_note(notes, &format!("textListData.lineNumber={number} is not applied; ordered items start at 1"));
    }
}

fn valid_text_link(url: &str) -> bool {
    url.len() <= 4096
        && (url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:"))
}

fn attach_link(runs: &mut Vec<crate::font::TextRun>, characters: &str, url: &str) {
    let end = characters.encode_utf16().count();
    if end == 0 {
        return;
    }
    runs.sort_by_key(|run| run.start);
    let mut cursor = 0usize;
    let mut index = 0usize;
    let mut extra = Vec::new();
    while cursor < end {
        if index < runs.len() && runs[index].start <= cursor && cursor < runs[index].end {
            if runs[index].link.is_none() {
                runs[index].link = Some(url.to_owned());
            }
            cursor = runs[index].end;
            index += 1;
            continue;
        }
        if index < runs.len() && runs[index].start < cursor {
            index += 1;
            continue;
        }
        let next = if index < runs.len() { runs[index].start } else { end };
        if next <= cursor {
            break;
        }
        extra.push(crate::font::TextRun {
            link: Some(url.to_owned()),
            start: cursor,
            end: next.min(end),
            ..crate::font::TextRun::default()
        });
        cursor = next.min(end);
    }
    runs.extend(extra);
    runs.sort_by_key(|run| run.start);
}

fn apply_hyperlink(runs: &mut Vec<crate::font::TextRun>, characters: &str, change: &Value, notes: &mut Vec<String>) {
    let Some(link) = change.get("hyperlink") else { return };
    if bool_of(link, "openInNewTab") == Some(true) {
        push_note(notes, "hyperlink.openInNewTab is not applied");
    }
    if link.get("guid").is_some() || link.get("cmsTarget").is_some() {
        push_note(notes, "hyperlink target other than a URL was not applied");
    }
    let Some(url) = str_of(link, "url").filter(|url| !url.is_empty()) else {
        if link.get("url").is_some() {
            push_note(notes, "hyperlink.url is empty and was not applied");
        }
        return;
    };
    if !valid_text_link(url) {
        push_note(notes, &format!("hyperlink.url={url} was not applied"));
        return;
    }
    if characters.is_empty() {
        push_note(notes, &format!("hyperlink.url={url} was not applied to empty text"));
        return;
    }
    attach_link(runs, characters, url);
}

/// FIG schema 106 list lines, layer hyperlinks, maxLines and hangingList.
/// Ordered and unordered lines use the existing list layout. Checklist,
/// maxLines and hanging markers stay explicit compatibility notes.
pub(crate) fn apply_fig_text_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    apply_line_lists(style, runs, characters, text_data, change, notes);
    apply_hyperlink(runs, characters, change, notes);
    if let Some(value) = change.get("maxLines") {
        match value.as_i64() {
            Some(lines) if (1..=10_000).contains(&lines) && style.truncation == "ending" => {
                style.max_lines = Some(lines as u32);
            }
            Some(lines) if lines > 0 => push_note(
                notes,
                &format!("maxLines={lines} is not applied; the full string stays editable"),
            ),
            Some(lines) if lines < 0 => push_note(notes, &format!("maxLines={lines} is not applied")),
            Some(_) => {
                style.max_lines = None;
            }
            None => push_note(notes, &format!("maxLines={value} is not applied")),
        }
    }
    match bool_of(change, "hangingList") {
        Some(true) => push_note(notes, "hangingList is not applied; list markers indent the text"),
        Some(false) | None if change.get("hangingList").is_none() => {}
        Some(false) => {}
        None => push_note(notes, "hangingList is not a boolean and was not applied"),
    }
}

struct ParsedFigGridTracks {
    columns: usize,
    fill_rows: bool,
    has_flex_row: bool,
    grid_columns: Vec<GridTrack>,
    grid_rows: Vec<GridTrack>,
    col_ids: Vec<(u64, u64)>,
    row_ids: Vec<(u64, u64)>,
}

fn guid_pair_of(v: Option<&Value>) -> Option<(u64, u64)> {
    let v = v?;
    Some((
        v.get("sessionID")?.as_u64()?,
        v.get("localID")?.as_u64()?,
    ))
}

fn sorted_fig_entries(entries: &[Value]) -> Vec<&Value> {
    let mut ordered: Vec<(usize, &Value)> = entries.iter().enumerate().collect();
    ordered.sort_by(|(ia, a), (ib, b)| {
        let pa = str_of(a, "position").unwrap_or("");
        let pb = str_of(b, "position").unwrap_or("");
        pa.cmp(pb).then_with(|| ia.cmp(ib))
    });
    ordered.into_iter().map(|(_, v)| v).collect()
}

fn parse_fig_grid_tracks(record: &Value) -> Result<Option<ParsedFigGridTracks>, Error> {
    let col_entries = record
        .get("gridColumns")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_entries = record
        .get("gridRows")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let col_sizing = record
        .get("gridColumnsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_sizing = record
        .get("gridRowsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let (Some(cols), Some(rows), Some(col_sz), Some(row_sz)) =
        (col_entries, row_entries, col_sizing, row_sizing)
    else {
        return Err(layout_unsupported("stackMode", "GRID"));
    };
    if !(1..=64).contains(&cols.len())
        || !(1..=64).contains(&rows.len())
        || col_sz.len() != cols.len()
        || row_sz.len() != rows.len()
    {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let valid_bound = |bound: Option<&Value>| -> bool {
        let Some(bound) = bound else {
            return false;
        };
        match str_of(bound, "type") {
            Some("HUG") => true,
            Some("FLEX") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0.01..=1e5).contains(&v)),
            Some("FIXED") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0. ..=1e5).contains(&v)),
            _ => false,
        }
    };
    let valid_tracks = |entries: &[Value]| -> bool {
        entries.iter().all(|entry| {
            let min_s = entry.get("trackSize").and_then(|t| t.get("minSizing"));
            let max_s = entry.get("trackSize").and_then(|t| t.get("maxSizing"));
            valid_bound(min_s) && valid_bound(max_s)
        })
    };
    if !valid_tracks(col_sz) || !valid_tracks(row_sz) {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let decode_axis = |entries: &[Value], sizing: &[Value]| -> Option<(Vec<GridTrack>, Vec<(u64, u64)>)> {
        let ordered = sorted_fig_entries(entries);
        let mut tracks = Vec::with_capacity(ordered.len());
        let mut ids = Vec::with_capacity(ordered.len());
        for (idx, entry) in ordered.into_iter().enumerate() {
            let gid = guid_pair_of(entry.get("id"));
            ids.push(gid.unwrap_or((u64::MAX, idx as u64)));
            let sz_entry = gid
                .and_then(|target| {
                    sizing
                        .iter()
                        .find(|s| guid_pair_of(s.get("id")) == Some(target))
                })
                .or_else(|| sizing.get(idx))?;
            let min_s = sz_entry.get("trackSize")?.get("minSizing")?;
            let max_s = sz_entry.get("trackSize")?.get("maxSizing")?;
            let min_t = str_of(min_s, "type")?;
            let max_t = str_of(max_s, "type")?;
            let min_v = min_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
            let max_v = max_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
            let track = match (min_t, max_t) {
                ("HUG", "HUG") => GridTrack::Hug,
                ("FIXED", "FIXED") if (min_v - max_v).abs() <= 1e-4 => GridTrack::Fixed { value: max_v },
                ("FLEX", "FLEX") if (min_v - max_v).abs() <= 1e-4 => GridTrack::Flex { value: max_v },
                ("HUG", "FLEX") => GridTrack::Flex { value: max_v },
                ("FIXED", "FLEX") if min_v == 0. => GridTrack::Flex { value: max_v },
                _ => return None,
            };
            if !track.is_valid() {
                return None;
            }
            tracks.push(track);
        }
        Some((tracks, ids))
    };
    let Some((col_tracks, col_ids)) = decode_axis(cols, col_sz) else {
        return Ok(None);
    };
    let Some((row_tracks, row_ids)) = decode_axis(rows, row_sz) else {
        return Ok(None);
    };
    let is_uniform_flex = |tracks: &[GridTrack]| -> bool {
        let Some(GridTrack::Flex { value: first }) = tracks.first().copied() else {
            return false;
        };
        tracks
            .iter()
            .all(|t| matches!(t, GridTrack::Flex { value } if (*value - first).abs() <= 1e-6))
    };
    let cols_uniform_flex = is_uniform_flex(&col_tracks);
    let rows_uniform_flex = is_uniform_flex(&row_tracks);
    let rows_uniform_hug = row_tracks.iter().all(|t| matches!(t, GridTrack::Hug));
    let has_flex_row = row_tracks.iter().any(|t| matches!(t, GridTrack::Flex { .. }));
    Ok(Some(ParsedFigGridTracks {
        columns: col_tracks.len(),
        fill_rows: rows_uniform_flex,
        has_flex_row,
        grid_columns: if cols_uniform_flex { Vec::new() } else { col_tracks },
        grid_rows: if rows_uniform_flex || rows_uniform_hug { Vec::new() } else { row_tracks },
        col_ids,
        row_ids,
    }))
}

impl FigImporter {
    /// Autolayout stacks, sizing and constraints (TS import-fig.ts
    /// importLayout, fig2sketch converter/layout.py).
    fn import_layout(
        &self,
        node: &mut Node,
        record: &Value,
        parent: Option<&Value>,
        untranslated: &mut Vec<String>,
    ) -> Result<(), Error> {
        let mode = match enum_str(record, "stackMode") {
            None | Some("NONE") => Flow::None,
            Some("HORIZONTAL") => Flow::Horizontal,
            Some("VERTICAL") => Flow::Vertical,
            Some("GRID") => Flow::Grid,
            Some(other) => return Err(layout_unsupported("stackMode", other)),
        };
        let mut has_layout = mode != Flow::None;
        let mut grid_fixed_height = false;
        if has_layout {
            if !matches!(node.kind.as_str(), "frame" | "group" | "section") {
                return Err(layout_unsupported("stackMode", node.kind.as_str()));
            }
            // Older layout generations have different contracts; only the
            // neutral legacy values (or absence) may be ignored (TS :279-290).
            let legacy_neutral: [(&str, bool); 7] = [
                (
                    "stackCounterAlign",
                    matches!(str_of(record, "stackCounterAlign"), None | Some("MIN")),
                ),
                (
                    "stackJustify",
                    matches!(str_of(record, "stackJustify"), None | Some("MIN")),
                ),
                (
                    "stackAlign",
                    matches!(str_of(record, "stackAlign"), None | Some("MIN")),
                ),
                (
                    "stackWidth",
                    matches!(str_of(record, "stackWidth"), None | Some("FIXED")),
                ),
                (
                    "stackHeight",
                    matches!(str_of(record, "stackHeight"), None | Some("FIXED")),
                ),
                (
                    "stackCounterAlignContent",
                    matches!(
                        str_of(record, "stackCounterAlignContent"),
                        None | Some("AUTO")
                    ) || (mode != Flow::Grid
                        && enum_str(record, "stackWrap") == Some("WRAP")
                        && str_of(record, "stackCounterAlignContent") == Some("SPACE_BETWEEN")),
                ),
                (
                    "stackPadding",
                    record
                        .get("stackPadding")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.)
                        == 0.,
                ),
            ];
            for (field, neutral) in legacy_neutral {
                if !neutral {
                    return Err(layout_unsupported(
                        field,
                        &record
                            .get(field)
                            .cloned()
                            .unwrap_or(Value::Null)
                            .to_string(),
                    ));
                }
            }
            let horizontal = distance(record, "stackHorizontalPadding")?;
            let vertical = distance(record, "stackVerticalPadding")?;
            let padding = [
                vertical,
                record
                    .get("stackPaddingRight")
                    .and_then(Value::as_f64)
                    .unwrap_or(horizontal),
                record
                    .get("stackPaddingBottom")
                    .and_then(Value::as_f64)
                    .unwrap_or(vertical),
                horizontal,
            ];
            if padding
                .iter()
                .any(|v| !v.is_finite() || !(0. ..=1e5).contains(v))
            {
                return Err(layout_unsupported("stackPadding*", "out of range"));
            }
            let first_on_top = bool_of(record, "stackReverseZIndex").unwrap_or(false);
            if mode == Flow::Grid {
                let gap = spacing(record, "gridColumnGap")?;
                let line_gap = spacing(record, "gridRowGap")?;
                if let Some(parsed) = parse_fig_grid_tracks(record)? {
                    grid_fixed_height = parsed.has_flex_row
                        || (!parsed.grid_rows.is_empty()
                            && parsed
                                .grid_rows
                                .iter()
                                .all(|t| matches!(t, GridTrack::Fixed { .. })));
                    node.layout = Some(Box::new(Layout {
                        mode: Flow::Grid,
                        gap,
                        line_gap,
                        padding,
                        columns: parsed.columns,
                        fill_rows: parsed.fill_rows,
                        grid_columns: parsed.grid_columns,
                        grid_rows: parsed.grid_rows,
                        stacking_order: first_on_top.then_some(StackingOrder::FirstOnTop),
                        ..Layout::default()
                    }));
                } else {
                    has_layout = false;
                    push_note(
                        untranslated,
                        "stackMode=GRID(non-uniform tracks retained with authored child geometry)",
                    );
                }
            } else {
                let wrap = match enum_str(record, "stackWrap") {
                    None | Some("NO_WRAP") => false,
                    Some("WRAP") => true,
                    Some(other) => return Err(layout_unsupported("stackWrap", other)),
                };
                let justify = match enum_str(record, "stackPrimaryAlignItems") {
                    Some(v) => align_of_stack_justify(v)?,
                    None => Align::Start,
                };
                let align = match enum_str(record, "stackCounterAlignItems") {
                    Some("BASELINE") if mode != Flow::Horizontal => {
                        untranslated.push("stackCounterAlignItems=BASELINE".into());
                        Align::Start
                    }
                    Some(v) => align_of_stack_align(v)?,
                    None => Align::Start,
                };
                let align_content = (wrap
                    && str_of(record, "stackCounterAlignContent") == Some("SPACE_BETWEEN"))
                .then_some(Align::SpaceBetween);
                let gap = spacing(record, "stackSpacing")?;
                node.layout = Some(Box::new(Layout {
                    mode,
                    gap,
                    line_gap: if record.get("stackCounterSpacing") == Some(&Value::Null) { gap }
                        else { spacing(record, "stackCounterSpacing")? },
                    padding,
                    wrap,
                    justify,
                    align,
                    align_content,
                    stacking_order: first_on_top.then_some(StackingOrder::FirstOnTop),
                    ..Layout::default()
                }));
            }
            if has_layout && first_on_top {
                // Tree assembly mirrors painter slots. The modeled stack
                // order restores the original flow when the kernel resolves it.
                node.bindings
                    .insert("figStackReverseZIndex".into(), "true".into());
            }
        }

        let mut sizing = Sizing::default();
        let mut has_sizing = has_layout;
        if node.kind == "text" {
            match str_of(record, "textAutoResize") {
                Some("WIDTH_AND_HEIGHT") => {
                    sizing.width = SizeMode::Hug;
                    sizing.height = SizeMode::Hug;
                    has_sizing = true;
                }
                Some("HEIGHT") => {
                    sizing.height = SizeMode::Hug;
                    has_sizing = true;
                }
                _ => {}
            }
        }
        if has_layout {
            if mode == Flow::Grid {
                sizing.width = SizeMode::Fixed;
                sizing.height = if grid_fixed_height {
                    SizeMode::Fixed
                } else {
                    SizeMode::Hug
                };
            } else {
                // Native frames commonly omit primary sizing; hug/fixed are the
                // fig2sketch defaults (TS :320-328)
                let primary = match enum_str(record, "stackPrimarySizing") {
                    Some(v) => size_mode_of(v)?,
                    None => SizeMode::Hug,
                };
                let counter = match enum_str(record, "stackCounterSizing") {
                    Some(v) => size_mode_of(v)?,
                    None => SizeMode::Fixed,
                };
                sizing.width = if mode == Flow::Horizontal {
                    primary
                } else {
                    counter
                };
                sizing.height = if mode == Flow::Horizontal {
                    counter
                } else {
                    primary
                };
            }
        }
        let parent_mode = parent.and_then(|p| enum_str(p, "stackMode"));
        let parent_has_layout = matches!(parent_mode, Some("HORIZONTAL") | Some("VERTICAL"));
        let parent_grid_tracks = if parent_mode == Some("GRID") {
            parent.and_then(|p| parse_fig_grid_tracks(p).ok().flatten())
        } else {
            None
        };
        let parent_is_grid = parent_grid_tracks.is_some();
        if (parent_has_layout || parent_is_grid) && record.get("stackPositioning").is_some() {
            sizing.absolute = match enum_str(record, "stackPositioning") {
                Some("AUTO") => false,
                Some("ABSOLUTE") => true,
                Some(other) => return Err(layout_unsupported("stackPositioning", other)),
                None => false,
            };
            has_sizing = true;
        }
        // FIG retains stack fields when auto-layout is off or a child is
        // absolute; dormant values must not impose active rules (TS :338-359)
        if parent_has_layout && !sizing.absolute {
            let grow = record
                .get("stackChildPrimaryGrow")
                .and_then(Value::as_f64)
                .unwrap_or(0.);
            let self_align = match enum_str(record, "stackChildAlignSelf") {
                Some("MIN") => Some(Align::Start),
                Some("CENTER") => Some(Align::Center),
                Some("MAX") => Some(Align::End),
                Some("STRETCH") => Some(Align::Stretch),
                Some("AUTO") | None => None,
                Some(other) => return Err(layout_unsupported("stackChildAlignSelf", other)),
            };
            if grow != 0. && grow != 1. {
                return Err(layout_unsupported(
                    "stackChildPrimaryGrow",
                    &grow.to_string(),
                ));
            }
            if grow != 0. || self_align.is_some() {
                if parent_mode == Some("HORIZONTAL") {
                    if grow != 0. {
                        sizing.width = SizeMode::Fill;
                    }
                    if self_align == Some(Align::Stretch) {
                        sizing.height = SizeMode::Fill;
                    }
                } else {
                    if grow != 0. {
                        sizing.height = SizeMode::Fill;
                    }
                    if self_align == Some(Align::Stretch) {
                        sizing.width = SizeMode::Fill;
                    }
                }
                sizing.align_self = self_align;
                has_sizing = true;
            }
        }
        if parent_is_grid && !sizing.absolute {
            let span = |field: &str| -> Result<usize, Error> {
                match record.get(field) {
                    None => Ok(1),
                    Some(v) => v
                        .as_u64()
                        .and_then(|n| usize::try_from(n).ok())
                        .filter(|n| (1..=64).contains(n))
                        .ok_or_else(|| layout_unsupported(field, &v.to_string())),
                }
            };
            let col_span = span("gridColumnSpan")?;
            let row_span = span("gridRowSpan")?;
            if col_span != 1 {
                sizing.column_span = col_span;
                has_sizing = true;
            }
            if row_span != 1 {
                sizing.row_span = row_span;
                has_sizing = true;
            }
            if let Some(ref pg) = parent_grid_tracks {
                let col_anchor = guid_pair_of(record.get("gridColumnAnchor"))
                    .and_then(|gid| pg.col_ids.iter().position(|&id| id == gid).map(|i| i + 1))
                    .or_else(|| {
                        record
                            .get("gridColumnAnchorIndex")
                            .and_then(Value::as_u64)
                            .and_then(|n| usize::try_from(n).ok())
                            .map(|i| i + 1)
                            .filter(|c| (1..=64).contains(c))
                    });
                if let Some(cs) = col_anchor {
                    sizing.column_start = Some(cs);
                    has_sizing = true;
                }
                let row_anchor = guid_pair_of(record.get("gridRowAnchor"))
                    .and_then(|gid| pg.row_ids.iter().position(|&id| id == gid).map(|i| i + 1))
                    .or_else(|| {
                        record
                            .get("gridRowAnchorIndex")
                            .and_then(Value::as_u64)
                            .and_then(|n| usize::try_from(n).ok())
                            .map(|i| i + 1)
                            .filter(|r| (1..=256).contains(r))
                    });
                if let Some(rs) = row_anchor {
                    sizing.row_start = Some(rs);
                    has_sizing = true;
                }
            }
            let grid_align = |field: &str| -> Result<Align, Error> {
                match enum_str(record, field) {
                    None | Some("AUTO") | Some("MIN") => Ok(Align::Start),
                    Some("CENTER") => Ok(Align::Center),
                    Some("MAX") => Ok(Align::End),
                    Some("STRETCH") => Ok(Align::Stretch),
                    Some(other) => Err(layout_unsupported(field, other)),
                }
            };
            let h_align = grid_align("gridChildHorizontalAlign")?;
            let v_align = grid_align("gridChildVerticalAlign")?;
            if h_align == Align::Stretch {
                sizing.width = SizeMode::Fill;
                has_sizing = true;
            }
            if v_align == Align::Stretch {
                sizing.height = SizeMode::Fill;
                has_sizing = true;
            }
            let non_stretch_h = (h_align != Align::Stretch).then_some(h_align);
            let non_stretch_v = (v_align != Align::Stretch).then_some(v_align);
            if let (Some(h), Some(v)) = (non_stretch_h, non_stretch_v)
                && h != v
            {
                return Err(layout_unsupported(
                    "gridChildHorizontalAlign",
                    &format!(
                        "{},{}",
                        str_of(record, "gridChildHorizontalAlign").unwrap_or("MIN"),
                        str_of(record, "gridChildVerticalAlign").unwrap_or("MIN")
                    ),
                ));
            }
            if let Some(cell_align) = non_stretch_h.or(non_stretch_v)
                && cell_align != Align::Start
            {
                sizing.align_self = Some(cell_align);
                has_sizing = true;
            }
        }
        for (field, prefix) in [("minSize", "min"), ("maxSize", "max")] {
            let Some(value) = record.get(field).and_then(|m| m.get("value")) else {
                continue; // OptionalVector without a value = no bound
            };
            let x = f64_of(Some(value), "x");
            let y = f64_of(Some(value), "y");
            let maximum = prefix == "max";
            let bound = |component: f64| -> Result<f64, Error> {
                // +Infinity is an authored "no maximum", already the model's 1e7 ceiling.
                if maximum && component.is_infinite() && component.is_sign_positive() {
                    return Ok(1e7);
                }
                // An explicit zero minimum is below the editable floor.
                if !maximum && component == 0. {
                    return Ok(0.01);
                }
                if !component.is_finite() || !(0.01..=1e7).contains(&component) {
                    return Err(layout_unsupported(field, &format!("{x},{y}")));
                }
                Ok(component)
            };
            let x_bound = bound(x)?;
            let y_bound = bound(y)?;
            let text = |component: f64| {
                if component.is_infinite() && component.is_sign_positive() {
                    "+Infinity".to_string()
                } else {
                    component.to_string()
                }
            };
            if maximum && (x.is_infinite() || y.is_infinite()) {
                untranslated.push(format!("maxSize={},{}", text(x), text(y)));
            }
            if !maximum && (x == 0. || y == 0.) {
                untranslated.push(format!("minSize={},{}", text(x), text(y)));
            }
            if prefix == "min" {
                sizing.min_width = x_bound;
                sizing.min_height = y_bound;
            } else {
                sizing.max_width = x_bound;
                sizing.max_height = y_bound;
            }
            has_sizing = true;
        }
        if sizing.min_width > sizing.max_width || sizing.min_height > sizing.max_height {
            return Err(layout_unsupported("minSize/maxSize", "inverted bounds"));
        }
        if has_sizing {
            node.sizing = Some(sizing);
        }

        if record.get("horizontalConstraint").is_some()
            || record.get("verticalConstraint").is_some()
        {
            let horizontal = match enum_str(record, "horizontalConstraint") {
                Some(v) => anchor_of_constraint(v)?,
                None => Anchor::Start,
            };
            let vertical = match enum_str(record, "verticalConstraint") {
                Some(v) => anchor_of_constraint(v)?,
                None => Anchor::Start,
            };
            let reference = parent
                .and_then(|p| p.get("size"))
                .map(|s| (f64_of(Some(s), "x"), f64_of(Some(s), "y")));
            let mut constraints = Constraints {
                horizontal,
                vertical,
                reference_width: None,
                reference_height: None,
            };
            if let Some((w, h)) = reference {
                if w.is_finite() && w > 0. {
                    constraints.reference_width = Some(w);
                }
                if h.is_finite() && h > 0. {
                    constraints.reference_height = Some(h);
                }
            }
            node.constraints = Some(constraints);
        }
        let _ = untranslated;
        Ok(())
    }
}

fn guid_string(guid: &Value) -> String {
    let session = f64_of(Some(guid), "sessionID");
    let local = f64_of(Some(guid), "localID");
    format!("fig-{session:.0}-{local:.0}")
}

pub(super) fn reference_guid(value: &Value) -> String {
    if let Some(nested) = value.get("guid") {
        guid_string(nested)
    } else {
        guid_string(value)
    }
}

pub(super) struct FigCollectionModes {
    pub names: Vec<String>,
    pub mode_names: BTreeMap<String, String>,
    pub truncated: bool,
    pub duplicate_names: bool,
}

/// Mode order is the file order. The design system stores at most 32 unique
/// names; later names stay in `mode_names` so a reference can be reported
/// instead of applied.
pub(super) fn fig_collection_modes(record: &Value) -> FigCollectionModes {
    let mut names = Vec::new();
    let mut mode_names = BTreeMap::new();
    let mut duplicate_names = false;
    if let Some(list) = record.get("variableSetModes").and_then(Value::as_array) {
        for mode in list {
            let name = str_of(mode, "name")
                .filter(|name| !name.is_empty())
                .unwrap_or("Mode")
                .to_string();
            if let Some(mode_id) = mode.get("id") {
                mode_names.insert(reference_guid(mode_id), name.clone());
            }
            if names.iter().any(|existing| existing == &name) {
                duplicate_names = true;
            } else {
                names.push(name);
            }
        }
    }
    if names.is_empty() {
        names.push("Default".into());
    }
    let truncated = names.len() > 32;
    if truncated {
        names.truncate(32);
    }
    FigCollectionModes {
        names,
        mode_names,
        truncated,
        duplicate_names,
    }
}

fn normalize_mask_runs(doc: &mut Document) -> Result<(), Error> {
    let parents: Vec<_> = doc.nodes.keys().map(|id| (id.clone(), false))
        .chain(doc.pages.iter().map(|page| (page.id.clone(), true))).collect();
    for (id, page) in parents {
        let children = if page {
            doc.pages.iter().find(|page| page.id == id).unwrap().children.clone()
        } else {
            doc.nodes[&id].children.clone()
        };
        let flags: Vec<u8> = children.iter()
            .map(|id| u8::from(doc.nodes.get(id).is_some_and(|node| node.mask && node.visible)))
            .collect();
        let indices = crate::fig_geometry::mask_suffixes(&flags).map_err(Error::Malformed)?;
        let Some(first) = indices.last().map(|index| *index as usize) else { continue };
        if !page && indices.len() == 1 && first == 0 {
            continue;
        }
        if !page && (doc.nodes[&id].boolean_operation.is_some()
            || doc.nodes[&id].layout.as_ref().is_some_and(|layout| layout.mode != Flow::None)) {
            let parent = doc.nodes.get_mut(&id).unwrap();
            let mut notes: Vec<String> = parent.bindings.get("figUntranslated")
                .and_then(|notes| serde_json::from_str(notes).ok()).unwrap_or_default();
            notes.push("mask suffix in automatic layout/boolean requires source semantics".into());
            parent.bindings.insert("figUntranslated".into(), serde_json::to_string(&notes).unwrap());
            continue;
        }
        let (width, height) = if page { (1., 1.) } else { (doc.nodes[&id].width, doc.nodes[&id].height) };
        let length = children.len();
        let mut source = children.into_iter();
        let mut scoped: Vec<_> = source.by_ref().take(first).collect();
        let mut masks = indices.into_iter().rev().map(|index| index as usize).peekable();
        while let Some(start) = masks.next() {
            let end = masks.peek().copied().unwrap_or(length);
            let run: Vec<_> = source.by_ref().take(end - start).collect();
            let base = format!("fig-mask-scope-{}", run[0]);
            let mut key = base.clone();
            let mut nonce = 0;
            while doc.nodes.contains_key(&key) || doc.pages.iter().any(|page| page.id == key) {
                nonce += 1;
                key = format!("{base}-{nonce}");
            }
            let mut group = crate::facet::sample_node(&key, "group");
            group.name = "Mask group".into();
            group.width = width;
            group.height = height;
            group.transform = Transform::default();
            group.fills.clear();
            group.strokes.clear();
            group.effects.clear();
            group.clip = false;
            group.blend = "pass-through".into();
            group.children = run;
            scoped.push(key.clone());
            doc.nodes.insert(key, group);
        }
        if page {
            doc.pages.iter_mut().find(|page| page.id == id).unwrap().children = scoped;
        } else {
            doc.nodes.get_mut(&id).unwrap().children = scoped;
        }
    }
    Ok(())
}

pub fn document_from_canvas(
    tree: &Value,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
) -> Result<Document, Error> {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "imported-fig".into(),
        name: "Imported from Figma".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let changes = tree
        .get("nodeChanges")
        .and_then(Value::as_array)
        .ok_or(Error::Malformed("nodeChanges missing".into()))?;

    // Merge every phase by guid (TS :397-401): CREATED then UPDATED patches
    // the same record; REMOVED deletes it.
    let mut records: BTreeMap<String, Value> = BTreeMap::new();
    for change in changes {
        let Some(obj) = change.as_object() else {
            continue;
        };
        let id = guid_string(obj.get("guid").unwrap_or(&Value::Null));
        if str_of(change, "phase") == Some("REMOVED") {
            records.remove(&id);
            continue;
        }
        let entry = records
            .entry(id)
            .or_insert_with(|| Value::Object(Default::default()));
        if let Some(target) = entry.as_object_mut() {
            for (k, v) in obj {
                target.insert(k.clone(), v.clone());
            }
        }
    }

    let display_p3 = records.values().any(|r| !bool_of(r, "internalOnly").unwrap_or(false)
        && str_of(r, "type") == Some("DOCUMENT")
        && ["documentColorProfile", "colorProfile"].iter().any(|key| str_of(r, key) == Some("DISPLAY_P3")));
    if display_p3 {
        doc.color_management = Some(crate::color::ColorSettings {
            document_space: crate::color::ColorSpace::DisplayP3, ..Default::default()
        });
        doc.raster_profile = Some(crate::fidelity::RasterProfile::Figma);
    }
    let importer = FigImporter { images, kiwi_blobs, display_p3 };
    for record in records.values().filter(|r| !bool_of(r, "internalOnly").unwrap_or(false)) {
        for key in ["documentColorProfile", "colorProfile"] {
            if let Some(profile) = str_of(record, key) {
                if (display_p3 && profile != "DISPLAY_P3") || (!display_p3 && !matches!(profile, "LEGACY" | "SRGB")) {
                    return Err(Error::Unsupported(format!("{key}={profile}")));
                }
            }
        }
        importer.validate_record(record)?;
    }

    // Classification pass: unknown node types are collected and rejected by
    // name — never silently coerced (ledger red line). Conditionally mapped
    // types (whiteboard shapes, tables) are validated against their payload
    // here so unsupported variants fail loudly with the offending value.
    let mut unknown: Vec<String> = Vec::new();
    for record in records.values() {
        if !document::include_in_scene(record, &records) {
            continue;
        }
        let Some(fig_type) = str_of(record, "type") else {
            continue;
        };
        if matches!(fig_type, "DOCUMENT" | "CANVAS") {
            continue;
        }
        let mut rejected: Option<String> = None;
        if kind_of(fig_type).is_none() {
            rejected = Some(fig_type.to_string());
        } else if fig_type == "SHAPE_WITH_TEXT"
            && !matches!(
                str_of(record, "shapeWithTextType"),
                Some("SQUARE")
                    | Some("ELLIPSE")
                    | Some("DIAMOND")
                    | Some("TRIANGLE_UP")
                    | Some("TRIANGLE_DOWN")
                    | Some("ROUNDED_RECTANGLE")
            )
        {
            rejected = Some(format!(
                "SHAPE_WITH_TEXT(shapeWithTextType={})",
                str_of(record, "shapeWithTextType").unwrap_or("?")
            ));
        } else if fig_type == "TABLE" {
            let count = |field: &str| -> usize {
                record
                    .get(field)
                    .and_then(|m| m.get("entries"))
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0)
            };
            let (rows, columns) = (count("tableRowHeights"), count("tableColumnWidths"));
            // kernel board table budget: 1..=50 rows × 1..=30 columns,
            // 600 cells max (scene.rs validate) — exceeding it cannot be
            // silently truncated, so it rejects by name.
            if rows == 0 || columns == 0 || rows > 50 || columns > 30 || rows * columns > 600 {
                rejected = Some(format!("TABLE({rows}x{columns} exceeds kernel budget)"));
            }
        }
        if let Some(name) = rejected
            && !unknown.contains(&name)
        {
            unknown.push(name);
        }
    }
    if !unknown.is_empty() {
        unknown.sort();
        return Err(Error::Unsupported(format!(
            "unsupported FIG node types (no silent fallback): {}",
            unknown.join(", ")
        )));
    }

    let mut nodes: BTreeMap<String, Node> = BTreeMap::new();
    let mut children_of: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut canvases: Vec<(String, String)> = Vec::new();
    let mut untranslated_by_id: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut internal_pages = Vec::new();

    for (id, record) in &records {
        if !document::include_in_scene(record, &records) {
            continue;
        }
        let fig_type = str_of(record, "type").unwrap_or("");
        let parent = record
            .get("parentIndex")
            .and_then(|pi| pi.get("guid"))
            .and_then(|g| records.get(&guid_string(g)));
        let mut untranslated = Vec::new();
        if fig_type == "CANVAS" {
            // canvases become Page entries; unlike the legacy path they are
            // NOT inserted into doc.nodes (kernel validate() requires every
            // node to be reachable from page.children, and the renderer walks
            // pages, so page nodes were dead weight)
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            canvases.push((position, id.clone()));
        } else {
            let mut node = if let Some((layer, regions)) = importer.styled_mixed_vector(record, &mut untranslated)? {
                let children = children_of.entry(layer.id.clone()).or_default();
                for (index, region) in regions.into_iter().enumerate() {
                    children.push((format!("{index:06}"), region.id.clone()));
                    nodes.insert(region.id.clone(), region);
                }
                layer
            } else {
                importer.node(record, &mut untranslated)?
            };
            importer.import_layout(&mut node, record, parent, &mut untranslated)?;
            nodes.insert(id.clone(), node);
            let parent_id = record
                .get("parentIndex")
                .and_then(|pi| pi.get("guid"))
                .map(guid_string)
                .unwrap_or_default();
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            if parent_id.is_empty() {
                canvases.push((position, id.clone()));
            } else {
                children_of
                    .entry(parent_id)
                    .or_default()
                    .push((position, id.clone()));
            }
        }
        if !untranslated.is_empty() {
            untranslated_by_id.insert(id.clone(), untranslated);
        }
    }

    // sort siblings lexicographically by their fractional position string
    // (fig positions are strings; numeric comparison reorders punctuation
    // differently, TS :676-682)
    for kids in children_of.values_mut() {
        kids.sort_by(|a, b| a.0.cmp(&b.0));
    }
    canvases.sort_by(|a, b| a.0.cmp(&b.0));

    for (position, canvas_id) in &canvases {
        let record = records.get(canvas_id);
        let canvas_name = record
            .and_then(|r| str_of(r, "name"))
            .filter(|n| !n.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Page {}", position));
        let mut kids = attach_children(&mut nodes, &children_of, canvas_id);
        if !nodes.contains_key(canvas_id) {
            // a CANVAS record: children hang directly off the page
        } else {
            // a stray non-canvas root: keep the node itself as the page's
            // single child so it stays reachable
            kids = vec![canvas_id.clone()];
        }
        if record.and_then(|r| bool_of(r, "internalOnly")).unwrap_or(false) {
            internal_pages.push(canvas_id.clone());
        }
        doc.pages.push(Page {
            guides: document::page_guides(record.unwrap_or(&Value::Null), canvas_id)?,
            id: canvas_id.clone(),
            name: canvas_name,
            children: kids,
            background: match record {
                Some(record) => page_background(record, display_p3)?,
                None => "#ffffff".into(),
            },
        });
    }
    // Mirror back-to-front painter storage for first-on-top stacks.
    for node in nodes.values_mut() {
        if node.bindings.contains_key("figStackReverseZIndex") {
            node.children.reverse();
        }
    }
    let brush_targets: Vec<(String, Value)> = records
        .iter()
        .filter(|(_, record)| record.get("strokeBrushGuid").is_some())
        .map(|(id, record)| (id.clone(), record.clone()))
        .collect();
    for (id, record) in &brush_targets {
        let brush_id = record.get("strokeBrushGuid").map(guid_string);
        let brush_pair = brush_id
            .as_ref()
            .and_then(|bid| Some((nodes.get(bid)?.clone(), records.get(bid)?)));
        let mut handled_parametric = false;
        if let Some((brush_node, brush_record)) = brush_pair
            && let Some(node) = nodes.get_mut(id)
            && let Some(extra_children) =
                importer.try_parametric_brush_stroke(node, record, &brush_node, brush_record)
        {
            for child in extra_children {
                nodes.insert(child.id.clone(), child);
            }
            handled_parametric = true;
        }
        if !handled_parametric {
            let baked = nodes.get_mut(id).and_then(|node| {
                importer.bake_brush_stroke(
                    node,
                    record,
                    untranslated_by_id.entry(id.clone()).or_default(),
                )
            });
            if let Some((fill, outlines)) = baked {
                if let Some(fill) = fill {
                    nodes.insert(fill.id.clone(), fill);
                }
                for (mut outline, as_sibling) in outlines {
                    if as_sibling {
                        let mut attached = false;
                        for page in &mut doc.pages {
                            if let Some(pos) = page.children.iter().position(|cid| cid == id) {
                                page.children.insert(pos + 1, outline.id.clone());
                                attached = true;
                                break;
                            }
                        }
                        if !attached {
                            for parent in nodes.values_mut() {
                                if let Some(pos) = parent.children.iter().position(|cid| cid == id) {
                                    if parent
                                        .layout
                                        .as_ref()
                                        .is_some_and(|l| l.mode != crate::layout::Flow::None)
                                    {
                                        outline.sizing = Some(
                                            crate::layout::Sizing {
                                                absolute: true,
                                                ..Default::default()
                                            }
                                            .into(),
                                        );
                                    }
                                    parent.children.insert(pos + 1, outline.id.clone());
                                    break;
                                }
                            }
                        }
                    }
                    nodes.insert(outline.id.clone(), outline);
                }
            }
        }
    }
    for (id, record) in &records {
        let Some(mut node) = nodes.remove(id) else { continue; };
        if let Some(op) = node.boolean_operation
            && node.children.is_empty()
            && (record.get("size").is_some_and(|s| s.get("x") == Some(&Value::Null))
                || record.get("transform").is_some_and(|m| m.get("m00") == Some(&Value::Null)))
        {
            untranslated_by_id
                .entry(id.clone())
                .or_default()
                .push(format!("booleanOperation={op:?}(empty)"));
            node.boolean_operation = None;
        }
        if let Some(op) = node.boolean_operation
            && node.children.len() > 64
        {
            let field = if node.bindings.get("figBooleanStrokeOperands").map(String::as_str) == Some("true") {
                "strokeGeometry"
            } else {
                "fillGeometry"
            };
            if let Some(items) = record
                .get(field)
                .and_then(Value::as_array)
                .filter(|items| !items.is_empty() && items.iter().all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0))
                && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) = crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                for cid in &node.children {
                    if let Some(cnode) = nodes.get_mut(cid) {
                        cnode.visible = false;
                    }
                }
                let baked_id = format!("{id}:baked-boolean");
                let mut baked = crate::facet::sample_node(&baked_id, "vector");
                baked.name = "Baked boolean outline".into();
                baked.width = node.width;
                baked.height = node.height;
                baked.fills = std::mem::take(&mut node.fills);
                baked.strokes = std::mem::take(&mut node.strokes);
                baked.vector_geometry = Some(geometry.into());
                nodes.insert(baked_id.clone(), baked);
                node.children.push(baked_id);
                node.kind = "group".into();
                node.boolean_operation = None;
                untranslated_by_id
                    .entry(id.clone())
                    .or_default()
                    .push(format!("booleanOperation={op:?}(>64 operands baked)"));
            }
        }
        if node.boolean_operation.is_some() && (node.strokes.is_empty() || node.strokes.iter().all(|s| !s.paint.visible)) {
            let field = if node.bindings.get("figBooleanStrokeOperands").map(String::as_str) == Some("true") {
                "strokeGeometry"
            } else { "fillGeometry" };
            if let Some(items) = record.get(field).and_then(Value::as_array)
                .filter(|items| !items.is_empty() && items.iter().all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0))
                && let Some(children) = node.children.iter().map(|id| nodes.get(id)).collect::<Option<Vec<_>>>()
                && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) = crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                node.vector_geometry = Some(geometry.into());
                if let Some(key) = crate::curve_boolean::fig_outline_key(&node, &children) {
                    node.bindings.insert("figBooleanOutlineKey".into(), key);
                } else {
                    node.vector_geometry = None;
                }
            }
        }
        nodes.insert(id.clone(), node);
    }
    // keep dropped-but-reported semantics visible on the node itself
    for (id, notes) in untranslated_by_id {
        if let Some(node) = nodes.get_mut(&id) {
            node.bindings.insert(
                "figUntranslated".into(),
                serde_json::to_string(&notes).unwrap_or_default(),
            );
        }
    }
    // #1343 stores the objectBoundingBox mask at a normalized size with a
    // zero matrix. Rewrite only that shape, and zero-size singular groups,
    // before validation. Positive singular layers stay invalid.
    singular::admit(&mut nodes, &doc.pages, &records);
    doc.nodes = nodes.into();
    let prototype = crate::fig_prototype::install_fig_prototype(&mut doc, &records);
    let mut document_notes = prototype.notes;
    let prototype_floor = prototype.schema_floor;
    document::import_styles(&mut doc, &records, &importer, &mut document_notes)?;
    components::import(&mut doc, &records, &importer, &mut document_notes)?;
    normalize_mask_runs(&mut doc)?;
    document::apply_component_sets(&mut doc, &records, &mut document_notes)?;
    // honest serialization version: bindings/booleans/text styles need 4,
    // stroke markers 8, slices 10 (scene.rs validate gates)
    let mut version = if display_p3 { 3 } else { 1 };
    if doc.nodes.values().any(|n| {
        n.requires_schema4()
            || n.layout.is_some()
            || n.sizing.is_some()
            || n.constraints.is_some()
            || n.component.is_some()
            || n.instance.is_some()
    }) {
        version = version.max(4);
    }
    if doc.nodes.values().any(|n|n.arc.is_some() || n.corner_radius!=0.) {version=version.max(7);}
    if crate::stroke::has_markers(&doc) || doc.nodes.values().any(|n| !n.export_settings.is_empty()) {
        version = version.max(8);
    }
    if doc.nodes.values().any(|n| {
        n.export_settings
            .iter()
            .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
    }) {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| !n.layout_grids.is_empty() || n.prototype_overflow.is_some()) {
        version = version.max(12);
    }
    if doc.nodes.values().any(|n| n.kind == "slice") {
        version = version.max(10);
    }
    // board content (stickies/code blocks/tables/whiteboard shapes) and
    // connectors are schema-10 facets (scene.rs validate gates)
    if doc
        .nodes
        .values()
        .any(|n| n.board.is_some() || n.connector.is_some())
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.vector_brush.is_some()
            || n.dynamic_stroke.is_some()
            || n.component.as_ref().is_some_and(|c| !c.slots.is_empty())
            || n.instance.as_ref().is_some_and(|i| !i.slot_contents.is_empty())
            || n.text_style
                .as_ref()
                .is_some_and(|s| s.text_case != crate::font::TextCase::Original)
            || n.text_runs.iter().any(|r| r.text_case.is_some())
    }) {
        version = version.max(15);
    }
    if doc.nodes.values().any(|n| {
        n.text_runs
            .iter()
            .any(|r| r.letter_spacing.is_some() || r.line_height.is_some())
    }) {
        version = version.max(21);
    }
    if doc.requires_schema37() || doc.nodes.values().any(|n| n.fixed_to_viewport.is_some()) {
        version = version.max(37);
    }
    if doc.nodes.values().any(|n| n.sticky_scroll.is_some()) {
        version = version.max(39);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.adjust.is_some())
    }) {
        version = version.max(13);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.tile.is_some())
    }) {
        version = version.max(14);
    }
    if doc.nodes.values().any(|n| n.vector_geometry.is_some()) {
        version = version.max(16);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.network.as_ref().is_some_and(|g| g.filled_faces.is_some()))
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.effects
            .iter()
            .any(|e| e.glass.is_some() || e.texture.is_some() || e.noise.is_some())
    }) {
        version = version.max(13);
    }
    // Source receipts are inert metadata, never executable variable bindings.
    let mut metadata = serde_json::Map::new();
    for node in doc.nodes.values_mut() {
        if node.layout.as_ref().is_some_and(|layout| layout.stacking_order.is_some()) {
            version = version.max(31);
        }
        if !node.bindings.is_empty() {
            metadata.insert(node.id.clone(), serde_json::json!({"format":"fig","bindings":std::mem::take(&mut node.bindings)}));
        }
    }
    if !metadata.is_empty() {
        doc.design_system.get_or_insert_with(Default::default).sketch_containers.insert("nodeMetadata".into(), Value::Object(metadata));
        version=version.max(4);
    }
    // Receipts above stay inert. import_variables then adds only bindings
    // whose property and variable kind the design system can execute.
    document::import_variables(&mut doc, &records, &mut document_notes);
    document::write_receipt(&mut doc, &records, tree, &internal_pages, &document_notes);
    let text_layouts: serde_json::Map<_, _> = doc.nodes.values().filter_map(|node| {
        let sizing = node.sizing.as_ref()?;
        (node.kind == "text" && (sizing.width == SizeMode::Hug || sizing.height == SizeMode::Hug)).then(|| {
            (node.id.clone(), serde_json::json!({
                "format":"fig", "signature":crate::interop::text_layout_signature(node),
                "width":node.width, "height":node.height, "transform":node.transform
            }))
        })
    }).collect();
    if !text_layouts.is_empty() {
        doc.design_system.get_or_insert_with(Default::default).sketch_containers
            .insert("textSourceLayouts".into(), Value::Object(text_layouts));
    }
    version = version.max(components::schema_floor(&doc)).max(prototype_floor);
    document::raise_schema(&doc, &mut version);
    doc.schema_version = version;
    doc.validate().map_err(|e| Error::Unsupported(format!("imported document: {e}")))?;
    Ok(doc)
}

fn attach_children(
    nodes: &mut BTreeMap<String, Node>,
    children_of: &BTreeMap<String, Vec<(String, String)>>,
    root: &str,
) -> Vec<String> {
    let mut ordered: Vec<String> = Vec::new();
    if let Some(kids) = children_of.get(root) {
        ordered = kids.iter().map(|(_, id)| id.clone()).collect();
    }
    for id in &ordered {
        attach_children(nodes, children_of, id);
    }
    if let Some(n) = nodes.get_mut(root) {
        n.children = ordered.clone();
    }
    ordered
}

/// Native `.fig` import into the kernel document model.
pub fn import_fig_native(bytes: &[u8]) -> Result<Document, Error> {
    let (tree, images, kiwi_blobs, name) = parse_fig_archive(bytes)?;
    let mut doc = document_from_canvas(&tree, images, kiwi_blobs)?;
    if doc.name == "Document" && let Some(name) = name {
        doc.name = name;
    }
    Ok(doc)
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
        FieldDef { name: name.into(), type_id, array, ordinal }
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
                fields: vec![field_def("items", 0, true, 1), field_def("tail", -4, true, 2)],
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
        assert_eq!(decoded[0]["values"].as_array().unwrap().len(), values as usize);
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
            fields.push(field_def(
                &format!("column{index}"),
                -4,
                true,
                index,
            ));
        }
        let types = vec![
            TypeDef { name: "Heavy".into(), kind: 1, fields },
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
        assert!(matches!(error, Error::Malformed(ref message) if message == FIG_DEPTH), "{error}");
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
        assert!(matches!(error, Error::Malformed(ref message) if message == "array too large"), "{error}");
    }

    // -----------------------------------------------------------------
    // test kiwi writer — mirrors the reader so fixtures round-trip through
    // the exact wire format (including the rotated varfloat)
    // -----------------------------------------------------------------
    mod kiwi_write {
        use super::*;

        pub struct W(pub Vec<u8>);
        impl W {
            pub fn byte(&mut self, b: u8) {
                self.0.push(b);
            }
            pub fn uint(&mut self, mut v: u64) {
                loop {
                    let b = (v & 0x7f) as u8;
                    v >>= 7;
                    if v == 0 {
                        self.byte(b);
                        return;
                    }
                    self.byte(b | 0x80);
                }
            }
            pub fn int(&mut self, v: i64) {
                self.uint(((v << 1) ^ (v >> 63)) as u64);
            }
            pub fn float(&mut self, v: f64) {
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
                self.byte((rotated & 0xff) as u8);
                self.byte(((rotated >> 8) & 0xff) as u8);
                self.byte(((rotated >> 16) & 0xff) as u8);
                self.byte(((rotated >> 24) & 0xff) as u8);
            }
            pub fn string(&mut self, s: &str) {
                self.0.extend_from_slice(s.as_bytes());
                self.byte(0);
            }
        }

        /// minimal fig schema description: (name, kind, fields[(name, type,
        /// array, ordinal)]); builtin ids -1..-8 as in the reader
        pub type Schema = Vec<(&'static str, u8, Vec<(&'static str, i64, bool, u64)>)>;

        fn write_schema(schema: &Schema) -> Vec<u8> {
            let mut w = W(Vec::new());
            w.uint(schema.len() as u64);
            for (name, kind, fields) in schema {
                w.string(name);
                w.byte(*kind);
                w.uint(fields.len() as u64);
                for (fname, ty, arr, ord) in fields {
                    w.string(fname);
                    w.int(*ty);
                    w.byte(u8::from(*arr));
                    w.uint(*ord);
                }
            }
            w.0
        }

        fn field(schema: &Schema, type_id: i64, name: &str) -> (i64, bool, u64) {
            let (.., fields) = &schema[type_id as usize];
            let f = fields
                .iter()
                .find(|f| f.0 == name)
                .expect("field in test schema");
            (f.1, f.2, f.3)
        }

        fn write_value(w: &mut W, schema: &Schema, type_id: i64, array: bool, v: &Value) {
            if array {
                let items = v.as_array().expect("array value");
                w.uint(items.len() as u64);
                for item in items {
                    write_value(w, schema, type_id, false, item);
                }
                return;
            }
            if type_id < 0 {
                match -type_id {
                    1 => w.byte(v.as_bool().unwrap_or(false) as u8),
                    2 => w.byte(v.as_u64().unwrap_or(0) as u8),
                    3 => w.int(v.as_i64().unwrap_or(0)),
                    4 => w.uint(v.as_u64().unwrap_or(0)),
                    5 => w.float(f64_value(v).unwrap_or(0.)),
                    6 => w.string(v.as_str().unwrap_or("")),
                    7 => w.int(v.as_i64().unwrap_or(0)),
                    8 => w.uint(v.as_u64().unwrap_or(0)),
                    _ => panic!("bad builtin"),
                }
                return;
            }
            let (tname, kind, fields) = &schema[type_id as usize];
            let _ = tname;
            match kind {
                0 => {
                    // enum: value name → ordinal
                    let name = v.as_str().unwrap_or("");
                    let ord = fields
                        .iter()
                        .find(|f| f.0 == name)
                        .map(|f| f.3)
                        .unwrap_or_else(|| panic!("enum member {name}"));
                    w.uint(ord);
                }
                1 => {
                    // struct: every field in ordinal order (test data must
                    // carry them all; helper `full` fills the gaps)
                    let mut ordered: Vec<&(&str, i64, bool, u64)> = fields.iter().collect();
                    ordered.sort_by_key(|f| f.3);
                    for f in ordered {
                        let value = v.get(f.0).cloned().unwrap_or(match -f.1 {
                            1 => Value::Bool(false),
                            2 | 3 | 4 | 7 | 8 => Value::from(0),
                            5 => Value::from(0.),
                            _ => Value::from(""),
                        });
                        write_value(w, schema, f.1, f.2, &value);
                    }
                }
                _ => {
                    // message: present fields by ordinal, then 0
                    let mut present: Vec<&(&str, i64, bool, u64)> =
                        fields.iter().filter(|f| v.get(f.0).is_some()).collect();
                    present.sort_by_key(|f| f.3);
                    for f in present {
                        w.uint(f.3);
                        write_value(w, schema, f.1, f.2, v.get(f.0).unwrap());
                    }
                    w.uint(0);
                }
            }
        }

        pub fn canvas_with(schema: &Schema, root: &Value) -> Vec<u8> {
            let mut out = Vec::new();
            out.extend_from_slice(b"fig-kiwi");
            out.extend_from_slice(&48u32.to_le_bytes());
            let schema_bytes = write_schema(schema);
            let deflated = miniz_oxide::deflate::compress_to_vec(&schema_bytes, 5);
            out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
            out.extend_from_slice(&deflated);
            // the data segment is the root Message: nodeChanges by ordinal, 0
            let mut w = W(Vec::new());
            let message_id = schema.len() as i64 - 1;
            let (id, arr, ord) = field(schema, message_id, "nodeChanges");
            assert!(arr, "nodeChanges is an array field");
            w.uint(ord);
            write_value(&mut w, schema, id, true, root.get("nodeChanges").unwrap());
            w.uint(0);
            let deflated = miniz_oxide::deflate::compress_to_vec(&w.0, 5);
            out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
            out.extend_from_slice(&deflated);
            out
        }

        /// NodeChange field tuples used by the test schema, (name, type,
        /// array, ordinal); ids refer into `test_schema`.
        pub fn nc(
            name: &'static str,
            ty: i64,
            arr: bool,
            ord: u64,
        ) -> (&'static str, i64, bool, u64) {
            (name, ty, arr, ord)
        }

        /// The root Message must be the LAST type in the schema (the reader
        /// locates it by name; index-independence asserted by decode).
        pub fn test_schema(nc_fields: Vec<(&'static str, i64, bool, u64)>) -> Schema {
            vec![
                (
                    "Phase",
                    0,
                    vec![
                        ("CREATED", 0, false, 0),
                        ("REMOVED", 0, false, 1),
                        ("UPDATED", 0, false, 2),
                    ],
                ), // 0
                (
                    "NodeType",
                    0,
                    vec![
                        ("DOCUMENT", 0, false, 0),
                        ("CANVAS", 0, false, 1),
                        ("FRAME", 0, false, 2),
                        ("GROUP", 0, false, 3),
                        ("VECTOR", 0, false, 4),
                        ("ELLIPSE", 0, false, 5),
                        ("RECTANGLE", 0, false, 6),
                        ("ROUNDED_RECTANGLE", 0, false, 7),
                        ("REGULAR_POLYGON", 0, false, 8),
                        ("STAR", 0, false, 9),
                        ("TEXT", 0, false, 10),
                        ("SLICE", 0, false, 11),
                        ("SYMBOL", 0, false, 12),
                        ("INSTANCE", 0, false, 13),
                        ("BOOLEAN_OPERATION", 0, false, 14),
                        ("STICKY", 0, false, 15),
                        ("SECTION", 0, false, 16),
                        ("WIDGET", 0, false, 17),
                        ("CODE_BLOCK", 0, false, 18),
                        ("CONNECTOR", 0, false, 19),
                        ("TABLE", 0, false, 20),
                        ("TABLE_CELL", 0, false, 21),
                        ("SHAPE_WITH_TEXT", 0, false, 22),
                        ("STAMP", 0, false, 23),
                    ],
                ), // 1
                (
                    "GUID",
                    1,
                    vec![("sessionID", -4, false, 0), ("localID", -4, false, 1)],
                ), // 2
                ("Vector", 1, vec![("x", -5, false, 0), ("y", -5, false, 1)]), // 3
                (
                    "Color",
                    1,
                    vec![
                        ("r", -5, false, 0),
                        ("g", -5, false, 1),
                        ("b", -5, false, 2),
                        ("a", -5, false, 3),
                    ],
                ), // 4
                (
                    "Matrix",
                    1,
                    vec![
                        ("m00", -5, false, 0),
                        ("m01", -5, false, 1),
                        ("m02", -5, false, 2),
                        ("m10", -5, false, 3),
                        ("m11", -5, false, 4),
                        ("m12", -5, false, 5),
                    ],
                ), // 5
                (
                    "Paint",
                    2,
                    vec![
                        ("type", 7, false, 1),
                        ("color", 4, false, 2),
                        ("opacity", -5, false, 3),
                        ("visible", -1, false, 4),
                        ("blendMode", 8, false, 5),
                        ("transform", 5, false, 6),
                        ("image", 51, false, 7),
                        ("imageScaleMode", 52, false, 8),
                        ("paintFilter", 61, false, 14),
                        ("spacing", -5, false, 27),
                        ("patternTileType", 59, false, 28),
                        ("horizontalAlignment", 60, false, 29),
                        ("verticalAlignment", 60, false, 30),
                    ],
                ), // 6
                (
                    "PaintType",
                    0,
                    vec![
                        ("SOLID", 0, false, 0),
                        ("GRADIENT_LINEAR", 0, false, 1),
                        ("IMAGE", 0, false, 2),
                        ("EMOJI", 0, false, 3),
                    ],
                ), // 7
                (
                    "BlendMode",
                    0,
                    vec![("NORMAL", 0, false, 0), ("MULTIPLY", 0, false, 1)],
                ), // 8
                (
                    "Effect",
                    2,
                    vec![
                        ("type", 10, false, 1),
                        ("color", 4, false, 2),
                        ("offset", 3, false, 3),
                        ("radius", -5, false, 4),
                        ("visible", -1, false, 5),
                        ("spread", -5, false, 6),
                        ("blendMode", 8, false, 7),
                        ("showShadowBehindNode", -1, false, 8),
                        // Test-schema names only. A real file's ordinals stay in its
                        // embedded schema; the importer reads these field names.
                        ("blurType", -6, false, 40),
                        ("blurOpType", -6, false, 41),
                        ("startRadius", -5, false, 42),
                        ("startOffset", 3, false, 43),
                        ("endOffset", 3, false, 44),
                    ],
                ), // 9
                (
                    "EffectType",
                    0,
                    vec![
                        ("DROP_SHADOW", 0, false, 0),
                        ("INNER_SHADOW", 0, false, 1),
                        ("FOREGROUND_BLUR", 0, false, 2),
                        ("BACKGROUND_BLUR", 0, false, 3),
                        ("LAYER_BLUR", 0, false, 4),
                    ],
                ), // 10
                (
                    "StrokeCap",
                    0,
                    vec![
                        ("NONE", 0, false, 0),
                        ("ROUND", 0, false, 1),
                        ("SQUARE", 0, false, 2),
                        ("ARROW_LINES", 0, false, 3),
                        ("WASHI_TAPE_1", 0, false, 8),
                    ],
                ), // 11
                (
                    "StrokeJoin",
                    0,
                    vec![
                        ("MITER", 0, false, 0),
                        ("BEVEL", 0, false, 1),
                        ("ROUND", 0, false, 2),
                    ],
                ), // 12
                (
                    "TextDecoration",
                    0,
                    vec![
                        ("NONE", 0, false, 0),
                        ("UNDERLINE", 0, false, 1),
                        ("STRIKETHROUGH", 0, false, 2),
                    ],
                ), // 13
                (
                    "TextCase",
                    0,
                    vec![
                        ("ORIGINAL", 0, false, 0),
                        ("UPPER", 0, false, 1),
                        ("LOWER", 0, false, 2),
                    ],
                ), // 14
                (
                    "TextAlignHorizontal",
                    0,
                    vec![
                        ("LEFT", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("RIGHT", 0, false, 2),
                        ("JUSTIFIED", 0, false, 3),
                    ],
                ), // 15
                (
                    "NumberUnits",
                    0,
                    vec![
                        ("RAW", 0, false, 0),
                        ("PIXELS", 0, false, 1),
                        ("PERCENT", 0, false, 2),
                    ],
                ), // 16
                (
                    "Number",
                    1,
                    vec![("value", -5, false, 0), ("units", 16, false, 1)],
                ), // 17
                (
                    "FontName",
                    1,
                    vec![
                        ("family", -6, false, 0),
                        ("style", -6, false, 1),
                        ("postscript", -6, false, 2),
                    ],
                ), // 18
                (
                    "TextData",
                    2,
                    vec![
                        ("characters", -6, false, 1),
                        ("characterStyleIDs", -4, true, 2),
                        ("styleOverrideTable", 20, true, 3),
                    ],
                ), // 19
                // 20: NodeChange (partial, test subset) — augmented by caller
                ("NodeChange", 2, {
                    let mut fields = vec![
                        nc("guid", 2, false, 1),
                        nc("phase", 0, false, 2),
                        nc("parentIndex", 21, false, 3),
                        nc("type", 1, false, 4),
                        nc("name", -6, false, 5),
                        nc("visible", -1, false, 6),
                        nc("opacity", -5, false, 7),
                        nc("size", 3, false, 8),
                        nc("transform", 5, false, 9),
                        nc("fillPaints", 6, true, 10),
                        nc("strokePaints", 6, true, 11),
                        nc("effects", 9, true, 12),
                        nc("mask", -1, false, 13),
                        nc("internalOnly", -1, false, 14),
                        nc("cornerRadius", -5, false, 15),
                        nc("rectangleTopLeftCornerRadius", -5, false, 16),
                        nc("rectangleTopRightCornerRadius", -5, false, 17),
                        nc("rectangleBottomRightCornerRadius", -5, false, 18),
                        nc("rectangleBottomLeftCornerRadius", -5, false, 19),
                        nc("cornerSmoothing", -5, false, 20),
                        nc("strokeWeight", -5, false, 21),
                        nc("strokeAlign", 22, false, 22),
                        nc("strokeCap", 11, false, 23),
                        nc("strokeJoin", 12, false, 24),
                        nc("dashPattern", -5, true, 25),
                        nc("borderStrokeWeightsIndependent", -1, false, 26),
                        nc("borderTopWeight", -5, false, 27),
                        nc("borderRightWeight", -5, false, 28),
                        nc("borderBottomWeight", -5, false, 29),
                        nc("borderLeftWeight", -5, false, 30),
                        nc("textData", 19, false, 31),
                        nc("fontSize", -5, false, 32),
                        nc("fontName", 18, false, 33),
                        nc("lineHeight", 17, false, 34),
                        nc("letterSpacing", 17, false, 35),
                        nc("textCase", 14, false, 36),
                        nc("textAlignHorizontal", 15, false, 37),
                        nc("textAlignVertical", 23, false, 38),
                        nc("textDecoration", 13, false, 39),
                        nc("paragraphSpacing", -5, false, 40),
                        nc("paragraphIndent", -5, false, 41),
                        nc("count", -4, false, 42),
                        nc("starInnerScale", -5, false, 43),
                        nc("booleanOperation", 24, false, 44),
                        nc("symbolData", 25, false, 45),
                        nc("maskType", 26, false, 46),
                        nc("frameMaskDisabled", -1, false, 47),
                        nc("backgroundColor", 4, false, 48),
                        nc("prototypeInteractions", 27, true, 49),
                        nc("styleID", -4, false, 50),
                        nc("overrideKey", 2, false, 51),
                        nc("guidPath", 28, false, 52),
                        nc("fillPaintsText", 6, true, 53),
                        // layout / constraints
                        nc("stackMode", 29, false, 60),
                        nc("stackSpacing", -5, false, 61),
                        nc("stackCounterSpacing", -5, false, 62),
                        nc("stackHorizontalPadding", -5, false, 63),
                        nc("stackVerticalPadding", -5, false, 64),
                        nc("stackPaddingRight", -5, false, 65),
                        nc("stackPaddingBottom", -5, false, 66),
                        nc("stackPadding", -5, false, 67),
                        nc("stackWrap", 30, false, 68),
                        nc("stackPrimaryAlignItems", 31, false, 69),
                        nc("stackCounterAlignItems", 32, false, 70),
                        nc("stackPrimarySizing", 33, false, 71),
                        nc("stackCounterSizing", 33, false, 72),
                        nc("stackPositioning", 34, false, 73),
                        nc("stackChildPrimaryGrow", -5, false, 74),
                        nc("stackChildAlignSelf", 43, false, 75),
                        nc("stackReverseZIndex", -1, false, 76),
                        nc("stackCounterAlign", 43, false, 77),
                        nc("stackJustify", 31, false, 78),
                        nc("stackAlign", 32, false, 79),
                        nc("stackWidth", 33, false, 80),
                        nc("stackHeight", 33, false, 81),
                        nc("stackCounterAlignContent", 35, false, 82),
                        nc("minSize", 36, false, 83),
                        nc("maxSize", 36, false, 84),
                        nc("horizontalConstraint", 37, false, 85),
                        nc("verticalConstraint", 37, false, 86),
                        // whiteboard / connector / table / component payloads
                        nc("shapeWithTextType", 44, false, 90),
                        nc("codeBlockLanguage", 45, false, 91),
                        nc("connectorStart", 46, false, 92),
                        nc("connectorEnd", 46, false, 93),
                        nc("connectorLineStyle", 48, false, 94),
                        nc("tableRowHeights", 50, false, 95),
                        nc("tableColumnWidths", 50, false, 96),
                        nc("componentKey", -6, false, 97),
                        nc("componentPropDefs", 55, true, 98),
                        nc("componentPropAssignments", 56, true, 99),
                        nc("toggledOnOTFeatures", 57, true, 100),
                        nc("toggledOffOTFeatures", 57, true, 101),
                        nc("fontVariations", 58, true, 102),
                    ];
                    fields.extend(nc_fields);
                    fields
                }),
                (
                    "ParentIndex",
                    1,
                    vec![("guid", 2, false, 0), ("position", -6, false, 1)],
                ), // 21
                (
                    "StrokeAlign",
                    0,
                    vec![
                        ("CENTER", 0, false, 0),
                        ("INSIDE", 0, false, 1),
                        ("OUTSIDE", 0, false, 2),
                    ],
                ), // 22
                (
                    "TextAlignVertical",
                    0,
                    vec![
                        ("TOP", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("BOTTOM", 0, false, 2),
                    ],
                ), // 23
                (
                    "BooleanOperation",
                    0,
                    vec![
                        ("UNION", 0, false, 0),
                        ("INTERSECT", 0, false, 1),
                        ("SUBTRACT", 0, false, 2),
                        ("XOR", 0, false, 3),
                    ],
                ), // 24
                (
                    "SymbolData",
                    2,
                    vec![("symbolID", 2, false, 1), ("symbolOverrides", 20, true, 2)],
                ), // 25
                (
                    "MaskType",
                    0,
                    vec![
                        ("ALPHA", 0, false, 0),
                        ("OUTLINE", 0, false, 1),
                        ("LUMINANCE", 0, false, 2),
                    ],
                ), // 26
                (
                    "PrototypeInteraction",
                    2,
                    vec![
                        ("event", 38, false, 1),
                        ("actions", 39, true, 2),
                        ("isDeleted", -1, false, 3),
                    ],
                ), // 27
                ("GUIDPath", 2, vec![("guids", 2, true, 1)]), // 28
                (
                    "StackMode",
                    0,
                    vec![
                        ("NONE", 0, false, 0),
                        ("HORIZONTAL", 0, false, 1),
                        ("VERTICAL", 0, false, 2),
                        ("GRID", 0, false, 3),
                    ],
                ), // 29
                (
                    "StackWrap",
                    0,
                    vec![("NO_WRAP", 0, false, 0), ("WRAP", 0, false, 1)],
                ), // 30
                (
                    "StackJustify",
                    0,
                    vec![
                        ("MIN", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("MAX", 0, false, 2),
                        ("SPACE_BETWEEN", 0, false, 3),
                        ("SPACE_EVENLY", 0, false, 4),
                        ("SPACE_AROUND", 0, false, 5),
                    ],
                ), // 31
                (
                    "StackAlign",
                    0,
                    vec![
                        ("MIN", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("MAX", 0, false, 2),
                        ("BASELINE", 0, false, 3),
                    ],
                ), // 32
                (
                    "StackSize",
                    0,
                    vec![
                        ("FIXED", 0, false, 0),
                        ("RESIZE_TO_FIT", 0, false, 1),
                        ("RESIZE_TO_FIT_WITH_IMPLICIT_SIZE", 0, false, 2),
                    ],
                ), // 33
                (
                    "StackPositioning",
                    0,
                    vec![("AUTO", 0, false, 0), ("ABSOLUTE", 0, false, 1)],
                ), // 34
                (
                    "StackCounterAlignContent",
                    0,
                    vec![("AUTO", 0, false, 0), ("SPACE_BETWEEN", 0, false, 1)],
                ), // 35
                ("OptionalVector", 2, vec![("value", 3, false, 1)]), // 36
                (
                    "ConstraintType",
                    0,
                    vec![
                        ("MIN", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("MAX", 0, false, 2),
                        ("STRETCH", 0, false, 3),
                        ("SCALE", 0, false, 4),
                        ("FIXED_MIN", 0, false, 5),
                    ],
                ), // 37
                ("PrototypeEvent", 2, vec![("interactionType", 40, false, 1)]), // 38
                (
                    "PrototypeAction",
                    2,
                    vec![
                        ("transitionNodeID", 2, false, 1),
                        ("transitionType", 41, false, 2),
                        ("transitionDuration", -5, false, 3),
                        ("navigationType", 42, false, 4),
                    ],
                ), // 39
                (
                    "InteractionType",
                    0,
                    vec![("ON_CLICK", 0, false, 0), ("MOUSE_ENTER", 0, false, 1)],
                ), // 40
                (
                    "TransitionType",
                    0,
                    vec![
                        ("INSTANT_TRANSITION", 0, false, 0),
                        ("DISSOLVE", 0, false, 1),
                    ],
                ), // 41
                (
                    "NavigationType",
                    0,
                    vec![("NAVIGATE", 0, false, 0), ("OVERLAY", 0, false, 1)],
                ), // 42
                (
                    "StackCounterAlign",
                    0,
                    vec![
                        ("MIN", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("MAX", 0, false, 2),
                        ("STRETCH", 0, false, 3),
                        ("AUTO", 0, false, 4),
                        ("BASELINE", 0, false, 5),
                    ],
                ), // 43
                (
                    "ShapeWithTextType",
                    0,
                    vec![
                        ("SQUARE", 0, false, 0),
                        ("ELLIPSE", 0, false, 1),
                        ("DIAMOND", 0, false, 2),
                        ("TRIANGLE_UP", 0, false, 3),
                        ("TRIANGLE_DOWN", 0, false, 4),
                        ("ROUNDED_RECTANGLE", 0, false, 5),
                        ("PARALLELOGRAM_RIGHT", 0, false, 6),
                    ],
                ), // 45
                (
                    "CodeBlockLanguage",
                    0,
                    vec![
                        ("JAVASCRIPT", 0, false, 0),
                        ("TYPESCRIPT", 0, false, 1),
                        ("JSON", 0, false, 2),
                        ("PYTHON", 0, false, 3),
                        ("CPP", 0, false, 4),
                        ("RUST", 0, false, 5),
                        ("PLAINTEXT", 0, false, 6),
                    ],
                ), // 46
                (
                    "ConnectorEndpoint",
                    2,
                    vec![
                        ("endpointNodeID", 2, false, 1),
                        ("position", 3, false, 2),
                        ("magnet", 47, false, 3),
                    ],
                ), // 46
                (
                    "ConnectorMagnet",
                    0,
                    vec![
                        ("NONE", 0, false, 0),
                        ("AUTO", 0, false, 1),
                        ("TOP", 0, false, 2),
                        ("RIGHT", 0, false, 3),
                    ],
                ), // 47
                (
                    "ConnectorLineStyle",
                    0,
                    vec![
                        ("ELBOWED", 0, false, 0),
                        ("STRAIGHT", 0, false, 1),
                        ("CURVED", 0, false, 2),
                    ],
                ), // 48
                (
                    "TableRowColumnSizeMapEntry",
                    1,
                    vec![("id", 2, false, 0), ("size", -5, false, 1)],
                ), // 49
                ("TableRowColumnSizeMap", 2, vec![("entries", 49, true, 1)]), // 50
                ("ImageRef", 2, vec![("dataRef", -6, false, 1)]), // 51
                (
                    "ScaleMode",
                    0,
                    vec![
                        ("FILL", 0, false, 0),
                        ("FIT", 0, false, 1),
                        ("TILE", 0, false, 2),
                        ("CROP", 0, false, 3),
                    ],
                ), // 52
                (
                    "ComponentPropType",
                    0,
                    vec![
                        ("BOOL", 0, false, 0),
                        ("TEXT", 0, false, 1),
                        ("COLOR", 0, false, 2),
                        ("INSTANCE_SWAP", 0, false, 3),
                    ],
                ), // 53
                (
                    "ComponentPropValue",
                    2,
                    vec![("boolValue", -1, false, 1), ("textValue", 19, false, 2)],
                ), // 54
                (
                    "ComponentPropDef",
                    2,
                    vec![
                        ("id", 2, false, 1),
                        ("name", -6, false, 2),
                        ("type", 53, false, 3),
                        ("initialValue", 54, false, 4),
                        ("isDeleted", -1, false, 5),
                    ],
                ), // 55
                (
                    "ComponentPropAssignment",
                    2,
                    vec![("defID", 2, false, 1), ("value", 54, false, 2)],
                ), // 56
                (
                    "OpenTypeFeature",
                    0,
                    vec![
                        ("LIGA", 0, false, 0),
                        ("CALT", 0, false, 1),
                        ("DLIG", 0, false, 2),
                    ],
                ), // 57
                (
                    "FontVariation",
                    1,
                    vec![
                        ("axisTag", -4, false, 0),
                        ("axisName", -6, false, 1),
                        ("value", -5, false, 2),
                    ],
                ), // 58
                (
                    "PatternTileType",
                    0,
                    vec![
                        ("RECTANGULAR", 0, false, 0),
                        ("HORIZONTAL_HEXAGONAL", 0, false, 1),
                        ("VERTICAL_HEXAGONAL", 0, false, 2),
                    ],
                ), // 59
                (
                    "PatternAlignment",
                    0,
                    vec![
                        ("START", 0, false, 0),
                        ("CENTER", 0, false, 1),
                        ("END", 0, false, 2),
                    ],
                ), // 60
                (
                    "PaintFilterMessage",
                    2,
                    vec![
                        ("tint", -5, false, 1),
                        ("shadows", -5, false, 2),
                        ("highlights", -5, false, 3),
                        ("detail", -5, false, 4),
                        ("exposure", -5, false, 5),
                        ("vignette", -5, false, 6),
                        ("temperature", -5, false, 7),
                        ("vibrance", -5, false, 8),
                        ("contrast", -5, false, 9),
                        ("brightness", -5, false, 10),
                    ],
                ), // 61
                ("Message", 2, vec![("nodeChanges", 20, true, 1)]), // 62
            ]
        }

        pub fn import_canvas(bytes: &[u8]) -> Result<Document, Error> {
            let tree = decode_canvas(bytes)?;
            document_from_canvas(&tree, BTreeMap::new(), Vec::new())
        }
    }

    mod conversion_tests {
        use super::kiwi_write::{canvas_with, import_canvas, test_schema};
        use super::*;
        use serde_json::json;

        fn guid(s: u64, l: u64) -> Value {
            json!({"sessionID": s, "localID": l})
        }

        fn base_change(fig_type: &str, session: u64, local: u64) -> Value {
            json!({
                "guid": guid(session, local),
                "phase": "CREATED",
                "type": fig_type,
                "name": format!("{fig_type}-{local}"),
                "parentIndex": {"guid": guid(0, 1), "position": "!"},
            })
        }

        fn doc_with(changes: Vec<Value>) -> Result<Document, Error> {
            let schema = test_schema(Vec::new());
            let canvas = canvas_with(&schema, &json!({"nodeChanges": changes}));
            import_canvas(&canvas)
        }

        #[test]
        fn malformed_vector_payload_rejects_the_import() {
            let mut changes = canvas_only();
            let mut vector = base_change("VECTOR", 1, 2);
            vector["vectorData"] = json!({"vectorNetworkBlob": 0});
            changes.push(vector);
            let result = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), vec![Vec::new()]);
            assert!(matches!(result, Err(Error::Malformed(_))));
        }

        fn canvas_only() -> Vec<Value> {
            vec![json!({
                "guid": guid(0, 1),
                "phase": "CREATED",
                "type": "CANVAS",
                "name": "Page 1",
                "parentIndex": {"guid": guid(0, 0), "position": ""},
            })]
        }

        fn node_of(doc: &Document, session: u64, local: u64) -> &Node {
            doc.nodes
                .get(&format!("fig-{session}-{local}"))
                .unwrap_or_else(|| panic!("node fig-{session}-{local} present"))
        }

        fn source_note<'a>(doc: &'a Document, node: &Node, key: &str) -> Option<&'a str> {
            doc.design_system.as_ref()?.sketch_containers.get("nodeMetadata")?.get(&node.id)?.get("bindings")?.get(key)?.as_str()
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
            let mut w = kiwi_write::W(Vec::new());
            w.float(0.8509804010391235);
            let mut r = Reader { b: &w.0, p: 0 };
            assert!((r.float().unwrap() - 0.8509804).abs() < 1e-6);
        }

        // ---------------- unknown node types ----------------

        #[test]
        fn unknown_node_type_is_rejected_by_name() {
            let mut changes = canvas_only();
            changes.push(base_change("WIDGET", 1, 10));
            let err = doc_with(changes).unwrap_err();
            match &err {
                Error::Unsupported(msg) => assert!(
                    msg.contains("WIDGET"),
                    "error must name the unknown type: {msg}"
                ),
                other => panic!("expected Unsupported, got {other:?}"),
            }
        }

        #[test]
        fn known_types_map_explicitly_and_documents_are_skipped() {
            let mut changes = vec![json!({
                "guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT",
            })];
            changes.extend(canvas_only());
            for (i, t) in ["FRAME", "VECTOR", "TEXT", "SLICE", "SECTION"]
                .iter()
                .enumerate()
            {
                let mut c = base_change(t, 1, 10 + i as u64);
                c["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
                changes.push(c);
            }
            let doc = doc_with(changes).unwrap();
            assert_eq!(node_of(&doc, 1, 10).kind, "frame");
            assert_eq!(node_of(&doc, 1, 11).kind, "vector");
            assert_eq!(node_of(&doc, 1, 12).kind, "text");
            assert_eq!(node_of(&doc, 1, 13).kind, "slice");
            assert_eq!(node_of(&doc, 1, 14).kind, "section");
            assert!(!doc.nodes.contains_key("fig-0-0"), "DOCUMENT is not a node");
        }

        #[test]
        fn internal_only_records_are_skipped() {
            let mut changes = canvas_only();
            let mut c = base_change("WIDGET", 1, 9);
            c["internalOnly"] = json!(true);
            changes.push(c);
            assert!(doc_with(changes).is_ok());
        }

        // ---------------- autolayout ----------------

        #[test]
        fn vertical_stack_maps_layout_sizing_and_bounds() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 300, "y": 200});
            frame["stackMode"] = json!("VERTICAL");
            frame["stackSpacing"] = json!(10);
            frame["stackCounterSpacing"] = json!(6);
            frame["stackHorizontalPadding"] = json!(5);
            frame["stackVerticalPadding"] = json!(7);
            frame["stackPaddingRight"] = json!(9);
            frame["stackPaddingBottom"] = json!(11);
            frame["stackWrap"] = json!("WRAP");
            frame["stackPrimaryAlignItems"] = json!("SPACE_BETWEEN");
            frame["stackCounterAlignItems"] = json!("CENTER");
            frame["stackPrimarySizing"] = json!("RESIZE_TO_FIT");
            frame["stackCounterSizing"] = json!("FIXED");
            frame["minSize"] = json!({"value": {"x": 100, "y": 50}});
            frame["maxSize"] = json!({"value": {"x": 800, "y": 600}});
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            let layout = n.layout.as_ref().expect("layout");
            assert_eq!(layout.mode, Flow::Vertical);
            assert!((layout.gap - 10.).abs() < 1e-9);
            assert!((layout.line_gap - 6.).abs() < 1e-9);
            // padding = [top, right, bottom, left]
            assert_eq!(layout.padding, [7., 9., 11., 5.]);
            assert!(layout.wrap);
            assert_eq!(layout.justify, Align::SpaceBetween);
            assert_eq!(layout.align, Align::UnsafeCenter);
            let sizing = n.sizing.as_ref().expect("sizing");
            // vertical stack: width = counter (fixed), height = primary (hug)
            assert_eq!(sizing.width, SizeMode::Fixed);
            assert_eq!(sizing.height, SizeMode::Hug);
            assert!((sizing.min_width - 100.).abs() < 1e-9);
            assert!((sizing.min_height - 50.).abs() < 1e-9);
            assert!((sizing.max_width - 800.).abs() < 1e-9);
            assert!((sizing.max_height - 600.).abs() < 1e-9);
        }

        #[test]
        fn unbounded_maximum_uses_the_editable_ceiling_and_keeps_the_sentinel() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["maxSize"] = json!({"value": {"x": 880.0, "y": "+Infinity"}});
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
            assert!((sizing.max_width - 880.).abs() < 1e-9);
            assert!((sizing.max_height - 1e7).abs() < 1e-6);
            let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
            assert!(note.contains("maxSize=880,+Infinity"), "{note}");
            let mut zero = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["minSize"] = json!({"value": {"x": 0.0, "y": 24.0}});
            zero.push(frame);
            let doc = doc_with(zero).unwrap();
            let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
            assert!((sizing.min_width - 0.01).abs() < 1e-9);
            assert!((sizing.min_height - 24.).abs() < 1e-9);
            let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
            assert!(note.contains("minSize=0,24"), "{note}");
            let mut overlap = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackSpacing"] = json!(-5.0);
            frame["stackCounterSpacing"] = json!(-2.0);
            overlap.push(frame);
            let doc = doc_with(overlap).unwrap();
            let layout = node_of(&doc, 1, 2).layout.as_ref().unwrap();
            assert!((layout.gap + 5.).abs() < 1e-9);
            assert!((layout.line_gap + 2.).abs() < 1e-9);
            let mut rejected = canvas_only();
            let mut min = base_change("FRAME", 1, 2);
            min["minSize"] = json!({"value": {"x": "+Infinity", "y": 10.0}});
            rejected.push(min);
            assert!(doc_with(rejected).is_err());
        }

        #[test]
        fn space_around_and_space_evenly_map() {
            for (name, align) in [
                ("SPACE_EVENLY", Align::SpaceEvenly),
                ("SPACE_AROUND", Align::SpaceAround),
            ] {
                let mut changes = canvas_only();
                let mut frame = base_change("FRAME", 1, 2);
                frame["stackMode"] = json!("HORIZONTAL");
                frame["stackPrimaryAlignItems"] = json!(name);
                changes.push(frame);
                let doc = doc_with(changes).unwrap();
                assert_eq!(node_of(&doc, 1, 2).layout.as_ref().unwrap().justify, align);
            }
        }

        #[test]
        fn horizontal_stack_primary_axis_is_width() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackPrimarySizing"] = json!("FIXED");
            frame["stackCounterSizing"] = json!("RESIZE_TO_FIT");
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
            assert_eq!(sizing.width, SizeMode::Fixed);
            assert_eq!(sizing.height, SizeMode::Hug);
        }

        #[test]
        fn legacy_non_neutral_stack_fields_reject() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("VERTICAL");
            frame["stackPadding"] = json!(5);
            changes.push(frame);
            let err = doc_with(changes).unwrap_err();
            assert!(matches!(err, Error::Unsupported(_)), "{err:?}");
        }

        #[test]
        fn grid_stack_mode_rejects_explicitly() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("GRID");
            changes.push(frame);
            let err = doc_with(changes).unwrap_err();
            match err {
                Error::Unsupported(msg) => assert!(msg.contains("GRID"), "{msg}"),
                other => panic!("{other:?}"),
            }
        }

        #[test]
        fn horizontal_baseline_counter_align_is_editable() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackCounterAlignItems"] = json!("BASELINE");
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            assert_eq!(node_of(&doc, 1, 2).layout.as_ref().unwrap().align, Align::Baseline);
            let err = align_of_stack_align("FIRST_BASELINE").unwrap_err().to_string();
            assert!(err.contains("FIRST_BASELINE"), "{err}");
        }

        #[test]
        fn inverted_min_max_bounds_reject() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("VERTICAL");
            frame["minSize"] = json!({"value": {"x": 500, "y": 500}});
            frame["maxSize"] = json!({"value": {"x": 100, "y": 100}});
            changes.push(frame);
            assert!(matches!(doc_with(changes), Err(Error::Unsupported(_))));
        }

        #[test]
        fn child_grow_and_absolute_positioning_map_to_sizing() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 300, "y": 200});
            frame["stackMode"] = json!("VERTICAL");
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["stackChildPrimaryGrow"] = json!(1);
            child["stackChildAlignSelf"] = json!("STRETCH");
            let mut absolute = base_change("RECTANGLE", 1, 4);
            absolute["parentIndex"] = json!({"guid": guid(1, 2), "position": "\""});
            absolute["stackPositioning"] = json!("ABSOLUTE");
            changes.extend([frame, child, absolute]);
            let doc = doc_with(changes).unwrap();
            let child_sizing = node_of(&doc, 1, 3).sizing.as_ref().unwrap();
            // vertical parent: grow fills the height, STRETCH fills the width
            assert_eq!(child_sizing.height, SizeMode::Fill);
            assert_eq!(child_sizing.width, SizeMode::Fill);
            assert_eq!(child_sizing.align_self, Some(Align::Stretch));
            let abs = node_of(&doc, 1, 4).sizing.as_ref().unwrap();
            assert!(abs.absolute);
            // absolute children are excluded from stack sizing semantics
            assert_eq!(abs.width, SizeMode::Fixed);
            // frame children are ordered by position string
            let f = node_of(&doc, 1, 2);
            assert_eq!(
                f.children,
                vec!["fig-1-3".to_string(), "fig-1-4".to_string()]
            );
        }

        #[test]
        fn stack_reverse_z_index_preserves_flow_and_changes_overlap_color() {
            for reverse in [None, Some(false), Some(true)] {
                let first_on_top = reverse == Some(true);
                let mut changes = canvas_only();
                let mut frame = base_change("FRAME", 1, 2);
                frame["size"] = json!({"x": 200, "y": 100});
                frame["stackMode"] = json!("HORIZONTAL");
                frame["stackSpacing"] = json!(-30);
                frame["stackPrimarySizing"] = json!("FIXED");
                if let Some(reverse) = reverse {
                    frame["stackReverseZIndex"] = json!(reverse);
                }
                let mut a = base_change("RECTANGLE", 1, 3);
                a["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
                a["size"] = json!({"x": 50, "y": 30});
                a["fillPaints"] = json!([{"type":"SOLID", "color":{"r":0, "g":0, "b":1, "a":1}}]);
                let mut b = base_change("RECTANGLE", 1, 4);
                b["parentIndex"] = json!({"guid": guid(1, 2), "position": "b"});
                b["size"] = json!({"x": 50, "y": 30});
                b["fillPaints"] = json!([{"type":"SOLID", "color":{"r":1, "g":0, "b":0, "a":1}}]);
                changes.extend([frame, a, b]);

                let mut doc = doc_with(changes).unwrap();
                crate::layout::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
                let f = node_of(&doc, 1, 2);
                let painter = if first_on_top { ["fig-1-4", "fig-1-3"] } else { ["fig-1-3", "fig-1-4"] };
                assert_eq!(f.children, painter);
                assert_eq!(node_of(&doc, 1, 3).transform.0[4..6], [0., 0.]);
                assert_eq!(node_of(&doc, 1, 4).transform.0[4..6], [20., 0.]);
                assert_eq!(f.layout.as_ref().unwrap().stacking_order,
                    first_on_top.then_some(StackingOrder::FirstOnTop));
                assert_eq!(source_note(&doc, f, "figStackReverseZIndex"), first_on_top.then_some("true"));
                if first_on_top {
                    assert!(doc.schema_version >= 31);
                }

                let mut engine = crate::Engine::new();
                engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
                let options = engine.parse_options(json!({ "pageId": doc.pages[0].id, "width": 200, "height": 100,
                    "view": {"x":0,"y":0,"zoom":1}, "rasterProfile": "figma" })).unwrap();
                let pixels = engine.render(&options).unwrap();
                let offset = (10 * 200 + 40) * 4;
                let expected = if first_on_top { [0, 0, 255, 255] } else { [255, 0, 0, 255] };
                assert_eq!(&pixels[offset..offset+4], &expected);
            }
        }

        #[test]
        fn native_fig_alpha_runs_stop_at_next_visible_mask() {
            for (page, hide_second) in [(true, false), (false, false), (false, true)] {
                let mut changes = canvas_only();
                let parent = if page { guid(0, 1) } else { guid(1, 2) };
                if !page {
                    let mut frame = base_change("FRAME", 1, 2);
                    frame["size"] = json!({"x": 28, "y": 16});
                    frame["fillPaints"] = json!([]);
                    frame["frameMaskDisabled"] = json!(true);
                    changes.push(frame);
                }
                let rectangle = |id, position, color: [u8; 3]| {
                    let mut layer = base_change("RECTANGLE", 1, id);
                    layer["parentIndex"] = json!({"guid": parent, "position": position});
                    layer["size"] = json!({"x": 28, "y": 16});
                    let [r, g, b] = color;
                    layer["fillPaints"] = json!([{"type":"SOLID", "color":{"r":r,"g":g,"b":b,"a":1}}]);
                    layer
                };
                let mask = |id, position, x, visible| {
                    let mut layer = rectangle(id, position, [1, 1, 1]);
                    layer["size"] = json!({"x": 8, "y": 8});
                    layer["transform"] = json!({"m00":1,"m01":0,"m02":x,"m10":0,"m11":1,"m12":4});
                    layer["mask"] = json!(true);
                    layer["maskType"] = json!("ALPHA");
                    layer["visible"] = json!(visible);
                    layer
                };
                changes.extend([
                    rectangle(3, "a", [1, 0, 0]),
                    mask(4, "b", 8, true),
                    rectangle(5, "c", [0, 1, 0]),
                    mask(6, "d", 16, !hide_second),
                    rectangle(7, "e", [0, 0, 1]),
                ]);
                let doc = doc_with(changes).unwrap();
                let mut engine = crate::Engine::new();
                engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
                let options = engine.parse_options(json!({
                    "pageId": doc.pages[0].id, "width": 28, "height": 16, "transparent": true,
                    "view": {"x":0,"y":0,"zoom":1}, "rasterProfile": "figma",
                })).unwrap();
                let pixels = engine.render(&options).unwrap();
                let sample = |x: usize| {
                    let at = (8 * 28 + x) * 4;
                    &pixels[at..at + 4]
                };
                let red = [255, 0, 0, 255];
                let green = [0, 255, 0, 255];
                let blue = [0, 0, 255, 255];
                assert_eq!(sample(2), &red);
                assert_eq!(sample(12), if hide_second { &blue } else { &green });
                assert_eq!(sample(20), if hide_second { &red } else { &blue });
            }
        }

        // ---------------- constraints ----------------

        #[test]
        fn constraints_map_with_parent_reference_size() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 300, "y": 200});
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["horizontalConstraint"] = json!("CENTER");
            child["verticalConstraint"] = json!("STRETCH");
            changes.extend([frame, child]);
            let doc = doc_with(changes).unwrap();
            let c = node_of(&doc, 1, 3)
                .constraints
                .as_ref()
                .expect("constraints");
            assert_eq!(c.horizontal, Anchor::Center);
            assert_eq!(c.vertical, Anchor::Stretch);
            assert_eq!(c.reference_width, Some(300.));
            assert_eq!(c.reference_height, Some(200.));
        }

        #[test]
        fn fixed_min_constraint_rejects() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 300, "y": 200});
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["horizontalConstraint"] = json!("FIXED_MIN");
            changes.extend([frame, child]);
            let err = doc_with(changes).unwrap_err();
            match err {
                Error::Unsupported(msg) => assert!(msg.contains("FIXED_MIN"), "{msg}"),
                other => panic!("{other:?}"),
            }
        }

        // ---------------- strokes ----------------

        #[test]
        fn stroke_details_map_cap_join_dash_and_weight() {
            let mut changes = canvas_only();
            let mut rect = base_change("ROUNDED_RECTANGLE", 1, 2);
            rect["strokePaints"] = json!([{
                "type": "SOLID",
                "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0},
            }]);
            rect["strokeWeight"] = json!(2.5);
            rect["strokeCap"] = json!("ROUND");
            rect["strokeJoin"] = json!("BEVEL");
            rect["dashPattern"] = json!([4, 2]);
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let s = node_of(&doc, 1, 2).strokes.first().expect("stroke");
            assert_eq!(s.cap, "round");
            assert_eq!(s.join, "bevel");
            assert_eq!(s.dash, "4 2");
            assert!((s.width - 2.5).abs() < 1e-9);
            assert_eq!(s.paint.color, "#ff0000");
        }

        #[test]
        fn independent_uniform_border_weights_use_single_width() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            rect["borderStrokeWeightsIndependent"] = json!(true);
            rect["borderTopWeight"] = json!(3);
            rect["borderRightWeight"] = json!(3);
            rect["borderBottomWeight"] = json!(3);
            rect["borderLeftWeight"] = json!(3);
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let s = node_of(&doc, 1, 2).strokes.first().unwrap();
            assert!((s.width - 3.).abs() < 1e-9);
            assert!(!source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_some());
        }

        #[test]
        fn non_uniform_border_weights_are_reported_not_silenced() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            rect["borderStrokeWeightsIndependent"] = json!(true);
            rect["borderTopWeight"] = json!(3);
            rect["borderBottomWeight"] = json!(1);
            changes.push(rect);
            let mut ellipse = base_change("ELLIPSE", 1, 3);
            ellipse["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            ellipse["borderStrokeWeightsIndependent"] = json!(true);
            ellipse["borderTopWeight"] = json!(3);
            ellipse["borderBottomWeight"] = json!(1);
            changes.push(ellipse);
            let doc = doc_with(changes).unwrap();
            assert_eq!(doc.schema_version, 38);
            let rect_node = node_of(&doc, 1, 2);
            assert_eq!(rect_node.stroke_weights.as_deref().copied(), Some([3., 1., 1., 1.]));
            assert!(source_note(&doc, rect_node, "figUntranslated").is_none());
            let ellipse_node = node_of(&doc, 1, 3);
            assert!(ellipse_node.stroke_weights.is_none());
            let note = source_note(&doc, ellipse_node, "figUntranslated").unwrap();
            assert!(note.contains("borderStrokeWeightsIndependent"), "{note}");
        }

        #[test]
        fn arrow_caps_map_to_end_markers_and_washi_reports() {
            let mut changes = canvas_only();
            let mut line = base_change("VECTOR", 1, 2);
            line["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            line["strokeCap"] = json!("ARROW_LINES");
            changes.push(line);
            let mut washi = base_change("VECTOR", 1, 3);
            washi["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            washi["strokeCap"] = json!("WASHI_TAPE_1");
            changes.push(washi);
            let doc = doc_with(changes).unwrap();
            assert_eq!(
                node_of(&doc, 1, 2).strokes[0].end_marker,
                crate::stroke::Marker::Arrow
            );
            let note = source_note(&doc, node_of(&doc, 1, 3), "figUntranslated").unwrap();
            assert!(note.contains("WASHI_TAPE_1"), "{note}");
        }

        // ---------------- corners ----------------

        #[test]
        fn per_corner_radii_and_smoothing_map() {
            let mut changes = canvas_only();
            let mut rect = base_change("ROUNDED_RECTANGLE", 1, 2);
            rect["cornerRadius"] = json!(8);
            rect["rectangleTopLeftCornerRadius"] = json!(1);
            rect["rectangleTopRightCornerRadius"] = json!(2);
            rect["rectangleBottomRightCornerRadius"] = json!(3);
            rect["rectangleBottomLeftCornerRadius"] = json!(4);
            rect["cornerSmoothing"] = json!(0.6);
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.radii, [1., 2., 3., 4.]);
            assert!(
                (n.smoothing - 0.6).abs() < 1e-6,
                "smoothing {}",
                n.smoothing
            );
            // rects keep rounding in `radii`; corner_radius is polygon/star only
            assert_eq!(n.corner_radius, 0.);
        }

        #[test]
        fn scalar_corner_radius_fills_all_corners() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["cornerRadius"] = json!(12);
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            assert_eq!(node_of(&doc, 1, 2).radii, [12.; 4]);
        }

        // ---------------- effects ----------------

        #[test]
        fn all_four_effect_types_map_with_full_parameters() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["effects"] = json!([
                {"type": "DROP_SHADOW", "color": {"r": 0.1, "g": 0.2, "b": 0.3, "a": 0.5},
                 "offset": {"x": 4, "y": 6}, "radius": 10, "spread": 2, "visible": true},
                {"type": "INNER_SHADOW", "color": {"r": 0.5, "g": 0.1, "b": 0.1, "a": 0.8},
                 "offset": {"x": -1, "y": -2}, "radius": 7, "spread": 3, "visible": true},
                {"type": "FOREGROUND_BLUR", "radius": 8, "visible": true},
                {"type": "BACKGROUND_BLUR", "radius": 12, "visible": false},
            ]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let fx = &node_of(&doc, 1, 2).effects;
            assert_eq!(fx.len(), 4);
            assert_eq!(fx[0].kind, "shadow");
            assert!((fx[0].x - 4.).abs() < 1e-9 && (fx[0].y - 6.).abs() < 1e-9);
            assert!((fx[0].spread - 2.).abs() < 1e-9);
            assert_eq!(fx[0].color, "color(srgb 0.10000000149011612 0.20000000298023224 0.30000001192092896 / 1)");
            assert!((fx[0].opacity - 0.5).abs() < 1e-9);
            assert_eq!(fx[1].kind, "inner-shadow");
            assert_eq!(fx[1].color, "color(srgb 0.5 0.10000000149011612 0.10000000149011612 / 1)");
            assert!((fx[1].spread - 3.).abs() < 1e-9, "inner shadow spread");
            assert!((fx[1].x + 1.).abs() < 1e-9 && (fx[1].y + 2.).abs() < 1e-9);
            assert_eq!(fx[2].kind, "blur", "FOREGROUND_BLUR is the layer blur");
            assert!((fx[2].radius - 8.).abs() < 1e-9);
            assert_eq!(fx[3].kind, "background-blur");
            assert!(!fx[3].visible);
        }

        #[test]
        fn layer_blur_alias_maps_like_foreground_blur() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["effects"] = json!([
                {"type": "LAYER_BLUR", "radius": 6, "visible": true},
            ]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let fx = &node_of(&doc, 1, 2).effects;
            assert_eq!(fx.len(), 1);
            assert_eq!(fx[0].kind, "blur");
            assert!((fx[0].radius - 6.).abs() < 1e-9);
        }

        #[test]
        fn kiwi_progressive_marker_accepts_the_integer_enum_and_rejects_a_rest_number() {
            assert_eq!(fig_progressive_flag(&json!({"blurOpType": 1})).unwrap(), true);
            assert_eq!(fig_progressive_flag(&json!({"blurOpType": 0})).unwrap(), false);
            assert!(fig_progressive_flag(&json!({"blurType": 1})).is_err());
            assert!(fig_progressive_flag(&json!({"blurType": "PROGRESSIVE", "blurOpType": "NORMAL"})).is_err());
        }

        #[test]
        fn progressive_background_blur_maps_normalized_ends_onto_strengths() {
            for marker in ["blurType", "blurOpType"] {
                let mut changes = canvas_only();
                let mut frame = base_change("RECTANGLE", 1, 2);
                frame["size"] = json!({"x": 80, "y": 40});
                frame["effects"] = json!([{
                    "type": "BACKGROUND_BLUR", "visible": true, "radius": 8, "startRadius": 0,
                    marker: "PROGRESSIVE",
                    "startOffset": {"x": 0, "y": 0.5}, "endOffset": {"x": 1, "y": 0.5}
                }]);
                changes.push(frame);
                let doc = doc_with(changes).unwrap();
                assert!(doc.schema_version >= 9, "{}", doc.schema_version);
                let fx = &node_of(&doc, 1, 2).effects[0];
                assert_eq!(fx.kind, "background-blur");
                assert_eq!(fx.radius, 1.);
                let gradient = fx.gradient_blur.as_ref().expect("two-end ramp");
                assert_eq!(gradient.start, [0., 20.]);
                assert_eq!(gradient.end, [80., 20.]);
                assert_eq!((gradient.start_count, gradient.end_count, gradient.smooth), (0., 8., true));
                assert!(source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_none());
            }
        }

        #[test]
        fn progressive_background_blur_outside_the_strength_field_stays_uniform_and_is_named() {
            let mut changes = canvas_only();
            let mut frame = base_change("RECTANGLE", 1, 2);
            frame["size"] = json!({"x": 80, "y": 40});
            frame["effects"] = json!([{
                "type": "BACKGROUND_BLUR", "visible": true, "radius": 80, "startRadius": 0,
                "blurOpType": "PROGRESSIVE",
                "startOffset": {"x": 0, "y": 0}, "endOffset": {"x": 1, "y": 0}
            }]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let fx = &node_of(&doc, 1, 2).effects[0];
            assert!(fx.gradient_blur.is_none());
            assert_eq!(fx.radius, 80.);
            let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
            assert!(note.contains("progressive-background-blur-radius-outside-model"), "{note}");
        }

        #[test]
        fn equal_progressive_radii_stay_on_the_uniform_background_blur() {
            let mut changes = canvas_only();
            let mut frame = base_change("RECTANGLE", 1, 2);
            frame["effects"] = json!([{
                "type": "BACKGROUND_BLUR", "radius": 6, "startRadius": 6, "blurType": "PROGRESSIVE"
            }]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let fx = &node_of(&doc, 1, 2).effects[0];
            assert!(fx.gradient_blur.is_none());
            assert_eq!(fx.radius, 6.);
            let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
            assert!(note.contains("progressive-background-blur-equal-radii-kept-uniform"), "{note}");
        }

        #[test]
        fn progressive_background_blur_without_a_layer_box_names_the_limit() {
            let differing = json!({
                "type": "BACKGROUND_BLUR", "radius": 8, "startRadius": 0, "blurType": "PROGRESSIVE",
                "startOffset": {"x": 0, "y": 0.5}, "endOffset": {"x": 1, "y": 0.5}
            });
            let decision = progressive_background_import(&differing, None, "background-blur");
            assert!(decision.get("gradientBlur").is_none());
            assert!(decision.get("radius").is_none());
            assert_eq!(decision["note"], "progressive-background-blur-needs-layer-bounds");
            let equal = json!({"type": "BACKGROUND_BLUR", "radius": 6, "startRadius": 6, "blurOpType": "PROGRESSIVE"});
            let uniform = progressive_background_import(&equal, None, "background-blur");
            assert_eq!(uniform["radius"], 6.);
            assert_eq!(uniform["note"], "progressive-background-blur-equal-radii-kept-uniform");
            let placed = progressive_background_import(&differing, Some([80., 40.]), "background-blur");
            assert_eq!(placed["radius"], 1.);
            assert_eq!(placed["gradientBlur"]["start"], json!([0., 20.]));
            assert_eq!(placed["gradientBlur"]["end"], json!([80., 20.]));
            assert_eq!(placed["gradientBlur"]["startCount"], 0.);
            assert_eq!(placed["gradientBlur"]["endCount"], 8.);
            assert_eq!(placed["gradientBlur"]["smooth"], true);
            let layer = progressive_background_import(&json!({
                "type": "LAYER_BLUR", "radius": 6, "startRadius": 0, "blurType": "PROGRESSIVE"
            }), Some([80., 40.]), "blur");
            assert!(layer.get("gradientBlur").is_none());
            assert_eq!(layer["note"], "progressive-layer-blur-outside-background-scope");
            assert!(progressive_background_import(&json!({"type": "BACKGROUND_BLUR", "radius": 4}), Some([80., 40.]), "background-blur").as_object().unwrap().is_empty());
        }

        #[test]
        fn progressive_layer_blur_is_outside_this_background_import() {
            let mut changes = canvas_only();
            let mut frame = base_change("RECTANGLE", 1, 2);
            frame["effects"] = json!([{
                "type": "LAYER_BLUR", "radius": 6, "startRadius": 0, "blurType": "PROGRESSIVE",
                "startOffset": {"x": 0, "y": 0}, "endOffset": {"x": 1, "y": 0}
            }]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let fx = &node_of(&doc, 1, 2).effects[0];
            assert_eq!(fx.kind, "blur");
            assert!(fx.gradient_blur.is_none());
            assert_eq!(fx.radius, 6.);
            let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
            assert!(note.contains("progressive-layer-blur-outside-background-scope"), "{note}");
        }

        // ---------------- text ----------------

        #[test]
        fn figma_auto_line_height_uses_intrinsic_source_evidence() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "hello"});
            text["textAutoResize"] = json!("WIDTH_AND_HEIGHT");
            text["fontSize"] = json!(30);
            text["lineHeight"] = json!({"value": 100, "units": "PERCENT"});
            text["derivedTextData"] = json!({
                "layoutSize": {"y": 49},
                "fontMetaData": [{"fontLineHeight": 1.64}],
                "baselines": [{"lineY": 0, "lineHeight": 49.2}],
            });
            changes.push(text.clone());
            // The small writer schema omits derived text metrics. Exercise the
            // native converter with the measured fields present in a real FIG.
            let doc = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), Vec::new()).unwrap();
            let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
            assert!(style.line_height_auto);
            assert_eq!(style.line_box_baseline, "figma-font-metrics");
            text["derivedTextData"]["layoutSize"]["y"] = json!(30);
            assert!(!has_fig_automatic_line_height(&text, 30.));
            changes.pop();
            changes.push(text);
            let explicit = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), Vec::new()).unwrap();
            let explicit_style = node_of(&explicit, 1, 2).text_style.as_ref().unwrap();
            assert!(!explicit_style.line_height_auto);
            assert_eq!(explicit_style.line_box_baseline, "figma-pixel-leading");
        }

        #[test]
        fn text_node_level_style_maps() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "hello"});
            text["fontSize"] = json!(18);
            text["fontName"] = json!({"family": "Inter", "style": "Semi Bold"});
            text["lineHeight"] = json!({"value": 150, "units": "PERCENT"});
            text["letterSpacing"] = json!({"value": 2, "units": "PIXELS"});
            text["textAlignHorizontal"] = json!("CENTER");
            text["paragraphSpacing"] = json!(4);
            text["textCase"] = json!("UPPER");
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.text, "hello");
            assert!((n.font_size - 18.).abs() < 1e-9);
            let style = n.text_style.as_ref().unwrap();
            assert!((style.line_height - 1.5).abs() < 1e-9);
            assert_eq!(style.line_box_baseline, "figma-pixel-leading");
            assert!((style.letter_spacing - 2.).abs() < 1e-9);
            assert_eq!(style.align, "center");
            assert!((style.paragraph_spacing - 4.).abs() < 1e-9);
            assert!((style.weight - 600.).abs() < 1e-9);
            assert!(style.wrap);
            assert_eq!(style.text_case, crate::font::TextCase::Upper);
            assert_eq!(doc.schema_version, 15);
            let note = source_note(&doc, n, "figUntranslated").unwrap();
            assert!(!note.contains("textCase=UPPER"), "{note}");
            assert!(note.contains("fontName.family=Inter"), "{note}");
        }

        #[test]
        fn balance_wrap_and_ending_truncation_stay_editable_on_the_full_string() {
            let mut changes = canvas_only();
            let mut balanced = base_change("TEXT", 1, 2);
            balanced["textData"] = json!({"characters": "Alpha Delta Gamma Theta Sigma Omega"});
            balanced["fontSize"] = json!(12);
            balanced["textAutoResize"] = json!("HEIGHT");
            balanced["textWrapStyle"] = json!("BALANCE");
            changes.push(balanced);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
            assert!(style.wrap);
            assert_eq!(style.wrap_style, "balance");
            assert!(style.truncation.is_empty());
            assert!(doc.schema_version >= 37, "{}", doc.schema_version);

            let mut changes = canvas_only();
            let mut truncated = base_change("TEXT", 1, 2);
            truncated["textData"] = json!({"characters": "Parity text Esc QA"});
            truncated["fontSize"] = json!(12);
            truncated["textAutoResize"] = json!("NONE");
            truncated["textTruncation"] = json!("ENDING");
            truncated["derivedTextData"] = json!({"truncationStartIndex": 9});
            changes.push(truncated);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            let node = node_of(&doc, 1, 2);
            assert_eq!(node.text, "Parity text Esc QA");
            let style = node.text_style.as_ref().unwrap();
            assert!(style.wrap);
            assert_eq!(style.truncation, "ending");
            assert!(style.wrap_style.is_empty());
            assert!(doc.schema_version >= 37);

            let mut changes = canvas_only();
            let mut unknown = base_change("TEXT", 1, 2);
            unknown["textData"] = json!({"characters": "x"});
            unknown["textWrapStyle"] = json!("PRETTY");
            unknown["textTruncation"] = json!("MIDDLE");
            changes.push(unknown);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            let node = node_of(&doc, 1, 2);
            let style = node.text_style.as_ref().unwrap();
            assert!(style.wrap_style.is_empty());
            assert!(style.truncation.is_empty());
            let note = source_note(&doc, node, "figUntranslated").unwrap();
            assert!(note.contains("textWrapStyle=PRETTY"), "{note}");
            assert!(note.contains("textTruncation=MIDDLE"), "{note}");
        }

        #[test]
        fn absolute_line_height_divides_by_font_size() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "x"});
            text["fontSize"] = json!(20);
            text["lineHeight"] = json!({"value": 30, "units": "PIXELS"});
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
            assert!((style.line_height - 1.5).abs() < 1e-9);
        }

        #[test]
        fn per_segment_runs_carry_font_size_weight_color_decoration() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({
                "characters": "abCD", // utf16 lengths: all 1
                "characterStyleIDs": [0, 1, 1, 2],
                "styleOverrideTable": [
                    {"styleID": 1, "fontSize": 24, "fontName": {"family": "Inter", "style": "Bold"},
                     "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}}],
                     "textDecoration": "UNDERLINE", "textCase": "LOWER"},
                    {"styleID": 2, "fontSize": 10, "textDecoration": "STRIKETHROUGH"},
                ],
            });
            text["fontSize"] = json!(16);
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            let runs = &n.text_runs;
            assert_eq!(runs.len(), 2, "segments: bC (style 1), D (style 2)");
            assert_eq!(runs[0].start, 1);
            assert_eq!(runs[0].end, 3);
            assert_eq!(runs[0].font_size, Some(24.));
            assert_eq!(runs[0].weight, Some(700.));
            assert_eq!(runs[0].color.as_deref(), Some("#ff0000"));
            assert!(runs[0].underline);
            assert_eq!(runs[1].start, 3);
            assert_eq!(runs[1].end, 4);
            assert_eq!(runs[1].font_size, Some(10.));
            assert!(runs[1].strikethrough);
            assert_eq!(runs[0].text_case, Some(crate::font::TextCase::Lower));
            assert!(
                !source_note(&doc, n, "figUntranslated")
                    .is_some_and(|note| note.contains("textCase="))
            );
        }

        #[test]
        fn per_segment_line_height_and_letter_spacing_are_kept() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["fontSize"] = json!(20);
            text["textData"] = json!({
                "characters": "ab",
                "characterStyleIDs": [1, 0],
                "styleOverrideTable": [{
                    "styleID": 1,
                    "fontSize": 10,
                    "lineHeight": {"value": 20, "units": "PIXELS"},
                    "letterSpacing": {"value": 10, "units": "PERCENT"}
                }],
            });
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            let run = &n.text_runs[0];
            assert!((run.line_height.unwrap() - 2.).abs() < 1e-9);
            assert!((run.letter_spacing.unwrap() - 1.).abs() < 1e-9);
            assert!(doc.schema_version >= 21);
            assert!(
                !source_note(&doc, n, "figUntranslated")
                    .is_some_and(|note| note.contains("lineHeight") || note.contains("letterSpacing"))
            );
            let mut stale = doc.clone();
            stale.schema_version = 20;
            assert!(stale.validate().unwrap_err().contains("schema 21"));
        }

        // ---------------- prototype ----------------

        #[test]
        fn two_flow_starts_and_instant_click_navigate_are_playable() {
            let changes = vec![
                json!({
                    "guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1",
                    "parentIndex": {"guid": guid(0, 0), "position": ""},
                }),
                {
                    let mut frame = base_change("FRAME", 1, 2);
                    frame["name"] = json!("Frame 2");
                    frame["size"] = json!({"x": 125.0, "y": 100.0});
                    frame["parentIndex"]["position"] = json!("!");
                    frame["prototypeStartingPoint"] = json!({"name": "Details QA", "description": "", "position": "!"});
                    frame["prototypeInteractions"] = json!([{
                        "event": {"interactionType": "ON_CLICK"},
                        "actions": [{
                            "transitionNodeID": guid(1, 3),
                            "connectionType": "INTERNAL_NODE",
                            "navigationType": "NAVIGATE",
                            "transitionType": "INSTANT_TRANSITION",
                            "transitionDuration": 0.0
                        }]
                    }]);
                    frame
                },
                {
                    let mut frame = base_change("FRAME", 1, 3);
                    frame["name"] = json!("Frame 3");
                    frame["size"] = json!({"x": 100.0, "y": 80.0});
                    frame["parentIndex"]["position"] = json!("\"");
                    frame["prototypeStartingPoint"] = json!({"name": "Flow 1", "description": "", "position": "\""});
                    frame
                },
            ];
            let doc = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), Vec::new()).unwrap();
            assert!(doc.validate().is_ok(), "{:?}", doc.validate());
            let flows = doc.prototype.as_ref().unwrap().flows.as_ref().unwrap();
            assert_eq!(flows[0].name, "Details QA");
            assert_eq!(flows[0].start_node, "fig-1-2");
            assert_eq!(flows[1].name, "Flow 1");
            assert_eq!(flows[1].start_node, "fig-1-3");
            let click = &doc.prototype.as_ref().unwrap().interactions["fig-1-2"][0];
            assert_eq!(click.trigger, "click");
            assert_eq!(click.actions[0].target.as_deref(), Some("fig-1-3"));
            assert_eq!(click.actions[0].transition_style.as_deref(), Some("none"));
            assert!(doc.schema_version >= 35);
            assert!(source_note(&doc, node_of(&doc, 1, 2), "prototypeFlow").is_none());
            let encoded = crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
            let reopened = crate::binfmt::decode(&encoded).unwrap();
            assert_eq!(reopened.prototype, doc.prototype);
            assert_eq!(reopened.nodes["fig-1-2"].width, 125.);
            assert_eq!(reopened.nodes["fig-1-3"].height, 80.);
        }

        #[test]
        fn prototype_interactions_bind_with_schema_field_names() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["prototypeInteractions"] = json!([
                {"event": {"interactionType": "ON_CLICK"},
                 "actions": [{"transitionNodeID": {"sessionID": 1, "localID": 9},
                              "navigationType": "NAVIGATE", "transitionType": "DISSOLVE",
                              "transitionDuration": 0.3}]},
                {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [], "isDeleted": true},
            ]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            let binding = source_note(&doc, node_of(&doc, 1, 2), "prototypeFlow")
                .expect("prototypeFlow binding");
            let flows: Vec<Value> = serde_json::from_str(binding).unwrap();
            assert_eq!(flows.len(), 1, "deleted interactions are skipped");
            assert_eq!(flows[0]["trigger"], "ON_CLICK");
            assert_eq!(flows[0]["destinationId"], "fig-1-9");
            assert_eq!(flows[0]["navigation"], "NAVIGATE");
            assert_eq!(flows[0]["transition"], "DISSOLVE");
            assert!((flows[0]["duration"].as_f64().unwrap() - 0.3).abs() < 1e-6);
        }

        // ---------------- transform ----------------

        #[test]
        fn horizontal_flip_passes_through_the_matrix() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["size"] = json!({"x": 40, "y": 20});
            rect["transform"] = json!({
                "m00": -1, "m01": 0, "m02": 100,
                "m10": 0, "m11": 1, "m12": 50,
            });
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            // flip preserved: [-1, 0, 0, 1, 100, 50] — the old AABB path
            // rewrote this into a 180° rotation
            assert_eq!(n.transform.0, [-1., 0., 0., 1., 100., 50.]);
            assert!((n.width - 40.).abs() < 1e-9);
            assert!((n.height - 20.).abs() < 1e-9);
        }

        #[test]
        fn rotation_passes_through_without_aabb_rescaling() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["size"] = json!({"x": 40, "y": 20});
            // 90° CCW rotation about the node origin + translation
            rect["transform"] = json!({
                "m00": 0, "m01": -1, "m02": 200,
                "m10": 1, "m11": 0, "m12": 30,
            });
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.transform.0, [0., 1., -1., 0., 200., 30.]);
            assert!((n.width - 40.).abs() < 1e-9);
            assert!((n.height - 20.).abs() < 1e-9);
        }

        // ---------------- components ----------------

        #[test]
        fn symbol_maps_to_frame_with_component_binding() {
            let mut changes = canvas_only();
            let mut symbol = base_change("SYMBOL", 1, 2);
            symbol["size"] = json!({"x": 100, "y": 60});
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            changes.extend([symbol, child]);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(
                n.kind, "frame",
                "SYMBOL is a component frame, not a bare group"
            );
            assert!(n.component.is_some());
            assert_eq!(
                source_note(&doc, n, "symbolID"),
                Some("fig-1-2")
            );
            assert_eq!(n.children, vec!["fig-1-3".to_string()]);
        }

        #[test]
        fn instance_maps_to_frame_with_component_id_and_overrides() {
            let mut changes = canvas_only();
            changes.push(base_change("SYMBOL", 1, 2));
            let mut label = base_change("TEXT", 1, 3);
            label["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            label["textData"] = json!({"characters": "Label"});
            changes.push(label);
            let mut instance = base_change("INSTANCE", 1, 5);
            instance["symbolData"] = json!({
                "symbolID": {"sessionID": 1, "localID": 2},
                "symbolOverrides": [
                    {"overrideKey": {"sessionID": 1, "localID": 3},
                     "fillPaints": [{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 1., "a": 1.}}],
                     "fontSize": 12},
                ],
            });
            changes.push(instance);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 5);
            assert_eq!(n.kind, "frame");
            let instance = n.instance.as_ref().expect("instance");
            assert_eq!(instance.component_id, "fig-1-2");
            let fields = instance.overrides.get("fig-1-3").expect("override entry");
            // fillPaints translated to a kernel paint, fontSize kept raw
            let paints = fields.get("fills").and_then(Value::as_array).unwrap();
            assert_eq!(paints[0]["color"], "#0000ff");
            assert_eq!(fields.get("fontSize"), Some(&json!(12.)));
        }

        // ---------------- pages / misc ----------------

        #[test]
        fn canvas_background_and_names_map() {
            let changes = vec![json!({
                "guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS",
                "name": "Home", "backgroundColor": {"r": 0.2, "g": 0.4, "b": 0.6, "a": 1.0},
                "parentIndex": {"guid": guid(0, 0), "position": ""},
            })];
            let doc = doc_with(changes).unwrap();
            assert_eq!(doc.pages.len(), 1);
            assert_eq!(doc.pages[0].name, "Home");
            assert_eq!(doc.pages[0].background, "color(srgb 0.20000000298023224 0.4000000059604645 0.6000000238418579 / 1)");
        }

        #[test]
        fn updated_and_removed_phases_merge_by_guid() {
            let mut changes = canvas_only();
            let mut created = base_change("RECTANGLE", 1, 2);
            created["name"] = json!("before");
            let mut updated = created.clone();
            updated["phase"] = json!("UPDATED");
            updated["name"] = json!("after");
            let removed = {
                let mut r = base_change("RECTANGLE", 1, 3);
                r["phase"] = json!("REMOVED");
                r
            };
            changes.extend([created, updated, removed]);
            let doc = doc_with(changes).unwrap();
            assert_eq!(node_of(&doc, 1, 2).name, "after");
            assert!(!doc.nodes.contains_key("fig-1-3"), "REMOVED deletes");
        }

        #[test]
        fn frame_clips_unless_mask_disabled() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["frameMaskDisabled"] = json!(true);
            changes.push(frame);
            changes.push(base_change("FRAME", 1, 3));
            let doc = doc_with(changes).unwrap();
            assert!(!node_of(&doc, 1, 2).clip);
            assert!(node_of(&doc, 1, 3).clip);
        }

        #[test]
        fn boolean_operation_maps_union_and_xor() {
            let mut changes = canvas_only();
            let mut op = base_change("BOOLEAN_OPERATION", 1, 2);
            op["booleanOperation"] = json!("XOR");
            changes.push(op);
            changes.push(base_change("BOOLEAN_OPERATION", 1, 3));
            for (id,parent) in [(4,2),(5,3)] {
                let mut child=base_change("RECTANGLE",1,id);
                child["parentIndex"]=json!({"guid":guid(1,parent),"position":"!"});
                changes.push(child);
            }
            let doc = doc_with(changes).unwrap();
            assert_eq!(
                node_of(&doc, 1, 2).boolean_operation,
                Some(crate::boolean::Operation::Exclude)
            );
            assert_eq!(
                node_of(&doc, 1, 3).boolean_operation,
                Some(crate::boolean::Operation::Union)
            );
        }

        #[test]
        fn star_inner_radius_reads_star_inner_scale() {
            let mut changes = canvas_only();
            let mut star = base_change("STAR", 1, 2);
            star["count"] = json!(6);
            star["starInnerScale"] = json!(0.42);
            changes.push(star);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.points, 6);
            assert!(
                (n.inner_radius - 0.42).abs() < 1e-6,
                "inner {}",
                n.inner_radius
            );
        }

        #[test]
        fn luminance_mask_maps_and_outline_reports() {
            let mut changes=canvas_only();let mut mask=base_change("ELLIPSE",1,2);
            mask["mask"]=json!(true);mask["maskType"]=json!("LUMINANCE");changes.push(mask.clone());
            let doc=doc_with(changes).unwrap();assert_eq!(node_of(&doc,1,2).mask_type.as_deref(),Some("luminance"));
            mask["maskType"]=json!("OUTLINE");let mut changes=canvas_only();changes.push(mask);
            assert_eq!(node_of(&doc_with(changes).unwrap(),1,2).mask_type.as_deref(),Some("outline"));
        }

        #[test]
        fn layout_import_survives_document_validation() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 300, "y": 200});
            frame["stackMode"] = json!("VERTICAL");
            frame["stackSpacing"] = json!(8);
            let mut child = base_change("ROUNDED_RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["cornerRadius"] = json!(4);
            child["fillPaints"] =
                json!([{"type": "SOLID", "color": {"r": 0.9, "g": 0.9, "b": 0.9, "a": 1.0}}]);
            changes.extend([frame, child]);
            let doc = doc_with(changes).unwrap();
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
            assert!(doc.schema_version >= 4);
        }

        // ---------------- new node types (21 号 gap list) ----------------

        #[test]
        fn sticky_maps_to_frame_with_board_content() {
            let mut changes = canvas_only();
            let mut sticky = base_change("STICKY", 1, 2);
            sticky["fillPaints"] =
                json!([{"type": "SOLID", "color": {"r": 1., "g": 0.9, "b": 0.2, "a": 1.}}]);
            sticky["textData"] = json!({"characters": "remember"});
            sticky["fontSize"] = json!(18);
            changes.push(sticky);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.kind, "frame");
            let board = n.board.as_ref().expect("board");
            assert_eq!(board.kind, "sticky");
            assert_eq!(n.text, "remember");
            assert!((n.font_size - 18.).abs() < 1e-9);
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
            assert!(doc.schema_version >= 10);
        }

        #[test]
        fn sticky_imports_per_segment_runs_from_style_table() {
            // Multi-style sticky: "big small" with per-segment fontSize and
            // color via characterStyleIDs + styleOverrideTable; segments
            // without style data keep the whole-string fallback.
            let mut changes = canvas_only();
            let mut sticky = base_change("STICKY", 1, 2);
            sticky["textData"] = json!({
                "characters": "big small",
                "characterStyleIDs": [0, 0, 0, 1, 1, 1, 1, 1, 1],
                "styleOverrideTable": [
                    {"styleID": 1, "fontSize": 24,
                     "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}}],
                     "textDecoration": "UNDERLINE"}
                ]
            });
            changes.push(sticky);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.board.as_ref().unwrap().kind, "sticky");
            assert_eq!(n.text, "big small");
            let runs = &n.text_runs;
            assert_eq!(runs.len(), 1, "only the styled segment becomes a run");
            assert_eq!((runs[0].start, runs[0].end), (3, 9));
            assert_eq!(runs[0].font_size, Some(24.));
            assert_eq!(runs[0].color.as_deref(), Some("#ff0000"));
            assert!(runs[0].underline);
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

            // Fallback: no style table at all → whole-string, no runs.
            let mut changes = canvas_only();
            let mut plain = base_change("STICKY", 1, 2);
            plain["textData"] = json!({"characters": "plain"});
            changes.push(plain);
            let doc = doc_with(changes).unwrap();
            assert!(node_of(&doc, 1, 2).text_runs.is_empty());
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        }

        #[test]
        fn code_block_maps_language_and_characters() {
            let mut changes = canvas_only();
            let mut code = base_change("CODE_BLOCK", 1, 2);
            code["codeBlockLanguage"] = json!("PYTHON");
            code["textData"] = json!({"characters": "print(1)"});
            changes.push(code);
            let mut rust_unsupported = base_change("CODE_BLOCK", 1, 3);
            rust_unsupported["codeBlockLanguage"] = json!("CPP");
            changes.push(rust_unsupported);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.board.as_ref().unwrap().kind, "code-block");
            assert_eq!(
                n.board.as_ref().unwrap().language.as_deref(),
                Some("python")
            );
            assert_eq!(n.text, "print(1)");
            let note = source_note(&doc, node_of(&doc, 1, 3), "figUntranslated")
                .expect("unsupported language reported");
            assert!(note.contains("codeBlockLanguage=CPP"), "{note}");
        }

        #[test]
        fn shape_with_text_maps_supported_shapes_and_rejects_the_rest() {
            let mut changes = canvas_only();
            let mut shape = base_change("SHAPE_WITH_TEXT", 1, 2);
            shape["shapeWithTextType"] = json!("DIAMOND");
            shape["textData"] = json!({"characters": "decision"});
            changes.push(shape);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.board.as_ref().unwrap().kind, "shape-whiteboard-diamond");
            assert_eq!(n.text, "decision");
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

            // unsupported shape variants reject by name with the payload
            let mut changes = canvas_only();
            let mut bad = base_change("SHAPE_WITH_TEXT", 1, 2);
            bad["shapeWithTextType"] = json!("PARALLELOGRAM_RIGHT");
            changes.push(bad);
            let err = doc_with(changes).unwrap_err();
            match err {
                Error::Unsupported(msg) => assert!(msg.contains("PARALLELOGRAM_RIGHT"), "{msg}"),
                other => panic!("{other:?}"),
            }
        }

        #[test]
        fn table_maps_dimensions_and_cells_and_rejects_oversized() {
            let mut changes = canvas_only();
            let mut table = base_change("TABLE", 1, 2);
            table["size"] = json!({"x": 400, "y": 300});
            table["tableRowHeights"] = json!({"entries": [
                {"id": guid(1, 30), "size": 40.},
                {"id": guid(1, 31), "size": 40.},
            ]});
            table["tableColumnWidths"] = json!({"entries": [
                {"id": guid(1, 32), "size": 100.},
                {"id": guid(1, 33), "size": 100.},
                {"id": guid(1, 34), "size": 100.},
            ]});
            let mut cell = base_change("TABLE_CELL", 1, 3);
            cell["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            cell["textData"] = json!({"characters": "A1"});
            changes.extend([table, cell]);
            let doc = doc_with(changes).unwrap();
            let board = node_of(&doc, 1, 2).board.as_ref().unwrap();
            assert_eq!(board.kind, "table");
            assert_eq!(board.rows, Some(2));
            assert_eq!(board.columns, Some(3));
            assert_eq!(node_of(&doc, 1, 2).children, vec!["fig-1-3".to_string()]);
            assert_eq!(node_of(&doc, 1, 3).kind, "text");
            assert_eq!(node_of(&doc, 1, 3).text, "A1");
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

            // a 60-row table exceeds the kernel budget and rejects by name
            let mut changes = canvas_only();
            let mut huge = base_change("TABLE", 1, 2);
            let rows: Vec<Value> = (0..60)
                .map(|i| json!({"id": guid(2, i), "size": 20.}))
                .collect();
            huge["tableRowHeights"] = json!({"entries": rows});
            huge["tableColumnWidths"] = json!({"entries": [{"id": guid(2, 99), "size": 50.}]});
            changes.push(huge);
            let err = doc_with(changes).unwrap_err();
            match err {
                Error::Unsupported(msg) => assert!(msg.contains("TABLE"), "{msg}"),
                other => panic!("{other:?}"),
            }
        }

        #[test]
        fn connector_maps_endpoints_and_line_style() {
            let mut changes = canvas_only();
            // connector endpoints reference real nodes (kernel validate
            // requires attached endpoints to exist and carry an anchor)
            let mut left = base_change("RECTANGLE", 1, 5);
            left["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
            let mut right = base_change("RECTANGLE", 1, 6);
            right["parentIndex"] = json!({"guid": guid(0, 1), "position": "\""});
            let mut connector = base_change("CONNECTOR", 1, 2);
            connector["parentIndex"] = json!({"guid": guid(0, 1), "position": "#"});
            connector["connectorStart"] = json!({
                "endpointNodeID": {"sessionID": 1, "localID": 5},
                "position": {"x": 10., "y": 20.},
                "magnet": "TOP"
            });
            connector["connectorEnd"] = json!({
                "endpointNodeID": {"sessionID": 1, "localID": 6},
                "position": {"x": 110., "y": 140.},
                "magnet": "RIGHT"
            });
            connector["connectorLineStyle"] = json!("ELBOWED");
            changes.extend([left, right, connector]);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.kind, "vector");
            assert!(
                n.bindings.is_empty(),
                "exact magnet edges map without degradation notes"
            );
            let c = n.connector.as_ref().expect("connector");
            assert_eq!(c.style, "elbow");
            assert_eq!(c.from.node_id.as_deref(), Some("fig-1-5"));
            assert!((c.from.point.x - 10.).abs() < 1e-9);
            assert_eq!(c.to.node_id.as_deref(), Some("fig-1-6"));
            assert!((c.to.point.y - 140.).abs() < 1e-9);
            // magnet edges map onto the unit-side anchors
            let top = c.from.anchor.expect("attached endpoint anchor");
            assert!((top.x - 0.5).abs() < 1e-9 && (top.y - 0.).abs() < 1e-9);
            let side = c.to.anchor.expect("attached endpoint anchor");
            assert!((side.x - 1.).abs() < 1e-9 && (side.y - 0.5).abs() < 1e-9);
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
            assert!(doc.schema_version >= 10);
        }

        #[test]
        fn auto_magnet_connector_approximates_center_with_a_note() {
            let mut changes = canvas_only();
            let mut left = base_change("RECTANGLE", 1, 5);
            left["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
            let mut connector = base_change("CONNECTOR", 1, 2);
            connector["parentIndex"] = json!({"guid": guid(0, 1), "position": "#"});
            connector["connectorStart"] = json!({
                "endpointNodeID": {"sessionID": 1, "localID": 5},
                "position": {"x": 0., "y": 0.},
                "magnet": "AUTO"
            });
            connector["connectorEnd"] = json!({"position": {"x": 50., "y": 50.}});
            changes.extend([left, connector]);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            let c = n.connector.as_ref().unwrap();
            let anchor = c.from.anchor.unwrap();
            assert!((anchor.x - 0.5).abs() < 1e-9 && (anchor.y - 0.5).abs() < 1e-9);
            let note = source_note(&doc, n, "figUntranslated").unwrap();
            assert!(note.contains("connectorMagnet=AUTO->center"), "{note}");
        }

        #[test]
        fn curved_connector_degrades_with_a_note() {
            let mut changes = canvas_only();
            let mut connector = base_change("CONNECTOR", 1, 2);
            connector["connectorStart"] = json!({"position": {"x": 0., "y": 0.}});
            connector["connectorEnd"] = json!({"position": {"x": 50., "y": 50.}});
            connector["connectorLineStyle"] = json!("CURVED");
            changes.push(connector);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.connector.as_ref().unwrap().style, "straight");
            let note = source_note(&doc, n, "figUntranslated").unwrap();
            assert!(note.contains("connectorLineStyle=CURVED"), "{note}");
        }

        // ---------------- paint gap closures ----------------

        #[test]
        fn gradient_transform_maps_onto_paint_transform() {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["fillPaints"] = json!([{
                "type": "GRADIENT_LINEAR",
                "stops": [
                    {"position": 0., "color": {"r": 0., "g": 0., "b": 0., "a": 1.}},
                    {"position": 1., "color": {"r": 1., "g": 1., "b": 1., "a": 1.}},
                ],
                "transform": {"m00": 0.7, "m01": -0.3, "m02": 0.2,
                               "m10": 0.3, "m11": 0.7, "m12": -0.1},
            }]);
            changes.push(rect);
            let doc = doc_with(changes).unwrap();
            let paint = &node_of(&doc, 1, 2).fills[0];
            assert_eq!(paint.kind, "linear");
            let t = paint.transform.expect("gradient transform");
            // The authored matrix sends the UV origin and its two basis
            // points to these gradient coordinates. Paint maps them back.
            for ((gx, gy), (u, v)) in [
                ((0.2, -0.1), (0., 0.)),
                ((0.9, 0.2), (1., 0.)),
                ((-0.1, 0.6), (0., 1.)),
            ] {
                let point = t.point(crate::math::Point::new(gx, gy));
                assert!((point.x - u).abs() < 1e-6 && (point.y - v).abs() < 1e-6, "{point:?}");
            }
        }

        #[test]
        fn image_scale_mode_maps_fill_and_fit() {
            let mut changes=canvas_only();
            let mut image=base_change("RECTANGLE",1,2);
            image["fillPaints"]=json!([{"type":"IMAGE","image":{"dataRef":"missing-ref"},"imageScaleMode":"FILL"}]);
            changes.push(image);
            assert!(doc_with(changes).unwrap_err().to_string().contains("image resource missing"));
        }

        #[test]
        fn tile_authored_tiling_parameters_map() {
            let importer=FigImporter {display_p3:false,images:BTreeMap::from([("test".into(),vec![137])]),kiwi_blobs:vec![]};
            let value=json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","spacing":96.,"scale":2.5,"rotation":90.,"horizontalAlignment":"CENTER","verticalAlignment":"END"}]});
            importer.validate_record(&value).expect("authored tile parameters stay in range");
            let mut notes=Vec::new();
            let paint=importer.paint(&value["fillPaints"][0], &mut notes).unwrap();
            let tile=paint.tile.expect("tile");
            assert_eq!(tile.spacing, [96., 96.]);
            assert_eq!(tile.scale, 2.5);
            assert_eq!(tile.rotation, 90.);
            assert_eq!(tile.alignment, ["center".to_string(), "end".to_string()]);
            assert_eq!(tile.size, [0., 0.]);
            assert!(notes.is_empty(), "{notes:?}");
            let invalid=json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","scale":0.}]});
            assert!(importer.validate_record(&invalid).unwrap_err().to_string().contains("out of range"));
            let unknown=json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","horizontalAlignment":"SPACE"}]});
            assert!(importer.validate_record(&unknown).unwrap_err().to_string().contains("not supported"));
            let partial=json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","spacing":9.,"patternSpacing":{"x":2.}}]});
            importer.validate_record(&partial).expect("partial patternSpacing");
            let partial_paint=importer.paint(&partial["fillPaints"][0], &mut Vec::new()).unwrap();
            assert_eq!(partial_paint.tile.unwrap().spacing, [2., 0.]);
            let textual=json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","scale":"2.5"}]});
            assert!(importer.validate_record(&textual).unwrap_err().to_string().contains("not a finite number"));
        }

        #[test]
        fn unknown_pattern_tile_type_is_reported_not_guessed() {
            // canvas_with serializes enum members strictly from the schema,
            // so the unknown-member path is exercised through the importer
            // directly.
            let importer = FigImporter {
                display_p3: false,
                images: BTreeMap::new(),
                kiwi_blobs: vec![],
            };
            let mut notes = Vec::new();
            let paint = importer
                .paint(
                    &json!({
                        "type":"IMAGE","image":{"dataRef":"missing-ref"},
                        "imageScaleMode":"TILE","patternTileType":"HEXAGONAL_MYSTIC"
                    }),
                    &mut notes,
                )
                .unwrap();
            let tile = paint.tile.as_ref().unwrap();
            assert_eq!(tile.mode, crate::pattern_fill::GRID);
            assert!(
                notes
                    .iter()
                    .any(|s| s.contains("patternTileType=HEXAGONAL_MYSTIC")),
                "{notes:?}"
            );
        }

        #[test]
        fn text_case_full_enum_maps() {
            let importer = FigImporter {
                display_p3: false,
                images: BTreeMap::new(),
                kiwi_blobs: vec![],
            };
            let cases = [
                ("TITLE", crate::font::TextCase::Title),
                ("SMALL_CAPS", crate::font::TextCase::SmallCaps),
                ("SMALL_CAPS_FORCED", crate::font::TextCase::SmallCapsForced),
            ];
            for (wire, want) in cases {
                let mut node = crate::facet::sample_node("n", "text");
                let mut notes = Vec::new();
                importer.import_text(&mut node, &json!({"textCase":wire}), &mut notes);
                assert_eq!(
                    node.text_style.as_ref().unwrap().text_case,
                    want,
                    "wire {wire}"
                );
                assert!(!notes.iter().any(|s| s.contains("textCase")), "{notes:?}");
            }
            // unknown members keep the historical report
            let mut node = crate::facet::sample_node("n", "text");
            let mut notes = Vec::new();
            importer.import_text(&mut node, &json!({"textCase":"WELSH"}), &mut notes);
            assert!(
                notes.iter().any(|s| s.contains("textCase=WELSH")),
                "{notes:?}"
            );
        }

        #[test]
        fn native_image_filters_use_shader_domain_values() {
            let importer = FigImporter {
                display_p3: false,
                images: BTreeMap::new(),
                kiwi_blobs: vec![],
            };
            let mut untranslated = Vec::new();
            let paint=importer.paint(&json!({"type":"IMAGE","paintFilter":{
                "contrast":-0.09300000220537186,"vibrance":0.4699999988079071,"exposure":0.23000000417232513
            }}),&mut untranslated).unwrap();
            let adjust = paint.adjust.unwrap();
            assert_eq!(adjust.contrast, -0.09300000220537186);
            assert_eq!(adjust.color, 0.4699999988079071);
            assert_eq!(adjust.exposure, 0.23000000417232513);
            assert!(untranslated.is_empty());
            // detail/vignette/brightness are kiwi PaintFilterMessage members
            // (ordinals 3/6/10): carried into ImageAdjust even though the
            // ported shader math does not consume them yet.
            let carried=importer.paint(&json!({"type":"IMAGE","filterColorAdjust":{"exposure":0,"vignette":0.2,"detail":-0.3,"brightness":0.1}}),&mut untranslated).unwrap();
            let adjust = carried.adjust.expect("carried-only fields preserved");
            assert_eq!(adjust.vignette, 0.2);
            assert_eq!(adjust.detail, -0.3);
            assert_eq!(adjust.brightness, 0.1);
            assert!(
                untranslated.iter().all(|s| !s.contains("vignette")
                    && !s.contains("detail")
                    && !s.contains("brightness")),
                "{untranslated:?}"
            );
        }

        #[test]
        fn effect_blend_mode_reported_and_shadow_behind_node_carried() {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["effects"] = json!([
                {"type": "DROP_SHADOW", "radius": 4, "visible": true,
                 "blendMode": "MULTIPLY", "showShadowBehindNode": true},
            ]);
            let mut plain = base_change("FRAME", 1, 3);
            plain["effects"] = json!([
                {"type": "DROP_SHADOW", "radius": 4, "visible": true},
            ]);
            changes.push(frame);
            changes.push(plain);
            let doc = doc_with(changes).unwrap();
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.effects.len(), 1);
            assert_eq!(n.effects[0].show_shadow_behind_node, Some(true));
            assert_eq!(n.effects[0].blend, "multiply");
            assert!(source_note(&doc, n, "figUntranslated").is_none());
            assert_eq!(node_of(&doc, 1, 3).effects[0].show_shadow_behind_node, Some(false));
            assert_eq!(node_of(&doc, 1, 3).effects[0].blend, "normal");
        }

        // ---------------- text variants ----------------

        #[test]
        fn open_type_features_and_variations_map() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "fi"});
            text["toggledOnOTFeatures"] = json!(["LIGA", "CALT"]);
            text["toggledOffOTFeatures"] = json!(["DLIG"]);
            // 'wght' (0x77676874) stays reserved; 'slnt' (0x736c6e74) maps
            text["fontVariations"] = json!([
                {"axisTag": 0x77676874, "value": 700.},
                {"axisTag": 0x736c6e74, "value": -8.},
            ]);
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
            assert_eq!(style.features, vec!["liga", "calt", "-dlig"]);
            assert_eq!(style.variations.len(), 1);
            assert_eq!(style.variations[0].tag, "slnt");
            assert!((style.variations[0].value + 8.).abs() < 1e-9);
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        }

        #[test]
        fn text_align_vertical_maps_onto_schema20() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "Hi"});
            text["textAlignVertical"] = json!("CENTER");
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            assert_eq!(
                node_of(&doc, 1, 2).text_style.as_ref().unwrap().vertical_align,
                "center"
            );
            assert!(doc.schema_version >= 20, "{}", doc.schema_version);
            assert!(source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_none());

            let mut bottom = canvas_only();
            let mut lower = base_change("TEXT", 1, 2);
            lower["textData"] = json!({"characters": "Hi"});
            lower["textAlignVertical"] = json!("BOTTOM");
            bottom.push(lower);
            assert_eq!(
                node_of(&doc_with(bottom).unwrap(), 1, 2)
                    .text_style
                    .as_ref()
                    .unwrap()
                    .vertical_align,
                "bottom"
            );
        }

        #[test]
        fn rust_code_block_language_maps() {
            let mut changes = canvas_only();
            let mut code = base_change("CODE_BLOCK", 1, 2);
            code["codeBlockLanguage"] = json!("RUST");
            code["textData"] = json!({"characters": "fn main() {}"});
            changes.push(code);
            let doc = doc_with(changes).unwrap();
            assert_eq!(
                node_of(&doc, 1, 2).board.as_ref().unwrap().language.as_deref(),
                Some("rust")
            );
            assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        }

        #[test]
        fn node_level_decoration_covers_plain_text() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["textData"] = json!({"characters": "note"});
            text["textDecoration"] = json!("UNDERLINE");
            changes.push(text);
            let doc = doc_with(changes).unwrap();
            let runs = &node_of(&doc, 1, 2).text_runs;
            assert_eq!(runs.len(), 1);
            assert_eq!(runs[0].start, 0);
            assert_eq!(runs[0].end, 4);
            assert!(runs[0].underline);
            assert!(!source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_some());
        }

        // ---------------- component properties (21 号 P2-14) ----------------

        #[test]
        fn symbol_component_key_and_prop_defs_map() {
            let mut changes=canvas_only();let mut symbol=base_change("SYMBOL",1,2);
            symbol["componentPropDefs"]=json!([{"id":guid(1,8),"name":"Shown","type":"BOOL","initialValue":{"boolValue":true}}]);
            changes.push(symbol);
            let doc=doc_with(changes).unwrap();
            let property=&node_of(&doc,1,2).component.as_ref().unwrap().properties["fig-1-8"];
            assert_eq!(property.name,"Shown");assert_eq!(property.default_value,json!(true));
            assert!(property.unbound,"an unbound definition is preserved without inventing a target");
        }

        #[test]
        fn instance_prop_assignments_map_to_property_values() {
            let mut changes=canvas_only();changes.push(base_change("SYMBOL",1,2));
            let mut instance=base_change("INSTANCE",1,5);
            instance["symbolData"]=json!({"symbolID":guid(1,2)});
            instance["componentPropAssignments"]=json!([{"defID":guid(1,8),"value":{"boolValue":true}}]);
            changes.push(instance);
            let doc = doc_with(changes).unwrap();
            assert!(node_of(&doc, 1, 5).instance.is_some());
            let notes = doc
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("figDocument"))
                .and_then(|receipt| receipt.get("notes"))
                .and_then(Value::as_array)
                .map(|notes| notes.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            assert!(
                notes.contains("property assignment fig-1-8"),
                "unknown assignments are reported, not a whole-file reject: {notes}"
            );
        }

        // ---------------- issue #1526 fidelity regressions ----------------

        #[test]
        fn image_crop_transform_inverts_node_to_uv_and_renders_cropped_quadrant() {
            // Build a 2x2 PNG with distinct RGB quadrants:
            // (0,0)=red, (1,0)=green, (0,1)=blue, (1,1)=yellow.
            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, 2, 2);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().unwrap();
                writer
                    .write_image_data(&[
                        255, 0, 0, 255, 0, 255, 0, 255, // top row
                        0, 0, 255, 255, 255, 255, 0, 255, // bottom row
                    ])
                    .unwrap();
            }
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["size"] = json!({"x": 20., "y": 20.});
            // Figma's CROP transform maps normalized node [0,1]^2 -> image UV [0.5..1.0, 0.5..1.0] (yellow quadrant).
            rect["fillPaints"] = json!([{
                "type": "IMAGE",
                "image": {"dataRef": "quad-ref"},
                "imageScaleMode": "CROP",
                "transform": {"m00": 0.5, "m01": 0.0, "m02": 0.5,
                              "m10": 0.0, "m11": 0.5, "m12": 0.5}
            }]);
            changes.push(rect);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::from([("quad-ref".into(), png_bytes)]),
                Vec::new(),
            )
            .unwrap();
            doc.validate().unwrap();
            let paint = &node_of(&doc, 1, 2).fills[0];
            assert_eq!(paint.fit, "stretch");
            let inv = paint.transform.expect("inverted UV->node transform");
            assert!((inv.0[0] - 2.0).abs() < 1e-6);
            assert!((inv.0[3] - 2.0).abs() < 1e-6);
            assert!((inv.0[4] + 1.0).abs() < 1e-6);
            assert!((inv.0[5] + 1.0).abs() < 1e-6);

            let mut engine = crate::Engine::new();
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
                "pageId": doc.pages[0].id,
                "width": 20,
                "height": 20,
                "transparent": true,
                "view": {"x": 0, "y": 0, "zoom": 1}
            }))
            .unwrap();
            let rgba = engine.render(&opts).unwrap();
            let center = &rgba[(10 * 20 + 10) * 4..(10 * 20 + 10) * 4 + 4];
            assert_eq!(center, &[255, 255, 0, 255], "cropped bottom-right quadrant must be yellow");
            let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
            engine.load_document(&serde_json::to_string(&reopened).unwrap()).unwrap();
            let options = crate::renderer::RenderOptions { page_id: reopened.pages[0].id.clone(), ..opts };
            assert_eq!(engine.render(&options).unwrap(), rgba, "the entire cropped region survives .fig export");
        }

        #[test]
        fn show_shadow_behind_node_knocks_out_translucent_interior_only_when_false() {
            let make_doc = |behind: Option<bool>| {
                let mut changes = canvas_only();
                let mut rect = base_change("RECTANGLE", 1, 2);
                rect["size"] = json!({"x": 40., "y": 40.});
                rect["fillPaints"] = json!([{
                    "type": "SOLID",
                    "color": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 0.2}
                }]);
                let mut fx = json!({
                    "type": "DROP_SHADOW",
                    "color": {"r": 0.0, "g": 0.0, "b": 0.0, "a": 0.8},
                    "offset": {"x": 0.0, "y": 0.0},
                    "radius": 8.0,
                    "spread": 0.0,
                    "visible": true
                });
                if let Some(flag) = behind {
                    fx["showShadowBehindNode"] = json!(flag);
                }
                rect["effects"] = json!([fx]);
                changes.push(rect);
                doc_with(changes).unwrap()
            };

            let render_center = |doc: &Document| -> [u8; 4] {
                doc.validate().unwrap();
                let mut engine = crate::Engine::new();
                engine
                    .load_document(&serde_json::to_string(doc).unwrap())
                    .unwrap();
                let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
                    "pageId": doc.pages[0].id,
                    "width": 60,
                    "height": 60,
                    "transparent": true,
                    "view": {"x": 10, "y": 10, "zoom": 1}
                }))
                .unwrap();
                let rgba = engine.render(&opts).unwrap();
                let idx = (30 * 60 + 30) * 4;
                [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
            };

            let knocked_doc = make_doc(Some(false));
            let behind_doc = make_doc(Some(true));
            let default_fig_doc = make_doc(None);
            assert_eq!(node_of(&default_fig_doc, 1, 2).effects[0].show_shadow_behind_node, Some(false));

            let knocked_px = render_center(&knocked_doc);
            let behind_px = render_center(&behind_doc);
            let default_px = render_center(&default_fig_doc);
            assert_eq!(knocked_px, default_px, "FIG default omits showShadowBehindNode => false");
            // Knocked-out center should only have the 20% white fill (~alpha 51, bright RGB ~255),
            // whereas showShadowBehindNode=true composites 20% white over the dark black shadow (~[155,155,155,84])!
            assert!(
                knocked_px[3] <= 55 && knocked_px[0] >= 250,
                "expected pure 20% white fill when shadow is knocked out, got {knocked_px:?}"
            );
            assert!(
                behind_px[3] >= 75 && behind_px[0] < 180,
                "expected dark shadow visible behind translucent fill when showShadowBehindNode=true, got {behind_px:?}"
            );
        }

        #[test]
        fn noise_effects_and_per_effect_blend_modes_import_and_render() {
            let importer = FigImporter {
                display_p3: false,
                images: BTreeMap::new(),
                kiwi_blobs: vec![],
            };
            let raw = json!({
                "type": "RECTANGLE",
                "size": {"x": 32., "y": 32.},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0.5, "g": 0.5, "b": 0.5, "a": 1.0}}],
                "effects": [
                    {
                        "type": "NOISE",
                        "noiseType": "DUOTONE",
                        "density": 0.75,
                        "noiseSize": {"x": 2.0, "y": 2.0},
                        "opacity": 0.15,
                        "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 0.8},
                        "secondaryColor": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.9},
                        "blendMode": "OVERLAY",
                        "seed": 42,
                        "visible": true
                    },
                    {
                        "type": "DROP_SHADOW",
                        "color": {"r": 0.8, "g": 0.2, "b": 0.1, "a": 0.9},
                        "offset": {"x": 4.0, "y": 4.0},
                        "radius": 2.0,
                        "blendMode": "PLUS_DARKER",
                        "showShadowBehindNode": false,
                        "visible": true
                    }
                ]
            });
            importer.validate_record(&raw).unwrap();
            let canvas = json!({
                "nodeChanges": [
                    {"guid": guid(0, 0), "type": "DOCUMENT"},
                    {"guid": guid(0, 1), "type": "CANVAS", "name": "Page 1",
                     "parentIndex": {"guid": guid(0, 0), "position": "!"}},
                    {
                        "guid": guid(1, 2),
                        "type": "RECTANGLE",
                        "name": "Noisy",
                        "parentIndex": {"guid": guid(0, 1), "position": "!"},
                        "size": {"x": 32., "y": 32.},
                        "fillPaints": raw["fillPaints"],
                        "effects": raw["effects"]
                    }
                ]
            });
            let doc = document_from_canvas(&canvas, BTreeMap::new(), Vec::new()).unwrap();
            doc.validate().unwrap();
            assert!(doc.schema_version >= 13);
            let n = node_of(&doc, 1, 2);
            assert_eq!(n.effects.len(), 2);
            assert_eq!(n.effects[0].kind, "noise");
            assert_eq!(n.effects[0].blend, "overlay");
            assert!((n.effects[0].opacity - 0.8).abs() < 1e-6);
            let np = n.effects[0].noise.as_ref().expect("noise params");
            assert_eq!(np.mode, "duotone");
            assert!((np.density - 0.75).abs() < 1e-6);
            assert_eq!(np.noise_size, [2.0, 2.0]);
            assert!(np.secondary_color.is_some());
            assert_eq!(np.seed, Some(42));
            assert_eq!(n.effects[1].kind, "shadow");
            assert_eq!(n.effects[1].blend, "linear-burn");

            let mut engine = crate::Engine::new();
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
                "pageId": doc.pages[0].id,
                "width": 44,
                "height": 44,
                "transparent": false,
                "view": {"x": 2, "y": 2, "zoom": 1}
            }))
            .unwrap();
            let rgba = engine.render(&opts).unwrap();
            // Interior pixels across the 32x32 shape should vary due to 75% duotone overlay noise.
            let mut unique = std::collections::BTreeSet::new();
            for y in 6..26 {
                for x in 6..26 {
                    let i = (y * 44 + x) * 4;
                    unique.insert([rgba[i], rgba[i + 1], rgba[i + 2]]);
                }
            }
            assert!(unique.len() > 3, "duotone noise must modulate interior pixels: {unique:?}");
        }

        #[test]
        fn mixed_runs_inherit_base_text_decoration_and_preserve_explicit_none() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            // "AB CD EF":
            // "AB" -> styleID 0 (gap, inherits UNDERLINE)
            // " CD " -> styleID 1 (bold override without textDecoration, inherits UNDERLINE)
            // "EF" -> styleID 2 (explicit textDecoration: "NONE", clears underline)
            text["textDecoration"] = json!("UNDERLINE");
            text["textData"] = json!({
                "characters": "AB CD EF",
                "characterStyleIDs": [0, 0, 1, 1, 1, 1, 2, 2],
                "styleOverrideTable": [
                    {"styleID": 1, "fontName": {"family": "Inter", "style": "Bold", "postscript": "Inter-Bold"}},
                    {"styleID": 2, "textDecoration": "NONE", "fontSize": 18.0}
                ]
            });
            changes.push(text);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            doc.validate().unwrap();
            let runs = &node_of(&doc, 1, 2).text_runs;
            assert_eq!(runs.len(), 3, "{runs:?}");
            assert_eq!((runs[0].start, runs[0].end, runs[0].underline), (0, 2, true));
            assert_eq!((runs[1].start, runs[1].end, runs[1].underline, runs[1].weight), (2, 6, true, Some(700.0)));
            assert_eq!((runs[2].start, runs[2].end, runs[2].underline, runs[2].font_size), (6, 8, false, Some(18.0)));
        }

        #[test]
        fn max_lines_ending_truncation_clamps_lines_and_keeps_text_editable() {
            let mut changes = canvas_only();
            let mut text = base_change("TEXT", 1, 2);
            text["size"] = json!({"x": 60., "y": 200.});
            text["fontSize"] = json!(16.0);
            text["textAutoResize"] = json!("HEIGHT");
            text["textTruncation"] = json!("ENDING");
            text["maxLines"] = json!(2);
            text["textData"] = json!({
                "characters": "Alpha line one\nBravo line two\nCharlie line three\nDelta line four"
            });
            changes.push(text);
            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            doc.validate().unwrap();
            assert!(doc.schema_version >= 37);
            let n = node_of(&doc, 1, 2);
            assert_eq!(
                n.text,
                "Alpha line one\nBravo line two\nCharlie line three\nDelta line four"
            );
            let style = n.text_style.as_ref().unwrap();
            assert_eq!(style.truncation, "ending");
            assert_eq!(style.max_lines, Some(2));
            assert!(source_note(&doc, n, "figUntranslated").is_none());

            let mut fonts = crate::font::Fonts::new();
            fonts
                .load(
                    &std::fs::read(concat!(
                        env!("CARGO_MANIFEST_DIR"),
                        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                    ))
                    .unwrap(),
                )
                .unwrap();
            let laid_out = fonts.node_layout(n, Some(n.width)).unwrap();
            assert_eq!(laid_out.lines.len(), 2, "maxLines=2 must clamp to 2 lines");
            let mut unclamped = n.clone();
            unclamped.text_style.as_mut().unwrap().max_lines = None;
            let full_layout = fonts.node_layout(&unclamped, Some(unclamped.width)).unwrap();
            assert!(full_layout.lines.len() >= 4, "without maxLines it wraps into 4+ lines");
            assert!(
                laid_out.glyphs.len() < full_layout.glyphs.len(),
                "maxLines=2 truncation replaces overflow with ellipsis"
            );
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
        fn issue_2039_blob_lookup_never_truncates_u64_index() {
            let mut changes = canvas_only();
            let mut vector = base_change("VECTOR", 1, 2);
            vector["size"] = json!({"x": 40.0, "y": 40.0});
            vector["vectorData"] = json!({
                "vectorNetworkBlob": u64::from(u32::MAX) + 1
            });
            changes.push(vector);
            // Supply blob 0 (valid vector network header: 0 vertices, 0 segments, 0 regions) so
            // a buggy `as usize` truncation on 32-bit/wasm32 would silently resolve blob 0.
            let valid_blob0 = vec![0u8; 12];
            let err = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                vec![valid_blob0],
            )
            .expect_err("out-of-range blob index must fail closed");
            assert!(
                matches!(err, Error::Malformed(_)),
                "expected Malformed for out-of-range blob, got {err:?}"
            );

            let imp = FigImporter {
                display_p3: false,
                images: BTreeMap::new(),
                kiwi_blobs: vec![vec![1, 2, 3]],
            };
            assert_eq!(imp.kiwi_blob(0), Some(&[1u8, 2, 3][..]));
            assert_eq!(imp.kiwi_blob(u64::from(u32::MAX) + 1), None);
            assert_eq!(imp.kiwi_blob(u64::MAX), None);
        }

        #[test]
        fn issue_2238_code_layer_and_shader_fill_emit_structured_content_free_diagnostics() {
            // Regular FIG document emits zero false positives (no diagnostics key).
            let mut plain_changes = canvas_only();
            let mut plain_rect = base_change("RECTANGLE", 1, 2);
            plain_rect["size"] = json!({"x": 100.0, "y": 50.0});
            plain_rect["fillPaints"] = json!([
                {"type": "SOLID", "visible": true, "opacity": 1.0, "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0}}
            ]);
            plain_changes.push(plain_rect);
            let plain_doc = document_from_canvas(
                &json!({"nodeChanges": plain_changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            plain_doc.validate().unwrap();
            let plain_receipt = plain_doc
                .design_system
                .as_ref()
                .and_then(|s| s.sketch_containers.get("figDocument"))
                .unwrap();
            assert!(
                plain_receipt.get("diagnostics").is_none(),
                "regular .fig import must emit zero unsupported_feature diagnostics"
            );

            // FIG document containing CODE_LAYER, codeLayer metadata, and SHADER / SHADER_FILL paints.
            let mut changes = canvas_only();
            let mut code_layer = base_change("CODE_LAYER", 1, 10);
            code_layer["name"] = json!("SECRET_CODE_COMPONENT_NAME");
            code_layer["size"] = json!({"x": 240.0, "y": 120.0});
            code_layer["codeLayerSource"] = json!("export default function SecretComponent() { return 'DO_NOT_LEAK_PAYLOAD'; }");
            changes.push(code_layer);

            let mut frame_with_code_meta = base_change("FRAME", 1, 11);
            frame_with_code_meta["size"] = json!({"x": 200.0, "y": 100.0});
            frame_with_code_meta["codeLayer"] = json!({"entry": "/private/secret/component.tsx"});
            frame_with_code_meta["fillPaints"] = json!([
                {"type": "SHADER", "visible": true, "opacity": 1.0, "shaderCode": "fn fs_main() -> vec4<f32> { /* SECRET_WGSL */ }"},
                {"type": "SHADER_FILL", "visible": true, "opacity": 0.8},
                {"type": "SOLID", "visible": true, "opacity": 1.0, "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0}}
            ]);
            changes.push(frame_with_code_meta);

            let doc = document_from_canvas(
                &json!({"nodeChanges": changes}),
                BTreeMap::new(),
                Vec::new(),
            )
            .unwrap();
            doc.validate().unwrap();

            let receipt = doc
                .design_system
                .as_ref()
                .and_then(|s| s.sketch_containers.get("figDocument"))
                .unwrap();
            let diagnostics = receipt
                .get("diagnostics")
                .and_then(Value::as_array)
                .expect("expected structured diagnostics array");
            assert_eq!(diagnostics.len(), 2);
            assert_eq!(
                diagnostics[0],
                json!({"code": "unsupported_feature", "feature": "figma_code_layer", "count": 2})
            );
            assert_eq!(
                diagnostics[1],
                json!({"code": "unsupported_feature", "feature": "figma_shader_fill", "count": 2})
            );
            let serialized = serde_json::to_string(diagnostics).unwrap();
            assert!(!serialized.contains("SECRET_CODE_COMPONENT_NAME"));
            assert!(!serialized.contains("DO_NOT_LEAK_PAYLOAD"));
            assert!(!serialized.contains("SECRET_WGSL"));
            assert!(!serialized.contains("/private/secret"));

            // Shader fills must be dropped rather than flattened into fake solid paints; solid sibling remains.
            let frame_node = node_of(&doc, 1, 11);
            assert_eq!(frame_node.fills.len(), 1, "shader paints must be dropped without silent solid fallback");
            assert_eq!(frame_node.fills[0].kind, "solid");
            assert!(
                source_note(&doc, frame_node, "figUntranslated")
                    .unwrap_or_default()
                    .contains("unsupported_feature:figma_shader_fill")
            );
            let code_node = node_of(&doc, 1, 10);
            assert!(
                source_note(&doc, code_node, "figUntranslated")
                    .unwrap_or_default()
                    .contains("unsupported_feature:figma_code_layer")
            );
        }
    }
}
