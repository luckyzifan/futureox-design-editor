//! Editor-authored Sketch canvas grids (`⌃G` square / `⌃L` layout) have no
//! kernel model slot and live in `designSystem.sketchContainers`. Export
//! projects them to native `grid` / `layout` dictionaries and carries the
//! exact editor values in document `userInfo` so reopening is lossless.
use crate::scene::Document;
use serde_json::{Map, Value, json};

pub(super) const CONTAINER_KEY: &str = concat!("sketch", "CanvasGrids");

pub(super) fn entry<'a>(doc: &'a Document, id: &str) -> Option<&'a Value> {
    doc.design_system
        .as_ref()?
        .sketch_containers
        .get(CONTAINER_KEY)?
        .as_object()?
        .get(id)
        .filter(|value| value.is_object())
}

fn number(record: &Map<String, Value>, key: &str) -> Option<f64> {
    record
        .get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn integer(record: &Map<String, Value>, key: &str, min: f64, max: f64) -> Option<u32> {
    number(record, key)
        .filter(|value| value.fract() == 0. && (min..=max).contains(value))
        .map(|value| value as u32)
}

fn flag(record: &Map<String, Value>, key: &str, default: bool) -> bool {
    record.get(key).and_then(Value::as_bool).unwrap_or(default)
}

/// Project one editor entry into Sketch's native `layout` and `grid` fields.
pub(super) fn write_native(entry: &Value, layer: &mut Map<String, Value>) -> bool {
    let Some(record) = entry.as_object() else {
        return false;
    };
    let mut wrote = false;
    if let Some(layout) = record.get("layout").and_then(Value::as_object) {
        let columns_enabled = flag(layout, "columnsEnabled", true);
        let rows_enabled = flag(layout, "rowsEnabled", false);
        let outside = flag(layout, "outsideGutter", true);
        let columns = integer(layout, "columns", 1., 64.);
        let total_width = number(layout, "totalWidth").filter(|value| *value >= 1.);
        let offset = number(layout, "offset").filter(|value| value.abs() <= 1e7);
        let gutter_width =
            number(layout, "gutterWidth").filter(|value| (0. ..=1e5).contains(value));
        let gutter_height =
            number(layout, "gutterHeight").filter(|value| (0. ..=1e5).contains(value));
        if let (
            Some(columns),
            Some(total_width),
            Some(offset),
            Some(gutter_width),
            Some(gutter_height),
        ) = (columns, total_width, offset, gutter_width, gutter_height)
        {
            let gaps = columns as f64 - if outside { 0. } else { 1. };
            let column_width = (total_width - gutter_width * gaps) / columns as f64;
            if column_width.is_finite() && column_width >= 0.01 {
                layer.insert(
                    "layout".into(),
                    json!({
                        "_class": "layoutGrid",
                        "isEnabled": columns_enabled || rows_enabled,
                        "drawVertical": columns_enabled,
                        "drawHorizontal": rows_enabled,
                        "drawHorizontalLines": flag(layout, "horizontalLines", false),
                        "numberOfColumns": columns,
                        "columnWidth": column_width,
                        "gutterWidth": gutter_width,
                        "gutterHeight": gutter_height,
                        "guttersOutside": outside,
                        "horizontalOffset": offset,
                        "totalWidth": total_width,
                    }),
                );
                wrote = true;
            }
        }
    }
    if let Some(square) = record.get("square").and_then(Value::as_object) {
        let block_size = number(square, "blockSize").filter(|value| (1. ..=1024.).contains(value));
        let thick = integer(square, "thickEvery", 1., 64.);
        if let (Some(block_size), Some(thick)) = (block_size, thick) {
            layer.insert(
                "grid".into(),
                json!({
                    "_class": "simpleGrid",
                    "isEnabled": true,
                    "gridSize": block_size,
                    "thickGridTimes": thick,
                }),
            );
            wrote = true;
        }
    }
    wrote
}

pub(super) fn restore(
    document: &Value,
    containers: &mut std::collections::BTreeMap<String, Value>,
) {
    let Some(value) = document.pointer("/userInfo/com.futureox.design-kernel/sketchCanvasGrids")
    else {
        return;
    };
    if value.as_object().is_some_and(|map| !map.is_empty()) {
        containers.insert(CONTAINER_KEY.to_owned(), value.clone());
    }
}
