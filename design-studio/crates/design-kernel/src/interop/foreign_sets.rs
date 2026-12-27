//! The external variant set table introduced by Sketch 2026.4. Its
//! originalVariantSet is the library update baseline. Only variantSet is
//! an editable definition and may supply masters to a placed symbol.
use super::*;

pub(super) const RAW: &str = "sketchForeignVariantSetRaw";
pub(super) const UNRESOLVED: &str = "foreignVariantSetsUnresolved";
pub(super) const AUXILIARY_PAGES: &str = "sketchAuxiliaryPages";

/// The editor needs page owners for every imported library resource.
/// Sketch stores these resources outside its pages. Suppress only registered
/// auxiliary pages that would be empty and still have their initial state.
pub(super) fn export_pages(doc: &Document) -> (Vec<&Page>, usize) {
    let current = sketch_current_page_index(doc);
    let metadata = doc.design_system.as_ref().map(|s| &s.sketch_containers);
    let auxiliary = metadata.and_then(|s| s.get(AUXILIARY_PAGES));
    let page_fields = metadata.and_then(|s| s.get("sketchPageMetadata"));
    let active = metadata
        .and_then(|s| s.get("sketchCurrentPageId"))
        .and_then(Value::as_str);
    let mut pages = Vec::new();
    let mut index = 0;
    for (i, page) in doc.pages.iter().enumerate() {
        if auxiliary
            .and_then(|m| m.get(&page.id))
            .and_then(Value::as_str)
            == Some(page.name.as_str())
            && page.background.eq_ignore_ascii_case("#ffffff")
            && page.guides.is_empty()
            && page_fields.and_then(|m| m.get(&page.id)).is_none()
            && active != Some(page.id.as_str())
            && page.children.iter().all(|id| {
                doc.nodes.get(id).is_some_and(|node| {
                    sketch_binding(doc, node, "sketchForeignLibraryID").is_some()
                })
            })
        {
            continue;
        }
        if i == current {
            index = pages.len();
        }
        pages.push(page);
    }
    if pages.is_empty()
        && let Some(page) = doc.pages.get(current)
    {
        pages.push(page);
    }
    (pages, index)
}

/// Called only when explicitly installing a native library. Retain the
/// actual source definition without increasing ordinary document imports.
pub(super) fn remember_library_sources(
    doc: &mut Document,
    pages: &BTreeMap<String, Value>,
    document: &Value,
    identities: &super::SketchIdentities<'_>,
) -> Result<()> {
    let mut pending: Vec<(&Value, &Value, bool)> =
        pages.values().map(|layer| (layer, layer, false)).collect();
    if let Some(entries) = document.get("foreignSymbols").and_then(Value::as_array) {
        for entry in entries {
            if let Some(layer) = entry.get("symbolMaster").filter(|value| value.is_object()) {
                let source = entry
                    .get("originalMaster")
                    .filter(|value| value.is_object())
                    .unwrap_or(layer);
                pending.push((layer, source, true));
            }
        }
    }
    if let Some(entries) = document.get("foreignVariantSets").and_then(Value::as_array) {
        for entry in entries {
            if let Some(layer) = entry.get("variantSet").filter(|value| value.is_object()) {
                let source = entry
                    .get("originalVariantSet")
                    .filter(|value| value.is_object())
                    .unwrap_or(layer);
                pending.push((layer, source, true));
            }
        }
    }
    while let Some((layer, source, foreign)) = pending.pop() {
        let set = layer["_class"] == "group" && layer["groupBehavior"] == 3;
        if !set && layer["_class"] != "symbolMaster" {
            if let Some(children) = layer["layers"].as_array() {
                pending.extend(children.iter().map(|child| (child, child, foreign)));
            }
            continue;
        }
        let Some(id) = identities.resolve(layer, super::native_id(layer)) else {
            if foreign {
                continue;
            }
            return Err(Error::MissingPart("Sketch library component ID".into()));
        };
        let n = doc.nodes.get_mut(id).ok_or_else(|| {
            Error::Unsupported("Cannot identify the original Sketch library component".into())
        })?;
        if (set && n.kind != "section")
            || (!set && n.component.is_none() && !n.bindings.contains_key("symbolID"))
            || n.bindings
                .insert("sketchLibrarySource".into(), source.to_string())
                .is_some()
        {
            return Err(Error::Unsupported(
                "Ambiguous Sketch library source definition".into(),
            ));
        }
    }
    Ok(())
}

pub(super) fn export(
    doc: &Document,
    images: &mut ExportedImages,
) -> Result<(Vec<Value>, BTreeSet<String>)> {
    let mut entries = Vec::new();
    let mut covered = BTreeSet::new();
    let invalid = || {
        Error::Unsupported("Incomplete Sketch library variant set. Keep the FD document.".into())
    };
    let roots: BTreeSet<_> = doc.pages.iter().flat_map(|page| &page.children).collect();
    for root in doc.nodes.values() {
        let Some(raw) = sketch_binding(doc, root, RAW) else {
            continue;
        };
        let library = sketch_binding(doc, root, "sketchForeignLibraryID").ok_or_else(invalid)?;
        if !roots.contains(&root.id) {
            return Err(invalid());
        }
        let mut entry: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
        if !entry.is_object() || entry["libraryID"].as_str() != Some(library) {
            return Err(invalid());
        }
        let live = export_layer(doc, &root.id, images)?;
        if live["groupBehavior"] != 3 {
            return Err(invalid());
        }
        entry["variantSet"] = live;
        entry["_class"] = json!("MSImmutableForeignVariantSet");
        if let Some(map) = entry["remoteToLocalIDMap"].as_object_mut() {
            let keys: Vec<String> = map.keys().cloned().collect();
            for key in keys {
                let Some(local) = map.get(&key).and_then(Value::as_str).map(str::to_owned) else {
                    continue;
                };
                match doc.nodes.get(&local) {
                    Some(n) => {
                        map.insert(key, json!(exported_layer_id(doc, &n.id)));
                    }
                    None => {
                        map.remove(&key);
                    }
                }
            }
        }
        // Some older documents carried one member as an independent foreign
        // symbol. Never emit that UUID twice after associating its full set.
        let mut pending = vec![root];
        while let Some(n) = pending.pop() {
            if !covered.insert(n.id.clone())
                || sketch_binding(doc, n, "sketchForeignLibraryID")
                    .is_some_and(|id| !id.eq_ignore_ascii_case(library))
            {
                return Err(invalid());
            }
            if n.kind == "section" {
                pending.extend(n.children.iter().filter_map(|id| doc.nodes.get(id)));
            }
        }
        entries.push(entry);
    }
    if let Some(raw) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get(UNRESOLVED))
        .and_then(Value::as_array)
    {
        entries.extend(raw.iter().cloned());
    }
    Ok((entries, covered))
}

const MAX_FIG_INTERNAL_PAGES: usize = 64;
const MAX_KERNEL_FONT_SOURCES: usize = 8192;

fn valid_font_digest(digest: &str) -> bool {
    digest.len() == 40 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_font_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 512 && !name.chars().any(char::is_control)
}

fn sanitize_font_source(source: &crate::design_system::FontSource) -> Option<crate::design_system::FontSource> {
    let style = source
        .style
        .as_deref()
        .filter(|name| valid_font_name(name))
        .map(str::to_owned);
    let digest = style.as_ref().and_then(|_| {
        source
            .digest
            .as_deref()
            .filter(|d| valid_font_digest(d))
            .map(str::to_owned)
    });
    let mut runs = BTreeMap::new();
    for (index, name) in source.runs.iter().take(4096) {
        if index.parse::<usize>().is_ok() && valid_font_name(name) {
            runs.insert(index.clone(), name.clone());
        }
    }
    let mut run_digests = BTreeMap::new();
    for (index, d) in &source.run_digests {
        if runs.contains_key(index) && valid_font_digest(d) {
            run_digests.insert(index.clone(), d.clone());
        }
    }
    let mut resolved = BTreeSet::new();
    for name in source.resolved.iter().take(4097) {
        if valid_font_name(name)
            && (style.as_ref() == Some(name) || runs.values().any(|value| value == name))
        {
            resolved.insert(name.clone());
        }
    }
    if digest.is_none() && run_digests.is_empty() && resolved.is_empty() {
        return None;
    }
    Some(crate::design_system::FontSource {
        style,
        runs,
        resolved,
        digest,
        run_digests,
    })
}

/// Write kernel round-trip provenance that has no native Sketch equivalent
/// (Figma hidden internal page markers #7671 and text source font file digests
/// #7665) into `document.userInfo["com.futureox.design-kernel"]`.
pub(super) fn write_kernel_roundtrip_metadata(
    doc: &Document,
    native_pages: &[&Page],
    document: &mut Value,
) {
    let exported_page_ids: BTreeSet<&str> = native_pages.iter().map(|p| p.id.as_str()).collect();
    let mut internal_pages: Vec<Value> = Vec::new();
    let mut seen_internal = BTreeSet::new();
    if let Some(raw_internal) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|fig| fig.get("internalPages"))
        .and_then(Value::as_array)
    {
        for entry in raw_internal {
            let Some(id) = entry
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control))
            else {
                continue;
            };
            if exported_page_ids.contains(id) && seen_internal.insert(id) {
                internal_pages.push(Value::String(id.to_owned()));
                if internal_pages.len() >= MAX_FIG_INTERNAL_PAGES {
                    break;
                }
            }
        }
    }
    // Never mark every exported page internal; at least one user page must stay visible.
    if internal_pages.len() >= native_pages.len() {
        internal_pages.clear();
    }

    let mut font_sources = Map::new();
    if let Some(system) = doc.design_system.as_ref() {
        for (id, source) in &system.font_sources {
            if font_sources.len() >= MAX_KERNEL_FONT_SOURCES {
                break;
            }
            if id.is_empty()
                || id.len() > 256
                || id.chars().any(char::is_control)
                || doc.nodes.get(id).is_none_or(|n| n.kind != "text")
            {
                continue;
            }
            if let Some(clean) = sanitize_font_source(source)
                && let Ok(val) = serde_json::to_value(clean)
            {
                font_sources.insert(id.clone(), val);
            }
        }
    }
    for node in doc.nodes.values() {
        if font_sources.len() >= MAX_KERNEL_FONT_SOURCES {
            break;
        }
        if node.kind != "text"
            || font_sources.contains_key(&node.id)
            || node.id.is_empty()
            || node.id.len() > 256
            || node.id.chars().any(char::is_control)
        {
            continue;
        }
        let Some(raw) = sketch_binding(doc, node, crate::sketch_keys::SOURCE_FONTS) else {
            continue;
        };
        let Ok(source) = serde_json::from_str::<crate::design_system::FontSource>(raw) else {
            continue;
        };
        if let Some(clean) = sanitize_font_source(&source)
            && let Ok(val) = serde_json::to_value(clean)
        {
            font_sources.insert(node.id.clone(), val);
        }
    }

    if internal_pages.is_empty() && font_sources.is_empty() {
        return;
    }
    let user = document
        .as_object_mut()
        .expect("document object")
        .entry("userInfo")
        .or_insert_with(|| json!({}));
    if !user.is_object() {
        *user = json!({});
    }
    let ns = user
        .as_object_mut()
        .expect("userInfo object")
        .entry("com.futureox.design-kernel")
        .or_insert_with(|| json!({}));
    if !ns.is_object() {
        *ns = json!({});
    }
    let ns_obj = ns.as_object_mut().expect("kernel userInfo object");
    if !internal_pages.is_empty() {
        ns_obj.insert("figInternalPages".into(), Value::Array(internal_pages));
    }
    if !font_sources.is_empty() {
        ns_obj.insert("fontSources".into(), Value::Object(font_sources));
    }
}

/// Restore bounded Figma hidden internal page markers (#7671) and text source
/// font file digests (#7665) written by `write_kernel_roundtrip_metadata`.
pub(super) fn restore_kernel_roundtrip_metadata(
    document: &Value,
    pages: &[Page],
    nodes: &BTreeMap<String, Node>,
    uuids: &BTreeMap<String, String>,
    sketch_containers: &mut BTreeMap<String, Value>,
    font_sources: &mut BTreeMap<String, crate::design_system::FontSource>,
) {
    if let Some(raw_internal) = document
        .pointer("/userInfo/com.futureox.design-kernel/figInternalPages")
        .and_then(Value::as_array)
    {
        let mut resolved = Vec::new();
        let mut seen = BTreeSet::new();
        for entry in raw_internal {
            let Some(id) = entry
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control))
            else {
                continue;
            };
            let matched = pages
                .iter()
                .find(|p| p.id == id || p.id.eq_ignore_ascii_case(id))
                .map(|p| p.id.clone());
            if let Some(page_id) = matched
                && seen.insert(page_id.clone())
            {
                resolved.push(Value::String(page_id));
                if resolved.len() >= MAX_FIG_INTERNAL_PAGES {
                    break;
                }
            }
        }
        if !resolved.is_empty() && resolved.len() < pages.len() {
            sketch_containers.insert(
                "figDocument".into(),
                json!({ "source": "figma", "internalPages": resolved }),
            );
        }
    }

    if let Some(raw_sources) = document
        .pointer("/userInfo/com.futureox.design-kernel/fontSources")
        .and_then(Value::as_object)
    {
        for (raw_id, val) in raw_sources {
            if font_sources.len() >= MAX_KERNEL_FONT_SOURCES {
                break;
            }
            if raw_id.is_empty() || raw_id.len() > 256 || raw_id.chars().any(char::is_control) {
                continue;
            }
            let target_id = if nodes.contains_key(raw_id) {
                raw_id.clone()
            } else if let Some(mapped) = uuids
                .get(raw_id)
                .or_else(|| uuids.get(&raw_id.to_ascii_uppercase()))
            {
                mapped.clone()
            } else {
                continue;
            };
            if nodes.get(&target_id).is_none_or(|n| n.kind != "text") {
                continue;
            }
            let Ok(parsed) = serde_json::from_value::<crate::design_system::FontSource>(val.clone())
            else {
                continue;
            };
            if let Some(clean) = sanitize_font_source(&parsed) {
                font_sources.insert(target_id, clean);
            }
        }
    }
}
