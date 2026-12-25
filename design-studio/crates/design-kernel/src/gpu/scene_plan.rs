//! Platform-independent topology and effect dependencies for a compiled scene.
//! The browser binds these logical IDs to its immutable nodes and GPU owners.
use super::{GpuNode, GpuScene};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScenePlan {
    pub version: u32,
    pub nodes: Vec<String>,
    pub roots: Vec<String>,
    pub parents: Vec<(String, String)>,
    pub root_for: Vec<(String, String)>,
    pub unknown_effect_subtrees: Vec<String>,
    /// Node ID, fill/stroke/replay discriminator, paint index. No image copies.
    pub image_uses: Vec<(String, u8, usize)>,
    /// replay, filters, ordinary prefix filter, backdrop prefix filter.
    pub features: u8,
    /// Parent ID and one opaque solid colour shared by every contributing leaf.
    /// GPU adapters still certify the actual uploaded four-sample programs.
    pub opaque_solid_groups: Vec<(String, String)>,
    /// Consecutive opaque runs, in original painter order; no sorting by color.
    pub opaque_solid_runs: Vec<(String, usize, usize, String)>,
    /// Parents whose immediate leaves use bounded normal solid/gradient paints.
    /// This proves finite intermediate colours for segmented opaque replacement;
    /// actual coverage programs and resources are still checked by the GPU owner.
    pub bounded_paint_groups: Vec<String>,
    /// A subtree can execute each correlated sample independently only when
    /// no descendant consumes a mask, clip, effect or pass-through backdrop.
    pub sample_independent_nodes: Vec<String>,
    /// The same validated postorder also builds recursive resource identities.
    /// It is native preparation state, not another browser-side graph.
    #[serde(skip)]
    pub(crate) source_order: Result<Vec<String>, String>,
}
#[derive(Deserialize)]
struct PaintInput {
    #[serde(default)]
    kind: String,
    image: Option<String>,
    #[serde(default)]
    color: String,
    #[serde(default)]
    visible: bool,
    #[serde(default)]
    opacity: f64,
    #[serde(default)]
    blend: String,
    #[serde(default)]
    stops: Vec<StopInput>,
}
#[derive(Deserialize)]
struct StopInput {
    color: String,
    offset: f64,
}
#[derive(Deserialize)]
struct StrokeInput {
    paint: PaintInput,
}
#[derive(Deserialize)]
struct ReplayInput {}
#[derive(Deserialize)]
struct EffectInput {
    kind: String,
    #[serde(default)]
    visible: bool,
    radius: Option<f64>,
    glass: Option<serde::de::IgnoredAny>,
}
struct EffectPlan<'a> {
    kind: &'a str,
    visible: bool,
    radius: f64,
    glass: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeInput {
    #[serde(default)]
    children: Vec<String>,
    #[serde(default = "identity")]
    matrix: [f64; 6],
    #[serde(default)]
    effects: Vec<EffectInput>,
    #[serde(default)]
    fills: Vec<PaintInput>,
    #[serde(default)]
    strokes: Vec<StrokeInput>,
    texture_replay: Option<ReplayInput>,
    #[serde(default)]
    opacity: f64,
    #[serde(default)]
    blend: String,
    #[serde(default)]
    clip: bool,
    #[serde(default)]
    mask: bool,
    mask_id: Option<String>,
    #[serde(default)]
    passthrough: bool,
    fill: Option<PathInput>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PathInput {
    sample_count: Option<u32>,
    area: Option<serde::de::IgnoredAny>,
}
fn identity() -> [f64; 6] {
    [1., 0., 0., 1., 0., 0.]
}
struct NodePlan<'a> {
    children: &'a [String],
    matrix: [f64; 6],
    effects: Vec<EffectPlan<'a>>,
    replay: bool,
    images: Vec<(u8, usize)>,
    opaque_solid: Option<&'a str>,
    sample_independent: bool,
    bounded_paint: bool,
}
fn opaque_hex(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}
fn bounded_paint<'a>(
    kind: &str,
    color: &str,
    opacity: f64,
    blend: &str,
    stops: impl Iterator<Item = (&'a str, f64)>,
) -> bool {
    matches!(kind, "solid" | "linear" | "radial" | "angular" | "diamond")
        && opaque_hex(color)
        && (0.0..=1.0).contains(&opacity)
        && blend == "normal"
        && stops
            .into_iter()
            .all(|(color, offset)| opaque_hex(color) && (0.0..=1.0).contains(&offset))
}

/// Neutral node facts shared by compiled and JSON-adapter scenes so the plan
/// predicates have one implementation.
struct NodeFacts<'a> {
    children_empty: bool,
    clip: bool,
    mask: bool,
    mask_id_empty: bool,
    passthrough: bool,
    strokes_empty: bool,
    effects_hidden: bool,
    texture_replay: bool,
    opacity: f64,
    blend: &'a str,
    fill_sampled: bool,
    bounded_fills: bool,
    opaque_solid_fill: Option<&'a str>,
}

impl<'a> NodeFacts<'a> {
    fn bounded_paint(&self) -> bool {
        self.children_empty
            && !self.clip
            && !self.mask
            && self.mask_id_empty
            && !self.passthrough
            && self.strokes_empty
            && self.effects_hidden
            && !self.texture_replay
            && (0.0..=1.0).contains(&self.opacity)
            && self.blend == "normal"
            && self.fill_sampled
            && self.bounded_fills
    }

    fn sample_independent(&self) -> bool {
        !self.passthrough && !self.mask && self.mask_id_empty && !self.clip && self.effects_hidden
    }

    fn opaque_solid(&self) -> Option<&'a str> {
        if self.opacity == 1.
            && self.blend == "normal"
            && !self.clip
            && !self.mask
            && !self.passthrough
            && self.children_empty
            && self.strokes_empty
            && self.effects_hidden
            && !self.texture_replay
            && self.fill_sampled
        {
            self.opaque_solid_fill
        } else {
            None
        }
    }
}

fn gpu_node_facts(n: &GpuNode) -> NodeFacts<'_> {
    let bounded_fills = n.fills.len() <= 64
        && n.fills.iter().all(|p| {
            bounded_paint(
                &p.kind,
                &p.color,
                p.opacity,
                &p.blend,
                p.stops.iter().map(|s| (s.color.as_str(), s.offset)),
            )
        });
    let opaque_solid_fill = if n.fills.len() == 1
        && n.fills[0].visible
        && n.fills[0].kind == "solid"
        && n.fills[0].blend == "normal"
        && n.fills[0].opacity == 1.
        && opaque_hex(&n.fills[0].color)
    {
        Some(n.fills[0].color.as_str())
    } else {
        None
    };
    NodeFacts {
        children_empty: n.children.is_empty(),
        clip: n.clip,
        mask: n.mask,
        mask_id_empty: n.mask_id.as_ref().is_none_or(String::is_empty),
        passthrough: n.passthrough,
        strokes_empty: n.strokes.is_empty(),
        effects_hidden: n.effects.iter().all(|e| !e.visible),
        texture_replay: n.texture_replay.is_some(),
        opacity: n.opacity,
        blend: &n.blend,
        fill_sampled: n.fill.sample_count == Some(4) && n.fill.area.is_some(),
        bounded_fills,
        opaque_solid_fill,
    }
}

fn input_node_facts(n: &NodeInput) -> NodeFacts<'_> {
    let bounded_fills = n.fills.len() <= 64
        && n.fills.iter().all(|p| {
            bounded_paint(
                &p.kind,
                &p.color,
                p.opacity,
                &p.blend,
                p.stops.iter().map(|s| (s.color.as_str(), s.offset)),
            )
        });
    let opaque_solid_fill = if n.fills.len() == 1
        && n.fills[0].visible
        && n.fills[0].kind == "solid"
        && n.fills[0].blend == "normal"
        && n.fills[0].opacity == 1.
        && opaque_hex(&n.fills[0].color)
    {
        Some(n.fills[0].color.as_str())
    } else {
        None
    };
    NodeFacts {
        children_empty: n.children.is_empty(),
        clip: n.clip,
        mask: n.mask,
        mask_id_empty: n.mask_id.as_ref().is_none_or(String::is_empty),
        passthrough: n.passthrough,
        strokes_empty: n.strokes.is_empty(),
        effects_hidden: n.effects.iter().all(|e| !e.visible),
        texture_replay: n.texture_replay.is_some(),
        opacity: n.opacity,
        blend: &n.blend,
        fill_sampled: n
            .fill
            .as_ref()
            .is_some_and(|p| p.sample_count == Some(4) && p.area.is_some()),
        bounded_fills,
        opaque_solid_fill,
    }
}
fn canonical_u32(id: &str) -> Option<u32> {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 10 || (bytes.len() > 1 && bytes[0] == b'0') {
        return None;
    }
    let mut acc = 0u64;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc * 10 + u64::from(b - b'0');
    }
    (acc < u64::from(u32::MAX)).then_some(acc as u32)
}
fn images<'a>(
    fills: impl Iterator<Item = (&'a str, Option<&'a str>)>,
    strokes: impl Iterator<Item = (&'a str, Option<&'a str>)>,
) -> Vec<(u8, usize)> {
    let mut uses = Vec::new();
    for (i, (paint, image)) in fills.enumerate() {
        if paint == "image" && image.is_some_and(|s| !s.is_empty()) {
            uses.push((0, i));
        }
    }
    for (i, (paint, image)) in strokes.enumerate() {
        if paint == "image" && image.is_some_and(|s| !s.is_empty()) {
            uses.push((1, i));
        }
    }
    // Existing residency only loads authored fills/strokes. Replay is bound by
    // its own material owner; retain this distinction in the shared plan.
    uses
}

/// A leaf-only page maps each distinct root to itself, including roots
/// culled from this viewport. Keep wire order lexical and painter order intact.
fn leaf_root_pairs(roots: &[String]) -> Vec<(String, String)> {
    let pair = |name: &String| (name.clone(), name.clone());
    if roots.windows(2).all(|w| w[0] < w[1]) {
        return roots.iter().map(pair).collect();
    }
    let mut sorted: Vec<_> = roots.iter().collect();
    sorted.sort_unstable();
    sorted.dedup();
    sorted.into_iter().map(pair).collect()
}

fn build(roots: &[String], nodes: BTreeMap<&str, NodePlan<'_>>) -> ScenePlan {
    let n = nodes.len();
    let mut ids: Vec<&str> = Vec::with_capacity(n);
    let mut plans: Vec<NodePlan<'_>> = Vec::with_capacity(n);
    let mut id_to_idx = std::collections::HashMap::<&str, usize, foldhash::quality::RandomState>::with_capacity_and_hasher(
        n,
        foldhash::quality::RandomState::default(),
    );
    for (idx, (id, plan)) in nodes.into_iter().enumerate() {
        ids.push(id);
        plans.push(plan);
        id_to_idx.insert(id, idx);
    }

    let source_order_idx: Result<Vec<usize>, String> = (|| {
        // The postorder is fixed by the sorted root list and each node's own
        // child order; dense u32/usize state array avoids BTreeMap/HashMap
        // string lookups and hoists the DFS stack outside the root loop.
        let mut states = vec![0u8; n];
        let mut order = Vec::with_capacity(n);
        let mut stack = Vec::<(usize, bool)>::new();
        for root_idx in 0..n {
            if states[root_idx] == 2 {
                continue;
            }
            stack.push((root_idx, false));
            while let Some((idx, exit)) = stack.pop() {
                if exit {
                    states[idx] = 2;
                    order.push(idx);
                    continue;
                }
                match states[idx] {
                    2 => continue,
                    1 => return Err("Cyclic compiled scene".to_owned()),
                    _ => {}
                }
                states[idx] = 1;
                stack.push((idx, true));
                for child in plans[idx].children.iter().rev() {
                    if let Some(&child_idx) = id_to_idx.get(child.as_str()) {
                        stack.push((child_idx, false));
                    }
                }
            }
        }
        Ok(order)
    })();

    let mut sample_independent_nodes = Vec::new();
    if let Ok(order) = &source_order_idx {
        let mut independent = vec![false; n];
        for &idx in order {
            let node = &plans[idx];
            if node.sample_independent
                && node
                    .children
                    .iter()
                    .all(|cid| id_to_idx.get(cid.as_str()).is_none_or(|&c| independent[c]))
            {
                independent[idx] = true;
            }
        }
        // `ids` is already lexicographically sorted, matching `BTreeSet<String>` order.
        for (idx, &is_ind) in independent.iter().enumerate() {
            if is_ind {
                sample_independent_nodes.push(ids[idx].to_owned());
            }
        }
    }
    let source_order =
        source_order_idx.map(|order| order.into_iter().map(|idx| ids[idx].to_owned()).collect());

    let mut parents = BTreeMap::new();
    let mut features = 0;
    let mut unknown = BTreeSet::new();
    let mut uses = Vec::new();
    let mut keyed_order: Vec<(Option<u32>, usize)> = ids
        .iter()
        .enumerate()
        .map(|(idx, &id)| (canonical_u32(id), idx))
        .collect();
    keyed_order.sort_unstable_by(|&(num_a, a), &(num_b, b)| match (num_a, num_b) {
        (Some(na), Some(nb)) => na.cmp(&nb),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => ids[a].cmp(ids[b]),
    });
    let mut ordered_nodes = Vec::with_capacity(n);
    for (_, idx) in keyed_order {
        let id = ids[idx];
        ordered_nodes.push(id.to_owned());
        let node = &plans[idx];
        for child in node.children {
            parents.insert(child.clone(), id.to_owned());
        }
        features |= u8::from(node.replay);
        for &(kind, index) in &node.images {
            uses.push((id.to_owned(), kind, index));
        }
        let [a, b, c, d, _, _] = node.matrix;
        let s = a * a + b * b + c * c + d * d;
        let det = a * d - b * c;
        let scale = ((s + (s * s - 4. * det * det).max(0.).sqrt()) / 2.).sqrt();
        for e in node.effects.iter().filter(|e| e.visible) {
            if matches!(
                e.kind,
                "blur"
                    | "gaussian-blur"
                    | "motion-blur"
                    | "zoom-blur"
                    | "shadow"
                    | "inner-shadow"
                    | "background-blur"
                    | "glass"
            ) {
                features |= 2;
            }
            if !matches!(
                e.kind,
                "shadow"
                    | "inner-shadow"
                    | "blur"
                    | "gaussian-blur"
                    | "motion-blur"
                    | "zoom-blur"
                    | "color-controls"
                    | "background-blur"
                    | "glass"
                    | "noise"
                    | "texture"
                    | "shader"
            ) {
                unknown.insert(id.to_owned());
            }
            let radius = if e.kind == "glass" && e.glass && !e.radius.is_nan() {
                e.radius.max(1.)
            } else {
                e.radius
            } * scale;
            if (32. ..=2048.).contains(&radius) {
                if matches!(e.kind, "blur" | "shadow" | "glass") {
                    features |= 4;
                }
                if e.kind == "background-blur" {
                    features |= 8;
                }
            }
        }
    }
    // With no edges, there can be no inherited root, even for a sparse
    // scene. Avoid two tree traversals and an index lookup for every root.
    let root_for = if plans.iter().all(|node| node.children.is_empty()) {
        leaf_root_pairs(roots)
    } else {
        let mut root_for = BTreeMap::new();
        let mut root_stack: Vec<&str> = Vec::new();
        for root in roots {
            root_stack.push(root.as_str());
            while let Some(id) = root_stack.pop() {
                if root_for.contains_key(id) {
                    continue;
                }
                root_for.insert(id.to_owned(), root.clone());
                if let Some(&idx) = id_to_idx.get(id) {
                    root_stack.extend(plans[idx].children.iter().map(String::as_str));
                }
            }
        }
        root_for.into_iter().collect()
    };
    let mut propagated = unknown.clone();
    for id in unknown {
        let mut next = parents.get(&id);
        while let Some(parent) = next {
            if !propagated.insert(parent.clone()) {
                break;
            }
            next = parents.get(parent);
        }
    }
    let mut opaque_solid_groups = Vec::new();
    let mut opaque_solid_runs = Vec::new();
    let mut bounded_paint_groups = Vec::new();
    for idx in 0..n {
        let parent = &plans[idx];
        if parent.children.is_empty() {
            continue;
        }
        let id = ids[idx];
        if parent.children.iter().all(|cid| {
            id_to_idx
                .get(cid.as_str())
                .is_some_and(|&c| plans[c].bounded_paint)
        }) {
            bounded_paint_groups.push(id.to_owned());
        }
        if parent.children.len() < 8 {
            continue;
        }
        // Track uniform-group membership and painter-order runs in one pass
        // with O(1) indexed lookups instead of two BTreeMap traversals.
        let mut group_color: Option<&str> = None;
        let mut group_count = 0usize;
        let mut group_uniform = true;
        let mut run: Option<(usize, &str)> = None;
        for (index, child) in parent.children.iter().enumerate() {
            let child_plan = id_to_idx.get(child.as_str()).map(|&c| &plans[c]);
            let color = child_plan.and_then(|cp| cp.opaque_solid);
            if let Some(cp) = child_plan {
                group_count += 1;
                if group_uniform {
                    match (group_color, cp.opaque_solid) {
                        (None, Some(c)) => group_color = Some(c),
                        (Some(existing), Some(c)) if existing == c => {}
                        _ => group_uniform = false,
                    }
                }
            }
            if let Some((start, current)) = run
                && Some(current) != color
            {
                if index - start >= 8 {
                    opaque_solid_runs.push((id.to_owned(), start, index, current.to_owned()));
                }
                run = None;
            }
            if run.is_none() {
                run = color.map(|color| (index, color));
            }
        }
        if group_uniform
            && group_count >= 8
            && let Some(color) = group_color
        {
            opaque_solid_groups.push((id.to_owned(), color.to_owned()));
        }
        if let Some((start, color)) = run
            && parent.children.len() - start >= 8
        {
            opaque_solid_runs.push((
                id.to_owned(),
                start,
                parent.children.len(),
                color.to_owned(),
            ));
        }
    }
    ScenePlan {
        version: 1,
        nodes: ordered_nodes,
        roots: roots.to_vec(),
        parents: parents.into_iter().collect(),
        root_for,
        unknown_effect_subtrees: propagated.into_iter().collect(),
        image_uses: uses,
        features,
        opaque_solid_groups,
        opaque_solid_runs,
        bounded_paint_groups,
        sample_independent_nodes,
        source_order,
    }
}
/// A packet planner may use the flat representation only after checking the
/// compiled scene. Receiver acknowledgement and document metadata are irrelevant.
pub(super) struct FlatScene<'a>(&'a GpuScene);

impl<'a> FlatScene<'a> {
    pub(super) fn classify(
        scene: &'a GpuScene,
        previous_order: Option<&[String]>,
    ) -> Option<(Self, bool)> {
        // Ordinary nested scenes fail this constant-time check. Culled root
        // IDs are legal and remain part of the ordered root list.
        if scene.nodes.is_empty() || scene.roots.len() < scene.nodes.len() {
            return None;
        }
        let previous_order = previous_order.filter(|order| order.len() == scene.nodes.len());
        let mut same_order = previous_order.is_some();
        for (index, (name, node)) in scene.nodes.iter().enumerate() {
            if !node.children.is_empty()
                || node.passthrough
                || node.mask
                || node.clip
                || node.mask_id.is_some()
                || node.texture_replay.is_some()
                || !node.effects.is_empty()
                || node.fills.iter().any(|paint| paint.image.is_some())
                || node
                    .strokes
                    .iter()
                    .any(|stroke| stroke.paint.image.is_some())
            {
                return None;
            }
            if let Some(order) = previous_order {
                same_order &= order[index] == *name;
            }
        }
        Some((Self(scene), same_order))
    }

    pub(super) fn plan(self) -> ScenePlan {
        let scene = self.0;
        // Independent leaves have no recursive edges. Their postorder and
        // sample-independence list are the compiled map's lexical order.
        let order: Vec<_> = scene.nodes.keys().cloned().collect();
        let mut ids: Vec<_> = scene
            .nodes
            .keys()
            .map(|name| (canonical_u32(name).unwrap_or(u32::MAX), name))
            .collect();
        ids.sort_unstable();
        ScenePlan {
            version: 1,
            nodes: ids.into_iter().map(|(_, name)| name.clone()).collect(),
            roots: scene.roots.clone(),
            parents: Vec::new(),
            root_for: leaf_root_pairs(&scene.roots),
            unknown_effect_subtrees: Vec::new(),
            image_uses: Vec::new(),
            features: 0,
            opaque_solid_groups: Vec::new(),
            opaque_solid_runs: Vec::new(),
            bounded_paint_groups: Vec::new(),
            sample_independent_nodes: order.clone(),
            source_order: Ok(order),
        }
    }
}

impl GpuScene {
    fn build_scene_plan(&self) -> ScenePlan {
        build(
            &self.roots,
            self.nodes
                .iter()
                .map(|(id, n)| {
                    let facts = gpu_node_facts(n);
                    (
                        id.as_str(),
                        NodePlan {
                            children: &n.children,
                            matrix: n.matrix.0,
                            effects: n
                                .effects
                                .iter()
                                .map(|e| EffectPlan {
                                    kind: &e.kind,
                                    visible: e.visible,
                                    radius: e.radius,
                                    glass: e.glass.is_some(),
                                })
                                .collect(),
                            bounded_paint: facts.bounded_paint(),
                            sample_independent: facts.sample_independent(),
                            opaque_solid: facts.opaque_solid(),
                            replay: n.texture_replay.is_some(),
                            images: images(
                                n.fills
                                    .iter()
                                    .map(|p| (p.kind.as_str(), p.image.as_deref())),
                                n.strokes
                                    .iter()
                                    .map(|s| (s.paint.kind.as_str(), s.paint.image.as_deref())),
                            ),
                        },
                    )
                })
                .collect(),
        )
    }

    /// Return a cached immutable `ScenePlan` built once per compiled `GpuScene`.
    pub fn cached_scene_plan(&self) -> Arc<ScenePlan> {
        Arc::clone(
            self.cached_plan
                .get_or_init(|| Arc::new(self.build_scene_plan())),
        )
    }

    pub fn scene_plan(&self) -> ScenePlan {
        (*self.cached_scene_plan()).clone()
    }
}
/// Uncompiled synthetic/adapter scenes use the same core planner. Production
/// packets carry this plan and never serialize the scene back across the boundary.
pub fn from_json(source: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Input {
        roots: Vec<String>,
        nodes: BTreeMap<String, NodeInput>,
    }
    let input: Input = serde_json::from_str(source).map_err(|e| e.to_string())?;
    let nodes = input
        .nodes
        .iter()
        .map(|(id, n)| {
            let facts = input_node_facts(n);
            (
                id.as_str(),
                NodePlan {
                    children: &n.children,
                    matrix: n.matrix,
                    effects: n
                        .effects
                        .iter()
                        .map(|e| EffectPlan {
                            kind: &e.kind,
                            visible: e.visible,
                            radius: e.radius.unwrap_or(f64::NAN),
                            glass: e.glass.is_some(),
                        })
                        .collect(),
                    bounded_paint: facts.bounded_paint(),
                    sample_independent: facts.sample_independent(),
                    opaque_solid: facts.opaque_solid(),
                    replay: n.texture_replay.is_some(),
                    images: images(
                        n.fills
                            .iter()
                            .map(|p| (p.kind.as_str(), p.image.as_deref())),
                        n.strokes
                            .iter()
                            .map(|s| (s.paint.kind.as_str(), s.paint.image.as_deref())),
                    ),
                },
            )
        })
        .collect();
    serde_json::to_string(&build(&input.roots, nodes)).map_err(|e| e.to_string())
}

/// Canonical source semantics independent of relocatable GPU program addresses.
/// This is also the oracle for synthetic adapter scenes lacking a frame receipt.
pub fn source_value(mut value: serde_json::Value) -> serde_json::Value {
    if let Some(node) = value.as_object_mut() {
        node.remove("previewSource");
        node.remove("previewDynamic");
    }
    fn path(p: &mut serde_json::Value) {
        if let Some(p) = p.as_object_mut() {
            p.insert("first".into(), serde_json::json!(0));
            for key in ["area", "analytic"] {
                if let Some(v) = p.get_mut(key).and_then(|v| v.as_object_mut()) {
                    v.insert("first".into(), serde_json::json!(0));
                }
            }
        }
    }
    path(&mut value["fill"]);
    if let Some(strokes) = value.get_mut("strokes").and_then(|v| v.as_array_mut()) {
        for stroke in strokes {
            path(&mut stroke["path"]);
        }
    }
    value
}
pub fn source_key_json(source: &str) -> Result<Vec<u8>, String> {
    let value =
        serde_json::from_str(source).map_err(|e| format!("Invalid compiled source: {e}"))?;
    super::frame_wire::encode(&source_value(value))
}

#[cfg(test)]
mod opaque_group_tests {
    use super::*;
    use serde_json::{Value, json};
    #[test]
    fn sparse_root_pairs_keep_lexical_wire_order_and_do_not_reorder_paint() {
        for raw in [
            vec![],
            vec!["01", "10", "2"],
            vec!["z", "2", "01", "z", "10", "2"],
        ] {
            let roots: Vec<_> = raw.iter().map(|x| x.to_string()).collect();
            let expected: std::collections::BTreeMap<_, _> =
                roots.iter().map(|x| (x.clone(), x.clone())).collect();
            let plan = super::build(&roots, Default::default());
            assert_eq!(plan.root_for, expected.into_iter().collect::<Vec<_>>());
            assert_eq!(plan.roots, roots);
        }
    }

    fn scene() -> Value {
        let mut nodes = serde_json::Map::new();
        for i in 0..8 {
            nodes.insert(i.to_string(),json!({"opacity":1,"blend":"normal",
            "fill":{"sampleCount":4,"area":{"first":0,"count":7}},
            "fills":[{"kind":"solid","color":"#2b74ff","visible":true,"opacity":1,"blend":"normal"}]}));
        }
        nodes.insert(
            "parent".into(),
            json!({"children":(0..8).map(|i|i.to_string()).collect::<Vec<_>>()}),
        );
        json!({"roots":["parent"],"nodes":nodes})
    }
    fn groups(scene: &Value) -> Value {
        serde_json::from_str::<Value>(&from_json(&scene.to_string()).unwrap()).unwrap()["opaqueSolidGroups"].clone()
    }
    #[test]
    fn native_group_requires_every_leaf_to_be_the_same_opaque_solid() {
        assert_eq!(groups(&scene()), json!([["parent", "#2b74ff"]]));
        for (path, value) in [
            ("/nodes/0/opacity", json!(0.5)),
            ("/nodes/0/blend", json!("multiply")),
            ("/nodes/0/fill/sampleCount", json!(16)),
            ("/nodes/0/fill/area", Value::Null),
            ("/nodes/0/fills/0/color", json!("#2b74fe")),
            ("/nodes/0/fills/0/color", json!("#2b74ff80")),
            ("/nodes/0/fills/0/opacity", json!(0.9)),
            ("/nodes/0/fills/0/visible", json!(false)),
            ("/nodes/0/fills/0/kind", json!("gradient")),
            ("/nodes/0/fills/0/blend", json!("screen")),
        ] {
            let mut s = scene();
            *s.pointer_mut(path).unwrap() = value;
            assert_eq!(groups(&s), json!([]), "{path}");
        }
        for (key, value) in [
            ("clip", json!(true)),
            ("mask", json!(true)),
            ("passthrough", json!(true)),
            ("textureReplay", json!({})),
            ("children", json!(["other"])),
            ("effects", json!([{"kind":"unknown","visible":true}])),
            ("strokes", json!([{"paint":{"kind":"solid"}}])),
        ] {
            let mut s = scene();
            s["nodes"]["0"][key] = value;
            assert_eq!(groups(&s), json!([]), "{key}");
        }
        let mut s = scene();
        s["nodes"]["parent"]["children"]
            .as_array_mut()
            .unwrap()
            .pop();
        assert_eq!(groups(&s), json!([]));
    }
}

#[cfg(test)]
mod sample_plan_tests;
