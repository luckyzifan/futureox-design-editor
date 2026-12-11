//! Resolve definitions from bounded local Sketch libraries by their native IDs.
use super::*;

pub(super) fn attach_sketch_libraries(
    files: &mut BTreeMap<String, Vec<u8>>,
    libraries: &[&[u8]],
) -> Result<()> {
    attach_sketch_libraries_with(files, libraries, archive_limits())
}

/// JSON definitions only. Bitmap members are not expanded. A page JSON that
/// exceeds the existing entry or remaining total ceiling is listed as unchecked
/// instead of failing the libraries whose other pages do fit. document.json
/// itself still has to fit; that failure stays an archive limit.
pub(super) fn read_library_definitions_limited(
    bytes: &[u8],
    limits: ArchiveLimits,
) -> Result<(BTreeMap<String, Vec<u8>>, Vec<String>)> {
    let members = sketch_zip_members(bytes, limits)?;
    let (selected, unchecked) = select_library_members(&members, limits)?;
    Ok((
        read_zip_bounded_filtered(bytes, limits, Some(&selected))?,
        unchecked,
    ))
}

fn select_library_members(
    members: &[ZipMember],
    limits: ArchiveLimits,
) -> Result<(BTreeSet<String>, Vec<String>)> {
    let mut selected = BTreeSet::new();
    let mut unchecked = Vec::new();
    let mut total = 0u64;
    for required in ["meta.json", "document.json"] {
        let Some(member) = members.iter().find(|member| member.name == required) else {
            return Err(Error::MissingPart(required.into()));
        };
        let limit = if required == "document.json" {
            limits.document_entry
        } else {
            limits.entry
        };
        if member.size > limit {
            return Err(archive_limit("entry expanded bytes"));
        }
        if total.saturating_add(member.size) > limits.total {
            return Err(archive_limit("total expanded bytes"));
        }
        total += member.size;
        selected.insert(required.to_owned());
    }
    for member in members {
        if !member.name.starts_with("pages/") || !member.name.ends_with(".json") {
            continue;
        }
        if member.size > limits.entry || total.saturating_add(member.size) > limits.total {
            unchecked.push(member.name.clone());
            continue;
        }
        total += member.size;
        selected.insert(member.name.clone());
    }
    Ok((selected, unchecked))
}

pub(super) fn attach_sketch_libraries_with(
    files: &mut BTreeMap<String, Vec<u8>>,
    libraries: &[&[u8]],
    limits: ArchiveLimits,
) -> Result<()> {
    if libraries.is_empty() {
        return Ok(());
    }
    let mut document = json_part(files, "document.json")?;
    let mut pages = Vec::new();
    for (name, bytes) in files.iter() {
        if let Some(id) = name
            .strip_prefix("pages/")
            .and_then(|name| name.strip_suffix(".json"))
        {
            let _ = id;
            pages.push(
                serde_json::from_slice::<Value>(bytes)
                    .map_err(|e| Error::MalformedJson(format!("{name}: {e}")))?,
            );
        }
    }
    let mut defined = BTreeSet::new();
    let mut needed = BTreeSet::new();
    let mut style_ids = BTreeSet::new();
    let mut referenced_styles = BTreeSet::new();
    collect_archive_symbols(
        &document,
        &pages,
        &mut defined,
        &mut needed,
        &mut style_ids,
        &mut referenced_styles,
    );
    let mut masters: BTreeMap<String, LibraryMaster> = BTreeMap::new();
    // None records two different definitions for one ID. It blocks only a
    // reference that still needs a library copy; unused collisions do not.
    let mut styles: BTreeMap<String, Option<LibraryStyle>> = BTreeMap::new();
    let mut checked = Vec::new();
    for library in libraries {
        let (lib_files, unchecked) = read_library_definitions_limited(library, limits)?;
        let lib_doc = json_part(&lib_files, "document.json")?;
        let document_id = lib_doc
            .get("do_objectID")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .unwrap_or("library")
            .to_owned();
        let name = document
            .get("perDocumentLibraries")
            .and_then(Value::as_array)
            .and_then(|entries| {
                entries.iter().find(|entry| {
                    entry.get("documentID").and_then(Value::as_str) == Some(document_id.as_str())
                })
            })
            .and_then(|entry| entry.get("name").and_then(Value::as_str))
            .unwrap_or(document_id.as_str())
            .to_owned();
        checked.push(json!({"documentId": document_id, "name": name, "unchecked": unchecked}));
        let mut lib_pages = Vec::new();
        for (entry_name, bytes) in &lib_files {
            if entry_name
                .strip_prefix("pages/")
                .and_then(|name| name.strip_suffix(".json"))
                .is_some()
            {
                lib_pages.push(
                    serde_json::from_slice::<Value>(bytes)
                        .map_err(|e| Error::MalformedJson(format!("{entry_name}: {e}")))?,
                );
            }
        }
        let mut lib_defined = BTreeSet::new();
        let mut lib_needed = BTreeSet::new();
        let mut lib_styles = BTreeSet::new();
        let mut lib_refs = BTreeSet::new();
        collect_archive_symbols(
            &lib_doc,
            &lib_pages,
            &mut lib_defined,
            &mut lib_needed,
            &mut lib_styles,
            &mut lib_refs,
        );
        for page in &lib_pages {
            index_library_masters(page.get("layers"), &document_id, &name, &mut masters)?;
        }
        if let Some(entries) = lib_doc.get("foreignSymbols").and_then(Value::as_array) {
            for entry in entries {
                if let Some(master) = entry
                    .get("symbolMaster")
                    .filter(|master| master.is_object())
                {
                    remember_library_master(master, &document_id, &name, &mut masters)?;
                }
            }
        }
        if let Some(entries) = lib_doc["foreignVariantSets"].as_array() {
            for entry in entries {
                index_library_masters(
                    entry["variantSet"].get("layers"),
                    &document_id,
                    &name,
                    &mut masters,
                )?;
            }
        }
        index_library_styles(&lib_doc, &document_id, &name, &mut styles)?;
    }
    document["sketchCheckedLibraries"] = Value::Array(checked);
    let mut pending: Vec<String> = needed.difference(&defined).cloned().collect();
    let mut linked = 0usize;
    while let Some(symbol) = pending.pop() {
        if defined.contains(&symbol) {
            continue;
        }
        let Some(master) = masters.get(&symbol).cloned() else {
            continue;
        };
        linked += 1;
        if linked > 512 {
            return Err(Error::Unsupported(
                "Sketch library dependency set exceeds 512 symbols; select a smaller library working set".into(),
            ));
        }
        let entry = json!({
            "_class": "MSImmutableForeignSymbol",
            "do_objectID": sketch_id(&format!("{}:{}", master.document_id, symbol)),
            "libraryID": master.document_id,
            "sourceLibraryName": master.name,
            "symbolPrivate": false,
            "originalMaster": master.master,
            "symbolMaster": master.master,
        });
        defined.insert(symbol);
        let mut nested = BTreeSet::new();
        collect_one_layer(
            &master.master,
            &mut defined,
            &mut nested,
            &mut referenced_styles,
        );
        pending.extend(nested);
        let symbols = document
            .as_object_mut()
            .ok_or_else(|| Error::MalformedJson("document.json".into()))?
            .entry("foreignSymbols")
            .or_insert_with(|| json!([]));
        symbols
            .as_array_mut()
            .ok_or_else(|| Error::MalformedJson("foreignSymbols".into()))?
            .push(entry);
    }
    for style_id in referenced_styles {
        if style_ids.contains(&style_id) {
            continue;
        }
        let style = match styles.get(&style_id) {
            Some(Some(style)) => style.clone(),
            Some(None) => {
                return Err(Error::Unsupported(format!(
                    "ambiguous Sketch library style {style_id}。多个本地库以不同内容定义了同一个共享样式 ID，不会按名称挑选。"
                )));
            }
            None => continue,
        };
        let entry = json!({
            "_class": style.class_name,
            "do_objectID": sketch_id(&format!("{}:{}", style.document_id, style_id)),
            "libraryID": style.document_id,
            "sourceLibraryName": style.name,
            "symbolPrivate": false,
            "remoteStyleID": style.remote_id,
            "localSharedStyle": style.local,
        });
        style_ids.insert(style_id.clone());
        if let Some(local) = style.local.get("do_objectID").and_then(Value::as_str) {
            style_ids.insert(local.to_ascii_uppercase());
        }
        let container = style.container;
        let values = document
            .as_object_mut()
            .ok_or_else(|| Error::MalformedJson("document.json".into()))?
            .entry(container)
            .or_insert_with(|| json!([]));
        values
            .as_array_mut()
            .ok_or_else(|| Error::MalformedJson(container.into()))?
            .push(entry);
    }
    files.insert(
        "document.json".into(),
        serde_json::to_vec(&document).map_err(|e| Error::Io(e.to_string()))?,
    );
    Ok(())
}

fn collect_archive_symbols(
    document: &Value,
    pages: &[Value],
    defined: &mut BTreeSet<String>,
    needed: &mut BTreeSet<String>,
    styles: &mut BTreeSet<String>,
    referenced: &mut BTreeSet<String>,
) {
    if let Some(entries) = document["foreignVariantSets"].as_array() {
        for entry in entries {
            if let Some(set) = entry.get("variantSet") {
                collect_one_layer(set, defined, needed, referenced);
            }
        }
    }
    for page in pages {
        if let Some(layers) = page.get("layers").and_then(Value::as_array) {
            for layer in layers {
                collect_one_layer(layer, defined, needed, referenced);
            }
        }
    }
    if let Some(entries) = document.get("foreignSymbols").and_then(Value::as_array) {
        for entry in entries {
            if let Some(master) = entry.get("symbolMaster") {
                collect_one_layer(master, defined, needed, referenced);
            }
        }
    }
    for (container, _) in [("layerStyles", "paint"), ("layerTextStyles", "text")] {
        if let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        {
            for object in objects {
                if let Some(id) = object.get("do_objectID").and_then(Value::as_str) {
                    styles.insert(id.to_ascii_uppercase());
                }
            }
        }
    }
    for container in ["foreignLayerStyles", "foreignTextStyles"] {
        if let Some(entries) = document.get(container).and_then(Value::as_array) {
            for entry in entries {
                for id in [
                    entry
                        .pointer("/localSharedStyle/do_objectID")
                        .and_then(Value::as_str),
                    entry.get("remoteStyleID").and_then(Value::as_str),
                ]
                .into_iter()
                .flatten()
                {
                    styles.insert(id.to_ascii_uppercase());
                }
            }
        }
    }
}

fn collect_one_layer(
    layer: &Value,
    defined: &mut BTreeSet<String>,
    needed: &mut BTreeSet<String>,
    referenced: &mut BTreeSet<String>,
) {
    match layer.get("_class").and_then(Value::as_str) {
        Some("symbolMaster") => {
            if let Some(id) = layer
                .get("symbolID")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            {
                defined.insert(id.to_ascii_uppercase());
            }
        }
        Some("symbolInstance") => {
            if let Some(id) = layer
                .get("symbolID")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            {
                needed.insert(id.to_ascii_uppercase());
            }
            for override_value in layer
                .get("overrideValues")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let name = override_value
                    .get("overrideName")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if (name.ends_with("_layerStyle") || name.ends_with("_textStyle"))
                    && let Some(id) = override_value
                        .get("value")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                {
                    referenced.insert(id.to_ascii_uppercase());
                }
                if name.ends_with("_symbolID")
                    && let Some(id) = override_value
                        .get("value")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                {
                    needed.insert(id.to_ascii_uppercase());
                }
            }
        }
        _ => {}
    }
    if let Some(children) = layer.get("layers").and_then(Value::as_array) {
        for child in children {
            collect_one_layer(child, defined, needed, referenced);
        }
    }
}

fn remember_library_master(
    master: &Value,
    document_id: &str,
    name: &str,
    masters: &mut BTreeMap<String, LibraryMaster>,
) -> Result<()> {
    let Some(symbol) = master
        .get("symbolID")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    else {
        return Ok(());
    };
    let key = symbol.to_ascii_uppercase();
    if let Some(previous) = masters.get(&key)
        && previous.master != *master
    {
        return Err(Error::Unsupported(format!(
            "ambiguous Sketch library symbol {symbol}。多个本地库以不同内容定义了同一个 symbolID，不会按名称挑选。"
        )));
    }
    masters.insert(
        key,
        LibraryMaster {
            document_id: document_id.to_owned(),
            name: name.to_owned(),
            master: master.clone(),
        },
    );
    Ok(())
}

fn index_library_masters(
    layers: Option<&Value>,
    document_id: &str,
    name: &str,
    masters: &mut BTreeMap<String, LibraryMaster>,
) -> Result<()> {
    let Some(layers) = layers.and_then(Value::as_array) else {
        return Ok(());
    };
    for layer in layers {
        if layer.get("_class").and_then(Value::as_str) == Some("symbolMaster") {
            remember_library_master(layer, document_id, name, masters)?;
        }
        index_library_masters(layer.get("layers"), document_id, name, masters)?;
    }
    Ok(())
}

fn index_library_styles(
    document: &Value,
    document_id: &str,
    name: &str,
    styles: &mut BTreeMap<String, Option<LibraryStyle>>,
) -> Result<()> {
    for (container, class_name) in [
        ("layerStyles", "MSImmutableForeignLayerStyle"),
        ("layerTextStyles", "MSImmutableForeignTextStyle"),
    ] {
        if let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        {
            for object in objects {
                remember_library_style(
                    object,
                    object.get("do_objectID").and_then(Value::as_str),
                    container,
                    class_name,
                    document_id,
                    name,
                    styles,
                )?;
            }
        }
    }
    for (container, class_name) in [
        ("foreignLayerStyles", "MSImmutableForeignLayerStyle"),
        ("foreignTextStyles", "MSImmutableForeignTextStyle"),
    ] {
        if let Some(entries) = document.get(container).and_then(Value::as_array) {
            for entry in entries {
                let Some(local) = entry.get("localSharedStyle") else {
                    continue;
                };
                let remote = entry.get("remoteStyleID").and_then(Value::as_str);
                remember_library_style(
                    local,
                    remote,
                    container,
                    class_name,
                    document_id,
                    name,
                    styles,
                )?;
                if let Some(local_id) = local.get("do_objectID").and_then(Value::as_str)
                    && remote != Some(local_id)
                {
                    remember_library_style(
                        local,
                        Some(local_id),
                        container,
                        class_name,
                        document_id,
                        name,
                        styles,
                    )?;
                }
            }
        }
    }
    Ok(())
}

fn remember_library_style(
    local: &Value,
    remote: Option<&str>,
    container: &'static str,
    class_name: &'static str,
    document_id: &str,
    name: &str,
    styles: &mut BTreeMap<String, Option<LibraryStyle>>,
) -> Result<()> {
    let Some(remote) = remote.filter(|id| !id.is_empty()) else {
        return Ok(());
    };
    let key = remote.to_ascii_uppercase();
    let conflict = styles
        .get(&key)
        .is_some_and(|previous| previous.as_ref().is_none_or(|style| style.local != *local));
    if conflict {
        styles.insert(key, None);
        return Ok(());
    }
    styles.entry(key).or_insert_with(|| {
        Some(LibraryStyle {
            document_id: document_id.to_owned(),
            name: name.to_owned(),
            class_name,
            container: if class_name.contains("Text") {
                "foreignTextStyles"
            } else {
                "foreignLayerStyles"
            },
            remote_id: remote.to_owned(),
            local: local.clone(),
        })
    });
    let _ = container;
    Ok(())
}

#[derive(Clone)]
struct LibraryMaster {
    document_id: String,
    name: String,
    master: Value,
}
#[derive(Clone)]
struct LibraryStyle {
    document_id: String,
    name: String,
    class_name: &'static str,
    container: &'static str,
    remote_id: String,
    local: Value,
}
