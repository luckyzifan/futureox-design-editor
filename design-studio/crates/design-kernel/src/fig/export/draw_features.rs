//! Native `.fig` write-back for editable vector brushes and path text.
//!
//! Import already reconstructs parametric `strokeBrushGuid` strokes and
//! `TEXT_PATH` labels. Export mirrors that exact representable subset so a
//! round trip preserves those features instead of refusing or discarding them.
use super::{Error, FigExporter, Map, Node, Value, json};

/// Whether a node's editable vector brush fits the native FIG brush wire
/// (`strokeBrushGuid` + parametric stroke settings). Source bounds, stacked
/// brush layers, stylus tilt, non-tangent stamps and fixed paint bindings have
/// no native field, so those stay fail-closed/refused instead of losing data.
pub(super) fn vector_brush_exportable(node: &Node) -> bool {
    let Some(brush) = node.vector_brush.as_deref() else {
        return false;
    };
    if node.kind != "vector"
        || node.network.is_none()
        || !node.children.is_empty()
        || node.instance.is_some()
        || node.instance_origin.is_some()
        || node.mask
        || node.boolean_operation.is_some()
        || node.path_offset != 0.
        || !node.style_refs.is_empty()
        || node.bindings.keys().any(|key| {
            key == "fill"
                || key == "stroke"
                || key.starts_with("fills.")
                || key.starts_with("strokes.")
        })
    {
        return false;
    }
    if !brush.follow_tangent
        || brush.source_bounds.is_some()
        || !brush.layers.is_empty()
        || brush.tilt_angle != 0.
        || brush.tilt_scale != 0.
        || !brush.tilt_samples.is_empty()
    {
        return false;
    }
    if node.fills.len() > 1 || node.strokes.len() > 1 || node.fills.is_empty() && node.strokes.is_empty() {
        return false;
    }
    true
}

/// Native TEXT_PATH carries a single tValue/forward anchor with zero normal
/// offset. Imported path text always matches; authored normal offsets remain
/// explicitly refused/discarded because FIG cannot encode them.
pub(super) fn text_path_exportable(node: &Node) -> bool {
    node.kind == "text"
        && node
            .text_path
            .as_deref()
            .is_some_and(|path| path.normal == 0.)
}

impl FigExporter<'_> {
    pub(super) fn encode_vector_brush_fields(
        &mut self,
        n: &Node,
        brush: &crate::vector_brush::VectorBrush,
        m: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let brush_gid = self.ensure_brush_master(brush)?;
        m.insert("fillPaints".into(), Value::Array(Vec::new()));
        let stroke_paint = n
            .fills
            .first()
            .or_else(|| n.strokes.first().map(|stroke| &stroke.paint));
        if let Some(paint) = stroke_paint {
            let mut sp = self.encode_paint(paint, None, Some(&n.id), "fills")?;
            if let Some(object) = sp.as_object_mut() {
                object.insert("visible".into(), json!(true));
            }
            m.insert("strokePaints".into(), Value::Array(vec![sp]));
        }
        m.insert("strokeWeight".into(), json!(brush.width.max(0.001)));
        m.insert("strokeAlign".into(), json!("CENTER"));
        m.insert("strokeCap".into(), json!("NONE"));
        m.insert("strokeJoin".into(), json!("ROUND"));
        m.insert("strokeBrushGuid".into(), super::guid_json(brush_gid));
        m.insert("strokeSeed".into(), json!(brush.seed as u64));
        let direction = match brush.direction.as_deref() {
            Some("backward") => Some("REVERSE"),
            Some("forward") => Some("FORWARD"),
            _ => None,
        };
        if brush.mode == "stretch" {
            if let Some(orientation) = direction {
                m.insert(
                    "stretchStrokeSettings".into(),
                    json!({ "orientation": orientation }),
                );
            }
        } else {
            let width = brush.width.max(0.001);
            m.insert(
                "scatterStrokeSettings".into(),
                json!({
                    "gap": (brush.spacing / width).max(0.001),
                    "wiggle": (brush.scatter / width).max(0.0),
                    "angularJitter": brush.rotation_variance.to_degrees(),
                    "rotation": brush.rotation.to_degrees(),
                    "sizeJitter": brush.scale_variance.clamp(0.0, 0.99),
                }),
            );
            if let Some(orientation) = direction {
                m.insert(
                    "stretchStrokeSettings".into(),
                    json!({ "orientation": orientation }),
                );
            }
        }
        if let Some(stroke) = n.strokes.iter().find(|stroke| !stroke.width_profile.is_empty()) {
            let points: Vec<Value> = stroke
                .width_profile
                .iter()
                .map(|point| {
                    json!({
                        "position": point.position,
                        "ascent": point.left * 0.5,
                        "descent": point.right * 0.5,
                        "segmentId": 0,
                    })
                })
                .collect();
            m.insert("variableWidthPoints".into(), Value::Array(points));
        }
        if let Some(dynamic) = n.dynamic_stroke.as_deref() {
            m.insert(
                "dynamicStrokeSettings".into(),
                json!({
                    "frequency": dynamic.frequency,
                    "wiggle": dynamic.wiggle,
                    "smoothen": dynamic.smoothen,
                }),
            );
        }
        Ok(())
    }
}
