//! Assemble the checked FIG canvas and its retained resources.
use super::{
    Document, Error, FigExporter, FigFiles, HashSet, INTERNAL_CANVAS_NAME, Map, Transform, Value,
    collect_fig_annotation_categories, encode_fig_annotations, encode_snapshot, export_checkpoint,
    fig_hidden_sketch_outline, figma_sort_position, guid_json, has_active_mask_break,
    insert_page_background, is_fig_source_repeat, is_fig_source_text_path,
    is_fig_source_vector_brush, json, matrix_json,
};

pub(super) fn encode_canvas_checked(
    doc: &Document,
    needs_validation: bool,
) -> Result<FigFiles, Error> {
    export_checkpoint()?;
    if needs_validation {
        doc.validate().map_err(Error::Unsupported)?;
    }
    let mut resolved;
    let doc = if doc.has_raster_assets() {
        resolved = doc.clone();
        resolved.materialize_rasters().map_err(Error::Unsupported)?;
        &resolved
    } else {
        doc
    };
    export_checkpoint()?;
    if doc
        .color_management
        .is_some_and(|settings| settings.compositing_space.is_some())
    {
        return Err(Error::Unsupported(
            "FIG export cannot preserve explicit Display P3 compositing space; keep the native .fd file or discard it from the compatibility copy".into(),
        ));
    }
    if doc.nodes.values().any(|n| n.sketch_fade.is_some()) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable Sketch Fade".into(),
        ));
    }
    if has_active_mask_break(doc) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve Sketch Ignore Underlying Mask; wrap masked siblings in a Mask group before exporting".into(),
        ));
    }
    if doc.nodes.values().any(|n| {
        n.mask
            && n.mask_type.as_deref() == Some("shape")
            && !fig_hidden_sketch_outline(n)
            && (!n.visible
                || n.fills.iter().any(|p| p.visible && p.opacity > 0.)
                || n.strokes
                    .iter()
                    .any(|s| s.visible && s.width > 0. && s.paint.visible && s.paint.opacity > 0.)
                || n.effects.iter().any(|e| e.visible))
    }) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve a painted or hidden Sketch outline mask; hide its underpaint or switch to an outline/alpha mask before exporting".into(),
        ));
    }
    if doc
        .design_system
        .as_ref()
        .is_some_and(|system| !system.sketch_datasets.is_empty())
        || doc.nodes.values().any(|node| node.sketch_data.is_some())
    {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable Sketch Data bindings or datasets".into(),
        ));
    }
    if let Some(node) = doc
        .nodes
        .values()
        .find(|n| n.vector_brush.is_some() && !is_fig_source_vector_brush(doc, n))
    {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve editable vector brush on layer `{}`",
            node.id
        )));
    }
    if let Some(node) = doc
        .nodes
        .values()
        .find(|n| n.text_path.is_some() && !is_fig_source_text_path(doc, n))
    {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve path text on layer `{}`",
            node.id
        )));
    }
    if let Some(node) = doc
        .nodes
        .values()
        .find(|n| n.repeat.is_some() && !is_fig_source_repeat(doc, n))
    {
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve repeat group on layer `{}`",
            node.id
        )));
    }
    if doc.nodes.values().any(|n| n.connector.is_some()) {
        return Err(Error::Unsupported(
            "FIG export cannot preserve editable connector".into(),
        ));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.board.is_some()) {
        let kind = node
            .board
            .as_ref()
            .map(|b| b.kind.as_str())
            .unwrap_or("board");
        return Err(Error::Unsupported(format!(
            "FIG export cannot preserve whiteboard {kind} content"
        )));
    }

    let mut exporter = FigExporter::new(doc);
    exporter.retention.sketch_analytic_png = crate::export::retain_sketch_png(doc);
    exporter.retain_node_properties();
    exporter.prepare_styles()?;
    let mut node_changes: Vec<Value> = Vec::new();
    let mut document_node = json!({
        "guid": guid_json((0, 0)),
        "phase": "CREATED",
        "type": "DOCUMENT",
        "visible": true,
        "opacity": 1.0,
        "transform": matrix_json(Transform::default()),
        "strokeWeight": 0.0,
        "strokeAlign": "CENTER",
        "strokeJoin": "BEVEL",
        "documentColorProfile": if doc.color_management.is_some_and(|c| c.document_space == crate::color::ColorSpace::DisplayP3) { "DISPLAY_P3" } else { "SRGB" },
        "name": if doc.name.trim().is_empty() { "Untitled" } else { &doc.name },
    });
    let categories = collect_fig_annotation_categories(doc);
    if !categories.is_empty()
        && let Some(obj) = document_node.as_object_mut()
    {
        obj.insert("annotationCategories".into(), Value::Array(categories));
    }
    node_changes.push(document_node);

    // Both FIG readers keep the mapped page IDs. These canvases can own
    // component masters or other dependencies, so never omit their nodes.
    let internal: HashSet<&str> = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .filter(|r| r["source"] == "figma")
        .and_then(|r| r["internalPages"].as_array())
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut has_internal_page = false;
    let mut root_pos = 0usize;
    let mut page_trees: Vec<((u32, u32), &crate::scene::Page)> =
        Vec::with_capacity(doc.pages.len());
    for page in &doc.pages {
        export_checkpoint()?;
        let canvas_gid = exporter.node_guids[&page.id];
        let mut canvas = Map::new();
        canvas.insert("guid".into(), guid_json(canvas_gid));
        canvas.insert("phase".into(), json!("CREATED"));
        let is_internal = internal.contains(page.id.as_str());
        canvas.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json((0, 0)), "position": figma_sort_position(root_pos) }),
        );
        root_pos += 1;
        canvas.insert("type".into(), json!("CANVAS"));
        canvas.insert("name".into(), json!(page.name));
        // A page with a Figma divider name is a page-list separator. Keep the
        // native flag alongside the name so round-trips do not turn it into a
        // canvas.
        if page.children.is_empty()
            && !page.name.is_empty()
            && page.name.chars().all(|c| {
                matches!(c, '*' | '-' | '–' | '—' | '_' | '=' | '~' | '·' | '•')
                    || c.is_whitespace()
            })
        {
            canvas.insert("isPageDivider".into(), json!(true));
        }
        canvas.insert("opacity".into(), json!(1.0));
        canvas.insert("transform".into(), matrix_json(Transform::default()));
        canvas.insert("strokeWeight".into(), json!(0.0));
        canvas.insert("strokeAlign".into(), json!("CENTER"));
        canvas.insert("strokeJoin".into(), json!("BEVEL"));
        if is_internal {
            canvas.insert("internalOnly".into(), json!(true));
            canvas.insert("visible".into(), json!(false));
            has_internal_page = true;
        } else {
            canvas.insert("visible".into(), json!(true));
            insert_page_background(&mut canvas, doc, &page.background)?;
        }
        if !page.guides.is_empty() {
            let guides: Vec<Value> = page
                .guides
                .iter()
                .map(|g| {
                    let ggid = exporter.alloc_guid(2);
                    json!({
                        "axis": if g.axis == "y" { "Y" } else { "X" },
                        "offset": g.position,
                        "guid": guid_json(ggid),
                    })
                })
                .collect();
            canvas.insert("guides".into(), Value::Array(guides));
        }
        if let Some(device) = crate::fig_prototype::canvas_prototype_device(doc, page) {
            canvas.insert("prototypeDevice".into(), device);
        }
        if let Some(bg) = crate::fig_prototype::canvas_prototype_background_color(doc, page) {
            canvas.insert("prototypeBackgroundColor".into(), bg);
        }
        exporter.encode_variable_modes_map(&page.variable_modes, &mut canvas);
        let page_annotations = exporter.annotations.as_deref().map_or_else(
            || encode_fig_annotations(doc, Some(&page.id), None),
            |index| index.page(&page.id),
        );
        if !page_annotations.is_empty() {
            canvas.insert("annotations".into(), Value::Array(page_annotations));
        }
        node_changes.push(Value::Object(canvas));
        page_trees.push((canvas_gid, page));
    }

    // Variable collections, variables, and shared style masters live directly on
    // Figma's canonical `Internal Only Canvas` (`guid = (0, 2)`, `internalOnly = true`,
    // `position = "~"`) emitted before user page layers so every local GUID is
    // registered before any layer references it.
    let has_source_brushes = doc
        .nodes
        .values()
        .any(|n| is_fig_source_vector_brush(doc, n));
    let wants_internal_assets = has_source_brushes
        || doc
            .design_system
            .as_ref()
            .is_some_and(|system| !system.collections.is_empty() || !system.styles.is_empty());
    let carrier = if wants_internal_assets {
        if let Some(page) = doc
            .pages
            .iter()
            .rev()
            .find(|page| internal.contains(page.id.as_str()))
        {
            Some((exporter.node_guids[&page.id], page.children.len()))
        } else {
            let gid = exporter
                .internal_canvas_guid
                .unwrap_or_else(|| exporter.alloc_guid(0));
            let mut canvas = Map::new();
            canvas.insert("guid".into(), guid_json(gid));
            canvas.insert("phase".into(), json!("CREATED"));
            canvas.insert(
                "parentIndex".into(),
                json!({ "guid": guid_json((0, 0)), "position": "~" }),
            );
            canvas.insert("type".into(), json!("CANVAS"));
            canvas.insert("name".into(), json!(INTERNAL_CANVAS_NAME));
            canvas.insert("internalOnly".into(), json!(true));
            canvas.insert("visible".into(), json!(false));
            canvas.insert("opacity".into(), json!(1.0));
            canvas.insert("transform".into(), matrix_json(Transform::default()));
            canvas.insert("strokeWeight".into(), json!(0.0));
            canvas.insert("strokeAlign".into(), json!("CENTER"));
            canvas.insert("strokeJoin".into(), json!("BEVEL"));
            node_changes.push(Value::Object(canvas));
            has_internal_page = true;
            Some((gid, 0usize))
        }
    } else {
        None
    };
    if let Some((gid, mut next_child)) = carrier {
        exporter.build_variable_changes(&mut node_changes, gid, &mut next_child)?;
        exporter.build_style_changes(&mut node_changes, gid, &mut next_child)?;
        exporter.brush_carrier = Some((gid, next_child));
    }
    let brush_insert_pos = node_changes.len();
    for (canvas_gid, page) in page_trees {
        for (ci, child_id) in page.children.iter().enumerate() {
            exporter.encode_node_tree(child_id, canvas_gid, ci, None, None, &mut node_changes, None)?;
        }
    }
    exporter.retain_document_animations();
    if !exporter.brush_changes.is_empty() {
        node_changes.splice(brush_insert_pos..brush_insert_pos, exporter.brush_changes);
    }

    export_checkpoint()?;
    let canvas_fig = encode_snapshot(node_changes, &exporter.blobs, has_internal_page)?;
    export_checkpoint()?;

    let file_name = if doc.name.trim().is_empty() {
        "Untitled"
    } else {
        doc.name.trim()
    };
    Ok(FigFiles {
        canvas: canvas_fig,
        images: exporter.images,
        name: file_name.to_string(),
        omitted_preset_formats: exporter.omitted_preset_formats,
        fidelity_notes: exporter.fidelity_notes,
        fidelity_affected: exporter.fidelity_affected,
        retained_line_box_baselines: exporter.retained_line_box_baselines,
        retained_font_sources: exporter.retained_font_sources,
        retention: exporter.retention,
    })
}
