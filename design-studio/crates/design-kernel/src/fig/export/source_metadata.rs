use super::{Document, Node, Value};

pub(super) fn is_fig_source_doc(doc: &Document) -> bool {
    doc.design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|r| r.get("source"))
        .and_then(Value::as_str)
        == Some("figma")
}

pub(super) fn has_fig_node_binding(doc: &Document, node: &Node, key: &str) -> bool {
    node.bindings.contains_key(key)
        || doc
            .design_system
            .as_ref()
            .and_then(|s| s.sketch_containers.get("nodeMetadata"))
            .and_then(|m| m.get(&node.id))
            .and_then(|entry| entry.get("bindings"))
            .and_then(|b| b.get(key))
            .is_some()
}

pub(super) fn has_fig_node_untranslated(doc: &Document, node: &Node, needle: &str) -> bool {
    let contains = |list: &[String]| list.iter().any(|item| item.contains(needle));
    if node
        .bindings
        .get("figUntranslated")
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .is_some_and(|list| contains(&list))
    {
        return true;
    }
    let Some(entry) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("nodeMetadata"))
        .and_then(|m| m.get(&node.id))
    else {
        return false;
    };
    if entry
        .get("bindings")
        .and_then(|bindings| bindings.get("figUntranslated"))
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .is_some_and(|list| contains(&list))
    {
        return true;
    }
    entry
        .get("untranslated")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .any(|item| item.contains(needle))
        })
}
