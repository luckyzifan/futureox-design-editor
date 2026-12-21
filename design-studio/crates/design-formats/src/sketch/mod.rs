//! Lossless Sketch archive, editable source model and session history.
pub mod archive;
#[cfg(feature = "sketch-legacy-plist")]
pub mod archived_text;
#[cfg(not(feature = "sketch-legacy-plist"))]
pub mod archived_text {
    use serde_json::Value;
    pub fn legacy_archive(v: &Value) -> Option<Result<&str, &'static str>> {
        v.get("_archive")
            .map(|_| Err("legacy Sketch binary plist support is disabled in this kernel build"))
    }
    pub fn decode(_: &str) -> Result<Value, &'static str> {
        Err("legacy Sketch binary plist support is disabled in this kernel build")
    }
    pub fn decode_bytes(_: &[u8]) -> Result<Value, &'static str> {
        Err("legacy Sketch binary plist support is disabled in this kernel build")
    }
}
#[cfg(feature = "sketch-legacy-plist")]
pub mod legacy_sqlite;
#[cfg(not(feature = "sketch-legacy-plist"))]
pub mod legacy_sqlite {
    use std::collections::BTreeMap;
    pub fn is_sqlite_header(bytes: &[u8]) -> bool {
        bytes.starts_with(b"SQLite format 3\0")
    }
    pub fn has_sketch_payload(_: &[u8]) -> bool {
        false
    }
    pub fn read_sqlite_sketch(_: &[u8]) -> crate::sketch::Result<BTreeMap<String, Vec<u8>>> {
        Err(crate::sketch::Error::Unsupported(
            "legacy SQLite Sketch archives are disabled in this kernel build".into(),
        ))
    }
}
mod curve;
mod model;
mod raw_json;
mod resize;
mod session;

pub use curve::path_field;
pub use curve::{CurveContour, CurvePoint, PathSink, Point};
pub use model::{
    Document, Layer, LayerKind, NativePage, PinConstraints, TextOverrideTarget, TextOverrideValue,
};
pub use resize::{Frame, Size};
pub use resize::{axis as resize_legacy_axis, pin_axis, pin_flexible_edge};
pub use session::{
    Applied, CommandEnvelope, HistoryStatus, MAX_HISTORY_BYTES, MAX_HISTORY_ENTRIES,
    max_history_bytes, max_history_entries, Owner, Session, SketchCommand,
};

use serde_json::Value;

pub fn uses_legacy_transparent_artboards(meta: &Value) -> bool {
    if !matches!(
        meta.get("app").and_then(Value::as_str),
        Some("com.bohemiancoding.sketch3" | "com.bohemiancoding.sketchtool")
    ) || !meta
        .get("version")
        .and_then(Value::as_u64)
        .is_some_and(|version| version > 0)
    {
        return false;
    }
    let Some(version) = meta.get("appVersion").and_then(Value::as_str) else {
        return false;
    };
    let mut parts = version.split('.');
    let is_number = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    // Sketch 101.9 was the last release before Athens 2025.1, which migrates
    // legacy artboards into frames when opening a document.
    parts
        .next()
        .filter(|part| is_number(part))
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| (1..=101).contains(&major))
        && parts.all(is_number)
}

/// A nested artboard sits on default white while its background switch is
/// off, whatever colour the archive carries and in every document version.
/// The archived colour is used only with the switch on. Top-level artboards
/// keep their authored/legacy transparency.
pub fn implicit_white_artboard_background(layer: &Value, inside_artboard: bool) -> bool {
    inside_artboard
        && !matches!(layer.get("hasBackgroundColor"), Some(Value::Bool(true)))
        && layer.get("hasBackgroundColor").and_then(Value::as_u64) != Some(1)
        && !layer
            .pointer("/userInfo/com.futureox.design-kernel")
            .is_some_and(Value::is_object)
}

/// Legacy archive-session protocol discriminator; not an application kernel.
pub const KERNEL_ID: &str = "sketch";
pub const DOCUMENT_SCHEMA: &str = "sketch-native-v1";
pub const CAPABILITIES: &[&str] = &[
    "native-archive-read-write",
    "layer-name-edit",
    "symbol-text-override",
    "normalized-bezier-path",
    "legacy-parent-resize-proposal",
    "legacy-direct-child-resize",
    "session-undo-redo",
    "native-leaf-frame-edit",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Archive(String),
    Limit(&'static str),
    Invalid(String),
    Unsupported(String),
    Ambiguous(String),
    Missing(String),
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Sketch archive: {self:?}")
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
