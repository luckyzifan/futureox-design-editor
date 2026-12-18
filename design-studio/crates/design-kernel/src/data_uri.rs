//! Shared base64 data-URI parsing/encoding for interchange and export paths.

use base64::{Engine as _, engine::general_purpose::STANDARD};

/// Decode a `data:<mime>[,;...],<base64>` URI, trimming surrounding payload
/// whitespace. Missing `data:`/comma or invalid base64 returns `None`.
pub(crate) fn decode_base64(uri: &str) -> Option<(String, Vec<u8>)> {
    let payload = uri.strip_prefix("data:")?;
    let (meta, data64) = payload.split_once(',')?;
    let mime = meta.split(';').next().unwrap_or("image/png").to_string();
    let bytes = STANDARD.decode(data64.trim()).ok()?;
    Some((mime, bytes))
}

/// Decode a base64 payload already split from its data-URI prefix.
pub(crate) fn decode_base64_payload(payload: &str) -> Result<Vec<u8>, base64::DecodeError> {
    STANDARD.decode(payload.trim())
}

/// Build a canonical base64 data URI for `bytes`.
pub(crate) fn encode_base64(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}
