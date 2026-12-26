use super::{Document, Flow, SizeMode, resize};

/// Descendants of a Graphic scale with the container, so their measured Hug
/// boxes and retained source text layouts must re-solve after a resize.
pub(super) fn graphic_member_ids(doc: &Document, scope: Option<&[String]>) -> rustc_hash::FxHashSet<String> {
    let mut members = rustc_hash::FxHashSet::default();
    let mut stack = Vec::new();
    let mut collect = |node: &crate::scene::Node| {
        if node.graphic {
            stack.extend(node.children.iter().cloned());
        }
    };
    if let Some(ids) = scope {
        for id in ids {
            collect(&doc.nodes[id]);
        }
    } else {
        doc.nodes.values().for_each(collect);
    }
    while let Some(id) = stack.pop() {
        if members.insert(id.clone()) {
            if let Some(node) = doc.nodes.get(&id) {
                stack.extend(node.children.iter().cloned());
            }
        }
    }
    members
}

/// Scale each dash length while keeping the authored separators. A Graphic
/// scales its dashed border as part of the material, like stroke width.
fn scale_dash_pattern(dash: &str, factor: f64) -> String {
    let mut out = String::with_capacity(dash.len());
    let mut token = String::new();
    let flush = |token: &mut String, out: &mut String| {
        if token.is_empty() {
            return;
        }
        match token.parse::<f64>() {
            Ok(value) if value.is_finite() => {
                let scaled = (value * factor).clamp(0., 1e7);
                out.push_str(&format!("{scaled}"));
            }
            _ => out.push_str(token),
        }
        token.clear();
    };
    for ch in dash.chars() {
        if ch == ',' || ch.is_whitespace() {
            flush(&mut token, &mut out);
            out.push(ch);
        } else {
            token.push(ch);
        }
    }
    flush(&mut token, &mut out);
    out
}

fn scaled(value: f64, factor: f64, lo: f64, hi: f64) -> f64 {
    let next = value * factor;
    if next.is_finite() {
        next.clamp(lo, hi)
    } else if next.is_nan() {
        lo
    } else if next.is_sign_positive() {
        hi
    } else {
        lo
    }
}

/// Resize the editable boxes within a Graphic. Keep a rotated child's basis
/// and appearance so Sketch can represent it as its original layer type.
pub(super) fn resize_graphic_member(
    doc: &mut Document,
    id: &str,
    sx: f64,
    sy: f64,
    parent_width: f64,
    parent_height: f64,
) {
    let node = doc.nodes.get_mut(id).unwrap();
    let (old_width, old_height) = (node.width, node.height);
    let center = node
        .transform
        .point(crate::math::Point::new(old_width * 0.5, old_height * 0.5));
    // Project parent scale onto the child's local basis so quarter-turned
    // (90°/270°) and arbitrarily rotated children scale along their visual
    // axes instead of swapping width and height (#6752).
    let [a, b, c, d, _, _] = node.transform.0;
    let len_x = a.hypot(b);
    let len_y = c.hypot(d);
    let local_sx = if len_x > 1e-12 {
        (sx * a).hypot(sy * b) / len_x
    } else {
        sx.abs()
    };
    let local_sy = if len_y > 1e-12 {
        (sx * c).hypot(sy * d) / len_y
    } else {
        sy.abs()
    };
    let (mut width, mut height) = (old_width * local_sx, old_height * local_sy);
    if node.kind == "text" {
        // Graphic resizing moves the measured text box by its center.
        // Hug axes are still sized by text layout, including wrapping.
        let sizing = node.sizing_value();
        if sizing.width == SizeMode::Hug {
            width = old_width;
        }
        if sizing.height == SizeMode::Hug {
            height = old_height;
        }
    }
    resize(node, width, height);
    let (width, height) = (node.width, node.height);
    let [a, b, c, d, _, _] = node.transform.0;
    node.transform.0[4] = center.x * sx - (a * width + c * height) * 0.5;
    node.transform.0[5] = center.y * sy - (b * width + d * height) * 0.5;
    // Sketch Graphics scale the visible material too: corner radii, stroke
    // widths, shadows, type and nested Stack metrics.
    let style = (sx.abs() * sy.abs()).sqrt();
    if style.is_finite() && style > 0. {
        let max = crate::interop::MAX_SKETCH_RADIUS;
        node.radii = node.radii.map(|radius| {
            if radius >= max {
                max
            } else {
                (radius * style).clamp(0., max)
            }
        });
        node.corner_radius = if node.corner_radius >= max {
            max
        } else {
            (node.corner_radius * style).clamp(0., max)
        };
        // Type participates in the Graphic's proportional scale even in fixed
        // boxes, rich-text runs and slight non-uniform drags (one-pixel
        // rounding). Glyph scale stays isotropic at the geometric mean.
        node.font_size = scaled(node.font_size, style, f64::MIN_POSITIVE, 1e7);
        if let Some(text) = node.text_style.as_mut() {
            text.letter_spacing = scaled(text.letter_spacing, style, -1000., 1000.);
            text.paragraph_spacing = scaled(text.paragraph_spacing, style, 0., 10000.);
            text.paragraph_indent = scaled(text.paragraph_indent, style, -10000., 10000.);
            if let Some(spacing) = text.list_spacing.as_mut() {
                *spacing = scaled(*spacing, style, 0., 10000.);
            }
            if let Some(line) = text.line_height_pixels.as_mut() {
                *line = scaled(*line, style, 0.1, 40960.);
            }
        }
        for run in node.text_runs.iter_mut() {
            if let Some(size) = run.font_size.as_mut() {
                *size = scaled(*size, style, f64::MIN_POSITIVE, 1e7);
            }
            if let Some(spacing) = run.letter_spacing.as_mut() {
                *spacing = scaled(*spacing, style, -1000., 1000.);
            }
            if let Some(offset) = run.baseline_offset.as_mut() {
                *offset = scaled(*offset, style, -10000., 10000.);
            }
            if let Some(paragraph) = run.paragraph.as_mut() {
                paragraph.minimum_line_height =
                    scaled(paragraph.minimum_line_height, style, 0., 40960.);
                paragraph.maximum_line_height =
                    scaled(paragraph.maximum_line_height, style, 0., 40960.);
                paragraph.spacing = scaled(paragraph.spacing, style, 0., 10000.);
                paragraph.indent = scaled(paragraph.indent, style, -10000., 10000.);
            }
        }
        for stroke in &mut node.strokes {
            stroke.width = scaled(stroke.width, style, 0., 10000.);
            stroke.dash_offset = scaled(stroke.dash_offset, style, -1e7, 1e7);
            if !stroke.dash.is_empty() {
                stroke.dash = scale_dash_pattern(&stroke.dash, style);
            }
            if let Some(weights) = stroke.side_weights.as_mut() {
                for weight in weights.iter_mut() {
                    *weight = scaled(*weight, style, 0., 10000.);
                }
            }
        }
        if let Some(weights) = node.stroke_weights.as_mut() {
            for weight in weights.iter_mut() {
                *weight = scaled(*weight, style, 0., 10000.);
            }
        }
        for effect in &mut node.effects {
            effect.radius = scaled(effect.radius, style, 0., 1000.);
            effect.spread = scaled(effect.spread, style, -1e7, 1e7);
            effect.x = scaled(effect.x, sx, -1e7, 1e7);
            effect.y = scaled(effect.y, sy, -1e7, 1e7);
        }
        if let Some(layout) = node.layout.as_mut() {
            layout.padding = [
                scaled(layout.padding[0], local_sy, 0., 1e5),
                scaled(layout.padding[1], local_sx, 0., 1e5),
                scaled(layout.padding[2], local_sy, 0., 1e5),
                scaled(layout.padding[3], local_sx, 0., 1e5),
            ];
            let primary = if layout.mode == Flow::Vertical {
                local_sy
            } else {
                local_sx
            };
            layout.gap = scaled(layout.gap, primary, -1e5, 1e5);
            layout.line_gap = scaled(
                layout.line_gap,
                if layout.mode == Flow::Vertical {
                    local_sx
                } else {
                    local_sy
                },
                -1e5,
                1e5,
            );
        }
    }
    if let Some(c) = &mut node.constraints {
        c.reference_width = Some(parent_width);
        c.reference_height = Some(parent_height);
    }
    let next_x = if old_width.abs() > 1e-9 {
        width / old_width
    } else {
        1.
    };
    let next_y = if old_height.abs() > 1e-9 {
        height / old_height
    } else {
        1.
    };
    let children = node.children.clone();
    for child in children {
        resize_graphic_member(doc, &child, next_x, next_y, width, height);
    }
}

#[cfg(test)]
mod issue_6175_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn graphic_resize_clamps_scaled_text_and_style_metrics() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 42,
            "id": "doc",
            "name": "Graphic text scale",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["g"]}],
            "nodes": {
                "g": {
                    "id": "g", "kind": "frame", "graphic": true,
                    "width": 2000, "height": 2000, "children": ["t"]
                },
                "t": {
                    "id": "t", "kind": "text", "text": "Title",
                    "width": 10, "height": 10, "fontSize": 20000,
                    "sizing": {"width": "hug", "height": "hug"},
                    "textStyle": {
                        "letterSpacing": 10,
                        "paragraphSpacing": 200,
                        "paragraphIndent": -20,
                        "lineHeightPixels": 100
                    }
                }
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        resize_graphic_member(&mut doc, "t", 1000., 1000., 2000., 2000.);
        doc.validate().unwrap();
        let node = &doc.nodes["t"];
        assert_eq!(node.font_size, 1e7);
        let style = node.text_style.as_ref().unwrap();
        assert_eq!(style.letter_spacing, 1000.);
        assert_eq!(style.paragraph_spacing, 10000.);
        assert_eq!(style.paragraph_indent, -10000.);
        assert_eq!(style.line_height_pixels, Some(40960.));
    }

    #[test]
    fn issue_6752_graphic_nonuniform_resize_respects_quarter_turn_axes() {
        for (label, transform) in [
            ("90deg", [0., 1., -1., 0., 80., 40.]),
            ("270deg", [0., -1., 1., 0., 20., 60.]),
        ] {
            let mut doc: Document = serde_json::from_value(json!({
                "schemaVersion": 42,
                "id": "doc",
                "name": "Graphic rotated child",
                "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["g"]}],
                "nodes": {
                    "g": {
                        "id": "g", "kind": "frame", "graphic": true,
                        "width": 200., "height": 100., "children": ["r"]
                    },
                    "r": {
                        "id": "r", "kind": "rectangle",
                        "width": 20., "height": 60.,
                        "transform": transform,
                        "constraints": {"referenceWidth": 100., "referenceHeight": 100.}
                    }
                }
            }))
            .unwrap();
            doc.validate().unwrap();
            super::super::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
            let r = &doc.nodes["r"];
            // Local width (20) lies along parent Y (sy=1) -> visual height stays 20.
            // Local height (60) lies along parent X (sx=2) -> visual width doubles to 120.
            assert!(
                (r.width - 20.).abs() < 1e-6,
                "{label}: local width (visual height) should stay 20, got {}",
                r.width
            );
            assert!(
                (r.height - 120.).abs() < 1e-6,
                "{label}: local height (visual width) should double to 120, got {}",
                r.height
            );
        }
    }
}
