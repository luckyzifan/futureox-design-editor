//! Bounded, read-only native font discovery. Only listed opaque handles can be
//! read; the renderer never supplies a font path. Collection faces are relocated
//! to standalone sfnt resources without altering glyph/layout table data.
//!
//! Windows additionally consults the host's font registry, because registered
//! files may live outside the scanned font directories (issue #2005). The
//! registry is trusted host configuration, never document or caller input.
use crate::{BackendError, Result, font_collection, hash, storage};
#[cfg(test)]
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, Once,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

pub fn max_font_bytes() -> usize {
    futureox_design_runtime::capacity::document_font_bytes_limit()
}
#[derive(Clone, Copy)]
struct Limits {
    entries: usize,
    fonts: usize,
    bytes: usize,
    depth: usize,
}
const LIMITS: Limits = Limits {
    entries: 16384,
    fonts: 4096,
    bytes: 1024 * 1024 * 1024,
    depth: 4,
};
/// Upper bound on registry values inspected per refresh. Registry data is host
/// state, so it is read bounded exactly like directory listings.
#[cfg(target_os = "windows")]
const REGISTRY_VALUE_LIMIT: usize = 4096;
#[cfg(any(target_os = "windows", test))]
const REGISTRY_PATH_LIMIT: usize = 512;
const FONT_EXTENSIONS: [&str; 4] = ["ttf", "otf", "ttc", "otc"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontAxis {
    pub tag: String,
    pub min: f32,
    pub default: f32,
    pub max: f32,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Font {
    pub id: String,
    pub family: String,
    pub style: String,
    pub postscript: String,
    pub index: u32,
    pub source_index: u32,
    /// OS/2 usWeightClass. Variable faces still report the default instance.
    pub weight: u16,
    pub italic: bool,
    pub variable: bool,
    /// Empty for static faces. `wght` is the axis the text weight field drives.
    pub axes: Vec<FontAxis>,
}
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontList {
    pub fonts: Vec<Font>,
    pub truncated: bool,
    pub skipped_collections: usize,
    pub skipped_invalid: usize,
    pub skipped_too_large: usize,
    pub unavailable_directories: usize,
    /// Face bound this refresh stops at, so a `truncated` result is diagnosable
    /// instead of a bare boolean. Additive: older consumers ignore it.
    #[cfg(any(target_os = "windows", test))]
    #[serde(default)]
    pub font_limit: usize,
    /// Faces that only the Windows font registry contributed, i.e. files no
    /// scanned directory reached.
    #[cfg(any(target_os = "windows", test))]
    #[serde(default)]
    pub registry_fonts: usize,
    /// Font registry keys or values that could not be read (absent, denied, or
    /// not a string). Never fatal: directory scanning still runs.
    #[cfg(any(target_os = "windows", test))]
    #[serde(default)]
    pub registry_unavailable: usize,
    /// Opaque scan continuation. Present only while a chunked enumeration is
    /// incomplete; the next `fonts.list` without `fresh` resumes it. Additive:
    /// older consumers ignore the field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scan_id: Option<String>,
    /// True when this response is the final enumeration of the current scan.
    /// Older backends omit it; consumers treat an absent flag as complete.
    #[serde(default)]
    pub complete: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontData {
    pub font: Font,
    pub data: String,
    pub index: u32,
    pub source_index: u32,
    pub extracted: bool,
}
#[derive(Clone)]
struct Grant {
    path: PathBuf,
    digest: String,
    font: Font,
    collection: bool,
}
pub struct FontCatalog {
    roots: Option<Vec<PathBuf>>,
    /// Host registry font files. `None` on platforms without one, and for
    /// test-only directory catalogs, so non-Windows behavior is unchanged.
    #[cfg(any(target_os = "windows", test))]
    registry: Option<RegistrySource>,
    grants: Mutex<HashMap<String, Grant>>,
    limits: Limits,
    /// Optional host app-data cache. Purely an optimization: entries are always
    /// keyed and revalidated by path, size, mtime and file identity, and a
    /// damaged cache is discarded and rebuilt from the font files.
    cache: Option<FontCache>,
    /// One resumable enumeration at a time. A scan chunk is bounded so ordinary
    /// saves/open requests never wait behind a full re-read of every font file.
    /// The session is checked out only for a bounded `advance`; the mutex is
    /// released during filesystem, hashing and parsing work.
    scans: Mutex<ScanState>,
    scans_ready: Condvar,
    #[cfg(test)]
    advance_hook: Option<std::sync::Arc<dyn Fn() + Send + Sync>>,
}

/// `advancing` holds the ID of the single in-flight chunk. Other resumes wait
/// on `scans_ready`; a mismatched scan ID is rejected without waiting.
#[derive(Default)]
struct ScanState {
    session: Option<ScanSession>,
    advancing: Option<String>,
}

/// Cache format version. Bump when `CachedFile` or `Font` changes shape; an
/// older or newer version is ignored and rebuilt instead of misread.
const FONT_CACHE_VERSION: u32 = 2;
const FONT_CACHE_MAX_ENTRIES: usize = 4096;
/// Bound on the on-disk cache. Font metadata for a few thousand faces fits
/// comfortably; a larger result is not written rather than truncated silently.
const FONT_CACHE_MAX_BYTES: usize = 8 * 1024 * 1024;
/// A chunked `fonts.list` stops at one of these bounds. Progress is guaranteed
/// because the budget is only checked after at least one unit of work.
#[derive(Clone, Copy)]
struct PageBudget {
    files: usize,
    entries: usize,
    bytes: usize,
    time: Duration,
}
const SCAN_PAGE: PageBudget = PageBudget {
    files: 128,
    entries: 4096,
    bytes: 64 * 1024 * 1024,
    time: Duration::from_secs(6),
};
/// An abandoned continuation is dropped rather than pinned in memory forever.
const SCAN_IDLE: Duration = Duration::from_secs(120);

/// Metadata identity for one font file. `file_id` is the platform file
/// identity (volume + inode / file index) where the host exposes one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct FileStamp {
    len: u64,
    modified_secs: u64,
    modified_nanos: u32,
    file_id: String,
}
fn file_stamp(path: &Path, metadata: &fs::Metadata) -> FileStamp {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
    let (modified_secs, modified_nanos) = modified
        .map(|elapsed| (elapsed.as_secs(), elapsed.subsec_nanos()))
        .unwrap_or((0, 0));
    FileStamp {
        len: metadata.len(),
        modified_secs,
        modified_nanos,
        file_id: file_identity(path, metadata),
    }
}
fn file_identity(path: &Path, metadata: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        let _ = path;
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", metadata.dev(), metadata.ino())
    }
    #[cfg(windows)]
    {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let _ = metadata;
        // `same_file::Handle` hashes its Windows volume serial number and file
        // index (never the path). Stable Rust does not expose those fields.
        match same_file::Handle::from_path(path) {
            Ok(handle) => {
                let mut hasher = DefaultHasher::new();
                handle.hash(&mut hasher);
                format!("{:016x}", hasher.finish())
            }
            Err(_) => String::new(),
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (path, metadata);
        String::new()
    }
}

/// One parsed face or the exact per-face classification the old read-on-every
/// scan produced, so a cache replay reports identical counters and truncation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CachedFace {
    Face { font: Font },
    UnsupportedCollection,
    TooLarge,
    Invalid,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CachedFileError {
    Collection,
    Invalid,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFile {
    stamp: FileStamp,
    /// The path the opaque ID is derived from. A file reached through a new
    /// source path must be re-read so IDs stay identical to the old scan.
    source: String,
    digest: String,
    collection: bool,
    #[serde(default)]
    error: Option<CachedFileError>,
    faces: Vec<CachedFace>,
}
#[derive(Serialize, Deserialize)]
struct FontCacheFile {
    version: u32,
    platform: String,
    entries: Vec<(String, CachedFile)>,
}
#[derive(Default)]
struct CacheState {
    entries: HashMap<String, Arc<CachedFile>>,
}
struct FontCache {
    path: PathBuf,
    loaded: Once,
    state: Mutex<CacheState>,
}
fn valid_cached_face(face: &CachedFace) -> bool {
    match face {
        CachedFace::Face { font } => {
            crate::validate_hash(Some(font.id.as_str())).is_ok()
                && font.family.chars().count() <= 200
                && font.style.chars().count() <= 200
                && font.postscript.chars().count() <= 200
                && font.axes.len() <= 16
        }
        _ => true,
    }
}
impl FontCache {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            loaded: Once::new(),
            state: Mutex::new(CacheState::default()),
        }
    }
    /// Load once per process. Any read, version or shape problem is fail-closed:
    /// the whole cache is discarded and rebuilt from the font files. The disk
    /// read and parse run outside `state` so concurrent lookups never block on
    /// I/O; concurrent callers still wait for the single load via `Once`.
    fn ensure_loaded(&self) {
        self.loaded.call_once(|| {
            let entries = self.read_entries();
            if let Ok(mut state) = self.state.lock() {
                state.entries = entries;
            }
        });
    }
    fn read_entries(&self) -> HashMap<String, Arc<CachedFile>> {
        let Ok(bytes) = storage::read_bounded(&self.path, FONT_CACHE_MAX_BYTES) else {
            return HashMap::new();
        };
        let Ok(cache) = serde_json::from_slice::<FontCacheFile>(&bytes) else {
            return HashMap::new();
        };
        if cache.version != FONT_CACHE_VERSION
            || cache.platform != std::env::consts::OS
            || cache.entries.len() > FONT_CACHE_MAX_ENTRIES
        {
            return HashMap::new();
        }
        let mut entries = HashMap::with_capacity(cache.entries.len());
        for (key, entry) in cache.entries {
            if key.is_empty()
                || key.len() > 4096
                || !crate::validate_hash(Some(entry.digest.as_str())).is_ok()
                || !entry.faces.iter().all(valid_cached_face)
            {
                return HashMap::new();
            }
            entries.insert(key, Arc::new(entry));
        }
        entries
    }
    fn lookup(&self, key: &str, stamp: &FileStamp, source: &str) -> Option<Arc<CachedFile>> {
        self.ensure_loaded();
        let state = self.state.lock().ok()?;
        let entry = state.entries.get(key)?;
        (&entry.stamp == stamp && entry.source == source).then(|| Arc::clone(entry))
    }
    /// True when the persisted cache contains entries no longer observed on
    /// disk (e.g. deleted font files) so `finish` evicts them from disk too.
    fn differs_from(&self, observed: &HashMap<String, Arc<CachedFile>>) -> bool {
        self.ensure_loaded();
        let Ok(state) = self.state.lock() else {
            return false;
        };
        state.entries.len() != observed.len()
            || state.entries.keys().any(|key| !observed.contains_key(key))
    }
    /// Replace the on-disk cache with exactly the files this complete scan
    /// observed. Best-effort and bounded: an oversized or unwritable cache is
    /// skipped, never partially written over the previous one.
    fn store(&self, entries: HashMap<String, Arc<CachedFile>>) {
        if entries.len() > FONT_CACHE_MAX_ENTRIES
            || entries.keys().any(|key| key.is_empty() || key.len() > 4096)
        {
            return;
        }
        // Complete any pending one-time load before replacing the entries, so a
        // later lookup cannot re-read stale disk state over this scan's result.
        self.ensure_loaded();
        #[derive(Serialize)]
        struct FontCacheFileRef<'a> {
            version: u32,
            platform: &'a str,
            entries: Vec<(&'a str, &'a CachedFile)>,
        }
        let serialized = {
            let file = FontCacheFileRef {
                version: FONT_CACHE_VERSION,
                platform: std::env::consts::OS,
                entries: entries
                    .iter()
                    .map(|(key, entry)| (key.as_str(), entry.as_ref()))
                    .collect(),
            };
            serde_json::to_vec(&file)
                .ok()
                .filter(|bytes| bytes.len() <= FONT_CACHE_MAX_BYTES)
        };
        if let Ok(mut state) = self.state.lock() {
            state.entries = entries;
        } else {
            return;
        }
        let Some(bytes) = serialized else {
            return;
        };
        let temporary = self.path.with_extension("tmp");
        if fs::write(&temporary, &bytes).is_err() {
            let _ = fs::remove_file(&temporary);
            return;
        }
        if fs::rename(&temporary, &self.path).is_err() {
            let _ = fs::remove_file(&temporary);
        }
    }
}

struct DirectoryListing {
    entries: fs::ReadDir,
    depth: usize,
}
#[cfg(any(target_os = "windows", test))]
struct RegistryMerge {
    values: Vec<String>,
    index: usize,
    /// Lowercased file keys already reached by the directory walk, so a
    /// registered file is never listed twice.
    seen: std::collections::HashSet<String>,
}
/// One in-flight enumeration. Directory iterators and counters are retained
/// between chunks so resuming inspects exactly the same entries and emits the
/// same truncation counters as a single blocking scan.
struct ScanSession {
    id: String,
    touched: Instant,
    output: FontList,
    grants: HashMap<String, Grant>,
    cache_entries: HashMap<String, Arc<CachedFile>>,
    cache_dirty: bool,
    roots: Vec<PathBuf>,
    stack: Vec<(PathBuf, usize)>,
    listing: Option<DirectoryListing>,
    seen_dirs: std::collections::HashSet<PathBuf>,
    seen_files: std::collections::HashSet<PathBuf>,
    entries: usize,
    scanned_bytes: usize,
    #[cfg(any(target_os = "windows", test))]
    registry: Option<RegistryMerge>,
}
fn error(code: &'static str, message: &str) -> BackendError {
    BackendError::new(code, message)
}
fn stale() -> BackendError {
    error(
        "FONT_CHANGED",
        "This font changed or is no longer available. Refresh the font list before importing.",
    )
}
fn scan_unavailable() -> BackendError {
    error("FONT_UNAVAILABLE", "Font catalog is unavailable")
}
/// Clears the in-flight marker if `advance` unwinds, so waiters are released.
struct AdvanceGuard<'a> {
    catalog: &'a FontCatalog,
    armed: bool,
}
impl AdvanceGuard<'_> {
    fn disarm(&mut self) {
        self.armed = false;
    }
}
impl Drop for AdvanceGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Ok(mut state) = self.catalog.scans.lock() {
            state.advancing = None;
            drop(state);
            self.catalog.scans_ready.notify_all();
        }
    }
}
fn name(face: &ttf_parser::Face<'_>, ids: &[u16]) -> Option<String> {
    futureox_design_kernel::font::sfnt::face_name_value(face, ids)
}
fn describe(bytes: &[u8], id: String, source_index: u32) -> Result<Font> {
    let face = ttf_parser::Face::parse(bytes, source_index)
        .map_err(|_| error("FONT_INVALID", "The font face could not be parsed"))?;
    let family = name(
        &face,
        &[
            ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
            ttf_parser::name_id::FAMILY,
        ],
    )
    .ok_or_else(|| error("FONT_INVALID", "The font has no supported family name"))?;
    let axes = futureox_design_kernel::font::sfnt::variation_axes(&face)
        .into_iter()
        .map(|axis| FontAxis {
            tag: axis.tag,
            min: axis.min,
            default: axis.default,
            max: axis.max,
        })
        .collect();
    Ok(Font {
        id,
        family,
        style: name(
            &face,
            &[
                ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
                ttf_parser::name_id::SUBFAMILY,
            ],
        )
        .unwrap_or_else(|| "Regular".into()),
        postscript: name(&face, &[ttf_parser::name_id::POST_SCRIPT_NAME]).unwrap_or_default(),
        index: source_index,
        source_index,
        weight: face.weight().to_number(),
        italic: face.is_italic() || face.is_oblique(),
        variable: face.is_variable(),
        axes,
    })
}
/// Directories scanned for TTF/OTF/TTC/OTC. Paths are fixed per platform; the
/// RPC never accepts a caller-supplied directory. fontconfig files outside
/// these roots are not consulted.
pub(crate) fn system_roots() -> Option<Vec<PathBuf>> {
    let roots = futureox_design_kernel::font::standard_system_font_roots();
    if roots.is_empty() { None } else { Some(roots) }
}

/// `%WINDIR%\Fonts`: the directory registry value data is relative to.
#[cfg(target_os = "windows")]
fn windows_font_directory() -> PathBuf {
    futureox_design_kernel::font::windows_font_directory()
}

/// One host font registry read. Values are the raw data of
/// `HKLM|HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts`, whose value
/// name is a display label such as `Arial (TrueType)`; only the data is used.
#[derive(Debug, Default, Clone)]
#[cfg(any(target_os = "windows", test))]
pub(crate) struct RegistryFonts {
    pub values: Vec<String>,
    /// Enumeration stopped at [`REGISTRY_VALUE_LIMIT`].
    pub truncated: bool,
    /// Keys or values that could not be read. Never fatal: directory scanning
    /// still runs and the count is reported.
    pub unreadable_keys: usize,
}

/// Injection point for the registry read so enumeration stays testable without
/// touching a live registry. Only host code supplies values.
#[cfg(any(target_os = "windows", test))]
pub(crate) trait RegistryReader: Send + Sync {
    fn read(&self) -> RegistryFonts;
}

/// Host-owned registry source: the font directory relative names resolve
/// against (plus optional per-user font directory and trusted host env roots
/// for `%WINDIR%` / `%SystemRoot%` / `%LOCALAPPDATA%` / `%USERPROFILE%`) and
/// the reader itself.
#[cfg(any(target_os = "windows", test))]
struct RegistrySource {
    base: PathBuf,
    user_base: Option<PathBuf>,
    windir: Option<PathBuf>,
    local_app_data: Option<PathBuf>,
    user_profile: Option<PathBuf>,
    reader: Box<dyn RegistryReader>,
}

#[cfg(target_os = "windows")]
struct WindowsRegistryReader;

#[cfg(target_os = "windows")]
impl RegistryReader for WindowsRegistryReader {
    fn read(&self) -> RegistryFonts {
        use winreg::types::FromRegValue as _;
        use winreg::{HKCU, HKLM};

        const KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts";
        let mut read = RegistryFonts::default();
        let mut inspected = 0;
        // 64-bit view by default; a redirected 32-bit view is not consulted.
        'registry: for root in [HKLM, HKCU] {
            let key = match root.open_subkey(KEY) {
                Ok(key) => key,
                Err(_) => {
                    read.unreadable_keys += 1;
                    continue;
                }
            };
            for value in key.enum_values() {
                if inspected == REGISTRY_VALUE_LIMIT {
                    read.truncated = true;
                    break 'registry;
                }
                inspected += 1;
                match value {
                    Ok((_, data)) if data.bytes.len() <= 2 * (REGISTRY_PATH_LIMIT + 1) => {
                        match String::from_reg_value(&data) {
                            Ok(text) if text.len() <= REGISTRY_PATH_LIMIT => read.values.push(text),
                            _ => read.unreadable_keys += 1,
                        }
                    }
                    _ => read.unreadable_keys += 1,
                }
            }
        }
        read
    }
}

/// Platform gate: only Windows has a host font registry to merge.
#[cfg(target_os = "windows")]
fn system_registry_source() -> Option<RegistrySource> {
    let windir = std::env::var_os("WINDIR")
        .or_else(|| std::env::var_os("SystemRoot"))
        .map(PathBuf::from);
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let user_profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
    Some(RegistrySource {
        base: windows_font_directory(),
        user_base: futureox_design_kernel::font::windows_user_font_directory(),
        windir,
        local_app_data,
        user_profile,
        reader: Box::new(WindowsRegistryReader),
    })
}

#[cfg(all(test, not(target_os = "windows")))]
fn system_registry_source() -> Option<RegistrySource> {
    None
}

/// Windows paths compare case-insensitively, so a registry file and the same
/// scanned file must collapse onto one key. Also the persistent cache key.
fn font_file_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.into_owned()
    }
}

#[cfg(any(target_os = "windows", test))]
fn rooted_font_path(value: &str) -> bool {
    futureox_design_kernel::font::is_rooted_font_path(value)
}

/// Resolve one registry value to a candidate font file. Returns `None` for
/// unsupported extensions and malformed data (DirectWrite-only labels such as
/// Office cloud families resolve to a missing path later instead).
#[cfg(any(target_os = "windows", test))]
fn resolve_registry_font(source: &RegistrySource, value: &str) -> Option<(PathBuf, String)> {
    let base = &source.base;
    let value = value.trim();
    if value.is_empty() || value.len() > REGISTRY_PATH_LIMIT || value.chars().any(char::is_control)
    {
        return None;
    }
    let inferred_windir = source.windir.as_deref().or_else(|| base.parent());
    let expanded = futureox_design_kernel::font::expand_windows_font_env(
        value,
        inferred_windir,
        source.local_app_data.as_deref(),
        source.user_profile.as_deref(),
    )?;
    let path = if rooted_font_path(&expanded) {
        PathBuf::from(&expanded)
    } else {
        let primary = base.join(&expanded);
        if primary.is_file() {
            primary
        } else if let Some(user_dir) = &source.user_base {
            let user_candidate = user_dir.join(&expanded);
            if user_candidate.is_file() {
                user_candidate
            } else {
                primary
            }
        } else {
            primary
        }
    };
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    FONT_EXTENSIONS
        .contains(&extension.as_str())
        .then_some((path, extension))
}
impl Default for FontCatalog {
    fn default() -> Self {
        Self::system()
    }
}
impl FontCatalog {
    pub fn system() -> Self {
        Self {
            roots: system_roots(),
            #[cfg(any(target_os = "windows", test))]
            registry: system_registry_source(),
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
            cache: None,
            scans: Mutex::new(ScanState::default()),
            scans_ready: Condvar::new(),
            #[cfg(test)]
            advance_hook: None,
        }
    }
    /// Host-owned construction: the persistent cache lives beside the recovery
    /// data the host already chose. Callers never select it over RPC.
    pub fn system_with_cache(cache_path: PathBuf) -> Self {
        let mut catalog = Self::system();
        catalog.cache = Some(FontCache::new(cache_path));
        catalog
    }
    /// Trusted host/test construction only; no RPC accepts directory paths.
    pub fn for_directories(roots: Vec<PathBuf>) -> Self {
        Self {
            roots: Some(roots),
            #[cfg(any(target_os = "windows", test))]
            registry: None,
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
            cache: None,
            scans: Mutex::new(ScanState::default()),
            scans_ready: Condvar::new(),
            #[cfg(test)]
            advance_hook: None,
        }
    }
    #[cfg(test)]
    fn for_directories_with_cache(roots: Vec<PathBuf>, cache_path: PathBuf) -> Self {
        let mut catalog = Self::for_directories(roots);
        catalog.cache = Some(FontCache::new(cache_path));
        catalog
    }
    /// Full enumeration used by tests and non-desktop callers.
    pub fn list(&self) -> Result<FontList> {
        self.scan_page(true, None, None, &AtomicBool::new(false))
    }
    /// One bounded chunk of the system enumeration. Without `fresh` an
    /// in-progress scan resumes (matching `scan_id` when supplied); `fresh`
    /// restarts from the first root. The final chunk returns `complete: true`
    /// and replaces the read grants.
    pub fn list_page(
        &self,
        fresh: bool,
        scan_id: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<FontList> {
        self.scan_page(fresh, scan_id, Some(SCAN_PAGE), cancel)
    }
    fn scan_page(
        &self,
        fresh: bool,
        scan_id: Option<&str>,
        budget: Option<PageBudget>,
        cancel: &AtomicBool,
    ) -> Result<FontList> {
        if let Some(requested) = scan_id {
            if requested.is_empty() || requested.len() > 128 {
                return Err(error("INVALID_REQUEST", "Invalid font scan identifier"));
            }
        }
        let mut state = self.scans.lock().map_err(|_| scan_unavailable())?;
        loop {
            if let Some(active) = state.advancing.as_deref() {
                if !fresh && scan_id.is_some_and(|requested| requested != active) {
                    return Err(error(
                        "FONT_SCAN_STALE",
                        "Font catalog scan session was superseded; restart the font listing",
                    ));
                }
                let (next, _) = self
                    .scans_ready
                    .wait_timeout(state, Duration::from_millis(50))
                    .map_err(|_| scan_unavailable())?;
                if cancel.load(Ordering::Acquire) {
                    return Err(error("CANCELLED", "Font catalog scan cancelled"));
                }
                state = next;
                continue;
            }
            break;
        }
        if fresh {
            state.session = None;
        }
        let mut session = match (fresh, scan_id, state.session.take()) {
            (false, Some(requested), Some(session)) if session.touched.elapsed() <= SCAN_IDLE => {
                if session.id == requested {
                    session
                } else {
                    // Put the active session back untouched so a stale caller
                    // cannot hijack or drop a newer scan.
                    state.session = Some(session);
                    return Err(error(
                        "FONT_SCAN_STALE",
                        "Font catalog scan session was superseded; restart the font listing",
                    ));
                }
            }
            (false, Some(_), _) => {
                return Err(error(
                    "FONT_SCAN_STALE",
                    "Font catalog scan session expired; restart the font listing",
                ));
            }
            (_, _, Some(session)) if session.touched.elapsed() <= SCAN_IDLE => session,
            _ => self.start_scan()?,
        };
        state.advancing = Some(session.id.clone());
        drop(state);
        let mut advance = AdvanceGuard {
            catalog: self,
            armed: true,
        };
        #[cfg(test)]
        if let Some(hook) = &self.advance_hook {
            hook();
        }
        match session.advance(self, budget, cancel) {
            Ok(true) => match session.finish(self) {
                Ok(page) => {
                    let settled = self.settle_scan(None);
                    advance.disarm();
                    settled?;
                    Ok(page)
                }
                Err(error) => {
                    let settled = self.settle_scan(Some(session));
                    advance.disarm();
                    settled?;
                    Err(error)
                }
            },
            Ok(false) => {
                // Partial pages stay importable: a listed ID resolves even while
                // the rest of the scan continues.
                if let Ok(mut grants) = self.grants.lock() {
                    for (id, grant) in &session.grants {
                        grants.insert(id.clone(), grant.clone());
                    }
                }
                let page = session.page(false);
                session.touched = Instant::now();
                let settled = self.settle_scan(Some(session));
                advance.disarm();
                settled?;
                Ok(page)
            }
            Err(error) => {
                // Restore the partially advanced session so a cancelled chunk
                // does not make its scan ID stale.
                let settled = self.settle_scan(Some(session));
                advance.disarm();
                settled?;
                Err(error)
            }
        }
    }
    fn settle_scan(&self, session: Option<ScanSession>) -> Result<()> {
        let mut state = self.scans.lock().map_err(|_| scan_unavailable())?;
        state.session = session;
        state.advancing = None;
        drop(state);
        self.scans_ready.notify_all();
        Ok(())
    }
    fn start_scan(&self) -> Result<ScanSession> {
        let roots = self.roots.as_ref().ok_or_else(||error("FONT_PLATFORM_UNSUPPORTED", "System font discovery supports macOS, Windows and Linux font directories. Other platforms keep portable embedded fonts."))?;
        if let Some(cache) = &self.cache {
            cache.ensure_loaded();
        }
        let mut output = FontList::default();
        #[cfg(any(target_os = "windows", test))]
        {
            output.font_limit = self.limits.fonts;
        }
        let mut stack = Vec::new();
        let mut canonical_roots = Vec::new();
        let mut seen_dirs = std::collections::HashSet::new();
        for root in roots {
            match root.canonicalize() {
                Ok(root) if root.is_dir() => {
                    if seen_dirs.insert(root.clone()) {
                        canonical_roots.push(root.clone());
                        stack.push((root, 0));
                    }
                }
                _ => output.unavailable_directories += 1,
            }
        }
        // Reverse the stack to inspect trusted roots in their declared order.
        stack.reverse();
        Ok(ScanSession {
            id: hash(crate::unique_id().as_bytes()),
            touched: Instant::now(),
            output,
            grants: HashMap::new(),
            cache_entries: HashMap::new(),
            cache_dirty: false,
            roots: canonical_roots,
            stack,
            listing: None,
            seen_dirs,
            seen_files: std::collections::HashSet::new(),
            entries: 0,
            scanned_bytes: 0,
            #[cfg(any(target_os = "windows", test))]
            registry: None,
        })
    }
    pub fn read(&self, id: &str) -> Result<FontData> {
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(error(
                "INVALID_REQUEST",
                "A listed opaque font ID is required",
            ));
        }
        let grant = self
            .grants
            .lock()
            .map_err(|_| error("FONT_UNAVAILABLE", "Font catalog is unavailable"))?
            .get(id)
            .cloned()
            .ok_or_else(|| {
                error(
                    "FONT_NOT_FOUND",
                    "Refresh the system font list and select a listed font",
                )
            })?;
        if grant.path.canonicalize().ok().as_ref() != Some(&grant.path) {
            return Err(stale());
        }
        let limit = if grant.collection {
            font_collection::MAX_COLLECTION_BYTES
        } else {
            max_font_bytes()
        };
        let bytes = storage::read_bounded(&grant.path, limit).map_err(|_| stale())?;
        // Cached grants written by pre-fix x86 SHA-NI builds carry the legacy
        // digest; canonical matches are unchanged and tampered bytes fail both.
        if !crate::hash_matches_or_legacy(&bytes, &grant.digest) {
            return Err(stale());
        }
        let bytes = if grant.collection {
            font_collection::extract(&bytes, grant.font.source_index)?
        } else {
            bytes
        };
        Ok(FontData {
            index: 0,
            source_index: grant.font.source_index,
            extracted: grant.collection,
            font: grant.font,
            data: futureox_design_runtime::native_accel::base64_encode(&bytes),
        })
    }
}

impl ScanSession {
    /// Advance the enumeration by at most one page budget. The budget is only
    /// checked after at least one unit of work, so a chunk always progresses.
    /// Returns `true` when every root and the host registry were visited.
    fn advance(
        &mut self,
        catalog: &FontCatalog,
        budget: Option<PageBudget>,
        cancel: &AtomicBool,
    ) -> Result<bool> {
        let start = Instant::now();
        let mut files = 0usize;
        let mut units = 0usize;
        let mut page_bytes = 0usize;
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(error("CANCELLED", "Font catalog scan cancelled"));
            }
            let exhausted = budget.is_some_and(|budget| {
                units > 0
                    && (files >= budget.files
                        || units >= budget.entries
                        || page_bytes >= budget.bytes
                        || start.elapsed() >= budget.time)
            });
            if exhausted {
                return Ok(false);
            }
            if self.listing.is_some() {
                let (next, depth) = {
                    let listing = self.listing.as_mut().expect("listing exists");
                    (listing.entries.next(), listing.depth)
                };
                let item = match next {
                    Some(item) => item,
                    None => {
                        self.listing = None;
                        continue;
                    }
                };
                units += 1;
                let item = match item {
                    Ok(item) => item,
                    Err(_) => {
                        self.output.skipped_invalid += 1;
                        continue;
                    }
                };
                // The old blocking scan inspected at most `limits.entries`
                // entries and stopped the whole walk at the face bound.
                if self.entries >= catalog.limits.entries
                    || self.output.fonts.len() >= catalog.limits.fonts
                {
                    self.output.truncated = true;
                    self.stack.clear();
                    self.listing = None;
                    continue;
                }
                self.entries += 1;
                let path = item.path();
                let extension = path
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                let is_font_extension = FONT_EXTENSIONS.contains(&extension.as_str());
                let metadata = match fs::symlink_metadata(&path) {
                    Ok(metadata) => metadata,
                    Err(_) => {
                        self.output.skipped_invalid += 1;
                        continue;
                    }
                };
                if !metadata.file_type().is_symlink() && !metadata.is_dir() && !is_font_extension
                {
                    continue;
                }
                // File symlinks are readable only when they resolve to a regular
                // file inside a configured root. Directory symlinks are not
                // walked, so a link cannot escape the root.
                let canonical = match path.canonicalize() {
                    Ok(path) => path,
                    Err(_) => {
                        self.output.skipped_invalid += 1;
                        continue;
                    }
                };
                if metadata.file_type().is_symlink() {
                    let inside = canonical.is_file()
                        && self.roots.iter().any(|root| canonical.starts_with(root));
                    if !inside {
                        self.output.skipped_invalid += 1;
                        continue;
                    }
                } else if canonical != path {
                    self.output.skipped_invalid += 1;
                    continue;
                }
                if metadata.is_dir() {
                    if depth < catalog.limits.depth {
                        if self.seen_dirs.insert(path.clone()) {
                            self.stack.push((path, depth + 1));
                        }
                    } else {
                        self.output.truncated = true;
                    }
                    continue;
                }
                let linked = metadata.file_type().is_symlink();
                if !linked && !metadata.is_file() {
                    continue;
                }
                let file_path = if linked { canonical } else { path.clone() };
                if !self.seen_files.insert(file_path.clone()) {
                    continue;
                }
                if !linked && !is_font_extension {
                    continue;
                }
                if linked && !FONT_EXTENSIONS.contains(&extension.as_str()) {
                    continue;
                }
                let (stamp, file_len) = if linked {
                    match fs::metadata(&file_path) {
                        Ok(metadata) if metadata.is_file() => {
                            let stamp = file_stamp(&file_path, &metadata);
                            (stamp, metadata.len())
                        }
                        _ => {
                            self.output.skipped_invalid += 1;
                            continue;
                        }
                    }
                } else {
                    (file_stamp(&file_path, &metadata), metadata.len())
                };
                files += 1;
                page_bytes = page_bytes.saturating_add(file_len.min(usize::MAX as u64) as usize);
                if !self.ingest_file(catalog, &path, &file_path, stamp, file_len, &extension) {
                    // A bound stopped the scan mid-walk. The host registry step
                    // still runs, exactly like the old single-pass scan.
                    self.stack.clear();
                    self.listing = None;
                }
                continue;
            }
            if let Some((directory, depth)) = self.stack.pop() {
                match fs::read_dir(&directory) {
                    Ok(entries) => self.listing = Some(DirectoryListing { entries, depth }),
                    Err(_) => self.output.unavailable_directories += 1,
                }
                continue;
            }
            #[cfg(any(target_os = "windows", test))]
            {
                if self.registry_step(catalog) {
                    units += 1;
                    continue;
                }
            }
            return Ok(true);
        }
    }

    /// Merge host-registry font files after the directory walk, one value per
    /// unit so the page budget also applies to registry work.
    #[cfg(any(target_os = "windows", test))]
    fn registry_step(&mut self, catalog: &FontCatalog) -> bool {
        let Some(source) = &catalog.registry else {
            return false;
        };
        if self.registry.is_none() {
            let read = source.reader.read();
            self.output.registry_unavailable += read.unreadable_keys;
            self.output.truncated |= read.truncated;
            let seen = self
                .seen_files
                .iter()
                .map(|path| font_file_key(path))
                .collect();
            self.registry = Some(RegistryMerge {
                values: read.values,
                index: 0,
                seen,
            });
        }
        let merge = self.registry.as_mut().expect("registry initialized");
        if merge.index >= merge.values.len() {
            return false;
        }
        if self.entries >= catalog.limits.entries || self.output.fonts.len() >= catalog.limits.fonts
        {
            self.output.truncated = true;
            merge.index = merge.values.len();
            return false;
        }
        self.entries += 1;
        let value = merge.values[merge.index].clone();
        merge.index += 1;
        let Some((candidate, extension)) = resolve_registry_font(source, &value) else {
            self.output.skipped_invalid += 1;
            return true;
        };
        let path = match candidate.canonicalize() {
            Ok(path) if path.is_file() => path,
            _ => {
                self.output.skipped_invalid += 1;
                return true;
            }
        };
        if !merge.seen.insert(font_file_key(&path)) {
            return true;
        }
        let metadata = match fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => {
                self.output.skipped_invalid += 1;
                return true;
            }
        };
        let before = self.output.fonts.len();
        let complete = self.ingest_file(
            catalog,
            &candidate,
            &path,
            file_stamp(&path, &metadata),
            metadata.len(),
            &extension,
        );
        self.output.registry_fonts += self.output.fonts.len() - before;
        if !complete {
            if let Some(merge) = &mut self.registry {
                merge.index = merge.values.len();
            }
        }
        true
    }

    /// Loads one already-resolved font file. `source` is the path the opaque ID
    /// is derived from; `file_path` is the canonical file that gets read.
    /// Returns `false` when a bound stopped the scan and the caller must stop.
    fn ingest_file(
        &mut self,
        catalog: &FontCatalog,
        source: &Path,
        file_path: &Path,
        stamp: FileStamp,
        file_len: u64,
        extension: &str,
    ) -> bool {
        let read_limit = if ["ttc", "otc"].contains(&extension) {
            font_collection::MAX_COLLECTION_BYTES
        } else {
            max_font_bytes()
        };
        if file_len > read_limit as u64 {
            self.output.skipped_too_large += 1;
            return true;
        }
        if file_len > catalog.limits.bytes.saturating_sub(self.scanned_bytes) as u64 {
            self.output.truncated = true;
            return false;
        }
        let source_text = source.display().to_string();
        let key = font_file_key(file_path);
        if let Some(cache) = &catalog.cache {
            if let Some(entry) = cache.lookup(&key, &stamp, &source_text) {
                let complete = self.replay(&entry, file_path, catalog.limits, file_len);
                if complete {
                    self.cache_entries.insert(key, entry);
                }
                return complete;
            }
        }
        let bytes = match storage::read_bounded(file_path, read_limit) {
            Ok(bytes) => bytes,
            Err(_) => {
                self.output.skipped_invalid += 1;
                return true;
            }
        };
        if bytes.len() > catalog.limits.bytes.saturating_sub(self.scanned_bytes) {
            self.output.truncated = true;
            return false;
        }
        self.scanned_bytes += bytes.len();
        let digest = hash(&bytes);
        let collection = bytes.starts_with(b"ttcf");
        let mut entry = CachedFile {
            stamp,
            source: source_text,
            digest: digest.clone(),
            collection,
            error: None,
            faces: Vec::new(),
        };
        let faces = match font_collection::face_count(&bytes) {
            Ok(faces) => faces,
            Err(_) if collection => {
                self.output.skipped_collections += 1;
                entry.error = Some(CachedFileError::Collection);
                self.record_cache(catalog, key, entry);
                return true;
            }
            Err(_) => {
                self.output.skipped_invalid += 1;
                entry.error = Some(CachedFileError::Invalid);
                self.record_cache(catalog, key, entry);
                return true;
            }
        };
        let mut unsupported_collection = false;
        for source_index in 0..faces {
            if self.output.fonts.len() >= catalog.limits.fonts {
                self.output.truncated = true;
                return false;
            }
            let id = hash(format!("{}\0{digest}\0{source_index}", source.display()).as_bytes());
            let font = (|| {
                if collection {
                    font_collection::plan(&bytes, source_index)?;
                }
                describe(&bytes, id.clone(), source_index)
            })();
            match font {
                Ok(font) => {
                    self.grants.insert(
                        font.id.clone(),
                        Grant {
                            path: file_path.to_path_buf(),
                            digest: digest.clone(),
                            font: font.clone(),
                            collection,
                        },
                    );
                    self.output.fonts.push(font.clone());
                    entry.faces.push(CachedFace::Face { font });
                }
                Err(error) if error.code == "FONT_COLLECTION_UNSUPPORTED" => {
                    unsupported_collection = true;
                    entry.faces.push(CachedFace::UnsupportedCollection);
                }
                Err(error) if error.code == "FONT_TOO_LARGE" => {
                    self.output.skipped_too_large += 1;
                    entry.faces.push(CachedFace::TooLarge);
                }
                Err(_) => {
                    self.output.skipped_invalid += 1;
                    entry.faces.push(CachedFace::Invalid);
                }
            }
        }
        if unsupported_collection {
            self.output.skipped_collections += 1;
        }
        self.record_cache(catalog, key, entry);
        true
    }

    /// Replay a validated cache entry with the same per-face order and bounds
    /// as a fresh parse, so counters and truncation stay identical.
    fn replay(
        &mut self,
        entry: &CachedFile,
        file_path: &Path,
        limits: Limits,
        file_len: u64,
    ) -> bool {
        self.scanned_bytes += file_len.min(usize::MAX as u64) as usize;
        if let Some(error) = &entry.error {
            match error {
                CachedFileError::Collection => self.output.skipped_collections += 1,
                CachedFileError::Invalid => self.output.skipped_invalid += 1,
            }
            return true;
        }
        let mut unsupported_collection = false;
        for face in &entry.faces {
            if self.output.fonts.len() >= limits.fonts {
                self.output.truncated = true;
                return false;
            }
            match face {
                CachedFace::Face { font } => {
                    self.grants.insert(
                        font.id.clone(),
                        Grant {
                            path: file_path.to_path_buf(),
                            digest: entry.digest.clone(),
                            font: font.clone(),
                            collection: entry.collection,
                        },
                    );
                    self.output.fonts.push(font.clone());
                }
                CachedFace::UnsupportedCollection => unsupported_collection = true,
                CachedFace::TooLarge => self.output.skipped_too_large += 1,
                CachedFace::Invalid => self.output.skipped_invalid += 1,
            }
        }
        if unsupported_collection {
            self.output.skipped_collections += 1;
        }
        true
    }

    fn record_cache(&mut self, catalog: &FontCatalog, key: String, entry: CachedFile) {
        if catalog.cache.is_some() {
            self.cache_entries.insert(key, Arc::new(entry));
            self.cache_dirty = true;
        }
    }

    fn finish(&mut self, catalog: &FontCatalog) -> Result<FontList> {
        self.output.fonts.sort_by(|a, b| {
            (&a.family, &a.style, &a.postscript, &a.id).cmp(&(
                &b.family,
                &b.style,
                &b.postscript,
                &b.id,
            ))
        });
        if let Some(cache) = &catalog.cache {
            // A truncated walk never recorded every installed file, so it must
            // not claim the observed set is the whole cache. Also rewrite when
            // previously cached files disappeared from disk even if all
            // remaining files were cache hits.
            if !self.output.truncated
                && (self.cache_dirty || cache.differs_from(&self.cache_entries))
            {
                cache.store(std::mem::take(&mut self.cache_entries));
            }
        }
        *catalog
            .grants
            .lock()
            .map_err(|_| error("FONT_UNAVAILABLE", "Font catalog is unavailable"))? =
            std::mem::take(&mut self.grants);
        self.output.complete = true;
        self.output.scan_id = None;
        Ok(std::mem::take(&mut self.output))
    }

    fn page(&self, complete: bool) -> FontList {
        FontList {
            fonts: self.output.fonts.clone(),
            truncated: self.output.truncated,
            skipped_collections: self.output.skipped_collections,
            skipped_invalid: self.output.skipped_invalid,
            skipped_too_large: self.output.skipped_too_large,
            unavailable_directories: self.output.unavailable_directories,
            #[cfg(any(target_os = "windows", test))]
            font_limit: self.output.font_limit,
            #[cfg(any(target_os = "windows", test))]
            registry_fonts: self.output.registry_fonts,
            #[cfg(any(target_os = "windows", test))]
            registry_unavailable: self.output.registry_unavailable,
            scan_id: (!complete).then(|| self.id.clone()),
            complete,
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static N: AtomicU64 = AtomicU64::new(0);
            let root = std::env::temp_dir().join(format!(
                "forma-fonts-{}-{}",
                std::process::id(),
                N.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            Self(root.canonicalize().unwrap())
        }
        fn font(&self) -> PathBuf {
            let target = self.0.join("fixture.ttf");
            fs::copy(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf"),
                &target,
            )
            .unwrap();
            target
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn mac_roman_names_require_printable_ascii_and_the_exact_platform() {
        use futureox_design_kernel::font::sfnt::ascii_mac_roman_name;
        use ttf_parser::{PlatformId, name::Name};

        let record = Name {
            platform_id: PlatformId::Macintosh,
            encoding_id: 0,
            language_id: 0,
            name_id: ttf_parser::name_id::FAMILY,
            name: b"  Helvetica  ",
        };
        assert_eq!(ascii_mac_roman_name(record), Some("Helvetica"));
        assert_eq!(
            ascii_mac_roman_name(Name {
                platform_id: PlatformId::Windows,
                ..record
            }),
            None
        );
        assert_eq!(
            ascii_mac_roman_name(Name {
                encoding_id: 1,
                ..record
            }),
            None
        );
        for bytes in [
            b"".as_slice(),
            b"   ",
            b"Helvetica\x80",
            b"Hel\0vetica",
            b"\nHelvetica",
            b"Helvetica\x7f",
            &[b'A'; 201],
        ] {
            assert_eq!(
                ascii_mac_roman_name(Name {
                    name: bytes,
                    ..record
                }),
                None
            );
        }
    }

    #[test]
    fn listed_font_bytes_are_exact_and_paths_are_not_renderer_capabilities() {
        let f = Fixture::new();
        let path = f.font();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        assert!(catalog.read(path.to_str().unwrap()).is_err());
        let result = catalog.list().unwrap();
        assert_eq!(result.fonts.len(), 1);
        assert!(!result.truncated);
        assert!(result.fonts[0].family.contains("Noto Sans SC"));
        let read = catalog.read(&result.fonts[0].id).unwrap();
        assert_eq!(read.font.index, 0);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(read.data)
                .unwrap(),
            fs::read(&path).unwrap()
        );
        assert!(
            !serde_json::to_string(&result)
                .unwrap()
                .contains(f.0.to_str().unwrap())
        );
        assert!(catalog.read(&"0".repeat(64)).is_err());
        fs::write(&path, b"changed").unwrap();
        assert_eq!(
            catalog.read(&result.fonts[0].id).unwrap_err().code,
            "FONT_CHANGED"
        );
    }
    #[test]
    fn legacy_x86_shani_cached_font_digest_reads_unchanged_bytes_and_rejects_changes() {
        let f = Fixture::new();
        let path = f.font();
        let bytes = fs::read(&path).unwrap();
        let legacy = crate::legacy_hash(&bytes);
        assert_ne!(legacy, hash(&bytes));
        let cache_path = f.0.join("font-catalog.json");
        {
            let catalog =
                FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache_path.clone());
            assert_eq!(catalog.list().unwrap().fonts.len(), 1);
        }
        let mut cache: FontCacheFile =
            serde_json::from_slice(&fs::read(&cache_path).unwrap()).unwrap();
        assert_eq!(cache.entries.len(), 1);
        cache.entries[0].1.digest = legacy;
        fs::write(&cache_path, serde_json::to_vec(&cache).unwrap()).unwrap();

        let upgraded = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache_path);
        let listed = upgraded.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        let read = upgraded.read(&listed.fonts[0].id).unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(read.data)
                .unwrap(),
            bytes
        );
        fs::write(&path, b"changed").unwrap();
        assert_eq!(
            upgraded.read(&listed.fonts[0].id).unwrap_err().code,
            "FONT_CHANGED"
        );
    }
    #[test]
    fn collections_invalid_and_oversized_fonts_are_explicit() {
        let f = Fixture::new();
        fs::write(f.0.join("collection.ttc"), b"ttcf").unwrap();
        fs::write(f.0.join("renamed.ttf"), b"ttcf").unwrap();
        fs::write(f.0.join("invalid.otf"), b"not a font").unwrap();
        fs::File::create(f.0.join("oversized.ttf"))
            .unwrap()
            .set_len(max_font_bytes() as u64 + 1)
            .unwrap();
        let result = FontCatalog::for_directories(vec![f.0.clone()])
            .list()
            .unwrap();
        assert_eq!(result.skipped_collections, 2);
        assert_eq!(result.skipped_invalid, 1);
        assert_eq!(result.skipped_too_large, 1);
        assert!(result.fonts.is_empty());
    }
    #[test]
    fn collection_catalog_selects_the_requested_face_and_rechecks_source_hash() {
        let f = Fixture::new();
        let source = crate::font_collection::two_face_fixture();
        let path = f.0.join("two-faces.ttc");
        fs::write(&path, &source).unwrap();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        let result = catalog.list().unwrap();
        assert_eq!(result.fonts.len(), 2);
        assert_eq!(result.skipped_collections, 0);
        assert_ne!(result.fonts[0].id, result.fonts[1].id);
        let one = result
            .fonts
            .iter()
            .find(|font| font.source_index == 1)
            .unwrap();
        assert_eq!(one.index, 1);
        assert!(one.family.contains("Moto"));
        let imported = catalog.read(&one.id).unwrap();
        assert_eq!(imported.index, 0);
        assert_eq!(imported.source_index, 1);
        assert!(imported.extracted);
        let extracted = base64::engine::general_purpose::STANDARD
            .decode(imported.data)
            .unwrap();
        let face = ttf_parser::Face::parse(&extracted, 0).unwrap();
        assert_eq!(
            name(
                &face,
                &[
                    ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                    ttf_parser::name_id::FAMILY
                ]
            )
            .unwrap(),
            one.family
        );
        let mut changed = source;
        changed[4] = 3;
        fs::write(&path, changed).unwrap();
        assert_eq!(catalog.read(&one.id).unwrap_err().code, "FONT_CHANGED");
    }

    /// Explicit opt-in real-system read only check; ordinary fixture tests stay
    /// portable and do not depend on what fonts happen to be installed.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires installed macOS collection fonts; run explicitly for local acceptance"]
    fn mac_collection_face_loads_and_shapes_in_existing_kernel() {
        let path = std::path::Path::new("/System/Library/Fonts/Hiragino Sans GB.ttc");
        let source = storage::read_bounded(path, font_collection::MAX_COLLECTION_BYTES).unwrap();
        let mut checked = None;
        for index in 0..font_collection::face_count(&source).unwrap() {
            let Ok(extracted) = font_collection::extract(&source, index) else {
                continue;
            };
            let metadata = describe(&source, "fixture".into(), index).unwrap();
            let mut engine = futureox_design_kernel::renderer::Engine::new();
            engine.load_font(&extracted).unwrap();
            let node: futureox_design_kernel::scene::Node = serde_json::from_value(serde_json::json!({"id":"text","kind":"text","width":400,"height":50,"text":"本地精确画布 ABC","fontSize":24})).unwrap();
            let layout = engine.fonts.node_layout(&node, None).unwrap();
            assert!(!layout.glyphs.is_empty());
            assert!(layout.width > 0.);
            assert!(!layout.path.commands.is_empty());
            checked = Some((
                index,
                metadata.family,
                metadata.style,
                extracted.len(),
                layout.glyphs.len(),
            ));
            // Prefer a nonzero source face to prove face-zero-only kernel support
            // does not accidentally select the first collection face.
            if index > 0 {
                break;
            }
        }
        let checked = checked.expect("A bounded unsigned Hiragino Sans GB face must import");
        eprintln!(
            "MAC_COLLECTION_KERNEL {{ sourceIndex: {}, family: {:?}, style: {:?}, bytes: {}, glyphs: {} }}",
            checked.0, checked.1, checked.2, checked.3, checked.4
        );
    }
    #[test]
    fn entry_depth_and_total_read_budgets_report_partial_results() {
        let f = Fixture::new();
        let path = f.font();
        let mut catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        catalog.limits.bytes = 1;
        assert!(catalog.list().unwrap().truncated);
        catalog.limits = LIMITS;
        catalog.limits.entries = 0;
        assert!(catalog.list().unwrap().truncated);
        fs::remove_file(path).unwrap();
        fs::create_dir(f.0.join("child")).unwrap();
        catalog.limits = LIMITS;
        catalog.limits.depth = 0;
        assert!(catalog.list().unwrap().truncated);
    }
    #[cfg(unix)]
    #[test]
    fn symlink_files_are_never_imported() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let path = f.font();
        let other = Fixture::new();
        symlink(&path, other.0.join("link.ttf")).unwrap();
        let result = FontCatalog::for_directories(vec![other.0.clone()])
            .list()
            .unwrap();
        assert!(result.fonts.is_empty());
        assert_eq!(result.skipped_invalid, 1);
    }
    #[cfg(unix)]
    #[test]
    fn symlink_inside_the_root_is_listed_once() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let path = f.font();
        symlink(&path, f.0.join("alias.ttf")).unwrap();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert_eq!(listed.skipped_invalid, 0);
        let bytes = catalog.read(&listed.fonts[0].id).unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(bytes.data)
                .unwrap(),
            fs::read(&path).unwrap()
        );
    }
    #[test]
    fn bundled_noto_face_reports_weight_axis() {
        let f = Fixture::new();
        f.font();
        let listed = FontCatalog::for_directories(vec![f.0.clone()])
            .list()
            .unwrap();
        assert_eq!(listed.fonts.len(), 1);
        let font = &listed.fonts[0];
        assert!(font.variable, "{font:?}");
        assert!(
            font.axes
                .iter()
                .any(|axis| axis.tag == "wght" && axis.min <= 200. && axis.max >= 700.)
        );
        assert!((1..=1000).contains(&font.weight));
    }
    struct SyntheticRegistry(RegistryFonts);
    impl RegistryReader for SyntheticRegistry {
        fn read(&self) -> RegistryFonts {
            self.0.clone()
        }
    }
    fn registry_values(values: &[&str]) -> RegistryFonts {
        RegistryFonts {
            values: values.iter().map(|value| (*value).to_string()).collect(),
            truncated: false,
            unreadable_keys: 0,
        }
    }
    /// Registry-backed catalog whose directory roots are explicit, so a test
    /// proves exactly which source surfaced a face.
    fn registry_catalog(roots: Vec<PathBuf>, base: &Path, read: RegistryFonts) -> FontCatalog {
        FontCatalog {
            roots: Some(roots),
            registry: Some(RegistrySource {
                base: base.to_path_buf(),
                user_base: None,
                windir: None,
                local_app_data: None,
                user_profile: None,
                reader: Box::new(SyntheticRegistry(read)),
            }),
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
            cache: None,
            scans: Mutex::new(ScanState::default()),
            scans_ready: Condvar::new(),
            advance_hook: None,
        }
    }

    #[test]
    fn registry_root_detection_is_text_based() {
        for rooted in [
            r"C:\Windows\Fonts\arial.ttf",
            r"c:/windows/fonts/arial.ttf",
            r"\\server\share\font.ttf",
            "//server/share/font.ttf",
        ] {
            assert!(rooted_font_path(rooted), "{rooted}");
        }
        #[cfg(unix)]
        assert!(rooted_font_path("/usr/share/fonts/f.ttf"));
        for relative in ["arial.ttf", "Fonts/arial.ttf", "C:arial.ttf", ""] {
            assert!(!rooted_font_path(relative), "{relative}");
        }
    }

    #[test]
    fn font_file_keys_fold_case_on_windows_only() {
        let key = font_file_key(Path::new("/Fonts/Arial.TTF"));
        if cfg!(windows) {
            assert_eq!(key, "/fonts/arial.ttf");
        } else {
            assert_eq!(key, "/Fonts/Arial.TTF");
        }
    }

    #[test]
    fn registry_values_discover_relative_and_absolute_font_files() {
        let f = Fixture::new();
        let path = f.font();
        let second = f.0.join("second.ttf");
        fs::copy(&path, &second).unwrap();
        // No scanned root: only the registry can surface these files.
        let catalog = registry_catalog(
            Vec::new(),
            &f.0,
            registry_values(&["fixture.ttf", second.to_str().unwrap()]),
        );
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 2, "{listed:?}");
        assert_eq!(listed.registry_fonts, 2);
        assert_eq!(listed.skipped_invalid, 0);
        assert!(!listed.truncated);
        let imported = catalog
            .read(&listed.fonts[0].id)
            .expect("registry font is readable");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(imported.data)
                .unwrap()
                .len(),
            fs::read(&path).unwrap().len()
        );
    }

    #[test]
    fn registry_files_already_scanned_are_not_listed_twice() {
        let f = Fixture::new();
        let path = f.font();
        let catalog = registry_catalog(
            vec![f.0.clone()],
            &f.0,
            registry_values(&["fixture.ttf", path.to_str().unwrap()]),
        );
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert_eq!(listed.registry_fonts, 0);
    }

    #[test]
    fn registry_missing_and_unsupported_values_are_skipped() {
        let f = Fixture::new();
        f.font();
        let catalog = registry_catalog(
            Vec::new(),
            &f.0,
            registry_values(&["missing.ttf", "fixture.woff", "", "   ", "fixture.ttf"]),
        );
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert_eq!(listed.skipped_invalid, 4);
        assert!(!listed.truncated);
    }

    #[test]
    fn registry_entry_face_and_value_bounds_report_truncation() {
        let f = Fixture::new();
        let path = f.font();
        fs::copy(&path, f.0.join("second.ttf")).unwrap();
        let values = registry_values(&["fixture.ttf", "second.ttf"]);
        let mut catalog = registry_catalog(Vec::new(), &f.0, values.clone());
        catalog.limits.entries = 1;
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert!(listed.truncated);
        catalog.limits = LIMITS;
        catalog.limits.fonts = 1;
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert_eq!(listed.font_limit, 1);
        assert!(listed.truncated);
        let mut read = values;
        read.truncated = true;
        read.unreadable_keys = 1;
        let listed = registry_catalog(Vec::new(), &f.0, read).list().unwrap();
        assert!(listed.truncated);
        assert_eq!(listed.registry_unavailable, 1);
    }

    /// Bounded read of this machine's real font registry. No specific family or
    /// file is assumed, so it stays valid on any Windows install.
    #[cfg(windows)]
    #[test]
    fn windows_registry_font_values_are_bounded_and_resolve_installed_files() {
        let source = system_registry_source().expect("Windows registry source");
        let read = source.reader.read();
        assert!(read.values.len() <= REGISTRY_VALUE_LIMIT);
        assert!(!read.truncated, "value bound must cover a stock install");
        assert!(read.values.len() + read.unreadable_keys <= REGISTRY_VALUE_LIMIT + 2);
        if read.values.is_empty() {
            return;
        }
        let resolved = read
            .values
            .iter()
            .filter_map(|value| resolve_registry_font(&source, value).map(|(path, _)| path))
            .filter(|path| path.is_file())
            .count();
        eprintln!(
            "WINDOWS_REGISTRY_FONTS {{ values: {}, resolvedFiles: {}, unavailableKeys: {}, truncated: {} }}",
            read.values.len(),
            resolved,
            read.unreadable_keys,
            read.truncated
        );
        assert!(resolved > 0, "a Windows install registers font files");
    }

    /// Explicit opt-in end-to-end read of the real directories and registry.
    #[cfg(windows)]
    #[test]
    #[ignore = "reads real installed fonts; run explicitly for local acceptance"]
    fn windows_system_catalog_lists_registry_fonts() {
        let listed = FontCatalog::system().list().unwrap();
        eprintln!(
            "WINDOWS_SYSTEM_FONTS {{ faces: {}, registryFaces: {}, registryUnavailable: {}, truncated: {}, limit: {}, skippedInvalid: {} }}",
            listed.fonts.len(),
            listed.registry_fonts,
            listed.registry_unavailable,
            listed.truncated,
            listed.font_limit,
            listed.skipped_invalid
        );
        assert!(!listed.fonts.is_empty());
        assert!(listed.fonts.len() <= listed.font_limit);
        assert!(listed.fonts.iter().all(|font| font.id.len() == 64));
        // Only the real registry may surface faces here, proving a custom-path
        // registration is listable and readable without a directory scan.
        let registry_only = FontCatalog {
            roots: Some(Vec::new()),
            registry: system_registry_source(),
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
            cache: None,
            scans: Mutex::new(ScanState::default()),
            scans_ready: Condvar::new(),
            advance_hook: None,
        };
        let registry_listed = registry_only.list().unwrap();
        assert_eq!(registry_listed.fonts.len(), registry_listed.registry_fonts);
        let font = registry_listed.fonts.first().expect("registered fonts");
        let read = registry_only.read(&font.id).expect("registry font bytes");
        assert!(!read.data.is_empty());
        eprintln!(
            "WINDOWS_REGISTRY_ONLY {{ faces: {}, firstFamily: {:?} }}",
            registry_listed.fonts.len(),
            font.family
        );
    }

    #[cfg(windows)]
    #[test]
    fn registry_dedupe_folds_path_case_on_windows() {
        let f = Fixture::new();
        let path = f.font();
        let upper = path.to_string_lossy().to_ascii_uppercase();
        let catalog = registry_catalog(vec![f.0.clone()], &f.0, registry_values(&[&upper]));
        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 1);
        assert_eq!(listed.registry_fonts, 0);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_roots_cover_usr_share_and_dejavu_styles() {
        let roots = system_roots().expect("linux font roots");
        assert!(
            roots
                .iter()
                .any(|path| path == Path::new("/usr/share/fonts"))
        );
        assert!(
            roots
                .iter()
                .any(|path| path == Path::new("/usr/local/share/fonts"))
        );
        let dejavu = Path::new("/usr/share/fonts/truetype/dejavu");
        if !dejavu.join("DejaVuSans.ttf").is_file() {
            return;
        }
        let listed = FontCatalog::for_directories(vec![dejavu.to_path_buf()])
            .list()
            .unwrap();
        let regular = listed
            .fonts
            .iter()
            .find(|font| font.postscript == "DejaVuSans")
            .expect("DejaVu Sans");
        assert_eq!(regular.weight, 400);
        assert!(!regular.italic);
        assert!(!regular.variable);
        let bold = listed
            .fonts
            .iter()
            .find(|font| font.postscript == "DejaVuSans-Bold")
            .expect("DejaVu Sans Bold");
        assert_eq!(bold.weight, 700);
        assert!(listed.fonts.iter().any(|font| font.italic));
    }

    fn set_modified(path: &Path, modified: std::time::SystemTime) {
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
    }

    /// A persisted cache keyed by path+size+mtime+file identity must replay
    /// faces without reading the file, while read-time hashing still fails
    /// closed for a changed source and a changed stamp forces a real rescan.
    #[test]
    fn persisted_font_cache_skips_unchanged_files_and_revalidates_changed_ones() {
        let f = Fixture::new();
        let path = f.font();
        let cache = f.0.join("font-catalog-v1.json");
        let first_catalog =
            FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache.clone());
        let first = first_catalog.list().unwrap();
        assert_eq!(first.fonts.len(), 1);
        assert!(first.complete);
        assert!(cache.is_file(), "a complete scan persists the cache");
        let metadata = fs::metadata(&path).unwrap();
        let modified = metadata.modified().unwrap();
        // Equal-length garbage with the original timestamp: a cache hit must
        // replay parsed faces instead of reading this file.
        fs::write(&path, vec![b'x'; metadata.len() as usize]).unwrap();
        set_modified(&path, modified);
        let second_catalog =
            FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache.clone());
        let second = second_catalog.list().unwrap();
        assert_eq!(second.fonts.len(), 1);
        assert_eq!(second.fonts[0].id, first.fonts[0].id);
        assert_eq!(second.fonts[0].family, first.fonts[0].family);
        // The identity is still the original SHA-256; a read detects tampering.
        assert_eq!(
            second_catalog.read(&second.fonts[0].id).unwrap_err().code,
            "FONT_CHANGED"
        );
        // A changed timestamp invalidates the entry and the garbage is rejected.
        set_modified(&path, modified + std::time::Duration::from_secs(2));
        let third = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache)
            .list()
            .unwrap();
        assert_eq!(third.fonts.len(), 0);
        assert_eq!(third.skipped_invalid, 1);
    }

    /// A size change alone (timestamp untouched) must invalidate the persisted
    /// entry, so the cache never replays metadata for different file bytes.
    #[test]
    fn font_cache_entry_is_revalidated_by_size_alone() {
        let f = Fixture::new();
        let path = f.font();
        let original = fs::read(&path).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let cache = f.0.join("font-catalog-v1.json");
        let first = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache.clone())
            .list()
            .unwrap();
        assert_eq!(first.fonts.len(), 1);
        assert!(cache.is_file());
        fs::write(&path, vec![b'x'; original.len() - 1]).unwrap();
        set_modified(&path, modified);
        let second = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache)
            .list()
            .unwrap();
        assert_eq!(second.fonts.len(), 0);
        assert_eq!(second.skipped_invalid, 1);
    }

    fn test_cached_file(source: &str) -> CachedFile {
        CachedFile {
            stamp: FileStamp {
                len: 1,
                modified_secs: 2,
                modified_nanos: 3,
                file_id: "4:5".into(),
            },
            source: source.into(),
            digest: hash(b"font bytes"),
            collection: false,
            error: None,
            faces: vec![CachedFace::Invalid],
        }
    }

    #[test]
    fn font_cache_store_updates_memory_when_persistence_fails() {
        let f = Fixture::new();
        let cache_path = f.0.join("missing").join("font-catalog-v1.json");
        let cache = FontCache::new(cache_path.clone());
        let entry = test_cached_file("/font.ttf");
        let mut entries = HashMap::new();
        entries.insert("/font.ttf".into(), Arc::new(entry.clone()));
        cache.store(entries);
        let hit = cache
            .lookup("/font.ttf", &entry.stamp, "/font.ttf")
            .expect("in-memory state is updated even when the best-effort write fails");
        assert_eq!(hit.digest, entry.digest);
        assert!(!cache_path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn font_cache_store_does_not_hold_state_lock_across_disk_write() {
        let f = Fixture::new();
        let cache_path = f.0.join("font-catalog-v1.json");
        let temporary = cache_path.with_extension("tmp");
        let Ok(status) = std::process::Command::new("mkfifo")
            .arg(&temporary)
            .status()
        else {
            return;
        };
        if !status.success() {
            return;
        }
        let cache = std::sync::Arc::new(FontCache::new(cache_path.clone()));
        let entry = test_cached_file("/font.ttf");
        let observed = {
            let mut entries = HashMap::new();
            entries.insert("/font.ttf".into(), Arc::new(entry.clone()));
            entries
        };
        let writer = {
            let cache = cache.clone();
            let entries = observed.clone();
            std::thread::spawn(move || cache.store(entries))
        };
        let (sent, received) = std::sync::mpsc::channel();
        let lookup = {
            let cache = cache.clone();
            let stamp = entry.stamp.clone();
            std::thread::spawn(move || {
                loop {
                    if cache.lookup("/font.ttf", &stamp, "/font.ttf").is_some() {
                        let _ = sent.send(());
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            })
        };
        // The writer blocks opening the FIFO for writing. A short state lock
        // lets this lookup observe the updated entries before the write ends.
        let unblocked = received
            .recv_timeout(std::time::Duration::from_secs(2))
            .is_ok();
        let reader = fs::OpenOptions::new()
            .read(true)
            .open(&temporary)
            .expect("reader unblocks the FIFO writer");
        writer.join().unwrap();
        lookup.join().unwrap();
        drop(reader);
        assert!(
            unblocked,
            "lookup waited for the cache disk write instead of only the state swap"
        );
    }

    #[test]
    fn corrupt_or_future_font_cache_is_rebuilt_from_files() {
        let f = Fixture::new();
        f.font();
        let cache = f.0.join("font-catalog-v1.json");
        let contents: [&[u8]; 3] = [
            b"{not json",
            br#"{"version":999,"platform":"other","entries":[]}"#,
            br#"{"version":1,"platform":"other","entries":[]}"#,
        ];
        for (index, bytes) in contents.iter().enumerate() {
            fs::write(&cache, bytes).unwrap();
            let listed = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache.clone())
                .list()
                .unwrap();
            assert_eq!(listed.fonts.len(), 1, "case {index}");
            let rebuilt: serde_json::Value =
                serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
            assert_eq!(rebuilt["version"], 2);
            assert_eq!(rebuilt["platform"], std::env::consts::OS);
        }
    }

    /// Chunked enumeration must converge to exactly the single-pass result:
    /// same faces/ids, counters and truncation, whichever chunk boundary the
    /// budget lands on.
    #[test]
    fn chunked_font_scans_resume_to_the_single_pass_result() {
        let f = Fixture::new();
        let source = f.font();
        for name in ["first.ttf", "second.ttf", "third.ttf"] {
            fs::copy(&source, f.0.join(name)).unwrap();
        }
        fs::write(f.0.join("invalid.otf"), b"not a font").unwrap();
        let catalog =
            FontCatalog::for_directories_with_cache(vec![f.0.clone()], f.0.join("cache.json"));
        let expected = catalog.list().unwrap();
        // fixture.ttf plus the three copies above are four readable faces.
        assert_eq!(expected.fonts.len(), 4);
        let cancel = AtomicBool::new(false);
        let budget = PageBudget {
            files: 1,
            entries: 1,
            bytes: 1,
            time: std::time::Duration::ZERO,
        };
        let mut page = catalog
            .scan_page(false, None, Some(budget), &cancel)
            .unwrap();
        assert!(!page.complete);
        assert!(page.scan_id.is_some());
        let mut chunks = 0;
        while !page.complete {
            chunks += 1;
            assert!(chunks < 64, "chunked scan did not converge");
            page = catalog
                .scan_page(false, page.scan_id.as_deref(), Some(budget), &cancel)
                .unwrap();
        }
        assert!(page.scan_id.is_none());
        assert_eq!(page.fonts, expected.fonts);
        assert_eq!(page.truncated, expected.truncated);
        assert_eq!(page.skipped_invalid, expected.skipped_invalid);
        assert_eq!(
            page.unavailable_directories,
            expected.unavailable_directories
        );
    }

    /// The explicit refresh action must abandon an in-progress continuation
    /// and return a complete enumeration immediately.
    #[test]
    fn fresh_list_page_restarts_an_in_progress_scan() {
        let f = Fixture::new();
        let source = f.font();
        fs::copy(&source, f.0.join("second.ttf")).unwrap();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        let expected = catalog.list().unwrap();
        let cancel = AtomicBool::new(false);
        let first = catalog
            .scan_page(
                false,
                None,
                Some(PageBudget {
                    files: 1,
                    entries: 1,
                    bytes: 1,
                    time: std::time::Duration::ZERO,
                }),
                &cancel,
            )
            .unwrap();
        assert!(!first.complete);
        let refreshed = catalog.scan_page(true, None, None, &cancel).unwrap();
        assert!(refreshed.complete);
        assert_eq!(refreshed.fonts, expected.fonts);
    }

    #[test]
    fn persisted_font_cache_evicts_deleted_fonts_even_when_surviving_files_hit_cache() {
        let f = Fixture::new();
        let first_path = f.font();
        let second_path = f.0.join("second.ttf");
        fs::copy(&first_path, &second_path).unwrap();
        let cache = f.0.join("font-catalog-v1.json");

        let catalog = FontCatalog::for_directories_with_cache(vec![f.0.clone()], cache.clone());
        let initial = catalog.list().unwrap();
        assert_eq!(initial.fonts.len(), 2);
        let initial_disk: serde_json::Value =
            serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
        assert_eq!(initial_disk["entries"].as_array().unwrap().len(), 2);

        // Delete one font while the surviving font remains an untouched cache hit.
        fs::remove_file(&second_path).unwrap();
        let after_one_delete = catalog.list().unwrap();
        assert_eq!(after_one_delete.fonts.len(), 1);
        let after_one_disk: serde_json::Value =
            serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
        assert_eq!(after_one_disk["entries"].as_array().unwrap().len(), 1);

        // Delete the remaining font so the observed set is empty.
        fs::remove_file(&first_path).unwrap();
        let after_all_deleted = catalog.list().unwrap();
        assert!(after_all_deleted.fonts.is_empty());
        let after_all_disk: serde_json::Value =
            serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
        assert!(after_all_disk["entries"].as_array().unwrap().is_empty());
    }

    #[test]
    fn mismatched_scan_id_returns_stale_without_disturbing_active_scan() {
        let f = Fixture::new();
        let source = f.font();
        fs::copy(&source, f.0.join("second.ttf")).unwrap();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        let expected = catalog.list().unwrap();
        let cancel = AtomicBool::new(false);
        let budget = PageBudget {
            files: 1,
            entries: 1,
            bytes: 1,
            time: std::time::Duration::ZERO,
        };
        let page1 = catalog
            .scan_page(false, None, Some(budget), &cancel)
            .unwrap();
        assert!(!page1.complete);
        let active_id = page1.scan_id.clone().expect("active scan id");

        let stale = catalog
            .scan_page(false, Some("0000000000000000"), Some(budget), &cancel)
            .unwrap_err();
        assert_eq!(stale.code, "FONT_SCAN_STALE");

        let mut page = page1;
        let mut steps = 0;
        while !page.complete {
            steps += 1;
            assert!(steps < 32);
            page = catalog
                .scan_page(false, Some(&active_id), Some(budget), &cancel)
                .unwrap();
        }
        assert_eq!(page.fonts, expected.fonts);
    }

    struct AdvanceGate {
        entered: Mutex<bool>,
        entered_ready: Condvar,
        released: Mutex<bool>,
        released_ready: Condvar,
        calls: std::sync::atomic::AtomicUsize,
    }
    impl AdvanceGate {
        fn new() -> std::sync::Arc<Self> {
            std::sync::Arc::new(Self {
                entered: Mutex::new(false),
                entered_ready: Condvar::new(),
                released: Mutex::new(false),
                released_ready: Condvar::new(),
                calls: std::sync::atomic::AtomicUsize::new(0),
            })
        }
        fn hook(gate: &std::sync::Arc<Self>) -> std::sync::Arc<dyn Fn() + Send + Sync> {
            let gate = gate.clone();
            std::sync::Arc::new(move || {
                gate.calls.fetch_add(1, Ordering::SeqCst);
                {
                    let mut entered = gate.entered.lock().unwrap();
                    *entered = true;
                    gate.entered_ready.notify_all();
                }
                let mut released = gate.released.lock().unwrap();
                while !*released {
                    released = gate.released_ready.wait(released).unwrap();
                }
            })
        }
        fn wait_entered(&self, timeout: std::time::Duration) -> bool {
            let deadline = Instant::now() + timeout;
            let mut entered = self.entered.lock().unwrap();
            loop {
                if *entered {
                    return true;
                }
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    return false;
                };
                if remaining.is_zero() {
                    return false;
                }
                let (guard, result) = self.entered_ready.wait_timeout(entered, remaining).unwrap();
                entered = guard;
                if result.timed_out() && !*entered {
                    return false;
                }
            }
        }
        fn release(&self) {
            let mut released = self.released.lock().unwrap();
            *released = true;
            self.released_ready.notify_all();
        }
        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }
    struct ReleaseGateOnDrop(std::sync::Arc<AdvanceGate>);
    impl Drop for ReleaseGateOnDrop {
        fn drop(&mut self) {
            self.0.release();
        }
    }

    #[test]
    fn scan_page_releases_scans_lock_and_rejects_stale_id_during_advance() {
        let f = Fixture::new();
        let source = f.font();
        fs::copy(&source, f.0.join("second.ttf")).unwrap();
        let gate = AdvanceGate::new();
        let mut catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        catalog.advance_hook = Some(AdvanceGate::hook(&gate));
        let catalog = std::sync::Arc::new(catalog);
        let budget = PageBudget {
            files: 1,
            entries: 1,
            bytes: 1,
            time: std::time::Duration::ZERO,
        };
        let active = {
            let catalog = catalog.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                catalog
                    .scan_page(false, None, Some(budget), &cancel)
                    .map_err(|error| error.code)
            })
        };
        let _release = ReleaseGateOnDrop(gate.clone());
        if !gate.wait_entered(std::time::Duration::from_secs(5)) {
            gate.release();
            panic!("scan did not reach the advance hook");
        }
        let active_id = {
            let state = catalog
                .scans
                .lock()
                .expect("scans mutex must be free while advance does I/O");
            assert!(
                state.session.is_none(),
                "session is checked out during advance"
            );
            state.advancing.clone().expect("active scan id")
        };
        let (stale_tx, stale_rx) = std::sync::mpsc::channel();
        {
            let catalog = catalog.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                let result = catalog
                    .scan_page(false, Some("0000000000000000"), Some(budget), &cancel)
                    .map(|_| ())
                    .map_err(|error| error.code);
                let _ = stale_tx.send(result);
            });
        }
        let stale = match stale_rx.recv_timeout(std::time::Duration::from_secs(2)) {
            Ok(result) => result,
            Err(_) => {
                gate.release();
                panic!("stale scan ID waited for the active advance");
            }
        };
        assert_eq!(stale, Err("FONT_SCAN_STALE"));
        assert_eq!(gate.calls(), 1);
        let (resume_tx, resume_rx) = std::sync::mpsc::channel();
        {
            let catalog = catalog.clone();
            let active_id = active_id.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                let result = catalog
                    .scan_page(false, Some(&active_id), None, &cancel)
                    .map_err(|error| error.code);
                let _ = resume_tx.send(result);
            });
        }
        assert!(
            resume_rx
                .recv_timeout(std::time::Duration::from_millis(100))
                .is_err(),
            "same-ID resume overlapped the active advance"
        );
        assert_eq!(gate.calls(), 1, "two advances ran at the same time");
        gate.release();
        let page = active.join().expect("scan thread").expect("first page");
        assert!(!page.complete);
        assert_eq!(page.scan_id.as_deref(), Some(active_id.as_str()));
        assert_eq!(page.fonts.len(), 1);
        // Partial pages publish grants before the scan completes.
        assert!(catalog.read(&page.fonts[0].id).is_ok());
        let completed = resume_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("resumed scan")
            .expect("complete page");
        assert!(completed.complete);
        assert_eq!(completed.fonts.len(), 2);
        assert_eq!(gate.calls(), 2);
    }

    #[test]
    fn concurrent_fresh_scan_waits_and_supersedes_the_active_scan() {
        let f = Fixture::new();
        let source = f.font();
        fs::copy(&source, f.0.join("second.ttf")).unwrap();
        let gate = AdvanceGate::new();
        let mut catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        catalog.advance_hook = Some(AdvanceGate::hook(&gate));
        let catalog = std::sync::Arc::new(catalog);
        let budget = PageBudget {
            files: 1,
            entries: 1,
            bytes: 1,
            time: std::time::Duration::ZERO,
        };
        let active = {
            let catalog = catalog.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                catalog
                    .scan_page(false, None, Some(budget), &cancel)
                    .map_err(|error| error.code)
            })
        };
        let _release = ReleaseGateOnDrop(gate.clone());
        if !gate.wait_entered(std::time::Duration::from_secs(5)) {
            gate.release();
            panic!("scan did not reach the advance hook");
        }
        let active_id = catalog
            .scans
            .lock()
            .expect("scans mutex free")
            .advancing
            .clone()
            .expect("active scan id");
        let (fresh_tx, fresh_rx) = std::sync::mpsc::channel();
        {
            let catalog = catalog.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                let result = catalog
                    .scan_page(true, None, None, &cancel)
                    .map_err(|error| error.code);
                let _ = fresh_tx.send(result);
            });
        }
        assert!(
            fresh_rx
                .recv_timeout(std::time::Duration::from_millis(100))
                .is_err(),
            "fresh scan ran while the active advance was still in flight"
        );
        assert_eq!(gate.calls(), 1, "fresh scan started concurrently");
        gate.release();
        let first = active.join().expect("scan thread").expect("partial page");
        assert!(!first.complete);
        let refreshed = fresh_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("fresh scan")
            .expect("complete page");
        assert!(refreshed.complete);
        assert_eq!(refreshed.fonts.len(), 2);
        assert_eq!(gate.calls(), 2);
        let cancel = AtomicBool::new(false);
        let stale = catalog
            .scan_page(false, Some(&active_id), Some(budget), &cancel)
            .unwrap_err();
        assert_eq!(stale.code, "FONT_SCAN_STALE");
    }

    #[test]
    fn cancelled_scan_page_preserves_the_session_for_same_id_resume() {
        let f = Fixture::new();
        let source = f.font();
        fs::copy(&source, f.0.join("second.ttf")).unwrap();
        let catalog = FontCatalog::for_directories(vec![f.0.clone()]);
        let budget = PageBudget {
            files: 1,
            entries: 1,
            bytes: 1,
            time: std::time::Duration::ZERO,
        };
        let first = catalog
            .scan_page(false, None, Some(budget), &AtomicBool::new(false))
            .unwrap();
        assert!(!first.complete);
        let scan_id = first.scan_id.expect("active scan id");
        let cancelled = AtomicBool::new(true);
        let error = catalog
            .scan_page(false, Some(&scan_id), Some(budget), &cancelled)
            .unwrap_err();
        assert_eq!(error.code, "CANCELLED");
        let resumed = catalog
            .scan_page(false, Some(&scan_id), None, &AtomicBool::new(false))
            .unwrap();
        assert!(resumed.complete);
        assert_eq!(resumed.fonts.len(), 2);
    }

    #[test]
    fn registry_values_expand_windows_env_and_resolve_relative_hkcu_user_fonts() {
        let f = Fixture::new();
        let source = f.font();
        let system_base = f.0.join("windows_fonts");
        let local_app_data = f.0.join("local_app_data");
        let user_fonts = local_app_data
            .join("Microsoft")
            .join("Windows")
            .join("Fonts");
        let user_profile = f.0.join("profile");
        let external = user_profile.join("BrandFonts");
        fs::create_dir_all(&system_base).unwrap();
        fs::create_dir_all(&user_fonts).unwrap();
        fs::create_dir_all(&external).unwrap();

        fs::copy(&source, user_fonts.join("hkcu_relative.ttf")).unwrap();
        fs::copy(&source, user_fonts.join("hkcu_env.ttf")).unwrap();
        fs::copy(&source, external.join("brand.ttf")).unwrap();

        let catalog = FontCatalog {
            roots: Some(Vec::new()),
            registry: Some(RegistrySource {
                base: system_base,
                user_base: Some(user_fonts),
                windir: Some(f.0.join("windows")),
                local_app_data: Some(local_app_data),
                user_profile: Some(user_profile),
                reader: Box::new(SyntheticRegistry(registry_values(&[
                    "hkcu_relative.ttf",
                    "%LOCALAPPDATA%/Microsoft/Windows/Fonts/hkcu_env.ttf",
                    "%userprofile%/BrandFonts/brand.ttf",
                    "%UNKNOWN_ENV%/BrandFonts/brand.ttf",
                ]))),
            }),
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
            cache: None,
            scans: Mutex::new(ScanState::default()),
            scans_ready: Condvar::new(),
            advance_hook: None,
        };

        let listed = catalog.list().unwrap();
        assert_eq!(listed.fonts.len(), 3, "{listed:?}");
        assert_eq!(
            listed.skipped_invalid, 1,
            "unknown env placeholder must fail closed"
        );
    }
}
