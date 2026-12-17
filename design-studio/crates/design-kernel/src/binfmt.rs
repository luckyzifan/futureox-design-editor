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
    index: std::collections::HashMap<&'a str, u32>,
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
            index: std::collections::HashMap::new(),
        }
    }

    pub fn with_capacity(body_bytes: usize, unique_strings: usize) -> Self {
        Writer {
            out: Vec::with_capacity(body_bytes),
            strings: Vec::with_capacity(unique_strings),
            string_table_bytes: 0,
            index: std::collections::HashMap::with_capacity(unique_strings),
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
        match self.index.get(value) {
            Some(&i) => self.varuint(i as u64),
            None => {
                let id = self.strings.len() as u32;
                self.index.insert(value, id);
                self.strings.push(value);
                self.string_table_bytes = self
                    .string_table_bytes
                    .saturating_add(encoded_varuint_len(value.len() as u64))
                    .saturating_add(value.len());
                self.varuint(id as u64);
            }
        }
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
            .map_err(|_| Error::Malformed("FD string table allocation failed".into()))?;
        for _ in 0..count {
            let raw = reader.blob()?;
            reader.strings.push(
                std::str::from_utf8(raw)
                    .map_err(|_| Error::Malformed("string table entry is not UTF-8".into()))?,
            );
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
                return Err(Error::Malformed("varint overflow".into()));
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
        usize::try_from(value).map_err(|_| Error::Malformed("length exceeds address space".into()))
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

use serde_json::Value;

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
                    return Err(Error::Malformed("non-finite number".into()));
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

fn read_value(reader: &mut Reader<'_>, depth: usize, budget: &mut usize) -> Result<Value, Error> {
    if depth > 128 {
        return Err(Error::Malformed("value nesting limit".into()));
    }
    *budget = budget
        .checked_sub(16)
        .ok_or_else(|| Error::Malformed("expanded value limit".into()))?;
    Ok(match reader.tag()? {
        TAG_NULL => Value::Null,
        TAG_FALSE => Value::Bool(false),
        TAG_TRUE => Value::Bool(true),
        TAG_UINT => Value::from(reader.varuint()?),
        TAG_INT => Value::from(reader.varint()?),
        TAG_FLOAT => {
            let n = reader.f64()?;
            if !n.is_finite() {
                return Err(Error::Malformed("non-finite number".into()));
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
                    return Err(Error::Malformed("duplicate key".into()));
                }
            }
            Value::Object(map)
        }
        other => return Err(Error::Malformed(format!("unknown value tag {other}"))),
    })
}

fn read_string(reader: &mut Reader<'_>, budget: &mut usize) -> Result<String, Error> {
    let id = reader.varuint()? as usize;
    let text = reader.strings.get(id).ok_or(Error::Truncated)?;
    *budget = budget
        .checked_sub(text.len())
        .ok_or_else(|| Error::Malformed("expanded string limit".into()))?;
    let mut value = String::new();
    value
        .try_reserve(text.len())
        .map_err(|_| Error::Malformed("FD string allocation failed".into()))?;
    value.push_str(text);
    Ok(value)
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
        return Err(Error::Malformed("trailing bytes".into()));
    }
    Ok(value)
}
/// Encode a typed document. Portable files use `encode_authored_json` so ignored
/// fields and explicit nulls stay in the file.
pub fn encode(document: &Document) -> Vec<u8> {
    encode_value(&authored_value(document)).expect("document numbers encode")
}
pub fn decode(data: &[u8]) -> Result<Document, Error> {
    let mut document: Document =
        serde_json::from_value(decode_value(data)?).map_err(|e| Error::Json(e.to_string()))?;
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

/// The authored value tree with the declared 3D schema band matched to the
/// spatial fields it still carries. Validation runs on the declared version
/// first, so lowering the band never hides a rejected spatial payload.
fn validated_authored_value(mut value: Value) -> Result<Value, String> {
    let document: Document = serde::Deserialize::deserialize(&value).map_err(|e| e.to_string())?;
    document.validate()?;
    let version = document.spatial_schema_version();
    if version != document.schema_version {
        value["schemaVersion"] = Value::from(version);
    }
    Ok(value)
}

/// Validate the typed document, then encode the authored JSON value.
/// Unknown fields the kernel ignores, explicit nulls, and `fdCompatibility`
/// payloads remain. This does not install extension handlers.
pub fn encode_authored_json(json: &str) -> Result<Vec<u8>, String> {
    crate::capacity::check_document_bytes(json.len())?;
    let value: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let value = validated_authored_value(value)?;
    let bytes = encode_value(&value).map_err(|e| e.to_string())?;
    crate::capacity::check_document_bytes(bytes.len())?;
    Ok(bytes)
}

/// Decode a portable file, validate it, and return the authored value tree.
pub fn decode_authored_json(data: &[u8]) -> Result<String, String> {
    let value = decode_value(data).map_err(|e| e.to_string())?;
    let value = validated_authored_value(value)?;
    let capacity = data
        .len()
        .saturating_add(data.len() / 4)
        .max(128)
        .min(max_value_bytes());
    let mut json = Vec::with_capacity(capacity);
    serde_json::to_writer(&mut json, &value).map_err(|e| e.to_string())?;
    crate::capacity::check_document_bytes(json.len())?;
    String::from_utf8(json).map_err(|e| e.to_string())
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
        paint.video = Some(format!(
            "data:video/webm;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(ebml_header)
        )
        .into());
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
            PngEncoder::new_with_quality(&mut png, CompressionType::Uncompressed, FilterType::NoFilter)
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
}
