//! Document-to-GPU compute scene extractor and incremental transform diff bridge.
//!
//! Converts an authored [`Document`] page into flat, topological depth-sorted
//! GPU storage arrays (`nodes`, `primitives`, and packed Slug quadratic curve +
//! band tables for text nodes) while supporting $O(K)$ incremental local
//! transform diffing without re-extracting unmodified scene geometry.

use crate::{
    font::Fonts,
    path::Command,
    scene::{Document, Node, Paint},
};
use futureox_design_text::slug_curves::{
    DEFAULT_CUBIC_TOLERANCE, MAX_SLUG_BANDS, SlugBandHeader, SlugCurveError, SlugCurveSink,
    SlugQuadraticCurve,
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fmt,
};

/// Upper bound on extracted nodes per page to prevent unbounded GPU allocations.
pub const MAX_COMPUTE_SCENE_NODES: usize = 1_000_000;

/// Bitflags packed into [`GpuSceneNode::flags`].
pub const GPU_NODE_FLAG_VISIBLE: u32 = 1 << 0;
pub const GPU_NODE_FLAG_CLIPS_CONTENT: u32 = 1 << 1;
pub const GPU_NODE_FLAG_HAS_EFFECTS: u32 = 1 << 2;

/// Sentinel index indicating no parent (`-1`) or no associated Slug record.
pub const GPU_NO_PARENT: i32 = -1;
pub const GPU_NO_SLUG_RECORD: u32 = u32::MAX;

/// Structured error returned by [`ExtractedComputeScene::from_document`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SceneBridgeError {
    PageNotFound,
    MissingNode,
    CycleDetected,
    NodeBudgetExceeded { count: usize, limit: usize },
    SlugExtractionFailed(SlugCurveError),
}

impl fmt::Display for SceneBridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PageNotFound => f.write_str("target page not found in document"),
            Self::MissingNode => f.write_str("referenced child node missing from document"),
            Self::CycleDetected => f.write_str("cycle detected in page node hierarchy"),
            Self::NodeBudgetExceeded { count, limit } => {
                write!(f, "scene node count {count} exceeds compute budget {limit}")
            }
            Self::SlugExtractionFailed(err) => write!(f, "slug curve extraction failed: {err}"),
        }
    }
}

impl std::error::Error for SceneBridgeError {}

/// Primitive discriminant packed into [`GpuScenePrimitive::kind`].
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpuPrimitiveKind {
    RoundedRect = 0,
    Ellipse = 1,
    SlugText = 2,
    FallbackPath = 3,
}

/// Topological depth-sorted node header ready for GPU compute transform propagation.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GpuSceneNode {
    pub parent: i32,
    pub depth: u32,
    pub prim_start: u32,
    pub prim_count: u32,
    pub local_transform: [f32; 6],
    pub local_bounds: [f32; 4],
    pub opacity: f32,
    pub flags: u32,
}

/// Draw primitive associated with a single [`GpuSceneNode`].
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GpuScenePrimitive {
    pub node_slot: u32,
    pub kind: u32,
    pub bounds: [f32; 4],
    pub radii: [f32; 4],
    pub rgba: [f32; 4],
    pub slug_record: u32,
}

/// Packed Slug quadratic curve + horizontal/vertical band slice inside the
/// contiguous scene-wide GPU buffers.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GpuSlugTextRecord {
    pub curve_offset: u32,
    pub curve_count: u32,
    pub h_band_offset: u32,
    pub h_band_count: u32,
    pub v_band_offset: u32,
    pub v_band_count: u32,
    pub band_index_offset: u32,
    pub bounds: [f32; 4],
    pub h_band_scale: f32,
    pub h_band_offset_f: f32,
    pub v_band_scale: f32,
    pub v_band_offset_f: f32,
}

/// Sparse $O(K)$ local-transform update payload for GPU buffer patching.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TransformUpdate {
    pub slot: u32,
    pub local_transform: [f32; 6],
}

/// Contiguous, depth-sorted GPU compute scene extracted from one document page.
#[derive(Clone, Debug, PartialEq)]
pub struct ExtractedComputeScene {
    pub nodes: Vec<GpuSceneNode>,
    /// Inclusive-exclusive `[start, end)` slot range for each tree depth level,
    /// enabling race-free wave-per-depth GPU compute transform propagation.
    pub depth_ranges: Vec<(u32, u32)>,
    pub node_ids: Vec<String>,
    pub node_slot_by_id: HashMap<String, u32>,
    pub primitives: Vec<GpuScenePrimitive>,
    pub slug_records: Vec<GpuSlugTextRecord>,
    pub slug_curves: Vec<SlugQuadraticCurve>,
    pub slug_bands: Vec<SlugBandHeader>,
    pub slug_band_indices: Vec<u32>,
}

impl ExtractedComputeScene {
    /// Extracts a page from `doc` into topological depth-sorted GPU arrays.
    /// When `fonts` is provided, visible text nodes have their shaped outlines
    /// compiled directly into Slug quadratic curve & band buffers.
    pub fn from_document(
        doc: &Document,
        page_id: &str,
        fonts: Option<&Fonts>,
    ) -> Result<Self, SceneBridgeError> {
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == page_id)
            .ok_or(SceneBridgeError::PageNotFound)?;

        let mut scene = Self {
            nodes: Vec::new(),
            depth_ranges: Vec::new(),
            node_ids: Vec::new(),
            node_slot_by_id: HashMap::new(),
            primitives: Vec::new(),
            slug_records: Vec::new(),
            slug_curves: Vec::new(),
            slug_bands: Vec::new(),
            slug_band_indices: Vec::new(),
        };

        let mut visited: HashSet<&str> = HashSet::new();
        let mut queue: VecDeque<(&str, i32, u32)> = VecDeque::new();
        for root_id in &page.children {
            if !visited.insert(root_id.as_str()) {
                return Err(SceneBridgeError::CycleDetected);
            }
            queue.push_back((root_id.as_str(), GPU_NO_PARENT, 0));
        }

        while let Some((node_id, parent_slot, depth)) = queue.pop_front() {
            let node = doc
                .nodes
                .get(node_id)
                .ok_or(SceneBridgeError::MissingNode)?;
            let next_count = scene.nodes.len() + 1;
            if next_count > MAX_COMPUTE_SCENE_NODES {
                return Err(SceneBridgeError::NodeBudgetExceeded {
                    count: next_count,
                    limit: MAX_COMPUTE_SCENE_NODES,
                });
            }

            let slot = scene.nodes.len() as u32;
            let depth_idx = depth as usize;
            if scene.depth_ranges.len() <= depth_idx {
                scene.depth_ranges.push((slot, slot + 1));
            } else {
                scene.depth_ranges[depth_idx].1 = slot + 1;
            }

            let prim_start = scene.primitives.len() as u32;
            scene.emit_node_primitives(slot, node, fonts)?;
            let prim_count = scene.primitives.len() as u32 - prim_start;

            let mut flags = 0u32;
            if node.visible {
                flags |= GPU_NODE_FLAG_VISIBLE;
            }
            if node.clip || node.mask || node.mask_chain.is_some() || node.sketch_fade.is_some() {
                flags |= GPU_NODE_FLAG_CLIPS_CONTENT;
            }
            if node.effects.iter().any(|e| e.visible) {
                flags |= GPU_NODE_FLAG_HAS_EFFECTS;
            }

            scene.nodes.push(GpuSceneNode {
                parent: parent_slot,
                depth,
                prim_start,
                prim_count,
                local_transform: transform_to_f32(&node.transform.0),
                local_bounds: [0.0, 0.0, node.width as f32, node.height as f32],
                opacity: node.opacity as f32,
                flags,
            });
            scene.node_ids.push(node.id.clone());
            scene.node_slot_by_id.insert(node.id.clone(), slot);

            for child_id in &node.children {
                if !visited.insert(child_id.as_str()) {
                    return Err(SceneBridgeError::CycleDetected);
                }
                queue.push_back((child_id.as_str(), slot as i32, depth + 1));
            }
        }

        Ok(scene)
    }

    /// Scans all extracted slots against `after` and returns only nodes whose
    /// local affine transform changed bit-for-bit.
    pub fn diff_transform_updates(&self, after: &Document) -> Vec<TransformUpdate> {
        let mut updates = Vec::new();
        for (slot, id) in self.node_ids.iter().enumerate() {
            let Some(node) = after.nodes.get(id) else {
                continue;
            };
            let next = transform_to_f32(&node.transform.0);
            if !transforms_bit_equal(self.nodes[slot].local_transform, next) {
                updates.push(TransformUpdate {
                    slot: slot as u32,
                    local_transform: next,
                });
            }
        }
        updates
    }

    /// True $O(K)$ sparse transform diff when the caller already knows the
    /// mutated node IDs `dirty_ids`.
    pub fn diff_transform_updates_for_ids(
        &self,
        after: &Document,
        dirty_ids: &[&str],
    ) -> Vec<TransformUpdate> {
        let mut updates = Vec::with_capacity(dirty_ids.len());
        for &id in dirty_ids {
            let Some(&slot) = self.node_slot_by_id.get(id) else {
                continue;
            };
            let Some(node) = after.nodes.get(id) else {
                continue;
            };
            let next = transform_to_f32(&node.transform.0);
            if !transforms_bit_equal(self.nodes[slot as usize].local_transform, next) {
                updates.push(TransformUpdate {
                    slot,
                    local_transform: next,
                });
            }
        }
        updates
    }

    /// Applies sparse transform updates in place to keep host state synced with GPU buffers.
    pub fn apply_transform_updates(&mut self, updates: &[TransformUpdate]) {
        for update in updates {
            if let Some(node) = self.nodes.get_mut(update.slot as usize) {
                node.local_transform = update.local_transform;
            }
        }
    }

    /// Evaluates world transforms wave-by-wave across `depth_ranges`, mirroring
    /// the race-free per-depth GPU compute shader dispatch.
    pub fn compute_world_transforms(&self) -> Vec<[f32; 6]> {
        let mut world = vec![[1.0, 0.0, 0.0, 1.0, 0.0, 0.0]; self.nodes.len()];
        for &(start, end) in &self.depth_ranges {
            for slot in start as usize..end as usize {
                let node = &self.nodes[slot];
                world[slot] = if node.parent < 0 {
                    node.local_transform
                } else {
                    concat_f32(world[node.parent as usize], node.local_transform)
                };
            }
        }
        world
    }

    fn emit_node_primitives(
        &mut self,
        slot: u32,
        node: &Node,
        fonts: Option<&Fonts>,
    ) -> Result<(), SceneBridgeError> {
        if !node.visible {
            return Ok(());
        }
        let rgba = first_visible_solid_rgba(&node.fills).unwrap_or([0.0, 0.0, 0.0, 1.0]);
        let radii = resolve_node_radii(node);
        let bounds = [0.0, 0.0, node.width as f32, node.height as f32];

        if node.kind == "text" {
            let slug_record = if let Some(fonts) = fonts {
                self.extract_text_slug_record(node, fonts)?
            } else {
                GPU_NO_SLUG_RECORD
            };
            self.primitives.push(GpuScenePrimitive {
                node_slot: slot,
                kind: GpuPrimitiveKind::SlugText as u32,
                bounds,
                radii: [0.0; 4],
                rgba,
                slug_record,
            });
            return Ok(());
        }

        if first_visible_solid_rgba(&node.fills).is_none() {
            return Ok(());
        }

        let kind = match node.kind.as_str() {
            "rectangle" | "frame" | "component" | "instance" | "section" => {
                GpuPrimitiveKind::RoundedRect
            }
            "ellipse" => GpuPrimitiveKind::Ellipse,
            _ => GpuPrimitiveKind::FallbackPath,
        };
        self.primitives.push(GpuScenePrimitive {
            node_slot: slot,
            kind: kind as u32,
            bounds,
            radii,
            rgba,
            slug_record: GPU_NO_SLUG_RECORD,
        });
        Ok(())
    }

    fn extract_text_slug_record(
        &mut self,
        node: &Node,
        fonts: &Fonts,
    ) -> Result<u32, SceneBridgeError> {
        if node.text.trim().is_empty() {
            return Ok(GPU_NO_SLUG_RECORD);
        }
        let Ok(path) = fonts.node_path_shared(node) else {
            return Ok(GPU_NO_SLUG_RECORD);
        };
        if path.commands.is_empty() {
            return Ok(GPU_NO_SLUG_RECORD);
        }

        let mut sink = SlugCurveSink::new(DEFAULT_CUBIC_TOLERANCE);
        for cmd in &path.commands {
            match *cmd {
                Command::Move(p) => sink.push_move(p.x as f32, p.y as f32),
                Command::Line(p) => sink.push_line(p.x as f32, p.y as f32),
                Command::Quad(c, p) => sink.push_quad(c.x as f32, c.y as f32, p.x as f32, p.y as f32),
                Command::Cubic(c0, c1, p) => sink.push_cubic(
                    c0.x as f32,
                    c0.y as f32,
                    c1.x as f32,
                    c1.y as f32,
                    p.x as f32,
                    p.y as f32,
                ),
                Command::Arc {
                    center,
                    radius,
                    start,
                    sweep,
                } => {
                    let steps = ((sweep.abs() / (std::f64::consts::FRAC_PI_4)).ceil() as usize)
                        .clamp(1, 16);
                    for i in 1..=steps {
                        let a = start + sweep * (i as f64 / steps as f64);
                        sink.push_line(
                            (center.x + radius.x * a.cos()) as f32,
                            (center.y + radius.y * a.sin()) as f32,
                        );
                    }
                }
                Command::SmoothCorner(_) => {}
                Command::Close => sink.push_close(),
            }
        }

        let table = match sink.finish_band_table(MAX_SLUG_BANDS) {
            Ok(table) => table,
            Err(SlugCurveError::EmptyOutline) => return Ok(GPU_NO_SLUG_RECORD),
            Err(err) => return Err(SceneBridgeError::SlugExtractionFailed(err)),
        };

        let curve_offset = self.slug_curves.len() as u32;
        let curve_count = table.curves.len() as u32;
        let h_band_offset = self.slug_bands.len() as u32;
        let h_band_count = table.h_bands.len() as u32;
        let v_band_offset = h_band_offset + h_band_count;
        let v_band_count = table.v_bands.len() as u32;
        let band_index_offset = self.slug_band_indices.len() as u32;

        self.slug_curves.extend_from_slice(&table.curves);
        self.slug_bands.extend_from_slice(&table.h_bands);
        self.slug_bands.extend_from_slice(&table.v_bands);
        self.slug_band_indices
            .extend_from_slice(&table.band_curve_indices);

        let record_idx = self.slug_records.len() as u32;
        self.slug_records.push(GpuSlugTextRecord {
            curve_offset,
            curve_count,
            h_band_offset,
            h_band_count,
            v_band_offset,
            v_band_count,
            band_index_offset,
            bounds: table.bounds,
            h_band_scale: table.h_band_scale,
            h_band_offset_f: table.h_band_offset,
            v_band_scale: table.v_band_scale,
            v_band_offset_f: table.v_band_offset,
        });
        Ok(record_idx)
    }
}

#[inline]
fn transform_to_f32(m: &[f64; 6]) -> [f32; 6] {
    [
        m[0] as f32,
        m[1] as f32,
        m[2] as f32,
        m[3] as f32,
        m[4] as f32,
        m[5] as f32,
    ]
}

#[inline]
fn transforms_bit_equal(a: [f32; 6], b: [f32; 6]) -> bool {
    a.iter()
        .zip(b.iter())
        .all(|(x, y)| x.to_bits() == y.to_bits())
}

#[inline]
fn concat_f32(a: [f32; 6], b: [f32; 6]) -> [f32; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

fn resolve_node_radii(node: &Node) -> [f32; 4] {
    if node.radii.iter().any(|&r| r > 0.0) {
        [
            node.radii[0] as f32,
            node.radii[1] as f32,
            node.radii[2] as f32,
            node.radii[3] as f32,
        ]
    } else if node.corner_radius > 0.0 {
        [node.corner_radius as f32; 4]
    } else {
        [0.0; 4]
    }
}

fn first_visible_solid_rgba(fills: &[Paint]) -> Option<[f32; 4]> {
    for paint in fills {
        if !paint.visible || paint.kind != "solid" {
            continue;
        }
        if let Some([r, g, b, a]) = parse_hex_rgba(&paint.color) {
            return Some([r, g, b, (a * paint.opacity as f32).clamp(0.0, 1.0)]);
        }
    }
    None
}

fn parse_hex_rgba(hex: &str) -> Option<[f32; 4]> {
    let raw = hex.strip_prefix('#')?;
    match raw.len() {
        6 => {
            let r = u8::from_str_radix(&raw[0..2], 16).ok()?;
            let g = u8::from_str_radix(&raw[2..4], 16).ok()?;
            let b = u8::from_str_radix(&raw[4..6], 16).ok()?;
            Some([r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, 1.0])
        }
        8 => {
            let r = u8::from_str_radix(&raw[0..2], 16).ok()?;
            let g = u8::from_str_radix(&raw[2..4], 16).ok()?;
            let b = u8::from_str_radix(&raw[4..6], 16).ok()?;
            let a = u8::from_str_radix(&raw[6..8], 16).ok()?;
            Some([
                r as f32 / 255.0,
                g as f32 / 255.0,
                b as f32 / 255.0,
                a as f32 / 255.0,
            ])
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ExtractedComputeScene, GpuPrimitiveKind, SceneBridgeError,
    };
    use crate::{font::Fonts, math::Transform, scene::Document};

    fn make_test_document() -> Document {
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 20,
            "id": "00000001-0000-4000-a000-000000000001",
            "name": "bridge-test",
            "pages": [{
                "id": "00000001-0000-4000-a000-000000000002",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["frame-root"]
            }],
            "nodes": {
                "frame-root": {
                    "id": "frame-root",
                    "kind": "frame",
                    "width": 400,
                    "height": 300,
                    "transform": [1, 0, 0, 1, 100, 50],
                    "clip": true,
                    "fills": [{"kind": "solid", "color": "#112233", "visible": true, "opacity": 1.0}],
                    "children": ["rect-a", "ellipse-b"]
                },
                "rect-a": {
                    "id": "rect-a",
                    "kind": "rectangle",
                    "width": 120,
                    "height": 80,
                    "cornerRadius": 12,
                    "transform": [1, 0, 0, 1, 20, 30],
                    "fills": [{"kind": "solid", "color": "#ff0000", "visible": true, "opacity": 0.5}],
                    "children": ["leaf-c"]
                },
                "ellipse-b": {
                    "id": "ellipse-b",
                    "kind": "ellipse",
                    "width": 60,
                    "height": 60,
                    "transform": [1, 0, 0, 1, 200, 40],
                    "fills": [{"kind": "solid", "color": "#00ff00", "visible": true, "opacity": 1.0}]
                },
                "leaf-c": {
                    "id": "leaf-c",
                    "kind": "rectangle",
                    "width": 30,
                    "height": 20,
                    "transform": [1, 0, 0, 1, 5, 7],
                    "fills": [{"kind": "solid", "color": "#0000ff", "visible": true, "opacity": 1.0}]
                }
            }
        }))
        .expect("valid test document")
    }

    #[test]
    fn extracts_topological_depth_waves_and_sparse_transform_diffs() {
        let mut doc = make_test_document();
        let page_id = "00000001-0000-4000-a000-000000000002";
        let mut scene =
            ExtractedComputeScene::from_document(&doc, page_id, None).expect("extract scene");

        assert_eq!(scene.nodes.len(), 4);
        assert_eq!(scene.depth_ranges, vec![(0, 1), (1, 3), (3, 4)]);
        for (slot, node) in scene.nodes.iter().enumerate() {
            if node.parent >= 0 {
                assert!((node.parent as usize) < slot);
                assert_eq!(node.depth, scene.nodes[node.parent as usize].depth + 1);
            }
        }

        // Verify wave-propagated world transforms match exact Transform::concat.
        let world = scene.compute_world_transforms();
        let leaf_slot = scene.node_slot_by_id["leaf-c"] as usize;
        let expected_leaf = Transform([1., 0., 0., 1., 100., 50.])
            .concat(Transform([1., 0., 0., 1., 20., 30.]))
            .concat(Transform([1., 0., 0., 1., 5., 7.]));
        assert_eq!(world[leaf_slot][4], expected_leaf.0[4] as f32);
        assert_eq!(world[leaf_slot][5], expected_leaf.0[5] as f32);

        // Mutate one node's transform and verify O(K) diff detects only that slot.
        doc.nodes.get_mut("rect-a").unwrap().transform = Transform([1., 0., 0., 1., 45., 60.]);
        let full_diff = scene.diff_transform_updates(&doc);
        let sparse_diff = scene.diff_transform_updates_for_ids(&doc, &["rect-a", "ellipse-b"]);
        assert_eq!(full_diff.len(), 1);
        assert_eq!(full_diff, sparse_diff);
        assert_eq!(full_diff[0].slot, scene.node_slot_by_id["rect-a"]);
        assert_eq!(full_diff[0].local_transform[4], 45.0);
        assert_eq!(full_diff[0].local_transform[5], 60.0);

        scene.apply_transform_updates(&sparse_diff);
        assert!(scene.diff_transform_updates(&doc).is_empty());
        let world_after = scene.compute_world_transforms();
        assert_eq!(world_after[leaf_slot][4], 150.0);
        assert_eq!(world_after[leaf_slot][5], 117.0);
    }

    #[test]
    fn extracts_text_node_into_packed_slug_curve_and_band_buffers() {
        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/lato/Lato-Regular.ttf");
        let font_bytes = std::fs::read(font_path).expect("bundled Lato-Regular.ttf");
        let mut fonts = Fonts::default();
        fonts.load(&font_bytes).expect("load Lato");

        let doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 20,
            "id": "00000001-0000-4000-a000-000000000011",
            "name": "slug-text-bridge",
            "pages": [{
                "id": "00000001-0000-4000-a000-000000000012",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["title-1"]
            }],
            "nodes": {
                "title-1": {
                    "id": "title-1",
                    "kind": "text",
                    "width": 200,
                    "height": 48,
                    "text": "Ag",
                    "fontSize": 32,
                    "fills": [{"kind": "solid", "color": "#222222", "visible": true, "opacity": 1.0}]
                }
            }
        }))
        .expect("valid text document");

        let scene = ExtractedComputeScene::from_document(
            &doc,
            "00000001-0000-4000-a000-000000000012",
            Some(&fonts),
        )
        .expect("extract text scene");
        assert_eq!(scene.primitives.len(), 1);
        assert_eq!(scene.primitives[0].kind, GpuPrimitiveKind::SlugText as u32);
        assert_eq!(scene.primitives[0].slug_record, 0);
        assert_eq!(scene.slug_records.len(), 1);
        let rec = scene.slug_records[0];
        assert!(rec.curve_count > 0);
        assert!(rec.h_band_count > 0);
        assert!(rec.v_band_count > 0);
        assert_eq!(scene.slug_curves.len(), rec.curve_count as usize);
        assert_eq!(
            scene.slug_bands.len(),
            (rec.h_band_count + rec.v_band_count) as usize
        );
        assert!(!scene.slug_band_indices.is_empty());
    }

    #[test]
    fn fails_closed_on_missing_page_and_hierarchy_cycles() {
        let mut doc = make_test_document();
        let err = ExtractedComputeScene::from_document(&doc, "nonexistent", None);
        assert_eq!(err, Err(SceneBridgeError::PageNotFound));

        doc.nodes
            .get_mut("leaf-c")
            .unwrap()
            .children
            .push("frame-root".to_string());
        let cycle = ExtractedComputeScene::from_document(
            &doc,
            "00000001-0000-4000-a000-000000000002",
            None,
        );
        assert_eq!(cycle, Err(SceneBridgeError::CycleDetected));
    }

    #[test]
    fn marks_masked_nodes_as_clipped_so_compute_lane_fails_closed() {
        let mut doc = make_test_document();
        doc.nodes.get_mut("rect-a").unwrap().mask = true;
        doc.nodes.get_mut("rect-a").unwrap().mask_type = Some("shape".into());
        let scene = ExtractedComputeScene::from_document(
            &doc,
            "00000001-0000-4000-a000-000000000002",
            None,
        )
        .expect("extract masked scene");
        let slot = scene.node_slot_by_id["rect-a"] as usize;
        assert_ne!(
            scene.nodes[slot].flags & super::GPU_NODE_FLAG_CLIPS_CONTENT,
            0,
            "masked nodes must carry GPU_NODE_FLAG_CLIPS_CONTENT so the interactive compute lane falls back to the exact compositor"
        );
    }
}
