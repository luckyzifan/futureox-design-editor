use serde_json::{Value, json};

pub(super) fn encode_repeat_modifier(rep: &crate::repeat::Repeat) -> Value {
    if rep.rotation.abs() > 1e-6 {
        json!({
            "type": "REPEAT",
            "repeatType": "RADIAL",
            "visible": true,
            "count": rep.count.max(2) as u64,
            "order": if rep.rotation < 0.0 { "REVERSE" } else { "FORWARD" },
        })
    } else {
        let axis = if rep.translation.y.abs() > 1e-6 && rep.translation.x.abs() <= 1e-6 {
            "Y"
        } else if rep.translation.x.abs() > 1e-6 && rep.translation.y.abs() > 1e-6 {
            "X_AND_Y"
        } else {
            "X"
        };
        json!({
            "type": "REPEAT",
            "repeatType": "LINEAR",
            "visible": true,
            "count": rep.count.max(2) as u64,
            "offset": { "x": rep.translation.x, "y": rep.translation.y },
            "axis": axis,
            "unitType": "PIXELS",
            "order": "FORWARD",
        })
    }
}
