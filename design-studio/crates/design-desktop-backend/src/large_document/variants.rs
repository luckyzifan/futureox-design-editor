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
            choices.insert(option["do_objectID"].as_str().unwrap());
        }
        axes.insert(axis["do_objectID"].as_str().unwrap(), choices);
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

pub(super) fn accepts_swap(
    doc: &Document,
    old: &Node,
    next: &Node,
    members: &BTreeMap<String, String>,
) -> bool {
    let (Some(a), Some(b)) = (&old.instance, &next.instance) else {
        return false;
    };
    let (Some(source), Some(target)) = (members.get(&a.component_id), members.get(&b.component_id))
    else {
        return false;
    };
    if !doc.nodes[source].component_set
        || !doc.nodes[target].component_set
        || a.property_values != b.property_values
        || a.overrides != b.overrides
        || a.slot_contents != b.slot_contents
    {
        return false;
    }
    if source == target {
        return true;
    }

    // Between sets a similarly named layer key may have another identity.
    // Accept uncustomized local placements, never migrate unresolved slots
    // or overrides or mutate definitions from the cold dependency page.
    if !a.slot_contents.is_empty()
        || !a.property_values.is_empty()
        || a.overrides.iter().any(|(key, fields)| {
            key != "$root"
                || fields
                    .keys()
                    .any(|k| !matches!(k.as_str(), "width" | "height" | "transform" | "name"))
        })
    {
        return false;
    }
    let Some(metadata) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("nodeMetadata"))
    else {
        return false;
    };
    if metadata[&old.id]["bindings"]
        .get("sketchStaleOverrides")
        .is_some()
    {
        return false;
    }
    for id in [&a.component_id, &b.component_id] {
        let data = &metadata[id]["bindings"];
        if data.get("sketchForeignLibraryID").is_some()
            || !data
                .get("symbolID")
                .and_then(Value::as_str)
                .is_some_and(uuid)
        {
            return false;
        }
    }
    let mut required = HashSet::from([old.id.as_str(), source.as_str(), target.as_str()]);
    let mut pending: Vec<_> = doc.pages[0].children.iter().collect();
    while let Some(id) = pending.pop() {
        required.remove(id.as_str());
        if required.is_empty() {
            return true;
        }
        pending.extend(doc.nodes[id].children.iter());
    }
    false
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
