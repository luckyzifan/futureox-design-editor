use crate::{
    layout::{Align, Layout},
    prototype::Overflow,
    scene::{ExportSetting, LayoutGrid, Node},
};
use serde_json::{Map, Value};

/// Parse Figma `targetAspectRatio: { value: { x, y } }` (or the model array).
pub(super) fn fig_target_aspect_ratio(value: Option<&Value>) -> Option<[f64; 2]> {
    let raw = value?;
    let (x, y) = if let Some(items) = raw.as_array() {
        if items.len() != 2 {
            return None;
        }
        (items[0].as_f64()?, items[1].as_f64()?)
    } else {
        let vec = raw.get("value").unwrap_or(raw);
        (vec.get("x")?.as_f64()?, vec.get("y")?.as_f64()?)
    };
    (x.is_finite() && y.is_finite() && x > 0. && y > 0.).then_some([x, y])
}

pub(super) fn fig_target_aspect_ratio_json([x, y]: [f64; 2]) -> Value {
    serde_json::json!({ "value": { "x": x, "y": y } })
}

pub(super) fn exported_target_aspect_ratio(n: &Node) -> Option<[f64; 2]> {
    if let Some(ratio) = n
        .target_aspect_ratio
        .as_deref()
        .copied()
        .filter(|[x, y]| x.is_finite() && y.is_finite() && *x > 0. && *y > 0.)
    {
        return Some(ratio);
    }
    (n.constrain_proportions
        && n.width.is_finite()
        && n.height.is_finite()
        && n.width > 0.
        && n.height > 0.)
        .then_some([n.width, n.height])
}

pub(super) fn write_proportion_fields(n: &Node, m: &mut Map<String, Value>) {
    if n.constrain_proportions {
        m.insert("proportionsConstrained".into(), Value::Bool(true));
    }
    if let Some(ratio) = exported_target_aspect_ratio(n) {
        m.insert(
            "targetAspectRatio".into(),
            fig_target_aspect_ratio_json(ratio),
        );
    }
}

pub(super) fn apply_dev_status(
    change: &Value,
    kind: &str,
    node: &mut crate::scene::Node,
    untranslated: &mut Vec<String>,
) {
    if !matches!(kind, "frame" | "section") {
        return;
    }
    if let Some(status) = change.get("devStatus").and_then(Value::as_str) {
        match status {
            "READY" | "READY_FOR_DEV" => node.dev_status = Some("ready".into()),
            "COMPLETED" => node.dev_status = Some("completed".into()),
            other => untranslated.push(format!("devStatus={other}")),
        }
    }
}

pub(super) fn export_settings(value: &Value) -> (Vec<ExportSetting>, Vec<Value>, bool) {
    export_settings_impl(value, true)
}

pub(super) fn export_settings_scale_only(value: &Value) -> (Vec<ExportSetting>, bool) {
    let (settings, _, incomplete) = export_settings_impl(value, false);
    (settings, incomplete)
}

fn export_settings_impl(value: &Value, allow_absolute: bool) -> (Vec<ExportSetting>, Vec<Value>, bool) {
    let Some(items) = value.as_array() else { return (Vec::new(), Vec::new(), true); };
    let mut incomplete = items.len() > 16;
    let mut retained_fields = Vec::new();
    let mut settings = Vec::new();
    for (raw_index, item) in items.iter().take(16).enumerate() {
        let parsed = (|| {
            let format = match item["imageType"].as_str()? {
                "PNG" => "png",
                "JPG" | "JPEG" => "jpeg",
                "SVG" | "SVG_STRING" => "svg",
                "PDF" => "pdf",
                _ => return None,
            };
            let (scale, abs_entry) = match item.get("constraint") {
                None => (1., None),
                Some(c) if matches!(c["type"].as_str(), Some("CONTENT_SCALE" | "SCALE")) => {
                    let s = c["value"].as_f64()?;
                    if !(0.001..=128.).contains(&s) {
                        return None;
                    }
                    (s, None)
                }
                Some(c) if allow_absolute && matches!(c["type"].as_str(), Some("CONTENT_WIDTH" | "WIDTH" | "CONTENT_HEIGHT" | "HEIGHT")) => {
                    let px = c["value"].as_f64()?;
                    if !px.is_finite() || px.fract() != 0. || !(1. ..=16384.).contains(&px) {
                        return None;
                    }
                    let scale_type = if matches!(c["type"].as_str(), Some("CONTENT_WIDTH" | "WIDTH")) { 1 } else { 2 };
                    (0., Some((px as u64, scale_type)))
                }
                _ => return None,
            };
            let suffix = match item.get("suffix") {
                None => "",
                Some(suffix) => suffix.as_str()?,
            };
            let suffix_has_forbidden = |value: &str| -> bool {
                if value
                    .chars()
                    .any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
                {
                    return true;
                }
                if value.contains('/') {
                    if value.starts_with('/') || value.contains("//") {
                        return true;
                    }
                    let segments: Vec<&str> = value.split('/').collect();
                    for (idx, segment) in segments.iter().enumerate() {
                        if *segment == "." || *segment == ".." {
                            return true;
                        }
                        if segment.is_empty() && idx + 1 < segments.len() {
                            return true;
                        }
                    }
                }
                false
            };
            if suffix.encode_utf16().count() > 80 || suffix_has_forbidden(suffix) {
                return None;
            }
            Some((
                ExportSetting {
                    id: format!("fig-export-{raw_index}"),
                    format: format.into(),
                    scale,
                    suffix: suffix.into(),
                    include_bounding_box: item["useAbsoluteBounds"].as_bool().filter(|value| *value),
                },
                abs_entry,
            ))
        })();
        let mut row_fields = Map::new();
        let mut unsupported_option = item
            .get("useAbsoluteBounds")
            .is_some_and(|value| !value.is_boolean())
            || item["svgAnimated"] == true
            || item["svgForceStrokeMasks"] == true
            || item["svgDataName"] == true
            || item["useBicubicSampler"] == true;
        if let Some(contents_only) = item.get("contentsOnly") {
            match contents_only.as_bool() {
                Some(false) => {
                    if allow_absolute {
                        row_fields.insert("contentsOnly".into(), Value::Bool(false));
                    } else {
                        unsupported_option = true;
                    }
                }
                Some(true) => {}
                None => unsupported_option = true,
            }
        }
        if let Some(profile) = item.get("colorProfile") {
            match profile.as_str() {
                Some("DOCUMENT") => {}
                Some("SRGB") => {
                    if allow_absolute {
                        row_fields.insert("colorProfile".into(), Value::String("SRGB".into()));
                    } else {
                        unsupported_option = true;
                    }
                }
                Some("DISPLAY_P3" | "DISPLAY_P3_V4") => {
                    if allow_absolute {
                        row_fields
                            .insert("colorProfile".into(), Value::String("DISPLAY_P3".into()));
                    } else {
                        unsupported_option = true;
                    }
                }
                _ => unsupported_option = true,
            }
        }
        if let Some(outline) = item.get("svgOutlineText") {
            match outline.as_bool() {
                Some(false) => {
                    if allow_absolute {
                        row_fields.insert("svgOutlineText".into(), Value::Bool(false));
                    } else {
                        unsupported_option = true;
                    }
                }
                Some(true) => {
                    if !allow_absolute {
                        unsupported_option = true;
                    }
                }
                None => unsupported_option = true,
            }
        }
        if let Some(id_mode) = item.get("svgIDMode") {
            match id_mode.as_str() {
                Some("IF_NEEDED") => {}
                Some("ALWAYS") => {
                    if allow_absolute {
                        row_fields.insert("svgIncludeId".into(), Value::Bool(true));
                    } else {
                        unsupported_option = true;
                    }
                }
                _ => unsupported_option = true,
            }
        }
        for id_key in ["svgIdAttribute", "svgIncludeId"] {
            if let Some(flag) = item.get(id_key) {
                match flag.as_bool() {
                    Some(true) => {
                        if allow_absolute {
                            row_fields.insert("svgIncludeId".into(), Value::Bool(true));
                        } else {
                            unsupported_option = true;
                        }
                    }
                    Some(false) => {}
                    None => unsupported_option = true,
                }
            }
        }
        if let Some(simplify) = item.get("svgSimplifyStroke") {
            match simplify.as_bool() {
                Some(false) => {
                    if allow_absolute {
                        row_fields.insert("svgSimplifyStroke".into(), Value::Bool(false));
                    } else {
                        unsupported_option = true;
                    }
                }
                Some(true) => {}
                None => unsupported_option = true,
            }
        }
        incomplete |= parsed.is_none() || unsupported_option;
        if let Some((setting, abs_entry)) = parsed {
            let out_index = settings.len();
            if setting.include_bounding_box == Some(true) && allow_absolute {
                row_fields.insert("useAbsoluteBounds".into(), Value::Bool(true));
            }
            if let Some((abs_px, scale_type)) = abs_entry {
                row_fields.insert("absoluteSize".into(), serde_json::json!(abs_px));
                row_fields.insert("visibleScaleType".into(), serde_json::json!(scale_type));
            }
            settings.push(setting);
            if !row_fields.is_empty() {
                retained_fields.push(serde_json::json!({
                    "index": out_index,
                    "fields": Value::Object(row_fields)
                }));
            }
        }
    }
    (settings, retained_fields, incomplete)
}

pub(super) fn layout_grids(value: &Value) -> (Vec<LayoutGrid>, bool) {
    let Some(items) = value.as_array() else { return (Vec::new(), true); };
    let grid_limit = crate::capacity::layout_grids_limit();
    let mut incomplete = items.len() > grid_limit;
    let grids = items.iter().take(grid_limit).filter_map(|item| {
        let parsed = (|| {
            let axis = match (item["pattern"].as_str()?, item["axis"].as_str()) {
                ("GRID", _) => "uniform",
                ("STRIPES", Some("X")) => "column",
                ("STRIPES", Some("Y")) => "row",
                _ => return None,
            };
            let alignment = if axis == "uniform" { "start" } else {
                match item["type"].as_str()? {
                    "MIN" => "start",
                    "MAX" => "end",
                    "CENTER" => "center",
                    "STRETCH" => "stretch",
                    _ => return None,
                }
            };
            let section_size = if alignment == "stretch" { None } else { Some(item["sectionSize"].as_f64()?) };
            let count = if axis == "uniform" { 0 } else {
                match item["numSections"].as_u64()? {
                    0x7fffffff => 0,
                    n @ 0..=64 => n as u32,
                    _ => return None,
                }
            };
            let numeric = |value: &Value, field: &str, default| match value.get(field) {
                None => Some(default), Some(value) => value.as_f64(),
            };
            let gutter = if axis == "uniform" { 0. } else { numeric(item, "gutterSize", 0.)? };
            let margin = if axis == "uniform" || alignment == "center" { 0. } else { numeric(item, "offset", 0.)? };
            let rgba = &item["color"];
            let [r, g, b, opacity] = [numeric(rgba, "r", 1.)?, numeric(rgba, "g", 0.)?,
                numeric(rgba, "b", 0.)?, numeric(rgba, "a", 0.1)?];
            if [r,g,b,opacity].iter().any(|c| !(0. ..=1.).contains(c)) { return None; }
            let byte = |n: f64| (n * 255.).round() as u8;
            let color = format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b));
            let grid = LayoutGrid { axis: axis.into(), count, gutter, margin, color,
                visible: item["visible"] != false, opacity, alignment: Some(alignment.into()), section_size };
            grid.validate(None).ok()?;
            Some(grid)
        })();
        incomplete |= parsed.is_none();
        parsed
    }).collect();
    (grids, incomplete)
}

pub(super) fn prototype_overflow(value: &Value) -> Option<Overflow> {
    match value.as_str()? {
        "NONE" | "NO_SCROLLING" => Some(Overflow::None),
        "HORIZONTAL" | "HORIZONTAL_SCROLLING" => Some(Overflow::Horizontal),
        "VERTICAL" | "VERTICAL_SCROLLING" => Some(Overflow::Vertical),
        "BOTH" | "BOTH_DIRECTIONS" | "HORIZONTAL_AND_VERTICAL" | "HORIZONTAL_AND_VERTICAL_SCROLLING" => Some(Overflow::Both),
        _ => None,
    }
}

/// Fields that place node proportions need schema 7 when an instance
/// override carries either carrier.
pub(super) fn has_locked_aspect_fields(fields: &std::collections::BTreeMap<String, Value>) -> bool {
    fields.get("constrainProportions") == Some(&Value::Bool(true))
        || fields.contains_key("targetAspectRatio")
}

fn is_cleared_fig_target_aspect_ratio(value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    match value.as_object() {
        Some(obj) if obj.is_empty() => true,
        Some(obj) if obj.len() == 1 => obj.get("value").is_some_and(Value::is_null),
        _ => false,
    }
}

pub(super) fn import_proportion_override(
    key: &str,
    value: &Value,
    fields: &mut std::collections::BTreeMap<String, Value>,
    unsupported: &mut std::collections::BTreeSet<String>,
) {
    match key {
        "proportionsConstrained" => match value.as_bool() {
            Some(constrained) => {
                fields.insert("constrainProportions".into(), Value::Bool(constrained));
            }
            None => {
                unsupported.insert("proportionsConstrained".into());
            }
        },
        "targetAspectRatio" => match fig_target_aspect_ratio(Some(value)) {
            Some(ratio) => {
                fields.insert("targetAspectRatio".into(), serde_json::json!(ratio));
            }
            None if is_cleared_fig_target_aspect_ratio(value) => {
                fields.insert("targetAspectRatio".into(), Value::Null);
            }
            None => {
                unsupported.insert("targetAspectRatio".into());
            }
        },
        _ => {}
    }
}

pub(super) fn export_proportion_override(
    key: &str,
    value: &Value,
    out: &mut Map<String, Value>,
) -> Result<(), ()> {
    match key {
        "constrainProportions" => {
            let flag = value.as_bool().ok_or(())?;
            out.insert("proportionsConstrained".into(), Value::Bool(flag));
            Ok(())
        }
        "targetAspectRatio" => {
            if value.is_null() {
                // Kiwi encodes a cleared OptionalVector field as an empty message `{}`
                // (present on the override with its optional `value` vector omitted).
                out.insert("targetAspectRatio".into(), serde_json::json!({}));
                return Ok(());
            }
            let ratio = fig_target_aspect_ratio(Some(value)).ok_or(())?;
            out.insert("targetAspectRatio".into(), fig_target_aspect_ratio_json(ratio));
            Ok(())
        }
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::export_settings;
    use serde_json::json;

    #[test]
    fn fig_export_settings_admit_relative_folder_suffixes_and_reject_traversal() {
        let (ok, _, incomplete) = export_settings(&json!([
            { "imageType": "PNG", "suffix": "mdpi/", "constraint": { "type": "CONTENT_SCALE", "value": 1 } },
            { "imageType": "PNG", "suffix": "drawable/xhdpi/", "constraint": { "type": "CONTENT_SCALE", "value": 2 } }
        ]));
        assert!(!incomplete);
        assert_eq!(ok.len(), 2);
        assert_eq!(ok[0].suffix, "mdpi/");
        assert_eq!(ok[1].suffix, "drawable/xhdpi/");

        for bad in ["/abs", "a//b", "../escape", "a/./b", "a\\b", "x:y"] {
            let (parsed, _, bad_incomplete) = export_settings(&json!([
                { "imageType": "PNG", "suffix": bad, "constraint": { "type": "CONTENT_SCALE", "value": 1 } }
            ]));
            assert!(parsed.is_empty(), "suffix {bad:?} should be rejected");
            assert!(bad_incomplete);
        }
    }
}

/// Whether a wrapping FIG stack's single cross alignment, which places the
/// whole line group, can carry this line-group alignment without a warning.
pub(super) fn wrap_line_alignment_representable(layout: &Layout, alignment: Align) -> bool {
    if layout.align_content.is_some() {
        return matches!(alignment, Align::Start)
            || (alignment == Align::SpaceBetween && layout.wrap);
    }
    match alignment {
        Align::Start => true,
        Align::SpaceBetween => layout.wrap,
        Align::Center => matches!(layout.align, Align::Center | Align::UnsafeCenter),
        Align::End => matches!(layout.align, Align::End | Align::UnsafeEnd),
        _ => false,
    }
}
