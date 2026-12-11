//! PDF lexer, cross-reference tables, object streams and page tree.
//! All stream decoding uses a fixed size ceiling shared with image import.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

pub const MAX_STREAM_BYTES: usize = 64 * 1024 * 1024;
pub const SCENE_LIMIT: f64 = 1e7;
const MAX_XREF_ENTRIES: u64 = 1 << 20;

fn header_offset(bytes: &[u8]) -> Option<usize> {
    let scan = &bytes[..bytes.len().min(1024)];
    scan.windows(5).position(|w| w == b"%PDF-")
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
    fn keyword(&mut self) -> String {
        let start = self.p;
        while let Some(c) = self.byte()
            && !is_ws(c)
            && !is_delim(c)
        {
            self.p += 1;
        }
        String::from_utf8_lossy(&self.b[start..self.p]).into_owned()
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
                    items.push(self.parse_value()?);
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
                    let value = self.parse_value()?;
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
            Some(_) => match self.keyword().as_str() {
                "true" => Ok(Obj::Bool(true)),
                "false" => Ok(Obj::Bool(false)),
                "null" => Ok(Obj::Null),
                "" => Err("malformed pdf token".into()),
                other => Ok(Obj::Keyword(other.into())),
            },
        }
    }
    /// Dictionary/array value: a direct object, or `num gen R` indirect ref.
    fn parse_value(&mut self) -> Result<Obj, String> {
        let first = self.parse_object()?;
        if let Obj::Num(n) = first
            && (0.0..=u32::MAX as f64).contains(&n)
            && n.fract() == 0.
        {
            let save = self.p;
            if let Ok(Obj::Num(g)) = self.parse_object()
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
}

pub struct PdfFile<'a> {
    bytes: &'a [u8],
    entries: BTreeMap<u32, Entry>,
    root: Option<(u32, u32)>,
    cache: HashMap<u32, Rc<PdfObject>>,
    decoded: HashMap<u32, DecodedStream>,
    busy: Vec<u32>,
    version: String,
}

impl<'a> PdfFile<'a> {
    pub fn new(bytes: &'a [u8]) -> Result<PdfFile<'a>, String> {
        let offset = header_offset(bytes).ok_or("missing pdf header")?;
        let mut end = offset + 5;
        while end < bytes.len()
            && end < offset + 13
            && (bytes[end].is_ascii_digit() || bytes[end] == b'.')
        {
            end += 1;
        }
        let version = std::str::from_utf8(&bytes[offset + 5..end]).unwrap_or("1.4");
        let version = if version.contains('.') {
            version.to_string()
        } else {
            "1.4".into()
        };
        let marker = bytes
            .windows(9)
            .rposition(|w| w == b"startxref")
            .ok_or("pdf missing startxref")?;
        let mut parser = Parser::new(bytes);
        parser.p = marker + 9;
        parser.skip_ws();
        let start = parser.number()? as u64;

        let mut file = PdfFile {
            bytes,
            entries: BTreeMap::new(),
            root: None,
            cache: HashMap::new(),
            decoded: HashMap::new(),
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
            trailer = file.load_xref(p.max(0) as u64)?;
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
        if offset as usize >= self.bytes.len() {
            return Err("pdf xref offset out of range".into());
        }
        let bytes = self.bytes;
        let mut parser = Parser::new(bytes);
        parser.p = offset as usize;
        parser.skip_ws();
        match parser.byte() {
            Some(b'x') => {
                if parser.keyword() != "xref" {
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
                    if parser.keyword() != "trailer" {
                        return Err("malformed pdf xref table".into());
                    }
                    let trailer = parser.parse_object()?;
                    // Hybrid-reference files keep extra entries in a stream.
                    if let Some(x) = trailer.get("XRefStm").and_then(Obj::integer) {
                        let _ = self.xref_stream(x.max(0) as u64)?;
                    }
                    return Ok(trailer);
                }
                Some(c) if c.is_ascii_digit() || c == b'+' || c == b'-' => {
                    let first = parser.number()?;
                    parser.skip_ws();
                    let count = parser.number()?;
                    if first < 0. || count < 0. {
                        return Err("malformed pdf xref subsection".into());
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
                                let key = first as u64 + i;
                                if off >= 0. && key <= u32::MAX as u64 {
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
        let row: usize = widths.iter().sum();
        if widths.len() != 3 || widths.iter().any(|w| *w > 8) || row == 0 {
            return Err("malformed pdf xref stream widths".into());
        }
        let decoded = decode_stream(&dict, &data).map_err(|e| {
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
                if pos + row > decoded.len() {
                    return Err("truncated pdf xref stream".into());
                }
                seen += 1;
                if seen > MAX_XREF_ENTRIES {
                    return Err("pdf xref entry budget exceeded".into());
                }
                let entry = &decoded[pos..pos + row];
                let kind = if widths[0] > 0 {
                    read_field(entry, 0, widths[0])
                } else {
                    1
                };
                let field1 = read_field(entry, widths[0], widths[1]);
                let field2 = read_field(entry, widths[0] + widths[1], widths[2]);
                let key = first + i;
                if key <= u32::MAX as u64 {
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
                pos += row;
            }
        }
        Ok(dict)
    }

    /// Read `num gen obj` at a byte offset; stream payloads are kept raw.
    fn parse_indirect(&mut self, offset: u64) -> Result<(u32, PdfObject), String> {
        let bytes = self.bytes;
        if offset as usize >= bytes.len() {
            return Err("pdf object offset out of range".into());
        }
        let mut parser = Parser::new(bytes);
        parser.p = offset as usize;
        parser.skip_ws();
        let num = parser.number()?;
        parser.skip_ws();
        let generation = parser.number()?;
        if !(0.0..=u32::MAX as f64).contains(&num) || num.fract() != 0. {
            return Err("malformed pdf object number".into());
        }
        let _ = generation;
        parser.skip_ws();
        if parser.keyword() != "obj" {
            return Err("malformed pdf object header".into());
        }
        parser.skip_ws();
        let body = parser.parse_object()?;
        parser.skip_ws();
        let object = if parser.byte() == Some(b's') && parser.keyword() == "stream" {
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
            let end = match length {
                Some(len) if start + len <= bytes.len() && stream_ends_at(bytes, start + len) => {
                    start + len
                }
                _ => bytes[start..]
                    .windows(9)
                    .position(|w| w == b"endstream")
                    .map(|i| start + i)
                    .ok_or("pdf stream missing endstream")?,
            };
            let mut data_end = end;
            if data_end > start && bytes[data_end - 1] == b'\n' {
                data_end -= 1;
            }
            if data_end > start && bytes[data_end - 1] == b'\r' {
                data_end -= 1;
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
            .filter(|v| *v >= 0)
            .map(|v| v as usize)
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
        let count = dict
            .get("N")
            .and_then(Obj::integer)
            .filter(|v| *v >= 0)
            .ok_or("pdf object stream missing /N")? as usize;
        let first = dict
            .get("First")
            .and_then(Obj::integer)
            .filter(|v| *v >= 0)
            .ok_or("pdf object stream missing /First")? as usize;
        let mut parser = Parser::new(data);
        let mut found = None;
        for member in 0..count {
            let num = parser.number()?;
            parser.skip_ws();
            let off = parser.number()?;
            if member as u32 == index && num.fract() == 0. && num >= 0. {
                found = Some(off as usize);
            }
        }
        let off = found.ok_or("pdf object stream index out of range")?;
        if first + off > data.len() {
            return Err("pdf object stream member out of range".into());
        }
        parser.p = first + off;
        let object = parser.parse_object()?;
        Ok(Rc::new(PdfObject::Plain(object)))
    }

    /// Fetch a stream object with its payload decoded (cached per object).
    pub fn decoded_stream(&mut self, num: u32) -> Result<DecodedStream, String> {
        if let Some(hit) = self.decoded.get(&num) {
            return Ok(hit.clone());
        }
        let object = self.object(num)?;
        let PdfObject::Stream { dict, data } = &*object else {
            return Err(format!("pdf object {num} is not a stream"));
        };
        let bytes = decode_stream(dict, data)?;
        let entry = Rc::new((dict.clone(), Rc::new(bytes)));
        self.decoded.insert(num, entry.clone());
        Ok(entry)
    }

    /// Follow one indirect-reference hop; stream targets resolve to their dict.
    pub fn resolve(&mut self, obj: &Obj) -> Result<Obj, String> {
        match obj {
            Obj::Ref(n, _) => {
                let rc = self.object(*n)?;
                match &*rc {
                    PdfObject::Plain(o) => Ok(o.clone()),
                    PdfObject::Stream { dict, .. } => Ok(dict.clone()),
                }
            }
            _ => Ok(obj.clone()),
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
        if let Some(kids) = node.get("Kids").and_then(Obj::array) {
            for kid in kids {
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
        match node.get("Contents") {
            Some(Obj::Ref(n, _)) => contents.push(*n),
            Some(Obj::Array(items)) => {
                for item in items {
                    if let Some((n, _)) = item.reference() {
                        contents.push(n);
                    }
                }
            }
            _ => {}
        }
        out.push(PageSpec {
            geometry,
            unit,
            contents,
            resources: resources.unwrap_or(Obj::Null),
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
    if values.iter().any(|v| !v.is_finite())
        || values[2] <= values[0]
        || values[3] <= values[1]
        || values.iter().any(|v| v.abs() > SCENE_LIMIT)
    {
        return Err("invalid pdf page box".into());
    }
    Ok([values[0], values[1], values[2], values[3]])
}

fn read_field(row: &[u8], start: usize, len: usize) -> u64 {
    let mut v = 0u64;
    for i in 0..len {
        v = (v << 8) | row[start + i] as u64;
    }
    v
}

fn decode_stream(dict: &Obj, raw: &[u8]) -> Result<Vec<u8>, String> {
    let filter = match dict.get("Filter") {
        None => return Ok(raw.to_vec()),
        Some(Obj::Name(n)) => vec![n.clone()],
        Some(Obj::Array(items)) => items
            .iter()
            .filter_map(|o| o.name().map(str::to_string))
            .collect(),
        Some(_) => return Err("malformed pdf stream filter".into()),
    };
    if filter.len() != 1 || filter[0] != "FlateDecode" {
        return Err(format!("unsupported stream filter: {}", filter.join(" ")));
    }
    let mut data = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, MAX_STREAM_BYTES)
        .map_err(|_| "pdf flate stream decompression failed".to_string())?;
    if let Some(parms) = dict.get("DecodeParms").or_else(|| dict.get("DP")) {
        let parms = match parms {
            Obj::Array(a) => a.first().cloned().unwrap_or(Obj::Null),
            other => other.clone(),
        };
        let predictor = parms.get("Predictor").and_then(Obj::integer).unwrap_or(1);
        let columns = parms
            .get("Columns")
            .and_then(Obj::integer)
            .unwrap_or(1)
            .max(1) as usize;
        let colors = parms
            .get("Colors")
            .and_then(Obj::integer)
            .unwrap_or(1)
            .max(1) as usize;
        let bpc = parms
            .get("BitsPerComponent")
            .and_then(Obj::integer)
            .unwrap_or(8)
            .max(1) as usize;
        match predictor {
            1 => {}
            12 => data = png_unpredict(&data, colors, bpc, columns)?,
            _ => return Err("unsupported pdf stream predictor".into()),
        }
    }
    Ok(data)
}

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

/// Undo PNG row predictors (xref streams with /Predictor 12).
fn png_unpredict(
    data: &[u8],
    colors: usize,
    bpc: usize,
    columns: usize,
) -> Result<Vec<u8>, String> {
    let bpp = (colors * bpc).div_ceil(8);
    let row_len = 1 + columns * bpp;
    if bpp == 0 || data.is_empty() || !data.len().is_multiple_of(row_len) {
        return Err("malformed predicted pdf stream".into());
    }
    let width = columns * bpp;
    let mut out = Vec::with_capacity(data.len() - data.len() / row_len);
    for row in data.chunks_exact(row_len) {
        let filter = row[0];
        let src = &row[1..];
        let prev_start = out.len().checked_sub(width);
        for (i, &v) in src.iter().enumerate() {
            let left = if i >= bpp { out[out.len() - bpp] } else { 0 };
            let (up, upper_left) = match prev_start {
                Some(base) => (
                    out[base + i],
                    if i >= bpp { out[base + i - bpp] } else { 0 },
                ),
                None => (0, 0),
            };
            let byte = match filter {
                0 => v,
                1 => v.wrapping_add(left),
                2 => v.wrapping_add(up),
                3 => v.wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8),
                4 => v.wrapping_add(paeth(left, up, upper_left)),
                _ => return Err("malformed pdf predictor".into()),
            };
            out.push(byte);
        }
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
