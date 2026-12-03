//! The external variant set table introduced by Sketch 2026.4. Its
//! originalVariantSet is the library update baseline. Only variantSet is
//! an editable definition and may supply masters to a placed symbol.
use super::*;

pub(super) const RAW: &str = "sketchForeignVariantSetRaw";
pub(super) const UNRESOLVED: &str = "foreignVariantSetsUnresolved";

/// Called only when explicitly installing a native library. Retain the
/// actual source definition without increasing ordinary document imports.
pub(super) fn remember_library_sources(
    doc: &mut Document,
    pages: &BTreeMap<String, Value>,
) -> Result<()> {
    let mut pending: Vec<&Value> = pages.values().collect();
    while let Some(layer) = pending.pop() {
        let set = layer["_class"] == "group" && layer["groupBehavior"] == 3;
        if !set && layer["_class"] != "symbolMaster" {
            if let Some(children) = layer["layers"].as_array() {
                pending.extend(children);
            }
            continue;
        }
        let id = layer
            .pointer("/userInfo/com.futureox.design-kernel/originalId")
            .and_then(Value::as_str)
            .or_else(|| layer["do_objectID"].as_str())
            .ok_or_else(|| Error::MissingPart("Sketch library component ID".into()))?;
        let n = doc.nodes.get_mut(id).ok_or_else(|| {
            Error::Unsupported("Cannot identify the original Sketch library component".into())
        })?;
        if (set && n.kind != "section")
            || (!set && n.component.is_none() && !n.bindings.contains_key("symbolID"))
            || n.bindings
                .insert("sketchLibrarySource".into(), layer.to_string())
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
            for local in map.values_mut() {
                if let Some(n) = local.as_str().and_then(|id| doc.nodes.get(id)) {
                    *local = json!(exported_layer_id(doc,&n.id));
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
