//! Cold-render page projection. A page's first frame only needs that page's
//! authored layers plus the component/pattern roots they reference. Resolving
//! a standalone projection keeps whole-document preparation proportional to
//! the visible page instead of every unrelated page and instance in the file.
use crate::scene::{Document, Node, Page};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(crate) struct PageProjection {
    pub(crate) document: Document,
    /// Node ids present in the projection before resolution. Resolution may
    /// replace/remove these or add generated instance layers.
    pub(crate) original_nodes: BTreeSet<String>,
}

fn include_tree(
    doc: &Document,
    root: &str,
    retained: &mut HashSet<String>,
    scan: &mut Vec<String>,
) {
    let mut stack = vec![root.to_owned()];
    while let Some(id) = stack.pop() {
        if !retained.insert(id.clone()) {
            continue;
        }
        scan.push(id.clone());
        if let Some(node) = doc.nodes.get(&id) {
            stack.extend(node.children.iter().cloned());
        }
    }
}

fn add_component_ref(doc: &Document, id: &str, refs: &mut BTreeSet<String>) {
    if doc
        .nodes
        .get(id)
        .is_some_and(|node| node.component.is_some())
    {
        refs.insert(id.to_owned());
    }
}

fn collect_value_component_refs(doc: &Document, value: &Value, refs: &mut BTreeSet<String>) {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            Value::String(id) => add_component_ref(doc, id, refs),
            Value::Array(values) => pending.extend(values),
            Value::Object(map) => pending.extend(map.values()),
            _ => {}
        }
    }
}

fn collect_property_component_refs(
    doc: &Document,
    property: &crate::components::Property,
    refs: &mut BTreeSet<String>,
) {
    collect_value_component_refs(doc, &property.default_value, refs);
    for id in &property.preferred_values {
        add_component_ref(doc, id, refs);
    }
}

fn collect_node_refs(
    doc: &Document,
    node: &Node,
    component_refs: &mut BTreeSet<String>,
    pattern_roots: &mut BTreeSet<String>,
    dependency_roots: &mut BTreeSet<String>,
) {
    if let Some(instance) = &node.instance {
        add_component_ref(doc, &instance.component_id, component_refs);
        for fields in instance.overrides.values() {
            if let Some(id) = fields.get("swapComponent").and_then(Value::as_str) {
                add_component_ref(doc, id, component_refs);
            }
            if let Some(values) = fields.get("propertyValues") {
                collect_value_component_refs(doc, values, component_refs);
            }
        }
        for value in instance.property_values.values() {
            collect_value_component_refs(doc, value, component_refs);
        }
        for roots in instance.slot_contents.values() {
            for root in roots {
                if doc.nodes.contains_key(root) {
                    dependency_roots.insert(root.clone());
                }
            }
        }
    }
    if let Some(origin) = &node.instance_origin
        && doc.nodes.contains_key(&origin.source)
    {
        dependency_roots.insert(origin.source.clone());
    }
    if let Some(component) = &node.component {
        for property in component.properties.values() {
            collect_property_component_refs(doc, property, component_refs);
        }
    }
    if node.component_set {
        for property in node.component_set_properties.values() {
            collect_property_component_refs(doc, property, component_refs);
        }
    }
    for paint in node
        .fills
        .iter()
        .chain(node.strokes.iter().map(|stroke| &stroke.paint))
    {
        if paint.kind == "pattern"
            && let Some(source) = &paint.source_node_id
            && !source.is_empty()
            && doc.nodes.contains_key(source)
        {
            pattern_roots.insert(source.clone());
        }
    }
}

fn inherited_modes(
    doc: &Document,
    root: &str,
    parents: &HashMap<String, String>,
) -> Option<BTreeMap<String, String>> {
    let mut top = root.to_owned();
    let mut ancestors = Vec::new();
    let mut seen = HashSet::new();
    while let Some(parent) = parents.get(&top).cloned() {
        if !seen.insert(parent.clone()) {
            return None;
        }
        ancestors.push(parent.clone());
        top = parent;
    }
    let page = doc
        .pages
        .iter()
        .find(|page| page.children.iter().any(|child| child == &top))?;
    let mut modes = page.variable_modes.clone();
    for id in ancestors.iter().rev() {
        let node = doc.nodes.get(id)?;
        if node.instance.is_some() || node.instance_origin.is_some() {
            return None;
        }
        for (collection, mode) in &node.variable_modes {
            modes.insert(collection.clone(), mode.clone());
        }
    }
    Some(modes)
}

fn nested_root(root: &str, roots: &BTreeSet<String>, parents: &HashMap<String, String>) -> bool {
    let mut current = parents.get(root).map(String::as_str);
    while let Some(parent) = current {
        if roots.contains(parent) {
            return true;
        }
        current = parents.get(parent).map(String::as_str);
    }
    false
}

/// Build a standalone document for `page_id` containing its reachable layers
/// and the cross-page component/pattern/slot roots they depend on. Returns
/// `Ok(None)` when the page cannot be isolated safely and the caller should
/// retain the full-document path.
pub(crate) fn project_page(
    source: &Document,
    page_id: &str,
) -> Result<Option<PageProjection>, String> {
    let Some(page) = source.pages.iter().find(|page| page.id == page_id) else {
        return Ok(None);
    };
    if source.pages.len() <= 1 {
        return Ok(None);
    }
    let component_sets = crate::components::component_set_index(source);
    let mut retained = HashSet::new();
    let mut scan = Vec::new();
    for root in &page.children {
        if source.nodes.contains_key(root) {
            include_tree(source, root, &mut retained, &mut scan);
        }
    }
    let mut pattern_candidates = BTreeSet::new();
    let mut component_candidates = BTreeSet::new();
    let mut scanned = HashSet::new();
    let mut cursor = 0usize;
    let mut component_refs = BTreeSet::new();
    let mut pattern_refs = BTreeSet::new();
    let mut dependency_refs = BTreeSet::new();
    while cursor < scan.len() {
        let id = scan[cursor].clone();
        cursor += 1;
        if !scanned.insert(id.clone()) {
            continue;
        }
        let Some(node) = source.nodes.get(&id) else {
            continue;
        };
        component_refs.clear();
        pattern_refs.clear();
        dependency_refs.clear();
        collect_node_refs(
            source,
            node,
            &mut component_refs,
            &mut pattern_refs,
            &mut dependency_refs,
        );
        for pattern in &pattern_refs {
            if retained.contains(pattern) {
                continue;
            }
            if source.nodes.contains_key(pattern) {
                include_tree(source, pattern, &mut retained, &mut scan);
                pattern_candidates.insert(pattern.clone());
            }
        }
        for component_id in &component_refs {
            if retained.contains(component_id) {
                continue;
            }
            let Some(target) = source.nodes.get(component_id) else {
                return Ok(None);
            };
            if target.component.is_none() {
                return Ok(None);
            }
            let root = component_sets
                .get(component_id.as_str())
                .map(|set| set.id.as_str())
                .filter(|set_id| !retained.contains(*set_id))
                .unwrap_or(component_id.as_str());
            if !retained.contains(root) && source.nodes.contains_key(root) {
                include_tree(source, root, &mut retained, &mut scan);
                component_candidates.insert(root.to_owned());
            }
        }
        for root in &dependency_refs {
            if !retained.contains(root) && source.nodes.contains_key(root) {
                include_tree(source, root, &mut retained, &mut scan);
                component_candidates.insert(root.clone());
            }
        }
    }
    let mut parents = HashMap::new();
    for (id, node) in &source.nodes {
        for child in &node.children {
            parents.insert(child.clone(), id.clone());
        }
    }
    let all_candidates: BTreeSet<String> = pattern_candidates
        .iter()
        .chain(&component_candidates)
        .cloned()
        .collect();
    let pattern_roots: Vec<String> = pattern_candidates
        .into_iter()
        .filter(|root| !nested_root(root, &all_candidates, &parents))
        .filter(|root| source.nodes.contains_key(root))
        .collect();
    let component_roots: Vec<String> = component_candidates
        .into_iter()
        .filter(|root| !nested_root(root, &all_candidates, &parents))
        .filter(|root| source.nodes.contains_key(root))
        .collect();
    let mut groups: BTreeMap<(u8, BTreeMap<String, String>), Vec<String>> = BTreeMap::new();
    for (kind, roots) in [(0u8, pattern_roots), (1u8, component_roots)] {
        for root in roots {
            let Some(modes) = inherited_modes(source, &root, &parents) else {
                return Ok(None);
            };
            groups.entry((kind, modes)).or_default().push(root);
        }
    }
    let mut pages = vec![page.clone()];
    let mut used_ids: HashSet<String> = source
        .pages
        .iter()
        .map(|page| page.id.clone())
        .chain(source.nodes.keys().cloned())
        .collect();
    for ((kind, modes), roots) in groups {
        let base = if kind == 0 {
            format!("{}:page-scope-patterns", page.id)
        } else {
            format!("{}:page-scope-components", page.id)
        };
        let mut id = base.clone();
        let mut attempt = 1u32;
        while !used_ids.insert(id.clone()) {
            attempt = attempt.saturating_add(1);
            id = format!("{base}-{attempt}");
        }
        pages.push(Page {
            guides: Vec::new(),
            variable_modes: modes,
            id,
            name: "Page dependencies".into(),
            children: roots,
            background: "#ffffff".into(),
        });
    }
    let mut nodes = BTreeMap::new();
    for id in &retained {
        if let Some(node) = source.nodes.get(id) {
            nodes.insert(id.clone(), node.clone());
        }
    }
    let mut design_system = source.design_system.clone();
    if let Some(system) = &mut design_system {
        system.font_sources.retain(|id, _| retained.contains(id));
        if nodes.values().all(|node| node.sketch_data.is_none()) {
            system.sketch_datasets.clear();
        }
    }
    let original_nodes = retained.into_iter().collect();
    Ok(Some(PageProjection {
        document: Document {
            fd_compatibility: source.fd_compatibility.clone(),
            reviews: Vec::new(),
            design_system,
            prototype: None,
            schema_version: source.schema_version,
            color_management: source.color_management,
            raster_profile: source.raster_profile,
            id: source.id.clone(),
            name: source.name.clone(),
            pages,
            nodes: nodes.into(),
            fonts: source.fonts.clone(),
            animations: Vec::new(),
        },
        original_nodes,
    }))
}
