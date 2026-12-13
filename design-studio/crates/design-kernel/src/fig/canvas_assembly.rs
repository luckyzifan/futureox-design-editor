use super::*;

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
    pub truncated: bool,
    pub duplicate_names: bool,
}

/// Mode order is the file order. The design system stores at most 32 unique
/// names; later names stay in `mode_names` so a reference can be reported
/// instead of applied.
pub(crate) fn fig_collection_modes(record: &Value) -> FigCollectionModes {
    let mut names = Vec::new();
    let mut mode_names = BTreeMap::new();
    let mut duplicate_names = false;
    if let Some(list) = record.get("variableSetModes").and_then(Value::as_array) {
        for mode in list {
            let name = str_of(mode, "name")
                .filter(|name| !name.is_empty())
                .unwrap_or("Mode")
                .to_string();
            if let Some(mode_id) = mode.get("id") {
                mode_names.insert(reference_guid(mode_id), name.clone());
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
    let truncated = names.len() > 32;
    if truncated {
        names.truncate(32);
    }
    FigCollectionModes {
        names,
        mode_names,
        truncated,
        duplicate_names,
    }
}

pub(super) fn normalize_mask_runs(doc: &mut Document) -> Result<(), Error> {
    let parents: Vec<_> = doc
        .nodes
        .keys()
        .map(|id| (id.clone(), false))
        .chain(doc.pages.iter().map(|page| (page.id.clone(), true)))
        .collect();
    for (id, page) in parents {
        let children = if page {
            doc.pages
                .iter()
                .find(|page| page.id == id)
                .unwrap()
                .children
                .clone()
        } else {
            doc.nodes[&id].children.clone()
        };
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
        let Some(first) = indices.last().map(|index| *index as usize) else {
            continue;
        };
        if !page && indices.len() == 1 && first == 0 {
            continue;
        }
        if !page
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
        let (width, height) = if page {
            (1., 1.)
        } else {
            (doc.nodes[&id].width, doc.nodes[&id].height)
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
        if page {
            doc.pages
                .iter_mut()
                .find(|page| page.id == id)
                .unwrap()
                .children = scoped;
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
                let Some(label) =
                    str_of(item, "label").filter(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 200)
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

    let mut node_to_page: BTreeMap<String, String> = BTreeMap::new();
    for page in &doc.pages {
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(nid) = stack.pop() {
            if node_to_page.insert(nid.to_string(), page.id.clone()).is_none()
                && let Some(node) = doc.nodes.get(nid)
            {
                for child in &node.children {
                    stack.push(child.as_str());
                }
            }
        }
    }
    let page_ids: std::collections::HashSet<&str> =
        doc.pages.iter().map(|p| p.id.as_str()).collect();

    let mut serial = 0usize;
    for (id, record) in records {
        let target: Option<(String, Option<String>)> = if let Some(pid) = node_to_page.get(id) {
            Some((pid.clone(), Some(id.clone())))
        } else if page_ids.contains(id.as_str()) {
            Some((id.clone(), None))
        } else {
            None
        };
        let Some((page_id, node_id)) = target else {
            continue;
        };
        let mut raw_entries: Vec<&Value> = Vec::new();
        if let Some(arr) = record.get("annotations").and_then(Value::as_array) {
            raw_entries.extend(arr.iter());
        }
        if let Some(single) = record.get("annotation")
            && !single.is_null()
        {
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
                category,
                properties,
            });
        }
    }
}

pub fn document_from_canvas(
    tree: &Value,
    images: BTreeMap<String, Vec<u8>>,
    kiwi_blobs: Vec<Vec<u8>>,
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
    };
    for record in records
        .values()
        .filter(|r| !bool_of(r, "internalOnly").unwrap_or(false))
    {
        for key in ["documentColorProfile", "colorProfile"] {
            if let Some(profile) = str_of(record, key) {
                if (display_p3 && profile != "DISPLAY_P3")
                    || (!display_p3 && !matches!(profile, "LEGACY" | "SRGB"))
                {
                    return Err(Error::Unsupported(format!("{key}={profile}")));
                }
            }
        }
        importer.validate_record(record)?;
    }

    // Classification pass: unknown node types are collected and rejected by
    // name — never silently coerced (ledger red line). Conditionally mapped
    // types (whiteboard shapes, tables) are validated against their payload
    // here so unsupported variants fail loudly with the offending value.
    let mut unknown: Vec<String> = Vec::new();
    for record in records.values() {
        if !document::include_in_scene(record, &records) {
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
            && !matches!(
                str_of(record, "shapeWithTextType"),
                Some("SQUARE")
                    | Some("ELLIPSE")
                    | Some("DIAMOND")
                    | Some("TRIANGLE_UP")
                    | Some("TRIANGLE_DOWN")
                    | Some("ROUNDED_RECTANGLE")
            )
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
        if !document::include_in_scene(record, &records) {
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
                importer.styled_mixed_vector(record, &mut untranslated)?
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
        let canvas_name = record
            .and_then(|r| str_of(r, "name"))
            .filter(|n| !n.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Page {}", position));
        let mut kids = attach_children(&mut nodes, &children_of, canvas_id);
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
        let board_kind = parent
            .board
            .as_ref()
            .map(|b| b.kind.as_str())
            .unwrap_or("");
        let board_lang = parent
            .board
            .as_ref()
            .and_then(|b| b.language.as_deref());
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
        let mut style = crate::font::TextStyle::default();
        style.wrap = true;
        if board_kind.starts_with("shape-whiteboard-") {
            style.align = "center".into();
        }
        text_node.text_style = Some(style.into());
        text_node.text_runs = if board_kind == "code-block" {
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
            .is_some_and(|(_, rgb, _)| {
                0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 0.45
            });
        let mut text_fill = blank_paint("solid");
        text_fill.color = if dark_bg || (board_kind == "code-block" && parent.fills.is_empty()) {
            "#e6edf3".into()
        } else {
            "#242424".into()
        };
        text_node.fills = vec![text_fill];
        text_node.strokes.clear();
        text_node.constraints = Some(
            crate::layout::Constraints {
                horizontal: crate::layout::Anchor::Stretch,
                vertical: crate::layout::Anchor::Stretch,
                reference_width: Some(parent.width),
                reference_height: Some(parent.height),
            }
            .into(),
        );
        nodes.insert(child_id.clone(), text_node);
        if let Some(parent_mut) = nodes.get_mut(&parent_id) {
            parent_mut.children.push(child_id);
        }
    }
    let brush_targets: Vec<(String, Value)> = records
        .iter()
        .filter(|(_, record)| record.get("strokeBrushGuid").is_some())
        .map(|(id, record)| (id.clone(), record.clone()))
        .collect();
    for (id, record) in &brush_targets {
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
    let prototype = crate::fig_prototype::install_fig_prototype(&mut doc, &records);
    let mut document_notes = prototype.notes;
    let prototype_floor = prototype.schema_floor;
    document::import_styles(&mut doc, &records, &importer, &mut document_notes)?;
    components::import(&mut doc, &records, &importer, &mut document_notes)?;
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
    if doc
        .nodes
        .values()
        .any(|n| n.arc.is_some() || n.corner_radius != 0.)
    {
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
    // board content (stickies/code blocks/tables/whiteboard shapes) and
    // connectors are schema-10 facets (scene.rs validate gates)
    if doc
        .nodes
        .values()
        .any(|n| n.board.is_some() || n.connector.is_some())
    {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| {
        n.vector_brush.is_some()
            || n.dynamic_stroke.is_some()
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
    if doc.nodes.values().any(|n| {
        n.text_runs
            .iter()
            .any(|r| r.letter_spacing.is_some() || r.line_height.is_some())
    }) {
        version = version.max(21);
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
    // Source receipts are inert metadata, never executable variable bindings.
    let mut metadata = serde_json::Map::new();
    for node in doc.nodes.values_mut() {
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
        if !node.bindings.is_empty() {
            metadata.insert(
                node.id.clone(),
                serde_json::json!({"format":"fig","bindings":std::mem::take(&mut node.bindings)}),
            );
        }
    }
    if !metadata.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("nodeMetadata".into(), Value::Object(metadata));
        version = version.max(4);
    }
    // Receipts above stay inert. import_variables then adds only bindings
    // whose property and variable kind the design system can execute.
    document::import_variables(&mut doc, &records, &mut document_notes);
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
    doc.validate()
        .map_err(|e| Error::Unsupported(format!("imported document: {e}")))?;
    Ok(doc)
}

pub(super) fn attach_children(
    nodes: &mut BTreeMap<String, Node>,
    children_of: &BTreeMap<String, Vec<(String, String)>>,
    root: &str,
) -> Vec<String> {
    let mut ordered: Vec<String> = Vec::new();
    if let Some(kids) = children_of.get(root) {
        ordered = kids.iter().map(|(_, id)| id.clone()).collect();
    }
    for id in &ordered {
        attach_children(nodes, children_of, id);
    }
    if let Some(n) = nodes.get_mut(root) {
        n.children = ordered.clone();
    }
    ordered
}

/// Native `.fig` import into the kernel document model.
pub fn import_fig_native(bytes: &[u8]) -> Result<Document, Error> {
    let (tree, images, kiwi_blobs, name) = parse_fig_archive(bytes)?;
    let mut doc = document_from_canvas(&tree, images, kiwi_blobs)?;
    if doc.name == "Document"
        && let Some(name) = name
    {
        doc.name = name;
    }
    Ok(doc)
}

