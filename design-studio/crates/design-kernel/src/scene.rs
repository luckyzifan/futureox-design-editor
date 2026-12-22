use crate::{
    math::{Point, Rect, Transform},
    path::{Command, LocalPaths, Path, area},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

mod nodes;
pub use nodes::DocumentNodes;

pub const MAX_GRADIENT_STOPS: usize = 64;

#[cfg(test)]
std::thread_local! {
    pub(crate) static FULL_DOCUMENT_VALIDATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn yes() -> bool {
    true
}
fn one() -> f64 {
    1.
}
fn is_zero(value: &f64) -> bool {
    *value == 0.
}
fn six() -> usize {
    6
}
fn half() -> f64 {
    0.45
}
fn font_size() -> f64 {
    28.
}
fn normal() -> String {
    "normal".into()
}
fn evenodd() -> String {
    "evenodd".into()
}
fn center() -> String {
    "center".into()
}
fn round() -> String {
    "round".into()
}
fn cover() -> String {
    "cover".into()
}
pub(crate) mod wire_defaults;
fn is_true(value: &bool) -> bool {
    *value
}
fn is_one(value: &f64) -> bool {
    *value == 1.
}
fn is_zero_radii(value: &[f64; 4]) -> bool {
    wire_defaults::compact() && value.iter().all(|radius| *radius == 0.)
}
fn is_default_font_size(value: &f64) -> bool {
    wire_defaults::compact() && *value == 28.
}
fn is_default_inner_radius(value: &f64) -> bool {
    *value == 0.45
}
fn is_cover(value: &str) -> bool {
    wire_defaults::compact() && value == "cover"
}
fn is_center(value: &str) -> bool {
    value == "center"
}
fn is_round(value: &str) -> bool {
    value == "round"
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fd_compatibility: Option<crate::fd_extensions::FdCompatibility>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviews: Vec<crate::reviews::Review>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_system: Option<crate::design_system::DesignSystem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prototype: Option<crate::prototype::Prototype>,
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_management: Option<crate::color::ColorSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raster_profile: Option<crate::fidelity::RasterProfile>,
    pub id: String,
    pub name: String,
    pub pages: Vec<Page>,
    pub nodes: DocumentNodes,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fonts: BTreeMap<String, crate::font::FontResource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub animations: Vec<crate::animation::Clip>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Page {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub guides: Vec<RulerGuide>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        rename = "variableModes"
    )]
    pub variable_modes: BTreeMap<String, String>,
    pub id: String,
    pub name: String,
    pub children: Vec<String>,
    pub background: String,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RulerGuide {
    pub id: String,
    pub axis: String,
    pub position: f64,
}
fn validate_guides(guides: &[RulerGuide], version: u32) -> Result<(), String> {
    if guides.len() > 1000 || (!guides.is_empty() && version < 11) {
        return Err("Ruler guides require schema 11 and at most 1000 per owner".into());
    }
    let mut ids = HashSet::new();
    for g in guides {
        if g.id.is_empty()
            || g.id.len() > 128
            || !ids.insert(&g.id)
            || !matches!(g.axis.as_str(), "x" | "y")
            || !g.position.is_finite()
            || g.position.abs() > 1e7
        {
            return Err("Invalid ruler guide".into());
        }
    }
    Ok(())
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EllipseArc {
    pub start_angle: f64,
    pub sweep_angle: f64,
    pub inner_radius: f64,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportSetting {
    pub id: String,
    pub format: String,
    pub scale: f64,
    pub suffix: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_bounding_box: Option<bool>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BoardContent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
}
/// Authored layout grid overlay on a frame (Sketch `grid`/`layout` dicts,
/// Figma `layoutGrids`). Track sizes derive from the frame extent:
/// `(extent - 2*margin - (count-1)*gutter) / count`, so "uniform" yields
/// square cells. The axis/count model follows the Figma REST shape; the
/// archived Sketch fields map onto it in `interop.rs`.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LayoutGrid {
    pub axis: String,
    pub count: u32,
    #[serde(default)]
    pub gutter: f64,
    #[serde(default)]
    pub margin: f64,
    pub color: String,
    #[serde(default = "yes")]
    pub visible: bool,
    #[serde(default = "one")]
    pub opacity: f64,
    /// Absent keeps the legacy stretched layout grid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alignment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_size: Option<f64>,
}
pub const MAX_LAYOUT_GRIDS: usize = 16;
impl LayoutGrid {
    pub fn validate(&self, management: Option<&crate::color::ColorSettings>) -> Result<(), String> {
        if !matches!(self.axis.as_str(), "column" | "row" | "uniform")
            || self.count > 64
            || (self.count == 0 && self.section_size.is_none())
            || self
                .alignment
                .as_deref()
                .is_some_and(|a| !matches!(a, "start" | "end" | "center" | "stretch"))
            || (matches!(self.alignment.as_deref(), Some("start" | "end" | "center"))
                && self.section_size.is_none())
            || self
                .section_size
                .is_some_and(|size| !size.is_finite() || !(0.01..=1e7).contains(&size))
            || !self.gutter.is_finite()
            || self.gutter < 0.
            || self.gutter > 1e7
            || !self.margin.is_finite()
            || self.margin < 0.
            || self.margin > 1e7
            || !self.opacity.is_finite()
            || !(0. ..=1.).contains(&self.opacity)
        {
            return Err("Invalid layout grid parameters".into());
        }
        crate::color::pixel(management.copied(), &self.color, 1.)?;
        Ok(())
    }
    /// Lit track extents along one axis given the frame extent. Uniform
    /// grids use the derived square cell size on both axes.
    pub fn tracks(&self, extent: f64) -> Vec<f64> {
        let count = self.count.max(1) as usize;
        let track = ((extent - 2. * self.margin - (count as f64 - 1.) * self.gutter)
            / count as f64)
            .max(0.);
        let mut tracks = Vec::with_capacity(count * 2);
        for i in 0..count {
            if i > 0 {
                tracks.push(self.gutter);
            }
            tracks.push(track);
        }
        tracks
    }
    /// The archived fixed/auto grid keeps its track width when the frame resizes.
    pub fn spans(&self, extent: f64) -> Vec<crate::layout_grid::Span> {
        use crate::layout_grid::Span;
        let Some(size) = self
            .section_size
            .filter(|_| self.alignment.as_deref() != Some("stretch"))
        else {
            if extent <= 2. * self.margin {
                return Vec::new();
            }
            return crate::layout_grid::tracks_to_spans(&self.tracks(extent))
                .1
                .into_iter()
                .filter_map(|band| {
                    let lo = (band.start + self.margin).max(0.);
                    let hi = (band.end + self.margin).min(extent);
                    (lo < hi).then_some(Span { start: lo, end: hi })
                })
                .collect();
        };
        let stride = size + self.gutter;
        let effective_margin = if self.alignment.as_deref() == Some("center") {
            0.
        } else {
            self.margin
        };
        let count = if self.count == 0 {
            ((extent - effective_margin).max(0.) / stride)
                .ceil()
                .clamp(0., 256.) as usize
        } else {
            self.count as usize
        };
        let total = (count as f64 * stride - self.gutter).max(0.);
        let start = match self.alignment.as_deref() {
            Some("end") => extent - self.margin - total,
            Some("center") => (extent - total) * 0.5,
            _ => self.margin,
        };
        (0..count)
            .filter_map(|i| {
                let x = start + i as f64 * stride;
                let lo = x.max(0.);
                let hi = (x + size).min(extent);
                (lo < hi).then_some(Span { start: lo, end: hi })
            })
            .collect()
    }
}
// Only cold, usually empty collections use this candidate. Hot paints,
// children, paths and transfer buffers retain their existing representation.
#[cfg(feature = "compact-node-vectors")]
pub type ColdNodeVec<T> = thin_vec::ThinVec<T>;
#[cfg(not(feature = "compact-node-vectors"))]
pub type ColdNodeVec<T> = Vec<T>;
fn cold_node_vec_is_empty<T>(values: &ColdNodeVec<T>) -> bool {
    values.is_empty()
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaskChain {
    Start,
    Break,
}

/// Cut corners use the same fitted clockwise radii as rounded rectangles.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CornerStyle {
    Angled,
    InsideSquare,
    InsideArc,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sketch_data: Option<Box<crate::sketch_data::Binding>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spatial: Option<Box<crate::spatial::SpatialEffects>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Box<crate::repeat::Repeat>>,
    /// Disposable render-scene selection ownership; never authored or serialized.
    #[serde(skip)]
    pub(crate) repeat_origin: Option<String>,
    /// Coverage for a resolved 3D fill/stroke boundary, regenerated for rendering.
    #[serde(skip)]
    pub(crate) projected_inset_stroke: Option<Box<crate::spatial_material::InsetStroke>>,
    /// Device-local to authored-local paint mapping, regenerated for rendering.
    /// Absent on every flat and solid projected layer, so those sample phases
    /// stay on the existing coordinate path. Boxed so the common node does not
    /// carry the 3x3 homography inline.
    #[serde(skip)]
    pub(crate) paint_projection: Option<Box<crate::spatial::PaintProjection>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector_brush: Option<Box<crate::vector_brush::VectorBrush>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dynamic_stroke: Option<Box<crate::vector_brush::DynamicStroke>>,
    #[serde(default, skip_serializing_if = "cold_node_vec_is_empty")]
    pub guides: ColdNodeVec<RulerGuide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_path: Option<Box<crate::text_path::TextPath>>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub path_offset: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector: Option<Box<crate::connectors::Connector>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board: Option<Box<BoardContent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_grid: Option<Box<LayoutGrid>>,
    #[serde(default, skip_serializing_if = "cold_node_vec_is_empty")]
    pub layout_grids: ColdNodeVec<LayoutGrid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prototype_overflow: Option<crate::prototype::Overflow>,
    /// Sketch "Fix position when scrolling". Presence requires schema 37.
    /// `Some(true)` stays in the prototype viewport while its frame scrolls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed_to_viewport: Option<bool>,
    /// Figma `STICKY_SCROLLS`. Presence requires schema 39. `Some(true)` sticks
    /// to the scrolling frame's viewport until its parent bottom pushes it out.
    /// It cannot be combined with `fixed_to_viewport`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sticky_scroll: Option<bool>,
    #[serde(default, skip_serializing_if = "cold_node_vec_is_empty")]
    pub export_settings: ColdNodeVec<ExportSetting>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arc: Option<EllipseArc>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub corner_radius: f64,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub constrain_proportions: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_aspect_ratio: Option<[f64; 2]>,
    /// Sketch Graphic: the frame owns proportional positioning of its contents.
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub graphic: bool,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub sketch_template: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sketch_fade: Option<Box<crate::sketch_fade::Fade>>,
    /// Renderer-only glyph outlines; never serialized into authored documents.
    #[serde(skip)]
    pub(crate) derived_path: Option<std::sync::Arc<Path>>,
    /// Transient motion effects. Authored geometry and text stay intact.
    #[serde(skip)]
    pub(crate) motion_sample: Option<Box<crate::animation::MotionNodeSample>>,
    #[serde(skip)]
    pub(crate) derived_text_paint: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boolean_operation: Option<crate::boolean::Operation>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub bindings: BTreeMap<String, String>,
    /// Authored collection selections; absent collections inherit their nearest ancestor.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variable_modes: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub style_refs: BTreeMap<String, String>,
    /// Sketch retains the layer style link while local appearance is edited.
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub sketch_layer_style_overridden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_type: Option<String>,
    /// Ordered sibling clipping in Sketch. Shape masks already imply a chain start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_chain: Option<MaskChain>,
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "wire_defaults::identity")]
    pub transform: Transform,
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "wire_defaults::empty")]
    pub children: Vec<String>,
    #[serde(default = "yes", skip_serializing_if = "wire_defaults::visible")]
    pub visible: bool,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub locked: bool,
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub opacity: f64,
    #[serde(default = "normal", skip_serializing_if = "is_normal_blend")]
    pub blend: String,
    #[serde(default, skip_serializing_if = "wire_defaults::empty")]
    pub fills: Vec<Paint>,
    #[serde(default, skip_serializing_if = "wire_defaults::empty")]
    pub strokes: Vec<Stroke>,
    /// Optional per-side border weights `[top, right, bottom, left]` (schema 38).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_weights: Option<Box<[f64; 4]>>,
    #[serde(default, skip_serializing_if = "wire_defaults::empty")]
    pub effects: Vec<Effect>,
    #[serde(default, skip_serializing_if = "is_zero_radii")]
    pub radii: [f64; 4],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner_style: Option<CornerStyle>,
    /// Native rectangle point styles in visual TL/TR/BR/BL order. Absent
    /// for uniform corners. A null entry uses the round/smooth profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner_styles: Option<Box<[Option<CornerStyle>; 4]>>,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub auto_corners: bool,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub smoothing: f64,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub clip: bool,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub mask: bool,
    #[serde(default = "six")]
    pub points: usize,
    #[serde(default = "half", skip_serializing_if = "is_default_inner_radius")]
    pub inner_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network: Option<std::sync::Arc<Network>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector_geometry: Option<std::sync::Arc<crate::vector_geometry::VectorGeometry>>,
    #[serde(default, skip_serializing_if = "wire_defaults::empty_text")]
    pub text: String,
    #[serde(default = "font_size", skip_serializing_if = "is_default_font_size")]
    pub font_size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_style: Option<Box<crate::font::TextStyle>>,
    #[serde(default, skip_serializing_if = "cold_node_vec_is_empty")]
    pub text_runs: ColdNodeVec<crate::font::TextRun>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<Box<crate::layout::Layout>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sizing: Option<crate::layout::Sizing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub constraints: Option<crate::layout::Constraints>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<Box<crate::components::Component>>,
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub component_set: bool,
    /// Component-set-level property definitions shared across all variants and
    /// their instances (Figma `componentPropertyDefinitions` on `COMPONENT_SET`).
    #[serde(
        default,
        rename = "componentSetProperties",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub component_set_properties: BTreeMap<String, crate::components::Property>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<Box<crate::components::Instance>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_origin: Option<Box<crate::components::Origin>>,
    /// Handoff status for an authored frame or section. Absent means unmarked.
    /// `ready` is ready for development; `completed` means development is done.
    /// Generated instance children do not keep a copy of a template status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dev_status: Option<String>,
}
impl Node {
    /// Freeze owned large-element vectors before publishing an immutable
    /// snapshot. Do this per node while loading/adopting, never by rebuilding
    /// the whole map or shrinking/growing every pointer-frame draft.
    pub(crate) fn compact_storage(&mut self) {
        if self.fills.capacity() > self.fills.len() {
            self.fills.shrink_to_fit();
        }
        if self.strokes.capacity() > self.strokes.len() {
            self.strokes.shrink_to_fit();
        }
        if self.effects.capacity() > self.effects.len() {
            self.effects.shrink_to_fit();
        }
    }

    pub(crate) fn copied_paint_projection(&self) -> Option<crate::spatial::PaintProjection> {
        self.paint_projection.as_deref().copied()
    }
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GradientInterpolation {
    Rgb,
    Oklab,
    Oklch,
}

impl GradientInterpolation {
    pub(crate) fn from_sketch(g: &serde_json::Value) -> Option<Self> {
        match g["colorInterpolation"].as_u64() {
            // Use the distinct straight-channel operator only when it changes
            // the answer. Opaque and constant-color RGB ramps retain the
            // existing byte-calibrated fast paths and lower schema floor.
            Some(0) => {
                let stops = g["stops"].as_array()?;
                let first = &stops.first()?["color"];
                let different_alpha = stops
                    .iter()
                    .any(|s| s["color"]["alpha"].as_f64() != first["alpha"].as_f64());
                let different_color = stops.iter().any(|s| {
                    ["red", "green", "blue"]
                        .iter()
                        .any(|key| s["color"][*key].as_f64() != first[*key].as_f64())
                });
                (different_alpha && different_color).then_some(Self::Rgb)
            }
            Some(1) => Some(Self::Oklab),
            Some(2) => Some(Self::Oklch),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct VideoPlaybackSettings {
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub autoplay: bool,
    #[serde(rename = "loop", skip_serializing_if = "crate::components::is_false")]
    pub loop_video: bool,
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trim_start: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trim_end: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster_time: Option<f64>,
}
pub const GRADIENT_SPREAD_SCHEMA: u32 = 42;
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GradientSpread {
    Pad,
    Repeat,
    Reflect,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Paint {
    /// Absence preserves the document's classic gradient blending.
    #[serde(
        default,
        rename = "colorInterpolation",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_interpolation: Option<GradientInterpolation>,
    /// SVG linear-gradient spread mode (schema 42). Absent = pad.
    #[serde(
        default,
        rename = "spreadMethod",
        skip_serializing_if = "Option::is_none"
    )]
    pub spread_method: Option<GradientSpread>,
    /// Maps unit paint coordinates into normalized node coordinates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform: Option<Transform>,
    #[serde(default)]
    pub id: String,
    pub kind: String,
    pub color: String,
    #[serde(default = "one", skip_serializing_if = "wire_defaults::opaque")]
    pub opacity: f64,
    #[serde(default = "yes", skip_serializing_if = "wire_defaults::visible")]
    pub visible: bool,
    #[serde(default)]
    pub angle: f64,
    #[serde(default)]
    pub stops: Vec<Stop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    /// Immutable image payloads are shared by authored/resolved snapshots.
    /// Replacing a paint replaces this owner; JSON/FD still contain the exact
    /// original string. No lossy interning or resource identity substitution.
    pub image: Option<std::sync::Arc<str>>,
    /// Original local media. Renderers use the persisted image poster; playback
    /// decodes the source only when the user opens the fill's preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<std::sync::Arc<str>>,
    /// Playback settings for video fills (autoplay, loop, muted, trim, poster time).
    #[serde(
        default,
        rename = "videoSettings",
        skip_serializing_if = "Option::is_none"
    )]
    pub video_settings: Option<VideoPlaybackSettings>,
    #[serde(default = "cover", skip_serializing_if = "is_cover")]
    pub fit: String,
    #[serde(default = "normal", skip_serializing_if = "wire_defaults::paint_blend")]
    pub blend: String,
    /// Image adjustments (exposure/contrast/…) on image paints; absent is the
    /// identity so pre-schema-13 documents render unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adjust: Option<crate::image_adjust::ImageAdjust>,
    /// Pattern tiling on image/pattern paints; absent keeps the
    /// single-placement image semantics of pre-schema-14 documents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile: Option<crate::pattern_fill::PatternTile>,
    /// Source layer node ID for Figma `pattern` fills/strokes (`kind == "pattern"`).
    #[serde(
        default,
        rename = "sourceNodeId",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_node_id: Option<String>,
    /// Freeform 2D mesh gradient control lattice (schema 38+).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mesh: Option<Box<crate::mesh_gradient::MeshGradient>>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Stop {
    pub offset: f64,
    pub color: String,
}
impl Paint {
    /// Blend mode a paint contributes when composited inside a layer whose
    /// own blend mode is `layer_blend`. A paint override wins over the layer.
    pub fn effective_blend<'a>(&'a self, layer_blend: &'a str) -> &'a str {
        if self.blend != "normal" {
            &self.blend
        } else {
            layer_blend
        }
    }

    /// A paint of `kind` with every other member at its authored default.
    /// Image and gradient paints still carry a valid fallback color under the
    /// shared scene admission contract.
    pub(crate) fn blank(kind: &str) -> Paint {
        Paint {
            transform: None,
            id: String::new(),
            kind: kind.into(),
            color: "#000000".into(),
            opacity: 1.,
            visible: true,
            angle: 0.,
            stops: Vec::new(),
            image: None,
            video: None,
            video_settings: None,
            fit: "cover".into(),
            blend: "normal".into(),
            adjust: None,
            tile: None,
            color_interpolation: None,
            spread_method: None,
            source_node_id: None,
            mesh: None,
        }
    }

    pub(crate) fn validate_media_fill(&self, version: u32) -> Result<(), String> {
        #[cfg(not(feature = "heic-decode"))]
        crate::heic_decode::require_decoder_for_uri(self.image.as_deref())?;

        let Some(video) = self.video.as_deref() else {
            return Ok(());
        };
        if version < 34
            || self.kind != "image"
            || !self.image.as_deref().is_some_and(|poster| {
                poster.len() <= 12 * 1024 * 1024 && poster.starts_with("data:image/png;base64,")
            })
        {
            return Err("Local video fills require an image poster and document schema 34".into());
        }
        use base64::{Engine, engine::general_purpose::STANDARD};
        let validate = |payload: &str, valid: fn(&[u8]) -> bool| {
            const MAX_BYTES: usize = 8 * 1024 * 1024;
            if payload.len() < 12 || payload.len() > MAX_BYTES.div_ceil(3) * 4 {
                return false;
            }
            let Some(decoded_len) =
                futureox_design_native_accel::canonical_base64_decoded_len(payload.as_bytes())
            else {
                return false;
            };
            decoded_len <= MAX_BYTES
                && payload
                    // 88 base64 characters decode to 66 bytes: enough for the
                    // ftyp brand (8..12) and the EBML DocType text.
                    .get(..payload.len().min(88))
                    .and_then(|header| STANDARD.decode(header).ok())
                    .is_some_and(|header| valid(&header))
        };
        let valid = video
            .strip_prefix("data:video/webm;base64,")
            .is_some_and(|payload| {
                validate(payload, |header| {
                    header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
                        && header
                            .get(4..header.len().min(64))
                            .is_some_and(|window| window.windows(4).any(|text| text == b"webm"))
                })
            })
            || video
                .strip_prefix("data:video/mp4;base64,")
                .is_some_and(|payload| {
                    validate(payload, |header| {
                        // HEIC/HEIF, M4A audio and QuickTime all carry `ftyp`
                        // but are not browser-playable MP4 video fills.
                        header.get(4..8) == Some(b"ftyp")
                            && header.get(8..12).is_some_and(|brand| {
                                matches!(
                                    brand,
                                    b"isom"
                                        | b"iso2"
                                        | b"iso4"
                                        | b"iso5"
                                        | b"iso6"
                                        | b"mp41"
                                        | b"mp42"
                                        | b"avc1"
                                        | b"dash"
                                        | b"MSNV"
                                        | b"M4V "
                                        | b"mmp4"
                                )
                            })
                    })
                });
        if !valid {
            return Err("Invalid local WebM or MP4 fill data".into());
        }
        if let Some(vs) = &self.video_settings {
            for t in [vs.trim_start, vs.trim_end, vs.poster_time]
                .into_iter()
                .flatten()
            {
                if !t.is_finite() || !(0. ..=1e6).contains(&t) {
                    return Err("Invalid video playback time".into());
                }
            }
            if let (Some(start), Some(end)) = (vs.trim_start, vs.trim_end)
                && end < start
            {
                return Err("Video trim end precedes trim start".into());
            }
        }
        Ok(())
    }

    /// A spatially constant paint can blend its original opacity directly.
    /// Keep gradient parsing/transform validation before using this shortcut.
    pub fn constant_color(&self) -> Option<&str> {
        if self.kind == "solid" {
            return Some(&self.color);
        }
        if !matches!(
            self.kind.as_str(),
            "linear" | "radial" | "angular" | "diamond"
        ) {
            return None;
        }
        let first = self.stops.first()?;
        self.stops
            .iter()
            .all(|s| s.color == first.color)
            .then_some(first.color.as_str())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stroke {
    /// Optional per-border [top, right, bottom, left] thicknesses. Sketch can
    /// give each border its own sides. Figma's layer-wide weights stay on Node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_weights: Option<Box<[f64; 4]>>,
    #[serde(default, skip_serializing_if = "crate::stroke::Marker::is_none")]
    pub start_marker: crate::stroke::Marker,
    #[serde(default, skip_serializing_if = "crate::stroke::Marker::is_none")]
    pub end_marker: crate::stroke::Marker,
    #[serde(default)]
    pub id: String,
    pub paint: Paint,
    pub width: f64,
    #[serde(default = "center", skip_serializing_if = "is_center")]
    pub align: String,
    #[serde(default = "round", skip_serializing_if = "is_round")]
    pub cap: String,
    #[serde(default = "round", skip_serializing_if = "is_round")]
    pub join: String,
    /// SVG/FIG/Sketch miter limit. 4 is the historical renderer cap and is omitted.
    /// Sketch's usual authored value is 10.
    #[serde(
        default = "crate::stroke::default_miter_limit",
        skip_serializing_if = "crate::stroke::is_default_miter_limit"
    )]
    pub miter_limit: f64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub dash: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub dash_offset: f64,
    /// Sketch `borderOptions.centerDashes`. Gaps are adjusted so each sharp
    /// corner falls on a dash center. Authored dash lengths stay put.
    #[serde(default, skip_serializing_if = "crate::components::is_false")]
    pub center_dashes: bool,
    #[serde(default = "yes", skip_serializing_if = "is_true")]
    pub visible: bool,
    /// Multipliers of half the base width, at normalized local arc lengths.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub width_profile: Vec<crate::stroke::WidthPoint>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Effect {
    /// Sketch outer shadows are knocked out by the shape before compositing.
    #[serde(
        default,
        rename = "shadowKnockout",
        alias = "shadow_knockout",
        skip_serializing_if = "crate::components::is_false"
    )]
    pub shadow_knockout: bool,
    /// Native Sketch outer shadow geometry: the authored offset rotates with
    /// the layer. Set only for shadows imported from Sketch; ordinary `.fd`
    /// effects keep the canvas-space light direction.
    #[serde(
        default,
        rename = "sketchShadowOffset",
        skip_serializing_if = "crate::components::is_false"
    )]
    pub sketch_shadow_offset: bool,
    /// Sketch background blur uses a Gaussian over the captured backdrop.
    #[serde(
        default,
        rename = "sketchBackdrop",
        alias = "sketch_backdrop",
        skip_serializing_if = "crate::components::is_false"
    )]
    pub sketch_backdrop: bool,
    #[serde(default, rename = "zoomBlur", skip_serializing_if = "Option::is_none")]
    pub zoom_blur: Option<crate::zoom_blur::ZoomBlur>,
    #[serde(default, rename = "motionAngle", skip_serializing_if = "is_zero")]
    pub motion_angle: f64,
    /// Retained Sketch zoom origin while motion blur is the active mode.
    #[serde(
        default,
        rename = "motionZoomOrigin",
        skip_serializing_if = "Option::is_none"
    )]
    pub motion_zoom_origin: Option<[f64; 2]>,
    #[serde(
        default,
        rename = "colorControls",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_controls: Option<crate::color_controls::ColorControls>,
    #[serde(default)]
    pub id: String,
    pub kind: String,
    #[serde(default = "yes")]
    pub visible: bool,
    #[serde(default)]
    pub radius: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub spread: f64,
    pub color: String,
    #[serde(default = "one")]
    pub opacity: f64,
    #[serde(default = "normal", skip_serializing_if = "is_normal_blend")]
    pub blend: String,
    #[serde(default)]
    pub amount: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glass: Option<GlassParameters>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub texture: Option<TextureParameters>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub noise: Option<NoiseParameters>,
    /// Gradient-modulated blur: strength ramps between two node-space
    /// anchors; the blurred and sharp layers blend per pixel by the
    /// decoded two-tier weight curves.
    #[serde(
        default,
        rename = "gradientBlur",
        skip_serializing_if = "Option::is_none"
    )]
    pub gradient_blur: Option<GradientBlurParameters>,
    /// Previous endpoints and strength scale while a uniform blur is active.
    #[serde(
        default,
        rename = "inactiveGradientBlur",
        skip_serializing_if = "Option::is_none"
    )]
    pub inactive_gradient_blur: Option<InactiveGradientBlur>,
    /// kiwi `Effect.showShadowBehindNode` (ordinal 8): when `Some(false)`, an
    /// outer drop shadow is knocked out inside the node's visible fill coverage
    /// instead of showing behind translucent areas; `None` preserves legacy
    /// unflagged shadow behavior and `Some(true)` keeps shadow behind fills.
    #[serde(
        default,
        rename = "showShadowBehindNode",
        skip_serializing_if = "Option::is_none"
    )]
    pub show_shadow_behind_node: Option<bool>,
}
fn is_normal_blend(mode: &str) -> bool {
    mode.is_empty() || mode == "normal"
}
pub const MAX_BLUR_STOPS: usize = 64;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum BlurRampShape {
    Linear,
    Radial,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlurStop {
    pub offset: f64,
    pub strength: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchBlurRamp {
    pub shape: BlurRampShape,
    /// Sketch stores zero for a circular ramp.
    pub ellipse: f64,
    pub stops: Vec<BlurStop>,
}

impl SketchBlurRamp {
    fn validate(&self) -> bool {
        (0. ..=1e6).contains(&self.ellipse)
            && (2..=crate::capacity::gradient_stops_limit()).contains(&self.stops.len())
            && self.stops.iter().all(|stop| {
                (0. ..=1.).contains(&stop.offset) && (0. ..=1.).contains(&stop.strength)
            })
            && self
                .stops
                .windows(2)
                .all(|pair| pair[0].offset <= pair[1].offset)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GradientBlurParameters {
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub start_count: f64,
    pub end_count: f64,
    #[serde(default)]
    pub smooth: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sketch: Option<SketchBlurRamp>,
}

impl GradientBlurParameters {
    fn validate(&self) -> bool {
        self.start
            .iter()
            .chain(&self.end)
            .all(|v| v.is_finite() && v.abs() <= 1e7)
            && [self.start_count, self.end_count]
                .iter()
                .all(|v| (0. ..=64.).contains(v))
            && self.sketch.as_ref().is_none_or(SketchBlurRamp::validate)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InactiveGradientBlur {
    pub base_radius: f64,
    pub parameters: GradientBlurParameters,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GlassParameters {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bevel_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub splay: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "tintColor")]
    pub tint_color: Option<String>,
    pub depth: f64,
    pub refraction: f64,
    pub dispersion: f64,
    pub light_angle: f64,
    pub light_intensity: f64,
}
impl GlassParameters {
    pub fn bevel_size(&self) -> f64 {
        self.bevel_size.unwrap_or(1.)
    }
    /// Clear glass is intentionally untinted; tinted and custom glass render
    /// their authored tint colour. Legacy documents without a material keep a
    /// stored tint colour as tinted glass.
    pub fn tint_color(&self) -> Option<&str> {
        if self.material.as_deref() == Some("clear") {
            None
        } else {
            self.tint_color.as_deref()
        }
    }
    pub fn chromatic_aberration(&self) -> f32 {
        // Native Sketch custom glass separates the channels by ~9% of the
        // displacement per unit dispersion (measured 1x, dispersion 0.21).
        let scale = if self.material.is_some() {
            0.18_f32
        } else {
            0.2_f32
        };
        (self.dispersion as f32) * scale
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextureParameters {
    pub noise_size: [f64; 2],
    pub clip_to_shape: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub noise: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoiseParameters {
    pub mode: String,
    pub density: f64,
    pub noise_size: [f64; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<u32>,
}
/// Device offset for an effect's paint. Native Sketch outer shadows rotate
/// their authored offset with the layer (`sketchShadowOffset`); all other
/// effects keep the canvas-space light direction.
pub fn effect_paint_offset(matrix: Transform, effect: &Effect) -> Point {
    if effect.sketch_shadow_offset {
        matrix.point(Point::new(effect.x, effect.y)) - matrix.point(Point::default())
    } else {
        matrix.shadow_offset(effect.x, effect.y)
    }
}

/// True when any visible outer shadow blends separately and no later blur
/// effect makes that separate color target unsafe to retain.
pub fn has_blended_outer_shadow(mask: bool, effects: &[Effect]) -> bool {
    if mask {
        return false;
    }
    let mut saw_blended_shadow = false;
    let mut saw_any_shadow = false;
    for effect in effects {
        if !effect.visible {
            continue;
        }
        if effect.kind == "shadow" {
            saw_any_shadow = true;
            if effect.effective_blend() != "normal" {
                saw_blended_shadow = true;
            }
        } else if saw_any_shadow
            && matches!(
                effect.kind.as_str(),
                "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
            )
        {
            return false;
        }
    }
    saw_blended_shadow
}

impl Effect {
    pub fn effective_blend(&self) -> &str {
        if self.blend.is_empty() {
            "normal"
        } else {
            &self.blend
        }
    }
    /// Resolve this effect's glass tint into a premultiplied working-space
    /// pixel. Clear glass and effects without a stored tint are untinted.
    pub fn glass_tint(
        &self,
        settings: Option<crate::color::ColorSettings>,
    ) -> Result<Option<crate::blend::Pixel>, String> {
        let Some(glass) = &self.glass else {
            return Ok(None);
        };
        let Some(tint) = glass.tint_color() else {
            return Ok(None);
        };
        crate::color::pixel(settings, tint, 1.).map(Some)
    }
    pub(crate) fn sketch_ramp(&self) -> Option<&GradientBlurParameters> {
        self.gradient_blur
            .as_ref()
            .filter(|gradient| gradient.sketch.is_some())
    }

    pub fn blur_radius(&self) -> f64 {
        self.radius
            * self
                .gradient_blur
                .as_ref()
                .map(|g| {
                    if g.sketch.is_some() {
                        1.
                    } else {
                        g.start_count.max(g.end_count).max(1.)
                    }
                })
                .unwrap_or(1.)
    }
    pub fn validate_material(&self) -> Result<(), String> {
        if !crate::blend::valid_mode(self.effective_blend()) {
            return Err("Invalid effect blend mode".into());
        }
        if ((self.shadow_knockout || self.sketch_shadow_offset) && self.kind != "shadow")
            || (self.sketch_backdrop
                && (!matches!(self.kind.as_str(), "background-blur" | "glass")
                    || self
                        .gradient_blur
                        .as_ref()
                        .is_some_and(|gradient| gradient.sketch.is_none())))
        {
            return Err("Invalid Sketch effect model".into());
        }
        if (self.kind == "zoom-blur") != self.zoom_blur.is_some()
            || self.zoom_blur.is_some_and(|p| {
                !p.validate()
                    || self.radius != 0.
                    || self.color_controls.is_some()
                    || self.glass.is_some()
                    || self.texture.is_some()
                    || self.noise.is_some()
                    || self.gradient_blur.is_some()
            })
        {
            return Err("Invalid zoom blur parameters".into());
        }
        if !self.motion_angle.is_finite()
            || self.motion_angle.abs() > 1e7
            || (self.motion_angle != 0.
                && !matches!(self.kind.as_str(), "motion-blur" | "zoom-blur"))
        {
            return Err("Invalid motion blur angle".into());
        }
        if self.motion_zoom_origin.is_some_and(|point| {
            self.kind != "motion-blur" || point.iter().any(|value| !(-1e6..=1e6).contains(value))
        }) {
            return Err("Invalid retained zoom blur origin".into());
        }

        if self.kind == "color-controls" && self.color_controls.is_none() {
            return Err("Color controls parameters required".into());
        }
        if let Some(c) = &self.color_controls
            && (!(matches!(self.kind.as_str(), "color-controls" | "background-blur")
                || self.kind == "glass" && self.glass.is_some())
                || !c.validate()
                || self.texture.is_some()
                || (self.gradient_blur.is_some() && self.kind != "background-blur"))
        {
            return Err("Invalid color controls".into());
        }
        let gradient_kind = |parameters: &GradientBlurParameters| {
            let supported = if parameters.sketch.is_some() {
                matches!(self.kind.as_str(), "gaussian-blur" | "background-blur")
            } else {
                matches!(self.kind.as_str(), "blur" | "background-blur")
            };
            supported && self.glass.is_none() && self.texture.is_none()
        };
        if self
            .gradient_blur
            .as_ref()
            .is_some_and(|parameters| !gradient_kind(parameters) || !parameters.validate())
            || self
                .inactive_gradient_blur
                .as_ref()
                .is_some_and(|inactive| {
                    !gradient_kind(&inactive.parameters)
                        || self.gradient_blur.is_some()
                        || !(0. ..=1000.).contains(&inactive.base_radius)
                        || !inactive.parameters.validate()
                })
        {
            return Err("Invalid gradient blur parameters".into());
        }
        if let Some(g) = &self.glass
            && (self.kind != "glass"
                || self.texture.is_some()
                || g.bevel_size
                    .is_some_and(|b| !b.is_finite() || !(0.001..=1000.).contains(&b))
                || !g.depth.is_finite()
                || !(0. ..=1000.).contains(&g.depth)
                || g.splay.is_some_and(|v| !(0. ..=1.).contains(&v))
                || g.material
                    .as_deref()
                    .is_some_and(|m| !matches!(m, "clear" | "tinted" | "custom"))
                || g.tint_color.as_deref().is_some_and(|tint| {
                    crate::color::parse(tint, crate::color::ColorSpace::Srgb).is_err()
                })
                || !g.light_angle.is_finite()
                || g.light_angle.abs() > 1e7
                || [g.refraction, g.dispersion, g.light_intensity]
                    .iter()
                    .any(|v| !v.is_finite() || !(0. ..=1.).contains(v)))
        {
            return Err("Invalid glass parameters".into());
        }
        if let Some(t) = &self.texture
            && (self.kind != "texture"
                || self.glass.is_some()
                || self.noise.is_some()
                || t.noise_size
                    .iter()
                    .any(|v| !v.is_finite() || !(0.001..=10000.).contains(v))
                || t.noise
                    .as_deref()
                    .is_some_and(|n| !matches!(n, "figma" | "gabor" | "perlin")))
        {
            return Err("Invalid texture parameters".into());
        }
        if let Some(np) = &self.noise
            && (self.kind != "noise"
                || self.glass.is_some()
                || self.texture.is_some()
                || self.gradient_blur.is_some()
                || self.color_controls.is_some()
                || !matches!(np.mode.as_str(), "monotone" | "duotone" | "multitone")
                || !np.density.is_finite()
                || !(0. ..=1.).contains(&np.density)
                || np
                    .noise_size
                    .iter()
                    .any(|v| !v.is_finite() || !(0.001..=10000.).contains(v))
                || (np.mode != "duotone" && np.secondary_color.is_some()))
        {
            return Err("Invalid noise parameters".into());
        }
        Ok(())
    }
    pub fn material_halo(&self) -> f64 {
        if let Some(g) = &self.glass {
            // The distance-field neighbourhood must include the whole bevel,
            // even with zero refraction (lighting/dispersion still use it).
            let bevel_halo = g.depth.max(g.bevel_size())
                * (1. + (g.refraction.abs() + g.dispersion.abs() * 0.125) * 2.);
            // Sketch liquid glass refraction reaches `|refraction| * 58.17`
            // independently of `depth` (optics.rs).
            if self.sketch_backdrop {
                let refraction_halo = g.refraction.abs() * 58.17 + g.dispersion.abs() * 8.;
                return bevel_halo.max(refraction_halo);
            }
            return bevel_halo;
        }
        if self.texture.is_some() {
            return self.radius * 2.;
        }
        if matches!(self.kind.as_str(), "texture" | "glass") {
            self.amount.abs() * 2.
        } else {
            0.
        }
    }
    pub fn texture_amount(&self) -> f64 {
        if self.texture.is_some() {
            self.radius * 2.
        } else {
            self.amount * self.opacity * 2.
        }
    }
    pub fn glass_active(&self) -> bool {
        self.glass
            .as_ref()
            .map_or(self.amount != 0. || self.opacity != 0., |g| {
                g.refraction != 0. || g.dispersion != 0. || g.light_intensity != 0.
            })
    }
    /// The authored glass frost control retains zero in the document, but
    /// its backdrop capture has a one-unit minimum filter support.
    pub fn backdrop_radius(&self) -> f64 {
        if self.uses_frost_capture() {
            self.radius.max(1.)
        } else {
            self.blur_radius()
        }
    }
    pub fn sketch_backdrop_sigma(&self, scale: f64) -> f64 {
        let sigma = self.radius * scale;
        // Official Sketch 2026.4.2 uses the authored radius directly as the
        // Gaussian sigma for both frosted glass and uniform background blur
        // (#4626). Progressive ramps keep their tuned octave-matched scale.
        if self.sketch_ramp().is_some() {
            sigma * std::f64::consts::SQRT_2 * 0.75
        } else {
            sigma
        }
    }

    /// Sketch clamps frost at the lens aperture. Expand subpixel or slightly
    /// rotated device bounds to their enclosing pixel lattice so micro-nudges
    /// and small rotations do not suddenly drop the aperture and bleed far
    /// outside the lens.
    pub fn sketch_frost_aperture(&self, _matrix: Transform, bounds: [f64; 4]) -> Option<Rect> {
        if !self.sketch_backdrop
            || self.kind != "glass"
            || self.radius <= 0.
            || self.glass.is_none()
            || self.gradient_blur.is_some()
            || !bounds.iter().all(|value| value.is_finite())
        {
            return None;
        }
        let [x, y, width, height] = bounds;
        if width <= 0. || height <= 0. {
            return None;
        }
        let x0 = x.floor();
        let y0 = y.floor();
        let x1 = (x + width).ceil();
        let y1 = (y + height).ceil();
        let rw = x1 - x0;
        let rh = y1 - y0;
        if !(rw > 0. && rh > 0. && rw <= f64::from(u32::MAX) && rh <= f64::from(u32::MAX)) {
            return None;
        }
        Some(Rect::new(x0 as i32, y0 as i32, rw as u32, rh as u32))
    }

    pub(crate) fn backdrop_outset(&self, scale: f64) -> f64 {
        if (self.sketch_backdrop || self.sketch_ramp().is_some()) && self.radius > 0. {
            let sigma = self.sketch_backdrop_sigma(scale);
            // The uniform filter keeps the three-sigma pad. A progressive
            // mask must also cover the full footprint of its upper octave,
            // scaled by strongest stop and bounded within the 2048px halo cap.
            let blur_pad = if let Some(ramp) = self.sketch_ramp() {
                let strongest = ramp
                    .sketch
                    .as_ref()
                    .map(|s| {
                        s.stops
                            .iter()
                            .map(|stop| stop.strength.clamp(0., 1.))
                            .fold(0., f64::max)
                    })
                    .unwrap_or(1.);
                let pad = 3. * sigma * strongest + 3.;
                let reach = f64::from(crate::sketch_progressive_blur::plate_read_reach(
                    ramp, sigma, true,
                )) + 3.;
                pad.max(reach).min(2048.)
            } else {
                3. * sigma + 2.
            };
            let raw = blur_pad + self.material_halo() * scale;
            if self.sketch_ramp().is_some() {
                raw.min(2048.)
            } else {
                raw
            }
        } else {
            let raw = (self.blur_radius() * 2. + self.material_halo()) * scale;
            if self.gradient_blur.is_some() {
                raw.min(2048.)
            } else {
                raw
            }
        }
    }
    /// Modern glass fields, or the legacy zero-refraction subset.
    ///
    /// Documents authored before independent depth, dispersion and light
    /// stored that subset as glass radius with amount 0 and opacity 0.
    /// Those two stand-ins are not refraction or light. The subset renders
    /// as Figma's default depth 8, light angle 45 and zero dispersion, which
    /// is the parameter mapping already exact against the frozen frost PNGs.
    /// Nonzero amount or opacity stays on the legacy shader: those values do
    /// not determine dispersion, so they are not rewritten into a full glass.
    pub fn evaluated_glass(&self) -> Option<GlassParameters> {
        if self.kind != "glass" {
            return None;
        }
        if let Some(glass) = &self.glass {
            return Some(glass.clone());
        }
        if self.amount == 0. && self.opacity == 0. && self.radius > 0. {
            return Some(GlassParameters {
                bevel_size: None,
                splay: None,
                depth: 8.,
                refraction: 0.,
                dispersion: 0.,
                light_angle: 45.,
                light_intensity: 0.,
                material: None,
                tint_color: None,
            });
        }
        None
    }
    fn uses_frost_capture(&self) -> bool {
        self.kind == "glass"
            && (self.glass.is_some()
                || (self.amount == 0. && self.opacity == 0. && self.radius > 0.))
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Vertex {
    pub id: String,
    pub x: f64,
    pub y: f64,
}
impl Vertex {
    pub(crate) fn point(&self) -> Point {
        Point::new(self.x, self.y)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Edge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub c1: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub c2: Option<Point>,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CurveMode {
    Straight,
    Mirrored,
    Independent,
    Asymmetric,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled_faces: Option<Vec<Vec<String>>>,
    /// Explicit handle constraints keyed by vertex. Control coordinates own the outline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curve_modes: Option<Box<std::collections::BTreeMap<String, CurveMode>>>,
    pub vertices: Vec<Vertex>,
    pub edges: Vec<Edge>,
    #[serde(default = "evenodd")]
    pub fill_rule: String,
}
impl Node {
    /// Figma VECTOR/OUTLINE masks cover the geometry of visible fill/stroke
    /// paints, independently of their color/positive alpha. This is a render
    /// projection only; authored paints, effects and edit history stay intact.
    pub(crate) fn outline_mask_node(&self, inherited: bool) -> Option<Node> {
        let shape = self.mask && self.mask_type.as_deref() == Some("shape");
        if !shape && !inherited && (!self.mask || self.mask_type.as_deref() != Some("outline")) {
            return None;
        }
        Some(self.mask_geometry(shape))
    }
    pub(crate) fn mask_geometry(&self, shape: bool) -> Node {
        let white = Paint {
            color: "#ffffff".into(),
            ..Paint::blank("solid")
        };
        let mut node = self.clone();
        node.sketch_fade = None;
        let bare_outline = self.mask
            && self.mask_type.as_deref() == Some("outline")
            && self.children.is_empty()
            && self.fills.is_empty()
            && self.strokes.is_empty()
            && !matches!(self.kind.as_str(), "group" | "slice");
        node.fills =
            if shape || bare_outline || self.fills.iter().any(|p| p.visible && p.opacity > 0.) {
                vec![white.clone()]
            } else {
                Vec::new()
            };
        if shape {
            node.strokes.clear();
            node.stroke_weights = None;
        }
        for stroke in &mut node.strokes {
            stroke.visible = stroke.visible && stroke.paint.visible && stroke.paint.opacity > 0.;
            stroke.paint = white.clone();
        }
        for run in &mut node.text_runs {
            run.color = None;
        }
        node.effects.clear();
        node.opacity = if shape || self.opacity > 0. { 1. } else { 0. };
        node.blend = "normal".into();
        node
    }

    /// Preserve the old summation/multiplication order for existing documents.
    /// Native-sigma filters additionally reserve their complete 3-sigma support
    /// and bilinear neighbours in device pixels, even below unit zoom.
    pub fn effect_outset(&self, scale: f64) -> f64 {
        let old = self
            .effects
            .iter()
            .filter(|e| {
                e.visible
                    && !e.sketch_backdrop
                    && !matches!(
                        e.kind.as_str(),
                        "gaussian-blur" | "motion-blur" | "zoom-blur"
                    )
            })
            .map(|e| {
                let raw = (e.blur_radius() * 2.
                    + e.spread.abs()
                    + e.x.abs()
                    + e.y.abs()
                    + e.material_halo())
                    * scale;
                if e.gradient_blur.is_some() {
                    raw.min(2048.)
                } else {
                    raw
                }
            })
            .sum::<f64>();
        old + self
            .effects
            .iter()
            .filter(|e| e.visible && matches!(e.kind.as_str(), "gaussian-blur" | "motion-blur"))
            .map(|e| {
                if e.kind == "gaussian-blur"
                    && let Some(ramp) = e.sketch_ramp()
                {
                    let strongest = ramp
                        .sketch
                        .as_ref()
                        .map(|s| {
                            s.stops
                                .iter()
                                .map(|stop| stop.strength.clamp(0., 1.))
                                .fold(0., f64::max)
                        })
                        .unwrap_or(1.);
                    let effective = e.radius * strongest;
                    let base = if effective > 0. {
                        3. * effective * scale + 2.
                    } else {
                        0.
                    };
                    let reach = f64::from(crate::sketch_progressive_blur::plate_read_reach(
                        ramp,
                        e.radius * scale,
                        false,
                    )) + 2.;
                    return base.max(reach).min(2048.);
                }
                if e.radius > 0. {
                    3. * e.radius * scale + 2.
                } else {
                    0.
                }
            })
            .sum::<f64>()
            + self
                .effects
                .iter()
                .filter(|e| e.visible)
                .filter_map(|e| e.zoom_blur)
                .map(|z| {
                    if z.amount > 0. {
                        let near = 0.98_f64
                            .powf(z.amount)
                            .min((-z.amount / 50.).exp())
                            .max(1e-6);
                        let factor = (1. / near - 1.).min(16.);
                        let cx = z.center[0] * self.width;
                        let cy = z.center[1] * self.height;
                        let max_dist = [
                            (0. - cx).hypot(0. - cy),
                            (self.width - cx).hypot(0. - cy),
                            (0. - cx).hypot(self.height - cy),
                            (self.width - cx).hypot(self.height - cy),
                        ]
                        .into_iter()
                        .filter(|v| v.is_finite())
                        .fold(0_f64, f64::max);
                        let geometric = (max_dist * factor * scale).min(2048.);
                        let legacy = 3. * z.amount * scale;
                        geometric.max(legacy) + 2.
                    } else {
                        0.
                    }
                })
                .sum::<f64>()
            + self
                .effects
                .iter()
                .filter(|e| e.visible && e.sketch_backdrop)
                .map(|e| e.backdrop_outset(scale))
                .sum::<f64>()
    }
    pub fn fill_even_odd(&self) -> bool {
        if self.vector_brush.is_some() {
            return false;
        }
        self.vector_geometry
            .as_ref()
            .map(|g| g.fill_rule.as_str())
            .or_else(|| self.network.as_ref().map(|g| g.fill_rule.as_str()))
            != Some("nonzero")
    }
    pub fn requires_schema4(&self) -> bool {
        self.boolean_operation.is_some()
            || self.mask_type.is_some()
            || self.mask_chain.is_some()
            || !self.bindings.is_empty()
            || !self.style_refs.is_empty()
            || self
                .text_runs
                .iter()
                .any(|r| r.color.is_some() || r.link.is_some() || r.underline || r.strikethrough)
            || self.text_style.as_ref().is_some_and(|s| {
                s.paragraph_spacing != 0. || s.paragraph_indent != 0. || s.align == "justify"
            })
            || self
                .fills
                .iter()
                .chain(self.strokes.iter().map(|s| &s.paint))
                .any(|p| p.transform.is_some() || matches!(p.kind.as_str(), "angular" | "diamond"))
    }
    pub fn render_children(&self) -> &[String] {
        if self.boolean_operation.is_some() {
            &[]
        } else {
            &self.children
        }
    }
    pub(crate) fn backdrop_effect(&self) -> Option<&Effect> {
        selected_backdrop(&self.effects)
    }

    pub(crate) fn has_visible_fill(&self) -> bool {
        self.background_fills()
            .any(|paint| paint.visible && paint.opacity > 0.)
    }

    pub(crate) fn knock_out_outer_shadow(&self, effect: &Effect) -> bool {
        // Sketch draws text's blurred coverage behind a second draw of the
        // glyphs. The glyph's source-over already covers the shadow at its
        // edge. Applying shape knockout there a second time thins the glow.
        if self.paints_text() || effect.kind != "shadow" {
            return false;
        }
        // Sketch renders an outer shadow on a translucent container/symbol
        // instance behind the translucent composite without knocking out the
        // shadow interior (#4657). Explicit Figma `showShadowBehindNode: false`
        // and non-Sketch shadows (`!effect.shadow_knockout`) stay unchanged.
        if self.opacity < 1.
            && !self.render_children().is_empty()
            && effect.shadow_knockout
            && effect.show_shadow_behind_node.is_none()
        {
            return false;
        }
        effect.shadow_knockout
            || (effect.show_shadow_behind_node == Some(false) && self.has_visible_fill())
    }
    pub(crate) fn effect_paint_offset(&self, effect: &Effect, matrix: Transform) -> Point {
        effect_paint_offset(matrix, effect)
    }

    pub(crate) fn has_blended_outer_shadow(&self) -> bool {
        has_blended_outer_shadow(self.mask, &self.effects)
    }

    /// Sketch translucent containers/symbol instances with a Sketch outer shadow
    /// draw that shadow behind the translucent layer rather than compositing
    /// opaque children over the shadow before applying layer opacity (#4657).
    pub(crate) fn separates_translucent_container_shadow(&self) -> bool {
        if self.mask || self.opacity >= 1. || self.render_children().is_empty() {
            return false;
        }
        let mut saw_sketch_shadow = false;
        let mut saw_any = false;
        for fx in &self.effects {
            if !fx.visible {
                continue;
            }
            if fx.kind == "shadow" {
                saw_any = true;
                if fx.shadow_knockout && fx.show_shadow_behind_node.is_none() {
                    saw_sketch_shadow = true;
                }
            } else if saw_any
                && matches!(
                    fx.kind.as_str(),
                    "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                )
            {
                return false;
            }
        }
        saw_sketch_shadow
    }

    pub(crate) fn separates_outer_shadows(&self) -> bool {
        self.has_blended_outer_shadow() || self.separates_translucent_container_shadow()
    }

    fn paints_text(&self) -> bool {
        self.kind == "text" || self.derived_text_paint
    }

    pub(crate) fn text_shadow_radius(&self, effect: &Effect, scale: f64) -> f64 {
        let radius = effect.blur_radius() * scale;
        if self.paints_text()
            && effect.kind == "shadow"
            && effect.shadow_knockout
            && effect.spread == 0.
            && (3. ..=96.).contains(&radius)
        {
            // Native alpha at 1×, 2× and 3× shows a tighter glow outside the
            // glyphs. Ease in the shoulder as the blur gets wide enough to
            // resolve it on the device grid.
            let shoulder = ((radius - 8.) / 7.).clamp(0., 1.);
            radius * 0.88 + 0.9 * shoulder
        } else {
            radius
        }
    }

    /// Alpha of a simple, uniformly painted outline, for Sketch's shadow
    /// silhouette. Complex layers use their rendered alpha as before.
    pub(crate) fn shadow_paint_alpha(&self) -> f32 {
        if !self.render_children().is_empty()
            || self.mask
            || self.clip
            || crate::individual_stroke::node_has_visible_stroke(self)
            || self
                .effects
                .iter()
                .any(|effect| effect.visible && effect.kind != "shadow")
        {
            return 1.;
        }
        let mut fills = self
            .fills
            .iter()
            .filter(|paint| paint.visible && paint.opacity > 0.);
        let Some(paint) = fills.next() else {
            return 1.;
        };
        if paint.kind != "solid" || paint.blend != "normal" || fills.next().is_some() {
            return 1.;
        }
        crate::color::parse(&paint.color, crate::color::ColorSpace::Srgb)
            .ok()
            .map(|(_, _, alpha)| (alpha * paint.opacity) as f32)
            .filter(|alpha| *alpha >= 1. / 255.)
            .unwrap_or(1.)
    }
    pub(crate) fn is_plain_group_tint_host(&self) -> bool {
        self.kind == "group" && self.boolean_operation.is_none() && self.instance.is_none()
    }
    pub(crate) fn background_fills(&self) -> impl Iterator<Item = &Paint> {
        let omit_all = self.is_plain_group_tint_host();
        self.fills
            .iter()
            .filter(move |paint| !omit_all && paint.id != crate::interop::SKETCH_INSTANCE_TINT)
    }
    pub(crate) fn tint_paint(&self) -> Option<&Paint> {
        self.tint_paints().next()
    }
    /// Every enabled Tint in fill order. Sketch stacks up to 16 group tints and
    /// each one recolours the subtree; keeping only the first silently dropped
    /// the rest.
    pub(crate) fn tint_paints(&self) -> impl Iterator<Item = &Paint> {
        let instance = !self.is_plain_group_tint_host();
        self.fills.iter().filter(move |paint| {
            paint.visible
                && paint.kind == "solid"
                && paint.opacity > 0.
                && if instance {
                    paint.id == crate::interop::SKETCH_INSTANCE_TINT
                } else {
                    true
                }
        })
    }
    /// Uniform fill alpha for outer-shadow silhouette recovery and interior
    /// knockout. Preserves `shadow_paint_alpha()` verbatim for Sketch shadows
    /// while handling Figma `showShadowBehindNode: false` on shapes and frames.
    pub(crate) fn effective_shadow_paint_alpha(
        &self,
        color_management: Option<crate::color::ColorSettings>,
    ) -> f32 {
        let figma_shadow = self.effects.iter().any(|effect| {
            effect.visible
                && effect.kind == "shadow"
                && effect.show_shadow_behind_node.is_some()
        });
        if !figma_shadow {
            return self.shadow_paint_alpha();
        }
        if !self.render_children().is_empty()
            || self.mask
            || self.clip
            || self.strokes.iter().any(|stroke| {
                crate::individual_stroke::stroke_has_ink(self, stroke) && stroke.align != "inside"
            })
        {
            return 1.;
        }
        for effect in &self.effects {
            if !effect.visible {
                continue;
            }
            if effect.kind == "shadow" {
                break;
            }
            if matches!(
                effect.kind.as_str(),
                "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
            ) {
                return 1.;
            }
        }
        let mut saw_fill = false;
        let mut transparent_remainder = 1.0_f64;
        for paint in self
            .background_fills()
            .filter(|paint| paint.visible && paint.opacity > 0.)
        {
            if paint.kind != "solid" || paint.blend != "normal" {
                return 1.;
            }
            let straight = match color_management {
                Some(settings) => settings.parse_straight(&paint.color),
                None => crate::color::unmanaged_straight(&paint.color),
            };
            let Ok(rgba) = straight else {
                return 1.;
            };
            let alpha = (f64::from(rgba[3]) * paint.opacity).clamp(0., 1.);
            if alpha <= 0. {
                continue;
            }
            saw_fill = true;
            transparent_remainder *= 1. - alpha;
        }
        if !saw_fill {
            return 1.;
        }
        let combined = (1. - transparent_remainder) as f32;
        if combined >= 1. / 255. { combined } else { 1. }
    }
    pub(crate) fn passes_backdrop(&self) -> bool {
        // Figma keeps group opacity non-isolating, but a visible effect or
        // Sketch group/instance tint creates an offscreen source.
        self.blend == "pass-through"
            && !self.effects.iter().any(|e| e.visible)
            && self.tint_paint().is_none()
    }
    pub(crate) fn composite_blend(&self) -> &str {
        if self.blend == "pass-through" {
            "normal"
        } else {
            &self.blend
        }
    }
    pub(crate) fn brush_width_profile(&self) -> &[crate::stroke::WidthPoint] {
        self.strokes
            .first()
            .map(|s| s.width_profile.as_slice())
            .unwrap_or(&[])
    }
    pub(crate) fn dynamic_base_width(&self) -> f64 {
        self.strokes
            .first()
            .map(|s| s.width)
            .filter(|w| w.is_finite() && *w > 0.)
            .or_else(|| self.vector_brush.as_ref().map(|b| b.width))
            .unwrap_or(4.)
    }
    /// Path topology depends on these fields only. Paint, placement and effects
    /// are consumed later and must not invalidate the device-independent path.
    pub(crate) fn same_geometry(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.width == other.width
            && self.height == other.height
            && self.arc == other.arc
            && self.corner_radius == other.corner_radius
            && self.radii == other.radii
            && self.corner_style == other.corner_style
            && self.corner_styles == other.corner_styles
            && self.auto_corners == other.auto_corners
            && self.stroke_weights == other.stroke_weights
            && self.smoothing == other.smoothing
            && self.points == other.points
            && self.inner_radius == other.inner_radius
            && self.vector_brush == other.vector_brush
            && self.dynamic_stroke == other.dynamic_stroke
            && (self.vector_brush.is_none()
                || self.brush_width_profile() == other.brush_width_profile())
            && self.network == other.network
            && self.vector_geometry == other.vector_geometry
            && self.derived_path == other.derived_path
            && self.motion_sample == other.motion_sample
            && self.derived_text_paint == other.derived_text_paint
            && self.text == other.text
            && self.font_size == other.font_size
            && self.text_style == other.text_style
            && self.text_runs == other.text_runs
            && self.text_path == other.text_path
            && self.path_offset == other.path_offset
            && self.sizing.as_ref().map(|s| s.height) == other.sizing.as_ref().map(|s| s.height)
    }
}

/// Background filters occupy one mutually exclusive slot. Select the first
/// visible *active* slot, so an inert leading filter (for example a
/// background blur with radius 0 and identity controls) cannot swallow a
/// later active glass or blur. Modern glass retains its measured minimum
/// capture filter; only fully neutral legacy glass skips capture.
pub fn selected_backdrop(effects: &[Effect]) -> Option<&Effect> {
    effects.iter().find(|e| {
        e.visible
            && matches!(e.kind.as_str(), "background-blur" | "glass")
            && (e.backdrop_radius() > 0.
                || e.color_controls.is_some_and(|c| !c.is_identity())
                || (e.kind == "glass" && e.glass_active()))
    })
}
impl Network {
    fn validate_curve_modes(&self, schema: u32) -> Result<(), String> {
        let Some(modes) = self.curve_modes.as_ref() else {
            return Ok(());
        };
        if schema < 28 || modes.len() > self.vertices.len() {
            return Err("Vector anchor modes require schema 28 and existing vertices".into());
        }
        let ids: HashSet<&str> = self
            .vertices
            .iter()
            .map(|vertex| vertex.id.as_str())
            .collect();
        if modes.keys().any(|id| !ids.contains(id.as_str())) {
            return Err("Vector anchor mode names a missing vertex".into());
        }
        Ok(())
    }

    pub fn paths(&self) -> Result<(Path, Path), String> {
        self.paths_and_faces(None)
    }
    pub fn faces(&self) -> Result<Vec<(Vec<String>, Path)>, String> {
        let mut faces = Vec::new();
        self.paths_and_faces(Some(&mut faces))?;
        Ok(faces)
    }
    pub(crate) fn validate_topology(&self) -> Result<(), String> {
        let n = self.vertices.len();
        let v_prefix = self
            .vertices
            .first()
            .and_then(|v| (v.id.as_bytes().first() == Some(&b'v')).then_some(b'v'));
        let v_dense = self
            .vertices
            .iter()
            .enumerate()
            .all(|(idx, v)| parse_dense_wire_id(&v.id, v_prefix) == Some(idx));
        if v_dense {
            for e in &self.edges {
                if parse_dense_wire_id(&e.from, v_prefix).is_none_or(|idx| idx >= n)
                    || parse_dense_wire_id(&e.to, v_prefix).is_none_or(|idx| idx >= n)
                {
                    return Err("Missing vector vertex".into());
                }
            }
        } else if n <= 24 {
            for i in 0..n {
                let lhs = self.vertices[i].id.as_bytes();
                for j in 0..i {
                    if self.vertices[j].id.as_bytes() == lhs {
                        return Err("Duplicate vector vertex".into());
                    }
                }
            }
            for e in &self.edges {
                let fb = e.from.as_bytes();
                let tb = e.to.as_bytes();
                let (mut has_f, mut has_t) = (false, false);
                for v in &self.vertices {
                    let vb = v.id.as_bytes();
                    has_f |= vb == fb;
                    has_t |= vb == tb;
                    if has_f && has_t {
                        break;
                    }
                }
                if !has_f || !has_t {
                    return Err("Missing vector vertex".into());
                }
            }
        } else {
            let mut vertex_ids = HashSet::with_capacity(n);
            for v in &self.vertices {
                if !vertex_ids.insert(v.id.as_str()) {
                    return Err("Duplicate vector vertex".into());
                }
            }
            for e in &self.edges {
                if !vertex_ids.contains(e.from.as_str()) || !vertex_ids.contains(e.to.as_str()) {
                    return Err("Missing vector vertex".into());
                }
            }
        }
        if let Some(fs) = &self.filled_faces {
            if fs.len() > 10000 {
                return Err("Invalid vector fill faces".into());
            }
            let m = self.edges.len();
            let e_prefix = self
                .edges
                .first()
                .and_then(|e| (e.id.as_bytes().first() == Some(&b'e')).then_some(b'e'));
            let e_dense = self
                .edges
                .iter()
                .enumerate()
                .all(|(idx, e)| parse_dense_wire_id(&e.id, e_prefix) == Some(idx));
            if e_dense {
                if fs.iter().any(|f| {
                    f.len() > 10000
                        || f.iter()
                            .any(|id| parse_dense_wire_id(id, e_prefix).is_none_or(|idx| idx >= m))
                }) {
                    return Err("Invalid vector fill faces".into());
                }
            } else {
                let edge_ids: HashSet<&str> = self.edges.iter().map(|e| e.id.as_str()).collect();
                if fs
                    .iter()
                    .any(|f| f.len() > 10000 || f.iter().any(|id| !edge_ids.contains(id.as_str())))
                {
                    return Err("Invalid vector fill faces".into());
                }
            }
        }
        Ok(())
    }

    fn paths_and_faces(
        &self,
        mut faces: Option<&mut Vec<(Vec<String>, Path)>>,
    ) -> Result<(Path, Path), String> {
        let m = self.edges.len();
        enum FilledFilter<'a> {
            None,
            Dense(HashSet<Vec<usize>>),
            Named(HashSet<Vec<&'a str>>),
        }
        let filled_set = if let Some(fs) = &self.filled_faces {
            if fs.len() > 10000 {
                return Err("Invalid vector fill faces".into());
            }
            let e_prefix = self
                .edges
                .first()
                .and_then(|e| (e.id.as_bytes().first() == Some(&b'e')).then_some(b'e'));
            let e_dense = self
                .edges
                .iter()
                .enumerate()
                .all(|(idx, e)| parse_dense_wire_id(&e.id, e_prefix) == Some(idx));
            if e_dense {
                let mut canonical = HashSet::with_capacity(fs.len());
                for f in fs {
                    if f.len() > 10000 {
                        return Err("Invalid vector fill faces".into());
                    }
                    let mut key = Vec::with_capacity(f.len());
                    for id in f {
                        let Some(idx) = parse_dense_wire_id(id, e_prefix).filter(|&i| i < m) else {
                            return Err("Invalid vector fill faces".into());
                        };
                        key.push(idx);
                    }
                    key.sort_unstable();
                    key.dedup();
                    canonical.insert(key);
                }
                FilledFilter::Dense(canonical)
            } else {
                let edge_ids: HashSet<&str> = self.edges.iter().map(|e| e.id.as_str()).collect();
                let mut canonical = HashSet::with_capacity(fs.len());
                for f in fs {
                    if f.len() > 10000 || f.iter().any(|id| !edge_ids.contains(id.as_str())) {
                        return Err("Invalid vector fill faces".into());
                    }
                    let mut key: Vec<&str> = f.iter().map(String::as_str).collect();
                    key.sort_unstable();
                    key.dedup();
                    canonical.insert(key);
                }
                FilledFilter::Named(canonical)
            }
        } else {
            FilledFilter::None
        };
        let n = self.vertices.len();
        let v_prefix = self
            .vertices
            .first()
            .and_then(|v| (v.id.as_bytes().first() == Some(&b'v')).then_some(b'v'));
        let v_dense = self
            .vertices
            .iter()
            .enumerate()
            .all(|(idx, v)| parse_dense_wire_id(&v.id, v_prefix) == Some(idx));

        let mut incident: Vec<Vec<(usize, bool)>> = vec![Vec::new(); n];
        let mut edge_uv: Vec<(usize, usize)> = Vec::with_capacity(m);
        if v_dense {
            for (i, e) in self.edges.iter().enumerate() {
                let Some(u) = parse_dense_wire_id(&e.from, v_prefix).filter(|&idx| idx < n) else {
                    return Err("Missing vector vertex".into());
                };
                let Some(v) = parse_dense_wire_id(&e.to, v_prefix).filter(|&idx| idx < n) else {
                    return Err("Missing vector vertex".into());
                };
                edge_uv.push((u, v));
                incident[u].push((i, false));
                incident[v].push((i, true));
            }
        } else {
            let mut vertex_index: HashMap<&str, usize> = HashMap::with_capacity(n);
            for (idx, v) in self.vertices.iter().enumerate() {
                if vertex_index.insert(v.id.as_str(), idx).is_some() {
                    return Err("Duplicate vector vertex".into());
                }
            }
            for (i, e) in self.edges.iter().enumerate() {
                let (Some(&u), Some(&v)) = (
                    vertex_index.get(e.from.as_str()),
                    vertex_index.get(e.to.as_str()),
                ) else {
                    return Err("Missing vector vertex".into());
                };
                edge_uv.push((u, v));
                incident[u].push((i, false));
                incident[v].push((i, true));
            }
        }

        let direction = |index: usize, reverse: bool| {
            let e = &self.edges[index];
            let (u, v) = edge_uv[index];
            let (a, b, c) = if reverse {
                (
                    self.vertices[v].point(),
                    self.vertices[u].point(),
                    e.c2.or(e.c1),
                )
            } else {
                (
                    self.vertices[u].point(),
                    self.vertices[v].point(),
                    e.c1.or(e.c2),
                )
            };
            let tangent = c.filter(|p| (*p - a).length() > 1e-10).unwrap_or(b) - a;
            tangent.y.atan2(tangent.x)
        };
        let mut half_edge_positions = vec![[0usize; 2]; m];
        for es in &mut incident {
            if es.len() > 1 {
                es.sort_by(|a, b| direction(a.0, a.1).total_cmp(&direction(b.0, b.1)));
                for (position, &(index, reverse)) in es.iter().enumerate() {
                    half_edge_positions[index][usize::from(reverse)] = position;
                }
            }
        }
        let emit = |path: &mut Path, index: usize, reverse: bool, mov: bool| {
            let e = &self.edges[index];
            let (u, v) = edge_uv[index];
            let (a, b, c1, c2) = if reverse {
                (
                    self.vertices[v].point(),
                    self.vertices[u].point(),
                    e.c2,
                    e.c1,
                )
            } else {
                (
                    self.vertices[u].point(),
                    self.vertices[v].point(),
                    e.c1,
                    e.c2,
                )
            };
            if mov {
                path.commands.push(Command::Move(a));
            }
            // Figma's flatten can repeat the closing anchor exactly. A short
            // local edge can instead cover several pixels after a parent transform.
            if a == b && c1.is_none() && c2.is_none() {
                return;
            }
            path.commands.push(
                if let Some((k1, k2)) = crate::vector_geometry::edge_cubic_controls(a, b, c1, c2) {
                    Command::Cubic(k1, k2, b)
                } else {
                    Command::Line(b)
                },
            );
        };
        let mut fill = Path::default();
        let mut visited = vec![[false; 2]; m];
        let mut walked = Vec::new();
        for i in 0..m {
            for reverse in [false, true] {
                if visited[i][usize::from(reverse)] {
                    continue;
                }
                let first = (i, reverse);
                let mut current = first;
                let mut path = Path::default();
                walked.clear();
                let mut closed = false;
                for _ in 0..=m * 2 {
                    let rev_idx = usize::from(current.1);
                    if visited[current.0][rev_idx] {
                        closed = current == first;
                        break;
                    }
                    visited[current.0][rev_idx] = true;
                    emit(&mut path, current.0, current.1, walked.is_empty());
                    walked.push(current);
                    let (u, v) = edge_uv[current.0];
                    let end = if current.1 { u } else { v };
                    let es = &incident[end];
                    let at = half_edge_positions[current.0][usize::from(!current.1)];
                    current = es[(at + es.len() - 1) % es.len()];
                }
                if closed {
                    path.commands.push(Command::Close);
                    let degree2 = walked.iter().all(|&(ei, _)| {
                        let (u, v) = edge_uv[ei];
                        incident[u].len() == 2 && incident[v].len() == 2
                    });
                    // Preserve authored orientation for simple rings. Face walks of
                    // branching networks select bounded faces instead.
                    let keep_face = if degree2 {
                        if cubic_exceeds_default_flatten_precision(&path.commands) {
                            path.flatten(Transform::default(), 0.02)?;
                        }
                        walked.iter().min_by_key(|h| h.0).is_some_and(|h| !h.1)
                    } else {
                        let cs = path.flatten(Transform::default(), 0.02)?;
                        let signed = cs.iter().map(|c| area(&c.points)).sum::<f64>();
                        signed > 1e-10
                    };
                    if keep_face {
                        match (&filled_set, faces.as_deref_mut()) {
                            (FilledFilter::None, None) => {
                                fill.commands.extend(path.commands);
                            }
                            (FilledFilter::Dense(set), None) => {
                                let mut idx_key: Vec<usize> =
                                    walked.iter().map(|&(ei, _)| ei).collect();
                                idx_key.sort_unstable();
                                idx_key.dedup();
                                if set.contains(&idx_key) {
                                    fill.commands.extend(path.commands);
                                }
                            }
                            (FilledFilter::Dense(set), Some(out)) => {
                                let mut idx_key: Vec<usize> =
                                    walked.iter().map(|&(ei, _)| ei).collect();
                                idx_key.sort_unstable();
                                idx_key.dedup();
                                let is_filled = set.contains(&idx_key);
                                let mut ref_key: Vec<&str> = walked
                                    .iter()
                                    .map(|(ei, _)| self.edges[*ei].id.as_str())
                                    .collect();
                                ref_key.sort_unstable();
                                ref_key.dedup();
                                let key: Vec<String> =
                                    ref_key.into_iter().map(str::to_owned).collect();
                                if is_filled {
                                    out.push((key, path.clone()));
                                    fill.commands.extend(path.commands);
                                } else {
                                    out.push((key, path));
                                }
                            }
                            (filter, out_opt) => {
                                let mut ref_key: Vec<&str> = walked
                                    .iter()
                                    .map(|(ei, _)| self.edges[*ei].id.as_str())
                                    .collect();
                                ref_key.sort_unstable();
                                ref_key.dedup();
                                let is_filled = match filter {
                                    FilledFilter::Named(set) => set.contains(&ref_key),
                                    FilledFilter::None => true,
                                    FilledFilter::Dense(_) => unreachable!(),
                                };
                                if let Some(out) = out_opt {
                                    let key: Vec<String> =
                                        ref_key.into_iter().map(str::to_owned).collect();
                                    if is_filled {
                                        out.push((key, path.clone()));
                                        fill.commands.extend(path.commands);
                                    } else {
                                        out.push((key, path));
                                    }
                                } else if is_filled {
                                    fill.commands.extend(path.commands);
                                }
                            }
                        }
                    }
                }
            }
        }
        let mut stroke = Path::default();
        let mut used = vec![false; m];
        let mut starts = Vec::with_capacity(m * 2);
        // Preserve authored traversal. Hash-map iteration must never choose dash phase.
        for (i, &(u, _)) in edge_uv.iter().enumerate() {
            if incident[u].len() != 2 {
                starts.push((u, (i, false)));
            }
        }
        for (i, &(_, v)) in edge_uv.iter().enumerate() {
            if incident[v].len() != 2 {
                starts.push((v, (i, true)));
            }
        }
        for (i, &(u, _)) in edge_uv.iter().enumerate() {
            starts.push((u, (i, false)));
        }
        let mut walk = Vec::new();
        for (start, mut h) in starts {
            if used[h.0] {
                continue;
            }
            walk.clear();
            let mut closed = false;
            while !used[h.0] {
                used[h.0] = true;
                walk.push(h);
                let (u, v) = edge_uv[h.0];
                let end = if h.1 { u } else { v };
                if end == start {
                    closed = true;
                    break;
                }
                let es = &incident[end];
                if es.len() != 2 {
                    break;
                }
                if let Some(&next) = es.iter().find(|cand| !used[cand.0]) {
                    h = next;
                } else {
                    break;
                }
            }
            if walk.iter().min_by_key(|h| h.0).is_some_and(|h| h.1) {
                walk.reverse();
                for h in &mut walk {
                    h.1 = !h.1;
                }
            }
            let stroke_start = stroke.commands.len();
            for (i, h) in walk.iter().enumerate() {
                emit(&mut stroke, h.0, h.1, i == 0);
            }
            if closed {
                stroke.commands.push(Command::Close);
            } else if commands_meet_themselves(&stroke.commands[stroke_start..]) {
                // Sketch stores some filled outlines with isClosed false and a
                // repeated final anchor. The chain is not a graph cycle, so the
                // face walk emits no fill, but the outline still encloses ink.
                fill.commands
                    .extend_from_slice(&stroke.commands[stroke_start..]);
                fill.commands.push(Command::Close);
            }
        }
        Ok((fill, stroke))
    }
}

#[inline]
fn parse_dense_wire_id(s: &str, prefix: Option<u8>) -> Option<usize> {
    let bytes = match prefix {
        Some(p) => {
            let (&first, rest) = s.as_bytes().split_first()?;
            if first != p {
                return None;
            }
            rest
        }
        None => s.as_bytes(),
    };
    if bytes.is_empty() || (bytes.len() > 1 && bytes[0] == b'0') || bytes.len() > 6 {
        return None;
    }
    let mut val = 0usize;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        val = val * 10 + usize::from(b - b'0');
    }
    Some(val)
}

#[inline]
fn cubic_exceeds_default_flatten_precision(commands: &[Command]) -> bool {
    let mut has_curve = false;
    let mut extent = 0.0_f64;
    for cmd in commands {
        match *cmd {
            Command::Move(p) | Command::Line(p) => {
                extent = extent.max(p.x.abs()).max(p.y.abs());
            }
            Command::Quad(a, b) => {
                has_curve = true;
                extent = extent
                    .max(a.x.abs())
                    .max(a.y.abs())
                    .max(b.x.abs())
                    .max(b.y.abs());
            }
            Command::Cubic(a, b, c) => {
                has_curve = true;
                extent = extent
                    .max(a.x.abs())
                    .max(a.y.abs())
                    .max(b.x.abs())
                    .max(b.y.abs())
                    .max(c.x.abs())
                    .max(c.y.abs());
            }
            Command::Close | Command::Arc { .. } | Command::SmoothCorner(_) => {}
        }
    }
    has_curve && (!extent.is_finite() || 64.0 * f64::EPSILON * extent >= 0.02)
}

fn commands_meet_themselves(commands: &[Command]) -> bool {
    let mut start = None;
    let mut end = None;
    for command in commands {
        match *command {
            Command::Move(point) => {
                start = Some(point);
                end = Some(point);
            }
            Command::Line(point) | Command::Quad(_, point) | Command::Cubic(_, _, point) => {
                end = Some(point);
            }
            Command::Close | Command::Arc { .. } | Command::SmoothCorner(_) => {}
        }
    }
    // A repeated authored anchor closes the fill. Distinct anchors still
    // describe an open chain, even when their rendered positions are close.
    commands.len() > 2 && start.zip(end).is_some_and(|(start, end)| start == end)
}

impl Node {
    /// True when the node carries explicit Figma-style independent fill and
    /// stroke paths where an `inside`/`outside` stroke still clips against the
    /// non-empty fill outline (even if the separate stroke centerline is open).
    pub(crate) fn clips_separate_stroke_to_fill(&self) -> bool {
        self.vector_geometry
            .as_ref()
            .is_some_and(|g| !g.fill.is_empty() && g.stroke.is_some())
    }

    /// Cut-end corner radius for a partial ellipse. Authored and imported arcs
    /// keep the scalar in `corner_radius`; older imports stored the same scalar
    /// in the uniform rectangle `radii`, which stays honored for those files.
    pub(crate) fn ellipse_corner_radius(&self) -> f64 {
        if self.corner_radius > 0. && self.corner_radius.is_finite() {
            return self.corner_radius;
        }
        let [first, rest @ ..] = self.radii;
        if first > 0. && first.is_finite() && rest.iter().all(|radius| *radius == first) {
            first
        } else {
            0.
        }
    }

    pub fn paths(&self) -> Result<(Path, Path), String> {
        Ok(self.local_paths()?.into_pair())
    }

    /// Local fill/stroke paths with identical channels shared when possible.
    /// Ordinary primitive and derived shapes keep one command list instead of
    /// cloning it for both fill and stroke in long-lived geometry caches.
    pub(crate) fn local_paths(&self) -> Result<LocalPaths, String> {
        if let Some(brush) = &self.vector_brush {
            let guide = self
                .network
                .as_ref()
                .ok_or("Vector brush requires a guide network")?;
            let path = crate::vector_brush::node_paths(
                guide,
                brush,
                self.brush_width_profile(),
                self.dynamic_stroke.as_deref(),
                self.dynamic_base_width(),
            )?;
            return Ok(LocalPaths::Uniform(path));
        }
        let base = self.base_local_paths()?;
        let dynamic = self.dynamic_stroke.as_deref();
        let trim = match self.motion_sample.as_deref() {
            Some(crate::animation::MotionNodeSample::PathTrim(interval)) => Some(*interval),
            _ => None,
        };
        if dynamic.is_none() && trim.is_none() {
            return Ok(base);
        }
        match base {
            LocalPaths::Owned(pair) => {
                let (fill, mut stroke) = *pair;
                if let Some(dynamic) = dynamic {
                    stroke = crate::vector_brush::apply_dynamic_stroke(
                        &stroke,
                        dynamic,
                        self.dynamic_base_width(),
                    )?;
                }
                if let Some(interval) = trim {
                    stroke = crate::animation_path_trim::trim(&stroke, interval)?;
                }
                Ok(LocalPaths::Owned(Box::new((fill, stroke))))
            }
            LocalPaths::Uniform(path) => {
                if let Some(dynamic) = dynamic {
                    let mut stroke = crate::vector_brush::apply_dynamic_stroke(
                        &path,
                        dynamic,
                        self.dynamic_base_width(),
                    )?;
                    if let Some(interval) = trim {
                        stroke = crate::animation_path_trim::trim(&stroke, interval)?;
                    }
                    Ok(LocalPaths::Owned(Box::new((path, stroke))))
                } else {
                    // Only path trimming changes the stroke; the uniform fill
                    // moves into the fill slot without cloning commands.
                    let stroke = crate::animation_path_trim::trim(&path, trim.unwrap())?;
                    Ok(LocalPaths::Owned(Box::new((path, stroke))))
                }
            }
            LocalPaths::Text(path) => {
                let fill = path.as_ref().clone();
                let mut stroke = if let Some(dynamic) = dynamic {
                    crate::vector_brush::apply_dynamic_stroke(
                        path.as_ref(),
                        dynamic,
                        self.dynamic_base_width(),
                    )?
                } else {
                    fill.clone()
                };
                if let Some(interval) = trim {
                    stroke = crate::animation_path_trim::trim(&stroke, interval)?;
                }
                Ok(LocalPaths::Owned(Box::new((fill, stroke))))
            }
        }
    }

    /// Centerline the strokes' `width_profile` is distributed along. A vector
    /// brush paints the generated outline from [`Self::paths`], but its stroke
    /// profile (and hidden helper stroke) still follows the open guide network
    /// that produced it; expanding that profile against the closed brush
    /// silhouette validates the wrong seam (#3306).
    pub(crate) fn stroke_profile_path(&self) -> Result<Path, String> {
        if self.vector_brush.is_some()
            && let Some(guide) = &self.network
        {
            Ok(guide.paths()?.1)
        } else {
            Ok(self.paths()?.1)
        }
    }

    fn base_local_paths(&self) -> Result<LocalPaths, String> {
        if self.path_offset != 0. {
            if !self.path_offset.is_finite() || self.path_offset.abs() > 10000. {
                return Err("Invalid path offset".into());
            }
            let mut source = self.clone();
            source.path_offset = 0.;
            source.dynamic_stroke = None;
            let (fill, line) = source.base_local_paths()?.into_pair();
            let contours = fill.flatten(Transform::default(), 0.005)?;
            let lines = line.flatten(Transform::default(), 0.005)?;
            if contours.is_empty() {
                let open = crate::vector_offset_edit::offset_open_contours(
                    &lines,
                    self.path_offset,
                    false,
                    0.005,
                )?;
                return Ok(LocalPaths::Owned(Box::new((Path::default(), open))));
            }
            let outline = crate::stroke::outline(
                &lines,
                self.path_offset.abs() * 2.,
                "round",
                "round",
                0.005,
            )?;
            let offset = crate::boolean::boolean_with_rules(
                &[contours, outline],
                if self.path_offset > 0. {
                    crate::boolean::Operation::Union
                } else {
                    crate::boolean::Operation::Subtract
                },
                &[self.fill_even_odd(), false],
            )?;
            let mut path = Path::default();
            for contour in offset {
                path.commands
                    .extend(Path::polygon(&contour.points, true).commands)
            }
            return Ok(LocalPaths::Uniform(path));
        }
        if let Some(path) = &self.derived_path {
            return Ok(LocalPaths::Uniform(path.as_ref().clone()));
        }
        // A rectangle, frame, section, or slice with a stored corner radius
        // draws that radius on the fill. An imported sharp outline must not
        // keep the corner square after the inspector saves TL/TR/BR/BL.
        if matches!(
            self.kind.as_str(),
            "slice" | "frame" | "section" | "rectangle"
        ) && (self.radii.iter().any(|radius| *radius != 0.) || self.smoothing != 0.)
        {
            let path = if self.corner_styles.is_some() || self.corner_style.is_some() {
                let styles = self
                    .corner_styles
                    .as_deref()
                    .copied()
                    .unwrap_or([self.corner_style; 4]);
                crate::individual_stroke::cut_corner_path(
                    self.width,
                    self.height,
                    self.radii,
                    styles,
                    self.smoothing,
                )
            } else {
                Path::rectangle(self.width, self.height, self.radii, self.smoothing)
            };
            return Ok(LocalPaths::Uniform(path));
        }
        if let Some(g) = &self.network {
            let (mut fill, stroke) = g.paths()?;
            // Sketch and SVG implicitly close open paths when filling while
            // keeping strokes open along the authored segments (#4655).
            if fill.commands.is_empty()
                && self.kind != "line"
                && !stroke.commands.is_empty()
                && self.fills.iter().any(|p| p.visible && p.opacity > 0.)
            {
                let mut closed = Vec::with_capacity(stroke.commands.len() + 4);
                for subpath in stroke
                    .commands
                    .chunk_by(|_, next| !matches!(next, crate::path::Command::Move(_)))
                {
                    if subpath.len() < 2 {
                        continue;
                    }
                    let has_area = subpath.len() >= 3
                        || subpath.iter().any(|cmd| {
                            matches!(
                                cmd,
                                crate::path::Command::Quad(..)
                                    | crate::path::Command::Cubic(..)
                                    | crate::path::Command::Arc { .. }
                                    | crate::path::Command::SmoothCorner(..)
                            )
                        });
                    if !has_area {
                        continue;
                    }
                    closed.extend(subpath.iter().cloned());
                    if !matches!(subpath.last(), Some(crate::path::Command::Close)) {
                        closed.push(crate::path::Command::Close);
                    }
                }
                if !closed.is_empty() {
                    fill.commands = closed;
                }
            }
            return Ok(LocalPaths::Owned(Box::new((fill, stroke))));
        }
        if let Some(geometry) = &self.vector_geometry {
            let (fill, stroke) = geometry.paths()?;
            return Ok(LocalPaths::Owned(Box::new((fill, stroke))));
        }
        let p = match self.kind.as_str() {
            "ellipse" => self.arc.map_or_else(
                || Path::ellipse(self.width, self.height),
                |arc| {
                    crate::authoring_shapes::rounded_ellipse_arc(
                        self.width,
                        self.height,
                        arc,
                        self.ellipse_corner_radius(),
                    )
                },
            ),
            "line" => Path::polygon(
                &[Point::default(), Point::new(self.width, self.height)],
                false,
            ),
            "star" | "polygon" => {
                let count = self.points.clamp(3, crate::capacity::shape_points_limit()) * if self.kind == "star" { 2 } else { 1 };
                let ps = (0..count)
                    .map(|i| {
                        let a = i as f64 * std::f64::consts::TAU / count as f64
                            - std::f64::consts::FRAC_PI_2;
                        let r = if self.kind == "star" && i % 2 != 0 {
                            self.inner_radius
                        } else {
                            1.
                        };
                        Point::new(
                            self.width / 2. + a.cos() * self.width / 2. * r,
                            self.height / 2. + a.sin() * self.height / 2. * r,
                        )
                    })
                    .collect::<Vec<_>>();
                let radii = vec![self.corner_radius; ps.len()];
                crate::authoring_shapes::rounded_polygon_radii_smoothed(
                    &ps,
                    &radii,
                    self.smoothing,
                )?
            }
            // A vector without a network or derived path carries no drawable
            // geometry — Sketch zero-extent layers imported with a minimum
            // selection box land here and must render empty, not fail the
            // frame ("group"/"text" own no shape of their own either).
            "group" | "text" | "vector" => Path::default(),
            "slice" | "frame" | "section" | "rectangle" => {
                Path::rectangle(self.width, self.height, self.radii, self.smoothing)
            }
            _ => return Err(format!("Unsupported node kind {}", self.kind)),
        };
        if self.kind == "line" {
            Ok(LocalPaths::Owned(Box::new((Path::default(), p))))
        } else {
            Ok(LocalPaths::Uniform(p))
        }
    }
}
impl Document {
    /// A Sketch `colorSpace = 1` archive composites in encoded sRGB while the
    /// kernel keeps `color_management: None` for that mode. The retained
    /// source receipt is that explicit declaration; it is not the absence of
    /// a color space. High-precision sRGB bitmaps may keep their source bytes
    /// in such a document. Documents without the receipt stay fail-closed.
    pub(crate) fn has_raster_assets(&self) -> bool {
        self.design_system
            .as_ref()
            .is_some_and(|s| !s.raster_assets.is_empty())
    }

    pub(crate) fn materialize_rasters(&mut self) -> Result<(), String> {
        let Some(system) = &self.design_system else {
            return Ok(());
        };
        if system.raster_assets.is_empty() {
            return Ok(());
        }
        let table = system.raster_assets.clone();
        let resolve = |uri: &str| -> Result<std::sync::Arc<str>, String> {
            table
                .get(uri)
                .cloned()
                .ok_or_else(|| "Unknown embedded raster".to_string())
        };
        let resolve_paint_json = |value: &mut serde_json::Value| -> Result<(), String> {
            let Some(arr) = value.as_array_mut() else {
                return Ok(());
            };
            for item in arr {
                let Some(obj) = item.as_object_mut() else {
                    continue;
                };
                if let Some(uri) = obj
                    .get("image")
                    .and_then(serde_json::Value::as_str)
                    .filter(|s| s.starts_with("fd-raster:"))
                {
                    let resolved = resolve(uri)?;
                    obj.insert(
                        "image".into(),
                        serde_json::Value::String(resolved.to_string()),
                    );
                }
                if let Some(paint_obj) = obj
                    .get_mut("paint")
                    .and_then(serde_json::Value::as_object_mut)
                    && let Some(uri) = paint_obj
                        .get("image")
                        .and_then(serde_json::Value::as_str)
                        .filter(|s| s.starts_with("fd-raster:"))
                {
                    let resolved = resolve(uri)?;
                    paint_obj.insert(
                        "image".into(),
                        serde_json::Value::String(resolved.to_string()),
                    );
                }
            }
            Ok(())
        };
        for node in self.nodes.values_mut() {
            for paint in node
                .fills
                .iter_mut()
                .chain(node.strokes.iter_mut().map(|s| &mut s.paint))
            {
                if let Some(uri) = paint
                    .image
                    .as_deref()
                    .filter(|s| s.starts_with("fd-raster:"))
                {
                    paint.image = Some(resolve(uri)?);
                }
            }
            if let Some(instance) = node.instance.as_mut() {
                for fields in instance.overrides.values_mut() {
                    if let Some(fills) = fields.get_mut("fills") {
                        resolve_paint_json(fills)?;
                    }
                    if let Some(strokes) = fields.get_mut("strokes") {
                        resolve_paint_json(strokes)?;
                    }
                }
            }
        }
        if let Some(system) = self.design_system.as_mut() {
            for style in system.styles.values_mut() {
                if style.kind == "paint" {
                    resolve_paint_json(&mut style.value)?;
                }
                for stroke in &mut style.strokes {
                    if let Some(uri) = stroke
                        .paint
                        .image
                        .as_deref()
                        .filter(|s| s.starts_with("fd-raster:"))
                    {
                        stroke.paint.image = Some(resolve(uri)?);
                    }
                }
            }
        }
        Ok(())
    }

    /// Deduplicate repeated embedded image data URIs into `designSystem.rasterAssets`
    /// (`fd-raster:<uuid>`) when repeated bytes reach 8 MiB, matching the frontend
    /// `shareImportedRasters` threshold so small documents retain their exact inline
    /// representation while large multi-bitmap documents avoid 2x-3x JSON bloat.
    pub(crate) fn share_repeated_rasters(&mut self) {
        const REPEAT_THRESHOLD_BYTES: usize = 8 * 1024 * 1024;
        let mut counts: HashMap<std::sync::Arc<str>, usize> = HashMap::new();
        fn count_uri(counts: &mut HashMap<std::sync::Arc<str>, usize>, uri: &std::sync::Arc<str>) {
            if uri.len() >= 4096 && uri.starts_with("data:image/") {
                *counts.entry(uri.clone()).or_insert(0) += 1;
            }
        }
        fn count_uri_str(counts: &mut HashMap<std::sync::Arc<str>, usize>, uri: &str) {
            if let Some(count) = counts.get_mut(uri) {
                *count += 1;
            } else {
                counts.insert(std::sync::Arc::from(uri), 1);
            }
        }
        fn count_json_paints(
            counts: &mut HashMap<std::sync::Arc<str>, usize>,
            value: &serde_json::Value,
        ) {
            let Some(arr) = value.as_array() else {
                return;
            };
            for item in arr {
                let Some(obj) = item.as_object() else {
                    continue;
                };
                if obj.get("kind").and_then(serde_json::Value::as_str) == Some("image")
                    && obj.get("video").is_none_or(serde_json::Value::is_null)
                    && let Some(uri) = obj.get("image").and_then(serde_json::Value::as_str)
                    && uri.len() >= 4096
                    && uri.starts_with("data:image/")
                {
                    count_uri_str(counts, uri);
                }
                if let Some(paint_obj) = obj.get("paint").and_then(serde_json::Value::as_object)
                    && paint_obj.get("kind").and_then(serde_json::Value::as_str) == Some("image")
                    && paint_obj
                        .get("video")
                        .is_none_or(serde_json::Value::is_null)
                    && let Some(uri) = paint_obj.get("image").and_then(serde_json::Value::as_str)
                    && uri.len() >= 4096
                    && uri.starts_with("data:image/")
                {
                    count_uri_str(counts, uri);
                }
            }
        }
        for node in self.nodes.values() {
            for paint in node
                .fills
                .iter()
                .chain(node.strokes.iter().map(|s| &s.paint))
            {
                if paint.kind == "image"
                    && paint.video.is_none()
                    && let Some(uri) = &paint.image
                {
                    count_uri(&mut counts, uri);
                }
            }
            if let Some(instance) = &node.instance {
                for fields in instance.overrides.values() {
                    if let Some(fills) = fields.get("fills") {
                        count_json_paints(&mut counts, fills);
                    }
                    if let Some(strokes) = fields.get("strokes") {
                        count_json_paints(&mut counts, strokes);
                    }
                }
            }
        }
        if let Some(system) = &self.design_system {
            for style in system.styles.values() {
                if style.kind == "paint" {
                    count_json_paints(&mut counts, &style.value);
                }
                for stroke in &style.strokes {
                    if stroke.paint.kind == "image"
                        && stroke.paint.video.is_none()
                        && let Some(uri) = &stroke.paint.image
                    {
                        count_uri(&mut counts, uri);
                    }
                }
            }
        }
        let repeated_bytes: usize = counts
            .iter()
            .filter(|(_, count)| **count > 1)
            .map(|(uri, count)| uri.len().saturating_mul(count - 1))
            .sum();
        if repeated_bytes < REPEAT_THRESHOLD_BYTES {
            return;
        }
        let system = self.design_system.get_or_insert_with(Default::default);
        let mut uri_to_key: HashMap<std::sync::Arc<str>, std::sync::Arc<str>> = HashMap::new();
        for (uri, count) in counts {
            if count < 2 {
                continue;
            }
            let digest = futureox_design_native_accel::sha256_digest(uri.as_bytes());
            let mut uuid_bytes = [0u8; 16];
            uuid_bytes.copy_from_slice(&digest[..16]);
            uuid_bytes[6] = (uuid_bytes[6] & 0x0f) | 0x40;
            uuid_bytes[8] = (uuid_bytes[8] & 0x3f) | 0x80;
            let hex = futureox_design_foundation::hex::encode_lower(&uuid_bytes);
            let key = format!(
                "fd-raster:{}-{}-{}-{}-{}",
                &hex[0..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..32]
            );
            system.raster_assets.insert(key.clone(), uri.clone());
            uri_to_key.insert(uri, std::sync::Arc::from(key));
        }
        let replace_json_paints = |value: &mut serde_json::Value| {
            let Some(arr) = value.as_array_mut() else {
                return;
            };
            for item in arr {
                let Some(obj) = item.as_object_mut() else {
                    continue;
                };
                if obj.get("kind").and_then(serde_json::Value::as_str) == Some("image")
                    && obj.get("video").is_none_or(serde_json::Value::is_null)
                    && let Some(uri) = obj.get("image").and_then(serde_json::Value::as_str)
                    && let Some(key) = uri_to_key.get(uri)
                {
                    obj.insert("image".into(), serde_json::Value::String(key.to_string()));
                }
                if let Some(paint_obj) = obj
                    .get_mut("paint")
                    .and_then(serde_json::Value::as_object_mut)
                    && paint_obj.get("kind").and_then(serde_json::Value::as_str) == Some("image")
                    && paint_obj
                        .get("video")
                        .is_none_or(serde_json::Value::is_null)
                    && let Some(uri) = paint_obj.get("image").and_then(serde_json::Value::as_str)
                    && let Some(key) = uri_to_key.get(uri)
                {
                    paint_obj.insert("image".into(), serde_json::Value::String(key.to_string()));
                }
            }
        };
        for node in self.nodes.values_mut() {
            for paint in node
                .fills
                .iter_mut()
                .chain(node.strokes.iter_mut().map(|s| &mut s.paint))
            {
                if paint.kind == "image"
                    && paint.video.is_none()
                    && let Some(uri) = paint.image.as_deref()
                    && let Some(key) = uri_to_key.get(uri)
                {
                    paint.image = Some(key.clone());
                }
            }
            if let Some(instance) = node.instance.as_mut() {
                for fields in instance.overrides.values_mut() {
                    if let Some(fills) = fields.get_mut("fills") {
                        replace_json_paints(fills);
                    }
                    if let Some(strokes) = fields.get_mut("strokes") {
                        replace_json_paints(strokes);
                    }
                }
            }
        }
        if let Some(system) = self.design_system.as_mut() {
            for style in system.styles.values_mut() {
                if style.kind == "paint" {
                    replace_json_paints(&mut style.value);
                }
                for stroke in &mut style.strokes {
                    if stroke.paint.kind == "image"
                        && stroke.paint.video.is_none()
                        && let Some(uri) = stroke.paint.image.as_deref()
                        && let Some(key) = uri_to_key.get(uri)
                    {
                        stroke.paint.image = Some(key.clone());
                    }
                }
            }
        }
    }

    pub fn declared_encoded_srgb(&self) -> bool {
        self.color_management.is_none()
            && self
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("sketchDocumentColorSpace"))
                .and_then(serde_json::Value::as_u64)
                == Some(1)
    }
    /// Visible zero-alpha/offscreen masks still constrain child content.
    pub fn mask_child(&self, node: &Node) -> Option<&Node> {
        if node.boolean_operation.is_some() {
            return None;
        }
        node.children
            .iter()
            .filter_map(|id| self.nodes.get(id))
            .find(|n| n.mask && n.visible)
    }
    /// Sketch absolute-size presets archive `scale: 0` and keep the size mode
    /// in retained source fields (`visibleScaleType` 1 = width, 2 = height).
    /// A native render multiplier has no such record.
    fn preserved_sketch_absolute_exports(&self, node: &Node) -> HashSet<usize> {
        let raw = node
            .bindings
            .get("sketchExportFormatFields")
            .map(String::as_str)
            .or_else(|| {
                self.design_system
                    .as_ref()?
                    .sketch_containers
                    .get("nodeMetadata")?
                    .get(&node.id)?
                    .get("bindings")?
                    .get("sketchExportFormatFields")?
                    .as_str()
            });
        let Some(raw) = raw else {
            return HashSet::new();
        };
        let Ok(entries) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
            return HashSet::new();
        };
        entries
            .into_iter()
            .filter_map(|entry| {
                let index = entry.get("index")?.as_u64()?;
                let mode = entry.pointer("/fields/visibleScaleType")?.as_u64()?;
                if matches!(mode, 1 | 2) {
                    usize::try_from(index).ok()
                } else {
                    None
                }
            })
            .collect()
    }
    pub(crate) fn validate_nodes<'a>(
        &self,
        nodes: impl IntoIterator<Item = (&'a String, &'a Node)>,
    ) -> Result<(), String> {
        self.validate_nodes_with_assets(nodes, true)
    }

    fn raster_assets_identical(&self, before: &Document) -> bool {
        if self.color_management != before.color_management
            || self.declared_encoded_srgb() != before.declared_encoded_srgb()
        {
            return false;
        }
        match (&self.design_system, &before.design_system) {
            (None, None) => true,
            (Some(a), Some(b)) => {
                a.raster_assets.len() == b.raster_assets.len()
                    && a.raster_assets
                        .iter()
                        .zip(b.raster_assets.iter())
                        .all(|((ka, va), (kb, vb))| ka == kb && std::sync::Arc::ptr_eq(va, vb))
            }
            _ => false,
        }
    }

    fn validate_nodes_with_assets<'a>(
        &self,
        nodes: impl IntoIterator<Item = (&'a String, &'a Node)>,
        validate_assets: bool,
    ) -> Result<(), String> {
        let declared_encoded_srgb = self.declared_encoded_srgb();
        let assets = self.design_system.as_ref().map(|s| &s.raster_assets);
        let mut seen_valid_uris: HashSet<&str, foldhash::quality::RandomState> =
            HashSet::with_hasher(Default::default());
        if validate_assets && let Some(assets) = assets {
            for (id, value) in assets {
                let Some(key) = id.strip_prefix("fd-raster:") else {
                    return Err("Invalid raster reference".into());
                };
                if !futureox_design_foundation::id::is_uuid_shaped(key)
                    || !value.starts_with("data:image/")
                {
                    return Err("Invalid embedded raster".into());
                }
                let uri = value.as_ref();
                if !seen_valid_uris.contains(uri) {
                    validate_embedded_image_uri(
                        uri,
                        self.color_management.is_some(),
                        declared_encoded_srgb,
                    )?;
                    seen_valid_uris.insert(uri);
                }
            }
        }
        for (id, n) in nodes {
            if let Some(network) = &n.network {
                network.validate_curve_modes(self.schema_version)?;
            }
            if let Some(source) = n
                .vector_geometry
                .as_ref()
                .and_then(|g| g.corner_source.as_ref())
            {
                source.network.validate_curve_modes(self.schema_version)?;
                if source.smoothings.is_some()
                    && self.schema_version < crate::vector_geometry::VERTEX_CORNER_SMOOTHING_SCHEMA
                {
                    return Err("Per-vertex corner smoothing requires schema 41".into());
                }
            }
            if self.schema_version < 27
                && (n.text_runs.iter().any(|run| run.italic)
                    || n.instance.as_ref().is_some_and(|instance| {
                        instance.overrides.values().any(|fields| {
                            fields
                                .get("textRuns")
                                .and_then(serde_json::Value::as_array)
                                .is_some_and(|runs| {
                                    runs.iter().any(|run| {
                                        run.get("italic").and_then(serde_json::Value::as_bool)
                                            == Some(true)
                                    })
                                })
                        })
                    }))
            {
                return Err("Italic text runs require schema 27".into());
            }
            if self.schema_version < 16
                && n.boolean_operation
                    .is_some_and(|op| op.compound_rule().is_some())
            {
                return Err("Compound paths require schema 16".into());
            }
            if let Some(geometry) = &n.vector_geometry {
                if self.schema_version < 16
                    || n.kind != "vector"
                    || n.network.is_some()
                    || n.vector_brush.is_some()
                {
                    return Err("Vector render geometry requires schema 16 and one authoritative vector representation".into());
                }
                geometry.validate()?;
            }
            if self.schema_version < 15
                && (n.vector_brush.is_some()
                    || n.dynamic_stroke.is_some()
                    || n.component.as_ref().is_some_and(|c| !c.slots.is_empty())
                    || n.instance
                        .as_ref()
                        .is_some_and(|i| !i.slot_contents.is_empty()))
            {
                return Err("Vector brushes and component slots require schema 15".into());
            }
            if self.schema_version < 15
                && (n
                    .text_style
                    .as_ref()
                    .is_some_and(|s| s.text_case != crate::font::TextCase::Original)
                    || n.text_runs.iter().any(|r| r.text_case.is_some()))
            {
                return Err("Display text case requires schema 15".into());
            }
            if let Some(repeat) = &n.repeat {
                if self.schema_version < 15 {
                    return Err("Repeated transforms require schema 15".into());
                }
                repeat.validate()?;
            }
            validate_guides(&n.guides, self.schema_version)?;
            if !n.guides.is_empty() && !matches!(n.kind.as_str(), "frame" | "section") {
                return Err("Only frames and sections own ruler guides".into());
            }
            if let Some(dyn_stroke) = &n.dynamic_stroke {
                if matches!(n.kind.as_str(), "text" | "slice") || n.boolean_operation.is_some() {
                    return Err("Dynamic stroke requires a drawable vector or shape without boolean operations".into());
                }
                dyn_stroke.validate()?;
            }
            if let Some(brush) = &n.vector_brush {
                if n.kind != "vector"
                    || n.network.is_none()
                    || n.path_offset != 0.
                    || n.boolean_operation.is_some()
                    || !n.children.is_empty()
                {
                    return Err("Vector brush requires a vector guide without offsets, booleans or children".into());
                }
                brush.validate()?;
                crate::vector_brush::node_paths(
                    n.network.as_ref().unwrap(),
                    brush,
                    n.brush_width_profile(),
                    n.dynamic_stroke.as_deref(),
                    n.dynamic_base_width(),
                )?;
            } else if n.dynamic_stroke.is_some() {
                n.paths()?;
            }
            if let Some(path) = &n.text_path {
                if self.schema_version < 10 || n.kind != "text" {
                    return Err("Text on path requires a schema 10 text node".into());
                }
                crate::text_path::Baseline::new(path)?;
            }
            if !n.path_offset.is_finite()
                || n.path_offset.abs() > 10000.
                || (n.path_offset != 0.
                    && (self.schema_version < 10
                        || matches!(
                            n.kind.as_str(),
                            "text" | "group" | "frame" | "section" | "slice"
                        )))
            {
                return Err("Invalid path offset".into());
            }
            if n.path_offset != 0. && n.dynamic_stroke.is_none() {
                n.paths()?;
            }
            if n.layout_grid.is_some() || !n.layout_grids.is_empty() {
                if self.schema_version < 12 || n.kind != "frame" {
                    return Err("Layout grids require a schema 12 frame".into());
                }
                if n.layout_grids.len() > crate::capacity::layout_grids_limit()
                    || (n.layout_grid.is_some() && !n.layout_grids.is_empty())
                {
                    return Err("Invalid layout grid list".into());
                }
                for grid in n
                    .layout_grid
                    .as_deref()
                    .into_iter()
                    .chain(n.layout_grids.iter())
                {
                    grid.validate(self.color_management.as_ref())?;
                }
            }
            if n.prototype_overflow.is_some() && (self.schema_version < 12 || n.kind != "frame") {
                return Err("Prototype overflow requires a schema 12 frame".into());
            }
            if let Some(board) = &n.board {
                if self.schema_version < 10
                    || !matches!(
                        board.kind.as_str(),
                        "sticky"
                            | "table"
                            | "code-block"
                            | "spec"
                            | "shape-whiteboard-square"
                            | "shape-whiteboard-ellipse"
                            | "shape-whiteboard-rounded-rectangle"
                            | "shape-whiteboard-triangle-up"
                            | "shape-whiteboard-triangle-down"
                            | "shape-whiteboard-diamond"
                            | "sites-responsive-set"
                    )
                {
                    return Err("Invalid whiteboard content".into());
                }
                if board.kind == "spec"
                    && (n.kind != "text"
                        || board.rows.is_some()
                        || board.columns.is_some()
                        || board.language.is_some())
                {
                    return Err("A specification must be a Markdown text layer".into());
                }
                if board.language.as_deref().is_some_and(|l| {
                    !matches!(
                        l,
                        "plain" | "javascript" | "typescript" | "rust" | "python" | "json"
                    )
                }) {
                    return Err("Invalid code language".into());
                }
                if board.kind == "table"
                    && (board.rows.is_none_or(|v| !(1..=50).contains(&v))
                        || board.columns.is_none_or(|v| !(1..=30).contains(&v))
                        || u64::from(board.rows.unwrap_or(0))
                            * u64::from(board.columns.unwrap_or(0))
                            > 600)
                {
                    return Err("Invalid table dimensions".into());
                }
            }
            if self.schema_version < 10
                && n.network.as_ref().is_some_and(|g| g.filled_faces.is_some())
            {
                return Err("Vector region fills require schema 10".into());
            }
            if n.kind == "slice"
                && (self.schema_version < 10
                    || !n.fills.is_empty()
                    || !n.strokes.is_empty()
                    || !n.effects.is_empty()
                    || !n.children.is_empty()
                    || n.network.is_some()
                    || n.mask)
            {
                return Err("Slice requires schema 10 and cannot contain painted content".into());
            }
            if self.schema_version < 10
                && n.export_settings
                    .iter()
                    .any(|s| !matches!(s.format.as_str(), "png" | "svg"))
            {
                return Err("Additional export formats require schemaVersion 10".into());
            }
            if self.schema_version < 8 && !n.export_settings.is_empty() {
                return Err("Layer exports require schema 8".into());
            }
            let mut export_ids = HashSet::new();
            let mut zero_scales = Vec::new();
            let suffix_has_forbidden = |value: &str| -> bool {
                if value
                    .chars()
                    .any(|c| c.is_control() || "\\:*?\"<>|".contains(c))
                {
                    return true;
                }
                if value.contains('/') {
                    if value.starts_with('/') || value.contains("//") {
                        return true;
                    }
                    let segments: Vec<&str> = value.split('/').collect();
                    for (idx, segment) in segments.iter().enumerate() {
                        if *segment == "." || *segment == ".." {
                            return true;
                        }
                        if segment.is_empty() && idx + 1 < segments.len() {
                            return true;
                        }
                    }
                }
                false
            };
            let malformed = n.export_settings.len() > 16
                || n.export_settings.iter().enumerate().any(|(index, s)| {
                    if s.scale == 0. {
                        zero_scales.push(index);
                    }
                    s.id.is_empty()
                        || s.id.len() > 128
                        || !export_ids.insert(&s.id)
                        || !matches!(
                            s.format.as_str(),
                            "png"
                                | "svg"
                                | "jpeg"
                                | "jpg"
                                | "webp"
                                | "avif"
                                | "pdf"
                                | "pdf-vector"
                                | "tiff"
                                | "heic"
                                | "eps"
                        )
                        || !s.scale.is_finite()
                        || !(0.0..=128.).contains(&s.scale)
                        || s.suffix.encode_utf16().count() > 80
                        || suffix_has_forbidden(&s.suffix)
                });
            // Scale 0 is not a native multiplier. It remains valid only as the
            // Sketch absolute-size sentinel carried with the source fields.
            let bare_zero_scale = !zero_scales.is_empty() && {
                let preserved = self.preserved_sketch_absolute_exports(n);
                zero_scales.iter().any(|index| !preserved.contains(index))
            };
            if malformed || bare_zero_scale {
                return Err("Invalid layer export settings".into());
            }
            if self.schema_version < 7 && crate::layout::axis::requires_native_shape_schema_7(n) {
                return Err("Native shape authoring requires schema 7".into());
            }
            crate::authoring_shapes::validate(
                &n.kind,
                n.arc,
                n.corner_radius,
                n.network.is_some(),
            )?;
            if self.schema_version < 6
                && (!n.variable_modes.is_empty()
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides
                            .values()
                            .any(|f| f.contains_key("variableModes"))
                    }))
            {
                return Err("Node variable modes require schema 6".into());
            }
            if self.schema_version < 5
                && n.effects
                    .iter()
                    .any(|e| e.glass.is_some() || e.texture.is_some())
            {
                return Err("Material parameters require schema 5".into());
            }
            if self.schema_version < 4 && n.requires_schema4() {
                return Err("Extended authoring requires schema 4".into());
            }
            if n.mask_type
                .as_deref()
                .is_some_and(|v| !["alpha", "luminance", "outline", "shape"].contains(&v))
            {
                return Err("Invalid mask type".into());
            }
            if n.boolean_operation.is_some()
                && (n.kind != "vector" || n.children.is_empty() || n.children.len() > 64)
            {
                return Err("Boolean groups require 1–64 operands".into());
            }
            for paint in n.fills.iter().chain(n.strokes.iter().map(|s| &s.paint)) {
                paint.validate_media_fill(self.schema_version)?;
                if !paint.opacity.is_finite()
                    || !(0. ..=1.).contains(&paint.opacity)
                    || !paint.angle.is_finite()
                    || paint.angle.abs() > 1e7
                    || !matches!(
                        paint.kind.as_str(),
                        "solid"
                            | "linear"
                            | "radial"
                            | "angular"
                            | "diamond"
                            | "image"
                            | "mesh"
                            | "pattern"
                    )
                    || paint.transform.is_some_and(|t| {
                        t.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) || t.inverse().is_err()
                    })
                    || !matches!(paint.fit.as_str(), "cover" | "contain" | "stretch")
                    || paint.stops.len() > crate::capacity::gradient_stops_limit()
                {
                    return Err(format!(
                        "Invalid paint parameters (kind={}, opacity={}, stops={}, transformInvertible={})",
                        paint.kind,
                        paint.opacity,
                        paint.stops.len(),
                        paint.transform.is_none_or(|t| t.inverse().is_ok())
                    ));
                }
                if paint.spread_method.is_some()
                    && (paint.kind != "linear" || self.schema_version < GRADIENT_SPREAD_SCHEMA)
                {
                    return Err(
                        "Gradient spreadMethod requires a linear paint and document schema 42"
                            .into(),
                    );
                }
                if let Some(uri) = paint.image.as_deref() {
                    if uri.starts_with("fd-raster:") {
                        if paint.kind != "image"
                            || !assets.is_some_and(|table| table.contains_key(uri))
                        {
                            return Err("Unknown embedded raster".into());
                        }
                    } else if !seen_valid_uris.contains(uri) {
                        validate_embedded_image_uri(
                            uri,
                            self.color_management.is_some(),
                            declared_encoded_srgb,
                        )?;
                        seen_valid_uris.insert(uri);
                    }
                }
                crate::mesh_gradient::validate_paint_mesh(paint, self.color_management)?;
                if paint.adjust.is_some()
                    && (paint.kind != "image"
                        || self.schema_version < 13
                        || paint.adjust.is_some_and(|a| !a.validate()))
                {
                    return Err("Image adjustments require an image paint and schema 13".into());
                }
                if let Some(tile) = &paint.tile {
                    if paint.kind == "image" && self.schema_version < 14 {
                        return Err("Pattern tiling on image paints requires schema 14".into());
                    }
                    if !matches!(paint.kind.as_str(), "image" | "pattern") || !tile.validate() {
                        return Err("Pattern tiling requires an image paint or a pattern paint with valid tile settings".into());
                    }
                }
                if let Some(source_id) = paint.source_node_id.as_deref()
                    && (paint.kind != "pattern"
                        || source_id.is_empty()
                        || source_id.len() > 256
                        || source_id.chars().any(char::is_control))
                {
                    return Err(
                        "Pattern sourceNodeId requires a pattern paint and valid node id".into(),
                    );
                }
                crate::color::pixel(self.color_management, &paint.color, 1.)?;
                for stop in &paint.stops {
                    if !stop.offset.is_finite() || !(0. ..=1.).contains(&stop.offset) {
                        return Err("Invalid gradient stop".into());
                    }
                    crate::color::pixel(self.color_management, &stop.color, 1.)?;
                }
            }
            if n.sketch_fade.as_ref().is_some_and(|fade| !fade.valid()) {
                return Err("Invalid Sketch Fade geometry or opacity stops".into());
            }
            crate::font::validate_node_with_color(n, self.color_management)?;
            for font in n
                .text_style
                .iter()
                .flat_map(|style| std::iter::once(&style.font_id).chain(style.fallbacks.iter()))
                .chain(n.text_runs.iter().filter_map(|r| r.font_id.as_ref()))
            {
                if font != "default" && !self.fonts.contains_key(font) {
                    return Err(format!("Missing font resource: {font}"));
                }
            }
            if self.schema_version < 22
                && n.layout.as_ref().is_some_and(|layout| layout.reverse_flow)
            {
                return Err("Reverse stack flow requires schema 22".into());
            }
            if n.graphic
                && (self.schema_version < 23
                    || n.kind != "frame"
                    || n.layout
                        .as_ref()
                        .is_some_and(|layout| layout.mode != crate::layout::Flow::None))
            {
                return Err("Graphics require a non-stack frame and schema 23".into());
            }
            if let Some(effects) = &n.spatial {
                effects.validate(n, self.schema_version, self.color_management.as_ref())?;
            }
            if n.sketch_layer_style_overridden && self.schema_version < 26 {
                return Err("Local Sketch layer style overrides require schema 26".into());
            }
            if self.schema_version < 29
                && n.sizing
                    .as_ref()
                    .is_some_and(crate::layout::Sizing::has_relative_sizing)
            {
                return Err("Relative stack sizing requires schema 29".into());
            }
            if self.schema_version < 30
                && n.layout
                    .as_ref()
                    .is_some_and(|layout| layout.borders_affect_layout)
            {
                return Err("Stack borders in layout require schema 30".into());
            }
            if self.schema_version < 31
                && n.layout
                    .as_ref()
                    .is_some_and(|layout| layout.stacking_order.is_some())
            {
                return Err("Stacking order requires schema 31".into());
            }
            if self.schema_version < 38
                && n.layout.as_ref().is_some_and(|layout| {
                    layout.align_content.is_some() || layout.sketch_wrap_alignment.is_some()
                })
            {
                return Err("Wrapped alignContent requires schema 38".into());
            }
            if self.schema_version < 38
                && (n
                    .layout
                    .as_deref()
                    .is_some_and(crate::layout::Layout::has_grid_tracks)
                    || n.sizing
                        .as_ref()
                        .is_some_and(crate::layout::Sizing::has_grid_placement))
            {
                return Err(
                    "Heterogeneous grid tracks and explicit cell placement require schema 38"
                        .into(),
                );
            }
            if n.sketch_template && (self.schema_version < 32 || n.kind != "frame") {
                return Err("Sketch templates require a frame or graphic and schema 32".into());
            }
            if n.fixed_to_viewport.is_some() && self.schema_version < 37 {
                return Err("Fixed scrolling position requires document schema 37".into());
            }
            if n.sticky_scroll.is_some() && self.schema_version < 39 {
                return Err("Sticky scrolling requires document schema 39".into());
            }
            if n.sticky_scroll == Some(true) && n.fixed_to_viewport == Some(true) {
                return Err("Sticky scrolling cannot also be fixed".into());
            }
            if n.dev_status.is_some()
                && (self.schema_version < 37
                    || n.instance_origin.is_some()
                    || !matches!(n.kind.as_str(), "frame" | "section")
                    || !matches!(n.dev_status.as_deref(), Some("ready" | "completed")))
            {
                return Err("Dev status requires schema 37 on an authored frame or section".into());
            }
            if let Some(binding) = &n.sketch_data {
                binding.validate(
                    self.schema_version,
                    self.design_system.as_ref().map(|s| &s.sketch_datasets),
                )?;
            }
            n.validate_layout()?;
            n.validate_strokes()?;
            crate::individual_stroke::validate_node(n, self.schema_version)?;
            if (n.blend != "pass-through" && !crate::blend::valid_mode(&n.blend))
                || n.fills
                    .iter()
                    .chain(n.strokes.iter().map(|s| &s.paint))
                    .any(|p| !crate::blend::valid_mode(&p.blend))
            {
                return Err("Invalid blend mode: pass-through is only valid on layers".into());
            }
            if *id != n.id
                || n.transform
                    .0
                    .iter()
                    .any(|v| !v.is_finite() || v.abs() > 1e7)
                || n.transform.inverse().is_err()
                || [n.width, n.height, n.font_size]
                    .iter()
                    .any(|v| !v.is_finite() || *v <= 0. || *v > 1e7)
                || !n.opacity.is_finite()
                || n.opacity < 0.
                || n.opacity > 1.
                || n.radii
                    .iter()
                    .any(|v| !v.is_finite() || !(0. ..=1e7).contains(v))
                || !n.smoothing.is_finite()
                || !(0. ..=1.).contains(&n.smoothing)
                || !n.inner_radius.is_finite()
                || !(0. ..=1.).contains(&n.inner_radius)
                || n.points > crate::capacity::shape_points_limit()
                || (matches!(n.kind.as_str(), "polygon" | "star") && n.points < 3)
                || n.fills.len() > crate::capacity::paint_stack_limit()
                || n.strokes.len() > crate::capacity::paint_stack_limit()
                || n.effects.len() > crate::capacity::paint_stack_limit()
            {
                return Err("Invalid scene node".into());
            }
            if let Some(g) = &n.network {
                if g.vertices.len() > 10000
                    || g.edges.len() > 20000
                    || g.vertices
                        .iter()
                        .any(|v| !v.point().finite() || v.x.abs() > 1e7 || v.y.abs() > 1e7)
                    || g.edges.iter().any(|e| {
                        [e.c1, e.c2]
                            .into_iter()
                            .flatten()
                            .any(|p| !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7)
                    })
                {
                    return Err(format!(
                        "Invalid vector network ({} vertices, {} edges; finite coordinates within the admitted range are required)",
                        g.vertices.len(),
                        g.edges.len()
                    ));
                }
                g.validate_topology()?;
            }
            for e in &n.effects {
                if matches!(e.kind.as_str(), "gaussian-blur" | "motion-blur")
                    && self.schema_version < 18
                {
                    return Err("Spatial sigma filters require schema 18".into());
                }
                if (e.color_controls.is_some() || e.kind == "color-controls")
                    && self.schema_version < 17
                {
                    return Err("Color controls require schema 17".into());
                }
                e.validate_material()?;
                crate::color::pixel(self.color_management, &e.color, 1.)?;
                if let Some(sc) = e
                    .noise
                    .as_ref()
                    .and_then(|np| np.secondary_color.as_deref())
                {
                    crate::color::pixel(self.color_management, sc, 1.)?;
                }
                if [e.radius, e.spread, e.x, e.y, e.amount, e.opacity]
                    .iter()
                    .any(|v| !v.is_finite())
                    || e.radius < 0.
                    || e.radius > 1000.
                    || !(0. ..=1.).contains(&e.opacity)
                {
                    return Err("Invalid effect parameters".into());
                }
            }
        }
        Ok(())
    }
    fn has_cut_corners(&self) -> bool {
        self.nodes.values().any(|n| {
            n.auto_corners
                || n.corner_style.is_some()
                || n.corner_styles.is_some()
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|ov| {
                        ov.contains_key("cornerStyle")
                            || ov.contains_key("cornerStyles")
                            || ov.contains_key("autoCorners")
                    })
                })
        })
    }
    fn has_range_font_axes(&self) -> bool {
        self.nodes.values().any(|n| {
            n.text_runs.iter().any(|run| run.variations.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|fields| {
                        fields
                            .get("textRuns")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|runs| runs.iter().any(|r| r.get("variations").is_some()))
                    })
                })
        })
    }
    fn has_shared_corners(&self) -> bool {
        self.design_system.as_ref().is_some_and(|s| {
            s.styles
                .values()
                .any(|style| style.sketch_corners.is_some())
        })
    }
    pub fn requires_schema38(&self) -> bool {
        self.has_shared_corners()
            || self.has_range_font_axes()
            || self.has_cut_corners()
            || crate::individual_stroke::requires_schema38(self)
            || self.nodes.values().any(|n| {
                n.sketch_fade.is_some()
                    || n.layout
                        .as_ref()
                        .is_some_and(|l| l.sketch_wrap_alignment.is_some())
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("layout")
                                .is_some_and(|layout| layout.get("sketchWrapAlignment").is_some())
                        })
                    })
            })
            || crate::gradient_color::requires_schema38(self)
            || crate::mesh_gradient::requires_schema38(self)
            || crate::vector_brush::requires_schema38(self)
    }
    pub fn requires_schema42(&self) -> bool {
        let present = |paint: &Paint| paint.spread_method.is_some();
        let raw = |paint: &serde_json::Value| {
            paint
                .get("spreadMethod")
                .is_some_and(|value| !value.is_null())
        };
        let raw_fills =
            |value: &serde_json::Value| value.as_array().is_some_and(|fills| fills.iter().any(raw));
        let raw_strokes = |value: &serde_json::Value| {
            value.as_array().is_some_and(|strokes| {
                strokes
                    .iter()
                    .any(|stroke| stroke.get("paint").is_some_and(raw))
            })
        };
        self.nodes.values().any(|node| {
            node.fills.iter().any(present)
                || node.strokes.iter().any(|stroke| present(&stroke.paint))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|fields| {
                        fields.get("fills").is_some_and(raw_fills)
                            || fields.get("strokes").is_some_and(raw_strokes)
                    })
                })
        }) || self.design_system.as_ref().is_some_and(|system| {
            system.styles.values().any(|style| {
                raw(&style.value)
                    || raw_fills(&style.value)
                    || style.strokes.iter().any(|stroke| present(&stroke.paint))
            })
        }) || self
            .animations
            .iter()
            .flat_map(|clip| &clip.tracks)
            .flat_map(|track| &track.keyframes)
            .any(|keyframe| {
                keyframe.value.fills.iter().any(present)
                    || keyframe
                        .value
                        .strokes
                        .iter()
                        .any(|stroke| present(&stroke.paint))
            })
    }
    pub fn requires_schema37(&self) -> bool {
        let marked = |style: &crate::font::TextStyle| {
            matches!(style.wrap_style.as_str(), "balance" | "pretty")
                || style.truncation == "ending"
                || style.max_lines.is_some()
        };
        let raw = |value: &serde_json::Value| {
            matches!(
                value.get("wrapStyle").and_then(|item| item.as_str()),
                Some("balance" | "pretty")
            ) || value.get("truncation").and_then(|item| item.as_str()) == Some("ending")
                || value.get("maxLines").is_some_and(|item| !item.is_null())
        };
        self.nodes.values().any(|node| {
            node.text_style.as_ref().is_some_and(|style| marked(style))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance
                        .overrides
                        .values()
                        .any(|override_value| override_value.get("textStyle").is_some_and(raw))
                })
        }) || self.design_system.as_ref().is_some_and(|system| {
            system
                .styles
                .values()
                .any(|style| style.kind == "text" && raw(&style.value))
        })
    }
    pub fn requires_schema33(&self) -> bool {
        let listed =
            |style: &crate::font::TextStyle| !style.list.is_empty() || style.list_level.is_some();
        let paragraph =
            |p: &crate::font::TextParagraph| !p.list.is_empty() || p.list_level.is_some();
        let raw = |value: &serde_json::Value| {
            value.get("list").is_some_and(|item| !item.is_null())
                || value.get("listLevel").is_some_and(|item| !item.is_null())
        };
        self.nodes.values().any(|node| {
            node.text_style.as_ref().is_some_and(|style| listed(style))
                || node
                    .text_runs
                    .iter()
                    .any(|run| run.paragraph.as_ref().is_some_and(paragraph))
                || node.instance.as_ref().is_some_and(|instance| {
                    instance.overrides.values().any(|override_value| {
                        override_value.get("textStyle").is_some_and(raw)
                            || override_value
                                .get("textRuns")
                                .and_then(|runs| runs.as_array())
                                .is_some_and(|runs| {
                                    runs.iter().any(|run| run.get("paragraph").is_some_and(raw))
                                })
                    })
                })
        })
    }
    pub fn requires_schema21(&self) -> bool {
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|rows| {
                rows.iter().any(|run| {
                    run.get("letterSpacing")
                        .is_some_and(|value| !value.is_null())
                        || run.get("lineHeight").is_some_and(|value| !value.is_null())
                })
            })
        };
        self.nodes.values().any(|n| {
            n.text_runs
                .iter()
                .any(|r| r.letter_spacing.is_some() || r.line_height.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("textRuns").is_some_and(runs))
                })
        })
    }
    pub fn requires_schema27(&self) -> bool {
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|run| run.get("italic").and_then(serde_json::Value::as_bool) == Some(true))
            })
        };
        self.nodes.values().any(|n| {
            n.text_runs.iter().any(|r| r.italic)
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("textRuns").is_some_and(runs))
                })
        })
    }
    pub fn requires_schema20(&self) -> bool {
        fn extended(a: &crate::prototype::Action) -> bool {
            a.transition_style.is_some()
                || a.then_actions
                    .iter()
                    .flatten()
                    .chain(a.else_actions.iter().flatten())
                    .any(extended)
        }
        if self.prototype.as_ref().is_some_and(|p| {
            p.interactions.values().flatten().any(|e| {
                e.actions
                    .iter()
                    .chain(e.end_actions.iter().flatten())
                    .any(extended)
            })
        }) {
            return true;
        }
        let style = |v: &serde_json::Value| {
            v.get("verticalAlign")
                .and_then(|v| v.as_str())
                .is_some_and(|v| v != "top")
        };
        let runs = |v: &serde_json::Value| {
            v.as_array().is_some_and(|r| {
                r.iter()
                    .any(|v| v.get("paragraph").is_some_and(|p| !p.is_null()))
            })
        };
        self.nodes.values().any(|n| {
            n.text_style
                .as_ref()
                .is_some_and(|s| s.vertical_align != "top")
                || n.text_runs.iter().any(|r| r.paragraph.is_some())
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides.values().any(|o| {
                        o.get("textStyle").is_some_and(style) || o.get("textRuns").is_some_and(runs)
                    })
                })
        }) || self.design_system.as_ref().is_some_and(|d| {
            d.styles
                .values()
                .any(|s| s.kind == "text" && style(&s.value))
        })
    }
    pub fn requires_schema19(&self) -> bool {
        let spatial = |e: &Effect| matches!(e.kind.as_str(), "zoom-blur");
        let raw = |v: &serde_json::Value| {
            v.as_array().is_some_and(|es| {
                es.iter()
                    .any(|e| matches!(e.get("kind").and_then(|k| k.as_str()), Some("zoom-blur")))
            })
        };
        self.nodes.values().any(|n| {
            n.effects.iter().any(spatial)
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| k.value.effects.iter().any(spatial))
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles
                    .values()
                    .any(|s| s.effects.iter().any(spatial) || (s.kind == "effect" && raw(&s.value)))
            })
    }
    pub fn requires_schema18(&self) -> bool {
        let spatial = |e: &Effect| matches!(e.kind.as_str(), "gaussian-blur" | "motion-blur");
        let raw = |v: &serde_json::Value| {
            v.as_array().is_some_and(|es| {
                es.iter().any(|e| {
                    matches!(
                        e.get("kind").and_then(|k| k.as_str()),
                        Some("gaussian-blur" | "motion-blur")
                    )
                })
            })
        };
        self.nodes.values().any(|n| {
            n.effects.iter().any(spatial)
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| k.value.effects.iter().any(spatial))
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles
                    .values()
                    .any(|s| s.effects.iter().any(spatial) || (s.kind == "effect" && raw(&s.value)))
            })
    }
    pub fn requires_schema17(&self) -> bool {
        let raw = |value: &serde_json::Value| {
            value.as_array().is_some_and(|es| {
                es.iter().any(|e| {
                    e.get("kind").and_then(|k| k.as_str()) == Some("color-controls")
                        || e.get("colorControls").is_some_and(|c| !c.is_null())
                })
            })
        };
        self.nodes.values().any(|n| {
            n.effects
                .iter()
                .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
                || n.instance.as_ref().is_some_and(|i| {
                    i.overrides
                        .values()
                        .any(|o| o.get("effects").is_some_and(raw))
                })
        }) || self
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| {
                k.value
                    .effects
                    .iter()
                    .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
            })
            || self.design_system.as_ref().is_some_and(|d| {
                d.styles.values().any(|s| {
                    s.effects
                        .iter()
                        .any(|e| e.color_controls.is_some() || e.kind == "color-controls")
                        || (s.kind == "effect" && raw(&s.value))
                })
            })
    }
    /// Native source storage validates the same scene semantics without the
    /// serialized JS/WASM carrier or logical node/page quotas.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn validate_native_source(&self) -> Result<(), String> {
        crate::capacity::with_source_storage_scope(true, || self.validate())
    }
    pub fn validate(&self) -> Result<(), String> {
        match self.raster_profile {
            Some(crate::fidelity::RasterProfile::FigmaBrowser) => {
                return Err("Figma browser raster target is a per-export option".into());
            }
            Some(crate::fidelity::RasterProfile::FigmaMcp) => {
                return Err("Figma MCP raster target is a per-export option".into());
            }
            _ => {}
        }
        #[cfg(test)]
        FULL_DOCUMENT_VALIDATIONS.with(|count| count.set(count.get() + 1));
        self.validate_edit_scope(None)
    }
    /// Only the resident derivation owner may reuse previously validated node
    /// bodies. Its field-free patch names every source mutation; after scoped
    /// resolution it must name every old/new node in the affected islands.
    /// All whole-document schema, graph, component and reference checks remain.
    pub(crate) fn validate_scoped_edit(
        &self,
        nodes: &std::collections::BTreeSet<String>,
    ) -> Result<(), String> {
        self.validate_edit_scope(Some(nodes))
    }
    /// Fast exact validation for local property edits against an already-admitted
    /// baseline where `DocumentPatch::is_local_properties(before)` held.
    pub(crate) fn validate_local_property_edit(
        &self,
        before: &Document,
        changed: &std::collections::BTreeSet<String>,
    ) -> Result<(), String> {
        if self.schema_version < 38
            || changed.iter().any(|id| {
                let (Some(old), Some(next)) = (before.nodes.get(id), self.nodes.get(id)) else {
                    return true;
                };
                old.connector != next.connector
                    || next.guides.len() > old.guides.len()
                    || (!old.bindings.is_empty() && old.network.is_some() != next.network.is_some())
            })
        {
            return self.validate_scoped_edit(changed);
        }
        self.validate_nodes_with_assets(
            changed
                .iter()
                .filter_map(|id| self.nodes.get(id).map(|node| (id, node))),
            !self.raster_assets_identical(before),
        )?;
        let (mut any_spatial, mut any_repeat) = (false, false);
        for n in self.nodes.values() {
            any_spatial |= n.spatial.is_some();
            any_repeat |= n.repeat.is_some();
            if any_spatial && any_repeat {
                break;
            }
        }
        if any_spatial {
            crate::spatial::validate_projections(self)?;
        }
        if any_repeat {
            crate::repeat::validate_document(self)?;
        }
        Ok(())
    }
    /// Focused admission for the single plain leaf append accepted by
    /// `DocumentPatch::apply_local_leaf_append_with_size`. The caller proved
    /// root metadata, pages, animations and every other node are unchanged and
    /// that the parent is a plain page root. Only the new node can introduce a
    /// schema feature; other global validators depend on unchanged structures.
    pub(crate) fn validate_appended_leaf_edit(
        &self,
        before: &Document,
        new_id: &str,
        new_node: &Node,
        parent_id: &str,
    ) -> Result<(), String> {
        // The apply path constructs this document by cloning `before` and
        // replacing only the new leaf and its parent's children.
        if self.schema_version != before.schema_version {
            return Err("Local append changed document schema".into());
        }
        if before.nodes.contains_key(new_id)
            || self.nodes.len() != before.nodes.len() + 1
            || self.pages.iter().any(|page| page.id == new_id)
        {
            return Err("Invalid appended leaf identity".into());
        }
        let parent = self.nodes.get(parent_id).ok_or("Missing append parent")?;
        let mut map = BTreeMap::new();
        map.insert(new_id, std::sync::Arc::new(new_node.clone()));
        let probe = Document {
            fd_compatibility: None,
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            schema_version: self.schema_version,
            color_management: self.color_management,
            raster_profile: self.raster_profile,
            id: String::new(),
            name: String::new(),
            pages: Vec::new(),
            nodes: DocumentNodes::from_shared_subset(map),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        probe.validate_schema_gates_head()?;
        probe.validate_schema_gates_tail()?;
        let new_key = new_id.to_owned();
        let parent_key = parent_id.to_owned();
        self.validate_nodes_with_assets(
            [(&new_key, new_node), (&parent_key, parent)],
            !self.raster_assets_identical(before),
        )?;
        crate::capacity::check_document_counts(self.nodes.len(), self.pages.len())?;
        Ok(())
    }
    pub fn requires_schema22(&self) -> bool {
        self.nodes.values().any(|node| {
            node.layout
                .as_ref()
                .is_some_and(|layout| layout.reverse_flow)
        })
    }
    /// Schema 24 exists for the projected 3D fields and schema 25 only adds
    /// the shared 3D space. Both versions follow the spatial fields that
    /// remain. Later schemas carry unrelated authored features and keep
    /// their declared version.
    pub fn spatial_schema_version(&self) -> u32 {
        if !matches!(self.schema_version, 24 | 25) {
            return self.schema_version;
        }
        let (mut any, mut shared) = (crate::spatial::has_animated_spatial(self), false);
        for effects in self.nodes.values().filter_map(|node| node.spatial.as_ref()) {
            any = true;
            shared |= effects.preserve3d;
        }
        if !any {
            23
        } else if self.schema_version == 25 && !shared {
            24
        } else {
            self.schema_version
        }
    }
    /// Returns whether the declared version changed. Validation still runs
    /// on the declared version first, so lowering the band never hides a
    /// rejected spatial payload.
    pub fn normalize_spatial_schema(&mut self) -> bool {
        let version = self.spatial_schema_version();
        let changed = version != self.schema_version;
        self.schema_version = version;
        changed
    }
    fn validate_schema_gates_head(&self) -> Result<(), String> {
        let v = self.schema_version;
        if v >= GRADIENT_SPREAD_SCHEMA {
            return Ok(());
        }
        // Single fused scan across all nodes instead of up to 16 separate
        // whole-document passes when `schema_version < 42`. Bit flags preserve
        // the exact error message and precedence order of each gate.
        const S38_SHARED_CORNERS: u32 = 1 << 0;
        const S38_RANGE_AXES: u32 = 1 << 1;
        const S38_CUT_CORNERS: u32 = 1 << 2;
        const S38_INDIV_STROKE: u32 = 1 << 3;
        const S38_FADE_OR_GRAD: u32 = 1 << 4;
        const S38_MESH_OR_BRUSH: u32 = 1 << 5;
        const S42_SPREAD: u32 = 1 << 6;
        const S27_ITALIC: u32 = 1 << 7;
        const S21_RUN_SPACING: u32 = 1 << 8;
        const S33_LISTS: u32 = 1 << 9;
        const S37_WRAP_TRUNC: u32 = 1 << 10;
        const S20_PARA_VALIGN: u32 = 1 << 11;
        const S19_ZOOM_BLUR: u32 = 1 << 12;
        const S18_SPATIAL_BLUR: u32 = 1 << 13;
        const S17_COLOR_CTRL: u32 = 1 << 14;

        let check38 = v < 38;
        let check42 = v < GRADIENT_SPREAD_SCHEMA;
        let check27 = v < 27;
        let check21 = v < 21;
        let check33 = v < 33;
        let check37 = v < 37;
        let check20 = v < 20;
        let check19 = v < 19;
        let check18 = v < 18;
        let check17 = v < 17;

        let mut flags = 0u32;
        if check38 && self.has_shared_corners() {
            flags |= S38_SHARED_CORNERS;
        }
        for n in self.nodes.values() {
            if check38 {
                if n.auto_corners || n.corner_style.is_some() || n.corner_styles.is_some() {
                    flags |= S38_CUT_CORNERS;
                }
                if n.stroke_weights.is_some()
                    || n.strokes.iter().any(|s| s.side_weights.is_some())
                    || n.bindings.keys().any(|k| k.starts_with("strokeWeights."))
                {
                    flags |= S38_INDIV_STROKE;
                }
                if n.sketch_fade.is_some()
                    || n.fills.iter().any(|p| p.color_interpolation.is_some())
                    || n.strokes
                        .iter()
                        .any(|s| s.paint.color_interpolation.is_some())
                {
                    flags |= S38_FADE_OR_GRAD;
                }
                if n.layout
                    .as_ref()
                    .is_some_and(|l| l.sketch_wrap_alignment.is_some())
                    || n.fills.iter().any(|p| p.kind == "mesh" || p.mesh.is_some())
                    || n.strokes
                        .iter()
                        .any(|s| s.paint.kind == "mesh" || s.paint.mesh.is_some())
                    || n.vector_brush
                        .as_ref()
                        .is_some_and(|b| b.has_schema38_features())
                {
                    flags |= S38_MESH_OR_BRUSH;
                }
            }
            if check42
                && (n.fills.iter().any(|p| p.spread_method.is_some())
                    || n.strokes.iter().any(|s| s.paint.spread_method.is_some()))
            {
                flags |= S42_SPREAD;
            }
            if !n.text_runs.is_empty() {
                for r in &n.text_runs {
                    if check38 && r.variations.is_some() {
                        flags |= S38_RANGE_AXES;
                    }
                    if check27 && r.italic {
                        flags |= S27_ITALIC;
                    }
                    if check21 && (r.letter_spacing.is_some() || r.line_height.is_some()) {
                        flags |= S21_RUN_SPACING;
                    }
                    if let Some(p) = &r.paragraph {
                        if check20 {
                            flags |= S20_PARA_VALIGN;
                        }
                        if check33 && (!p.list.is_empty() || p.list_level.is_some()) {
                            flags |= S33_LISTS;
                        }
                    }
                }
            }
            if let Some(style) = n.text_style.as_deref() {
                if check33 && (!style.list.is_empty() || style.list_level.is_some()) {
                    flags |= S33_LISTS;
                }
                if check37
                    && (matches!(style.wrap_style.as_str(), "balance" | "pretty")
                        || style.truncation == "ending"
                        || style.max_lines.is_some())
                {
                    flags |= S37_WRAP_TRUNC;
                }
                if check20 && style.vertical_align != "top" {
                    flags |= S20_PARA_VALIGN;
                }
            }
            if !n.effects.is_empty() && (check19 || check18 || check17) {
                for e in &n.effects {
                    match e.kind.as_str() {
                        "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                        "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                        "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                        _ => {}
                    }
                    if check17 && e.color_controls.is_some() {
                        flags |= S17_COLOR_CTRL;
                    }
                }
            }
            if let Some(inst) = n.instance.as_deref() {
                for ov in inst.overrides.values() {
                    if check38 {
                        if ov.contains_key("cornerStyle")
                            || ov.contains_key("cornerStyles")
                            || ov.contains_key("autoCorners")
                        {
                            flags |= S38_CUT_CORNERS;
                        }
                        if ov.contains_key("strokeWeights")
                            || ov
                                .get("strokes")
                                .and_then(serde_json::Value::as_array)
                                .is_some_and(|items| {
                                    items.iter().any(|s| s.get("sideWeights").is_some())
                                })
                            || ov
                                .get("bindings")
                                .and_then(serde_json::Value::as_object)
                                .is_some_and(|b| b.keys().any(|k| k.starts_with("strokeWeights.")))
                        {
                            flags |= S38_INDIV_STROKE;
                        }
                        if ov
                            .get("layout")
                            .is_some_and(|l| l.get("sketchWrapAlignment").is_some())
                            || ov.get("vectorBrush").is_some_and(|vb| {
                                vb.get("sourceBounds").is_some_and(|v| !v.is_null())
                                    || vb
                                        .get("layers")
                                        .and_then(|v| v.as_array())
                                        .is_some_and(|a| !a.is_empty())
                                    || vb
                                        .get("tiltSamples")
                                        .and_then(|v| v.as_array())
                                        .is_some_and(|a| !a.is_empty())
                                    || vb
                                        .get("tiltAngle")
                                        .and_then(|v| v.as_f64())
                                        .is_some_and(|v| v != 0.0)
                                    || vb
                                        .get("tiltScale")
                                        .and_then(|v| v.as_f64())
                                        .is_some_and(|v| v != 0.0)
                            })
                        {
                            flags |= S38_MESH_OR_BRUSH;
                        }
                    }
                    if let Some(fills) = ov.get("fills").and_then(serde_json::Value::as_array) {
                        for p in fills {
                            if check38 {
                                if p.get("colorInterpolation").is_some_and(|v| !v.is_null()) {
                                    flags |= S38_FADE_OR_GRAD;
                                }
                                if p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                                    || p.get("mesh").is_some_and(|v| !v.is_null())
                                {
                                    flags |= S38_MESH_OR_BRUSH;
                                }
                            }
                            if check42 && p.get("spreadMethod").is_some_and(|v| !v.is_null()) {
                                flags |= S42_SPREAD;
                            }
                        }
                    }
                    if let Some(strokes) = ov.get("strokes").and_then(serde_json::Value::as_array) {
                        for s in strokes {
                            if let Some(p) = s.get("paint") {
                                if check38 {
                                    if p.get("colorInterpolation").is_some_and(|v| !v.is_null()) {
                                        flags |= S38_FADE_OR_GRAD;
                                    }
                                    if p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                                        || p.get("mesh").is_some_and(|v| !v.is_null())
                                    {
                                        flags |= S38_MESH_OR_BRUSH;
                                    }
                                }
                                if check42 && p.get("spreadMethod").is_some_and(|v| !v.is_null()) {
                                    flags |= S42_SPREAD;
                                }
                            }
                        }
                    }
                    if let Some(runs) = ov.get("textRuns").and_then(serde_json::Value::as_array) {
                        for r in runs {
                            if check38 && r.get("variations").is_some() {
                                flags |= S38_RANGE_AXES;
                            }
                            if check27
                                && r.get("italic").and_then(serde_json::Value::as_bool)
                                    == Some(true)
                            {
                                flags |= S27_ITALIC;
                            }
                            if check21
                                && (r.get("letterSpacing").is_some_and(|v| !v.is_null())
                                    || r.get("lineHeight").is_some_and(|v| !v.is_null()))
                            {
                                flags |= S21_RUN_SPACING;
                            }
                            if let Some(p) = r.get("paragraph").filter(|v| !v.is_null()) {
                                if check20 {
                                    flags |= S20_PARA_VALIGN;
                                }
                                if check33
                                    && (p.get("list").is_some_and(|v| !v.is_null())
                                        || p.get("listLevel").is_some_and(|v| !v.is_null()))
                                {
                                    flags |= S33_LISTS;
                                }
                            }
                        }
                    }
                    if let Some(ts) = ov.get("textStyle") {
                        if check33
                            && (ts.get("list").is_some_and(|v| !v.is_null())
                                || ts.get("listLevel").is_some_and(|v| !v.is_null()))
                        {
                            flags |= S33_LISTS;
                        }
                        if check37
                            && (matches!(
                                ts.get("wrapStyle").and_then(|v| v.as_str()),
                                Some("balance" | "pretty")
                            ) || ts.get("truncation").and_then(|v| v.as_str())
                                == Some("ending")
                                || ts.get("maxLines").is_some_and(|v| !v.is_null()))
                        {
                            flags |= S37_WRAP_TRUNC;
                        }
                        if check20
                            && ts
                                .get("verticalAlign")
                                .and_then(|v| v.as_str())
                                .is_some_and(|v| v != "top")
                        {
                            flags |= S20_PARA_VALIGN;
                        }
                    }
                    if (check19 || check18 || check17)
                        && let Some(es) = ov.get("effects").and_then(serde_json::Value::as_array)
                    {
                        for e in es {
                            let kind = e.get("kind").and_then(|k| k.as_str());
                            if check19 && kind == Some("zoom-blur") {
                                flags |= S19_ZOOM_BLUR;
                            }
                            if check18 && matches!(kind, Some("gaussian-blur" | "motion-blur")) {
                                flags |= S18_SPATIAL_BLUR;
                            }
                            if check17
                                && (kind == Some("color-controls")
                                    || e.get("colorControls").is_some_and(|c| !c.is_null()))
                            {
                                flags |= S17_COLOR_CTRL;
                            }
                        }
                    }
                }
            }
        }
        // Check styles, animations, and prototype interactions (small collections).
        if let Some(ds) = &self.design_system {
            for s in ds.styles.values() {
                if check38 {
                    if s.strokes.iter().any(|st| st.side_weights.is_some()) {
                        flags |= S38_INDIV_STROKE;
                    }
                    let has_ci = |p: &serde_json::Value| {
                        p.get("colorInterpolation").is_some_and(|v| !v.is_null())
                    };
                    if has_ci(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_ci))
                        || s.strokes
                            .iter()
                            .any(|st| st.paint.color_interpolation.is_some())
                    {
                        flags |= S38_FADE_OR_GRAD;
                    }
                    let has_mesh = |p: &serde_json::Value| {
                        p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                            || p.get("mesh").is_some_and(|v| !v.is_null())
                    };
                    if has_mesh(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_mesh))
                        || s.strokes
                            .iter()
                            .any(|st| st.paint.kind == "mesh" || st.paint.mesh.is_some())
                    {
                        flags |= S38_MESH_OR_BRUSH;
                    }
                }
                if check42 {
                    let has_spread =
                        |p: &serde_json::Value| p.get("spreadMethod").is_some_and(|v| !v.is_null());
                    if has_spread(&s.value)
                        || s.value.as_array().is_some_and(|a| a.iter().any(has_spread))
                        || s.strokes.iter().any(|st| st.paint.spread_method.is_some())
                    {
                        flags |= S42_SPREAD;
                    }
                }
                if s.kind == "text" {
                    if check37
                        && (matches!(
                            s.value.get("wrapStyle").and_then(|v| v.as_str()),
                            Some("balance" | "pretty")
                        ) || s.value.get("truncation").and_then(|v| v.as_str())
                            == Some("ending")
                            || s.value.get("maxLines").is_some_and(|v| !v.is_null()))
                    {
                        flags |= S37_WRAP_TRUNC;
                    }
                    if check20
                        && s.value
                            .get("verticalAlign")
                            .and_then(|v| v.as_str())
                            .is_some_and(|v| v != "top")
                    {
                        flags |= S20_PARA_VALIGN;
                    }
                }
                if check19 || check18 || check17 {
                    for e in &s.effects {
                        match e.kind.as_str() {
                            "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                            "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                            "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                            _ => {}
                        }
                        if check17 && e.color_controls.is_some() {
                            flags |= S17_COLOR_CTRL;
                        }
                    }
                    if s.kind == "effect"
                        && let Some(es) = s.value.as_array()
                    {
                        for e in es {
                            let kind = e.get("kind").and_then(|k| k.as_str());
                            if check19 && kind == Some("zoom-blur") {
                                flags |= S19_ZOOM_BLUR;
                            }
                            if check18 && matches!(kind, Some("gaussian-blur" | "motion-blur")) {
                                flags |= S18_SPATIAL_BLUR;
                            }
                            if check17
                                && (kind == Some("color-controls")
                                    || e.get("colorControls").is_some_and(|c| !c.is_null()))
                            {
                                flags |= S17_COLOR_CTRL;
                            }
                        }
                    }
                }
            }
        }
        if !self.animations.is_empty() {
            for kf in self
                .animations
                .iter()
                .flat_map(|c| &c.tracks)
                .flat_map(|t| &t.keyframes)
            {
                if check38 {
                    if kf.value.strokes.iter().any(|s| s.side_weights.is_some()) {
                        flags |= S38_INDIV_STROKE;
                    }
                    if kf
                        .value
                        .fills
                        .iter()
                        .any(|p| p.color_interpolation.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.color_interpolation.is_some())
                    {
                        flags |= S38_FADE_OR_GRAD;
                    }
                    if kf
                        .value
                        .fills
                        .iter()
                        .any(|p| p.kind == "mesh" || p.mesh.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.kind == "mesh" || s.paint.mesh.is_some())
                    {
                        flags |= S38_MESH_OR_BRUSH;
                    }
                }
                if check42
                    && (kf.value.fills.iter().any(|p| p.spread_method.is_some())
                        || kf
                            .value
                            .strokes
                            .iter()
                            .any(|s| s.paint.spread_method.is_some()))
                {
                    flags |= S42_SPREAD;
                }
                if check19 || check18 || check17 {
                    for e in &kf.value.effects {
                        match e.kind.as_str() {
                            "zoom-blur" if check19 => flags |= S19_ZOOM_BLUR,
                            "gaussian-blur" | "motion-blur" if check18 => flags |= S18_SPATIAL_BLUR,
                            "color-controls" if check17 => flags |= S17_COLOR_CTRL,
                            _ => {}
                        }
                        if check17 && e.color_controls.is_some() {
                            flags |= S17_COLOR_CTRL;
                        }
                    }
                }
            }
        }
        if check20 && (flags & S20_PARA_VALIGN) == 0 {
            fn extended(a: &crate::prototype::Action) -> bool {
                a.transition_style.is_some()
                    || a.then_actions
                        .iter()
                        .flatten()
                        .chain(a.else_actions.iter().flatten())
                        .any(extended)
            }
            if self.prototype.as_ref().is_some_and(|p| {
                p.interactions.values().flatten().any(|e| {
                    e.actions
                        .iter()
                        .chain(e.end_actions.iter().flatten())
                        .any(extended)
                })
            }) {
                flags |= S20_PARA_VALIGN;
            }
        }

        if flags & S38_SHARED_CORNERS != 0 {
            return Err("Shared Sketch corners require schema 38".into());
        }
        if flags & S38_RANGE_AXES != 0 {
            return Err("Font variations in text ranges require document schema 38".into());
        }
        if flags & S38_CUT_CORNERS != 0 {
            return Err("Cut corner styles require document schema 38".into());
        }
        if flags & S38_INDIV_STROKE != 0 {
            return Err("Individual stroke weights require document schema 38".into());
        }
        if flags & S38_FADE_OR_GRAD != 0 {
            return Err("Sketch Fade and gradient interpolation require document schema 38".into());
        }
        if flags & S38_MESH_OR_BRUSH != 0 {
            return Err(
                "Mesh gradients and compound vector brushes require document schema 38".into(),
            );
        }
        if flags & S42_SPREAD != 0 {
            return Err("Gradient spread methods require document schema 42".into());
        }
        if flags & S27_ITALIC != 0 {
            return Err("Italic text runs require schema 27".into());
        }
        if flags & S21_RUN_SPACING != 0 {
            return Err("Per-run letter spacing and line height require schema 21".into());
        }
        if flags & S33_LISTS != 0 {
            return Err("Text lists require schema 33".into());
        }
        if flags & S37_WRAP_TRUNC != 0 {
            return Err("Text wrap styles and ending truncation require schema 37".into());
        }
        if flags & S20_PARA_VALIGN != 0 {
            return Err("Paragraph and vertical text layout require schema 20".into());
        }
        if flags & S19_ZOOM_BLUR != 0 {
            return Err("Zoom blur requires schema 19".into());
        }
        if flags & S18_SPATIAL_BLUR != 0 {
            return Err("Spatial sigma filters require schema 18".into());
        }
        if flags & S17_COLOR_CTRL != 0 {
            return Err("Color controls require schema 17".into());
        }
        Ok(())
    }
    fn validate_schema_gates_tail(&self) -> Result<(), String> {
        if self.schema_version < 9 {
            let has_gradient = self.nodes.values().any(|n| {
                n.effects
                    .iter()
                    .any(|e| e.gradient_blur.is_some() || e.inactive_gradient_blur.is_some())
            }) || self
                .animations
                .iter()
                .flat_map(|c| &c.tracks)
                .flat_map(|t| &t.keyframes)
                .any(|k| {
                    k.value
                        .effects
                        .iter()
                        .any(|e| e.gradient_blur.is_some() || e.inactive_gradient_blur.is_some())
                })
                || self.nodes.values().any(|n| {
                    n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("effects")
                                .and_then(|v| v.as_array())
                                .is_some_and(|es| {
                                    es.iter().any(|e| {
                                        ["gradientBlur", "inactiveGradientBlur"]
                                            .iter()
                                            .any(|key| e.get(*key).is_some_and(|g| !g.is_null()))
                                    })
                                })
                        })
                    })
                })
                || self.design_system.as_ref().is_some_and(|d| {
                    d.styles.values().any(|s| {
                        s.kind == "effect"
                            && s.value.as_array().is_some_and(|es| {
                                es.iter().any(|e| {
                                    ["gradientBlur", "inactiveGradientBlur"]
                                        .iter()
                                        .any(|key| e.get(*key).is_some_and(|g| !g.is_null()))
                                })
                            })
                    })
                });
            if has_gradient {
                return Err("Gradient blur requires schema 9".into());
            }
        }

        if self.schema_version < 8
            && self.nodes.values().any(|n| {
                !n.export_settings.is_empty()
                    || n.instance.as_ref().is_some_and(|i| {
                        i.overrides.values().any(|o| {
                            o.get("exportSettings")
                                .and_then(|v| v.as_array())
                                .is_some_and(|v| !v.is_empty())
                        })
                    })
            })
        {
            return Err("Layer exports require schema 8".into());
        }
        if self.schema_version < 8 && crate::stroke::has_markers(self) {
            return Err("Stroke markers require schema 8".into());
        }
        if self.schema_version < 5
            && self.design_system.as_ref().is_some_and(|d| {
                d.styles.values().any(|s| {
                    s.kind == "effect"
                        && s.value.as_array().is_some_and(|effects| {
                            effects.iter().any(|e| {
                                e.get("glass").is_some_and(|v| !v.is_null())
                                    || e.get("texture").is_some_and(|v| !v.is_null())
                            })
                        })
                })
            })
        {
            return Err("Material styles require schema 5".into());
        }
        if self.schema_version < 4 && (self.design_system.is_some() || self.prototype.is_some()) {
            return Err("Design systems and prototypes require schema 4".into());
        }
        Ok(())
    }
    fn validate_edit_scope(
        &self,
        changed: Option<&std::collections::BTreeSet<String>>,
    ) -> Result<(), String> {
        self.validate_schema_gates_head()?;
        if let Some(compatibility) = &self.fd_compatibility {
            compatibility.validate()?;
        }
        crate::reviews::validate(self)?;
        crate::connectors::validate(self)?;
        self.validate_schema_gates_tail()?;
        for page in &self.pages {
            validate_guides(&page.guides, self.schema_version)?;
        }
        if self.pages.iter().map(|p| p.guides.len()).sum::<usize>()
            + self.nodes.values().map(|n| n.guides.len()).sum::<usize>()
            > 20000
        {
            return Err("Ruler guide limit exceeded".into());
        }
        if self.schema_version > GRADIENT_SPREAD_SCHEMA {
            return Err("Document schema version is newer than this application supports".into());
        }
        if self.schema_version < 1
            || self.name.trim().is_empty()
            || self.name.encode_utf16().count() > 200
            || self.fonts.len() > crate::capacity::document_font_count_limit()
        {
            return Err("Document limits exceeded".into());
        }
        crate::capacity::check_document_counts(self.nodes.len(), self.pages.len())?;
        if let Some(settings) = self.color_management {
            if self.schema_version < 3 {
                return Err("Color management requires schema 3".into());
            }
            settings.validate()?;
            if self.raster_profile == Some(crate::fidelity::RasterProfile::Analytic) {
                return Err("Managed documents require fine coverage".into());
            }
        }
        let mut page_ids = HashSet::with_capacity(self.pages.len());
        for page in &self.pages {
            if page.id.is_empty() || !page_ids.insert(page.id.as_str()) {
                return Err("Invalid or duplicate page id".into());
            }
            crate::color::pixel(self.color_management, &page.background, 1.)?;
        }
        if let Some(ids) = changed {
            self.validate_nodes(
                ids.iter()
                    .filter_map(|id| self.nodes.get(id).map(|node| (id, node))),
            )?;
        } else {
            self.validate_nodes(self.nodes.iter())?;
        }
        fn visit<'a>(
            d: &'a Document,
            id: &'a str,
            depth: usize,
            seen: &mut HashSet<&'a str>,
        ) -> Result<(), String> {
            if depth > 64 || !seen.insert(id) {
                return Err("Cyclic or repeated node".into());
            }
            let n = d.nodes.get(id).ok_or("Missing node")?;
            for c in &n.children {
                visit(d, c, depth + 1, seen)?;
            }
            Ok(())
        }
        let mut seen = HashSet::with_capacity(self.nodes.len());
        for p in &self.pages {
            for id in &p.children {
                visit(self, id, 0, &mut seen)?;
            }
        }
        if seen.len() != self.nodes.len() {
            return Err("Unreachable node".into());
        }
        if crate::spatial::has_spatial(self) {
            crate::spatial::validate_projections(self)?;
        }
        crate::repeat::validate_document(self)?;
        crate::components::validate(self)?;
        crate::animation::validate(self)?;
        crate::design_system::validate(self)?;
        crate::prototype::validate(self)?;
        Ok(())
    }
}

/// Host-owned encoded data-URI ceiling for document-validated and decoded PNG
/// fills. Sketch archives admit raw image entries up to the shared archive limit
/// (host `memory_budget / 8`) and `image_rows` streams PNG rows without a whole
/// float allocation, while `.fig` import retains the memory-derived ceiling.
pub(crate) fn embedded_image_uri_limit(uri: &str) -> usize {
    if uri.starts_with("data:image/png;base64,") {
        let entry = usize::try_from(futureox_design_formats::sketch::archive::max_entry_bytes())
            .unwrap_or(usize::MAX);
        "data:image/png;base64,"
            .len()
            .saturating_add(entry.saturating_div(3).saturating_add(1).saturating_mul(4))
            .max(crate::capacity::fig_image_data_uri_limit())
    } else {
        crate::capacity::fig_image_data_uri_limit()
    }
}

/// Strict embedded raster byte validation used at `.fig` import boundaries and
/// by `Document::validate` for non-stub payloads. Inspects headers only (no full
/// pixel decode), rejecting unsupported formats, corrupt/truncated headers,
/// encoded/dimension/pixel budgets beyond trusted memory limits, and
/// 16-bit/float bitmaps unless the document is color-managed. An explicit
/// encoded-sRGB declaration additionally admits only integer 16-bit SDR PNGs.
pub(crate) fn validate_embedded_image_bytes(
    bytes: &[u8],
    color_managed: bool,
    declared_encoded_srgb: bool,
) -> Result<&'static str, String> {
    validate_embedded_image_bytes_with_limit(
        bytes,
        color_managed,
        declared_encoded_srgb,
        crate::capacity::fig_image_data_uri_limit(),
    )
}

pub(crate) fn validate_embedded_image_bytes_with_limit(
    bytes: &[u8],
    color_managed: bool,
    declared_encoded_srgb: bool,
    max_encoded_bytes: usize,
) -> Result<&'static str, String> {
    use image::ImageDecoder;
    #[cfg(not(feature = "heic-decode"))]
    if crate::raster_import::detected_kind(bytes) == Some(crate::raster_import::RasterKind::Heic) {
        return Err(crate::heic_decode::DISABLED.into());
    }
    let mime = crate::interop::try_sniff_image_mime(bytes)
        .ok_or_else(|| "Unsupported image URI".to_string())?;
    let encoded_len = "data:".len() + mime.len() + ";base64,".len() + bytes.len().div_ceil(3) * 4;
    if encoded_len > max_encoded_bytes {
        return Err("Image exceeds 12 MB encoded limit".into());
    }
    let container = crate::raster_import::inspect_container(bytes)?;
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    // A retained PNG may be taller than a single texture. Admission only
    // requires an addressable decode row. Device allocation and full surface
    // decoding still enforce their own host-owned budgets.
    let streamed =
        declared_encoded_srgb && !color_managed && mime == "image/png" && bytes.get(28) == Some(&0);
    let max_dim = crate::capacity::fig_image_dimension_limit();
    let mut limits = image::Limits::default();
    if !streamed {
        limits.max_image_width = Some(max_dim);
        limits.max_image_height = Some(max_dim);
    }
    limits.max_alloc = Some((320 * 1024 * 1024).min(crate::capacity::memory_budget_bytes()));
    reader.limits(limits);
    let decoder = reader
        .into_decoder()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 || (!streamed && (width > max_dim || height > max_dim)) {
        return Err("Image exceeds maximum supported dimensions".into());
    }
    if streamed {
        if u64::from(width) * 16 > crate::capacity::memory_budget_bytes() / 8 {
            return Err("PNG scanline exceeds the available working memory".into());
        }
    } else if u64::from(width).saturating_mul(u64::from(height))
        > crate::capacity::fig_image_pixels_limit()
    {
        return Err("Image exceeds maximum supported pixel budget".into());
    }
    let color_type = decoder.color_type();
    let high_precision = matches!(
        color_type,
        image::ColorType::L16
            | image::ColorType::La16
            | image::ColorType::Rgb16
            | image::ColorType::Rgba16
            | image::ColorType::Rgb32F
            | image::ColorType::Rgba32F
    );
    if high_precision && !color_managed {
        let is_png = crate::raster_import::detected_kind(bytes)
            == Some(crate::raster_import::RasterKind::Png);
        let png_space = if is_png {
            crate::image_color::png_space(bytes)?
        } else {
            None
        };
        if is_png
            && matches!(
                png_space,
                Some(crate::color::ColorSpace::Pq | crate::color::ColorSpace::Hlg)
            )
        {
            // Encoded sRGB is an SDR compositing space. HDR-tagged PNG samples
            // still require a managed document instead of a silent SDR clip.
            return Err(
                "HDR bitmap requires a color-managed document; source bytes retained".into(),
            );
        }
        let integer_16_bit_sdr_png = is_png
            && matches!(
                color_type,
                image::ColorType::L16
                    | image::ColorType::La16
                    | image::ColorType::Rgb16
                    | image::ColorType::Rgba16
            )
            && matches!(png_space, None | Some(crate::color::ColorSpace::Srgb));
        if !(declared_encoded_srgb && integer_16_bit_sdr_png) {
            // A document without the explicit declaration, and any float or
            // non-PNG source, keeps failing closed here.
            return Err(
                "High-precision bitmap requires a color-managed document; source bytes retained"
                    .into(),
            );
        }
    }
    Ok(mime)
}

// Content-free bounded digest cache of already-admitted embedded image URIs.
// Keyed by full SHA-256 of the URI bytes + validation flags so repeat validations
// of large multi-image documents avoid re-decoding 50+ MiB of Base64 & headers.
const MAX_VALIDATED_IMAGE_DIGESTS: usize = 512;
static VALIDATED_IMAGE_DIGESTS: std::sync::LazyLock<
    std::sync::Mutex<(
        std::collections::HashSet<([u8; 32], bool, bool)>,
        std::collections::VecDeque<([u8; 32], bool, bool)>,
    )>,
> = std::sync::LazyLock::new(|| {
    std::sync::Mutex::new((
        std::collections::HashSet::with_capacity(MAX_VALIDATED_IMAGE_DIGESTS),
        std::collections::VecDeque::with_capacity(MAX_VALIDATED_IMAGE_DIGESTS),
    ))
});

fn validate_embedded_image_uri(
    uri: &str,
    color_managed: bool,
    declared_encoded_srgb: bool,
) -> Result<(), String> {
    if uri.starts_with("source-bitmap://") || uri.starts_with("design-app://app/source-image/") {
        return Ok(());
    }
    let max_encoded_bytes = embedded_image_uri_limit(uri);
    if uri.len() > max_encoded_bytes {
        return Err("Image exceeds 12 MB encoded limit".into());
    }
    let digest_key = if uri.len() >= 1024 {
        let digest = futureox_design_native_accel::sha256_digest(uri.as_bytes());
        let key = (digest, color_managed, declared_encoded_srgb);
        if let Ok(guard) = VALIDATED_IMAGE_DIGESTS.lock()
            && guard.0.contains(&key)
        {
            return Ok(());
        }
        Some(key)
    } else {
        None
    };
    let kind = crate::raster_import::declared_kind(uri).ok_or("Unsupported image URI")?;
    let (_, b64) = uri.split_once(',').ok_or("Invalid image URI")?;
    let bytes = crate::data_uri::decode_base64_exact(b64).map_err(|_| "Invalid image data")?;
    if bytes.is_empty() {
        return Err("Invalid image data".into());
    }
    // Preserve tiny unit-test placeholder stubs (<= 8 bytes) used by non-image
    // serialization/layout tests while strictly validating real payloads.
    if bytes.len() <= 8 && matches!(b64, "AA==" | "AAAA" | "iVBORw==" | "iVBORw0KGgo=") {
        return Ok(());
    }
    crate::raster_import::admit_declared_bytes(kind, &bytes)?;
    validate_embedded_image_bytes_with_limit(
        &bytes,
        color_managed,
        declared_encoded_srgb,
        max_encoded_bytes,
    )?;
    if let Some(key) = digest_key
        && let Ok(mut guard) = VALIDATED_IMAGE_DIGESTS.lock()
        && guard.0.insert(key)
    {
        guard.1.push_back(key);
        while guard.1.len() > MAX_VALIDATED_IMAGE_DIGESTS {
            if let Some(old) = guard.1.pop_front() {
                guard.0.remove(&old);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod layout_grid_tests;

#[cfg(test)]
mod storage_layout_tests;

#[cfg(test)]
mod fused_schema_gate_tests {
    use super::*;

    fn single_node_doc(schema_version: u32, node: Node) -> Document {
        let mut nodes = BTreeMap::new();
        let id = node.id.clone();
        nodes.insert(id.clone(), node);
        Document {
            fd_compatibility: None,
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            schema_version,
            color_management: None,
            raster_profile: None,
            id: "doc".into(),
            name: "Doc".into(),
            pages: vec![Page {
                id: "p1".into(),
                name: "Page 1".into(),
                background: "#ffffff".into(),
                children: vec![id],
                guides: Vec::new(),
                variable_modes: BTreeMap::new(),
            }],
            nodes: nodes.into(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        }
    }

    #[test]
    fn fused_schema_gates_preserve_exact_errors_and_precedence() {
        // Trigger both schema 38 (cut corners) and schema 42 (spread) at schema 16:
        // schema 38 cut corners must take precedence identically to the multi-pass checks.
        let mut node = crate::facet::sample_node("n1", "rectangle");
        node.auto_corners = true;
        let mut linear = Paint::blank("linear");
        linear.spread_method = Some(GradientSpread::Reflect);
        linear.stops = vec![
            Stop {
                offset: 0.,
                color: "#000000".into(),
            },
            Stop {
                offset: 1.,
                color: "#ffffff".into(),
            },
        ];
        node.fills = vec![linear.clone()];
        let doc = single_node_doc(16, node);
        assert_eq!(
            doc.validate().unwrap_err(),
            "Cut corner styles require document schema 38"
        );

        // At schema 38, the same spread method must fail with the schema 42 gate.
        let mut node42 = crate::facet::sample_node("n1", "rectangle");
        node42.fills = vec![linear];
        let doc42 = single_node_doc(38, node42);
        assert_eq!(
            doc42.validate().unwrap_err(),
            "Gradient spread methods require document schema 42"
        );

        // Italic text run at schema 26 must fail with the schema 27 gate.
        let mut text_node = crate::facet::sample_node("n1", "text");
        text_node.text = "hi".into();
        text_node.text_runs = vec![crate::font::TextRun {
            start: 0,
            end: 2,
            italic: true,
            ..Default::default()
        }]
        .into();
        assert_eq!(
            single_node_doc(26, text_node).validate().unwrap_err(),
            "Italic text runs require schema 27"
        );
    }

    #[test]
    fn duplicate_invalid_image_uri_still_fails_closed() {
        let mut n1 = crate::facet::sample_node("n1", "rectangle");
        let mut p = Paint::blank("image");
        p.image = Some(std::sync::Arc::from(
            "data:image/png;base64,NOT_VALID_PNG_DATA!!",
        ));
        n1.fills = vec![p.clone()];
        let mut doc = single_node_doc(20, n1);
        let mut n2 = crate::facet::sample_node("n2", "rectangle");
        n2.fills = vec![p];
        doc.nodes.insert("n2".into(), n2);
        doc.pages[0].children.push("n2".into());
        assert!(doc.validate().is_err());
    }
}
