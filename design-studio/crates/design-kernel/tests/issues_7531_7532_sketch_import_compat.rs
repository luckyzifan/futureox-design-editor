//! Regression & contract tests for Sketch import compatibility issues:
//! - #7531: Degenerate zero-width / zero-height normalized `shapePath`
//!   `curvePoints` carrying `{NaN, y}` / `{x, NaN}` (`0.0 / 0.0`).
//! - #7532: Explicit inspection and isolated unambiguous repair/copy entry for
//!   legacy `shapeGroup` + descendant `shapePath` sharing a `do_objectID`,
//!   while keeping strict default rejection and fail-closed ambiguity blocking.
use futureox_design_kernel::interop::{
    self, Error, SketchDuplicateIdAmbiguity, SketchImportOptions, SketchImportRefusal,
};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

const DOC_ID: &str = "10000000-0000-4000-8000-000000000001";
const PAGE_ID: &str = "10000000-0000-4000-8000-000000000002";
const PATH_ID: &str = "20000000-0000-4000-8000-000000000001";
const DUP_ID: &str = "30000000-0000-4000-8000-000000000001";
const OTHER_ID: &str = "40000000-0000-4000-8000-000000000001";
const MASTER_ID: &str = "50000000-0000-4000-8000-000000000001";
const INSTANCE_ID: &str = "50000000-0000-4000-8000-000000000002";
const SYMBOL_ID: &str = "50000000-0000-4000-8000-000000000003";

fn zip_entries(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn sketch_archive(meta: Value, layers: Vec<Value>) -> Vec<u8> {
    let document = json!({
        "_class": "document",
        "do_objectID": DOC_ID,
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": format!("pages/{PAGE_ID}")}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": PAGE_ID,
        "name": "Page 1",
        "layers": layers
    });
    zip_entries(&[
        ("meta.json", serde_json::to_vec(&meta).unwrap()),
        ("document.json", serde_json::to_vec(&document).unwrap()),
        (
            &format!("pages/{PAGE_ID}.json"),
            serde_json::to_vec(&page).unwrap(),
        ),
    ])
}

fn sketch_70_3_meta() -> Value {
    json!({
        "app": "com.bohemiancoding.sketch3",
        "appVersion": "70.3",
        "version": 134
    })
}

fn sketch_68_2_meta() -> Value {
    json!({
        "app": "com.bohemiancoding.sketch3",
        "appVersion": "68.2",
        "version": 131
    })
}

fn curve_point(
    point: &str,
    curve_from: &str,
    curve_to: &str,
    has_from: bool,
    has_to: bool,
) -> Value {
    json!({
        "_class": "curvePoint",
        "cornerRadius": 0,
        "curveFrom": curve_from,
        "curveMode": 1,
        "curveTo": curve_to,
        "hasCurveFrom": has_from,
        "hasCurveTo": has_to,
        "point": point
    })
}

fn open_shape_path(id: &str, x: f64, y: f64, width: f64, height: f64, points: Vec<Value>) -> Value {
    json!({
        "_class": "shapePath",
        "do_objectID": id,
        "name": "Line",
        "isVisible": true,
        "isClosed": false,
        "frame": {
            "_class": "rect",
            "constrainProportions": false,
            "x": x,
            "y": y,
            "width": width,
            "height": height
        },
        "points": points,
        "style": {
            "_class": "style",
            "borders": [{
                "_class": "border",
                "isEnabled": true,
                "fillType": 0,
                "position": 0,
                "thickness": 2,
                "color": {"_class": "color", "red": 0.1, "green": 0.2, "blue": 0.3, "alpha": 1}
            }]
        }
    })
}

fn shape_group_with_child(group_id: &str, child: Value) -> Value {
    json!({
        "_class": "shapeGroup",
        "do_objectID": group_id,
        "name": "Legacy Shape Group",
        "isVisible": true,
        "frame": {
            "_class": "rect",
            "constrainProportions": false,
            "x": 0,
            "y": 0,
            "width": 64,
            "height": 64
        },
        "style": {
            "_class": "style",
            "windingRule": 1,
            "borders": [{
                "_class": "border",
                "isEnabled": true,
                "fillType": 0,
                "position": 0,
                "thickness": 1,
                "color": {"_class": "color", "red": 0, "green": 0, "blue": 0, "alpha": 1}
            }]
        },
        "layers": [child]
    })
}

fn valid_open_path(id: &str) -> Value {
    open_shape_path(
        id,
        0.0,
        0.0,
        64.0,
        64.0,
        vec![
            curve_point("{0, 0}", "{0, 0}", "{0, 0}", false, false),
            curve_point("{1, 1}", "{1, 1}", "{1, 1}", false, false),
        ],
    )
}

#[test]
fn issue_7531_vertical_zero_width_open_shapepath_nan_x_imports_and_roundtrips() {
    let layer = open_shape_path(
        PATH_ID,
        0.0,
        0.0,
        0.0,
        64.0,
        vec![
            curve_point("{NaN, 0}", "{NaN, 0}", "{NaN, 0}", false, false),
            curve_point("{NaN, 1}", "{NaN, 1}", "{NaN, 1}", false, false),
        ],
    );
    let bytes = sketch_archive(sketch_70_3_meta(), vec![layer]);
    let original_bytes = bytes.clone();

    let inspection = interop::inspect_sketch_import_compatibility(&bytes).unwrap();
    assert!(!inspection.has_duplicate_id_conflicts);
    assert_eq!(inspection.degenerate_zero_extent_nan_path_count, 1);

    let report =
        interop::import_sketch_report(&bytes).expect("zero-width vertical NaN path imports");
    assert_eq!(
        bytes, original_bytes,
        "source archive bytes must stay untouched"
    );
    report.document.validate().unwrap();
    assert!(report.duplicate_id_repair.is_none());
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("zero-extent-path-nan-axis-collapsed")),
        "expected degenerate NaN axis warning, got: {:?}",
        report.warnings
    );

    let node = &report.document.nodes[PATH_ID];
    assert_eq!(node.kind, "vector");
    assert_eq!(node.width, 1e-6);
    assert_eq!(node.height, 64.0);
    let net = node.network.as_ref().expect("vector network");
    assert_eq!(net.vertices.len(), 2);
    assert_eq!(net.edges.len(), 1);
    assert_eq!((net.vertices[0].x, net.vertices[0].y), (0.0, 0.0));
    assert_eq!((net.vertices[1].x, net.vertices[1].y), (0.0, 64.0));
    assert_eq!(net.edges[0].c1, None);
    assert_eq!(net.edges[0].c2, None);

    // Round-trip through Sketch export produces finite normalized coordinates without NaN.
    let reexported = interop::export_sketch(&report.document).unwrap();
    let reopened = interop::import_sketch_report(&reexported).unwrap();
    reopened.document.validate().unwrap();
    assert!(
        !reopened
            .warnings
            .iter()
            .any(|w| w.contains("zero-extent-path-nan-axis-collapsed")),
        "re-exported archive must not retain NaN coordinates"
    );
    let reopened_net = reopened.document.nodes[PATH_ID].network.as_ref().unwrap();
    assert_eq!(
        (reopened_net.vertices[0].x, reopened_net.vertices[0].y),
        (0.0, 0.0)
    );
    assert_eq!(
        (reopened_net.vertices[1].x, reopened_net.vertices[1].y),
        (0.0, 64.0)
    );
}

#[test]
fn issue_7531_horizontal_zero_height_open_shapepath_nan_y_imports_and_roundtrips() {
    let layer = open_shape_path(
        PATH_ID,
        12.0,
        24.0,
        64.0,
        0.0,
        vec![
            curve_point("{0, NaN}", "{0, NaN}", "{0, NaN}", false, false),
            curve_point("{1, NaN}", "{1, NaN}", "{1, NaN}", false, false),
        ],
    );
    let bytes = sketch_archive(sketch_70_3_meta(), vec![layer]);

    let inspection = interop::inspect_sketch_import_compatibility(&bytes).unwrap();
    assert_eq!(inspection.degenerate_zero_extent_nan_path_count, 1);

    let report =
        interop::import_sketch_report(&bytes).expect("zero-height horizontal NaN path imports");
    report.document.validate().unwrap();
    let node = &report.document.nodes[PATH_ID];
    assert_eq!(node.width, 64.0);
    assert_eq!(node.height, 1e-6);
    assert_eq!(node.transform.0[4], 12.0);
    assert_eq!(node.transform.0[5], 24.0);
    let net = node.network.as_ref().unwrap();
    assert_eq!(net.vertices.len(), 2);
    assert_eq!(net.edges.len(), 1);
    assert_eq!((net.vertices[0].x, net.vertices[0].y), (0.0, 0.0));
    assert_eq!((net.vertices[1].x, net.vertices[1].y), (64.0, 0.0));

    let reexported = interop::export_sketch(&report.document).unwrap();
    let reopened = interop::import_sketch_report(&reexported).unwrap();
    reopened.document.validate().unwrap();
    let reopened_net = reopened.document.nodes[PATH_ID].network.as_ref().unwrap();
    assert_eq!(
        (reopened_net.vertices[0].x, reopened_net.vertices[0].y),
        (0.0, 0.0)
    );
    assert_eq!(
        (reopened_net.vertices[1].x, reopened_net.vertices[1].y),
        (64.0, 0.0)
    );
}

#[test]
fn issue_7531_collapsed_axis_handles_work_while_nondegenerate_and_infinite_values_reject() {
    // Collapsed zero-width axis with enabled handle along the same zero-width axis succeeds.
    let collapsed_handle = open_shape_path(
        PATH_ID,
        0.0,
        0.0,
        0.0,
        64.0,
        vec![
            curve_point("{NaN, 0}", "{NaN, 0.25}", "{NaN, 0}", true, false),
            curve_point("{NaN, 1}", "{NaN, 1}", "{NaN, 0.75}", false, true),
        ],
    );
    let report =
        interop::import_sketch_report(&sketch_archive(sketch_70_3_meta(), vec![collapsed_handle]))
            .expect("enabled handles on collapsed zero-width axis should resolve to x=0");
    report.document.validate().unwrap();
    let net = report.document.nodes[PATH_ID].network.as_ref().unwrap();
    assert_eq!(net.edges[0].c1.map(|p| (p.x, p.y)), Some((0.0, 16.0)));
    assert_eq!(net.edges[0].c2.map(|p| (p.x, p.y)), Some((0.0, 48.0)));

    // Every non-zero-axis NaN, enabled handle NaN on a non-zero axis, or Infinity MUST fail closed.
    let reject_cases: &[(&str, Value, Value)] = &[
        (
            "non-zero width with NaN X",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                64.0,
                64.0,
                vec![
                    curve_point("{NaN, 0}", "{NaN, 0}", "{NaN, 0}", false, false),
                    curve_point("{1, 1}", "{1, 1}", "{1, 1}", false, false),
                ],
            ),
        ),
        (
            "non-zero height with NaN Y",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                64.0,
                64.0,
                vec![
                    curve_point("{0, NaN}", "{0, NaN}", "{0, NaN}", false, false),
                    curve_point("{1, 1}", "{1, 1}", "{1, 1}", false, false),
                ],
            ),
        ),
        (
            "zero-width axis with NaN on non-zero Y axis",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                0.0,
                64.0,
                vec![
                    curve_point("{NaN, NaN}", "{NaN, NaN}", "{NaN, NaN}", false, false),
                    curve_point("{NaN, 1}", "{NaN, 1}", "{NaN, 1}", false, false),
                ],
            ),
        ),
        (
            "zero-height axis with NaN on non-zero X axis",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                64.0,
                0.0,
                vec![
                    curve_point("{NaN, NaN}", "{NaN, NaN}", "{NaN, NaN}", false, false),
                    curve_point("{1, NaN}", "{1, NaN}", "{1, NaN}", false, false),
                ],
            ),
        ),
        (
            "zero-width axis with enabled handle NaN on non-zero Y axis",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                0.0,
                64.0,
                vec![
                    curve_point("{NaN, 0}", "{NaN, NaN}", "{NaN, 0}", true, false),
                    curve_point("{NaN, 1}", "{NaN, 1}", "{NaN, 1}", false, false),
                ],
            ),
        ),
        (
            "non-zero frame with enabled handle NaN",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                64.0,
                64.0,
                vec![
                    curve_point("{0, 0}", "{NaN, 0.5}", "{0, 0}", true, false),
                    curve_point("{1, 1}", "{1, 1}", "{1, 1}", false, false),
                ],
            ),
        ),
        (
            "Infinity on zero-width axis (not 0/0 NaN)",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                0.0,
                64.0,
                vec![
                    curve_point("{inf, 0}", "{inf, 0}", "{inf, 0}", false, false),
                    curve_point("{0, 1}", "{0, 1}", "{0, 1}", false, false),
                ],
            ),
        ),
        (
            "Infinity on non-zero frame",
            sketch_70_3_meta(),
            open_shape_path(
                PATH_ID,
                0.0,
                0.0,
                64.0,
                64.0,
                vec![
                    curve_point("{Infinity, 0}", "{0, 0}", "{0, 0}", false, false),
                    curve_point("{1, 1}", "{1, 1}", "{1, 1}", false, false),
                ],
            ),
        ),
        (
            "un-normalized Futureox pixel path with zero width and NaN",
            json!({"app": "com.futureox.design-kernel", "version": 146}),
            json!({
                "_class": "shapePath",
                "do_objectID": PATH_ID,
                "name": "PixelLine",
                "isVisible": true,
                "isClosed": false,
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 0, "height": 64},
                "userInfo": {"com.futureox.design-kernel": {"originalId": "pixel-line"}},
                "points": [
                    curve_point("{NaN, 0}", "{NaN, 0}", "{NaN, 0}", false, false),
                    curve_point("{NaN, 64}", "{NaN, 64}", "{NaN, 64}", false, false),
                ]
            }),
        ),
    ];

    for (label, meta, layer) in reject_cases {
        let bytes = sketch_archive(meta.clone(), vec![layer.clone()]);
        let err = interop::import_sketch_report(&bytes)
            .err()
            .unwrap_or_else(|| panic!("case `{label}` must be rejected"));
        assert!(
            err.to_string().contains("Invalid vector network"),
            "case `{label}` expected Invalid vector network, got: {err}"
        );
    }

    // Scene-level finite coordinate validation stays strictly intact.
    let mut doc = report.document;
    let net = std::sync::Arc::make_mut(
        doc.nodes
            .get_mut(PATH_ID)
            .unwrap()
            .network
            .as_mut()
            .unwrap(),
    );
    net.vertices[0].x = f64::NAN;
    let scene_err = doc
        .validate()
        .expect_err("scene validation must reject NaN vertices");
    assert!(scene_err.contains("Invalid vector network"), "{scene_err}");
}

#[test]
fn issue_7532_default_strict_import_rejects_and_explicit_isolated_repair_succeeds() {
    for (meta, child_id) in [
        (sketch_68_2_meta(), DUP_ID.to_string()),
        (sketch_70_3_meta(), DUP_ID.to_ascii_lowercase()),
    ] {
        let bytes = sketch_archive(
            meta,
            vec![shape_group_with_child(DUP_ID, valid_open_path(&child_id))],
        );
        let snapshot = bytes.clone();

        // 1. Default strict import MUST remain fail-closed.
        let strict_err = interop::import_sketch_report(&bytes)
            .err()
            .expect("default import must reject duplicate native object IDs");
        assert!(
            matches!(strict_err, Error::InvalidDocument(ref msg) if msg == "Repeated native Sketch object ID"),
            "unexpected strict error: {strict_err}"
        );
        let default_opts_err =
            interop::import_sketch_report_with_options(&bytes, SketchImportOptions::default())
                .err()
                .expect("default options must stay strict");
        assert!(matches!(
            default_opts_err,
            Error::InvalidDocument(ref msg) if msg == "Repeated native Sketch object ID"
        ));

        // 2. Read-only inspection reports exact conflicting classes, counts, and repairability.
        let inspection = interop::inspect_sketch_import_compatibility(&bytes).unwrap();
        assert!(inspection.has_duplicate_id_conflicts);
        assert_eq!(inspection.conflicting_id_count, 1);
        assert_eq!(inspection.total_conflicting_objects, 2);
        assert_eq!(inspection.object_class_counts.get("shapeGroup"), Some(&1));
        assert_eq!(inspection.object_class_counts.get("shapePath"), Some(&1));
        assert_eq!(inspection.repairable_group_count, 1);
        assert_eq!(inspection.ambiguous_group_count, 0);
        assert!(inspection.can_repair_unambiguous);
        assert_eq!(inspection.conflict_groups.len(), 1);
        assert_eq!(
            inspection.conflict_groups[0].object_classes,
            vec!["shapeGroup", "shapePath"]
        );
        assert!(inspection.conflict_groups[0].repairable);
        assert!(inspection.conflict_groups[0].ambiguity_reasons.is_empty());

        // 3. Explicit opt-in repair imports cleanly on an isolated copy.
        let report = interop::import_sketch_report_with_options(
            &bytes,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            },
        )
        .expect("explicit unambiguous repair must succeed");
        assert_eq!(bytes, snapshot, "original bytes must remain unmodified");
        report.document.validate().unwrap();
        let repair = report
            .duplicate_id_repair
            .as_ref()
            .expect("repair summary attached");
        assert_eq!(repair.repaired_group_count, 1);
        assert_eq!(repair.reassigned_object_count, 1);
        assert_eq!(repair.object_class_counts.get("shapeGroup"), Some(&1));
        assert_eq!(repair.object_class_counts.get("shapePath"), Some(&1));
        assert!(
            report
                .warnings
                .iter()
                .any(|w| w.contains("repaired unambiguous duplicate native object IDs")),
            "expected repair warning, got: {:?}",
            report.warnings
        );

        assert_eq!(report.document.pages[0].children.len(), 1);
        let repaired_group_id = &report.document.pages[0].children[0];
        assert!(
            !repaired_group_id.eq_ignore_ascii_case(DUP_ID),
            "parent shapeGroup must receive a fresh distinct UUID"
        );
        let group_node = &report.document.nodes[repaired_group_id];
        assert_eq!(group_node.children, vec![child_id.clone()]);
        assert!(report.document.nodes.contains_key(&child_id));

        // 4. Isolated archive copy generator produces a clean archive accepted by strict import.
        let (repaired_zip, copy_summary) =
            interop::repair_sketch_archive_copy(&bytes).expect("repair copy succeeds");
        assert_eq!(bytes, snapshot);
        assert_ne!(repaired_zip, bytes);
        assert_eq!(copy_summary.repaired_group_count, 1);
        assert_eq!(copy_summary.reassigned_object_count, 1);
        let reinspect = interop::inspect_sketch_import_compatibility(&repaired_zip).unwrap();
        assert!(!reinspect.has_duplicate_id_conflicts);
        let strict_reopened = interop::import_sketch_report(&repaired_zip)
            .expect("repaired copy must pass strict default import");
        strict_reopened.document.validate().unwrap();
        assert!(strict_reopened.duplicate_id_repair.is_none());
    }
}

#[test]
fn issue_7532_ambiguous_symbol_overrides_and_symbol_linkage_fail_closed() {
    let make_symbol_master = |extra_props: Value| -> Value {
        let mut master = json!({
            "_class": "symbolMaster",
            "do_objectID": MASTER_ID,
            "symbolID": SYMBOL_ID,
            "name": "Icon",
            "isVisible": true,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 64, "height": 64},
            "layers": [shape_group_with_child(DUP_ID, valid_open_path(DUP_ID))]
        });
        if !extra_props.is_null() {
            master["overrideProperties"] = extra_props;
        }
        master
    };

    // Case 1: Modern symbolInstance.overrideValues targeting DUP_ID.
    let instance_modern = json!({
        "_class": "symbolInstance",
        "do_objectID": INSTANCE_ID,
        "symbolID": SYMBOL_ID,
        "name": "Icon Instance",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 100, "y": 0, "width": 64, "height": 64},
        "overrideValues": [{
            "_class": "overrideValue",
            "overrideName": format!("{DUP_ID}_isVisible"),
            "value": false
        }]
    });
    let bytes_modern = sketch_archive(
        sketch_70_3_meta(),
        vec![make_symbol_master(Value::Null), instance_modern],
    );

    // Case 2: Nested override path referencing DUP_ID.
    let instance_nested = json!({
        "_class": "symbolInstance",
        "do_objectID": INSTANCE_ID,
        "symbolID": SYMBOL_ID,
        "name": "Icon Nested",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 100, "y": 0, "width": 64, "height": 64},
        "overrideValues": [{
            "_class": "overrideValue",
            "overrideName": format!("{OTHER_ID}/{DUP_ID}_layerStyle"),
            "value": "STYLE-1"
        }]
    });
    let bytes_nested = sketch_archive(
        sketch_70_3_meta(),
        vec![make_symbol_master(Value::Null), instance_nested],
    );

    // Case 3: Legacy Sketch 43-52 overrides dictionary referencing DUP_ID.
    let instance_legacy = json!({
        "_class": "symbolInstance",
        "do_objectID": INSTANCE_ID,
        "symbolID": SYMBOL_ID,
        "name": "Legacy Override",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 100, "y": 0, "width": 64, "height": 64},
        "overrides": {"0": {DUP_ID: false}}
    });
    let bytes_legacy = sketch_archive(
        sketch_68_2_meta(),
        vec![make_symbol_master(Value::Null), instance_legacy],
    );

    // Case 4: symbolMaster.overrideProperties referencing DUP_ID (even with 0 instances).
    let bytes_props = sketch_archive(
        sketch_70_3_meta(),
        vec![make_symbol_master(json!([{
            "_class": "MSImmutableOverrideProperty",
            "canOverride": true,
            "overrideName": format!("{DUP_ID}_layerStyle")
        }]))],
    );

    for (label, bytes) in [
        ("modern overrideValues", bytes_modern),
        ("nested overrideValues", bytes_nested),
        ("legacy overrides dict", bytes_legacy),
        ("master overrideProperties", bytes_props),
    ] {
        let inspection = interop::inspect_sketch_import_compatibility(&bytes).unwrap();
        assert!(!inspection.can_repair_unambiguous, "{label}");
        assert_eq!(inspection.ambiguous_group_count, 1, "{label}");
        assert!(
            inspection.conflict_groups[0]
                .ambiguity_reasons
                .contains(&SketchDuplicateIdAmbiguity::ReferencedBySymbolOverride),
            "{label}: {:?}",
            inspection.conflict_groups[0].ambiguity_reasons
        );

        let err = interop::import_sketch_report_with_options(
            &bytes,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            },
        )
        .err()
        .unwrap_or_else(|| panic!("{label} must fail closed"));
        assert!(
            matches!(
                err,
                Error::SketchImportRefusal(SketchImportRefusal::AmbiguousDuplicateObjectIds { .. })
            ),
            "{label}: unexpected error {err}"
        );
        assert!(
            interop::repair_sketch_archive_copy(&bytes).is_err(),
            "{label}: archive copy repair must also fail closed"
        );
    }

    // Case 5: DUP_ID collides with a symbolID on a symbolMaster.
    let bytes_symbol_id = sketch_archive(
        sketch_70_3_meta(),
        vec![
            shape_group_with_child(DUP_ID, valid_open_path(DUP_ID)),
            json!({
                "_class": "symbolMaster",
                "do_objectID": MASTER_ID,
                "symbolID": DUP_ID,
                "name": "Colliding Symbol",
                "isVisible": true,
                "frame": {"_class": "rect", "x": 100, "y": 0, "width": 64, "height": 64},
                "layers": []
            }),
        ],
    );
    let insp = interop::inspect_sketch_import_compatibility(&bytes_symbol_id).unwrap();
    assert!(!insp.can_repair_unambiguous);
    assert!(
        insp.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::SymbolLinkage)
    );
    assert!(
        interop::import_sketch_report_with_options(
            &bytes_symbol_id,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            }
        )
        .is_err()
    );
}

#[test]
fn issue_7532_ambiguous_flow_export_alias_sibling_and_mixed_conflicts_fail_closed() {
    // 1. Prototype flow destinationArtboardID targeting DUP_ID.
    let flow_button = json!({
        "_class": "rectangle",
        "do_objectID": OTHER_ID,
        "name": "Button",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 80, "y": 0, "width": 40, "height": 40},
        "flow": {"_class": "MSImmutableFlowConnection", "destinationArtboardID": DUP_ID}
    });
    let bytes_flow = sketch_archive(
        sketch_70_3_meta(),
        vec![
            shape_group_with_child(DUP_ID, valid_open_path(DUP_ID)),
            flow_button,
        ],
    );
    let insp_flow = interop::inspect_sketch_import_compatibility(&bytes_flow).unwrap();
    assert!(!insp_flow.can_repair_unambiguous);
    assert!(
        insp_flow.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::ReferencedByPrototypeFlow)
    );
    assert!(
        interop::import_sketch_report_with_options(
            &bytes_flow,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            }
        )
        .is_err()
    );

    // 2. Export slice / includedLayerIds referencing DUP_ID.
    let slice = json!({
        "_class": "slice",
        "do_objectID": OTHER_ID,
        "name": "Export Slice",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 64, "height": 64},
        "exportOptions": {
            "_class": "exportOptions",
            "includedLayerIds": [DUP_ID],
            "layerOptions": 2
        }
    });
    let bytes_export = sketch_archive(
        sketch_70_3_meta(),
        vec![
            shape_group_with_child(DUP_ID, valid_open_path(DUP_ID)),
            slice,
        ],
    );
    let insp_export = interop::inspect_sketch_import_compatibility(&bytes_export).unwrap();
    assert!(!insp_export.can_repair_unambiguous);
    assert!(
        insp_export.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::ReferencedByExportOrSlice)
    );
    assert!(interop::repair_sketch_archive_copy(&bytes_export).is_err());

    // 3. Sibling collision (two sibling shapePaths sharing DUP_ID).
    let bytes_siblings = sketch_archive(
        sketch_70_3_meta(),
        vec![valid_open_path(DUP_ID), valid_open_path(DUP_ID)],
    );
    let insp_siblings = interop::inspect_sketch_import_compatibility(&bytes_siblings).unwrap();
    assert!(!insp_siblings.can_repair_unambiguous);
    assert!(
        insp_siblings.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::UnsupportedClassOrHierarchy)
    );
    assert!(
        interop::import_sketch_report_with_options(
            &bytes_siblings,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            }
        )
        .is_err()
    );

    // 4. Non-whitelisted parent/child classes (group + rectangle sharing DUP_ID).
    let group_rect = json!({
        "_class": "group",
        "do_objectID": DUP_ID,
        "name": "Group",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 64, "height": 64},
        "layers": [{
            "_class": "rectangle",
            "do_objectID": DUP_ID,
            "name": "Rect",
            "isVisible": true,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 64, "height": 64}
        }]
    });
    let bytes_group_rect = sketch_archive(sketch_70_3_meta(), vec![group_rect]);
    let insp_group_rect = interop::inspect_sketch_import_compatibility(&bytes_group_rect).unwrap();
    assert!(!insp_group_rect.can_repair_unambiguous);
    assert!(
        insp_group_rect.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::UnsupportedClassOrHierarchy)
    );

    // 5. userInfo originalId alias pointing at DUP_ID.
    let aliased_other = json!({
        "_class": "rectangle",
        "do_objectID": OTHER_ID,
        "name": "Aliased",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 80, "y": 0, "width": 40, "height": 40},
        "userInfo": {"com.futureox.design-kernel": {"originalId": DUP_ID}}
    });
    let bytes_alias = sketch_archive(
        sketch_70_3_meta(),
        vec![
            shape_group_with_child(DUP_ID, valid_open_path(DUP_ID)),
            aliased_other,
        ],
    );
    let insp_alias = interop::inspect_sketch_import_compatibility(&bytes_alias).unwrap();
    assert!(!insp_alias.can_repair_unambiguous);
    assert!(
        insp_alias.conflict_groups[0]
            .ambiguity_reasons
            .contains(&SketchDuplicateIdAmbiguity::ReferencedByExternalOrAlias)
    );

    // 6. Atomic refusal: 1 repairable conflict + 1 ambiguous conflict in the same archive.
    let bytes_mixed = sketch_archive(
        sketch_70_3_meta(),
        vec![
            shape_group_with_child(DUP_ID, valid_open_path(DUP_ID)),
            valid_open_path(OTHER_ID),
            valid_open_path(OTHER_ID),
        ],
    );
    let insp_mixed = interop::inspect_sketch_import_compatibility(&bytes_mixed).unwrap();
    assert_eq!(insp_mixed.conflicting_id_count, 2);
    assert_eq!(insp_mixed.repairable_group_count, 1);
    assert_eq!(insp_mixed.ambiguous_group_count, 1);
    assert!(!insp_mixed.can_repair_unambiguous);
    assert!(
        interop::import_sketch_report_with_options(
            &bytes_mixed,
            SketchImportOptions {
                repair_unambiguous_duplicate_ids: true,
            }
        )
        .is_err()
    );
}

#[test]
fn issues_7531_7532_combined_legacy_archive_inspects_repairs_and_validates() {
    let zero_width_nan_child = open_shape_path(
        DUP_ID,
        0.0,
        0.0,
        0.0,
        64.0,
        vec![
            curve_point("{NaN, 0}", "{NaN, 0}", "{NaN, 0}", false, false),
            curve_point("{NaN, 1}", "{NaN, 1}", "{NaN, 1}", false, false),
        ],
    );
    let bytes = sketch_archive(
        sketch_70_3_meta(),
        vec![shape_group_with_child(DUP_ID, zero_width_nan_child)],
    );

    // Strict import still rejects duplicate native IDs.
    assert!(interop::import_sketch_report(&bytes).is_err());

    let inspection = interop::inspect_sketch_import_compatibility(&bytes).unwrap();
    assert!(inspection.can_repair_unambiguous);
    assert_eq!(inspection.conflicting_id_count, 1);
    assert_eq!(inspection.degenerate_zero_extent_nan_path_count, 1);

    let report = interop::import_sketch_report_with_options(
        &bytes,
        SketchImportOptions {
            repair_unambiguous_duplicate_ids: true,
        },
    )
    .expect("combined #7531 + #7532 repair import succeeds");
    report.document.validate().unwrap();
    assert!(report.duplicate_id_repair.is_some());
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("zero-extent-path-nan-axis-collapsed"))
    );
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("repaired unambiguous duplicate native object IDs"))
    );
    let path_node = &report.document.nodes[DUP_ID];
    let net = path_node.network.as_ref().unwrap();
    assert_eq!((net.vertices[0].x, net.vertices[0].y), (0.0, 0.0));
    assert_eq!((net.vertices[1].x, net.vertices[1].y), (0.0, 64.0));
}
