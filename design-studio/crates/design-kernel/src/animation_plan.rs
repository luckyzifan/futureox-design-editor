//! Animation plan tree: the transition planning layer.
//!
//! Semantics per the API contract:
//! - a plan pairs an OLD scene tree with a NEW scene tree around a
//!   prototype transition;
//! - `getNodeMatches` aligns nodes across the pair - matched nodes tween
//!   (magic move), unmatched leaves dissolve (fade) on their own side
//!   (`forDissolveStart` / `forDissolveEnd`);
//! - matched nodes carry `oldCanvasTransform`/`newCanvasTransform` and are
//!   classified (`rotatesOrScales`, `scalesIndependentlyOfParent`);
//! - `subtreeWillChange` propagates change hints up the tree;
//! - `getFramePairDragTranslationDelta` reports the drag translation that
//!   connects the two frames of the pair.
use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlanNode {
    pub scene_node_id: Option<String>,
    pub old_scene_node_id: Option<String>,
    /// Scene-graph transform on the old / new side; `None` on the side
    /// where the node does not participate.
    pub old_canvas_transform: Option<[f64; 6]>,
    pub new_canvas_transform: Option<[f64; 6]>,
    /// Dissolve participants fade instead of tweening.
    pub is_dissolve: bool,
    /// Matched nodes tween between their two transforms (magic move).
    pub is_matched: bool,
    pub subtree_will_change: bool,
    pub children: Vec<PlanNode>,
}

impl PlanNode {
    fn from_scene(node: &Node, doc: &Document, new_side: bool) -> PlanNode {
        let mut plan = PlanNode {
            scene_node_id: Some(node.id.clone()),
            old_scene_node_id: if new_side {
                None
            } else {
                Some(node.id.clone())
            },
            old_canvas_transform: None,
            new_canvas_transform: None,
            is_dissolve: false,
            is_matched: false,
            subtree_will_change: false,
            children: node
                .children
                .iter()
                .filter_map(|id| doc.nodes.get(id))
                .map(|c| PlanNode::from_scene(c, doc, new_side))
                .collect(),
        };
        let m = node.transform.0;
        if new_side {
            plan.new_canvas_transform = Some(m);
        } else {
            plan.old_canvas_transform = Some(m);
        }
        plan
    }

    /// True when the node rotates or scales between its two transforms
    /// (linear components differ) - the engine's `rotatesOrScales`.
    pub fn rotates_or_scales(&self) -> bool {
        match (self.old_canvas_transform, self.new_canvas_transform) {
            (Some(a), Some(b)) => {
                (a[0] - b[0]).abs() > 1e-9
                    || (a[1] - b[1]).abs() > 1e-9
                    || (a[2] - b[2]).abs() > 1e-9
                    || (a[3] - b[3]).abs() > 1e-9
            }
            _ => false,
        }
    }

    /// True when the node moves at all between its two transforms -
    /// translation or linear change. Magic-move lists every moving match,
    /// not just the rotating/scaling ones.
    pub fn moves(&self) -> bool {
        match (self.old_canvas_transform, self.new_canvas_transform) {
            (Some(a), Some(b)) => {
                self.rotates_or_scales() || (a[4] - b[4]).abs() > 1e-9 || (a[5] - b[5]).abs() > 1e-9
            }
            _ => false,
        }
    }

    /// True when this node scales while its matched parent does not - the
    /// engine's `scalesIndependentlyOfParent`.
    pub fn scales_independently_of_parent(&self, parent: Option<&PlanNode>) -> bool {
        let self_scales = self.rotates_or_scales();
        let parent_scales = parent.map(|p| p.rotates_or_scales()).unwrap_or(false);
        self_scales && !parent_scales
    }

    /// Propagate the will-change hint bottom-up (the engine's
    /// `setSubtreeWillChange` aggregation).
    pub fn refresh_subtree_will_change(&mut self) -> bool {
        let mut will = self.is_matched && self.moves();
        for child in &mut self.children {
            if child.refresh_subtree_will_change() {
                will = true;
            }
        }
        self.subtree_will_change = will;
        will
    }
}

fn mix_finite(a: f64, b: f64, t: f64, lo: f64, hi: f64) -> f64 {
    let value = a + (b - a) * t;
    let value = if value.is_finite() { value } else { b };
    value.clamp(lo, hi)
}

fn normalize_text_style_numeric(style: &mut crate::font::TextStyle) {
    style.weight = 0.;
    style.line_height = 0.;
    style.line_height_pixels = None;
    style.letter_spacing = 0.;
    style.paragraph_spacing = 0.;
    style.paragraph_indent = 0.;
    style.list_spacing = None;
}

fn interpolate_text_node(
    node: &mut Node,
    old: &Node,
    new: &Node,
    t: f64,
    settings: Option<crate::color::ColorSettings>,
) {
    node.font_size = mix_finite(old.font_size, new.font_size, t, 1., 4096.);
    if old.text_style.is_some() || new.text_style.is_some() {
        let default_style = crate::font::TextStyle::default();
        let a = old.text_style.as_deref().unwrap_or(&default_style);
        let b = new.text_style.as_deref().unwrap_or(&default_style);
        let mut a_discrete = a.clone();
        let mut b_discrete = b.clone();
        normalize_text_style_numeric(&mut a_discrete);
        normalize_text_style_numeric(&mut b_discrete);
        if a_discrete == b_discrete {
            let mut mixed = b.clone();
            mixed.weight =
                mix_finite(f64::from(a.weight), f64::from(b.weight), t, 1., 1000.) as f32;
            mixed.line_height = mix_finite(a.line_height, b.line_height, t, 0.1, 10.);
            mixed.letter_spacing = mix_finite(a.letter_spacing, b.letter_spacing, t, -1000., 1000.);
            mixed.paragraph_spacing =
                mix_finite(a.paragraph_spacing, b.paragraph_spacing, t, 0., 10000.);
            mixed.paragraph_indent =
                mix_finite(a.paragraph_indent, b.paragraph_indent, t, -10000., 10000.);
            if let (Some(left), Some(right)) = (a.line_height_pixels, b.line_height_pixels) {
                mixed.line_height_pixels = Some(mix_finite(left, right, t, 0.1, 40960.));
            }
            if let (Some(left), Some(right)) = (a.list_spacing, b.list_spacing) {
                mixed.list_spacing = Some(mix_finite(left, right, t, 0., 10000.));
            }
            node.text_style = Some(Box::new(mixed));
        }
    }
    if old.text == new.text
        && !old.text_runs.is_empty()
        && old.text_runs.len() == new.text_runs.len()
    {
        let matches = old
            .text_runs
            .iter()
            .zip(new.text_runs.iter())
            .all(|(a, b)| {
                let (mut a_discrete, mut b_discrete) = (a.clone(), b.clone());
                for run in [&mut a_discrete, &mut b_discrete] {
                    run.font_size = None;
                    run.weight = None;
                    run.letter_spacing = None;
                    run.line_height = None;
                    run.color = None;
                }
                a_discrete == b_discrete
            });
        if matches {
            let mut mixed: Vec<_> = new.text_runs.iter().cloned().collect();
            for ((a, b), out) in old
                .text_runs
                .iter()
                .zip(new.text_runs.iter())
                .zip(mixed.iter_mut())
            {
                if let (Some(left), Some(right)) = (a.font_size, b.font_size) {
                    out.font_size = Some(mix_finite(left, right, t, 1., 4096.));
                }
                if let (Some(left), Some(right)) = (a.weight, b.weight) {
                    out.weight =
                        Some(mix_finite(f64::from(left), f64::from(right), t, 1., 1000.) as f32);
                }
                if let (Some(left), Some(right)) = (a.letter_spacing, b.letter_spacing) {
                    out.letter_spacing = Some(mix_finite(left, right, t, -1000., 1000.));
                }
                if let (Some(left), Some(right)) = (a.line_height, b.line_height) {
                    out.line_height = Some(mix_finite(left, right, t, 0.1, 10.));
                }
                if let (Some(left), Some(right)) = (&a.color, &b.color) {
                    out.color = Some(crate::animation::color(left, right, t, settings));
                }
            }
            node.text_runs = mixed.into();
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlanTree {
    pub root: PlanNode,
    /// Drag translation connecting the two frames of the pair
    /// (`getFramePairDragTranslationDelta`).
    pub frame_pair_drag_translation_delta: [f64; 2],
}

/// Keeps a sampled pose's kind-specific shape fields valid for the target node.
/// `Pose::apply` copies `arc` and `corner_radius` onto the target node even
/// during a cross-kind Smart Animate transition, so source-only arc/corner
/// state must not leak onto a target kind that cannot carry it.
fn sanitize_pose_for_target_kind(pose: &mut crate::animation::Pose, target_kind: &str) {
    pose.kind = target_kind.to_owned();
    if target_kind != "ellipse" {
        pose.arc = None;
    }
    let corner_supported = matches!(target_kind, "polygon" | "star")
        || (target_kind == "ellipse" && pose.arc.is_some());
    if !corner_supported {
        pose.corner_radius = 0.;
    }
    if target_kind != "star" {
        pose.inner_radius = None;
    }
}

impl PlanTree {
    /// Build the plan for a transition between two scene SNAPSHOTS
    /// (`old_doc` -> `new_doc`) by aligning nodes on scene id
    /// (`getNodeMatches`): aligned ids tween, unmatched old leaves
    /// dissolve-out, unmatched new leaves dissolve-in.
    pub fn build(
        old_doc: &Document,
        new_doc: &Document,
        old_root: &str,
        new_root: &str,
    ) -> PlanTree {
        // Frame pairs always pair up (a prototype transition links two
        // distinct frames); matching happens at the children level, where
        // aligned ids tween and the rest dissolve on their own side.
        let mut root = match (old_doc.nodes.get(old_root), new_doc.nodes.get(new_root)) {
            (Some(old), Some(new)) => {
                let mut plan = PlanNode::from_scene(old, old_doc, false);
                Self::merge_new_side(&mut plan, new, old_doc, new_doc);
                plan
            }
            _ => PlanNode {
                scene_node_id: None,
                old_scene_node_id: None,
                old_canvas_transform: old_doc.nodes.get(old_root).map(|n| n.transform.0),
                new_canvas_transform: new_doc.nodes.get(new_root).map(|n| n.transform.0),
                is_dissolve: true,
                is_matched: false,
                subtree_will_change: false,
                children: Vec::new(),
            },
        };
        root.refresh_subtree_will_change();
        let delta = Self::frame_delta(old_doc, new_doc, old_root, new_root);
        PlanTree {
            root,
            frame_pair_drag_translation_delta: delta,
        }
    }

    pub fn bake(
        old_doc: &Document,
        new_doc: &Document,
        old_root: &str,
        new_root: &str,
        context: &crate::animation_bake::SaBakeContext,
        revision: u64,
    ) -> Result<crate::animation_bake::SaBakedPlan, crate::animation_bake::BakeConflict> {
        let guard = context
            .registry
            .begin_bake(old_root, revision, new_root, revision)?;
        let key = crate::animation_bake::SaPlanCacheKey::for_documents(
            &old_doc.id,
            &new_doc.id,
            old_root,
            new_root,
        );
        let version = crate::animation_bake::SaVersionTriple::from_revision(revision);
        let plan = match context.cache.lookup(&key, version) {
            Some(plan) => plan,
            None => {
                let plan = std::sync::Arc::new(Self::build(old_doc, new_doc, old_root, new_root));
                context
                    .cache
                    .insert(key, version, std::sync::Arc::clone(&plan));
                plan
            }
        };
        Ok(crate::animation_bake::SaBakedPlan { plan, guard })
    }

    /// Transient prototype document. Rendering remains in the same exact
    /// kernel; transforms use the existing decomposed animation interpolator.
    ///
    /// Pure path (unchanged behavior): builds the plan for the pair, then
    /// samples it. Callers driving many progress ticks re-use one baked plan
    /// via [`PlanTree::sample_document_with_plan`] instead.
    pub fn sample_document(
        doc: &Document,
        from: &str,
        to: &str,
        progress: f64,
    ) -> Result<Document, String> {
        let plan = Self::build(doc, doc, from, to);
        Self::sample_document_with_plan(doc, from, to, progress, &plan)
    }

    /// Sample a prototype transition through an already-built plan (one bake
    /// per transition, many samples — the point of the bake-result cache).
    /// The plan is trusted to describe this exact document pair; the cache's
    /// version triple validated at bake time is that contract.
    pub fn sample_document_with_plan(
        doc: &Document,
        from: &str,
        to: &str,
        progress: f64,
        plan: &PlanTree,
    ) -> Result<Document, String> {
        Self::sample_documents_with_plan_validated(doc, doc, from, to, progress, plan, true)
    }

    pub(crate) fn sample_documents_with_plan_prevalidated(
        old_doc: &Document,
        new_doc: &Document,
        from: &str,
        to: &str,
        progress: f64,
        plan: &PlanTree,
    ) -> Result<Document, String> {
        Self::sample_documents_with_plan_validated(old_doc, new_doc, from, to, progress, plan, false)
    }

    fn sample_documents_with_plan_validated(
        old_doc: &Document,
        new_doc: &Document,
        from: &str,
        to: &str,
        progress: f64,
        plan: &PlanTree,
        validate_source: bool,
    ) -> Result<Document, String> {
        let same_doc = std::ptr::eq(old_doc, new_doc);
        if validate_source {
            old_doc.validate()?;
            if !same_doc {
                new_doc.validate()?;
            }
        }
        // This is eased position, not clock time. Underdamped springs and
        // cubic curves can overshoot; only bounded paint properties clamp.
        if !progress.is_finite() || !(-10. ..=10.).contains(&progress) {
            return Err("Invalid prototype progress".into());
        }
        if !old_doc.nodes.contains_key(from) {
            return Err("Prototype source missing".into());
        }
        if !new_doc.nodes.contains_key(to) {
            return Err("Prototype target missing".into());
        }
        if progress == 1. {
            return Ok(new_doc.clone());
        }
        let needs_resolve = |d: &Document| {
            d.design_system.is_some()
                && d.nodes.values().any(|n| {
                    n.instance_origin.is_none()
                        && (!n.bindings.is_empty() || !n.style_refs.is_empty())
                })
        };
        let resolved_new;
        let new_source = if needs_resolve(new_doc) {
            let mut resolved = new_doc.clone();
            crate::design_system::resolve_authored(&mut resolved)?;
            resolved_new = resolved;
            &resolved_new
        } else {
            new_doc
        };
        let resolved_old;
        let old_source = if same_doc {
            new_source
        } else if needs_resolve(old_doc) {
            let mut resolved = old_doc.clone();
            crate::design_system::resolve_authored(&mut resolved)?;
            resolved_old = resolved;
            &resolved_old
        } else {
            old_doc
        };
        let old_root = old_source.nodes.get(from).ok_or("Prototype source missing")?;
        let new_root = new_source.nodes.get(to).ok_or("Prototype target missing")?;
        let mut output = new_source.clone();
        output.animations.clear();
        struct RetiredChild {
            id: String,
            parent: String,
            insert_before: Option<String>,
            progress: f64,
        }
        let mut retired: Vec<RetiredChild> = Vec::new();
        fn sample_children(
            siblings: &[PlanNode],
            old_doc: &Document,
            new_doc: &Document,
            output: &mut Document,
            t: f64,
            parent: &str,
            retired: &mut Vec<RetiredChild>,
        ) {
            for (idx, child) in siblings.iter().enumerate() {
                let Some(id) = &child.scene_node_id else {
                    continue;
                };
                if child.is_matched {
                    let Some(old) = child
                        .old_scene_node_id
                        .as_ref()
                        .and_then(|id| old_doc.nodes.get(id))
                    else {
                        continue;
                    };
                    let Some(new) = new_doc.nodes.get(id) else {
                        continue;
                    };
                    let a = crate::animation::Pose::from(old);
                    let b = crate::animation::Pose::from(new);
                    let mut pose = if crate::animation::compatible(&a, &b) {
                        crate::animation::interpolate(&a, &b, t, 0.0, new_doc.color_management)
                    } else {
                        // Merge compatibility per style section: a compatible fill
                        // or stroke still tweens even when another section changes
                        // topology (for example a shadow is added at the same time).
                        let mut styled_old = a.clone();
                        styled_old.kind = b.kind.clone();
                        if !crate::animation::paints_compatible(&a.fills, &b.fills) {
                            styled_old.fills = b.fills.clone();
                        }
                        if !crate::animation::strokes_compatible(&a.strokes, &b.strokes) {
                            styled_old.strokes = b.strokes.clone();
                        }
                        if !crate::animation::effects_compatible(&a.effects, &b.effects) {
                            styled_old.effects = b.effects.clone();
                        }
                        if !crate::animation::networks_compatible(
                            a.network.as_deref(),
                            b.network.as_deref(),
                        ) {
                            styled_old.network = b.network.clone();
                        }
                        if !crate::animation::vector_geometries_compatible(
                            a.vector_geometry.as_deref(),
                            b.vector_geometry.as_deref(),
                        ) {
                            styled_old.vector_geometry = b.vector_geometry.clone();
                        }
                        crate::animation::interpolate(
                            &styled_old,
                            &b,
                            t,
                            0.0,
                            new_doc.color_management,
                        )
                    };
                    sanitize_pose_for_target_kind(&mut pose, &new.kind);
                    let node = output.nodes.get_mut(id).unwrap();
                    pose.apply(node);
                    if old.kind == "text" && new.kind == "text" {
                        interpolate_text_node(node, old, new, t, new_doc.color_management);
                    }
                    crate::animation::clear_sampled_design_system_links(node);
                    sample_children(&child.children, old_doc, new_doc, output, t, id, retired);
                } else if child.old_canvas_transform.is_some() {
                    // Preserve the retiring layer's Z-order relative to matched
                    // siblings so exiting backgrounds never jump above matched
                    // foreground layers.
                    let insert_before = siblings[(idx + 1)..]
                        .iter()
                        .find(|next| next.is_matched)
                        .and_then(|next| next.scene_node_id.clone());
                    retired.push(RetiredChild {
                        id: id.clone(),
                        parent: parent.to_owned(),
                        insert_before,
                        progress: t,
                    });
                } else if let Some(n) = output.nodes.get_mut(id) {
                    n.opacity *= t.clamp(0., 1.);
                    crate::animation::clear_sampled_design_system_links(n);
                }
            }
        }
        sample_children(
            &plan.root.children,
            old_source,
            new_source,
            &mut output,
            progress,
            to,
            &mut retired,
        );
        if !retired.is_empty() {
            // In a two-document transition, retiring layers from `old_source`
            // may not exist in `new_source`; import their subtrees into `output`
            // before reparenting and fading them out.
            if !same_doc {
                let mut import_stack: Vec<String> = retired
                    .iter()
                    .map(|entry| entry.id.clone())
                    .filter(|id| !output.nodes.contains_key(id))
                    .collect();
                while let Some(cur_id) = import_stack.pop() {
                    if output.nodes.contains_key(&cur_id) {
                        continue;
                    }
                    let Some(old_node) = old_source.nodes.get(&cur_id) else {
                        continue;
                    };
                    if let Some(style) = old_node.text_style.as_deref() {
                        if let Some(font) = old_source.fonts.get(&style.font_id) {
                            output
                                .fonts
                                .entry(style.font_id.clone())
                                .or_insert_with(|| font.clone());
                        }
                    }
                    import_stack.extend(old_node.children.iter().cloned());
                    output.nodes.insert(cur_id, old_node.clone());
                }
            }
            // Apply every reparent with one pass over the node/page tables
            // instead of one full scan per unmatched layer.
            let retired_ids: std::collections::HashSet<&str> =
                retired.iter().map(|entry| entry.id.as_str()).collect();
            // Touch only rows that actually contain a retired child so a shared
            // node table stays copy-on-write instead of cloning every node.
            let parents: Vec<String> = output
                .nodes
                .iter()
                .filter(|(_, n)| {
                    n.children
                        .iter()
                        .any(|child| retired_ids.contains(child.as_str()))
                })
                .map(|(id, _)| id.clone())
                .collect();
            for id in parents {
                if let Some(n) = output.nodes.get_mut(&id) {
                    n.children
                        .retain(|child| !retired_ids.contains(child.as_str()));
                }
            }
            for page in &mut output.pages {
                page.children
                    .retain(|child| !retired_ids.contains(child.as_str()));
            }
            drop(retired_ids);
            for entry in retired {
                if let Some(parent_node) = output.nodes.get_mut(&entry.parent) {
                    if let Some(anchor) = entry.insert_before.as_deref()
                        && let Some(pos) = parent_node
                            .children
                            .iter()
                            .position(|child| child == anchor)
                    {
                        parent_node.children.insert(pos, entry.id.clone());
                    } else {
                        parent_node.children.push(entry.id.clone());
                    }
                }
                if let Some(retired_node) = output.nodes.get_mut(&entry.id) {
                    retired_node.opacity *= (1. - entry.progress).clamp(0., 1.);
                }
                let mut stack = vec![entry.id];
                while let Some(cur_id) = stack.pop() {
                    if let Some(cur) = output.nodes.get_mut(&cur_id) {
                        crate::animation::clear_sampled_design_system_links(cur);
                        stack.extend(cur.children.iter().cloned());
                    }
                }
            }
        }
        // Frame placement in the editor is not an animation travel distance,
        // but the root frame's own fills, radii, strokes, effects and opacity
        // still smart-animate between source and target frames.
        let old_pose = crate::animation::Pose::from(old_root);
        let new_pose = crate::animation::Pose::from(new_root);
        let mut root_pose = if crate::animation::compatible(&old_pose, &new_pose) {
            crate::animation::interpolate(&old_pose, &new_pose, progress, 0.0, new_doc.color_management)
        } else {
            let mut styled_old = old_pose.clone();
            styled_old.kind = new_pose.kind.clone();
            if !crate::animation::paints_compatible(&old_pose.fills, &new_pose.fills) {
                styled_old.fills = new_pose.fills.clone();
            }
            if !crate::animation::strokes_compatible(&old_pose.strokes, &new_pose.strokes) {
                styled_old.strokes = new_pose.strokes.clone();
            }
            if !crate::animation::effects_compatible(&old_pose.effects, &new_pose.effects) {
                styled_old.effects = new_pose.effects.clone();
            }
            if !crate::animation::networks_compatible(
                old_pose.network.as_deref(),
                new_pose.network.as_deref(),
            ) {
                styled_old.network = new_pose.network.clone();
            }
            if !crate::animation::vector_geometries_compatible(
                old_pose.vector_geometry.as_deref(),
                new_pose.vector_geometry.as_deref(),
            ) {
                styled_old.vector_geometry = new_pose.vector_geometry.clone();
            }
            crate::animation::interpolate(
                &styled_old,
                &new_pose,
                progress,
                0.0,
                new_doc.color_management,
            )
        };
        sanitize_pose_for_target_kind(&mut root_pose, &new_root.kind);
        let root = output.nodes.get_mut(to).unwrap();
        let preserved_transform = root.transform;
        root_pose.apply(root);
        root.transform = preserved_transform;
        root.width =
            (old_root.width + (new_root.width - old_root.width) * progress).clamp(0.01, 1e7);
        root.height =
            (old_root.height + (new_root.height - old_root.height) * progress).clamp(0.01, 1e7);
        if old_root.kind == "text" && new_root.kind == "text" {
            interpolate_text_node(root, old_root, new_root, progress, new_source.color_management);
        }
        crate::animation::clear_sampled_design_system_links(root);
        // Solved child transforms are authoritative during the transition.
        // Normalize non-text Hug sizing to Fixed whenever auto layout is cleared
        // and strip any `layout.*` variable bindings so unrelated auto-layout
        // frames elsewhere in the document remain valid and renderable.
        let normalized: Vec<String> = output
            .nodes
            .iter()
            .filter(|(_, n)| {
                n.layout.is_some()
                    || n.bindings.keys().any(|k| k.starts_with("layout."))
                    || n.instance.as_ref().is_some_and(|inst| {
                        inst.overrides.values().any(|ov| {
                            !ov.contains_key("layout")
                                && ov
                                    .get("bindings")
                                    .and_then(|v| v.as_object())
                                    .is_some_and(|b| b.keys().any(|k| k.starts_with("layout.")))
                        })
                    })
                    || (n.kind != "text"
                        && n.sizing.as_ref().is_some_and(|sizing| {
                            sizing.width == crate::layout::SizeMode::Hug
                                || sizing.height == crate::layout::SizeMode::Hug
                        }))
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in normalized {
            if let Some(n) = output.nodes.get_mut(&id) {
                n.layout = None;
                n.bindings.retain(|k, _| !k.starts_with("layout."));
                if let Some(inst) = n.instance.as_deref_mut() {
                    for ov in inst.overrides.values_mut() {
                        if !ov.contains_key("layout")
                            && let Some(bindings) =
                                ov.get_mut("bindings").and_then(|v| v.as_object_mut())
                        {
                            bindings.retain(|k, _| !k.starts_with("layout."));
                        }
                    }
                }
                if n.kind != "text"
                    && let Some(sizing) = n.sizing.as_mut()
                {
                    if sizing.width == crate::layout::SizeMode::Hug {
                        sizing.width = crate::layout::SizeMode::Fixed;
                    }
                    if sizing.height == crate::layout::SizeMode::Hug {
                        sizing.height = crate::layout::SizeMode::Fixed;
                    }
                }
            }
        }
        output.validate()?;
        Ok(output)
    }

    fn merge_new_side(plan: &mut PlanNode, new: &Node, old_doc: &Document, new_doc: &Document) {
        plan.new_canvas_transform = Some(new.transform.0);
        plan.scene_node_id = Some(new.id.clone());
        plan.is_matched = true;
        // Same ids win. Remaining children with the same non-empty name and
        // kind pair in sibling order, including duplicates. Figma Smart
        // Animate does not require the name to be unique. Extras dissolve.
        let mut remaining: BTreeMap<String, ()> = new
            .children
            .iter()
            .filter(|id| new_doc.nodes.contains_key(*id))
            .map(|id| (id.clone(), ()))
            .collect();
        let mut id_matched = Vec::new();
        let mut unmatched_old = Vec::new();
        for (index, child) in plan.children.iter().enumerate() {
            match child.scene_node_id.clone() {
                Some(id) if remaining.contains_key(&id) => {
                    remaining.remove(&id);
                    id_matched.push((index, id));
                }
                _ => unmatched_old.push(index),
            }
        }
        for (index, id) in id_matched {
            let matched = &new_doc.nodes[&id];
            Self::merge_new_side(&mut plan.children[index], matched, old_doc, new_doc);
        }
        let mut old_groups: BTreeMap<(String, String), Vec<usize>> = BTreeMap::new();
        for index in &unmatched_old {
            let Some(old) = plan.children[*index]
                .scene_node_id
                .as_ref()
                .and_then(|id| old_doc.nodes.get(id))
            else {
                continue;
            };
            if old.name.is_empty() {
                continue;
            }
            old_groups
                .entry((old.name.clone(), old.kind.clone()))
                .or_default()
                .push(*index);
        }
        let mut new_groups: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
        for id in &new.children {
            if !remaining.contains_key(id) {
                continue;
            }
            let Some(node) = new_doc.nodes.get(id) else {
                continue;
            };
            if node.name.is_empty() {
                continue;
            }
            new_groups
                .entry((node.name.clone(), node.kind.clone()))
                .or_default()
                .push(id.clone());
        }
        let mut name_matched = Vec::new();
        for (key, old_indexes) in &old_groups {
            let Some(news) = new_groups.get(key) else {
                continue;
            };
            for (old_index, new_id) in old_indexes.iter().zip(news.iter()) {
                remaining.remove(new_id);
                name_matched.push((*old_index, new_id.clone()));
            }
        }
        let matched_old: Vec<usize> = name_matched.iter().map(|(index, _)| *index).collect();
        for (index, id) in name_matched {
            let matched = &new_doc.nodes[&id];
            Self::merge_new_side(&mut plan.children[index], matched, old_doc, new_doc);
        }
        for index in unmatched_old {
            if !matched_old.contains(&index) {
                plan.children[index].is_dissolve = true;
            }
        }
        for id in &new.children {
            if remaining.remove(id).is_some()
                && let Some(unmatched) = new_doc.nodes.get(id)
            {
                let mut fresh = PlanNode::from_scene(unmatched, new_doc, true);
                fresh.is_dissolve = true;
                plan.children.push(fresh);
            }
        }
    }

    fn frame_delta(
        old_doc: &Document,
        new_doc: &Document,
        old_root: &str,
        new_root: &str,
    ) -> [f64; 2] {
        let t = |doc: &Document, id: &str| {
            doc.nodes
                .get(id)
                .map(|n| (n.transform.0[4], n.transform.0[5]))
        };
        match (t(old_doc, old_root), t(new_doc, new_root)) {
            (Some((ox, oy)), Some((nx, ny))) => [nx - ox, ny - oy],
            _ => [0., 0.],
        }
    }

    /// The dissolve-start projection: only nodes dissolving out of the old
    /// scene (`forDissolveStart`).
    pub fn for_dissolve_start(&self) -> Vec<&PlanNode> {
        let mut out = Vec::new();
        fn walk<'a>(n: &'a PlanNode, out: &mut Vec<&'a PlanNode>) {
            if n.is_dissolve && n.old_canvas_transform.is_some() {
                out.push(n);
            }
            for c in &n.children {
                walk(c, out);
            }
        }
        walk(&self.root, &mut out);
        out
    }

    /// The dissolve-end projection: nodes dissolving into the new scene
    /// (`forDissolveEnd`).
    pub fn for_dissolve_end(&self) -> Vec<&PlanNode> {
        let mut out = Vec::new();
        fn walk<'a>(n: &'a PlanNode, out: &mut Vec<&'a PlanNode>) {
            if n.is_dissolve && n.new_canvas_transform.is_some() {
                out.push(n);
            }
            for c in &n.children {
                walk(c, out);
            }
        }
        walk(&self.root, &mut out);
        out
    }

    /// Magic-move plan (`getMagicMovePlan`): the matched CHILDREN that
    /// actually move (translation or linear change), each with its from/to
    /// canvas transforms. The frame pair itself is excluded - its motion is
    /// reported as `frame_pair_drag_translation_delta` instead.
    pub fn get_magic_move_plan(&self) -> Vec<(&PlanNode, [f64; 6], [f64; 6])> {
        let mut out = Vec::new();
        fn walk<'a>(n: &'a PlanNode, out: &mut Vec<(&'a PlanNode, [f64; 6], [f64; 6])>) {
            for c in &n.children {
                if c.is_matched
                    && c.moves()
                    && let (Some(a), Some(b)) = (c.old_canvas_transform, c.new_canvas_transform)
                {
                    out.push((c, a, b));
                }
                walk(c, out);
            }
        }
        walk(&self.root, &mut out);
        out
    }

    /// Interpolate a matched node's canvas transform at progress `t`
    /// (0 = old, 1 = new): linear components lerp, translation lerps.
    pub fn tween(a: [f64; 6], b: [f64; 6], t: f64) -> [f64; 6] {
        let lerp = |x: f64, y: f64| x + (y - x) * t;
        [
            lerp(a[0], b[0]),
            lerp(a[1], b[1]),
            lerp(a[2], b[2]),
            lerp(a[3], b[3]),
            lerp(a[4], b[4]),
            lerp(a[5], b[5]),
        ]
    }

    pub fn lookup(&self, id: &str) -> Option<&PlanNode> {
        fn walk<'a>(n: &'a PlanNode, id: &str) -> Option<&'a PlanNode> {
            if n.scene_node_id.as_deref() == Some(id) {
                return Some(n);
            }
            n.children.iter().find_map(|c| walk(c, id))
        }
        walk(&self.root, id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facet::sample_node;
    use crate::math::Transform;

    fn node_at(id: &str, x: f64, y: f64) -> Node {
        let mut n = sample_node(id, "rectangle");
        n.width = 100.;
        n.height = 50.;
        n.transform = Transform([1., 0., 0., 1., x, y]);
        n
    }

    fn doc_pair() -> (Document, Document, String, String) {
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
        let mut old = sample_node("old", "frame");
        old.transform = Transform([1., 0., 0., 1., 0., 0.]);
        old.children = vec!["shared".into(), "outgoing".into()];
        let mut new = sample_node("new", "frame");
        new.transform = Transform([1., 0., 0., 1., 320., 200.]);
        new.children = vec!["shared".into(), "incoming".into()];
        doc.nodes.insert("old".into(), old);
        doc.nodes.insert("new".into(), new);
        doc.nodes
            .insert("shared".into(), node_at("shared", 10., 10.));
        doc.nodes
            .insert("outgoing".into(), node_at("outgoing", 10., 80.));
        doc.nodes
            .insert("incoming".into(), node_at("incoming", 140., 200.));
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["old".into(), "new".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        // new snapshot: shared jumps+2x (magic move), incoming present
        let mut new_doc = doc.clone();
        if let Some(n) = new_doc.nodes.get_mut("shared") {
            n.transform = Transform([2., 0., 0., 2., 140., 90.]);
        }
        (doc, new_doc, "old".into(), "new".into())
    }

    #[test]
    fn matched_nodes_tween_and_dissolves_split_by_side() {
        let (old_doc, new_doc, old, new) = doc_pair();
        let tree = PlanTree::build(&old_doc, &new_doc, &old, &new);
        let shared = tree.lookup("shared").unwrap();
        assert!(shared.is_matched);
        assert!(shared.rotates_or_scales(), "2x scale counts as scaling");
        assert!(!shared.is_dissolve);
        let outgoing = tree.lookup("outgoing").unwrap();
        assert!(outgoing.is_dissolve);
        assert!(outgoing.old_canvas_transform.is_some());
        assert!(outgoing.new_canvas_transform.is_none());
        let incoming = tree.lookup("incoming").unwrap();
        assert!(incoming.is_dissolve);
        assert!(incoming.new_canvas_transform.is_some());
        assert!(incoming.old_canvas_transform.is_none());
        // dissolve projections pick exactly their side's participants
        let starts = tree.for_dissolve_start();
        let ends = tree.for_dissolve_end();
        assert_eq!(starts.len(), 1);
        assert_eq!(ends.len(), 1);
        assert_eq!(starts[0].scene_node_id.as_deref(), Some("outgoing"));
        assert_eq!(ends[0].scene_node_id.as_deref(), Some("incoming"));
    }

    #[test]
    fn magic_move_plan_lists_moving_matches_only() {
        let (old_doc, new_doc, old, new) = doc_pair();
        let tree = PlanTree::build(&old_doc, &new_doc, &old, &new);
        let plan = tree.get_magic_move_plan();
        assert_eq!(
            plan.len(),
            1,
            "frames + shared move; dissolve sides never do"
        );
        let (_, a, b) = &plan[0];
        assert_eq!(*a, [1., 0., 0., 1., 10., 10.]);
        assert_eq!(*b, [2., 0., 0., 2., 140., 90.]);
    }

    #[test]
    fn tween_is_endpoint_exact_and_midway_linear() {
        let a = [1., 0., 0., 1., 0., 0.];
        let b = [2., 0., 0., 2., 100., 40.];
        assert_eq!(PlanTree::tween(a, b, 0.), a);
        assert_eq!(PlanTree::tween(a, b, 1.), b);
        let mid = PlanTree::tween(a, b, 0.5);
        assert_eq!(mid, [1.5, 0., 0., 1.5, 50., 20.]);
    }

    #[test]
    fn frame_pair_drag_delta_connects_frames() {
        let (old_doc, new_doc, old, new) = doc_pair();
        let tree = PlanTree::build(&old_doc, &new_doc, &old, &new);
        assert_eq!(tree.frame_pair_drag_translation_delta, [320., 200.]);
    }

    #[test]
    fn subtree_will_change_propagates_upward() {
        let (old_doc, new_doc, old, new) = doc_pair();
        let mut tree = PlanTree::build(&old_doc, &new_doc, &old, &new);
        assert!(
            tree.root.subtree_will_change,
            "shared's motion marks the frame"
        );
        tree.root.refresh_subtree_will_change();
        assert!(tree.lookup("shared").unwrap().subtree_will_change);
        assert!(
            !tree.lookup("outgoing").unwrap().subtree_will_change,
            "dissolve sides do not count as change"
        );
    }

    #[test]
    fn scales_independently_of_parent_classifies() {
        let (old_doc, new_doc, old, new) = doc_pair();
        let tree = PlanTree::build(&old_doc, &new_doc, &old, &new);
        let shared = tree.lookup("shared").unwrap();
        assert!(shared.scales_independently_of_parent(Some(&tree.root)));
        assert!(!tree.root.scales_independently_of_parent(None));
    }

    fn named(id: &str, kind: &str, name: &str, x: f64, y: f64) -> Node {
        let mut n = node_at(id, x, y);
        n.kind = kind.into();
        n.name = name.into();
        n
    }

    /// Two "Card" rectangles on each frame pair in sibling order, not by
    /// nearest position. A different kind with the same name still dissolves.
    #[test]
    fn duplicate_names_interpolate_in_sibling_order() {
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
        let mut old = sample_node("old", "frame");
        old.children = vec!["a".into(), "b".into(), "shape".into()];
        let mut new = sample_node("new", "frame");
        new.children = vec!["c".into(), "d".into(), "blob".into()];
        doc.nodes.insert("old".into(), old);
        doc.nodes.insert("new".into(), new);
        doc.nodes
            .insert("a".into(), named("a", "rectangle", "Card", 0., 0.));
        doc.nodes
            .insert("b".into(), named("b", "rectangle", "Card", 0., 100.));
        doc.nodes
            .insert("c".into(), named("c", "rectangle", "Card", 0., 80.));
        doc.nodes
            .insert("d".into(), named("d", "rectangle", "Card", 0., 20.));
        doc.nodes
            .insert("shape".into(), named("shape", "rectangle", "Badge", 4., 4.));
        let mut blob = sample_node("blob", "ellipse");
        blob.name = "Badge".into();
        blob.transform = Transform([1., 0., 0., 1., 4., 40.]);
        doc.nodes.insert("blob".into(), blob);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["old".into(), "new".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        let mid = PlanTree::sample_document(&doc, "old", "new", 0.5).unwrap();
        assert!(
            (mid.nodes["c"].transform.0[5] - 40.).abs() < 1e-9,
            "first Card"
        );
        assert!(
            (mid.nodes["d"].transform.0[5] - 60.).abs() < 1e-9,
            "second Card"
        );
        assert!((mid.nodes["c"].opacity - 1.).abs() < 1e-9);
        assert!((mid.nodes["blob"].transform.0[5] - 40.).abs() < 1e-9);
        assert!(
            (mid.nodes["blob"].opacity - 0.5).abs() < 1e-9,
            "different kinds dissolve"
        );
    }

    #[test]
    fn sample_document_succeeds_with_hug_auto_layout_frame_on_another_page() {
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 34,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut old = sample_node("old", "frame");
        old.children = vec!["a".into()];
        let mut new = sample_node("new", "frame");
        new.children = vec!["b".into()];
        let mut a = node_at("a", 0., 0.);
        a.name = "Card".into();
        let mut b = node_at("b", 40., 20.);
        b.name = "Card".into();
        doc.nodes.insert("old".into(), old);
        doc.nodes.insert("new".into(), new);
        doc.nodes.insert("a".into(), a);
        doc.nodes.insert("b".into(), b);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            variable_modes: Default::default(),
            id: "page_1".into(),
            name: "Main".into(),
            children: vec!["old".into(), "new".into()],
            background: "#ffffff".into(),
        });

        let mut hug = sample_node("hug_banner", "frame");
        hug.layout = Some(
            serde_json::from_value(serde_json::json!({
                "mode": "horizontal",
                "gap": 8.0,
                "lineGap": 0.0,
                "padding": [4.0, 4.0, 4.0, 4.0],
                "align": "center",
                "justify": "start",
                "wrap": false,
                "columns": 1,
                "fillRows": false
            }))
            .unwrap(),
        );
        hug.sizing = Some(crate::layout::Sizing {
            width: crate::layout::SizeMode::Hug,
            height: crate::layout::SizeMode::Hug,
            ..Default::default()
        });
        hug.children = vec!["hug_child".into()];
        doc.nodes.insert("hug_banner".into(), hug);
        doc.nodes
            .insert("hug_child".into(), node_at("hug_child", 0., 0.));
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            variable_modes: Default::default(),
            id: "page_2".into(),
            name: "Components".into(),
            children: vec!["hug_banner".into()],
            background: "#ffffff".into(),
        });

        let sampled = PlanTree::sample_document(&doc, "old", "new", 0.5)
            .expect("Hug Auto Layout frame on another page must not crash Smart Animate");
        let sampled_hug = &sampled.nodes["hug_banner"];
        assert!(sampled_hug.layout.is_none());
        let sizing = sampled_hug.sizing.as_ref().expect("sizing retained");
        assert_eq!(sizing.width, crate::layout::SizeMode::Fixed);
        assert_eq!(sizing.height, crate::layout::SizeMode::Fixed);
    }

    fn root_pair_doc(old: Node, new: Node) -> Document {
        let old_id = old.id.clone();
        let new_id = new.id.clone();
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 38,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        doc.nodes.insert(old_id.clone(), old);
        doc.nodes.insert(new_id.clone(), new);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec![old_id, new_id],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        doc
    }

    #[test]
    fn smart_animate_cross_kind_root_clears_ellipse_arc_and_polygon_corner_radius() {
        let mut ellipse = sample_node("a", "ellipse");
        ellipse.arc = Some(crate::scene::EllipseArc {
            start_angle: 0.,
            sweep_angle: 3.14,
            inner_radius: 0.2,
        });
        let frame = sample_node("b", "frame");
        let doc = root_pair_doc(ellipse, frame);
        let mid = PlanTree::sample_document(&doc, "a", "b", 0.5)
            .expect("cross-kind root with ellipse arc must sample");
        assert!(mid.nodes["b"].arc.is_none());
        assert_eq!(mid.nodes["b"].corner_radius, 0.);

        // Incompatible fills take the root fallback path; arc/corner still clear.
        let mut old_ellipse = sample_node("a", "ellipse");
        old_ellipse.arc = Some(crate::scene::EllipseArc {
            start_angle: 0.,
            sweep_angle: 3.14,
            inner_radius: 0.2,
        });
        old_ellipse.corner_radius = 5.;
        old_ellipse.fills = vec![
            serde_json::from_value(
                serde_json::json!({"kind":"solid","color":"#ff0000","blend":"normal"}),
            )
            .unwrap(),
        ];
        let mut frame = sample_node("b", "frame");
        frame.fills = vec![
            serde_json::from_value(
                serde_json::json!({"kind":"solid","color":"#0000ff","blend":"multiply"}),
            )
            .unwrap(),
        ];
        let doc = root_pair_doc(old_ellipse, frame);
        let mid = PlanTree::sample_document(&doc, "a", "b", 0.5)
            .expect("incompatible cross-kind fallback must stay valid");
        assert!(mid.nodes["b"].arc.is_none());
        assert_eq!(mid.nodes["b"].corner_radius, 0.);

        let mut polygon = sample_node("a", "polygon");
        polygon.points = 6;
        polygon.corner_radius = 12.;
        let frame = sample_node("b", "frame");
        let doc = root_pair_doc(polygon, frame);
        let mid = PlanTree::sample_document(&doc, "a", "b", 0.5)
            .expect("cross-kind root with polygon corner radius must sample");
        assert_eq!(mid.nodes["b"].corner_radius, 0.);
    }

    #[test]
    fn smart_animate_root_fallback_uses_full_paint_and_effect_compatibility() {
        let mut old = sample_node("a", "frame");
        old.fills = vec![
            serde_json::from_value(
                serde_json::json!({"kind":"solid","color":"#ff0000","blend":"normal"}),
            )
            .unwrap(),
        ];
        let mut new = sample_node("b", "frame");
        new.fills = vec![
            serde_json::from_value(
                serde_json::json!({"kind":"solid","color":"#0000ff","blend":"multiply"}),
            )
            .unwrap(),
        ];
        let doc = root_pair_doc(old, new);
        let mid = PlanTree::sample_document(&doc, "a", "b", 0.5).unwrap();
        assert_eq!(mid.nodes["b"].fills[0].blend, "multiply");

        let mut old = sample_node("a", "frame");
        old.effects = vec![serde_json::from_value(serde_json::json!({
            "kind":"blur",
            "radius":4.,
            "color":"#000000",
            "gradientBlur":{"start":[0.,0.],"end":[1.,1.],"startCount":1.,"endCount":1.,"smooth":false}
        }))
        .unwrap()];
        let mut new = sample_node("b", "frame");
        new.effects = vec![serde_json::from_value(serde_json::json!({
            "kind":"blur",
            "radius":4.,
            "color":"#000000",
            "gradientBlur":{"start":[0.,0.],"end":[1.,1.],"startCount":1.,"endCount":1.,"smooth":true}
        }))
        .unwrap()];
        let doc = root_pair_doc(old, new);
        let mid = PlanTree::sample_document(&doc, "a", "b", 0.5).unwrap();
        assert!(
            mid.nodes["b"].effects[0]
                .gradient_blur
                .as_ref()
                .unwrap()
                .smooth
        );
    }

    #[test]
    fn retired_background_stays_below_matched_foreground_and_preserves_order_6664() {
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 38,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut screen_a = sample_node("screen_a", "frame");
        screen_a.children = vec![
            "old_bg_1".into(),
            "old_bg_2".into(),
            "card_a".into(),
            "old_top".into(),
        ];
        let mut screen_b = sample_node("screen_b", "frame");
        screen_b.children = vec!["new_bg".into(), "card_b".into(), "new_top".into()];

        let mut card_a = named("card_a", "frame", "Card", 20., 20.);
        card_a.children = vec!["old_inner_bg".into(), "inner_icon_a".into()];
        let mut card_b = named("card_b", "frame", "Card", 20., 60.);
        card_b.children = vec!["new_inner_bg".into(), "inner_icon_b".into()];

        doc.nodes.insert("screen_a".into(), screen_a);
        doc.nodes.insert("screen_b".into(), screen_b);
        doc.nodes
            .insert("old_bg_1".into(), named("old_bg_1", "rectangle", "OldBg1", 0., 0.));
        doc.nodes
            .insert("old_bg_2".into(), named("old_bg_2", "rectangle", "OldBg2", 0., 0.));
        doc.nodes.insert("card_a".into(), card_a);
        doc.nodes
            .insert("old_top".into(), named("old_top", "rectangle", "OldTop", 0., 0.));
        doc.nodes
            .insert("new_bg".into(), named("new_bg", "rectangle", "NewBg", 0., 0.));
        doc.nodes.insert("card_b".into(), card_b);
        doc.nodes
            .insert("new_top".into(), named("new_top", "rectangle", "NewTop", 0., 0.));
        doc.nodes.insert(
            "old_inner_bg".into(),
            named("old_inner_bg", "rectangle", "OldInnerBg", 0., 0.),
        );
        doc.nodes.insert(
            "inner_icon_a".into(),
            named("inner_icon_a", "rectangle", "Icon", 4., 4.),
        );
        doc.nodes.insert(
            "new_inner_bg".into(),
            named("new_inner_bg", "rectangle", "NewInnerBg", 0., 0.),
        );
        doc.nodes.insert(
            "inner_icon_b".into(),
            named("inner_icon_b", "rectangle", "Icon", 12., 4.),
        );
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["screen_a".into(), "screen_b".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });

        let sampled = PlanTree::sample_document(&doc, "screen_a", "screen_b", 0.25).unwrap();
        let order = &sampled.nodes["screen_b"].children;
        let idx = |id: &str| order.iter().position(|c| c == id).unwrap();
        assert!(idx("old_bg_1") < idx("old_bg_2"), "relative retired order preserved: {order:?}");
        assert!(idx("old_bg_2") < idx("card_b"), "retiring backgrounds stay below matched Card: {order:?}");
        assert!(idx("card_b") < idx("old_top"), "retiring foreground stays above matched Card: {order:?}");
        assert!((sampled.nodes["old_bg_1"].opacity - 0.75).abs() < 1e-9);
        assert!((sampled.nodes["new_bg"].opacity - 0.25).abs() < 1e-9);
        assert!((sampled.nodes["card_b"].opacity - 1.0).abs() < 1e-9);

        let nested_order = &sampled.nodes["card_b"].children;
        let nidx = |id: &str| nested_order.iter().position(|c| c == id).unwrap();
        assert!(
            nidx("old_inner_bg") < nidx("inner_icon_b"),
            "nested retiring background stays below matched Icon: {nested_order:?}"
        );
    }

    #[test]
    fn smart_animate_morphs_line_to_curve_and_vector_geometry_and_falls_back_on_mismatch() {
        use crate::math::Point;
        use crate::scene::{Edge, Network, Vertex};
        use crate::vector_geometry::{Curve, VectorGeometry};

        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 38,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut frame_a = sample_node("frame_a", "frame");
        frame_a.children = vec!["net_a".into(), "vg_a".into(), "mismatch_a".into()];
        let mut frame_b = sample_node("frame_b", "frame");
        frame_b.children = vec!["net_b".into(), "vg_b".into(), "mismatch_b".into()];

        let straight = Network {
            filled_faces: None,
            curve_modes: None,
            fill_rule: "nonzero".into(),
            vertices: vec![
                Vertex { id: "v0".into(), x: 0.0, y: 0.0 },
                Vertex { id: "v1".into(), x: 60.0, y: 0.0 },
                Vertex { id: "v2".into(), x: 60.0, y: 60.0 },
            ],
            edges: vec![
                Edge { id: "e0".into(), from: "v0".into(), to: "v1".into(), c1: None, c2: None },
                Edge { id: "e1".into(), from: "v1".into(), to: "v2".into(), c1: None, c2: None },
                Edge { id: "e2".into(), from: "v2".into(), to: "v0".into(), c1: None, c2: None },
            ],
        };
        let mut curved = straight.clone();
        curved.edges[0].c1 = Some(Point::new(20.0, 40.0));
        curved.edges[0].c2 = Some(Point::new(40.0, 40.0));

        let mut net_a = named("net_a", "vector", "NetShape", 0., 0.);
        net_a.network = Some(std::sync::Arc::new(straight));
        let mut net_b = named("net_b", "vector", "NetShape", 0., 0.);
        net_b.network = Some(std::sync::Arc::new(curved));

        let mut vg_a = named("vg_a", "vector", "GeomShape", 0., 0.);
        vg_a.vector_geometry = Some(std::sync::Arc::new(VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Line([60.0, 0.0]),
                Curve::Line([60.0, 60.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        }));
        let mut vg_b = named("vg_b", "vector", "GeomShape", 0., 0.);
        vg_b.vector_geometry = Some(std::sync::Arc::new(VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Cubic([20.0, 40.0, 40.0, 40.0, 60.0, 0.0]),
                Curve::Line([60.0, 60.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        }));

        let mut mismatch_a = named("mismatch_a", "vector", "Different", 10., 0.);
        mismatch_a.vector_geometry = vg_a.vector_geometry.clone();
        let mut mismatch_b = named("mismatch_b", "vector", "Different", 50., 0.);
        let mismatch_target = VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Line([60.0, 0.0]),
                Curve::Line([60.0, 60.0]),
                Curve::Line([0.0, 60.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        };
        mismatch_b.vector_geometry = Some(std::sync::Arc::new(mismatch_target.clone()));

        for n in [frame_a, frame_b, net_a, net_b, vg_a, vg_b, mismatch_a, mismatch_b] {
            doc.nodes.insert(n.id.clone(), n);
        }
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["frame_a".into(), "frame_b".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });

        let mid = PlanTree::sample_document(&doc, "frame_a", "frame_b", 0.5).unwrap();
        let edge0 = &mid.nodes["net_b"].network.as_ref().unwrap().edges[0];
        assert!((edge0.c1.unwrap().x - 20.0).abs() < 1e-6);
        assert!((edge0.c1.unwrap().y - 20.0).abs() < 1e-6);
        assert!((edge0.c2.unwrap().x - 40.0).abs() < 1e-6);
        assert!((edge0.c2.unwrap().y - 20.0).abs() < 1e-6);
        match mid.nodes["vg_b"].vector_geometry.as_ref().unwrap().fill[1] {
            Curve::Cubic([x1, y1, x2, y2, ex, ey]) => {
                assert!((x1 - 20.0).abs() < 1e-6 && (y1 - 20.0).abs() < 1e-6);
                assert!((x2 - 40.0).abs() < 1e-6 && (y2 - 20.0).abs() < 1e-6);
                assert!((ex - 60.0).abs() < 1e-6 && ey.abs() < 1e-6);
            }
            ref other => panic!("expected interpolated Cubic on vectorGeometry, got {other:?}"),
        }

        // Topology mismatch falls back cleanly to target geometry while still interpolating transform.
        let fallen_back = &mid.nodes["mismatch_b"];
        assert_eq!(
            fallen_back.vector_geometry.as_deref(),
            Some(&mismatch_target)
        );
        assert!((fallen_back.transform.0[4] - 30.0).abs() < 1e-6);
    }
}
