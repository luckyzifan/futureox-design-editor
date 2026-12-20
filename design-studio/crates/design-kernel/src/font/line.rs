use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextLine {
    pub start: usize,
    pub end: usize,
    pub width: f64,
    pub y: f64,
    pub height: f64,
    /// Horizontal layout's inline origin, not inferred from glyph bearings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inline_start: Option<f64>,
    /// Distance upward from the bottom of the line box to its baseline.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline_offset: Option<f64>,
}
