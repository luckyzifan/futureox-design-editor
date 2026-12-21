//! Responsive layout in document space. Shared by native rendering and WASM editing.
use crate::{
    constraint_projection::{self, ConstraintOpcode},
    math::Transform,
    scene::{Document, Node},
    text_model::TextMetrics,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(crate) mod axis;
mod grid_solver;
use axis::*;
use grid_solver::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Flow {
    #[default]
    None,
    Horizontal,
    Vertical,
    Grid,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SizeMode {
    #[default]
    Fixed,
    Hug,
    Fill,
    Relative,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StackingOrder {
    FirstOnTop,
    LastOnTop,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Align {
    #[default]
    Start,
    Center,
    End,
    Stretch,
    SpaceBetween,
    SpaceAround,
    SpaceEvenly,
    UnsafeCenter,
    UnsafeEnd,
    Baseline,
}

impl Align {
    // Signed alignment keeps the requested centre or trailing edge even when
    // fixed children overflow. Existing safe layouts retain their origin.
    fn overflow_offset(self, free: f64) -> f64 {
        match self {
            Self::UnsafeCenter => free / 2.,
            Self::UnsafeEnd => free,
            _ => 0.,
        }
    }

    fn offset(self, free: f64) -> f64 {
        match self {
            Self::Center => free.max(0.) / 2.,
            Self::End => free.max(0.),
            _ => self.overflow_offset(free),
        }
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Anchor {
    #[default]
    Start,
    Center,
    End,
    Stretch,
    Scale,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GridTrackBase {
    Fixed(f64),
    Flex(f64),
    Hug,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GridTrack {
    Fixed {
        value: f64,
    },
    Flex {
        value: f64,
    },
    Hug,
    MinMax {
        base: GridTrackBase,
        min: Option<f64>,
        max: Option<f64>,
    },
}

impl Serialize for GridTrack {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        match *self {
            Self::Fixed { value } => {
                let mut map = serializer.serialize_map(Some(2))?;
                map.serialize_entry("mode", "fixed")?;
                map.serialize_entry("value", &value)?;
                map.end()
            }
            Self::Flex { value } => {
                let mut map = serializer.serialize_map(Some(2))?;
                map.serialize_entry("mode", "flex")?;
                map.serialize_entry("value", &value)?;
                map.end()
            }
            Self::Hug => {
                let mut map = serializer.serialize_map(Some(1))?;
                map.serialize_entry("mode", "hug")?;
                map.end()
            }
            Self::MinMax { base, min, max } => {
                let len = 1
                    + usize::from(!matches!(base, GridTrackBase::Hug))
                    + usize::from(min.is_some())
                    + usize::from(max.is_some());
                let mut map = serializer.serialize_map(Some(len))?;
                match base {
                    GridTrackBase::Fixed(value) => {
                        map.serialize_entry("mode", "fixed")?;
                        map.serialize_entry("value", &value)?;
                    }
                    GridTrackBase::Flex(value) => {
                        map.serialize_entry("mode", "flex")?;
                        map.serialize_entry("value", &value)?;
                    }
                    GridTrackBase::Hug => {
                        map.serialize_entry("mode", "hug")?;
                    }
                }
                if let Some(lo) = min {
                    map.serialize_entry("min", &lo)?;
                }
                if let Some(hi) = max {
                    map.serialize_entry("max", &hi)?;
                }
                map.end()
            }
        }
    }
}

impl<'de> Deserialize<'de> for GridTrack {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Wire {
            mode: String,
            value: Option<f64>,
            min: Option<f64>,
            max: Option<f64>,
        }
        let wire = Wire::deserialize(deserializer)?;
        let base = match wire.mode.as_str() {
            "fixed" => {
                let value = wire
                    .value
                    .ok_or_else(|| serde::de::Error::missing_field("value"))?;
                GridTrackBase::Fixed(value)
            }
            "flex" => {
                let value = wire
                    .value
                    .ok_or_else(|| serde::de::Error::missing_field("value"))?;
                GridTrackBase::Flex(value)
            }
            "hug" => {
                if wire.value.is_some() {
                    return Err(serde::de::Error::custom("hug track must not specify value"));
                }
                GridTrackBase::Hug
            }
            other => {
                return Err(serde::de::Error::unknown_variant(
                    other,
                    &["fixed", "flex", "hug"],
                ));
            }
        };
        if wire.min.is_none() && wire.max.is_none() {
            Ok(match base {
                GridTrackBase::Fixed(value) => Self::Fixed { value },
                GridTrackBase::Flex(value) => Self::Flex { value },
                GridTrackBase::Hug => Self::Hug,
            })
        } else {
            Ok(Self::MinMax {
                base,
                min: wire.min,
                max: wire.max,
            })
        }
    }
}

impl GridTrack {
    pub fn base(self) -> GridTrackBase {
        match self {
            Self::Fixed { value } => GridTrackBase::Fixed(value),
            Self::Flex { value } => GridTrackBase::Flex(value),
            Self::Hug => GridTrackBase::Hug,
            Self::MinMax { base, .. } => base,
        }
    }

    pub fn min_bound(self) -> Option<f64> {
        match self {
            Self::MinMax { min, .. } => min,
            _ => None,
        }
    }

    pub fn max_bound(self) -> Option<f64> {
        match self {
            Self::MinMax { max, .. } => max,
            _ => None,
        }
    }

    pub fn is_flex(self) -> bool {
        matches!(self.base(), GridTrackBase::Flex(_))
    }

    pub fn is_fixed(self) -> bool {
        matches!(self.base(), GridTrackBase::Fixed(_))
    }

    pub fn is_hug(self) -> bool {
        matches!(self.base(), GridTrackBase::Hug)
    }

    pub fn flex_weight(self) -> f64 {
        match self.base() {
            GridTrackBase::Flex(value) => value,
            _ => 0.,
        }
    }

    pub fn clamp_size(self, size: f64) -> f64 {
        let size = self.min_bound().map_or(size, |lo| size.max(lo));
        self.max_bound().map_or(size, |hi| size.min(hi))
    }

    pub fn is_valid(self) -> bool {
        let base_ok = match self.base() {
            GridTrackBase::Fixed(value) => value.is_finite() && (0. ..=1e5).contains(&value),
            GridTrackBase::Flex(value) => value.is_finite() && (0.01..=1e5).contains(&value),
            GridTrackBase::Hug => true,
        };
        if !base_ok {
            return false;
        }
        let min = self.min_bound();
        let max = self.max_bound();
        if let Some(lo) = min
            && (!lo.is_finite() || !(0. ..=1e5).contains(&lo))
        {
            return false;
        }
        if let Some(hi) = max
            && (!hi.is_finite() || !(0. ..=1e5).contains(&hi))
        {
            return false;
        }
        if let (Some(lo), Some(hi)) = (min, max)
            && lo > hi
        {
            return false;
        }
        true
    }
}
fn is_default_layout_padding(value: &[f64; 4]) -> bool {
    *value == [16.; 4]
}
fn is_start(value: &Align) -> bool {
    *value == Align::Start
}
fn is_anchor_start(value: &Anchor) -> bool {
    *value == Anchor::Start
}
fn is_default_columns(value: &usize) -> bool {
    *value == 3
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Layout {
    pub mode: Flow,
    pub gap: f64,
    pub line_gap: f64,
    #[serde(skip_serializing_if = "is_default_layout_padding")]
    pub padding: [f64; 4],
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub wrap: bool,
    /// Storage remains in painter order even when the flow runs in reverse.
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub reverse_flow: bool,
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub borders_affect_layout: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stacking_order: Option<StackingOrder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align_content: Option<Align>,
    /// Ghent aligns even one wrapped line and keeps the requested minimum
    /// spacing. The old FIG automatic line gap has different overflow rules.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sketch_wrap_alignment: Option<Align>,
    #[serde(skip_serializing_if = "is_start")]
    pub justify: Align,
    #[serde(skip_serializing_if = "is_start")]
    pub align: Align,
    #[serde(skip_serializing_if = "is_default_columns")]
    pub columns: usize,
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub fill_rows: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_columns: Vec<GridTrack>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_rows: Vec<GridTrack>,
}
impl Default for Layout {
    fn default() -> Self {
        Self {
            mode: Flow::None,
            gap: 8.,
            line_gap: 8.,
            padding: [16.; 4],
            wrap: false,
            reverse_flow: false,
            borders_affect_layout: false,
            stacking_order: None,
            align_content: None,
            sketch_wrap_alignment: None,
            justify: Align::Start,
            align: Align::Start,
            columns: 3,
            fill_rows: false,
            grid_columns: Vec::new(),
            grid_rows: Vec::new(),
        }
    }
}
impl Layout {
    pub(crate) fn reverses_flow(&self) -> bool {
        self.stacking_order.map_or(self.reverse_flow, |order| {
            order == StackingOrder::FirstOnTop
        })
    }
    pub(crate) fn has_grid_tracks(&self) -> bool {
        !self.grid_columns.is_empty() || !self.grid_rows.is_empty()
    }
}
fn is_fixed_size_mode(value: &SizeMode) -> bool {
    *value == SizeMode::Fixed
}
fn is_min_sizing(value: &f64) -> bool {
    *value == 0.01
}
fn is_max_sizing(value: &f64) -> bool {
    *value == 1e7
}
fn is_one_span(value: &usize) -> bool {
    *value == 1
}
fn is_unset_align(value: &Option<Align>) -> bool {
    value.is_none()
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Sizing {
    #[serde(skip_serializing_if = "is_fixed_size_mode")]
    pub width: SizeMode,
    #[serde(skip_serializing_if = "is_fixed_size_mode")]
    pub height: SizeMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height_ratio: Option<f64>,
    #[serde(skip_serializing_if = "is_min_sizing")]
    pub min_width: f64,
    #[serde(skip_serializing_if = "is_min_sizing")]
    pub min_height: f64,
    #[serde(skip_serializing_if = "is_max_sizing")]
    pub max_width: f64,
    #[serde(skip_serializing_if = "is_max_sizing")]
    pub max_height: f64,
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub absolute: bool,
    #[serde(skip_serializing_if = "is_unset_align")]
    pub align_self: Option<Align>,
    #[serde(default, skip_serializing_if = "is_unset_align")]
    pub justify_self: Option<Align>,
    #[serde(skip_serializing_if = "is_one_span")]
    pub column_span: usize,
    #[serde(skip_serializing_if = "is_one_span")]
    pub row_span: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_start: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_start: Option<usize>,
}
/// FIG overrides are raw JSON patches. A default-valued field explicitly
/// replaces the master's value, whereas a missing field inherits it.
pub(crate) fn override_sizing_value(
    sizing: Option<&Sizing>,
) -> serde_json::Result<serde_json::Value> {
    let mut value = serde_json::to_value(sizing)?;
    if let Some(s) = sizing {
        value["width"] = serde_json::to_value(s.width)?;
        value["height"] = serde_json::to_value(s.height)?;
        value["minWidth"] = s.min_width.into();
        value["minHeight"] = s.min_height.into();
        value["maxWidth"] = s.max_width.into();
        value["maxHeight"] = s.max_height.into();
        value["absolute"] = s.absolute.into();
        value["alignSelf"] = serde_json::to_value(s.align_self)?;
        if s.justify_self.is_some() {
            value["justifySelf"] = serde_json::to_value(s.justify_self)?;
        }
        value["columnSpan"] = s.column_span.into();
        value["rowSpan"] = s.row_span.into();
    }
    Ok(value)
}

impl Default for Sizing {
    fn default() -> Self {
        Self {
            width: SizeMode::Fixed,
            height: SizeMode::Fixed,
            width_ratio: None,
            height_ratio: None,
            min_width: 0.01,
            min_height: 0.01,
            max_width: 1e7,
            max_height: 1e7,
            absolute: false,
            align_self: None,
            justify_self: None,
            column_span: 1,
            row_span: 1,
            column_start: None,
            row_start: None,
        }
    }
}
impl Sizing {
    pub(crate) fn has_relative_sizing(&self) -> bool {
        self.width_ratio.is_some()
            || self.height_ratio.is_some()
            || self.width == SizeMode::Relative
            || self.height == SizeMode::Relative
    }
    pub(crate) fn has_grid_placement(&self) -> bool {
        self.column_start.is_some() || self.row_start.is_some()
    }
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Constraints {
    #[serde(skip_serializing_if = "is_anchor_start")]
    pub horizontal: Anchor,
    #[serde(skip_serializing_if = "is_anchor_start")]
    pub vertical: Anchor,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_height: Option<f64>,
    /// Figma group constraint edits are applied to member layers against the
    /// enclosing frame (#3169). Documents authored before that distinction
    /// keep their group-local constraint behaviour (#3210 review).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_scoped: Option<bool>,
}
static DEFAULT_SIZING: Sizing = Sizing {
    width: SizeMode::Fixed,
    height: SizeMode::Fixed,
    width_ratio: None,
    height_ratio: None,
    min_width: 0.01,
    min_height: 0.01,
    max_width: 1e7,
    max_height: 1e7,
    absolute: false,
    align_self: None,
    justify_self: None,
    column_span: 1,
    row_span: 1,
    column_start: None,
    row_start: None,
};
/// Sketch 2026.4.2 permits relative percentageSize values > 100% (e.g. 120%, 150%).
/// Keep a generous finite upper bound (10,000%) so pathological ratios fail closed (#4618).
pub(crate) const MAX_RELATIVE_RATIO: f64 = 100.;

impl Node {
    #[inline]
    pub(crate) fn sizing_ref(&self) -> &Sizing {
        self.sizing.as_ref().unwrap_or(&DEFAULT_SIZING)
    }
    pub fn sizing_value(&self) -> Sizing {
        self.sizing_ref().clone()
    }
    pub fn validate_layout(&self) -> Result<(), String> {
        if !axis::target_aspect_ratio_valid(self.target_aspect_ratio) {
            return Err("Invalid target aspect ratio".into());
        }
        let valid = |v: f64, lo: f64, hi: f64| v.is_finite() && (lo..=hi).contains(&v);
        if let Some(l) = &self.layout
            && (!matches!(self.kind.as_str(), "frame" | "group" | "section")
                || l.justify == Align::Baseline
                || (l.align == Align::Baseline && l.mode != Flow::Horizontal)
                || !valid(l.gap, -1e5, 1e5)
                || !valid(l.line_gap, -1e5, 1e5)
                || l.padding.iter().any(|v| !valid(*v, 0., 1e5))
                || !(1..=64).contains(&l.columns)
                || l.grid_columns.len() > 64
                || l.grid_rows.len() > 64
                || (!l.grid_columns.is_empty() && l.grid_columns.len() != l.columns)
                || l.grid_columns.iter().any(|t| !t.is_valid())
                || l.grid_rows.iter().any(|t| !t.is_valid())
                || l.align_content
                    .is_some_and(|ac| !l.wrap || ac != Align::SpaceBetween)
                || l.sketch_wrap_alignment.is_some_and(|ac| {
                    !matches!(
                        ac,
                        Align::Start
                            | Align::Center
                            | Align::End
                            | Align::SpaceBetween
                            | Align::SpaceAround
                            | Align::SpaceEvenly
                    )
                }))
        {
            return Err("Invalid auto layout configuration".into());
        }
        if let Some(s) = &self.sizing {
            if s.align_self == Some(Align::Baseline)
                || s.justify_self.is_some_and(|a| {
                    !matches!(
                        a,
                        Align::Start | Align::Center | Align::End | Align::Stretch
                    )
                })
                || !valid(s.min_width, 0.01, 1e7)
                || !valid(s.min_height, 0.01, 1e7)
                || !valid(s.max_width, s.min_width, 1e7)
                || !valid(s.max_height, s.min_height, 1e7)
                || !(1..=64).contains(&s.column_span)
                || !(1..=64).contains(&s.row_span)
                || s.column_start.is_some_and(|c| !(1..=64).contains(&c))
                || s.row_start.is_some_and(|r| !(1..=256).contains(&r))
            {
                return Err("Invalid sizing configuration".into());
            }
            for (mode, ratio) in [(s.width, s.width_ratio), (s.height, s.height_ratio)] {
                if ratio.is_some_and(|value| !valid(value, 0., MAX_RELATIVE_RATIO))
                    || (mode == SizeMode::Relative && ratio.is_none())
                {
                    return Err("Invalid relative sizing ratio".into());
                }
            }
            if (s.width == SizeMode::Hug || s.height == SizeMode::Hug)
                && self.kind != "text"
                && self.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
            {
                return Err("Hug sizing requires text or auto layout".into());
            }
        }
        if let Some(c) = &self.constraints
            && [c.reference_width, c.reference_height]
                .iter()
                .flatten()
                .any(|v| !valid(*v, 0.01, 1e7))
        {
            return Err("Invalid constraint reference".into());
        }
        Ok(())
    }
}
// The same paragraph base-direction rule as Fonts::layout. A text box has one
// horizontal anchor, determined by its first paragraph when direction is auto.
pub(crate) fn text_anchor_factor(n: &Node) -> f64 {
    let Some(style) = &n.text_style else {
        return 0.;
    };
    // The existing vertical shaper places columns without horizontal text
    // alignment. Preserve that placement instead of inventing a new anchor.
    if style.writing_mode == "vertical" {
        return 0.;
    }
    let rtl = style.direction == "rtl"
        || (style.direction == "auto"
            && unicode_bidi::BidiInfo::new(&n.text, None)
                .paragraphs
                .first()
                .is_some_and(|paragraph| paragraph.level.is_rtl()));
    match style.align.as_str() {
        "center" => 0.5,
        "end" if !rtl => 1.,
        "start" if rtl => 1.,
        _ => 0.,
    }
}
fn resize(n: &mut Node, width: f64, height: f64) {
    let s = n.sizing_value();
    let w = width.clamp(s.min_width, s.max_width);
    let h = height.clamp(s.min_height, s.max_height);
    // Include initial min/max clamping and constrained Hug replay, rather
    // than adjusting only the first intrinsic measurement. Parent layout can
    // subsequently place the box explicitly; standalone text retains its
    // actual start/center/end anchor, also under rotation or shear.
    let shift = if n.kind == "text" && s.width == SizeMode::Hug {
        (n.width - w) * text_anchor_factor(n)
    } else {
        0.
    };
    crate::mutation::resize(n, w, h);
    if shift != 0. {
        n.transform.0[4] += n.transform.0[0] * shift;
        n.transform.0[5] += n.transform.0[1] * shift;
    }
}
pub(crate) fn would_resize_noop(n: &Node, width: f64, height: f64) -> bool {
    let s = n.sizing_value();
    let w = width.clamp(s.min_width, s.max_width);
    let h = height.clamp(s.min_height, s.max_height);
    let shift = if n.kind == "text" && s.width == SizeMode::Hug {
        (n.width - w) * text_anchor_factor(n)
    } else {
        0.
    };
    shift == 0.
        && w.is_finite()
        && h.is_finite()
        && w > 0.
        && h > 0.
        && w.to_bits() == n.width.to_bits()
        && h.to_bits() == n.height.to_bits()
}
// Resolve the width constraint before deriving a wrapping text node's Hug height.
// Keep the clamped intrinsic width: a wrapped line can be narrower than its box
// or overflow it when a single shaped cluster cannot fit.
fn size_text_cached<F: TextMetrics>(
    n: &mut Node,
    fonts: &F,
    cache: &mut std::collections::HashMap<(String, Option<u64>), (f64, f64)>,
) -> Result<bool, String> {
    let s = n.sizing_value();
    if n.kind != "text" || (s.width != SizeMode::Hug && s.height != SizeMode::Hug) {
        return Ok(false);
    }
    let measure_cached =
        |node: &Node,
         constraint: Option<f64>,
         cache: &mut std::collections::HashMap<(String, Option<u64>), (f64, f64)>|
         -> Result<(f64, f64), String> {
            let key = (node.id.clone(), constraint.map(f64::to_bits));
            if let Some(&dims) = cache.get(&key) {
                return Ok(dims);
            }
            let measured = fonts.measure_text(node, constraint)?;
            let dims = (measured.width, measured.height);
            cache.insert(key, dims);
            Ok(dims)
        };
    let vertical = n
        .text_style
        .as_ref()
        .is_some_and(|style| style.writing_mode == "vertical");
    if vertical {
        let (text_width, text_height) =
            measure_cached(n, (s.height != SizeMode::Hug).then_some(n.height), cache)?;
        let height = if s.height == SizeMode::Hug {
            text_height.max(0.01).clamp(s.min_height, s.max_height)
        } else {
            n.height
        };
        let constrained = s.width == SizeMode::Hug
            && s.height == SizeMode::Hug
            && n.text_style.as_ref().is_some_and(|style| style.wrap)
            && height < text_height;
        let width = if s.width != SizeMode::Hug {
            n.width
        } else if constrained {
            measure_cached(n, Some(height), cache)?.0
        } else {
            text_width
        };
        resize(n, width, height);
        return Ok(constrained);
    }
    let (text_width, text_height) =
        measure_cached(n, (s.width != SizeMode::Hug).then_some(n.width), cache)?;
    let width = if s.width == SizeMode::Hug {
        text_width.max(0.01).clamp(s.min_width, s.max_width)
    } else {
        n.width
    };
    let constrained = s.width == SizeMode::Hug
        && s.height == SizeMode::Hug
        && n.text_style.as_ref().is_some_and(|style| style.wrap)
        && width < text_width;
    let height = if s.height != SizeMode::Hug {
        n.height
    } else if constrained {
        measure_cached(n, Some(width), cache)?.1
    } else {
        text_height
    };
    resize(n, width, height);
    Ok(constrained)
}
fn stroke_side_widths(n: &Node, s: &crate::scene::Stroke) -> [f64; 4] {
    match crate::individual_stroke::weights_for(n, s) {
        Some(ws) => ws,
        None => [crate::stroke::maximum_width(s); 4],
    }
}
fn border_outset_sides(n: &Node) -> [f64; 4] {
    let mut out = [0.0_f64; 4];
    for s in &n.strokes {
        if !s.visible || !s.paint.visible || s.paint.opacity <= 0. {
            continue;
        }
        let factor = match s.align.as_str() {
            "outside" => 1.,
            "inside" => 0.,
            _ => 0.5,
        };
        if factor == 0. {
            continue;
        }
        let ws = stroke_side_widths(n, s);
        for side in 0..4 {
            out[side] = out[side].max(ws[side] * factor);
        }
    }
    out
}
fn border_inset_sides(n: &Node) -> [f64; 4] {
    let mut inn = [0.0_f64; 4];
    for s in &n.strokes {
        if !s.visible || !s.paint.visible || s.paint.opacity <= 0. {
            continue;
        }
        let factor = match s.align.as_str() {
            "inside" => 1.,
            "outside" => 0.,
            _ => 0.5,
        };
        if factor == 0. {
            continue;
        }
        let ws = stroke_side_widths(n, s);
        for side in 0..4 {
            inn[side] = inn[side].max(ws[side] * factor);
        }
    }
    inn
}
fn projected_outset_span(n: &Node, border: [f64; 4]) -> [f64; 2] {
    let bh = border[3] + border[1];
    let bv = border[0] + border[2];
    if bh == 0. && bv == 0. {
        return [0., 0.];
    }
    let [a, b, c, d, _, _] = n.transform.0;
    [a.abs() * bh + c.abs() * bv, b.abs() * bh + d.abs() * bv]
}
fn metrics(n: &Node, border: [f64; 4]) -> [f64; 4] {
    let [a, b, c, d, _, _] = n.transform.0;
    let [bt, br, bb, bl] = border;
    let min_x = (a * -bl).min(a * (n.width + br)) + (c * -bt).min(c * (n.height + bb));
    let min_y = (b * -bl).min(b * (n.width + br)) + (d * -bt).min(d * (n.height + bb));
    let [ox, oy] = projected_outset_span(n, border);
    [
        min_x,
        min_y,
        a.abs() * n.width + c.abs() * n.height + ox,
        b.abs() * n.width + d.abs() * n.height + oy,
    ]
}
fn sketch_metrics(n: &Node, border: [f64; 4]) -> [f64; 4] {
    let [a, b, c, d, _, _] = n.transform.0;
    let [bt, br, bb, bl] = border;
    [
        (a - 1.) * n.width * 0.5 + c * n.height * 0.5 - bl,
        b * n.width * 0.5 + (d - 1.) * n.height * 0.5 - bt,
        n.width + bl + br,
        n.height + bt + bb,
    ]
}
pub(super) fn box_metrics(n: &Node, border: [f64; 4], sketch_stack: bool) -> [f64; 4] {
    if sketch_stack {
        sketch_metrics(n, border)
    } else {
        metrics(n, border)
    }
}
// Relative sizing sets the local dimension. Account for the transformed box
// when reserving its place in the line, like the other stack size modes.
// Returns `(local_size, projected_extent, local_axis_coeff)`.
fn relative_size_with_mode(
    n: &Node,
    axis: usize,
    available: f64,
    border: [f64; 4],
    sketch_stack: bool,
) -> Option<(f64, f64, f64)> {
    let s = n.sizing.as_ref()?;
    let (ratio, min, max, a, b, other, local_border) = if axis == 0 && s.width == SizeMode::Relative
    {
        (
            s.width_ratio?,
            s.min_width,
            s.max_width,
            n.transform.0[0],
            n.transform.0[2],
            n.height,
            border[3] + border[1],
        )
    } else if axis == 1 && s.height == SizeMode::Relative {
        (
            s.height_ratio?,
            s.min_height,
            s.max_height,
            n.transform.0[3],
            n.transform.0[1],
            n.width,
            border[0] + border[2],
        )
    } else {
        return None;
    };
    // The ratio covers the whole layout box, while the stored size is the
    // content dimension the inspector and renderer use.
    let size = (available * ratio - local_border).clamp(min, max);
    if sketch_stack {
        return Some((size, size + local_border, 1.));
    }
    let coeff = a.abs();
    Some((
        size,
        coeff * size + b.abs() * other + projected_outset_span(n, border)[axis],
        coeff,
    ))
}
fn relative_size(n: &Node, axis: usize, available: f64, border: [f64; 4]) -> Option<(f64, f64)> {
    relative_size_with_mode(n, axis, available, border, false)
        .map(|(size, extent, _)| (size, extent))
}
fn resize_axis(n: &mut Node, axis: usize, size: f64) {
    if axis == 0 {
        resize(n, size, n.height)
    } else {
        resize(n, n.width, size)
    }
}
fn place(n: &mut Node, x: f64, y: f64, border: [f64; 4]) {
    box_place(n, x, y, border, false)
}
fn box_place(n: &mut Node, x: f64, y: f64, border: [f64; 4], sketch_stack: bool) {
    let m = box_metrics(n, border, sketch_stack);
    n.transform.0[4] = x - m[0];
    n.transform.0[5] = y - m[1];
}
fn mode(s: &Sizing, axis: usize) -> SizeMode {
    if axis == 0 { s.width } else { s.height }
}
const SPACE_BETWEEN_NEGATIVE_GAP_CLAMP: bool = true;

fn distribution(align: Align, free: f64, count: usize, gap: f64, min_extent: f64) -> (f64, f64) {
    match align {
        Align::SpaceBetween if count > 1 => {
            let gap = if SPACE_BETWEEN_NEGATIVE_GAP_CLAMP && free < 0. {
                (gap + free / (count - 1) as f64).max(-min_extent.max(0.))
            } else {
                gap + free.max(0.) / (count - 1) as f64
            };
            (0., gap)
        }
        Align::SpaceAround if count > 0 => {
            let free = free.max(0.);
            (free / count as f64 / 2., gap + free / count as f64)
        }
        Align::SpaceEvenly => {
            let free = free.max(0.);
            (free / (count + 1) as f64, gap + free / (count + 1) as f64)
        }
        _ => (align.offset(free), gap),
    }
}
fn distribution_for_stack(
    align: Align,
    free: f64,
    count: usize,
    gap: f64,
    min_extent: f64,
    sketch_stack: bool,
) -> (f64, f64) {
    if !sketch_stack {
        return distribution(align, free, count, gap, min_extent);
    }
    // Official Sketch 2026.4.2 (#4616):
    // - Auto-distributed main-axis modes ignore allGuttersGap and clamp overflow to gap = 0.
    // - Center and End use signed overflow alignment.
    match align {
        Align::SpaceBetween if count > 1 => (0., free.max(0.) / (count - 1) as f64),
        Align::SpaceAround if count > 0 => {
            let free = free.max(0.);
            (free / count as f64 / 2., free / count as f64)
        }
        Align::SpaceEvenly => {
            let free = free.max(0.);
            (free / (count + 1) as f64, free / (count + 1) as f64)
        }
        Align::Center | Align::UnsafeCenter => (free / 2., gap),
        Align::End | Align::UnsafeEnd => (free, gap),
        _ => (align.offset(free), gap),
    }
}
fn fit_relative_line(
    doc: &mut Document,
    ids: &[String],
    axis: usize,
    capacity: f64,
    gap: f64,
    outset: impl Fn(&str) -> [f64; 4],
    sketch_stack: bool,
) {
    let mut space = capacity - gap * ids.len().saturating_sub(1) as f64;
    let mut requested = 0.;
    // (id, desired_local_size, projected_extent, min_projected_extent, fixed_part, coeff, local_min, local_max)
    let mut relative = Vec::new();
    // Relative children whose local relative axis projects ~0 onto the container
    // axis (e.g. 90° rotated in Figma AABB mode) must apply their own local size
    // without ever mutating the orthogonal Fixed axis (#4617).
    let mut uncoupled = Vec::new();
    for id in ids {
        let node = &doc.nodes[id];
        let border = outset(id);
        if let Some((size, extent, coeff)) =
            relative_size_with_mode(node, axis, capacity, border, sketch_stack)
        {
            if coeff <= 1e-9 {
                space -= extent;
                uncoupled.push((id, size));
            } else {
                let s = node.sizing_ref();
                let (local_min, local_max) = if axis == 0 {
                    (s.min_width, s.max_width)
                } else {
                    (s.min_height, s.max_height)
                };
                let fixed_part = (extent - coeff * size).max(0.);
                let minimum = coeff * local_min + fixed_part;
                relative.push((
                    id, size, extent, minimum, fixed_part, coeff, local_min, local_max,
                ));
                requested += extent;
            }
        } else if mode(&node.sizing_value(), axis) == SizeMode::Fill {
            space -= box_limits(node, axis, border, sketch_stack).0;
        } else {
            space -= box_metrics(node, border, sketch_stack)[axis + 2];
        }
    }
    for (id, size) in uncoupled {
        resize_axis(doc.nodes.get_mut(id).unwrap(), axis, size);
    }
    if requested <= space || requested == 0. {
        for (id, size, _, _, _, _, _, _) in relative {
            resize_axis(doc.nodes.get_mut(id).unwrap(), axis, size);
        }
        return;
    }
    // Shrink proportionally if the requested widths and fixed siblings
    // overrun the line. Remove items at their minimum before distributing
    // the remaining space. Resize ONLY the authored relative local axis so
    // rotated children never mutate a Fixed orthogonal axis (#4617).
    let minimum_fraction = |extent: f64, minimum: f64| {
        if extent > 0. { minimum / extent } else { 0. }
    };
    relative.sort_by(|a, b| minimum_fraction(b.2, b.3).total_cmp(&minimum_fraction(a.2, a.3)));
    let mut remaining = relative.as_slice();
    while let Some((&(id, size, extent, minimum, _, _, local_min, _), rest)) =
        remaining.split_first()
    {
        if extent * (space.max(0.) / requested.max(f64::MIN_POSITIVE)) >= minimum {
            break;
        }
        let node = doc.nodes.get_mut(id).unwrap();
        if extent > minimum + 1e-9 {
            resize_axis(node, axis, local_min);
        } else {
            resize_axis(node, axis, size);
        }
        space -= minimum;
        requested -= extent;
        remaining = rest;
    }
    let scale = (space.max(0.) / requested.max(f64::MIN_POSITIVE)).min(1.);
    for &(id, size, extent, minimum, fixed_part, coeff, local_min, local_max) in remaining {
        let n = doc.nodes.get_mut(id).unwrap();
        if scale < 1. && extent > minimum + 1e-9 {
            let target_local = ((extent * scale - fixed_part) / coeff).clamp(local_min, local_max);
            resize_axis(n, axis, target_local);
        } else {
            resize_axis(n, axis, size);
        }
    }
}
fn enforce_stack_layout_invariants(
    doc: &Document,
    frame: &str,
    children_before: &[String],
) -> Result<(), String> {
    enforce_node_layout_invariants(&doc.nodes, frame, children_before)
}
fn enforce_node_layout_invariants(
    nodes: &crate::scene::DocumentNodes,
    frame: &str,
    children_before: &[String],
) -> Result<(), String> {
    let violation = |what: &str| Err(format!("Stack layout invariant violated: {what}"));
    let f = &nodes[frame];
    if f.children != children_before {
        return violation("child order must stay stable across a solve");
    }
    if ![f.width, f.height]
        .iter()
        .all(|v| v.is_finite() && *v >= 0.)
    {
        return violation("container size must stay finite and non-negative");
    }
    for id in children_before {
        let n = &nodes[id];
        if ![n.width, n.height]
            .iter()
            .all(|v| v.is_finite() && *v >= 0.)
            || n.transform.0.iter().any(|v| !v.is_finite())
        {
            return violation(&format!(
                "child {id} must keep finite non-negative geometry"
            ));
        }
    }
    Ok(())
}

/// First text baseline in a layer's own coordinate space, including text
/// nested in ordinary frames/groups (buttons). Non-text layers return None so
/// a Fill-height divider cannot define the row baseline.
fn first_text_baseline_local<F: TextMetrics>(
    fonts: &F,
    doc: &Document,
    id: &str,
    depth: usize,
) -> Result<Option<f64>, String> {
    let Some(node) = doc.nodes.get(id) else {
        return Ok(None);
    };
    if !node.visible {
        return Ok(None);
    }
    if let Some(baseline) = fonts.first_text_baseline(node)? {
        return Ok(Some(baseline));
    }
    if depth >= 16
        || (node.instance.is_none() && !matches!(node.kind.as_str(), "frame" | "group" | "section"))
    {
        return Ok(None);
    }
    for child in &node.children {
        let Some(child_node) = doc.nodes.get(child) else {
            continue;
        };
        if !child_node.visible {
            continue;
        }
        if let Some(local) = first_text_baseline_local(fonts, doc, child, depth + 1)? {
            return Ok(Some(
                child_node.transform.0[3] * local + child_node.transform.0[5],
            ));
        }
    }
    Ok(None)
}

fn flex<F: TextMetrics>(
    doc: &mut Document,
    id: &str,
    l: &Layout,
    fonts: Option<&F>,
) -> Result<(), String> {
    let children_before = doc.nodes[id].children.clone();
    let n = &doc.nodes[id];
    let sketch_stack = crate::interop::is_sketch_stack(doc, n);
    let sketch_auto_spaced = sketch_stack
        && matches!(
            l.justify,
            Align::SpaceBetween | Align::SpaceAround | Align::SpaceEvenly
        );
    let effective_gap = if sketch_auto_spaced { 0. } else { l.gap };
    let axis = usize::from(l.mode == Flow::Vertical);
    let cross = 1 - axis;
    let mut sizing = n.sizing_value();
    let mut relative_axes = [false; 2];
    let mut has_hidden_flow_children = false;
    let mut ids: Vec<_> = n
        .children
        .iter()
        .filter(|id| {
            let c = &doc.nodes[*id];
            let sizing = c.sizing_value();
            let out_of_flow_mask = c.mask && c.mask_type.as_deref() != Some("shape");
            let eligible = !sizing.absolute && !out_of_flow_mask;
            let included = eligible && (c.visible || crate::interop::sketch_reserves_space(doc, c));
            if eligible && !included {
                has_hidden_flow_children = true;
            }
            relative_axes[0] |= included && sizing.width == SizeMode::Relative;
            relative_axes[1] |= included && sizing.height == SizeMode::Relative;
            included
        })
        .cloned()
        .collect();
    if l.reverses_flow() {
        ids.reverse();
    }
    let has_flow_children = !ids.is_empty();
    let inset = if l.borders_affect_layout {
        border_inset_sides(&doc.nodes[id])
    } else {
        [0.; 4]
    };
    let borders: BTreeMap<_, [f64; 4]> = if l.borders_affect_layout {
        ids.iter()
            .filter_map(|id| {
                let border = border_outset_sides(&doc.nodes[id]);
                border.iter().any(|&v| v > 0.).then(|| (id.clone(), border))
            })
            .collect()
    } else {
        BTreeMap::new()
    };
    let outset = |id: &str| borders.get(id).copied().unwrap_or([0.; 4]);
    // Resolve the hug/fill dependency explicitly, as a fixed parent axis for
    // this pass. Keep the authored Hug mode on the node: the inspector and
    // Sketch export must still see Hug, and the geometry is identical because
    // `sizing` is the local, resolved view of that axis.
    // In Sketch Stacks (#4618), a Fit cross-axis with at least one non-Fill
    // sibling still hugs the non-Fill siblings (and Fill min bounds) before
    // stretching Fill siblings to match.
    for a in 0..2 {
        let has_fill = ids
            .iter()
            .any(|id| mode(&doc.nodes[id].sizing_value(), a) == SizeMode::Fill);
        let sketch_cross_hug_with_non_fill = sketch_stack
            && a == cross
            && ids
                .iter()
                .any(|id| mode(&doc.nodes[id].sizing_value(), a) != SizeMode::Fill);
        if mode(&sizing, a) == SizeMode::Hug
            && ((has_fill && !sketch_cross_hug_with_non_fill) || (l.wrap && a == axis))
        {
            if a == 0 {
                sizing.width = SizeMode::Fixed
            } else {
                sizing.height = SizeMode::Fixed
            }
        }
    }
    let pad_start = [l.padding[3] + inset[3], l.padding[0] + inset[0]];
    let pad_end = [l.padding[1] + inset[1], l.padding[2] + inset[2]];
    if relative_axes[cross] {
        let parent = &doc.nodes[id];
        let cross_size = if cross == 0 {
            parent.width
        } else {
            parent.height
        };
        let capacity = (cross_size - pad_start[cross] - pad_end[cross]).max(0.);
        for child in &ids {
            if let Some((size, _, _)) = relative_size_with_mode(
                &doc.nodes[child],
                cross,
                capacity,
                outset(child),
                sketch_stack,
            ) {
                resize_axis(doc.nodes.get_mut(child).unwrap(), cross, size);
            }
        }
    }
    let main = if axis == 0 {
        n_width(doc, id)
    } else {
        doc.nodes[id].height
    };
    let capacity = (main - pad_start[axis] - pad_end[axis]).max(0.);
    let mut lines: Vec<Vec<String>> = vec![Vec::new()];
    let mut used = 0.;
    for child in ids {
        let c = &doc.nodes[&child];
        let border = outset(&child);
        let natural = if mode(&c.sizing_value(), axis) == SizeMode::Fill {
            box_limits(c, axis, border, sketch_stack).0
        } else {
            relative_size_with_mode(c, axis, capacity, border, sketch_stack).map_or_else(
                || box_metrics(c, border, sketch_stack)[axis + 2],
                |(_, extent, _)| extent,
            )
        };
        let row = lines.last_mut().unwrap();
        if l.wrap && !row.is_empty() && used + effective_gap + natural > capacity + 1e-7 {
            lines.push(vec![child]);
            used = natural;
        } else {
            if !row.is_empty() {
                used += effective_gap
            }
            used += natural;
            row.push(child);
        }
    }
    let intrinsic_main = lines
        .iter()
        .map(|line| {
            line.iter()
                .map(|c| box_metrics(&doc.nodes[c], outset(c), sketch_stack)[axis + 2])
                .sum::<f64>()
                + effective_gap * line.len().saturating_sub(1) as f64
        })
        .fold(0., f64::max);
    // A percentage needs a definite reference. Keep the current container
    // extent on that axis while it has relative children.
    // Hug computes the container's local dimension directly (`resize` clamps to
    // local min/max), never parent-space projected `limits()`.
    // In Sketch Stacks (#4618), hiding all flow children collapses the Fit main
    // axis down to padding while leaving the cross axis at its current extent.
    let sketch_all_hidden_main = sketch_stack && !has_flow_children && has_hidden_flow_children;
    if (has_flow_children || sketch_all_hidden_main)
        && mode(&sizing, axis) == SizeMode::Hug
        && !relative_axes[axis]
    {
        let extent = intrinsic_main + pad_start[axis] + pad_end[axis];
        let p = doc.nodes.get_mut(id).unwrap();
        if axis == 0 {
            resize(p, extent, p.height)
        } else {
            resize(p, p.width, extent)
        }
    }
    let main = if axis == 0 {
        doc.nodes[id].width
    } else {
        doc.nodes[id].height
    };
    let capacity = (main - pad_start[axis] - pad_end[axis]).max(0.);
    for line in &lines {
        if relative_axes[axis] {
            fit_relative_line(
                doc,
                line,
                axis,
                capacity,
                effective_gap,
                outset,
                sketch_stack,
            );
        }
        let sizes = box_fill_sizes(
            &doc.nodes,
            line,
            axis,
            capacity,
            effective_gap,
            outset,
            sketch_stack,
        );
        for (child, extent) in line.iter().zip(sizes) {
            if mode(&doc.nodes[child].sizing_value(), axis) == SizeMode::Fill {
                box_fit_axis(
                    doc.nodes.get_mut(child).unwrap(),
                    axis,
                    extent,
                    outset(child),
                    sketch_stack,
                );
            }
        }
    }
    let sketch_lines = l
        .sketch_wrap_alignment
        .filter(|_| l.wrap && l.align_content.is_none());
    let fill_lines: Vec<bool> = lines
        .iter()
        .map(|line| {
            line.iter()
                .any(|child| mode(&doc.nodes[child].sizing_value(), cross) == SizeMode::Fill)
        })
        .collect();
    let wrapped_cross_fill = lines.len() > 1
        && sketch_lines.is_none()
        && l.align_content.is_none()
        && mode(&doc.nodes[id].sizing_value(), cross) != SizeMode::Hug
        && !relative_axes[cross]
        && fill_lines.iter().any(|&has_fill| has_fill);
    let sketch_hug_cross = sketch_stack && mode(&sizing, cross) == SizeMode::Hug;
    let mut line_cross: Vec<f64> = lines
        .iter()
        .enumerate()
        .map(|(row, line)| {
            let row_fills = wrapped_cross_fill && fill_lines[row];
            let sketch_hug_row_has_non_fill = sketch_hug_cross
                && line
                    .iter()
                    .any(|c| mode(&doc.nodes[c].sizing_value(), cross) != SizeMode::Fill);
            line.iter()
                .map(|c| {
                    let node = &doc.nodes[c];
                    let border = outset(c);
                    let s = node.sizing_value();
                    let cross_mode = mode(&s, cross);
                    let align = s.align_self.unwrap_or(l.align);
                    if (row_fills
                        && (cross_mode == SizeMode::Fill
                            || (align == Align::Stretch && cross_mode != SizeMode::Relative)))
                        || (sketch_hug_row_has_non_fill && cross_mode == SizeMode::Fill)
                    {
                        box_limits(node, cross, border, sketch_stack).0
                    } else {
                        box_metrics(node, border, sketch_stack)[cross + 2]
                    }
                })
                .fold(0., f64::max)
        })
        .collect();
    // A baseline row can need more height than its tallest individual box:
    // reserve the largest ascent and descent on each wrapped line.
    let mut baselines = BTreeMap::new();
    let mut bottom_baselines = BTreeMap::new();
    let mut row_baselines = Vec::new();
    if l.align == Align::Baseline {
        row_baselines.resize(lines.len(), 0.0f64);
        let resources;
        let fonts = match fonts {
            Some(fonts) => fonts,
            None => {
                resources = F::from_resources(&doc.fonts)?;
                &resources
            }
        };
        for (index, line) in lines.iter().enumerate() {
            let mut descent = 0.0f64;
            let mut text_found = false;
            let mut non_text: Vec<(&str, f64, f64)> = Vec::new();
            for child in line {
                let node = &doc.nodes[child];
                if node.sizing.as_ref().is_some_and(|s| s.align_self.is_some()) {
                    continue;
                }
                let m = metrics(node, outset(child));
                if let Some(local) = first_text_baseline_local(fonts, doc, child, 0)? {
                    let distance = node.transform.0[3] * local - m[1];
                    row_baselines[index] = row_baselines[index].max(distance);
                    descent = descent.max(m[3] - distance);
                    baselines.insert(child.as_str(), distance);
                    text_found = true;
                    continue;
                }
                let cross_mode = mode(&node.sizing_value(), cross);
                if matches!(cross_mode, SizeMode::Fill | SizeMode::Relative) {
                    continue;
                }
                let align = node.sizing_value().align_self.unwrap_or(l.align);
                if align == Align::Stretch {
                    continue;
                }
                non_text.push((child.as_str(), m[cross + 2], m[3]));
            }
            if text_found {
                for (child, extent, box_height) in non_text {
                    row_baselines[index] = row_baselines[index].max(extent);
                    descent = descent.max(box_height - extent);
                    bottom_baselines.insert(child, ());
                }
            }
            line_cross[index] = line_cross[index].max(row_baselines[index] + descent);
        }
    }
    let intrinsic_cross =
        line_cross.iter().sum::<f64>() + l.line_gap * lines.len().saturating_sub(1) as f64;
    if has_flow_children && mode(&sizing, cross) == SizeMode::Hug && !relative_axes[cross] {
        let extent = intrinsic_cross + pad_start[cross] + pad_end[cross];
        let p = doc.nodes.get_mut(id).unwrap();
        if cross == 0 {
            resize(p, extent, p.height)
        } else {
            resize(p, p.width, extent)
        }
    }
    let cross_extent = if cross == 0 {
        doc.nodes[id].width
    } else {
        doc.nodes[id].height
    };
    let cross_capacity = (cross_extent - pad_start[cross] - pad_end[cross]).max(0.);
    if lines.len() == 1 && sketch_lines.is_none() {
        line_cross[0] = cross_capacity;
    } else if wrapped_cross_fill && cross_capacity > intrinsic_cross {
        // A fixed-cross wrapped stack distributes its remaining cross space
        // evenly across lines carrying `cross: fill` children so they stretch
        // idempotently without feeding previous stretched dimensions back in.
        let fill_line_count = fill_lines.iter().filter(|&&has_fill| has_fill).count();
        let extra = (cross_capacity - intrinsic_cross) / fill_line_count as f64;
        for (span, &has_fill) in line_cross.iter_mut().zip(&fill_lines) {
            if has_fill {
                *span += extra;
            }
        }
    }
    let occupied_cross =
        line_cross.iter().sum::<f64>() + l.line_gap * lines.len().saturating_sub(1) as f64;
    let free = if sketch_lines.is_some() || l.align_content.is_some() {
        cross_capacity - intrinsic_cross
    } else {
        cross_capacity - occupied_cross
    };
    let (line_offset, effective_line_gap) = if let Some(alignment) = sketch_lines {
        // 238420 centers or trails the whole block even on overflow.
        // Distribution adds positive slack to the authored cross-axis gap.
        match alignment {
            Align::Center => (free / 2., l.line_gap),
            Align::End => (free, l.line_gap),
            _ => distribution(alignment, free.max(0.), lines.len(), l.line_gap, 0.),
        }
    } else if lines.len() <= 1 {
        (0., l.line_gap)
    } else if l.align_content == Some(Align::SpaceBetween) {
        let sum: f64 = line_cross.iter().sum();
        (
            0.,
            (cross_capacity - sum).max(0.) / (lines.len() - 1) as f64,
        )
    } else {
        (l.align.offset(free), l.line_gap)
    };
    let mut cross_cursor = pad_start[cross] + line_offset;
    for (row, (line, span)) in lines.iter().zip(line_cross).enumerate() {
        let total = line
            .iter()
            .map(|c| box_metrics(&doc.nodes[c], outset(c), sketch_stack)[axis + 2])
            .sum::<f64>()
            + effective_gap * line.len().saturating_sub(1) as f64;
        let min_extent = line
            .iter()
            .map(|c| box_metrics(&doc.nodes[c], outset(c), sketch_stack)[axis + 2])
            .fold(f64::INFINITY, f64::min)
            .max(0.);
        let (offset, gap) = distribution_for_stack(
            l.justify,
            capacity - total,
            line.len(),
            effective_gap,
            min_extent,
            sketch_stack,
        );
        let mut cursor = pad_start[axis] + offset;
        for child in line {
            let c = doc.nodes.get_mut(child).unwrap();
            let border = outset(child);
            let s = c.sizing_value();
            let align = s.align_self.unwrap_or(l.align);
            let cross_mode = mode(&s, cross);
            if cross_mode == SizeMode::Fill
                || (align == Align::Stretch && cross_mode != SizeMode::Relative)
            {
                box_fit_axis(c, cross, span, border, sketch_stack)
            }
            let m = box_metrics(c, border, sketch_stack);
            let shift = match baselines.get(child.as_str()) {
                Some(distance) => row_baselines[row] - distance,
                None if bottom_baselines.contains_key(child.as_str()) => {
                    row_baselines[row] - m[cross + 2]
                }
                None if sketch_stack => match align {
                    Align::Center | Align::UnsafeCenter => (span - m[cross + 2]) / 2.,
                    Align::End | Align::UnsafeEnd => span - m[cross + 2],
                    _ => align.offset(span - m[cross + 2]),
                },
                None => align.offset(span - m[cross + 2]),
            };
            let mut p = [0., 0.];
            p[axis] = cursor;
            p[cross] = cross_cursor + shift;
            box_place(c, p[0], p[1], border, sketch_stack);
            cursor += m[axis + 2] + gap;
        }
        cross_cursor += span + effective_line_gap;
    }
    enforce_stack_layout_invariants(doc, id, &children_before)
}
fn n_width(doc: &Document, id: &str) -> f64 {
    doc.nodes[id].width
}
fn grid(doc: &mut Document, id: &str, l: &Layout) -> Result<(), String> {
    grid_with_tracks(doc, id, l).map(|_| ())
}

pub fn grid_tracks(doc: &Document, id: &str) -> Result<(Vec<f64>, Vec<f64>), String> {
    doc.validate()?;
    let n = doc.nodes.get(id).ok_or("Grid frame missing")?;
    let layout = n
        .layout
        .as_ref()
        .filter(|l| l.mode == Flow::Grid)
        .ok_or("Not a grid frame")?
        .clone();
    // Grid tracks consume only this frame and its direct children. Keep the
    // original full admission above, but never clone unrelated islands merely
    // to answer a read-only overlay query.
    let mut nodes = n
        .children
        .iter()
        .chain(std::iter::once(&n.id))
        .map(|id| (id.clone(), doc.nodes[id].clone()))
        .collect();
    grid_node_tracks(&mut nodes, id, &layout)
}

/// A read-only grid projection has the frame and its direct layout boxes.
/// The authored document and its resource graph are never installed here.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn projected_grid_tracks(
    mut nodes: crate::scene::DocumentNodes,
    id: &str,
) -> Result<(Vec<f64>, Vec<f64>, Layout), String> {
    let frame = nodes.get(id).ok_or("Grid frame missing")?;
    let layout = frame
        .layout
        .as_deref()
        .filter(|l| l.mode == Flow::Grid)
        .ok_or("Not a grid frame")?
        .clone();
    let children: std::collections::BTreeSet<_> =
        frame.children.iter().map(String::as_str).collect();
    if children.len() != frame.children.len()
        || children.len() + 1 != nodes.len()
        || children.contains(id)
        || children.iter().any(|child| nodes.get(*child).is_none())
    {
        return Err("Invalid grid projection".into());
    }
    for (key, node) in nodes.iter() {
        if key != &node.id
            || (key != id && !node.children.is_empty())
            || [node.width, node.height]
                .iter()
                .any(|n| !n.is_finite() || !(0. ..=1e7).contains(n))
            || node
                .transform
                .0
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1e7)
        {
            return Err("Invalid grid projection geometry".into());
        }
        node.validate_layout()?;
    }
    let (columns, rows) = grid_node_tracks(&mut nodes, id, &layout)?;
    Ok((columns, rows, layout))
}

fn anchor(position: f64, size: f64, old: f64, new: f64, mode: Anchor) -> (f64, f64) {
    match mode {
        Anchor::Start => (position, size),
        Anchor::Center => (position + (new - old) / 2., size),
        Anchor::End => (position + new - old, size),
        Anchor::Stretch => (position, (size + new - old).max(0.01)),
        Anchor::Scale => (
            constraint_projection::proportional_map(position, old, new),
            constraint_projection::proportional_map(size, old, new).max(0.01),
        ),
    }
}

fn constrained_axis(
    position: f64,
    size: f64,
    old: f64,
    new: f64,
    opcode: ConstraintOpcode,
    legacy_bits: Option<u8>,
    relative: Option<(f64, f64, f64)>,
) -> (f64, f64) {
    let Some(mode) = opcode.anchor_mode() else {
        return (position, size);
    };
    if let Some((extent, min, max)) = relative {
        // Official Sketch 2026.4.2 modern Frame Pin + Relative semantics (#4619):
        // - Pin.All (Stretch): pinning both margins overrides Relative sizing.
        // - Pin.Min (Start) / Pin.Max (End): keep the pinned margin fixed and
        //   scale size proportionally to the remaining unpinned parent span
        //   `(new - margin) / (old - margin)` when the parent resizes.
        // - Pin.None (Scale): scale center and size proportionally with parent.
        match mode {
            Anchor::Stretch => {
                return (position, (size + new - old).clamp(min, max));
            }
            Anchor::Start => {
                if (old - new).abs() > 1e-9 {
                    let old_avail = old - position;
                    let new_avail = new - position;
                    let next = if old_avail > 1e-6 && new_avail > 0. {
                        (size * new_avail / old_avail).clamp(min, max)
                    } else if old_avail > 1e-6 {
                        min
                    } else {
                        extent
                    };
                    return (position, next);
                }
                return (position, extent);
            }
            Anchor::End => {
                let trailing = old - (position + size);
                if (old - new).abs() > 1e-9 {
                    let old_avail = old - trailing;
                    let new_avail = new - trailing;
                    let next = if old_avail > 1e-6 && new_avail > 0. {
                        (size * new_avail / old_avail).clamp(min, max)
                    } else if old_avail > 1e-6 {
                        min
                    } else {
                        extent
                    };
                    return (new - trailing - next, next);
                }
                return (new - trailing - extent, extent);
            }
            Anchor::Center => {
                return (position + (new - old + size - extent) / 2., extent);
            }
            Anchor::Scale => {
                if let Some(bits) = legacy_bits.filter(|bits| matches!(bits, 3 | 6))
                    && let Ok(geometry) =
                        crate::sketch::pin_flexible_edge(position, size, old, new, extent, bits)
                {
                    return geometry;
                }
                let start = constraint_projection::proportional_map(position + size / 2., old, new)
                    - extent / 2.;
                return (start, extent);
            }
        }
    }
    if old != new
        && let Some(bits) = legacy_bits
    {
        // Bits 3 and 6 pin one edge and scale size with the parent. The strict
        // solver rejects a result that leaves the parent; falling through to
        // Scale would move the pinned edge.
        let solved = if matches!(bits, 3 | 5 | 6) {
            crate::sketch::pin_axis(position, size, old, new, bits).ok()
        } else {
            crate::sketch::resize_legacy_axis(position, size, old, new, bits).ok()
        };
        if let Some(geometry) = solved {
            return geometry;
        }
    }
    anchor(position, size, old, new, mode)
}
/// A pose changes no dimensions. Reuse is allowed only when the real anchor
/// operations (including cancellation and minimum-size rules) keep every bit.
pub(crate) fn pose_constraint_fixed(
    node: &crate::scene::Node,
    parent: Option<&crate::scene::Node>,
    page_root: bool,
) -> bool {
    let Some(c) = &node.constraints else {
        return true;
    };
    let Some(parent) = parent else {
        return page_root;
    };
    let same = |a: f64, b: f64| a.to_bits() == b.to_bits();
    let (Some(w), Some(h)) = (c.reference_width, c.reference_height) else {
        return false;
    };
    if !same(w, parent.width) || !same(h, parent.height) {
        return false;
    }
    let (x, width) = anchor(
        node.transform.0[4],
        node.width,
        w,
        parent.width,
        c.horizontal,
    );
    let (y, height) = anchor(
        node.transform.0[5],
        node.height,
        h,
        parent.height,
        c.vertical,
    );
    same(x, node.transform.0[4])
        && same(y, node.transform.0[5])
        && same(width, node.width)
        && same(height, node.height)
}
/// Resize the editable boxes within a Graphic. Keep a rotated child's basis
/// and appearance so Sketch can represent it as its original layer type.
fn resize_graphic_member(
    doc: &mut Document,
    id: &str,
    sx: f64,
    sy: f64,
    parent_width: f64,
    parent_height: f64,
) {
    let node = doc.nodes.get_mut(id).unwrap();
    let (old_width, old_height) = (node.width, node.height);
    let center = node
        .transform
        .point(crate::math::Point::new(old_width * 0.5, old_height * 0.5));
    let (mut width, mut height) = (old_width * sx, old_height * sy);
    if node.kind == "text" {
        // Graphic resizing moves the measured text box by its center.
        // Hug axes are still sized by text layout, including wrapping.
        let sizing = node.sizing_value();
        if sizing.width == SizeMode::Hug {
            width = old_width;
        }
        if sizing.height == SizeMode::Hug {
            height = old_height;
        }
    }
    resize(node, width, height);
    let (width, height) = (node.width, node.height);
    let [a, b, c, d, _, _] = node.transform.0;
    node.transform.0[4] = center.x * sx - (a * width + c * height) * 0.5;
    node.transform.0[5] = center.y * sy - (b * width + d * height) * 0.5;
    // Sketch Graphics scale the visible material too: corner radii, stroke
    // widths, shadows, type and nested Stack metrics.
    let style = (sx.abs() * sy.abs()).sqrt();
    if style.is_finite() && style > 0. {
        node.radii = node.radii.map(|radius| radius * style);
        node.corner_radius *= style;
        // A fixed text box follows the Graphic box without growing its type.
        // Hug text has no independent box, so its type participates in the
        // proportional scale.
        let sizing = node.sizing_value();
        // Non-uniform scaling cannot scale glyphs on two axes without
        // distorting them. Uniform Graphic scaling (the 2× Athens manual case)
        // scales Hug type; fixed text boxes keep their type at any ratio.
        let uniform = (sx.abs() - sy.abs()).abs() <= 1e-9 * sx.abs().max(sy.abs()).max(1.);
        if node.kind != "text"
            || (uniform && (sizing.width == SizeMode::Hug || sizing.height == SizeMode::Hug))
        {
            node.font_size *= style;
            if let Some(text) = node.text_style.as_mut() {
                text.letter_spacing *= style;
                text.paragraph_spacing *= style;
                text.paragraph_indent *= style;
                if let Some(line) = text.line_height_pixels.as_mut() {
                    *line *= style;
                }
            }
        }
        for stroke in &mut node.strokes {
            stroke.width *= style;
            if let Some(weights) = stroke.side_weights.as_mut() {
                for weight in weights.iter_mut() {
                    *weight *= style;
                }
            }
        }
        if let Some(weights) = node.stroke_weights.as_mut() {
            for weight in weights.iter_mut() {
                *weight *= style;
            }
        }
        for effect in &mut node.effects {
            effect.radius *= style;
            effect.spread *= style;
            effect.x *= sx;
            effect.y *= sy;
        }
        if let Some(layout) = node.layout.as_mut() {
            layout.padding = [
                layout.padding[0] * sy,
                layout.padding[1] * sx,
                layout.padding[2] * sy,
                layout.padding[3] * sx,
            ];
            let primary = if layout.mode == Flow::Vertical {
                sy
            } else {
                sx
            };
            layout.gap *= primary;
            layout.line_gap *= if layout.mode == Flow::Vertical {
                sx
            } else {
                sy
            };
        }
    }
    if let Some(c) = &mut node.constraints {
        c.reference_width = Some(parent_width);
        c.reference_height = Some(parent_height);
    }
    let next_x = if old_width.abs() > 1e-9 {
        width / old_width
    } else {
        1.
    };
    let next_y = if old_height.abs() > 1e-9 {
        height / old_height
    } else {
        1.
    };
    let children = node.children.clone();
    for child in children {
        resize_graphic_member(doc, &child, next_x, next_y, width, height);
    }
}

/// Authored Sketch rotation and flips, when they still describe this node.
fn authored_sketch_frame(doc: &Document, node: &Node) -> Option<([f64; 4], f64, [bool; 2])> {
    let value: serde_json::Value = serde_json::from_str(crate::interop::sketch_binding(
        doc,
        node,
        "sketchSourceTransform",
    )?)
    .ok()?;
    let frame = value.get("frame")?.as_array()?;
    if frame.len() != 4 {
        return None;
    }
    let source_frame = [
        frame[0].as_f64()?,
        frame[1].as_f64()?,
        frame[2].as_f64()?,
        frame[3].as_f64()?,
    ];
    let matrix = value.get("matrix")?.as_array()?;
    if matrix.len() != 6 {
        return None;
    }
    let mut source_matrix = [0.; 6];
    for (index, item) in matrix.iter().enumerate() {
        source_matrix[index] = item.as_f64()?;
    }
    let rotation = value.get("rotation")?.as_f64()?;
    let flip = value.get("flip")?.as_array()?;
    if flip.len() != 2 {
        return None;
    }
    let flip = [flip[0].as_bool()?, flip[1].as_bool()?];
    let source_composed = crate::sketch::geometry::layer_transform(source_frame, rotation, flip);
    if source_composed
        .0
        .iter()
        .zip(source_matrix)
        .any(|(left, right)| (left - right).abs() > 1e-4)
    {
        return None;
    }
    let current = node.transform.0;
    if (source_frame[2] - node.width).abs() <= 1e-6
        && (source_frame[3] - node.height).abs() <= 1e-6
        && source_matrix
            .iter()
            .zip(current)
            .all(|(left, right)| (left - right).abs() <= 1e-6)
    {
        return Some((source_frame, rotation, flip));
    }
    if source_matrix[..4]
        .iter()
        .zip(&current[..4])
        .any(|(left, right)| (left - right).abs() > 1e-6)
    {
        return None;
    }
    let placed = [
        current[4] - node.width / 2. + current[0] * node.width / 2. + current[2] * node.height / 2.,
        current[5] - node.height / 2.
            + current[1] * node.width / 2.
            + current[3] * node.height / 2.,
        node.width,
        node.height,
    ];
    let composed = crate::sketch::geometry::layer_transform(placed, rotation, flip);
    if composed
        .0
        .iter()
        .zip(current)
        .any(|(left, right)| (left - right).abs() > 1e-4)
    {
        return None;
    }
    Some((placed, rotation, flip))
}

/// Frame solved for a rotated or flipped layer. Identity stays on the
/// translation path so the common pin does not pay for a trig round trip.
fn rigid_pin_frame(doc: &Document, node: &Node) -> Option<([f64; 4], f64, [bool; 2])> {
    if node.transform.0[..4] == [1., 0., 0., 1.] {
        return None;
    }
    authored_sketch_frame(doc, node).or_else(|| {
        crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
    })
}

fn is_quarter_turn(t: Transform) -> bool {
    let [a, b, c, d, _, _] = t.0;
    a.abs() < 1e-6 && d.abs() < 1e-6 && (b.abs() - 1.).abs() < 1e-6 && (c.abs() - 1.).abs() < 1e-6
}

fn is_transparent_constraint_group(doc: &Document, node: &Node) -> bool {
    if node.kind != "group"
        || node.graphic
        || node.instance.is_some()
        || node.boolean_operation.is_some()
        || crate::sketch_smart_layout::has_model(doc, node)
    {
        return false;
    }
    let [a, b, c, d, _, _] = node.transform.0;
    (a - 1.).abs() < 1e-6 && b.abs() < 1e-6 && c.abs() < 1e-6 && (d - 1.).abs() < 1e-6
}

fn is_frame_scoped_constraint(constraint: &Constraints) -> bool {
    constraint.frame_scoped == Some(true)
}

/// Apply enclosing frame constraints to frame-scoped descendants inside
/// transparent Figma/Sketch groups (#3169). Legacy member constraints without
/// the marker stay group-local and are solved by the group's own constrain
/// pass (#3210 review). Returns `true` if any frame-scoped member was solved.
#[allow(clippy::too_many_arguments)]
fn constrain_transparent_group_members(
    doc: &mut Document,
    group_id: &str,
    offset_x: f64,
    offset_y: f64,
    frame_w: f64,
    frame_h: f64,
    use_master_source: bool,
) -> bool {
    let Some(group_snapshot) = doc.nodes.get(group_id).cloned() else {
        return false;
    };
    let next_ox = offset_x + group_snapshot.transform.0[4];
    let next_oy = offset_y + group_snapshot.transform.0[5];
    let mut handled_any = false;

    for child_id in &group_snapshot.children {
        let Some(child_ref) = doc.nodes.get(child_id) else {
            continue;
        };
        if is_transparent_constraint_group(doc, child_ref) {
            if constrain_transparent_group_members(
                doc,
                child_id,
                next_ox,
                next_oy,
                frame_w,
                frame_h,
                use_master_source,
            ) {
                handled_any = true;
            }
            continue;
        }
        let Some(c) = child_ref.constraints.clone() else {
            continue;
        };
        if !is_frame_scoped_constraint(&c) {
            continue;
        }
        handled_any = true;
        let [legacy_x, legacy_y] =
            crate::interop::sketch_resize_axes(doc, child_ref, use_master_source);
        let rigid_frame = rigid_pin_frame(doc, child_ref);
        let horizontal = ConstraintOpcode::from_anchor(0, c.horizontal);
        let vertical = ConstraintOpcode::from_anchor(1, c.vertical);
        let ref_w = c.reference_width.unwrap_or(frame_w);
        let ref_h = c.reference_height.unwrap_or(frame_h);
        let n = doc.nodes.get_mut(child_id).unwrap();
        if is_quarter_turn(n.transform) {
            let [_, b, c_m, _, tx, ty] = n.transform.0;
            let min_x = next_ox + tx + (c_m * n.height).min(0.);
            let min_y = next_oy + ty + (b * n.width).min(0.);
            let visual_w = c_m.abs() * n.height;
            let visual_h = b.abs() * n.width;
            let (nx, new_visual_w) =
                constrained_axis(min_x, visual_w, ref_w, frame_w, horizontal, legacy_x, None);
            let (ny, new_visual_h) =
                constrained_axis(min_y, visual_h, ref_h, frame_h, vertical, legacy_y, None);
            let moved = (nx - min_x).abs() > 1e-6
                || (ny - min_y).abs() > 1e-6
                || (new_visual_w - visual_w).abs() > 1e-6
                || (new_visual_h - visual_h).abs() > 1e-6;
            if moved {
                let nw = (new_visual_h / b.abs()).max(0.01);
                let nh = (new_visual_w / c_m.abs()).max(0.01);
                resize(n, nw, nh);
                n.transform.0[4] = (nx - next_ox) - (c_m * n.height).min(0.);
                n.transform.0[5] = (ny - next_oy) - (b * n.width).min(0.);
                if n.bindings.contains_key("sketchSourceTransform")
                    && let Some((frame, rotation, flip)) =
                        crate::sketch::geometry::frame_placement(n.transform, n.width, n.height)
                {
                    n.bindings.insert(
                        "sketchSourceTransform".into(),
                        serde_json::json!({
                            "frame": frame,
                            "rotation": rotation,
                            "flip": flip,
                            "matrix": n.transform.0,
                        })
                        .to_string(),
                    );
                }
            }
        } else if let Some((frame, rotation, flip)) = rigid_frame {
            let (fx, nw) = constrained_axis(
                next_ox + frame[0],
                frame[2],
                ref_w,
                frame_w,
                horizontal,
                legacy_x,
                None,
            );
            let (fy, nh) = constrained_axis(
                next_oy + frame[1],
                frame[3],
                ref_h,
                frame_h,
                vertical,
                legacy_y,
                None,
            );
            let local_x = fx - next_ox;
            let local_y = fy - next_oy;
            let moved = (local_x - frame[0]).abs() > 1e-6
                || (local_y - frame[1]).abs() > 1e-6
                || (nw - frame[2]).abs() > 1e-6
                || (nh - frame[3]).abs() > 1e-6;
            if moved {
                resize(n, nw, nh);
                n.transform = crate::sketch::geometry::layer_transform(
                    [local_x, local_y, n.width, n.height],
                    rotation,
                    flip,
                );
                if n.bindings.contains_key("sketchSourceTransform") {
                    n.bindings.insert(
                        "sketchSourceTransform".into(),
                        serde_json::json!({
                            "frame": [local_x, local_y, n.width, n.height],
                            "rotation": rotation,
                            "flip": flip,
                            "matrix": n.transform.0,
                        })
                        .to_string(),
                    );
                }
            }
        } else {
            let (fx, nw) = constrained_axis(
                next_ox + n.transform.0[4],
                n.width,
                ref_w,
                frame_w,
                horizontal,
                legacy_x,
                None,
            );
            let (fy, nh) = constrained_axis(
                next_oy + n.transform.0[5],
                n.height,
                ref_h,
                frame_h,
                vertical,
                legacy_y,
                None,
            );
            n.transform.0[4] = fx - next_ox;
            n.transform.0[5] = fy - next_oy;
            resize(n, nw, nh);
        }
        let mut updated = c;
        updated.reference_width = Some(frame_w);
        updated.reference_height = Some(frame_h);
        n.constraints = Some(updated);
    }
    handled_any
}

fn independently_resized_symbol_instance(
    doc: &Document,
    id: &str,
    smart_layout: &crate::sketch_smart_layout::SmartLayoutCache,
    smart_reflowed: &std::collections::HashSet<String>,
) -> bool {
    if smart_reflowed.contains(id) {
        return false;
    }
    let Some(node) = doc.nodes.get(id) else {
        return false;
    };
    let Some(instance) = node.instance.as_deref() else {
        return false;
    };
    let Some(master) = doc.nodes.get(&instance.component_id) else {
        return false;
    };
    let size_differs =
        (node.width - master.width).abs() > 1e-6 || (node.height - master.height).abs() > 1e-6;
    if !size_differs {
        return false;
    }
    // A Smart Layout symbol instance whose cross-axis matches master and whose
    // children differ from baseline via instance overrides (or already-reflowed
    // .sketch import) is owned by Smart Layout unless the user explicitly
    // overrode the root box size (#4567).
    if smart_layout.has_model(node)
        && let Some(axis) = smart_layout.active_axis(id)
    {
        let cross_differs = if axis == 0 {
            (node.height - master.height).abs() > 1e-6
        } else {
            (node.width - master.width).abs() > 1e-6
        };
        let explicit_root_size = instance
            .overrides
            .get("$root")
            .is_some_and(|f| f.contains_key("width") || f.contains_key("height"));
        let has_child_overrides =
            instance.overrides.keys().any(|k| k != "$root") || !instance.property_values.is_empty();
        if !cross_differs
            && !explicit_root_size
            && has_child_overrides
            && smart_layout.children_changed(doc, id)
        {
            return false;
        }
    }
    true
}

fn constrain(
    doc: &mut Document,
    parent: &str,
    smart_layout: &crate::sketch_smart_layout::SmartLayoutCache,
    smart_reflowed: &std::collections::HashSet<String>,
) {
    let p = &doc.nodes[parent];
    if p.children.is_empty() {
        return;
    }
    // Figma Sections never move or scale their frames when the section is
    // resized. Its children have no constraints to apply.
    if p.kind == "section" {
        return;
    }
    let (w, h) = (p.width, p.height);
    let graphic = p.graphic;
    // A Smart Layout group owns its direct children's main-axis geometry.
    // Legacy resize masks on those children must not fight the reflow when a
    // hidden sibling shrinks the group. A resized symbol instance has already
    // materialized its placement box, so its own resize rules still apply.
    let independently_resized =
        independently_resized_symbol_instance(doc, parent, smart_layout, smart_reflowed);
    if smart_layout.has_model(p) && !independently_resized {
        return;
    }
    let flow = p.layout.as_ref().is_some_and(|l| l.mode != Flow::None);
    let parent_is_frame = p.kind == "frame";
    let use_master_source = crate::interop::sketch_responsive_instance(doc, p)
        || p.instance_origin.is_some()
        || independently_resized;
    let children = p.children.clone();
    for id in children {
        if graphic {
            let mut c = doc.nodes[&id].constraints.clone().unwrap_or_default();
            let sx = w / c.reference_width.unwrap_or(w);
            let sy = h / c.reference_height.unwrap_or(h);
            if sx != 1. || sy != 1. {
                resize_graphic_member(doc, &id, sx, sy, w, h);
            }
            if c.reference_width != Some(w)
                || c.reference_height != Some(h)
                || doc.nodes[&id].constraints.is_none()
            {
                c.reference_width = Some(w);
                c.reference_height = Some(h);
                doc.nodes.get_mut(&id).unwrap().constraints = Some(c);
            }
            continue;
        }
        let (in_flow, is_transparent_group) = {
            let child_ref = &doc.nodes[&id];
            let out_of_flow_mask =
                child_ref.mask && child_ref.mask_type.as_deref() != Some("shape");
            let in_flow = flow && !child_ref.sizing_value().absolute && !out_of_flow_mask;
            let is_transparent_group =
                parent_is_frame && !in_flow && is_transparent_constraint_group(doc, child_ref);
            (in_flow, is_transparent_group)
        };
        if is_transparent_group
            && constrain_transparent_group_members(doc, &id, 0., 0., w, h, use_master_source)
        {
            continue;
        }
        let child_ref = &doc.nodes[&id];
        if !parent_is_frame
            && child_ref
                .constraints
                .as_ref()
                .is_some_and(is_frame_scoped_constraint)
        {
            // Frame-scoped group members were already solved by their
            // enclosing frame pass. Never reapply them against a group box.
            continue;
        }
        let relative_in_frame = parent_is_frame && !in_flow;
        if child_ref.constraints.is_none()
            && !(relative_in_frame
                && child_ref
                    .sizing
                    .as_ref()
                    .is_some_and(Sizing::has_relative_sizing))
        {
            continue;
        }
        if in_flow
            && let Some(c) = &child_ref.constraints
            && c.reference_width == Some(w)
            && c.reference_height == Some(h)
        {
            continue;
        }
        let [legacy_x, legacy_y] = if in_flow {
            [None; 2]
        } else {
            crate::interop::sketch_resize_axes(doc, child_ref, use_master_source)
        };
        let rigid_frame = if in_flow {
            None
        } else {
            rigid_pin_frame(doc, child_ref)
        };
        let n = doc.nodes.get_mut(&id).unwrap();
        let [relative_width, relative_height] = if relative_in_frame {
            let s = n.sizing_ref();
            let rw =
                relative_size(n, 0, w, [0.; 4]).map(|(size, _)| (size, s.min_width, s.max_width));
            let rh =
                relative_size(n, 1, h, [0.; 4]).map(|(size, _)| (size, s.min_height, s.max_height));
            [rw, rh]
        } else {
            [None; 2]
        };
        if let Some(mut c) = n.constraints.clone() {
            if !in_flow {
                let ref_w = c.reference_width.unwrap_or(w);
                let ref_h = c.reference_height.unwrap_or(h);
                let resized_x = (ref_w - w).abs() > 1e-9;
                let resized_y = (ref_h - h).abs() > 1e-9;
                let horizontal = ConstraintOpcode::from_anchor(0, c.horizontal);
                let vertical = ConstraintOpcode::from_anchor(1, c.vertical);
                // A 90°/270° rotated layer maps local Y onto parent X and local X
                // onto parent Y; solve parent constraints on the visual box so
                // horizontal stretch/scale never stretches the perpendicular axis.
                if is_quarter_turn(n.transform) {
                    let [_, b, c_m, _, tx, ty] = n.transform.0;
                    let min_x = tx + (c_m * n.height).min(0.);
                    let min_y = ty + (b * n.width).min(0.);
                    let visual_w = c_m.abs() * n.height;
                    let visual_h = b.abs() * n.width;
                    let (nx, new_visual_w) = constrained_axis(
                        min_x,
                        visual_w,
                        ref_w,
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (ny, new_visual_h) = constrained_axis(
                        min_y,
                        visual_h,
                        ref_h,
                        h,
                        vertical,
                        legacy_y,
                        relative_height,
                    );
                    let moved = (nx - min_x).abs() > 1e-6
                        || (ny - min_y).abs() > 1e-6
                        || (new_visual_w - visual_w).abs() > 1e-6
                        || (new_visual_h - visual_h).abs() > 1e-6;
                    if moved {
                        let nw = (new_visual_h / b.abs()).max(0.01);
                        let nh = (new_visual_w / c_m.abs()).max(0.01);
                        resize(n, nw, nh);
                        n.transform.0[4] = nx - (c_m * n.height).min(0.);
                        n.transform.0[5] = ny - (b * n.width).min(0.);
                        if n.bindings.contains_key("sketchSourceTransform")
                            && let Some((frame, rotation, flip)) =
                                crate::sketch::geometry::frame_placement(
                                    n.transform,
                                    n.width,
                                    n.height,
                                )
                        {
                            n.bindings.insert(
                                "sketchSourceTransform".into(),
                                serde_json::json!({
                                    "frame": frame,
                                    "rotation": rotation,
                                    "flip": flip,
                                    "matrix": n.transform.0,
                                })
                                .to_string(),
                            );
                        }
                    }
                    if let Some(sizing) = n.sizing.as_mut() {
                        if resized_x
                            && relative_width.is_some()
                            && matches!(c.horizontal, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && w > 0.
                        {
                            sizing.width_ratio =
                                Some((new_visual_w / w).clamp(0., MAX_RELATIVE_RATIO));
                        }
                        if resized_y
                            && relative_height.is_some()
                            && matches!(c.vertical, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && h > 0.
                        {
                            sizing.height_ratio =
                                Some((new_visual_h / h).clamp(0., MAX_RELATIVE_RATIO));
                        }
                    }
                } else if let Some((frame, rotation, flip)) = rigid_frame {
                    // Rotation and flips are around the frame center. Scaling the
                    // baked translation moves the pinned edge with the whole axis.
                    let (x, nw) = constrained_axis(
                        frame[0],
                        frame[2],
                        ref_w,
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        frame[1],
                        frame[3],
                        ref_h,
                        h,
                        vertical,
                        legacy_y,
                        relative_height,
                    );
                    let moved = (x - frame[0]).abs() > 1e-6
                        || (y - frame[1]).abs() > 1e-6
                        || (nw - frame[2]).abs() > 1e-6
                        || (nh - frame[3]).abs() > 1e-6;
                    if moved {
                        resize(n, nw, nh);
                        n.transform = crate::sketch::geometry::layer_transform(
                            [x, y, n.width, n.height],
                            rotation,
                            flip,
                        );
                        if n.bindings.contains_key("sketchSourceTransform") {
                            n.bindings.insert(
                                "sketchSourceTransform".into(),
                                serde_json::json!({
                                    "frame": [x, y, n.width, n.height],
                                    "rotation": rotation,
                                    "flip": flip,
                                    "matrix": n.transform.0,
                                })
                                .to_string(),
                            );
                        }
                    }
                    if let Some(sizing) = n.sizing.as_mut() {
                        if resized_x
                            && relative_width.is_some()
                            && matches!(c.horizontal, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && w > 0.
                        {
                            sizing.width_ratio = Some((n.width / w).clamp(0., MAX_RELATIVE_RATIO));
                        }
                        if resized_y
                            && relative_height.is_some()
                            && matches!(c.vertical, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && h > 0.
                        {
                            sizing.height_ratio =
                                Some((n.height / h).clamp(0., MAX_RELATIVE_RATIO));
                        }
                    }
                } else {
                    let (x, nw) = constrained_axis(
                        n.transform.0[4],
                        n.width,
                        ref_w,
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        n.transform.0[5],
                        n.height,
                        ref_h,
                        h,
                        vertical,
                        legacy_y,
                        relative_height,
                    );
                    n.transform.0[4] = x;
                    n.transform.0[5] = y;
                    resize(n, nw, nh);
                    if let Some(sizing) = n.sizing.as_mut() {
                        if resized_x
                            && relative_width.is_some()
                            && matches!(c.horizontal, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && w > 0.
                        {
                            sizing.width_ratio = Some((n.width / w).clamp(0., MAX_RELATIVE_RATIO));
                        }
                        if resized_y
                            && relative_height.is_some()
                            && matches!(c.vertical, Anchor::Start | Anchor::End | Anchor::Stretch)
                            && h > 0.
                        {
                            sizing.height_ratio =
                                Some((n.height / h).clamp(0., MAX_RELATIVE_RATIO));
                        }
                    }
                }
            }
            c.reference_width = Some(w);
            c.reference_height = Some(h);
            n.constraints = Some(c);
        } else if relative_width.is_some() || relative_height.is_some() {
            resize(
                n,
                relative_width.map_or(n.width, |(size, _, _)| size),
                relative_height.map_or(n.height, |(size, _, _)| size),
            );
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_runs: Option<Vec<crate::font::TextRun>>,
    pub transform: Transform,
    pub width: f64,
    pub height: f64,
    pub network: Option<std::sync::Arc<crate::scene::Network>>,
    pub vector_geometry: Option<std::sync::Arc<crate::vector_geometry::VectorGeometry>>,
    pub sizing: Option<Sizing>,
    pub constraints: Option<Constraints>,
}
fn state(doc: &Document) -> Vec<(Transform, f64, f64)> {
    doc.nodes
        .values()
        .map(|n| (n.transform, n.width, n.height))
        .collect()
}
/// Place children of auto-layout frames whose item spacing was just sampled.
/// Callers restore tracked nodes afterwards so position keyframes win.
pub(crate) fn reflow_animated_stacks<F: TextMetrics>(
    doc: &mut Document,
    ids: &[String],
    fonts: Option<&F>,
) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    if ids.len() == 1 {
        let id = ids[0].as_str();
        let Some(layout) = doc.nodes.get(id).and_then(|n| n.layout.clone()) else {
            return Ok(());
        };
        match layout.mode {
            Flow::Horizontal | Flow::Vertical => flex(doc, id, &layout, fonts)?,
            Flow::Grid => grid(doc, id, &layout)?,
            Flow::None => {}
        }
        return Ok(());
    }
    let ordered: Vec<String> = {
        let mut parent = std::collections::HashMap::<&str, &str>::with_capacity(doc.nodes.len());
        for (id, node) in &doc.nodes {
            for child in &node.children {
                parent.insert(child.as_str(), id.as_str());
            }
        }
        let mut ranked: Vec<_> = ids
            .iter()
            .map(String::as_str)
            .filter(|id| doc.nodes.contains_key(*id))
            .map(|id| {
                let mut depth = 0usize;
                let mut at = id;
                while let Some(&next) = parent.get(at) {
                    depth += 1;
                    at = next;
                    if depth > 64 {
                        break;
                    }
                }
                (std::cmp::Reverse(depth), id)
            })
            .collect();
        ranked.sort_unstable();
        ranked.into_iter().map(|(_, id)| id.to_owned()).collect()
    };
    for id in ordered {
        let Some(layout) = doc.nodes[&id].layout.clone() else {
            continue;
        };
        match layout.mode {
            Flow::Horizontal | Flow::Vertical => flex(doc, &id, &layout, fonts)?,
            Flow::Grid => grid(doc, &id, &layout)?,
            Flow::None => {}
        }
    }
    Ok(())
}
/// Concentric corners use the transformed child box in the nearest
/// Frame/Graphic's coordinates. Resolve parent first after layout settles.
pub(crate) fn resolve_auto_corners(
    doc: &mut Document,
    roots: Option<&std::collections::BTreeSet<String>>,
) {
    if doc.schema_version < 38 || !doc.nodes.values().any(|n| n.auto_corners) {
        return;
    }
    #[derive(Clone, Copy)]
    struct Container {
        width: f64,
        height: f64,
        radius: f64,
        smoothing: f64,
        style: Option<crate::scene::CornerStyle>,
        relative: Transform,
    }
    impl Container {
        fn child_radius(&self, n: &Node) -> Option<f64> {
            let [a, b, c, d, x, y] = self.relative.0;
            let scale = a.hypot(b);
            // A shear or unequal scale has no single equivalent local
            // radius. Keep the authored geometry for such a transform.
            if !scale.is_finite()
                || scale <= 0.
                || (c.hypot(d) / scale - 1.).abs() > 1e-10
                || ((a / scale) * (c / scale) + (b / scale) * (d / scale)).abs() > 1e-10
            {
                return None;
            }
            if self.radius == crate::interop::MAX_SKETCH_RADIUS {
                return Some(self.radius);
            }
            let dx = a * n.width;
            let dy = b * n.width;
            let ex = c * n.height;
            let ey = d * n.height;
            let left = x + dx.min(0.) + ex.min(0.);
            let right = self.width - (x + dx.max(0.) + ex.max(0.));
            let top = y + dy.min(0.) + ey.min(0.);
            let bottom = self.height - (y + dy.max(0.) + ey.max(0.));
            if ![left, right, top, bottom].iter().all(|v| v.is_finite()) {
                return None;
            }
            let inset = left.min(right).min(top).min(bottom).max(0.);
            let radius = (self.radius - inset).max(0.) / scale;
            (radius.is_finite() && radius <= crate::interop::MAX_SKETCH_RADIUS).then_some(radius)
        }
    }
    let mut stack: Vec<(String, Option<Container>)> = doc
        .pages
        .iter()
        .flat_map(|p| &p.children)
        .filter(|id| roots.is_none_or(|r| r.contains(*id)))
        .map(|id| (id.clone(), None))
        .collect();
    let mut seen = std::collections::HashSet::new();
    while let Some((id, mut parent)) = stack.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some(n) = doc.nodes.get(&id) else {
            continue;
        };
        if let Some(p) = &mut parent {
            p.relative = p.relative.concat(n.transform);
            if n.auto_corners
                && (matches!(n.kind.as_str(), "rectangle" | "frame")
                    || n.kind == "group" && n.instance.is_some())
                && let Some(radius) = p.child_radius(n)
                && (n.corner_styles.is_some()
                    || n.radii != [radius; 4]
                    || n.corner_style != p.style
                    || n.smoothing != p.smoothing)
            {
                let node = doc.nodes.get_mut(&id).expect("concentric child");
                node.radii = [radius; 4];
                node.corner_style = p.style;
                node.corner_styles = None;
                node.smoothing = p.smoothing;
            }
        }
        let n = &doc.nodes[&id];
        if n.kind == "frame" {
            // Sketch 238420 uses the largest authored radius, even when
            // the shape's fitted radius is smaller than the authored one.
            parent = Some(Container {
                width: n.width,
                height: n.height,
                radius: n.radii.into_iter().fold(0., f64::max),
                smoothing: n.smoothing,
                style: n.corner_style,
                relative: Transform::default(),
            });
        }
        stack.extend(n.children.iter().map(|child| (child.clone(), parent)));
    }
}

pub fn resolve<F: TextMetrics>(doc: &mut Document, fonts: &F) -> Result<(), String> {
    resolve_roots(doc, fonts, None)
}
pub(crate) fn resolve_roots<F: TextMetrics>(
    doc: &mut Document,
    fonts: &F,
    roots: Option<&std::collections::BTreeSet<String>>,
) -> Result<(), String> {
    resolve_with_smart_layout(doc, fonts, roots, true)
}

pub(crate) fn resolve_with_smart_layout<F: TextMetrics>(
    doc: &mut Document,
    fonts: &F,
    roots: Option<&std::collections::BTreeSet<String>>,
    reflow_smart: bool,
) -> Result<(), String> {
    if roots.is_none() {
        crate::code_blocks::resolve(doc)?;
    }
    fn order(doc: &Document, id: &str, out: &mut Vec<String>) {
        for c in &doc.nodes[id].children {
            order(doc, c, out)
        }
        out.push(id.to_owned());
    }
    let (ordered, smart_layout, needs_layout) = if roots.is_some() {
        let mut ordered = Vec::new();
        for p in &doc.pages {
            for id in &p.children {
                if roots.is_some_and(|roots| !roots.contains(id)) {
                    continue;
                }
                order(doc, id, &mut ordered)
            }
        }
        let smart_layout = crate::sketch_smart_layout::SmartLayoutCache::build(doc, Some(&ordered));
        let needs_layout = ordered.iter().any(|id| {
            let n = &doc.nodes[id];
            n.graphic
                || n.layout.is_some()
                || n.sizing.is_some()
                || n.constraints.is_some()
                || smart_layout.has_model(n)
        });
        (ordered, smart_layout, needs_layout)
    } else {
        let smart_layout = crate::sketch_smart_layout::SmartLayoutCache::build(doc, None);
        let needs_layout = doc.nodes.values().any(|n| {
            n.graphic
                || n.layout.is_some()
                || n.sizing.is_some()
                || n.constraints.is_some()
                || smart_layout.has_model(n)
        });
        let mut ordered = Vec::new();
        if needs_layout {
            ordered.reserve(doc.nodes.len());
            for p in &doc.pages {
                for id in &p.children {
                    order(doc, id, &mut ordered)
                }
            }
        }
        (ordered, smart_layout, needs_layout)
    };
    if !needs_layout {
        resolve_auto_corners(doc, roots);
        return if roots.is_none() {
            crate::connectors::resolve(doc)
        } else {
            Ok(())
        };
    }
    // Text, fonts, runs and text sizing limits are immutable during this solve.
    // Component/variable expansion does not run inside this solve. Retain two
    // scalars per constrained Hug text, keyed by this document's stable map ID;
    // discard them on return, before any subsequent edits or component rebuild.
    let scoped_state = |doc: &Document| {
        ordered
            .iter()
            .map(|id| {
                let n = &doc.nodes[id];
                (n.transform, n.width, n.height)
            })
            .collect::<Vec<_>>()
    };
    // FIG carries the measured text boxes. Use that measurement until an edit
    // changes the layout inputs or a parent supplies different dimensions.
    let mut source_text_boxes = BTreeMap::new();
    if let Some(layouts) = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
    {
        for id in &ordered {
            let n = &doc.nodes[id];
            if n.kind != "text" {
                continue;
            }
            let Some(source) = layouts.get(id).or_else(|| {
                n.instance_origin
                    .as_deref()
                    .and_then(|origin| crate::interop::fig_instance_text_layout(layouts, origin))
            }) else {
                continue;
            };
            if !matches!(
                source.get("format").and_then(serde_json::Value::as_str),
                Some("fig") | None
            ) {
                continue;
            }
            let width = source.get("width").and_then(serde_json::Value::as_f64);
            let height = source.get("height").and_then(serde_json::Value::as_f64);
            if width == Some(n.width)
                && height == Some(n.height)
                && crate::interop::text_layout_signature_matches(n, source)
            {
                source_text_boxes.insert(id.clone(), (n.width, n.height));
            }
        }
    }
    let retains_text_box =
        |id: &String, n: &Node| source_text_boxes.get(id) == Some(&(n.width, n.height));
    let mut text_measure_cache = std::collections::HashMap::new();
    let mut constrained_text_sizes = BTreeMap::new();
    let needs_text_size = |id: &String, n: &Node| -> bool {
        n.kind == "text"
            && !retains_text_box(id, n)
            && n.sizing
                .as_ref()
                .is_some_and(|s| s.width == SizeMode::Hug || s.height == SizeMode::Hug)
    };
    let mut initial_size = |id: &String, doc: &mut Document| -> Result<(), String> {
        let cur = &doc.nodes[id];
        if would_resize_noop(cur, cur.width, cur.height) && !needs_text_size(id, cur) {
            return Ok(());
        }
        let n = doc.nodes.get_mut(id).expect("layout node");
        resize(n, n.width, n.height);
        if !retains_text_box(id, n) && size_text_cached(n, fonts, &mut text_measure_cache)? {
            constrained_text_sizes.insert(id.clone(), (n.width, n.height));
        }
        Ok(())
    };
    if roots.is_some() {
        // Mutable iteration detaches a shared payload. Select the island
        // before getting mutable nodes, in the same key order as the full map.
        for id in ordered
            .iter()
            .cloned()
            .collect::<std::collections::BTreeSet<_>>()
        {
            initial_size(&id, doc)?;
        }
    } else {
        let all_ids: Vec<String> = doc.nodes.keys().cloned().collect();
        for id in &all_ids {
            initial_size(id, doc)?;
        }
    }
    let mut before = if roots.is_some() {
        scoped_state(doc)
    } else {
        state(doc)
    };
    let mut smart_reflowed = std::collections::HashSet::<String>::new();
    for _ in 0..68 {
        for id in ordered.iter().rev() {
            constrain(doc, id, &smart_layout, &smart_reflowed)
        }
        for id in &ordered {
            if let Some(&(width, height)) = constrained_text_sizes.get(id) {
                // Replay resizing, since parent constraints/stretch can change
                // the current dimensions between bottom-up layout passes.
                if !would_resize_noop(&doc.nodes[id], width, height) {
                    let n = doc.nodes.get_mut(id).expect("ordered node");
                    resize(n, width, height);
                }
            } else if needs_text_size(id, &doc.nodes[id]) {
                let n = doc.nodes.get_mut(id).expect("ordered node");
                size_text_cached(n, fonts, &mut text_measure_cache)?;
            }
            if let Some(l) = doc.nodes[id].layout.clone() {
                match l.mode {
                    Flow::None => {
                        if reflow_smart
                            && !independently_resized_symbol_instance(
                                doc,
                                id,
                                &smart_layout,
                                &smart_reflowed,
                            )
                            && smart_layout.reflow(doc, id)
                        {
                            smart_reflowed.insert(id.clone());
                        }
                    }
                    Flow::Horizontal | Flow::Vertical => flex(doc, id, &l, Some(fonts))?,
                    Flow::Grid => grid(doc, id, &l)?,
                }
            } else if reflow_smart
                && !independently_resized_symbol_instance(doc, id, &smart_layout, &smart_reflowed)
                && smart_layout.reflow(doc, id)
            {
                // Archived Sketch Smart Layout groups keep their own one-axis
                // reflow; an explicit stack above always wins. A resized
                // symbol instance keeps its placement frame instead of
                // replaying the master's intrinsic baseline.
                smart_reflowed.insert(id.clone());
            }
        }
        let mut converged = true;
        if roots.is_some() {
            for (prev, id) in before.iter_mut().zip(&ordered) {
                let n = &doc.nodes[id];
                let cur = (n.transform, n.width, n.height);
                if converged
                    && !(prev
                        .0
                        .0
                        .iter()
                        .zip(cur.0.0)
                        .all(|(a, b)| (a - b).abs() < 1e-7)
                        && (prev.1 - cur.1).abs() < 1e-7
                        && (prev.2 - cur.2).abs() < 1e-7)
                {
                    converged = false;
                }
                *prev = cur;
            }
        } else {
            for (prev, n) in before.iter_mut().zip(doc.nodes.values()) {
                let cur = (n.transform, n.width, n.height);
                if converged
                    && !(prev
                        .0
                        .0
                        .iter()
                        .zip(cur.0.0)
                        .all(|(a, b)| (a - b).abs() < 1e-7)
                        && (prev.1 - cur.1).abs() < 1e-7
                        && (prev.2 - cur.2).abs() < 1e-7)
                {
                    converged = false;
                }
                *prev = cur;
            }
        }
        if converged {
            resolve_auto_corners(doc, roots);
            return if roots.is_none() {
                crate::connectors::resolve(doc)
            } else {
                Ok(())
            };
        }
    }
    Err("Layout did not converge; inspect nested hug/fill sizing".into())
}
pub fn changes<F: TextMetrics>(json: &str, fonts: &F) -> Result<String, String> {
    crate::capacity::check_document_bytes(json.len())?;
    let mut doc: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
    // Code block syntax-highlight runs are derived from child text + language.
    // Clear stale runs before initial validation so shortening code text never
    // fails validation before `code_blocks::resolve` regenerates them.
    let code_text_ids: Vec<String> = doc
        .nodes
        .values()
        .filter(|n| {
            n.board
                .as_ref()
                .is_some_and(|b| b.kind == "code-block" && b.language.is_some())
        })
        .flat_map(|n| n.children.iter().cloned())
        .collect();
    for id in code_text_ids {
        if let Some(child) = doc.nodes.get_mut(&id)
            && child.kind == "text"
        {
            child.text_runs.clear();
        }
    }
    doc.validate()?;
    let fonts = fonts.with_resources(&doc.fonts)?;
    let before = doc.clone();
    resolve(&mut doc, &fonts)?;
    doc.validate()?;
    let patches: BTreeMap<_, _> = doc
        .nodes
        .iter()
        .filter(|(id, n)| before.nodes[*id] != **n)
        .map(|(id, n)| {
            (
                id,
                Patch {
                    text_runs: (before.nodes[id].text_runs != n.text_runs)
                        .then(|| n.text_runs.to_vec()),
                    transform: n.transform,
                    width: n.width,
                    height: n.height,
                    network: n.network.clone(),
                    vector_geometry: n.vector_geometry.clone(),
                    sizing: n.sizing.clone(),
                    constraints: n.constraints.clone(),
                },
            )
        })
        .collect();
    serde_json::to_string(&patches).map_err(|e| e.to_string())
}

#[cfg(test)]
mod text_anchor_direction_tests {
    use super::*;

    #[test]
    fn anchor_direction_uses_the_same_first_bidi_paragraph_rule_as_font_layout() {
        for (align, direction, text, expected) in [
            ("center", "auto", "中文 AB", 0.5),
            ("start", "ltr", "אב", 0.),
            ("end", "ltr", "中文 AB", 1.),
            ("start", "rtl", "中文 AB", 1.),
            ("end", "rtl", "中文 AB", 0.),
            ("start", "auto", "123 אב", 1.),
            ("end", "auto", "123 אב", 0.),
            ("start", "auto", "123 中文", 0.),
            ("end", "auto", "123 中文", 1.),
            ("start", "auto", "אב\nAB", 1.),
            ("start", "auto", "AB\nאב", 0.),
            ("start", "auto", "", 0.),
        ] {
            let node: Node = serde_json::from_value(serde_json::json!({
                "id":"text", "kind":"text", "text":text,"width":100,"height":40,
                "textStyle":{"align":align,"direction":direction}
            }))
            .unwrap();
            assert_eq!(
                text_anchor_factor(&node),
                expected,
                "{align}/{direction}/{text}"
            );
        }
    }
}

#[cfg(test)]
mod space_between_tests {
    use super::*;

    #[test]
    fn space_between_overflow_compresses_with_negative_gap() {
        // capacity 100, children 40+40+40 (total 120 with authored gap 0):
        // gap compresses to -10 so the line exactly fills the container.
        let (offset, gap) = distribution(Align::SpaceBetween, -20., 3, 0., 40.);
        assert!((offset - 0.).abs() < 1e-9);
        assert!((gap - -10.).abs() < 1e-9, "gap {gap} should be -10");
    }

    #[test]
    fn negative_gap_clamps_at_smallest_child() {
        // capacity 70, children 40+40+40: raw gap = -25, but the smallest
        // child is 40 wide so the clamp holds gap at -40 → no inversion,
        // children still tile without negative positions.
        let (_, gap) = distribution(Align::SpaceBetween, -50., 3, 0., 40.);
        assert!(
            (gap - -25.).abs() < 1e-9,
            "gap {gap} clamps at -min_extent/…"
        );
    }

    #[test]
    fn positive_free_still_expands() {
        let (offset, gap) = distribution(Align::SpaceBetween, 30., 4, 5., 10.);
        assert!((offset - 0.).abs() < 1e-9);
        assert!((gap - 15.).abs() < 1e-9, "gap {gap} should grow by 10");
    }

    #[test]
    fn other_justifies_never_go_negative() {
        assert_eq!(distribution(Align::Center, -100., 3, 4., 10.), (0., 4.));
        assert_eq!(distribution(Align::End, -100., 3, 4., 10.), (0., 4.));
        assert_eq!(distribution(Align::Start, -100., 3, 4., 10.), (0., 4.));
    }
}

#[cfg(test)]
mod hug_clamp_tests;

#[cfg(test)]
mod wrap_tests;

#[cfg(test)]
mod stack_invariant_tests;

#[cfg(test)]
mod grid_tests;

#[cfg(test)]
mod measured_truth_tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    #[test]
    fn shift_a_defaults_match_reference() {
        let l = Layout::default();
        assert!((l.gap - 8.).abs() < 1e-9, "gap {}", l.gap);
        assert!(l.padding.iter().all(|&p| (p - 16.).abs() < 1e-9));
    }

    /// Overflow truth: frame 300x141 fixed, three 120x55 children, gap 8,
    /// padding 16, vertical, wrap off, start/start. Children stack from the
    /// top-left and overflow the bottom edge without compression, clipping
    /// or reflow - child ys at 16, 79, 142 in frame space, the third
    /// starting exactly past the 141 boundary (measured, not inferred).
    #[test]
    fn fixed_height_overflow_matches_measured_truth() {
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 1,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut frame = sample_node("f", "frame");
        frame.width = 300.;
        frame.height = 141.;
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Vertical,
            gap: 8.,
            padding: [16.; 4],
            ..Default::default()
        }));
        for i in 0..3 {
            let mut c = sample_node(&format!("c{i}"), "rectangle");
            c.width = 120.;
            c.height = 55.;
            frame.children.push(format!("c{i}"));
            doc.nodes.insert(format!("c{i}"), c);
        }
        doc.nodes.insert("f".into(), frame);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["f".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        for (id, expect_y) in [("c0", 16.), ("c1", 79.), ("c2", 142.)] {
            let n = &doc.nodes[id];
            assert!(
                (n.transform.0[4] - 16.).abs() < 1e-9,
                "{id} x {} should be padding 16",
                n.transform.0[4]
            );
            assert!(
                (n.transform.0[5] - expect_y).abs() < 1e-9,
                "{id} y {} should be {expect_y}",
                n.transform.0[5]
            );
        }
        assert!(
            (doc.nodes["f"].height - 141.).abs() < 1e-9,
            "fixed height must not be re-hugged"
        );
    }

    #[test]
    fn wrapped_cross_fill_is_idempotent_and_reversible_on_shrink() {
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 38,
            "id": "d",
            "name": "wrap-fill",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
            "nodes": {
                "f": {
                    "id": "f",
                    "name": "Wrap",
                    "kind": "frame",
                    "width": 200.0,
                    "height": 400.0,
                    "sizing": {"width": "fixed", "height": "fixed"},
                    "layout": {
                        "mode": "horizontal",
                        "wrap": true,
                        "gap": 10.0,
                        "lineGap": 0.0,
                        "padding": [0.0, 0.0, 0.0, 0.0]
                    },
                    "children": ["w1", "w2"]
                },
                "w1": {
                    "id": "w1",
                    "name": "Row1",
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 40.0,
                    "sizing": {"width": "fixed", "height": "fill"}
                },
                "w2": {
                    "id": "w2",
                    "name": "Row2",
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 20.0,
                    "sizing": {"width": "fixed", "height": "fill"}
                }
            }
        }))
        .unwrap();
        let fonts = crate::font::Fonts::default();
        resolve(&mut doc, &fonts).unwrap();
        assert_eq!(
            (doc.nodes["w1"].height, doc.nodes["w2"].height),
            (200.0, 200.0)
        );
        let once = doc.clone();
        resolve(&mut doc, &fonts).unwrap();
        assert_eq!(doc, once);

        doc.nodes.get_mut("f").unwrap().height = 240.0;
        resolve(&mut doc, &fonts).unwrap();
        assert_eq!(
            (doc.nodes["w1"].height, doc.nodes["w2"].height),
            (120.0, 120.0)
        );
        let shrunk = doc.clone();
        resolve(&mut doc, &fonts).unwrap();
        assert_eq!(doc, shrunk);
    }
}

#[cfg(test)]
mod grid_read_scope_tests {
    use super::*;
    #[test]
    fn grid_query_matches_full_solve_without_mutating_authored_islands() {
        let mut frame = crate::facet::sample_node("grid", "frame");
        frame.width = 180.;
        frame.height = 160.;
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Grid,
            columns: 2,
            gap: 10.,
            line_gap: 20.,
            padding: [0.; 4],
            ..Layout::default()
        }));
        let mut nodes = BTreeMap::new();
        for i in 0..4 {
            let id = format!("child{i}");
            let mut n = crate::facet::sample_node(&id, "rectangle");
            n.width = 80.;
            n.height = 50. + i as f64 * 10.;
            frame.children.push(id.clone());
            nodes.insert(id, n);
        }
        nodes.insert(frame.id.clone(), frame);
        let mut cold = crate::facet::sample_node("cold", "frame");
        cold.width = 300.;
        cold.height = 200.;
        nodes.insert(cold.id.clone(), cold);
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":20,"id":"d","name":"grid","pages":[{"id":"p","name":"p","background":"#ffffff","children":["grid","cold"]}],"nodes":nodes})).unwrap();
        let original = serde_json::to_vec(&doc).unwrap();
        let l = doc.nodes["grid"].layout.as_ref().unwrap().clone();
        let expected = grid_with_tracks(&mut doc.clone(), "grid", &l).unwrap();
        assert_eq!(grid_tracks(&doc, "grid").unwrap(), expected);
        assert_eq!(serde_json::to_vec(&doc).unwrap(), original);
        doc.nodes.get_mut("cold").unwrap().opacity = f64::NAN;
        assert!(
            grid_tracks(&doc, "grid").is_err(),
            "unrelated invalid data still fails original admission"
        );
    }

    #[test]
    fn grid_minmax_tracks_and_justify_self_resolve_independently() {
        let fonts = crate::font::Fonts::new();
        // 1. minmax(150px, 1fr) + 1fr in 240px inner width -> iterative water-filling yields [150, 90].
        //    minmax(80px, 240px) hug track clamps small content to 80px and large content to 240px.
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 42,
            "id": "grid-minmax",
            "name": "Grid MinMax",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grid"]}],
            "nodes": {
                "grid": {
                    "id": "grid", "kind": "frame", "width": 250, "height": 300,
                    "children": ["c1", "c2", "c3"],
                    "layout": {
                        "mode": "grid", "columns": 2, "gap": 10, "lineGap": 10,
                        "padding": [0, 0, 0, 0], "align": "start", "justify": "start",
                        "gridColumns": [
                            {"mode": "flex", "value": 1, "min": 150},
                            {"mode": "flex", "value": 1}
                        ],
                        "gridRows": [
                            {"mode": "hug", "min": 80, "max": 240},
                            {"mode": "hug", "min": 60, "max": 120}
                        ]
                    }
                },
                "c1": {
                    "id": "c1", "kind": "rectangle", "width": 40, "height": 30,
                    "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "end", "alignSelf": "center"}
                },
                "c2": {
                    "id": "c2", "kind": "rectangle", "width": 30, "height": 30,
                    "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "center", "alignSelf": "stretch"}
                },
                "c3": {
                    "id": "c3", "kind": "rectangle", "width": 50, "height": 200,
                    "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "start", "alignSelf": "end"}
                }
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        resolve(&mut doc, &fonts).unwrap();

        // Inner width = 250 - 10 (gap) = 240 -> col 0 clamped to min 150, col 1 gets remaining 90.
        // Row 0 has c1 (h=30) -> min 80; Row 1 has c3 (h=200) -> max 120.
        let c1 = &doc.nodes["c1"];
        // c1 in col 0 (x=0, w=150) with justifySelf=end -> x = 150 - 40 = 110; row 0 (y=0, h=80) with alignSelf=center -> y = 25.
        assert!(
            (c1.transform.0[4] - 110.0).abs() < 1e-6,
            "c1.x={}",
            c1.transform.0[4]
        );
        assert!(
            (c1.transform.0[5] - 25.0).abs() < 1e-6,
            "c1.y={}",
            c1.transform.0[5]
        );

        let c2 = &doc.nodes["c2"];
        // c2 in col 1 (x=160, w=90) with justifySelf=center -> x = 160 + (90-30)/2 = 190, width stays 30 (not stretched!).
        // alignSelf=stretch -> height stretches to row 0 height 80!
        assert!((c2.width - 30.0).abs() < 1e-6, "c2.width={}", c2.width);
        assert!((c2.height - 80.0).abs() < 1e-6, "c2.height={}", c2.height);
        assert!(
            (c2.transform.0[4] - 190.0).abs() < 1e-6,
            "c2.x={}",
            c2.transform.0[4]
        );
        assert!(
            (c2.transform.0[5] - 0.0).abs() < 1e-6,
            "c2.y={}",
            c2.transform.0[5]
        );

        let c3 = &doc.nodes["c3"];
        // Row 1 starts at y = 80 + 10 = 90, height clamped to max 120; safe End clamps free space to 0.
        assert!((c3.transform.0[4] - 0.0).abs() < 1e-6);
        assert!((c3.transform.0[5] - 90.0).abs() < 1e-6);
        let (_, row_heights) = grid_tracks(&doc, "grid").unwrap();
        assert!((row_heights[0] - 80.0).abs() < 1e-6);
        assert!((row_heights[1] - 120.0).abs() < 1e-6);

        // 2. Uniform grid also honors justifySelf independently from alignSelf.
        let mut uniform: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 42,
            "id": "grid-uniform",
            "name": "Uniform",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
            "nodes": {
                "g": {
                    "id": "g", "kind": "frame", "width": 200, "height": 100,
                    "children": ["u1"],
                    "layout": {
                        "mode": "grid", "columns": 2, "gap": 0, "lineGap": 0,
                        "padding": [0, 0, 0, 0], "align": "start", "justify": "start", "fillRows": true
                    }
                },
                "u1": {
                    "id": "u1", "kind": "rectangle", "width": 20, "height": 20,
                    "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "end", "alignSelf": "center"}
                }
            }
        }))
        .unwrap();
        uniform.validate().unwrap();
        resolve(&mut uniform, &fonts).unwrap();
        assert!((uniform.nodes["u1"].transform.0[4] - 80.0).abs() < 1e-6);
        assert!((uniform.nodes["u1"].transform.0[5] - 40.0).abs() < 1e-6);

        // 3. Invalid minmax (min > max) and invalid justifySelf (baseline) fail closed.
        let bad_minmax: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 42,
            "id": "bad",
            "name": "Bad",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
            "nodes": {
                "g": {
                    "id": "g", "kind": "frame", "width": 200, "height": 100,
                    "layout": {
                        "mode": "grid", "columns": 1,
                        "gridColumns": [{"mode": "hug", "min": 200, "max": 100}]
                    }
                }
            }
        }))
        .unwrap();
        assert!(bad_minmax.validate().is_err());

        let bad_justify: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 42,
            "id": "bad2",
            "name": "Bad2",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["r"]}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 20, "height": 20,
                    "sizing": {"justifySelf": "baseline"}
                }
            }
        }))
        .unwrap();
        assert!(bad_justify.validate().is_err());
    }

    #[test]
    fn r5_4585_flipped_min_width_child_clamps_before_transform_and_group_member_supports_flip() {
        // 1. Horizontally flipped child with minWidth=80 in a frame shrinking 200 -> 140
        //    must stay visually pinned at left=20 (tx=100, visualMinX=20) instead of teleporting to -20.
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 16,
            "id": "r5-flip-minw",
            "name": "Flip MinW",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["frame"]}],
            "nodes": {
                "frame": {
                    "id": "frame", "kind": "frame", "width": 140., "height": 100.,
                    "children": ["child", "grp"]
                },
                "child": {
                    "id": "child", "kind": "rectangle", "width": 100., "height": 40.,
                    "transform": [-1., 0., 0., 1., 120., 20.],
                    "sizing": {"width": "fixed", "height": "fixed", "minWidth": 80., "maxWidth": 1e7, "minHeight": 0.01, "maxHeight": 1e7},
                    "constraints": {"horizontal": "stretch", "vertical": "start", "referenceWidth": 200., "referenceHeight": 100.}
                },
                "grp": {
                    "id": "grp", "kind": "group", "width": 100., "height": 40.,
                    "transform": [1., 0., 0., 1., 10., 50.],
                    "children": ["gchild"]
                },
                "gchild": {
                    "id": "gchild", "kind": "rectangle", "width": 100., "height": 40.,
                    "transform": [-1., 0., 0., 1., 110., 0.],
                    "sizing": {"width": "fixed", "height": "fixed", "minWidth": 80., "maxWidth": 1e7, "minHeight": 0.01, "maxHeight": 1e7},
                    "constraints": {"horizontal": "stretch", "vertical": "start", "referenceWidth": 200., "referenceHeight": 100., "frameScoped": true}
                }
            }
        }))
        .unwrap();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let child = &doc.nodes["child"];
        assert!(
            (child.width - 80.).abs() < 1e-6,
            "minWidth must clamp child.width to 80"
        );
        let visual_min_x = child.transform.0[4] + (child.transform.0[0] * child.width).min(0.);
        assert!(
            (visual_min_x - 20.).abs() < 1e-4,
            "flipped child must stay visually pinned at x=20, got {visual_min_x}"
        );

        let gchild = &doc.nodes["gchild"];
        assert!(
            (gchild.width - 80.).abs() < 1e-6,
            "group member minWidth must clamp to 80"
        );
        let g_visual_min_x =
            10. + gchild.transform.0[4] + (gchild.transform.0[0] * gchild.width).min(0.);
        assert!(
            (g_visual_min_x - 20.).abs() < 1e-4,
            "flipped group member must stay visually pinned at x=20, got {g_visual_min_x}"
        );
    }
}
