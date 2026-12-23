use super::{Document, Flow, SizeMode, resize};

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
            node.font_size *= style;
            if let Some(text) = node.text_style.as_mut() {
                text.letter_spacing *= style;
                text.paragraph_spacing *= style;
                text.paragraph_indent *= style;
                if let Some(line) = text.line_height_pixels.as_mut() {
                    *line *= style;
                }
            }
        }
        for stroke in &mut node.strokes {
            stroke.width *= style;
            if let Some(weights) = stroke.side_weights.as_mut() {
                for weight in weights.iter_mut() {
                    *weight *= style;
                }
            }
        }
        if let Some(weights) = node.stroke_weights.as_mut() {
            for weight in weights.iter_mut() {
                *weight *= style;
            }
        }
        for effect in &mut node.effects {
            effect.radius *= style;
            effect.spread *= style;
            effect.x *= sx;
            effect.y *= sy;
        }
        if let Some(layout) = node.layout.as_mut() {
            layout.padding = [
                layout.padding[0] * sy,
                layout.padding[1] * sx,
                layout.padding[2] * sy,
                layout.padding[3] * sx,
            ];
            let primary = if layout.mode == Flow::Vertical {
                sy
            } else {
                sx
            };
            layout.gap *= primary;
            layout.line_gap *= if layout.mode == Flow::Vertical {
                sx
            } else {
                sy
            };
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
