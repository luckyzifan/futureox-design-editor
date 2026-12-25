use super::*;
use crate::design_system::MAX_DOCUMENT_VARIABLE_MODES;

/// Old Draw snapshots wrote a scalar along the modifier axis. The current
/// Vector wire field needs explicit coordinates. Unknown units must still
/// reach the strict encoder and fail instead of being silently converted.
pub(super) fn scalar_repeat_offset(modifier: &Value) -> Option<(f64, f64)> {
    let offset = modifier.get("offset")?;
    let scalar = offset.as_f64().or_else(|| {
        let map = offset.as_object()?;
        if map.len() != 2 || map.get("units")?.as_str()? != "RAW" {
            return None;
        }
        map.get("value")?.as_f64()
    })?;
    match modifier.get("axis").and_then(Value::as_str) {
        Some("Y") => Some((0., scalar)),
        Some("X") | None => Some((scalar, 0.)),
        _ => None,
    }
}

pub(super) fn guid_string(guid: &Value) -> String {
    let session = f64_of(Some(guid), "sessionID");
    let local = f64_of(Some(guid), "localID");
    format!("fig-{session:.0}-{local:.0}")
}

pub(crate) fn reference_guid(value: &Value) -> String {
    if let Some(nested) = value.get("guid") {
        guid_string(nested)
    } else {
        guid_string(value)
    }
}

pub(crate) struct FigCollectionModes {
    pub names: Vec<String>,
    pub mode_names: BTreeMap<String, String>,
    pub default_mode: String,
    pub truncated: bool,
    pub duplicate_names: bool,
}

/// Mode order is the file order. The design system stores at most the document limit of unique
/// names; later names stay in `mode_names` so a reference can be reported
/// instead of applied.
pub(crate) fn fig_collection_modes(record: &Value) -> FigCollectionModes {
    let mut names = Vec::new();
    let mut mode_names = BTreeMap::new();
    let mut duplicate_names = false;
    let mut explicit_default = None;
    if let Some(list) = record.get("variableSetModes").and_then(Value::as_array) {
        for mode in list {
            let name = str_of(mode, "name")
                .filter(|name| !name.is_empty())
                .unwrap_or("Mode")
                .to_string();
            if let Some(mode_id) = mode.get("id") {
                mode_names.insert(reference_guid(mode_id), name.clone());
            }
            if explicit_default.is_none()
                && mode.get("isDefault").and_then(Value::as_bool) == Some(true)
            {
                explicit_default = Some(name.clone());
            }
            if names.iter().any(|existing| existing == &name) {
                duplicate_names = true;
            } else {
                names.push(name);
            }
        }
    }
    if names.is_empty() {
        names.push("Default".into());
    }
    let default_id = record
        .get("defaultModeID")
        .or_else(|| record.get("defaultModeId"))
        .or_else(|| record.get("defaultMode"))
        .or_else(|| record.get("variableSetDefaultMode"))
        .map(reference_guid)
        .unwrap_or_default();
    let default_mode = mode_names
        .get(&default_id)
        .cloned()
        .or(explicit_default)
        .unwrap_or_else(|| names[0].clone());
    let default_mode = if names.iter().any(|name| name == &default_mode) {
        default_mode
    } else {
        names[0].clone()
    };
    let truncated = names.len() > MAX_DOCUMENT_VARIABLE_MODES;
    if truncated {
        names.truncate(MAX_DOCUMENT_VARIABLE_MODES);
    }
    FigCollectionModes {
        names,
        mode_names,
        default_mode,
        truncated,
        duplicate_names,
    }
}

pub(super) fn normalize_mask_runs(doc: &mut Document) -> Result<(), Error> {
    struct Pending {
        id: String,
        page_index: Option<usize>,
        indices: Vec<u32>,
    }
    let mut pending: Vec<Pending> = Vec::new();
    {
        let consider = |id: &str,
                        page_index: Option<usize>,
                        children: &[String],
                        pending: &mut Vec<Pending>|
         -> Result<(), Error> {
            if children.is_empty()
                || !children
                    .iter()
                    .any(|id| doc.nodes.get(id).is_some_and(|n| n.mask && n.visible))
            {
                return Ok(());
            }
            let flags: Vec<u8> = children
                .iter()
                .map(|id| {
                    u8::from(
                        doc.nodes
                            .get(id)
                            .is_some_and(|node| node.mask && node.visible),
                    )
                })
                .collect();
            let indices = crate::fig_geometry::mask_suffixes(&flags).map_err(Error::Malformed)?;
            let Some(first) = indices.last() else {
                return Ok(());
            };
            if page_index.is_none() && indices.len() == 1 && *first == 0 {
                return Ok(());
            }
            pending.push(Pending {
                id: id.to_owned(),
                page_index,
                indices,
            });
            Ok(())
        };
        for (id, node) in &doc.nodes {
            consider(id, None, &node.children, &mut pending)?;
        }
        for (index, page) in doc.pages.iter().enumerate() {
            consider(&page.id, Some(index), &page.children, &mut pending)?;
        }
    }
    for Pending {
        id,
        page_index,
        indices,
    } in pending
    {
        let first = *indices.last().unwrap() as usize;
        if page_index.is_none()
            && (doc.nodes[&id].boolean_operation.is_some()
                || doc.nodes[&id]
                    .layout
                    .as_ref()
                    .is_some_and(|layout| layout.mode != Flow::None))
        {
            let parent = doc.nodes.get_mut(&id).unwrap();
            let mut notes: Vec<String> = parent
                .bindings
                .get("figUntranslated")
                .and_then(|notes| serde_json::from_str(notes).ok())
                .unwrap_or_default();
            notes.push("mask suffix in automatic layout/boolean requires source semantics".into());
            parent.bindings.insert(
                "figUntranslated".into(),
                serde_json::to_string(&notes).unwrap(),
            );
            continue;
        }
        let (width, height, children) = if let Some(index) = page_index {
            (1., 1., std::mem::take(&mut doc.pages[index].children))
        } else {
            let parent = doc.nodes.get_mut(&id).unwrap();
            (
                parent.width,
                parent.height,
                std::mem::take(&mut parent.children),
            )
        };
        let length = children.len();
        let mut source = children.into_iter();
        let mut scoped: Vec<_> = source.by_ref().take(first).collect();
        let mut masks = indices
            .into_iter()
            .rev()
            .map(|index| index as usize)
            .peekable();
        while let Some(start) = masks.next() {
            let end = masks.peek().copied().unwrap_or(length);
            let run: Vec<_> = source.by_ref().take(end - start).collect();
            let base = format!("fig-mask-scope-{}", run[0]);
            let mut key = base.clone();
            let mut nonce = 0;
            while doc.nodes.contains_key(&key) || doc.pages.iter().any(|page| page.id == key) {
                nonce += 1;
                key = format!("{base}-{nonce}");
            }
            let mut group = crate::facet::sample_node(&key, "group");
            group.name = "Mask group".into();
            group.width = width;
            group.height = height;
            group.transform = Transform::default();
            group.fills.clear();
            group.strokes.clear();
            group.effects.clear();
            group.clip = false;
            group.blend = "pass-through".into();
            group.children = run;
            scoped.push(key.clone());
            doc.nodes.insert(key, group);
        }
        if let Some(index) = page_index {
            doc.pages[index].children = scoped;
        } else {
            doc.nodes.get_mut(&id).unwrap().children = scoped;
        }
    }
    Ok(())
}

pub(super) fn import_fig_annotations(doc: &mut Document, records: &BTreeMap<String, Value>) {
    let mut categories = Vec::new();
    let mut category_by_id: BTreeMap<String, crate::reviews::AnnotationCategory> = BTreeMap::new();
    for record in records.values() {
        if str_of(record, "type") != Some("DOCUMENT") {
            continue;
        }
        if let Some(items) = record.get("annotationCategories").and_then(Value::as_array) {
            for item in items {
                let Some(id) = str_of(item, "id").filter(|s| !s.is_empty() && s.len() <= 128)
                else {
                    continue;
                };
                let Some(label) = str_of(item, "label")
                    .filter(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 200)
                else {
                    continue;
                };
                let color = str_of(item, "color")
                    .filter(|s| !s.trim().is_empty() && s.len() <= 64)
                    .unwrap_or("#9747ff");
                let cat = crate::reviews::AnnotationCategory {
                    id: id.to_string(),
                    label: label.to_string(),
                    color: color.to_string(),
                };
                if !category_by_id.contains_key(&cat.id) && categories.len() < 200 {
                    category_by_id.insert(cat.id.clone(), cat.clone());
                    categories.push(cat);
                }
            }
        }
    }
    if !categories.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .annotation_categories = categories;
    }

    let mut node_to_page: Option<BTreeMap<String, usize>> = None;
    let mut page_ids: Option<std::collections::HashSet<String>> = None;
    let mut serial = 0usize;
    for (id, record) in records {
        let annotations = record
            .get("annotations")
            .and_then(Value::as_array)
            .filter(|entries| !entries.is_empty());
        let single = record.get("annotation").filter(|entry| !entry.is_null());
        if annotations.is_none() && single.is_none() {
            continue;
        }
        let node_page = node_to_page.get_or_insert_with(|| {
            let mut map = BTreeMap::new();
            for (index, page) in doc.pages.iter().enumerate() {
                let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
                while let Some(nid) = stack.pop() {
                    if map.insert(nid.to_string(), index).is_none()
                        && let Some(node) = doc.nodes.get(nid)
                    {
                        for child in &node.children {
                            stack.push(child.as_str());
                        }
                    }
                }
            }
            map
        });
        let ids =
            page_ids.get_or_insert_with(|| doc.pages.iter().map(|page| page.id.clone()).collect());
        let (page_id, node_id) = if let Some(&index) = node_page.get(id) {
            (doc.pages[index].id.clone(), Some(id.clone()))
        } else if ids.contains(id.as_str()) {
            (id.clone(), None)
        } else {
            continue;
        };
        let mut raw_entries: Vec<&Value> = Vec::new();
        if let Some(arr) = annotations {
            raw_entries.extend(arr.iter());
        }
        if let Some(single) = single {
            raw_entries.push(single);
        }
        for entry in raw_entries {
            if doc.reviews.len() >= 2000 {
                return;
            }
            let text_raw = entry
                .as_str()
                .or_else(|| str_of(entry, "labelMarkdown"))
                .or_else(|| str_of(entry, "label"))
                .or_else(|| str_of(entry, "text"))
                .or_else(|| str_of(entry, "characters"));
            let Some(text) = text_raw.map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let text: String = text.chars().take(10000).collect();
            let category = str_of(entry, "categoryId")
                .and_then(|cid| category_by_id.get(cid).cloned())
                .or_else(|| {
                    let obj = entry.get("category")?;
                    let cid = str_of(obj, "id").unwrap_or("imported");
                    let label = str_of(obj, "label")?;
                    let color = str_of(obj, "color").unwrap_or("#9747ff");
                    let cat = crate::reviews::AnnotationCategory {
                        id: cid.to_string(),
                        label: label.to_string(),
                        color: color.to_string(),
                    };
                    crate::reviews::valid_category(&cat).then_some(cat)
                });
            let properties: Vec<String> = entry
                .get("properties")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            p.as_str()
                                .or_else(|| str_of(p, "type"))
                                .map(str::trim)
                                .filter(|s| !s.is_empty() && s.len() <= 128)
                                .map(ToString::to_string)
                        })
                        .take(64)
                        .collect()
                })
                .unwrap_or_default();
            let resolved = bool_of(entry, "resolved").unwrap_or(false);
            serial += 1;
            let review_id = format!("fig-ann-{serial}");
            let msg_id = format!("fig-ann-msg-{serial}");
            doc.reviews.push(crate::reviews::Review {
                id: review_id,
                page_id: page_id.clone(),
                position: crate::math::Point { x: 0., y: 0. },
                node_id: node_id.clone(),
                kind: "annotation".into(),
                resolved,
                messages: vec![crate::reviews::Message {
                    id: msg_id,
                    author: "Imported".into(),
                    text,
                    created_at: 0,
                }],
                category: category.map(crate::reviews::ReviewCategory::Object),
                properties,
                pinned_properties: Vec::new(),
            });
        }
    }
}

pub fn document_from_canvas(
    tree: &Value,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
) -> Result<Document, Error> {
    let shared = images
        .into_iter()
        .map(|(k, v)| (k, std::sync::Arc::new(v)))
        .collect();
    document_from_canvas_with_images(tree, shared, kiwi_blobs, None, Vec::new())
}

fn document_from_canvas_with_images_pooled(
    tree: &Value,
    images: BTreeMap<String, std::sync::Arc<Vec<u8>>>,
    kiwi_blobs: Vec<Vec<u8>>,
    generator: Option<&str>,
    retained_animations: Vec<crate::animation::Clip>,
    pooled: bool,
) -> Result<(Document, crate::paint::BinaryAssetPool), Error> {
    let mut cache_guard = if pooled {
        image_cache::FigImportCacheGuard::enter_pooled()
    } else {
        image_cache::FigImportCacheGuard::enter()
    };
    let doc = document_from_canvas_inner(tree, images, kiwi_blobs, generator, retained_animations)?;
    let pool = cache_guard.take_pool();
    Ok((doc, pool))
}

fn document_from_canvas_with_images(
    tree: &Value,
    images: BTreeMap<String, std::sync::Arc<Vec<u8>>>,
    kiwi_blobs: Vec<Vec<u8>>,
    generator: Option<&str>,
    retained_animations: Vec<crate::animation::Clip>,
) -> Result<Document, Error> {
    document_from_canvas_with_images_pooled(
        tree,
        images,
        kiwi_blobs,
        generator,
        retained_animations,
        false,
    )
    .map(|(doc, _)| doc)
}

fn document_from_canvas_inner(
    tree: &Value,
    images: BTreeMap<String, std::sync::Arc<Vec<u8>>>,
    kiwi_blobs: Vec<Vec<u8>>,
    generator: Option<&str>,
    retained_animations: Vec<crate::animation::Clip>,
) -> Result<Document, Error> {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "imported-fig".into(),
        name: "Imported from Figma".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let changes = tree
        .get("nodeChanges")
        .and_then(Value::as_array)
        .ok_or(Error::Malformed("nodeChanges missing".into()))?;

    // Merge every phase by guid (TS :397-401): CREATED then UPDATED patches
    // the same record; REMOVED deletes it.
    let mut records: BTreeMap<String, Value> = BTreeMap::new();
    for change in changes {
        let Some(obj) = change.as_object() else {
            continue;
        };
        let id = guid_string(obj.get("guid").unwrap_or(&Value::Null));
        if str_of(change, "phase") == Some("REMOVED") {
            records.remove(&id);
            continue;
        }
        let entry = records
            .entry(id)
            .or_insert_with(|| Value::Object(Default::default()));
        if let Some(target) = entry.as_object_mut() {
            for (k, v) in obj {
                target.insert(k.clone(), v.clone());
            }
        }
    }

    let display_p3 = records.values().any(|r| {
        !bool_of(r, "internalOnly").unwrap_or(false)
            && str_of(r, "type") == Some("DOCUMENT")
            && ["documentColorProfile", "colorProfile"]
                .iter()
                .any(|key| str_of(r, key) == Some("DISPLAY_P3"))
    });
    if display_p3 {
        doc.color_management = Some(crate::color::ColorSettings {
            document_space: crate::color::ColorSpace::DisplayP3,
            ..Default::default()
        });
        doc.raster_profile = Some(crate::fidelity::RasterProfile::Figma);
    }
    let importer = FigImporter {
        images,
        kiwi_blobs,
        display_p3,
        records: &records,
        futureox_generator: generator == Some("futureox-design"),
    };
    let mut document_notes: Vec<String> = Vec::new();
    let mut mixed_srgb_in_p3 = false;
    for record in records
        .values()
        .filter(|r| !bool_of(r, "internalOnly").unwrap_or(false))
    {
        for key in ["documentColorProfile", "colorProfile"] {
            if let Some(profile) = str_of(record, key) {
                if display_p3 && matches!(profile, "SRGB" | "LEGACY") {
                    mixed_srgb_in_p3 = true;
                } else if (display_p3 && profile != "DISPLAY_P3")
                    || (!display_p3 && !matches!(profile, "LEGACY" | "SRGB"))
                {
                    return Err(Error::Unsupported(format!("{key}={profile}")));
                }
            }
        }
        importer.validate_record(record)?;
    }
    if mixed_srgb_in_p3 {
        document_notes.push(
            "DISPLAY_P3 document contains SRGB/LEGACY node colorProfile entries; imported in document color space"
                .into(),
        );
    }

    // Filter out orphaned records whose ancestor was REMOVED or marked internalOnly
    // (or excluded non-scene metadata) while failing closed on parent cycles or
    // trees exceeding the kernel's 64-level nesting limit.
    let mut orphan_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    {
        let mut parent_cache: std::collections::HashMap<String, Option<String>> =
            std::collections::HashMap::with_capacity(records.len());
        for (id, r) in &records {
            let pid = r
                .get("parentIndex")
                .and_then(|pi| pi.get("guid"))
                .map(guid_string)
                .filter(|g| !g.is_empty());
            parent_cache.insert(id.clone(), pid);
        }
        // 0 = unvisited, 1 = on current path, 2 = active scene, 3 = orphaned/excluded
        let mut state: std::collections::HashMap<&str, u8> =
            std::collections::HashMap::with_capacity(records.len());
        for (id, r) in &records {
            if !document::include_in_scene(r, &records) {
                state.insert(id.as_str(), 3);
                continue;
            }
            if str_of(r, "type") == Some("CANVAS") {
                state.insert(id.as_str(), 2);
                continue;
            }
            if state.contains_key(id.as_str()) {
                continue;
            }
            let mut chain: Vec<&str> = Vec::new();
            let mut cur = id.as_str();
            let outcome: u8 = loop {
                if let Some(&st) = state.get(cur) {
                    if st == 1 {
                        return Err(Error::Malformed("FIG parent cycle detected".into()));
                    }
                    break st;
                }
                if chain.len() > 128 {
                    return Err(Error::Malformed(
                        "FIG layer hierarchy exceeds maximum supported depth (64)".into(),
                    ));
                }
                state.insert(cur, 1);
                chain.push(cur);
                let Some(parent_id) = parent_cache.get(cur).and_then(|p| p.as_deref()) else {
                    // Stray top-level root with no parentIndex stays active.
                    break 2;
                };
                let Some(parent_rec) = records.get(parent_id) else {
                    // Parent was REMOVED or absent -> orphan subtree.
                    break 3;
                };
                let ptype = str_of(parent_rec, "type").unwrap_or("");
                if ptype == "CANVAS" {
                    break 2;
                }
                if ptype == "DOCUMENT" {
                    break 2;
                }
                if !document::include_in_scene(parent_rec, &records) {
                    break 3;
                }
                cur = records
                    .get_key_value(parent_id)
                    .map(|(k, _)| k.as_str())
                    .unwrap();
            };
            for node_id in chain {
                state.insert(node_id, outcome);
                if outcome == 3 {
                    orphan_ids.insert(node_id.to_string());
                }
            }
        }
    }
    if !orphan_ids.is_empty() {
        document_notes.push(format!(
            "skipped {} orphaned layer(s) under removed or internal-only parents",
            orphan_ids.len()
        ));
    }

    // Classification pass: unknown node types are collected and rejected by
    // name — never silently coerced (ledger red line). Conditionally mapped
    // types (whiteboard shapes, tables) are validated against their payload
    // here so unsupported variants fail loudly with the offending value.
    let mut unknown: Vec<String> = Vec::new();
    for (id, record) in &records {
        if orphan_ids.contains(id) || !document::include_in_scene(record, &records) {
            continue;
        }
        let Some(fig_type) = str_of(record, "type") else {
            continue;
        };
        if matches!(fig_type, "DOCUMENT" | "CANVAS") {
            continue;
        }
        let mut rejected: Option<String> = None;
        if kind_of(fig_type).is_none() {
            rejected = Some(fig_type.to_string());
        } else if fig_type == "SHAPE_WITH_TEXT"
            && str_of(record, "shapeWithTextType")
                .is_none_or(|s| whiteboard_shape_kind(s).is_none())
        {
            rejected = Some(format!(
                "SHAPE_WITH_TEXT(shapeWithTextType={})",
                str_of(record, "shapeWithTextType").unwrap_or("?")
            ));
        } else if fig_type == "TABLE" {
            let count = |field: &str| -> usize {
                record
                    .get(field)
                    .and_then(|m| m.get("entries"))
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0)
            };
            let (rows, columns) = (count("tableRowHeights"), count("tableColumnWidths"));
            // kernel board table budget: 1..=50 rows × 1..=30 columns,
            // 600 cells max (scene.rs validate) — exceeding it cannot be
            // silently truncated, so it rejects by name.
            if rows == 0 || columns == 0 || rows > 50 || columns > 30 || rows * columns > 600 {
                rejected = Some(format!("TABLE({rows}x{columns} exceeds kernel budget)"));
            }
        }
        if let Some(name) = rejected
            && !unknown.contains(&name)
        {
            unknown.push(name);
        }
    }
    if !unknown.is_empty() {
        unknown.sort();
        return Err(Error::Unsupported(format!(
            "unsupported FIG node types (no silent fallback): {}",
            unknown.join(", ")
        )));
    }

    let mut nodes: BTreeMap<String, Node> = BTreeMap::new();
    let mut children_of: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut canvases: Vec<(String, String)> = Vec::new();
    let mut untranslated_by_id: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut internal_pages = Vec::new();

    for (id, record) in &records {
        if orphan_ids.contains(id) || !document::include_in_scene(record, &records) {
            continue;
        }
        let fig_type = str_of(record, "type").unwrap_or("");
        let parent = record
            .get("parentIndex")
            .and_then(|pi| pi.get("guid"))
            .and_then(|g| records.get(&guid_string(g)));
        let mut untranslated = Vec::new();
        if fig_type == "CANVAS" {
            // canvases become Page entries; unlike the legacy path they are
            // NOT inserted into doc.nodes (kernel validate() requires every
            // node to be reachable from page.children, and the renderer walks
            // pages, so page nodes were dead weight)
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            canvases.push((position, id.clone()));
        } else {
            let mut node = if let Some((layer, regions)) =
                mixed_vector::styled_mixed_vector(&importer, record, &mut untranslated)?
            {
                let children = children_of.entry(layer.id.clone()).or_default();
                for (index, region) in regions.into_iter().enumerate() {
                    children.push((format!("{index:06}"), region.id.clone()));
                    nodes.insert(region.id.clone(), region);
                }
                layer
            } else {
                importer.node(record, &mut untranslated)?
            };
            importer.import_layout(&mut node, record, parent, &mut untranslated)?;
            nodes.insert(id.clone(), node);
            let parent_id = record
                .get("parentIndex")
                .and_then(|pi| pi.get("guid"))
                .map(guid_string)
                .unwrap_or_default();
            let position = record
                .get("parentIndex")
                .and_then(|pi| str_of(pi, "position"))
                .unwrap_or_default()
                .to_string();
            if parent_id.is_empty() {
                canvases.push((position, id.clone()));
            } else {
                children_of
                    .entry(parent_id)
                    .or_default()
                    .push((position, id.clone()));
            }
        }
        if !untranslated.is_empty() {
            untranslated_by_id.insert(id.clone(), untranslated);
        }
    }

    // sort siblings lexicographically by their fractional position string
    // (fig positions are strings; numeric comparison reorders punctuation
    // differently, TS :676-682)
    for kids in children_of.values_mut() {
        kids.sort_by(|a, b| a.0.cmp(&b.0));
    }
    canvases.sort_by(|a, b| a.0.cmp(&b.0));

    for (position, canvas_id) in &canvases {
        let record = records.get(canvas_id);
        let divider = record
            .and_then(|r| bool_of(r, "isPageDivider"))
            .unwrap_or(false);
        let named = record
            .and_then(|r| str_of(r, "name"))
            .filter(|n| !n.is_empty())
            .map(String::from);
        let divider_name = named.as_deref().is_some_and(|name| {
            name.chars().all(|c| {
                matches!(c, '*' | '-' | '–' | '—' | '_' | '=' | '~' | '·' | '•')
                    || c.is_whitespace()
            })
        });
        let canvas_name = if divider && !divider_name {
            "---".to_string()
        } else {
            named.unwrap_or_else(|| format!("Page {}", position))
        };
        let mut kids = attach_children(&mut nodes, &children_of, canvas_id)?;
        if !nodes.contains_key(canvas_id) {
            // a CANVAS record: children hang directly off the page
        } else {
            // a stray non-canvas root: keep the node itself as the page's
            // single child so it stays reachable
            kids = vec![canvas_id.clone()];
        }
        if record
            .and_then(|r| bool_of(r, "internalOnly"))
            .unwrap_or(false)
        {
            internal_pages.push(canvas_id.clone());
        }
        doc.pages.push(Page {
            guides: document::page_guides(record.unwrap_or(&Value::Null), canvas_id)?,
            variable_modes: Default::default(),
            id: canvas_id.clone(),
            name: canvas_name,
            children: kids,
            background: match record {
                Some(record) => page_background(record, display_p3)?,
                None => "#ffffff".into(),
            },
        });
    }
    // Mirror back-to-front painter storage for first-on-top stacks.
    for node in nodes.values_mut() {
        if node.bindings.contains_key("figStackReverseZIndex") {
            node.children.reverse();
        }
    }
    // Synthesize visible, editable `kind: "text"` children inside FigJam
    // CODE_BLOCK, STICKY, and SHAPE_WITH_TEXT containers so the renderer,
    // `code_blocks::resolve`, and `BoardPanel` operate identically to natively
    // authored board objects while retaining container `text` metadata.
    let board_text_parents: Vec<String> = nodes
        .iter()
        .filter(|(_, n)| {
            n.board.as_ref().is_some_and(|b| {
                b.kind == "code-block"
                    || b.kind == "sticky"
                    || b.kind.starts_with("shape-whiteboard-")
            }) && !n
                .children
                .iter()
                .any(|cid| nodes.get(cid).is_some_and(|c| c.kind == "text"))
        })
        .map(|(id, _)| id.clone())
        .collect();
    for parent_id in board_text_parents {
        let Some(parent) = nodes.get(&parent_id).cloned() else {
            continue;
        };
        let board_kind = parent.board.as_ref().map(|b| b.kind.as_str()).unwrap_or("");
        let board_lang = parent.board.as_ref().and_then(|b| b.language.as_deref());
        let base_id = format!("{parent_id}:board-text");
        let mut child_id = base_id.clone();
        let mut nonce = 0usize;
        while nodes.contains_key(&child_id) || doc.pages.iter().any(|p| p.id == child_id) {
            nonce += 1;
            child_id = format!("{base_id}-{nonce}");
        }
        let inset_x = if parent.width > 32. { 16. } else { 0. };
        let inset_y = if parent.height > 32. { 16. } else { 0. };
        let mut text_node = crate::facet::sample_node(&child_id, "text");
        text_node.name = if board_kind == "code-block" {
            "Code".into()
        } else {
            "Text".into()
        };
        text_node.transform = Transform([1., 0., 0., 1., inset_x, inset_y]);
        text_node.width = (parent.width - inset_x * 2.).max(1.);
        text_node.height = (parent.height - inset_y * 2.).max(1.);
        text_node.text = parent.text.clone();
        text_node.font_size = parent.font_size.max(1.);
        let mut style = parent.text_style.as_deref().cloned().unwrap_or_default();
        style.wrap = true;
        if board_kind.starts_with("shape-whiteboard-")
            && records
                .get(&parent_id)
                .and_then(|r| str_of(r, "textAlignHorizontal"))
                .is_none()
        {
            style.align = "center".into();
        }
        text_node.text_style = Some(style.into());
        text_node.text_runs = if board_kind == "code-block" && parent.text_runs.is_empty() {
            board_lang
                .and_then(|lang| crate::code_blocks::highlight(&parent.text, lang).ok())
                .unwrap_or_default()
                .into()
        } else {
            parent.text_runs.clone()
        };
        let dark_bg = parent
            .fills
            .iter()
            .find(|p| p.visible && p.kind == "solid")
            .and_then(|p| crate::color::parse(&p.color, crate::color::ColorSpace::Srgb).ok())
            .is_some_and(|(_, rgb, _)| 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 0.45);
        let authored_text_color = parent.text_runs.iter().find_map(|r| r.color.clone());
        let mut text_fill = blank_paint("solid");
        text_fill.color = authored_text_color.unwrap_or_else(|| {
            if dark_bg || (board_kind == "code-block" && parent.fills.is_empty()) {
                "#e6edf3".into()
            } else {
                "#242424".into()
            }
        });
        text_node.fills = vec![text_fill];
        text_node.strokes.clear();
        text_node.constraints = Some(
            crate::layout::Constraints {
                horizontal: crate::layout::Anchor::Stretch,
                vertical: crate::layout::Anchor::Stretch,
                reference_width: Some(parent.width),
                reference_height: Some(parent.height),
                ..Default::default()
            }
            .into(),
        );
        nodes.insert(child_id.clone(), text_node);
        if let Some(parent_mut) = nodes.get_mut(&parent_id) {
            parent_mut.children.push(child_id);
        }
    }
    // Position and size FigJam TABLE_CELL children using tableRowHeights,
    // tableColumnWidths, and tableMergedCells so table geometry matches Figma.
    let table_ids: Vec<String> = nodes
        .iter()
        .filter(|(_, n)| n.board.as_ref().is_some_and(|b| b.kind == "table"))
        .map(|(id, _)| id.clone())
        .collect();
    for table_id in table_ids {
        let Some(rec) = records.get(&table_id) else {
            continue;
        };
        let read_tracks = |field: &str| -> Vec<(String, f64)> {
            let mut entries: Vec<(String, String, f64)> = rec
                .get(field)
                .and_then(|m| m.get("entries"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|e| {
                    let id = e
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .or_else(|| e.get("id").map(guid_string))
                        .unwrap_or_default();
                    let pos = str_of(e, "position").unwrap_or("").to_string();
                    let size = e
                        .get("size")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite() && *v > 0.)
                        .unwrap_or(40.);
                    Some((pos, id, size))
                })
                .collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            entries
                .into_iter()
                .map(|(_, id, size)| (id, size))
                .collect()
        };
        let rows = read_tracks("tableRowHeights");
        let cols = read_tracks("tableColumnWidths");
        if rows.is_empty() || cols.is_empty() {
            continue;
        }
        let mut row_y = Vec::with_capacity(rows.len());
        let mut y_acc = 0.0;
        for (_, h) in &rows {
            row_y.push(y_acc);
            y_acc += *h;
        }
        let mut col_x = Vec::with_capacity(cols.len());
        let mut x_acc = 0.0;
        for (_, w) in &cols {
            col_x.push(x_acc);
            x_acc += *w;
        }
        let mut merges: Vec<(usize, usize, usize, usize)> = Vec::new();
        if let Some(arr) = rec.get("tableMergedCells").and_then(Value::as_array) {
            for m in arr {
                let r0 = m
                    .get("rowIndex")
                    .or_else(|| m.get("row"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                let c0 = m
                    .get("columnIndex")
                    .or_else(|| m.get("column"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                let rs = m.get("rowSpan").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
                let cs = m
                    .get("columnSpan")
                    .and_then(Value::as_u64)
                    .unwrap_or(1)
                    .max(1) as usize;
                merges.push((r0, c0, rs, cs));
            }
        }
        let kids = nodes
            .get(&table_id)
            .map(|t| t.children.clone())
            .unwrap_or_default();
        for (idx, cid) in kids.iter().enumerate() {
            let cell_rec = records.get(cid);
            let r_idx = cell_rec
                .and_then(|cr| {
                    cr.get("tableRowIndex")
                        .and_then(Value::as_u64)
                        .map(|n| n as usize)
                        .or_else(|| {
                            let rid = cr.get("rowID").or_else(|| cr.get("tableRowID"))?;
                            let key = rid
                                .as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| guid_string(rid));
                            rows.iter().position(|(id, _)| id == &key)
                        })
                })
                .unwrap_or(idx / cols.len());
            let c_idx = cell_rec
                .and_then(|cr| {
                    cr.get("tableColumnIndex")
                        .and_then(Value::as_u64)
                        .map(|n| n as usize)
                        .or_else(|| {
                            let col_id = cr.get("columnID").or_else(|| cr.get("tableColumnID"))?;
                            let key = col_id
                                .as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| guid_string(col_id));
                            cols.iter().position(|(id, _)| id == &key)
                        })
                })
                .unwrap_or(idx % cols.len());
            if r_idx >= rows.len() || c_idx >= cols.len() {
                continue;
            }
            let (row_span, col_span) = merges
                .iter()
                .find(|&&(r0, c0, _, _)| r0 == r_idx && c0 == c_idx)
                .map(|&(_, _, rs, cs)| (rs, cs))
                .unwrap_or((1, 1));
            let cell_x = col_x[c_idx];
            let cell_y = row_y[r_idx];
            let cell_w: f64 = cols[c_idx..(c_idx + col_span).min(cols.len())]
                .iter()
                .map(|(_, w)| *w)
                .sum();
            let cell_h: f64 = rows[r_idx..(r_idx + row_span).min(rows.len())]
                .iter()
                .map(|(_, h)| *h)
                .sum();
            if let Some(cell) = nodes.get_mut(cid) {
                cell.transform = Transform([1., 0., 0., 1., cell_x, cell_y]);
                cell.width = cell_w.max(0.01);
                cell.height = cell_h.max(0.01);
            }
        }
    }
    // Apply Figma Draw TRANSFORM repeat modifiers (mirroring TS import-fig.ts).
    {
        let mut boolean_descendants = std::collections::HashSet::new();
        for node in nodes.values() {
            if node.boolean_operation.is_none() {
                continue;
            }
            let mut stack: Vec<String> = node.children.clone();
            while let Some(cid) = stack.pop() {
                if boolean_descendants.insert(cid.clone())
                    && let Some(child) = nodes.get(&cid)
                {
                    stack.extend(child.children.iter().cloned());
                }
            }
        }
        let repeat_from_modifier =
            |m: &Value, bw: f64, bh: f64, cw: f64, ch: f64| -> Option<crate::repeat::Repeat> {
                if str_of(m, "type") != Some("REPEAT") || bool_of(m, "visible") == Some(false) {
                    return None;
                }
                let count = m
                    .get("count")
                    .and_then(Value::as_u64)
                    .filter(|&c| (2..=256).contains(&c))? as u32;
                let reverse = if str_of(m, "order") == Some("REVERSE") {
                    -1.
                } else {
                    1.
                };
                match str_of(m, "repeatType") {
                    Some("RADIAL") => {
                        let angle = (std::f64::consts::TAU / f64::from(count)) * reverse;
                        let cx = if bw.is_finite() { bw / 2. } else { 0. };
                        let cy = if bh.is_finite() { bh / 2. } else { 0. };
                        if !cx.is_finite() || !cy.is_finite() || cx.abs() > 1e7 || cy.abs() > 1e7 {
                            return None;
                        }
                        Some(crate::repeat::Repeat {
                            count,
                            translation: crate::math::Point::new(0., 0.),
                            pivot: crate::math::Point::new(cx, cy),
                            rotation: angle,
                            scale: crate::math::Point::new(1., 1.),
                        })
                    }
                    Some("LINEAR") => {
                        let offset = m.get("offset");
                        let (raw_x, raw_y) = scalar_repeat_offset(m)
                            .unwrap_or_else(|| (f64_of(offset, "x"), f64_of(offset, "y")));
                        let relative = str_of(m, "unitType") == Some("RELATIVE");
                        let dx = (if relative {
                            raw_x * cw.max(0.01)
                        } else {
                            raw_x
                        }) * reverse;
                        let dy = (if relative {
                            raw_y * ch.max(0.01)
                        } else {
                            raw_y
                        }) * reverse;
                        if !dx.is_finite() || !dy.is_finite() || dx.abs() > 1e7 || dy.abs() > 1e7 {
                            return None;
                        }
                        Some(crate::repeat::Repeat {
                            count,
                            translation: crate::math::Point::new(dx, dy),
                            pivot: crate::math::Point::new(0., 0.),
                            rotation: 0.,
                            scale: crate::math::Point::new(1., 1.),
                        })
                    }
                    _ => None,
                }
            };
        let mut repeat_expanded = 0usize;
        let transform_ids: Vec<String> = records
            .iter()
            .filter(|(_, r)| {
                str_of(r, "type") == Some("TRANSFORM")
                    && r.get("transformModifiers")
                        .and_then(Value::as_array)
                        .is_some_and(|a| !a.is_empty())
            })
            .map(|(id, _)| id.clone())
            .collect();
        for tid in transform_ids {
            let Some(rec) = records.get(&tid) else {
                continue;
            };
            // Keep the original modifier payload on the host group so strict FIG
            // export can emit the host itself as TRANSFORM instead of nesting a
            // synthesized wrapper around its child each round trip.
            if let Some(modifiers) = rec.get("transformModifiers")
                && let Ok(encoded) = serde_json::to_string(modifiers)
                && encoded.len() <= 32 * 1024
                && let Some(layer) = nodes.get_mut(&tid)
            {
                layer
                    .bindings
                    .insert("figTransformModifiers".into(), encoded);
            }
            let Some(layer_snapshot) = nodes.get(&tid).cloned() else {
                continue;
            };
            if layer_snapshot.children.is_empty()
                || layer_snapshot.mask
                || boolean_descendants.contains(&tid)
            {
                continue;
            }
            let visible_mods: Vec<&Value> = rec["transformModifiers"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|m| bool_of(m, "visible") != Some(false))
                .collect();
            if visible_mods.is_empty() {
                continue;
            }
            let first_cid = layer_snapshot.children[0].clone();
            let Some(first_child) = nodes.get(&first_cid).cloned() else {
                continue;
            };
            let mapped: Vec<crate::repeat::Repeat> = visible_mods
                .iter()
                .filter_map(|m| {
                    repeat_from_modifier(
                        m,
                        layer_snapshot.width,
                        layer_snapshot.height,
                        first_child.width,
                        first_child.height,
                    )
                })
                .collect();
            if mapped.len() != visible_mods.len() || mapped.len() > 2 {
                continue;
            }
            let factor: usize = mapped.iter().map(|r| r.count as usize).product();
            if repeat_expanded + factor * layer_snapshot.children.len().max(1) > 8192 {
                continue;
            }
            let [a, b, c, d, tx, ty] = layer_snapshot.transform.0;
            let lift = |spec: &crate::repeat::Repeat| -> Option<crate::repeat::Repeat> {
                let px = a * spec.pivot.x + c * spec.pivot.y + tx;
                let py = b * spec.pivot.x + d * spec.pivot.y + ty;
                let dx = a * spec.translation.x + c * spec.translation.y;
                let dy = b * spec.translation.x + d * spec.translation.y;
                if ![px, py, dx, dy]
                    .iter()
                    .all(|v| v.is_finite() && v.abs() <= 1e7)
                {
                    return None;
                }
                let mut out = spec.clone();
                out.pivot = crate::math::Point::new(px, py);
                out.translation = crate::math::Point::new(dx, dy);
                Some(out)
            };
            let single_child = layer_snapshot.children.len() == 1
                && !first_child.mask
                && first_child.kind != "slice"
                && first_child.repeat.is_none();
            if mapped.len() == 1 {
                if single_child && mapped[0].validate().is_ok() {
                    if let Some(child) = nodes.get_mut(&first_cid) {
                        child.repeat = Some(Box::new(mapped[0].clone()));
                        child
                            .bindings
                            .insert("figSourceTransformRepeat".into(), "true".into());
                    }
                    repeat_expanded += factor;
                } else if let Some(lifted) = lift(&mapped[0])
                    && layer_snapshot.repeat.is_none()
                    && lifted.validate().is_ok()
                {
                    if let Some(layer) = nodes.get_mut(&tid) {
                        layer.repeat = Some(Box::new(lifted));
                        layer
                            .bindings
                            .insert("figSourceTransformRepeat".into(), "true".into());
                    }
                    repeat_expanded += factor * layer_snapshot.children.len();
                }
            } else if mapped.len() == 2
                && single_child
                && layer_snapshot.repeat.is_none()
                && mapped[0].validate().is_ok()
                && let Some(outer) = lift(&mapped[1])
                && outer.validate().is_ok()
            {
                if let Some(child) = nodes.get_mut(&first_cid) {
                    child.repeat = Some(Box::new(mapped[0].clone()));
                    child
                        .bindings
                        .insert("figSourceTransformRepeat".into(), "true".into());
                }
                if let Some(layer) = nodes.get_mut(&tid) {
                    layer.repeat = Some(Box::new(outer));
                    layer
                        .bindings
                        .insert("figSourceTransformRepeat".into(), "true".into());
                }
                repeat_expanded += factor;
            }
        }
    }
    let brush_targets: Vec<&String> = records
        .iter()
        .filter(|(_, record)| record.get("strokeBrushGuid").is_some())
        .map(|(id, _)| id)
        .collect();
    for id in brush_targets {
        let record = &records[id];
        let brush_id = record.get("strokeBrushGuid").map(guid_string);
        let brush_pair = brush_id
            .as_ref()
            .and_then(|bid| Some((nodes.get(bid)?.clone(), records.get(bid)?)));
        let mut handled_parametric = false;
        if let Some((brush_node, brush_record)) = brush_pair
            && let Some(node) = nodes.get_mut(id)
            && let Some(extra_children) =
                importer.try_parametric_brush_stroke(node, record, &brush_node, brush_record)
        {
            for child in extra_children {
                nodes.insert(child.id.clone(), child);
            }
            handled_parametric = true;
        }
        if !handled_parametric {
            let baked = nodes.get_mut(id).and_then(|node| {
                importer.bake_brush_stroke(
                    node,
                    record,
                    untranslated_by_id.entry(id.clone()).or_default(),
                )
            });
            if let Some((fill, outlines)) = baked {
                if let Some(fill) = fill {
                    nodes.insert(fill.id.clone(), fill);
                }
                for (mut outline, as_sibling) in outlines {
                    if as_sibling {
                        let mut attached = false;
                        for page in &mut doc.pages {
                            if let Some(pos) = page.children.iter().position(|cid| cid == id) {
                                page.children.insert(pos + 1, outline.id.clone());
                                attached = true;
                                break;
                            }
                        }
                        if !attached {
                            for parent in nodes.values_mut() {
                                if let Some(pos) = parent.children.iter().position(|cid| cid == id)
                                {
                                    if parent
                                        .layout
                                        .as_ref()
                                        .is_some_and(|l| l.mode != crate::layout::Flow::None)
                                    {
                                        outline.sizing = Some(
                                            crate::layout::Sizing {
                                                absolute: true,
                                                ..Default::default()
                                            }
                                            .into(),
                                        );
                                    }
                                    parent.children.insert(pos + 1, outline.id.clone());
                                    break;
                                }
                            }
                        }
                    }
                    nodes.insert(outline.id.clone(), outline);
                }
            }
        }
    }
    for (id, record) in &records {
        if nodes
            .get(id)
            .is_none_or(|node| node.boolean_operation.is_none())
        {
            continue;
        }
        let Some(mut node) = nodes.remove(id) else {
            continue;
        };
        if let Some(op) = node.boolean_operation
            && node.children.is_empty()
            && (record
                .get("size")
                .is_some_and(|s| s.get("x") == Some(&Value::Null))
                || record
                    .get("transform")
                    .is_some_and(|m| m.get("m00") == Some(&Value::Null)))
        {
            untranslated_by_id
                .entry(id.clone())
                .or_default()
                .push(format!("booleanOperation={op:?}(empty)"));
            node.boolean_operation = None;
        }
        if let Some(op) = node.boolean_operation
            && node.children.len() > 64
        {
            let field = if node
                .bindings
                .get("figBooleanStrokeOperands")
                .map(String::as_str)
                == Some("true")
            {
                "strokeGeometry"
            } else {
                "fillGeometry"
            };
            if let Some(items) = record.get(field).and_then(Value::as_array).filter(|items| {
                !items.is_empty()
                    && items
                        .iter()
                        .all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0)
            }) && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) =
                    crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                for cid in &node.children {
                    if let Some(cnode) = nodes.get_mut(cid) {
                        cnode.visible = false;
                    }
                }
                let baked_id = format!("{id}:baked-boolean");
                let mut baked = crate::facet::sample_node(&baked_id, "vector");
                baked.name = "Baked boolean outline".into();
                baked.width = node.width;
                baked.height = node.height;
                baked.fills = std::mem::take(&mut node.fills);
                baked.strokes = std::mem::take(&mut node.strokes);
                baked.vector_geometry = Some(geometry.into());
                nodes.insert(baked_id.clone(), baked);
                node.children.push(baked_id);
                node.kind = "group".into();
                node.boolean_operation = None;
                untranslated_by_id
                    .entry(id.clone())
                    .or_default()
                    .push(format!("booleanOperation={op:?}(>64 operands baked)"));
            }
        }
        if node.boolean_operation.is_some()
            && (node.strokes.is_empty() || node.strokes.iter().all(|s| !s.paint.visible))
        {
            let field = if node
                .bindings
                .get("figBooleanStrokeOperands")
                .map(String::as_str)
                == Some("true")
            {
                "strokeGeometry"
            } else {
                "fillGeometry"
            };
            if let Some(items) = record.get(field).and_then(Value::as_array).filter(|items| {
                !items.is_empty()
                    && items
                        .iter()
                        .all(|item| item.get("styleID").and_then(Value::as_u64).unwrap_or(0) == 0)
            }) && let Some(children) = node
                .children
                .iter()
                .map(|id| nodes.get(id))
                .collect::<Option<Vec<_>>>()
                && let Ok((fill, rule)) = importer.baked_geometry(items)
                && let Ok(geometry) =
                    crate::vector_geometry::VectorGeometry::from_paths(&fill, &fill, rule)
            {
                node.vector_geometry = Some(geometry.into());
                if let Some(key) = crate::curve_boolean::fig_outline_key(&node, &children) {
                    node.bindings.insert("figBooleanOutlineKey".into(), key);
                } else {
                    node.vector_geometry = None;
                }
            }
        }
        nodes.insert(id.clone(), node);
    }
    // keep dropped-but-reported semantics visible on the node itself
    for (id, notes) in untranslated_by_id {
        if let Some(node) = nodes.get_mut(&id) {
            node.bindings.insert(
                "figUntranslated".into(),
                serde_json::to_string(&notes).unwrap_or_default(),
            );
        }
    }
    // #1343 stores the objectBoundingBox mask at a normalized size with a
    // zero matrix. Rewrite only that shape, and zero-size singular groups,
    // before validation. Positive singular layers stay invalid.
    singular::admit(&mut nodes, &doc.pages, &records);
    doc.nodes = nodes.into();
    if !retained_animations.is_empty() {
        let pages: std::collections::HashSet<String> =
            doc.pages.iter().map(|page| page.id.clone()).collect();
        let filtered: Vec<crate::animation::Clip> = retained_animations
            .into_iter()
            .filter(|clip| {
                pages.contains(&clip.page_id)
                    && clip
                        .tracks
                        .iter()
                        .all(|track| doc.nodes.contains_key(&track.node_id))
                    && clip.motion.as_ref().is_none_or(|motion| {
                        motion
                            .path_trims
                            .iter()
                            .all(|track| doc.nodes.contains_key(&track.node_id))
                            && motion
                                .text_animations
                                .iter()
                                .all(|track| doc.nodes.contains_key(&track.node_id))
                    })
            })
            .collect();
        doc.animations = filtered;
    }
    let prototype = crate::fig_prototype::install_fig_prototype(&mut doc, &records);
    document_notes.extend(prototype.notes);
    let prototype_floor = prototype.schema_floor;
    document::import_styles(&mut doc, &records, &importer, &mut document_notes)?;
    components::import(&mut doc, &records, &importer, &mut document_notes)?;
    document_notes.extend(crate::fig_prototype::install_fig_prototype_overrides(
        &mut doc, &records,
    ));
    normalize_mask_runs(&mut doc)?;
    document::apply_component_sets(&mut doc, &records, &mut document_notes)?;
    import_fig_annotations(&mut doc, &records);
    // honest serialization version: bindings/booleans/text styles need 4,
    // stroke markers 8, slices 10 (scene.rs validate gates)
    let mut version = if display_p3 { 3 } else { 1 };
    if doc.nodes.values().any(|n| {
        n.requires_schema4()
            || n.layout.is_some()
            || n.sizing.is_some()
            || n.constraints.is_some()
            || n.component.is_some()
            || n.instance.is_some()
    }) {
        version = version.max(4);
    }
    if doc.nodes.values().any(|n| {
        n.arc.is_some()
            || n.corner_radius != 0.
            || n.constrain_proportions
            || n.target_aspect_ratio.is_some()
    }) {
        version = version.max(7);
    }
    if crate::stroke::has_markers(&doc) || doc.nodes.values().any(|n| !n.export_settings.is_empty())
    {
        version = version.max(8);
    }
    if doc.nodes.values().any(|n| {
        n.export_settings
            .iter()
            .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
    }) {
        version = version.max(10);
    }
    if doc
        .nodes
        .values()
        .any(|n| !n.layout_grids.is_empty() || n.prototype_overflow.is_some())
    {
        version = version.max(12);
    }
    if doc.nodes.values().any(|n| n.kind == "slice")
        || !doc.reviews.is_empty()
        || doc
            .design_system
            .as_ref()
            .is_some_and(|s| !s.annotation_categories.is_empty())
    {
        version = version.max(10);
    }
    // board content (stickies/code blocks/tables/whiteboard shapes),
    // connectors and text-on-path are schema-10 facets (scene.rs validate gates)
    if doc
        .nodes
        .values()
        .any(|n| n.board.is_some() || n.connector.is_some() || n.text_path.is_some())
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.vector_brush.is_some()
            || n.dynamic_stroke.is_some()
            || n.repeat.is_some()
            || n.component.as_ref().is_some_and(|c| !c.slots.is_empty())
            || n.instance
                .as_ref()
                .is_some_and(|i| !i.slot_contents.is_empty())
            || n.text_style
                .as_ref()
                .is_some_and(|s| s.text_case != crate::font::TextCase::Original)
            || n.text_runs.iter().any(|r| r.text_case.is_some())
    }) {
        version = version.max(15);
    }
    if doc.requires_schema21() {
        version = version.max(21);
    }
    if doc.requires_schema27() {
        version = version.max(27);
    }
    if doc.requires_schema37() || doc.nodes.values().any(|n| n.fixed_to_viewport.is_some()) {
        version = version.max(37);
    }
    if doc.nodes.values().any(|n| n.sticky_scroll.is_some()) {
        version = version.max(39);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.adjust.is_some())
    }) {
        version = version.max(13);
    }
    if doc.nodes.values().any(|n| {
        n.fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .any(|p| p.tile.is_some())
    }) {
        version = version.max(14);
    }
    if doc.nodes.values().any(|n| n.vector_geometry.is_some()) {
        version = version.max(16);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.network.as_ref().is_some_and(|g| g.filled_faces.is_some()))
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.effects
            .iter()
            .any(|e| e.glass.is_some() || e.texture.is_some() || e.noise.is_some())
    }) {
        version = version.max(13);
    }
    let mut paint_slots: document::PaintSlotMap = BTreeMap::new();
    // Source receipts are inert metadata, never executable variable bindings.
    let mut metadata = serde_json::Map::new();
    let mut component_property_bindings = BTreeMap::new();
    let mut source_fonts = BTreeMap::new();
    for node in doc.nodes.values_mut() {
        // Mirror TS import-fig.ts Futureox roundtrip hints so native Rust FIG
        // import preserves Sketch scale-symbol containers and default-font
        // text fallback metrics identically (#3966).
        if importer.futureox_generator
            && let Some(record) = records.get(&node.id)
        {
            if str_of(record, "type") == Some("INSTANCE")
                && bool_of(record, "futureoxScaleSymbol") == Some(true)
                && node.kind == "frame"
                && let Some(component_id) = node.instance.as_ref().map(|i| i.component_id.clone())
            {
                node.bindings.insert("instanceOf".into(), component_id);
                node.kind = "group".into();
            }
            if str_of(record, "type") == Some("TEXT")
                && node.kind == "text"
                && let Some(style) = node.text_style.as_deref_mut()
                && style.font_id == "default"
                && style.line_height_auto
                && let Some(weight) = record
                    .get("futureoxFallbackWeight")
                    .and_then(Value::as_f64)
                    .filter(|w| w.is_finite() && (1.0..=1000.0).contains(w))
                && let Some(line) = str_of(record, "futureoxAutoLineHeight")
                    .filter(|s| s.len() <= 32)
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0 && *v <= 10.0)
                && node.text_runs.iter().all(|run| {
                    run.font_id
                        .as_deref()
                        .is_none_or(|f| f.is_empty() || f == "default")
                        && run
                            .weight
                            .is_none_or(|rw| (rw - style.weight).abs() < f32::EPSILON)
                })
            {
                style.weight = weight as f32;
                style.line_height = line;
                style.line_box_baseline.clear();
                for run in node.text_runs.iter_mut() {
                    run.weight = None;
                }
            }
        }
        let fill_map = node
            .bindings
            .remove("figFillSlotMap")
            .and_then(|raw| serde_json::from_str::<Vec<Option<usize>>>(&raw).ok());
        let stroke_map = node
            .bindings
            .remove("figStrokeSlotMap")
            .and_then(|raw| serde_json::from_str::<Vec<Option<usize>>>(&raw).ok());
        if fill_map.is_some() || stroke_map.is_some() {
            paint_slots.insert(node.id.clone(), (fill_map, stroke_map));
        }
        if node
            .network
            .as_ref()
            .is_some_and(|net| net.curve_modes.is_some())
        {
            version = version.max(28);
        }
        if node
            .fills
            .iter()
            .chain(node.strokes.iter().map(|s| &s.paint))
            .any(|p| p.color_interpolation.is_some())
        {
            version = version.max(38);
        }
        if node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.borders_affect_layout)
        {
            version = version.max(30);
        }
        if node
            .layout
            .as_ref()
            .is_some_and(|layout| layout.stacking_order.is_some())
        {
            version = version.max(31);
        }
        if matches!(
            node.boolean_operation,
            Some(
                crate::boolean::Operation::CompoundNonzero
                    | crate::boolean::Operation::CompoundEvenodd
            )
        ) {
            version = version.max(16);
        }
        if let Some(names) = crate::fig::weight::WeightSlots::retained_source_names(node)
            && (names.style.is_some() || !names.runs.is_empty())
        {
            source_fonts.insert(
                node.id.clone(),
                crate::design_system::FontSource {
                    style: names.style,
                    runs: names.runs,
                    ..Default::default()
                },
            );
        }
        if !node.bindings.is_empty() {
            let mut receipts = std::mem::take(&mut node.bindings);
            // The component importer already checked assignment kind and alias
            // identity. Keep these executable bindings separate from source
            // receipts, then admit them after the local variable catalog exists.
            if node.instance.is_some() {
                let mut live = BTreeMap::new();
                receipts.retain(|path, variable| {
                    if path.starts_with("componentOverrides.") {
                        live.insert(path.clone(), variable.clone());
                        false
                    } else {
                        true
                    }
                });
                if !live.is_empty() {
                    component_property_bindings.insert(node.id.clone(), live);
                }
            }
            if !receipts.is_empty() {
                metadata.insert(
                    node.id.clone(),
                    serde_json::json!({"format":"fig","bindings":receipts}),
                );
            }
        }
    }
    if !metadata.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("nodeMetadata".into(), Value::Object(metadata));
        version = version.max(4);
    }
    if !source_fonts.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .font_sources
            .extend(source_fonts);
        version = version.max(4);
    }
    // Receipts above stay inert. import_variables then adds only bindings
    // whose property and variable kind the design system can execute.
    document::import_variables(&mut doc, &records, &paint_slots, &mut document_notes);
    for (node_id, bindings) in component_property_bindings {
        let Some(node) = doc.nodes.get_mut(&node_id) else {
            continue;
        };
        for (path, variable) in bindings {
            if doc
                .design_system
                .as_ref()
                .and_then(|system| system.variables.get(&variable))
                .is_some_and(|v| crate::design_system::binding_accepts(&path, &v.kind))
            {
                node.bindings.insert(path, variable);
            } else {
                document_notes.push(format!(
                    "FIG component property binding {path} references an unavailable variable"
                ));
            }
        }
    }
    document::write_receipt(&mut doc, &records, tree, &internal_pages, &document_notes);
    let text_layouts: serde_json::Map<_, _> = doc
        .nodes
        .values()
        .filter_map(|node| {
            let sizing = node.sizing.as_ref()?;
            (node.kind == "text"
                && (sizing.width == SizeMode::Hug || sizing.height == SizeMode::Hug))
                .then(|| {
                    (
                        node.id.clone(),
                        serde_json::json!({
                            "format":"fig", "signature":crate::interop::text_layout_signature(node),
                            "width":node.width, "height":node.height, "transform":node.transform
                        }),
                    )
                })
        })
        .collect();
    if !text_layouts.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("textSourceLayouts".into(), Value::Object(text_layouts));
    }
    version = version
        .max(components::schema_floor(&doc))
        .max(prototype_floor);
    document::raise_schema(&doc, &mut version);
    doc.schema_version = version;
    let mut validation = doc.validate().err();
    if validation.is_some() && !doc.animations.is_empty() {
        doc.animations.clear();
        validation = doc.validate().err();
    }
    if let Some(error) = validation {
        return Err(Error::Unsupported(format!("imported document: {error}")));
    }
    Ok(doc)
}

/// Iteratively attach children without recursion so flat documents with 60,000+
/// siblings succeed in O(N) time and O(1) stack frames, while cycles or trees
/// deeper than 64 levels fail closed without overflowing the process stack.
pub(super) fn attach_children(
    nodes: &mut BTreeMap<String, Node>,
    children_of: &BTreeMap<String, Vec<(String, String)>>,
    root: &str,
) -> Result<Vec<String>, Error> {
    const MAX_DEPTH: usize = 64;
    let root_ordered: Vec<String> = children_of
        .get(root)
        .map(|kids| kids.iter().map(|(_, id)| id.clone()).collect())
        .unwrap_or_default();
    if let Some(n) = nodes.get_mut(root) {
        n.children = root_ordered.clone();
    }
    let mut visited = std::collections::HashSet::with_capacity(root_ordered.len() + 1);
    visited.insert(root.to_string());
    let mut stack: Vec<(String, usize)> = Vec::with_capacity(root_ordered.len());
    for id in root_ordered.iter().rev() {
        stack.push((id.clone(), 1));
    }
    while let Some((current, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            return Err(Error::Malformed(
                "FIG layer hierarchy exceeds maximum supported depth (64)".into(),
            ));
        }
        if !visited.insert(current.clone()) {
            return Err(Error::Malformed(
                "FIG layer hierarchy cycle detected".into(),
            ));
        }
        if let Some(kids) = children_of.get(&current) {
            let ordered: Vec<String> = kids.iter().map(|(_, id)| id.clone()).collect();
            if let Some(n) = nodes.get_mut(&current) {
                n.children = ordered.clone();
            }
            for cid in ordered.iter().rev() {
                stack.push((cid.clone(), depth + 1));
            }
        }
    }
    Ok(root_ordered)
}

pub(super) fn fig_boolean_operation(
    change: &Value,
    futureox_generator: bool,
) -> Result<Option<crate::boolean::Operation>, Error> {
    match str_of(change, "booleanOperation") {
        Some("INTERSECT") => Ok(Some(crate::boolean::Operation::Intersect)),
        Some("SUBTRACT") => Ok(Some(crate::boolean::Operation::Subtract)),
        Some("XOR")
            if futureox_generator && bool_of(change, "futureoxCompoundEvenodd") == Some(true) =>
        {
            Ok(Some(crate::boolean::Operation::CompoundEvenodd))
        }
        Some("XOR") => Ok(Some(crate::boolean::Operation::Exclude)),
        None | Some("UNION")
            if futureox_generator && bool_of(change, "futureoxCompoundNonzero") == Some(true) =>
        {
            Ok(Some(crate::boolean::Operation::CompoundNonzero))
        }
        None | Some("UNION") => Ok(Some(crate::boolean::Operation::Union)),
        Some(other) => Err(Error::Unsupported(format!("booleanOperation={other}"))),
    }
}

/// Native `.fig` import into the kernel document model.
pub fn import_fig_native(bytes: &[u8]) -> Result<Document, Error> {
    finish_fig_import(super::parse_fig_archive(bytes)?)
}

/// Native `.fig` import backed by a deduplicated [`crate::paint::BinaryAssetPool`]
/// emitting compact `asset://<sha256>` paint URIs with zero base64 encoding.
pub fn import_fig_native_pooled(
    bytes: &[u8],
) -> Result<(Document, crate::paint::BinaryAssetPool), Error> {
    finish_fig_import_pooled(super::parse_fig_archive(bytes)?)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn import_fig_native_files(files: BTreeMap<String, Vec<u8>>) -> Result<Document, Error> {
    finish_fig_import(super::parse_fig_archive_files(files)?)
}

fn finish_fig_import_pooled(
    (tree, images, kiwi_blobs, name, generator, retention): super::FigArchive,
) -> Result<(Document, crate::paint::BinaryAssetPool), Error> {
    let retained_animations = retention.animations.clone();
    let (mut doc, pool) = document_from_canvas_with_images_pooled(
        &tree,
        images,
        kiwi_blobs,
        generator.as_deref(),
        retained_animations,
        true,
    )?;
    super::retention::apply_fig_retention(&mut doc, retention);
    finalize_fig_schema_version(&mut doc, name);
    crate::paint::binary_asset_pool::validate_pooled_document_assets(&doc, &pool)
        .map_err(Error::Unsupported)?;
    Ok((doc, pool))
}

fn finalize_fig_schema_version(doc: &mut Document, name: Option<String>) {
    let mut version = doc.schema_version;
    if doc.nodes.values().any(|node| node.path_offset != 0.) {
        version = version.max(10);
    }
    if doc.nodes.values().any(|node| {
        node.layout
            .as_ref()
            .is_some_and(|layout| layout.reverse_flow)
    }) {
        version = version.max(22);
    }
    if doc.nodes.values().any(|node| {
        node.sizing
            .as_ref()
            .is_some_and(|sizing| sizing.has_relative_sizing())
    }) {
        version = version.max(29);
    }
    if doc.nodes.values().any(|node| {
        node.layout
            .as_ref()
            .is_some_and(|layout| layout.stacking_order.is_some())
    }) {
        version = version.max(31);
    }
    if doc.nodes.values().any(|node| node.sticky_scroll.is_some()) {
        version = version.max(39);
    }
    if doc.requires_schema43() {
        version = version.max(43);
    }
    doc.schema_version = version;
    if doc.name == "Document"
        && let Some(name) = name
    {
        doc.name = name;
    }
}

fn finish_fig_import(
    (tree, images, kiwi_blobs, name, generator, retention): super::FigArchive,
) -> Result<Document, Error> {
    let retained_animations = retention.animations.clone();
    let mut doc = document_from_canvas_with_images(
        &tree,
        images,
        kiwi_blobs,
        generator.as_deref(),
        retained_animations,
    )?;
    super::retention::apply_fig_retention(&mut doc, retention);
    finalize_fig_schema_version(&mut doc, name);
    doc.validate().map_err(Error::Unsupported)?;
    doc.share_repeated_rasters();
    Ok(doc)
}
