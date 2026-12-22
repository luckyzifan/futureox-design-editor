use super::{Align, GridTrack, Value, json};
use crate::layout::GridTrackBase;

pub(super) fn track_size_json(track: GridTrack) -> Value {
    match track {
        GridTrack::Fixed { value } => json!({
            "minSizing": { "type": "FIXED", "value": value },
            "maxSizing": { "type": "FIXED", "value": value },
        }),
        GridTrack::Flex { value } => json!({
            "minSizing": { "type": "FLEX", "value": value },
            "maxSizing": { "type": "FLEX", "value": value },
        }),
        GridTrack::Hug => json!({
            "minSizing": { "type": "HUG", "value": 0.0 },
            "maxSizing": { "type": "HUG", "value": 0.0 },
        }),
        GridTrack::MinMax { base, min, max } => {
            let min_sizing = match min {
                Some(v) => json!({ "type": "FIXED", "value": v }),
                None => match base {
                    GridTrackBase::Fixed(v) => json!({ "type": "FIXED", "value": v }),
                    GridTrackBase::Flex(v) => json!({ "type": "FLEX", "value": v }),
                    GridTrackBase::Hug => json!({ "type": "HUG", "value": 0.0 }),
                },
            };
            let max_sizing = match max {
                Some(v) => json!({ "type": "FIXED", "value": v }),
                None => match base {
                    GridTrackBase::Fixed(v) => json!({ "type": "FIXED", "value": v }),
                    GridTrackBase::Flex(v) => json!({ "type": "FLEX", "value": v }),
                    GridTrackBase::Hug => json!({ "type": "HUG", "value": 0.0 }),
                },
            };
            let mut obj = serde_json::Map::new();
            obj.insert("minSizing".into(), min_sizing);
            obj.insert("maxSizing".into(), max_sizing);
            if let (GridTrackBase::Flex(flex_v), Some(_), Some(_)) = (base, min, max) {
                obj.insert("futureoxFlexWeight".into(), json!(flex_v));
            }
            Value::Object(obj)
        }
    }
}

pub(super) fn grid_child_align_enum(align: Option<Align>) -> &'static str {
    match align {
        Some(Align::Start) => "MIN",
        Some(Align::Center | Align::UnsafeCenter) => "CENTER",
        Some(Align::End | Align::UnsafeEnd) => "MAX",
        Some(Align::Stretch) => "STRETCH",
        _ => "AUTO",
    }
}
