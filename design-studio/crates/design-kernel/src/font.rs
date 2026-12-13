//! Shared glyph shaping, Unicode wrapping and portable font resources.
//! UAX #9 visual runs, UAX #14 break opportunities and UAX #29 graphemes
//! delimit shaping; line breaks never split a shaped cluster.
use crate::{
    math::Point,
    path::{Command, Path},
    scene::Node,
};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::path::PathBuf;
use std::str::FromStr as _;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{Arc, RwLock},
};
use unicode_segmentation::UnicodeSegmentation;
mod pretty_wrap;
pub mod sfnt;
pub use sfnt::face_name_value;
#[cfg(not(target_arch = "wasm32"))]
use sfnt::checked_face_name;
pub use crate::text_model::{
    FontResource, SKETCH_UI_DISPLAY_ID, SKETCH_UI_TEXT_ID, SketchSourceNames, TextCase,
    TextParagraph, TextRun, TextStyle, TextVariation, valid_run_variations, validate_node,
};
use crate::text_model::{TextMetrics, TextSize, sketch_source_names_by_node, valid_font_id};

/// Inspect only the selected file. Browser/local file imports use these face
/// indices instead of assuming a collection's first face matches its name.
pub fn faces_json(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("Font file exceeds 20 MiB".into());
    }
    let count = ttf_parser::fonts_in_collection(bytes).unwrap_or(1);
    if count > 256 {
        return Err("Font collection exceeds 256 faces".into());
    }
    let mut faces = Vec::new();
    for index in 0..count {
        let face = ttf_parser::Face::parse(bytes, index).map_err(|_| "Invalid font face")?;
        let name = |id| face_name_value(&face, &[id]).unwrap_or_default();
        // Legacy name IDs stay in family/style so existing importers keep their
        // current identity. Typographic names, OS/2 weight and fvar axes are
        // additive: a variable file can be matched by wght instead of a static
        // style sibling. At most 16 axes are reported.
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
            axes.push(serde_json::json!({
                "tag": tag,
                "min": axis.min_value,
                "default": axis.def_value,
                "max": axis.max_value,
            }));
        }
        faces.push(serde_json::json!({
            "index": index,
            "family": name(ttf_parser::name_id::FAMILY),
            "style": name(ttf_parser::name_id::SUBFAMILY),
            "postscript": name(ttf_parser::name_id::POST_SCRIPT_NAME),
            "typographicFamily": name(ttf_parser::name_id::TYPOGRAPHIC_FAMILY),
            "typographicStyle": name(ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY),
            "weight": face.weight().to_number(),
            "italic": face.is_italic() || face.is_oblique(),
            "variable": face.is_variable(),
            "axes": axes,
        }));
    }
    serde_json::to_string(&faces).map_err(|e| e.to_string())
}

#[derive(Clone)]
struct FontData {
    bytes: Arc<Vec<u8>>,
    digest: [u8; 32],
    index: u32,
    /// Original base64 payload from `FontResource::data` so repeated
    /// `with_resources()` calls bypass multi-MB SHA-256 hashing.
    source_b64: Option<Arc<str>>,
    /// True when the face exposes an OpenType `fvar` table (variable font).
    is_variable: bool,
    /// True when the face's PostScript name starts with `"PingFangSC-"`.
    is_pingfang_sc: bool,
}
impl FontData {
    fn new(
        bytes: Arc<Vec<u8>>,
        digest: [u8; 32],
        index: u32,
        source_b64: Option<Arc<str>>,
    ) -> Self {
        let (is_variable, is_pingfang_sc) = ttf_parser::Face::parse(&bytes, index)
            .ok()
            .map_or((false, false), |face| {
                (face.is_variable(), is_pingfang_sc(&face))
            });
        Self {
            bytes,
            digest,
            index,
            source_b64,
            is_variable,
            is_pingfang_sc,
        }
    }
}

/// Host-owned faces used only to resolve non-embedded Sketch source names.
/// They never enter `Document::fonts`, so saving, `.sketch` round-trips and
/// PDF text operators keep the portable font contract.
#[derive(Clone, Default)]
struct LocalFonts {
    faces: BTreeMap<String, FontData>,
    /// Compacted PostScript/family/style name to internal face id.
    names: BTreeMap<String, String>,
    /// Ordered host system fallback faces (e.g. `.SFNS-Regular`,
    /// `PingFangSC-Regular` on macOS) used only for unresolved
    /// `sketchSourceFonts` entries without mutating authored font names.
    sketch_system_fallbacks: Vec<String>,
    /// Ordered host-installed faces used as general shaping fallbacks for
    /// glyphs the authored fonts do not cover (Windows UI/CJK/symbol faces).
    /// Only the trusted host installs these; document names never populate it.
    /// The list is platform-independent so the WASM renderer can consume the
    /// same host-resolved faces through `install_local_fonts_json`.
    platform_fallbacks: Vec<String>,
    /// `platform_fallbacks` grouped by the installed face's own family name,
    /// in host priority order. Each group holds `(OS/2 weight, face id)`
    /// ordered by weight so shaping can pick the real Regular/Bold face for
    /// the requested weight instead of smearing one static face. Derived from
    /// `faces` + `platform_fallbacks`; rebuilt whenever either changes.
    platform_families: Vec<PlatformFamily>,
    total_bytes: usize,
    /// Separate byte accounting for host-installed platform fallback faces so
    /// large OS fallback sets (~60 MiB on Windows) never starve document fonts.
    platform_bytes: usize,
}

/// One host platform fallback family: the compacted family name its member
/// faces share plus the members ordered by weight and id.
#[derive(Clone, Default)]
struct PlatformFamily {
    key: String,
    faces: Vec<(u16, String)>,
}

impl LocalFonts {
    /// Weight of one installed face, parsed from its OS/2 table. `None` when
    /// the face cannot be opened (then it simply stays out of family groups).
    fn face_weight(&self, id: &str) -> Option<u16> {
        let data = self.faces.get(id)?;
        ttf_parser::Face::parse(&data.bytes, data.index)
            .ok()
            .map(|face| face.weight().to_number())
    }

    fn register_platform_family_face(&mut self, id: &str) {
        let Some(data) = self.faces.get(id) else { return };
        let key = ttf_parser::Face::parse(&data.bytes, data.index)
            .ok()
            .and_then(|face| {
                face_name_value(
                    &face,
                    &[ttf_parser::name_id::TYPOGRAPHIC_FAMILY, ttf_parser::name_id::FAMILY],
                )
            })
            .map(|name| compact_font_name(&name))
            .filter(|key| !key.is_empty())
            .unwrap_or_else(|| id.to_owned());
        let weight = self.face_weight(id).unwrap_or(400);
        match self.platform_families.iter_mut().find(|family| family.key == key) {
            Some(family) => {
                if !family.faces.iter().any(|(_, face)| face == id) {
                    family.faces.push((weight, id.to_owned()));
                    family.faces.sort();
                }
            }
            None => self.platform_families.push(PlatformFamily {
                key,
                faces: vec![(weight, id.to_owned())],
            }),
        }
    }

    /// Rebuild the family groups from the installed platform faces. Used when
    /// a face set is carried across documents (the groups are derived state
    /// and never part of a transfer payload).
    fn rebuild_platform_families(&mut self) {
        self.platform_families.clear();
        let ids = self.platform_fallbacks.clone();
        for id in ids {
            self.register_platform_family_face(&id);
        }
    }

    /// Whether `name` already resolved to a face whose family has a real bold
    /// sibling (weight at least 100 above the resolved face). Families without
    /// a bold face keep the synthetic-bold fallback.
    #[cfg(not(target_arch = "wasm32"))]
    fn platform_family_has_bold(&self, name: &str) -> bool {
        let Some(id) = self.names.get(&compact_font_name(name)).map(String::as_str) else {
            return false;
        };
        let Some(family) = self
            .platform_families
            .iter()
            .find(|family| family.faces.iter().any(|(_, face)| face == id))
        else {
            return false;
        };
        let primary = family
            .faces
            .iter()
            .find(|(_, face)| face == id)
            .map(|(weight, _)| *weight)
            .unwrap_or(0);
        family
            .faces
            .iter()
            .any(|(weight, _)| *weight >= 600 && *weight >= primary.saturating_add(100))
    }

    /// Weight of the face a family name already resolved to.
    #[cfg(not(target_arch = "wasm32"))]
    fn platform_family_primary_weight(&self, name: &str) -> Option<u16> {
        let id = self.names.get(&compact_font_name(name))?;
        self.face_weight(id)
    }
}

fn host_font_id(digest: [u8; 32], index: u32) -> String {
    let hex = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("{HOST_FONT_ID_PREFIX}{hex}-{index}")
}

/// Hex SHA-256 carried by a shared host font payload entry. Exactly 64 hex
/// digits, nothing else.
fn parse_hex_digest(value: &str) -> Option<[u8; 32]> {
    if value.len() != 64 {
        return None;
    }
    let mut digest = [0u8; 32];
    for (index, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        let high = (pair[0] as char).to_digit(16)?;
        let low = (pair[1] as char).to_digit(16)?;
        digest[index] = (high * 16 + low) as u8;
    }
    Some(digest)
}

fn compact_font_name(value: &str) -> String {
    value
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '-' | '\u{00a0}'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn face_name_key_set(
    family: Option<String>,
    style: Option<String>,
    postscript: Option<String>,
) -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    for name in family.iter().chain(postscript.iter()) {
        let key = compact_font_name(name);
        if !key.is_empty() {
            keys.insert(key);
        }
    }
    if let (Some(family), Some(style)) = (&family, &style) {
        for separator in [" ", ""] {
            let key = compact_font_name(&format!("{family}{separator}{style}"));
            if !key.is_empty() {
                keys.insert(key);
            }
        }
    }
    keys
}

fn face_name_keys(face: &ttf_parser::Face<'_>) -> BTreeSet<String> {
    face_name_key_set(
        face_name_value(
            face,
            &[
                ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                ttf_parser::name_id::FAMILY,
            ],
        ),
        face_name_value(
            face,
            &[
                ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
                ttf_parser::name_id::SUBFAMILY,
            ],
        ),
        face_name_value(face, &[ttf_parser::name_id::POST_SCRIPT_NAME]),
    )
}

#[cfg(not(target_arch = "wasm32"))]
struct NameTableRecord {
    language: u16,
    name_id: u16,
    unicode: Option<String>,
    mac_roman: Option<String>,
}

fn read_be_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

/// Unicode names use the same platforms as ttf-parser 0.25 `Name::to_string`:
/// Unicode, plus Windows symbol and BMP. An unpaired surrogate drops the
/// whole record. An odd trailing byte is ignored.
#[cfg(not(target_arch = "wasm32"))]
fn unicode_name_string(platform: u16, encoding: u16, raw: &[u8]) -> Option<String> {
    let unicode = platform == 0 || (platform == 3 && (encoding == 0 || encoding == 1));
    if !unicode {
        return None;
    }
    let mut units = Vec::with_capacity(raw.len() / 2);
    let mut index = 0;
    while index + 1 < raw.len() {
        units.push(u16::from_be_bytes([raw[index], raw[index + 1]]));
        index += 2;
    }
    String::from_utf16(&units).ok()
}

#[cfg(not(target_arch = "wasm32"))]
fn mac_roman_name_string(platform: u16, encoding: u16, raw: &[u8]) -> Option<String> {
    if platform != 1 || encoding != 0 || !raw.iter().all(|byte| matches!(*byte, b' '..=b'~')) {
        return None;
    }
    checked_face_name(std::str::from_utf8(raw).ok()?).map(str::to_owned)
}

/// Records ttf-parser would yield. The first record it cannot parse ends the
/// list, matching `NamesIter`.
#[cfg(not(target_arch = "wasm32"))]
fn name_table_records(table: &[u8]) -> Option<Vec<NameTableRecord>> {
    let version = read_be_u16(table, 0)?;
    let count = usize::from(read_be_u16(table, 2)?);
    let storage_offset = usize::from(read_be_u16(table, 4)?);
    let mut cursor = 6usize;
    if version == 1 {
        let languages = usize::from(read_be_u16(table, cursor)?);
        cursor = cursor
            .checked_add(2)?
            .checked_add(languages.checked_mul(4)?)?;
        if cursor > table.len() {
            return None;
        }
    } else if version != 0 {
        return None;
    }
    let records_end = cursor.checked_add(count.checked_mul(12)?)?;
    if records_end > table.len() {
        return None;
    }
    let storage_at = records_end.max(storage_offset);
    if storage_at > table.len() {
        return None;
    }
    let storage = &table[storage_at..];
    let mut records = Vec::with_capacity(count);
    for index in 0..count {
        let at = cursor + index * 12;
        let platform = read_be_u16(table, at)?;
        if platform > 4 {
            break;
        }
        let encoding = read_be_u16(table, at + 2)?;
        let language = read_be_u16(table, at + 4)?;
        let name_id = read_be_u16(table, at + 6)?;
        let length = usize::from(read_be_u16(table, at + 8)?);
        let offset = usize::from(read_be_u16(table, at + 10)?);
        let Some(end) = offset.checked_add(length) else {
            break;
        };
        let Some(raw) = storage.get(offset..end) else {
            break;
        };
        records.push(NameTableRecord {
            language,
            name_id,
            unicode: unicode_name_string(platform, encoding, raw),
            mac_roman: mac_roman_name_string(platform, encoding, raw),
        });
    }
    Some(records)
}

#[cfg(not(target_arch = "wasm32"))]
fn pick_name_table_value(
    records: &[NameTableRecord],
    ids: &[u16],
    mac_roman: bool,
) -> Option<String> {
    for id in ids {
        let mut fallback = None;
        for record in records.iter().filter(|record| record.name_id == *id) {
            let text = if mac_roman {
                record.mac_roman.as_deref()
            } else {
                record.unicode.as_deref().and_then(checked_face_name)
            };
            let Some(text) = text else { continue };
            if (!mac_roman && record.language == 0x0409) || (mac_roman && record.language == 0) {
                return Some(text.to_owned());
            }
            if fallback.is_none() {
                fallback = Some(text.to_owned());
            }
        }
        if let Some(fallback) = fallback {
            return Some(fallback);
        }
    }
    None
}

/// Family, style and PostScript keys from a raw `name` table. Used when the
/// file name does not contain the Sketch source name. Must agree with
/// `face_name_keys` for every face ttf-parser can open.
#[cfg(not(target_arch = "wasm32"))]
pub(super) fn name_keys_from_name_table(table: &[u8]) -> BTreeSet<String> {
    let Some(records) = name_table_records(table) else {
        return BTreeSet::new();
    };
    let family_ids = [
        ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
        ttf_parser::name_id::FAMILY,
    ];
    let style_ids = [
        ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
        ttf_parser::name_id::SUBFAMILY,
    ];
    let postscript_ids = [ttf_parser::name_id::POST_SCRIPT_NAME];
    face_name_key_set(
        pick_name_table_value(&records, &family_ids, false)
            .or_else(|| pick_name_table_value(&records, &family_ids, true)),
        pick_name_table_value(&records, &style_ids, false)
            .or_else(|| pick_name_table_value(&records, &style_ids, true)),
        pick_name_table_value(&records, &postscript_ids, false)
            .or_else(|| pick_name_table_value(&records, &postscript_ids, true)),
    )
}

/// True for faces whose named style is intrinsically bold or slanted. Variable
/// fonts may report a named instance such as Thin/Medium while still serving
/// regular text through their axes, so only bold/slanted styles are excluded
/// from representing a bare family.
#[cfg(not(target_arch = "wasm32"))]
fn bold_or_italic_style(face: &ttf_parser::Face<'_>) -> bool {
    face_name_value(
        face,
        &[
            ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
            ttf_parser::name_id::SUBFAMILY,
        ],
    )
    .map(|name| compact_font_name(&name))
    .is_some_and(|style| {
        ["bold", "black", "heavy", "italic", "oblique"]
            .iter()
            .any(|marker| style.contains(marker))
    })
}

/// Rank a face against a requested source name. PostScript is the most exact
/// identity; a bare family name prefers Regular/Book/Normal over the first
/// collection face or a bold sibling file.
#[cfg(not(target_arch = "wasm32"))]
fn source_face_rank(face: &ttf_parser::Face<'_>, wanted: &str) -> Option<u8> {
    let family = face_name_value(
        face,
        &[
            ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
            ttf_parser::name_id::FAMILY,
        ],
    )
    .map(|name| compact_font_name(&name));
    let style = face_name_value(
        face,
        &[
            ttf_parser::name_id::TYPOGRAPHIC_SUBFAMILY,
            ttf_parser::name_id::SUBFAMILY,
        ],
    )
    .map(|name| compact_font_name(&name));
    let postscript = face_name_value(face, &[ttf_parser::name_id::POST_SCRIPT_NAME])
        .map(|name| compact_font_name(&name));
    if postscript.as_deref() == Some(wanted) {
        return Some(0);
    }
    if let (Some(family), Some(style)) = (&family, &style)
        && compact_font_name(&format!("{family} {style}")) == wanted
    {
        return Some(1);
    }
    if family.as_deref() == Some(wanted) {
        return Some(match style.as_deref() {
            Some("regular" | "book" | "normal") => 2,
            _ => 3,
        });
    }
    face_name_keys(face).contains(wanted).then_some(4)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalFontInput {
    family: String,
    #[serde(default)]
    postscript: Option<String>,
    /// Base64 font file bytes. Empty when [`Self::share_digest`] points at a
    /// file carried by an earlier entry of the same payload.
    #[serde(default)]
    data: String,
    #[serde(default)]
    index: u32,
    #[serde(default)]
    sketch_system_fallback: bool,
    /// Host-resolved platform fallback face carried to the WASM renderer.
    /// The entry joins the general shaping fallback chain in payload order.
    #[serde(default)]
    platform_fallback: bool,
    /// Hex SHA-256 of a file an earlier entry already carried (TTC siblings
    /// travel once). The installer reuses the resident face bytes.
    #[serde(default)]
    share_digest: Option<String>,
}
#[cfg(not(target_arch = "wasm32"))]
#[derive(serde::Deserialize)]
struct PlatformFallbackSpec {
    #[serde(default)]
    dirs: Vec<PathBuf>,
    #[serde(default)]
    families: Vec<String>,
}

// Internal shaping IDs cannot be stored as document font resources. The
// locally installed typeface never joins the document's transferable fonts.
#[cfg(not(target_arch = "wasm32"))]
mod local_sources;
#[cfg(not(target_arch = "wasm32"))]
pub use local_sources::{is_rooted_font_path, standard_system_font_roots, windows_font_directory};
#[cfg(target_os = "macos")]
mod macos_outlines;

const HOST_FONT_ID_PREFIX: &str = "\0host:";
const MAX_HOST_FONT_BYTES: usize = 20 * 1024 * 1024;
/// Document-scoped host faces (`load_local_fonts`, `install_local_font`).
const MAX_HOST_FONTS: usize = 16;
const MAX_HOST_FONT_TOTAL_BYTES: usize = 64 * 1024 * 1024;
/// One candidate face during host-directory installation, with the identity
/// needed to pick a real Regular and a real Bold face per family.
#[cfg(not(target_arch = "wasm32"))]
struct SourceFaceChoice {
    rank: u8,
    italic: bool,
    weight: u16,
    path: std::path::PathBuf,
    index: u32,
    keys: BTreeSet<String>,
}

/// Candidate ordering inside one slot. The exact PostScript/style rank always
/// wins. Platform fallback slots additionally prefer upright faces and the
/// weight nearest the slot target (400 for Regular, 700 for Bold); document
/// source fonts keep the historical rank-then-path order.
#[cfg(not(target_arch = "wasm32"))]
fn source_choice_preferred(
    platform: bool,
    target_weight: u16,
    candidate: &SourceFaceChoice,
    current: &SourceFaceChoice,
) -> bool {
    if candidate.rank != current.rank {
        return candidate.rank < current.rank;
    }
    if platform {
        if candidate.italic != current.italic {
            return !candidate.italic;
        }
        let distance = |choice: &SourceFaceChoice| choice.weight.abs_diff(target_weight);
        if distance(candidate) != distance(current) {
            return distance(candidate) < distance(current);
        }
    }
    (&candidate.path, candidate.index) < (&current.path, current.index)
}

/// Session platform fallback faces: at most two (Regular + Bold) per family
/// for the host's script-ordered family list. Kept separate from
/// [`MAX_HOST_FONTS`] so Windows fallback coverage never consumes the
/// document-scoped host font allowance.
const MAX_PLATFORM_FONTS: usize = 32;
/// Trusted host family limit for one platform fallback spec.
#[cfg(not(target_arch = "wasm32"))]
const MAX_PLATFORM_FAMILIES: usize = 16;
/// Budget for host platform fallback faces, counted once per unique font
/// file (TTC siblings and shared payload entries reuse the resident bytes).
/// Windows script coverage installs up to two faces for ~15 families; the
/// unique files are ~85 MiB, so 92 MiB covers a full Regular+Bold set while
/// its base64 transfer (~123 MiB) stays inside the preparation frame's
/// 128 MiB binary bound. The same bound applies to the resident set and to
/// the one-shot WASM transfer so both lanes carry the identical face set.
const MAX_PLATFORM_PAYLOAD_BYTES: usize = 92 * 1024 * 1024;

/// Outcome of one bounded platform fallback transfer to the WASM renderer.
pub(crate) struct PlatformFontPayload {
    pub json: String,
    pub faces: usize,
    pub dropped: usize,
    pub bytes: usize,
}

#[cfg(target_os = "macos")]
fn system_sketch_ui_face(id: &str) -> Option<&'static FontData> {
    const PATH: &str = "/System/Library/PrivateFrameworks/FontServices.framework/Resources/Reserved/PingFangUI.ttc";
    static FACES: std::sync::OnceLock<Option<[FontData; 2]>> = std::sync::OnceLock::new();
    if !matches!(id, SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID) {
        return None;
    }
    let faces = FACES
        .get_or_init(|| {
            use std::io::Read as _;
            if !macos_outlines::available() {
                return None;
            }
            // CoreText resolves regular Simplified Chinese to these two UI
            // optical faces at 16 and 46 pt. Discover their active collection
            // indices at runtime because the order can change with macOS.
            let mut data = Vec::new();
            let limit = 96 * 1024 * 1024;
            let mut source = std::fs::File::open(PATH).ok()?.take(limit + 1);
            source.read_to_end(&mut data).ok()?;
            if data.len() as u64 > limit {
                return None;
            }
            let find = |instance: &str, variable_face: &str| {
                (0..ttf_parser::fonts_in_collection(&data)?).find(|&index| {
                    ttf_parser::Face::parse(&data, index).is_ok_and(|face| {
                        let regular_axis = face.variation_axes().into_iter().any(|axis| {
                            axis.tag == ttf_parser::Tag::from_bytes(b"wght")
                                && axis.min_value <= 400.
                                && axis.max_value >= 400.
                        });
                        face.names().into_iter().any(|item| {
                            if item.name_id != ttf_parser::name_id::POST_SCRIPT_NAME {
                                return false;
                            }
                            let name = item.to_string();
                            name.as_deref() == Some(instance)
                                || regular_axis && name.as_deref() == Some(variable_face)
                        })
                    })
                })
            };
            // Modern macOS exposes Regular as the wght=400 instance of
            // -Default. Some older installations expose it as a static face.
            let text = find(".PingFangUITextSC-Regular", ".PingFangUITextSC-Default")?;
            let display = find(
                ".PingFangUIDisplaySC-Regular",
                ".PingFangUIDisplaySC-Default",
            )?;
            let digest = futureox_design_native_accel::sha256_digest(&data);
            let bytes = Arc::new(data);
            Some([
                FontData::new(bytes.clone(), digest, text, None),
                FontData::new(bytes, digest, display, None),
            ])
        })
        .as_ref()?;
    Some(&faces[usize::from(id == SKETCH_UI_DISPLAY_ID)])
}

#[cfg(not(target_os = "macos"))]
fn system_sketch_ui_face(_: &str) -> Option<&'static FontData> {
    None
}

/// Relocate one TTC/OTC face into a standalone `sfnt` binary within the 20 MiB
/// host-font budget, updating `head.checkSumAdjustment` so both native and
/// WASM `ttf-parser`/`rustybuzz` lanes consume identical single-face bytes.
#[cfg(any(test, all(target_os = "macos", not(target_arch = "wasm32"))))]
fn extract_ttc_face_sfnt(bytes: &[u8], index: u32) -> Option<Vec<u8>> {
    sfnt::extract_ttc_face_sfnt_bounded(bytes, index, MAX_HOST_FONT_BYTES).ok()
}

#[cfg(all(target_os = "macos", not(target_arch = "wasm32")))]
fn macos_sketch_system_fallback_faces() -> &'static [(Arc<Vec<u8>>, u32)] {
    static FACES: std::sync::OnceLock<Vec<(Arc<Vec<u8>>, u32)>> = std::sync::OnceLock::new();
    FACES.get_or_init(|| {
        let mut out = Vec::new();
        let sfns = std::path::Path::new("/System/Library/Fonts/SFNS.ttf");
        if let Ok(bytes) = std::fs::read(sfns)
            && bytes.len() <= MAX_HOST_FONT_BYTES
            && ttf_parser::Face::parse(&bytes, 0).is_ok()
        {
            out.push((Arc::new(bytes), 0));
        } else if let Ok(bytes) = std::fs::read("/System/Library/Fonts/Helvetica.ttc")
            && let Some(extracted) = extract_ttc_face_sfnt(&bytes, 0)
        {
            out.push((Arc::new(extracted), 0));
        }

        let mut pingfang_paths = vec![std::path::PathBuf::from(
            "/System/Library/Fonts/PingFang.ttc",
        )];
        for asset_root in [
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font8",
            "/System/Library/AssetsV2/com_apple_MobileAsset_Font7",
        ] {
            if let Ok(entries) = std::fs::read_dir(asset_root) {
                let mut candidates: Vec<std::path::PathBuf> = entries
                    .flatten()
                    .map(|entry| entry.path().join("AssetData/PingFang.ttc"))
                    .filter(|path| path.is_file())
                    .collect();
                candidates.sort();
                pingfang_paths.extend(candidates);
            }
        }
        for path in pingfang_paths {
            let Ok(meta) = std::fs::metadata(&path) else {
                continue;
            };
            if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            let count = ttf_parser::fonts_in_collection(&bytes).unwrap_or(1).min(64);
            let Some(face_index) = (0..count).find(|&idx| {
                ttf_parser::Face::parse(&bytes, idx).is_ok_and(|face| {
                    face_name_value(&face, &[ttf_parser::name_id::POST_SCRIPT_NAME]).as_deref()
                        == Some("PingFangSC-Regular")
                })
            }) else {
                continue;
            };
            let resolved = if bytes.starts_with(b"ttcf") {
                extract_ttc_face_sfnt(&bytes, face_index)
            } else if bytes.len() <= MAX_HOST_FONT_BYTES {
                Some(bytes)
            } else {
                None
            };
            if let Some(sfnt) = resolved {
                out.push((Arc::new(sfnt), 0));
                break;
            }
        }
        out
    })
}
// Each resident face owns its immutable bytes through a safe self-borrowing
// container. Arc clones share the parsed GSUB/GPOS tables instead of rebuilding
// their coverage digests for every glyph ascent, shaping run, or outline miss.
// No leaked buffers, lifetime casts, or hand-written unsafe ownership are used.
#[ouroboros::self_referencing]
struct ParsedFontFace {
    key: FontFaceKey,
    bytes: Arc<Vec<u8>>,
    #[borrows(bytes)]
    #[covariant]
    face: rustybuzz::Face<'this>,
}
#[derive(Clone, PartialEq, Eq, Hash)]
struct FontFaceKey {
    font: [u8; 32],
    index: u32,
    weight: u32,
    // Preserve order and exact f32 values, including duplicate axes: the
    // existing set_variations sequence, not a normalized approximation.
    axes: Vec<([u8; 4], u32)>,
}
struct FontFaceCache {
    inner: crate::read_cache::ReadCache<FontFaceKey, ParsedFontFace>,
    builds: u64,
}
impl Default for FontFaceCache {
    fn default() -> Self {
        Self {
            inner: crate::read_cache::ReadCache::new(128 * 1024 * 1024, 128),
            builds: 0,
        }
    }
}
impl ParsedFontFace {
    fn residency_charge(&self) -> usize {
        // Backing font bytes are shared via Arc<Vec<u8>> across variations of
        // the same file; charge a bounded fraction of the shared backing bytes
        // plus the full per-instance GSUB/GPOS lookup tables so multi-weight
        // variable fonts (e.g. NotoSansSC + bundled families) stay resident
        // without thrashing each other out of the 128 MiB cache.
        let face = self.borrow_face();
        let mut bytes = (self.borrow_bytes().capacity() / 8)
            .max(64 * 1024)
            .saturating_add(std::mem::size_of::<rustybuzz::Face<'_>>() + 512)
            .saturating_add(self.borrow_key().axes.capacity() * 36);
        for table in [face.tables().gsub, face.tables().gpos]
            .into_iter()
            .flatten()
        {
            bytes = bytes.saturating_add(usize::from(table.lookups.len()).max(4) * 256);
            for lookup in table.lookups {
                let subtable_size =
                    std::mem::size_of::<ttf_parser::gsub::SubstitutionSubtable<'_>>()
                        .max(std::mem::size_of::<ttf_parser::gpos::PositioningSubtable<'_>>());
                bytes = bytes.saturating_add(
                    usize::from(lookup.subtables.len())
                        .max(4)
                        .saturating_mul(subtable_size)
                        .saturating_mul(2),
                );
            }
        }
        bytes
    }
}
#[derive(Clone, PartialEq, Eq, Hash)]
struct ShapedRunKey {
    face: FontFaceKey,
    text: String,
    features: Vec<([u8; 4], u32, u32, u32)>,
    direction: u8,
    script: rustybuzz::Script,
    language: Option<rustybuzz::Language>,
    flags: u32,
    cluster_level: u8,
}
struct ShapedRun {
    infos: Vec<rustybuzz::GlyphInfo>,
    positions: Vec<rustybuzz::GlyphPosition>,
}
struct ShapedRunCache {
    inner: crate::read_cache::ReadCache<ShapedRunKey, ShapedRun>,
    builds: u64,
}
impl Default for ShapedRunCache {
    fn default() -> Self {
        Self {
            inner: crate::read_cache::ReadCache::new(8 * 1024 * 1024, 4096),
            builds: 0,
        }
    }
}
/// HarfBuzz shape plans, shared by every string that uses the same face,
/// script, direction, language and feature list. Plans hold lookup indices,
/// not glyph outlines or raster coverage.
#[derive(Clone, PartialEq, Eq, Hash)]
struct ShapePlanKey {
    face: FontFaceKey,
    features: Vec<([u8; 4], u32, u32, u32)>,
    direction: rustybuzz::Direction,
    /// `None` is rustybuzz's unset script. `Script::UNKNOWN` is a different
    /// plan input, so the two must not collapse.
    script: Option<rustybuzz::Script>,
    language: Option<rustybuzz::Language>,
}
struct ShapePlanCache {
    inner: crate::read_cache::ReadCache<ShapePlanKey, rustybuzz::ShapePlan>,
    builds: u64,
}
impl Default for ShapePlanCache {
    fn default() -> Self {
        Self {
            inner: crate::read_cache::ReadCache::new(8 * 1024 * 1024, 256),
            builds: 0,
        }
    }
}
/// Cached rich-text span outlines for `expand_rich_text`, sharing `Arc<Path>`
/// across repeated document reloads when text and font inputs are unchanged.
struct RichTextSpanCache {
    inner: crate::read_cache::ReadCache<Vec<u8>, Vec<(Option<String>, Arc<Path>)>>,
}
impl Default for RichTextSpanCache {
    fn default() -> Self {
        Self {
            inner: crate::read_cache::ReadCache::new(8 * 1024 * 1024, 512),
        }
    }
}
/// Shaped layout for `OutlineOutput::None`: glyph ids, advances and line
/// boxes. Outline commands and raster coverage stay in the glyph cache.
struct MeasureCache {
    inner: crate::read_cache::ReadCache<Arc<[u8]>, TextLayout>,
    builds: u64,
}
impl Default for MeasureCache {
    fn default() -> Self {
        Self {
            inner: crate::read_cache::ReadCache::new(4 * 1024 * 1024, 2048),
            builds: 0,
        }
    }
}
#[derive(Clone)]
pub struct Fonts {
    data: Arc<Vec<u8>>,
    data_digest: [u8; 32],
    default_is_variable: bool,
    default_is_noto_sans_sc: bool,
    default_is_pingfang_sc: bool,
    outlines: Arc<RwLock<crate::font_glyph_cache::Cache>>,
    text_paths: Arc<RwLock<crate::text_path_cache::Cache>>,
    rich_text_spans: Arc<RwLock<RichTextSpanCache>>,
    faces: Arc<RwLock<FontFaceCache>>,
    shaped_runs: Arc<RwLock<ShapedRunCache>>,
    shape_plans: Arc<RwLock<ShapePlanCache>>,
    measures: Arc<RwLock<MeasureCache>>,
    named: BTreeMap<String, FontData>,
    /// Runtime-only host faces for missing Sketch source fonts.
    local: LocalFonts,
    /// Resolve `sketchSourceFonts` against `local`. Native preparation enables
    /// this for every desktop host. A WASM host enables it by supplying bytes
    /// through `load_local_fonts`. The document font table is never modified.
    local_source_fonts: bool,
    /// Retained source names by text node id, copied at load. Derived state;
    /// never written back into the authored node.
    source_names: BTreeMap<String, SketchSourceNames>,
    local_sketch_ui: bool,
    /// Sketch's `allowFontSubpixelQuantization` counterpart: quantise each
    /// glyph's painted outline origin to whole local units. Off by default —
    /// shaped advances, layout, wrapping and caret geometry keep their
    /// fractional grid either way; only the drawn outlines move (the
    /// CoreText rendering-side quantisation, which never moves string
    /// positions). At zoom 1 with an integer camera this is device-pixel
    /// quantisation, the crisp-text case Sketch presents at 100%.
    quantize_glyph_origins: bool,
    /// Precomputed 32-byte SHA-256 stamp of font resources and measurement flags
    /// so `measure_key` appends 32 bytes instead of serializing every font id.
    resources_stamp: [u8; 32],
}
impl Default for Fonts {
    fn default() -> Self {
        let mut fonts = Self {
            data: Default::default(),
            data_digest: Default::default(),
            default_is_variable: false,
            default_is_noto_sans_sc: false,
            default_is_pingfang_sc: false,
            outlines: Default::default(),
            text_paths: Default::default(),
            rich_text_spans: Default::default(),
            faces: Default::default(),
            shaped_runs: Default::default(),
            shape_plans: Default::default(),
            measures: Default::default(),
            named: Default::default(),
            local: Default::default(),
            local_source_fonts: false,
            source_names: Default::default(),
            local_sketch_ui: false,
            quantize_glyph_origins: false,
            resources_stamp: [0u8; 32],
        };
        fonts.refresh_resources_stamp();
        fonts
    }
}
/// Small immutable identity of the font inputs, independent of mutable caches.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FontSourceStamp {
    default: [u8; 32],
    named: BTreeMap<String, ([u8; 32], u32)>,
    local: BTreeMap<String, ([u8; 32], u32)>,
    sketch_system_fallbacks: Vec<String>,
    platform_fallbacks: Vec<String>,
    quantized: bool,
    local_sketch_ui: bool,
    local_source_fonts: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum OutlineOutput {
    None,
    Measurement,
    Geometry,
    Spans,
    MotionSpans,
    Svg,
}
/// Indent of one list level and the gap after its marker, in em of the node
/// font size. Figma's exact list metrics are not measured here.
const LIST_LEVEL_INDENT: f64 = 1.25;
const LIST_MARKER_GAP: f64 = 0.5;
const LIST_BULLETS: [&str; 3] = ["\u{2022}", "\u{25E6}", "\u{25AA}"];

/// A list item's text inset: the level indent, the marker column of its level
/// and the gap. Every line of the paragraph starts there.
#[derive(Clone)]
struct ListItem {
    indent: f64,
    gap: f64,
    marker_width: f64,
    text: String,
}

/// One painted list marker: the byte where its paragraph starts, the marker
/// text and where its first glyph was placed. Tests read it; the glyph table
/// keeps the authored text alone.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ListMarker {
    pub start: usize,
    pub text: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Glyph {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_transform: Option<crate::math::Transform>,
    pub id: u16,
    pub font_id: String,
    pub size: f64,
    pub weight: f32,
    pub cluster: usize,
    pub cluster_end: usize,
    pub x: f64,
    pub y: f64,
    pub advance: f64,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub rtl: bool,
    #[serde(skip)]
    byte: usize,
    /// Preview width adjustment for the bundled Chinese fallback.
    #[serde(skip)]
    pub(crate) width_scale: f64,
    #[serde(skip)]
    pub(crate) height_scale: f64,
    #[serde(skip)]
    pub(crate) ink_offset: Point,
    #[serde(skip)]
    wrap_advance: f64,
    /// Variation coordinates this glyph was shaped with; outlines rebuild the
    /// same face so geometry matches the shaped advances exactly.
    #[serde(skip)]
    vars: Vec<rustybuzz::Variation>,
}

impl Glyph {
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn has_variations(&self) -> bool {
        !self.vars.is_empty()
            || self.width_scale != 1.
            || self.height_scale != 1.
            || self.ink_offset != Point::default()
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextLine {
    pub start: usize,
    pub end: usize,
    pub width: f64,
    pub y: f64,
    pub height: f64,
}
#[derive(Clone, Serialize)]
pub struct TextLayout {
    pub spans: Vec<TextSpan>,
    pub width: f64,
    pub height: f64,
    pub lines: Vec<TextLine>,
    pub glyphs: Vec<Glyph>,
    pub bounds: Option<crate::bounds::Bounds>,
    #[serde(skip)]
    pub path: Path,
    #[serde(skip)]
    first_baseline: Option<f64>,
    #[serde(skip)]
    measurement: Option<TextVerticalMeasurement>,
    #[serde(skip)]
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub(crate) list_markers: Vec<ListMarker>,
    #[serde(skip)]
    pub(crate) list_marker_glyphs: Vec<Glyph>,
}

/// Inline-axis wrapping budget for a node: height for vertical writing,
/// width for horizontal writing.
pub(crate) fn node_wrap_limit(node: &Node) -> Option<f64> {
    let vertical = node
        .text_style
        .as_ref()
        .is_some_and(|style| style.writing_mode == "vertical");
    Some(if vertical { node.height } else { node.width })
}

/// Node-local cap line of the first laid-out text line and baseline of the last.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextVerticalMeasurement {
    pub cap_y: Option<f64>,
    pub baseline_y: f64,
}

fn capital_height(face: &ttf_parser::Face<'_>) -> Option<i16> {
    face.capital_height()
        .or_else(|| {
            face.glyph_bounding_box(face.glyph_index('H')?)
                .map(|rect| rect.y_max)
        })
        .filter(|&height| height > 0)
}
/// Synthetic small caps for faces without `smcp`/`c2sc` (the bundled default
/// Noto Sans SC has neither). Shaping already substituted the glyph when the
/// font supports the feature; otherwise uppercase the glyph and scale its ink
/// and advance to the conventional small-cap proportion while keeping the line
/// box and authored UTF-16 offsets unchanged.
const SYNTHETIC_SMALL_CAPS_SCALE: f64 = 0.8;

fn face_supports_gsub_feature(face: &ttf_parser::Face<'_>, tag: [u8; 4]) -> bool {
    let target = ttf_parser::Tag::from_bytes(&tag);
    face.tables().gsub.is_some_and(|gsub| {
        gsub.features
            .into_iter()
            .any(|feature| feature.tag == target && !feature.lookup_indices.is_empty())
    })
}

/// Partition a piece into contiguous normal vs synthetic-small-caps segments
/// when the face lacks native `smcp`/`c2sc` GSUB lookups. Uppercasing before
/// shaping prevents lowercase `fi`/`ffi` ligatures from surviving at full size,
/// expands multi-char uppercase mappings such as `ß` -> `SS`, and lets HarfBuzz
/// supply genuine uppercase advances and pair kerning before applying the 0.8x
/// small-cap scale. Each output byte maps back to its authored source byte.
fn split_synthetic_small_caps(
    slice: &str,
    case: TextCase,
    face: &ttf_parser::Face<'_>,
    synth_lower: bool,
    synth_upper: bool,
) -> Vec<(String, Vec<usize>, bool)> {
    let mut segments: Vec<(String, Vec<usize>, bool)> = Vec::new();
    for (g_byte, grapheme) in slice.grapheme_indices(true) {
        let first = grapheme.chars().next();
        let want_synth = match case {
            TextCase::SmallCaps => synth_lower && first.is_some_and(char::is_lowercase),
            TextCase::SmallCapsForced => first.is_some_and(|c| {
                (synth_lower && c.is_lowercase()) || (synth_upper && c.is_uppercase())
            }),
            _ => false,
        };
        let (chunk, is_synth) = if want_synth {
            let upper = grapheme.to_uppercase();
            let covered = !upper.is_empty()
                && upper.chars().all(|u| {
                    u.is_control()
                        || matches!(u, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}')
                        || face.glyph_index(u).is_some()
                });
            if covered {
                (upper, true)
            } else {
                (grapheme.to_owned(), false)
            }
        } else {
            (grapheme.to_owned(), false)
        };
        let needs_new = segments.last().is_none_or(|last| last.2 != is_synth);
        if needs_new {
            segments.push((String::new(), Vec::new(), is_synth));
        }
        let seg = segments.last_mut().expect("segment exists");
        if is_synth {
            seg.0.push_str(&chunk);
            seg.1.resize(seg.0.len(), g_byte);
        } else {
            seg.0.push_str(&chunk);
            for offset in 0..chunk.len() {
                seg.1.push(g_byte + offset);
            }
        }
    }
    segments
}

fn synthetic_small_caps(
    face: &ttf_parser::Face<'_>,
    character: char,
    glyph_id: u16,
    case: TextCase,
) -> Option<(u16, f64)> {
    let cased = character.is_lowercase() || character.is_uppercase();
    let applies = match case {
        TextCase::SmallCaps => character.is_lowercase(),
        TextCase::SmallCapsForced => cased,
        _ => false,
    };
    if !applies {
        return None;
    }
    // A different glyph means the shaper found smcp/c2sc (or a contextual
    // substitution); leave the font's native small caps untouched.
    if face.glyph_index(character).is_some_and(|glyph| glyph.0 == glyph_id) {
        let upper = if character.is_lowercase() {
            let mut chars = character.to_uppercase();
            let value = chars.next()?;
            if chars.next().is_some() {
                return None;
            }
            value
        } else {
            character
        };
        let glyph = face.glyph_index(upper)?;
        return Some((glyph.0, SYNTHETIC_SMALL_CAPS_SCALE));
    }
    None
}
#[derive(Clone, Serialize)]
pub struct TextSpan {
    pub path: String,
    pub color: Option<String>,
    pub link: Option<String>,
    #[serde(skip)]
    pub outline: Path,
    #[serde(skip)]
    motion_cluster: Option<usize>,
}
/// Insertion caret geometry for one UTF-16 boundary, in the node-local
/// design space of `TextLayout::glyphs` (compose with `Node::transform`
/// for page coordinates). Horizontal carets span their line box at the
/// boundary's x. Vertical carets occupy an em-sized slot centered on the
/// flow boundary inside the column. `tilt` marks boundaries inside rotated
/// Latin runs of vertical writing, which conventionally render slanted.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caret {
    pub x: f64,
    pub y: f64,
    pub height: f64,
    pub tilt: bool,
}
/// Materialize styled outlines only in the renderer's derived document. The
/// authored text, ranges and UTF-16 identities remain in source_doc/history.
pub fn expand_rich_text(doc: &mut crate::scene::Document, fonts: &Fonts) -> Result<(), String> {
    let ids: Vec<_> = doc
        .nodes
        .values()
        .filter(|n| {
            n.kind == "text"
                && (matches!(n.motion_sample.as_deref(), Some(crate::animation::MotionNodeSample::Text(_)))
                    || n.text_runs.iter().any(|r| r.color.is_some() || r.underline || r.strikethrough))
        })
        .map(|n| n.id.clone())
        .collect();
    for id in ids {
        let original = doc.nodes[&id].clone();
        if let Some(crate::animation::MotionNodeSample::Text(sample)) = original.motion_sample.as_deref() {
            let layout = fonts.node_outline_layout(&original, node_wrap_limit(&original), OutlineOutput::MotionSpans)?;
            let placements = sample.group_placements(&original.text, &layout.lines);
            let mut groups: Vec<(Option<String>, Path, [f64; 3])> = Vec::new();
            for span in layout.spans {
                let placement = crate::animation_text::placement(&placements, span.motion_cluster.unwrap_or(0));
                if span.outline.commands.is_empty() || placement[0] == 0. {
                    continue;
                }
                if let Some(last) = groups.last_mut().filter(|last| last.0 == span.color && last.2 == placement) {
                    last.1.commands.extend(span.outline.commands);
                } else {
                    groups.push((span.color, span.outline, placement));
                }
            }
            materialize_text_spans(doc, &original, groups.into_iter().map(|(color, path, placement)|
                (color, Arc::new(path), placement)))?;
        } else {
            let cached_spans = fonts.node_rich_text_spans_shared(&original)?;
            materialize_text_spans(doc, &original, cached_spans.iter().map(|(color, outline)|
                (color.clone(), Arc::clone(outline), [1., 0., 0.])))?;
        }
    }
    Ok(())
}

fn materialize_text_spans(
    doc: &mut crate::scene::Document,
    original: &crate::scene::Node,
    spans: impl Iterator<Item = (Option<String>, Arc<Path>, [f64; 3])>,
) -> Result<(), String> {
        let id = &original.id;
        let mut children = Vec::new();
        for (i, (color, outline, [opacity, dx, dy])) in spans.enumerate() {
            if outline.commands.is_empty() {
                continue;
            }
            let mut n = original.clone();
            n.id = format!("{id}:text-span:{i}");
            n.kind = "vector".into();
            n.text_path = None;
            n.motion_sample = None;
            n.transform = crate::math::Transform([1., 0., 0., 1., dx, dy]);
            n.children.clear();
            n.effects.clear();
            n.opacity = opacity;
            n.blend = "normal".into();
            n.mask = false;
            n.clip = false;
            n.component = None;
            n.instance = None;
            n.instance_origin = None;
            n.component_key = None;
            n.bindings.clear();
            n.style_refs.clear();
            n.layout = None;
            n.sizing = None;
            n.constraints = None;
            n.text.clear();
            n.text_runs.clear();
            n.derived_path = Some(outline);
            n.network = Some(
                (crate::scene::Network {
                    vertices: vec![],
                    edges: vec![],
                    filled_faces: None,
                    curve_modes: None,
                    fill_rule: "nonzero".into(),
                })
                .into(),
            );
            if let Some(color) = color {
                n.fills = vec![crate::scene::Paint {
                    id: String::new(),
                    kind: "solid".into(),
                    color,
                    opacity: 1.,
                    visible: true,
                    angle: 0.,
                    stops: vec![],
                    image: None,
                    video: None,
                    fit: "cover".into(),
                    blend: "normal".into(),
                    adjust: None,
                    tile: None,
                    color_interpolation: None,
                    mesh: None,
                    transform: None,
                }];
            }
            // Derived spans share the session's aggregate resource allowance;
            // a legacy 40k business threshold must not reject an admitted scene.
            // Per-text glyph/outline guards above remain independently bounded.
            crate::capacity::check_document_counts(
                doc.nodes
                    .len()
                    .saturating_add(usize::from(!doc.nodes.contains_key(&n.id))),
                doc.pages.len(),
            )?;
            children.push(n.id.clone());
            doc.nodes.insert(n.id.clone(), n);
        }
        let n = doc.nodes.get_mut(id).unwrap();
        n.kind = "group".into();
        n.derived_text_paint = true;
        n.fills.clear();
        n.strokes.clear();
        n.children = children;
    Ok(())
}
fn run_covering(runs: &[TextRun], cluster: usize) -> Option<&TextRun> {
    runs.get(
        runs.partition_point(|run| run.start <= cluster)
            .saturating_sub(1),
    )
    .filter(|run| run.start <= cluster && cluster < run.end)
}
fn cluster_tracking(runs: &[TextRun], cluster: usize, style: &TextStyle) -> f64 {
    run_covering(runs, cluster)
        .and_then(|run| run.letter_spacing)
        .unwrap_or(style.letter_spacing)
}
fn sketch_font_line_box(style: &TextStyle) -> bool {
    // Sketch leaves an unspecified line box on the font's own metrics.
    // The editor default 1.35 stays in force once a line height is authored.
    style.line_height_auto && (style.line_height - 1.35).abs() <= 1e-9
}

fn sketch_quartz_advances(style: &TextStyle) -> bool {
    matches!(
        style.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) || sketch_font_line_box(style)
}

fn uses_figma_line_metrics(style: &TextStyle) -> bool {
    style.writing_mode == "horizontal"
        && matches!(
            style.line_box_baseline.as_str(),
            "figma-pixel-leading" | "figma-font-metrics"
        )
}

/// Fixed-height text with Figma ending truncation. Hug height must keep every
/// line so the box can grow; the painted path is what drops the overflow.
fn text_truncation_limit(node: &crate::scene::Node) -> Option<f64> {
    let style = node.text_style.as_ref()?;
    if style.truncation != "ending"
        || !style.wrap
        || style.writing_mode == "vertical"
        || node.text_path.is_some()
        || node
            .sizing
            .as_ref()
            .is_some_and(|sizing| sizing.height == crate::layout::SizeMode::Hug)
    {
        return None;
    }
    (node.height.is_finite() && node.height > 0.).then_some(node.height)
}

fn greedy_wrap_ranges(
    entries: &[(usize, f64)],
    paragraph: std::ops::Range<usize>,
    maximum: f64,
    [list_indent, first_indent]: [f64; 2],
    measure: impl Fn(usize) -> (bool, f64),
    can_break: impl Fn(usize) -> bool,
) -> Vec<std::ops::Range<usize>> {
    let mut ranges = Vec::new();
    let mut begin = 0;
    while begin < entries.len() {
        let mut end = begin;
        let mut advance = 0.;
        let mut legal = None;
        while end < entries.len() {
            // Compare occupied width directly: subtracting the inset from an
            // exact-fit Hug width can round down. A space that itself
            // overflows hangs on this line. Breaking there rewinds to the
            // previous legal break and drops the word that already fit.
            let (hanging, tracking) = measure(end);
            if end > begin
                && !hanging
                && advance + entries[end].1 - tracking
                    + list_indent
                    + if begin == 0 { first_indent } else { 0. }
                    > maximum
            {
                break;
            }
            advance += entries[end].1;
            end += 1;
            if can_break(end) {
                legal = Some(end);
            }
        }
        if end < entries.len() {
            end = legal.filter(|index| *index > begin).unwrap_or(end);
        }
        let from = if begin == 0 {
            paragraph.start
        } else {
            entries[begin].0
        };
        let to = entries.get(end).map_or(paragraph.end, |entry| entry.0);
        ranges.push(from..to);
        begin = end;
    }
    ranges
}

/// Smallest width that still wraps into the greedy line count. That is the
/// Figma Balance result: the same number of lines, with the longest one as
/// short as the legal breaks allow.
fn balanced_wrap_width(
    entries: &[(usize, f64)],
    maximum: f64,
    target_lines: usize,
    lines_at: impl Fn(f64) -> usize,
) -> f64 {
    if target_lines < 2 || entries.is_empty() {
        return maximum;
    }
    let widest = entries
        .iter()
        .map(|(_, advance)| *advance)
        .fold(0., f64::max);
    let mut low = widest.min(maximum);
    let mut high = maximum;
    if low >= high - 1e-4 {
        return maximum;
    }
    if lines_at(low) <= target_lines {
        return low;
    }
    for _ in 0..32 {
        if high - low <= 0.01 {
            break;
        }
        let mid = (low + high) * 0.5;
        if lines_at(mid) <= target_lines {
            high = mid;
        } else {
            low = mid;
        }
    }
    high
}

/// Underline top offset and thickness for a Figma line box, in pixels below
/// the snapped ink baseline. OpenType `post.underlinePosition` is the top of
/// the stroke. Figma's derived decoration rect uses the PostScript center
/// (that top minus half the thickness, y-up) as the filled rectangle's top.
/// Poppins Bold 2.000 at 13px in `01有料素材.fig` ("U"): position -125,
/// thickness 50, snapped baseline 14, rect y 15.95, h 0.65.
fn figma_post_underline(face: &ttf_parser::Face<'_>, size: f64) -> Option<(f64, f64)> {
    let metrics = face.underline_metrics()?;
    let units = f64::from(face.units_per_em());
    if units <= 0. || metrics.thickness <= 0 || !size.is_finite() || size <= 0. {
        return None;
    }
    let scale = size / units;
    let thickness = f64::from(metrics.thickness) * scale;
    let top = (f64::from(-metrics.position) + f64::from(metrics.thickness) * 0.5) * scale;
    (thickness.is_finite() && top.is_finite() && thickness > 0. && thickness < 4096.)
        .then_some((top, thickness))
}

fn figma_underline_for(
    fonts: &Fonts,
    glyph: &Glyph,
    cache: &mut Option<(String, u32, u64, f64, f64)>,
) -> Option<(f64, f64)> {
    let weight = glyph.weight.to_bits();
    let size = glyph.size.to_bits();
    if glyph.vars.is_empty() {
        if let Some((id, cached_weight, cached_size, top, thickness)) = cache {
            if id == &glyph.font_id && *cached_weight == weight && *cached_size == size {
                return Some((*top, *thickness));
            }
        }
    }
    let parsed = fonts
        .face_with(&glyph.font_id, glyph.weight, &glyph.vars)
        .ok()?;
    let got = figma_post_underline(parsed.borrow_face(), glyph.size)?;
    if glyph.vars.is_empty() {
        *cache = Some((glyph.font_id.clone(), weight, size, got.0, got.1));
    }
    Some(got)
}

const SKETCH_SYSTEM_TEXT_ASCENT: f64 = 15.46875 / 16.;
const SKETCH_HAN_DISPLAY_ASCENT: f64 = 17.1990966796875 / 20.;

fn sketch_fallback_ascent(character: char, size: f64) -> Option<f64> {
    // Missing faces in Sketch's explicit line boxes use the macOS UI metrics.
    // The simplified Chinese UI fallback switches to its display face at 20 pt.
    // These ascenders were measured with CoreText at 16, 20, 26 and 46 pt.
    if is_sketch_han(character) {
        Some(
            size * if size < 20. {
                SKETCH_SYSTEM_TEXT_ASCENT
            } else {
                SKETCH_HAN_DISPLAY_ASCENT
            },
        )
    } else if character.is_ascii_graphic() {
        Some(size * SKETCH_SYSTEM_TEXT_ASCENT)
    } else {
        None
    }
}

fn sketch_han_scale(size: f64) -> (f64, f64) {
    // Match the PingFang UI advance and approximate its glyph height relative
    // to Noto Sans SC. The scales come from CoreText advances and path bounds
    // for ordinary Han at 12–46 pt. Keep the same baseline and wrap decisions.
    if size < 20. {
        (0.9922178988326848, 0.955)
    } else {
        let optical = (size.clamp(20., 46.) - 20.) / 26.;
        (
            0.9577067669172932 + optical * (0.9445488721804511 - 0.9577067669172932),
            0.93,
        )
    }
}

// CoreText's regular UI face uses proportional figures. The old fallback
// gave every digit the same width, which is especially visible in clocks.
// Columns are normalized advance, ink left, ink right, and ink ascent at
// 16 pt (UI text), 20 pt and 26 pt (display optical sizes).
const SKETCH_UI_FIGURES: [[[f64; 4]; 14]; 3] = [
    [
        [0.624, 0.063, 0.565, 0.719],
        [0.444, 0.064, 0.339, 0.705],
        [0.583, 0.068, 0.529, 0.716],
        [0.607, 0.069, 0.563, 0.716],
        [0.624, 0.057, 0.586, 0.705],
        [0.598, 0.069, 0.552, 0.705],
        [0.626, 0.063, 0.565, 0.719],
        [0.550, 0.047, 0.514, 0.705],
        [0.619, 0.063, 0.570, 0.716],
        [0.626, 0.064, 0.566, 0.719],
        [0.277, 0.085, 0.212, 0.500],
        [0.277, 0.058, 0.197, 0.099],
        [0.906, 0.066, 0.859, 0.714],
        [0.277, 0.085, 0.212, 0.122],
    ],
    [
        [0.602, 0.061, 0.564, 0.720],
        [0.437, 0.060, 0.335, 0.705],
        [0.572, 0.068, 0.532, 0.720],
        [0.596, 0.063, 0.558, 0.716],
        [0.612, 0.052, 0.585, 0.705],
        [0.588, 0.070, 0.554, 0.705],
        [0.610, 0.058, 0.571, 0.720],
        [0.542, 0.045, 0.512, 0.705],
        [0.607, 0.059, 0.571, 0.716],
        [0.610, 0.061, 0.574, 0.720],
        [0.255, 0.077, 0.201, 0.496],
        [0.255, 0.049, 0.187, 0.099],
        [0.875, 0.061, 0.837, 0.713],
        [0.255, 0.077, 0.201, 0.118],
    ],
    [
        [0.617, 0.046, 0.562, 0.717],
        [0.454, 0.049, 0.324, 0.705],
        [0.578, 0.054, 0.523, 0.717],
        [0.603, 0.047, 0.542, 0.716],
        [0.616, 0.040, 0.578, 0.705],
        [0.596, 0.059, 0.551, 0.705],
        [0.627, 0.046, 0.563, 0.717],
        [0.557, 0.038, 0.504, 0.705],
        [0.611, 0.045, 0.558, 0.716],
        [0.627, 0.056, 0.573, 0.717],
        [0.231, 0.055, 0.168, 0.484],
        [0.231, 0.024, 0.157, 0.101],
        [0.827, 0.046, 0.773, 0.711],
        [0.231, 0.055, 0.168, 0.106],
    ],
];

// Regular UI face advances at 16, 20 and 26 pt, in 1/2048 em. This keeps
// proportional Latin letters and spaces in the same optical sizes as figures.
const SKETCH_UI_LATIN_ADVANCES: [[u16; 53]; 3] = [
    [
        1340, 1306, 1426, 1448, 1180, 1132, 1489, 1480, 508, 1062, 1309, 1123, 1750, 1480, 1540,
        1261, 1540, 1298, 1265, 1258, 1470, 1340, 1942, 1350, 1302, 1315, 1090, 1218, 1106, 1218,
        1130, 701, 1208, 1165, 466, 465, 1072, 478, 1742, 1155, 1170, 1210, 1208, 740, 1032, 704,
        1155, 1070, 1546, 1034, 1072, 1064, 536,
    ],
    [
        1315, 1274, 1406, 1419, 1153, 1104, 1464, 1453, 481, 1035, 1275, 1096, 1723, 1453, 1515,
        1227, 1515, 1266, 1238, 1226, 1444, 1313, 1915, 1323, 1275, 1287, 1060, 1183, 1072, 1183,
        1095, 667, 1173, 1135, 440, 439, 1038, 448, 1704, 1122, 1135, 1174, 1173, 699, 998, 668,
        1122, 1035, 1511, 1001, 1039, 1023, 493,
    ],
    [
        1325, 1265, 1428, 1416, 1156, 1106, 1471, 1457, 485, 1039, 1258, 1099, 1727, 1457, 1522,
        1211, 1522, 1254, 1240, 1217, 1451, 1317, 1917, 1325, 1279, 1288, 1054, 1162, 1054, 1162,
        1077, 650, 1152, 1130, 447, 445, 1022, 444, 1674, 1107, 1115, 1153, 1152, 662, 981, 646,
        1107, 1017, 1493, 986, 1024, 988, 451,
    ],
];

fn sketch_optical_sizes(size: f64) -> (usize, usize, f64) {
    if size < 20. {
        (0, 1, (size.clamp(16., 20.) - 16.) / 4.)
    } else {
        (1, 2, (size.min(26.) - 20.) / 6.)
    }
}

/// Advance, horizontal scale, vertical scale and horizontal ink displacement.
fn sketch_latin_metrics(
    character: char,
    size: f64,
    weight: f32,
    face: &ttf_parser::Face<'_>,
    id: ttf_parser::GlyphId,
) -> Option<(f64, f64, f64, f64)> {
    let index = match character {
        'A'..='Z' => (character as u8 - b'A') as usize,
        'a'..='z' => 26 + (character as u8 - b'a') as usize,
        ' ' => 52,
        _ => return sketch_figure_metrics(character, size, face, id),
    };
    if weight != 400. {
        return None;
    }
    let (lower, upper, blend) = sketch_optical_sizes(size);
    let a = f64::from(SKETCH_UI_LATIN_ADVANCES[lower][index]);
    let b = f64::from(SKETCH_UI_LATIN_ADVANCES[upper][index]);
    let advance = (a + blend * (b - a)) / 2048.;
    let natural = f64::from(face.glyph_hor_advance(id)?) / f64::from(face.units_per_em());
    if natural <= 0. {
        return None;
    }
    // Match the observed x-height or cap height while keeping the fallback's
    // outline and letting the shaper supply pair positioning.
    let (height, target) = if "acegmnopqrsuvwxyz".contains(character) {
        let optical_x_height = [0.5264, 0.5225, 0.5098];
        (
            face.x_height(),
            optical_x_height[lower] + blend * (optical_x_height[upper] - optical_x_height[lower]),
        )
    } else {
        (face.capital_height(), 0.7046)
    };
    let vertical = height.filter(|h| *h > 0).map_or(1., |h| {
        target * f64::from(face.units_per_em()) / f64::from(h)
    });
    Some((advance * size, advance / natural, vertical, 0.))
}

fn sketch_figure_metrics(
    character: char,
    size: f64,
    face: &ttf_parser::Face<'_>,
    id: ttf_parser::GlyphId,
) -> Option<(f64, f64, f64, f64)> {
    let index = match character {
        '0'..='9' => (character as u8 - b'0') as usize,
        ':' => 10,
        ',' => 11,
        '%' => 12,
        '.' => 13,
        _ => return None,
    };
    let (lower, upper, blend) = sketch_optical_sizes(size);
    let [advance, left, right, ascent] = std::array::from_fn(|i| {
        let a = SKETCH_UI_FIGURES[lower][index][i];
        a + blend * (SKETCH_UI_FIGURES[upper][index][i] - a)
    });
    let bounds = face.glyph_bounding_box(id)?;
    let unit = f64::from(face.units_per_em());
    let min = f64::from(bounds.x_min) / unit;
    let width = (f64::from(bounds.x_max) - f64::from(bounds.x_min)) / unit;
    let top = f64::from(bounds.y_max) / unit;
    if width <= 0. || top <= 0. {
        return None;
    }
    let scale = (right - left) / width;
    Some((
        advance * size,
        scale,
        ascent / top,
        (left - min * scale) * size,
    ))
}

fn is_sketch_han(character: char) -> bool {
    matches!(character as u32, 0x3400..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x323af)
}

fn is_noto_sans_sc(face: &ttf_parser::Face<'_>) -> bool {
    face.names().into_iter().any(|name| {
        name.name_id == ttf_parser::name_id::POST_SCRIPT_NAME
            && name
                .to_string()
                .is_some_and(|name| name.starts_with("NotoSansSC-"))
    })
}

fn is_pingfang_sc(face: &ttf_parser::Face<'_>) -> bool {
    face_name_value(face, &[ttf_parser::name_id::POST_SCRIPT_NAME])
        .is_some_and(|name| name.starts_with("PingFangSC-"))
}

/// Evaluate Apple's AAT `trak` horizontal tracking table at `track == 0.0`
/// (in font design units `1 / units_per_em`) so `.SFNS-Regular` matches
/// CoreText `NSFont.systemFont(ofSize:)` glyph advances at every point size.
fn aat_zero_track_units(face: &ttf_parser::Face<'_>, size_pt: f64) -> Option<f64> {
    if !size_pt.is_finite() || size_pt <= 0. {
        return None;
    }
    let table = face
        .raw_face()
        .table(ttf_parser::Tag::from_bytes(b"trak"))?;
    if table.len() < 12 {
        return None;
    }
    let u32_be = |at: usize| -> Option<u32> {
        Some(u32::from_be_bytes(
            table.get(at..at.checked_add(4)?)?.try_into().ok()?,
        ))
    };
    let i32_be = |at: usize| -> Option<i32> {
        Some(i32::from_be_bytes(
            table.get(at..at.checked_add(4)?)?.try_into().ok()?,
        ))
    };
    let i16_be = |at: usize| -> Option<i16> {
        Some(i16::from_be_bytes(
            table.get(at..at.checked_add(2)?)?.try_into().ok()?,
        ))
    };
    if u32_be(0)? != 0x0001_0000 || read_be_u16(table, 4)? != 0 {
        return None;
    }
    let horiz = usize::from(read_be_u16(table, 6)?);
    if horiz < 12 || horiz + 8 > table.len() {
        return None;
    }
    let n_tracks = usize::from(read_be_u16(table, horiz)?);
    let n_sizes = usize::from(read_be_u16(table, horiz + 2)?);
    if n_tracks == 0 || n_tracks > 64 || n_sizes == 0 || n_sizes > 64 {
        return None;
    }
    let size_off = u32_be(horiz + 4)? as usize;
    table.get(size_off..size_off.checked_add(n_sizes * 4)?)?;
    table.get(horiz + 8..(horiz + 8).checked_add(n_tracks * 8)?)?;
    let mut zero_val_off = None;
    for i in 0..n_tracks {
        let entry = horiz + 8 + i * 8;
        if i32_be(entry)? == 0 {
            zero_val_off = Some(usize::from(read_be_u16(table, entry + 6)?));
            break;
        }
    }
    let val_off = zero_val_off?;
    table.get(val_off..val_off.checked_add(n_sizes * 2)?)?;
    let mut prev_pt = f64::from(i32_be(size_off)?) / 65536.;
    let mut prev_val = f64::from(i16_be(val_off)?);
    if size_pt <= prev_pt || n_sizes == 1 {
        return Some(prev_val);
    }
    for j in 1..n_sizes {
        let cur_pt = f64::from(i32_be(size_off + j * 4)?) / 65536.;
        let cur_val = f64::from(i16_be(val_off + j * 2)?);
        if size_pt <= cur_pt {
            let span = cur_pt - prev_pt;
            if span <= 1e-9 {
                return Some(cur_val);
            }
            let t = ((size_pt - prev_pt) / span).clamp(0., 1.);
            return Some(prev_val + t * (cur_val - prev_val));
        }
        prev_pt = cur_pt;
        prev_val = cur_val;
    }
    Some(prev_val)
}

/// CoreText UI optical units-per-em and per-cluster tracking units when
/// `PingFangSC-Regular` (`1000` upem) stands in for `.PingFangUITextSC`
/// (`< 20pt`, `1028` upem) or `.PingFangUIDisplaySC` (`>= 20pt`, `1064` upem).
fn pingfang_ui_track_units(size_pt: f64) -> (f64, f64) {
    fn interp(knots: &[(f64, f64)], x: f64) -> f64 {
        if x <= knots[0].0 {
            return knots[0].1;
        }
        for pair in knots.windows(2) {
            let (x0, y0) = pair[0];
            let (x1, y1) = pair[1];
            if x <= x1 {
                let span = x1 - x0;
                return if span <= 1e-9 {
                    y1
                } else {
                    y0 + ((x - x0) / span) * (y1 - y0)
                };
            }
        }
        knots[knots.len() - 1].1
    }
    if size_pt < 20. {
        const TEXT_KNOTS: [(f64, f64); 4] = [(12., 21.), (14., 20.), (16., 20.), (18., 19.)];
        (1028., interp(&TEXT_KNOTS, size_pt))
    } else {
        const DISPLAY_KNOTS: [(f64, f64); 7] = [
            (20., 19.),
            (22., 13.),
            (28., 13.),
            (32., 9.),
            (36., 8.),
            (40., 6.),
            (46., 5.),
        ];
        (1064., interp(&DISPLAY_KNOTS, size_pt))
    }
}
fn cluster_line_height(runs: &[TextRun], cluster: usize, size: f64, style: &TextStyle) -> f64 {
    run_covering(runs, cluster)
        .and_then(|run| run.line_height)
        .map_or_else(
            || style.line_height_at(size),
            |multiplier| size * multiplier,
        )
}
impl Fonts {
    pub fn new() -> Self {
        Self::default()
    }
    fn clear_derived_path_caches(&mut self) {
        self.text_paths = Default::default();
        self.rich_text_spans = Default::default();
    }
    fn refresh_resources_stamp(&mut self) {
        let mut hasher = Sha256::new();
        let push_str = |h: &mut Sha256, value: &str| {
            let len = u32::try_from(value.len()).unwrap_or(u32::MAX);
            h.update(len.to_le_bytes());
            h.update(value.as_bytes());
        };
        hasher.update(self.data_digest);
        hasher.update([
            u8::from(self.local_sketch_ui),
            u8::from(self.local_source_fonts),
            u8::from(self.quantize_glyph_origins),
        ]);
        for (id, font) in &self.named {
            push_str(&mut hasher, id);
            hasher.update(font.digest);
            hasher.update(font.index.to_le_bytes());
        }
        hasher.update([0xff]);
        for (id, font) in &self.local.faces {
            push_str(&mut hasher, id);
            hasher.update(font.digest);
            hasher.update(font.index.to_le_bytes());
        }
        hasher.update([0xff]);
        for id in &self.local.sketch_system_fallbacks {
            push_str(&mut hasher, id);
        }
        hasher.update([0xfe]);
        // Fallback priority is shaping order, so the retained host list is part
        // of the resource identity on every lane (native and WASM).
        for id in &self.local.platform_fallbacks {
            push_str(&mut hasher, id);
        }
        self.resources_stamp = hasher.finalize().into();
    }
    fn font_is_pingfang_sc(&self, id: &str) -> bool {
        if id == "default" {
            self.default_is_pingfang_sc
        } else {
            self.shaping_face_data(id).is_some_and(|f| f.is_pingfang_sc)
        }
    }
    /// Enable locally owned UI glyphs for the native desktop rendering lanes.
    /// Portable, PDF embedding and ordinary authored font resources keep their
    /// existing font book. Missing system faces leave portable fallback active.
    pub fn enable_local_sketch_ui(&mut self) {
        self.local_sketch_ui = cfg!(target_os = "macos");
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
    }
    /// Allow installed or host-supplied faces to satisfy `sketchSourceFonts`.
    /// The document and its portable font table are never modified.
    pub fn enable_local_source_fonts(&mut self) {
        self.local_source_fonts = true;
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
    }
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn local_source_fonts_enabled(&self) -> bool {
        self.local_source_fonts
    }
    fn local_sketch_ui(&self, id: &str) -> Option<&'static FontData> {
        self.local_sketch_ui
            .then(|| system_sketch_ui_face(id))
            .flatten()
    }
    fn shaping_face_data(&self, id: &str) -> Option<&FontData> {
        self.named
            .get(id)
            .or_else(|| self.local.faces.get(id))
            .or_else(|| self.local_sketch_ui(id))
    }
    fn local_face_id(&self, name: &str) -> Option<&str> {
        if !self.local_source_fonts {
            return None;
        }
        self.local
            .names
            .get(&compact_font_name(name))
            .map(String::as_str)
    }
    /// Toggle rendering-side glyph-origin quantisation (see the field
    /// documentation); layout and caret geometry never move.
    pub fn set_glyph_origin_quantization(&mut self, on: bool) {
        if self.quantize_glyph_origins != on {
            self.quantize_glyph_origins = on;
            self.refresh_resources_stamp();
        }
    }
    pub fn glyph_origin_quantization(&self) -> bool {
        self.quantize_glyph_origins
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn owned_face_bytes(&self, font_id: &str) -> Option<(Arc<Vec<u8>>, u32, [u8; 32])> {
        if font_id.is_empty() || font_id == "default" {
            if self.data.is_empty() {
                return None;
            }
            return Some((Arc::clone(&self.data), 0, self.data_digest));
        }
        if let Some(data) = self.local.faces.get(font_id) {
            return Some((Arc::clone(&data.bytes), data.index, data.digest));
        }
        let data = self.named.get(font_id)?;
        Some((Arc::clone(&data.bytes), data.index, data.digest))
    }
    pub(crate) fn source_stamp(&self) -> FontSourceStamp {
        FontSourceStamp {
            default: self.data_digest,
            quantized: self.quantize_glyph_origins,
            local_sketch_ui: self.local_sketch_ui,
            local_source_fonts: self.local_source_fonts,
            sketch_system_fallbacks: self.local.sketch_system_fallbacks.clone(),
            platform_fallbacks: self.local.platform_fallbacks.clone(),
            local: self
                .local
                .faces
                .iter()
                .map(|(id, font)| (id.clone(), (font.digest, font.index)))
                .collect(),
            named: self
                .named
                .iter()
                .map(|(id, font)| (id.clone(), (font.digest, font.index)))
                .collect(),
        }
    }
    pub fn load(&mut self, data: &[u8]) -> Result<(), String> {
        check_font(data)?;
        let (is_variable, noto, pingfang) =
            ttf_parser::Face::parse(data, 0)
                .ok()
                .map_or((false, false, false), |face| {
                    (
                        face.is_variable(),
                        is_noto_sans_sc(&face),
                        is_pingfang_sc(&face),
                    )
                });
        self.data = Arc::new(data.to_vec());
        self.data_digest = futureox_design_native_accel::sha256_digest(data);
        self.default_is_variable = is_variable;
        self.default_is_noto_sans_sc = noto;
        self.default_is_pingfang_sc = pingfang;
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(())
    }
    /// Install one runtime-only host face. It is addressable by source name
    /// and is not a document resource.
    pub fn install_local_font(
        &mut self,
        family: &str,
        postscript: Option<&str>,
        data: &[u8],
        index: u32,
    ) -> Result<String, String> {
        if data.len() > MAX_HOST_FONT_BYTES {
            return Err("Host font file exceeds 20 MiB".into());
        }
        let face = ttf_parser::Face::parse(data, index)
            .map_err(|_| format!("Font face {index} missing from host font"))?;
        let mut keys = face_name_keys(&face);
        for name in std::iter::once(family).chain(postscript) {
            let key = compact_font_name(name);
            if !key.is_empty() {
                keys.insert(key);
            }
        }
        self.install_local_face(Arc::new(data.to_vec()), index, keys)
    }
    /// Document-scoped host transport used by the WASM renderer. The payload
    /// is the complete face set for the current document. A new payload
    /// replaces the previous document's faces, including an empty array.
    pub fn install_local_fonts_json(&mut self, json: &str) -> Result<usize, String> {
        let inputs: Vec<LocalFontInput> =
            serde_json::from_str(json).map_err(|_| "Invalid local font payload")?;
        if inputs.len() > MAX_HOST_FONTS + MAX_PLATFORM_FONTS {
            return Err(format!(
                "At most {} host fonts are supported",
                MAX_HOST_FONTS + MAX_PLATFORM_FONTS
            ));
        }
        // A face whose file an earlier payload entry carried shares the
        // resident bytes instead of a second base64 copy.
        enum Prepared {
            Full { bytes: Arc<Vec<u8>>, index: u32 },
            Shared { digest: [u8; 32], index: u32 },
        }
        let mut prepared = Vec::with_capacity(inputs.len());
        for input in inputs {
            if input.family.trim().is_empty()
                || input.family.chars().count() > 200
                || input
                    .postscript
                    .as_deref()
                    .is_some_and(|name| name.is_empty() || name.chars().count() > 200)
            {
                return Err("Invalid host font identity".into());
            }
            // Host-supplied identity keys apply to shared entries too; their
            // name table is only reachable through the resident face.
            let mut host_keys = BTreeSet::new();
            for name in std::iter::once(input.family.as_str()).chain(input.postscript.as_deref()) {
                let key = compact_font_name(name);
                if !key.is_empty() {
                    host_keys.insert(key);
                }
            }
            let source = if let Some(share) = input.share_digest.as_deref() {
                if !input.data.is_empty() {
                    return Err("Ambiguous host font payload".into());
                }
                let digest = parse_hex_digest(share).ok_or("Invalid shared font digest")?;
                Prepared::Shared { digest, index: input.index }
            } else {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(input.data.as_bytes())
                    .map_err(|_| "Invalid host font base64")?;
                if bytes.len() > MAX_HOST_FONT_BYTES {
                    return Err("Host font file exceeds 20 MiB".into());
                }
                let face = ttf_parser::Face::parse(&bytes, input.index)
                    .map_err(|_| format!("Font face {} missing from host font", input.index))?;
                host_keys.extend(face_name_keys(&face));
                Prepared::Full { bytes: Arc::new(bytes), index: input.index }
            };
            prepared.push((
                source,
                host_keys,
                input.sketch_system_fallback,
                input.platform_fallback,
            ));
        }
        // Document faces are replaced, but the host-owned platform fallback set
        // belongs to the renderer session: every later document payload keeps
        // it, so the host transfers those faces once instead of per document.
        let previous_source = self.local_source_fonts;
        let previous = std::mem::take(&mut self.local);
        self.local = Self::platform_fallbacks_from(&previous);
        self.clear_derived_path_caches();
        if prepared.is_empty() {
            self.refresh_resources_stamp();
            return Ok(self.local.faces.len());
        }
        self.local_source_fonts = true;
        for (source, keys, system_fallback, platform_fallback) in prepared {
            let (bytes, index) = match source {
                Prepared::Full { bytes, index } => (bytes, index),
                Prepared::Shared { digest, index } => {
                    let Some(face) = self
                        .local
                        .faces
                        .values()
                        .find(|face| face.digest == digest)
                        .map(|face| Arc::clone(&face.bytes))
                    else {
                        self.local = previous;
                        self.local_source_fonts = previous_source;
                        self.refresh_resources_stamp();
                        return Err("Shared host font bytes are unavailable".into());
                    };
                    (face, index)
                }
            };
            let installed = if system_fallback {
                self.install_sketch_system_fallback_face(bytes, index)
            } else if platform_fallback {
                self.install_platform_fallback_face(bytes, index, keys)
            } else {
                self.install_local_face(bytes, index, keys)
            };
            if let Err(error) = installed {
                self.local = previous;
                self.local_source_fonts = previous_source;
                self.refresh_resources_stamp();
                return Err(error);
            }
        }
        self.refresh_resources_stamp();
        Ok(self.local.faces.len())
    }
    fn install_sketch_system_fallback_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
    ) -> Result<String, String> {
        let (is_variable, pingfang) = {
            let parsed = ttf_parser::Face::parse(&bytes, index)
                .map_err(|_| format!("Font face {index} missing from host font"))?;
            (parsed.is_variable(), is_pingfang_sc(&parsed))
        };
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if !self.local.faces.contains_key(&id) {
            if self.document_face_count() >= MAX_HOST_FONTS {
                return Err(format!("At most {MAX_HOST_FONTS} host fonts are supported"));
            }
            let total = self
                .local
                .total_bytes
                .checked_add(bytes.len())
                .ok_or_else(|| "Host font budget overflow".to_string())?;
            if total > MAX_HOST_FONT_TOTAL_BYTES {
                return Err("Host fonts exceed their total byte budget".into());
            }
            self.local.total_bytes = total;
            self.local.faces.insert(
                id.clone(),
                FontData {
                    bytes,
                    digest,
                    index,
                    source_b64: None,
                    is_variable,
                    is_pingfang_sc: pingfang,
                },
            );
        }
        if !self
            .local
            .sketch_system_fallbacks
            .iter()
            .any(|existing| existing == &id)
        {
            self.local.sketch_system_fallbacks.push(id.clone());
        }
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    fn document_face_count(&self) -> usize {
        let platform: BTreeSet<&str> = self
            .local
            .platform_fallbacks
            .iter()
            .map(String::as_str)
            .collect();
        self.local
            .faces
            .keys()
            .filter(|id| !platform.contains(id.as_str()))
            .count()
    }
    fn install_local_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
        keys: BTreeSet<String>,
    ) -> Result<String, String> {
        if keys.is_empty() {
            return Err("Host font has no usable name".into());
        }
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if self.local.faces.contains_key(&id) {
            for key in keys {
                self.local.names.entry(key).or_insert_with(|| id.clone());
            }
            self.clear_derived_path_caches();
            self.refresh_resources_stamp();
            return Ok(id);
        }
        if self.document_face_count() >= MAX_HOST_FONTS {
            return Err(format!("At most {MAX_HOST_FONTS} host fonts are supported"));
        }
        let total = self
            .local
            .total_bytes
            .checked_add(bytes.len())
            .ok_or_else(|| "Host font budget overflow".to_string())?;
        if total > MAX_HOST_FONT_TOTAL_BYTES {
            return Err("Host fonts exceed their total byte budget".into());
        }
        for key in keys {
            self.local.names.entry(key).or_insert_with(|| id.clone());
        }
        self.local.total_bytes = total;
        self.local
            .faces
            .insert(id.clone(), FontData::new(bytes, digest, index, None));
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    fn install_platform_fallback_face(
        &mut self,
        bytes: Arc<Vec<u8>>,
        index: u32,
        keys: BTreeSet<String>,
    ) -> Result<String, String> {
        if keys.is_empty() {
            return Err("Host font has no usable name".into());
        }
        self.local_source_fonts = true;
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        let id = host_font_id(digest, index);
        if !self.local.faces.contains_key(&id) {
            // Platform fallbacks have their own face and payload budget and
            // must not consume the document-font slots.
            if self.local.platform_fallbacks.len() >= MAX_PLATFORM_FONTS {
                return Err(format!(
                    "At most {MAX_PLATFORM_FONTS} platform fallback fonts are supported"
                ));
            }
            // Sibling faces of one file (TTC Regular+Bold, shared payload
            // entries) reuse the resident allocation and are charged once.
            let resident = self
                .local
                .faces
                .values()
                .find(|face| face.digest == digest)
                .map(|face| Arc::clone(&face.bytes));
            let bytes = match resident {
                Some(bytes) => bytes,
                None => {
                    let platform_total = self
                        .local
                        .platform_bytes
                        .checked_add(bytes.len())
                        .ok_or_else(|| "Platform font budget overflow".to_string())?;
                    if platform_total > MAX_PLATFORM_PAYLOAD_BYTES {
                        return Err("Platform fallback fonts exceed their total byte budget".into());
                    }
                    self.local.platform_bytes = platform_total;
                    bytes
                }
            };
            self.local
                .faces
                .insert(id.clone(), FontData::new(bytes, digest, index, None));
        }
        for key in keys {
            self.local.names.entry(key).or_insert_with(|| id.clone());
        }
        if !self
            .local
            .platform_fallbacks
            .iter()
            .any(|existing| existing == &id)
        {
            self.local.platform_fallbacks.push(id.clone());
        }
        // Family membership is the face's own family name, so regular and
        // bold siblings group identically on the native and WASM lanes.
        self.local.register_platform_family_face(&id);
        self.clear_derived_path_caches();
        self.refresh_resources_stamp();
        Ok(id)
    }
    /// Drop document-scoped host faces and keep the host-installed platform
    /// fallback set with its priority order. `install_local_fonts_json` calls
    /// this for every new document payload, on native and WASM lanes alike.
    fn platform_fallbacks_from(previous: &LocalFonts) -> LocalFonts {
        let mut kept = LocalFonts::default();
        for id in &previous.platform_fallbacks {
            if let Some(face) = previous.faces.get(id) {
                kept.platform_bytes += face.bytes.len();
                kept.faces.insert(id.clone(), face.clone());
                kept.platform_fallbacks.push(id.clone());
            }
        }
        kept.rebuild_platform_families();
        kept
    }
    /// Copy this document's retained Sketch source names. When the set changes,
    /// native hosts drop the previous document's faces and resolve the new
    /// names. WASM keeps faces already supplied by the host; the next
    /// `load_local_fonts` payload replaces them.
    pub(crate) fn adopt_sketch_source_fonts(&mut self, document: &crate::scene::Document) -> bool {
        let names = sketch_source_names_by_node(document);
        if names == self.source_names {
            return false;
        }
        self.source_names = names;
        self.clear_derived_path_caches();
        #[cfg(not(target_arch = "wasm32"))]
        if self.local_source_fonts {
            // Keep the host's platform fallback faces and order across document reloads.
            let platform_fallbacks = std::mem::take(&mut self.local.platform_fallbacks);
            let mut local = LocalFonts::default();
            for id in &platform_fallbacks {
                if let Some(face) = self.local.faces.remove(id) {
                    local.platform_bytes += face.bytes.len();
                    local.faces.insert(id.clone(), face);
                }
            }
            local.platform_fallbacks = platform_fallbacks;
            self.local = local;
            let _ = self.resolve_sketch_source_fonts();
        }
        self.refresh_resources_stamp();
        true
    }
    fn retained_source_font_names_all(&self) -> BTreeSet<String> {
        let mut names = BTreeSet::new();
        for source in self.source_names.values() {
            if let Some(name) = &source.style {
                names.insert(name.clone());
            }
            names.extend(source.runs.values().cloned());
            names.extend(source.fallbacks.iter().cloned());
        }
        names
    }
    fn retained_source_font_names(&self) -> BTreeSet<String> {
        let mut names = self.retained_source_font_names_all();
        names.retain(|name| self.local_face_id(name).is_none());
        names
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn resolve_sketch_source_fonts(&mut self) -> usize {
        if !self.local_source_fonts {
            return 0;
        }
        let names = self.retained_source_font_names();
        if names.is_empty() {
            return 0;
        }
        let installed = self.install_indexed_names(local_sources::system(), &names);
        #[cfg(target_os = "macos")]
        if !self.retained_source_font_names().is_empty() {
            for (bytes, index) in macos_sketch_system_fallback_faces() {
                let _ = self.install_sketch_system_fallback_face(Arc::clone(bytes), *index);
            }
        }
        installed
    }
    /// Faces already resolved for the current document. The payload matches
    /// `load_local_fonts` so a WASM renderer installs the same runtime faces
    /// the native lane used. Switching documents produces a new payload.
    pub(crate) fn host_font_payload_json(&self) -> String {
        const MAX_PAYLOAD_BYTES: usize = 24 * 1024 * 1024;
        if !self.local_source_fonts {
            return "[]".into();
        }
        let names = self.retained_source_font_names_all();
        if names.is_empty() {
            return "[]".into();
        }
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let mut total = 0usize;
        for name in &names {
            if entries.len() >= MAX_HOST_FONTS || name.is_empty() || name.chars().count() > 200 {
                continue;
            }
            let Some(id) = self.local_face_id(name).map(str::to_owned) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(face) = self.local.faces.get(&id) else {
                continue;
            };
            if total + face.bytes.len() > MAX_PAYLOAD_BYTES {
                continue;
            }
            let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                continue;
            };
            let family = face_name_value(
                &parsed,
                &[
                    ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                    ttf_parser::name_id::FAMILY,
                ],
            )
            .unwrap_or_else(|| name.clone());
            let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
            let mut entry = serde_json::Map::new();
            entry.insert("family".into(), serde_json::json!(family));
            if let Some(postscript) = postscript {
                entry.insert("postscript".into(), serde_json::json!(postscript));
            }
            entry.insert(
                "data".into(),
                serde_json::json!(
                    base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())
                ),
            );
            entry.insert("index".into(), serde_json::json!(face.index));
            total += face.bytes.len();
            entries.push(serde_json::Value::Object(entry));
        }
        if !self.retained_source_font_names().is_empty() {
            for id in &self.local.sketch_system_fallbacks {
                if entries.len() >= MAX_HOST_FONTS || !seen.insert(id.clone()) {
                    continue;
                }
                let Some(face) = self.local.faces.get(id) else {
                    continue;
                };
                if total + face.bytes.len() > MAX_PAYLOAD_BYTES {
                    continue;
                }
                let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                    continue;
                };
                let family = face_name_value(
                    &parsed,
                    &[
                        ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                        ttf_parser::name_id::FAMILY,
                    ],
                )
                .unwrap_or_else(|| "System Font".into());
                let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
                let mut entry = serde_json::Map::new();
                entry.insert("family".into(), serde_json::json!(family));
                if let Some(postscript) = postscript {
                    entry.insert("postscript".into(), serde_json::json!(postscript));
                }
                entry.insert(
                    "data".into(),
                    serde_json::json!(
                        base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())
                    ),
                );
                entry.insert("index".into(), serde_json::json!(face.index));
                entry.insert("sketchSystemFallback".into(), serde_json::json!(true));
                total += face.bytes.len();
                entries.push(serde_json::Value::Object(entry));
            }
        }
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into())
    }
    /// Host-resolved platform fallback faces for the WASM renderer. The order
    /// is the host's priority list, so the WASM lane reproduces the native
    /// fallback chain instead of replacing every uncovered glyph with the
    /// embedded Noto Sans SC face. Faces that do not fit the transfer budget
    /// are counted in `dropped`; hosts report that instead of truncating
    /// silently. Sibling faces of one font file (TTC Regular+Bold) travel
    /// once: later entries reference the first by `shareDigest`. This payload
    /// is session-scoped: the renderer installs it once and
    /// `install_local_fonts_json` keeps it across document payloads.
    pub(crate) fn host_platform_font_payload_json(&self) -> PlatformFontPayload {
        self.host_platform_font_payload_json_within(MAX_PLATFORM_PAYLOAD_BYTES)
    }
    fn host_platform_font_payload_json_within(&self, limit: usize) -> PlatformFontPayload {
        let mut report = PlatformFontPayload {
            json: "[]".into(),
            faces: 0,
            dropped: 0,
            bytes: 0,
        };
        if !self.local_source_fonts || self.local.platform_fallbacks.is_empty() {
            return report;
        }
        let mut entries = Vec::new();
        let mut seen = BTreeSet::new();
        let mut carried_files: BTreeSet<[u8; 32]> = BTreeSet::new();
        let mut dropped_files: BTreeSet<[u8; 32]> = BTreeSet::new();
        let mut total = 0usize;
        for id in &self.local.platform_fallbacks {
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(face) = self.local.faces.get(id) else {
                report.dropped += 1;
                continue;
            };
            // A sibling of a carried file adds no bytes; a sibling of a
            // dropped file must drop too or its reference would dangle.
            let shared = carried_files.contains(&face.digest);
            if entries.len() >= MAX_PLATFORM_FONTS {
                report.dropped += 1;
                continue;
            }
            if !shared
                && (face.bytes.len() > MAX_HOST_FONT_BYTES || total + face.bytes.len() > limit)
            {
                report.dropped += 1;
                dropped_files.insert(face.digest);
                continue;
            }
            if dropped_files.contains(&face.digest) {
                report.dropped += 1;
                continue;
            }
            let Ok(parsed) = ttf_parser::Face::parse(&face.bytes, face.index) else {
                report.dropped += 1;
                dropped_files.insert(face.digest);
                continue;
            };
            let family = face_name_value(
                &parsed,
                &[
                    ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
                    ttf_parser::name_id::FAMILY,
                ],
            )
            .unwrap_or_else(|| "System Font".into());
            let postscript = face_name_value(&parsed, &[ttf_parser::name_id::POST_SCRIPT_NAME]);
            let mut entry = serde_json::Map::new();
            entry.insert("family".into(), serde_json::json!(family));
            if let Some(postscript) = postscript {
                entry.insert("postscript".into(), serde_json::json!(postscript));
            }
            if shared {
                let digest = face.digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
                entry.insert("shareDigest".into(), serde_json::json!(digest));
            } else {
                entry.insert(
                    "data".into(),
                    serde_json::json!(base64::engine::general_purpose::STANDARD.encode(face.bytes.as_slice())),
                );
                carried_files.insert(face.digest);
                total += face.bytes.len();
            }
            entry.insert("index".into(), serde_json::json!(face.index));
            entry.insert("platformFallback".into(), serde_json::json!(true));
            entries.push(serde_json::Value::Object(entry));
        }
        report.json = serde_json::to_string(&entries).unwrap_or_else(|_| "[]".into());
        report.faces = entries.len();
        report.bytes = total;
        if report.faces == 0 {
            report.json = "[]".into();
        }
        report
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn resolve_sketch_source_fonts_from_dirs(
        &mut self,
        dirs: &[std::path::PathBuf],
    ) -> usize {
        if !self.local_source_fonts {
            return 0;
        }
        if !self.local.sketch_system_fallbacks.is_empty() {
            let referenced: BTreeSet<String> = self.local.names.values().cloned().collect();
            for id in std::mem::take(&mut self.local.sketch_system_fallbacks) {
                if !referenced.contains(&id)
                    && let Some(removed) = self.local.faces.remove(&id)
                {
                    self.local.total_bytes =
                        self.local.total_bytes.saturating_sub(removed.bytes.len());
                }
            }
            self.clear_derived_path_caches();
            self.refresh_resources_stamp();
        }
        let names = self.retained_source_font_names();
        if names.is_empty() {
            return 0;
        }
        self.install_source_fonts_from_dirs(dirs, &names)
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn install_source_fonts_from_dirs(
        &mut self,
        dirs: &[std::path::PathBuf],
        names: &BTreeSet<String>,
    ) -> usize {
        self.install_indexed_names(&local_sources::index(dirs), names)
    }
    /// Install host-owned platform fallback faces from trusted directories.
    /// The host supplies both the directories and the ordered family list;
    /// nothing here is derived from document content.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn install_platform_fallbacks_json(&mut self, spec: &str) -> usize {
        let Ok(spec): Result<PlatformFallbackSpec, _> = serde_json::from_str(spec) else {
            return 0;
        };
        if spec.families.is_empty() || spec.families.len() > MAX_PLATFORM_FAMILIES {
            return 0;
        }
        let mut dirs: Vec<PathBuf> = spec.dirs.into_iter().filter(|dir| dir.is_absolute()).take(8).collect();
        if dirs.is_empty() {
            return 0;
        }
        // Installers may register families outside the standard directories
        // (`WINDIR\Fonts`, per-user Fonts). Those bounded, deduplicated
        // registry directories join the trusted roots here, so a registered
        // fallback family is reachable; the host spec stays the primary
        // source and the total stays capped at eight directories.
        for root in local_sources::system_roots() {
            if dirs.len() >= 8 {
                break;
            }
            if dirs.iter().all(|existing| existing != &root) {
                dirs.push(root);
            }
        }
        let mut families: Vec<String> = Vec::new();
        for family in spec.families {
            let family = family.trim().to_string();
            if !family.is_empty()
                && family.chars().count() <= 200
                && !families.iter().any(|existing| existing == &family)
            {
                families.push(family);
            }
        }
        if families.is_empty() {
            return 0;
        }
        self.local_source_fonts = true;
        let index = local_sources::index(&dirs);
        let installed = self.install_indexed_names_ordered(&index, &families, true);
        if std::env::var_os("FUTUREOX_FONT_FALLBACK_DIAGNOSTICS").is_some() {
            let dropped = families
                .iter()
                .filter(|family| self.local_face_id(family).is_none())
                .count();
            eprintln!(
                "font-fallbacks requested={} installed={} dropped={}",
                families.len(),
                installed,
                dropped
            );
        }
        if installed > 0 {
            // The host list is the fallback priority; restore it after the
            // name-index install (which works in sorted name order).
            let mut ordered = Vec::with_capacity(self.local.platform_fallbacks.len());
            for family in &families {
                if let Some(id) = self.local_face_id(family).map(str::to_owned)
                    && !ordered.iter().any(|existing| existing == &id)
                {
                    ordered.push(id);
                }
            }
            for id in std::mem::take(&mut self.local.platform_fallbacks) {
                if !ordered.iter().any(|existing| existing == &id) {
                    ordered.push(id);
                }
            }
            self.local.platform_fallbacks = ordered;
            // The install loop visits names in sorted order; regroup so the
            // shaping chain follows the host family priority again.
            self.local.rebuild_platform_families();
            self.refresh_resources_stamp();
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn install_indexed_names(
        &mut self,
        index: &local_sources::Index,
        names: &BTreeSet<String>,
    ) -> usize {
        self.install_indexed_names_mode(index, names, false)
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn install_indexed_names_ordered(
        &mut self,
        index: &local_sources::Index,
        families: &[String],
        platform_fallback: bool,
    ) -> usize {
        // Budget is spent in read order, so the host's declared family order
        // must drive candidate order; the name index itself is name-sorted.
        let priority = |name: &str| {
            families
                .iter()
                .position(|family| family == name)
                .unwrap_or(usize::MAX)
        };
        let wanted: BTreeSet<String> = families.iter().cloned().collect();
        let mut first = index.candidates(&wanted);
        first.sort_by_key(|(name, _)| priority(name));
        let mut installed = self.install_source_candidates_mode(first, platform_fallback);
        let missing: BTreeSet<String> = wanted
            .iter()
            .filter(|name| self.local_face_id(name).is_none())
            .cloned()
            .collect();
        if !missing.is_empty() {
            let mut second = index.name_table_candidates(&missing);
            second.sort_by_key(|(name, _)| priority(name));
            installed += self.install_source_candidates_mode(second, platform_fallback);
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn install_indexed_names_mode(
        &mut self,
        index: &local_sources::Index,
        names: &BTreeSet<String>,
        platform_fallback: bool,
    ) -> usize {
        let mut installed = self.install_source_candidates_mode(index.candidates(names), platform_fallback);
        // A family still missing its regular face — or, in platform mode, a
        // real bold sibling the versioned file stems cannot name — may sit
        // behind a file name the stem index cannot match; the cached `name`
        // tables decide. Stem hits never read them for document faces.
        let missing: BTreeSet<String> = names
            .iter()
            .filter(|name| {
                if self.local_face_id(name).is_none() {
                    return true;
                }
                platform_fallback && !self.local.platform_family_has_bold(name)
            })
            .cloned()
            .collect();
        if !missing.is_empty() {
            installed += self.install_source_candidates_mode(
                index.name_table_candidates(&missing),
                platform_fallback,
            );
        }
        installed
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn install_source_candidates_mode(
        &mut self,
        candidates: Vec<(String, std::path::PathBuf)>,
        platform_fallback: bool,
    ) -> usize {
        // Platform mode may read two faces per family (regular + bold sibling)
        // across the whole script family list. Reads are transient (only the
        // installed faces stay resident under MAX_PLATFORM_PAYLOAD_BYTES), so
        // the read budget allows the stem pass and the name-table pass of the
        // same session to touch the same large collections again.
        let read_budget = if platform_fallback {
            2 * MAX_PLATFORM_PAYLOAD_BYTES
        } else {
            64 * 1024 * 1024
        };
        let mut read_bytes = 0usize;
        let mut files: HashMap<std::path::PathBuf, Arc<Vec<u8>>> = HashMap::new();
        // Platform names carry up to two slots: [regular-ish, bold-ish].
        let mut best: BTreeMap<String, [Option<SourceFaceChoice>; 2]> = BTreeMap::new();
        for (name, path) in candidates {
            let want_regular = self.local_face_id(&name).is_none();
            let want_bold = platform_fallback && !self.local.platform_family_has_bold(&name);
            if !want_regular && !want_bold {
                continue;
            }
            // Per-kind counting keeps the document allowance intact: platform
            // fallback faces never consume the document-font slots, and vice
            // versa.
            let (installed, limit) = if platform_fallback {
                (self.local.platform_fallbacks.len(), MAX_PLATFORM_FONTS)
            } else {
                (self.document_face_count(), MAX_HOST_FONTS)
            };
            if installed + best.len() >= limit && !best.contains_key(&name) {
                continue;
            }
            let data = if let Some(data) = files.get(&path) {
                Arc::clone(data)
            } else {
                if read_bytes >= read_budget {
                    continue;
                }
                let Ok(metadata) = std::fs::metadata(&path) else {
                    continue;
                };
                if !metadata.is_file() || metadata.len() > MAX_HOST_FONT_BYTES as u64 {
                    continue;
                }
                let Ok(bytes) = std::fs::read(&path) else { continue };
                if bytes.len() > MAX_HOST_FONT_BYTES || read_bytes + bytes.len() > read_budget {
                    continue;
                }
                read_bytes += bytes.len();
                let data = Arc::new(bytes);
                files.insert(path.clone(), Arc::clone(&data));
                data
            };
            let wanted = compact_font_name(&name);
            let faces = ttf_parser::fonts_in_collection(&data).unwrap_or(1).min(256);
            for index in 0..faces {
                let Ok(face) = ttf_parser::Face::parse(&data, index) else { continue };
                let Some(rank) = source_face_rank(&face, &wanted) else { continue };
                let weight = face.weight().to_number();
                let italic = face.is_italic() || face.is_oblique();
                let candidate = |keys: BTreeSet<String>| SourceFaceChoice {
                    rank,
                    italic,
                    weight,
                    path: path.clone(),
                    index,
                    keys,
                };
                let slots = best.entry(name.clone()).or_default();
                if want_regular && !(platform_fallback && rank == 3 && bold_or_italic_style(&face)) {
                    let replace = match &slots[0] {
                        None => true,
                        Some(current) => source_choice_preferred(
                            platform_fallback,
                            400,
                            &candidate(BTreeSet::new()),
                            current,
                        ),
                    };
                    if replace {
                        slots[0] = Some(candidate(face_name_keys(&face)));
                    }
                }
                if want_bold && weight >= 600 {
                    let replace = match &slots[1] {
                        None => true,
                        Some(current) => source_choice_preferred(
                            platform_fallback,
                            700,
                            &candidate(BTreeSet::new()),
                            current,
                        ),
                    };
                    if replace {
                        slots[1] = Some(candidate(face_name_keys(&face)));
                    }
                }
            }
            // Reading a file that no chosen face will use must not spend the
            // transfer budget; otherwise bold/oversized siblings starve later
            // families even though they were never installed.
            if !best.values().flatten().flatten().any(|choice| choice.path == path)
                && let Some(data) = files.remove(&path)
            {
                read_bytes = read_bytes.saturating_sub(data.len());
            }
        }
        let mut installed = 0usize;
        // Install every family's regular face first and bold siblings second,
        // so a bounded budget always spends coverage before weight fidelity.
        for slot in 0..2usize {
            for (name, slots) in &best {
                let Some(choice) = slots[slot].as_ref() else { continue };
                if slot == 1 {
                    let regular = slots[0].as_ref();
                    if regular.is_some_and(|regular| {
                        regular.path == choice.path && regular.index == choice.index
                    }) {
                        continue;
                    }
                    let base = regular
                        .map(|regular| regular.weight)
                        .or_else(|| self.local.platform_family_primary_weight(name))
                        .unwrap_or(0);
                    // Bold means meaningfully bolder than the resolved face;
                    // an equal-weight sibling is not worth its transfer cost.
                    if choice.weight < 600 || choice.weight < base.saturating_add(100) {
                        continue;
                    }
                }
                let Some(data) = files.get(&choice.path).cloned() else { continue };
                let installed_face = if platform_fallback {
                    self.install_platform_fallback_face(data, choice.index, choice.keys.clone())
                } else {
                    self.install_local_face(data, choice.index, choice.keys.clone())
                };
                if installed_face.is_ok() {
                    installed += 1;
                }
            }
        }
        installed
    }
    pub fn with_resources(
        &self,
        resources: &BTreeMap<String, FontResource>,
    ) -> Result<Self, String> {
        if resources.len() > 32 {
            return Err("Document exceeds 32 fonts".into());
        }
        if resources.is_empty() && self.named.is_empty() {
            return Ok(self.clone());
        }
        let mut next = Self {
            data: self.data.clone(),
            data_digest: self.data_digest,
            default_is_variable: self.default_is_variable,
            default_is_noto_sans_sc: self.default_is_noto_sans_sc,
            default_is_pingfang_sc: self.default_is_pingfang_sc,
            outlines: self.outlines.clone(),
            text_paths: Default::default(),
            rich_text_spans: Default::default(),
            faces: self.faces.clone(),
            shaped_runs: self.shaped_runs.clone(),
            shape_plans: self.shape_plans.clone(),
            measures: self.measures.clone(),
            named: BTreeMap::new(),
            local: self.local.clone(),
            local_source_fonts: self.local_source_fonts,
            source_names: self.source_names.clone(),
            local_sketch_ui: self.local_sketch_ui,
            quantize_glyph_origins: self.quantize_glyph_origins,
            resources_stamp: self.resources_stamp,
        };
        let mut total = 0;
        let mut unchanged = resources.len() == self.named.len();
        for (id, resource) in resources {
            if id == "default"
                || id.starts_with('\0')
                || !valid_font_id(id)
                || resource.family.trim().is_empty()
                || resource.family.encode_utf16().count() > 200
            {
                return Err("Invalid font resource identity".into());
            }
            let cached_fast = self.named.get(id).filter(|f| {
                f.index == resource.index
                    && f.source_b64.as_ref().is_some_and(|b64| {
                        Arc::ptr_eq(b64, &resource.data)
                            || (b64.len() == resource.data.len()
                                && b64.as_bytes() == resource.data.as_bytes())
                    })
            });
            let font = if let Some(cached) = cached_fast {
                cached.clone()
            } else {
                let digest = futureox_design_native_accel::sha256_digest(resource.data.as_bytes());
                if let Some(cached) = self
                    .named
                    .get(id)
                    .filter(|f| f.digest == digest && f.index == resource.index)
                {
                    let mut reused = cached.clone();
                    reused.source_b64 = Some(Arc::clone(&resource.data));
                    reused
                } else {
                    unchanged = false;
                    if resource.data.len() > 28 * 1024 * 1024 {
                        return Err("Font resource exceeds 20 MB decoded budget".into());
                    }
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(resource.data.as_bytes())
                        .map_err(|_| "Invalid font base64")?;
                    if bytes.len() > 20 * 1024 * 1024 {
                        return Err("Font resource exceeds 20 MB".into());
                    }
                    // Validate the exact face the index selects: a collection with
                    // a stale index must fail at install, not on first glyph.
                    let parsed = ttf_parser::Face::parse(&bytes, resource.index).map_err(|_| {
                        format!("Font face {} missing from resource {id}", resource.index)
                    })?;
                    let is_variable = parsed.is_variable();
                    let pingfang = is_pingfang_sc(&parsed);
                    FontData {
                        bytes: Arc::new(bytes),
                        digest,
                        index: resource.index,
                        source_b64: Some(Arc::clone(&resource.data)),
                        is_variable,
                        is_pingfang_sc: pingfang,
                    }
                }
            };
            total += font.bytes.len();
            if total > 24 * 1024 * 1024 {
                return Err("Document font resources exceed 24 MB".into());
            }
            next.named.insert(id.clone(), font);
        }
        if unchanged {
            next.text_paths = self.text_paths.clone();
            next.rich_text_spans = self.rich_text_spans.clone();
        } else {
            next.refresh_resources_stamp();
        }
        Ok(next)
    }
    /// Raw font file bytes of one resource, shared with the vector PDF
    /// exporter's whole-file embedding.
    pub(crate) fn bytes(&self, id: &str) -> Result<&[u8], String> {
        if id == "default" {
            Ok(&self.data)
        } else if let Some(font) = self.local.faces.get(id) {
            Ok(font.bytes.as_slice())
        } else {
            self.named
                .get(id)
                .map(|f| f.bytes.as_slice())
                .ok_or_else(|| format!("Missing font resource: {id}"))
        }
    }
    /// PDF text operators embed whole font files. Host faces stay out of that
    /// embedding. Raster and SVG outlines keep the resolved faces on `self`.
    pub(crate) fn portable_text(&self) -> Self {
        if !self.local_source_fonts {
            return self.clone();
        }
        let mut portable = self.clone();
        portable.local_source_fonts = false;
        portable.refresh_resources_stamp();
        portable
    }
    fn face(&self, id: &str, weight: f32) -> Result<Arc<ParsedFontFace>, String> {
        self.face_with(id, weight, &[])
    }
    fn face_index(&self, id: &str) -> u32 {
        if id == "default" {
            0
        } else {
            self.shaping_face_data(id).map_or(0, |f| f.index)
        }
    }
    fn face_with(
        &self,
        id: &str,
        weight: f32,
        extra: &[rustybuzz::Variation],
    ) -> Result<Arc<ParsedFontFace>, String> {
        let (bytes, digest, index, is_variable) = if id == "default" {
            (&self.data, self.data_digest, 0, self.default_is_variable)
        } else {
            let font = self
                .shaping_face_data(id)
                .ok_or_else(|| format!("Missing font resource: {id}"))?;
            (&font.bytes, font.digest, font.index, font.is_variable)
        };
        // Non-variable static faces ignore `set_variations`; canonicalize the
        // key so all requested weights share one ParsedFontFace, ShapePlan, and
        // ShapedRun without redundant parsing or cache eviction.
        let key = FontFaceKey {
            font: digest,
            index,
            weight: if is_variable { weight.to_bits() } else { 0 },
            axes: if is_variable {
                extra
                    .iter()
                    .map(|v| (v.tag.to_bytes(), v.value.to_bits()))
                    .collect()
            } else {
                Vec::new()
            },
        };
        if let Some(face) = self
            .faces
            .read()
            .map_err(|_| "Font face cache poisoned")?
            .inner
            .get(&key)
        {
            return Ok(face);
        }
        let face = ParsedFontFaceTryBuilder {
            key: key.clone(),
            bytes: bytes.clone(),
            face_builder: |bytes| {
                let mut face = rustybuzz::Face::from_slice(bytes, index)
                    .ok_or_else(|| format!("Font must be loaded: {id}"))?;
                if is_variable {
                    let mut variations = Vec::with_capacity(1 + extra.len());
                    variations.push(rustybuzz::Variation {
                        tag: ttf_parser::Tag::from_bytes(b"wght"),
                        value: weight,
                    });
                    variations.extend_from_slice(extra);
                    face.set_variations(&variations);
                }
                Ok::<_, String>(face)
            },
        }
        .try_build()?;
        let charge = face.residency_charge();
        let mut cache = self.faces.write().map_err(|_| "Font face cache poisoned")?;
        cache.builds += 1;
        Ok(cache.inner.insert(key, face, charge))
    }
    fn shape_run(
        &self,
        face: &ParsedFontFace,
        text: &str,
        features: &[rustybuzz::Feature],
        mut buffer: rustybuzz::UnicodeBuffer,
    ) -> Result<Arc<ShapedRun>, String> {
        // Cache font-unit shaping only. Node ids, UTF-16 bases, size, spacing,
        // wrap/paragraph placement and outlines are applied afresh by layout.
        // Keep the actual resolved script/language/direction and feature ranges
        // in the key, rather than assuming all same-text runs shape alike.
        // rustybuzz::shape guesses once more before it builds a plan. Do that
        // first so the cached run and the reused plan see the same properties.
        buffer.guess_segment_properties();
        let key = ShapedRunKey {
            face: face.borrow_key().clone(),
            text: text.to_owned(),
            features: features
                .iter()
                .map(|f| (f.tag.to_bytes(), f.value, f.start, f.end))
                .collect(),
            direction: buffer.direction() as u8,
            script: buffer.script(),
            language: buffer.language(),
            flags: buffer.flags().bits(),
            cluster_level: buffer.cluster_level() as u8,
        };
        if let Some(shaped) = self
            .shaped_runs
            .read()
            .map_err(|_| "Shaping cache poisoned")?
            .inner
            .get(&key)
        {
            return Ok(shaped);
        }
        let plan = self.shape_plan(face, &buffer, features)?;
        let shaped = rustybuzz::shape_with_plan(face.borrow_face(), &plan, buffer);
        let value = ShapedRun {
            infos: shaped.glyph_infos().to_vec(),
            positions: shaped.glyph_positions().to_vec(),
        };
        let charge = 512
            + 2 * (key.text.capacity()
                + key.features.capacity() * 16
                + key.face.axes.capacity() * 12
                + key.language.as_ref().map_or(0, |l| l.as_str().len()))
            + value.infos.capacity() * std::mem::size_of::<rustybuzz::GlyphInfo>()
            + value.positions.capacity() * std::mem::size_of::<rustybuzz::GlyphPosition>();
        let mut cache = self
            .shaped_runs
            .write()
            .map_err(|_| "Shaping cache poisoned")?;
        cache.builds += 1;
        Ok(cache.inner.insert(key, value, charge))
    }
    fn shape_plan(
        &self,
        face: &ParsedFontFace,
        buffer: &rustybuzz::UnicodeBuffer,
        features: &[rustybuzz::Feature],
    ) -> Result<Arc<rustybuzz::ShapePlan>, String> {
        let script = buffer.script();
        // guess_segment_properties never stores Some(UNKNOWN); it leaves the
        // script unset. ShapePlan::new treats that as the default shaper.
        let script = (script != rustybuzz::script::UNKNOWN).then_some(script);
        let key = ShapePlanKey {
            face: face.borrow_key().clone(),
            features: features
                .iter()
                .map(|feature| {
                    (
                        feature.tag.to_bytes(),
                        feature.value,
                        feature.start,
                        feature.end,
                    )
                })
                .collect(),
            direction: buffer.direction(),
            script,
            language: buffer.language(),
        };
        if let Some(plan) = self
            .shape_plans
            .read()
            .map_err(|_| "Shaping plan cache poisoned")?
            .inner
            .get(&key)
        {
            return Ok(plan);
        }
        let plan = rustybuzz::ShapePlan::new(
            face.borrow_face(),
            buffer.direction(),
            script,
            buffer.language().as_ref(),
            features,
        );
        // A plan is lookup indices for one face/script/feature set. Charge a
        // fixed residency so a large CJK face cannot pin an unbounded number
        // of plans. This is not glyph-outline storage.
        let charge = 64 * 1024 + key.features.capacity() * 32 + key.face.axes.capacity() * 16;
        let mut cache = self
            .shape_plans
            .write()
            .map_err(|_| "Shaping plan cache poisoned")?;
        cache.builds += 1;
        Ok(cache.inner.insert(key, plan, charge))
    }
    /// Bounded derived-cache diagnostics; neither cache changes authored font
    /// identity, typography, layout precision or the fallback chain.
    pub fn shaping_cache_stats(&self) -> serde_json::Value {
        let stats = |cache: &FontFaceCache| {
            let mut v = cache.inner.stats();
            v["builds"] = cache.builds.into();
            v
        };
        let faces = self
            .faces
            .read()
            .map(|c| stats(&c))
            .unwrap_or_else(|_| serde_json::json!({"error":"Font face cache poisoned"}));
        let shapes = self
            .shaped_runs
            .read()
            .map(|c| {
                let mut v = c.inner.stats();
                v["builds"] = c.builds.into();
                v
            })
            .unwrap_or_else(|_| serde_json::json!({"error":"Shaping cache poisoned"}));
        let plans = self
            .shape_plans
            .read()
            .map(|c| {
                let mut v = c.inner.stats();
                v["builds"] = c.builds.into();
                v
            })
            .unwrap_or_else(|_| serde_json::json!({"error":"Shaping plan cache poisoned"}));
        let measures = self
            .measures
            .read()
            .map(|c| {
                let mut v = c.inner.stats();
                v["builds"] = c.builds.into();
                v
            })
            .unwrap_or_else(|_| serde_json::json!({"error":"Text measure cache poisoned"}));
        serde_json::json!({"faces":faces,"runs":shapes,"plans":plans,"measures":measures})
    }
    fn append_measure_stamp(&self, key: &mut Vec<u8>) {
        key.extend(self.resources_stamp);
    }
    fn measure_key(
        &self,
        text: &str,
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        width: Option<f64>,
        text_path: Option<&crate::text_path::TextPath>,
        font_line_box: bool,
        max_height: Option<f64>,
    ) -> Option<Vec<u8>> {
        // Same bounded JSON identity the text-path cache uses, plus the font
        // bytes that shaping actually read. Paint, node id and outlines are
        // absent: this entry is a measurement, not a raster.
        let mut key = serde_json::to_vec(&(
            text,
            size.to_bits(),
            width.map(f64::to_bits),
            style,
            runs,
            text_path,
            font_line_box,
            max_height.map(f64::to_bits),
        ))
        .ok()?;
        if key.len() > 65_536 {
            return None;
        }
        self.append_measure_stamp(&mut key);
        Some(key)
    }
    fn cached_measure(&self, key: &[u8]) -> Result<Option<TextLayout>, String> {
        let hit = self
            .measures
            .read()
            .map_err(|_| "Text measure cache poisoned")?
            .inner
            .get(key);
        Ok(hit.map(|hit| (*hit).clone()))
    }
    fn remember_measure(&self, key: Vec<u8>, layout: TextLayout) -> Result<TextLayout, String> {
        let charge = 256
            + key.len()
            + layout.glyphs.len() * 160
            + layout.lines.len() * 48
            + layout.spans.len() * 64
            + layout.path.commands.len() * 32;
        let mut cache = self
            .measures
            .write()
            .map_err(|_| "Text measure cache poisoned")?;
        cache.builds += 1;
        Ok((*cache.inner.insert(key.into(), layout, charge)).clone())
    }
    fn variations(axes: &[TextVariation]) -> Result<Vec<rustybuzz::Variation>, String> {
        axes.iter()
            .map(|v| {
                let bytes: &[u8; 4] = v.tag.as_bytes().try_into().expect("validated 4-byte tag");
                Ok(rustybuzz::Variation {
                    tag: ttf_parser::Tag::from_bytes(bytes),
                    value: v.value as f32,
                })
            })
            .collect()
    }
    /// Per-pixel smear for fake bold on static faces (see the outline loop).
    /// Zero when the face already exposes a `wght` axis or the weight does
    /// not ask for bold at all.
    fn synthetic_bold_delta(
        &self,
        has_weight_axis: bool,
        face_weight: f32,
        weight: f32,
        size: f64,
    ) -> f64 {
        if weight <= 550. || !(weight.is_finite() && size.is_finite() && size > 0.) {
            return 0.;
        }
        if has_weight_axis {
            return 0.;
        }
        // A static face that already is this weight class is the source
        // outline. Smearing it would no longer be those glyphs. A lighter
        // static face keeps the existing fake-bold amount.
        if face_weight >= 1. && face_weight + 50. >= weight {
            return 0.;
        }
        size * f64::from((weight - 500.).clamp(0., 500.)) / 500. * 0.04
    }
    pub fn glyph_cache_stats(&self) -> serde_json::Value {
        match self.outlines.read() {
            Ok(cache) => cache.stats(),
            Err(_) => serde_json::json!({"error":"Glyph cache poisoned"}),
        }
    }
    #[cfg(test)]
    fn glyph_outline(
        &self,
        glyph: &Glyph,
    ) -> Result<Arc<crate::font_glyph_cache::Outline>, String> {
        self.outline_for_id(&glyph.font_id, glyph.id, glyph.weight, &glyph.vars)
    }
    fn outline_key_for_id(
        &self,
        font_id: &str,
        glyph: u16,
        weight: f32,
        axes: &[rustybuzz::Variation],
    ) -> Result<crate::font_glyph_cache::Key, String> {
        let (digest, face, is_variable) = if font_id == "default" {
            (self.data_digest, 0, self.default_is_variable)
        } else {
            let data = self
                .shaping_face_data(font_id)
                .ok_or_else(|| format!("Missing font resource: {font_id}"))?;
            (data.digest, data.index, data.is_variable)
        };
        Ok(crate::font_glyph_cache::Key {
            font: digest,
            face,
            glyph,
            weight: if is_variable { weight.to_bits() } else { 0 },
            axes: if is_variable {
                axes.iter()
                    .map(|v| (v.tag.to_bytes(), v.value.to_bits()))
                    .collect()
            } else {
                Vec::new()
            },
        })
    }
    fn build_and_cache_outline(
        &self,
        key: crate::font_glyph_cache::Key,
        font_id: &str,
        glyph: u16,
        weight: f32,
        axes: &[rustybuzz::Variation],
    ) -> Result<Arc<crate::font_glyph_cache::Outline>, String> {
        use crate::font_glyph_cache::Outline;
        let face = self.face_with(font_id, weight, axes)?;
        let face = face.borrow_face();
        let has_var_slant = face.is_variable()
            && axes.iter().any(|v| {
                let tag = v.tag.to_bytes();
                ((&tag == b"slnt" && v.value.abs() > 1e-4)
                    || (&tag == b"ital" && v.value > 1e-4))
                    && face
                        .variation_axes()
                        .into_iter()
                        .any(|axis| axis.tag == v.tag)
            });
        let mut outline = Outline {
            units_per_em: face.units_per_em(),
            weight_axis: face.tables().fvar.is_some_and(|table| {
                table
                    .axes
                    .into_iter()
                    .any(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"))
            }),
            us_weight: face.weight().to_number(),
            italic_face: face.is_italic() || face.is_oblique() || has_var_slant,
            ..Outline::default()
        };
        #[cfg(target_os = "macos")]
        if matches!(font_id, SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID) {
            let (commands, advance) = macos_outlines::outline(
                font_id == SKETCH_UI_DISPLAY_ID,
                glyph,
                face.units_per_em(),
            )
            .ok_or_else(|| "Local CoreText outline unavailable".to_string())?;
            outline.commands = commands;
            outline.local_advance = Some(advance);
        } else {
            face.outline_glyph(ttf_parser::GlyphId(glyph), &mut outline);
        }
        #[cfg(not(target_os = "macos"))]
        face.outline_glyph(ttf_parser::GlyphId(glyph), &mut outline);
        Ok(self
            .outlines
            .write()
            .map_err(|_| "Glyph cache poisoned")?
            .insert(key, outline))
    }
    fn outline_for_id(
        &self,
        font_id: &str,
        glyph: u16,
        weight: f32,
        axes: &[rustybuzz::Variation],
    ) -> Result<Arc<crate::font_glyph_cache::Outline>, String> {
        let key = self.outline_key_for_id(font_id, glyph, weight, axes)?;
        if let Some(outline) = self
            .outlines
            .read()
            .map_err(|_| "Glyph cache poisoned")?
            .get(&key)
        {
            return Ok(outline);
        }
        self.build_and_cache_outline(key, font_id, glyph, weight, axes)
    }
    /// Horizontal advance of `glyph` in font units, evaluated on the exact
    /// variation instance shaping used (weight plus style axes), so exported
    /// width tables agree with shaped advances on variable fonts. `None` when
    /// the face exposes no horizontal metric table.
    pub(crate) fn glyph_advance_units(&self, glyph: &Glyph) -> Option<u16> {
        let face = self
            .face_with(&glyph.font_id, glyph.weight, &glyph.vars)
            .ok()?;
        face.borrow_face()
            .glyph_hor_advance(ttf_parser::GlyphId(glyph.id))
    }
    /// Returns true when PDF 1.7 Type0/CIDFont text operators cannot reproduce
    /// this glyph exactly (TTC collections, CFF2 outlines, non-default variable
    /// font instances, or synthetic bold), requiring exact vector outline fallback.
    pub(crate) fn glyph_needs_outline_for_pdf(&self, glyph: &Glyph) -> bool {
        let Ok(bytes) = self.bytes(&glyph.font_id) else {
            return true;
        };
        if bytes.starts_with(b"ttcf") {
            return true;
        }
        let face_index = self.face_index(&glyph.font_id);
        if face_index != 0 {
            return true;
        }
        let Ok(face) = ttf_parser::Face::parse(bytes, 0) else {
            return true;
        };
        if face.tables().cff2.is_some() {
            return true;
        }
        if !glyph.vars.is_empty() {
            return true;
        }
        let wght_axis = face
            .variation_axes()
            .into_iter()
            .find(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"));
        if let Some(axis) = wght_axis {
            // The built-in NotoSansSC default face keeps CIDFont Type0 export at
            // the standard 400 weight (contracted by pdf_export tests); any
            // explicit non-default weight or non-default variable font instance
            // falls back to outlines because PDF 1.7 FontFile2 ignores fvar.
            let default_weight = if glyph.font_id == "default" {
                400.
            } else {
                axis.def_value
            };
            if (glyph.weight - default_weight).abs() > 0.5 {
                return true;
            }
            return false;
        }
        let face_weight = f32::from(face.weight().to_number());
        self.synthetic_bold_delta(false, face_weight, glyph.weight, glyph.size) > 0.
    }
    pub fn path(&self, text: &str, size: f64) -> Result<Path, String> {
        Ok(self
            .layout(
                text,
                size,
                &TextStyle::default(),
                &[],
                None,
                OutlineOutput::Geometry,
                None,
                false,
                None,
            )?
            .path)
    }
    pub fn measure(&self, text: &str, size: f64) -> Result<(f64, f64), String> {
        let l = self.layout(
            text,
            size,
            &TextStyle::default(),
            &[],
            None,
            OutlineOutput::None,
            None,
            false,
            None,
        )?;
        Ok((l.width.max(0.01), l.height))
    }
    pub fn node_layout(&self, node: &Node, width: Option<f64>) -> Result<TextLayout, String> {
        self.node_outline_layout(node, width, OutlineOutput::Svg)
    }
    pub(crate) fn first_text_baseline(&self, node: &Node) -> Result<Option<f64>, String> {
        if node.kind != "text"
            || node.text_path.is_some()
            || node
                .text_style
                .as_ref()
                .is_some_and(|s| s.writing_mode == "vertical")
        {
            return Ok(None);
        }
        Ok(self
            .node_outline_layout(node, Some(node.width), OutlineOutput::None)?
            .first_baseline)
    }
    pub fn node_text_measurement(
        &self,
        node: &Node,
    ) -> Result<Option<TextVerticalMeasurement>, String> {
        if node.kind != "text"
            || node.text_path.is_some()
            || node
                .text_style
                .as_ref()
                .is_some_and(|style| style.writing_mode == "vertical")
        {
            return Ok(None);
        }
        Ok(self
            .node_outline_layout(node, Some(node.width), OutlineOutput::Measurement)?
            .measurement)
    }
    fn local_source_style(
        &self,
        node: &Node,
        style: &TextStyle,
        runs: &[TextRun],
    ) -> Option<(TextStyle, Vec<TextRun>)> {
        if !self.local_source_fonts || self.local.faces.is_empty() {
            return None;
        }
        let source = self
            .source_names
            .get(&node.id)
            .cloned()
            .or_else(|| SketchSourceNames::from_node(node))?;
        let mut styled = style.clone();
        let mut changed = false;
        let mut had_unresolved = false;
        if style.font_id == "default"
            && let Some(name) = source.style.as_deref()
        {
            if let Some(id) = self.local_face_id(name) {
                styled.font_id = id.to_owned();
                changed = true;
            } else if let Some(primary) = self.local.sketch_system_fallbacks.first() {
                styled.font_id = primary.clone();
                styled.weight = 400.;
                had_unresolved = true;
                changed = true;
            }
        }
        for name in &source.fallbacks {
            if styled.fallbacks.len() >= 16 {
                break;
            }
            if let Some(id) = self.local_face_id(name)
                && !styled.fallbacks.iter().any(|font| font == id)
            {
                styled.fallbacks.push(id.to_owned());
                changed = true;
            }
        }
        let mut resolved_runs = None;
        for (index, name) in &source.runs {
            let Ok(index) = index.parse::<usize>() else {
                continue;
            };
            let Some(run) = runs.get(index) else { continue };
            if run.font_id.as_deref().unwrap_or(&style.font_id) != "default" {
                continue;
            }
            if let Some(id) = self.local_face_id(name) {
                let runs = resolved_runs.get_or_insert_with(|| runs.to_vec());
                runs[index].font_id = Some(id.to_owned());
                changed = true;
            } else if let Some(primary) = self.local.sketch_system_fallbacks.first() {
                let runs = resolved_runs.get_or_insert_with(|| runs.to_vec());
                runs[index].font_id = Some(primary.clone());
                runs[index].weight = Some(400.);
                runs[index].variations = Some(Vec::new());
                had_unresolved = true;
                changed = true;
            }
        }
        if had_unresolved {
            for fb in &self.local.sketch_system_fallbacks {
                if styled.fallbacks.len() >= 16 {
                    break;
                }
                if styled.font_id != *fb && !styled.fallbacks.iter().any(|font| font == fb) {
                    styled.fallbacks.push(fb.clone());
                    changed = true;
                }
            }
        }
        changed.then(|| (styled, resolved_runs.unwrap_or_else(|| runs.to_vec())))
    }
    fn host_outline_token(&self, node: &Node) -> String {
        if !self.local_source_fonts || self.local.faces.is_empty() {
            return String::new();
        }
        let Some(source) = self
            .source_names
            .get(&node.id)
            .cloned()
            .or_else(|| SketchSourceNames::from_node(node))
        else {
            return String::new();
        };
        let fallback_tag = if self.local.sketch_system_fallbacks.is_empty() {
            String::new()
        } else {
            format!("sys:{}", self.local.sketch_system_fallbacks.join(","))
        };
        let mut parts = Vec::new();
        if let Some(name) = source.style.as_deref() {
            parts.push(
                self.local_face_id(name)
                    .map(str::to_owned)
                    .unwrap_or_else(|| fallback_tag.clone()),
            );
        }
        for (index, name) in &source.runs {
            let token = self.local_face_id(name).unwrap_or(fallback_tag.as_str());
            parts.push(format!("{index}:{token}"));
        }
        parts.join("\u{1}")
    }
    fn node_outline_layout(
        &self,
        node: &Node,
        width: Option<f64>,
        output: OutlineOutput,
    ) -> Result<TextLayout, String> {
        validate_node(node)?;
        let fallback;
        let style = match &node.text_style {
            Some(style) => style,
            None => {
                fallback = TextStyle::default();
                &fallback
            }
        };
        let resolved = self.local_source_style(node, style, &node.text_runs);
        let (style, runs) = match &resolved {
            Some((style, runs)) => (style, runs.as_slice()),
            None => (style, node.text_runs.as_slice()),
        };
        let mut result = self.layout(
            &node.text,
            node.font_size,
            style,
            runs,
            width,
            output,
            node.text_path.as_deref(),
            sketch_font_line_box(style),
            text_truncation_limit(node),
        )?;
        if style.writing_mode == "horizontal" && node.text_path.is_none() {
            let offset = (node.height - result.height).max(0.)
                * match style.vertical_align.as_str() {
                    "center" => 0.5,
                    "bottom" => 1.,
                    _ => 0.,
                };
            if offset != 0. {
                let matrix = crate::math::Transform([1., 0., 0., 1., 0., offset]);
                crate::text_path::transform_outline(&mut result.path, matrix);
                for span in &mut result.spans {
                    crate::text_path::transform_outline(&mut span.outline, matrix);
                    if output == OutlineOutput::Svg {
                        span.path = span.outline.svg_data();
                    }
                }
                for glyph in &mut result.glyphs {
                    glyph.y += offset;
                }
                for line in &mut result.lines {
                    line.y += offset;
                }
                if let Some(baseline) = &mut result.first_baseline {
                    *baseline += offset;
                }
                if let Some(measurement) = &mut result.measurement {
                    measurement.cap_y = measurement.cap_y.map(|y| y + offset);
                    measurement.baseline_y += offset;
                }
                if output == OutlineOutput::Svg {
                    result.bounds =
                        crate::bounds::path_bounds(&result.path, crate::math::Transform::default());
                }
            }
        }
        Ok(result)
    }
    pub fn node_measure(&self, node: &Node, width: Option<f64>) -> Result<TextLayout, String> {
        validate_node(node)?;
        let fallback;
        let style = match &node.text_style {
            Some(style) => style,
            None => {
                fallback = TextStyle::default();
                &fallback
            }
        };
        let resolved = self.local_source_style(node, style, &node.text_runs);
        let (style, runs) = match &resolved {
            Some((style, runs)) => (style, runs.as_slice()),
            None => (style, node.text_runs.as_slice()),
        };
        self.layout(
            &node.text,
            node.font_size,
            style,
            runs,
            width,
            OutlineOutput::None,
            node.text_path.as_deref(),
            sketch_font_line_box(style),
            None,
        )
    }
    pub fn node_path(&self, node: &Node) -> Result<Path, String> {
        self.node_path_shared(node).map(|path| (*path).clone())
    }
    pub fn node_path_shared(&self, node: &Node) -> Result<Arc<Path>, String> {
        validate_node(node)?;
        let host_faces = self.host_outline_token(node);
        let key = serde_json::to_vec(&(
            &node.text,
            node.font_size.to_bits(),
            node.width.to_bits(),
            node.height.to_bits(),
            &node.text_style,
            &node.text_runs,
            &node.text_path,
            self.quantize_glyph_origins,
            // Hug and fixed boxes can share a height while only the fixed box
            // hides overflow. The style alone does not record that choice.
            text_truncation_limit(node).map(f64::to_bits),
            host_faces,
        ))
        .map_err(|e| e.to_string())?;
        let cached = self
            .text_paths
            .read()
            .map_err(|_| "Text path cache poisoned")?
            .get(&key);
        if let Some(path) = cached {
            return Ok(path);
        }
        let path = self
            .node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Geometry)?
            .path;
        let path = self
            .text_paths
            .write()
            .map_err(|_| "Text path cache poisoned")?
            .insert(key, path);
        Ok(path)
    }
    pub(crate) fn node_rich_text_spans_shared(
        &self,
        node: &Node,
    ) -> Result<Arc<Vec<(Option<String>, Arc<Path>)>>, String> {
        validate_node(node)?;
        let host_faces = self.host_outline_token(node);
        let key = serde_json::to_vec(&(
            &node.text,
            node.font_size.to_bits(),
            node.width.to_bits(),
            node.height.to_bits(),
            &node.text_style,
            &node.text_runs,
            &node.text_path,
            self.quantize_glyph_origins,
            text_truncation_limit(node).map(f64::to_bits),
            host_faces,
        ))
        .map_err(|e| e.to_string())?;
        if let Some(hit) = self
            .rich_text_spans
            .read()
            .map_err(|_| "Rich text span cache poisoned")?
            .inner
            .get(&key)
        {
            return Ok(hit);
        }
        let layout = self.node_outline_layout(node, node_wrap_limit(node), OutlineOutput::Spans)?;
        let spans: Vec<(Option<String>, Arc<Path>)> = layout
            .spans
            .into_iter()
            .map(|span| (span.color, Arc::new(span.outline)))
            .collect();
        let charge = 256
            + key.len()
            + spans
                .iter()
                .map(|(color, path)| {
                    64 + color.as_ref().map_or(0, String::len)
                        + path.commands.capacity() * std::mem::size_of::<Command>()
                })
                .sum::<usize>();
        let mut cache = self
            .rich_text_spans
            .write()
            .map_err(|_| "Rich text span cache poisoned")?;
        Ok(cache.inner.insert(key, spans, charge))
    }
    pub fn text_path_cache_stats(&self) -> serde_json::Value {
        match self.text_paths.read() {
            Ok(cache) => cache.stats(),
            Err(_) => serde_json::json!({"error":"Text path cache poisoned"}),
        }
    }
    /// Caret geometry at one UTF-16 offset. Offsets normally sit on grapheme
    /// boundaries (the grid `TextRun` ranges are validated against); an
    /// offset inside a grapheme snaps to that grapheme's start. A wrap
    /// boundary places the caret at the end of the earlier line.
    pub fn caret_at(&self, node: &Node, utf16_offset: usize) -> Result<Caret, String> {
        validate_node(node)?;
        if utf16_offset > node.text.encode_utf16().count() {
            return Err("Caret offset exceeds text length".into());
        }
        let style = node.text_style.clone().unwrap_or_default();
        let vertical = style.writing_mode == "vertical";
        let wrapped = vertical_wrap_engaged(&style, node);
        let layout = if node.text_path.is_none() {
            self.node_outline_layout(node, node_wrap_limit(node), OutlineOutput::None)?
        } else {
            self.node_layout(node, node_wrap_limit(node))?
        };
        let line_index = layout
            .lines
            .partition_point(|l| l.end < utf16_offset)
            .min(layout.lines.len().saturating_sub(1));
        let Some(line) = layout.lines.get(line_index) else {
            return Ok(Caret {
                x: 0.,
                y: 0.,
                height: 0.,
                tilt: false,
            });
        };
        let glyphs: Vec<&Glyph> = layout
            .glyphs
            .iter()
            .filter(|g| line.start <= g.cluster && g.cluster < line.end)
            .collect();
        if !vertical {
            let clusters = line_caret_clusters(&glyphs);
            let covering = clusters
                .iter()
                .copied()
                .find(|c| c.cluster <= utf16_offset && utf16_offset < c.cluster_end);
            let x = if let Some(c) = covering {
                c.leading_x()
            } else if let Some(prev) = clusters
                .iter()
                .copied()
                .filter(|c| c.cluster_end <= utf16_offset)
                .max_by_key(|c| c.cluster_end)
            {
                prev.trailing_x()
            } else if let Some(first) = clusters.iter().copied().min_by_key(|c| c.cluster) {
                first.leading_x()
            } else {
                let rtl = style.direction == "rtl";
                match style.align.as_str() {
                    "center" => node.width / 2.,
                    "end" if !rtl => node.width,
                    "start" if rtl => node.width,
                    _ => 0.,
                }
            };
            return Ok(Caret {
                x,
                y: line.y,
                height: line.height,
                tilt: false,
            });
        }
        // The covering glyph is the first whose cluster ends after the
        // offset; interior offsets of a multi-glyph cluster resolve to the
        // cluster start.
        let covering = glyphs
            .iter()
            .copied()
            .find(|g| g.cluster_end > utf16_offset);
        let anchor = covering.or_else(|| glyphs.last().copied());
        let boundary = covering.map_or_else(|| anchor.map_or(line.y, flow_end), flow_start);
        let column_x = if wrapped {
            layout.lines[..line_index].iter().map(|l| l.width).sum()
        } else {
            0.
        };
        Ok(Caret {
            x: column_x + line.width / 2.,
            y: boundary - line.width / 2.,
            height: line.width,
            tilt: anchor.is_some_and(|g| g.path_transform.is_some()),
        })
    }
    /// UTF-16 offset whose caret is nearest to a node-local point.
    /// Horizontal text selects the line by the point's y and the nearest
    /// boundary by x; vertical text scores columns on both axes (Chebyshev)
    /// because wrapped columns spread in x while unwrapped paragraphs stack
    /// in y. Offsets inside a grapheme never surface: hits resolve to
    /// cluster boundaries.
    pub fn hit_caret(&self, node: &Node, x: f64, y: f64) -> Result<usize, String> {
        validate_node(node)?;
        if !x.is_finite() || !y.is_finite() {
            return Err("Invalid caret hit point".into());
        }
        let style = node.text_style.clone().unwrap_or_default();
        let vertical = style.writing_mode == "vertical";
        let wrapped = vertical_wrap_engaged(&style, node);
        let layout = if node.text_path.is_none() {
            self.node_outline_layout(node, node_wrap_limit(node), OutlineOutput::None)?
        } else {
            self.node_layout(node, node_wrap_limit(node))?
        };
        if layout.lines.is_empty() {
            return Ok(0);
        }
        let line_index = if vertical {
            let mut column_x = 0.;
            let mut best = (f64::INFINITY, 0);
            for (index, line) in layout.lines.iter().enumerate() {
                let left = column_x;
                if wrapped {
                    column_x += line.width;
                }
                let dx = (left - x).max(x - left - line.width).max(0.);
                let dy = (line.y - y).max(y - line.y - line.height).max(0.);
                let score = dx.max(dy);
                if score < best.0 {
                    best = (score, index);
                }
            }
            best.1
        } else {
            layout
                .lines
                .partition_point(|l| l.y + l.height <= y)
                .min(layout.lines.len() - 1)
        };
        let line = &layout.lines[line_index];
        let glyphs: Vec<&Glyph> = layout
            .glyphs
            .iter()
            .filter(|g| line.start <= g.cluster && g.cluster < line.end)
            .collect();
        if !vertical {
            let clusters = line_caret_clusters(&glyphs);
            if clusters.is_empty() {
                return Ok(line.start);
            }
            let mut inside: Option<(f64, usize)> = None;
            for c in &clusters {
                if c.left <= x && x <= c.right {
                    let dl = (x - c.left).abs();
                    let dr = (x - c.right).abs();
                    let (dist, offset) = if dl <= dr {
                        (dl, if c.rtl { c.cluster_end } else { c.cluster })
                    } else {
                        (dr, if c.rtl { c.cluster } else { c.cluster_end })
                    };
                    let caret_matches = clusters
                        .iter()
                        .find(|k| k.cluster <= offset && offset < k.cluster_end)
                        .map_or_else(
                            || {
                                clusters
                                    .iter()
                                    .filter(|k| k.cluster_end <= offset)
                                    .max_by_key(|k| k.cluster_end)
                                    .is_some_and(|k| (k.trailing_x() - x).abs() <= 1e-6)
                            },
                            |k| (k.leading_x() - x).abs() <= 1e-6,
                        );
                    let score = if caret_matches { dist - 1e-9 } else { dist };
                    if inside.is_none_or(|(best_d, _)| score < best_d) {
                        inside = Some((score, offset));
                    }
                }
            }
            if let Some((_, offset)) = inside {
                return Ok(offset);
            }
            let mut best = (f64::INFINITY, line.end);
            for c in &clusters {
                for (offset, pos) in [(c.cluster, c.leading_x()), (c.cluster_end, c.trailing_x())] {
                    let distance = (pos - x).abs();
                    if distance < best.0 {
                        best = (distance, offset);
                    }
                }
            }
            return Ok(best.1);
        }
        let mut best = (f64::INFINITY, line.end);
        let mut consider = |offset: usize, position: f64| {
            let distance = (position - y).abs();
            if distance < best.0 {
                best = (distance, offset);
            }
        };
        for glyph in &glyphs {
            consider(glyph.cluster, flow_start(glyph));
        }
        if let Some(last) = glyphs.last() {
            consider(line.end, flow_end(last));
        }
        Ok(best.1)
    }
    /// Cluster admission for one shaping face. Control and joiner code points
    /// never need a glyph. A COLR/CPAL color glyph is not admitted: this
    /// pipeline composites outlines only, so the outline-less base glyph of a
    /// colored emoji would paint nothing. Bitmap-only emoji (sbix/CBDT) and
    /// SVG-only glyphs have the same problem and are rejected by the outline
    /// probe below. The cluster then falls through to a monochrome sibling
    /// family (e.g. Segoe UI Symbol) and finally to the embedded default's
    /// `.notdef` box instead of a silent blank. COLRv0 layer compositing
    /// remains a tracked gap.
    fn face_covers_char(face: &ttf_parser::Face<'_>, c: char) -> bool {
        if c.is_control() || matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}') {
            return true;
        }
        let Some(glyph) = face.glyph_index(c) else {
            return false;
        };
        if face.is_color_glyph(glyph) {
            return false;
        }
        if c.is_whitespace() {
            return true;
        }
        // Only color-capable faces need an outline probe. Probing every glyph
        // in an ordinary text face would add a shaping-time cost for no gain.
        let color_tables = face.tables();
        if color_tables.sbix.is_none()
            && color_tables.cbdt.is_none()
            && color_tables.ebdt.is_none()
            && color_tables.bdat.is_none()
            && color_tables.svg.is_none()
        {
            return true;
        }
        // A mapped glyph can still be bitmap/SVG-only. Admitting it would make
        // the whole cluster paint nothing and shadow a later outline fallback.
        let mut outline = crate::font_glyph_cache::Outline::default();
        face.outline_glyph(glyph, &mut outline).is_some()
    }
    #[allow(clippy::too_many_arguments)]
    fn shape(
        &self,
        text: &str,
        base: usize,
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        utf16: &[usize],
        sketch_display_fallback: bool,
        paragraph_level: Option<unicode_bidi::Level>,
    ) -> Result<Vec<Glyph>, String> {
        if text.is_empty() {
            return Ok(vec![]);
        }
        let features: Vec<rustybuzz::Feature> = style
            .features
            .iter()
            .map(|f| rustybuzz::Feature::from_str(f))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Invalid text style".to_string())?;
        let mut small_caps_features = None;
        let mut forced_caps_features = None;
        let variations = Self::variations(&style.variations)?;
        let bidi = unicode_bidi::BidiInfo::new(
            text,
            paragraph_level.or_else(|| match style.direction.as_str() {
                "ltr" => Some(unicode_bidi::Level::ltr()),
                "rtl" => Some(unicode_bidi::Level::rtl()),
                _ => None,
            }),
        );
        let (levels, visual) = bidi.visual_runs(&bidi.paragraphs[0], 0..text.len());
        let mut glyphs = Vec::new();
        // FIG's measured horizontal advances use a 1/1024 em grid before
        // tracking. Retain that metric for the imported FIG line-box modes.
        let figma_advances = uses_figma_line_metrics(style);
        // Avoid repeated cache lookups within a run, while keeping only bounded
        // owning references. Persistent entries are keyed by bytes/index/axes,
        // so resource replacement and cloned snapshots cannot reuse stale faces.
        let mut coverage_faces = HashMap::new();
        let mut chain: Vec<&str> =
            Vec::with_capacity(style.fallbacks.len() + 2 + usize::from(self.local_sketch_ui));
        for range in visual {
            let rtl = levels[range.start].is_rtl();
            let mut pieces: Vec<(usize, usize, &str, f64, f32, Option<usize>)> = Vec::new();
            for (offset, cluster) in text[range.clone()].grapheme_indices(true) {
                let start = range.start + offset;
                let position = utf16[base + start];
                let run = runs
                    .get(
                        runs.partition_point(|r| r.start <= position)
                            .saturating_sub(1),
                    )
                    .filter(|r| r.start <= position && position < r.end);
                let font_id = run
                    .and_then(|r| r.font_id.as_deref())
                    .unwrap_or(&style.font_id);
                let size = run.and_then(|r| r.font_size).unwrap_or(size);
                let weight = run.and_then(|r| r.weight).unwrap_or(style.weight);
                let mut chosen: Option<&str> = None;
                // The chain always ends at the embedded default font (the
                // NotoSansSC resource the host installs): a Latin-only system
                // font must still render CJK instead of failing the canvas.
                chain.clear();
                if self.local_sketch_ui
                    && sketch_display_fallback
                    && matches!(font_id, "" | "default")
                    && style.fallbacks.is_empty()
                    && features.is_empty()
                    && variations.is_empty()
                    && weight == 400.
                    && cluster.chars().all(is_sketch_han)
                {
                    let id = if size < 20. {
                        SKETCH_UI_TEXT_ID
                    } else {
                        SKETCH_UI_DISPLAY_ID
                    };
                    // Admission includes the outline, not just cmap coverage.
                    // Apple UI faces can expose metrics without portable
                    // outlines; in that case leave the bundled path in place.
                    if self.face(id, weight).ok().is_some_and(|face| {
                        cluster.chars().all(|ch| {
                            face.borrow_face().glyph_index(ch).is_some_and(|glyph| {
                                self.outline_for_id(id, glyph.0, weight, &[]).is_ok()
                            })
                        })
                    }) {
                        chain.push(id);
                    }
                }
                chain.push(font_id);
                chain.extend(style.fallbacks.iter().map(String::as_str));
                // Host-resolved platform faces serve uncovered glyphs on the
                // native and WASM lanes alike; the embedded default stays last.
                // Each family offers the face nearest the requested weight
                // first, then its remaining faces, so a real Bold face serves
                // bold runs instead of smearing the Regular outline.
                if self.local_source_fonts {
                    for family in &self.local.platform_families {
                        let mut nearest = 0usize;
                        let mut nearest_distance = f32::INFINITY;
                        for (index, (member_weight, _)) in family.faces.iter().enumerate() {
                            let distance = (*member_weight as f32 - weight).abs();
                            if distance < nearest_distance {
                                nearest_distance = distance;
                                nearest = index;
                            }
                        }
                        if let Some((_, id)) = family.faces.get(nearest) {
                            chain.push(id.as_str());
                        }
                        for (index, (_, id)) in family.faces.iter().enumerate() {
                            if index != nearest {
                                chain.push(id.as_str());
                            }
                        }
                    }
                }
                if !self.data.is_empty() && !chain.iter().any(|id| *id == "default") {
                    chain.push("default");
                }
                for &id in &chain {
                    // A resource that vanished from the document degrades to
                    // the next candidate; a genuinely unusable primary is
                    // reported by the shaping call below.
                    let key = (id, weight.to_bits());
                    if coverage_faces.len() >= 64 && !coverage_faces.contains_key(&key) {
                        coverage_faces.clear();
                    }
                    let Some(face) = coverage_faces
                        .entry(key)
                        .or_insert_with(|| self.face(id, weight).ok())
                        .as_ref()
                    else {
                        continue;
                    };
                    if cluster.chars().all(|c| Self::face_covers_char(face.borrow_face(), c)) {
                        chosen = Some(id);
                        break;
                    }
                }
                // No face covers the cluster (e.g. emoji under a CJK default):
                // shape it on the primary font anyway — uncovered code points
                // become .notdef boxes exactly like a native text stack, and
                // one stray character can no longer blank the whole render.
                let id = chosen.unwrap_or(font_id);
                if let Some(last) = pieces.last_mut().filter(|p| {
                    p.1 == start
                        && p.2 == id
                        && p.3 == size
                        && p.4 == weight
                        && p.5 == run.map(|r| r.start)
                }) {
                    last.1 += cluster.len();
                } else {
                    pieces.push((
                        start,
                        start + cluster.len(),
                        id,
                        size,
                        weight,
                        run.map(|r| r.start),
                    ));
                }
            }
            if rtl {
                pieces.reverse();
            }
            for (start, end, id, size, weight, _) in pieces {
                let run = run_covering(runs, utf16[base + start]);
                let case = run.and_then(|r| r.text_case).unwrap_or(style.text_case);
                let range_axes = run
                    .and_then(|r| r.variations.as_deref())
                    .map(Self::variations)
                    .transpose()?;
                let variations = range_axes.as_ref().unwrap_or(&variations);
                let run_feature_list = run.and_then(|r| r.features.as_deref());
                let mut merged_run_features: Option<Vec<rustybuzz::Feature>> = None;
                if let Some(raw_run_feats) = run_feature_list {
                    // Explicit empty run features (`run.features: []`) clear
                    // inherited layer features instead of falling back to them.
                    let mut combined: Vec<rustybuzz::Feature> = if raw_run_feats.is_empty() {
                        Vec::new()
                    } else {
                        let parsed_run: Vec<rustybuzz::Feature> = raw_run_feats
                            .iter()
                            .map(|s| {
                                rustybuzz::Feature::from_str(s)
                                    .map_err(|_| "Invalid OpenType feature".to_owned())
                            })
                            .collect::<Result<_, _>>()?;
                        let mut combined: Vec<rustybuzz::Feature> = features
                            .iter()
                            .filter(|base_f| !parsed_run.iter().any(|rf| rf.tag == base_f.tag))
                            .cloned()
                            .collect();
                        combined.extend(parsed_run);
                        combined
                    };
                    if matches!(case, TextCase::SmallCaps | TextCase::SmallCapsForced) {
                        combined.push(rustybuzz::Feature::from_str("smcp").unwrap());
                    }
                    if case == TextCase::SmallCapsForced {
                        combined.push(rustybuzz::Feature::from_str("c2sc").unwrap());
                    }
                    merged_run_features = Some(combined);
                }
                let features: &[rustybuzz::Feature] = if let Some(ref custom) = merged_run_features
                {
                    custom
                } else {
                    match case {
                        TextCase::SmallCaps => small_caps_features.get_or_insert_with(|| {
                            let mut features = features.clone();
                            features.push(rustybuzz::Feature::from_str("smcp").unwrap());
                            features
                        }),
                        TextCase::SmallCapsForced => {
                            forced_caps_features.get_or_insert_with(|| {
                                let mut features = features.clone();
                                features.push(rustybuzz::Feature::from_str("smcp").unwrap());
                                features.push(rustybuzz::Feature::from_str("c2sc").unwrap());
                                features
                            })
                        }
                        _ => &features,
                    }
                };
                let is_system_fallback =
                    self.local.sketch_system_fallbacks.iter().any(|fb| fb == id);
                let mut resolved_variations: Option<Vec<rustybuzz::Variation>> = None;
                if !variations
                    .iter()
                    .any(|v| v.tag == ttf_parser::Tag::from_bytes(b"opsz"))
                    && let Ok(base_face) = self.face(id, weight)
                    && let Some(opsz_axis) = base_face
                        .borrow_face()
                        .variation_axes()
                        .into_iter()
                        .find(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"opsz"))
                {
                    let opsz = (size as f32).clamp(opsz_axis.min_value, opsz_axis.max_value);
                    if is_system_fallback || (opsz - opsz_axis.def_value).abs() > 1e-4 {
                        let mut v = variations.clone();
                        v.push(rustybuzz::Variation {
                            tag: ttf_parser::Tag::from_bytes(b"opsz"),
                            value: opsz,
                        });
                        resolved_variations = Some(v);
                    }
                }
                let active_variations: &[rustybuzz::Variation] =
                    resolved_variations.as_deref().unwrap_or(variations);
                let face = self.face_with(id, weight, active_variations)?;
                let em = f64::from(face.borrow_face().units_per_em());
                let scale = size / em;
                let synth_lower = matches!(case, TextCase::SmallCaps | TextCase::SmallCapsForced)
                    && !face_supports_gsub_feature(face.borrow_face(), *b"smcp");
                let synth_upper = case == TextCase::SmallCapsForced
                    && !face_supports_gsub_feature(face.borrow_face(), *b"c2sc");
                let mut synth_segments: Option<Vec<(String, Vec<usize>, bool)>> =
                    if synth_lower || synth_upper {
                        let mut segs = split_synthetic_small_caps(
                            &text[start..end],
                            case,
                            face.borrow_face(),
                            synth_lower,
                            synth_upper,
                        );
                        if rtl {
                            segs.reverse();
                        }
                        Some(segs)
                    } else {
                        None
                    };
                let figma_grid = |value: f64| (value * 1024. / em).round_ties_even();
                let system_pingfang_ui = is_system_fallback
                    && sketch_quartz_advances(style)
                    && self.font_is_pingfang_sc(id);
                let system_aat_track_units =
                    if is_system_fallback && !system_pingfang_ui && sketch_quartz_advances(style) {
                        aat_zero_track_units(face.borrow_face(), size)
                    } else {
                        None
                    };
                let segment_count = synth_segments.as_ref().map_or(1, Vec::len);
                for seg_idx in 0..segment_count {
                    let (seg_slice, seg_map, is_synth): (&str, Option<&[usize]>, bool) =
                        match &synth_segments {
                            Some(segs) => {
                                let seg = &segs[seg_idx];
                                (seg.0.as_str(), Some(seg.1.as_slice()), seg.2)
                            }
                            None => (&text[start..end], None, false),
                        };
                    let mut buffer = rustybuzz::UnicodeBuffer::new();
                    buffer.push_str(seg_slice);
                    buffer.guess_segment_properties();
                    buffer.set_direction(if rtl {
                        rustybuzz::Direction::RightToLeft
                    } else {
                        rustybuzz::Direction::LeftToRight
                    });
                    let split_figma_advance = figma_advances
                        && buffer.script() == rustybuzz::script::LATIN
                        && face.borrow_face().is_variable();
                    let shaped = self.shape_run(&face, seg_slice, features, buffer)?;
                    for (index, (glyph, p)) in
                        shaped.infos.iter().zip(&shaped.positions).enumerate()
                    {
                        let last_in_cluster = shaped
                            .infos
                            .get(index + 1)
                            .is_none_or(|next| next.cluster != glyph.cluster);
                        let local_byte = match seg_map {
                            Some(map) => {
                                map[(glyph.cluster as usize).min(map.len().saturating_sub(1))]
                            }
                            None => glyph.cluster as usize,
                        };
                        let byte = start + local_byte;
                        let cluster = utf16[base + byte];
                        let advance = f64::from(p.x_advance).abs();
                        let mut raw_advance = if figma_advances {
                            // Figma's Latin variable-font layout rounds the nominal
                            // advance and the positioning adjustment individually.
                            let grid_advance = if split_figma_advance
                                && let Some(nominal) = face
                                    .borrow_face()
                                    .glyph_hor_advance(ttf_parser::GlyphId(glyph.glyph_id as u16))
                            {
                                let nominal = f64::from(nominal);
                                figma_grid(nominal) + figma_grid(advance - nominal)
                            } else {
                                figma_grid(advance)
                            };
                            grid_advance * (size / 1024.)
                        } else {
                            advance * scale
                        };
                        if self.local_sketch_ui
                            && matches!(id, SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID)
                        {
                            if let Some(advance) = self
                                .outline_for_id(
                                    id,
                                    glyph.glyph_id as u16,
                                    weight,
                                    active_variations,
                                )?
                                .local_advance
                            {
                                raw_advance = advance * scale;
                            }
                        }
                        let (mut width_scale, mut height_scale, mut ink_offset, mut advance) =
                            if system_pingfang_ui {
                                let (ui_upem, track_units) = pingfang_ui_track_units(size);
                                let ui_scale = 1000. / ui_upem;
                                let track_px = if last_in_cluster && p.x_advance > 0 {
                                    (track_units / ui_upem) * size
                                } else {
                                    0.
                                };
                                let adj = (raw_advance * ui_scale + track_px).max(0.);
                                raw_advance = adj;
                                (ui_scale, ui_scale, Point::default(), adj)
                            } else if let Some(track_units) = system_aat_track_units {
                                let adj = if last_in_cluster && p.x_advance > 0 {
                                    (raw_advance + track_units * scale).max(0.)
                                } else {
                                    raw_advance
                                };
                                raw_advance = adj;
                                (1., 1., Point::default(), adj)
                            } else if sketch_display_fallback && !is_synth && id == "default" {
                                let character = text[byte..].chars().next().unwrap_or_default();
                                if is_sketch_han(character) {
                                    let (width, height) = sketch_han_scale(size);
                                    // Native PNGs put the fallback ink below the SVG
                                    // baseline. Fixed display-size line boxes add more
                                    // space above the ink. Keep the caret and line box.
                                    let drop = if size >= 20.
                                        && style.line_box_baseline == "sketch-fixed-advance"
                                    {
                                        0.064
                                    } else {
                                        0.019
                                    };
                                    (
                                        width,
                                        height,
                                        Point::new(0., size * drop),
                                        raw_advance * width,
                                    )
                                } else if p.x_advance > 0
                                    && style.features.is_empty()
                                    && run_feature_list.is_none_or(<[String]>::is_empty)
                                    && active_variations.is_empty()
                                    && face.borrow_face().glyph_index(character)
                                        == Some(ttf_parser::GlyphId(glyph.glyph_id as u16))
                                    && let Some((target, width, height, left)) = sketch_latin_metrics(
                                        character,
                                        size,
                                        weight,
                                        face.borrow_face(),
                                        ttf_parser::GlyphId(glyph.glyph_id as u16),
                                    )
                                {
                                    // Keep any pair positioning from the shaper. Only
                                    // replace the advance of the unpositioned glyph.
                                    let natural = face
                                        .borrow_face()
                                        .glyph_hor_advance(ttf_parser::GlyphId(
                                            glyph.glyph_id as u16,
                                        ))
                                        .map(|units| f64::from(units) * scale)
                                        .unwrap_or(raw_advance);
                                    (
                                        width,
                                        height,
                                        Point::new(left, 0.),
                                        (target + raw_advance - natural).max(0.),
                                    )
                                } else {
                                    (1., 1., Point::default(), raw_advance)
                                }
                            } else {
                                (1., 1., Point::default(), raw_advance)
                            };
                        let mut glyph_id = glyph.glyph_id as u16;
                        if is_synth {
                            let small = SYNTHETIC_SMALL_CAPS_SCALE;
                            width_scale *= small;
                            height_scale *= small;
                            ink_offset = Point::new(ink_offset.x * small, ink_offset.y * small);
                            raw_advance *= small;
                            advance *= small;
                        } else if let Some((upper_id, small)) = synthetic_small_caps(
                            face.borrow_face(),
                            text[byte..].chars().next().unwrap_or_default(),
                            glyph_id,
                            case,
                        ) {
                            let prior_width_scale = width_scale;
                            glyph_id = upper_id;
                            width_scale *= small;
                            height_scale *= small;
                            ink_offset = Point::new(ink_offset.x * small, ink_offset.y * small);
                            if let Some(upper_units) = face
                                .borrow_face()
                                .glyph_hor_advance(ttf_parser::GlyphId(upper_id))
                            {
                                let upper_raw = if figma_advances {
                                    figma_grid(f64::from(upper_units)) * (size / 1024.)
                                } else {
                                    f64::from(upper_units) * scale
                                };
                                raw_advance = upper_raw * small;
                                advance = upper_raw * prior_width_scale * small;
                            } else {
                                raw_advance *= small;
                                advance *= small;
                            }
                        }
                        let tracking = if last_in_cluster {
                            cluster_tracking(runs, cluster, style)
                        } else {
                            0.
                        };
                        raw_advance += tracking;
                        glyphs.push(Glyph {
                            path_transform: None,
                            id: glyph_id,
                            font_id: id.to_owned(),
                            size,
                            weight,
                            cluster,
                            cluster_end: 0,
                            x: p.x_offset as f64 * scale * width_scale,
                            y: -p.y_offset as f64 * scale * height_scale,
                            advance: advance + tracking,
                            rtl,
                            byte: base + byte,
                            width_scale,
                            height_scale,
                            ink_offset,
                            wrap_advance: raw_advance,
                            vars: active_variations.to_vec(),
                        });
                    }
                }
                let _ = synth_segments.take();
            }
        }
        if sketch_quartz_advances(style) {
            self.nudge_quartz_hyphen_digits(text, base, &mut glyphs);
        }
        Ok(glyphs)
    }
    /// Quartz draws two Public Sans Regular pairs to the right of the GPOS
    /// kern. The USWDS colors text matrices (Poppler rasters of Sketch's
    /// 2020-11-02 preview) place hyphen–1 at design kern -135 instead of
    /// -151, and hyphen–7 at -220 instead of -232. Those are +16 and +12
    /// design units of advance. Other pairs in that file stay on the GPOS
    /// integer, so this does not touch them. Figma line metrics are unchanged.
    fn nudge_quartz_hyphen_digits(&self, text: &str, base: usize, glyphs: &mut [Glyph]) {
        for index in 0..glyphs.len().saturating_sub(1) {
            let glyph = &glyphs[index];
            let next = &glyphs[index + 1];
            if glyph.font_id != "PublicSans-Regular" || next.font_id != glyph.font_id {
                continue;
            }
            if glyph.byte < base || next.byte <= glyph.byte {
                continue;
            }
            let Some(current) = text
                .get(glyph.byte - base..)
                .and_then(|rest| rest.chars().next())
            else {
                continue;
            };
            let Some(following) = text
                .get(next.byte - base..)
                .and_then(|rest| rest.chars().next())
            else {
                continue;
            };
            let units = match (current, following) {
                ('-', '1') => 16.0,
                ('-', '7') => 12.0,
                _ => continue,
            };
            let Ok(face) = self.face_with(&glyph.font_id, glyph.weight, &glyph.vars) else {
                continue;
            };
            let em = f64::from(face.borrow_face().units_per_em());
            if em <= 0.0 {
                continue;
            }
            let delta = units * glyph.size / em;
            let glyph = &mut glyphs[index];
            glyph.advance += delta;
            glyph.wrap_advance += delta;
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn layout(
        &self,
        text: &str,
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        width: Option<f64>,
        output: OutlineOutput,
        text_path: Option<&crate::text_path::TextPath>,
        font_line_box: bool,
        max_height: Option<f64>,
    ) -> Result<TextLayout, String> {
        // Only the measurement lane is memoised here. Geometry, SVG and span
        // output still build outlines through the separate glyph cache.
        let key = if output == OutlineOutput::None {
            self.measure_key(
                text,
                size,
                style,
                runs,
                width,
                text_path,
                font_line_box,
                max_height,
            )
        } else {
            None
        };
        if let Some(key) = &key {
            if let Some(hit) = self.cached_measure(key)? {
                return Ok(hit);
            }
        }
        let layout = self.layout_computed(
            text,
            size,
            style,
            runs,
            width,
            output,
            text_path,
            font_line_box,
            max_height,
        )?;
        if let Some(key) = key {
            return self.remember_measure(key, layout);
        }
        Ok(layout)
    }
    #[allow(clippy::too_many_arguments)]
    fn layout_computed(
        &self,
        text: &str,
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        width: Option<f64>,
        output: OutlineOutput,
        text_path: Option<&crate::text_path::TextPath>,
        font_line_box: bool,
        max_height: Option<f64>,
    ) -> Result<TextLayout, String> {
        if style.text_case == TextCase::Original
            && runs
                .iter()
                .all(|r| r.text_case.is_none_or(|c| c == TextCase::Original))
        {
            return self.layout_raw(
                text,
                size,
                style,
                runs,
                width,
                output,
                text_path,
                font_line_box,
                max_height,
            );
        }
        let display = crate::text_case::display_text(text, style.text_case, runs);
        let mut result = self.layout_raw(
            &display.text,
            size,
            style,
            &display.runs,
            width,
            output,
            text_path,
            font_line_box,
            max_height,
        )?;
        for glyph in &mut result.glyphs {
            glyph.cluster = display.starts[glyph.cluster];
            glyph.cluster_end = display.ends[glyph.cluster_end];
        }
        for line in &mut result.lines {
            line.start = display.starts[line.start];
            line.end = display.ends[line.end];
        }
        for span in &mut result.spans {
            if let Some(cluster) = &mut span.motion_cluster { *cluster = display.starts[*cluster]; }
        }
        Ok(result)
    }
    fn layout_raw(
        &self,
        text: &str,
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        width: Option<f64>,
        output: OutlineOutput,
        text_path: Option<&crate::text_path::TextPath>,
        font_line_box: bool,
        max_height: Option<f64>,
    ) -> Result<TextLayout, String> {
        style.validate()?;
        if !size.is_finite() || size <= 0. || size > 4096. || text.len() > 400000 {
            return Err("Invalid text layout inputs".into());
        }
        let baseline = text_path.map(crate::text_path::Baseline::new).transpose()?;
        let snap_figma_ink =
            uses_figma_line_metrics(style) && style.vertical_align == "top" && baseline.is_none();
        let width = baseline.as_ref().map(|b| b.length).or(width);
        // Wrapping engages for both writing modes: horizontally the `width`
        // parameter is the line budget; vertically it is the COLUMN HEIGHT
        // budget (design convention: vertical wrap constrains how deep one
        // column flows before a new column opens to the right).
        let limit = width.filter(|_| style.wrap && baseline.is_none());
        if limit.is_some_and(|w| !w.is_finite() || w <= 0.) {
            return Err("Invalid text width".into());
        }
        let mut utf16 = vec![0; text.len() + 1];
        let mut pos = 0;
        for (byte, c) in text.char_indices() {
            utf16[byte] = pos;
            pos += c.len_utf16();
        }
        utf16[text.len()] = pos;
        let mut lines = Vec::new();
        let mut glyphs = Vec::new();
        let mut y = 0.;
        let mut previous_figma_line = None;
        let mut measurement: Option<TextVerticalMeasurement> = None;
        let mut first_baseline = None;
        // Pen for vertical wrapping: filled columns advance in +x with no
        // gap (the column width is the tallest glyph size).
        let mut column_x = 0.;
        let mut widest = 0f64;
        let mut start = 0;
        let mut paragraphs = Vec::new();
        for (byte, c) in text.char_indices() {
            if matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
                if c == '\n' && byte > 0 && text.as_bytes()[byte - 1] == b'\r' {
                    start = byte + 1;
                    continue;
                }
                paragraphs.push(start..byte);
                start = byte + c.len_utf8();
            }
        }
        paragraphs.push(start..text.len());
        let paragraph_at =
            |start: usize| run_covering(runs, utf16[start]).and_then(|run| run.paragraph.as_ref());
        let first_line_height =
            paragraph_at(paragraphs[0].start).and_then(TextParagraph::fixed_line_height);
        let uniform_sketch_line_height = style.line_box_baseline == "sketch-fixed-advance"
            && first_line_height.is_some()
            && paragraphs.iter().all(|p| {
                paragraph_at(p.start).and_then(TextParagraph::fixed_line_height)
                    == first_line_height
            });
        let sketch_spacing =
            uniform_sketch_line_height || style.line_box_baseline == "sketch-font-leading";
        let use_builtin_text_metrics = sketch_spacing && self.default_is_noto_sans_sc;
        let sketch_display_fallback =
            use_builtin_text_metrics && style.writing_mode == "horizontal";
        // A paragraph is a list item when its own or the layer's list style says
        // so. Its marker is shaped like text and painted in a gutter before the
        // first line; every line of the item starts after that gutter, so a
        // wrapped line stays aligned with the first one. Markers join the
        // painted outline only: the glyph table that caret and selection
        // geometry read keeps the authored text alone.
        let paragraph_count = paragraphs.len();
        // Resolve UAX #9 paragraph base direction once per paragraph so
        // `direction: "auto"` wrapped lines never flip between RTL and LTR.
        let paragraph_rtl: Vec<bool> = paragraphs
            .iter()
            .map(|p| match style.direction.as_str() {
                "rtl" => true,
                "ltr" => false,
                _ => unicode_bidi::BidiInfo::new(&text[p.clone()], None)
                    .paragraphs
                    .first()
                    .is_some_and(|bp| bp.level.is_rtl()),
            })
            .collect();
        let mut list_items = Vec::<Option<ListItem>>::new();
        let mut list_glyphs = Vec::<Vec<Glyph>>::new();
        let mut list_marker_glyphs = Vec::<Glyph>::new();
        let mut list_markers = Vec::<ListMarker>::new();
        let is_list = |kind: &str| matches!(kind, "bullet" | "ordered");
        let list_layout = style.writing_mode == "horizontal"
            && baseline.is_none()
            && (is_list(&style.list)
                || runs.iter().any(|run| {
                    run.paragraph
                        .as_ref()
                        .is_some_and(|paragraph| is_list(&paragraph.list))
                }));
        if list_layout {
            list_items.resize_with(paragraph_count, || None);
            list_glyphs.resize_with(paragraph_count, Vec::new);
            // Numbering continues through consecutive ordered items of one
            // level. A bullet or a paragraph outside a list restarts every level.
            let mut ordinals = [0usize; 5];
            let mut prepared = Vec::<Option<(usize, String)>>::with_capacity(paragraph_count);
            for paragraph in &paragraphs {
                let attributes = paragraph_at(paragraph.start);
                // An empty paragraph list inherits the layer's list style.
                let own = attributes.map(|p| p.list.as_str()).unwrap_or("");
                let kind = if own.is_empty() {
                    style.list.as_str()
                } else {
                    own
                };
                if !is_list(kind) {
                    ordinals = [0; 5];
                    prepared.push(None);
                    continue;
                }
                let level = attributes
                    .and_then(|p| p.list_level)
                    .or(style.list_level)
                    .unwrap_or(0)
                    .min(4) as usize;
                for deeper in ordinals.iter_mut().skip(level + 1) {
                    *deeper = 0;
                }
                let marker = if kind == "bullet" {
                    ordinals = [0; 5];
                    LIST_BULLETS[level % LIST_BULLETS.len()].to_string()
                } else {
                    ordinals[level] += 1;
                    format!("{}.", ordinals[level])
                };
                prepared.push(Some((level, marker)));
            }
            // The marker takes the style of the item's first character.
            let mut columns = [0f64; 5];
            let mut widths = vec![0f64; paragraph_count];
            let mut texts = vec![String::new(); paragraph_count];
            for (index, (paragraph, item)) in paragraphs.iter().zip(&prepared).enumerate() {
                let Some((level, marker)) = item else {
                    continue;
                };
                texts[index] = marker.clone();
                let first = utf16[paragraph.start];
                let mut utf16_marker = vec![0; marker.len() + 1];
                let mut position = 0;
                for (byte, c) in marker.char_indices() {
                    utf16_marker[byte] = position;
                    position += c.len_utf16();
                }
                utf16_marker[marker.len()] = position;
                let marker_run = run_covering(runs, first).map(|run| {
                    let mut run = run.clone();
                    run.paragraph = None;
                    run.text_case = None;
                    run.start = 0;
                    run.end = position;
                    run
                });
                let marker_runs: &[TextRun] = match &marker_run {
                    Some(run) => std::slice::from_ref(run),
                    None => &[],
                };
                let marker_level = Some(if paragraph_rtl[index] {
                    unicode_bidi::Level::rtl()
                } else {
                    unicode_bidi::Level::ltr()
                });
                let mut glyphs = self.shape(
                    marker,
                    0,
                    size,
                    style,
                    marker_runs,
                    &utf16_marker,
                    sketch_display_fallback,
                    marker_level,
                )?;
                // Run and metric lookups answer for the item's first character.
                let last = utf16[paragraph.end];
                for glyph in &mut glyphs {
                    glyph.cluster = first;
                    glyph.cluster_end = last;
                    glyph.byte = paragraph.start;
                }
                let width = glyphs.iter().map(|glyph| glyph.advance).sum::<f64>();
                columns[*level] = columns[*level].max(width);
                widths[index] = width;
                list_glyphs[index] = glyphs;
            }
            // Numbers of one level share a column, so "9." and "10." end alike.
            for (index, item) in list_items.iter_mut().enumerate() {
                if let Some((level, _)) = &prepared[index] {
                    *item = Some(ListItem {
                        indent: LIST_LEVEL_INDENT * *level as f64 * size
                            + columns[*level]
                            + LIST_MARKER_GAP * size,
                        gap: LIST_MARKER_GAP * size,
                        marker_width: widths[index],
                        text: texts[index].clone(),
                    });
                }
            }
        }
        let nearest_point = style.line_box_baseline == "nearest-point"
            || (style.line_box_baseline == "sketch-fixed-advance" && !uniform_sketch_line_height);
        let sketch_baseline =
            if paragraphs.len() > 1 && nearest_point && style.writing_mode != "vertical" {
                let mut heights = paragraphs
                    .iter()
                    .map_while(|range| paragraph_at(range.start)?.fixed_line_height());
                heights.next().and_then(|first| {
                    let (count, minimum) =
                        heights.fold((1, first), |(count, min), h| (count + 1, min.min(h)));
                    if count < 2 {
                        return None;
                    }
                    let last = utf16[paragraphs[count - 1].end];
                    let cap_height = |font: &str, weight, size| {
                        let parsed = self.face(font, weight).ok()?;
                        let face = parsed.borrow_face();
                        let cap = capital_height(face)?;
                        Some(f64::from(cap) * size / f64::from(face.units_per_em()))
                    };
                    let mut cap = cap_height(&style.font_id, style.weight, size)?;
                    for run in runs.iter().take_while(|run| run.start < last) {
                        cap = cap.max(cap_height(
                            run.font_id.as_deref().unwrap_or(&style.font_id),
                            run.weight.unwrap_or(style.weight),
                            run.font_size.unwrap_or(size),
                        )?);
                    }
                    // Sketch anchors consecutive fixed line boxes to one baseline.
                    // The smallest box and largest cap in that range determine the
                    // whole-point space below the cap; advances keep their own
                    // line heights and paragraph gaps, including blank paragraphs.
                    let below_cap = ((minimum - cap) / 2.).floor().max(0.);
                    Some((count, first - below_cap))
                })
            } else {
                None
            };
        let paragraph_list_indents: Vec<(usize, f64)> = paragraphs
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                list_items
                    .get(i)
                    .and_then(Option::as_ref)
                    .map(|item| (p.start, item.indent))
            })
            .collect();
        for (paragraph_index, paragraph) in paragraphs.into_iter().enumerate() {
            let is_rtl = paragraph_rtl[paragraph_index];
            let para_level = Some(if is_rtl {
                unicode_bidi::Level::rtl()
            } else {
                unicode_bidi::Level::ltr()
            });
            let attributes = paragraph_at(paragraph.start);
            let mut paragraph_style;
            let style = if let Some(p) = attributes {
                p.validate()?;
                paragraph_style = style.clone();
                paragraph_style.align = p.align.clone();
                paragraph_style.paragraph_spacing = p.spacing;
                paragraph_style.paragraph_indent = p.indent;
                &paragraph_style
            } else {
                style
            };
            let list_item = list_items.get(paragraph_index).and_then(Option::as_ref);
            let list_indent = list_item.map_or(0., |item| item.indent);
            let value = &text[paragraph.clone()];
            let initial = self.shape(
                value,
                paragraph.start,
                size,
                style,
                runs,
                &utf16,
                sketch_display_fallback,
                para_level,
            )?;
            // A fallback preview may be narrower while keeping the authored
            // wrap decisions. Fit against the advances of the unscaled face.
            let mut clusters = BTreeMap::<usize, f64>::new();
            for glyph in &initial {
                *clusters.entry(glyph.byte).or_default() += glyph.wrap_advance;
            }
            let mut ranges = Vec::new();
            if let Some(maximum) = limit.filter(|_| !clusters.is_empty()) {
                let breaks: BTreeSet<_> = unicode_linebreak::linebreaks(value)
                    .map(|(p, _)| paragraph.start + p)
                    .collect();
                let entries: Vec<_> = clusters.into_iter().collect();
                let insets = [list_indent, style.paragraph_indent.max(0.)];
                let measure = |index: usize| {
                    let byte = entries[index].0;
                    let hanging = text[byte..]
                        .chars()
                        .next()
                        .is_some_and(|ch| matches!(ch, ' ' | '\t'));
                    (hanging, cluster_tracking(runs, utf16[byte], style))
                };
                let can_break = |index| {
                    let byte = entries
                        .get(index)
                        .map_or(paragraph.end, |entry: &(usize, f64)| entry.0);
                    breaks.contains(&byte)
                };
                let mut greedy = greedy_wrap_ranges(
                    &entries,
                    paragraph.clone(),
                    maximum,
                    insets,
                    &measure,
                    &can_break,
                );
                if style.wrap_style == "pretty" && style.writing_mode != "vertical" {
                    pretty_wrap::avoid_orphan(
                        text,
                        &entries,
                        &mut greedy,
                        maximum,
                        insets,
                        measure,
                        &breaks,
                    );
                }
                ranges = if style.wrap_style == "balance"
                    && style.writing_mode != "vertical"
                    && greedy.len() > 1
                {
                    // Width probes revisit the same clusters, styles and break
                    // positions. Only the floating-point width comparison varies.
                    let measurements: Vec<_> = (0..entries.len()).map(measure).collect();
                    let break_positions: Vec<_> = (0..=entries.len()).map(can_break).collect();
                    let wrap_at = |width| {
                        greedy_wrap_ranges(
                            &entries,
                            paragraph.clone(),
                            width,
                            insets,
                            |index| measurements[index],
                            |index| break_positions[index],
                        )
                    };
                    let balanced = balanced_wrap_width(&entries, maximum, greedy.len(), |width| {
                        wrap_at(width).len()
                    });
                    let balanced_ranges = if (balanced - maximum).abs() <= 1e-4 {
                        greedy.clone()
                    } else {
                        wrap_at(balanced)
                    };
                    if balanced_ranges.len() > greedy.len() {
                        greedy
                    } else {
                        balanced_ranges
                    }
                } else {
                    greedy
                };
            } else {
                ranges.push(paragraph.clone());
            }
            let mut initial = Some(initial);
            for range in ranges {
                let mut shaped = if range == paragraph {
                    initial.take().expect("whole paragraph is one line")
                } else {
                    self.shape(
                        &text[range.clone()],
                        range.start,
                        size,
                        style,
                        runs,
                        &utf16,
                        sketch_display_fallback,
                        para_level,
                    )?
                };
                if style.writing_mode == "vertical" {
                    // Conventional mixed vertical layout: CJK stays upright in
                    // its em cell; other runs rotate a quarter turn clockwise
                    // so their reading direction points down. The column
                    // width is the tallest glyph size; upright baselines sit
                    // one ascent into the column so bodies share [0..size].
                    //
                    // With wrapping engaged each filled range is one column
                    // (TextLine per column, `y` at the column top, `width`
                    // the column width) and columns advance in +x with no
                    // gap; the first column of a paragraph insets the budget
                    // like a horizontal first-line indent. Without a budget
                    // the historical paragraph stacking in +y is preserved.
                    //
                    // Boundary grid for the caret APIs: vertical lines carry
                    // the same next-cluster offsets as horizontal ones.
                    let mut boundaries: Vec<usize> = shaped.iter().map(|g| g.cluster).collect();
                    boundaries.push(utf16[range.end]);
                    boundaries.sort_unstable();
                    boundaries.dedup();
                    for glyph in &mut shaped {
                        glyph.cluster_end = boundaries[boundaries
                            .partition_point(|p| *p <= glyph.cluster)
                            .min(boundaries.len() - 1)];
                    }
                    let wrapped = limit.is_some();
                    let column = shaped.iter().map(|g| g.size).fold(0f64, f64::max);
                    let base = if wrapped {
                        if range.start == paragraph.start {
                            style.paragraph_indent.max(0.)
                        } else {
                            0.
                        }
                    } else {
                        y
                    };
                    let mut run_y = base;
                    let mut run_x = 0.;
                    let mut upright_run = None::<bool>;
                    for glyph in &mut shaped {
                        let upright = text[glyph.byte..]
                            .chars()
                            .next()
                            .is_some_and(upright_in_vertical);
                        if upright_run != Some(upright) && upright_run.is_some() {
                            // Close the rotated run: its horizontal sequence
                            // becomes downward extent.
                            run_y += run_x;
                            run_x = 0.;
                        }
                        upright_run = Some(upright);
                        if upright {
                            // Center upright glyphs inside the column `[0..column]`
                            // so fullwidth CJK stays within `[0..size]` without
                            // spilling right by a full ascender.
                            glyph.x = ((column - glyph.advance) * 0.5).max(0.);
                            glyph.y = run_y + glyph.size;
                            run_y += glyph.advance.max(0.);
                        } else {
                            glyph.x = run_x;
                            glyph.y = run_y;
                            // Map the positioned horizontal outline into the
                            // column: reading direction (+x) becomes +y and
                            // the glyph's up direction becomes +x.
                            glyph.path_transform =
                                Some(crate::math::Transform([0., 1., -1., 0., glyph.y, -glyph.x]));
                            run_x += glyph.advance.max(0.);
                        }
                    }
                    run_y += run_x;
                    if wrapped {
                        // Slide the column-local glyphs into their slot.
                        for glyph in &mut shaped {
                            glyph.x += column_x;
                            if let Some(matrix) = &mut glyph.path_transform {
                                matrix.0[4] += column_x;
                                matrix.0[5] -= column_x;
                            }
                        }
                    }
                    let height = if wrapped {
                        run_y.max(column)
                    } else {
                        (run_y - base).max(column)
                    };
                    lines.push(TextLine {
                        start: utf16[range.start],
                        end: utf16[range.end],
                        width: column,
                        y: if wrapped { 0. } else { y },
                        height,
                    });
                    if wrapped {
                        widest = widest.max(column_x + column);
                        y = y.max(height);
                        column_x += column;
                    } else {
                        widest = widest.max(column);
                        y += height;
                    }
                    glyphs.extend(shaped);
                    if glyphs.len() > 200000 || lines.len() > 100000 {
                        return Err("Text layout work budget exceeded".into());
                    }
                    continue;
                }
                let figma_auto =
                    style.line_height_auto && style.line_box_baseline == "figma-font-metrics";
                // An empty list item has no text to give its line a font
                // metric, so its marker stands in for the text of the item.
                let metrics: &[Glyph] =
                    if list_item.is_some() && shaped.is_empty() && range.start == paragraph.start {
                        &list_glyphs[paragraph_index]
                    } else {
                        &shaped
                    };
                let mut ascent = if figma_auto
                    || metrics.is_empty()
                    || attributes.is_some()
                    || (sketch_quartz_advances(style)
                        && self
                            .local
                            .sketch_system_fallbacks
                            .iter()
                            .any(|fb| fb == &style.font_id))
                {
                    0.
                } else {
                    // Seed the line box with the style font's ascent floor; a
                    // resource that vanished from the document degrades to the
                    // fonts the line actually shaped onto.
                    let face = self
                        .face(&style.font_id, style.weight)
                        .or_else(|_| self.face(&metrics[0].font_id, metrics[0].weight))?;
                    let face = face.borrow_face();
                    face.ascender() as f64 * size / face.units_per_em() as f64
                };
                let explicit_line_height = metrics.iter().any(|glyph| {
                    run_covering(runs, glyph.cluster).is_some_and(|run| run.line_height.is_some())
                });
                // Without a run override the node font size remains the line-box
                // floor, including when every glyph is smaller than that size.
                let mut height = if explicit_line_height {
                    0.
                } else {
                    style.line_height_at(size)
                };
                let mut natural = 0f64;
                // Figma centers the ascent and descent inside an explicit
                // line box. Its Auto line advance also includes the font gap.
                let explicit_figma_box = style.line_box_baseline == "figma-pixel-leading"
                    && attributes.is_none()
                    && !font_line_box;
                let line_uses_system_fallback = !self.local.sketch_system_fallbacks.is_empty()
                    && (self
                        .local
                        .sketch_system_fallbacks
                        .iter()
                        .any(|fb| fb == &style.font_id)
                        || metrics.iter().any(|g| {
                            self.local
                                .sketch_system_fallbacks
                                .iter()
                                .any(|fb| fb == &g.font_id)
                        }));
                // Sketch 2026.4.1 centers a local face's line metrics in
                // uniform custom-height boxes. Keep the legacy leading path
                // and the portable substitution metrics independent.
                let installed = if metrics.is_empty() {
                    style.font_id.starts_with(HOST_FONT_ID_PREFIX)
                } else {
                    metrics
                        .iter()
                        .all(|g| g.font_id.starts_with(HOST_FONT_ID_PREFIX))
                };
                let use_sketch_ascender = (style.line_box_baseline == "sketch-font-leading"
                    || (uniform_sketch_line_height && !line_uses_system_fallback && !installed))
                    && attributes
                        .and_then(TextParagraph::fixed_line_height)
                        .is_some();
                let use_sketch_leading =
                    style.line_box_baseline == "sketch-font-leading" && use_sketch_ascender;
                let mut leading = 0f64;
                let sketch_line_metrics = sketch_quartz_advances(style);
                let mut cached_metric_face: Option<(&str, u32, Arc<ParsedFontFace>, bool)> = None;
                for glyph in metrics {
                    let weight_bits = glyph.weight.to_bits();
                    let (face_arc, system_pingfang_ui) = match &cached_metric_face {
                        Some((id, wb, face, pf))
                            if *id == glyph.font_id.as_str() && *wb == weight_bits =>
                        {
                            (face, *pf)
                        }
                        _ => {
                            let face = self.face(&glyph.font_id, glyph.weight)?;
                            let pf = sketch_line_metrics
                                && self
                                    .local
                                    .sketch_system_fallbacks
                                    .iter()
                                    .any(|fb| fb == &glyph.font_id)
                                && self.font_is_pingfang_sc(&glyph.font_id);
                            let entry = cached_metric_face.insert((
                                glyph.font_id.as_str(),
                                weight_bits,
                                face,
                                pf,
                            ));
                            (&entry.2, entry.3)
                        }
                    };
                    let face = face_arc.borrow_face();
                    if use_sketch_leading && !system_pingfang_ui {
                        leading = leading.max(
                            f64::from(face.line_gap()) * glyph.size
                                / f64::from(face.units_per_em()),
                        );
                    }
                    let natural_ascent = if system_pingfang_ui {
                        glyph.size
                            * if glyph.size < 20. {
                                SKETCH_SYSTEM_TEXT_ASCENT
                            } else {
                                SKETCH_HAN_DISPLAY_ASCENT
                            }
                    } else {
                        f64::from(face.ascender()) * glyph.size / f64::from(face.units_per_em())
                    };
                    let character = text[glyph.byte..].chars().next();
                    let fallback_ascent = if use_sketch_ascender
                        && sketch_display_fallback
                        && matches!(
                            glyph.font_id.as_str(),
                            "default" | SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID
                        ) {
                        character.and_then(|ch| {
                            if ch.is_ascii_whitespace() {
                                Some(0.)
                            } else {
                                sketch_fallback_ascent(ch, glyph.size)
                            }
                        })
                    } else {
                        None
                    };
                    ascent = ascent.max(fallback_ascent.unwrap_or(natural_ascent));
                    let glyph_height = if explicit_line_height {
                        cluster_line_height(runs, glyph.cluster, glyph.size, style)
                    } else {
                        style.line_height_at(glyph.size)
                    };
                    height = height.max(glyph_height);
                    let font_gap = if explicit_figma_box {
                        0.
                    } else {
                        f64::from(face.line_gap())
                    };
                    let glyph_natural = if system_pingfang_ui {
                        glyph.size
                            * if glyph.size < 20. {
                                (15.46875 + 3.375) / 16.
                            } else {
                                1.
                            }
                    } else {
                        (f64::from(face.ascender()) - f64::from(face.descender()) + font_gap)
                            * glyph.size
                            / f64::from(face.units_per_em())
                    };
                    natural = natural.max(glyph_natural);
                }
                if let Some(p) = attributes {
                    if ascent == 0. && use_sketch_ascender && sketch_display_fallback {
                        ascent = size * SKETCH_SYSTEM_TEXT_ASCENT;
                    }
                    if shaped.is_empty() {
                        let face = self.face(&style.font_id, style.weight)?;
                        let face = face.borrow_face();
                        natural = (face.ascender() as f64 - face.descender() as f64
                            + face.line_gap() as f64)
                            * size
                            / face.units_per_em() as f64;
                        ascent = if use_sketch_ascender
                            && sketch_display_fallback
                            && style.font_id == "default"
                        {
                            // An empty line inherits the primary UI line metric.
                            size * SKETCH_SYSTEM_TEXT_ASCENT
                        } else {
                            f64::from(face.ascender()) * size / f64::from(face.units_per_em())
                        };
                        if use_sketch_leading {
                            leading = (f64::from(face.line_gap()) * size
                                / f64::from(face.units_per_em()))
                            .max(0.);
                        }
                    }
                    height = natural.max(p.minimum_line_height);
                    if p.maximum_line_height > 0. {
                        height = height.min(p.maximum_line_height);
                    }
                    // Center the font metrics in the constrained line box.
                    // Authored paragraphs stay unrounded. A Sketch fixed line box
                    // (equal minimum and maximum) uses the nearest document point,
                    // which is where native text-preview matrices draw the baseline.
                    if use_sketch_ascender {
                        // Sketch leaves the first baseline on the ascender
                        // as the custom line height changes. Old spacing
                        // modes additionally include the font's leading.
                        ascent = ascent.round_ties_even();
                        height += leading;
                    } else {
                        ascent += (height - natural) / 2.;
                        if let Some((_, baseline)) =
                            sketch_baseline.filter(|(count, _)| paragraph_index < *count)
                        {
                            ascent = baseline;
                        } else if (nearest_point || uniform_sketch_line_height)
                            && (p.fixed_line_height().is_some() || sketch_baseline.is_some())
                        {
                            ascent = ascent.round_ties_even();
                        }
                    }
                } else if style.line_box_baseline == "figma-pixel-leading" && natural > 0. {
                    ascent += (height - natural) / 2.;
                }
                if (font_line_box || figma_auto) && attributes.is_none() && !explicit_line_height {
                    if natural == 0. {
                        if let Ok(face) = self.face(&style.font_id, style.weight) {
                            let face = face.borrow_face();
                            let scale = size / face.units_per_em() as f64;
                            natural = (face.ascender() as f64 - face.descender() as f64
                                + face.line_gap() as f64)
                                * scale;
                            if shaped.is_empty() {
                                ascent = face.ascender() as f64 * scale;
                            }
                        }
                    }
                    if natural > 0. {
                        if figma_auto {
                            let rounded = natural.round();
                            height = if rounded > 0. { rounded } else { natural };
                            ascent += (height - natural) / 2.;
                        } else {
                            // Sketch snaps the ascender and the next line's
                            // advance independently to whole document points.
                            ascent = ascent.round_ties_even();
                            let rounded = natural.round_ties_even();
                            height = if rounded > 0. { rounded } else { natural };
                        }
                    }
                }
                if style.line_box_baseline == "figma-pixel-leading"
                    && attributes.is_none()
                    && explicit_line_height
                    && natural > 0.
                {
                    // With a common font metric, Figma advances to the next
                    // baseline using that line's authored height. Align the
                    // adjacent box edges by half the change in explicit leading.
                    if let Some((previous_height, previous_natural)) = previous_figma_line {
                        if previous_natural == natural {
                            y += (height - previous_height) / 2.;
                        }
                    }
                    previous_figma_line = Some((height, natural));
                } else {
                    previous_figma_line = None;
                }
                // Wrapped lines may end with hanging break whitespace (' ' / '\t').
                // Keep those glyphs for caret/selection but exclude them from visual
                // line width, alignment and justification so visible text aligns flush.
                let wrapped_line = range.end < paragraph.end;
                let trimmed_end = if wrapped_line {
                    let trimmed = text[range.clone()]
                        .trim_end_matches(|c| matches!(c, ' ' | '\t'))
                        .len();
                    if trimmed > 0 {
                        range.start + trimmed
                    } else {
                        range.end
                    }
                } else {
                    range.end
                };
                let is_hanging = |glyph: &Glyph| wrapped_line && glyph.byte >= trimmed_end;
                let trailing = shaped
                    .iter()
                    .filter(|g| !is_hanging(g))
                    .max_by_key(|g| g.byte)
                    .map(|glyph| cluster_tracking(runs, glyph.cluster, style))
                    .unwrap_or(0.);
                let line_width = (shaped
                    .iter()
                    .filter(|g| !is_hanging(g))
                    .map(|g| g.advance)
                    .sum::<f64>()
                    - trailing)
                    .max(0.);
                let leading_hanging_width: f64 = shaped
                    .iter()
                    .take_while(|g| is_hanging(g))
                    .map(|g| g.advance)
                    .sum();
                let baseline_y = y + ascent;
                first_baseline.get_or_insert(baseline_y);
                // Figma snaps the ink baseline in text-local points. Keep
                // fractional layout, diacritic offsets and line advances.
                let ink_y = if snap_figma_ink && attributes.is_none() {
                    baseline_y.round() - baseline_y
                } else {
                    0.
                };
                if let (true, Some(item)) = (range.start == paragraph.start, list_item) {
                    // LTR markers sit in the left gutter; RTL markers sit in the right gutter.
                    let marker_x = if is_rtl {
                        width
                            .map(|w| (w - list_indent).max(0.) + item.gap)
                            .unwrap_or(line_width + item.gap)
                    } else {
                        list_indent - item.gap - item.marker_width
                    };
                    let mut pen = marker_x;
                    for mut glyph in std::mem::take(&mut list_glyphs[paragraph_index]) {
                        glyph.x += pen;
                        glyph.y += baseline_y;
                        glyph.ink_offset.y += ink_y;
                        pen += glyph.advance;
                        list_marker_glyphs.push(glyph);
                    }
                    list_markers.push(ListMarker {
                        start: paragraph.start,
                        text: item.text.clone(),
                        x: marker_x,
                        y: baseline_y,
                    });
                }
                if output == OutlineOutput::Measurement && !shaped.is_empty() {
                    if let Some(measurement) = &mut measurement {
                        measurement.baseline_y = baseline_y;
                    } else {
                        let mut previous: Option<&Glyph> = None;
                        let cap = shaped
                            .iter()
                            .filter_map(|glyph| {
                                let duplicate = previous.replace(glyph).is_some_and(|prev| {
                                    prev.font_id == glyph.font_id
                                        && prev.weight == glyph.weight
                                        && prev.size == glyph.size
                                        && prev.vars == glyph.vars
                                });
                                if duplicate {
                                    return None;
                                }
                                let face = self
                                    .face_with(&glyph.font_id, glyph.weight, &glyph.vars)
                                    .ok()?;
                                let face = face.borrow_face();
                                Some(
                                    f64::from(capital_height(face)?) * glyph.size
                                        / f64::from(face.units_per_em()),
                                )
                            })
                            .reduce(f64::max);
                        measurement = Some(TextVerticalMeasurement {
                            cap_y: cap.map(|height| baseline_y - height),
                            baseline_y,
                        });
                    }
                }
                let available = width
                    .map(|w| (w - list_indent).max(0.))
                    .unwrap_or(line_width);
                let first_indent = if range.start == paragraph.start {
                    style.paragraph_indent
                } else {
                    0.
                };
                let rtl = is_rtl;
                let justify_target = (available - first_indent).max(0.);
                let justify_slack = if style.align == "justify" && wrapped_line {
                    (justify_target - line_width).max(0.)
                } else {
                    0.
                };
                let spaces = shaped
                    .iter()
                    .filter(|g| !is_hanging(g) && text[g.byte..].starts_with(' '))
                    .count();
                let mut space_extra = 0.;
                let mut cjk_extra = 0.;
                let mut cjk_gap_indices: BTreeSet<usize> = BTreeSet::new();
                if justify_slack > 0. {
                    if spaces > 0 {
                        space_extra = justify_slack / spaces as f64;
                    } else {
                        // Inter-character justification for CJK / ideographic scripts
                        // when a wrapped line has no expandable word spaces.
                        let mut visible_cluster_ends: Vec<(usize, bool)> = Vec::new();
                        for (idx, g) in shaped.iter().enumerate() {
                            if is_hanging(g) {
                                continue;
                            }
                            let cjk = text[g.byte..]
                                .chars()
                                .next()
                                .is_some_and(is_cjk_justifiable);
                            if let Some(last) = visible_cluster_ends
                                .last_mut()
                                .filter(|(prev_idx, _)| shaped[*prev_idx].cluster == g.cluster)
                            {
                                last.0 = idx;
                                last.1 |= cjk;
                            } else {
                                visible_cluster_ends.push((idx, cjk));
                            }
                        }
                        for pair in visible_cluster_ends.windows(2) {
                            if pair[0].1 || pair[1].1 {
                                cjk_gap_indices.insert(pair[0].0);
                            }
                        }
                        if !cjk_gap_indices.is_empty() {
                            cjk_extra = justify_slack / cjk_gap_indices.len() as f64;
                        }
                    }
                }
                let is_justified = space_extra > 0. || cjk_extra > 0.;
                let mut x = if !rtl {
                    let mut x = match style.align.as_str() {
                        "center" => (available - line_width) / 2.,
                        "end" => available - line_width,
                        _ => 0.,
                    };
                    // A list item keeps every line after its marker gutter.
                    x += list_indent;
                    x += first_indent;
                    x
                } else if width.is_none() {
                    0.
                } else {
                    // RTL start edge is the right edge of `[0..available]`; first-line
                    // indent pushes inward (leftward) rather than overflowing right.
                    match style.align.as_str() {
                        "center" => (available - first_indent - line_width) / 2.,
                        "end" => 0.,
                        "justify" if is_justified => 0.,
                        _ => available - first_indent - line_width,
                    }
                };
                x -= leading_hanging_width;
                let mut boundaries: Vec<_> = shaped.iter().map(|g| g.cluster).collect();
                boundaries.push(utf16[range.end]);
                boundaries.sort_unstable();
                boundaries.dedup();
                for (idx, glyph) in shaped.iter_mut().enumerate() {
                    glyph.cluster_end = boundaries[boundaries
                        .partition_point(|p| *p <= glyph.cluster)
                        .min(boundaries.len() - 1)];
                    let hanging = is_hanging(glyph);
                    glyph.x += x;
                    glyph.y += baseline_y;
                    glyph.ink_offset.y += ink_y;
                    x += glyph.advance;
                    if space_extra > 0. && !hanging && text[glyph.byte..].starts_with(' ') {
                        glyph.advance += space_extra;
                        x += space_extra;
                    } else if cjk_extra > 0. && cjk_gap_indices.contains(&idx) {
                        glyph.advance += cjk_extra;
                        x += cjk_extra;
                    }
                }
                lines.push(TextLine {
                    start: utf16[range.start],
                    end: utf16[range.end],
                    width: line_width,
                    y,
                    height,
                });
                // Intrinsic width reserves the same positive first-line inset
                // as wrapping. TextLine.width remains the shaped advance;
                // negative (hanging) indentation keeps its existing overflow.
                let inset = if range.start == paragraph.start {
                    style.paragraph_indent.max(0.)
                } else {
                    0.
                };
                widest = widest.max(line_width + inset + list_indent);
                y += height;
                glyphs.extend(shaped);
                if glyphs.len() > 200000 || lines.len() > 100000 {
                    return Err("Text layout work budget exceeded".into());
                }
            }
            let figma_soft_break = attributes.is_none()
                && uses_figma_line_metrics(style)
                && text[paragraph.end..].starts_with('\u{2028}');
            if paragraph.end < text.len() && !figma_soft_break {
                if limit.is_some() && style.writing_mode == "vertical" {
                    // Vertical block flow runs horizontally: paragraph gaps
                    // open between columns.
                    column_x += style.paragraph_spacing;
                } else {
                    y += style.paragraph_spacing;
                    if list_item.is_some()
                        && list_items
                            .get(paragraph_index + 1)
                            .is_some_and(Option::is_some)
                    {
                        y += style.list_spacing.unwrap_or(0.);
                    }
                }
            }
        }
        let effective_max_height =
            max_height.filter(|_| style.truncation == "ending" && style.writing_mode != "vertical");
        let effective_max_lines = style
            .max_lines
            .filter(|_| {
                style.truncation == "ending"
                    && style.writing_mode != "vertical"
                    && baseline.is_none()
            })
            .map(|lines| lines as usize);
        if effective_max_height.is_some() || effective_max_lines.is_some() {
            self.apply_ending_truncation(
                text,
                &utf16,
                size,
                style,
                runs,
                width,
                effective_max_height,
                effective_max_lines,
                &mut lines,
                &mut glyphs,
                &mut list_marker_glyphs,
                &mut list_markers,
                &paragraph_list_indents,
                &mut y,
                &mut measurement,
                sketch_display_fallback,
            )?;
        }
        let mut path = Path::default();
        let mut spans: Vec<TextSpan> = Vec::new();
        let mut total_commands = 0usize;
        let figma_decoration = uses_figma_line_metrics(style);
        let mut underline_cache: Option<(String, u32, u64, f64, f64)> = None;
        let mut outline_guard =
            if !matches!(output, OutlineOutput::None | OutlineOutput::Measurement) {
                Some(self.outlines.read().map_err(|_| "Glyph cache poisoned")?)
            } else {
                None
            };
        for glyph in glyphs
            .iter_mut()
            .chain(list_marker_glyphs.iter_mut())
            .filter(|_| !matches!(output, OutlineOutput::None | OutlineOutput::Measurement))
        {
            let run = run_covering(runs, glyph.cluster);
            let color = run.and_then(|r| r.color.clone());
            let link = run.and_then(|r| r.link.clone());
            let mut outline = Path::default();
            let outline_key =
                self.outline_key_for_id(&glyph.font_id, glyph.id, glyph.weight, &glyph.vars)?;
            let glyph_outline =
                if let Some(hit) = outline_guard.as_ref().and_then(|g| g.get(&outline_key)) {
                    hit
                } else {
                    drop(outline_guard.take());
                    let built = self.build_and_cache_outline(
                        outline_key,
                        &glyph.font_id,
                        glyph.id,
                        glyph.weight,
                        &glyph.vars,
                    )?;
                    outline_guard = Some(self.outlines.read().map_err(|_| "Glyph cache poisoned")?);
                    built
                };
            // Static faces without a `wght` axis ignore weight shaping
            // entirely; synthesize bold with the classic four-way sub-pixel
            // outline smear (QuickDraw fake bold). Advances stay shaped, so
            // layout, wrapping and exported width tables are unaffected.
            let bold = self.synthetic_bold_delta(
                glyph_outline.weight_axis,
                f32::from(glyph_outline.us_weight),
                glyph.weight,
                glyph.size,
            );
            let offsets: &[(f64, f64)] = if bold > 0. {
                &[(0., 0.), (bold, 0.), (0., bold), (bold, bold)]
            } else {
                &[(0., 0.)]
            };
            for (ox, oy) in offsets {
                let (mut place_x, mut place_y) = (glyph.x + ox, glyph.y + oy);
                if self.quantize_glyph_origins {
                    place_x = place_x.round_ties_even();
                    place_y = place_y.round_ties_even();
                }
                let mut builder = Builder {
                    path: &mut outline,
                    x: place_x,
                    y: place_y,
                    scale: glyph.size / glyph_outline.units_per_em as f64,
                };
                glyph_outline.replay(&mut builder);
            }
            if glyph.width_scale != 1.
                || glyph.height_scale != 1.
                || glyph.ink_offset != Point::default()
            {
                let (sx, sy) = (glyph.width_scale, glyph.height_scale);
                crate::text_path::transform_outline(
                    &mut outline,
                    crate::math::Transform([
                        sx,
                        0.,
                        0.,
                        sy,
                        glyph.x * (1. - sx) + glyph.ink_offset.x,
                        glyph.y * (1. - sy) + glyph.ink_offset.y,
                    ]),
                );
            }
            if run.is_some_and(|r| r.italic) && !glyph_outline.italic_face {
                // Shear the ink about the shaped baseline. Layout advances
                // and decorations still follow the original line.
                let shear = 0.2;
                crate::text_path::transform_outline(
                    &mut outline,
                    crate::math::Transform([1., 0., -shear, 1., shear * glyph.y, 0.]),
                );
            }
            for (underline, enabled) in [
                (true, run.is_some_and(|r| r.underline)),
                (false, run.is_some_and(|r| r.strikethrough)),
            ] {
                if !enabled {
                    continue;
                }
                let legacy_h = (glyph.size / 16.).max(0.5);
                let (y, h) = if underline {
                    let legacy_y = glyph.y + glyph.size * 0.1;
                    if figma_decoration && glyph.width_scale == 1. && glyph.height_scale == 1. {
                        match figma_underline_for(self, glyph, &mut underline_cache) {
                            Some((top, thickness)) => {
                                (glyph.y + glyph.ink_offset.y + top, thickness)
                            }
                            None => (legacy_y, legacy_h),
                        }
                    } else {
                        (legacy_y, legacy_h)
                    }
                } else {
                    (glyph.y - glyph.size * 0.3, legacy_h)
                };
                let x = glyph.x;
                outline.commands.extend(
                    Path::polygon(
                        &[
                            Point::new(x, y),
                            Point::new(x + glyph.advance, y),
                            Point::new(x + glyph.advance, y + h),
                            Point::new(x, y + h),
                        ],
                        true,
                    )
                    .commands,
                );
            }
            if let (Some(baseline), Some(binding)) = (&baseline, text_path) {
                let (raw_along, normal_offset, cancel_x, cancel_y) =
                    if style.writing_mode == "vertical" {
                        if glyph.path_transform.is_some() {
                            // Rotated non-CJK run in vertical mode: `glyph.y` is
                            // vertical run start and `glyph.x` advances within run.
                            (
                                glyph.y + glyph.x + glyph.advance / 2. + binding.offset,
                                binding.normal,
                                -glyph.x - glyph.advance / 2.,
                                -glyph.y,
                            )
                        } else {
                            // Upright glyph in vertical mode: `glyph.y = run_y + glyph.size`
                            // advances monotonically along the reading axis.
                            let run_y = glyph.y - glyph.size;
                            let col_normal =
                                (glyph.x - ((glyph.size - glyph.advance) * 0.5).max(0.)).max(0.);
                            (
                                run_y + glyph.advance / 2. + binding.offset,
                                binding.normal + col_normal,
                                -glyph.x - glyph.advance / 2.,
                                -glyph.y,
                            )
                        }
                    } else {
                        let line_offset = glyph.y - first_baseline.unwrap_or(glyph.y);
                        (
                            glyph.x + glyph.advance / 2. + binding.offset,
                            binding.normal + line_offset,
                            -glyph.x - glyph.advance / 2.,
                            -glyph.y,
                        )
                    };
                let along = if baseline.closed {
                    raw_along.rem_euclid(baseline.length)
                } else {
                    if raw_along < 0. || raw_along > baseline.length {
                        continue;
                    }
                    raw_along
                };
                let matrix = baseline
                    .pose(along, normal_offset)
                    .concat(crate::math::Transform([
                        1.,
                        0.,
                        0.,
                        1.,
                        cancel_x,
                        cancel_y,
                    ]));
                glyph.path_transform = Some(matrix);
                crate::text_path::transform_outline(&mut outline, matrix);
            } else if let Some(matrix) = glyph.path_transform {
                crate::text_path::transform_outline(&mut outline, matrix);
            }
            total_commands = total_commands.saturating_add(outline.commands.len());
            if output == OutlineOutput::Geometry {
                path.commands.extend(outline.commands);
            } else {
                if output != OutlineOutput::Spans && output != OutlineOutput::MotionSpans {
                    path.commands.extend(outline.commands.clone());
                }
                if let Some(span) = spans
                    .last_mut()
                    .filter(|s| s.color == color && s.link == link &&
                        (output != OutlineOutput::MotionSpans || s.motion_cluster == Some(glyph.cluster)))
                {
                    span.outline.commands.extend(outline.commands);
                } else {
                    spans.push(TextSpan {
                        path: String::new(),
                        color,
                        link,
                        outline,
                        motion_cluster: (output == OutlineOutput::MotionSpans).then_some(glyph.cluster),
                    });
                }
            }
            if total_commands > 2_000_000 {
                return Err("Text outline work budget exceeded".into());
            }
        }
        drop(outline_guard);
        Ok(TextLayout {
            spans: spans
                .into_iter()
                .map(|mut s| {
                    if output == OutlineOutput::Svg {
                        s.path = s.outline.svg_data();
                    }
                    s
                })
                .collect(),
            width: widest,
            height: y,
            lines,
            glyphs,
            bounds: if output == OutlineOutput::Svg {
                crate::bounds::path_bounds(&path, crate::math::Transform::default())
            } else {
                None
            },
            path,
            first_baseline,
            measurement,
            list_markers,
            list_marker_glyphs,
        })
    }

    /// Distance from the current pen to the glyph ink's right edge.
    fn glyph_ink_right(&self, glyph: &Glyph) -> f64 {
        let Ok(face) = self.face_with(&glyph.font_id, glyph.weight, &glyph.vars) else {
            return glyph.advance;
        };
        let face = face.borrow_face();
        let Some(bounds) = face.glyph_bounding_box(ttf_parser::GlyphId(glyph.id)) else {
            return glyph.advance;
        };
        glyph.x + f64::from(bounds.x_max) * glyph.size / f64::from(face.units_per_em())
    }

    /// Drop lines that do not fit in a fixed text box and end the last visible
    /// line with an ellipsis. The authored string stays intact; only this
    /// layout's glyphs change, so a later width edit lays the full text out again.
    #[allow(clippy::too_many_arguments)]
    fn apply_ending_truncation(
        &self,
        text: &str,
        utf16: &[usize],
        size: f64,
        style: &TextStyle,
        runs: &[TextRun],
        box_width: Option<f64>,
        max_height: Option<f64>,
        max_lines: Option<usize>,
        lines: &mut Vec<TextLine>,
        glyphs: &mut Vec<Glyph>,
        list_marker_glyphs: &mut Vec<Glyph>,
        list_markers: &mut Vec<ListMarker>,
        paragraph_list_indents: &[(usize, f64)],
        height: &mut f64,
        measurement: &mut Option<TextVerticalMeasurement>,
        sketch_display_fallback: bool,
    ) -> Result<(), String> {
        if lines.is_empty() {
            return Ok(());
        }
        const EPS: f64 = 1e-3;
        let line_cap = max_lines.unwrap_or(usize::MAX).max(1);
        // The first line stays even when its box is taller than the frame.
        // Later lines stay only when the whole line box is inside the frame
        // and within `max_lines`, so overflow lines never leave a sliver.
        let mut keep = 0usize;
        for (index, line) in lines.iter().enumerate().skip(1) {
            let fits_height = max_height.is_none_or(|limit| line.y + line.height <= limit + EPS);
            if index < line_cap && fits_height {
                keep = index;
            } else {
                break;
            }
        }
        // A single unbreakable word can overflow a fixed-width line without
        // producing a second wrapped line. Ending truncation still has to cut
        // it and add the ellipsis, exactly like a hidden later line.
        let single_line_overflow = lines.len() == keep + 1
            && box_width.is_some_and(|width| lines[keep].width > width + EPS);
        if !single_line_overflow && lines.len() <= keep + 1 {
            return Ok(());
        }
        let hidden = single_line_overflow
            || lines
                .iter()
                .skip(keep + 1)
                .any(|line| line.end > line.start)
            || lines.len() > keep + 2;
        glyphs.retain(|glyph| {
            lines
                .iter()
                .take(keep + 1)
                .any(|line| line.start <= glyph.cluster && glyph.cluster < line.end)
        });
        lines.truncate(keep + 1);
        let marker_limit = lines[keep].y + lines[keep].height;
        list_markers.retain(|marker| marker.y <= marker_limit + EPS);
        list_marker_glyphs.retain(|glyph| glyph.y <= marker_limit + EPS);
        if !hidden {
            *height = marker_limit;
            return Ok(());
        }
        let line_start = lines[keep].start;
        let line_end = lines[keep].end;
        let split = glyphs
            .iter()
            .position(|glyph| line_start <= glyph.cluster && glyph.cluster < line_end)
            .unwrap_or(glyphs.len());
        let line_glyphs = glyphs.split_off(split);
        let baseline_y = line_glyphs.first().map(|glyph| glyph.y).unwrap_or_else(|| {
            let prev_offset = keep
                .checked_sub(1)
                .and_then(|prev| glyphs.last().map(|glyph| (glyph.y - lines[prev].y).max(0.)))
                .unwrap_or(size * 0.8);
            lines[keep].y + prev_offset
        });
        let origin = line_glyphs.first().map(|glyph| glyph.x).unwrap_or(0.);
        let ink_y = line_glyphs
            .first()
            .map(|glyph| glyph.ink_offset.y)
            .unwrap_or(0.);
        let start_byte = utf16
            .iter()
            .position(|&index| index == line_start)
            .unwrap_or(0);
        let paragraph_start = text[..start_byte]
            .rfind(['\n', '\r', '\u{2028}', '\u{2029}'])
            .map(|offset| {
                let ch = text[offset..].chars().next().unwrap();
                offset + ch.len_utf8()
            })
            .unwrap_or(0);
        let paragraph_end = text[start_byte..]
            .find(['\n', '\r', '\u{2028}', '\u{2029}'])
            .map(|offset| start_byte + offset)
            .unwrap_or(text.len());
        let paragraph_rtl = match style.direction.as_str() {
            "rtl" => true,
            "ltr" => false,
            _ => unicode_bidi::BidiInfo::new(&text[paragraph_start..paragraph_end], None)
                .paragraphs
                .first()
                .is_some_and(|p| p.level.is_rtl()),
        };
        let para_level = Some(if paragraph_rtl {
            unicode_bidi::Level::rtl()
        } else {
            unicode_bidi::Level::ltr()
        });
        let list_indent = paragraph_list_indents
            .iter()
            .find(|(p_start, _)| *p_start == paragraph_start)
            .map_or(0., |(_, indent)| *indent);
        let first_indent = if start_byte == paragraph_start {
            run_covering(runs, utf16[paragraph_start])
                .and_then(|run| run.paragraph.as_ref())
                .map_or(style.paragraph_indent, |p| p.indent)
        } else {
            0.
        };
        let line_align = run_covering(runs, utf16[paragraph_start])
            .and_then(|run| run.paragraph.as_ref())
            .map_or(style.align.as_str(), |p| p.align.as_str());
        // The greedy break can stop before the box is full. Ending truncation
        // keeps filling that last visible line until the ellipsis no longer fits.
        let mut shaped = self.shape(
            &text[start_byte..paragraph_end],
            start_byte,
            size,
            style,
            runs,
            utf16,
            sketch_display_fallback,
            para_level,
        )?;
        let mut boundaries: Vec<usize> = shaped.iter().map(|glyph| glyph.cluster).collect();
        boundaries.push(utf16[paragraph_end]);
        boundaries.sort_unstable();
        boundaries.dedup();
        for glyph in &mut shaped {
            glyph.cluster_end = boundaries[boundaries
                .partition_point(|point| *point <= glyph.cluster)
                .min(boundaries.len() - 1)];
        }
        let available_box = box_width.map(|w| (w - list_indent).max(0.));
        let budget = match box_width {
            Some(width) if !paragraph_rtl && line_align == "start" => (width - origin).max(0.),
            Some(width) if paragraph_rtl => (width - list_indent - first_indent.max(0.)).max(0.),
            Some(width) => (width - list_indent).max(0.),
            None => f64::MAX / 4.,
        };
        let sample = if paragraph_rtl {
            shaped.iter().min_by_key(|glyph| glyph.cluster)
        } else {
            shaped.first()
        };
        let mut ellipsis_style = style.clone();
        let ellipsis_size = sample.map(|glyph| glyph.size).unwrap_or(size);
        if let Some(glyph) = sample {
            ellipsis_style.font_id.clone_from(&glyph.font_id);
            ellipsis_style.weight = glyph.weight;
            ellipsis_style.letter_spacing = cluster_tracking(runs, glyph.cluster, style);
        }
        let ellipsis_text = "…";
        let mut ellipsis_utf16 = vec![0; ellipsis_text.len() + 1];
        let mut position = 0usize;
        for (byte, ch) in ellipsis_text.char_indices() {
            ellipsis_utf16[byte] = position;
            position += ch.len_utf16();
        }
        ellipsis_utf16[ellipsis_text.len()] = position;
        let mut ellipsis_glyphs = self.shape(
            ellipsis_text,
            0,
            ellipsis_size,
            &ellipsis_style,
            &[],
            &ellipsis_utf16,
            sketch_display_fallback,
            para_level,
        )?;
        // The ellipsis may hang its right side bearing. Figma's fixed box keeps
        // the visible dots inside the width and still fits the last letter.
        let ellipsis_ink = {
            let mut pen: f64 = 0.;
            let mut right: f64 = 0.;
            for glyph in &ellipsis_glyphs {
                right = right.max(pen + self.glyph_ink_right(glyph));
                pen += glyph.advance;
            }
            if right > 0. { right } else { pen }
        };
        let ellipsis_advance = ellipsis_glyphs
            .iter()
            .map(|glyph| glyph.advance)
            .sum::<f64>();
        if paragraph_rtl {
            // Keep the longest logical prefix of the RTL line that fits with the
            // ellipsis, then re-shape that prefix so Arabic contextual forms and
            // bidi visual ordering are exact, placing the ellipsis on the visual left.
            let mut logical_clusters = BTreeMap::<usize, f64>::new();
            for glyph in &shaped {
                *logical_clusters.entry(glyph.byte).or_default() += glyph.advance;
            }
            let logical_entries: Vec<(usize, f64)> = logical_clusters.into_iter().collect();
            let mut keep_count = 0usize;
            let mut acc = 0.;
            for &(_, adv) in &logical_entries {
                if acc + adv + ellipsis_ink > budget + EPS {
                    break;
                }
                acc += adv;
                keep_count += 1;
            }
            let trim_trailing_ws = |mut count: usize| -> usize {
                while count > 0 {
                    let byte = logical_entries[count - 1].0;
                    if text
                        .get(byte..)
                        .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
                    {
                        count -= 1;
                    } else {
                        break;
                    }
                }
                count
            };
            keep_count = trim_trailing_ws(keep_count);
            let mut cut_byte = logical_entries
                .get(keep_count)
                .map_or(paragraph_end, |&(byte, _)| byte);
            let mut kept = if cut_byte > start_byte {
                self.shape(
                    &text[start_byte..cut_byte],
                    start_byte,
                    size,
                    style,
                    runs,
                    utf16,
                    sketch_display_fallback,
                    para_level,
                )?
            } else {
                Vec::new()
            };
            loop {
                let span: f64 = kept.iter().map(|g| g.advance).sum();
                if keep_count == 0 || span + ellipsis_ink <= budget + EPS {
                    break;
                }
                keep_count = trim_trailing_ws(keep_count - 1);
                cut_byte = logical_entries
                    .get(keep_count)
                    .map_or(paragraph_end, |&(byte, _)| byte);
                kept = if cut_byte > start_byte {
                    self.shape(
                        &text[start_byte..cut_byte],
                        start_byte,
                        size,
                        style,
                        runs,
                        utf16,
                        sketch_display_fallback,
                        para_level,
                    )?
                } else {
                    Vec::new()
                };
            }
            let mut kept_bounds: Vec<usize> = kept.iter().map(|g| g.cluster).collect();
            kept_bounds.push(utf16[cut_byte]);
            kept_bounds.sort_unstable();
            kept_bounds.dedup();
            for glyph in &mut kept {
                glyph.cluster_end = kept_bounds[kept_bounds
                    .partition_point(|point| *point <= glyph.cluster)
                    .min(kept_bounds.len() - 1)];
            }
            let kept_span: f64 = kept.iter().map(|g| g.advance).sum();
            let new_span = kept_span + ellipsis_advance;
            let start_x = match available_box {
                Some(avail) => match line_align {
                    "center" => (avail - first_indent - new_span) / 2.,
                    "end" => 0.,
                    _ => avail - first_indent - new_span,
                },
                None => origin,
            };
            let (cluster, cluster_end) = kept
                .iter()
                .max_by_key(|g| g.cluster)
                .map(|g| (g.cluster, g.cluster_end))
                .unwrap_or((line_start, line_start));
            let mut pen = start_x;
            for glyph in &mut ellipsis_glyphs {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.cluster = cluster;
                glyph.cluster_end = cluster_end;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset == Point::default() {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            for glyph in &mut kept {
                let local_x = glyph.x;
                let local_y = glyph.y;
                glyph.x = pen + local_x;
                glyph.y = baseline_y + local_y;
                if glyph.ink_offset.y == 0. {
                    glyph.ink_offset.y = ink_y;
                }
                pen += glyph.advance;
            }
            lines[keep].end = utf16[cut_byte];
            lines[keep].width = new_span.max(0.);
            glyphs.extend(ellipsis_glyphs);
            glyphs.extend(kept);
            *height = lines[keep].y + lines[keep].height;
            if let Some(measurement) = measurement {
                if measurement.baseline_y > baseline_y {
                    measurement.baseline_y = baseline_y;
                }
            }
            return Ok(());
        }
        let mut keep_glyphs = 0usize;
        let mut index = 0usize;
        let mut acc = 0.;
        while index < shaped.len() {
            let cluster = shaped[index].cluster;
            let mut next = index;
            let mut cluster_advance = 0.;
            while next < shaped.len() && shaped[next].cluster == cluster {
                cluster_advance += shaped[next].advance;
                next += 1;
            }
            if acc + cluster_advance + ellipsis_ink > budget + EPS {
                break;
            }
            acc += cluster_advance;
            keep_glyphs = next;
            index = next;
        }
        while keep_glyphs > 0 {
            let cluster = shaped[keep_glyphs - 1].cluster;
            let start = shaped[..keep_glyphs]
                .iter()
                .position(|glyph| glyph.cluster == cluster)
                .unwrap_or(0);
            let whitespace = shaped[start..keep_glyphs].iter().all(|glyph| {
                text.get(glyph.byte..)
                    .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('\t'))
            });
            if !whitespace {
                break;
            }
            keep_glyphs = start;
        }
        let kept_span = shaped[..keep_glyphs]
            .iter()
            .map(|glyph| glyph.advance)
            .sum::<f64>();
        let new_span = kept_span + ellipsis_advance;
        let start_x = match line_align {
            "center" => available_box
                .map(|avail| list_indent + (avail - new_span) / 2.)
                .unwrap_or(origin),
            "end" => available_box
                .map(|avail| list_indent + avail - new_span)
                .unwrap_or(origin),
            _ => origin,
        };
        let mut pen = start_x;
        for glyph in &mut shaped[..keep_glyphs] {
            let local_x = glyph.x;
            let local_y = glyph.y;
            glyph.x = pen + local_x;
            glyph.y = baseline_y + local_y;
            if glyph.ink_offset.y == 0. {
                glyph.ink_offset.y = ink_y;
            }
            pen += glyph.advance;
        }
        let (cluster, cluster_end) = if keep_glyphs > 0 {
            let glyph = &shaped[keep_glyphs - 1];
            (glyph.cluster, glyph.cluster_end)
        } else {
            (line_start, line_start)
        };
        for glyph in &mut ellipsis_glyphs {
            let local_x = glyph.x;
            let local_y = glyph.y;
            glyph.cluster = cluster;
            glyph.cluster_end = cluster_end;
            glyph.x = pen + local_x;
            glyph.y = baseline_y + local_y;
            if glyph.ink_offset == Point::default() {
                glyph.ink_offset.y = ink_y;
            }
            pen += glyph.advance;
        }
        lines[keep].end = if keep_glyphs < shaped.len() {
            shaped[keep_glyphs].cluster
        } else {
            utf16[paragraph_end]
        };
        lines[keep].width = new_span.max(0.);
        shaped.truncate(keep_glyphs);
        glyphs.extend(shaped);
        glyphs.extend(ellipsis_glyphs);
        *height = lines[keep].y + lines[keep].height;
        if let Some(measurement) = measurement {
            if measurement.baseline_y > baseline_y {
                measurement.baseline_y = baseline_y;
            }
        }
        Ok(())
    }
}
/// Visual cluster span on one horizontal line for direction-aware caret and hit-testing.
#[derive(Clone, Copy)]
struct CaretCluster {
    cluster: usize,
    cluster_end: usize,
    rtl: bool,
    left: f64,
    right: f64,
}
impl CaretCluster {
    fn leading_x(self) -> f64 {
        if self.rtl { self.right } else { self.left }
    }
    fn trailing_x(self) -> f64 {
        if self.rtl { self.left } else { self.right }
    }
}
fn line_caret_clusters(glyphs: &[&Glyph]) -> Vec<CaretCluster> {
    let mut clusters: Vec<CaretCluster> = Vec::new();
    for glyph in glyphs {
        if let Some(last) = clusters.last_mut().filter(|c| {
            c.cluster == glyph.cluster && c.cluster_end == glyph.cluster_end && c.rtl == glyph.rtl
        }) {
            last.left = last.left.min(glyph.x);
            last.right = last.right.max(glyph.x + glyph.advance);
        } else {
            let left = glyph.x;
            let right = glyph.x + glyph.advance;
            clusters.push(CaretCluster {
                cluster: glyph.cluster,
                cluster_end: glyph.cluster_end,
                rtl: glyph.rtl,
                left: left.min(right),
                right: left.max(right),
            });
        }
    }
    clusters
}
/// Ideographic / CJK scripts eligible for inter-character justification when a
/// wrapped line has no expandable word spaces.
fn is_cjk_justifiable(c: char) -> bool {
    upright_in_vertical(c) || matches!(c as u32, 0x20000..=0x323AF)
}
/// Whether vertical wrapping engages for a node: mirrors the `layout`
/// budget predicate (wrap requested, no text path, a positive finite height
/// acting as the column-height budget).
fn vertical_wrap_engaged(style: &TextStyle, node: &Node) -> bool {
    style.writing_mode == "vertical"
        && style.wrap
        && node.text_path.is_none()
        && node.height.is_finite()
        && node.height > 0.
}
/// Flow-direction position of a glyph's leading boundary in vertical
/// writing: upright glyphs measure from the top of their em cell, rotated
/// runs from the run's shared top.
fn flow_start(glyph: &Glyph) -> f64 {
    if glyph.path_transform.is_some() {
        glyph.y
    } else {
        glyph.y - glyph.size
    }
}
/// Flow-direction position after a glyph's advance.
fn flow_end(glyph: &Glyph) -> f64 {
    if glyph.path_transform.is_some() {
        glyph.y + glyph.advance
    } else {
        glyph.y - glyph.size + glyph.advance
    }
}
/// Scripts and punctuation that stay upright in vertical writing; everything
/// else rotates. Ranges follow the conventional CJK vertical repertoire.
fn upright_in_vertical(c: char) -> bool {
    matches!(c as u32,
        0x2E80..=0x303F          // CJK radicals, CJK punctuation
        | 0x3041..=0x30FF        // kana
        | 0x31F0..=0x31FF        // kana supplements
        | 0x3400..=0x4DBF        // CJK ext A
        | 0x4E00..=0x9FFF        // CJK unified
        | 0xF900..=0xFAFF        // CJK compat
        | 0x1100..=0x11FF        // Hangul jamo
        | 0x3130..=0x318F        // Hangul compat jamo
        | 0xA960..=0xA97F        // Hangul ext A
        | 0xAC00..=0xD7A3        // Hangul syllables
        | 0xFF00..=0xFF60        // fullwidth forms
        | 0x2018 | 0x2019 | 0x201C | 0x201D
        | 0x2025 | 0x2026        // ellipses
    )
}
fn check_font(data: &[u8]) -> Result<(), String> {
    if data.len() > 32 * 1024 * 1024 || ttf_parser::Face::parse(data, 0).is_err() {
        Err("Unsupported or oversized font".into())
    } else {
        Ok(())
    }
}
struct Builder<'a> {
    path: &'a mut Path,
    x: f64,
    y: f64,
    scale: f64,
}
impl Builder<'_> {
    fn p(&self, x: f32, y: f32) -> Point {
        Point::new(
            self.x + x as f64 * self.scale,
            self.y - y as f64 * self.scale,
        )
    }
}
impl ttf_parser::OutlineBuilder for Builder<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.path.commands.push(Command::Move(self.p(x, y)));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.path.commands.push(Command::Line(self.p(x, y)));
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.path
            .commands
            .push(Command::Quad(self.p(x1, y1), self.p(x, y)));
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.path
            .commands
            .push(Command::Cubic(self.p(x1, y1), self.p(x2, y2), self.p(x, y)));
    }
    fn close(&mut self) {
        self.path.commands.push(Command::Close);
    }
}

impl TextMetrics for Fonts {
    fn measure_text(&self, node: &Node, width: Option<f64>) -> Result<TextSize, String> {
        let layout = self.node_measure(node, width)?;
        Ok(TextSize {
            width: layout.width,
            height: layout.height,
        })
    }
    fn first_text_baseline(&self, node: &Node) -> Result<Option<f64>, String> {
        Fonts::first_text_baseline(self, node)
    }
    fn text_outline(&self, node: &Node) -> Result<Arc<Path>, String> {
        self.node_path_shared(node)
    }
    fn with_resources(&self, resources: &BTreeMap<String, FontResource>) -> Result<Self, String> {
        Fonts::with_resources(self, resources)
    }
    fn from_resources(resources: &BTreeMap<String, FontResource>) -> Result<Self, String> {
        Fonts::new().with_resources(resources)
    }
}

#[cfg(test)]
#[path = "font/tests.rs"]
mod font_tests;
