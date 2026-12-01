//! Responsive layout in document space. Shared by native rendering and WASM editing.
use crate::{
    constraint_projection::{self, ConstraintOpcode},
    font::Fonts,
    math::Transform,
    scene::{Document, Node},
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
        self.stacking_order
            .map_or(self.reverse_flow, |order| order == StackingOrder::FirstOnTop)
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
        self.width_ratio.is_some() || self.height_ratio.is_some()
            || self.width == SizeMode::Relative || self.height == SizeMode::Relative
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
}
impl Node {
    pub fn sizing_value(&self) -> Sizing {
        self.sizing.clone().unwrap_or_default()
    }
    pub fn validate_layout(&self) -> Result<(), String> {
        let valid = |v: f64, lo: f64, hi: f64| v.is_finite() && (lo..=hi).contains(&v);
        if let Some(l) = &self.layout
            && (!matches!(self.kind.as_str(), "frame" | "group" | "section")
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
                    .is_some_and(|ac| !l.wrap || ac != Align::SpaceBetween))
        {
            return Err("Invalid auto layout configuration".into());
        }
        if let Some(s) = &self.sizing {
            if !valid(s.min_width, 0.01, 1e7)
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
// Resolve the width constraint before deriving a wrapping text node's Hug height.
// Keep the clamped intrinsic width: a wrapped line can be narrower than its box
// or overflow it when a single shaped cluster cannot fit.
fn size_text(n: &mut Node, fonts: &Fonts) -> Result<bool, String> {
    let s = n.sizing_value();
    if n.kind != "text" || (s.width != SizeMode::Hug && s.height != SizeMode::Hug) {
        return Ok(false);
    }
    let text = fonts.node_measure(n, (s.width != SizeMode::Hug).then_some(n.width))?;
    let width = if s.width == SizeMode::Hug {
        text.width.max(0.01).clamp(s.min_width, s.max_width)
    } else {
        n.width
    };
    let constrained = s.width == SizeMode::Hug
        && s.height == SizeMode::Hug
        && n.text_style.as_ref().is_some_and(|style| style.wrap)
        && width < text.width;
    let height = if s.height != SizeMode::Hug {
        n.height
    } else if constrained {
        fonts.node_measure(n, Some(width))?.height
    } else {
        text.height
    };
    resize(n, width, height);
    Ok(constrained)
}
fn border_outset(n: &Node) -> f64 {
    n.strokes.iter()
        .filter(|s| s.visible && s.paint.visible && s.paint.opacity > 0.)
        .map(|s| {
            let width = crate::individual_stroke::node_max_stroke_width(n, s);
            match s.align.as_str() {
                "outside" => width,
                "inside" => 0.,
                _ => width / 2.,
            }
        })
        .fold(0., f64::max)
}
fn projected_outset(n: &Node, border: f64) -> [f64; 2] {
    if border == 0. {
        return [0., 0.];
    }
    let [a, b, c, d, _, _] = n.transform.0;
    [border * (a.abs() + c.abs()), border * (b.abs() + d.abs())]
}
fn metrics(n: &Node, border: f64) -> [f64; 4] {
    let [a, b, c, d, _, _] = n.transform.0;
    let [x, y] = projected_outset(n, border);
    [
        0f64.min(a * n.width) + 0f64.min(c * n.height) - x,
        0f64.min(b * n.width) + 0f64.min(d * n.height) - y,
        a.abs() * n.width + c.abs() * n.height + 2. * x,
        b.abs() * n.width + d.abs() * n.height + 2. * y,
    ]
}
// Relative sizing sets the local dimension. Account for the transformed box
// when reserving its place in the line, like the other stack size modes.
fn relative_size(n: &Node, axis: usize, available: f64, border: f64) -> Option<(f64, f64)> {
    let s = n.sizing.as_ref()?;
    let (ratio, min, max, a, b, other) = if axis == 0 && s.width == SizeMode::Relative {
        (s.width_ratio?, s.min_width, s.max_width, n.transform.0[0], n.transform.0[2], n.height)
    } else if axis == 1 && s.height == SizeMode::Relative {
        (s.height_ratio?, s.min_height, s.max_height, n.transform.0[3], n.transform.0[1], n.width)
    } else {
        return None;
    };
    // The ratio covers the whole layout box, while the stored size is the
    // content dimension the inspector and renderer use.
    let size = (available * ratio - 2. * border).clamp(min, max);
    Some((size, a.abs() * size + b.abs() * other + 2. * projected_outset(n, border)[axis]))
}
fn resize_axis(n: &mut Node, axis: usize, size: f64) {
    if axis == 0 {
        resize(n, size, n.height)
    } else {
        resize(n, n.width, size)
    }
}
fn place(n: &mut Node, x: f64, y: f64, border: f64) {
    let m = metrics(n, border);
    n.transform.0[4] = x - m[0];
    n.transform.0[5] = y - m[1];
}
fn fit_axis(n: &mut Node, axis: usize, extent: f64, border: f64) {
    let [a, b, c, d, _, _] = n.transform.0;
    let (coeff, other) = if axis == 0 {
        (a.abs(), c.abs() * n.height)
    } else {
        (d.abs(), b.abs() * n.width)
    };
    if coeff > 1e-9 {
        let size = ((extent - other - 2. * projected_outset(n, border)[axis]) / coeff).max(0.01);
        resize_axis(n, axis, size);
    }
}
fn mode(s: &Sizing, axis: usize) -> SizeMode {
    if axis == 0 { s.width } else { s.height }
}
fn limits(n: &Node, axis: usize, border: f64) -> (f64, f64) {
    let s = n.sizing_value();
    let [a, b, c, d, _, _] = n.transform.0;
    let outset = 2. * projected_outset(n, border)[axis];
    if axis == 0 {
        (
            a.abs() * s.min_width + c.abs() * n.height + outset,
            a.abs() * s.max_width + c.abs() * n.height + outset,
        )
    } else {
        (
            d.abs() * s.min_height + b.abs() * n.width + outset,
            d.abs() * s.max_height + b.abs() * n.width + outset,
        )
    }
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
    outset: impl Fn(&str) -> f64,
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
    outset: impl Fn(&str) -> f64,
) -> Vec<f64> {
    let mut sizes: Vec<_> = ids
        .iter()
        .map(|id| {
            let n = &nodes[id];
            if mode(&n.sizing_value(), axis) == SizeMode::Fill {
                limits(n, axis, outset(id)).0
            } else {
                metrics(n, outset(id))[axis + 2]
            }
        })
        .collect();
    let mut remaining =
        available - gap * ids.len().saturating_sub(1) as f64 - sizes.iter().sum::<f64>();
    let mut active: Vec<_> = ids
        .iter()
        .enumerate()
        .filter(|(_, id)| mode(&nodes[*id].sizing_value(), axis) == SizeMode::Fill)
        .map(|(i, _)| i)
        .collect();
    while remaining > 1e-7 && !active.is_empty() {
        let share = remaining / active.len() as f64;
        let mut next = Vec::new();
        for i in active {
            let max = limits(&nodes[&ids[i]], axis, outset(&ids[i])).1;
            let add = share.min((max - sizes[i]).max(0.));
            sizes[i] += add;
            remaining -= add;
            if sizes[i] + 1e-7 < max {
                next.push(i)
            }
        }
        if next.is_empty() {
            break;
        }
        active = next;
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
fn enforce_node_layout_invariants(nodes: &crate::scene::DocumentNodes, frame: &str, children_before: &[String]) -> Result<(), String> {
    let violation = |what: &str| Err(format!("Stack layout invariant violated: {what}"));
    let f = &nodes[frame];
    if f.children != children_before {
        return violation("child order must stay stable across a solve");
    }
    if ![f.width, f.height].iter().all(|v| v.is_finite() && *v >= 0.) {
        return violation("container size must stay finite and non-negative");
    }
    for id in children_before {
        let n = &nodes[id];
        if ![n.width, n.height].iter().all(|v| v.is_finite() && *v >= 0.)
            || n.transform.0.iter().any(|v| !v.is_finite())
        {
            return violation(&format!("child {id} must keep finite non-negative geometry"));
        }
    }
    Ok(())
}

fn flex(doc: &mut Document, id: &str, l: &Layout) -> Result<(), String> {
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
            let included = c.visible && !sizing.absolute;
            relative_axes[0] |= included && sizing.width == SizeMode::Relative;
            relative_axes[1] |= included && sizing.height == SizeMode::Relative;
            included
        })
        .cloned()
        .collect();
    if l.reverses_flow() {
        ids.reverse();
    }
    let borders: BTreeMap<_, _> = if l.borders_affect_layout {
        ids.iter().filter_map(|id| {
            let border = border_outset(&doc.nodes[id]);
            (border > 0.).then(|| (id.clone(), border))
        }).collect()
    } else {
        BTreeMap::new()
    };
    let outset = |id: &str| borders.get(id).copied().unwrap_or(0.);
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
    let pad_start = [l.padding[3], l.padding[0]];
    let pad_end = [l.padding[1], l.padding[2]];
    if relative_axes[cross] {
        let parent = &doc.nodes[id];
        let cross_size = if cross == 0 { parent.width } else { parent.height };
        let capacity = (cross_size - pad_start[cross] - pad_end[cross]).max(0.);
        for child in &ids {
            if let Some((size, _)) = relative_size(&doc.nodes[child], cross, capacity, outset(child)) {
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
            relative_size(c, axis, capacity, border).map_or_else(|| metrics(c, border)[axis + 2], |(_, extent)| extent)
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
    if mode(&sizing, axis) == SizeMode::Hug && !relative_axes[axis] {
        let (lo, hi) = limits(&doc.nodes[id], axis, 0.);
        let extent = (intrinsic_main + pad_start[axis] + pad_end[axis]).clamp(lo, hi);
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
                fit_axis(doc.nodes.get_mut(child).unwrap(), axis, extent, outset(child));
            }
        }
    }
    let mut line_cross: Vec<f64> = lines
        .iter()
        .map(|line| {
            line.iter()
                .map(|c| metrics(&doc.nodes[c], outset(c))[cross + 2])
                .fold(0., f64::max)
        })
        .collect();
    let intrinsic_cross =
        line_cross.iter().sum::<f64>() + l.line_gap * lines.len().saturating_sub(1) as f64;
    if mode(&sizing, cross) == SizeMode::Hug && !relative_axes[cross] {
        let (lo, hi) = limits(&doc.nodes[id], cross, 0.);
        let extent = (intrinsic_cross + pad_start[cross] + pad_end[cross]).clamp(lo, hi);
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
    if lines.len() == 1 {
        line_cross[0] = cross_capacity;
    }
    // A single line already spans cross_capacity. Align a wrapped block once,
    // then align each child within its own line.
    let line_sum: f64 = line_cross.iter().sum();
    let effective_line_gap = if lines.len() > 1 && l.align_content == Some(Align::SpaceBetween) {
        if cross_capacity > line_sum {
            (cross_capacity - line_sum) / (lines.len() - 1) as f64
        } else {
            0.
        }
    } else {
        l.line_gap
    };
    let mut cross_cursor = pad_start[cross] + if lines.len() > 1 && l.align_content != Some(Align::SpaceBetween) {
        l.align.overflow_offset(cross_capacity - intrinsic_cross)
    } else { 0. };
    for (line, span) in lines.iter().zip(line_cross) {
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
            if cross_mode == SizeMode::Fill || (align == Align::Stretch && cross_mode != SizeMode::Relative) {
                fit_axis(c, cross, span, border)
            }
            let m = metrics(c, border);
            let shift = align.offset(span - m[cross + 2]);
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
    let mut nodes = n.children.iter().chain(std::iter::once(&n.id))
        .map(|id| (id.clone(), doc.nodes[id].clone())).collect();
    grid_node_tracks(&mut nodes, id, &layout)
}

fn grid_with_tracks(doc: &mut Document, id: &str, l: &Layout) -> Result<(Vec<f64>, Vec<f64>), String> {
    grid_node_tracks(&mut doc.nodes, id, l)
}
fn grid_node_tracks(nodes: &mut crate::scene::DocumentNodes, id: &str, l: &Layout) -> Result<(Vec<f64>, Vec<f64>), String> {
    let children_before = nodes[id].children.clone();
    let cols_count = l.columns.max(1);
    let ids: Vec<_> = nodes[id]
        .children
        .iter()
        .filter(|id| {
            let n = &nodes[*id];
            n.visible && !n.sizing_value().absolute
        })
        .cloned()
        .collect();
    let mut placed: Vec<Option<(String, usize, usize, usize, usize)>> = vec![None; ids.len()];
    let mut occupied: Vec<Vec<bool>> = Vec::new();
    let mut work = 0usize;
    let ensure_rows = |occupied: &mut Vec<Vec<bool>>, end_row: usize| -> Result<(), String> {
        if end_row > 4096 {
            return Err("Grid row budget exceeded".into());
        }
        while occupied.len() < end_row {
            occupied.push(vec![false; cols_count]);
        }
        Ok(())
    };
    let is_free = |occupied: &[Vec<bool>], row: usize, col: usize, rows: usize, span: usize| -> bool {
        col + span <= cols_count
            && (row..row + rows).all(|r| (col..col + span).all(|c| !occupied[r][c]))
    };
    let mark_occupied = |occupied: &mut [Vec<bool>], row: usize, col: usize, rows: usize, span: usize| {
        for line in &mut occupied[row..row + rows] {
            for cell in &mut line[col..col + span] {
                *cell = true;
            }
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

    let mut sizing = nodes[id].sizing_value();
    if sizing.width == SizeMode::Hug
        && slots.iter().any(|(c_id, _, col, _, span)| {
            nodes[c_id].sizing_value().width == SizeMode::Fill
                && col_tracks[*col..*col + *span]
                    .iter()
                    .any(|t| matches!(t, GridTrack::Flex { .. }))
        })
    {
        sizing.width = SizeMode::Fixed;
        nodes.get_mut(id).unwrap().sizing = Some(sizing.clone());
    }
    if sizing.height == SizeMode::Hug
        && (l.fill_rows
            || row_tracks.iter().any(|t| matches!(t, GridTrack::Flex { .. }))
            || slots.iter().any(|(c_id, row, _, span, _)| {
                nodes[c_id].sizing_value().height == SizeMode::Fill
                    && row_tracks[*row..*row + *span]
                        .iter()
                        .any(|t| !matches!(t, GridTrack::Fixed { .. }))
            }))
    {
        sizing.height = SizeMode::Fixed;
        nodes.get_mut(id).unwrap().sizing = Some(sizing.clone());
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
            col_widths[*col] = col_widths[*col].max(metrics(&nodes[c_id], 0.)[2]);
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
                let current: f64 = col_widths[*col..*col + *span].iter().sum::<f64>()
                    + l.gap * (*span - 1) as f64;
                let deficit = (metrics(&nodes[c_id], 0.)[2] - current).max(0.) / hug_cols.len() as f64;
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
                .map(|t| if let GridTrack::Flex { value } = *t { value } else { 0. })
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (*col..*col + *span)
                    .filter(|&c| !matches!(col_tracks[c], GridTrack::Flex { .. }))
                    .map(|c| col_widths[c])
                    .sum();
                let need = ((metrics(&nodes[c_id], 0.)[2] - l.gap * (*span - 1) as f64 - non_fr)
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
        let total_w = col_widths.iter().sum::<f64>()
            + l.gap * (cols_count - 1) as f64
            + l.padding[1]
            + l.padding[3];
        let p = nodes.get_mut(id).unwrap();
        resize(p, total_w, p.height);
    } else {
        let total_fr: f64 = col_tracks
            .iter()
            .map(|t| if let GridTrack::Flex { value } = *t { value } else { 0. })
            .sum();
        if total_fr > 0. {
            let fixed_hug_sum: f64 = col_widths.iter().sum();
            let avail = (nodes[id].width
                - l.padding[1]
                - l.padding[3]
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
        let n = nodes.get_mut(child).unwrap();
        if n.sizing_value().width == SizeMode::Fill
            || n.sizing_value().align_self.unwrap_or(l.align) == Align::Stretch
        {
            fit_axis(n, 0, w, 0.);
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
            heights[*row] = heights[*row].max(metrics(&nodes[child], 0.)[3]);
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
                let deficit =
                    (metrics(&nodes[child], 0.)[3] - current).max(0.) / hug_rows.len() as f64;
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
                .map(|t| if let GridTrack::Flex { value } = *t { value } else { 0. })
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (*row..*row + *span)
                    .filter(|&r| !matches!(row_tracks[r], GridTrack::Flex { .. }))
                    .map(|r| heights[r])
                    .sum();
                let need = ((metrics(&nodes[child], 0.)[3]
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
            + l.padding[0]
            + l.padding[2];
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, natural);
    } else {
        let total_row_fr: f64 = row_tracks
            .iter()
            .map(|t| if let GridTrack::Flex { value } = *t { value } else { 0. })
            .sum();
        if total_row_fr > 0. && rows > 0 {
            let non_flex_h: f64 = (0..rows)
                .filter(|&r| !matches!(row_tracks[r], GridTrack::Flex { .. }))
                .map(|r| heights[r])
                .sum();
            let avail_h = (nodes[id].height
                - l.padding[0]
                - l.padding[2]
                - l.line_gap * (rows - 1) as f64
                - non_flex_h)
                .max(0.);
            for (r, track) in row_tracks.iter().enumerate() {
                if let GridTrack::Flex { value } = *track {
                    heights[r] = avail_h * (value / total_row_fr);
                }
            }
        }
    }

    for (child, row, col, span, cols) in slots {
        let w = col_widths[col..col + cols].iter().sum::<f64>() + l.gap * (cols - 1) as f64;
        let h = heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
        let n = nodes.get_mut(&child).unwrap();
        let s = n.sizing_value();
        if s.height == SizeMode::Fill || s.align_self.unwrap_or(l.align) == Align::Stretch {
            fit_axis(n, 1, h, 0.);
        }
        let m = metrics(n, 0.);
        let align = s.align_self.unwrap_or(l.align);
        let dx = align.offset(w - m[2]);
        let dy = align.offset(h - m[3]);
        place(
            n,
            l.padding[3] + col_widths[..col].iter().sum::<f64>() + col as f64 * l.gap + dx,
            l.padding[0] + heights[..row].iter().sum::<f64>() + row as f64 * l.line_gap + dy,
            0.,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((col_widths, heights))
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
    position: f64, size: f64, old: f64, new: f64,
    opcode: ConstraintOpcode, legacy_bits: Option<u8>, relative: Option<f64>,
) -> (f64, f64) {
    let Some(mode) = opcode.anchor_mode() else { return (position, size); };
    if let Some(extent) = relative {
        // Relative size used to follow the imported Scale anchor and move the
        // pinned edge. Bits 3 and 6 keep that edge and only adopt the new extent.
        if let Some(bits) = legacy_bits.filter(|bits| matches!(bits, 3 | 6))
            && let Ok(geometry) = crate::sketch::pin_flexible_edge(position, size, old, new, extent, bits)
        {
            return geometry;
        }
        let start = match mode {
            Anchor::Start => position,
            Anchor::Center => position + (new - old + size - extent) / 2.,
            Anchor::End => position + new - old + size - extent,
            Anchor::Scale => constraint_projection::proportional_map(position + size / 2., old, new) - extent / 2.,
            // Two explicit pins continue to define both margins.
            Anchor::Stretch => return anchor(position, size, old, new, mode),
        };
        return (start, extent);
    }
    if old != new && let Some(bits) = legacy_bits {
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
pub(crate) fn pose_constraint_fixed(node:&crate::scene::Node,parent:Option<&crate::scene::Node>,page_root:bool)->bool{
    let Some(c)=&node.constraints else{return true};
    let Some(parent)=parent else{return page_root};
    let same=|a:f64,b:f64|a.to_bits()==b.to_bits();
    let (Some(w),Some(h))=(c.reference_width,c.reference_height)else{return false};
    if !same(w,parent.width)||!same(h,parent.height){return false}
    let (x,width)=anchor(node.transform.0[4],node.width,w,parent.width,c.horizontal);
    let (y,height)=anchor(node.transform.0[5],node.height,h,parent.height,c.vertical);
    same(x,node.transform.0[4])&&same(y,node.transform.0[5])&&same(width,node.width)&&same(height,node.height)
}
/// Resize the editable boxes within a Graphic. Keep a rotated child's basis
/// and appearance so Sketch can represent it as its original layer type.
fn resize_graphic_member(doc: &mut Document, id: &str, sx: f64, sy: f64, parent_width: f64, parent_height: f64) {
    let node = doc.nodes.get_mut(id).unwrap();
    let (old_width, old_height) = (node.width, node.height);
    let center = node.transform.point(crate::math::Point::new(old_width * 0.5, old_height * 0.5));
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
    if let Some(c) = &mut node.constraints {
        c.reference_width = Some(parent_width);
        c.reference_height = Some(parent_height);
    }
    if node.layout.as_ref().is_none_or(|layout| layout.mode == Flow::None) {
        let children = node.children.clone();
        for child in children {
            resize_graphic_member(doc, &child, width / old_width, height / old_height, width, height);
        }
    }
}

/// Authored Sketch rotation and flips, when they still describe this node.
fn authored_sketch_frame(doc: &Document, node: &Node) -> Option<([f64; 4], f64, [bool; 2])> {
    let value: serde_json::Value =
        serde_json::from_str(crate::interop::sketch_binding(doc, node, "sketchSourceTransform")?).ok()?;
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
    if source_composed.0.iter().zip(source_matrix).any(|(left, right)| (left - right).abs() > 1e-4) {
        return None;
    }
    let current = node.transform.0;
    if (source_frame[2] - node.width).abs() <= 1e-6
        && (source_frame[3] - node.height).abs() <= 1e-6
        && source_matrix.iter().zip(current).all(|(left, right)| (left - right).abs() <= 1e-6)
    {
        return Some((source_frame, rotation, flip));
    }
    if source_matrix[..4].iter().zip(&current[..4]).any(|(left, right)| (left - right).abs() > 1e-6) {
        return None;
    }
    let placed = [
        current[4] - node.width / 2. + current[0] * node.width / 2. + current[2] * node.height / 2.,
        current[5] - node.height / 2. + current[1] * node.width / 2. + current[3] * node.height / 2.,
        node.width,
        node.height,
    ];
    let composed = crate::sketch::geometry::layer_transform(placed, rotation, flip);
    if composed.0.iter().zip(current).any(|(left, right)| (left - right).abs() > 1e-4) {
        return None;
    }
    Some((placed, rotation, flip))
}

/// Frame solved for a rotated or flipped layer. Identity stays on the
/// translation path so the common pin does not pay for a trig round trip.
fn rigid_pin_frame(doc: &Document, node: &Node) -> Option<([f64; 4], f64, [bool; 2])> {
    if node.constrain_proportions || node.transform.0[..4] == [1., 0., 0., 1.] {
        return None;
    }
    authored_sketch_frame(doc, node)
        .or_else(|| crate::sketch::geometry::frame_placement(node.transform, node.width, node.height))
}

fn constrain(doc: &mut Document, parent: &str) {
    let p = &doc.nodes[parent];
    let (w, h) = (p.width, p.height);
    let graphic = p.graphic;
    // A Smart Layout group owns its direct children's main-axis geometry.
    // Legacy resize masks on those children must not fight the reflow when a
    // hidden sibling shrinks the group.
    let smart_layout = crate::sketch_smart_layout::has_model(doc, p);
    let flow = p.layout.as_ref().is_some_and(|l| l.mode != Flow::None);
    let relative_in_frame = p.kind == "frame" && !flow;
    let use_master_source = crate::interop::sketch_responsive_instance(doc, p);
    let children = p.children.clone();
    for id in children {
        if smart_layout {
            continue;
        }
        if graphic {
            let mut c = doc.nodes[&id].constraints.clone().unwrap_or_default();
            let sx = w / c.reference_width.unwrap_or(w);
            let sy = h / c.reference_height.unwrap_or(h);
            if sx != 1. || sy != 1. {
                resize_graphic_member(doc, &id, sx, sy, w, h);
            }
            c.reference_width = Some(w);
            c.reference_height = Some(h);
            doc.nodes.get_mut(&id).unwrap().constraints = Some(c);
            continue;
        }
        let [legacy_x, legacy_y] = if flow {
            [None; 2]
        } else {
            crate::interop::sketch_resize_axes(doc, &doc.nodes[&id], use_master_source)
        };
        let rigid_frame = if flow {
            None
        } else {
            rigid_pin_frame(doc, &doc.nodes[&id])
        };
        let n = doc.nodes.get_mut(&id).unwrap();
        let [relative_width, relative_height] = if relative_in_frame {
            [relative_size(n, 0, w, 0.).map(|(size, _)| size), relative_size(n, 1, h, 0.).map(|(size, _)| size)]
        } else {
            [None; 2]
        };
        if let Some(mut c) = n.constraints.clone() {
            if !flow {
                let horizontal = ConstraintOpcode::from_anchor(0, c.horizontal);
                let vertical = ConstraintOpcode::from_anchor(1, c.vertical);
                // Rotation and flips are around the frame center. Scaling the
                // baked translation moves the pinned edge with the whole axis.
                if let Some((frame, rotation, flip)) = rigid_frame {
                    let (x, nw) = constrained_axis(
                        frame[0], frame[2], c.reference_width.unwrap_or(w), w, horizontal, legacy_x, relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        frame[1], frame[3], c.reference_height.unwrap_or(h), h, vertical, legacy_y, relative_height,
                    );
                    let moved = (x - frame[0]).abs() > 1e-6
                        || (y - frame[1]).abs() > 1e-6
                        || (nw - frame[2]).abs() > 1e-6
                        || (nh - frame[3]).abs() > 1e-6;
                    if moved {
                        n.transform = crate::sketch::geometry::layer_transform([x, y, nw, nh], rotation, flip);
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
                        n.transform.0[4], n.width, c.reference_width.unwrap_or(w), w, horizontal, legacy_x, relative_width,
                    );
                    let (y, nh) = constrained_axis(
                        n.transform.0[5], n.height, c.reference_height.unwrap_or(h), h, vertical, legacy_y, relative_height,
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
            resize(n, relative_width.unwrap_or(n.width), relative_height.unwrap_or(n.height));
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
pub(crate) fn reflow_animated_stacks(doc: &mut Document, ids: &[String]) -> Result<(), String> {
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
    let mut ordered: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| doc.nodes.contains_key(*id))
        .collect();
    ordered.sort_by(|a, b| depth(b).cmp(&depth(a)).then_with(|| a.cmp(b)));
    for id in ordered {
        let Some(layout) = doc.nodes[id].layout.clone() else {
            continue;
        };
        match layout.mode {
            Flow::Horizontal | Flow::Vertical => flex(doc, id, &layout)?,
            Flow::Grid => grid(doc, id, &layout)?,
            Flow::None => {}
        }
    }
    Ok(())
}
pub fn resolve(doc: &mut Document, fonts: &Fonts) -> Result<(), String> {
    resolve_roots(doc,fonts,None)
}
pub(crate) fn resolve_roots(doc:&mut Document,fonts:&Fonts,roots:Option<&std::collections::BTreeSet<String>>)->Result<(),String>{
    if roots.is_none(){crate::code_blocks::resolve(doc)?;}
    if !doc
        .nodes
        .values()
        .any(|n| n.graphic || n.layout.is_some() || n.sizing.is_some() || n.constraints.is_some()
            || crate::sketch_smart_layout::has_model(doc, n))
    {
        return if roots.is_none(){crate::connectors::resolve(doc)}else{Ok(())};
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
            if roots.is_some_and(|roots|!roots.contains(id)){continue;}
            order(doc, id, &mut ordered)
        }
    }
    // Text, fonts, runs and text sizing limits are immutable during this solve.
    // Component/variable expansion does not run inside this solve. Retain two
    // scalars per constrained Hug text, keyed by this document's stable map ID;
    // discard them on return, before any subsequent edits or component rebuild.
    let scoped_state=|doc:&Document|ordered.iter().map(|id|{let n=&doc.nodes[id];(n.transform,n.width,n.height)}).collect::<Vec<_>>();
    // FIG carries the measured text boxes. Use that measurement until an edit
    // changes the layout inputs or a parent supplies different dimensions.
    let mut source_text_boxes = BTreeMap::new();
    if let Some(layouts) = doc.design_system.as_ref().and_then(|system| system.sketch_containers.get("textSourceLayouts")) {
        for id in &ordered {
            let n = &doc.nodes[id];
            if n.kind != "text" { continue; }
            let Some(source) = layouts.get(id).or_else(|| n.instance_origin.as_deref()
                .and_then(|origin| crate::interop::fig_instance_text_layout(layouts, origin)))
            else { continue; };
            if source.get("format").and_then(serde_json::Value::as_str) != Some("fig") { continue; }
            let width = source.get("width").and_then(serde_json::Value::as_f64);
            let height = source.get("height").and_then(serde_json::Value::as_f64);
            if width == Some(n.width) && height == Some(n.height) && crate::interop::text_layout_signature_matches(n, source) {
                source_text_boxes.insert(id.clone(), (n.width, n.height));
            }
        }
    }
    let retains_text_box = |id: &String, n: &Node| source_text_boxes.get(id) == Some(&(n.width, n.height));
    let mut constrained_text_sizes = BTreeMap::new();
    let mut initial_size = |id: &String, n: &mut Node| -> Result<(), String> {
        resize(n, n.width, n.height);
        if !retains_text_box(id, n) && size_text(n, fonts)? {
            constrained_text_sizes.insert(id.clone(), (n.width, n.height));
        }
        Ok(())
    };
    if roots.is_some() {
        // Mutable iteration detaches a shared payload. Select the island
        // before getting mutable nodes, in the same key order as the full map.
        for id in ordered.iter().collect::<std::collections::BTreeSet<_>>() {
            initial_size(id, doc.nodes.get_mut(id).expect("ordered node"))?;
        }
    } else {
        for (id, n) in &mut doc.nodes { initial_size(id, n)?; }
    }
    for _ in 0..68 {
        let before = if roots.is_some(){scoped_state(doc)}else{state(doc)};
        for id in ordered.iter().rev() {
            constrain(doc, id)
        }
        for id in &ordered {
            let n = doc.nodes.get_mut(id).expect("ordered node");
            if let Some(&(width, height)) = constrained_text_sizes.get(id) {
                // Replay resizing, since parent constraints/stretch can change
                // the current dimensions between bottom-up layout passes.
                resize(n, width, height);
            } else if !retains_text_box(id, n) {
                size_text(n, fonts)?;
            }
            if let Some(l) = doc.nodes[id].layout.clone() {
                match l.mode {
                    Flow::None => crate::sketch_smart_layout::reflow(doc, id),
                    Flow::Horizontal | Flow::Vertical => flex(doc, id, &l)?,
                    Flow::Grid => grid(doc, id, &l)?,
                }
            } else {
                // Archived Sketch Smart Layout groups keep their own one-axis
                // reflow; an explicit stack above always wins.
                crate::sketch_smart_layout::reflow(doc, id);
            }
        }
        let after = if roots.is_some(){scoped_state(doc)}else{state(doc)};
        if before.iter().zip(&after).all(|((a, w, h), (b, x, y))| {
            a.0.iter().zip(b.0).all(|(a, b)| (a - b).abs() < 1e-7)
                && (w - x).abs() < 1e-7
                && (h - y).abs() < 1e-7
        }) {
            return if roots.is_none(){crate::connectors::resolve(doc)}else{Ok(())};
        }
    }
    Err("Layout did not converge; inspect nested hug/fill sizing".into())
}
pub fn changes(json: &str, fonts: &Fonts) -> Result<String, String> {
    crate::capacity::check_document_bytes(json.len())?;
    let mut doc: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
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
            })).unwrap();
            assert_eq!(text_anchor_factor(&node), expected, "{align}/{direction}/{text}");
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
        frame.layout = Some(Layout {
            mode: Flow::Vertical,
            gap,
            padding,
            ..Default::default()
        });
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        frame.layout = Some(Layout {
            mode: Flow::Horizontal,
            gap,
            line_gap,
            wrap,
            justify,
            padding: [0.; 4],
            ..Default::default()
        });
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
        });
        doc
    }

    fn place_of(doc: &Document, id: &str) -> (f64, f64) {
        // Placed origin lives in the transform's translation column.
        let m = metrics(&doc.nodes[id], 0.);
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
        flex(&mut wrapped, "f", &layout).unwrap();
        // Two 50-high lines with an 8-unit gap leave 92 units to distribute.
        assert_eq!(place_of(&wrapped,"c0"), (20.,46.));
        assert_eq!(place_of(&wrapped,"c2"), (75.,104.));
        assert_eq!(distribution(Align::UnsafeCenter,-100.,3,4.,10.),(-50.,4.));
        assert_eq!(distribution(Align::UnsafeEnd,-100.,3,4.,10.),(-100.,4.));
    }
    #[test]
    fn greedy_break_moves_third_child_to_second_line() {
        // capacity 250: c1(100)+gap+c2(100)=210 fits; c3 needs +110 → line 2.
        let mut doc = wrap_doc(250., 10., 20., true, Align::Start);
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
        let (x0, _) = place_of(&doc, "c0");
        let (x1, _) = place_of(&doc, "c1");
        // line 1 free = 250-210 = 40 → gap grows by 40 → x1 = 100+50 = 150
        assert!((x0 - 0.).abs() < 1e-9, "x0 {x0}");
        assert!((x1 - 150.).abs() < 1e-9, "x1 {x1}");
    }

    #[test]
    fn line_gap_separates_lines_with_default_heights() {
        let mut doc = wrap_doc(250., 0., 33., true, Align::Start);
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut stays, &Default::default()).unwrap();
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
        resolve(&mut wraps, &Default::default()).unwrap();
        let (_, y0) = place_of(&wraps, "c0");
        let (_, y1) = place_of(&wraps, "c1");
        assert!(y1 > y0, "5e-7 overflow exceeds the epsilon and wraps");
    }

    /// Capacity clamps at zero: every child takes its own line and all
    /// placements stay finite — the candidate search never fails.
    #[test]
    fn near_zero_capacity_still_places_every_child() {
        let mut doc = wrap_doc(1e-8, 0., 0., true, Align::Start);
        resolve(&mut doc, &Default::default()).unwrap();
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
        frame.layout = Some(Layout {
            mode: Flow::Vertical,
            ..Default::default()
        });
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
        });
        doc
    }

    #[test]
    fn solved_stack_passes_the_invariant_check() {
        let mut doc = stack_doc();
        resolve(&mut doc, &Default::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        enforce_stack_layout_invariants(&doc, "f", &before).unwrap();
    }

    #[test]
    fn negative_child_geometry_violates_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &Default::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("a").unwrap().width = -1.;
        let err = enforce_stack_layout_invariants(&doc, "f", &before).unwrap_err();
        assert!(err.starts_with("Stack layout invariant violated"), "{err}");
    }

    #[test]
    fn reordered_children_violate_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &Default::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("f").unwrap().children.reverse();
        assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
    }

    #[test]
    fn non_finite_translation_violates_the_invariant() {
        let mut doc = stack_doc();
        resolve(&mut doc, &Default::default()).unwrap();
        let before = doc.nodes["f"].children.clone();
        doc.nodes.get_mut("a").unwrap().transform.0[4] = f64::NAN;
        assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
    }

    /// Grid solves pass through the same invariant surface.
    #[test]
    fn solved_grid_passes_the_invariant_check() {
        let mut doc = stack_doc();
        doc.nodes.get_mut("f").unwrap().layout = Some(Layout {
            mode: Flow::Grid,
            columns: 2,
            ..Default::default()
        });
        resolve(&mut doc, &Default::default()).unwrap();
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
        frame.layout = Some(Layout {
            mode: Flow::Grid,
            gap,
            line_gap,
            columns,
            padding: [0.; 4],
            ..Default::default()
        });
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
        let (_, y2) = origin(&doc, "c2");
        assert!(y2 > 0., "c2 avoids the spanned area (y {y2})");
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        resolve(&mut doc, &Default::default()).unwrap();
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
        frame.layout = Some(Layout {
            mode: Flow::Vertical,
            gap: 8.,
            padding: [16.; 4],
            ..Default::default()
        });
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
        });
        resolve(&mut doc, &Default::default()).unwrap();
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
}

#[cfg(test)]
mod grid_read_scope_tests {
    use super::*;
    #[test]
    fn grid_query_matches_full_solve_without_mutating_authored_islands() {
        let mut frame=crate::facet::sample_node("grid","frame");frame.width=180.;frame.height=160.;
        frame.layout=Some(Layout{mode:Flow::Grid,columns:2,gap:10.,line_gap:20.,padding:[0.;4],..Layout::default()});
        let mut nodes=BTreeMap::new();
        for i in 0..4 {let id=format!("child{i}");let mut n=crate::facet::sample_node(&id,"rectangle");n.width=80.;n.height=50.+i as f64*10.;frame.children.push(id.clone());nodes.insert(id,n);}
        nodes.insert(frame.id.clone(),frame);
        let mut cold=crate::facet::sample_node("cold","frame");cold.width=300.;cold.height=200.;nodes.insert(cold.id.clone(),cold);
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":20,"id":"d","name":"grid","pages":[{"id":"p","name":"p","background":"#ffffff","children":["grid","cold"]}],"nodes":nodes})).unwrap();
        let original=serde_json::to_vec(&doc).unwrap();let l=doc.nodes["grid"].layout.as_ref().unwrap().clone();
        let expected=grid_with_tracks(&mut doc.clone(),"grid",&l).unwrap();
        assert_eq!(grid_tracks(&doc,"grid").unwrap(),expected);
        assert_eq!(serde_json::to_vec(&doc).unwrap(),original);
        doc.nodes.get_mut("cold").unwrap().opacity=f64::NAN;
        assert!(grid_tracks(&doc,"grid").is_err(),"unrelated invalid data still fails original admission");
    }
}
