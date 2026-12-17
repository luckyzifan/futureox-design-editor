//! Read-only adapter for legacy monolithic Sketch `<v43` SQLite3 archives
//! (`SQLite format 3\0` with `payload.main` holding an `NSKeyedArchiver`
//! `bplist00` of `MSDocumentData` / `MSImmutableDocumentData`).
//!
//! Converts the keyed object graph into the standard Sketch 43+ in-memory
//! archive map (`meta.json`, `document.json`, `pages/<id>.json`, `images/*`)
//! so both `interop::import_sketch_report` and `sketch::Document::from_sketch`
//! share a single bounded, `#![forbid(unsafe_code)]`, WASM-compatible pipeline.
use crate::sketch::{Error, Result, archive, archived_text};
use plist::{
    Dictionary, Value as Plist,
    stream::{BinaryReader, Event},
};
use serde_json::{Map, Value, json};
use sha1::{Digest as _, Sha1};
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const MIB: u64 = 1024 * 1024;
const MAX_BTREE_PAGES: usize = 65_536;
const MAX_PLIST_DEPTH: usize = 96;
const MAX_OBJECT_DEPTH: usize = 64;
/// Legacy monolithic Sketch archives expand a keyed binary plist into JSON in
/// the renderer worker. Keep every stage well below the worker's address space
/// instead of allowing a 48 MiB archive to grow WASM memory by gigabytes.
const LEGACY_MAX_PAYLOAD_BYTES: u64 = 48 * MIB;
const LEGACY_MAX_EXPANSION_BYTES: u64 = 32 * MIB;
const LEGACY_MAX_PLIST_OBJECTS: u64 = 300_000;
const LEGACY_MAX_PLIST_EVENTS: usize = 750_000;
/// Stable, content-free label understood by the frontend failure text mapping.
const LEGACY_LIMIT: &str = "legacy SQLite archive";

#[derive(Clone, Copy)]
struct LegacyAdmission {
    payload_bytes: usize,
    plist_allocation_bytes: usize,
    max_plist_objects: usize,
    max_plist_events: usize,
    expansion_bytes: usize,
    images_bytes: u64,
    total_bytes: u64,
}

impl LegacyAdmission {
    /// Host-owned policy derived from the trusted process memory budget, with
    /// hard ceilings for the legacy monolith decoder.
    fn from_host() -> Self {
        let memory = crate::capacity::memory_budget_bytes();
        let max_doc = archive::max_document_bytes();
        let payload = (memory / 16)
            .clamp(8 * MIB, LEGACY_MAX_PAYLOAD_BYTES)
            .min(max_doc);
        let expansion = (memory / 32)
            .clamp(4 * MIB, LEGACY_MAX_EXPANSION_BYTES)
            .min(max_doc);
        let max_plist_events = LEGACY_MAX_PLIST_EVENTS;
        let event_bytes =
            (max_plist_events as u64).saturating_mul(std::mem::size_of::<Event>() as u64);
        let plist_allocation = payload.saturating_add(event_bytes).min(96 * MIB);
        let total = payload
            .saturating_add(expansion)
            .min(archive::max_total_bytes());
        Self {
            payload_bytes: usize::try_from(payload).unwrap_or(usize::MAX),
            plist_allocation_bytes: usize::try_from(plist_allocation).unwrap_or(usize::MAX),
            max_plist_objects: usize::try_from(LEGACY_MAX_PLIST_OBJECTS).unwrap_or(usize::MAX),
            max_plist_events,
            expansion_bytes: usize::try_from(expansion).unwrap_or(usize::MAX),
            images_bytes: payload,
            total_bytes: total,
        }
    }
}

pub fn is_sqlite_header(bytes: &[u8]) -> bool {
    bytes.len() >= 100 && &bytes[..16] == SQLITE_MAGIC
}

#[derive(Clone)]
enum SqlValue {
    Null,
    Int(i64),
    #[allow(dead_code)]
    Float(f64),
    Text(String),
    Blob(Vec<u8>),
}

impl SqlValue {
    fn as_str(&self) -> Option<&str> {
        match self {
            Self::Text(s) => Some(s.as_str()),
            _ => None,
        }
    }
    fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Int(v) => Some(*v),
            _ => None,
        }
    }
    fn into_blob(self) -> Option<Vec<u8>> {
        match self {
            Self::Blob(b) => Some(b),
            _ => None,
        }
    }
}

fn read_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for i in 0..9 {
        let b = *buf.get(*pos)?;
        *pos += 1;
        if i == 8 {
            v = (v << 8) | u64::from(b);
            return Some(v);
        }
        v = (v << 7) | u64::from(b & 0x7f);
        if b & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

fn be_signed(bytes: &[u8]) -> i64 {
    let mut acc = if bytes.first().is_some_and(|b| b & 0x80 != 0) {
        -1i64
    } else {
        0i64
    };
    for &b in bytes {
        acc = (acc << 8) | i64::from(b);
    }
    acc
}

fn parse_record(payload: &[u8]) -> Option<Vec<SqlValue>> {
    let mut pos = 0usize;
    let header_end = usize::try_from(read_varint(payload, &mut pos)?).ok()?;
    if header_end > payload.len() || pos > header_end {
        return None;
    }
    let mut serials = Vec::new();
    while pos < header_end {
        serials.push(read_varint(payload, &mut pos)?);
        if serials.len() > 64 {
            return None;
        }
    }
    let mut body = header_end;
    let mut cols = Vec::with_capacity(serials.len());
    for st in serials {
        let val = match st {
            0 => SqlValue::Null,
            1..=6 => {
                let len = match st {
                    1 => 1,
                    2 => 2,
                    3 => 3,
                    4 => 4,
                    5 => 6,
                    _ => 8,
                };
                let slice = payload.get(body..body.checked_add(len)?)?;
                body += len;
                SqlValue::Int(be_signed(slice))
            }
            7 => {
                let slice = payload.get(body..body.checked_add(8)?)?;
                body += 8;
                SqlValue::Float(f64::from_bits(u64::from_be_bytes(slice.try_into().ok()?)))
            }
            8 => SqlValue::Int(0),
            9 => SqlValue::Int(1),
            n if n >= 12 && n % 2 == 0 => {
                let len = usize::try_from((n - 12) / 2).ok()?;
                let slice = payload.get(body..body.checked_add(len)?)?;
                body += len;
                SqlValue::Blob(slice.to_vec())
            }
            n if n >= 13 && n % 2 == 1 => {
                let len = usize::try_from((n - 13) / 2).ok()?;
                let slice = payload.get(body..body.checked_add(len)?)?;
                body += len;
                SqlValue::Text(std::str::from_utf8(slice).ok()?.to_owned())
            }
            _ => return None,
        };
        cols.push(val);
    }
    Some(cols)
}

struct SqliteReader<'a> {
    bytes: &'a [u8],
    page_size: usize,
    usable_size: usize,
    max_blob: usize,
}

impl<'a> SqliteReader<'a> {
    fn open(bytes: &'a [u8], max_blob: usize) -> Result<Self> {
        archive::check_input_len(bytes.len())?;
        if !is_sqlite_header(bytes) {
            return Err(Error::Invalid("not a SQLite3 header".into()));
        }
        let raw_ps = u16::from_be_bytes([bytes[16], bytes[17]]);
        let page_size = if raw_ps == 1 {
            65_536
        } else {
            usize::from(raw_ps)
        };
        if !(512..=65_536).contains(&page_size) || !page_size.is_power_of_two() {
            return Err(Error::Invalid("invalid SQLite3 page size".into()));
        }
        let reserved = usize::from(bytes[20]);
        let usable_size = page_size
            .checked_sub(reserved)
            .filter(|&u| u >= 480)
            .ok_or_else(|| Error::Invalid("invalid SQLite3 usable page size".into()))?;
        Ok(Self {
            bytes,
            page_size,
            usable_size,
            max_blob,
        })
    }

    fn page(&self, page_no: u32) -> Result<&'a [u8]> {
        if page_no == 0 {
            return Err(Error::Invalid("SQLite3 page 0 invalid".into()));
        }
        let start = (page_no as usize - 1)
            .checked_mul(self.page_size)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        let end = start
            .checked_add(self.usable_size)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        self.bytes
            .get(start..end)
            .ok_or_else(|| Error::Invalid("truncated SQLite3 page".into()))
    }

    fn read_cell_payload(
        &self,
        page: &'a [u8],
        cell_offset: usize,
        limit: usize,
        remaining: &mut usize,
    ) -> Result<Vec<u8>> {
        let mut pos = cell_offset;
        let total = usize::try_from(
            read_varint(page, &mut pos)
                .ok_or_else(|| Error::Invalid("SQLite3 cell varint".into()))?,
        )
        .map_err(|_| Error::Limit(LEGACY_LIMIT))?;
        if total > self.max_blob || total > self.bytes.len() {
            return Err(Error::Limit(LEGACY_LIMIT));
        }
        let wanted = total.min(limit);
        *remaining = remaining
            .checked_sub(wanted)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        let _rowid =
            read_varint(page, &mut pos).ok_or_else(|| Error::Invalid("SQLite3 rowid".into()))?;
        let u = self.usable_size;
        let x = u - 35;
        let m = ((u - 12) * 32 / 255) - 23;
        if total <= x {
            let slice = page
                .get(pos..pos.checked_add(total).ok_or(Error::Limit(LEGACY_LIMIT))?)
                .ok_or_else(|| Error::Invalid("SQLite3 inline cell truncated".into()))?;
            return Ok(slice[..wanted].to_vec());
        }
        let k = m + ((total - m) % (u - 4));
        let inline_len = if k <= x { k } else { m };
        let ovf_ptr_at = pos
            .checked_add(inline_len)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        let ptr_bytes = page
            .get(ovf_ptr_at..ovf_ptr_at + 4)
            .ok_or_else(|| Error::Invalid("SQLite3 overflow pointer truncated".into()))?;
        // Grow from the bytes available on each verified page.
        let mut out = page[pos..pos + wanted.min(inline_len)].to_vec();
        let mut next_page = u32::from_be_bytes(ptr_bytes.try_into().unwrap());
        let mut seen = HashSet::new();
        while out.len() < wanted {
            if next_page == 0 || !seen.insert(next_page) || seen.len() > MAX_BTREE_PAGES {
                return Err(Error::Invalid("SQLite3 overflow chain invalid".into()));
            }
            let ovf = self.page(next_page)?;
            next_page = u32::from_be_bytes([ovf[0], ovf[1], ovf[2], ovf[3]]);
            let rem = wanted - out.len();
            let chunk = rem.min(u - 4);
            out.extend_from_slice(&ovf[4..4 + chunk]);
        }
        if wanted == total && next_page != 0 {
            return Err(Error::Invalid(
                "SQLite3 overflow chain does not terminate".into(),
            ));
        }
        Ok(out)
    }

    fn find_record<T>(
        &self,
        root_page: u32,
        prefix: usize,
        mut match_record: impl FnMut(&[u8]) -> Option<T>,
    ) -> Result<Option<T>> {
        let mut stack = vec![root_page];
        let mut visited = HashSet::new();
        let mut remaining = self.bytes.len();
        let mut cells = 0usize;
        while let Some(pno) = stack.pop() {
            if !visited.insert(pno) || visited.len() > MAX_BTREE_PAGES {
                return Err(Error::Invalid("SQLite3 B-tree cycle or page limit".into()));
            }
            let page = self.page(pno)?;
            let hdr = if pno == 1 { 100 } else { 0 };
            let flag = *page
                .get(hdr)
                .ok_or_else(|| Error::Invalid("SQLite3 B-tree header".into()))?;
            let count = usize::from(u16::from_be_bytes([
                *page
                    .get(hdr + 3)
                    .ok_or_else(|| Error::Invalid("SQLite3 cell count".into()))?,
                *page
                    .get(hdr + 4)
                    .ok_or_else(|| Error::Invalid("SQLite3 cell count".into()))?,
            ]));
            match flag {
                0x0d => {
                    let ptr_base = hdr + 8;
                    for i in 0..count {
                        let off_at = ptr_base + i * 2;
                        let cell_off = usize::from(u16::from_be_bytes([
                            *page
                                .get(off_at)
                                .ok_or_else(|| Error::Invalid("cell ptr".into()))?,
                            *page
                                .get(off_at + 1)
                                .ok_or_else(|| Error::Invalid("cell ptr".into()))?,
                        ]));
                        cells += 1;
                        if cells > 16_384 {
                            return Err(Error::Limit(LEGACY_LIMIT));
                        }
                        let payload =
                            self.read_cell_payload(page, cell_off, prefix, &mut remaining)?;
                        if let Some(found) = match_record(&payload) {
                            return Ok(Some(found));
                        }
                    }
                }
                0x05 => {
                    let right_child = u32::from_be_bytes([
                        page[hdr + 8],
                        page[hdr + 9],
                        page[hdr + 10],
                        page[hdr + 11],
                    ]);
                    if stack.len().saturating_add(count + 1) > MAX_BTREE_PAGES {
                        return Err(Error::Limit(LEGACY_LIMIT));
                    }
                    stack.push(right_child);
                    let ptr_base = hdr + 12;
                    for i in (0..count).rev() {
                        let off_at = ptr_base + i * 2;
                        let cell_off = usize::from(u16::from_be_bytes([
                            *page
                                .get(off_at)
                                .ok_or_else(|| Error::Invalid("cell ptr".into()))?,
                            *page
                                .get(off_at + 1)
                                .ok_or_else(|| Error::Invalid("cell ptr".into()))?,
                        ]));
                        let left_bytes = page
                            .get(cell_off..cell_off + 4)
                            .ok_or_else(|| Error::Invalid("interior child ptr".into()))?;
                        stack.push(u32::from_be_bytes(left_bytes.try_into().unwrap()));
                    }
                }
                _ => {
                    return Err(Error::Unsupported(
                        "unsupported SQLite3 B-tree page type".into(),
                    ));
                }
            }
        }
        Ok(None)
    }
    fn payload_root(&self) -> Result<u32> {
        self.find_record(1, usize::MAX, |bytes| {
            let row = parse_record(bytes)?;
            if row.first()?.as_str()? != "table" || row.get(1)?.as_str()? != "payload" {
                return None;
            }
            u32::try_from(row.get(3)?.as_i64()?).ok()
        })?
        .ok_or_else(|| Error::Missing("legacy Sketch SQLite3 payload table".into()))
    }
}

/// Identify a main payload by its SQLite record header and plist signature.
pub fn has_sketch_payload(bytes: &[u8]) -> bool {
    let Ok(reader) = SqliteReader::open(
        bytes,
        archive::addressable_bytes(archive::max_document_bytes()),
    ) else {
        return false;
    };
    let Ok(root) = reader.payload_root() else {
        return false;
    };
    // Up to 64 serial types in a record header, followed by "main" and "bplist00".
    matches!(
        reader.find_record(root, 9 * 65 + 12, |prefix| {
            let mut pos = 0;
            let header = usize::try_from(read_varint(prefix, &mut pos)?).ok()?;
            let name = read_varint(prefix, &mut pos)?;
            let blob = read_varint(prefix, &mut pos)?;
            (pos <= header
                && name == 21
                && blob >= 28
                && blob % 2 == 0
                && prefix.get(header..)?.starts_with(b"mainbplist00"))
            .then_some(())
        }),
        Ok(Some(()))
    )
}

fn preflight_bplist(bytes: &[u8], max_objects: usize) -> Result<()> {
    let Some((trailer_start, trailer)) = bytes
        .len()
        .checked_sub(32)
        .and_then(|start| bytes.get(start..).map(|trailer| (start, trailer)))
    else {
        return Err(Error::Invalid("legacy bplist trailer".into()));
    };
    let offset_size = usize::from(trailer[6]);
    let ref_size = usize::from(trailer[7]);
    if !(1..=8).contains(&offset_size) || !(1..=8).contains(&ref_size) {
        return Err(Error::Invalid("legacy bplist trailer".into()));
    }
    let u64_at =
        |offset: usize| u64::from_be_bytes(trailer[offset..offset + 8].try_into().unwrap());
    let objects = u64_at(8);
    let top = u64_at(16);
    let table_offset = u64_at(24);
    if objects == 0 || top >= objects {
        return Err(Error::Invalid("legacy bplist trailer".into()));
    }
    if objects > max_objects as u64 {
        return Err(Error::Limit(LEGACY_LIMIT));
    }
    let table_end = objects
        .checked_mul(offset_size as u64)
        .and_then(|len| table_offset.checked_add(len))
        .ok_or_else(|| Error::Invalid("legacy bplist trailer".into()))?;
    if table_offset < 8 || table_end > trailer_start as u64 {
        return Err(Error::Invalid("legacy bplist trailer".into()));
    }
    Ok(())
}

fn read_bounded_bplist(bytes: &[u8], admission: &LegacyAdmission) -> Result<Plist> {
    if !bytes.starts_with(b"bplist00") {
        return Err(Error::Invalid(
            "legacy Sketch payload is not a valid bplist".into(),
        ));
    }
    if bytes.len() > admission.payload_bytes {
        return Err(Error::Limit(LEGACY_LIMIT));
    }
    preflight_bplist(bytes, admission.max_plist_objects)?;
    let mut events = Vec::new();
    let mut depth = 0usize;
    let allocation_limit = admission
        .plist_allocation_bytes
        .min(archive::expanded_byte_limit(bytes.len()));
    let mut scalar_bytes = 0usize;
    for item in BinaryReader::new(Cursor::new(bytes)) {
        let event = item.map_err(|e| Error::Invalid(format!("legacy bplist: {e}")))?;
        match &event {
            Event::StartArray(_) | Event::StartDictionary(_) => depth += 1,
            Event::EndCollection => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| Error::Invalid("legacy bplist unbalanced".into()))?
            }
            Event::String(s) => scalar_bytes = scalar_bytes.saturating_add(s.len()),
            Event::Data(d) => scalar_bytes = scalar_bytes.saturating_add(d.len()),
            _ => {}
        }
        let event_bytes = (events.len() + 1).saturating_mul(std::mem::size_of_val(&event));
        if depth > MAX_PLIST_DEPTH
            || events.len() >= admission.max_plist_events
            || event_bytes.saturating_add(scalar_bytes) > allocation_limit
        {
            return Err(Error::Limit(LEGACY_LIMIT));
        }
        events.push(Ok(event));
    }
    Plist::from_events(events).map_err(|e| Error::Invalid(format!("legacy bplist decode: {e}")))
}

fn hex_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn sha1_hex(bytes: &[u8]) -> String {
    let mut h = Sha1::new();
    h.update(bytes);
    hex_bytes(&h.finalize())
}

fn mapped_sketch_class(raw: &str) -> Option<&'static str> {
    let stripped = raw
        .strip_prefix("MSImmutable")
        .or_else(|| raw.strip_prefix("MS"))
        .unwrap_or(raw);
    Some(match stripped {
        "DocumentData" => "document",
        "Page" => "page",
        "ArtboardGroup" => "artboard",
        "LayerGroup" => "group",
        "ShapeGroup" => "shapeGroup",
        "RectangleShape" => "rectangle",
        "OvalShape" => "oval",
        "ShapePathLayer" | "ShapePath" => "shapePath",
        "StarShape" => "star",
        "PolygonShape" => "polygon",
        "TriangleShape" => "triangle",
        "TextLayer" => "text",
        "BitmapLayer" => "bitmap",
        "SliceLayer" => "slice",
        "SymbolMaster" => "symbolMaster",
        "SymbolInstance" => "symbolInstance",
        "Rect" => "rect",
        "Style" => "style",
        "StyleFill" => "fill",
        "StyleBorder" => "border",
        "StyleShadow" => "shadow",
        "StyleInnerShadow" => "innerShadow",
        "StyleBlur" => "blur",
        "StyleColorControls" => "colorControls",
        "StyleBorderOptions" => "borderOptions",
        "GraphicsContextSettings" => "graphicsContextSettings",
        "Color" | "ArchivedColor" => "color",
        "CurvePoint" => "curvePoint",
        "Gradient" => "gradient",
        "GradientStop" => "gradientStop",
        "SharedStyle" | "SharedLayerStyle" => "sharedStyle",
        "SharedStyleContainer" | "SharedLayerStyleContainer" => "sharedStyleContainer",
        "SharedTextStyleContainer" | "SharedLayerTextStyleContainer" => "sharedTextStyleContainer",
        "RulerData" => "rulerData",
        "SimpleGrid" => "simpleGrid",
        "LayoutGrid" => "layoutGrid",
        "ExportOptions" => "exportOptions",
        "ExportFormat" | "ExportSize" => "exportFormat",
        "AssetCollection" => "assetCollection",
        _ => return None,
    })
}

fn needs_object_id(class: &str) -> bool {
    matches!(
        class,
        "document"
            | "page"
            | "artboard"
            | "group"
            | "shapeGroup"
            | "rectangle"
            | "oval"
            | "shapePath"
            | "star"
            | "polygon"
            | "triangle"
            | "text"
            | "bitmap"
            | "slice"
            | "symbolMaster"
            | "symbolInstance"
            | "sharedStyle"
    )
}

struct KeyedConverter<'a> {
    objects: &'a [Plist],
    images: BTreeMap<String, &'a [u8]>,
    total_image_bytes: u64,
    max_total: u64,
    used_ids: HashSet<String>,
    next_seq: u64,
    budget: ExpansionBudget,
}

/// Counts expanded references as well as their owned JSON strings and keys.
/// The active set below independently detects cycles on the current path.
struct ExpansionBudget {
    visits: usize,
    bytes: usize,
}

impl ExpansionBudget {
    fn charge(&mut self, visits: usize, bytes: usize) -> Result<()> {
        self.visits = self
            .visits
            .checked_sub(visits)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        let cost = visits
            .saturating_mul(std::mem::size_of::<Value>())
            .saturating_add(bytes);
        self.bytes = self
            .bytes
            .checked_sub(cost)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
        Ok(())
    }

    fn charge_json(&mut self, value: &Value) -> Result<()> {
        self.charge(1, 0)?;
        match value {
            Value::String(s) => self.charge(0, s.len()),
            Value::Array(v) => v.iter().try_for_each(|item| self.charge_json(item)),
            Value::Object(m) => m.iter().try_for_each(|(k, v)| {
                self.charge(0, k.len())?;
                self.charge_json(v)
            }),
            _ => Ok(()),
        }
    }
}

impl<'a> KeyedConverter<'a> {
    fn uid_index(&self, v: &'a Plist) -> Option<usize> {
        match v {
            Plist::Uid(u) => {
                let idx = usize::try_from(u.get()).ok()?;
                (idx > 0 && idx < self.objects.len()).then_some(idx)
            }
            _ => None,
        }
    }

    fn deref(&self, v: &'a Plist) -> Option<&'a Plist> {
        match v {
            Plist::Uid(u) => {
                let idx = usize::try_from(u.get()).ok()?;
                if idx == 0 {
                    None
                } else {
                    self.objects.get(idx)
                }
            }
            Plist::String(s) if s == "$null" => None,
            _ => Some(v),
        }
    }

    fn class_name(&self, dict: &'a Dictionary) -> Option<&'a str> {
        self.deref(dict.get("$class")?)?
            .as_dictionary()?
            .get("$classname")?
            .as_string()
    }

    fn string(&self, v: &'a Plist) -> Option<&'a str> {
        let resolved = self.deref(v)?;
        if let Some(s) = resolved.as_string() {
            return (s != "$null").then_some(s);
        }
        let d = resolved.as_dictionary()?;
        self.dictionary_string(d)
    }

    fn dictionary_string(&self, d: &'a Dictionary) -> Option<&'a str> {
        if matches!(self.class_name(d)?, "NSString" | "NSMutableString") {
            if let Some(s) = d
                .get("NS.string")
                .and_then(|x| self.deref(x))
                .and_then(Plist::as_string)
            {
                return Some(s);
            }
            if let Some(b) = d.get("NS.bytes").and_then(|x| self.data(x)) {
                return std::str::from_utf8(b).ok();
            }
        }
        None
    }

    fn data(&self, v: &'a Plist) -> Option<&'a [u8]> {
        let resolved = self.deref(v)?;
        if let Some(b) = resolved.as_data() {
            return Some(b);
        }
        let d = resolved.as_dictionary()?;
        if matches!(self.class_name(d)?, "NSData" | "NSMutableData") {
            if let Some(b) = d
                .get("NS.data")
                .and_then(|x| self.deref(x))
                .and_then(Plist::as_data)
            {
                return Some(b);
            }
            if let Some(b) = d
                .get("NS.bytes")
                .and_then(|x| self.deref(x))
                .and_then(Plist::as_data)
            {
                return Some(b);
            }
        }
        None
    }

    fn array_items(&self, v: &'a Plist, depth: usize) -> Result<Option<Vec<&'a Plist>>> {
        if depth > MAX_OBJECT_DEPTH {
            return Err(Error::Limit(LEGACY_LIMIT));
        }
        let Some(resolved) = self.deref(v) else {
            return Ok(None);
        };
        if let Some(arr) = resolved.as_array() {
            return Ok(Some(arr.iter().collect()));
        }
        let Some(d) = resolved.as_dictionary() else {
            return Ok(None);
        };
        let Some(cname) = self.class_name(d) else {
            return Ok(None);
        };
        if matches!(cname, "NSArray" | "NSMutableArray") {
            if let Some(arr) = d.get("NS.objects").and_then(Plist::as_array) {
                return Ok(Some(arr.iter().collect()));
            }
            let mut out = Vec::new();
            for i in 0..4096 {
                let Some(item) = d.get(&format!("NS.object.{i}")) else {
                    break;
                };
                out.push(item);
            }
            return Ok(Some(out));
        }
        if let Some(inner) = d.get("array_do") {
            return self.array_items(inner, depth + 1);
        }
        Ok(None)
    }

    fn register_image_bytes_keyed(
        &mut self,
        key_hint: Option<String>,
        raw: &'a [u8],
    ) -> Result<String> {
        let key = key_hint.unwrap_or_else(|| sha1_hex(raw));
        if !self.images.contains_key(&key) {
            if self.images.len() >= archive::MAX_ENTRIES - 2 {
                return Err(Error::Limit(LEGACY_LIMIT));
            }
            if raw.len() as u64 > archive::max_entry_bytes() {
                return Err(Error::Limit(LEGACY_LIMIT));
            }
            self.total_image_bytes = self
                .total_image_bytes
                .checked_add(raw.len() as u64)
                .ok_or(Error::Limit(LEGACY_LIMIT))?;
            if self.total_image_bytes > self.max_total {
                return Err(Error::Limit(LEGACY_LIMIT));
            }
            self.images.insert(key.clone(), raw);
        }
        Ok(key)
    }

    fn register_image_bytes(&mut self, sha_hint: Option<&[u8]>, raw: &'a [u8]) -> Result<String> {
        let key_hint = sha_hint.filter(|s| s.len() == 20).map(hex_bytes);
        self.register_image_bytes_keyed(key_hint, raw)
    }

    fn harvest_all_images(&mut self) -> Result<()> {
        for obj in self.objects {
            let Some(d) = obj.as_dictionary() else {
                continue;
            };
            let Some(cname) = self.class_name(d) else {
                continue;
            };
            if matches!(cname, "MSImageData" | "MSImmutableImageData") {
                if let Some(bytes) = d.get("data").and_then(|x| self.data(x)) {
                    let sha = d.get("sha1").and_then(|x| self.data(x));
                    self.register_image_bytes(sha, bytes)?;
                }
            } else if matches!(cname, "MSImageCollection" | "MSImmutableImageCollection")
                && let Some(images_dict) = d
                    .get("images")
                    .and_then(|x| self.deref(x))
                    .and_then(Plist::as_dictionary)
            {
                let pairs: Vec<(&Plist, &Plist)> = if let (Some(ks), Some(vs)) = (
                    images_dict.get("NS.keys").and_then(Plist::as_array),
                    images_dict.get("NS.objects").and_then(Plist::as_array),
                ) {
                    ks.iter().zip(vs.iter()).collect()
                } else {
                    let mut v = Vec::new();
                    for i in 0..2048 {
                        let (Some(k), Some(val)) = (
                            images_dict.get(&format!("NS.key.{i}")),
                            images_dict.get(&format!("NS.object.{i}")),
                        ) else {
                            break;
                        };
                        v.push((k, val));
                    }
                    v
                };
                for (k, val) in pairs {
                    let key_hint = self.sha1_key(k);
                    if let Some(img_obj) = self.deref(val).and_then(Plist::as_dictionary)
                        && let Some(bytes) = img_obj.get("data").and_then(|x| self.data(x))
                    {
                        self.register_image_bytes_keyed(key_hint, bytes)?;
                    } else if let Some(bytes) = self.data(val) {
                        self.register_image_bytes_keyed(key_hint, bytes)?;
                    }
                }
            }
        }
        Ok(())
    }

    fn sha1_key(&self, v: &'a Plist) -> Option<String> {
        if let Some(bytes) = self.data(v).filter(|b| b.len() == 20) {
            return Some(hex_bytes(bytes));
        }
        self.string(v)
            .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|s| s.to_ascii_lowercase())
    }

    fn dict_key(&self, v: &'a Plist) -> Option<String> {
        if let Some(s) = self.string(v) {
            return Some(s.to_owned());
        }
        match self.deref(v)? {
            Plist::Integer(i) => i
                .as_signed()
                .map(|n| n.to_string())
                .or_else(|| i.as_unsigned().map(|n| n.to_string())),
            _ => None,
        }
    }

    fn image_ref_value(&mut self, v: &'a Plist) -> Result<Option<Value>> {
        let Some(resolved) = self.deref(v) else {
            return Ok(None);
        };
        if let Some(key) = self.sha1_key(resolved) {
            if self.images.contains_key(&key) {
                return Ok(Some(json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": format!("images/{key}")
                })));
            }
            return Ok(None);
        }
        if let Some(d) = resolved.as_dictionary()
            && matches!(
                self.class_name(d),
                Some("MSImageData" | "MSImmutableImageData")
            )
        {
            if let Some(bytes) = d.get("data").and_then(|x| self.data(x)) {
                let sha = d.get("sha1").and_then(|x| self.data(x));
                let key = self.register_image_bytes(sha, bytes)?;
                return Ok(Some(json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": format!("images/{key}")
                })));
            }
            if let Some(key) = d.get("sha1").and_then(|x| self.sha1_key(x))
                && self.images.contains_key(&key)
            {
                return Ok(Some(json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": format!("images/{key}")
                })));
            }
        }
        Ok(None)
    }

    fn convert_value(
        &mut self,
        v: &'a Plist,
        depth: usize,
        active: &mut HashSet<usize>,
    ) -> Result<Option<Value>> {
        self.budget.charge(1, 0)?;
        if depth > MAX_OBJECT_DEPTH {
            return Err(Error::Limit(LEGACY_LIMIT));
        }
        let uid = self.uid_index(v);
        if let Some(idx) = uid
            && !active.insert(idx)
        {
            return Err(Error::Invalid("cyclic NSKeyedArchiver reference".into()));
        }
        let result = self.convert_value_inner(v, uid, depth, active);
        if let Some(idx) = uid {
            active.remove(&idx);
        }
        result
    }

    fn convert_value_inner(
        &mut self,
        v: &'a Plist,
        uid: Option<usize>,
        depth: usize,
        active: &mut HashSet<usize>,
    ) -> Result<Option<Value>> {
        let Some(resolved) = self.deref(v) else {
            return Ok(None);
        };
        match resolved {
            Plist::Boolean(b) => Ok(Some(Value::Bool(*b))),
            Plist::Integer(i) => Ok(i
                .as_signed()
                .map(|n| json!(n))
                .or_else(|| i.as_unsigned().map(|n| json!(n)))),
            Plist::Real(f) => Ok(f.is_finite().then(|| json!(*f))),
            Plist::String(s) => {
                self.budget.charge(0, s.len())?;
                Ok((s != "$null").then(|| Value::String(s.clone())))
            }
            Plist::Data(_) => Ok(None),
            Plist::Array(arr) => {
                let mut out = Vec::new();
                for item in arr {
                    if let Some(conv) = self.convert_value(item, depth + 1, active)? {
                        out.push(conv);
                    }
                }
                Ok(Some(Value::Array(out)))
            }
            Plist::Dictionary(d) => self.convert_dict(d, uid, depth, active),
            _ => Ok(None),
        }
    }

    fn convert_dict(
        &mut self,
        d: &'a Dictionary,
        uid: Option<usize>,
        depth: usize,
        active: &mut HashSet<usize>,
    ) -> Result<Option<Value>> {
        let Some(cname) = self.class_name(d) else {
            return Ok(None);
        };
        if matches!(cname, "NSString" | "NSMutableString") {
            let value = self.dictionary_string(d);
            if let Some(s) = value {
                self.budget.charge(0, s.len())?;
            }
            return Ok(value.map(|s| Value::String(s.to_owned())));
        }
        if matches!(
            cname,
            "NSArray"
                | "NSMutableArray"
                | "MSArray"
                | "MSImmutableArray"
                | "MSFillStyleCollection"
                | "MSImmutableFillStyleCollection"
                | "MSBorderStyleCollection"
                | "MSImmutableBorderStyleCollection"
                | "MSShadowStyleCollection"
                | "MSImmutableShadowStyleCollection"
                | "MSInnerShadowStyleCollection"
                | "MSImmutableInnerShadowStyleCollection"
        ) {
            if let Some(items) = d.get("NS.objects").and_then(Plist::as_array) {
                let mut out = Vec::new();
                for item in items {
                    if let Some(conv) = self.convert_value(item, depth + 1, active)? {
                        out.push(conv);
                    }
                }
                return Ok(Some(Value::Array(out)));
            }
            if d.contains_key("NS.object.0") {
                let mut out = Vec::new();
                for i in 0..4096 {
                    let Some(item) = d.get(&format!("NS.object.{i}")) else {
                        break;
                    };
                    if let Some(conv) = self.convert_value(item, depth + 1, active)? {
                        out.push(conv);
                    }
                }
                return Ok(Some(Value::Array(out)));
            }
            if let Some(inner) = d.get("array_do") {
                return self.convert_value(inner, depth + 1, active);
            }
            return Ok(Some(Value::Array(Vec::new())));
        }
        if matches!(cname, "NSDictionary" | "NSMutableDictionary") {
            let mut map = Map::new();
            if let (Some(ks), Some(vs)) = (
                d.get("NS.keys").and_then(Plist::as_array),
                d.get("NS.objects").and_then(Plist::as_array),
            ) {
                for (k, val) in ks.iter().zip(vs.iter()).take(256) {
                    if let Some(key_str) = self.dict_key(k)
                        && let Some(conv) = self.convert_value(val, depth + 1, active)?
                    {
                        self.budget.charge(0, key_str.len())?;
                        map.insert(key_str, conv);
                    }
                }
            } else {
                for i in 0..256 {
                    let (Some(k), Some(val)) = (
                        d.get(&format!("NS.key.{i}")),
                        d.get(&format!("NS.object.{i}")),
                    ) else {
                        break;
                    };
                    if let Some(key_str) = self.dict_key(k)
                        && let Some(conv) = self.convert_value(val, depth + 1, active)?
                    {
                        self.budget.charge(0, key_str.len())?;
                        map.insert(key_str, conv);
                    }
                }
            }
            return Ok(Some(Value::Object(map)));
        }
        if matches!(
            cname,
            "NSAttributedString" | "NSMutableAttributedString" | "NSTextStorage"
        ) {
            let decoded = archived_text::decode_in_objects(self.objects, d);
            if let Some(value) = &decoded {
                self.budget.charge_json(value)?;
            }
            return Ok(decoded);
        }
        if matches!(cname, "MSAttributedString" | "MSImmutableAttributedString") {
            if let Some(raw) = d.get("archivedAttributedString") {
                if let Some(inner) = self.deref(raw).and_then(Plist::as_dictionary)
                    && let Some(decoded) = archived_text::decode_in_objects(self.objects, inner)
                {
                    self.budget.charge_json(&decoded)?;
                    return Ok(Some(decoded));
                }
                if let Some(bytes) = self.data(raw)
                    && let Ok(decoded) = archived_text::decode_bytes(bytes)
                {
                    self.budget.charge_json(&decoded)?;
                    return Ok(Some(decoded));
                }
            }
            return Ok(Some(
                json!({"_class": "attributedString", "string": "", "attributes": []}),
            ));
        }
        if matches!(cname, "MSTextStyle" | "MSImmutableTextStyle") {
            let attr_src = d.get("encodedAttributes").or_else(|| d.get("attributes"));
            let encoded = attr_src
                .and_then(|x| archived_text::decode_style_attributes(self.objects, x))
                .unwrap_or_default();
            let result = json!({"_class":"textStyle","encodedAttributes":encoded});
            self.budget.charge_json(&result)?;
            return Ok(Some(result));
        }
        if matches!(cname, "MSArchivedColor" | "MSImmutableArchivedColor") {
            let num = |k: &str| {
                d.get(k)
                    .and_then(|x| self.deref(x))
                    .and_then(|x| {
                        x.as_real()
                            .or_else(|| x.as_signed_integer().map(|i| i as f64))
                    })
                    .unwrap_or(0.)
            };
            return Ok(Some(json!({
                "_class": "color",
                "red": num("dr"),
                "green": num("dg"),
                "blue": num("db"),
                "alpha": num("da"),
            })));
        }
        if matches!(cname, "MSImageData" | "MSImmutableImageData") {
            if let Some(bytes) = d.get("data").and_then(|x| self.data(x)) {
                let sha = d.get("sha1").and_then(|x| self.data(x));
                let key = self.register_image_bytes(sha, bytes)?;
                return Ok(Some(json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": format!("images/{key}")
                })));
            }
            if let Some(key) = d.get("sha1").and_then(|x| self.sha1_key(x))
                && self.images.contains_key(&key)
            {
                return Ok(Some(json!({
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSImageData",
                    "_ref": format!("images/{key}")
                })));
            }
            return Ok(None);
        }
        let Some(sketch_class) = mapped_sketch_class(cname) else {
            return Ok(None);
        };
        let mut out = Map::new();
        out.insert("_class".into(), Value::String(sketch_class.into()));

        for (k, raw_val) in d.iter() {
            if matches!(
                k.as_str(),
                "$class"
                    | "preview"
                    | "previewImages"
                    | "cachedImmutableModelObject"
                    | "instances"
                    | "images"
                    | "imageCollection"
                    | "layerSymbols"
            ) {
                continue;
            }
            if k == "storage" && sketch_class == "text" {
                if !out.contains_key("attributedString") {
                    if let Some(st) = self.deref(raw_val).and_then(Plist::as_dictionary)
                        && let Some(decoded) = archived_text::decode_in_objects(self.objects, st)
                    {
                        self.budget.charge_json(&decoded)?;
                        out.insert("attributedString".into(), decoded);
                    } else if let Some(bytes) = self.data(raw_val)
                        && let Ok(decoded) = archived_text::decode_bytes(bytes)
                    {
                        self.budget.charge_json(&decoded)?;
                        out.insert("attributedString".into(), decoded);
                    }
                }
                continue;
            }
            if (k == "imageSHA" || k == "image") && matches!(sketch_class, "bitmap" | "fill") {
                if let Some(img_ref) = self.image_ref_value(raw_val)? {
                    out.insert("image".into(), img_ref);
                }
                continue;
            }
            if k == "sizes" && sketch_class == "exportOptions" {
                if let Some(conv) = self.convert_value(raw_val, depth + 1, active)? {
                    out.insert("exportFormats".into(), conv);
                }
                continue;
            }
            if k == "format" && sketch_class == "exportFormat" {
                if let Some(s) = self.string(raw_val) {
                    self.budget.charge(0, s.len())?;
                    out.insert("fileFormat".into(), Value::String(s.to_owned()));
                }
                continue;
            }
            if k == "guides" && sketch_class == "rulerData" {
                if let Some(arr) = self.array_items(raw_val, 0)? {
                    self.budget.charge(arr.len(), 0)?;
                    let nums: Vec<Value> = arr
                        .into_iter()
                        .filter_map(|x| self.deref(x))
                        .filter_map(|x| {
                            x.as_real()
                                .or_else(|| x.as_signed_integer().map(|i| i as f64))
                        })
                        .filter(|x| x.is_finite())
                        .map(|x| json!(x))
                        .collect();
                    out.insert("guides".into(), Value::Array(nums));
                }
                continue;
            }
            if let Some(conv) = self.convert_value(raw_val, depth + 1, active)? {
                self.budget.charge(0, k.len())?;
                out.insert(k.clone(), conv);
            }
        }

        if needs_object_id(sketch_class) {
            let candidate = out
                .get("do_objectID")
                .or_else(|| out.get("objectID"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && *s != "$null" && s.len() <= 128 && !s.contains('/'))
                .map(str::to_owned);
            let final_id = match candidate {
                Some(id) if self.used_ids.insert(id.clone()) => id,
                _ => {
                    let seed = uid.unwrap_or(0) as u64;
                    let candidate_uid = format!("00000000-0000-4000-8000-{seed:012x}");
                    if seed > 0 && self.used_ids.insert(candidate_uid.clone()) {
                        candidate_uid
                    } else {
                        self.next_seq += 1;
                        let fresh = format!("00000000-0000-4000-8002-{:012x}", self.next_seq);
                        self.used_ids.insert(fresh.clone());
                        fresh
                    }
                }
            };
            out.insert("do_objectID".into(), Value::String(final_id));
        }
        if sketch_class == "exportFormat" {
            out.entry("absoluteSize".to_owned())
                .or_insert_with(|| json!(0));
            out.entry("namingScheme".to_owned())
                .or_insert_with(|| json!(0));
            out.entry("visibleScaleType".to_owned())
                .or_insert_with(|| json!(0));
            out.entry("name".to_owned()).or_insert_with(|| json!(""));
            out.entry("scale".to_owned()).or_insert_with(|| json!(1.0));
        }

        Ok(Some(Value::Object(out)))
    }
}

pub fn read_sqlite_sketch(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    let admission = LegacyAdmission::from_host();
    let max_total = admission.total_bytes;
    let reader = SqliteReader::open(bytes, admission.payload_bytes)?;
    let root = reader.payload_root()?;
    let main_blob = reader
        .find_record(root, usize::MAX, |bytes| {
            let mut row = parse_record(bytes)?;
            (row.len() >= 2 && row.first()?.as_str()? == "main")
                .then(|| row.swap_remove(1).into_blob())
                .flatten()
        })?
        .ok_or_else(|| Error::Missing("legacy Sketch SQLite3 main payload".into()))?;

    let plist = read_bounded_bplist(&main_blob, &admission)?;
    let dict = plist
        .as_dictionary()
        .ok_or_else(|| Error::Invalid("legacy Sketch bplist root".into()))?;
    if !matches!(
        dict.get("$archiver").and_then(Plist::as_string),
        Some("NSKeyedArchiver" | "MSArchiver")
    ) {
        return Err(Error::Invalid(
            "legacy Sketch archiver must be NSKeyedArchiver or MSArchiver".into(),
        ));
    }
    let objects = dict
        .get("$objects")
        .and_then(Plist::as_array)
        .ok_or_else(|| Error::Invalid("legacy Sketch $objects missing".into()))?;
    let root_uid = dict
        .get("$top")
        .and_then(Plist::as_dictionary)
        .and_then(|t| t.get("root"))
        .ok_or_else(|| Error::Invalid("legacy Sketch $top.root missing".into()))?;
    if objects.len() > admission.max_plist_objects {
        return Err(Error::Limit(LEGACY_LIMIT));
    }

    let mut conv = KeyedConverter {
        objects,
        images: BTreeMap::new(),
        total_image_bytes: 0,
        max_total: admission.images_bytes,
        used_ids: HashSet::new(),
        next_seq: 0,
        budget: ExpansionBudget {
            visits: admission.max_plist_events,
            bytes: admission.expansion_bytes,
        },
    };
    conv.harvest_all_images()?;
    let mut active = HashSet::new();
    let doc_val = conv
        .convert_value(root_uid, 0, &mut active)?
        .ok_or_else(|| Error::Invalid("legacy Sketch MSDocumentData missing".into()))?;
    let Value::Object(mut doc_obj) = doc_val else {
        return Err(Error::Invalid(
            "legacy Sketch document must be an object".into(),
        ));
    };

    let raw_pages = doc_obj
        .remove("pages")
        .and_then(|p| match p {
            Value::Array(v) => Some(v),
            _ => None,
        })
        .unwrap_or_default();

    if raw_pages.len() + conv.images.len() + 2 > archive::MAX_ENTRIES {
        return Err(Error::Limit(LEGACY_LIMIT));
    }
    let mut files = BTreeMap::new();
    let mut page_refs = Vec::new();
    let mut pages_and_artboards = Map::new();

    for (idx, mut page) in raw_pages.into_iter().enumerate() {
        let page_id = page
            .get("do_objectID")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("00000000-0000-4000-8001-{idx:012x}"));
        if let Some(obj) = page.as_object_mut() {
            obj.insert("_class".into(), json!("page"));
            obj.insert("do_objectID".into(), Value::String(page_id.clone()));
            obj.entry("layers".to_owned()).or_insert_with(|| json!([]));
        }
        let page_name = page
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Page")
            .to_owned();
        let mut artboards = Map::new();
        if let Some(layers) = page.get("layers").and_then(Value::as_array) {
            for layer in layers {
                if layer.get("_class").and_then(Value::as_str) == Some("artboard")
                    && let Some(aid) = layer.get("do_objectID").and_then(Value::as_str)
                {
                    let aname = layer
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Artboard");
                    artboards.insert(aid.to_owned(), json!({ "name": aname }));
                }
            }
        }
        pages_and_artboards.insert(
            page_id.clone(),
            json!({ "name": page_name, "artboards": artboards }),
        );
        page_refs.push(json!({
            "_class": "MSJSONFileReference",
            "_ref_class": "MSImmutablePage",
            "_ref": format!("pages/{page_id}")
        }));
        let page_bytes = serde_json::to_vec(&page)
            .map_err(|e| Error::Invalid(format!("legacy page serialize: {e}")))?;
        files.insert(format!("pages/{page_id}.json"), page_bytes);
    }

    doc_obj.insert("pages".into(), Value::Array(page_refs));
    let meta = json!({
        "app": "com.bohemiancoding.sketch3",
        "appVersion": "42",
        "version": 87,
        "pagesAndArtboards": pages_and_artboards,
    });
    files.insert(
        "meta.json".into(),
        serde_json::to_vec(&meta).map_err(|e| Error::Invalid(e.to_string()))?,
    );
    files.insert(
        "document.json".into(),
        serde_json::to_vec(&Value::Object(doc_obj)).map_err(|e| Error::Invalid(e.to_string()))?,
    );
    for (sha, img) in conv.images {
        files.insert(format!("images/{sha}"), img.to_vec());
    }
    let mut total = 0u64;
    for (name, bytes) in &files {
        if bytes.len() as u64 > archive::entry_limit(name) {
            return Err(Error::Limit(LEGACY_LIMIT));
        }
        total = total
            .checked_add(bytes.len() as u64)
            .ok_or(Error::Limit(LEGACY_LIMIT))?;
    }
    if total > max_total {
        return Err(Error::Limit(LEGACY_LIMIT));
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_strings_are_charged_per_emitted_occurrence() {
        let objects = vec![Plist::String("$null".into()), Plist::String("Label".into())];
        let field = Plist::Uid(plist::Uid::new(1));
        let mut converter = KeyedConverter {
            objects: &objects,
            images: BTreeMap::new(),
            used_ids: HashSet::new(),
            total_image_bytes: 0,
            max_total: 1024,
            next_seq: 0,
            budget: ExpansionBudget {
                visits: 2,
                bytes: 2 * (std::mem::size_of::<Value>() + 5),
            },
        };
        for _ in 0..2 {
            assert_eq!(
                converter
                    .convert_value(&field, 0, &mut HashSet::new())
                    .unwrap(),
                Some(json!("Label"))
            );
        }
        assert_eq!((converter.budget.visits, converter.budget.bytes), (0, 0));
        assert!(matches!(
            converter.budget.charge(1, 0),
            Err(Error::Limit(_))
        ));
        let mut bytes = ExpansionBudget {
            visits: 1,
            bytes: 2,
        };
        assert!(matches!(bytes.charge(0, 3), Err(Error::Limit(_))));
    }

    #[test]
    fn legacy_admission_bounds_decoder_work_below_host_budget() {
        let admission = LegacyAdmission::from_host();
        assert!(admission.payload_bytes <= LEGACY_MAX_PAYLOAD_BYTES as usize);
        assert!(admission.expansion_bytes <= LEGACY_MAX_EXPANSION_BYTES as usize);
        assert!(admission.max_plist_objects <= LEGACY_MAX_PLIST_OBJECTS as usize);
        assert!(admission.total_bytes <= (LEGACY_MAX_PAYLOAD_BYTES + LEGACY_MAX_EXPANSION_BYTES));
        let mut budget = ExpansionBudget {
            visits: admission.max_plist_events,
            bytes: admission.expansion_bytes,
        };
        assert_eq!(
            budget.charge(0, admission.expansion_bytes + 1).unwrap_err(),
            Error::Limit(LEGACY_LIMIT)
        );
    }

    #[test]
    fn bplist_object_preflight_rejects_oversized_object_table() {
        let mut bytes = b"bplist00".to_vec();
        let mut trailer = [0u8; 32];
        trailer[6] = 1;
        trailer[7] = 1;
        trailer[8..16].copy_from_slice(&(LEGACY_MAX_PLIST_OBJECTS + 1).to_be_bytes());
        trailer[24..32].copy_from_slice(&8u64.to_be_bytes());
        bytes.extend_from_slice(&trailer);
        let admission = LegacyAdmission::from_host();
        assert_eq!(
            read_bounded_bplist(&bytes, &admission).unwrap_err(),
            Error::Limit(LEGACY_LIMIT)
        );
    }

    #[test]
    fn diamond_keyed_archive_rejects_before_exponential_expansion() {
        let mut objects = vec![Plist::String("$null".into())];
        let push = |objects: &mut Vec<Plist>, value: Plist| -> Plist {
            let uid = Plist::Uid(plist::Uid::new(objects.len() as u64));
            objects.push(value);
            uid
        };
        let mut array_class = Dictionary::new();
        array_class.insert("$classname".into(), Plist::String("NSArray".into()));
        let array_class = push(&mut objects, Plist::Dictionary(array_class));
        let mut document_class = Dictionary::new();
        document_class.insert("$classname".into(), Plist::String("MSDocumentData".into()));
        let document_class = push(&mut objects, Plist::Dictionary(document_class));
        let leaf = push(&mut objects, Plist::String("x".into()));
        let mut current = leaf;
        for _ in 0..32 {
            let mut array = Dictionary::new();
            array.insert("$class".into(), array_class.clone());
            array.insert(
                "NS.objects".into(),
                Plist::Array(vec![current.clone(), current.clone()]),
            );
            current = push(&mut objects, Plist::Dictionary(array));
        }
        let mut document = Dictionary::new();
        document.insert("$class".into(), document_class);
        document.insert("do_objectID".into(), Plist::String("doc".into()));
        document.insert("pages".into(), current);
        let root = push(&mut objects, Plist::Dictionary(document));
        let mut top = Dictionary::new();
        top.insert("root".into(), root);
        let mut archive = Dictionary::new();
        archive.insert("$version".into(), Plist::Integer(100_000.into()));
        archive.insert("$archiver".into(), Plist::String("NSKeyedArchiver".into()));
        archive.insert("$objects".into(), Plist::Array(objects));
        archive.insert("$top".into(), Plist::Dictionary(top));
        let mut bplist = Vec::new();
        Plist::Dictionary(archive)
            .to_writer_binary(&mut bplist)
            .unwrap();
        assert!(
            bplist.len() < 4 * 1024,
            "attack fixture grew to {} bytes",
            bplist.len()
        );

        let page_size = 8192usize;
        let mut sqlite = vec![0u8; page_size * 2];
        sqlite[..16].copy_from_slice(b"SQLite format 3\0");
        sqlite[16..18].copy_from_slice(&(page_size as u16).to_be_bytes());
        sqlite[18] = 1;
        sqlite[19] = 1;
        sqlite[28..32].copy_from_slice(&2u32.to_be_bytes());
        sqlite[56..60].copy_from_slice(&1u32.to_be_bytes());
        let varint = |mut v: u64| {
            let mut groups = vec![(v & 0x7f) as u8];
            v >>= 7;
            while v > 0 {
                groups.push(((v & 0x7f) as u8) | 0x80);
                v >>= 7;
            }
            groups.reverse();
            groups
        };
        let sql = b"CREATE TABLE payload (name text, value blob)";
        let mut header = Vec::new();
        for field in [
            13 + 5 * 2,
            13 + 7 * 2,
            13 + 7 * 2,
            1,
            13 + (sql.len() as u64) * 2,
        ] {
            header.extend(varint(field));
        }
        let mut record = varint((header.len() + 1) as u64);
        record.extend(header);
        record.extend_from_slice(b"tablepayloadpayload");
        record.push(2);
        record.extend(sql);
        let mut cell = varint(record.len() as u64);
        cell.extend(varint(1));
        cell.extend(record);
        let offset = page_size - cell.len();
        sqlite[100] = 0x0d;
        sqlite[103..105].copy_from_slice(&1u16.to_be_bytes());
        sqlite[105..107].copy_from_slice(&(offset as u16).to_be_bytes());
        sqlite[108..110].copy_from_slice(&(offset as u16).to_be_bytes());
        sqlite[offset..page_size].copy_from_slice(&cell);

        let mut payload_header = Vec::new();
        payload_header.extend(varint(13 + 4 * 2));
        payload_header.extend(varint(12 + (bplist.len() as u64) * 2));
        let mut payload = varint((payload_header.len() + 1) as u64);
        payload.extend(payload_header);
        payload.extend_from_slice(b"main");
        payload.extend_from_slice(&bplist);
        let mut payload_cell = varint(payload.len() as u64);
        payload_cell.extend(varint(1));
        payload_cell.extend(payload);
        let payload_offset = page_size - payload_cell.len();
        let page = page_size;
        sqlite[page] = 0x0d;
        sqlite[page + 3..page + 5].copy_from_slice(&1u16.to_be_bytes());
        sqlite[page + 5..page + 7].copy_from_slice(&(payload_offset as u16).to_be_bytes());
        sqlite[page + 8..page + 10].copy_from_slice(&(payload_offset as u16).to_be_bytes());
        sqlite[page + payload_offset..page + page_size].copy_from_slice(&payload_cell);

        let err = read_sqlite_sketch(&sqlite).unwrap_err();
        assert!(
            matches!(err, Error::Limit(_)),
            "expected Limit error, got {err:?}"
        );
    }
}
