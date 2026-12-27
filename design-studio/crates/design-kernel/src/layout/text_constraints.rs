use super::{Anchor, Constraints, Document, Node};

/// Sketch symbol instances reflow text inside resized boxes instead of scaling
/// font metrics (matching `components::scale_unpinned_sketch_subtree` and
/// preventing Sketch -> FD reopen drift when Smart Layout or parent containers
/// resize an instance between passes, #8005). Direct Figma/frame Scale
/// constraints on non-instance layers still scale text metrics (#5584).
pub(super) fn allows_text_constraint_scale(doc: &Document, node: &Node) -> bool {
    let Some(origin) = node.instance_origin.as_deref() else {
        return true;
    };
    if let Some(owner) = doc.nodes.get(&origin.owner) {
        if crate::interop::sketch_binding(doc, owner, "instanceOf").is_some() {
            return false;
        }
        if let Some(comp_id) = owner.instance.as_deref().map(|i| i.component_id.as_str())
            && let Some(master) = doc.nodes.get(comp_id)
            && crate::interop::sketch_binding(doc, master, "symbolID").is_some()
        {
            return false;
        }
    }
    if let Some(source) = doc.nodes.get(&origin.source)
        && (crate::interop::sketch_binding(doc, source, crate::sketch_keys::LEGACY_CONSTRAINTS)
            .is_some()
            || crate::interop::sketch_binding(
                doc,
                source,
                crate::interop::SKETCH_FIXED_UNPINNED_AXES,
            )
            .is_some())
    {
        return false;
    }
    true
}

/// Figma Scale constraints scale text content with its box. A proportional
/// parent resize produces one exact factor; if both axes scale by different
/// amounts, keep the glyph scale isotropic (geometric mean) while width and
/// height still follow their own axis.
pub(super) fn text_constraint_scale(
    constraints: &Constraints,
    ref_w: f64,
    ref_h: f64,
    w: f64,
    h: f64,
) -> Option<(f64, f64, f64)> {
    let axis_ratio = |mode: Anchor, old: f64, new: f64| {
        (mode == Anchor::Scale && old.is_finite() && new.is_finite() && old > 0. && new > 0.)
            .then(|| new / old)
            .filter(|ratio| ratio.is_finite() && *ratio > 0. && (*ratio - 1.).abs() > 1e-12)
    };
    let rx = axis_ratio(constraints.horizontal, ref_w, w);
    let ry = axis_ratio(constraints.vertical, ref_h, h);
    let factor = match (rx, ry) {
        (Some(x), Some(y)) => (x * y).sqrt(),
        (Some(x), None) => x,
        (None, Some(y)) => y,
        (None, None) => return None,
    };
    (factor.is_finite() && factor > 0.).then_some((factor, rx.unwrap_or(1.), ry.unwrap_or(1.)))
}

fn scaled_text_clamp(value: f64, lo: f64, hi: f64) -> f64 {
    if value.is_finite() {
        value.clamp(lo, hi)
    } else {
        lo
    }
}

/// Scale authored text metrics with a Figma Scale constraint. The constraint
/// solve already scales geometry; unchanged font metrics would then re-hug or
/// re-wrap back to the pre-resize box. Fixed pixel leading, spacing and run
/// overrides scale too so line layout keeps its proportions.
pub(super) fn scale_text_for_constraint(node: &mut Node, factor: f64, rx: f64, ry: f64) {
    if node.kind != "text" || !factor.is_finite() || factor <= 0. {
        return;
    }
    let clamp = scaled_text_clamp;
    node.font_size = clamp(node.font_size * factor, 1., 4096.);
    if let Some(style) = node.text_style.as_mut() {
        style.letter_spacing = clamp(style.letter_spacing * factor, -1000., 1000.);
        style.paragraph_spacing = clamp(style.paragraph_spacing * factor, 0., 10000.);
        style.paragraph_indent = clamp(style.paragraph_indent * factor, -10000., 10000.);
        if let Some(spacing) = style.list_spacing.as_mut() {
            *spacing = clamp(*spacing * factor, 0., 10000.);
        }
        if let Some(px) = style.line_height_pixels.as_mut() {
            *px = clamp(*px * factor, 0.1, 40960.);
        }
    }
    for run in node.text_runs.iter_mut() {
        if let Some(size) = run.font_size {
            run.font_size = Some(clamp(size * factor, 1., 4096.));
        }
        if let Some(spacing) = run.letter_spacing {
            run.letter_spacing = Some(clamp(spacing * factor, -1000., 1000.));
        }
        if let Some(offset) = run.baseline_offset {
            run.baseline_offset = Some(clamp(offset * factor, -4096., 4096.));
        }
        if let Some(paragraph) = run.paragraph.as_mut() {
            paragraph.minimum_line_height =
                clamp(paragraph.minimum_line_height * factor, 0., 10000.);
            paragraph.maximum_line_height = if paragraph.maximum_line_height == 0. {
                0.
            } else {
                clamp(
                    paragraph.maximum_line_height * factor,
                    paragraph.minimum_line_height,
                    10000.,
                )
            };
            paragraph.spacing = clamp(paragraph.spacing * factor, 0., 10000.);
            paragraph.indent = clamp(paragraph.indent * factor, -10000., 10000.);
        }
    }
    if let Some(sizing) = node.sizing.as_mut() {
        let scale_min = |value: f64, ratio: f64| {
            if value <= 0.01 {
                0.01
            } else {
                clamp(value * ratio, 0.01, 1e7)
            }
        };
        let scale_max = |value: f64, ratio: f64, min: f64| {
            if value >= 1e7 {
                1e7
            } else {
                clamp(value * ratio, min, 1e7)
            }
        };
        if (rx - 1.).abs() > 1e-12 {
            sizing.min_width = scale_min(sizing.min_width, rx);
            sizing.max_width = scale_max(sizing.max_width, rx, sizing.min_width);
        }
        if (ry - 1.).abs() > 1e-12 {
            sizing.min_height = scale_min(sizing.min_height, ry);
            sizing.max_height = scale_max(sizing.max_height, ry, sizing.min_height);
        }
    }
}

fn approx_json_equal(left: &serde_json::Value, right: &serde_json::Value) -> bool {
    use serde_json::Value;
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => {
            let (Some(a), Some(b)) = (a.as_f64(), b.as_f64()) else {
                return left == right;
            };
            (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.)
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| approx_json_equal(x, y))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter().all(|(key, value)| {
                    b.get(key)
                        .is_some_and(|other| approx_json_equal(value, other))
                })
        }
        _ => left == right,
    }
}

/// A source-retained Hug box (Sketch/FIG measured text) scales with a Scale
/// constraint. Recognize that proportional state so the fallback shaper does
/// not remeasure and rewrap the already-scaled source box.
pub(super) fn scaled_source_text_box(
    node: &Node,
    source: &serde_json::Value,
) -> Option<(f64, f64)> {
    if node.kind != "text" {
        return None;
    }
    let source_width = source.get("width")?.as_f64()?;
    let source_height = source.get("height")?.as_f64()?;
    let constraints = node.constraints.as_ref()?;
    if constraints.horizontal != Anchor::Scale || constraints.vertical != Anchor::Scale {
        return None;
    }
    if !(source_width.is_finite()
        && source_height.is_finite()
        && source_width > 0.
        && source_height > 0.
        && node.width.is_finite()
        && node.height.is_finite()
        && node.width > 0.
        && node.height > 0.)
    {
        return None;
    }
    let signature = crate::interop::source_text_layout_signature(source)?;
    if !(signature.font_size.is_finite()
        && signature.font_size > 0.
        && node.font_size.is_finite()
        && node.font_size > 0.)
    {
        return None;
    }
    let rx = node.width / source_width;
    let ry = node.height / source_height;
    let factor = node.font_size / signature.font_size;
    let (expected, expected_rx, expected_ry) = text_constraint_scale(
        constraints,
        source_width,
        source_height,
        node.width,
        node.height,
    )?;
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.);
    if !close(rx, expected_rx) || !close(ry, expected_ry) || !close(factor, expected) {
        return None;
    }
    let mut probe = crate::facet::sample_node("source-text-box", "text");
    probe.text = signature.text;
    probe.font_size = signature.font_size;
    probe.text_style = signature.text_style.map(Box::new);
    probe.text_runs.extend(signature.text_runs);
    probe.sizing = signature.sizing;
    scale_text_for_constraint(&mut probe, factor, rx, ry);
    approx_json_equal(
        &crate::interop::text_layout_signature(node),
        &crate::interop::text_layout_signature(&probe),
    )
    .then_some((node.width, node.height))
}
