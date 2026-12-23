//! Horizontal ruler entries describe X coordinates. Vertical ruler entries
//! describe Y coordinates. Both pages and frames own their ruler coordinates.
use crate::scene::{Document, Node, RulerGuide};
use serde_json::{Map, Value, json};

const AXES: [(&str, &str); 2] = [("horizontalRulerData", "x"), ("verticalRulerData", "y")];

pub(crate) fn import(
    node: &mut Node,
    owner: &str,
    wire_id: &str,
    layer: &Value,
    retained: &mut Map<String, Value>,
) -> Vec<RulerGuide> {
    let mut guides = Vec::new();
    let mut raw = Map::new();
    let mut excess = 0;
    for (key, axis) in AXES {
        let Some(data) = layer.get(key).and_then(Value::as_object) else {
            continue;
        };
        let positions = data.get("guides").and_then(Value::as_array);
        // Many large documents have two empty, zero-origin rulers per frame.
        let keep = node.kind == "page"
            || positions.is_some_and(|list| !list.is_empty())
            || data
                .get("base")
                .and_then(Value::as_f64)
                .is_some_and(|base| base != 0.)
            || data
                .keys()
                .any(|key| !matches!(key.as_str(), "_class" | "base" | "guides"));
        if keep {
            raw.insert(key.into(), Value::Object(data.clone()));
        }
        for (i, value) in positions.into_iter().flatten().enumerate() {
            // Sketch writes numbers; older compatible archives used {pos, ...}.
            let Some(position) = value
                .get("pos")
                .unwrap_or(value)
                .as_f64()
                .filter(|p| p.is_finite() && p.abs() <= 1e7)
            else {
                continue;
            };
            if guides.len() == 1000 {
                excess += 1;
                continue;
            }
            guides.push(RulerGuide {
                id: format!("sketch-guide-{wire_id}-{axis}-{i}"),
                axis: axis.into(),
                position,
            });
        }
    }
    if excess > 0 {
        node.bindings
            .insert("sketchGuidesTruncated".into(), excess.to_string());
    }
    if !raw.is_empty() {
        retained.insert(owner.to_owned(), Value::Object(raw));
    }
    guides
}

fn source_guide<'a>(raw: Option<&'a Value>, guide: &RulerGuide) -> Option<&'a Value> {
    let (owner_axis, index) = guide.id.strip_prefix("sketch-guide-")?.rsplit_once('-')?;
    let (_, axis) = owner_axis.rsplit_once('-')?;
    let (key, _) = AXES.into_iter().find(|(_, a)| *a == axis)?;
    raw?.get(key)?
        .get("guides")?
        .get(index.parse::<usize>().ok()?)
}

fn export_position(source: Option<&Value>, position: f64) -> Value {
    if let Some(original) = source {
        if original.get("pos").unwrap_or(original).as_f64() == Some(position) {
            return original.clone();
        }
        if let Some(fields) = original.as_object() {
            let mut fields = fields.clone();
            fields.insert("pos".into(), json!(position));
            return Value::Object(fields);
        }
    }
    json!(position)
}

pub(crate) fn export(
    doc: &Document,
    owner: &str,
    guides: &[RulerGuide],
    layer: &mut Map<String, Value>,
) {
    let raw = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("rulerData"))
        .and_then(|owners| owners.get(owner));
    for (key, axis) in AXES {
        let source = raw.and_then(|owner| owner.get(key));
        let entries: Vec<_> = guides
            .iter()
            .filter(|guide| guide.axis == axis)
            .map(|guide| export_position(source_guide(raw, guide), guide.position))
            .collect();
        if entries.is_empty() && source.is_none() {
            continue;
        }
        let mut data = source
            .cloned()
            .unwrap_or_else(|| json!({"_class": "rulerData", "base": 0}));
        if let Some(fields) = data.as_object_mut() {
            fields.insert("guides".into(), Value::Array(entries));
            layer.insert(key.into(), data);
        }
    }
}
