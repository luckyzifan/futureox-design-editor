//! Vector PDF import: parse a PDF file's cross-reference structure and page
//! content streams and rebuild editable paths, images and simple text inside
//! a clipped frame for each page. The parser is written in-tree.
//!
//! v1 scope (explicit degradations, never silent masquerades):
//! - filled printable ASCII in standard Helvetica becomes editable text
//!   with the bundled substitute; other text encodings and modes are reported;
//! - W/W* clip paths paired with axial/radial `sh` shadings (FunctionType 2/3)
//!   become editable gradient-filled paths; non-shading clips and other shading
//!   types or form XObjects are skipped with a warning;
//! - ExtGState blend modes and soft masks are dropped; ca/CA map into
//!   node/paint opacity (when ca != CA the higher alpha is clamped);
//! - image XObjects: DCTDecode JPEG passes through as a data URI,
//!   FlateDecode 8-bit DeviceRGB/DeviceGray becomes PNG; anything else
//!   (other filters, CMYK, non-8-bit, SMask) is skipped.
//!
//! Budgets: 64 MB decompressed per stream, 2,000,000 path commands and
//! 40,000 nodes per document — past those the import errors out.
use crate::export::encode_rgba;
use crate::font::{FontResource, Fonts, TextStyle};
use crate::math::{Point, Transform};
use crate::scene::{Document, Edge, MAX_GRADIENT_STOPS, Network, Node, Page, Paint, Stop, Stroke, Vertex};
pub use futureox_design_formats::pdf::is_pdf_file;
use futureox_design_formats::pdf::{
    MAX_STREAM_BYTES, Obj, PageSpec, Parser, PdfFile, PdfObject, SCENE_LIMIT,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const MAX_PATH_COMMANDS: usize = 2_000_000;
const MAX_NODES: u64 = 40_000;
const MAX_GSTATE_DEPTH: usize = 256;
const MAX_OPERANDS: usize = 65_536;
/// Scene networks admit 10,000 vertices / 20,000 edges; chunk with headroom.
const MAX_NETWORK_VERTICES: usize = 8000;

// ---------------------------------------------------------------------------
// content stream interpretation
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum Space {
    Gray,
    Rgb,
    Cmyk,
    Unsupported,
}

#[derive(Clone)]
struct ClipPath {
    subpaths: Vec<Subpath>,
    ctm: Transform,
    evenodd: bool,
}

#[derive(Clone)]
struct GraphicsState {
    ctm: Transform,
    fill: [f64; 3],
    stroke: [f64; 3],
    fill_space: Space,
    stroke_space: Space,
    line_width: f64,
    fill_alpha: f64,
    stroke_alpha: f64,
    text: TextState,
    clip: Option<ClipPath>,
}

impl Default for GraphicsState {
    fn default() -> Self {
        // PDF initial color space is DeviceGray with black paint.
        Self {
            ctm: Transform::default(),
            fill: [0., 0., 0.],
            stroke: [0., 0., 0.],
            fill_space: Space::Gray,
            stroke_space: Space::Gray,
            line_width: 1.,
            fill_alpha: 1.,
            stroke_alpha: 1.,
            text: TextState::default(),
            clip: None,
        }
    }
}

#[derive(Clone)]
struct TextState {
    helvetica: bool,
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
            helvetica: false,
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

fn trailing_numbers(operands: &[Operand], count: usize) -> Option<Vec<f64>> {
    if operands.len() < count {
        return None;
    }
    operands[operands.len() - count..]
        .iter()
        .map(|o| match o {
            Operand::Num(n) => Some(*n),
            _ => None,
        })
        .collect()
}

fn clamp_unit(v: f64) -> f64 {
    v.clamp(0., 1.)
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
        transform: None,
        id: String::new(),
        kind: "solid".into(),
        color: color_hex(color),
        opacity: clamp_unit(opacity),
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

fn data_uri(mime: &str, bytes: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

#[derive(Default)]
struct Builder {
    nodes: BTreeMap<String, Node>,
    next_id: u64,
    commands: usize,
    fonts: Option<Fonts>,
    font_resources: BTreeMap<String, FontResource>,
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

    fn text_fonts(&mut self) -> Result<&Fonts, String> {
        if self.fonts.is_none() {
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

struct Runner<'a, 'f> {
    file: &'f mut PdfFile<'a>,
    resources: Obj,
    /// PDF page space (y-up) → design page space (y-down).
    flip: Transform,
    builder: &'f mut Builder,
    children: &'f mut Vec<String>,
    state: GraphicsState,
    stack: Vec<GraphicsState>,
    text: Option<TextObject>,
    helvetica_fonts: HashMap<String, bool>,
    path: Vec<Subpath>,
    pen: Option<Point>,
    pending_clip: Option<bool>,
}

impl<'a, 'f> Runner<'a, 'f> {
    fn new(
        file: &'f mut PdfFile<'a>,
        resources: Obj,
        flip: Transform,
        builder: &'f mut Builder,
        children: &'f mut Vec<String>,
    ) -> Self {
        Self {
            file,
            resources,
            flip,
            builder,
            children,
            state: GraphicsState::default(),
            stack: Vec::new(),
            text: None,
            helvetica_fonts: HashMap::new(),
            path: Vec::new(),
            pen: None,
            pending_clip: None,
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
        Ok(())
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
                if let Some(state) = self.stack.pop() {
                    self.state = state;
                }
            }
            "cm" => {
                if let Some(n) = trailing_numbers(operands, 6)
                    && n.iter().all(|v| v.is_finite())
                {
                    let m = Transform([n[0], n[1], n[2], n[3], n[4], n[5]]);
                    // cm concatenates before the current CTM.
                    self.state.ctm = self.state.ctm.concat(m);
                }
            }
            "w" => {
                if let Some(n) = trailing_numbers(operands, 1) {
                    self.state.line_width = n[0];
                }
            }
            "gs" => {
                if let [.., Operand::Name(name)] = operands {
                    self.apply_extgstate(name)?;
                }
            }
            // color spaces and colors
            "cs" => {
                if let [.., Operand::Name(name)] = operands {
                    self.state.fill_space = self.space_of(name);
                }
            }
            "CS" => {
                if let [.., Operand::Name(name)] = operands {
                    self.state.stroke_space = self.space_of(name);
                }
            }
            "sc" | "scn" => self.set_space_color(operands, true),
            "SC" | "SCN" => self.set_space_color(operands, false),
            "rg" => {
                if let Some(n) = trailing_numbers(operands, 3) {
                    self.state.fill = [clamp_unit(n[0]), clamp_unit(n[1]), clamp_unit(n[2])];
                    self.state.fill_space = Space::Rgb;
                }
            }
            "RG" => {
                if let Some(n) = trailing_numbers(operands, 3) {
                    self.state.stroke = [clamp_unit(n[0]), clamp_unit(n[1]), clamp_unit(n[2])];
                    self.state.stroke_space = Space::Rgb;
                }
            }
            "g" => {
                if let Some(n) = trailing_numbers(operands, 1) {
                    self.state.fill = rgb_from_gray(clamp_unit(n[0]));
                    self.state.fill_space = Space::Gray;
                }
            }
            "G" => {
                if let Some(n) = trailing_numbers(operands, 1) {
                    self.state.stroke = rgb_from_gray(clamp_unit(n[0]));
                    self.state.stroke_space = Space::Gray;
                }
            }
            "k" => {
                if let Some(n) = trailing_numbers(operands, 4) {
                    self.state.fill = rgb_from_cmyk(n[0], n[1], n[2], n[3]);
                    self.state.fill_space = Space::Cmyk;
                }
            }
            "K" => {
                if let Some(n) = trailing_numbers(operands, 4) {
                    self.state.stroke = rgb_from_cmyk(n[0], n[1], n[2], n[3]);
                    self.state.stroke_space = Space::Cmyk;
                }
            }
            // path construction
            "m" => {
                if let Some(n) = trailing_numbers(operands, 2) {
                    self.op_move(Point::new(n[0], n[1]))?;
                }
            }
            "l" => {
                if let Some(n) = trailing_numbers(operands, 2) {
                    self.op_line(Point::new(n[0], n[1]))?;
                }
            }
            "c" => {
                if let Some(n) = trailing_numbers(operands, 6) {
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
                if let Some(n) = trailing_numbers(operands, 4) {
                    let pen = self.pen.unwrap_or_default();
                    self.op_cubic(pen, Point::new(n[0], n[1]), Point::new(n[2], n[3]))?;
                }
            }
            "y" => {
                if let Some(n) = trailing_numbers(operands, 4) {
                    let to = Point::new(n[2], n[3]);
                    self.op_cubic(Point::new(n[0], n[1]), to, to)?;
                }
            }
            "re" => {
                if let Some(n) = trailing_numbers(operands, 4) {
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
                if let Some(evenodd) = self.pending_clip.take() {
                    let mut subpaths = std::mem::take(&mut self.path);
                    for subpath in &mut subpaths {
                        subpath.closed = true;
                    }
                    subpaths.retain(|s| !s.segments.is_empty());
                    if !subpaths.is_empty() {
                        self.state.clip = Some(ClipPath {
                            subpaths,
                            ctm: self.state.ctm,
                            evenodd,
                        });
                    }
                } else {
                    self.path.clear();
                }
            }
            "sh" => {
                if let [.., Operand::Name(name)] = operands {
                    self.draw_shading(name)?;
                }
            }
            "BT" => self.text = Some(TextObject::default()),
            "ET" => self.text = None,
            "Tf" => {
                if let [.., Operand::Name(name), Operand::Num(size)] = operands {
                    self.state.text.size = *size;
                    self.state.text.helvetica = self.uses_standard_helvetica(name);
                }
            }
            "Tm" => {
                if let (Some(text), Some(n)) = (&mut self.text, trailing_numbers(operands, 6)) {
                    text.line_matrix = Transform([n[0], n[1], n[2], n[3], n[4], n[5]]);
                    text.matrix = Some(text.line_matrix);
                }
            }
            "Td" | "TD" => {
                if let Some(n) = trailing_numbers(operands, 2) {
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

    fn uses_standard_helvetica(&mut self, name: &str) -> bool {
        if let Some(&supported) = self.helvetica_fonts.get(name) {
            return supported;
        }
        let supported = self
            .resources
            .get("Font")
            .and_then(|fonts| self.file.resolve(fonts).ok())
            .and_then(|fonts| self.file.resolve(fonts.get(name)?).ok())
            .is_some_and(|font| {
                font.get("Subtype")
                    .is_some_and(|value| value.is_name("Type1"))
                    && font
                        .get("BaseFont")
                        .is_some_and(|value| value.is_name("Helvetica"))
                    && font
                        .get("Encoding")
                        .is_none_or(|value| value.is_name("WinAnsiEncoding"))
                    && ["FontDescriptor", "Widths", "ToUnicode"]
                        .iter()
                        .all(|key| font.get(key).is_none())
            });
        self.helvetica_fonts.insert(name.into(), supported);
        supported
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
        if !state.helvetica
            || !matches!(state.render_mode, 0 | 3)
            || !(1. ..=4096.).contains(&state.size)
            || state.tracking.abs() > 1000.
            || (state.word_spacing != 0. && bytes.contains(&b' '))
            || !bytes.iter().all(|byte| (b' '..=b'~').contains(byte))
        {
            self.builder.warnings.insert(TEXT_UNSUPPORTED);
            if let Some(text) = &mut self.text {
                text.matrix = None;
            }
            return Ok(());
        }
        let mut node = crate::facet::sample_node("", "text");
        node.text = String::from_utf8(bytes.to_vec()).expect("ASCII checked");
        node.font_size = state.size;
        node.text_style = Some(Box::new(TextStyle {
            font_id: HELVETICA_SUBSTITUTE.into(),
            letter_spacing: state.tracking,
            direction: "ltr".into(),
            features: vec!["kern=0".into(), "liga=0".into(), "clig=0".into()],
            ..Default::default()
        }));
        let fonts = self.builder.text_fonts()?;
        let layout = fonts.node_measure(&node, None)?;
        let Some(first) = layout.glyphs.first() else {
            return Ok(());
        };
        let transform = self
            .flip
            .concat(self.state.ctm)
            .concat(matrix)
            .concat(Transform([
                state.scale,
                0.,
                0.,
                -1.,
                0.,
                state.rise + first.y,
            ]));
        if transform
            .0
            .iter()
            .any(|n| !n.is_finite() || n.abs() > SCENE_LIMIT)
        {
            return Err("pdf text transform exceeds scene limits".into());
        }
        let visible = state.render_mode == 0 && transform.inverse().is_ok();
        let advance = layout.glyphs.iter().map(|glyph| glyph.advance).sum();
        self.advance_text(advance);
        if !visible {
            return Ok(());
        }
        node.id = self.builder.fresh_id()?;
        node.name = node.text.chars().take(80).collect();
        node.width = layout.width.max(1e-3);
        node.height = layout.height.max(1e-3);
        node.transform = transform;
        node.fills
            .push(solid_paint(self.state.fill, self.state.fill_alpha));
        self.builder.warnings.insert(TEXT_SUBSTITUTION);
        self.children.push(node.id.clone());
        self.builder.nodes.insert(node.id.clone(), node);
        Ok(())
    }

    fn apply_extgstate(&mut self, name: &str) -> Result<(), String> {
        let Some(entry) = self.resource_entry("ExtGState", name) else {
            return Ok(());
        };
        let dict = self.file.resolve(&entry)?;
        if let Some(ca) = dict.get("ca").and_then(Obj::number) {
            self.state.fill_alpha = clamp_unit(ca);
        }
        if let Some(ca) = dict.get("CA").and_then(Obj::number) {
            self.state.stroke_alpha = clamp_unit(ca);
        }
        if dict.get("BM").is_some_and(|mode| !mode.is_name("Normal"))
            || dict.get("SMask").is_some_and(|mask| !mask.is_name("None"))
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
                _ => Space::Unsupported,
            },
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
            _ => Space::Unsupported,
        }
    }

    fn set_space_color(&mut self, operands: &[Operand], fill: bool) {
        // A trailing name operand selects a pattern; keep the current color.
        if matches!(operands.last(), Some(Operand::Name(_))) {
            return;
        }
        let space = if fill {
            self.state.fill_space
        } else {
            self.state.stroke_space
        };
        let count = match space {
            Space::Gray => 1,
            Space::Rgb => 3,
            Space::Cmyk => 4,
            Space::Unsupported => return,
        };
        let Some(values) = trailing_numbers(operands, count) else {
            return;
        };
        let color = match space {
            Space::Gray => rgb_from_gray(clamp_unit(values[0])),
            Space::Rgb => [
                clamp_unit(values[0]),
                clamp_unit(values[1]),
                clamp_unit(values[2]),
            ],
            Space::Cmyk => rgb_from_cmyk(values[0], values[1], values[2], values[3]),
            Space::Unsupported => return,
        };
        if fill {
            self.state.fill = color;
        } else {
            self.state.stroke = color;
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
        let mut subpaths = std::mem::take(&mut self.path);
        if let Some(evenodd) = self.pending_clip.take() {
            let mut clip_paths = subpaths.clone();
            for subpath in &mut clip_paths {
                subpath.closed = true;
            }
            clip_paths.retain(|s| !s.segments.is_empty());
            if !clip_paths.is_empty() {
                self.state.clip = Some(ClipPath {
                    subpaths: clip_paths,
                    ctm: self.state.ctm,
                    evenodd,
                });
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
                self.emit_chunk(vec![head], op)?;
                if tail.segments.is_empty() {
                    index += 1;
                } else {
                    subpaths[index] = tail;
                }
                continue;
            }
            let chunk = subpaths[index..index + count].to_vec();
            self.emit_chunk(chunk, op)?;
            index += count;
        }
        Ok(())
    }

    fn emit_chunk(&mut self, chunk: Vec<Subpath>, op: PaintOp) -> Result<(), String> {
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
        for subpath in &chunk {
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
        for subpath in &chunk {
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
        // ca/CA map into one node opacity; the higher of the two is clamped.
        let node_alpha = match (op.fill, op.stroke) {
            (true, true) => self.state.fill_alpha.min(self.state.stroke_alpha),
            (true, false) => self.state.fill_alpha,
            _ => self.state.stroke_alpha,
        };
        node.opacity = clamp_unit(node_alpha);
        if op.fill {
            let ratio = if node_alpha > 0. {
                (self.state.fill_alpha / node_alpha).min(1.)
            } else {
                1.
            };
            node.fills.push(solid_paint(self.state.fill, ratio));
        }
        if op.stroke {
            let ratio = if node_alpha > 0. {
                (self.state.stroke_alpha / node_alpha).min(1.)
            } else {
                1.
            };
            let width = if self.state.line_width.is_finite() {
                self.state.line_width.clamp(0.01, SCENE_LIMIT)
            } else {
                1.
            };
            node.strokes.push(Stroke {
                side_weights: None,
                start_marker: Default::default(),
                end_marker: Default::default(),
                id: String::new(),
                paint: solid_paint(self.state.stroke, ratio),
                width,
                align: "center".into(),
                cap: "butt".into(),
                join: "miter".into(),
                miter_limit: 4.,
                dash: String::new(),
                dash_offset: 0.,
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
        self.children.push(id);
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

    fn color_from_space(space: Space, values: &[f64]) -> Option<[f64; 3]> {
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
            _ => None,
        }
    }

    fn parse_shading_stops(
        &mut self,
        func_obj: &Obj,
        space: Space,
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
                        Space::Unsupported => Vec::new(),
                    });
                let c1 = dict
                    .get("C1")
                    .and_then(|o| self.resolve_numbers(o))
                    .unwrap_or_else(|| match space {
                        Space::Gray => vec![1.],
                        Space::Rgb => vec![1., 1., 1.],
                        Space::Cmyk => vec![1., 1., 1., 1.],
                        Space::Unsupported => Vec::new(),
                    });
                let rgb0 = Self::color_from_space(space, &c0)?;
                let rgb1 = Self::color_from_space(space, &c1)?;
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
                        if stops
                            .last()
                            .is_some_and(|prev| (prev.offset - offset).abs() <= 1e-9 && prev.color == s.color)
                        {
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

    fn draw_shading(&mut self, name: &str) -> Result<(), String> {
        let Some(entry) = self.resource_entry("Shading", name) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let Ok(dict) = self.file.resolve(&entry) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let Some(clip) = self.state.clip.clone() else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let shading_type = dict.get("ShadingType").and_then(Obj::integer);
        if !matches!(shading_type, Some(2 | 3)) {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        let shading_type = shading_type.unwrap();
        let Some(cs_obj) = dict.get("ColorSpace").cloned() else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let space = self.resolve_color_space(&cs_obj);
        if matches!(space, Space::Unsupported) {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        let Some(coords) = dict.get("Coords").and_then(|o| self.resolve_numbers(o)) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let expected_coords = if shading_type == 2 { 4 } else { 6 };
        if coords.len() != expected_coords {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        let sh_matrix = match dict.get("Matrix") {
            Some(m) => {
                let Some(v) = self.resolve_numbers(m).filter(|v| v.len() == 6) else {
                    self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
                    return Ok(());
                };
                Transform([v[0], v[1], v[2], v[3], v[4], v[5]])
            }
            None => Transform::default(),
        };
        let sh_domain = dict
            .get("Domain")
            .and_then(|o| self.resolve_numbers(o))
            .filter(|v| v.len() >= 2 && (v[1] - v[0]).abs() > 1e-12)
            .map(|v| [v[0], v[1]])
            .unwrap_or([0., 1.]);
        let Some(func_obj) = dict.get("Function").cloned() else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        let Some(mut stops) = self.parse_shading_stops(&func_obj, space, 0) else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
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
        let sh_ctm = self.state.ctm;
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
            let chunk = subpaths[index..index + take].to_vec();
            index += take;
            self.emit_shading_chunk(
                chunk,
                clip.ctm,
                clip.evenodd,
                sh_ctm,
                sh_matrix,
                shading_type,
                &coords,
                &stops,
            )?;
        }
        self.state.ctm = prev_ctm;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_shading_chunk(
        &mut self,
        chunk: Vec<Subpath>,
        clip_ctm: Transform,
        evenodd: bool,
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
        for subpath in &chunk {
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
                    id: String::new(),
                    kind: kind.into(),
                    color: paint_stops
                        .first()
                        .map(|s| s.color.clone())
                        .unwrap_or_else(|| "#000000".into()),
                    opacity: 1.,
                    visible: true,
                    angle: 0.,
                    stops: paint_stops,
                    image: None,
                    video: None,
                    fit: "cover".into(),
                    blend: "normal".into(),
                    adjust: None,
                    tile: None,
                    color_interpolation: None,
                    mesh: None,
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
        for subpath in &chunk {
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
        self.children.push(id);
        Ok(())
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
        let PdfObject::Stream { dict, data } = &*object else {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        };
        if !dict.get("Subtype").is_some_and(|s| s.is_name("Image")) {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
            return Ok(());
        }
        let (Some(width), Some(height)) = (
            dict.get("Width").and_then(Obj::integer),
            dict.get("Height").and_then(Obj::integer),
        ) else {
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
        if ["SMask", "Mask", "ImageMask", "Decode"]
            .iter()
            .any(|key| dict.get(key).is_some())
        {
            self.builder.warnings.insert(GRAPHICS_UNSUPPORTED);
        }
        let filter: Vec<String> = match dict.get("Filter") {
            Some(Obj::Name(n)) => vec![n.clone()],
            Some(Obj::Array(items)) => items
                .iter()
                .filter_map(|o| o.name().map(str::to_string))
                .collect(),
            _ => Vec::new(),
        };
        let uri = match filter.as_slice() {
            [single] if single == "DCTDecode" => Some(data_uri("image/jpeg", data)),
            [single] if single == "FlateDecode" => {
                self.flate_image_uri(dict, data, width as u32, height as u32)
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
        let width = total.0[0].hypot(total.0[1]).max(1e-3);
        let height = total.0[2].hypot(total.0[3]).max(1e-3);
        let id = self.builder.fresh_id()?;
        let mut node = crate::facet::sample_node(&id, "rectangle");
        node.name = "image".into();
        node.width = width;
        node.height = height;
        node.transform = total.concat(Transform([1. / width, 0., 0., 1. / height, 0., 0.]));
        node.fills.push(Paint {
            transform: None,
            id: String::new(),
            kind: "image".into(),
            // Placeholder base color: authored image paints always carry one.
            color: "#000000".into(),
            opacity: 1.,
            visible: true,
            angle: 0.,
            stops: Vec::new(),
            image: Some(uri.into()),
            video: None,
            fit: "stretch".into(),
            blend: "normal".into(),
            adjust: None,
            tile: None,
            color_interpolation: None,
            mesh: None,
        });
        self.builder.nodes.insert(id.clone(), node);
        self.children.push(id);
        Ok(())
    }

    /// FlateDecode 8-bit DeviceRGB/DeviceGray (or ICCBased fallback) → PNG
    /// data URI. SMask alpha is dropped; other variants are skipped.
    fn flate_image_uri(
        &mut self,
        dict: &Obj,
        raw: &[u8],
        width: u32,
        height: u32,
    ) -> Option<String> {
        let bits = dict.get("BitsPerComponent").and_then(Obj::integer)?;
        if bits != 8 {
            return None;
        }
        let space = dict.get("ColorSpace").cloned()?;
        let resolved = self.file.resolve(&space).ok()?;
        let components = match &resolved {
            Obj::Name(n) => match n.as_str() {
                "DeviceRGB" | "CalRGB" => 3,
                "DeviceGray" | "CalGray" => 1,
                _ => return None,
            },
            Obj::Array(items) if items.first().is_some_and(|o| o.is_name("ICCBased")) => {
                let inner = items.get(1).cloned()?;
                let profile = self.file.resolve(&inner).ok()?;
                match profile.get("N").and_then(Obj::integer) {
                    Some(3) => 3,
                    Some(1) => 1,
                    _ => return None,
                }
            }
            _ => return None,
        };
        let decoded =
            miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(raw, MAX_STREAM_BYTES).ok()?;
        let expected = (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(components)?;
        if decoded.len() != expected {
            return None;
        }
        let mut rgba = Vec::with_capacity(expected / components * 4);
        match components {
            3 => {
                for pixel in decoded.chunks_exact(3) {
                    rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
                }
            }
            _ => {
                for &gray in &decoded {
                    rgba.extend_from_slice(&[gray, gray, gray, 255]);
                }
            }
        }
        let png = encode_rgba(width, height, &rgba).ok()?;
        Some(data_uri("image/png", &png))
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
                &mut builder,
                &mut children,
            );
            for content in &spec.contents {
                runner.run_stream(*content)?;
            }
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
            id: format!("pdf-page-{}", index + 1),
            name: page_name,
            children: vec![frame_id],
            background: "#ffffff".into(),
        });
    }
    doc.nodes = builder.nodes.into();
    if builder.warnings.contains(TEXT_SUBSTITUTION) {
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
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
        for off in &offsets[1..] {
            out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", offsets.len())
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
        assert_eq!(page.children.len(), 2, "expected both vector path and image XObject");
        let path_node = &doc.nodes[&page.children[0]];
        assert!((path_node.opacity - 0.5).abs() < 1e-6, "opacity={}", path_node.opacity);
        let img_node = &doc.nodes[&page.children[1]];
        assert_eq!(img_node.fills[0].kind, "image");
        assert!(img_node.fills[0].image.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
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
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()).into_bytes(),
        ]);
        let err = import_pdf(&pdf).unwrap_err();
        assert!(err.contains("graphics state stack too deep"), "{err}");
    }
}
