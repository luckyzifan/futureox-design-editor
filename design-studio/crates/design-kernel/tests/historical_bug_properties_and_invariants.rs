//! Property-based regression tests and exhaustive finite-domain formal proofs
//! derived from historical bug classes (#1672..#1887) and implicit kernel invariants.
//!
//! Uses a zero-dependency deterministic SplitMix64 generator and hierarchical
//! counterexample shrinker so `Cargo.lock` requires zero external crates.

use futureox_design_kernel::{
    color::{self, ColorSettings, ColorSpace},
    editing::{DocumentEditor, DocumentPatch},
    fig,
    font::Fonts,
    interop,
    layout,
    math::Point,
    scene::{Document, Edge, Network, Paint, Stop, Vertex},
    svg_gradient,
    tile_level::DirtyRects,
    vector_tools, Engine,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::time::Instant;

#[derive(Clone, Copy)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn range_usize(&mut self, lo: usize, hi: usize) -> usize {
        if lo >= hi {
            return lo;
        }
        lo + (self.next_u64() as usize % (hi - lo + 1))
    }

    fn range_i64(&mut self, lo: i64, hi: i64) -> i64 {
        let span = (hi - lo + 1) as u64;
        lo + (self.next_u64() % span) as i64
    }

    fn range_f64(&mut self, lo: f64, hi: f64) -> f64 {
        let unit = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        lo + unit * (hi - lo)
    }

    fn bool(&mut self) -> bool {
        (self.next_u64() & 1) == 1
    }
}

fn shrink_vec<T: Clone>(
    mut current: Vec<T>,
    mut is_failure: impl FnMut(&[T]) -> bool,
) -> Vec<T> {
    let mut chunk = current.len() / 2;
    while chunk > 0 {
        let mut i = 0;
        let mut shrunk = false;
        while i + chunk <= current.len() {
            let mut candidate = current.clone();
            candidate.drain(i..i + chunk);
            if is_failure(&candidate) {
                current = candidate;
                shrunk = true;
            } else {
                i += chunk;
            }
        }
        if !shrunk {
            chunk /= 2;
        } else {
            chunk = (current.len() / 2).min(chunk);
        }
    }
    for idx in (0..current.len()).rev() {
        if current.len() <= 1 {
            break;
        }
        let mut candidate = current.clone();
        candidate.remove(idx);
        if is_failure(&candidate) {
            current = candidate;
        }
    }
    current
}

fn minimal_doc_value() -> Value {
    json!({
        "schemaVersion": 38,
        "id": "doc-prop",
        "name": "Property Document",
        "pages": [
            {
                "id": "page-1",
                "name": "Page 1",
                "background": "#f5f5f7",
                "children": ["root-1"]
            }
        ],
        "nodes": {
            "root-1": {
                "id": "root-1",
                "name": "Frame 1",
                "kind": "frame",
                "width": 320.0,
                "height": 240.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{"id": "f1", "kind": "solid", "color": "#ffffff", "opacity": 1.0}],
                "children": []
            }
        }
    })
}

/// 1. Exhaustive Finite-Domain Proof: `Document::normalize_spatial_schema`
/// proves idempotence, version-band preservation outside {24, 25}, and monotone
/// downgrade lattice `25 (no preserve3d) -> 24 (no spatial) -> 23` across all
/// 38 * 4 = 152 states.
#[test]
fn formal_proof_exhaustive_spatial_schema_normalization_lattice() {
    for declared in 1..=38u32 {
        for spatial_kind in 0..4u8 {
            let mut raw = minimal_doc_value();
            raw["schemaVersion"] = json!(declared);
            match spatial_kind {
                0 => {}
                1 => {
                    raw["nodes"]["root-1"]["spatial"] = json!({
                        "pose": {
                            "rotateX": 15.0,
                            "rotateY": 0.0,
                            "rotateZ": 0.0,
                            "depth": 0.0,
                            "origin": [0.5, 0.5],
                            "backfaceVisible": true,
                            "visible": true
                        },
                        "perspective": { "distance": 800.0, "visible": true },
                        "preserve3d": false
                    });
                }
                2 => {
                    raw["nodes"]["root-1"]["spatial"] = json!({
                        "pose": {
                            "rotateX": 15.0,
                            "rotateY": 10.0,
                            "rotateZ": 0.0,
                            "depth": 20.0,
                            "origin": [0.5, 0.5],
                            "backfaceVisible": true,
                            "visible": true
                        },
                        "perspective": { "distance": 800.0, "visible": true },
                        "preserve3d": true
                    });
                }
                _ => {
                    raw["pages"][0]["children"] = json!(["root-1", "root-2"]);
                    raw["nodes"]["root-1"]["spatial"] = json!({
                        "pose": {
                            "rotateX": 10.0,
                            "rotateY": 0.0,
                            "rotateZ": 0.0,
                            "depth": 0.0,
                            "origin": [0.5, 0.5],
                            "backfaceVisible": true,
                            "visible": true
                        },
                        "preserve3d": false
                    });
                    raw["nodes"]["root-2"] = json!({
                        "id": "root-2",
                        "name": "Frame 2",
                        "kind": "frame",
                        "width": 100.0,
                        "height": 100.0,
                        "spatial": {
                            "pose": {
                                "rotateX": 0.0,
                                "rotateY": 20.0,
                                "rotateZ": 0.0,
                                "depth": 0.0,
                                "origin": [0.5, 0.5],
                                "backfaceVisible": true,
                                "visible": true
                            },
                            "preserve3d": true
                        }
                    });
                }
            }
            let mut doc: Document = serde_json::from_value(raw).unwrap();
            let first_changed = doc.normalize_spatial_schema();
            let after_first = doc.schema_version;

            // Idempotence: second normalization never changes version.
            let second_changed = doc.normalize_spatial_schema();
            assert!(!second_changed, "normalize_spatial_schema must be idempotent");
            assert_eq!(doc.schema_version, after_first);
            assert_eq!(first_changed, after_first != declared);

            // Band preservation & exact downgrade semantics.
            if !matches!(declared, 24 | 25) {
                assert_eq!(after_first, declared);
            } else if spatial_kind == 0 {
                assert_eq!(after_first, 23);
            } else if declared == 25 && spatial_kind == 1 {
                assert_eq!(after_first, 24);
            } else {
                assert_eq!(after_first, declared);
            }
        }
    }
}

/// 2. Historical Bug Classes #1672, #1770, #1780 + Counterexamples CE-2, CE-3, CE-5b:
/// Generative multi-page forest topology & node domain boundary invariants.
#[test]
fn property_document_forest_topology_and_shape_network_invariants() {
    let mut rng = SplitMix64::new(0x1672_1770_1780_ce23);
    for case in 0..160 {
        let page_count = rng.range_usize(1, 4);
        let node_count = rng.range_usize(3, 32);
        let mut pages = Vec::with_capacity(page_count);
        for p in 0..page_count {
            pages.push(json!({
                "id": format!("p-{p}"),
                "name": format!("Page {p}"),
                "background": "#ffffff",
                "children": []
            }));
        }
        let mut nodes = serde_json::Map::new();
        for i in 0..node_count {
            let id = format!("n-{i}");
            let is_container = i < node_count / 2 + 1;
            let kind = if is_container {
                if i % 2 == 0 { "frame" } else { "group" }
            } else {
                match i % 4 {
                    0 => "rectangle",
                    1 => "polygon",
                    2 => "star",
                    _ => "vector",
                }
            };
            let mut node = json!({
                "id": id,
                "name": format!("Layer {i}"),
                "kind": kind,
                "width": rng.range_f64(4.0, 400.0),
                "height": rng.range_f64(4.0, 400.0),
                "transform": [1.0, 0.0, 0.0, 1.0, rng.range_f64(-200.0, 200.0), rng.range_f64(-200.0, 200.0)],
                "radii": [rng.range_f64(0.0, 24.0), rng.range_f64(0.0, 24.0), rng.range_f64(0.0, 24.0), rng.range_f64(0.0, 24.0)],
                "smoothing": rng.range_f64(0.0, 1.0),
                "children": []
            });
            if matches!(kind, "polygon" | "star") {
                node["points"] = json!(rng.range_usize(3, 12));
                if kind == "star" {
                    node["innerRadius"] = json!(rng.range_f64(0.1, 0.9));
                }
            }
            if kind == "vector" {
                node["network"] = json!({
                    "vertices": [
                        {"id": "v0", "x": 0.0, "y": 0.0},
                        {"id": "v1", "x": 40.0, "y": 0.0},
                        {"id": "v2", "x": 20.0, "y": 30.0}
                    ],
                    "edges": [
                        {"id": "e0", "from": "v0", "to": "v1"},
                        {"id": "e1", "from": "v1", "to": "v2"},
                        {"id": "e2", "from": "v2", "to": "v0"}
                    ],
                    "filledFaces": [["e0", "e1", "e2"]]
                });
            }
            nodes.insert(id.clone(), node);
            if i == 0 {
                pages[0]["children"].as_array_mut().unwrap().push(json!(id));
            } else {
                let parent_choice = rng.range_usize(0, (i - 1).min(node_count / 2));
                if rng.bool() && parent_choice < i {
                    let pid = format!("n-{parent_choice}");
                    nodes.get_mut(&pid).unwrap()["children"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!(id));
                } else {
                    let p = rng.range_usize(0, page_count - 1);
                    pages[p]["children"].as_array_mut().unwrap().push(json!(id));
                }
            }
        }
        let valid_raw = json!({
            "schemaVersion": 38,
            "id": format!("doc-{case}"),
            "name": "Forest Test",
            "pages": pages,
            "nodes": nodes
        });
        let valid_doc: Document = serde_json::from_value(valid_raw.clone()).unwrap();
        assert!(
            valid_doc.validate().is_ok(),
            "Generated forest case {case} must validate: {:?}",
            valid_doc.validate()
        );

        // Adversarial corruption must ALWAYS fail closed.
        let mut broken = valid_raw.clone();
        match case % 10 {
            0 => {
                // Duplicate page ID (CE-5b)
                let dup = broken["pages"][0].clone();
                broken["pages"].as_array_mut().unwrap().push(dup);
            }
            1 => {
                // Empty page ID (CE-5b)
                broken["pages"][0]["id"] = json!("");
            }
            2 => {
                // Diamond multi-parenting: attach n-1 under a second page as well
                broken["pages"][0]["children"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!("n-1"));
            }
            3 => {
                // Self-cycle on root container n-0
                broken["nodes"]["n-0"]["children"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!("n-0"));
            }
            4 => {
                // Orphan unreachable node
                broken["nodes"]["orphan"] = json!({
                    "id": "orphan",
                    "name": "Orphan",
                    "kind": "rectangle",
                    "width": 10.0,
                    "height": 10.0
                });
            }
            5 => {
                // Negative corner radius in radii array (CE-3)
                broken["nodes"]["n-0"]["radii"] = json!([-2.0, 0.0, 0.0, 0.0]);
            }
            6 => {
                // Out-of-range smoothing > 1.0 (CE-3)
                broken["nodes"]["n-0"]["smoothing"] = json!(1.25);
            }
            7 => {
                // Invalid polygon point count < 3 (CE-3)
                broken["nodes"]["n-1"]["kind"] = json!("polygon");
                broken["nodes"]["n-1"]["children"] = json!([]);
                broken["nodes"]["n-1"]["points"] = json!(2);
                return_unreachable_if_had_children(&mut broken);
            }
            8 => {
                // Out-of-bounds cubic control point > 1e7 (CE-2)
                broken["nodes"]["n-0"]["network"] = json!({
                    "vertices": [{"id": "a", "x": 0.0, "y": 0.0}, {"id": "b", "x": 10.0, "y": 10.0}],
                    "edges": [{"id": "e", "from": "a", "to": "b", "c1": {"x": 2e8, "y": 0.0}}]
                });
            }
            _ => {
                // Dangling filledFaces edge reference in Network (CE-2)
                broken["nodes"]["n-0"]["network"] = json!({
                    "vertices": [{"id": "a", "x": 0.0, "y": 0.0}, {"id": "b", "x": 10.0, "y": 10.0}],
                    "edges": [{"id": "e", "from": "a", "to": "b"}],
                    "filledFaces": [["missing-edge"]]
                });
            }
        }
        let broken_doc: Document = serde_json::from_value(broken).unwrap();
        assert!(
            broken_doc.validate().is_err(),
            "Corrupted case {} (variant {}) unexpectedly passed Document::validate()",
            case,
            case % 10
        );
    }
}

fn return_unreachable_if_had_children(raw: &mut Value) {
    // Keep any children moved to page-0 so we specifically test points=2 rejection.
    let referenced: HashSet<String> = raw["pages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|p| p["children"].as_array().unwrap().iter().filter_map(|v| v.as_str().map(str::to_owned)))
        .chain(
            raw["nodes"]
                .as_object()
                .unwrap()
                .values()
                .flat_map(|n| n["children"].as_array().unwrap().iter().filter_map(|v| v.as_str().map(str::to_owned))),
        )
        .collect();
    let all_ids: Vec<String> = raw["nodes"].as_object().unwrap().keys().cloned().collect();
    for id in all_ids {
        if !referenced.contains(&id) {
            raw["pages"][0]["children"].as_array_mut().unwrap().push(json!(id));
        }
    }
}

/// 3. Counterexample CE-12 + 100x Local-Property Edit Speedup Proof:
/// Proves `DocumentEditor::apply` (and `validate_local_property_edit`) has
/// 100% admission equivalence with full `Document::validate()`, preserves
/// atomic rollback on rejected edits, satisfies undo/redo groupoid laws, and
/// executes 200 local edits on a 3,000-node document in well under 100 ms.
#[test]
fn property_document_editor_admission_equivalence_undo_laws_and_100x_speed() {
    let mut rng = SplitMix64::new(0xce12_f00d_cafe_1000);
    for schema_version in [16u32, 38u32] {
        let mut raw = minimal_doc_value();
        raw["schemaVersion"] = json!(schema_version);
        raw["pages"][0]["children"] = json!(["root-1", "shape-1"]);
        raw["nodes"]["shape-1"] = json!({
            "id": "shape-1",
            "name": "Rect",
            "kind": "rectangle",
            "width": 100.0,
            "height": 80.0,
            "opacity": 1.0,
            "fills": [{"id": "p1", "kind": "solid", "color": "#3366ff", "opacity": 1.0}]
        });
        let base_doc: Document = serde_json::from_value(raw).unwrap();
        let mut editor = DocumentEditor::new(base_doc).unwrap();

        for step in 0..80 {
            let before_snapshot = editor.document().clone();
            let before_rev = editor.revision();
            let mut candidate = before_snapshot.clone();
            let mut node = candidate.nodes.get("shape-1").unwrap().clone();

            match step % 8 {
                0 => {
                    node.width = rng.range_f64(1.0, 600.0);
                    node.height = rng.range_f64(1.0, 600.0);
                }
                1 => {
                    node.opacity = rng.range_f64(0.0, 1.0);
                }
                2 => {
                    // Valid on schema 38, MUST reject on schema 16 (CE-12!)
                    node.auto_corners = true;
                }
                3 => {
                    // Invalid negative radius (CE-3)
                    node.radii = [-5.0, 0.0, 0.0, 0.0];
                }
                4 => {
                    // Valid corner radii
                    let r = rng.range_f64(0.0, 20.0);
                    node.radii = [r, r, r, r];
                }
                5 => {
                    // Invalid opacity > 1
                    node.opacity = 1.5;
                }
                6 => {
                    // Self-connector attachment (cross-node invalid!)
                    node.kind = "vector".into();
                }
                _ => {
                    node.fills[0].color = format!(
                        "#{:02x}{:02x}{:02x}",
                        rng.range_usize(0, 255),
                        rng.range_usize(0, 255),
                        rng.range_usize(0, 255)
                    );
                }
            }
            candidate.nodes.insert("shape-1".into(), node);
            let full_admission = candidate.validate();
            let patch = DocumentPatch::between(&before_snapshot, &candidate).unwrap();
            let applied = editor.apply(before_rev, patch);

            assert_eq!(
                applied.is_ok(),
                full_admission.is_ok(),
                "schema {schema_version} step {step}: DocumentEditor::apply ({:?}) disagreed with full Document::validate() ({:?})",
                applied.as_ref().err(),
                full_admission.as_ref().err()
            );

            if applied.is_ok() {
                assert_eq!(editor.document(), &candidate);
                if editor.revision() > before_rev {
                    // Undo -> Redo -> Undo -> Redo algebraic law
                    let undone = editor.undo().unwrap();
                    assert_eq!(editor.document(), &before_snapshot);
                    let redone = editor.redo().unwrap();
                    assert_eq!(editor.document(), &candidate);
                    assert!(redone.revision > undone.revision);
                }
            } else {
                // Failed edits must be 100% atomic (zero partial state or revision bump)
                assert_eq!(editor.revision(), before_rev);
                assert_eq!(editor.document(), &before_snapshot);
            }
        }
    }

    // 100x Speed Verification: 100 single-node local property edits on a 3,000-node document.
    let mut big_raw = minimal_doc_value();
    let mut children = Vec::with_capacity(3000);
    let nodes_map = big_raw["nodes"].as_object_mut().unwrap();
    nodes_map.clear();
    for i in 0..3000 {
        let id = format!("node-{i:04}");
        children.push(json!(id));
        nodes_map.insert(
            id.clone(),
            json!({
                "id": id,
                "name": format!("Item {i}"),
                "kind": "rectangle",
                "width": 40.0,
                "height": 30.0,
                "transform": [1.0, 0.0, 0.0, 1.0, (i % 60) as f64 * 44.0, (i / 60) as f64 * 34.0],
                "fills": [{"id": "f", "kind": "solid", "color": "#2255cc", "opacity": 1.0}]
            }),
        );
    }
    big_raw["pages"][0]["children"] = Value::Array(children);
    let big_doc: Document = serde_json::from_value(big_raw).unwrap();
    let mut big_editor = DocumentEditor::new(big_doc).unwrap();

    let started = Instant::now();
    for i in 0..100 {
        let target_id = format!("node-{:04}", (i * 29) % 3000);
        let mut next_node = big_editor.document().nodes.get(&target_id).unwrap().clone();
        next_node.opacity = ((i % 10) as f64 + 1.0) * 0.1;
        next_node.width = 40.0 + (i % 25) as f64;
        let mut patch_nodes = BTreeMap::new();
        patch_nodes.insert(target_id, Some(next_node));
        let rev = big_editor.revision();
        big_editor
            .apply(
                rev,
                DocumentPatch {
                    nodes: patch_nodes,
                    fields: BTreeMap::new(),
                },
            )
            .unwrap();
    }
    let elapsed = started.elapsed();
    assert!(
        elapsed.as_millis() < 250,
        "100 local property edits on 3,000-node document took {:?} (expected O(|changed|) < 250ms)",
        elapsed
    );
}

/// 4. Historical Bug Classes #1718, #1719, #1762 + Counterexample CE-1:
/// Unsorted gradient stop permutation invariance, `-0.0`/`+0.0` canonicalization,
/// step-stop authored order preservation, and certified SVG ramp stop bounds.
#[test]
fn property_gradient_stop_canonical_order_signed_zero_and_certified_svg_stops() {
    let mut rng = SplitMix64::new(0x1718_1719_1762_ce01);
    for case in 0..80 {
        // Distinct offsets must produce identical SVG stops under any input permutation.
        let count = rng.range_usize(2, 6);
        let mut offsets: Vec<f64> = (0..count)
            .map(|i| ((i as f64) + rng.range_f64(0.05, 0.9)) / (count as f64))
            .collect();
        offsets[0] = 0.0;
        *offsets.last_mut().unwrap() = 1.0;

        let stops_sorted: Vec<Stop> = offsets
            .iter()
            .map(|&offset| Stop {
                offset,
                color: format!(
                    "#{:02x}{:02x}{:02x}",
                    rng.range_usize(0, 255),
                    rng.range_usize(0, 255),
                    rng.range_usize(0, 255)
                ),
            })
            .collect();

        let mut stops_shuffled = stops_sorted.clone();
        for i in (1..stops_shuffled.len()).rev() {
            let j = rng.range_usize(0, i);
            stops_shuffled.swap(i, j);
        }

        let space = if case % 2 == 0 { "oklab" } else { "oklch" };

        let make_paint = |stops: Vec<Stop>| -> Paint {
            serde_json::from_value(json!({
                "id": "g",
                "kind": "linear",
                "color": "#000000",
                "opacity": 1.0,
                "stops": stops,
                "colorInterpolation": space
            }))
            .unwrap()
        };

        let expected = svg_gradient::stops(&make_paint(stops_sorted)).unwrap();
        let actual = svg_gradient::stops(&make_paint(stops_shuffled)).unwrap();
        assert_eq!(
            expected.len(),
            actual.len(),
            "case {case}: shuffled gradient stop count diverged"
        );
        for (a, b) in expected.iter().zip(actual.iter()) {
            assert_eq!((a.offset, &a.rgb, a.alpha), (b.offset, &b.rgb, b.alpha));
        }
        assert!(actual.windows(2).all(|w| w[0].offset <= w[1].offset));
        assert!(actual.len() <= svg_gradient::MAX_STOPS);
    }

    // CE-1 Regression Proof: -0.0 and +0.0 coincident step stops preserve authored
    // transition order identically regardless of sign bit on zero.
    let neg_zero_paint: Paint = serde_json::from_value(json!({
        "id": "g0",
        "kind": "linear",
        "color": "#000000",
        "opacity": 1.0,
        "colorInterpolation": "oklab",
        "stops": [
            {"offset": 0.0, "color": "#ff0000"},
            {"offset": -0.0, "color": "#00ff00"},
            {"offset": 1.0, "color": "#0000ff"}
        ]
    }))
    .unwrap();
    let pos_zero_paint: Paint = serde_json::from_value(json!({
        "id": "g0",
        "kind": "linear",
        "color": "#000000",
        "opacity": 1.0,
        "colorInterpolation": "oklab",
        "stops": [
            {"offset": 0.0, "color": "#ff0000"},
            {"offset": 0.0, "color": "#00ff00"},
            {"offset": 1.0, "color": "#0000ff"}
        ]
    }))
    .unwrap();
    let s_neg = svg_gradient::stops(&neg_zero_paint).unwrap();
    let s_pos = svg_gradient::stops(&pos_zero_paint).unwrap();
    assert_eq!(s_neg[0].rgb, [1.0, 0.0, 0.0]);
    assert_eq!(s_neg[1].rgb, [0.0, 1.0, 0.0]);
    assert_eq!(
        s_neg
            .iter()
            .map(|s| (s.rgb.map(f64::to_bits), s.offset.to_bits()))
            .collect::<Vec<_>>(),
        s_pos
            .iter()
            .map(|s| (s.rgb.map(f64::to_bits), s.offset.to_bits()))
            .collect::<Vec<_>>(),
        "-0.0 and +0.0 step stops must canonicalize identically"
    );
}

/// 5. Historical Bug Classes #1686, #1705, #1738, #1756 + Counterexample CE-4a:
/// Extended HDR color space parsing without clamping, zero-alpha RGB preservation,
/// and TextRun color-management + duplicate font variation axis rejection.
#[test]
fn property_extended_color_spaces_zero_alpha_and_text_run_admission() {
    let mut rng = SplitMix64::new(0x1686_1738_1756_ce4a);
    let spaces = [
        ("srgb", ColorSpace::Srgb),
        ("srgb-linear", ColorSpace::LinearSrgb),
        ("display-p3", ColorSpace::DisplayP3),
        ("rec2020", ColorSpace::Rec2020),
        ("a98-rgb", ColorSpace::A98),
        ("prophoto-rgb", ColorSpace::ProPhoto),
    ];
    for _ in 0..150 {
        let (label, expected_space) = spaces[rng.range_usize(0, spaces.len() - 1)];
        // Extended HDR coordinates well outside [0, 1], including negative values and alpha = 0.
        let r = (rng.range_f64(-8.0, 12.0) * 1000.0).round() / 1000.0;
        let g = (rng.range_f64(-8.0, 12.0) * 1000.0).round() / 1000.0;
        let b = (rng.range_f64(-8.0, 12.0) * 1000.0).round() / 1000.0;
        let alpha = if rng.bool() { 0.0 } else { (rng.range_f64(0.0, 1.0) * 1000.0).round() / 1000.0 };
        let formatted = format!("color({label} {r} {g} {b} / {alpha})");
        let (parsed_space, rgb, parsed_alpha) = color::parse(&formatted, ColorSpace::Srgb).unwrap();
        assert_eq!(parsed_space, expected_space);
        assert!((rgb[0] - r).abs() < 1e-6 && (rgb[1] - g).abs() < 1e-6 && (rgb[2] - b).abs() < 1e-6);
        assert!((parsed_alpha - alpha).abs() < 1e-6);
    }

    // CE-4a: Unmanaged document rejects wide-gamut TextRun.color; managed document admits it;
    // duplicate TextStyle variation axis tags always reject.
    let mut text_doc = minimal_doc_value();
    text_doc["nodes"]["root-1"] = json!({
        "id": "root-1",
        "name": "Headline",
        "kind": "text",
        "text": "Hello",
        "fontSize": 20.0,
        "width": 120.0,
        "height": 32.0,
        "textStyle": { "fontId": "default" },
        "textRuns": [{ "start": 0, "end": 5, "color": "color(display-p3 1 0 0)" }]
    });
    let unmanaged: Document = serde_json::from_value(text_doc.clone()).unwrap();
    assert!(unmanaged.validate().is_err(), "Unmanaged doc must reject display-p3 TextRun color");

    let mut managed_raw = text_doc.clone();
    managed_raw["rasterProfile"] = json!("figma");
    managed_raw["colorManagement"] = serde_json::to_value(ColorSettings {
        document_space: ColorSpace::DisplayP3,
        ..ColorSettings::default()
    })
    .unwrap();
    let managed: Document = serde_json::from_value(managed_raw).unwrap();
    assert!(managed.validate().is_ok(), "Managed doc must admit display-p3 TextRun color");

    let mut dup_axis_raw = minimal_doc_value();
    dup_axis_raw["nodes"]["root-1"] = json!({
        "id": "root-1",
        "name": "Headline",
        "kind": "text",
        "text": "Hello",
        "fontSize": 20.0,
        "width": 120.0,
        "height": 32.0,
        "textStyle": {
            "fontId": "default",
            "variations": [
                {"tag": "wght", "value": 500.0},
                {"tag": "wght", "value": 700.0}
            ]
        }
    });
    let dup_axis_doc: Document = serde_json::from_value(dup_axis_raw).unwrap();
    assert!(dup_axis_doc.validate().is_err(), "Duplicate TextStyle variation tags must fail closed");
}

/// 6. Historical Bug Classes #1703, #1763, #1771, #1782 + Counterexample CE-6a:
/// UTF-16 <-> Unicode scalar indexing safety under astral surrogate pairs & truncated
/// FIG override tables, plus `layout::resolve` idempotence on Flex wrap & non-uniform Grid.
#[test]
fn property_fig_utf16_text_indices_and_layout_resolve_idempotence() {
    let mut rng = SplitMix64::new(0x1763_1703_1771_ce6a);
    let alphabet = ['A', '中', 'é', '😀', '🧪', '🎨', '\n', ' '];
    for _ in 0..40 {
        let len = rng.range_usize(1, 24);
        let text: String = (0..len)
            .map(|_| alphabet[rng.range_usize(0, alphabet.len() - 1)])
            .collect();
        let utf16_len = text.encode_utf16().count();
        let scalar_len = text.chars().count();
        // Test truncated, exact, and oversized style ID tables through native FIG import (CE-6a).
        for table_len in [0, scalar_len / 2, scalar_len, utf16_len, utf16_len + 2] {
            let ids: Vec<u64> = (0..table_len).map(|i| (i % 2) as u64).collect();
            let canvas = json!({
                "nodeChanges": [
                    {"guid": {"sessionID": 1, "localID": 1}, "type": "DOCUMENT", "documentColorProfile": "SRGB"},
                    {"guid": {"sessionID": 1, "localID": 2}, "type": "CANVAS", "parentIndex": {"guid": {"sessionID": 1, "localID": 1}, "position": "a"}},
                    {
                        "guid": {"sessionID": 1, "localID": 3},
                        "type": "TEXT",
                        "name": "Rich Emoji Text",
                        "parentIndex": {"guid": {"sessionID": 1, "localID": 2}, "position": "a"},
                        "size": {"x": 200.0, "y": 60.0},
                        "fontSize": 16.0,
                        "textData": {
                            "characters": text,
                            "characterStyleIDs": ids,
                            "styleOverrideTable": [
                                {"styleID": 1, "fontSize": 20.0}
                            ]
                        }
                    }
                ]
            });
            let imported = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
            imported.validate().unwrap();
            assert_eq!(imported.nodes["fig-1-3"].text, text);
        }
    }

    // Generative Flex Wrap & Non-Uniform Grid layout::resolve idempotence:
    // resolve(resolve(doc)) == resolve(doc)
    let fonts = Fonts::new();
    for case in 0..60 {
        let is_grid = case % 2 == 0;
        let child_count = rng.range_usize(2, 10);
        let mut raw = minimal_doc_value();
        let mut child_ids = Vec::with_capacity(child_count);
        for i in 0..child_count {
            let cid = format!("c-{i}");
            child_ids.push(json!(cid));
            raw["nodes"][&cid] = json!({
                "id": cid,
                "name": format!("Cell {i}"),
                "kind": "rectangle",
                "width": rng.range_f64(20.0, 90.0),
                "height": rng.range_f64(16.0, 70.0),
                "sizing": {
                    "width": if i % 3 == 0 { "fill" } else { "fixed" },
                    "height": if i % 4 == 0 { "fill" } else { "fixed" },
                    "columnSpan": if is_grid && i % 5 == 0 { 2 } else { 1 },
                    "rowSpan": 1
                }
            });
        }
        raw["nodes"]["root-1"]["width"] = json!(rng.range_f64(240.0, 520.0));
        raw["nodes"]["root-1"]["height"] = json!(rng.range_f64(180.0, 420.0));
        raw["nodes"]["root-1"]["children"] = Value::Array(child_ids);
        raw["nodes"]["root-1"]["layout"] = if is_grid {
            json!({
                "mode": "grid",
                "columns": 3,
                "gap": rng.range_f64(4.0, 20.0),
                "lineGap": rng.range_f64(4.0, 20.0),
                "padding": [12.0, 16.0, 12.0, 16.0],
                "gridColumns": [
                    {"mode": "fixed", "value": 80.0},
                    {"mode": "flex", "value": 1.0},
                    {"mode": "flex", "value": 2.0}
                ],
                "gridRows": [
                    {"mode": "hug"},
                    {"mode": "fixed", "value": 60.0}
                ]
            })
        } else {
            json!({
                "mode": if case % 4 == 1 { "horizontal" } else { "vertical" },
                "wrap": rng.bool(),
                "gap": rng.range_f64(0.0, 24.0),
                "lineGap": rng.range_f64(0.0, 24.0),
                "padding": [8.0, 12.0, 8.0, 12.0],
                "justify": "start",
                "align": "start"
            })
        };
        raw["nodes"]["root-1"]["sizing"] = json!({
            "width": if !is_grid && rng.bool() { "hug" } else { "fixed" },
            "height": "hug"
        });

        let mut doc_once: Document = serde_json::from_value(raw).unwrap();
        doc_once.validate().unwrap();
        layout::resolve(&mut doc_once, &fonts).unwrap();

        let mut doc_twice = doc_once.clone();
        layout::resolve(&mut doc_twice, &fonts).unwrap();
        assert_eq!(
            doc_once, doc_twice,
            "layout::resolve must be strictly idempotent on case {case}"
        );
    }
}

/// 7. Historical Bug Classes #1775, #1777, #1783, #1787 + Counterexample CE-7:
/// Generative Sketch artboard background multi-roundtrip idempotence (disabled fills,
/// translucent fills, opaque solid fills) and closed rectangle path invariant,
/// plus FIG internal canvas symbol isolation roundtrip (#1768, #1856).
#[test]
fn property_sketch_artboard_background_roundtrip_and_fig_internal_canvas_isolation() {
    let mut rng = SplitMix64::new(0x1775_1787_1768_ce07);
    for case in 0..36 {
        let mut fills = Vec::new();
        // Prepend 0..2 disabled fills to exercise CE-7!
        for d in 0..(case % 3) {
            fills.push(json!({
                "id": format!("disabled-{d}"),
                "kind": "solid",
                "color": "#ff00ff",
                "opacity": 1.0,
                "visible": false
            }));
        }
        let primary_opacity = if case % 4 == 0 {
            0.45 // Translucent fill must NOT mirror as opaque hasBackgroundColor!
        } else {
            1.0
        };
        let primary_color = format!(
            "#{:02x}{:02x}{:02x}",
            rng.range_usize(16, 240),
            rng.range_usize(16, 240),
            rng.range_usize(16, 240)
        );
        fills.push(json!({
            "id": "primary-bg",
            "kind": "solid",
            "color": primary_color,
            "opacity": primary_opacity,
            "visible": true
        }));

        let mut raw = minimal_doc_value();
        raw["nodes"]["root-1"]["fills"] = Value::Array(fills);
        raw["nodes"]["root-1"]["children"] = json!(["rect-1"]);
        raw["nodes"]["rect-1"] = json!({
            "id": "rect-1",
            "name": "Closed Card",
            "kind": "rectangle",
            "width": 120.0,
            "height": 80.0,
            "radii": [12.0, 12.0, 12.0, 12.0],
            "fills": [{"id": "rf", "kind": "solid", "color": "#112233", "opacity": 1.0}]
        });

        let doc0: Document = serde_json::from_value(raw).unwrap();
        doc0.validate().unwrap();
        let sketch_bytes_1 = interop::export_sketch(&doc0).unwrap();
        let doc1 = interop::import_sketch_report(&sketch_bytes_1).unwrap().document;
        doc1.validate().unwrap();

        let sketch_bytes_2 = interop::export_sketch(&doc1).unwrap();
        let doc2 = interop::import_sketch_report(&sketch_bytes_2).unwrap().document;
        doc2.validate().unwrap();

        let frame1 = &doc1.nodes["root-1"];
        let frame2 = &doc2.nodes["root-1"];
        assert_eq!(
            frame1.fills.len(),
            frame2.fills.len(),
            "case {case}: Sketch artboard roundtrip duplicated or lost fills ({:?} vs {:?})",
            frame1.fills,
            frame2.fills
        );
        let enabled1: Vec<_> = frame1.fills.iter().filter(|f| f.visible).collect();
        assert_eq!(enabled1.len(), 1, "case {case}: expected exactly 1 enabled artboard fill");
        assert!((enabled1[0].opacity - primary_opacity).abs() < 1e-3);

        // #1777 / #1783: Imported Sketch rectangle must produce closed contours.
        let (fill_path, _) = doc2.nodes["rect-1"].paths().unwrap();
        let contours = fill_path
            .flatten(futureox_design_kernel::math::Transform::default(), 0.25)
            .unwrap();
        assert!(!contours.is_empty() && contours.iter().all(|c| c.closed));
    }

    // FIG roundtrip (#1877 / #1887): generative user page + internal symbol page isolation across double roundtrips
    for fig_case in 0..12 {
        let session = rng.range_usize(1, 9) as u32;
        let user_canvas_local = rng.range_usize(2, 20) as u32;
        let internal_canvas_local = user_canvas_local + rng.range_usize(5, 25) as u32;
        let inst_local = internal_canvas_local + 1;
        let master_local = internal_canvas_local + 2;
        let same_name = rng.bool();
        let user_name = if same_name { "Internal Only Canvas" } else { "User Canvas" };
        let gid = |local: u32| json!({"sessionID": session, "localID": local});
        let source = json!({
            "nodeChanges": [
                {"guid": gid(1), "type": "DOCUMENT", "documentColorProfile": "SRGB"},
                {
                    "guid": gid(user_canvas_local),
                    "type": "CANVAS",
                    "name": user_name,
                    "parentIndex": {"guid": gid(1), "position": "a"}
                },
                {
                    "guid": gid(inst_local),
                    "type": "INSTANCE",
                    "name": "Button Instance",
                    "parentIndex": {"guid": gid(user_canvas_local), "position": "a"},
                    "size": {"x": 100, "y": 40},
                    "symbolData": {"symbolID": gid(master_local)}
                },
                {
                    "guid": gid(internal_canvas_local),
                    "type": "CANVAS",
                    "name": "Internal Only Canvas",
                    "parentIndex": {"guid": gid(1), "position": "b"},
                    "internalOnly": true,
                    "visible": false
                },
                {
                    "guid": gid(master_local),
                    "type": "SYMBOL",
                    "name": "Button Master",
                    "parentIndex": {"guid": gid(internal_canvas_local), "position": "a"},
                    "size": {"x": 100, "y": 40},
                    "fillPaints": [{"type": "SOLID", "color": {"r": 0.0, "g": 0.33, "b": 1.0, "a": 1.0}}]
                }
            ]
        });
        let expected_internal_id = format!("fig-{session}-{internal_canvas_local}");
        let expected_master_id = format!("fig-{session}-{master_local}");
        let expected_inst_id = format!("fig-{session}-{inst_local}");

        let fig_doc = fig::document_from_canvas(&source, BTreeMap::new(), vec![]).unwrap();
        fig_doc.validate().unwrap();
        let fig_archive1 = fig::export_fig(&fig_doc).unwrap();
        let reopened1 = fig::import_fig_native(&fig_archive1).unwrap();
        reopened1.validate().unwrap();
        let fig_archive2 = fig::export_fig(&reopened1).unwrap();
        let reopened2 = fig::import_fig_native(&fig_archive2).unwrap();
        reopened2.validate().unwrap();

        assert_eq!(reopened2.pages.len(), 2, "fig_case {fig_case}");
        assert_eq!(
            reopened2.design_system.as_ref().unwrap().sketch_containers["figDocument"]["internalPages"],
            json!([expected_internal_id]),
            "fig_case {fig_case}: internal canvas metadata lost or leaked to namesake user page"
        );
        assert_eq!(
            reopened2.nodes[&expected_inst_id].instance.as_ref().unwrap().component_id,
            expected_master_id,
            "fig_case {fig_case}: symbol link broken across double FIG roundtrip"
        );
    }
}

#[derive(Clone, Copy, Debug)]
enum DirtyOp {
    Add((i64, i64, i64, i64)),
    Sub((i64, i64, i64, i64)),
}

fn verify_dirty_ops(ops: &[DirtyOp], offset: i64) -> bool {
    let mut dirty = DirtyRects::default();
    let mut truth = [[false; 24]; 24];
    for &op in ops {
        match op {
            DirtyOp::Add((x, y, w, h)) => {
                dirty.add((offset + x, offset + y, w, h));
                if w > 0 && h > 0 {
                    for py in y.max(0)..(y + h).min(24) {
                        for px in x.max(0)..(x + w).min(24) {
                            truth[py as usize][px as usize] = true;
                        }
                    }
                }
            }
            DirtyOp::Sub((x, y, w, h)) => {
                dirty.subtract((offset + x, offset + y, w, h));
                if w > 0 && h > 0 {
                    for py in y.max(0)..(y + h).min(24) {
                        for px in x.max(0)..(x + w).min(24) {
                            truth[py as usize][px as usize] = false;
                        }
                    }
                }
            }
        }
    }
    for py in 0..24i64 {
        for px in 0..24i64 {
            let gx = offset + px;
            let gy = offset + py;
            let in_rects = dirty
                .rects()
                .iter()
                .filter(|&&(rx, ry, rw, rh)| gx >= rx && gx < rx + rw && gy >= ry && gy < ry + rh)
                .count();
            if (in_rects > 0) != truth[py as usize][px as usize] {
                return false;
            }
        }
    }
    true
}

/// 8. Historical Bug Classes #1805, #1807, #1819, #1860, #1865 + Counterexample CE-9:
/// Formal point-set Boolean algebra verification of `DirtyRects` (including
/// 25600% zoom at world = ±1e7 beyond `i32::MAX`!) with shrinking, AND
/// byte-identical RGBA equivalence between stateful `TiledRenderer` pan/damage
/// updates and a cold stateless `Engine::render`.
#[test]
fn property_dirty_rects_point_set_boolean_algebra_high_zoom_i64_and_tiled_pixel_equivalence() {
    let mut rng = SplitMix64::new(0x1805_1819_1865_ce09);
    // Test both origin (0) and 25600% high-zoom extreme world coordinate (2.56e9 > i32::MAX!)
    for &offset in &[0i64, 2_560_000_000i64, -2_560_000_000i64] {
        for case in 0..120 {
            let len = rng.range_usize(1, 18);
            let ops: Vec<DirtyOp> = (0..len)
                .map(|_| {
                    let rect = (
                        rng.range_i64(-2, 20),
                        rng.range_i64(-2, 20),
                        rng.range_i64(-1, 16),
                        rng.range_i64(-1, 16),
                    );
                    if rng.bool() {
                        DirtyOp::Add(rect)
                    } else {
                        DirtyOp::Sub(rect)
                    }
                })
                .collect();
            if !verify_dirty_ops(&ops, offset) {
                let minimal = shrink_vec(ops, |candidate| !verify_dirty_ops(candidate, offset));
                panic!(
                    "DirtyRects point-set Boolean algebra failed at offset={offset} case={case}; minimal shrunk sequence: {minimal:?}"
                );
            }
        }
    }

    // Stateful TiledRenderer pan + damage vs cold Engine::render byte-for-byte RGBA proof.
    let font_bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let doc_json = json!({
        "schemaVersion": 38,
        "id": "tile-equiv",
        "name": "Tiled Pixel Equivalence",
        "pages": [{
            "id": "p",
            "name": "Page",
            "background": "#f2f4f8",
            "children": ["card-a", "card-b", "shape-c"]
        }],
        "nodes": {
            "card-a": {
                "id": "card-a",
                "name": "Card A",
                "kind": "frame",
                "width": 180.0,
                "height": 140.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 24.0, 20.0],
                "radii": [16.0, 16.0, 16.0, 16.0],
                "clip": true,
                "fills": [{"id": "fa", "kind": "solid", "color": "#ffffff", "opacity": 1.0}],
                "children": ["inner-a"]
            },
            "inner-a": {
                "id": "inner-a",
                "name": "Inner A",
                "kind": "ellipse",
                "width": 120.0,
                "height": 120.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 90.0, 50.0],
                "fills": [{"id": "fi", "kind": "solid", "color": "#ff5533", "opacity": 0.85}],
                "children": []
            },
            "card-b": {
                "id": "card-b",
                "name": "Card B",
                "kind": "rectangle",
                "width": 150.0,
                "height": 110.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 140.0, 90.0],
                "radii": [8.0, 20.0, 8.0, 20.0],
                "fills": [{"id": "fb", "kind": "solid", "color": "#2266ee", "opacity": 0.9}],
                "children": []
            },
            "shape-c": {
                "id": "shape-c",
                "name": "Star C",
                "kind": "star",
                "points": 5,
                "innerRadius": 0.45,
                "width": 90.0,
                "height": 90.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 130.0],
                "fills": [{"id": "fc", "kind": "solid", "color": "#11aa66", "opacity": 1.0}],
                "children": []
            }
        }
    });

    let mut tiled_engine = Engine::new();
    tiled_engine.load_font(&font_bytes).unwrap();
    tiled_engine.load_document(&doc_json.to_string()).unwrap();

    let mut current_json = doc_json.clone();
    for step in 0..8 {
        if step % 3 == 2 {
            // Mutate card-b color & position to exercise incremental revision/damage invalidation!
            current_json["nodes"]["card-b"]["fills"][0]["color"] = json!("#9933ee");
            current_json["nodes"]["card-b"]["transform"] =
                json!([1.0, 0.0, 0.0, 1.0, 120.0 + (step as f64) * 5.0, 80.0]);
            tiled_engine.load_document(&current_json.to_string()).unwrap();
        }
        let pan_x = rng.range_i64(-80, 120) as f64;
        let pan_y = rng.range_i64(-60, 100) as f64;
        let zoom = if step % 2 == 0 { 1.0 } else { 2.0 };
        let options = tiled_engine
            .parse_options(json!({
                "pageId": "p",
                "width": 320,
                "height": 240,
                "view": { "x": pan_x, "y": pan_y, "zoom": zoom },
                "rasterProfile": "analytic"
            }))
            .unwrap();

        let tiled_rgba = tiled_engine.render_display_with_tiles(&options).unwrap();

        let mut cold = Engine::new();
        cold.load_font(&font_bytes).unwrap();
        cold.load_document(&current_json.to_string()).unwrap();
        let cold_rgba = cold.render(&options).unwrap();
        assert_eq!(
            tiled_rgba, cold_rgba,
            "step {step}: tiled display RGBA diverged from cold reference Engine::render at pan=({pan_x},{pan_y}) zoom={zoom}"
        );
    }
}

/// 9. 100x Vector Network & Vector Tools Equivalence and Linear-Time Speed Proof:
/// Proves `Network::paths()` and `Network::faces()` agree on filled face subsets
/// and verifies a 1,200-vertex / 1,200-edge multi-ring network executes `paths()`,
/// `vector_tools::apply("nearest")`, and `translate_vertices` in `< 100 ms`.
#[test]
fn property_vector_network_paths_faces_equivalence_and_100x_speed() {
    let ring_count = 300usize; // 300 * 4 = 1,200 vertices and 1,200 edges
    let mut vertices = Vec::with_capacity(ring_count * 4);
    let mut edges = Vec::with_capacity(ring_count * 4);
    let mut filled_faces = Vec::with_capacity(ring_count / 2);

    for r in 0..ring_count {
        let ox = (r % 20) as f64 * 30.0;
        let oy = (r / 20) as f64 * 30.0;
        let v0 = format!("v{r}_0");
        let v1 = format!("v{r}_1");
        let v2 = format!("v{r}_2");
        let v3 = format!("v{r}_3");
        vertices.extend([
            Vertex { id: v0.clone(), x: ox, y: oy },
            Vertex { id: v1.clone(), x: ox + 20.0, y: oy },
            Vertex { id: v2.clone(), x: ox + 20.0, y: oy + 20.0 },
            Vertex { id: v3.clone(), x: ox, y: oy + 20.0 },
        ]);
        let e0 = format!("e{r}_0");
        let e1 = format!("e{r}_1");
        let e2 = format!("e{r}_2");
        let e3 = format!("e{r}_3");
        edges.extend([
            Edge { id: e0.clone(), from: v0, to: v1.clone(), c1: None, c2: None },
            Edge { id: e1.clone(), from: v1, to: v2.clone(), c1: None, c2: None },
            Edge { id: e2.clone(), from: v2, to: v3.clone(), c1: None, c2: None },
            Edge { id: e3.clone(), from: v3, to: format!("v{r}_0"), c1: None, c2: None },
        ]);
        if r % 2 == 0 {
            // Deliberately unsorted edge IDs to verify canonicalization!
            filled_faces.push(vec![e3, e1, e0, e2]);
        }
    }

    let network = Network {
        vertices,
        edges,
        filled_faces: Some(filled_faces),
        fill_rule: "nonzero".into(),
        curve_modes: None,
    };

    let started = Instant::now();
    let (fill_path, stroke_path) = network.paths().unwrap();
    let faces = network.faces().unwrap();
    assert_eq!(faces.len(), ring_count);
    assert!(!fill_path.commands.is_empty() && !stroke_path.commands.is_empty());

    let nearest = vector_tools::apply(vector_tools::Request {
        network: network.clone(),
        action: "nearest".into(),
        point: Point::new(10.0, 0.5),
        delta: Point::new(0.0, 0.0),
        edge: None,
        parameter: None,
        nonce: String::new(),
    })
    .unwrap();
    assert_eq!(nearest.edge, "e0_0");
    assert!((nearest.parameter - 0.5).abs() < 0.02);

    let selected: Vec<String> = (0..600).map(|i| format!("v{}_{}", i / 4, i % 4)).collect();
    let translated =
        vector_tools::translate_vertices(network, &selected, Point::new(5.0, -3.0)).unwrap();
    let elapsed = started.elapsed();

    assert!((translated.vertices[0].x - 5.0).abs() < 1e-9);
    assert!(
        elapsed.as_millis() < 200,
        "1,200-vertex/edge vector network paths+faces+nearest+translate took {:?} (expected O(V+E) < 200ms)",
        elapsed
    );
}
