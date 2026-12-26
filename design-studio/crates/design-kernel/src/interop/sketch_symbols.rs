use super::*;
const LAYER_LIBRARY_ID: &str = "sketchLayerFromLibraryObjectID";

/// One admission contract for browsers, Electron and native callers. The
/// source archive remains a separate file; this document is the editable
/// compatibility mapping consumed by the shared engine.
#[derive(Serialize)]
pub struct SketchImportReport {
    pub document: Document,
    pub warnings: Vec<String>,
    #[serde(rename = "duplicateIdRepair", skip_serializing_if = "Option::is_none")]
    pub duplicate_id_repair: Option<SketchDuplicateIdRepairSummary>,
}

pub const MAX_IMPORT_WARNINGS: usize = 32;

pub(super) fn clip_id(value: &str) -> String {
    value.chars().take(128).collect()
}

pub(super) fn checked_library_note(document: &Document) -> String {
    let Some(entries) = document
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchCheckedLibraries"))
        .and_then(Value::as_array)
    else {
        return String::new();
    };
    if entries.is_empty() {
        return String::new();
    }
    let listed = entries
        .iter()
        .filter_map(|entry| {
            let id = entry
                .get("documentId")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let name = entry.get("name").and_then(Value::as_str).unwrap_or(id);
            Some(format!("{name}（documentID {id}）"))
        })
        .collect::<Vec<_>>()
        .join("、");
    let unchecked = entries
        .iter()
        .filter_map(|entry| entry.get("unchecked").and_then(Value::as_array))
        .flat_map(|items| items.iter().filter_map(Value::as_str))
        .take(8)
        .collect::<Vec<_>>()
        .join("、");
    if unchecked.is_empty() {
        format!("已核对本地库 {listed}。")
    } else {
        format!(
            "已核对本地库 {listed}。以下库成员超过现有条目上限，未展开，不能据此判定定义缺失：{unchecked}。不会提高预算。"
        )
    }
}

pub(super) fn recorded_libraries(document: &Document) -> String {
    let Some(entries) = document
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("perDocumentLibraries"))
        .and_then(Value::as_array)
    else {
        return String::new();
    };
    let listed = entries
        .iter()
        .filter_map(|entry| {
            let name = entry.get("name").and_then(Value::as_str)?;
            let id = entry
                .get("documentID")
                .and_then(Value::as_str)
                .unwrap_or("");
            Some(if id.is_empty() {
                name.to_owned()
            } else {
                format!("{name}（documentID {id}）")
            })
        })
        .collect::<Vec<_>>();
    if listed.is_empty() {
        String::new()
    } else {
        format!("文档记录的外部库：{}。", listed.join("、"))
    }
}

pub(super) fn resolve_shared_style<'a>(
    document: &'a Document,
    id: &str,
) -> Option<(String, &'a crate::design_system::SharedStyle)> {
    let system = document.design_system.as_ref()?;
    if let Some((key, style)) = system.styles.get_key_value(id) {
        return Some((key.clone(), style));
    }
    if let Some((key, style)) = system
        .styles
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(id))
    {
        return Some((key.clone(), style));
    }
    let alias = system
        .sketch_containers
        .get("sketchStyleAliases")
        .and_then(|aliases| aliases.get(&id.to_ascii_uppercase()))
        .and_then(Value::as_str)?;
    system
        .styles
        .get(alias)
        .map(|style| (alias.to_owned(), style))
}

pub(super) fn shared_style_override(
    document: &Document,
    native_field: &str,
    style_id: &str,
    instance_name: &str,
    instance_id: &str,
    full_path: &str,
) -> Result<(String, Value)> {
    let expected = if native_field == "textStyle" {
        "text"
    } else {
        "paint"
    };
    let Some((id, style)) = resolve_shared_style(document, style_id) else {
        let checked = checked_library_note(document);
        let place = node_location(document, instance_id);
        let repair = if checked.contains("未展开") {
            "修复：先提供一份条目上限内、且包含该共享样式 ID 的库文件。未展开的成员不算已核对，也不会被当成缺失。不会发明样式，也不会丢弃该覆盖。"
        } else if checked.is_empty() {
            "修复：打开前定位并附上包含该共享样式 ID 的本地 .sketch 库。不会发明样式，也不会丢弃该覆盖。真实定义缺失时打开保持阻断，源文件保持不变。"
        } else {
            "其中没有这个共享样式 ID。上游样式定义缺失，打开保持阻断。不会发明样式，也不会丢弃该覆盖。"
        };
        return Err(Error::Unsupported(format!(
            "Sketch shared {native_field} `{id}` is not embedded。这是缺失的外部库样式定义，不是无法映射的字段，也不是损坏的图层路径。实例「{name}」（{instance}）的覆盖 `{path}_{native_field}` 指向该样式，但 layerStyles、layerTextStyles 和 foreignLayerStyles、foreignTextStyles 都没有它。{place}{recorded}{checked}{repair}",
            id = clip_id(style_id),
            name = clip_id(instance_name),
            instance = clip_id(instance_id),
            path = clip_id(full_path),
            place = place,
            recorded = recorded_libraries(document),
            checked = checked,
            repair = repair
        )));
    };
    if style.kind != expected {
        return Err(Error::Unsupported(format!(
            "Sketch shared {native_field} `{id}` 的种类是 {}，不能当作{}使用。这是样式种类不匹配的损坏引用，不会改挂到其他样式上。",
            style.kind,
            if expected == "paint" {
                "图层样式"
            } else {
                "文本样式"
            },
            id = clip_id(style_id)
        )));
    }
    let field = if expected == "text" {
        "textStyle"
    } else {
        "fills"
    };
    Ok(("styleRefs".into(), json!({ field: id })))
}

pub(super) fn layer_style_parts(
    document: &Document,
    style: &Value,
) -> Result<(Value, Value, Value)> {
    let files = BTreeMap::new();
    let bitmaps = SourceBitmapRefs::new();
    let color_space = document
        .color_management
        .as_ref()
        .map(|settings| settings.document_space)
        .unwrap_or(ColorSpace::Srgb);
    let importer = Importer {
        source_bitmaps: &bitmaps,
        image_sources: Default::default(),
        unsupported_image_assets: Default::default(),
        missing_image_assets: Default::default(),
        available_fonts: Default::default(),
        font_postscripts: Default::default(),
        opentype_receipt_bytes: text_features::DOCUMENT_LIMIT,
        color_space,
        files: &files,
        shared_paint_sources: BTreeMap::new(),
        shared_text_fonts: BTreeMap::new(),
        shared_text_styles: BTreeMap::new(),
        futureox_archive: false,
        native_archive: false,
        ghent_symbols: false,
        legacy_transparent_artboards: false,
        nodes: BTreeMap::new(),
        ruler_data: Map::new(),
        identities: SketchIdentities::default(),
        uuids: BTreeMap::new(),
        flows: Vec::new(),
        native_flows: Vec::new(),
        visibility: Vec::new(),
        has_user_prototype: Default::default(),
        flow_homes: Vec::new(),
    };
    let mut lossy = Vec::new();
    for key in ["fills", "borders"] {
        let Some(parts) = style.get(key).and_then(Value::as_array) else {
            continue;
        };
        for part in parts {
            if bool_at(part, "isEnabled")
                && importer
                    .paint_part(part, 1., "normal", [1., 1.], key == "borders")
                    .is_none()
            {
                return Err(Error::Unsupported(format!(
                    "Sketch override `layerStyle` 的启用{key}无法转换成可编辑绘制属性。不会跳过该部分，也不会关闭无损保护；请保留原始 .sketch 文件。"
                )));
            }
        }
    }
    let fills = importer.paints(style, "fills", [1., 1.]);
    let strokes = importer.strokes(style, [1., 1.], &mut lossy);
    let effects = importer.effects(style, true, None, false);
    Ok((
        serde_json::to_value(&fills).map_err(|e| Error::MalformedJson(e.to_string()))?,
        serde_json::to_value(&strokes).map_err(|e| Error::MalformedJson(e.to_string()))?,
        serde_json::to_value(&effects).map_err(|e| Error::MalformedJson(e.to_string()))?,
    ))
}

pub(super) fn is_layer_style_dict(value: &Value) -> bool {
    value.get("_class").and_then(Value::as_str) == Some("style")
        || value.get("fills").and_then(Value::as_array).is_some()
        || value.get("borders").and_then(Value::as_array).is_some()
        || value.get("shadows").and_then(Value::as_array).is_some()
        || value
            .get("colorControls")
            .and_then(Value::as_object)
            .is_some()
}

pub(super) fn push_override(
    overrides: &mut crate::components::Overrides,
    key: String,
    field: String,
    value: Value,
) -> Result<()> {
    let slot = overrides.entry(key).or_default();
    if field == "styleRefs" {
        let incoming = value
            .as_object()
            .cloned()
            .ok_or_else(|| Error::Unsupported("Sketch style override is not an object".into()))?;
        let existing = slot.entry("styleRefs".into()).or_insert_with(|| json!({}));
        let object = existing
            .as_object_mut()
            .ok_or_else(|| Error::Unsupported("Sketch style override is not an object".into()))?;
        for (name, next) in incoming {
            if let Some(previous) = object.get(&name)
                && previous != &next
            {
                return Err(Error::Unsupported(
                    "ambiguous Sketch overrides map to the same property".into(),
                ));
            }
            object.insert(name, next);
        }
        return Ok(());
    }
    if slot.insert(field, value).is_some() {
        return Err(Error::Unsupported(
            "ambiguous Sketch overrides map to the same property".into(),
        ));
    }
    Ok(())
}

pub(super) type NativeSymbolSwaps<'a> = BTreeMap<String, BTreeMap<String, &'a str>>;

/// Index native swaps before decoding their descendant overrides. Archive
/// entry order does not give the evaluation order of nested Symbol choices.
pub(super) fn native_symbol_swaps<'a>(
    document: &Document,
    symbols: &'a BTreeMap<String, String>,
) -> NativeSymbolSwaps<'a> {
    let mut swaps = NativeSymbolSwaps::new();
    for node in document.nodes.values() {
        let Some(instance) = &node.instance else {
            continue;
        };
        for (parent, fields) in &instance.overrides {
            for (field, value) in fields {
                let Some(layer) = field.strip_suffix("_symbolID") else {
                    continue;
                };
                let Some(target) = value
                    .as_str()
                    .and_then(|id| symbols.get(&id.to_ascii_uppercase()))
                else {
                    continue;
                };
                let path = if parent == "self" {
                    layer.to_owned()
                } else {
                    format!("{parent}/{layer}")
                };
                swaps
                    .entry(node.id.clone())
                    .or_default()
                    .insert(path.to_ascii_uppercase(), target);
            }
        }
    }
    swaps
}

// Outer instance overrides take precedence over the nested placement's
// defaults, as they do in components::resolve. Each path is relative to the
// placement that authored it.
pub(super) fn effective_symbol_swap<'a>(
    placements: &[(&'a Node, usize)],
    parts: &[&str],
    index: usize,
    native: Option<&NativeSymbolSwaps<'a>>,
) -> Option<&'a str> {
    for &(placement, start) in placements {
        let path = parts[start..=index].join("/");
        if let Some(target) = native
            .and_then(|owners| owners.get(&placement.id))
            .and_then(|swaps| swaps.get(&path.to_ascii_uppercase()))
        {
            return Some(*target);
        }
        if let Some(target) = placement
            .instance
            .as_ref()
            .and_then(|instance| instance.overrides.get(&path))
            .and_then(|fields| fields.get("swapComponent"))
            .and_then(Value::as_str)
        {
            return Some(target);
        }
    }
    None
}

pub(super) enum OverrideTargetError {
    MissingLayer(String),
    CycleOrLimit(String),
}

impl OverrideTargetError {
    fn into_part(self) -> String {
        match self {
            Self::MissingLayer(part) | Self::CycleOrLimit(part) => part,
        }
    }
}

pub(super) fn valid_sketch_override_syntax(full_path: &str, native_field: &str) -> bool {
    !full_path.is_empty()
        && !native_field.is_empty()
        && !full_path.starts_with('/')
        && !full_path.ends_with('/')
        && full_path
            .split('/')
            .all(|seg| !seg.is_empty() && seg.trim() == seg && !seg.chars().any(char::is_control))
        && !native_field.contains('/')
        && native_field.trim() == native_field
        && !native_field.chars().any(char::is_control)
}

pub(super) fn is_sketch_color_dict(value: &Value) -> bool {
    value.get("_class").and_then(Value::as_str) == Some("color")
        || (value.is_object()
            && value.get("red").and_then(Value::as_f64).is_some()
            && value.get("green").and_then(Value::as_f64).is_some()
            && value.get("blue").and_then(Value::as_f64).is_some())
}

fn apply_sketch_color_override(
    overrides: &mut crate::components::Overrides,
    key: &str,
    target_node: &Node,
    native_field: &str,
    color_val: &Value,
    color_space: ColorSpace,
) -> Result<bool> {
    let Some(slot_spec) = native_field.strip_prefix("color:") else {
        return Ok(false);
    };
    let alpha = color_alpha(color_val);
    let css_color = if alpha != 1. || color_space == ColorSpace::DisplayP3 {
        sketch_css_color(color_val, color_space, 1.)
    } else {
        gradient_stop_color(color_val, color_space)
    };
    let slot = overrides.entry(key.to_owned()).or_default();
    if let Some(idx_str) = slot_spec.strip_prefix("fill-")
        && let Ok(idx) = idx_str.parse::<usize>()
    {
        let mut fills: Vec<Paint> = slot
            .get("fills")
            .and_then(|v| <Vec<Paint> as serde::Deserialize>::deserialize(v).ok())
            .unwrap_or_else(|| target_node.fills.to_vec());
        if let Some(paint) = fills.get_mut(idx)
            && paint.kind == "solid"
        {
            paint.color = css_color;
            paint.opacity = alpha;
            slot.insert(
                "fills".into(),
                serde_json::to_value(&fills).map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
            return Ok(true);
        }
        return Ok(false);
    }
    if let Some(idx_str) = slot_spec.strip_prefix("border-")
        && let Ok(idx) = idx_str.parse::<usize>()
    {
        let mut strokes: Vec<Stroke> = slot
            .get("strokes")
            .and_then(|v| <Vec<Stroke> as serde::Deserialize>::deserialize(v).ok())
            .unwrap_or_else(|| target_node.strokes.to_vec());
        if let Some(stroke) = strokes.get_mut(idx)
            && stroke.paint.kind == "solid"
        {
            stroke.paint.color = css_color;
            stroke.paint.opacity = alpha;
            slot.insert(
                "strokes".into(),
                serde_json::to_value(&strokes).map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
            return Ok(true);
        }
        return Ok(false);
    }
    if let Some(idx_str) = slot_spec
        .strip_prefix("shadow-")
        .or_else(|| slot_spec.strip_prefix("innerShadow-"))
        && let Ok(idx) = idx_str.parse::<usize>()
    {
        let inner = slot_spec.starts_with("innerShadow-");
        let want_kind = if inner { "inner-shadow" } else { "shadow" };
        let mut effects: Vec<Effect> = slot
            .get("effects")
            .and_then(|v| <Vec<Effect> as serde::Deserialize>::deserialize(v).ok())
            .unwrap_or_else(|| target_node.effects.to_vec());
        let matching: Vec<usize> = effects
            .iter()
            .enumerate()
            .filter_map(|(i, e)| (e.kind == want_kind).then_some(i))
            .collect();
        // Outer shadows are stored bottom-to-top in Sketch and reversed on import.
        let target_effect_idx = if inner {
            matching.get(idx).copied()
        } else {
            matching.iter().rev().nth(idx).copied()
        };
        if let Some(ei) = target_effect_idx {
            effects[ei].color = css_color;
            effects[ei].opacity = alpha;
            slot.insert(
                "effects".into(),
                serde_json::to_value(&effects).map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
            return Ok(true);
        }
        return Ok(false);
    }
    if matches!(slot_spec, "text" | "textColor") && target_node.kind == "text" {
        let mut fills: Vec<Paint> = slot
            .get("fills")
            .and_then(|v| <Vec<Paint> as serde::Deserialize>::deserialize(v).ok())
            .unwrap_or_else(|| target_node.fills.to_vec());
        if let Some(paint) = fills.iter_mut().find(|p| p.kind == "solid") {
            paint.color = css_color.clone();
            paint.opacity = alpha;
        } else {
            let mut paint = blank_paint("solid");
            paint.color = css_color.clone();
            paint.opacity = alpha;
            fills.push(paint);
        }
        slot.insert(
            "fills".into(),
            serde_json::to_value(&fills).map_err(|e| Error::MalformedJson(e.to_string()))?,
        );
        if !target_node.text_runs.is_empty() || slot.contains_key("textRuns") {
            let mut runs: Vec<crate::font::TextRun> = slot
                .get("textRuns")
                .and_then(|v| {
                    <Vec<crate::font::TextRun> as serde::Deserialize>::deserialize(v).ok()
                })
                .unwrap_or_else(|| target_node.text_runs.to_vec());
            let run_color = gradient_stop_color(color_val, color_space);
            for run in &mut runs {
                run.color = Some(run_color.clone());
            }
            slot.insert(
                "textRuns".into(),
                serde_json::to_value(&runs).map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
        }
        return Ok(true);
    }
    Ok(false)
}

/// Sketch `flowDestination` symbol overrides retarget a hotspot/layer flow on
/// an instance. Map them to the shared document-owned `prototypeInteractions`
/// override so editing, playback and Sketch export all use one representation.
fn flow_destination_override(
    document: &Document,
    value: &Value,
    target_node_id: &str,
) -> Option<Value> {
    if value.is_null() {
        return Some(json!([]));
    }
    let destination = value.as_str()?;
    if destination.is_empty() || destination.eq_ignore_ascii_case("none") {
        return Some(json!([]));
    }
    let mut event = if destination.eq_ignore_ascii_case("back") {
        json!({ "trigger": "click", "actions": [{ "kind": "back" }] })
    } else if destination.eq_ignore_ascii_case("automatic") {
        json!({
            "trigger": "click",
            "actions": [{
                "kind": "navigate",
                "target": target_node_id,
                "value": "sketch-auto-link-right",
                "transitionStyle": "none"
            }]
        })
    } else {
        let target = document.nodes.iter().find_map(|(id, node)| {
            (id.eq_ignore_ascii_case(destination)
                || sketch_id(id).eq_ignore_ascii_case(destination)
                || sketch_binding(document, node, crate::sketch_keys::INSTALLED_WIRE_ID)
                    .is_some_and(|wire| {
                        wire.eq_ignore_ascii_case(destination)
                            || sketch_id(wire).eq_ignore_ascii_case(destination)
                    }))
            .then_some(id)
        })?;
        let overlay = document
            .nodes
            .get(target)
            .is_some_and(|node| node.bindings.contains_key(crate::sketch_keys::OVERLAY));
        json!({
            "trigger": "click",
            "actions": [{
                "kind": if overlay { "overlay" } else { "navigate" },
                "target": target,
                "transitionStyle": "none"
            }]
        })
    };
    // A native flowDestination override changes the target only. Inherit the
    // modeled source's one native trigger and transition, without copying
    // unrelated actions, conditions, or destination-specific payloads.
    let modeled = document.nodes.get(target_node_id).is_some_and(|node|
        node.bindings.contains_key(crate::sketch_keys::FLOW_MODELED));
    if modeled
        && let Some(events) = document.prototype.as_ref()
            .and_then(|prototype| prototype.interactions.get(target_node_id))
        && let [source] = events.as_slice()
        && let [source_action] = source.actions.as_slice()
        && matches!(source.trigger.as_str(), "click" | "hover" | "mouse-down")
        && matches!(source_action.kind.as_str(), "navigate" | "overlay" | "back")
        && let Ok(source_action) = serde_json::to_value(source_action)
    {
        event["trigger"] = json!(source.trigger);
        let action = event["actions"][0].as_object_mut()?;
        for key in [
            "transitionStyle", "durationMs", "easingCurve",
            "transitionPreserveScroll", "transitionShouldSmartAnimate",
        ] {
            if let Some(value) = source_action.get(key) {
                action.insert(key.into(), value.clone());
            } else {
                action.remove(key);
            }
        }
    }
    Some(json!([event]))
}

/// Map Sketch's `tintColor` override to editable paint data. Symbol/frame
/// tints use the explicit container-tint paint id; other layers recolor their
/// painted fill (or text color for text layers) without inventing a new model.
fn apply_sketch_tint_color_override(
    overrides: &mut crate::components::Overrides,
    key: &str,
    target_node: &Node,
    color_val: &Value,
    color_space: ColorSpace,
) -> Result<bool> {
    if target_node.kind == "text" && target_node.instance.is_none() {
        return apply_sketch_color_override(
            overrides,
            key,
            target_node,
            "color:text",
            color_val,
            color_space,
        );
    }
    let alpha = color_alpha(color_val);
    let css_color = if alpha != 1. || color_space == ColorSpace::DisplayP3 {
        sketch_css_color(color_val, color_space, 1.)
    } else {
        gradient_stop_color(color_val, color_space)
    };
    let slot = overrides.entry(key.to_owned()).or_default();
    let mut fills: Vec<Paint> = slot
        .get("fills")
        .and_then(|v| <Vec<Paint> as serde::Deserialize>::deserialize(v).ok())
        .unwrap_or_else(|| target_node.fills.to_vec());
    let container_tint = target_node.instance.is_some()
        || target_node.kind == "frame"
        || (target_node.kind == "group"
            && !target_node.bindings.contains_key("sketchSourceShapeGroup"));
    if container_tint {
        if let Some(paint) = fills
            .iter_mut()
            .find(|paint| paint.id == crate::interop::SKETCH_INSTANCE_TINT)
        {
            paint.kind = "solid".into();
            paint.color = css_color;
            paint.opacity = alpha;
            paint.visible = true;
        } else {
            let mut paint = blank_paint("solid");
            paint.id = crate::interop::SKETCH_INSTANCE_TINT.into();
            paint.color = css_color;
            paint.opacity = alpha;
            fills.push(paint);
        }
    } else if let Some(paint) = fills.iter_mut().find(|paint| paint.kind == "solid") {
        paint.color = css_color;
        paint.opacity = alpha;
        paint.visible = true;
    } else {
        let mut paint = blank_paint("solid");
        paint.color = css_color;
        paint.opacity = alpha;
        fills.push(paint);
    }
    slot.insert(
        "fills".into(),
        serde_json::to_value(&fills).map_err(|e| Error::MalformedJson(e.to_string()))?,
    );
    Ok(true)
}

/// Sketch's `fillColor` override is a Group/Symbol tint color: internally Sketch
/// stores tints as the solid fill on a Group or Symbol Instance. Map it to an
/// editable `fills` override so rendering, editing, undo and export all use the
/// same paint model as `color:fill-N` fills.
fn apply_sketch_fill_color_override(
    overrides: &mut crate::components::Overrides,
    key: &str,
    target_node: &Node,
    color_val: &Value,
    color_space: ColorSpace,
) -> Result<bool> {
    let tint_host = target_node.instance.is_some()
        || (target_node.kind == "group"
            && !target_node.bindings.contains_key("sketchSourceShapeGroup"));
    if !tint_host {
        return Ok(false);
    }
    let alpha = color_alpha(color_val);
    let css_color = if alpha != 1. || color_space == ColorSpace::DisplayP3 {
        sketch_css_color(color_val, color_space, 1.)
    } else {
        gradient_stop_color(color_val, color_space)
    };
    let slot = overrides.entry(key.to_owned()).or_default();
    let mut fills: Vec<Paint> = slot
        .get("fills")
        .and_then(|v| <Vec<Paint> as serde::Deserialize>::deserialize(v).ok())
        .unwrap_or_else(|| target_node.fills.to_vec());
    if let Some(paint) = fills.iter_mut().find(|paint| paint.kind == "solid") {
        paint.color = css_color;
        paint.opacity = alpha;
    } else if fills.is_empty() {
        let mut paint = blank_paint("solid");
        if target_node.instance.is_some() {
            paint.id = crate::interop::SKETCH_INSTANCE_TINT.into();
        }
        paint.color = css_color;
        paint.opacity = alpha;
        fills.push(paint);
    } else {
        return Ok(false);
    }
    slot.insert(
        "fills".into(),
        serde_json::to_value(&fills).map_err(|e| Error::MalformedJson(e.to_string()))?,
    );
    Ok(true)
}

pub(super) fn valid_stale_sketch_override_payload(native_field: &str, value: &Value) -> bool {
    match native_field {
        "stringValue" | "symbolID" | "textStyle" | "flowDestination" => value.is_string(),
        "isVisible" => value.is_boolean() || matches!(value.as_u64(), Some(0 | 1)),
        "canOverride" => value.is_boolean(),
        "layerStyle" => value.is_string() || is_layer_style_dict(value),
        "fillColor" => is_sketch_color_dict(value),
        "image" => {
            value.is_null()
                || value
                    .as_str()
                    .is_some_and(|s| s.is_empty() || s.starts_with("data:image/"))
                || value.get("_class").and_then(Value::as_str) == Some("MSJSONFileReference")
                || value.get("_ref").and_then(Value::as_str).is_some()
        }
        field if field == "tintColor" || field.starts_with("color:") => is_sketch_color_dict(value),
        _ => false,
    }
}

pub(super) fn clip_override_name(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(256)
        .collect()
}

pub(super) struct StaleOverrideNotice {
    instance_id: String,
    instance_name: String,
    override_name: String,
    missing_id: String,
}

pub(super) const MAX_DETAILED_STALE_OVERRIDE_WARNINGS: usize = 8;

pub(super) fn format_stale_override_warnings(notices: &[StaleOverrideNotice]) -> Vec<String> {
    if notices.is_empty() {
        return Vec::new();
    }
    let mut warnings = Vec::new();
    for notice in notices.iter().take(MAX_DETAILED_STALE_OVERRIDE_WARNINGS) {
        let label = if notice.instance_name.trim().is_empty() {
            clip_id(&notice.instance_id)
        } else {
            clip_id(&notice.instance_name)
        };
        warnings.push(format!(
            "Sketch stale override ignored (retained for export): instance \"{label}\" ({id}) -> `{ov}` (target layer `{missing}` not in symbol tree).",
            id = clip_id(&notice.instance_id),
            ov = clip_override_name(&notice.override_name),
            missing = clip_id(&notice.missing_id),
        ));
    }
    if notices.len() > MAX_DETAILED_STALE_OVERRIDE_WARNINGS {
        let rest = &notices[MAX_DETAILED_STALE_OVERRIDE_WARNINGS..];
        let rest_instances = rest
            .iter()
            .map(|n| n.instance_id.as_str())
            .collect::<std::collections::BTreeSet<_>>()
            .len();
        warnings.push(format!(
            "Sketch stale overrides: {} additional historical override records across {} instances did not take effect and remain preserved on their parent instances.",
            rest.len(),
            rest_instances,
        ));
    }
    warnings
}

enum MasterSwapSummary<'a> {
    /// Clean subtree (acyclic and <= 20000 nodes): nested instance `(key, default_component_id)`
    /// edges in the exact LIFO DFS visitation order of `walk_master`.
    Clean(Vec<(&'a str, &'a str)>),
    /// Subtree hit a cycle or > 20000 nodes; fall back to uncached walk for exact error priority.
    Unclean,
}

fn summarize_master_swaps<'a>(document: &'a Document, master_id: &'a str) -> MasterSwapSummary<'a> {
    let mut edges = Vec::new();
    let mut pending: Vec<&'a str> = vec![master_id];
    let mut visited: std::collections::HashSet<&'a str> = std::collections::HashSet::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) || visited.len() > 20000 {
            return MasterSwapSummary::Unclean;
        }
        let Some(node) = document.nodes.get(id) else {
            continue;
        };
        if id != master_id
            && let Some(inst) = &node.instance
        {
            let key = node.component_key.as_deref().unwrap_or(&node.id);
            edges.push((key, inst.component_id.as_str()));
        } else {
            pending.extend(node.children.iter().map(String::as_str));
        }
    }
    MasterSwapSummary::Clean(edges)
}

pub(super) fn validate_no_symbol_swap_cycles(document: &Document) -> Result<()> {
    let mut enclosing_master = std::collections::HashMap::<&str, &str>::new();
    for master in document.nodes.values().filter(|n| n.component.is_some()) {
        let mut stack: Vec<&str> = master.children.iter().map(String::as_str).collect();
        let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
        while let Some(id) = stack.pop() {
            if !seen.insert(id) || seen.len() > 20000 {
                break;
            }
            enclosing_master.insert(id, master.id.as_str());
            if let Some(node) = document.nodes.get(id)
                && node.instance.is_none()
            {
                stack.extend(node.children.iter().map(String::as_str));
            }
        }
    }
    fn walk_master_uncached<'a>(
        document: &'a Document,
        owner: &Node,
        overrides: &'a crate::components::Overrides,
        has_swap_or_hide: bool,
        master_id: &'a str,
        prefix: &str,
        active: &mut std::collections::HashSet<&'a str>,
        depth: usize,
        summaries: &mut std::collections::HashMap<&'a str, MasterSwapSummary<'a>>,
    ) -> Result<()> {
        let mut pending: Vec<&'a str> = vec![master_id];
        let mut visited: std::collections::HashSet<&'a str> = std::collections::HashSet::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) || visited.len() > 20000 {
                active.remove(master_id);
                return Err(Error::Unsupported(format!(
                    "Sketch override target on instance `{}` ({}) could not be resolved: cyclic symbol subtree `{}`。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。",
                    clip_id(&owner.name),
                    clip_id(&owner.id),
                    clip_id(id),
                )));
            }
            let Some(node) = document.nodes.get(id) else {
                continue;
            };
            if id != master_id
                && let Some(inst) = &node.instance
            {
                let key = node.component_key.as_deref().unwrap_or(&node.id);
                let (effective, next_prefix) = if has_swap_or_hide {
                    let qual = if prefix.is_empty() {
                        key.to_owned()
                    } else {
                        format!("{prefix}/{key}")
                    };
                    let fields = overrides.get(&qual);
                    if fields
                        .and_then(|f| f.get("visible"))
                        .and_then(Value::as_bool)
                        == Some(false)
                    {
                        continue;
                    }
                    let eff = fields
                        .and_then(|f| f.get("swapComponent"))
                        .and_then(Value::as_str)
                        .unwrap_or(&inst.component_id);
                    (eff, Some(qual))
                } else {
                    (inst.component_id.as_str(), None)
                };
                walk_master(
                    document,
                    owner,
                    overrides,
                    has_swap_or_hide,
                    effective,
                    next_prefix.as_deref().unwrap_or(""),
                    active,
                    depth + 1,
                    summaries,
                )?;
            } else {
                pending.extend(node.children.iter().map(String::as_str));
            }
        }
        Ok(())
    }
    fn walk_master<'a>(
        document: &'a Document,
        owner: &Node,
        overrides: &'a crate::components::Overrides,
        has_swap_or_hide: bool,
        master_id: &'a str,
        prefix: &str,
        active: &mut std::collections::HashSet<&'a str>,
        depth: usize,
        summaries: &mut std::collections::HashMap<&'a str, MasterSwapSummary<'a>>,
    ) -> Result<()> {
        if depth > 64 || !active.insert(master_id) {
            return Err(Error::Unsupported(format!(
                "Sketch override target on instance `{}` ({}) could not be resolved: cyclic nested symbol replacement `{}`。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。不会发明图层。",
                clip_id(&owner.name),
                clip_id(&owner.id),
                clip_id(master_id),
            )));
        }
        if !summaries.contains_key(master_id) {
            let summary = summarize_master_swaps(document, master_id);
            summaries.insert(master_id, summary);
        }
        match summaries.get(master_id).unwrap() {
            MasterSwapSummary::Clean(edges) => {
                if !edges.is_empty() {
                    // Clone the small edge slice (typically 0..5 nested instances) so `summaries`
                    // can be borrowed mutably during recursion.
                    let edges = edges.clone();
                    for (key, default_component_id) in edges {
                        let (effective, next_prefix) = if has_swap_or_hide {
                            let qual = if prefix.is_empty() {
                                key.to_owned()
                            } else {
                                format!("{prefix}/{key}")
                            };
                            let fields = overrides.get(&qual);
                            if fields
                                .and_then(|f| f.get("visible"))
                                .and_then(Value::as_bool)
                                == Some(false)
                            {
                                continue;
                            }
                            let eff = fields
                                .and_then(|f| f.get("swapComponent"))
                                .and_then(Value::as_str)
                                .unwrap_or(default_component_id);
                            (eff, Some(qual))
                        } else {
                            (default_component_id, None)
                        };
                        walk_master(
                            document,
                            owner,
                            overrides,
                            has_swap_or_hide,
                            effective,
                            next_prefix.as_deref().unwrap_or(""),
                            active,
                            depth + 1,
                            summaries,
                        )?;
                    }
                }
            }
            MasterSwapSummary::Unclean => {
                walk_master_uncached(
                    document,
                    owner,
                    overrides,
                    has_swap_or_hide,
                    master_id,
                    prefix,
                    active,
                    depth,
                    summaries,
                )?;
            }
        }
        active.remove(master_id);
        Ok(())
    }
    let mut summaries: std::collections::HashMap<&str, MasterSwapSummary<'_>> =
        std::collections::HashMap::new();
    let mut verified_clean_roots: std::collections::HashSet<&str> =
        std::collections::HashSet::new();
    for node in document.nodes.values() {
        let Some(inst) = &node.instance else { continue };
        let has_swap_or_hide = inst.overrides.values().any(|fields| {
            fields.contains_key("swapComponent")
                || fields.get("visible").and_then(Value::as_bool) == Some(false)
        });
        let enclosing = enclosing_master.get(node.id.as_str()).copied();
        if !has_swap_or_hide
            && enclosing.is_none()
            && verified_clean_roots.contains(inst.component_id.as_str())
        {
            continue;
        }
        let mut active = std::collections::HashSet::new();
        if let Some(enclosing) = enclosing {
            active.insert(enclosing);
        }
        walk_master(
            document,
            node,
            &inst.overrides,
            has_swap_or_hide,
            inst.component_id.as_str(),
            "",
            &mut active,
            0,
            &mut summaries,
        )?;
        if !has_swap_or_hide && enclosing.is_none() {
            verified_clean_roots.insert(inst.component_id.as_str());
        }
    }
    Ok(())
}

enum ScopeLookupEntry<'a> {
    /// Complete acyclic scope traversal (<= 20000 nodes, all children present).
    /// Maps UPPERCASE node id / library wire id / sketch_id(wire) to the first
    /// node encountered in exact LIFO DFS order.
    Clean(std::collections::HashMap<String, &'a Node>),
    /// Scope encountered a cycle, > 20000 nodes, or missing child; fall back to
    /// uncached DFS so early-match and error priority remain exact.
    Unclean,
}

#[derive(Default)]
pub(super) struct OverrideScopeIndex<'a> {
    scopes: std::collections::HashMap<String, ScopeLookupEntry<'a>>,
}

impl<'a> OverrideScopeIndex<'a> {
    fn lookup(
        &mut self,
        document: &'a Document,
        scope: &str,
        part: &str,
    ) -> std::result::Result<&'a Node, OverrideTargetError> {
        if !self.scopes.contains_key(scope) {
            let entry = Self::build_scope(document, scope);
            self.scopes.insert(scope.to_owned(), entry);
        }
        match self.scopes.get(scope).unwrap() {
            ScopeLookupEntry::Clean(map) => {
                let hit = if part.bytes().all(|b| !b.is_ascii_lowercase()) {
                    map.get(part).copied()
                } else {
                    map.get(part.to_ascii_uppercase().as_str()).copied()
                };
                hit.ok_or_else(|| OverrideTargetError::MissingLayer(part.to_owned()))
            }
            ScopeLookupEntry::Unclean => lookup_scope_uncached(document, scope, part),
        }
    }

    fn build_scope(document: &'a Document, scope: &str) -> ScopeLookupEntry<'a> {
        let mut pending: Vec<&'a str> = Vec::new();
        let Some((root_key, _)) = document.nodes.get_key_value(scope) else {
            return ScopeLookupEntry::Unclean;
        };
        pending.push(root_key.as_str());
        let mut visited: std::collections::HashSet<&'a str> = std::collections::HashSet::new();
        let mut map: std::collections::HashMap<String, &'a Node> = std::collections::HashMap::new();
        while let Some(id) = pending.pop() {
            if !visited.insert(id) || visited.len() > 20000 {
                return ScopeLookupEntry::Unclean;
            }
            let Some(node) = document.nodes.get(id) else {
                return ScopeLookupEntry::Unclean;
            };
            map.entry(id.to_ascii_uppercase()).or_insert(node);
            if let Some(wire) = sketch_binding(document, node, LAYER_LIBRARY_ID) {
                map.entry(wire.to_ascii_uppercase()).or_insert(node);
                map.entry(sketch_id(wire).to_ascii_uppercase())
                    .or_insert(node);
            }
            if id == scope || node.instance.is_none() {
                pending.extend(node.children.iter().map(String::as_str));
            }
        }
        ScopeLookupEntry::Clean(map)
    }
}

fn lookup_scope_uncached<'a>(
    document: &'a Document,
    scope: &str,
    part: &str,
) -> std::result::Result<&'a Node, OverrideTargetError> {
    let mut pending: Vec<&str> = vec![scope];
    let mut visited: std::collections::HashSet<&str> = std::collections::HashSet::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) || visited.len() > 20000 {
            return Err(OverrideTargetError::CycleOrLimit(part.to_owned()));
        }
        let Some(node) = document.nodes.get(id) else {
            return Err(OverrideTargetError::MissingLayer(part.to_owned()));
        };
        if id.eq_ignore_ascii_case(part)
            || sketch_binding(document, node, LAYER_LIBRARY_ID).is_some_and(|wire| {
                wire.eq_ignore_ascii_case(part) || sketch_id(wire).eq_ignore_ascii_case(part)
            })
        {
            return Ok(node);
        }
        if id == scope || node.instance.is_none() {
            pending.extend(node.children.iter().map(String::as_str));
        }
    }
    Err(OverrideTargetError::MissingLayer(part.to_owned()))
}

pub(super) fn native_override_target<'a>(
    document: &'a Document,
    root: &str,
    path: &str,
    owner: Option<&'a Node>,
    swaps: Option<&NativeSymbolSwaps<'a>>,
) -> std::result::Result<(String, &'a Node), OverrideTargetError> {
    native_override_target_indexed(document, root, path, owner, swaps, None)
}

pub(super) fn native_override_target_indexed<'a>(
    document: &'a Document,
    root: &str,
    path: &str,
    owner: Option<&'a Node>,
    swaps: Option<&NativeSymbolSwaps<'a>>,
    mut scope_index: Option<&mut OverrideScopeIndex<'a>>,
) -> std::result::Result<(String, &'a Node), OverrideTargetError> {
    let mut placements: Vec<_> = owner.into_iter().map(|node| (node, 0)).collect();
    let mut scope = root.to_owned();
    let mut keys = Vec::new();
    let parts: Vec<_> = path.split('/').filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        return Err(OverrideTargetError::MissingLayer(path.to_owned()));
    }
    let mut target_node: Option<&'a Node> = None;
    for (index, part) in parts.iter().enumerate() {
        let node = if let Some(index_cache) = scope_index.as_deref_mut() {
            index_cache.lookup(document, &scope, part)?
        } else {
            lookup_scope_uncached(document, &scope, part)?
        };
        if index + 1 == parts.len() {
            keys.push(if node.id == root {
                "$root".to_owned()
            } else {
                node.component_key.as_ref().unwrap_or(&node.id).clone()
            });
            target_node = Some(node);
        } else if let Some(instance) = &node.instance {
            keys.push(node.component_key.as_ref().unwrap_or(&node.id).clone());
            scope = effective_symbol_swap(&placements, &parts, index, swaps)
                .unwrap_or(&instance.component_id)
                .to_owned();
            placements.push((node, index + 1));
        } else {
            scope = node.id.clone();
        }
    }
    let target = target_node.ok_or_else(|| OverrideTargetError::MissingLayer(path.to_owned()))?;
    Ok((keys.join("/"), target))
}

pub(super) fn native_override_path(
    document: &Document,
    root: &str,
    path: &str,
) -> std::result::Result<String, String> {
    native_override_target(document, root, path, None, None)
        .map(|(key, _)| key)
        .map_err(OverrideTargetError::into_part)
}

pub(super) fn unresolved_override_message(
    document: &Document,
    full_path: &str,
    missing: &str,
    instance_name: &str,
    instance_id: &str,
    master_id: &str,
) -> String {
    let master = document.nodes.get(master_id);
    let master_name = master.map(|node| node.name.as_str()).unwrap_or("");
    let master_symbol = master
        .and_then(|node| node.bindings.get("symbolID"))
        .map(String::as_str)
        .unwrap_or("");
    let elsewhere = document
        .nodes
        .keys()
        .any(|id| id.eq_ignore_ascii_case(missing));
    let location = if elsewhere {
        "该 ID 存在于文档的其他图层，但不属于这个符号的可覆盖子树，因此不能改挂到别的组件上。"
    } else {
        "文档其他位置也没有这个图层。"
    };
    format!(
        "Sketch override target `{path}` could not be resolved。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。实例「{name}」（{instance}）的主组件「{master}」（symbolID {symbol}）里没有图层 {missing}。{located}{location}不会跳过该覆盖，也不会发明图层。修复：需要源文件里的该主组件真正包含这个图层；更换无关库不能生成它。",
        path = clip_id(full_path),
        name = clip_id(instance_name),
        instance = clip_id(instance_id),
        master = clip_id(master_name),
        symbol = clip_id(master_symbol),
        missing = clip_id(missing),
        located = node_location(document, instance_id),
        location = location
    )
}

pub(super) fn node_parents(document: &Document) -> BTreeMap<String, String> {
    let mut parent = BTreeMap::new();
    for node in document.nodes.values() {
        for child in &node.children {
            parent.insert(child.clone(), node.id.clone());
        }
    }
    for page in &document.pages {
        for child in &page.children {
            parent.insert(child.clone(), format!("page:{}", page.id));
        }
    }
    parent
}

pub(super) fn node_location(document: &Document, id: &str) -> String {
    node_location_in(document, &node_parents(document), id)
}

pub(super) fn node_location_in(
    document: &Document,
    parent: &BTreeMap<String, String>,
    id: &str,
) -> String {
    let mut names = Vec::new();
    let mut cursor = Some(id.to_owned());
    let mut guard = 0usize;
    while let Some(current) = cursor {
        guard += 1;
        if guard > 32 {
            break;
        }
        if let Some(page_id) = current.strip_prefix("page:") {
            let page_name = document
                .pages
                .iter()
                .find(|page| page.id == page_id)
                .map(|page| page.name.as_str())
                .unwrap_or(page_id);
            names.push(format!("页面「{}」", clip_id(page_name)));
            break;
        }
        if let Some(node) = document.nodes.get(&current)
            && !node.name.is_empty()
        {
            names.push(clip_id(&node.name));
        }
        cursor = parent.get(&current).cloned();
    }
    names.reverse();
    if names.is_empty() {
        String::new()
    } else {
        format!("位置：{}。", names.join(" / "))
    }
}

/// A migrated unpinned Ghent child can declare both axes as Relative.
/// Admit only the fully modeled pair. Pins, flex items and unknown modern
/// fields still take the conservative non-responsive path.
pub(super) fn unpinned_relative_symbol_child(child: &Node, fields: &str) -> bool {
    use crate::layout::{Anchor, SizeMode};
    let Ok(fields) = serde_json::from_str::<Map<String, Value>>(fields) else {
        return false;
    };
    let size = child.sizing_value();
    fields.len() == 2
        && fields.iter().all(|(k, v)| {
            matches!(
                k.trim_start_matches('_'),
                "horizontalSizing" | "verticalSizing"
            ) && v.as_u64() == Some(3)
        })
        && size.width == SizeMode::Relative
        && size.height == SizeMode::Relative
        && size.width_ratio.is_some()
        && size.height_ratio.is_some()
        && child
            .constraints
            .as_ref()
            .is_none_or(|c| c.horizontal == Anchor::Scale && c.vertical == Anchor::Scale)
}

pub(super) fn supports_scaled_corners(doc: &Document, master: &Node, scale: f64) -> bool {
    // Only the root's manual radius needs scaling when all children use
    // Auto corners and two Relative axes. Type, effects, borders, other
    // paints and unmodeled resize rules need their own scale semantics.
    let plain = |n: &Node| {
        n.strokes.is_empty()
            && n.effects.is_empty()
            && n.fills.iter().all(|p| p.kind == "solid")
            && !n.mask
            && n.corner_style.is_none()
            && n.corner_styles.is_none()
            && n.smoothing == 0.
            && n.radii == [n.radii[0]; 4]
    };
    plain(master)
        && !master.auto_corners
        && master.radii[0] > 0.
        && master.radii[0] < MAX_SKETCH_RADIUS
        && master.radii[0] * scale < MAX_SKETCH_RADIUS
        && master.children.iter().all(|id| {
            doc.nodes.get(id).is_some_and(|n| {
                matches!(n.kind.as_str(), "rect" | "rectangle")
                    && n.auto_corners
                    && plain(n)
                    && sketch_binding(doc, n, "sketchModernLayout")
                        .is_some_and(|fields| unpinned_relative_symbol_child(n, fields))
            })
        })
}

/// Resolve the separate Sketch symbol identity before shared-model admission.
/// The low-level archival importer intentionally retains native spellings.
pub(super) fn admit_sketch_symbols(document: &mut Document) -> Result<Vec<String>> {
    let mut symbols = BTreeMap::<String, String>::new();
    let mut has_instances = false;
    let mut has_malformed_overrides = false;
    for node in document.nodes.values_mut() {
        if node.instance.is_some() {
            has_instances = true;
        }
        if node.bindings.contains_key("sketchMalformedOverrides") {
            has_malformed_overrides = true;
        }
        if let Some(symbol) = node.bindings.get("symbolID") {
            if symbols
                .insert(symbol.to_ascii_uppercase(), node.id.clone())
                .is_some()
            {
                return Err(Error::Unsupported(
                    "ambiguous duplicate Sketch symbolID".into(),
                ));
            }
            node.component.get_or_insert_with(Default::default);
        }
    }
    // An authored compatibility archive may refer to a canonical node ID.
    for node in document.nodes.values().filter(|n| n.component.is_some()) {
        let key = node.id.to_ascii_uppercase();
        if symbols.get(&key).is_some_and(|id| id != &node.id) {
            return Err(Error::Unsupported(
                "ambiguous Sketch symbol/node identity".into(),
            ));
        }
        symbols.insert(key, node.id.clone());
    }
    if symbols.is_empty() && !has_instances && !has_malformed_overrides {
        if let Some(system) = document.design_system.as_mut() {
            system.sketch_containers.remove("sketchCheckedLibraries");
        }
        return Ok(Vec::new());
    }
    let library_context = format!(
        "{}{}",
        recorded_libraries(document),
        checked_library_note(document)
    );
    // A non-unit placement may use the responsive layout solver only
    // when all scaled style metrics are modeled. Prune before checking
    // nested masters so an unsupported child cannot qualify its parent.
    let unmodeled: Vec<_> = document
        .nodes
        .values()
        .filter(|n| n.instance.is_some() && n.bindings.contains_key(SKETCH_RESPONSIVE_INSTANCE))
        .filter_map(|n| {
            let scale = sketch_symbol_scale(document, n)?;
            let spec = n.instance.as_ref()?;
            let key = spec.component_id.to_ascii_uppercase();
            let master = document.nodes.get(symbols.get(&key)?)?;
            (!spec.overrides.is_empty() || !supports_scaled_corners(document, master, scale))
                .then(|| n.id.clone())
        })
        .collect();
    for id in unmodeled {
        document
            .nodes
            .get_mut(&id)
            .unwrap()
            .bindings
            .remove(SKETCH_RESPONSIVE_INSTANCE);
    }
    let responsive_candidates: Vec<String> = document
        .nodes
        .values()
        .filter(|master| {
            sketch_binding(document, master, SKETCH_RESPONSIVE_MASTER) == Some("true")
                && !master.graphic
                && has_standard_sketch_resize_geometry(master)
                && master
                    .layout
                    .as_ref()
                    .is_none_or(|layout| layout.mode == crate::layout::Flow::None)
                && !master.children.is_empty()
        })
        .map(|master| master.id.clone())
        .collect();
    let mut responsive_masters: BTreeSet<String> = BTreeSet::new();
    let mut changed = true;
    while changed {
        changed = false;
        for master_id in &responsive_candidates {
            if responsive_masters.contains(master_id) {
                continue;
            }
            let master = &document.nodes[master_id];
            let eligible = master.children.iter().all(|id| {
                let Some(child) = document.nodes.get(id) else {
                    return false;
                };
                let modern = sketch_binding(document, child, "sketchModernLayout");
                if !child.children.is_empty()
                    || !has_standard_sketch_resize_geometry(child)
                    || modern.is_some_and(|fields| !unpinned_relative_symbol_child(child, fields))
                {
                    return false;
                }
                let (x, y) = if modern.is_some() {
                    (7, 7)
                } else if let Some(receipt) = LegacyConstraintReceipt::from_node(document, child) {
                    ((receipt.mask & 7) as u8, ((receipt.mask >> 3) & 7) as u8)
                } else if child.constraints.is_none() {
                    // Default Sketch resizingConstraint=63 (0b111_111): both axes scale proportionally.
                    (7, 7)
                } else {
                    return false;
                };
                if crate::sketch::resize_legacy_axis(
                    child.transform.0[4],
                    child.width,
                    master.width,
                    master.width,
                    x,
                )
                .is_err()
                    || crate::sketch::resize_legacy_axis(
                        child.transform.0[5],
                        child.height,
                        master.height,
                        master.height,
                        y,
                    )
                    .is_err()
                {
                    return false;
                }
                if let Some(inst) = &child.instance {
                    let fixed_size = (x & 2) == 0 && (y & 2) == 0;
                    if fixed_size {
                        true
                    } else {
                        child.bindings.contains_key(SKETCH_RESPONSIVE_INSTANCE)
                            && symbols
                                .get(&inst.component_id.to_ascii_uppercase())
                                .is_some_and(|target| responsive_masters.contains(target))
                    }
                } else {
                    matches!(
                        child.kind.as_str(),
                        "rect" | "ellipse" | "path" | "polygon" | "star" | "image" | "text"
                    )
                }
            });
            if eligible {
                responsive_masters.insert(master_id.clone());
                changed = true;
            }
        }
    }
    // Verify every instance references a resolved symbol master before mutating.
    // Official Sketch 100.1 writes `symbolID: ""` on empty ("No Symbol") slots;
    // those are admitted as empty group containers rather than rejected as missing
    // external library symbols (#6750).
    // Compute parent-chain location diagnostics lazily only on the error branch.
    for node in document.nodes.values() {
        let Some(instance) = &node.instance else {
            continue;
        };
        let symbol = &instance.component_id;
        if symbol.is_empty() {
            continue;
        }
        if !symbols.contains_key(&symbol.to_ascii_uppercase()) {
            let located = node_location(document, &node.id);
            let repair = if library_context.contains("未展开") {
                "修复：先定位一份条目上限内、且包含该 symbolID 的本地 .sketch 库。未展开的成员不算已核对，也不会被当成缺失。不会按名称猜测，也不会发明主组件。"
            } else if library_context.contains("已核对本地库") {
                "其中没有这个 symbolID。上游定义缺失，打开保持阻断。不会发明主组件，源文件保持不变。"
            } else {
                "修复：打开前定位并附上包含该 symbolID 的本地 .sketch 库。只按 symbolID 对接，不会按名称猜测，也不会发明主组件。真实定义缺失时打开保持阻断，源文件保持不变。"
            };
            return Err(Error::Unsupported(format!(
                "Sketch instance requires an embedded symbol master: {}。这是缺失的外部库符号定义，不是无法映射的字段，也不是损坏的图层引用。实例「{}」（{}）引用了该 symbolID，但页面主组件和已嵌入的 foreignSymbols 都没有它。{}{}{}",
                clip_id(symbol),
                clip_id(&node.name),
                clip_id(&node.id),
                located,
                library_context,
                repair
            )));
        }
    }
    for node in document.nodes.values_mut() {
        if node
            .instance
            .as_ref()
            .is_some_and(|instance| instance.component_id.is_empty())
        {
            let empty_inst = node.instance.take().expect("checked above");
            node.bindings.remove(SKETCH_RESPONSIVE_INSTANCE);
            node.bindings.remove(SKETCH_FUTUREOX_SYMBOL_PLACEMENT);
            if !empty_inst.overrides.is_empty() {
                let mut retained: Vec<Value> = node
                    .bindings
                    .get(crate::sketch_keys::STALE_OVERRIDES)
                    .and_then(|raw| serde_json::from_str(raw).ok())
                    .unwrap_or_default();
                for (path, fields) in empty_inst.overrides {
                    for (field, value) in fields {
                        let override_name = if path == "self" {
                            field
                        } else {
                            format!("{path}/{field}")
                        };
                        retained.push(json!({
                            "_class": "overrideValue",
                            "overrideName": override_name,
                            "value": value,
                            "retainedOfficialOverride": true,
                        }));
                    }
                }
                if let Ok(encoded) = serde_json::to_string(&retained) {
                    node.bindings
                        .insert(crate::sketch_keys::STALE_OVERRIDES.into(), encoded);
                }
            }
        } else if let Some(instance) = &mut node.instance {
            let resolved_id = symbols
                .get(&instance.component_id.to_ascii_uppercase())
                .expect("validated above");
            if instance.component_id != *resolved_id {
                instance.component_id = resolved_id.clone();
            }
            if node.bindings.contains_key(SKETCH_RESPONSIVE_INSTANCE) {
                if responsive_masters.contains(&instance.component_id) {
                    // Dimension edits to an ordinary group scale its
                    // transform; a freeform Sketch instance has a real box.
                    node.kind = "frame".into();
                } else {
                    node.bindings.remove(SKETCH_RESPONSIVE_INSTANCE);
                }
            }
        }
        // Stable keys must survive the host's fresh node-ID assignment.
        if !symbols.is_empty() {
            node.component_key.get_or_insert_with(|| node.id.clone());
        }
    }
    if !symbols.is_empty() {
        document.schema_version = document.schema_version.max(4);
    }
    for node in document.nodes.values() {
        if let Some(reason) = node.bindings.get("sketchMalformedOverrides") {
            return Err(Error::Unsupported(format!(
                "Sketch override target on instance `{}` ({}) could not be resolved: {}。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。不会发明图层。",
                clip_id(&node.name),
                clip_id(&node.id),
                clip_id(reason),
            )));
        }
    }
    let swaps = native_symbol_swaps(document, &symbols);
    let mut replacements = Vec::new();
    let mut fill_color_receipts: BTreeMap<String, BTreeMap<String, Value>> = BTreeMap::new();
    let mut stale_by_instance: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut stale_notices: Vec<StaleOverrideNotice> = Vec::new();
    let mut stale_swaps = BTreeSet::new();
    // Only a document with no declared/unresolved external libraries can treat
    // a missing UUID replacement on a local symbol slot as a historical local
    // swap. Declared dependencies, partial library reads, and foreign masters
    // must still block.
    let no_declared_libraries = library_context.is_empty()
        && document.design_system.as_ref().is_none_or(|system| {
            [
                "perDocumentLibraries",
                "libraries",
                "foreignSymbolsUnresolved",
                foreign_sets::UNRESOLVED,
                "sketchCheckedLibraries",
            ]
            .iter()
            .all(|key| {
                system
                    .sketch_containers
                    .get(*key)
                    .is_none_or(|v| v.as_array().is_some_and(Vec::is_empty))
            })
        });
    let color_space = document
        .color_management
        .as_ref()
        .map(|settings| settings.document_space)
        .unwrap_or(ColorSpace::Srgb);
    let mut retained_official_warnings: std::collections::BTreeSet<String> =
        std::collections::BTreeSet::new();
    let mut scope_index = OverrideScopeIndex::default();
    for node in document.nodes.values() {
        let Some(instance) = &node.instance else {
            continue;
        };
        let mut overrides = crate::components::Overrides::new();
        if let Some(existing_raw) = node.bindings.get("sketchStaleOverrides")
            && let Ok(existing_entries) = serde_json::from_str::<Vec<Value>>(existing_raw)
        {
            for entry in existing_entries {
                let Some(ov_name) = entry.get("overrideName").and_then(Value::as_str) else {
                    continue;
                };
                let missing = ov_name
                    .rsplit_once('_')
                    .map(|(p, _)| p.split('/').next().unwrap_or(p))
                    .unwrap_or(ov_name)
                    .to_owned();
                stale_by_instance
                    .entry(node.id.clone())
                    .or_default()
                    .push(entry.clone());
                if entry["retainedOfficialOverride"] == true {
                    continue;
                }
                if entry["missingLocalSwap"] == true
                    && let Some(symbol) = entry["value"].as_str()
                {
                    stale_swaps.insert(clip_id(symbol));
                    continue;
                }
                stale_notices.push(StaleOverrideNotice {
                    instance_id: node.id.clone(),
                    instance_name: node.name.clone(),
                    override_name: ov_name.to_owned(),
                    missing_id: missing,
                });
            }
        }
        for (path, fields) in &instance.overrides {
            for (field, value) in fields {
                if crate::components::FIELDS.contains(&field.as_str())
                    || matches!(field.as_str(), "swapComponent" | "propertyValues")
                {
                    // Native Sketch may serialize booleans in overrideValue
                    // and plugin dictionaries as NSNumber 0 or 1.
                    let canonical = if field == "visible" && matches!(value.as_u64(), Some(0 | 1)) {
                        json!(sketch_flag(value))
                    } else {
                        value.clone()
                    };
                    push_override(&mut overrides, path.clone(), field.clone(), canonical)?;
                    continue;
                }
                let raw_override_name = if path == "self" {
                    field.clone()
                } else {
                    format!("{path}/{field}")
                };
                let (layer, native_field) = field.rsplit_once('_').ok_or_else(|| {
                    Error::Unsupported(format!(
                        "Sketch override `{field}` has no editable mapping。这是无法映射的字段名，不是缺失的外部库符号。"
                    ))
                })?;
                let full_path = if path == "self" {
                    layer.to_owned()
                } else {
                    format!("{path}/{layer}")
                };
                if !valid_sketch_override_syntax(&full_path, native_field) {
                    return Err(Error::Unsupported(format!(
                        "Sketch override target `{}` could not be resolved。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。实例「{}」（{}）的覆盖名称语法无效，不会跳过该覆盖，也不会发明图层。",
                        clip_override_name(&raw_override_name),
                        clip_id(&node.name),
                        clip_id(&node.id),
                    )));
                }
                let (key, target_node) = match native_override_target_indexed(
                    document,
                    &instance.component_id,
                    &full_path,
                    Some(node),
                    Some(&swaps),
                    Some(&mut scope_index),
                ) {
                    Ok(resolved) => resolved,
                    Err(OverrideTargetError::CycleOrLimit(missing)) => {
                        return Err(Error::Unsupported(unresolved_override_message(
                            document,
                            &full_path,
                            &missing,
                            &node.name,
                            &node.id,
                            &instance.component_id,
                        )));
                    }
                    Err(OverrideTargetError::MissingLayer(missing)) => {
                        if !valid_stale_sketch_override_payload(native_field, value) {
                            return Err(Error::Unsupported(format!(
                                "Sketch override `{native_field}` has no supported editable mapping; keep the original .sketch file。这是无法映射的字段，不是缺失的外部库符号，也不是损坏的图层引用。实例「{}」（{}）的覆盖 `{}_{native_field}` 不能变成可编辑属性。不会跳过该覆盖，也不会关闭无损保护。",
                                clip_id(&node.name),
                                clip_id(&node.id),
                                clip_id(&full_path),
                            )));
                        }
                        stale_by_instance
                            .entry(node.id.clone())
                            .or_default()
                            .push(json!({
                                "_class": "overrideValue",
                                "overrideName": raw_override_name,
                                "value": value,
                            }));
                        stale_notices.push(StaleOverrideNotice {
                            instance_id: node.id.clone(),
                            instance_name: node.name.clone(),
                            override_name: raw_override_name,
                            missing_id: missing,
                        });
                        continue;
                    }
                };
                let effective_field = if native_field == "stringValue"
                    && value.is_string()
                    && node.bindings.contains_key("sketchLegacyOverrides")
                    && target_node.instance.is_some()
                {
                    "symbolID"
                } else {
                    native_field
                };
                match effective_field {
                    "stringValue" if value.is_string() => {
                        let parsed = crate::interop::sketch_text_markup::parse(
                            value.as_str().unwrap_or_default(),
                        );
                        push_override(
                            &mut overrides,
                            key.clone(),
                            "text".into(),
                            Value::String(parsed.text),
                        )?;
                        if !parsed.runs.is_empty() {
                            let runs = serde_json::to_value(&parsed.runs)
                                .map_err(|e| Error::MalformedJson(e.to_string()))?;
                            push_override(&mut overrides, key, "textRuns".into(), runs)?;
                        }
                    }
                    "symbolID" if value.is_string() => {
                        if target_node.instance.is_none() {
                            return Err(Error::Unsupported(format!(
                                "Sketch override target `{}` could not be resolved as a symbol instance。这是损坏的覆盖引用，不是缺失的外部库符号，也不是无法映射的字段。实例「{}」（{}）的目标图层「{}」不是嵌套符号实例，不会发明图层。",
                                clip_id(&full_path),
                                clip_id(&node.name),
                                clip_id(&node.id),
                                clip_id(&target_node.name),
                            )));
                        }
                        let symbol = value.as_str().ok_or_else(|| {
                            Error::Unsupported("invalid Sketch symbol override".into())
                        })?;
                        if symbol.is_empty() {
                            // Sketch represents "No Symbol" (hiding/clearing a nested instance) as `""`.
                            push_override(&mut overrides, key, "visible".into(), json!(false))?;
                            continue;
                        }
                        let local_master =
                            document.nodes.get(&instance.component_id).is_some_and(|n| {
                                n.component.is_some()
                                    && !n.bindings.contains_key("sketchForeignLibraryID")
                            });
                        let local_target_master = target_node.instance.as_ref().is_some_and(|i| {
                            document.nodes.get(&i.component_id).is_some_and(|n| {
                                n.component.is_some()
                                    && !n.bindings.contains_key("sketchForeignLibraryID")
                            })
                        });
                        if no_declared_libraries
                            && local_master
                            && local_target_master
                            && symbol.len() == 36
                            && sketch_id(symbol) == symbol
                            && !symbols.contains_key(&symbol.to_ascii_uppercase())
                        {
                            stale_by_instance
                                .entry(node.id.clone())
                                .or_default()
                                .push(json!({
                                    "_class":"overrideValue","overrideName":raw_override_name,
                                    "value":symbol,"missingLocalSwap":true
                                }));
                            stale_swaps.insert(clip_id(symbol));
                            continue;
                        }
                        let master = symbols.get(&symbol.to_ascii_uppercase()).ok_or_else(|| {
                            let repair = if library_context.contains("未展开") {
                                "未展开的成员不算已核对，也不会被当成缺失。不会按名称猜测，也不会发明主组件。"
                            } else if library_context.contains("已核对本地库") {
                                "其中没有这个 symbolID。上游定义缺失，打开保持阻断。不会发明主组件。"
                            } else {
                                "修复：打开前定位并附上包含该 symbolID 的本地 .sketch 库。不会按名称猜测，也不会发明主组件。"
                            };
                            Error::Unsupported(format!(
                                "Sketch symbol override requires an embedded master: {id}。这是缺失的外部库符号定义，不是无法映射的字段，也不是损坏的图层引用。嵌套符号替换目标没有嵌入的主组件。{repair}",
                                id = clip_id(symbol),
                                repair = repair
                            ))
                        })?;
                        push_override(&mut overrides, key, "swapComponent".into(), json!(master))?;
                    }
                    "isVisible" if value.is_boolean() || matches!(value.as_u64(), Some(0 | 1)) => {
                        push_override(
                            &mut overrides,
                            key,
                            "visible".into(),
                            json!(sketch_flag(value)),
                        )?;
                    }
                    "image" if value.as_str().is_some_and(|s| s.starts_with("data:image/")) => {
                        let uri = value.as_str().unwrap();
                        let mut fills = target_node.fills.clone();
                        let mut replaced = false;
                        for fill in &mut fills {
                            if fill.kind == "image" {
                                fill.image = Some(uri.into());
                                replaced = true;
                            }
                        }
                        if !replaced {
                            let mut p = blank_paint("image");
                            p.image = Some(uri.into());
                            p.fit = if target_node.kind == "image" {
                                "stretch".into()
                            } else {
                                "cover".into()
                            };
                            // Bitmap layers keep style overlays above the
                            // bitmap (index 0); an image override on a shape
                            // paints the replacement photo over its authored
                            // fill instead of being hidden underneath it.
                            if target_node.kind == "image" {
                                fills.insert(0, p);
                            } else {
                                fills.push(p);
                            }
                        }
                        let fills_json = serde_json::to_value(fills)
                            .map_err(|e| Error::MalformedJson(e.to_string()))?;
                        push_override(&mut overrides, key, "fills".into(), fills_json)?;
                    }
                    "image"
                        if value.is_null()
                            || value.as_str() == Some("")
                            || value.get("_class").and_then(Value::as_str)
                                == Some("MSJSONFileReference")
                            || value.get("_ref").and_then(Value::as_str).is_some() =>
                    {
                        stale_by_instance
                            .entry(node.id.clone())
                            .or_default()
                            .push(json!({
                                "_class": "overrideValue",
                                "overrideName": raw_override_name,
                                "value": value,
                                "retainedOfficialOverride": true,
                            }));
                        retained_official_warnings.insert(
                            "Sketch: unresolved or unsupported image override retained as source metadata."
                                .into(),
                        );
                    }
                    "layerStyle" | "textStyle" if value.as_str() == Some("") => {
                        // Sketch represents "No Style" (clearing a shared style
                        // override back to local/default style) as an empty string `""`.
                        stale_by_instance
                            .entry(node.id.clone())
                            .or_default()
                            .push(json!({
                                "_class": "overrideValue",
                                "overrideName": raw_override_name,
                                "value": "",
                                "retainedOfficialOverride": true,
                            }));
                    }
                    "layerStyle" | "textStyle" if value.is_string() => {
                        let (field, mapped) = shared_style_override(
                            document,
                            effective_field,
                            value.as_str().unwrap_or_default(),
                            &node.name,
                            &node.id,
                            &full_path,
                        )?;
                        push_override(&mut overrides, key, field, mapped)?;
                    }
                    "layerStyle" if is_layer_style_dict(value) => {
                        let (fills, strokes, effects) = layer_style_parts(document, value)?;
                        push_override(&mut overrides, key.clone(), "fills".into(), fills)?;
                        push_override(&mut overrides, key.clone(), "strokes".into(), strokes)?;
                        push_override(&mut overrides, key, "effects".into(), effects)?;
                    }
                    "flowDestination" if value.is_string() || value.is_null() => {
                        if let Some(interactions) =
                            flow_destination_override(document, value, &target_node.id)
                        {
                            push_override(
                                &mut overrides,
                                key,
                                "prototypeInteractions".into(),
                                interactions,
                            )?;
                        } else {
                            // Keep an unresolved native target verbatim instead
                            // of inventing a frame reference on export.
                            stale_by_instance
                                .entry(node.id.clone())
                                .or_default()
                                .push(json!({
                                    "_class": "overrideValue",
                                    "overrideName": raw_override_name,
                                    "value": value,
                                    "retainedOfficialOverride": true,
                                }));
                            retained_official_warnings.insert(
                                "Sketch: unresolved flowDestination symbol override retained for export."
                                    .into(),
                            );
                        }
                    }
                    "tintColor" if is_sketch_color_dict(value) => {
                        // An explicit native fill override is more specific than
                        // a legacy tint on an ordinary painted leaf. Preserve
                        // the tint receipt instead of replacing its authored fill.
                        let direct_fill = target_node.instance.is_none()
                            && !matches!(target_node.kind.as_str(), "frame" | "group" | "text")
                            && fields
                                .get(&format!("{layer}_color:fill-0"))
                                .is_some_and(is_sketch_color_dict);
                        if direct_fill
                            || !apply_sketch_tint_color_override(
                                &mut overrides,
                                &key,
                                target_node,
                                value,
                                color_space,
                            )?
                        {
                            stale_by_instance
                                .entry(node.id.clone())
                                .or_default()
                                .push(json!({
                                    "_class": "overrideValue",
                                    "overrideName": raw_override_name,
                                    "value": value,
                                    "retainedOfficialOverride": true,
                                }));
                            retained_official_warnings.insert(
                                "Sketch: tintColor symbol override retained for export.".into(),
                            );
                        } else {
                            let mut receipt = Map::new();
                            receipt.insert("tintColor".into(), json!(true));
                            if let Some(swatch) = value.get("swatchID").and_then(Value::as_str)
                                && !swatch.is_empty()
                                && swatch.len() <= 128
                                && !swatch.chars().any(char::is_control)
                            {
                                receipt.insert("swatchID".into(), json!(swatch));
                            }
                            fill_color_receipts
                                .entry(node.id.clone())
                                .or_default()
                                .insert(key.clone(), Value::Object(receipt));
                        }
                    }
                    field if field.starts_with("color:") && is_sketch_color_dict(value) => {
                        if !apply_sketch_color_override(
                            &mut overrides,
                            &key,
                            target_node,
                            field,
                            value,
                            color_space,
                        )? {
                            stale_by_instance
                                .entry(node.id.clone())
                                .or_default()
                                .push(json!({
                                    "_class": "overrideValue",
                                    "overrideName": raw_override_name,
                                    "value": value,
                                    "retainedOfficialOverride": true,
                                }));
                            retained_official_warnings.insert(
                                "Sketch: color symbol override retained for export.".into(),
                            );
                        }
                    }
                    "fillColor" if is_sketch_color_dict(value) => {
                        if !apply_sketch_fill_color_override(
                            &mut overrides,
                            &key,
                            target_node,
                            value,
                            color_space,
                        )? {
                            return Err(Error::Unsupported(format!(
                                "Sketch override `fillColor` target `{}` is not a solid group or symbol tint that can be mapped to an editable fill; keep the original .sketch file。这是无法映射的填充色覆写目标，不是缺失的外部库符号，也不是损坏的图层引用。不会跳过该覆盖，也不会关闭无损保护。",
                                clip_id(&full_path)
                            )));
                        }
                        let mut receipt = Map::new();
                        if let Some(swatch) = value.get("swatchID").and_then(Value::as_str)
                            && !swatch.is_empty()
                            && swatch.len() <= 128
                            && !swatch.chars().any(char::is_control)
                        {
                            receipt.insert("swatchID".into(), json!(swatch));
                        }
                        fill_color_receipts
                            .entry(node.id.clone())
                            .or_default()
                            .insert(key.clone(), Value::Object(receipt));
                    }
                    _ => {
                        return Err(Error::Unsupported(format!(
                            "Sketch override `{native_field}` has no supported editable mapping; keep the original .sketch file。这是无法映射的字段，不是缺失的外部库符号，也不是损坏的图层引用。实例「{}」（{}）的覆盖 `{}_{native_field}` 不能变成可编辑属性。不会跳过该覆盖，也不会关闭无损保护。",
                            clip_id(&node.name),
                            clip_id(&node.id),
                            clip_id(&full_path)
                        )));
                    }
                }
            }
        }
        replacements.push((node.id.clone(), overrides));
    }
    for (id, overrides) in replacements {
        document
            .nodes
            .get_mut(&id)
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides = overrides;
    }
    for (id, receipts) in fill_color_receipts {
        if let Some(node) = document.nodes.get_mut(&id) {
            node.bindings.insert(
                "sketchFillColorOverrides".into(),
                serde_json::to_string(&receipts)
                    .map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
        }
    }
    for (id, stale) in stale_by_instance {
        if let Some(node) = document.nodes.get_mut(&id) {
            let encoded =
                serde_json::to_string(&stale).map_err(|e| Error::MalformedJson(e.to_string()))?;
            node.bindings.insert("sketchStaleOverrides".into(), encoded);
        }
    }
    validate_no_symbol_swap_cycles(document)?;
    if let Some(system) = document.design_system.as_mut() {
        system.sketch_containers.remove("sketchCheckedLibraries");
    }
    let mut warnings = format_stale_override_warnings(&stale_notices);
    for symbol in stale_swaps
        .iter()
        .take(MAX_DETAILED_STALE_OVERRIDE_WARNINGS)
    {
        warnings.push(format!(
            "Sketch nested replacement {symbol} is missing. The original symbol is used and the override retained for export."
        ));
    }
    for warning in retained_official_warnings {
        warnings.push(warning);
    }
    Ok(warnings)
}

pub fn import_sketch_report(bytes: &[u8]) -> Result<SketchImportReport> {
    finish_sketch_report(import_sketch(bytes)?)
}

pub fn import_sketch_library_report(bytes: &[u8]) -> Result<SketchImportReport> {
    let files =
        crate::sketch::archive::read(bytes).map_err(|e| Error::Unsupported(e.to_string()))?;
    finish_sketch_report(import_sketch_file_roles(&files, true)?)
}

/// Admit `bytes` together with local `.sketch` libraries. Symbols and shared
/// styles are copied only when their IDs match; nothing is invented by name.
/// Libraries that still lack a referenced ID leave admission blocked.
/// A page past the existing entry ceiling stays unread and is not treated as
/// proof that the definition is absent.
pub fn import_sketch_report_with_libraries(
    bytes: &[u8],
    libraries: &[&[u8]],
) -> Result<SketchImportReport> {
    let mut files = read_zip(bytes)?;
    attach_sketch_libraries(&mut files, libraries)?;
    finish_sketch_report(import_sketch_files(&files)?)
}

/// Native source storage has already checked the original archive and extracts
/// one bounded subtree at a time. Reuse the very same codec without re-zipping
/// that subtree or applying the ordinary whole-archive expansion policy to it.
/// This does not admit a larger live document or alter GPU resource policy.
#[cfg(not(target_arch = "wasm32"))]
pub fn import_sketch_source_window(
    files: &BTreeMap<String, Vec<u8>>,
) -> Result<SketchImportReport> {
    const ENTRY: usize = 64 * 1024 * 1024;
    const TOTAL: usize = 96 * 1024 * 1024;
    if files.len() > 4096
        || files.values().any(|v| v.len() > ENTRY)
        || files
            .values()
            .try_fold(0usize, |n, v| n.checked_add(v.len()))
            .is_none_or(|n| n > TOTAL)
    {
        return Err(Error::Unsupported(
            "Source conversion window exceeds its memory allowance".into(),
        ));
    }
    let mut report = finish_sketch_report(import_sketch_window_files(files)?)?;
    crate::interop_resources::prune_unused_fonts(&mut report.document);
    Ok(report)
}

/// Already parsed native windows, under the same serialized entry/total
/// allowance as import_sketch_source_window. Counting serialization checks the
/// real wire size without allocating another copy of these trees.
#[cfg(not(target_arch = "wasm32"))]
pub fn import_sketch_source_parts(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    pages: &BTreeMap<String, Value>,
) -> Result<SketchImportReport> {
    import_sketch_source_parts_inner(files, meta, document, pages, None, &Default::default())
}
/// Native windows share immutable document metadata and project their two
/// page references without cloning the entire styles/fonts/foreign-symbol tree.
#[cfg(not(target_arch = "wasm32"))]
pub fn import_sketch_source_parts_with_pages(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    pages: &BTreeMap<String, Value>,
    page_references: &Value,
) -> Result<SketchImportReport> {
    if !document.is_object() || !page_references.is_array() {
        return Err(Error::MalformedJson(
            "Invalid source page projection".into(),
        ));
    }
    import_sketch_source_parts_inner(
        files,
        meta,
        document,
        pages,
        Some(page_references),
        &Default::default(),
    )
}
#[cfg(not(target_arch = "wasm32"))]
pub fn import_sketch_source_bitmap_window(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    pages: &BTreeMap<String, Value>,
    page_references: &Value,
    images: &SourceBitmapRefs,
) -> Result<SketchImportReport> {
    if !document.is_object() || !page_references.is_array() {
        return Err(Error::MalformedJson(
            "Invalid source page projection".into(),
        ));
    }
    import_sketch_source_parts_inner(files, meta, document, pages, Some(page_references), images)
}
#[cfg(not(target_arch = "wasm32"))]
pub(super) fn import_sketch_source_parts_inner(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    pages: &BTreeMap<String, Value>,
    page_references: Option<&Value>,
    images: &SourceBitmapRefs,
) -> Result<SketchImportReport> {
    use std::io::Write;
    const ENTRY: usize = 64 * 1024 * 1024;
    const TOTAL: usize = 96 * 1024 * 1024;
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 = self
                .0
                .checked_add(bytes.len())
                .filter(|n| *n <= ENTRY)
                .ok_or_else(|| {
                    std::io::Error::other("Source conversion entry exceeds its memory allowance")
                })?;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let failure =
        || Error::Unsupported("Source conversion window exceeds its memory allowance".into());
    if files
        .len()
        .saturating_add(images.len())
        .saturating_add(pages.len())
        .saturating_add(2)
        > 4096
        || files.values().any(|v| v.len() > ENTRY)
    {
        return Err(failure());
    }
    let base = files
        .values()
        .try_fold(0usize, |n, v| n.checked_add(v.len()))
        .ok_or_else(failure)?;
    let projected = source_size::DocumentFields {
        source: document,
        pages: page_references,
    };
    let upper = projected
        .upper_bound(ENTRY)
        .and_then(|bytes| base.checked_add(bytes))
        .filter(|n| *n <= TOTAL)
        .and_then(|base| {
            std::iter::once(meta)
                .chain(pages.values())
                .try_fold(base, |total, value| {
                    total
                        .checked_add(source_size::upper_bound(value, ENTRY)?)
                        .filter(|n| *n <= TOTAL)
                })
        });
    if upper.is_none() {
        // An upper bound may decline a perfectly valid near-limit document.
        // Recount ALL entries exactly, retaining the original admission set.
        let mut total = base;
        let mut document_count = Count(0);
        serde_json::to_writer(&mut document_count, &projected).map_err(|_| failure())?;
        total = total
            .checked_add(document_count.0)
            .filter(|n| *n <= TOTAL)
            .ok_or_else(failure)?;
        for value in std::iter::once(meta).chain(pages.values()) {
            let mut count = Count(0);
            serde_json::to_writer(&mut count, value).map_err(|_| failure())?;
            total = total
                .checked_add(count.0)
                .filter(|n| *n <= TOTAL)
                .ok_or_else(failure)?;
        }
    }
    let mut report = finish_sketch_report(import_sketch_parts_with_role(
        files,
        meta,
        document,
        pages,
        page_references,
        images,
        SketchImportRole {
            library: false,
            prune_unused_fonts: true,
        },
    )?)?;
    crate::interop_resources::prune_unused_fonts(&mut report.document);
    Ok(report)
}

pub(super) fn finish_sketch_report(mut document: Document) -> Result<SketchImportReport> {
    for node in document.nodes.values_mut() {
        if let Some(raw) = node.bindings.remove("sketchDataRaw") {
            node.sketch_data = Some(Box::new(
                serde_json::from_str::<crate::sketch_data::Binding>(&raw)
                    .map_err(|e| Error::MalformedJson(e.to_string()))?,
            ));
        }
    }
    let stale_override_warnings = admit_sketch_symbols(&mut document)?;
    if document.requires_schema27() {
        document.schema_version = document.schema_version.max(27);
    }
    let mut warnings = std::collections::BTreeSet::new();
    // Sketch Data bindings and datasets are kernel resources introduced with
    // schema 38. A plain Sketch archive that carries our userInfo extension
    // must admit at that version, never lower.
    if document
        .design_system
        .as_ref()
        .is_some_and(|system| !system.sketch_datasets.is_empty())
        || document
            .nodes
            .values()
            .any(|node| node.sketch_data.is_some())
    {
        document.schema_version = document.schema_version.max(38);
    }
    if promote_extended_srgb_color_management(&mut document) {
        warnings.insert(extended_fills::NOTICE.to_owned());
    }
    if let Some(system) = document.design_system.as_mut()
        && let Some(unsupported) = system
            .sketch_containers
            .remove("sketchUnsupportedImageAssets")
        && unsupported
            .as_array()
            .is_some_and(|items| !items.is_empty())
    {
        warnings.insert(
            "Sketch: unsupported embedded image asset format (e.g. SVG/HEIC/unreadable PDF) was omitted instead of emitting an invalid data URI."
                .to_owned(),
        );
    }
    if let Some(system) = document.design_system.as_mut()
        && system
            .sketch_containers
            .remove(SKETCH_MISSING_IMAGE_ASSETS)
            .and_then(|v| v.as_bool())
            == Some(true)
    {
        warnings.insert(
            "Sketch: missing embedded image asset referenced by a bitmap or image fill; layer imported without image data."
                .to_owned(),
        );
    }
    if document.nodes.values().any(|n| {
        n.bindings
            .keys()
            .any(|key| key.starts_with("sketchExtendedFill."))
    }) {
        warnings.insert(extended_fills::NOTICE.to_owned());
    }
    let has_unmodeled = document.nodes.values().any(|n| {
        n.bindings.keys().any(|key| {
            key == "interopLossy"
                || key == "interopLimited"
                || key == "sketchUnmodeled"
                || key == "sketchForeignSymbolPending"
                || key.starts_with("sketchExtendedFill.")
        })
    }) || document
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("sketchUnmodeled"))
        .is_some();
    if has_unmodeled {
        warnings.insert("Sketch compatibility import: unsupported source fields may not be editable or survive export; keep the original .sketch file.".to_owned());
    }
    for warning in stale_override_warnings {
        warnings.insert(warning);
    }
    // A shared document stores pages outside nodes. The low-level codec also
    // exposes native page wrappers for legacy inspection; they are not an
    // additional reachable canvas node in the application model.
    for page in &document.pages {
        if document
            .nodes
            .get(&page.id)
            .is_some_and(|node| node.kind == "page")
        {
            document.nodes.remove(&page.id);
        }
    }
    // Sketch archives normally name installed fonts without embedding their
    // bytes. Rendering requires portable resources; retain source identities
    // as format metadata and make the substitution visible before admission.
    let mut large_booleans = Vec::new();
    let mut mixed_booleans = Vec::new();
    let mut flat_operand_ops: Vec<(String, crate::boolean::OperandOperation)> = Vec::new();
    for node in document.nodes.values_mut() {
        if node
            .bindings
            .get("interopLimited")
            .is_some_and(|value| value.starts_with("sketch-unknown-layer-class:"))
        {
            return Err(Error::Unsupported(format!(
                "Sketch layer `{}` ({}) has no supported editable mapping; keep the original .sketch file",
                node.id, node.kind
            )));
        }
        match node.kind.as_str() {
            "path" => node.kind = "vector".into(),
            "rect" | "image" => node.kind = "rectangle".into(),
            "slice" | "frame" | "section" | "group" | "rectangle" | "ellipse" | "polygon"
            | "star" | "line" | "vector" | "text" => {}
            _ => {
                return Err(Error::Unsupported(format!(
                    "Sketch layer `{}` kind `{}` has no supported editable mapping; keep the original .sketch file",
                    node.id, node.kind
                )));
            }
        }
        if node
            .bindings
            .get("sketchOpenPath")
            .is_some_and(|v| v == "true")
            && let Some(network) = &mut node.network
        {
            let network = std::sync::Arc::make_mut(network);
            network.edges.pop();
        }
        if node
            .bindings
            .get("sketchNormalizedCoordinates")
            .is_some_and(|v| v == "true")
            && let Some(network) = &mut node.network
        {
            let network = std::sync::Arc::make_mut(network);
            for vertex in &mut network.vertices {
                vertex.x *= node.width;
                vertex.y *= node.height;
            }
            for edge in &mut network.edges {
                for point in [&mut edge.c1, &mut edge.c2].into_iter().flatten() {
                    point.x *= node.width;
                    point.y *= node.height;
                }
            }
            // Exported compatibility paths use the kernel's pixel-coordinate
            // encoding; never scale an already admitted document a second time.
            node.bindings.remove("sketchNormalizedCoordinates");
            if let Some(raw) = node.bindings.get("sketchSourceRoundedPath")
                && let Ok(mut saved) = serde_json::from_str::<Value>(raw)
                && let Some(obj) = saved.as_object_mut()
                && let Ok(sig) = serde_json::to_string(&*network)
            {
                obj.insert("network".into(), Value::String(sig));
                node.bindings
                    .insert("sketchSourceRoundedPath".into(), saved.to_string());
            }
        }
        if node
            .network
            .as_ref()
            .is_some_and(|g| g.vertices.len() > 10000)
        {
            let closed = !node
                .bindings
                .get("sketchOpenPath")
                .is_some_and(|v| v == "true");
            node.vector_geometry = Some(
                crate::vector_geometry::VectorGeometry::ordered_network(
                    node.network.as_ref().unwrap(),
                    closed,
                )
                .map_err(Error::InvalidDocument)?
                .into(),
            );
            node.network = None;
            document.schema_version = document.schema_version.max(16);
        }
        if let Some(group) = node.bindings.get("sketchSourceShapeGroup") {
            let source: Value =
                serde_json::from_str(group).map_err(|e| Error::MalformedJson(e.to_string()))?;
            let codes: Vec<i64> = serde_json::from_value(source["operations"].clone())
                .map_err(|e| Error::MalformedJson(e.to_string()))?;
            if node.children.len() > 4096 || codes.len() != node.children.len() {
                return Err(Error::Unsupported(format!(
                    "Sketch shapeGroup `{}` exceeds source conversion allowance ({} operands)",
                    node.id,
                    node.children.len()
                )));
            }

            if node.children.is_empty() {
                node.kind = "vector".into();
                node.boolean_operation = None;
            } else {
                let operand_ops = codes
                    .iter()
                    .skip(1)
                    .map(|&code| crate::boolean::OperandOperation::from_sketch_code(code))
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(|| {
                        Error::Unsupported(format!(
                            "Sketch shapeGroup `{}` has an unknown operand operation",
                            node.id
                        ))
                    })?;
                let compound = codes.iter().all(|code| *code == -1);
                let first_clip = operand_ops.iter().find_map(|op| op.to_operation());
                let uniform_clip = first_clip.filter(|first| {
                    operand_ops.iter().all(|op| op.to_operation() == Some(*first))
                });
                let operation = if compound {
                    document.schema_version = document.schema_version.max(16);
                    if node.children.len() > 64 {
                        large_booleans.push(node.id.clone());
                    }
                    if source["windingRule"].as_i64() == Some(0) {
                        crate::boolean::Operation::CompoundNonzero
                    } else {
                        crate::boolean::Operation::CompoundEvenodd
                    }
                } else if operand_ops.is_empty() || uniform_clip.is_some() {
                    if node.children.len() > 64 {
                        large_booleans.push(node.id.clone());
                    }
                    uniform_clip.unwrap_or(crate::boolean::Operation::Union)
                } else if node.children.len() <= 64 {
                    for (child_id, &op) in node.children.iter().skip(1).zip(&operand_ops) {
                        flat_operand_ops.push((child_id.clone(), op));
                    }
                    first_clip.unwrap_or(crate::boolean::Operation::Union)
                } else {
                    let legacy_ops: Vec<_> = operand_ops
                        .iter()
                        .map(|op| op.to_operation().unwrap_or(crate::boolean::Operation::Union))
                        .collect();
                    let outer = *legacy_ops.last().unwrap();
                    mixed_booleans.push((node.id.clone(), legacy_ops));
                    outer
                };
                node.kind = "vector".into();
                node.boolean_operation = Some(operation);
                node.bindings.insert(
                    "sketchShapeGroupMappedOperation".into(),
                    serde_json::to_string(&operation)
                        .map_err(|e| Error::MalformedJson(e.to_string()))?,
                );
            }
        } else if let Some(operation) = node.boolean_operation {
            node.bindings.insert(
                "sketchOperandBooleanOperation".into(),
                serde_json::to_string(&operation)
                    .map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
            node.boolean_operation = None;
            warnings.insert("Sketch: operand boolean flags remain source metadata; executable boolean groups use the shared vector model.".into());
        }
        if node.width == 0. || node.height == 0. {
            node.bindings.insert(
                "sketchSourceZeroExtent".into(),
                json!({"width":node.width,"height":node.height}).to_string(),
            );
            // Degenerate native paths retain their existing absolute network
            // coordinates. Only the editable selection box gains an extent.
            node.width = node.width.max(1e-6);
            node.height = node.height.max(1e-6);
            warnings.insert("Sketch: zero-sized layers use a minimum selection box; source dimensions remain in metadata.".into());
        }
        let mut source_fonts = Map::new();
        if let Some(style) = &mut node.text_style {
            if style.font_id != "default" && !document.fonts.contains_key(&style.font_id) {
                source_fonts.insert("style".into(), Value::String(style.font_id.clone()));
                style.font_id = "default".into();
            }
            let unavailable: Vec<String> = style
                .fallbacks
                .iter()
                .filter(|font| *font != "default" && !document.fonts.contains_key(*font))
                .cloned()
                .collect();
            if !unavailable.is_empty() {
                source_fonts.insert("fallbacks".into(), json!(unavailable));
                style
                    .fallbacks
                    .retain(|font| font == "default" || document.fonts.contains_key(font));
            }
        }
        let mut runs = Map::new();
        for (index, run) in node.text_runs.iter_mut().enumerate() {
            if let Some(font) = run.font_id.as_mut()
                && font != "default"
                && !document.fonts.contains_key(font)
            {
                runs.insert(index.to_string(), Value::String(font.clone()));
                *font = "default".into();
            }
        }
        if !runs.is_empty() {
            source_fonts.insert("runs".into(), Value::Object(runs));
        }
        if !source_fonts.is_empty() {
            // Native custom line boxes can reflow fallback CJK across the
            // archived width, even when the source text resizes to fit.
            // Keep ordinary one-line labels and their font-driven sizing.
            let custom_line_box = node.text_runs.iter().any(|run| {
                run.paragraph
                    .as_ref()
                    .and_then(crate::font::TextParagraph::fixed_line_height)
                    .is_some()
            }) && node.text_style.as_ref().is_some_and(|s| {
                s.font_id == "default"
                    && matches!(
                        s.line_box_baseline.as_str(),
                        "nearest-point" | "sketch-fixed-advance"
                    )
            });
            if custom_line_box
                && node
                    .sizing
                    .as_ref()
                    .is_some_and(|s| s.width == crate::layout::SizeMode::Hug)
                && node.width.is_finite()
                && (0.01..1e7).contains(&node.width)
                && node.text.chars().any(
                    |c| matches!(c as u32, 0x3400..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x323af),
                )
            {
                let sizing = node.sizing.as_mut().expect("flexible Sketch text");
                sizing.max_width = node.width;
                if let Some(style) = node.text_style.as_mut() {
                    style.wrap = true;
                }
            }
            node.bindings.insert(
                "sketchSourceFonts".into(),
                serde_json::to_string(&source_fonts)
                    .map_err(|e| Error::MalformedJson(e.to_string()))?,
            );
            warnings.insert(crate::abeezee_font::UNEMBEDDED_FONT_WARNING.to_owned());
        }
        if let Some(source) = document
            .design_system
            .as_mut()
            .and_then(|system| system.sketch_containers.get_mut("textSourceLayouts"))
            .and_then(|layouts| layouts.get_mut(&node.id))
            .and_then(Value::as_object_mut)
        {
            // Admission's font fallback is derived state. Keep the raw source
            // frame while certifying against the actually editable text model.
            source.insert("signature".into(), text_layout_signature(node));
        }
    }
    for (child_id, operand_op) in flat_operand_ops {
        if let Some(child) = document.nodes.get_mut(&child_id) {
            child.boolean_operand_operation = Some(operand_op);
        }
    }
    boolean_worksets::bound(&mut document, &large_booleans)?;
    for (id, operations) in mixed_booleans {
        boolean_worksets::mixed(&mut document, &id, &operations)?;
    }
    if sketch_text_path::attach_underlying_paths(&mut document) {
        document.schema_version = document.schema_version.max(10);
    }
    let mut omitted = false;
    for node in document.nodes.values() {
        for key in [
            "sketchImportLossy",
            "sketchExportLossy",
            "sketchFlowUntranslated",
            "interopLimited",
        ] {
            let Some(value) = node.bindings.get(key) else {
                continue;
            };
            // Aggregate by feature; never emit layer names, IDs or one line per
            // node. The cap also bounds unrecognized source extension strings.
            let notes =
                serde_json::from_str::<Vec<String>>(value).unwrap_or_else(|_| vec![value.clone()]);
            for note in notes {
                let note = if note.starts_with("override-")
                    && note.ends_with("-image-ref-unresolved")
                {
                    "image override reference unresolved; source value retained".into()
                } else if note == "bitmap-image-asset-missing" {
                    "missing embedded image asset referenced by a bitmap or image fill; layer imported without image data.".into()
                } else {
                    note.chars().take(160).collect::<String>()
                };
                let warning = format!("Sketch: {note}");
                if warnings.len() < MAX_IMPORT_WARNINGS - 1 || warnings.contains(&warning) {
                    warnings.insert(warning);
                } else {
                    omitted = true;
                }
            }
        }
    }
    if document.design_system.as_ref().is_some_and(|system| {
        system
            .sketch_containers
            .contains_key("foreignSymbolsUnresolved")
            || system
                .sketch_containers
                .contains_key(foreign_sets::UNRESOLVED)
    }) {
        warnings.insert(
            "Sketch: external symbols without an embedded master remain source data.".into(),
        );
    }
    if omitted {
        warnings.insert(
            "Sketch: additional compatibility notices omitted; inspect retained source fields."
                .into(),
        );
    }
    // Turn native Sketch shared-style links into executable kernel references.
    // Keep unresolved IDs as source metadata rather than inventing definitions.
    if let Some(system) = &mut document.design_system {
        for shared in system
            .styles
            .values_mut()
            .filter(|style| style.kind == "text")
        {
            if let Ok(mut style) =
                serde_json::from_value::<crate::font::TextStyle>(shared.value.clone())
            {
                if style.font_id != "default" && !document.fonts.contains_key(&style.font_id) {
                    style.font_id = "default".into();
                }
                crate::interop_resources::replace_shared_text_style(&mut shared.value, style)?;
            }
        }
        for node in document.nodes.values_mut() {
            if let Some(raw_id) = node.style_refs.get("sketchSharedStyleID").cloned() {
                let mapped_id = system
                    .sketch_containers
                    .get("sharedStyleIds")
                    .and_then(|ids| ids.get(&raw_id))
                    .and_then(Value::as_str)
                    .unwrap_or(&raw_id);
                let resolved_id = if system.styles.contains_key(mapped_id) {
                    Some(mapped_id.to_owned())
                } else if let Some((key, _)) = system
                    .styles
                    .iter()
                    .find(|(key, _)| key.eq_ignore_ascii_case(mapped_id))
                {
                    Some(key.clone())
                } else {
                    system
                        .sketch_containers
                        .get("sketchStyleAliases")
                        .and_then(|aliases| aliases.get(&mapped_id.to_ascii_uppercase()))
                        .and_then(Value::as_str)
                        .filter(|alias| system.styles.contains_key(*alias))
                        .map(str::to_owned)
                };
                if let Some(id) = resolved_id
                    && let Some(shared) = system.styles.get(&id)
                {
                    let field = if shared.kind == "text" {
                        "textStyle"
                    } else {
                        "fills"
                    };
                    if !node.sketch_layer_style_overridden
                        && let Some(corners) = &shared.sketch_corners
                    {
                        corners.apply(node);
                    }
                    node.style_refs.insert(field.into(), id);
                } else {
                    warnings.insert(
                        "Sketch: unresolved shared style reference retained as source metadata."
                            .into(),
                    );
                }
            }
        }
    }
    // Format metadata is opaque source data, never a variable binding or a
    // shared-style property. Keep it outside the executable node contract.
    let mut metadata = Map::new();
    for node in document.nodes.values_mut() {
        let mut bindings = BTreeMap::new();
        node.bindings.retain(|key, value| {
            if key.starts_with("sketch")
                || key == crate::fig::weight::KEY
                || key == crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS
                || matches!(
                    key.as_str(),
                    "symbolID"
                        | "instanceOf"
                        | "interopLimited"
                        | "exportGroupContentsOnly"
                        | "sliceBackgroundColor"
                )
            {
                bindings.insert(key.clone(), value.clone());
                false
            } else {
                true
            }
        });
        let mut style_refs = BTreeMap::new();
        node.style_refs.retain(|key, value| {
            if key.starts_with("sketch") {
                style_refs.insert(key.clone(), value.clone());
                false
            } else {
                true
            }
        });
        if !bindings.is_empty() || !style_refs.is_empty() {
            metadata.insert(
                node.id.clone(),
                json!({"bindings":bindings,"styleRefs":style_refs}),
            );
        }
    }
    if !metadata.is_empty() {
        document
            .design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("nodeMetadata".into(), Value::Object(metadata));
        document.schema_version = document.schema_version.max(4);
    }
    swatches::admit(&mut document);
    let pin = crate::abeezee_font::pin_imported_faces(&mut document);
    for warning in pin.warnings {
        warnings.insert(warning);
    }
    if !pin.unembedded_remain {
        warnings.remove(crate::abeezee_font::UNEMBEDDED_FONT_WARNING);
    }
    let signatures: Vec<(String, Value)> = pin
        .changed
        .iter()
        .filter_map(|id| {
            document
                .nodes
                .get(id)
                .map(|node| (id.clone(), text_layout_signature(node)))
        })
        .collect();
    if let Some(layouts) = document
        .design_system
        .as_mut()
        .and_then(|system| system.sketch_containers.get_mut("textSourceLayouts"))
        .and_then(Value::as_object_mut)
    {
        for (id, signature) in signatures {
            if let Some(source) = layouts.get_mut(&id).and_then(Value::as_object_mut) {
                source.insert("signature".into(), signature);
            }
        }
    }
    // A Graphic is a static container in this model and never carries a stack.
    // Keep the Graphic — its clipping survives — and record the dropped stack
    // instead of failing the whole reopen (#5843). The archived arrangement is
    // already baked into the children's frames, exactly like the editor's own
    // Graphic conversion, which strips stacks the same way.
    for node in document.nodes.values_mut() {
        if node.graphic
            && node
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
        {
            node.layout = None;
            warnings.insert("Sketch: graphic-stack-layout-omitted".into());
        }
    }
    document.validate().map_err(Error::InvalidDocument)?;
    let warnings = warnings.into_iter().take(MAX_IMPORT_WARNINGS).collect();
    Ok(SketchImportReport {
        document,
        warnings,
        duplicate_id_repair: None,
    })
}

#[cfg(test)]
mod sketch_symbol_index_tests {
    use super::*;

    #[test]
    fn override_scope_index_and_swap_cycle_validator_match_uncached_reference() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16,
            "id": "d-sym",
            "name": "sym-test",
            "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": ["m-outer", "m-inner", "inst-1"]}],
            "nodes": {
                "m-outer": {
                    "id": "m-outer", "kind": "frame", "width": 100, "height": 50,
                    "component": {"properties": {}},
                    "children": ["grp-1", "nested-inst"]
                },
                "grp-1": {
                    "id": "grp-1", "kind": "group", "width": 80, "height": 40,
                    "children": ["leaf-txt"]
                },
                "leaf-txt": {
                    "id": "leaf-txt", "kind": "text", "width": 60, "height": 20, "text": "Hi",
                    "componentKey": "leaf-key",
                    "bindings": {"sketchLayerFromLibraryObjectID": "LIB-WIRE-001"}
                },
                "nested-inst": {
                    "id": "nested-inst", "kind": "frame", "width": 20, "height": 20,
                    "componentKey": "nested-key",
                    "instance": {"componentId": "m-inner", "overrides": {}}
                },
                "m-inner": {
                    "id": "m-inner", "kind": "frame", "width": 20, "height": 20,
                    "component": {"properties": {}},
                    "children": ["inner-leaf"]
                },
                "inner-leaf": {
                    "id": "inner-leaf", "kind": "rectangle", "width": 10, "height": 10,
                    "componentKey": "inner-key"
                },
                "inst-1": {
                    "id": "inst-1", "kind": "frame", "width": 100, "height": 50,
                    "instance": {"componentId": "m-outer", "overrides": {}}
                }
            }
        })).unwrap();
        validate_no_symbol_swap_cycles(&doc).unwrap();

        let mut scope_index = OverrideScopeIndex::default();
        for path in [
            "leaf-txt",
            "LEAF-TXT",
            "lib-wire-001",
            "nested-inst/inner-leaf",
            "missing-layer",
        ] {
            let uncached = native_override_target(&doc, "m-outer", path, None, None)
                .map(|(k, n)| (k, n.id.clone()))
                .map_err(|e| e.into_part());
            let indexed = native_override_target_indexed(
                &doc,
                "m-outer",
                path,
                None,
                None,
                Some(&mut scope_index),
            )
            .map(|(k, n)| (k, n.id.clone()))
            .map_err(|e| e.into_part());
            assert_eq!(indexed, uncached, "mismatch on path {path}");
        }

        // Cyclic swap via override must still be rejected.
        let mut cyclic = doc.clone();
        cyclic
            .nodes
            .get_mut("inst-1")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .insert(
                "nested-key".into(),
                BTreeMap::from([("swapComponent".into(), json!("m-outer"))]),
            );
        assert!(validate_no_symbol_swap_cycles(&cyclic).is_err());

        // Hidden cyclic swap (visible: false) must still be skipped (matching original).
        cyclic
            .nodes
            .get_mut("inst-1")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .get_mut("nested-key")
            .unwrap()
            .insert("visible".into(), json!(false));
        validate_no_symbol_swap_cycles(&cyclic).unwrap();
    }
}
