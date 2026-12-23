use super::{
    BTreeMap, BoundsCache, DirtyRegion, Document, Fonts, Node, Transform, add_paint_rect,
    cached_subtree_bounds, subtree_retemplates, union_box,
};

fn world_matrix(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    id: &str,
) -> Option<Transform> {
    let mut chain = Vec::new();
    let mut cursor = id;
    for _ in 0..doc.nodes.len().saturating_add(1) {
        if !doc.nodes.contains_key(cursor) {
            return None;
        }
        chain.push(cursor);
        match parents.get(cursor).copied() {
            Some(parent) if doc.nodes.contains_key(parent) => cursor = parent,
            _ => break,
        }
    }
    let mut matrix = Transform::default();
    for id in chain.into_iter().rev() {
        matrix = matrix.concat(doc.nodes[id].transform);
    }
    Some(matrix)
}

/// Conservative node effect support including rotated shadow-spread miters
/// and rotated Sketch progressive backdrop capture reach.
pub(super) fn effect_reach(doc: &Document, node: &Node, matrix: Transform) -> f64 {
    let scale = matrix.max_scale();
    let mut reach = node.effect_outset(scale)
        + crate::sketch_shadow_optics::rotated_spread_extra_outset(node, matrix, scale);
    if let Some((fx, rotated)) = node.backdrop_effect().and_then(|fx| {
        crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, node, fx, matrix)
            .map(|rotated| (fx, rotated))
    }) {
        reach = reach.max(rotated.world_outset(fx));
    }
    reach
}

fn intersect_corners(a: [f64; 4], b: [f64; 4]) -> Option<[f64; 4]> {
    let hit = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    if hit[0] < hit[2] && hit[1] < hit[3] && hit.iter().all(|v| v.is_finite()) {
        Some(hit)
    } else {
        None
    }
}

/// A single static leaf reads a finite neighborhood. Containers own a
/// composited subtree. With several readers, an already visited reader can be
/// reached again through a later one. Propagate their complete footprints so
/// one activation per reader remains conservative regardless of walk order.
pub(super) fn affected_outputs(
    doc: &Document,
    node: &Node,
    output: [f64; 4],
    seeds: Option<&[[f64; 4]]>,
    world: impl FnOnce() -> Option<Transform>,
) -> Option<Vec<[f64; 4]>> {
    let Some(rects) = seeds.filter(|_| {
        node.children.is_empty()
            && matches!(node.kind.as_str(), "rectangle" | "ellipse" | "vector")
            && !node.mask
            && node.boolean_operation.is_none()
    }) else {
        return Some(vec![output]);
    };
    let matrix = world()?;
    let scale = matrix.max_scale();
    if !scale.is_finite() || scale < 0. {
        return None;
    }
    let reach = effect_reach(doc, node, matrix);
    if !reach.is_finite() || reach < 0. {
        return None;
    }
    let mut hits = Vec::new();
    for rect in rects {
        let expanded = [
            rect[0] - reach,
            rect[1] - reach,
            rect[0] + rect[2] + reach,
            rect[1] + rect[3] + reach,
        ];
        if let Some(hit) = intersect_corners(expanded, output) {
            hits.push(hit);
        }
    }
    (!hits.is_empty()).then_some(hits)
}

pub(super) fn paint_backdrop_read(
    doc: &Document,
    parents: &BTreeMap<&str, &str>,
    id: &str,
    output: [f64; 4],
    region: &mut DirtyRegion,
    fonts: Option<&Fonts>,
    cache: &mut BoundsCache,
    seeds: Option<&[[f64; 4]]>,
) -> bool {
    let Some(node) = doc.nodes.get(id) else {
        return false;
    };
    let Some(hits) = affected_outputs(doc, node, output, seeds, || world_matrix(doc, parents, id)) else {
        return false;
    };
    for hit in hits {
        add_paint_rect(region, hit);
        region.world_bounds = region.world_bounds.map(|mut bounds| {
            union_box(&mut bounds, hit);
            bounds
        });
    }
    let mut cursor = id;
    while let Some(parent) = parents.get(cursor).copied() {
        let Some(parent_node) = doc.nodes.get(parent) else {
            break;
        };
        if subtree_retemplates(parent_node) || doc.mask_child(parent_node).is_some() {
            let Some(bounds) = cached_subtree_bounds(doc, parents, parent, fonts, cache) else {
                return false;
            };
            add_paint_rect(region, bounds);
            region.world_bounds = region.world_bounds.map(|mut union| {
                union_box(&mut union, bounds);
                union
            });
        }
        cursor = parent;
    }
    true
}
