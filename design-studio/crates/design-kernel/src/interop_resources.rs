//! Official Sketch FontRef/MSFontData resources. Inline font bytes remain exact,
//! including copyright/license name records. Export is for caller-authorized
//! portable document resources: fsType is a technical restriction, not a license.
use crate::{font::FontResource, interop::Error, scene::Document};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{borrow::Cow, collections::BTreeMap};

fn invalid(message: impl Into<String>) -> Error {
    Error::Unsupported(message.into())
}
fn decode(data: &str) -> Result<Vec<u8>, Error> {
    let font_limit = crate::capacity::document_font_bytes_limit();
    if data.len() > crate::capacity::base64_input_limit(font_limit) {
        return Err(invalid(format!(
            "Sketch font exceeds {} MiB",
            font_limit / (1024 * 1024)
        )));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| invalid("Invalid embedded Sketch font base64"))?;
    if bytes.len() > font_limit {
        return Err(invalid(format!(
            "Sketch font exceeds {} MiB",
            font_limit / (1024 * 1024)
        )));
    }
    Ok(bytes)
}
fn face_name(face: &ttf_parser::Face<'_>, name_id: u16) -> Option<String> {
    crate::font::face_name_value(face, &[name_id])
}
fn check_embedding(face: &ttf_parser::Face<'_>) -> Result<(), Error> {
    if face.tables().os2.is_some()
        && (!matches!(
            face.permissions(),
            Some(ttf_parser::Permissions::Installable | ttf_parser::Permissions::Editable)
        ) || !face.is_outline_embedding_allowed())
    {
        return Err(invalid(
            "Font embedding flags prohibit editable outline embedding; preserve the native document and obtain a licensed font",
        ));
    }
    Ok(())
}

fn valid_installed_reference(reference: &Value) -> bool {
    reference["_class"] == "fontReference"
        && reference.get("fontData").is_none_or(Value::is_null)
        && reference["fontFamilyName"]
            .as_str()
            .is_some_and(|name| !name.is_empty())
        && reference["postscriptNames"]
            .as_array()
            .is_some_and(|names| {
                !names.is_empty()
                    && names
                        .iter()
                        .all(|name| name.as_str().is_some_and(|s| !s.is_empty()))
            })
}

fn count_font_references(doc: &Document) -> BTreeMap<&str, usize> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for node in doc.nodes.values() {
        if let Some(style) = node.text_style.as_deref()
            && !style.font_id.is_empty()
        {
            *counts.entry(style.font_id.as_str()).or_insert(0) += 1;
        }
        for run in &node.text_runs {
            if let Some(fid) = run.font_id.as_deref().filter(|s| !s.is_empty()) {
                *counts.entry(fid).or_insert(0) += 1;
            }
        }
    }
    if let Some(system) = &doc.design_system {
        for style in system.styles.values() {
            if let Some(fid) = style
                .value
                .get("fontId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                *counts.entry(fid).or_insert(0) += 1;
            }
        }
    }
    counts
}

#[cfg(test)]
pub(crate) fn export_fonts(doc: &Document, output: &mut Value) -> Result<(), Error> {
    let mut ignored = Vec::new();
    export_fonts_with_compat(doc, output, false, &mut ignored)
}

pub(crate) fn export_fonts_with_compat(
    doc: &Document,
    output: &mut Value,
    resolve_conflicts: bool,
    lossy: &mut Vec<String>,
) -> Result<(), Error> {
    let font_limit = crate::capacity::document_font_count_limit();
    if doc.fonts.len() > font_limit {
        return Err(invalid(format!(
            "Sketch export exceeds {font_limit} font resources"
        )));
    }
    let mut refs = Vec::new();
    let mut identities = Vec::new();
    let mut names = BTreeMap::new();
    let mut total = 0usize;
    let mut entries: Vec<_> = doc.fonts.iter().collect();
    if resolve_conflicts && entries.len() > 1 {
        let counts = count_font_references(doc);
        entries.sort_by(|(id_a, font_a), (id_b, font_b)| {
            let ca = counts.get(id_a.as_str()).copied().unwrap_or(0);
            let cb = counts.get(id_b.as_str()).copied().unwrap_or(0);
            cb.cmp(&ca)
                .then_with(|| font_b.data.len().cmp(&font_a.data.len()))
                .then_with(|| id_a.cmp(id_b))
        });
    }
    for (id, font) in entries {
        let bytes = decode(&font.data)?;
        total += bytes.len();
        let total_limit = crate::capacity::document_font_total_bytes_limit();
        if total > total_limit {
            return Err(invalid(format!(
                "Sketch font resources exceed {} MiB",
                total_limit / (1024 * 1024)
            )));
        }
        let face = ttf_parser::Face::parse(&bytes, font.index)
            .map_err(|_| invalid(format!("Invalid font resource `{id}` or face index")))?;
        check_embedding(&face)?;
        let name = font
            .postscript
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| face_name(&face, ttf_parser::name_id::POST_SCRIPT_NAME))
            .unwrap_or_else(|| font.family.clone());
        let hash = crate::native_accel::sha1_digest(&bytes);
        let hex = futureox_design_foundation::hex::encode_lower(&hash);
        let mut duplicate_ref = false;
        if let Some(previous) = names.get(&name) {
            if *previous != (hex.clone(), font.index) {
                if resolve_conflicts {
                    lossy.push(format!("duplicate-embedded-font-dropped:{name}"));
                    continue;
                }
                return Err(Error::SketchRefusal(
                    crate::interop::SketchExportRefusal::FontConflict { name },
                ));
            }
            duplicate_ref = true;
        } else {
            names.insert(name.clone(), (hex.clone(), font.index));
        }
        // A collection must carry all its data; no subsetting or license-table removal.
        // Check every face because all of them are transmitted in the collection.
        if let Some(count) = ttf_parser::fonts_in_collection(&bytes) {
            for index in 0..count {
                let f = ttf_parser::Face::parse(&bytes, index)
                    .map_err(|_| invalid("Malformed font collection"))?;
                check_embedding(&f)?;
            }
        }
        let suffix = if bytes.starts_with(b"ttcf") {
            "ttc"
        } else if bytes.starts_with(b"OTTO") {
            "otf"
        } else {
            "ttf"
        };
        let family_name = crate::font::face_name_value(
            &face,
            &[
                ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                ttf_parser::name_id::FAMILY,
            ],
        )
        .unwrap_or_else(|| font.family.clone());
        if !duplicate_ref {
            refs.push(json!({"_class":"fontReference", "fontFamilyName":family_name,
                "fontFileName":format!("{hex}.{suffix}"),"options":0,"postscriptNames":[name],
                "fontData":{"_class":"MSJSONOriginalDataReference","_ref_class":"MSFontData",
                    "_ref":format!("fonts/{hex}"),"data":{"_data":STANDARD.encode(&bytes)},"sha1":{"_data":STANDARD.encode(hash)}}}));
        }
        identities.push(json!({"sha1":hex,"id":id,"index":font.index,"family":font.family,"postscript":font.postscript,"name":name}));
    }
    if let Some(value) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("nonEmbeddedFontReferences"))
    {
        let installed = value
            .as_array()
            .ok_or_else(|| invalid("Invalid Sketch installed font declarations"))?;
        if installed.len().saturating_add(refs.len()) > crate::sketch::archive::MAX_ENTRIES
            || !installed.iter().all(valid_installed_reference)
        {
            return Err(invalid("Invalid Sketch installed font declarations"));
        }
        // An installed declaration that now shares an embedded PostScript name
        // would conflict with the embedded fontReference on native re-import.
        let embedded: std::collections::BTreeSet<&str> = names.keys().map(String::as_str).collect();
        refs.extend(
            installed
                .iter()
                .filter(|entry| {
                    !entry["postscriptNames"]
                        .as_array()
                        .is_some_and(|postscripts| {
                            postscripts.iter().any(|name| {
                                name.as_str().is_some_and(|name| embedded.contains(name))
                            })
                        })
                })
                .cloned(),
        );
    }
    output["fontReferences"] = Value::Array(refs);
    if !identities.is_empty() {
        if !output["userInfo"].is_object() {
            output["userInfo"] = json!({});
        }
        if !output["userInfo"]["com.futureox.design-kernel"].is_object() {
            output["userInfo"]["com.futureox.design-kernel"] = json!({});
        }
        output["userInfo"]["com.futureox.design-kernel"]["fontIdentities"] =
            Value::Array(identities);
    }
    Ok(())
}

pub(crate) fn import_fonts(
    source: &Value,
    files: &BTreeMap<String, Vec<u8>>,
    doc: &mut Document,
) -> Result<BTreeMap<String, String>, Error> {
    import_fonts_filtered(source, files, doc, None)
}

fn font_reference_needed(
    reference: &Value,
    identities: Option<&Vec<Value>>,
    position: usize,
    needed: &std::collections::BTreeSet<String>,
) -> bool {
    let postscript_names = reference["postscriptNames"].as_array();
    if let Some(names) = postscript_names
        && names.iter().any(|name| {
            name.as_str()
                .is_some_and(|n| needed.contains(&n.to_ascii_lowercase()))
        })
    {
        return true;
    }
    if let Some(id_list) = identities {
        let mut match_identity = |entry: &Value| {
            entry["id"]
                .as_str()
                .is_some_and(|id| needed.contains(&id.to_ascii_lowercase()))
                || entry["name"]
                    .as_str()
                    .is_some_and(|name| needed.contains(&name.to_ascii_lowercase()))
        };
        if id_list.get(position).is_some_and(&mut match_identity) {
            return true;
        }
        if let Some(names) = postscript_names
            && id_list.iter().any(|entry| {
                entry["name"].as_str().is_some_and(|n| {
                    names.iter().any(|ps| ps.as_str() == Some(n)) && match_identity(entry)
                })
            })
        {
            return true;
        }
    }
    false
}

pub(crate) fn import_fonts_filtered(
    source: &Value,
    files: &BTreeMap<String, Vec<u8>>,
    doc: &mut Document,
    needed: Option<&std::collections::BTreeSet<String>>,
) -> Result<BTreeMap<String, String>, Error> {
    let Some(refs) = source.get("fontReferences").filter(|v| !v.is_null()) else {
        return Ok(BTreeMap::new());
    };
    let refs = refs
        .as_array()
        .ok_or_else(|| invalid("Sketch fontReferences must be an array"))?;
    if refs.len() > crate::sketch::archive::MAX_ENTRIES {
        return Err(invalid("Sketch font declaration limit exceeded"));
    }
    let font_limit = crate::capacity::document_font_count_limit();
    if refs
        .iter()
        .filter(|r| r.get("fontData").is_some_and(|v| !v.is_null()))
        .take(font_limit + 1)
        .count()
        > font_limit
    {
        return Err(invalid(format!(
            "Sketch import exceeds {font_limit} embedded font resources"
        )));
    }
    let identities = source
        .pointer("/userInfo/com.futureox.design-kernel/fontIdentities")
        .and_then(Value::as_array);
    let mut aliases = BTreeMap::<String, String>::new();
    let mut total = 0usize;
    let mut installed_bytes = 0usize;
    let mut nonembedded = Vec::new();
    for (position, reference) in refs.iter().enumerate() {
        // Installed-font declarations need no bytes (including `"fontData": null`
        // emitted by third-party exporters). A present non-null malformed
        // fontData must still fail rather than silently becoming a fallback.
        if reference.get("fontData").is_none_or(Value::is_null)
            && reference["_class"] == "fontReference"
        {
            if !valid_installed_reference(reference) {
                return Err(invalid("Malformed Sketch non-embedded font declaration"));
            }
            let mut normalized = reference.clone();
            if let Some(map) = normalized.as_object_mut()
                && map.get("fontData").is_some_and(Value::is_null)
            {
                map.remove("fontData");
            }
            nonembedded.push(normalized);
            continue;
        }
        let data = &reference["fontData"];
        if reference["_class"] != "fontReference" || data["_ref_class"] != "MSFontData" {
            return Err(invalid(
                "Unsupported Sketch embedded font reference; keep original archive",
            ));
        }
        if let Some(needed_set) = needed {
            let _ = reference["postscriptNames"]
                .as_array()
                .ok_or_else(|| invalid("Sketch font postscriptNames must be an array"))?;
            if !font_reference_needed(reference, identities, position, needed_set) {
                continue;
            }
        }
        let bytes: Cow<'_, [u8]> = match data["_class"].as_str() {
            Some("MSJSONOriginalDataReference") => Cow::Owned(decode(
                data.pointer("/data/_data")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("Sketch embedded font bytes are missing"))?,
            )?),
            Some("MSJSONFileReference") => {
                let path = data["_ref"]
                    .as_str()
                    .filter(|path| {
                        path.strip_prefix("fonts/").is_some_and(|name| {
                            !name.is_empty()
                                && !matches!(name, "." | "..")
                                && !name.contains(['/', '\\', '\0'])
                        })
                    })
                    .ok_or_else(|| invalid("Invalid Sketch font archive reference"))?;
                let file = files
                    .get(path)
                    .ok_or_else(|| invalid("Sketch font archive entry is missing"))?;
                if file.len() > crate::capacity::document_font_bytes_limit() {
                    return Err(invalid(format!(
                        "Sketch font exceeds {} MiB",
                        crate::capacity::document_font_bytes_limit() / (1024 * 1024)
                    )));
                }
                if data.get("data").is_some() {
                    return Err(invalid("Ambiguous Sketch file-backed font data"));
                }
                Cow::Borrowed(file)
            }
            _ => {
                return Err(invalid(
                    "Unsupported Sketch embedded font reference; keep original archive",
                ));
            }
        };
        total += bytes.len();
        let total_limit = crate::capacity::document_font_total_bytes_limit();
        if total > total_limit {
            return Err(invalid(format!(
                "Sketch font resources exceed {} MiB",
                total_limit / (1024 * 1024)
            )));
        }
        let hash = crate::native_accel::sha1_digest(&bytes);
        let hex = futureox_design_foundation::hex::encode_lower(&hash);
        let digest = data
            .pointer("/sha1/_data")
            .and_then(Value::as_str)
            .and_then(|s| crate::data_uri::decode_base64_exact(s).ok());
        if (data["_class"] == "MSJSONOriginalDataReference" || data.get("sha1").is_some())
            && digest.as_deref() != Some(&hash[..])
        {
            return Err(invalid(
                "Sketch embedded font SHA-1 does not match its bytes",
            ));
        }
        let postscript_names = reference["postscriptNames"]
            .as_array()
            .ok_or_else(|| invalid("Sketch font postscriptNames must be an array"))?;
        let native = identities
            .and_then(|v| v.get(position))
            .filter(|v| v["sha1"] == hex)
            .or_else(|| {
                identities.and_then(|list| {
                    list.iter().find(|v| {
                        v["sha1"] == hex
                            && v["name"].as_str().is_some_and(|n| {
                                postscript_names.iter().any(|ps| ps.as_str() == Some(n))
                            })
                    })
                })
            });
        let count = ttf_parser::fonts_in_collection(&bytes).unwrap_or(1);
        // A native identity selects the exact collection face. External Sketch
        // references can expose several faces from a single embedded collection.
        let indices: Vec<u32> = if let Some(index) = native.and_then(|v| v["index"].as_u64()) {
            vec![u32::try_from(index).map_err(|_| invalid("Invalid embedded font index"))?]
        } else {
            (0..count).collect()
        };
        let mut resolved = false;
        for index in indices {
            let face = ttf_parser::Face::parse(&bytes, index)
                .map_err(|_| invalid("Invalid embedded Sketch font or face index"))?;
            let ps = face_name(&face, ttf_parser::name_id::POST_SCRIPT_NAME);
            let family = face_name(&face, ttf_parser::name_id::FAMILY).unwrap_or_else(|| {
                reference["fontFamilyName"]
                    .as_str()
                    .unwrap_or("Embedded font")
                    .into()
            });
            let names: Vec<String> = postscript_names
                .iter()
                .filter_map(Value::as_str)
                .filter(|name| count == 1 || ps.as_deref() == Some(*name))
                .map(str::to_owned)
                .collect();
            if names.is_empty() {
                continue;
            }
            resolved = true;
            let id = native
                .and_then(|v| v["id"].as_str())
                .unwrap_or(&names[0])
                .to_owned();
            if id.is_empty() || id == "default" || id.len() > 128 {
                return Err(invalid("Invalid embedded font resource identity"));
            }
            if !doc.fonts.contains_key(&id) {
                installed_bytes += bytes.len();
                let total_limit = crate::capacity::document_font_total_bytes_limit();
                if installed_bytes > total_limit {
                    return Err(invalid(format!(
                        "Sketch font faces exceed {} MiB document resource budget",
                        total_limit / (1024 * 1024)
                    )));
                }
            }
            let resource = FontResource {
                family: native
                    .and_then(|v| v["family"].as_str())
                    .unwrap_or(&family)
                    .into(),
                data: STANDARD.encode(&bytes).into(),
                index,
                postscript: native
                    .map(|v| v["postscript"].as_str().map(str::to_owned))
                    .unwrap_or(ps),
                style: None,
            };
            if let Some(existing) = doc.fonts.get(&id) {
                if existing != &resource {
                    return Err(invalid("Conflicting embedded Sketch font resources"));
                }
            } else {
                let font_limit = crate::capacity::document_font_count_limit();
                if doc.fonts.len() >= font_limit {
                    return Err(invalid(format!(
                        "Sketch import exceeds {font_limit} font faces"
                    )));
                }
                doc.fonts.insert(id.clone(), resource);
            }
            for name in names {
                if let Some(previous) = aliases.get(&name) {
                    let a = &doc.fonts[previous];
                    let b = &doc.fonts[&id];
                    if a.data != b.data || a.index != b.index {
                        return Err(invalid("Conflicting Sketch PostScript font names"));
                    }
                }
                aliases.entry(name).or_insert_with(|| id.clone());
            }
        }
        if !resolved {
            return Err(invalid(
                "Sketch embedded font has no matching PostScript face; keep original archive",
            ));
        }
    }
    nonembedded.retain(|entry| {
        !entry["postscriptNames"]
            .as_array()
            .is_some_and(|postscripts| {
                postscripts.iter().any(|name| {
                    name.as_str().is_some_and(|name| {
                        aliases
                            .keys()
                            .any(|embedded| embedded.eq_ignore_ascii_case(name))
                    })
                })
            })
    });
    if !nonembedded.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert(
                "nonEmbeddedFontReferences".into(),
                Value::Array(nonembedded),
            );
    }
    Ok(aliases)
}

pub(crate) fn replace_shared_text_style(
    value: &mut Value,
    style: crate::font::TextStyle,
) -> Result<(), Error> {
    let size = value
        .get("fontSize")
        .and_then(Value::as_f64)
        .filter(|size| (1. ..=4096.).contains(size));
    // A Sketch text style also supplies a layer size, text paint, and
    // run-level decoration flags. None are part of TextStyle itself.
    let color = value.get("color").filter(|v| v.is_string()).cloned();
    let underline = value
        .get("underline")
        .and_then(Value::as_bool)
        .filter(|&v| v);
    let strikethrough = value
        .get("strikethrough")
        .and_then(Value::as_bool)
        .filter(|&v| v);
    let explicit_line_height_auto = value.get("lineHeightAuto").and_then(Value::as_bool);
    let include_color = value.get("includeColor").and_then(Value::as_bool);
    let include_alignment = value.get("includeAlignment").and_then(Value::as_bool);
    *value = crate::design_system::shared_text_style_value(&style)
        .map_err(|error| Error::MalformedJson(error.to_string()))?;
    if let Some(color) = color {
        value["color"] = color;
    }
    if let Some(size) = size {
        value["fontSize"] = json!(size);
    }
    if underline == Some(true) {
        value["underline"] = json!(true);
    }
    if strikethrough == Some(true) {
        value["strikethrough"] = json!(true);
    }
    if explicit_line_height_auto == Some(false) {
        value["lineHeightAuto"] = json!(false);
    }
    if include_color == Some(false) {
        value["includeColor"] = json!(false);
    }
    if include_alignment == Some(false) {
        value["includeAlignment"] = json!(false);
    }
    Ok(())
}

pub(crate) fn remap_fonts(
    aliases: &BTreeMap<String, String>,
    doc: &mut Document,
) -> Result<(), Error> {
    let remap = |id: &mut String| {
        if let Some(mapped) = aliases.get(id) {
            *id = mapped.clone();
        }
    };
    for node in doc.nodes.values_mut() {
        if let Some(style) = &mut node.text_style {
            remap(&mut style.font_id);
            for fallback in &mut style.fallbacks {
                remap(fallback);
            }
        }
        for run in &mut node.text_runs {
            if let Some(id) = &mut run.font_id {
                remap(id);
            }
        }
    }
    if let Some(system) = &mut doc.design_system {
        for shared in system.styles.values_mut().filter(|s| s.kind == "text") {
            if let Ok(mut style) =
                serde_json::from_value::<crate::font::TextStyle>(shared.value.clone())
            {
                remap(&mut style.font_id);
                for fallback in &mut style.fallbacks {
                    remap(fallback);
                }
                replace_shared_text_style(&mut shared.value, style)?;
            }
        }
    }
    Ok(())
}

fn scan_sketch_layer_fonts(
    layer: &Value,
    needed_fonts: &mut std::collections::BTreeSet<String>,
    used_style_ids: &mut std::collections::BTreeSet<String>,
    used_symbol_ids: &mut std::collections::BTreeSet<String>,
) -> bool {
    if layer
        .pointer("/userInfo/com.futureox.design-kernel/textModel")
        .is_some()
    {
        return false;
    }
    if let Some(attr) = layer.get("attributedString") {
        if crate::sketch::archived_text::legacy_archive(attr).is_some() {
            return false;
        }
        if let Some(runs) = attr.get("attributes").and_then(Value::as_array) {
            for run in runs {
                if let Some(name) = run
                    .pointer("/attributes/MSAttributedStringFontAttribute/attributes/name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    needed_fonts.insert(name.to_ascii_lowercase());
                }
            }
        }
    }
    if let Some(name) = layer
        .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        needed_fonts.insert(name.to_ascii_lowercase());
    }
    if let Some(style_id) = layer
        .get("sharedStyleID")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        used_style_ids.insert(style_id.to_ascii_uppercase());
    }
    if layer.get("_class").and_then(Value::as_str) == Some("symbolInstance") {
        if let Some(symbol_id) = layer
            .get("symbolID")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            used_symbol_ids.insert(symbol_id.to_ascii_uppercase());
        }
        if let Some(overrides) = layer.get("overrideValues").and_then(Value::as_array) {
            for ov in overrides {
                let name = ov
                    .get("overrideName")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if name.ends_with("_symbolID")
                    && let Some(id) = ov
                        .get("value")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                {
                    used_symbol_ids.insert(id.to_ascii_uppercase());
                } else if name.ends_with("_textStyle") {
                    if let Some(id) = ov
                        .get("value")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        used_style_ids.insert(id.to_ascii_uppercase());
                    } else if let Some(obj) = ov.get("value").filter(|v| v.is_object()) {
                        if let Some(font) = obj
                            .pointer("/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/name")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                        {
                            needed_fonts.insert(font.to_ascii_lowercase());
                        } else {
                            return false;
                        }
                    }
                }
            }
        }
        // Legacy Sketch 43-52 overrides dict may carry arbitrary textStyle/symbol swaps.
        if layer
            .get("overrides")
            .and_then(Value::as_object)
            .is_some_and(|map| !map.is_empty())
        {
            return false;
        }
    }
    if let Some(children) = layer.get("layers").and_then(Value::as_array) {
        for child in children {
            if !scan_sketch_layer_fonts(child, needed_fonts, used_style_ids, used_symbol_ids) {
                return false;
            }
        }
    }
    true
}

/// Statically collect lowercased font PostScript/ID names needed by a bounded
/// Sketch source window (`pages` + transitively instantiated `foreignSymbols` +
/// referenced shared text styles). Returns `None` when conservative full font
/// loading is required (e.g. legacy `archivedAttributedString` or `textModel`).
pub(crate) fn collect_sketch_window_needed_fonts(
    document: &Value,
    pages: &BTreeMap<String, Value>,
) -> Option<std::collections::BTreeSet<String>> {
    let mut needed_fonts = std::collections::BTreeSet::new();
    let mut used_style_ids = std::collections::BTreeSet::new();
    let mut used_symbol_ids = std::collections::BTreeSet::new();
    for page in pages.values() {
        if !scan_sketch_layer_fonts(
            page,
            &mut needed_fonts,
            &mut used_style_ids,
            &mut used_symbol_ids,
        ) {
            return None;
        }
    }
    if !used_symbol_ids.is_empty()
        && let Some(foreign) = document.get("foreignSymbols").and_then(Value::as_array)
    {
        let mut by_symbol: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
        for entry in foreign {
            if let Some(master) = entry.get("symbolMaster")
                && let Some(sid) = master
                    .get("symbolID")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                by_symbol
                    .entry(sid.to_ascii_uppercase())
                    .or_default()
                    .push(master);
            }
        }
        let mut visited = std::collections::BTreeSet::new();
        let mut pending: Vec<String> = used_symbol_ids.iter().cloned().collect();
        while let Some(sid) = pending.pop() {
            if !visited.insert(sid.clone()) {
                continue;
            }
            if let Some(masters) = by_symbol.get(&sid) {
                for master in masters {
                    let before = used_symbol_ids.len();
                    if !scan_sketch_layer_fonts(
                        master,
                        &mut needed_fonts,
                        &mut used_style_ids,
                        &mut used_symbol_ids,
                    ) {
                        return None;
                    }
                    if used_symbol_ids.len() > before {
                        for next in &used_symbol_ids {
                            if !visited.contains(next) {
                                pending.push(next.clone());
                            }
                        }
                    }
                }
            }
        }
    }
    if !used_style_ids.is_empty() {
        let mut collect_style = |object: &Value, remote: Option<&str>| {
            let local = object.get("do_objectID").and_then(Value::as_str);
            let matched = local.is_some_and(|id| used_style_ids.contains(&id.to_ascii_uppercase()))
                || remote.is_some_and(|id| used_style_ids.contains(&id.to_ascii_uppercase()));
            if matched
                && let Some(name) = object
                    .get("value")
                    .or_else(|| object.get("style"))
                    .and_then(|s| {
                        s.pointer(
                            "/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/name",
                        )
                    })
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                needed_fonts.insert(name.to_ascii_lowercase());
            }
        };
        if let Some(objects) = document
            .pointer("/layerTextStyles/objects")
            .and_then(Value::as_array)
        {
            for object in objects {
                collect_style(object, None);
            }
        }
        if let Some(entries) = document.get("foreignTextStyles").and_then(Value::as_array) {
            for entry in entries {
                if let Some(local) = entry.get("localSharedStyle") {
                    collect_style(local, entry.get("remoteStyleID").and_then(Value::as_str));
                }
            }
        }
    }
    Some(needed_fonts)
}

/// Return the `fonts/...` archive member paths referenced by embedded
/// `fontReferences` that are needed for a bounded Sketch source window, or
/// `None` when conservative loading of all embedded fonts is required.
#[cfg(not(target_arch = "wasm32"))]
pub fn needed_sketch_font_archive_paths(
    document: &Value,
    pages: &BTreeMap<String, Value>,
) -> Option<std::collections::BTreeSet<String>> {
    let needed = collect_sketch_window_needed_fonts(document, pages)?;
    let mut paths = std::collections::BTreeSet::new();
    let identities = document
        .pointer("/userInfo/com.futureox.design-kernel/fontIdentities")
        .and_then(Value::as_array);
    for (position, reference) in document
        .get("fontReferences")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let data = &reference["fontData"];
        if data["_class"] == "MSJSONFileReference"
            && data["_ref_class"] == "MSFontData"
            && font_reference_needed(reference, identities, position, &needed)
            && let Some(path) = data["_ref"].as_str().filter(|p| p.starts_with("fonts/"))
        {
            paths.insert(path.to_owned());
        }
    }
    Some(paths)
}

/// Prune `doc.fonts` in a bounded Sketch source window so only embedded fonts
/// actually referenced by nodes reachable from the projected pages (including
/// instantiated symbols and node-referenced shared text styles) are transmitted.
#[cfg(any(not(target_arch = "wasm32"), test))]
pub(crate) fn prune_unused_fonts(doc: &mut Document) {
    if doc.fonts.is_empty() {
        return;
    }
    let aux_pages: std::collections::BTreeSet<&str> = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get(concat!("sketch", "AuxiliaryPages")))
        .and_then(Value::as_object)
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    let mut visited = std::collections::BTreeSet::<String>::new();
    let mut stack: Vec<String> = Vec::new();
    for page in &doc.pages {
        if !aux_pages.contains(page.id.as_str()) {
            stack.extend(page.children.iter().cloned());
        }
    }
    if stack.is_empty()
        && !doc.nodes.is_empty()
        && doc.pages.iter().all(|p| aux_pages.contains(p.id.as_str()))
    {
        stack.extend(doc.nodes.keys().cloned());
    }
    let mut used_fonts = std::collections::BTreeSet::<String>::new();
    let mut used_styles = std::collections::BTreeSet::<String>::new();
    while let Some(id) = stack.pop() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        if let Some(style) = node.text_style.as_deref() {
            if !style.font_id.is_empty() {
                used_fonts.insert(style.font_id.clone());
            }
            for fallback in &style.fallbacks {
                if !fallback.is_empty() {
                    used_fonts.insert(fallback.clone());
                }
            }
        }
        for run in &node.text_runs {
            if let Some(fid) = run.font_id.as_deref().filter(|s| !s.is_empty()) {
                used_fonts.insert(fid.to_owned());
            }
        }
        for style_id in node.style_refs.values() {
            if !style_id.is_empty() {
                used_styles.insert(style_id.clone());
            }
        }
        for child in &node.children {
            if !visited.contains(child) {
                stack.push(child.clone());
            }
        }
        if let Some(inst) = node.instance.as_deref() {
            if !inst.component_id.is_empty() && !visited.contains(&inst.component_id) {
                stack.push(inst.component_id.clone());
            }
            for ids in inst.slot_contents.values() {
                for sid in ids {
                    if !visited.contains(sid) {
                        stack.push(sid.clone());
                    }
                }
            }
            for fields in inst.overrides.values() {
                if let Some(swap) = fields.get("swapComponent").and_then(Value::as_str)
                    && !swap.is_empty()
                    && !visited.contains(swap)
                {
                    stack.push(swap.to_owned());
                }
                if let Some(ts) = fields.get("textStyle").and_then(Value::as_object) {
                    if let Some(fid) = ts
                        .get("fontId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        used_fonts.insert(fid.to_owned());
                    }
                    if let Some(fbs) = ts.get("fallbacks").and_then(Value::as_array) {
                        for fb in fbs.iter().filter_map(Value::as_str).filter(|s| !s.is_empty()) {
                            used_fonts.insert(fb.to_owned());
                        }
                    }
                }
                if let Some(runs) = fields.get("textRuns").and_then(Value::as_array) {
                    for run in runs {
                        if let Some(fid) = run
                            .get("fontId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                        {
                            used_fonts.insert(fid.to_owned());
                        }
                    }
                }
                if let Some(refs) = fields.get("styleRefs").and_then(Value::as_object) {
                    for sid in refs
                        .values()
                        .filter_map(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        used_styles.insert(sid.to_owned());
                    }
                }
            }
        }
    }
    if !used_styles.is_empty()
        && let Some(system) = doc.design_system.as_ref()
    {
        if let Some(aliases) = system
            .sketch_containers
            .get(concat!("sketch", "StyleAliases"))
            .and_then(Value::as_object)
        {
            let extra: Vec<String> = used_styles
                .iter()
                .filter_map(|id| aliases.get(id).and_then(Value::as_str).map(str::to_owned))
                .collect();
            used_styles.extend(extra);
        }
        for style_id in &used_styles {
            if let Some(style) = system.styles.get(style_id)
                && style.kind == "text"
            {
                if let Some(fid) = style
                    .value
                    .get("fontId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    used_fonts.insert(fid.to_owned());
                }
                if let Some(fbs) = style.value.get("fallbacks").and_then(Value::as_array) {
                    for fb in fbs.iter().filter_map(Value::as_str).filter(|s| !s.is_empty()) {
                        used_fonts.insert(fb.to_owned());
                    }
                }
            }
        }
    }
    doc.fonts.retain(|id, _| used_fonts.contains(id));
}
