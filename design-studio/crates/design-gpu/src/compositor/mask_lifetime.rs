//! Conservative per-scene mask lifetime pre-scan for immediate texture release.
//!
//! Previously `Compositor::masks` cached every fill and stroke mask until
//! `Frame::drop`, pinning thousands of Metal/DX12/Vulkan textures across the
//! entire frame and defeating intra-frame texture and bind-group reuse.
//!
//! `MaskLifetimes::from_scene` performs one O(N) pass over `scene.nodes` before
//! drawing starts to identify paths referenced by exactly one node (and never
//! shared with another node, another stroke, a repeated scene-graph visit, or
//! an `optical_prefix_next` two-pass subtree). Single-use fill masks are
//! released when their owning node completes (after fills, children, strokes,
//! effects, and backdrop replacement); single-use stroke masks are released
//! immediately after that stroke paints. Any shared or revisited path stays
//! conservatively pinned for the frame so cross-node cache hits and aliasing
//! safety are 100% preserved.

use crate::mask_key::MaskKey;
use futureox_design_kernel::gpu::{GpuPath, GpuScene};
use rustc_hash::{FxHashMap, FxHashSet};

/// Sample-independent identity of a path's mask entry in `Compositor::masks`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum PathMaskKey {
    Area {
        first: u32,
        count: u32,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    },
    Analytic {
        first: u32,
        count: u32,
        evenodd: bool,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    },
}

impl PathMaskKey {
    pub(crate) fn from_path(p: &GpuPath) -> Option<Self> {
        if let Some(area) = &p.area {
            return Some(Self::Area {
                first: area.first,
                count: area.count,
                x: p.rect.x,
                y: p.rect.y,
                w: p.rect.w,
                h: p.rect.h,
            });
        }
        let analytic = p.analytic.as_ref()?;
        Some(Self::Analytic {
            first: analytic.first,
            count: analytic.count,
            evenodd: p.rule == "evenodd",
            x: p.rect.x,
            y: p.rect.y,
            w: p.rect.w,
            h: p.rect.h,
        })
    }

    #[inline]
    pub(crate) fn to_mask_key(self, sample: usize) -> MaskKey {
        match self {
            Self::Area {
                first,
                count,
                x,
                y,
                w,
                h,
            } => MaskKey::Area {
                sample: sample as u32,
                first,
                count,
                x,
                y,
                w,
                h,
            },
            Self::Analytic {
                first,
                count,
                evenodd,
                x,
                y,
                w,
                h,
            } => MaskKey::Analytic {
                sample: sample as u32,
                first,
                count,
                evenodd,
                x,
                y,
                w,
                h,
            },
        }
    }
}

/// Pre-scanned path mask reference counts for one scene render.
pub(crate) struct MaskLifetimes {
    counts: FxHashMap<PathMaskKey, u32>,
}

impl MaskLifetimes {
    pub(crate) fn from_scene(scene: &GpuScene) -> Self {
        let mut node_refs: FxHashMap<&str, u32> = FxHashMap::default();
        for root in &scene.roots {
            *node_refs.entry(root.as_str()).or_insert(0) += 1;
        }
        for node in scene.nodes.values() {
            if let Some(mask_id) = &node.mask_id {
                *node_refs.entry(mask_id.as_str()).or_insert(0) += 1;
            }
            for child in &node.children {
                if node.mask_id.as_deref() != Some(child.as_str()) {
                    *node_refs.entry(child.as_str()).or_insert(0) += 1;
                }
            }
        }

        // Nodes participating in `optical_prefix_next` (and their descendants)
        // can be re-evaluated with `omit_optics = true` onto the optical prefix
        // surface; pin their masks so the second pass hits warm cache entries.
        let mut optical_revisited: FxHashSet<&str> = FxHashSet::default();
        let mut stack: Vec<&str> = scene
            .nodes
            .iter()
            .filter_map(|(id, node)| node.optical_prefix_next.is_some().then_some(id.as_str()))
            .collect();
        while let Some(id) = stack.pop() {
            if !optical_revisited.insert(id) {
                continue;
            }
            if let Some(node) = scene.nodes.get(id) {
                if let Some(mask_id) = &node.mask_id {
                    stack.push(mask_id.as_str());
                }
                for child in &node.children {
                    stack.push(child.as_str());
                }
            }
        }

        let mut counts: FxHashMap<PathMaskKey, u32> = FxHashMap::default();
        counts.reserve(scene.nodes.len());
        for (id, node) in &scene.nodes {
            let refs = node_refs.get(id.as_str()).copied().unwrap_or(1).max(1);
            let weight = if optical_revisited.contains(id.as_str()) {
                refs.saturating_mul(2).max(2)
            } else {
                refs
            };
            if let Some(key) = PathMaskKey::from_path(&node.fill) {
                let entry = counts.entry(key).or_insert(0);
                *entry = entry.saturating_add(weight);
            }
            for stroke in &node.strokes {
                if let Some(key) = PathMaskKey::from_path(&stroke.path) {
                    let entry = counts.entry(key).or_insert(0);
                    *entry = entry.saturating_add(weight);
                }
            }
        }
        Self { counts }
    }

    /// Returns `Some(key)` iff `path` is referenced by at most one single-visit
    /// path site in the entire scene and can be released once that owner ends.
    #[inline]
    pub(crate) fn single_use_key(&self, path: &GpuPath) -> Option<PathMaskKey> {
        let key = PathMaskKey::from_path(path)?;
        (self.counts.get(&key) == Some(&1)).then_some(key)
    }

    #[cfg(test)]
    pub(crate) fn is_single_use(&self, path: &GpuPath) -> bool {
        self.single_use_key(path).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::{Engine, RenderOptions};
    use serde_json::{Value, json};

    fn compile(children: Value, nodes: Value) -> GpuScene {
        let document = json!({
            "schemaVersion": 1, "id": "d", "name": "mask lifetime",
            "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
            "nodes": nodes
        });
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 240, "height": 160, "transparent": true,
            "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        engine.compile_gpu(&options).unwrap()
    }

    #[test]
    fn distinct_fill_and_stroke_paths_are_single_use() {
        let scene = compile(
            json!(["a", "b"]),
            json!({
                "a": {"id":"a","kind":"rectangle","transform":[1,0,0,1,8,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}],
                    "strokes":[{"paint":{"kind":"solid","color":"#111111"},"width":2.}]},
                "b": {"id":"b","kind":"rectangle","transform":[1,0,0,1,80,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#cc5533"}]}
            }),
        );
        let lifetimes = MaskLifetimes::from_scene(&scene);
        assert!(lifetimes.is_single_use(&scene.nodes["a"].fill));
        assert!(lifetimes.is_single_use(&scene.nodes["a"].strokes[0].path));
        assert!(lifetimes.is_single_use(&scene.nodes["b"].fill));
    }

    #[test]
    fn shared_path_between_nodes_stays_pinned() {
        let mut scene = compile(
            json!(["a", "b"]),
            json!({
                "a": {"id":"a","kind":"rectangle","transform":[1,0,0,1,8,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}]},
                "b": {"id":"b","kind":"rectangle","transform":[1,0,0,1,80,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#cc5533"}]}
            }),
        );
        let shared = scene.nodes["a"].fill.clone();
        scene.nodes.get_mut("b").unwrap().fill = shared;
        let lifetimes = MaskLifetimes::from_scene(&scene);
        assert!(!lifetimes.is_single_use(&scene.nodes["a"].fill));
        assert!(!lifetimes.is_single_use(&scene.nodes["b"].fill));
    }

    #[test]
    fn optical_prefix_node_and_children_stay_pinned() {
        let mut scene = compile(
            json!(["grp"]),
            json!({
                "grp": {"id":"grp","kind":"frame","clip":true,"transform":[1,0,0,1,8,8],"width":100,"height":80,
                    "fills":[{"kind":"solid","color":"#ffffff"}],"children":["child"]},
                "child": {"id":"child","kind":"rectangle","transform":[1,0,0,1,12,12],"width":30,"height":20,
                    "fills":[{"kind":"solid","color":"#336699"}]}
            }),
        );
        let normal = MaskLifetimes::from_scene(&scene);
        assert!(normal.is_single_use(&scene.nodes["grp"].fill));
        assert!(normal.is_single_use(&scene.nodes["child"].fill));

        scene.nodes.get_mut("grp").unwrap().optical_prefix_next = Some("other".into());
        let pinned = MaskLifetimes::from_scene(&scene);
        assert!(!pinned.is_single_use(&scene.nodes["grp"].fill));
        assert!(!pinned.is_single_use(&scene.nodes["child"].fill));
    }

    #[test]
    fn duplicate_graph_reference_stays_pinned() {
        let mut scene = compile(
            json!(["a"]),
            json!({
                "a": {"id":"a","kind":"rectangle","transform":[1,0,0,1,8,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}]}
            }),
        );
        scene.roots.push("a".into());
        let lifetimes = MaskLifetimes::from_scene(&scene);
        assert!(!lifetimes.is_single_use(&scene.nodes["a"].fill));
    }

    #[test]
    fn fill_and_stroke_sharing_same_path_stay_pinned() {
        let mut scene = compile(
            json!(["a"]),
            json!({
                "a": {"id":"a","kind":"rectangle","transform":[1,0,0,1,8,8],"width":40,"height":30,
                    "fills":[{"kind":"solid","color":"#336699"}],
                    "strokes":[{"paint":{"kind":"solid","color":"#111111"},"width":2.}]}
            }),
        );
        let fill_copy = scene.nodes["a"].fill.clone();
        scene.nodes.get_mut("a").unwrap().strokes[0].path = fill_copy;
        let lifetimes = MaskLifetimes::from_scene(&scene);
        assert!(!lifetimes.is_single_use(&scene.nodes["a"].fill));
        assert!(!lifetimes.is_single_use(&scene.nodes["a"].strokes[0].path));
    }
}
