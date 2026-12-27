use super::{
    BoundsCache, DirtyRegion, Document, Fonts, Node, ParentView, Transform, add_paint_rect,
    cached_subtree_bounds, subtree_retemplates, union_box,
};

const ANCESTOR_CHAIN_INLINE: usize = 64;

/// Leaf-to-root ancestor IDs, kept inline for ordinary document depths and
/// moved to a Vec only beyond `ANCESTOR_CHAIN_INLINE`.
struct AncestorChain<'a> {
    inline: [&'a str; ANCESTOR_CHAIN_INLINE],
    len: usize,
    overflow: Vec<&'a str>,
}

impl<'a> AncestorChain<'a> {
    fn new() -> Self {
        Self {
            inline: [""; ANCESTOR_CHAIN_INLINE],
            len: 0,
            overflow: Vec::new(),
        }
    }

    fn push(&mut self, id: &'a str) {
        if self.overflow.is_empty() {
            if self.len < ANCESTOR_CHAIN_INLINE {
                self.inline[self.len] = id;
                self.len += 1;
                return;
            }
            self.overflow.reserve(ANCESTOR_CHAIN_INLINE + 1);
            self.overflow.extend_from_slice(&self.inline[..self.len]);
        }
        self.overflow.push(id);
    }

    fn as_slice(&self) -> &[&'a str] {
        if self.overflow.is_empty() {
            &self.inline[..self.len]
        } else {
            &self.overflow
        }
    }
}

fn ancestor_chain<'a>(
    doc: &'a Document,
    parents: ParentView<'a>,
    id: &'a str,
) -> Option<AncestorChain<'a>> {
    let mut chain = AncestorChain::new();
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
    Some(chain)
}

fn world_matrix_from_chain(doc: &Document, chain: &[&str]) -> Transform {
    let mut matrix = Transform::default();
    for id in chain.iter().rev() {
        matrix = matrix.concat(doc.nodes[*id].transform);
    }
    matrix
}

fn world_matrix(doc: &Document, parents: ParentView<'_>, id: &str) -> Option<Transform> {
    let chain = ancestor_chain(doc, parents, id)?;
    Some(world_matrix_from_chain(doc, chain.as_slice()))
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

/// A passive blur samples a halo but writes only inside its own mask.
/// Preserve the original path, stroke allowance and antialias padding.
/// Compilation and the downstream reader walk still see the real effects.
pub(super) fn leaf_write(
    doc: &Document,
    parents: ParentView<'_>,
    id: &str,
    fonts: Option<&Fonts>,
) -> Option<[f64; 4]> {
    let mut shape = doc.nodes.get(id)?.clone();
    shape.effects.clear();
    super::subtree_bounds_node_observed(
        doc,
        id,
        super::parent_transform(doc, parents, id)?,
        fonts,
        false,
        false,
        &mut |_, _| true,
        Some(&shape),
        None,
    )
}

/// Only a single, unchanged Sketch blur leaf can seed both revisions.
/// No sibling is allowed to use the reduced bounds as a read footprint.
pub(super) fn pose_writes(
    before: &Document,
    after: &Document,
    before_map: ParentView<'_>,
    after_map: ParentView<'_>,
    id: &str,
    fonts: Option<&Fonts>,
) -> Option<[[f64; 4]; 2]> {
    let old = before.nodes.get(id)?;
    let effect = old.backdrop_effect()?;
    if !matches!(old.kind.as_str(), "rectangle" | "ellipse" | "vector")
        || old.blend != "normal"
        || old.clip
        || old.spatial.is_some()
        || old.boolean_operation.is_some()
        || old.effects.iter().filter(|e| e.visible).count() != 1
        || effect.kind != "background-blur"
        || !effect.sketch_backdrop
        || effect.gradient_blur.is_some()
        || effect.glass.is_some()
    {
        return None;
    }
    let new = after.nodes.get(id)?;
    let mut expected = old.clone();
    expected.transform = new.transform;
    if old.transform == new.transform || &expected != new {
        return None;
    }
    Some([
        leaf_write(before, before_map, id, fonts)?,
        leaf_write(after, after_map, id, fonts)?,
    ])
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
    parents: ParentView<'_>,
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
    let chain = ancestor_chain(doc, parents, id);
    let Some(hits) = affected_outputs(doc, node, output, seeds, || match &chain {
        Some(chain) => Some(world_matrix_from_chain(doc, chain.as_slice())),
        None => world_matrix(doc, parents, id),
    }) else {
        return false;
    };
    let Some(chain) = chain else {
        return false;
    };
    for hit in hits {
        add_paint_rect(region, hit);
        region.world_bounds = region.world_bounds.map(|mut bounds| {
            union_box(&mut bounds, hit);
            bounds
        });
    }
    for parent in chain.as_slice().iter().skip(1).copied() {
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
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference_world_matrix(
        doc: &Document,
        parents: ParentView<'_>,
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

    fn rich_transform(index: usize) -> Transform {
        let i = index as f64;
        Transform([
            1. + i * 0.013,
            0.02 - i * 0.0011,
            -0.015 + i * 0.0007,
            0.97 - i * 0.0009,
            12.5 + i * 0.375,
            -7.25 - i * 1.125,
        ])
    }

    fn deep_document(depth: usize) -> Document {
        let mut nodes = serde_json::Map::new();
        for index in 0..=depth {
            let id = format!("n{index}");
            let children = (index < depth)
                .then(|| vec![format!("n{}", index + 1)])
                .unwrap_or_default();
            nodes.insert(
                id.clone(),
                serde_json::json!({
                    "id": id,
                    "kind": "frame",
                    "width": 100.,
                    "height": 100.,
                    "transform": rich_transform(index).0,
                    "children": children,
                }),
            );
        }
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 2,
            "id": "deep",
            "name": "deep",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n0"]}],
            "nodes": nodes,
        }))
        .unwrap()
    }

    fn assert_bits_equal(actual: Option<Transform>, expected: Option<Transform>, label: &str) {
        assert_eq!(actual.is_some(), expected.is_some(), "{label}");
        if let (Some(actual), Some(expected)) = (actual, expected) {
            assert_eq!(
                actual.0.map(f64::to_bits),
                expected.0.map(f64::to_bits),
                "{label}: {actual:?} != {expected:?}"
            );
        }
    }

    #[test]
    fn world_matrix_matches_reference_through_stack_and_vec_fallback_depths() {
        for depth in [
            0,
            1,
            31,
            ANCESTOR_CHAIN_INLINE - 1,
            ANCESTOR_CHAIN_INLINE,
            ANCESTOR_CHAIN_INLINE + 1,
            97,
            160,
        ] {
            let doc = deep_document(depth);
            let parents = super::super::parent_map(&doc);
            let parents_view = ParentView::Single(&parents);
            let leaf = format!("n{depth}");
            let expected = reference_world_matrix(&doc, parents_view, &leaf);
            let actual = world_matrix(&doc, parents_view, &leaf);
            assert_bits_equal(actual, expected, &format!("depth {depth}"));

            let chain = ancestor_chain(&doc, parents_view, &leaf).unwrap();
            assert_eq!(chain.as_slice().len(), depth + 1, "chain depth {depth}");
            assert_eq!(chain.as_slice()[0], leaf.as_str());
            assert_eq!(chain.as_slice()[depth], "n0");
            let from_chain = world_matrix_from_chain(&doc, chain.as_slice());
            assert_eq!(
                from_chain.0.map(f64::to_bits),
                actual.unwrap().0.map(f64::to_bits),
                "chain matrix depth {depth}"
            );
        }
    }

    #[test]
    fn world_matrix_missing_dangling_and_cyclic_parents_match_reference() {
        let doc = deep_document(2);
        let parents = super::super::parent_map(&doc);
        let parents_view = ParentView::Single(&parents);
        assert_bits_equal(
            world_matrix(&doc, parents_view, "absent"),
            reference_world_matrix(&doc, parents_view, "absent"),
            "missing node",
        );

        for (case, edge) in [("dangling", "ghost"), ("cycle", "n2")] {
            let mut parents = super::super::parent_map(&doc);
            parents.insert("n0", edge);
            let parents_view = ParentView::Single(&parents);
            let expected = reference_world_matrix(&doc, parents_view, "n2");
            let actual = world_matrix(&doc, parents_view, "n2");
            assert_bits_equal(actual, expected, case);
            assert!(actual.is_some(), "{case}");
        }
    }
}
