//! Regression coverage for #7937:
//! - Representable FIG vectors with valid finite `vectorData.vectorNetworkBlob`
//!   and non-finite cached `fillGeometry.commandsBlob` open cleanly via their
//!   authoritative finite network.
//! - Non-representable FIG vectors with non-finite coordinates fail closed with
//!   structured, content-free diagnostics (schema object type, field, coordinate
//!   kind, and actionable guidance, with zero layer name/ID leakage).
use futureox_design_kernel::{
    fig,
    fig_geometry::{decode_commands, decode_fill_commands, decode_network},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn guid(s: u64, l: u64) -> Value {
    json!({"sessionID": s, "localID": l})
}

fn canvas_tree(extra: Vec<Value>) -> Value {
    let mut changes = vec![
        json!({"guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"}),
        json!({"guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(0, 0), "position": "a"}}),
    ];
    changes.extend(extra);
    json!({"nodeChanges": changes})
}

fn valid_square_network_blob() -> Vec<u8> {
    let mut data = Vec::new();
    for word in [4u32, 4, 1] {
        data.extend(word.to_le_bytes());
    }
    for (x, y) in [(0f32, 0f32), (20., 0.), (20., 20.), (0., 20.)] {
        data.extend(0u32.to_le_bytes());
        data.extend(x.to_le_bytes());
        data.extend(y.to_le_bytes());
    }
    for (a, b) in [(0u32, 1u32), (1, 2), (2, 3), (3, 0)] {
        data.extend(0u32.to_le_bytes());
        data.extend(a.to_le_bytes());
        data.extend([0u8; 8]);
        data.extend(b.to_le_bytes());
        data.extend([0u8; 8]);
    }
    for word in [1u32, 1, 4, 0, 1, 2, 3] {
        data.extend(word.to_le_bytes());
    }
    data
}

fn nonfinite_commands_blob(op: u8, bad: f32) -> Vec<u8> {
    let mut bytes = Vec::new();
    if op == 1 {
        bytes.push(1);
        bytes.extend(bad.to_le_bytes());
        bytes.extend(0f32.to_le_bytes());
    } else {
        bytes.push(1);
        bytes.extend(0f32.to_le_bytes());
        bytes.extend(0f32.to_le_bytes());
        bytes.push(op);
        let pairs = match op {
            2 => 1,
            3 => 2,
            4 => 3,
            _ => 1,
        };
        for i in 0..pairs {
            let v = if i == 0 { bad } else { 10.0f32 };
            bytes.extend(v.to_le_bytes());
            bytes.extend(5.0f32.to_le_bytes());
        }
    }
    bytes
}

#[test]
fn issue_7937_fig_geometry_reports_nonfinite_value_kind_and_slot() {
    let mut bad_vertex = valid_square_network_blob();
    bad_vertex[16..20].copy_from_slice(&f32::NAN.to_le_bytes());
    let err = decode_network(&bad_vertex, 1., 1.).err().unwrap();
    assert!(err.starts_with("Nonfinite FIG coordinate"));
    assert!(err.contains("NaN"));
    assert!(err.contains("vectorNetworkBlob vertex coordinate"));

    let mut bad_tangent = valid_square_network_blob();
    let edge0_ta_offset = 12 + 4 * 12 + 8;
    bad_tangent[edge0_ta_offset..edge0_ta_offset + 4]
        .copy_from_slice(&f32::INFINITY.to_le_bytes());
    let err = decode_network(&bad_tangent, 1., 1.).err().unwrap();
    assert!(err.starts_with("Nonfinite FIG coordinate"));
    assert!(err.contains("Infinity"));
    assert!(err.contains("vectorNetworkBlob edge tangent"));

    let err = decode_commands(&nonfinite_commands_blob(4, f32::NAN)).unwrap_err();
    assert!(err.starts_with("Nonfinite FIG coordinate"));
    assert!(err.contains("NaN"));
    assert!(err.contains("commandsBlob cubic command"));

    let err = decode_fill_commands(&nonfinite_commands_blob(2, f32::NEG_INFINITY)).unwrap_err();
    assert!(err.starts_with("Nonfinite FIG coordinate"));
    assert!(err.contains("Infinity"));
    assert!(err.contains("commandsBlob line command"));
}

#[test]
fn issue_7937_representable_vector_falls_back_to_finite_network_when_fill_geometry_is_nonfinite() {
    let input = canvas_tree(vec![json!({
        "guid": guid(1, 3),
        "type": "VECTOR",
        "name": "SecretVectorLayerName",
        "parentIndex": {"guid": guid(0, 1), "position": "a"},
        "size": {"x": 20.0, "y": 20.0},
        "fillPaints": [{"type": "SOLID", "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0}, "visible": true, "opacity": 1.0}],
        "vectorData": {"vectorNetworkBlob": 0, "normalizedSize": {"x": 20.0, "y": 20.0}},
        "fillGeometry": [{"windingRule": "NONZERO", "commandsBlob": 1, "styleID": 0}]
    })]);
    let blobs = vec![
        valid_square_network_blob(),
        nonfinite_commands_blob(4, f32::NAN),
    ];
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), blobs)
        .expect("representable vector with finite network must open");
    doc.validate().expect("imported document validates");
    let node = &doc.nodes["fig-1-3"];
    assert!(node.network.is_some());
    assert_eq!(node.network.as_ref().unwrap().vertices.len(), 4);
    let receipt = &doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]["fig-1-3"]
        ["bindings"]["figUntranslated"];
    assert!(receipt
        .as_str()
        .unwrap()
        .contains("fillGeometry contained nonfinite coordinates"));
}

#[test]
fn issue_7937_nonrepresentable_nonfinite_fig_fails_closed_with_content_free_diagnostics() {
    // 1. fillGeometry has NaN and no vectorNetworkBlob fallback.
    let no_network = canvas_tree(vec![json!({
        "guid": guid(1, 3),
        "type": "VECTOR",
        "name": "PrivateClientLogoSecret",
        "parentIndex": {"guid": guid(0, 1), "position": "a"},
        "size": {"x": 20.0, "y": 20.0},
        "fillPaints": [{"type": "SOLID", "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0}, "visible": true, "opacity": 1.0}],
        "fillGeometry": [{"windingRule": "NONZERO", "commandsBlob": 0, "styleID": 0}]
    })]);
    let err = fig::document_from_canvas(
        &no_network,
        BTreeMap::new(),
        vec![nonfinite_commands_blob(4, f32::NAN)],
    )
    .unwrap_err()
    .to_string();
    assert!(err.contains("Nonfinite FIG coordinate"), "got: {err}");
    assert!(err.contains("objectType=VECTOR"), "got: {err}");
    assert!(err.contains("field=fillGeometry.commandsBlob"), "got: {err}");
    assert!(err.contains("NaN"), "got: {err}");
    assert!(err.contains("cubic command"), "got: {err}");
    assert!(!err.contains("PrivateClientLogoSecret"), "must be content-free: {err}");
    assert!(!err.contains("fig-1-3"), "must not leak node IDs: {err}");

    // 2. vectorData.vectorNetworkBlob has Infinity tangent.
    let mut bad_network = valid_square_network_blob();
    let edge0_ta_offset = 12 + 4 * 12 + 8;
    bad_network[edge0_ta_offset..edge0_ta_offset + 4]
        .copy_from_slice(&f32::INFINITY.to_le_bytes());
    let bad_vec = canvas_tree(vec![json!({
        "guid": guid(1, 4),
        "type": "VECTOR",
        "name": "TopSecretPath",
        "parentIndex": {"guid": guid(0, 1), "position": "a"},
        "size": {"x": 20.0, "y": 20.0},
        "vectorData": {"vectorNetworkBlob": 0, "normalizedSize": {"x": 20.0, "y": 20.0}}
    })]);
    let err = fig::document_from_canvas(&bad_vec, BTreeMap::new(), vec![bad_network])
        .unwrap_err()
        .to_string();
    assert!(err.contains("Nonfinite FIG coordinate"), "got: {err}");
    assert!(err.contains("objectType=VECTOR"), "got: {err}");
    assert!(err.contains("field=vectorData.vectorNetworkBlob"), "got: {err}");
    assert!(err.contains("Infinity"), "got: {err}");
    assert!(!err.contains("TopSecretPath"), "must be content-free: {err}");
    assert!(!err.contains("fig-1-4"), "must not leak node IDs: {err}");
}
