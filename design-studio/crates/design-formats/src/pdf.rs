//! PDF lexer, cross-reference tables, object streams and page tree.
//! All stream decoding uses a fixed size ceiling shared with image import.
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

pub const MAX_STREAM_BYTES: usize = 64 * 1024 * 1024;
pub const SCENE_LIMIT: f64 = 1e7;
const MAX_XREF_ENTRIES: u64 = 1 << 20;
const MAX_PARSE_DEPTH: usize = 128;

/// Decode one RFC 1950 zlib/Flate stream with the existing 64 MiB hard ceiling.
/// Native builds use libdeflate's zlib decoder (the same bounded growth loop as
/// the FIG inflater); wasm32 and feature builds without libdeflater keep the
/// pure-Rust miniz_oxide path. Both produce identical decompressed bytes and
/// map every malformed/truncated/over-limit input to the same error string.
fn inflate_zlib_bounded(raw: &[u8], limit: usize) -> Result<Vec<u8>, String> {
    #[cfg(all(not(target_arch = "wasm32"), feature = "pdf-interop"))]
    {
        let mut decoder = libdeflater::Decompressor::new();
        let mut capacity = raw.len().saturating_mul(4).max(1 << 16).min(limit.max(1));
        loop {
            let mut bytes = vec![0; capacity];
            match decoder.zlib_decompress(raw, &mut bytes) {
                Ok(written) => {
                    bytes.truncate(written);
                    return Ok(bytes);
                }
                Err(libdeflater::DecompressionError::InsufficientSpace) if capacity < limit => {
                    capacity = capacity.saturating_mul(2).min(limit);
                }
                Err(_) => return Err("pdf flate stream decompression failed".into()),
            }
        }
    }
    #[cfg(not(all(not(target_arch = "wasm32"), feature = "pdf-interop")))]
    {
        miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, limit)
            .map_err(|_| "pdf flate stream decompression failed".to_string())
    }
}

fn header_offset(bytes: &[u8]) -> Option<usize> {
    let scan = &bytes[..bytes.len().min(1024)];
    memchr::memmem::find(scan, b"%PDF-")
}

/// A PDF carries a `%PDF-` header within its first 1024 bytes.
pub fn is_pdf_file(bytes: &[u8]) -> bool {
    header_offset(bytes).is_some()
}

// ---------------------------------------------------------------------------
// object model + lexer
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub enum Obj {
    Null,
    /// Parsed for token correctness.
    Bool(#[allow(dead_code)] bool),
    Num(f64),
    Str(Vec<u8>),
    Name(String),
    Array(Vec<Obj>),
    Dict(Vec<(String, Obj)>),
    Ref(u32, u32),
    Keyword(String),
}

impl Obj {
    pub fn get(&self, key: &str) -> Option<&Obj> {
        let Obj::Dict(pairs) = self else {
            return None;
        };
        pairs.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    pub fn number(&self) -> Option<f64> {
        match self {
            Obj::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn integer(&self) -> Option<i64> {
        self.number()
            .filter(|n| n.fract() == 0. && n.abs() <= 9.0e15)
            .map(|n| n as i64)
    }
    pub fn name(&self) -> Option<&str> {
        match self {
            Obj::Name(s) => Some(s),
            _ => None,
        }
    }
    fn array(&self) -> Option<&[Obj]> {
        match self {
            Obj::Array(v) => Some(v),
            _ => None,
        }
    }
    pub fn reference(&self) -> Option<(u32, u32)> {
        match self {
            Obj::Ref(n, g) => Some((*n, *g)),
            _ => None,
        }
    }
    pub fn is_name(&self, name: &str) -> bool {
        matches!(self, Obj::Name(s) if s == name)
    }
}

fn is_ws(c: u8) -> bool {
    matches!(c, 0 | b'\t' | b'\n' | 0x0c | b'\r' | b' ')
}

fn is_delim(c: u8) -> bool {
    matches!(
        c,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

fn hex_digit(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

/// Byte-level cursor over PDF syntax (objects, streams and content streams
/// share one lexer).
pub struct Parser<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Parser<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Self { b, p: 0 }
    }
    fn eof(&self) -> bool {
        self.p >= self.b.len()
    }
    fn byte(&self) -> Option<u8> {
        self.b.get(self.p).copied()
    }
    fn skip_ws(&mut self) {
        while let Some(c) = self.byte() {
            if is_ws(c) {
                self.p += 1;
            } else if c == b'%' {
                while let Some(c) = self.byte()
                    && !matches!(c, b'\n' | b'\r')
                {
                    self.p += 1;
                }
            } else {
                break;
            }
        }
    }
    /// Run of regular characters (operators like `f*`, `Tj`, `obj`, `stream`).
    fn keyword(&mut self) -> Cow<'a, str> {
        let start = self.p;
        while let Some(c) = self.byte()
            && !is_ws(c)
            && !is_delim(c)
        {
            self.p += 1;
        }
        String::from_utf8_lossy(&self.b[start..self.p])
    }
    fn number(&mut self) -> Result<f64, String> {
        let start = self.p;
        if matches!(self.byte(), Some(b'+' | b'-')) {
            self.p += 1;
        }
        while matches!(self.byte(), Some(b'0'..=b'9')) {
            self.p += 1;
        }
        if self.byte() == Some(b'.') {
            self.p += 1;
            while matches!(self.byte(), Some(b'0'..=b'9')) {
                self.p += 1;
            }
        }
        let text = std::str::from_utf8(&self.b[start..self.p])
            .map_err(|_| "malformed pdf number".to_string())?;
        if text.is_empty() || text == "+" || text == "-" || text == "." {
            return Err("malformed pdf number".into());
        }
        text.parse::<f64>()
            .map_err(|_| "malformed pdf number".into())
    }
    fn name(&mut self) -> Result<String, String> {
        self.p += 1; // '/'
        let mut out = String::new();
        while let Some(c) = self.byte()
            && !is_ws(c)
            && !is_delim(c)
        {
            self.p += 1;
            if c == b'#'
                && let (Some(hi), Some(lo)) = (
                    self.byte().and_then(hex_digit),
                    self.b.get(self.p + 1).copied().and_then(hex_digit),
                )
            {
                self.p += 2;
                out.push((hi * 16 + lo) as char);
            } else {
                out.push(c as char);
            }
        }
        Ok(out)
    }
    fn literal_string(&mut self) -> Result<Vec<u8>, String> {
        self.p += 1; // '('
        let mut depth = 1u32;
        let mut out = Vec::new();
        while depth > 0 {
            let Some(c) = self.byte() else {
                return Err("unterminated pdf string".into());
            };
            self.p += 1;
            match c {
                b'(' => {
                    depth += 1;
                    out.push(b'(');
                }
                b')' => {
                    depth -= 1;
                    if depth > 0 {
                        out.push(b')');
                    }
                }
                b'\\' => {
                    let Some(e) = self.byte() else {
                        return Err("unterminated pdf string escape".into());
                    };
                    self.p += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'(' | b')' | b'\\' => out.push(e),
                        b'0'..=b'7' => {
                            let mut v = u32::from(e - b'0');
                            let mut extra = 0;
                            while extra < 2
                                && let Some(d @ b'0'..=b'7') = self.byte()
                            {
                                v = v * 8 + u32::from(d - b'0');
                                self.p += 1;
                                extra += 1;
                            }
                            out.push((v & 0xff) as u8);
                        }
                        // line continuation
                        b'\n' => {}
                        b'\r' => {
                            if self.byte() == Some(b'\n') {
                                self.p += 1;
                            }
                        }
                        _ => out.push(e),
                    }
                }
                _ => out.push(c),
            }
        }
        Ok(out)
    }
    fn hex_string(&mut self) -> Result<Vec<u8>, String> {
        self.p += 1; // '<'
        let mut digits: Vec<u8> = Vec::new();
        let mut closed = false;
        while let Some(c) = self.byte() {
            self.p += 1;
            if c == b'>' {
                closed = true;
                break;
            }
            if let Some(v) = hex_digit(c) {
                digits.push(v);
            }
        }
        if !closed {
            return Err("unterminated pdf hex string".into());
        }
        if digits.len() % 2 == 1 {
            digits.push(0);
        }
        Ok(digits.chunks(2).map(|p| p[0] * 16 + p[1]).collect())
    }
    fn parse_object(&mut self) -> Result<Obj, String> {
        self.parse_object_depth(0)
    }
    fn parse_object_depth(&mut self, depth: usize) -> Result<Obj, String> {
        if depth > MAX_PARSE_DEPTH {
            return Err("pdf nesting too deep".into());
        }
        self.skip_ws();
        match self.byte() {
            None => Err("unexpected end of pdf data".into()),
            Some(b'[') => {
                self.p += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_ws();
                    if self.byte() == Some(b']') {
                        self.p += 1;
                        break;
                    }
                    if self.eof() {
                        return Err("unterminated pdf array".into());
                    }
                    items.push(self.parse_value_depth(depth + 1)?);
                }
                Ok(Obj::Array(items))
            }
            Some(b'<') if self.b.get(self.p + 1) == Some(&b'<') => {
                self.p += 2;
                let mut pairs = Vec::new();
                loop {
                    self.skip_ws();
                    if self.b[self.p.min(self.b.len())..].starts_with(b">>") {
                        self.p += 2;
                        break;
                    }
                    if self.eof() {
                        return Err("unterminated pdf dictionary".into());
                    }
                    if self.byte() != Some(b'/') {
                        return Err("pdf dictionary keys must be names".into());
                    }
                    let key = self.name()?;
                    let value = self.parse_value_depth(depth + 1)?;
                    pairs.push((key, value));
                }
                Ok(Obj::Dict(pairs))
            }
            Some(b'/') => Ok(Obj::Name(self.name()?)),
            Some(b'(') => Ok(Obj::Str(self.literal_string()?)),
            Some(b'<') => Ok(Obj::Str(self.hex_string()?)),
            Some(c) if c == b'+' || c == b'-' || c == b'.' || c.is_ascii_digit() => {
                Ok(Obj::Num(self.number()?))
            }
            Some(_) => {
                let word = self.keyword();
                match word.as_ref() {
                    "true" => Ok(Obj::Bool(true)),
                    "false" => Ok(Obj::Bool(false)),
                    "null" => Ok(Obj::Null),
                    "" => Err("malformed pdf token".into()),
                    _ => Ok(Obj::Keyword(word.into_owned())),
                }
            }
        }
    }
    /// Dictionary/array value: a direct object, or `num gen R` indirect ref.
    fn parse_value_depth(&mut self, depth: usize) -> Result<Obj, String> {
        let first = self.parse_object_depth(depth)?;
        if let Obj::Num(n) = first
            && (0.0..=u32::MAX as f64).contains(&n)
            && n.fract() == 0.
        {
            let save = self.p;
            if let Ok(Obj::Num(g)) = self.parse_object_depth(depth)
                && (0.0..=u32::MAX as f64).contains(&g)
                && g.fract() == 0.
                && {
                    self.skip_ws();
                    self.byte() == Some(b'R')
                        && !self
                            .b
                            .get(self.p + 1)
                            .is_some_and(|&c| !is_ws(c) && !is_delim(c))
                }
            {
                self.p += 1;
                return Ok(Obj::Ref(n as u32, g as u32));
            }
            self.p = save;
        }
        Ok(first)
    }
}

// ---------------------------------------------------------------------------
// file structure: xref tables/streams, indirect objects, object streams
// ---------------------------------------------------------------------------

#[derive(Clone)]
enum Entry {
    Offset(u64),
    Compressed { stream: u32, index: u32 },
}

pub enum PdfObject {
    Plain(Obj),
    Stream { dict: Obj, data: Rc<Vec<u8>> },
}

/// Cached decode result: (stream dict, decoded payload).
pub type DecodedStream = Rc<(Obj, Rc<Vec<u8>>)>;

#[derive(Clone, Copy, Default)]
pub struct PageGeometry {
    pub media: Option<[f64; 4]>,
    pub crop: Option<[f64; 4]>,
    pub rotation: i64,
}

pub struct PageSpec {
    pub geometry: PageGeometry,
    pub unit: f64,
    pub contents: Vec<u32>,
    pub resources: Obj,
    pub annots: Vec<Obj>,
}

pub struct PdfFile<'a> {
    bytes: &'a [u8],
    entries: BTreeMap<u32, Entry>,
    root: Option<(u32, u32)>,
    cache: HashMap<u32, Rc<PdfObject>>,
    decoded: HashMap<u32, DecodedStream>,
    object_streams: HashMap<u32, (usize, Vec<Option<usize>>)>,
    busy: Vec<u32>,
    version: String,
}

impl<'a> PdfFile<'a> {
    pub fn new(bytes: &'a [u8]) -> Result<PdfFile<'a>, String> {
        let offset = header_offset(bytes).ok_or("missing pdf header")?;
        // Per ISO 32000-1 §7.5.2, `%PDF-` may appear after up to 1024 leading
        // bytes; xref/startxref offsets are relative to the `%PDF-` header.
        let bytes = &bytes[offset..];
        let mut end = 5;
        while end < bytes.len() && end < 13 && (bytes[end].is_ascii_digit() || bytes[end] == b'.') {
            end += 1;
        }
        let version = std::str::from_utf8(&bytes[5..end]).unwrap_or("1.4");
        let version = if version.contains('.') {
            version.to_string()
        } else {
            "1.4".into()
        };
        let marker = memchr::memmem::rfind(bytes, b"startxref").ok_or("pdf missing startxref")?;
        let mut parser = Parser::new(bytes);
        parser.p = marker + 9;
        parser.skip_ws();
        let start_num = parser.number()?;
        if !start_num.is_finite()
            || start_num < 0.
            || start_num.fract() != 0.
            || start_num > usize::MAX as f64
        {
            return Err("pdf xref offset out of range".into());
        }
        let start = start_num as u64;

        let mut file = PdfFile {
            bytes,
            entries: BTreeMap::new(),
            root: None,
            cache: HashMap::new(),
            decoded: HashMap::new(),
            object_streams: HashMap::new(),
            busy: Vec::new(),
            version,
        };
        let mut trailer = file.load_xref(start)?;
        if trailer.get("Encrypt").is_some() {
            return Err("encrypted pdf documents are not supported".into());
        }
        if let Some(r) = trailer.get("Root").and_then(Obj::reference) {
            file.root = Some(r);
        }
        let mut prev = trailer.get("Prev").and_then(Obj::integer);
        let mut hops = 0;
        while let Some(p) = prev {
            hops += 1;
            if hops > 32 {
                return Err("pdf xref chain too long".into());
            }
            let prev_off = u64::try_from(p).map_err(|_| "pdf xref offset out of range")?;
            trailer = file.load_xref(prev_off)?;
            if file.root.is_none()
                && let Some(r) = trailer.get("Root").and_then(Obj::reference)
            {
                file.root = Some(r);
            }
            prev = trailer.get("Prev").and_then(Obj::integer);
        }
        if file.root.is_none() {
            return Err("pdf trailer missing /Root".into());
        }
        Ok(file)
    }

    fn load_xref(&mut self, offset: u64) -> Result<Obj, String> {
        let off = usize::try_from(offset)
            .ok()
            .filter(|&o| o < self.bytes.len())
            .ok_or("pdf xref offset out of range")?;
        let bytes = self.bytes;
        let mut parser = Parser::new(bytes);
        parser.p = off;
        parser.skip_ws();
        match parser.byte() {
            Some(b'x') => {
                if parser.keyword().as_ref() != "xref" {
                    return Err("invalid pdf xref section".into());
                }
                self.classic_xref(&mut parser)
            }
            Some(c) if c.is_ascii_digit() => self.xref_stream(offset),
            _ => Err("invalid pdf xref section".into()),
        }
    }

    fn classic_xref(&mut self, parser: &mut Parser<'_>) -> Result<Obj, String> {
        let mut seen: u64 = 0;
        loop {
            parser.skip_ws();
            match parser.byte() {
                None => return Err("pdf xref table missing trailer".into()),
                Some(b't') => {
                    if parser.keyword().as_ref() != "trailer" {
                        return Err("malformed pdf xref table".into());
                    }
                    let trailer = parser.parse_object()?;
                    // Hybrid-reference files keep extra entries in a stream.
                    if let Some(x) = trailer.get("XRefStm").and_then(Obj::integer) {
                        let stm_off =
                            u64::try_from(x).map_err(|_| "pdf xref offset out of range")?;
                        let _ = self.xref_stream(stm_off)?;
                    }
                    return Ok(trailer);
                }
                Some(c) if c.is_ascii_digit() || c == b'+' || c == b'-' => {
                    let first = parser.number()?;
                    parser.skip_ws();
                    let count = parser.number()?;
                    if !first.is_finite()
                        || !count.is_finite()
                        || first < 0.
                        || count < 0.
                        || first.fract() != 0.
                        || count.fract() != 0.
                    {
                        return Err("malformed pdf xref subsection".into());
                    }
                    if count > MAX_XREF_ENTRIES as f64 {
                        return Err("pdf xref entry budget exceeded".into());
                    }
                    for i in 0..count as u64 {
                        parser.skip_ws();
                        let off = parser.number()?;
                        parser.skip_ws();
                        let _generation = parser.number()?;
                        parser.skip_ws();
                        seen += 1;
                        if seen > MAX_XREF_ENTRIES {
                            return Err("pdf xref entry budget exceeded".into());
                        }
                        match parser.byte() {
                            Some(b'n') => {
                                parser.p += 1;
                                if let Some(key) = (first as u64).checked_add(i)
                                    && off.is_finite()
                                    && off >= 0.
                                    && off.fract() == 0.
                                    && key <= u32::MAX as u64
                                {
                                    self.entries
                                        .entry(key as u32)
                                        .or_insert(Entry::Offset(off as u64));
                                }
                            }
                            Some(b'f') => parser.p += 1,
                            _ => return Err("malformed pdf xref entry".into()),
                        }
                    }
                }
                _ => return Err("malformed pdf xref table".into()),
            }
        }
    }

    fn xref_stream(&mut self, offset: u64) -> Result<Obj, String> {
        let (_, object) = self.parse_indirect(offset)?;
        let PdfObject::Stream { dict, data } = object else {
            return Err("pdf cross-reference stream expected".into());
        };
        let widths: Vec<usize> = dict
            .get("W")
            .and_then(Obj::array)
            .map(|a| {
                a.iter()
                    .filter_map(|o| o.integer().map(|v| v.max(0) as usize))
                    .collect()
            })
            .unwrap_or_default();
        let row: usize = widths
            .iter()
            .try_fold(0usize, |acc, &w| acc.checked_add(w))
            .ok_or("malformed pdf xref stream widths")?;
        if widths.len() != 3 || widths.iter().any(|w| *w > 8) || row == 0 {
            return Err("malformed pdf xref stream widths".into());
        }
        let decoded = self.decode_stream_bytes(&dict, &data).map_err(|e| {
            if e.starts_with("unsupported stream filter") {
                "Unsupported PDF cross-reference stream".to_string()
            } else {
                e
            }
        })?;
        let size = dict.get("Size").and_then(Obj::integer).unwrap_or(0).max(0);
        let mut index: Vec<i64> = dict
            .get("Index")
            .and_then(Obj::array)
            .map(|a| a.iter().filter_map(Obj::integer).collect())
            .unwrap_or_default();
        if index.is_empty() {
            index = vec![0, size];
        }
        let mut pos = 0usize;
        let mut seen: u64 = 0;
        for chunk in index.chunks(2) {
            if chunk.len() != 2 {
                return Err("malformed pdf xref stream index".into());
            }
            let first = chunk[0].max(0) as u64;
            for i in 0..chunk[1].max(0) as u64 {
                let Some(next_pos) = pos.checked_add(row) else {
                    return Err("truncated pdf xref stream".into());
                };
                if next_pos > decoded.len() {
                    return Err("truncated pdf xref stream".into());
                }
                seen += 1;
                if seen > MAX_XREF_ENTRIES {
                    return Err("pdf xref entry budget exceeded".into());
                }
                let entry = &decoded[pos..next_pos];
                let kind = if widths[0] > 0 {
                    read_field(entry, 0, widths[0])
                } else {
                    1
                };
                let field1 = read_field(entry, widths[0], widths[1]);
                let field2 = read_field(entry, widths[0] + widths[1], widths[2]);
                if let Some(key) = first.checked_add(i)
                    && key <= u32::MAX as u64
                {
                    match kind {
                        1 => {
                            self.entries
                                .entry(key as u32)
                                .or_insert(Entry::Offset(field1));
                        }
                        2 => {
                            self.entries.entry(key as u32).or_insert(Entry::Compressed {
                                stream: field1.min(u32::MAX as u64) as u32,
                                index: field2.min(u32::MAX as u64) as u32,
                            });
                        }
                        _ => {}
                    }
                }
                pos = next_pos;
            }
        }
        Ok(dict)
    }

    /// Read `num gen obj` at a byte offset; stream payloads are kept raw.
    fn parse_indirect(&mut self, offset: u64) -> Result<(u32, PdfObject), String> {
        let bytes = self.bytes;
        let off = usize::try_from(offset)
            .ok()
            .filter(|&o| o < bytes.len())
            .ok_or("pdf object offset out of range")?;
        let mut parser = Parser::new(bytes);
        parser.p = off;
        parser.skip_ws();
        let num = parser.number()?;
        parser.skip_ws();
        let generation = parser.number()?;
        if !(0.0..=u32::MAX as f64).contains(&num) || num.fract() != 0. {
            return Err("malformed pdf object number".into());
        }
        let _ = generation;
        parser.skip_ws();
        if parser.keyword().as_ref() != "obj" {
            return Err("malformed pdf object header".into());
        }
        parser.skip_ws();
        let body = parser.parse_object()?;
        parser.skip_ws();
        let object = if parser.byte() == Some(b's') && parser.keyword().as_ref() == "stream" {
            if parser.byte() == Some(b'\r') {
                parser.p += 1;
            }
            if parser.byte() == Some(b'\n') {
                parser.p += 1;
            }
            let start = parser.p;
            let length = match body.get("Length") {
                Some(v) => Some(self.resolve_length(v)?),
                None => None,
            };
            let (mut data_end, exact_length) = match length.and_then(|len| start.checked_add(len)) {
                Some(end) if end <= bytes.len() && stream_ends_at(bytes, end) => (end, true),
                _ => {
                    let end = memchr::memmem::find(&bytes[start..], b"endstream")
                        .map(|i| start + i)
                        .ok_or("pdf stream missing endstream")?;
                    (end, false)
                }
            };
            // Only trim the EOL immediately before `endstream` when falling
            // back to scanning; an exact `/Length` match defines the exact
            // byte payload (ISO 32000-1 §7.3.8.1), which may legitimately end
            // in 0x0A or 0x0D (e.g., zlib Adler-32 checksum bytes).
            if !exact_length {
                if data_end > start && bytes[data_end - 1] == b'\n' {
                    data_end -= 1;
                }
                if data_end > start && bytes[data_end - 1] == b'\r' {
                    data_end -= 1;
                }
            }
            PdfObject::Stream {
                dict: body,
                data: Rc::new(bytes[start..data_end].to_vec()),
            }
        } else {
            PdfObject::Plain(body)
        };
        Ok((num as u32, object))
    }

    fn resolve_length(&mut self, value: &Obj) -> Result<usize, String> {
        let resolved = self.resolve(value)?;
        resolved
            .integer()
            .and_then(|v| usize::try_from(v).ok())
            .ok_or_else(|| "malformed pdf stream length".into())
    }

    pub fn object(&mut self, num: u32) -> Result<Rc<PdfObject>, String> {
        if let Some(hit) = self.cache.get(&num) {
            return Ok(hit.clone());
        }
        if self.busy.contains(&num) {
            return Err("cyclic pdf object reference".into());
        }
        if self.busy.len() > 64 {
            return Err("pdf object nesting too deep".into());
        }
        let entry = self
            .entries
            .get(&num)
            .cloned()
            .ok_or(format!("pdf object {num} not found"))?;
        self.busy.push(num);
        let result = match entry {
            Entry::Offset(off) => self.parse_indirect(off).map(|(_, o)| Rc::new(o)),
            Entry::Compressed { stream, index } => self.object_in_stream(stream, index),
        };
        self.busy.pop();
        let rc = result?;
        self.cache.insert(num, rc.clone());
        Ok(rc)
    }

    fn object_in_stream(&mut self, stream: u32, index: u32) -> Result<Rc<PdfObject>, String> {
        let payload = self.decoded_stream(stream)?;
        let (dict, data) = (&payload.0, &payload.1);
        let cached = self
            .object_streams
            .get(&stream)
            .map(|(first, offsets)| (*first, offsets.get(index as usize).copied().flatten()));
        let pos = match cached {
            Some((first, Some(off))) => first
                .checked_add(off)
                .filter(|&pos| pos <= data.len())
                .ok_or("pdf object stream member out of range")?,
            Some((_, None)) => return Err("pdf object stream index out of range".into()),
            None => {
                let count = dict
                    .get("N")
                    .and_then(Obj::integer)
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or("pdf object stream missing /N")?;
                if count as u64 > MAX_XREF_ENTRIES {
                    return Err("pdf object stream entry budget exceeded".into());
                }
                let first = dict
                    .get("First")
                    .and_then(Obj::integer)
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or("pdf object stream missing /First")?;
                let mut parser = Parser::new(data);
                let mut offsets = vec![None; count];
                for member in 0..count {
                    parser.skip_ws();
                    let num = parser.number()?;
                    parser.skip_ws();
                    let off = parser.number()?;
                    if num.is_finite()
                        && num.fract() == 0.
                        && num >= 0.
                        && off.is_finite()
                        && off.fract() == 0.
                        && off >= 0.
                        && off <= usize::MAX as f64
                    {
                        offsets[member] = Some(off as usize);
                    }
                }
                let off = offsets
                    .get(index as usize)
                    .copied()
                    .flatten()
                    .ok_or("pdf object stream index out of range")?;
                self.object_streams.insert(stream, (first, offsets));
                first
                    .checked_add(off)
                    .filter(|&pos| pos <= data.len())
                    .ok_or("pdf object stream member out of range")?
            }
        };
        let mut parser = Parser::new(data);
        parser.p = pos;
        let object = parser.parse_object()?;
        Ok(Rc::new(PdfObject::Plain(object)))
    }

    /// Fetch a stream object with its payload decoded (cached per object).
    pub fn decoded_stream(&mut self, num: u32) -> Result<DecodedStream, String> {
        if let Some(hit) = self.decoded.get(&num) {
            return Ok(hit.clone());
        }
        let object = self.object(num)?;
        let (dict, data) = match &*object {
            PdfObject::Stream { dict, data } => (dict.clone(), Rc::clone(data)),
            _ => return Err(format!("pdf object {num} is not a stream")),
        };
        let bytes = self.decode_stream_bytes(&dict, &data)?;
        let entry = Rc::new((dict, Rc::new(bytes)));
        self.decoded.insert(num, entry.clone());
        Ok(entry)
    }

    /// Decode a PDF stream payload using its dictionary, dereferencing indirect
    /// `/Filter` and `/DecodeParms` entries and undoing PNG predictors 10..=15.
    pub fn decode_stream_bytes(&mut self, dict: &Obj, raw: &[u8]) -> Result<Vec<u8>, String> {
        let filter = match dict.get("Filter").cloned() {
            None => return Ok(raw.to_vec()),
            Some(raw_filter) => match self.resolve(&raw_filter)? {
                Obj::Null => return Ok(raw.to_vec()),
                Obj::Name(n) => vec![n],
                Obj::Array(items) => {
                    let mut names = Vec::with_capacity(items.len());
                    for item in &items {
                        match self.resolve(item)? {
                            Obj::Name(n) => names.push(n),
                            _ => return Err("malformed pdf stream filter".into()),
                        }
                    }
                    if names.is_empty() {
                        return Ok(raw.to_vec());
                    }
                    names
                }
                _ => return Err("malformed pdf stream filter".into()),
            },
        };
        if filter.len() != 1 || filter[0] != "FlateDecode" {
            return Err(format!("unsupported stream filter: {}", filter.join(" ")));
        }
        let mut data = inflate_zlib_bounded(raw, MAX_STREAM_BYTES)?;
        if let Some(raw_parms) = dict.get("DecodeParms").or_else(|| dict.get("DP")).cloned() {
            let resolved = self.resolve(&raw_parms)?;
            let parms = match resolved {
                Obj::Null => Obj::Null,
                Obj::Array(items) => match items.first() {
                    Some(first) => self.resolve(first)?,
                    None => Obj::Null,
                },
                other => other,
            };
            match parms {
                Obj::Null => {}
                Obj::Dict(_) => {
                    let resolve_int =
                        |file: &mut Self, key: &str, default: i64| -> Result<i64, String> {
                            match parms.get(key).cloned() {
                                None => Ok(default),
                                Some(value) => match file.resolve(&value)? {
                                    Obj::Null => Ok(default),
                                    other => other
                                        .integer()
                                        .ok_or_else(|| "malformed pdf decode parms".to_string()),
                                },
                            }
                        };
                    let predictor = resolve_int(self, "Predictor", 1)?;
                    let columns = resolve_int(self, "Columns", 1)?;
                    let colors = resolve_int(self, "Colors", 1)?;
                    let bpc = resolve_int(self, "BitsPerComponent", 8)?;
                    if columns <= 0 || colors <= 0 || !matches!(bpc, 1 | 2 | 4 | 8 | 16) {
                        return Err("malformed pdf decode parms".into());
                    }
                    match predictor {
                        1 => {}
                        10..=15 => {
                            data = png_unpredict(
                                &data,
                                colors as usize,
                                bpc as usize,
                                columns as usize,
                            )?;
                        }
                        _ => return Err("unsupported pdf stream predictor".into()),
                    }
                }
                _ => return Err("malformed pdf decode parms".into()),
            }
        }
        Ok(data)
    }

    /// Follow indirect-reference hops (bounded); stream targets resolve to their dict.
    pub fn resolve(&mut self, obj: &Obj) -> Result<Obj, String> {
        let mut current = obj.clone();
        let mut seen = Vec::new();
        for _ in 0..16 {
            let Obj::Ref(n, _) = current else {
                return Ok(current);
            };
            if seen.contains(&n) {
                return Err("cyclic pdf object reference".into());
            }
            seen.push(n);
            let rc = self.object(n)?;
            match &*rc {
                PdfObject::Plain(o) => current = o.clone(),
                PdfObject::Stream { dict, .. } => return Ok(dict.clone()),
            }
        }
        Err("pdf indirect reference chain too deep".into())
    }

    fn collect_content_streams(
        &mut self,
        obj: &Obj,
        out: &mut Vec<u32>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 8 {
            return Err("pdf page contents nesting too deep".into());
        }
        match obj {
            Obj::Null => Ok(()),
            Obj::Ref(n, _) => {
                let rc = self.object(*n)?;
                match &*rc {
                    PdfObject::Stream { .. } => {
                        if out.len() >= 4096 {
                            return Err("pdf page contents budget exceeded".into());
                        }
                        out.push(*n);
                        Ok(())
                    }
                    PdfObject::Plain(Obj::Null) => Ok(()),
                    PdfObject::Plain(Obj::Array(items)) => {
                        let items = items.clone();
                        for item in &items {
                            self.collect_content_streams(item, out, depth + 1)?;
                        }
                        Ok(())
                    }
                    PdfObject::Plain(Obj::Ref(next, g)) => {
                        self.collect_content_streams(&Obj::Ref(*next, *g), out, depth + 1)
                    }
                    PdfObject::Plain(_) => Err(format!("pdf object {n} is not a stream")),
                }
            }
            Obj::Array(items) => {
                for item in items {
                    self.collect_content_streams(item, out, depth + 1)?;
                }
                Ok(())
            }
            _ => Err("malformed pdf page contents".into()),
        }
    }

    fn collect_pages(
        &mut self,
        node: &Obj,
        mut geometry: PageGeometry,
        resources: Option<Obj>,
        out: &mut Vec<PageSpec>,
        depth: usize,
        seen: &mut HashSet<u32>,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("pdf page tree too deep".into());
        }
        let node = self.resolve(node)?;
        if !matches!(node, Obj::Dict(_)) {
            return Err("pdf page tree node must be a dictionary".into());
        }
        if let Some(value) = node.get("MediaBox") {
            geometry.media = Some(parse_page_box(&self.resolve(value)?)?);
        }
        if let Some(value) = node.get("CropBox") {
            geometry.crop = Some(parse_page_box(&self.resolve(value)?)?);
        }
        if let Some(value) = node.get("Rotate") {
            geometry.rotation = self
                .resolve(value)?
                .integer()
                .filter(|angle| angle % 90 == 0)
                .ok_or("invalid pdf page rotation")?;
        }
        let resources = match node.get("Resources").cloned() {
            Some(value) => Some(self.resolve(&value)?),
            None => resources,
        };
        if let Some(kids_obj) = node.get("Kids").cloned() {
            let resolved_kids = self.resolve(&kids_obj)?;
            let Obj::Array(kids) = resolved_kids else {
                return Err("malformed pdf page kids".into());
            };
            for kid in &kids {
                if let Some((num, _)) = kid.reference()
                    && !seen.insert(num)
                {
                    return Err("cyclic pdf page tree".into());
                }
                self.collect_pages(kid, geometry, resources.clone(), out, depth + 1, seen)?;
            }
            return Ok(());
        }
        let unit = match node.get("UserUnit") {
            Some(value) => self
                .resolve(value)?
                .number()
                .filter(|unit| unit.is_finite() && *unit > 0. && *unit <= 75_000.)
                .ok_or("invalid pdf user unit")?,
            None => 1.,
        };
        let mut contents = Vec::new();
        if let Some(contents_obj) = node.get("Contents").cloned() {
            self.collect_content_streams(&contents_obj, &mut contents, 0)?;
        }
        let annots = match node.get("Annots").cloned() {
            Some(value) => match self.resolve(&value)? {
                Obj::Array(items) => items,
                _ => Vec::new(),
            },
            None => Vec::new(),
        };
        out.push(PageSpec {
            geometry,
            unit,
            contents,
            resources: resources.unwrap_or(Obj::Null),
            annots,
        });
        Ok(())
    }
}

fn stream_ends_at(bytes: &[u8], pos: usize) -> bool {
    let mut p = pos;
    while matches!(bytes.get(p), Some(b'\r' | b'\n' | b' ' | b'\t' | &0)) {
        p += 1;
    }
    bytes[p..].starts_with(b"endstream")
}

fn parse_page_box(obj: &Obj) -> Result<[f64; 4], String> {
    let values = obj
        .array()
        .and_then(|a| {
            a.iter()
                .map(Obj::number)
                .collect::<Option<Vec<f64>>>()
                .filter(|v| v.len() == 4)
        })
        .ok_or("invalid pdf page box")?;
    if values
        .iter()
        .any(|v| !v.is_finite() || v.abs() > SCENE_LIMIT)
    {
        return Err("invalid pdf page box".into());
    }
    let (x0, x1) = if values[0] <= values[2] {
        (values[0], values[2])
    } else {
        (values[2], values[0])
    };
    let (y0, y1) = if values[1] <= values[3] {
        (values[1], values[3])
    } else {
        (values[3], values[1])
    };
    if x1 <= x0 || y1 <= y0 {
        return Err("invalid pdf page box".into());
    }
    Ok([x0, y0, x1, y1])
}

fn read_field(row: &[u8], start: usize, len: usize) -> u64 {
    let mut v = 0u64;
    for i in 0..len {
        v = (v << 8) | row[start + i] as u64;
    }
    v
}

#[cfg(test)]
fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let (a, b, c) = (i16::from(a), i16::from(b), i16::from(c));
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

/// Undo PNG row predictors (PDF 1.5+ /Predictor 10..=15).
fn png_unpredict(
    data: &[u8],
    colors: usize,
    bpc: usize,
    columns: usize,
) -> Result<Vec<u8>, String> {
    let bpp = colors
        .checked_mul(bpc)
        .ok_or("malformed predicted pdf stream")?
        .div_ceil(8);
    let width = columns
        .checked_mul(colors)
        .and_then(|n| n.checked_mul(bpc))
        .ok_or("malformed predicted pdf stream")?
        .div_ceil(8);
    let row_len = width
        .checked_add(1)
        .ok_or("malformed predicted pdf stream")?;
    if bpp == 0 || width == 0 || data.is_empty() || !data.len().is_multiple_of(row_len) {
        return Err("malformed predicted pdf stream".into());
    }
    let out_len = data.len() - data.len() / row_len;
    if out_len > MAX_STREAM_BYTES {
        return Err("pdf stream budget exceeded".into());
    }
    let mut out = Vec::new();
    out.try_reserve_exact(out_len)
        .map_err(|_| "pdf stream budget exceeded".to_string())?;
    out.resize(out_len, 0);
    if !futureox_design_runtime::native_accel::png_unfilter_rows(data, width, bpp, &mut out) {
        return Err("malformed pdf predictor".into());
    }
    Ok(out)
}

impl Parser<'_> {
    /// Read one content-stream token, including operators as keywords.
    pub fn next_token(&mut self) -> Result<Option<Obj>, String> {
        self.skip_ws();
        if self.eof() {
            return Ok(None);
        }
        self.parse_object().map(Some)
    }

    pub fn skip_inline_image(&mut self) -> Result<(), String> {
        let mut i = self.p;
        loop {
            if i + 2 > self.b.len() {
                return Err("unterminated pdf inline image".into());
            }
            if &self.b[i..i + 2] == b"EI"
                && self.b.get(i + 2).is_none_or(|&c| is_ws(c) || is_delim(c))
            {
                self.p = i + 2;
                return Ok(());
            }
            i += 1;
        }
    }
}

impl PdfFile<'_> {
    pub fn version(&self) -> &str {
        &self.version
    }

    /// Walk the catalog only after validating the trailer and bounded xref chain.
    pub fn pages(&mut self) -> Result<Vec<PageSpec>, String> {
        let Some(root) = self.root else {
            return Err("pdf trailer missing /Root".into());
        };
        let catalog = self.resolve(&Obj::Ref(root.0, root.1))?;
        let Some(pages_node) = catalog.get("Pages").cloned() else {
            return Err("pdf catalog missing /Pages".into());
        };
        let mut specs = Vec::new();
        self.collect_pages(
            &pages_node,
            PageGeometry::default(),
            None,
            &mut specs,
            0,
            &mut HashSet::new(),
        )?;
        if specs.is_empty() {
            return Err("pdf has no pages".into());
        }
        Ok(specs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_single_stream_pdf(stream_dict: &str, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");
        let mut offsets = vec![0usize];
        let mut push_obj = |body: &[u8]| {
            offsets.push(out.len());
            let id = offsets.len() - 1;
            out.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        };
        push_obj(b"<< /Type /Catalog /Pages 2 0 R >>");
        push_obj(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
        push_obj(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>");
        let mut stream = Vec::new();
        stream.extend_from_slice(
            format!("<< /Length {} {stream_dict} >>\nstream\n", payload.len()).as_bytes(),
        );
        stream.extend_from_slice(payload);
        stream.extend_from_slice(b"\nendstream");
        push_obj(&stream);
        let xref = out.len();
        out.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for off in &offsets[1..] {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );
        out
    }

    #[test]
    fn exact_length_flate_stream_ending_in_lf_or_cr_is_not_truncated() {
        for target_tail in [b'\n', b'\r'] {
            // Adding '!' (0x21, odd -> coprime to 256) steps Adler-32's final byte through all 256 values.
            let mut found = None;
            let mut text = String::from("0 0 10 10 re f % ");
            for _ in 0..512 {
                let compressed = miniz_oxide::deflate::compress_to_vec_zlib(text.as_bytes(), 6);
                if compressed.last() == Some(&target_tail) {
                    found = Some((text.clone(), compressed));
                    break;
                }
                text.push('!');
            }
            let (expected, compressed) = found.expect("zlib stream ending in target byte");
            let pdf = build_single_stream_pdf("/Filter /FlateDecode", &compressed);
            let mut file = PdfFile::new(&pdf).unwrap();
            let decoded = file.decoded_stream(4).unwrap();
            assert_eq!(decoded.1.as_slice(), expected.as_bytes());
        }
    }

    #[test]
    fn deeply_nested_arrays_fail_closed_without_stack_overflow() {
        let mut nested = vec![b'['; 10_000];
        nested.extend(std::iter::repeat_n(b']', 10_000));
        let mut parser = Parser::new(&nested);
        let err = parser.next_token().unwrap_err();
        assert!(err.contains("nesting too deep"), "{err}");
    }

    #[test]
    fn overflowed_stream_length_and_object_stream_offsets_fail_closed() {
        // An object stream with huge First + offset must fail cleanly without panicking.
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.5\n");
        let mut offsets = vec![0usize];
        let mut push_obj = |body: &[u8]| {
            offsets.push(out.len());
            let id = offsets.len() - 1;
            out.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        };
        push_obj(b"<< /Type /Catalog /Pages 2 0 R >>");
        push_obj(b"<< /Type /Pages /Kids [] /Count 0 >>");
        let objstm =
            b"<< /Type /ObjStm /N 1 /First 9007199254740990 /Length 4 >>\nstream\n4 99\nendstream";
        push_obj(objstm);
        let xref = out.len();
        out.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for off in &offsets[1..] {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );
        let mut file = PdfFile::new(&out).unwrap();
        assert!(file.object_in_stream(3, 0).is_err());
    }

    #[test]
    fn repeated_object_stream_lookups_match_each_member_and_cache_offsets() {
        let n = 4usize;
        let mut bodies = Vec::new();
        let mut header = String::new();
        let mut off = 0usize;
        for i in 0..n {
            header.push_str(&format!("{} {} ", 3 + i, off));
            let body = format!("<< /V {} >>", i);
            off += body.len();
            bodies.push(body);
        }
        let first = header.len();
        let mut payload = header.into_bytes();
        for body in &bodies {
            payload.extend_from_slice(body.as_bytes());
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.5\n");
        let off1 = out.len();
        out.extend_from_slice(
            format!(
                "1 0 obj\n<< /Type /ObjStm /N {} /First {} /Length {} >>\nstream\n",
                n,
                first,
                payload.len()
            )
            .as_bytes(),
        );
        out.extend_from_slice(&payload);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        let off2 = out.len();
        let size = n + 3;
        let mut xref = Vec::new();
        let mut push = |kind: u8, f1: u32, f2: u16| {
            xref.push(kind);
            xref.extend_from_slice(&f1.to_be_bytes());
            xref.extend_from_slice(&f2.to_be_bytes());
        };
        push(0, 0, 0);
        push(1, off1 as u32, 0);
        push(1, off2 as u32, 0);
        for i in 0..n {
            push(2, 1, i as u16);
        }
        out.extend_from_slice(
            format!(
                "2 0 obj\n<< /Type /XRef /Size {} /W [1 4 2] /Root 3 0 R /Length {} >>\nstream\n",
                size,
                xref.len()
            )
            .as_bytes(),
        );
        out.extend_from_slice(&xref);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        out.extend_from_slice(format!("startxref\n{}\n%%EOF\n", off2).as_bytes());
        let mut file = PdfFile::new(&out).unwrap();
        for i in 0..n {
            let object = file.object(3 + i as u32).unwrap();
            let PdfObject::Plain(Obj::Dict(pairs)) = &*object else {
                panic!("expected plain object {i}");
            };
            let value = pairs
                .iter()
                .rev()
                .find(|(key, _)| key == "V")
                .and_then(|(_, value)| value.number());
            assert_eq!(value, Some(i as f64));
        }
        assert!(file.object_in_stream(1, n as u32).is_err());
        assert!(file.object_in_stream(1, n as u32).is_err());
    }

    fn png_predict_rows(raw: &[u8], width: usize, bpp: usize, row_filters: &[u8]) -> Vec<u8> {
        let rows = raw.len() / width;
        let mut out = Vec::with_capacity(raw.len() + rows);
        for r in 0..rows {
            let filter = row_filters[r % row_filters.len()];
            out.push(filter);
            let cur = &raw[r * width..(r + 1) * width];
            let prev = if r > 0 {
                Some(&raw[(r - 1) * width..r * width])
            } else {
                None
            };
            for i in 0..width {
                let left = if i >= bpp { cur[i - bpp] } else { 0 };
                let up = prev.map_or(0, |p| p[i]);
                let ul = prev.map_or(0, |p| if i >= bpp { p[i - bpp] } else { 0 });
                let enc = match filter {
                    0 => cur[i],
                    1 => cur[i].wrapping_sub(left),
                    2 => cur[i].wrapping_sub(up),
                    3 => cur[i].wrapping_sub(((u16::from(left) + u16::from(up)) / 2) as u8),
                    4 => cur[i].wrapping_sub(paeth(left, up, ul)),
                    _ => unreachable!(),
                };
                out.push(enc);
            }
        }
        out
    }

    fn build_objects_pdf(version: &str, objects: &[Vec<u8>]) -> Vec<u8> {
        let mut out = format!("%PDF-{version}\n").into_bytes();
        let mut offsets = vec![0usize];
        for (i, body) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
        let xref = out.len();
        out.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for off in &offsets[1..] {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );
        out
    }

    #[test]
    fn png_predictors_10_through_15_roundtrip_all_row_filters() {
        // 4 rows x 6 bytes (Columns=2, Colors=3, BPC=8 -> width=6, bpp=3).
        let raw: Vec<u8> = (0u8..24)
            .map(|i| i.wrapping_mul(17).wrapping_add(5))
            .collect();
        let cases: &[(i64, &[u8])] = &[
            (10, &[0]),
            (11, &[1]),
            (12, &[2]),
            (13, &[3]),
            (14, &[4]),
            (15, &[0, 1, 3, 4]),
        ];
        for &(predictor, filters) in cases {
            let encoded = png_predict_rows(&raw, 6, 3, filters);
            let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&encoded, 6);
            let pdf = build_single_stream_pdf(
                &format!(
                    "/Filter /FlateDecode /DecodeParms << /Predictor {predictor} /Columns 2 /Colors 3 /BitsPerComponent 8 >>"
                ),
                &compressed,
            );
            let mut file = PdfFile::new(&pdf).unwrap();
            let decoded = file.decoded_stream(4).unwrap();
            assert_eq!(
                decoded.1.as_slice(),
                raw.as_slice(),
                "predictor {predictor}"
            );
        }
        // Unsupported predictor still fails closed.
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&raw, 6);
        let bad = build_single_stream_pdf(
            "/Filter /FlateDecode /DecodeParms << /Predictor 99 /Columns 2 /Colors 3 >>",
            &compressed,
        );
        let mut file = PdfFile::new(&bad).unwrap();
        assert!(
            file.decoded_stream(4)
                .unwrap_err()
                .contains("unsupported pdf stream predictor")
        );
    }

    #[test]
    fn indirect_filter_decodeparms_contents_and_kids_resolve_cleanly() {
        let raw = b"0 0 10 10 re f  "; // 16 bytes -> 4 rows of 4 columns
        let predicted = png_predict_rows(raw, 4, 1, &[0, 1, 2, 4]);
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&predicted, 6);
        let mut stream_obj = format!(
            "<< /Length {} /Filter 7 0 R /DecodeParms 8 0 R >>\nstream\n",
            compressed.len()
        )
        .into_bytes();
        stream_obj.extend_from_slice(&compressed);
        stream_obj.extend_from_slice(b"\nendstream");

        let pdf = build_objects_pdf(
            "1.5",
            &[
                b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(), // 1
                b"<< /Type /Pages /Kids 4 0 R /Count 1 >>".to_vec(), // 2 (indirect /Kids)
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>".to_vec(), // 3 (indirect /Contents array)
                b"[3 0 R]".to_vec(),                        // 4 (/Kids array)
                b"[6 0 R]".to_vec(),                        // 5 (/Contents array)
                stream_obj, // 6 (stream with indirect /Filter & /DecodeParms)
                b"/FlateDecode".to_vec(), // 7 (/Filter)
                b"<< /Predictor 15 /Columns 4 >>".to_vec(), // 8 (/DecodeParms)
            ],
        );
        let mut file = PdfFile::new(&pdf).unwrap();
        let pages = file.pages().unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].contents, vec![6]);
        let decoded = file.decoded_stream(6).unwrap();
        assert_eq!(decoded.1.as_slice(), raw.as_slice());
    }

    #[test]
    fn pdf_flate_decoder_matches_miniz_oracle_for_payloads_limits_and_errors() {
        let oracle = |raw: &[u8], limit: usize| {
            miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, limit)
                .map_err(|_| "pdf flate stream decompression failed".to_string())
        };
        for len in [0usize, 1, 7, 255, 4096, 70_000, 300_000] {
            let payload: Vec<u8> = (0..len)
                .map(|i| ((i * 37 + i / 251) & 0xff) as u8)
                .collect();
            let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&payload, 6);
            let expected = oracle(&compressed, MAX_STREAM_BYTES).unwrap();
            assert_eq!(expected, payload);
            assert_eq!(
                inflate_zlib_bounded(&compressed, MAX_STREAM_BYTES).unwrap(),
                expected,
                "len={len}"
            );
            // Truncated, corrupted-checksum, and trailing-garbage streams must
            // agree with the oracle on both acceptance and exact bytes.
            let mut cases = vec![
                compressed[..compressed.len().saturating_sub(1).max(1)].to_vec(),
                compressed.clone(),
                compressed.clone(),
            ];
            if compressed.len() > 5 {
                let last = compressed.len() - 1;
                let mut bad_checksum = compressed.clone();
                bad_checksum[last] ^= 1;
                cases.push(bad_checksum);
            }
            cases[2].push(0x5a);
            for (index, case) in cases.iter().enumerate() {
                assert_eq!(
                    inflate_zlib_bounded(case, MAX_STREAM_BYTES),
                    oracle(case, MAX_STREAM_BYTES),
                    "len={len} case={index}"
                );
            }
        }
        assert_eq!(
            inflate_zlib_bounded(b"not a zlib stream", MAX_STREAM_BYTES).unwrap_err(),
            "pdf flate stream decompression failed"
        );
        // The stream limit remains a hard ceiling, with the exact boundary accepted.
        let payload = vec![0u8; 80_000];
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&payload, 6);
        assert_eq!(inflate_zlib_bounded(&compressed, 80_000).unwrap(), payload);
        assert_eq!(
            inflate_zlib_bounded(&compressed, 79_999).unwrap_err(),
            "pdf flate stream decompression failed"
        );
        assert_eq!(
            oracle(&compressed, 79_999).unwrap_err(),
            "pdf flate stream decompression failed"
        );
    }

    #[test]
    fn nonzero_pdf_header_offset_within_1024_bytes_loads_xref_and_streams() {
        let base = build_single_stream_pdf("", b"0 0 10 10 re f");
        for preamble_len in [11usize, 512] {
            let mut prefixed = vec![b' '; preamble_len];
            prefixed.extend_from_slice(&base);
            assert!(is_pdf_file(&prefixed));
            let mut file = PdfFile::new(&prefixed).unwrap();
            let pages = file.pages().unwrap();
            assert_eq!(pages.len(), 1);
            assert_eq!(
                file.decoded_stream(4).unwrap().1.as_slice(),
                b"0 0 10 10 re f"
            );
        }
        // Header beyond 1024 bytes fails closed.
        let mut too_far = vec![b' '; 1025];
        too_far.extend_from_slice(&base);
        assert!(!is_pdf_file(&too_far));
        assert!(PdfFile::new(&too_far).is_err());
    }

    #[test]
    fn page_annots_direct_and_indirect_arrays_resolve_into_page_spec() {
        let objects = vec![
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots 4 0 R >>".to_vec(),
            b"[5 0 R]".to_vec(),
            b"<< /Type /Annot /Subtype /Highlight /Rect [10 10 40 20] /C [1 1 0] >>".to_vec(),
        ];
        let pdf = build_objects_pdf("1.4", &objects);
        let mut file = PdfFile::new(&pdf).unwrap();
        let pages = file.pages().unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].annots.len(), 1);
        let annot = file.resolve(&pages[0].annots[0]).unwrap();
        assert_eq!(annot.get("Subtype").and_then(Obj::name), Some("Highlight"));
    }

    #[test]
    fn issue_6626_parse_page_box_normalizes_reversed_diagonals_and_rejects_degenerate() {
        for media in [
            "[200 100 0 0]",
            "[200 0 0 100]",
            "[0 100 200 0]",
            "[0 0 200 100]",
        ] {
            let page_obj =
                format!("<< /Type /Page /Parent 2 0 R /MediaBox {media} /CropBox [180 90 10 5] >>");
            let objects = vec![
                b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
                b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
                page_obj.into_bytes(),
            ];
            let pdf = build_objects_pdf("1.4", &objects);
            let mut file = PdfFile::new(&pdf).unwrap();
            let pages = file.pages().unwrap();
            assert_eq!(pages.len(), 1);
            assert_eq!(pages[0].geometry.media, Some([0., 0., 200., 100.]));
            assert_eq!(pages[0].geometry.crop, Some([10., 5., 180., 90.]));
        }
        for bad in ["[100 0 100 50]", "[0 50 100 50]", "[0 0 0 0]"] {
            let page_obj = format!("<< /Type /Page /Parent 2 0 R /MediaBox {bad} >>");
            let objects = vec![
                b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
                b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
                page_obj.into_bytes(),
            ];
            let pdf = build_objects_pdf("1.4", &objects);
            let mut file = PdfFile::new(&pdf).unwrap();
            assert_eq!(file.pages().err().as_deref(), Some("invalid pdf page box"));
        }
    }
}
