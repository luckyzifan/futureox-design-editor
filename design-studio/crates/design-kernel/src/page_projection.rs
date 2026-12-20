//! Closed page projection for cold unmanaged CPU display.
//!
//! The full document stays intact on the engine. A cold render of one page
//! materializes only that page's authored subtree and the component/style
//! dependencies it references, then runs the ordinary layout/resolve pipeline
//! on that closed projection. Generated instance ids, layout roots, mode
//! contexts and design-system resources are unchanged, so the resulting pixels
//! and spatial-query ids match whole-document resolution. Documents with
//! cross-page features that cannot be closed locally decline the projection
//! (return `None`) and continue through the complete resolver.
use crate::{
    components::PropertyKind,
    scene::{Document, DocumentNodes, Node, Page},
};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

fn add_id<'a>(
    id: &str,
    nodes: &'a DocumentNodes,
    included: &mut HashSet<&'a str>,
    queue: &mut VecDeque<&'a str>,
) {
    if let Some((key, _)) = nodes.get_key_value(id)
        && included.insert(key.as_str())
    {
        queue.push_back(key.as_str());
    }
}

fn add_component_value<'a>(
    value: &Value,
    nodes: &'a DocumentNodes,
    included: &mut HashSet<&'a str>,
    queue: &mut VecDeque<&'a str>,
) {
    match value {
        Value::String(id) => {
            if nodes
                .get(id)
                .is_some_and(|node| node.component.is_some() || node.component_set)
            {
                add_id(id.as_str(), nodes, included, queue);
            }
        }
        Value::Array(values) => {
            for value in values {
                add_component_value(value, nodes, included, queue);
            }
        }
        Value::Object(values) => {
            for value in values.values() {
                add_component_value(value, nodes, included, queue);
            }
        }
        _ => {}
    }
}

fn add_instance_swap_default<'a>(
    property: &crate::components::Property,
    nodes: &'a DocumentNodes,
    included: &mut HashSet<&'a str>,
    queue: &mut VecDeque<&'a str>,
) {
    if property.kind != PropertyKind::InstanceSwap {
        return;
    }
    add_component_value(&property.default_value, nodes, included, queue);
    for value in &property.preferred_values {
        if nodes
            .get(value.as_str())
            .is_some_and(|node| node.component.is_some())
        {
            add_id(value.as_str(), nodes, included, queue);
        }
    }
}

fn included_has_cross_page_reference(node: &Node) -> bool {
    node.fills
        .iter()
        .chain(node.strokes.iter().map(|stroke| &stroke.paint))
        .any(|paint| paint.kind == "pattern" || paint.source_node_id.is_some())
}

/// Build a closed render document for `page_id`, or return `None` when the
/// document needs the ordinary whole-document resolver.
#[cfg(test)]
pub(crate) fn build(source: &Document, page_id: &str) -> Result<Option<Document>, String> {
    build_with_index(source, page_id, None)
}

pub(crate) fn build_with_index(
    source: &Document,
    page_id: &str,
    index: Option<&crate::render_index::RenderIndex>,
) -> Result<Option<Document>, String> {
    if source.color_management.is_some()
        || !source.animations.is_empty()
        || source.prototype.is_some()
    {
        return Ok(None);
    }
    let Some(target_page) = source.pages.iter().find(|page| page.id == page_id) else {
        return Ok(None);
    };
    // These features resolve across page boundaries or construct document-wide
    // derived graphs; keep the complete resolver for them.
    let has_cross_page_features = if let Some(idx) = index {
        idx.has_connectors
            || idx.has_repeats
            || idx.has_spatial
            || idx.has_vector_brush
            || idx.has_mask_chain
    } else {
        source.nodes.values().any(|node| {
            node.connector.is_some()
                || node.repeat.is_some()
                || node.spatial.is_some()
                || node.vector_brush.is_some()
                || node.mask_chain.is_some()
        })
    };
    if has_cross_page_features {
        return Ok(None);
    }

    let nodes = &source.nodes;
    let fallback_parent: Option<HashMap<&str, &str>> = if index.is_some() {
        None
    } else {
        let mut parent: HashMap<&str, &str> = HashMap::with_capacity(nodes.len());
        for node in nodes.values() {
            for child in &node.children {
                parent.insert(child.as_str(), node.id.as_str());
            }
        }
        Some(parent)
    };
    let parent_of = |id: &str| -> Option<&str> {
        if let Some(idx) = index {
            idx.parents.parent_of(id)
        } else {
            fallback_parent
                .as_ref()
                .and_then(|map| map.get(id).copied())
        }
    };

    let mut included = HashSet::<&str>::new();
    let mut queue = VecDeque::<&str>::new();
    for child in &target_page.children {
        add_id(child.as_str(), nodes, &mut included, &mut queue);
    }
    loop {
        while let Some(id) = queue.pop_front() {
            let Some(node) = nodes.get(id) else {
                return Ok(None);
            };
            for child in &node.children {
                add_id(child.as_str(), nodes, &mut included, &mut queue);
            }
            if let Some(instance) = &node.instance {
                add_id(
                    instance.component_id.as_str(),
                    nodes,
                    &mut included,
                    &mut queue,
                );
                for roots in instance.slot_contents.values() {
                    for root in roots {
                        add_id(root.as_str(), nodes, &mut included, &mut queue);
                    }
                }
                for fields in instance.overrides.values() {
                    if let Some(swap) = fields.get("swapComponent").and_then(Value::as_str) {
                        add_id(swap, nodes, &mut included, &mut queue);
                    }
                    if let Some(values) = fields.get("propertyValues") {
                        add_component_value(values, nodes, &mut included, &mut queue);
                    }
                }
                for value in instance.property_values.values() {
                    add_component_value(value, nodes, &mut included, &mut queue);
                }
            }
            if let Some(component) = &node.component {
                for property in component.properties.values() {
                    add_instance_swap_default(property, nodes, &mut included, &mut queue);
                }
            }
            for property in node.component_set_properties.values() {
                add_instance_swap_default(property, nodes, &mut included, &mut queue);
            }
        }
        // A main component owned by a variant set needs the set to resolve its
        // effective properties and validate sibling members. Pull in the whole
        // set subtree when that container was reached only through an instance.
        let mut extra_sets: Vec<&str> = Vec::new();
        for &id in &included {
            if let Some(parent_id) = parent_of(id)
                && nodes[parent_id].component_set
                && !included.contains(parent_id)
            {
                extra_sets.push(parent_id);
            }
        }
        let before = included.len();
        for id in extra_sets {
            add_id(id, nodes, &mut included, &mut queue);
        }
        if included.len() == before {
            break;
        }
    }
    for &id in &included {
        let Some(node) = nodes.get(id) else {
            return Ok(None);
        };
        if included_has_cross_page_reference(node) {
            return Ok(None);
        }
    }

    let mut target_reachable: HashSet<&str> = HashSet::with_capacity(target_page.children.len());
    let mut stack: Vec<&str> = target_page.children.iter().map(String::as_str).collect();
    while let Some(id) = stack.pop() {
        if !target_reachable.insert(id) {
            continue;
        }
        let Some(node) = nodes.get(id) else {
            return Ok(None);
        };
        stack.extend(node.children.iter().map(String::as_str));
    }

    let mut top_page: Option<HashMap<&str, usize>> = None;
    let mut dependency_roots: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for &id in &included {
        if target_reachable.contains(id) {
            continue;
        }
        let direct_parent = parent_of(id);
        if direct_parent.is_some_and(|parent_id| included.contains(parent_id)) {
            continue;
        }
        let mut top = id;
        let mut ancestor = direct_parent;
        while let Some(parent_id) = ancestor {
            if !nodes[parent_id].variable_modes.is_empty() {
                return Ok(None);
            }
            top = parent_id;
            ancestor = parent_of(parent_id);
        }
        let top_page_map = top_page.get_or_insert_with(|| {
            let mut map = HashMap::new();
            for (index, page) in source.pages.iter().enumerate() {
                for child in &page.children {
                    map.insert(child.as_str(), index);
                }
            }
            map
        });
        let Some(page_index) = top_page_map.get(top).copied() else {
            return Ok(None);
        };
        dependency_roots
            .entry(page_index)
            .or_default()
            .push(id.to_owned());
    }
    for roots in dependency_roots.values_mut() {
        roots.sort_unstable();
    }

    let mut pages = vec![target_page.clone()];
    for (page_index, roots) in dependency_roots {
        let original = &source.pages[page_index];
        if original.id == target_page.id {
            return Ok(None);
        }
        pages.push(Page {
            guides: original.guides.clone(),
            variable_modes: original.variable_modes.clone(),
            id: original.id.clone(),
            name: original.name.clone(),
            children: roots,
            background: original.background.clone(),
        });
    }

    let mut projection_nodes = BTreeMap::new();
    for &id in &included {
        let Some(node) = nodes.get(id) else {
            return Ok(None);
        };
        projection_nodes.insert(id.to_owned(), node.clone());
    }
    let design_system = source.design_system.as_ref().map(|system| {
        let mut system = system.clone();
        if let Some(metadata) = system
            .sketch_containers
            .get_mut("nodeMetadata")
            .and_then(Value::as_object_mut)
        {
            metadata.retain(|id, _| included.contains(id.as_str()));
        }
        if let Some(layouts) = system
            .sketch_containers
            .get_mut("textSourceLayouts")
            .and_then(Value::as_object_mut)
        {
            layouts.retain(|id, _| included.contains(id.as_str()));
        }
        system
    });
    Ok(Some(Document {
        fd_compatibility: source.fd_compatibility.clone(),
        reviews: Vec::new(),
        design_system,
        prototype: None,
        schema_version: source.schema_version,
        color_management: None,
        raster_profile: source.raster_profile,
        id: source.id.clone(),
        name: source.name.clone(),
        pages,
        nodes: DocumentNodes::from(projection_nodes),
        fonts: source.fonts.clone(),
        animations: Vec::new(),
    }))
}

#[cfg(test)]
mod tests;
