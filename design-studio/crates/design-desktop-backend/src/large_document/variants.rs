//! A source transaction may update only catalogs already owned by the
//! selected page or subtree. Cold dependencies remain read-only.
use super::*;
use futureox_design_kernel::scene::{Document, Node};

const PROPERTIES: &str = "sketchVariantProperties";
const INACTIVE: &str = "sketchInactiveVariantSpecs";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Catalog {
    properties: String,
    pub(super) inactive: Option<String>,
}

fn properties<'a>(doc: &'a Document, id: &str) -> Option<&'a Value> {
    doc.design_system
        .as_ref()?
        .sketch_containers
        .get("nodeMetadata")?
        .get(id)?
        .get("bindings")?
        .get(PROPERTIES)
}

fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn named(obj: &Value, class: &str, seen: &mut HashSet<String>) -> bool {
    obj.as_object()
        .is_some_and(|v| v.len() == if class == "variantProperty" { 4 } else { 3 })
        && obj["_class"] == class
        && obj["name"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= 128)
        && obj["do_objectID"]
            .as_str()
            .is_some_and(|id| uuid(id) && seen.insert(id.to_ascii_uppercase()))
}
pub(super) fn set_catalog(
    doc: &mut Document,
    id: &str,
    change: &Catalog,
    members: &BTreeMap<String, String>,
) -> Result<()> {
    let invalid = || issue("Invalid source variant catalog");
    if properties(doc, id).is_none() {
        return Err(invalid());
    }
    let p: Vec<Value> = serde_json::from_str(&change.properties).map_err(issue)?;
    let mut ids = HashSet::new();
    let mut labels = HashSet::new();
    let mut axes = BTreeMap::new();
    if p.len() > 16 {
        return Err(invalid());
    }
    for axis in &p {
        if !named(axis, "variantProperty", &mut ids) || !labels.insert(axis["name"].as_str()) {
            return Err(invalid());
        }
        let mut labels = HashSet::new();
        let mut choices = HashSet::new();
        for option in axis["values"].as_array().ok_or_else(invalid)? {
            if !named(option, "variantPropertyValue", &mut ids)
                || !labels.insert(option["name"].as_str())
            {
                return Err(invalid());
            }
            choices.insert(option["do_objectID"].as_str().ok_or_else(invalid)?);
        }
        axes.insert(axis["do_objectID"].as_str().ok_or_else(invalid)?, choices);
    }
    if let Some(raw) = &change.inactive {
        let specs: BTreeMap<String, Option<BTreeMap<String, String>>> =
            serde_json::from_str(raw).map_err(issue)?;
        if specs.len()
            != members
                .values()
                .filter(|owner| owner.as_str() == id)
                .count()
        {
            return Err(invalid());
        }
        for (member, spec) in specs {
            if members.get(&member).is_none_or(|owner| owner != id) {
                return Err(invalid());
            }
            for (axis, value) in spec.into_iter().flatten() {
                if !axes
                    .get(axis.as_str())
                    .is_some_and(|ids| ids.contains(value.as_str()))
                {
                    return Err(invalid());
                }
            }
        }
    }
    let system = doc.design_system.as_mut().ok_or_else(invalid)?;
    let metadata = system
        .sketch_containers
        .get_mut("nodeMetadata")
        .ok_or_else(invalid)?;
    let fields = metadata[id]["bindings"]
        .as_object_mut()
        .ok_or_else(invalid)?;
    fields.insert(PROPERTIES.into(), json!(change.properties));
    if let Some(inactive) = &change.inactive {
        fields.insert(INACTIVE.into(), json!(inactive));
    } else {
        fields.remove(INACTIVE);
    }
    Ok(())
}

/// Baseline has already passed the kernel tree checks.
pub(super) fn membership(doc: &Document) -> BTreeMap<String, String> {
    let mut membership = BTreeMap::new();
    for set in doc
        .nodes
        .values()
        .filter(|n| n.kind == "section" && properties(doc, &n.id).is_some())
    {
        let mut pending: Vec<_> = set.children.iter().collect();
        while let Some(id) = pending.pop() {
            let n = &doc.nodes[id];
            if n.component.is_some() {
                membership.insert(id.clone(), set.id.clone());
            } else if n.kind == "section" && !n.component_set && properties(doc, id).is_none() {
                pending.extend(n.children.iter());
            }
        }
    }
    membership
}

/// Match only unique siblings at every level. Position, sibling order and
/// user-controlled path delimiters cannot disambiguate a different layer.
fn matching_layers<'a>(
    doc: &'a Document,
    a: &Node,
    b: &Node,
) -> BTreeMap<String, (&'a Node, &'a Node)> {
    let children = |parent: &Node| {
        let mut pairs = BTreeMap::new();
        for id in &parent.children {
            let n = &doc.nodes[id];
            if !n.name.trim().is_empty() {
                pairs
                    .entry((&n.kind, &n.name, n.instance.is_some()))
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some(n));
            }
        }
        pairs
    };
    let mut result = BTreeMap::new();
    let mut pending = vec![(a, b)];
    while let Some((source, target)) = pending.pop() {
        let targets = children(target);
        for (name, old) in children(source) {
            if let (Some(old), Some(Some(new))) = (old, targets.get(&name)) {
                let key = old.component_key.as_ref().unwrap_or(&old.id);
                result.insert(key.clone(), (old, *new));
                if old.instance.is_none() {
                    pending.push((old, *new));
                }
            }
        }
    }
    result
}

pub(super) type OverrideNames = BTreeMap<String, String>;

#[derive(Default, PartialEq)]
pub(super) struct Swap {
    pub(super) names: OverrideNames,
    pub(super) masters: std::collections::BTreeSet<String>,
}

/// This setting is native-only. Read just its bounded source field, never
/// the master's cold children, and reject ambiguous master records.
pub(super) fn check_target(s: &Session, p: usize, id: &str) -> Result<()> {
    let mut entries = s.parts[p]
        .index
        .entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.id.eq_ignore_ascii_case(id));
    let (index, _) = entries
        .next()
        .ok_or_else(|| issue("Sketch override target is not local"))?;
    if entries.next().is_some() {
        return Err(issue("Sketch override target is ambiguous"));
    }
    let record = s.parts[p].index.entry(index, &s.directory)?;
    if let Some(flag) = record.fields.iter().find(|f| f.key == "allowsOverrides") {
        let value = projection::read_window(s, p, flag.value, 16)?;
        if !serde_json::from_slice::<bool>(&value).map_err(issue)? {
            return Err(issue("This Sketch component does not allow overrides"));
        }
    }
    Ok(())
}

/// Prove the requested remap against real, locally owned masters. The
/// host independently verifies each matching source identity and value.
pub(super) fn swap_names(
    doc: &Document,
    old: &Node,
    next: &Node,
    members: &BTreeMap<String, String>,
) -> Option<Swap> {
    let (a, b) = (old.instance.as_ref()?, next.instance.as_ref()?);
    let (source, target) = (members.get(&a.component_id)?, members.get(&b.component_id)?);
    if !doc.nodes[source].component_set
        || !doc.nodes[target].component_set
        || a.component_id == b.component_id
        || a.property_values != b.property_values
        || a.overrides.len() != b.overrides.len()
        || a.slot_contents != b.slot_contents
    {
        return None;
    }
    if source == target
        && a.overrides == b.overrides
        && a.overrides.keys().all(|key| key == "$root")
    {
        return Some(Swap::default());
    }
    // Authored slot content cannot be represented by native overrideValues.
    if !a.slot_contents.is_empty()
        || !a.property_values.is_empty()
        || a.overrides.get("$root") != b.overrides.get("$root")
        || a.overrides.get("$root").is_some_and(|fields| {
            fields
                .keys()
                .any(|k| !matches!(k.as_str(), "width" | "height" | "transform" | "name"))
        })
    {
        return None;
    }
    let metadata = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("nodeMetadata"))?;
    if metadata[&old.id]["bindings"]
        .get("sketchStaleOverrides")
        .is_some()
    {
        return None;
    }
    // Template traversal must not make a cold definition writable. All
    // participating masters and the replacement itself must be page-owned.
    let mut owned = HashSet::new();
    let mut pending: Vec<_> = doc.pages[0].children.iter().collect();
    while let Some(id) = pending.pop() {
        if metadata[id]["bindings"]
            .get("sketchForeignLibraryID")
            .is_some()
        {
            continue;
        }
        if owned.insert(id.as_str()) {
            pending.extend(doc.nodes[id].children.iter());
        }
    }
    let local = |id: &str| {
        owned.contains(id)
            && doc.nodes.get(id).is_some_and(|n| n.component.is_some())
            && metadata[id]["bindings"]["symbolID"]
                .as_str()
                .is_some_and(uuid)
    };
    if !owned.contains(old.id.as_str())
        || !owned.contains(source.as_str())
        || !owned.contains(target.as_str())
        || !local(&a.component_id)
        || !local(&b.component_id)
    {
        return None;
    }
    let mut templates = BTreeMap::new();
    let mut swap = Swap::default();
    let mut seen = HashSet::new();
    for (key, fields) in &a.overrides {
        if key == "$root" {
            continue;
        }
        let parts: Vec<_> = key.split('/').collect();
        if fields.is_empty() || parts.len() > 64 {
            return None;
        }
        let mut left = a.component_id.as_str();
        let mut right = b.component_id.as_str();
        let mut old_ids = Vec::new();
        let mut new_ids = Vec::new();
        let mut keys = Vec::new();
        let mut scopes = Vec::new();
        for (i, part) in parts.iter().enumerate() {
            if !local(left) || !local(right) {
                return None;
            }
            scopes.push(right);
            swap.masters.insert(right.to_owned());
            let matches = templates
                .entry((left, right))
                .or_insert_with(|| matching_layers(doc, &doc.nodes[left], &doc.nodes[right]));
            let (from, to) = *matches.get(*part)?;
            if !uuid(&from.id) || !uuid(&to.id) {
                return None;
            }
            old_ids.push(from.id.as_str());
            new_ids.push(to.id.as_str());
            keys.push(to.component_key.as_deref().unwrap_or(&to.id));
            let destination = keys.join("/");
            if i + 1 < parts.len() {
                let from_instance = from.instance.as_ref()?;
                let to_instance = to.instance.as_ref()?;
                // A replacement in the outer override tree selects the
                // actual master of the nested scope, not the default one.
                // More complex customizations on the inner template itself
                // must not be reinterpreted as the outer owner's defaults.
                for inner in [from_instance, to_instance] {
                    if !local(&inner.component_id)
                        || !inner.overrides.is_empty()
                        || !inner.slot_contents.is_empty()
                        || !inner.property_values.is_empty()
                    {
                        return None;
                    }
                }
                let old_key = parts[..=i].join("/");
                let first = a
                    .overrides
                    .get(&old_key)
                    .and_then(|v| v.get("swapComponent"));
                let second = b
                    .overrides
                    .get(&destination)
                    .and_then(|v| v.get("swapComponent"));
                if first != second {
                    return None;
                }
                left = first
                    .and_then(Value::as_str)
                    .unwrap_or(&from_instance.component_id);
                right = second
                    .and_then(Value::as_str)
                    .unwrap_or(&to_instance.component_id);
                continue;
            }
            if b.overrides.get(&destination) != Some(fields) || !seen.insert(destination) {
                return None;
            }
            for (field, value) in fields {
                let suffix = match field.as_str() {
                    "text" if from.kind == "text" && value.is_string() => "stringValue",
                    "visible" if value.is_boolean() => "isVisible",
                    "swapComponent"
                        if from
                            .instance
                            .as_ref()
                            .is_some_and(|n| local(&n.component_id))
                            && to.instance.as_ref().is_some_and(|n| local(&n.component_id))
                            && value.as_str().is_some_and(local) =>
                    {
                        "symbolID"
                    }
                    _ => return None,
                };
                for (j, scope) in scopes.iter().enumerate() {
                    if let Some(raw) = metadata[*scope]["bindings"].get("sketchOverrideProperties")
                    {
                        let relative = format!("{}_{suffix}", new_ids[j..].join("/"));
                        let options: Vec<Value> = serde_json::from_str(raw.as_str()?).ok()?;
                        if options
                            .iter()
                            .any(|v| v["overrideName"] == relative && v["canOverride"] != true)
                        {
                            return None;
                        }
                    }
                }
                let old = format!("{}_{suffix}", old_ids.join("/"));
                let new = format!("{}_{suffix}", new_ids.join("/"));
                if swap.names.insert(old, new).is_some() {
                    return None;
                }
            }
        }
    }
    Some(swap)
}

/// Keep raw values, unknown per-override fields and native ordering. Before
/// touching the names, require both codecs and the source to agree exactly
/// on all participating overrides (including counts and unique identities).
pub(super) fn rebase_overrides(
    names: &OverrideNames,
    original: &RawValue,
    before: &Value,
    after: &Value,
) -> Result<Box<RawValue>> {
    let invalid = || issue("Sketch source override mapping is ambiguous or incomplete");
    let index = |data: &Value| -> Result<BTreeMap<String, Value>> {
        let mut map = BTreeMap::new();
        for entry in data.as_array().ok_or_else(invalid)? {
            let name = entry["overrideName"]
                .as_str()
                .ok_or_else(invalid)?
                .to_owned();
            if map.insert(name, entry["value"].clone()).is_some() {
                return Err(invalid());
            }
        }
        if map.len() != names.len() {
            return Err(invalid());
        }
        Ok(map)
    };
    let mut a = index(before)?;
    let mut b = index(after)?;
    let mut raw: Vec<Box<RawValue>> = serde_json::from_str(original.get()).map_err(issue)?;
    for item in &mut raw {
        let original: Value = serde_json::from_str(item.get()).map_err(issue)?;
        let name = original["overrideName"].as_str().ok_or_else(invalid)?;
        let next = names.get(name).ok_or_else(invalid)?;
        let value = a.remove(name).ok_or_else(invalid)?;
        let number_flag = name.ends_with("_isVisible")
            && value
                .as_bool()
                .is_some_and(|v| original["value"].as_u64() == Some(u64::from(v)));
        if (!number_flag && original["value"] != value) || b.remove(next) != Some(value) {
            return Err(invalid());
        }
        let changed = projection::raw_object_units(
            item.get().as_bytes(),
            &json!({"overrideName":name}),
            &json!({"overrideName":next}),
            None,
        )?;
        *item = RawValue::from_string(String::from_utf8(changed).map_err(issue)?).map_err(issue)?;
    }
    if !a.is_empty() || !b.is_empty() {
        return Err(invalid());
    }
    serde_json::value::to_raw_value(&raw).map_err(issue)
}

/// A property catalog contains its own indexed UUIDs. Read that one bounded
/// field explicitly, without widening the general property window.
pub(super) fn include_catalog(
    s: &Session,
    p: usize,
    n: usize,
    original: &mut String,
    omitted: &mut Vec<String>,
) -> Result<()> {
    if !omitted.iter().any(|k| k == "variantProperties") {
        return Ok(());
    }
    let field = s.parts[p]
        .index
        .entry(n, &s.directory)?
        .fields
        .into_iter()
        .find(|f| f.key == "variantProperties")
        .ok_or_else(|| issue("Missing source catalog"))?;
    if field.value.len() > 2 * 1024 * 1024 {
        return Err(issue("Variant catalog exceeds the source edit limit"));
    }
    let bytes = projection::read_window(s, p, field.value, 2 * 1024 * 1024)?;
    let mut record: BTreeMap<String, Box<RawValue>> =
        serde_json::from_str(original).map_err(issue)?;
    record.insert(
        "variantProperties".into(),
        serde_json::from_slice(&bytes).map_err(issue)?,
    );
    *original = serde_json::to_string(&record).map_err(issue)?;
    omitted.retain(|k| k != "variantProperties");
    Ok(())
}
