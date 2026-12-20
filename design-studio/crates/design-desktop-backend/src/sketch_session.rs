//! Process-scoped native sessions; source paths never confer a durable write grant.
use crate::sketch_file::{InspectRequest, Native, load_session};
use futureox_design_kernel::sketch::{CommandEnvelope, Layer, Owner, Session, SketchCommand};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

enum SlotState {
    Empty,
    Opening,
    Open(OpenSession),
}

pub(crate) struct Sessions(
    RwLock<SlotState>,
    RwLock<Option<Status>>,
    pub(crate) PathBuf,
);
impl Sessions {
    pub fn new(root: PathBuf) -> Self {
        Self(RwLock::new(SlotState::Empty), RwLock::new(None), root)
    }
}
struct OpenSession {
    session: Native,
    offset: usize,
    _source_path: PathBuf,
    saved_revision: u64,
    saved_as: bool,
    save_uncertain: bool,
    cached_status: Status,
}
impl OpenSession {
    fn new(session: Native, source_path: PathBuf) -> Self {
        let cached_status = compute_status(&session, 0, 0, false, false);
        Self {
            session,
            offset: 0,
            _source_path: source_path,
            saved_revision: 0,
            saved_as: false,
            save_uncertain: false,
            cached_status,
        }
    }
    fn refresh_status(&mut self) -> Status {
        let next = compute_status(
            &self.session,
            self.offset,
            self.saved_revision,
            self.saved_as,
            self.save_uncertain,
        );
        self.cached_status = next.clone();
        next
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    pub owner: Owner,
    pub active: bool,
    pub revision: u64,
    pub dirty: bool,
    pub saved_revision: u64,
    pub save_uncertain: bool,
    pub undo_count: usize,
    pub redo_count: usize,
    pub layers: Vec<LayerSummary>,
    pub layers_truncated: bool,
    pub layer_offset: usize,
    pub layer_count: usize,
    pub source_backed: bool,
    pub persistence: &'static str,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Rename {
    pub owner: Owner,
    pub expected_revision: u64,
    pub request_id: String,
    pub layer_id: String,
    pub name: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResizeLegacyContainer {
    pub owner: Owner,
    pub expected_revision: u64,
    pub request_id: String,
    pub layer_id: String,
    pub width: f64,
    pub height: f64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SetTextOverride {
    pub owner: Owner,
    pub expected_revision: u64,
    pub request_id: String,
    pub instance_id: String,
    /// Native layer identities joined by '/', never a filesystem path.
    pub target_path: String,
    pub text: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Close {
    pub owner: Owner,
    pub expected_revision: u64,
    pub discard: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LayerSummary {
    pub id: String,
    pub name: String,
    pub page_id: String,
    pub depth: usize,
}
fn compute_status(
    s: &Native,
    offset: usize,
    saved_revision: u64,
    saved_as: bool,
    save_uncertain: bool,
) -> Status {
    const BATCH: usize = 512;
    let (layers, count, undo_count, redo_count) = match s {
        Native::Tree(session) => {
            fn visit(
                layer: &Layer,
                page: &str,
                depth: usize,
                offset: usize,
                count: &mut usize,
                layers: &mut Vec<LayerSummary>,
            ) {
                if *count >= offset && layers.len() < BATCH {
                    layers.push(LayerSummary {
                        id: layer.id().into(),
                        name: layer
                            .fields()
                            .get("name")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .chars()
                            .take(120)
                            .collect(),
                        page_id: page.into(),
                        depth,
                    });
                }
                *count += 1;
                for child in layer.children() {
                    visit(child, page, depth + 1, offset, count, layers);
                }
            }
            let mut layers = Vec::new();
            let mut count = 0;
            for page in session.document().pages() {
                visit(
                    page.root(),
                    page.root().id(),
                    0,
                    offset,
                    &mut count,
                    &mut layers,
                );
            }
            let history = session.history_status();
            (layers, count, history.undo_count, history.redo_count)
        }
        Native::Source(source) => {
            let (undo, redo) = source.history();
            (source.layers(offset, BATCH), source.count(), undo, redo)
        }
    };
    Status {
        owner: s.owner().clone(),
        active: true,
        revision: s.revision(),
        saved_revision,
        dirty: s.revision() != saved_revision || save_uncertain,
        save_uncertain,
        undo_count,
        redo_count,
        layers,
        layers_truncated: count > BATCH,
        layer_offset: offset,
        layer_count: count,
        source_backed: matches!(s, Native::Source(_)),
        persistence: if saved_as && !save_uncertain && s.revision() == saved_revision {
            "native-file-saved"
        } else {
            "memory-only-unsaved"
        },
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct History {
    pub owner: Owner,
    pub expected_revision: u64,
    pub request_id: String,
}
fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        Err("Sketch operation cancelled before commit".into())
    } else {
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    pub owner: Owner,
    #[serde(default, rename = "layerOffset")]
    pub layer_offset: Option<usize>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SaveAs {
    pub owner: Owner,
    pub expected_revision: u64,
    pub path: PathBuf,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Saved {
    #[serde(flatten)]
    pub status: Status,
    pub save_warning: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LeafFrameQuery {
    pub owner: Owner,
    pub expected_revision: u64,
    pub layer_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SetLeafFrame {
    pub owner: Owner,
    pub expected_revision: u64,
    pub request_id: String,
    pub layer_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Serialize)]
pub(crate) struct FrameValues {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LeafFrameStatus {
    pub owner: Owner,
    pub revision: u64,
    pub layer_id: String,
    pub frame: Option<FrameValues>,
    pub reason: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TextTargetsQuery {
    pub owner: Owner,
    pub expected_revision: u64,
    pub instance_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TextValueQuery {
    pub owner: Owner,
    pub expected_revision: u64,
    pub instance_id: String,
    pub target_path: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextTargetsStatus {
    pub owner: Owner,
    pub revision: u64,
    pub instance_id: String,
    pub targets: Vec<futureox_design_kernel::sketch::TextOverrideTarget>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextValueStatus {
    pub owner: Owner,
    pub revision: u64,
    pub instance_id: String,
    pub target_path: String,
    #[serde(flatten)]
    pub value: futureox_design_kernel::sketch::TextOverrideValue,
}
impl Sessions {
    pub fn text_targets(&self, request: TextTargetsQuery) -> Result<TextTargetsStatus, String> {
        self.with_snapshot(&request.owner, request.expected_revision, |session| {
            if request.instance_id.is_empty()
                || request.instance_id.len() > 128
                || request.instance_id.chars().any(char::is_control)
            {
                return Err("Invalid native instance identity".into());
            }
            let targets = session
                .document()
                .text_override_targets(&request.instance_id)
                .map_err(|e| e.to_string())?;
            Ok(TextTargetsStatus {
                owner: session.owner().clone(),
                revision: session.revision(),
                instance_id: request.instance_id.clone(),
                targets,
            })
        })
    }
    pub fn text_value(&self, request: TextValueQuery) -> Result<TextValueStatus, String> {
        self.with_snapshot(&request.owner, request.expected_revision, |session| {
            if request.instance_id.is_empty()
                || request.instance_id.len() > 128
                || request.instance_id.chars().any(char::is_control)
            {
                return Err("Invalid native instance identity".into());
            }
            if request.target_path.len() > 64 * 129 - 1 {
                return Err("Native target path exceeds IPC limit".into());
            }
            let value = session
                .document()
                .text_override_value(&request.instance_id, &request.target_path)
                .map_err(|e| e.to_string())?;
            Ok(TextValueStatus {
                owner: session.owner().clone(),
                revision: session.revision(),
                instance_id: request.instance_id.clone(),
                target_path: request.target_path.clone(),
                value,
            })
        })
    }

    pub fn with_snapshot<T>(
        &self,
        owner: &Owner,
        revision: u64,
        project: impl FnOnce(&Session) -> Result<T, String>,
    ) -> Result<T, String> {
        let slot = self.0.read().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &*slot else {
            return Err("No active Sketch session".into());
        };
        open.session
            .assert_current(owner, revision)
            .map_err(|e| e.to_string())?;
        match &open.session {
            Native::Tree(s) => project(s),
            Native::Source(_) => {
                Err("Use the on-demand canvas for this file-backed Sketch operation".into())
            }
        }
    }
    pub fn leaf_frame(&self, request: LeafFrameQuery) -> Result<LeafFrameStatus, String> {
        self.with_snapshot(&request.owner, request.expected_revision, |session| {
            let (frame, reason) = match session.document().editable_leaf_frame(&request.layer_id) {
                Ok(f) => (
                    Some(FrameValues {
                        x: f.x,
                        y: f.y,
                        width: f.width,
                        height: f.height,
                    }),
                    None,
                ),
                Err(error) => (None, Some(error.to_string().chars().take(1000).collect())),
            };
            Ok(LeafFrameStatus {
                owner: session.owner().clone(),
                revision: session.revision(),
                layer_id: request.layer_id.clone(),
                frame,
                reason,
            })
        })
    }
    pub fn set_leaf_frame(
        &self,
        request: SetLeafFrame,
        cancel: &AtomicBool,
    ) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        if request.expected_revision >= 9_007_199_254_740_991 || request.layer_id.len() > 128 {
            return Err("Frame request exceeds IPC limits".into());
        }
        cancelled(cancel)?;
        open.session
            .apply(CommandEnvelope {
                owner: request.owner,
                expected_revision: request.expected_revision,
                request_id: request.request_id,
                command: SketchCommand::SetLeafFrame {
                    layer_id: request.layer_id,
                    x: request.x,
                    y: request.y,
                    width: request.width,
                    height: request.height,
                },
            })
            .map_err(|e| e.to_string())?;
        Ok(open.refresh_status())
    }
    pub fn status(&self, request: Identity) -> Result<Status, String> {
        let needs_offset_update = {
            let slot = self.0.read().map_err(|_| "Sketch session unavailable")?;
            if let SlotState::Open(open) = &*slot
                && open.session.owner() == &request.owner
            {
                match request.layer_offset {
                    None => return Ok(open.cached_status.clone()),
                    Some(offset) if offset >= open.cached_status.layer_count => {
                        return Err("Invalid layer offset".into());
                    }
                    Some(offset) if offset == open.offset => {
                        return Ok(open.cached_status.clone());
                    }
                    Some(offset) => Some(offset),
                }
            } else {
                None
            }
        };
        if let Some(offset) = needs_offset_update {
            let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
            if let SlotState::Open(open) = &mut *slot
                && open.session.owner() == &request.owner
            {
                if offset >= open.cached_status.layer_count {
                    return Err("Invalid layer offset".into());
                }
                open.offset = offset;
                return Ok(open.refresh_status());
            }
        }
        let closed = self.1.read().map_err(|_| "Sketch session unavailable")?;
        if let Some(closed) = closed.as_ref().filter(|s| s.owner == request.owner) {
            return Ok(closed.clone());
        }
        Err("Unknown Sketch session owner; outcome cannot be inferred".into())
    }

    pub fn open(&self, request: InspectRequest, cancel: &AtomicBool) -> crate::Result<Status> {
        const FAILURE: &str = "SKETCH_SESSION_FAILED";
        struct OpeningGuard<'a> {
            slot: &'a RwLock<SlotState>,
            armed: bool,
        }
        impl Drop for OpeningGuard<'_> {
            fn drop(&mut self) {
                if self.armed
                    && let Ok(mut slot) = self.slot.write()
                    && matches!(*slot, SlotState::Opening)
                {
                    *slot = SlotState::Empty;
                }
            }
        }
        {
            let mut slot = self
                .0
                .write()
                .map_err(|_| crate::BackendError::new(FAILURE, "Sketch session unavailable"))?;
            if !matches!(*slot, SlotState::Empty) {
                return Err(crate::BackendError::new(
                    FAILURE,
                    "Close the existing Sketch session explicitly before opening another",
                ));
            }
            *slot = SlotState::Opening;
        }
        let mut guard = OpeningGuard {
            slot: &self.0,
            armed: true,
        };
        let path = request.path.clone();
        // Run blocking archive I/O and parsing outside the session lock so
        // status queries and cancellation checks never stall behind open().
        let session = load_session(&self.2, request, cancel, FAILURE)?;
        cancelled(cancel).map_err(|message| crate::BackendError::new(FAILURE, message))?;
        let open = OpenSession::new(session, path);
        let result = open.cached_status.clone();
        let mut slot = self
            .0
            .write()
            .map_err(|_| crate::BackendError::new(FAILURE, "Sketch session unavailable"))?;
        cancelled(cancel).map_err(|message| crate::BackendError::new(FAILURE, message))?;
        *slot = SlotState::Open(open);
        guard.armed = false;
        Ok(result)
    }
    pub fn rename(&self, request: Rename, cancel: &AtomicBool) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        let s = &mut open.session;
        if request.expected_revision >= 9_007_199_254_740_991 {
            return Err("Revision exceeds IPC integer range".into());
        }
        if request.name.len() > 4096 || request.layer_id.len() > 128 {
            return Err("Rename exceeds IPC limits".into());
        }
        cancelled(cancel)?;
        s.apply(CommandEnvelope {
            owner: request.owner,
            expected_revision: request.expected_revision,
            request_id: request.request_id,
            command: SketchCommand::RenameLayer {
                layer_id: request.layer_id,
                name: request.name,
            },
        })
        .map_err(|e| e.to_string())?;
        // Commit is the cancellation boundary. Never report cancellation after mutation.
        Ok(open.refresh_status())
    }
    pub fn resize_legacy_container(
        &self,
        request: ResizeLegacyContainer,
        cancel: &AtomicBool,
    ) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        if request.expected_revision >= 9_007_199_254_740_991
            || request.layer_id.is_empty()
            || request.layer_id.len() > 128
            || request.layer_id.chars().any(char::is_control)
            || [request.width, request.height]
                .iter()
                .any(|v| !v.is_finite() || *v < 0.5 || *v > 1e9)
        {
            return Err("Invalid native legacy container resize".into());
        }
        cancelled(cancel)?;
        open.session
            .apply(CommandEnvelope {
                owner: request.owner,
                expected_revision: request.expected_revision,
                request_id: request.request_id,
                command: SketchCommand::ResizeLegacyContainer {
                    layer_id: request.layer_id,
                    width: request.width,
                    height: request.height,
                },
            })
            .map_err(|e| e.to_string())?;
        // No cancellation error after the native atomic commit/history boundary.
        Ok(open.refresh_status())
    }
    pub fn set_text_override(
        &self,
        request: SetTextOverride,
        cancel: &AtomicBool,
    ) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        let valid_id = |id: &str| {
            !id.is_empty()
                && id.len() <= 128
                && !id.contains('/')
                && !id.chars().any(char::is_control)
        };
        if request.expected_revision >= 9_007_199_254_740_991
            || !valid_id(&request.instance_id)
            || request.target_path.len() > 64 * 129 - 1
            || request.target_path.split('/').count() > 64
            || !request.target_path.split('/').all(valid_id)
            || request.text.encode_utf16().count() > 100_000
        {
            return Err("Text override exceeds native IPC limits".into());
        }
        cancelled(cancel)?;
        // Native resolution and the commit/history boundary stay in Sketch's Session.
        open.session
            .apply(CommandEnvelope {
                owner: request.owner,
                expected_revision: request.expected_revision,
                request_id: request.request_id,
                command: SketchCommand::SetTextOverride {
                    instance_id: request.instance_id,
                    target_path: request.target_path,
                    text: request.text,
                },
            })
            .map_err(|e| e.to_string())?;
        Ok(open.refresh_status())
    }
    pub fn history(
        &self,
        request: History,
        redo: bool,
        cancel: &AtomicBool,
    ) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        if request.expected_revision >= 9_007_199_254_740_991 {
            return Err("Revision exceeds IPC integer range".into());
        }
        cancelled(cancel)?;
        open.session
            .apply(CommandEnvelope {
                owner: request.owner,
                expected_revision: request.expected_revision,
                request_id: request.request_id,
                command: if redo {
                    SketchCommand::Redo
                } else {
                    SketchCommand::Undo
                },
            })
            .map_err(|e| e.to_string())?;
        Ok(open.refresh_status())
    }
    pub fn save_as(&self, request: SaveAs, cancel: &AtomicBool) -> Result<Saved, String> {
        // Hold only a shared read lock across archive serialization and disk
        // fsync so concurrent status/preview/leafFrame readers stay unblocked
        // while mutations and close remain fenced until save publication.
        let (outcome, fallback_status) = {
            let slot = self.0.read().map_err(|_| "Sketch session unavailable")?;
            let SlotState::Open(open) = &*slot else {
                return Err("No active Sketch session".into());
            };
            open.session
                .assert_current(&request.owner, request.expected_revision)
                .map_err(|e| e.to_string())?;
            cancelled(cancel)?;
            let outcome = match &open.session {
                Native::Tree(s) => {
                    let bytes = s.document().to_sketch().map_err(|e| e.to_string())?;
                    crate::sketch_save::save_new(&request.path, &bytes, cancel)?
                }
                Native::Source(s) => s.save(&request.path, cancel).map_err(|e| e.to_string())?,
            };
            let mut fallback = open.cached_status.clone();
            fallback.save_uncertain = !outcome.directory_synced;
            if outcome.directory_synced {
                fallback.saved_revision = request.expected_revision;
                fallback.dirty = fallback.revision != fallback.saved_revision;
                fallback.persistence = if fallback.dirty {
                    "memory-only-unsaved"
                } else {
                    "native-file-saved"
                };
            } else {
                fallback.dirty = true;
                fallback.persistence = "memory-only-unsaved";
            }
            (outcome, fallback)
        };
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let status = if let SlotState::Open(open) = &mut *slot
            && open.session.owner() == &request.owner
        {
            open.save_uncertain = !outcome.directory_synced;
            if outcome.directory_synced {
                open.saved_revision = request.expected_revision;
                open.saved_as = true;
                open._source_path = request.path;
            }
            open.refresh_status()
        } else {
            fallback_status
        };
        Ok(Saved {
            status,
            save_warning: outcome.warning,
        })
    }
    pub fn close(&self, request: Close, cancel: &AtomicBool) -> Result<Status, String> {
        let mut slot = self.0.write().map_err(|_| "Sketch session unavailable")?;
        let SlotState::Open(open) = &mut *slot else {
            return Err("No active Sketch session".into());
        };
        let s = &mut open.session;
        s.assert_current(&request.owner, request.expected_revision)
            .map_err(|e| e.to_string())?;
        if (s.revision() != open.saved_revision || open.save_uncertain) && !request.discard {
            return Err("Unsaved Sketch changes require explicit discard confirmation".into());
        }
        cancelled(cancel)?;
        open.session.close();
        let mut result = open.refresh_status();
        result.active = false;
        *self.1.write().map_err(|_| "Sketch session unavailable")? = Some(result.clone());
        *slot = SlotState::Empty;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write as _;
    use std::sync::Arc;

    fn write_sketch(path: &std::path::Path, layer_count: usize) {
        let mut layers = Vec::with_capacity(layer_count);
        for i in 0..layer_count {
            layers.push(json!({
                "_class": "rectangle",
                "do_objectID": format!("rect-{i:03}"),
                "name": format!("Rect {i}"),
                "frame": {"_class": "rect", "x": i as f64 * 10.0, "y": 0.0, "width": 8.0, "height": 8.0}
            }));
        }
        let page = serde_json::to_vec(&json!({
            "_class": "page",
            "do_objectID": "page-1",
            "name": "Page 1",
            "layers": layers
        }))
        .unwrap();
        let mut z = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        z.start_file("meta.json", opts).unwrap();
        z.write_all(b"{}").unwrap();
        z.start_file("document.json", opts).unwrap();
        z.write_all(
            br#"{"_class":"document","pages":[{"_ref":"pages/page-1","_ref_class":"MSImmutablePage"}]}"#,
        )
        .unwrap();
        z.start_file("pages/page-1.json", opts).unwrap();
        z.write_all(&page).unwrap();
        z.finish().unwrap();
    }

    #[test]
    fn cached_status_tracks_offsets_mutations_save_close_and_concurrent_reads() {
        let root = std::env::temp_dir().join(format!("fo-sketch-sess-{}", crate::unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let source = root.join("doc.sketch");
        write_sketch(&source, 10);
        let sessions = Arc::new(Sessions::new(root.join("scratch")));
        let cancel = AtomicBool::new(false);

        // Failed open resets SlotState::Opening -> Empty so the next open succeeds.
        assert!(
            sessions
                .open(
                    InspectRequest {
                        path: root.join("missing.sketch"),
                        document_id: "doc-1".into(),
                        session_epoch: 1,
                    },
                    &cancel,
                )
                .is_err()
        );
        let opened = sessions
            .open(
                InspectRequest {
                    path: source.clone(),
                    document_id: "doc-1".into(),
                    session_epoch: 1,
                },
                &cancel,
            )
            .unwrap();
        assert_eq!(opened.layer_count, 11); // page + 10 rects
        assert_eq!(opened.revision, 0);
        assert!(!opened.dirty);
        let owner = opened.owner.clone();

        // Out-of-range offset fails closed without mutating offset.
        assert!(
            sessions
                .status(Identity {
                    owner: owner.clone(),
                    layer_offset: Some(11),
                })
                .is_err()
        );
        // Valid offset updates cached status slice.
        let shifted = sessions
            .status(Identity {
                owner: owner.clone(),
                layer_offset: Some(3),
            })
            .unwrap();
        assert_eq!(shifted.layer_offset, 3);
        assert_eq!(shifted.layers.len(), 8);

        // Rename updates revision, dirty flag, and cached status.
        let renamed = sessions
            .rename(
                Rename {
                    owner: owner.clone(),
                    expected_revision: 0,
                    request_id: "req-1".into(),
                    layer_id: "rect-000".into(),
                    name: "Renamed".into(),
                },
                &cancel,
            )
            .unwrap();
        assert_eq!(renamed.revision, 1);
        assert!(renamed.dirty);
        assert_eq!(renamed.undo_count, 1);

        // Concurrent readers succeed alongside save_as.
        let save_dest = root.join("saved.sketch");
        std::thread::scope(|s| {
            let s_read = Arc::clone(&sessions);
            let o_read = owner.clone();
            let reader = s.spawn(move || {
                for _ in 0..40 {
                    let st = s_read
                        .status(Identity {
                            owner: o_read.clone(),
                            layer_offset: None,
                        })
                        .unwrap();
                    assert_eq!(st.revision, 1);
                }
            });
            let saved = sessions
                .save_as(
                    SaveAs {
                        owner: owner.clone(),
                        expected_revision: 1,
                        path: save_dest.clone(),
                    },
                    &cancel,
                )
                .unwrap();
            assert!(!saved.status.dirty);
            assert_eq!(saved.status.persistence, "native-file-saved");
            reader.join().unwrap();
        });

        let closed = sessions
            .close(
                Close {
                    owner: owner.clone(),
                    expected_revision: 1,
                    discard: false,
                },
                &cancel,
            )
            .unwrap();
        assert!(!closed.active);
        // Closed owner status remains readable from slot 1.
        let after = sessions
            .status(Identity {
                owner,
                layer_offset: None,
            })
            .unwrap();
        assert!(!after.active);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn poisoned_sketch_session_lock_fails_closed() {
        let root = std::env::temp_dir().join(format!("fo-sketch-poison-{}", crate::unique_id()));
        std::fs::create_dir_all(&root).unwrap();
        let sessions = Arc::new(Sessions::new(root.clone()));
        let poison = Arc::clone(&sessions);
        let _ = std::thread::spawn(move || {
            let _guard = poison.0.write().unwrap();
            panic!("inject sketch session poison");
        })
        .join();
        let owner = Owner {
            kernel_id: "sketch".into(),
            document_schema: "sketch-native-v1".into(),
            document_id: "doc-1".into(),
            session_epoch: 1,
        };
        match sessions.status(Identity {
            owner,
            layer_offset: None,
        }) {
            Err(err) => assert_eq!(err, "Sketch session unavailable"),
            Ok(_) => panic!("poisoned sketch session lock must fail closed"),
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
