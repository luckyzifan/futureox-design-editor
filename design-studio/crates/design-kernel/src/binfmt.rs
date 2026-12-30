//! Compact binary document format.
//!
//! Schema-tagged binary encoding for transport and persistence: varint
//! headers, a deduplicated string table, per-node field tags with defaults
//! omitted.  Semantics stay defined by serde — the binary form is a
//! transparent, versioned re-encoding of the authored JSON model.
use crate::scene::Document;

pub const FORMAT_VERSION: u16 = 2;
/// Current resource allowance, not an FD format/version limit.
pub fn max_value_bytes() -> usize {
    crate::capacity::document_byte_limit()
}
pub const MAGIC: [u8; 4] = [b'F', b'X', b'D', b'K'];

#[derive(Debug)]
pub enum Error {
    Truncated,
    BadMagic,
    Malformed(String),
    UnsupportedVersion(u16),
    ChecksumMismatch,
    Json(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Truncated => write!(f, "binary document truncated"),
            Error::BadMagic => write!(f, "bad magic"),
            Error::Malformed(m) => write!(f, "malformed payload: {m}"),
            Error::UnsupportedVersion(v) => write!(f, "unsupported format version {v}"),
            Error::ChecksumMismatch => write!(f, "checksum mismatch"),
            Error::Json(e) => write!(f, "payload error: {e}"),
        }
    }
}

// Both streaming and materialized readers report the same wire errors.
#[derive(Debug, Clone, Copy)]
enum InvalidPayload {
    NestingLimit,
    ExpandedValues,
    ExpandedStrings,
    DuplicateKey,
    NonFiniteNumber,
    NonFiniteFloat,
    TrailingBytes,
    VarintOverflow,
    InvalidLength,
    InvalidUtf8,
    TableAllocation,
    UnknownTag(u8),
}
impl InvalidPayload {
    fn error(self) -> Error {
        let detail = match self {
            Self::NestingLimit => "value nesting limit",
            Self::ExpandedValues => "expanded value limit",
            Self::ExpandedStrings => "expanded string limit",
            Self::DuplicateKey => "duplicate key",
            Self::NonFiniteNumber => "non-finite number",
            Self::NonFiniteFloat => "non-finite float",
            Self::TrailingBytes => "trailing bytes",
            Self::VarintOverflow => "varint overflow",
            Self::InvalidLength => "length exceeds address space",
            Self::InvalidUtf8 => "string table entry is not UTF-8",
            Self::TableAllocation => "FD string table allocation failed",
            Self::UnknownTag(tag) => return Error::Malformed(format!("unknown value tag {tag}")),
        };
        Error::Malformed(detail.into())
    }
}

fn push_varuint(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            break;
        }
        out.push(byte | 0x80);
    }
}

fn encoded_varuint_len(mut value: u64) -> usize {
    let mut len = 1;
    while value >= 0x80 {
        value >>= 7;
        len += 1;
    }
    len
}

impl Writer<'_> {
    /// Raw body bytes written so far (for callers embedding fragments).
    pub fn body(&self) -> &[u8] {
        &self.out
    }
}

pub struct Writer<'a> {
    out: Vec<u8>,
    strings: Vec<&'a str>,
    string_table_bytes: usize,
    index: std::collections::HashMap<&'a str, u32, foldhash::quality::RandomState>,
}

impl Default for Writer<'_> {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> Writer<'a> {
    pub fn new() -> Self {
        Writer {
            out: Vec::new(),
            strings: Vec::new(),
            string_table_bytes: 0,
            index: std::collections::HashMap::with_hasher(foldhash::quality::RandomState::default()),
        }
    }

    pub fn with_capacity(body_bytes: usize, unique_strings: usize) -> Self {
        Writer {
            out: Vec::with_capacity(body_bytes),
            strings: Vec::with_capacity(unique_strings),
            string_table_bytes: 0,
            index: std::collections::HashMap::with_capacity_and_hasher(
                unique_strings,
                foldhash::quality::RandomState::default(),
            ),
        }
    }

    pub fn u8(&mut self, value: u8) {
        self.out.push(value);
    }

    pub fn varuint(&mut self, value: u64) {
        push_varuint(&mut self.out, value);
    }

    /// Zigzag varint keeps small negative deltas single-byte.
    /// Unsigned bits avoid the debug overflow of `i64::MIN << 1`.
    pub fn varint(&mut self, value: i64) {
        let bits = value as u64;
        self.varuint((bits << 1) ^ (bits >> 63).wrapping_neg());
    }

    pub fn f64(&mut self, value: f64) {
        self.out.extend_from_slice(&value.to_bits().to_le_bytes());
    }

    pub fn str_ref(&mut self, value: &'a str) {
        // `&str` keys are Copy, so `entry` hashes each new string once instead
        // of doing a separate `get` + `insert` lookup. FxHash is appropriate
        // for this short-lived local table (never persisted or exposed).
        let id = match self.index.entry(value) {
            std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                let id = self.strings.len() as u32;
                entry.insert(id);
                self.strings.push(value);
                self.string_table_bytes = self
                    .string_table_bytes
                    .saturating_add(encoded_varuint_len(value.len() as u64))
                    .saturating_add(value.len());
                id
            }
        };
        self.varuint(id as u64);
    }

    pub fn bytes(&mut self, value: &[u8]) {
        self.varuint(value.len() as u64);
        self.out.extend_from_slice(value);
    }

    pub fn finish(self) -> Vec<u8> {
        let Writer {
            out: body,
            strings,
            string_table_bytes,
            index,
        } = self;
        drop(index);
        let table_len =
            encoded_varuint_len(strings.len() as u64).saturating_add(string_table_bytes);
        let total_len = 14usize.saturating_add(table_len).saturating_add(body.len());
        let mut head = Vec::with_capacity(total_len);
        head.extend_from_slice(&MAGIC);
        head.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
        head.extend_from_slice(&[0; 8]);
        // string table first so the reader can resolve refs while scanning
        push_varuint(&mut head, strings.len() as u64);
        for s in &strings {
            push_varuint(&mut head, s.len() as u64);
            head.extend_from_slice(s.as_bytes());
        }
        drop(strings);
        head.extend_from_slice(&body);
        drop(body);
        debug_assert_eq!(head.len(), total_len);
        // Version 2 covers the string table as well as the typed body.
        let digest = body_digest(&head[14..]);
        head[6..14].copy_from_slice(&digest[..8]);
        head
    }
}

/// Standard SHA-256 of the checksummed region: the native hardware block
/// engine on desktop/mobile targets, the pure `sha2` path on `wasm32`.
fn body_digest(bytes: &[u8]) -> [u8; 32] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        crate::native_accel::sha256_digest(bytes)
    }
    #[cfg(target_arch = "wasm32")]
    {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes).into()
    }
}

pub struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
    strings: Vec<&'a str>,
}

impl<'a> Reader<'a> {
    /// Reader over a bare body fragment (no header, no string table).
    pub fn for_body(data: &'a [u8]) -> Self {
        Reader {
            data,
            pos: 0,
            strings: Vec::new(),
        }
    }

    pub fn consumed(&self) -> usize {
        self.pos
    }

    pub fn new(data: &'a [u8]) -> Result<Self, Error> {
        if data.len() < 14 {
            return Err(Error::Truncated);
        }
        if data[..4] != MAGIC {
            return Err(Error::BadMagic);
        }
        let version = u16::from_le_bytes([data[4], data[5]]);
        if version != 1 && version != FORMAT_VERSION {
            return Err(Error::UnsupportedVersion(version));
        }
        let digest = &data[6..14];
        let mut reader = Reader {
            data,
            pos: 14,
            strings: Vec::new(),
        };
        let count = reader.varuint_len()?;
        if count > data.len() {
            return Err(Error::Truncated);
        }
        if count
            .checked_mul(std::mem::size_of::<&str>())
            .is_none_or(|bytes| bytes > crate::capacity::expanded_value_limit())
        {
            return Err(Error::Malformed(
                "FD string table exceeds resource allowance".into(),
            ));
        }
        reader
            .strings
            .try_reserve(count)
            .map_err(|_| InvalidPayload::TableAllocation.error())?;
        for _ in 0..count {
            let raw = reader.blob()?;
            reader
                .strings
                .push(std::str::from_utf8(raw).map_err(|_| InvalidPayload::InvalidUtf8.error())?);
        }
        let body_start = reader.pos;
        let body = &data[if version == 1 { body_start } else { 14 }..];
        let computed = body_digest(body);
        if computed[..8] != *digest {
            return Err(Error::ChecksumMismatch);
        }
        Ok(reader)
    }

    pub fn varuint(&mut self) -> Result<u64, Error> {
        let mut value = 0u64;
        let mut shift = 0;
        loop {
            let byte = *self.data.get(self.pos).ok_or(Error::Truncated)?;
            self.pos += 1;
            if shift == 63 && byte > 1 {
                return Err(InvalidPayload::VarintOverflow.error());
            }
            value |= ((byte & 0x7f) as u64) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
            shift += 7;
            if shift >= 64 {
                return Err(Error::Truncated);
            }
        }
    }

    fn varint(&mut self) -> Result<i64, Error> {
        let raw = self.varuint()?;
        Ok(((raw >> 1) as i64) ^ -((raw & 1) as i64))
    }

    fn varuint_len(&mut self) -> Result<usize, Error> {
        let value = self.varuint()?;
        usize::try_from(value).map_err(|_| InvalidPayload::InvalidLength.error())
    }

    fn f64(&mut self) -> Result<f64, Error> {
        let bytes: [u8; 8] = self
            .data
            .get(self.pos..self.pos + 8)
            .ok_or(Error::Truncated)?
            .try_into()
            .map_err(|_| Error::Truncated)?;
        self.pos += 8;
        Ok(f64::from_bits(u64::from_le_bytes(bytes)))
    }

    fn blob(&mut self) -> Result<&'a [u8], Error> {
        let len = self.varuint_len()?;
        let start = self.pos;
        self.pos = self.pos.checked_add(len).ok_or(Error::Truncated)?;
        self.data.get(start..self.pos).ok_or(Error::Truncated)
    }

    fn tag(&mut self) -> Result<u8, Error> {
        self.u8()
    }

    fn peek_tag(&self) -> Result<u8, Error> {
        self.data.get(self.pos).copied().ok_or(Error::Truncated)
    }

    fn u8(&mut self) -> Result<u8, Error> {
        let byte = *self.data.get(self.pos).ok_or(Error::Truncated)?;
        self.pos += 1;
        Ok(byte)
    }

    #[cfg(test)]
    fn f64_vec(&mut self, count: usize) -> Result<Vec<f64>, Error> {
        (0..count).map(|_| self.f64()).collect()
    }
}

// ---------------------------------------------------------------------------
// Value-tree codec: documents serialize to a JSON value tree, then encode
// with typed tags, varints and the shared string table — every repeated key
// (`id`, `kind`, `fills`, …) and repeated string value is stored once.
// ---------------------------------------------------------------------------

use serde::de::{
    self, Deserialize as _, DeserializeSeed, IntoDeserializer, MapAccess, SeqAccess, VariantAccess,
    Visitor, value::BorrowedStrDeserializer,
};
use serde_json::Value;
use std::collections::HashSet;

const TAG_NULL: u8 = 0;
const TAG_FALSE: u8 = 1;
const TAG_TRUE: u8 = 2;
const TAG_UINT: u8 = 3;
const TAG_INT: u8 = 4;
const TAG_FLOAT: u8 = 5;
const TAG_STR: u8 = 6;
const TAG_ARRAY: u8 = 7;
const TAG_OBJECT: u8 = 8;

fn write_value<'a>(writer: &mut Writer<'a>, value: &'a Value) -> Result<(), Error> {
    match value {
        Value::Null => writer.u8(TAG_NULL),
        Value::Bool(false) => writer.u8(TAG_FALSE),
        Value::Bool(true) => writer.u8(TAG_TRUE),
        // Keep serde_json's storage variant. `as_u64`/`as_i64` also accept
        // integer-valued floats and signed zero, which would erase the sign
        // bit and the float-versus-integer distinction on the way back out.
        Value::Number(n) => {
            if n.is_u64() {
                writer.u8(TAG_UINT);
                writer.varuint(
                    n.as_u64()
                        .ok_or_else(|| Error::Malformed("unsigned number".into()))?,
                );
            } else if n.is_i64() {
                writer.u8(TAG_INT);
                writer.varint(
                    n.as_i64()
                        .ok_or_else(|| Error::Malformed("signed number".into()))?,
                );
            } else if let Some(float) = n.as_f64() {
                if !float.is_finite() {
                    return Err(InvalidPayload::NonFiniteNumber.error());
                }
                writer.u8(TAG_FLOAT);
                writer.f64(float);
            } else {
                return Err(Error::Malformed("unrepresentable number".into()));
            }
        }
        Value::String(s) => {
            writer.u8(TAG_STR);
            writer.str_ref(s);
        }
        Value::Array(items) => {
            writer.u8(TAG_ARRAY);
            writer.varuint(items.len() as u64);
            for item in items {
                write_value(writer, item)?;
            }
        }
        Value::Object(map) => {
            writer.u8(TAG_OBJECT);
            writer.varuint(map.len() as u64);
            for (key, item) in map {
                writer.str_ref(key);
                write_value(writer, item)?;
            }
        }
    }
    Ok(())
}

fn read_str_ref<'a>(reader: &mut Reader<'a>, budget: &mut usize) -> Result<&'a str, Error> {
    let id = reader.varuint_len()?;
    let text = *reader.strings.get(id).ok_or(Error::Truncated)?;
    *budget = budget
        .checked_sub(text.len())
        .ok_or_else(|| InvalidPayload::ExpandedStrings.error())?;
    Ok(text)
}

fn read_value(reader: &mut Reader<'_>, depth: usize, budget: &mut usize) -> Result<Value, Error> {
    if depth > 128 {
        return Err(InvalidPayload::NestingLimit.error());
    }
    *budget = budget
        .checked_sub(16)
        .ok_or_else(|| InvalidPayload::ExpandedValues.error())?;
    Ok(match reader.tag()? {
        TAG_NULL => Value::Null,
        TAG_FALSE => Value::Bool(false),
        TAG_TRUE => Value::Bool(true),
        TAG_UINT => Value::from(reader.varuint()?),
        TAG_INT => Value::from(reader.varint()?),
        TAG_FLOAT => {
            let n = reader.f64()?;
            if !n.is_finite() {
                return Err(InvalidPayload::NonFiniteNumber.error());
            }
            Value::from(n)
        }
        TAG_STR => Value::String(read_string(reader, budget)?),
        TAG_ARRAY => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated);
            }
            let mut items = Vec::with_capacity(len.min(4096));
            for _ in 0..len {
                items.push(read_value(reader, depth + 1, budget)?);
            }
            Value::Array(items)
        }
        TAG_OBJECT => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated);
            }
            let mut map = serde_json::Map::with_capacity(len.min(4096));
            for _ in 0..len {
                let key = read_string(reader, budget)?;
                if map
                    .insert(key, read_value(reader, depth + 1, budget)?)
                    .is_some()
                {
                    return Err(InvalidPayload::DuplicateKey.error());
                }
            }
            Value::Object(map)
        }
        other => return Err(InvalidPayload::UnknownTag(other).error()),
    })
}

fn read_string(reader: &mut Reader<'_>, budget: &mut usize) -> Result<String, Error> {
    let text = read_str_ref(reader, budget)?;
    let mut value = String::new();
    value
        .try_reserve(text.len())
        .map_err(|_| Error::Malformed("FD string allocation failed".into()))?;
    value.push_str(text);
    Ok(value)
}

// ---------------------------------------------------------------------------
// Direct serde::Deserializer over Reader<'de>. Decodes typed Documents directly
// from binary tags and borrowed string-table slices without constructing an
// intermediate serde_json::Value BTreeMap tree.
// ---------------------------------------------------------------------------

#[derive(Debug)]
enum BinDeError {
    Bin(Error),
    Serde(String),
}

impl std::fmt::Display for BinDeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BinDeError::Bin(error) => write!(f, "{error}"),
            BinDeError::Serde(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for BinDeError {}

impl de::Error for BinDeError {
    fn custom<T: std::fmt::Display>(msg: T) -> Self {
        BinDeError::Serde(msg.to_string())
    }
}

impl From<Error> for BinDeError {
    fn from(error: Error) -> Self {
        BinDeError::Bin(error)
    }
}

impl From<BinDeError> for Error {
    fn from(error: BinDeError) -> Self {
        match error {
            BinDeError::Bin(error) => error,
            BinDeError::Serde(message) => Error::Json(message),
        }
    }
}

struct BinDeserializer<'de, 'a> {
    reader: &'a mut Reader<'de>,
    depth: usize,
    budget: &'a mut usize,
    seen_keys: Vec<&'de str>,
}

impl<'de, 'a> BinDeserializer<'de, 'a> {
    fn new(reader: &'a mut Reader<'de>, budget: &'a mut usize) -> Self {
        Self {
            reader,
            depth: 0,
            budget,
            seen_keys: Vec::with_capacity(64),
        }
    }

    fn charge_node(&mut self) -> Result<(), BinDeError> {
        if self.depth > 128 {
            return Err(InvalidPayload::NestingLimit.error().into());
        }
        *self.budget = self
            .budget
            .checked_sub(16)
            .ok_or_else(|| InvalidPayload::ExpandedValues.error())?;
        Ok(())
    }

    fn deserialize_object_body<V: Visitor<'de>>(
        &mut self,
        visitor: V,
    ) -> Result<V::Value, BinDeError> {
        let len = self.reader.varuint_len()?;
        if len > self.reader.data.len().saturating_sub(self.reader.pos) {
            return Err(Error::Truncated.into());
        }
        let key_base = self.seen_keys.len();
        let mut access = BinMapAccess {
            de: self,
            remaining: len,
            key_base,
            sorted: true,
            unsorted: None,
        };
        let value = visitor.visit_map(&mut access)?;
        while access.remaining > 0 {
            let _: de::IgnoredAny = access
                .next_key_seed(std::marker::PhantomData::<de::IgnoredAny>)?
                .ok_or(Error::Truncated)?;
            let _: de::IgnoredAny =
                access.next_value_seed(std::marker::PhantomData::<de::IgnoredAny>)?;
        }
        Ok(value)
    }
}

struct BinSeqAccess<'de, 'a, 'b> {
    de: &'b mut BinDeserializer<'de, 'a>,
    remaining: usize,
    total: usize,
}

impl<'de> SeqAccess<'de> for BinSeqAccess<'de, '_, '_> {
    type Error = BinDeError;

    fn next_element_seed<T: DeserializeSeed<'de>>(
        &mut self,
        seed: T,
    ) -> Result<Option<T::Value>, Self::Error> {
        if self.remaining == 0 {
            return Ok(None);
        }
        self.remaining -= 1;
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = seed.deserialize(&mut *self.de);
        self.de.depth = saved;
        result.map(Some)
    }

    fn size_hint(&self) -> Option<usize> {
        Some(self.remaining.min(4096))
    }
}

struct BinMapAccess<'de, 'a, 'b> {
    de: &'b mut BinDeserializer<'de, 'a>,
    remaining: usize,
    key_base: usize,
    sorted: bool,
    unsorted: Option<HashSet<&'de str>>,
}

impl Drop for BinMapAccess<'_, '_, '_> {
    fn drop(&mut self) {
        self.de.seen_keys.truncate(self.key_base);
    }
}

impl<'de> MapAccess<'de> for BinMapAccess<'de, '_, '_> {
    type Error = BinDeError;

    fn next_key_seed<K: DeserializeSeed<'de>>(
        &mut self,
        seed: K,
    ) -> Result<Option<K::Value>, Self::Error> {
        if self.remaining == 0 {
            return Ok(None);
        }
        self.remaining -= 1;
        let key = read_str_ref(self.de.reader, self.de.budget)?;
        if self.sorted {
            if self.de.seen_keys.len() > self.key_base {
                let prev = *self.de.seen_keys.last().unwrap();
                match prev.cmp(key) {
                    std::cmp::Ordering::Less => {
                        self.de.seen_keys.push(key);
                    }
                    std::cmp::Ordering::Equal => {
                        return Err(InvalidPayload::DuplicateKey.error().into());
                    }
                    std::cmp::Ordering::Greater => {
                        self.sorted = false;
                        let mut set = HashSet::with_capacity(
                            (self.de.seen_keys.len() - self.key_base)
                                .saturating_add(self.remaining)
                                .saturating_add(1)
                                .min(4096),
                        );
                        for &earlier in &self.de.seen_keys[self.key_base..] {
                            set.insert(earlier);
                        }
                        if !set.insert(key) {
                            return Err(InvalidPayload::DuplicateKey.error().into());
                        }
                        self.unsorted = Some(set);
                    }
                }
            } else {
                self.de.seen_keys.push(key);
            }
        } else if !self.unsorted.as_mut().unwrap().insert(key) {
            return Err(InvalidPayload::DuplicateKey.error().into());
        }
        seed.deserialize(BorrowedStrDeserializer::new(key))
            .map(Some)
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(
        &mut self,
        seed: V,
    ) -> Result<V::Value, Self::Error> {
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = seed.deserialize(&mut *self.de);
        self.de.depth = saved;
        result
    }

    fn size_hint(&self) -> Option<usize> {
        Some(self.remaining.min(4096))
    }
}

struct BinEnumAccess<'de, 'a, 'b> {
    de: &'b mut BinDeserializer<'de, 'a>,
}

impl<'de, 'a, 'b> de::EnumAccess<'de> for BinEnumAccess<'de, 'a, 'b> {
    type Error = BinDeError;
    type Variant = BinVariantAccess<'de, 'a, 'b>;

    fn variant_seed<V: DeserializeSeed<'de>>(
        self,
        seed: V,
    ) -> Result<(V::Value, Self::Variant), Self::Error> {
        let key = read_str_ref(self.de.reader, self.de.budget)?;
        let value = seed.deserialize(BorrowedStrDeserializer::<BinDeError>::new(key))?;
        Ok((value, BinVariantAccess { de: self.de }))
    }
}

struct BinVariantAccess<'de, 'a, 'b> {
    de: &'b mut BinDeserializer<'de, 'a>,
}

impl<'de> VariantAccess<'de> for BinVariantAccess<'de, '_, '_> {
    type Error = BinDeError;

    fn unit_variant(self) -> Result<(), Self::Error> {
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = <()>::deserialize(&mut *self.de);
        self.de.depth = saved;
        result
    }

    fn newtype_variant_seed<T: DeserializeSeed<'de>>(
        self,
        seed: T,
    ) -> Result<T::Value, Self::Error> {
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = seed.deserialize(&mut *self.de);
        self.de.depth = saved;
        result
    }

    fn tuple_variant<V: Visitor<'de>>(
        self,
        _len: usize,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = de::Deserializer::deserialize_seq(&mut *self.de, visitor);
        self.de.depth = saved;
        result
    }

    fn struct_variant<V: Visitor<'de>>(
        self,
        _fields: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        let saved = self.de.depth;
        self.de.depth = saved + 1;
        let result = de::Deserializer::deserialize_map(&mut *self.de, visitor);
        self.de.depth = saved;
        result
    }
}

impl<'de> de::Deserializer<'de> for &mut BinDeserializer<'de, '_> {
    type Error = BinDeError;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        self.charge_node()?;
        match self.reader.tag()? {
            TAG_NULL => visitor.visit_unit(),
            TAG_FALSE => visitor.visit_bool(false),
            TAG_TRUE => visitor.visit_bool(true),
            TAG_UINT => visitor.visit_u64(self.reader.varuint()?),
            TAG_INT => visitor.visit_i64(self.reader.varint()?),
            TAG_FLOAT => {
                let n = self.reader.f64()?;
                if !n.is_finite() {
                    return Err(InvalidPayload::NonFiniteNumber.error().into());
                }
                visitor.visit_f64(n)
            }
            TAG_STR => visitor.visit_borrowed_str(read_str_ref(self.reader, self.budget)?),
            TAG_ARRAY => {
                let len = self.reader.varuint_len()?;
                if len > self.reader.data.len().saturating_sub(self.reader.pos) {
                    return Err(Error::Truncated.into());
                }
                let mut seq = BinSeqAccess {
                    de: self,
                    remaining: len,
                    total: len,
                };
                let value = visitor.visit_seq(&mut seq)?;
                if seq.remaining != 0 {
                    return Err(BinDeError::Serde(format!(
                        "invalid length {}, expected fewer elements",
                        seq.total
                    )));
                }
                Ok(value)
            }
            TAG_OBJECT => self.deserialize_object_body(visitor),
            other => Err(InvalidPayload::UnknownTag(other).error().into()),
        }
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        if self.reader.peek_tag()? == TAG_NULL {
            self.charge_node()?;
            let _ = self.reader.tag()?;
            visitor.visit_none()
        } else {
            visitor.visit_some(self)
        }
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(
        self,
        _name: &'static str,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        _name: &'static str,
        _variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self.reader.peek_tag()? {
            TAG_STR => {
                self.charge_node()?;
                let _ = self.reader.tag()?;
                let text = read_str_ref(self.reader, self.budget)?;
                visitor.visit_enum(text.into_deserializer())
            }
            TAG_OBJECT => {
                self.charge_node()?;
                let _ = self.reader.tag()?;
                let len = self.reader.varuint_len()?;
                if len > self.reader.data.len().saturating_sub(self.reader.pos) {
                    return Err(Error::Truncated.into());
                }
                if len != 1 {
                    return Err(BinDeError::Serde(format!(
                        "invalid length {len}, expected single-entry enum object"
                    )));
                }
                visitor.visit_enum(BinEnumAccess { de: self })
            }
            _ => self.deserialize_any(visitor),
        }
    }

    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string
        bytes byte_buf unit unit_struct seq tuple tuple_struct map struct
        identifier ignored_any
    }
}

fn decode_typed_from_reader<T: de::DeserializeOwned>(
    reader: &mut Reader<'_>,
    total_len: usize,
) -> Result<T, Error> {
    let mut budget = crate::capacity::expanded_value_limit();
    let mut de = BinDeserializer::new(reader, &mut budget);
    let value = T::deserialize(&mut de).map_err(Error::from)?;
    if reader.consumed() != total_len {
        return Err(InvalidPayload::TrailingBytes.error());
    }
    Ok(value)
}

// ---------------------------------------------------------------------------
// Direct binary-to-JSON streaming without intermediate Value BTreeMaps.
// Canonical .fd files already store object keys in ascending order; verifying
// `prev < key` while streaming proves canonical order and absence of duplicates
// in O(1) memory. Any non-canonical handwritten binary cleanly falls back.
// ---------------------------------------------------------------------------

const INLINE_JSON_BYTES: usize = 4 * 1024 * 1024;
const BORROW_STRING_BYTES: usize = 64 * 1024;

struct LimitedJsonVec<'a> {
    bytes: Vec<u8>,
    // The portion of the original byte limit still available for inline
    // JSON. Deferred bytes have already been charged against it.
    limit: usize,
    exceeded: bool,
    // Insertion offsets refer only to inline bytes, in emission order.
    deferred: Vec<(usize, &'a [u8])>,
    // Nonzero only while deferring large strings.
    direct_capacity: usize,
}

impl<'a> LimitedJsonVec<'a> {
    fn new(capacity: usize, limit: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(capacity.min(limit)),
            limit,
            exceeded: false,
            deferred: Vec::new(),
            direct_capacity: 0,
        }
    }

    // Keep at most 4 MiB of JSON around borrowed spans. Larger metadata
    // resumes the ordinary writer with its original capacity estimate.
    fn materialize(&mut self, additional: usize) {
        let borrowed: usize = self.deferred.iter().map(|(_, bytes)| bytes.len()).sum();
        self.limit += borrowed;
        let len = self.bytes.len() + borrowed;
        let capacity = if additional == 0 {
            len
        } else if len + additional <= self.direct_capacity {
            self.direct_capacity
        } else {
            // The compact file may contain repeated references. Include the
            // triggering write so it cannot immediately double the output.
            (len + additional).saturating_add(len / 4).min(self.limit)
        };
        self.direct_capacity = 0;
        if self.deferred.is_empty() {
            self.bytes.reserve_exact(capacity - self.bytes.len());
            return;
        }
        let mut result = Vec::with_capacity(capacity);
        let mut start = 0;
        for (end, raw) in self.deferred.drain(..) {
            result.extend_from_slice(&self.bytes[start..end]);
            result.extend_from_slice(raw);
            start = end;
        }
        result.extend_from_slice(&self.bytes[start..]);
        self.bytes = result;
    }

    #[inline]
    fn make_room(&mut self, count: usize) -> std::io::Result<()> {
        if count > self.limit.saturating_sub(self.bytes.len()) {
            self.exceeded = true;
            return Err(std::io::Error::other("JSON byte limit exceeded"));
        }
        if self.direct_capacity != 0 && self.bytes.len() + count > INLINE_JSON_BYTES {
            self.materialize(count);
        }
        // Vec doubles on growth. Near the cap reserve only the remaining budget.
        if self.bytes.len() + count > self.bytes.capacity()
            && self.bytes.capacity() > self.limit / 2
        {
            self.bytes.reserve_exact(self.limit - self.bytes.len());
        }
        Ok(())
    }

    #[inline]
    fn push_byte(&mut self, b: u8) -> std::io::Result<()> {
        self.make_room(1)?;
        self.bytes.push(b);
        Ok(())
    }

    #[inline]
    fn push_slice(&mut self, slice: &[u8]) -> std::io::Result<()> {
        self.make_room(slice.len())?;
        self.bytes.extend_from_slice(slice);
        Ok(())
    }

    #[inline]
    fn write_json_str(&mut self, s: &'a str) -> Result<(), StreamErr> {
        let raw = s.as_bytes();
        if raw.is_empty() {
            return self
                .push_slice(b"\"\"")
                .map_err(|_| StreamErr::LimitExceeded);
        }
        if raw[0] >= 0x20
            && raw[0] < 0x80
            && raw[0] != b'"'
            && raw[0] != b'\\'
            && crate::native_accel::json_plain_ascii_prefix(raw) == raw.len()
        {
            let needed = raw.len().saturating_add(2);
            if self.direct_capacity != 0
                && raw.len() >= BORROW_STRING_BYTES
                && self.bytes.len() <= INLINE_JSON_BYTES - 2
            {
                if needed > self.limit.saturating_sub(self.bytes.len()) {
                    return Err(StreamErr::LimitExceeded);
                }
                // Charge each use immediately, including repeated references.
                self.limit -= raw.len();
                self.make_room(2).map_err(|_| StreamErr::LimitExceeded)?;
                self.bytes.push(b'"');
                self.deferred.push((self.bytes.len(), raw));
                self.bytes.push(b'"');
            } else {
                self.make_room(needed)
                    .map_err(|_| StreamErr::LimitExceeded)?;
                self.bytes.reserve(needed);
                self.bytes.push(b'"');
                self.bytes.extend_from_slice(raw);
                self.bytes.push(b'"');
            }
            return Ok(());
        }
        serde_json::to_writer(&mut *self, s).map_err(|e| {
            if self.exceeded {
                StreamErr::LimitExceeded
            } else {
                StreamErr::Bin(Error::Json(e.to_string()))
            }
        })
    }
}

impl std::io::Write for LimitedJsonVec<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.push_slice(buf)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

enum StreamErr {
    Bin(Error),
    LimitExceeded,
    Unsorted,
}

impl From<Error> for StreamErr {
    fn from(error: Error) -> Self {
        StreamErr::Bin(error)
    }
}

fn skip_bin_value(reader: &mut Reader<'_>, depth: usize, budget: &mut usize) -> Result<(), Error> {
    if depth > 128 {
        return Err(InvalidPayload::NestingLimit.error());
    }
    *budget = budget
        .checked_sub(16)
        .ok_or_else(|| InvalidPayload::ExpandedValues.error())?;
    match reader.tag()? {
        TAG_NULL | TAG_FALSE | TAG_TRUE => Ok(()),
        TAG_UINT => {
            reader.varuint()?;
            Ok(())
        }
        TAG_INT => {
            reader.varint()?;
            Ok(())
        }
        TAG_FLOAT => {
            if !reader.f64()?.is_finite() {
                return Err(InvalidPayload::NonFiniteNumber.error());
            }
            Ok(())
        }
        TAG_STR => {
            let _ = read_str_ref(reader, budget)?;
            Ok(())
        }
        TAG_ARRAY => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated);
            }
            for _ in 0..len {
                skip_bin_value(reader, depth + 1, budget)?;
            }
            Ok(())
        }
        TAG_OBJECT => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated);
            }
            for _ in 0..len {
                let _ = read_str_ref(reader, budget)?;
                skip_bin_value(reader, depth + 1, budget)?;
            }
            Ok(())
        }
        other => Err(InvalidPayload::UnknownTag(other).error()),
    }
}

fn write_bin_as_json<'a>(
    reader: &mut Reader<'a>,
    out: &mut LimitedJsonVec<'a>,
    depth: usize,
    budget: &mut usize,
    patch_schema: Option<u32>,
    patched_schema: &mut bool,
) -> Result<(), StreamErr> {
    if depth > 128 {
        return Err(InvalidPayload::NestingLimit.error().into());
    }
    *budget = budget
        .checked_sub(16)
        .ok_or_else(|| InvalidPayload::ExpandedValues.error())?;
    match reader.tag()? {
        TAG_NULL => out
            .push_slice(b"null")
            .map_err(|_| StreamErr::LimitExceeded),
        TAG_FALSE => out
            .push_slice(b"false")
            .map_err(|_| StreamErr::LimitExceeded),
        TAG_TRUE => out
            .push_slice(b"true")
            .map_err(|_| StreamErr::LimitExceeded),
        TAG_UINT => {
            let n = reader.varuint()?;
            serde_json::to_writer(&mut *out, &n).map_err(|e| {
                if out.exceeded {
                    StreamErr::LimitExceeded
                } else {
                    StreamErr::Bin(Error::Json(e.to_string()))
                }
            })
        }
        TAG_INT => {
            let n = reader.varint()?;
            serde_json::to_writer(&mut *out, &n).map_err(|e| {
                if out.exceeded {
                    StreamErr::LimitExceeded
                } else {
                    StreamErr::Bin(Error::Json(e.to_string()))
                }
            })
        }
        TAG_FLOAT => {
            let n = reader.f64()?;
            if !n.is_finite() {
                return Err(InvalidPayload::NonFiniteNumber.error().into());
            }
            serde_json::to_writer(&mut *out, &n).map_err(|e| {
                if out.exceeded {
                    StreamErr::LimitExceeded
                } else {
                    StreamErr::Bin(Error::Json(e.to_string()))
                }
            })
        }
        TAG_STR => {
            let s = read_str_ref(reader, budget)?;
            out.write_json_str(s)
        }
        TAG_ARRAY => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated.into());
            }
            out.push_byte(b'[').map_err(|_| StreamErr::LimitExceeded)?;
            for i in 0..len {
                if i > 0 {
                    out.push_byte(b',').map_err(|_| StreamErr::LimitExceeded)?;
                }
                write_bin_as_json(reader, out, depth + 1, budget, None, patched_schema)?;
            }
            out.push_byte(b']').map_err(|_| StreamErr::LimitExceeded)
        }
        TAG_OBJECT => {
            let len = reader.varuint_len()?;
            if len > reader.data.len().saturating_sub(reader.pos) {
                return Err(Error::Truncated.into());
            }
            out.push_byte(b'{').map_err(|_| StreamErr::LimitExceeded)?;
            let mut prev_key: Option<&str> = None;
            for i in 0..len {
                let key = read_str_ref(reader, budget)?;
                if let Some(prev) = prev_key {
                    match prev.cmp(key) {
                        std::cmp::Ordering::Less => {}
                        std::cmp::Ordering::Equal => {
                            return Err(InvalidPayload::DuplicateKey.error().into());
                        }
                        std::cmp::Ordering::Greater => {
                            return Err(StreamErr::Unsorted);
                        }
                    }
                }
                prev_key = Some(key);
                if i > 0 {
                    out.push_byte(b',').map_err(|_| StreamErr::LimitExceeded)?;
                }
                out.write_json_str(key)?;
                out.push_byte(b':').map_err(|_| StreamErr::LimitExceeded)?;
                if depth == 0
                    && key == "schemaVersion"
                    && let Some(ver) = patch_schema
                {
                    skip_bin_value(reader, depth + 1, budget)?;
                    serde_json::to_writer(&mut *out, &ver).map_err(|e| {
                        if out.exceeded {
                            StreamErr::LimitExceeded
                        } else {
                            StreamErr::Bin(Error::Json(e.to_string()))
                        }
                    })?;
                    *patched_schema = true;
                } else {
                    write_bin_as_json(reader, out, depth + 1, budget, None, patched_schema)?;
                }
            }
            out.push_byte(b'}').map_err(|_| StreamErr::LimitExceeded)
        }
        other => Err(InvalidPayload::UnknownTag(other).error().into()),
    }
}

fn estimate_writer_capacity(value: &Value) -> (usize, usize) {
    let Some(root) = value.as_object() else {
        return (64, 8);
    };
    let nodes = root
        .get("nodes")
        .and_then(Value::as_object)
        .map_or(0, |map| map.len());
    let fonts = root
        .get("fonts")
        .and_then(Value::as_object)
        .map_or(0, |map| map.len());
    let body_bytes = nodes
        .saturating_mul(96)
        .saturating_add(root.len().saturating_mul(24))
        .saturating_add(256)
        .min(4 * 1024 * 1024);
    let unique_strings = nodes
        .saturating_mul(3)
        .saturating_add(fonts.saturating_mul(4))
        .saturating_add(root.len().saturating_mul(2))
        .saturating_add(32)
        .min(262_144);
    (body_bytes, unique_strings)
}

/// Preserve every authored field, including explicit nulls, extension data,
/// and serde_json number variants (signed zero, float versus integer).
pub fn encode_value(value: &Value) -> Result<Vec<u8>, Error> {
    let (body_bytes, unique_strings) = estimate_writer_capacity(value);
    let mut writer = Writer::with_capacity(body_bytes, unique_strings);
    write_value(&mut writer, value)?;
    Ok(writer.finish())
}
pub fn decode_value(data: &[u8]) -> Result<Value, Error> {
    if data.len() > max_value_bytes() {
        return Err(Error::Malformed(
            "DOCUMENT_RESOURCE_LIMIT: FD exceeds this session's resource allowance".into(),
        ));
    }
    let mut reader = Reader::new(data)?;
    let value = read_value(&mut reader, 0, &mut crate::capacity::expanded_value_limit())?;
    if reader.consumed() != data.len() {
        return Err(InvalidPayload::TrailingBytes.error());
    }
    Ok(value)
}
/// Encode a typed document. Portable files use `encode_authored_json` so ignored
/// fields and explicit nulls stay in the file.
pub fn encode(document: &Document) -> Vec<u8> {
    encode_value(&authored_value(document)).expect("document numbers encode")
}
pub fn decode(data: &[u8]) -> Result<Document, Error> {
    if data.len() > max_value_bytes() {
        return Err(Error::Malformed(
            "DOCUMENT_RESOURCE_LIMIT: FD exceeds this session's resource allowance".into(),
        ));
    }
    let mut reader = Reader::new(data)?;
    let mut document: Document = decode_typed_from_reader(&mut reader, data.len())?;
    document.normalize_spatial_schema();
    Ok(document)
}

/// Serialize a document with the schema version its 3D content implies.
fn authored_value(document: &Document) -> Value {
    let mut value = serde_json::to_value(document).expect("document serializes");
    let version = document.spatial_schema_version();
    if version != document.schema_version {
        value["schemaVersion"] = Value::from(version);
    }
    value
}

// ---------------------------------------------------------------------------
// Zero-copy borrowed JSON intermediate for encoding `.fd` directly from JSON
// text without allocating `serde_json::Value` `BTreeMap` trees or cloning
// unescaped strings (such as multi-megabyte base64 assets and UUID keys).
// ---------------------------------------------------------------------------

enum BorrowedJson<'de> {
    Null,
    Bool(bool),
    UInt(u64),
    Int(i64),
    Float(f64),
    Str(std::borrow::Cow<'de, str>),
    Array(Vec<BorrowedJson<'de>>),
    Object(Vec<(std::borrow::Cow<'de, str>, BorrowedJson<'de>)>),
}

struct BorrowedKey<'de>(std::borrow::Cow<'de, str>);

impl<'de> serde::Deserialize<'de> for BorrowedKey<'de> {
    fn deserialize<D: de::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct KeyVisitor;
        impl<'de> Visitor<'de> for KeyVisitor {
            type Value = BorrowedKey<'de>;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object key string")
            }
            fn visit_borrowed_str<E: de::Error>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(BorrowedKey(std::borrow::Cow::Borrowed(v)))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(BorrowedKey(std::borrow::Cow::Owned(v.to_owned())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(BorrowedKey(std::borrow::Cow::Owned(v)))
            }
        }
        deserializer.deserialize_str(KeyVisitor)
    }
}

impl<'de> serde::Deserialize<'de> for BorrowedJson<'de> {
    fn deserialize<D: de::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct BorrowedVisitor;
        impl<'de> Visitor<'de> for BorrowedVisitor {
            type Value = BorrowedJson<'de>;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("any valid JSON value")
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Null)
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Null)
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Bool(v))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(BorrowedJson::UInt(v))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Int(v))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Float(v))
            }
            fn visit_borrowed_str<E: de::Error>(self, v: &'de str) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Str(std::borrow::Cow::Borrowed(v)))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Str(std::borrow::Cow::Owned(v.to_owned())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(BorrowedJson::Str(std::borrow::Cow::Owned(v)))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut items = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(1024));
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(BorrowedJson::Array(items))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut entries: Vec<(std::borrow::Cow<'de, str>, BorrowedJson<'de>)> =
                    Vec::with_capacity(map.size_hint().unwrap_or(0).min(1024));
                let mut strictly_sorted = true;
                while let Some((BorrowedKey(key), value)) =
                    map.next_entry::<BorrowedKey<'de>, BorrowedJson<'de>>()?
                {
                    if let Some((prev, _)) = entries.last()
                        && *prev >= key
                    {
                        strictly_sorted = false;
                    }
                    entries.push((key, value));
                }
                if !strictly_sorted {
                    // Stable sort + keep last duplicate matches serde_json::Map / BTreeMap semantics.
                    entries.sort_by(|a, b| a.0.cmp(&b.0));
                    let mut write = 0usize;
                    for read in 0..entries.len() {
                        if write > 0 && entries[write - 1].0 == entries[read].0 {
                            entries.swap(write - 1, read);
                        } else {
                            if write != read {
                                entries.swap(write, read);
                            }
                            write += 1;
                        }
                    }
                    entries.truncate(write);
                }
                Ok(BorrowedJson::Object(entries))
            }
        }
        deserializer.deserialize_any(BorrowedVisitor)
    }
}

fn estimate_borrowed_writer_capacity(value: &BorrowedJson<'_>) -> (usize, usize) {
    let BorrowedJson::Object(root) = value else {
        return (64, 8);
    };
    let object_len = |key: &str| {
        root.binary_search_by(|(k, _)| k.as_ref().cmp(key))
            .ok()
            .and_then(|idx| match &root[idx].1 {
                BorrowedJson::Object(map) => Some(map.len()),
                _ => None,
            })
            .unwrap_or(0)
    };
    let nodes = object_len("nodes");
    let fonts = object_len("fonts");
    let body_bytes = nodes
        .saturating_mul(96)
        .saturating_add(root.len().saturating_mul(24))
        .saturating_add(256)
        .min(4 * 1024 * 1024);
    let unique_strings = nodes
        .saturating_mul(3)
        .saturating_add(fonts.saturating_mul(4))
        .saturating_add(root.len().saturating_mul(2))
        .saturating_add(32)
        .min(262_144);
    (body_bytes, unique_strings)
}

fn write_borrowed_json<'a>(w: &mut Writer<'a>, v: &'a BorrowedJson<'_>) -> Result<(), Error> {
    match v {
        BorrowedJson::Null => w.u8(TAG_NULL),
        BorrowedJson::Bool(false) => w.u8(TAG_FALSE),
        BorrowedJson::Bool(true) => w.u8(TAG_TRUE),
        BorrowedJson::UInt(u) => {
            w.u8(TAG_UINT);
            w.varuint(*u);
        }
        BorrowedJson::Int(i) => {
            w.u8(TAG_INT);
            w.varint(*i);
        }
        BorrowedJson::Float(f) => {
            if !f.is_finite() {
                return Err(InvalidPayload::NonFiniteFloat.error());
            }
            w.u8(TAG_FLOAT);
            w.f64(*f);
        }
        BorrowedJson::Str(s) => {
            w.u8(TAG_STR);
            w.str_ref(s.as_ref());
        }
        BorrowedJson::Array(items) => {
            w.u8(TAG_ARRAY);
            w.varuint(items.len() as u64);
            for item in items {
                write_borrowed_json(w, item)?;
            }
        }
        BorrowedJson::Object(entries) => {
            w.u8(TAG_OBJECT);
            w.varuint(entries.len() as u64);
            for (k, item) in entries {
                w.str_ref(k.as_ref());
                write_borrowed_json(w, item)?;
            }
        }
    }
    Ok(())
}

fn encode_borrowed_json(value: &BorrowedJson<'_>) -> Result<Vec<u8>, Error> {
    let (body_bytes, unique_strings) = estimate_borrowed_writer_capacity(value);
    let mut writer = Writer::with_capacity(body_bytes, unique_strings);
    write_borrowed_json(&mut writer, value)?;
    Ok(writer.finish())
}

fn patch_borrowed_schema_version(value: &mut BorrowedJson<'_>, version: u32) {
    if let BorrowedJson::Object(entries) = value {
        match entries.binary_search_by(|(k, _)| k.as_ref().cmp("schemaVersion")) {
            Ok(idx) => entries[idx].1 = BorrowedJson::UInt(version as u64),
            Err(idx) => entries.insert(
                idx,
                (
                    std::borrow::Cow::Borrowed("schemaVersion"),
                    BorrowedJson::UInt(version as u64),
                ),
            ),
        }
    }
}

fn add_json_str_exact_len(s: &str, len: &mut usize, limit: usize) -> bool {
    let bytes = s.as_bytes();
    let base = bytes.len().saturating_add(2);
    if base > limit.saturating_sub(*len) {
        return false;
    }
    let mut extra = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] >= 0x20 && bytes[i] < 0x80 && bytes[i] != b'"' && bytes[i] != b'\\' {
            i += crate::native_accel::json_plain_ascii_prefix(&bytes[i..]);
            if i >= bytes.len() {
                break;
            }
        }
        let b = bytes[i];
        if b < 0x20 {
            extra += match b {
                b'\x08' | b'\x09' | b'\x0a' | b'\x0c' | b'\x0d' => 1,
                _ => 5,
            };
        } else if b == b'"' || b == b'\\' {
            extra += 1;
        }
        i += 1;
    }
    let total = base.saturating_add(extra);
    if total > limit.saturating_sub(*len) {
        return false;
    }
    *len += total;
    true
}

fn add_borrowed_json_len(value: &BorrowedJson<'_>, len: &mut usize, limit: usize) -> bool {
    struct NumLen(usize);
    impl std::io::Write for NumLen {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    match value {
        BorrowedJson::Null | BorrowedJson::Bool(true) => {
            if 4 > limit.saturating_sub(*len) {
                return false;
            }
            *len += 4;
            true
        }
        BorrowedJson::Bool(false) => {
            if 5 > limit.saturating_sub(*len) {
                return false;
            }
            *len += 5;
            true
        }
        BorrowedJson::UInt(u) => {
            let mut c = NumLen(0);
            if serde_json::to_writer(&mut c, u).is_err() || c.0 > limit.saturating_sub(*len) {
                return false;
            }
            *len += c.0;
            true
        }
        BorrowedJson::Int(i) => {
            let mut c = NumLen(0);
            if serde_json::to_writer(&mut c, i).is_err() || c.0 > limit.saturating_sub(*len) {
                return false;
            }
            *len += c.0;
            true
        }
        BorrowedJson::Float(f) => {
            let mut c = NumLen(0);
            if !f.is_finite()
                || serde_json::to_writer(&mut c, f).is_err()
                || c.0 > limit.saturating_sub(*len)
            {
                return false;
            }
            *len += c.0;
            true
        }
        BorrowedJson::Str(s) => add_json_str_exact_len(s.as_ref(), len, limit),
        BorrowedJson::Array(items) => {
            let overhead = 2usize.saturating_add(items.len().saturating_sub(1));
            if overhead > limit.saturating_sub(*len) {
                return false;
            }
            *len += overhead;
            for item in items {
                if !add_borrowed_json_len(item, len, limit) {
                    return false;
                }
            }
            true
        }
        BorrowedJson::Object(entries) => {
            let overhead = 2usize
                .saturating_add(entries.len().saturating_sub(1))
                .saturating_add(entries.len());
            if overhead > limit.saturating_sub(*len) {
                return false;
            }
            *len += overhead;
            for (k, v) in entries {
                if !add_json_str_exact_len(k.as_ref(), len, limit)
                    || !add_borrowed_json_len(v, len, limit)
                {
                    return false;
                }
            }
            true
        }
    }
}

struct BorrowedDeError(String);

impl std::fmt::Display for BorrowedDeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::fmt::Debug for BorrowedDeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for BorrowedDeError {}

impl de::Error for BorrowedDeError {
    fn custom<T: std::fmt::Display>(msg: T) -> Self {
        BorrowedDeError(msg.to_string())
    }
}

struct BorrowedSeqAccess<'a, 'de>(std::slice::Iter<'a, BorrowedJson<'de>>);

impl<'de> SeqAccess<'de> for BorrowedSeqAccess<'_, 'de> {
    type Error = BorrowedDeError;

    fn next_element_seed<T: DeserializeSeed<'de>>(
        &mut self,
        seed: T,
    ) -> Result<Option<T::Value>, Self::Error> {
        match self.0.next() {
            Some(item) => seed.deserialize(item).map(Some),
            None => Ok(None),
        }
    }

    fn size_hint(&self) -> Option<usize> {
        Some(self.0.len())
    }
}

struct BorrowedMapAccess<'a, 'de> {
    iter: std::slice::Iter<'a, (std::borrow::Cow<'de, str>, BorrowedJson<'de>)>,
    value: Option<&'a BorrowedJson<'de>>,
}

struct BorrowedKeyDe<'a, 'de>(&'a std::borrow::Cow<'de, str>);

impl<'de> de::Deserializer<'de> for BorrowedKeyDe<'_, 'de> {
    type Error = BorrowedDeError;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self.0 {
            std::borrow::Cow::Borrowed(s) => visitor.visit_borrowed_str(s),
            std::borrow::Cow::Owned(s) => visitor.visit_str(s),
        }
    }

    fn deserialize_ignored_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        visitor.visit_unit()
    }

    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string
        bytes byte_buf option unit unit_struct newtype_struct seq tuple
        tuple_struct map struct enum identifier
    }
}

impl<'de> MapAccess<'de> for BorrowedMapAccess<'_, 'de> {
    type Error = BorrowedDeError;

    fn next_key_seed<K: DeserializeSeed<'de>>(
        &mut self,
        seed: K,
    ) -> Result<Option<K::Value>, Self::Error> {
        match self.iter.next() {
            Some((k, v)) => {
                self.value = Some(v);
                seed.deserialize(BorrowedKeyDe(k)).map(Some)
            }
            None => Ok(None),
        }
    }

    fn next_value_seed<V: DeserializeSeed<'de>>(
        &mut self,
        seed: V,
    ) -> Result<V::Value, Self::Error> {
        let v = self
            .value
            .take()
            .ok_or_else(|| BorrowedDeError("map value missing".into()))?;
        seed.deserialize(v)
    }

    fn size_hint(&self) -> Option<usize> {
        Some(self.iter.len())
    }
}

struct BorrowedEnumAccess<'a, 'de> {
    key: &'a std::borrow::Cow<'de, str>,
    value: &'a BorrowedJson<'de>,
}

impl<'a, 'de> de::EnumAccess<'de> for BorrowedEnumAccess<'a, 'de> {
    type Error = BorrowedDeError;
    type Variant = BorrowedVariantAccess<'a, 'de>;

    fn variant_seed<V: DeserializeSeed<'de>>(
        self,
        seed: V,
    ) -> Result<(V::Value, Self::Variant), Self::Error> {
        let variant = seed.deserialize(BorrowedKeyDe(self.key))?;
        Ok((variant, BorrowedVariantAccess(self.value)))
    }
}

struct BorrowedVariantAccess<'a, 'de>(&'a BorrowedJson<'de>);

impl<'de> de::VariantAccess<'de> for BorrowedVariantAccess<'_, 'de> {
    type Error = BorrowedDeError;

    fn unit_variant(self) -> Result<(), Self::Error> {
        serde::Deserialize::deserialize(self.0)
    }

    fn newtype_variant_seed<T: DeserializeSeed<'de>>(
        self,
        seed: T,
    ) -> Result<T::Value, Self::Error> {
        seed.deserialize(self.0)
    }

    fn tuple_variant<V: Visitor<'de>>(
        self,
        _len: usize,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        de::Deserializer::deserialize_seq(self.0, visitor)
    }

    fn struct_variant<V: Visitor<'de>>(
        self,
        _fields: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        de::Deserializer::deserialize_map(self.0, visitor)
    }
}

impl<'a, 'de> de::Deserializer<'de> for &'a BorrowedJson<'de> {
    type Error = BorrowedDeError;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            BorrowedJson::Null => visitor.visit_unit(),
            BorrowedJson::Bool(b) => visitor.visit_bool(*b),
            BorrowedJson::UInt(u) => visitor.visit_u64(*u),
            BorrowedJson::Int(i) => visitor.visit_i64(*i),
            BorrowedJson::Float(f) => visitor.visit_f64(*f),
            BorrowedJson::Str(std::borrow::Cow::Borrowed(s)) => visitor.visit_borrowed_str(s),
            BorrowedJson::Str(std::borrow::Cow::Owned(s)) => visitor.visit_str(s),
            BorrowedJson::Array(items) => visitor.visit_seq(BorrowedSeqAccess(items.iter())),
            BorrowedJson::Object(entries) => visitor.visit_map(BorrowedMapAccess {
                iter: entries.iter(),
                value: None,
            }),
        }
    }

    fn deserialize_f32<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            BorrowedJson::UInt(u) => visitor.visit_f32(*u as f32),
            BorrowedJson::Int(i) => visitor.visit_f32(*i as f32),
            BorrowedJson::Float(f) => visitor.visit_f32(*f as f32),
            _ => self.deserialize_any(visitor),
        }
    }

    fn deserialize_f64<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            BorrowedJson::UInt(u) => visitor.visit_f64(*u as f64),
            BorrowedJson::Int(i) => visitor.visit_f64(*i as f64),
            BorrowedJson::Float(f) => visitor.visit_f64(*f),
            _ => self.deserialize_any(visitor),
        }
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            BorrowedJson::Null => visitor.visit_none(),
            _ => visitor.visit_some(self),
        }
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(
        self,
        _name: &'static str,
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        _name: &'static str,
        _variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self {
            BorrowedJson::Str(std::borrow::Cow::Borrowed(s)) => visitor.visit_enum(
                de::value::BorrowedStrDeserializer::<BorrowedDeError>::new(s),
            ),
            BorrowedJson::Str(std::borrow::Cow::Owned(s)) => {
                visitor.visit_enum(de::value::StrDeserializer::<BorrowedDeError>::new(s))
            }
            BorrowedJson::Object(entries) if entries.len() == 1 => {
                visitor.visit_enum(BorrowedEnumAccess {
                    key: &entries[0].0,
                    value: &entries[0].1,
                })
            }
            _ => Err(de::Error::custom(
                "invalid type: expected string or single-entry enum map",
            )),
        }
    }

    fn deserialize_ignored_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        visitor.visit_unit()
    }

    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 char str string
        bytes byte_buf unit unit_struct seq tuple tuple_struct map struct identifier
    }
}

/// Encode raw authored JSON directly to `.fd` binary while verifying the exact
/// compact JSON byte budget, deserializing `Document` from the single-pass
/// borrowed representation, running `validate`, and borrowing unescaped strings
/// without allocating a `serde_json::Value` `BTreeMap` tree.
pub fn encode_json_str_validated<E>(
    json: &str,
    compact_limit: usize,
    validate: impl FnOnce(&Document) -> Result<(), E>,
    on_error: impl FnOnce(String) -> E,
    on_limit_exceeded: impl FnOnce() -> E,
) -> Result<Vec<u8>, E> {
    let borrowed: BorrowedJson<'_> = match serde_json::from_str(json) {
        Ok(value) => value,
        Err(error) => return Err(on_error(error.to_string())),
    };
    let mut compact_len = 0usize;
    if !add_borrowed_json_len(&borrowed, &mut compact_len, compact_limit) {
        return Err(on_limit_exceeded());
    }
    let document: Document = match serde::Deserialize::deserialize(&borrowed) {
        Ok(doc) => doc,
        Err(error) => return Err(on_error(error.to_string())),
    };
    validate(&document)?;
    // The writer reads the authored tree. Release the typed nodes and
    // embedded media before allocating the FD string table and payload.
    drop(document);
    let bytes = match encode_borrowed_json(&borrowed) {
        Ok(bytes) => bytes,
        Err(error) => return Err(on_error(error.to_string())),
    };
    if bytes.len() > compact_limit {
        return Err(on_limit_exceeded());
    }
    Ok(bytes)
}

/// Validate the typed document, then encode the authored JSON value.
/// Unknown fields the kernel ignores, explicit nulls, and `fdCompatibility`
/// payloads remain. This does not install extension handlers.
pub fn encode_authored_json(json: &str) -> Result<Vec<u8>, String> {
    crate::capacity::check_document_bytes(json.len())?;
    let mut borrowed: BorrowedJson<'_> = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let document: Document =
        serde::Deserialize::deserialize(&borrowed).map_err(|e| e.to_string())?;
    document.validate()?;
    let version = document.spatial_schema_version();
    if version != document.schema_version {
        patch_borrowed_schema_version(&mut borrowed, version);
    }
    drop(document);
    let bytes = encode_borrowed_json(&borrowed).map_err(|e| e.to_string())?;
    crate::capacity::check_document_bytes(bytes.len())?;
    Ok(bytes)
}

/// Decode a portable `.fd` binary directly to validated canonical JSON bytes
/// without constructing an intermediate `serde_json::Value` tree.
/// `extra_validate` runs after `Document::deserialize` and before streaming JSON.
pub fn decode_to_validated_json_bytes<E>(
    data: &[u8],
    limit: usize,
    normalize_spatial: bool,
    extra_validate: impl FnOnce(&Document) -> Result<(), E>,
    on_bin_error: impl FnOnce(Error) -> E,
    on_limit_exceeded: impl FnOnce() -> E,
) -> Result<Vec<u8>, E> {
    if data.len() > max_value_bytes() {
        return Err(on_bin_error(Error::Malformed(
            "DOCUMENT_RESOURCE_LIMIT: FD exceeds this session's resource allowance".into(),
        )));
    }
    let mut reader = match Reader::new(data) {
        Ok(reader) => reader,
        Err(error) => return Err(on_bin_error(error)),
    };
    let body_start = reader.pos;
    let document: Document = match decode_typed_from_reader(&mut reader, data.len()) {
        Ok(document) => document,
        Err(error) => return Err(on_bin_error(error)),
    };
    extra_validate(&document)?;
    let patch_schema = if normalize_spatial {
        let version = document.spatial_schema_version();
        (version != document.schema_version).then_some(version)
    } else {
        None
    };
    // The second pass reads the original wire bytes. Only the schema
    // decision needs to survive validation, even for noncanonical files.
    drop(document);
    let capacity = data
        .len()
        .saturating_add(data.len() / 4)
        .max(128)
        .min(limit);
    reader.pos = body_start;
    // Large string tables can dominate a file. Defer bulk writes so the
    // final allocation fits the heap released by the validation pass.
    let mut out = if data.len() >= 8 * 1024 * 1024 && body_start >= data.len() - data.len() / 4 {
        let mut out = LimitedJsonVec::new(0, limit);
        out.direct_capacity = capacity;
        out
    } else {
        LimitedJsonVec::new(capacity, limit)
    };
    let mut budget = crate::capacity::expanded_value_limit();
    let mut patched_schema = false;
    match write_bin_as_json(
        &mut reader,
        &mut out,
        0,
        &mut budget,
        patch_schema,
        &mut patched_schema,
    ) {
        Ok(()) if patch_schema.is_none() || patched_schema => {
            if reader.consumed() != data.len() {
                return Err(on_bin_error(InvalidPayload::TrailingBytes.error()));
            }
            if !out.deferred.is_empty() {
                out.materialize(0);
            }
            Ok(out.bytes)
        }
        Err(StreamErr::LimitExceeded) => Err(on_limit_exceeded()),
        Err(StreamErr::Bin(error)) => Err(on_bin_error(error)),
        Ok(()) | Err(StreamErr::Unsorted) => {
            // Non-canonical key order (or absent top-level schemaVersion that
            // must be inserted in sorted position): fall back to BTreeMap.
            drop(out);
            reader.pos = body_start;
            let mut value =
                match read_value(&mut reader, 0, &mut crate::capacity::expanded_value_limit()) {
                    Ok(value) => value,
                    Err(error) => return Err(on_bin_error(error)),
                };
            if reader.consumed() != data.len() {
                return Err(on_bin_error(InvalidPayload::TrailingBytes.error()));
            }
            if let Some(version) = patch_schema {
                value["schemaVersion"] = Value::from(version);
            }
            let mut fallback = LimitedJsonVec::new(capacity, limit);
            if let Err(error) = serde_json::to_writer(&mut fallback, &value) {
                if fallback.exceeded {
                    return Err(on_limit_exceeded());
                }
                return Err(on_bin_error(Error::Json(error.to_string())));
            }
            Ok(fallback.bytes)
        }
    }
}

/// Decode a portable file, validate it, and return the authored value tree.
pub fn decode_authored_json(data: &[u8]) -> Result<String, String> {
    let limit = crate::capacity::document_byte_limit();
    let bytes = decode_to_validated_json_bytes(
        data,
        limit,
        true,
        |document| document.validate(),
        |error| error.to_string(),
        || {
            crate::capacity::check_document_bytes(limit.saturating_add(1))
                .expect_err("limit + 1 exceeds document byte limit")
        },
    )?;
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) mod test_access {
    use super::*;
    pub fn roundtrip_varint(reader: &mut Reader<'_>) -> i64 {
        reader.varint().unwrap()
    }
    pub fn write_varint(writer: &mut Writer<'_>, value: i64) {
        writer.varint(value);
    }
    pub fn write_f64s(writer: &mut Writer<'_>, values: &[f64]) {
        for v in values {
            writer.f64(*v);
        }
    }
    pub fn read_f64s(reader: &mut Reader<'_>, count: usize) -> Vec<f64> {
        reader.f64_vec(count).unwrap()
    }
}

#[cfg(test)]
mod media_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facet::sample_node;

    fn document() -> Document {
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 1,
            color_management: None,
            raster_profile: None,
            id: "d1".into(),
            name: "Doc".into(),
            pages: vec![crate::scene::Page {
                guides: vec![],
                id: "p1".into(),
                name: "Page 1".into(),
                children: vec!["n1".into()],
                background: "#ffffff".into(),
                variable_modes: Default::default(),
            }],
            nodes: Default::default(),
            fonts: Default::default(),
            animations: Vec::new(),
        };
        let mut page = sample_node("p1", "page");
        page.children = vec!["n1".into()];
        let mut frame = sample_node("n1", "frame");
        frame.name = "Hero".into();
        frame.fills.push(crate::scene::Paint {
            kind: "solid".into(),
            color: "#112233".into(),
            ..crate::scene::Paint {
                transform: None,
                id: String::new(),
                kind: "solid".into(),
                color: String::new(),
                opacity: 1.,
                visible: true,
                angle: 0.,
                stops: Vec::new(),
                image: None,
                video: None,
                video_settings: None,
                fit: "cover".into(),
                blend: "normal".into(),
                adjust: None,
                tile: None,
                color_interpolation: None,
                spread_method: None,
                source_node_id: None,
                mesh: None,
                shader: None,
            }
        });
        doc.nodes.insert("p1".into(), page);
        doc.nodes.insert("n1".into(), frame);
        doc
    }

    #[test]
    fn local_video_fill_reopens_with_original_encoded_media_and_poster() {
        let mut doc = document();
        doc.nodes.remove("p1");
        let paint = &mut doc.nodes.get_mut("n1").unwrap().fills[0];
        paint.kind = "image".into();
        // A container header alone exercises file-format admission. The editor
        // only writes a media source after its browser decoder supplies a frame.
        // Admission requires the EBML magic followed by a `webm` DocType.
        use base64::Engine;
        let ebml_header = [
            0x1a, 0x45, 0xdf, 0xa3, 0x8f, 0x42, 0x82, 0x84, b'w', b'e', b'b', b'm', 0x42, 0x87,
            0x81, 0x02, 0x42, 0x85, 0x81, 0x02,
        ];
        paint.video = Some(
            format!(
                "data:video/webm;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(ebml_header)
            )
            .into(),
        );
        paint.image = Some("data:image/png;base64,iVBORw0KGgo=".into());
        assert!(doc.validate().unwrap_err().contains("schema 34"));
        doc.schema_version = 34;
        doc.validate().unwrap();
        let authored = serde_json::to_string(&doc).unwrap();
        let encoded = encode_authored_json(&authored).unwrap();
        let reopened: Document =
            serde_json::from_str(&decode_authored_json(&encoded).unwrap()).unwrap();
        assert_eq!(reopened.schema_version, 34);
        assert_eq!(reopened.nodes["n1"].fills[0], doc.nodes["n1"].fills[0]);
        doc.nodes.get_mut("n1").unwrap().fills[0].video =
            Some("https://example.invalid/movie.webm".into());
        assert!(
            doc.validate()
                .unwrap_err()
                .contains("Invalid local WebM or MP4")
        );
    }

    #[test]
    fn fd_extensions_survive_typed_binary_admission_and_history() {
        let mut doc = document();
        doc.nodes.remove("p1"); // Codec fixture has a synthetic page node; authored graph must not.
        doc.fd_compatibility = Some(
            serde_json::from_value(serde_json::json!({
                "contractVersion":1,"requiredCapabilities":[],"extensions":{
                    "org.example/metadata":{"array":[null,true,1.25,"文字"],"url":"file:///inert"}
                }
            }))
            .unwrap(),
        );
        doc.validate().unwrap();
        let metadata = doc.fd_compatibility.clone();
        crate::layout::resolve(&mut doc, &crate::font::Fonts::new()).unwrap();
        assert_eq!(doc.fd_compatibility, metadata);
        crate::validate_document_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        assert_eq!(
            decode(&encode(&doc)).unwrap().fd_compatibility,
            doc.fd_compatibility
        );
        let mut editor = crate::editing::DocumentEditor::new(doc.clone()).unwrap();
        let mut changed = doc.clone();
        changed.name = "Renamed".into();
        editor
            .apply(
                0,
                crate::editing::DocumentPatch::between(&doc, &changed).unwrap(),
            )
            .unwrap();
        assert_eq!(editor.document().fd_compatibility, doc.fd_compatibility);
        editor.undo().unwrap();
        editor.redo().unwrap();
        assert_eq!(editor.document().fd_compatibility, doc.fd_compatibility);
        // Envelope changes participate in typed history too; unknown required semantics cannot commit.
        let mut invalid = editor.document().clone();
        invalid
            .fd_compatibility
            .as_mut()
            .unwrap()
            .required_capabilities
            .push("org.example/render".into());
        let patch = crate::editing::DocumentPatch::between(editor.document(), &invalid).unwrap();
        assert!(editor.apply(editor.revision(), patch).is_err());
        assert_eq!(editor.document().fd_compatibility, doc.fd_compatibility);
        assert!(crate::validate_document_json(&serde_json::to_string(&invalid).unwrap()).is_err());
        let mut changed_metadata = editor.document().clone();
        changed_metadata
            .fd_compatibility
            .as_mut()
            .unwrap()
            .extensions
            .insert("org.example/new".into(), serde_json::json!({"safe":true}));
        editor
            .apply(
                editor.revision(),
                crate::editing::DocumentPatch::between(editor.document(), &changed_metadata)
                    .unwrap(),
            )
            .unwrap();
        assert_eq!(
            editor.document().fd_compatibility,
            changed_metadata.fd_compatibility
        );
        editor.undo().unwrap();
        assert_eq!(editor.document().fd_compatibility, doc.fd_compatibility);
        editor.redo().unwrap();
        assert_eq!(
            editor.document().fd_compatibility,
            changed_metadata.fd_compatibility
        );
    }

    fn bits(value: &serde_json::Value) -> u64 {
        value.as_f64().unwrap().to_bits()
    }
    #[test]
    fn portable_value_preserves_extensions_nulls_and_precision() {
        let mut value = serde_json::json!({"schemaVersion":9,"extensions":{"unicode":"玻璃🌈", "null":null,"precise":0.12345678901234567,"large":u64::MAX,"min":i64::MIN,"intOne":1}});
        value["negative"] = serde_json::Number::from_f64(-0.0).unwrap().into();
        value["positiveZero"] = serde_json::Number::from_f64(0.0).unwrap().into();
        value["floatOne"] = serde_json::Number::from_f64(1.0).unwrap().into();
        let restored = decode_value(&encode_value(&value).unwrap()).unwrap();
        assert_eq!(
            serde_json::to_string(&restored).unwrap(),
            serde_json::to_string(&value).unwrap()
        );
        assert_eq!(bits(&restored["negative"]), (-0.0f64).to_bits());
        assert_eq!(bits(&restored["positiveZero"]), 0.0f64.to_bits());
        assert!(restored["negative"].as_number().unwrap().is_f64());
        assert!(restored["positiveZero"].as_number().unwrap().is_f64());
        assert!(restored["floatOne"].as_number().unwrap().is_f64());
        let extensions = &restored["extensions"];
        assert!(extensions["intOne"].as_number().unwrap().is_u64());
        assert_eq!(extensions["large"].as_u64(), Some(u64::MAX));
        assert_eq!(extensions["min"].as_i64(), Some(i64::MIN));
        assert!(extensions["null"].is_null());
    }
    #[test]
    fn authored_json_keeps_ignored_fields_nulls_and_extension_numbers() {
        let mut doc = document();
        doc.nodes.remove("p1");
        doc.fd_compatibility = Some(serde_json::from_value(serde_json::json!({
            "contractVersion":1,"requiredCapabilities":[],"extensions":{"org.example/metadata":{"label":"inert"}}
        })).unwrap());
        let mut value = serde_json::to_value(&doc).unwrap();
        value["portableUnknown"] = serde_json::json!({"keep":true});
        value["nodes"]["n1"]["futureField"] = serde_json::json!("ignored");
        value["nodes"]["n1"]["layout"] = serde_json::Value::Null;
        value["fdCompatibility"]["extensions"]["org.example/metadata"]["signed"] =
            serde_json::Number::from_f64(-0.0).unwrap().into();
        value["fdCompatibility"]["extensions"]["org.example/metadata"]["float"] =
            serde_json::Number::from_f64(1.0).unwrap().into();
        value["nodes"]["n1"]["opacity"] = serde_json::Number::from_f64(-0.0).unwrap().into();
        let json = serde_json::to_string(&value).unwrap();
        let encoded = encode_authored_json(&json).unwrap();
        let decoded = decode_authored_json(&encoded).unwrap();
        assert_eq!(decoded, serde_json::to_string(&value).unwrap());
        let restored: serde_json::Value = serde_json::from_str(&decoded).unwrap();
        assert_eq!(restored["portableUnknown"]["keep"], true);
        assert_eq!(restored["nodes"]["n1"]["futureField"], "ignored");
        assert!(restored["nodes"]["n1"]["layout"].is_null());
        assert_eq!(
            bits(&restored["nodes"]["n1"]["opacity"]),
            (-0.0f64).to_bits()
        );
        assert_eq!(
            bits(&restored["fdCompatibility"]["extensions"]["org.example/metadata"]["signed"]),
            (-0.0f64).to_bits()
        );
        assert!(
            restored["fdCompatibility"]["extensions"]["org.example/metadata"]["float"]
                .as_number()
                .unwrap()
                .is_f64()
        );
        let typed = decode(&encoded).unwrap();
        assert_eq!(typed.nodes["n1"].opacity.to_bits(), (-0.0f64).to_bits());
        value["pages"][0]["guides"] =
            serde_json::json!([{"id":"g","axis":"x","position":1,"extra":true}]);
        let rejected = encode_authored_json(&serde_json::to_string(&value).unwrap()).unwrap_err();
        assert!(rejected.contains("unknown field"), "{rejected}");
        value["pages"][0].as_object_mut().unwrap().remove("guides");
        value["fdCompatibility"]["requiredCapabilities"] =
            serde_json::json!(["org.example/render"]);
        let required = encode_authored_json(&serde_json::to_string(&value).unwrap()).unwrap_err();
        assert!(required.contains("unsupported required"), "{required}");
    }
    #[test]
    fn duplicate_object_keys_and_invalid_string_table_text_are_rejected() {
        let mut writer = Writer::new();
        writer.u8(TAG_OBJECT);
        writer.varuint(2);
        writer.str_ref("k");
        writer.u8(TAG_NULL);
        writer.str_ref("k");
        writer.u8(TAG_TRUE);
        assert!(
            decode_value(&writer.finish())
                .unwrap_err()
                .to_string()
                .contains("duplicate")
        );
        let mut data = encode_value(&serde_json::json!({"label":"unique-string"})).unwrap();
        let at = data
            .windows(13)
            .position(|s| s == b"unique-string")
            .unwrap();
        data[at] = 0xff;
        assert!(
            decode_value(&data)
                .unwrap_err()
                .to_string()
                .contains("UTF-8")
        );
    }
    #[test]
    fn string_table_corruption_is_checked() {
        let mut data = encode_value(&serde_json::json!({"label":"unique-string"})).unwrap();
        let at = data
            .windows(13)
            .position(|s| s == b"unique-string")
            .unwrap();
        data[at] = b'X';
        assert!(matches!(decode_value(&data), Err(Error::ChecksumMismatch)));
    }
    #[test]
    fn legacy_version_one_is_readable() {
        let value = serde_json::json!({"before":"legacy"});
        let mut data = encode_value(&value).unwrap();
        let body = Reader::new(&data).unwrap().consumed();
        data[4..6].copy_from_slice(&1u16.to_le_bytes());
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(&data[body..]);
        data[6..14].copy_from_slice(&digest[..8]);
        assert_eq!(decode_value(&data).unwrap(), value);
    }
    #[test]
    fn malformed_value_limits_and_trailing_data_are_rejected() {
        let mut w = Writer::new();
        for _ in 0..130 {
            w.u8(TAG_ARRAY);
            w.varuint(1)
        }
        w.u8(TAG_NULL);
        assert!(decode_value(&w.finish()).is_err());
        let mut w = Writer::new();
        w.u8(TAG_NULL);
        w.u8(TAG_NULL);
        assert!(decode_value(&w.finish()).is_err());
        let mut w = Writer::new();
        w.u8(TAG_FLOAT);
        w.f64(f64::INFINITY);
        assert!(decode_value(&w.finish()).is_err());
        let mut r = Reader::for_body(&[255, 255, 255, 255, 255, 255, 255, 255, 255, 2]);
        assert!(r.varuint().is_err());
    }

    #[test]
    fn round_trips_document() {
        let doc = document();
        let bytes = encode(&doc);
        let decoded = decode(&bytes).unwrap();
        assert_eq!(decoded, doc);
    }

    #[test]
    fn round_trips_specification_source_and_kind() {
        let mut doc = document();
        doc.nodes.remove("p1");
        doc.schema_version = 10;
        let mut node = sample_node("n1", "text");
        node.name = "Specification".into();
        node.text = "# 规格\n\n- **Item**\n\n```text\n<tag>\n```\n".into();
        node.board = Some(Box::new(crate::scene::BoardContent {
            kind: "spec".into(),
            language: None,
            rows: None,
            columns: None,
        }));
        doc.nodes.insert(node.id.clone(), node);
        doc.validate().unwrap();
        let bytes = encode(&doc);
        let decoded = decode(&bytes).unwrap();
        assert_eq!(decoded, doc);
        doc.nodes.get_mut("n1").unwrap().kind = "rectangle".into();
        assert!(doc.validate().is_err());
    }

    #[test]
    fn rejects_corruption() {
        let bytes = encode(&document());
        let mut damaged = bytes.clone();
        let last = damaged.len() - 1;
        damaged[last] ^= 0xff;
        assert!(matches!(
            decode(&damaged),
            Err(Error::ChecksumMismatch) | Err(Error::Json(_))
        ));
    }

    #[test]
    fn rejects_bad_magic() {
        let mut bytes = encode(&document());
        bytes[0] = b'X';
        assert!(matches!(decode(&bytes), Err(Error::BadMagic)));
    }

    #[test]
    fn smaller_than_pretty_json_for_repetitive_docs() {
        let mut doc = document();
        for i in 0..60 {
            let mut node = sample_node(&format!("frame-{i}"), "frame");
            node.name = format!("Frame number {i} of the repeated set");
            node.kind = "frame".into();
            doc.nodes.insert(node.id.clone(), node);
        }
        let binary = encode(&doc).len();
        let json = serde_json::to_vec(&doc).unwrap().len();
        assert!(
            binary < json,
            "binary {binary} should beat json {json} on a repetitive document"
        );
    }

    #[test]
    fn varint_helpers_round_trip() {
        use test_access::*;
        let mut writer = Writer::new();
        write_varint(&mut writer, -42);
        write_f64s(&mut writer, &[1.5, -2.5]);
        let bytes = writer.finish();
        let mut reader = Reader::new(&bytes).unwrap();
        assert_eq!(roundtrip_varint(&mut reader), -42);
        assert_eq!(read_f64s(&mut reader, 2), vec![1.5, -2.5]);
    }

    #[test]
    fn large_base64_assets_borrow_without_duplicating_strings_and_match_wire_bytes_bit_for_bit() {
        // Construct a document carrying multi-megabyte inline Base64 image payloads
        // (plus shared references across nodes) and verify:
        // 1) Writer<'a> borrows &str slices directly from &Value (0 String clones);
        // 2) finish() preallocates the exact byte length without reallocating head;
        // 3) encoded .fd bytes and decoded authored JSON are 100% bit-identical to
        //    the legacy owned-String + table_writer reference implementation.
        let mut doc = document();
        doc.nodes.remove("p1");
        // Image admission decodes the payload, so the fixture must be a real
        // PNG. Stored (uncompressed, unfiltered) RGBA keeps both payloads at
        // exactly the same ~4 MiB Base64 length with different contents.
        fn stored_png_uri(seed: u8) -> String {
            use base64::Engine;
            use image::ImageEncoder;
            use image::codecs::png::{CompressionType, FilterType, PngEncoder};
            let (width, height) = (1024u32, 768u32);
            let pixels: Vec<u8> = (0..width as usize * height as usize * 4)
                .map(|i| seed.wrapping_add((i % 251) as u8))
                .collect();
            let mut png = Vec::new();
            PngEncoder::new_with_quality(
                &mut png,
                CompressionType::Uncompressed,
                FilterType::NoFilter,
            )
            .write_image(&pixels, width, height, image::ExtendedColorType::Rgba8)
            .unwrap();
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png)
            )
        }
        let large_image_a = stored_png_uri(0x41);
        let large_image_b = stored_png_uri(0x58);
        assert_eq!(large_image_a.len(), large_image_b.len());
        assert_ne!(large_image_a, large_image_b);
        doc.nodes.get_mut("n1").unwrap().fills[0].kind = "image".into();
        doc.nodes.get_mut("n1").unwrap().fills[0].image = Some(large_image_a.into());
        let mut second = sample_node("n2", "frame");
        second.name = "Card 2".into();
        let mut fill_repeat = doc.nodes["n1"].fills[0].clone();
        fill_repeat.id = "p-repeat".into();
        let mut fill_other = fill_repeat.clone();
        fill_other.id = "p-other".into();
        fill_other.image = Some(large_image_b.into());
        second.fills = vec![fill_repeat, fill_other];
        doc.pages[0].children.push("n2".into());
        doc.nodes.insert("n2".into(), second);

        let authored_json = serde_json::to_string(&doc).unwrap();
        let value: Value = serde_json::from_str(&authored_json).unwrap();
        let borrowed_target = value["nodes"]["n1"]["fills"][0]["image"].as_str().unwrap();

        let (body_cap, str_cap) = estimate_writer_capacity(&value);
        let mut writer = Writer::with_capacity(body_cap, str_cap);
        write_value(&mut writer, &value).unwrap();
        let interned = writer
            .strings
            .iter()
            .copied()
            .find(|entry| entry.len() == borrowed_target.len() && *entry == borrowed_target)
            .expect("large image string interned");
        assert!(
            std::ptr::eq(interned.as_ptr(), borrowed_target.as_ptr()),
            "Writer must borrow &str directly from Value without cloning large Base64 payloads"
        );
        let (&key_ref, _) = writer
            .index
            .get_key_value(borrowed_target)
            .expect("large image string indexed");
        assert!(std::ptr::eq(key_ref.as_ptr(), borrowed_target.as_ptr()));
        // Repeated Base64 image across n1 and n2 must still deduplicate to a single table entry.
        assert_eq!(
            writer
                .strings
                .iter()
                .filter(|entry| entry.len() == borrowed_target.len())
                .count(),
            2
        );

        let finished = writer.finish();
        assert_eq!(
            finished.capacity(),
            finished.len(),
            "finish() must preallocate exact output length without reallocation slack"
        );

        // Reference legacy assembly: owned String table + separate table buffer.
        let legacy_bytes = {
            let mut body = Vec::new();
            let mut strings: Vec<String> = Vec::new();
            let mut index: std::collections::HashMap<String, u32> = Default::default();
            fn legacy_str(
                out: &mut Vec<u8>,
                strings: &mut Vec<String>,
                index: &mut std::collections::HashMap<String, u32>,
                s: &str,
            ) {
                let id = match index.get(s) {
                    Some(&i) => i,
                    None => {
                        let id = strings.len() as u32;
                        index.insert(s.to_owned(), id);
                        strings.push(s.to_owned());
                        id
                    }
                };
                push_varuint(out, id as u64);
            }
            fn legacy_write(
                out: &mut Vec<u8>,
                strings: &mut Vec<String>,
                index: &mut std::collections::HashMap<String, u32>,
                v: &Value,
            ) {
                match v {
                    Value::Null => out.push(TAG_NULL),
                    Value::Bool(false) => out.push(TAG_FALSE),
                    Value::Bool(true) => out.push(TAG_TRUE),
                    Value::Number(n) => {
                        if let Some(u) = n.as_u64() {
                            out.push(TAG_UINT);
                            push_varuint(out, u);
                        } else if let Some(i) = n.as_i64() {
                            out.push(TAG_INT);
                            let bits = i as u64;
                            push_varuint(out, (bits << 1) ^ (bits >> 63).wrapping_neg());
                        } else {
                            out.push(TAG_FLOAT);
                            out.extend_from_slice(&n.as_f64().unwrap().to_bits().to_le_bytes());
                        }
                    }
                    Value::String(s) => {
                        out.push(TAG_STR);
                        legacy_str(out, strings, index, s);
                    }
                    Value::Array(items) => {
                        out.push(TAG_ARRAY);
                        push_varuint(out, items.len() as u64);
                        for item in items {
                            legacy_write(out, strings, index, item);
                        }
                    }
                    Value::Object(map) => {
                        out.push(TAG_OBJECT);
                        push_varuint(out, map.len() as u64);
                        for (k, item) in map {
                            legacy_str(out, strings, index, k);
                            legacy_write(out, strings, index, item);
                        }
                    }
                }
            }
            legacy_write(&mut body, &mut strings, &mut index, &value);
            let mut head = Vec::new();
            head.extend_from_slice(&MAGIC);
            head.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
            head.extend_from_slice(&[0; 8]);
            push_varuint(&mut head, strings.len() as u64);
            for s in &strings {
                push_varuint(&mut head, s.len() as u64);
                head.extend_from_slice(s.as_bytes());
            }
            head.extend_from_slice(&body);
            use sha2::{Digest, Sha256};
            let digest = Sha256::digest(&head[14..]);
            head[6..14].copy_from_slice(&digest[..8]);
            head
        };
        assert_eq!(finished, legacy_bytes);

        let encoded = encode_authored_json(&authored_json).unwrap();
        assert_eq!(encoded, legacy_bytes);
        let decoded = decode_authored_json(&encoded).unwrap();
        assert_eq!(decoded, serde_json::to_string(&value).unwrap());

        // Warm-up + 5-iteration micro-benchmark comparing legacy owned-String +
        // unreserved table_writer encoding against borrowed Writer<'a> + exact preallocation.
        for _ in 0..2 {
            let _ = encode_value(&value).unwrap();
        }
        let legacy_encode = |v: &Value| -> Vec<u8> {
            let mut body = Vec::new();
            let mut strings: Vec<String> = Vec::new();
            let mut index: std::collections::HashMap<String, u32> = Default::default();
            fn legacy_str(
                out: &mut Vec<u8>,
                strings: &mut Vec<String>,
                index: &mut std::collections::HashMap<String, u32>,
                s: &str,
            ) {
                let id = match index.get(s) {
                    Some(&i) => i,
                    None => {
                        let id = strings.len() as u32;
                        index.insert(s.to_owned(), id);
                        strings.push(s.to_owned());
                        id
                    }
                };
                push_varuint(out, id as u64);
            }
            fn legacy_write(
                out: &mut Vec<u8>,
                strings: &mut Vec<String>,
                index: &mut std::collections::HashMap<String, u32>,
                v: &Value,
            ) {
                match v {
                    Value::Null => out.push(TAG_NULL),
                    Value::Bool(false) => out.push(TAG_FALSE),
                    Value::Bool(true) => out.push(TAG_TRUE),
                    Value::Number(n) => {
                        if let Some(u) = n.as_u64() {
                            out.push(TAG_UINT);
                            push_varuint(out, u);
                        } else if let Some(i) = n.as_i64() {
                            out.push(TAG_INT);
                            let bits = i as u64;
                            push_varuint(out, (bits << 1) ^ (bits >> 63).wrapping_neg());
                        } else {
                            out.push(TAG_FLOAT);
                            out.extend_from_slice(&n.as_f64().unwrap().to_bits().to_le_bytes());
                        }
                    }
                    Value::String(s) => {
                        out.push(TAG_STR);
                        legacy_str(out, strings, index, s);
                    }
                    Value::Array(items) => {
                        out.push(TAG_ARRAY);
                        push_varuint(out, items.len() as u64);
                        for item in items {
                            legacy_write(out, strings, index, item);
                        }
                    }
                    Value::Object(map) => {
                        out.push(TAG_OBJECT);
                        push_varuint(out, map.len() as u64);
                        for (k, item) in map {
                            legacy_str(out, strings, index, k);
                            legacy_write(out, strings, index, item);
                        }
                    }
                }
            }
            legacy_write(&mut body, &mut strings, &mut index, v);
            let mut head = Vec::with_capacity(16 + body.len());
            head.extend_from_slice(&MAGIC);
            head.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
            head.extend_from_slice(&[0; 8]);
            let mut table = Vec::new();
            push_varuint(&mut table, strings.len() as u64);
            for s in &strings {
                push_varuint(&mut table, s.len() as u64);
                table.extend_from_slice(s.as_bytes());
            }
            head.extend_from_slice(&table);
            head.append(&mut body);
            use sha2::{Digest, Sha256};
            let digest = Sha256::digest(&head[14..]);
            head[6..14].copy_from_slice(&digest[..8]);
            head
        };
        let _ = legacy_encode(&value);
        let t_legacy = std::time::Instant::now();
        for _ in 0..5 {
            assert_eq!(
                std::hint::black_box(legacy_encode(&value)).len(),
                encoded.len()
            );
        }
        let legacy_ms = t_legacy.elapsed().as_secs_f64() * 1000.0 / 5.0;

        let t_new = std::time::Instant::now();
        for _ in 0..5 {
            assert_eq!(
                std::hint::black_box(encode_value(&value).unwrap()).len(),
                encoded.len()
            );
        }
        let new_ms = t_new.elapsed().as_secs_f64() * 1000.0 / 5.0;
        println!(
            "[bench:rust-binfmt:12MiB-json-8MiB-unique-b64] legacy_encode={legacy_ms:.2}ms -> zero_dup_encode={new_ms:.2}ms (speedup={:.2}x, cloned_string_mib=16->0)",
            legacy_ms / new_ms.max(0.001)
        );
    }

    #[test]
    fn direct_decode_and_borrowed_encode_match_legacy_value_path_bit_for_bit() {
        // Exercises unsorted input keys, duplicate keys (last-writer-wins),
        // escaped strings (all control bytes, quotes, backslashes, UTF-8),
        // negative zero / float / signed int / u64, explicit nulls, unknown
        // extension fields, and unsorted binary fallback.
        let escaped_str = "line1\n\t\"quote\"\\slash\u{0001}\u{001f}中文🎨";
        let raw_json = format!(
            r##"{{
                "zExtra": [null, true, false, -0.0, 1.0, -42, 9007199254740991, {escaped}],
                "nodes": {{
                    "n1": {{
                        "width": 10,
                        "width": 120.5,
                        "height": 64.0,
                        "id": "n1",
                        "kind": "rectangle",
                        "name": {escaped},
                        "fills": [{{"kind": "solid", "color": "#112233", "opacity": 0.5}}],
                        "customNull": null
                    }}
                }},
                "pages": [{{"children": ["n1"], "background": "#ffffff", "name": "Page 1", "id": "p1"}}],
                "name": "Duplicate & Escaped Test",
                "id": "doc-parity",
                "schemaVersion": 23
            }}"##,
            escaped = serde_json::to_string(escaped_str).unwrap()
        );
        let value: Value = serde_json::from_str(&raw_json).unwrap();
        let legacy_bytes = encode_value(&value).unwrap();
        let new_bytes = encode_authored_json(&raw_json).unwrap();
        assert_eq!(
            new_bytes, legacy_bytes,
            "encode_authored_json must be bit-for-bit identical"
        );

        let legacy_doc: Document =
            serde_json::from_value(decode_value(&new_bytes).unwrap()).unwrap();
        let direct_doc = decode(&new_bytes).unwrap();
        assert_eq!(
            direct_doc, legacy_doc,
            "direct binfmt::decode must match Value decode"
        );

        let legacy_json = serde_json::to_string(&value).unwrap();
        let direct_json = decode_authored_json(&new_bytes).unwrap();
        assert_eq!(
            direct_json, legacy_json,
            "streaming decode_authored_json must be byte-exact"
        );

        // Exact compact JSON limit boundary in encode_json_str_validated:
        // must fail with limit error BEFORE running `validate`.
        let exact_len = legacy_json.len();
        let ok_encoded = encode_json_str_validated(
            &raw_json,
            exact_len,
            |_doc| Ok::<(), &'static str>(()),
            |_| "err",
            || "limit",
        )
        .unwrap();
        assert_eq!(ok_encoded, legacy_bytes);
        let mut validate_called = false;
        let too_large = encode_json_str_validated(
            &raw_json,
            exact_len - 1,
            |_doc| {
                validate_called = true;
                Err::<(), &'static str>("validate")
            },
            |_| "err",
            || "limit",
        );
        assert_eq!(too_large, Err("limit"));
        assert!(!validate_called, "compact byte limit must precede validate");

        // Unsorted handcrafted binary payload must still decode identically via fallback.
        let mut w = Writer::new();
        w.u8(TAG_OBJECT);
        w.varuint(5);
        w.str_ref("schemaVersion");
        w.u8(TAG_UINT);
        w.varuint(1);
        w.str_ref("pages");
        w.u8(TAG_ARRAY);
        w.varuint(1);
        w.u8(TAG_OBJECT);
        w.varuint(4);
        w.str_ref("name");
        w.u8(TAG_STR);
        w.str_ref("P");
        w.str_ref("id");
        w.u8(TAG_STR);
        w.str_ref("p1");
        w.str_ref("children");
        w.u8(TAG_ARRAY);
        w.varuint(0);
        w.str_ref("background");
        w.u8(TAG_STR);
        w.str_ref("#ffffff");
        w.str_ref("nodes");
        w.u8(TAG_OBJECT);
        w.varuint(0);
        w.str_ref("name");
        w.u8(TAG_STR);
        w.str_ref("Unsorted");
        w.str_ref("id");
        w.u8(TAG_STR);
        w.str_ref("d1");
        let unsorted_bin = w.finish();
        let unsorted_val = decode_value(&unsorted_bin).unwrap();
        assert_eq!(
            decode_authored_json(&unsorted_bin).unwrap(),
            serde_json::to_string(&unsorted_val).unwrap()
        );
        let expected_unsorted_doc: Document = serde_json::from_value(unsorted_val).unwrap();
        assert_eq!(decode(&unsorted_bin).unwrap(), expected_unsorted_doc);
    }

    #[test]
    fn str_ref_rejects_u32_overflow_index_across_all_decoders() {
        // Reproduces #7954: replacing string-table ref 0x00 with 5-byte varuint
        // 0x1_0000_0000 ([0x80, 0x80, 0x80, 0x80, 0x10]) wrapped to index 0 on
        // 32-bit wasm32 when `read_str_ref` used `varuint()? as usize`.
        let mut doc = document();
        doc.nodes.remove("p1");
        let authored_json = serde_json::to_string(&doc).unwrap();
        let encoded = encode_authored_json(&authored_json).unwrap();
        let reader = Reader::new(&encoded).unwrap();
        let body_start = reader.pos;
        assert_eq!(encoded[body_start], TAG_OBJECT);
        // After TAG_OBJECT and the map-len varuint comes the first object key str_ref (0x00).
        let mut cursor = body_start + 1;
        while encoded[cursor] & 0x80 != 0 {
            cursor += 1;
        }
        let first_key_ref = cursor + 1;
        assert_eq!(encoded[first_key_ref], 0x00);

        let mut patched = Vec::with_capacity(encoded.len() + 4);
        patched.extend_from_slice(&encoded[..first_key_ref]);
        patched.extend_from_slice(&[0x80, 0x80, 0x80, 0x80, 0x10]); // 0x1_0000_0000
        patched.extend_from_slice(&encoded[first_key_ref + 1..]);
        let digest = body_digest(&patched[14..]);
        patched[6..14].copy_from_slice(&digest[..8]);

        assert!(decode_authored_json(&patched).is_err());
        assert!(decode_value(&patched).is_err());
        assert!(decode(&patched).is_err());

        // Also test a string-value ref patched to 0x1_0000_0000 and u64::MAX.
        for bad_id in [0x1_0000_0000_u64, u64::MAX] {
            let mut body = Vec::new();
            body.push(TAG_STR);
            push_varuint(&mut body, bad_id);
            let mut payload = Vec::new();
            payload.extend_from_slice(&MAGIC);
            payload.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
            payload.extend_from_slice(&[0; 8]);
            push_varuint(&mut payload, 1); // 1 string in table: ""
            push_varuint(&mut payload, 0);
            payload.extend_from_slice(&body);
            let digest = body_digest(&payload[14..]);
            payload[6..14].copy_from_slice(&digest[..8]);
            assert!(decode_authored_json(&payload).is_err());
            assert!(decode_value(&payload).is_err());
            assert!(decode(&payload).is_err());
        }
    }
}
