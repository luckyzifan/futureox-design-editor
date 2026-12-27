//! Encode node `ExportSettings` and their advanced `.fig` Kiwi options
//! (`useAbsoluteBounds`, `contentsOnly`, `colorProfile`, `svgIDMode`,
//! `svgOutlineText`, `svgSimplifyStroke`).
use super::{FigExporter, Map, Node, Value, has_fig_node_untranslated, json};

const SUPPORTED_FIG_EXPORT_FIELDS: &[&str] = &[
    "absoluteSize",
    "visibleScaleType",
    "useAbsoluteBounds",
    "contentsOnly",
    "colorProfile",
    "svgOutlineText",
    "svgIncludeId",
    "svgIdAttribute",
    "svgSimplifyStroke",
];

impl FigExporter<'_> {
    pub(super) fn encode_node_export_settings(&mut self, n: &Node, m: &mut Map<String, Value>) {
        let preset_note = has_fig_node_untranslated(self.doc, n, "exportSettings")
            || has_fig_node_untranslated(self.doc, n, "导出预设");
        if n.export_settings.is_empty() {
            if preset_note {
                self.note_fidelity(
                    "export-preset-options-not-expressible-in-fig",
                    "exportSettings",
                    Some(&n.id),
                );
            }
            return;
        }
        let format_fields: Option<Vec<Value>> =
            crate::interop::sketch_binding(self.doc, n, "sketchExportFormatFields")
                .and_then(|raw| serde_json::from_str(raw).ok());
        let mut preset_options_omitted = preset_note;
        if let Some(list) = format_fields.as_ref() {
            for entry in list {
                if let Some(fields) = entry.get("fields").and_then(Value::as_object)
                    && fields
                        .keys()
                        .any(|key| !SUPPORTED_FIG_EXPORT_FIELDS.contains(&key.as_str()))
                {
                    preset_options_omitted = true;
                }
            }
        }
        let exps: Vec<Value> = n
            .export_settings
            .iter()
            .enumerate()
            .filter_map(|(index, es)| {
                let img_type = match es.format.to_ascii_lowercase().as_str() {
                    "png" => "PNG",
                    "jpg" | "jpeg" => "JPG",
                    "svg" => "SVG",
                    "pdf" | "pdf-vector" => "PDF",
                    _ => {
                        if self.omitted_preset_formats.len() < 16 {
                            let sanitized: String = es
                                .format
                                .to_ascii_uppercase()
                                .chars()
                                .filter(|c| {
                                    c.is_ascii_uppercase()
                                        || c.is_ascii_digit()
                                        || matches!(c, '-' | '_')
                                })
                                .take(16)
                                .collect();
                            let valid = sanitized.len() >= 2
                                && sanitized
                                    .bytes()
                                    .next()
                                    .is_some_and(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
                            self.omitted_preset_formats.insert(if valid {
                                sanitized
                            } else {
                                "UNKNOWN".into()
                            });
                        }
                        return None;
                    }
                };
                let fields = format_fields
                    .as_ref()
                    .and_then(|list| {
                        list.iter()
                            .find(|entry| entry["index"].as_u64() == Some(index as u64))
                    })
                    .and_then(|entry| entry.get("fields"))
                    .and_then(Value::as_object);
                let constraint = if es.scale == 0. {
                    let abs = fields
                        .and_then(|f| f.get("absoluteSize"))
                        .and_then(Value::as_f64);
                    let stype = fields
                        .and_then(|f| f.get("visibleScaleType"))
                        .and_then(Value::as_u64);
                    match (stype, abs) {
                        (Some(1), Some(px)) if px > 0. => {
                            json!({ "type": "CONTENT_WIDTH", "value": px })
                        }
                        (Some(2), Some(px)) if px > 0. => {
                            json!({ "type": "CONTENT_HEIGHT", "value": px })
                        }
                        _ => json!({ "type": "CONTENT_SCALE", "value": es.scale }),
                    }
                } else {
                    json!({ "type": "CONTENT_SCALE", "value": es.scale })
                };
                let mut setting = json!({
                    "suffix": es.suffix,
                    "imageType": img_type,
                    "constraint": constraint,
                });
                let use_abs = es.include_bounding_box == Some(true)
                    || fields
                        .and_then(|f| f.get("useAbsoluteBounds"))
                        .and_then(Value::as_bool)
                        == Some(true);
                if use_abs {
                    setting["useAbsoluteBounds"] = Value::Bool(true);
                }
                if let Some(fields) = fields {
                    if fields.get("contentsOnly").and_then(Value::as_bool) == Some(false) {
                        setting["contentsOnly"] = Value::Bool(false);
                    }
                    if let Some(profile) = fields.get("colorProfile").and_then(Value::as_str) {
                        match profile {
                            "SRGB" => {
                                setting["colorProfile"] = Value::String("SRGB".into());
                            }
                            "DISPLAY_P3" | "DISPLAY_P3_V4" => {
                                setting["colorProfile"] = Value::String("DISPLAY_P3_V4".into());
                            }
                            "DOCUMENT" => {}
                            _ => {
                                preset_options_omitted = true;
                            }
                        }
                    }
                    if fields.get("svgIncludeId").and_then(Value::as_bool) == Some(true)
                        || fields.get("svgIdAttribute").and_then(Value::as_bool) == Some(true)
                    {
                        setting["svgIDMode"] = Value::String("ALWAYS".into());
                    }
                    if fields.get("svgOutlineText").and_then(Value::as_bool) == Some(false) {
                        setting["svgOutlineText"] = Value::Bool(false);
                    }
                    if fields.get("svgSimplifyStroke").and_then(Value::as_bool) == Some(false) {
                        setting["svgSimplifyStroke"] = Value::Bool(false);
                    }
                }
                Some(setting)
            })
            .collect();
        if !exps.is_empty() {
            m.insert("exportSettings".into(), Value::Array(exps));
        }
        if preset_options_omitted {
            self.note_fidelity(
                "export-preset-options-not-expressible-in-fig",
                "exportSettings",
                Some(&n.id),
            );
        }
    }
}
