//! Exact serde data without JSON text parsing. Geometry retains separate f32 words.
//! Tags: end/null/bool/f64/string/new-string/array/map. Strings are interned per record.
use serde::ser::{
    self, Impossible, Serialize, SerializeMap, SerializeSeq, SerializeStruct,
    SerializeStructVariant, SerializeTuple, SerializeTupleStruct, SerializeTupleVariant,
};

#[derive(Debug)]
pub struct Error(String);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
impl ser::Error for Error {
    fn custom<T: std::fmt::Display>(message: T) -> Self {
        Self(message.to_string())
    }
}

pub fn encode<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, String> {
    let mut writer = Writer::with_capacity(256, 32);
    value.serialize(&mut writer).map_err(|e| e.to_string())?;
    Ok(writer.bytes)
}

/// A frame encodes hundreds of independent records. Reuse allocation space
/// and exact scalar spellings, while each record still starts its own string
/// dictionary and assigns the same wire IDs as a standalone encoding.
pub struct Batch {
    writer: Writer,
    aux: Writer,
}

impl Batch {
    pub fn new() -> Self {
        let mut writer = Writer::with_capacity(1024, 512);
        writer.scalar_cache = Some(Box::new([(0, 0.); 256]));
        Self {
            writer,
            aux: Writer::with_capacity(128, 32),
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn encode<T: Serialize + ?Sized>(&mut self, value: &T) -> Result<Vec<u8>, String> {
        Ok(self.encode_slice(value)?.to_vec())
    }

    pub fn encode_slice<T: Serialize + ?Sized>(&mut self, value: &T) -> Result<&[u8], String> {
        self.record_slice(value, false)
    }

    /// Compiled path addresses are relocatable. Preserve every other field.
    #[cfg(any(test, feature = "test-support"))]
    pub fn encode_source<T: Serialize + ?Sized>(&mut self, value: &T) -> Result<Vec<u8>, String> {
        Ok(self.record_slice(value, true)?.to_vec())
    }

    /// Encode canonical node bytes starting with the `"node"` field interned at
    /// wire ID 0 and relocatable `"first"` offsets zeroed, matching the single-pass
    /// `NodeResource` canonical slice byte-for-byte.
    pub fn append_node_source<T: Serialize + ?Sized>(
        &mut self,
        node: &T,
        out: &mut Vec<u8>,
    ) -> Result<(), String> {
        self.writer.reset(true, false);
        self.writer.bytes.push(8);
        self.writer.field("node").map_err(|e| e.to_string())?;
        let start = self.writer.bytes.len();
        node.serialize(&mut self.writer).map_err(|e| e.to_string())?;
        let canonical = &self.writer.bytes[start..];
        let len = u32::try_from(canonical.len()).map_err(|_| String::from("Source identity too large"))?;
        out.reserve(4 + canonical.len());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(canonical);
        Ok(())
    }

    /// Begin encoding `NodeResource { node, source_identity }`. When
    /// `track_first_offsets` is set and every `"first"` struct field serialized
    /// as an exact finite number, returns the encoded `node` slice and relative
    /// 8-byte payload offsets of those `"first"` fields so the caller can form
    /// the canonical source key without serializing `node` a second time.
    pub fn begin_node_resource<T: Serialize + ?Sized>(
        &mut self,
        node: &T,
        track_first_offsets: bool,
    ) -> Result<Option<(&[u8], &[usize])>, String> {
        self.writer.reset(false, track_first_offsets);
        self.writer.bytes.push(8);
        self.writer.field("node").map_err(|e| e.to_string())?;
        let start = self.writer.bytes.len();
        self.writer.node_start = start;
        node.serialize(&mut self.writer).map_err(|e| e.to_string())?;
        self.writer.track_first_offsets = false;
        if self.writer.first_offsets_exact {
            Ok(Some((&self.writer.bytes[start..], &self.writer.first_offsets)))
        } else {
            Ok(None)
        }
    }

    pub fn child_list_reference(&mut self, id: u32) -> Result<(), String> {
        self.writer.field("childList").map_err(|e| e.to_string())?;
        self.writer.number(f64::from(id));
        Ok(())
    }

    /// Complete the in-progress `NodeResource` started by `begin_node_resource`.
    pub fn finish_node_resource(&mut self, source_identity: u32) -> Result<&[u8], String> {
        self.writer.field("sourceIdentity").map_err(|e| e.to_string())?;
        self.writer.number(f64::from(source_identity));
        self.writer.bytes.push(0);
        Ok(&self.writer.bytes)
    }

    /// Encode an auxiliary record (such as child source identities) without
    /// disturbing an in-progress `NodeResource` in `self.writer`.
    pub fn append_aux<T: Serialize + ?Sized>(
        &mut self,
        value: &T,
        out: &mut Vec<u8>,
    ) -> Result<(), String> {
        self.aux.reset(false, false);
        value.serialize(&mut self.aux).map_err(|e| e.to_string())?;
        out.extend_from_slice(&self.aux.bytes);
        Ok(())
    }

    fn record_slice<T: Serialize + ?Sized>(&mut self, value: &T, zero_offsets: bool) -> Result<&[u8], String> {
        self.writer.reset(zero_offsets, false);
        value.serialize(&mut self.writer).map_err(|e| e.to_string())?;
        Ok(&self.writer.bytes)
    }
}

/// Producer-only marker. Its wire representation is still an ordinary u32
/// encoded as f64; a source replay may update that field, never scene words.
pub struct FrameSequence(pub u32);
impl Serialize for FrameSequence {
    fn serialize<S: ser::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_newtype_struct("GpuFrameSequence", &self.0)
    }
}

pub fn encode_frame<T: Serialize + ?Sized>(
    value: &T,
    estimated_strings: usize,
) -> Result<(Vec<u8>, usize), String> {
    let byte_cap = 512usize.saturating_add(estimated_strings.saturating_mul(32)).min(4 * 1024 * 1024);
    let slot_cap = estimated_strings.saturating_mul(2).clamp(64, 1 << 20);
    let mut writer = Writer::with_capacity(byte_cap, slot_cap);
    value.serialize(&mut writer).map_err(|e| e.to_string())?;
    let offset = writer.sequence_offset.ok_or("Missing frame sequence marker")?;
    Ok((writer.bytes, offset))
}

#[derive(Clone, Copy, Default)]
struct StringSlot {
    hash: u64,
    offset: u32,
    len: u32,
    id: u32,
    generation: u32,
}

fn hash_str(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64 ^ (bytes.len() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let mut chunks = bytes.chunks_exact(8);
    for chunk in &mut chunks {
        let word = u64::from_le_bytes(chunk.try_into().unwrap());
        h = (h ^ word).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut tail = 0u64;
        for (i, &b) in rem.iter().enumerate() {
            tail |= (b as u64) << (i * 8);
        }
        h = (h ^ tail).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    h ^ (h >> 32)
}

struct Writer {
    bytes: Vec<u8>,
    slots: Vec<StringSlot>,
    generation: u32,
    string_count: u32,
    zero_offsets: bool,
    track_first_offsets: bool,
    first_offsets_exact: bool,
    node_start: usize,
    first_offsets: Vec<usize>,
    sequence_offset: Option<usize>,
    scalar_cache: Option<Box<[(u32, f64); 256]>>,
    field_ids: [(usize, u32, u32, usize); FIELD_ID_CACHE],
}

const FIELD_ID_CACHE: usize = 256;

impl Writer {
    fn with_capacity(byte_cap: usize, slot_cap: usize) -> Self {
        let cap = slot_cap.max(16).next_power_of_two();
        Self {
            bytes: Vec::with_capacity(byte_cap),
            slots: vec![StringSlot::default(); cap],
            generation: 1,
            string_count: 0,
            zero_offsets: false,
            track_first_offsets: false,
            first_offsets_exact: false,
            node_start: 0,
            first_offsets: Vec::new(),
            sequence_offset: None,
            scalar_cache: None,
            field_ids: [(0, 0, 0, 0); FIELD_ID_CACHE],
        }
    }

    fn reset(&mut self, zero_offsets: bool, track_first_offsets: bool) {
        self.bytes.clear();
        self.generation = self.generation.wrapping_add(1);
        if self.generation == 0 {
            self.slots.fill(StringSlot::default());
            self.field_ids = [(0, 0, 0, 0); FIELD_ID_CACHE];
            self.generation = 1;
        }
        self.string_count = 0;
        self.zero_offsets = zero_offsets;
        self.track_first_offsets = track_first_offsets;
        self.first_offsets_exact = track_first_offsets;
        self.node_start = 0;
        self.first_offsets.clear();
        self.sequence_offset = None;
    }

    #[inline]
    fn number(&mut self, n: f64) {
        if !n.is_finite() {
            self.bytes.push(1);
        } else {
            let mut buf = [4u8; 9];
            buf[1..].copy_from_slice(&n.to_le_bytes());
            self.bytes.extend_from_slice(&buf);
        }
    }

    fn grow_slots(&mut self) {
        let new_len = self.slots.len().checked_mul(2).expect("string table capacity overflow");
        let mut next = vec![StringSlot::default(); new_len];
        let mask = new_len - 1;
        let generation = self.generation;
        for slot in &self.slots {
            if slot.generation != generation {
                continue;
            }
            let mut idx = (slot.hash as usize) & mask;
            while next[idx].generation == generation {
                idx = (idx + 1) & mask;
            }
            next[idx] = *slot;
        }
        self.slots = next;
    }

    // Content-based string interner backed directly by `self.bytes`. Dynamic
    // strings and static field names share identical wire IDs in insertion
    // order without allocating owned `String` keys per record.
    fn text(&mut self, value: &str) -> Result<(), Error> {
        self.text_hashed(value, hash_str(value.as_bytes()))
    }

    fn text_hashed(&mut self, value: &str, hash: u64) -> Result<(), Error> {
        let raw = value.as_bytes();
        let generation = self.generation;
        let mut mask = self.slots.len() - 1;
        let mut idx = (hash as usize) & mask;
        loop {
            let slot = self.slots[idx];
            if slot.generation != generation {
                break;
            }
            if slot.hash == hash && slot.len as usize == raw.len() {
                let start = slot.offset as usize;
                if &self.bytes[start..start + raw.len()] == raw {
                    let mut buf = [5u8; 5];
                    buf[1..].copy_from_slice(&slot.id.to_le_bytes());
                    self.bytes.extend_from_slice(&buf);
                    return Ok(());
                }
            }
            idx = (idx + 1) & mask;
        }
        let length = u32::try_from(raw.len()).map_err(ser::Error::custom)?;
        let index = self.string_count;
        self.string_count = index.checked_add(1).ok_or_else(|| ser::Error::custom("Frame string table overflow"))?;
        if (self.string_count as usize) * 2 > self.slots.len() {
            self.grow_slots();
            mask = self.slots.len() - 1;
            idx = (hash as usize) & mask;
            while self.slots[idx].generation == generation {
                idx = (idx + 1) & mask;
            }
        }
        let mut header = [6u8; 5];
        header[1..].copy_from_slice(&length.to_le_bytes());
        self.bytes.reserve(5 + raw.len());
        self.bytes.extend_from_slice(&header);
        let offset = u32::try_from(self.bytes.len()).map_err(ser::Error::custom)?;
        self.bytes.extend_from_slice(raw);
        self.slots[idx] = StringSlot { hash, offset, len: length, id: index, generation };
        Ok(())
    }

    #[inline]
    fn field(&mut self, value: &'static str) -> Result<(), Error> {
        // A static slice and its prefix can share an address. Both the
        // length and the current string-table generation must also match.
        let address = value.as_ptr() as usize;
        let index = (address >> 3) & (FIELD_ID_CACHE - 1);
        let cached = self.field_ids[index];
        if cached.0 == address && cached.1 == self.generation && cached.3 == value.len() {
            let mut buf = [5u8; 5];
            buf[1..].copy_from_slice(&cached.2.to_le_bytes());
            self.bytes.extend_from_slice(&buf);
            return Ok(());
        }
        let before = self.string_count;
        self.text(value)?;
        if self.string_count == before.wrapping_add(1) {
            self.field_ids[index] = (address, self.generation, before, value.len());
        }
        Ok(())
    }
}

struct KeySerializer<'a>(&'a mut Writer);

macro_rules! key_int {
    ($name:ident, $ty:ty) => {
        fn $name(self, value: $ty) -> Result<(), Error> {
            self.0.text(&value.to_string())
        }
    };
}

macro_rules! key_reject_compound {
    ($name:ident, $($arg:ty),*) => {
        fn $name(self, $(_: $arg),*) -> Result<Impossible<(), Error>, Error> {
            Err(ser::Error::custom("Non-string frame map key"))
        }
    };
}

impl<'a> ser::Serializer for KeySerializer<'a> {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = Impossible<(), Error>;
    type SerializeTuple = Impossible<(), Error>;
    type SerializeTupleStruct = Impossible<(), Error>;
    type SerializeTupleVariant = Impossible<(), Error>;
    type SerializeMap = Impossible<(), Error>;
    type SerializeStruct = Impossible<(), Error>;
    type SerializeStructVariant = Impossible<(), Error>;

    fn serialize_str(self, v: &str) -> Result<(), Error> {
        self.0.text(v)
    }
    fn serialize_char(self, v: char) -> Result<(), Error> {
        let mut buf = [0u8; 4];
        self.0.text(v.encode_utf8(&mut buf))
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, v: &'static str) -> Result<(), Error> {
        self.0.field(v)
    }
    key_int!(serialize_i8, i8);
    key_int!(serialize_i16, i16);
    key_int!(serialize_i32, i32);
    key_int!(serialize_i64, i64);
    key_int!(serialize_i128, i128);
    key_int!(serialize_u8, u8);
    key_int!(serialize_u16, u16);
    key_int!(serialize_u32, u32);
    key_int!(serialize_u64, u64);
    key_int!(serialize_u128, u128);
    fn serialize_f32(self, v: f32) -> Result<(), Error> {
        if v.is_finite() {
            self.0.text(zmij::Buffer::new().format_finite(v))
        } else {
            Err(ser::Error::custom("Non-string frame map key"))
        }
    }
    fn serialize_f64(self, v: f64) -> Result<(), Error> {
        if v.is_finite() {
            self.0.text(zmij::Buffer::new().format_finite(v))
        } else {
            Err(ser::Error::custom("Non-string frame map key"))
        }
    }
    fn serialize_some<T: Serialize + ?Sized>(self, v: &T) -> Result<(), Error> {
        v.serialize(self)
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, _: &'static str, v: &T) -> Result<(), Error> {
        v.serialize(self)
    }
    fn serialize_bool(self, _: bool) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    fn serialize_none(self) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    fn serialize_unit(self) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(self, _: &'static str, _: u32, _: &'static str, _: &T) -> Result<(), Error> {
        Err(ser::Error::custom("Non-string frame map key"))
    }
    key_reject_compound!(serialize_seq, Option<usize>);
    key_reject_compound!(serialize_tuple, usize);
    key_reject_compound!(serialize_tuple_struct, &'static str, usize);
    key_reject_compound!(serialize_tuple_variant, &'static str, u32, &'static str, usize);
    key_reject_compound!(serialize_map, Option<usize>);
    key_reject_compound!(serialize_struct, &'static str, usize);
    key_reject_compound!(serialize_struct_variant, &'static str, u32, &'static str, usize);
    fn is_human_readable(&self) -> bool {
        true
    }
}

struct Compound<'a> {
    writer: &'a mut Writer,
    extra: bool,
}

macro_rules! number {
    ($name:ident, $ty:ty) => {
        fn $name(self, value: $ty) -> Result<(), Error> {
            self.number(value as f64);
            Ok(())
        }
    };
}

impl<'a> ser::Serializer for &'a mut Writer {
    type Ok = ();
    type Error = Error;
    type SerializeSeq = Compound<'a>;
    type SerializeTuple = Compound<'a>;
    type SerializeTupleStruct = Compound<'a>;
    type SerializeTupleVariant = Compound<'a>;
    type SerializeMap = Compound<'a>;
    type SerializeStruct = Compound<'a>;
    type SerializeStructVariant = Compound<'a>;

    fn serialize_bool(self, v: bool) -> Result<(), Error> {
        self.bytes.push(if v { 3 } else { 2 });
        Ok(())
    }
    number!(serialize_i8, i8);
    number!(serialize_i16, i16);
    number!(serialize_i32, i32);
    number!(serialize_i64, i64);
    number!(serialize_i128, i128);
    number!(serialize_u8, u8);
    number!(serialize_u16, u16);
    number!(serialize_u32, u32);
    number!(serialize_u64, u64);
    number!(serialize_u128, u128);

    fn serialize_f32(self, v: f32) -> Result<(), Error> {
        // Preserve the old serde_json f32 spelling's binary64 interpretation.
        // Every exact integer in [-2^24, 2^24] (including -0.0, 0.0, ±1.0 and
        // integer coordinates/radii/widths) has a shortest decimal spelling
        // that parses to the identical binary64 bits as `f64::from(v)`.
        // GPU program words never enter this path and remain bit-for-bit f32.
        let n = if !v.is_finite() || (v.abs() <= 16_777_216.0 && (v as i32) as f32 == v) {
            f64::from(v)
        } else if let Some(cache) = &mut self.scalar_cache {
            let bits = v.to_bits();
            let index = ((bits ^ (bits >> 11) ^ (bits >> 22)) & 255) as usize;
            let entry = &mut cache[index];
            if entry.0 != bits {
                *entry = (
                    bits,
                    zmij::Buffer::new().format_finite(v).parse::<f64>().map_err(ser::Error::custom)?,
                );
            }
            entry.1
        } else {
            zmij::Buffer::new().format_finite(v).parse::<f64>().map_err(ser::Error::custom)?
        };
        self.number(n);
        Ok(())
    }

    fn serialize_f64(self, v: f64) -> Result<(), Error> {
        self.number(v);
        Ok(())
    }
    fn serialize_char(self, v: char) -> Result<(), Error> {
        let mut buf = [0u8; 4];
        self.text(v.encode_utf8(&mut buf))
    }
    fn serialize_str(self, v: &str) -> Result<(), Error> {
        self.text(v)
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<(), Error> {
        self.bytes.push(7);
        for b in v {
            self.number(f64::from(*b));
        }
        self.bytes.push(0);
        Ok(())
    }
    fn serialize_none(self) -> Result<(), Error> {
        self.bytes.push(1);
        Ok(())
    }
    fn serialize_some<T: Serialize + ?Sized>(self, v: &T) -> Result<(), Error> {
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), Error> {
        self.serialize_none()
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), Error> {
        self.serialize_none()
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, v: &'static str) -> Result<(), Error> {
        self.field(v)
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, name: &'static str, v: &T) -> Result<(), Error> {
        if name == "GpuFrameSequence"
            && self.sequence_offset.replace(self.bytes.len() + 1).is_some()
        {
            return Err(ser::Error::custom("Duplicate frame sequence marker"));
        }
        v.serialize(self)
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(
        self,
        _: &'static str,
        _: u32,
        k: &'static str,
        v: &T,
    ) -> Result<(), Error> {
        self.bytes.push(8);
        self.field(k)?;
        v.serialize(&mut *self)?;
        self.bytes.push(0);
        Ok(())
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Compound<'a>, Error> {
        self.bytes.push(7);
        Ok(Compound { writer: self, extra: false })
    }
    fn serialize_tuple(self, _: usize) -> Result<Compound<'a>, Error> {
        self.serialize_seq(None)
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Compound<'a>, Error> {
        self.serialize_seq(None)
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        k: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, Error> {
        self.bytes.push(8);
        self.field(k)?;
        self.bytes.push(7);
        Ok(Compound { writer: self, extra: true })
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Compound<'a>, Error> {
        self.bytes.push(8);
        Ok(Compound { writer: self, extra: false })
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Compound<'a>, Error> {
        self.serialize_map(None)
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        k: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, Error> {
        self.bytes.push(8);
        self.field(k)?;
        self.bytes.push(8);
        Ok(Compound { writer: self, extra: true })
    }
    fn is_human_readable(&self) -> bool {
        true
    }
}

impl Compound<'_> {
    fn finish(self) -> Result<(), Error> {
        self.writer.bytes.push(0);
        if self.extra {
            self.writer.bytes.push(0);
        }
        Ok(())
    }
}

macro_rules! sequence {
    ($trait:ident, $field:ident) => {
        impl $trait for Compound<'_> {
            type Ok = ();
            type Error = Error;
            fn $field<T: Serialize + ?Sized>(&mut self, v: &T) -> Result<(), Error> {
                v.serialize(&mut *self.writer)
            }
            fn end(self) -> Result<(), Error> {
                self.finish()
            }
        }
    };
}
sequence!(SerializeSeq, serialize_element);
sequence!(SerializeTuple, serialize_element);
sequence!(SerializeTupleStruct, serialize_field);
sequence!(SerializeTupleVariant, serialize_field);

impl SerializeMap for Compound<'_> {
    type Ok = ();
    type Error = Error;
    fn serialize_key<T: Serialize + ?Sized>(&mut self, k: &T) -> Result<(), Error> {
        k.serialize(KeySerializer(self.writer))
    }
    fn serialize_value<T: Serialize + ?Sized>(&mut self, v: &T) -> Result<(), Error> {
        v.serialize(&mut *self.writer)
    }
    fn end(self) -> Result<(), Error> {
        self.finish()
    }
}

macro_rules! structure {
    ($trait:ident) => {
        impl $trait for Compound<'_> {
            type Ok = ();
            type Error = Error;
            fn serialize_field<T: Serialize + ?Sized>(
                &mut self,
                k: &'static str,
                v: &T,
            ) -> Result<(), Error> {
                self.writer.field(k)?;
                if k == "first" {
                    if self.writer.zero_offsets {
                        self.writer.number(0.);
                        return Ok(());
                    }
                    if self.writer.track_first_offsets {
                        let at = self.writer.bytes.len();
                        v.serialize(&mut *self.writer)?;
                        if self.writer.bytes.len() == at + 9 && self.writer.bytes[at] == 4 {
                            self.writer.first_offsets.push(at + 1 - self.writer.node_start);
                        } else {
                            self.writer.first_offsets_exact = false;
                        }
                        return Ok(());
                    }
                }
                v.serialize(&mut *self.writer)
            }
            fn end(self) -> Result<(), Error> {
                self.finish()
            }
        }
    };
}
structure!(SerializeStruct);
structure!(SerializeStructVariant);

#[cfg(test)]
#[test]
#[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
fn benchmark_node_resource_serialization() {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Path {
        #[serde(skip_serializing_if = "Option::is_none")]
        opaque_rect: Option<[f64; 4]>,
        #[serde(skip_serializing_if = "Option::is_none")]
        area: Option<Area>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sample_count: Option<u8>,
        rect: [f64; 4],
        first: u32,
        count: u32,
        rule: &'static str,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Area {
        first: u32,
        count: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        fingerprint: Option<[u32; 2]>,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Paint {
        kind: &'static str,
        visible: bool,
        opacity: f64,
        blend: &'static str,
        color: &'static str,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Stroke {
        path: Path,
        paint: Paint,
        align: &'static str,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Node<'a> {
        opaque_coverage: bool,
        passthrough: bool,
        backdrop_box: [f64; 4],
        id: &'a str,
        rect: [f64; 4],
        matrix: [f64; 6],
        inverse: [f64; 6],
        size: [f64; 2],
        fill: Path,
        fills: Vec<Paint>,
        strokes: Vec<Stroke>,
        children: Vec<&'a str>,
        mask: bool,
        clip: bool,
        opacity: f64,
        blend: &'static str,
        effects: Vec<()>,
    }
    let ids: Vec<String> = (0..1010).map(|i| format!("n-{i}")).collect();
    fn node(id: &str) -> Node<'_> {
        Node {
                opaque_coverage: true,
                passthrough: false,
                backdrop_box: [0.0, 0.0, 1280.0, 800.0],
                id,
                rect: [0.0, 0.0, 24.0, 18.0],
                matrix: [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                inverse: [1.0, 0.0, 0.0, 1.0, -10.0, -10.0],
                size: [24.0, 18.0],
                fill: Path {
                opaque_rect: None,
                area: Some(Area { first: 0, count: 40, fingerprint: Some([1, 2]) }),
                sample_count: Some(4),
                rect: [0.0, 0.0, 24.0, 18.0],
                first: 0,
                count: 12,
                rule: "nonzero",
                },
                fills: vec![Paint {
                kind: "solid",
                visible: true,
                opacity: 1.0,
                blend: "normal",
                color: "#2b59c3",
                }],
                strokes: vec![Stroke {
                path: Path {
                    opaque_rect: None,
                    area: Some(Area { first: 40, count: 60, fingerprint: Some([3, 4]) }),
                    sample_count: Some(4),
                    rect: [0.0, 0.0, 26.0, 20.0],
                    first: 12,
                    count: 12,
                    rule: "nonzero",
                },
                paint: Paint {
                    kind: "solid",
                    visible: true,
                    opacity: 1.0,
                    blend: "normal",
                    color: "#102030",
                },
                align: "center",
            }],
            children: Vec::new(),
                mask: false,
                clip: false,
                opacity: 1.0,
                blend: "normal",
                effects: Vec::new(),
        }
    }
    let mut batch = Batch::new();
    let mut total = 0usize;
    let mut samples = Vec::with_capacity(200);
    for _ in 0..200 {
        let start = std::time::Instant::now();
        for id in &ids {
            let n = node(id);
            let (encoded, offsets) = batch.begin_node_resource(&n, true).unwrap().unwrap();
            total += encoded.len() + offsets.len();
            total += batch.finish_node_resource(7).unwrap().len();
        }
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples.sort_by(|a, b| a.total_cmp(b));
    eprintln!(
        "SER 1010 nodes: median={:.3}ms p10={:.3}ms min={:.3}ms (bytes={total})",
        samples[samples.len() / 2],
        samples[samples.len() / 10],
        samples[0]
    );
}

#[cfg(test)]
#[test]
fn replayed_field_ids_match_independent_encoding_when_values_collide_with_field_names() {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Record<'a> {
        node: &'a str,
        source_identity: &'a str,
        nested: Inner<'a>,
        values: Vec<&'a str>,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Inner<'a> {
        source_identity: &'a str,
        first: u32,
    }
    let mut batch = Batch::new();
    for round in 0..64u32 {
        let record = Record {
            node: "node",
            source_identity: "sourceIdentity",
            nested: Inner { source_identity: "first", first: round },
            values: vec!["node", "first", "nested", "values"],
        };
        assert_eq!(
            batch.encode(&record).unwrap(),
            encode(&record).unwrap(),
            "round {round}"
        );
    }
}

#[cfg(test)]
#[test]
fn borrowed_field_names_and_dynamic_values_share_the_same_wire_ids() {
    #[derive(serde::Serialize)]
    struct Example {
        a: String,
        b: String,
    }
    let names = std::collections::BTreeMap::from([("a".to_owned(), "b"), ("b".to_owned(), "a")]);
    assert_eq!(
        encode(&Example { a: "b".into(), b: "a".into() }).unwrap(),
        encode(&names).unwrap()
    );
}

#[cfg(test)]
#[test]
fn metadata_f32_matches_the_json_number_seen_by_javascript() {
    let mut state = 0x0310_2026u32;
    let random = (0..10_000).map(|_| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state
    });
    let edges = [
        0,
        0x80000000,
        1,
        0x007fffff,
        0x00800000,
        0x3dcccccd,
        0x3f800000,
        0xbf800000,
        0x7f7fffff,
        0xff7fffff,
        0x7f800000,
        0xff800000,
        0x7fc00001,
    ];
    let integer_boundaries = [
        -16_777_216.0f32,
        -16_777_215.0,
        -10_000_000.0,
        -8_388_609.0,
        -8_388_608.0,
        -8_388_607.0,
        -65_536.0,
        -2.0,
        2.0,
        65_536.0,
        1_048_576.25,
        8_388_607.0,
        8_388_608.0,
        8_388_609.0,
        10_000_000.0,
        16_777_215.0,
        16_777_216.0,
        16_777_218.0,
        16_777_220.0,
        134_217_728.0,
    ]
    .into_iter()
    .map(f32::to_bits);
    for bits in edges.into_iter().chain(integer_boundaries).chain(random) {
        let value = f32::from_bits(bits);
        let bytes = encode(&value).unwrap();
        if value.is_finite() {
            let reference = serde_json::to_string(&value).unwrap().parse::<f64>().unwrap();
            assert_eq!(bytes[0], 4);
            assert_eq!(bytes[1..], reference.to_le_bytes(), "f32 bits {bits:08x} ({value})");
        } else {
            assert_eq!(bytes, [1]);
        }
    }
}

#[cfg(test)]
#[test]
fn batched_records_match_independent_encoding_after_dictionary_and_scalar_reuse() {
    #[derive(serde::Serialize)]
    struct Record<'a> {
        name: &'a str,
        first: u32,
        values: [f32; 4],
    }
    let mut batch = Batch::new();
    for (name, first) in [("first", 48), ("other", 2), ("first", 17)] {
        let values = [1.0 / 3.0, -0.0, f32::from_bits(1), -4.125];
        let record = Record { name, first, values };
        assert_eq!(batch.encode(&record).unwrap(), encode(&record).unwrap());
        assert_eq!(
            batch.encode_source(&record).unwrap(),
            encode(&Record { name, first: 0, values }).unwrap()
        );
    }
}

#[cfg(test)]
#[test]
fn map_keys_and_single_pass_node_resource_match_reference_encoding() {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Path {
        first: u32,
        count: u32,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct MockNode<'a> {
        id: &'a str,
        fill: Path,
        extra: std::collections::BTreeMap<u32, &'a str>,
    }
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct NodeResource<'a> {
        node: &'a MockNode<'a>,
        source_identity: u32,
    }

    let mut batch = Batch::new();
    for (id, first, source_identity) in [("node", 42, 7), ("shape-1", 0, 19), ("sourceIdentity", 999, 3)] {
        let node = MockNode {
            id,
            fill: Path { first, count: 12 },
            extra: std::collections::BTreeMap::from([(1, "node"), (2, id)]),
        };
        let (encoded_node, offsets) = batch.begin_node_resource(&node, true).unwrap().unwrap();
        let mut fast_source = Vec::new();
        fast_source.extend_from_slice(&(encoded_node.len() as u32).to_le_bytes());
        fast_source.extend_from_slice(encoded_node);
        for &offset in offsets {
            fast_source[4 + offset..4 + offset + 8].fill(0);
        }
        let fast_resource = batch.finish_node_resource(source_identity).unwrap().to_vec();

        let expected_resource = encode(&NodeResource { node: &node, source_identity }).unwrap();
        assert_eq!(fast_resource, expected_resource);

        let mut slow_source = Vec::new();
        batch.append_node_source(&node, &mut slow_source).unwrap();
        assert_eq!(fast_source, slow_source);
    }
    assert!(encode(&std::collections::HashMap::from([(true, 1)])).is_err());
}

#[cfg(test)]
#[test]
fn static_field_prefix_does_not_replay_the_longer_wire_id() {
    let key: &'static str = "sourceIdentity";
    let mut actual = Writer::with_capacity(64, 16);
    let mut expected = Writer::with_capacity(64, 16);
    for field in [key, &key[..6], key, &key[..6]] {
        actual.field(field).unwrap();
        expected.text(field).unwrap();
    }
    assert_eq!(actual.bytes, expected.bytes);
}
