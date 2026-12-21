use super::{BTreeMap, Document, HashMap, Node, TemplateMember, Value, build_template_lookup};

pub(super) fn instance_override_swaps(
    overrides: &crate::components::Overrides,
) -> BTreeMap<String, String> {
    overrides
        .iter()
        .filter_map(|(path, fields)| {
            fields
                .get("swapComponent")
                .and_then(Value::as_str)
                .map(|id| (path.clone(), id.to_string()))
        })
        .collect()
}

fn find_template_member<'a>(doc: &'a Document, comp_id: &str, key: &str) -> Option<&'a Node> {
    let root = doc.nodes.get(comp_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    while let Some(cid) = stack.pop() {
        let child = doc.nodes.get(cid)?;
        if child.component_key.as_deref() == Some(key) || child.id == key {
            return Some(child);
        }
        if child.instance.is_none() {
            stack.extend(child.children.iter().map(String::as_str));
        }
    }
    None
}

pub(super) fn resolve_override_template_cached<'a>(
    doc: &'a Document,
    templates: &HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    root_comp_id: &str,
    key_path: &str,
    swaps: &BTreeMap<String, String>,
) -> Option<(Vec<&'a Node>, &'a Node)> {
    if key_path == "$root" {
        let root = doc.nodes.get(root_comp_id)?;
        return Some((Vec::new(), root));
    }
    let segments: Vec<&str> = key_path.split('/').collect();
    let mut cur_comp = swaps
        .get("$root")
        .map(String::as_str)
        .unwrap_or(root_comp_id);
    doc.nodes.get(cur_comp)?;
    let mut path = Vec::with_capacity(segments.len());
    let mut target = doc.nodes.get(cur_comp)?;
    for (idx, seg) in segments.iter().enumerate() {
        target = if let Some(lookup) = templates.get(cur_comp) {
            lookup.get(seg).map(|(node, _)| *node)?
        } else {
            find_template_member(doc, cur_comp, seg)?
        };
        path.push(target);
        if idx + 1 < segments.len() {
            // A nested `swapComponent` override changes which component
            // owns the next path segment; the template instance's old
            // default component must not be searched.
            let prefix = segments[..=idx].join("/");
            cur_comp = match swaps.get(&prefix) {
                Some(swapped) => swapped.as_str(),
                None => target.instance.as_ref()?.component_id.as_str(),
            };
        }
    }
    Some((path, target))
}

pub(super) fn resolve_override_template_lazy<'a>(
    doc: &'a Document,
    templates: &mut HashMap<&'a str, HashMap<&'a str, TemplateMember<'a>>>,
    root_comp_id: &str,
    key_path: &str,
    swaps: &BTreeMap<String, String>,
) -> Option<(Vec<&'a Node>, &'a Node)> {
    if key_path == "$root" {
        let root = doc.nodes.get(root_comp_id)?;
        return Some((Vec::new(), root));
    }
    let segments: Vec<&str> = key_path.split('/').collect();
    let mut cur_comp = swaps
        .get("$root")
        .map(String::as_str)
        .unwrap_or(root_comp_id);
    doc.nodes.get(cur_comp)?;
    let mut path = Vec::with_capacity(segments.len());
    let mut target = doc.nodes.get(cur_comp)?;
    for (idx, seg) in segments.iter().enumerate() {
        let lookup = templates
            .entry(doc.nodes.get(cur_comp)?.id.as_str())
            .or_insert_with(|| build_template_lookup(doc, cur_comp));
        target = lookup.get(seg).map(|(node, _)| *node)?;
        path.push(target);
        if idx + 1 < segments.len() {
            let prefix = segments[..=idx].join("/");
            cur_comp = match swaps.get(&prefix) {
                Some(swapped) => swapped.as_str(),
                None => target.instance.as_ref()?.component_id.as_str(),
            };
        }
    }
    Some((path, target))
}
