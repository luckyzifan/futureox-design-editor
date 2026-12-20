use crate::{prototype::Overflow, scene::{ExportSetting, LayoutGrid, MAX_LAYOUT_GRIDS}};
use serde_json::Value;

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
            if suffix.encode_utf16().count() > 80 ||
                suffix.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
            {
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
        // These fields are the executable preset. Other options that
        // change the exported file must stay incomplete instead of looking done.
        incomplete |= parsed.is_none() || item.get("useAbsoluteBounds").is_some_and(|value| !value.is_boolean()) || item["contentsOnly"] == false ||
            item.get("colorProfile").is_some_and(|p| p != "DOCUMENT") ||
            item["svgOutlineText"] == true || item["svgAnimated"] == true ||
            item["svgForceStrokeMasks"] == true || item["svgDataName"] == true ||
            item["useBicubicSampler"] == true;
        if let Some((setting, abs_entry)) = parsed {
            let out_index = settings.len();
            settings.push(setting);
            if let Some((abs_px, scale_type)) = abs_entry {
                retained_fields.push(serde_json::json!({
                    "index": out_index,
                    "fields": { "absoluteSize": abs_px, "visibleScaleType": scale_type }
                }));
            }
        }
    }
    (settings, retained_fields, incomplete)
}

pub(super) fn layout_grids(value: &Value) -> (Vec<LayoutGrid>, bool) {
    let Some(items) = value.as_array() else { return (Vec::new(), true); };
    let mut incomplete = items.len() > MAX_LAYOUT_GRIDS;
    let grids = items.iter().take(MAX_LAYOUT_GRIDS).filter_map(|item| {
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
