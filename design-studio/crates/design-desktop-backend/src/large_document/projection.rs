//! Small, admitted working sets use the existing scene codec and editor. Cold
//! source data remains in the source spool; it is never represented as missing
//! live scene nodes or implicitly deleted by a working-set commit.
mod json_delta;
mod json_stream;
use super::*;
use futureox_design_kernel::{interop, scene::Document};
pub(super) use json_stream::read_chunk;
use std::collections::HashMap;
use std::sync::OnceLock;

/// Shared only within one immutable source revision/build. The metadata and
/// symbol locator cache never survive a save, undo or source replacement.
pub(super) struct SketchContext {
    document: Value,
    save_metadata: Value,
    symbols: OnceLock<std::result::Result<super::symbol_index::Symbols, String>>,
    revision: u64,
    directory: PathBuf,
}
impl SketchContext {
    pub fn new(s: &Session) -> Result<Self> {
        Ok(Self {
            document: json_part(s, "document.json")?,
            save_metadata: s
                .parts
                .iter()
                .find(|part| part.name == "meta.json")
                .map(|part| sketch_save_metadata(&s.directory.join(&part.file), part.base_bytes))
                .unwrap_or_default(),
            symbols: OnceLock::new(),
            revision: s.revision,
            directory: s.directory.clone(),
        })
    }
    pub(super) fn symbol(
        &self,
        s: &Session,
        symbol: &str,
        cancel: &AtomicBool,
    ) -> Result<Option<(usize, usize)>> {
        check_cancel(cancel).map_err(issue)?;
        if s.revision != self.revision || s.directory != self.directory {
            return Err(issue("Symbol source revision changed"));
        }
        let lookup = self.symbols.get_or_init(|| {
            let mut result = super::symbol_index::Symbols::new(&s.directory);
            for (p, part) in s.parts.iter().enumerate() {
                check_cancel(cancel).map_err(|e| e.to_string())?;
                let Ok(mut records) = part.index.records(&s.directory) else {
                    continue;
                };
                let Ok(mut source) = File::open(s.directory.join(&part.file)) else {
                    continue;
                };
                for (n, _) in part
                    .index
                    .entries
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| e.kind == "symbolMaster")
                {
                    check_cancel(cancel).map_err(|e| e.to_string())?;
                    let Ok(record) = records.entry(n) else {
                        continue;
                    };
                    let Some(span) = record
                        .fields
                        .iter()
                        .find(|f| f.key == "symbolID")
                        .map(|f| f.value)
                    else {
                        continue;
                    };
                    let Some(id) = s.state.changes[p]
                        .fragment(&mut source, span, part.base_bytes)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<String>(&bytes).ok())
                    else {
                        continue;
                    };
                    result
                        .insert(
                            id,
                            (p, n),
                            || {
                                // Count lightweight rows only if the RAM catalog spills.
                                // Small imports do not pay for a second metadata scan.
                                let mut count = 0u64;
                                for part in &s.parts {
                                    for row in &part.index.entries {
                                        check_cancel(cancel)?;
                                        if row.kind == "symbolMaster" {
                                            count = count.checked_add(1).ok_or_else(|| {
                                                io::Error::other("Symbol count overflow")
                                            })?;
                                        }
                                    }
                                }
                                Ok(count)
                            },
                            cancel,
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            Ok(result)
        });
        let lookup = lookup.as_ref().map_err(issue)?;
        let found = lookup.get(symbol, cancel).map_err(issue)?;
        if lookup.on_disk() {
            if let Some((p, n)) = found {
                if s.parts
                    .get(p)
                    .and_then(|p| p.index.entries.get(n))
                    .is_none_or(|row| row.kind != "symbolMaster")
                    || field(s, p, n, "symbolID")
                        .ok()
                        .and_then(|v| serde_json::from_slice::<String>(&v).ok())
                        .as_deref()
                        != Some(symbol)
                {
                    return Err(issue("Symbol locator no longer matches its source"));
                }
            }
        }
        Ok(found)
    }
}

#[cfg_attr(test, derive(Clone, Debug, PartialEq))]
pub(super) struct Projection {
    encoded_bytes: usize,
    transfer: Option<json_stream::Transfer>,
    key: String,
    revision: u64,
    document: Document,
}
fn read_span(s: &Session, p: usize, span: Span) -> Result<Vec<u8>> {
    let mut file = File::open(s.directory.join(&s.parts[p].file)).map_err(issue)?;
    s.state.changes[p]
        .fragment(&mut file, span, s.parts[p].base_bytes)
        .map_err(issue)
}
/// Fixed admit limit for one source subtree or conversion batch. `read_window`
/// rejects a longer span before it allocates the read buffer. This is not a
/// process memory measurement and must not be raised to hide a diagnostic.
pub(super) const CONVERSION_WINDOW_LIMIT: u64 = 64 * 1024 * 1024;
pub(super) fn read_window(s: &Session, p: usize, span: Span, limit: u64) -> Result<Vec<u8>> {
    if span.len() > limit {
        return Err(issue(
            "Source subtree exceeds the bounded conversion window; select a smaller subtree",
        ));
    }
    let mut file = File::open(s.directory.join(&s.parts[p].file)).map_err(issue)?;
    let mut source = s.state.changes[p]
        .reader(&mut file, s.parts[p].base_bytes)
        .map_err(issue)?;
    source.seek(SeekFrom::Start(span.start)).map_err(issue)?;
    let mut bytes = Vec::with_capacity(span.len() as usize);
    source
        .take(span.len())
        .read_to_end(&mut bytes)
        .map_err(issue)?;
    if bytes.len() as u64 != span.len() {
        return Err(issue("Truncated source window"));
    }
    Ok(bytes)
}
pub(super) fn field(s: &Session, p: usize, n: usize, key: &str) -> Result<Vec<u8>> {
    let record = s.parts[p].index.entry(n, &s.directory)?;
    let span = record
        .fields
        .iter()
        .find(|f| f.key == key)
        .ok_or_else(|| issue("Source property is unavailable"))?
        .value;
    read_span(s, p, span)
}
pub(super) fn json_part(s: &Session, name: &str) -> Result<Value> {
    let (p, part) = s
        .parts
        .iter()
        .enumerate()
        .find(|(_, p)| p.name == name)
        .ok_or_else(|| issue("Source metadata is unavailable"))?;
    serde_json::from_slice(&read_window(
        s,
        p,
        Span {
            start: 0,
            end: part.index.bytes,
        },
        CONVERSION_WINDOW_LIMIT,
    )?)
    .map_err(issue)
}

pub(super) fn sketch_save_metadata(path: &Path, bytes: u64) -> Value {
    // The archive header may also contain a large page/thumbnail map. Keep
    // just the writer identity in each bounded source conversion request.
    if bytes > MAX_FRAGMENT_BYTES {
        return Value::Null;
    }
    let Ok(file) = File::open(path) else {
        return Value::Null;
    };
    let metadata: Value =
        match serde_json::from_reader(std::io::BufReader::new(file.take(bytes + 1))) {
            Ok(metadata) => metadata,
            Err(_) => return Value::Null,
        };
    match metadata["app"].as_str() {
        Some("com.bohemiancoding.sketch3" | "com.bohemiancoding.sketchtool") => json!({
            "app": metadata["app"], "appVersion": metadata["appVersion"], "version": metadata["version"],
        }),
        _ => Value::Null,
    }
}
// Nested replacements may be the only reference to a real local master.
// Include them in the same bounded closure as the default symbol. Otherwise
// a cold-but-present replacement can be mistaken for a stale historical ID.
fn instance_symbols(layer: &Value, symbols: &mut HashSet<String>) {
    if let Some(id) = layer["symbolID"].as_str().filter(|id| !id.is_empty()) {
        symbols.insert(id.to_owned());
    }
    if let Some(values) = layer["overrideValues"].as_array() {
        for value in values {
            if value["overrideName"]
                .as_str()
                .is_some_and(|key| key.ends_with("_symbolID"))
                && let Some(id) = value["value"].as_str().filter(|id| !id.is_empty())
            {
                symbols.insert(id.to_owned());
            }
        }
    }
}
#[derive(Default, Debug, PartialEq)]
struct RootFacts {
    symbols: HashSet<String>,
    images: HashSet<String>,
    has_component: bool,
    has_private_compatibility: bool,
}
impl RootFacts {
    fn scan(root: &Value) -> Self {
        // References occur in arbitrary metadata. Admission flags belong only
        // to layer objects reached through actual `layers` arrays. Keep that
        // distinction even for malformed nested arrays and unknown fields.
        #[derive(Clone, Copy)]
        enum Context {
            Layer,
            Layers,
            Other,
        }
        // Retain the original parser-bounded recursion depth instead of
        // allocating a breadth-sized stack for wide source trees.
        fn visit(value: &Value, context: Context, result: &mut RootFacts) {
            match value {
                Value::Object(map) => {
                    let class = map.get("_class").and_then(Value::as_str);
                    if class == Some("symbolInstance") {
                        instance_symbols(value, &mut result.symbols);
                    }
                    if let Some(reference) = map
                        .get("_ref")
                        .and_then(Value::as_str)
                        .filter(|r| r.starts_with("images/"))
                    {
                        result.images.insert(reference.into());
                    }
                    let layer = matches!(context, Context::Layer);
                    if layer {
                        result.has_component |= class == Some("symbolMaster");
                        result.has_private_compatibility |= value
                            .pointer("/userInfo/com.futureox.design-kernel")
                            .is_some();
                    }
                    for (key, value) in map {
                        visit(
                            value,
                            if layer && key == "layers" && value.is_array() {
                                Context::Layers
                            } else {
                                Context::Other
                            },
                            result,
                        );
                    }
                }
                Value::Array(items) => {
                    for value in items {
                        visit(
                            value,
                            if matches!(context, Context::Layers) {
                                Context::Layer
                            } else {
                                Context::Other
                            },
                            result,
                        );
                    }
                }
                _ => {}
            }
        }
        let mut result = Self::default();
        visit(root, Context::Layer, &mut result);
        result
    }
    fn policy(&self) -> Option<bool> {
        (!self.has_private_compatibility).then_some(self.has_component || !self.symbols.is_empty())
    }
    fn append(&mut self, facts: Self) {
        self.symbols.extend(facts.symbols);
        self.images.extend(facts.images);
        self.has_component |= facts.has_component;
        self.has_private_compatibility |= facts.has_private_compatibility;
    }
}
fn legacy_refs(value: &Value, symbols: &mut HashSet<String>, images: &mut HashSet<String>) {
    match value {
        Value::Object(map) => {
            if map.get("_class").and_then(Value::as_str) == Some("symbolInstance") {
                instance_symbols(value, symbols);
            }
            if let Some(reference) = map
                .get("_ref")
                .and_then(Value::as_str)
                .filter(|r| r.starts_with("images/"))
            {
                images.insert(reference.into());
            }
            for value in map.values() {
                legacy_refs(value, symbols, images);
            }
        }
        Value::Array(items) => {
            for item in items {
                legacy_refs(item, symbols, images);
            }
        }
        _ => {}
    }
}
fn legacy_policy(root: &Value) -> Option<bool> {
    let mut symbols = HashSet::new();
    let mut images = HashSet::new();
    legacy_refs(root, &mut symbols, &mut images);
    let mut component = !symbols.is_empty();
    let mut pending = vec![root];
    while let Some(layer) = pending.pop() {
        if layer
            .pointer("/userInfo/com.futureox.design-kernel")
            .is_some()
        {
            return None;
        }
        component |= layer.get("_class").and_then(Value::as_str) == Some("symbolMaster");
        if let Some(children) = layer.get("layers").and_then(Value::as_array) {
            pending.extend(children);
        }
    }
    Some(component)
}
pub(super) fn legacy_refs_enabled() -> bool {
    std::env::var("CORE_SOURCE_LEGACY_REFS").is_ok_and(|value| value == "1")
}
fn sketch_projection(s: &Session, p: usize, n: usize) -> Result<(Document, Vec<String>)> {
    sketch_window(s, p, n, MAX_FRAGMENT_BYTES)
}
pub(super) fn sketch_window(
    s: &Session,
    p: usize,
    n: usize,
    limit: u64,
) -> Result<(Document, Vec<String>)> {
    sketch_window_in(
        s,
        p,
        n,
        limit,
        &SketchContext::new(s)?,
        &AtomicBool::new(false),
    )
}
pub(super) fn sketch_window_in(
    s: &Session,
    p: usize,
    n: usize,
    limit: u64,
    context: &SketchContext,
    cancel: &AtomicBool,
) -> Result<(Document, Vec<String>)> {
    check_cancel(cancel).map_err(issue)?;
    let source_bytes = s.parts[p].index.entries[n].span.len();
    let root: Value =
        serde_json::from_slice(&read_window(s, p, s.parts[p].index.entries[n].span, limit)?)
            .map_err(issue)?;
    if root.get("do_objectID").and_then(Value::as_str).is_none()
        || matches!(
            root.get("_class").and_then(Value::as_str),
            None | Some("page" | "document")
        )
    {
        return Err(issue("Select a layer/subtree for canvas editing"));
    }
    if legacy_refs_enabled() {
        let mut facts = RootFacts::default();
        legacy_refs(&root, &mut facts.symbols, &mut facts.images);
        return sketch_roots_in(
            s,
            vec![root.clone()],
            facts,
            source_bytes,
            limit,
            context,
            cancel,
        );
    }
    let facts = RootFacts::scan(&root);
    sketch_roots_in(s, vec![root], facts, source_bytes, limit, context, cancel)
}
/// A bounded conversion batch shares archive metadata and dependency decoding.
/// It is still the same importer and original source, never an editing baseline.
pub(super) fn sketch_batch_in(
    s: &Session,
    locations: &[(usize, usize)],
    limit: u64,
    cancel: &AtomicBool,
    context: &SketchContext,
) -> Result<(Document, Vec<String>)> {
    let mut roots = Vec::new();
    let mut bytes = 0u64;
    let mut facts = RootFacts::default();
    let mut first_policy = None;
    let mut compatible = true;
    let legacy = legacy_refs_enabled();
    for &(p, n) in locations {
        check_cancel(cancel).map_err(issue)?;
        let span = s.parts[p].index.entries[n].span;
        bytes = bytes
            .checked_add(span.len())
            .ok_or_else(|| issue("Source batch size overflow"))?;
        if bytes > limit {
            return Err(issue("Source batch exceeds conversion window"));
        }
        let root: Value =
            serde_json::from_slice(&read_window(s, p, span, limit)?).map_err(issue)?;
        if root.get("do_objectID").and_then(Value::as_str).is_none()
            || matches!(
                root.get("_class").and_then(Value::as_str),
                None | Some("page" | "document")
            )
        {
            return Err(issue("Select a layer/subtree for canvas editing"));
        }
        let root_facts = if legacy {
            let policy = legacy_policy(&root);
            if roots.is_empty() {
                first_policy = policy;
            }
            compatible &= policy.is_some() && policy == first_policy;
            let mut facts = RootFacts::default();
            legacy_refs(&root, &mut facts.symbols, &mut facts.images);
            facts
        } else {
            let facts = RootFacts::scan(&root);
            let policy = facts.policy();
            if roots.is_empty() {
                first_policy = policy;
            }
            compatible &= policy.is_some() && policy == first_policy;
            facts
        };
        facts.append(root_facts);
        roots.push(root);
    }
    if roots.is_empty() {
        return Err(issue("Empty source conversion batch"));
    }
    if roots.len() > 1 {
        // Symbol admission assigns stable keys to the entire conversion
        // window. Mixing independent plain roots with component roots would
        // add keys that their original singleton conversion did not have.
        // Unknown private compatibility semantics keep the singleton path.
        if !compatible {
            return Err(issue(
                "Source batch requires independent component admission",
            ));
        }
    }
    sketch_roots_in(s, roots, facts, bytes, limit, context, cancel)
}
// A placed Ghent variant refers to one master UUID. Import the enclosing
// set once, including its catalog and subsections, so separate conversion
// windows agree on the same component definitions. Do not follow other
// parent types or clone an entire page.
fn variant_dependency(s: &Session, p: usize, n: usize) -> Result<usize> {
    let part = &s.parts[p];
    let mut parent = part.index.entries[n].parent;
    while let Some(i) = parent {
        let row = &part.index.entries[i];
        if row.kind != "group" {
            break;
        }
        let record = part.index.entry(i, &s.directory)?;
        let Some(field) = record.fields.iter().find(|f| f.key == "groupBehavior") else {
            break;
        };
        if field.value.len() > 8 {
            break;
        }
        match serde_json::from_slice::<u64>(&read_span(s, p, field.value)?).ok() {
            Some(3) => return Ok(i),
            Some(4) => parent = row.parent,
            _ => break,
        }
    }
    Ok(n)
}

fn collect_master_ids(layer: &Value, ids: &mut HashSet<String>) {
    if layer["_class"] == "symbolMaster"
        && let Some(id) = layer["symbolID"].as_str()
    {
        ids.insert(id.into());
    }
    if let Some(items) = layer["layers"].as_array() {
        for item in items {
            collect_master_ids(item, ids);
        }
    }
}

fn sketch_roots_in(
    s: &Session,
    roots: Vec<Value>,
    facts: RootFacts,
    mut source_bytes: u64,
    limit: u64,
    context: &SketchContext,
    cancel: &AtomicBool,
) -> Result<(Document, Vec<String>)> {
    let document = &context.document;
    let RootFacts {
        symbols,
        mut images,
        ..
    } = facts;
    let mut masters = BTreeMap::new();
    let mut unresolved = symbols;
    let mut embedded = HashSet::new();
    if !unresolved.is_empty() {
        for root in &roots {
            collect_master_ids(root, &mut embedded);
        }
    }
    let initial_count = embedded.len();
    while let Some(symbol) = unresolved.iter().next().cloned() {
        check_cancel(cancel).map_err(issue)?;
        unresolved.remove(&symbol);
        if embedded.contains(&symbol) || masters.contains_key(&symbol) {
            continue;
        }
        let found = if let Some((p, n)) = context.symbol(s, &symbol, cancel)? {
            let n = variant_dependency(s, p, n)?;
            let entry = &s.parts[p].index.entries[n];
            source_bytes = source_bytes.saturating_add(entry.span.len());
            if source_bytes > limit {
                return Err(issue("Choose a smaller component dependency working set"));
            }
            Some(
                serde_json::from_slice::<Value>(&read_window(s, p, entry.span, limit)?)
                    .map_err(issue)?,
            )
        } else {
            None
        };
        if let Some(master) = found {
            collect_master_ids(&master, &mut embedded);
            if embedded.len() - initial_count > 512 {
                return Err(issue("Choose a smaller component dependency working set"));
            }
            let facts = RootFacts::scan(&master);
            unresolved.extend(facts.symbols);
            images.extend(facts.images);
            masters.insert(symbol, master);
        }
        // Embedded foreign masters are already retained in document.json and
        // admitted by the existing interop symbol implementation.
        if masters.len() > 512 {
            return Err(issue("Select a smaller component dependency working set"));
        }
    }
    let (mut document, warnings) = import_source_roots(
        roots,
        masters,
        images,
        document,
        &context.save_metadata,
        &s.directory.join("source"),
        false,
    )?;
    working_groups::apply(s, &mut document)?;
    Ok((document, warnings))
}

pub(super) fn empty_sketch_page(
    s: &Session,
    context: &SketchContext,
) -> Result<(Document, Vec<String>)> {
    import_source_roots(
        Vec::new(),
        BTreeMap::new(),
        HashSet::new(),
        &context.document,
        &context.save_metadata,
        &s.directory.join("source"),
        false,
    )
}

pub(super) fn preview_dependencies(root: &Value) -> (HashSet<String>, HashSet<String>) {
    let facts = RootFacts::scan(root);
    (facts.symbols, facts.images)
}

pub(super) fn import_source_roots(
    roots: Vec<Value>,
    masters: BTreeMap<String, Value>,
    images: HashSet<String>,
    document: &Value,
    save_metadata: &Value,
    archive_path: &Path,
    thumbnail: bool,
) -> Result<(Document, Vec<String>)> {
    let page_id = "00000000-0000-4000-8000-000000000001";
    let dependency_page_id = "00000000-0000-4000-8000-000000000002";
    // Sketch interop derives page IDs from member references. Keep those IDs
    // UUIDs as required by the shared frontend scene contract.
    let page_references =
        json!([{"_ref":format!("pages/{page_id}")},{"_ref":format!("pages/{dependency_page_id}")}]);
    let mut page = json!({"_class":"page","do_objectID":page_id,"name":"当前对象"});
    page["layers"] = Value::Array(roots);
    let dependencies = json!({"_class":"page","do_objectID":"00000000-0000-4000-8000-000000000002","name":"组件依赖","layers":masters.into_values().collect::<Vec<_>>()});
    let pages = BTreeMap::from([
        (page_id.to_owned(), page),
        (dependency_page_id.to_owned(), dependencies),
    ]);
    let mut entries = BTreeMap::new();
    // File-backed embedded fonts belong to the same bounded archive workset as images.
    // Only extract fonts referenced by this window (or all fonts when conservative
    // decoding is needed, e.g. legacy archivedAttributedString / textModel).
    let mut resources = images;
    if let Some(needed_fonts) = interop::needed_sketch_font_archive_paths(document, &pages) {
        resources.extend(needed_fonts);
    } else {
        for reference in document
            .get("fontReferences")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let data = &reference["fontData"];
            if data["_class"] == "MSJSONFileReference" && data["_ref_class"] == "MSFontData" {
                if let Some(path) = data["_ref"].as_str().filter(|p| p.starts_with("fonts/")) {
                    resources.insert(path.to_owned());
                }
            }
        }
    }
    let mut bitmaps = interop::SourceBitmapRefs::new();
    if !resources.is_empty() {
        let mut archive =
            zip::ZipArchive::new(File::open(archive_path).map_err(issue)?).map_err(issue)?;
        let mut image_bytes = 0u64;
        for i in 0..archive.len() {
            let file = archive.by_index_raw(i).map_err(issue)?;
            if file.name_raw().starts_with(b"images/") {
                image_bytes = image_bytes.saturating_add(file.size());
            }
            if image_bytes > 16 * 1024 * 1024 {
                break;
            }
        }
        let large = image_bytes > 16 * 1024 * 1024;
        let mut size = 0u64;
        for resource in resources {
            let mut entry = archive.by_name(&resource).map_err(issue)?;
            let mut prefix: Option<[u8; 33]> = None;
            if large && resource.starts_with("images/") && entry.size() >= 33 {
                let mut header = [0u8; 33];
                entry.read_exact(&mut header).map_err(issue)?;
                if &header[..8] == b"\x89PNG\r\n\x1a\n" && &header[12..16] == b"IHDR" {
                    if let Some((uri, dims)) = super::bitmaps::project_with_header(
                        archive_path,
                        &resource,
                        entry.size(),
                        &header,
                        &mut entry,
                        thumbnail,
                    )? {
                        bitmaps.insert(resource, (uri.into(), dims));
                        continue;
                    }
                } else if resource.to_ascii_lowercase().ends_with(".png") {
                    return Err(issue("Invalid Sketch PNG header"));
                } else {
                    prefix = Some(header);
                }
            } else if large
                && resource.starts_with("images/")
                && resource.to_ascii_lowercase().ends_with(".png")
            {
                if let Some((uri, dims)) = super::bitmaps::project(
                    archive_path,
                    &resource,
                    entry.size(),
                    &mut entry,
                    thumbnail,
                )? {
                    bitmaps.insert(resource, (uri.into(), dims));
                    continue;
                }
            }
            size += entry.size();
            if size > 16 * 1024 * 1024 {
                return Err(issue(
                    "Image and font working set exceeds the bounded canvas transfer; choose a smaller object",
                ));
            }
            let mut bytes = Vec::new();
            if let Some(header) = prefix {
                bytes.extend_from_slice(&header);
            }
            let remaining_cap = (16u64 * 1024 * 1024 + 1).saturating_sub(bytes.len() as u64);
            entry
                .by_ref()
                .take(remaining_cap)
                .read_to_end(&mut bytes)
                .map_err(issue)?;
            entries.insert(resource, bytes);
        }
    }
    let report = interop::import_sketch_source_bitmap_window(
        &entries,
        save_metadata,
        document,
        &pages,
        &page_references,
        &bitmaps,
    )
    .map_err(issue)?;
    Ok((report.document, report.warnings))
}
/// The JSON source tree starts at the file envelope. The editable catalogue
/// starts at direct members of its node map, never metadata or paint records.
/// Paging without search can address the compact navigation slice directly.
pub(super) fn list_json_nodes(
    s: &Session,
    request: &Request,
    query: Option<&str>,
) -> Result<Value> {
    let [part] = s.parts.as_slice() else {
        return Err(issue("Invalid JSON source parts"));
    };
    let index = &part.index;
    let map = index.json_nodes(&s.directory)?;
    let offset = request.offset;
    let limit = request.limit.unwrap_or(100).clamp(1, 200);
    let rows = index.children(Some(map));
    let mut items = Vec::new();
    let item = |n: usize| {
        let row = &index.entries[n];
        json!({"key":format!("0:{n}"),"id":row.id,"name":row.name,"kind":row.kind,
            "bytes":row.span.len(),"part":part.name,"hasChildren":false})
    };
    let total = if request.key.is_some() {
        // Source node records are flat. Their authored children are resolved
        // by the working-set dependency walk when the row is opened.
        0
    } else if let Some(query) = query {
        let mut count = 0;
        for &n in rows {
            if index.name_matches(n, query) || index.entries[n].id.eq_ignore_ascii_case(query) {
                if count >= offset && items.len() < limit {
                    items.push(item(n));
                }
                count += 1;
            }
        }
        count
    } else {
        items.extend(rows.iter().skip(offset).take(limit).map(|n| item(*n)));
        rows.len()
    };
    let has_more = offset.saturating_add(items.len()) < total;
    Ok(
        json!({"owner":s.owner,"revision":s.revision,"items":items,"total":total,"offset":offset,"hasMore":has_more}),
    )
}

fn json_projection(
    s: &Session,
    p: usize,
    n: usize,
    cancel: &AtomicBool,
) -> Result<(Document, Vec<String>)> {
    let entry = &s.parts[p].index.entries[n];
    let index = &s.parts[p].index;
    let nodes_map = index.json_nodes(&s.directory)?;
    if index.json_node(nodes_map, &entry.id)? != Some(n) {
        return Err(issue("Select a design node from the nodes collection"));
    }
    // Open the immutable source once for the complete dependency walk.
    let mut file = File::open(s.directory.join(&s.parts[p].file)).map_err(issue)?;
    let schema: Value = serde_json::from_slice(&field(s, p, 0, "schemaVersion")?).map_err(issue)?;
    let mut nodes = serde_json::Map::new();
    let mut pending = vec![entry.id.clone()];
    let mut remaining = json_stream::limit() as u64;
    let mut input = s.state.changes[p]
        .reader(&mut file, s.parts[p].base_bytes)
        .map_err(issue)?;
    let mut raw = Vec::new();
    while let Some(id) = pending.pop() {
        check_cancel(cancel).map_err(issue)?;
        if nodes.contains_key(&id) {
            continue;
        }
        let ordinal = index
            .json_node(nodes_map, &id)?
            .ok_or_else(|| issue("Working-set dependency is missing from source nodes"))?;
        let span = index.entries[ordinal].span;
        remaining = remaining
            .checked_sub(span.len())
            .ok_or_else(|| issue("Choose a smaller canvas subtree/dependency working set"))?;
        raw.clear();
        raw.try_reserve(span.len() as usize).map_err(issue)?;
        input.seek(SeekFrom::Start(span.start)).map_err(issue)?;
        input
            .by_ref()
            .take(span.len())
            .read_to_end(&mut raw)
            .map_err(issue)?;
        if raw.len() as u64 != span.len() {
            return Err(issue("Truncated source node"));
        }
        let node: Value = serde_json::from_slice(&raw).map_err(issue)?;
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            for child in children {
                if let Some(id) = child.as_str() {
                    pending.push(id.into())
                }
            }
        }
        if let Some(component) = node
            .pointer("/instance/componentId")
            .and_then(Value::as_str)
        {
            pending.push(component.into())
        }
        nodes.insert(id, node);
    }
    let mut value = json!({"schemaVersion":schema,"id":"working","name":"当前对象","pages":[{"id":"00000000-0000-4000-8000-000000000001","name":"当前对象","background":"#ffffff","children":[entry.id]}],"nodes":nodes,"fonts":{}});
    for key in ["colorManagement", "rasterProfile", "designSystem"] {
        if let Ok(raw) = field(s, p, 0, key) {
            value[key] = serde_json::from_slice(&raw).map_err(issue)?;
        }
    }
    let document: Document = serde_json::from_value(value).map_err(issue)?;
    Ok((document, Vec::new()))
}
pub(super) fn project(s: &mut Session, request: Request, cancel: &AtomicBool) -> Result<Value> {
    let (p, n) = location(s, request.key.as_deref())?;
    let working_id = request
        .working_document_id
        .as_deref()
        .filter(|id| identity(id))
        .ok_or_else(|| issue("Missing working-set identity"))?;
    let (mut document, warnings) = if s.format == "sketch" {
        sketch_projection(s, p, n)?
    } else {
        json_projection(s, p, n, cancel)?
    };
    document.id = working_id.into();
    // Match the existing editing-adoption profile normalization. Otherwise a
    // managed Sketch working set defaults to analytic on its first edit and
    // shared admission correctly rejects that incompatible coverage profile.
    if document.raster_profile.is_none() {
        document.raster_profile = Some(if document.color_management.is_some() {
            futureox_design_kernel::fidelity::RasterProfile::Figma
        } else {
            futureox_design_kernel::fidelity::RasterProfile::Analytic
        });
    }
    document.validate().map_err(issue)?;
    json_stream::publish(s, request, document, warnings, cancel)
}
fn source_layer_views(
    session: &Session,
    baseline: &Document,
    edited: &Document,
    retained_links: &interop::SketchImageLinks,
    cancel: &AtomicBool,
) -> Result<(Vec<Value>, Vec<Value>)> {
    let mut links = retained_links.clone();
    links.extend(super::bitmaps::existing_links(session, baseline, cancel)?);
    let before = interop::export_sketch_source_layers(baseline, &links).map_err(issue)?;
    check_cancel(cancel).map_err(issue)?;
    let after = interop::export_sketch_source_layers(edited, &links).map_err(issue)?;
    let mut allowed_refs = report_image_links(&before);
    allowed_refs.extend(links.values().map(|(member, _)| member.as_str()));
    let after_refs = report_image_links(&after);
    if !after_refs.is_subset(&allowed_refs) {
        return Err(issue(
            "New Sketch image references require a source asset transaction",
        ));
    }
    if !after_refs.is_empty() {
        let linked_members: HashSet<&str> =
            links.values().map(|(member, _)| member.as_str()).collect();
        if after_refs
            .iter()
            .any(|reference| !linked_members.contains(reference))
        {
            let archive_members = super::bitmaps::archive_image_members(session, cancel)?;
            if after_refs
                .iter()
                .any(|reference| !archive_members.contains(*reference))
            {
                return Err(issue(
                    "New Sketch image references require a source asset transaction",
                ));
            }
        }
    }
    Ok((before, after))
}

fn report_image_links(roots: &[Value]) -> HashSet<&str> {
    let mut references = HashSet::new();
    let mut pending: Vec<_> = roots.iter().collect();
    while let Some(value) = pending.pop() {
        match value {
            Value::Object(fields) => {
                if let Some(reference) = fields
                    .get("_ref")
                    .and_then(Value::as_str)
                    .filter(|reference| reference.starts_with("images/"))
                {
                    references.insert(reference);
                }
                pending.extend(fields.values());
            }
            Value::Array(values) => pending.extend(values),
            _ => {}
        }
    }
    references
}

pub(super) fn equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    // JS JSON transport normalizes 0.0 to 0 (and -0 to 0). Compare the bounded
    // working view by exact numeric value, keeping original raw source bytes
    // whenever that view is unchanged. This never rewrites readonly metadata.
    match (a, b) {
        (None, None) => true,
        (Some(Value::Number(a)), Some(Value::Number(b))) => {
            a == b || a.as_f64().zip(b.as_f64()).is_some_and(|(a, b)| a == b)
        }
        (Some(Value::Array(a)), Some(Value::Array(b))) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equal(Some(a), Some(b)))
        }
        (Some(Value::Object(a)), Some(Value::Object(b))) => {
            a.len() == b.len() && a.iter().all(|(key, a)| equal(Some(a), b.get(key)))
        }
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}
fn raw_paints(original: &str, before: &[Value], after: &[Value]) -> Result<String> {
    let originals: Vec<Box<RawValue>> = serde_json::from_str(original).map_err(issue)?;
    let slots: Vec<usize> = if originals.len() == before.len() {
        (0..originals.len()).collect()
    } else {
        let active: Vec<usize> = originals
            .iter()
            .enumerate()
            .filter_map(|(i, raw)| {
                let value: Value = serde_json::from_str(raw.get()).ok()?;
                (value.get("isEnabled") != Some(&Value::Bool(false))).then_some(i)
            })
            .collect();
        if active.len() != before.len()
            || before
                .iter()
                .any(|item| item.get("isEnabled") == Some(&Value::Bool(false)))
        {
            return Err(issue(
                "Source paint mapping is ambiguous; edit these properties through JSON",
            ));
        }
        active
    };
    let mut used = HashSet::new();
    let mut replacements = Vec::new();
    for (position, value) in after.iter().enumerate() {
        let matched = before
            .iter()
            .enumerate()
            .find(|(i, b)| !used.contains(i) && equal(Some(b), Some(value)))
            .map(|(i, _)| i)
            .or_else(|| (position < before.len() && !used.contains(&position)).then_some(position));
        let bytes = if let Some(i) = matched {
            used.insert(i);
            raw_object(originals[slots[i]].get().as_bytes(), &before[i], value)?
        } else {
            serde_json::to_vec(value).map_err(issue)?
        };
        replacements.push(String::from_utf8(bytes).map_err(issue)?);
    }
    let mut replacement = replacements.into_iter();
    let mut items = Vec::new();
    let mut slots = slots.into_iter().peekable();
    for (i, raw) in originals.into_iter().enumerate() {
        if slots.peek() == Some(&i) {
            slots.next();
            if let Some(value) = replacement.next() {
                items.push(value);
            }
        } else {
            items.push(raw.get().to_owned());
        }
    }
    items.extend(replacement);
    Ok(format!("[{}]", items.join(",")))
}
fn curve_coordinate(value: &Value) -> Result<[f64; 2]> {
    let xy = if let Some(text) = value.as_str() {
        let values = text
            .trim_matches(['{', '}'])
            .split(',')
            .map(|s| s.trim().parse::<f64>())
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(issue)?;
        if values.len() != 2 {
            return Err(issue("Invalid canonical curve coordinate"));
        }
        [values[0], values[1]]
    } else {
        [
            value
                .get("x")
                .and_then(Value::as_f64)
                .ok_or_else(|| issue("Missing curve x"))?,
            value
                .get("y")
                .and_then(Value::as_f64)
                .ok_or_else(|| issue("Missing curve y"))?,
        ]
    };
    if !xy.iter().all(|v| v.is_finite()) {
        return Err(issue("Nonfinite curve coordinate"));
    }
    Ok(xy)
}
fn points_already_frame_normalized(layer: &Value) -> bool {
    layer
        .pointer("/userInfo/com.futureox.design-kernel/geometryUnits")
        .and_then(Value::as_str)
        == Some("normalized")
        && layer
            .get("points")
            .and_then(Value::as_array)
            .is_some_and(|points| {
                points.iter().all(|point| {
                    point
                        .get("point")
                        .is_none_or(|value| value.as_str().is_some())
                })
            })
}
fn source_curve_points(layer: &Value, normalized: bool) -> Result<Vec<Value>> {
    // The kernel exporter now writes frame-normalized strings and marks them.
    // Dividing those strings again would move a source edit off the geometry
    // the file already stores.
    let already = points_already_frame_normalized(layer);
    let divide = normalized && !already;
    let width = layer
        .pointer("/frame/width")
        .and_then(Value::as_f64)
        .ok_or_else(|| issue("Source curve frame missing"))?;
    let height = layer
        .pointer("/frame/height")
        .and_then(Value::as_f64)
        .ok_or_else(|| issue("Source curve frame missing"))?;
    if divide && (width <= 0. || height <= 0.) {
        return Err(issue(
            "Set a nonzero source path extent before editing its points",
        ));
    }
    let mut points = layer["points"]
        .as_array()
        .ok_or_else(|| issue("Canonical curve points missing"))?
        .clone();
    for point in &mut points {
        for (key, active) in [
            ("point", true),
            ("curveFrom", point["hasCurveFrom"] == true),
            ("curveTo", point["hasCurveTo"] == true),
        ] {
            if !active {
                point.as_object_mut().unwrap().remove(key);
                continue;
            }
            if let Some(value) = point.get(key) {
                if already && value.as_str().is_some() {
                    continue;
                }
                let xy = curve_coordinate(value)?;
                point[key] = json!(format!(
                    "{{{}, {}}}",
                    if divide { xy[0] / width } else { xy[0] },
                    if divide { xy[1] / height } else { xy[1] }
                ));
            }
        }
    }
    Ok(points)
}
fn source_new_layer(layer: &Value) -> Result<Value> {
    let mut value = layer.clone();
    if value.get("_class").and_then(Value::as_str) == Some("shapePath") {
        value["points"] = json!(source_curve_points(layer, true)?);
        for point in value["points"].as_array_mut().unwrap() {
            for key in ["curveFrom", "curveTo"] {
                if point.get(key).is_none() {
                    point[key] = point["point"].clone();
                }
            }
        }
        if value.get("userInfo").is_none() {
            value["userInfo"] = json!({});
        }
        if value["userInfo"]
            .get("com.futureox.design-kernel")
            .is_none()
        {
            value["userInfo"]["com.futureox.design-kernel"] = json!({});
        }
        value["userInfo"]["com.futureox.design-kernel"]["geometryUnits"] = json!("normalized");
    }
    if let Some(children) = value.get_mut("layers").and_then(Value::as_array_mut) {
        for child in children {
            *child = source_new_layer(child)?;
        }
    }
    Ok(value)
}
pub(super) fn source_normalized(s: &Session, p: usize, n: usize) -> Result<bool> {
    let entry = s.parts[p].index.entry(n, &s.directory)?;
    let Some(span) = entry
        .fields
        .iter()
        .find(|f| f.key == "userInfo")
        .map(|f| f.value)
    else {
        return Ok(true);
    };
    let value: Value = serde_json::from_slice(&read_span(s, p, span)?).map_err(issue)?;
    Ok(value
        .pointer("/com.futureox.design-kernel/originalId")
        .is_none()
        || value
            .pointer("/com.futureox.design-kernel/geometryUnits")
            .and_then(Value::as_str)
            == Some("normalized"))
}
pub(super) fn source_field_equal(
    before: &Value,
    after: &Value,
    key: &str,
    normalized: bool,
) -> Result<bool> {
    if equal(before.get(key), after.get(key))
        && (key != "points"
            || equal(
                before.pointer("/frame/width"),
                after.pointer("/frame/width"),
            ) && equal(
                before.pointer("/frame/height"),
                after.pointer("/frame/height"),
            ))
    {
        return Ok(true);
    }
    if key == "points"
        && normalized
        && before.get("_class").and_then(Value::as_str) == Some("shapePath")
        && after.get("_class").and_then(Value::as_str) == Some("shapePath")
    {
        let a = json!(source_curve_points(before, true)?);
        let b = json!(source_curve_points(after, true)?);
        return Ok(equal(Some(&a), Some(&b)));
    }
    Ok(equal(before.get(key), after.get(key)))
}
pub(super) fn raw_object(original: &[u8], before: &Value, after: &Value) -> Result<Vec<u8>> {
    raw_object_units(original, before, after, None)
}
pub(super) fn raw_object_units(
    original: &[u8],
    before: &Value,
    after: &Value,
    units: Option<bool>,
) -> Result<Vec<u8>> {
    if before.get("_class").is_some()
        && after.get("_class").is_some()
        && before.get("_class") != after.get("_class")
    {
        return Err(issue(
            "Source layer class conversion requires a separate native document; the source draft is retained",
        ));
    }
    let mut fields: BTreeMap<String, Box<RawValue>> =
        serde_json::from_slice(original).map_err(issue)?;
    // Ordinary Sketch curve points are normalized to the frame. A kernel
    // export marks that convention with geometryUnits; older exports stored
    // pixel coordinates beside originalId and still take the pixel path.
    let normalized_source = units.unwrap_or_else(|| {
        fields
            .get("userInfo")
            .and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok())
            .is_none_or(|value| {
                value
                    .pointer("/com.futureox.design-kernel/originalId")
                    .is_none()
                    || value
                        .pointer("/com.futureox.design-kernel/geometryUnits")
                        .and_then(Value::as_str)
                        == Some("normalized")
            })
    });
    let mut keys: HashSet<&str> = before
        .as_object()
        .ok_or_else(|| issue("Invalid baseline object"))?
        .keys()
        .map(String::as_str)
        .collect();
    keys.extend(
        after
            .as_object()
            .ok_or_else(|| issue("Invalid edited object"))?
            .keys()
            .map(String::as_str),
    );
    for key in keys {
        if source_field_equal(before, after, key, normalized_source)? {
            continue;
        }
        // The codec supplies originalId even for native Sketch layers that
        // never had our namespace. Persist only changes to the namespace, so
        // an add/remove layout cycle leaves no synthetic identifier behind.
        if key == "userInfo"
            && before.get("_class").is_some()
            && let (Some(b), Some(a)) = (before.get(key), after.get(key))
            && b.is_object()
            && a.is_object()
        {
            const NS: &str = "com.futureox.design-kernel";
            let raw = fields.get(key).map_or("{}", |field| field.get());
            let original: Value = serde_json::from_str(raw).map_err(issue)?;
            if original.is_object()
                && original.get(NS).is_none_or(Value::is_object)
                && b.get(NS).is_some_and(Value::is_object)
                && a.get(NS).is_some_and(Value::is_object)
                && b[NS].get("originalId").is_some()
                && b[NS].get("originalId") == a[NS].get("originalId")
                && original
                    .get(NS)
                    .and_then(|info| info.get("originalId"))
                    .is_none()
            {
                let mut edited = a.clone();
                let info = edited[NS].as_object_mut().unwrap();
                info.remove("originalId");
                if info.is_empty()
                    && original
                        .get(NS)
                        .and_then(Value::as_object)
                        .is_none_or(|saved| saved.keys().all(|k| b[NS].get(k).is_some()))
                {
                    edited.as_object_mut().unwrap().remove(NS);
                }
                let merged = raw_object(raw.as_bytes(), b, &edited)?;
                if merged == b"{}" {
                    fields.remove(key);
                } else {
                    fields.insert(
                        key.into(),
                        RawValue::from_string(String::from_utf8(merged).map_err(issue)?)
                            .map_err(issue)?,
                    );
                }
                continue;
            }
        }
        if key == "points"
            && before.get("_class").and_then(Value::as_str) == Some("shapePath")
            && after.get("_class").and_then(Value::as_str) == Some("shapePath")
        {
            let raw = fields
                .get(key)
                .ok_or_else(|| issue("Source curve points missing"))?;
            let originals: Vec<Box<RawValue>> = serde_json::from_str(raw.get()).map_err(issue)?;
            let mut old = source_curve_points(before, normalized_source)?;
            let mut new = source_curve_points(after, normalized_source)?;
            if originals.len() != old.len() || old.len() != new.len() {
                return Err(issue(
                    "Source point insertion/deletion requires a topology-aware working set; the draft is retained",
                ));
            }
            let mut merged = Vec::with_capacity(new.len());
            for ((raw, b), a) in originals.iter().zip(&mut old).zip(&mut new) {
                for key in ["curveFrom", "curveTo"] {
                    if a.get(key).is_none() {
                        if let Some(value) = b.get(key) {
                            a[key] = value.clone();
                        }
                    }
                }
                let original: Value = serde_json::from_str(raw.get()).map_err(issue)?;
                for key in ["point", "curveFrom", "curveTo"] {
                    if let Some(source) = original.get(key).filter(|v| v.is_object()) {
                        let mapped = |value: &Value| -> Result<Value> {
                            let xy = curve_coordinate(value)?;
                            let mut value = json!({"x":xy[0],"y":xy[1]});
                            if let Some(class) = source.get("_class") {
                                value["_class"] = class.clone();
                            }
                            Ok(value)
                        };
                        if let Some(value) = b.get(key) {
                            b[key] = mapped(value)?;
                        } else if a.get(key).is_some() {
                            b[key] = mapped(source)?;
                        }
                        if let Some(value) = a.get(key) {
                            a[key] = mapped(value)?;
                        }
                    }
                }
                let bytes = raw_object(raw.get().as_bytes(), b, a)?;
                merged.push(
                    RawValue::from_string(String::from_utf8(bytes).map_err(issue)?)
                        .map_err(issue)?,
                );
            }
            fields.insert(
                key.to_owned(),
                RawValue::from_string(serde_json::to_string(&merged).map_err(issue)?)
                    .map_err(issue)?,
            );
        } else if key == "layers" {
            let originals: Vec<Box<RawValue>> = fields
                .get(key)
                .map(|v| serde_json::from_str(v.get()))
                .transpose()
                .map_err(issue)?
                .unwrap_or_default();
            let mut raw_by_id = HashMap::new();
            for raw in originals {
                let value: Value = serde_json::from_str(raw.get()).map_err(issue)?;
                if let Some(id) = value.get("do_objectID").and_then(Value::as_str) {
                    raw_by_id.insert(id.to_ascii_uppercase(), raw);
                }
            }
            let baseline: HashMap<String, &Value> = before
                .get("layers")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|v| {
                    v.get("do_objectID")
                        .and_then(Value::as_str)
                        .map(|id| (id.to_ascii_uppercase(), v))
                })
                .collect();
            let mut list = String::from("[");
            for child in after
                .get("layers")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if list.len() > 1 {
                    list.push(',')
                }
                let id = child
                    .get("do_objectID")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_uppercase();
                let bytes =
                    if let (Some(raw), Some(before)) = (raw_by_id.get(&id), baseline.get(&id)) {
                        raw_object(raw.get().as_bytes(), before, child)?
                    } else {
                        serde_json::to_vec(&source_new_layer(child)?).map_err(issue)?
                    };
                list.push_str(std::str::from_utf8(&bytes).map_err(issue)?);
            }
            list.push(']');
            fields.insert(key.to_owned(), RawValue::from_string(list).map_err(issue)?);
        } else if let Some(value) = after.get(key) {
            let merged = if let (Some(raw), Some(b)) = (fields.get(key), before.get(key)) {
                if b.is_object() && value.is_object() {
                    String::from_utf8(raw_object(raw.get().as_bytes(), b, value)?).map_err(issue)?
                } else if matches!(key, "fills" | "borders" | "shadows" | "innerShadows")
                    && b.is_array()
                    && value.is_array()
                {
                    raw_paints(raw.get(), b.as_array().unwrap(), value.as_array().unwrap())?
                } else {
                    serde_json::to_string(value).map_err(issue)?
                }
            } else {
                serde_json::to_string(value).map_err(issue)?
            };
            fields.insert(
                key.to_owned(),
                RawValue::from_string(merged).map_err(issue)?,
            );
        } else {
            fields.remove(key);
        }
    }
    serde_json::to_vec(&fields).map_err(issue)
}
fn branch_index(s: &Session, p: usize, n: usize, bytes: &[u8]) -> Result<DiskIndex> {
    s.parts[p].index.replace_branch(n, bytes, &s.directory)
}
fn compare_ascii_folded(key: &str, upper: &str) -> std::cmp::Ordering {
    let left = key.as_bytes();
    let right = upper.as_bytes();
    let shared = left.len().min(right.len());
    for index in 0..shared {
        let folded = left[index].to_ascii_uppercase();
        if folded != right[index] {
            return folded.cmp(&right[index]);
        }
    }
    left.len().cmp(&right.len())
}

pub(super) fn unloaded_source_conflict(s: &Session, new_ids: &HashSet<String>) -> bool {
    if new_ids.is_empty() {
        return false;
    }
    let mut sorted: Vec<&str> = new_ids.iter().map(String::as_str).collect();
    sorted.sort_unstable();
    s.parts
        .iter()
        .flat_map(|part| &part.index.entries)
        .any(|entry| {
            sorted
                .binary_search_by(|candidate| compare_ascii_folded(&entry.id, candidate))
                .is_ok()
        })
}

fn preserve_dependency_scope(before: &Document, after: &Document) -> Result<()> {
    let mut owned: HashSet<&str> = HashSet::new();
    let mut pending: Vec<&str> = before.pages[0]
        .children
        .iter()
        .map(String::as_str)
        .collect();
    while let Some(id) = pending.pop() {
        if owned.insert(id) {
            if let Some(node) = before.nodes.get(id) {
                pending.extend(node.children.iter().map(String::as_str));
            }
        }
    }
    for (id, node) in &before.nodes {
        if owned.contains(id.as_str()) {
            continue;
        }
        let Some(next) = after.nodes.get(id) else {
            return Err(issue(
                "Component dependencies are read-only in this working set; open that source component to edit it",
            ));
        };
        if node == next {
            continue;
        }
        if !equal(
            Some(&serde_json::to_value(node).map_err(issue)?),
            Some(&serde_json::to_value(next).map_err(issue)?),
        ) {
            return Err(issue(
                "Component dependencies are read-only in this working set; open that source component to edit it",
            ));
        }
    }
    Ok(())
}

pub(super) fn preserve_point_order(
    before: &futureox_design_kernel::scene::Node,
    after: &futureox_design_kernel::scene::Node,
) -> Result<()> {
    if let Some(old) = &before.network {
        let next = after.network.as_ref().ok_or_else(|| {
            issue("Keep source point topology while editing properties; the draft is retained")
        })?;
        if old
            .vertices
            .iter()
            .map(|v| &v.id)
            .ne(next.vertices.iter().map(|v| &v.id))
            || old
                .edges
                .iter()
                .map(|e| (&e.id, &e.from, &e.to))
                .ne(next.edges.iter().map(|e| (&e.id, &e.from, &e.to)))
        {
            return Err(issue(
                "Source point insertion, deletion or reordering requires a topology-aware working set; the draft is retained",
            ));
        }
    }
    Ok(())
}

/// A complete, selected Sketch object may move its existing children across
/// parents. Match them against the original bytes by identity, not by their
/// former parent, so regrouping retains fields that the editor never decoded.
fn reconcile_layers(
    originals: &[&serde_json::value::RawValue],
    baseline: &[Value],
    edited: &[Value],
    cancel: &AtomicBool,
) -> Result<Vec<Box<serde_json::value::RawValue>>> {
    use serde_json::value::RawValue;
    #[derive(Deserialize)]
    struct Layer<'a> {
        #[serde(rename = "do_objectID")]
        id: String,
        #[serde(borrow, default)]
        layers: Vec<&'a RawValue>,
    }
    fn layer_id(object: &Value) -> Result<String> {
        object
            .get("do_objectID")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_ascii_uppercase)
            .ok_or_else(|| issue("Sketch subtree has a layer without identity"))
    }
    fn children(object: &Value) -> impl Iterator<Item = &Value> {
        object
            .get("layers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    }
    fn index_values<'a>(
        roots: &'a [Value],
        cancel: &AtomicBool,
    ) -> Result<HashMap<String, &'a Value>> {
        let mut found = HashMap::new();
        let mut todo: Vec<_> = roots.iter().collect();
        while let Some(node) = todo.pop() {
            check_cancel(cancel).map_err(issue)?;
            if found.insert(layer_id(node)?, node).is_some() {
                return Err(issue("Ambiguous Sketch layer identity in selected subtree"));
            }
            todo.extend(children(node));
        }
        Ok(found)
    }
    fn without_children(object: &Value) -> Result<Value> {
        let fields = object
            .as_object()
            .ok_or_else(|| issue("Invalid Sketch layer object"))?;
        Ok(Value::Object(
            fields
                .iter()
                .filter(|(field, _)| field.as_str() != "layers")
                .map(|(field, value)| (field.clone(), value.clone()))
                .collect(),
        ))
    }
    fn rebuild(
        edited: &Value,
        baseline: &HashMap<String, &Value>,
        original: &HashMap<String, &RawValue>,
        cancel: &AtomicBool,
    ) -> Result<Box<RawValue>> {
        check_cancel(cancel).map_err(issue)?;
        let id = layer_id(edited)?;
        if let (Some(before), Some(raw)) = (baseline.get(&id), original.get(&id)) {
            if equal(Some(before), Some(edited)) {
                return RawValue::from_string(raw.get().to_owned()).map_err(issue);
            }
        }
        let after = without_children(edited)?;
        let mut fields: BTreeMap<String, Box<RawValue>> = if let (Some(before), Some(raw)) =
            (baseline.get(&id), original.get(&id))
        {
            let mut original_fields: BTreeMap<&str, &RawValue> =
                serde_json::from_str(raw.get()).map_err(issue)?;
            original_fields.remove("layers");
            let shallow = serde_json::to_vec(&original_fields).map_err(issue)?;
            let patched = raw_object(&shallow, &without_children(before)?, &after)?;
            serde_json::from_slice(&patched).map_err(issue)?
        } else {
            serde_json::from_slice(&serde_json::to_vec(&after).map_err(issue)?).map_err(issue)?
        };
        if edited.get("layers").is_some() {
            let descendants = children(edited)
                .map(|child| rebuild(child, baseline, original, cancel))
                .collect::<Result<Vec<_>>>()?;
            fields.insert(
                "layers".into(),
                RawValue::from_string(serde_json::to_string(&descendants).map_err(issue)?)
                    .map_err(issue)?,
            );
        }
        RawValue::from_string(serde_json::to_string(&fields).map_err(issue)?).map_err(issue)
    }

    let baseline_index = index_values(baseline, cancel)?;
    index_values(edited, cancel)?;
    let mut raw_index = HashMap::new();
    let mut todo = originals.to_vec();
    while let Some(raw) = todo.pop() {
        check_cancel(cancel).map_err(issue)?;
        let layer: Layer<'_> = serde_json::from_str(raw.get()).map_err(issue)?;
        if raw_index
            .insert(layer.id.to_ascii_uppercase(), raw)
            .is_some()
        {
            return Err(issue("Ambiguous source layer identity"));
        }
        todo.extend(layer.layers);
    }
    if raw_index.len() != baseline_index.len()
        || !raw_index.keys().all(|id| baseline_index.contains_key(id))
    {
        return Err(issue(
            "Source subtree is incomplete; reload a complete object before editing its structure",
        ));
    }
    edited
        .iter()
        .map(|node| rebuild(node, &baseline_index, &raw_index, cancel))
        .collect()
}

fn validate_topology_changes(
    s: &Session,
    baseline: &Document,
    edited: &Document,
    retained_links: &interop::SketchImageLinks,
    retained_presets: &[interop::SketchExportPreset],
    cancel: &AtomicBool,
) -> Result<(Vec<Value>, Vec<Value>)> {
    if s.format != "sketch" || !s.state.group_placements.is_empty() {
        return Err(issue(
            "This source object does not support a structure commit",
        ));
    }
    preserve_dependency_scope(baseline, edited)?;
    edited.validate().map_err(issue)?;
    let mut links = retained_links.clone();
    links.extend(super::bitmaps::existing_links(s, baseline, cancel)?);
    let mut owned = HashSet::new();
    let mut todo: Vec<_> = edited.pages[0]
        .children
        .iter()
        .map(String::as_str)
        .collect();
    while let Some(id) = todo.pop() {
        check_cancel(cancel).map_err(issue)?;
        if owned.insert(id) {
            let node = edited
                .nodes
                .get(id)
                .ok_or_else(|| issue("Missing edited source layer"))?;
            todo.extend(node.children.iter().map(String::as_str));
        }
    }
    let mut new = HashSet::new();
    for (id, node) in &edited.nodes {
        check_cancel(cancel).map_err(issue)?;
        if let Some(old) = baseline.nodes.get(id) {
            if !std::ptr::eq(old, node) && old != node {
                preserve_point_order(old, node)?;
                interop::export_sketch_layer_edit_with_links(baseline, edited, id, Some(&links))
                    .map_err(issue)?;
            }
        } else {
            if !owned.contains(id.as_str()) || !new.insert(id.to_ascii_uppercase()) {
                return Err(issue(
                    "New Sketch layer is outside the selected subtree or has an ambiguous identity",
                ));
            }
            interop::validate_sketch_new_layer_in_source_with_presets(
                node,
                baseline,
                edited,
                retained_presets,
            )
            .map_err(issue)?;
        }
    }
    if unloaded_source_conflict(s, &new) {
        return Err(issue(
            "New working node conflicts with an unloaded source node",
        ));
    }
    source_layer_views(s, baseline, edited, retained_links, cancel)
}

pub(super) fn commit_scene_subtree(
    s: &mut Session,
    key: &str,
    baseline: &Document,
    edited: &Document,
    retained_links: &interop::SketchImageLinks,
    retained_presets: &[interop::SketchExportPreset],
    cancel: &AtomicBool,
) -> Result<(String, Value)> {
    use serde_json::value::RawValue;
    let (p, n) = location(s, Some(key))?;
    let entry = &s.parts[p].index.entries[n];
    let root = entry.id.clone();
    let selected = baseline.pages.first().map(|page| page.children.as_slice());
    if entry.kind == "page" || !matches!(selected, Some([only]) if only.eq_ignore_ascii_case(&root))
    {
        return Err(issue(
            "Open one complete source object before editing its structure",
        ));
    }
    if edited.pages[0].children != baseline.pages[0].children {
        return Err(issue(
            "Keep the selected source root while editing its descendants",
        ));
    }
    let (before, after) = validate_topology_changes(
        s,
        baseline,
        edited,
        retained_links,
        retained_presets,
        cancel,
    )?;
    if before.len() != 1 || after.len() != 1 {
        return Err(issue("Keep the selected Sketch object as the working root"));
    }
    let bytes = read_window(s, p, entry.span, MAX_FRAGMENT_BYTES)?;
    let original: &RawValue = serde_json::from_slice(&bytes).map_err(issue)?;
    let mut result = reconcile_layers(&[original], &before, &after, cancel)?;
    let bytes = result
        .pop()
        .ok_or_else(|| issue("Edited Sketch root is missing"))?
        .get()
        .as_bytes()
        .to_vec();
    let mut next = s.state.clone();
    next.changes[p]
        .replace(entry.span, bytes.clone(), s.parts[p].base_bytes)
        .map_err(issue)?;
    let index = branch_index(s, p, n, &bytes)?;
    let mut roots = index
        .entries
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.id.eq_ignore_ascii_case(&root));
    let Some((ordinal, _)) = roots.next() else {
        return Err(issue("Selected source root is no longer present"));
    };
    if roots.next().is_some() {
        return Err(issue("Source canvas identity is ambiguous"));
    }
    let next_key = format!("{p}:{ordinal}");
    let mut receipt = commit(
        s,
        next,
        HistoryTransition::PushEdit,
        Some((p, index)),
        cancel,
    )?;
    receipt["key"] = json!(next_key);
    Ok((next_key, receipt))
}

/// Save just the checked page window. Cold layer bodies and their delimiters
/// keep their original ownership, including after a window becomes empty.
pub(super) fn commit_scene_page_window(
    s: &mut Session,
    key: &str,
    window: &super::scene::PageRange,
    baseline: &Document,
    edited: &Document,
    retained_links: &interop::SketchImageLinks,
    retained_presets: &[interop::SketchExportPreset],
    cancel: &AtomicBool,
) -> Result<(String, super::scene::PageRange, Value)> {
    use serde_json::value::RawValue;
    let (p, n) = location(s, Some(key))?;
    let part = &s.parts[p];
    let source = &part.index.entries[n];
    if source.kind != "page" {
        return Err(issue("Source edit range belongs to a different object"));
    }
    let page_id = source.id.clone();
    let layers = part
        .index
        .entry(n, &s.directory)?
        .fields
        .into_iter()
        .find(|field| field.key == "layers")
        .ok_or_else(|| issue("Source page layers are missing"))?
        .value;
    let roots: Vec<_> = part
        .index
        .entries
        .iter()
        .filter(|entry| {
            entry.parent == Some(n)
                && entry.span.start >= layers.start
                && entry.span.end <= layers.end
        })
        .collect();
    let old = roots
        .get(window.offset..window.end)
        .ok_or_else(|| issue("Source page edit range is stale"))?;
    if roots.len() != window.total_roots
        || old.len() != baseline.pages[0].children.len()
        || !old
            .iter()
            .zip(&baseline.pages[0].children)
            .all(|(entry, id)| entry.id.eq_ignore_ascii_case(id))
    {
        return Err(issue("Source page edit identities changed"));
    }
    let (before, after) = validate_topology_changes(
        s,
        baseline,
        edited,
        retained_links,
        retained_presets,
        cancel,
    )?;
    if old
        .iter()
        .map(|entry| entry.span.end - entry.span.start)
        .sum::<u64>()
        > futureox_design_kernel::capacity::document_byte_limit() as u64
    {
        return Err(issue(
            "Choose a smaller source page window for structural editing",
        ));
    }
    let originals = old
        .iter()
        .map(|entry| read_window(s, p, entry.span, MAX_FRAGMENT_BYTES))
        .collect::<Result<Vec<_>>>()?;
    let raw = originals
        .iter()
        .map(|bytes| serde_json::from_slice::<&RawValue>(bytes).map_err(issue))
        .collect::<Result<Vec<_>>>()?;
    let new = reconcile_layers(&raw, &before, &after, cancel)?;
    let mut replacement = Vec::new();
    for (i, layer) in new.iter().enumerate() {
        if i != 0 {
            replacement.push(b',');
        }
        replacement.extend_from_slice(layer.get().as_bytes());
    }
    // An empty visible window can accept another insertion without a reload.
    let edit = if let (Some(first), Some(last)) = (old.first(), old.last()) {
        if !new.is_empty() {
            Span {
                start: first.span.start,
                end: last.span.end,
            }
        } else if let Some(next) = roots.get(window.end) {
            Span {
                start: first.span.start,
                end: next.span.start,
            }
        } else if window.offset > 0 {
            Span {
                start: roots[window.offset - 1].span.end,
                end: last.span.end,
            }
        } else {
            Span {
                start: first.span.start,
                end: last.span.end,
            }
        }
    } else if let Some(next) = roots.get(window.offset) {
        if !new.is_empty() {
            replacement.push(b',');
        }
        Span {
            start: next.span.start,
            end: next.span.start,
        }
    } else if let Some(previous) = roots.last() {
        if !new.is_empty() {
            replacement.insert(0, b',');
        }
        Span {
            start: previous.span.end,
            end: previous.span.end,
        }
    } else {
        let start = layers
            .start
            .checked_add(1)
            .ok_or_else(|| issue("Invalid source layers span"))?;
        Span { start, end: start }
    };
    let mut next = s.state.clone();
    next.changes[p]
        .splice(edit, replacement, part.base_bytes)
        .map_err(issue)?;
    let index = rebuild_index(s, p, &next.changes[p], cancel)?;
    let mut pages = index
        .entries
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.kind == "page" && entry.id.eq_ignore_ascii_case(&page_id));
    let Some((ordinal, _)) = pages.next() else {
        return Err(issue("Edited source page is missing"));
    };
    if pages.next().is_some() {
        return Err(issue("Source page identity is ambiguous"));
    }
    let key = format!("{p}:{ordinal}");
    let end = window.offset + new.len();
    let total_roots = roots.len() - old.len() + new.len();
    let range = super::scene::PageRange {
        offset: window.offset,
        end,
        total_roots,
        next_offset: (end < total_roots).then_some(end),
    };
    let mut receipt = commit(
        s,
        next,
        HistoryTransition::PushEdit,
        Some((p, index)),
        cancel,
    )?;
    receipt["key"] = json!(key);
    receipt["pageRange"] = json!(range);
    Ok((key, range, receipt))
}

pub(super) fn commit_canvas(
    s: &mut Session,
    request: Request,
    cancel: &AtomicBool,
) -> Result<Value> {
    if !s.state.group_placements.is_empty() {
        return Err(issue(
            "Use the source canvas property session while independent group placements are present",
        ));
    }
    let (p, n) = location(s, request.key.as_deref())?;
    let root_id = s.parts[p].index.entries[n].id.clone();
    let projection = s
        .projection
        .as_ref()
        .filter(|p| p.revision == s.revision && Some(p.key.as_str()) == request.key.as_deref())
        .ok_or_else(|| issue("Reload the canvas working set after a source edit"))?;
    if projection.transfer.is_some() {
        return Err(issue("Finish reading the projected document first"));
    }
    let limit = json_stream::canvas_limit(s);
    let text = request
        .json
        .as_deref()
        .filter(|s| s.len() <= limit)
        .ok_or_else(|| issue("Canvas working set exceeds the session allowance"))?;
    if s.format == "json" && text.trim_start().starts_with('[') {
        return json_delta::apply(s, p, n, text, cancel);
    }
    futureox_design_kernel::capacity::check_document_bytes(text.len()).map_err(issue)?;
    let document: Document = serde_json::from_str(text).map_err(issue)?;
    document.validate().map_err(issue)?;
    if s.format == "sketch" {
        let links = super::bitmaps::existing_links(s, &projection.document, cancel)?;
        // Check every new ID, including descendants, before the existing-node
        // encoder, any source serialization, index construction or mutation.
        for (id, node) in &document.nodes {
            if !projection.document.nodes.contains_key(id) {
                interop::validate_sketch_new_layer_in_source(node, &projection.document, &document)
                    .map_err(issue)?;
            }
        }
        for (id, old) in &projection.document.nodes {
            if let Some(node) = document.nodes.get(id) {
                preserve_point_order(old, node)?;
                if old != node {
                    interop::export_sketch_layer_edit_with_links(
                        &projection.document,
                        &document,
                        id,
                        Some(&links),
                    )
                    .map_err(issue)?;
                }
            }
        }
    }
    #[derive(Serialize, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct DocumentHeader<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        fd_compatibility: &'a Option<futureox_design_kernel::fd_extensions::FdCompatibility>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        reviews: &'a Vec<futureox_design_kernel::reviews::Review>,
        #[serde(skip_serializing_if = "Option::is_none")]
        design_system: &'a Option<futureox_design_kernel::design_system::DesignSystem>,
        #[serde(skip_serializing_if = "Option::is_none")]
        prototype: &'a Option<futureox_design_kernel::prototype::Prototype>,
        schema_version: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_management: &'a Option<futureox_design_kernel::color::ColorSettings>,
        #[serde(skip_serializing_if = "Option::is_none")]
        raster_profile: &'a Option<futureox_design_kernel::fidelity::RasterProfile>,
        id: &'a str,
        name: &'a str,
        pages: &'a [futureox_design_kernel::scene::Page],
        #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        fonts: &'a std::collections::BTreeMap<String, futureox_design_kernel::font::FontResource>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        animations: &'a Vec<futureox_design_kernel::animation::Clip>,
    }
    impl<'a> From<&'a Document> for DocumentHeader<'a> {
        fn from(d: &'a Document) -> Self {
            Self {
                fd_compatibility: &d.fd_compatibility,
                reviews: &d.reviews,
                design_system: &d.design_system,
                prototype: &d.prototype,
                schema_version: d.schema_version,
                color_management: &d.color_management,
                raster_profile: &d.raster_profile,
                id: &d.id,
                name: &d.name,
                pages: &d.pages,
                fonts: &d.fonts,
                animations: &d.animations,
            }
        }
    }
    let before_header = DocumentHeader::from(&projection.document);
    let after_header = DocumentHeader::from(&document);
    if before_header != after_header {
        let before = serde_json::to_value(&before_header).map_err(issue)?;
        let after = serde_json::to_value(&after_header).map_err(issue)?;
        if !equal(Some(&before), Some(&after)) {
            return Err(issue(
                "Keep document/page settings unchanged in a local working set; edit source properties separately",
            ));
        }
    }
    let mut next = s.state.clone();
    let index = if s.format == "sketch" {
        preserve_dependency_scope(&projection.document, &document)?;
        let new_ids: HashSet<String> = document
            .nodes
            .keys()
            .filter(|id| !projection.document.nodes.contains_key(*id))
            .map(|id| id.to_ascii_uppercase())
            .collect();
        if unloaded_source_conflict(s, &new_ids) {
            return Err(issue(
                "New working node conflicts with an unloaded source node",
            ));
        }
        let empty_links = BTreeMap::new();
        let (before, after) =
            source_layer_views(s, &projection.document, &document, &empty_links, cancel)?;
        let ([before], [after]) = (before.as_slice(), after.as_slice()) else {
            return Err(issue(
                "Keep the selected working root; edit its descendants inside it",
            ));
        };
        let original = read_span(s, p, s.parts[p].index.entries[n].span)?;
        let bytes = raw_object(&original, before, after)?;
        next.changes[p]
            .replace(
                s.parts[p].index.entries[n].span,
                bytes.clone(),
                s.parts[p].base_bytes,
            )
            .map_err(issue)?;
        branch_index(s, p, n, &bytes)?
    } else {
        let source = &s.parts[p].index;
        let map = source.json_nodes(&s.directory)?;
        let fields = source.children(Some(map));
        let mut edits = Vec::new();
        let mut removed = Vec::new();
        let mut inserted = Vec::new();
        for (id, node) in &projection.document.nodes {
            let ordinal = source
                .json_node(map, id)?
                .ok_or_else(|| issue("Working node left source scope"))?;
            if let Some(after) = document.nodes.get(id) {
                if node != after {
                    let before = serde_json::to_value(node).map_err(issue)?;
                    let after = serde_json::to_value(after).map_err(issue)?;
                    if !equal(Some(&before), Some(&after)) {
                        let span = source.entries[ordinal].span;
                        let original = read_window(s, p, span, limit as u64)?;
                        edits.push((span, raw_object(&original, &before, &after)?));
                    }
                }
            } else {
                removed.push(
                    fields
                        .binary_search(&ordinal)
                        .map_err(|_| issue("Working node left source scope"))?,
                );
            }
        }
        for (id, node) in &document.nodes {
            if !projection.document.nodes.contains_key(id) {
                if source.json_node(map, id)?.is_some() {
                    return Err(issue(
                        "New working node conflicts with an unloaded source node",
                    ));
                }
                inserted.push((id, node));
            }
        }
        removed.sort_unstable();
        // Coalesce adjacent removals so comma ownership cannot overlap.
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for field in removed.iter().copied() {
            if ranges.last().is_some_and(|(_, end)| *end + 1 == field) {
                ranges.last_mut().unwrap().1 = field
            } else {
                ranges.push((field, field));
            }
        }
        for (start, end) in ranges {
            let span = if end + 1 < fields.len() {
                Span {
                    start: source.entries[fields[start]].member.start,
                    end: source.entries[fields[end + 1]].member.start,
                }
            } else if start > 0 {
                Span {
                    start: source.entries[fields[start - 1]].span.end,
                    end: source.entries[fields[end]].span.end,
                }
            } else {
                Span {
                    start: source.entries[fields[start]].member.start,
                    end: source.entries[fields[end]].span.end,
                }
            };
            edits.push((span, Vec::new()));
        }
        if !inserted.is_empty() {
            let mut raw = String::new();
            if fields.len() > removed.len() {
                raw.push(',')
            }
            for (i, (id, node)) in inserted.iter().enumerate() {
                if i > 0 {
                    raw.push(',')
                }
                raw.push_str(&serde_json::to_string(id).map_err(issue)?);
                raw.push(':');
                raw.push_str(&serde_json::to_string(node).map_err(issue)?);
            }
            let at = s.parts[p].index.entries[map].span.end - 1;
            edits.push((Span { start: at, end: at }, raw.into_bytes()));
        }
        edits.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
        for (span, bytes) in edits {
            json_stream::splice(
                &mut next.changes[p],
                span,
                bytes,
                s.parts[p].base_bytes,
                cancel,
            )?;
        }
        rebuild_index(s, p, &next.changes[p], cancel)?
    };
    // JSON node-map edits can shift a selected subtree's catalog ordinal too.
    // Rebind before commit, and refuse missing/ambiguous identities atomically.
    let roots = index
        .entries
        .iter()
        .enumerate()
        .filter(|(_, entry)| {
            !root_id.is_empty()
                && if s.format == "sketch" {
                    entry.id.eq_ignore_ascii_case(&root_id)
                } else {
                    // Shared JSON node IDs are case-sensitive, matching json_projection
                    // and Document validation. Distinct node / Node IDs are not ambiguous.
                    entry.id == root_id
                }
        })
        .map(|(n, _)| n)
        .collect::<Vec<_>>();
    if roots.len() != 1 {
        return Err(issue(
            "Source canvas identity is ambiguous; reload the source before saving",
        ));
    }
    let next_key = format!("{p}:{}", roots[0]);
    let encoded_bytes = if s.format == "json" {
        super::scene::serialized_size(&document)?
    } else {
        text.len()
    };
    if encoded_bytes > limit {
        return Err(issue("Expanded canvas exceeds the session allowance"));
    }
    let mut value = commit(
        s,
        next,
        HistoryTransition::PushEdit,
        Some((p, index)),
        cancel,
    )?;
    value["key"] = json!(next_key);
    s.projection = Some(Projection {
        encoded_bytes,
        transfer: None,
        key: next_key,
        revision: s.revision,
        document,
    });
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn empty_session() -> Session {
        Session {
            version: 1,
            owner: Owner {
                document_id: "synthetic".into(),
                session_epoch: 1,
            },
            name: "synthetic-over-limit.sketch".into(),
            format: "sketch".into(),
            source_hash: "00".into(),
            revision: 0,
            saved_revision: 0,
            expanded_bytes: 0,
            max_expanded_bytes: 0,
            parts: Vec::new(),
            state: State::default(),
            undo: Vec::new(),
            redo: Vec::new(),
            directory: PathBuf::new(),
            projection: None,
            scene: None,
            canvas_layout: None,
            canvas_snapshot: None,
            recent_materials: canvas_snapshot::RecentMaterials::default(),
            converted_windows: std::sync::Mutex::new(window_cache::Windows::default()),
            snapshot_account: canvas_snapshot::Account::default(),
        }
    }
    #[test]
    fn over_limit_span_is_rejected_before_the_read_buffer_and_keeps_the_64_mib_window() {
        assert_eq!(CONVERSION_WINDOW_LIMIT, 64 * 1024 * 1024);
        // Check the limit argument, including after rustfmt wraps a call.
        let compact = |source: &str| {
            source
                .split_whitespace()
                .collect::<String>()
                .replace(",)", ")")
        };
        let cache = compact(include_str!("window_cache.rs"));
        let snapshot = compact(include_str!("canvas_snapshot.rs"));
        assert!(cache.contains(
            "sketch_window_in(s,p,n,projection::CONVERSION_WINDOW_LIMIT,context,cancel)"
        ));
        assert!(snapshot.contains(
            "sketch_batch_in(s,batch,projection::CONVERSION_WINDOW_LIMIT,cancel,context)"
        ));
        assert!(!cache.contains("sketch_window_in(s,p,n,64*1024*1024"));
        let session = empty_session();
        let message =
            "Source subtree exceeds the bounded conversion window; select a smaller subtree";
        for (span, limit) in [
            (Span { start: 0, end: 1 }, 0),
            (
                Span {
                    start: 4,
                    end: 4 + CONVERSION_WINDOW_LIMIT + 1,
                },
                CONVERSION_WINDOW_LIMIT,
            ),
        ] {
            let error = read_window(&session, 0, span, limit).unwrap_err();
            assert_eq!(error.code, "LARGE_DOCUMENT_ERROR");
            assert_eq!(error.message, message);
            assert!(span.len() > limit);
        }
    }
    #[test]
    fn single_root_scan_preserves_reference_and_layer_only_policy_scopes() {
        fn refs(value: &Value, symbols: &mut HashSet<String>, images: &mut HashSet<String>) {
            match value {
                Value::Object(map) => {
                    if map.get("_class").and_then(Value::as_str) == Some("symbolInstance") {
                        if let Some(id) = map.get("symbolID").and_then(Value::as_str) {
                            symbols.insert(id.into());
                        }
                    }
                    if let Some(id) = map
                        .get("_ref")
                        .and_then(Value::as_str)
                        .filter(|id| id.starts_with("images/"))
                    {
                        images.insert(id.into());
                    }
                    for value in map.values() {
                        refs(value, symbols, images);
                    }
                }
                Value::Array(values) => {
                    for value in values {
                        refs(value, symbols, images);
                    }
                }
                _ => {}
            }
        }
        for source in [
            json!({"_class":"group","layers":[{"_class":"symbolInstance","symbolID":"a","image":{"_ref":"images/a"}}],"metadata":{"_class":"symbolInstance","symbolID":"b","_ref":"images/b"}}),
            json!({"_class":"group","metadata":{"_class":"symbolMaster","userInfo":{"com.futureox.design-kernel":{}}}}),
            json!({"_class":"group","layers":[{"_class":"symbolMaster"}]}),
            json!({"_class":"group","layers":[{"userInfo":{"com.futureox.design-kernel":null}}]}),
            json!({"_class":"group","layers":[[{"_class":"symbolMaster","userInfo":{"com.futureox.design-kernel":{}}}]]}),
        ] {
            let (mut symbols, mut images) = (HashSet::new(), HashSet::new());
            refs(&source, &mut symbols, &mut images);
            let mut component = !symbols.is_empty();
            let mut private = false;
            let mut pending = vec![&source];
            while let Some(layer) = pending.pop() {
                private |= layer
                    .pointer("/userInfo/com.futureox.design-kernel")
                    .is_some();
                component |= layer.get("_class").and_then(Value::as_str) == Some("symbolMaster");
                if let Some(children) = layer.get("layers").and_then(Value::as_array) {
                    pending.extend(children);
                }
            }
            let actual = RootFacts::scan(&source);
            assert_eq!(actual.symbols, symbols);
            assert_eq!(actual.images, images);
            assert_eq!(actual.policy(), (!private).then_some(component));
        }
    }
    #[test]
    fn reversible_layout_preserves_source_identity_and_unmodeled_plugin_keys() {
        let plain = json!({"_class":"artboard", "userInfo":{"com.futureox.design-kernel":{"originalId":"n"}}});
        let mut stack = plain.clone();
        stack["userInfo"]["com.futureox.design-kernel"]["stackAlignment"] =
            json!({"figmaStack":true});
        for source in [
            json!({"_class":"artboard"}),
            json!({"_class":"artboard","userInfo":{"plugin":{"value":42},"com.futureox.design-kernel":{"unknown":true}}}),
            json!({"_class":"artboard","userInfo":{"com.futureox.design-kernel":{"originalId":"n"}}}),
        ] {
            let saved = raw_object(&serde_json::to_vec(&source).unwrap(), &plain, &stack).unwrap();
            let restored = raw_object(&saved, &stack, &plain).unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&restored).unwrap(), source);
        }
    }

    #[test]
    fn source_point_edits_keep_normalized_units_unknown_fields_and_inactive_handles() {
        let original=br#"{"_class":"shapePath","do_objectID":"n","frame":{"width":20,"height":10},"points":[{"_class":"curvePoint","point":"{0, 0}","hasCurveFrom":false,"hasCurveTo":false,"curveFrom":"{99, 88}","private":-0.0},{"_class":"curvePoint","point":"{1, 0}","hasCurveFrom":false,"hasCurveTo":false,"curveFrom":"{77, 66}","private":123}]}"#;
        let before = json!({"_class":"shapePath","do_objectID":"n","frame":{"width":20,"height":10},"points":[{"_class":"curvePoint","point":"{0, 0}","hasCurveFrom":false,"hasCurveTo":false,"curveFrom":"{0, 0}"},{"_class":"curvePoint","point":"{20, 0}","hasCurveFrom":false,"hasCurveTo":false,"curveFrom":"{20, 0}"}]});
        let mut before = before;
        before["points"][0]["point"] = json!({"_class":"point","x":0,"y":0});
        before["points"][1]["point"] = json!({"_class":"point","x":20,"y":0});
        let mut after = before.clone();
        after["points"][1]["point"] = json!({"_class":"point","x":15,"y":0});
        let merged = raw_object(original, &before, &after).unwrap();
        let value: Value = serde_json::from_slice(&merged).unwrap();
        assert_eq!(value["points"][1]["point"], "{0.75, 0}");
        assert_eq!(value["points"][1]["private"], 123);
        assert_eq!(value["points"][1]["curveFrom"], "{77, 66}");
        assert!(std::str::from_utf8(&merged).unwrap().contains("-0.0"));
        let files = BTreeMap::from([
            ("meta.json".into(), br#"{"version":136}"#.to_vec()),
            (
                "document.json".into(),
                br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
            ),
            (
                "pages/p.json".into(),
                serde_json::to_vec(&json!({"_class":"page","layers":[value]})).unwrap(),
            ),
        ]);
        let report = interop::import_sketch_source_window(&files).unwrap();
        assert_eq!(
            report.document.nodes["n"]
                .network
                .as_ref()
                .unwrap()
                .vertices[1]
                .x,
            15.
        );
        let mut new_path = after.clone();
        new_path["userInfo"] = json!({"com.futureox.design-kernel":{"originalId":"n"}});
        let added = source_new_layer(&new_path).unwrap();
        let mut files = files;
        files.insert(
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":[added]})).unwrap(),
        );
        assert_eq!(
            interop::import_sketch_source_window(&files)
                .unwrap()
                .document
                .nodes["n"]
                .network
                .as_ref()
                .unwrap()
                .vertices[1]
                .x,
            15.
        );
        after["points"].as_array_mut().unwrap().pop();
        assert!(raw_object(original, &before, &after).is_err());
    }
    #[test]
    fn already_normalized_curve_strings_are_not_divided_again() {
        let original = br#"{"_class":"shapePath","do_objectID":"n","frame":{"width":20,"height":10},"points":[{"_class":"curvePoint","point":"{0, 0}","hasCurveFrom":false,"hasCurveTo":false},{"_class":"curvePoint","point":"{1, 0}","hasCurveFrom":false,"hasCurveTo":false}]}"#;
        let before = json!({
            "_class":"shapePath","do_objectID":"n","frame":{"width":20,"height":10},
            "points":[
                {"_class":"curvePoint","point":"{0, 0}","hasCurveFrom":false,"hasCurveTo":false},
                {"_class":"curvePoint","point":"{1, 0}","hasCurveFrom":false,"hasCurveTo":false}
            ],
            "userInfo":{"com.futureox.design-kernel":{"originalId":"n","geometryUnits":"normalized"}}
        });
        let mut after = before.clone();
        after["points"][1]["point"] = json!("{0.75, 0}");
        let merged = raw_object_units(original, &before, &after, Some(true)).unwrap();
        let value: Value = serde_json::from_slice(&merged).unwrap();
        assert_eq!(value["points"][1]["point"], "{0.75, 0}");
        let added = source_new_layer(&after).unwrap();
        assert_eq!(added["points"][1]["point"], "{0.75, 0}");
        assert_eq!(
            added.pointer("/userInfo/com.futureox.design-kernel/geometryUnits"),
            Some(&json!("normalized"))
        );
    }
    #[test]
    fn js_numeric_normalization_keeps_original_metadata_and_raw_float_bits() {
        let before = json!({"frame":{"x":-0.0,"width":1.0},"style":{"value":[0.0,1.0]}});
        let after = json!({"frame":{"x":0,"width":1},"style":{"value":[0,1]}});
        assert!(equal(Some(&before), Some(&after)));
        assert!(!equal(
            Some(&before),
            Some(&json!({"frame":{"x":0,"width":2},"style":{"value":[0,1]}}))
        ));
        let raw = br#"{"frame":{"x":-0.0,"width":1.0},"style":{"value":[0.0,1.0]}}"#;
        let preserved = String::from_utf8(raw_object(raw, &before, &after).unwrap()).unwrap();
        assert!(preserved.contains("-0.0") && preserved.contains("1.0"));
    }
    #[test]
    fn dependency_edits_cannot_be_acknowledged_without_source_writeback() {
        let id = "10000000-0000-4000-8000-000000000001";
        let node = futureox_design_kernel::facet::sample_node(id, "rectangle");
        let mut before:Document=serde_json::from_value(json!({"schemaVersion":1,"id":"10000000-0000-4000-8000-000000000002","name":"Source","pages":[{"id":"10000000-0000-4000-8000-000000000003","name":"Page","background":"#ffffff","children":[id]}],"nodes":{(id):node}})).unwrap();
        let mut dependency = before
            .nodes
            .values()
            .find(|node| node.children.is_empty())
            .unwrap()
            .clone();
        dependency.id = "10000000-0000-4000-8000-000000000099".into();
        let id = dependency.id.clone();
        before.nodes.insert(id.clone(), dependency);
        before.pages.push(futureox_design_kernel::scene::Page {
            guides: Vec::new(),
            id: "10000000-0000-4000-8000-000000000098".into(),
            name: "Dependencies".into(),
            children: vec![id.clone()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        before.validate().unwrap();
        let mut after = before.clone();
        assert!(preserve_dependency_scope(&before, &after).is_ok());
        after.nodes.get_mut(&id).unwrap().width = 20.;
        assert!(preserve_dependency_scope(&before, &after).is_err());
    }
    #[test]
    fn nested_changes_preserve_unknown_and_disabled_paints() {
        let original=br#"{"style":{"opaque":-0.0,"fills":[{"isEnabled":false,"secret":1844674407370955161600}]},"frame":{"width":10,"other":1e-200}}"#;
        let before = json!({"style":{"fills":[]},"frame":{"width":10}});
        let after = json!({"style":{"fills":[{"isEnabled":true,"color":{"red":0.5}}]},"frame":{"width":20}});
        let result = raw_object(original, &before, &after).unwrap();
        let text = String::from_utf8(result).unwrap();
        assert!(
            text.contains("-0.0")
                && text.contains("1844674407370955161600")
                && text.contains("1e-200")
        );
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["style"]["fills"].as_array().unwrap().len(), 2);
        assert_eq!(value["style"]["fills"][0]["isEnabled"], false);
        assert_eq!(value["frame"]["width"], 20);
    }
    #[test]
    fn root_facts_ignores_empty_symbol_id_slots() {
        let root = json!({
            "_class": "artboard",
            "do_objectID": "AB-1",
            "layers": [
                {"_class": "symbolInstance", "do_objectID": "I-EMPTY", "symbolID": "", "isVisible": false},
                {"_class": "symbolInstance", "do_objectID": "I-REAL", "symbolID": "SYM-1", "isVisible": true,
                 "overrideValues": [
                     {"_class": "overrideValue", "overrideName": "N1_symbolID", "value": ""},
                     {"_class": "overrideValue", "overrideName": "N2_symbolID", "value": "SYM-2"}
                 ]}
            ]
        });
        let facts = RootFacts::scan(&root);
        assert!(!facts.symbols.contains(""));
        assert!(facts.symbols.contains("SYM-1"));
        assert!(facts.symbols.contains("SYM-2"));
        assert_eq!(facts.symbols.len(), 2);
    }
}
