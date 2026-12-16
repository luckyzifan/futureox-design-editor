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
use std::fmt::Write;

/// C `%g` with 6 significant digits: fixed notation when the decimal
/// exponent is in `[-4, 6)`, otherwise scientific with a two-digit
/// exponent; trailing zeros trimmed. Non-finite values fail closed to `0`.
pub fn g6(value: f64) -> String {
    if !value.is_finite() || value == 0. {
        return "0".into();
    }
    let sci = format!("{value:.5e}");
    let (mantissa, exponent) = sci.split_once('e').expect("scientific form");
    let exponent: i32 = exponent.parse().expect("exponent digits");
    let trim = |s: &str| -> String {
        let mut s = s.to_string();
        if s.contains('.') {
            while s.ends_with('0') {
                s.pop();
            }
            if s.ends_with('.') {
                s.pop();
            }
        }
        s
    };
    if (-4..6).contains(&exponent) {
        let precision = (5 - exponent).max(0) as usize;
        trim(&format!("{value:.precision$}"))
    } else {
        let sign = if exponent < 0 { '-' } else { '+' };
        format!("{}e{sign}{:02}", trim(mantissa), exponent.abs())
    }
}

/// XML text escaping for attribute values and text nodes.
pub fn escape_xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(c),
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

/// `(#rrggbb, opacity multiplier)` for a stored color string.
fn color_attr(color: &str) -> Option<(String, f64)> {
    let (r, g, b, a) = parse_hex_color(color)?;
    Some((format!("#{r:02x}{g:02x}{b:02x}"), f64::from(a) / 255.))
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
    let mut out = String::new();
    let coord = |out: &mut String, v: f64| {
        let _ = write!(out, "{} ", g6(v));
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
                        let _ = write!(
                            out,
                            "A{} {} 0 0 {} ",
                            g6(radius.x.abs()),
                            g6(radius.y.abs()),
                            u8::from(sweep * radius.x * radius.y > 0.)
                        );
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
    out.trim_end().to_string()
}

struct Writer<'a> {
    doc: &'a Document,
    color_settings: Option<crate::color::ColorSettings>,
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
    fn write_gradient(&mut self, paint: &crate::scene::Paint) -> Option<String> {
        if paint.stops.is_empty() {
            return None;
        }
        let id = self.gradient_id();
        let angle_rad = paint.angle.to_radians();
        let (tag, geometry) = match paint.kind.as_str() {
            "linear" => {
                let spread = match paint.spread_method {
                    Some(crate::scene::GradientSpread::Repeat) => " spreadMethod=\"repeat\"",
                    Some(crate::scene::GradientSpread::Reflect) => " spreadMethod=\"reflect\"",
                    _ => "",
                };
                (
                    "linearGradient",
                    format!(
                        "x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\"{spread}",
                        g6(0.5 - angle_rad.cos() * 0.5),
                        g6(0.5 - angle_rad.sin() * 0.5),
                        g6(0.5 + angle_rad.cos() * 0.5),
                        g6(0.5 + angle_rad.sin() * 0.5)
                    ),
                )
            }
            "radial" | "diamond" => ("radialGradient", "cx=\"0.5\" cy=\"0.5\" r=\"0.5\"".into()),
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
    fn paint_fill(&mut self, paint: &crate::scene::Paint) -> Result<Option<(String, f64)>, String> {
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
                .write_gradient(paint)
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
            let cell_w = (tile.size[0].max(1.0) + tile.spacing[0].max(0.0)).max(1.0);
            let cell_h = (tile.size[1].max(1.0) + tile.spacing[1].max(0.0)).max(1.0);
            let img_w = tile.size[0].max(1.0);
            let img_h = tile.size[1].max(1.0);
            let id = self.gradient_id();
            let _ = writeln!(
                self.defs,
                "  <pattern id=\"{id}\" patternUnits=\"userSpaceOnUse\" width=\"{}\" height=\"{}\">",
                g6(cell_w),
                g6(cell_h),
            );
            let _ = writeln!(
                self.defs,
                "    <image href=\"{uri}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>",
                g6(img_w),
                g6(img_h),
            );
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
            Marker::Circle => "fx-marker-circle",
            Marker::Diamond => "fx-marker-diamond",
            Marker::Square => "fx-marker-square",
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
        let common = "viewBox=\"-3 -2 3 4\" markerWidth=\"3\" markerHeight=\"4\" refX=\"0\" refY=\"0\" orient=\"auto-start-reverse\" markerUnits=\"strokeWidth\"";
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
            "  <marker id=\"fx-marker-bar\" {common}><path d=\"M 0 -1.5 L 0 1.5\" fill=\"none\" stroke=\"context-stroke\" stroke-width=\"1\"/></marker>"
        );
    }

    fn stroke_attrs(&mut self, out: &mut String, stroke: &Stroke) -> Result<(), String> {
        if let Some((color, opacity)) = self.paint_fill(&stroke.paint)? {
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
        if !stroke.dash.trim().is_empty() {
            let _ = write!(out, " stroke-dasharray=\"{}\"", escape_xml(&stroke.dash));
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
                if let Some((fill, opacity)) = self.paint_fill(paint)? {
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
                self.stroke_attrs(&mut out, stroke)?;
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
            let Some((fill, opacity)) = self.paint_fill(&stroke.paint)? else {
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
            if let Some((fill, opacity)) = self.paint_fill(paint)? {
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
    // Compound brushes are authored as one colored guide; their per-layer
    // geometry lives in disposable derived children. Resolve on a private copy
    // so the caller's document is untouched.
    let mut resolved = None;
    if crate::vector_brush::has_layered_brushes(doc) || crate::connectors::has_connector_labels(doc)
    {
        let mut copy = doc.clone();
        crate::vector_brush::resolve_layers(&mut copy)?;
        crate::connectors::resolve_labels(&mut copy, None)?;
        resolved = Some(copy);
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
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if !node.visible {
            continue;
        }
        let Ok((fill, line)) = node.paths() else {
            continue;
        };
        if let Some(b) = bounds::paths_bounds(&fill, &line, node.transform) {
            min.0 = min.0.min(b.x);
            min.1 = min.1.min(b.y);
            max.0 = max.0.max(b.x + b.width);
            max.1 = max.1.max(b.y + b.height);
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
                if let Some(b) = bounds::path_bounds(&band, node.transform) {
                    min.0 = min.0.min(b.x);
                    min.1 = min.1.min(b.y);
                    max.0 = max.0.max(b.x + b.width);
                    max.1 = max.1.max(b.y + b.height);
                }
            }
        }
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
mod tests {
    use super::*;
    use serde_json::json;

    fn node(kind: &str, name: &str, extra: serde_json::Value) -> Node {
        let mut value = json!({
            "id": format!("{kind}-{name}"),
            "kind": kind,
            "name": name,
            "width": 0.,
            "height": 0.,
        });
        if let (Some(base), Some(add)) = (value.as_object_mut(), extra.as_object()) {
            for (k, v) in add {
                base.insert(k.clone(), v.clone());
            }
        }
        serde_json::from_value(value).expect("valid node")
    }

    fn doc_with_page(nodes: Vec<Node>) -> Document {
        let page = crate::scene::Page {
            id: "page".into(),
            name: "Page 1".into(),
            children: nodes.iter().map(|n| n.id.clone()).collect(),
            background: "#ffffff".into(),
            guides: Vec::new(),
            variable_modes: Default::default(),
        };
        serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "doc",
            "name": "Doc",
            "pages": [page],
            "nodes": nodes
                .iter()
                .map(|n| (n.id.clone(), serde_json::to_value(n).unwrap()))
                .collect::<serde_json::Map<String, serde_json::Value>>(),
        }))
        .expect("valid document")
    }

    #[test]
    fn g6_formats_like_c_percent_g() {
        assert_eq!(g6(123.456_789), "123.457");
        assert_eq!(g6(0.000_001_234_567_89), "1.23457e-06");
        assert_eq!(g6(1_000_000.), "1e+06");
        assert_eq!(g6(1_234_567.), "1.23457e+06");
        assert_eq!(g6(0.5), "0.5");
        assert_eq!(g6(3.), "3");
        assert_eq!(g6(12.), "12");
        assert_eq!(g6(0.000_1), "0.0001");
        assert_eq!(g6(-2.5), "-2.5");
        assert_eq!(g6(0.), "0");
        assert_eq!(g6(f64::NAN), "0");
    }

    #[test]
    fn escapes_xml_specials() {
        assert_eq!(escape_xml("a<b>&\"c\""), "a&lt;b&gt;&amp;&quot;c&quot;");
    }

    #[test]
    fn exports_a_rectangle_with_reference_id_and_order() {
        let rect = node(
            "rectangle",
            "Card",
            json!({"width": 100., "height": 50., "fills": [{"kind": "solid", "color": "#ff0000"}]}),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        // id scheme <kind>%d_<dataName>.
        assert!(svg.contains("id=\"rect0_Card\""), "{svg}");
        // Attribute order: geometry before fill; transform last when present.
        let element = svg.lines().find(|l| l.contains("rect0_Card")).unwrap();
        let d_at = element.find(" d=").unwrap();
        let fill_at = element.find("fill=").unwrap();
        assert!(d_at < fill_at);
        // %g coordinates: 100 and 50, never 100.0/50.0.
        assert!(
            element.contains("d=\"M 0 0 L 100 0 L 100 50 L 0 50 Z\""),
            "{element}"
        );
        assert!(svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100\" height=\"50\" viewBox=\"0 0 100 50\">"
        ));
    }

    #[test]
    fn opacity_evenodd_and_transform_emit_in_order() {
        let rect = node(
            "rectangle",
            "Odd",
            json!({
                "width": 10., "height": 10., "opacity": 0.5,
                "transform": [1., 0., 0., 1., 5., 7.],
                "fills": [{"kind": "solid", "color": "#00ff0080"}]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        let element = svg.lines().find(|l| l.contains("rect0")).unwrap();
        let opacity_at = element.find("opacity=").unwrap();
        let rule_at = element.find("fill-rule=").unwrap();
        let d_at = element.find(" d=").unwrap();
        let fill_at = element.find("fill=").unwrap();
        let fill_opacity_at = element.find("fill-opacity=").unwrap();
        let transform_at = element.rfind("transform=").unwrap();
        assert!(
            opacity_at < rule_at
                && rule_at < d_at
                && d_at < fill_at
                && fill_at < fill_opacity_at
                && fill_opacity_at < transform_at
        );
        // 0x80/255 alpha, six significant digits.
        assert!(element.contains("fill-opacity=\"0.501961\""), "{element}");
    }

    #[test]
    fn nonzero_network_rule_omits_the_evenodd_attribute() {
        let rect = node(
            "rectangle",
            "NonZero",
            json!({
                "width": 10., "height": 10.,
                "network": {"vertices": [], "edges": [], "fillRule": "nonzero"},
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        assert!(!svg.contains("fill-rule"), "{svg}");
    }

    #[test]
    fn linear_gradient_gets_a_def_and_url_reference() {
        let rect = node(
            "rectangle",
            "Grad",
            json!({
                "width": 40., "height": 40.,
                "fills": [{
                    "kind": "linear", "color":"#000000", "angle": 90.,
                    "stops": [
                        {"offset": 0., "color": "#ff0000"},
                        {"offset": 1., "color": "#0000ff"}
                    ]
                }]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        assert!(svg.contains("<linearGradient id=\"gradient0\""), "{svg}");
        assert!(svg.contains("fill=\"url(#gradient0)\""), "{svg}");
        assert!(
            svg.contains("x1=\"0.5\" y1=\"0\" x2=\"0.5\" y2=\"1\""),
            "{svg}"
        );
    }

    #[test]
    fn linear_gradient_spread_method_is_exported_and_pad_stays_omitted() {
        let spread = |method: Option<&str>| {
            let mut fill = json!({
                "kind": "linear", "color": "#000000", "angle": 90.,
                "stops": [
                    {"offset": 0., "color": "#ff0000"},
                    {"offset": 1., "color": "#0000ff"}
                ]
            });
            if let Some(method) = method {
                fill["spreadMethod"] = json!(method);
            }
            node(
                "rectangle",
                "Grad",
                json!({"width": 40., "height": 40., "fills": [fill]}),
            )
        };
        for (method, expected) in [("repeat", "repeat"), ("reflect", "reflect")] {
            let mut doc = doc_with_page(vec![spread(Some(method))]);
            doc.schema_version = crate::scene::GRADIENT_SPREAD_SCHEMA;
            let svg = export_svg(&doc, "page").unwrap();
            assert!(
                svg.contains(&format!("spreadMethod=\"{expected}\"")),
                "{svg}"
            );
        }
        let svg = export_svg(&doc_with_page(vec![spread(None)]), "page").unwrap();
        assert!(!svg.contains("spreadMethod"), "{svg}");
    }

    #[test]
    fn stroke_attributes_and_dash_follow_fill() {
        let line = node(
            "line",
            "Wire",
            json!({
                "width": 30., "height": 0.,
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#123456"},
                    "width": 2.5, "cap": "butt", "join": "miter", "dash": "4 2"
                }]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![line]), "page").unwrap();
        let element = svg.lines().find(|l| l.contains("line0")).unwrap();
        let fill_at = element.find("fill=\"none\"").unwrap();
        let stroke_at = element.find("stroke=").unwrap();
        assert!(fill_at < stroke_at);
        assert!(element.contains("stroke=\"#123456\""));
        assert!(element.contains("stroke-width=\"2.5\""));
        assert!(element.contains("stroke-linecap=\"butt\""));
        assert!(element.contains("stroke-linejoin=\"miter\""));
        assert!(element.contains("stroke-dasharray=\"4 2\""));
    }

    #[test]
    fn text_is_absolute_without_text_anchor() {
        let text = node(
            "text",
            "Label",
            json!({
                "text": "Hello <world>", "fontSize": 16.,
                "transform": [1., 0., 0., 1., 8., 9.],
                "fills": [{"kind": "solid", "color": "#000000"}]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![text]), "page").unwrap();
        let element = svg.lines().find(|l| l.contains("text0")).unwrap();
        assert!(element.contains("font-size=\"16\""));
        assert!(element.contains("x=\"8\" y=\"25\""));
        assert!(!element.contains("text-anchor"));
        assert!(element.contains(">Hello &lt;world&gt;</text>"));
    }

    #[test]
    fn parent_opacity_wraps_children_once() {
        let child = node(
            "rectangle",
            "Child",
            json!({
                "width": 4., "height": 4.,
                "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}]
            }),
        );
        let frame = node(
            "frame",
            "Root",
            json!({"width": 10., "height": 10., "opacity": 0.5, "children": [child.id]}),
        );
        let svg = export_svg(&doc_with_page(vec![frame, child]), "page").unwrap();
        assert!(svg.contains("<g opacity=\"0.5\">"), "{svg}");
        let frame_line = svg
            .lines()
            .find(|line| line.contains("frame0_Root"))
            .unwrap();
        assert!(!frame_line.contains("opacity="), "{frame_line}");
        let child_line = svg
            .lines()
            .find(|line| line.contains("rect1_Child"))
            .unwrap();
        assert!(child_line.contains("fill-opacity=\"0.5\""), "{child_line}");
        assert!(!child_line.contains(" opacity="), "{child_line}");
    }

    #[test]
    fn children_render_after_parent_in_depth_first_order() {
        let child = node(
            "rectangle",
            "Child",
            json!({
                "width": 4., "height": 4.,
                "transform": [1., 0., 0., 1., 2., 2.],
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            }),
        );
        let frame = node(
            "frame",
            "Root",
            json!({"width": 10., "height": 10., "children": [child.id]}),
        );
        let svg = export_svg(&doc_with_page(vec![frame, child]), "page").unwrap();
        let frame_at = svg.find("frame0_Root").unwrap();
        let child_at = svg.find("rect1_Child").unwrap();
        assert!(frame_at < child_at);
    }

    #[test]
    fn compound_brush_keeps_every_layer_color() {
        let square = json!({
            "fillRule": "evenodd",
            "vertices": [{"id": "s0", "x": -3., "y": -3.}, {"id": "s1", "x": 3., "y": -3.},
                {"id": "s2", "x": 3., "y": 3.}, {"id": "s3", "x": -3., "y": 3.}],
            "edges": [
                {"id": "se0", "from": "s0", "to": "s1"}, {"id": "se1", "from": "s1", "to": "s2"},
                {"id": "se2", "from": "s2", "to": "s3"}, {"id": "se3", "from": "s3", "to": "s0"},
            ],
        });
        let diamond = json!({
            "fillRule": "evenodd",
            "vertices": [{"id": "d0", "x": 0., "y": -4.}, {"id": "d1", "x": 4., "y": 0.},
                {"id": "d2", "x": 0., "y": 4.}, {"id": "d3", "x": -4., "y": 0.}],
            "edges": [
                {"id": "de0", "from": "d0", "to": "d1"}, {"id": "de1", "from": "d1", "to": "d2"},
                {"id": "de2", "from": "d2", "to": "d3"}, {"id": "de3", "from": "d3", "to": "d0"},
            ],
        });
        let brush = node(
            "vector",
            "Compound",
            json!({
                "width": 100., "height": 10., "fills": [],
                "network": {
                    "fillRule": "evenodd",
                    "vertices": [{"id": "a", "x": 0., "y": 5.}, {"id": "b", "x": 100., "y": 5.}],
                    "edges": [{"id": "ab", "from": "a", "to": "b"}],
                },
                "vectorBrush": {
                    "source": square.clone(), "mode": "stretch", "width": 10.,
                    "spacing": 4., "seed": 1, "rotation": 0., "rotationVariance": 0.,
                    "scaleVariance": 0., "scatter": 0., "followTangent": true,
                    "sourceBounds": [-4., -4., 4., 4.],
                    "layers": [
                        {"source": square, "color": "#00ff00", "opacity": 1.},
                        {"source": diamond, "color": "#0000ff", "opacity": 0.5},
                    ],
                },
            }),
        );
        let svg = export_svg(&doc_with_page(vec![brush]), "page").unwrap();
        assert!(svg.contains("#00ff00"), "{svg}");
        assert!(svg.contains("#0000ff"), "{svg}");
    }

    #[test]
    fn unknown_page_errors_and_invisible_nodes_are_skipped() {
        let doc = doc_with_page(vec![]);
        assert!(export_svg(&doc, "nope").is_err());
        let hidden = node(
            "rectangle",
            "Ghost",
            json!({"width": 5., "height": 5., "visible": false}),
        );
        let svg = export_svg(&doc_with_page(vec![hidden]), "page").unwrap();
        assert!(!svg.contains("rect0"));
    }

    #[test]
    fn image_fills_degrade_to_no_fill_without_failing() {
        let rect = node(
            "rectangle",
            "Pic",
            json!({
                "width": 10., "height": 10.,
                "fills": [{"kind": "image", "color":"#ffffff", "image": "data:image/png;base64,AAAA"}]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        assert!(svg.contains("fill=\"none\""), "{svg}");
    }

    #[test]
    fn issue_2638_gradient_paint_opacity_is_not_squared_in_stop_opacity() {
        let rect = node(
            "rectangle",
            "GradHalf",
            json!({
                "width": 100.,
                "height": 100.,
                "fills": [{
                    "kind": "linear",
                    "color": "#ff0000",
                    "opacity": 0.5,
                    "angle": 0.,
                    "stops": [
                        { "offset": 0., "color": "#ff0000" },
                        { "offset": 1., "color": "#0000ff80" }
                    ]
                }]
            }),
        );
        let svg = export_svg(&doc_with_page(vec![rect]), "page").unwrap();
        let rect_line = svg
            .lines()
            .find(|line| line.contains("rect0_GradHalf"))
            .unwrap();
        assert!(rect_line.contains("fill-opacity=\"0.5\""), "{rect_line}");
        // Opaque stop 0 must NOT emit stop-opacity="0.5" (which squared opacity to 0.25!).
        let stop0 = svg
            .lines()
            .find(|line| line.contains("offset=\"0\""))
            .unwrap();
        assert!(
            !stop0.contains("stop-opacity"),
            "stop 0 should not duplicate paint.opacity: {stop0}"
        );
        // Half-alpha stop 1 (#0000ff80, alpha = 128/255 ≈ 0.501961) keeps ONLY stop alpha, not ~0.251!
        let stop1 = svg
            .lines()
            .find(|line| line.contains("offset=\"1\""))
            .unwrap();
        assert!(
            stop1.contains("stop-opacity=\"0.501961\""),
            "stop 1 should carry only stop alpha (~0.501961), got: {stop1}"
        );
    }

    #[test]
    fn text_does_not_double_translate_container_wraps_children_and_dash_is_escaped() {
        // Pure-translated text must not emit both x/y offset and matrix translation.
        let t_trans = node(
            "text",
            "Translated",
            json!({
                "text": "Hi", "fontSize": 16.,
                "transform": [1., 0., 0., 1., 12., 20.],
                "fills": [{"kind": "solid", "color": "#000000"}]
            }),
        );
        let t_rot = node(
            "text",
            "Rotated",
            json!({
                "text": "Rot", "fontSize": 16.,
                "transform": [0., 1., -1., 0., 30., 40.],
                "fills": [{"kind": "solid", "color": "#000000"}]
            }),
        );
        let svg_text = export_svg(&doc_with_page(vec![t_trans, t_rot]), "page").unwrap();
        let line_trans = svg_text.lines().find(|l| l.contains("Translated")).unwrap();
        assert!(line_trans.contains("x=\"12\" y=\"36\""), "{line_trans}");
        assert!(!line_trans.contains("transform="), "{line_trans}");
        let line_rot = svg_text.lines().find(|l| l.contains("Rotated")).unwrap();
        assert!(line_rot.contains("x=\"0\" y=\"16\""), "{line_rot}");
        assert!(
            line_rot.contains("transform=\"matrix(0 1 -1 0 30 40)\""),
            "{line_rot}"
        );

        // Transformed + clipped container wraps children in <g transform> + <g clip-path> without duplicating parent transform.
        let child = node(
            "rectangle",
            "Inner",
            json!({
                "width": 20., "height": 20.,
                "transform": [1., 0., 0., 1., 5., 6.],
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            }),
        );
        let frame = node(
            "frame",
            "Host",
            json!({
                "width": 50., "height": 50., "clip": true,
                "transform": [1., 0., 0., 1., 100., 200.],
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "children": [child.id]
            }),
        );
        let mut container_doc = doc_with_page(vec![frame.clone(), child.clone()]);
        container_doc.pages[0].children = vec![frame.id.clone()];
        let svg_cont = export_svg(&container_doc, "page").unwrap();
        assert!(
            svg_cont.contains("<g transform=\"matrix(1 0 0 1 100 200)\">"),
            "{svg_cont}"
        );
        assert!(svg_cont.contains("<clipPath id=\"clip0\">"), "{svg_cont}");
        assert!(
            svg_cont.contains("<g clip-path=\"url(#clip0)\">"),
            "{svg_cont}"
        );
        let host_path = svg_cont
            .lines()
            .find(|l| l.contains("frame0_Host"))
            .unwrap();
        assert!(
            !host_path.contains("transform="),
            "parent path must not duplicate group transform: {host_path}"
        );

        // stroke.dash must be XML-escaped and gradient paint.opacity must not apply twice.
        let dashed_grad = node(
            "rectangle",
            "Esc",
            json!({
                "width": 40., "height": 40.,
                "fills": [{
                    "kind": "linear", "color": "#000000", "opacity": 0.5, "angle": 0.,
                    "stops": [{"offset": 0., "color": "#ff0000"}, {"offset": 1., "color": "#0000ff"}]
                }],
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#000000"},
                    "width": 2., "dash": "4\"<&>2"
                }]
            }),
        );
        let svg_esc = export_svg(&doc_with_page(vec![dashed_grad]), "page").unwrap();
        assert!(
            svg_esc.contains("stroke-dasharray=\"4&quot;&lt;&amp;&gt;2\""),
            "{svg_esc}"
        );
        assert!(svg_esc.contains("fill-opacity=\"0.5\""), "{svg_esc}");
        assert!(
            !svg_esc.contains("stop-opacity=\"0.5\""),
            "paint.opacity must not double-apply on stops: {svg_esc}"
        );
    }
}
