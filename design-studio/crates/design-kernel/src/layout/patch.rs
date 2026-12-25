use super::Layout;
use crate::scene::{DocumentNodes, Node};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_runs: Option<Vec<crate::font::TextRun>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_style: Option<Box<crate::font::TextStyle>>,
    pub transform: crate::math::Transform,
    pub width: f64,
    pub height: f64,
    pub network: Option<std::sync::Arc<crate::scene::Network>>,
    pub vector_geometry: Option<std::sync::Arc<crate::vector_geometry::VectorGeometry>>,
    pub sizing: Option<super::Sizing>,
    pub constraints: Option<super::Constraints>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radii: Option<[f64; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corner_radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strokes: Option<Vec<crate::scene::Stroke>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_weights: Option<Box<[f64; 4]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effects: Option<Vec<crate::scene::Effect>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout: Option<Box<Layout>>,
}

pub(super) fn build(before: &Node, after: &Node) -> Patch {
    Patch {
        text_runs: (before.text_runs != after.text_runs).then(|| after.text_runs.to_vec()),
        font_size: (before.font_size != after.font_size).then_some(after.font_size),
        text_style: if before.text_style != after.text_style {
            after.text_style.clone()
        } else {
            None
        },
        transform: after.transform,
        width: after.width,
        height: after.height,
        network: after.network.clone(),
        vector_geometry: after.vector_geometry.clone(),
        sizing: after.sizing.clone(),
        constraints: after.constraints.clone(),
        radii: (before.radii != after.radii).then_some(after.radii),
        corner_radius: (before.corner_radius != after.corner_radius).then_some(after.corner_radius),
        strokes: (before.strokes != after.strokes).then(|| after.strokes.clone()),
        stroke_weights: if before.stroke_weights != after.stroke_weights {
            after.stroke_weights.clone()
        } else {
            None
        },
        effects: (before.effects != after.effects).then(|| after.effects.clone()),
        layout: if before.layout != after.layout {
            after.layout.clone()
        } else {
            None
        },
    }
}

pub(super) fn build_changes<'a>(
    before: &DocumentNodes,
    after: &'a DocumentNodes,
) -> BTreeMap<&'a String, Patch> {
    let mut patches = BTreeMap::new();
    for (id, n) in after {
        if after.ptr_eq_node(before, id) {
            continue;
        }
        let prev = &before[id];
        if prev != n {
            patches.insert(id, build(prev, n));
        }
    }
    patches
}
