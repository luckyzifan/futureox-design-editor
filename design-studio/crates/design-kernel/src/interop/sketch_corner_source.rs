//! Native Sketch point encoding for editable per-point corner sources.
use super::sketch_export::{sequential_contour, shape_path_curve_points};
use super::Result;
use crate::scene::{Network, Node};
use crate::vector_geometry::CornerSource;
use serde_json::json;

pub(super) fn attach_native_corner_points(
    node: &mut Node,
    source: &CornerSource,
    rendered_network: &Network,
) -> Result<()> {
    let [sx, sy] = source.scale;
    let mut authored = source.network.clone();
    for vertex in &mut authored.vertices {
        vertex.x *= sx;
        vertex.y *= sy;
    }
    for edge in &mut authored.edges {
        for handle in [&mut edge.c1, &mut edge.c2].into_iter().flatten() {
            handle.x *= sx;
            handle.y *= sy;
        }
    }
    let radius_scale = if (sx - sy).abs() <= 1e-9 * sx.max(sy) {
        sx
    } else {
        sx.min(sy)
    };
    let radii: Vec<f64> = source
        .radii
        .iter()
        .map(|radius| radius * radius_scale)
        .collect();
    if !sequential_contour(&authored, true) {
        return Ok(());
    }
    let mut lossy = Vec::new();
    let points = shape_path_curve_points(
        &authored,
        node.width,
        node.height,
        true,
        &radii,
        &mut lossy,
    )?;
    if let (Ok(raw_points), Ok(sig)) = (
        serde_json::to_string(&points),
        serde_json::to_string(rendered_network),
    ) {
        node.bindings.insert(
            crate::sketch_keys::POINT_CORNER_RADII.into(),
            serde_json::to_string(&radii).unwrap_or_default(),
        );
        node.bindings.insert(
            "sketchSourceRoundedPath".into(),
            json!({"points": raw_points, "network": sig}).to_string(),
        );
    }
    Ok(())
}
