//! Foreign shared-style synchronization on `.sketch` export (paint and text).
use super::sketch_export::{
    ExportedImages, SketchStyleParts, export_paint, export_style_parts, shared_style_model_matches,
    sketch_id,
};
use super::sketch_styles::export_sketch_shared_text_style;
use super::{Error, Result, SketchExportRefusal, apply_shared_style_fade, modern_blurs, shared_corners};
use crate::math::Transform;
use crate::scene::{Document, Paint};
use serde_json::{Value, json};

/// Resolve an imported foreign style wire UUID to the live design-system key.
/// Reopened documents keep `L/S1` as the style key and preserve the original
/// native UUID in `userInfo.sharedStyleIds[U1] = "L/S1"`.
fn foreign_style_key(system: &crate::design_system::DesignSystem, wire: &str) -> Option<String> {
    if system.styles.contains_key(wire) {
        return Some(wire.to_owned());
    }
    let ids = system.sketch_containers.get("sharedStyleIds")?;
    if let Some(mapped) = ids.get(wire).and_then(Value::as_str)
        && system.styles.contains_key(mapped)
    {
        return Some(mapped.to_owned());
    }
    if let Some(map) = ids.as_object() {
        for (key, value) in map {
            if key.eq_ignore_ascii_case(wire)
                && let Some(mapped) = value.as_str()
                && system.styles.contains_key(mapped)
            {
                return Some(mapped.to_owned());
            }
        }
    }
    None
}

fn write_foreign_description(local: &mut Value, fidelity: Option<&Value>) {
    let description = fidelity
        .and_then(|style| style.get("userDescription"))
        .and_then(Value::as_str);
    if let Some(object) = local.as_object_mut() {
        match description {
            Some(text) => {
                object.insert("userDescription".into(), json!(text));
            }
            None => {
                object.remove("userDescription");
            }
        }
    }
}

/// Write an edited foreign layer style back into `foreignLayerStyles`.
/// Unchanged styles keep the imported container bytes. The instance override
/// remains a shared-style id, so the fill, stroke and effect stay one style.
pub(super) fn sync_foreign_paint_styles(
    document: &mut Value,
    doc: &Document,
    images: &mut ExportedImages,
) -> Result<()> {
    let Some(system) = doc.design_system.as_ref() else {
        return Ok(());
    };
    let Some(entries) = document
        .get_mut("foreignLayerStyles")
        .and_then(Value::as_array_mut)
    else {
        return Ok(());
    };
    for entry in entries {
        let Some(local_id) = entry
            .pointer("/localSharedStyle/do_objectID")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(style_key) = foreign_style_key(system, &local_id) else {
            continue;
        };
        let Some(shared) = system.styles.get(&style_key) else {
            continue;
        };
        if shared.kind != "paint" {
            continue;
        };
        let fidelity = system
            .sketch_containers
            .get("sharedStyleFidelity")
            .and_then(|styles| styles.get(&style_key));
        let model_matches = fidelity
            .and_then(|style| style.get("model"))
            .is_some_and(|stored| shared_style_model_matches(stored, shared));
        if let Some(local) = entry.get_mut("localSharedStyle").filter(|v| v.is_object()) {
            local["name"] = json!(shared.name);
            write_foreign_description(local, fidelity);
            if let Some(value) = local.get_mut("value") {
                shared_corners::write(value, shared.sketch_corners.as_ref(), fidelity);
            }
            apply_shared_style_fade(local, system, &style_key);
        }
        if model_matches {
            continue;
        }
        let mut lossy = Vec::new();
        let mut paints = Vec::new();
        if let Some(values) = shared.value.as_array() {
            for value in values {
                let Ok(paint) = serde_json::from_value::<Paint>(value.clone()) else {
                    continue;
                };
                if let Some(part) = export_paint(&paint, images, [1., 1.], &mut lossy)? {
                    paints.push(part);
                }
            }
        }
        let SketchStyleParts {
            borders,
            shadows,
            inner_shadows,
            blur,
            additional_blurs,
            border_options,
        } = export_style_parts(
            &shared.strokes,
            &shared.effects,
            &mut lossy,
            images,
            [1., 1.],
            false,
            Transform::default(),
        )?;
        if !lossy.is_empty() {
            return Err(Error::SketchRefusal(
                SketchExportRefusal::ForeignStyleLoss {
                    style: local_id,
                    losses: lossy.join(","),
                },
            ));
        }
        let Some(local) = entry.get_mut("localSharedStyle").filter(|v| v.is_object()) else {
            continue;
        };
        local["name"] = json!(shared.name);
        write_foreign_description(local, fidelity);
        let Some(value) = local.get_mut("value") else {
            continue;
        };
        if !value.is_object() {
            *value = json!({"_class": "style"});
        }
        value["fills"] = Value::Array(paints);
        value["borders"] = Value::Array(borders);
        value["shadows"] = Value::Array(shadows);
        value["innerShadows"] = Value::Array(inner_shadows);
        value["blurs"] = modern_blurs(&blur, additional_blurs);
        value["blur"] = blur;
        let color_controls = shared
            .effects
            .iter()
            .find(|effect| effect.kind == "color-controls")
            .and_then(|effect| {
                effect.color_controls.map(|controls| {
                    json!({
                        "_class": "colorControls",
                        "isEnabled": effect.visible,
                        "brightness": controls.brightness,
                        "contrast": controls.contrast,
                        "saturation": controls.saturation,
                        "hue": controls.hue
                    })
                })
            })
            .unwrap_or_else(|| {
                json!({
                    "_class": "colorControls",
                    "isEnabled": false,
                    "brightness": 0.,
                    "contrast": 1.,
                    "saturation": 1.,
                    "hue": 0.
                })
            });
        value["colorControls"] = color_controls;
        if let Some(limit) = border_options.get("miterLimit") {
            value["miterLimit"] = limit.clone();
        }
        if let Some(marker) = border_options.get("startMarkerType") {
            value["startMarkerType"] = marker.clone();
        }
        if let Some(marker) = border_options.get("endMarkerType") {
            value["endMarkerType"] = marker.clone();
        }
        value["borderOptions"] = border_options;
        apply_shared_style_fade(local, system, &style_key);
    }
    Ok(())
}

/// Write edited foreign text styles back into `foreignTextStyles`. Text styles
/// have no corners or paint fills; they still carry name, description, fade,
/// encoded attributes and marker metadata from the installed release.
pub(super) fn sync_foreign_text_styles(
    document: &mut Value,
    doc: &Document,
    images: &mut ExportedImages,
) -> Result<()> {
    let Some(system) = doc.design_system.as_ref() else {
        return Ok(());
    };
    let Some(entries) = document
        .get_mut("foreignTextStyles")
        .and_then(Value::as_array_mut)
    else {
        return Ok(());
    };
    for entry in entries {
        let Some(local_id) = entry
            .pointer("/localSharedStyle/do_objectID")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(style_key) = foreign_style_key(system, &local_id) else {
            continue;
        };
        let Some(shared) = system.styles.get(&style_key) else {
            continue;
        };
        if shared.kind != "text" {
            continue;
        }
        let fidelity = system
            .sketch_containers
            .get("sharedStyleFidelity")
            .and_then(|styles| styles.get(&style_key));
        let model_matches = fidelity
            .and_then(|style| style.get("model"))
            .is_some_and(|stored| shared_style_model_matches(stored, shared));
        if !model_matches {
            let exported = export_sketch_shared_text_style(
                doc, &style_key, shared, system, images,
            )?;
            if let Some(local) = entry.get_mut("localSharedStyle").filter(|v| v.is_object()) {
                let old_id = local.get("do_objectID").cloned();
                let old_value_id = local.pointer("/value/do_objectID").cloned();
                let mut next = exported;
                if let Some(old_id) = old_id {
                    next["do_objectID"] = old_id;
                }
                if next["value"].is_object() {
                    next["value"]["do_objectID"] = old_value_id
                        .unwrap_or_else(|| json!(sketch_id(&format!("{local_id}-value"))));
                }
                *local = next;
            }
        }
        if let Some(local) = entry.get_mut("localSharedStyle").filter(|v| v.is_object()) {
            local["name"] = json!(shared.name);
            write_foreign_description(local, fidelity);
            apply_shared_style_fade(local, system, &style_key);
        }
    }
    Ok(())
}

