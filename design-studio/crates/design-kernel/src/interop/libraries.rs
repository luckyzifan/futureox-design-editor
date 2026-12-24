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
    if let Some(meta) = members.iter().find(|member| member.name == "meta.json") {
        if meta.size > limits.entry {
            return Err(archive_limit("entry expanded bytes"));
        }
        if total.saturating_add(meta.size) > limits.total {
            return Err(archive_limit("total expanded bytes"));
        }
        total += meta.size;
        selected.insert("meta.json".to_owned());
    }
    let Some(doc_member) = members.iter().find(|member| member.name == "document.json") else {
        return Err(Error::MissingPart("document.json".into()));
    };
    if doc_member.size > limits.document_entry {
        return Err(archive_limit("entry expanded bytes"));
    }
    if total.saturating_add(doc_member.size) > limits.total {
        return Err(archive_limit("total expanded bytes"));
    }
    total += doc_member.size;
    selected.insert("document.json".to_owned());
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

fn collect_image_refs(value: &Value, refs: &mut BTreeSet<String>, depth: usize) {
    if depth > 64 {
        return;
    }
    match value {
        Value::Object(map) => {
            if let Some(reference) = map.get("_ref").and_then(Value::as_str)
                && !reference.is_empty()
                && (map.get("_ref_class").and_then(Value::as_str) == Some("MSImageData")
                    || reference.starts_with("images/"))
            {
                refs.insert(reference.to_owned());
            }
            for v in map.values() {
                collect_image_refs(v, refs, depth + 1);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_image_refs(item, refs, depth + 1);
            }
        }
        _ => {}
    }
}

fn match_library_image_member<'a>(members: &'a [ZipMember], reference: &str) -> Option<&'a str> {
    let replaced = reference.replace('\\', "/");
    let mut norm = replaced.as_str();
    while let Some(rest) = norm.strip_prefix("./") {
        norm = rest;
    }
    norm = norm.trim_start_matches('/');
    if norm.is_empty() {
        return None;
    }
    let with_images = if norm.starts_with("images/") {
        norm.to_owned()
    } else {
        format!("images/{norm}")
    };
    if let Some(m) = members
        .iter()
        .find(|m| m.name == with_images || m.name == norm)
    {
        return Some(m.name.as_str());
    }
    let with_images_lower = with_images.to_ascii_lowercase();
    let norm_lower = norm.to_ascii_lowercase();
    if let Some(m) = members.iter().find(|m| {
        let ml = m.name.to_ascii_lowercase();
        ml == with_images_lower || ml == norm_lower
    }) {
        return Some(m.name.as_str());
    }
    let prefix_dot = format!("{with_images_lower}.");
    if let Some(m) = members.iter().find(|m| {
        let ml = m.name.to_ascii_lowercase();
        ml.strip_prefix(&prefix_dot)
            .is_some_and(|ext| !ext.is_empty() && !ext.contains('/'))
    }) {
        return Some(m.name.as_str());
    }
    if let Some((stem, ext)) = with_images_lower.rsplit_once('.')
        && !ext.contains('/')
        && let Some(m) = members.iter().find(|m| m.name.to_ascii_lowercase() == stem)
    {
        return Some(m.name.as_str());
    }
    None
}

fn rewrite_image_refs(value: &mut Value, remaps: &BTreeMap<String, String>, depth: usize) {
    if depth > 64 || remaps.is_empty() {
        return;
    }
    match value {
        Value::Object(map) => {
            if let Some(reference) = map.get("_ref").and_then(Value::as_str)
                && let Some(replacement) = remaps.get(reference)
            {
                map.insert("_ref".into(), Value::String(replacement.clone()));
            }
            for v in map.values_mut() {
                rewrite_image_refs(v, remaps, depth + 1);
            }
        }
        Value::Array(items) => {
            for item in items {
                rewrite_image_refs(item, remaps, depth + 1);
            }
        }
        _ => {}
    }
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
    if let Some(inline_pages) = document.get("pages").and_then(Value::as_array) {
        for page in inline_pages {
            if page.get("_class").and_then(Value::as_str) == Some("page") {
                pages.push(page.clone());
            }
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
    let mut masters: BTreeMap<String, Option<LibraryMaster>> = BTreeMap::new();
    // None records two different definitions for one ID. It blocks only a
    // reference that still needs a library copy; unused collisions do not.
    let mut styles: BTreeMap<String, Option<LibraryStyle>> = BTreeMap::new();
    let mut checked = Vec::new();
    let mut shared_swatches: Vec<Value> = Vec::new();
    let mut foreign_swatches: Vec<Value> = Vec::new();
    for (library_index, library) in libraries.iter().enumerate() {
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
        if let Some(inline_pages) = lib_doc.get("pages").and_then(Value::as_array) {
            for page in inline_pages {
                if page.get("_class").and_then(Value::as_str) == Some("page") {
                    lib_pages.push(page.clone());
                }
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
            index_library_masters(
                page.get("layers"),
                library_index,
                &document_id,
                &name,
                &document_id,
                &name,
                None,
                None,
                None,
                &mut masters,
            )?;
        }
        if let Some(entries) = lib_doc.get("foreignSymbols").and_then(Value::as_array) {
            for entry in entries {
                if let Some(master) = entry
                    .get("symbolMaster")
                    .filter(|master| master.is_object())
                {
                    let owner_id = entry
                        .get("libraryID")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                        .unwrap_or(document_id.as_str());
                    let owner_name = entry
                        .get("sourceLibraryName")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(name.as_str());
                    let original = entry
                        .get("originalMaster")
                        .filter(|value| value.is_object())
                        .cloned()
                        .or_else(|| Some(master.clone()));
                    remember_library_master(
                        master,
                        library_index,
                        &document_id,
                        &name,
                        owner_id,
                        owner_name,
                        Some(entry.clone()),
                        original,
                        None,
                        &mut masters,
                    )?;
                }
            }
        }
        if let Some(entries) = lib_doc["foreignVariantSets"].as_array() {
            for entry in entries {
                let owner_id = entry
                    .get("libraryID")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .unwrap_or(document_id.as_str());
                let owner_name = entry
                    .get("sourceLibraryName")
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(name.as_str());
                let set = entry.get("variantSet").filter(|set| set.is_object());
                let mut layers = Vec::new();
                if let Some(set) = set {
                    collect_symbol_masters(set.get("layers"), &mut layers);
                }
                if layers.is_empty()
                    && let Some(set) = entry
                        .get("originalVariantSet")
                        .filter(|set| set.is_object())
                {
                    collect_symbol_masters(set.get("layers"), &mut layers);
                }
                let symbols = layers
                    .iter()
                    .filter_map(|master| master.get("symbolID").and_then(Value::as_str))
                    .filter(|id| !id.is_empty())
                    .map(str::to_ascii_uppercase)
                    .collect::<BTreeSet<_>>();
                let variant = VariantSource {
                    entry: entry.clone(),
                    symbols,
                };
                for master in &layers {
                    remember_library_master(
                        master,
                        library_index,
                        &document_id,
                        &name,
                        owner_id,
                        owner_name,
                        Some(entry.clone()),
                        None,
                        Some(variant.clone()),
                        &mut masters,
                    )?;
                }
            }
        }
        index_library_styles(&lib_doc, library_index, &document_id, &name, &mut styles)?;
        if let Some(objects) = lib_doc
            .get("sharedSwatches")
            .and_then(|container| container.get("objects"))
            .and_then(Value::as_array)
        {
            for swatch in objects {
                if swatch.is_object() {
                    shared_swatches.push(swatch.clone());
                }
            }
        }
        if let Some(entries) = lib_doc.get("foreignSwatches").and_then(Value::as_array) {
            for swatch in entries {
                if swatch.is_object() {
                    foreign_swatches.push(swatch.clone());
                }
            }
        }
    }
    document["sketchCheckedLibraries"] = Value::Array(checked);
    let mut pending: Vec<String> = needed.difference(&defined).cloned().collect();
    let mut linked = 0usize;
    let mut linked_masters: Vec<(usize, Value)> = Vec::new();
    let mut linked_variants: Vec<(usize, Value)> = Vec::new();
    let mut needed_images_by_lib: BTreeMap<usize, BTreeSet<String>> = BTreeMap::new();
    while let Some(symbol) = pending.pop() {
        if defined.contains(&symbol) {
            continue;
        }
        let master = match masters.get(&symbol) {
            Some(Some(master)) => master.clone(),
            Some(None) => {
                return Err(Error::Unsupported(format!(
                    "ambiguous Sketch library symbol {symbol}。多个本地库以不同内容定义了同一个 symbolID，不会按名称挑选。"
                )));
            }
            None => continue,
        };
        linked += 1;
        if linked > 512 {
            return Err(Error::Unsupported(
                "Sketch library dependency set exceeds 512 symbols; select a smaller library working set".into(),
            ));
        }
        if let Some(variant) = master.variant.clone() {
            let mut entry = variant.entry.clone();
            if !entry.is_object() {
                entry = json!({});
            }
            entry["_class"] = json!("MSImmutableForeignVariantSet");
            if entry
                .get("do_objectID")
                .and_then(Value::as_str)
                .is_none_or(|id| id.is_empty())
            {
                entry["do_objectID"] = json!(sketch_id(&format!(
                    "{}:{}",
                    master.owner_library_id, symbol
                )));
            }
            entry["libraryID"] = json!(master.owner_library_id);
            entry["sourceLibraryName"] = json!(master.owner_name);
            if entry.get("originalVariantSet").is_none() {
                entry["originalVariantSet"] =
                    entry.get("variantSet").cloned().unwrap_or(Value::Null);
            }
            if let Some(set) = entry
                .get("variantSet")
                .or_else(|| entry.get("originalVariantSet"))
            {
                collect_image_refs(
                    set,
                    needed_images_by_lib
                        .entry(master.source_library)
                        .or_default(),
                    0,
                );
            }
            defined.insert(symbol.clone());
            for member in &variant.symbols {
                defined.insert(member.clone());
            }
            let mut nested = BTreeSet::new();
            if let Some(set) = entry
                .get("variantSet")
                .or_else(|| entry.get("originalVariantSet"))
            {
                collect_one_layer(set, &mut defined, &mut nested, &mut referenced_styles);
            }
            pending.extend(nested);
            linked_variants.push((master.source_library, entry));
            continue;
        }
        collect_image_refs(
            &master.master,
            needed_images_by_lib
                .entry(master.source_library)
                .or_default(),
            0,
        );
        let mut entry = master
            .template
            .clone()
            .filter(|value| value.is_object())
            .unwrap_or_else(|| json!({}));
        entry["_class"] = json!("MSImmutableForeignSymbol");
        if entry
            .get("do_objectID")
            .and_then(Value::as_str)
            .is_none_or(|id| id.is_empty())
        {
            entry["do_objectID"] = json!(sketch_id(&format!(
                "{}:{}",
                master.owner_library_id, symbol
            )));
        }
        entry["libraryID"] = json!(master.owner_library_id);
        entry["sourceLibraryName"] = json!(master.owner_name);
        if entry.get("symbolPrivate").is_none() {
            entry["symbolPrivate"] = json!(false);
        }
        entry["originalMaster"] = master
            .original_master
            .clone()
            .unwrap_or_else(|| master.master.clone());
        entry["symbolMaster"] = master.master.clone();
        defined.insert(symbol);
        let mut nested = BTreeSet::new();
        collect_one_layer(
            &master.master,
            &mut defined,
            &mut nested,
            &mut referenced_styles,
        );
        pending.extend(nested);
        linked_masters.push((master.source_library, entry));
    }
    let mut linked_styles: Vec<(usize, &'static str, Value)> = Vec::new();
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
        collect_image_refs(
            &style.local,
            needed_images_by_lib
                .entry(style.source_library)
                .or_default(),
            0,
        );
        let mut entry = style
            .template
            .clone()
            .filter(|value| value.is_object())
            .unwrap_or_else(|| json!({}));
        entry["_class"] = json!(style.class_name);
        if entry
            .get("do_objectID")
            .and_then(Value::as_str)
            .is_none_or(|id| id.is_empty())
        {
            entry["do_objectID"] = json!(sketch_id(&format!("{}:{}", style.document_id, style_id)));
        }
        entry["libraryID"] = json!(style.document_id);
        entry["sourceLibraryName"] = json!(style.name);
        if entry.get("symbolPrivate").is_none() {
            entry["symbolPrivate"] = json!(false);
        }
        entry["remoteStyleID"] = json!(style.remote_id);
        entry["localSharedStyle"] = style.local.clone();
        style_ids.insert(style_id.clone());
        if let Some(local) = style.local.get("do_objectID").and_then(Value::as_str) {
            style_ids.insert(local.to_ascii_uppercase());
        }
        linked_styles.push((style.source_library, style.container, entry));
    }
    // Extract ONLY the image members referenced by linked library symbols and
    // shared styles, keeping unused library bitmaps compressed and respecting
    // the same per-entry and total expanded byte budgets.
    let mut remaps_by_lib: BTreeMap<usize, BTreeMap<String, String>> = BTreeMap::new();
    let mut current_total: u64 = files.values().map(|v| v.len() as u64).sum();
    for (lib_idx, refs) in needed_images_by_lib {
        if refs.is_empty() {
            continue;
        }
        let members = sketch_zip_members(libraries[lib_idx], limits)?;
        let mut wanted = BTreeSet::new();
        let mut ref_to_member: BTreeMap<String, String> = BTreeMap::new();
        for reference in &refs {
            if let Some(member) = match_library_image_member(&members, reference) {
                wanted.insert(member.to_owned());
                ref_to_member.insert(reference.clone(), member.to_owned());
            }
        }
        if wanted.is_empty() {
            continue;
        }
        let extracted = read_zip_bounded_filtered(libraries[lib_idx], limits, Some(&wanted))?;
        let mut member_target: BTreeMap<String, String> = BTreeMap::new();
        for (member_name, data) in extracted {
            if let Some(existing) = files.get(&member_name) {
                if existing == &data {
                    member_target.insert(member_name.clone(), member_name);
                    continue;
                }
                let base = member_name.strip_prefix("images/").unwrap_or(&member_name);
                let mut candidate = format!("images/lib-{lib_idx}-{base}");
                let mut suffix = 0usize;
                while files.contains_key(&candidate) {
                    suffix += 1;
                    candidate = format!("images/lib-{lib_idx}-{suffix}-{base}");
                }
                current_total = current_total.saturating_add(data.len() as u64);
                if current_total > limits.total {
                    return Err(archive_limit("total expanded bytes"));
                }
                files.insert(candidate.clone(), data);
                member_target.insert(member_name, candidate);
            } else {
                current_total = current_total.saturating_add(data.len() as u64);
                if current_total > limits.total {
                    return Err(archive_limit("total expanded bytes"));
                }
                files.insert(member_name.clone(), data);
                member_target.insert(member_name.clone(), member_name);
            }
        }
        let mut remaps = BTreeMap::new();
        for (orig_ref, member_name) in ref_to_member {
            if let Some(final_name) = member_target.get(&member_name)
                && final_name != &orig_ref
            {
                remaps.insert(orig_ref, final_name.clone());
            }
        }
        if !remaps.is_empty() {
            remaps_by_lib.insert(lib_idx, remaps);
        }
    }
    for (lib_idx, mut entry) in linked_masters {
        if let Some(remaps) = remaps_by_lib.get(&lib_idx) {
            rewrite_image_refs(&mut entry, remaps, 0);
        }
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
    for (lib_idx, mut entry) in linked_variants {
        if let Some(remaps) = remaps_by_lib.get(&lib_idx) {
            rewrite_image_refs(&mut entry, remaps, 0);
        }
        let values = document
            .as_object_mut()
            .ok_or_else(|| Error::MalformedJson("document.json".into()))?
            .entry("foreignVariantSets")
            .or_insert_with(|| json!([]));
        values
            .as_array_mut()
            .ok_or_else(|| Error::MalformedJson("foreignVariantSets".into()))?
            .push(entry);
    }
    for (lib_idx, container, mut entry) in linked_styles {
        if let Some(remaps) = remaps_by_lib.get(&lib_idx) {
            rewrite_image_refs(&mut entry, remaps, 0);
        }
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
    merge_library_swatches(&mut document, &shared_swatches, &foreign_swatches)?;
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
    if let Some(id) = layer
        .get("sharedStyleID")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    {
        referenced.insert(id.to_ascii_uppercase());
    }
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

fn collect_symbol_masters(layers: Option<&Value>, out: &mut Vec<Value>) {
    let Some(layers) = layers.and_then(Value::as_array) else {
        return;
    };
    for layer in layers {
        if layer.get("_class").and_then(Value::as_str) == Some("symbolMaster") {
            out.push(layer.clone());
        }
        collect_symbol_masters(layer.get("layers"), out);
    }
}

fn merge_library_swatches(document: &mut Value, shared: &[Value], foreign: &[Value]) -> Result<()> {
    if !shared.is_empty() {
        let root = document
            .as_object_mut()
            .ok_or_else(|| Error::MalformedJson("document.json".into()))?;
        let container = root
            .entry("sharedSwatches")
            .or_insert_with(|| json!({"_class": "swatchContainer", "objects": []}));
        let objects = container
            .get_mut("objects")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| Error::MalformedJson("sharedSwatches".into()))?;
        for swatch in shared {
            let id = swatch
                .get("do_objectID")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            if let Some(existing) = objects.iter().find(|entry| {
                entry
                    .get("do_objectID")
                    .and_then(Value::as_str)
                    .is_some_and(|current| current.eq_ignore_ascii_case(id))
            }) {
                if existing != swatch {
                    return Err(Error::AmbiguousLibraryResource(format!(
                        "ambiguous Sketch library swatch {id}。多个本地库以不同内容定义了同一个色板 ID。"
                    )));
                }
                continue;
            }
            objects.push(swatch.clone());
        }
    }
    if !foreign.is_empty() {
        let root = document
            .as_object_mut()
            .ok_or_else(|| Error::MalformedJson("document.json".into()))?;
        let entries = root
            .entry("foreignSwatches")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| Error::MalformedJson("foreignSwatches".into()))?;
        for swatch in foreign {
            let library = swatch
                .get("libraryID")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let remote = swatch
                .get("remoteSwatchID")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if library.is_empty() || remote.is_empty() {
                continue;
            }
            if let Some(existing) = entries.iter().find(|entry| {
                entry
                    .get("libraryID")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id.eq_ignore_ascii_case(library))
                    && entry
                        .get("remoteSwatchID")
                        .and_then(Value::as_str)
                        .is_some_and(|id| id.eq_ignore_ascii_case(remote))
            }) {
                if existing != swatch {
                    return Err(Error::AmbiguousLibraryResource(format!(
                        "ambiguous Sketch library swatch {library}/{remote}。多个本地库以不同内容定义了同一个外部色板。"
                    )));
                }
                continue;
            }
            entries.push(swatch.clone());
        }
    }
    Ok(())
}

fn remember_library_master(
    master: &Value,
    source_library: usize,
    document_id: &str,
    name: &str,
    owner_library_id: &str,
    owner_name: &str,
    template: Option<Value>,
    original_master: Option<Value>,
    variant: Option<VariantSource>,
    masters: &mut BTreeMap<String, Option<LibraryMaster>>,
) -> Result<()> {
    let Some(symbol) = master
        .get("symbolID")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    else {
        return Ok(());
    };
    let key = symbol.to_ascii_uppercase();
    let value = LibraryMaster {
        source_library,
        document_id: document_id.to_owned(),
        name: name.to_owned(),
        owner_library_id: owner_library_id.to_owned(),
        owner_name: owner_name.to_owned(),
        master: master.clone(),
        original_master,
        template,
        variant,
    };
    match masters.get(&key) {
        Some(Some(previous)) if previous.master != *master => {
            masters.insert(key, None);
        }
        Some(None) => {}
        _ => {
            masters.insert(key, Some(value));
        }
    }
    Ok(())
}

fn index_library_masters(
    layers: Option<&Value>,
    source_library: usize,
    document_id: &str,
    name: &str,
    owner_library_id: &str,
    owner_name: &str,
    template: Option<Value>,
    original_master: Option<Value>,
    variant: Option<VariantSource>,
    masters: &mut BTreeMap<String, Option<LibraryMaster>>,
) -> Result<()> {
    let Some(layers) = layers.and_then(Value::as_array) else {
        return Ok(());
    };
    for layer in layers {
        if layer.get("_class").and_then(Value::as_str) == Some("symbolMaster") {
            remember_library_master(
                layer,
                source_library,
                document_id,
                name,
                owner_library_id,
                owner_name,
                template.clone(),
                original_master.clone(),
                variant.clone(),
                masters,
            )?;
        }
        index_library_masters(
            layer.get("layers"),
            source_library,
            document_id,
            name,
            owner_library_id,
            owner_name,
            template.clone(),
            original_master.clone(),
            variant.clone(),
            masters,
        )?;
    }
    Ok(())
}

fn index_library_styles(
    document: &Value,
    source_library: usize,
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
                    source_library,
                    document_id,
                    name,
                    None,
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
                let owner_id = entry
                    .get("libraryID")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .unwrap_or(document_id);
                let owner_name = entry
                    .get("sourceLibraryName")
                    .and_then(Value::as_str)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(name);
                let remote = entry.get("remoteStyleID").and_then(Value::as_str);
                remember_library_style(
                    local,
                    remote,
                    container,
                    class_name,
                    source_library,
                    owner_id,
                    owner_name,
                    Some(entry.clone()),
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
                        source_library,
                        owner_id,
                        owner_name,
                        Some(entry.clone()),
                        styles,
                    )?;
                }
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn remember_library_style(
    local: &Value,
    remote: Option<&str>,
    container: &'static str,
    class_name: &'static str,
    source_library: usize,
    document_id: &str,
    name: &str,
    template: Option<Value>,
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
            source_library,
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
            template: template.clone(),
        })
    });
    let _ = container;
    Ok(())
}

#[derive(Clone)]
struct VariantSource {
    entry: Value,
    symbols: BTreeSet<String>,
}
#[derive(Clone)]
struct LibraryMaster {
    source_library: usize,
    document_id: String,
    name: String,
    owner_library_id: String,
    owner_name: String,
    master: Value,
    original_master: Option<Value>,
    template: Option<Value>,
    variant: Option<VariantSource>,
}
#[derive(Clone)]
struct LibraryStyle {
    source_library: usize,
    document_id: String,
    name: String,
    class_name: &'static str,
    container: &'static str,
    remote_id: String,
    local: Value,
    template: Option<Value>,
}
