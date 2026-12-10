//! Bounded, read-only native font discovery. Only listed opaque handles can be
//! read; the renderer never supplies a font path. Collection faces are relocated
//! to standalone sfnt resources without altering glyph/layout table data.
//!
//! Windows additionally consults the host's font registry, because registered
//! files may live outside the scanned font directories (issue #2005). The
//! registry is trusted host configuration, never document or caller input.
use crate::{BackendError, Result, font_collection, hash, storage};
use base64::Engine as _;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub const MAX_FONT_BYTES: usize = 20 * 1024 * 1024;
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontAxis {
    pub tag: String,
    pub min: f32,
    pub default: f32,
    pub max: f32,
}
#[derive(Debug, Clone, Serialize)]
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
fn checked_name(value: &str) -> Option<&str> {
    let text = value.trim();
    (!text.is_empty() && !text.chars().any(char::is_control) && text.chars().count() <= 200)
        .then_some(text)
}

fn ascii_mac_roman_name(name: ttf_parser::name::Name<'_>) -> Option<&str> {
    if name.platform_id != ttf_parser::PlatformId::Macintosh
        || name.encoding_id != 0
        || !name.name.iter().all(|byte| matches!(*byte, b' '..=b'~'))
    {
        return None;
    }
    checked_name(std::str::from_utf8(name.name).ok()?)
}

fn name(face: &ttf_parser::Face<'_>, ids: &[u16]) -> Option<String> {
    for id in ids {
        let mut fallback = None;
        for name in face.names().into_iter().filter(|name| name.name_id == *id) {
            let Some(text) = name.to_string() else {
                continue;
            };
            let Some(text) = checked_name(&text) else {
                continue;
            };
            if name.language_id == 0x0409 {
                return Some(text.into());
            }
            if fallback.is_none() {
                fallback = Some(text.into());
            }
        }
        if fallback.is_some() {
            return fallback;
        }
    }
    // Installed faces such as macOS Helvetica keep some names in Mac Roman.
    // Read its printable ASCII subset after looking for Unicode names.
    for id in ids {
        if let Some(text) = face
            .names()
            .into_iter()
            .filter(|name| name.name_id == *id)
            .find_map(ascii_mac_roman_name)
        {
            return Some(text.into());
        }
    }
    None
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
    let mut axes = Vec::new();
    for axis in face.variation_axes() {
        if axes.len() >= 16 {
            break;
        }
        let tag = axis.tag.to_string();
        if tag.len() != 4
            || !tag.chars().all(|c| c.is_ascii_alphanumeric())
            || ![axis.min_value, axis.def_value, axis.max_value]
                .iter()
                .all(|value| value.is_finite())
        {
            continue;
        }
        axes.push(FontAxis {
            tag,
            min: axis.min_value,
            default: axis.def_value,
            max: axis.max_value,
        });
    }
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
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        roots.push(PathBuf::from("/System/Library/Fonts"));
        roots.push(PathBuf::from("/Library/Fonts"));
        for asset_root in [
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font8",
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font7",
        ] {
            if let Ok(entries) = fs::read_dir(asset_root) {
                for entry in entries.flatten() {
                    let asset_data = entry.path().join("AssetData");
                    if asset_data.join("PingFang.ttc").is_file() {
                        roots.push(asset_data);
                    }
                }
            }
        }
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
        roots.push(windows_font_directory());
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local);
            if local.is_absolute() {
                roots.push(local.join("Microsoft").join("Windows").join("Fonts"));
            }
        }
    }
    if roots.is_empty() {
        None
    } else {
        Some(roots)
    }
}

/// `%WINDIR%\Fonts`: the directory registry value data is relative to.
#[cfg(target_os = "windows")]
fn windows_font_directory() -> PathBuf {
    std::env::var_os("WINDIR")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|windir| windir.join("Fonts"))
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\Fonts"))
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
/// against plus the reader itself.
#[cfg(any(target_os = "windows", test))]
struct RegistrySource {
    base: PathBuf,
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
    Some(RegistrySource {
        base: windows_font_directory(),
        reader: Box::new(WindowsRegistryReader),
    })
}

#[cfg(all(test, not(target_os = "windows")))]
fn system_registry_source() -> Option<RegistrySource> {
    None
}

/// Windows paths compare case-insensitively, so a registry file and the same
/// scanned file must collapse onto one key.
#[cfg(any(target_os = "windows", test))]
fn font_file_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.into_owned()
    }
}

/// A registry value is either a bare file name relative to the font directory
/// or an absolute path / UNC share. Drive letters and UNC roots are detected by
/// text so the rule does not depend on the compiling host.
#[cfg(any(target_os = "windows", test))]
fn rooted_font_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    drive || value.starts_with("\\\\") || value.starts_with("//") || Path::new(value).is_absolute()
}

/// Resolve one registry value to a candidate font file. Returns `None` for
/// unsupported extensions and malformed data (DirectWrite-only labels such as
/// Office cloud families resolve to a missing path later instead).
#[cfg(any(target_os = "windows", test))]
fn resolve_registry_font(base: &Path, value: &str) -> Option<(PathBuf, String)> {
    let value = value.trim();
    if value.is_empty() || value.len() > REGISTRY_PATH_LIMIT || value.chars().any(char::is_control) {
        return None;
    }
    let path = if rooted_font_path(value) {
        PathBuf::from(value)
    } else {
        base.join(value)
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
        }
    }
    /// Trusted host/test construction only; no RPC accepts directory paths.
    pub fn for_directories(roots: Vec<PathBuf>) -> Self {
        Self {
            roots: Some(roots),
            #[cfg(any(target_os = "windows", test))]
            registry: None,
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
        }
    }
    /// Loads one already-resolved font file. `source` is the path the opaque ID
    /// is derived from; `file_path` is the canonical file that gets read.
    /// Returns `false` when a bound stopped the scan and the caller must stop.
    fn ingest_file(
        &self,
        source: &Path,
        file_path: &Path,
        file_len: u64,
        extension: &str,
        output: &mut FontList,
        grants: &mut HashMap<String, Grant>,
        scanned_bytes: &mut usize,
    ) -> bool {
        let read_limit = if ["ttc", "otc"].contains(&extension) {
            font_collection::MAX_COLLECTION_BYTES
        } else {
            MAX_FONT_BYTES
        };
        if file_len > read_limit as u64 {
            output.skipped_too_large += 1;
            return true;
        }
        if file_len > self.limits.bytes.saturating_sub(*scanned_bytes) as u64 {
            output.truncated = true;
            return false;
        }
        let bytes = match storage::read_bounded(file_path, read_limit) {
            Ok(bytes) => bytes,
            Err(_) => {
                output.skipped_invalid += 1;
                return true;
            }
        };
        if bytes.len() > self.limits.bytes.saturating_sub(*scanned_bytes) {
            output.truncated = true;
            return false;
        }
        *scanned_bytes += bytes.len();
        let digest = hash(&bytes);
        let collection = bytes.starts_with(b"ttcf");
        let faces = match font_collection::face_count(&bytes) {
            Ok(faces) => faces,
            Err(_) if collection => {
                output.skipped_collections += 1;
                return true;
            }
            Err(_) => {
                output.skipped_invalid += 1;
                return true;
            }
        };
        let mut unsupported_collection = false;
        for source_index in 0..faces {
            if output.fonts.len() >= self.limits.fonts {
                output.truncated = true;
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
                    grants.insert(
                        id,
                        Grant {
                            path: file_path.to_path_buf(),
                            digest: digest.clone(),
                            font: font.clone(),
                            collection,
                        },
                    );
                    output.fonts.push(font);
                }
                Err(error) if error.code == "FONT_COLLECTION_UNSUPPORTED" => {
                    unsupported_collection = true
                }
                Err(error) if error.code == "FONT_TOO_LARGE" => output.skipped_too_large += 1,
                Err(_) => output.skipped_invalid += 1,
            }
        }
        if unsupported_collection {
            output.skipped_collections += 1;
        }
        true
    }

    /// Merge host-registry font files after the directory scan. Bounded by the
    /// same limits, and a file a scan already reached is not listed twice.
    #[cfg(any(target_os = "windows", test))]
    fn merge_registry(
        &self,
        output: &mut FontList,
        grants: &mut HashMap<String, Grant>,
        scanned_bytes: &mut usize,
        entries: &mut usize,
        seen_files: &std::collections::HashSet<PathBuf>,
    ) {
        let Some(registry) = &self.registry else {
            return;
        };
        let read = registry.reader.read();
        output.registry_unavailable += read.unreadable_keys;
        output.truncated |= read.truncated;
        let mut seen: std::collections::HashSet<String> =
            seen_files.iter().map(|path| font_file_key(path)).collect();
        for value in read.values {
            if *entries >= self.limits.entries || output.fonts.len() >= self.limits.fonts {
                output.truncated = true;
                return;
            }
            *entries += 1;
            let Some((candidate, extension)) = resolve_registry_font(&registry.base, &value) else {
                output.skipped_invalid += 1;
                continue;
            };
            let path = match candidate.canonicalize() {
                Ok(path) if path.is_file() => path,
                _ => {
                    output.skipped_invalid += 1;
                    continue;
                }
            };
            if !seen.insert(font_file_key(&path)) {
                continue;
            }
            let file_len = match fs::metadata(&path) {
                Ok(metadata) if metadata.is_file() => metadata.len(),
                _ => {
                    output.skipped_invalid += 1;
                    continue;
                }
            };
            let before = output.fonts.len();
            let complete = self.ingest_file(
                &candidate,
                &path,
                file_len,
                &extension,
                output,
                grants,
                scanned_bytes,
            );
            output.registry_fonts += output.fonts.len() - before;
            if !complete {
                return;
            }
        }
    }
    pub fn list(&self) -> Result<FontList> {
        let roots = self.roots.as_ref().ok_or_else(||error("FONT_PLATFORM_UNSUPPORTED", "System font discovery supports macOS, Windows and Linux font directories. Other platforms keep portable embedded fonts."))?;
        let mut output = FontList {
            #[cfg(any(target_os = "windows", test))]
            font_limit: self.limits.fonts,
            ..FontList::default()
        };
        let mut stack = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut canonical_roots = Vec::new();
        for root in roots {
            match root.canonicalize() {
                Ok(root) if root.is_dir() => {
                    if seen.insert(root.clone()) {
                        canonical_roots.push(root.clone());
                        stack.push((root, 0));
                    }
                }
                _ => output.unavailable_directories += 1,
            }
        }
        // Reverse the stack to inspect trusted roots in their declared order.
        stack.reverse();
        let mut entries = 0usize;
        let mut scanned_bytes = 0usize;
        let mut grants = HashMap::new();
        let mut seen_files = std::collections::HashSet::new();
        'scan: while let Some((directory, depth)) = stack.pop() {
            let listing = match fs::read_dir(&directory) {
                Ok(listing) => listing,
                Err(_) => {
                    output.unavailable_directories += 1;
                    continue;
                }
            };
            for item in listing {
                if entries >= self.limits.entries || output.fonts.len() >= self.limits.fonts {
                    output.truncated = true;
                    break 'scan;
                }
                entries += 1;
                let item = match item {
                    Ok(item) => item,
                    Err(_) => {
                        output.skipped_invalid += 1;
                        continue;
                    }
                };
                let path = item.path();
                let metadata = match fs::symlink_metadata(&path) {
                    Ok(metadata) => metadata,
                    Err(_) => {
                        output.skipped_invalid += 1;
                        continue;
                    }
                };
                // File symlinks are readable only when they resolve to a regular
                // file inside a configured root. Directory symlinks are not
                // walked, so a link cannot escape the root.
                let canonical = match path.canonicalize() {
                    Ok(path) => path,
                    Err(_) => {
                        output.skipped_invalid += 1;
                        continue;
                    }
                };
                if metadata.file_type().is_symlink() {
                    let inside = canonical.is_file()
                        && canonical_roots
                            .iter()
                            .any(|root| canonical.starts_with(root));
                    if !inside {
                        output.skipped_invalid += 1;
                        continue;
                    }
                } else if canonical != path {
                    output.skipped_invalid += 1;
                    continue;
                }
                if metadata.is_dir() {
                    if depth < self.limits.depth {
                        if seen.insert(path.clone()) {
                            stack.push((path, depth + 1));
                        }
                    } else {
                        output.truncated = true;
                    }
                    continue;
                }
                let linked = metadata.file_type().is_symlink();
                if !linked && !metadata.is_file() {
                    continue;
                }
                let file_path = if linked { canonical } else { path.clone() };
                if !seen_files.insert(file_path.clone()) {
                    continue;
                }
                let extension = path
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if !FONT_EXTENSIONS.contains(&extension.as_str()) {
                    continue;
                }
                let file_len = if linked {
                    match fs::metadata(&file_path) {
                        Ok(metadata) if metadata.is_file() => metadata.len(),
                        _ => {
                            output.skipped_invalid += 1;
                            continue;
                        }
                    }
                } else {
                    metadata.len()
                };
                if !self.ingest_file(
                    &path,
                    &file_path,
                    file_len,
                    &extension,
                    &mut output,
                    &mut grants,
                    &mut scanned_bytes,
                ) {
                    break 'scan;
                }
            }
        }
        #[cfg(any(target_os = "windows", test))]
        self.merge_registry(
            &mut output,
            &mut grants,
            &mut scanned_bytes,
            &mut entries,
            &seen_files,
        );
        output.fonts.sort_by(|a, b| {
            (&a.family, &a.style, &a.postscript, &a.id).cmp(&(
                &b.family,
                &b.style,
                &b.postscript,
                &b.id,
            ))
        });
        *self
            .grants
            .lock()
            .map_err(|_| error("FONT_UNAVAILABLE", "Font catalog is unavailable"))? = grants;
        Ok(output)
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
            MAX_FONT_BYTES
        };
        let bytes = storage::read_bounded(&grant.path, limit).map_err(|_| stale())?;
        if hash(&bytes) != grant.digest {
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
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        })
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
    fn collections_invalid_and_oversized_fonts_are_explicit() {
        let f = Fixture::new();
        fs::write(f.0.join("collection.ttc"), b"ttcf").unwrap();
        fs::write(f.0.join("renamed.ttf"), b"ttcf").unwrap();
        fs::write(f.0.join("invalid.otf"), b"not a font").unwrap();
        fs::File::create(f.0.join("oversized.ttf"))
            .unwrap()
            .set_len(MAX_FONT_BYTES as u64 + 1)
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
        assert!(font
            .axes
            .iter()
            .any(|axis| axis.tag == "wght" && axis.min <= 200. && axis.max >= 700.));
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
                reader: Box::new(SyntheticRegistry(read)),
            }),
            grants: Mutex::new(HashMap::new()),
            limits: LIMITS,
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
        let read = WindowsRegistryReader.read();
        assert!(read.values.len() <= REGISTRY_VALUE_LIMIT);
        assert!(!read.truncated, "value bound must cover a stock install");
        assert!(read.values.len() + read.unreadable_keys <= REGISTRY_VALUE_LIMIT + 2);
        if read.values.is_empty() {
            return;
        }
        let base = windows_font_directory();
        let resolved = read
            .values
            .iter()
            .filter_map(|value| resolve_registry_font(&base, value).map(|(path, _)| path))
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
        assert!(roots.iter().any(|path| path == Path::new("/usr/share/fonts")));
        assert!(roots
            .iter()
            .any(|path| path == Path::new("/usr/local/share/fonts")));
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
}
