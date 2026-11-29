//! Length-prefixed encoding of a `Serialize` value.
//!
//! This is the exact witness for a node fingerprint, not a hash of that value.
//! Every serializer event is written in full: type tag, integer width, float
//! bits (including signed zero and NaN payloads), and string bytes. Two equal
//! encodings are the same sequence of events serde_json would format, so they
//! produce the same JSON text. A shorter digest is not this witness and cannot
//! admit a cached key.

use serde::ser::{
    Serialize, SerializeMap, SerializeSeq, SerializeStruct, SerializeStructVariant, SerializeTuple,
    SerializeTupleStruct, SerializeTupleVariant, Serializer,
};

const TAG_BOOL: u8 = 1;
const TAG_I8: u8 = 2;
const TAG_I16: u8 = 3;
const TAG_I32: u8 = 4;
const TAG_I64: u8 = 5;
const TAG_I128: u8 = 6;
const TAG_U8: u8 = 7;
const TAG_U16: u8 = 8;
const TAG_U32: u8 = 9;
const TAG_U64: u8 = 10;
const TAG_U128: u8 = 11;
const TAG_F32: u8 = 12;
const TAG_F64: u8 = 13;
const TAG_CHAR: u8 = 14;
const TAG_STR: u8 = 15;
const TAG_BYTES: u8 = 16;
const TAG_NONE: u8 = 17;
const TAG_SOME: u8 = 18;
const TAG_UNIT: u8 = 19;
const TAG_UNIT_STRUCT: u8 = 20;
const TAG_UNIT_VARIANT: u8 = 21;
const TAG_NEWTYPE_STRUCT: u8 = 22;
const TAG_NEWTYPE_VARIANT: u8 = 23;
const TAG_SEQ: u8 = 24;
const TAG_SEQ_END: u8 = 25;
const TAG_TUPLE: u8 = 26;
const TAG_TUPLE_END: u8 = 27;
const TAG_TUPLE_STRUCT: u8 = 28;
const TAG_TUPLE_STRUCT_END: u8 = 29;
const TAG_TUPLE_VARIANT: u8 = 30;
const TAG_TUPLE_VARIANT_END: u8 = 31;
const TAG_MAP: u8 = 32;
const TAG_MAP_END: u8 = 33;
const TAG_STRUCT: u8 = 34;
const TAG_STRUCT_END: u8 = 35;
const TAG_STRUCT_VARIANT: u8 = 36;
const TAG_STRUCT_VARIANT_END: u8 = 37;

#[derive(Debug)]
struct WitnessError;

impl std::fmt::Display for WitnessError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("exact fingerprint witness overflow")
    }
}

impl std::error::Error for WitnessError {}

impl serde::ser::Error for WitnessError {
    fn custom<T: std::fmt::Display>(_message: T) -> Self {
        WitnessError
    }
}

struct Writer<'o> {
    out: &'o mut Vec<u8>,
}

impl Writer<'_> {
    fn tag(&mut self, tag: u8) {
        self.out.push(tag);
    }

    fn raw(&mut self, bytes: &[u8]) {
        self.out.extend_from_slice(bytes);
    }

    fn len_bytes(&mut self, bytes: &[u8]) -> Result<(), WitnessError> {
        let len = u32::try_from(bytes.len()).map_err(|_| WitnessError)?;
        self.raw(&len.to_le_bytes());
        self.raw(bytes);
        Ok(())
    }
}

impl<'a, 'o> Serializer for &'a mut Writer<'o> {
    type Ok = ();
    type Error = WitnessError;
    type SerializeSeq = Seq<'a, 'o>;
    type SerializeTuple = Tuple<'a, 'o>;
    type SerializeTupleStruct = TupleStruct<'a, 'o>;
    type SerializeTupleVariant = TupleVariant<'a, 'o>;
    type SerializeMap = Map<'a, 'o>;
    type SerializeStruct = Struct<'a, 'o>;
    type SerializeStructVariant = StructVariant<'a, 'o>;

    fn serialize_bool(self, value: bool) -> Result<(), WitnessError> {
        self.tag(TAG_BOOL);
        self.tag(u8::from(value));
        Ok(())
    }

    fn serialize_i8(self, value: i8) -> Result<(), WitnessError> {
        self.tag(TAG_I8);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_i16(self, value: i16) -> Result<(), WitnessError> {
        self.tag(TAG_I16);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_i32(self, value: i32) -> Result<(), WitnessError> {
        self.tag(TAG_I32);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_i64(self, value: i64) -> Result<(), WitnessError> {
        self.tag(TAG_I64);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_i128(self, value: i128) -> Result<(), WitnessError> {
        self.tag(TAG_I128);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_u8(self, value: u8) -> Result<(), WitnessError> {
        self.tag(TAG_U8);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_u16(self, value: u16) -> Result<(), WitnessError> {
        self.tag(TAG_U16);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_u32(self, value: u32) -> Result<(), WitnessError> {
        self.tag(TAG_U32);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_u64(self, value: u64) -> Result<(), WitnessError> {
        self.tag(TAG_U64);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_u128(self, value: u128) -> Result<(), WitnessError> {
        self.tag(TAG_U128);
        self.raw(&value.to_le_bytes());
        Ok(())
    }

    fn serialize_f32(self, value: f32) -> Result<(), WitnessError> {
        self.tag(TAG_F32);
        self.raw(&value.to_bits().to_le_bytes());
        Ok(())
    }

    fn serialize_f64(self, value: f64) -> Result<(), WitnessError> {
        self.tag(TAG_F64);
        self.raw(&value.to_bits().to_le_bytes());
        Ok(())
    }

    fn serialize_char(self, value: char) -> Result<(), WitnessError> {
        self.tag(TAG_CHAR);
        self.raw(&(value as u32).to_le_bytes());
        Ok(())
    }

    fn serialize_str(self, value: &str) -> Result<(), WitnessError> {
        self.tag(TAG_STR);
        self.len_bytes(value.as_bytes())
    }

    fn serialize_bytes(self, value: &[u8]) -> Result<(), WitnessError> {
        self.tag(TAG_BYTES);
        self.len_bytes(value)
    }

    fn serialize_none(self) -> Result<(), WitnessError> {
        self.tag(TAG_NONE);
        Ok(())
    }

    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), WitnessError> {
        self.tag(TAG_SOME);
        value.serialize(self)
    }

    fn serialize_unit(self) -> Result<(), WitnessError> {
        self.tag(TAG_UNIT);
        Ok(())
    }

    fn serialize_unit_struct(self, name: &'static str) -> Result<(), WitnessError> {
        self.tag(TAG_UNIT_STRUCT);
        self.len_bytes(name.as_bytes())
    }

    fn serialize_unit_variant(
        self,
        name: &'static str,
        _index: u32,
        variant: &'static str,
    ) -> Result<(), WitnessError> {
        self.tag(TAG_UNIT_VARIANT);
        self.len_bytes(name.as_bytes())?;
        self.len_bytes(variant.as_bytes())
    }

    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        value: &T,
    ) -> Result<(), WitnessError> {
        self.tag(TAG_NEWTYPE_STRUCT);
        self.len_bytes(name.as_bytes())?;
        value.serialize(self)
    }

    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        _index: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<(), WitnessError> {
        self.tag(TAG_NEWTYPE_VARIANT);
        self.len_bytes(name.as_bytes())?;
        self.len_bytes(variant.as_bytes())?;
        value.serialize(self)
    }

    fn serialize_seq(self, _len: Option<usize>) -> Result<Seq<'a, 'o>, WitnessError> {
        self.tag(TAG_SEQ);
        Ok(Seq { writer: self })
    }

    fn serialize_tuple(self, _len: usize) -> Result<Tuple<'a, 'o>, WitnessError> {
        self.tag(TAG_TUPLE);
        Ok(Tuple { writer: self })
    }

    fn serialize_tuple_struct(
        self,
        name: &'static str,
        _len: usize,
    ) -> Result<TupleStruct<'a, 'o>, WitnessError> {
        self.tag(TAG_TUPLE_STRUCT);
        self.len_bytes(name.as_bytes())?;
        Ok(TupleStruct { writer: self })
    }

    fn serialize_tuple_variant(
        self,
        name: &'static str,
        _index: u32,
        variant: &'static str,
        _len: usize,
    ) -> Result<TupleVariant<'a, 'o>, WitnessError> {
        self.tag(TAG_TUPLE_VARIANT);
        self.len_bytes(name.as_bytes())?;
        self.len_bytes(variant.as_bytes())?;
        Ok(TupleVariant { writer: self })
    }

    fn serialize_map(self, _len: Option<usize>) -> Result<Map<'a, 'o>, WitnessError> {
        self.tag(TAG_MAP);
        Ok(Map { writer: self })
    }

    fn serialize_struct(
        self,
        name: &'static str,
        _len: usize,
    ) -> Result<Struct<'a, 'o>, WitnessError> {
        self.tag(TAG_STRUCT);
        self.len_bytes(name.as_bytes())?;
        Ok(Struct { writer: self })
    }

    fn serialize_struct_variant(
        self,
        name: &'static str,
        _index: u32,
        variant: &'static str,
        _len: usize,
    ) -> Result<StructVariant<'a, 'o>, WitnessError> {
        self.tag(TAG_STRUCT_VARIANT);
        self.len_bytes(name.as_bytes())?;
        self.len_bytes(variant.as_bytes())?;
        Ok(StructVariant { writer: self })
    }

    fn is_human_readable(&self) -> bool {
        true
    }
}

struct Seq<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct Tuple<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct TupleStruct<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct TupleVariant<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct Map<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct Struct<'a, 'o> {
    writer: &'a mut Writer<'o>,
}
struct StructVariant<'a, 'o> {
    writer: &'a mut Writer<'o>,
}

impl<'a, 'o> SerializeSeq for Seq<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), WitnessError> {
        value.serialize(&mut *self.writer)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_SEQ_END);
        Ok(())
    }
}

impl<'a, 'o> SerializeTuple for Tuple<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), WitnessError> {
        value.serialize(&mut *self.writer)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_TUPLE_END);
        Ok(())
    }
}

impl<'a, 'o> SerializeTupleStruct for TupleStruct<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), WitnessError> {
        value.serialize(&mut *self.writer)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_TUPLE_STRUCT_END);
        Ok(())
    }
}

impl<'a, 'o> SerializeTupleVariant for TupleVariant<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), WitnessError> {
        value.serialize(&mut *self.writer)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_TUPLE_VARIANT_END);
        Ok(())
    }
}

impl<'a, 'o> SerializeMap for Map<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), WitnessError> {
        key.serialize(&mut *self.writer)
    }

    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), WitnessError> {
        value.serialize(&mut *self.writer)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_MAP_END);
        Ok(())
    }
}

fn write_field<T: ?Sized + Serialize>(
    writer: &mut Writer<'_>,
    key: &'static str,
    value: &T,
) -> Result<(), WitnessError> {
    writer.len_bytes(key.as_bytes())?;
    value.serialize(writer)
}

impl<'a, 'o> SerializeStruct for Struct<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), WitnessError> {
        write_field(self.writer, key, value)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_STRUCT_END);
        Ok(())
    }
}

impl<'a, 'o> SerializeStructVariant for StructVariant<'a, 'o> {
    type Ok = ();
    type Error = WitnessError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), WitnessError> {
        write_field(self.writer, key, value)
    }

    fn end(self) -> Result<(), WitnessError> {
        self.writer.tag(TAG_STRUCT_VARIANT_END);
        Ok(())
    }
}

/// Append the exact serialized form of `value`. Does not clear `out`.
pub(crate) fn write_serialized_value(
    out: &mut Vec<u8>,
    value: &(impl Serialize + ?Sized),
) -> Result<(), String> {
    value
        .serialize(&mut Writer { out })
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Serialize;

    fn encode<T: Serialize + ?Sized>(value: &T) -> Vec<u8> {
        let mut out = Vec::new();
        write_serialized_value(&mut out, value).unwrap();
        out
    }

    #[test]
    fn signed_zero_and_payload_length_stay_in_the_witness() {
        assert_ne!(encode(&0.0_f64), encode(&-0.0_f64));
        assert_ne!(
            serde_json::to_string(&0.0_f64).unwrap(),
            serde_json::to_string(&-0.0_f64).unwrap()
        );
        assert_ne!(encode(&f32::from_bits(1)), encode(&f32::from_bits(0)));
        let short = encode("a");
        let long = encode(&"a".repeat(100));
        assert!(long.len() >= short.len() + 99);
        assert_eq!(encode(&["a", "b"]), encode(&["a", "b"]));
        assert_ne!(encode(&["a", "b"]), encode(&["a"]));
        assert_ne!(encode(&Some(1_u32)), encode(&None::<u32>));
        assert_ne!(encode(&1_u32), encode(&1_u64));
    }
}
