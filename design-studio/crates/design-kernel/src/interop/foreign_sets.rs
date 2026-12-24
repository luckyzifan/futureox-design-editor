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
    let mut pending: Vec<(&Value, &Value, bool)> = pages
        .values()
        .map(|layer| (layer, layer, false))
        .collect();
    if let Some(entries) = document.get("foreignSymbols").and_then(Value::as_array) {
        for entry in entries {
            if let Some(layer) = entry
                .get("symbolMaster")
                .filter(|value| value.is_object())
            {
                let source = entry
                    .get("originalMaster")
                    .filter(|value| value.is_object())
                    .unwrap_or(layer);
                pending.push((layer, source, true));
            }
        }
    }
    if let Some(entries) = document
        .get("foreignVariantSets")
        .and_then(Value::as_array)
    {
        for entry in entries {
            if let Some(layer) = entry
                .get("variantSet")
                .filter(|value| value.is_object())
            {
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
