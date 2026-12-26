use super::*;

pub(super) const SKETCH_USER_JSON_BUDGET: usize = 1_048_576;
pub(super) const SKETCH_ASSET_IMAGE_BYTES: &str = "sketchAssetImageBytes";

pub(super) fn is_asset_image_file_reference(entry: &Value) -> bool {
    entry["_class"] == "MSJSONFileReference" && entry["_ref_class"] == "MSImageData"
}

pub(super) fn sketch_asset_image_member(entry: &Value) -> Option<std::borrow::Cow<'_, str>> {
    use std::borrow::Cow;
    let reference = entry["_ref"].as_str()?;
    let member = if reference.starts_with("images/") {
        Cow::Borrowed(reference)
    } else {
        Cow::Owned(format!("images/{reference}"))
    };
    crate::sketch::archive::safe_path(&member).then_some(member)
}

pub(super) fn retain_sketch_asset_images(
    document: &Value,
    files: &BTreeMap<String, Vec<u8>>,
    containers: &mut BTreeMap<String, Value>,
) -> Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let Some(assets) = document.pointer("/assets/images").and_then(Value::as_array) else {
        return Ok(());
    };
    let mut retained = Map::new();
    let mut remaining = crate::capacity::document_byte_limit();
    for asset in assets
        .iter()
        .filter(|entry| is_asset_image_file_reference(entry))
    {
        if let Some(member) = sketch_asset_image_member(asset)
            && !retained.contains_key(member.as_ref())
            && let Some((_, bytes)) = lookup_archive_image(files, member.as_ref())
        {
            let encoded_bytes = bytes.len().div_ceil(3).saturating_mul(4);
            remaining = remaining
                .checked_sub(encoded_bytes)
                .ok_or_else(|| archive_limit("document asset representation bytes"))?;
            retained.insert(member.into_owned(), Value::String(STANDARD.encode(bytes)));
        }
    }
    if !retained.is_empty() {
        containers.insert(SKETCH_ASSET_IMAGE_BYTES.into(), Value::Object(retained));
    }
    Ok(())
}

pub(super) fn export_sketch_asset_images(
    document: &mut Value,
    doc: &Document,
    output: &mut ExportedImages,
) -> Result<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let Some(assets) = document
        .pointer_mut("/assets/images")
        .and_then(Value::as_array_mut)
    else {
        return Ok(());
    };
    if !assets.iter().any(is_asset_image_file_reference) {
        return Ok(());
    }
    let retained = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get(SKETCH_ASSET_IMAGE_BYTES));
    let mut emitted: BTreeSet<_> = output
        .entries
        .iter()
        .map(|(path, _)| path.clone())
        .collect();
    let limits = archive_limits();
    let modeled_bytes: u64 = output
        .entries
        .iter()
        .map(|(_, bytes)| bytes.len() as u64)
        .sum();
    let mut remaining = limits.total.saturating_sub(modeled_bytes);
    for asset in std::mem::take(assets) {
        if is_asset_image_file_reference(&asset) {
            let Some(member) = sketch_asset_image_member(&asset) else {
                continue;
            };
            if !emitted.contains(member.as_ref()) {
                if let Some(encoded) = retained
                    .and_then(|files| files.get(member.as_ref()))
                    .and_then(Value::as_str)
                {
                    if encoded.len() as u64
                        > limits.entry.min(remaining).div_ceil(3).saturating_mul(4)
                    {
                        return Err(archive_limit("document asset expanded bytes"));
                    }
                    let Ok(bytes) = STANDARD.decode(encoded) else {
                        continue;
                    };
                    if bytes.len() as u64 > limits.entry {
                        return Err(archive_limit("document asset entry expanded bytes"));
                    }
                    remaining = remaining
                        .checked_sub(bytes.len() as u64)
                        .ok_or_else(|| archive_limit("document asset total expanded bytes"))?;
                    emitted.insert(member.to_string());
                    output.entries.push((member.into_owned(), bytes));
                } else {
                    // Older FD documents may hold the raw JSON inventory
                    // alone. Do not publish a reference to an absent member.
                    continue;
                }
            }
        }
        assets.push(asset);
    }
    Ok(())
}

pub(super) fn sketch_bool(value: Option<&Value>) -> Option<bool> {
    match value? {
        Value::Bool(flag) => Some(*flag),
        Value::Number(number) => match number.as_u64() {
            Some(0) => Some(false),
            Some(1) => Some(true),
            _ => None,
        },
        _ => None,
    }
}

/// In a Cocoa property list the same NSNumber can become a JSON integer
/// when Sketch re-saves the document. Only restore fields with a known
/// boolean schema. Numeric overrides, IDs and arbitrary metadata stay opaque.
pub(super) fn booleans(entry: &mut Value, keys: &[&str]) {
    for key in keys {
        if let Some(value) = entry.get_mut(*key)
            && let Some(n @ 0..=1) = value.as_u64()
        {
            *value = Value::Bool(n == 1);
        }
    }
}

pub(super) fn restore_instance_booleans(instance: &mut Value) {
    let Some(overrides) = instance.get_mut("overrides").and_then(Value::as_object_mut) else {
        return;
    };
    for fields in overrides.values_mut() {
        booleans(
            fields,
            &[
                "visible",
                "locked",
                "autoCorners",
                "constrainProportions",
                "fixedToViewport",
                "stickyScroll",
                crate::components::SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY,
            ],
        );
        for (name, keys) in [
            (
                "textStyle",
                &[
                    "italic",
                    "lineHeightAuto",
                    "wrap",
                    "isFirstLineOfList",
                    "checklistChecked",
                    "hangingPunctuation",
                    "hangingList",
                ][..],
            ),
            (
                "layout",
                &["wrap", "reverseFlow", "bordersAffectLayout", "fillRows"],
            ),
            ("sizing", &["absolute"]),
            ("constraints", &["frameScoped"]),
            ("layoutGrid", &["visible"]),
        ] {
            if let Some(entry) = fields.get_mut(name) {
                booleans(entry, keys);
            }
        }
        for (name, keys) in [
            ("textRuns", &["underline", "italic", "strikethrough"][..]),
            ("fills", &["visible"]),
            ("strokes", &["visible", "centerDashes"]),
            (
                "effects",
                &[
                    "visible",
                    "shadowKnockout",
                    crate::sketch_keys::SHADOW_OFFSET,
                    crate::sketch_keys::BACKDROP,
                    "showShadowBehindNode",
                ],
            ),
            ("layoutGrids", &["visible"]),
            ("exportSettings", &["includeBoundingBox"]),
        ] {
            if let Some(entries) = fields.get_mut(name).and_then(Value::as_array_mut) {
                for entry in entries {
                    booleans(entry, keys);
                    if name == "strokes"
                        && let Some(paint) = entry.get_mut("paint")
                    {
                        booleans(paint, &["visible"]);
                    }
                }
            }
        }
    }
}

pub(super) fn sketch_archived_field(
    layer: &Value,
    key: &str,
    keep_zero: bool,
) -> Option<(String, Value)> {
    for prefix in ["__", "_", ""] {
        let spelling = format!("{prefix}{key}");
        let Some(value) = layer.get(&spelling).filter(|value| !value.is_null()) else {
            continue;
        };
        if !keep_zero && value.as_u64() == Some(0) {
            continue;
        }
        if value.as_f64().is_some_and(|number| !number.is_finite()) {
            continue;
        }
        return Some((spelling, value.clone()));
    }
    None
}

/// Source-only layer switches, including the dormant clipping mode on a Group.
pub(super) fn sketch_layer_flags(layer: &Value) -> Map<String, Value> {
    let class = layer.get("_class").and_then(Value::as_str).unwrap_or("");
    let mut flags = Map::new();
    // Sketch retains the previous clipping mode after a Frame becomes a Group.
    // The Group still paints and picks descendants outside its stored frame.
    let behavior = layer.get("groupBehavior");
    if class == "group" && behavior.is_none_or(|value| value.as_i64() == Some(0)) {
        if let Some(value) = behavior {
            flags.insert("groupBehavior".into(), value.clone());
        }
        if let Some(code @ 0..=2) = layer["clippingBehavior"].as_i64() {
            flags.insert("clippingBehavior".into(), json!(code));
        }
    }
    if sketch_bool(layer.get("nameIsFixed")) == Some(true) {
        flags.insert("nameIsFixed".into(), json!(true));
    }
    if let Some(value) = layer
        .get("layerListExpandedType")
        .filter(|value| value.as_i64().is_some_and(|code| code != 0))
    {
        flags.insert("layerListExpandedType".into(), value.clone());
    }
    if sketch_bool(layer.get("isFixedToViewport")) == Some(true) {
        flags.insert("isFixedToViewport".into(), json!(true));
    }
    if class == "symbolMaster" && sketch_bool(layer.get("allowsOverrides")) == Some(false) {
        flags.insert("allowsOverrides".into(), json!(false));
    }
    if matches!(class, "artboard" | "symbolMaster")
        && sketch_bool(layer.get("resizesContent")) == Some(true)
    {
        flags.insert("resizesContent".into(), json!(true));
    }
    if class == "symbolInstance" {
        if let Some(scale) = layer.get("scale").filter(|value| {
            value
                .as_f64()
                .is_some_and(|scale| scale.is_finite() && scale != 1.)
        }) {
            flags.insert("scale".into(), scale.clone());
        }
        for key in ["horizontalSpacing", "verticalSpacing"] {
            if let Some(value) = layer
                .get(key)
                .filter(|value| value.as_f64().is_some_and(|number| number.is_finite()))
            {
                flags.insert(key.into(), value.clone());
            }
        }
    }
    flags
}

pub(super) const SKETCH_PADDING_SIDES: [&str; 4] =
    ["topPadding", "rightPadding", "bottomPadding", "leftPadding"];

pub(super) fn sketch_padding_value(value: &Value) -> bool {
    value
        .as_f64()
        .is_some_and(|n| (0.0..=100_000.0).contains(&n))
}

pub(super) fn sketch_padding_selection(value: &Value) -> Option<u64> {
    value.as_u64().filter(|mode| *mode <= 2)
}

pub(super) fn store_sketch_container_options(
    layer: &Value,
    node: &Node,
    flags: &mut Map<String, Value>,
) {
    if !matches!(
        layer["_class"].as_str(),
        Some("group" | "artboard" | "canvasFrame" | "frame")
    ) {
        return;
    }
    if node.kind == "frame"
        && let Some(code @ 0..=2) = layer["clippingBehavior"].as_i64()
    {
        flags.insert("clippingBehavior".into(), json!(code));
    }
    if let Some(selection) = sketch_padding_selection(&layer["paddingSelection"]) {
        flags.insert("paddingSelection".into(), json!(selection));
    }
    // Active stack padding is already authored in Layout. A freeform container
    // still owns these native values after Sketch removes the stack solver.
    if layer["groupLayout"]["_class"].as_str() != Some("MSImmutableFlexGroupLayout") {
        for key in SKETCH_PADDING_SIDES {
            if let Some(value) = layer.get(key).filter(|v| sketch_padding_value(v)) {
                flags.insert(key.into(), value.clone());
            }
        }
    }
}

pub(super) fn store_sketch_layer_flags(node: &mut Node, layer: &Value) {
    let mut flags = sketch_layer_flags(layer);
    store_sketch_container_options(layer, node, &mut flags);
    if flags.get("isFixedToViewport").and_then(Value::as_bool) == Some(true) {
        node.fixed_to_viewport = Some(true);
    }
    if flags.is_empty() {
        return;
    }
    if let Ok(raw) = serde_json::to_string(&flags) {
        node.bindings.insert("sketchLayerFlags".into(), raw);
    }
}

/// The page's single solid fill is the Sketch canvas color. Its disabled
/// value remains editable, independent of the current display background.
pub fn sketch_page_color(style: &Value, space: ColorSpace) -> Option<(bool, String)> {
    let fill = style.get("fills")?.as_array()?.first()?;
    if fill.get("fillType").and_then(Value::as_u64).unwrap_or(0) != 0 || fill.get("image").is_some()
    {
        return None;
    }
    let color = fill.get("color")?.as_object()?;
    let mut byte_aligned = true;
    for key in ["red", "green", "blue"] {
        let channel = color
            .get(key)?
            .as_f64()
            .filter(|v| (0. ..=1.).contains(v))?;
        // Sketch writes byte colors with about 15 significant digits. Do
        // not quantize genuinely fractional channels to the nearest byte.
        byte_aligned &= (channel - (255. * channel).round() / 255.).abs() <= 1e-15;
    }
    let alpha = color.get("alpha").and_then(Value::as_f64).unwrap_or(1.);
    if !(0. ..=1.).contains(&alpha) {
        return None;
    }
    let value = if byte_aligned && alpha == 1. {
        color_hex(&fill["color"])
    } else {
        sketch_css_color(&fill["color"], space, alpha)
    };
    Some((sketch_bool(fill.get("isEnabled")).unwrap_or(true), value))
}

pub(super) fn export_sketch_page_color(
    doc: &Document,
    authored: &Page,
    map: &mut Map<String, Value>,
) -> Result<()> {
    let stored = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchPageMetadata"))
        .and_then(|pages| pages.get(&authored.id))
        .and_then(|page| page.get("canvasColor"));
    // Explicit colors from other layouts and earlier documents remain
    // authoritative. The editor's legacy unconfigured backdrops are neutral.
    let neutral = ["#ffffff", "#f5f5f5", "#eeeff3"]
        .iter()
        .any(|s| authored.background.eq_ignore_ascii_case(s));
    let active = !neutral || stored.is_some_and(|color| color["enabled"].as_bool() == Some(true));
    let value = if active {
        authored.background.as_str()
    } else if let Some(value) = stored.and_then(|color| color["color"].as_str()) {
        value
    } else {
        return Ok(());
    };
    let color = hex_to_rgba(value, 1., doc.color_management.unwrap_or_default())?;
    map.insert(
        "style".into(),
        json!({"_class":"style","fills":[{
            "_class":"fill", "fillType":0, "isEnabled":active, "color":color,
        }]}),
    );
    Ok(())
}

/// Narrow source-page adapter. Use the same color-space conversion and
/// disabled-swatch rules as complete archive export.
#[cfg(not(target_arch = "wasm32"))]
pub fn sketch_page_style(doc: &Document, page: &Page) -> Result<Option<Value>> {
    let mut fields = Map::new();
    export_sketch_page_color(doc, page, &mut fields)?;
    Ok(fields.remove("style"))
}

pub(super) fn sketch_page_metadata(page: &Value) -> Map<String, Value> {
    let mut fields = sketch_layer_flags(page);
    for key in [
        "horizontalPins",
        "verticalPins",
        "horizontalSizing",
        "verticalSizing",
        "flexItem",
        "prototypeVisibility",
        "prototypeVisibilityTrigger",
    ] {
        if let Some((spelling, value)) = sketch_archived_field(page, key, false) {
            fields.insert(spelling, value);
        }
    }
    if let Some((spelling, value)) = sketch_archived_field(page, "paddingSelection", true) {
        fields.insert(spelling, value);
    }
    for key in ["layout", "grid"] {
        if let Some(value) = page.get(key).filter(|value| value.is_object()) {
            fields.insert(key.into(), value.clone());
        }
    }
    fields
}

pub(super) fn retain_sketch_document_fields(
    document: &Value,
    current_page: Option<(usize, String)>,
    containers: &mut BTreeMap<String, Value>,
) {
    if let Some((index, id)) = current_page {
        if index != 0 {
            containers.insert("currentPageIndex".into(), json!(index));
        }
        containers.insert("sketchCurrentPageId".into(), Value::String(id));
    }
    for key in ["enableLayerInteraction", "enableSliceInteraction"] {
        if let Some(value) = document.get(key).filter(|value| value.is_boolean()) {
            containers.insert(key.into(), value.clone());
        }
    }
}

pub(super) fn sketch_current_page_index(doc: &Document) -> usize {
    let Some(system) = &doc.design_system else {
        return 0;
    };
    let containers = &system.sketch_containers;
    let resolved = if let Some(id) = containers
        .get("sketchCurrentPageId")
        .and_then(Value::as_str)
    {
        doc.pages.iter().position(|page| page.id == id).unwrap_or(0)
    } else {
        containers
            .get("currentPageIndex")
            .and_then(Value::as_u64)
            .and_then(|index| usize::try_from(index).ok())
            .filter(|index| *index < doc.pages.len())
            .unwrap_or(0)
    };
    // A Figma internal canvas holds definitions only and is never shown in the
    // editor. A document that resolves to it must reopen on the first user
    // page instead of a blank canvas (#3780).
    if let Some(internal) = containers
        .get("figDocument")
        .and_then(|document| document.get("internalPages"))
        .and_then(Value::as_array)
    {
        let is_internal = |page: &crate::scene::Page| {
            internal
                .iter()
                .any(|id| id.as_str() == Some(page.id.as_str()))
        };
        if doc
            .pages
            .get(resolved)
            .is_some_and(|page| is_internal(page))
            && let Some(index) = doc.pages.iter().position(|page| !is_internal(page))
        {
            return index;
        }
    }
    resolved
}

/// Variables a prototype reference needs have no native Sketch home, so the
/// exporter writes them into our own document-level `userInfo` namespace.
/// Restore them here, before any validation, or the archive would reference
/// variables this editor cannot resolve. A malformed or oversized payload is a
/// hard error: silently skipping it would reproduce an unopenable file.
fn restore_prototype_variables(doc: &mut Document, document: &Value) -> Result<()> {
    let Some(payload) = document.pointer("/userInfo/com.futureox.design-kernel/prototypeVariables")
    else {
        return Ok(());
    };
    let Some(object) = payload.as_object() else {
        return Err(Error::MalformedJson(
            "prototypeVariables must be an object".into(),
        ));
    };
    let (Some(collections), Some(variables)) = (
        object.get("collections").and_then(Value::as_object),
        object.get("variables").and_then(Value::as_object),
    ) else {
        return Err(Error::MalformedJson(
            "prototypeVariables requires `collections` and `variables` objects".into(),
        ));
    };
    if variables.len() > 4096 || collections.len() > 128 {
        return Err(Error::Unsupported(
            "Imported prototype variable budget exceeded".into(),
        ));
    }
    let mut motion = false;
    {
        let system = doc.design_system.get_or_insert_with(Default::default);
        for (id, value) in collections {
            let collection: crate::design_system::Collection =
                serde_json::from_value(value.clone()).map_err(|e| {
                    Error::MalformedJson(format!("prototypeVariables.collections.{id}: {e}"))
                })?;
            system.collections.entry(id.clone()).or_insert(collection);
        }
        for (id, value) in variables {
            let variable: crate::design_system::Variable = serde_json::from_value(value.clone())
                .map_err(|e| {
                    Error::MalformedJson(format!("prototypeVariables.variables.{id}: {e}"))
                })?;
            motion |= matches!(variable.kind.as_str(), "timing" | "easing");
            system.variables.entry(id.clone()).or_insert(variable);
        }
    }
    if motion {
        doc.schema_version = doc.schema_version.max(36);
    }
    Ok(())
}

pub(super) fn retain_sketch_user_json(
    files: &BTreeMap<String, Vec<u8>>,
    containers: &mut BTreeMap<String, Value>,
) {
    let Some(bytes) = files
        .get("user.json")
        .filter(|bytes| bytes.len() <= SKETCH_USER_JSON_BUDGET)
    else {
        return;
    };
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    if value.as_object().is_some_and(|map| !map.is_empty()) {
        containers.insert("sketchUser".into(), value);
    }
}

pub(super) fn apply_sketch_container_options(
    layer: &mut Map<String, Value>,
    node: &Node,
    flags: &Map<String, Value>,
) {
    if !matches!(
        layer.get("_class").and_then(Value::as_str),
        Some("group" | "artboard" | "canvasFrame" | "frame")
    ) {
        return;
    }
    if node.kind == "frame"
        && let Some(code @ 0..=2) = flags.get("clippingBehavior").and_then(Value::as_i64)
        && (code != 2) == node.clip
    {
        // Default and explicit clipping are both effective on a frame. Preserve
        // the distinction until an authored change makes the source code stale.
        layer.insert("clippingBehavior".into(), json!(code));
    }
    let active = layer
        .get("groupLayout")
        .and_then(|v| v.get("_class"))
        .and_then(Value::as_str)
        == Some("MSImmutableFlexGroupLayout");
    if !active {
        for key in SKETCH_PADDING_SIDES {
            if let Some(value) = flags.get(key).filter(|v| sketch_padding_value(v)) {
                layer.insert(key.into(), value.clone());
                layer
                    .entry("groupLayout")
                    .or_insert_with(|| json!({"_class":"MSImmutableFreeformGroupLayout"}));
            }
        }
    }
    if let Some(selection) = flags
        .get("paddingSelection")
        .and_then(sketch_padding_selection)
    {
        let compatible = !active
            || node.layout.as_ref().is_some_and(|layout| {
                let [top, right, bottom, left] = layout.padding;
                selection == 2 || top == bottom && left == right && (selection == 1 || top == left)
            });
        if compatible {
            layer.insert("paddingSelection".into(), json!(selection));
        }
    }
}

pub(super) fn apply_sketch_layer_flags(layer: &mut Map<String, Value>, node: &Node) {
    let Some(raw) = node.bindings.get("sketchLayerFlags") else {
        return;
    };
    let Ok(flags) = serde_json::from_str::<Map<String, Value>>(raw) else {
        return;
    };
    apply_sketch_container_options(layer, node, &flags);
    let class = layer
        .get("_class")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if class == "group" && node.kind == "group" {
        if flags.get("groupBehavior").and_then(Value::as_i64) == Some(0) {
            layer.insert("groupBehavior".into(), json!(0));
        }
        if let Some(code @ 0..=2) = flags.get("clippingBehavior").and_then(Value::as_i64) {
            layer.insert("clippingBehavior".into(), json!(code));
        }
    }
    if flags.get("nameIsFixed").and_then(Value::as_bool) == Some(true) {
        layer.insert("nameIsFixed".into(), json!(true));
    }
    if let Some(value) = flags
        .get("layerListExpandedType")
        .filter(|value| value.as_i64().is_some_and(|code| code != 0))
    {
        layer.insert("layerListExpandedType".into(), value.clone());
    }
    // An authored schema-37 value wins. Older documents keep the flag that
    // import stored before the field existed.
    if node.fixed_to_viewport.is_none()
        && flags.get("isFixedToViewport").and_then(Value::as_bool) == Some(true)
    {
        layer.insert("isFixedToViewport".into(), json!(true));
    }
    if class == "symbolMaster"
        && flags.get("allowsOverrides").and_then(Value::as_bool) == Some(false)
    {
        layer.insert("allowsOverrides".into(), json!(false));
    }
    if matches!(class.as_str(), "artboard" | "symbolMaster")
        && flags.get("resizesContent").and_then(Value::as_bool) == Some(true)
    {
        layer.insert("resizesContent".into(), json!(true));
    }
    if class == "symbolInstance" {
        if let Some(scale) = flags
            .get("scale")
            .filter(|value| value.as_f64().is_some_and(|scale| scale.is_finite()))
        {
            layer.insert("scale".into(), scale.clone());
        }
        for key in ["horizontalSpacing", "verticalSpacing"] {
            if let Some(value) = flags
                .get(key)
                .filter(|value| value.as_f64().is_some_and(|number| number.is_finite()))
            {
                layer.insert(key.into(), value.clone());
            }
        }
    }
}

pub(super) fn overlay_sketch_page_metadata(
    doc: &Document,
    page_id: &str,
    page: &mut Map<String, Value>,
) {
    let grid_overridden = super::sketch_canvas_grids::entry(doc, page_id).is_some();
    let Some(fields) = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchPageMetadata"))
        .and_then(|pages| pages.get(page_id))
        .and_then(Value::as_object)
    else {
        return;
    };
    for (key, value) in fields {
        if matches!(
            key.as_str(),
            "_class"
                | "do_objectID"
                | "layers"
                | "name"
                | "frame"
                | "style"
                | "userInfo"
                | "canvasColor"
                | "showInExports"
        ) || (matches!(key.as_str(), "layout" | "grid")
            && (grid_overridden || page.contains_key(key)))
        {
            continue;
        }
        page.insert(key.clone(), value.clone());
    }
}

/// Sketch artboard grids → kernel layout grid (doc 21 P1-10). The archived
/// field set follows the fig2sketch `LayoutGrid`/`SimpleGrid` dataclasses
/// plus the Marina `Layout` schema names (22-sketch-json-dictionary.md §7): `layout` is the
/// column grid, `grid` the square one. Sketch stores neither the grid color
/// nor opacity in the document (app-level preferences), so imports pick the
/// reference default and both numbers round-trip through our userInfo
/// namespace instead. Fields without a kernel home are reported, not
/// silently dropped.
pub(super) fn import_layout_grid(node: &mut Node, layer: &Value, lossy: &mut Vec<String>) {
    if node.layout_grid.is_some() || !node.layout_grids.is_empty() {
        return;
    }
    let notes = |lossy: &mut Vec<String>, note: &str| {
        if !lossy.iter().any(|n| n == note) {
            lossy.push(note.into());
        }
    };
    let mut imported: Vec<crate::scene::LayoutGrid> = Vec::new();
    if let Some(lg) = layer.get("layout").filter(|g| bool_at(g, "isEnabled")) {
        let count = lg
            .get("numberOfColumns")
            .and_then(Value::as_u64)
            .or_else(|| lg.get("columnsCount").and_then(Value::as_u64))
            .unwrap_or(12)
            .clamp(1, 64) as u32;
        let row = lg
            .get("drawHorizontal")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && !lg
                .get("drawVertical")
                .and_then(Value::as_bool)
                .unwrap_or(true);
        let extent = if row { node.height } else { node.width };
        let gutter = if row {
            f64_at(lg, "gutterHeight").max(0.)
        } else {
            f64_at(lg, "gutterWidth").max(0.)
        };
        // The archived dict has a single offset field (horizontalOffset);
        // row grids ride it too — the corpus has no separate vertical name.
        let mut margin = f64_at(lg, "horizontalOffset").max(0.);
        if bool_at(lg, "guttersOutside") {
            notes(lossy, "layout-grid-gutters-outside->inside");
        }
        // Column width is derived from the extent in the kernel model; when
        // the archived fixed width disagrees, recenter the margin so the
        // derived track matches the authored one.
        if let Some(column_width) = lg
            .get("columnWidth")
            .and_then(Value::as_f64)
            .filter(|w| *w > 0.)
        {
            let span = count as f64 * column_width + (count as f64 - 1.) * gutter;
            if span <= extent && extent > 0. {
                let centered = (extent - span) / 2.;
                if (centered - margin).abs() > 1e-6 {
                    notes(lossy, "layout-grid-offset-recentered-for-columnWidth");
                }
                margin = centered;
            }
        }
        if let Some(total) = lg
            .get("totalWidth")
            .and_then(Value::as_f64)
            .filter(|t| *t > 0.)
        {
            notes(lossy, "layout-grid-totalWidth-approximated");
            let _ = total;
        }
        let draw_horizontal = lg
            .get("drawHorizontal")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let draw_vertical = lg
            .get("drawVertical")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if lg.get("drawHorizontalLines").and_then(Value::as_bool) == Some(true) {
            notes(lossy, "layout-grid-baselines-omitted");
        }
        notes(lossy, "layout-grid-color-not-in-sketch-document");
        if draw_horizontal && draw_vertical {
            let row_gutter = f64_at(lg, "gutterHeight").max(0.);
            imported.push(crate::scene::LayoutGrid {
                axis: "column".into(),
                count,
                gutter,
                margin,
                color: "#ff0000".into(),
                visible: true,
                opacity: 0.1,
                alignment: None,
                section_size: None,
            });
            let row_height = row_gutter
                * lg.get("rowHeightMultiplication")
                    .and_then(Value::as_f64)
                    .filter(|value| value.is_finite() && *value > 0.)
                    .unwrap_or(1.);
            if row_height > 0. {
                let row_count =
                    ((node.height / (row_height + row_gutter)).floor() as u32).clamp(1, 64);
                imported.push(crate::scene::LayoutGrid {
                    axis: "row".into(),
                    count: row_count,
                    gutter: row_gutter,
                    margin: 0.,
                    color: "#ff0000".into(),
                    visible: true,
                    opacity: 0.1,
                    alignment: Some("start".into()),
                    section_size: Some(row_height),
                });
            }
        } else {
            imported.push(crate::scene::LayoutGrid {
                axis: if row { "row".into() } else { "column".into() },
                count,
                gutter,
                margin,
                color: "#ff0000".into(),
                visible: true,
                opacity: 0.1,
                alignment: None,
                section_size: None,
            });
        }
    }
    if let Some(sg) = layer.get("grid").filter(|g| bool_at(g, "isEnabled")) {
        let cell = f64_at(sg, "gridSize").max(1.);
        let count = ((node.width.max(1.) / cell).floor() as u32).clamp(1, 64);
        let remainder = node.width - count as f64 * cell;
        if remainder.abs() > 1e-6 {
            notes(lossy, "simple-grid-alignment-centered");
        }
        notes(lossy, "simple-grid-thickGridTimes-omitted");
        notes(lossy, "layout-grid-color-not-in-sketch-document");
        imported.push(crate::scene::LayoutGrid {
            axis: "uniform".into(),
            count,
            gutter: 0.,
            margin: (remainder / 2.).max(0.),
            color: "#ff0000".into(),
            visible: true,
            opacity: 0.1,
            alignment: None,
            section_size: None,
        });
    }
    if imported.len() == 1 {
        node.layout_grid = Some(imported.pop().unwrap().into());
    } else if imported.len() > 1 {
        node.layout_grids = imported.into();
    }
}

/// P1-13 import: foreign symbols (MSImmutableForeignSymbol family). The
/// embedded symbolMaster copy becomes a local master node so instances
/// reference its symbolID as usual; the library origin rides node bindings
/// and the whole entry — originalMaster included — is kept verbatim for
/// re-export. Entries without an embedded copy cannot become masters; they
/// are preserved raw at the document level, never silently dropped.
pub(super) fn foreign_symbol_import(
    importer: &mut Importer,
    document: &Value,
    sketch_containers: &mut BTreeMap<String, Value>,
    sets: bool,
) {
    let (container, embedded, binding, missing) = if sets {
        (
            "foreignVariantSets",
            "variantSet",
            foreign_sets::RAW,
            foreign_sets::UNRESOLVED,
        )
    } else {
        (
            "foreignSymbols",
            "symbolMaster",
            "sketchForeignSymbolRaw",
            "foreignSymbolsUnresolved",
        )
    };
    let Some(entries) = document.get(container).and_then(Value::as_array) else {
        return;
    };
    let mut unresolved = Vec::new();
    for entry in entries {
        let Some(master) = entry.get(embedded).filter(|m| {
            m.is_object() && (!sets || m["_class"] == "group" && m["groupBehavior"] == 3)
        }) else {
            unresolved.push(entry.clone());
            continue;
        };
        let library_id = entry
            .get("libraryID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let entry_id = entry
            .get("do_objectID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let symbol_id = master
            .get("symbolID")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let copy = format!("sketch/foreign/{library_id}/{entry_id}/{symbol_id}");
        let id = importer.layer_in_library(master, false, false, Some(&copy), None);
        let mut source = entry.clone();
        if let Some(map) = source
            .get_mut("remoteToLocalIDMap")
            .and_then(Value::as_object_mut)
        {
            let mut scoped_ids = BTreeMap::new();
            let mut visited = std::collections::BTreeSet::new();
            let mut pending = vec![id.as_str()];
            while let Some(id) = pending.pop() {
                let Some(node) = importer.nodes.get(id).filter(|_| visited.insert(id)) else {
                    continue;
                };
                if let Some(wire) = node.bindings.get("sketchLayerFromLibraryObjectID") {
                    scoped_ids.insert(wire.to_ascii_uppercase(), node.id.as_str());
                }
                pending.extend(node.children.iter().map(String::as_str));
            }
            for local in map.values_mut() {
                if let Some(wire) = local.as_str().map(str::to_ascii_uppercase)
                    && let Some(mapped) = scoped_ids
                        .get(&wire)
                        .copied()
                        .or_else(|| importer.uuids.get(&wire).map(String::as_str))
                {
                    *local = json!(mapped);
                }
            }
        }
        if let Some(node) = importer.nodes.get_mut(&id) {
            node.bindings
                .insert("sketchForeignLibraryID".into(), library_id.into());
            if let Ok(raw) = serde_json::to_string(&source) {
                node.bindings.insert(binding.into(), raw);
            }
            // The library link itself is static: updates published to the
            // source library never flow into the local copy.
            node.bindings.insert(
                "interopLimited".into(),
                "sketch-foreign-symbol:library-link-static;originalMaster-preserved-raw".into(),
            );
        }
    }
    if !unresolved.is_empty() {
        sketch_containers.insert(missing.into(), Value::Array(unresolved));
    }
}

/// Import a `.sketch` bundle into the kernel document model.
///
/// Hotspot layers are admitted through a limited mapping (see the
/// `"hotspot"` arm in [`Importer::layer`]): their prototype flow payload is
/// preserved verbatim in `bindings.sketchRawLayer` and flagged via
/// `bindings.interopLimited` instead of being dropped or disguised.
// Validate both namespaces before adopting any layers or resources. Two native
// definitions must never silently overwrite one another, including aliases in
// our optional original-ID metadata and collisions across paint/text containers.
pub(super) fn validate_sketch_shared_style_ids(document: &Value) -> Result<()> {
    let aliases = document.pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds");
    let mut wire_ids = std::collections::BTreeSet::new();
    let mut resolved_ids = std::collections::BTreeSet::new();
    for container in ["layerStyles", "layerTextStyles"] {
        let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        for object in objects {
            let Some(wire) = object.get("do_objectID").and_then(Value::as_str) else {
                continue;
            };
            if !wire_ids.insert(wire) {
                return Err(Error::MalformedJson(
                    "duplicate shared style wire ID across definitions".into(),
                ));
            }
            let resolved = match aliases.and_then(|ids| ids.get(wire)) {
                Some(value) => value.as_str().filter(|id| !id.is_empty()).ok_or_else(|| {
                    Error::MalformedJson("invalid shared style original-ID mapping".into())
                })?,
                None => wire,
            };
            if !resolved_ids.insert(resolved) {
                return Err(Error::MalformedJson(
                    "duplicate resolved shared style ID across definitions".into(),
                ));
            }
        }
    }
    Ok(())
}

fn describe_sketch_entry_bytes_limit(bytes: &[u8]) -> String {
    let default_limit = crate::sketch::archive::max_entry_bytes();
    let doc_limit = crate::sketch::archive::max_document_bytes();
    if let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
        let mut worst: Option<(u64, u64)> = None;
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index_raw(i) {
                let is_doc = entry.name().ok().as_deref() == Some("document.json");
                let limit = if is_doc { doc_limit } else { default_limit };
                let size = entry.size();
                if size > limit && worst.is_none_or(|(prev, _)| size > prev) {
                    worst = Some((size, limit));
                }
            }
        }
        if let Some((actual, limit)) = worst {
            let actual_mib = (actual as f64) / (1024.0 * 1024.0);
            let limit_mib = (limit as f64) / (1024.0 * 1024.0);
            return format!(
                "Sketch archive: Limit(\"entry bytes\") — an archive entry expands to {actual_mib:.1} MiB, exceeding the {limit_mib:.0} MiB per-entry limit; use File -> Open large JSON / Sketch... to open on demand"
            );
        }
    }
    let limit_mib = (default_limit as f64) / (1024.0 * 1024.0);
    format!(
        "Sketch archive: Limit(\"entry bytes\") — an archive entry exceeds the {limit_mib:.0} MiB per-entry limit; use File -> Open large JSON / Sketch... to open on demand"
    )
}

pub(super) fn read_sketch_archive_files(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>> {
    crate::sketch::archive::read(bytes).map_err(|e| match e {
        crate::sketch::Error::Limit("entry bytes") => {
            Error::Unsupported(describe_sketch_entry_bytes_limit(bytes))
        }
        other => Error::Unsupported(other.to_string()),
    })
}

pub fn import_sketch(bytes: &[u8]) -> Result<Document> {
    let files = read_sketch_archive_files(bytes)?;
    import_sketch_files(&files)
}

fn sanitize_prototype_actions(
    actions: &mut Vec<crate::prototype::Action>,
    nodes: &crate::scene::DocumentNodes,
) -> usize {
    let mut dropped = 0;
    for action in actions.iter_mut() {
        if let Some(children) = action.then_actions.as_mut() {
            let before = children.len();
            dropped += sanitize_prototype_actions(children, nodes);
            if before > 0 && children.is_empty() {
                action.then_actions = None;
            }
        }
        if let Some(children) = action.else_actions.as_mut() {
            let before = children.len();
            dropped += sanitize_prototype_actions(children, nodes);
            if before > 0 && children.is_empty() {
                action.else_actions = None;
            }
        }
    }
    let before = actions.len();
    actions.retain(|action| {
        // Set-variable targets refer to the variable table, not the layer tree.
        action.kind == "set-variable"
            || action
                .target
                .as_deref()
                .is_none_or(|target| nodes.contains_key(target))
    });
    dropped += before - actions.len();
    dropped
}

/// Drop actions whose target layer was deleted in Sketch. A stale private
/// userInfo copy must not make import refuse the whole document.
fn sanitize_prototype_interactions(
    events: &mut Vec<crate::prototype::Interaction>,
    nodes: &crate::scene::DocumentNodes,
) -> usize {
    let mut dropped = 0;
    events.retain_mut(|event| {
        // An empty click target is the editable hotspot placeholder. Remove
        // only events emptied by the loss of their destination in Sketch.
        let removed = sanitize_prototype_actions(&mut event.actions, nodes);
        dropped += removed;
        if let Some(end) = event.end_actions.as_mut() {
            dropped += sanitize_prototype_actions(end, nodes);
            if end.is_empty() {
                event.end_actions = None;
            }
        }
        removed == 0 || !event.actions.is_empty() || event.end_actions.is_some()
    });
    dropped
}

#[derive(Clone, Copy, Default)]
pub(super) struct SketchImportRole {
    pub(super) library: bool,
    pub(super) prune_unused_fonts: bool,
}

pub(super) fn import_sketch_files(files: &BTreeMap<String, Vec<u8>>) -> Result<Document> {
    import_sketch_file_roles(files, false)
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn import_sketch_window_files(files: &BTreeMap<String, Vec<u8>>) -> Result<Document> {
    import_sketch_file_with_role(
        files,
        SketchImportRole {
            library: false,
            prune_unused_fonts: true,
        },
    )
}

pub(super) fn import_sketch_file_roles(
    files: &BTreeMap<String, Vec<u8>>,
    library: bool,
) -> Result<Document> {
    import_sketch_file_with_role(
        files,
        SketchImportRole {
            library,
            prune_unused_fonts: false,
        },
    )
}

pub(super) fn parse_sketch_archive_parts(
    files: &BTreeMap<String, Vec<u8>>,
) -> Result<(Value, Value, BTreeMap<String, Value>)> {
    let meta = if files.contains_key("meta.json") {
        json_part(files, "meta.json")?
    } else {
        Value::Object(Map::new())
    };
    let document = json_part(files, "document.json")?;
    let mut page_index: BTreeMap<String, Value> = BTreeMap::new();
    for (name, data) in files {
        if let Some(page_id) = name
            .strip_prefix("pages/")
            .and_then(|n| n.strip_suffix(".json"))
        {
            let value = serde_json::from_slice::<Value>(data)
                .map_err(|e| Error::MalformedJson(format!("{name}: {e}")))?;
            page_index.insert(page_id.into(), value);
        }
    }
    Ok((meta, document, page_index))
}

fn import_sketch_file_with_role(
    files: &BTreeMap<String, Vec<u8>>,
    role: SketchImportRole,
) -> Result<Document> {
    let (meta, document, page_index) = parse_sketch_archive_parts(files)?;

    import_sketch_parts_with_role(
        files,
        &meta,
        &document,
        &page_index,
        None,
        &Default::default(),
        role,
    )
}

// Both archive and native-source imports execute the same semantic codec.
// Parsed native windows borrow their values instead of serializing and then
// parsing the complete layer tree again.
#[cfg(test)]
pub(super) fn import_sketch_parts(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    page_index: &BTreeMap<String, Value>,
    page_references: Option<&Value>,
    source_bitmaps: &SourceBitmapRefs,
    library: bool,
) -> Result<Document> {
    import_sketch_parts_with_role(
        files,
        meta,
        document,
        page_index,
        page_references,
        source_bitmaps,
        SketchImportRole {
            library,
            prune_unused_fonts: false,
        },
    )
}

pub(super) fn import_sketch_parts_with_role(
    files: &BTreeMap<String, Vec<u8>>,
    meta: &Value,
    document: &Value,
    page_index: &BTreeMap<String, Value>,
    page_references: Option<&Value>,
    source_bitmaps: &SourceBitmapRefs,
    role: SketchImportRole,
) -> Result<Document> {
    let library = role.library;
    validate_sketch_shared_style_ids(&document)?;

    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: document
            .get("do_objectID")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(|v| sketch_id(v).to_lowercase())
            .unwrap_or_else(|| "imported-sketch".into()),
        name: meta
            .get("appVersion")
            .and_then(Value::as_str)
            .map(|v| format!("Imported from Sketch {v}"))
            .unwrap_or_else(|| "Imported from Sketch".into()),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };

    // Restore private text identities only when this archive still owns their resources.
    // Bounded source windows filter out unused embedded fonts up front and prune
    // any remaining unreferenced faces after symbol resolution.
    let font_aliases = if role.prune_unused_fonts {
        let needed =
            crate::interop_resources::collect_sketch_window_needed_fonts(document, page_index);
        crate::interop_resources::import_fonts_filtered(document, files, &mut doc, needed.as_ref())?
    } else {
        crate::interop_resources::import_fonts(document, files, &mut doc)?
    };
    // Foreign library styles carry an embedded localSharedStyle. Admit that
    // definition so a layerStyle/textStyle override can resolve by either the
    // local id or the remote id. The raw foreign container stays untouched.
    let mut style_inputs: Vec<(&str, &Value, bool, Option<&str>)> = Vec::new();
    for (container, kind) in [("layerStyles", "paint"), ("layerTextStyles", "text")] {
        if let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        {
            for object in objects {
                style_inputs.push((kind, object, false, None));
            }
        }
    }
    for (container, kind) in [
        ("foreignLayerStyles", "paint"),
        ("foreignTextStyles", "text"),
    ] {
        if let Some(entries) = document.get(container).and_then(Value::as_array) {
            for entry in entries {
                if let Some(object) = entry
                    .get("localSharedStyle")
                    .filter(|value| value.is_object())
                {
                    style_inputs.push((
                        kind,
                        object,
                        true,
                        entry.get("remoteStyleID").and_then(Value::as_str),
                    ));
                }
            }
        }
    }
    let shared_paint_sources = style_inputs
        .iter()
        .filter_map(|&(kind, object, _, _)| {
            if kind != "paint" {
                return None;
            }
            let id = object.get("do_objectID")?.as_str()?;
            let style = object.get("value").or_else(|| object.get("style"))?;
            style.is_object().then_some((id, style))
        })
        .collect();
    let mut shared_text_fonts = BTreeMap::new();
    let mut shared_text_styles = BTreeMap::new();
    for &(_, object, _, remote_id) in style_inputs.iter().filter(|(kind, ..)| *kind == "text") {
        let (Some(id), Some(style_object)) = (
            object.get("do_objectID").and_then(Value::as_str),
            object.get("value").or_else(|| object.get("style")),
        ) else {
            continue;
        };
        if let Some(attributes) = style_object
            .pointer("/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes")
        {
            shared_text_fonts.insert(id, attributes);
            if let Some(remote) = remote_id.filter(|id| !id.is_empty()) {
                shared_text_fonts.insert(remote, attributes);
            }
        }
        if let Some(attributes) = style_object.pointer("/textStyle/encodedAttributes") {
            shared_text_styles.insert(id, attributes);
            if let Some(remote) = remote_id.filter(|id| !id.is_empty()) {
                shared_text_styles.insert(remote, attributes);
            }
        }
    }
    let mut importer = Importer {
        source_bitmaps,
        image_sources: Default::default(),
        unsupported_image_assets: Default::default(),
        missing_image_assets: Default::default(),
        available_fonts: doc.fonts.keys().cloned().collect(),
        font_postscripts: doc
            .fonts
            .iter()
            .filter_map(|(id, font)| {
                font.postscript
                    .as_ref()
                    .filter(|ps| !ps.is_empty())
                    .map(|ps| (id.clone(), ps.clone()))
            })
            .collect(),
        opentype_receipt_bytes: text_features::DOCUMENT_LIMIT,
        color_space: if document.get("colorSpace").and_then(Value::as_i64) == Some(2) {
            ColorSpace::DisplayP3
        } else {
            ColorSpace::Srgb
        },
        files: &files,
        shared_paint_sources,
        shared_text_fonts,
        shared_text_styles,
        futureox_archive: meta.get("app").and_then(Value::as_str)
            == Some("com.futureox.design-kernel"),
        native_archive: matches!(
            meta.get("app").and_then(Value::as_str),
            Some("com.bohemiancoding.sketch3" | "com.bohemiancoding.sketchtool")
        ),
        ghent_symbols: meta
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|version| version >= 197),
        legacy_transparent_artboards: crate::sketch::uses_legacy_transparent_artboards(meta),
        nodes: BTreeMap::new(),
        ruler_data: Map::new(),
        identities: SketchIdentities::default(),
        uuids: BTreeMap::new(),
        flows: Vec::new(),
        native_flows: Vec::new(),
        visibility: Vec::new(),
        has_user_prototype: std::collections::HashSet::new(),
        flow_homes: Vec::new(),
    };
    // Native page order is authored data. Resolve archive identities directly;
    // originalId only renames the resulting kernel identity, never its file.
    // Third-party archives may inline `_class: "page"` objects directly inside
    // `document.pages` instead of `_ref` pointers.
    let mut ordered_owned: Vec<(String, &Value)> = Vec::new();
    if let Some(refs) = page_references
        .or_else(|| document.get("pages"))
        .and_then(Value::as_array)
    {
        for (page_idx, reference) in refs.iter().enumerate() {
            if let Some(raw_ref) = reference.get("_ref").and_then(Value::as_str) {
                let norm = raw_ref.replace('\\', "/");
                let file_id = norm
                    .trim_start_matches("./")
                    .trim_start_matches("pages/")
                    .trim_end_matches(".json");
                let page = page_index
                    .get(file_id)
                    .ok_or_else(|| Error::MissingPart(format!("pages/{file_id}.json")))?;
                ordered_owned.push((file_id.to_owned(), page));
            } else if reference.get("_class").and_then(Value::as_str) == Some("page") {
                let file_id = reference
                    .get("do_objectID")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("page-{page_idx}"));
                ordered_owned.push((file_id, reference));
            } else {
                return Err(Error::MalformedJson("page reference requires _ref".into()));
            }
        }
    }
    if ordered_owned.is_empty() {
        ordered_owned.extend(page_index.iter().map(|(id, page)| (id.clone(), page)));
    }
    let ordered: Vec<(&str, &Value)> = ordered_owned
        .iter()
        .map(|(id, page)| (id.as_str(), *page))
        .collect();

    importer.identities = SketchIdentities::new(&ordered)?;
    let ordered: Vec<_> = ordered
        .into_iter()
        .map(|(file_id, page)| {
            let kernel_id = importer
                .identities
                .resolve(page, Some(file_id))
                .unwrap_or(file_id);
            (file_id, page, kernel_id)
        })
        .collect();

    let current_page = document
        .get("currentPageIndex")
        .and_then(Value::as_u64)
        .and_then(|index| usize::try_from(index).ok())
        .and_then(|index| {
            // Native source windows project the page list. Resolve the
            // archive's index before locating that page in the projection.
            let index = if page_references.is_some() {
                let reference = document.get("pages")?.get(index)?.get("_ref")?.as_str()?;
                let file = reference
                    .trim_start_matches("pages/")
                    .trim_end_matches(".json");
                ordered
                    .iter()
                    .position(|(file_id, _, _)| *file_id == file)?
            } else {
                index
            };
            Some((index, ordered.get(index)?.2.to_owned()))
        });

    let mut page_metadata: Map<String, Value> = Map::new();
    for (file_id, page_json, kernel_id) in ordered {
        let kernel_id = kernel_id.to_owned();
        let page_name = page_json
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Page")
            .to_owned();
        let mut page_node = crate::facet::sample_node(&kernel_id, "page");
        page_node.name = page_name.clone();
        let mut children = Vec::new();
        if let Some(layers) = page_json.get("layers").and_then(Value::as_array) {
            for layer in layers {
                children.push(importer.layer(layer, false, false));
            }
        }
        page_node.children = children.clone();
        let guides = crate::sketch::rulers::import(
            &mut page_node,
            &kernel_id,
            file_id,
            page_json,
            &mut importer.ruler_data,
        );
        let mut fields = sketch_page_metadata(page_json);
        let mut background = "#ffffff".to_owned();
        if let Some((enabled, color)) = sketch_page_color(&page_json["style"], importer.color_space)
        {
            if enabled {
                background.clone_from(&color);
            }
            fields.insert(
                "canvasColor".into(),
                json!({"enabled":enabled, "color":color}),
            );
        }
        if !fields.is_empty() {
            page_metadata.insert(kernel_id.clone(), Value::Object(fields));
        }
        importer.nodes.insert(kernel_id.clone(), page_node);
        doc.pages.push(Page {
            guides,
            variable_modes: Default::default(),
            id: kernel_id,
            name: page_name,
            children,
            background,
        });
    }
    // P0-4: color space (document.json colorSpace: 0 unmanaged, 1 sRGB, 2 P3).
    // Sketch composites in the encoded document space. Treating colorSpace 1 as
    // linear management blends a 50% dark fill on white to about
    // RGB(190,190,189) instead of Sketch's encoded RGB(150,150,148). Only an
    // archive this editor marked `linearSrgbComposite` restores linear sRGB.
    let mut sketch_encoded_srgb = false;
    match document.get("colorSpace").and_then(Value::as_i64) {
        Some(1) => {
            let linear = document
                .pointer("/userInfo/com.futureox.design-kernel/linearSrgbComposite")
                .and_then(Value::as_bool)
                == Some(true);
            if linear {
                doc.color_management = Some(crate::color::ColorSettings::default());
            } else {
                sketch_encoded_srgb = true;
            }
        }
        Some(2) => {
            let linear = document
                .pointer("/userInfo/com.futureox.design-kernel/linearDisplayP3Composite")
                .and_then(Value::as_bool)
                == Some(true);
            doc.color_management = Some(crate::color::ColorSettings {
                document_space: crate::color::ColorSpace::DisplayP3,
                compositing_space: (!linear).then_some(crate::color::ColorSpace::DisplayP3),
                ..Default::default()
            });
        }
        _ => {}
    }
    // P1-6: shared style containers → design system styles
    let mut styles = BTreeMap::new();
    let mut style_fidelity: BTreeMap<String, Value> = BTreeMap::new();
    let mut shared_style_fades: BTreeMap<String, Value> = BTreeMap::new();
    let mut shared_style_context: BTreeMap<String, Value> = BTreeMap::new();
    let mut style_aliases: Map<String, Value> = Map::new();
    for (kind, object, foreign, remote_id) in style_inputs {
        let Some(style_id) = object.get("do_objectID").and_then(Value::as_str) else {
            continue;
        };
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let style_id = document
            .pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds")
            .and_then(|ids| ids.get(style_id))
            .and_then(Value::as_str)
            .unwrap_or(style_id);
        let style_object = object
            .get("value")
            .or_else(|| object.get("style"))
            .cloned()
            .unwrap_or(Value::Null);
        // Full Sketch layer styles carry borders/shadows next to their
        // fills (22-sketch-json-dictionary.md §6); they survive as paint-style parts.
        let mut strokes = Vec::new();
        let mut effects = Vec::new();
        let mut style_lossy: Vec<String> = Vec::new();
        if kind == "paint" && !style_object.is_null() {
            strokes = importer.strokes(&style_object, [1., 1.], &mut style_lossy);
            restore_stroke_model(object, &style_object, &mut strokes);
            effects = restored_effect_model(object, &style_object)
                .unwrap_or_else(|| importer.effects(&style_object, true, None, false));
            for blur in sketch_blurs(&style_object)
                .into_iter()
                .filter(|blur| sketch_blur_enabled(blur))
            {
                if let Some(note) = sketch_progressive_note(blur, None) {
                    style_lossy.push(note.into());
                }
            }
        }
        let value = match kind {
                // paint styles archive their fills; stroke-only and shadow-only
                // shared styles (fills omitted or empty) stay admitted as [] so
                // layer/symbol references do not fail.
                "paint" => if style_object.is_object() {
                    let fills = style_object
                        .get("fills")
                        .and_then(Value::as_array)
                        .map(|fills| {
                            fills
                                .iter()
                                .filter_map(|f| importer.paint_part(f, 1., "normal", [1., 1.], false))
                                .filter_map(|p| crate::design_system::shared_paint_value(&p).ok())
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    Value::Array(fills)
                } else {
                    Value::Null
                },
                // text styles keep their paragraph basics, decorations, case, and alignment
                _ => style_object.get("textStyle").unwrap_or(&style_object)
                    .get("encodedAttributes")
                    .map(|attrs| {
                        let para = attrs
                            .get("textStyleBasicParagraphStyle")
                            .or_else(|| attrs.get("paragraphStyle"))
                            .cloned()
                            .unwrap_or(Value::Null);
                        let font_size = attrs.pointer("/MSAttributedStringFontAttribute/attributes/size")
                            .and_then(Value::as_f64).filter(|size| (1. ..=4096.).contains(size));
                        let font_id_str = attrs
                            .pointer("/MSAttributedStringFontAttribute/attributes/name")
                            .and_then(Value::as_str)
                            .unwrap_or("default");
                        // Sketch weight coordinates are explicit; a fixed PostScript face
                        // name (e.g. HelveticaNeue-Bold) never implies a variable wght axis,
                        // matching text layer import and avoiding spurious wght variations.
                        let explicit_weight = attrs
                            .pointer("/MSAttributedStringFontAttribute/attributes/variation/2003265652")
                            .and_then(Value::as_f64)
                            .filter(|w| w.is_finite())
                            .map(|w| w.clamp(1., 1000.));
                        let mut style = json!({
                            "fontId": font_id_str,
                            "weight": explicit_weight.unwrap_or(400.),
                            "letterSpacing": attrs.get("kerning").and_then(Value::as_f64).unwrap_or(0.),
                            "paragraphSpacing": para.get("paragraphSpacing").and_then(Value::as_f64).unwrap_or(0.),
                            "paragraphIndent": para.get("firstLineHeadIndent").and_then(Value::as_f64).unwrap_or(0.),
                            "align": alignment_from_code(
                                para.get("alignment").and_then(Value::as_i64).unwrap_or(0)),
                            "wrap": false
                        });
                        if crate::fig::style_italic(font_id_str)
                            || style_object
                                .pointer("/textStyle/italic")
                                .and_then(Value::as_bool)
                                == Some(true)
                        {
                            style["italic"] = json!(true);
                        }
                        if let Some(settings) = attrs.pointer(
                            "/MSAttributedStringFontAttribute/attributes/featureSettings",
                        ) {
                            match text_features::parse_style_features(Some(settings)) {
                                Some(features) if !features.is_empty() => {
                                    style["features"] = json!(features);
                                }
                                Some(_) => {}
                                None => style_lossy.push("shared-text-featureSettings-unreadable".into()),
                            }
                        }
                        super::sketch_text_lists::apply_native_list_to_shared_style_json(
                            &para,
                            &mut style,
                        );
                        for flag in ["includeColor", "includeAlignment"] {
                            if object
                                .get(flag)
                                .or_else(|| style_object.get(flag))
                                .or_else(|| style_object.pointer(&format!("/textStyle/{flag}")))
                                .and_then(Value::as_bool)
                                == Some(false)
                            {
                                style[flag] = json!(false);
                            }
                        }
                        if let Some(size) = font_size {
                            style["fontSize"] = json!(size);
                        }
                        let line_px = para.get("minimumLineHeight")
                            .and_then(Value::as_f64)
                            .filter(|n| (0.1 ..= 40960.).contains(n))
                            .or_else(|| para.get("maximumLineHeight")
                                .and_then(Value::as_f64)
                                .filter(|n| (0.1 ..= 40960.).contains(n)));
                        let line_mult = para.get("lineHeightMultiple")
                            .and_then(Value::as_f64)
                            .filter(|m| m.is_finite() && *m > 0.);
                        if let Some(px) = line_px {
                            style["lineHeightPixels"] = json!(px);
                            style["lineHeight"] = json!((px / font_size.unwrap_or(16.)).clamp(0.1, 10.));
                        } else if let Some(mult) = line_mult {
                            style["lineHeight"] = json!(mult.clamp(0.1, 10.));
                            style["lineHeightAuto"] = json!(false);
                        } else {
                            style["lineHeight"] = json!(1.35);
                            style["lineHeightAuto"] = json!(true);
                        }
                        if attrs.get("underlineStyle").and_then(Value::as_i64).unwrap_or(0) > 0 {
                            style["underline"] = json!(true);
                        }
                        if attrs.get("strikethroughStyle").and_then(Value::as_i64).unwrap_or(0) > 0 {
                            style["strikethrough"] = json!(true);
                        }
                        match attrs.get("MSAttributedStringTextTransformAttribute").and_then(Value::as_i64) {
                            Some(1) => { style["textCase"] = json!("upper"); }
                            Some(2) => { style["textCase"] = json!("lower"); }
                            _ => {}
                        }
                        let vertical = style_object
                            .get("textStyle")
                            .and_then(|ts| ts.get("verticalAlignment"))
                            .or_else(|| attrs.get("textStyleVerticalAlignmentKey"))
                            .and_then(Value::as_i64);
                        match vertical {
                            Some(1) => { style["verticalAlign"] = json!("center"); }
                            Some(2) => { style["verticalAlign"] = json!("bottom"); }
                            _ => {}
                        }
                        if let Some(axes) = sketch_font_axes(
                            attrs.pointer("/MSAttributedStringFontAttribute/attributes/variation"), &mut style_lossy)
                        {
                            style["variations"] = json!(axes);
                        }
                        if let Some(ink) = attrs.get("MSAttributedStringColorAttribute") {
                            style["color"] = json!(gradient_stop_color(ink, importer.color_space));
                        }
                        style
                    })
                    .unwrap_or(Value::Null),
            };
        if value.is_null() {
            continue;
        }
        // P0-4 container side: adaptable color / swatchID slots inside
        // the shared style definition, plus its updatableColors marker,
        // keyed by style id so export can splice them back.
        let mut fidelity: Vec<(String, String)> = Vec::new();
        adaptable_collect_style(&style_object, &mut fidelity);
        if let Some(updatable) = style_object.get("updatableColors") {
            fidelity.push((
                "updatableColors".into(),
                serde_json::to_string(updatable).unwrap_or_default(),
            ));
        }
        if !style_lossy.is_empty() {
            // Shared styles have no node bindings; marker degradations
            // ride the fidelity map so export round-trips stay honest.
            fidelity.push((
                "importLossy".into(),
                serde_json::to_string(&style_lossy).unwrap_or_default(),
            ));
        }
        let mut colors = Map::new();
        let mut swatches = Map::new();
        let mut entry = Map::new();
        if let Some(description) = object["userDescription"].as_str() {
            entry.insert("userDescription".into(), json!(description));
        }
        if let Some(fade) = sketch_fade(&style_object) {
            // Store the editable kernel Sketch Fade model so the inspector and
            // the exporter share one representation (`sharedStyleFades`).
            let value = crate::sketch_fade::Fade::read(&fade)
                .and_then(|model| serde_json::to_value(model.as_ref()).ok())
                .unwrap_or(fade);
            shared_style_fades.insert(style_id.to_string(), value);
        }
        if kind == "paint" && style_object.get("contextSettings").is_some() {
            let (opacity, blend) = blend_of(&style_object);
            shared_style_context.insert(
                style_id.to_string(),
                json!({"opacity": opacity.clamp(0., 1.), "blend": blend}),
            );
        }
        for (key, raw) in fidelity {
            if key == "updatableColors" || key == "importLossy" {
                entry.insert(key, serde_json::from_str(&raw).unwrap_or(Value::Null));
            } else if let Some(slot) = key.strip_prefix("sketchAdaptableColor.") {
                colors.insert(
                    slot.into(),
                    serde_json::from_str(&raw).unwrap_or(Value::Null),
                );
            } else if let Some(slot) = key.strip_prefix("sketchSwatchID.") {
                swatches.insert(slot.into(), Value::String(raw));
            }
        }
        if !colors.is_empty() {
            entry.insert("colors".into(), Value::Object(colors));
        }
        if !swatches.is_empty() {
            entry.insert("swatchID".into(), Value::Object(swatches));
        }
        // Every shared style keeps the admitted paint/text model, including
        // styles with no adaptable-color payload. Export uses it to notice
        // an edit without rewriting an unchanged foreign definition.
        let sketch_corners = if kind == "paint" {
            shared_corners::read(&style_object, &mut entry)
        } else {
            None
        };
        entry.insert(
            "model".into(),
            json!({"value":value,"strokes":strokes,"effects":effects}),
        );
        style_fidelity.insert(style_id.to_string(), Value::Object(entry));
        let admitted = crate::design_system::SharedStyle {
            hidden_from_publishing: false,
            sketch_corners,
            name,
            kind: kind.into(),
            value,
            strokes,
            effects,
            bindings: Default::default(),
        };
        if let Some(existing) = styles.get(style_id) {
            if existing != &admitted {
                return Err(Error::MalformedJson(format!(
                    "duplicate shared style ID {style_id}"
                )));
            }
        } else {
            styles.insert(style_id.to_string(), admitted);
        }
        if foreign && let Some(remote) = remote_id.filter(|id| !id.is_empty()) {
            let alias = remote.to_ascii_uppercase();
            if let Some(previous) = style_aliases.get(&alias)
                && previous != &json!(style_id)
            {
                return Err(Error::MalformedJson(format!(
                    "duplicate shared style alias {remote}"
                )));
            }
            style_aliases.insert(alias, json!(style_id));
        }
    }
    // P1-13: document-level containers without a kernel-native home
    // (design_system has no swatch concept) ride the raw container store;
    // the shared-style fidelity map joins them under a fixed key.
    let mut sketch_containers: BTreeMap<String, Value> = BTreeMap::new();
    if sketch_encoded_srgb {
        sketch_containers.insert(crate::sketch_keys::DOCUMENT_COLOR_SPACE.into(), json!(1));
    }
    if let Some(ids) = document.pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds") {
        sketch_containers.insert("sharedStyleIds".into(), ids.clone());
    }
    super::sketch_canvas_grids::restore(document, &mut sketch_containers);
    let mut imported_sketch_datasets: crate::sketch_data::Catalog = BTreeMap::new();
    if let Some(datasets) = document
        .pointer("/userInfo/com.futureox.design-kernel/sketchDatasets")
        .and_then(Value::as_array)
    {
        for entry in datasets {
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| Error::MalformedJson("Sketch Data dataset has no id".into()))?;
            if imported_sketch_datasets.contains_key(id) {
                return Err(Error::MalformedJson(format!(
                    "duplicate Sketch Data dataset {id}"
                )));
            }
            let dataset = serde_json::from_value::<crate::sketch_data::Dataset>(entry.clone())
                .map_err(|e| Error::MalformedJson(e.to_string()))?;
            imported_sketch_datasets.insert(id.to_string(), std::sync::Arc::new(dataset));
        }
    }
    if !style_aliases.is_empty() {
        sketch_containers.insert("sketchStyleAliases".into(), Value::Object(style_aliases));
    }
    for key in [
        "assets",
        "sharedSwatches",
        "foreignLayerStyles",
        "foreignTextStyles",
        "foreignSwatches",
        "foreignStyles",
        "libraries",
        "perDocumentLibraries",
        "sketchCheckedLibraries",
    ] {
        if let Some(value) = document.get(key).filter(|v| !v.is_null()) {
            // Every document.json carries a default (empty) assets
            // collection; keep it only when it actually holds content so
            // ordinary round-trips do not grow a redundant container.
            let meaningful = key != "assets"
                || value.as_object().is_some_and(|map| {
                    map.values().any(|v| {
                        v.as_array().is_some_and(|a| !a.is_empty())
                            || v.as_object().is_some_and(|o| !o.is_empty())
                    })
                });
            if meaningful {
                sketch_containers.insert(key.to_string(), value.clone());
            }
        }
    }
    retain_sketch_asset_images(document, files, &mut sketch_containers)?;
    if !style_fidelity.is_empty() {
        sketch_containers.insert(
            "sharedStyleFidelity".into(),
            serde_json::to_value(&style_fidelity).unwrap_or(Value::Null),
        );
    }
    if !shared_style_fades.is_empty() {
        sketch_containers.insert(
            "sharedStyleFades".into(),
            serde_json::to_value(&shared_style_fades).unwrap_or(Value::Null),
        );
    }
    if !shared_style_context.is_empty() {
        sketch_containers.insert(
            "sharedStyleContext".into(),
            serde_json::to_value(&shared_style_context).unwrap_or(Value::Null),
        );
    }
    // P1-13: foreign symbols — the embedded symbolMaster copy becomes a
    // local master node (instances reference its symbolID as usual).
    foreign_symbol_import(&mut importer, &document, &mut sketch_containers, false);
    foreign_symbol_import(&mut importer, &document, &mut sketch_containers, true);
    if importer.missing_image_assets.get() {
        sketch_containers.insert(SKETCH_MISSING_IMAGE_ASSETS.into(), Value::Bool(true));
    }
    if !importer.ruler_data.is_empty() {
        sketch_containers.insert("rulerData".into(), Value::Object(importer.ruler_data));
    }
    let unsupported_images: Vec<Value> = importer
        .unsupported_image_assets
        .borrow()
        .iter()
        .map(|code| Value::String((*code).to_owned()))
        .collect();
    if !unsupported_images.is_empty() {
        sketch_containers.insert(
            "sketchUnsupportedImageAssets".into(),
            Value::Array(unsupported_images),
        );
    }
    if !page_metadata.is_empty() {
        sketch_containers.insert("sketchPageMetadata".into(), Value::Object(page_metadata));
    }
    retain_sketch_document_fields(document, current_page, &mut sketch_containers);
    retain_sketch_user_json(files, &mut sketch_containers);
    // Embedded library definitions need an owned graph root before editable
    // admission. They remain native foreign resources when exported.
    let owned: std::collections::BTreeSet<&str> = doc
        .pages
        .iter()
        .flat_map(|p| p.children.iter().map(String::as_str))
        .chain(
            importer
                .nodes
                .values()
                .flat_map(|n| n.children.iter().map(String::as_str)),
        )
        .collect();
    let foreign_roots: Vec<String> = importer
        .nodes
        .values()
        .filter(|n| {
            n.bindings.contains_key("sketchForeignLibraryID") && !owned.contains(n.id.as_str())
        })
        .map(|n| n.id.clone())
        .collect();
    if !foreign_roots.is_empty() {
        let mut id = sketch_id(&format!("{}-foreign-symbols", doc.id));
        let mut suffix = 0usize;
        while doc.pages.iter().any(|p| p.id.eq_ignore_ascii_case(&id))
            || importer.nodes.contains_key(&id)
        {
            suffix += 1;
            id = sketch_id(&format!("{}-foreign-symbols-{suffix}", doc.id));
        }
        sketch_containers.insert(
            foreign_sets::AUXILIARY_PAGES.into(),
            json!({&id:"Library Symbols"}),
        );
        doc.pages.push(Page {
            id,
            name: "Library Symbols".into(),
            children: foreign_roots,
            background: "#ffffff".into(),
            guides: vec![],
            variable_modes: Default::default(),
        });
    }

    let mut sketch_datasets = imported_sketch_datasets;
    if let Some(font_metadata) = doc.design_system.take() {
        sketch_datasets.extend(font_metadata.sketch_datasets.clone());
        sketch_containers.extend(font_metadata.sketch_containers);
    }
    if !styles.is_empty() || !sketch_containers.is_empty() || !sketch_datasets.is_empty() {
        doc.design_system = Some(crate::design_system::DesignSystem {
            styles,
            sketch_containers,
            sketch_datasets,
            ..Default::default()
        });
    }
    // Prototype flows → interactions (doc 21 P2-11). Destinations address the
    // archived do_objectID; the uuid map built during layer import restores
    // the kernel id. Unmappable fields are reported on the node, not dropped.
    doc.nodes = importer.nodes.into();
    for (uuid, id) in &importer.uuids {
        if !id.eq_ignore_ascii_case(uuid)
            && !sketch_id(id).eq_ignore_ascii_case(uuid)
            && sketch_id(uuid).eq_ignore_ascii_case(uuid)
            && let Some(node) = doc.nodes.get_mut(id)
        {
            node.bindings
                .entry(crate::sketch_keys::INSTALLED_WIRE_ID.into())
                .or_insert_with(|| uuid.clone());
        }
    }
    crate::interop_resources::remap_fonts(&font_aliases, &mut doc)?;
    let mut text_layouts = Map::new();
    for node in doc.nodes.values_mut() {
        if let Some(frame) = node.bindings.remove("sketchSourceTextFrameRaw") {
            text_layouts.insert(node.id.clone(), json!({
                "frame":serde_json::from_str::<Value>(&frame).map_err(|e| Error::MalformedJson(e.to_string()))?,
                "signature":text_layout_signature(node), "width":node.width,
                "height":node.height,"transform":node.transform
            }));
        }
    }
    if !text_layouts.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("textSourceLayouts".into(), Value::Object(text_layouts));
    }
    let mut interactions: BTreeMap<String, Vec<crate::prototype::Interaction>> = BTreeMap::new();
    let overlay_frames: std::collections::BTreeSet<_> = doc
        .nodes
        .values()
        .filter(|node| node.bindings.contains_key("sketchOverlay"))
        .map(|node| node.id.clone())
        .collect();
    let native_flows: BTreeMap<&str, &Value> = importer
        .native_flows
        .iter()
        .map(|(id, flow)| (id.as_str(), flow))
        .collect();
    for (node_id, payload) in &importer.flows {
        if !doc.nodes.contains_key(node_id) {
            continue;
        }
        let mut fallback_native: Option<&Value> = None;
        if importer.has_user_prototype.contains(node_id) {
            // userInfo payload is authoritative; the native flow dict that
            // rode alongside it is the subset we exported, so skip it unless
            // sanitizing dangling targets removes every private action.
            match serde_json::from_value::<Vec<crate::prototype::Interaction>>(payload.clone()) {
                Ok(mut events) => {
                    let dropped = sanitize_prototype_interactions(&mut events, &doc.nodes);
                    let had_actions = payload.as_array().is_some_and(|items| {
                        items.iter().any(|item| {
                            item.get("actions")
                                .and_then(Value::as_array)
                                .is_some_and(|actions| !actions.is_empty())
                        })
                    });
                    if dropped > 0 {
                        if events.is_empty()
                            && had_actions
                            && let Some(native) = native_flows.get(node_id.as_str())
                        {
                            fallback_native = Some(*native);
                        } else {
                            if let Some(node) = doc.nodes.get_mut(node_id) {
                                node.bindings.insert(
                                    crate::sketch_keys::FLOW_UNTRANSLATED.into(),
                                    "prototypeInteractions-dangling-target-dropped".into(),
                                );
                            }
                            interactions.insert(node_id.clone(), events);
                            continue;
                        }
                    } else {
                        interactions.insert(node_id.clone(), events);
                        continue;
                    }
                }
                Err(_) => {
                    if let Some(node) = doc.nodes.get_mut(node_id) {
                        node.bindings.insert(
                            crate::sketch_keys::FLOW_UNTRANSLATED.into(),
                            "prototypeInteractions-payload-unreadable".into(),
                        );
                    }
                    continue;
                }
            }
        }
        let payload = fallback_native.unwrap_or(payload);
        let mut notes: Vec<String> = Vec::new();
        let back = payload.get("destinationArtboardID").and_then(Value::as_str) == Some("back");
        let automatic =
            payload.get("destinationArtboardID").and_then(Value::as_str) == Some("automatic");
        let destination = payload
            .get("destinationArtboardID")
            .and_then(Value::as_str)
            .map(str::to_ascii_uppercase)
            .and_then(|uuid| importer.uuids.get(&uuid).cloned());
        if !back
            && !automatic
            && destination.is_none()
            && payload
                .get("destinationArtboardID")
                .and_then(Value::as_str)
                .is_some()
        {
            notes.push("flow-destination-unresolved".into());
        }
        if let Some(action_type) = payload.get("actionType").and_then(Value::as_i64)
            && action_type != 2
        {
            notes.push(format!("flow-actionType={action_type}"));
        }
        if payload
            .get("overlayRelativePosition")
            .is_some_and(|v| !v.is_null() && v != false)
        {
            notes.push("flow-overlayRelativePosition-unmapped".into());
        }
        let settings = &payload["overlaySettings"];
        let has_placement = sketch_overlay_placement(settings);
        // Modern Sketch marks the destination artboard with `presentationStyle: 1`
        // (`overlay_frames`) and only attaches `flow.overlaySettings` when the wire
        // overrides placement; legacy files may mark the wire with `overlaySettings`.
        let destination_is_overlay = destination
            .as_ref()
            .is_some_and(|id| overlay_frames.contains(id));
        let overlay = !back && !automatic && (destination_is_overlay || !settings.is_null());
        if !settings.is_null() && !has_placement {
            notes.push("flow-overlaySettings-position-unmapped".into());
        }
        let modern_duration = payload.get("duration").and_then(Value::as_f64);
        let duration_ms = modern_duration
            .or_else(|| {
                payload
                    .get("transition")
                    .and_then(|t| t.get("duration"))
                    .and_then(Value::as_f64)
            })
            .map(|seconds| (seconds * 1000.).round().clamp(0., 10000.) as u32)
            .unwrap_or(0);
        // Older links store duration inside MSTransition. Their explicit
        // animation still takes precedence over reversing the incoming link.
        let animation = payload.get("animationType").and_then(Value::as_i64);
        let transition_style = if (back && animation.is_none() && modern_duration.is_none())
            || (overlay && animation.is_none())
        {
            None
        } else {
            match animation.unwrap_or(-1) {
                -1 => Some("none".into()),
                0 => Some("slide-right".into()),
                1 => Some("slide-left".into()),
                2 => Some("slide-bottom".into()),
                3 => Some("slide-top".into()),
                4 => Some("dissolve".into()),
                5 if !overlay => None,
                5 => {
                    notes.push("flow-overlay-animation-unmapped".into());
                    None
                }
                other => {
                    notes.push(format!("flow-animationType={other}"));
                    None
                }
            }
        };
        let animated_transition = transition_style
            .as_deref()
            .is_some_and(|style| style != "none")
            || animation == Some(5);
        let duration_ms = if modern_duration.is_none() && duration_ms == 0 && animated_transition {
            300
        } else {
            duration_ms
        };
        let trigger = match payload.get("interactionTrigger").and_then(Value::as_i64) {
            None | Some(1) => "click",
            Some(2) => "hover",
            Some(4) => "mouse-down",
            Some(code) => {
                notes.push(format!("flow-interactionTrigger={code}"));
                "click"
            }
        };
        let easing_curve = match payload.get("animationTiming").and_then(Value::as_i64) {
            None => None,
            Some(0) => Some("linear".into()),
            Some(1) => Some("ease-in".into()),
            Some(2) => Some("ease-out".into()),
            Some(3) => Some("ease-in-out".into()),
            Some(4) => Some("cubic-bezier(0.36, 0, 0.66, -0.56)".into()),
            Some(5) => Some("cubic-bezier(0.34, 1.56, 0.64, 1)".into()),
            Some(6) => Some("cubic-bezier(0.68, -0.6, 0.32, 1.6)".into()),
            Some(code) => {
                notes.push(format!("flow-animationTiming={code}"));
                None
            }
        };
        if destination.is_some() || back || automatic {
            if let Some(node) = doc.nodes.get_mut(node_id) {
                node.bindings
                    .insert(crate::sketch_keys::FLOW_MODELED.into(), "true".into());
            }
            interactions
                .entry(node_id.clone())
                .or_default()
                .push(crate::prototype::Interaction {
                    trigger: trigger.into(),
                    actions: vec![crate::prototype::Action {
                        kind: if back {
                            "back"
                        } else if overlay {
                            "overlay"
                        } else {
                            "navigate"
                        }
                        .into(),
                        target: if automatic {
                            Some(node_id.clone())
                        } else {
                            destination
                        },
                        transition_style,
                        transition_preserve_scroll: payload
                            .get("maintainScrollPosition")
                            .and_then(Value::as_bool),
                        value: automatic.then(|| json!("sketch-auto-link-right")),
                        duration_ms,
                        easing_curve,
                        overlay_position: None,
                        ..Default::default()
                    }],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                });
        }
        if !notes.is_empty()
            && let Some(node) = doc.nodes.get_mut(node_id)
        {
            node.bindings.insert(
                crate::sketch_keys::FLOW_UNTRANSLATED.into(),
                serde_json::to_string(&notes).unwrap_or_default(),
            );
        }
    }
    for (id, mode, mask) in &importer.visibility {
        if !doc.nodes.contains_key(id) {
            continue;
        }
        let value = match mode {
            1 => "show",
            2 => "hide",
            _ => "toggle",
        };
        for (bit, trigger) in [(1, "click"), (2, "while-hovering"), (4, "while-pressing")] {
            if mask & bit == 0 {
                continue;
            }
            interactions
                .entry(id.clone())
                .or_default()
                .push(crate::prototype::Interaction {
                    trigger: trigger.into(),
                    actions: vec![crate::prototype::Action {
                        kind: "set-visibility".into(),
                        target: Some(id.clone()),
                        value: Some(json!(value)),
                        ..Default::default()
                    }],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                });
        }
    }
    let mut prototype = start_points::read(&doc, document, &importer.flow_homes);
    if !interactions.is_empty() || prototype.default_start().is_some() {
        prototype.interactions = interactions;
        doc.prototype = Some(prototype);
    }
    restore_prototype_variables(&mut doc, document)?;
    // honest serialization version, mirroring the fig importer gates: the
    // newly imported constraints/layouts/components/text styles need 4+,
    // stroke markers 8, slices 10
    let mut version = doc.schema_version.max(1);
    if doc.prototype.as_ref().is_some_and(|p| {
        p.interactions
            .values()
            .flatten()
            .flat_map(|e| &e.actions)
            .any(|a| a.easing_curve.is_some())
    }) {
        version = version.max(12);
    }
    if doc.nodes.values().any(|n| {
        n.effects
            .iter()
            .any(|e| e.glass.is_some() || e.texture.is_some())
    }) {
        version = version.max(5);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.effects.iter().any(|e| e.noise.is_some()))
    {
        version = version.max(13);
    }
    if doc.color_management.is_some() {
        version = version.max(3);
    }
    if doc.design_system.is_some() {
        // design systems (shared styles, swatch/foreign containers) need 4+
        version = version.max(4);
    }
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
    if let Some(proto) = &doc.prototype {
        version = version.max(crate::fig_prototype::prototype_schema_floor(proto));
    }
    if crate::stroke::has_markers(&doc) || doc.nodes.values().any(|n| !n.export_settings.is_empty())
    {
        version = version.max(8);
    }
    if doc.nodes.values().any(|n| {
        n.arc.is_some()
            || n.corner_radius != 0.
            || n.constrain_proportions
            || n.target_aspect_ratio.is_some()
    }) {
        version = version.max(7);
    }
    if doc.nodes.values().any(|n| {
        n.kind == "slice"
            || n.export_settings
                .iter()
                .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
    }) {
        version = version.max(10);
    }
    // layout grids and shared-style strokes/effects are schema-12 facets
    if doc.nodes.values().any(|n| {
        n.layout_grid.is_some() || !n.layout_grids.is_empty() || n.prototype_overflow.is_some()
    }) || doc.design_system.as_ref().is_some_and(|s| {
        s.styles
            .values()
            .any(|st| !st.strokes.is_empty() || !st.effects.is_empty())
    }) {
        version = version.max(12);
    }
    // ruler guides (scene.rs validate_guides) and pattern tiling
    // (Paint.tile) gate on schema 11 / 14 respectively
    if doc.pages.iter().any(|p| !p.guides.is_empty())
        || doc.nodes.values().any(|n| !n.guides.is_empty())
    {
        version = version.max(11);
    }
    if doc.nodes.values().any(|n| {
        n.fills.iter().any(|p| p.tile.is_some()) || n.strokes.iter().any(|s| s.paint.tile.is_some())
    }) {
        version = version.max(14);
    }
    if doc.nodes.values().any(|node| {
        node.effects
            .iter()
            .any(|effect| effect.gradient_blur.is_some())
    }) {
        version = version.max(9);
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
            || n.repeat.is_some()
    }) || doc.design_system.as_ref().is_some_and(|s| {
        s.styles.values().any(|st| {
            st.kind == "text"
                && st
                    .value
                    .get("textCase")
                    .and_then(Value::as_str)
                    .is_some_and(|c| c != "original")
        })
    }) {
        version = version.max(15);
    }
    if doc.nodes.values().any(|n| {
        n.boolean_operation
            .is_some_and(|op| op.compound_rule().is_some())
            || n.vector_geometry.is_some()
    }) {
        version = version.max(16);
    }
    if doc.requires_schema17() {
        version = version.max(17);
    }
    if doc.requires_schema18() {
        version = version.max(18);
    }
    if doc.requires_schema20() {
        version = version.max(20);
    }
    if doc.requires_schema19() {
        version = version.max(19);
    }
    if doc.requires_schema21() {
        version = version.max(21);
    }
    if doc.requires_schema22() {
        version = version.max(22);
    }
    if doc.nodes.values().any(|n| n.graphic) {
        version = version.max(23);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.sketch_layer_style_overridden || n.sketch_text_style_overridden)
    {
        version = version.max(26);
    }
    if doc
        .nodes
        .values()
        .any(|n| n.text_runs.iter().any(|run| run.italic == Some(true)))
    {
        version = version.max(27);
    }
    if doc.nodes.values().any(|n| {
        n.network
            .as_ref()
            .is_some_and(|net| net.curve_modes.is_some())
            || n.vector_geometry
                .as_ref()
                .and_then(|g| g.corner_source.as_ref())
                .is_some_and(|s| s.network.curve_modes.is_some())
    }) {
        version = version.max(28);
    }
    if doc.nodes.values().any(|n| {
        n.sizing
            .as_ref()
            .is_some_and(crate::layout::Sizing::has_relative_sizing)
    }) {
        version = version.max(29);
    }
    if doc.nodes.values().any(|n| {
        n.layout
            .as_ref()
            .is_some_and(|layout| layout.borders_affect_layout)
    }) {
        version = version.max(30);
    }
    if doc.nodes.values().any(|n| {
        n.layout
            .as_ref()
            .is_some_and(|layout| layout.stacking_order.is_some())
    }) {
        version = version.max(31);
    }
    if doc.nodes.values().any(|n| n.sketch_template) {
        version = version.max(32);
    }
    if doc.requires_schema33() {
        version = version.max(33);
    }
    if doc.nodes.values().any(|n| n.fixed_to_viewport.is_some()) || doc.requires_schema37() {
        version = version.max(37);
    }
    if doc.nodes.values().any(|n| n.path_offset != 0.) {
        version = version.max(10);
    }
    if doc.nodes.values().any(|n| n.sticky_scroll.is_some()) {
        version = version.max(39);
    }
    if doc.requires_schema43() {
        version = version.max(43);
    }
    if doc.requires_schema38()
        || doc.nodes.values().any(|n| {
            n.layout
                .as_deref()
                .is_some_and(|l| l.align_content.is_some() || l.has_grid_tracks())
                || n.sizing
                    .as_ref()
                    .is_some_and(crate::layout::Sizing::has_grid_placement)
        })
        || doc.prototype.as_ref().is_some_and(|p| {
            p.interactions
                .values()
                .flatten()
                .flat_map(|e| &e.actions)
                .any(|a| a.kind == "set-visibility")
        })
    {
        version = version.max(38);
    }
    if doc.requires_schema43() {
        version = version.max(43);
    }
    doc.schema_version = version;
    if promote_extended_srgb_color_management(&mut doc) {
        doc.schema_version = doc.schema_version.max(3);
    }
    if library {
        foreign_sets::remember_library_sources(
            &mut doc,
            page_index,
            document,
            &importer.identities,
        )?;
    }
    doc.share_repeated_rasters();
    Ok(doc)
}
