//! Vector PDF import: parse a PDF file's cross-reference structure and page
//! content streams and rebuild editable paths, images and text inside a clipped
//! frame for each page. The parser is written in-tree.
//!
//! Supported scope (explicit degradations, never silent masquerades):
//! - standard Type1/TrueType fonts, Type0 CID fonts with `/ToUnicode` CMap or
//!   embedded TrueType/OpenType `/FontFile2`/`/FontFile3` reverse `cmap`
//!   become editable text (preserving embedded fonts when complete, otherwise
//!   substituting Inter with a warning);
//! - W/W* clip paths paired with axial/radial `sh` shadings (FunctionType 2/3)
//!   become editable gradient-filled paths; non-gradient clip paths become
//!   outline-masked clip groups;
//! - stroke caps (`J`), joins (`j`), miter limit (`M`), dash patterns (`d`)
//!   and ExtGState line/opacity attributes (`ca`/`CA`/`LW`/`LC`/`LJ`/`ML`/`D`);
//! - Form XObjects (`/Subtype /Form`) with `/Matrix`, `/BBox` and scoped
//!   `/Resources` execute recursively with cycle/depth guards;
//! - Image XObjects: validated `DCTDecode` JPEG, uncompressed or `FlateDecode`
//!   (including PNG predictors 10..=15) 8-bit RGB/Gray/CMYK, `/SMask` soft
//!   masks (with `/Matte` un-premultiplication), and `ca` opacity; unsupported
//!   filters or corrupt image payloads skip with an explicit warning.
//!
//! Budgets: 64 MB decompressed per stream, 2,000,000 path commands and
//! 40,000 nodes per document — past those the import errors out.
use crate::color::ColorSettings;
use crate::export::encode_rgba;
use crate::font::{FontResource, Fonts, TextStyle};
use crate::math::{Point, Transform};
use crate::scene::{
    Document, Edge, MAX_GRADIENT_STOPS, Network, Node, Page, Paint, Stop, Stroke, Vertex,
};
pub use futureox_design_formats::pdf::is_pdf_file;
use futureox_design_formats::pdf::{Obj, PageSpec, Parser, PdfFile, PdfObject, SCENE_LIMIT};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::rc::Rc;

const MAX_PATH_COMMANDS: usize = 2_000_000;
const MAX_NODES: u64 = 40_000;
const MAX_GSTATE_DEPTH: usize = 256;
const MAX_OPERANDS: usize = 65_536;
const MAX_FORM_DEPTH: usize = 16;
const MAX_PATTERN_DEPTH: usize = 4;
const MAX_PATTERN_TILES: usize = 2048;
const MAX_PAGE_ANNOTS: usize = 4096;
const MAX_CLIP_STACK: usize = 64;
const MAX_CMAP_ENTRIES: usize = 65_536;
const MAX_CMAP_TOKENS: usize = 500_000;
const MAX_EMBEDDED_FONT_BYTES: usize = 20 * 1024 * 1024;
const MAX_TOTAL_EMBEDDED_FONT_BYTES: usize = 22 * 1024 * 1024;
const MAX_EMBEDDED_FONTS: usize = 31;
const MAX_DCT_BYTES: usize = 9 * 1024 * 1024;
/// Scene networks admit 10,000 vertices / 20,000 edges; chunk with headroom.
const MAX_NETWORK_VERTICES: usize = 8000;

// ---------------------------------------------------------------------------
// content stream interpretation
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum BaseSpace {
    Gray,
    Rgb,
    Cmyk,
}

#[derive(Clone)]
struct TintSpace {
    components: usize,
    alternate: BaseSpace,
    tint_transform: Obj,
}

#[derive(Clone)]
enum Space {
    Gray,
    Rgb,
    Cmyk,
    Tint(Rc<TintSpace>),
    Pattern(Option<BaseSpace>),
    Unsupported,
}

#[derive(Clone)]
struct PatternPaint {
    name: String,
    uncolored_color: Option<[f64; 3]>,
}

#[derive(Clone)]
struct ClipPath {
    id: u64,
    subpaths: Rc<Vec<Subpath>>,
    ctm: Transform,
    evenodd: bool,
    rect: Option<[f64; 4]>,
}

impl ClipPath {
    fn new(
        id: u64,
        subpaths: Vec<Subpath>,
        ctm: Transform,
        evenodd: bool,
        flip: Transform,
    ) -> Self {
        let rect = clip_rect(&subpaths, ctm, flip);
        Self {
            id,
            subpaths: Rc::new(subpaths),
            ctm,
            evenodd,
            rect,
        }
    }
}

#[derive(Clone)]
struct GraphicsState {
    ctm: Transform,
    fill: [f64; 3],
    stroke: [f64; 3],
    fill_space: Space,
    stroke_space: Space,
    fill_pattern: Option<PatternPaint>,
    stroke_pattern: Option<PatternPaint>,
    line_width: f64,
    line_cap: u8,
    line_join: u8,
    miter_limit: f64,
    dash_array: Vec<f64>,
    dash_phase: f64,
    fill_alpha: f64,
    stroke_alpha: f64,
    blend_mode: &'static str,
    text: TextState,
    clips: Rc<Vec<ClipPath>>,
}

impl Default for GraphicsState {
    fn default() -> Self {
        // PDF initial color space is DeviceGray with black paint, ISO miter limit 10.
        Self {
            ctm: Transform::default(),
            fill: [0., 0., 0.],
            stroke: [0., 0., 0.],
            fill_space: Space::Gray,
            stroke_space: Space::Gray,
            fill_pattern: None,
            stroke_pattern: None,
            line_width: 1.,
            line_cap: 0,
            line_join: 0,
            miter_limit: 10.,
            dash_array: Vec::new(),
            dash_phase: 0.,
            fill_alpha: 1.,
            stroke_alpha: 1.,
            blend_mode: "normal",
            text: TextState::default(),
            clips: Rc::new(Vec::new()),
        }
    }
}

#[derive(Clone)]
struct TextState {
    font: Option<Rc<ResolvedFont>>,
    size: f64,
    scale: f64,
    leading: f64,
    tracking: f64,
    word_spacing: f64,
    rise: f64,
    render_mode: i64,
}

impl Default for TextState {
    fn default() -> Self {
        Self {
            font: None,
            size: 0.,
            scale: 1.,
            leading: 0.,
            tracking: 0.,
            word_spacing: 0.,
            rise: 0.,
            render_mode: 0,
        }
    }
}

#[derive(Clone)]
struct ToUnicodeMap {
    widths: Vec<u8>,
    entries: HashMap<(u8, u32), String>,
}

impl ToUnicodeMap {
    fn decode_segment(&self, bytes: &[u8]) -> Option<String> {
        if bytes.is_empty() {
            return Some(String::new());
        }
        let default_widths = [2u8, 1u8];
        let widths: &[u8] = if self.widths.is_empty() {
            &default_widths
        } else {
            &self.widths
        };
        let mut out = String::new();
        let mut i = 0;
        while i < bytes.len() {
            let mut matched = false;
            for &w in widths {
                let len = w as usize;
                if len == 0 || i + len > bytes.len() {
                    continue;
                }
                let code = bytes_to_u32(&bytes[i..i + len]);
                if let Some(s) = self.entries.get(&(w, code)) {
                    out.push_str(s);
                    i += len;
                    matched = true;
                    break;
                }
            }
            if !matched {
                return None;
            }
        }
        Some(out)
    }
}

#[derive(Clone)]
struct EmbeddedPdfFont {
    font_id: Option<String>,
    reverse_cmap: Rc<HashMap<u16, char>>,
    supported_chars: Rc<HashSet<char>>,
}

#[derive(Clone)]
enum ResolvedFont {
    StandardHelvetica,
    Composite {
        to_unicode: Option<ToUnicodeMap>,
        cid_to_gid: Option<Rc<Vec<u16>>>,
        embedded: Option<EmbeddedPdfFont>,
    },
    SingleByte {
        to_unicode: Option<ToUnicodeMap>,
        table: [Option<char>; 256],
        embedded: Option<EmbeddedPdfFont>,
    },
    Unsupported,
}

struct PendingTextRun {
    text: String,
    font_id: String,
    substituted: bool,
    disable_shaping: bool,
    size: f64,
    scale: f64,
    rise: f64,
    tracking: f64,
    fill: [f64; 3],
    fill_alpha: f64,
    blend_mode: &'static str,
    base_matrix: Transform,
    cursor_x: f64,
    clips: Rc<Vec<ClipPath>>,
}

struct TextObject {
    matrix: Option<Transform>,
    line_matrix: Transform,
}

impl Default for TextObject {
    fn default() -> Self {
        Self {
            matrix: Some(Transform::default()),
            line_matrix: Transform::default(),
        }
    }
}

#[derive(Clone)]
enum Segment {
    Line(Point),
    Cubic { c1: Point, c2: Point, to: Point },
}

#[derive(Clone)]
struct Subpath {
    start: Point,
    segments: Vec<Segment>,
    closed: bool,
}

#[derive(Clone, Copy)]
struct PaintOp {
    fill: bool,
    stroke: bool,
    close: bool,
    evenodd: bool,
}

enum Operand {
    Num(f64),
    Name(String),
    Text(Vec<u8>),
    Array(Vec<Obj>),
    Other,
}

fn to_operand(obj: Obj) -> Operand {
    match obj {
        Obj::Num(n) => Operand::Num(n),
        Obj::Name(s) => Operand::Name(s),
        Obj::Str(s) => Operand::Text(s),
        Obj::Array(a) => Operand::Array(a),
        _ => Operand::Other,
    }
}

fn trailing_numbers<const N: usize>(operands: &[Operand]) -> Option<[f64; N]> {
    let tail = operands.get(operands.len().checked_sub(N)?..)?;
    let mut out = [0.0; N];
    for (slot, operand) in out.iter_mut().zip(tail) {
        match operand {
            Operand::Num(n) => *slot = *n,
            _ => return None,
        }
    }
    Some(out)
}

fn clamp_unit(v: f64) -> f64 {
    v.clamp(0., 1.)
}

#[derive(Clone)]
enum PsToken {
    Num(f64),
    Bool(bool),
    Op(String),
    Proc(Vec<PsToken>),
}

fn tokenize_ps_type4(bytes: &[u8]) -> Option<Vec<PsToken>> {
    let text = std::str::from_utf8(bytes).ok()?;
    let raw_bytes = text.as_bytes();
    let mut pos = 0usize;
    let mut stack: Vec<Vec<PsToken>> = vec![Vec::new()];
    let mut tokens_seen = 0usize;
    while pos < raw_bytes.len() {
        let b = raw_bytes[pos];
        if b.is_ascii_whitespace() {
            pos += 1;
            continue;
        }
        if b == b'%' {
            while pos < raw_bytes.len() && raw_bytes[pos] != b'\n' && raw_bytes[pos] != b'\r' {
                pos += 1;
            }
            continue;
        }
        tokens_seen += 1;
        if tokens_seen > 1024 {
            return None;
        }
        if b == b'{' {
            if stack.len() >= 16 {
                return None;
            }
            stack.push(Vec::new());
            pos += 1;
            continue;
        }
        if b == b'}' {
            if stack.len() <= 1 {
                return None;
            }
            let proc_tokens = stack.pop()?;
            stack.last_mut()?.push(PsToken::Proc(proc_tokens));
            pos += 1;
            continue;
        }
        let start = pos;
        while pos < raw_bytes.len()
            && !raw_bytes[pos].is_ascii_whitespace()
            && !matches!(raw_bytes[pos], b'{' | b'}' | b'%')
        {
            pos += 1;
        }
        let word = &text[start..pos];
        let tok = if word == "true" {
            PsToken::Bool(true)
        } else if word == "false" {
            PsToken::Bool(false)
        } else if let Ok(v) = word.parse::<f64>()
            && v.is_finite()
        {
            PsToken::Num(v)
        } else {
            PsToken::Op(word.to_owned())
        };
        stack.last_mut()?.push(tok);
    }
    if stack.len() != 1 {
        return None;
    }
    let root = stack.pop()?;
    if root.len() == 1
        && let PsToken::Proc(inner) = &root[0]
    {
        Some(inner.clone())
    } else {
        Some(root)
    }
}

#[derive(Clone)]
enum PsVal {
    Num(f64),
    Bool(bool),
    Proc(Vec<PsToken>),
}

fn eval_ps_type4_function(bytes: &[u8], inputs: &[f64]) -> Option<Vec<f64>> {
    let tokens = tokenize_ps_type4(bytes)?;
    let mut stack: Vec<PsVal> = inputs.iter().copied().map(PsVal::Num).collect();
    let mut steps = 0usize;
    fn run(tokens: &[PsToken], stack: &mut Vec<PsVal>, steps: &mut usize) -> Option<()> {
        for tok in tokens {
            *steps += 1;
            if *steps > 2048 || stack.len() > 64 {
                return None;
            }
            match tok {
                PsToken::Num(v) => stack.push(PsVal::Num(*v)),
                PsToken::Bool(b) => stack.push(PsVal::Bool(*b)),
                PsToken::Proc(p) => stack.push(PsVal::Proc(p.clone())),
                PsToken::Op(op) => {
                    let pop_num = |s: &mut Vec<PsVal>| -> Option<f64> {
                        match s.pop()? {
                            PsVal::Num(v) if v.is_finite() => Some(v),
                            _ => None,
                        }
                    };
                    match op.as_str() {
                        "dup" => {
                            let top = stack.last()?.clone();
                            stack.push(top);
                        }
                        "exch" => {
                            let b = stack.pop()?;
                            let a = stack.pop()?;
                            stack.push(b);
                            stack.push(a);
                        }
                        "pop" => {
                            stack.pop()?;
                        }
                        "index" => {
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) >= stack.len() {
                                return None;
                            }
                            let idx = stack.len() - 1 - (n as usize);
                            let v = stack[idx].clone();
                            stack.push(v);
                        }
                        "copy" => {
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) > stack.len() {
                                return None;
                            }
                            let n = n as usize;
                            let start = stack.len() - n;
                            let slice: Vec<PsVal> = stack[start..].to_vec();
                            stack.extend(slice);
                        }
                        "roll" => {
                            let j = pop_num(stack)?.trunc() as isize;
                            let n = pop_num(stack)?.trunc() as isize;
                            if n < 0 || (n as usize) > stack.len() {
                                return None;
                            }
                            let n = n as usize;
                            if n > 0 {
                                let start = stack.len() - n;
                                let shift = j.rem_euclid(n as isize) as usize;
                                stack[start..].rotate_right(shift);
                            }
                        }
                        "add" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a + b));
                        }
                        "sub" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a - b));
                        }
                        "mul" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a * b));
                        }
                        "div" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            if b == 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a / b));
                        }
                        "idiv" => {
                            let b = pop_num(stack)?.trunc() as i64;
                            let a = pop_num(stack)?.trunc() as i64;
                            if b == 0 {
                                return None;
                            }
                            stack.push(PsVal::Num((a / b) as f64));
                        }
                        "mod" => {
                            let b = pop_num(stack)?.trunc() as i64;
                            let a = pop_num(stack)?.trunc() as i64;
                            if b == 0 {
                                return None;
                            }
                            stack.push(PsVal::Num((a % b) as f64));
                        }
                        "neg" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(-a));
                        }
                        "abs" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.abs()));
                        }
                        "ceiling" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.ceil()));
                        }
                        "floor" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.floor()));
                        }
                        "round" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num((a + 0.5).floor()));
                        }
                        "truncate" | "cvi" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.trunc()));
                        }
                        "cvr" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a));
                        }
                        "sqrt" => {
                            let a = pop_num(stack)?;
                            if a < 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.sqrt()));
                        }
                        "exp" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            let r = a.powf(b);
                            if !r.is_finite() {
                                return None;
                            }
                            stack.push(PsVal::Num(r));
                        }
                        "ln" => {
                            let a = pop_num(stack)?;
                            if a <= 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.ln()));
                        }
                        "log" => {
                            let a = pop_num(stack)?;
                            if a <= 0. {
                                return None;
                            }
                            stack.push(PsVal::Num(a.log10()));
                        }
                        "sin" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.to_radians().sin()));
                        }
                        "cos" => {
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.to_radians().cos()));
                        }
                        "atan" => {
                            let den = pop_num(stack)?;
                            let num = pop_num(stack)?;
                            let mut deg = num.atan2(den).to_degrees();
                            if deg < 0. {
                                deg += 360.;
                            }
                            stack.push(PsVal::Num(deg));
                        }
                        "min" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.min(b)));
                        }
                        "max" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Num(a.max(b)));
                        }
                        "eq" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool((a - b).abs() <= 1e-12));
                        }
                        "ne" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool((a - b).abs() > 1e-12));
                        }
                        "gt" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a > b));
                        }
                        "ge" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a >= b));
                        }
                        "lt" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a < b));
                        }
                        "le" => {
                            let b = pop_num(stack)?;
                            let a = pop_num(stack)?;
                            stack.push(PsVal::Bool(a <= b));
                        }
                        "not" => match stack.pop()? {
                            PsVal::Bool(b) => stack.push(PsVal::Bool(!b)),
                            PsVal::Num(v) => stack.push(PsVal::Num((!(v.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "and" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a && b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) & (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "or" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a || b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) | (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "xor" => match (stack.pop()?, stack.pop()?) {
                            (PsVal::Bool(b), PsVal::Bool(a)) => stack.push(PsVal::Bool(a ^ b)),
                            (PsVal::Num(b), PsVal::Num(a)) => stack
                                .push(PsVal::Num(((a.trunc() as i64) ^ (b.trunc() as i64)) as f64)),
                            _ => return None,
                        },
                        "if" => {
                            let PsVal::Proc(then_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Bool(cond) = stack.pop()? else {
                                return None;
                            };
                            if cond {
                                run(&then_proc, stack, steps)?;
                            }
                        }
                        "ifelse" => {
                            let PsVal::Proc(else_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Proc(then_proc) = stack.pop()? else {
                                return None;
                            };
                            let PsVal::Bool(cond) = stack.pop()? else {
                                return None;
                            };
                            if cond {
                                run(&then_proc, stack, steps)?;
                            } else {
                                run(&else_proc, stack, steps)?;
                            }
                        }
                        _ => return None,
                    }
                }
            }
        }
        Some(())
    }
    run(&tokens, &mut stack, &mut steps)?;
    let mut out = Vec::with_capacity(stack.len());
    for val in stack {
        match val {
            PsVal::Num(v) if v.is_finite() => out.push(v),
            _ => return None,
        }
    }
    Some(out)
}

fn rgb_from_gray(v: f64) -> [f64; 3] {
    [v, v, v]
}

fn rgb_from_cmyk(c: f64, m: f64, y: f64, k: f64) -> [f64; 3] {
    let (c, m, y, k) = (clamp_unit(c), clamp_unit(m), clamp_unit(y), clamp_unit(k));
    [
        (1. - c) * (1. - k),
        (1. - m) * (1. - k),
        (1. - y) * (1. - k),
    ]
}

fn color_hex(rgb: [f64; 3]) -> String {
    let bytes = rgb.map(|c| (clamp_unit(c) * 255.).round() as u8);
    format!("#{:02x}{:02x}{:02x}", bytes[0], bytes[1], bytes[2])
}

fn solid_paint(color: [f64; 3], opacity: f64) -> Paint {
    Paint {
        color: color_hex(color),
        opacity: clamp_unit(opacity),
        ..Paint::blank("solid")
    }
}

fn data_uri(mime: &str, bytes: &[u8]) -> String {
    crate::data_uri::encode_base64(mime, bytes)
}

fn bytes_to_u32(bytes: &[u8]) -> u32 {
    let mut v = 0u32;
    for &b in bytes {
        v = (v << 8) | u32::from(b);
    }
    v
}

fn decode_utf16be(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return None;
    }
    let units = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
    let mut out = String::new();
    for decoded in char::decode_utf16(units) {
        let ch = decoded.ok()?;
        if ch == '\0' {
            continue;
        }
        out.push(ch);
    }
    if out.is_empty() { None } else { Some(out) }
}

fn increment_utf16be(bytes: &mut [u8]) -> bool {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return false;
    }
    let last = bytes.len() - 2;
    let val = u16::from_be_bytes([bytes[last], bytes[last + 1]]);
    let Some(next) = val.checked_add(1) else {
        return false;
    };
    let enc = next.to_be_bytes();
    bytes[last] = enc[0];
    bytes[last + 1] = enc[1];
    true
}

fn parse_tounicode_cmap(data: &[u8]) -> Option<ToUnicodeMap> {
    let mut parser = Parser::new(data);
    let mut widths: Vec<u8> = Vec::new();
    let mut entries: HashMap<(u8, u32), String> = HashMap::new();
    let mut tokens_read = 0usize;
    while tokens_read < MAX_CMAP_TOKENS {
        let Ok(Some(token)) = parser.next_token() else {
            break;
        };
        tokens_read += 1;
        let Obj::Keyword(kw) = token else {
            continue;
        };
        match kw.as_str() {
            "begincodespacerange" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endcodespacerange") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if let (Obj::Str(lo), Obj::Str(hi)) = (first, second)
                        && (1..=4).contains(&lo.len())
                        && lo.len() == hi.len()
                    {
                        let w = lo.len() as u8;
                        if !widths.contains(&w) {
                            widths.push(w);
                        }
                    }
                }
            }
            "beginbfchar" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endbfchar") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if entries.len() >= MAX_CMAP_ENTRIES {
                        continue;
                    }
                    if let (Obj::Str(src), Obj::Str(dst)) = (first, second)
                        && (1..=4).contains(&src.len())
                        && let Some(text) = decode_utf16be(&dst)
                    {
                        entries.insert((src.len() as u8, bytes_to_u32(&src)), text);
                    }
                }
            }
            "beginbfrange" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endbfrange") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    let Ok(Some(third)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 2;
                    let (Obj::Str(lo), Obj::Str(hi)) = (first, second) else {
                        continue;
                    };
                    if !(1..=4).contains(&lo.len()) || lo.len() != hi.len() {
                        continue;
                    }
                    let start = bytes_to_u32(&lo);
                    let end = bytes_to_u32(&hi);
                    if end < start {
                        continue;
                    }
                    let width = lo.len() as u8;
                    let count = (end - start).min(MAX_CMAP_ENTRIES as u32);
                    match third {
                        Obj::Str(mut dst) => {
                            for i in 0..=count {
                                if entries.len() >= MAX_CMAP_ENTRIES {
                                    break;
                                }
                                if let Some(text) = decode_utf16be(&dst) {
                                    entries.insert((width, start + i), text);
                                }
                                if i < count && !increment_utf16be(&mut dst) {
                                    break;
                                }
                            }
                        }
                        Obj::Array(items) => {
                            for (i, item) in items.iter().enumerate() {
                                if i as u32 > count || entries.len() >= MAX_CMAP_ENTRIES {
                                    break;
                                }
                                if let Obj::Str(dst) = item
                                    && let Some(text) = decode_utf16be(dst)
                                {
                                    entries.insert((width, start + i as u32), text);
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    if entries.is_empty() {
        return None;
    }
    widths.sort_unstable_by(|a, b| b.cmp(a));
    Some(ToUnicodeMap { widths, entries })
}

fn winansi_table() -> [Option<char>; 256] {
    const CP1252_80_9F: [Option<char>; 32] = [
        Some('\u{20AC}'),
        None,
        Some('\u{201A}'),
        Some('\u{0192}'),
        Some('\u{201E}'),
        Some('\u{2026}'),
        Some('\u{2020}'),
        Some('\u{2021}'),
        Some('\u{02C6}'),
        Some('\u{2030}'),
        Some('\u{0160}'),
        Some('\u{2039}'),
        Some('\u{0152}'),
        None,
        Some('\u{017D}'),
        None,
        None,
        Some('\u{2018}'),
        Some('\u{2019}'),
        Some('\u{201C}'),
        Some('\u{201D}'),
        Some('\u{2022}'),
        Some('\u{2013}'),
        Some('\u{2014}'),
        Some('\u{02DC}'),
        Some('\u{2122}'),
        Some('\u{0161}'),
        Some('\u{203A}'),
        Some('\u{0153}'),
        None,
        Some('\u{017E}'),
        Some('\u{0178}'),
    ];
    let mut table = [None; 256];
    for b in 0x20u8..=0x7E {
        table[b as usize] = Some(b as char);
    }
    for (i, ch) in CP1252_80_9F.into_iter().enumerate() {
        table[0x80 + i] = ch;
    }
    for b in 0xA0u8..=0xFF {
        table[b as usize] = Some(char::from(b));
    }
    table
}

fn macroman_table() -> [Option<char>; 256] {
    const HIGH: [char; 128] = [
        '\u{00C4}', '\u{00C5}', '\u{00C7}', '\u{00C9}', '\u{00D1}', '\u{00D6}', '\u{00DC}',
        '\u{00E1}', '\u{00E0}', '\u{00E2}', '\u{00E4}', '\u{00E3}', '\u{00E5}', '\u{00E7}',
        '\u{00E9}', '\u{00E8}', '\u{00EA}', '\u{00EB}', '\u{00ED}', '\u{00EC}', '\u{00EE}',
        '\u{00EF}', '\u{00F1}', '\u{00F3}', '\u{00F2}', '\u{00F4}', '\u{00F6}', '\u{00F5}',
        '\u{00FA}', '\u{00F9}', '\u{00FB}', '\u{00FC}', '\u{2020}', '\u{00B0}', '\u{00A2}',
        '\u{00A3}', '\u{00A7}', '\u{2022}', '\u{00B6}', '\u{00DF}', '\u{00AE}', '\u{00A9}',
        '\u{2122}', '\u{00B4}', '\u{00A8}', '\u{2260}', '\u{00C6}', '\u{00D8}', '\u{221E}',
        '\u{00B1}', '\u{2264}', '\u{2265}', '\u{00A5}', '\u{00B5}', '\u{2202}', '\u{2211}',
        '\u{220F}', '\u{03C0}', '\u{222B}', '\u{00AA}', '\u{00BA}', '\u{03A9}', '\u{00E6}',
        '\u{00F8}', '\u{00BF}', '\u{00A1}', '\u{00AC}', '\u{221A}', '\u{0192}', '\u{2248}',
        '\u{2206}', '\u{00AB}', '\u{00BB}', '\u{2026}', '\u{00A0}', '\u{00C0}', '\u{00C3}',
        '\u{00D5}', '\u{0152}', '\u{0153}', '\u{2013}', '\u{2014}', '\u{201C}', '\u{201D}',
        '\u{2018}', '\u{2019}', '\u{00F7}', '\u{25CA}', '\u{00FF}', '\u{0178}', '\u{2044}',
        '\u{20AC}', '\u{2039}', '\u{203A}', '\u{FB01}', '\u{FB02}', '\u{2021}', '\u{00B7}',
        '\u{201A}', '\u{201E}', '\u{2030}', '\u{00C2}', '\u{00CA}', '\u{00C1}', '\u{00CB}',
        '\u{00C8}', '\u{00CD}', '\u{00CE}', '\u{00CF}', '\u{00CC}', '\u{00D3}', '\u{00D4}',
        '\u{F8FF}', '\u{00D2}', '\u{00DA}', '\u{00DB}', '\u{00D9}', '\u{0131}', '\u{02C6}',
        '\u{02DC}', '\u{00AF}', '\u{02D8}', '\u{02D9}', '\u{02DA}', '\u{00B8}', '\u{02DD}',
        '\u{02DB}', '\u{02C7}',
    ];
    let mut table = [None; 256];
    for b in 0x20u8..=0x7E {
        table[b as usize] = Some(b as char);
    }
    for (i, ch) in HIGH.into_iter().enumerate() {
        table[0x80 + i] = Some(ch);
    }
    table
}

fn glyph_name_to_char(name: &str) -> Option<char> {
    if name.len() == 1 {
        let ch = name.chars().next()?;
        if ch.is_ascii_graphic() {
            return Some(ch);
        }
    }
    if let Some(hex) = name.strip_prefix("uni")
        && hex.len() == 4
        && let Ok(code) = u32::from_str_radix(hex, 16)
    {
        return char::from_u32(code).filter(|c| !c.is_control());
    }
    if let Some(hex) = name.strip_prefix('u')
        && (4..=6).contains(&hex.len())
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
        && let Ok(code) = u32::from_str_radix(hex, 16)
    {
        return char::from_u32(code).filter(|c| !c.is_control());
    }
    match name {
        "space" | "nbspace" => Some(' '),
        "exclam" => Some('!'),
        "quotedbl" => Some('"'),
        "numbersign" => Some('#'),
        "dollar" => Some('$'),
        "percent" => Some('%'),
        "ampersand" => Some('&'),
        "quotesingle" => Some('\''),
        "parenleft" => Some('('),
        "parenright" => Some(')'),
        "asterisk" => Some('*'),
        "plus" => Some('+'),
        "comma" => Some(','),
        "hyphen" | "minus" => Some('-'),
        "period" => Some('.'),
        "slash" => Some('/'),
        "zero" => Some('0'),
        "one" => Some('1'),
        "two" => Some('2'),
        "three" => Some('3'),
        "four" => Some('4'),
        "five" => Some('5'),
        "six" => Some('6'),
        "seven" => Some('7'),
        "eight" => Some('8'),
        "nine" => Some('9'),
        "colon" => Some(':'),
        "semicolon" => Some(';'),
        "less" => Some('<'),
        "equal" => Some('='),
        "greater" => Some('>'),
        "question" => Some('?'),
        "at" => Some('@'),
        "bracketleft" => Some('['),
        "backslash" => Some('\\'),
        "bracketright" => Some(']'),
        "asciicircum" => Some('^'),
        "underscore" => Some('_'),
        "grave" => Some('`'),
        "braceleft" => Some('{'),
        "bar" => Some('|'),
        "braceright" => Some('}'),
        "asciitilde" => Some('~'),
        "bullet" => Some('\u{2022}'),
        "endash" => Some('\u{2013}'),
        "emdash" => Some('\u{2014}'),
        "quoteleft" => Some('\u{2018}'),
        "quoteright" => Some('\u{2019}'),
        "quotedblleft" => Some('\u{201C}'),
        "quotedblright" => Some('\u{201D}'),
        "ellipsis" => Some('\u{2026}'),
        "Euro" => Some('\u{20AC}'),
        "trademark" => Some('\u{2122}'),
        "copyright" => Some('\u{00A9}'),
        "registered" => Some('\u{00AE}'),
        "degree" => Some('\u{00B0}'),
        "plusminus" => Some('\u{00B1}'),
        "multiply" => Some('\u{00D7}'),
        "divide" => Some('\u{00F7}'),
        "fi" => Some('\u{FB01}'),
        "fl" => Some('\u{FB02}'),
        _ => None,
    }
}

fn format_dash(dash: &[f64]) -> String {
    if dash.is_empty() || dash.iter().all(|v| *v <= 0.) {
        return String::new();
    }
    let mut out = String::new();
    for (idx, &v) in dash.iter().enumerate() {
        let piece = if (v - v.round()).abs() < 1e-6 {
            format!("{}", v.round() as i64)
        } else {
            let s = format!("{v:.4}");
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        };
        let extra = if idx == 0 {
            piece.len()
        } else {
            piece.len() + 2
        };
        if out.len() + extra > 960 {
            break;
        }
        if idx > 0 {
            out.push_str(", ");
        }
        out.push_str(&piece);
    }
    out
}

fn parse_dash_operands(items: &[Obj], phase: f64) -> (Vec<f64>, f64) {
    let mut values = Vec::new();
    for item in items.iter().take(64) {
        let Some(v) = item.number() else {
            return (Vec::new(), 0.);
        };
        if !v.is_finite() || v < 0. {
            return (Vec::new(), 0.);
        }
        let clamped = if v > 0. && v < 1e-6 { 0. } else { v.min(1e7) };
        values.push(clamped);
    }
    if values.is_empty() || values.iter().all(|v| *v == 0.) {
        (Vec::new(), 0.)
    } else {
        let offset = if phase.is_finite() {
            phase.clamp(-1e7, 1e7)
        } else {
            0.
        };
        (values, offset)
    }
}

fn clip_rect(subpaths: &[Subpath], ctm: Transform, flip: Transform) -> Option<[f64; 4]> {
    if subpaths.len() != 1 {
        return None;
    }
    let sp = &subpaths[0];
    let total = flip.concat(ctm);
    let mut pts = Vec::with_capacity(sp.segments.len() + 1);
    let start = total.point(sp.start);
    if !start.finite() {
        return None;
    }
    pts.push(start);
    for seg in &sp.segments {
        match seg {
            Segment::Line(p) => {
                let q = total.point(*p);
                if !q.finite() {
                    return None;
                }
                if pts
                    .last()
                    .is_none_or(|prev| (prev.x - q.x).abs() > 1e-5 || (prev.y - q.y).abs() > 1e-5)
                {
                    pts.push(q);
                }
            }
            Segment::Cubic { .. } => return None,
        }
    }
    if pts.len() > 1
        && (pts.first().unwrap().x - pts.last().unwrap().x).abs() <= 1e-5
        && (pts.first().unwrap().y - pts.last().unwrap().y).abs() <= 1e-5
    {
        pts.pop();
    }
    if pts.len() != 4 {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in &pts {
        min_x = min_x.min(p.x);
        min_y = min_y.min(p.y);
        max_x = max_x.max(p.x);
        max_y = max_y.max(p.y);
    }
    if max_x - min_x <= 1e-5 || max_y - min_y <= 1e-5 {
        return None;
    }
    // Every consecutive edge must be strictly axis-aligned (either dx ≈ 0 or dy ≈ 0).
    for i in 0..4 {
        let a = pts[i];
        let b = pts[(i + 1) % 4];
        let horiz = (a.y - b.y).abs() <= 1e-3 && (a.x - b.x).abs() > 1e-5;
        let vert = (a.x - b.x).abs() <= 1e-3 && (a.y - b.y).abs() > 1e-5;
        if !horiz && !vert {
            return None;
        }
    }
    Some([min_x, min_y, max_x, max_y])
}

fn rect_covers(outer: [f64; 4], inner: [f64; 4]) -> bool {
    const EPS: f64 = 1e-2;
    outer[0] <= inner[0] + EPS
        && outer[1] <= inner[1] + EPS
        && outer[2] >= inner[2] - EPS
        && outer[3] >= inner[3] - EPS
}

#[derive(Default)]
struct Builder {
    nodes: BTreeMap<String, Node>,
    next_id: u64,
    commands: usize,
    fonts: Option<Fonts>,
    font_resources: BTreeMap<String, FontResource>,
    embedded_fonts: HashMap<u32, Option<EmbeddedPdfFont>>,
    embedded_font_bytes: usize,
    next_font_id: u32,
    helvetica_loaded: bool,
    warnings: BTreeSet<&'static str>,
}

impl Builder {
    fn fresh_id(&mut self) -> Result<String, String> {
        if self.next_id >= MAX_NODES {
            return Err("pdf node budget exceeded".into());
        }
        self.next_id += 1;
        Ok(format!("pdf-{}", self.next_id))
    }

    fn ensure_helvetica_substitute(&mut self) {
        if self.helvetica_loaded {
            return;
        }
        use base64::Engine;
        let bytes = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
        ));
        self.font_resources.insert(
            HELVETICA_SUBSTITUTE.into(),
            FontResource {
                family: "Inter".into(),
                postscript: Some("Inter-Regular".into()),
                data: base64::engine::general_purpose::STANDARD
                    .encode(bytes)
                    .into(),
                index: 0,
            },
        );
        self.helvetica_loaded = true;
        self.fonts = None;
    }

    fn register_embedded_font(
        &mut self,
        file: &mut PdfFile<'_>,
        stream_num: u32,
        fallback_name: &str,
    ) -> Option<EmbeddedPdfFont> {
        if let Some(cached) = self.embedded_fonts.get(&stream_num) {
            return cached.clone();
        }
        let decoded = file.decoded_stream(stream_num).ok();
        let bytes = decoded.as_ref().map(|entry| entry.1.as_slice());
        let parsed = bytes.and_then(|raw| {
            let face = ttf_parser::Face::parse(raw, 0).ok()?;
            let mut reverse_cmap: HashMap<u16, char> = HashMap::new();
            let mut supported_chars: HashSet<char> = HashSet::new();
            if let Some(cmap) = face.tables().cmap {
                for subtable in cmap.subtables {
                    if !subtable.is_unicode() {
                        continue;
                    }
                    subtable.codepoints(|cp| {
                        if let Some(ch) = char::from_u32(cp)
                            && !ch.is_control()
                            && let Some(gid) = subtable.glyph_index(cp)
                            && gid.0 != 0
                        {
                            supported_chars.insert(ch);
                            // Lowest codepoint wins so ASCII space (0x20) beats NBSP (0xA0).
                            reverse_cmap.entry(gid.0).or_insert(ch);
                        }
                    });
                }
            }
            let mut font_id = None;
            if raw.len() <= MAX_EMBEDDED_FONT_BYTES
                && self.embedded_font_bytes.saturating_add(raw.len())
                    <= MAX_TOTAL_EMBEDDED_FONT_BYTES
                && self.font_resources.len() < MAX_EMBEDDED_FONTS
            {
                use base64::Engine;
                self.next_font_id += 1;
                let candidate_id = format!("pdf-font-{}", self.next_font_id);
                let mut family =
                    crate::font::face_name_value(&face, &[ttf_parser::name::name_id::FAMILY])
                        .unwrap_or_else(|| fallback_name.to_string());
                if family.trim().is_empty() {
                    family = "PDF Font".into();
                }
                if family.encode_utf16().count() > 200 {
                    family = family.chars().take(100).collect();
                }
                let postscript = crate::font::face_name_value(
                    &face,
                    &[ttf_parser::name::name_id::POST_SCRIPT_NAME],
                );
                let resource = FontResource {
                    family,
                    postscript,
                    data: base64::engine::general_purpose::STANDARD.encode(raw).into(),
                    index: 0,
                };
                self.font_resources.insert(candidate_id.clone(), resource);
                if Fonts::new().with_resources(&self.font_resources).is_ok() {
                    self.embedded_font_bytes += raw.len();
                    self.fonts = None;
                    font_id = Some(candidate_id);
                } else {
                    self.font_resources.remove(&candidate_id);
                }
            }
            Some(EmbeddedPdfFont {
                font_id,
                reverse_cmap: Rc::new(reverse_cmap),
                supported_chars: Rc::new(supported_chars),
            })
        });
        self.embedded_fonts.insert(stream_num, parsed.clone());
        parsed
    }

    fn text_fonts(&mut self) -> Result<&Fonts, String> {
        if self.fonts.is_none() {
            self.fonts = Some(Fonts::new().with_resources(&self.font_resources)?);
        }
        Ok(self.fonts.as_ref().unwrap())
    }
}

const HELVETICA_SUBSTITUTE: &str = "pdf-helvetica-inter";
const TEXT_SUBSTITUTION: &str =
    "PDF Helvetica 文字已转为可编辑文字，使用随包替代字体 Inter，字形和字距可能有差异";
const TEXT_UNSUPPORTED: &str = "PDF 中使用未支持字体、编码或绘制模式的文字未转换";
const GRAPHICS_UNSUPPORTED: &str = "PDF 中未支持的剪裁、透明度模式、图形或图像指令未完整转换";
const BLEND_MODE_UNSUPPORTED: &str = "PDF 中未支持的混合模式已回退为正常叠加";
const PATTERN_UNSUPPORTED: &str = "PDF 中未支持的图案平铺填充未完整转换";
const ANNOTATIONS_UNSUPPORTED: &str = "PDF 中部分可见批注未完整转换";

fn map_pdf_blend_mode(name: &str) -> Option<&'static str> {
    match name {
        "Normal" | "Compatible" => Some("normal"),
        "Multiply" => Some("multiply"),
        "Screen" => Some("screen"),
        "Overlay" => Some("overlay"),
        "Darken" => Some("darken"),
        "Lighten" => Some("lighten"),
        "ColorDodge" => Some("color-dodge"),
        "ColorBurn" => Some("color-burn"),
        "HardLight" => Some("hard-light"),
        "SoftLight" => Some("soft-light"),
        "Difference" => Some("difference"),
        "Exclusion" => Some("exclusion"),
        "Hue" => Some("hue"),
        "Saturation" => Some("saturation"),
        "Color" => Some("color"),
        "Luminosity" => Some("luminosity"),
        _ => None,
    }
}

fn order_quad_points(pts: [Point; 4]) -> [Point; 4] {
    fn is_convex_simple(q: [Point; 4]) -> bool {
        let mut sign = 0.0_f64;
        for i in 0..4 {
            let a = q[i];
            let b = q[(i + 1) % 4];
            let c = q[(i + 2) % 4];
            let cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
            if cross.abs() <= 1e-9 {
                continue;
            }
            if sign == 0.0 {
                sign = cross;
            } else if sign * cross < 0.0 {
                return false;
            }
        }
        sign != 0.0
    }
    let candidates = [
        [pts[0], pts[1], pts[3], pts[2]],
        [pts[0], pts[1], pts[2], pts[3]],
        [pts[0], pts[2], pts[1], pts[3]],
    ];
    for cand in candidates {
        if is_convex_simple(cand) {
            return cand;
        }
    }
    candidates[0]
}

struct Runner<'a, 'f> {
    file: &'f mut PdfFile<'a>,
    resources: Obj,
    /// PDF page space (y-up) → design page space (y-down).
    flip: Transform,
    page_size: (f64, f64),
    builder: &'f mut Builder,
    children: &'f mut Vec<String>,
    state: GraphicsState,
    stack: Vec<GraphicsState>,
    text: Option<TextObject>,
    pending_text: Option<PendingTextRun>,
    resolved_fonts: HashMap<String, Rc<ResolvedFont>>,
    path: Vec<Subpath>,
    pen: Option<Point>,
    pending_clip: Option<bool>,
    next_clip_id: u64,
    active_clip_group: Option<(Vec<u64>, String, String)>,
    form_stack: Vec<u32>,
    pattern_stack: Vec<u32>,
    pattern_base_ctm: Transform,
    uncolored_pattern_locked: bool,
}

impl<'a, 'f> Runner<'a, 'f> {
    fn new(
        file: &'f mut PdfFile<'a>,
        resources: Obj,
        flip: Transform,
        page_size: (f64, f64),
        builder: &'f mut Builder,
        children: &'f mut Vec<String>,
    ) -> Self {
        Self {
            file,
            resources,
            flip,
            page_size,
            builder,
            children,
            state: GraphicsState::default(),
            stack: Vec::new(),
            text: None,
            pending_text: None,
            resolved_fonts: HashMap::new(),
            path: Vec::new(),
            pen: None,
            pending_clip: None,
            next_clip_id: 0,
            active_clip_group: None,
            form_stack: Vec::new(),
            pattern_stack: Vec::new(),
            pattern_base_ctm: Transform::default(),
            uncolored_pattern_locked: false,
        }
    }

    fn run_stream(&mut self, num: u32) -> Result<(), String> {
        let payload = self.file.decoded_stream(num)?;
        let mut parser = Parser::new(&payload.1);
        let mut operands: Vec<Operand> = Vec::new();
        while let Some(token) = parser.next_token()? {
            match token {
                Obj::Keyword(op) => {
                    if op == "BI" {
                        self.flush_pending_text()?;
                        self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                        parser.skip_inline_image()?;
                    } else {
                        self.execute(&op, &operands)?;
                    }
                    operands.clear();
                }
                other => {
                    if operands.len() >= MAX_OPERANDS {
                        return Err("pdf operand budget exceeded".into());
                    }
                    operands.push(to_operand(other));
                }
            }
        }
        self.flush_pending_text()?;
        Ok(())
    }

    fn push_clip(&mut self, mut subpaths: Vec<Subpath>, ctm: Transform, evenodd: bool) {
        for subpath in &mut subpaths {
            subpath.closed = true;
        }
        subpaths.retain(|s| !s.segments.is_empty());
        if subpaths.is_empty() {
            return;
        }
        if self.state.clips.len() >= MAX_CLIP_STACK {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return;
        }
        self.next_clip_id += 1;
        let clip = ClipPath::new(self.next_clip_id, subpaths, ctm, evenodd, self.flip);
        Rc::make_mut(&mut self.state.clips).push(clip);
    }

    fn execute(&mut self, op: &str, operands: &[Operand]) -> Result<(), String> {
        match op {
            // graphics state
            "q" => {
                self.path_command()?;
                if self.stack.len() >= MAX_GSTATE_DEPTH {
                    return Err("pdf graphics state stack too deep".into());
                }
                self.stack.push(self.state.clone());
            }
            "Q" => {
                self.flush_pending_text()?;
                if let Some(state) = self.stack.pop() {
                    self.state = state;
                }
            }
            "cm" => {
                if let Some(n) = trailing_numbers::<6>(operands)
                    && n.iter().all(|v| v.is_finite())
                {
                    let m = Transform([n[0], n[1], n[2], n[3], n[4], n[5]]);
                    // cm concatenates before the current CTM.
                    self.state.ctm = self.state.ctm.concat(m);
                }
            }
            "w" => {
                if let Some(n) = trailing_numbers::<1>(operands) {
                    self.state.line_width = n[0];
                }
            }
            "J" => {
                if let Some(n) = trailing_numbers::<1>(operands)
                    && n[0].is_finite()
                    && n[0].fract() == 0.
                    && (0. ..=2.).contains(&n[0])
                {
                    self.state.line_cap = n[0] as u8;
                }
            }
            "j" => {
                if let Some(n) = trailing_numbers::<1>(operands)
                    && n[0].is_finite()
                    && n[0].fract() == 0.
                    && (0. ..=2.).contains(&n[0])
                {
                    self.state.line_join = n[0] as u8;
                }
            }
            "M" => {
                if let Some(n) = trailing_numbers::<1>(operands)
                    && n[0].is_finite()
                    && n[0] >= 1.
                {
                    self.state.miter_limit = n[0].clamp(1., 100.);
                }
            }
            "d" => {
                if let [.., Operand::Array(items), Operand::Num(phase)] = operands {
                    let (dash_array, dash_phase) = parse_dash_operands(items, *phase);
                    self.state.dash_array = dash_array;
                    self.state.dash_phase = dash_phase;
                }
            }
            "gs" => {
                if let [.., Operand::Name(name)] = operands {
                    self.apply_extgstate(name)?;
                }
            }
            // color spaces and colors
            "cs" => {
                if !self.uncolored_pattern_locked
                    && let [.., Operand::Name(name)] = operands
                {
                    let space = self.space_of(name);
                    let is_pattern = matches!(space, Space::Pattern(_));
                    let init_color = match &space {
                        Space::Tint(tint) => {
                            let ones = vec![1.0; tint.components];
                            self.eval_tint_space(tint, &ones)
                        }
                        Space::Unsupported => {
                            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                            Some([0., 0., 0.])
                        }
                        _ => None,
                    };
                    self.state.fill_space = space;
                    if !is_pattern {
                        self.state.fill_pattern = None;
                    }
                    if let Some(rgb) = init_color {
                        self.state.fill = rgb;
                    }
                }
            }
            "CS" => {
                if !self.uncolored_pattern_locked
                    && let [.., Operand::Name(name)] = operands
                {
                    let space = self.space_of(name);
                    let is_pattern = matches!(space, Space::Pattern(_));
                    let init_color = match &space {
                        Space::Tint(tint) => {
                            let ones = vec![1.0; tint.components];
                            self.eval_tint_space(tint, &ones)
                        }
                        Space::Unsupported => {
                            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                            Some([0., 0., 0.])
                        }
                        _ => None,
                    };
                    self.state.stroke_space = space;
                    if !is_pattern {
                        self.state.stroke_pattern = None;
                    }
                    if let Some(rgb) = init_color {
                        self.state.stroke = rgb;
                    }
                }
            }
            "sc" | "scn" => {
                if !self.uncolored_pattern_locked {
                    self.set_space_color(operands, true);
                }
            }
            "SC" | "SCN" => {
                if !self.uncolored_pattern_locked {
                    self.set_space_color(operands, false);
                }
            }
            "rg" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<3>(operands)
                {
                    self.state.fill = [clamp_unit(n[0]), clamp_unit(n[1]), clamp_unit(n[2])];
                    self.state.fill_space = Space::Rgb;
                    self.state.fill_pattern = None;
                }
            }
            "RG" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<3>(operands)
                {
                    self.state.stroke = [clamp_unit(n[0]), clamp_unit(n[1]), clamp_unit(n[2])];
                    self.state.stroke_space = Space::Rgb;
                    self.state.stroke_pattern = None;
                }
            }
            "g" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<1>(operands)
                {
                    self.state.fill = rgb_from_gray(clamp_unit(n[0]));
                    self.state.fill_space = Space::Gray;
                    self.state.fill_pattern = None;
                }
            }
            "G" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<1>(operands)
                {
                    self.state.stroke = rgb_from_gray(clamp_unit(n[0]));
                    self.state.stroke_space = Space::Gray;
                    self.state.stroke_pattern = None;
                }
            }
            "k" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<4>(operands)
                {
                    self.state.fill = rgb_from_cmyk(n[0], n[1], n[2], n[3]);
                    self.state.fill_space = Space::Cmyk;
                    self.state.fill_pattern = None;
                }
            }
            "K" => {
                if !self.uncolored_pattern_locked
                    && let Some(n) = trailing_numbers::<4>(operands)
                {
                    self.state.stroke = rgb_from_cmyk(n[0], n[1], n[2], n[3]);
                    self.state.stroke_space = Space::Cmyk;
                    self.state.stroke_pattern = None;
                }
            }
            // path construction
            "m" => {
                if let Some(n) = trailing_numbers::<2>(operands) {
                    self.op_move(Point::new(n[0], n[1]))?;
                }
            }
            "l" => {
                if let Some(n) = trailing_numbers::<2>(operands) {
                    self.op_line(Point::new(n[0], n[1]))?;
                }
            }
            "c" => {
                if let Some(n) = trailing_numbers::<6>(operands) {
                    self.op_cubic(
                        Point::new(n[0], n[1]),
                        Point::new(n[2], n[3]),
                        Point::new(n[4], n[5]),
                    )?;
                }
            }
            "v" => {
                // ISO 32000-1 §8.5.2.1 Table 59: `v` uses the current point as
                // the first Bézier control point, never a reflected handle.
                if let Some(n) = trailing_numbers::<4>(operands) {
                    let pen = self.pen.unwrap_or_default();
                    self.op_cubic(pen, Point::new(n[0], n[1]), Point::new(n[2], n[3]))?;
                }
            }
            "y" => {
                if let Some(n) = trailing_numbers::<4>(operands) {
                    let to = Point::new(n[2], n[3]);
                    self.op_cubic(Point::new(n[0], n[1]), to, to)?;
                }
            }
            "re" => {
                if let Some(n) = trailing_numbers::<4>(operands) {
                    self.op_rect(n[0], n[1], n[2], n[3])?;
                }
            }
            "h" => self.op_close(),
            // path painting
            "f" | "F" => self.emit_path(PaintOp {
                fill: true,
                stroke: false,
                close: false,
                evenodd: false,
            })?,
            "f*" => self.emit_path(PaintOp {
                fill: true,
                stroke: false,
                close: false,
                evenodd: true,
            })?,
            "B" => self.emit_path(PaintOp {
                fill: true,
                stroke: true,
                close: false,
                evenodd: false,
            })?,
            "B*" => self.emit_path(PaintOp {
                fill: true,
                stroke: true,
                close: false,
                evenodd: true,
            })?,
            "b" => self.emit_path(PaintOp {
                fill: true,
                stroke: true,
                close: true,
                evenodd: false,
            })?,
            "b*" => self.emit_path(PaintOp {
                fill: true,
                stroke: true,
                close: true,
                evenodd: true,
            })?,
            "S" => self.emit_path(PaintOp {
                fill: false,
                stroke: true,
                close: false,
                evenodd: false,
            })?,
            "s" => self.emit_path(PaintOp {
                fill: false,
                stroke: true,
                close: true,
                evenodd: false,
            })?,
            "W" => self.pending_clip = Some(false),
            "W*" => self.pending_clip = Some(true),
            "n" => {
                self.flush_pending_text()?;
                if let Some(evenodd) = self.pending_clip.take() {
                    let subpaths = std::mem::take(&mut self.path);
                    self.push_clip(subpaths, self.state.ctm, evenodd);
                } else {
                    self.path.clear();
                }
                self.pen = None;
            }
            "sh" => {
                self.flush_pending_text()?;
                if let [.., Operand::Name(name)] = operands {
                    self.draw_shading(name)?;
                }
            }
            "BT" => {
                self.flush_pending_text()?;
                self.text = Some(TextObject::default());
            }
            "ET" => {
                self.flush_pending_text()?;
                self.text = None;
            }
            "Tf" => {
                if let [.., Operand::Name(name), Operand::Num(size)] = operands {
                    self.state.text.size = *size;
                    self.state.text.font = Some(self.resolve_font(name));
                }
            }
            "Tm" => {
                if let (Some(text), Some(n)) = (&mut self.text, trailing_numbers::<6>(operands)) {
                    text.line_matrix = Transform([n[0], n[1], n[2], n[3], n[4], n[5]]);
                    text.matrix = Some(text.line_matrix);
                }
            }
            "Td" | "TD" => {
                if let Some(n) = trailing_numbers::<2>(operands) {
                    if op == "TD" {
                        self.state.text.leading = -n[1];
                    }
                    self.text_move(n[0], n[1]);
                }
            }
            "T*" => self.text_move(0., -self.state.text.leading),
            "TL" | "Tc" | "Tw" | "Tz" | "Ts" | "Tr" => {
                if let [.., Operand::Num(value)] = operands {
                    let text = &mut self.state.text;
                    match op {
                        "TL" => text.leading = *value,
                        "Tc" => text.tracking = *value,
                        "Tw" => text.word_spacing = *value,
                        "Tz" => text.scale = value / 100.,
                        "Ts" => text.rise = *value,
                        "Tr" => {
                            text.render_mode = if value.fract() == 0. && (0. ..=7.).contains(value)
                            {
                                *value as i64
                            } else {
                                -1
                            }
                        }
                        _ => unreachable!(),
                    }
                }
            }
            "Tj" | "'" | "\"" => {
                if op == "\""
                    && let [
                        ..,
                        Operand::Num(word),
                        Operand::Num(tracking),
                        Operand::Text(_),
                    ] = operands
                {
                    self.state.text.word_spacing = *word;
                    self.state.text.tracking = *tracking;
                }
                if op != "Tj" {
                    self.text_move(0., -self.state.text.leading);
                }
                if let [.., Operand::Text(bytes)] = operands {
                    self.show_text(bytes)?;
                }
            }
            "TJ" => {
                if let [.., Operand::Array(items)] = operands {
                    for item in items {
                        match item {
                            Obj::Str(bytes) => self.show_text(bytes)?,
                            Obj::Num(n) => self.advance_text(-n / 1000. * self.state.text.size),
                            _ => {
                                self.builder.warnings.insert(TEXT_UNSUPPORTED);
                            }
                        }
                    }
                }
            }
            "MP" | "DP" | "BMC" | "BDC" | "EMC" | "BX" | "EX" | "ri" | "i" => {}
            "Do" => {
                self.flush_pending_text()?;
                if let [.., Operand::Name(name)] = operands {
                    self.draw_xobject(name)?;
                }
            }
            _ => {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            }
        }
        Ok(())
    }

    fn resource_entry(&mut self, category: &str, name: &str) -> Option<Obj> {
        let cat = self.resources.get(category)?;
        let resolved = self.file.resolve(cat).ok()?;
        resolved.get(name).cloned()
    }

    fn parse_font_tounicode(&mut self, font: &Obj) -> Option<ToUnicodeMap> {
        let tu = font.get("ToUnicode")?;
        let (num, _) = tu.reference()?;
        let stream = self.file.decoded_stream(num).ok()?;
        parse_tounicode_cmap(&stream.1)
    }

    fn parse_font_descriptor_embedded(
        &mut self,
        dict: &Obj,
        fallback_name: &str,
    ) -> Option<EmbeddedPdfFont> {
        let desc_obj = dict.get("FontDescriptor")?.clone();
        let desc = self.file.resolve(&desc_obj).ok()?;
        let stream_ref = desc
            .get("FontFile2")
            .or_else(|| desc.get("FontFile3"))
            .and_then(Obj::reference)?;
        self.builder
            .register_embedded_font(self.file, stream_ref.0, fallback_name)
    }

    fn resolve_single_byte_encoding(&mut self, font: &Obj) -> Option<[Option<char>; 256]> {
        let base_font = font.get("BaseFont").and_then(Obj::name).unwrap_or("");
        let Some(enc_obj) = font.get("Encoding").cloned() else {
            if base_font.contains("Symbol") || base_font.contains("ZapfDingbats") {
                return None;
            }
            return Some(winansi_table());
        };
        let resolved = self.file.resolve(&enc_obj).ok()?;
        match &resolved {
            Obj::Name(name) => match name.as_str() {
                "WinAnsiEncoding" | "StandardEncoding" | "PDFDocEncoding" => Some(winansi_table()),
                "MacRomanEncoding" => Some(macroman_table()),
                _ => None,
            },
            Obj::Dict(_) => {
                let mut table = match resolved.get("BaseEncoding").and_then(Obj::name) {
                    Some("MacRomanEncoding") => macroman_table(),
                    Some("WinAnsiEncoding" | "StandardEncoding") | None => winansi_table(),
                    Some(_) => winansi_table(),
                };
                if let Some(diff_obj) = resolved.get("Differences").cloned()
                    && let Ok(Obj::Array(items)) = self.file.resolve(&diff_obj)
                {
                    let mut code: Option<u32> = None;
                    for item in &items {
                        match item {
                            Obj::Num(n)
                                if n.is_finite() && n.fract() == 0. && (0. ..=255.).contains(n) =>
                            {
                                code = Some(*n as u32);
                            }
                            Obj::Name(glyph_name) => {
                                if let Some(c) = code {
                                    if c < 256 {
                                        table[c as usize] = glyph_name_to_char(glyph_name);
                                    }
                                    code = Some(c + 1);
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Some(table)
            }
            _ => None,
        }
    }

    fn resolve_font(&mut self, name: &str) -> Rc<ResolvedFont> {
        if let Some(hit) = self.resolved_fonts.get(name) {
            return Rc::clone(hit);
        }
        let resolved = (|| -> Option<ResolvedFont> {
            let font_cat = self.resources.get("Font")?.clone();
            let fonts_dict = self.file.resolve(&font_cat).ok()?;
            let font_entry = fonts_dict.get(name)?.clone();
            let font = self.file.resolve(&font_entry).ok()?;
            let subtype = font
                .get("Subtype")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.name().map(str::to_string))?;
            let base_font = font
                .get("BaseFont")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.name().map(str::to_string))
                .unwrap_or_default();
            if subtype == "Type1"
                && base_font == "Helvetica"
                && font
                    .get("Encoding")
                    .is_none_or(|value| value.is_name("WinAnsiEncoding"))
                && ["FontDescriptor", "Widths", "ToUnicode"]
                    .iter()
                    .all(|key| font.get(key).is_none())
            {
                return Some(ResolvedFont::StandardHelvetica);
            }
            if subtype == "Type0" {
                let to_unicode = self.parse_font_tounicode(&font);
                let mut cid_to_gid: Option<Rc<Vec<u16>>> = None;
                let mut embedded: Option<EmbeddedPdfFont> = None;
                if let Some(desc_arr_obj) = font.get("DescendantFonts").cloned()
                    && let Ok(Obj::Array(desc_arr)) = self.file.resolve(&desc_arr_obj)
                    && let Some(first_desc) = desc_arr.first().cloned()
                    && let Ok(cid_font) = self.file.resolve(&first_desc)
                {
                    if let Some(map_obj) = cid_font.get("CIDToGIDMap").cloned()
                        && let Some((map_num, _)) = map_obj.reference()
                        && let Ok(stream) = self.file.decoded_stream(map_num)
                        && stream.1.len() % 2 == 0
                        && stream.1.len() <= 256 * 1024
                    {
                        let gids: Vec<u16> = stream
                            .1
                            .chunks_exact(2)
                            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                            .collect();
                        cid_to_gid = Some(Rc::new(gids));
                    }
                    embedded = self.parse_font_descriptor_embedded(&cid_font, &base_font);
                }
                if to_unicode.is_some()
                    || embedded
                        .as_ref()
                        .is_some_and(|e| !e.reverse_cmap.is_empty())
                {
                    return Some(ResolvedFont::Composite {
                        to_unicode,
                        cid_to_gid,
                        embedded,
                    });
                }
                return Some(ResolvedFont::Unsupported);
            }
            if matches!(subtype.as_str(), "Type1" | "TrueType" | "MMType1") {
                let to_unicode = self.parse_font_tounicode(&font);
                let embedded = self.parse_font_descriptor_embedded(&font, &base_font);
                let table = match self.resolve_single_byte_encoding(&font) {
                    Some(t) => t,
                    None if to_unicode.is_some() => [None; 256],
                    None => return Some(ResolvedFont::Unsupported),
                };
                return Some(ResolvedFont::SingleByte {
                    to_unicode,
                    table,
                    embedded,
                });
            }
            Some(ResolvedFont::Unsupported)
        })()
        .unwrap_or(ResolvedFont::Unsupported);
        let rc = Rc::new(resolved);
        self.resolved_fonts.insert(name.into(), Rc::clone(&rc));
        rc
    }

    fn text_move(&mut self, x: f64, y: f64) {
        if let Some(text) = &mut self.text {
            text.line_matrix = text.line_matrix.concat(Transform([1., 0., 0., 1., x, y]));
            text.matrix = Some(text.line_matrix);
        }
    }

    fn advance_text(&mut self, width: f64) {
        if let Some(matrix) = self.text.as_mut().and_then(|text| text.matrix.as_mut()) {
            let x = width * self.state.text.scale;
            *matrix = matrix.concat(Transform([1., 0., 0., 1., x, 0.]));
        }
    }

    fn finish_decoded_text(
        text: String,
        embedded: Option<&EmbeddedPdfFont>,
    ) -> Option<(String, Option<String>, bool)> {
        if text.is_empty() || text.chars().any(|c| c.is_control() && c != '\t') {
            return None;
        }
        let use_embedded = embedded.and_then(|emb| {
            let id = emb.font_id.as_ref()?;
            let covered = text
                .chars()
                .all(|ch| ch.is_whitespace() || emb.supported_chars.contains(&ch));
            covered.then(|| id.clone())
        });
        let substituted = use_embedded.is_none();
        Some((text, use_embedded, substituted))
    }

    fn decode_text_bytes(
        font: &ResolvedFont,
        bytes: &[u8],
    ) -> Option<(String, Option<String>, bool, bool)> {
        match font {
            ResolvedFont::StandardHelvetica => {
                if !bytes.iter().all(|byte| (b' '..=b'~').contains(byte)) {
                    return None;
                }
                let text = String::from_utf8(bytes.to_vec()).ok()?;
                Some((text, None, true, true))
            }
            ResolvedFont::Composite {
                to_unicode,
                cid_to_gid,
                embedded,
            } => {
                let text = if let Some(tu) = to_unicode
                    && let Some(decoded) = tu.decode_segment(bytes)
                {
                    decoded
                } else if let Some(emb) = embedded {
                    if bytes.len() % 2 != 0 {
                        return None;
                    }
                    let mut out = String::new();
                    for pair in bytes.chunks_exact(2) {
                        let cid = u16::from_be_bytes([pair[0], pair[1]]);
                        let gid = match cid_to_gid {
                            Some(map) => *map.get(cid as usize)?,
                            None => cid,
                        };
                        out.push(*emb.reverse_cmap.get(&gid)?);
                    }
                    out
                } else {
                    return None;
                };
                let (text, use_embedded, substituted) =
                    Self::finish_decoded_text(text, embedded.as_ref())?;
                Some((text, use_embedded, substituted, false))
            }
            ResolvedFont::SingleByte {
                to_unicode,
                table,
                embedded,
            } => {
                let text = if let Some(tu) = to_unicode
                    && let Some(decoded) = tu.decode_segment(bytes)
                {
                    decoded
                } else {
                    let mut out = String::with_capacity(bytes.len());
                    for &b in bytes {
                        let ch = table[b as usize]?;
                        out.push(ch);
                    }
                    out
                };
                let (text, use_embedded, substituted) =
                    Self::finish_decoded_text(text, embedded.as_ref())?;
                Some((text, use_embedded, substituted, false))
            }
            ResolvedFont::Unsupported => None,
        }
    }

    fn show_text(&mut self, bytes: &[u8]) -> Result<(), String> {
        let Some(matrix) = self.text.as_ref().and_then(|text| text.matrix) else {
            return Ok(());
        };
        if bytes.is_empty() {
            return Ok(());
        }
        self.builder.commands = self.builder.commands.saturating_add(bytes.len());
        if self.builder.commands > MAX_PATH_COMMANDS {
            return Err("pdf content command budget exceeded".into());
        }
        let state = &self.state.text;
        let Some(font) = state.font.as_ref().cloned() else {
            self.builder.warnings.insert(TEXT_UNSUPPORTED);
            if let Some(text) = &mut self.text {
                text.matrix = None;
            }
            return Ok(());
        };
        if !matches!(state.render_mode, 0 | 3)
            || !(0.1..=4096.).contains(&state.size)
            || !state.scale.is_finite()
            || state.scale.abs() < 1e-4
            || state.tracking.abs() > 1000.
        {
            self.flush_pending_text()?;
            self.builder.warnings.insert(TEXT_UNSUPPORTED);
            if let Some(text) = &mut self.text {
                text.matrix = None;
            }
            return Ok(());
        }
        let Some((decoded_text, embedded_id, substituted, disable_shaping)) =
            Self::decode_text_bytes(&font, bytes)
        else {
            self.flush_pending_text()?;
            self.builder.warnings.insert(TEXT_UNSUPPORTED);
            if let Some(text) = &mut self.text {
                text.matrix = None;
            }
            return Ok(());
        };
        if state.word_spacing != 0. && decoded_text.contains(' ') {
            self.flush_pending_text()?;
            self.builder.warnings.insert(TEXT_UNSUPPORTED);
            if let Some(text) = &mut self.text {
                text.matrix = None;
            }
            return Ok(());
        }
        let font_id = match embedded_id {
            Some(id) => id,
            None => {
                self.builder.ensure_helvetica_substitute();
                HELVETICA_SUBSTITUTE.to_string()
            }
        };
        let size = state.size;
        let scale = state.scale;
        let rise = state.rise;
        let tracking = state.tracking;
        let render_mode = state.render_mode;
        let mut measure_node = crate::facet::sample_node("", "text");
        measure_node.text = decoded_text.clone();
        measure_node.font_size = size;
        measure_node.text_style = Some(Box::new(TextStyle {
            font_id: font_id.clone(),
            letter_spacing: tracking,
            direction: "ltr".into(),
            features: if disable_shaping {
                vec!["kern=0".into(), "liga=0".into(), "clig=0".into()]
            } else {
                Vec::new()
            },
            ..Default::default()
        }));
        let fonts = self.builder.text_fonts()?;
        let layout = fonts.node_measure(&measure_node, None)?;
        let Some(first) = layout.glyphs.first() else {
            return Ok(());
        };
        let base_matrix = self.flip.concat(self.state.ctm).concat(matrix);
        let probe_transform =
            base_matrix.concat(Transform([scale, 0., 0., -1., 0., rise + first.y]));
        if probe_transform
            .0
            .iter()
            .any(|n| !n.is_finite() || n.abs() > SCENE_LIMIT)
        {
            return Err("pdf text transform exceeds scene limits".into());
        }
        let visible = render_mode == 0 && probe_transform.inverse().is_ok();
        let advance: f64 = layout.glyphs.iter().map(|glyph| glyph.advance).sum();
        self.advance_text(advance);
        if !visible {
            return Ok(());
        }
        let fill = self.state.fill;
        let fill_alpha = self.state.fill_alpha;
        let blend_mode = self.state.blend_mode;
        let clips = self.state.clips.clone();
        let mut coalesced = false;
        if let Some(run) = &mut self.pending_text {
            let same_clips = run.clips.len() == clips.len()
                && run
                    .clips
                    .iter()
                    .zip(clips.iter())
                    .all(|(a, b)| a.id == b.id);
            let same_basis =
                (0..4).all(|i| (run.base_matrix.0[i] - base_matrix.0[i]).abs() <= 1e-4);
            let same_style = run.font_id == font_id
                && run.substituted == substituted
                && run.disable_shaping == disable_shaping
                && (run.size - size).abs() <= 1e-4
                && (run.scale - scale).abs() <= 1e-4
                && (run.rise - rise).abs() <= 1e-4
                && (run.tracking - tracking).abs() <= 1e-4
                && run.fill == fill
                && (run.fill_alpha - fill_alpha).abs() <= 1e-6
                && run.blend_mode == blend_mode
                && same_clips
                && same_basis
                && run.text.len() + decoded_text.len() <= 4096;
            if same_style {
                let [a, b, c, d, tx0, ty0] = run.base_matrix.0;
                let det = a * d - b * c;
                if det.abs() > 1e-12 {
                    let dt_x = base_matrix.0[4] - tx0;
                    let dt_y = base_matrix.0[5] - ty0;
                    let dx = (d * dt_x - c * dt_y) / det;
                    let dy = (-b * dt_x + a * dt_y) / det;
                    let y_tol = (run.size * 0.05).max(0.5);
                    let em_x = (run.size * run.scale.abs()).max(1e-3);
                    let gap = dx - run.cursor_x;
                    if dy.abs() <= y_tol && gap >= -em_x * 0.25 && gap <= em_x * 0.60 {
                        if gap > em_x * 0.18
                            && !run.text.ends_with(' ')
                            && !decoded_text.starts_with(' ')
                        {
                            run.text.push(' ');
                        }
                        run.text.push_str(&decoded_text);
                        run.cursor_x = dx + advance * scale;
                        coalesced = true;
                    }
                }
            }
        }
        if !coalesced {
            self.flush_pending_text()?;
            self.pending_text = Some(PendingTextRun {
                text: decoded_text,
                font_id,
                substituted,
                disable_shaping,
                size,
                scale,
                rise,
                tracking,
                fill,
                fill_alpha,
                blend_mode,
                base_matrix,
                cursor_x: advance * scale,
                clips,
            });
        }
        Ok(())
    }

    fn flush_pending_text(&mut self) -> Result<(), String> {
        let Some(run) = self.pending_text.take() else {
            return Ok(());
        };
        let mut node = crate::facet::sample_node("", "text");
        node.text = run.text;
        node.font_size = run.size;
        node.text_style = Some(Box::new(TextStyle {
            font_id: run.font_id,
            letter_spacing: run.tracking,
            direction: "ltr".into(),
            features: if run.disable_shaping {
                vec!["kern=0".into(), "liga=0".into(), "clig=0".into()]
            } else {
                Vec::new()
            },
            ..Default::default()
        }));
        let fonts = self.builder.text_fonts()?;
        let layout = fonts.node_measure(&node, None)?;
        let Some(first) = layout.glyphs.first() else {
            return Ok(());
        };
        let transform =
            run.base_matrix
                .concat(Transform([run.scale, 0., 0., -1., 0., run.rise + first.y]));
        if transform
            .0
            .iter()
            .any(|n| !n.is_finite() || n.abs() > SCENE_LIMIT)
        {
            return Err("pdf text transform exceeds scene limits".into());
        }
        if transform.inverse().is_err() {
            return Ok(());
        }
        node.id = self.builder.fresh_id()?;
        node.name = node.text.chars().take(80).collect();
        node.width = layout.width.max(1e-3);
        node.height = layout.height.max(1e-3);
        node.transform = transform;
        node.blend = run.blend_mode.into();
        node.fills.push(solid_paint(run.fill, run.fill_alpha));
        if run.substituted {
            self.builder.warnings.insert(TEXT_SUBSTITUTION);
        }
        let id = node.id.clone();
        self.builder.nodes.insert(id.clone(), node);
        self.append_node(id, &run.clips, None)?;
        Ok(())
    }

    fn apply_extgstate(&mut self, name: &str) -> Result<(), String> {
        let Some(entry) = self.resource_entry("ExtGState", name) else {
            return Ok(());
        };
        let dict = self.file.resolve(&entry)?;
        if let Some(ca) = dict
            .get("ca")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.number())
        {
            self.state.fill_alpha = clamp_unit(ca);
        }
        if let Some(ca) = dict
            .get("CA")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.number())
        {
            self.state.stroke_alpha = clamp_unit(ca);
        }
        if let Some(lw) = dict
            .get("LW")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.number())
            && lw.is_finite()
        {
            self.state.line_width = lw;
        }
        if let Some(lc) = dict
            .get("LC")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())
            && (0..=2).contains(&lc)
        {
            self.state.line_cap = lc as u8;
        }
        if let Some(lj) = dict
            .get("LJ")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())
            && (0..=2).contains(&lj)
        {
            self.state.line_join = lj as u8;
        }
        if let Some(ml) = dict
            .get("ML")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.number())
            && ml.is_finite()
            && ml >= 1.
        {
            self.state.miter_limit = ml.clamp(1., 100.);
        }
        if let Some(d_obj) = dict.get("D").cloned()
            && let Ok(Obj::Array(pair)) = self.file.resolve(&d_obj)
            && pair.len() == 2
            && let Ok(Obj::Array(arr)) = self.file.resolve(&pair[0])
            && let Some(phase) = self.file.resolve(&pair[1]).ok().and_then(|o| o.number())
        {
            let (dash_array, dash_phase) = parse_dash_operands(&arr, phase);
            self.state.dash_array = dash_array;
            self.state.dash_phase = dash_phase;
        }
        if let Some(bm_obj) = dict.get("BM").cloned() {
            let resolved_bm = self.file.resolve(&bm_obj).unwrap_or(bm_obj);
            let mapped = match &resolved_bm {
                Obj::Name(mode) => map_pdf_blend_mode(mode),
                Obj::Array(modes) => modes.iter().find_map(|item| {
                    self.file
                        .resolve(item)
                        .ok()
                        .and_then(|o| o.name().and_then(map_pdf_blend_mode))
                }),
                _ => None,
            };
            if let Some(blend) = mapped {
                self.state.blend_mode = blend;
            } else {
                self.state.blend_mode = "normal";
                self.builder.warnings.insert(BLEND_MODE_UNSUPPORTED);
            }
        }
        if dict.get("SMask").is_some_and(|mask| !mask.is_name("None"))
            || dict.get("TR").is_some()
            || dict.get("TR2").is_some()
        {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
        }
        Ok(())
    }

    fn space_of(&mut self, name: &str) -> Space {
        match name {
            "DeviceGray" | "CalGray" | "G" => return Space::Gray,
            "DeviceRGB" | "CalRGB" | "RGB" => return Space::Rgb,
            "DeviceCMYK" | "CMYK" => return Space::Cmyk,
            "Pattern" => return Space::Pattern(None),
            _ => {}
        }
        let Some(entry) = self.resource_entry("ColorSpace", name) else {
            return Space::Unsupported;
        };
        self.resolve_color_space(&entry)
    }

    fn resolve_color_space(&mut self, entry: &Obj) -> Space {
        let Ok(resolved) = self.file.resolve(entry) else {
            return Space::Unsupported;
        };
        match &resolved {
            Obj::Name(n) => match n.as_str() {
                "DeviceGray" | "CalGray" | "G" => Space::Gray,
                "DeviceRGB" | "CalRGB" | "RGB" => Space::Rgb,
                "DeviceCMYK" | "CMYK" => Space::Cmyk,
                "Pattern" => Space::Pattern(None),
                _ => Space::Unsupported,
            },
            Obj::Array(items) if items.first().is_some_and(|o| o.is_name("Pattern")) => {
                let base = items
                    .get(1)
                    .and_then(|inner| match self.resolve_color_space(inner) {
                        Space::Gray => Some(BaseSpace::Gray),
                        Space::Rgb => Some(BaseSpace::Rgb),
                        Space::Cmyk => Some(BaseSpace::Cmyk),
                        _ => None,
                    });
                Space::Pattern(base)
            }
            Obj::Array(items) if items.first().is_some_and(|o| o.is_name("ICCBased")) => {
                // ICCBased falls back to its component count as RGB/CMYK/gray.
                match items.get(1).cloned() {
                    Some(inner) => match self.file.resolve(&inner) {
                        Ok(profile) if profile.get("N").and_then(Obj::integer) == Some(3) => {
                            Space::Rgb
                        }
                        Ok(profile) if profile.get("N").and_then(Obj::integer) == Some(4) => {
                            Space::Cmyk
                        }
                        Ok(profile) if profile.get("N").and_then(Obj::integer) == Some(1) => {
                            Space::Gray
                        }
                        _ => Space::Unsupported,
                    },
                    None => Space::Unsupported,
                }
            }
            Obj::Array(items)
                if items.first().is_some_and(|o| o.is_name("Separation")) && items.len() >= 4 =>
            {
                let alternate = match self.resolve_color_space(&items[2]) {
                    Space::Gray => Some(BaseSpace::Gray),
                    Space::Rgb => Some(BaseSpace::Rgb),
                    Space::Cmyk => Some(BaseSpace::Cmyk),
                    _ => None,
                };
                match alternate {
                    Some(alt) => Space::Tint(Rc::new(TintSpace {
                        components: 1,
                        alternate: alt,
                        tint_transform: items[3].clone(),
                    })),
                    None => Space::Unsupported,
                }
            }
            Obj::Array(items)
                if items.first().is_some_and(|o| o.is_name("DeviceN")) && items.len() >= 4 =>
            {
                let count = self.file.resolve(&items[1]).ok().and_then(|o| match o {
                    Obj::Array(names) if !names.is_empty() && names.len() <= 16 => {
                        Some(names.len())
                    }
                    _ => None,
                });
                let alternate = match self.resolve_color_space(&items[2]) {
                    Space::Gray => Some(BaseSpace::Gray),
                    Space::Rgb => Some(BaseSpace::Rgb),
                    Space::Cmyk => Some(BaseSpace::Cmyk),
                    _ => None,
                };
                match (count, alternate) {
                    (Some(components), Some(alt)) => Space::Tint(Rc::new(TintSpace {
                        components,
                        alternate: alt,
                        tint_transform: items[3].clone(),
                    })),
                    _ => Space::Unsupported,
                }
            }
            _ => Space::Unsupported,
        }
    }

    fn eval_tint_space(&mut self, tint: &TintSpace, inputs: &[f64]) -> Option<[f64; 3]> {
        if inputs.len() < tint.components {
            return None;
        }
        let values = self.eval_pdf_function(&tint.tint_transform, &inputs[..tint.components], 0)?;
        Self::color_from_base(tint.alternate, &values)
    }

    fn color_from_base(space: BaseSpace, values: &[f64]) -> Option<[f64; 3]> {
        match space {
            BaseSpace::Gray if !values.is_empty() => Some(rgb_from_gray(clamp_unit(values[0]))),
            BaseSpace::Rgb if values.len() >= 3 => Some([
                clamp_unit(values[0]),
                clamp_unit(values[1]),
                clamp_unit(values[2]),
            ]),
            BaseSpace::Cmyk if values.len() >= 4 => {
                Some(rgb_from_cmyk(values[0], values[1], values[2], values[3]))
            }
            _ => None,
        }
    }

    fn eval_pdf_function(
        &mut self,
        func_obj: &Obj,
        inputs: &[f64],
        depth: usize,
    ) -> Option<Vec<f64>> {
        if depth > 8 {
            return None;
        }
        let stream_ref = func_obj.reference().map(|(n, _)| n);
        let dict = self.file.resolve(func_obj).ok()?;
        let ftype = dict.get("FunctionType").and_then(Obj::integer)?;
        let domain = dict
            .get("Domain")
            .and_then(|o| self.resolve_numbers(o))
            .unwrap_or_default();
        let range = dict.get("Range").and_then(|o| self.resolve_numbers(o));
        let clamp_in = |i: usize, v: f64| -> f64 {
            if let (Some(&lo), Some(&hi)) = (domain.get(i * 2), domain.get(i * 2 + 1)) {
                v.clamp(lo.min(hi), lo.max(hi))
            } else {
                v.clamp(0., 1.)
            }
        };
        let clamp_out = |mut vals: Vec<f64>| -> Vec<f64> {
            if let Some(ref r) = range {
                for (i, v) in vals.iter_mut().enumerate() {
                    if let (Some(&lo), Some(&hi)) = (r.get(i * 2), r.get(i * 2 + 1)) {
                        *v = v.clamp(lo.min(hi), lo.max(hi));
                    }
                }
            }
            vals
        };
        match ftype {
            0 => {
                let num = stream_ref?;
                let stream = self.file.decoded_stream(num).ok()?;
                let data = stream.1.as_slice();
                let size_f = dict.get("Size").and_then(|o| self.resolve_numbers(o))?;
                let m = size_f.len();
                if m == 0 || m > 4 || inputs.len() < m {
                    return None;
                }
                let sizes: Vec<usize> =
                    size_f.iter().map(|&v| v.round().max(1.) as usize).collect();
                let bps = dict.get("BitsPerSample").and_then(Obj::integer)? as usize;
                if !matches!(bps, 1 | 2 | 4 | 8 | 12 | 16) {
                    return None;
                }
                let range_vals = range.as_ref()?;
                let n_out = range_vals.len() / 2;
                if n_out == 0 || n_out > 8 {
                    return None;
                }
                let encode = dict
                    .get("Encode")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| {
                        sizes
                            .iter()
                            .flat_map(|&s| [0., (s.saturating_sub(1)) as f64])
                            .collect()
                    });
                let decode = dict
                    .get("Decode")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| range_vals.clone());
                let max_sample = ((1u32 << bps) - 1) as f64;
                let mut coords = Vec::with_capacity(m);
                for i in 0..m {
                    let x = clamp_in(i, inputs[i]);
                    let d0 = domain.get(i * 2).copied().unwrap_or(0.);
                    let d1 = domain.get(i * 2 + 1).copied().unwrap_or(1.);
                    let e0 = encode.get(i * 2).copied().unwrap_or(0.);
                    let e1 = encode
                        .get(i * 2 + 1)
                        .copied()
                        .unwrap_or((sizes[i].saturating_sub(1)) as f64);
                    let t = if (d1 - d0).abs() > 1e-12 {
                        (x - d0) / (d1 - d0)
                    } else {
                        0.
                    };
                    let e = (e0 + t * (e1 - e0)).clamp(0., (sizes[i].saturating_sub(1)) as f64);
                    coords.push(e);
                }
                let read_bits = |bit_offset: usize| -> Option<u32> {
                    let mut val = 0u32;
                    for b in 0..bps {
                        let pos = bit_offset + b;
                        let byte = *data.get(pos / 8)?;
                        let bit = (byte >> (7 - (pos % 8))) & 1;
                        val = (val << 1) | u32::from(bit);
                    }
                    Some(val)
                };
                let sample_at = |idx: &[usize]| -> Option<Vec<f64>> {
                    let mut flat = 0usize;
                    let mut stride = 1usize;
                    for d in 0..m {
                        flat = flat.checked_add(idx[d].checked_mul(stride)?)?;
                        stride = stride.checked_mul(sizes[d])?;
                    }
                    let base_bit = flat.checked_mul(n_out)?.checked_mul(bps)?;
                    let mut out = Vec::with_capacity(n_out);
                    for j in 0..n_out {
                        let raw = read_bits(base_bit + j * bps)? as f64 / max_sample;
                        let dec0 = decode.get(j * 2).copied().unwrap_or(0.);
                        let dec1 = decode.get(j * 2 + 1).copied().unwrap_or(1.);
                        out.push(dec0 + raw * (dec1 - dec0));
                    }
                    Some(out)
                };
                // Multilinear interpolation across 2^m corners.
                let mut accum = vec![0.0; n_out];
                let corners = 1usize << m;
                let mut idx = vec![0usize; m];
                for mask in 0..corners {
                    let mut weight = 1.0;
                    for d in 0..m {
                        let c = coords[d];
                        let lo = (c.floor() as usize).min(sizes[d].saturating_sub(1));
                        let hi = (lo + 1).min(sizes[d].saturating_sub(1));
                        let frac = c - lo as f64;
                        if (mask >> d) & 1 == 0 {
                            idx[d] = lo;
                            weight *= 1.0 - frac;
                        } else {
                            idx[d] = hi;
                            weight *= frac;
                        }
                    }
                    if weight == 0.0 {
                        continue;
                    }
                    let vals = sample_at(&idx)?;
                    for j in 0..n_out {
                        accum[j] += vals[j] * weight;
                    }
                }
                Some(clamp_out(accum))
            }
            2 => {
                if inputs.is_empty() {
                    return None;
                }
                let x = clamp_in(0, inputs[0]);
                let n = dict.get("N").and_then(Obj::number).unwrap_or(1.);
                if !n.is_finite() {
                    return None;
                }
                let c0 = dict
                    .get("C0")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| vec![0.]);
                let c1 = dict
                    .get("C1")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| vec![1.; c0.len()]);
                let len = c0.len().min(c1.len());
                if len == 0 {
                    return None;
                }
                let p = if x <= 0. && n > 0. { 0. } else { x.powf(n) };
                if !p.is_finite() {
                    return None;
                }
                let out: Vec<f64> = (0..len).map(|i| c0[i] + p * (c1[i] - c0[i])).collect();
                Some(clamp_out(out))
            }
            3 => {
                if inputs.is_empty() {
                    return None;
                }
                let x = clamp_in(0, inputs[0]);
                let d0 = domain.first().copied().unwrap_or(0.);
                let d1 = domain.get(1).copied().unwrap_or(1.);
                let funcs_obj = dict.get("Functions")?.clone();
                let Obj::Array(funcs) = self.file.resolve(&funcs_obj).ok()? else {
                    return None;
                };
                if funcs.is_empty() {
                    return None;
                }
                let bounds = dict
                    .get("Bounds")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_default();
                if bounds.len() + 1 != funcs.len() {
                    return None;
                }
                let encode = dict
                    .get("Encode")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_default();
                let mut idx = funcs.len() - 1;
                for (i, &b) in bounds.iter().enumerate() {
                    if x < b {
                        idx = i;
                        break;
                    }
                }
                let lo = if idx == 0 { d0 } else { bounds[idx - 1] };
                let hi = if idx + 1 == funcs.len() {
                    d1
                } else {
                    bounds[idx]
                };
                let enc0 = encode.get(idx * 2).copied().unwrap_or(0.);
                let enc1 = encode.get(idx * 2 + 1).copied().unwrap_or(1.);
                let t = if (hi - lo).abs() > 1e-12 {
                    (x - lo) / (hi - lo)
                } else {
                    0.
                };
                let sub_in = enc0 + t * (enc1 - enc0);
                let out = self.eval_pdf_function(&funcs[idx], &[sub_in], depth + 1)?;
                Some(clamp_out(out))
            }
            4 => {
                let num = stream_ref?;
                let stream = self.file.decoded_stream(num).ok()?;
                let data = stream.1.as_slice();
                let clamped_inputs: Vec<f64> = inputs
                    .iter()
                    .enumerate()
                    .map(|(i, &v)| clamp_in(i, v))
                    .collect();
                let out = eval_ps_type4_function(data, &clamped_inputs)?;
                Some(clamp_out(out))
            }
            _ => None,
        }
    }

    fn set_space_color(&mut self, operands: &[Operand], fill: bool) {
        let space = if fill {
            self.state.fill_space.clone()
        } else {
            self.state.stroke_space.clone()
        };
        if let Some(Operand::Name(pat_name)) = operands.last() {
            let num_ops = &operands[..operands.len() - 1];
            let uncolored_color = match space {
                Space::Pattern(Some(BaseSpace::Gray)) => {
                    trailing_numbers::<1>(num_ops).map(|v| rgb_from_gray(clamp_unit(v[0])))
                }
                Space::Pattern(Some(BaseSpace::Rgb)) => trailing_numbers::<3>(num_ops)
                    .map(|v| [clamp_unit(v[0]), clamp_unit(v[1]), clamp_unit(v[2])]),
                Space::Pattern(Some(BaseSpace::Cmyk)) => {
                    trailing_numbers::<4>(num_ops).map(|v| rgb_from_cmyk(v[0], v[1], v[2], v[3]))
                }
                _ => None,
            };
            let paint = PatternPaint {
                name: pat_name.clone(),
                uncolored_color,
            };
            if fill {
                self.state.fill_pattern = Some(paint);
            } else {
                self.state.stroke_pattern = Some(paint);
            }
            return;
        }
        let color = match space {
            Space::Gray => match trailing_numbers::<1>(operands) {
                Some(v) => rgb_from_gray(clamp_unit(v[0])),
                None => return,
            },
            Space::Rgb => match trailing_numbers::<3>(operands) {
                Some(v) => [clamp_unit(v[0]), clamp_unit(v[1]), clamp_unit(v[2])],
                None => return,
            },
            Space::Cmyk => match trailing_numbers::<4>(operands) {
                Some(v) => rgb_from_cmyk(v[0], v[1], v[2], v[3]),
                None => return,
            },
            Space::Tint(ref tint) => {
                let n = tint.components;
                let Some(tail) =
                    operands.get(operands.len().checked_sub(n).unwrap_or(operands.len())..)
                else {
                    return;
                };
                if tail.len() != n {
                    return;
                }
                let mut vals = Vec::with_capacity(n);
                for op in tail {
                    match op {
                        Operand::Num(v) if v.is_finite() => vals.push(*v),
                        _ => return,
                    }
                }
                match self.eval_tint_space(tint, &vals) {
                    Some(rgb) => rgb,
                    None => {
                        self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                        return;
                    }
                }
            }
            Space::Pattern(_) | Space::Unsupported => {
                if matches!(space, Space::Unsupported) {
                    self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                }
                return;
            }
        };
        if fill {
            self.state.fill = color;
            self.state.fill_pattern = None;
        } else {
            self.state.stroke = color;
            self.state.stroke_pattern = None;
        }
    }

    fn path_command(&mut self) -> Result<(), String> {
        self.builder.commands += 1;
        if self.builder.commands > MAX_PATH_COMMANDS {
            return Err("pdf path command budget exceeded".into());
        }
        Ok(())
    }

    fn op_move(&mut self, p: Point) -> Result<(), String> {
        self.path_command()?;
        self.path.push(Subpath {
            start: p,
            segments: Vec::new(),
            closed: false,
        });
        self.pen = Some(p);
        Ok(())
    }

    fn op_line(&mut self, p: Point) -> Result<(), String> {
        self.path_command()?;
        if self.pen.is_some()
            && let Some(subpath) = self.path.last_mut()
        {
            subpath.segments.push(Segment::Line(p));
        } else if self.pen.is_none() {
            // Lenient fallback for content missing an initial m.
            self.path.push(Subpath {
                start: p,
                segments: Vec::new(),
                closed: false,
            });
        }
        self.pen = Some(p);
        Ok(())
    }

    fn op_cubic(&mut self, c1: Point, c2: Point, to: Point) -> Result<(), String> {
        self.path_command()?;
        if self.pen.is_some() {
            let pushed = self
                .path
                .last_mut()
                .map(|subpath| subpath.segments.push(Segment::Cubic { c1, c2, to }))
                .is_some();
            if pushed {
                self.pen = Some(to);
            }
        }
        Ok(())
    }

    fn op_rect(&mut self, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
        self.path_command()?;
        let (a, b) = (Point::new(x, y), Point::new(x + w, y));
        let (c, d) = (Point::new(x + w, y + h), Point::new(x, y + h));
        self.path.push(Subpath {
            start: a,
            segments: vec![Segment::Line(b), Segment::Line(c), Segment::Line(d)],
            closed: true,
        });
        self.pen = Some(a);
        Ok(())
    }

    fn op_close(&mut self) {
        let start = self.path.last_mut().map(|subpath| {
            subpath.closed = true;
            subpath.start
        });
        if let Some(start) = start {
            self.pen = Some(start);
        }
    }

    fn emit_path(&mut self, op: PaintOp) -> Result<(), String> {
        self.flush_pending_text()?;
        let raw_subpaths = std::mem::take(&mut self.path);
        self.pen = None;
        if let Some(evenodd) = self.pending_clip.take() {
            self.push_clip(raw_subpaths.clone(), self.state.ctm, evenodd);
        }
        if op.fill
            && let Some(pat) = self.state.fill_pattern.clone()
        {
            let mut fill_subpaths = raw_subpaths.clone();
            for subpath in &mut fill_subpaths {
                subpath.closed = true;
            }
            fill_subpaths.retain(|s| !s.segments.is_empty());
            if !fill_subpaths.is_empty() {
                self.emit_pattern_fill(&fill_subpaths, op.evenodd, &pat)?;
            }
            if !op.stroke {
                return Ok(());
            }
            // Fall through to stroke-only pass below.
            return self.emit_path_subpaths(
                raw_subpaths,
                PaintOp {
                    fill: false,
                    stroke: true,
                    close: op.close,
                    evenodd: op.evenodd,
                },
            );
        }
        self.emit_path_subpaths(raw_subpaths, op)
    }

    fn emit_path_subpaths(
        &mut self,
        mut subpaths: Vec<Subpath>,
        mut op: PaintOp,
    ) -> Result<(), String> {
        if op.stroke && self.state.stroke_pattern.is_some() {
            self.builder.warnings.insert(PATTERN_UNSUPPORTED);
            op.stroke = false;
            if !op.fill {
                return Ok(());
            }
        }
        // Fill (and the close-then-paint ops) implicitly close subpaths.
        if op.fill || op.close {
            for subpath in &mut subpaths {
                subpath.closed = true;
            }
        }
        subpaths.retain(|s| !s.segments.is_empty());
        let mut index = 0;
        while index < subpaths.len() {
            let mut count = 0;
            let mut vertices = 0usize;
            while index + count < subpaths.len() {
                let need = 1 + subpaths[index + count].segments.len();
                if vertices + need > MAX_NETWORK_VERTICES {
                    break;
                }
                vertices += need;
                count += 1;
            }
            if count == 0 {
                // A single subpath larger than one network: split its run of
                // segments (continuity across chunks is lost at that scale).
                let take = MAX_NETWORK_VERTICES - 1;
                let source = &subpaths[index];
                let head = Subpath {
                    start: source.start,
                    segments: source.segments[..take].to_vec(),
                    closed: false,
                };
                let resume = match &source.segments[take - 1] {
                    Segment::Line(p) => *p,
                    Segment::Cubic { to, .. } => *to,
                };
                let tail = Subpath {
                    start: resume,
                    segments: source.segments[take..].to_vec(),
                    closed: source.closed,
                };
                self.emit_chunk(&[head], op)?;
                if tail.segments.is_empty() {
                    index += 1;
                } else {
                    subpaths[index] = tail;
                }
                continue;
            }
            self.emit_chunk(&subpaths[index..index + count], op)?;
            index += count;
        }
        Ok(())
    }

    fn emit_pattern_fill(
        &mut self,
        subpaths: &[Subpath],
        evenodd: bool,
        pat: &PatternPaint,
    ) -> Result<(), String> {
        let Some(entry) = self.resource_entry("Pattern", &pat.name) else {
            self.builder.warnings.insert(PATTERN_UNSUPPORTED);
            return Ok(());
        };
        if let Some((pat_num, _)) = entry.reference() {
            if self.pattern_stack.contains(&pat_num)
                || self.pattern_stack.len() >= MAX_PATTERN_DEPTH
            {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let object = self.file.object(pat_num)?;
            let dict = match &*object {
                PdfObject::Stream { dict, .. } => dict.clone(),
                PdfObject::Plain(dict) => dict.clone(),
            };
            let pattern_type = dict.get("PatternType").and_then(Obj::integer);
            if pattern_type == Some(2) {
                return self.emit_shading_pattern_fill(subpaths, evenodd, &dict);
            }
            if pattern_type != Some(1) || !matches!(&*object, PdfObject::Stream { .. }) {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let paint_type = dict.get("PaintType").and_then(Obj::integer);
            if !matches!(paint_type, Some(1 | 2)) {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let paint_type = paint_type.unwrap();
            if paint_type == 2 && pat.uncolored_color.is_none() {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let Some(bbox_vals) = dict.get("BBox").and_then(|o| self.resolve_numbers(o)) else {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            };
            if bbox_vals.len() != 4 {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let (bx0, by0, bx1, by1) = (
                bbox_vals[0].min(bbox_vals[2]),
                bbox_vals[1].min(bbox_vals[3]),
                bbox_vals[0].max(bbox_vals[2]),
                bbox_vals[1].max(bbox_vals[3]),
            );
            if bx1 - bx0 <= 1e-6 || by1 - by0 <= 1e-6 {
                return Ok(());
            }
            let x_step = dict
                .get("XStep")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.number())
                .map(f64::abs)
                .filter(|v| v.is_finite() && *v > 1e-6);
            let y_step = dict
                .get("YStep")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.number())
                .map(f64::abs)
                .filter(|v| v.is_finite() && *v > 1e-6);
            let (Some(x_step), Some(y_step)) = (x_step, y_step) else {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            };
            let pat_matrix = match dict.get("Matrix") {
                Some(m) => {
                    let Some(v) = self.resolve_numbers(m).filter(|v| v.len() == 6) else {
                        self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                        return Ok(());
                    };
                    Transform([v[0], v[1], v[2], v[3], v[4], v[5]])
                }
                None => Transform::default(),
            };
            let pat_to_page = self.pattern_base_ctm.concat(pat_matrix);
            let Ok(page_to_pat) = pat_to_page.inverse() else {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            };
            let pat_resources = match dict.get("Resources").cloned() {
                Some(res_obj) => self.file.resolve(&res_obj).unwrap_or(Obj::Null),
                None => Obj::Null,
            };

            // Compute path bounds in page user space, clamped to visible page bounds.
            let mut umin = Point::new(f64::INFINITY, f64::INFINITY);
            let mut umax = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
            let mut absorb_page = |p: Point| {
                let q = self.state.ctm.point(p);
                if q.finite() {
                    umin.x = umin.x.min(q.x);
                    umin.y = umin.y.min(q.y);
                    umax.x = umax.x.max(q.x);
                    umax.y = umax.y.max(q.y);
                }
            };
            for subpath in subpaths {
                absorb_page(subpath.start);
                for seg in &subpath.segments {
                    match seg {
                        Segment::Line(p) => absorb_page(*p),
                        Segment::Cubic { c1, c2, to } => {
                            absorb_page(*c1);
                            absorb_page(*c2);
                            absorb_page(*to);
                        }
                    }
                }
            }
            if !umin.finite() || !umax.finite() {
                return Ok(());
            }
            if let Ok(inv_flip) = self.flip.inverse() {
                let page_corners = [
                    inv_flip.point(Point::new(0., 0.)),
                    inv_flip.point(Point::new(self.page_size.0, 0.)),
                    inv_flip.point(Point::new(self.page_size.0, self.page_size.1)),
                    inv_flip.point(Point::new(0., self.page_size.1)),
                ];
                let pg_min_x = page_corners
                    .iter()
                    .map(|p| p.x)
                    .fold(f64::INFINITY, f64::min);
                let pg_min_y = page_corners
                    .iter()
                    .map(|p| p.y)
                    .fold(f64::INFINITY, f64::min);
                let pg_max_x = page_corners
                    .iter()
                    .map(|p| p.x)
                    .fold(f64::NEG_INFINITY, f64::max);
                let pg_max_y = page_corners
                    .iter()
                    .map(|p| p.y)
                    .fold(f64::NEG_INFINITY, f64::max);
                umin.x = umin.x.max(pg_min_x);
                umin.y = umin.y.max(pg_min_y);
                umax.x = umax.x.min(pg_max_x);
                umax.y = umax.y.min(pg_max_y);
                if umin.x >= umax.x || umin.y >= umax.y {
                    return Ok(());
                }
            }
            let corners = [
                page_to_pat.point(Point::new(umin.x, umin.y)),
                page_to_pat.point(Point::new(umax.x, umin.y)),
                page_to_pat.point(Point::new(umax.x, umax.y)),
                page_to_pat.point(Point::new(umin.x, umax.y)),
            ];
            let pmin_x = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let pmin_y = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let pmax_x = corners
                .iter()
                .map(|p| p.x)
                .fold(f64::NEG_INFINITY, f64::max);
            let pmax_y = corners
                .iter()
                .map(|p| p.y)
                .fold(f64::NEG_INFINITY, f64::max);
            if ![pmin_x, pmin_y, pmax_x, pmax_y]
                .iter()
                .all(|v| v.is_finite())
            {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            }
            let ix_lo = ((pmin_x - bx1) / x_step).floor() as i64;
            let ix_hi = ((pmax_x - bx0) / x_step).ceil() as i64;
            let iy_lo = ((pmin_y - by1) / y_step).floor() as i64;
            let iy_hi = ((pmax_y - by0) / y_step).ceil() as i64;
            let mut tile_coords = Vec::new();
            for iy in iy_lo..=iy_hi {
                let ty0 = by0 + iy as f64 * y_step;
                let ty1 = by1 + iy as f64 * y_step;
                if ty1 <= pmin_y + 1e-6 || ty0 >= pmax_y - 1e-6 {
                    continue;
                }
                for ix in ix_lo..=ix_hi {
                    let tx0 = bx0 + ix as f64 * x_step;
                    let tx1 = bx1 + ix as f64 * x_step;
                    if tx1 <= pmin_x + 1e-6 || tx0 >= pmax_x - 1e-6 {
                        continue;
                    }
                    tile_coords.push((ix, iy));
                    if tile_coords.len() > MAX_PATTERN_TILES {
                        self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                        return Ok(());
                    }
                }
            }
            if tile_coords.is_empty() {
                return Ok(());
            }

            let target_clip =
                ClipPath::new(0, subpaths.to_vec(), self.state.ctm, evenodd, self.flip);
            let Some(mask_id) = self.build_clip_mask_node(&target_clip)? else {
                self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                return Ok(());
            };
            let mut group_children = vec![mask_id];
            let bbox_subpath = Subpath {
                start: Point::new(bx0, by0),
                segments: vec![
                    Segment::Line(Point::new(bx1, by0)),
                    Segment::Line(Point::new(bx1, by1)),
                    Segment::Line(Point::new(bx0, by1)),
                ],
                closed: true,
            };
            let mut child_pat_stack = self.pattern_stack.clone();
            child_pat_stack.push(pat_num);
            for (ix, iy) in tile_coords {
                let tile_ctm = pat_to_page.concat(Transform([
                    1.,
                    0.,
                    0.,
                    1.,
                    ix as f64 * x_step,
                    iy as f64 * y_step,
                ]));
                let mut tile_runner = Runner::new(
                    self.file,
                    pat_resources.clone(),
                    self.flip,
                    self.page_size,
                    self.builder,
                    &mut group_children,
                );
                tile_runner.form_stack = self.form_stack.clone();
                tile_runner.pattern_stack = child_pat_stack.clone();
                tile_runner.state.ctm = tile_ctm;
                tile_runner.pattern_base_ctm = tile_ctm;
                if paint_type == 2 {
                    let base_rgb = pat.uncolored_color.unwrap();
                    tile_runner.state.fill = base_rgb;
                    tile_runner.state.stroke = base_rgb;
                    tile_runner.uncolored_pattern_locked = true;
                }
                tile_runner.push_clip(vec![bbox_subpath.clone()], tile_ctm, false);
                tile_runner.run_stream(pat_num)?;
                tile_runner.flush_pending_text()?;
            }
            if group_children.len() <= 1 {
                return Ok(());
            }
            let group_id = self.builder.fresh_id()?;
            let mut group = crate::facet::sample_node(&group_id, "group");
            group.name = "pattern-fill".into();
            group.width = self.page_size.0.max(1e-3);
            group.height = self.page_size.1.max(1e-3);
            group.transform = Transform::default();
            group.opacity = clamp_unit(self.state.fill_alpha);
            group.blend = self.state.blend_mode.into();
            group.fills.clear();
            group.strokes.clear();
            group.children = group_children;
            self.builder.nodes.insert(group_id.clone(), group);
            let clips = self.state.clips.clone();
            self.append_node(group_id, &clips, None)?;
            return Ok(());
        }
        // Direct dictionary (e.g. inline PatternType 2 shading pattern).
        if let Ok(dict) = self.file.resolve(&entry)
            && dict.get("PatternType").and_then(Obj::integer) == Some(2)
        {
            return self.emit_shading_pattern_fill(subpaths, evenodd, &dict);
        }
        self.builder.warnings.insert(PATTERN_UNSUPPORTED);
        Ok(())
    }

    fn emit_shading_pattern_fill(
        &mut self,
        subpaths: &[Subpath],
        evenodd: bool,
        pat_dict: &Obj,
    ) -> Result<(), String> {
        let Some(shading_obj) = pat_dict.get("Shading").cloned() else {
            self.builder.warnings.insert(PATTERN_UNSUPPORTED);
            return Ok(());
        };
        let Ok(sh_dict) = self.file.resolve(&shading_obj) else {
            self.builder.warnings.insert(PATTERN_UNSUPPORTED);
            return Ok(());
        };
        let pat_matrix = match pat_dict.get("Matrix") {
            Some(m) => {
                let Some(v) = self.resolve_numbers(m).filter(|v| v.len() == 6) else {
                    self.builder.warnings.insert(PATTERN_UNSUPPORTED);
                    return Ok(());
                };
                Transform([v[0], v[1], v[2], v[3], v[4], v[5]])
            }
            None => Transform::default(),
        };
        let clip = ClipPath::new(0, subpaths.to_vec(), self.state.ctm, evenodd, self.flip);
        let outer_clips = self.state.clips.clone();
        let sh_ctm = self.pattern_base_ctm.concat(pat_matrix);
        self.draw_shading_dict(&sh_dict, clip, outer_clips, sh_ctm, PATTERN_UNSUPPORTED)
    }

    fn emit_chunk(&mut self, chunk: &[Subpath], op: PaintOp) -> Result<(), String> {
        // Local bounds over endpoints and curve controls (conservative for
        // curves; rectangles and lines are exact).
        let mut min = Point::new(f64::INFINITY, f64::INFINITY);
        let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
        let absorb = |p: Point, min: &mut Point, max: &mut Point| -> Result<(), String> {
            if !p.finite() {
                return Err("non-finite pdf path coordinates".into());
            }
            min.x = min.x.min(p.x);
            min.y = min.y.min(p.y);
            max.x = max.x.max(p.x);
            max.y = max.y.max(p.y);
            Ok(())
        };
        for subpath in chunk {
            absorb(subpath.start, &mut min, &mut max)?;
            for segment in &subpath.segments {
                match segment {
                    Segment::Line(p) => absorb(*p, &mut min, &mut max)?,
                    Segment::Cubic { c1, c2, to } => {
                        absorb(*c1, &mut min, &mut max)?;
                        absorb(*c2, &mut min, &mut max)?;
                        absorb(*to, &mut min, &mut max)?;
                    }
                }
            }
        }
        if !min.finite() || !max.finite() {
            return Err("non-finite pdf path coordinates".into());
        }
        // Design documents are y-down; PDF user space is y-up, so the page
        // transform ends in a vertical flip and CTM placement maps into the
        // node transform with the path kept in local user-space units.
        let total = self.flip.concat(self.state.ctm);
        let transform = total.concat(Transform([1., 0., 0., 1., min.x, min.y]));
        if transform.0.iter().any(|v| !v.is_finite()) {
            return Err("non-finite pdf transform".into());
        }
        if transform.0.iter().any(|v| v.abs() > SCENE_LIMIT) {
            return Err("pdf transform exceeds scene limits".into());
        }
        // Singular CTMs paint nothing; skip instead of emitting invalid nodes.
        if transform.inverse().is_err() {
            return Ok(());
        }
        let local = |p: Point| -> Result<Point, String> {
            let p = Point::new(p.x - min.x, p.y - min.y);
            if !p.finite() || p.x.abs() > SCENE_LIMIT || p.y.abs() > SCENE_LIMIT {
                return Err("pdf path coordinates exceed scene limits".into());
            }
            Ok(p)
        };
        let mut vertices: Vec<Vertex> = Vec::new();
        let mut edges: Vec<Edge> = Vec::new();
        let mut next_vertex = 0usize;
        for subpath in chunk {
            let start = local(subpath.start)?;
            let start_id = format!("v{next_vertex}");
            next_vertex += 1;
            vertices.push(Vertex {
                id: start_id.clone(),
                x: start.x,
                y: start.y,
            });
            let mut previous = start_id.clone();
            for (index, segment) in subpath.segments.iter().enumerate() {
                let (to, c1, c2) = match segment {
                    Segment::Line(p) => (local(*p)?, None, None),
                    Segment::Cubic { c1, c2, to } => {
                        let (c1, c2) = (local(*c1)?, local(*c2)?);
                        (local(*to)?, Some(c1), Some(c2))
                    }
                };
                // PDF circles often return to the start with the final
                // cubic. A second vertex at that point leaves the fill open.
                let id = if subpath.closed && index + 1 == subpath.segments.len() && to == start {
                    start_id.clone()
                } else {
                    let id = format!("v{next_vertex}");
                    next_vertex += 1;
                    vertices.push(Vertex {
                        id: id.clone(),
                        x: to.x,
                        y: to.y,
                    });
                    id
                };
                if previous != id || c1.is_some() || c2.is_some() {
                    edges.push(Edge {
                        id: format!("e{}", edges.len()),
                        from: previous,
                        to: id.clone(),
                        c1,
                        c2,
                    });
                }
                previous = id;
            }
            if subpath.closed && previous != start_id {
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: previous,
                    to: start_id,
                    c1: None,
                    c2: None,
                });
            }
        }
        if edges.is_empty() {
            return Ok(());
        }
        let id = self.builder.fresh_id()?;
        let mut node = crate::facet::sample_node(&id, "vector");
        node.name = "path".into();
        node.width = (max.x - min.x).max(1e-3);
        node.height = (max.y - min.y).max(1e-3);
        node.transform = transform;
        node.blend = self.state.blend_mode.into();
        // Preserve independent fill (ca) and stroke (CA) opacities when a
        // combined B/b operator paints with distinct alphas; when they match
        // (or only one paint is active) put the shared alpha on node.opacity.
        let (node_alpha, fill_paint_alpha, stroke_paint_alpha) = match (op.fill, op.stroke) {
            (true, true) if (self.state.fill_alpha - self.state.stroke_alpha).abs() > 1e-6 => (
                1.,
                clamp_unit(self.state.fill_alpha),
                clamp_unit(self.state.stroke_alpha),
            ),
            (true, true) => (clamp_unit(self.state.fill_alpha), 1., 1.),
            (true, false) => (clamp_unit(self.state.fill_alpha), 1., 1.),
            _ => (clamp_unit(self.state.stroke_alpha), 1., 1.),
        };
        node.opacity = clamp_unit(node_alpha);
        if op.fill {
            node.fills
                .push(solid_paint(self.state.fill, fill_paint_alpha));
        }
        if op.stroke {
            let width = if self.state.line_width.is_finite() {
                self.state.line_width.clamp(0.01, 10000.)
            } else {
                1.
            };
            let cap = match self.state.line_cap {
                1 => "round",
                2 => "square",
                _ => "butt",
            };
            let join = match self.state.line_join {
                1 => "round",
                2 => "bevel",
                _ => "miter",
            };
            let dash = format_dash(&self.state.dash_array);
            let dash_offset = if dash.is_empty() {
                0.
            } else {
                self.state.dash_phase.clamp(-1e7, 1e7)
            };
            node.strokes.push(Stroke {
                side_weights: None,
                start_marker: Default::default(),
                end_marker: Default::default(),
                id: String::new(),
                paint: solid_paint(self.state.stroke, stroke_paint_alpha),
                width,
                align: "center".into(),
                cap: cap.into(),
                join: join.into(),
                miter_limit: self.state.miter_limit.clamp(1., 100.),
                dash,
                dash_offset,
                center_dashes: false,
                visible: true,
                width_profile: Vec::new(),
            });
        }
        node.network = Some(
            (Network {
                filled_faces: None,
                curve_modes: None,
                vertices,
                edges,
                fill_rule: if op.evenodd { "evenodd" } else { "nonzero" }.into(),
            })
            .into(),
        );
        self.builder.nodes.insert(id.clone(), node);
        let node_rect = if !op.stroke {
            let corners = [
                total.point(Point::new(min.x, min.y)),
                total.point(Point::new(max.x, min.y)),
                total.point(Point::new(max.x, max.y)),
                total.point(Point::new(min.x, max.y)),
            ];
            let x0 = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let y0 = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let x1 = corners
                .iter()
                .map(|p| p.x)
                .fold(f64::NEG_INFINITY, f64::max);
            let y1 = corners
                .iter()
                .map(|p| p.y)
                .fold(f64::NEG_INFINITY, f64::max);
            [x0, y0, x1, y1]
                .iter()
                .all(|v| v.is_finite())
                .then_some([x0, y0, x1, y1])
        } else {
            None
        };
        let clips = self.state.clips.clone();
        self.append_node(id, &clips, node_rect)?;
        Ok(())
    }

    fn build_clip_mask_node(&mut self, clip: &ClipPath) -> Result<Option<String>, String> {
        let total_vertices: usize = clip.subpaths.iter().map(|s| 1 + s.segments.len()).sum();
        if total_vertices == 0 || total_vertices > MAX_NETWORK_VERTICES {
            return Ok(None);
        }
        let mut min = Point::new(f64::INFINITY, f64::INFINITY);
        let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
        let absorb = |p: Point, min: &mut Point, max: &mut Point| -> Result<(), String> {
            if !p.finite() {
                return Err("non-finite pdf path coordinates".into());
            }
            min.x = min.x.min(p.x);
            min.y = min.y.min(p.y);
            max.x = max.x.max(p.x);
            max.y = max.y.max(p.y);
            Ok(())
        };
        for subpath in clip.subpaths.iter() {
            absorb(subpath.start, &mut min, &mut max)?;
            for segment in &subpath.segments {
                match segment {
                    Segment::Line(p) => absorb(*p, &mut min, &mut max)?,
                    Segment::Cubic { c1, c2, to } => {
                        absorb(*c1, &mut min, &mut max)?;
                        absorb(*c2, &mut min, &mut max)?;
                        absorb(*to, &mut min, &mut max)?;
                    }
                }
            }
        }
        if !min.finite() || !max.finite() {
            return Ok(None);
        }
        let total = self.flip.concat(clip.ctm);
        let transform = total.concat(Transform([1., 0., 0., 1., min.x, min.y]));
        if transform
            .0
            .iter()
            .any(|v| !v.is_finite() || v.abs() > SCENE_LIMIT)
            || transform.inverse().is_err()
        {
            return Ok(None);
        }
        let local = |p: Point| -> Option<Point> {
            let q = Point::new(p.x - min.x, p.y - min.y);
            (q.finite() && q.x.abs() <= SCENE_LIMIT && q.y.abs() <= SCENE_LIMIT).then_some(q)
        };
        let mut vertices = Vec::new();
        let mut edges = Vec::new();
        let mut next_vertex = 0usize;
        for subpath in clip.subpaths.iter() {
            let Some(start) = local(subpath.start) else {
                return Ok(None);
            };
            let start_id = format!("v{next_vertex}");
            next_vertex += 1;
            vertices.push(Vertex {
                id: start_id.clone(),
                x: start.x,
                y: start.y,
            });
            let mut previous = start_id.clone();
            for (index, segment) in subpath.segments.iter().enumerate() {
                let (to, c1, c2) = match segment {
                    Segment::Line(p) => (
                        match local(*p) {
                            Some(v) => v,
                            None => return Ok(None),
                        },
                        None,
                        None,
                    ),
                    Segment::Cubic { c1, c2, to } => (
                        match local(*to) {
                            Some(v) => v,
                            None => return Ok(None),
                        },
                        Some(match local(*c1) {
                            Some(v) => v,
                            None => return Ok(None),
                        }),
                        Some(match local(*c2) {
                            Some(v) => v,
                            None => return Ok(None),
                        }),
                    ),
                };
                let id = if index + 1 == subpath.segments.len() && to == start {
                    start_id.clone()
                } else {
                    let id = format!("v{next_vertex}");
                    next_vertex += 1;
                    vertices.push(Vertex {
                        id: id.clone(),
                        x: to.x,
                        y: to.y,
                    });
                    id
                };
                if previous != id || c1.is_some() || c2.is_some() {
                    edges.push(Edge {
                        id: format!("e{}", edges.len()),
                        from: previous,
                        to: id.clone(),
                        c1,
                        c2,
                    });
                }
                previous = id;
            }
            if previous != start_id {
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: previous,
                    to: start_id,
                    c1: None,
                    c2: None,
                });
            }
        }
        if edges.is_empty() {
            return Ok(None);
        }
        let id = self.builder.fresh_id()?;
        let mut node = crate::facet::sample_node(&id, "vector");
        node.name = "clip-mask".into();
        node.width = (max.x - min.x).max(1e-3);
        node.height = (max.y - min.y).max(1e-3);
        node.transform = transform;
        node.mask = true;
        node.mask_type = Some("outline".into());
        node.fills.push(solid_paint([0., 0., 0.], 1.));
        node.network = Some(
            (Network {
                filled_faces: None,
                curve_modes: None,
                vertices,
                edges,
                fill_rule: if clip.evenodd { "evenodd" } else { "nonzero" }.into(),
            })
            .into(),
        );
        self.builder.nodes.insert(id.clone(), node);
        Ok(Some(id))
    }

    fn append_node(
        &mut self,
        node_id: String,
        clips: &[ClipPath],
        node_rect: Option<[f64; 4]>,
    ) -> Result<(), String> {
        let page_rect = [0., 0., self.page_size.0, self.page_size.1];
        let effective: Vec<&ClipPath> = clips
            .iter()
            .filter(|clip| {
                let Some(rect) = clip.rect else {
                    return true;
                };
                if rect_covers(rect, page_rect) {
                    return false;
                }
                if let Some(nr) = node_rect
                    && rect_covers(rect, nr)
                {
                    return false;
                }
                true
            })
            .collect();
        if effective.is_empty() {
            self.active_clip_group = None;
            self.children.push(node_id);
            return Ok(());
        }
        let clip_ids: Vec<u64> = effective.iter().map(|c| c.id).collect();
        if let Some((active_ids, outer_id, inner_id)) = &self.active_clip_group
            && active_ids == &clip_ids
            && self.children.last() == Some(outer_id)
            && let Some(inner_group) = self.builder.nodes.get_mut(inner_id)
        {
            inner_group.children.push(node_id);
            return Ok(());
        }
        let mut current = node_id;
        let mut inner_group_id: Option<String> = None;
        for clip in effective.iter().rev() {
            let Some(mask_id) = self.build_clip_mask_node(clip)? else {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                continue;
            };
            let group_id = self.builder.fresh_id()?;
            let mut group = crate::facet::sample_node(&group_id, "group");
            group.name = "clip".into();
            group.width = self.page_size.0.max(1e-3);
            group.height = self.page_size.1.max(1e-3);
            group.transform = Transform::default();
            group.blend = "pass-through".into();
            group.fills.clear();
            group.strokes.clear();
            group.children = vec![mask_id, current];
            self.builder.nodes.insert(group_id.clone(), group);
            if inner_group_id.is_none() {
                inner_group_id = Some(group_id.clone());
            }
            current = group_id;
        }
        if let Some(inner_id) = inner_group_id {
            self.active_clip_group = Some((clip_ids, current.clone(), inner_id));
        } else {
            self.active_clip_group = None;
        }
        self.children.push(current);
        Ok(())
    }

    fn resolve_numbers(&mut self, obj: &Obj) -> Option<Vec<f64>> {
        let resolved = self.file.resolve(obj).ok()?;
        let Obj::Array(items) = resolved else {
            return None;
        };
        let mut out = Vec::with_capacity(items.len());
        for item in &items {
            let v = self.file.resolve(item).ok()?.number()?;
            if !v.is_finite() {
                return None;
            }
            out.push(v);
        }
        Some(out)
    }

    fn color_from_space(&mut self, space: &Space, values: &[f64]) -> Option<[f64; 3]> {
        match space {
            Space::Gray if !values.is_empty() => Some(rgb_from_gray(clamp_unit(values[0]))),
            Space::Rgb if values.len() >= 3 => Some([
                clamp_unit(values[0]),
                clamp_unit(values[1]),
                clamp_unit(values[2]),
            ]),
            Space::Cmyk if values.len() >= 4 => {
                Some(rgb_from_cmyk(values[0], values[1], values[2], values[3]))
            }
            Space::Tint(tint) => self.eval_tint_space(tint, values),
            _ => None,
        }
    }

    fn parse_shading_stops(
        &mut self,
        func_obj: &Obj,
        space: &Space,
        depth: usize,
    ) -> Option<Vec<Stop>> {
        if depth > 8 {
            return None;
        }
        let dict = self.file.resolve(func_obj).ok()?;
        let ftype = dict.get("FunctionType").and_then(Obj::integer)?;
        match ftype {
            2 => {
                let domain = dict
                    .get("Domain")
                    .and_then(|o| self.resolve_numbers(o))
                    .filter(|v| v.len() >= 2)
                    .map(|v| [v[0], v[1]])
                    .unwrap_or([0., 1.]);
                let n = dict.get("N").and_then(Obj::number).unwrap_or(1.);
                if !n.is_finite() || n <= 0. {
                    return None;
                }
                let c0 = dict
                    .get("C0")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| match space {
                        Space::Gray => vec![0.],
                        Space::Rgb => vec![0., 0., 0.],
                        Space::Cmyk => vec![0., 0., 0., 0.],
                        Space::Tint(t) => vec![0.; t.components],
                        Space::Pattern(_) | Space::Unsupported => Vec::new(),
                    });
                let c1 = dict
                    .get("C1")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| match space {
                        Space::Gray => vec![1.],
                        Space::Rgb => vec![1., 1., 1.],
                        Space::Cmyk => vec![1., 1., 1., 1.],
                        Space::Tint(t) => vec![1.; t.components],
                        Space::Pattern(_) | Space::Unsupported => Vec::new(),
                    });
                let rgb0 = self.color_from_space(space, &c0)?;
                let rgb1 = self.color_from_space(space, &c1)?;
                Some(vec![
                    Stop {
                        offset: domain[0],
                        color: color_hex(rgb0),
                    },
                    Stop {
                        offset: domain[1],
                        color: color_hex(rgb1),
                    },
                ])
            }
            3 => {
                let domain = dict
                    .get("Domain")
                    .and_then(|o| self.resolve_numbers(o))
                    .filter(|v| v.len() >= 2)
                    .map(|v| [v[0], v[1]])
                    .unwrap_or([0., 1.]);
                let funcs_obj = dict.get("Functions")?.clone();
                let Obj::Array(funcs) = self.file.resolve(&funcs_obj).ok()? else {
                    return None;
                };
                if funcs.is_empty() || funcs.len() > MAX_GRADIENT_STOPS {
                    return None;
                }
                let bounds = dict
                    .get("Bounds")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_default();
                if bounds.len() + 1 != funcs.len() {
                    return None;
                }
                let encode = dict
                    .get("Encode")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_default();
                let mut stops: Vec<Stop> = Vec::new();
                for (i, sub_func) in funcs.iter().enumerate() {
                    let lo = if i == 0 { domain[0] } else { bounds[i - 1] };
                    let hi = if i + 1 == funcs.len() {
                        domain[1]
                    } else {
                        bounds[i]
                    };
                    let mut sub = self.parse_shading_stops(sub_func, space, depth + 1)?;
                    if sub.len() < 2 {
                        return None;
                    }
                    let enc_lo = encode.get(i * 2).copied().unwrap_or(0.);
                    let enc_hi = encode.get(i * 2 + 1).copied().unwrap_or(1.);
                    let sub_min = sub.first().unwrap().offset;
                    let sub_max = sub.last().unwrap().offset;
                    let sub_span = sub_max - sub_min;
                    let reverse = enc_lo > enc_hi;
                    if reverse {
                        sub.reverse();
                    }
                    for s in sub {
                        let frac = if sub_span.abs() > 1e-12 {
                            let raw = (s.offset - sub_min) / sub_span;
                            if reverse { 1. - raw } else { raw }
                        } else {
                            0.
                        };
                        let offset = lo + frac * (hi - lo);
                        if stops.last().is_some_and(|prev| {
                            (prev.offset - offset).abs() <= 1e-9 && prev.color == s.color
                        }) {
                            continue;
                        }
                        stops.push(Stop {
                            offset,
                            color: s.color,
                        });
                    }
                }
                if stops.len() < 2 || stops.len() > MAX_GRADIENT_STOPS {
                    return None;
                }
                Some(stops)
            }
            _ => None,
        }
    }

    fn default_page_clip(&self) -> Option<ClipPath> {
        let inv_flip = self.flip.inverse().ok()?;
        let (w, h) = self.page_size;
        if !w.is_finite() || !h.is_finite() || w <= 0. || h <= 0. {
            return None;
        }
        let p0 = inv_flip.point(Point::new(0., 0.));
        let p1 = inv_flip.point(Point::new(w, 0.));
        let p2 = inv_flip.point(Point::new(w, h));
        let p3 = inv_flip.point(Point::new(0., h));
        if ![p0, p1, p2, p3].iter().all(|p| p.finite()) {
            return None;
        }
        Some(ClipPath::new(
            0,
            vec![Subpath {
                start: p0,
                segments: vec![Segment::Line(p1), Segment::Line(p2), Segment::Line(p3)],
                closed: true,
            }],
            Transform::default(),
            false,
            self.flip,
        ))
    }

    fn draw_shading(&mut self, name: &str) -> Result<(), String> {
        let Some(entry) = self.resource_entry("Shading", name) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let Ok(dict) = self.file.resolve(&entry) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let (clip, outer_clips) = if let Some(last) = self.state.clips.last().cloned() {
            (
                last,
                Rc::new(self.state.clips[..self.state.clips.len() - 1].to_vec()),
            )
        } else if let Some(page_clip) = self.default_page_clip() {
            (page_clip, Rc::new(Vec::new()))
        } else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let sh_ctm = self.state.ctm;
        self.draw_shading_dict(&dict, clip, outer_clips, sh_ctm, GRAPHICS_UNSUPPORTED)
    }

    fn draw_shading_dict(
        &mut self,
        dict: &Obj,
        clip: ClipPath,
        mut outer_clips: Rc<Vec<ClipPath>>,
        sh_ctm: Transform,
        warn_msg: &'static str,
    ) -> Result<(), String> {
        let shading_type = dict.get("ShadingType").and_then(Obj::integer);
        if !matches!(shading_type, Some(2 | 3)) {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        }
        let shading_type = shading_type.unwrap();
        let Some(cs_obj) = dict.get("ColorSpace").cloned() else {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        };
        let space = self.resolve_color_space(&cs_obj);
        if matches!(space, Space::Pattern(_) | Space::Unsupported) {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        }
        let Some(coords) = dict.get("Coords").and_then(|o| self.resolve_numbers(o)) else {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        };
        let expected_coords = if shading_type == 2 { 4 } else { 6 };
        if coords.len() != expected_coords {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        }
        let sh_matrix = match dict.get("Matrix") {
            Some(m) => {
                let Some(v) = self.resolve_numbers(m).filter(|v| v.len() == 6) else {
                    self.builder.warnings.insert(warn_msg);
                    return Ok(());
                };
                Transform([v[0], v[1], v[2], v[3], v[4], v[5]])
            }
            None => Transform::default(),
        };
        if let Some(bbox_obj) = dict.get("BBox")
            && let Some(b) = self.resolve_numbers(bbox_obj)
            && b.len() == 4
        {
            let (bx0, by0, bx1, by1) = (
                b[0].min(b[2]),
                b[1].min(b[3]),
                b[0].max(b[2]),
                b[1].max(b[3]),
            );
            if bx1 - bx0 > 1e-6 && by1 - by0 > 1e-6 {
                self.next_clip_id += 1;
                let bbox = ClipPath::new(
                    self.next_clip_id,
                    vec![Subpath {
                        start: Point::new(bx0, by0),
                        segments: vec![
                            Segment::Line(Point::new(bx1, by0)),
                            Segment::Line(Point::new(bx1, by1)),
                            Segment::Line(Point::new(bx0, by1)),
                        ],
                        closed: true,
                    }],
                    sh_ctm,
                    false,
                    self.flip,
                );
                Rc::make_mut(&mut outer_clips).push(bbox);
            }
        }
        let sh_domain = dict
            .get("Domain")
            .and_then(|o| self.resolve_numbers(o))
            .filter(|v| v.len() >= 2 && (v[1] - v[0]).abs() > 1e-12)
            .map(|v| [v[0], v[1]])
            .unwrap_or([0., 1.]);
        let Some(func_obj) = dict.get("Function").cloned() else {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        };
        let Some(mut stops) = self.parse_shading_stops(&func_obj, &space, 0) else {
            self.builder.warnings.insert(warn_msg);
            return Ok(());
        };
        let dom_span = sh_domain[1] - sh_domain[0];
        for stop in &mut stops {
            stop.offset = ((stop.offset - sh_domain[0]) / dom_span).clamp(0., 1.);
        }
        stops.sort_by(|a, b| a.offset.total_cmp(&b.offset));
        if stops.len() > MAX_GRADIENT_STOPS {
            stops.truncate(MAX_GRADIENT_STOPS);
        }
        let prev_ctm = self.state.ctm;
        let subpaths = clip.subpaths;
        let mut index = 0;
        while index < subpaths.len() {
            let mut count = 0;
            let mut vertices = 0usize;
            while index + count < subpaths.len() {
                let need = 1 + subpaths[index + count].segments.len();
                if vertices + need > MAX_NETWORK_VERTICES {
                    break;
                }
                vertices += need;
                count += 1;
            }
            let take = count.max(1);
            self.emit_shading_chunk(
                &subpaths[index..index + take],
                clip.ctm,
                clip.evenodd,
                &outer_clips,
                sh_ctm,
                sh_matrix,
                shading_type,
                &coords,
                &stops,
            )?;
            index += take;
        }
        self.state.ctm = prev_ctm;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_shading_chunk(
        &mut self,
        chunk: &[Subpath],
        clip_ctm: Transform,
        evenodd: bool,
        outer_clips: &[ClipPath],
        sh_ctm: Transform,
        sh_matrix: Transform,
        shading_type: i64,
        coords: &[f64],
        stops: &[Stop],
    ) -> Result<(), String> {
        let mut min = Point::new(f64::INFINITY, f64::INFINITY);
        let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
        let absorb = |p: Point, min: &mut Point, max: &mut Point| -> Result<(), String> {
            if !p.finite() {
                return Err("non-finite pdf path coordinates".into());
            }
            min.x = min.x.min(p.x);
            min.y = min.y.min(p.y);
            max.x = max.x.max(p.x);
            max.y = max.y.max(p.y);
            Ok(())
        };
        for subpath in chunk {
            absorb(subpath.start, &mut min, &mut max)?;
            for segment in &subpath.segments {
                match segment {
                    Segment::Line(p) => absorb(*p, &mut min, &mut max)?,
                    Segment::Cubic { c1, c2, to } => {
                        absorb(*c1, &mut min, &mut max)?;
                        absorb(*c2, &mut min, &mut max)?;
                        absorb(*to, &mut min, &mut max)?;
                    }
                }
            }
        }
        if !min.finite() || !max.finite() {
            return Err("non-finite pdf path coordinates".into());
        }
        let total = self.flip.concat(clip_ctm);
        let transform = total.concat(Transform([1., 0., 0., 1., min.x, min.y]));
        if transform.0.iter().any(|v| !v.is_finite()) {
            return Err("non-finite pdf transform".into());
        }
        if transform.0.iter().any(|v| v.abs() > SCENE_LIMIT) {
            return Err("pdf transform exceeds scene limits".into());
        }
        if transform.inverse().is_err() {
            return Ok(());
        }
        let width = (max.x - min.x).max(1e-3);
        let height = (max.y - min.y).max(1e-3);
        let node_uv_to_clip = Transform([width, 0., 0., height, min.x, min.y]);
        let Ok(clip_to_node_uv) = clip_ctm.concat(node_uv_to_clip).inverse() else {
            return Ok(());
        };
        let s_to_node_uv = clip_to_node_uv.concat(sh_ctm).concat(sh_matrix);
        let mut paint_stops = stops.to_vec();
        let (kind, g_to_sh) = if shading_type == 2 {
            let (x0, y0, x1, y1) = (coords[0], coords[1], coords[2], coords[3]);
            let (dx, dy) = (x1 - x0, y1 - y0);
            if dx * dx + dy * dy <= 1e-18 {
                ("solid", None)
            } else {
                ("linear", Some(Transform([dx, dy, -dy, dx, x0, y0])))
            }
        } else {
            let (x0, y0, r0, x1, y1, r1) = (
                coords[0], coords[1], coords[2], coords[3], coords[4], coords[5],
            );
            if (x0 - x1).hypot(y0 - y1) > 1e-6 {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            }
            let r_max = r0.abs().max(r1.abs());
            if r_max <= 1e-9 {
                ("solid", None)
            } else {
                if r0.abs() > 1e-9 || r0 > r1 {
                    for s in &mut paint_stops {
                        s.offset = ((r0 + s.offset * (r1 - r0)) / r_max).clamp(0., 1.);
                    }
                    paint_stops.sort_by(|a, b| a.offset.total_cmp(&b.offset));
                }
                (
                    "radial",
                    Some(Transform([
                        2. * r_max,
                        0.,
                        0.,
                        2. * r_max,
                        x1 - r_max,
                        y1 - r_max,
                    ])),
                )
            }
        };
        let paint = if let Some(g_to_sh) = g_to_sh {
            let paint_transform = s_to_node_uv.concat(g_to_sh);
            if paint_transform
                .0
                .iter()
                .all(|v| v.is_finite() && v.abs() <= SCENE_LIMIT)
                && paint_transform.inverse().is_ok()
            {
                Paint {
                    transform: Some(paint_transform),
                    color: paint_stops
                        .first()
                        .map(|s| s.color.clone())
                        .unwrap_or_else(|| "#000000".into()),
                    stops: paint_stops,
                    ..Paint::blank(kind)
                }
            } else {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                return Ok(());
            }
        } else {
            let first_color = paint_stops
                .first()
                .map(|s| s.color.clone())
                .unwrap_or_else(|| "#000000".into());
            let mut p = solid_paint([0., 0., 0.], 1.);
            p.color = first_color;
            p
        };
        let local = |p: Point| -> Result<Point, String> {
            let p = Point::new(p.x - min.x, p.y - min.y);
            if !p.finite() || p.x.abs() > SCENE_LIMIT || p.y.abs() > SCENE_LIMIT {
                return Err("pdf path coordinates exceed scene limits".into());
            }
            Ok(p)
        };
        let mut vertices: Vec<Vertex> = Vec::new();
        let mut edges: Vec<Edge> = Vec::new();
        let mut next_vertex = 0usize;
        for subpath in chunk {
            let start = local(subpath.start)?;
            let start_id = format!("v{next_vertex}");
            next_vertex += 1;
            vertices.push(Vertex {
                id: start_id.clone(),
                x: start.x,
                y: start.y,
            });
            let mut previous = start_id.clone();
            for (index, segment) in subpath.segments.iter().enumerate() {
                let (to, c1, c2) = match segment {
                    Segment::Line(p) => (local(*p)?, None, None),
                    Segment::Cubic { c1, c2, to } => {
                        let (c1, c2) = (local(*c1)?, local(*c2)?);
                        (local(*to)?, Some(c1), Some(c2))
                    }
                };
                let id = if subpath.closed && index + 1 == subpath.segments.len() && to == start {
                    start_id.clone()
                } else {
                    let id = format!("v{next_vertex}");
                    next_vertex += 1;
                    vertices.push(Vertex {
                        id: id.clone(),
                        x: to.x,
                        y: to.y,
                    });
                    id
                };
                if previous != id || c1.is_some() || c2.is_some() {
                    edges.push(Edge {
                        id: format!("e{}", edges.len()),
                        from: previous,
                        to: id.clone(),
                        c1,
                        c2,
                    });
                }
                previous = id;
            }
            if subpath.closed && previous != start_id {
                edges.push(Edge {
                    id: format!("e{}", edges.len()),
                    from: previous,
                    to: start_id,
                    c1: None,
                    c2: None,
                });
            }
        }
        if edges.is_empty() {
            return Ok(());
        }
        let id = self.builder.fresh_id()?;
        let mut node = crate::facet::sample_node(&id, "vector");
        node.name = "path".into();
        node.width = width;
        node.height = height;
        node.transform = transform;
        node.opacity = clamp_unit(self.state.fill_alpha);
        node.blend = self.state.blend_mode.into();
        node.fills.push(paint);
        node.network = Some(
            (Network {
                filled_faces: None,
                curve_modes: None,
                vertices,
                edges,
                fill_rule: if evenodd { "evenodd" } else { "nonzero" }.into(),
            })
            .into(),
        );
        self.builder.nodes.insert(id.clone(), node);
        self.append_node(id, outer_clips, None)?;
        Ok(())
    }

    fn resolve_filter_names(&mut self, dict: &Obj) -> Option<Vec<String>> {
        match dict.get("Filter").cloned() {
            None => Some(Vec::new()),
            Some(raw) => match self.file.resolve(&raw).ok()? {
                Obj::Null => Some(Vec::new()),
                Obj::Name(n) => Some(vec![n]),
                Obj::Array(items) => {
                    let mut out = Vec::with_capacity(items.len());
                    for item in &items {
                        match self.file.resolve(item).ok()? {
                            Obj::Name(n) => out.push(n),
                            _ => return None,
                        }
                    }
                    Some(out)
                }
                _ => None,
            },
        }
    }

    fn draw_xobject(&mut self, name: &str) -> Result<(), String> {
        let Some(entry) = self.resource_entry("XObject", name) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let Some((num, _)) = entry.reference() else {
            return Ok(());
        };
        let object = self.file.object(num)?;
        let (dict, data) = match &*object {
            PdfObject::Stream { dict, data } => (dict.clone(), Rc::clone(data)),
            _ => {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                return Ok(());
            }
        };
        let subtype = dict
            .get("Subtype")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.name().map(str::to_string));
        match subtype.as_deref() {
            Some("Form") => self.draw_form_xobject(num, &dict),
            Some("Image") => self.draw_image_xobject(&dict, &data),
            _ => {
                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                Ok(())
            }
        }
    }

    fn draw_form_xobject(&mut self, num: u32, dict: &Obj) -> Result<(), String> {
        if self.form_stack.contains(&num) || self.form_stack.len() >= MAX_FORM_DEPTH {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        if self.stack.len() >= MAX_GSTATE_DEPTH {
            return Err("pdf graphics state stack too deep".into());
        }
        self.form_stack.push(num);
        self.stack.push(self.state.clone());
        let saved_resources = self.resources.clone();
        let saved_fonts = std::mem::take(&mut self.resolved_fonts);
        let saved_path = std::mem::take(&mut self.path);
        let saved_pen = self.pen.take();
        let saved_pending_clip = self.pending_clip.take();
        let saved_text = self.text.take();
        let saved_pattern_base_ctm = self.pattern_base_ctm;

        let result = (|| -> Result<(), String> {
            if let Some(m_obj) = dict.get("Matrix")
                && let Some(n) = self.resolve_numbers(m_obj)
                && n.len() == 6
            {
                let m = Transform([n[0], n[1], n[2], n[3], n[4], n[5]]);
                self.state.ctm = self.state.ctm.concat(m);
            }
            self.pattern_base_ctm = self.state.ctm;
            if let Some(bbox_obj) = dict.get("BBox")
                && let Some(b) = self.resolve_numbers(bbox_obj)
                && b.len() == 4
            {
                let (x0, y0, x1, y1) = (
                    b[0].min(b[2]),
                    b[1].min(b[3]),
                    b[0].max(b[2]),
                    b[1].max(b[3]),
                );
                if x1 - x0 > 1e-6 && y1 - y0 > 1e-6 {
                    let rect = Subpath {
                        start: Point::new(x0, y0),
                        segments: vec![
                            Segment::Line(Point::new(x1, y0)),
                            Segment::Line(Point::new(x1, y1)),
                            Segment::Line(Point::new(x0, y1)),
                        ],
                        closed: true,
                    };
                    self.push_clip(vec![rect], self.state.ctm, false);
                }
            }
            if let Some(res_obj) = dict.get("Resources").cloned() {
                if let Ok(resolved) = self.file.resolve(&res_obj) {
                    self.resources = resolved;
                }
            } else {
                // Inherit caller's resources & font cache when Form has no /Resources.
                self.resolved_fonts = saved_fonts.clone();
            }
            self.run_stream(num)
        })();

        let _ = self.flush_pending_text();
        self.resources = saved_resources;
        self.resolved_fonts = saved_fonts;
        self.path = saved_path;
        self.pen = saved_pen;
        self.pending_clip = saved_pending_clip;
        self.text = saved_text;
        self.pattern_base_ctm = saved_pattern_base_ctm;
        if let Some(state) = self.stack.pop() {
            self.state = state;
        }
        self.form_stack.pop();
        result
    }

    fn decode_smask_alpha(
        &mut self,
        smask_obj: &Obj,
        target_w: u32,
        target_h: u32,
    ) -> Option<(Vec<u8>, Option<[f64; 3]>)> {
        let (num, _) = smask_obj.reference()?;
        let object = self.file.object(num).ok()?;
        let (dict, raw) = match &*object {
            PdfObject::Stream { dict, data } => (dict.clone(), Rc::clone(data)),
            _ => return None,
        };
        let subtype = dict
            .get("Subtype")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.name().map(str::to_string));
        if subtype.as_deref() != Some("Image") {
            return None;
        }
        let mw = dict
            .get("Width")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())
            .and_then(|v| u32::try_from(v).ok())?;
        let mh = dict
            .get("Height")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())
            .and_then(|v| u32::try_from(v).ok())?;
        if mw == 0
            || mh == 0
            || u64::from(mw)
                .checked_mul(u64::from(mh))
                .is_none_or(|p| p > 16_777_216)
        {
            return None;
        }
        let bpc = dict
            .get("BitsPerComponent")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())
            .unwrap_or(8);
        if bpc != 8 {
            return None;
        }
        let decoded = self.file.decode_stream_bytes(&dict, &raw).ok()?;
        let expected = (mw as usize).checked_mul(mh as usize)?;
        if decoded.len() != expected {
            return None;
        }
        let decode_range = dict
            .get("Decode")
            .and_then(|o| self.resolve_numbers(o))
            .filter(|v| v.len() >= 2)
            .map(|v| (v[0], v[1]));
        let mut alpha: Vec<u8> = match decode_range {
            Some((d0, d1)) => decoded
                .iter()
                .map(|&v| {
                    let t = f64::from(v) / 255.0;
                    ((d0 + t * (d1 - d0)).clamp(0.0, 1.0) * 255.0).round() as u8
                })
                .collect(),
            None => decoded,
        };
        if mw != target_w || mh != target_h {
            let mut resized = Vec::with_capacity((target_w as usize) * (target_h as usize));
            for y in 0..target_h {
                let sy = ((u64::from(y) * u64::from(mh)) / u64::from(target_h)) as usize;
                for x in 0..target_w {
                    let sx = ((u64::from(x) * u64::from(mw)) / u64::from(target_w)) as usize;
                    resized.push(alpha[sy * (mw as usize) + sx]);
                }
            }
            alpha = resized;
        }
        let matte = dict
            .get("Matte")
            .and_then(|o| self.resolve_numbers(o))
            .and_then(|v| match v.as_slice() {
                [r, g, b] => Some([clamp_unit(*r), clamp_unit(*g), clamp_unit(*b)]),
                [gray] => Some([clamp_unit(*gray); 3]),
                _ => None,
            });
        Some((alpha, matte))
    }

    fn apply_smask_and_matte(rgba: &mut [u8], alpha: &[u8], matte: Option<[f64; 3]>) {
        for (px, &a) in rgba.chunks_exact_mut(4).zip(alpha.iter()) {
            if let Some(m) = matte {
                if a == 0 {
                    px[0] = 0;
                    px[1] = 0;
                    px[2] = 0;
                } else if a < 255 {
                    let af = f64::from(a) / 255.0;
                    for c in 0..3 {
                        let encoded = f64::from(px[c]) / 255.0;
                        let unpremul = m[c] + (encoded - m[c]) / af;
                        px[c] = (unpremul.clamp(0.0, 1.0) * 255.0).round() as u8;
                    }
                }
            }
            px[3] = a;
        }
    }

    /// Validate a `DCTDecode` JPEG stream fail-closed before embedding.
    /// Returns `Ok(Some(rgba8))` when `/SMask` requires compositing to PNG, or
    /// `Ok(None)` when the validated raw JPEG can pass through untouched.
    fn validate_dct_jpeg(data: &[u8], need_rgba: bool) -> Result<Option<image::RgbaImage>, String> {
        use image::ImageDecoder;
        if data.len() > MAX_DCT_BYTES || !data.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Err("Invalid DCTDecode JPEG payload".into());
        }
        if let Some(linear) = crate::image_color::decode_cmyk_icc_jpeg(
            data,
            ColorSettings::default(),
            8192,
            8192,
            128 * 1024 * 1024,
            |w, h| {
                if u64::from(w) * u64::from(h) > 16_777_216 {
                    Err("JPEG exceeds pixel budget".into())
                } else {
                    Ok(())
                }
            },
        )? {
            if !need_rgba {
                return Ok(None);
            }
            let settings = ColorSettings::default();
            let transform = settings.prepare_from_working(crate::color::ColorSpace::Srgb);
            let mut out = image::RgbaImage::new(linear.width(), linear.height());
            for (dst, src) in out.pixels_mut().zip(linear.pixels()) {
                let rgb =
                    transform.apply([f64::from(src[0]), f64::from(src[1]), f64::from(src[2])]);
                for ch in 0..3 {
                    dst[ch] = (rgb[ch].clamp(0., 1.) * 255.).round_ties_even() as u8;
                }
                dst[3] = 255;
            }
            return Ok(Some(out));
        }
        let mut reader =
            image::ImageReader::with_format(std::io::Cursor::new(data), image::ImageFormat::Jpeg);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(8192);
        limits.max_image_height = Some(8192);
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
        let (w, h) = decoder.dimensions();
        if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 16_777_216 {
            return Err("JPEG dimensions exceed limits".into());
        }
        let profile = crate::image_color::icc(&mut decoder)?;
        let orientation = crate::image_color::orientation(&mut decoder)?;
        let mut decoded = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
        if let Some(icc) = profile.as_deref() {
            // Verify ICC profile is admissible so rendering won't fail later.
            let _ = crate::image_color::WorkingTransform::new(
                ColorSettings::default(),
                None,
                Some(icc),
            )?;
        }
        if !need_rgba {
            return Ok(None);
        }
        decoded.apply_orientation(orientation);
        if let Some(icc) = profile.as_deref() {
            let mut img = decoded.into_rgba32f();
            crate::image_color::to_sdr(&mut img, None, Some(icc))?;
            let mut out = image::RgbaImage::new(img.width(), img.height());
            for (dst, src) in out.pixels_mut().zip(img.pixels()) {
                for ch in 0..3 {
                    dst[ch] = (f64::from(src[ch].clamp(0., 1.)) * 255.).round_ties_even() as u8;
                }
                dst[3] = 255;
            }
            Ok(Some(out))
        } else {
            Ok(Some(decoded.into_rgba8()))
        }
    }

    fn draw_image_xobject(&mut self, dict: &Obj, data: &[u8]) -> Result<(), String> {
        let width = dict
            .get("Width")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer());
        let height = dict
            .get("Height")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer());
        let (Some(width), Some(height)) = (width, height) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        if width <= 0
            || height <= 0
            || (width as u64)
                .checked_mul(height as u64)
                .is_none_or(|pixels| pixels > 16_777_216)
        {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        let (img_w, img_h) = (width as u32, height as u32);
        let smask = if let Some(smask_obj) = dict.get("SMask").cloned() {
            let resolved = self.file.resolve(&smask_obj).ok();
            if resolved
                .as_ref()
                .is_some_and(|o| matches!(o, Obj::Null) || o.is_name("None"))
            {
                None
            } else {
                match self.decode_smask_alpha(&smask_obj, img_w, img_h) {
                    Some(mask) => Some(mask),
                    None => {
                        self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                        None
                    }
                }
            }
        } else {
            None
        };
        if dict.get("Mask").is_some()
            || dict
                .get("ImageMask")
                .and_then(|o| self.file.resolve(o).ok())
                .is_some_and(|o| matches!(o, Obj::Bool(true)))
        {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
        }
        let Some(filter) = self.resolve_filter_names(dict) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let uri = match filter.as_slice() {
            [single] if single == "DCTDecode" => {
                match Self::validate_dct_jpeg(data, smask.is_some()) {
                    Ok(Some(mut rgba_img)) => {
                        if let Some((alpha, matte)) = smask {
                            if rgba_img.width() == img_w && rgba_img.height() == img_h {
                                Self::apply_smask_and_matte(rgba_img.as_mut(), &alpha, matte);
                            } else {
                                self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                            }
                        }
                        encode_rgba(rgba_img.width(), rgba_img.height(), rgba_img.as_raw())
                            .ok()
                            .map(|png| data_uri("image/png", &png))
                    }
                    Ok(None) => Some(data_uri("image/jpeg", data)),
                    Err(_) => None,
                }
            }
            [] => self.raw_or_flate_image_uri(dict, data, img_w, img_h, smask),
            [single] if single == "FlateDecode" => {
                self.raw_or_flate_image_uri(dict, data, img_w, img_h, smask)
            }
            _ => None, // other filters are skipped
        };
        let Some(uri) = uri else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        // The top image row starts at the top of the PDF image unit square.
        // Keep its axes through page rotation, reflections and image CTMs.
        let total = self
            .flip
            .concat(self.state.ctm)
            .concat(Transform([1., 0., 0., -1., 0., 1.]));
        if total
            .0
            .iter()
            .any(|n| !n.is_finite() || n.abs() > SCENE_LIMIT)
        {
            return Err("non-finite pdf transform".into());
        }
        if total.inverse().is_err() {
            return Ok(());
        }
        let node_w = total.0[0].hypot(total.0[1]).max(1e-3);
        let node_h = total.0[2].hypot(total.0[3]).max(1e-3);
        let node_rect = if total.0[1].abs() <= 1e-6 && total.0[2].abs() <= 1e-6 {
            let p0 = total.point(Point::new(0., 0.));
            let p1 = total.point(Point::new(1., 1.));
            Some([
                p0.x.min(p1.x),
                p0.y.min(p1.y),
                p0.x.max(p1.x),
                p0.y.max(p1.y),
            ])
        } else {
            None
        };
        let id = self.builder.fresh_id()?;
        let mut node = crate::facet::sample_node(&id, "rectangle");
        node.name = "image".into();
        node.width = node_w;
        node.height = node_h;
        node.opacity = clamp_unit(self.state.fill_alpha);
        node.blend = self.state.blend_mode.into();
        node.transform = total.concat(Transform([1. / node_w, 0., 0., 1. / node_h, 0., 0.]));
        node.fills.push(Paint {
            image: Some(uri.into()),
            fit: "stretch".into(),
            ..Paint::blank("image")
        });
        self.builder.nodes.insert(id.clone(), node);
        let clips = self.state.clips.clone();
        self.append_node(id, &clips, node_rect)?;
        Ok(())
    }

    /// Uncompressed or FlateDecode (including PNG predictors 10..=15) 8-bit
    /// DeviceRGB/DeviceGray/DeviceCMYK (or ICCBased) + optional `/SMask` → PNG data URI.
    fn raw_or_flate_image_uri(
        &mut self,
        dict: &Obj,
        raw: &[u8],
        width: u32,
        height: u32,
        smask: Option<(Vec<u8>, Option<[f64; 3]>)>,
    ) -> Option<String> {
        let bits = dict
            .get("BitsPerComponent")
            .and_then(|o| self.file.resolve(o).ok())
            .and_then(|o| o.integer())?;
        let space = dict.get("ColorSpace").cloned()?;
        let resolved = self.file.resolve(&space).ok()?;
        // Indexed palette image: [/Indexed base hival lookup] (1, 2, 4, or 8 bpc).
        if let Obj::Array(items) = &resolved
            && items
                .first()
                .is_some_and(|o| o.is_name("Indexed") || o.is_name("I"))
            && items.len() >= 4
        {
            if !matches!(bits, 1 | 2 | 4 | 8) {
                return None;
            }
            let base_space = self.resolve_color_space(&items[1]);
            let base_components = match &base_space {
                Space::Gray => 1usize,
                Space::Rgb => 3usize,
                Space::Cmyk => 4usize,
                Space::Tint(t) => t.components,
                _ => return None,
            };
            let hival_i = self.file.resolve(&items[2]).ok()?.integer()?;
            if !(0..=255).contains(&hival_i) {
                return None;
            }
            let hival = hival_i as usize;
            let lookup: Vec<u8> = match &items[3] {
                Obj::Str(bytes) => bytes.clone(),
                other => {
                    if let Some((num, _)) = other.reference() {
                        self.file.decoded_stream(num).ok()?.1.to_vec()
                    } else if let Ok(Obj::Str(bytes)) = self.file.resolve(other) {
                        bytes
                    } else {
                        return None;
                    }
                }
            };
            let required_lookup = (hival + 1).checked_mul(base_components)?;
            if lookup.len() < required_lookup {
                return None;
            }
            let decoded = self.file.decode_stream_bytes(dict, raw).ok()?;
            let bpc = bits as usize;
            let row_bytes = (width as usize).checked_mul(bpc)?.div_ceil(8);
            let expected = row_bytes.checked_mul(height as usize)?;
            if decoded.len() < expected {
                return None;
            }
            let decode_arr = dict
                .get("Decode")
                .and_then(|o| self.resolve_numbers(o))
                .filter(|v| v.len() == 2);
            let max_code = ((1u32 << bpc) - 1) as f64;
            let mut palette_rgb = Vec::with_capacity(hival + 1);
            for i in 0..=hival {
                let slice = &lookup[i * base_components..(i + 1) * base_components];
                let norm: Vec<f64> = slice.iter().map(|&b| f64::from(b) / 255.0).collect();
                let rgb = self.color_from_space(&base_space, &norm)?;
                palette_rgb.push([
                    (clamp_unit(rgb[0]) * 255.0).round() as u8,
                    (clamp_unit(rgb[1]) * 255.0).round() as u8,
                    (clamp_unit(rgb[2]) * 255.0).round() as u8,
                ]);
            }
            let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);
            let mask_val = (1u8 << bpc).wrapping_sub(1);
            for row in 0..(height as usize) {
                let row_slice = &decoded[row * row_bytes..(row + 1) * row_bytes];
                for col in 0..(width as usize) {
                    let bit_pos = col * bpc;
                    let byte = row_slice[bit_pos / 8];
                    let shift = 8 - bpc - (bit_pos % 8);
                    let raw_idx = ((byte >> shift) & mask_val) as usize;
                    let idx = match &decode_arr {
                        Some(d) => {
                            let v = d[0] + (raw_idx as f64 / max_code) * (d[1] - d[0]);
                            (v.round().max(0.) as usize).min(hival)
                        }
                        None => raw_idx.min(hival),
                    };
                    let rgb = palette_rgb[idx];
                    rgba.extend_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
                }
            }
            if let Some((alpha, matte)) = smask {
                Self::apply_smask_and_matte(&mut rgba, &alpha, matte);
            }
            let png = encode_rgba(width, height, &rgba).ok()?;
            return Some(data_uri("image/png", &png));
        }
        if bits != 8 {
            return None;
        }
        let components = match &resolved {
            Obj::Name(n) => match n.as_str() {
                "DeviceRGB" | "CalRGB" | "RGB" => 3,
                "DeviceGray" | "CalGray" | "G" => 1,
                "DeviceCMYK" | "CMYK" => 4,
                _ => return None,
            },
            Obj::Array(items) if items.first().is_some_and(|o| o.is_name("ICCBased")) => {
                let inner = items.get(1).cloned()?;
                let profile = self.file.resolve(&inner).ok()?;
                match profile
                    .get("N")
                    .and_then(|o| self.file.resolve(o).ok())
                    .and_then(|o| o.integer())
                {
                    Some(3) => 3,
                    Some(1) => 1,
                    Some(4) => 4,
                    _ => return None,
                }
            }
            _ => return None,
        };
        let decoded = self.file.decode_stream_bytes(dict, raw).ok()?;
        let expected = (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(components)?;
        if decoded.len() != expected {
            return None;
        }
        let decode_arr = dict
            .get("Decode")
            .and_then(|o| self.resolve_numbers(o))
            .filter(|v| v.len() == components * 2);
        let map_sample = |ch: usize, raw_byte: u8| -> f64 {
            let t = f64::from(raw_byte) / 255.0;
            match &decode_arr {
                Some(d) => (d[ch * 2] + t * (d[ch * 2 + 1] - d[ch * 2])).clamp(0.0, 1.0),
                None => t,
            }
        };
        let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);
        match components {
            3 => {
                for pixel in decoded.chunks_exact(3) {
                    if decode_arr.is_some() {
                        rgba.extend_from_slice(&[
                            (map_sample(0, pixel[0]) * 255.0).round() as u8,
                            (map_sample(1, pixel[1]) * 255.0).round() as u8,
                            (map_sample(2, pixel[2]) * 255.0).round() as u8,
                            255,
                        ]);
                    } else {
                        rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
                    }
                }
            }
            1 => {
                for &gray in &decoded {
                    let g = if decode_arr.is_some() {
                        (map_sample(0, gray) * 255.0).round() as u8
                    } else {
                        gray
                    };
                    rgba.extend_from_slice(&[g, g, g, 255]);
                }
            }
            4 => {
                for pixel in decoded.chunks_exact(4) {
                    let rgb = rgb_from_cmyk(
                        map_sample(0, pixel[0]),
                        map_sample(1, pixel[1]),
                        map_sample(2, pixel[2]),
                        map_sample(3, pixel[3]),
                    );
                    rgba.extend_from_slice(&[
                        (rgb[0] * 255.0).round() as u8,
                        (rgb[1] * 255.0).round() as u8,
                        (rgb[2] * 255.0).round() as u8,
                        255,
                    ]);
                }
            }
            _ => return None,
        }
        if let Some((alpha, matte)) = smask {
            Self::apply_smask_and_matte(&mut rgba, &alpha, matte);
        }
        let png = encode_rgba(width, height, &rgba).ok()?;
        Some(data_uri("image/png", &png))
    }

    fn resolve_annot_color(&mut self, obj: &Obj) -> Option<Option<[f64; 3]>> {
        let nums = self.resolve_numbers(obj)?;
        match nums.len() {
            0 => Some(None),
            1 => Some(Some(rgb_from_gray(clamp_unit(nums[0])))),
            3 => Some(Some([
                clamp_unit(nums[0]),
                clamp_unit(nums[1]),
                clamp_unit(nums[2]),
            ])),
            4 => Some(Some(rgb_from_cmyk(nums[0], nums[1], nums[2], nums[3]))),
            _ => None,
        }
    }

    fn resolve_annot_normal_appearance(&mut self, annot: &Obj) -> Option<(u32, Obj)> {
        let ap_obj = annot.get("AP")?.clone();
        let ap_dict = self.file.resolve(&ap_obj).ok()?;
        let n_entry = ap_dict.get("N")?.clone();
        let stream_ref = if let Some((num, _)) = n_entry.reference() {
            let object = self.file.object(num).ok()?;
            match &*object {
                PdfObject::Stream { dict, .. } => return Some((num, dict.clone())),
                PdfObject::Plain(state_dict) => {
                    let state_name = annot
                        .get("AS")
                        .and_then(|o| self.file.resolve(o).ok())
                        .and_then(|o| o.name().map(str::to_string))?;
                    if state_name == "Off" {
                        return None;
                    }
                    state_dict.get(&state_name)?.reference()?
                }
            }
        } else if let Obj::Dict(_) = &n_entry {
            let state_name = annot
                .get("AS")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.name().map(str::to_string))?;
            if state_name == "Off" {
                return None;
            }
            n_entry.get(&state_name)?.reference()?
        } else {
            return None;
        };
        let object = self.file.object(stream_ref.0).ok()?;
        match &*object {
            PdfObject::Stream { dict, .. } => Some((stream_ref.0, dict.clone())),
            _ => None,
        }
    }

    fn render_annotations(&mut self, annots: &[Obj]) -> Result<(), String> {
        if annots.is_empty() {
            return Ok(());
        }
        self.flush_pending_text()?;
        let limit = annots.len().min(MAX_PAGE_ANNOTS);
        if annots.len() > MAX_PAGE_ANNOTS {
            self.builder.warnings.insert(ANNOTATIONS_UNSUPPORTED);
        }
        for annot_ref in &annots[..limit] {
            let Ok(annot) = self.file.resolve(annot_ref) else {
                continue;
            };
            if !matches!(annot, Obj::Dict(_)) {
                continue;
            }
            let flags = annot
                .get("F")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.integer())
                .unwrap_or(0);
            // ISO 32000-1 Table 165: bit 2 = Hidden, bit 6 = NoView.
            if (flags & 2) != 0 || (flags & 32) != 0 {
                continue;
            }
            let subtype = annot
                .get("Subtype")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.name().map(str::to_string));
            let rect = annot
                .get("Rect")
                .and_then(|o| self.resolve_numbers(o))
                .filter(|v| v.len() == 4)
                .map(|v| {
                    [
                        v[0].min(v[2]),
                        v[1].min(v[3]),
                        v[0].max(v[2]),
                        v[1].max(v[3]),
                    ]
                });
            let ca = annot
                .get("CA")
                .and_then(|o| self.file.resolve(o).ok())
                .and_then(|o| o.number())
                .map(clamp_unit)
                .unwrap_or(1.);

            // 1. Prefer explicit Normal appearance stream (/AP /N) when present.
            if let Some((ap_num, ap_dict)) = self.resolve_annot_normal_appearance(&annot) {
                let Some(rect) = rect else {
                    continue;
                };
                if rect[2] - rect[0] <= 1e-6 || rect[3] - rect[1] <= 1e-6 {
                    continue;
                }
                let ap_bbox = ap_dict
                    .get("BBox")
                    .and_then(|o| self.resolve_numbers(o))
                    .filter(|v| v.len() == 4)
                    .map(|v| {
                        [
                            v[0].min(v[2]),
                            v[1].min(v[3]),
                            v[0].max(v[2]),
                            v[1].max(v[3]),
                        ]
                    });
                let ap_matrix = ap_dict
                    .get("Matrix")
                    .and_then(|o| self.resolve_numbers(o))
                    .filter(|v| v.len() == 6)
                    .map(|v| Transform([v[0], v[1], v[2], v[3], v[4], v[5]]))
                    .unwrap_or_default();
                let placement = if let Some(b) = ap_bbox {
                    let corners = [
                        ap_matrix.point(Point::new(b[0], b[1])),
                        ap_matrix.point(Point::new(b[2], b[1])),
                        ap_matrix.point(Point::new(b[2], b[3])),
                        ap_matrix.point(Point::new(b[0], b[3])),
                    ];
                    let ax0 = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
                    let ay0 = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
                    let ax1 = corners
                        .iter()
                        .map(|p| p.x)
                        .fold(f64::NEG_INFINITY, f64::max);
                    let ay1 = corners
                        .iter()
                        .map(|p| p.y)
                        .fold(f64::NEG_INFINITY, f64::max);
                    let aw = ax1 - ax0;
                    let ah = ay1 - ay0;
                    if aw.is_finite() && ah.is_finite() && aw > 1e-6 && ah > 1e-6 {
                        let sx = (rect[2] - rect[0]) / aw;
                        let sy = (rect[3] - rect[1]) / ah;
                        Transform([sx, 0., 0., sy, rect[0] - ax0 * sx, rect[1] - ay0 * sy])
                    } else {
                        continue;
                    }
                } else {
                    Transform([1., 0., 0., 1., rect[0], rect[1]])
                };
                let saved_state = self.state.clone();
                let saved_pattern_base = self.pattern_base_ctm;
                self.state = GraphicsState::default();
                self.state.ctm = placement;
                self.state.fill_alpha = ca;
                self.state.stroke_alpha = ca;
                self.pattern_base_ctm = placement;
                let res = self.draw_form_xobject(ap_num, &ap_dict);
                self.state = saved_state;
                self.pattern_base_ctm = saved_pattern_base;
                res?;
                continue;
            }

            // If /AP /N is a state dict whose active /AS is /Off, the widget is invisible.
            if annot.get("AP").is_some()
                && annot
                    .get("AS")
                    .and_then(|o| self.file.resolve(o).ok())
                    .is_some_and(|o| o.is_name("Off"))
            {
                continue;
            }

            // 2. Synthesize standard markup annotations without /AP streams.
            match subtype.as_deref() {
                Some("Popup") => continue,
                Some("Link") => {
                    let has_visible_border = annot
                        .get("BS")
                        .and_then(|o| self.file.resolve(o).ok())
                        .and_then(|d| d.get("W").and_then(Obj::number))
                        .is_some_and(|w| w > 0.)
                        || annot
                            .get("Border")
                            .and_then(|o| self.resolve_numbers(o))
                            .and_then(|v| v.get(2).copied())
                            .is_some_and(|w| w > 0.);
                    if has_visible_border {
                        self.builder.warnings.insert(ANNOTATIONS_UNSUPPORTED);
                    }
                    continue;
                }
                Some("Highlight") => {
                    if ca <= 0. {
                        continue;
                    }
                    let color = match annot.get("C").cloned() {
                        Some(c_obj) => match self.resolve_annot_color(&c_obj) {
                            Some(Some(rgb)) => rgb,
                            Some(None) => continue, // explicitly transparent
                            None => [1., 1., 0.],
                        },
                        None => [1., 1., 0.],
                    };
                    let mut subpaths = Vec::new();
                    if let Some(qp_obj) = annot.get("QuadPoints")
                        && let Some(qp) = self.resolve_numbers(qp_obj)
                    {
                        for quad in qp.chunks_exact(8) {
                            let ordered = order_quad_points([
                                Point::new(quad[0], quad[1]),
                                Point::new(quad[2], quad[3]),
                                Point::new(quad[4], quad[5]),
                                Point::new(quad[6], quad[7]),
                            ]);
                            subpaths.push(Subpath {
                                start: ordered[0],
                                segments: vec![
                                    Segment::Line(ordered[1]),
                                    Segment::Line(ordered[2]),
                                    Segment::Line(ordered[3]),
                                ],
                                closed: true,
                            });
                        }
                    }
                    if subpaths.is_empty()
                        && let Some(r) = rect
                        && r[2] - r[0] > 1e-6
                        && r[3] - r[1] > 1e-6
                    {
                        subpaths.push(Subpath {
                            start: Point::new(r[0], r[1]),
                            segments: vec![
                                Segment::Line(Point::new(r[2], r[1])),
                                Segment::Line(Point::new(r[2], r[3])),
                                Segment::Line(Point::new(r[0], r[3])),
                            ],
                            closed: true,
                        });
                    }
                    if subpaths.is_empty() {
                        continue;
                    }
                    let saved_state = self.state.clone();
                    let before_len = self.children.len();
                    self.state = GraphicsState::default();
                    self.state.fill = color;
                    self.state.fill_alpha = ca;
                    self.state.blend_mode = "multiply";
                    let res = self.emit_path_subpaths(
                        subpaths,
                        PaintOp {
                            fill: true,
                            stroke: false,
                            close: true,
                            evenodd: false,
                        },
                    );
                    self.state = saved_state;
                    res?;
                    for child_id in &self.children[before_len..] {
                        if let Some(node) = self.builder.nodes.get_mut(child_id) {
                            node.name = "annotation-highlight".into();
                        }
                    }
                }
                Some(kind @ ("Underline" | "StrikeOut")) => {
                    if ca <= 0. {
                        continue;
                    }
                    let color = match annot.get("C").cloned() {
                        Some(c_obj) => match self.resolve_annot_color(&c_obj) {
                            Some(Some(rgb)) => rgb,
                            Some(None) => continue,
                            None => [0., 0., 0.],
                        },
                        None => [0., 0., 0.],
                    };
                    let mut subpaths = Vec::new();
                    let mut stroke_w = 1.0_f64;
                    if let Some(qp_obj) = annot.get("QuadPoints")
                        && let Some(qp) = self.resolve_numbers(qp_obj)
                    {
                        for quad in qp.chunks_exact(8) {
                            let p0 = Point::new(quad[0], quad[1]);
                            let p1 = Point::new(quad[2], quad[3]);
                            let p2 = Point::new(quad[4], quad[5]);
                            let p3 = Point::new(quad[6], quad[7]);
                            let h = (p0 - p2).length().max((p1 - p3).length());
                            stroke_w = (h * 0.07).max(0.75);
                            let (a, b) = if kind == "Underline" {
                                (
                                    Point::new(
                                        p2.x + (p0.x - p2.x) * 0.12,
                                        p2.y + (p0.y - p2.y) * 0.12,
                                    ),
                                    Point::new(
                                        p3.x + (p1.x - p3.x) * 0.12,
                                        p3.y + (p1.y - p3.y) * 0.12,
                                    ),
                                )
                            } else {
                                (
                                    Point::new((p0.x + p2.x) * 0.5, (p0.y + p2.y) * 0.5),
                                    Point::new((p1.x + p3.x) * 0.5, (p1.y + p3.y) * 0.5),
                                )
                            };
                            subpaths.push(Subpath {
                                start: a,
                                segments: vec![Segment::Line(b)],
                                closed: false,
                            });
                        }
                    } else if let Some(r) = rect
                        && r[2] - r[0] > 1e-6
                        && r[3] - r[1] > 1e-6
                    {
                        let h = r[3] - r[1];
                        stroke_w = (h * 0.07).max(0.75);
                        let y = if kind == "Underline" {
                            r[1] + h * 0.12
                        } else {
                            (r[1] + r[3]) * 0.5
                        };
                        subpaths.push(Subpath {
                            start: Point::new(r[0], y),
                            segments: vec![Segment::Line(Point::new(r[2], y))],
                            closed: false,
                        });
                    }
                    if subpaths.is_empty() {
                        continue;
                    }
                    let saved_state = self.state.clone();
                    let before_len = self.children.len();
                    self.state = GraphicsState::default();
                    self.state.stroke = color;
                    self.state.stroke_alpha = ca;
                    self.state.line_width = stroke_w;
                    let res = self.emit_path_subpaths(
                        subpaths,
                        PaintOp {
                            fill: false,
                            stroke: true,
                            close: false,
                            evenodd: false,
                        },
                    );
                    self.state = saved_state;
                    res?;
                    let name = if kind == "Underline" {
                        "annotation-underline"
                    } else {
                        "annotation-strikeout"
                    };
                    for child_id in &self.children[before_len..] {
                        if let Some(node) = self.builder.nodes.get_mut(child_id) {
                            node.name = name.into();
                        }
                    }
                }
                _ => {
                    if rect.is_some_and(|r| r[2] - r[0] > 1e-6 && r[3] - r[1] > 1e-6) {
                        self.builder.warnings.insert(ANNOTATIONS_UNSUPPORTED);
                    }
                }
            }
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// document assembly
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
pub struct PdfImportReport {
    pub document: Document,
    pub warnings: Vec<&'static str>,
}

fn viewport(spec: &PageSpec, media: [f64; 4]) -> Result<(f64, f64, Transform), String> {
    let crop = spec.geometry.crop.unwrap_or(media);
    let [left, bottom, right, top] = [
        crop[0].max(media[0]),
        crop[1].max(media[1]),
        crop[2].min(media[2]),
        crop[3].min(media[3]),
    ];
    let width = right - left;
    let height = top - bottom;
    let (width, height, flip) = match spec.geometry.rotation.rem_euclid(360) {
        0 => (width, height, [1., 0., 0., -1., -left, top]),
        90 => (height, width, [0., 1., 1., 0., -bottom, -left]),
        180 => (width, height, [-1., 0., 0., 1., right, -bottom]),
        270 => (height, width, [0., -1., -1., 0., top, right]),
        _ => return Err("invalid pdf page rotation".into()),
    };
    let width = width * spec.unit;
    let height = height * spec.unit;
    let flip = flip.map(|value| value * spec.unit);
    if width <= 0.
        || height <= 0.
        || width > SCENE_LIMIT
        || height > SCENE_LIMIT
        || flip.iter().any(|value| value.abs() > SCENE_LIMIT)
    {
        return Err("pdf page viewport exceeds scene limits or is empty".into());
    }
    Ok((width, height, Transform(flip)))
}

/// Import the supported PDF content and report conversion limits to the caller.
pub fn import_pdf(bytes: &[u8]) -> Result<Document, String> {
    import_pdf_report(bytes).map(|report| report.document)
}

pub fn import_pdf_report(bytes: &[u8]) -> Result<PdfImportReport, String> {
    let mut file = PdfFile::new(bytes)?;
    let specs = file.pages()?;
    let version = file.version();
    let mut builder = Builder::default();
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 4,
        color_management: None,
        raster_profile: None,
        id: "imported-pdf".into(),
        name: format!("Imported from PDF {version}"),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let mut metadata = serde_json::Map::new();
    for (index, spec) in specs.iter().enumerate() {
        let page_name = format!("Page {}", index + 1);
        let media = spec.geometry.media.ok_or("pdf page missing media box")?;
        let (width, height, flip) = viewport(spec, media)?;
        let mut children = Vec::new();
        {
            let mut runner = Runner::new(
                &mut file,
                spec.resources.clone(),
                flip,
                (width, height),
                &mut builder,
                &mut children,
            );
            for content in &spec.contents {
                runner.run_stream(*content)?;
            }
            runner.flush_pending_text()?;
            runner.render_annotations(&spec.annots)?;
        }
        let frame_id = builder.fresh_id()?;
        let mut frame = crate::facet::sample_node(&frame_id, "frame");
        frame.name = page_name.clone();
        frame.width = width;
        frame.height = height;
        frame.children = children;
        frame.clip = true;
        frame.fills.push(solid_paint([1.; 3], 1.));
        builder.nodes.insert(frame_id.clone(), frame);
        let boxes = serde_json::json!({
            "mediaBox": media,
            "cropBox": spec.geometry.crop,
            "rotate": spec.geometry.rotation,
            "userUnit": spec.unit,
        });
        metadata.insert(
            frame_id.clone(),
            serde_json::json!({
                "bindings": { "pdfPageBoxes": boxes.to_string() },
            }),
        );
        doc.pages.push(Page {
            guides: vec![],
            variable_modes: Default::default(),
            id: format!("pdf-page-{}", index + 1),
            name: page_name,
            children: vec![frame_id],
            background: "#ffffff".into(),
        });
    }
    doc.nodes = builder.nodes.into();
    if !builder.font_resources.is_empty() {
        doc.fonts = builder.font_resources;
    }
    doc.design_system = Some(crate::design_system::DesignSystem {
        sketch_containers: BTreeMap::from([("nodeMetadata".into(), metadata.into())]),
        ..Default::default()
    });
    doc.validate()?;
    Ok(PdfImportReport {
        document: doc,
        warnings: builder.warnings.into_iter().collect(),
    })
}

#[cfg(test)]
mod r10_pdf_import_tests {
    use super::*;

    fn assemble_pdf(objects: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");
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
    fn indirect_extgstate_and_xobject_resource_dicts_import_opacity_and_image() {
        let content = b"/GS0 gs 1 0 0 rg 10 10 30 30 re f q 20 0 0 20 50 50 cm /Im0 Do Q\n";
        let raw_rgb = vec![255u8, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
        let flate_rgb = miniz_oxide::deflate::compress_to_vec_zlib(&raw_rgb, 6);
        let mut img_obj = format!(
            "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n",
            flate_rgb.len()
        )
        .into_bytes();
        img_obj.extend_from_slice(&flate_rgb);
        img_obj.extend_from_slice(b"\nendstream");

        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources 4 0 R /Contents 5 0 R >>".to_vec(),
            b"<< /ExtGState 6 0 R /XObject 7 0 R >>".to_vec(),
            format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), std::str::from_utf8(content).unwrap()).into_bytes(),
            b"<< /GS0 8 0 R >>".to_vec(),
            b"<< /Im0 9 0 R >>".to_vec(),
            b"<< /ca 0.5 >>".to_vec(),
            img_obj,
        ]);
        let doc = import_pdf(&pdf).unwrap();
        let page = &doc.nodes[&doc.pages[0].children[0]];
        assert_eq!(
            page.children.len(),
            2,
            "expected both vector path and image XObject"
        );
        let path_node = &doc.nodes[&page.children[0]];
        assert!(
            (path_node.opacity - 0.5).abs() < 1e-6,
            "opacity={}",
            path_node.opacity
        );
        let img_node = &doc.nodes[&page.children[1]];
        assert_eq!(img_node.fills[0].kind, "image");
        assert!(
            img_node.fills[0]
                .image
                .as_deref()
                .unwrap_or("")
                .starts_with("data:image/png;base64,")
        );
    }

    #[test]
    fn deep_graphics_state_stack_fails_closed() {
        let mut content = String::new();
        for _ in 0..300 {
            content.push_str("q ");
        }
        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>".to_vec(),
            format!(
                "<< /Length {} >>\nstream\n{content}\nendstream",
                content.len()
            )
            .into_bytes(),
        ]);
        let err = import_pdf(&pdf).unwrap_err();
        assert!(err.contains("graphics state stack too deep"), "{err}");
    }

    #[test]
    fn r5_4575_combined_fill_stroke_preserves_independent_ca_and_ca_opacities() {
        let content = b"/GS1 gs 1 0 0 rg 0 0 1 RG 4 w 0 0 100 100 re B\n";
        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>".to_vec(),
            b"<< /ExtGState << /GS1 6 0 R >> >>".to_vec(),
            format!(
                "<< /Length {} >>\nstream\n{}\nendstream",
                content.len(),
                std::str::from_utf8(content).unwrap()
            )
            .into_bytes(),
            b"<< /Type /ExtGState /ca 0.2 /CA 1.0 >>".to_vec(),
        ]);
        let doc = import_pdf(&pdf).unwrap();
        let page = &doc.nodes[&doc.pages[0].children[0]];
        assert_eq!(page.children.len(), 1);
        let vec = &doc.nodes[&page.children[0]];
        assert!(
            (vec.opacity - 1.0).abs() < 1e-6,
            "node opacity={}",
            vec.opacity
        );
        assert!(
            (vec.fills[0].opacity - 0.2).abs() < 1e-6,
            "fill opacity={}",
            vec.fills[0].opacity
        );
        assert!(
            (vec.strokes[0].paint.opacity - 1.0).abs() < 1e-6,
            "stroke opacity={}",
            vec.strokes[0].paint.opacity
        );
    }

    #[test]
    fn r5_4575_tj_array_preserves_word_space_between_words() {
        let content = b"BT /F1 12 Tf 10 150 Td [(Hello) -280 (World)] TJ ET\n";
        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>".to_vec(),
            b"<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>".to_vec(),
            format!(
                "<< /Length {} >>\nstream\n{}\nendstream",
                content.len(),
                std::str::from_utf8(content).unwrap()
            )
            .into_bytes(),
        ]);
        let doc = import_pdf(&pdf).unwrap();
        let page = &doc.nodes[&doc.pages[0].children[0]];
        let text_node = &doc.nodes[&page.children[0]];
        assert_eq!(text_node.text, "Hello World");
    }

    #[test]
    fn r5_4575_indexed_image_and_separation_devicen_colors_import_accurately() {
        // Separation spot color (green) + DeviceN Type 4 PS tintTransform (blue) + Indexed 2x1 image (red, yellow).
        let content = b"/CS1 cs 1 scn 0 0 40 40 re f /CS2 cs 0.5 1.0 scn 50 0 40 40 re f q 20 0 0 20 100 0 cm /ImIdx Do Q\n";
        let ps_fn = b"{ exch pop 0 0 3 -1 roll }";
        let img_data = vec![0u8, 1u8];
        let mut img_obj = format!(
            "<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace [/Indexed /DeviceRGB 1 <FF0000FFFF00>] /BitsPerComponent 8 /Length {} >>\nstream\n",
            img_data.len()
        )
        .into_bytes();
        img_obj.extend_from_slice(&img_data);
        img_obj.extend_from_slice(b"\nendstream");

        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>".to_vec(),
            b"<< /ColorSpace << /CS1 6 0 R /CS2 7 0 R >> /XObject << /ImIdx 9 0 R >> >>".to_vec(),
            format!(
                "<< /Length {} >>\nstream\n{}\nendstream",
                content.len(),
                std::str::from_utf8(content).unwrap()
            )
            .into_bytes(),
            b"[/Separation /SpotGreen /DeviceRGB << /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0 1 0] /N 1 >>]".to_vec(),
            b"[/DeviceN [/Cyan /SpotBlue] /DeviceRGB 8 0 R]".to_vec(),
            format!(
                "<< /FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1] /Length {} >>\nstream\n{}\nendstream",
                ps_fn.len(),
                std::str::from_utf8(ps_fn).unwrap()
            )
            .into_bytes(),
            img_obj,
        ]);
        let doc = import_pdf(&pdf).unwrap();
        let page = &doc.nodes[&doc.pages[0].children[0]];
        assert_eq!(
            page.children.len(),
            3,
            "expected separation rect, devicen rect, and indexed image"
        );
        assert_eq!(doc.nodes[&page.children[0]].fills[0].color, "#00ff00");
        assert_eq!(doc.nodes[&page.children[1]].fills[0].color, "#0000ff");
        let img = &doc.nodes[&page.children[2]];
        assert_eq!(img.fills[0].kind, "image");
        assert!(
            img.fills[0]
                .image
                .as_deref()
                .unwrap_or("")
                .starts_with("data:image/png;base64,")
        );
    }
}
