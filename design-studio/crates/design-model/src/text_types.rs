//! Pure authored text data model: style, case, variation axes, paragraph options,
//! UTF-16 runs, font resource descriptors, and measured extent value objects.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::str::FromStr as _;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TextStyle {
    #[serde(skip_serializing_if = "is_top")]
    pub vertical_align: String,
    #[serde(skip_serializing_if = "TextCase::is_original")]
    pub text_case: TextCase,
    #[serde(skip_serializing_if = "is_zero")]
    pub paragraph_spacing: f64,
    #[serde(skip_serializing_if = "is_zero")]
    pub paragraph_indent: f64,
    #[serde(skip_serializing_if = "is_default_font")]
    pub font_id: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fallbacks: Vec<String>,
    #[serde(skip_serializing_if = "is_weight_400")]
    pub weight: f32,
    /// Layer-level italic for text without per-range overrides.
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(skip_serializing_if = "is_line_height_default")]
    pub line_height: f64,
    /// An explicitly fixed line height remains in pixels when the font size changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height_pixels: Option<f64>,
    /// Empty keeps the historical unrounded half-leading baseline.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub line_box_baseline: String,
    /// Automatic line boxes use the selected font's line metrics.
    #[serde(default, skip_serializing_if = "is_false")]
    pub line_height_auto: bool,
    #[serde(skip_serializing_if = "is_zero")]
    pub letter_spacing: f64,
    #[serde(skip_serializing_if = "is_false")]
    pub wrap: bool,
    /// Empty and `auto` keep greedy wrapping. `pretty` avoids a lone final
    /// word when it fits. `balance` evens line lengths without changing line count.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub wrap_style: String,
    /// Empty and `none` paint every wrapped line. `ending` draws a trailing ellipsis.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub truncation: String,
    /// Optional line-count cap when `truncation == "ending"` (`1..=10000`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_lines: Option<u32>,
    #[serde(skip_serializing_if = "is_start")]
    pub align: String,
    #[serde(skip_serializing_if = "is_auto")]
    pub direction: String,
    /// OpenType feature toggles in HarfBuzz syntax ("liga", "-liga", "kern", "ss01").
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub features: Vec<String>,
    /// Variation-axis values beyond the reserved `wght` (which follows `weight`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub variations: Vec<TextVariation>,
    /// "horizontal" (default) or "vertical".
    #[serde(skip_serializing_if = "is_horizontal")]
    pub writing_mode: String,
    /// Empty means this layer is not a list. `bullet` and `ordered` are Figma list styles.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list: String,
    /// Explicit indent level, 0 through 4. Absent inherits the first level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_level: Option<u8>,
    /// First ordered number for a layer-level ordered list (Figma listStartOffset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_start_offset: Option<u32>,
    /// Explicit ordered-list restart marker on a paragraph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_first_line_of_list: Option<bool>,
    /// Checked state for a layer-level checklist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklist_checked: Option<bool>,
    /// FIG-authored list spacing. Plain paragraph layout uses paragraph_spacing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_spacing: Option<f64>,
    /// Ordered list starting number (1..=999999). Absent starts at 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_start: Option<u32>,
    /// Marker prefix and suffix around each bullet or ordered number.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list_prefix: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list_suffix: String,
    /// Custom bullet glyph; empty keeps the level-specific Apple bullet.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list_bullet: String,
    /// Optional ordered marker style: decimal/alphanumeric/roman (lower/upper).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub list_number_style: String,
    /// Vertical trim ("standard" / "" or "cap-height").
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub leading_trim: String,
    /// Hanging punctuation optical margin alignment.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hanging_punctuation: bool,
    /// Hanging list markers outside the text frame margin.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hanging_list: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TextCase {
    #[default]
    Original,
    Upper,
    Lower,
    /// kiwi `TextCase` ordinal 3 — uppercase the first cased letter of each word.
    Title,
    /// kiwi ordinal 4 — OpenType `smcp` small caps.
    SmallCaps,
    /// kiwi ordinal 5 — OpenType `smcp`+`c2sc` forced small caps.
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
fn is_zero(value: &f64) -> bool {
    *value == 0.
}
fn is_weight_400(value: &f32) -> bool {
    *value == 400.
}
fn is_line_height_default(value: &f64) -> bool {
    *value == 1.35
}
fn is_default_font(value: &String) -> bool {
    value == "default"
}
fn is_start(value: &String) -> bool {
    value == "start"
}
fn is_auto(value: &String) -> bool {
    value == "auto"
}
fn is_horizontal(value: &String) -> bool {
    value == "horizontal"
}

fn valid_list_affix(value: &str) -> bool {
    value.chars().count() <= 32 && !value.chars().any(|c| c.is_control())
}

fn valid_list_bullet(value: &str) -> bool {
    let count = value.chars().count();
    (1..=8).contains(&count) && !value.chars().any(|c| c.is_control())
}

fn valid_list(list: &str, level: Option<u8>, allow_none: bool) -> bool {
    let known =
        matches!(list, "" | "bullet" | "ordered" | "checklist") || (allow_none && list == "none");
    known
        && match (list, level) {
            ("", None) | ("none", None) => true,
            ("bullet" | "ordered" | "checklist", None | Some(0..=4)) => true,
            _ => false,
        }
}

fn valid_list_metadata(
    list: &str,
    allow_inherit: bool,
    list_start_offset: Option<u32>,
    is_first_line_of_list: Option<bool>,
    checklist_checked: Option<bool>,
) -> bool {
    if !list_start_offset.is_none_or(|offset| (1..=100_000).contains(&offset)) {
        return false;
    }
    match list {
        "" if allow_inherit => !(list_start_offset.is_some() && checklist_checked.is_some()),
        "" | "none" => {
            list_start_offset.is_none()
                && is_first_line_of_list.is_none()
                && checklist_checked.is_none()
        }
        "ordered" => checklist_checked.is_none(),
        "checklist" => {
            list_start_offset.is_none() && (allow_inherit || is_first_line_of_list.is_none())
        }
        "bullet" => {
            list_start_offset.is_none()
                && checklist_checked.is_none()
                && (allow_inherit || is_first_line_of_list.is_none())
        }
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
            italic: false,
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
            list_start_offset: None,
            is_first_line_of_list: None,
            checklist_checked: None,
            list_spacing: None,
            list_start: None,
            list_prefix: String::new(),
            list_suffix: String::new(),
            list_bullet: String::new(),
            list_number_style: String::new(),
            leading_trim: String::new(),
            hanging_punctuation: false,
            hanging_list: false,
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
    /// First number for this ordered paragraph (Figma listStartOffset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_start_offset: Option<u32>,
    /// Restart ordered numbering at this paragraph (Figma isFirstLineOfList).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_first_line_of_list: Option<bool>,
    /// Checked state for a checklist item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checklist_checked: Option<bool>,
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
            list_start_offset: None,
            is_first_line_of_list: None,
            checklist_checked: None,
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
            || !valid_list_metadata(
                &self.list,
                true,
                self.list_start_offset,
                self.is_first_line_of_list,
                self.checklist_checked,
            )
        {
            return Err("Invalid paragraph style".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    /// Paragraph attributes at the first character of each paragraph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paragraph: Option<TextParagraph>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_case: Option<TextCase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub underline: bool,
    /// `None` inherits `TextStyle::italic`; `Some(false)` explicitly cancels it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "is_false")]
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
    /// Schema 38. None inherits the layer axes.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_run_variations"
    )]
    pub variations: Option<Vec<TextVariation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub features: Option<Vec<String>>,
    /// Extra advance after this run's clusters, in design pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    /// Line-box multiplier for this run's font size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
    /// Schema 43. Design-pixel baseline shift; positive raises the glyphs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_offset: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct FontResource {
    pub family: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    pub data: Arc<str>,
    #[serde(default)]
    pub index: u32,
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
    pub fn from_bindings(bindings: &BTreeMap<String, String>) -> Option<Self> {
        let raw = bindings.get("sketchSourceFonts")?;
        serde_json::from_str(raw).ok()
    }
}

pub const SKETCH_UI_TEXT_ID: &str = "\0sketch-ui-han-text";
pub const SKETCH_UI_DISPLAY_ID: &str = "\0sketch-ui-han-display";

fn is_host_font_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("\0host:") else {
        return false;
    };
    let Some((hex, index)) = rest.split_once('-') else {
        return false;
    };
    hex.len() == 64
        && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && !index.is_empty()
        && index.bytes().all(|b| b.is_ascii_digit())
        && index.parse::<u32>().is_ok()
}

pub fn valid_font_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !matches!(id, SKETCH_UI_TEXT_ID | SKETCH_UI_DISPLAY_ID)
        && (!id.chars().any(char::is_control) || is_host_font_id(id))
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
            || !valid_run_variations(&self.variations)
            || self.features.iter().any(|f| {
                f.len() > 32
                    || f.chars().any(|c| !c.is_ascii_graphic())
                    || futureox_design_text::Feature::from_str(f).is_err()
            })
            || !valid_list(&self.list, self.list_level, false)
            || self
                .list_start
                .is_some_and(|start| self.list != "ordered" || !(1..=999_999).contains(&start))
            || ![
                "",
                "decimal",
                "alpha-lower",
                "alpha-upper",
                "roman-lower",
                "roman-upper",
            ]
            .contains(&self.list_number_style.as_str())
            || (self.list_number_style != "" && self.list != "ordered")
            || (self.list_bullet != ""
                && (self.list != "bullet" || !valid_list_bullet(&self.list_bullet)))
            || !valid_list_affix(&self.list_prefix)
            || !valid_list_affix(&self.list_suffix)
            || ((self.list_prefix != "" || self.list_suffix != "")
                && self.list != "bullet"
                && self.list != "ordered")
            || !valid_list_metadata(
                &self.list,
                false,
                self.list_start_offset,
                self.is_first_line_of_list,
                self.checklist_checked,
            )
            || !["", "standard", "cap-height"].contains(&self.leading_trim.as_str())
        {
            return Err("Invalid text style".into());
        }
        Ok(())
    }
}

fn read_run_variations<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<TextVariation>>, D::Error> {
    let Some(axes) = Option::<Vec<TextVariation>>::deserialize(input)? else {
        return Ok(None);
    };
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

/// Minimal measured text extent consumed by auto-layout.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TextSize {
    pub width: f64,
    pub height: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_run_variations_accepts_explicit_null_and_rejects_invalid_axes() {
        let with_null: TextRun =
            serde_json::from_str(r#"{"start":0,"end":4,"fontSize":null,"variations":null}"#)
                .expect("explicit null variations must deserialize to None");
        assert_eq!(with_null.font_size, None);
        assert_eq!(with_null.variations, None);

        let with_axes: TextRun = serde_json::from_str(
            r#"{"start":0,"end":4,"variations":[{"tag":"wdth","value":75.0}]}"#,
        )
        .expect("valid axis must deserialize");
        assert_eq!(with_axes.variations.as_ref().map(Vec::len), Some(1));

        let reserved_wght = serde_json::from_str::<TextRun>(
            r#"{"start":0,"end":4,"variations":[{"tag":"wght","value":500.0}]}"#,
        );
        assert!(reserved_wght.is_err());
    }

    #[test]
    fn valid_font_id_rejects_nul_and_control_characters() {
        assert!(valid_font_id("default"));
        assert!(valid_font_id("Inter-Regular"));
        assert!(!valid_font_id(""));
        assert!(!valid_font_id("\0"));
        assert!(!valid_font_id("\0evil\n"));
        assert!(!valid_font_id("\0host:not-a-digest"));
        assert!(!valid_font_id("font\tid"));
        assert!(!valid_font_id("font\x7fid"));
        assert!(!valid_font_id(SKETCH_UI_TEXT_ID));
        assert!(!valid_font_id(SKETCH_UI_DISPLAY_ID));
        assert!(valid_font_id(&format!("\0host:{}-0", "a".repeat(64))));

        let mut style = TextStyle::default();
        style.font_id = "\0evil\n".into();
        assert!(style.validate().is_err());
    }

    #[test]
    fn list_metadata_is_bound_to_list_kind() {
        let mut plain = TextStyle::default();
        plain.list_start_offset = Some(7);
        assert!(plain.validate().is_err());

        let mut plain_checked = TextStyle::default();
        plain_checked.checklist_checked = Some(true);
        assert!(plain_checked.validate().is_err());

        let mut plain_first = TextStyle::default();
        plain_first.is_first_line_of_list = Some(true);
        assert!(plain_first.validate().is_err());

        let mut ordered = TextStyle::default();
        ordered.list = "ordered".into();
        ordered.list_start_offset = Some(7);
        ordered.is_first_line_of_list = Some(true);
        assert!(ordered.validate().is_ok());
        ordered.checklist_checked = Some(true);
        assert!(ordered.validate().is_err());

        let mut checklist = TextStyle::default();
        checklist.list = "checklist".into();
        checklist.checklist_checked = Some(true);
        assert!(checklist.validate().is_ok());
        checklist.list_start_offset = Some(3);
        assert!(checklist.validate().is_err());

        let mut bullet = TextStyle::default();
        bullet.list = "bullet".into();
        assert!(bullet.validate().is_ok());
        bullet.checklist_checked = Some(false);
        assert!(bullet.validate().is_err());

        let mut para_none = TextParagraph::default();
        para_none.list = "none".into();
        para_none.list_start_offset = Some(2);
        assert!(para_none.validate().is_err());

        let mut para_inherit_conflict = TextParagraph::default();
        para_inherit_conflict.list_start_offset = Some(2);
        para_inherit_conflict.checklist_checked = Some(true);
        assert!(para_inherit_conflict.validate().is_err());

        let mut para_inherit_ok = TextParagraph::default();
        para_inherit_ok.checklist_checked = Some(true);
        assert!(para_inherit_ok.validate().is_ok());
    }
}
