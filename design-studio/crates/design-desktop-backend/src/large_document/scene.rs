//! Derived page working sets. Original JSON and assets remain in source storage;
//! conversion windows and ordinary live-scene admission are independent bounds.
use super::*;
use futureox_design_kernel::{capacity, fidelity::RasterProfile, interop, scene::Document};
use std::collections::{BTreeSet, HashMap};

pub(super) struct Scene {
    pub key: String,
    pub revision: u64,
    pub document: Document,
    pub bytes: u64,
    pub hash: String,
    pub path: PathBuf,
    page_range: Option<PageRange>,
    retained_links: interop::SketchImageLinks,
    retained_presets: Vec<interop::SketchExportPreset>,
    retained_node_metadata: BTreeMap<String, Value>,
}
/// Non-`Option` `#[serde(default, skip_serializing_if = ...)]` fields on
/// `scene::Node` whose omission in TS means "reset to default". Removing the
/// key on explicit `null` lets serde reconstruct the exact default while
/// keeping genuine invalid types and required fields fail-closed.
const OPTIONAL_DEFAULT_NODE_PATCH_FIELDS: &[&str] = &[
    "exportSettings",
    "layoutGrids",
    "textRuns",
    "guides",
    "bindings",
    "styleRefs",
    "variableModes",
    "componentSet",
    "componentSetProperties",
    "constrainProportions",
    "autoCorners",
    futureox_design_kernel::components::SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY,
    "graphic",
    "cornerRadius",
    "pathOffset",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NodeEdit {
    patch: BTreeMap<String, Value>,
    #[serde(default)]
    geometry_scale: Option<[f64; 2]>,
    #[serde(default)]
    variant_catalog: Option<variants::Catalog>,
    #[serde(default)]
    export_bindings: Option<BTreeMap<String, Option<String>>>,
}

fn apply_export_bindings(
    doc: &mut Document,
    id: &str,
    bindings: &BTreeMap<String, Option<String>>,
) -> Result<()> {
    let format_fields_key = interop::SKETCH_EXPORT_PRESET_BINDINGS[0];
    for (key, value) in bindings {
        if !interop::SKETCH_EXPORT_PRESET_BINDINGS.contains(&key.as_str())
            && key != "exportGroupContentsOnly"
        {
            return Err(issue(format!(
                "Source export metadata {key} is not supported"
            )));
        }
        if let Some(raw) = value {
            if key == format_fields_key {
                if raw.len() > 65536 {
                    return Err(issue("Export format metadata exceeds size limit"));
                }
                let parsed: Vec<Value> = serde_json::from_str(raw).map_err(issue)?;
                if parsed.len() > 16
                    || parsed.iter().any(|entry| {
                        entry.get("index").and_then(Value::as_u64).is_none()
                            || entry.get("fields").and_then(Value::as_object).is_none()
                    })
                {
                    return Err(issue("Invalid export format metadata"));
                }
            } else if raw != "true" && raw != "false" {
                return Err(issue("Invalid export binding flag"));
            }
        }
    }
    for (key, value) in bindings {
        if let Some(raw) = value {
            let metadata = doc
                .design_system
                .get_or_insert_with(Default::default)
                .sketch_containers
                .entry("nodeMetadata".into())
                .or_insert_with(|| Value::Object(serde_json::Map::new()))
                .as_object_mut()
                .ok_or_else(|| issue("Invalid source node metadata"))?;
            let entry = metadata
                .entry(id.to_owned())
                .or_insert_with(|| Value::Object(serde_json::Map::new()))
                .as_object_mut()
                .ok_or_else(|| issue("Invalid source node metadata"))?;
            let map = entry
                .entry("bindings")
                .or_insert_with(|| Value::Object(serde_json::Map::new()))
                .as_object_mut()
                .ok_or_else(|| issue("Invalid source node metadata"))?;
            map.insert(key.clone(), json!(raw));
        } else if let Some(system) = doc.design_system.as_mut()
            && let Some(metadata) = system
                .sketch_containers
                .get_mut("nodeMetadata")
                .and_then(Value::as_object_mut)
        {
            if let Some(entry) = metadata.get_mut(id).and_then(Value::as_object_mut) {
                if let Some(map) = entry.get_mut("bindings").and_then(Value::as_object_mut) {
                    map.remove(key);
                    if map.is_empty() {
                        entry.remove("bindings");
                    }
                }
                if entry.is_empty() {
                    metadata.remove(id);
                }
            }
            if metadata.is_empty() {
                system.sketch_containers.remove("nodeMetadata");
            }
        }
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageEdit {
    nodes: BTreeMap<String, NodeEdit>,
    #[serde(default)]
    page_color: Option<page_color::Change>,
    #[serde(default)]
    prototype_interactions:
        Option<BTreeMap<String, Vec<futureox_design_kernel::prototype::Interaction>>>,
}

// The shared Editor mirrors an instance resize into its $root overrides.
// Accept that paired update without authorizing component replacement or
// edits to descendants. Native Sketch still receives the real frame extent.
fn instance_resize_only(
    old: &futureox_design_kernel::scene::Node,
    next: &futureox_design_kernel::scene::Node,
    patch: &BTreeMap<String, Value>,
) -> bool {
    if old.instance == next.instance {
        return true;
    }
    let (Some(a), Some(b)) = (&old.instance, &next.instance) else {
        return false;
    };
    if a.component_id != b.component_id
        || a.property_values != b.property_values
        || a.slot_contents != b.slot_contents
    {
        return false;
    }
    let mut a_overrides = a.overrides.clone();
    let mut b_overrides = b.overrides.clone();
    let a_root = a_overrides.remove("$root").unwrap_or_default();
    let b_root = b_overrides.remove("$root").unwrap_or_default();
    if a_overrides != b_overrides {
        return false;
    }
    a_root.keys().chain(b_root.keys()).all(|field| {
        let before = a_root.get(field);
        let after = b_root.get(field);
        projection::equal(before, after)
            || (["width", "height", "transform"].contains(&field.as_str())
                && patch.get(field).is_some_and(|value| {
                    after.is_none_or(|after| projection::equal(Some(after), Some(value)))
                }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counting_output_preserves_exact_utf8_float_and_escape_sizes() {
        let value = json!({"text":"中文\n\t\"\\🙂", "floats":[-0.0,1e-200,1e20,0.125],"opaque":{"keep":null}});
        assert_eq!(
            serialized_size(&value).unwrap(),
            serde_json::to_vec(&value).unwrap().len()
        );
    }
    #[test]
    fn dependency_roots_keep_original_order_and_only_skip_incoming_duplicates() {
        let mut full: Document = serde_json::from_value(json!({"schemaVersion":1,"id":"s","name":"source","pages":[
            {"id":"p","name":"page","background":"#ffffff","children":[]},
            {"id":"deps","name":"deps","background":"#ffffff","children":["a","b","a"]}],"nodes":{}})).unwrap();
        let mut window = full.clone();
        window.pages[1].children = vec!["b".into(), "c".into(), "c".into(), "d".into()];
        merge_window(&mut full, window).unwrap();
        assert_eq!(full.pages[1].children, ["a", "b", "a", "c", "d"]);
    }
    #[test]
    fn typed_design_system_merge_matches_the_original_json_merge_and_conflict_rules() {
        use futureox_design_kernel::design_system::DesignSystem;
        let first:DesignSystem=serde_json::from_value(json!({"fontSources":{"n":{"runs":{"0":"source-a"}}},
            "sketchContainers":{"assets":{"untouched":[1,-0.0,1e20]},"nodeMetadata":{"a":{"nested":{"x":1}}}}})).unwrap();
        let second:DesignSystem=serde_json::from_value(json!({"fontSources":{"n":{"runs":{"1":"source-b"}}},
            "sketchContainers":{"assets":{"untouched":[1,-0.0,1e20]},"nodeMetadata":{"a":{"nested":{"y":2}},"b":{"retained":"all bytes"}}}})).unwrap();
        let mut oracle = serde_json::to_value(&first).unwrap();
        merge(&mut oracle, serde_json::to_value(&second).unwrap()).unwrap();
        let mut actual = first.clone();
        merge_design_system(&mut actual, second).unwrap();
        assert_eq!(serde_json::to_value(actual).unwrap(), oracle);
        let conflict: DesignSystem = serde_json::from_value(
            json!({"sketchContainers":{"nodeMetadata":{"a":{"nested":{"x":2}}}}}),
        )
        .unwrap();
        assert!(merge_design_system(&mut first.clone(), conflict.clone()).is_err());
        assert!(
            merge(
                &mut serde_json::to_value(first).unwrap(),
                serde_json::to_value(conflict).unwrap()
            )
            .is_err()
        );
    }
    #[test]
    fn shared_window_retention_is_conservative_without_recharging_node_values() {
        let doc:Document=serde_json::from_value(json!({"schemaVersion":16,"id":"source","name":"source","pages":[{"id":"p","name":"page","background":"#ffffff","children":["n"]}],"nodes":{"n":futureox_design_kernel::facet::sample_node("n","frame")}})).unwrap();
        let bytes = serde_json::to_vec(&doc).unwrap().len();
        let added = unique_window_bytes(&doc, &doc, bytes).unwrap();
        assert!(added < bytes);
        assert!(added > 0);
        // The merged identical scene is still bounded from above, including
        // every root/optional metadata field serialized by Document itself.
        assert!(bytes + added >= bytes);
        let mut other = doc.clone();
        other.nodes.get_mut("n").unwrap().width += 1.;
        assert!(
            unique_window_bytes(&doc, &other, serde_json::to_vec(&other).unwrap().len()).is_err()
        );
        other.nodes.clear();
        other.pages[0].children.clear();
        let standalone = serde_json::to_vec(&other).unwrap().len();
        assert_eq!(
            unique_window_bytes(&doc, &other, standalone).unwrap(),
            standalone
        );
    }

    #[test]
    fn instance_resize_keeps_component_identity_and_other_overrides() {
        let mut old = futureox_design_kernel::facet::sample_node("instance", "frame");
        old.instance = Some(
            serde_json::from_value(
                json!({"componentId":"master","overrides":{},"propertyValues":{}}),
            )
            .unwrap(),
        );
        let mut next = old.clone();
        next.width = 120.;
        next.instance.as_mut().unwrap().overrides.insert(
            "$root".into(),
            BTreeMap::from([("width".into(), json!(120))]),
        );
        let patch = BTreeMap::from([("width".into(), json!(120))]);
        assert!(instance_resize_only(&old, &next, &patch));
        assert!(!instance_resize_only(&old, &next, &BTreeMap::new()));
        assert!(!instance_resize_only(
            &old,
            &next,
            &BTreeMap::from([("width".into(), json!(121))])
        ));
        let mut bad = next.clone();
        bad.instance.as_mut().unwrap().component_id = "another".into();
        assert!(!instance_resize_only(&old, &bad, &patch));
        let mut bad = next.clone();
        bad.instance.as_mut().unwrap().overrides.insert(
            "child".into(),
            BTreeMap::from([("width".into(), json!(120))]),
        );
        assert!(!instance_resize_only(&old, &bad, &patch));
        assert!(instance_resize_only(
            &next,
            &old,
            &BTreeMap::from([("width".into(), json!(old.width))])
        ));
        let mut bad = next.clone();
        bad.instance
            .as_mut()
            .unwrap()
            .slot_contents
            .insert("slot".into(), vec!["child".into()]);
        assert!(!instance_resize_only(&old, &bad, &patch));
    }
}
fn merge(a: &mut Value, b: Value) -> Result<()> {
    if *a == b {
        return Ok(());
    }
    if let (Value::Object(a), Value::Object(b)) = (a, b) {
        for (key, value) in b {
            if let Some(previous) = a.get_mut(&key) {
                merge(previous, value)?;
            } else {
                a.insert(key, value);
            }
        }
        Ok(())
    } else {
        Err(issue("Conflicting shared source metadata in page windows"))
    }
}
fn merge_entries<T: PartialEq + Serialize + serde::de::DeserializeOwned>(
    a: &mut BTreeMap<String, T>,
    b: BTreeMap<String, T>,
) -> Result<()> {
    for (key, value) in b {
        if let Some(old) = a.get_mut(&key) {
            if *old != value {
                let mut merged = serde_json::to_value(&*old).map_err(issue)?;
                merge(&mut merged, serde_json::to_value(value).map_err(issue)?)?;
                *old = serde_json::from_value(merged).map_err(issue)?;
            }
        } else {
            a.insert(key, value);
        }
    }
    Ok(())
}
fn merge_design_system(
    a: &mut futureox_design_kernel::design_system::DesignSystem,
    b: futureox_design_kernel::design_system::DesignSystem,
) -> Result<()> {
    merge_entries(&mut a.font_sources, b.font_sources)?;
    merge_entries(&mut a.collections, b.collections)?;
    merge_entries(&mut a.variables, b.variables)?;
    merge_entries(&mut a.active_modes, b.active_modes)?;
    merge_entries(&mut a.styles, b.styles)?;
    merge_entries(&mut a.libraries, b.libraries)?;
    // Large per-node Sketch provenance is already a JSON map. Merge owned
    // incoming entries in place instead of cloning and re-decoding the entire
    // accumulated document metadata for every converted source object.
    for (key, value) in b.sketch_containers {
        if let Some(old) = a.sketch_containers.get_mut(&key) {
            merge(old, value)?;
        } else {
            a.sketch_containers.insert(key, value);
        }
    }
    Ok(())
}
// Conservative serialized retention bound. Subtract only the value bytes of
// exact shared entries; duplicate keys, delimiters and root metadata stay in
// the bound. Never subtract conflicting references or change memory policy.
pub(super) fn serialized_size(value: &impl Serialize) -> Result<usize> {
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 = self
                .0
                .checked_add(bytes.len())
                .ok_or_else(|| io::Error::other("Scene byte overflow"))?;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    serde_json::to_writer(&mut count, value).map_err(issue)?;
    Ok(count.0)
}
fn unique_window_bytes(full: &Document, window: &Document, bytes: usize) -> Result<usize> {
    let mut added = bytes;
    for (id, node) in &window.nodes {
        if let Some(old) = full.nodes.get(id) {
            if old != node {
                return Err(issue("Conflicting source node in page dependency closure"));
            }
            added = added
                .checked_sub(serialized_size(node)?)
                .ok_or_else(|| issue("Scene byte accounting underflow"))?;
        }
    }
    for (id, font) in &window.fonts {
        if let Some(old) = full.fonts.get(id) {
            if old != font {
                return Err(issue("Conflicting source font in page dependency closure"));
            }
            added = added
                .checked_sub(serialized_size(font)?)
                .ok_or_else(|| issue("Scene byte accounting underflow"))?;
        }
    }
    Ok(added)
}

pub(super) fn merge_window(full: &mut Document, mut doc: Document) -> Result<()> {
    full.schema_version = full.schema_version.max(doc.schema_version);
    full.pages[0].children.append(&mut doc.pages[0].children);
    if !doc.pages[1].children.is_empty() {
        let mut dependencies: HashSet<_> = full.pages[1].children.iter().cloned().collect();
        for id in doc.pages[1].children.drain(..) {
            if dependencies.insert(id.clone()) {
                full.pages[1].children.push(id);
            }
        }
    }
    for (id, node) in doc.nodes {
        if let Some(previous) = full.nodes.get(&id) {
            if previous != &node {
                return Err(issue("Conflicting source node in page dependency closure"));
            }
        } else {
            full.nodes.insert(id, node);
        }
    }
    match (&mut full.design_system, doc.design_system) {
        (Some(a), Some(b)) => {
            merge_design_system(a, b)?;
        }
        (a @ None, Some(b)) => *a = Some(b),
        _ => {}
    }
    if full.color_management != doc.color_management {
        return Err(issue("Page window color contract changed"));
    }
    for (id, font) in doc.fonts {
        if let Some(old) = full.fonts.get(&id) {
            if old != &font {
                return Err(issue("Conflicting source font in page dependency closure"));
            }
        } else {
            full.fonts.insert(id, font);
        }
    }
    if let Some(b) = doc.prototype {
        if let Some(a) = &mut full.prototype {
            a.interactions.extend(b.interactions);
            if a.start_node.is_none() {
                a.start_node = b.start_node;
            }
        } else {
            full.prototype = Some(b);
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageRange {
    pub offset: usize,
    pub end: usize,
    pub total_roots: usize,
    pub next_offset: Option<usize>,
}

#[cfg(test)]
pub(super) fn build(
    s: &Session,
    p: usize,
    n: usize,
    cancel: &AtomicBool,
) -> Result<(Document, Vec<String>)> {
    let (doc, warnings, _) = build_range(
        s,
        p,
        n,
        cancel,
        0,
        false,
        capacity::document_byte_limit(),
        None,
    )?;
    Ok((doc, warnings))
}

pub(super) fn build_range(
    s: &Session,
    p: usize,
    n: usize,
    cancel: &AtomicBool,
    offset: usize,
    segmented: bool,
    byte_limit: usize,
    root_limit: Option<usize>,
) -> Result<(Document, Vec<String>, Option<PageRange>)> {
    if s.format != "sketch" {
        return Err(issue(
            "Choose a shared design node for JSON canvas editing; arbitrary JSON has no canvas geometry",
        ));
    }
    let part = &s.parts[p];
    let entry = &part.index.entries[n];
    let roots = if entry.kind == "page" {
        let span = part
            .index
            .entry(n, &s.directory)?
            .fields
            .into_iter()
            .find(|f| f.key == "layers")
            .ok_or_else(|| issue("Sketch page has no layers"))?
            .value;
        part.index
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| {
                e.parent == Some(n) && e.span.start >= span.start && e.span.end <= span.end
            })
            .map(|(i, _)| i)
            .collect::<Vec<_>>()
    } else {
        vec![n]
    };
    let empty_page = entry.kind == "page" && roots.is_empty() && offset == 0;
    if (offset >= roots.len() && !empty_page)
        || root_limit == Some(0)
        || (entry.kind != "page" && (offset != 0 || root_limit.is_some()))
    {
        return Err(issue("Invalid page working-set offset"));
    }
    let total_roots = roots.len();
    // The UI may request a smaller contiguous range after the authoritative
    // WASM derivation expands component instances beyond live-scene admission.
    // This only narrows source work; it never changes either byte allowance.
    let range_end = root_limit.map_or(total_roots, |limit| {
        offset.saturating_add(limit).min(total_roots)
    });
    let mut end = offset;
    let byte_limit = byte_limit.min(capacity::document_byte_limit());
    let context = projection::SketchContext::new(s)?;
    let mut full: Option<Document> = None;
    let mut warnings = std::collections::BTreeSet::new();
    if empty_page {
        let (document, notes) = projection::empty_sketch_page(s, &context)?;
        full = Some(document);
        warnings.extend(notes);
    }
    // Account each conversion before retaining it. The source window can be
    // large while its typed representation still obeys normal scene admission.
    let mut retained = 0usize;
    // At most two conversion windows, only with enough trusted startup memory.
    // Merge in source order and join every worker before returning on failure
    // or cancellation. No detached jobs or new Tokio blocking lanes.
    let concurrency = if capacity::memory_budget_bytes() >= 2 * 1024 * 1024 * 1024 {
        2
    } else {
        1
    };
    'windows: for batch in roots[offset..range_end].chunks(concurrency) {
        check_cancel(cancel).map_err(issue)?;
        let convert = |root| {
            check_cancel(cancel).map_err(issue)?;
            let (doc, notes) = window_cache::convert(s, p, root, cancel, &context)?;
            check_cancel(cancel).map_err(issue)?;
            Ok::<_, BackendError>((doc, notes))
        };
        let mut slots: Vec<_> = batch.iter().map(|root| (*root, None)).collect();
        let _ = futureox_design_kernel::scanline_parallel::run_bands(
            slots.iter_mut().collect(),
            batch.len() > 1,
            |_, (root, slot), _| {
                *slot = Some(convert(*root));
                Ok::<(), ()>(())
            },
        );
        for (_, slot) in slots {
            let converted = slot.unwrap_or_else(|| Err(issue("Source conversion worker failed")));
            check_cancel(cancel).map_err(issue)?;
            let (doc, notes) = converted?;
            let window_bytes = serialized_size(&doc)?;
            capacity::check_document_bytes(window_bytes).map_err(issue)?;
            // Each window includes its shared fonts/component dependencies. Charge
            // their retained values once, while keeping map keys/metadata overhead
            // conservatively counted. The incoming window is independently bounded.
            let added = if let Some(full) = &full {
                unique_window_bytes(full, &doc, window_bytes)?
            } else {
                window_bytes
            };
            let next_retained = retained
                .checked_add(added)
                .ok_or_else(|| issue("Scene byte overflow"))?;
            if next_retained > byte_limit {
                if segmented && entry.kind == "page" && full.is_some() {
                    break 'windows;
                }
                return Err(issue(format!(
                    "DOCUMENT_RESOURCE_LIMIT: page working set needs {next_retained} bytes; allowance is {byte_limit} bytes. Select a smaller source object."
                )));
            }
            retained = next_retained;
            capacity::check_document_bytes(retained).map_err(issue)?;
            warnings.extend(notes);
            if let Some(full) = &mut full {
                merge_window(full, doc)?;
            } else {
                full = Some(doc);
            }
            end += 1;
        }
    }
    let mut doc = full.ok_or_else(|| issue("This page has no drawable source layers"))?;
    doc.id = s.owner.document_id.clone();
    doc.name = format!("{} · {}", s.name, entry.name);
    doc.pages[0].name = entry.name.clone();
    if part.name.starts_with("pages/") && page_color::load(s, p, &mut doc).is_err() {
        warnings.insert("Sketch page style is outside the editable color window.".into());
    }

    // Another window may have loaded an already-owned nested set or
    // master as a dependency root. Keep the authored hierarchy only once.
    if !doc.pages[1].children.is_empty() {
        let mut dependencies: HashSet<_> = doc.pages[1].children.iter().cloned().collect();
        let mut pending: Vec<_> = doc.pages[0].children.iter().collect();
        let mut seen = HashSet::new();
        while let Some(id) = pending.pop() {
            if !seen.insert(id) {
                return Err(issue("Repeated source tree member"));
            }
            dependencies.remove(id);
            pending.extend(doc.nodes[id].children.iter());
        }
        doc.pages[1].children.retain(|id| dependencies.contains(id));
    }
    doc.raster_profile = Some(if doc.color_management.is_some() {
        RasterProfile::Figma
    } else {
        RasterProfile::Analytic
    });
    doc.validate().map_err(issue)?;
    let range = (entry.kind == "page").then_some(PageRange {
        offset,
        end,
        total_roots,
        next_offset: (end < total_roots).then_some(end),
    });
    Ok((doc, warnings.into_iter().collect(), range))
}
pub(super) fn load(s: &mut Session, request: Request, cancel: &AtomicBool) -> Result<Value> {
    let (p, n) = location(s, request.key.as_deref())?;
    let (document, warnings, range) = build_range(
        s,
        p,
        n,
        cancel,
        request.offset,
        true,
        capacity::document_byte_limit(),
        request.limit,
    )?;
    let bytes = serde_json::to_vec(&document).map_err(issue)?;
    capacity::check_document_bytes(bytes.len()).map_err(issue)?;
    check_cancel(cancel).map_err(issue)?;
    let path = s.directory.join("canvas-scene.json");
    // Chunked reads need a complete cache file. Recovery rebuilds this cache
    // from the source and journal, so materializing it only needs an atomic
    // rename after the write has finished.
    let temporary = s
        .directory
        .join(format!("canvas-scene-{}.tmp", crate::unique_id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(issue)?;
    let staged = (|| -> Result<()> {
        use std::io::Write as _;
        file.write_all(&bytes).map_err(issue)?;
        drop(file);
        check_cancel(cancel).map_err(issue)?;
        crate::storage::rename_with_retry(&temporary, &path).map_err(issue)
    })();
    if staged.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    staged?;
    let hash = digest(&bytes);
    let key = request.key.unwrap();
    let retained_links = if s.format == "sketch" {
        super::bitmaps::existing_links(s, &document, cancel)?
    } else {
        BTreeMap::new()
    };
    let retained_presets = if s.format == "sketch" {
        interop::sketch_export_presets(&document)
    } else {
        Vec::new()
    };
    let retained_node_metadata = document
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("nodeMetadata"))
        .and_then(Value::as_object)
        .map(|map| map.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    let result = json!({"owner":s.owner,"revision":s.revision,"key":key,"bytes":bytes.len(),"hash":hash,"nodes":document.nodes.len(),"warnings":warnings,"pageRange":range});
    s.scene = Some(Scene {
        key,
        revision: s.revision,
        document,
        bytes: bytes.len() as u64,
        hash,
        path,
        page_range: range,
        retained_links,
        retained_presets,
        retained_node_metadata,
    });
    Ok(result)
}
pub(super) fn read(s: &mut Session, request: Request) -> Result<Value> {
    if s.format == "json" {
        return super::projection::read_chunk(s, request);
    }
    let scene = s
        .scene
        .as_ref()
        .filter(|scene| {
            scene.revision == s.revision && Some(scene.key.as_str()) == request.key.as_deref()
        })
        .ok_or_else(|| issue("Reload the source canvas after a source edit"))?;
    let offset = request.offset as u64;
    if offset > scene.bytes {
        return Err(issue("Invalid scene chunk offset"));
    }
    let mut file = File::open(&scene.path).map_err(issue)?;
    file.seek(SeekFrom::Start(offset)).map_err(issue)?;
    let mut bytes = Vec::new();
    file.take((512 * 1024).min(scene.bytes - offset))
        .read_to_end(&mut bytes)
        .map_err(issue)?;
    Ok(
        json!({"owner":s.owner,"revision":s.revision,"key":scene.key,"offset":offset,"bytes":scene.bytes,"hash":scene.hash,"data":futureox_design_runtime::native_accel::base64_encode(&bytes)}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
struct SourceSubtree {
    subtree: BTreeMap<String, Option<futureox_design_kernel::scene::Node>>,
    #[serde(default)]
    node_patches: BTreeMap<String, SubtreeNodePatch>,
    #[serde(default)]
    copied_export_metadata: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    restored_node_metadata: BTreeMap<String, Value>,
    #[serde(default)]
    prototype_interactions:
        Option<BTreeMap<String, Vec<futureox_design_kernel::prototype::Interaction>>>,
    #[serde(default)]
    page_roots: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubtreeNodePatch {
    set: BTreeMap<String, Value>,
    #[serde(default)]
    remove: Vec<String>,
}

fn promote_schema_version(doc: &mut Document) {
    if doc.schema_version < 4
        && (doc.design_system.is_some()
            || doc.prototype.is_some()
            || doc.nodes.values().any(|n| n.requires_schema4()))
    {
        doc.schema_version = 4;
    }
    if doc.schema_version < 5
        && doc.nodes.values().any(|n| {
            n.effects
                .iter()
                .any(|e| e.glass.is_some() || e.texture.is_some())
        })
    {
        doc.schema_version = 5;
    }
    if doc.schema_version < 6
        && doc.nodes.values().any(|n| {
            !n.variable_modes.is_empty()
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|fields| fields.contains_key("variableModes"))
                })
        })
    {
        doc.schema_version = 6;
    }
    if doc.schema_version < 7
        && doc
            .nodes
            .values()
            .any(|n| {
                n.arc.is_some()
                    || n.corner_radius != 0.
                    || n.constrain_proportions
                    || n.target_aspect_ratio.is_some()
            })
    {
        doc.schema_version = 7;
    }
    if doc.schema_version < 8
        && (doc.nodes.values().any(|n| !n.export_settings.is_empty())
            || futureox_design_kernel::stroke::has_markers(doc))
    {
        doc.schema_version = 8;
    }
    if doc.schema_version < 9
        && doc
            .nodes
            .values()
            .any(|n| n.effects.iter().any(|e| e.gradient_blur.is_some()))
    {
        doc.schema_version = 9;
    }
    if doc.schema_version < 10
        && doc.nodes.values().any(|n| {
            n.text_path.is_some()
                || n.path_offset != 0.
                || n.board.is_some()
                || n.kind == "slice"
                || n.network.as_ref().is_some_and(|g| g.filled_faces.is_some())
                || n.export_settings
                    .iter()
                    .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
        })
    {
        doc.schema_version = 10;
    }
    if doc.schema_version < 12
        && doc.nodes.values().any(|n| {
            n.layout_grid.is_some()
                || !n.layout_grids.is_empty()
                || n.prototype_overflow.is_some()
                || !n.guides.is_empty()
        })
    {
        doc.schema_version = 12;
    }
    if doc.schema_version < 13
        && doc.nodes.values().any(|n| {
            n.fills
                .iter()
                .chain(n.strokes.iter().map(|s| &s.paint))
                .any(|p| p.adjust.is_some())
        })
    {
        doc.schema_version = 13;
    }
    if doc.schema_version < 14
        && doc.nodes.values().any(|n| {
            n.fills
                .iter()
                .chain(n.strokes.iter().map(|s| &s.paint))
                .any(|p| p.tile.is_some())
        })
    {
        doc.schema_version = 14;
    }
    if doc.schema_version < 15
        && doc.nodes.values().any(|n| {
            n.vector_brush.is_some()
                || n.dynamic_stroke.is_some()
                || n.repeat.is_some()
                || n.component.as_ref().is_some_and(|c| !c.slots.is_empty())
                || n.instance
                    .as_ref()
                    .is_some_and(|i| !i.slot_contents.is_empty())
                || n.text_style.as_ref().is_some_and(|s| {
                    s.text_case != futureox_design_kernel::font::TextCase::Original
                })
                || n.text_runs.iter().any(|r| r.text_case.is_some())
        })
    {
        doc.schema_version = 15;
    }
    if doc.schema_version < 16
        && doc.nodes.values().any(|n| {
            n.vector_geometry.is_some()
                || n.boolean_operation
                    .is_some_and(|op| op.compound_rule().is_some())
        })
    {
        doc.schema_version = 16;
    }
    if doc.schema_version < 17 && doc.requires_schema17() {
        doc.schema_version = 17;
    }
    if doc.schema_version < 18 && doc.requires_schema18() {
        doc.schema_version = 18;
    }
    if doc.schema_version < 19 && doc.requires_schema19() {
        doc.schema_version = 19;
    }
    if doc.schema_version < 20 && doc.requires_schema20() {
        doc.schema_version = 20;
    }
    if doc.schema_version < 21 && doc.requires_schema21() {
        doc.schema_version = 21;
    }
    if doc.schema_version < 22
        && (doc.requires_schema22()
            || doc
                .nodes
                .values()
                .any(|n| n.layout.as_ref().is_some_and(|l| l.reverse_flow)))
    {
        doc.schema_version = 22;
    }
    if doc.schema_version < 23 && doc.nodes.values().any(|n| n.graphic) {
        doc.schema_version = 23;
    }
    if doc.schema_version < 26 && doc.nodes.values().any(|n| n.sketch_layer_style_overridden || n.sketch_text_style_overridden) {
        doc.schema_version = 26;
    }
    if doc.schema_version < 27
        && doc
            .nodes
            .values()
            .any(|n| n.text_runs.iter().any(|run| run.italic == Some(true)))
    {
        doc.schema_version = 27;
    }
    if doc.schema_version < 28
        && doc.nodes.values().any(|n| {
            n.network
                .as_ref()
                .is_some_and(|net| net.curve_modes.is_some())
                || n.vector_geometry
                    .as_ref()
                    .and_then(|vg| vg.corner_source.as_ref())
                    .is_some_and(|src| src.network.curve_modes.is_some())
        })
    {
        doc.schema_version = 28;
    }
    if doc.schema_version < 29
        && doc.nodes.values().any(|n| {
            n.sizing.as_ref().is_some_and(|s| {
                s.width_ratio.is_some()
                    || s.height_ratio.is_some()
                    || s.width == futureox_design_kernel::layout::SizeMode::Relative
                    || s.height == futureox_design_kernel::layout::SizeMode::Relative
            })
        })
    {
        doc.schema_version = 29;
    }
    if doc.schema_version < 30
        && doc
            .nodes
            .values()
            .any(|n| n.layout.as_ref().is_some_and(|l| l.borders_affect_layout))
    {
        doc.schema_version = 30;
    }
    if doc.schema_version < 31
        && doc.nodes.values().any(|n| {
            n.layout
                .as_ref()
                .is_some_and(|l| l.stacking_order.is_some())
        })
    {
        doc.schema_version = 31;
    }
    if doc.schema_version < 32 && doc.nodes.values().any(|n| n.sketch_template) {
        doc.schema_version = 32;
    }
    if doc.schema_version < 33 && doc.requires_schema33() {
        doc.schema_version = 33;
    }
    if doc.schema_version < 37
        && (doc.requires_schema37()
            || doc
                .nodes
                .values()
                .any(|n| n.fixed_to_viewport.is_some() || n.dev_status.is_some()))
    {
        doc.schema_version = 37;
    }
    if doc.schema_version < 38
        && (doc.requires_schema38()
            || doc.prototype.as_ref().is_some_and(|prototype| {
                prototype
                    .interactions
                    .values()
                    .flatten()
                    .flat_map(|event| &event.actions)
                    .any(|action| action.kind == "set-visibility")
            })
            || doc.nodes.values().any(|n| {
                n.layout.as_deref().is_some_and(|l| {
                    l.align_content.is_some()
                        || l.sketch_wrap_alignment.is_some()
                        || !l.grid_columns.is_empty()
                        || !l.grid_rows.is_empty()
                }) || n
                    .sizing
                    .as_ref()
                    .is_some_and(|s| s.column_start.is_some() || s.row_start.is_some())
            }))
    {
        doc.schema_version = 38;
    }
    if doc.schema_version < 39 && doc.nodes.values().any(|n| n.sticky_scroll.is_some()) {
        doc.schema_version = 39;
    }
}

fn stage_subtree(
    current: &Document,
    patch: SourceSubtree,
    retained_node_metadata: &BTreeMap<String, Value>,
    cancel: &AtomicBool,
) -> Result<Document> {
    let SourceSubtree {
        subtree,
        node_patches,
        copied_export_metadata,
        restored_node_metadata,
        prototype_interactions,
        page_roots,
    } = patch;
    if subtree.is_empty()
        && node_patches.is_empty()
        && page_roots.is_none()
        && prototype_interactions.is_none()
    {
        return Err(issue("Empty source subtree transaction"));
    }
    let touched: BTreeSet<String> = subtree
        .keys()
        .chain(node_patches.keys())
        .cloned()
        .collect();
    let mut next = current.clone();
    for (id, mut fields) in node_patches {
        check_cancel(cancel).map_err(issue)?;
        if subtree.contains_key(&id)
            || fields.set.contains_key("id")
            || fields
                .remove
                .iter()
                .any(|key| key == "id" || fields.set.contains_key(key))
        {
            return Err(issue("Conflicting source node edits"));
        }
        let mut node = current
            .nodes
            .get(&id)
            .cloned()
            .ok_or_else(|| issue("Changed node is outside this editing window"))?;
        if let Some(children) = fields.set.remove("children") {
            node.children = serde_json::from_value(children).map_err(issue)?;
        }
        if !fields.remove.is_empty() || !fields.set.is_empty() {
            let Value::Object(mut value) = serde_json::to_value(&node).map_err(issue)? else {
                return Err(issue("Invalid source node baseline"));
            };
            for field in fields.remove {
                value.remove(&field);
            }
            for (key, next) in fields.set {
                if next.is_null() && OPTIONAL_DEFAULT_NODE_PATCH_FIELDS.contains(&key.as_str()) {
                    value.remove(&key);
                } else {
                    value.insert(key, next);
                }
            }
            node = serde_json::from_value(Value::Object(value)).map_err(issue)?;
        }
        next.nodes.insert(id, node);
    }
    for (id, node) in subtree {
        check_cancel(cancel).map_err(issue)?;
        match node {
            Some(node) if node.id == id => {
                if node.instance_origin.is_some() {
                    return Err(issue(
                        "Materialized instance layers cannot be committed to source",
                    ));
                }
                next.nodes.insert(id, node);
            }
            Some(_) => return Err(issue("Source node identity changed")),
            None if next.nodes.remove(&id).is_some() => {
                if let Some(metadata) = next
                    .design_system
                    .as_mut()
                    .and_then(|system| system.sketch_containers.get_mut("nodeMetadata"))
                    .and_then(Value::as_object_mut)
                {
                    metadata.remove(&id);
                }
            }
            None => return Err(issue("Removed node is outside this editing window")),
        }
    }
    for (id, bindings) in copied_export_metadata {
        check_cancel(cancel).map_err(issue)?;
        let node = next
            .nodes
            .get(&id)
            .ok_or_else(|| issue("Missing layer for inherited export metadata"))?;
        if current.nodes.contains_key(&id)
            || bindings.is_empty()
            || restored_node_metadata.contains_key(&id)
            || bindings
                .keys()
                .any(|key| !interop::SKETCH_COPIED_NODE_BINDINGS.contains(&key.as_str()))
            || interop::SKETCH_COPIED_NODE_BINDINGS
                .iter()
                .any(|key| node.bindings.contains_key(*key))
            || bindings
                .get("sketchSourceBitmap")
                .is_some_and(|v| v != "true")
            || bindings
                .get("sketchSourceHotspot")
                .is_some_and(|v| v != "true")
        {
            return Err(issue("Invalid inherited source export metadata"));
        }
        let metadata = next
            .design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .entry("nodeMetadata".into())
            .or_insert_with(|| Value::Object(serde_json::Map::new()))
            .as_object_mut()
            .ok_or_else(|| issue("Invalid source node metadata"))?;
        if metadata.insert(id, json!({"bindings":bindings})).is_some() {
            return Err(issue("Conflicting source node metadata"));
        }
    }
    for (id, value) in restored_node_metadata {
        check_cancel(cancel).map_err(issue)?;
        if current.nodes.contains_key(&id)
            || !next.nodes.contains_key(&id)
            || !retained_node_metadata
                .get(&id)
                .is_some_and(|expected| projection::equal(Some(expected), Some(&value)))
        {
            return Err(issue("Invalid restored source node metadata"));
        }
        let metadata = next
            .design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .entry("nodeMetadata".into())
            .or_insert_with(|| Value::Object(serde_json::Map::new()))
            .as_object_mut()
            .ok_or_else(|| issue("Invalid source node metadata"))?;
        if metadata.insert(id, value).is_some() {
            return Err(issue("Conflicting source node metadata"));
        }
    }
    if let Some(roots) = page_roots {
        next.pages[0].children = roots;
    }
    if let Some(interactions) = prototype_interactions {
        let before = current
            .prototype
            .as_ref()
            .map(|prototype| &prototype.interactions);
        let ids = before
            .into_iter()
            .flat_map(|values| values.keys())
            .chain(interactions.keys())
            .collect::<BTreeSet<_>>();
        for id in ids {
            if before.and_then(|values| values.get(id)) == interactions.get(id) {
                continue;
            }
            if !touched.contains(id)
                || (!current.nodes.contains_key(id) && !next.nodes.contains_key(id))
            {
                return Err(issue(
                    "Prototype interaction edits must name a changed source layer",
                ));
            }
        }
        let prototype = next.prototype.get_or_insert_with(Default::default);
        prototype.interactions = interactions;
        if prototype.interactions.is_empty()
            && prototype.start_node.is_none()
            && prototype
                .flows
                .as_ref()
                .is_none_or(|flows| flows.is_empty())
        {
            next.prototype = None;
        }
    }
    promote_schema_version(&mut next);
    Ok(next)
}

pub(super) fn commit_nodes(
    s: &mut Session,
    request: Request,
    cancel: &AtomicBool,
) -> Result<Value> {
    if !s.scene.as_ref().is_some_and(|scene| {
        scene.revision == s.revision && Some(scene.key.as_str()) == request.key.as_deref()
    }) {
        return Err(issue("Reload the source canvas after a source edit"));
    }
    let mut scene = s.scene.take().unwrap();
    let baseline = scene.document.clone();
    let mut authored_changed = false;
    let result = (|| {
        if !request.request_id.as_deref().is_some_and(identity) {
            return Err(issue("Missing source edit identity"));
        }
        let text = request
            .json
            .as_deref()
            .filter(|text| text.len() <= 2 * 1024 * 1024)
            .ok_or_else(|| issue("Select fewer changes for this source transaction (2 MiB)"))?;
        large_json::index(text.as_bytes(), MAX_FRAGMENT_BYTES).map_err(issue)?;
        if let Ok(patch) = serde_json::from_str::<SourceSubtree>(text) {
            let page = patch.page_roots.is_some();
            let candidate = stage_subtree(&baseline, patch, &scene.retained_node_metadata, cancel)?;
            let (key, receipt) = if page {
                let range = scene
                    .page_range
                    .as_ref()
                    .ok_or_else(|| issue("Open a source page before editing its layer order"))?;
                let (key, range, receipt) = projection::commit_scene_page_window(
                    s,
                    &scene.key,
                    range,
                    &baseline,
                    &candidate,
                    &scene.retained_links,
                    &scene.retained_presets,
                    cancel,
                )?;
                scene.page_range = Some(range);
                (key, receipt)
            } else {
                projection::commit_scene_subtree(
                    s,
                    &scene.key,
                    &baseline,
                    &candidate,
                    &scene.retained_links,
                    &scene.retained_presets,
                    cancel,
                )?
            };
            scene.key = key;
            scene.document = candidate;
            authored_changed = scene.document != baseline;
            return Ok(receipt);
        }
        // Keep the established node-only message. Color edits additionally
        // carry the working page ID, never a filename or a source offset.
        let (updates, page_edit, prototype_interactions) =
            match serde_json::from_str::<BTreeMap<String, NodeEdit>>(text) {
                Ok(nodes) => (nodes, None, None),
                Err(err) => {
                    let edit: PageEdit = serde_json::from_str(text).map_err(|_| issue(err))?;
                    (edit.nodes, edit.page_color, edit.prototype_interactions)
                }
            };
        let (p, root) = location(s, request.key.as_deref())?;
        let root_id = s.parts[p].index.entries[root].id.clone();
        let page_edit = page_edit
            .map(|change| page_color::stage(s, p, &mut scene.document, change))
            .transpose()?;
        if let Some(interactions) = prototype_interactions {
            let prototype = scene
                .document
                .prototype
                .get_or_insert_with(Default::default);
            prototype.interactions = interactions;
            if prototype.interactions.is_empty()
                && prototype.start_node.is_none()
                && prototype
                    .flows
                    .as_ref()
                    .is_none_or(|flows| flows.is_empty())
            {
                scene.document.prototype = None;
            }
        }
        let prototype_changed = scene.document.prototype != baseline.prototype;
        let mut prototype_layers = BTreeSet::new();
        if prototype_changed {
            let before = baseline
                .prototype
                .as_ref()
                .map(|prototype| &prototype.interactions);
            let after = scene
                .document
                .prototype
                .as_ref()
                .map(|prototype| &prototype.interactions);
            let ids = before
                .into_iter()
                .flat_map(|values| values.keys())
                .chain(after.into_iter().flat_map(|values| values.keys()))
                .collect::<BTreeSet<_>>();
            for id in ids {
                if before.and_then(|values| values.get(id))
                    == after.and_then(|values| values.get(id))
                {
                    continue;
                }
                if !baseline.nodes.contains_key(id)
                    || !scene.document.nodes.contains_key(id)
                    || !updates.contains_key(id)
                {
                    return Err(issue(
                        "Prototype interaction edits must name each changed source layer",
                    ));
                }
                prototype_layers.insert(id.clone());
            }
        }
        let mut source_nodes = Vec::new();
        let mut override_swaps = BTreeMap::new();
        let mut hierarchy = BTreeMap::new();
        let variant_edit = updates.values().any(|e| {
            e.variant_catalog.is_some()
                || ["component", "componentSet", "instance"]
                    .iter()
                    .any(|k| e.patch.contains_key(*k))
        });
        let members = if variant_edit {
            variants::membership(&baseline)
        } else {
            BTreeMap::new()
        };
        let ordinal_lookup = (updates.len() > 1 || variant_edit).then(|| {
            let mut lookup: HashMap<String, Vec<usize>> = HashMap::new();
            for (index, entry) in s.parts[p].index.entries.iter().enumerate() {
                lookup
                    .entry(entry.id.to_ascii_lowercase())
                    .or_default()
                    .push(index);
            }
            lookup
        });
        let mut sets = std::collections::BTreeSet::new();
        let mut export_binding_layers = BTreeSet::new();
        for (id, edit) in &updates {
            let old = baseline
                .nodes
                .get(id)
                .ok_or_else(|| issue("New layers require a local subtree editing session"))?;
            let mut node: futureox_design_kernel::scene::Node = if edit.patch.is_empty() {
                old.clone()
            } else {
                let Value::Object(mut value) = serde_json::to_value(old).map_err(issue)? else {
                    return Err(issue("Invalid source node baseline"));
                };
                for (key, next) in &edit.patch {
                    if projection::equal(value.get(key), Some(next)) {
                        continue;
                    }
                    if !matches!(
                        key.as_str(),
                        "children" | "instance" | "component" | "componentSet"
                    ) && !futureox_design_kernel::components::FIELDS.contains(&key.as_str())
                    {
                        return Err(issue(format!(
                            "Source field {key} requires a dedicated structural transaction",
                        )));
                    }
                    if next.is_null()
                        && OPTIONAL_DEFAULT_NODE_PATCH_FIELDS.contains(&key.as_str())
                    {
                        value.remove(key);
                    } else {
                        value.insert(key.clone(), next.clone());
                    }
                }
                serde_json::from_value(Value::Object(value)).map_err(issue)?
            };
            if let Some([sx, sy]) = edit.geometry_scale {
                if ![sx, sy].iter().all(|s| s.is_finite() && *s > 0.)
                    || sx != node.width / old.width
                    || sy != node.height / old.height
                    || edit.patch.contains_key("vectorGeometry")
                    || edit.patch.contains_key("network")
                {
                    return Err(issue("Invalid source geometry scale proof"));
                }
                std::sync::Arc::make_mut(
                    node.vector_geometry
                        .as_mut()
                        .ok_or_else(|| issue("No owned render geometry to scale"))?,
                )
                .scale(sx, sy);
            }
            projection::preserve_point_order(old, &node)?;
            if old.component != node.component {
                let set = members.get(id).ok_or_else(|| {
                    issue("Open the complete variant set before editing a component")
                })?;
                sets.insert(set.clone());
            }
            if edit.variant_catalog.is_some() || old.component_set != node.component_set {
                sets.insert(id.clone());
            }
            if let Some(catalog) = &edit.variant_catalog {
                if node.component_set == catalog.inactive.is_some() {
                    return Err(issue(
                        "Variant catalog state does not match its component set",
                    ));
                }
                variants::set_catalog(&mut scene.document, id, catalog, &members)?;
            }
            if !instance_resize_only(old, &node, &edit.patch) {
                let swap = variants::swap_names(&baseline,old,&node,&members).ok_or_else(||
                    issue("This swap requires complete local variant sets and unique matching override targets"))?;
                if !swap.names.is_empty() {
                    for master in &swap.masters {
                        variants::check_target(s, p, master)?;
                    }
                    override_swaps.insert(id.clone(), swap);
                }
            }
            if id != &node.id
                || old.kind != node.kind
                || old.boolean_operation != node.boolean_operation
            {
                return Err(issue(
                    "Keep the source hierarchy and component links unchanged in this page session; property edits remain available",
                ));
            }
            let ordinal = if let Some(lookup) = &ordinal_lookup {
                let found = lookup
                    .get(&id.to_ascii_lowercase())
                    .map_or(&[][..], Vec::as_slice);
                if found.len() != 1 {
                    return Err(issue("Edit this dependency in its original source page"));
                }
                found[0]
            } else {
                let found = s.parts[p]
                    .index
                    .entries
                    .iter()
                    .enumerate()
                    .filter(|(_, entry)| entry.id.eq_ignore_ascii_case(id))
                    .map(|(n, _)| n)
                    .collect::<Vec<_>>();
                if found.len() != 1 {
                    return Err(issue("Edit this dependency in its original source page"));
                }
                found[0]
            };
            if old.children != node.children
                && (old.instance.is_some()
                    || !matches!(old.kind.as_str(), "group" | "frame" | "section"))
            {
                return Err(issue("Only source containers can change layer order"));
            }
            let reverse_archive = |node: &futureox_design_kernel::scene::Node| {
                node.layout
                    .as_ref()
                    .and_then(|layout| layout.stacking_order)
                    == Some(futureox_design_kernel::layout::StackingOrder::LastOnTop)
            };
            let (old_reverse, new_reverse) = (reverse_archive(old), reverse_archive(&node));
            if old.children != node.children || old_reverse != new_reverse {
                let mut before = old.children.clone();
                let mut after = node.children.clone();
                if old_reverse {
                    before.reverse();
                }
                if new_reverse {
                    after.reverse();
                }
                if before != after {
                    hierarchy.insert(id.clone(), (before, after));
                }
            }
            if let Some(bindings) = &edit.export_bindings {
                apply_export_bindings(&mut scene.document, id, bindings)?;
                export_binding_layers.insert(id.clone());
            }
            source_nodes.push((id.clone(), ordinal));
            scene.document.nodes.insert(id.clone(), node);
        }
        promote_schema_version(&mut scene.document);
        scene.document.validate().map_err(issue)?;
        let has_authored_changes = scene.document != baseline;
        authored_changed = has_authored_changes;
        if !has_authored_changes {
            let mut result = status(s);
            result["key"] = json!(scene.key);
            return Ok(result);
        }
        let mut added_fields = page_edit.is_some();
        let mut edits: Vec<_> = page_edit.into_iter().collect();
        let mut next = s.state.clone();
        let codec = working_groups::codec_views(
            s,
            p,
            &source_nodes,
            &baseline,
            &scene.document,
            &mut next,
        )?;
        let (codec_before, codec_after) = codec
            .as_ref()
            .map(|(a, b)| (a, b))
            .unwrap_or((&baseline, &scene.document));
        let mut links = scene.retained_links.clone();
        if s.format == "sketch" {
            links.extend(super::bitmaps::existing_links(s, codec_before, cancel)?);
        }
        let mut variant_changes = BTreeMap::new();
        if !sets.is_empty() {
            let mut owned: HashSet<&str> = HashSet::new();
            let mut pending: Vec<&str> = baseline.pages[0]
                .children
                .iter()
                .map(String::as_str)
                .collect();
            while let Some(id) = pending.pop() {
                if owned.insert(id) {
                    pending.extend(baseline.nodes[id].children.iter().map(String::as_str));
                }
            }
            let mut recorded: HashSet<_> = source_nodes.iter().map(|(id, _)| id.clone()).collect();
            for set in &sets {
                if !owned.contains(set.as_str()) {
                    return Err(issue(
                        "Edit variants on the page that owns the complete set",
                    ));
                }
                let records =
                    futureox_design_kernel::interop::sketch_variant_source_changes_with_links(
                        codec_before,
                        codec_after,
                        set,
                        Some(&links),
                    )
                    .map_err(issue)?;
                for (id, values) in records {
                    if recorded.insert(id.clone()) {
                        let ordinal = if let Some(lookup) = &ordinal_lookup {
                            let found = lookup
                                .get(&id.to_ascii_lowercase())
                                .map_or(&[][..], Vec::as_slice);
                            if found.len() != 1 {
                                return Err(issue("Ambiguous source variant identity"));
                            }
                            found[0]
                        } else {
                            let matches: Vec<_> = s.parts[p]
                                .index
                                .entries
                                .iter()
                                .enumerate()
                                .filter(|(_, e)| e.id.eq_ignore_ascii_case(&id))
                                .collect();
                            if matches.len() != 1 {
                                return Err(issue("Ambiguous source variant identity"));
                            }
                            matches[0].0
                        };
                        source_nodes.push((id.clone(), ordinal));
                    }
                    if variant_changes.insert(id, values).is_some() {
                        return Err(issue("Overlapping variant edits"));
                    }
                }
            }
        }
        for (id, n) in source_nodes {
            check_cancel(cancel).map_err(issue)?;
            let (before, after) = if let Some(pair) = variant_changes.remove(&id) {
                pair
            } else {
                if baseline.nodes[&id] == scene.document.nodes[&id]
                    && !prototype_layers.contains(&id)
                    && !export_binding_layers.contains(&id)
                {
                    continue;
                }
                futureox_design_kernel::interop::export_sketch_layer_edit_with_links(
                    codec_before,
                    codec_after,
                    &id,
                    Some(&links),
                )
                .map_err(issue)?
            };
            let (mut original, mut omitted) = properties(s, p, n)?;
            if sets.contains(&id) {
                variants::include_catalog(s, p, n, &mut original, &mut omitted)?;
                added_fields = true;
            }
            let normalized = if before.get("_class").and_then(Value::as_str) == Some("shapePath") {
                projection::source_normalized(s, p, n)?
            } else {
                false
            };
            for key in omitted {
                if !projection::source_field_equal(&before, &after, &key, normalized)? {
                    return Err(issue(format!(
                        "Source field {key} is outside this property working set"
                    )));
                }
            }
            // Source assets are immutable in this adapter. A new URI needs an
            // explicit asset transaction, never an unpublished ZIP reference.
            fn image_refs(value: &Value, out: &mut HashSet<String>) {
                match value {
                    Value::Object(map) => {
                        if let Some(reference) = map
                            .get("_ref")
                            .and_then(Value::as_str)
                            .filter(|s| s.starts_with("images/"))
                        {
                            out.insert(reference.into());
                        }
                        for value in map.values() {
                            image_refs(value, out);
                        }
                    }
                    Value::Array(items) => {
                        for value in items {
                            image_refs(value, out);
                        }
                    }
                    _ => {}
                }
            }
            let mut a = HashSet::new();
            let mut b = HashSet::new();
            image_refs(&before, &mut a);
            image_refs(&after, &mut b);
            if a != b {
                return Err(issue(
                    "Image replacement requires a source asset transaction",
                ));
            }
            let merged = projection::raw_object_units(
                original.as_bytes(),
                &before,
                &after,
                Some(normalized),
            )?;
            let old: BTreeMap<String, Box<RawValue>> =
                serde_json::from_str(&original).map_err(issue)?;
            let mut new: BTreeMap<String, Box<RawValue>> =
                serde_json::from_slice(&merged).map_err(issue)?;
            if let Some(swap) = override_swaps.get(&id) {
                // A concurrent source edit in the same transaction must not
                // change the path that justified a swap on the baseline.
                if variants::swap_names(
                    codec_after,
                    &codec_before.nodes[&id],
                    &codec_after.nodes[&id],
                    &members,
                )
                .as_ref()
                    != Some(swap)
                {
                    return Err(issue("Sketch override targets changed during the swap"));
                }
                let raw = old
                    .get("overrideValues")
                    .ok_or_else(|| issue("Sketch override values are outside this working set"))?;
                let rebased = variants::rebase_overrides(
                    &swap.names,
                    raw,
                    &before["overrideValues"],
                    &after["overrideValues"],
                )?;
                new.insert("overrideValues".into(), rebased);
            }
            let entry = s.parts[p].index.entry(n, &s.directory)?;
            let removed: HashSet<_> = old.keys().filter(|key| !new.contains_key(*key)).collect();
            if removed
                .iter()
                .any(|key| matches!(key.as_str(), "do_objectID" | "_class" | "layers"))
            {
                return Err(issue("Source hierarchy changed"));
            }
            // Remove complete property runs, including exactly one separating
            // comma. Cold children/points never enter this small DTO or splice.
            // A full streaming index rebuild validates the virtual JSON before
            // the transaction or its history receipt can be published.
            let fields = &entry.fields;
            let mut i = 0;
            while i < fields.len() {
                if !removed.contains(&fields[i].key) {
                    i += 1;
                    continue;
                }
                let first = i;
                while i < fields.len() && removed.contains(&fields[i].key) {
                    i += 1;
                }
                let span = if i < fields.len() {
                    Span {
                        start: fields[first].member.start,
                        end: fields[i].member.start,
                    }
                } else if first > 0 {
                    Span {
                        start: fields[first - 1].value.end,
                        end: fields[i - 1].value.end,
                    }
                } else {
                    return Err(issue("Cannot remove every source property"));
                };
                edits.push((span, Vec::new()));
                added_fields = true;
            }
            let mut appended = Vec::new();
            for (key, value) in new {
                if old.get(&key).is_some_and(|old| old.get() == value.get()) {
                    continue;
                }
                if matches!(key.as_str(), "do_objectID" | "_class" | "layers") {
                    return Err(issue("Source hierarchy changed"));
                }
                if !old.contains_key(&key) {
                    // Append only the newly authored property. Large omitted
                    // points/children keep their original source byte ranges.
                    appended.push(b',');
                    serde_json::to_writer(&mut appended, &key).map_err(issue)?;
                    appended.push(b':');
                    appended.extend_from_slice(value.get().as_bytes());
                    continue;
                }
                let span = entry
                    .fields
                    .iter()
                    .find(|f| f.key == key)
                    .ok_or_else(|| issue("Source field missing"))?
                    .value;
                edits.push((span, value.get().as_bytes().to_vec()));
            }
            if !appended.is_empty() {
                let at = entry
                    .span
                    .end
                    .checked_sub(1)
                    .ok_or_else(|| issue("Invalid source object span"))?;
                edits.push((Span { start: at, end: at }, appended));
                added_fields = true;
            }
        }
        if edits.is_empty()
            && hierarchy.is_empty()
            && next.group_placements == s.state.group_placements
        {
            return Err(issue(
                "Source edit has no lossless Sketch representation; keep the draft or save a native document",
            ));
        }
        edits.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
        if edits.windows(2).any(|pair| pair[1].0.end > pair[0].0.start) {
            return Err(issue("Overlapping source edits"));
        }
        for (span, bytes) in &edits {
            if span.start == span.end || bytes.is_empty() {
                // A member insertion is not a standalone JSON value. The
                // complete virtual source is scanned below before commit.
                next.changes[p]
                    .splice(*span, bytes.clone(), s.parts[p].base_bytes)
                    .map_err(issue)?;
            } else {
                next.changes[p]
                    .replace(*span, bytes.clone(), s.parts[p].base_bytes)
                    .map_err(issue)?;
            }
        }
        let mut index = if added_fields {
            rebuild_index(s, p, &next.changes[p], cancel)?
        } else {
            adjusted_index(s, p, &next.changes[p], &edits, cancel)?
        };
        if !hierarchy.is_empty() {
            next.changes[p] = super::hierarchy::reorder(
                s,
                p,
                &root_id,
                &index,
                &next.changes[p],
                &hierarchy,
                cancel,
            )?;
            index = rebuild_index(s, p, &next.changes[p], cancel)?;
        }
        // A new object-valued property can shift later catalog ordinals.
        // Resolve the selected source identity before publishing, never reuse a
        // stale ordinal or choose an ambiguous duplicate after a successful save.
        let roots = index
            .entries
            .iter()
            .enumerate()
            .filter(|(_, entry)| !root_id.is_empty() && entry.id.eq_ignore_ascii_case(&root_id))
            .map(|(n, _)| n)
            .collect::<Vec<_>>();
        if roots.len() != 1 {
            return Err(issue(
                "Source canvas identity is ambiguous; reload the source before saving",
            ));
        }
        let next_key = format!("{p}:{}", roots[0]);
        let mut result = commit(
            s,
            next,
            HistoryTransition::PushEdit,
            Some((p, index)),
            cancel,
        )?;
        scene.key = next_key;
        result["key"] = json!(scene.key);
        Ok(result)
    })();
    if result.is_err() {
        scene.document = baseline;
    } else {
        scene.revision = s.revision;
        // Only successful edits invalidate the initial chunk DTO. Rejections
        // preserve the exact scene/read state as well as source/revision/history.
        if authored_changed {
            scene.bytes = 0;
        }
    }
    s.scene = Some(scene);
    result
}

#[cfg(test)]
#[path = "scene_roundtrip_tests.rs"]
mod roundtrip_tests;
