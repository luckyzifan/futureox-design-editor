//! Regression coverage for the wave-1217 vector-network / curve-mode /
//! FIG-Sketch structure-fidelity lane.
//!
//! - #3722 Sketch import claims the archived `curveMode` instead of
//!   re-deriving it from the current tangents.
//! - #3721 FIG export writes the anchor `handleMirroring` override.
//! - #3720 Sketch export splits a branched vector network into compound contours.
//! - #3773 Sketch export preserves multi-contour curved strokes and handles.
//! - #3724 Sketch export refuses an editable connector.
//! - #3742 FIG export keeps a plain VECTOR's `cornerSmoothing`.
//! - #3666 Sketch export refuses a component set Sketch cannot host.
//! - #3668 FIG export refuses `gaussian-blur`.
//! - #3681 Preserve Appearance admits an inert `maskType`.
//! - #3754 Sketch export names a pass-through group it cannot express.

use futureox_design_kernel::{
    interop::{
        export_fig, export_sketch, export_sketch_preserve_image_appearance, export_sketch_report,
        import_fig, import_sketch, import_sketch_report, read_zip_public,
    },
    scene::{CurveMode, Document},
    vector_geometry::Curve,
};
use serde_json::{Value, json};

fn doc(value: Value) -> Document {
    serde_json::from_value(value).expect("document")
}

fn page_json(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).expect("zip");
    let (_, data) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .expect("page");
    serde_json::from_slice(data).expect("page json")
}

fn find_layer<'a>(layers: &'a Value, name: &str) -> Option<&'a Value> {
    layers.as_array().into_iter().flatten().find_map(|layer| {
        if layer["name"] == name {
            return Some(layer);
        }
        find_layer(&layer["layers"], name)
    })
}

/// An open two-segment cubic through a shared anchor at (48,35). `mode` is the
/// archived/explicit handle constraint; `zero` collapses both handles onto the
/// anchor, which is the shape no tangent-derived inference can recover.
fn shared_anchor_network(mode: CurveMode, zero: bool) -> Value {
    let (left, right) = if zero {
        ([48., 35.], [48., 35.])
    } else {
        ([35., 35.], [61., 35.])
    };
    json!({
        "vertices": [
            {"id": "v0", "x": 0., "y": 35.},
            {"id": "v1", "x": 48., "y": 35.},
            {"id": "v2", "x": 96., "y": 35.}
        ],
        "edges": [
            {"id": "e0", "from": "v0", "to": "v1", "c1": {"x": 16., "y": 35.}, "c2": {"x": left[0], "y": left[1]}},
            {"id": "e1", "from": "v1", "to": "v2", "c1": {"x": right[0], "y": right[1]}, "c2": {"x": 80., "y": 35.}}
        ],
        "fillRule": "evenodd",
        "curveModes": {"v1": mode}
    })
}

fn curve_mode_name(mode: CurveMode) -> &'static str {
    match mode {
        CurveMode::Straight => "straight",
        CurveMode::Mirrored => "mirrored",
        CurveMode::Independent => "independent",
        CurveMode::Asymmetric => "asymmetric",
    }
}

fn vector_doc(network: Value, smoothing: f64) -> Document {
    doc(json!({
        "schemaVersion": 28,
        "id": "d",
        "name": "vector-net",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["vec"]}],
        "nodes": {"vec": {
            "id": "vec", "kind": "vector", "name": "Curve",
            "width": 96., "height": 70.,
            "smoothing": smoothing,
            "network": network,
            "strokes": [{"id": "s", "width": 1., "paint": {"kind": "solid", "color": "#000000"}}]
        }}
    }))
}

fn native_sketch(points: Value) -> Vec<u8> {
    let page_ref = "AAAAAAAA-0000-0000-0000-000000000001";
    let page = json!({
        "_class": "page", "name": "Page 1",
        "layers": [{
            "_class": "shapePath", "name": "Curve",
            "do_objectID": "BBBBBBBB-0000-0000-0000-000000000002",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 96, "height": 70},
            "isClosed": false,
            "points": points
        }]
    });
    let entries: Vec<(String, Vec<u8>)> = vec![
        (
            "meta.json".into(),
            serde_json::to_vec(&json!({"appVersion": 101})).unwrap(),
        ),
        (
            "document.json".into(),
            serde_json::to_vec(&json!({
                "_class": "document",
                "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage",
                           "_ref": format!("pages/{page_ref}")}]
            }))
            .unwrap(),
        ),
        (
            format!("pages/{page_ref}.json"),
            serde_json::to_vec(&page).unwrap(),
        ),
    ];
    let mut sink = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut sink);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            zip.start_file(name, options).unwrap();
            std::io::Write::write_all(&mut zip, &data).unwrap();
        }
        zip.finish().unwrap();
    }
    sink.into_inner()
}

// ---------------------------------------------------------------------------
// #3722 — Sketch import claims the archived curveMode
// ---------------------------------------------------------------------------

#[test]
fn sketch_import_claims_the_archived_curve_mode_for_a_zero_handle_anchor() {
    for (wire, expected) in [
        (2, CurveMode::Mirrored),
        (3, CurveMode::Asymmetric),
        (4, CurveMode::Independent),
        (1, CurveMode::Straight),
    ] {
        // Both handles sit on the anchor: geometry-only inference calls this
        // point Disconnected (4) and rewrites the source value on re-export.
        let points = json!([
            {"_class":"curvePoint","point":"{0, 0.5}","curveFrom":"{0.166667, 0.5}",
             "curveTo":"{0, 0.5}","curveMode":1,"hasCurveFrom":true,"hasCurveTo":false},
            {"_class":"curvePoint","point":"{0.5, 0.5}","curveFrom":"{0.5, 0.5}",
             "curveTo":"{0.5, 0.5}","curveMode":wire,"hasCurveFrom":true,"hasCurveTo":true},
            {"_class":"curvePoint","point":"{1, 0.5}","curveFrom":"{1, 0.5}",
             "curveTo":"{0.833333, 0.5}","curveMode":1,"hasCurveFrom":false,"hasCurveTo":true}
        ]);
        let imported = import_sketch(&native_sketch(points)).expect("import");
        let node = imported
            .nodes
            .values()
            .find(|n| n.name == "Curve")
            .expect("curve layer");
        let modes = node
            .network
            .as_ref()
            .and_then(|net| net.curve_modes.as_ref())
            .unwrap_or_else(|| panic!("curveMode {wire} must be claimed"));
        assert_eq!(
            modes.get("v1"),
            Some(&expected),
            "curveMode {wire} claimed as {}",
            curve_mode_name(expected)
        );
        // The reopened document keeps the archived value on an unedited export.
        let bytes = export_sketch(&imported).expect("export");
        let page = page_json(&bytes);
        let layer = find_layer(&page["layers"], "Curve").expect("exported layer");
        assert_eq!(
            layer["points"][1]["curveMode"].as_i64(),
            Some(wire),
            "unedited re-export keeps curveMode {wire}"
        );
    }
}

#[test]
fn sketch_import_leaves_none_and_missing_curve_modes_unclaimed() {
    let points = json!([
        {"_class":"curvePoint","point":"{0, 0}","curveFrom":"{0.3, 0.3}",
         "curveTo":"{-0.3, -0.3}","curveMode":0,"hasCurveFrom":true,"hasCurveTo":true},
        {"_class":"curvePoint","point":"{1, 0}","curveFrom":"{1.3, 0.3}",
         "curveTo":"{0.7, -0.3}","hasCurveFrom":true,"hasCurveTo":true},
        {"_class":"curvePoint","point":"{1, 1}","curveFrom":"{1, 1}",
         "curveTo":"{1, 1}","curveMode":9,"hasCurveFrom":false,"hasCurveTo":false}
    ]);
    let imported = import_sketch(&native_sketch(points)).expect("import");
    let node = imported
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("curve layer");
    assert!(
        node.network
            .as_ref()
            .and_then(|net| net.curve_modes.as_ref())
            .is_none(),
        "no expressible constraint is claimed for 0 / missing / unknown codes"
    );
    // Geometry alone still decides, so active handles survive.
    let net = node.network.as_ref().expect("network");
    assert!(net.edges.iter().any(|edge| edge.c1.is_some()));
}

// ---------------------------------------------------------------------------
// #3721 — FIG export writes handleMirroring
// ---------------------------------------------------------------------------

#[test]
fn fig_export_round_trips_the_explicit_anchor_handle_mode() {
    // `zero` collapses both handles onto the anchor, which no tangent-derived
    // inference can express. Otherwise an equally long opposite pair already
    // means "mirrored" and needs no archived override.
    for (mode, zero, archived) in [
        (CurveMode::Mirrored, true, true),
        (CurveMode::Asymmetric, true, true),
        (CurveMode::Independent, true, false),
        (CurveMode::Mirrored, false, false),
        (CurveMode::Asymmetric, false, true),
        (CurveMode::Independent, false, true),
    ] {
        let source = vector_doc(shared_anchor_network(mode, zero), 0.);
        let archive = export_fig(&source).expect("fig export");
        let reopened = import_fig(&archive).expect("fig import");
        let node = reopened
            .nodes
            .values()
            .find(|n| n.name == "Curve")
            .expect("curve layer");
        let modes = node
            .network
            .as_ref()
            .and_then(|net| net.curve_modes.as_ref());
        let label = format!("{} with zero handles {zero}", curve_mode_name(mode));
        if archived {
            assert_eq!(
                modes.and_then(|modes| modes.get("v1")),
                Some(&mode),
                "FIG round trip keeps {label}"
            );
        } else {
            // The reopened document still mirrors the pair on the next drag,
            // because the archived geometry already says so.
            assert!(
                modes.is_none_or(|modes| !modes.contains_key("v1")),
                "{label} needs no archived override"
            );
        }
    }
}

#[test]
fn fig_export_still_writes_endpoint_markers_next_to_handle_mirroring() {
    let mut source = vector_doc(shared_anchor_network(CurveMode::Mirrored, true), 0.);
    let node = source.nodes.get_mut("vec").expect("node");
    node.strokes[0].start_marker = futureox_design_kernel::stroke::Marker::Arrow;
    node.strokes[0].end_marker = futureox_design_kernel::stroke::Marker::Circle;
    node.strokes[0].cap = "butt".into();
    let archive = export_fig(&source).expect("fig export");
    let reopened = import_fig(&archive).expect("fig import");
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("curve layer");
    let stroke = node.strokes.first().expect("stroke");
    assert_eq!(
        stroke.start_marker,
        futureox_design_kernel::stroke::Marker::Arrow
    );
    assert_eq!(
        stroke.end_marker,
        futureox_design_kernel::stroke::Marker::Circle
    );
    let modes = node
        .network
        .as_ref()
        .and_then(|net| net.curve_modes.as_ref())
        .expect("handle mirroring survives alongside endpoint styles");
    assert_eq!(modes.get("v1"), Some(&CurveMode::Mirrored));
}

// ---------------------------------------------------------------------------
// #3742 — FIG export keeps a plain VECTOR's cornerSmoothing
// ---------------------------------------------------------------------------

#[test]
fn fig_export_keeps_a_plain_vector_corner_smoothing() {
    let source = vector_doc(shared_anchor_network(CurveMode::Straight, false), 1.0);
    let archive = export_fig(&source).expect("fig export");
    let reopened = import_fig(&archive).expect("fig import");
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("curve layer");
    assert!(
        (node.smoothing - 1.0).abs() < 1e-9,
        "cornerSmoothing survived the FIG round trip: {}",
        node.smoothing
    );
    // A zero smoothing must not invent the field.
    let plain = vector_doc(shared_anchor_network(CurveMode::Straight, false), 0.);
    let reopened = import_fig(&export_fig(&plain).expect("fig export")).expect("fig import");
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("curve layer");
    assert_eq!(node.smoothing, 0.);
}

// ---------------------------------------------------------------------------
// #3720 — closed ring + open branch exports as native compound contours
// ---------------------------------------------------------------------------

fn closed_quad_with_open_branch() -> Value {
    json!({
        "vertices": [
            {"id": "v0", "x": 0., "y": 0.},
            {"id": "v1", "x": 48., "y": 0.},
            {"id": "v2", "x": 48., "y": 40.},
            {"id": "v3", "x": 0., "y": 40.},
            {"id": "v4", "x": -16., "y": -16.}
        ],
        "edges": [
            {"id": "e0", "from": "v0", "to": "v1"},
            {"id": "e1", "from": "v1", "to": "v2"},
            {"id": "e2", "from": "v2", "to": "v3"},
            {"id": "e3", "from": "v3", "to": "v0"},
            {"id": "e4", "from": "v0", "to": "v4"}
        ],
        "fillRule": "nonzero"
    })
}

#[test]
fn sketch_export_splits_a_closed_ring_and_open_branch_into_compound_contours() {
    // #3720: the ring stays a closed four-point contour and the branch stays
    // an open two-point contour inside a native shapeGroup. Flattening both
    // into one shapePath invented a closing diagonal across the branch.
    let bytes = export_sketch(&vector_doc(closed_quad_with_open_branch(), 0.)).expect("export");
    let page = page_json(&bytes);
    let layer = find_layer(&page["layers"], "Curve").expect("layer");
    assert_eq!(layer["_class"], "shapeGroup");
    let lossy = layer
        .pointer("/userInfo/com.futureox.design-kernel/lossy")
        .and_then(Value::as_array);
    assert!(
        lossy.is_none_or(|notes| !notes
            .iter()
            .any(|note| note.as_str() == Some("network-topology-flattened-to-ring"))),
        "topology is retained, not flattened: {lossy:?}"
    );
    let contours = layer["layers"].as_array().expect("contours");
    assert_eq!(contours.len(), 2, "one shapePath per topology contour");
    assert_eq!(contours[0]["_class"], "shapePath");
    assert_eq!(contours[0]["isClosed"], true);
    assert_eq!(contours[0]["points"].as_array().unwrap().len(), 4);
    assert_eq!(contours[1]["_class"], "shapePath");
    assert_eq!(contours[1]["isClosed"], false);
    assert_eq!(contours[1]["points"].as_array().unwrap().len(), 2);

    let reopened = import_sketch_report(&bytes).expect("reopen").document;
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("reopened compound layer");
    assert_eq!(node.children.len(), 2);
    assert_eq!(
        node.boolean_operation,
        Some(futureox_design_kernel::boolean::Operation::CompoundNonzero)
    );
    let ring = &reopened.nodes[&node.children[0]];
    let branch = &reopened.nodes[&node.children[1]];
    assert_eq!(ring.network.as_ref().unwrap().vertices.len(), 4);
    assert_eq!(ring.network.as_ref().unwrap().edges.len(), 4);
    assert_eq!(branch.network.as_ref().unwrap().vertices.len(), 2);
    assert_eq!(branch.network.as_ref().unwrap().edges.len(), 1);
}

#[test]
fn sketch_export_split_strokes_preserve_handles_and_contours() {
    // #3773 shape: several separate curved strokes must not collapse into one
    // closed polyline with diagonals between the contours.
    let network = json!({
        "vertices": [
            {"id": "v0", "x": 4., "y": 20.},
            {"id": "v1", "x": 40., "y": 20.},
            {"id": "v2", "x": 56., "y": 40.},
            {"id": "v3", "x": 92., "y": 40.}
        ],
        "edges": [
            {"id": "e0", "from": "v0", "to": "v1",
             "c1": {"x": 12., "y": 8.}, "c2": {"x": 32., "y": 32.}},
            {"id": "e1", "from": "v2", "to": "v3",
             "c1": {"x": 64., "y": 28.}, "c2": {"x": 84., "y": 52.}}
        ],
        "fillRule": "evenodd",
        "curveModes": {"v0": CurveMode::Asymmetric}
    });
    let bytes = export_sketch(&vector_doc(network, 0.)).expect("export");
    let page = page_json(&bytes);
    let layer = find_layer(&page["layers"], "Curve").expect("layer");
    assert_eq!(layer["_class"], "shapeGroup");
    assert!(
        layer
            .pointer("/userInfo/com.futureox.design-kernel/lossy")
            .is_none(),
        "separate curved strokes are not lossy"
    );
    let contours = layer["layers"].as_array().expect("contours");
    assert_eq!(contours.len(), 2);
    for (index, contour) in contours.iter().enumerate() {
        assert_eq!(contour["_class"], "shapePath");
        assert_eq!(contour["isClosed"], false, "stroke contour {index}");
        let points = contour["points"].as_array().expect("points");
        assert_eq!(points.len(), 2);
        assert_eq!(points[0]["hasCurveFrom"], true);
        assert_eq!(points[0]["hasCurveTo"], false);
        assert_eq!(points[1]["hasCurveFrom"], false);
        assert_eq!(points[1]["hasCurveTo"], true);
        assert_ne!(points[0]["curveFrom"], points[0]["point"]);
        assert_ne!(points[1]["curveTo"], points[1]["point"]);
    }
    assert_eq!(contours[0]["points"][0]["curveMode"], 3);

    let reopened = import_sketch_report(&bytes).expect("reopen").document;
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Curve")
        .expect("reopened compound layer");
    assert_eq!(
        node.boolean_operation,
        Some(futureox_design_kernel::boolean::Operation::CompoundEvenodd)
    );
    assert_eq!(node.children.len(), 2);
    for id in &node.children {
        let child = &reopened.nodes[id];
        let network = child.network.as_ref().expect("child network");
        assert_eq!(network.vertices.len(), 2);
        assert_eq!(network.edges.len(), 1);
        assert!(network.edges[0].c1.is_some());
        assert!(network.edges[0].c2.is_some());
        assert_eq!(network.edges[0].from, network.vertices[0].id);
        assert_eq!(network.edges[0].to, network.vertices[1].id);
    }
}

fn find_layer_by_original_id<'a>(layers: &'a Value, id: &str) -> Option<&'a Value> {
    layers.as_array().into_iter().flatten().find_map(|layer| {
        if layer.pointer("/userInfo/com.futureox.design-kernel/originalId") == Some(&json!(id)) {
            return Some(layer);
        }
        find_layer_by_original_id(&layer["layers"], id)
    })
}

fn geometry_contours(curves: &[Curve]) -> Vec<(bool, bool)> {
    // (closed, has_cubic) per authored Move contour.
    let mut contours = Vec::new();
    for curve in curves {
        match curve {
            Curve::Move(_) => contours.push((false, false)),
            Curve::Close => {
                if let Some(last) = contours.last_mut() {
                    last.0 = true;
                }
            }
            Curve::Cubic(_) => {
                if let Some(last) = contours.last_mut() {
                    last.1 = true;
                }
            }
            Curve::Line(_) | Curve::Quad(_) => {}
        }
    }
    contours
}

#[test]
fn sketch_export_from_actual_fig_vector_preserves_each_contour_and_curve() {
    // #3773: vector.fig has compound fill regions and a shared stroke made of
    // several curved contours. Export used to flatten the stroke into one
    // closed polyline with diagonal connectors between the contours.
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig"
    );
    let source = import_fig(input).expect("fig import");
    let group = &source.nodes["fig-0-5"];
    let children = group.children.clone();
    assert_eq!(children.len(), 7);
    let bytes = export_sketch(&source).expect("vector.fig exports to Sketch");
    let page = page_json(&bytes);
    let mut checked_compounds = 0;
    for id in &children {
        let node = &source.nodes[id];
        let geometry = node.vector_geometry.as_ref().expect("fig geometry");
        let curves = if node.fills.is_empty() {
            geometry.stroke.as_ref().unwrap_or(&geometry.fill)
        } else {
            &geometry.fill
        };
        let contours = geometry_contours(curves);
        let layer = find_layer_by_original_id(&page["layers"], id)
            .unwrap_or_else(|| panic!("missing exported layer {id}"));
        let lossy = layer
            .pointer("/userInfo/com.futureox.design-kernel/lossy")
            .and_then(Value::as_array);
        assert!(
            lossy.is_none_or(|notes| !notes.iter().any(|note| note
                .as_str()
                .is_some_and(|text| text.contains("network-topology")))),
            "layer {id} flattened topology: {lossy:?}"
        );
        if contours.len() > 1 {
            checked_compounds += 1;
            assert_eq!(layer["_class"], "shapeGroup", "layer {id}");
            let paths = layer["layers"].as_array().expect("contour layers");
            assert_eq!(paths.len(), contours.len(), "layer {id} contour count");
            for (path, (closed, has_cubic)) in paths.iter().zip(&contours) {
                assert_eq!(path["_class"], "shapePath");
                assert_eq!(path["isClosed"], *closed, "layer {id} contour closure");
                let points = path["points"].as_array().expect("curve points");
                assert!(!points.is_empty());
                if *has_cubic {
                    assert!(
                        points
                            .iter()
                            .any(|point| point["hasCurveFrom"] == true
                                || point["hasCurveTo"] == true),
                        "layer {id} retained its cubic handles"
                    );
                }
            }
        }
    }
    assert!(
        checked_compounds > 0,
        "vector.fig includes a multi-contour compound layer"
    );
    let reopened = import_sketch_report(&bytes)
        .expect("reopen vector.fig Sketch")
        .document;
    reopened.validate().expect("reopened Sketch validates");
}

// ---------------------------------------------------------------------------
// #3724 — Sketch export refuses an editable connector
// ---------------------------------------------------------------------------

#[test]
fn sketch_export_refuses_an_editable_connector() {
    let source = doc(json!({
        "schemaVersion": 10,
        "id": "d",
        "name": "flow",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["a", "b", "link"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "name": "A", "width": 20., "height": 20.},
            "b": {"id": "b", "kind": "rectangle", "name": "B", "width": 20., "height": 20.,
                  "transform": [1., 0., 0., 1., 60., 0.]},
            "link": {"id": "link", "kind": "vector", "name": "Link", "width": 40., "height": 0.,
                "network": {
                    "vertices": [{"id": "v0", "x": 20., "y": 10.}, {"id": "v1", "x": 60., "y": 10.}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}],
                    "fillRule": "evenodd"
                },
                "connector": {
                    "from": {"point": {"x": 20., "y": 10.}, "nodeId": "a", "anchor": {"x": 1., "y": 0.5}},
                    "to": {"point": {"x": 60., "y": 10.}, "nodeId": "b", "anchor": {"x": 0., "y": 0.5}},
                    "style": "straight"
                }}
        }
    }));
    let error = export_sketch(&source).expect_err("connector bindings must not vanish silently");
    assert!(
        error.to_string().contains("editable connector"),
        "specific refusal: {error}"
    );
}

// ---------------------------------------------------------------------------
// #3666 — Sketch export refuses a component set Sketch cannot host
// ---------------------------------------------------------------------------

fn component_set_doc(set: Value, parent: Option<(&str, &str)>) -> Document {
    let mut children = vec!["set".to_string()];
    let mut nodes = serde_json::Map::new();
    nodes.insert("set".into(), set);
    if let Some((id, kind)) = parent {
        children = vec![id.to_string()];
        nodes.insert(
            id.into(),
            json!({"id": id, "kind": kind, "name": "Holder", "width": 300., "height": 200.,
                   "children": ["set"]}),
        );
    }
    doc(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "sets",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": children}],
        "nodes": Value::Object(nodes)
    }))
}

fn master(id: &str, state: &str) -> Value {
    json!({"id": id, "kind": "frame", "name": id, "width": 50., "height": 32.,
           "component": {"variants": {"State": state}, "properties": {}}})
}

#[test]
fn sketch_export_refuses_a_clipping_component_set() {
    let source = component_set_doc(
        json!({"id": "set", "kind": "frame", "name": "Buttons", "width": 125., "height": 32.,
               "componentSet": true, "clip": true, "children": ["a", "b"]}),
        None,
    );
    let error = export_sketch(&source).expect_err("a clipping section must not be written");
    assert!(
        error.to_string().contains("clipping component set"),
        "specific refusal: {error}"
    );
}

#[test]
fn sketch_export_refuses_a_component_set_inside_a_frame() {
    let source = component_set_doc(
        json!({"id": "set", "kind": "frame", "name": "Buttons", "width": 125., "height": 32.,
               "componentSet": true, "children": ["a", "b"]}),
        Some(("holder", "frame")),
    );
    let error = export_sketch(&source).expect_err("a section inside a frame must not be written");
    assert!(
        error
            .to_string()
            .contains("must sit directly under a page or another section"),
        "specific refusal: {error}"
    );
}

#[test]
fn sketch_export_still_writes_a_component_set_directly_under_a_page() {
    let mut set = json!({"id": "set", "kind": "section", "name": "Buttons", "width": 125., "height": 32.,
           "componentSet": true, "children": ["a", "b"]});
    set["children"] = json!(["a", "b"]);
    let mut source = component_set_doc(set, None);
    source.nodes.insert(
        "a".into(),
        serde_json::from_value(master("a", "Off")).unwrap(),
    );
    source.nodes.insert(
        "b".into(),
        serde_json::from_value(master("b", "On")).unwrap(),
    );
    let bytes = export_sketch(&source).expect("a legal section still exports");
    let page = page_json(&bytes);
    let layer = find_layer(&page["layers"], "Buttons").expect("section layer");
    assert_eq!(layer["groupBehavior"].as_i64(), Some(3));
}

// ---------------------------------------------------------------------------
// #3668 — FIG export keeps the authored gaussian-blur effect kind
// ---------------------------------------------------------------------------

#[test]
fn fig_export_keeps_a_gaussian_blur_and_still_writes_a_layer_blur() {
    let blurred = |kind: &str| {
        doc(json!({
            "schemaVersion": 18,
            "id": "d",
            "name": "blur",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
            "nodes": {"n": {
                "id": "n", "kind": "rectangle", "name": "Image", "width": 64., "height": 64.,
                "fills": [{"id": "f", "kind": "solid", "color": "#ff0000", "opacity": 1., "visible": true}],
                "effects": [{"id": "e", "kind": kind, "radius": 9.564871788024902,
                             "color": "#000000", "opacity": 1., "visible": true}]
            }}
        }))
    };
    // FIG has one layer blur, so the archive type alone cannot carry the
    // distinction; the reopened document must still own the authored kind.
    let reopened =
        import_fig(&export_fig(&blurred("gaussian-blur")).expect("gaussian blur exports"))
            .expect("fig import");
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Image")
        .expect("node");
    assert_eq!(node.effects[0].kind, "gaussian-blur");
    assert!((node.effects[0].radius - 9.564871788024902).abs() < 1e-9);

    let reopened =
        import_fig(&export_fig(&blurred("blur")).expect("layer blur exports")).expect("fig import");
    let node = reopened
        .nodes
        .values()
        .find(|n| n.name == "Image")
        .expect("node");
    assert_eq!(
        node.effects[0].kind, "blur",
        "the kernel layer blur is unchanged"
    );
}

// ---------------------------------------------------------------------------
// #3681 — Preserve Appearance admits an inert maskType
// ---------------------------------------------------------------------------

fn adjusted_image_doc(mask: bool, mask_type: Option<&str>) -> Document {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, 4, 4);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut rgba = Vec::new();
        for y in 0..4u8 {
            for x in 0..4u8 {
                rgba.extend([32 + x * 48, 24 + y * 56, 80 + (x + y) * 16, 255]);
            }
        }
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&rgba)
            .unwrap();
    }
    let image = futureox_design_kernel::interop::image_data_uri_public(&bytes);
    let mut node = json!({
        "id": "n", "kind": "rectangle", "name": "Adjusted", "width": 64., "height": 64.,
        "fills": [{"id": "f", "kind": "image", "color": "#000000", "fit": "cover",
                   "image": image, "adjust": {"exposure": 0.23}}]
    });
    node["mask"] = json!(mask);
    if let Some(mask_type) = mask_type {
        node["maskType"] = json!(mask_type);
    }
    doc(json!({
        "schemaVersion": 13,
        "id": "d",
        "name": "appearance",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
        "nodes": {"n": node}
    }))
}

#[test]
fn preserve_appearance_admits_an_inert_mask_type_and_still_refuses_a_real_mask() {
    let (_, diagnostics) =
        export_sketch_preserve_image_appearance(&adjusted_image_doc(false, Some("alpha")))
            .expect("a non-mask layer with an inert maskType bakes");
    assert_eq!(diagnostics.len(), 1, "one rasterized diagnostic");
    assert_eq!(diagnostics[0].size, [64, 64]);

    let error = export_sketch_preserve_image_appearance(&adjusted_image_doc(true, Some("alpha")))
        .expect_err("a real mask keeps its terminal guard");
    assert!(
        error
            .to_string()
            .contains("Preserve Appearance cannot bake the image")
            && error.to_string().contains("preserve-appearance-limit")
            && !error
                .to_string()
                .contains("Sketch cannot preserve image transform/adjust"),
        "the real-mask guard stays terminal: {error}"
    );
}

// ---------------------------------------------------------------------------
// #3754 — Sketch export names a pass-through group
// ---------------------------------------------------------------------------

#[test]
fn sketch_export_names_the_pass_through_group_it_cannot_express() {
    let source = doc(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "blend",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff",
                   "children": ["base", "group"]}],
        "nodes": {
            "base": {"id": "base", "kind": "rectangle", "name": "Base", "width": 96., "height": 80.,
                     "fills": [{"id": "f", "kind": "solid", "color": "#4e94de", "opacity": 1., "visible": true}]},
            "group": {"id": "group", "kind": "group", "name": "Passing", "width": 96., "height": 80.,
                      "blend": "pass-through", "opacity": 1., "children": ["child"]},
            "child": {"id": "child", "kind": "rectangle", "name": "Child", "width": 52., "height": 33.,
                      "transform": [1., 0., 0., 1., 18., 20.], "blend": "screen",
                      "fills": [{"id": "f2", "kind": "solid", "color": "#d55222", "opacity": 1., "visible": true}]}
        }
    }));
    let bytes = export_sketch(&source).expect("export");
    let page = page_json(&bytes);
    let layer = find_layer(&page["layers"], "Passing").expect("group layer");
    let lossy = layer
        .pointer("/userInfo/com.futureox.design-kernel/lossy")
        .and_then(Value::as_array)
        .expect("the affected group carries its own diagnostic");
    let expected = "group-pass-through-isolated-in-sketch:blends=screen:group=Passing";
    assert!(
        lossy.iter().any(|note| note.as_str() == Some(expected)),
        "specific per-group note: {lossy:?}"
    );
    let (_, notes) = export_sketch_report(&source).expect("report");
    assert!(
        notes
            .iter()
            .any(|note| note == &format!("Sketch: {expected}")),
        "report must name the group and affected blend mode: {notes:?}"
    );
    let reopened = import_sketch_report(&bytes).expect("reopen");
    assert!(
        reopened
            .warnings
            .iter()
            .any(|note| note == &format!("Sketch: {expected}")),
        "reopened archive warnings must carry the same specific loss: {:?}",
        reopened.warnings
    );
    // An isolating group must not gain the note.
    let mut isolating = source.clone();
    isolating.nodes.get_mut("group").expect("group").blend = "normal".into();
    let bytes = export_sketch(&isolating).expect("export");
    let page = page_json(&bytes);
    let layer = find_layer(&page["layers"], "Passing").expect("group layer");
    assert!(
        layer
            .pointer("/userInfo/com.futureox.design-kernel/lossy")
            .is_none(),
        "an isolating group stays silent"
    );
}

#[test]
fn sketch_export_report_bounds_nested_pass_through_group_diagnostics() {
    let mut source = doc(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "nested blend",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff",
                   "children": ["group"]}],
        "nodes": {
            "group": {"id": "group", "kind": "group", "name": "Outer",
                      "width": 96., "height": 80., "blend": "pass-through",
                      "children": ["inner"]},
            "inner": {"id": "inner", "kind": "group", "name": "Inner",
                      "width": 96., "height": 80., "blend": "pass-through",
                      "children": ["screen", "difference"]},
            "screen": {"id": "screen", "kind": "rectangle", "name": "Screen",
                       "width": 52., "height": 33., "blend": "screen"},
            "difference": {"id": "difference", "kind": "rectangle", "name": "Difference",
                           "width": 10., "height": 10., "blend": "difference"}
        }
    }));
    source.nodes.get_mut("group").expect("group").name = format!("\u{0}{}", "长".repeat(80));
    let (_, notes) = export_sketch_report(&source).expect("report");
    let outer = notes
        .iter()
        .find(|note| {
            note.starts_with("Sketch: group-pass-through-isolated-in-sketch:blends=")
                && note.ends_with(&format!(":group={}", "长".repeat(40)))
        })
        .expect("named group diagnostic");
    assert!(outer.contains(":blends=difference,screen:"), "{outer}");
    assert!(outer.chars().count() <= "Sketch: ".len() + 160, "{outer}");
    assert!(!outer.chars().any(char::is_control), "{outer}");
    assert!(
        notes.iter().any(|note| note.ends_with(":group=Inner")),
        "nested pass-through group keeps its own name: {notes:?}"
    );

    let mut plain = source.clone();
    for id in ["screen", "difference"] {
        plain.nodes.get_mut(id).expect(id).blend = "normal".into();
    }
    let (_, notes) = export_sketch_report(&plain).expect("plain report");
    assert!(
        notes
            .iter()
            .any(|note| note == "Sketch: group-pass-through-isolated-in-sketch"),
        "plain pass-through groups keep the generic token: {notes:?}"
    );
}
