//! Reachable-node scope for preparing one render page.
//!
//! Layout and component preparation otherwise walk every page in a document.
//! A render only reads the requested page plus the authored nodes its paints,
//! instances, slots and connectors depend on; keeping that closure explicit
//! lets preparation leave unrelated pages authored until they are requested.
use crate::scene::{Document, Node};
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};

pub(crate) struct PageScope {
    pub(crate) page_id: String,
    /// Authored nodes in the active page and its transitive dependencies.
    pub(crate) nodes: BTreeSet<String>,
    /// Topmost nodes in `nodes`, used by subtree-scoped resolvers.
    pub(crate) roots: BTreeSet<String>,
    /// Stages such as orphaning tree rewrites keep the complete document path.
    pub(crate) needs_full: bool,
}

fn add_subtree(doc: &Document, root: &str, nodes: &mut BTreeSet<String>, scan: &mut Vec<String>) {
    if !doc.nodes.contains_key(root) {
        return;
    }
    let mut stack = vec![root.to_owned()];
    while let Some(id) = stack.pop() {
        if !nodes.insert(id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        scan.push(id);
        for child in &node.children {
            if !nodes.contains(child) {
                stack.push(child.clone());
            }
        }
    }
}

fn is_component(doc: &Document, id: &str) -> bool {
    doc.nodes
        .get(id)
        .is_some_and(|node| node.component.is_some())
}

fn collect_value_component_refs(doc: &Document, value: &Value, refs: &mut BTreeSet<String>) {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            Value::String(id) => {
                if is_component(doc, id) {
                    refs.insert(id.clone());
                }
            }
            Value::Array(values) => pending.extend(values),
            Value::Object(map) => pending.extend(map.values()),
            _ => {}
        }
    }
}

fn collect_property_refs(
    doc: &Document,
    property: &crate::components::Property,
    refs: &mut BTreeSet<String>,
) {
    collect_value_component_refs(doc, &property.default_value, refs);
    for id in &property.preferred_values {
        if is_component(doc, id) {
            refs.insert(id.clone());
        }
    }
}

fn collect_override_dependencies(
    doc: &Document,
    value: &Value,
    component_refs: &mut BTreeSet<String>,
    pattern_roots: &mut Vec<String>,
) {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            Value::Array(values) => pending.extend(values),
            Value::Object(map) => {
                for (key, value) in map {
                    match key.as_str() {
                        "swapComponent" => {
                            if let Some(id) = value.as_str()
                                && is_component(doc, id)
                            {
                                component_refs.insert(id.to_owned());
                            }
                        }
                        "componentId" => {
                            if let Some(id) = value.as_str()
                                && is_component(doc, id)
                            {
                                component_refs.insert(id.to_owned());
                            }
                        }
                        "propertyValues" => {
                            collect_value_component_refs(doc, value, component_refs);
                        }
                        "sourceNodeId" => {
                            if let Some(id) = value.as_str()
                                && doc.nodes.contains_key(id)
                            {
                                pattern_roots.push(id.to_owned());
                            }
                        }
                        _ => pending.push(value),
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_node_dependencies(
    doc: &Document,
    node: &Node,
    component_refs: &mut BTreeSet<String>,
    pattern_roots: &mut Vec<String>,
) {
    for paint in node
        .fills
        .iter()
        .chain(node.strokes.iter().map(|stroke| &stroke.paint))
    {
        if let Some(source) = paint.source_node_id.as_deref()
            && doc.nodes.contains_key(source)
        {
            pattern_roots.push(source.to_owned());
        }
    }
    if let Some(instance) = &node.instance {
        if is_component(doc, &instance.component_id) {
            component_refs.insert(instance.component_id.clone());
        }
        for fields in instance.overrides.values() {
            for (key, value) in fields {
                match key.as_str() {
                    "swapComponent" | "componentId" => {
                        if let Some(id) = value.as_str()
                            && is_component(doc, id)
                        {
                            component_refs.insert(id.to_owned());
                        }
                    }
                    "propertyValues" => {
                        collect_value_component_refs(doc, value, component_refs);
                    }
                    _ => collect_override_dependencies(doc, value, component_refs, pattern_roots),
                }
            }
        }
        for value in instance.property_values.values() {
            collect_value_component_refs(doc, value, component_refs);
        }
        for roots in instance.slot_contents.values() {
            pattern_roots.extend(roots.iter().cloned());
        }
    }
    if let Some(origin) = &node.instance_origin
        && doc.nodes.contains_key(&origin.source)
    {
        pattern_roots.push(origin.source.clone());
    }
    if let Some(component) = &node.component {
        for property in component.properties.values() {
            collect_property_refs(doc, property, component_refs);
        }
    }
    if node.component_set {
        for property in node.component_set_properties.values() {
            collect_property_refs(doc, property, component_refs);
        }
    }
}

pub(crate) fn collect(doc: &Document, page_id: &str) -> Option<PageScope> {
    let page = doc.pages.iter().find(|page| page.id == page_id)?;
    let mut nodes = BTreeSet::new();
    let mut scan = Vec::new();
    for root in &page.children {
        add_subtree(doc, root, &mut nodes, &mut scan);
    }
    let mut cursor = 0usize;
    let sets = crate::components::component_set_index(doc);
    let mut seen_components = BTreeSet::new();
    while cursor < scan.len() {
        let id = scan[cursor].clone();
        cursor += 1;
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        let mut component_refs = BTreeSet::new();
        let mut dependencies = Vec::new();
        collect_node_dependencies(doc, node, &mut component_refs, &mut dependencies);
        if let Some(connector) = &node.connector {
            for endpoint in [&connector.from, &connector.to] {
                if let Some(endpoint) = &endpoint.node_id {
                    dependencies.push(endpoint.clone());
                }
            }
        }
        for dependency in dependencies {
            add_subtree(doc, &dependency, &mut nodes, &mut scan);
        }
        for component_id in component_refs {
            if !seen_components.insert(component_id.clone()) {
                continue;
            }
            let root = sets
                .get(component_id.as_str())
                .map_or(component_id.as_str(), |set| set.id.as_str());
            add_subtree(doc, root, &mut nodes, &mut scan);
            if root != component_id {
                add_subtree(doc, &component_id, &mut nodes, &mut scan);
            }
        }
    }
    let mut children_with_parent = HashSet::new();
    for id in &nodes {
        if let Some(node) = doc.nodes.get(id) {
            for child in &node.children {
                if nodes.contains(child) {
                    children_with_parent.insert(child.as_str());
                }
            }
        }
    }
    let roots = nodes
        .iter()
        .filter(|id| !children_with_parent.contains(id.as_str()))
        .cloned()
        .collect();
    let needs_full = nodes.iter().any(|id| {
        doc.nodes.get(id).is_some_and(|node| {
            node.repeat.is_some() || node.spatial.is_some() || node.connector.is_some()
        })
    });
    Some(PageScope {
        page_id: page_id.to_owned(),
        nodes,
        roots,
        needs_full,
    })
}

/// The authored graph and its resources stay whole. Materialize the requested
/// instances and their dependencies without constructing every other page.
pub(crate) fn for_shared_document(doc: &Document, page: &str) -> Option<PageScope> {
    if !doc.has_raster_assets() || doc.pages.len() < 2 || !doc.animations.is_empty() {
        return None;
    }
    let scope = collect(doc, page)?;
    if scope.needs_full {
        return None;
    }
    Some(scope)
}

pub(crate) fn prepare(
    doc: &mut Document,
    fonts: &crate::font::Fonts,
    scope: &PageScope,
) -> Result<(), String> {
    crate::design_system::resolve_authored(doc)?;
    crate::components::resolve_roots(doc, Some(&scope.nodes))?;
    crate::layout::resolve_roots(doc, fonts, Some(&scope.roots))?;
    crate::curve_boolean::resolve_roots(doc, fonts, Some(&scope.roots))?;
    crate::components::check_budget(doc)?;
    doc.validate()
}
