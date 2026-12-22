//! Bundled monochrome emoji fallback (Noto Emoji, SIL OFL 1.1).
//!
//! Offline Linux hosts may not install Noto Color Emoji, or the installed
//! COLRv1/CBDT face may exceed the bounded host-font budget. This always
//! available outline face joins the shaping fallback chain after host platform
//! families and before the default CJK face, so emoji clusters keep a real
//! glyph on native CPU, WASM and rotated text paths without altering authored
//! document text or font resources.
use super::{FontData, Fonts, is_default_emoji_presentation};
use std::sync::{Arc, OnceLock};

pub(super) const BUILTIN_EMOJI_ID: &str = "\0builtin:noto-emoji";
const BUILTIN_EMOJI_BYTES: &[u8] = include_bytes!("assets/NotoEmoji-Variable.ttf");
static BUILTIN_EMOJI_FACE: OnceLock<FontData> = OnceLock::new();

/// One immutable face shared by every Fonts clone and preparation lane.
pub(super) fn emoji_fallback_face() -> &'static FontData {
    BUILTIN_EMOJI_FACE.get_or_init(|| {
        let bytes = Arc::new(BUILTIN_EMOJI_BYTES.to_vec());
        let digest = futureox_design_native_accel::sha256_digest(bytes.as_slice());
        FontData::new(bytes, digest, 0, None)
    })
}

/// Only route clusters that actually request emoji presentation to the bundled
/// pictographic face. Ordinary symbols, digits and punctuation keep their
/// existing primary/platform/default selection order.
pub(super) fn cluster_requests_emoji_fallback(cluster: &str) -> bool {
    cluster.contains('\u{fe0f}')
        || cluster.contains('\u{20e3}')
        || cluster
            .chars()
            .any(|c| (0x1f000..=0x1faff).contains(&(c as u32)) || is_default_emoji_presentation(c))
}

impl Fonts {
    pub(crate) fn has_builtin_emoji_fallback(&self) -> bool {
        true
    }
}
