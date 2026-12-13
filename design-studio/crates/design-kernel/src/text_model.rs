//! Document-level text model: the authored text types embedded in the scene,
//! their admission/validation, and the text-measurement seam consumed by layout
//! and spatial projection. Kept below the font engine so the document model
//! never depends on shaping internals; the engine implements `TextMetrics`.
use crate::path::Path;
use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr as _;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TextStyle {
    #[serde(skip_serializing_if = "is_top")]
    pub vertical_align: String,
    #[serde(skip_serializing_if = "TextCase::is_original")]
    pub text_case: TextCase,
    pub paragraph_spacing: f64,
    pub paragraph_indent: f64,
    pub font_id: String,
    pub fallbacks: Vec<String>,
    pub weight: f32,
    pub line_height: f64,
    /// An explicitly fixed line height remains in pixels when the font size changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height_pixels: Option<f64>,
    /// Empty keeps the historical unrounded half-leading baseline. `nearest-point`
    /// is the Sketch fixed line box used by native text-preview matrices.
    /// `sketch-font-leading` uses the font ascender and includes font leading
    /// in the advance for the original Sketch spacing modes 0 and 1.
    /// `sketch-fixed-advance` uses the ascender with an exact line advance.
    /// `figma-pixel-leading` centers the font metrics in an explicit FIG
    /// pixel line box, using the existing fractional baseline.
    /// `figma-font-metrics` keeps the intrinsic line advance of FIG Auto.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub line_box_baseline: String,
    /// Automatic line boxes use the selected font's line metrics.
    /// Sketch uses its original 1.35 sentinel for a default line box.
    #[serde(default, skip_serializing_if = "is_false")]
    pub line_height_auto: bool,
    pub letter_spacing: f64,
    pub wrap: bool,
    /// Empty and `auto` keep greedy wrapping. `pretty` avoids a lone final
    /// word when it fits. `balance` evens line lengths
    /// the way Figma Wrap → Balance does, without changing the line count.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub wrap_style: String,
    /// Empty and `none` paint every wrapped line. `ending` keeps the authored
    /// string and draws a trailing ellipsis once a fixed box cannot show it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub truncation: String,
    /// Optional line-count cap when `truncation == "ending"` (`1..=10000`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_lines: Option<u32>,
    pub align: String,
    pub direction: String,
    /// OpenType feature toggles in harfbuzz syntax ("liga", "-liga", "kern",
    /// "ss01"), applied while shaping. The default empty list keeps the
    /// font's own defaults, matching historical output bit-for-bit.
    pub features: Vec<String>,
    /// Variation-axis values beyond the reserved `wght` (which follows
    /// `weight`). Example: [{"tag":"wdth","value":75}].
    pub variations: Vec<TextVariation>,
    /// "horizontal" (default) or "vertical". Vertical stacks CJK upright and
    /// rotates non-CJK runs a quarter turn clockwise, the conventional CJK
    /// mixed layout; wrapping stays horizontal-only.
    pub writing_mode: String,
    /// Empty means this layer is not a list. `bullet` and `ordered` are the
    /// Figma list styles. Paragraphs can override this.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list: String,
    /// Explicit indent level, 0 through 4. Absent inherits the first level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_level: Option<u8>,
    /// FIG-authored list spacing. Plain paragraph layout uses paragraph_spacing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_spacing: Option<f64>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TextCase {
    #[default]
    Original,
    Upper,
    Lower,
    /// kiwi `TextCase` ordinal 3 — uppercase the first cased letter of each
    /// word, lowercase the rest (display layer in `text_case.rs`).
    Title,
    /// kiwi ordinal 4 — OpenType `smcp` small caps. The display layer keeps
    /// the authored string until the font shaper applies the feature; the
    /// value round-trips through import/export unchanged.
    SmallCaps,
    /// kiwi ordinal 5 — OpenType `smcp`+`c2sc` forced small caps (uppercase
    /// letters are also replaced).
    SmallCapsForced,
}
impl TextCase {
    fn is_original(&self) -> bool {
        *self == Self::Original
    }
}
/// One named variation-axis coordinate on a variable font.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextVariation {
    pub tag: String,
    pub value: f64,
}
fn is_top(s: &str) -> bool {
    s == "top"
}
fn is_false(value: &bool) -> bool {
    !*value
}
fn valid_list(list: &str, level: Option<u8>, allow_none: bool) -> bool {
    let known = matches!(list, "" | "bullet" | "ordered") || (allow_none && list == "none");
    known
        && match (list, level) {
            ("", None) | ("none", None) => true,
            ("bullet" | "ordered", None | Some(0..=4)) => true,
            _ => false,
        }
}
impl Default for TextStyle {
    fn default() -> Self {
        Self {
            vertical_align: "top".into(),
            text_case: TextCase::Original,
            paragraph_spacing: 0.,
            paragraph_indent: 0.,
            font_id: "default".into(),
            fallbacks: vec![],
            weight: 400.,
            line_height: 1.35,
            line_height_pixels: None,
            line_box_baseline: String::new(),
            line_height_auto: false,
            letter_spacing: 0.,
            wrap: false,
            wrap_style: String::new(),
            truncation: String::new(),
            max_lines: None,
            align: "start".into(),
            direction: "auto".into(),
            features: vec![],
            variations: vec![],
            writing_mode: "horizontal".into(),
            list: String::new(),
            list_level: None,
            list_spacing: None,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct TextParagraph {
    pub align: String,
    /// Absolute document units; zero means unconstrained font-based height.
    pub minimum_line_height: f64,
    pub maximum_line_height: f64,
    pub spacing: f64,
    pub indent: f64,
    /// `none` clears an inherited layer list. Empty inherits it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_level: Option<u8>,
}
impl Default for TextParagraph {
    fn default() -> Self {
        Self {
            align: "start".into(),
            minimum_line_height: 0.,
            maximum_line_height: 0.,
            spacing: 0.,
            indent: 0.,
            list: String::new(),
            list_level: None,
        }
    }
}
impl TextParagraph {
    pub fn fixed_line_height(&self) -> Option<f64> {
        (self.minimum_line_height > 0.
            && (self.minimum_line_height - self.maximum_line_height).abs() <= 1e-9)
            .then_some(self.minimum_line_height)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !["start", "center", "end", "justify"].contains(&self.align.as_str())
            || [
                self.minimum_line_height,
                self.maximum_line_height,
                self.spacing,
            ]
            .iter()
            .any(|v| !v.is_finite() || !(0. ..=10000.).contains(v))
            || !self.indent.is_finite()
            || self.indent.abs() > 10000.
            || (self.maximum_line_height > 0.
                && self.minimum_line_height > self.maximum_line_height)
            || !valid_list(&self.list, self.list_level, true)
        {
            return Err("Invalid paragraph style".into());
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    /// Paragraph attributes at the first character of each paragraph. UTF-16
    /// ranges stay with their text through editing, case mapping and overrides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paragraph: Option<TextParagraph>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_case: Option<TextCase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub underline: bool,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub strikethrough: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// UTF-16 offsets, matching browser selectionStart/selectionEnd.
    pub start: usize,
    pub end: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f32>,
    /// Schema 38. None inherits the layer axes. An explicit empty list
    /// disables inherited axes in this UTF-16 range. Weight stays separate.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_run_variations"
    )]
    pub variations: Option<Vec<TextVariation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub features: Option<Vec<String>>,
    /// Extra advance after this run's clusters, in design pixels. `None`
    /// keeps the node style's letter spacing. Figma PERCENT is resolved to
    /// pixels at import using the run's font size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    /// Line-box multiplier for this run's font size. `None` keeps the node
    /// style's multiplier. A line that contains any override uses the maximum
    /// resolved pixel height instead of the node font-size floor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct FontResource {
    pub family: String,
    pub data: Arc<str>,
    /// Face index inside a collection (TTC/OTC). `0` for plain files; the
    /// scanner supplies the selected style's index so collections do not
    /// silently rasterise their first face.
    #[serde(default)]
    pub index: u32,
    /// PostScript name of the selected face, when the scanner knows it. Used
    /// verbatim when exporting so consumers receive a resolvable font name
    /// instead of the resource id digest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub postscript: Option<String>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct SketchSourceNames {
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub runs: BTreeMap<String, String>,
    #[serde(default)]
    pub fallbacks: Vec<String>,
}

impl SketchSourceNames {
    pub fn from_node(node: &Node) -> Option<Self> {
        let raw = node.bindings.get("sketchSourceFonts")?;
        serde_json::from_str(raw).ok()
    }
}

pub fn sketch_source_names_by_node(document: &Document) -> BTreeMap<String, SketchSourceNames> {
    let mut names = BTreeMap::new();
    if let Some(system) = &document.design_system {
        if let Some(metadata) = system
            .sketch_containers
            .get("nodeMetadata")
            .and_then(serde_json::Value::as_object)
        {
            for (id, entry) in metadata {
                let raw = entry
                    .get("bindings")
                    .and_then(|bindings| bindings.get("sketchSourceFonts"))
                    .and_then(serde_json::Value::as_str);
                if let Some(source) = raw.and_then(|raw| serde_json::from_str(raw).ok()) {
                    names.insert(id.clone(), source);
                }
            }
        }
        for (id, source) in &system.font_sources {
            if names.contains_key(id) {
                continue;
            }
            let style = source
                .style
                .as_ref()
                .filter(|name| !source.resolved.contains(name.as_str()))
                .cloned();
            let runs: BTreeMap<String, String> = source
                .runs
                .iter()
                .filter(|(_, name)| !source.resolved.contains(name.as_str()))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            if style.is_none() && runs.is_empty() {
                continue;
            }
            names.insert(
                id.clone(),
                SketchSourceNames {
                    style,
                    runs,
                    fallbacks: Vec::new(),
                },
            );
        }
    }
    for node in document.nodes.values() {
        if node.kind != "text" || names.contains_key(&node.id) {
            continue;
        }
        if let Some(source) = SketchSourceNames::from_node(node) {
            names.insert(node.id.clone(), source);
        }
    }
    names
}
pub const SKETCH_UI_TEXT_ID: &str = "\0sketch-ui-han-text";
pub const SKETCH_UI_DISPLAY_ID: &str = "\0sketch-ui-han-display";
pub fn valid_font_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && !matches!(id, SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID)
}
impl TextStyle {
    pub fn line_height_at(&self, size: f64) -> f64 {
        self.line_height_pixels.unwrap_or(self.line_height * size)
    }

    pub fn has_fixed_line_height(&self) -> bool {
        !self.line_height_auto
            && (self.line_height_pixels.is_some()
                || (self.line_height > 0. && (self.line_height - 1.35).abs() > 1e-9))
    }

    pub fn validate(&self) -> Result<(), String> {
        if !["top", "center", "bottom"].contains(&self.vertical_align.as_str())
            || !valid_font_id(&self.font_id)
            || self.fallbacks.len() > 16
            || self.fallbacks.iter().any(|id| !valid_font_id(id))
            || !self.weight.is_finite()
            || !(1. ..=1000.).contains(&self.weight)
            || !self.line_height.is_finite()
            || !(0.1..=10.).contains(&self.line_height)
            || self
                .line_height_pixels
                .is_some_and(|height| !(0.1..=40960.).contains(&height))
            || ![
                "",
                "nearest-point",
                "sketch-font-leading",
                "sketch-fixed-advance",
                "figma-pixel-leading",
                "figma-font-metrics",
            ]
            .contains(&self.line_box_baseline.as_str())
            || !self.letter_spacing.is_finite()
            || self.letter_spacing.abs() > 1000.
            || !self.paragraph_spacing.is_finite()
            || !(0. ..=10000.).contains(&self.paragraph_spacing)
            || self
                .list_spacing
                .is_some_and(|spacing| !(0. ..=10000.).contains(&spacing))
            || !self.paragraph_indent.is_finite()
            || self.paragraph_indent.abs() > 10000.
            || !["start", "center", "end", "justify"].contains(&self.align.as_str())
            || !["", "auto", "balance", "pretty"].contains(&self.wrap_style.as_str())
            || !["", "none", "ending"].contains(&self.truncation.as_str())
            || self
                .max_lines
                .is_some_and(|lines| !(1..=10_000).contains(&lines))
            || !["auto", "ltr", "rtl"].contains(&self.direction.as_str())
            || !["horizontal", "vertical"].contains(&self.writing_mode.as_str())
            || self.features.len() > 16
            || self.variations.len() > 16
            || self
                .features
                .iter()
                .any(|f| f.len() > 32 || f.chars().any(|c| !c.is_ascii_graphic()))
            || self.variations.iter().any(|v| {
                v.tag.len() != 4
                    || v.tag.chars().any(|c| !c.is_ascii_alphanumeric())
                    || v.tag == "wght"
                    || !v.value.is_finite()
                    || v.value.abs() > 10_000.
            })
            || self
                .features
                .iter()
                .any(|f| futureox_design_text::Feature::from_str(f).is_err())
            || !valid_list(&self.list, self.list_level, false)
        {
            return Err("Invalid text style".into());
        }
        Ok(())
    }
}
fn read_run_variations<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<TextVariation>>, D::Error> {
    let axes = Vec::<TextVariation>::deserialize(input)?;
    if !valid_run_variations(&axes) {
        return Err(serde::de::Error::custom(
            "Invalid font variations in text range",
        ));
    }
    Ok(Some(axes))
}

pub fn valid_run_variations(axes: &[TextVariation]) -> bool {
    axes.len() <= 16
        && axes.iter().enumerate().all(|(i, v)| {
            v.tag.len() == 4
                && v.tag.bytes().all(|b| b.is_ascii_alphanumeric())
                && v.tag != "wght"
                && v.value.is_finite()
                && v.value.abs() <= 10_000.
                && !axes[..i].iter().any(|other| other.tag == v.tag)
        })
}

pub fn validate_node(node: &Node) -> Result<(), String> {
    if let Some(style) = &node.text_style {
        style.validate()?;
    }
    if node.text.encode_utf16().count() > 100000 || node.text_runs.len() > 4096 {
        return Err("Text budget exceeded".into());
    }
    if node.text_runs.is_empty() {
        return Ok(());
    }
    let mut boundaries = BTreeSet::from([0]);
    let mut at = 0;
    for cluster in node.text.graphemes(true) {
        at += cluster.encode_utf16().count();
        boundaries.insert(at);
    }
    let mut end = 0;
    for run in &node.text_runs {
        if let Some(p) = &run.paragraph {
            p.validate()?;
        }
        if run.start < end
            || run
                .variations
                .as_deref()
                .is_some_and(|axes| !valid_run_variations(axes))
            || run.features.as_deref().is_some_and(|fs| {
                fs.len() > 16
                    || fs
                        .iter()
                        .any(|f| futureox_design_text::Feature::from_str(f).is_err())
            })
            || run
                .color
                .as_ref()
                .is_some_and(|c| crate::color::parse(c, Default::default()).is_err())
            || run.link.as_ref().is_some_and(|s| {
                s.len() > 4096
                    || !(s.starts_with("https://")
                        || s.starts_with("http://")
                        || s.starts_with("mailto:"))
            })
            || run.start >= run.end
            || !boundaries.contains(&run.start)
            || !boundaries.contains(&run.end)
            || run.font_id.as_ref().is_some_and(|id| !valid_font_id(id))
            || run
                .font_size
                .is_some_and(|v| !v.is_finite() || !(1. ..=4096.).contains(&v))
            || run
                .weight
                .is_some_and(|v| !v.is_finite() || !(1. ..=1000.).contains(&v))
            || run
                .letter_spacing
                .is_some_and(|v| !v.is_finite() || v.abs() > 1000.)
            || run
                .line_height
                .is_some_and(|v| !v.is_finite() || !(0.1..=10.).contains(&v))
        {
            return Err("Invalid text style range or grapheme boundary".into());
        }
        end = run.end;
    }
    Ok(())
}
/// Minimal measured text extent consumed by auto-layout. The full glyph table
/// (`TextLayout`) stays in the font engine; layout only needs the box size.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TextSize {
    pub width: f64,
    pub height: f64,
}

/// Text-measurement seam implemented by the font engine's `Fonts`. Layout and
/// spatial projection depend on this trait, not on the engine, so the document
/// model compiles without the shaping crate.
pub trait TextMetrics {
    fn measure_text(&self, node: &Node, width: Option<f64>) -> Result<TextSize, String>;
    fn first_text_baseline(&self, node: &Node) -> Result<Option<f64>, String>;
    fn text_outline(&self, node: &Node) -> Result<Arc<Path>, String>;
    fn with_resources(&self, resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
    fn from_resources(resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
}
