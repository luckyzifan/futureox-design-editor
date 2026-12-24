//! Sketch custom document thumbnail (`Set as Thumbnail`) export.
//!
//! The authored thumbnail frame is rendered only when it was explicitly chosen;
//! failure is non-fatal so compatibility export remains unchanged otherwise.

use crate::scene::{Document, Page};

pub(super) const DOCUMENT_SETTINGS_KEY: &str = concat!("sketch", "DocumentSettings");
pub(super) const THUMBNAIL_KEY: &str = "thumbnailNodeId";

pub(super) fn is_private_key(key: &str) -> bool {
    key == DOCUMENT_SETTINGS_KEY || key == THUMBNAIL_KEY
}

/// Render an explicitly authored Set as Thumbnail frame as the archive's
/// `previews/preview.png`.
pub(super) fn sketch_thumbnail_preview(doc: &Document) -> Option<Vec<u8>> {
    let raw = doc
        .design_system
        .as_ref()?
        .sketch_containers
        .get(THUMBNAIL_KEY)?
        .as_str()?;
    let node = doc.nodes.get(raw)?;
    if node.kind != "frame"
        || node.instance_origin.is_some()
        || !(node.width > 0.0 && node.height > 0.0)
        || !node.transform.0.iter().all(|value| value.is_finite())
    {
        return None;
    }
    fn find_chain(doc: &Document, page: &Page, target: &str) -> Option<Vec<String>> {
        fn visit(doc: &Document, id: &str, target: &str, trail: &mut Vec<String>) -> bool {
            trail.push(id.to_string());
            if id == target {
                return true;
            }
            if let Some(node) = doc.nodes.get(id) {
                for child in &node.children {
                    if visit(doc, child, target, trail) {
                        return true;
                    }
                }
            }
            trail.pop();
            false
        }
        let mut trail = Vec::new();
        for id in &page.children {
            if visit(doc, id, target, &mut trail) {
                return Some(trail);
            }
        }
        None
    }
    let (page, chain) = doc
        .pages
        .iter()
        .find_map(|page| find_chain(doc, page, raw).map(|chain| (page, chain)))?;
    let mut world = crate::math::Transform::default();
    for id in &chain {
        let current = doc.nodes.get(id)?;
        if !current.transform.0.iter().all(|value| value.is_finite()) {
            return None;
        }
        world = world.concat(current.transform);
    }
    let corners = [
        (0.0, 0.0),
        (node.width, 0.0),
        (node.width, node.height),
        (0.0, node.height),
    ]
    .map(|(x, y)| world.point(crate::math::Point::new(x, y)));
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for point in corners {
        if !point.x.is_finite() || !point.y.is_finite() {
            return None;
        }
        min_x = min_x.min(point.x);
        min_y = min_y.min(point.y);
        max_x = max_x.max(point.x);
        max_y = max_y.max(point.y);
    }
    let width = max_x - min_x;
    let height = max_y - min_y;
    if !(width > 0.0 && height > 0.0) {
        return None;
    }
    let scale = (512.0 / width.max(height)).clamp(0.05, 1.0);
    let request = crate::export::RegionRequest {
        page_id: page.id.clone(),
        bounds: crate::export::ExportBounds {
            x: min_x,
            y: min_y,
            width,
            height,
        },
        scale,
        node_ids: Some(vec![raw.to_string()]),
        raster_profile: doc.raster_profile,
        color_output: None,
    };
    let json = serde_json::to_string(doc).ok()?;
    let mut engine = crate::renderer::Engine::new();
    engine.load_document(&json).ok()?;
    engine.render_region_png(&request).ok()
}
