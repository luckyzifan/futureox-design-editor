//! Document SVG export: traverse layers, write geometry and paint attributes,
//! then format coordinates to six significant digits. Text is positioned absolutely.
//! Image paints, effects, masks and per-run text layout are not emitted; angular
//! gradients use a mid-stop solid and diamond gradients use a radial projection.

use crate::{
    bounds,
    math::Transform,
    path::Path,
    scene::{Document, Node, Stroke},
};
use std::fmt::{self, Write};

struct G6Buffer {
    bytes: [u8; 48],
    len: usize,
}
impl G6Buffer {
    fn new() -> Self {
        Self {
            bytes: [0; 48],
            len: 0,
        }
    }
    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.bytes[..self.len]).expect("ASCII numeric form")
    }
    fn trim_fraction(&mut self) {
        if !self.as_str().contains('.') {
            return;
        }
        while self.len > 0 && self.bytes[self.len - 1] == b'0' {
            self.len -= 1;
        }
        if self.len > 0 && self.bytes[self.len - 1] == b'.' {
            self.len -= 1;
        }
    }
}
impl fmt::Write for G6Buffer {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let end = self.len.checked_add(s.len()).ok_or(fmt::Error)?;
        if end > self.bytes.len() {
            return Err(fmt::Error);
        }
        self.bytes[self.len..end].copy_from_slice(s.as_bytes());
        self.len = end;
        Ok(())
    }
}

fn g6_into(out: &mut String, value: f64) {
    if !value.is_finite() || value == 0. {
        out.push('0');
        return;
    }
    let mut sci = G6Buffer::new();
    write!(&mut sci, "{value:.5e}").unwrap();
    let epos = sci.as_str().rfind('e').expect("scientific form");
    let exponent: i32 = sci.as_str()[epos + 1..].parse().expect("exponent digits");
    if (-4..6).contains(&exponent) {
        let precision = (5 - exponent).max(0) as usize;
        let mut fixed = G6Buffer::new();
        write!(&mut fixed, "{value:.precision$}").unwrap();
        fixed.trim_fraction();
        out.push_str(fixed.as_str());
    } else {
        sci.len = epos;
        sci.trim_fraction();
        out.push_str(sci.as_str());
        out.push('e');
        out.push(if exponent < 0 { '-' } else { '+' });
        write!(out, "{:02}", exponent.abs()).unwrap();
    }
}

/// C `%g` with 6 significant digits: fixed notation when the decimal
/// exponent is in `[-4, 6)`, otherwise scientific with a two-digit
/// exponent; trailing zeros trimmed. Non-finite values fail closed to `0`.
pub fn g6(value: f64) -> String {
    let mut out = String::new();
    g6_into(&mut out, value);
    out
}

/// XML 1.0 §2.2 legal character (`Char`): tab/LF/CR, #x20–#xD7FF,
/// #xE000–#xFFFD and #x10000–#x10FFFF.
fn is_xml_char(c: char) -> bool {
    matches!(
        c as u32,
        0x9 | 0xa | 0xd | 0x20..=0xd7ff | 0xe000..=0xfffd | 0x10000..=0x10ffff
    )
}

/// XML text escaping for attribute values and text nodes. Vertical tab and
/// form feed are common pasted soft breaks; normalize them to a space. Every
/// other XML 1.0 illegal character (including C0 controls and U+FFFE/U+FFFF)
/// is dropped instead of emitting malformed XML.
pub fn escape_xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\u{b}' | '\u{c}' => out.push(' '),
            _ if is_xml_char(c) => out.push(c),
            _ => {}
        }
    }
    out
}

/// Layer name → id-safe token for the `<kind>%d_<dataName>` scheme.
fn id_token(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

fn kind_token(kind: &str) -> &'static str {
    match kind {
        "rectangle" => "rect",
        "ellipse" => "ellipse",
        "text" => "text",
        "frame" => "frame",
        "group" => "group",
        "section" => "section",
        "line" => "line",
        _ => "path",
    }
}

/// Parse `#rrggbb`/`#rrggbbaa` into `(r, g, b, a)` bytes.
fn parse_hex_color(color: &str) -> Option<(u8, u8, u8, u8)> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 && hex.len() != 8 {
        return None;
    }
    let channel = |range: std::ops::Range<usize>| u8::from_str_radix(&hex[range], 16).ok();
    Some((
        channel(0..2)?,
        channel(2..4)?,
        channel(4..6)?,
        if hex.len() == 8 { channel(6..8)? } else { 255 },
    ))
}

/// `(css_color, opacity multiplier)` for a stored color string.
/// Preserves `#rrggbb` / `#rrggbbaa` as hex and CSS Color 4 `color(...)`
/// functional colors (such as `color(display-p3 ...)` and `color(srgb ...)`)
/// with alpha separated into the SVG opacity attribute.
fn color_attr(color: &str) -> Option<(String, f64)> {
    if let Some((r, g, b, a)) = parse_hex_color(color) {
        return Some((format!("#{r:02x}{g:02x}{b:02x}"), f64::from(a) / 255.));
    }
    let (space, [r, g, b], a) = crate::color::parse(color, crate::color::ColorSpace::Srgb).ok()?;
    let space_name = match space {
        crate::color::ColorSpace::Srgb => "srgb",
        crate::color::ColorSpace::LinearSrgb => "srgb-linear",
        crate::color::ColorSpace::DisplayP3 => "display-p3",
        crate::color::ColorSpace::LinearP3 => "display-p3-linear",
        crate::color::ColorSpace::Rec2020 => "rec2020",
        crate::color::ColorSpace::LinearRec2020 => "rec2100-linear",
        crate::color::ColorSpace::Pq => "rec2100-pq",
        crate::color::ColorSpace::Hlg => "rec2100-hlg",
        crate::color::ColorSpace::A98 => "a98-rgb",
        crate::color::ColorSpace::ProPhoto => "prophoto-rgb",
        crate::color::ColorSpace::XyzD50 => "xyz-d50",
        crate::color::ColorSpace::XyzD65 => "xyz-d65",
    };
    Some((
        format!("color({space_name} {} {} {})", g6(r), g6(g), g6(b)),
        a,
    ))
}

fn transform_attr(t: &Transform) -> Option<String> {
    if *t == Transform::default() {
        return None;
    }
    let m = &t.0;
    Some(format!(
        "matrix({} {} {} {} {} {})",
        g6(m[0]),
        g6(m[1]),
        g6(m[2]),
        g6(m[3]),
        g6(m[4]),
        g6(m[5])
    ))
}

/// Path data in `%g` form (the shared [`Path::svg_data`] emits raw f64s,
/// so the writer formats the commands itself).
fn path_data(path: &Path) -> String {
    use crate::path::Command;
    let mut out = String::with_capacity(path.commands.len().saturating_mul(24));
    let coord = |out: &mut String, v: f64| {
        g6_into(out, v);
        out.push(' ');
    };
    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                out.push_str("M ");
                coord(&mut out, p.x);
                coord(&mut out, p.y);
            }
            Command::Line(p) => {
                out.push_str("L ");
                coord(&mut out, p.x);
                coord(&mut out, p.y);
            }
            Command::Quad(c, p) => {
                out.push_str("Q ");
                coord(&mut out, c.x);
                coord(&mut out, c.y);
                coord(&mut out, p.x);
                coord(&mut out, p.y);
            }
            Command::Cubic(a, b, p) => {
                out.push_str("C ");
                coord(&mut out, a.x);
                coord(&mut out, a.y);
                coord(&mut out, b.x);
                coord(&mut out, b.y);
                coord(&mut out, p.x);
                coord(&mut out, p.y);
            }
            Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => {
                let pieces = (sweep.abs() / std::f64::consts::PI).ceil().max(1.) as usize;
                for i in 1..=pieces {
                    let a = start + sweep * i as f64 / pieces as f64;
                    let p =
                        center + crate::math::Point::new(radius.x * a.cos(), radius.y * a.sin());
                    if radius.x == 0. || radius.y == 0. {
                        out.push_str("L ");
                        coord(&mut out, p.x);
                        coord(&mut out, p.y);
                    } else {
                        out.push('A');
                        g6_into(&mut out, radius.x.abs());
                        out.push(' ');
                        g6_into(&mut out, radius.y.abs());
                        out.push_str(" 0 0 ");
                        out.push(if sweep * radius.x * radius.y > 0. {
                            '1'
                        } else {
                            '0'
                        });
                        out.push(' ');
                        coord(&mut out, p.x);
                        coord(&mut out, p.y);
                    }
                }
            }
            Command::SmoothCorner(corner) => {
                // SVG has no superellipse primitive; keep the legacy
                // 64-chord approximation, matching [`Path::svg_data`].
                out.push_str("L ");
                for p in corner.legacy_points() {
                    coord(&mut out, p.x);
                    coord(&mut out, p.y);
                }
            }
            Command::Close => out.push_str("Z "),
        }
    }
    let end = out.trim_end().len();
    out.truncate(end);
    out
}

struct Writer<'a> {
    doc: &'a Document,
    color_settings: Option<crate::color::ColorSettings>,
    fonts: Option<&'a crate::font::Fonts>,
    body: String,
    defs: String,
    gradient_counter: usize,
    clip_counter: usize,
    element_counter: usize,
    markers_written: bool,
}

impl Writer<'_> {
    fn gradient_id(&mut self) -> String {
        let id = format!("gradient{}", self.gradient_counter);
        self.gradient_counter += 1;
        id
    }

    fn clip_id(&mut self) -> String {
        let id = format!("clip{}", self.clip_counter);
        self.clip_counter += 1;
        id
    }

    /// One gradient def per gradient paint; `None` for kinds that degrade.
    /// Stroke gradients use `gradientUnits="userSpaceOnUse"` anchored to the
    /// node's authored box so zero-height/zero-width lines remain visible and
    /// expanded stroke contours keep exact paint alignment.
    fn write_gradient(
        &mut self,
        paint: &crate::scene::Paint,
        user_space_box: Option<[f64; 2]>,
    ) -> Option<String> {
        if paint.stops.is_empty() {
            return None;
        }
        let id = self.gradient_id();
        let angle_rad = paint.angle.to_radians();
        let (sin, cos) = angle_rad.sin_cos();
        let half = (cos.abs() + sin.abs()) * 0.5;
        let units_and_transform = if let Some([w, h]) = user_space_box {
            let gw = if w.is_finite() && w > 1e-6 { w } else { 1. };
            let gh = if h.is_finite() && h > 1e-6 { h } else { 1. };
            let box_t = Transform([gw, 0., 0., gh, 0., 0.]);
            let effective = match paint.transform {
                Some(t) => box_t.concat(t),
                None => box_t,
            };
            let [a, b, c, d, e, f] = effective.0;
            format!(
                " gradientUnits=\"userSpaceOnUse\" gradientTransform=\"matrix({} {} {} {} {} {})\"",
                g6(a),
                g6(b),
                g6(c),
                g6(d),
                g6(e),
                g6(f)
            )
        } else if let Some(t) = paint.transform {
            let [a, b, c, d, e, f] = t.0;
            format!(
                " gradientTransform=\"matrix({} {} {} {} {} {})\"",
                g6(a),
                g6(b),
                g6(c),
                g6(d),
                g6(e),
                g6(f)
            )
        } else {
            String::new()
        };
        let (tag, geometry) = match paint.kind.as_str() {
            "linear" => {
                let spread = match paint.spread_method {
                    Some(crate::scene::GradientSpread::Repeat) => " spreadMethod=\"repeat\"",
                    Some(crate::scene::GradientSpread::Reflect) => " spreadMethod=\"reflect\"",
                    _ => "",
                };
                let (x1, y1, x2, y2) = if paint.transform.is_some() {
                    (0., 0., 1., 0.)
                } else {
                    (
                        0.5 - cos * half,
                        0.5 - sin * half,
                        0.5 + cos * half,
                        0.5 + sin * half,
                    )
                };
                (
                    "linearGradient",
                    format!(
                        "x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\"{units_and_transform}{spread}",
                        g6(x1),
                        g6(y1),
                        g6(x2),
                        g6(y2),
                    ),
                )
            }
            "radial" | "diamond" => (
                "radialGradient",
                format!("cx=\"0.5\" cy=\"0.5\" r=\"0.5\"{units_and_transform}"),
            ),
            _ => return None,
        };
        let _ = writeln!(self.defs, "  <{tag} id=\"{id}\" {geometry}>");
        for stop in &paint.stops {
            let (color, alpha) = color_attr(&stop.color).unwrap_or(("#000000".into(), 1.));
            if alpha < 1. {
                let _ = writeln!(
                    self.defs,
                    "    <stop offset=\"{}\" stop-color=\"{color}\" stop-opacity=\"{}\"/>",
                    g6(stop.offset),
                    g6(alpha)
                );
            } else {
                let _ = writeln!(
                    self.defs,
                    "    <stop offset=\"{}\" stop-color=\"{color}\"/>",
                    g6(stop.offset)
                );
            }
        }
        let _ = writeln!(self.defs, "  </{tag}>");
        Some(id)
    }

    /// Fill value for one paint: solid color or gradient reference.
    /// `None` when the paint cannot be represented (image, unknown kind).
    fn paint_fill(
        &mut self,
        paint: &crate::scene::Paint,
        box_size: [f64; 2],
        user_space_gradient: bool,
    ) -> Result<Option<(String, f64)>, String> {
        if !paint.visible {
            return Ok(None);
        }
        if paint.color_interpolation.is_some()
            && matches!(
                paint.kind.as_str(),
                "linear" | "radial" | "angular" | "diamond"
            )
        {
            return Err("Use PNG to preserve Sketch gradient interpolation".into());
        }
        if paint.kind == "solid" {
            return Ok(
                color_attr(&paint.color).map(|(color, alpha)| (color, alpha * paint.opacity))
            );
        }
        if matches!(paint.kind.as_str(), "linear" | "radial" | "diamond") {
            return Ok(self
                .write_gradient(paint, user_space_gradient.then_some(box_size))
                .map(|id| (format!("url(#{id})"), paint.opacity)));
        }
        if paint.kind == "angular" {
            let mid = paint.stops.get(paint.stops.len() / 2);
            return Ok(mid
                .and_then(|stop| color_attr(&stop.color))
                .map(|(color, alpha)| (color, alpha * paint.opacity)));
        }
        if paint.kind == "mesh" {
            let uri = crate::mesh_gradient::rasterize_mesh_png_data_uri(
                paint,
                self.color_settings,
                192,
                192,
            )?;
            let id = self.gradient_id();
            let _ = writeln!(
                self.defs,
                "  <pattern id=\"{id}\" patternUnits=\"objectBoundingBox\" patternContentUnits=\"objectBoundingBox\" width=\"1\" height=\"1\">"
            );
            let _ = writeln!(
                self.defs,
                "    <image href=\"{uri}\" width=\"1\" height=\"1\" preserveAspectRatio=\"none\"/>"
            );
            let _ = writeln!(self.defs, "  </pattern>");
            return Ok(Some((format!("url(#{id})"), paint.opacity)));
        }
        if paint.kind == "pattern" {
            let Some(resolved) = crate::renderer::resolve_pattern_paint(self.doc, paint)? else {
                return Ok(None);
            };
            let Some(uri) = resolved.image.as_deref() else {
                return Ok(None);
            };
            let tile = resolved
                .tile
                .as_ref()
                .cloned()
                .unwrap_or_else(crate::pattern_fill::PatternTile::native);
            let img_w = tile.size[0].max(1.0);
            let img_h = tile.size[1].max(1.0);
            let cell_w = (img_w + tile.spacing[0].max(0.0)).max(1.0);
            let cell_h = (img_h + tile.spacing[1].max(0.0)).max(1.0);
            let stagger_x = tile.mode == "stagger_horizontal";
            let stagger_y = tile.mode == "stagger_vertical";
            let pat_w = if stagger_y { cell_w * 2.0 } else { cell_w };
            let pat_h = if stagger_x { cell_h * 2.0 } else { cell_h };
            let [bw, bh] = box_size;
            let align_x = match tile.alignment[0].as_str() {
                "center" => (bw - img_w) * 0.5,
                "end" => bw - img_w,
                _ => 0.0,
            };
            let align_y = match tile.alignment[1].as_str() {
                "center" => (bh - img_h) * 0.5,
                "end" => bh - img_h,
                _ => 0.0,
            };
            let mut pat_t = Transform([
                1.,
                0.,
                0.,
                1.,
                align_x + tile.offset[0],
                align_y + tile.offset[1],
            ]);
            if tile.rotation.abs() > 1e-6 {
                let rad = tile.rotation.to_radians();
                let (s, c) = rad.sin_cos();
                pat_t = pat_t.concat(Transform([c, s, -s, c, 0., 0.]));
            }
            if let Some(uv) = resolved.transform {
                let sw = bw.max(1.);
                let sh = bh.max(1.);
                let scale = Transform([sw, 0., 0., sh, 0., 0.]);
                let inv_scale = Transform([1. / sw, 0., 0., 1. / sh, 0., 0.]);
                pat_t = scale.concat(uv).concat(inv_scale).concat(pat_t);
            }
            let tf = if pat_t == Transform::default() {
                String::new()
            } else {
                let [a, b, c, d, e, f] = pat_t.0;
                format!(
                    " patternTransform=\"matrix({} {} {} {} {} {})\"",
                    g6(a),
                    g6(b),
                    g6(c),
                    g6(d),
                    g6(e),
                    g6(f)
                )
            };
            let id = self.gradient_id();
            let _ = writeln!(
                self.defs,
                "  <pattern id=\"{id}\" patternUnits=\"userSpaceOnUse\" width=\"{}\" height=\"{}\"{tf}>",
                g6(pat_w),
                g6(pat_h),
            );
            let _ = writeln!(
                self.defs,
                "    <image href=\"{uri}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>",
                g6(img_w),
                g6(img_h),
            );
            if stagger_x {
                for ox in [cell_w * 0.5, -cell_w * 0.5] {
                    let _ = writeln!(
                        self.defs,
                        "    <image href=\"{uri}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>",
                        g6(ox),
                        g6(cell_h),
                        g6(img_w),
                        g6(img_h),
                    );
                }
            } else if stagger_y {
                for oy in [cell_h * 0.5, -cell_h * 0.5] {
                    let _ = writeln!(
                        self.defs,
                        "    <image href=\"{uri}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>",
                        g6(cell_w),
                        g6(oy),
                        g6(img_w),
                        g6(img_h),
                    );
                }
            }
            let _ = writeln!(self.defs, "  </pattern>");
            return Ok(Some((format!("url(#{id})"), paint.opacity)));
        }
        Ok(None)
    }

    fn next_element_id(&mut self, node: &Node) -> String {
        let seq = self.element_counter;
        self.element_counter += 1;
        let token = kind_token(&node.kind);
        let name = id_token(&node.name);
        if name.is_empty() {
            format!("{token}{seq}")
        } else {
            format!("{token}{seq}_{name}")
        }
    }

    fn marker_id(marker: crate::stroke::Marker) -> Option<&'static str> {
        use crate::stroke::Marker;
        Some(match marker {
            Marker::None => return None,
            Marker::Arrow => "fx-marker-arrow",
            Marker::Triangle => "fx-marker-triangle",
            Marker::ReversedTriangle => "fx-marker-reversed-triangle",
            Marker::Circle => "fx-marker-circle",
            Marker::Diamond => "fx-marker-diamond",
            Marker::Square => "fx-marker-square",
            Marker::OpenCircle => "fx-marker-open-circle",
            Marker::OpenSquare => "fx-marker-open-square",
            Marker::Bar => "fx-marker-bar",
        })
    }

    fn ensure_markers(&mut self) {
        if self.markers_written {
            return;
        }
        self.markers_written = true;
        // markerUnits maps one viewBox unit to one stroke width, matching the
        // kernel's width-derived marker geometry. `auto-start-reverse` turns
        // the end marker around at the start endpoint.
        let common = "viewBox=\"-3.5 -2 5.5 4\" markerWidth=\"5.5\" markerHeight=\"4\" refX=\"0\" refY=\"0\" orient=\"auto-start-reverse\" markerUnits=\"strokeWidth\" overflow=\"visible\"";
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-arrow\" {common}><path d=\"M -3 -1 L 0 0 L -3 1\" fill=\"none\" stroke=\"context-stroke\" stroke-width=\"1\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-triangle\" {common}><path d=\"M 0 0 L -3 1.732 L -3 -1.732 Z\" fill=\"context-stroke\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-reversed-triangle\" {common}><path d=\"M -3 0 L 0 -1.732 L 0 1.732 Z\" fill=\"context-stroke\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-circle\" {common}><circle cx=\"0\" cy=\"0\" r=\"1.5\" fill=\"context-stroke\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-diamond\" {common}><path d=\"M 0 1.5 L -1.5 0 L 0 -1.5 L 1.5 0 Z\" fill=\"context-stroke\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-square\" {common}><rect x=\"-1.5\" y=\"-1.5\" width=\"3\" height=\"3\" fill=\"context-stroke\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-open-circle\" {common}><circle cx=\"0\" cy=\"0\" r=\"1.125\" fill=\"none\" stroke=\"context-stroke\" stroke-width=\"0.75\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-open-square\" {common}><rect x=\"-1.125\" y=\"-1.125\" width=\"2.25\" height=\"2.25\" fill=\"none\" stroke=\"context-stroke\" stroke-width=\"0.75\"/></marker>"
        );
        let _ = writeln!(
            self.defs,
            "  <marker id=\"fx-marker-bar\" {common}><path d=\"M 0 -1.5 L 0 1.5\" fill=\"none\" stroke=\"context-stroke\" stroke-width=\"1\"/></marker>"
        );
    }

    fn stroke_attrs(
        &mut self,
        out: &mut String,
        stroke: &Stroke,
        box_size: [f64; 2],
    ) -> Result<(), String> {
        if let Some((color, opacity)) = self.paint_fill(&stroke.paint, box_size, true)? {
            let _ = write!(out, " stroke=\"{color}\"");
            if opacity < 1. {
                let _ = write!(out, " stroke-opacity=\"{}\"", g6(opacity));
            }
        }
        let start = Self::marker_id(stroke.start_marker);
        let end = Self::marker_id(stroke.end_marker);
        if start.is_some() || end.is_some() {
            self.ensure_markers();
            if let Some(id) = start {
                let _ = write!(out, " marker-start=\"url(#{id})\"");
            }
            if let Some(id) = end {
                let _ = write!(out, " marker-end=\"url(#{id})\"");
            }
        }
        let _ = write!(out, " stroke-width=\"{}\"", g6(stroke.width));
        let cap = match stroke.cap.as_str() {
            "butt" | "square" => stroke.cap.as_str(),
            _ => "round",
        };
        let join = match stroke.join.as_str() {
            "miter" | "bevel" => stroke.join.as_str(),
            _ => "round",
        };
        let _ = write!(out, " stroke-linecap=\"{cap}\" stroke-linejoin=\"{join}\"");
        if join == "miter" && stroke.miter_limit != 4. {
            let _ = write!(out, " stroke-miterlimit=\"{}\"", g6(stroke.miter_limit));
        }
        match crate::stroke::pattern(&stroke.dash) {
            Ok(pattern) if !pattern.is_empty() => {
                let values = pattern.iter().map(|v| g6(*v)).collect::<Vec<_>>().join(" ");
                let _ = write!(out, " stroke-dasharray=\"{values}\"");
                if stroke.dash_offset != 0. {
                    let _ = write!(out, " stroke-dashoffset=\"{}\"", g6(stroke.dash_offset));
                }
            }
            Ok(_) => {}
            Err(_) if !stroke.dash.trim().is_empty() => {
                let _ = write!(out, " stroke-dasharray=\"{}\"", escape_xml(&stroke.dash));
                if stroke.dash_offset != 0. {
                    let _ = write!(out, " stroke-dashoffset=\"{}\"", g6(stroke.dash_offset));
                }
            }
            Err(_) => {}
        }
        Ok(())
    }

    fn write_shape(
        &mut self,
        node: &Node,
        path: &Path,
        emit_opacity: bool,
        emit_transform: bool,
    ) -> Result<(), String> {
        let has_individual = node
            .strokes
            .iter()
            .any(|s| crate::individual_stroke::weights_for(node, s).is_some());
        let d = path_data(path);
        if d.is_empty() {
            return Ok(());
        }
        let has_visible_fill = node.fills.iter().any(|p| p.visible);
        if !has_individual || has_visible_fill {
            let id = self.next_element_id(node);
            let mut out = String::new();
            let _ = write!(out, "  <path id=\"{id}\"");
            if emit_opacity && node.opacity < 1. {
                let _ = write!(out, " opacity=\"{}\"", g6(node.opacity));
            }
            if node.fill_even_odd() {
                let _ = write!(out, " fill-rule=\"evenodd\"");
            }
            let _ = write!(out, " d=\"{d}\"");
            let mut filled = false;
            for paint in node.fills.iter().filter(|p| p.visible) {
                if let Some((fill, opacity)) =
                    self.paint_fill(paint, [node.width, node.height], false)?
                {
                    let _ = write!(out, " fill=\"{fill}\"");
                    if opacity < 1. {
                        let _ = write!(out, " fill-opacity=\"{}\"", g6(opacity));
                    }
                    filled = true;
                    break;
                }
            }
            if !filled {
                let _ = write!(out, " fill=\"none\"");
            }
            if !has_individual && let Some(stroke) = node.strokes.iter().find(|s| s.visible) {
                self.stroke_attrs(&mut out, stroke, [node.width, node.height])?;
            }
            if emit_transform && let Some(transform) = transform_attr(&node.transform) {
                let _ = write!(out, " transform=\"{transform}\"");
            }
            let _ = writeln!(out, "/>");
            self.body.push_str(&out);
        }
        Ok(())
    }

    fn write_individual_strokes(
        &mut self,
        node: &Node,
        emit_opacity: bool,
        emit_transform: bool,
    ) -> Result<(), String> {
        if !node
            .strokes
            .iter()
            .any(|s| crate::individual_stroke::weights_for(node, s).is_some())
        {
            return Ok(());
        }
        for stroke in node
            .strokes
            .iter()
            .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
        {
            let Some((fill, opacity)) =
                self.paint_fill(&stroke.paint, [node.width, node.height], true)?
            else {
                continue;
            };
            let weights =
                crate::individual_stroke::weights_for(node, stroke).unwrap_or([stroke.width; 4]);
            let d = if stroke.dash.trim().is_empty() {
                let band = crate::individual_stroke::styled_band_path(
                    node.width,
                    node.height,
                    node.radii,
                    node.smoothing,
                    weights,
                    &stroke.align,
                    &stroke.join,
                    0.,
                    crate::individual_stroke::node_corner_styles(node),
                );
                path_data(&band)
            } else {
                let mut projected = stroke.clone();
                projected.side_weights = Some(Box::new(weights));
                let contours =
                    crate::individual_stroke::expand_node_stroke(node, &projected, 0.01, 0.)?
                        .ok_or("Invalid per-side stroke geometry")?;
                let mut p = Path::default();
                for c in contours {
                    p.commands
                        .extend(Path::polygon(&c.points, c.closed).commands);
                }
                path_data(&p)
            };
            if d.is_empty() {
                continue;
            }
            let id = self.next_element_id(node);
            let mut out = String::new();
            let _ = write!(out, "  <path id=\"{id}\"");
            if emit_opacity && node.opacity < 1. {
                let _ = write!(out, " opacity=\"{}\"", g6(node.opacity));
            }
            let _ = write!(out, " fill-rule=\"nonzero\" d=\"{d}\" fill=\"{fill}\"");
            if opacity < 1. {
                let _ = write!(out, " fill-opacity=\"{}\"", g6(opacity));
            }
            if emit_transform && let Some(transform) = transform_attr(&node.transform) {
                let _ = write!(out, " transform=\"{transform}\"");
            }
            let _ = writeln!(out, "/>");
            self.body.push_str(&out);
        }
        Ok(())
    }

    fn write_text(
        &mut self,
        node: &Node,
        emit_opacity: bool,
        emit_transform: bool,
    ) -> Result<(), String> {
        if node.text.is_empty() {
            return Ok(());
        }
        let id = self.next_element_id(node);
        let mut out = String::new();
        let _ = write!(out, "  <text id=\"{id}\"");
        if emit_opacity && node.opacity < 1. {
            let _ = write!(out, " opacity=\"{}\"", g6(node.opacity));
        }
        let _ = write!(out, " font-size=\"{}\"", g6(node.font_size));
        let mut filled = false;
        for paint in node.fills.iter().filter(|p| p.visible) {
            if let Some((fill, opacity)) =
                self.paint_fill(paint, [node.width, node.height], false)?
            {
                let _ = write!(out, " fill=\"{fill}\"");
                if opacity < 1. {
                    let _ = write!(out, " fill-opacity=\"{}\"", g6(opacity));
                }
                filled = true;
                break;
            }
        }
        if !filled {
            let _ = write!(out, " fill=\"#000000\"");
        }
        // Pure translations go directly into x/y without a duplicate transform
        // matrix; non-translation transforms position baseline at (0, fontSize)
        // in local coordinates so the matrix translates once.
        let pure_translation = node.transform.0[0] == 1.
            && node.transform.0[1] == 0.
            && node.transform.0[2] == 0.
            && node.transform.0[3] == 1.;
        let (base_x, base_y, emit_matrix) = if emit_transform && pure_translation {
            (node.transform.0[4], node.transform.0[5], false)
        } else {
            (0., 0., emit_transform)
        };
        let style = node.text_style.as_deref();
        let uses_advanced = style.is_some_and(|s| {
            s.writing_mode != "vertical"
                && (s.leading_trim == "cap-height" || s.hanging_punctuation || s.hanging_list)
        });
        if uses_advanced {
            if let Some(fonts) = self.fonts {
                let layout = fonts.node_layout(node, crate::font::node_wrap_limit(node))?;
                if layout.lines.len() <= 1 && layout.list_markers.is_empty() {
                    let local_x = layout
                        .glyphs
                        .iter()
                        .map(|g| g.x)
                        .fold(f64::INFINITY, f64::min);
                    let local_x = if local_x.is_finite() { local_x } else { 0. };
                    let local_y = layout
                        .glyphs
                        .first()
                        .map(|g| g.y)
                        .or_else(|| layout.lines.first().map(|l| l.y + l.height))
                        .unwrap_or(node.font_size);
                    let _ = write!(
                        out,
                        " x=\"{}\" y=\"{}\"",
                        g6(base_x + local_x),
                        g6(base_y + local_y)
                    );
                    if emit_matrix && let Some(transform) = transform_attr(&node.transform) {
                        let _ = write!(out, " transform=\"{transform}\"");
                    }
                    let _ = writeln!(out, ">{}</text>", escape_xml(&node.text));
                } else {
                    if emit_matrix && let Some(transform) = transform_attr(&node.transform) {
                        let _ = write!(out, " transform=\"{transform}\"");
                    }
                    out.push('>');
                    for marker in &layout.list_markers {
                        let _ = write!(
                            out,
                            "<tspan x=\"{}\" y=\"{}\">{}</tspan>",
                            g6(base_x + marker.x),
                            g6(base_y + marker.y),
                            escape_xml(&marker.text)
                        );
                    }
                    let utf16_to_byte = |target_u16: usize| -> usize {
                        let mut u16_pos = 0usize;
                        for (byte, ch) in node.text.char_indices() {
                            if u16_pos >= target_u16 {
                                return byte;
                            }
                            u16_pos += ch.len_utf16();
                        }
                        node.text.len()
                    };
                    for line in &layout.lines {
                        let start_b = utf16_to_byte(line.start);
                        let end_b = utf16_to_byte(line.end);
                        let slice = node.text.get(start_b..end_b).unwrap_or("");
                        let mut min_x = f64::INFINITY;
                        let mut line_y = None;
                        for g in layout
                            .glyphs
                            .iter()
                            .filter(|g| line.start <= g.cluster && g.cluster < line.end)
                        {
                            min_x = min_x.min(g.x);
                            line_y.get_or_insert(g.y);
                        }
                        let local_x = if min_x.is_finite() { min_x } else { 0. };
                        let local_y = line_y.unwrap_or(line.y + line.height);
                        let _ = write!(
                            out,
                            "<tspan x=\"{}\" y=\"{}\">{}</tspan>",
                            g6(base_x + local_x),
                            g6(base_y + local_y),
                            escape_xml(slice)
                        );
                    }
                    out.push_str("</text>\n");
                }
                self.body.push_str(&out);
                return Ok(());
            }
            let style = style.expect("uses_advanced requires text_style");
            let local_y = if style.leading_trim == "cap-height" {
                node.font_size * 0.72
            } else {
                node.font_size
            };
            let is_rtl = style.direction == "rtl";
            let local_x = if style.hanging_punctuation
                && !is_rtl
                && matches!(style.align.as_str(), "start" | "justify")
                && node
                    .text
                    .chars()
                    .next()
                    .is_some_and(crate::font::is_opening_hanging_punctuation)
            {
                -node.font_size * 0.35
            } else {
                0.
            };
            if style.hanging_list
                && matches!(style.list.as_str(), "bullet" | "ordered" | "checklist")
            {
                if emit_matrix && let Some(transform) = transform_attr(&node.transform) {
                    let _ = write!(out, " transform=\"{transform}\"");
                }
                let marker = if style.list == "ordered" {
                    "1."
                } else if style.list == "checklist" {
                    if style.checklist_checked.unwrap_or(false) {
                        "\u{2611}"
                    } else {
                        "\u{2610}"
                    }
                } else {
                    "\u{2022}"
                };
                let marker_x = if is_rtl {
                    node.width + node.font_size * 0.5
                } else {
                    -(node.font_size * 0.5 + node.font_size * 0.5)
                };
                let _ = writeln!(
                    out,
                    "><tspan x=\"{}\" y=\"{}\">{}</tspan><tspan x=\"{}\" y=\"{}\">{}</tspan></text>",
                    g6(base_x + marker_x),
                    g6(base_y + local_y),
                    escape_xml(marker),
                    g6(base_x + local_x),
                    g6(base_y + local_y),
                    escape_xml(&node.text)
                );
                self.body.push_str(&out);
                return Ok(());
            }
            let _ = write!(
                out,
                " x=\"{}\" y=\"{}\"",
                g6(base_x + local_x),
                g6(base_y + local_y)
            );
            if emit_matrix && let Some(transform) = transform_attr(&node.transform) {
                let _ = write!(out, " transform=\"{transform}\"");
            }
            let _ = writeln!(out, ">{}</text>", escape_xml(&node.text));
            self.body.push_str(&out);
            return Ok(());
        }
        if emit_transform && pure_translation {
            let _ = write!(
                out,
                " x=\"{}\" y=\"{}\"",
                g6(node.transform.0[4]),
                g6(node.transform.0[5] + node.font_size)
            );
        } else {
            let _ = write!(out, " x=\"0\" y=\"{}\"", g6(node.font_size));
            if emit_transform && let Some(transform) = transform_attr(&node.transform) {
                let _ = write!(out, " transform=\"{transform}\"");
            }
        }
        let _ = writeln!(out, ">{}</text>", escape_xml(&node.text));
        self.body.push_str(&out);
        Ok(())
    }

    fn write_node(&mut self, doc: &Document, id: &str) -> Result<(), String> {
        let Some(node) = doc.nodes.get(id) else {
            return Ok(());
        };
        if !node.visible || node.opacity <= 0. {
            return Ok(());
        }
        // SVG group opacity/transform apply to the subtree once. Putting the
        // same attributes on the parent shape as well would apply them twice.
        if node.sketch_fade.as_ref().is_some_and(|fade| fade.enabled) {
            return Err("Use PNG to preserve Sketch Fade".into());
        }
        let has_children = !node.children.is_empty();
        let group_opacity = has_children && node.opacity < 1.;
        let group_transform = if has_children {
            transform_attr(&node.transform)
        } else {
            None
        };
        let group = group_opacity || group_transform.is_some();
        if group {
            let mut open = String::from("  <g");
            if group_opacity {
                let _ = write!(open, " opacity=\"{}\"", g6(node.opacity));
            }
            if let Some(transform) = &group_transform {
                let _ = write!(open, " transform=\"{transform}\"");
            }
            open.push_str(">\n");
            self.body.push_str(&open);
        }
        let mut clip_path_data = None;
        if node.kind == "text" {
            self.write_text(node, !group_opacity, group_transform.is_none())?;
        } else if let Ok((fill_path, line_path)) = node.paths() {
            let path = if node.kind == "line" || !node.fills.iter().any(|p| p.visible) {
                &line_path
            } else {
                &fill_path
            };
            self.write_shape(node, path, !group_opacity, group_transform.is_none())?;
            if has_children && node.clip {
                let d = path_data(&fill_path);
                if !d.is_empty() {
                    clip_path_data = Some(d);
                }
            }
        }
        let clipped = if let Some(d) = clip_path_data {
            let cid = self.clip_id();
            let rule = if node.fill_even_odd() {
                " clip-rule=\"evenodd\""
            } else {
                ""
            };
            let _ = writeln!(self.defs, "  <clipPath id=\"{cid}\">");
            let _ = writeln!(self.defs, "    <path d=\"{d}\"{rule}/>");
            let _ = writeln!(self.defs, "  </clipPath>");
            let _ = writeln!(self.body, "  <g clip-path=\"url(#{cid})\">");
            true
        } else {
            false
        };
        for child in &node.children {
            self.write_node(doc, child)?;
        }
        if clipped {
            self.body.push_str("  </g>\n");
        }
        if node.kind != "text" {
            self.write_individual_strokes(node, !group_opacity, group_transform.is_none())?;
        }
        if group {
            self.body.push_str("  </g>\n");
        }
        Ok(())
    }
}

/// Export one page as a standalone SVG document. The viewBox is the exact
/// union of the root nodes' transformed path bounds.
pub fn export_svg(doc: &Document, page_id: &str) -> Result<String, String> {
    export_svg_with_fonts(doc, page_id, None)
}

fn extend_box_bounds(
    min: &mut (f64, f64),
    max: &mut (f64, f64),
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    world: Transform,
) {
    for p in [
        world.point(crate::math::Point::new(x0, y0)),
        world.point(crate::math::Point::new(x1, y0)),
        world.point(crate::math::Point::new(x1, y1)),
        world.point(crate::math::Point::new(x0, y1)),
    ] {
        if p.x.is_finite() && p.y.is_finite() {
            min.0 = min.0.min(p.x);
            min.1 = min.1.min(p.y);
            max.0 = max.0.max(p.x);
            max.1 = max.1.max(p.y);
        }
    }
}

fn accumulate_viewbox_bounds(
    doc: &Document,
    id: &str,
    parent: Transform,
    fonts: Option<&crate::font::Fonts>,
    min: &mut (f64, f64),
    max: &mut (f64, f64),
    depth: usize,
) {
    if depth > 256 {
        return;
    }
    let Some(node) = doc.nodes.get(id) else {
        return;
    };
    if !node.visible || node.opacity <= 0. {
        return;
    }
    let world = parent.concat(node.transform);
    let mut has_clip_bounds = false;
    if node.kind == "text" {
        if !node.text.is_empty() {
            let (w, h) = if node.width > 0. && node.height > 0. {
                (node.width, node.height)
            } else if let Some(layout) =
                fonts.and_then(|f| f.node_layout(node, crate::font::node_wrap_limit(node)).ok())
            {
                let lw = if node.width > 0. {
                    node.width
                } else {
                    layout.width.max(1.)
                };
                let lh = if node.height > 0. {
                    node.height
                } else {
                    layout.height.max(node.font_size.max(1.))
                };
                (lw, lh)
            } else {
                let chars = node.text.chars().count().max(1) as f64;
                let lw = if node.width > 0. {
                    node.width
                } else {
                    (chars * node.font_size * 0.6).max(1.)
                };
                let lh = if node.height > 0. {
                    node.height
                } else {
                    node.font_size.max(1.)
                };
                (lw, lh)
            };
            extend_box_bounds(min, max, 0., 0., w, h, world);
        }
    } else {
        if let Ok((fill, line)) = node.paths()
            && let Some(b) = bounds::paths_bounds(&fill, &line, world)
        {
            min.0 = min.0.min(b.x);
            min.1 = min.1.min(b.y);
            max.0 = max.0.max(b.x + b.width);
            max.1 = max.1.max(b.y + b.height);
            has_clip_bounds = true;
        }
        if node
            .strokes
            .iter()
            .any(|s| crate::individual_stroke::weights_for(node, s).is_some())
        {
            for s in node
                .strokes
                .iter()
                .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
            {
                let band = crate::individual_stroke::styled_band_path(
                    node.width,
                    node.height,
                    node.radii,
                    node.smoothing,
                    crate::individual_stroke::weights_for(node, s).unwrap_or([s.width; 4]),
                    &s.align,
                    &s.join,
                    0.,
                    crate::individual_stroke::node_corner_styles(node),
                );
                if let Some(b) = bounds::path_bounds(&band, world) {
                    min.0 = min.0.min(b.x);
                    min.1 = min.1.min(b.y);
                    max.0 = max.0.max(b.x + b.width);
                    max.1 = max.1.max(b.y + b.height);
                }
            }
        }
    }
    if !node.children.is_empty() && !(node.clip && has_clip_bounds) {
        for child in &node.children {
            accumulate_viewbox_bounds(doc, child, world, fonts, min, max, depth + 1);
        }
    }
}

/// Export one page as a standalone SVG document, optionally using loaded `Fonts`
/// for exact typography layout metrics (`leadingTrim`, `hangingPunctuation`,
/// `hangingList`).
pub fn export_svg_with_fonts(
    doc: &Document,
    page_id: &str,
    fonts: Option<&crate::font::Fonts>,
) -> Result<String, String> {
    // Compound brushes are authored as one colored guide; their per-layer
    // geometry lives in disposable derived children. Resolve on a private copy
    // so the caller's document is untouched. Embedded fd-raster references are
    // materialized before SVG href emission so the output never leaks an
    // internal document reference.
    let mut resolved = None;
    if doc.has_raster_assets() {
        let mut copy = doc.clone();
        copy.materialize_rasters()?;
        resolved = Some(copy);
    }
    if crate::vector_brush::has_layered_brushes(doc) || crate::connectors::has_connector_labels(doc)
    {
        let copy = match resolved.as_mut() {
            Some(copy) => copy,
            None => {
                resolved = Some(doc.clone());
                resolved.as_mut().unwrap()
            }
        };
        crate::vector_brush::resolve_layers(copy)?;
        crate::connectors::resolve_labels(copy, None)?;
    }
    let doc = resolved.as_ref().unwrap_or(doc);
    let page = doc
        .pages
        .iter()
        .find(|p| p.id == page_id)
        .ok_or_else(|| format!("Unknown page {page_id}"))?;
    let mut min = (f64::MAX, f64::MAX);
    let mut max = (f64::MIN, f64::MIN);
    for id in &page.children {
        accumulate_viewbox_bounds(doc, id, Transform::default(), fonts, &mut min, &mut max, 0);
    }
    if min.0 > max.0 || min.1 > max.1 {
        min = (0., 0.);
        max = (0., 0.);
    }
    let width = max.0 - min.0;
    let height = max.1 - min.1;
    let mut writer = Writer {
        doc,
        color_settings: doc.color_management,
        fonts,
        body: String::new(),
        defs: String::new(),
        gradient_counter: 0,
        clip_counter: 0,
        element_counter: 0,
        markers_written: false,
    };
    for id in &page.children {
        writer.write_node(doc, id)?;
    }
    let mut svg = String::new();
    let _ = writeln!(
        svg,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"{} {} {} {}\">",
        g6(width),
        g6(height),
        g6(min.0),
        g6(min.1),
        g6(width),
        g6(height)
    );
    if !writer.defs.is_empty() {
        let _ = writeln!(svg, "<defs>");
        svg.push_str(&writer.defs);
        let _ = writeln!(svg, "</defs>");
    }
    svg.push_str(&writer.body);
    let _ = writeln!(svg, "</svg>");
    Ok(svg)
}

#[cfg(test)]
mod tests;
