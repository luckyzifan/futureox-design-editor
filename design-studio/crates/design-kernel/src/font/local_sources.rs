//! Bounded, read-only host font discovery for non-embedded Sketch source
//! faces. Nothing here enters the document font table: the host machine's
//! installed font files stay runtime-only inputs to text shaping.
//!
//! Indices store file names and paths only. A file is opened only when its
//! name is a candidate for a requested source face. Native builds read those
//! fixed directories with `std::fs`. Production WASM uses Node's builtin
//! `fs` when `process.versions.node` is present, and reads nothing in a browser.
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const MAX_ENTRIES: usize = 4096;
const MAX_FONTS: usize = 1024;
const MAX_DEPTH: usize = 4;
/// Filename matching is intentionally conservative. A renamed font is still
/// found through its name table once its file name is a candidate; an
/// exhaustive scan of every installed font is not performed on document load.
const MAX_CANDIDATES_PER_NAME: usize = 8;

pub(super) fn compact_name(value: &str) -> String {
    value
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '-' | '\u{00a0}'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

pub(super) struct IndexedFont {
    pub path: PathBuf,
    pub stem: String,
}

pub(super) struct Index {
    fonts: Vec<IndexedFont>,
}

impl Index {
    /// Source names are matched against the compacted file stem. Exact,
    /// contained and containing names are candidates; the installed bytes are
    /// then verified against the face's real family, style and PostScript
    /// names, so a look-alike file cannot silently become the requested face.
    pub(super) fn candidates(
        &self,
        names: &std::collections::BTreeSet<String>,
    ) -> Vec<(String, PathBuf)> {
        let mut output = Vec::new();
        for name in names {
            let key = compact_name(name);
            if key.chars().count() < 4 {
                continue;
            }
            let mut found = Vec::new();
            for font in &self.fonts {
                let stem = font.stem.as_str();
                if stem.len() >= 4 && (stem == key || stem.contains(&key) || key.contains(stem)) {
                    found.push(font.path.clone());
                }
            }
            found.sort();
            found.dedup();
            found.truncate(MAX_CANDIDATES_PER_NAME);
            output.extend(found.into_iter().map(|path| (name.clone(), path)));
        }
        output.sort();
        output
    }
}

/// Fixed per-platform font roots. The kernel never accepts a caller-supplied
/// directory: this is a runtime fallback for locally installed faces, not a
/// file-read API.
pub(super) fn system_roots() -> Vec<PathBuf> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        native_system_roots()
    }
    #[cfg(target_arch = "wasm32")]
    {
        wasm_system_roots()
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn native_system_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        roots.push(PathBuf::from("/System/Library/Fonts"));
        roots.push(PathBuf::from("/Library/Fonts"));
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            if home.is_absolute() {
                roots.push(home.join("Library/Fonts"));
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        roots.push(PathBuf::from("/usr/local/share/fonts"));
        roots.push(PathBuf::from("/usr/share/fonts"));
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            let xdg = PathBuf::from(xdg);
            if xdg.is_absolute() {
                roots.push(xdg.join("fonts"));
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            if home.is_absolute() {
                roots.push(home.join(".local/share/fonts"));
                roots.push(home.join(".fonts"));
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(windir) = std::env::var_os("WINDIR") {
            let windir = PathBuf::from(windir);
            if windir.is_absolute() {
                roots.push(windir.join("Fonts"));
            }
        }
        if !roots.iter().any(|path| path.ends_with("Fonts")) {
            roots.push(PathBuf::from(r"C:\Windows\Fonts"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local);
            if local.is_absolute() {
                roots.push(local.join("Microsoft").join("Windows").join("Fonts"));
            }
        }
    }
    roots
}

fn is_font_file(path: &Path) -> bool {
    let Some(text) = path.to_str() else {
        return false;
    };
    let base = text.rsplit(['/', '\\']).next().unwrap_or(text);
    let Some((_, extension)) = base.rsplit_once('.') else {
        return false;
    };
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "ttf" | "otf" | "ttc" | "otc"
    )
}

fn font_stem(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    let base = text.rsplit(['/', '\\']).next().unwrap_or(text);
    let (stem, _) = base.rsplit_once('.')?;
    (!stem.is_empty()).then(|| stem.to_owned())
}

struct ListedFont {
    path: PathBuf,
    is_symlink: bool,
    is_dir: bool,
}

trait HostFiles {
    fn canonicalize(&self, path: &Path) -> Option<PathBuf>;
    fn is_dir(&self, path: &Path) -> bool;
    fn is_file(&self, path: &Path) -> bool;
    fn read_dir(&self, path: &Path) -> Vec<ListedFont>;
    fn file_len(&self, path: &Path) -> Option<u64>;
    fn read(&self, path: &Path) -> Option<Vec<u8>>;
}

#[cfg(not(target_arch = "wasm32"))]
struct NativeFiles;

#[cfg(not(target_arch = "wasm32"))]
impl HostFiles for NativeFiles {
    fn canonicalize(&self, path: &Path) -> Option<PathBuf> {
        path.canonicalize().ok()
    }
    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }
    fn is_file(&self, path: &Path) -> bool {
        path.is_file()
    }
    fn read_dir(&self, path: &Path) -> Vec<ListedFont> {
        let Ok(listing) = std::fs::read_dir(path) else {
            return Vec::new();
        };
        let mut found = Vec::new();
        for item in listing.flatten() {
            let path = item.path();
            let Ok(metadata) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            found.push(ListedFont {
                path,
                is_symlink: metadata.file_type().is_symlink(),
                is_dir: metadata.is_dir(),
            });
        }
        found
    }
    fn file_len(&self, path: &Path) -> Option<u64> {
        let metadata = std::fs::metadata(path).ok()?;
        metadata.is_file().then(|| metadata.len())
    }
    fn read(&self, path: &Path) -> Option<Vec<u8>> {
        std::fs::read(path).ok()
    }
}

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::JsCast;

#[cfg(target_arch = "wasm32")]
struct NodeFiles {
    fs: wasm_bindgen::JsValue,
    path: wasm_bindgen::JsValue,
}

#[cfg(target_arch = "wasm32")]
fn js_get(target: &wasm_bindgen::JsValue, key: &str) -> Option<wasm_bindgen::JsValue> {
    js_sys::Reflect::get(target, &wasm_bindgen::JsValue::from_str(key)).ok()
}

#[cfg(target_arch = "wasm32")]
fn js_call(
    target: &wasm_bindgen::JsValue,
    method: &str,
    args: &[wasm_bindgen::JsValue],
) -> Option<wasm_bindgen::JsValue> {
    let fun = js_get(target, method)?;
    let fun = fun.dyn_into::<js_sys::Function>().ok()?;
    let argv = js_sys::Array::new();
    for arg in args {
        argv.push(arg);
    }
    fun.apply(target, &argv).ok()
}

#[cfg(target_arch = "wasm32")]
fn js_flag(target: &wasm_bindgen::JsValue, method: &str) -> bool {
    js_call(target, method, &[]).and_then(|value| value.as_bool()).unwrap_or(false)
}

#[cfg(target_arch = "wasm32")]
fn node_process() -> Option<wasm_bindgen::JsValue> {
    let global = js_sys::global();
    let process = js_get(&global, "process")?;
    if !process.is_object() {
        return None;
    }
    let versions = js_get(&process, "versions")?;
    let node = js_get(&versions, "node")?;
    node.as_string().filter(|version| !version.is_empty())?;
    Some(process)
}

#[cfg(target_arch = "wasm32")]
fn node_files() -> Option<NodeFiles> {
    let process = node_process()?;
    let get = js_get(&process, "getBuiltinModule")?.dyn_into::<js_sys::Function>().ok()?;
    let fs = get.call1(&process, &wasm_bindgen::JsValue::from_str("fs")).ok()?;
    let path = get.call1(&process, &wasm_bindgen::JsValue::from_str("path")).ok()?;
    (fs.is_object() && path.is_object()).then_some(NodeFiles { fs, path })
}

#[cfg(target_arch = "wasm32")]
fn node_env(name: &str) -> Option<String> {
    let process = node_process()?;
    let env = js_get(&process, "env")?;
    js_get(&env, name)?.as_string().filter(|value| !value.is_empty())
}

#[cfg(target_arch = "wasm32")]
fn absolute_host_path(value: String) -> Option<PathBuf> {
    let bytes = value.as_bytes();
    let absolute = value.starts_with('/')
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/'));
    absolute.then(|| PathBuf::from(value))
}

#[cfg(target_arch = "wasm32")]
fn wasm_system_roots() -> Vec<PathBuf> {
    let Some(process) = node_process() else {
        return Vec::new();
    };
    let platform = js_get(&process, "platform").and_then(|value| value.as_string());
    let mut roots = Vec::new();
    match platform.as_deref() {
        Some("darwin") => {
            roots.push(PathBuf::from("/System/Library/Fonts"));
            roots.push(PathBuf::from("/Library/Fonts"));
            if let Some(home) = node_env("HOME").and_then(absolute_host_path) {
                roots.push(home.join("Library/Fonts"));
            }
        }
        Some("linux") => {
            roots.push(PathBuf::from("/usr/local/share/fonts"));
            roots.push(PathBuf::from("/usr/share/fonts"));
            if let Some(xdg) = node_env("XDG_DATA_HOME").and_then(absolute_host_path) {
                roots.push(xdg.join("fonts"));
            }
            if let Some(home) = node_env("HOME").and_then(absolute_host_path) {
                roots.push(home.join(".local/share/fonts"));
                roots.push(home.join(".fonts"));
            }
        }
        Some("win32") => {
            if let Some(windir) = node_env("WINDIR").and_then(absolute_host_path) {
                roots.push(windir.join("Fonts"));
            }
            if !roots.iter().any(|path| path.ends_with("Fonts")) {
                roots.push(PathBuf::from(r"C:\Windows\Fonts"));
            }
            if let Some(local) = node_env("LOCALAPPDATA").and_then(absolute_host_path) {
                roots.push(local.join("Microsoft").join("Windows").join("Fonts"));
            }
        }
        _ => {}
    }
    roots
}

#[cfg(target_arch = "wasm32")]
impl HostFiles for NodeFiles {
    fn canonicalize(&self, path: &Path) -> Option<PathBuf> {
        let text = path.to_str()?;
        js_call(&self.fs, "realpathSync", &[wasm_bindgen::JsValue::from_str(text)])?
            .as_string()
            .map(PathBuf::from)
    }
    fn is_dir(&self, path: &Path) -> bool {
        let Some(text) = path.to_str() else {
            return false;
        };
        let Some(stat) = js_call(&self.fs, "statSync", &[wasm_bindgen::JsValue::from_str(text)]) else {
            return false;
        };
        js_flag(&stat, "isDirectory")
    }
    fn is_file(&self, path: &Path) -> bool {
        self.file_len(path).is_some()
    }
    fn read_dir(&self, path: &Path) -> Vec<ListedFont> {
        let Some(text) = path.to_str() else {
            return Vec::new();
        };
        let Some(listing) = js_call(&self.fs, "readdirSync", &[wasm_bindgen::JsValue::from_str(text)]) else {
            return Vec::new();
        };
        if !listing.is_object() {
            return Vec::new();
        }
        let mut found = Vec::new();
        for name in js_sys::Array::from(&listing).iter() {
            let Some(name) = name.as_string() else {
                continue;
            };
            if name.is_empty() || name.contains('\0') || name.contains('/') || name.contains('\\') {
                continue;
            }
            let Some(child) = js_call(
                &self.path,
                "join",
                &[wasm_bindgen::JsValue::from_str(text), wasm_bindgen::JsValue::from_str(&name)],
            )
            .and_then(|value| value.as_string()) else {
                continue;
            };
            let Some(stat) = js_call(&self.fs, "lstatSync", &[wasm_bindgen::JsValue::from_str(&child)]) else {
                continue;
            };
            found.push(ListedFont {
                path: PathBuf::from(child),
                is_symlink: js_flag(&stat, "isSymbolicLink"),
                is_dir: js_flag(&stat, "isDirectory"),
            });
        }
        found
    }
    fn file_len(&self, path: &Path) -> Option<u64> {
        let text = path.to_str()?;
        let stat = js_call(&self.fs, "statSync", &[wasm_bindgen::JsValue::from_str(text)])?;
        if !js_flag(&stat, "isFile") {
            return None;
        }
        let size = js_get(&stat, "size")?.as_f64()?;
        (size.is_finite() && size >= 0. && size.fract() == 0. && size <= u64::MAX as f64).then_some(size as u64)
    }
    fn read(&self, path: &Path) -> Option<Vec<u8>> {
        let text = path.to_str()?;
        let value = js_call(&self.fs, "readFileSync", &[wasm_bindgen::JsValue::from_str(text)])?;
        if !value.is_instance_of::<js_sys::Uint8Array>() {
            return None;
        }
        Some(js_sys::Uint8Array::new(&value).to_vec())
    }
}

fn index_with(files: &dyn HostFiles, roots: &[PathBuf]) -> Index {
    let mut fonts = Vec::new();
    let mut stack = Vec::new();
    let mut seen = HashSet::new();
    let mut canonical_roots = Vec::new();
    for root in roots {
        let Some(root) = files.canonicalize(root) else {
            continue;
        };
        if !files.is_dir(&root) || !seen.insert(root.clone()) {
            continue;
        }
        canonical_roots.push(root.clone());
        stack.push((root, 0usize));
    }
    stack.reverse();
    let mut entries = 0usize;
    let mut seen_files = HashSet::new();
    'scan: while let Some((directory, depth)) = stack.pop() {
        for item in files.read_dir(&directory) {
            if entries >= MAX_ENTRIES || fonts.len() >= MAX_FONTS {
                break 'scan;
            }
            entries += 1;
            let Some(canonical) = files.canonicalize(&item.path) else {
                continue;
            };
            if item.is_symlink {
                if !files.is_file(&canonical)
                    || !canonical_roots.iter().any(|root| canonical.starts_with(root))
                {
                    continue;
                }
            } else if canonical != item.path {
                continue;
            }
            if item.is_dir {
                if depth < MAX_DEPTH && seen.insert(item.path.clone()) {
                    stack.push((item.path, depth + 1));
                }
                continue;
            }
            if !is_font_file(&item.path) || !seen_files.insert(canonical.clone()) {
                continue;
            }
            let Some(stem) = font_stem(&item.path) else {
                continue;
            };
            let stem = compact_name(&stem);
            if stem.is_empty() {
                continue;
            }
            fonts.push(IndexedFont { path: canonical, stem });
        }
    }
    fonts.sort_by(|a, b| a.path.cmp(&b.path));
    Index { fonts }
}

pub(super) fn index(roots: &[PathBuf]) -> Index {
    #[cfg(not(target_arch = "wasm32"))]
    {
        index_with(&NativeFiles, roots)
    }
    #[cfg(target_arch = "wasm32")]
    {
        node_files().map(|files| index_with(&files, roots)).unwrap_or_else(|| Index { fonts: Vec::new() })
    }
}

pub(super) fn font_file_len(path: &Path) -> Option<u64> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        NativeFiles.file_len(path)
    }
    #[cfg(target_arch = "wasm32")]
    {
        node_files()?.file_len(path)
    }
}

pub(super) fn read_font_file(path: &Path) -> Option<Vec<u8>> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        NativeFiles.read(path)
    }
    #[cfg(target_arch = "wasm32")]
    {
        node_files()?.read(path)
    }
}

/// Process-wide host font index. Building it only reads directory entries, so
/// repeated document loads do not rescan names. Each document still selects
/// and reads its own faces. A browser WASM host caches an empty index.
pub(super) fn system() -> &'static Index {
    static INDEX: OnceLock<Index> = OnceLock::new();
    INDEX.get_or_init(|| index(&system_roots()))
}
