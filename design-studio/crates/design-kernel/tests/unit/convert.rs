use super::*;

#[test]
fn sketch_shadow_offset_flag_uses_the_wire_name_and_stays_shadow_only() {
    let effect: Effect = serde_json::from_value(json!({
        "kind": "shadow", "color": "#000000", "x": 8., "y": 3., "sketchShadowOffset": true
    }))
    .unwrap();
    assert!(effect.sketch_shadow_offset);
    let wire = serde_json::to_value(&effect).unwrap();
    assert_eq!(wire["sketchShadowOffset"], true);
    assert!(wire.get("sketch_shadow_offset").is_none());
    let mut local = effect.clone();
    local.sketch_shadow_offset = false;
    assert!(
        serde_json::to_value(&local)
            .unwrap()
            .get("sketchShadowOffset")
            .is_none()
    );
    let mut wrong: Effect =
        serde_json::from_value(json!({"kind": "blur", "color": "#000000"})).unwrap();
    wrong.sketch_shadow_offset = true;
    assert!(wrong.validate_material().is_err());
}

#[test]
fn sketch_backdrop_flag_uses_the_gpu_wire_name_and_reads_older_documents() {
    for field in ["sketchBackdrop", "sketch_backdrop"] {
        let mut value = json!({"kind": "background-blur", "color": "#000000", "radius": 6.});
        value[field] = json!(true);
        let effect: Effect = serde_json::from_value(value).unwrap();
        assert!(effect.sketch_backdrop);
        // Uniform backdrop sigma equals radius * scale (#4626). Radius 6 at 2×.
        assert_eq!(effect.sketch_backdrop_sigma(2.), 6. * 2.);
        let wire = serde_json::to_value(effect).unwrap();
        assert_eq!(wire["sketchBackdrop"], true);
        assert!(wire.get("sketch_backdrop").is_none());
    }
}

#[test]
fn reopened_materials_fixture_keeps_authored_backdrop_blur_model_and_pixels() {
    use crate::Engine;
    use crate::export::{ExportBounds, RegionRequest};
    use crate::fidelity::RasterProfile;

    let bytes = include_bytes!(
        "../../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig"
    );
    let source = crate::fig::import_fig_native(bytes).unwrap();
    let exported = export_sketch(&source).unwrap();
    let reopened = import_sketch_report(&exported).unwrap().document;
    let lens = |document: &crate::scene::Document| {
        let frame = document
            .nodes
            .values()
            .find(|node| node.name == "KernelQA-backdrop-blur")
            .unwrap();
        document.nodes[&frame.children[4]].clone()
    };
    let before = lens(&source);
    let after = lens(&reopened);
    // #3785/#3882: the lens carries a Figma tent backdrop blur, not a native
    // Sketch backdrop blur whose wider Gaussian smears the striped backdrop.
    assert_eq!(before.name, "lens");
    assert_eq!(before.effects.len(), 1);
    assert_eq!(before.effects[0].kind, "background-blur");
    assert_eq!(before.effects[0].radius, 4.);
    assert!(!before.effects[0].sketch_backdrop);
    assert_eq!(after.effects, before.effects);
    assert!(!after.effects[0].sketch_backdrop);

    let page = source
        .pages
        .iter()
        .find(|page| page.name == "Kernel comparison 2026-10-07")
        .unwrap();
    let reopened_page = reopened
        .pages
        .iter()
        .find(|page| page.name == "Kernel comparison 2026-10-07")
        .unwrap();
    let frame_id = source
        .nodes
        .values()
        .find(|node| node.name == "KernelQA-backdrop-blur")
        .unwrap()
        .id
        .clone();
    let render = |document: &crate::scene::Document, page_id: &str| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        engine
            .render_region_png(&RegionRequest {
                page_id: page_id.to_string(),
                bounds: ExportBounds {
                    x: 1856.,
                    y: 96.,
                    width: 128.,
                    height: 128.,
                },
                scale: 2.,
                node_ids: Some(vec![frame_id.clone()]),
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            })
            .unwrap()
    };
    assert_eq!(
        render(&source, &page.id),
        render(&reopened, &reopened_page.id)
    );
}

#[test]
fn sketch_two_stop_background_blur_keeps_the_progressive_kernel() {
    for strengths in [[0., 1.], [0.5, 0.5]] {
        let blur = json!({
            "type": 3, "isProgressive": true, "radius": 12.,
            "gradient": {
                "gradientType": 0, "from": "{0.5, 0}", "to": "{0.5, 1}",
                "stops": [
                    {"position": 0, "color": {"alpha": strengths[0]}},
                    {"position": 1, "color": {"alpha": strengths[1]}}
                ]
            }
        });
        let SketchProgressiveBlur::Ramp(radius, gradient) =
            sketch_progressive_blur(&blur, Some([160., 120.])).unwrap()
        else {
            panic!("Sketch's progressive backdrop must retain a ramp");
        };
        assert_eq!(radius, 12.);
        assert_eq!(gradient.start, [80., 0.]);
        assert_eq!(gradient.end, [80., 120.]);
        let ramp = gradient.sketch.expect("native Sketch filter");
        assert_eq!(ramp.shape, crate::scene::BlurRampShape::Linear);
        let stops = ramp
            .stops
            .iter()
            .map(|stop| (stop.offset, stop.strength))
            .collect::<Vec<_>>();
        assert_eq!(stops, [(0., strengths[0]), (1., strengths[1])]);
    }
}
#[test]
fn large_source_boolean_is_bounded_for_render_and_exports_original_hierarchy() {
    for code in 0..4 {
        let layers=(0..204).map(|i|json!({"_class":"rectangle","do_objectID":format!("rect{i}"),"booleanOperation":code,"frame":{"x":i*3,"y":0,"width":1,"height":10}})).collect::<Vec<_>>();
        let files=BTreeMap::from([("meta.json".into(),br#"{"version":136}"#.to_vec()),("document.json".into(),br#"{"colorSpace":1,"pages":[{"_ref":"pages/p"}]}"#.to_vec()),("pages/p.json".into(),serde_json::to_vec(&json!({"_class":"page","layers":[{"_class":"shapeGroup","do_objectID":"n","frame":{"width":612,"height":10},"layers":layers,"style":{"fills":[{"isEnabled":true,"fillType":0,"color":{"red":0.2,"green":0.4,"blue":0.8,"alpha":1}}]}}]})).unwrap())]);
        let report = finish_sketch_report(import_sketch_files(&files).unwrap()).unwrap();
        let mut document = report.document;
        document.raster_profile = Some(crate::fidelity::RasterProfile::FigmaSoftware);
        document.validate().unwrap();
        assert!(
            document
                .nodes
                .values()
                .filter(|n| n.boolean_operation.is_some())
                .all(|n| n.children.len() <= 64)
        );
        let bytes = export_sketch(&document).unwrap();
        let mut editor_document = document.clone();
        crate::curve_boolean::resolve(&mut editor_document).unwrap();
        assert_eq!(export_sketch(&editor_document).unwrap(), bytes);
        let helper = editor_document.nodes["n"]
            .children
            .iter()
            .find(|id| editor_document.nodes[*id].boolean_operation.is_some())
            .unwrap()
            .clone();
        let cached = editor_document
            .nodes
            .get_mut(&helper)
            .unwrap()
            .network
            .as_mut()
            .unwrap();
        let cached = std::sync::Arc::make_mut(cached);
        cached.fill_rule = if cached.fill_rule == "nonzero" {
            "evenodd"
        } else {
            "nonzero"
        }
        .into();
        assert!(export_sketch(&editor_document).is_err());
        let parts = crate::sketch::archive::read(&bytes).unwrap();
        let page: Value = serde_json::from_slice(
            parts
                .iter()
                .find(|(name, _)| name.starts_with("pages/"))
                .unwrap()
                .1,
        )
        .unwrap();
        assert_eq!(page["layers"][0]["layers"].as_array().unwrap().len(), 204);
        let mut reference = boolean_worksets::source_view(&document)
            .unwrap()
            .into_owned();
        let fills = reference.nodes["n"].fills.clone();
        for (i, id) in reference.nodes["n"]
            .children
            .clone()
            .into_iter()
            .enumerate()
        {
            let child = reference.nodes.get_mut(&id).unwrap();
            child.fills = fills.clone();
            child.visible = match code {
                1 => i == 0,
                2 => false,
                _ => true,
            };
        }
        let root = reference.nodes.get_mut("n").unwrap();
        root.kind = "group".into();
        root.boolean_operation = None;
        root.fills.clear();
        let mut a = crate::Engine::new();
        let mut b = crate::Engine::new();
        a.load_document(&serde_json::to_string(&document).unwrap())
            .unwrap();
        b.load_document(&serde_json::to_string(&reference).unwrap())
            .unwrap();
        let options = crate::RenderOptions {
            page_id: "p".into(),
            width: 620,
            height: 16,
            view: crate::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::FigmaSoftware,
            interactive_effects: false,
            checkerboard: false,
        };
        let actual = a.render(&options).unwrap();
        let expected = b.render(&options).unwrap();
        let changed = actual.iter().zip(&expected).filter(|(a, b)| a != b).count();
        assert_eq!(changed, 0, "Sketch boolean code {code}");
    }
}
#[test]
fn sketch_style_winding_controls_render_fill_and_survives_export() {
    for (rule, inside) in [(0, true), (1, false)] {
        let points=[[0.,0.],[1.,0.],[1.,1.],[0.,1.],[0.,0.],[1.,0.],[1.,1.],[0.,1.]].into_iter().map(|p|json!({"point":format!("{{{}, {}}}",p[0],p[1]),"hasCurveFrom":false,"hasCurveTo":false})).collect::<Vec<_>>();
        let files=BTreeMap::from([("meta.json".into(),br#"{"version":136}"#.to_vec()),("document.json".into(),br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec()),("pages/p.json".into(),serde_json::to_vec(&json!({"_class":"page","layers":[{"_class":"shapePath","do_objectID":"n","isClosed":true,"frame":{"width":20,"height":20},"points":points,"style":{"windingRule":rule,"fills":[{"fillType":0,"isEnabled":true,"color":{"red":1,"green":0,"blue":0,"alpha":1}}]}}]})).unwrap())]);
        let report = finish_sketch_report(import_sketch_files(&files).unwrap()).unwrap();
        assert_eq!(
            crate::hit_test_fill_device(
                &report.document.nodes["n"],
                crate::math::Point::new(10., 10.),
                Transform::default()
            )
            .unwrap(),
            inside
        );
        let back = import_sketch_report(&export_sketch(&report.document).unwrap()).unwrap();
        assert_eq!(
            back.document.nodes["n"].network.as_ref().unwrap().fill_rule,
            if rule == 0 { "nonzero" } else { "evenodd" }
        );
    }
}
#[test]
fn extreme_perpendicular_linear_anchor_has_identical_mapping_and_keeps_raw_source() {
    let source = json!({"gradientType":0,"from":"{510351200223232, 0}","to":"{510351200223232, 1}","stops":[{"position":0,"color":{"red":0.,"green":0.,"blue":0.,"alpha":1.}},{"position":1,"color":{"red":1.,"green":1.,"blue":1.,"alpha":1.}}]});
    let mut reference = source.clone();
    reference["from"] = json!("{0, 0}");
    reference["to"] = json!("{0, 1}");
    let a = gradient_paint(&source, 1, [0.1, 146.], ColorSpace::Srgb).unwrap();
    let b = gradient_paint(&reference, 1, [0.1, 146.], ColorSpace::Srgb).unwrap();
    assert_eq!(a, b);
    let files=BTreeMap::from([("meta.json".into(),br#"{"version":136}"#.to_vec()),("document.json".into(),br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec()),("pages/p.json".into(),serde_json::to_vec(&json!({"_class":"page","layers":[{"_class":"rectangle","do_objectID":"n","frame":{"width":10,"height":146},"style":{"fills":[{"isEnabled":true,"fillType":1,"gradient":source}]}}]})).unwrap())]);
    let report = finish_sketch_report(import_sketch_files(&files).unwrap()).unwrap();
    let bytes = export_sketch(&report.document).unwrap();
    let parts = crate::sketch::archive::read(&bytes).unwrap();
    let page: Value = serde_json::from_slice(
        parts
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    assert_eq!(
        page["layers"][0]["style"]["fills"][0]["gradient"]["from"],
        source["from"]
    );
}
#[test]
fn empty_sketch_shape_group_stays_empty_and_round_trips_as_a_group() {
    let files=BTreeMap::from([("meta.json".into(),br#"{"version":136}"#.to_vec()),("document.json".into(),br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec()),("pages/p.json".into(),serde_json::to_vec(&json!({"_class":"page","layers":[{"_class":"shapeGroup","do_objectID":"n","frame":{"width":10,"height":10},"layers":[]}]})).unwrap())]);
    let report = finish_sketch_report(import_sketch_files(&files).unwrap()).unwrap();
    assert!(
        report.document.nodes["n"]
            .paths()
            .unwrap()
            .0
            .commands
            .is_empty()
    );
    assert!(report.document.nodes["n"].boolean_operation.is_none());
    let bytes = export_sketch(&report.document).unwrap();
    let parts = crate::sketch::archive::read(&bytes).unwrap();
    let page: Value = serde_json::from_slice(
        parts
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    assert_eq!(page["layers"][0]["_class"], "shapeGroup");
    assert_eq!(page["layers"][0]["layers"], json!([]));
}
#[test]
fn rectangle_corners_and_proportion_lock_admit_and_round_trip() {
    let files=BTreeMap::from([
        ("meta.json".into(),br#"{"version":136}"#.to_vec()),
        ("document.json".into(),br#"{"pages":[{"_ref":"pages/00000000-0000-4000-8000-000000000001"}]}"#.to_vec()),
        ("pages/00000000-0000-4000-8000-000000000001.json".into(),serde_json::to_vec(&json!({"_class":"page","layers":[{"_class":"rectangle","do_objectID":"00000000-0000-4000-8000-000000000002","frame":{"x":0,"y":0,"width":100,"height":100,"constrainProportions":true},"fixedRadius":12,"points":[{"cornerRadius":1},{"cornerRadius":2},{"cornerRadius":3},{"cornerRadius":4}]}]})).unwrap())
    ]);
    let report = finish_sketch_report(import_sketch_files(&files).unwrap()).unwrap();
    let node = report.document.nodes.values().next().unwrap();
    assert_eq!(node.radii, [1., 2., 3., 4.]);
    assert_eq!(node.corner_radius, 0.);
    assert!(report.document.schema_version >= 7);
    let roundtrip = import_sketch_report(&export_sketch(&report.document).unwrap()).unwrap();
    assert_eq!(roundtrip.document.nodes[&node.id].radii, node.radii);
    assert!(roundtrip.document.nodes[&node.id].constrain_proportions);
}
#[test]
fn import_input_policy_does_not_raise_expansion_budget() {
    assert_eq!(
        archive_limits().input,
        crate::sketch::archive::addressable_bytes(
            crate::capacity::memory_budget_bytes()
                .clamp(1_073_741_824, crate::capacity::WASM_ADDRESS_BYTES)
        )
    );
    assert_eq!(archive_limits().entries, 4096);
}

fn archive_test_limits() -> ArchiveLimits {
    ArchiveLimits {
        input: 16 * 1024,
        entries: 4,
        entry: 1024,
        document_entry: 1024,
        total: 1536,
    }
}

fn patch_zip_sizes(bytes: &mut [u8], size: u32) {
    // Fixtures contain no accidental signatures in their compressed data.
    for at in 0..bytes.len().saturating_sub(46) {
        let offset = if &bytes[at..at + 4] == b"PK\x01\x02" {
            Some(24)
        } else if &bytes[at..at + 4] == b"PK\x03\x04" {
            Some(22)
        } else {
            None
        };
        if let Some(offset) = offset {
            bytes[at + offset..at + offset + 4].copy_from_slice(&size.to_le_bytes());
        }
    }
}

#[test]
fn bounded_archive_valid_exact_limits_and_high_compression() {
    let entries = vec![
        ("canvas.fig".into(), vec![0; 1024]),
        ("images/a".into(), vec![1; 512]),
    ];
    let bytes = write_zip(&entries).unwrap();
    let mut limits = archive_test_limits();
    limits.input = bytes.len();
    limits.entries = entries.len();
    assert_eq!(
        read_zip_bounded(&bytes, limits).unwrap(),
        entries.into_iter().collect()
    );
    // High compression is supported; the expanded-byte budget is the guard.
    let bytes = write_zip(&[("canvas.fig".into(), vec![0; 256 * 1024])]).unwrap();
    assert!(bytes.len() < 2048);
    assert_eq!(
        read_zip_public(&bytes).unwrap()["canvas.fig"].len(),
        256 * 1024
    );
}

#[test]
fn selected_members_skip_siblings_that_exceed_the_entry_budget() {
    let bytes = write_zip(&[
        ("meta.json".into(), br#"{"version":1}"#.to_vec()),
        ("keep.json".into(), vec![1; 100]),
        ("huge.json".into(), vec![2; 2000]),
    ])
    .unwrap();
    let mut limits = archive_test_limits();
    limits.input = bytes.len();
    limits.entries = 8;
    limits.entry = 500;
    limits.document_entry = 500;
    limits.total = 4000;
    let only = BTreeSet::from(["meta.json".to_owned(), "keep.json".to_owned()]);
    let files = read_zip_bounded_filtered(&bytes, limits, Some(&only)).unwrap();
    assert!(files.contains_key("keep.json"));
    assert!(!files.contains_key("huge.json"));
    assert!(
        read_zip_bounded_filtered(&bytes, limits, None)
            .unwrap_err()
            .to_string()
            .contains("entry expanded")
    );
    let wanted = BTreeSet::from(["huge.json".to_owned()]);
    assert!(
        read_zip_bounded_filtered(&bytes, limits, Some(&wanted))
            .unwrap_err()
            .to_string()
            .contains("entry expanded")
    );
}

#[test]
fn over_budget_library_page_stays_unread_and_does_not_prove_a_symbol_missing() {
    let limits = ArchiveLimits {
        input: 64 * 1024,
        entries: 8,
        entry: 800,
        document_entry: 4000,
        total: 8000,
    };
    let master = json!({
        "_class": "symbolMaster", "do_objectID": "LIB-MASTER", "name": "Button", "symbolID": "LIB-SYMBOL",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 16, "height": 16},
        "layers": [{"_class": "text", "do_objectID": "LABEL", "name": "LABEL", "attributedString": {"string": "Library", "attributes": []}, "frame": {"_class": "rect", "x": 0, "y": 0, "width": 16, "height": 16}}]
    });
    let library_document = json!({
        "_class": "document", "do_objectID": "LIB-DOC",
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/small"}, {"_class": "MSJSONFileReference", "_ref": "pages/huge"}]
    });
    let library = write_zip(&[
        ("meta.json".into(), br#"{"version":144}"#.to_vec()),
        (
            "document.json".into(),
            serde_json::to_vec(&library_document).unwrap(),
        ),
        (
            "pages/small.json".into(),
            serde_json::to_vec(
                &json!({"_class":"page","do_objectID":"small","name":"Symbols","layers":[master]}),
            )
            .unwrap(),
        ),
        ("pages/huge.json".into(), vec![b'x'; 2000]),
    ])
    .unwrap();
    let (definitions, unchecked) = read_library_definitions_limited(&library, limits).unwrap();
    assert_eq!(unchecked, vec!["pages/huge.json".to_string()]);
    assert!(definitions.contains_key("pages/small.json"));
    assert!(!definitions.contains_key("pages/huge.json"));
    assert!(
        read_zip_bounded(&library, limits)
            .unwrap_err()
            .to_string()
            .contains("entry expanded")
    );

    let project_document = json!({
        "_class": "document", "do_objectID": "DOC",
        "perDocumentLibraries": [{"_class": "MSImmutableDocumentLibraryInfo", "documentID": "LIB-DOC", "name": "uswds", "libraryType": 0}],
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/page"}]
    });
    let instance = |symbol: &str| {
        json!({
            "_class": "symbolInstance", "do_objectID": "INSTANCE", "name": "INSTANCE", "symbolID": symbol,
            "overrideValues": [{"_class": "overrideValue", "overrideName": "LABEL_stringValue", "value": "From project"}],
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 16, "height": 16}
        })
    };
    let project_for = |symbol: &str| {
        let mut files = BTreeMap::from([
            ("meta.json".into(), br#"{"version":144}"#.to_vec()),
            ("document.json".into(), serde_json::to_vec(&project_document).unwrap()),
            ("pages/page.json".into(), serde_json::to_vec(&json!({"_class":"page","do_objectID":"page","name":"Page","layers":[instance(symbol)]})).unwrap()),
        ]);
        attach_sketch_libraries_with(&mut files, &[&library], limits).unwrap();
        files
    };
    let blocked =
        match finish_sketch_report(import_sketch_files(&project_for("ONLY-IN-UNREAD")).unwrap()) {
            Err(error) => error.to_string(),
            Ok(_) => panic!("a symbol that was only inside an unread page must stay blocked"),
        };
    assert!(blocked.contains("ONLY-IN-UNREAD"), "{blocked}");
    assert!(blocked.contains("未展开"), "{blocked}");
    assert!(blocked.contains("pages/huge.json"), "{blocked}");
    assert!(blocked.contains("不会提高预算"), "{blocked}");
    assert!(!blocked.contains("上游定义缺失"), "{blocked}");
    assert!(blocked.contains("不会发明主组件"), "{blocked}");

    let admitted = finish_sketch_report(import_sketch_files(&project_for("LIB-SYMBOL")).unwrap())
        .unwrap()
        .document;
    assert_eq!(
        admitted.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["text"],
        "From project"
    );
    admitted.validate().unwrap();
    let exported = export_sketch(&admitted).unwrap();
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["text"],
        "From project"
    );
}

#[test]
fn bounded_archive_empty_and_truncated_containers() {
    let bytes = write_zip(&[]).unwrap();
    assert!(read_zip(&bytes).unwrap().is_empty());
    for end in 0..bytes.len() {
        assert!(read_zip(&bytes[..end]).is_err());
    }
}

#[test]
fn bounded_archive_rejects_each_budget() {
    let bytes = write_zip(&[("a".into(), vec![0; 1024]), ("b".into(), vec![1; 513])]).unwrap();
    let limits = archive_test_limits();
    assert!(
        read_zip_bounded(&bytes, limits)
            .unwrap_err()
            .to_string()
            .contains("total expanded")
    );
    assert!(
        read_zip_bounded(
            &bytes,
            ArchiveLimits {
                entries: 1,
                ..limits
            }
        )
        .unwrap_err()
        .to_string()
        .contains("entry count")
    );
    assert!(
        read_zip_bounded(
            &bytes,
            ArchiveLimits {
                input: bytes.len() - 1,
                ..limits
            }
        )
        .unwrap_err()
        .to_string()
        .contains("input bytes")
    );
    assert!(
        read_zip_bounded(
            &bytes,
            ArchiveLimits {
                entry: 1023,
                ..limits
            }
        )
        .unwrap_err()
        .to_string()
        .contains("entry expanded")
    );
}

#[test]
fn bounded_archive_rejects_forged_sizes_and_compression_bombs() {
    let bytes = write_zip(&[("canvas.fig".into(), vec![0; 8192])]).unwrap();
    for declared in [0, 1, 1024, u32::MAX] {
        let mut forged = bytes.clone();
        patch_zip_sizes(&mut forged, declared);
        let error = read_zip_bounded(&forged, archive_test_limits())
            .unwrap_err()
            .to_string();
        // zip 9 validates declared sizes itself ("File is larger than
        // its declared uncompressed size"), so a forged header is refused
        // by the reader before our budget gate: both rejections keep the
        // expansion bounded.
        assert!(
            error.contains("entry expanded bytes") || error.contains("declared uncompressed size"),
            "declared={declared}: {error}"
        );
    }
    // A lying second entry must also stop at the remaining total allowance.
    let mut bytes = write_zip(&[("a".into(), vec![0; 800]), ("b".into(), vec![1; 800])]).unwrap();
    for at in 0..bytes.len().saturating_sub(47) {
        let offset = if &bytes[at..at + 4] == b"PK\x01\x02" && bytes[at + 46] == b'b' {
            Some(24)
        } else if &bytes[at..at + 4] == b"PK\x03\x04" && bytes[at + 30] == b'b' {
            Some(22)
        } else {
            None
        };
        if let Some(offset) = offset {
            bytes[at + offset..at + offset + 4].copy_from_slice(&0u32.to_le_bytes());
        }
    }
    let error = read_zip_bounded(&bytes, archive_test_limits())
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("total expanded") || error.contains("declared uncompressed size"),
        "{error}"
    );
}

#[test]
fn bounded_archive_rejects_paths_duplicates_and_symlinks() {
    for name in ["../a", "/a", "\\a", "C:a", "a//b", "a\\..\\b", "./../a"] {
        let bytes = write_zip(&[(name.into(), vec![1])]).unwrap();
        assert!(
            read_zip(&bytes)
                .unwrap_err()
                .to_string()
                .contains("archive path"),
            "{name}"
        );
    }
    // Windows backslash separators and leading `./` normalize cleanly (#2823),
    // while colliding normalized entries fail closed as duplicates.
    let win_bytes = write_zip(&[("a\\b".into(), vec![1]), ("./c".into(), vec![2])]).unwrap();
    let win_files = read_zip(&win_bytes).unwrap();
    assert_eq!(win_files.get("a/b").map(Vec::as_slice), Some(&[1][..]));
    assert_eq!(win_files.get("c").map(Vec::as_slice), Some(&[2][..]));
    let dup_norm = write_zip(&[("a/b".into(), vec![1]), ("a\\b".into(), vec![2])]).unwrap();
    assert!(read_zip(&dup_norm).is_err());
    let mut duplicate = write_zip(&[("a".into(), vec![1]), ("b".into(), vec![2])]).unwrap();
    // ZipWriter itself refuses duplicate names: forge an actual ZIP instead.
    for at in 0..duplicate.len().saturating_sub(46) {
        if &duplicate[at..at + 4] == b"PK\x01\x02" {
            duplicate[at + 46] = b'a';
        }
        if &duplicate[at..at + 4] == b"PK\x03\x04" {
            duplicate[at + 30] = b'a';
        }
    }
    assert!(
        read_zip(&duplicate)
            .unwrap_err()
            .to_string()
            .contains("duplicate")
    );
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    writer
        .add_symlink(
            "link",
            "document.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
    let bytes = writer.finish().unwrap().into_inner();
    assert!(
        read_zip(&bytes)
            .unwrap_err()
            .to_string()
            .contains("symlink")
    );
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    writer
        .add_directory("a/", zip::write::SimpleFileOptions::default())
        .unwrap();
    writer
        .start_file("a", zip::write::SimpleFileOptions::default())
        .unwrap();
    let bytes = writer.finish().unwrap().into_inner();
    assert!(
        read_zip(&bytes)
            .unwrap_err()
            .to_string()
            .contains("duplicate")
    );
}

#[test]
fn text_ranges_use_utf16_and_linear_gradient_geometry_roundtrips() {
    let mut doc = sample_document();
    doc.nodes.get_mut("n2").unwrap().text = "A😀中".into();
    let mut grad = blank_paint("linear");
    grad.transform = Some(Transform([0.7, 0.3, -0.3, 0.7, 0.2, -0.1]));
    grad.stops = vec![
        crate::scene::Stop {
            offset: 0.,
            color: "#000000".into(),
        },
        crate::scene::Stop {
            offset: 1.,
            color: "#ffffff".into(),
        },
    ];
    doc.nodes.get_mut("n1").unwrap().fills = vec![grad.clone()];
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    assert_eq!(
        page["layers"][1]["attributedString"]["attributes"][0]["length"],
        4
    );
    let back = import_sketch(&bytes).unwrap();
    let before = grad.transform.unwrap().inverse().unwrap();
    let after = back.nodes["n1"].fills[0]
        .transform
        .unwrap()
        .inverse()
        .unwrap();
    for p in [
        crate::math::Point::new(0., 0.),
        crate::math::Point::new(1., 1.),
        crate::math::Point::new(0.23, 0.84),
    ] {
        assert!((before.point(p).x - after.point(p).x).abs() < 1e-12);
    }
}

#[test]
fn exported_text_run_spans_are_utf16_code_units() {
    // 22-sketch-json-dictionary.md §4: attributedString {location, length}
    // are UTF-16 code-unit offsets, not code-point counts. The string
    // below mixes BMP CJK with emoji and a supplementary-plane math
    // letter: 5 code points but 1+2+2+1+2 = 8 UTF-16 code units.
    let mut doc = sample_document();
    doc.nodes.get_mut("n2").unwrap().text = "中😀𝕏文🎉".into();
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let runs = &page["layers"][1]["attributedString"]["attributes"];
    assert_eq!(runs.as_array().map(Vec::len), Some(1));
    assert_eq!(runs[0]["location"], 0);
    assert_eq!(runs[0]["length"], 8);
    // The string itself survives the round trip unharmed.
    let back = import_sketch(&bytes).unwrap();
    assert_eq!(back.nodes["n2"].text, "中😀𝕏文🎉");
}

#[test]
fn hotspot_layers_are_paintless_regions_and_unresolved_flows_remain_raw() {
    // Minimal .sketch input: export the sample doc, then patch one layer
    // into a native hotspot carrying a prototype flow destination.
    let bytes = export_sketch(&sample_document()).unwrap();
    let mut files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&name]).unwrap();
    page["layers"][1]["_class"] = json!("hotspot");
    page["layers"][1]["flow"] = json!({
        "_class": "MSImmutableFlowDestination",
        "actionType": 2,
        "destinationArtboardID": "AAAABBBB-0000-4000-8000-000000000001",
        "overlaySettings": {"_class": "MSOverlaySettings"},
        "transition": {"_class": "MSTransition", "duration": 0.3}
    });
    files.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();

    let back = import_sketch(&encoded).unwrap();
    let node = back.nodes.get("n2").unwrap();
    // Not masqueraded as a frame: limited kind plus explicit degradation.
    assert_eq!(node.kind, "rectangle");
    assert!(node.fills.is_empty() && node.strokes.is_empty());
    assert!(node.bindings.contains_key("sketchSourceHotspot"));
    let raw = node
        .bindings
        .get("sketchRawLayer")
        .expect("raw layer stashed");
    assert!(raw.contains("MSImmutableFlowDestination"));
    assert!(raw.contains("AAAABBBB-0000-4000-8000-000000000001"));

    // Re-export restores the native hotspot class and its flow payload,
    // with geometry still driven by the model.
    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let re_page: Value = serde_json::from_slice(&re_files[&name]).unwrap();
    let hotspot = &re_page["layers"][1];
    assert_eq!(hotspot["_class"], "MSImmutableHotspotLayer");
    assert_eq!(hotspot["flow"]["_class"], "MSImmutableFlowDestination");
    assert_eq!(
        hotspot["flow"]["destinationArtboardID"],
        "AAAABBBB-0000-4000-8000-000000000001"
    );
    assert_eq!(hotspot["name"], "Caption");
}

#[test]
fn gradient_anchors_come_from_transform_or_angle_not_constants() {
    let read_page = |bytes: &[u8]| -> Value {
        let files = read_zip(bytes).unwrap();
        let name = files
            .keys()
            .find(|n| n.starts_with("pages/"))
            .unwrap()
            .clone();
        serde_json::from_slice(&files[&name]).unwrap()
    };
    // Build orthogonal ellipse axes in layer pixels (320×200), with
    // a perpendicular/primary radius ratio of 1.5. Native radial anchors
    // describe the center (.35,.65) and radius endpoint (.65,.75).
    let mut doc = sample_document();
    let mut radial = blank_paint("radial");
    radial.transform = Some(Transform([0.6, 0.2, -0.1875, 1.44, 0.14375, -0.17]));
    radial.stops = vec![crate::scene::Stop {
        offset: 0.,
        color: "#000000".into(),
    }];
    doc.nodes.get_mut("n1").unwrap().fills = vec![radial];
    let bytes = export_sketch(&doc).unwrap();
    let grad = &read_page(&bytes)["layers"][0]["style"]["fills"][0]["gradient"];
    assert_eq!(grad["gradientType"], 1);
    let (fx, fy) = point_xy(&grad["from"]);
    let (tx, ty) = point_xy(&grad["to"]);
    assert!((fx - 0.35).abs() < 1e-12 && (fy - 0.65).abs() < 1e-12);
    assert!((tx - 0.65).abs() < 1e-12 && (ty - 0.75).abs() < 1e-12);
    assert!((grad["elipseLength"].as_f64().unwrap() - 1.5).abs() < 1e-12);
    let back = import_sketch(&bytes).unwrap();
    let t = back.nodes["n1"].fills[0].transform.unwrap().0;
    for (got, want) in t.iter().zip([0.6, 0.2, -0.1875, 1.44, 0.14375, -0.17]) {
        assert!((got - want).abs() < 1e-12);
    }

    // Angle-only paint (no transform): anchors follow the angle — a 90°
    // axis is vertical, not the old hardcoded "{0, 0.5}"→"{1, 0.5}".
    let mut doc = sample_document();
    let mut lin = blank_paint("linear");
    lin.angle = 90.;
    lin.stops = vec![crate::scene::Stop {
        offset: 0.,
        color: "#111111".into(),
    }];
    doc.nodes.get_mut("n1").unwrap().fills = vec![lin];
    let grad =
        &read_page(&export_sketch(&doc).unwrap())["layers"][0]["style"]["fills"][0]["gradient"];
    let (fx, fy) = point_xy(&grad["from"]);
    let (tx, ty) = point_xy(&grad["to"]);
    assert!((fx - 0.5).abs() < 1e-12 && (fy - 0.).abs() < 1e-12);
    assert!((tx - 0.5).abs() < 1e-12 && (ty - 1.).abs() < 1e-12);
}

fn sample_document() -> Document {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "d1".into(),
        name: "Interop".into(),
        pages: vec![Page {
            guides: vec![],
            variable_modes: Default::default(),
            id: "p1".into(),
            name: "Page 1".into(),
            children: vec!["n1".into(), "n2".into()],
            background: "#ffffff".into(),
        }],
        nodes: Default::default(),
        fonts: Default::default(),
        animations: Vec::new(),
    };
    let mut page = crate::facet::sample_node("p1", "page");
    page.children = vec!["n1".into(), "n2".into()];
    let mut frame = crate::facet::sample_node("n1", "frame");
    frame.name = "Board".into();
    frame.width = 320.;
    frame.height = 200.;
    frame.transform = Transform([1., 0., 0., 1., 40., 60.]);
    frame.fills.push({
        let mut p = blank_paint("solid");
        p.color = "#3366cc".into();
        p
    });
    let mut text = crate::facet::sample_node("n2", "text");
    text.name = "Caption".into();
    text.text = "hello sketch".into();
    text.font_size = 18.;
    doc.nodes.insert("p1".into(), page);
    doc.nodes.insert("n1".into(), frame);
    doc.nodes.insert("n2".into(), text);
    doc
}

#[test]
fn native_bitmap_without_a_crop_stretches_the_complete_image_to_its_frame() {
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    let mut bytes = std::io::Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(RgbaImage::from_fn(2, 3, |x, y| {
        Rgba([255 * x as u8, (96 * y) as u8, 0, 255])
    }))
    .write_to(&mut bytes, ImageFormat::Png)
    .unwrap();
    let layer = |id, mask| {
        json!({
            "_class":"bitmap","do_objectID":id,"frame":{"width":24,"height":7,"x":-3.5,"y":4.25},
            "image":{"_class":"MSJSONFileReference","_ref_class":"MSImageData","_ref":"images/check.png"},
            "clippingMask":mask,"isFlippedHorizontal":true
        })
    };
    let layers = [
        layer("full", "{{0, 0}, {1, 1}}"),
        layer("cropped", "{{0.1, 0}, {0.9, 1}}"),
    ];
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":168}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":layers})).unwrap(),
        ),
        ("images/check.png".into(), bytes.into_inner()),
    ]);
    let doc = finish_sketch_report(import_sketch_files(&files).unwrap())
        .unwrap()
        .document;
    assert_eq!(doc.nodes["full"].fills[0].fit, "stretch");
    assert_eq!(doc.nodes["cropped"].fills[0].fit, "cover");
    let reopened = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let n = &reopened.nodes["full"];
    assert_eq!(n.fills[0].fit, "stretch");
    assert_eq!([n.width, n.height], [24., 7.]);
    assert_eq!(n.transform, doc.nodes["full"].transform);
}

#[test]
fn sketch_artboard_and_modern_frame_clipping_are_separate_from_masks() {
    let layers = json!([
        {"_class":"artboard","do_objectID":"legacy","frame":{"width":128,"height":128}},
        {"_class":"artboard","do_objectID":"legacy-open","frame":{"width":128,"height":128},"clippingBehavior":2},
        {"_class":"group","do_objectID":"frame","groupBehavior":1,"clippingBehavior":0,"frame":{"width":128,"height":128},"layers":[
            {"_class":"group","do_objectID":"nested","groupBehavior":1,"clippingBehavior":2,"frame":{"width":32,"height":32}},
            {"_class":"rectangle","do_objectID":"mask","hasClippingMask":true,"clippingMaskMode":0,"frame":{"width":32,"height":32}}
        ]},
        {"_class":"group","do_objectID":"plain","groupBehavior":0,"frame":{"width":128,"height":128}},
        {"_class":"symbolMaster","do_objectID":"master","clippingBehavior":0,"frame":{"width":128,"height":128}}
    ]);
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":168}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":layers})).unwrap(),
        ),
    ]);
    let doc = finish_sketch_report(import_sketch_files(&files).unwrap())
        .unwrap()
        .document;
    assert!(doc.nodes["legacy"].clip);
    assert!(!doc.nodes["legacy-open"].clip);
    assert_eq!(doc.nodes["frame"].kind, "frame");
    assert!(doc.nodes["frame"].clip);
    assert_eq!(doc.nodes["nested"].kind, "frame");
    assert!(!doc.nodes["nested"].clip);
    assert!(!doc.nodes["plain"].clip);
    assert!(!doc.nodes["master"].clip);
    assert!(doc.nodes["mask"].mask);
    let reopened = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    assert!(reopened.nodes["legacy"].clip);
    assert!(!reopened.nodes["legacy-open"].clip);
}

#[test]
fn sketch_graphic_resize_preserves_editable_geometry_and_archive_type() {
    let layers = json!([{
        "_class": "group", "do_objectID": "graphic", "groupBehavior": 2, "clippingBehavior": 2,
        "frame": { "x": 8, "y": 11, "width": 100, "height": 80 },
        "layers": [{ "_class": "rectangle", "do_objectID": "shape",
            "frame": { "x": 12, "y": 18, "width": 24, "height": 16 } }]
    }]);
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":168}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":layers})).unwrap(),
        ),
    ]);
    let mut doc = finish_sketch_report(import_sketch_files(&files).unwrap())
        .unwrap()
        .document;
    assert!(doc.nodes["graphic"].graphic);
    assert_eq!(doc.schema_version, 23);
    let fonts = crate::font::Fonts::new();
    crate::layout::resolve(&mut doc, &fonts).unwrap();
    let before = doc.nodes["shape"].clone();
    doc.nodes.get_mut("graphic").unwrap().width = 150.;
    doc.nodes.get_mut("graphic").unwrap().height = 40.;
    crate::layout::resolve(&mut doc, &fonts).unwrap();
    let mut expected = before.transform;
    expected.0[4] *= 1.5;
    expected.0[5] *= 0.5;
    assert_eq!(doc.nodes["shape"].transform, expected);
    assert_eq!(
        (doc.nodes["shape"].width, doc.nodes["shape"].height),
        (before.width * 1.5, before.height * 0.5)
    );
    crate::layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes["shape"].transform, expected);
    let native = export_sketch_layer_fields(&doc, "graphic").unwrap();
    assert_eq!(native["_class"], "group");
    assert_eq!(native["groupBehavior"], 2);
    let reopened = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    assert!(reopened.nodes["graphic"].graphic);
    assert_eq!(reopened.nodes["graphic"].width, 150.);
    assert_eq!(reopened.nodes["shape"].transform, expected);
    assert_eq!(
        (
            reopened.nodes["shape"].width,
            reopened.nodes["shape"].height
        ),
        (36., 8.)
    );
}

#[test]
fn nested_sketch_graphic_resizes_the_position_of_flexible_text_by_its_center() {
    let layers = json!([{
        "_class": "group", "do_objectID": "outer", "groupBehavior": 2,
        "frame": {"width": 72, "height": 21},
        "layers": [{
            "_class": "group", "do_objectID": "inner", "groupBehavior": 2,
            "frame": {"width": 72, "height": 21},
            "layers": [{
                "_class": "text", "do_objectID": "caption", "textBehaviour": 0,
                "frame": {"x": 12, "y": 3, "width": 72, "height": 21},
                "attributedString": {"string": "Caption"}
            }]
        }]
    }]);
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":168}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":layers})).unwrap(),
        ),
    ]);
    let mut doc = finish_sketch_report(import_sketch_files(&files).unwrap())
        .unwrap()
        .document;
    let mut fonts = crate::font::Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    crate::layout::resolve(&mut doc, &fonts).unwrap();
    let caption = doc.nodes["caption"].clone();
    let outer = doc.nodes.get_mut("outer").unwrap();
    outer.width = 216.;
    outer.height = 42.;
    crate::layout::resolve(&mut doc, &fonts).unwrap();

    assert_eq!(
        (doc.nodes["inner"].width, doc.nodes["inner"].height),
        (216., 42.)
    );
    let resized = doc.nodes["caption"].clone();
    assert_eq!(resized.sizing, caption.sizing);
    let style = 6f64.sqrt();
    assert!((resized.font_size - caption.font_size * style).abs() < 1e-8);
    assert!(resized.width > caption.width, "width {} vs {} sizing {:?}", resized.width, caption.width, resized.sizing);
    assert!(resized.height > caption.height, "height {} vs {}", resized.height, caption.height);
    let [_, _, _, _, x, y] = resized.transform.0;
    assert!((x - (3. * caption.transform.0[4] + caption.width)).abs() < 1e-8);
    assert!((y - (2. * caption.transform.0[5] + 0.5 * caption.height)).abs() < 1e-8);
    crate::layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes["caption"].transform, resized.transform);
}

#[test]
fn modern_sketch_stack_flows_in_reverse_without_reordering_paint() {
    for vertical in [false, true] {
        let frame = json!({"_class":"group","groupBehavior":1,"do_objectID":"stack",
        "frame":{"width":240,"height":240},"topPadding":16,"rightPadding":16,"bottomPadding":16,"leftPadding":16,
        "groupLayout":{"_class":"MSImmutableFlexGroupLayout","flexDirection":u8::from(vertical),"allGuttersGap":10},
        "layers":[
            {"_class":"rectangle","do_objectID":"fixed","frame":{"width":40,"height":40}},
            {"_class":"rectangle","do_objectID":"fill","frame":{"width":40,"height":40},
             "horizontalSizing":if vertical {0} else {2},"verticalSizing":if vertical {2} else {0}}
        ]});
        let files = BTreeMap::from([
            ("meta.json".into(), br#"{"version":168}"#.to_vec()),
            (
                "document.json".into(),
                br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
            ),
            (
                "pages/p.json".into(),
                serde_json::to_vec(&json!({"_class":"page","layers":[frame]})).unwrap(),
            ),
        ]);
        let mut doc = finish_sketch_report(import_sketch_files(&files).unwrap())
            .unwrap()
            .document;
        assert_eq!(doc.schema_version, 22);
        assert!(doc.nodes["stack"].layout.as_ref().unwrap().reverse_flow);
        let axis = 4 + usize::from(vertical);
        for gap in [10., 24.] {
            doc.nodes
                .get_mut("stack")
                .unwrap()
                .layout
                .as_mut()
                .unwrap()
                .gap = gap;
            crate::layout::resolve(&mut doc, &crate::font::Fonts::new()).unwrap();
            assert_eq!(doc.nodes["stack"].children, ["fixed", "fill"]);
            assert_eq!(doc.nodes["fill"].transform.0[axis], 16.);
            assert_eq!(doc.nodes["fixed"].transform.0[axis], 184.);
            let size = if vertical {
                doc.nodes["fill"].height
            } else {
                doc.nodes["fill"].width
            };
            assert_eq!(size, 168. - gap);
        }
    }
}

#[test]
fn sketch_roundtrip_keeps_structure_and_paint() {
    let doc = sample_document();
    let bytes = export_sketch(&doc).unwrap();
    assert!(is_sketch_file(&bytes));
    let back = import_sketch(&bytes).unwrap();
    assert_eq!(back.pages.len(), 1);
    assert_eq!(back.pages[0].name, "Page 1");
    assert_eq!(
        back.pages[0].children,
        vec!["n1".to_string(), "n2".to_string()]
    );
    let frame = back.nodes.get("n1").unwrap();
    assert_eq!(frame.kind, "frame");
    assert_eq!(frame.name, "Board");
    assert_eq!(frame.width, 320.);
    assert_eq!((frame.transform.0[4], frame.transform.0[5]), (40., 60.));
    assert_eq!(frame.fills[0].color, "#3366cc");
    let text = back.nodes.get("n2").unwrap();
    assert_eq!(text.kind, "text");
    assert_eq!(text.text, "hello sketch");
    assert_eq!(text.font_size, 18.);
}

#[test]
fn sketch_exported_container_has_expected_parts() {
    let bytes = export_sketch(&sample_document()).unwrap();
    let files = read_zip(&bytes).unwrap();
    for part in ["meta.json", "document.json", "user.json"] {
        assert!(files.contains_key(part), "missing {part}");
    }
    let page_name = files
        .keys()
        .find(|k| k.starts_with("pages/") && k.ends_with(".json"))
        .expect("one page file")
        .clone();
    let page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    assert_eq!(page["_class"], "page");
    let layers = page["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 2);
    assert_eq!(layers[0]["_class"], "artboard");
    assert_eq!(layers[0]["frame"]["x"], 40.);
}

#[test]
fn gradient_and_shadow_survive_roundtrip() {
    let mut doc = sample_document();
    let node = doc.nodes.get_mut("n1").unwrap();
    let mut grad = blank_paint("linear");
    grad.stops.push(crate::scene::Stop {
        offset: 0.,
        color: "#ff0000".into(),
    });
    grad.stops.push(crate::scene::Stop {
        offset: 1.,
        color: "#0000ff".into(),
    });
    node.fills.push(grad);
    node.effects.push(Effect {
        id: String::new(),
        kind: "shadow".into(),
        visible: true,
        radius: 12.,
        x: 4.,
        y: 8.,
        spread: 0.,
        color: "#102030".into(),
        opacity: 1.,
        blend: "normal".into(),
        amount: 0.,
        glass: None,
        texture: None,
        noise: None,
        gradient_blur: None,
        inactive_gradient_blur: None,
        show_shadow_behind_node: None,
        shadow_knockout: false,
        sketch_shadow_offset: false,
        sketch_backdrop: false,
        color_controls: None,
        zoom_blur: None,
        motion_angle: 0.,
        motion_zoom_origin: None,
        shader: None,
    });
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let node = back.nodes.get("n1").unwrap();
    assert!(
        node.fills
            .iter()
            .any(|p| p.kind == "linear" && p.stops.len() == 2 && p.stops[0].color == "#ff0000")
    );
    assert!(
        node.effects
            .iter()
            .any(|e| e.kind == "shadow" && e.radius == 12. && e.y == 8.)
    );
}

#[test]
fn image_fill_roundtrips_through_content_addressed_blob() {
    // 1x1 transparent PNG
    let png: [u8; 67] = [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x62, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    let mut doc = sample_document();
    let node = doc.nodes.get_mut("n1").unwrap();
    let mut paint = blank_paint("image");
    paint.image = Some(image_data_uri(&png).into());
    node.fills.push(paint);
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    assert!(
        files.keys().any(|k| k.starts_with("images/")),
        "image blob stored"
    );
    let back = import_sketch(&bytes).unwrap();
    let node = back.nodes.get("n1").unwrap();
    let image_paint = node.fills.iter().find(|p| p.kind == "image").unwrap();
    let (_, decoded) = data_uri_bytes(image_paint.image.as_deref().unwrap()).unwrap();
    assert_eq!(decoded, png.to_vec());
}

#[test]
fn detects_fig_marker() {
    let entries = vec![("canvas.fig".to_string(), b"kiwi-bytes".to_vec())];
    let bytes = write_zip(&entries).unwrap();
    assert!(is_fig_file(&bytes));
    assert!(!is_sketch_file(&bytes));
    assert!(matches!(
        import_fig(&bytes),
        Err(Error::Unsupported(_) | Error::UnsupportedFigPlatform)
    ));
}

#[test]
fn rejects_non_zip() {
    assert!(matches!(import_any(b"plain text"), Err(Error::NotAZip(_))));
}

// ------------------------------------------------------------------
// Doc 21 gap-closure round trips
// ------------------------------------------------------------------

fn lossy_of(node: &crate::scene::Node) -> Vec<String> {
    node.bindings
        .get("sketchExportLossy")
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default()
}

#[test]
fn sketch_curve_units_keep_f64_bits_and_match_the_triangle_example() {
    for value in [
        0.0,
        -0.0,
        1.0,
        0.5,
        1e-7,
        1e20,
        f64::from_bits(0x3ff0_0000_0000_0001),
    ] {
        let text = sketch_unit(value).unwrap();
        assert!(sketch_unit_schema(&text), "{text}");
        assert!(
            text.parse::<f64>().unwrap().to_bits() == value.to_bits(),
            "{text}"
        );
    }
    assert_eq!(
        sketch_curve_coordinate(0., 24., 24., 24.).unwrap(),
        "{0, 1}"
    );
    assert_eq!(
        sketch_curve_coordinate(12., 0., 24., 24.).unwrap(),
        "{0.5, 0}"
    );
    assert_eq!(
        sketch_curve_coordinate(24., 24., 24., 24.).unwrap(),
        "{1, 1}"
    );
    assert!(frame_unit(5., 0.).is_err());
    assert_eq!(frame_unit(-0.0, 0.).unwrap().to_bits(), (-0.0f64).to_bits());
}

#[test]
fn curve_handles_round_trip_through_curve_points() {
    // Doc 21 P0-1: network c1/c2 handles survive as curveFrom/curveTo.
    let mut doc = sample_document();
    let mut path = crate::facet::sample_node("n3", "path");
    path.name = "Blob".into();
    path.network = Some(
        (crate::scene::Network {
            filled_faces: None,
            curve_modes: None,
            vertices: vec![
                crate::scene::Vertex {
                    id: "v0".into(),
                    x: 0.,
                    y: 0.,
                },
                crate::scene::Vertex {
                    id: "v1".into(),
                    x: 1.,
                    y: 0.,
                },
                crate::scene::Vertex {
                    id: "v2".into(),
                    x: 1.,
                    y: 1.,
                },
            ],
            edges: vec![
                crate::scene::Edge {
                    id: "e0".into(),
                    from: "v0".into(),
                    to: "v1".into(),
                    c1: Some(crate::math::Point::new(0.4, -0.1)),
                    c2: Some(crate::math::Point::new(0.8, 0.2)),
                },
                crate::scene::Edge {
                    id: "e1".into(),
                    from: "v1".into(),
                    to: "v2".into(),
                    c1: Some(crate::math::Point::new(1.2, 0.3)),
                    c2: None,
                },
                crate::scene::Edge {
                    id: "e2".into(),
                    from: "v2".into(),
                    to: "v0".into(),
                    c1: None,
                    c2: None,
                },
            ],
            fill_rule: "nonzero".into(),
        })
        .into(),
    );
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), path);

    // Admission scales the frame-normalized archive back to local pixels.
    let back = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    let node = back.nodes.get("n3").unwrap();
    let net = node.network.as_ref().expect("network");
    assert_eq!(net.vertices.len(), 3);
    // c1 handles (outgoing) and c2 handles (incoming) preserved per edge
    let c1 = net.edges[0].c1.expect("e0 c1");
    assert!((c1.x - 0.4).abs() < 1e-9 && (c1.y + 0.1).abs() < 1e-9);
    let c2 = net.edges[0].c2.expect("e0 c2");
    assert!((c2.x - 0.8).abs() < 1e-9 && (c2.y - 0.2).abs() < 1e-9);
    assert!(net.edges[1].c1.is_some() && net.edges[1].c2.is_none());
    assert!(net.edges[2].c1.is_none() && net.edges[2].c2.is_none());
    // ring topology round-trips without a lossy note
    assert!(lossy_of(node).is_empty(), "{:?}", lossy_of(node));
}

#[test]
fn branched_network_exports_as_compound_contours_without_topology_loss() {
    // A single sequential edge is an open contour, not a broken ring.
    // A branch becomes its own open shapePath inside a compound shapeGroup.
    let mut doc = sample_document();
    let mut path = crate::facet::sample_node("n3", "path");
    path.network = Some(
        (crate::scene::Network {
            filled_faces: None,
            curve_modes: None,
            vertices: vec![
                crate::scene::Vertex {
                    id: "v0".into(),
                    x: 0.,
                    y: 0.,
                },
                crate::scene::Vertex {
                    id: "v1".into(),
                    x: 1.,
                    y: 1.,
                },
                crate::scene::Vertex {
                    id: "v2".into(),
                    x: 0.,
                    y: 1.,
                },
            ],
            edges: vec![
                crate::scene::Edge {
                    id: "e0".into(),
                    from: "v0".into(),
                    to: "v1".into(),
                    c1: Some(crate::math::Point::new(0.5, 0.5)),
                    c2: None,
                },
                crate::scene::Edge {
                    id: "e1".into(),
                    from: "v0".into(),
                    to: "v2".into(),
                    c1: None,
                    c2: None,
                },
            ],
            fill_rule: "nonzero".into(),
        })
        .into(),
    );
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), path);
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let layer = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| {
            layer.pointer("/userInfo/com.futureox.design-kernel/originalId") == Some(&json!("n3"))
        })
        .expect("exported layer");
    assert_eq!(layer["_class"], "shapeGroup");
    let contours = layer["layers"].as_array().expect("contours");
    assert_eq!(contours.len(), 2);
    for contour in contours {
        assert_eq!(contour["_class"], "shapePath");
        assert_eq!(contour["isClosed"], false);
    }
    assert_eq!(contours[0]["points"][0]["hasCurveFrom"], true);
    let back = import_sketch(&bytes).unwrap();
    assert!(
        !lossy_of(back.nodes.get("n3").unwrap())
            .iter()
            .any(|n| n.contains("network-topology")),
        "contours retain topology without a flattening note"
    );
    assert_eq!(back.nodes["n3"].children.len(), 2);
}

#[test]
fn curve_modes_map_all_values_and_corner_radii_round_trip() {
    // Explicit handle flags own imported geometry independently of the
    // editing mode; re-export must preserve those controls and radii.
    let mut doc = sample_document();
    let mut path = crate::facet::sample_node("n3", "path");
    path.name = "Modes".into();
    path.network = Some(
        (crate::scene::Network {
            filled_faces: None,
            curve_modes: None,
            vertices: (0..4)
                .map(|i| crate::scene::Vertex {
                    id: format!("v{i}"),
                    x: 0.,
                    y: 0.,
                })
                .collect(),
            edges: (0..4)
                .map(|i| crate::scene::Edge {
                    id: format!("e{i}"),
                    from: format!("v{i}"),
                    to: format!("v{}", (i + 1) % 4),
                    c1: None,
                    c2: None,
                })
                .collect(),
            fill_rule: "nonzero".into(),
        })
        .into(),
    );
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), path);

    // Patch the exported page into a native-flavored shapePath whose
    // points exercise every curveMode plus a per-point cornerRadius.
    let bytes = export_sketch(&doc).unwrap();
    let mut files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let frame_width = page["layers"][2]["frame"]["width"].as_f64().unwrap();
    let frame_height = page["layers"][2]["frame"]["height"].as_f64().unwrap();
    page["layers"][2]["points"] = json!([
        // Straight editing type with explicitly active stored handles.
        {"_class":"curvePoint","point":"{0, 0}","curveFrom":"{0.3, 0.3}",
         "curveTo":"{-0.3, -0.3}","hasCurveFrom":true,"hasCurveTo":true,
         "curveMode":1,"cornerRadius":2.0},
        // Mirrored editing type cannot activate an explicitly false side.
        {"_class":"curvePoint","point":"{1, 0}","curveFrom":"{1, 0}",
         "curveTo":"{0.8, 0.2}","hasCurveFrom":false,"hasCurveTo":true,
         "curveMode":2,"cornerRadius":0.0},
        // 4 Disconnected: both sides independent
        {"_class":"curvePoint","point":"{1, 1}","curveFrom":"{1.2, 1.1}",
         "curveTo":"{0.9, 0.8}","hasCurveFrom":true,"hasCurveTo":true,
         "curveMode":4,"cornerRadius":0.0},
        // 3 Asymmetric: collinear with the vertex, unequal lengths
        {"_class":"curvePoint","point":"{0, 1}","curveFrom":"{0.2, 1}",
         "curveTo":"{-0.1, 1}","hasCurveFrom":true,"hasCurveTo":true,
         "curveMode":3,"cornerRadius":0.0}
    ]);
    files.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();

    let back = import_sketch(&encoded).unwrap();
    let node = back.nodes.get("n3").unwrap();
    assert!(
        node.network.is_none(),
        "editable cornerSource owns the contour"
    );
    let geometry = node.vector_geometry.as_ref().expect("corner geometry");
    let source = geometry.corner_source.as_ref().expect("corner source");
    let net = &source.network;
    let px = |x: f64| x * frame_width;
    let py = |y: f64| y * frame_height;
    // The active controls are retained even on a Straight editing point.
    let c1 = net.edges[0].c1.expect("active outgoing handle of v0");
    assert!((c1.x - px(0.3)).abs() < 1e-9 && (c1.y - py(0.3)).abs() < 1e-9);
    let c2 = net.edges[3].c2.expect("active incoming handle of v0");
    assert!((c2.x + px(0.3)).abs() < 1e-9 && (c2.y + py(0.3)).abs() < 1e-9);
    // Only the explicitly active incoming handle is used at v1.
    let c2 = net.edges[0].c2.expect("incoming handle of v1");
    assert!((c2.x - px(0.8)).abs() < 1e-9 && (c2.y - py(0.2)).abs() < 1e-9);
    assert!(net.edges[1].c1.is_none());
    // Disconnected point: both sides as read
    let c1 = net.edges[2].c1.expect("outgoing handle of v2");
    assert!((c1.x - px(1.2)).abs() < 1e-9 && (c1.y - py(1.1)).abs() < 1e-9);
    let c2 = net.edges[1].c2.expect("incoming handle of v2");
    assert!((c2.x - px(0.9)).abs() < 1e-9 && (c2.y - py(0.8)).abs() < 1e-9);
    // Asymmetric point: both sides as read (no collinearity constraint)
    let c1 = net.edges[3].c1.expect("outgoing handle of v3");
    assert!((c1.x - px(0.2)).abs() < 1e-9 && (c1.y - py(1.)).abs() < 1e-9);
    let c2 = net.edges[2].c2.expect("incoming handle of v3");
    assert!((c2.x + px(0.1)).abs() < 1e-9 && (c2.y - py(1.)).abs() < 1e-9);
    // Per-point corner radii are modeled on cornerSource and the source binding.
    assert_eq!(source.radii, vec![2.0, 0.0, 0.0, 0.0]);
    assert_eq!(
        node.bindings
            .get("sketchPointCornerRadii")
            .map(String::as_str),
        Some("[2.0,0.0,0.0,0.0]")
    );
    assert!(
        !node
            .bindings
            .get("sketchImportLossy")
            .is_some_and(|s| s.contains("corner-radius")),
        "modeled per-point corner radii should not emit a lossy note"
    );

    // The archived editing mode is claimed on import (#3722): re-export
    // returns the file's own curveMode instead of one re-derived from the
    // current tangents, while active controls are never erased or invented.
    // Re-export the admitted pixel network. The low-level import above
    // still holds the file's unit numbers and is not a second scaling.
    let admitted = import_sketch_report(&encoded).unwrap().document;
    let re = export_sketch(&admitted).unwrap();
    let re_files = read_zip(&re).unwrap();
    let re_page: Value = serde_json::from_slice(&re_files[&name]).unwrap();
    let points = re_page["layers"][2]["points"].as_array().unwrap();
    let modes: Vec<i64> = points
        .iter()
        .map(|p| p["curveMode"].as_i64().unwrap())
        .collect();
    assert_eq!(
        modes,
        vec![1, 2, 4, 3],
        "the source curveMode values survive"
    );
    assert_eq!(points[0]["cornerRadius"], 2.0);
    assert_eq!(points[0]["hasCurveFrom"], true);
    assert_eq!(points[0]["hasCurveTo"], true);
    assert_eq!(points[1]["hasCurveFrom"], false);
    assert_eq!(points[1]["hasCurveTo"], true);
    let reopened = import_sketch_report(&re).unwrap().document;
    let reopened_source = reopened.nodes["n3"]
        .vector_geometry
        .as_ref()
        .and_then(|geometry| geometry.corner_source.as_ref())
        .expect("reopened corner source");
    let admitted_source = admitted.nodes["n3"]
        .vector_geometry
        .as_ref()
        .and_then(|geometry| geometry.corner_source.as_ref())
        .expect("admitted corner source");
    assert_eq!(reopened_source.radii, admitted_source.radii);
    assert_eq!(reopened_source.network.edges, admitted_source.network.edges);
    assert_eq!(
        reopened_source.network.curve_modes,
        admitted_source.network.curve_modes
    );
    assert_eq!(
        reopened.nodes["n3"].bindings.get("sketchPointCornerRadii"),
        admitted.nodes["n3"].bindings.get("sketchPointCornerRadii")
    );
}

#[test]
fn multi_run_rich_text_round_trips() {
    // Doc 21 P0-2: multi-run attributedString with per-run font, color,
    // size and decoration plus paragraph alignment and line height.
    let mut doc = sample_document();
    let text = doc.nodes.get_mut("n2").unwrap();
    text.text = "plainBIGsmall".into();
    text.font_size = 14.;
    text.fills.push({
        let mut p = blank_paint("solid");
        p.color = "#102030".into();
        p
    });
    text.text_style = Some(
        (crate::font::TextStyle {
            align: "center".into(),
            line_height: 1.5,
            letter_spacing: 0.8,
            paragraph_spacing: 3.,
            wrap: true,
            ..Default::default()
        })
        .into(),
    );
    text.text_runs = vec![
        crate::font::TextRun {
            variations: None,
            features: None,
            paragraph: None,
            text_case: None,
            start: 5,
            end: 8,
            color: Some("#ff0000".into()),
            underline: true,
            italic: None,
            strikethrough: false,
            link: None,
            font_id: Some("Inter-SemiBold".into()),
            font_size: Some(24.),
            weight: Some(600.),
            letter_spacing: None,
            line_height: None,
            baseline_offset: None,
        },
        crate::font::TextRun {
            variations: None,
            features: None,
            paragraph: None,
            text_case: None,
            start: 8,
            end: 13,
            color: Some("#00ff00".into()),
            underline: false,
            italic: None,
            strikethrough: true,
            link: None,
            font_id: None,
            font_size: Some(10.),
            weight: None,
            letter_spacing: None,
            line_height: None,
            baseline_offset: None,
        },
    ]
    .into();
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let attrs = &page["layers"][1]["attributedString"]["attributes"];
    // default segment + two styled segments
    assert_eq!(attrs.as_array().map(Vec::len), Some(3));
    assert_eq!(attrs[0]["location"], 0);
    assert_eq!(attrs[0]["length"], 5);
    assert_eq!(
        attrs[0]["attributes"]["MSAttributedStringFontAttribute"]["attributes"]["name"],
        "HelveticaNeue"
    );
    assert_eq!(attrs[1]["location"], 5);
    assert_eq!(attrs[1]["length"], 3);
    assert_eq!(
        attrs[1]["attributes"]["MSAttributedStringFontAttribute"]["attributes"]["name"],
        "Inter-SemiBold"
    );
    assert_eq!(
        attrs[1]["attributes"]["MSAttributedStringFontAttribute"]["attributes"]["size"],
        24.
    );
    assert_eq!(attrs[1]["attributes"]["underlineStyle"], 1);
    assert_eq!(
        attrs[1]["attributes"]["MSAttributedStringColorAttribute"]["red"],
        1.0
    );
    assert_eq!(attrs[2]["location"], 8);
    assert_eq!(attrs[2]["attributes"]["strikethroughStyle"], 1);
    // paragraph properties ride on every segment
    assert_eq!(attrs[0]["attributes"]["paragraphStyle"]["alignment"], 2);
    let px = attrs[0]["attributes"]["paragraphStyle"]["minimumLineHeight"]
        .as_f64()
        .unwrap();
    assert!((px - 1.5 * 14.).abs() < 1e-9);
    assert_eq!(
        attrs[0]["attributes"]["paragraphStyle"]["paragraphSpacing"],
        3.
    );
    assert_eq!(attrs[0]["attributes"]["kerning"], 0.8);

    let back = import_sketch(&bytes).unwrap();
    let text = back.nodes.get("n2").unwrap();
    assert_eq!(text.text, "plainBIGsmall");
    let runs = &text.text_runs;
    // The exact text-model receipt preserves the authored sparse ranges.
    assert_eq!(runs.len(), 2);
    assert_eq!((runs[0].start, runs[0].end), (5, 8));
    assert_eq!(runs[0].color.as_deref(), Some("#ff0000"));
    assert_eq!(runs[0].font_size, Some(24.));
    assert_eq!(runs[0].font_id.as_deref(), Some("Inter-SemiBold"));
    assert!(runs[0].underline);
    assert_eq!(runs[1].color.as_deref(), Some("#00ff00"));
    assert!(runs[1].strikethrough);
    let style = text.text_style.as_ref().expect("text style");
    assert_eq!(style.align, "center");
    assert!((style.line_height - 1.5).abs() < 1e-9);
    assert!((style.letter_spacing - 0.8).abs() < 1e-9);
    assert!((style.paragraph_spacing - 3.).abs() < 1e-9);
    assert_eq!(text.fills[0].color, "#102030");
}

#[test]
fn sketch_style_font_descriptor_remains_separate_from_the_first_run() {
    use base64::Engine as _;
    let bytes = export_sketch(&sample_document()).unwrap();
    let files = read_zip(&bytes).unwrap();
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    let layer = &mut page["layers"][1];
    assert!(native_style_font_descriptor(layer).is_none());

    let native = json!({"_class":"fontDescriptor","attributes":{"name":"StyleFace","size":19}});
    let run = json!({"_class":"fontDescriptor","attributes":{"name":"RunFace","size":14}});
    layer["style"]["textStyle"]["encodedAttributes"] =
        json!({"MSAttributedStringFontAttribute":native});
    layer["attributedString"] = json!({
        "_class":"attributedString","string":"AB","attributes":[
            {"_class":"stringAttribute","location":0,"length":2,"attributes":{"MSAttributedStringFontAttribute":run}}
        ]
    });
    layer["userInfo"]["com.futureox.design-kernel"]
        .as_object_mut()
        .unwrap()
        .remove("textModel");

    let pack = |page: &Value| {
        let mut files = files.clone();
        files.insert(page_name.clone(), serde_json::to_vec(page).unwrap());
        write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap()
    };
    let imported = import_sketch_report(&pack(&page)).unwrap().document;
    let node = &imported.nodes["n2"];
    assert_eq!(node.font_size, 14.);
    assert_eq!(node.text_style.as_ref().unwrap().font_id, "default");
    assert!(!node.bindings.contains_key(SKETCH_STYLE_FONT_RECEIPT));
    let retained = |document: &Document| {
        let zip = read_zip(&export_sketch(document).unwrap()).unwrap();
        let (_, json) = zip
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap();
        serde_json::from_slice::<Value>(json).unwrap()
    };

    let fd =
        crate::binfmt::encode_authored_json(&serde_json::to_string(&imported).unwrap()).unwrap();
    let decoded: Document =
        serde_json::from_str(&crate::binfmt::decode_authored_json(&fd).unwrap()).unwrap();
    let out = retained(&decoded);
    assert_eq!(
        native_style_font_descriptor(&out["layers"][1]),
        Some(&native)
    );
    assert_eq!(
        out["layers"][1]["attributedString"]["attributes"][0]["attributes"]["MSAttributedStringFontAttribute"]
            ["attributes"]["name"],
        "RunFace"
    );

    // An explicitly authored default weight and a missing axis render
    // alike, but must remain distinguishable in both native descriptors.
    for (layer_axis, run_axis) in [(false, false), (true, false), (false, true), (true, true)] {
        let mut input = page.clone();
        let style_path =
            "/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes";
        let run_path =
            "/attributedString/attributes/0/attributes/MSAttributedStringFontAttribute/attributes";
        for (path, explicit) in [(style_path, layer_axis), (run_path, run_axis)] {
            if explicit {
                input["layers"][1].pointer_mut(path).unwrap()["variation"] =
                    json!({"2003265652":400.0});
            }
        }
        let doc = import_sketch_report(&pack(&input)).unwrap().document;
        let fd =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        let doc = serde_json::from_str(&crate::binfmt::decode_authored_json(&fd).unwrap()).unwrap();
        let output = retained(&doc);
        for path in [style_path, run_path] {
            let before = input["layers"][1].pointer(path).unwrap();
            let after = output["layers"][1].pointer(path).unwrap();
            assert_eq!(
                after.get("variation"),
                before.get("variation"),
                "layer={layer_axis} run={run_axis} at {path}"
            );
        }
    }

    let mut edited = decoded.clone();
    edited.nodes.get_mut("n2").unwrap().font_size = 28.;
    let out = retained(&edited);
    let descriptor = native_style_font_descriptor(&out["layers"][1]).unwrap();
    assert_eq!(descriptor["attributes"]["name"], "StyleFace");
    assert_eq!(descriptor["attributes"]["size"].as_f64(), Some(28.));
    assert_eq!(out["layers"][1]["attributedString"]["attributes"][0]["attributes"]["MSAttributedStringFontAttribute"]["attributes"]["size"].as_f64(), Some(14.));

    let resource = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf"
    ));
    edited.fonts.insert(
        "chosen".into(),
        crate::font::FontResource {
            family: "ABeeZee".into(),
            postscript: Some("ABeeZee-Regular".into()),
            data: base64::engine::general_purpose::STANDARD
                .encode(resource)
                .into(),
            index: 0,
            style: None,
        },
    );
    edited
        .nodes
        .get_mut("n2")
        .unwrap()
        .text_style
        .as_mut()
        .unwrap()
        .font_id = "chosen".into();
    let out = retained(&edited);
    let descriptor = native_style_font_descriptor(&out["layers"][1]).unwrap();
    assert_eq!(descriptor["attributes"]["name"], "ABeeZee-Regular");
    assert_eq!(descriptor["attributes"]["size"].as_f64(), Some(28.));

    let mut out = retained(&decoded);
    out["layers"][1]["style"]["textStyle"]["encodedAttributes"]["MSAttributedStringFontAttribute"]
        ["attributes"]["name"] = json!("NativeStyleEdit");
    let reopened = import_sketch_report(&pack(&out)).unwrap().document;
    let out = retained(&reopened);
    assert_eq!(
        native_style_font_descriptor(&out["layers"][1]).unwrap()["attributes"]["name"],
        "NativeStyleEdit"
    );
}

#[test]
fn ghent_text_sizing_survives_without_the_legacy_behaviour_key() {
    use crate::layout::SizeMode;
    for (horizontal, vertical) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
        let layer = json!({"_class":"text","do_objectID":"t","horizontalSizing":horizontal,
            "verticalSizing":vertical, "frame":{"_class":"rect","width":460,"height":82,"x":10,"y":10},
            "attributedString":{"_class":"attributedString","string":"One\nTwo","attributes":[]}});
        let doc = import_sketch(&gap_test_files(json!([layer]), json!({}))).unwrap();
        let n = &doc.nodes[&doc.pages[0].children[0]];
        let sizing = n.sizing_value();
        assert_eq!(sizing.width == SizeMode::Fixed, horizontal == 0);
        assert_eq!(sizing.height == SizeMode::Fixed, vertical == 0);
        assert_eq!(n.text_style.as_ref().unwrap().wrap, horizontal == 0);
    }
}

#[test]
fn rich_text_full_key_set_round_trips() {
    // 22-sketch-json-dictionary.md §4: the full 8-key run attribute set plus the layer-level
    // textBehaviour / lineSpacingBehaviour. Keys without a kernel slot
    // (vertical alignment, text transform, both behaviours) ride
    // bindings and return verbatim on re-export.
    let bytes = export_sketch(&sample_document()).unwrap();
    let mut files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&name]).unwrap();
    page["layers"][1]["textBehaviour"] = json!(2);
    page["layers"][1]["lineSpacingBehaviour"] = json!(3);
    page["layers"][1]["attributedString"] = json!({
        "_class": "attributedString",
        "string": "Ab",
        "attributes": [
            {"_class": "stringAttribute", "location": 0, "length": 1,
             "attributes": {
                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                    "attributes": {"name": "Inter-SemiBold", "size": 20.}},
                "MSAttributedStringColorAttribute": {"_class": "color",
                    "red": 1., "green": 0., "blue": 0., "alpha": 1.},
                "kerning": 0.909,
                "textStyleVerticalAlignmentKey": 1,
                "MSAttributedStringTextTransformAttribute": 1,
                "underlineStyle": 1,
                "strikethroughStyle": 0,
                "paragraphStyle": {"_class": "paragraphStyle", "alignment": 2,
                    "minimumLineHeight": 30., "maximumLineHeight": 30.,
                    "paragraphSpacing": 6.,
                    "allowsDefaultTighteningForTruncation": false}
             }},
            {"_class": "stringAttribute", "location": 1, "length": 1,
             "attributes": {
                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                    "attributes": {"name": "HelveticaNeue", "size": 12.}},
                "MSAttributedStringColorAttribute": {"_class": "color",
                    "red": 0., "green": 0., "blue": 1., "alpha": 1.},
                "strikethroughStyle": 1
             }}
        ]
    });
    page["layers"][1]["style"]["textStyle"]["verticalAlignment"] = json!(1);
    files.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();

    let back = import_sketch(&encoded).unwrap();
    let node = back.nodes.get("n2").unwrap();
    let style = node.text_style.as_ref().expect("text style");
    assert!(style.wrap, "textBehaviour 2 (固定宽高) wraps");
    assert!((style.letter_spacing - 0.909).abs() < 1e-9);
    assert_eq!(style.align, "center");
    assert!((style.line_height - 1.5).abs() < 1e-9);
    assert!((style.paragraph_spacing - 6.).abs() < 1e-9);
    assert_eq!(
        node.bindings.get("sketchTextBehaviour").map(String::as_str),
        Some("2")
    );
    // 3 (custom) matches what the custom 30px line height re-derives, so
    // no binding is needed for a stable round trip.
    assert!(!node.bindings.contains_key("sketchLineSpacingBehaviour"));
    assert_eq!(style.vertical_align, "center");
    assert_eq!(
        node.bindings.get("sketchTextTransform").map(String::as_str),
        Some("1")
    );
    assert_eq!(node.text_runs.len(), 2);
    assert!(node.text_runs[0].underline);
    assert!(node.text_runs[1].strikethrough);
    assert_eq!(node.text_runs[0].color.as_deref(), Some("#ff0000"));

    // Re-export: layer-level keys come from bindings, run-level keys land
    // on every segment, and the custom line height derives behaviour 3.
    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let re_page: Value = serde_json::from_slice(&re_files[&name]).unwrap();
    let layer = &re_page["layers"][1];
    assert_eq!(layer["textBehaviour"], 2);
    assert_eq!(layer["lineSpacingBehaviour"], 3);
    let attrs = layer["attributedString"]["attributes"].as_array().unwrap();
    assert_eq!(attrs.len(), 2);
    for run in attrs {
        assert_eq!(run["attributes"]["textStyleVerticalAlignmentKey"], 1);
    }
    assert_eq!(
        attrs[0]["attributes"]["MSAttributedStringTextTransformAttribute"],
        1
    );
    assert_eq!(
        attrs[1]["attributes"]["MSAttributedStringTextTransformAttribute"],
        0
    );
    assert_eq!(attrs[0]["attributes"]["kerning"], 0.909);
    assert_eq!(attrs[0]["attributes"]["underlineStyle"], 1);
    assert_eq!(attrs[1]["attributes"]["strikethroughStyle"], 1);

    // Official TextBehaviour 0 (Flexible) is the no-wrap case, and a
    // lineSpacingBehaviour that contradicts the derived value
    // (1 = v2 constant baseline next to a custom line height) needs its binding.
    let mut files = read_zip(&bytes).unwrap();
    let mut page: Value = serde_json::from_slice(&files[&name]).unwrap();
    page["layers"][1]["textBehaviour"] = json!(0);
    page["layers"][1]["lineSpacingBehaviour"] = json!(1);
    files.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();
    let back = import_sketch(&encoded).unwrap();
    let node = back.nodes.get("n2").unwrap();
    assert!(
        !node.text_style.as_ref().unwrap().wrap,
        "textBehaviour 0 (Flexible) disables wrapping"
    );
    // The unpatched attributedString carries no fixed line height, so 1
    // deviates from the derived 2 and must be kept.
    assert_eq!(
        node.bindings
            .get("sketchLineSpacingBehaviour")
            .map(String::as_str),
        Some("1")
    );
    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let re_page: Value = serde_json::from_slice(&re_files[&name]).unwrap();
    assert_eq!(re_page["layers"][1]["textBehaviour"], 0);
    assert_eq!(re_page["layers"][1]["lineSpacingBehaviour"], 1);
}

#[test]
fn layer_blur_round_trips_and_glass_reports_loss() {
    // Doc 21 P0-3: blur maps onto the Sketch style blur object; glass has
    // no Sketch equivalent and degrades to a Gaussian blur with a note.
    let mut doc = sample_document();
    let node = doc.nodes.get_mut("n1").unwrap();
    node.effects.push(Effect {
        id: String::new(),
        kind: "blur".into(),
        visible: true,
        radius: 6.,
        ..shadow_like()
    });
    let bytes = export_sketch(&doc).unwrap();
    let back = import_sketch(&bytes).unwrap();
    let node = back.nodes.get("n1").unwrap();
    assert!(
        node.effects
            .iter()
            .any(|e| e.kind == "blur" && (e.radius - 6.).abs() < 1e-9)
    );
    assert!(lossy_of(node).is_empty());

    let mut doc = sample_document();
    let node = doc.nodes.get_mut("n1").unwrap();
    node.effects.push(Effect {
        id: String::new(),
        kind: "glass".into(),
        visible: true,
        radius: 4.,
        glass: Some(crate::scene::GlassParameters {
            bevel_size: None,
            splay: None,
            depth: 2.,
            refraction: 0.75,
            dispersion: 0.2,
            light_angle: 45.,
            light_intensity: 0.8,
            material: None,
            tint_color: None,
        }),
        ..shadow_like()
    });
    node.effects.push(Effect {
        id: String::new(),
        kind: "texture".into(),
        visible: true,
        ..shadow_like()
    });
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let node = back.nodes.get("n1").unwrap();
    let notes = lossy_of(node);
    assert!(
        notes.iter().any(|n| n.contains("glass")),
        "glass degradation must be reported: {notes:?}"
    );
    assert!(
        notes.iter().any(|n| n.contains("texture")),
        "texture degradation must be reported: {notes:?}"
    );
    assert!(node.effects.iter().any(|e| {
        e.kind == "glass"
            && e.glass
                .as_ref()
                .is_some_and(|g| g.refraction == 0.75 && g.depth == 2.)
    }));
}

fn shadow_like() -> Effect {
    Effect {
        id: String::new(),
        kind: "shadow".into(),
        visible: true,
        radius: 0.,
        x: 0.,
        y: 0.,
        spread: 0.,
        color: "#000000".into(),
        opacity: 1.,
        blend: "normal".into(),
        amount: 0.,
        glass: None,
        texture: None,
        noise: None,
        gradient_blur: None,
        inactive_gradient_blur: None,
        show_shadow_behind_node: None,
        shadow_knockout: false,
        sketch_shadow_offset: false,
        sketch_backdrop: false,
        color_controls: None,
        zoom_blur: None,
        motion_angle: 0.,
        motion_zoom_origin: None,
        shader: None,
    }
}

#[test]
fn shadow_alpha_round_trips() {
    let mut doc = sample_document();
    doc.nodes.get_mut("n1").unwrap().effects.push(Effect {
        opacity: 0.45,
        ..shadow_like()
    });
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let shadow = back.nodes["n1"]
        .effects
        .iter()
        .find(|e| e.kind == "shadow")
        .unwrap();
    assert!((shadow.opacity - 0.45).abs() < 1e-9);
}

#[test]
fn symbol_master_and_instance_round_trip() {
    // Doc 21 P1-5: component frame → symbolMaster, instance node →
    // symbolInstance with its override tree.
    let mut doc = sample_document();
    let mut master = crate::facet::sample_node("n3", "frame");
    master.name = "Button".into();
    master
        .bindings
        .insert("symbolID".into(), "SYMBOL-UUID-1".into());
    master.component = Some(
        (crate::components::Component {
            slots: Default::default(),
            variants: [("Size".into(), "M".into())].into_iter().collect(),
            properties: Default::default(),
            ..Default::default()
        })
        .into(),
    );
    let mut instance = crate::facet::sample_node("n4", "frame");
    instance.name = "Button instance".into();
    instance.instance = Some(
        (crate::components::Instance {
            slot_contents: Default::default(),
            component_id: "SYMBOL-UUID-1".into(),
            overrides: {
                let mut overrides = crate::components::Overrides::new();
                let mut fields = BTreeMap::new();
                fields.insert("stringValue".into(), json!("Pressed"));
                overrides.insert("ABC-LAYER-1".into(), fields);
                let mut self_fields = BTreeMap::new();
                self_fields.insert("containerID_horizontalSizing".into(), json!(1));
                overrides.insert("self".into(), self_fields);
                overrides
            },
            property_values: [("visible".into(), json!(true))].into_iter().collect(),
        })
        .into(),
    );
    let page = &mut doc.pages[0];
    page.children.push("n3".into());
    page.children.push("n4".into());
    doc.nodes.insert("n3".into(), master);
    doc.nodes.insert("n4".into(), instance);

    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    assert_eq!(page["layers"][2]["_class"], "symbolMaster");
    assert_eq!(page["layers"][2]["symbolID"], "SYMBOL-UUID-1");
    assert_eq!(page["layers"][3]["_class"], "symbolInstance");
    assert_eq!(page["layers"][3]["symbolID"], "SYMBOL-UUID-1");
    let values = &page["layers"][3]["overrideValues"];
    assert_eq!(values.as_array().map(Vec::len), Some(2));
    assert_eq!(values[0]["overrideName"], "ABC-LAYER-1/stringValue");
    assert_eq!(values[0]["value"], "Pressed");
    assert_eq!(values[1]["overrideName"], "containerID_horizontalSizing");

    let back = import_sketch(&bytes).unwrap();
    let master = back.nodes.get("n3").unwrap();
    assert_eq!(master.kind, "frame");
    assert_eq!(
        master.bindings.get("symbolID").map(String::as_str),
        Some("SYMBOL-UUID-1")
    );
    assert_eq!(
        master
            .component
            .as_ref()
            .and_then(|c| c.variants.get("Size").map(String::as_str)),
        Some("M"),
        "kernel component payload travels through userInfo"
    );
    let instance = back.nodes.get("n4").unwrap();
    let inst = instance.instance.as_ref().expect("instance");
    assert_eq!(inst.component_id, "SYMBOL-UUID-1");
    let fields = inst.overrides.get("ABC-LAYER-1").expect("override path");
    assert_eq!(fields.get("stringValue"), Some(&json!("Pressed")));
    assert!(inst.overrides.contains_key("self"));
    assert_eq!(
        inst.property_values.get("visible"),
        Some(&json!(true)),
        "instance property values travel through userInfo"
    );
}

#[test]
fn export_resolved_symbol_keeps_grid_on_the_master() {
    let mut doc = sample_document();
    doc.schema_version = 12;
    let mut master = crate::facet::sample_node("master", "frame");
    master.component = Some(Default::default());
    master.layout_grid = Some(
        serde_json::from_value(json!({
            "axis":"uniform", "count":1, "gutter":0, "margin":0,
            "color":"#ff0000", "opacity":0.25, "visible":true
        }))
        .unwrap(),
    );
    let mut instance = master.clone();
    instance.id = "instance".into();
    instance.component = None;
    instance.instance = Some(
        crate::components::Instance {
            component_id: master.id.clone(),
            slot_contents: Default::default(),
            overrides: Default::default(),
            property_values: Default::default(),
        }
        .into(),
    );
    doc.pages[0]
        .children
        .extend([master.id.clone(), instance.id.clone()]);
    doc.nodes.insert(master.id.clone(), master);
    doc.nodes.insert(instance.id.clone(), instance);

    let reopened = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    assert_eq!(
        reopened.nodes["master"].layout_grid,
        doc.nodes["master"].layout_grid
    );
    assert!(reopened.nodes["instance"].layout_grid.is_none());
    assert_eq!(
        reopened.nodes["instance"]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "master"
    );
}

#[test]
fn shared_styles_round_trip_with_document_container() {
    // Doc 21 P1-6: sharedStyleID ↔ style_refs, document.json containers
    // ↔ design system styles.
    let mut doc = sample_document();
    doc.nodes.get_mut("n1").unwrap().style_refs.insert(
        "sketchSharedStyleID".into(),
        "11112222-3333-4444-5555-666677778888".into(),
    );
    let mut system = crate::design_system::DesignSystem::default();
    system.styles.insert(
        "11112222-3333-4444-5555-666677778888".into(),
        crate::design_system::SharedStyle {
            hidden_from_publishing: false,
            sketch_corners: None,
            name: "Brand Fill".into(),
            kind: "paint".into(),
            strokes: Vec::new(),
            effects: Vec::new(),
            bindings: Default::default(),
            value: json!([{
                "kind": "solid", "color": "#3366cc", "opacity": 1., "visible": true,
                "id": "", "transform": null, "angle": 0., "stops": [], "image": null,
                "fit": "cover", "blend": "normal"
            }]),
        },
    );
    system.styles.insert(
        "99998888-7777-6666-5555-444433332222".into(),
        crate::design_system::SharedStyle {
            hidden_from_publishing: false,
            sketch_corners: None,
            name: "Body".into(),
            kind: "text".into(),
            strokes: Vec::new(),
            effects: Vec::new(),
            bindings: Default::default(),
            value: json!({"align": "end", "lineHeight": 1.35, "wrap": false}),
        },
    );
    doc.design_system = Some(system);

    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let paint_objects = &document["layerStyles"]["objects"];
    assert_eq!(paint_objects.as_array().map(Vec::len), Some(1));
    assert_eq!(paint_objects[0]["name"], "Brand Fill");
    assert_eq!(paint_objects[0]["value"]["fills"][0]["color"]["blue"], 0.8);
    let text_objects = &document["layerTextStyles"]["objects"];
    assert_eq!(text_objects.as_array().map(Vec::len), Some(1));
    assert_eq!(text_objects[0]["name"], "Body");

    let back = import_sketch(&bytes).unwrap();
    let node = back.nodes.get("n1").unwrap();
    assert_eq!(
        node.style_refs
            .get("sketchSharedStyleID")
            .map(String::as_str),
        Some("11112222-3333-4444-5555-666677778888")
    );
    let system = back.design_system.as_ref().expect("design system");
    let paint = system
        .styles
        .get("11112222-3333-4444-5555-666677778888")
        .expect("paint style");
    assert_eq!(paint.name, "Brand Fill");
    let paints = paint.value.as_array().unwrap();
    assert_eq!(paints[0]["color"], "#3366cc");
    let text = system
        .styles
        .get("99998888-7777-6666-5555-444433332222")
        .expect("text style");
    assert_eq!(text.name, "Body");
    assert_eq!(text.value["align"], "end");
}

#[test]
fn constraints_round_trip_with_center_reported() {
    // Doc 21 P1-7: anchor bits are lossless except Center, which Sketch
    // cannot pin and downgrades to scale with a note.
    let mut doc = sample_document();
    let mut child = crate::facet::sample_node("n3", "rect");
    child.constraints = Some(crate::layout::Constraints {
        horizontal: crate::layout::Anchor::End,
        vertical: crate::layout::Anchor::Stretch,
        ..Default::default()
    });
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), child);
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let constraints = back.nodes["n3"].constraints.as_ref().unwrap();
    assert_eq!(constraints.horizontal, crate::layout::Anchor::End);
    assert_eq!(constraints.vertical, crate::layout::Anchor::Stretch);
    assert!(lossy_of(back.nodes.get("n3").unwrap()).is_empty());

    let mut doc = sample_document();
    let mut child = crate::facet::sample_node("n3", "rect");
    child.constraints = Some(crate::layout::Constraints {
        horizontal: crate::layout::Anchor::Center,
        vertical: crate::layout::Anchor::Scale,
        ..Default::default()
    });
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), child);
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let node = back.nodes.get("n3").unwrap();
    let constraints = node.constraints.as_ref().unwrap();
    assert_eq!(constraints.horizontal, crate::layout::Anchor::Scale);
    assert!(
        lossy_of(node)
            .iter()
            .any(|n| n.contains("constraint-center")),
        "{:?}",
        lossy_of(node)
    );
}

#[test]
fn default_resizing_constraint_does_not_become_a_rule() {
    // 63 is Sketch's default "free" mask; it must not import as a
    // constraint (1,860 occurrences in the measured corpus).
    let doc = sample_document();
    let bytes = export_sketch(&doc).unwrap();
    let back = import_sketch(&bytes).unwrap();
    for node in back.nodes.values() {
        assert!(
            node.constraints.is_none(),
            "node {} must stay constraint-free",
            node.id
        );
    }
}

#[test]
fn flex_stack_layout_round_trips() {
    // Doc 21 P1-8: FlexGroupLayout + four-way padding.
    let mut doc = sample_document();
    let frame = doc.nodes.get_mut("n1").unwrap();
    frame.layout = Some(Box::new(crate::layout::Layout {
        mode: crate::layout::Flow::Vertical,
        gap: 12.,
        line_gap: 0.,
        padding: [8., 4., 6., 2.],
        wrap: false,
        reverse_flow: false,
        borders_affect_layout: false,
        stacking_order: None,
        justify: crate::layout::Align::SpaceBetween,
        align: crate::layout::Align::Center,
        columns: 0,
        fill_rows: false,
        ..Default::default()
    }));
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let gl = &page["layers"][0]["groupLayout"];
    assert_eq!(gl["_class"], "MSImmutableFlexGroupLayout");
    assert_eq!(gl["flexDirection"], 1);
    assert_eq!(gl["justifyContent"], 3);
    assert_eq!(gl["alignItems"], 1);
    assert_eq!(gl["allGuttersGap"], 12.);
    assert_eq!(page["layers"][0]["topPadding"], 8.);
    assert_eq!(page["layers"][0]["rightPadding"], 4.);
    assert_eq!(page["layers"][0]["bottomPadding"], 6.);
    assert_eq!(page["layers"][0]["leftPadding"], 2.);
    assert_eq!(page["layers"][0]["paddingSelection"], 2);

    let back = import_sketch(&bytes).unwrap();
    let layout = back.nodes["n1"].layout.as_ref().expect("layout");
    assert_eq!(layout.mode, crate::layout::Flow::Vertical);
    assert!((layout.gap - 12.).abs() < 1e-9);
    assert_eq!(layout.padding, [8., 4., 6., 2.]);
    assert_eq!(layout.justify, crate::layout::Align::SpaceBetween);
    assert_eq!(layout.align, crate::layout::Align::Center);
    assert!(back.nodes["n1"].sizing.is_none());
    assert!(lossy_of(back.nodes.get("n1").unwrap()).is_empty());
}

#[test]
fn boolean_operation_group_round_trips() {
    // Doc 21 P1-9: shapeGroup booleanOperation ↔ boolean_operation.
    let mut doc = sample_document();
    let mut op = crate::facet::sample_node("n3", "group");
    op.name = "Subtracted".into();
    op.boolean_operation = Some(crate::boolean::Operation::Subtract);
    doc.pages[0].children.push("n3".into());
    doc.nodes.insert("n3".into(), op);
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    assert_eq!(page["layers"][2]["_class"], "shapeGroup");
    assert_eq!(page["layers"][2]["booleanOperation"], 1);

    let back = import_sketch(&bytes).unwrap();
    assert_eq!(
        back.nodes["n3"].boolean_operation,
        Some(crate::boolean::Operation::Subtract)
    );
}

#[test]
fn document_color_space_round_trips() {
    use crate::color::{ColorSettings, ColorSpace};
    for compositing_space in [None, Some(ColorSpace::DisplayP3)] {
        let mut doc = sample_document();
        doc.color_management = Some(ColorSettings {
            document_space: ColorSpace::DisplayP3,
            compositing_space,
            ..Default::default()
        });
        let bytes = export_sketch(&doc).unwrap();
        let files = read_zip(&bytes).unwrap();
        let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
        assert_eq!(document["colorSpace"], 2);
        let marker =
            document.pointer("/userInfo/com.futureox.design-kernel/linearDisplayP3Composite");
        assert_eq!(
            marker.and_then(Value::as_bool),
            compositing_space.is_none().then_some(true)
        );
        let back = import_sketch(&bytes).unwrap();
        assert_eq!(back.color_management, doc.color_management);
        let reopened = crate::binfmt::decode(&crate::binfmt::encode(&back)).unwrap();
        assert_eq!(reopened.color_management, doc.color_management);
    }

    // and the default document stays unmanaged
    let back = import_sketch(&export_sketch(&sample_document()).unwrap()).unwrap();
    assert!(back.color_management.is_none());
}

#[test]
fn diamond_gradient_downgrade_is_reported() {
    let mut doc = sample_document();
    let mut diamond = blank_paint("diamond");
    diamond.stops = vec![
        crate::scene::Stop {
            offset: 0.,
            color: "#000000".into(),
        },
        crate::scene::Stop {
            offset: 1.,
            color: "#ffffff".into(),
        },
    ];
    doc.nodes.get_mut("n1").unwrap().fills = vec![diamond];
    let back = import_sketch(&export_sketch(&doc).unwrap()).unwrap();
    let node = back.nodes.get("n1").unwrap();
    assert!(
        node.fills.iter().any(|p| p.kind == "radial"),
        "diamond degrades to the nearest Sketch gradient"
    );
    assert!(
        lossy_of(node).iter().any(|n| n.contains("diamond")),
        "{:?}",
        lossy_of(node)
    );
}

// ------------------------------------------------------------------
// layout grids (doc 21 P1-10) / full layer styles / prototype flows
// ------------------------------------------------------------------

#[test]
fn layout_grid_round_trips_through_native_dicts() {
    // Column grid: axis/count/gutter/margin travel natively, the kernel
    // color/opacity ride userInfo (Sketch keeps grid appearance in app
    // preferences, 22-sketch-json-dictionary.md §7).
    let mut doc = sample_document();
    doc.schema_version = 12;
    let frame = doc.nodes.get_mut("n1").unwrap();
    frame.width = 320.;
    frame.layout_grid = Some(
        (crate::scene::LayoutGrid {
            axis: "column".into(),
            count: 8,
            gutter: 16.,
            margin: 24.,
            color: "#00a0ff".into(),
            visible: true,
            opacity: 0.3,
            alignment: None,
            section_size: None,
        })
        .into(),
    );
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let layout = &page["layers"][0]["layout"];
    assert_eq!(layout["_class"], "layoutGrid");
    assert_eq!(layout["numberOfColumns"], 8);
    assert_eq!(layout["gutterWidth"], 16.);
    assert_eq!(layout["horizontalOffset"], 24.);
    assert_eq!(layout["drawVertical"], true);
    // derived column width: (320 - 2*24 - 7*16) / 8 = 20
    assert_eq!(layout["columnWidth"], 20.);

    let back = import_sketch(&bytes).unwrap();
    assert_eq!(back.schema_version, 12);
    let grid = back.nodes["n1"].layout_grid.as_ref().expect("grid");
    assert_eq!(grid.axis, "column");
    assert_eq!(grid.count, 8);
    assert!((grid.gutter - 16.).abs() < 1e-9);
    assert!((grid.margin - 24.).abs() < 1e-9);
    // kernel-only appearance survived through userInfo
    assert_eq!(grid.color, "#00a0ff");
    assert!((grid.opacity - 0.3).abs() < 1e-9);
    assert!(
        lossy_of(back.nodes.get("n1").unwrap())
            .iter()
            .any(|n| n.contains("layout-grid-color")),
        "color downgrade must be reported"
    );

    // Uniform grid maps onto the simpleGrid square dict; the centered
    // remainder is reported when the frame is not a whole multiple.
    let mut doc = sample_document();
    doc.schema_version = 12;
    let frame = doc.nodes.get_mut("n1").unwrap();
    frame.width = 320.;
    frame.layout_grid = Some(
        (crate::scene::LayoutGrid {
            axis: "uniform".into(),
            count: 8,
            gutter: 0.,
            margin: 0.,
            color: "#ff0000".into(),
            visible: false,
            opacity: 0.1,
            alignment: None,
            section_size: None,
        })
        .into(),
    );
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let grid = &page["layers"][0]["grid"];
    assert_eq!(grid["_class"], "simpleGrid");
    assert_eq!(grid["gridSize"], 40.);
    assert_eq!(grid["isEnabled"], false);
    let back = import_sketch(&bytes).unwrap();
    let grid = back.nodes["n1"].layout_grid.as_ref().expect("grid");
    assert_eq!(grid.axis, "uniform");
    assert_eq!(grid.count, 8);
    assert!((grid.margin - 0.).abs() < 1e-9);
    assert!(!grid.visible);
}

#[test]
fn shared_style_borders_and_shadows_round_trip() {
    // Full layer style: fills + borders (width/position/dash/cap/join)
    // + shadows survive the document.json container.
    let mut doc = sample_document();
    doc.schema_version = 12;
    let mut system = crate::design_system::DesignSystem::default();
    let border: crate::scene::Stroke = serde_json::from_value(json!({
        "id": "", "paint": {"id": "", "kind": "solid", "color": "#112233"},
        "width": 2.5, "align": "inside", "cap": "round", "join": "bevel", "dash": "4,2"
    }))
    .unwrap();
    let shadow = Effect {
        radius: 10.,
        x: 3.,
        y: -4.,
        spread: 2.,
        color: "#001020".into(),
        opacity: 0.6,
        ..shadow_like()
    };
    let inner = Effect {
        kind: "inner-shadow".into(),
        radius: 5.,
        ..shadow_like()
    };
    system.styles.insert(
        "aaaa1111-2222-3333-4444-555566667777".into(),
        crate::design_system::SharedStyle {
            hidden_from_publishing: false,
            sketch_corners: None,
            name: "Card Style".into(),
            kind: "paint".into(),
            strokes: vec![border],
            effects: vec![shadow.clone(), inner.clone()],
            bindings: Default::default(),
            value: json!([{
                "kind": "solid", "color": "#fafafa", "opacity": 1., "visible": true,
                "id": "", "transform": null, "angle": 0., "stops": [], "image": null,
                "fit": "cover", "blend": "normal"
            }]),
        },
    );
    doc.design_system = Some(system);
    // sample_document keeps a page node in `nodes` (like all sketch
    // imports), which full scene validation rejects as unreachable;
    // exercise the design-system rules directly.
    crate::design_system::validate(&doc).unwrap();

    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let style = &document["layerStyles"]["objects"][0]["value"];
    let border_json = &style["borders"][0];
    assert_eq!(border_json["thickness"], 2.5);
    assert_eq!(border_json["position"], 1);
    assert_eq!(style["borderOptions"]["dashPattern"], json!([4., 2.]));
    assert_eq!(style["borderOptions"]["lineCapStyle"], 1);
    assert_eq!(style["borderOptions"]["lineJoinStyle"], 2);
    assert_eq!(style["shadows"][0]["blurRadius"], 10.);
    assert_eq!(style["shadows"][0]["offsetY"], -4.);
    assert_eq!(style["shadows"][0]["color"]["alpha"], 0.6);
    assert_eq!(style["innerShadows"][0]["blurRadius"], 5.);

    // Canonical admission separates provenance/loss diagnostics from
    // executable variable bindings before design-system validation.
    let back = import_sketch_report(&bytes).unwrap().document;
    assert_eq!(back.schema_version, 12);
    let shared = back
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .get("aaaa1111-2222-3333-4444-555566667777")
        .unwrap();
    assert_eq!(shared.strokes.len(), 1);
    let stroke = &shared.strokes[0];
    assert!((stroke.width - 2.5).abs() < 1e-9);
    assert_eq!(stroke.align, "inside");
    assert_eq!(stroke.dash, "4,2");
    assert_eq!(stroke.cap, "round");
    assert_eq!(stroke.join, "bevel");
    assert_eq!(stroke.paint.color, "#112233");
    assert_eq!(shared.effects.len(), 2);
    let shadow = shared.effects.iter().find(|e| e.kind == "shadow").unwrap();
    assert!((shadow.radius - 10.).abs() < 1e-9);
    assert!((shadow.y + 4.).abs() < 1e-9);
    assert!((shadow.spread - 2.).abs() < 1e-9);
    assert!((shadow.opacity - 0.6).abs() < 1e-6);
    assert!(shared.effects.iter().any(|e| e.kind == "inner-shadow"));
    crate::design_system::validate(&back).unwrap();
}

#[test]
fn prototype_flows_round_trip_natively_and_via_userinfo() {
    // A single click navigate maps onto the native flow connection;
    // easing curves and overlay positions have no documented archived
    // fields and ride userInfo instead.
    let mut doc = sample_document();
    doc.schema_version = 12;
    doc.prototype = Some(crate::prototype::Prototype {
        start_node: Some("n1".into()),
        flows: None,
        interactions: [(
            "n2".to_string(),
            vec![crate::prototype::Interaction {
                trigger: "click".into(),
                actions: vec![crate::prototype::Action {
                    kind: "navigate".into(),
                    target: Some("n1".into()),
                    value: None,
                    duration_ms: 300,
                    easing_curve: Some("ease-in-out".into()),
                    overlay_position: None,
                    ..Default::default()
                }],
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
            }],
        )]
        .into_iter()
        .collect(),
    });
    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    let text_layer = &page["layers"][1];
    assert_eq!(text_layer["flow"]["_class"], "MSImmutableFlowConnection");
    assert_eq!(text_layer["flow"]["destinationArtboardID"], sketch_id("n1"));
    assert_eq!(text_layer["flow"]["transition"]["duration"], 0.3);
    assert_eq!(page["layers"][0]["isFlowHome"], true);

    let back = import_sketch(&bytes).unwrap();
    let prototype = back.prototype.as_ref().expect("prototype");
    assert_eq!(prototype.start_node.as_deref(), Some("n1"));
    let events = prototype.interactions.get("n2").expect("interaction");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].trigger, "click");
    assert_eq!(events[0].actions[0].target.as_deref(), Some("n1"));
    assert_eq!(events[0].actions[0].duration_ms, 300);
    assert_eq!(
        events[0].actions[0].easing_curve.as_deref(),
        Some("ease-in-out"),
        "kernel-native curve travels through userInfo"
    );
    assert_eq!(text_layer["flow"]["animationTiming"], 3);
    assert!(
        !lossy_of(back.nodes.get("n2").unwrap())
            .iter()
            .any(|n| n.contains("easing-curve"))
    );

    // Foreign native flow (overlay flavor) imports as an overlay action
    // and reports the unmapped overlaySettings position fields.
    let mut files = read_zip(&export_sketch(&sample_document()).unwrap()).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&name]).unwrap();
    page["layers"][1]["flow"] = json!({
        "_class": "MSImmutableFlowConnection",
        "destinationArtboardID": sketch_id("n1"),
        "overlaySettings": {"_class": "MSImmutableFlowOverlaySettings"},
        "transition": {"_class": "MSTransition", "duration": 0.45},
        "maintainScrollPosition": true
    });
    files.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();
    let back = import_sketch(&encoded).unwrap();
    let events = back
        .prototype
        .as_ref()
        .unwrap()
        .interactions
        .get("n2")
        .unwrap();
    assert_eq!(events[0].actions[0].kind, "overlay");
    assert_eq!(events[0].actions[0].duration_ms, 450);
    let note = back.nodes["n2"]
        .bindings
        .get("sketchFlowUntranslated")
        .expect("unmapped flow fields reported");
    assert!(note.contains("overlaySettings"), "{note}");
    assert_eq!(events[0].actions[0].transition_preserve_scroll, Some(true));
}

/// Shared fixture builder for the 2026-10-26 gap-closure tests: a
/// one-page .sketch zip with a document.json the test can extend.
fn gap_test_files(page_layers: Value, document_extra: Value) -> Vec<u8> {
    let mut document = json!({"pages": [{"_ref": "pages/p"}]});
    if let (Some(target), Some(extra)) = (document.as_object_mut(), document_extra.as_object()) {
        for (key, value) in extra {
            target.insert(key.clone(), value.clone());
        }
    }
    let files = BTreeMap::from([
        ("meta.json".to_owned(), br#"{"version":136}"#.to_vec()),
        (
            "document.json".to_owned(),
            serde_json::to_vec(&document).unwrap(),
        ),
        (
            "pages/p.json".to_owned(),
            serde_json::to_vec(&json!({
                "_class": "page", "do_objectID": "page-p", "name": "P",
                "layers": page_layers
            }))
            .unwrap(),
        ),
    ]);
    write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap()
}

#[test]
fn ghent_back_easing_and_overlay_interaction_roundtrip() {
    for code in 0..=2 {
        let layers = json!([{
            "_class":"group", "groupBehavior":1, "do_objectID":"frame",
            "frame":{"_class":"rect","x":0,"y":0,"width":120,"height":80},
            "presentationStyle":1, "overlayBackgroundInteraction":code,
            "overlaySettings":{"_class":"MSImmutableFlowOverlaySettings","offset":"{2, 3}",
                "overlayAnchor":"{0.5, 0.5}","overlayType":0,"sourceAnchor":"{0.5, 0.5}"},
            "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"automatic",
                "animationType":5,"animationTiming":code+4,"duration":0.3}
        }]);
        let doc = import_sketch(&gap_test_files(layers.clone(), json!({}))).unwrap();
        let files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
        let page: Value = serde_json::from_slice(
            files
                .iter()
                .find(|(k, _)| k.starts_with("pages/"))
                .unwrap()
                .1,
        )
        .unwrap();
        let layer = &page["layers"][0];
        assert_eq!(layer["presentationStyle"], 1);
        assert_eq!(layer["overlayBackgroundInteraction"], code);
        assert_eq!(layer["overlaySettings"], layers[0]["overlaySettings"]);
        assert_eq!(layer["flow"]["animationTiming"], code + 4);
    }
}

#[test]
fn ghent_overlay_backdrop_and_flow_placement_roundtrip_separately() {
    let settings = json!({"_class":"MSImmutableFlowOverlaySettings","offset":"{6, -3}",
        "overlayAnchor":"{0, 0}","overlayType":0,"sourceAnchor":"{1, 0.5}"});
    let fill = json!({"_class":"fill","fillType":0,"layeringType":2,"isEnabled":true,
        "color":{"_class":"color","alpha":0.6,"red":0,"green":0,"blue":0}});
    let blur = json!({"_class":"blur","type":3,"radius":10,"layeringType":2,"isEnabled":true});
    let layers = json!([
        {"_class":"rectangle","do_objectID":"source",
         "frame":{"_class":"rect","x":0,"y":0,"width":80,"height":40},
         "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"overlay",
            "interactionTrigger":1,"interactionAction":2,"overlaySettings":settings,
            "shouldCloseExistingOverlays":true,"animationType":4,"duration":0.4}},
        {"_class":"group","groupBehavior":1,"do_objectID":"overlay","presentationStyle":1,
         "frame":{"_class":"rect","x":420,"y":0,"width":30,"height":20},
         "style":{"_class":"style","fills":[fill],"blurs":[blur]}}
    ]);
    let doc = import_sketch(&gap_test_files(layers, json!({}))).unwrap();
    let overlay = &doc.nodes[&doc.pages[0].children[1]];
    assert!(overlay.fills.is_empty() && overlay.effects.is_empty());
    let files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(k, _)| k.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let flow = &page["layers"][0]["flow"];
    assert_eq!(flow["overlaySettings"], settings);
    assert_eq!(flow["interactionAction"], 2);
    assert_eq!(flow["shouldCloseExistingOverlays"], true);
    assert_eq!(flow["animationType"], 4);
    let style = &page["layers"][1]["style"];
    assert_eq!(style["fills"].as_array().unwrap().last(), Some(&fill));
    assert_eq!(style["blurs"].as_array().unwrap().last(), Some(&blur));
}

#[test]
fn legacy_back_link_keeps_explicit_slide_direction_and_nested_duration() {
    for (code, style) in [
        (0, "slide-right"),
        (1, "slide-left"),
        (2, "slide-bottom"),
        (3, "slide-top"),
        (4, "dissolve"),
        (-1, "none"),
    ] {
        let mut layers = json!([{
            "_class":"hotspot","do_objectID":"old-link",
            "frame":{"_class":"rect","x":0,"y":0,"width":100,"height":40},
            "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"back",
                "animationType":code,"transition":{"_class":"MSTransition","duration":0.25}}
        }]);
        let doc = import_sketch(&gap_test_files(layers.clone(), json!({}))).unwrap();
        let id = &doc.pages[0].children[0];
        let action = &doc.prototype.as_ref().unwrap().interactions[id][0].actions[0];
        assert_eq!(action.kind, "back");
        assert_eq!(action.transition_style.as_deref(), Some(style));
        assert_eq!(action.duration_ms, 250);
        let files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
        let raw = files
            .iter()
            .find(|(key, _)| key.starts_with("pages/"))
            .unwrap();
        let page: Value = serde_json::from_slice(raw.1).unwrap();
        assert_eq!(page["layers"][0]["flow"]["animationType"], code);
        assert_eq!(page["layers"][0]["flow"]["duration"], 0.25);
        if code == 0 {
            layers[0]["flow"]
                .as_object_mut()
                .unwrap()
                .remove("animationType");
            let doc = import_sketch(&gap_test_files(layers, json!({}))).unwrap();
            let id = &doc.pages[0].children[0];
            let action = &doc.prototype.as_ref().unwrap().interactions[id][0].actions[0];
            assert!(action.transition_style.is_none());
        }
    }
}

#[test]
fn ghent_native_visibility_stays_independent_of_navigation() {
    for (mode, trigger, expected) in [
        (1, 4, vec!["while-pressing"]),
        (2, 6, vec!["while-hovering", "while-pressing"]),
        (4, 1, vec!["click"]),
    ] {
        let layers = json!([{
            "_class":"rectangle","do_objectID":"chip","name":"Chip",
            "frame":{"_class":"rect","x":0,"y":0,"width":100,"height":40},
            "hasCustomPrototypeVisibility":true,"prototypeVisibility":mode,"prototypeVisibilityTrigger":trigger,
            "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"back",
                "interactionTrigger":4,"interactionAction":1,"animationType":0,"duration":0.3}
        }]);
        let doc = import_sketch(&gap_test_files(layers, json!({}))).unwrap();
        let id = &doc.pages[0].children[0];
        let events = &doc.prototype.as_ref().unwrap().interactions[id];
        assert_eq!(events[0].actions[0].kind, "back");
        assert_eq!(
            events
                .iter()
                .skip(1)
                .map(|e| &*e.trigger)
                .collect::<Vec<_>>(),
            expected
        );
        let archive = export_sketch(&doc).unwrap();
        let files = read_zip(&archive).unwrap();
        let page: Value = serde_json::from_slice(
            files
                .iter()
                .find(|(k, _)| k.starts_with("pages/"))
                .unwrap()
                .1,
        )
        .unwrap();
        let node = &page["layers"][0];
        assert_eq!(node["hasCustomPrototypeVisibility"], true);
        assert_eq!(node["prototypeVisibility"], mode);
        assert_eq!(node["prototypeVisibilityTrigger"], trigger);
        assert_eq!(node["flow"]["interactionTrigger"], 4);
        let back = import_sketch(&archive).unwrap();
        assert_eq!(back.prototype.as_ref().unwrap().interactions[id], *events);
    }
}

#[test]
fn ghent_native_edits_take_precedence_for_fully_representable_reactions() {
    let layers = json!([{
        "_class":"rectangle","do_objectID":"trigger",
        "frame":{"_class":"rect","x":0,"y":0,"width":100,"height":40},
        "hasCustomPrototypeVisibility":true,"prototypeVisibility":2,"prototypeVisibilityTrigger":4,
        "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"automatic",
            "interactionTrigger":2,"animationType":4,"animationTiming":2,"duration":0.3}
    }]);
    let doc = import_sketch(&gap_test_files(layers, json!({}))).unwrap();
    let mut files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
    let page = files
        .keys()
        .find(|k| k.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut body: Value = serde_json::from_slice(&files[&page]).unwrap();
    let layer = &mut body["layers"][0];
    layer["flow"]["duration"] = json!(0.6);
    layer["flow"]["interactionTrigger"] = json!(1);
    layer["prototypeVisibility"] = json!(1);
    files.insert(page, serde_json::to_vec(&body).unwrap());
    let archive = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();
    let edited = import_sketch(&archive).unwrap();
    let events = &edited.prototype.as_ref().unwrap().interactions[&doc.pages[0].children[0]];
    assert_eq!(events[0].trigger, "click");
    assert_eq!(events[0].actions[0].duration_ms, 600);
    assert_eq!(events[1].actions[0].value, Some(json!("show")));
}

#[test]
fn ghent_keeps_start_flags_and_flow_names_until_unmarked_in_sketch() {
    let frame = |id: &str, home: bool| {
        json!({
            "_class":"group","groupBehavior":1,"do_objectID":id,"name":id,
            "frame":{"_class":"rect","x":0,"y":0,"width":80,"height":50},
            "isFlowHome":home
        })
    };
    let archive = gap_test_files(
        json!([
            frame("cart", true),
            frame("order", false),
            frame("welcome", true)
        ]),
        json!({}),
    );
    let mut doc = import_sketch(&archive).unwrap();
    assert!(doc.schema_version >= 35);
    let starts = doc.prototype.as_mut().unwrap();
    let children = &doc.pages[0].children;
    assert_eq!(starts.start_node.as_ref(), Some(&children[0]));
    let flows = starts.flows.as_mut().unwrap();
    assert_eq!(flows.len(), 1);
    assert_eq!(flows[0].start_node, children[2]);
    flows[0].name = "Onboarding".into();
    flows[0].id = "custom-name".into();
    let bytes = export_sketch(&doc).unwrap();
    assert_eq!(doc.prototype, import_sketch(&bytes).unwrap().prototype);

    let mut parts = read_zip(&bytes).unwrap();
    let name = parts
        .keys()
        .find(|key| key.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&parts[&name]).unwrap();
    let layers = page["layers"].as_array_mut().unwrap();
    assert_eq!(
        layers
            .iter()
            .map(|l| l["isFlowHome"].as_bool().unwrap())
            .collect::<Vec<_>>(),
        [true, false, true]
    );
    layers[0]["isFlowHome"] = json!(false);
    layers[1]["isFlowHome"] = json!(true);
    parts.insert(name.clone(), serde_json::to_vec(&page).unwrap());
    let edited = import_sketch_files(&parts).unwrap();
    let p = edited.prototype.as_ref().unwrap();
    assert!(p.start_node.is_none());
    assert_eq!(p.flows.as_ref().unwrap()[0].name, "Onboarding");
    assert_eq!(
        start_points::ids(&edited),
        [children[1].clone(), children[2].clone()].into()
    );
    assert_eq!(
        edited.prototype,
        import_sketch(&export_sketch(&edited).unwrap())
            .unwrap()
            .prototype
    );
    page["layers"][1]["isFlowHome"] = json!(false);
    page["layers"][2]["isFlowHome"] = json!(false);
    parts.insert(name, serde_json::to_vec(&page).unwrap());
    assert!(import_sketch_files(&parts).unwrap().prototype.is_none());
}

#[test]
fn ghent_automatic_flow_and_custom_scrolling_roundtrip() {
    // Minimal values from independent frames saved with Sketch 2026.4.1.
    let layers = json!([{
        "_class":"group","groupBehavior":1,"do_objectID":"root","name":"Art",
        "frame":{"_class":"rect","x":0,"y":0,"width":280,"height":260},
        "prototypeScrolling":2,"prototypeScrollingArea":1,"isFlowHome":true,
        "prototypeViewport":{"_class":"MSImmutablePrototypeViewport","name":"Custom","size":"{280, 170}"},
        "layers":[{
            "_class":"rectangle","do_objectID":"item","name":"Chip",
            "frame":{"_class":"rect","x":40,"y":54,"width":110,"height":65},
            "flow":{"_class":"MSImmutableFlowConnection","destinationArtboardID":"automatic",
                "interactionTrigger":2,"interactionAction":1,"animationType":4,
                "animationTiming":3,"duration":0.45,"maintainScrollPosition":true}
        }]
    }]);
    let doc = import_sketch(&gap_test_files(layers, json!({}))).unwrap();
    let frame = &doc.nodes[&doc.pages[0].children[0]];
    assert_eq!(
        frame.prototype_overflow,
        Some(crate::prototype::Overflow::Vertical)
    );
    let chip = &frame.children[0];
    let event = &doc.prototype.as_ref().unwrap().interactions[chip][0];
    assert_eq!(event.trigger, "hover");
    assert_eq!(
        event.actions[0].value,
        Some(json!("sketch-auto-link-right"))
    );
    assert_eq!(event.actions[0].duration_ms, 450);
    assert_eq!(
        event.actions[0].transition_style.as_deref(),
        Some("dissolve")
    );
    let archive = export_sketch(&doc).unwrap();
    let files = read_zip(&archive).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(k, _)| k.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let art = &page["layers"][0];
    assert_eq!(art["prototypeScrolling"], 2);
    assert_eq!(art["prototypeScrollingArea"], 1);
    assert_eq!(art["prototypeViewport"]["size"], "{280, 170}");
    let flow = &art["layers"][0]["flow"];
    assert_eq!(flow["destinationArtboardID"], "automatic");
    assert_eq!(flow["interactionTrigger"], 2);
    assert_eq!(flow["animationType"], 4);
    assert_eq!(flow["animationTiming"], 3);
    assert_eq!(flow["duration"], 0.45);
    let back = import_sketch(&archive).unwrap();
    assert_eq!(
        back.prototype.as_ref().unwrap().interactions[chip][0],
        *event
    );
}

#[test]
fn nested_sketch_artboards_keep_the_native_white_backdrop() {
    let page = json!([{
        "_class": "artboard",
        "do_objectID": "outer",
        "name": "Outer",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
        "hasBackgroundColor": false,
        "backgroundColor": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 1},
        "layers": [{
            "_class": "artboard",
            "do_objectID": "inner",
            "name": "Inner",
            "frame": {"_class": "rect", "x": 10, "y": 10, "width": 20, "height": 20},
            "hasBackgroundColor": false,
            "backgroundColor": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 1},
            "layers": []
        }]
    }]);
    let doc = import_sketch(&gap_test_files(page, json!({}))).unwrap();
    let outer = doc
        .nodes
        .values()
        .find(|node| node.name == "Outer")
        .unwrap();
    let inner = doc
        .nodes
        .values()
        .find(|node| node.name == "Inner")
        .unwrap();
    assert!(
        outer.fills.is_empty(),
        "top-level artboard keeps its authored background"
    );
    assert_eq!(
        inner.fills.len(),
        1,
        "nested artboard keeps the native white backdrop"
    );
    assert_eq!(inner.fills[0].kind, "solid");
    let color = &inner.fills[0].color;
    assert!(
        color.starts_with("#ffffff") || color.contains("1 1 1"),
        "{color}"
    );
}

#[test]
fn nested_sketch_artboards_keep_the_white_backdrop_whatever_saved_the_document() {
    let page = json!([{
        "_class": "artboard", "do_objectID": "outer", "name": "Outer",
        "frame": {"x": 0, "y": 0, "width": 100, "height": 100},
        "layers": [{
            "_class": "group", "do_objectID": "group", "name": "Group",
            "frame": {"x": 10, "y": 10, "width": 80, "height": 80},
            "layers": [{
                "_class": "artboard", "do_objectID": "inner", "name": "Disabled background",
                "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
                "hasBackgroundColor": false,
                "includeBackgroundColorInExport": false,
                "backgroundColor": {"red": 1, "green": 1, "blue": 1, "alpha": 1},
                "layers": [{"_class": "rectangle", "do_objectID": "child", "name": "Clipped child",
                    "frame": {"x": 0, "y": 0, "width": 24, "height": 20}}]
            }, {
                "_class": "artboard", "do_objectID": "explicit", "name": "Authored background",
                "frame": {"x": 30, "y": 0, "width": 20, "height": 20},
                "hasBackgroundColor": true,
                "includeBackgroundColorInExport": false,
                "backgroundColor": {"red": 0, "green": 1, "blue": 0, "alpha": 1},
                "layers": []
            }, {
                "_class": "artboard", "do_objectID": "tinted", "name": "Disabled tinted background",
                "frame": {"x": 60, "y": 0, "width": 20, "height": 20},
                "hasBackgroundColor": false,
                "includeBackgroundColorInExport": false,
                "backgroundColor": {"red": 1, "green": 0, "blue": 0, "alpha": 1},
                "layers": []
            }, {
                "_class": "artboard", "do_objectID": "uncoloured", "name": "No archived colour",
                "frame": {"x": 0, "y": 30, "width": 20, "height": 20},
                "hasBackgroundColor": false,
                "includeBackgroundColorInExport": false,
                "layers": []
            }, {
                "_class": "artboard", "do_objectID": "switched", "name": "Switch on without a colour",
                "frame": {"x": 30, "y": 30, "width": 20, "height": 20},
                "hasBackgroundColor": true,
                "includeBackgroundColorInExport": false,
                "layers": []
            }]
        }]
    }]);
    let base = gap_test_files(page, json!({"_class": "document"}));
    let base = crate::sketch::archive::read(&base).unwrap();
    // Measured on Sketch 2025.1.3, which also exported the legacy 117
    // artboard: the switch alone decides whether a nested artboard has a
    // backing, and an off switch means white.
    for (version, format) in [
        (Some("93"), 144),
        (Some("101.9"), 160),
        (Some("2025.1"), 168),
        (Some("101.9-beta"), 160),
        (None, 144),
    ] {
        let mut files = base.clone();
        files.insert(
            "meta.json".into(),
            serde_json::to_vec(&json!({
                "app": "com.bohemiancoding.sketch3", "version": format, "appVersion": version,
            }))
            .unwrap(),
        );
        let bytes = write_zip(&files.clone().into_iter().collect::<Vec<_>>()).unwrap();
        let imported = import_sketch_report(&bytes).unwrap().document;
        let native = crate::sketch::Document::from_sketch(&bytes).unwrap();
        let session = crate::sketch::Session::new(native, "artboard-background".into(), 1).unwrap();
        let preview = crate::sketch::preview::display_snapshot(&session, "page-p").unwrap();
        let check = |document: &Document| {
            let board = &document.nodes["inner"];
            assert!(board.clip && board.children == ["child"]);
            let on_white = |id: &str| {
                let fills = &document.nodes[id].fills;
                assert_eq!(fills.len(), 1, "{id} saved by {version:?}");
                let color = &fills[0].color;
                assert!(
                    color.starts_with("#ffffff") || color.contains("1 1 1"),
                    "{id}: {color}"
                );
            };
            on_white("inner");
            on_white("tinted");
            on_white("uncoloured");
            assert!(
                document.nodes["switched"].fills.is_empty(),
                "saved by {version:?}"
            );
            assert_eq!(document.nodes["explicit"].fills.len(), 1);
            assert!(
                document.nodes["explicit"].fills[0].color.contains("0 1 0")
                    || document.nodes["explicit"].fills[0]
                        .color
                        .starts_with("#00ff00")
            );
        };
        check(&imported);
        check(&preview.document);
        #[cfg(not(target_arch = "wasm32"))]
        check(&import_sketch_source_window(&files).unwrap().document);
        let exported = export_sketch(&imported).unwrap();
        check(&import_sketch_report(&exported).unwrap().document);
    }
}

#[test]
fn legacy_sketch_artboards_and_symbol_masters_ignore_style_fills() {
    let white_fill = json!([{
        "_class": "fill",
        "isEnabled": true,
        "fillType": 0,
        "color": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 1}
    }]);
    let red_fill = json!([{
        "_class": "fill",
        "isEnabled": true,
        "fillType": 0,
        "color": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}
    }]);
    let wfp_blue = json!({"_class": "color", "red": 10.0 / 255.0, "green": 110.0 / 255.0, "blue": 180.0 / 255.0, "alpha": 1});
    let page = json!([{
        "_class": "artboard", "do_objectID": "ab-bg", "name": "ArtboardWithBg",
        "frame": {"x": 0, "y": 0, "width": 64, "height": 64},
        "hasBackgroundColor": true,
        "includeBackgroundColorInExport": true,
        "backgroundColor": wfp_blue,
        "style": {"_class": "style", "fills": white_fill},
        "layers": []
    }, {
        "_class": "artboard", "do_objectID": "ab-nobg", "name": "ArtboardNoBg",
        "frame": {"x": 80, "y": 0, "width": 64, "height": 64},
        "hasBackgroundColor": false,
        "includeBackgroundColorInExport": false,
        "backgroundColor": wfp_blue,
        "style": {"_class": "style", "fills": red_fill},
        "layers": []
    }, {
        "_class": "symbolMaster", "do_objectID": "sm-bg", "symbolID": "sym-bg", "name": "SymbolWithBg",
        "frame": {"x": 160, "y": 0, "width": 64, "height": 64},
        "hasBackgroundColor": true,
        "includeBackgroundColorInExport": true,
        "backgroundColor": wfp_blue,
        "style": {"_class": "style", "fills": red_fill},
        "layers": []
    }, {
        "_class": "symbolMaster", "do_objectID": "sm-nobg", "symbolID": "sym-nobg", "name": "SymbolNoBg",
        "frame": {"x": 240, "y": 0, "width": 64, "height": 64},
        "hasBackgroundColor": false,
        "includeBackgroundColorInExport": false,
        "backgroundColor": wfp_blue,
        "style": {"_class": "style", "fills": red_fill},
        "layers": []
    }]);
    let base =
        crate::sketch::archive::read(&gap_test_files(page, json!({"_class": "document"}))).unwrap();
    for (app, version, format, legacy) in [
        ("com.bohemiancoding.sketch3", Some("48.2"), 97, true),
        ("com.bohemiancoding.sketch3", Some("93"), 144, true),
        ("com.bohemiancoding.sketch3", Some("2025.1"), 168, false),
        ("com.futureox.design-kernel", Some("1.0"), 144, false),
    ] {
        let mut files = base.clone();
        files.insert(
            "meta.json".into(),
            serde_json::to_vec(&json!({
                "app": app, "version": format, "appVersion": version,
            }))
            .unwrap(),
        );
        let bytes = write_zip(&files.clone().into_iter().collect::<Vec<_>>()).unwrap();
        let imported = import_sketch_report(&bytes).unwrap().document;
        let native = crate::sketch::Document::from_sketch(&bytes).unwrap();
        let session = crate::sketch::Session::new(native, "legacy-fills".into(), 1).unwrap();
        let preview = crate::sketch::preview::display_snapshot(&session, "page-p").unwrap();
        let is_wfp_blue = |color: &str| {
            let lower = color.to_ascii_lowercase();
            lower == "#0a6eb4"
                || (lower.starts_with("color(srgb 0.0392")
                    && lower.contains("0.4313")
                    && lower.contains("0.7058"))
        };
        let check = |doc: &Document, label: &str| {
            let ab_bg = &doc.nodes["ab-bg"];
            let ab_nobg = &doc.nodes["ab-nobg"];
            let sm_bg = &doc.nodes["sm-bg"];
            let sm_nobg = &doc.nodes["sm-nobg"];
            if legacy {
                assert_eq!(ab_bg.fills.len(), 1, "{label} {app} {version:?} ab-bg");
                assert!(
                    is_wfp_blue(&ab_bg.fills[0].color),
                    "{label} {app} {version:?} ab-bg color: {}",
                    ab_bg.fills[0].color
                );
                assert!(
                    ab_nobg.fills.is_empty(),
                    "{label} {app} {version:?} ab-nobg"
                );
                assert_eq!(sm_bg.fills.len(), 1, "{label} {app} {version:?} sm-bg");
                assert!(
                    is_wfp_blue(&sm_bg.fills[0].color),
                    "{label} {app} {version:?} sm-bg color: {}",
                    sm_bg.fills[0].color
                );
                assert!(
                    sm_nobg.fills.is_empty(),
                    "{label} {app} {version:?} sm-nobg"
                );
            } else {
                assert_eq!(
                    ab_bg.fills.len(),
                    2,
                    "{label} {app} {version:?} modern ab-bg keeps style.fills"
                );
                assert_eq!(
                    ab_nobg.fills.len(),
                    1,
                    "{label} {app} {version:?} modern ab-nobg keeps style.fills"
                );
                assert_eq!(
                    sm_bg.fills.len(),
                    2,
                    "{label} {app} {version:?} modern sm-bg keeps style.fills"
                );
                assert_eq!(
                    sm_nobg.fills.len(),
                    1,
                    "{label} {app} {version:?} modern sm-nobg keeps style.fills"
                );
            }
        };
        check(&imported, "import");
        check(&preview.document, "preview");
        #[cfg(not(target_arch = "wasm32"))]
        check(
            &import_sketch_source_window(&files).unwrap().document,
            "source_window",
        );
    }
}

#[test]
fn wfp_favicons_legacy_artboards_preserve_blue_background_over_unused_style_fills() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch");
    let bytes = std::fs::read(&fixture).expect("read WFP Favicons.sketch");
    let imported = import_sketch_report(&bytes).unwrap().document;
    let board = imported
        .nodes
        .values()
        .find(|node| node.kind == "frame" && node.name == "192x192")
        .expect("192x192 artboard");
    assert_eq!(
        board.fills.len(),
        1,
        "unused legacy white style.fills must not sit on top of backgroundColor"
    );
    assert_eq!(board.fills[0].color.to_ascii_lowercase(), "#0a6eb4");

    let mut engine = crate::Engine::default();
    engine
        .load_font(include_bytes!(
            "../../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .expect("load bundled font");
    engine
        .load_document(&serde_json::to_string(&imported).unwrap())
        .expect("load WFP Favicons document");
    let png = engine
        .render_region_png(&crate::export::RegionRequest {
            page_id: imported.pages[0].id.clone(),
            bounds: crate::export::ExportBounds {
                x: board.transform.0[4],
                y: board.transform.0[5],
                width: board.width,
                height: board.height,
            },
            scale: 1.0,
            node_ids: Some(vec![board.id.clone()]),
            raster_profile: None,
            color_output: None,
        })
        .expect("render 192x192 artboard");
    let img = image::load_from_memory(&png)
        .expect("decode png")
        .to_rgba8();
    assert_eq!(
        img.get_pixel(0, 0).0,
        [10, 110, 180, 255],
        "artboard corner must render WFP blue, not white"
    );
}

#[test]
fn positive_scale_tiff_is_executable_while_eps_and_zero_scale_stay_preserved() {
    let encoded = gap_test_files(
        json!([{
            "_class": "rectangle",
            "do_objectID": "n1",
            "name": "R",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 90},
            "exportOptions": {"_class": "exportOptions", "exportFormats": [
                {"_class": "exportFormat", "fileFormat": "tiff", "scale": 2, "name": "@2x", "namingScheme": 1},
                {"_class": "exportFormat", "fileFormat": "heic", "scale": 1, "name": ""},
                {"_class": "exportFormat", "fileFormat": "eps", "scale": 1, "name": ""},
                {"_class": "exportFormat", "fileFormat": "tiff", "scale": 0, "name": "", "absoluteSize": 100, "visibleScaleType": 1},
                {"_class": "exportFormat", "fileFormat": "png", "scale": 1, "name": ""}
            ]}
        }]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    let formats: Vec<_> = node
        .export_settings
        .iter()
        .map(|setting| {
            (
                setting.format.as_str(),
                setting.scale,
                setting.suffix.as_str(),
            )
        })
        .collect();
    assert_eq!(
        formats,
        vec![
            ("tiff", 2., "@2x"),
            ("heic", 1., ""),
            ("eps", 1., ""),
            ("tiff", 0., ""),
            ("png", 1., "")
        ]
    );
    let lossy = import_lossy_of(node);
    let preserved = lossy
        .iter()
        .filter(|note| note.as_str() == "export-setting-preserved-without-local-render-support")
        .count();
    assert_eq!(
        preserved, 1,
        "EPS only. Scale zero with 100w is executable, got {lossy:?}"
    );
    for (size, kind) in [(0., 1), (12.5, 2), (100., 0)] {
        let bytes = gap_test_files(
            json!([{
                "_class":"rectangle","do_objectID":"n1","frame":{"width":120,"height":90},
                "exportOptions":{"exportFormats":[{"fileFormat":"tiff","scale":0,
                    "absoluteSize":size,"visibleScaleType":kind}]}
            }]),
            json!({}),
        );
        let invalid = import_sketch(&bytes).unwrap();
        assert_eq!(invalid.nodes["n1"].export_settings[0].scale, 0.);
        assert!(
            import_lossy_of(&invalid.nodes["n1"])
                .iter()
                .any(|note| note == "export-setting-preserved-without-local-render-support")
        );
    }
    let again = import_sketch(&export_sketch(&back).unwrap()).unwrap();
    let round_trip: Vec<_> = again.nodes["n1"]
        .export_settings
        .iter()
        .map(|setting| (setting.format.as_str(), setting.scale))
        .collect();
    assert_eq!(
        round_trip,
        vec![
            ("tiff", 2.),
            ("heic", 1.),
            ("eps", 1.),
            ("tiff", 0.),
            ("png", 1.)
        ]
    );
    let fields = again.nodes["n1"]
        .bindings
        .get("sketchExportFormatFields")
        .cloned()
        .unwrap_or_default();
    assert!(fields.contains("namingScheme"), "{fields}");
    assert!(fields.contains("absoluteSize"), "{fields}");
}

/// Import-side degradation ledger for the gap-closure tests (the
/// pre-existing `lossy_of` reads the export ledger).
fn import_lossy_of(node: &crate::scene::Node) -> Vec<String> {
    node.bindings
        .get("sketchImportLossy")
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default()
}

fn first_exported_page(re_files: &BTreeMap<String, Vec<u8>>) -> Value {
    let name = re_files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .map(|n| &re_files[n])
        .expect("exported page entry");
    serde_json::from_slice(name).unwrap()
}

#[test]
fn pattern_fills_map_fit_and_tile_and_round_trip() {
    let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
    let files = BTreeMap::from([
        (
            "meta.json".to_owned(),
            br#"{"version":136}"#.to_vec(),
        ),
        (
            "document.json".to_owned(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        ("images/abc".to_owned(), png.to_vec()),
        (
            "pages/p.json".to_owned(),
            serde_json::to_vec(&json!({
                "_class": "page", "name": "P",
                "layers": [
                    {"_class": "shapePath", "do_objectID": "n1", "frame": {"x":0,"y":0,"width":40,"height":20},
                     "points": [{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
                     "isClosed": true,
                     "style": {"fills": [
                        {"isEnabled": true, "fillType": 0, "image": {"_ref": "abc"},
                         "patternFillType": 1, "patternTileScale": 1.},
                        {"isEnabled": true, "fillType": 0, "image": {"_ref": "abc"},
                         "patternFillType": 2, "patternTileScale": 1.},
                        {"isEnabled": true, "fillType": 0, "image": {"_ref": "abc"},
                         "patternFillType": 3, "patternTileScale": 1.},
                        {"isEnabled": true, "fillType": 0, "image": {"_ref": "abc"},
                         "patternFillType": 0, "patternTileScale": 2.5}
                     ]}}
                ]
            }))
            .unwrap(),
        ),
    ]);
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    assert_eq!(node.fills.len(), 4);
    assert_eq!(node.fills[0].fit, "cover");
    assert_eq!(node.fills[1].fit, "stretch");
    assert_eq!(node.fills[2].fit, "contain");
    let tile = node.fills[3].tile.as_ref().expect("tile mode mapped");
    assert_eq!(tile.mode, crate::pattern_fill::GRID);
    // This intentionally malformed PNG has no usable extent. Its scale
    // still survives with a diagnostic instead of guessing dimensions.
    let scale = node
        .bindings
        .get("sketchSourcePatternScale")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .expect("tile scale retained");
    assert_eq!(scale["fills-3"], json!(2.5));
    assert!(
        import_lossy_of(node)
            .iter()
            .any(|n| n.contains("pattern-tile-scale"))
    );
    // Pattern tiling gated the document onto schema 14.
    assert!(back.schema_version >= 14);

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    let fills = &page["layers"][0]["style"]["fills"];
    assert_eq!(fills[0]["patternFillType"], json!(1));
    assert_eq!(fills[1]["patternFillType"], json!(2));
    assert_eq!(fills[2]["patternFillType"], json!(3));
    assert_eq!(fills[3]["patternFillType"], json!(0));
    assert_eq!(fills[3]["patternTileScale"], json!(2.5));
}

#[test]
fn sketch_pattern_scale_changes_pixels_and_edited_period_round_trips() {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 4, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let row = [
            255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
        ];
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&row.repeat(2))
            .unwrap();
    }
    let encoded = gap_test_files(
        json!([{
            "_class":"rectangle", "do_objectID":"pattern", "frame":{"x":0,"y":0,"width":48,"height":24},
            "style":{"fills":[{"isEnabled":true,"fillType":4,"image":{"_ref":"checker"},
                "patternFillType":0,"patternTileScale":2.5}]}
        }]),
        json!({"colorSpace":1}),
    );
    let mut files = read_zip(&encoded).unwrap();
    files.insert("images/checker".into(), png);
    let mut doc = import_sketch_report(&write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap())
        .unwrap()
        .document;
    let imported_tile = doc.nodes["pattern"].fills[0].tile.as_ref().unwrap();
    assert_eq!(imported_tile.size, [4., 2.]);
    assert_eq!(imported_tile.scale, 2.5);
    assert_eq!(imported_tile.resolve([4., 2.]), [10., 5.]);
    assert!(
        !doc.nodes["pattern"]
            .bindings
            .contains_key("sketchSourcePatternScale")
    );
    assert!(
        !import_lossy_of(&doc.nodes["pattern"])
            .iter()
            .any(|n| n.contains("pattern-tile-scale"))
    );
    let render = |doc: &Document| {
        let mut engine = crate::Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        let options = engine
            .parse_options(json!({"pageId":doc.pages[0].id,"width":48,"height":24,
            "view":{"x":0,"y":0,"zoom":1}}))
            .unwrap();
        engine.render(&options).unwrap()
    };
    let before = render(&doc);
    let mut native = doc.clone();
    native.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .scale = 1.;
    assert_ne!(
        before,
        render(&native),
        "source scale must affect rendered pixels"
    );
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    assert_eq!(
        page["layers"][0]["style"]["fills"][0]["patternTileScale"],
        2.5
    );
    assert_eq!(
        before,
        render(&import_sketch_report(&exported).unwrap().document)
    );

    // The Inspector edits this existing size slot. Export must use the
    // edited value instead of replaying the original source scale.
    doc.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .size = [16., 8.];
    doc.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .scale = 1.;
    let edited = render(&doc);
    assert_ne!(before, edited);
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    assert_eq!(
        page["layers"][0]["style"]["fills"][0]["patternTileScale"],
        4.
    );
    assert_eq!(
        edited,
        render(&import_sketch_report(&exported).unwrap().document)
    );
}

#[test]
fn sketch_tile_cells_ceil_to_native_whole_pixels_and_round_trip() {
    // Native Sketch rasterizes a tiled image into a whole-pixel pattern cell:
    // ceil(16 * 0.25) x ceil(9 * 0.25) = 4x3, anchored at the fill origin.
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 16, 9);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let row: Vec<u8> = (0..16)
            .flat_map(|x| {
                if x % 2 == 0 {
                    [255u8, 0, 0, 255]
                } else {
                    [0u8, 0, 255, 255]
                }
            })
            .collect();
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&row.repeat(9))
            .unwrap();
    }
    let encoded = gap_test_files(
        json!([{
            "_class":"rectangle", "do_objectID":"pattern", "frame":{"x":0,"y":0,"width":32,"height":24},
            "style":{"fills":[{"isEnabled":true,"fillType":4,"image":{"_ref":"checker"},
                "patternFillType":0,"patternTileScale":0.25}]}
        }]),
        json!({}),
    );
    let mut files = read_zip(&encoded).unwrap();
    files.insert("images/checker".into(), png);
    let doc = import_sketch_report(&write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap())
        .unwrap()
        .document;
    let node = &doc.nodes["pattern"];
    let tile = node.fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.size, [16., 12.]);
    assert_eq!(tile.scale, 0.25);
    assert_eq!(tile.resolve([16., 9.]), [4., 3.]);
    assert!(
        !import_lossy_of(node)
            .iter()
            .any(|n| n.contains("pattern-tile-scale"))
    );
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    assert_eq!(
        page["layers"][0]["style"]["fills"][0]["patternTileScale"],
        0.25
    );
    let reopened = import_sketch_report(&exported).unwrap().document;
    let reopened_tile = reopened.nodes["pattern"].fills[0].tile.as_ref().unwrap();
    assert_eq!(reopened_tile.size, [16., 12.]);
    assert_eq!(reopened_tile.scale, 0.25);
    assert_eq!(reopened_tile.resolve([16., 9.]), [4., 3.]);

    // Asset replacement must not resurrect the old 0.25 scale.
    let mut larger = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut larger, 32, 18);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[255; 32 * 18 * 4])
            .unwrap();
    }
    let mut replaced = doc.clone();
    use base64::Engine as _;
    let data = base64::engine::general_purpose::STANDARD.encode(larger);
    replaced.nodes.get_mut("pattern").unwrap().fills[0].image =
        Some(format!("data:image/png;base64,{data}").into());
    let exported = export_sketch(&replaced).unwrap();
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["pattern"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .resolve([32., 18.]),
        [4., 3.]
    );

    // An edited cell keeps the derived scale instead of replaying a stale one.
    let mut edited = doc.clone();
    edited.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .size = [8., 5.];
    edited.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .scale = 1.;
    let exported = export_sketch(&edited).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    let scale = page["layers"][0]["style"]["fills"][0]["patternTileScale"]
        .as_f64()
        .unwrap();
    assert!(scale > 0.44 && scale < 0.5, "derived ceil scale {scale}");
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["pattern"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .resolve([16., 9.]),
        [8., 5.]
    );
}

#[test]
fn sketch_bitmap_metadata_binding_and_new_crop_export_as_bitmap() {
    let image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20, "id": "doc", "name": "Doc",
        "pages": [{"id": "p", "name": "Page", "children": ["b1", "b2"], "background": "#ffffff"}],
        "nodes": {
            "b1": {"id": "b1", "kind": "rectangle", "name": "Imported", "width": 10., "height": 10.,
                "fills": [{"kind": "image", "color": "#000000", "image": image, "fit": "stretch"}]},
            "b2": {"id": "b2", "kind": "rectangle", "name": "Cropped", "width": 10., "height": 10.,
                "transform": [1., 0., 0., 1., 20., 0.],
                "fills": [{"kind": "image", "color": "#000000", "image": image, "fit": "cover",
                    "transform": [2., 0., 0., 2., -0.5, -0.5]}]}
        },
        "designSystem": {"sketchContainers": {"nodeMetadata": {
            "b1": {"bindings": {"sketchSourceBitmap": "true"}}
        }}}
    }))
    .unwrap();
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    let layers = page["layers"].as_array().unwrap();
    assert_eq!(layers[0]["_class"], json!("bitmap"));
    assert_eq!(layers[1]["_class"], json!("bitmap"));
    assert_eq!(
        layers[1]["clippingMask"],
        json!("{{0.25, 0.25}, {0.5, 0.5}}")
    );
}

#[test]
fn sketch_bitmap_alpha_dpi_and_style_corners_round_trip() {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[255; 16])
            .unwrap();
    }
    let encoded = gap_test_files(
        json!([{
            "_class": "bitmap", "do_objectID": "b1", "name": "Tinted", "fillReplacesImage": true,
            "intendedDPI": 144, "frame": {"x": 0, "y": 0, "width": 10, "height": 10},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "tex"},
            "style": {"corners": {"_class": "MSImmutableStyleCorners", "radii": [4, 4, 4, 4], "style": 0, "smoothing": 0}}
        }]),
        json!({}),
    );
    let mut files = read_zip(&encoded).unwrap();
    files.insert("images/tex".into(), png);
    let doc = import_sketch_report(&write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap())
        .unwrap()
        .document;
    let node = &doc.nodes["b1"];
    assert_eq!(node.radii, [4., 4., 4., 4.]);
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    let layer = &page["layers"][0];
    assert_eq!(layer["_class"], json!("bitmap"));
    assert_eq!(layer["fillReplacesImage"], json!(true));
    assert_eq!(layer["intendedDPI"], json!(144));
    assert_eq!(layer["style"]["corners"]["radii"], json!([4, 4, 4, 4]));
}

#[test]
fn sketch_imported_tile_scale_drives_inspector_and_export() {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 10, 10);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let row: Vec<u8> = (0..10)
            .flat_map(|x| {
                if x % 2 == 0 {
                    [255u8, 0, 0, 255]
                } else {
                    [0u8, 0, 255, 255]
                }
            })
            .collect();
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&row.repeat(10))
            .unwrap();
    }
    let encoded = gap_test_files(
        json!([{
            "_class":"rectangle", "do_objectID":"pattern", "frame":{"x":0,"y":0,"width":40,"height":40},
            "style":{"fills":[{"isEnabled":true,"fillType":4,"image":{"_ref":"checker"},
                "patternFillType":0,"patternTileScale":0.5}]}
        }]),
        json!({}),
    );
    let mut files = read_zip(&encoded).unwrap();
    files.insert("images/checker".into(), png);
    let mut doc = import_sketch_report(&write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap())
        .unwrap()
        .document;
    let tile = doc.nodes["pattern"].fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.scale, 0.5);
    assert_eq!(tile.size, [10., 10.]);
    assert_eq!(tile.resolve([10., 10.]), [5., 5.]);

    // The Inspector scale % writes tile.scale; 50% -> 200% must change both
    // rendered period and exported patternTileScale.
    doc.nodes.get_mut("pattern").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .scale = 2.;
    let tile = doc.nodes["pattern"].fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.resolve([10., 10.]), [20., 20.]);
    let exported = export_sketch(&doc).unwrap();
    let page = first_exported_page(&read_zip(&exported).unwrap());
    assert_eq!(
        page["layers"][0]["style"]["fills"][0]["patternTileScale"],
        2.
    );
    let reopened = import_sketch_report(&exported).unwrap().document;
    let reopened_tile = reopened.nodes["pattern"].fills[0].tile.as_ref().unwrap();
    assert_eq!(reopened_tile.scale, 2.);
    assert_eq!(reopened_tile.resolve([10., 10.]), [20., 20.]);
}

#[test]
fn fig_native_tile_scale_survives_sketch_export() {
    // FIG import maps `scale` onto a native (`size: [0,0]`) grid tile. The
    // sentinel must not collapse that scale to 1 (issues #3751).
    let image = "data:image/png;base64,iVBORw0KGgo=";
    let paint: Paint = serde_json::from_value(json!({
        "id": "p", "kind": "image", "color": "#000000", "image": image,
        "tile": {
            "mode": "grid", "size": [0., 0.], "scale": 2.,
            "offset": [0., 0.], "alignment": ["start", "start"]
        }
    }))
    .unwrap();
    assert_eq!(
        super::sketch_pattern_scale(&paint, Some([8., 4.])),
        Some(2.),
        "native-size sentinel lost the 200% scale"
    );
    let mut half = paint.clone();
    half.tile.as_mut().unwrap().scale = 0.5;
    assert_eq!(
        super::sketch_pattern_scale(&half, Some([8., 4.])),
        Some(0.5),
        "native-size sentinel lost the 50% scale"
    );
}

#[test]
fn explicit_whole_pixel_tile_round_trips_through_ceil_scale() {
    // A 7x21 source with an explicit 9x27 cell yields the uniform ratio 9/7,
    // but ceil(21 * 9/7) drifts to 28 on Sketch re-import (issue #3752).
    // The exported scale must land inside the shared ceil interval.
    let image = "data:image/png;base64,iVBORw0KGgo=";
    let paint: Paint = serde_json::from_value(json!({
        "id": "p", "kind": "image", "color": "#000000", "image": image,
        "tile": {
            "mode": "grid", "size": [9., 27.], "scale": 1.,
            "offset": [0., 0.], "alignment": ["start", "start"]
        }
    }))
    .unwrap();
    let scale =
        super::sketch_pattern_scale(&paint, Some([7., 21.])).expect("expressible whole-pixel tile");
    let cell = [7. * scale, 21. * scale].map(f64::ceil);
    assert_eq!(cell, [9., 27.], "scale {scale} drifted to {cell:?}");
}

#[test]
fn old_fd_noise_receipts_do_not_duplicate_or_resurrect_supported_paints() {
    let raw = json!({"_class":"fill","isEnabled":true,"fillType":0,"noiseIndex":3,"noiseIntensity":0.5,
        "color":{"red":0.2,"green":0.4,"blue":0.7,"alpha":0.5}});
    for deleted in [false, true] {
        let mut doc = sample_document();
        let node = doc.nodes.get_mut("n1").unwrap();
        node.bindings.insert(
            "sketchSourceNoiseFills".into(),
            json!({"fills-0":raw}).to_string(),
        );
        if deleted {
            node.fills.clear();
        } else {
            node.fills[0].color = "#ef3344".into();
        }
        let files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
        let page = first_exported_page(&files);
        let fills = page["layers"][0]["style"]["fills"].as_array().unwrap();
        assert_eq!(fills.len(), usize::from(!deleted));
        if !deleted {
            assert_eq!(fills[0]["noiseIndex"], 3);
            assert_eq!(fills[0]["noiseIntensity"], 0.5);
        }
    }
}

#[test]
fn inactive_noise_metadata_does_not_duplicate_an_admitted_fill() {
    let source = gap_test_files(
        json!([{"_class":"shapePath","do_objectID":"n1","frame":{"x":0,"y":0,"width":10,"height":10},"isClosed":true,
        "points":[{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
        "style":{"fills":[{"_class":"fill","isEnabled":true,"fillType":0,"noiseIndex":3,"noiseIntensity":0.5,
            "color":{"red":0.2,"green":0.4,"blue":0.7,"alpha":0.5}}]}}]),
        json!({}),
    );
    let doc = import_sketch(&source).unwrap();
    let node = &doc.nodes["n1"];
    assert_eq!(node.fills.len(), 1);
    assert!(!node.bindings.contains_key("sketchSourceNoiseFills"));
    let files = read_zip(&export_sketch(&doc).unwrap()).unwrap();
    let page = first_exported_page(&files);
    let fills = page["layers"][0]["style"]["fills"].as_array().unwrap();
    assert_eq!(fills.len(), 1);
    assert_eq!(fills[0]["fillType"], 0);
    assert_eq!(fills[0]["noiseIndex"], 3);
    assert_eq!(fills[0]["noiseIntensity"], 0.5);
}

#[test]
fn noise_fills_and_color_controls_round_trip_instead_of_dropping() {
    let encoded = gap_test_files(
        json!([{"_class": "shapePath", "do_objectID": "n1",
        "frame": {"x":0,"y":0,"width":10,"height":10},
        "points": [{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
        "isClosed": true,
        "style": {
            "fills": [
                {"isEnabled": true, "fillType": 0, "color": {"red":1,"green":0,"blue":0,"alpha":1}},
                {"isEnabled": true, "fillType": 4, "noiseIndex": 3, "noiseIntensity": 0.5}
            ],
            "colorControls": {"_class": "colorControls", "isEnabled": true,
                              "brightness": 0.2, "contrast": 1.4, "hue": 0.1, "saturation": 0.8}
        }}]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    // The noise remains preserved; color controls now have executable
    // effect parameters as well as the original archive payload.
    assert_eq!(node.fills.len(), 1);
    let noise = node
        .bindings
        .get("sketchSourceNoiseFills")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .expect("noise fill retained");
    assert_eq!(noise["fills-1"]["noiseIndex"], json!(3));
    let controls = node
        .bindings
        .get("sketchSourceColorControls")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .expect("color controls retained");
    assert_eq!(controls["brightness"], json!(0.2));
    let lossy = import_lossy_of(node);
    assert!(lossy.iter().any(|n| n.contains("noise-fill-not-modeled")));
    assert!(
        !lossy
            .iter()
            .any(|n| n.contains("color-controls-not-modeled"))
    );
    assert!(
        node.effects
            .iter()
            .any(|e| e.kind == "color-controls" && e.visible)
    );

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    let style = &page["layers"][0]["style"];
    let fills = style["fills"].as_array().unwrap();
    assert_eq!(fills.len(), 2, "noise part returns in place");
    assert_eq!(fills[1]["noiseIndex"], json!(3));
    assert_eq!(style["colorControls"]["brightness"], json!(0.2));
    assert_eq!(style["colorControls"]["isEnabled"], json!(true));
}

#[test]
fn border_markers_map_both_directions_with_honest_approximations() {
    let encoded = gap_test_files(
        json!([{"_class": "shapePath", "do_objectID": "n1",
        "frame": {"x":0,"y":0,"width":30,"height":10},
        "points": [{"point":"{0,0}"},{"point":"{1,1}"}],
        "isClosed": false,
        "style": {
            "borders": [{"isEnabled": true, "fillType": 0, "thickness": 2,
                         "color": {"red":0,"green":0,"blue":0,"alpha":1}}],
            "borderOptions": {"lineCapStyle": 0, "lineJoinStyle": 0,
                              "startMarkerType": 1, "endMarkerType": 2}
        }}]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    let stroke = &node.strokes[0];
    assert_eq!(stroke.start_marker, crate::stroke::Marker::Arrow);
    assert_eq!(stroke.end_marker, crate::stroke::Marker::Triangle);
    // Open markers approximate to their filled kernel shapes and say so.
    assert!(import_lossy_of(node).is_empty(), "exact codes need no note");

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    let options = &page["layers"][0]["style"]["borderOptions"];
    assert_eq!(options["startMarkerType"], json!(1));
    assert_eq!(options["endMarkerType"], json!(2));

    // Open variants map to the nearest filled shape with a note and round-trip their native code.
    let encoded = gap_test_files(
        json!([{"_class": "shapePath", "do_objectID": "n1",
        "frame": {"x":0,"y":0,"width":30,"height":10},
        "points": [{"point":"{0,0}"},{"point":"{1,1}"}],
        "isClosed": false,
        "style": {
            "borders": [{"isEnabled": true, "fillType": 0, "thickness": 2,
                         "color": {"red":0,"green":0,"blue":0,"alpha":1}}],
            "borderOptions": {"startMarkerType": 4, "endMarkerType": 0}
        }}]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    assert_eq!(
        node.strokes[0].start_marker,
        crate::stroke::Marker::OpenCircle
    );
    assert!(import_lossy_of(node).is_empty());
    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    assert_eq!(
        page["layers"][0]["style"]["borderOptions"]["startMarkerType"],
        json!(4)
    );
}

#[test]
fn per_run_text_transform_maps_to_authored_text_case() {
    let encoded = gap_test_files(
        json!([{"_class": "text", "do_objectID": "n1",
        "frame": {"x":0,"y":0,"width":120,"height":20},
        "textBehaviour": 0,
        "attributedString": {"string": "Big small",
            "attributes": [
                {"location": 0, "length": 3,
                 "attributes": {"MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "A", "size": 12}},
                                "MSAttributedStringTextTransformAttribute": 1}},
                {"location": 3, "length": 6,
                 "attributes": {"MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "A", "size": 12}},
                                "MSAttributedStringTextTransformAttribute": 2}}
            ]}}]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let node = &back.nodes["n1"];
    assert_eq!(
        node.text_runs[0].text_case,
        Some(crate::font::TextCase::Upper)
    );
    assert_eq!(
        node.text_runs[1].text_case,
        Some(crate::font::TextCase::Lower)
    );
    assert!(
        !import_lossy_of(node)
            .iter()
            .any(|n| n.contains("transform"))
    );

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    let attrs = &page["layers"][0]["attributedString"]["attributes"];
    assert_eq!(
        attrs[0]["attributes"]["MSAttributedStringTextTransformAttribute"],
        json!(1)
    );
    assert_eq!(
        attrs[1]["attributes"]["MSAttributedStringTextTransformAttribute"],
        json!(2)
    );
}

#[test]
fn sketch_2026_stack_item_alignment_and_size_bounds_round_trip() {
    let frame = json!({"_class":"group","groupBehavior":1,"do_objectID":"stack",
    "frame":{"width":320,"height":80},"topPadding":8,"rightPadding":8,"bottomPadding":8,"leftPadding":8,
    "groupLayout":{"_class":"MSImmutableFlexGroupLayout","flexDirection":0,"allGuttersGap":8},
    "layers":[
        {"_class":"rectangle","do_objectID":"child","frame":{"width":80,"height":40},
         "horizontalSizing":0,
         "minSize":{"width":80.0},"maxSize":{"width":240.0},
         "flexItem":{"_class":"MSImmutableFlexItem","alignSelf":1,"ignoreLayout":false,"preserveSpaceWhenHidden":false}}
    ]});
    let files = BTreeMap::from([
        ("meta.json".into(), br#"{"version":196}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({"_class":"page","layers":[frame]})).unwrap(),
        ),
    ]);
    let doc = import_sketch(&write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap()).unwrap();
    let sizing = doc.nodes["child"]
        .sizing
        .as_ref()
        .expect("stack child sizing");
    assert_eq!(sizing.align_self, Some(crate::layout::Align::Center));
    assert!((sizing.min_width - 80.).abs() < 1e-9);
    assert!((sizing.max_width - 240.).abs() < 1e-9);

    let bytes = export_sketch(&doc).unwrap();
    let exported: Value = serde_json::from_slice(
        read_zip(&bytes)
            .unwrap()
            .iter()
            .find(|(k, _)| k.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let child = &exported["layers"][0]["layers"][0];
    assert_eq!(child["flexItem"]["alignSelf"], json!(1));
    assert_eq!(child["minSize"], json!("{80, 0}"));
    assert_eq!(child["maxSize"], json!("{240, 0}"));

    let back = import_sketch(&bytes).unwrap();
    let sizing = back.nodes["child"]
        .sizing
        .as_ref()
        .expect("reimported sizing");
    assert_eq!(sizing.align_self, Some(crate::layout::Align::Center));
    assert!((sizing.min_width - 80.).abs() < 1e-9);
    assert!((sizing.max_width - 240.).abs() < 1e-9);
}

#[test]
fn modern_layout_fields_and_inferred_groups_round_trip() {
    let encoded = gap_test_files(
        json!([
            {"_class": "group", "do_objectID": "g1",
             "frame": {"x":0,"y":0,"width":100,"height":100},
             "groupLayout": {"_class": "MSImmutableInferredGroupLayout", "axis": 1, "layoutAnchor": 0},
             "layers": [
                {"_class": "shapePath", "do_objectID": "n1",
                 "frame": {"x":0,"y":0,"width":30,"height":10},
                 "__horizontalPins": 5, "__horizontalSizing": 1,
                 "_flexItem": {"_class": "MSImmutableFlexItem", "flexGrow": 1.5},
                 "points": [{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
                 "isClosed": true}
             ]}
        ]),
        json!({}),
    );
    let back = import_sketch(&encoded).unwrap();
    let group = &back.nodes["g1"];
    let inferred = group
        .bindings
        .get("sketchInferredGroupLayout")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .expect("inferred payload retained");
    assert_eq!(inferred["_class"], json!("MSImmutableInferredGroupLayout"));
    assert_eq!(inferred["axis"], json!(1));
    assert!(group.layout.is_none(), "static frames, no stack");
    assert!(
        !import_lossy_of(group)
            .iter()
            .any(|n| n.contains("inferred-group-layout")),
        "modeled Smart Layout is not lossy"
    );
    assert!(
        group
            .bindings
            .contains_key(crate::sketch_smart_layout::MODEL_BINDING)
    );
    let child = &back.nodes["n1"];
    let modern = child
        .bindings
        .get("sketchModernLayout")
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .expect("modern fields retained");
    // Original ivar spellings survive for exact round-trip.
    assert_eq!(modern["__horizontalPins"], json!(5));
    assert_eq!(modern["__horizontalSizing"], json!(1));
    assert_eq!(modern["_flexItem"]["flexGrow"], json!(1.5));
    assert!(
        import_lossy_of(child)
            .iter()
            .any(|n| n.contains("modern-layout-untranslated"))
    );

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let page = first_exported_page(&re_files);
    let group = &page["layers"][0];
    assert_eq!(
        group["groupLayout"]["_class"],
        json!("MSImmutableInferredGroupLayout")
    );
    assert_eq!(group["groupLayout"]["axis"], json!(1));
    let child = &group["layers"][0];
    assert_eq!(child["__horizontalPins"], json!(5));
    assert_eq!(child["__horizontalSizing"], json!(1));
    assert_eq!(child["_flexItem"]["flexGrow"], json!(1.5));
}

/// Local real-corpus gate (skipped by default): point
/// CORPUS_SKETCH at a native .sketch file (e.g. the 111/117 reference
/// archives) to verify the 2026-10-26 gap-closure slots import, export
/// and re-import with stable counts.
#[test]
#[ignore = "set CORPUS_SKETCH=/path/to/file.sketch to run"]
fn real_corpus_gap_slots_round_trip_stably() {
    let path = std::env::var("CORPUS_SKETCH").expect("CORPUS_SKETCH");
    let bytes = std::fs::read(&path).expect("corpus file readable");
    let profile = |doc: &Document| {
        serde_json::json!({
            "pages": doc.pages.len(),
            "guidePages": doc.pages.iter().filter(|p| !p.guides.is_empty()).count(),
            "guides": doc.pages.iter().map(|p| p.guides.len()).sum::<usize>(),
            "tileFills": doc.nodes.values().filter(|n| n.fills.iter().any(|f| f.tile.is_some())).count(),
            "markers": doc.nodes.values().filter(|n| n.strokes.iter().any(|s| !s.start_marker.is_none() || !s.end_marker.is_none())).count(),
            "caseRuns": doc.nodes.values().map(|n| n.text_runs.iter().filter(|r| r.text_case.is_some()).count()).sum::<usize>(),
            "modernLayout": doc.nodes.values().filter(|n| n.bindings.contains_key("sketchModernLayout")).count(),
            "inferred": doc.nodes.values().filter(|n| n.bindings.contains_key("sketchInferredGroupLayout")).count(),
            "noiseFills": doc.nodes.values().filter(|n| n.bindings.contains_key("sketchSourceNoiseFills")).count(),
            "colorControls": doc.nodes.values().filter(|n| n.bindings.contains_key("sketchSourceColorControls")).count(),
            "patternScale": doc.nodes.values().filter(|n| n.bindings.contains_key("sketchSourcePatternScale")).count(),
            "assets": doc.design_system.as_ref().is_some_and(|d| d.sketch_containers.contains_key("assets")),
            "rulerData": doc.design_system.as_ref().is_some_and(|d| d.sketch_containers.contains_key("rulerData")),
            "schema": doc.schema_version,
        })
    };
    let first = import_sketch(&bytes).expect("corpus import");
    let profile_first = profile(&first);
    let exported = export_sketch(&first).expect("corpus export");
    if let Ok(path) = std::env::var("CORPUS_DUMP") {
        std::fs::write(&path, &exported).expect("dump export");
    }
    {
        // Diagnostic: largest entries of the produced archive, so a
        // self-inflicted entry-limit miss is visible next to the counts.
        let mut sizes: Vec<(usize, String)> = read_zip(&exported)
            .expect("own export readable as zip")
            .iter()
            .map(|(name, data)| (data.len(), name.clone()))
            .collect();
        sizes.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
        println!("largest entries: {:?}", &sizes[..sizes.len().min(4)]);
    }
    let second = import_sketch(&exported).expect("re-import of own export");
    let profile_second = profile(&second);
    assert_eq!(
        profile_first, profile_second,
        "round-trip changed fidelity slots"
    );
    println!("corpus {path}");
    println!("{}", serde_json::to_string_pretty(&profile_first).unwrap());
}

#[test]
fn ruler_guides_and_assets_round_trip() {
    let encoded = gap_test_files(
        json!([{"_class": "shapePath", "do_objectID": "n1",
                "frame": {"x":0,"y":0,"width":10,"height":10},
                "points": [{"point":"{0,0}"},{"point":"{1,0}"},{"point":"{1,1}"},{"point":"{0,1}"}],
                "isClosed": true}]),
        json!({"assets": {"_class": "assetCollection", "colors": [],
                          "gradients": [], "images": [],
                          "colorAssets": [{"_class": "colorAsset", "name": "brand",
                                           "color": {"red":1,"green":0,"blue":0,"alpha":1}}]}}),
    );
    // Patch the page to carry ruler guides.
    let mut files: BTreeMap<String, Vec<u8>> = read_zip(&encoded).unwrap();
    let mut page: Value = serde_json::from_slice(&files["pages/p.json"]).unwrap();
    page["horizontalRulerData"] = json!({"_class": "rulerData", "noLabelsOnExport": false,
        "guides": [{"_class": "rulerGuide", "pos": 24.5, "color": {"red":1,"green":0,"blue":0,"alpha":1}}]});
    page["verticalRulerData"] = json!({"_class": "rulerData", "noLabelsOnExport": false,
        "guides": [{"_class": "rulerGuide", "pos": -3.0}]});
    files.insert("pages/p.json".into(), serde_json::to_vec(&page).unwrap());
    let encoded = write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap();

    let back = import_sketch(&encoded).unwrap();
    let guides = &back.pages[0].guides;
    assert_eq!(guides.len(), 2);
    assert_eq!(guides[0].axis, "x");
    assert_eq!(guides[0].position, 24.5);
    assert_eq!(guides[1].axis, "y");
    assert_eq!(guides[1].position, -3.0);
    assert!(back.schema_version >= 11, "guides gate schema 11");
    let containers = &back.design_system.as_ref().unwrap().sketch_containers;
    assert!(containers.contains_key("rulerData"));
    let assets = containers.get("assets").expect("assets retained");
    assert_eq!(assets["colorAssets"].as_array().unwrap().len(), 1);

    let re = export_sketch(&back).unwrap();
    let re_files = read_zip(&re).unwrap();
    let re_page = first_exported_page(&re_files);
    // Raw ruler payload is authoritative while guide counts match, so
    // even the guide color survives.
    assert_eq!(
        re_page["horizontalRulerData"]["guides"][0]["pos"],
        json!(24.5)
    );
    assert_eq!(
        re_page["horizontalRulerData"]["guides"][0]["color"]["red"].as_f64(),
        Some(1.0),
        "raw ruler payload preferred over modeled rebuild"
    );
    assert_eq!(
        re_page["verticalRulerData"]["guides"][0]["pos"],
        json!(-3.0)
    );
    let document: Value = serde_json::from_slice(&re_files["document.json"]).unwrap();
    assert_eq!(
        document["assets"]["colorAssets"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn sketch_2026_angular_gradient_layout_grids_and_export_options_roundtrip() {
    // 1) Sketch angular gradients ignore their archived ends and sweep around the
    //    layer centre. Importing from="{0.5, 0.5}", to="{1, 0.5}" keeps the
    //    identity square-layer transform, and export writes those canonical ends.
    let sketch_in = gap_test_files(
        json!([{
            "_class": "rectangle",
            "do_objectID": "r1",
            "name": "Ang",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
            "exportOptions": {
                "_class": "exportOptions",
                "includedLayerIds": ["11111111-1111-4111-8111-111111111111"],
                "layerOptions": 2,
                "shouldTrim": false,
                "exportFormats": []
            },
            "style": {
                "_class": "style",
                "fills": [{
                    "_class": "fill",
                    "isEnabled": true,
                    "fillType": 1,
                    "gradient": {
                        "_class": "gradient",
                        "gradientType": 2,
                        "from": "{0.5, 0.5}",
                        "to": "{1, 0.5}",
                        "elipseLength": 1,
                        "stops": [
                            {"_class": "gradientStop", "position": 0, "color": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}},
                            {"_class": "gradientStop", "position": 1, "color": {"_class": "color", "red": 0, "green": 0, "blue": 1, "alpha": 1}}
                        ]
                    }
                }]
            }
        }]),
        json!({}),
    );
    let imported = import_sketch(&sketch_in).unwrap();
    let r1 = &imported.nodes["r1"];
    let t = r1.fills[0].transform.expect("angular transform");
    let center = t.point(crate::math::Point::new(0.5, 0.5));
    let edge = t.point(crate::math::Point::new(1.0, 0.5));
    assert!(
        (center.x - 0.5).abs() < 1e-6 && (center.y - 0.5).abs() < 1e-6,
        "center={center:?}"
    );
    assert!(
        (edge.x - 1.0).abs() < 1e-6 && (edge.y - 0.5).abs() < 1e-6,
        "edge={edge:?}"
    );

    // 2) Authored artboard with plural `layout_grids`, `jpeg` + `pdf-vector` presets,
    //    preserved `layerOptions: 2`, and angular gradient must emit native Sketch fields.
    let mut doc = sample_document();
    doc.schema_version = 12;
    let board = doc.nodes.get_mut("n1").unwrap();
    board.width = 320.;
    board.height = 240.;
    board.layout_grid = None;
    board.layout_grids = vec![
        crate::scene::LayoutGrid {
            axis: "column".into(),
            count: 6,
            gutter: 12.,
            margin: 16.,
            color: "#ff0000".into(),
            visible: true,
            opacity: 0.1,
            alignment: None,
            section_size: None,
        },
        crate::scene::LayoutGrid {
            axis: "uniform".into(),
            count: 0,
            gutter: 0.,
            margin: 0.,
            color: "#0000ff".into(),
            visible: true,
            opacity: 0.1,
            alignment: Some("start".into()),
            section_size: Some(16.),
        },
    ]
    .into();
    board.export_settings = vec![
        crate::scene::ExportSetting {
            id: "e-jpg".into(),
            format: "jpeg".into(),
            scale: 2.,
            suffix: "@2x".into(),
            include_bounding_box: None,
        },
        crate::scene::ExportSetting {
            id: "e-pdf".into(),
            format: "pdf-vector".into(),
            scale: 1.,
            suffix: "".into(),
            include_bounding_box: None,
        },
    ]
    .into();
    board
        .bindings
        .insert("sketchExportLayerOptions".into(), "2".into());
    board.bindings.insert(
        "sketchExportIncludedLayerIds".into(),
        r#"["11111111-1111-4111-8111-111111111111"]"#.into(),
    );
    let mut ang = blank_paint("angular");
    ang.stops = vec![
        crate::scene::Stop {
            offset: 0.,
            color: "#ff0000".into(),
        },
        crate::scene::Stop {
            offset: 1.,
            color: "#0000ff".into(),
        },
    ];
    board.fills = vec![ang];

    let bytes = export_sketch(&doc).unwrap();
    let files = read_zip(&bytes).unwrap();
    let page = first_exported_page(&files);
    let layer = &page["layers"][0];
    assert_eq!(layer["style"]["fills"][0]["gradient"]["from"], "{0.5, 0.5}");
    assert_eq!(layer["style"]["fills"][0]["gradient"]["to"], "{1, 0.5}");
    assert_eq!(layer["layout"]["_class"], "layoutGrid");
    assert_eq!(layer["layout"]["numberOfColumns"], 6);
    assert_eq!(layer["grid"]["_class"], "simpleGrid");
    assert_eq!(layer["grid"]["gridSize"], 16.);
    assert_eq!(layer["exportOptions"]["layerOptions"], 2);
    assert_eq!(
        layer["exportOptions"]["includedLayerIds"],
        json!(["11111111-1111-4111-8111-111111111111"])
    );
    let formats: Vec<&str> = layer["exportOptions"]["exportFormats"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["fileFormat"].as_str().unwrap())
        .collect();
    assert_eq!(formats, vec!["jpg", "pdf"]);

    // Verify native import works even if userInfo is stripped (not relying on userInfo fallback).
    let mut stripped_files = files.clone();
    let mut stripped_page = page.clone();
    stripped_page["layers"][0]
        .as_object_mut()
        .unwrap()
        .remove("userInfo");
    let page_key = stripped_files
        .keys()
        .find(|k| k.starts_with("pages/"))
        .unwrap()
        .clone();
    stripped_files.insert(page_key, serde_json::to_vec(&stripped_page).unwrap());
    let stripped_zip = write_zip(&stripped_files.into_iter().collect::<Vec<_>>()).unwrap();
    let native_back = import_sketch(&stripped_zip).unwrap();
    let native_node = native_back.nodes.values().next().unwrap();
    assert_eq!(native_node.layout_grids.len(), 2);
}

#[test]
fn sketch_angular_gradient_ignores_endpoints_and_sweeps_from_layer_center() {
    let layer = json!({
        "_class": "rectangle", "do_objectID": "r1", "name": "Angular", "rotation": 90,
        "frame": {"x": 0, "y": 0, "width": 32, "height": 32},
        "style": {"fills": [{
            "isEnabled": true, "fillType": 1,
            "gradient": {
                "gradientType": 2, "from": "{1, 0}", "to": "{0, 1}", "elipseLength": 1,
                "stops": [
                    {"position": 0, "color": {"red": 1, "green": 0, "blue": 1, "alpha": 1}},
                    {"position": 0.25, "color": {"red": 0, "green": 1, "blue": 0, "alpha": 1}},
                    {"position": 0.5, "color": {"red": 0, "green": 0, "blue": 1, "alpha": 1}},
                    {"position": 0.75, "color": {"red": 1, "green": 1, "blue": 0, "alpha": 1}}
                ]
            }
        }]}
    });
    let doc = import_sketch_report(&gap_test_files(json!([layer]), json!({})))
        .unwrap()
        .document;
    let t = doc.nodes["r1"].fills[0]
        .transform
        .expect("angular paint transform");
    let center = t.point(crate::math::Point::new(0.5, 0.5));
    assert!(
        (center.x - 0.5).abs() < 1e-9 && (center.y - 0.5).abs() < 1e-9,
        "center={center:?}"
    );
    let ray = t.point(crate::math::Point::new(1., 0.5));
    assert!(
        (ray.x - 1.).abs() < 1e-9 && (ray.y - 0.5).abs() < 1e-9,
        "zero-angle ray={ray:?}"
    );
    let mut engine = crate::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options: crate::RenderOptions = serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": 32,
        "height": 32,
        "view": { "x": 0., "y": 0., "zoom": 1. },
        "transparent": true,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let rgba = engine.render(&options).unwrap();
    let pixel = |x: usize, y: usize| {
        let i = (y * 32 + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    };
    let top = pixel(16, 3);
    let right = pixel(28, 16);
    let bottom = pixel(16, 28);
    let left = pixel(3, 16);
    assert!(top[0] > 200 && top[2] > 200 && top[1] < 50, "top={top:?}");
    assert!(
        right[1] > 200 && right[0] < 50 && right[2] < 50,
        "right={right:?}"
    );
    assert!(
        bottom[2] > 200 && bottom[0] < 50 && bottom[1] < 50,
        "bottom={bottom:?}"
    );
    assert!(
        left[0] > 200 && left[1] > 200 && left[2] < 50,
        "left={left:?}"
    );
}

fn overlay_backdrop_position(
    apply: impl FnOnce(&mut crate::prototype::OverlayPosition),
) -> crate::prototype::OverlayPosition {
    let mut position = crate::prototype::OverlayPosition {
        origin: "manual".into(),
        x: Some(0.),
        y: Some(0.),
        padding: 0.,
        background: true,
        background_color: None,
        background_opacity: None,
        close_on_outside_click: None,
    };
    apply(&mut position);
    position
}

fn overlay_document(position: crate::prototype::OverlayPosition) -> Document {
    let mut doc = sample_document();
    // `sample_document` keeps a legacy page node for layout tests; authored
    // documents only list real layers under the page.
    doc.nodes.remove("p1");
    doc.schema_version = 39;
    doc.prototype = Some(crate::prototype::Prototype {
        start_node: Some("n1".into()),
        flows: None,
        interactions: BTreeMap::from([(
            "n2".to_string(),
            vec![crate::prototype::Interaction {
                trigger: "click".into(),
                actions: vec![crate::prototype::Action {
                    kind: "overlay".into(),
                    target: Some("n1".into()),
                    overlay_position: Some(position),
                    ..Default::default()
                }],
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
            }],
        )]),
    });
    doc
}

#[test]
fn sketch_roundtrip_restores_overlay_backdrop_schema_floor() {
    let variants = vec![
        (
            "background color",
            overlay_backdrop_position(|p| p.background_color = Some("#119933".into())),
        ),
        (
            "background opacity",
            overlay_backdrop_position(|p| p.background_opacity = Some(0.42)),
        ),
        (
            "close on outside click",
            overlay_backdrop_position(|p| p.close_on_outside_click = Some(true)),
        ),
        (
            "all backdrop settings",
            overlay_backdrop_position(|p| {
                p.background_color = Some("#119933".into());
                p.background_opacity = Some(0.42);
                p.close_on_outside_click = Some(true);
            }),
        ),
    ];
    for (label, position) in variants {
        let doc = overlay_document(position.clone());
        assert!(doc.validate().is_ok(), "{label}: {:?}", doc.validate());
        let bytes = export_sketch(&doc).unwrap();
        let back = import_sketch_report(&bytes)
            .unwrap_or_else(|e| panic!("{label}: exported archive must reopen: {e:?}"))
            .document;
        assert!(
            back.schema_version >= 39,
            "{label}: restored schema {}",
            back.schema_version
        );
        let restored = &back.prototype.as_ref().unwrap().interactions["n2"][0].actions[0];
        assert_eq!(
            restored.overlay_position.as_ref(),
            Some(&position),
            "{label}"
        );
    }
    // Plain overlay backgrounds carry no schema-39 backdrop payload and must
    // not inflate the restored document version.
    let plain = overlay_backdrop_position(|_| {});
    let back = import_sketch_report(&export_sketch(&overlay_document(plain.clone())).unwrap())
        .unwrap()
        .document;
    assert_eq!(
        back.prototype.as_ref().unwrap().interactions["n2"][0].actions[0]
            .overlay_position
            .as_ref(),
        Some(&plain)
    );
    assert!(
        back.schema_version < 39,
        "plain overlay reopened at schema {}",
        back.schema_version
    );
}

#[test]
fn sketch_flow_maintain_scroll_maps_effective_reset_priority() {
    for (preserve, reset, native) in [
        (Some(true), None, Some(true)),
        (Some(true), Some(false), Some(true)),
        (Some(true), Some(true), Some(false)),
        (Some(false), None, Some(false)),
        (None, Some(true), Some(false)),
        (None, Some(false), Some(false)),
        (None, None, None),
    ] {
        let mut doc = sample_document();
        doc.schema_version = 39;
        doc.prototype = Some(crate::prototype::Prototype {
            start_node: Some("n1".into()),
            flows: None,
            interactions: BTreeMap::from([(
                "n2".to_string(),
                vec![crate::prototype::Interaction {
                    trigger: "click".into(),
                    actions: vec![crate::prototype::Action {
                        kind: "navigate".into(),
                        target: Some("n1".into()),
                        duration_ms: 300,
                        transition_preserve_scroll: preserve,
                        transition_reset_scroll_position: reset,
                        ..Default::default()
                    }],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                }],
            )]),
        });
        let bytes = export_sketch(&doc).unwrap();
        let files = read_zip(&bytes).unwrap();
        let page = first_exported_page(&files);
        let flow = page["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|layer| layer.get("flow"))
            .expect("navigate flow");
        assert_eq!(
            flow.get("maintainScrollPosition").and_then(Value::as_bool),
            native,
            "preserve={preserve:?} reset={reset:?}"
        );
        let back = import_sketch_report(&bytes).unwrap().document;
        let action = &back.prototype.as_ref().unwrap().interactions["n2"][0].actions[0];
        assert_eq!(
            action.transition_preserve_scroll, preserve,
            "roundtrip preserve={preserve:?} reset={reset:?}"
        );
        assert_eq!(
            action.transition_reset_scroll_position, reset,
            "roundtrip reset preserve={preserve:?} reset={reset:?}"
        );
    }
}

const SHARED_STYLE_SWATCH_ID: &str = "555FCC6F-BE4A-4673-9DC1-9298764F02FE";
const SHARED_STYLE_WIRE_ID: &str = "11112222-3333-4444-5555-666677778888";

fn shared_style_swatch_archive(stroke: Option<bool>) -> Vec<u8> {
    let color = json!({
        "_class": "color", "swatchID": SHARED_STYLE_SWATCH_ID,
        "alpha": 1, "red": 0.2, "green": 0.3, "blue": 0.5
    });
    let mut style_value = json!({
        "_class": "style",
        "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color}]
    });
    if let Some(enabled) = stroke {
        style_value["borders"] = json!([{
            "_class": "border", "isEnabled": enabled, "fillType": 0, "position": 0,
            "thickness": 1,
            "color": {"_class": "color", "alpha": 1, "red": 0, "green": 0, "blue": 0}
        }]);
    }
    let document = json!({
        "_class": "document",
        "do_objectID": "D1",
        "colorSpace": 1,
        "pages": [{"_ref": "pages/p"}],
        "sharedSwatches": {"_class": "swatchContainer", "objects": [{
            "_class": "swatch", "do_objectID": SHARED_STYLE_SWATCH_ID, "name": "bg-blue-70",
            "value": {"_class": "color", "alpha": 1, "red": 0.2, "green": 0.3, "blue": 0.5}
        }]},
        "layerStyles": {"_class": "sharedStyleContainer", "objects": [{
            "_class": "sharedStyle", "do_objectID": SHARED_STYLE_WIRE_ID,
            "name": "Brand Fill", "value": style_value
        }]},
        "layerTextStyles": {"_class": "sharedTextStyleContainer", "objects": []}
    });
    let files = BTreeMap::from([
        ("meta.json".to_owned(), br#"{"version":136}"#.to_vec()),
        (
            "document.json".to_owned(),
            serde_json::to_vec(&document).unwrap(),
        ),
        (
            "pages/p.json".to_owned(),
            serde_json::to_vec(&json!({
                "_class": "page", "do_objectID": "P1", "name": "P", "layers": []
            }))
            .unwrap(),
        ),
    ]);
    write_zip(&files.into_iter().collect::<Vec<_>>()).unwrap()
}

fn exported_shared_style_fill(archive: &[u8]) -> Value {
    let files = read_zip(archive).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    document["layerStyles"]["objects"][0]["value"]["fills"][0].clone()
}

#[test]
fn shared_style_swatch_reference_survives_js_number_normalization() {
    fn js_roundtrip(doc: &Document) -> Document {
        fn normalize(value: Value) -> Value {
            match value {
                Value::Number(n) => n
                    .as_f64()
                    .filter(|f| {
                        f.is_finite() && f.fract() == 0. && f.abs() < 9_007_199_254_740_992.
                    })
                    .map_or(Value::Number(n), |f| json!(f as i64)),
                Value::Array(items) => Value::Array(items.into_iter().map(normalize).collect()),
                Value::Object(map) => {
                    Value::Object(map.into_iter().map(|(k, v)| (k, normalize(v))).collect())
                }
                other => other,
            }
        }
        let value = serde_json::to_value(doc).unwrap();
        serde_json::from_value(normalize(value)).unwrap()
    }
    for stroke in [Some(true), Some(false), None] {
        let doc = import_sketch_report(&shared_style_swatch_archive(stroke))
            .unwrap()
            .document;
        assert_eq!(
            doc.design_system.as_ref().unwrap().styles[SHARED_STYLE_WIRE_ID]
                .strokes
                .len(),
            usize::from(stroke.is_some())
        );
        // Control: the straight WASM import→export path keeps the binding.
        let direct = exported_shared_style_fill(&export_sketch(&doc).unwrap());
        assert_eq!(
            direct["color"]["swatchID"], SHARED_STYLE_SWATCH_ID,
            "stroke={stroke:?} direct"
        );
        // JSON.parse/stringify turns 1.0 into 1 without changing meaning.
        let normalized = js_roundtrip(&doc);
        let bytes = export_sketch(&normalized).unwrap();
        let after = exported_shared_style_fill(&bytes);
        assert_eq!(
            after["color"]["swatchID"], SHARED_STYLE_SWATCH_ID,
            "stroke={stroke:?} normalized"
        );
        let round = import_sketch_report(&bytes).unwrap().document;
        assert_eq!(
            round.design_system.as_ref().unwrap().sketch_containers["sharedStyleFidelity"]
                [SHARED_STYLE_WIRE_ID]["swatchID"]["fill.0"],
            SHARED_STYLE_SWATCH_ID,
            "stroke={stroke:?} reopened binding"
        );
        // Negative control: an edited fill must not receive the stale binding.
        let mut edited = js_roundtrip(&doc);
        edited
            .design_system
            .as_mut()
            .unwrap()
            .styles
            .get_mut(SHARED_STYLE_WIRE_ID)
            .unwrap()
            .value[0]["color"] = json!("#445566");
        let changed = exported_shared_style_fill(&export_sketch(&edited).unwrap());
        assert!(
            changed["color"].get("swatchID").is_none(),
            "stroke={stroke:?} edited fill: {changed}"
        );
    }
}

#[test]
fn issue_3882_materials_sketch_roundtrip_preserves_tent_backdrop_blur_and_stripes() {
    use crate::Engine;
    use crate::export::{ExportBounds, RegionRequest};
    use crate::fidelity::RasterProfile;

    let bytes = include_bytes!(
        "../../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig"
    );
    let source = crate::fig::import_fig_native(bytes).unwrap();
    let exported = export_sketch(&source).unwrap();
    let reopened = import_sketch_report(&exported).unwrap().document;

    let lens = |document: &crate::scene::Document| {
        let frame = document
            .nodes
            .values()
            .find(|node| node.name == "KernelQA-backdrop-blur")
            .unwrap();
        let lens = frame
            .children
            .iter()
            .map(|id| &document.nodes[id])
            .find(|node| node.name == "lens")
            .unwrap();
        lens.effects.clone()
    };
    let before = lens(&source);
    let after = lens(&reopened);
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].kind, "background-blur");
    assert_eq!(before[0].radius, 4.);
    assert!(!before[0].sketch_backdrop);
    assert_eq!(
        after, before,
        "reopened Sketch must keep the authored tent blur"
    );
    assert!(!after[0].sketch_backdrop);

    let page = source
        .pages
        .iter()
        .find(|page| page.name == "Kernel comparison 2026-10-07")
        .unwrap();
    let reopened_page = reopened
        .pages
        .iter()
        .find(|page| page.name == "Kernel comparison 2026-10-07")
        .unwrap();
    let frame_id = source
        .nodes
        .values()
        .find(|node| node.name == "KernelQA-backdrop-blur")
        .unwrap()
        .id
        .clone();
    let render = |document: &crate::scene::Document, page_id: &str| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        engine
            .render_region_png(&RegionRequest {
                page_id: page_id.to_string(),
                bounds: ExportBounds {
                    x: 1856.,
                    y: 96.,
                    width: 128.,
                    height: 128.,
                },
                scale: 2.,
                node_ids: Some(vec![frame_id.clone()]),
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            })
            .unwrap()
    };
    let source_png = render(&source, &page.id);
    let reopened_png = render(&reopened, &reopened_page.id);
    assert_eq!(source_png, reopened_png);
}

#[test]
fn sketch_2026_ordinary_group_preserves_horizontal_sizing_relative_width() {
    let encoded = gap_test_files(
        json!([
            {
                "_class": "group",
                "do_objectID": "grp",
                "name": "Card Group",
                "groupBehavior": 0,
                "groupLayout": { "_class": "MSImmutableFreeformGroupLayout" },
                "frame": { "x": 100, "y": 50, "width": 328, "height": 104 },
                "layers": [
                    {
                        "_class": "text",
                        "do_objectID": "txt",
                        "name": "Body",
                        "frame": { "x": 94, "y": 9, "width": 226, "height": 58 },
                        "horizontalSizing": 3,
                        "verticalSizing": 1,
                        "horizontalPins": 0,
                        "verticalPins": 0,
                        "resizingConstraint": 47,
                        "attributedString": {
                            "_class": "attributedString",
                            "string": "Relative width inside ordinary group",
                            "attributes": []
                        }
                    }
                ]
            }
        ]),
        json!({}),
    );
    let doc = import_sketch(&encoded).unwrap();
    let group = &doc.nodes["grp"];
    assert_eq!(group.kind, "group");
    let text = &doc.nodes["txt"];
    let sizing = text.sizing.as_ref().expect("text sizing preserved");
    assert_eq!(sizing.width, crate::layout::SizeMode::Relative);
    assert_eq!(sizing.height, crate::layout::SizeMode::Hug);
    let ratio = sizing.width_ratio.expect("relative width ratio");
    assert!(
        (ratio - (226.0 / 328.0)).abs() < 1e-9,
        "expected ratio 226/328, got {ratio}"
    );
    assert!(
        !import_lossy_of(text)
            .iter()
            .any(|warning| warning.contains("modern-layout-untranslated")),
        "horizontalSizing: 3 in ordinary group must be modeled without lossy fallback"
    );

    // Round-trip Sketch export preserves horizontalSizing: 3.
    let re_bytes = export_sketch(&doc).unwrap();
    let re_files = read_zip(&re_bytes).unwrap();
    let page = first_exported_page(&re_files);
    let exported_text = &page["layers"][0]["layers"][0];
    assert_eq!(exported_text["horizontalSizing"], json!(3));
}
