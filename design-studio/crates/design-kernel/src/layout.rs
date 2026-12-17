//! Responsive layout in document space. Shared by native rendering and WASM editing.
use crate::{
    constraint_projection::{self, ConstraintOpcode},
    math::Transform,
    scene::{Document, Node},
    text_model::TextMetrics,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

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
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "kebab-case", deny_unknown_fields)]
pub enum GridTrack {
    Fixed { value: f64 },
    Flex { value: f64 },
    Hug,
}
impl GridTrack {
    pub fn is_valid(self) -> bool {
        match self {
            Self::Fixed { value } => value.is_finite() && (0. ..=1e5).contains(&value),
            Self::Flex { value } => value.is_finite() && (0.01..=1e5).contains(&value),
            Self::Hug => true,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Layout {
    pub mode: Flow,
    pub gap: f64,
    pub line_gap: f64,
    pub padding: [f64; 4],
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
    pub justify: Align,
    pub align: Align,
    pub columns: usize,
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
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Sizing {
    pub width: SizeMode,
    pub height: SizeMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height_ratio: Option<f64>,
    pub min_width: f64,
    pub min_height: f64,
    pub max_width: f64,
    pub max_height: f64,
    pub absolute: bool,
    pub align_self: Option<Align>,
    pub column_span: usize,
    pub row_span: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_start: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_start: Option<usize>,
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
    pub horizontal: Anchor,
    pub vertical: Anchor,
    pub reference_width: Option<f64>,
    pub reference_height: Option<f64>,
    /// Figma group constraint edits are applied to member layers against the
    /// enclosing frame (#3169). Documents authored before that distinction
    /// keep their group-local constraint behaviour (#3210 review).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_scoped: Option<bool>,
}
impl Node {
    pub fn sizing_value(&self) -> Sizing {
        self.sizing.clone().unwrap_or_default()
    }
    pub fn validate_layout(&self) -> Result<(), String> {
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
                if ratio.is_some_and(|value| !valid(value, 0., 1.))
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
// Relative sizing sets the local dimension. Account for the transformed box
// when reserving its place in the line, like the other stack size modes.
fn relative_size(n: &Node, axis: usize, available: f64, border: [f64; 4]) -> Option<(f64, f64)> {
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
    Some((
        size,
        a.abs() * size + b.abs() * other + projected_outset_span(n, border)[axis],
    ))
}
fn resize_axis(n: &mut Node, axis: usize, size: f64) {
    if axis == 0 {
        resize(n, size, n.height)
    } else {
        resize(n, n.width, size)
    }
}
fn place(n: &mut Node, x: f64, y: f64, border: [f64; 4]) {
    let m = metrics(n, border);
    n.transform.0[4] = x - m[0];
    n.transform.0[5] = y - m[1];
}
// Project a local extent onto the stack axis as scale × size + cross + outset.
fn axis_projection(n: &Node, axis: usize, border: [f64; 4]) -> (f64, f64, f64) {
    let [a, b, c, d, _, _] = n.transform.0;
    let outset = projected_outset_span(n, border)[axis];
    if axis == 0 {
        (a.abs(), c.abs() * n.height, outset)
    } else {
        (d.abs(), b.abs() * n.width, outset)
    }
}
fn fit_axis(n: &mut Node, axis: usize, extent: f64, border: [f64; 4]) {
    let (coeff, other, outset) = axis_projection(n, axis, border);
    if coeff > 1e-9 {
        let size = ((extent - other - outset) / coeff).max(0.01);
        resize_axis(n, axis, size);
    }
}
fn mode(s: &Sizing, axis: usize) -> SizeMode {
    if axis == 0 { s.width } else { s.height }
}
fn limits(n: &Node, axis: usize, border: [f64; 4]) -> (f64, f64) {
    let s = n.sizing_value();
    let (scale, cross, outset) = axis_projection(n, axis, border);
    let (min, max) = if axis == 0 {
        (s.min_width, s.max_width)
    } else {
        (s.min_height, s.max_height)
    };
    (scale * min + cross + outset, scale * max + cross + outset)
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
fn fit_relative_line(
    doc: &mut Document,
    ids: &[String],
    axis: usize,
    capacity: f64,
    gap: f64,
    outset: impl Fn(&str) -> [f64; 4],
) {
    let mut space = capacity - gap * ids.len().saturating_sub(1) as f64;
    let mut requested = 0.;
    let mut relative = Vec::new();
    for id in ids {
        let node = &doc.nodes[id];
        let border = outset(id);
        if let Some((size, extent)) = relative_size(node, axis, capacity, border) {
            relative.push((id, size, extent, limits(node, axis, border).0));
            requested += extent;
        } else if mode(&node.sizing_value(), axis) == SizeMode::Fill {
            space -= limits(node, axis, border).0;
        } else {
            space -= metrics(node, border)[axis + 2];
        }
    }
    if requested <= space || requested == 0. {
        for (id, size, _, _) in relative {
            resize_axis(doc.nodes.get_mut(id).unwrap(), axis, size);
        }
        return;
    }
    // Shrink proportionally if the requested widths and fixed siblings
    // overrun the line. Remove items at their minimum before distributing
    // the remaining space. Fill takes any slack after relative sizes.
    let minimum_fraction = |extent: f64, minimum: f64| {
        if extent > 0. { minimum / extent } else { 0. }
    };
    relative.sort_by(|a, b| minimum_fraction(b.2, b.3).total_cmp(&minimum_fraction(a.2, a.3)));
    let mut remaining = relative.as_slice();
    while let Some((&(id, size, extent, minimum), rest)) = remaining.split_first() {
        if extent * (space.max(0.) / requested.max(f64::MIN_POSITIVE)) >= minimum {
            break;
        }
        let node = doc.nodes.get_mut(id).unwrap();
        if extent > minimum + 1e-9 {
            fit_axis(node, axis, minimum, outset(id));
        } else {
            resize_axis(node, axis, size);
        }
        space -= minimum;
        requested -= extent;
        remaining = rest;
    }
    let scale = (space.max(0.) / requested.max(f64::MIN_POSITIVE)).min(1.);
    for &(id, size, extent, minimum) in remaining {
        let n = doc.nodes.get_mut(id).unwrap();
        if scale < 1. && extent > minimum + 1e-9 {
            fit_axis(n, axis, extent * scale, outset(id));
        } else {
            resize_axis(n, axis, size);
        }
    }
}
fn fill_sizes(
    nodes: &crate::scene::DocumentNodes,
    ids: &[String],
    axis: usize,
    available: f64,
    gap: f64,
    outset: impl Fn(&str) -> [f64; 4],
) -> Vec<f64> {
    let mut active = Vec::new();
    let mut sizes: Vec<_> = ids
        .iter()
        .enumerate()
        .map(|(index, id)| {
            let n = &nodes[id];
            let sizing = n.sizing_value();
            if mode(&sizing, axis) == SizeMode::Fill {
                let (scale, cross, border) = axis_projection(n, axis, outset(id));
                let (min, max) = if axis == 0 {
                    (sizing.min_width, sizing.max_width)
                } else {
                    (sizing.min_height, sizing.max_height)
                };
                active.push((index, scale * min, scale * max));
                cross + border
            } else {
                metrics(n, outset(id))[axis + 2]
            }
        })
        .collect();
    let mut remaining =
        available - gap * ids.len().saturating_sub(1) as f64 - sizes.iter().sum::<f64>();
    while !active.is_empty() {
        let share = remaining / active.len() as f64;
        // A minimum constrains a child's share without giving it a head start.
        // If clamping overspends the line, freeze minima; if it underspends,
        // freeze maxima. The other side may become unconstrained on the next pass.
        let violation: f64 = active
            .iter()
            .map(|&(_, min, max)| share.clamp(min, max) - share)
            .sum();
        active.retain(|&(i, min, max)| {
            if violation == 0. || (violation > 0. && share < min) || (violation < 0. && share > max)
            {
                let size = share.clamp(min, max);
                sizes[i] += size;
                remaining -= size;
                false
            } else {
                true
            }
        });
    }
    sizes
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
    if let Some(baseline) = fonts.first_text_baseline(node)? {
        return Ok(Some(baseline));
    }
    if depth >= 16
        || node.instance.is_some()
        || !matches!(node.kind.as_str(), "frame" | "group" | "section")
    {
        return Ok(None);
    }
    for child in &node.children {
        if let Some(local) = first_text_baseline_local(fonts, doc, child, depth + 1)? {
            let child = &doc.nodes[child];
            return Ok(Some(child.transform.0[3] * local + child.transform.0[5]));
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
    let axis = usize::from(l.mode == Flow::Vertical);
    let cross = 1 - axis;
    let mut sizing = n.sizing_value();
    let mut relative_axes = [false; 2];
    let mut ids: Vec<_> = n
        .children
        .iter()
        .filter(|id| {
            let c = &doc.nodes[*id];
            let sizing = c.sizing_value();
            let out_of_flow_mask = c.mask && c.mask_type.as_deref() != Some("shape");
            let included = !sizing.absolute
                && !out_of_flow_mask
                && (c.visible || crate::interop::sketch_reserves_space(doc, c));
            relative_axes[0] |= included && sizing.width == SizeMode::Relative;
            relative_axes[1] |= included && sizing.height == SizeMode::Relative;
            included
        })
        .cloned()
        .collect();
    if l.reverses_flow() {
        ids.reverse();
    }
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
    for a in 0..2 {
        if mode(&sizing, a) == SizeMode::Hug
            && (ids
                .iter()
                .any(|id| mode(&doc.nodes[id].sizing_value(), a) == SizeMode::Fill)
                || (l.wrap && a == axis))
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
            if let Some((size, _)) =
                relative_size(&doc.nodes[child], cross, capacity, outset(child))
            {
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
            limits(c, axis, border).0
        } else {
            relative_size(c, axis, capacity, border)
                .map_or_else(|| metrics(c, border)[axis + 2], |(_, extent)| extent)
        };
        let row = lines.last_mut().unwrap();
        if l.wrap && !row.is_empty() && used + l.gap + natural > capacity + 1e-7 {
            lines.push(vec![child]);
            used = natural;
        } else {
            if !row.is_empty() {
                used += l.gap
            }
            used += natural;
            row.push(child);
        }
    }
    let intrinsic_main = lines
        .iter()
        .map(|line| {
            line.iter()
                .map(|c| metrics(&doc.nodes[c], outset(c))[axis + 2])
                .sum::<f64>()
                + l.gap * line.len().saturating_sub(1) as f64
        })
        .fold(0., f64::max);
    // A percentage needs a definite reference. Keep the current container
    // extent on that axis while it has relative children.
    // Hug computes the container's local dimension directly (`resize` clamps to
    // local min/max), never parent-space projected `limits()`.
    if mode(&sizing, axis) == SizeMode::Hug && !relative_axes[axis] {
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
            fit_relative_line(doc, line, axis, capacity, l.gap, outset);
        }
        let sizes = fill_sizes(&doc.nodes, line, axis, capacity, l.gap, outset);
        for (child, extent) in line.iter().zip(sizes) {
            if mode(&doc.nodes[child].sizing_value(), axis) == SizeMode::Fill {
                fit_axis(
                    doc.nodes.get_mut(child).unwrap(),
                    axis,
                    extent,
                    outset(child),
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
    let mut line_cross: Vec<f64> = lines
        .iter()
        .enumerate()
        .map(|(row, line)| {
            let row_fills = wrapped_cross_fill && fill_lines[row];
            line.iter()
                .map(|c| {
                    let node = &doc.nodes[c];
                    let border = outset(c);
                    let s = node.sizing_value();
                    let cross_mode = mode(&s, cross);
                    let align = s.align_self.unwrap_or(l.align);
                    if row_fills
                        && (cross_mode == SizeMode::Fill
                            || (align == Align::Stretch && cross_mode != SizeMode::Relative))
                    {
                        limits(node, cross, border).0
                    } else {
                        metrics(node, border)[cross + 2]
                    }
                })
                .fold(0., f64::max)
        })
        .collect();
    // A baseline row can need more height than its tallest individual box:
    // reserve the largest ascent and descent on each wrapped line.
    let mut baselines = BTreeMap::new();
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
            for child in line {
                let node = &doc.nodes[child];
                if node.sizing.as_ref().is_some_and(|s| s.align_self.is_some()) {
                    continue;
                }
                let m = metrics(node, outset(child));
                let Some(local) = first_text_baseline_local(fonts, doc, child, 0)? else {
                    continue;
                };
                let distance = node.transform.0[3] * local - m[1];
                row_baselines[index] = row_baselines[index].max(distance);
                descent = descent.max(m[3] - distance);
                baselines.insert(child.as_str(), distance);
            }
            line_cross[index] = line_cross[index].max(row_baselines[index] + descent);
        }
    }
    let intrinsic_cross =
        line_cross.iter().sum::<f64>() + l.line_gap * lines.len().saturating_sub(1) as f64;
    if mode(&sizing, cross) == SizeMode::Hug && !relative_axes[cross] {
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
        (l.align.overflow_offset(free), l.line_gap)
    };
    let mut cross_cursor = pad_start[cross] + line_offset;
    for (row, (line, span)) in lines.iter().zip(line_cross).enumerate() {
        let total = line
            .iter()
            .map(|c| metrics(&doc.nodes[c], outset(c))[axis + 2])
            .sum::<f64>()
            + l.gap * line.len().saturating_sub(1) as f64;
        let min_extent = line
            .iter()
            .map(|c| metrics(&doc.nodes[c], outset(c))[axis + 2])
            .fold(f64::INFINITY, f64::min)
            .max(0.);
        let (offset, gap) =
            distribution(l.justify, capacity - total, line.len(), l.gap, min_extent);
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
                fit_axis(c, cross, span, border)
            }
            let m = metrics(c, border);
            let shift = match baselines.get(child.as_str()) {
                Some(distance) => row_baselines[row] - distance,
                None => align.offset(span - m[cross + 2]),
            };
            let mut p = [0., 0.];
            p[axis] = cursor;
            p[cross] = cross_cursor + shift;
            place(c, p[0], p[1], border);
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

fn grid_with_tracks(
    doc: &mut Document,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    grid_node_tracks(&mut doc.nodes, id, l)
}
fn grid_node_tracks(
    nodes: &mut crate::scene::DocumentNodes,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    if !l.has_grid_tracks()
        && nodes[id].children.iter().all(|child| {
            !nodes[child]
                .sizing
                .as_ref()
                .is_some_and(Sizing::has_grid_placement)
        })
    {
        return uniform_grid_tracks(nodes, id, l);
    }
    let children_before = nodes[id].children.clone();
    let cols_count = l.columns.max(1);
    let ids: Vec<_> = nodes[id]
        .children
        .iter()
        .filter(|id| {
            let n = &nodes[*id];
            let out_of_flow_mask = n.mask && n.mask_type.as_deref() != Some("shape");
            n.visible && !n.sizing_value().absolute && !out_of_flow_mask
        })
        .cloned()
        .collect();
    let mut placed: Vec<Option<(String, usize, usize, usize, usize)>> = vec![None; ids.len()];
    let mut occupied: Vec<u64> = Vec::new();
    let mut work = 0usize;
    let ensure_rows = |occupied: &mut Vec<u64>, end: usize| -> Result<(), String> {
        if end > 4096 {
            return Err("Grid row budget exceeded".into());
        }
        if end > occupied.len() {
            occupied.resize(end, 0);
        }
        Ok(())
    };
    // Admission limits each row to 64 columns. Right shift avoids 1 << 64
    // for a full-row span.
    let mask = |col: usize, span: usize| (u64::MAX >> (64 - span)) << col;
    let is_free = |occupied: &[u64], row: usize, col: usize, rows: usize, span: usize| {
        col + span <= cols_count
            && occupied[row..row + rows]
                .iter()
                .all(|bits| bits & mask(col, span) == 0)
    };
    let mark_occupied = |occupied: &mut [u64], row: usize, col: usize, rows: usize, span: usize| {
        for bits in &mut occupied[row..row + rows] {
            *bits |= mask(col, span);
        }
    };

    // Pass 1: items with both explicit row_start and column_start (1-based).
    for (idx, child) in ids.iter().enumerate() {
        let s = nodes[child].sizing_value();
        if let (Some(rs), Some(cs)) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let row = rs.saturating_sub(1);
            let col = cs.saturating_sub(1).min(cols_count - span);
            ensure_rows(&mut occupied, row + rows)?;
            mark_occupied(&mut occupied, row, col, rows, span);
            placed[idx] = Some((child.clone(), row, col, rows, span));
        }
    }

    // Pass 2: items with explicit row_start only (CSS Grid locked-row placement).
    for (idx, child) in ids.iter().enumerate() {
        if placed[idx].is_some() {
            continue;
        }
        let s = nodes[child].sizing_value();
        if let (Some(rs), None) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let mut row = rs.saturating_sub(1);
            let mut col = 0usize;
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((child.clone(), row, col, rows, span));
                    break;
                }
                col += 1;
                if col + span > cols_count {
                    col = 0;
                    row += 1;
                }
            }
        }
    }

    // Pass 3: remaining auto-flow items (including explicit column_start with auto row).
    let mut cursor = 0usize;
    for (idx, child) in ids.iter().enumerate() {
        if placed[idx].is_some() {
            continue;
        }
        let s = nodes[child].sizing_value();
        let span = s.column_span.min(cols_count);
        let rows = s.row_span;
        if let Some(cs) = s.column_start {
            let col = cs.saturating_sub(1).min(cols_count - span);
            let mut row = cursor / cols_count + usize::from(cursor % cols_count > col);
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((child.clone(), row, col, rows, span));
                    cursor = row * cols_count + col + span;
                    break;
                }
                row += 1;
            }
        } else {
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                let row = cursor / cols_count;
                let col = cursor % cols_count;
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((child.clone(), row, col, rows, span));
                    cursor += span;
                    break;
                }
                cursor += 1;
            }
        }
    }
    let slots: Vec<_> = placed.into_iter().flatten().collect();

    let col_tracks: Vec<GridTrack> = if l.grid_columns.is_empty() {
        vec![GridTrack::Flex { value: 1.0 }; cols_count]
    } else {
        l.grid_columns.clone()
    };
    let rows = slots
        .iter()
        .map(|(_, r, _, h, _)| r + h)
        .max()
        .unwrap_or(0)
        .max(l.grid_rows.len());
    let row_tracks: Vec<GridTrack> = (0..rows)
        .map(|r| {
            l.grid_rows.get(r).copied().unwrap_or(if l.fill_rows {
                GridTrack::Flex { value: 1.0 }
            } else {
                GridTrack::Hug
            })
        })
        .collect();

    let inset = if l.borders_affect_layout {
        border_inset_sides(&nodes[id])
    } else {
        [0.; 4]
    };
    let pad = [
        l.padding[0] + inset[0],
        l.padding[1] + inset[1],
        l.padding[2] + inset[2],
        l.padding[3] + inset[3],
    ];
    let borders: BTreeMap<_, [f64; 4]> = if l.borders_affect_layout {
        ids.iter()
            .filter_map(|child| {
                let border = border_outset_sides(&nodes[child]);
                border
                    .iter()
                    .any(|&v| v > 0.)
                    .then(|| (child.clone(), border))
            })
            .collect()
    } else {
        BTreeMap::new()
    };
    let outset = |child: &str| borders.get(child).copied().unwrap_or([0.; 4]);

    let mut sizing = nodes[id].sizing_value();
    // Resolve hug/fill dependencies locally for this pass without mutating
    // the node's authored Hug sizing mode.
    if sizing.width == SizeMode::Hug
        && slots.iter().any(|(c_id, _, col, _, span)| {
            nodes[c_id].sizing_value().width == SizeMode::Fill
                && col_tracks[*col..*col + *span]
                    .iter()
                    .any(|t| matches!(t, GridTrack::Flex { .. }))
        })
    {
        sizing.width = SizeMode::Fixed;
    }
    if sizing.height == SizeMode::Hug
        && (l.fill_rows
            || row_tracks
                .iter()
                .any(|t| matches!(t, GridTrack::Flex { .. }))
            || slots.iter().any(|(c_id, row, _, span, _)| {
                nodes[c_id].sizing_value().height == SizeMode::Fill
                    && row_tracks[*row..*row + *span]
                        .iter()
                        .any(|t| !matches!(t, GridTrack::Fixed { .. }))
            }))
    {
        sizing.height = SizeMode::Fixed;
    }

    // Resolve column widths (Fixed -> Hug -> Flex).
    let mut col_widths: Vec<f64> = col_tracks
        .iter()
        .map(|t| match *t {
            GridTrack::Fixed { value } => value,
            GridTrack::Flex { .. } | GridTrack::Hug => 0.,
        })
        .collect();
    for (c_id, _, col, _, span) in &slots {
        if *span == 1 && matches!(col_tracks[*col], GridTrack::Hug) {
            col_widths[*col] =
                col_widths[*col].max(grid_intrinsic_extent(&nodes[c_id], 0, outset(c_id)));
        }
    }
    for (c_id, _, col, _, span) in &slots {
        if *span > 1
            && !col_tracks[*col..*col + *span]
                .iter()
                .any(|t| matches!(t, GridTrack::Flex { .. }))
        {
            let hug_cols: Vec<usize> = (*col..*col + *span)
                .filter(|&c| matches!(col_tracks[c], GridTrack::Hug))
                .collect();
            if !hug_cols.is_empty() {
                let current: f64 =
                    col_widths[*col..*col + *span].iter().sum::<f64>() + l.gap * (*span - 1) as f64;
                let deficit = (grid_intrinsic_extent(&nodes[c_id], 0, outset(c_id)) - current)
                    .max(0.)
                    / hug_cols.len() as f64;
                for c in hug_cols {
                    col_widths[c] += deficit;
                }
            }
        }
    }
    if sizing.width == SizeMode::Hug {
        let mut unit_fr = 0.0_f64;
        for (c_id, _, col, _, span) in &slots {
            let fr_sum: f64 = col_tracks[*col..*col + *span]
                .iter()
                .map(|t| {
                    if let GridTrack::Flex { value } = *t {
                        value
                    } else {
                        0.
                    }
                })
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (*col..*col + *span)
                    .filter(|&c| !matches!(col_tracks[c], GridTrack::Flex { .. }))
                    .map(|c| col_widths[c])
                    .sum();
                let need = ((grid_intrinsic_extent(&nodes[c_id], 0, outset(c_id))
                    - l.gap * (*span - 1) as f64
                    - non_fr)
                    / fr_sum)
                    .max(0.);
                unit_fr = unit_fr.max(need);
            }
        }
        for (c, track) in col_tracks.iter().enumerate() {
            if let GridTrack::Flex { value } = *track {
                col_widths[c] = unit_fr * value;
            }
        }
        let total_w =
            col_widths.iter().sum::<f64>() + l.gap * (cols_count - 1) as f64 + pad[1] + pad[3];
        let p = nodes.get_mut(id).unwrap();
        resize(p, total_w, p.height);
    } else {
        let total_fr: f64 = col_tracks
            .iter()
            .map(|t| {
                if let GridTrack::Flex { value } = *t {
                    value
                } else {
                    0.
                }
            })
            .sum();
        if total_fr > 0. {
            let fixed_hug_sum: f64 = col_widths.iter().sum();
            let avail = (nodes[id].width
                - pad[1]
                - pad[3]
                - l.gap * (cols_count - 1) as f64
                - fixed_hug_sum)
                .max(0.);
            for (c, track) in col_tracks.iter().enumerate() {
                if let GridTrack::Flex { value } = *track {
                    col_widths[c] = avail * (value / total_fr);
                }
            }
        }
    }

    // Resolve row heights (fit horizontal children first so wrapping text measures at column width).
    for (child, _, col, _, cols) in &slots {
        let w = col_widths[*col..*col + *cols].iter().sum::<f64>() + l.gap * (*cols - 1) as f64;
        let border = outset(child);
        let n = nodes.get_mut(child).unwrap();
        let s = n.sizing_value();
        if s.width == SizeMode::Fill || s.align_self.unwrap_or(l.align) == Align::Stretch {
            fit_axis(n, 0, w, border);
        }
    }
    let mut heights: Vec<f64> = row_tracks
        .iter()
        .map(|t| match *t {
            GridTrack::Fixed { value } => value,
            GridTrack::Flex { .. } | GridTrack::Hug => 0.,
        })
        .collect();
    for (child, row, _, span, _) in &slots {
        if *span == 1 && matches!(row_tracks[*row], GridTrack::Hug) {
            heights[*row] =
                heights[*row].max(grid_intrinsic_extent(&nodes[child], 1, outset(child)));
        }
    }
    for (child, row, _, span, _) in &slots {
        if *span > 1
            && !row_tracks[*row..*row + *span]
                .iter()
                .any(|t| matches!(t, GridTrack::Flex { .. }))
        {
            let hug_rows: Vec<usize> = (*row..*row + *span)
                .filter(|&r| matches!(row_tracks[r], GridTrack::Hug))
                .collect();
            if !hug_rows.is_empty() {
                let current: f64 = heights[*row..*row + *span].iter().sum::<f64>()
                    + l.line_gap * (*span - 1) as f64;
                let deficit = (grid_intrinsic_extent(&nodes[child], 1, outset(child)) - current)
                    .max(0.)
                    / hug_rows.len() as f64;
                for r in hug_rows {
                    heights[r] += deficit;
                }
            }
        }
    }
    if sizing.height == SizeMode::Hug {
        let mut unit_fr = 0.0_f64;
        for (child, row, _, span, _) in &slots {
            let fr_sum: f64 = row_tracks[*row..*row + *span]
                .iter()
                .map(|t| {
                    if let GridTrack::Flex { value } = *t {
                        value
                    } else {
                        0.
                    }
                })
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (*row..*row + *span)
                    .filter(|&r| !matches!(row_tracks[r], GridTrack::Flex { .. }))
                    .map(|r| heights[r])
                    .sum();
                let need = ((grid_intrinsic_extent(&nodes[child], 1, outset(child))
                    - l.line_gap * (*span - 1) as f64
                    - non_fr)
                    / fr_sum)
                    .max(0.);
                unit_fr = unit_fr.max(need);
            }
        }
        for (r, track) in row_tracks.iter().enumerate() {
            if let GridTrack::Flex { value } = *track {
                heights[r] = unit_fr * value;
            }
        }
        let natural = heights.iter().sum::<f64>()
            + l.line_gap * rows.saturating_sub(1) as f64
            + pad[0]
            + pad[2];
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, natural);
    } else {
        let total_row_fr: f64 = row_tracks
            .iter()
            .map(|t| {
                if let GridTrack::Flex { value } = *t {
                    value
                } else {
                    0.
                }
            })
            .sum();
        if total_row_fr > 0. && rows > 0 {
            let non_flex_h: f64 = (0..rows)
                .filter(|&r| !matches!(row_tracks[r], GridTrack::Flex { .. }))
                .map(|r| heights[r])
                .sum();
            let avail_h =
                (nodes[id].height - pad[0] - pad[2] - l.line_gap * (rows - 1) as f64 - non_flex_h)
                    .max(0.);
            for (r, track) in row_tracks.iter().enumerate() {
                if let GridTrack::Flex { value } = *track {
                    heights[r] = avail_h * (value / total_row_fr);
                }
            }
        }
    }

    let column_offsets = track_offsets(&col_widths);
    let row_offsets = track_offsets(&heights);
    for (child, row, col, span, cols) in slots {
        let w = col_widths[col..col + cols].iter().sum::<f64>() + l.gap * (cols - 1) as f64;
        let h = heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
        let border = outset(&child);
        let n = nodes.get_mut(&child).unwrap();
        let s = n.sizing_value();
        let align = s.align_self.unwrap_or(l.align);
        if s.height == SizeMode::Fill || align == Align::Stretch {
            fit_axis(n, 1, h, border);
        }
        let m = metrics(n, border);
        // Grid's inline axis follows `justify`; `align` positions the block
        // axis. Using align for both made `justify:end` a no-op.
        let dx = l.justify.offset(w - m[2]);
        let dy = align.offset(h - m[3]);
        place(
            n,
            pad[3] + column_offsets[col] + col as f64 * l.gap + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((col_widths, heights))
}
// A fill dimension is a result of track placement. Feeding the previous
// resolved size back into hug measurement makes spanning tracks ratchet.
fn grid_intrinsic_extent(node: &Node, axis: usize, border: [f64; 4]) -> f64 {
    let sizing = node.sizing_value();
    let w = if sizing.width == SizeMode::Fill {
        sizing.min_width
    } else {
        node.width
    };
    let h = if sizing.height == SizeMode::Fill {
        sizing.min_height
    } else {
        node.height
    };
    let [a, b, c, d, _, _] = node.transform.0;
    let bh = border[3] + border[1];
    let bv = border[0] + border[2];
    if axis == 0 {
        a.abs() * (w + bh) + c.abs() * (h + bv)
    } else {
        b.abs() * (w + bh) + d.abs() * (h + bv)
    }
}

fn track_offsets(sizes: &[f64]) -> Vec<f64> {
    let mut offset = -0.0;
    sizes
        .iter()
        .map(|&size| {
            let start = offset;
            offset += size;
            start
        })
        .collect()
}

fn uniform_grid_tracks(
    nodes: &mut crate::scene::DocumentNodes,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    let children_before = nodes[id].children.clone();
    let ids: Vec<_> = nodes[id]
        .children
        .iter()
        .filter(|id| {
            let n = &nodes[*id];
            let out_of_flow_mask = n.mask && n.mask_type.as_deref() != Some("shape");
            n.visible && !n.sizing_value().absolute && !out_of_flow_mask
        })
        .cloned()
        .collect();
    let mut slots = Vec::new();
    let mut occupied: Vec<u64> = Vec::new();
    let mut cursor = 0;
    let mut work = 0;
    for child in ids {
        let s = nodes[&child].sizing_value();
        let span = s.column_span.min(l.columns);
        let rows = s.row_span;
        loop {
            work += 1;
            if work > 1_000_000 {
                return Err("Grid placement budget exceeded".into());
            }
            let row = cursor / l.columns;
            let col = cursor % l.columns;
            if row + rows > 4096 {
                return Err("Grid row budget exceeded".into());
            }
            if occupied.len() < row + rows {
                occupied.resize(row + rows, 0);
            }
            // The admitted range is 1..=64 columns, including full-row spans.
            if col + span <= l.columns {
                let mask = (u64::MAX >> (64 - span)) << col;
                let band = &mut occupied[row..row + rows];
                if band.iter().all(|line| line & mask == 0) {
                    for line in band {
                        *line |= mask;
                    }
                    slots.push((child, row, col, rows, span));
                    cursor += span;
                    break;
                }
            }
            cursor += 1;
        }
    }
    let inset = if l.borders_affect_layout {
        border_inset_sides(&nodes[id])
    } else {
        [0.; 4]
    };
    let pad = [
        l.padding[0] + inset[0],
        l.padding[1] + inset[1],
        l.padding[2] + inset[2],
        l.padding[3] + inset[3],
    ];
    let borders: BTreeMap<_, [f64; 4]> = if l.borders_affect_layout {
        slots
            .iter()
            .filter_map(|(child, _, _, _, _)| {
                let border = border_outset_sides(&nodes[child]);
                border
                    .iter()
                    .any(|&v| v > 0.)
                    .then(|| (child.clone(), border))
            })
            .collect()
    } else {
        BTreeMap::new()
    };
    let outset = |child: &str| borders.get(child).copied().unwrap_or([0.; 4]);
    let mut sizing = nodes[id].sizing_value();
    // Resolve hug/fill dependencies locally for this pass without mutating
    // the node's authored Hug sizing mode.
    if sizing.width == SizeMode::Hug
        && slots
            .iter()
            .any(|(id, _, _, _, _)| nodes[id].sizing_value().width == SizeMode::Fill)
    {
        sizing.width = SizeMode::Fixed;
    }
    if sizing.height == SizeMode::Hug
        && (l.fill_rows
            || slots
                .iter()
                .any(|(id, _, _, _, _)| nodes[id].sizing_value().height == SizeMode::Fill))
    {
        sizing.height = SizeMode::Fixed;
    }
    let intrinsic_col = slots
        .iter()
        .map(|(c, _, _, _, span)| {
            ((metrics(&nodes[c], outset(c))[2] - l.gap * (*span - 1) as f64) / *span as f64).max(0.)
        })
        .fold(0., f64::max);
    if sizing.width == SizeMode::Hug {
        let p = nodes.get_mut(id).unwrap();
        resize(
            p,
            intrinsic_col * l.columns as f64 + l.gap * (l.columns - 1) as f64 + pad[1] + pad[3],
            p.height,
        )
    }
    let cell = ((nodes[id].width - pad[1] - pad[3] - l.gap * (l.columns - 1) as f64)
        / l.columns as f64)
        .max(0.);
    let rows = slots.iter().map(|(_, r, _, h, _)| r + h).max().unwrap_or(0);
    let mut heights = vec![0f64; rows];
    for (child, row, _, span, cols) in &slots {
        let border = outset(child);
        let n = nodes.get_mut(child).unwrap();
        if n.sizing_value().width == SizeMode::Fill
            || n.sizing_value().align_self.unwrap_or(l.align) == Align::Stretch
        {
            fit_axis(
                n,
                0,
                cell * *cols as f64 + l.gap * (*cols - 1) as f64,
                border,
            )
        }
        let need = (metrics(n, border)[3]
            - l.line_gap * (*span - 1) as f64
            - heights[*row..row + span].iter().sum::<f64>())
        .max(0.)
            / *span as f64;
        for h in &mut heights[*row..row + span] {
            *h += need;
        }
    }
    let natural =
        heights.iter().sum::<f64>() + l.line_gap * rows.saturating_sub(1) as f64 + pad[0] + pad[2];
    if sizing.height == SizeMode::Hug {
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, natural)
    }
    if l.fill_rows && rows > 0 {
        let h = ((nodes[id].height - pad[0] - pad[2] - l.line_gap * (rows - 1) as f64)
            / rows as f64)
            .max(0.);
        heights.fill(h);
    }
    let mut row_offsets = Vec::with_capacity(rows + 1);
    let mut offset = -0.0;
    row_offsets.push(offset);
    for &height in &heights {
        offset += height;
        row_offsets.push(offset);
    }
    for (child, row, col, span, cols) in slots {
        let w = cell * cols as f64 + l.gap * (cols - 1) as f64;
        let h = heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
        let border = outset(&child);
        let n = nodes.get_mut(&child).unwrap();
        let s = n.sizing_value();
        if s.height == SizeMode::Fill || s.align_self.unwrap_or(l.align) == Align::Stretch {
            fit_axis(n, 1, h, border)
        }
        let m = metrics(n, border);
        let align = s.align_self.unwrap_or(l.align);
        let dx = l.justify.offset(w - m[2]);
        let dy = align.offset(h - m[3]);
        place(
            n,
            pad[3] + col as f64 * (cell + l.gap) + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((vec![cell; l.columns], heights))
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
    relative: Option<f64>,
) -> (f64, f64) {
    let Some(mode) = opcode.anchor_mode() else {
        return (position, size);
    };
    if let Some(extent) = relative {
        // Relative size used to follow the imported Scale anchor and move the
        // pinned edge. Bits 3 and 6 keep that edge and only adopt the new extent.
        if let Some(bits) = legacy_bits.filter(|bits| matches!(bits, 3 | 6))
            && let Ok(geometry) =
                crate::sketch::pin_flexible_edge(position, size, old, new, extent, bits)
        {
            return geometry;
        }
        let start = match mode {
            Anchor::Start => position,
            Anchor::Center => position + (new - old + size - extent) / 2.,
            Anchor::End => position + new - old + size - extent,
            Anchor::Scale => {
                constraint_projection::proportional_map(position + size / 2., old, new)
                    - extent / 2.
            }
            // An explicit Relative % owns the extent; Stretch must not pull it
            // back to two-margin sizing. Keep the left/top pin.
            Anchor::Stretch => position,
        };
        return (start, extent);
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
        let horizontal = ConstraintOpcode::from_anchor(0, c.horizontal);
        let vertical = ConstraintOpcode::from_anchor(1, c.vertical);
        let ref_w = c.reference_width.unwrap_or(frame_w);
        let ref_h = c.reference_height.unwrap_or(frame_h);
        let n = doc.nodes.get_mut(child_id).unwrap();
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
        let mut updated = c;
        updated.reference_width = Some(frame_w);
        updated.reference_height = Some(frame_h);
        n.constraints = Some(updated);
    }
    handled_any
}

fn independently_resized_symbol_instance(doc: &Document, id: &str) -> bool {
    let Some(node) = doc.nodes.get(id) else {
        return false;
    };
    let Some(instance) = node.instance.as_deref() else {
        return false;
    };
    let Some(master) = doc.nodes.get(&instance.component_id) else {
        return false;
    };
    (node.width - master.width).abs() > 1e-6 || (node.height - master.height).abs() > 1e-6
}

fn constrain(doc: &mut Document, parent: &str) {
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
    if crate::sketch_smart_layout::has_model(doc, p)
        && !independently_resized_symbol_instance(doc, parent)
    {
        return;
    }
    let flow = p.layout.as_ref().is_some_and(|l| l.mode != Flow::None);
    let parent_is_frame = p.kind == "frame";
    let use_master_source = crate::interop::sketch_responsive_instance(doc, p)
        || p.instance_origin.is_some()
        || independently_resized_symbol_instance(doc, parent);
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
            let out_of_flow_mask = child_ref.mask && child_ref.mask_type.as_deref() != Some("shape");
            let in_flow = flow && !child_ref.sizing_value().absolute && !out_of_flow_mask;
            let is_transparent_group = parent_is_frame
                && !in_flow
                && is_transparent_constraint_group(doc, child_ref);
            (in_flow, is_transparent_group)
        };
        if is_transparent_group
            && constrain_transparent_group_members(
                doc,
                &id,
                0.,
                0.,
                w,
                h,
                use_master_source,
            )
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
            [
                relative_size(n, 0, w, [0.; 4]).map(|(size, _)| size),
                relative_size(n, 1, h, [0.; 4]).map(|(size, _)| size),
            ]
        } else {
            [None; 2]
        };
        if let Some(mut c) = n.constraints.clone() {
            if !in_flow {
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
                        c.reference_width.unwrap_or(w),
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (ny, new_visual_h) = constrained_axis(
                        min_y,
                        visual_h,
                        c.reference_height.unwrap_or(h),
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
                } else if let Some((frame, rotation, flip)) = rigid_frame {
                    // Rotation and flips are around the frame center. Scaling the
                    // baked translation moves the pinned edge with the whole axis.
                    let (x, nw) = constrained_axis(
                        frame[0],
                        frame[2],
                        c.reference_width.unwrap_or(w),
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        frame[1],
                        frame[3],
                        c.reference_height.unwrap_or(h),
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
                        n.transform = crate::sketch::geometry::layer_transform(
                            [x, y, nw, nh],
                            rotation,
                            flip,
                        );
                        resize(n, nw, nh);
                        if n.bindings.contains_key("sketchSourceTransform") {
                            n.bindings.insert(
                                "sketchSourceTransform".into(),
                                serde_json::json!({
                                    "frame": [x, y, nw, nh],
                                    "rotation": rotation,
                                    "flip": flip,
                                    "matrix": n.transform.0,
                                })
                                .to_string(),
                            );
                        }
                    }
                } else {
                    let (x, nw) = constrained_axis(
                        n.transform.0[4],
                        n.width,
                        c.reference_width.unwrap_or(w),
                        w,
                        horizontal,
                        legacy_x,
                        relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        n.transform.0[5],
                        n.height,
                        c.reference_height.unwrap_or(h),
                        h,
                        vertical,
                        legacy_y,
                        relative_height,
                    );
                    n.transform.0[4] = x;
                    n.transform.0[5] = y;
                    resize(n, nw, nh);
                }
            }
            c.reference_width = Some(w);
            c.reference_height = Some(h);
            n.constraints = Some(c);
        } else if relative_width.is_some() || relative_height.is_some() {
            resize(
                n,
                relative_width.unwrap_or(n.width),
                relative_height.unwrap_or(n.height),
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
    let mut parent = BTreeMap::<String, String>::new();
    for (id, node) in &doc.nodes {
        for child in &node.children {
            parent.insert(child.clone(), id.clone());
        }
    }
    let depth = |id: &str| {
        let mut depth = 0usize;
        let mut at = id.to_string();
        while let Some(next) = parent.get(&at).cloned() {
            depth += 1;
            at = next;
            if depth > 64 {
                break;
            }
        }
        depth
    };
    let mut ordered: Vec<_> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| doc.nodes.contains_key(*id))
        .map(|id| (std::cmp::Reverse(depth(id)), id))
        .collect();
    ordered.sort_unstable();
    for (_, id) in ordered {
        let Some(layout) = doc.nodes[id].layout.clone() else {
            continue;
        };
        match layout.mode {
            Flow::Horizontal | Flow::Vertical => flex(doc, id, &layout, fonts)?,
            Flow::Grid => grid(doc, id, &layout)?,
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
    if !doc.nodes.values().any(|n| {
        n.graphic
            || n.layout.is_some()
            || n.sizing.is_some()
            || n.constraints.is_some()
            || crate::sketch_smart_layout::has_model(doc, n)
    }) {
        resolve_auto_corners(doc, roots);
        return if roots.is_none() {
            crate::connectors::resolve(doc)
        } else {
            Ok(())
        };
    }
    fn order(doc: &Document, id: &str, out: &mut Vec<String>) {
        for c in &doc.nodes[id].children {
            order(doc, c, out)
        }
        out.push(id.to_owned());
    }
    let mut ordered = Vec::new();
    for p in &doc.pages {
        for id in &p.children {
            if roots.is_some_and(|roots| !roots.contains(id)) {
                continue;
            }
            order(doc, id, &mut ordered)
        }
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
            if source.get("format").and_then(serde_json::Value::as_str) != Some("fig") {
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
    for _ in 0..68 {
        for id in ordered.iter().rev() {
            constrain(doc, id)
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
                        if reflow_smart && !independently_resized_symbol_instance(doc, id) {
                            crate::sketch_smart_layout::reflow(doc, id);
                        }
                    }
                    Flow::Horizontal | Flow::Vertical => flex(doc, id, &l, Some(fonts))?,
                    Flow::Grid => grid(doc, id, &l)?,
                }
            } else if reflow_smart && !independently_resized_symbol_instance(doc, id) {
                // Archived Sketch Smart Layout groups keep their own one-axis
                // reflow; an explicit stack above always wins. A resized
                // symbol instance keeps its placement frame instead of
                // replaying the master's intrinsic baseline.
                crate::sketch_smart_layout::reflow(doc, id);
            }
        }
        let after = if roots.is_some() {
            scoped_state(doc)
        } else {
            state(doc)
        };
        if before.iter().zip(&after).all(|((a, w, h), (b, x, y))| {
            a.0.iter().zip(b.0).all(|(a, b)| (a - b).abs() < 1e-7)
                && (w - x).abs() < 1e-7
                && (h - y).abs() < 1e-7
        }) {
            resolve_auto_corners(doc, roots);
            return if roots.is_none() {
                crate::connectors::resolve(doc)
            } else {
                Ok(())
            };
        }
        before = after;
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
mod hug_clamp_tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    fn stack_doc(gap: f64, padding: [f64; 4], sizing: Sizing) -> Document {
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
        frame.sizing = Some(sizing);
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Vertical,
            gap,
            padding,
            ..Default::default()
        }));
        let mut a = sample_node("a", "rectangle");
        a.width = 100.;
        a.height = 50.;
        let mut b = sample_node("b", "rectangle");
        b.width = 120.;
        b.height = 70.;
        frame.children = vec!["a".into(), "b".into()];
        doc.nodes.insert("f".into(), frame);
        doc.nodes.insert("a".into(), a);
        doc.nodes.insert("b".into(), b);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["f".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        doc
    }

    fn plain_hug() -> Sizing {
        Sizing {
            width: SizeMode::Hug,
            height: SizeMode::Hug,
            ..Default::default()
        }
    }

    #[test]
    fn hug_fits_children_plus_gap_and_padding() {
        let mut doc = stack_doc(10., [5., 6., 7., 8.], plain_hug());
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let f = &doc.nodes["f"];
        // padding = [top, right, bottom, left]: width pads = 8+6, height pads = 5+7.
        // cross (width): max(100,120) + 14 = 134; main (height): 50+70+10 + 12 = 142.
        assert!((f.width - 134.).abs() < 1e-9, "width {}", f.width);
        assert!((f.height - 142.).abs() < 1e-9, "height {}", f.height);
    }

    #[test]
    fn hug_grows_to_minimum() {
        // containerMinSizeGrowth: min height 200 > intrinsic 142 → 200.
        let sizing = Sizing {
            min_height: 200.,
            ..plain_hug()
        };
        let mut doc = stack_doc(10., [0.; 4], sizing);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert!(
            (doc.nodes["f"].height - 200.).abs() < 1e-9,
            "height {}",
            doc.nodes["f"].height
        );
    }

    #[test]
    fn hug_caps_at_maximum() {
        let sizing = Sizing {
            max_width: 60.,
            ..plain_hug()
        };
        let mut doc = stack_doc(10., [0.; 4], sizing);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert!(
            (doc.nodes["f"].width - 60.).abs() < 1e-9,
            "width {}",
            doc.nodes["f"].width
        );
    }
}

#[cfg(test)]
mod wrap_tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    fn wrap_doc(frame_w: f64, gap: f64, line_gap: f64, wrap: bool, justify: Align) -> Document {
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
        frame.width = frame_w;
        frame.height = 400.;
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Horizontal,
            gap,
            line_gap,
            wrap,
            justify,
            padding: [0.; 4],
            ..Default::default()
        }));
        for (i, w) in [100., 100., 100.].iter().enumerate() {
            let mut c = sample_node(&format!("c{i}"), "rectangle");
            c.width = *w;
            c.height = 50.;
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
        doc
    }

    fn place_of(doc: &Document, id: &str) -> (f64, f64) {
        // Placed origin lives in the transform's translation column.
        let m = metrics(&doc.nodes[id], [0.; 4]);
        (
            doc.nodes[id].transform.0[4] + m[0],
            doc.nodes[id].transform.0[5] + m[1],
        )
    }

    #[test]
    fn signed_flex_alignment_positions_the_whole_track_block_and_fixed_overflow() {
        let mut wrapped = wrap_doc(250., 10., 8., true, Align::UnsafeCenter);
        let frame = wrapped.nodes.get_mut("f").unwrap();
        frame.height = 200.;
        frame.layout.as_mut().unwrap().align = Align::UnsafeCenter;
        let layout = frame.layout.clone().unwrap();
        flex::<crate::font::Fonts>(&mut wrapped, "f", &layout, None).unwrap();
        // Two 50-high lines with an 8-unit gap leave 92 units to distribute.
        assert_eq!(place_of(&wrapped, "c0"), (20., 46.));
        assert_eq!(place_of(&wrapped, "c2"), (75., 104.));
        assert_eq!(
            distribution(Align::UnsafeCenter, -100., 3, 4., 10.),
            (-50., 4.)
        );
        assert_eq!(
            distribution(Align::UnsafeEnd, -100., 3, 4., 10.),
            (-100., 4.)
        );
    }
    #[test]
    fn greedy_break_moves_third_child_to_second_line() {
        // capacity 250: c1(100)+gap+c2(100)=210 fits; c3 needs +110 → line 2.
        let mut doc = wrap_doc(250., 10., 20., true, Align::Start);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (x0, y0) = place_of(&doc, "c0");
        let (x1, y1) = place_of(&doc, "c1");
        let (x2, y2) = place_of(&doc, "c2");
        assert!(
            (x0 - 0.).abs() < 1e-9 && (x1 - 110.).abs() < 1e-9,
            "line1 {x0},{x1}"
        );
        assert!((y0 - y1).abs() < 1e-9, "same line");
        assert!(
            (x2 - 0.).abs() < 1e-9 && (y2 - 50. + 20.).abs() > -1.,
            "line2 resets x"
        );
        assert!(
            (y2 - 70.).abs() < 1e-9,
            "y2 {y2} = line height 50 + line_gap 20"
        );
    }

    #[test]
    fn no_wrap_keeps_single_line_overflowing() {
        let mut doc = wrap_doc(150., 10., 20., false, Align::Start);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (_, y0) = place_of(&doc, "c0");
        let (_, y2) = place_of(&doc, "c2");
        assert!((y0 - y2).abs() < 1e-9, "no wrap: all children on one line");
    }

    #[test]
    fn oversized_child_takes_its_own_line() {
        // A child wider than capacity still lands on a (single-child) line;
        // the next child starts a fresh line instead of joining it.
        let mut doc = wrap_doc(120., 10., 5., true, Align::Start);
        // widen c1 past capacity
        doc.nodes.get_mut("c1").unwrap().width = 300.;
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (_, y0) = place_of(&doc, "c0");
        let (_, y1) = place_of(&doc, "c1");
        let (_, y2) = place_of(&doc, "c2");
        assert!(
            y1 > y0,
            "oversized c1 drops to its own line (y0 {y0} y1 {y1})"
        );
        assert!(y2 > y1, "c2 wraps below the oversized line");
    }

    #[test]
    fn per_line_justify_space_between() {
        // Each wrapped line justifies independently within the capacity.
        let mut doc = wrap_doc(250., 10., 20., true, Align::SpaceBetween);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (x0, _) = place_of(&doc, "c0");
        let (x1, _) = place_of(&doc, "c1");
        // line 1 free = 250-210 = 40 → gap grows by 40 → x1 = 100+50 = 150
        assert!((x0 - 0.).abs() < 1e-9, "x0 {x0}");
        assert!((x1 - 150.).abs() < 1e-9, "x1 {x1}");
    }

    #[test]
    fn line_gap_separates_lines_with_default_heights() {
        let mut doc = wrap_doc(250., 0., 33., true, Align::Start);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (_, y0) = place_of(&doc, "c0");
        let (_, y2) = place_of(&doc, "c2");
        assert!((y2 - y0 - 50. - 33.).abs() < 1e-9, "y2 {y2} y0 {y0}");
    }

    #[test]
    fn wrap_break_epsilon_boundary() {
        let mut stays = wrap_doc(100., 0., 0., true, Align::Start);
        // 60 + 40.00000005 = 100.00000005 ≤ capacity + 1e-7: stays.
        stays.nodes.get_mut("c0").unwrap().width = 60.;
        stays.nodes.get_mut("c1").unwrap().width = 40. + 5e-8;
        resolve(&mut stays, &crate::font::Fonts::default()).unwrap();
        let (_, y0) = place_of(&stays, "c0");
        let (_, y1) = place_of(&stays, "c1");
        assert!(
            (y0 - y1).abs() < 1e-9,
            "5e-8 overflow stays within the 1e-7 epsilon (y0 {y0} y1 {y1})"
        );
        let mut wraps = wrap_doc(100., 0., 0., true, Align::Start);
        // 60 + 40.0000005 = 100.0000005 > capacity + 1e-7: wraps.
        wraps.nodes.get_mut("c0").unwrap().width = 60.;
        wraps.nodes.get_mut("c1").unwrap().width = 40. + 5e-7;
        resolve(&mut wraps, &crate::font::Fonts::default()).unwrap();
        let (_, y0) = place_of(&wraps, "c0");
        let (_, y1) = place_of(&wraps, "c1");
        assert!(y1 > y0, "5e-7 overflow exceeds the epsilon and wraps");
    }

    /// Capacity clamps at zero: every child takes its own line and all
    /// placements stay finite — the candidate search never fails.
    #[test]
    fn near_zero_capacity_still_places_every_child() {
        let mut doc = wrap_doc(1e-8, 0., 0., true, Align::Start);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let mut last_y = f64::NEG_INFINITY;
        for i in 0..3 {
            let (x, y) = place_of(&doc, &format!("c{i}"));
            assert!(x.is_finite() && y.is_finite(), "c{i} placed at {x},{y}");
            assert!((x - 0.).abs() < 1e-9, "each line restarts at x=0");
            assert!(y > last_y, "c{i} occupies its own line (y {y})");
            last_y = y;
        }
    }
}

#[cfg(test)]
mod stack_invariant_tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    fn stack_doc() -> Document {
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
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Vertical,
            ..Default::default()
        }));
        for (id, w) in [("a", 100.), ("b", 80.)] {
            let mut c = sample_node(id, "rectangle");
            c.width = w;
            c.height = 40.;
            frame.children.push(id.into());
            doc.nodes.insert(id.into(), c);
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
        doc
    }

    #[test]
    fn solved_stack_passes_the_invariant_check() {
        let mut doc = stack_doc();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        enforce_stack_layout_invariants(&doc, "f", &before).unwrap();
    }

    #[test]
    fn negative_child_geometry_violates_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("a").unwrap().width = -1.;
        let err = enforce_stack_layout_invariants(&doc, "f", &before).unwrap_err();
        assert!(err.starts_with("Stack layout invariant violated"), "{err}");
    }

    #[test]
    fn reordered_children_violate_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("f").unwrap().children.reverse();
        assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
    }

    #[test]
    fn non_finite_translation_violates_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("a").unwrap().transform.0[4] = f64::NAN;
        assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
    }

    /// Grid solves pass through the same invariant surface.
    #[test]
    fn solved_grid_passes_the_invariant_check() {
        let mut doc = stack_doc();
        doc.nodes.get_mut("f").unwrap().layout = Some(Box::new(Layout {
            mode: Flow::Grid,
            columns: 2,
            ..Default::default()
        }));
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        enforce_stack_layout_invariants(&doc, "f", &before).unwrap();
    }
}

#[cfg(test)]
mod grid_tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    fn grid_doc(
        columns: usize,
        gap: f64,
        line_gap: f64,
        specs: &[(f64, f64, usize, usize)],
    ) -> Document {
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
        frame.width = 400.;
        frame.height = 500.;
        frame.layout = Some(Box::new(Layout {
            mode: Flow::Grid,
            gap,
            line_gap,
            columns,
            padding: [0.; 4],
            ..Default::default()
        }));
        for (i, (w, h, cspan, rspan)) in specs.iter().enumerate() {
            let mut c = sample_node(&format!("c{i}"), "rectangle");
            c.width = *w;
            c.height = *h;
            if *cspan > 1 || *rspan > 1 {
                c.sizing = Some(Sizing {
                    column_span: *cspan,
                    row_span: *rspan,
                    ..Default::default()
                });
            }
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
        doc
    }

    fn origin(doc: &Document, id: &str) -> (f64, f64) {
        (doc.nodes[id].transform.0[4], doc.nodes[id].transform.0[5])
    }

    #[test]
    fn row_major_placement_with_uniform_cells() {
        // 2 columns, width 400, gap 10 → cell 195; heights 60,80,50 → rows 80,50.
        let mut doc = grid_doc(
            2,
            10.,
            8.,
            &[(60., 60., 1, 1), (60., 80., 1, 1), (60., 50., 1, 1)],
        );
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (x0, y0) = origin(&doc, "c0");
        let (x1, y1) = origin(&doc, "c1");
        let (x2, y2) = origin(&doc, "c2");
        assert!(
            (x0 - 0.).abs() < 1e-9 && (x1 - 205.).abs() < 1e-9,
            "cols {x0},{x1}"
        );
        assert!((y0 - 0.).abs() < 1e-9 && (y1 - 0.).abs() < 1e-9, "row 1");
        assert!(
            (x2 - 0.).abs() < 1e-9 && (y2 - 88.).abs() < 1e-9,
            "row 2 at {x2},{y2}"
        );
    }

    #[test]
    fn column_span_widens_cell_extent() {
        // c0 spans 2 columns with Fill width: extent covers 195+10+195 = 400.
        let mut doc = grid_doc(
            2,
            10.,
            8.,
            &[(60., 60., 2, 1), (60., 60., 1, 1), (60., 60., 1, 1)],
        );
        doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
            width: SizeMode::Fill,
            column_span: 2,
            ..Default::default()
        });
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert!(
            (doc.nodes["c0"].width - 400.).abs() < 1e-9,
            "span width {}",
            doc.nodes["c0"].width
        );
        let (x1, _) = origin(&doc, "c1");
        assert!((x1 - 0.).abs() < 1e-9, "c1 starts the next row");
    }

    #[test]
    fn row_span_pushes_later_children_around() {
        // c0 spans 2 rows: c1 takes (row0,col1), c2 must avoid both → row2.
        let mut doc = grid_doc(
            2,
            10.,
            8.,
            &[(60., 60., 1, 2), (60., 60., 1, 1), (60., 60., 1, 1)],
        );
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (_, y2) = origin(&doc, "c2");
        assert!(y2 > 0., "c2 avoids the spanned area (y {y2})");
    }

    #[test]
    fn explicit_hug_tracks_keep_spanning_fixed_children_intrinsic_across_resolves() {
        let mut doc = grid_doc(2, 0., 0., &[(10., 12., 1, 1), (20., 100., 1, 2)]);
        doc.schema_version = 38;
        let layout = doc.nodes.get_mut("f").unwrap().layout.as_mut().unwrap();
        layout.grid_rows = vec![GridTrack::Hug, GridTrack::Hug];
        layout.align = Align::Stretch;
        doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
            height: SizeMode::Fill,
            min_height: 8.,
            column_start: Some(1),
            row_start: Some(1),
            ..Sizing::default()
        });
        doc.nodes.get_mut("c1").unwrap().sizing = Some(Sizing {
            row_span: 2,
            column_start: Some(2),
            row_start: Some(1),
            ..Sizing::default()
        });
        for _ in 0..3 {
            resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
            assert_eq!(grid_tracks(&doc, "f").unwrap().1, vec![54., 46.]);
            assert_eq!(doc.nodes["c0"].height, 54.);
            // Align::Stretch stretches c1 across its 200-wide column track while keeping
            // its spanned Hug row height intrinsic at 100 across repeated resolves.
            assert_eq!(
                (doc.nodes["c1"].width, doc.nodes["c1"].height),
                (200., 100.)
            );
        }
    }

    #[test]
    fn full_width_grid_span_blocks_all_64_columns() {
        let mut doc = grid_doc(64, 0., 8., &[(60., 60., 64, 2), (20., 20., 1, 1)]);
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        let (x, y) = origin(&doc, "c1");
        assert_eq!(x, 0.);
        assert!(
            y > 60.,
            "the second item must start after both occupied rows"
        );
    }

    #[test]
    fn hug_grid_sums_rows_and_gaps() {
        let mut doc = grid_doc(
            2,
            10.,
            8.,
            &[(60., 60., 1, 1), (60., 80., 1, 1), (60., 50., 1, 1)],
        );
        doc.nodes.get_mut("f").unwrap().sizing = Some(Sizing {
            width: SizeMode::Fixed,
            height: SizeMode::Hug,
            ..Default::default()
        });
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        // rows 80 + 50 + line_gap 8 = 138
        assert!(
            (doc.nodes["f"].height - 138.).abs() < 1e-9,
            "hug height {}",
            doc.nodes["f"].height
        );
    }

    #[test]
    fn placement_budget_guards_degenerate_layouts() {
        // A span wider than the grid must not loop forever.
        let mut doc = grid_doc(2, 10., 8., &[(60., 60., 3, 1)]);
        doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
            column_span: 3,
            ..Default::default()
        });
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert_eq!(&doc.nodes["c0"].transform.0[4..], &[0., 0.]);
        assert_eq!(doc.nodes["c0"].width, 60.);
        assert_eq!(doc.nodes["c0"].height, 60.);
        // The authored span stays intact; placement clamps to two columns.
        assert_eq!(doc.nodes["c0"].sizing_value().column_span, 3);
    }
}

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
}
