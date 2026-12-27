//! Preserve the original 117.sketch payload oracle across the FIG schema upgrade.
use futureox_design_kernel::{fig, interop};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Fields the current export schema adds on top of the pinned v106 schema
/// chunk. `handleMirroring` is Figma's own vertex-style override (#3721),
/// `futureoxEffectKind` is our namespace marker for the effect kind that a
/// single FIG layer blur cannot spell out (#3668), and `targetAspectRatio`
/// is the locked-aspect ratio (#4366). None exists in the legacy chunk, so
/// the projection legitimately cannot carry them.
const POST_V106_FIELDS: [&str; 3] = ["handleMirroring", "futureoxEffectKind", "targetAspectRatio"];

fn strip_post_v106(value: &mut Value, removed: &mut usize) {
    match value {
        Value::Object(map) => {
            for field in POST_V106_FIELDS {
                if map.remove(field).is_some() {
                    *removed += 1;
                }
            }
            for (_, child) in map.iter_mut() {
                strip_post_v106(child, removed);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_post_v106(item, removed);
            }
        }
        _ => {}
    }
}

fn count_field(value: &Value, field: &str) -> usize {
    match value {
        Value::Object(map) => {
            usize::from(map.contains_key(field))
                + map
                    .values()
                    .map(|child| count_field(child, field))
                    .sum::<usize>()
        }
        Value::Array(items) => items.iter().map(|item| count_field(item, field)).sum(),
        _ => 0,
    }
}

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
    // Only the 30 positive subpixel VECTOR boxes used the old 0.01
    // normalization floor. Verify the new 1:1 scale before projecting it
    // back, keeping the complete legacy byte oracle below unchanged.
    let mut thin = 0;
    for node in nodes {
        if node["type"] == "VECTOR" && node["size"]["y"] == json!(1e-6_f32 as f64) {
            assert_eq!(node["vectorData"]["normalizedSize"], node["size"]);
            node["vectorData"]["normalizedSize"]["y"] = json!(0.01_f32 as f64);
            thin += 1;
        }
    }
    assert_eq!(thin, 30);
    let mut legacy =
        include_bytes!("../../../../testing/fixtures/regression/fig-v106-schema-1cf04ce62.bin")
            .to_vec();
    legacy.extend_from_slice(&0u32.to_le_bytes());
    // Preserve the corrected RAW line heights, right alignment, #2821-#2824
    // Sketch import fidelity (exact triangles, border/shadow alpha, NSData text),
    // and abf4cf956 hidden Sketch outline clip visibility through the legacy schema.
    let rebuilt = fig::rewrite_canvas(&legacy, &message).unwrap();
    // Every field the legacy chunk can express must survive the projection.
    // The post-v106 additions are removed from the expectation first, because
    // dropping them is the whole point of projecting onto the older schema.
    let mut expected = message.clone();
    let target_aspect_ratios = count_field(&expected, "targetAspectRatio");
    let mut removed = 0usize;
    strip_post_v106(&mut expected, &mut removed);
    assert_eq!(
        fig::decode_canvas(&rebuilt).unwrap(),
        expected,
        "legacy projection changed a field or blob"
    );
    // The full native 117 import and export at 3737510a1 produces 8d0ac146
    // with the v106 schema. Keep the complete field/blob comparison above
    // and pin its byte representation independently of the RGBA oracle.
    // The projected payload gained the vertex style override table that
    // `handleMirroring` requires (#3721) and the per-segment paragraph
    // overrides #3750 now writes, so the v106 bytes are no longer the
    // pre-#3721/pre-#3750 `9a757291…`. Everything the legacy chunk can express
    // is still projected losslessly, which the equality assertion above proves.
    assert_eq!(
        format!("{:x}", Sha256::digest(&rebuilt)),
        "8d0ac1468217653402c2ed0221818bf997f03d1b928a3360a23c5235ece3b12a"
    );
    assert_eq!(
        removed,
        252 + 1 + target_aspect_ratios,
        "252 handle modes, one Gaussian blur, and {target_aspect_ratios} target aspect ratios"
    );
}
