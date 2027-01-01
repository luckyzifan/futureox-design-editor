use super::{Error, export_checkpoint, scope_dependencies};
use crate::{
    prototype::Action,
    scene::{Document, Node},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashSet};

fn collect_string_values(value: Option<&Value>, out: &mut BTreeSet<String>) {
    if let Some(map) = value.and_then(Value::as_object) {
        for item in map.values() {
            if let Some(id) = item.as_str() {
                out.insert(id.to_owned());
            }
        }
    }
}

fn collect_string_keys(value: Option<&Value>, out: &mut BTreeSet<String>) {
    if let Some(map) = value.and_then(Value::as_object) {
        out.extend(map.keys().cloned());
    }
}

fn collect_fd_rasters(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::String(id) if id.starts_with("fd-raster:") => {
            out.insert(id.clone());
        }
        Value::Array(items) => {
            for item in items {
                collect_fd_rasters(item, out);
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                collect_fd_rasters(item, out);
            }
        }
        _ => {}
    }
}

fn collect_text_style_fonts(value: &Value, out: &mut BTreeSet<String>) {
    if let Some(id) = value.get("fontId").and_then(Value::as_str)
        && id != "default"
    {
        out.insert(id.to_owned());
    }
    if let Some(fallbacks) = value.get("fallbacks").and_then(Value::as_array) {
        for id in fallbacks {
            if let Some(id) = id.as_str()
                && id != "default"
            {
                out.insert(id.to_owned());
            }
        }
    }
}

fn collect_node_resources(
    node: &Node,
    variables: &mut BTreeSet<String>,
    collections: &mut BTreeSet<String>,
    styles: &mut BTreeSet<String>,
    rasters: &mut BTreeSet<String>,
    fonts: &mut BTreeSet<String>,
) {
    collections.extend(node.variable_modes.keys().cloned());
    variables.extend(node.bindings.values().cloned());
    styles.extend(node.style_refs.values().cloned());
    if let Some(style) = &node.text_style {
        if !style.font_id.is_empty() && style.font_id != "default" {
            fonts.insert(style.font_id.clone());
        }
        for id in &style.fallbacks {
            if id != "default" {
                fonts.insert(id.clone());
            }
        }
    }
    for run in node.text_runs.iter() {
        if let Some(id) = &run.font_id
            && id != "default"
        {
            fonts.insert(id.clone());
        }
    }
    for paint in node
        .fills
        .iter()
        .chain(node.strokes.iter().map(|stroke| &stroke.paint))
    {
        if let Some(image) = paint.image.as_deref()
            && image.starts_with("fd-raster:")
        {
            rasters.insert(image.to_owned());
        }
    }
    if let Some(instance) = &node.instance {
        for fields in instance.overrides.values() {
            if let Some(modes) = fields.get("variableModes") {
                collect_string_keys(Some(modes), collections);
            }
            if let Some(bindings) = fields.get("bindings") {
                collect_string_values(Some(bindings), variables);
            }
            if let Some(refs) = fields.get("styleRefs") {
                collect_string_values(Some(refs), styles);
            }
            if let Some(style) = fields.get("textStyle") {
                collect_text_style_fonts(style, fonts);
            }
            if let Some(runs) = fields.get("textRuns").and_then(Value::as_array) {
                for run in runs {
                    if let Some(id) = run.get("fontId").and_then(Value::as_str)
                        && id != "default"
                    {
                        fonts.insert(id.to_owned());
                    }
                }
            }
            for value in fields.values() {
                collect_fd_rasters(value, rasters);
            }
        }
    }
}

fn collect_expr_resources(expr: &crate::prototype_logic::Expr, variables: &mut BTreeSet<String>) {
    match expr {
        crate::prototype_logic::Expr::Variable { id } => {
            variables.insert(id.clone());
        }
        crate::prototype_logic::Expr::Unary { arg, .. } => collect_expr_resources(arg, variables),
        crate::prototype_logic::Expr::Binary { left, right, .. } => {
            collect_expr_resources(left, variables);
            collect_expr_resources(right, variables);
        }
        crate::prototype_logic::Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            collect_expr_resources(cond, variables);
            collect_expr_resources(then_expr, variables);
            collect_expr_resources(else_expr, variables);
        }
        crate::prototype_logic::Expr::Call { args, .. } => {
            for arg in args {
                collect_expr_resources(arg, variables);
            }
        }
        crate::prototype_logic::Expr::Literal { .. } => {}
    }
}

fn collect_action_resources(
    actions: &[Action],
    variables: &mut BTreeSet<String>,
    collections: &mut BTreeSet<String>,
) {
    for action in actions {
        if let Some(expr) = &action.expression {
            collect_expr_resources(expr, variables);
        }
        if let Some(expr) = &action.link_param {
            collect_expr_resources(expr, variables);
        }
        if let Some(id) = action.target_variable.as_deref() {
            variables.insert(id.to_owned());
        }
        if let Some(id) = action
            .target_variable_data
            .as_ref()
            .and_then(|data| data.get("id"))
            .and_then(Value::as_str)
        {
            variables.insert(id.to_owned());
        }
        if let Some(id) = action.transition_duration_var.as_deref() {
            variables.insert(id.to_owned());
        }
        if let Some(id) = action.transition_easing_var.as_deref() {
            variables.insert(id.to_owned());
        }
        if action.kind == "set-variable" {
            if let Some(id) = action.target.as_deref() {
                variables.insert(id.to_owned());
            }
            if let Some(id) = action
                .target_variable_set_id
                .as_deref()
                .or(action.target_variable_set_key.as_deref())
            {
                collections.insert(id.to_owned());
            }
        }
        if let Some(branch) = &action.then_actions {
            collect_action_resources(branch, variables, collections);
        }
        for branch in &action.else_if_branches {
            collect_expr_resources(&branch.condition, variables);
            collect_action_resources(&branch.actions, variables, collections);
        }
        if let Some(branch) = &action.else_actions {
            collect_action_resources(branch, variables, collections);
        }
    }
}

#[derive(Default)]
struct PageResources {
    variables: BTreeSet<String>,
    collections: BTreeSet<String>,
    styles: BTreeSet<String>,
    rasters: BTreeSet<String>,
    fonts: BTreeSet<String>,
    datasets: BTreeSet<String>,
    categories: BTreeSet<String>,
    libraries: BTreeSet<String>,
    nodes: HashSet<String>,
}

fn collect_page_resources(
    doc: &Document,
    retained: &HashSet<String>,
    retained_pages: &BTreeSet<String>,
) -> PageResources {
    let mut resource = PageResources {
        nodes: retained.clone(),
        ..Default::default()
    };
    let mut variables = BTreeSet::new();
    let mut collections = BTreeSet::new();
    let mut styles = BTreeSet::new();
    let mut rasters = BTreeSet::new();
    let mut fonts = BTreeSet::new();
    for id in retained {
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        collect_node_resources(
            node,
            &mut variables,
            &mut collections,
            &mut styles,
            &mut rasters,
            &mut fonts,
        );
        if let Some(binding) = &node.sketch_data
            && !binding.is_builtin()
        {
            resource.datasets.insert(binding.dataset_id().to_owned());
        }
    }
    let Some(system) = &doc.design_system else {
        resource.fonts = fonts;
        return resource;
    };
    for page in &doc.pages {
        if retained_pages.contains(&page.id) {
            collections.extend(page.variable_modes.keys().cloned());
        }
    }
    if let Some(prototype) = &doc.prototype {
        for (id, interactions) in &prototype.interactions {
            if !retained.contains(id) {
                continue;
            }
            for interaction in interactions {
                if let Some(condition) = &interaction.condition {
                    variables.insert(condition.variable.clone());
                }
                collect_action_resources(&interaction.actions, &mut variables, &mut collections);
                if let Some(end) = &interaction.end_actions {
                    collect_action_resources(end, &mut variables, &mut collections);
                }
            }
        }
    }
    for review in &doc.reviews {
        if let Some(category) = &review.category {
            resource.categories.insert(category.id().to_owned());
        }
    }
    let mut variables: BTreeSet<String> = variables
        .into_iter()
        .filter(|id| system.variables.contains_key(id))
        .collect();
    let mut collections: BTreeSet<String> = collections
        .into_iter()
        .filter(|id| system.collections.contains_key(id))
        .collect();
    styles.retain(|id| system.styles.contains_key(id));
    for style_id in &styles {
        let Some(style) = system.styles.get(style_id) else {
            continue;
        };
        for id in style.bindings.values() {
            if system.variables.contains_key(id) {
                variables.insert(id.clone());
            }
        }
        if style.kind == "paint" {
            collect_fd_rasters(&style.value, &mut rasters);
            for stroke in &style.strokes {
                if let Some(image) = stroke.paint.image.as_deref()
                    && image.starts_with("fd-raster:")
                {
                    rasters.insert(image.to_owned());
                }
            }
        } else if style.kind == "text" {
            collect_text_style_fonts(&style.value, &mut fonts);
        }
    }
    loop {
        let mut changed = false;
        let var_ids: Vec<String> = variables.iter().cloned().collect();
        for id in var_ids {
            let Some(variable) = system.variables.get(&id) else {
                continue;
            };
            if system.collections.contains_key(&variable.collection)
                && collections.insert(variable.collection.clone())
            {
                changed = true;
            }
            for value in variable.values.values() {
                if let Some(alias) = value.get("alias").and_then(Value::as_str)
                    && system.variables.contains_key(alias)
                    && variables.insert(alias.to_owned())
                {
                    changed = true;
                }
            }
        }
        let col_ids: Vec<String> = collections.iter().cloned().collect();
        for id in col_ids {
            let Some(collection) = system.collections.get(&id) else {
                continue;
            };
            if let Some(parent) = &collection.extends_collection_id
                && system.collections.contains_key(parent)
                && collections.insert(parent.clone())
            {
                changed = true;
            }
            for (var_id, modes) in &collection.overrides {
                if !variables.contains(var_id) {
                    continue;
                }
                for value in modes.values() {
                    if let Some(alias) = value.get("alias").and_then(Value::as_str)
                        && system.variables.contains_key(alias)
                        && variables.insert(alias.to_owned())
                    {
                        changed = true;
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    let retained_keys: BTreeSet<&str> = retained
        .iter()
        .filter_map(|id| doc.nodes.get(id))
        .flat_map(|node| {
            node.component_key
                .iter()
                .map(String::as_str)
                .chain(std::iter::once(node.id.as_str()))
        })
        .collect();
    for (id, library) in &system.libraries {
        if library
            .page_id
            .as_ref()
            .is_some_and(|page| retained_pages.contains(page))
            || library
                .component_ids
                .iter()
                .any(|component| retained.contains(component))
            || library
                .node_map
                .values()
                .any(|node| retained.contains(node))
            || library
                .node_map
                .keys()
                .any(|key| retained_keys.contains(key.as_str()))
        {
            resource.libraries.insert(id.clone());
        }
    }
    resource.variables = variables;
    resource.collections = collections;
    resource.styles = styles;
    resource.rasters = rasters;
    resource.fonts = fonts;
    resource
}

const PAGE_METADATA_KEY: &str = concat!("sketch", "PageMetadata");
const AUXILIARY_PAGES_KEY: &str = concat!("sketch", "AuxiliaryPages");
const SWATCH_VARIABLES_KEY: &str = concat!("sketch", "SwatchVariables");

fn retain_page_sketch_containers(
    system: &mut crate::design_system::DesignSystem,
    resource: &PageResources,
    retained_pages: &BTreeSet<String>,
) {
    for key in ["nodeMetadata", "textSourceLayouts"] {
        if let Some(value) = system.sketch_containers.get_mut(key) {
            if let Some(map) = value.as_object_mut() {
                map.retain(|key, _| resource.nodes.contains(key));
            }
        }
    }
    for key in [PAGE_METADATA_KEY, AUXILIARY_PAGES_KEY] {
        if let Some(value) = system.sketch_containers.get_mut(key) {
            if let Some(map) = value.as_object_mut() {
                map.retain(|key, _| retained_pages.contains(key));
            }
        }
    }
    for key in [
        "sharedStyleFidelity",
        "sharedStyleFades",
        "sharedStyleContext",
        "figStyleFontFaces",
        "figStyleFontFamilies",
    ] {
        if let Some(value) = system.sketch_containers.get_mut(key) {
            if let Some(map) = value.as_object_mut() {
                map.retain(|key, _| resource.styles.contains(key));
            }
        }
    }
    if let Some(value) = system.sketch_containers.get_mut(SWATCH_VARIABLES_KEY) {
        if let Some(map) = value.as_object_mut() {
            map.retain(|key, _| resource.variables.contains(key));
        }
    }
    if let Some(value) = system.sketch_containers.get_mut("figDocument") {
        if let Some(receipt) = value.as_object_mut() {
            receipt.retain(|key, _| {
                matches!(key.as_str(), "source" | "colorProfile" | "internalPages")
            });
            let internal = receipt
                .get("internalPages")
                .and_then(Value::as_array)
                .map(|pages| {
                    pages
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|id| retained_pages.contains(*id))
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                });
            if let Some(internal) = internal {
                if internal.is_empty() {
                    receipt.remove("internalPages");
                } else {
                    receipt.insert(
                        "internalPages".into(),
                        Value::Array(internal.into_iter().map(Value::String).collect()),
                    );
                }
            }
        }
    }
    system
        .sketch_containers
        .retain(|_, value| !value.as_object().is_some_and(|map| map.is_empty()));
}

fn retain_page_resources(
    doc: &mut Document,
    resource: &PageResources,
    retained_pages: &BTreeSet<String>,
) {
    doc.fonts.retain(|id, _| resource.fonts.contains(id));
    let Some(system) = &mut doc.design_system else {
        return;
    };
    system
        .raster_assets
        .retain(|id, _| resource.rasters.contains(id));
    system
        .sketch_datasets
        .retain(|id, _| resource.datasets.contains(id));
    system.styles.retain(|id, _| resource.styles.contains(id));
    system
        .font_sources
        .retain(|id, _| resource.nodes.contains(id) || resource.styles.contains(id));
    system
        .variables
        .retain(|id, _| resource.variables.contains(id));
    system.collections.retain(|id, collection| {
        if !resource.collections.contains(id) {
            return false;
        }
        collection
            .overrides
            .retain(|var_id, _| resource.variables.contains(var_id));
        true
    });
    system
        .active_modes
        .retain(|id, _| resource.collections.contains(id));
    system
        .annotation_categories
        .retain(|category| resource.categories.contains(&category.id));
    system
        .libraries
        .retain(|id, _| resource.libraries.contains(id));
    retain_page_sketch_containers(system, resource, retained_pages);
}

pub(super) fn scope_page(
    mut doc: Document,
    page_id: &str,
    compatibility: bool,
) -> Result<(Document, BTreeSet<String>), Error> {
    export_checkpoint()?;
    doc.validate().map_err(Error::Unsupported)?;
    let page = doc
        .pages
        .iter()
        .find(|page| page.id == page_id)
        .ok_or_else(|| Error::Unsupported("FIG export page missing".into()))?;
    let nodes = crate::fig_prototype::page_frame_set(&doc, page);
    let dependencies = scope_dependencies(&doc, &nodes)?;
    let mut retained = nodes.clone();
    retained.extend(dependencies.nodes);
    doc.name = page.name.clone();
    doc.pages.retain(|page| page.id == page_id);
    let mut dependency_pages: Vec<String> = Vec::new();
    for (suffix, name, roots) in [
        (
            "pattern-sources",
            "Pattern sources",
            dependencies.pattern_roots,
        ),
        (
            "component-sources",
            "Component sources",
            dependencies.component_roots,
        ),
    ] {
        if roots.is_empty() {
            continue;
        }
        let mut dependency_page_id = format!("{page_id}:{suffix}");
        let mut attempt = 1u32;
        while doc.nodes.contains_key(&dependency_page_id)
            || doc.pages.iter().any(|page| page.id == dependency_page_id)
        {
            attempt = attempt.saturating_add(1);
            dependency_page_id = format!("{page_id}:{suffix}-{attempt}");
        }
        doc.pages.push(crate::scene::Page {
            guides: Vec::new(),
            variable_modes: BTreeMap::new(),
            id: dependency_page_id.clone(),
            name: name.into(),
            children: roots,
            background: "#ffffff".into(),
        });
        dependency_pages.push(dependency_page_id);
    }
    if !dependency_pages.is_empty() {
        let mut internal_pages: Vec<String> = doc
            .design_system
            .as_ref()
            .and_then(|system| system.sketch_containers.get("figDocument"))
            .and_then(|receipt| receipt.get("internalPages"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|id| *id == page_id)
            .map(str::to_owned)
            .collect();
        internal_pages.extend(dependency_pages);
        let system = doc.design_system.get_or_insert_with(Default::default);
        let receipt = system
            .sketch_containers
            .entry("figDocument".into())
            .or_insert_with(|| json!({"source": "figma"}));
        if !receipt.is_object() {
            *receipt = json!({"source": "figma"});
        }
        if let Some(receipt) = receipt.as_object_mut() {
            receipt.insert("source".into(), json!("figma"));
            receipt.insert("internalPages".into(), json!(internal_pages));
        }
    }
    doc.nodes.retain(|id, _| retained.contains(id));
    doc.reviews.retain(|review| review.page_id == page_id);
    doc.animations.retain(|clip| clip.page_id == page_id);
    if let Some(system) = &mut doc.design_system {
        system
            .font_sources
            .retain(|id, _| retained.contains(id) || system.styles.contains_key(id));
    }
    if let Some(proto) = &mut doc.prototype {
        proto.interactions.retain(|id, _| nodes.contains(id));
        if proto
            .start_node
            .as_ref()
            .is_some_and(|id| !nodes.contains(id))
        {
            proto.start_node = None;
        }
        if let Some(flows) = &mut proto.flows {
            flows.retain(|flow| nodes.contains(&flow.start_node));
        }
    }
    let mut discarded = BTreeSet::new();
    if compatibility {
        prune_scoped_prototype(&mut doc, &mut discarded);
    }
    let retained_pages: BTreeSet<String> = doc.pages.iter().map(|page| page.id.clone()).collect();
    let resources = collect_page_resources(&doc, &retained, &retained_pages);
    retain_page_resources(&mut doc, &resources, &retained_pages);
    export_checkpoint()?;
    doc.validate().map_err(|e| {
        Error::Unsupported(format!(
            "FIG page references content outside its scope: {e}"
        ))
    })?;
    Ok((doc, discarded))
}

// Only explicit compatibility export can omit actions invalidated by
// restricting the document to a page; the strict API still refuses them.
fn prune_scoped_prototype(doc: &mut Document, discarded: &mut BTreeSet<String>) {
    let Some(proto) = doc.prototype.as_mut() else {
        return;
    };
    let nodes = &doc.nodes;
    let clips: BTreeSet<&str> = doc.animations.iter().map(|clip| clip.id.as_str()).collect();
    let available = |a: &Action| match a.kind.as_str() {
        "navigate" | "overlay" | "swap-overlay" | "scroll-to" | "swap-with" | "change-to"
        | "set-visibility" | "media" => {
            !a.target.as_ref().is_some_and(|id| !nodes.contains_key(id))
        }
        "play-animation" | "pause-animation" | "stop-animation" => {
            !a.clip_id.as_deref().is_some_and(|id| !clips.contains(id))
        }
        _ => true,
    };
    fn prune(
        actions: &mut Vec<Action>,
        available: &impl Fn(&Action) -> bool,
        discarded: &mut BTreeSet<String>,
    ) {
        actions.retain_mut(|action| {
            if !available(action) {
                discarded.insert("discarded-prototype-action-outside-page".into());
                return false;
            }
            let had_branches = action.then_actions.as_ref().is_some_and(|b| !b.is_empty())
                || action.else_actions.as_ref().is_some_and(|b| !b.is_empty());
            if let Some(branch) = action.then_actions.as_mut() {
                prune(branch, available, discarded);
            }
            if let Some(branch) = action.else_actions.as_mut() {
                prune(branch, available, discarded);
            }
            // Both branches must remain defined for an if action. A completely
            // empty conditional can be omitted; a one-sided branch must not be
            // promoted to unconditional behavior.
            if action.kind == "if"
                && had_branches
                && action.then_actions.as_ref().is_some_and(Vec::is_empty)
                && action.else_actions.as_ref().is_some_and(Vec::is_empty)
            {
                discarded.insert("discarded-prototype-action-outside-page".into());
                return false;
            }
            true
        });
    }
    proto.interactions.retain(|_, interactions| {
        for interaction in interactions.iter_mut() {
            prune(&mut interaction.actions, &available, discarded);
            if let Some(end) = interaction.end_actions.as_mut() {
                prune(end, &available, discarded);
                if end.is_empty() {
                    interaction.end_actions = None;
                }
            }
        }
        interactions.retain(|interaction| {
            !interaction.actions.is_empty()
                || interaction
                    .end_actions
                    .as_ref()
                    .is_some_and(|end| !end.is_empty())
        });
        !interactions.is_empty()
    });
}

#[cfg(test)]
mod tests {
    use super::{PAGE_METADATA_KEY, scope_page};
    use crate::scene::Document;
    use serde_json::{Value, json};

    #[test]
    fn page_scope_drops_unused_design_resources_and_containers() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "scope-6107",
            "name": "Page scope resources",
            "pages": [
                {
                    "id": "page-a", "name": "Page A", "background": "#ffffff",
                    "children": ["a"], "variableModes": {"used-collection": "Light"}
                },
                {
                    "id": "page-b", "name": "Page B", "background": "#000000",
                    "children": ["b"], "variableModes": {"outside-collection": "Light"}
                }
            ],
            "nodes": {
                "a": {
                    "id": "a", "kind": "rectangle", "name": "A", "width": 20, "height": 20,
                    "bindings": {"opacity": "used-variable"},
                    "styleRefs": {"fills": "used-style"}
                },
                "b": {
                    "id": "b", "kind": "rectangle", "name": "B", "width": 20, "height": 20,
                    "bindings": {"opacity": "outside-variable"},
                    "styleRefs": {"fills": "outside-style"}
                }
            },
            "reviews": [
                {
                    "id": "review-a", "pageId": "page-a", "nodeId": "a",
                    "position": {"x": 1, "y": 2}, "kind": "annotation", "resolved": false,
                    "category": {"id": "used-category", "label": "Used", "color": "#ff0000"},
                    "messages": [{"id": "m1", "author": "QA", "text": "Kept", "createdAt": 1}]
                }
            ],
            "designSystem": {
                "collections": {
                    "used-collection": {"name": "Used", "modes": ["Light"], "defaultMode": "Light"},
                    "outside-collection": {"name": "Outside", "modes": ["Light"], "defaultMode": "Light"}
                },
                "variables": {
                    "used-variable": {
                        "name": "Used", "collection": "used-collection", "kind": "number",
                        "values": {"Light": 0.5}
                    },
                    "outside-variable": {
                        "name": "Outside", "collection": "outside-collection", "kind": "number",
                        "values": {"Light": 0.25}
                    }
                },
                "activeModes": {"used-collection": "Light", "outside-collection": "Light"},
                "styles": {
                    "used-style": {
                        "name": "Used", "kind": "paint",
                        "value": [{"kind": "solid", "color": "#ff0000"}]
                    },
                    "outside-style": {
                        "name": "Outside", "kind": "paint",
                        "value": [{"kind": "solid", "color": "#0000ff"}]
                    }
                },
                "libraries": {
                    "used-library": {
                        "pageId": "page-a", "name": "Used", "version": 1,
                        "digest": "a", "componentIds": [], "nodeMap": {}
                    },
                    "outside-library": {
                        "pageId": "page-b", "name": "Outside", "version": 1,
                        "digest": "b", "componentIds": [], "nodeMap": {}
                    }
                },
                "annotationCategories": [
                    {"id": "used-category", "label": "Used", "color": "#ff0000"},
                    {"id": "outside-category", "label": "Outside", "color": "#0000ff"}
                ],
                "sketchContainers": {
                    "nodeMetadata": {"a": {"bindings": {}}, "b": {"bindings": {}}},
                    "textSourceLayouts": {"a": {}, "b": {}},
                    "sketchPageMetadata": {"page-a": {}, "page-b": {}},
                    "figDocument": {
                        "source": "figma", "documentId": "whole", "colorProfile": "SRGB",
                        "internalPages": ["page-b"], "notes": ["whole-document"],
                        "variables": {"variableCollections": [{"name": "Outside"}]}
                    }
                }
            }
        }))
        .unwrap();
        doc.validate().expect("fixture must validate");
        let (scoped, _) = scope_page(doc, "page-a", false).expect("page scope");
        scoped.validate().expect("scoped page must validate");
        assert_eq!(scoped.pages.len(), 1);
        assert_eq!(scoped.pages[0].id, "page-a");
        assert!(scoped.nodes.contains_key("a"));
        assert!(!scoped.nodes.contains_key("b"));
        let system = scoped.design_system.as_ref().expect("design system");
        assert!(system.variables.contains_key("used-variable"));
        assert!(!system.variables.contains_key("outside-variable"));
        assert!(system.collections.contains_key("used-collection"));
        assert!(!system.collections.contains_key("outside-collection"));
        assert_eq!(system.active_modes.len(), 1);
        assert_eq!(
            system
                .active_modes
                .get("used-collection")
                .map(String::as_str),
            Some("Light")
        );
        assert!(system.styles.contains_key("used-style"));
        assert!(!system.styles.contains_key("outside-style"));
        assert!(system.libraries.contains_key("used-library"));
        assert!(!system.libraries.contains_key("outside-library"));
        assert_eq!(system.annotation_categories.len(), 1);
        assert_eq!(system.annotation_categories[0].id, "used-category");
        let containers = &system.sketch_containers;
        assert!(containers["nodeMetadata"].get("b").is_none());
        assert!(containers["textSourceLayouts"].get("b").is_none());
        assert!(containers[PAGE_METADATA_KEY].get("page-b").is_none());
        let receipt = containers.get("figDocument").expect("fig receipt");
        assert_eq!(receipt.get("source"), Some(&Value::String("figma".into())));
        assert!(receipt.get("variables").is_none());
        assert!(receipt.get("notes").is_none());
        assert!(receipt.get("internalPages").is_none());
    }
}
