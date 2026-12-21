//! File-backed source JSON. Renderer requests carry opaque identities and small
//! fragments; paths are supplied only by the trusted native-dialog host.
use crate::digest_hex;
pub(super) use crate::hash as digest;
use crate::{BackendError, Result};
use futureox_design_kernel::large_json::{self, Addition, Changes, MAX_FRAGMENT_BYTES, Span};
use futureox_design_kernel::native_accel::Sha256Stream as Sha256;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use std::{
    collections::{BTreeMap, HashSet, VecDeque},
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

const HISTORY_LIMIT: usize = 32;
const HISTORY_BYTES: usize = 64 * 1024 * 1024;
mod bitmaps;
mod canvas_layout;
mod canvas_snapshot;
mod capacity;
mod checkpoint_io;
#[cfg(test)]
mod checkpoint_tests;
#[cfg(test)]
#[path = "large_document/fragment_validation_tests.rs"]
mod fragment_validation_tests;
mod hierarchy;
mod index;
pub(crate) mod native_sketch;
mod navigation_image;
mod opening;
mod page_color;
mod projection;
mod scene;
mod selection_export;
mod symbol_index;
mod variants;
mod window_cache;
mod working_groups;
use checkpoint_io::{CheckpointWriter, MAX_CHECKPOINT_BYTES};
use index::DiskIndex;
fn issue(error: impl std::fmt::Display) -> BackendError {
    BackendError::new("LARGE_DOCUMENT_ERROR", error.to_string())
}
fn save_io(error: io::Error) -> BackendError {
    let full = crate::is_storage_full_io(&error) || matches!(error.raw_os_error(), Some(112 | 122));
    // Cancellation and checkpoint-budget errors are not storage failures.
    if error.kind() == io::ErrorKind::InvalidData || (error.kind() == io::ErrorKind::Other && !full)
    {
        return issue(error);
    }
    if full {
        BackendError::new(
            "SOURCE_STORAGE_FULL",
            format!(
                "Source working copy was not written because storage is full. The original file and the last consistent copy are unchanged: {error}"
            ),
        )
    } else {
        BackendError::new(
            "SOURCE_WRITE_FAILED",
            format!(
                "Source working copy was not written. The original file and the last consistent copy are unchanged: {error}"
            ),
        )
    }
}
fn checkpoint_io(error: serde_json::Error) -> BackendError {
    match error.io_error_kind() {
        Some(kind) if kind != io::ErrorKind::InvalidData => {
            save_io(io::Error::new(kind, error.to_string()))
        }
        _ => issue(error),
    }
}
fn check_cancel(cancel: &AtomicBool) -> io::Result<()> {
    if cancel.load(Ordering::Acquire) {
        Err(io::Error::new(
            // io::copy retries Interrupted forever. Cooperative cancellation
            // must propagate out of the streaming loop instead of spinning.
            io::ErrorKind::Other,
            "Large document operation cancelled",
        ))
    } else {
        Ok(())
    }
}
struct CheckedReader<'a, R> {
    inner: R,
    cancel: &'a AtomicBool,
    progress: Option<&'a Progress>,
}
impl<R: Read> Read for CheckedReader<'_, R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        check_cancel(self.cancel)?;
        let n = self.inner.read(bytes)?;
        if let Some(progress) = self.progress {
            progress.bytes.fetch_add(n as u64, Ordering::Relaxed);
        }
        Ok(n)
    }
}
impl<R: Seek> Seek for CheckedReader<'_, R> {
    fn seek(&mut self, at: SeekFrom) -> io::Result<u64> {
        self.inner.seek(at)
    }
}
/// One-pass source tee. Only bytes actually accepted by the spool writer
/// enter the receipt, and parser/CRC failures cannot publish a source part.
struct IndexedSpool<'a, R, W> {
    inner: R,
    output: &'a mut W,
    hash: &'a mut Sha256,
    bytes: &'a mut u64,
}
impl<R: Read, W: Write> Read for IndexedSpool<'_, R, W> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(bytes)?;
        self.output.write_all(&bytes[..n])?;
        self.hash.update(&bytes[..n]);
        *self.bytes = self
            .bytes
            .checked_add(n as u64)
            .ok_or_else(|| io::Error::other("Source byte count overflow"))?;
        Ok(n)
    }
}
#[cfg(test)]
fn hash_file(path: &Path, cancel: &AtomicBool) -> io::Result<String> {
    hash_range(
        path,
        Span {
            start: 0,
            end: File::open(path)?.metadata()?.len(),
        },
        cancel,
    )
}
fn open_source_no_symlink(path: &Path) -> Result<(PathBuf, File, fs::Metadata)> {
    if !path.is_absolute()
        || path.as_os_str().len() > crate::MAX_PATH_BYTES
        || path.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        })
    {
        return Err(issue("Invalid large document identity/path"));
    }
    let name = path
        .file_name()
        .ok_or_else(|| issue("Invalid large document identity/path"))?;
    let parent = path
        .parent()
        .ok_or_else(|| issue("Invalid large document identity/path"))?;
    // Reject symlinked ancestor directories (allowing only macOS root OS symlinks /var and /tmp).
    for ancestor in parent.ancestors() {
        #[cfg(target_os = "macos")]
        if ancestor == Path::new("/var") || ancestor == Path::new("/tmp") {
            continue;
        }
        let meta = fs::symlink_metadata(ancestor)
            .map_err(|_| issue("Source directory is unreadable or invalid"))?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(issue(
                "Symbolic links and non-regular files are not supported",
            ));
        }
    }
    let leaf = fs::symlink_metadata(path)
        .map_err(|_| issue("Source file cannot be inspected or does not exist"))?;
    if leaf.file_type().is_symlink() || !leaf.is_file() {
        return Err(issue(
            "Symbolic links and non-regular files are not supported",
        ));
    }
    let canonical_parent = parent
        .canonicalize()
        .map_err(|_| issue("Source directory is unreadable or invalid"))?;
    let canonical = canonical_parent.join(name);
    let file = crate::storage::open_read_no_follow(&canonical)
        .map_err(|_| issue("Source file could not be opened safely"))?;
    let meta = file
        .metadata()
        .map_err(|_| issue("Source file cannot be inspected"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(issue(
            "Symbolic links and non-regular files are not supported",
        ));
    }
    let post = crate::storage::checked_metadata(&canonical)
        .map_err(|_| issue("Symbolic links and non-regular files are not supported"))?
        .ok_or_else(|| issue("Source file disappeared during open"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if post.dev() != meta.dev() || post.ino() != meta.ino() {
            return Err(issue("Source changed during import"));
        }
    }
    #[cfg(not(unix))]
    {
        if post.len() != meta.len() {
            return Err(issue("Source changed during import"));
        }
    }
    Ok((canonical, file, meta))
}

fn hash_opened_file(source: &mut File, len: u64, cancel: &AtomicBool) -> io::Result<String> {
    source.seek(SeekFrom::Start(0))?;
    let mut reader = io::Read::by_ref(source).take(len);
    let mut hash = Sha256::new();
    let mut bytes = [0u8; 64 * 1024];
    loop {
        check_cancel(cancel)?;
        let n = reader.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
    }
    source.seek(SeekFrom::Start(0))?;
    Ok(digest_hex(&hash.finalize()[..]))
}

fn first_non_ws_byte(file: &mut File, span: Span) -> Result<u8> {
    if span.start >= span.end {
        return Err(issue("JSON file is not a supported design document"));
    }
    file.seek(SeekFrom::Start(span.start)).map_err(issue)?;
    let max_scan = (span.end - span.start).min(64) as usize;
    let mut buf = vec![0u8; max_scan];
    let n = file.read(&mut buf).map_err(issue)?;
    buf[..n]
        .iter()
        .copied()
        .find(|b| !b.is_ascii_whitespace())
        .ok_or_else(|| issue("JSON file is not a supported design document"))
}

fn validate_design_json_root(index: &DiskIndex, original: &Path, directory: &Path) -> Result<()> {
    let root = index
        .entry(0, directory)
        .map_err(|_| issue("JSON file is not a supported design document"))?;
    if root.depth != 0 || root.parent.is_some() {
        return Err(issue("JSON file is not a supported design document"));
    }
    let schema = root
        .fields
        .iter()
        .find(|f| f.key == "schemaVersion")
        .ok_or_else(|| issue("JSON file is not a supported design document"))?;
    let pages = root
        .fields
        .iter()
        .find(|f| f.key == "pages")
        .ok_or_else(|| issue("JSON file is not a supported design document"))?;
    let nodes = root
        .fields
        .iter()
        .find(|f| f.key == "nodes")
        .ok_or_else(|| issue("JSON file is not a supported design document"))?;
    if schema.value.len() == 0 || schema.value.len() > 32 {
        return Err(issue("JSON file is not a supported design document"));
    }
    let mut file = File::open(original).map_err(issue)?;
    let schema_bytes = large_json::read_fragment(&mut file, schema.value).map_err(issue)?;
    let schema_val: Value = serde_json::from_slice(&schema_bytes)
        .map_err(|_| issue("JSON file is not a supported design document"))?;
    if !schema_val.as_u64().is_some_and(|v| v >= 1) {
        return Err(issue("JSON file is not a supported design document"));
    }
    if first_non_ws_byte(&mut file, pages.value)? != b'[' {
        return Err(issue("JSON file is not a supported design document"));
    }
    if first_non_ws_byte(&mut file, nodes.value)? != b'{' {
        return Err(issue("JSON file is not a supported design document"));
    }
    Ok(())
}

fn hash_range(path: &Path, span: Span, cancel: &AtomicBool) -> io::Result<String> {
    let mut source = File::open(path)?;
    source.seek(SeekFrom::Start(span.start))?;
    let mut file = source.take(span.len());
    let mut hash = Sha256::new();
    let mut bytes = [0u8; 64 * 1024];
    loop {
        check_cancel(cancel)?;
        let n = file.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
    }
    Ok(digest_hex(&hash.finalize()[..]))
}
fn identity(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn safe_member(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('/')
        && !value.contains(['\\', ':', '\0'])
        && value
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Owner {
    document_id: String,
    session_epoch: u64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Part {
    name: String,
    file: String,
    hash: String,
    base_bytes: u64,
    index: DiskIndex,
    #[serde(default)]
    additions: Vec<Addition>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    changes: Vec<Changes>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    group_placements: working_groups::Placements,
}
impl State {
    fn retained_bytes(&self) -> usize {
        self.changes
            .iter()
            .map(Changes::retained_bytes)
            .sum::<usize>()
            + working_groups::retained_bytes(&self.group_placements)
    }
}
#[derive(Serialize, Deserialize)]
struct Session {
    version: u32,
    owner: Owner,
    name: String,
    format: String,
    source_hash: String,
    revision: u64,
    saved_revision: u64,
    expanded_bytes: u64,
    #[serde(skip)]
    max_expanded_bytes: u64,
    parts: Vec<Part>,
    state: State,
    undo: Vec<State>,
    redo: Vec<State>,
    #[serde(skip)]
    directory: PathBuf,
    #[serde(skip)]
    projection: Option<projection::Projection>,
    #[serde(skip)]
    scene: Option<scene::Scene>,
    #[serde(skip)]
    canvas_layout: Option<std::sync::Arc<canvas_layout::Layout>>,
    #[serde(skip)]
    canvas_snapshot: Option<canvas_snapshot::Snapshot>,
    #[serde(skip)]
    recent_materials: canvas_snapshot::RecentMaterials,
    #[serde(skip)]
    converted_windows: Mutex<window_cache::Windows>,
    #[serde(skip)]
    snapshot_account: canvas_snapshot::Account,
}
#[derive(Default)]
struct Progress {
    meta: Mutex<Option<(Owner, &'static str)>>,
    bytes: AtomicU64,
    total: AtomicU64,
}
struct ProgressGuard<'a>(&'a Progress);
impl Drop for ProgressGuard<'_> {
    fn drop(&mut self) {
        self.0.phase("idle", 0);
    }
}
impl Progress {
    fn begin(&self, owner: Owner, phase: &'static str) -> ProgressGuard<'_> {
        *self.meta.lock().unwrap_or_else(|e| e.into_inner()) = Some((owner, phase));
        self.bytes.store(0, Ordering::Relaxed);
        self.total.store(0, Ordering::Relaxed);
        ProgressGuard(self)
    }
    fn phase(&self, phase: &'static str, total: u64) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        self.bytes.store(0, Ordering::Relaxed);
        self.total.store(total, Ordering::Relaxed);
        if let Some(meta) = meta.as_mut() {
            meta.1 = phase;
        }
    }
    fn read(&self, owner: &Owner) -> Result<Value> {
        let meta = self.meta.lock().map_err(issue)?;
        let (active, phase) = meta
            .as_ref()
            .filter(|(id, _)| id == owner)
            .ok_or_else(|| issue("No owned large document progress"))?;
        Ok(
            json!({"owner":active,"phase":phase,"processedBytes":self.bytes.load(Ordering::Relaxed),"totalBytes":self.total.load(Ordering::Relaxed)}),
        )
    }
}
struct Fragment {
    owner: Owner,
    revision: u64,
    key: String,
    text: String,
    omitted: Vec<String>,
    bytes: usize,
}
#[derive(Default)]
struct Fragments {
    items: VecDeque<Fragment>,
    bytes: usize,
}
impl Fragments {
    fn read(
        &mut self,
        session: &Session,
        key: &str,
        part: usize,
        node: usize,
    ) -> Result<(String, Vec<String>)> {
        if let Some(n) = self.items.iter().position(|f| {
            f.owner == session.owner && f.revision == session.revision && f.key == key
        }) {
            let item = self.items.remove(n).unwrap();
            let result = (item.text.clone(), item.omitted.clone());
            self.items.push_front(item);
            return Ok(result);
        }
        let (text, omitted) = properties(session, part, node)?;
        let bytes = text.len() + omitted.iter().map(String::len).sum::<usize>() + key.len() + 256;
        while self.bytes + bytes > 8 * 1024 * 1024 || self.items.len() >= 16 {
            let Some(old) = self.items.pop_back() else {
                break;
            };
            self.bytes -= old.bytes;
        }
        self.bytes += bytes;
        self.items.push_front(Fragment {
            owner: session.owner.clone(),
            revision: session.revision,
            key: key.into(),
            text: text.clone(),
            omitted: omitted.clone(),
            bytes,
        });
        Ok((text, omitted))
    }
}
pub(crate) struct Sessions {
    opening: opening::Opening,
    root: PathBuf,
    current: RwLock<Option<Session>>,
    progress: Progress,
    fragments: Mutex<Fragments>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Open {
    #[serde(default)]
    opening_preview: bool,
    path: PathBuf,
    document_id: String,
    session_epoch: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OpeningRequest {
    owner: Owner,
    expected_revision: u64,
    offset: usize,
    cursor: usize,
    #[serde(default)]
    detail_cursor: usize,
    #[serde(default)]
    viewport_density: Option<f64>,
    #[serde(default)]
    viewport_anchor: Option<[f64; 2]>,
    #[serde(default)]
    page_id: Option<String>,
    #[serde(default)]
    material: Option<usize>,
    #[serde(default)]
    viewport: Option<canvas_layout::Box2>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    #[serde(default)]
    navigation_preview: bool,
    #[serde(default)]
    navigation_window: Option<canvas_layout::Box2>,
    #[serde(default)]
    material_keys: Option<Vec<String>>,
    #[serde(default)]
    selection: Option<selection_export::Selection>,
    owner: Owner,
    expected_revision: u64,
    #[serde(default)]
    key: Option<String>,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    canvas_only: bool,
    #[serde(default)]
    json: Option<String>,
    #[serde(default)]
    expected_hash: Option<String>,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    path: Option<PathBuf>,
    #[serde(default)]
    working_document_id: Option<String>,
}
impl Sessions {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            current: RwLock::new(None),
            progress: Progress::default(),
            opening: opening::Opening::default(),
            fragments: Mutex::new(Fragments::default()),
        }
    }
    pub(crate) fn open(&self, request: Open, cancel: &AtomicBool) -> Result<Value> {
        // Host sources beyond MAX_PATH are readable only through `\\?\`; the
        // normalized path is used for every later stat, hash and copy.
        let request = Open {
            path: crate::storage::normalize_long_path(&request.path),
            ..request
        };
        let mut slot = self.current.write().map_err(issue)?;
        if slot.is_some() {
            return Err(issue(
                "Close the current large document before opening another",
            ));
        }
        if !identity(&request.document_id)
            || request.session_epoch == 0
            || request.session_epoch > 9_007_199_254_740_991
            || !request.path.is_absolute()
        {
            return Err(issue("Invalid large document identity/path"));
        }
        self.opening.clear(None);
        let _progress = self.progress.begin(
            Owner {
                document_id: request.document_id.clone(),
                session_epoch: request.session_epoch,
            },
            "validate",
        );
        let extension = request
            .path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !["json", "sketch"].contains(&extension.as_str()) {
            return Err(issue("Choose a .json or .sketch source"));
        }
        let (canonical_path, mut source_file, before) = open_source_no_symlink(&request.path)?;
        fs::create_dir_all(&self.root).map_err(issue)?;
        let source_limit = capacity::source_limit(&self.root)?;
        if !before.is_file() || before.len() > source_limit {
            return Err(issue(
                "Source exceeds the backing storage capacity or is not a regular file",
            ));
        }
        fs::create_dir_all(&self.root).map_err(issue)?;
        // A crashed first copy has no journal. It is not a saved session, and
        // leaving it here can fill the volume before the next reopen.
        discard_unpublished_session_dirs(&self.root);
        let directory = self
            .root
            .join(format!("{}-{}", request.document_id, request.session_epoch));
        let previews = request.opening_preview && extension == "sketch";
        if let Some(session) = self.reuse_checkpoint(
            &request,
            &canonical_path,
            &mut source_file,
            &directory,
            before.len(),
            before.modified().ok(),
            source_limit,
            previews,
            cancel,
        )? {
            return self.install_session(&mut slot, session);
        }
        // Only a cache miss needs another full copy of the source.
        capacity::require_space(&self.root, before.len())?;
        fs::create_dir(&directory).map_err(save_io)?;
        let result = (|| -> Result<Session> {
            self.progress.phase("copy", before.len());
            let original = directory.join("source");
            source_file.seek(SeekFrom::Start(0)).map_err(issue)?;
            let mut source = CheckedReader {
                inner: source_file,
                cancel,
                progress: Some(&self.progress),
            };
            let mut destination = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&original)
                .map_err(save_io)?;
            let mut copied = 0;
            let mut source_digest = Sha256::new();
            {
                // Hash only bytes successfully written to this exclusively
                // created session file. The receipt is used after sync and
                // the existing source-mutation check.
                let mut spool = IndexedSpool {
                    inner: source.by_ref().take(source_limit + 1),
                    output: &mut destination,
                    hash: &mut source_digest,
                    bytes: &mut copied,
                };
                let mut buffer = vec![0u8; 128 * 1024];
                while spool.read(&mut buffer).map_err(save_io)? != 0 {}
            }
            if copied != before.len() || destination.metadata().map_err(issue)?.len() != copied {
                return Err(issue(
                    "Source changed or exceeded storage capacity while reading",
                ));
            }
            destination.sync_all().map_err(save_io)?;
            let after = source.inner.metadata().map_err(issue)?;
            if after.len() != before.len() || after.modified().ok() != before.modified().ok() {
                return Err(issue("Source changed during import"));
            }
            self.progress.phase("validate", 0);
            check_cancel(cancel).map_err(issue)?;
            let source_hash = digest_hex(&source_digest.finalize()[..]);
            let owner = Owner {
                document_id: request.document_id.clone(),
                session_epoch: request.session_epoch,
            };
            let previews = request.opening_preview && extension == "sketch";
            let mut checked_cache = false;
            if let Some(mut recovered) = recover_with_opening(
                &self.root,
                &directory,
                &source_hash,
                source_limit,
                cancel,
                || {
                    if !previews {
                        return false;
                    }
                    checked_cache = true;
                    // Publish known pixels before the retained disk index is checked. A clean
                    // source with no preview cache may instead be re-indexed from the fresh copy.
                    !self
                        .opening
                        .restore(owner.clone(), &self.root, &source_hash)
                },
            )? {
                recovered.owner = Owner {
                    document_id: request.document_id.clone(),
                    session_epoch: request.session_epoch,
                };
                let _ = fs::remove_dir_all(&directory);
                if previews && recovered.revision == 0 {
                    // Recovery has validated the authoritative index and original.
                    // Rebind optional viewport refinement to this new session.
                    let _ = self
                        .opening
                        .resume_indexed(&recovered, &source_hash, cancel);
                    check_cancel(cancel).map_err(issue)?;
                }
                return Ok(recovered);
            }
            let mut parts = Vec::new();
            if previews && !checked_cache {
                self.opening.restore(owner, &self.root, &source_hash);
            }
            // A restored thumbnail catalogue has no trusted source locators.
            // Scan the fresh CRC-checked parts as before, so a free zoom can
            // obtain more detail while the separate editing index is built.
            let opening_preview = previews;
            let mut staged = Vec::new();
            let mut preview_pages = Some(Vec::new());
            let mut preview_roots = 0usize;
            let mut expanded_bytes = 0;
            if extension == "json" {
                self.progress.phase("index", before.len());
                let reader = CheckedReader {
                    inner: File::open(&original).map_err(issue)?,
                    cancel,
                    progress: Some(&self.progress),
                };
                let index = DiskIndex::build(reader, source_limit, &directory)?;
                validate_design_json_root(&index, &original, &directory)?;
                expanded_bytes = index.bytes;
                parts.push(Part {
                    name: "document.json".into(),
                    file: "source".into(),
                    hash: source_hash.clone(),
                    base_bytes: index.bytes,
                    index,
                    additions: Vec::new(),
                });
            } else {
                let mut archive =
                    zip::ZipArchive::new(File::open(&original).map_err(issue)?).map_err(issue)?;
                validate_directory(&original, archive.central_directory_start(), archive.len())
                    .map_err(issue)?;
                let mut names = HashSet::new();
                for i in 0..archive.len() {
                    check_cancel(cancel).map_err(issue)?;
                    let mut entry = archive.by_index(i).map_err(issue)?;
                    let name = {
                        let raw = entry.name_raw();
                        String::from_utf8_lossy(raw.strip_suffix(b"/").unwrap_or(raw)).into_owned()
                    };
                    if !safe_member(&name)
                        || !names.insert(name.clone())
                        || entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000)
                    {
                        return Err(issue("Unsafe or duplicate Sketch archive member"));
                    }
                    if entry.is_dir() {
                        continue;
                    }
                    if entry.size() > source_limit.saturating_sub(expanded_bytes) {
                        return Err(issue(
                            "Sketch expanded data exceeds backing storage capacity",
                        ));
                    }
                    let declared = entry.size();
                    self.progress.phase("expand", declared);
                    if name.ends_with(".json") {
                        capacity::require_space(&directory, declared)?;
                        let file = format!("part-{}", parts.len() + staged.len());
                        let mut target = BufWriter::with_capacity(
                            256 * 1024,
                            File::create(directory.join(&file)).map_err(issue)?,
                        );
                        let mut hash = Sha256::new();
                        let mut copied = 0u64;
                        let reader = CheckedReader {
                            inner: &mut entry,
                            cancel,
                            progress: Some(&self.progress),
                        };
                        self.progress.phase("index", declared);
                        // The parser, immutable spool and receipt consume the
                        // same decompressed stream. CRC/EOF and fsync remain
                        // required; no full reread for hashing and indexing.
                        let stream = IndexedSpool {
                            inner: reader.take(declared + 1),
                            output: &mut target,
                            hash: &mut hash,
                            bytes: &mut copied,
                        };
                        let index = if opening_preview {
                            // Publish immutable page members before indexing nested objects.
                            if name.starts_with("pages/") && preview_pages.is_some() {
                                let scanned = index::pipe(stream, |input| {
                                    let mut input = BufReader::with_capacity(128 * 1024, input);
                                    let page =
                                        opening::read_page(&mut input, staged.len(), cancel).ok();
                                    // A declined optional projection still consumes the full member, including CRC/EOF.
                                    io::copy(&mut input, &mut io::sink()).map_err(issue)?;
                                    Ok(page)
                                })?;
                                if let Some(page) = scanned {
                                    preview_roots += page.len();
                                    if preview_roots <= 16_384
                                        && preview_pages.as_ref().unwrap().len() < 512
                                    {
                                        preview_pages.as_mut().unwrap().push(page)
                                    } else {
                                        preview_pages = None
                                    }
                                } else {
                                    preview_pages = None
                                }
                            } else {
                                let mut stream = stream;
                                let mut buf = vec![0u8; 128 * 1024];
                                while stream.read(&mut buf).map_err(issue)? != 0 {}
                            }
                            None
                        } else if declared >= 1024 * 1024 {
                            Some(DiskIndex::build_pipelined(
                                stream,
                                source_limit - expanded_bytes,
                                &directory,
                            )?)
                        } else {
                            Some(DiskIndex::build(
                                stream,
                                source_limit - expanded_bytes,
                                &directory,
                            )?)
                        };
                        if copied != declared || index.as_ref().is_some_and(|i| i.bytes != declared)
                        {
                            return Err(issue("Sketch member length changed"));
                        }
                        target.flush().map_err(issue)?;
                        target.get_ref().sync_all().map_err(issue)?;
                        let hash = digest_hex(&hash.finalize()[..]);
                        if let Some(index) = index {
                            parts.push(Part {
                                name,
                                file,
                                hash,
                                base_bytes: declared,
                                index,
                                additions: Vec::new(),
                            })
                        } else {
                            staged.push((
                                opening::Part {
                                    name,
                                    file,
                                    bytes: declared,
                                },
                                hash,
                            ));
                        }
                    } else {
                        // Validate real decompression and CRC without retaining assets.
                        let mut reader = CheckedReader {
                            inner: &mut entry,
                            cancel,
                            progress: Some(&self.progress),
                        };
                        if io::copy(&mut reader.by_ref().take(declared + 1), &mut io::sink())
                            .map_err(issue)?
                            != declared
                        {
                            return Err(issue("Sketch asset length mismatch"));
                        }
                    }
                    expanded_bytes += declared;
                }
                if !names.contains("document.json") || !names.contains("meta.json") {
                    return Err(issue("Sketch archive has no document/meta"));
                }
                if !staged.is_empty() {
                    let owner = Owner {
                        document_id: request.document_id.clone(),
                        session_epoch: request.session_epoch,
                    };
                    let files = staged
                        .iter()
                        .map(|(p, _)| opening::Part {
                            name: p.name.clone(),
                            file: p.file.clone(),
                            bytes: p.bytes,
                        })
                        .collect();
                    if let Some(pages) = preview_pages {
                        self.opening.start(
                            owner,
                            directory.clone(),
                            files,
                            pages,
                            &source_hash,
                            request
                                .path
                                .file_name()
                                .unwrap_or_default()
                                .to_string_lossy()
                                .into_owned(),
                        );
                    }
                    for (p, hash) in staged {
                        self.progress.phase("index", p.bytes);
                        let reader = CheckedReader {
                            inner: File::open(directory.join(&p.file)).map_err(issue)?,
                            cancel,
                            progress: Some(&self.progress),
                        };
                        let index = if p.bytes >= 1024 * 1024 {
                            DiskIndex::build_pipelined(reader, p.bytes, &directory)?
                        } else {
                            DiskIndex::build(reader, p.bytes, &directory)?
                        };
                        if index.bytes != p.bytes {
                            return Err(issue("Sketch spool length changed"));
                        }
                        parts.push(Part {
                            name: p.name,
                            file: p.file,
                            hash,
                            base_bytes: p.bytes,
                            index,
                            additions: Vec::new(),
                        });
                    }
                }
            }
            Ok(Session {
                version: 1,
                owner: Owner {
                    document_id: request.document_id,
                    session_epoch: request.session_epoch,
                },
                name: request
                    .path
                    .file_name()
                    .and_then(|v| v.to_str())
                    .unwrap_or("JSON")
                    .into(),
                format: extension,
                source_hash,
                revision: 0,
                saved_revision: 0,
                expanded_bytes,
                max_expanded_bytes: source_limit,
                state: State {
                    changes: vec![Changes::default(); parts.len()],
                    group_placements: Default::default(),
                },
                parts,
                undo: Vec::new(),
                redo: Vec::new(),
                directory: directory.clone(),
                projection: None,
                scene: None,
                canvas_layout: None,
                canvas_snapshot: None,
                recent_materials: Default::default(),
                converted_windows: Mutex::default(),
                snapshot_account: Default::default(),
            })
        })();
        match result {
            Ok(session) => self.install_session(&mut slot, session),
            Err(error) => {
                self.opening.clear(None);
                if !committed_journal(&directory) {
                    let _ = fs::remove_dir_all(&directory);
                }
                Err(error)
            }
        }
    }
    fn reuse_checkpoint(
        &self,
        request: &Open,
        canonical_path: &Path,
        source_file: &mut File,
        new_directory: &Path,
        source_len: u64,
        modified: Option<std::time::SystemTime>,
        source_limit: u64,
        previews: bool,
        cancel: &AtomicBool,
    ) -> Result<Option<Session>> {
        if !checkpoint_can_skip_copy(&self.root, source_len, previews) {
            return Ok(None);
        }
        self.progress.phase("validate", source_len);
        let source_hash = hash_opened_file(source_file, source_len, cancel).map_err(issue)?;
        let after = source_file.metadata().map_err(issue)?;
        let path_after = fs::symlink_metadata(canonical_path).map_err(issue)?;
        if !after.is_file()
            || path_after.file_type().is_symlink()
            || !path_after.is_file()
            || after.len() != source_len
            || after.modified().ok() != modified
        {
            return Err(issue("Source changed during import"));
        }
        check_cancel(cancel).map_err(issue)?;
        let owner = Owner {
            document_id: request.document_id.clone(),
            session_epoch: request.session_epoch,
        };
        let mut checked_cache = false;
        let Some(mut recovered) = recover_with_opening(
            &self.root,
            new_directory,
            &source_hash,
            source_limit,
            cancel,
            || {
                if !previews {
                    return false;
                }
                checked_cache = true;
                !self
                    .opening
                    .restore(owner.clone(), &self.root, &source_hash)
            },
        )?
        else {
            return Ok(None);
        };
        recovered.owner = Owner {
            document_id: request.document_id.clone(),
            session_epoch: request.session_epoch,
        };
        if previews && recovered.revision == 0 {
            self.opening
                .resume_indexed(&recovered, &source_hash, cancel)
                .map_err(|error| {
                    self.opening.clear(None);
                    error
                })?;
            check_cancel(cancel).map_err(issue)?;
        }
        let _ = checked_cache;
        Ok(Some(recovered))
    }
    fn install_session(&self, slot: &mut Option<Session>, session: Session) -> Result<Value> {
        let retained = committed_journal(&session.directory);
        match persist(&session) {
            Ok(_) => {}
            Err(error) if retained && committed_journal(&session.directory) => {
                // The refresh did not replace the committed journal. Reopening
                // that journal is not a new save and does not touch the import.
                self.opening.admitted(&session.owner);
                let mut value = status(&session);
                value["saveWarning"] = json!(format!(
                    "Opened the last consistent working copy. Checkpoint refresh was not written ({}). The original file was not modified.",
                    error.code
                ));
                *slot = Some(session);
                return Ok(value);
            }
            Err(error) => {
                self.opening.clear(None);
                if !committed_journal(&session.directory) {
                    let _ = fs::remove_dir_all(&session.directory);
                }
                return Err(error);
            }
        }
        self.opening.admitted(&session.owner);
        let value = status(&session);
        *slot = Some(session);
        Ok(value)
    }
    pub(crate) fn opening_view(&self, request: OpeningRequest) -> Result<Value> {
        self.opening.read(&request)
    }
    pub(crate) fn dispatch(
        &self,
        method: &str,
        request: Request,
        cancel: &AtomicBool,
    ) -> Result<Value> {
        if method == "large.progress" {
            return self.progress.read(&request.owner);
        }
        if method == "large.export" {
            return self.export_snapshot(request, cancel);
        }
        // Read-only dispatches share the session read lock instead of failing
        // BUSY against each other; mutations and layout writes stay exclusive.
        if matches!(method, "large.status" | "large.children" | "large.read") {
            let slot = self.current.try_read().map_err(|_| busy_read())?;
            let s = slot
                .as_ref()
                .ok_or_else(|| issue("No large document is open"))?;
            validate_dispatch(s, method, &request, cancel)?;
            return match method {
                "large.status" => Ok(status(s)),
                "large.children" => children(s, request),
                "large.read" => {
                    let (part, node) = location(s, request.key.as_deref())?;
                    let (text, omitted) = self.fragments.lock().map_err(issue)?.read(
                        s,
                        request.key.as_deref().unwrap(),
                        part,
                        node,
                    )?;
                    Ok(
                        json!({"owner":s.owner,"revision":s.revision,"key":request.key,"json":text,"hash":crate::hash(text.as_bytes()),"omittedFields":omitted}),
                    )
                }
                _ => unreachable!(),
            };
        }
        let mut slot = if method == "large.canvasLayout" {
            self.current.try_write().map_err(|_| busy_read())?
        } else {
            self.current.write().map_err(issue)?
        };
        let s = slot
            .as_mut()
            .ok_or_else(|| issue("No large document is open"))?;
        validate_dispatch(s, method, &request, cancel)?;
        if matches!(
            method,
            "large.apply"
                | "large.commitCanvas"
                | "large.sceneCommit"
                | "large.undo"
                | "large.redo"
                | "large.close"
        ) {
            self.opening.clear(Some(&request.owner));
        }
        match method {
            "large.canvasLayout" => canvas_layout::list(s, request, cancel),
            "large.canvasSnapshot" => canvas_snapshot::prepare(
                s,
                cancel,
                request.navigation_preview,
                request.material_keys.as_deref(),
                request.navigation_window,
            ),
            "large.canvasPreview" => Ok(s
                .canvas_snapshot
                .as_ref()
                .filter(|snapshot| snapshot.revision == s.revision)
                .and_then(|snapshot| snapshot.navigation.as_ref())
                .map(|preview| preview.poll())
                .unwrap_or_else(|| json!({"phase":"unavailable"}))),
            "large.apply" => apply(s, request, cancel),
            "large.project" => projection::project(s, request, cancel),
            "large.scene" => scene::load(s, request, cancel),
            "large.sceneRead" => scene::read(s, request),
            "large.sceneCommit" => scene::commit_nodes(s, request, cancel),
            "large.commitCanvas" => projection::commit_canvas(s, request, cancel),
            "large.undo" | "large.redo" => {
                let next = if method == "large.undo" {
                    s.undo.last()
                } else {
                    s.redo.last()
                }
                .cloned()
                .ok_or_else(|| issue("No large document history entry"))?;
                let mut indices = Vec::new();
                for p in 0..s.parts.len() {
                    // Parts whose source pieces are pristine in both revisions share
                    // the pristine index already installed; re-parsing them would
                    // rebuild the same rows. A non-pristine side, or an installed
                    // index whose extent no longer matches the pristine source,
                    // still forces the full rebuild.
                    let part = &s.parts[p];
                    let reused = part.index.bytes == part.base_bytes
                        && next.changes[p].is_pristine()
                        && s.state.changes[p].is_pristine();
                    indices.push(
                        (!reused)
                            .then(|| rebuild_index(s, p, &next.changes[p], cancel))
                            .transpose()?,
                    );
                }
                let transition = if method == "large.undo" {
                    HistoryTransition::Undo
                } else {
                    HistoryTransition::Redo
                };
                commit(
                    s,
                    next,
                    transition,
                    indices
                        .into_iter()
                        .enumerate()
                        .filter_map(|(p, index)| index.map(|index| (p, index))),
                    cancel,
                )
            }

            "large.close" => {
                let result = status(s);
                // These are disposable decoded rows and copies of immutable ZIP entries;
                // the source, history and checkpoints do not depend on their lifetime.
                let _ = fs::remove_dir_all(s.directory.join("bitmaps"));
                *slot = None;
                Ok(result)
            }
            _ => Err(issue("Unknown large document method")),
        }
    }
}
fn busy_read() -> BackendError {
    BackendError::new(
        "BUSY",
        "Large source mutation is in progress; retry this read",
    )
}
fn validate_dispatch(
    s: &Session,
    method: &str,
    request: &Request,
    cancel: &AtomicBool,
) -> Result<()> {
    if s.owner != request.owner
        || method != "large.status" && s.revision != request.expected_revision
    {
        return Err(issue("Stale or foreign large document revision"));
    }
    check_cancel(cancel).map_err(issue)
}
fn status(s: &Session) -> Value {
    let json_bytes: u64 = s.parts.iter().map(|p| p.base_bytes).sum();
    let changed: u64 = s
        .parts
        .iter()
        .enumerate()
        .map(|(p, part)| {
            s.state.changes[p]
                .output_bytes(part.base_bytes)
                .unwrap_or(s.max_expanded_bytes)
        })
        .sum();
    // Recovery rebinds the session owner while retaining its durable source
    // directory. Bitmap URLs name that storage scope, not the new RPC epoch.
    let bitmap_scope = s.directory.file_name().and_then(|name| name.to_str());
    json!({"owner":s.owner,"revision":s.revision,"name":s.name,"format":s.format,"bitmapScope":bitmap_scope,"expandedBytes":s.expanded_bytes-json_bytes+changed,"maxExpandedBytes":s.max_expanded_bytes,"indexedObjects":s.parts.iter().map(|p| p.index.entries.len()).sum::<usize>(),"dirty":s.revision!=s.saved_revision,"undoCount":s.undo.len(),"redoCount":s.redo.len()})
}
fn location(s: &Session, key: Option<&str>) -> Result<(usize, usize)> {
    let (part, node) = key
        .and_then(|key| key.split_once(':'))
        .ok_or_else(|| issue("Missing JSON object key"))?;
    let part: usize = part.parse().map_err(issue)?;
    let node: usize = node.parse().map_err(issue)?;
    if s.parts
        .get(part)
        .and_then(|p| p.index.entries.get(node))
        .is_none()
    {
        return Err(issue("Unknown JSON object key"));
    }
    Ok((part, node))
}
fn children(s: &Session, request: Request) -> Result<Value> {
    if request.query.as_ref().is_some_and(|q| q.len() > 1024) {
        return Err(issue("Search query exceeds limit"));
    }
    let query = request
        .query
        .as_ref()
        .filter(|q| !q.is_empty())
        .map(|q| q.to_lowercase());
    let parent = request
        .key
        .as_deref()
        .map(|key| location(s, Some(key)))
        .transpose()?;
    // Filter metadata before pagination. Generic inspection still sees every row.
    if request.canvas_only && s.format == "json" {
        return projection::list_json_nodes(s, &request, query.as_deref());
    }
    let canvas_only = request.canvas_only;
    let layer_span = if canvas_only {
        parent
            .map(|(p, n)| {
                s.parts[p].index.entry(n, &s.directory).map(|entry| {
                    entry
                        .fields
                        .into_iter()
                        .find(|f| f.key == "layers")
                        .map(|f| f.value)
                })
            })
            .transpose()?
            .flatten()
    } else {
        None
    };
    let limit = request.limit.unwrap_or(100).clamp(1, 200);
    let mut found = Vec::new();
    let mut total = 0;
    for (p, part) in s.parts.iter().enumerate() {
        let candidates: Box<dyn Iterator<Item = usize> + '_> = if query.is_some() && !canvas_only {
            Box::new(0..part.index.entries.len())
        } else {
            if parent.is_some_and(|(part_id, _)| part_id != p) {
                continue;
            }
            Box::new(
                part.index
                    .children(parent.map(|(_, n)| n))
                    .iter()
                    .map(|n| *n as usize),
            )
        };
        for n in candidates {
            let entry = &part.index.entries[n];
            if canvas_only {
                if parent.is_none() {
                    if entry.kind != "page" || !part.name.starts_with("pages/") {
                        continue;
                    }
                } else if !layer_span.is_some_and(|span| {
                    entry.span.start >= span.start && entry.span.end <= span.end
                }) {
                    continue;
                }
            }
            if query.as_ref().is_some_and(|query| {
                !part.index.name_matches(n, query) && !entry.id.eq_ignore_ascii_case(query)
            }) {
                continue;
            }
            if total >= request.offset && found.len() < limit {
                found.push(json!({"key":format!("{p}:{n}"),"id":entry.id,"name":entry.name,"kind":entry.kind,"bytes":entry.span.len(),"part":part.name,"hasChildren":part.index.has_children(n)}));
            }
            total += 1;
        }
    }
    Ok(
        json!({"owner":s.owner,"revision":s.revision,"items":found,"total":total,"offset":request.offset,"hasMore":request.offset.saturating_add(found.len())<total}),
    )
}
fn properties(s: &Session, p: usize, n: usize) -> Result<(String, Vec<String>)> {
    let part = &s.parts[p];
    let entry = part.index.entry(n, &s.directory)?;
    let mut file = File::open(s.directory.join(&part.file)).map_err(issue)?;
    // One piece table for every field of this object instead of one per field.
    let mut source = s.state.changes[p]
        .reader(&mut file, part.base_bytes)
        .map_err(issue)?;
    let mut text = String::from("{");
    let mut omitted = Vec::new();
    let children: Vec<Span> = part
        .index
        .children(Some(n))
        .iter()
        .map(|child| part.index.entries[*child as usize].span)
        .collect();
    for field in &entry.fields {
        let encoded_key = serde_json::to_string(&field.key).map_err(issue)?;
        if matches!(field.key.as_str(), "layers" | "nodes")
            || field.value.len() > MAX_FRAGMENT_BYTES / 2
            || (text.len() + encoded_key.len() + 4) as u64 + field.value.len()
                > MAX_FRAGMENT_BYTES / 2
            || children
                .iter()
                .any(|child| child.start >= field.value.start && child.end <= field.value.end)
        {
            if omitted.len() < 128 {
                omitted.push(field.key.chars().take(128).collect());
            }
            continue;
        }
        let bytes = large_json::read_fragment(&mut source, field.value).map_err(issue)?;
        if text.len() > 1 {
            text.push(',');
        }
        text.push('\n');
        text.push_str(&encoded_key);
        text.push(':');
        text.push_str(std::str::from_utf8(&bytes).map_err(issue)?);
    }
    text.push_str("\n}");
    Ok((text, omitted))
}
fn apply(s: &mut Session, request: Request, cancel: &AtomicBool) -> Result<Value> {
    let (p, n) = location(s, request.key.as_deref())?;
    let (before, _) = properties(s, p, n)?;
    if request.expected_hash.as_deref() != Some(crate::hash(before.as_bytes()).as_str()) {
        return Err(issue("JSON fragment changed; reload it before editing"));
    }
    if !request.request_id.as_deref().is_some_and(identity) {
        return Err(issue("Invalid JSON edit request identity"));
    }
    let text = request
        .json
        .as_deref()
        .ok_or_else(|| issue("Missing JSON edit"))?;
    if text.len() as u64 > MAX_FRAGMENT_BYTES / 2 {
        return Err(issue("JSON edit fragment exceeds 2 MiB"));
    }
    let old: BTreeMap<String, Box<RawValue>> = serde_json::from_str(&before).map_err(issue)?;
    // Check every object before serde's map conversion can collapse duplicate
    // keys, even when that object is not selected for source navigation.
    large_json::validate_fragment(text.as_bytes()).map_err(issue)?;
    let new: BTreeMap<String, Box<RawValue>> = serde_json::from_str(text).map_err(issue)?;
    if working_groups::source(&s.state, p, &s.parts[p].index.entries[n].id).is_some()
        && [
            "frame",
            "rotation",
            "isFlippedHorizontal",
            "isFlippedVertical",
        ]
        .iter()
        .any(|key| old.get(*key).map(|v| v.get()) != new.get(*key).map(|v| v.get()))
    {
        return Err(issue(
            "Edit the working-copy group placement through the canvas",
        ));
    }
    if old.keys().ne(new.keys()) {
        return Err(issue(
            "Edit existing properties here; select children separately",
        ));
    }
    let mut edits = Vec::new();
    // The object's record table is read once for every changed field.
    let mut record = None;
    for (key, value) in &new {
        if old[key].get() == value.get() {
            continue;
        }
        if matches!(key.as_str(), "id" | "do_objectID" | "_class") {
            return Err(issue(
                "JSON object identity/class cannot change in a property edit",
            ));
        }
        let record = match &mut record {
            Some(record) => record,
            slot => slot.insert(s.parts[p].index.entry(n, &s.directory)?),
        };
        let span = record.fields.iter().find(|f| &f.key == key).unwrap().value;
        edits.push((span, value.get().as_bytes().to_vec()));
    }
    if edits.is_empty() {
        return Ok(status(s));
    }
    let mut next = s.state.clone();
    edits.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
    for (span, value) in &edits {
        next.changes[p]
            .replace(*span, value.clone(), s.parts[p].base_bytes)
            .map_err(issue)?;
    }
    let mut index = adjusted_index(s, p, &next.changes[p], &edits, cancel)?;
    let mut renamed = false;
    if let Some(name) = new
        .get("name")
        .and_then(|v| serde_json::from_str::<String>(v.get()).ok())
    {
        let name: String = name.chars().take(160).collect();
        if index.entries[n].name != name {
            index.entries[n].name = name;
            renamed = true;
        }
    }
    if renamed {
        index.refresh_navigation();
    }
    commit(
        s,
        next,
        HistoryTransition::PushEdit,
        Some((p, index)),
        cancel,
    )
}
fn adjusted_index(
    s: &Session,
    p: usize,
    changes: &Changes,
    edits: &[(Span, Vec<u8>)],
    cancel: &AtomicBool,
) -> Result<DiskIndex> {
    let old = &s.parts[p].index;
    let root = old.entry(0, &s.directory)?;
    let introduces_root_children = edits.iter().any(|(span, bytes)| {
        root.fields.iter().any(|field| field.value == *span)
            && matches!(bytes.first(), Some(b'{') | Some(b'['))
    });
    if introduces_root_children {
        return rebuild_index(s, p, changes, cancel);
    }
    if edits.iter().any(|(span, _)| {
        old.entries
            .iter()
            .any(|e| e.span.start >= span.start && e.span.end <= span.end)
    }) {
        return rebuild_index(s, p, changes, cancel);
    }
    let mut index = old.clone();
    for (span, bytes) in edits {
        index.scalar_edit(*span, bytes)?
    }
    Ok(index)
}
#[cfg(test)]
thread_local! {
    static INDEX_REBUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
fn rebuild_index(
    s: &Session,
    p: usize,
    changes: &Changes,
    cancel: &AtomicBool,
) -> Result<DiskIndex> {
    #[cfg(test)]
    INDEX_REBUILDS.with(|count| count.set(count.get() + 1));
    let mut file = CheckedReader {
        inner: File::open(s.directory.join(&s.parts[p].file)).map_err(issue)?,
        cancel,
        progress: None,
    };
    let reader = changes
        .reader(&mut file, s.parts[p].base_bytes)
        .map_err(issue)?;
    DiskIndex::build(reader, s.max_expanded_bytes, &s.directory)
}

#[derive(Clone, Copy)]
pub(super) enum HistoryTransition {
    PushEdit,
    Undo,
    Redo,
}

enum HistoryRollback {
    PushEdit {
        evicted_undo: Vec<State>,
        previous_redo: Vec<State>,
    },
    Undo {
        popped_undo: Option<State>,
    },
    Redo {
        popped_redo: Option<State>,
    },
}

fn restore_edit_history(undo: &mut Vec<State>, mut evicted_undo: Vec<State>) -> State {
    // Eviction removes oldest entries first. If nothing remains, the last
    // eviction captured the original current state.
    let previous = undo
        .pop()
        .or_else(|| evicted_undo.pop())
        .expect("previous edit state was journaled");
    if !evicted_undo.is_empty() {
        evicted_undo.append(undo);
        *undo = evicted_undo;
    }
    previous
}

fn commit(
    s: &mut Session,
    mut next: State,
    transition: HistoryTransition,
    indices: impl IntoIterator<Item = (usize, DiskIndex)>,
    cancel: &AtomicBool,
) -> Result<Value> {
    working_groups::validate(&next.group_placements, s.parts.len())?;
    let source_json: u64 = s.parts.iter().map(|p| p.base_bytes).sum();
    let current_json = s
        .parts
        .iter()
        .enumerate()
        .try_fold(0u64, |sum, (p, part)| {
            next.changes[p]
                .output_bytes(part.base_bytes)
                .map(|n| sum + n)
        })
        .map_err(issue)?;
    if current_json
        > s.max_expanded_bytes
            .saturating_sub(s.expanded_bytes - source_json)
    {
        return Err(issue(
            "Total expanded JSON/assets exceed backing storage capacity after edit",
        ));
    }
    check_cancel(cancel).map_err(issue)?;
    let mut written = Vec::new();
    for (p, changes) in next.changes.iter_mut().enumerate() {
        let file_path = s.directory.join(&s.parts[p].file);
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(file_path)
            .map_err(save_io)?;
        let start = file.metadata().map_err(save_io)?.len();
        let additions = match changes.spill_to(&mut file) {
            Ok(additions) => additions,
            Err(error) => {
                // A torn append is not part of the published checkpoint.
                let _ = file.set_len(start);
                return Err(save_io(error));
            }
        };
        if !additions.is_empty() {
            if let Err(error) = file.sync_all() {
                let _ = file.set_len(start);
                return Err(save_io(error));
            }
            written.push((p, start, additions));
        }
    }
    if let Err(error) = check_cancel(cancel) {
        for (p, start, _) in &written {
            let _ = OpenOptions::new()
                .write(true)
                .open(s.directory.join(&s.parts[*p].file))
                .and_then(|f| f.set_len(*start));
        }
        return Err(issue(error));
    }
    for (p, _, additions) in &written {
        s.parts[*p].additions.extend(additions.iter().cloned());
    }
    // Transfer ownership between `s.state`, `s.undo`, and `s.redo` without cloning
    // up to 32 piece-table states, retaining only the moved items for atomic rollback.
    let previous = std::mem::replace(&mut s.state, next);
    let rollback = match transition {
        HistoryTransition::PushEdit => {
            s.undo.push(previous);
            let mut total_bytes: usize = s.undo.iter().map(State::retained_bytes).sum();
            let mut evicted_undo = Vec::new();
            while s.undo.len() > HISTORY_LIMIT || total_bytes > HISTORY_BYTES {
                let removed = s.undo.remove(0);
                total_bytes = total_bytes.saturating_sub(removed.retained_bytes());
                evicted_undo.push(removed);
            }
            let previous_redo = std::mem::take(&mut s.redo);
            HistoryRollback::PushEdit {
                evicted_undo,
                previous_redo,
            }
        }
        HistoryTransition::Undo => {
            let popped_undo = s.undo.pop();
            s.redo.push(previous);
            HistoryRollback::Undo { popped_undo }
        }
        HistoryTransition::Redo => {
            let popped_redo = s.redo.pop();
            s.undo.push(previous);
            HistoryRollback::Redo { popped_redo }
        }
    };
    s.revision += 1;
    let result = persist(s);
    if let Err(error) = result {
        match rollback {
            HistoryRollback::PushEdit {
                evicted_undo,
                previous_redo,
            } => {
                s.state = restore_edit_history(&mut s.undo, evicted_undo);
                s.redo = previous_redo;
            }
            HistoryRollback::Undo { popped_undo } => {
                let restored_state = s.redo.pop().expect("pushed redo state");
                if let Some(u) = popped_undo {
                    s.undo.push(u);
                }
                s.state = restored_state;
            }
            HistoryRollback::Redo { popped_redo } => {
                let restored_state = s.undo.pop().expect("pushed undo state");
                if let Some(r) = popped_redo {
                    s.redo.push(r);
                }
                s.state = restored_state;
            }
        }
        s.revision -= 1;
        for (p, start, additions) in &written {
            let retained = s.parts[*p].additions.len() - additions.len();
            s.parts[*p].additions.truncate(retained);
            let _ = OpenOptions::new()
                .write(true)
                .open(s.directory.join(&s.parts[*p].file))
                .and_then(|f| f.set_len(*start));
        }
        return Err(error);
    }
    if let Some(snapshot) = s.canvas_snapshot.as_mut() {
        // Only a successfully persisted revision invalidates this job. The
        // store itself remains available until its successor is published.
        snapshot.navigation.take();
    }
    s.recent_materials.clear();
    for (p, index) in indices {
        s.parts[p].index = index;
    }
    let mut value = status(s);
    if let Some(warning) = result.unwrap() {
        value["saveWarning"] = json!(warning);
    }
    Ok(value)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Checkpoint<'a> {
    version: u32,
    owner: &'a Owner,
    name: &'a str,
    format: &'a str,
    source_hash: &'a str,
    revision: u64,
    saved_revision: u64,
    expanded_bytes: u64,
    state: &'a State,
    undo: &'a [State],
    redo: &'a [State],
    additions: Vec<&'a [Addition]>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecoveryCheckpoint {
    version: u32,
    owner: Owner,
    name: String,
    format: String,
    source_hash: String,
    revision: u64,
    saved_revision: u64,
    expanded_bytes: u64,
    state: State,
    undo: Vec<State>,
    redo: Vec<State>,
    additions: Vec<Vec<Addition>>,
}
fn committed_journal(directory: &Path) -> bool {
    fs::symlink_metadata(directory.join("journal.json"))
        .ok()
        .is_some_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
}
fn session_directory_name(name: &str) -> bool {
    if name.starts_with("converted-") || name.starts_with("opening") {
        return false;
    }
    let Some((id, epoch)) = name.rsplit_once('-') else {
        return false;
    };
    identity(id) && epoch != "0" && epoch.bytes().all(|byte| byte.is_ascii_digit())
}
fn discard_unpublished_session_dirs(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !session_directory_name(name) {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() || !metadata.is_dir() || committed_journal(&path) {
            continue;
        }
        let _ = fs::remove_dir_all(&path);
    }
}
fn checkpoint_can_skip_copy(root: &Path, source_len: u64, previews: bool) -> bool {
    let Ok(entries) = fs::read_dir(root) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !kind.is_dir() || !committed_journal(&path) {
            continue;
        }
        let spool = fs::symlink_metadata(path.join("source"))
            .ok()
            .filter(|meta| meta.is_file() && !meta.file_type().is_symlink())
            .map(|meta| meta.len());
        let Some(spool) = spool else {
            continue;
        };
        if source_len > spool {
            continue;
        }
        let Ok(file) = File::open(path.join("journal.json")) else {
            continue;
        };
        let Ok(checkpoint) = serde_json::from_reader::<_, RecoveryCheckpoint>(file) else {
            continue;
        };
        let pristine = checkpoint.revision == 0
            && checkpoint.saved_revision == 0
            && checkpoint.undo.is_empty()
            && checkpoint.redo.is_empty();
        // Unedited Sketch previews still build a fresh index from a new copy.
        // Every other committed checkpoint can be reopened without that copy.
        if previews && pristine {
            continue;
        }
        return true;
    }
    false
}
#[cfg(test)]
fn recover(
    root: &Path,
    new_directory: &Path,
    source_hash: &str,
    source_limit: u64,
    cancel: &AtomicBool,
) -> Result<Option<Session>> {
    recover_with_opening(
        root,
        new_directory,
        source_hash,
        source_limit,
        cancel,
        || false,
    )
}
fn recover_with_opening(
    root: &Path,
    new_directory: &Path,
    source_hash: &str,
    source_limit: u64,
    cancel: &AtomicBool,
    mut on_pristine: impl FnMut() -> bool,
) -> Result<Option<Session>> {
    let mut candidates = Vec::new();
    for entry in fs::read_dir(root).map_err(issue)? {
        let entry = entry.map_err(issue)?;
        if entry.path() == new_directory || !entry.file_type().map_err(issue)?.is_dir() {
            continue;
        }
        let path = entry.path().join("journal.json");
        if let Ok(metadata) = fs::symlink_metadata(&path) {
            if metadata.is_file() && metadata.len() <= MAX_CHECKPOINT_BYTES {
                candidates.push((metadata.modified().ok(), entry.path()));
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, directory) in candidates {
        check_cancel(cancel).map_err(issue)?;
        // A crash after journal.next was synced, and before its rename, left
        // the newer checkpoint beside the last published journal. Adopt it
        // only when it validates; a partial next stays untouched.
        if let Some(session) =
            promote_synced_journal_next(&directory, source_hash, source_limit, cancel)?
        {
            return Ok(Some(session));
        }
        let checkpoint: RecoveryCheckpoint = match serde_json::from_reader(
            File::open(directory.join("journal.json")).map_err(issue)?,
        ) {
            Ok(v) => v,
            Err(_) => continue,
        };
        match load_checkpoint(
            &directory,
            checkpoint,
            source_hash,
            source_limit,
            cancel,
            &mut on_pristine,
        )? {
            CheckpointLoad::Ready(session) => return Ok(Some(session)),
            CheckpointLoad::Skip => continue,
            CheckpointLoad::Stop => return Ok(None),
        }
    }
    Ok(None)
}

enum CheckpointLoad {
    Ready(Session),
    Skip,
    Stop,
}

fn promote_synced_journal_next(
    directory: &Path,
    source_hash: &str,
    source_limit: u64,
    cancel: &AtomicBool,
) -> Result<Option<Session>> {
    let next_path = directory.join("journal.next");
    let published = directory.join("journal.json");
    let meta = match fs::symlink_metadata(&next_path) {
        Ok(meta)
            if meta.is_file()
                && !meta.file_type().is_symlink()
                && meta.len() > 0
                && meta.len() <= MAX_CHECKPOINT_BYTES =>
        {
            meta
        }
        _ => return Ok(None),
    };
    let _ = meta;
    let next_checkpoint: RecoveryCheckpoint = match fs::read(&next_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    {
        Some(checkpoint) => checkpoint,
        None => return Ok(None),
    };
    let current: RecoveryCheckpoint = match fs::read(&published)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    {
        Some(checkpoint) => checkpoint,
        None => return Ok(None),
    };
    if next_checkpoint.revision <= current.revision || next_checkpoint.source_hash != source_hash {
        return Ok(None);
    }
    let session = match load_checkpoint(
        directory,
        next_checkpoint,
        source_hash,
        source_limit,
        cancel,
        &mut || false,
    ) {
        Ok(CheckpointLoad::Ready(session)) => session,
        _ => return Ok(None),
    };
    // Rename is the publication. If it cannot replace the previous journal,
    // leave both files and reopen that journal below.
    if crate::storage::rename_with_retry(&next_path, &published).is_err() {
        return Ok(None);
    }
    let _ = crate::storage::sync_directory(directory);
    Ok(Some(session))
}

fn load_checkpoint(
    directory: &Path,
    checkpoint: RecoveryCheckpoint,
    source_hash: &str,
    source_limit: u64,
    cancel: &AtomicBool,
    on_pristine: &mut impl FnMut() -> bool,
) -> Result<CheckpointLoad> {
    if checkpoint.source_hash != source_hash {
        return Ok(CheckpointLoad::Skip);
    }
    if !matches!(checkpoint.version, 1 | 2)
        || checkpoint.expanded_bytes > source_limit
        || !identity(&checkpoint.owner.document_id)
        || !matches!(checkpoint.format.as_str(), "json" | "sketch")
        || checkpoint.undo.len() > HISTORY_LIMIT
        || checkpoint.redo.len() > HISTORY_LIMIT
    {
        return Err(issue("Retained large document checkpoint is invalid"));
    }
    for state in std::iter::once(&checkpoint.state)
        .chain(&checkpoint.undo)
        .chain(&checkpoint.redo)
    {
        working_groups::validate(&state.group_placements, state.changes.len())?;
        if checkpoint.version == 1 && !state.group_placements.is_empty() {
            return Err(issue(
                "Working-copy placement requires checkpoint version 2",
            ));
        }
    }
    if checkpoint.revision == 0
        && checkpoint.saved_revision == 0
        && checkpoint.undo.is_empty()
        && checkpoint.redo.is_empty()
        && checkpoint.state.group_placements.is_empty()
        && checkpoint.additions.iter().all(Vec::is_empty)
        && checkpoint.state.changes.iter().all(Changes::is_pristine)
        && on_pristine()
    {
        return Ok(CheckpointLoad::Stop);
    }
    let index_path = directory.join("index.json");
    let metadata = fs::symlink_metadata(&index_path).map_err(issue)?;
    if !metadata.is_file() || metadata.len() > source_limit {
        return Err(issue("Retained source index is invalid"));
    }
    let mut parts: Vec<Part> =
        serde_json::from_reader(BufReader::new(File::open(index_path).map_err(issue)?))
            .map_err(issue)?;
    if parts.len() != checkpoint.state.changes.len() || parts.len() != checkpoint.additions.len() {
        return Err(issue("Retained JSON part count mismatch"));
    }
    if checkpoint
        .undo
        .iter()
        .chain(&checkpoint.redo)
        .any(|state| state.changes.len() != parts.len())
    {
        return Err(issue("Retained history part count mismatch"));
    }
    let source_json = parts
        .iter()
        .try_fold(0u64, |bytes, part| bytes.checked_add(part.base_bytes))
        .filter(|bytes| *bytes <= checkpoint.expanded_bytes)
        .ok_or_else(|| issue("Retained source byte totals are invalid"))?;
    let current_json = parts
        .iter()
        .enumerate()
        .try_fold(0u64, |bytes, (p, part)| {
            checkpoint.state.changes[p]
                .output_bytes(part.base_bytes)
                .ok()
                .and_then(|size| bytes.checked_add(size))
        })
        .filter(|bytes| {
            *bytes <= source_limit.saturating_sub(checkpoint.expanded_bytes - source_json)
        })
        .ok_or_else(|| issue("Retained source changes exceed backing storage capacity"))?;
    let _ = current_json;
    let original = directory.join("source");
    if !fs::symlink_metadata(&original).map_err(issue)?.is_file() {
        return Err(issue("Retained original source is invalid"));
    }
    let original_bytes = if checkpoint.format == "json" {
        parts
            .first()
            .ok_or_else(|| issue("Retained JSON has no source part"))?
            .base_bytes
    } else {
        fs::metadata(&original).map_err(issue)?.len()
    };
    if hash_range(
        &original,
        Span {
            start: 0,
            end: original_bytes,
        },
        cancel,
    )
    .map_err(issue)?
        != checkpoint.source_hash
    {
        return Err(issue("Retained original source integrity check failed"));
    }
    use futureox_design_kernel::capacity::{REPRESENTATION_RESERVE, memory_budget_bytes};
    let mut recovery_index_bytes =
        MAX_CHECKPOINT_BYTES.min(memory_budget_bytes() / REPRESENTATION_RESERVE) as usize;
    let mut names = HashSet::new();
    for (p, part) in parts.iter_mut().enumerate() {
        if !safe_member(&part.name) || !names.insert(part.name.clone()) {
            return Err(issue("Retained source member identity is invalid"));
        }
        if part.file != "source"
            && !(part.file.starts_with("part-")
                && part.file[5..].bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(issue("Retained source part path is invalid"));
        }
        part.additions = checkpoint.additions[p].clone();
        let file = directory.join(&part.file);
        if !fs::symlink_metadata(&file).map_err(issue)?.is_file()
            || part.base_bytes > source_limit
            || hash_range(
                &file,
                Span {
                    start: 0,
                    end: part.base_bytes,
                },
                cancel,
            )
            .map_err(issue)?
                != part.hash
        {
            return Err(issue("Retained source part integrity check failed"));
        }
        for addition in &part.additions {
            if addition.span.end < addition.span.start
                || hash_range(&file, addition.span, cancel).map_err(issue)? != addition.sha256
            {
                return Err(issue("Retained JSON addition integrity check failed"));
            }
        }
        let open_part = || -> Result<_> {
            Ok(CheckedReader {
                inner: File::open(&file).map_err(issue)?,
                cancel,
                progress: None,
            })
        };
        let rebuild = |index_directory: &Path| {
            let mut reader = open_part()?;
            DiskIndex::build(
                checkpoint.state.changes[p]
                    .reader(&mut reader, part.base_bytes)
                    .map_err(issue)?,
                source_limit,
                index_directory,
            )
        };
        let disk_index = match rebuild(directory) {
            Err(error) if error.code == "SOURCE_STORAGE_FULL" => {
                DiskIndex::build_temporary(rebuild)
            }
            result => result,
        };
        part.index = match disk_index {
            Err(error) if error.code == "SOURCE_STORAGE_FULL" => {
                let mut part_reader = open_part()?;
                let reader = checkpoint.state.changes[p]
                    .reader(&mut part_reader, part.base_bytes)
                    .map_err(issue)?;
                DiskIndex::build_in_memory(reader, source_limit, &mut recovery_index_bytes)?
            }
            result => result?,
        };
    }
    let opening_temp = directory.join("opening-material.next");
    if fs::symlink_metadata(&opening_temp)
        .ok()
        .is_some_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
    {
        let _ = fs::remove_file(&opening_temp);
    }
    Ok(CheckpointLoad::Ready(Session {
        version: checkpoint.version,
        owner: checkpoint.owner,
        name: checkpoint.name,
        format: checkpoint.format,
        source_hash: checkpoint.source_hash,
        revision: checkpoint.revision,
        saved_revision: checkpoint.saved_revision,
        expanded_bytes: checkpoint.expanded_bytes,
        max_expanded_bytes: source_limit,
        parts,
        state: checkpoint.state,
        undo: checkpoint.undo,
        redo: checkpoint.redo,
        directory: directory.to_path_buf(),
        projection: None,
        scene: None,
        canvas_layout: None,
        canvas_snapshot: None,
        recent_materials: Default::default(),
        converted_windows: Mutex::default(),
        snapshot_account: Default::default(),
    }))
}
fn persist(s: &Session) -> Result<Option<&'static str>> {
    let metadata = Checkpoint {
        // Older readers reject this capability instead of silently dropping
        // independent authored transforms during recovery or rollback.
        version: if std::iter::once(&s.state)
            .chain(&s.undo)
            .chain(&s.redo)
            .any(|state| !state.group_placements.is_empty())
        {
            2
        } else {
            s.version
        },
        owner: &s.owner,
        name: &s.name,
        format: &s.format,
        source_hash: &s.source_hash,
        revision: s.revision,
        saved_revision: s.saved_revision,
        expanded_bytes: s.expanded_bytes,
        state: &s.state,
        undo: &s.undo,
        redo: &s.redo,
        additions: s.parts.iter().map(|p| p.additions.as_slice()).collect(),
    };
    // Reject oversize metadata before creating index.json or touching journal.next.
    // commit() may already have spilled source additions; its existing rollback
    // remains responsible for those. This is not a no-append transaction plan.
    // Serialize once inside the exact 16 MiB checkpoint guard; the same owned
    // bytes become the staged journal without a second JSON traversal.
    let mut encoded = Vec::new();
    serde_json::to_writer(&mut CheckpointWriter::new(&mut encoded), &metadata)
        .map_err(checkpoint_io)?;
    // Indexes are immutable and written once, rather than serialized on edits.
    let index_path = s.directory.join("index.json");
    if !index_path.exists() {
        let mut out = BufWriter::new(
            OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&index_path)
                .map_err(save_io)?,
        );
        serde_json::to_writer(&mut out, &s.parts).map_err(checkpoint_io)?;
        out.flush().map_err(save_io)?;
        out.get_ref().sync_all().map_err(save_io)?;
    }
    let temporary = s.directory.join("journal.next");
    let final_path = s.directory.join("journal.json");
    match fs::symlink_metadata(&temporary) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
            fs::remove_file(&temporary).map_err(save_io)?;
        }
        Ok(_) => {
            return Err(BackendError::new(
                "SOURCE_WRITE_FAILED",
                "Source working copy was not written because the staging path is not a regular file. The original file and the last consistent copy are unchanged",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(save_io(error)),
    }
    let mut staged_options = OpenOptions::new();
    staged_options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        staged_options.mode(0o600);
    }
    let staged = staged_options.open(&temporary).map_err(save_io)?;
    let result = (|| {
        let mut file = CheckpointWriter::new(BufWriter::new(staged));
        file.write_all(&encoded)
            .map_err(|error| checkpoint_io(serde_json::Error::io(error)))?;
        file.flush().map_err(save_io)?;
        file.get_ref().get_ref().sync_all().map_err(save_io)?;
        drop(file);
        crate::storage::rename_with_retry(&temporary, &final_path).map_err(save_io)
    })();
    if let Err(error) = result {
        // Recovery may adopt a complete next journal after a process exit.
        // A write that returned an error must not later appear committed.
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    // Rename is the commit point. Directory-sync failure remains a committed
    // warning, not an error that could roll the already-published state back.
    Ok(crate::storage::sync_directory(&s.directory)
        .err()
        .map(|_| "Local checkpoint published; directory synchronization was not confirmed"))
}

fn validate_directory(path: &Path, start: u64, count: usize) -> io::Result<()> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut records = 0usize;
    loop {
        let mut signature = [0u8; 4];
        file.read_exact(&mut signature)?;
        if signature == *b"PK\x05\x06" || signature == *b"PK\x06\x06" {
            break;
        }
        if signature != *b"PK\x01\x02" {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Unsupported ZIP directory record",
            ));
        }
        let mut header = [0u8; 42];
        file.read_exact(&mut header)?;
        let size = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as i64;
        file.seek(SeekFrom::Current(size(24) + size(26) + size(28)))?;
        records = records.checked_add(1).ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "ZIP record address overflow")
        })?;
        if records > count {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Ambiguous ZIP directory identity",
            ));
        }
    }
    if records != count {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Ambiguous ZIP directory identity",
        ));
    }
    Ok(())
}
struct ExportPart {
    name: String,
    file: String,
    hash: String,
    base_bytes: u64,
    additions: Vec<Addition>,
}
struct ExportSnapshot {
    owner: Owner,
    revision: u64,
    format: String,
    source_hash: String,
    directory: PathBuf,
    parts: Vec<ExportPart>,
    state: State,
    status: Value,
}
impl Sessions {
    fn export_snapshot(&self, request: Request, cancel: &AtomicBool) -> Result<Value> {
        let (snapshot, selection) = {
            let guard = self.current.read().map_err(issue)?;
            let s = guard
                .as_ref()
                .ok_or_else(|| issue("No large document is open"))?;
            if s.owner != request.owner || s.revision != request.expected_revision {
                return Err(issue("Stale or foreign large document revision"));
            }
            if !s.state.group_placements.is_empty() {
                return Err(issue(
                    "The working copy is saved, but Sketch cannot represent its group transforms losslessly; export an image or restore a rigid placement before Sketch export",
                ));
            }
            let selection = request
                .selection
                .as_ref()
                .map(|target| {
                    selection_export::Archive::capture(
                        s,
                        target,
                        request.request_id.as_deref(),
                        cancel,
                    )
                })
                .transpose()?;
            (
                ExportSnapshot {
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
                            additions: p.additions.clone(),
                        })
                        .collect(),
                    state: s.state.clone(),
                    status: status(s),
                },
                selection,
            )
        };
        let _progress = self.progress.begin(snapshot.owner.clone(), "validate");
        let warning = write_export(
            &snapshot,
            request,
            cancel,
            &self.progress,
            selection.as_ref(),
        )?;
        if selection.is_some() {
            return Ok(
                json!({"document":snapshot.status,"exported":true,"exportedRevision":snapshot.revision,"warning":warning}),
            );
        }
        let mut guard = self.current.write().map_err(issue)?;
        let mut output = snapshot.status;
        output["dirty"] = json!(false);
        let mut checkpoint_warning = None;
        if let Some(s) = guard.as_mut().filter(|s| s.owner == snapshot.owner) {
            s.saved_revision = snapshot.revision;
            checkpoint_warning = match persist(s) {
                Ok(w) => w,
                Err(_) => {
                    Some("Export was published, but the local session checkpoint was not updated")
                }
            };
            output = status(s);
        }
        Ok(
            json!({"document":output,"exported":true,"exportedRevision":snapshot.revision,"warning":warning.or(checkpoint_warning)}),
        )
    }
}
fn write_export(
    s: &ExportSnapshot,
    request: Request,
    cancel: &AtomicBool,
    progress: &Progress,
    selection: Option<&selection_export::Archive>,
) -> Result<Option<&'static str>> {
    let path = request
        .path
        .ok_or_else(|| issue("Missing export destination"))?;
    // A deep export directory takes the extended-length prefix before the
    // temporary file is created beside it.
    let path = crate::storage::normalize_long_path(&path);
    if !path.is_absolute()
        || path.exists()
        || path
            .extension()
            .and_then(|v| v.to_str())
            .is_none_or(|v| !v.eq_ignore_ascii_case(&s.format))
    {
        return Err(issue(
            "Choose a new file with the source extension; existing files are never overwritten",
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| issue("Invalid export directory"))?;
    let temporary = parent.join(format!(
        ".futureox-large-{}-{}.partial",
        s.owner.document_id, s.revision
    ));
    let output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)
        .map_err(issue)?;
    let result = (|| -> Result<()> {
        if hash_range(
            &s.directory.join("source"),
            Span {
                start: 0,
                end: if s.format == "json" {
                    s.parts[0].base_bytes
                } else {
                    File::open(s.directory.join("source"))
                        .map_err(issue)?
                        .metadata()
                        .map_err(issue)?
                        .len()
                },
            },
            cancel,
        )
        .map_err(issue)?
            != s.source_hash
        {
            return Err(issue("Retained source integrity check failed"));
        }
        for part in &s.parts {
            for addition in &part.additions {
                if hash_range(&s.directory.join(&part.file), addition.span, cancel)
                    .map_err(issue)?
                    != addition.sha256
                {
                    return Err(issue("Retained JSON addition integrity check failed"));
                }
            }
        }
        progress.phase(
            "export",
            s.parts
                .iter()
                .enumerate()
                .map(|(p, part)| {
                    s.state.changes[p]
                        .output_bytes(part.base_bytes)
                        .unwrap_or(0)
                })
                .sum(),
        );
        if let Some(subset) = selection {
            for p in &subset.source_parts {
                let part = &s.parts[*p];
                if hash_range(
                    &s.directory.join(&part.file),
                    Span {
                        start: 0,
                        end: part.base_bytes,
                    },
                    cancel,
                )
                .map_err(issue)?
                    != part.hash
                {
                    return Err(issue("Retained JSON part integrity check failed"));
                }
            }
            subset.write(output, &s.directory.join("source"), cancel)?;
        } else if s.format == "json" {
            let mut file = CheckedReader {
                inner: File::open(s.directory.join(&s.parts[0].file)).map_err(issue)?,
                cancel,
                progress: Some(progress),
            };
            let mut writer = BufWriter::new(output);
            s.state.changes[0]
                .export(&mut file, &mut writer, s.parts[0].base_bytes)
                .map_err(issue)?;
            writer.flush().map_err(issue)?;
            writer.get_ref().sync_all().map_err(issue)?;
        } else {
            let mut archive =
                zip::ZipArchive::new(File::open(s.directory.join("source")).map_err(issue)?)
                    .map_err(issue)?;
            let mut writer = zip::ZipWriter::new(output);
            for i in 0..archive.len() {
                check_cancel(cancel).map_err(issue)?;
                let entry = archive.by_index(i).map_err(issue)?;
                if let Some((p, part)) = s
                    .parts
                    .iter()
                    .enumerate()
                    .find(|(_, p)| p.name.as_bytes() == entry.name_raw())
                {
                    if hash_range(
                        &s.directory.join(&part.file),
                        Span {
                            start: 0,
                            end: part.base_bytes,
                        },
                        cancel,
                    )
                    .map_err(issue)?
                        != part.hash
                    {
                        return Err(issue("Retained JSON part integrity check failed"));
                    }
                    let bytes = s.state.changes[p]
                        .output_bytes(part.base_bytes)
                        .map_err(issue)?;
                    writer
                        .start_file(
                            &part.name,
                            zip::write::SimpleFileOptions::default()
                                .compression_method(zip::CompressionMethod::Deflated)
                                .large_file(bytes >= u32::MAX as u64),
                        )
                        .map_err(issue)?;
                    let mut file = CheckedReader {
                        inner: File::open(s.directory.join(&part.file)).map_err(issue)?,
                        cancel,
                        progress: Some(progress),
                    };
                    s.state.changes[p]
                        .export(&mut file, &mut writer, part.base_bytes)
                        .map_err(issue)?;
                } else {
                    writer.raw_copy_file(entry).map_err(issue)?;
                }
            }
            let file = writer.finish().map_err(issue)?;
            file.sync_all().map_err(issue)?;
        }
        check_cancel(cancel).map_err(issue)?;
        crate::storage::publish_new_file(&temporary, &path).map_err(issue)?;
        Ok(())
    })();
    let _ = fs::remove_file(&temporary);
    result?;
    let warning = crate::storage::sync_directory(parent)
        .err()
        .map(|_| "Export was published, but directory synchronization was not confirmed");
    Ok(warning)
}

#[cfg(test)]
mod tests {
    mod json_projection;
    // Keep the historical large-fixture size independent of host capacity.
    const MAX_EXPANDED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
    use super::*;
    use std::sync::atomic::AtomicUsize;
    #[test]
    fn cancelled_stream_copy_propagates_instead_of_retrying() {
        let cancel = AtomicBool::new(true);
        assert_ne!(
            check_cancel(&cancel).unwrap_err().kind(),
            io::ErrorKind::Interrupted
        );
        let mut reader = CheckedReader {
            inner: io::Cursor::new(b"source"),
            cancel: &cancel,
            progress: None,
        };
        assert!(
            io::copy(&mut reader, &mut Vec::new())
                .unwrap_err()
                .to_string()
                .contains("cancelled")
        );
    }
    #[test]
    fn source_archive_uses_storage_capacity_instead_of_entry_and_compression_quotas() {
        let f = Fixture::new();
        let path = f.root.join("many-members.sketch");
        let original = format!(
            "{{\"padding\":\"{}\",\"name\":\"retained\"}}",
            " ".repeat(2 * 1024 * 1024)
        );
        let long_name = format!("images/{}asset.bin", "segment/".repeat(200));
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        writer.start_file("document.json", options).unwrap();
        writer.write_all(original.as_bytes()).unwrap();
        writer.start_file("meta.json", options).unwrap();
        writer.write_all(br#"{"version":136}"#).unwrap();
        for i in 0..4097 {
            writer
                .start_file(format!("images/{i}.bin"), options)
                .unwrap();
        }
        writer.start_file(&long_name, options).unwrap();
        writer.write_all(b"exact").unwrap();
        writer.finish().unwrap();
        let mut archive = zip::ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let member = archive.by_name("document.json").unwrap();
        assert!(member.size() > 200 * member.compressed_size());
        drop(member);
        let opened = f.open(path.clone());
        let output = f.root.join("complete.sketch");
        call(&f, &opened, "large.export", json!({"path":output}));
        let mut result = zip::ZipArchive::new(File::open(output).unwrap()).unwrap();
        assert_eq!(result.len(), archive.len());
        let mut actual = String::new();
        result
            .by_name("document.json")
            .unwrap()
            .read_to_string(&mut actual)
            .unwrap();
        assert_eq!(actual, original);
        actual.clear();
        result
            .by_name(&long_name)
            .unwrap()
            .read_to_string(&mut actual)
            .unwrap();
        assert_eq!(actual, "exact");
        call(&f, &opened, "large.close", json!({}));
        let reopened = f.open(path);
        assert_eq!(reopened["indexedObjects"], opened["indexedObjects"]);
        assert_eq!(reopened["expandedBytes"], opened["expandedBytes"]);
    }
    #[test]
    fn scalar_to_container_edits_publish_the_same_index_as_reopen() {
        let f = Fixture::new();
        let path = f.root.join("structure.json");
        fs::write(
            &path,
            br#"{"extra":1,"schemaVersion":1,"pages":[],"nodes":{}}"#,
        )
        .unwrap();
        let status = f.open(path);
        let before_count = status["indexedObjects"].as_u64().unwrap();
        let read = call(&f, &status, "large.read", json!({"key":"0:0"}));
        let edited = read["json"]
            .as_str()
            .unwrap()
            .replace("\"extra\":1", "\"extra\":{\"name\":\"new child\"}");
        let next = call(
            &f,
            &status,
            "large.apply",
            json!({"key":"0:0","json":edited,"expectedHash":read["hash"],"requestId":"new-container"}),
        );
        assert_eq!(next["indexedObjects"], before_count + 1);
        assert_eq!(
            call(&f, &next, "large.children", json!({"query":"new child"}))["total"],
            1
        );
    }
    #[test]
    fn navigation_and_fragment_cache_follow_source_revision() {
        let f = Fixture::new();
        let path = f.root.join("cache.json");
        fs::write(
            &path,
            br#"{"schemaVersion":1,"pages":[],"nodes":{"a":{"id":"a","name":"child"}}}"#,
        )
        .unwrap();
        let status = f.open(path);
        let listing = call(&f, &status, "large.children", json!({"query":"child"}));
        assert_eq!(listing["total"], 1);
        let key = listing["items"][0]["key"].as_str().unwrap();
        let read = call(&f, &status, "large.read", json!({"key":key}));
        assert_eq!(read, call(&f, &status, "large.read", json!({"key":key})));
        assert_eq!(f.sessions.fragments.lock().unwrap().items.len(), 1);
        let changed = read["json"].as_str().unwrap().replace("child", "changed");
        let next = call(
            &f,
            &status,
            "large.apply",
            json!({"key":key,"json":changed,"expectedHash":read["hash"],"requestId":"cache-edit"}),
        );
        assert_eq!(
            call(&f, &next, "large.children", json!({"query":"changed"}))["total"],
            1
        );
        assert_eq!(
            call(&f, &next, "large.children", json!({"query":"child"}))["total"],
            0
        );
        assert!(
            call(&f, &next, "large.read", json!({"key":key}))["json"]
                .as_str()
                .unwrap()
                .contains("changed")
        );
        let undone = call(&f, &next, "large.undo", json!({}));
        assert_eq!(
            call(&f, &undone, "large.children", json!({"query":"child"}))["total"],
            1
        );
    }
    fn write_two_page_sketch(path: &Path) {
        let page = |id: &str, name: &str| {
            format!(
                r#"{{"_class":"page","do_objectID":"{id}","name":"page {name}","layers":[{{"_class":"rectangle","do_objectID":"{id}-layer","name":"{name} layer","frame":{{"x":0,"y":0,"width":10,"height":10}}}}]}}"#
            )
        };
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in [
            ("meta.json".to_string(), br#"{"version":136}"#.to_vec()),
            (
                "document.json".to_string(),
                br#"{"colorSpace":1,"pages":[]}"#.to_vec(),
            ),
            (
                "pages/first.json".into(),
                page("page-1", "first").into_bytes(),
            ),
            (
                "pages/second.json".into(),
                page("page-2", "second").into_bytes(),
            ),
        ] {
            zip.start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            zip.write_all(&bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    #[test]
    fn undo_rebuilds_only_parts_whose_pieces_changed() {
        let f = Fixture::new();
        let path = f.root.join("two-pages.sketch");
        write_two_page_sketch(&path);
        let status = f.open(path);
        let listing = call(
            &f,
            &status,
            "large.children",
            json!({"query":"second layer"}),
        );
        assert_eq!(listing["total"], 1, "both page parts are indexed");
        let key = listing["items"][0]["key"].as_str().unwrap();
        let read = call(&f, &status, "large.read", json!({"key":key}));
        let edited = read["json"]
            .as_str()
            .unwrap()
            .replace("second layer", "edited layer");
        let next = call(
            &f,
            &status,
            "large.apply",
            json!({"key":key,"json":edited,"expectedHash":read["hash"],"requestId":"two-part-edit"}),
        );
        INDEX_REBUILDS.with(|count| count.set(0));
        let undone = call(&f, &next, "large.undo", json!({}));
        assert_eq!(
            INDEX_REBUILDS.with(|count| count.get()),
            1,
            "the untouched page part keeps its pristine index"
        );
        assert_eq!(
            call(
                &f,
                &undone,
                "large.children",
                json!({"query":"second layer"})
            )["total"],
            1
        );
        assert_eq!(
            call(
                &f,
                &undone,
                "large.children",
                json!({"query":"edited layer"})
            )["total"],
            0
        );
        assert_eq!(
            call(
                &f,
                &undone,
                "large.children",
                json!({"query":"first layer"})
            )["total"],
            1
        );
        INDEX_REBUILDS.with(|count| count.set(0));
        let redone = call(&f, &undone, "large.redo", json!({}));
        assert_eq!(INDEX_REBUILDS.with(|count| count.get()), 1);
        assert_eq!(
            call(
                &f,
                &redone,
                "large.children",
                json!({"query":"edited layer"})
            )["total"],
            1
        );
        assert_eq!(
            call(
                &f,
                &redone,
                "large.children",
                json!({"query":"first layer"})
            )["total"],
            1
        );
    }
    #[test]
    fn undo_rebuilds_a_part_whose_installed_index_left_the_pristine_extent() {
        let f = Fixture::new();
        let path = f.root.join("stale-index.json");
        fs::write(
            &path,
            br#"{"schemaVersion":1,"pages":[],"nodes":{"a":{"id":"a","name":"child"}}}"#,
        )
        .unwrap();
        let status = f.open(path);
        // Undo to the state already installed: the skip needs a pristine index,
        // so a part whose index extent no longer matches its source is rebuilt.
        {
            let mut slot = f.sessions.current.write().unwrap();
            let s = slot.as_mut().unwrap();
            assert_eq!(s.parts[0].index.bytes, s.parts[0].base_bytes);
            s.parts[0].index.bytes += 1;
            s.undo.push(s.state.clone());
        }
        INDEX_REBUILDS.with(|count| count.set(0));
        let undone = call(&f, &status, "large.undo", json!({}));
        assert_eq!(INDEX_REBUILDS.with(|count| count.get()), 1);
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        assert_eq!(s.parts[0].index.bytes, s.parts[0].base_bytes);
        drop(slot);
        assert_eq!(
            call(&f, &undone, "large.children", json!({"query":"child"}))["total"],
            1
        );
    }
    #[test]
    fn search_matches_long_names_insensitively_to_case() {
        let f = Fixture::new();
        let path = f.root.join("long-names.json");
        let long = "İstanbul Çok Uzun Katman Adı 🙂 With Mixed Case";
        fs::write(
            &path,
            json!({"schemaVersion":1,"pages":[],"nodes":{"a":{"id":"a","name":long}}}).to_string(),
        )
        .unwrap();
        let status = f.open(path);
        for (query, expected) in [
            // Rust lowercases İ to i plus a combining dot, so ASCII "istanbul"
            // does not match this name; İSTANBUL lowercases to the same bytes.
            ("istanbul", false),
            ("İSTANBUL", true),
            ("katman adı", true),
            ("🙂 with", true),
            ("WARM", false),
        ] {
            let total = call(&f, &status, "large.children", json!({"query":query}))["total"]
                .as_u64()
                .unwrap();
            assert_eq!(total, u64::from(expected), "query {query}");
        }
    }
    struct Fixture {
        root: PathBuf,
        sessions: Sessions,
    }
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let root = std::env::temp_dir().join(format!(
                "futureox-large-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let sessions = Sessions::new(root.join("cache"));
            Self { root, sessions }
        }
        fn open(&self, path: PathBuf) -> Value {
            static EPOCH: AtomicUsize = AtomicUsize::new(1);
            let epoch = EPOCH.fetch_add(1, Ordering::Relaxed) as u64;
            self.sessions
                .open(
                    Open {
                        opening_preview: false,
                        path,
                        document_id: "test-document".into(),
                        session_epoch: epoch,
                    },
                    &AtomicBool::new(false),
                )
                .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    fn request(status: &Value, extra: Value) -> Request {
        let mut value = json!({"owner":status["owner"],"expectedRevision":status["revision"]});
        value
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }
    fn call(f: &Fixture, status: &Value, method: &str, extra: Value) -> Value {
        f.sessions
            .dispatch(method, request(status, extra), &AtomicBool::new(false))
            .unwrap()
    }
    fn equal_outside(before: &Path, after: &Path, edited: Span) {
        let mut before = File::open(before).unwrap();
        let mut after = File::open(after).unwrap();
        let mut a = [0u8; 65536];
        let mut b = [0u8; 65536];
        let mut at = 0u64;
        loop {
            let n = before.read(&mut a).unwrap();
            if n == 0 {
                assert_eq!(after.read(&mut b).unwrap(), 0);
                break;
            }
            after.read_exact(&mut b[..n]).unwrap();
            let left = (edited.start.clamp(at, at + n as u64) - at) as usize;
            let right = (edited.end.clamp(at, at + n as u64) - at) as usize;
            assert!(a[..left] == b[..left], "Unchanged prefix chunk at {at}");
            assert!(a[right..n] == b[right..n], "Unchanged suffix chunk at {at}");
            at += n as u64;
        }
    }
    fn field_span(f: &Fixture, key: &str, name: &str) -> Span {
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let (p, n) = location(s, Some(key)).unwrap();
        s.parts[p]
            .index
            .entry(n, &s.directory)
            .unwrap()
            .fields
            .into_iter()
            .find(|field| field.key == name)
            .unwrap()
            .value
    }
    #[test]
    fn rejects_non_design_json_and_symlinks_on_open() {
        let f = Fixture::new();
        for (name, bytes) in [
            ("design-agent-providers.json", br#"{"providers":[{"id":"openai","apiKey":"sk-DUMMY-EXFIL-TOKEN-999"}],"active":"openai"}"#.as_slice()),
            ("mcp.json", br#"{"mcpServers":{"srv":{"command":"node"}}}"#.as_slice()),
            ("docker-config.json", br#"{"auths":{"https://index.docker.io/v1/":{"auth":"secret"}}}"#.as_slice()),
            ("bad-schema.json", br#"{"schemaVersion":"1","pages":[],"nodes":{}}"#.as_slice()),
            ("bad-pages.json", br#"{"schemaVersion":1,"pages":{},"nodes":{}}"#.as_slice()),
            ("bad-nodes.json", br#"{"schemaVersion":1,"pages":[],"nodes":[]}"#.as_slice()),
        ] {
            let path = f.root.join(name);
            fs::write(&path, bytes).unwrap();
            let err = f.sessions.open(
                Open {
                    opening_preview: false,
                    path,
                    document_id: format!("reject-{}", name.trim_end_matches(".json")),
                    session_epoch: 1,
                },
                &AtomicBool::new(false),
            ).unwrap_err();
            assert_eq!(err.code, "LARGE_DOCUMENT_ERROR", "expected rejection for {name}");
            assert!(err.message.contains("design document"), "unexpected error for {name}: {}", err.message);
            assert!(f.sessions.current.write().unwrap().is_none());
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let valid_dir = f.root.join("real-dir");
            fs::create_dir(&valid_dir).unwrap();
            let valid_json = valid_dir.join("design.json");
            fs::write(&valid_json, br#"{"schemaVersion":1,"pages":[],"nodes":{}}"#).unwrap();

            // Leaf symlink must be rejected.
            let leaf_link = f.root.join("leaf-link.json");
            symlink(&valid_json, &leaf_link).unwrap();
            let leaf_err = f
                .sessions
                .open(
                    Open {
                        opening_preview: false,
                        path: leaf_link,
                        document_id: "leaf-symlink".into(),
                        session_epoch: 2,
                    },
                    &AtomicBool::new(false),
                )
                .unwrap_err();
            assert_eq!(leaf_err.code, "LARGE_DOCUMENT_ERROR");

            // Ancestor directory symlink must be rejected.
            let dir_link = f.root.join("dir-link");
            symlink(&valid_dir, &dir_link).unwrap();
            let anc_err = f
                .sessions
                .open(
                    Open {
                        opening_preview: false,
                        path: dir_link.join("design.json"),
                        document_id: "ancestor-symlink".into(),
                        session_epoch: 3,
                    },
                    &AtomicBool::new(false),
                )
                .unwrap_err();
            assert_eq!(anc_err.code, "LARGE_DOCUMENT_ERROR");
        }
    }
    #[test]
    fn property_edits_history_and_full_export_preserve_unloaded_bytes() {
        let f = Fixture::new();
        let path = f.root.join("source.json");
        let source=br#"{"edit":{"name":"before","n":-0.0},"unknown":1844674407370955161600000,"payload":[1,{"untouched":true}],"schemaVersion":1,"pages":[],"nodes":{}}"#;
        fs::write(&path, source).unwrap();
        let status = f.open(path.clone());
        let read = call(&f, &status, "large.read", json!({"key":"0:1"}));
        let changed = read["json"]
            .as_str()
            .unwrap()
            .replace("before", "after-longer");
        let status = call(
            &f,
            &status,
            "large.apply",
            json!({"key":"0:1","json":changed,"expectedHash":read["hash"],"requestId":"edit-1"}),
        );
        let status = call(&f, &status, "large.undo", json!({}));
        let status = call(&f, &status, "large.redo", json!({}));
        let output = f.root.join("output.json");
        call(&f, &status, "large.export", json!({"path":output}));
        assert_eq!(
            fs::read(&output).unwrap(),
            String::from_utf8(source.to_vec())
                .unwrap()
                .replace("before", "after-longer")
                .as_bytes()
        );
        assert_eq!(fs::read(path).unwrap(), source);
        assert!(
            f.sessions
                .dispatch(
                    "large.apply",
                    request(
                        &status,
                        json!({"key":"0:1","json":"{}","expectedHash":"bad","requestId":"edit-2"})
                    ),
                    &AtomicBool::new(false)
                )
                .is_err()
        );
    }
    #[test]
    fn invalid_duplicate_keys_stale_revision_and_cancellation_are_atomic() {
        let f = Fixture::new();
        let path = f.root.join("source.json");
        fs::write(
            &path,
            br#"{"name":"before","schemaVersion":1,"pages":[],"nodes":{}}"#,
        )
        .unwrap();
        let status = f.open(path);
        let read = call(&f, &status, "large.read", json!({"key":"0:0"}));
        for data in [
            r#"{"name":"a","name":"b"}"#,
            r#"{"name":NaN}"#,
            r#"{"id":"injected"}"#,
        ] {
            assert!(f.sessions.dispatch("large.apply",request(&status,json!({"key":"0:0","json":data,"expectedHash":read["hash"],"requestId":"bad"})),&AtomicBool::new(false)).is_err());
            assert_eq!(call(&f, &status, "large.status", json!({}))["revision"], 0);
        }
        assert!(f.sessions.dispatch("large.apply",request(&status,json!({"key":"0:0","json":r#"{"name":"after"}"#,"expectedHash":read["hash"],"requestId":"cancel"})),&AtomicBool::new(true)).is_err());
        let mut stale = request(&status, json!({}));
        stale.expected_revision = 99;
        assert!(
            f.sessions
                .dispatch("large.undo", stale, &AtomicBool::new(false))
                .is_err()
        );
        assert_eq!(call(&f, &status, "large.status", json!({}))["revision"], 0);
    }
    #[test]
    fn corrupted_retained_source_cannot_publish_export() {
        let f = Fixture::new();
        let path = f.root.join("source.json");
        fs::write(
            &path,
            br#"{"name":"before","schemaVersion":1,"pages":[],"nodes":{}}"#,
        )
        .unwrap();
        let status = f.open(path);
        let directory = f
            .sessions
            .current
            .write()
            .unwrap()
            .as_ref()
            .unwrap()
            .directory
            .clone();
        fs::write(directory.join("source"), br#"{"name":"forged"}"#).unwrap();
        let output = f.root.join("output.json");
        assert!(
            f.sessions
                .dispatch(
                    "large.export",
                    request(&status, json!({"path":output})),
                    &AtomicBool::new(false)
                )
                .is_err()
        );
        assert!(!output.exists());
    }
    #[test]
    fn durable_edits_recover_after_backend_recreation() {
        let f = Fixture::new();
        let path = f.root.join("source.json");
        fs::write(
            &path,
            br#"{"name":"before","unknown":-0.0,"schemaVersion":1,"pages":[],"nodes":{}}"#,
        )
        .unwrap();
        let status = f.open(path.clone());
        let read = call(&f, &status, "large.read", json!({"key":"0:0"}));
        let status = call(
            &f,
            &status,
            "large.apply",
            json!({"key":"0:0","json":read["json"].as_str().unwrap().replace("before","recovered"),"expectedHash":read["hash"],"requestId":"recover-edit"}),
        );
        call(&f, &status, "large.close", json!({}));
        let sessions = Sessions::new(f.root.join("cache"));
        let status = sessions
            .open(
                Open {
                    opening_preview: false,
                    path,
                    document_id: "fresh-owner".into(),
                    session_epoch: 2,
                },
                &AtomicBool::new(false),
            )
            .unwrap();
        assert_eq!(status["revision"], 1);
        assert_eq!(status["owner"]["documentId"], "fresh-owner");
        let read = sessions
            .dispatch(
                "large.read",
                request(&status, json!({"key":"0:0"})),
                &AtomicBool::new(false),
            )
            .unwrap();
        assert!(read["json"].as_str().unwrap().contains("recovered"));
        assert!(read["json"].as_str().unwrap().contains("-0.0"));
    }
    #[test]
    fn ordinary_scene_working_set_uses_shared_admission_and_preserves_unknown_source_fields() {
        let f = Fixture::new();
        let id = "20000000-0000-4000-8000-000000000001";
        let node = futureox_design_kernel::facet::sample_node(id, "rectangle");
        let mut value = json!({"schemaVersion":1,"id":"20000000-0000-4000-8000-000000000002","name":"source","pages":[{"id":"20000000-0000-4000-8000-000000000003","name":"Page","children":[id],"background":"#ffffff"}],"nodes":{(id):node},"cold":-0.0});
        value["nodes"][id]["unknown"] = json!("untouched");
        let path = f.root.join("scene.json");
        fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        let status = f.open(path);
        let key = {
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            format!(
                "0:{}",
                s.parts[0]
                    .index
                    .entries
                    .iter()
                    .position(|e| e.id == id)
                    .unwrap()
            )
        };
        let projected = call(
            &f,
            &status,
            "large.project",
            json!({"key":key,"workingDocumentId":"20000000-0000-4000-8000-000000000099"}),
        );
        let mut document: futureox_design_kernel::scene::Document =
            serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
        document.nodes.get_mut(id).unwrap().name = "canvas-edit".into();
        document.validate().unwrap();
        let status = call(
            &f,
            &status,
            "large.commitCanvas",
            json!({"key":key,"json":serde_json::to_string(&document).unwrap(),"requestId":"scene-edit"}),
        );
        let output = f.root.join("scene-edited.json");
        call(&f, &status, "large.export", json!({"path":output}));
        let text = fs::read_to_string(output).unwrap();
        assert!(text.contains("canvas-edit"));
        assert!(text.contains("untouched"));
        assert!(text.contains("-0.0"));
    }
    #[test]
    #[ignore = "explicit local 5 GiB disk/index/edit/export acceptance; writes about 15 GiB temporarily"]
    fn actual_five_gib_json_edits_exports_and_refuses_storage_overflow() {
        const SOURCE_BYTES: u64 = 5 * 1024 * 1024 * 1024;
        let f = Fixture::new();
        let path = f.root.join("five-gib.json");
        let head = json_projection::padded_head();
        let tail = b"\"}";
        let mut file = BufWriter::new(File::create(&path).unwrap());
        file.write_all(&head).unwrap();
        let bytes = [b'x'; 1024 * 1024];
        let mut remaining = SOURCE_BYTES - head.len() as u64 - tail.len() as u64;
        while remaining > 0 {
            let count = remaining.min(bytes.len() as u64) as usize;
            file.write_all(&bytes[..count]).unwrap();
            remaining -= count as u64;
        }
        file.write_all(tail).unwrap();
        file.flush().unwrap();
        file.get_ref().sync_all().unwrap();
        drop(file);
        assert_eq!(fs::metadata(&path).unwrap().len(), 5_368_709_120);
        let status = f.open(path.clone());
        assert_eq!(status["expandedBytes"], 5_368_709_120u64);
        let (status, name_span) = json_projection::edit_padded_source(&f, &status);
        let output = f.root.join("exported.json");
        call(&f, &status, "large.export", json!({"path":output}));
        assert_eq!(fs::metadata(&output).unwrap().len(), SOURCE_BYTES);
        equal_outside(&path, &output, name_span);
        let mut input = File::open(&output).unwrap();
        let mut prefix = vec![0u8; head.len()];
        input.read_exact(&mut prefix).unwrap();
        assert!(String::from_utf8_lossy(&prefix).contains("after!"));
        assert!(String::from_utf8_lossy(&prefix).contains("-0.0"));
        let index = large_json::index(File::open(&output).unwrap(), SOURCE_BYTES).unwrap();
        assert_eq!(index.bytes, SOURCE_BYTES);
        let over = f.root.join("over.json");
        File::create(&over)
            .unwrap()
            .set_len(capacity::source_limit(&f.root).unwrap() + 1)
            .unwrap();
        let sessions = Sessions::new(f.root.join("over-cache"));
        assert!(
            sessions
                .open(
                    Open {
                        opening_preview: false,
                        path: over,
                        document_id: "over".into(),
                        session_epoch: 1
                    },
                    &AtomicBool::new(false)
                )
                .unwrap_err()
                .message
                .contains("storage capacity")
        );
        println!(
            "5GiB source accepted, edited and exported; actual backing-volume capacity +1 byte rejected before copy"
        );
    }
    #[test]
    #[ignore = "explicit 4 GiB structured JSON acceptance from repeated real page data, not a single-string-only probe"]
    fn actual_four_gib_structured_json_indexes_and_exports_with_bounded_memory() {
        let source = PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").expect("Set the user-owned Sketch input"),
        );
        let f = Fixture::new();
        let path = f.root.join("four-gib-structured.json");
        let mut archive = zip::ZipArchive::new(File::open(source).unwrap()).unwrap();
        let pages: Vec<String> = archive
            .file_names_raw()
            .filter(|name| name.starts_with(b"pages/") && name.ends_with(b".json"))
            .map(|name| String::from_utf8_lossy(name).into_owned())
            .collect();
        let mut output = BufWriter::new(File::create(&path).unwrap());
        let mut written = 0u64;
        let head = br#"{"schemaVersion":1,"nodes":{},"pages":["#;
        output.write_all(head).unwrap();
        written += head.len() as u64;
        let mut count = 0;
        for _ in 0..5 {
            for page in &pages {
                if count > 0 {
                    output.write_all(b",").unwrap();
                    written += 1;
                }
                written += io::copy(&mut archive.by_name(page).unwrap(), &mut output).unwrap();
                count += 1;
            }
        }
        let middle = br#"],"edit":{"name":"before","n":-0.0},"padding":""#;
        output.write_all(middle).unwrap();
        written += middle.len() as u64;
        let tail = b"\"}";
        assert!(written + (tail.len() as u64) < MAX_EXPANDED_BYTES);
        let mut remaining = MAX_EXPANDED_BYTES - written - tail.len() as u64;
        let bytes = [b'x'; 1024 * 1024];
        while remaining > 0 {
            let n = remaining.min(bytes.len() as u64) as usize;
            output.write_all(&bytes[..n]).unwrap();
            remaining -= n as u64;
        }
        output.write_all(tail).unwrap();
        output.flush().unwrap();
        output.get_ref().sync_all().unwrap();
        drop(output);
        let status = f.open(path.clone());
        assert_eq!(status["expandedBytes"], MAX_EXPANDED_BYTES);
        assert!(status["indexedObjects"].as_u64().unwrap() > 500_000);
        let key = {
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            format!(
                "0:{}",
                s.parts[0]
                    .index
                    .entries
                    .iter()
                    .position(|e| e.name == "before" && e.kind == "object")
                    .unwrap()
            )
        };
        let read = call(&f, &status, "large.read", json!({"key":key}));
        let name_span = field_span(&f, &key, "name");
        let status = call(
            &f,
            &status,
            "large.apply",
            json!({"key":key,"json":read["json"].as_str().unwrap().replace("before","after!"),"expectedHash":read["hash"],"requestId":"structured-edit"}),
        );
        let target = f.root.join("structured-edited.json");
        call(&f, &status, "large.export", json!({"path":target}));
        assert_eq!(fs::metadata(&target).unwrap().len(), MAX_EXPANDED_BYTES);
        equal_outside(&path, &target, name_span);
        let summary = large_json::scan(
            File::open(target).unwrap(),
            MAX_EXPANDED_BYTES,
            |_, entry| {
                if entry.name == "after!" {
                    println!("structured edited object validated");
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(summary.bytes, MAX_EXPANDED_BYTES);
        assert!(summary.entries > 500_000);
        println!(
            "structured 4GiB acceptance: {} indexed objects; five copies of original page JSON including about ten million curve points; exact 4294967296-byte export",
            summary.entries
        );
    }
    #[test]
    fn scene_layout_can_be_saved_removed_and_saved_again_without_losing_source_members() {
        let f = Fixture::new();
        let input = f.root.join("layout.sketch");
        let page = json!({"_class":"page","do_objectID":"p","name":"Page","layers":[{"_class":"artboard","do_objectID":"n","name":"Layout target","frame":{"width":200,"height":120},"unknown":{"keep":[1,2,3]},"layers":[]}]});
        let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
        for (name, value) in [
            ("meta.json", json!({"version":136})),
            ("document.json", json!({"pages":[{"_ref":"pages/p"}]})),
            ("pages/p.json", page.clone()),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
        }
        zip.finish().unwrap();
        let opened = f.open(input);
        let rows = call(
            &f,
            &opened,
            "large.children",
            json!({"query":"Layout target"}),
        );
        let key = rows["items"][0]["key"].as_str().unwrap();
        call(&f, &opened, "large.scene", json!({"key":key}));
        let with_layout = call(
            &f,
            &opened,
            "large.sceneCommit",
            json!({"key":key,"json":json!({"n":{"patch":{"layout":{"mode":"vertical","gap":12,"padding":[16,16,16,16]}}}}).to_string(),"requestId":"layout-add"}),
        );
        let without = call(
            &f,
            &with_layout,
            "large.sceneCommit",
            json!({"key":key,"json":json!({"n":{"patch":{"layout":null}}}).to_string(),"requestId":"layout-remove"}),
        );
        let read = call(&f, &without, "large.read", json!({"key":key}));
        let node: Value = serde_json::from_str(read["json"].as_str().unwrap()).unwrap();
        assert_eq!(node["unknown"], page["layers"][0]["unknown"]);
        let output = f.root.join("layout-removed.sketch");
        call(&f, &without, "large.export", json!({"path":output}));
        let mut archive = zip::ZipArchive::new(File::open(output).unwrap()).unwrap();
        assert_eq!(archive.len(), 3);
        let mut bytes = Vec::new();
        archive
            .by_name("pages/p.json")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let final_page: Value = serde_json::from_slice(&bytes).unwrap();
        // Native Sketch groupLayout represents unwrapped default-aligned stacks
        // without injecting kernel userInfo. Removing layout restores the exact
        // authored layer while retaining opaque source fields, and re-adding
        // layout saves cleanly again.
        assert_eq!(final_page, page);
        let undo = call(
            &f,
            &without,
            "large.undo",
            json!({"requestId":"undo-remove"}),
        );
        let redo = call(&f, &undo, "large.redo", json!({"requestId":"redo-remove"}));
        let read = call(&f, &redo, "large.read", json!({"key":key}));
        assert_eq!(
            serde_json::from_str::<Value>(read["json"].as_str().unwrap()).unwrap(),
            node
        );
        call(&f, &redo, "large.scene", json!({"key":key}));
        let saved_again = call(
            &f,
            &redo,
            "large.sceneCommit",
            json!({"key":key,"json":json!({"n":{"patch":{"layout":{"mode":"vertical","gap":8,"padding":[4,4,4,4]}}}}).to_string(),"requestId":"layout-add-again"}),
        );
        let output_again = f.root.join("layout-readded.sketch");
        call(
            &f,
            &saved_again,
            "large.export",
            json!({"path":output_again}),
        );
        let mut archive_again = zip::ZipArchive::new(File::open(output_again).unwrap()).unwrap();
        assert_eq!(archive_again.len(), 3);
        let mut bytes_again = Vec::new();
        archive_again
            .by_name("pages/p.json")
            .unwrap()
            .read_to_end(&mut bytes_again)
            .unwrap();
        let readded_page: Value = serde_json::from_slice(&bytes_again).unwrap();
        assert_eq!(
            readded_page["layers"][0]["unknown"],
            page["layers"][0]["unknown"]
        );
    }
    #[test]
    fn scene_scale_updates_only_frame_when_source_points_exceed_fragment_budget() {
        let f = Fixture::new();
        let input = f.root.join("dense.sketch");
        let points=(0..10001).map(|i|{let a=i as f64*std::f64::consts::TAU/10001.;json!({"_class":"curvePoint","point":format!("{{{}, {}}}",0.5+0.4*a.cos(),0.5+0.4*a.sin()),"hasCurveFrom":false,"hasCurveTo":false,"private":-0.0,"opaque":"x".repeat(256)})}).collect::<Vec<_>>();
        let page = json!({"_class":"page","do_objectID":"p","name":"Page","layers":[{"_class":"shapePath","do_objectID":"n","name":"Large path","isClosed":true,"frame":{"width":20,"height":10},"points":points}]});
        let original = serde_json::to_vec(&page).unwrap();
        assert!(original.len() > 2 * 1024 * 1024);
        let mut zip = zip::ZipWriter::new(File::create(&input).unwrap());
        for (name, bytes) in [
            ("meta.json", br#"{"version":136}"#.to_vec()),
            (
                "document.json",
                br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
            ),
            ("pages/p.json", original.clone()),
        ] {
            zip.start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            zip.write_all(&bytes).unwrap();
        }
        zip.finish().unwrap();
        let opened = f.open(input);
        let rows = call(&f, &opened, "large.children", json!({"query":"Large path"}));
        let key = rows["items"][0]["key"].as_str().unwrap();
        call(&f, &opened, "large.scene", json!({"key":key}));
        let changed = call(
            &f,
            &opened,
            "large.sceneCommit",
            json!({"key":key,"json":json!({"n":{"patch":{"width":40},"geometryScale":[2,1]}}).to_string(),"requestId":"scale"}),
        );
        let read = call(&f, &changed, "large.read", json!({"key":key}));
        assert!(
            read["omittedFields"]
                .as_array()
                .unwrap()
                .contains(&json!("points"))
        );
        assert_eq!(serde_json::from_str::<Value>(read["json"].as_str().unwrap()).unwrap()["frame"]["width"].as_f64(),Some(40.));
        let output = f.root.join("edited.sketch");
        call(&f, &changed, "large.export", json!({"path":output}));
        let mut archive = zip::ZipArchive::new(File::open(output).unwrap()).unwrap();
        let mut bytes = Vec::new();
        archive
            .by_name("pages/p.json")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let before: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(&original).unwrap();
        let after: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(&bytes).unwrap();
        let before: Vec<BTreeMap<String, Box<RawValue>>> =
            serde_json::from_str(before["layers"].get()).unwrap();
        let after: Vec<BTreeMap<String, Box<RawValue>>> =
            serde_json::from_str(after["layers"].get()).unwrap();
        assert_eq!(before[0]["points"].get(), after[0]["points"].get());
        let bad = request(
            &changed,
            json!({"key":key,"json":json!({"n":{"patch":{"width":80},"geometryScale":[3,1]}}).to_string(),"requestId":"bad-scale"}),
        );
        assert!(
            f.sessions
                .dispatch("large.sceneCommit", bad, &AtomicBool::new(false))
                .is_err()
        );
        assert_eq!(
            call(&f, &changed, "large.status", json!({}))["revision"],
            changed["revision"]
        );
    }
    #[test]
    #[ignore = "real complete source page, property commit and full export"]
    fn actual_topology_complete_controls_page() {
        let f = Fixture::new();
        let source = PathBuf::from(std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap());
        let opened = f.open(source.clone());
        let key = {
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            let p = s
                .parts
                .iter()
                .position(|p| {
                    p.index
                        .entries
                        .first()
                        .is_some_and(|e| e.kind == "page" && e.name == "控件")
                })
                .unwrap();
            format!("{p}:0")
        };
        let loaded = call(&f, &opened, "large.scene", json!({"key":key}));
        assert!(loaded["nodes"].as_u64().unwrap() >= 700);
        let mut json_bytes = Vec::new();
        while json_bytes.len() < loaded["bytes"].as_u64().unwrap() as usize {
            let chunk = call(
                &f,
                &opened,
                "large.sceneRead",
                json!({"key":key,"offset":json_bytes.len()}),
            );
            use base64::Engine;
            json_bytes.extend(
                base64::engine::general_purpose::STANDARD
                    .decode(chunk["data"].as_str().unwrap())
                    .unwrap(),
            );
        }
        assert_eq!(crate::hash(&json_bytes), loaded["hash"].as_str().unwrap());
        let mut doc: futureox_design_kernel::scene::Document =
            serde_json::from_slice(&json_bytes).unwrap();
        assert_eq!(doc.pages[0].children.len(), 42);
        if let Ok(path) = std::env::var("CORE_PAGE_SCENE_OUTPUT") {
            fs::write(path, &json_bytes).unwrap();
        }
        let node = doc
            .nodes
            .values_mut()
            .find(|n| n.kind == "rectangle" && n.component.is_none())
            .unwrap();
        let id = node.id.clone();
        node.name.push_str(" page-save-test");
        let changed = call(
            &f,
            &opened,
            "large.sceneCommit",
            json!({"key":key,"json":json!({id:{"patch":{"name":node.name}}}).to_string(),"requestId":"page-edit"}),
        );
        assert_eq!(changed["revision"], 1);
        let instance_id = "0D747267-A0CA-40C0-BEFD-846C10CD98F2";
        let mut instance = doc.nodes[instance_id].instance.clone().unwrap();
        instance
            .overrides
            .entry("$root".into())
            .or_default()
            .insert("width".into(), json!(120));
        let changed = call(
            &f,
            &changed,
            "large.sceneCommit",
            json!({"key":key,"json":json!({instance_id:{"patch":{"width":120,"instance":instance}}}).to_string(),"requestId":"instance-resize"}),
        );
        assert_eq!(changed["revision"], 2);
        let output = f.root.join("page-edited.sketch");
        call(&f, &changed, "large.export", json!({"path":output}));
        let original = zip::ZipArchive::new(File::open(source).unwrap()).unwrap();
        let mut exported = zip::ZipArchive::new(File::open(&output).unwrap()).unwrap();
        assert_eq!(original.len(), exported.len());
        let part = {
            let slot = f.sessions.current.write().unwrap();
            slot.as_ref().unwrap().parts[key.split(':').next().unwrap().parse::<usize>().unwrap()]
                .name
                .clone()
        };
        let mut text = String::new();
        exported
            .by_name(&part)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert!(text.contains("page-save-test"));
        fn find_layer<'a>(v: &'a Value, id: &str) -> Option<&'a Value> {
            if v.get("do_objectID").and_then(Value::as_str) == Some(id) {
                return Some(v);
            }
            v.get("layers")
                .and_then(Value::as_array)?
                .iter()
                .find_map(|v| find_layer(v, id))
        }
        let page: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            find_layer(&page, instance_id).unwrap()["frame"]["width"].as_f64(),
            Some(120.)
        );
        call(&f, &changed, "large.close", json!({}));
        let reopened = f.open(output.clone());
        call(&f, &reopened, "large.scene", json!({"key":key}));
        {
            let slot = f.sessions.current.write().unwrap();
            let node = &slot
                .as_ref()
                .unwrap()
                .scene
                .as_ref()
                .unwrap()
                .document
                .nodes[instance_id];
            assert_eq!(node.width, 120.);
            assert_eq!(
                node.instance.as_ref().unwrap().overrides["$root"]["width"].as_f64(),
                Some(120.)
            );
        }
        println!(
            "complete page: {} nodes, {} source roots, {} model bytes; edited property persisted in full {}-member export",
            loaded["nodes"],
            doc.pages[0].children.len(),
            loaded["bytes"],
            exported.len()
        );
    }
    #[test]
    #[ignore = "full native source-canvas materialization; never a GUI/GPU acceptance"]
    fn actual_source_single_artboard_snapshot() {
        let f = Fixture::new();
        let opened = f.open(PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap(),
        ));
        let started = std::time::Instant::now();
        let result = call(&f, &opened, "large.canvasSnapshot", json!({}));
        assert_eq!(result["roots"], 306);
        println!(
            "{}",
            json!({"phase":"native-canvas-snapshot","seconds":started.elapsed().as_secs_f64(),"bytes":result["bytes"],"nodes":result["nodes"],"roots":result["roots"],"hash":result["hash"],"bounds":result["bounds"]})
        );
        if let Ok(path) = std::env::var("CORE_CANVAS_SNAPSHOT_OUTPUT") {
            fs::copy(result["path"].as_str().unwrap(), path).unwrap();
        }
    }
    #[test]
    #[ignore = "real source conversion-cache timing, not GUI or GPU acceptance"]
    fn actual_source_canvas_window_reuse() {
        let f = Fixture::new();
        let opened = f.open(PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap(),
        ));
        let key = {
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            s.parts
                .iter()
                .enumerate()
                .find_map(|(p, part)| {
                    part.index
                        .entries
                        .iter()
                        .enumerate()
                        .find(|(_, row)| row.id == "08856B36-020D-46FC-AC59-55F38CDB82BE")
                        .map(|(n, _)| format!("{p}:{n}"))
                })
                .unwrap()
        };
        let mut hashes = Vec::new();
        for round in 0..2 {
            let start = std::time::Instant::now();
            let result = call(&f, &opened, "large.scene", json!({"key":key}));
            hashes.push(result["hash"].clone());
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            println!(
                "{}",
                json!({"round":round,"seconds":start.elapsed().as_secs_f64(),"nodes":result["nodes"],"bytes":result["bytes"],"hash":result["hash"],"cacheHits":s.converted_windows.lock().unwrap().hits})
            );
        }
        assert_eq!(hashes[0], hashes[1]);
    }
    #[test]
    #[ignore = "real whole-source canvas catalogue; no scene or GPU acceptance"]
    fn actual_source_canvas_catalogue() {
        let f = Fixture::new();
        let input = PathBuf::from(std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap());
        let source_hash = hash_file(&input, &AtomicBool::new(false)).unwrap();
        let opened = f.open(input.clone());
        let mut items = Vec::new();
        let mut bounds = Value::Null;
        loop {
            let listed = call(
                &f,
                &opened,
                "large.canvasLayout",
                json!({"offset":items.len(),"limit":200}),
            );
            assert_eq!(listed["total"], 306);
            assert_eq!(listed["offset"], items.len());
            assert_eq!(listed["boundsAreLayoutHints"], true);
            if bounds.is_null() {
                bounds = listed["bounds"].clone();
            }
            assert_eq!(listed["bounds"], bounds);
            items.extend(listed["items"].as_array().unwrap().clone());
            if listed["hasMore"] == false {
                break;
            }
        }
        let mut pages = BTreeMap::<String, usize>::new();
        let mut kinds = BTreeMap::<String, usize>::new();
        let mut ids = HashSet::new();
        for item in &items {
            assert!(ids.insert(item["id"].as_str().unwrap()));
            *pages
                .entry(item["pageName"].as_str().unwrap().into())
                .or_default() += 1;
            *kinds
                .entry(item["kind"].as_str().unwrap().into())
                .or_default() += 1;
            let placed = &item["placed"];
            for axis in ["x", "y", "width", "height"] {
                assert!(placed[axis].as_f64().unwrap().is_finite());
            }
            assert!(
                placed["x"].as_f64().unwrap() + placed["width"].as_f64().unwrap()
                    <= bounds["width"].as_f64().unwrap()
            );
            assert!(
                placed["y"].as_f64().unwrap() + placed["height"].as_f64().unwrap()
                    <= bounds["height"].as_f64().unwrap()
            );
        }
        assert_eq!(
            pages,
            BTreeMap::from([
                ("浅色".into(), 209),
                ("深色".into(), 55),
                ("控件".into(), 42)
            ])
        );
        assert_eq!(
            hash_file(&input, &AtomicBool::new(false)).unwrap(),
            source_hash
        );
        let output = f.root.join("canvas-catalogue-export.sketch");
        call(&f, &opened, "large.export", json!({"path":output}));
        let mut original = zip::ZipArchive::new(File::open(&input).unwrap()).unwrap();
        let mut exported = zip::ZipArchive::new(File::open(&output).unwrap()).unwrap();
        assert_eq!(original.len(), exported.len());
        fn content_hash(mut source: impl Read) -> String {
            let mut digest = Sha256::new();
            let mut bytes = [0u8; 64 * 1024];
            loop {
                let count = source.read(&mut bytes).unwrap();
                if count == 0 {
                    break;
                }
                digest.update(&bytes[..count]);
            }
            digest_hex(&digest.finalize()[..])
        }
        for i in 0..original.len() {
            let member = original.by_index(i).unwrap();
            let name = String::from_utf8_lossy(member.name_raw()).into_owned();
            assert_eq!(
                content_hash(member),
                content_hash(exported.by_name(&name).unwrap()),
                "{name}"
            );
        }
        println!(
            "{}",
            json!({"sourceSha256":source_hash,"roots":items.len(),"pages":pages,"kinds":kinds,"bounds":bounds,"byteIdenticalExportMembers":exported.len()})
        );
        if let Ok(path) = std::env::var("CORE_CANVAS_CATALOGUE_OUTPUT") {
            fs::write(
                path,
                serde_json::to_vec(
                    &json!({"sourceSha256":source_hash,"bounds":bounds,"items":items}),
                )
                .unwrap(),
            )
            .unwrap();
        }
    }
    #[test]
    #[ignore = "real source page ranges under the unchanged session allowance"]
    fn actual_source_page_segments() {
        let f = Fixture::new();
        let opened = f.open(PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap(),
        ));
        for (name, expected) in [("控件", 42), ("深色", 55), ("浅色", 209)] {
            let key = {
                let slot = f.sessions.current.write().unwrap();
                let s = slot.as_ref().unwrap();
                let p = s
                    .parts
                    .iter()
                    .position(|p| {
                        p.index
                            .entries
                            .first()
                            .is_some_and(|e| e.kind == "page" && e.name == name)
                    })
                    .unwrap();
                format!("{p}:0")
            };
            let mut offset = 0;
            let mut roots = Vec::new();
            let mut segments = 0;
            loop {
                let start = std::time::Instant::now();
                let loaded = call(
                    &f,
                    &opened,
                    "large.scene",
                    json!({"key":key,"offset":offset}),
                );
                let range = &loaded["pageRange"];
                assert_eq!(range["offset"], offset);
                assert_eq!(range["totalRoots"], expected);
                assert!(
                    loaded["bytes"].as_u64().unwrap()
                        <= futureox_design_kernel::capacity::document_byte_limit() as u64
                );
                {
                    let slot = f.sessions.current.write().unwrap();
                    let doc = &slot.as_ref().unwrap().scene.as_ref().unwrap().document;
                    assert_eq!(
                        doc.pages[0].children.len(),
                        range["end"].as_u64().unwrap() as usize - offset
                    );
                    roots.extend(doc.pages[0].children.clone());
                }
                println!(
                    "page={name} range={range} nodes={} bytes={} seconds={:.6}",
                    loaded["nodes"],
                    loaded["bytes"],
                    start.elapsed().as_secs_f64()
                );
                segments += 1;
                match range["nextOffset"].as_u64() {
                    Some(next) => offset = next as usize,
                    None => break,
                }
            }
            assert_eq!(roots.len(), expected);
            assert_eq!(roots.iter().collect::<HashSet<_>>().len(), expected);
            println!(
                "complete page={name} segments={segments} roots={}",
                roots.len()
            );
        }
    }
    #[test]
    #[ignore = "real source page conversion timing and model oracle"]
    fn actual_source_page_load_measurement() {
        let f = Fixture::new();
        f.open(PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap(),
        ));
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let names = std::env::var("CORE_SOURCE_PAGES").unwrap_or("控件,深色,浅色".into());
        for name in names.split(',') {
            let p = s
                .parts
                .iter()
                .position(|p| {
                    p.index
                        .entries
                        .first()
                        .is_some_and(|e| e.kind == "page" && e.name == name)
                })
                .unwrap();
            for round in 0..2 {
                let start = std::time::Instant::now();
                match scene::build(s, p, 0, &AtomicBool::new(false)) {
                    Ok((document, warnings)) => {
                        let seconds = start.elapsed().as_secs_f64();
                        let bytes = serde_json::to_vec(&document).unwrap();
                        println!(
                            "page={name} round={round} seconds={seconds:.6} roots={} nodes={} bytes={} warnings={}",
                            document.pages[0].children.len(),
                            document.nodes.len(),
                            bytes.len(),
                            warnings.len()
                        );
                        if let Ok(dir) = std::env::var("CORE_SOURCE_MEASUREMENT_OUTPUT") {
                            fs::create_dir_all(&dir).unwrap();
                            fs::write(PathBuf::from(&dir).join(format!("{name}.json")), &bytes)
                                .unwrap();
                        }
                    }
                    Err(error) => println!(
                        "page={name} round={round} seconds={:.6} ERROR={error}",
                        start.elapsed().as_secs_f64()
                    ),
                }
            }
        }
    }
    #[test]
    #[ignore = "real Sketch bounded page-conversion measurement"]
    fn actual_topology_page_conversion_windows() {
        let f = Fixture::new();
        f.open(PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").unwrap(),
        ));
        let slot = f.sessions.current.write().unwrap();
        let s = slot.as_ref().unwrap();
        let mut results = Vec::new();
        for (p, part) in s
            .parts
            .iter()
            .enumerate()
            .filter(|(_, p)| p.name.starts_with("pages/"))
        {
            let layers = part
                .index
                .entry(0, &s.directory)
                .unwrap()
                .fields
                .into_iter()
                .find(|f| f.key == "layers")
                .unwrap()
                .value;
            for (n, entry) in part.index.entries.iter().enumerate().filter(|(_, e)| {
                e.parent == Some(0) && e.span.start >= layers.start && e.span.end <= layers.end
            }) {
                let start = std::time::Instant::now();
                let (doc, _) = match projection::sketch_window(s, p, n, 64 * 1024 * 1024) {
                    Ok(doc) => doc,
                    Err(e) => {
                        println!("page-window {p}:{n} FAILED: {e}");
                        results.push(json!({"key":format!("{p}:{n}"),"sourceBytes":entry.span.len(),"error":e.to_string()}));
                        continue;
                    }
                };
                let json = serde_json::to_vec(&doc).unwrap();
                if let Ok(directory) = std::env::var("CORE_PAGE_WINDOW_OUTPUT") {
                    fs::create_dir_all(&directory).unwrap();
                    fs::write(
                        PathBuf::from(directory).join(format!("{p}-{n}.json")),
                        &json,
                    )
                    .unwrap();
                }
                println!(
                    "page-window {p}:{n} source={} model={} nodes={} elapsed={:.3}",
                    entry.span.len(),
                    json.len(),
                    doc.nodes.len(),
                    start.elapsed().as_secs_f64()
                );
                results.push(json!({"key":format!("{p}:{n}"),"sourceBytes":entry.span.len(),"modelBytes":json.len(),"nodes":doc.nodes.len(),"seconds":start.elapsed().as_secs_f64()}));
            }
        }
        if let Ok(path) = std::env::var("CORE_PAGE_MEASUREMENT") {
            fs::write(path, serde_json::to_vec_pretty(&results).unwrap()).unwrap();
        }
    }
    #[test]
    #[ignore = "explicit user-owned Sketch disk/index/JSON/canvas-codec/export/reopen acceptance"]
    fn actual_topology_sketch_json_and_canvas_edits_export_all_members() {
        let source = PathBuf::from(
            std::env::var("CORE_LARGE_SKETCH_INPUT").expect("Set the user-owned Sketch input"),
        );
        let f = Fixture::new();
        let status = f.open(source.clone());
        println!(
            "real Sketch catalog: expandedBytes={}, indexedObjects={}",
            status["expandedBytes"], status["indexedObjects"]
        );
        let (key, part_name, root_id) = {
            let slot = f.sessions.current.write().unwrap();
            let s = slot.as_ref().unwrap();
            let (p, part, n, entry) = s
                .parts
                .iter()
                .enumerate()
                .find_map(|(p, part)| {
                    part.index
                        .entries
                        .iter()
                        .enumerate()
                        .find(|(_, e)| e.kind == "rectangle" && e.span.len() < 64 * 1024)
                        .map(|(n, e)| (p, part, n, e))
                })
                .expect("Real rectangle layer");
            (format!("{p}:{n}"), part.name.clone(), entry.id.clone())
        };
        let read = call(&f, &status, "large.read", json!({"key":key}));
        let mut values: BTreeMap<String, Box<RawValue>> =
            serde_json::from_str(read["json"].as_str().unwrap()).unwrap();
        values.insert(
            "name".into(),
            RawValue::from_string(serde_json::to_string("拓扑-JSON校验").unwrap()).unwrap(),
        );
        let status = call(
            &f,
            &status,
            "large.apply",
            json!({"key":key,"json":serde_json::to_string(&values).unwrap(),"expectedHash":read["hash"],"requestId":"real-json-edit"}),
        );
        let projected = call(
            &f,
            &status,
            "large.project",
            json!({"key":key,"workingDocumentId":"00000000-0000-4000-8000-000000000099"}),
        );
        let mut document: futureox_design_kernel::scene::Document =
            serde_json::from_str(projected["json"].as_str().unwrap()).unwrap();
        for page in &document.pages {
            assert_eq!(
                page.id.len(),
                36,
                "Working page ID must satisfy the frontend UUID contract"
            );
            assert!(
                [8, 13, 18, 23]
                    .iter()
                    .all(|offset| page.id.as_bytes()[*offset] == b'-')
            );
        }
        let node = document.nodes.get_mut(&root_id).unwrap();
        node.name = "拓扑-画布校验".into();
        node.transform.0[4] += 3.5;
        document.validate().unwrap();
        // Browser JSON.stringify uses integer notation for whole-valued f64s.
        fn browser_numbers(value: &mut Value) {
            match value {
                Value::Number(n) => {
                    if let Some(f) = n.as_f64() {
                        if f.fract() == 0. && f.abs() <= 9_007_199_254_740_991. {
                            *value = json!(f as i64);
                        }
                    }
                }
                Value::Array(a) => a.iter_mut().for_each(browser_numbers),
                Value::Object(o) => o.values_mut().for_each(browser_numbers),
                _ => {}
            }
        }
        let mut browser_document = serde_json::to_value(&document).unwrap();
        browser_numbers(&mut browser_document);
        let status = call(
            &f,
            &status,
            "large.commitCanvas",
            json!({"key":key,"json":serde_json::to_string(&browser_document).unwrap(),"requestId":"real-canvas-edit"}),
        );
        let output = f.root.join("topology-edited.sketch");
        call(&f, &status, "large.export", json!({"path":output}));
        let mut before = zip::ZipArchive::new(File::open(&source).unwrap()).unwrap();
        let mut after = zip::ZipArchive::new(File::open(&output).unwrap()).unwrap();
        assert_eq!(before.len(), after.len());
        let mut unchanged = 0;
        fn hash_reader(mut reader: impl Read) -> String {
            let mut hash = Sha256::new();
            let mut bytes = [0u8; 65536];
            loop {
                let n = reader.read(&mut bytes).unwrap();
                if n == 0 {
                    break;
                }
                hash.update(&bytes[..n]);
            }
            digest_hex(&hash.finalize()[..])
        }
        for i in 0..before.len() {
            let entry = before.by_index(i).unwrap();
            let name = String::from_utf8_lossy(entry.name_raw()).into_owned();
            if name == part_name {
                continue;
            }
            assert_eq!(
                hash_reader(entry),
                hash_reader(after.by_name(&name).unwrap()),
                "Unchanged member: {name}"
            );
            unchanged += 1;
        }
        let edited = DiskIndex::build(
            after.by_name(&part_name).unwrap(),
            MAX_EXPANDED_BYTES,
            &f.root,
        )
        .unwrap();
        assert_eq!(
            edited
                .entries
                .iter()
                .find(|e| e.id == root_id)
                .unwrap()
                .name,
            "拓扑-画布校验"
        );
        call(&f, &status, "large.close", json!({}));
        let reopened = f.open(output);
        assert_eq!(
            reopened["indexedObjects"], status["indexedObjects"],
            "Source index must have identical object admission after reopening"
        );
        println!(
            "real Sketch acceptance: JSON property edit + existing canvas codec edit; {} unchanged archive members byte-identical after decompression; full export reopened",
            unchanged
        );
    }
}
