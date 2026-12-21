//! Bidirectional mapping between scene blend names and FIG wire enum names.
use serde_json::Value;

/// Decode a FIG wire blend name to the internal hyphenated scene name.
/// `UNSET` is the authored normal mode; unknown names still flow through so
/// callers can validate or report them.
pub(super) fn decode_blend_mode(mode: &str) -> String {
    if mode == "UNSET" {
        "normal".into()
    } else {
        mode.to_ascii_lowercase().replace('_', "-")
    }
}

/// Decode an authored paint/change blend mode, defaulting absent or unknown
/// wire values to `normal`.
pub(super) fn blend_name(value: &Value) -> String {
    let mapped = decode_blend_mode(value.as_str().unwrap_or("PASS_THROUGH"));
    if mapped == "pass-through" || crate::blend::valid_mode(&mapped) {
        mapped
    } else {
        "normal".into()
    }
}

/// Encode an internal scene blend name as the FIG wire enum string.
pub(super) fn blend_enum(mode: &str) -> &'static str {
    match mode {
        "pass-through" => "PASS_THROUGH",
        "darken" => "DARKEN",
        "multiply" => "MULTIPLY",
        "color-burn" => "COLOR_BURN",
        "linear-burn" => "LINEAR_BURN",
        "lighten" => "LIGHTEN",
        "screen" => "SCREEN",
        "color-dodge" => "COLOR_DODGE",
        "linear-dodge" => "LINEAR_DODGE",
        "plus-lighter" => "PLUS_LIGHTER",
        "plus-darker" => "PLUS_DARKER",
        "overlay" => "OVERLAY",
        "soft-light" => "SOFT_LIGHT",
        "hard-light" => "HARD_LIGHT",
        "difference" => "DIFFERENCE",
        "exclusion" => "EXCLUSION",
        "hue" => "HUE",
        "saturation" => "SATURATION",
        "color" => "COLOR",
        "luminosity" => "LUMINOSITY",
        _ => "NORMAL",
    }
}
