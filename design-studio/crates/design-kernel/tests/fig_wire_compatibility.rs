//! Preserve the original 117.sketch payload oracle across the FIG schema upgrade.
use futureox_design_kernel::{fig, interop};
use serde_json::json;
use sha2::{Digest, Sha256};

#[test]
fn sketch_117_preserves_the_complete_legacy_kiwi_message() {
    let source = include_bytes!("../../../../testing/fixtures/user-regression-20261109/117.sketch");
    let report = interop::import_sketch_report(source).unwrap();
    let bundle = fig::export_fig(&report.document).unwrap();
    let files = interop::read_zip_public(&bundle).unwrap();
    let canvas = &files["canvas.fig"];
    let mut message = fig::decode_canvas(canvas).unwrap();
    let nodes = message["nodeChanges"].as_array_mut().unwrap();
    assert_eq!(nodes.len(), 754);
    assert_eq!(nodes[0]["type"], "DOCUMENT");
    assert_eq!(nodes[1]["type"], "CANVAS");
    // Version 106 now spells out six defaults on both roots. Assert every
    // value before projecting back to the earlier implicit representation.
    let defaults = json!({
        "visible":true, "opacity":1.0, "strokeWeight":0.0,
        "strokeAlign":"CENTER", "strokeJoin":"BEVEL",
        "transform":{"m00":1.0,"m01":0.0,"m02":0.0,"m10":0.0,"m11":1.0,"m12":0.0}
    });
    for root in &mut nodes[..2] {
        for (key, value) in defaults.as_object().unwrap() {
            assert_eq!(
                root.as_object_mut().unwrap().remove(key).as_ref(),
                Some(value),
                "{key}"
            );
        }
    }
    assert_eq!(nodes[1]["parentIndex"]["position"], "!");
    nodes[1]["parentIndex"]["position"] = json!("p000000");
    // dbbf3187b gives these eight nested artboards their default white
    // background. Verify each field before restoring its historical value.
    let white = json!([{
        "type": "SOLID", "color": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0},
        "opacity": 1.0, "visible": true, "blendMode": "NORMAL"
    }]);
    for id in [76, 106, 158, 225, 265, 348, 526, 554] {
        let frame = nodes
            .iter_mut()
            .find(|node| node["guid"] == json!({"sessionID": 1, "localID": id}))
            .expect("nested artboard");
        assert_eq!(frame["type"], "FRAME");
        assert_eq!(frame["fillPaints"], white);
        frame["fillPaints"] = json!([]);
    }
    let mut legacy =
        include_bytes!("../../../../testing/fixtures/regression/fig-v106-schema-1cf04ce62.bin")
            .to_vec();
    legacy.extend_from_slice(&0u32.to_le_bytes());
    let rebuilt = fig::rewrite_canvas(&legacy, &message).unwrap();
    assert!(
        fig::decode_canvas(&rebuilt).unwrap() == message,
        "legacy projection changed a field or blob"
    );
    assert_eq!(
        format!("{:x}", Sha256::digest(&rebuilt)),
        "cc057f1a72067d69831b3bddbec9deb18f87cd05311aa3b45d7d8b2ea2355533"
    );
}
