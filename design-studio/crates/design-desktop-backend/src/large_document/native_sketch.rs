//! Retain the native archive on disk and address names by their original JSON
//! spans. No serialized page, bitmap, or undo entry crosses the IPC boundary.
use super::*;
use crate::sketch_session::LayerSummary;
use futureox_design_kernel::sketch::{CommandEnvelope, Owner as NativeOwner, SketchCommand};

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Change {
    row: usize,
    old: Option<String>,
    new: String,
}

struct LayerLocation {
    part: usize,
    ordinal: usize,
    depth: usize,
    name: Option<Span>,
}

pub(crate) struct Indexed {
    source: Session,
    _scratch: Scratch,
    owner: NativeOwner,
    // Ordinals refer to immutable spool records. Edits never move the index.
    page_count: usize,
    layers: Vec<LayerLocation>,
    names: BTreeMap<usize, String>,
    undo: VecDeque<Change>,
    redo: Vec<Change>,
}

#[derive(Deserialize)]
struct PageRef {
    #[serde(rename = "_ref")]
    reference: String,
}
#[derive(Deserialize)]
struct Manifest {
    #[serde(rename = "_class")]
    class: String,
    pages: Vec<PageRef>,
}

impl Indexed {
    pub(crate) fn open(
        root: &Path,
        path: PathBuf,
        owner: NativeOwner,
        cancel: &AtomicBool,
    ) -> Result<Self> {
        // Use a fresh host-generated identity for all filesystem operations,
        // independent of the caller's correlation ID and any other document.
        let id = crate::unique_id();
        let folder = root.join(format!("native-sketch-{id}"));
        fs::create_dir(&folder).map_err(save_io)?;
        let scratch = Scratch(folder.clone());
        let spool = Sessions::new(folder);
        spool.open(
            Open {
                path,
                document_id: id,
                session_epoch: 1,
                opening_preview: false,
            },
            cancel,
        )?;
        let source = spool
            .current
            .into_inner()
            .map_err(|_| issue("Index unavailable"))?
            .ok_or_else(|| issue("No indexed source"))?;
        let parts: BTreeMap<_, _> = source
            .parts
            .iter()
            .enumerate()
            .map(|(i, p)| (p.name.as_str(), i))
            .collect();
        let doc = parts
            .get("document.json")
            .ok_or_else(|| issue("Missing Sketch document"))?;
        let file = File::open(source.directory.join(&source.parts[*doc].file)).map_err(issue)?;
        let manifest: Manifest = serde_json::from_reader(BufReader::new(CheckedReader {
            inner: file,
            cancel,
            progress: None,
        }))
        .map_err(issue)?;
        if manifest.class != "document" || manifest.pages.is_empty() {
            return Err(issue("Invalid Sketch document"));
        }
        let page_count = manifest.pages.len();
        let mut layers = Vec::new();
        let mut ids = HashSet::new();

        for entry in manifest.pages {
            let mut name = entry.reference;
            if !name.starts_with("pages/") || !safe_member(&name) {
                return Err(issue("Invalid Sketch page reference"));
            }
            if !name.ends_with(".json") {
                name.push_str(".json");
            }
            let part = *parts
                .get(name.as_str())
                .ok_or_else(|| issue("Missing Sketch page"))?;
            let rows = &source.parts[part].index.entries;
            if rows.first().is_none_or(|r| r.kind != "page") {
                return Err(issue("Invalid Sketch page root"));
            }
            // A source index also lists metadata objects such as frame and
            // style. A native layer is reachable only via its parent's layers
            // field. Never expose a sibling metadata object as a rename target.
            let index = &source.parts[part].index;
            let mut records = index.records(&source.directory)?;
            let mut pending = vec![(0usize, 0usize)];
            while let Some((n, depth)) = pending.pop() {
                check_cancel(cancel).map_err(issue)?;
                let row = &rows[n];
                if row.id.is_empty()
                    || row.id.contains('/')
                    || row.id.starts_with("json:")
                    || row.id.chars().any(char::is_control)
                    || row.kind.is_empty()
                {
                    return Err(issue("Invalid native Sketch layer identity"));
                }
                if !ids.insert(row.id.as_str()) {
                    return Err(issue("Duplicate native Sketch layer identity"));
                }
                let record = records.entry(n)?;
                if !record.fields.iter().any(|field| field.key == "do_objectID")
                    || !record.fields.iter().any(|field| field.key == "_class")
                {
                    return Err(issue("Missing native Sketch identity or class"));
                }
                let name = record
                    .fields
                    .iter()
                    .find(|field| field.key == "name")
                    .map(|field| field.value);
                layers.try_reserve(1).map_err(issue)?;
                layers.push(LayerLocation {
                    part,
                    ordinal: n,
                    depth,
                    name,
                });
                if index.has_children(n) {
                    if let Some(field) = record.fields.iter().find(|f| f.key == "layers") {
                        for &child in index.children(Some(n)).iter().rev() {
                            let span = rows[child].span;
                            if field.value.start <= span.start && span.end <= field.value.end {
                                pending.push((child, depth + 1));
                            }
                        }
                    }
                }
            }
        }
        drop(ids);
        Ok(Self {
            source,
            _scratch: scratch,
            owner,
            page_count,
            layers,
            names: BTreeMap::new(),
            undo: VecDeque::new(),
            redo: Vec::new(),
        })
    }
    pub(crate) fn owner(&self) -> &NativeOwner {
        &self.owner
    }
    pub(crate) fn revision(&self) -> u64 {
        self.source.revision
    }
    pub(crate) fn count(&self) -> usize {
        self.layers.len()
    }
    pub(crate) fn page_count(&self) -> usize {
        self.page_count
    }
    pub(crate) fn history(&self) -> (usize, usize) {
        (self.undo.len(), self.redo.len())
    }
    pub(crate) fn layers(&self, offset: usize, limit: usize) -> Vec<LayerSummary> {
        (offset..self.layers.len())
            .take(limit)
            .map(|i| {
                let item = &self.layers[i];
                let rows = &self.source.parts[item.part].index.entries;
                let row = &rows[item.ordinal];
                LayerSummary {
                    id: row.id.clone(),
                    name: self
                        .names
                        .get(&i)
                        .map(String::as_str)
                        .unwrap_or_else(|| {
                            if item.name.is_some() {
                                row.name.as_str()
                            } else {
                                ""
                            }
                        })
                        .chars()
                        .take(120)
                        .collect(),
                    depth: item.depth,
                    page_id: rows[0].id.clone(),
                }
            })
            .collect()
    }
    pub(crate) fn apply(&mut self, env: CommandEnvelope) -> std::result::Result<(), String> {
        if self.owner != env.owner || self.revision() != env.expected_revision {
            return Err("Stale or foreign Sketch session".into());
        }
        if env.request_id.is_empty()
            || env.request_id.len() > 128
            || env.request_id.chars().any(char::is_control)
        {
            return Err("Invalid request identity".into());
        }
        let next = self.revision().checked_add(1).ok_or("Revision overflow")?;
        match env.command {
            SketchCommand::RenameLayer { layer_id, name } => {
                if name.encode_utf16().count() > 200 || name.chars().any(char::is_control) {
                    return Err("Invalid layer name".into());
                }
                let row = self
                    .layers
                    .iter()
                    .position(|item| {
                        self.source.parts[item.part].index.entries[item.ordinal].id == layer_id
                    })
                    .ok_or("Unknown Sketch layer")?;
                let old = self.names.insert(row, name.clone());
                self.redo.clear();
                if self.undo.len() == 32 {
                    self.undo.pop_front();
                }
                self.undo.push_back(Change {
                    row,
                    old,
                    new: name,
                });
            }
            SketchCommand::Undo => {
                let change = self.undo.pop_back().ok_or("Nothing to undo")?;
                if let Some(old) = &change.old {
                    self.names.insert(change.row, old.clone());
                } else {
                    self.names.remove(&change.row);
                }
                self.redo.push(change);
            }
            SketchCommand::Redo => {
                let change = self.redo.pop().ok_or("Nothing to redo")?;
                self.names.insert(change.row, change.new.clone());
                self.undo.push_back(change);
            }
            _ => {
                return Err(
                    "Use the on-demand canvas for geometry and text edits in a file-backed session"
                        .into(),
                );
            }
        }
        self.source.revision = next;
        Ok(())
    }
    pub(crate) fn save(
        &self,
        path: &Path,
        cancel: &AtomicBool,
    ) -> Result<crate::sketch_save::SaveOutcome> {
        let path = crate::sketch_save::new_destination(path).map_err(issue)?;
        let s = &self.source;
        let mut state = s.state.clone();
        let mut edits = Vec::new();
        for (&i, name) in &self.names {
            check_cancel(cancel).map_err(issue)?;
            let item = &self.layers[i];
            let p = item.part;
            let mut bytes = serde_json::to_vec(name).map_err(issue)?;
            let span = if let Some(span) = item.name {
                span
            } else {
                let entry = &s.parts[p].index.entries[item.ordinal];
                // A validated layer is a non-empty object. Insert the missing
                // member just after its opening brace, retaining every field.
                let at = entry.span.start + 1;
                let mut member = br#""name":"#.to_vec();
                member.append(&mut bytes);
                member.push(b',');
                bytes = member;
                Span { start: at, end: at }
            };
            edits.push((p, span, bytes));
        }
        edits.sort_unstable_by_key(|(p, span, _)| (*p, std::cmp::Reverse(span.start)));
        for (p, span, bytes) in edits {
            state.changes[p]
                .splice(span, bytes, s.parts[p].base_bytes)
                .map_err(issue)?;
        }
        let snapshot = ExportSnapshot {
            owner: s.owner.clone(),
            revision: s.revision,
            format: s.format.clone(),
            source_hash: s.source_hash.clone(),
            directory: s.directory.clone(),
            parts: s
                .parts
                .iter()
                .map(|p| ExportPart {
                    name: p.name.clone(),
                    file: p.file.clone(),
                    hash: p.hash.clone(),
                    base_bytes: p.base_bytes,
                    additions: Vec::new(),
                })
                .collect(),
            state,
            status: Value::Null,
        };
        let request: Request = serde_json::from_value(
            json!({"owner":s.owner,"expectedRevision":s.revision,"path":path}),
        )
        .map_err(issue)?;
        let warning = write_export(&snapshot, request, cancel, &Progress::default(), None)?;
        Ok(crate::sketch_save::SaveOutcome {
            directory_synced: warning.is_none(),
            warning: warning.map(str::to_owned),
        })
    }
}
