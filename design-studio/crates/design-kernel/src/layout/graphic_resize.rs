use super::{Document, Flow, SizeMode, resize};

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
    let (mut width, mut height) = (old_width * sx, old_height * sy);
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
        // A fixed text box follows the Graphic box without growing its type.
        // Hug text has no independent box, so its type participates in the
        // proportional scale.
        let sizing = node.sizing_value();
        // Non-uniform scaling cannot scale glyphs on two axes without
        // distorting them. Uniform Graphic scaling (the 2× Athens manual case)
        // scales Hug type; fixed text boxes keep their type at any ratio.
        let uniform = (sx.abs() - sy.abs()).abs() <= 1e-9 * sx.abs().max(sy.abs()).max(1.);
        if node.kind != "text"
            || (uniform && (sizing.width == SizeMode::Hug || sizing.height == SizeMode::Hug))
        {
            node.font_size = scaled(node.font_size, style, f64::MIN_POSITIVE, 1e7);
            if let Some(text) = node.text_style.as_mut() {
                text.letter_spacing = scaled(text.letter_spacing, style, -1000., 1000.);
                text.paragraph_spacing = scaled(text.paragraph_spacing, style, 0., 10000.);
                text.paragraph_indent = scaled(text.paragraph_indent, style, -10000., 10000.);
                if let Some(line) = text.line_height_pixels.as_mut() {
                    *line = scaled(*line, style, 0.1, 40960.);
                }
            }
        }
        for stroke in &mut node.strokes {
            stroke.width = scaled(stroke.width, style, 0., 10000.);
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
                scaled(layout.padding[0], sy, 0., 1e5),
                scaled(layout.padding[1], sx, 0., 1e5),
                scaled(layout.padding[2], sy, 0., 1e5),
                scaled(layout.padding[3], sx, 0., 1e5),
            ];
            let primary = if layout.mode == Flow::Vertical {
                sy
            } else {
                sx
            };
            layout.gap = scaled(layout.gap, primary, -1e5, 1e5);
            layout.line_gap = scaled(
                layout.line_gap,
                if layout.mode == Flow::Vertical {
                    sx
                } else {
                    sy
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
}
