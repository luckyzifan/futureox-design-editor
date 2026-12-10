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
            found.sort();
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

    /// Stem candidates for one requested name, preferring regular-looking stems
    /// before path order so priority-ordered installs never sort families alphabetically.
    #[cfg(any(windows, test))]
    pub(super) fn candidates_for_name(&self, name: &str) -> Vec<PathBuf> {
        let key = compact_name(name);
        if key.chars().count() < 4 {
            return Vec::new();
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
        found
    }

    /// Name-table candidates for one requested name, reading cached `name` tables only.
    #[cfg(any(windows, test))]
    pub(super) fn name_table_candidates_for_name(&self, name: &str) -> Vec<PathBuf> {
        let key = compact_name(name);
        if key.chars().count() < 4 {
            return Vec::new();
        }
        let mut paths = Vec::new();
        for font in &self.fonts {
            let keys = font.cached_names(&self.name_bytes);
            if keys.contains(&key) {
                paths.push(font.path.clone());
            }
        }
        paths.sort_by(|left, right| {
            name_candidate_rank(left)
                .cmp(&name_candidate_rank(right))
                .then(left.cmp(right))
        });
        paths.dedup();
        paths.truncate(MAX_CANDIDATES_PER_NAME);
        paths
    }

    pub(super) fn name_bytes_read(&self) -> usize {
        self.name_bytes.load(Ordering::Relaxed)
    }
}

/// Regular-looking stems stay inside the candidate cap when many files share
/// a family key. Rank still rejects a file whose name table does not match.
fn name_candidate_rank(path: &Path) -> u8 {
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(compact_name)
        .unwrap_or_default();
    u8::from(!(stem.contains("regular") || stem.contains("book") || stem.contains("normal")))
}

/// Fixed per-platform font roots. The kernel never accepts a caller-supplied
/// directory: this is a runtime fallback for locally installed faces, not a
/// file-read API.
pub(super) fn system_roots() -> Vec<PathBuf> {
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
