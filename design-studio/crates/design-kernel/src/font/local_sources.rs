//! Bounded, read-only host font discovery for non-embedded Sketch source
//! faces. Nothing here enters the document font table: the host machine's
//! installed font files stay runtime-only inputs to text shaping.
//!
//! The directory index stores file names and paths. A requested face is first
//! matched against the file stem. Names that miss — versioned filenames such
//! as `AlibabaPuHuiTi-2-65-Medium`, or `wqy-microhei.ttc` for WenQuanYi —
//! then read only the `name` table. That read is cached on the index, so a
//! later document does not open the same file again. Stem hits never read it.
use std::{
    collections::{BTreeSet, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
};

const MAX_ENTRIES: usize = 4096;
const MAX_FONTS: usize = 1024;
const MAX_DEPTH: usize = 4;
/// Filename matching is intentionally conservative. A renamed font is still
/// found through its name table once its file name is a candidate; an
/// exhaustive scan of every installed font is not performed on document load.
const MAX_CANDIDATES_PER_NAME: usize = 8;
const MAX_NAME_TABLE_BYTES: usize = 256 * 1024;
const MAX_SFNT_TABLES: usize = 64;
const MAX_COLLECTION_FACES: usize = 64;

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
    names: OnceLock<BTreeSet<String>>,
}

pub(super) struct Index {
    fonts: Vec<IndexedFont>,
    name_bytes: AtomicUsize,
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
            found.sort_by(|left, right| {
                name_candidate_rank(left)
                    .cmp(&name_candidate_rank(right))
                    .then(left.cmp(right))
            });
            found.dedup();
            found.truncate(MAX_CANDIDATES_PER_NAME);
            output.extend(found.into_iter().map(|path| (name.clone(), path)));
        }
        output.sort();
        output
    }

    /// Faces whose file stem missed `names`. Reads cached `name` tables only.
    pub(super) fn name_table_candidates(
        &self,
        names: &std::collections::BTreeSet<String>,
    ) -> Vec<(String, PathBuf)> {
        let wanted: Vec<(String, String)> = names
            .iter()
            .filter_map(|name| {
                let key = compact_name(name);
                (key.chars().count() >= 4).then(|| (name.clone(), key))
            })
            .collect();
        if wanted.is_empty() {
            return Vec::new();
        }
        let mut per_name: std::collections::BTreeMap<String, Vec<PathBuf>> =
            std::collections::BTreeMap::new();
        for font in &self.fonts {
            let keys = font.cached_names(&self.name_bytes);
            if keys.is_empty() {
                continue;
            }
            for (name, key) in &wanted {
                if keys.contains(key) {
                    per_name
                        .entry(name.clone())
                        .or_default()
                        .push(font.path.clone());
                }
            }
        }
        let mut output = Vec::new();
        for (name, mut paths) in per_name {
            paths.sort_by(|left, right| {
                name_candidate_rank(left)
                    .cmp(&name_candidate_rank(right))
                    .then(left.cmp(right))
            });
            paths.dedup();
            paths.truncate(MAX_CANDIDATES_PER_NAME);
            output.extend(paths.into_iter().map(|path| (name.clone(), path)));
        }
        output.sort();
        output
    }

    #[cfg(test)]
    pub(super) fn name_bytes_read(&self) -> usize {
        self.name_bytes.load(Ordering::Relaxed)
    }
}

/// Upright Regular and upright Bold stems stay inside the candidate cap when
/// multi-file families (such as Segoe UI's 12 weight/italic files) share one
/// family key. Rank still rejects any file whose name table does not match.
fn name_candidate_rank(path: &Path) -> u8 {
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(compact_name)
        .unwrap_or_default();
    let slanted = stem.contains("italic")
        || stem.contains("oblique")
        || stem.ends_with("bi")
        || stem.ends_with("li")
        || stem.ends_with('z')
        || (stem.ends_with('i') && !stem.ends_with("ui"));
    if slanted {
        return 3;
    }
    let intermediate_or_heavy = stem.contains("light")
        || stem.contains("thin")
        || stem.contains("medium")
        || stem.contains("semi")
        || stem.contains("demi")
        || stem.contains("black")
        || stem.contains("heavy")
        || stem.ends_with("sl")
        || stem.ends_with("sb")
        || stem.ends_with("bl")
        || (stem.ends_with('l') && !stem.ends_with("arial") && !stem.ends_with("symbol"));
    if intermediate_or_heavy {
        return 2;
    }
    if stem.contains("bold") || stem.ends_with("bd") || stem.ends_with('b') {
        return 1;
    }
    0
}

/// Fixed per-platform standard font roots (without Windows custom registry
/// directories). Shared by `design-kernel` and `design-desktop-backend`.
pub fn standard_system_font_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        roots.push(PathBuf::from("/System/Library/Fonts"));
        roots.push(PathBuf::from("/Library/Fonts"));
        for asset_root in [
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font8",
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font7",
        ] {
            if let Ok(entries) = std::fs::read_dir(asset_root) {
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
        for extra in [
            "/usr/share/X11/fonts",
            "/run/host/fonts",
            "/run/host/user-fonts",
            "/var/lib/flatpak/exports/share/fonts",
            "/nix/var/nix/profiles/system/sw/share/X11/fonts",
        ] {
            let candidate = PathBuf::from(extra);
            if candidate.is_dir() {
                roots.push(candidate);
            }
        }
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
        if let Some(user_fonts) = windows_user_font_directory()
            && !roots.iter().any(|existing| existing == &user_fonts)
        {
            roots.push(user_fonts);
        }
    }
    roots
}

/// `%WINDIR%\Fonts`: the directory Windows registry font values are relative to.
pub fn windows_font_directory() -> PathBuf {
    std::env::var_os("WINDIR")
        .or_else(|| std::env::var_os("SystemRoot"))
        .map(PathBuf::from)
        .filter(|windir| is_rooted_font_path(&windir.to_string_lossy()))
        .map(|windir| windir.join("Fonts"))
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\Fonts"))
}

/// `%LOCALAPPDATA%\Microsoft\Windows\Fonts`: Windows 10/11 per-user font
/// directory for non-elevated font installations (`HKCU` registry entries).
pub fn windows_user_font_directory() -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        if is_rooted_font_path(&local.to_string_lossy()) {
            return Some(local.join("Microsoft").join("Windows").join("Fonts"));
        }
    }
    let profile = PathBuf::from(std::env::var_os("USERPROFILE")?);
    is_rooted_font_path(&profile.to_string_lossy()).then(|| {
        profile
            .join("AppData")
            .join("Local")
            .join("Microsoft")
            .join("Windows")
            .join("Fonts")
    })
}

/// Expand leading `%WINDIR%`, `%SystemRoot%`, `%LOCALAPPDATA%`, or
/// `%USERPROFILE%` placeholders in a Windows font registry value using trusted
/// host environment directories. Rejects unexpanded `%...%` placeholders so
/// malformed registry strings fail closed instead of resolving relative to
/// `%WINDIR%\Fonts`.
pub fn expand_windows_font_env(
    value: &str,
    windir: Option<&Path>,
    local_app_data: Option<&Path>,
    user_profile: Option<&Path>,
) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = if let Some(after_open) = trimmed.strip_prefix('%') {
        let close = after_open.find('%')?;
        let var_name = &after_open[..close];
        let rest = after_open[close + 1..].trim_start_matches(['\\', '/']);
        let base = if var_name.eq_ignore_ascii_case("WINDIR")
            || var_name.eq_ignore_ascii_case("SystemRoot")
        {
            windir?
        } else if var_name.eq_ignore_ascii_case("LOCALAPPDATA") {
            local_app_data?
        } else if var_name.eq_ignore_ascii_case("USERPROFILE") {
            user_profile?
        } else {
            return None;
        };
        let base_str = base.to_string_lossy();
        let base_trimmed = base_str.trim_end_matches(['\\', '/']);
        if !is_rooted_font_path(base_trimmed) {
            return None;
        }
        if rest.is_empty() {
            base_trimmed.to_owned()
        } else {
            let sep = if base_trimmed.contains('/') && !base_trimmed.contains('\\') {
                '/'
            } else {
                '\\'
            };
            format!("{base_trimmed}{sep}{rest}")
        }
    } else {
        trimmed.to_owned()
    };
    (!expanded.contains('%')).then_some(expanded)
}

/// Fixed per-platform font roots. The kernel never accepts a caller-supplied
/// directory: this is a runtime fallback for locally installed faces, not a
/// file-read API.
pub(super) fn system_roots() -> Vec<PathBuf> {
    #[allow(unused_mut)]
    let mut roots = standard_system_font_roots();
    #[cfg(target_os = "windows")]
    {
        let fonts_dir = windows_font_directory();
        // Installers may register faces outside the standard directories.
        // Without this pass a registered family stays invisible to source
        // resolution and fallback even though the OS lists it.
        for dir in registry_font_directories(&fonts_dir) {
            if !roots.iter().any(|existing| existing == &dir) {
                roots.push(dir);
            }
        }
    }
    roots
}

/// Fonts registry keys whose values name installed font files. Values are
/// usually bare file names relative to the Windows font directory, but
/// installers may record absolute paths or UNC shares.
#[cfg(target_os = "windows")]
const REGISTRY_FONTS_KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts";
#[cfg(target_os = "windows")]
const MAX_REGISTRY_VALUES: usize = 4096;
#[cfg(any(target_os = "windows", test))]
const MAX_REGISTRY_VALUE_CHARS: usize = 512;
/// Custom directories admitted from the registry. The standard per-machine
/// and per-user directories are always scanned.
#[cfg(any(target_os = "windows", test))]
const MAX_REGISTRY_DIRS: usize = 8;

/// A registry font value is either a bare file name relative to the font
/// directory or an absolute path / UNC share. Drive letters and UNC roots are
/// detected by text so the rule does not depend on the compiling host.
pub fn is_rooted_font_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    drive || value.starts_with("\\\\") || value.starts_with("//") || Path::new(value).is_absolute()
}

#[cfg(any(target_os = "windows", test))]
fn registry_path_is_rooted(value: &str) -> bool {
    is_rooted_font_path(value)
}

/// Directories the registry values resolve into. Both path separators are
/// understood regardless of the compiling host. Fail-closed: non-font values,
/// malformed data, missing directories (per `is_dir`) and everything past the
/// cap are skipped; duplicates collapse case-insensitively like Windows path
/// comparison.
#[cfg(any(target_os = "windows", test))]
fn registry_directories(
    values: &[String],
    base: &Path,
    limit: usize,
    is_dir: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    registry_directories_with_env(values, base, None, None, None, limit, is_dir)
}

#[cfg(any(target_os = "windows", test))]
fn registry_directories_with_env(
    values: &[String],
    base: &Path,
    windir: Option<&Path>,
    local_app_data: Option<&Path>,
    user_profile: Option<&Path>,
    limit: usize,
    is_dir: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let base_text = base.to_string_lossy();
    let base_text = base_text.trim_end_matches(['\\', '/']);
    let inferred_windir = windir.map(Path::to_path_buf).or_else(|| {
        base_text
            .rfind(['\\', '/'])
            .map(|sep| PathBuf::from(&base_text[..sep]))
    });
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for value in values {
        let value = value.trim();
        if value.is_empty()
            || value.len() > MAX_REGISTRY_VALUE_CHARS
            || value.chars().any(char::is_control)
        {
            continue;
        }
        let Some(expanded) = expand_windows_font_env(
            value,
            inferred_windir.as_deref(),
            local_app_data,
            user_profile,
        ) else {
            continue;
        };
        let path_text = if registry_path_is_rooted(&expanded) {
            expanded
        } else {
            format!("{base_text}\\{}", expanded.trim_start_matches(['\\', '/']))
        };
        let path_text = path_text.trim_end_matches(['\\', '/']);
        // Directories are never font files; a value without a font extension
        // cannot contribute a scan root.
        if !is_font_file(Path::new(path_text)) {
            continue;
        }
        let Some(separator) = path_text.rfind(['\\', '/']) else {
            continue;
        };
        let parent_text = &path_text[..separator];
        // A bare drive ("C:") or UNC server root ("\\server") is not a font
        // folder.
        let unc_root = parent_text.starts_with("\\\\")
            && parent_text
                .chars()
                .filter(|c| matches!(c, '\\' | '/'))
                .count()
                < 3;
        if parent_text.is_empty()
            || parent_text.len() == 2 && parent_text.ends_with(':')
            || unc_root
        {
            continue;
        }
        if !seen.insert(parent_text.to_lowercase()) {
            continue;
        }
        let parent = PathBuf::from(parent_text);
        if !is_dir(&parent) {
            continue;
        }
        dirs.push(parent);
        if dirs.len() >= limit {
            break;
        }
    }
    dirs
}

/// Per-machine and per-user font registry directories. Unreadable keys and
/// malformed values are skipped, never fatal: the standard directories still
/// enumerate.
#[cfg(target_os = "windows")]
fn registry_font_directories(base: &Path) -> Vec<PathBuf> {
    use winreg::types::FromRegValue as _;
    use winreg::{HKCU, HKLM};
    let mut values = Vec::new();
    for root in [HKLM, HKCU] {
        let Ok(key) = root.open_subkey(REGISTRY_FONTS_KEY) else {
            continue;
        };
        for value in key.enum_values().take(MAX_REGISTRY_VALUES) {
            let Ok((_, data)) = value else { continue };
            if data.bytes.len() > 2 * (MAX_REGISTRY_VALUE_CHARS + 1) {
                continue;
            }
            let Ok(text) = String::from_reg_value(&data) else {
                continue;
            };
            values.push(text);
        }
    }
    let windir = std::env::var_os("WINDIR")
        .or_else(|| std::env::var_os("SystemRoot"))
        .map(PathBuf::from);
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let user_profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
    registry_directories_with_env(
        &values,
        base,
        windir.as_deref(),
        local_app_data.as_deref(),
        user_profile.as_deref(),
        MAX_REGISTRY_DIRS,
        |path| path.is_dir(),
    )
}

fn is_font_file(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "ttf" | "otf" | "ttc" | "otc"
            )
        })
}

pub(super) fn index(roots: &[PathBuf]) -> Index {
    let mut fonts = Vec::new();
    let mut stack = Vec::new();
    let mut seen = HashSet::new();
    let mut canonical_roots = Vec::new();
    for root in roots {
        let Ok(root) = root.canonicalize() else {
            continue;
        };
        if !root.is_dir() || !seen.insert(root.clone()) {
            continue;
        }
        canonical_roots.push(root.clone());
        stack.push((root, 0usize));
    }
    stack.reverse();
    let mut entries = 0usize;
    let mut seen_files = HashSet::new();
    'scan: while let Some((directory, depth)) = stack.pop() {
        let Ok(listing) = std::fs::read_dir(&directory) else {
            continue;
        };
        for item in listing {
            if entries >= MAX_ENTRIES || fonts.len() >= MAX_FONTS {
                break 'scan;
            }
            entries += 1;
            let Ok(item) = item else { continue };
            let path = item.path();
            let Ok(metadata) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            let Ok(canonical) = path.canonicalize() else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                if !canonical.is_file()
                    || !canonical_roots
                        .iter()
                        .any(|root| canonical.starts_with(root))
                {
                    continue;
                }
            } else if canonical != path {
                continue;
            }
            if metadata.is_dir() {
                if depth < MAX_DEPTH && seen.insert(path.clone()) {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !is_font_file(&path) || !seen_files.insert(canonical.clone()) {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let stem = compact_name(stem);
            if stem.is_empty() {
                continue;
            }
            fonts.push(IndexedFont {
                path: canonical,
                stem,
                names: OnceLock::new(),
            });
        }
    }
    fonts.sort_by(|a, b| a.path.cmp(&b.path));
    Index {
        fonts,
        name_bytes: AtomicUsize::new(0),
    }
}

impl IndexedFont {
    fn cached_names(&self, counter: &AtomicUsize) -> &BTreeSet<String> {
        self.names
            .get_or_init(|| name_keys_of_file(&self.path, counter))
    }
}

fn read_counted(file: &mut File, buf: &mut [u8], counter: &AtomicUsize) -> bool {
    if file.read_exact(buf).is_err() {
        return false;
    }
    counter.fetch_add(buf.len(), Ordering::Relaxed);
    true
}

fn collection_bases(file: &mut File, counter: &AtomicUsize) -> Vec<u64> {
    let mut header = [0u8; 12];
    if file.seek(SeekFrom::Start(0)).is_err() || !read_counted(file, &mut header, counter) {
        return Vec::new();
    }
    if &header[..4] != b"ttcf" {
        return vec![0];
    }
    let count = u32::from_be_bytes([header[8], header[9], header[10], header[11]]) as usize;
    if count == 0 || count > MAX_COLLECTION_FACES {
        return Vec::new();
    }
    let mut offsets = vec![0u8; count * 4];
    if !read_counted(file, &mut offsets, counter) {
        return Vec::new();
    }
    offsets
        .chunks_exact(4)
        .map(|bytes| u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as u64)
        .collect()
}

fn name_table_at(file: &mut File, base: u64, counter: &AtomicUsize) -> Option<Vec<u8>> {
    let mut head = [0u8; 12];
    file.seek(SeekFrom::Start(base)).ok()?;
    if !read_counted(file, &mut head, counter) {
        return None;
    }
    let tables = u16::from_be_bytes([head[4], head[5]]) as usize;
    if tables == 0 || tables > MAX_SFNT_TABLES {
        return None;
    }
    let mut directory = vec![0u8; tables * 16];
    if !read_counted(file, &mut directory, counter) {
        return None;
    }
    let (offset, length) = directory.chunks_exact(16).find_map(|record| {
        (&record[..4] == b"name").then(|| {
            (
                u32::from_be_bytes([record[8], record[9], record[10], record[11]]),
                u32::from_be_bytes([record[12], record[13], record[14], record[15]]) as usize,
            )
        })
    })?;
    if length == 0 || length > MAX_NAME_TABLE_BYTES {
        return None;
    }
    let mut table = vec![0u8; length];
    // Table offsets in a collection are from the start of the file.
    file.seek(SeekFrom::Start(u64::from(offset))).ok()?;
    if !read_counted(file, &mut table, counter) {
        return None;
    }
    Some(table)
}

pub(super) fn name_keys_of_file(path: &Path, counter: &AtomicUsize) -> BTreeSet<String> {
    let Ok(mut file) = File::open(path) else {
        return BTreeSet::new();
    };
    let mut keys = BTreeSet::new();
    for base in collection_bases(&mut file, counter) {
        if let Some(table) = name_table_at(&mut file, base, counter) {
            keys.extend(super::name_keys_from_name_table(&table));
        }
    }
    keys
}

/// Process-wide host font index. Building it only reads directory entries, so
/// repeated document loads do not rescan names. Each document still selects
/// and reads its own faces.
pub(super) fn system() -> &'static Index {
    static INDEX: OnceLock<Index> = OnceLock::new();
    INDEX.get_or_init(|| index(&system_roots()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn existing_dirs<'a>(paths: &'a [&'a str]) -> impl Fn(&Path) -> bool + 'a {
        let known: HashSet<PathBuf> = paths.iter().map(PathBuf::from).collect();
        move |path: &Path| known.contains(path)
    }

    #[test]
    fn registry_directories_admit_existing_parents_of_font_values() {
        let base = Path::new(r"C:\Windows\Fonts");
        let values: Vec<String> = [
            // Bare file name relative to the font directory.
            "segoeui.ttf",
            // Absolute custom install location.
            r"C:\Custom\Fonts\MyFont.otf",
            // UNC share.
            r"\\server\share\fonts\net.ttf",
            // Not a font file.
            r"C:\Custom\Fonts\readme.txt",
            // Missing directory: fail closed.
            r"C:\Missing\gone.ttf",
            // Malformed data.
            "bad\u{0}name.ttf",
            "   ",
        ]
        .iter()
        .map(|value| value.to_string())
        .collect();
        let exists = existing_dirs(&[
            r"C:\Windows\Fonts",
            r"C:\Custom\Fonts",
            r"\\server\share\fonts",
        ]);
        assert_eq!(
            registry_directories(&values, base, MAX_REGISTRY_DIRS, exists),
            vec![
                PathBuf::from(r"C:\Windows\Fonts"),
                PathBuf::from(r"C:\Custom\Fonts"),
                PathBuf::from(r"\\server\share\fonts"),
            ],
        );
    }

    #[test]
    fn registry_directories_dedupe_case_insensitively_and_respect_the_cap() {
        let base = Path::new(r"C:\Windows\Fonts");
        let values: Vec<String> = [
            r"segoeui.ttf",
            r"c:\windows\fonts\segoeuib.ttf",
            r"C:\First\a.ttf",
            r"C:\Second\b.ttf",
        ]
        .iter()
        .map(|value| value.to_string())
        .collect();
        let exists = existing_dirs(&[
            r"C:\Windows\Fonts",
            r"c:\windows\fonts",
            r"C:\First",
            r"C:\Second",
        ]);
        assert_eq!(
            registry_directories(&values, base, MAX_REGISTRY_DIRS, &exists),
            vec![
                PathBuf::from(r"C:\Windows\Fonts"),
                PathBuf::from(r"C:\First"),
                PathBuf::from(r"C:\Second")
            ],
        );
        assert_eq!(
            registry_directories(&values, base, 2, exists),
            vec![
                PathBuf::from(r"C:\Windows\Fonts"),
                PathBuf::from(r"C:\First")
            ],
        );
    }

    #[test]
    fn registry_directories_skip_drive_and_share_roots() {
        let base = Path::new(r"C:\Windows\Fonts");
        let values: Vec<String> = [r"C:\segoeui.ttf", r"\\server\share.ttf"]
            .iter()
            .map(|value| value.to_string())
            .collect();
        let exists = existing_dirs(&[r"C:\", r"\\server"]);
        assert!(registry_directories(&values, base, MAX_REGISTRY_DIRS, exists).is_empty());
    }

    #[test]
    fn registry_path_rooting_is_text_based() {
        assert!(registry_path_is_rooted(r"C:\Custom\Fonts\a.ttf"));
        assert!(registry_path_is_rooted(r"d:/fonts/a.ttf"));
        assert!(registry_path_is_rooted(r"\\server\share\a.ttf"));
        assert!(!registry_path_is_rooted("segoeui.ttf"));
        assert!(!registry_path_is_rooted(r"fonts\a.ttf"));
    }

    #[test]
    fn registry_directories_expand_windows_env_placeholders_and_fail_closed() {
        let base = Path::new(r"C:\Windows\Fonts");
        let windir = Path::new(r"C:\Windows");
        let local_app_data = Path::new(r"C:\Users\Alice\AppData\Local");
        let user_profile = Path::new(r"C:\Users\Alice");
        let values: Vec<String> = [
            r"%LOCALAPPDATA%\Microsoft\Windows\Fonts\UserEmoji.ttf",
            r"%SystemRoot%\Fonts\segoeui.ttf",
            r"%userprofile%\CustomFonts\Brand.otf",
            r"%UNKNOWN_ENV%\Fonts\Bad.ttf",
        ]
        .iter()
        .map(|value| value.to_string())
        .collect();
        let exists = existing_dirs(&[
            r"C:\Users\Alice\AppData\Local\Microsoft\Windows\Fonts",
            r"C:\Windows\Fonts",
            r"C:\Users\Alice\CustomFonts",
        ]);
        assert_eq!(
            registry_directories_with_env(
                &values,
                base,
                Some(windir),
                Some(local_app_data),
                Some(user_profile),
                MAX_REGISTRY_DIRS,
                exists,
            ),
            vec![
                PathBuf::from(r"C:\Users\Alice\AppData\Local\Microsoft\Windows\Fonts"),
                PathBuf::from(r"C:\Windows\Fonts"),
                PathBuf::from(r"C:\Users\Alice\CustomFonts"),
            ],
        );
    }

    #[test]
    fn name_candidate_rank_prioritizes_upright_regular_and_bold_within_cap() {
        assert_eq!(name_candidate_rank(Path::new("segoeui.ttf")), 0);
        assert_eq!(name_candidate_rank(Path::new("SegoeUI-Regular.ttf")), 0);
        assert_eq!(name_candidate_rank(Path::new("segoeuib.ttf")), 1);
        assert_eq!(name_candidate_rank(Path::new("SegoeUI-Bold.ttf")), 1);
        assert_eq!(name_candidate_rank(Path::new("malgunbd.ttf")), 1);
        assert_eq!(name_candidate_rank(Path::new("segoeuil.ttf")), 2);
        assert_eq!(name_candidate_rank(Path::new("seguisb.ttf")), 2);
        assert_eq!(name_candidate_rank(Path::new("segoeuii.ttf")), 3);
        assert_eq!(name_candidate_rank(Path::new("segoeuiz.ttf")), 3);

        // Across a 12-file family like Segoe UI, sorting by rank keeps upright
        // Regular and upright Bold inside MAX_CANDIDATES_PER_NAME (8).
        let mut stems = vec![
            "segoeui.ttf",
            "segoeuib.ttf",
            "segoeuii.ttf",
            "segoeuil.ttf",
            "segoeuisl.ttf",
            "segoeuiz.ttf",
            "seguibl.ttf",
            "seguibli.ttf",
            "seguili.ttf",
            "seguisb.ttf",
            "seguisbi.ttf",
            "seguisli.ttf",
        ];
        stems.sort_by_key(|file| (name_candidate_rank(Path::new(file)), *file));
        stems.truncate(MAX_CANDIDATES_PER_NAME);
        assert!(stems.contains(&"segoeui.ttf"));
        assert!(stems.contains(&"segoeuib.ttf"));
    }
}
