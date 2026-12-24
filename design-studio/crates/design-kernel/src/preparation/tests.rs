use super::*;

fn document() -> Value {
    json!({"schemaVersion":1,"id":"cpu-preparation","name":"cpu preparation",
            "pages":[
                {"id":"p","name":"p","children":["r"],"background":"#ffffff"},
                {"id":"q","name":"q","children":[],"background":"#000000"}
            ],"nodes":{"r":{"id":"r","kind":"rectangle","width":16,"height":16,
                "transform":[1,0,0,1,8,8],"fills":[{"kind":"solid","color":"#ff0000"}]}}})
}

fn session() -> Preparation {
    // Geometry-only fixtures do not require a system or bundled font.
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    session
        .request("canvas", "load_document", &[json!(document().to_string())])
        .unwrap();
    session
}

fn options() -> Value {
    json!({"pageId":"p","width":576,"height":32,
            "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic"})
}

fn frame(session: &mut Preparation, options: &Value, damage: Value) -> Reply {
    session
        .request(
            "canvas",
            "render_cpu_frame",
            &[json!(options.to_string()), damage],
        )
        .unwrap()
}

fn exact(session: &mut Preparation, options: &Value) -> Vec<u8> {
    let engine = &mut session.lanes[0].engine;
    let parsed = engine.parse_options(options.clone()).unwrap();
    engine.render_unretained(&parsed).unwrap()
}

fn derive_request(session: &Preparation, operation: u64) -> Value {
    json!({"operationId":operation,"baseReceipt":session.lanes[0].receipt,
            "target":"interaction","expectedTarget":session.lanes[1].receipt,"delta":[]})
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn native_source_snapshot_checks_identity_and_bytes_before_replacing_pixels() {
    let mut source = document();
    source["nodes"]["r"]["kind"] = json!("frame");
    let path =
        std::env::temp_dir().join(format!("native-source-snapshot-{}.scene", session_owner()));
    let doc: crate::scene::Document = serde_json::from_value(source.clone()).unwrap();
    let store = crate::scene_store::write(
        &path,
        "test:0",
        &doc,
        &[],
        &std::sync::atomic::AtomicBool::new(false),
    )
    .unwrap();
    let descriptor = json!({"path":path,"store":store,"documentId":"cpu-preparation","pageId":"p","stageId":"r","nodes":1});
    let mut actual = session();
    let mut expected = session();
    expected
        .request("canvas", "load_document", &[json!(source.to_string())])
        .unwrap();
    let reply = actual
        .request("canvas", "load_source_snapshot", &[descriptor.clone()])
        .unwrap();
    assert!(reply.metadata["stateReceipt"].is_object());
    assert_eq!(reply.metadata["settings"], "null");
    let pixels = exact(&mut expected, &options());
    assert_eq!(exact(&mut actual, &options()), pixels);
    for (key, value) in [
        ("store", json!({})),
        ("documentId", json!("foreign")),
        ("pageId", json!("foreign")),
        ("stageId", json!("foreign")),
        ("nodes", json!(2)),
        ("unexpected", json!(true)),
    ] {
        let mut invalid = descriptor.clone();
        invalid[key] = value;
        assert!(
            actual
                .request("canvas", "load_source_snapshot", &[invalid])
                .is_err(),
            "{key}"
        );
        assert_eq!(exact(&mut actual, &options()), pixels, "{key}");
    }
    let mut bytes = std::fs::read(&path).unwrap();
    let offset = bytes.windows(7).position(|w| w == b"#ff0000").unwrap();
    bytes[offset + 1] = b'0';
    std::fs::write(&path, bytes).unwrap();
    assert!(
        actual
            .request("canvas", "load_source_snapshot", &[descriptor])
            .err()
            .unwrap()
            .contains("content changed")
    );
    assert_eq!(exact(&mut actual, &options()), pixels);
    std::fs::remove_file(path).unwrap();
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn opening_encoded_srgb_source_does_not_reject_null_color_settings() {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let files = [
            ("meta.json", serde_json::to_vec(&json!({"version":136})).unwrap()),
            ("document.json", serde_json::to_vec(&json!({
                "_class":"document","colorSpace":1,
                "pages":[{"_class":"MSJSONFileReference","_ref":"pages/p"}]
            })).unwrap()),
            ("pages/p.json", serde_json::to_vec(&json!({
                "_class":"page","do_objectID":"p","name":"Page",
                "layers":[{"_class":"rectangle","do_objectID":"swatch","name":"Swatch",
                    "frame":{"x":0,"y":0,"width":16,"height":16},
                    "style":{"fills":[{"isEnabled":true,"fillType":0,
                        "color":{"red":45.0/255.0,"green":45.0/255.0,"blue":41.0/255.0,"alpha":0.5}}]}}]
            })).unwrap()),
        ];
    for (name, bytes) in files {
        zip.start_file(name, options).unwrap();
        std::io::Write::write_all(&mut zip, &bytes).unwrap();
    }
    let report = crate::interop::import_sketch_report(&zip.finish().unwrap().into_inner()).unwrap();
    assert!(report.document.color_management.is_none());
    let mut doc = report.document;
    doc.raster_profile = Some(crate::fidelity::RasterProfile::Analytic);
    let page_id = doc.pages[0].id.clone();
    let stage_id = "stage-source".to_string();
    let mut stage = crate::facet::sample_node(&stage_id, "frame");
    stage.children = std::mem::take(&mut doc.pages[0].children);
    stage.blend = "pass-through".into();
    stage.clip = false;
    stage.fills.clear();
    stage.strokes.clear();
    stage.width = 64.;
    stage.height = 64.;
    doc.nodes.insert(stage_id.clone(), stage);
    doc.pages[0].children = vec![stage_id.clone()];
    doc.id = "encoded-srgb-source".into();
    let nodes = doc.nodes.len();
    let path = std::env::temp_dir().join(format!("encoded-srgb-open-{}.scene", session_owner()));
    let store = crate::scene_store::write(
        &path,
        "source:open",
        &doc,
        &[],
        &std::sync::atomic::AtomicBool::new(false),
    )
    .unwrap();
    let descriptor = json!({"path":path,"store":store,"documentId":doc.id,"pageId":page_id,"stageId":stage_id,"nodes":nodes});
    let mut opened = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    let reply = opened
        .request("canvas", "load_source_snapshot", &[descriptor])
        .unwrap();
    let settings = reply.metadata["settings"].as_str().unwrap().to_string();
    assert_eq!(settings, "null");
    assert_eq!(reply.metadata["encodedSrgb"], true);
    let rejected = serde_json::from_str::<crate::color::ColorSettings>(&settings)
        .unwrap_err()
        .to_string();
    assert!(
        rejected.contains("invalid type: null, expected struct ColorSettings"),
        "{rejected}"
    );
    assert!(
        !reply
            .metadata
            .to_string()
            .contains("invalid type: null, expected struct ColorSettings")
    );
    let mut png = Vec::new();
    {
        let image = image::RgbaImage::from_fn(8, 4, |x, y| {
            image::Rgba([x as u8 * 20, y as u8 * 40, 45, 255])
        });
        image
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png)
    );
    let mut rows = crate::image_rows::Decoder::from_settings_json(&uri, &settings).unwrap();
    let mut pixels = Vec::new();
    loop {
        let part = rows.next_rows().unwrap();
        if part.is_empty() {
            break;
        }
        pixels.extend(part);
    }
    assert_eq!(pixels.len(), 8 * 4 * 4);
    let frame = opened
        .request(
            "canvas",
            "render_png",
            &[json!(
                json!({
                    "pageId": page_id, "width": 16, "height": 16,
                    "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
                })
                .to_string()
            )],
        )
        .unwrap();
    assert!(!frame.bytes.is_empty());
    assert!(
        !String::from_utf8_lossy(&frame.bytes)
            .contains("invalid type: null, expected struct ColorSettings")
    );
    std::fs::remove_file(path).unwrap();
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn source_demand_uses_admitted_lane_and_is_revoked_by_document_replacement() {
    use crate::{
        math::{Rect, Transform},
        scene_demand::Lookup,
    };
    let mut source = document();
    let mut cold = source["nodes"]["r"].clone();
    cold["id"] = json!("cold");
    cold["transform"] = json!([1, 0, 0, 1, 10000, 0]);
    source["nodes"]["cold"] = cold;
    source["nodes"]["stage"] = json!({"id":"stage","kind":"frame","width":20000,"height":20000,"blend":"pass-through","children":["r","cold"]});
    source["pages"][0]["children"] = json!(["stage"]);
    let document: crate::scene::Document = serde_json::from_value(source.clone()).unwrap();
    let path = std::env::temp_dir().join(format!("native-source-demand-{}.scene", session_owner()));
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let store = crate::scene_store::write(&path, "test:0", &document, &[], &cancel).unwrap();
    let descriptor = json!({"path":path,"store":store,"documentId":"cpu-preparation","pageId":"p","stageId":"stage","nodes":3});
    let mut actual = session();
    actual
        .request("canvas", "load_source_snapshot", &[descriptor])
        .unwrap();
    let before = exact(&mut actual, &options());
    let loaded = actual
        .source_viewport_demand(
            "canvas",
            Transform::default(),
            Rect::new(0, 0, 64, 64),
            &cancel,
        )
        .unwrap();
    assert!(matches!(loaded.lookup("r"), Lookup::Loaded(_)));
    assert!(matches!(loaded.lookup("cold"), Lookup::Cold));
    assert_eq!(loaded.reads().metadata_reads, 0);
    assert_eq!(before, exact(&mut actual, &options()));
    let request = derive_request(&actual, 1);
    actual
        .request("interaction", "derive_document_v1", &[request])
        .unwrap();
    assert!(
        actual
            .source_viewport_demand(
                "interaction",
                Transform::default(),
                Rect::new(0, 0, 64, 64),
                &cancel
            )
            .is_ok()
    );
    actual
        .request("canvas", "load_document", &[json!(source.to_string())])
        .unwrap();
    assert!(
        actual
            .source_viewport_demand(
                "canvas",
                Transform::default(),
                Rect::new(0, 0, 64, 64),
                &cancel
            )
            .is_err()
    );
    assert!(
        actual
            .source_viewport_demand(
                "foreign",
                Transform::default(),
                Rect::new(0, 0, 64, 64),
                &cancel
            )
            .is_err()
    );
    std::fs::remove_file(path).unwrap();
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn native_compile_entry_projects_and_source_patch_revokes_projection_cache() {
    let mut source = document();
    source["nodes"]["r"]["transform"] = json!([1, 0, 0, 1, 500, 500]);
    let mut cold = source["nodes"]["r"].clone();
    cold["id"] = json!("cold");
    cold["transform"] = json!([1, 0, 0, 1, 10000, 500]);
    source["nodes"]["cold"] = cold;
    source["nodes"]["stage"] = json!({"id":"stage","kind":"frame","width":20000,"height":20000,"blend":"pass-through","children":["r","cold"]});
    source["pages"][0]["children"] = json!(["stage"]);
    let doc: crate::scene::Document = serde_json::from_value(source.clone()).unwrap();
    let path =
        std::env::temp_dir().join(format!("native-compile-demand-{}.scene", session_owner()));
    let store = crate::scene_store::write(
        &path,
        "test:0",
        &doc,
        &[],
        &std::sync::atomic::AtomicBool::new(false),
    )
    .unwrap();
    let descriptor = json!({"path":path,"store":store,"documentId":"cpu-preparation","pageId":"p","stageId":"stage","nodes":3});
    let mut actual = session();
    actual
        .request("canvas", "load_source_snapshot", &[descriptor])
        .unwrap();
    let mut expected = session();
    expected
        .request("canvas", "load_document", &[json!(source.to_string())])
        .unwrap();
    let mut query = json!({"pageId":"p","width":64,"height":64,"view":{"x":-480,"y":-480,"zoom":1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":64,"h":64}});
    let mut resolved = None;
    for (x, visible) in [(-480, "r"), (-9980, "cold"), (-480, "r")] {
        query["view"]["x"] = json!(x);
        let args = [json!(query.to_string())];
        let reply = actual
            .request("canvas", "compile_gpu_packet", &args)
            .unwrap();
        let stats = &reply.metadata["compileStats"]["sourceDemand"];
        assert!(matches!(
            stats["mode"].as_str(),
            Some("demand" | "demand-replay")
        ));
        assert_eq!(stats["residentAuthoredNodes"], 2);
        assert_eq!(stats["compiledSceneNodes"], 2);
        let count = stats["resolvedCompileNodes"].as_u64().unwrap();
        assert_eq!(count, *resolved.get_or_insert(count));
        let scene = frame_scene::scene(&reply.bytes);
        let nodes = scene["nodes"].as_object().unwrap();
        assert_eq!(nodes.len(), 2);
        assert!(nodes.contains_key("stage") && nodes.contains_key(visible));
        let reference = expected
            .request("canvas", "compile_gpu_packet", &args)
            .unwrap();
        frame_scene::assert_equivalent(&reply.bytes, &reference.bytes);
    }
    source["nodes"]["r"]["fills"][0]["color"] = json!("#0000ff");
    actual
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(
                json!({"nodes":{"r":source["nodes"]["r"]}}).to_string()
            )],
        )
        .unwrap();
    let reply = actual
        .request("canvas", "compile_gpu_packet", &[json!(query.to_string())])
        .unwrap();
    assert!(reply.metadata["compileStats"].get("sourceDemand").is_none());
    expected
        .request("canvas", "load_document", &[json!(source.to_string())])
        .unwrap();
    let reference = expected
        .request("canvas", "compile_gpu_packet", &[json!(query.to_string())])
        .unwrap();
    frame_scene::assert_equivalent(&reply.bytes, &reference.bytes);
    assert_eq!(
        actual.lanes[0]
            .engine
            .authored_document()
            .unwrap()
            .nodes
            .len(),
        3
    );
    std::fs::remove_file(path).unwrap();
}

#[test]
fn guarded_patch_rejects_stale_malformed_retry_and_resource_receipts_without_retiring_state() {
    let mut session = session();
    let initial = session.lanes[0].receipt.clone().unwrap();
    let mut changed = document()["nodes"]["r"].clone();
    changed["width"] = json!(24);
    let patch = json!({"nodes":{"r":changed},"fields":{}}).to_string();
    let guard = json!({"expectedBaseReceipt":initial});
    session
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(patch), guard.clone()],
        )
        .unwrap();
    let current = session.lanes[0].receipt.clone();
    // Lost ACK cannot turn a retry into another applied operation.
    assert_eq!(
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(patch), guard]
            )
            .err()
            .unwrap(),
        "STALE_BASE"
    );
    assert_eq!(session.lanes[0].receipt, current);
    for malformed in [
        Value::Null,
        json!({}),
        json!({"expectedBaseReceipt":null}),
        json!({"expectedBaseReceipt":current,"extra":1}),
    ] {
        assert!(
            session
                .request(
                    "canvas",
                    "apply_document_patch_with_damage",
                    &[json!(patch), malformed]
                )
                .err()
                .unwrap()
                .contains("SCHEMA")
        );
        assert_eq!(session.lanes[0].receipt, current);
    }
    session
        .request("canvas", "initialize", &[json!(true)])
        .unwrap();
    let resource = session.lanes[0].receipt.clone();
    assert_eq!(
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(patch), json!({"expectedBaseReceipt":current})]
            )
            .err()
            .unwrap(),
        "STALE_BASE"
    );
    assert_eq!(session.lanes[0].receipt, resource);
    session
        .request("canvas", "load_document", &[json!(document().to_string())])
        .unwrap();
    let reset = session.lanes[0].receipt.clone();
    assert!(
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(patch), json!({"expectedBaseReceipt":resource})]
            )
            .is_err()
    );
    assert_eq!(session.lanes[0].receipt, reset);
    assert!(
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!("invalid"), json!({"expectedBaseReceipt":reset})]
            )
            .is_err()
    );
    assert!(session.lanes[0].receipt.is_none());
}

#[test]
fn compact_bitmap_rotation_uses_the_same_damage_and_pixels_as_the_authored_patch() {
    let mut pixels = Vec::new();
    let image = image::RgbaImage::from_fn(8, 4, |x, y| {
        image::Rgba([x as u8 * 20, y as u8 * 40, 45, 255])
    });
    image
        .write_to(
            &mut std::io::Cursor::new(&mut pixels),
            image::ImageFormat::Png,
        )
        .unwrap();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &pixels)
    );
    let mut base = document();
    base["nodes"]["r"]["fills"] = json!([{"kind":"image","color":"#ffffff","image":uri}]);
    let mut reference = session();
    let mut compact = session();
    for lane in [&mut reference, &mut compact] {
        lane.request("canvas", "load_document", &[json!(base.to_string())])
            .unwrap();
    }
    let original_receipt = compact.lanes[0].receipt.clone().unwrap();
    let transform = json!([0.8, 0.6, -0.6, 0.8, 9.5, 12.25]);
    let mut changed = base["nodes"]["r"].clone();
    changed["transform"] = transform.clone();
    let ordinary = json!({"nodes":{"r":changed},"fields":{}}).to_string();
    let bitmap = json!({"r":transform}).to_string();
    let guard = json!({"bitmapRotation":true,"expectedBaseReceipt":original_receipt});
    let expected = reference
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(ordinary)],
        )
        .unwrap();
    let actual = compact
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(bitmap), guard.clone()],
        )
        .unwrap();
    assert_eq!(actual.metadata["value"], expected.metadata["value"]);
    assert_eq!(
        serde_json::to_value(compact.lanes[0].engine.authored_document()).unwrap(),
        serde_json::to_value(reference.lanes[0].engine.authored_document()).unwrap()
    );
    let settings = json!({"pageId":"p","width":64,"height":64,"view":{"x":0,"y":0,"zoom":1}});
    assert_eq!(
        compact
            .request("canvas", "render_png", &[json!(settings.to_string())])
            .unwrap()
            .bytes,
        reference
            .request("canvas", "render_png", &[json!(settings.to_string())])
            .unwrap()
            .bytes
    );
    assert_eq!(
        compact
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(bitmap), guard]
            )
            .err()
            .unwrap(),
        "STALE_BASE"
    );
}

#[test]
fn guarded_patch_edit_undo_redo_derive_matches_fresh_packets_and_pixels() {
    let mut session = session();
    let original = document();
    let mut edited = original.clone();
    edited["nodes"]["r"]["transform"][4] = json!(14);
    edited["nodes"]["r"]["unknownAuthoredField"] = json!({"retained":"host"});
    for (i, target) in [&edited, &original, &edited].iter().enumerate() {
        let guard = json!({"expectedBaseReceipt":session.lanes[0].receipt});
        let patch = json!({"nodes":{"r":target["nodes"]["r"]},"fields":{}}).to_string();
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(patch), guard],
            )
            .unwrap();
        let request = derive_request(&session, i as u64 + 1);
        session
            .request("interaction", "derive_document_v1", &[request])
            .unwrap();
        let mut fresh = Preparation {
            lanes: [Lane::default(), Lane::default()],
            owner: session_owner(),
            sequence: 0,
            operation: 0,
        };
        fresh
            .request("interaction", "load_document", &[json!(target.to_string())])
            .unwrap();
        for method in ["compile_gpu_packet", "render_png"] {
            let actual = session
                .request("interaction", method, &[json!(options().to_string())])
                .unwrap()
                .bytes;
            let expected = fresh
                .request("interaction", method, &[json!(options().to_string())])
                .unwrap()
                .bytes;
            if method == "compile_gpu_packet" {
                assert_ne!(frame_scene::scope(&actual), frame_scene::scope(&expected));
                frame_scene::assert_equivalent(&actual, &expected)
            } else {
                assert_eq!(actual, expected)
            }
        }
    }
}

#[test]
fn derivation_receipts_cas_retry_and_reset_are_fail_closed() {
    let mut session = session();
    let request = derive_request(&session, 1);
    let first = session
        .request("interaction", "derive_document_v1", &[request.clone()])
        .unwrap();
    assert_eq!(first.metadata["documentFork"], true);
    let target = session.lanes[1].receipt.clone();
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request.clone()])
            .err()
            .unwrap()
            .contains("RETRY")
    );
    let mut stale_target = request.clone();
    stale_target["operationId"] = json!(2);
    assert!(
        session
            .request("interaction", "derive_document_v1", &[stale_target])
            .err()
            .unwrap()
            .contains("STALE_TARGET")
    );
    assert_eq!(target, session.lanes[1].receipt);
    let mut old_source = derive_request(&session, 3);
    session
        .request("canvas", "load_document", &[json!(document().to_string())])
        .unwrap();
    assert!(
        session
            .request("interaction", "derive_document_v1", &[old_source.clone()])
            .err()
            .unwrap()
            .contains("STALE_BASE")
    );
    old_source["operationId"] = json!(4);
    let mut other = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    assert!(
        other
            .request("interaction", "derive_document_v1", &[old_source])
            .is_err()
    );
    assert_eq!(target, session.lanes[1].receipt);
}

#[test]
fn derivation_resource_and_mutation_failures_preserve_target_pixels() {
    let mut session = session();
    let request = derive_request(&session, 1);
    session
        .request("interaction", "derive_document_v1", &[request])
        .unwrap();
    let target = session.lanes[1].receipt.clone();
    let opts = options().to_string();
    let before = session
        .request("interaction", "render_png", &[json!(opts)])
        .unwrap()
        .bytes;
    let request = derive_request(&session, 2);
    session
        .request("canvas", "initialize", &[json!(true)])
        .unwrap();
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .is_err()
    );
    let request = derive_request(&session, 3);
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .err()
            .unwrap()
            .contains("RESOURCE_POLICY")
    );
    assert!(
        session
            .request("canvas", "load_document", &[json!("invalid")])
            .is_err()
    );
    assert!(session.lanes[0].receipt.is_none());
    assert_eq!(target, session.lanes[1].receipt);
    assert_eq!(
        before,
        session
            .request("interaction", "render_png", &[json!(opts)])
            .unwrap()
            .bytes
    );
}

#[test]
fn derivation_exhaustion_and_missing_cas_preserve_target() {
    let mut session = session();
    let mut request = derive_request(&session, 1);
    request.as_object_mut().unwrap().remove("expectedTarget");
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .is_err()
    );
    let request = derive_request(&session, 2);
    session.sequence = u64::MAX;
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .err()
            .unwrap()
            .contains("EXHAUSTED")
    );
    assert!(session.lanes[1].receipt.is_none());
}

#[test]
fn derivation_rejects_animation_and_nonempty_delta_without_publishing() {
    let mut session = session();
    let request = derive_request(&session, 1);
    session
        .request("interaction", "derive_document_v1", &[request])
        .unwrap();
    let target = session.lanes[1].receipt.clone();
    let mut animated = document();
    let node: crate::scene::Node = serde_json::from_value(animated["nodes"]["r"].clone()).unwrap();
    let pose = crate::animation::Pose::from(&node);
    animated["animations"] = json!([{"id":"a","name":"a","pageId":"p","durationMs":100,
            "tracks":[{"nodeId":"r","keyframes":[{"timeMs":0,"value":pose}]}]}]);
    session
        .request("canvas", "load_document", &[json!(animated.to_string())])
        .unwrap();
    let request = derive_request(&session, 2);
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .err()
            .unwrap()
            .contains("UNSUPPORTED_STATE")
    );
    let mut request = derive_request(&session, 3);
    request["delta"] = json!([{"putNode":{}}]);
    assert!(
        session
            .request("interaction", "derive_document_v1", &[request])
            .is_err()
    );
    assert_eq!(target, session.lanes[1].receipt);
}

#[test]
fn derivation_shares_image_resources_surviving_source_disposal() {
    use base64::Engine as _;
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[200u8, 40, 20, 255].repeat(4))
            .unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    let mut doc = document();
    doc["nodes"]["r"]["fills"] = json!([{"kind":"image","image":uri,"color":"#000000"}]);
    let mut derived = session();
    derived
        .request("canvas", "load_document", &[json!(doc.to_string())])
        .unwrap();
    let source_image = derived.lanes[0].engine.image_data(&uri).unwrap();
    let request = derive_request(&derived, 1);
    derived
        .request("interaction", "derive_document_v1", &[request])
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(
        &source_image,
        &derived.lanes[1].engine.image_data(&uri).unwrap()
    ));
    derived.lanes[0] = Lane::default();
    drop(source_image);
    let mut fresh = session();
    fresh
        .request("interaction", "load_document", &[json!(doc.to_string())])
        .unwrap();
    for method in ["compile_gpu_packet", "render_png"] {
        let args = [json!(options().to_string())];
        let actual = derived.request("interaction", method, &args).unwrap().bytes;
        let expected = fresh.request("interaction", method, &args).unwrap().bytes;
        if method == "compile_gpu_packet" {
            assert_ne!(frame_scene::scope(&actual), frame_scene::scope(&expected));
            frame_scene::assert_equivalent(&actual, &expected)
        } else {
            assert_eq!(actual, expected)
        }
    }
}

#[test]
fn derivation_packet_and_pixels_match_fresh_load_after_source_disposal() {
    let mut derived = session();
    let request = derive_request(&derived, 1);
    derived
        .request("interaction", "derive_document_v1", &[request])
        .unwrap();
    derived.lanes[0] = Lane::default();
    let mut fresh = session();
    fresh
        .request(
            "interaction",
            "load_document",
            &[json!(document().to_string())],
        )
        .unwrap();
    for method in ["compile_gpu_packet", "render_png"] {
        let args = [json!(options().to_string())];
        let actual = derived.request("interaction", method, &args).unwrap().bytes;
        let expected = fresh.request("interaction", method, &args).unwrap().bytes;
        if method == "compile_gpu_packet" {
            assert_ne!(frame_scene::scope(&actual), frame_scene::scope(&expected));
            frame_scene::assert_equivalent(&actual, &expected)
        } else {
            assert_eq!(actual, expected)
        }
    }
}

#[test]
fn native_cpu_frame_uses_bounded_damage_and_matches_exact_pixels() {
    let mut session = session();
    let options = options();
    let first = frame(&mut session, &options, Value::Null);
    assert_eq!(first.metadata["cpuFrameMode"], "tiled-exact-aligned");
    assert_eq!(first.bytes, exact(&mut session, &options));
    assert_eq!(
        session.lanes[0]
            .engine
            .tiled_renderer()
            .unwrap()
            .last_committed()
            .len(),
        2
    );

    let before: crate::scene::Document = serde_json::from_value(document()).unwrap();
    let mut after = before.clone();
    after.nodes.get_mut("r").unwrap().transform.0[4] = 40.;
    let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
    let reply = session
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(serde_json::to_string(&patch).unwrap())],
        )
        .unwrap();
    let damage: Value = serde_json::from_str(reply.metadata["value"].as_str().unwrap()).unwrap();
    assert_eq!(damage["full"], false);
    let next = frame(&mut session, &options, damage);
    assert_eq!(next.bytes, exact(&mut session, &options));
    assert_eq!(
        session.lanes[0]
            .engine
            .tiled_renderer()
            .unwrap()
            .last_committed(),
        &[[0, 0]]
    );
}

#[test]
fn native_cpu_page_and_option_changes_reset_same_revision_residency() {
    let mut session = session();
    let mut options = options();
    let first = frame(&mut session, &options, Value::Null);
    options["pageId"] = json!("q");
    let other = frame(&mut session, &options, json!({"full":false,"rects":[]}));
    assert_ne!(first.bytes, other.bytes);
    assert_eq!(other.bytes, exact(&mut session, &options));
    options["transparent"] = json!(true);
    let transparent = frame(&mut session, &options, json!({"full":false,"rects":[]}));
    assert!(transparent.bytes.iter().all(|b| *b == 0));
}

#[test]
fn native_cpu_fractional_frames_keep_exact_coverage_and_break_damage_chain() {
    let mut session = session();
    let mut options = options();
    frame(&mut session, &options, Value::Null);
    options["view"]["x"] = json!(0.375);
    let fractional = frame(&mut session, &options, Value::Null);
    assert_eq!(fractional.metadata["cpuFrameMode"], "exact");
    assert_eq!(fractional.bytes, exact(&mut session, &options));
    assert!(
        session.lanes[0]
            .engine
            .tiled_renderer()
            .unwrap()
            .rendered_instruction()
            .is_none()
    );
    options["view"]["x"] = json!(0);
    let aligned = frame(&mut session, &options, json!({"full":false,"rects":[]}));
    assert_eq!(aligned.bytes, exact(&mut session, &options));
    assert_eq!(
        session.lanes[0]
            .engine
            .tiled_renderer()
            .unwrap()
            .last_committed()
            .len(),
        2
    );
}

#[test]
fn native_cpu_fractional_display_pressure_keeps_a_usable_degraded_frame() {
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    session
        .request(
            "canvas",
            "load_document",
            &[json!(json!({
                "schemaVersion":5,"id":"cpu-degrade","name":"CPU degrade",
                "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
                "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,20,20],"width":48,"height":48,
                    "fills":[{"kind":"solid","color":"#cc2244"}],
                    "effects":[{"kind":"blur","radius":800,"color":"#000000"}]}}
            }).to_string())],
        )
        .unwrap();
    let fractional = json!({"pageId":"p","width":256,"height":256,"transparent":false,
        "rasterProfile":"analytic","view":{"zoom":2,"x":0.375,"y":0}});
    let reply = frame(&mut session, &fractional, Value::Null);
    assert_eq!(reply.metadata["cpuFrameMode"], "degraded-display");
    assert_eq!(reply.bytes.len(), 256 * 256 * 4);
    let repeated = frame(&mut session, &fractional, Value::Null);
    assert_eq!(repeated.metadata["cpuFrameMode"], "degraded-display");
    assert_eq!(repeated.bytes, reply.bytes);
    // Export is still strict; a preview may not claim export fidelity.
    assert!(session.request("canvas", "render_png", &[json!(fractional.to_string())])
        .err().expect("strict PNG should fail at filter limit").contains("halo exceeds"));
    let inside = 64 * 256 * 4 + 64 * 4;
    let pixel = &reply.bytes[inside..inside + 4];
    assert!(
        pixel[0] > 140 && pixel[1] < 120 && pixel[2] < 140 && pixel[3] == 255,
        "{pixel:?}"
    );
    let corner = 4 * 256 * 4 + 4 * 4;
    assert_eq!(&reply.bytes[corner..corner + 4], &[255, 255, 255, 255]);
}

#[test]
fn native_cpu_aligned_display_pressure_recovers_without_exact_cache_or_export() {
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()], owner: session_owner(), sequence: 0, operation: 0,
    };
    session.request("canvas", "load_document", &[json!(json!({
        "schemaVersion":5,"id":"cpu-aligned-pressure","name":"CPU aligned pressure",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,20,20],"width":48,"height":48,
            "fills":[{"kind":"solid","color":"#cc2244"}],"effects":[{"kind":"blur","radius":800,"color":"#000000"}]}}
    }).to_string())]).unwrap();
    let options = json!({"pageId":"p","width":256,"height":256,"transparent":false,
        "rasterProfile":"analytic","view":{"zoom":2,"x":0,"y":0}});
    let first = frame(&mut session, &options, Value::Null);
    assert_eq!(first.metadata["cpuFrameMode"], "degraded-display");
    assert_eq!(first.bytes.len(), 256 * 256 * 4);
    assert!(first.bytes.chunks_exact(4).any(|p| p[0] > 140 && p[1] < 120 && p[2] < 140));
    let again = frame(&mut session, &options, Value::Null);
    assert_eq!(again.metadata["cpuFrameMode"], "degraded-display");
    assert_eq!(again.bytes, first.bytes);
    assert!(session.lanes[0].engine.tiled_renderer().is_none_or(|r| r.rendered_instruction().is_none()));
    assert!(session.request("canvas", "render_png", &[json!(options.to_string())])
        .err().expect("strict export should fail").contains("halo exceeds"));
}

#[test]
fn native_cpu_rejects_invalid_damage_bounds() {
    let mut session = session();
    let error = session
        .request(
            "canvas",
            "render_cpu_frame",
            &[
                json!(options().to_string()),
                json!({"full":false,"bounds":[0,0,-1,16]}),
            ],
        )
        .err()
        .expect("invalid bounds must fail");
    assert_eq!(error, "Invalid CPU frame damage bounds");
}

#[test]
fn native_cpu_revision_gaps_repaint_without_trusting_the_latest_damage_only() {
    let mut session = session();
    let options = options();
    frame(&mut session, &options, Value::Null);
    let mut before: crate::scene::Document = serde_json::from_value(document()).unwrap();
    let mut last_damage = Value::Null;
    // The first edit changes tile 1. The last edit changes only tile 0.
    // Applying just the last certificate to the original frame would
    // incorrectly restamp the old background in tile 1.
    for (id, x) in [("new", 530.), ("r", 40.)] {
        let mut after = before.clone();
        if id == "new" {
            let mut node = after.nodes["r"].clone();
            node.id = id.into();
            node.transform.0[4] = x;
            after.nodes.insert(id.into(), node);
            after.pages[0].children.push(id.into());
        } else {
            after.nodes.get_mut(id).unwrap().transform.0[4] = x;
        }
        let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
        let reply = session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(serde_json::to_string(&patch).unwrap())],
            )
            .unwrap();
        last_damage = serde_json::from_str(reply.metadata["value"].as_str().unwrap()).unwrap();
        before = after;
    }
    assert_eq!(last_damage["full"], false);
    let updated = frame(&mut session, &options, last_damage);
    assert_eq!(updated.bytes, exact(&mut session, &options));
    assert_eq!(
        session.lanes[0]
            .engine
            .tiled_renderer()
            .unwrap()
            .last_committed()
            .len(),
        2
    );
}

#[test]
fn patched_canvas_renews_full_content_fork_and_isolates_resources() {
    let mut session = session();
    let before: crate::scene::Document = serde_json::from_value(document()).unwrap();
    let mut after = before.clone();
    after.nodes.get_mut("r").unwrap().transform.0[4] = 12.;
    let patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();
    session
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(serde_json::to_string(&patch).unwrap())],
        )
        .unwrap();
    let input = serde_json::to_string(&after).unwrap();
    let reply = session
        .request("interaction", "load_document", &[json!(&input)])
        .unwrap();
    assert_eq!(reply.metadata["documentFork"], true);
    let request = options().to_string();
    let canvas = session
        .request("canvas", "compile_gpu_packet", &[json!(&request)])
        .unwrap()
        .bytes;
    let interaction = session
        .request("interaction", "compile_gpu_packet", &[json!(&request)])
        .unwrap()
        .bytes;
    assert_ne!(
        frame_scene::scope(&canvas),
        frame_scene::scope(&interaction)
    );
    frame_scene::assert_equivalent(&canvas, &interaction);
    session
        .request(
            "interaction",
            "apply_interaction_transforms",
            &[json!(r#"{"r":[1,0,0,1,18,8]}"#)],
        )
        .unwrap();
    assert_eq!(
        canvas,
        session
            .request("canvas", "compile_gpu_packet", &[json!(&request)])
            .unwrap()
            .bytes
    );
    assert_eq!(
        session
            .request(
                "interaction",
                "load_document",
                &[json!(serde_json::to_string(&before).unwrap())]
            )
            .unwrap()
            .metadata["documentFork"],
        false
    );
    session
        .request("interaction", "initialize", &[json!(true)])
        .unwrap();
    assert_eq!(
        session
            .request("interaction", "load_document", &[json!(&input)])
            .unwrap()
            .metadata["documentFork"],
        false
    );
}

#[test]
fn failed_canvas_patch_revokes_native_fork_certificate() {
    let mut session = session();
    assert!(
        session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!("invalid")]
            )
            .is_err()
    );
    assert_eq!(
        session
            .request(
                "interaction",
                "load_document",
                &[json!(document().to_string())]
            )
            .unwrap()
            .metadata["documentFork"],
        false
    );
}

#[test]
fn shared_protocol_dispatches_known_methods_and_rejects_unknown_names() {
    let source =
        include_str!("../../../../../frontend/design-desktop/src/preparation-methods-v1.ts");
    let normalized = source.replace("\r\n", "\n");
    let parse = super::preparation_protocol_source::protocol_json;
    let json = parse(&normalized);
    assert_eq!(parse(&normalized.replace('\n', "\r\n")), json);
    let value: Value = serde_json::from_str(&json).unwrap();
    let listed: Vec<_> = value["methods"]
        .as_array()
        .unwrap()
        .iter()
        .map(|method| method["name"].as_str().unwrap())
        .collect();
    assert_eq!(listed, super::preparation_protocol::PREPARATION_METHODS);
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    for name in super::preparation_protocol::PREPARATION_METHODS {
        let lane = if *name == "interaction_pose_damage" || *name == "apply_interaction_transforms"
        {
            "interaction"
        } else {
            "canvas"
        };
        if let Some(error) = session.request(lane, name, &[]).err() {
            assert_ne!(error, "Unsupported native preparation method", "{name}");
        }
    }
    let receipt = session.lanes[0].receipt.clone();
    assert_eq!(
        session
            .request("canvas", "not-a-method", &[])
            .err()
            .expect("unknown method"),
        "Unsupported native preparation method"
    );
    assert_eq!(
        session
            .request("canvas", "serialize", &[])
            .err()
            .expect("codec method"),
        "Unsupported native preparation method"
    );
    assert_eq!(session.lanes[0].receipt, receipt);
}

#[test]
fn host_font_request_is_empty_without_source_names_and_rejects_arguments() {
    let mut session = session();
    let reply = session.request("canvas", "host_fonts_v1", &[]).unwrap();
    assert_eq!(reply.metadata["encoding"], "u8");
    assert_eq!(reply.bytes, b"[]");
    assert_eq!(
        session
            .request("canvas", "host_fonts_v1", &[json!("unexpected")])
            .err()
            .expect("arguments"),
        "Invalid host font request"
    );
}

#[test]
fn host_platform_font_request_is_empty_without_installed_faces_and_reports_counts() {
    let mut session = session();
    let reply = session
        .request("canvas", "host_platform_fonts_v1", &[])
        .unwrap();
    assert_eq!(reply.metadata["encoding"], "u8");
    assert_eq!(reply.bytes, b"[]");
    assert_eq!(reply.metadata["fontPayload"]["faces"], 0);
    assert_eq!(reply.metadata["fontPayload"]["dropped"], 0);
    assert_eq!(reply.metadata["fontPayload"]["bytes"], 0);
    assert_eq!(
        session
            .request("canvas", "host_platform_fonts_v1", &[json!("unexpected")])
            .err()
            .expect("arguments"),
        "Invalid host platform font request"
    );
}

#[test]
fn interaction_pose_damage_is_readonly_and_rejects_the_canvas_lane() {
    let mut session = session();
    let input = document().to_string();
    session
        .request("interaction", "load_document", &[json!(input)])
        .unwrap();
    let canvas_receipt = session.lanes[0].receipt.clone();
    let interaction_receipt = session.lanes[1].receipt.clone();
    let revision = session.lanes[1].engine.geo_revision;
    let options = json!({"pageId":"p","width":32,"height":32,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic"});
    let before = session
        .request(
            "interaction",
            "render_cpu_frame",
            &[json!(options.to_string()), Value::Null],
        )
        .unwrap()
        .bytes;
    let pose = r#"{"r":[1,0,0,1,22,28]}"#;
    let reply = session
        .request("interaction", "interaction_pose_damage", &[json!(pose)])
        .unwrap();
    assert!(reply.metadata.get("stateReceipt").is_none());
    let damage: Value = serde_json::from_str(reply.metadata["value"].as_str().unwrap()).unwrap();
    assert_eq!(damage["full"], false);
    assert_eq!(damage["translationOnly"], true);
    assert_eq!(session.lanes[1].engine.geo_revision, revision);
    assert_eq!(session.lanes[1].receipt, interaction_receipt);
    assert_eq!(
        session
            .request(
                "interaction",
                "render_cpu_frame",
                &[json!(options.to_string()), Value::Null]
            )
            .unwrap()
            .bytes,
        before
    );
    assert_eq!(
        session
            .request("canvas", "interaction_pose_damage", &[json!(pose)])
            .err()
            .expect("canvas lane"),
        "Invalid interaction transforms"
    );
    assert_eq!(session.lanes[0].receipt, canvas_receipt);
    assert_eq!(session.lanes[1].engine.geo_revision, revision);
}

#[test]
fn native_renewal_compares_float_bits_and_ordered_document_fields() {
    let mut engine = Engine::new();
    let source = document();
    engine.load_document(&source.to_string()).unwrap();
    assert!(
        engine
            .snapshot_static_worker_matching(&source.to_string())
            .is_some()
    );
    let mut different = source.clone();
    different["nodes"]["r"]["transform"][1] = json!(-0.0);
    assert!(
        engine
            .snapshot_static_worker_matching(&different.to_string())
            .is_none()
    );
    different = source.clone();
    different["pages"].as_array_mut().unwrap().reverse();
    assert!(
        engine
            .snapshot_static_worker_matching(&different.to_string())
            .is_none()
    );
    different = source.clone();
    different["nodes"]["r"]["fills"][0]["color"] = json!("#00ff00");
    assert!(
        engine
            .snapshot_static_worker_matching(&different.to_string())
            .is_none()
    );
}

#[test]
fn sibling_interval_option_renders_only_that_slice_and_leaves_the_source() {
    let doc = json!({
        "schemaVersion": 2, "id": "stack", "name": "stack",
        "pages": [{"id": "p", "name": "p", "children": ["frame", "other"], "background": "#eeeeee"}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 180, "height": 120, "clip": true,
                "transform": [1, 0, 0, 1, 10, 10],
                "fills": [{"kind": "solid", "color": "#ffffff"}], "children": ["back", "mid", "front"]},
            "back": {"id": "back", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#ff0000"}]},
            "mid": {"id": "mid", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, 40, 30], "fills": [{"kind": "solid", "color": "#00ff00"}]},
            "front": {"id": "front", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, 70, 20], "fills": [{"kind": "solid", "color": "#0000ff"}]},
            "other": {"id": "other", "kind": "rectangle", "width": 20, "height": 20,
                "transform": [1, 0, 0, 1, 200, 140], "fills": [{"kind": "solid", "color": "#ffff00"}]}
        }
    });
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    session
        .request("canvas", "load_document", &[json!(doc.to_string())])
        .unwrap();
    let full = json!({"pageId":"p","width":220,"height":160,"view":{"x":0.0,"y":0.0,"zoom":1.0},
            "transparent":true,"grid":false,"rasterProfile":"analytic"});
    let before = session
        .request(
            "canvas",
            "render_cpu_frame",
            &[json!(full.to_string()), Value::Null],
        )
        .unwrap()
        .bytes;
    let before_packet = session
        .request("canvas", "compile_gpu_packet", &[json!(full.to_string())])
        .unwrap()
        .bytes;
    let mut scoped_options = full.clone();
    scoped_options["gpuSiblingInterval"] =
        json!({"parent":"frame","start":1,"end":2,"paintParent":false,"clipChildren":false});
    let slice = session
        .request(
            "canvas",
            "render_cpu_frame",
            &[json!(scoped_options.to_string()), Value::Null],
        )
        .unwrap()
        .bytes;
    let slice_packet = session
        .request(
            "canvas",
            "compile_gpu_packet",
            &[json!(scoped_options.to_string())],
        )
        .unwrap()
        .bytes;
    assert_ne!(
        slice_packet, before_packet,
        "GPU packet must compile only the requested sibling interval"
    );
    let mut bare = scoped_options.clone();
    bare.as_object_mut().unwrap().remove("gpuSiblingInterval");
    let mut scoped = session.lanes[0]
        .engine
        .snapshot_sibling_interval("p", "frame", 1, 2, false, false)
        .unwrap();
    let parsed = scoped.parse_options(bare).unwrap();
    let (expected, _) = render_cpu_frame(&mut scoped, &parsed, None).unwrap();
    assert_eq!(
        slice, expected,
        "the option must take the same pixels as the scoped snapshot"
    );
    assert_ne!(slice, before, "the moving slice is not the whole stack");
    let pixel = |buf: &[u8], x: u32, y: u32| {
        let i = ((y * 220 + x) * 4) as usize;
        [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
    };
    assert_eq!(pixel(&slice, 55, 55), [0, 255, 0, 255], "moving layer");
    assert_eq!(
        pixel(&slice, 30, 50),
        [0, 0, 0, 0],
        "earlier sibling stays out of this slice"
    );
    assert_eq!(
        pixel(&slice, 130, 35),
        [0, 0, 0, 0],
        "later sibling stays out of this slice"
    );
    assert_eq!(
        pixel(&slice, 205, 145),
        [0, 0, 0, 0],
        "other page root stays out of this slice"
    );
    let after = session
        .request(
            "canvas",
            "render_cpu_frame",
            &[json!(full.to_string()), Value::Null],
        )
        .unwrap()
        .bytes;
    assert_eq!(
        after, before,
        "interval rendering must not change the source frame"
    );
    let mut rotated = doc.clone();
    rotated["nodes"]["frame"]["transform"] = json!([0.0, 1.0, -1.0, 0.0, 10.0, 10.0]);
    session
        .request("canvas", "load_document", &[json!(rotated.to_string())])
        .unwrap();
    let error = match session.request(
        "canvas",
        "render_cpu_frame",
        &[json!(scoped_options.to_string()), Value::Null],
    ) {
        Err(error) => error,
        Ok(_) => panic!("rotated parent must not render a sibling interval"),
    };
    assert!(error.contains("not an isolated"), "{error}");
}

#[test]
fn compact_transforms_patch_matches_full_node_patch_and_rejects_invalid_entries() {
    let mut compact_session = session();
    let mut full_session = session();
    let before: crate::scene::Document = serde_json::from_value(document()).unwrap();
    let mut after = before.clone();
    after.nodes.get_mut("r").unwrap().transform =
        crate::math::Transform([1.0, 0.0, 0.0, 1.0, 24.0, 14.0]);
    let full_patch = crate::editing::DocumentPatch::between(&before, &after).unwrap();

    let compact_reply = compact_session
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(r#"{"transforms":{"r":[1,0,0,1,24,14]}}"#)],
        )
        .unwrap();
    let full_reply = full_session
        .request(
            "canvas",
            "apply_document_patch_with_damage",
            &[json!(serde_json::to_string(&full_patch).unwrap())],
        )
        .unwrap();
    assert_eq!(
        compact_reply.metadata["value"],
        full_reply.metadata["value"]
    );

    let opts = options().to_string();
    assert_eq!(
        compact_session
            .request("canvas", "render_cpu_frame", &[json!(&opts), Value::Null])
            .unwrap()
            .bytes,
        full_session
            .request("canvas", "render_cpu_frame", &[json!(&opts), Value::Null])
            .unwrap()
            .bytes,
    );
    assert!(
        compact_session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(r#"{"transforms":{}}"#)]
            )
            .is_err()
    );
    assert!(
        compact_session
            .request(
                "canvas",
                "apply_document_patch_with_damage",
                &[json!(r#"{"transforms":{"missing":[1,0,0,1,0,0]}}"#)]
            )
            .is_err()
    );
}

#[cfg(not(target_arch = "wasm32"))]
fn bundled_font_bytes(relative: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../../frontend/design-client/public/fonts/{relative}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

#[cfg(not(target_arch = "wasm32"))]
fn platform_fallback_fixture() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("preparation-font-sharing-{}", session_owner()));
    std::fs::create_dir_all(&dir).unwrap();
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let target = dir.join("fallback-cjk.ttf");
    if std::fs::hard_link(&source, &target).is_err() {
        std::fs::copy(&source, &target).unwrap();
    }
    dir
}

fn text_document(text: &str) -> Value {
    json!({"schemaVersion":16,"id":"preparation-font-sharing","name":"preparation font sharing",
            "pages":[{"id":"p","name":"p","children":["t"],"background":"#ffffff"}],
            "nodes":{"t":{"id":"t","kind":"text","text":text,"fontSize":36,
                "width":140,"height":64,"transform":[1,0,0,1,8,4],
                "textStyle":{"fontId":"default"},
                "fills":[{"kind":"solid","color":"#111111"}]}},
            "fonts":{}})
}

#[cfg(not(target_arch = "wasm32"))]
fn glyph_font_ids(session: &Preparation, lane: usize) -> Vec<(u16, String)> {
    let engine = &session.lanes[lane].engine;
    let node = engine.authored_document().unwrap().nodes.get("t").unwrap();
    let layout = engine.fonts.node_measure(node, None).unwrap();
    layout
        .glyphs
        .iter()
        .map(|glyph| (glyph.id, glyph.font_id.clone()))
        .collect()
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn pristine_lane_font_configuration_shares_allocations_and_matches_per_lane_baseline() {
    let primary = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let dir = platform_fallback_fixture();
    let spec = json!({"dirs": [dir], "families": ["Noto Sans SC"]}).to_string();

    let mut shared = Preparation::new(&primary).unwrap();
    let mut baseline = Preparation::new(&primary).unwrap();
    for lane in &mut baseline.lanes {
        lane.engine.fonts.enable_local_sketch_ui();
    }
    for lane in &mut baseline.lanes {
        lane.engine.fonts.enable_local_source_fonts();
    }
    let first = baseline.lanes[0]
        .engine
        .fonts
        .install_platform_fallbacks_json(&spec);
    let second = baseline.lanes[1]
        .engine
        .fonts
        .install_platform_fallbacks_json(&spec);
    assert_eq!((first, second), (1, 1));

    shared.enable_local_sketch_ui();
    shared.enable_local_source_fonts();
    assert_eq!(shared.install_platform_fallbacks_json(&spec), 2 * first);
    assert!(shared.lanes[0].engine.fonts.local_source_fonts_enabled());
    assert!(shared.lanes[1].engine.fonts.local_source_fonts_enabled());
    assert!(
        shared.lanes[0]
            .engine
            .fonts
            .shares_font_allocations(&shared.lanes[1].engine.fonts)
    );
    assert!(
        shared.lanes[0].engine.fonts.source_stamp() == shared.lanes[1].engine.fonts.source_stamp()
    );
    let (canvas_default, _, _) = shared.lanes[0]
        .engine
        .fonts
        .owned_face_bytes("default")
        .unwrap();
    let (interaction_default, _, _) = shared.lanes[1]
        .engine
        .fonts
        .owned_face_bytes("default")
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(
        &canvas_default,
        &interaction_default
    ));
    assert!(
        !baseline.lanes[0]
            .engine
            .fonts
            .shares_font_allocations(&baseline.lanes[1].engine.fonts)
    );

    let document = text_document("你").to_string();
    for lane in ["interaction", "canvas"] {
        shared
            .request(lane, "load_document", &[json!(document.as_str())])
            .unwrap();
        baseline
            .request(lane, "load_document", &[json!(document.as_str())])
            .unwrap();
    }
    let shared_canvas = glyph_font_ids(&shared, 0);
    assert_eq!(shared_canvas, glyph_font_ids(&shared, 1));
    assert_eq!(shared_canvas, glyph_font_ids(&baseline, 0));
    assert_eq!(shared_canvas, glyph_font_ids(&baseline, 1));
    assert!(
        shared_canvas
            .iter()
            .all(|(_, font_id)| font_id.starts_with("\0host:")),
        "{shared_canvas:?}"
    );
    assert!(
        shared.lanes[0]
            .engine
            .fonts
            .shares_font_allocations(&shared.lanes[1].engine.fonts)
    );

    let options = json!({"pageId":"p","width":144,"height":72,"view":{"x":0,"y":0,"zoom":1},
        "rasterProfile":"analytic"})
    .to_string();
    let mut frames = Vec::new();
    for session in [&mut shared, &mut baseline] {
        for lane in ["interaction", "canvas"] {
            frames.push(
                session
                    .request(lane, "render_png", &[json!(options.as_str())])
                    .unwrap()
                    .bytes,
            );
        }
    }
    assert_eq!(frames.len(), 4);
    assert!(frames.iter().all(|frame| frame == &frames[0]));
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn non_pristine_interaction_lane_keeps_embedded_fonts_and_configures_each_lane() {
    use base64::Engine as _;

    let primary = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let mut document = text_document("Hello");
    document["nodes"]["t"]["textStyle"]["fontId"] = json!("embedded");
    document["fonts"] = json!({
        "embedded": {
            "family": "ABeeZee",
            "data": base64::engine::general_purpose::STANDARD.encode(&primary),
            "index": 0
        }
    });
    let document = document.to_string();
    let options = json!({"pageId":"p","width":144,"height":72,"view":{"x":0,"y":0,"zoom":1},
        "rasterProfile":"analytic"})
    .to_string();
    let mut session = Preparation::new(&primary).unwrap();
    session
        .request("interaction", "load_document", &[json!(document.as_str())])
        .unwrap();
    assert!(session.sequence > 0);
    let receipt = session.lanes[1].receipt.clone();
    assert!(receipt.is_some());
    let before_ids = glyph_font_ids(&session, 1);
    assert!(
        before_ids.iter().all(|(_, font_id)| font_id == "embedded"),
        "{before_ids:?}"
    );
    let before = session
        .request("interaction", "render_png", &[json!(options.as_str())])
        .unwrap()
        .bytes;

    session.enable_local_sketch_ui();
    session.enable_local_source_fonts();
    assert_eq!(session.lanes[1].receipt, receipt);
    assert_eq!(session.lanes[1].source.as_deref(), Some(document.as_str()));
    assert!(session.lanes[1].reusable);
    assert!(session.lanes[1].engine.authored_document().is_some());
    assert!(session.lanes[0].engine.fonts.local_source_fonts_enabled());
    assert!(session.lanes[1].engine.fonts.local_source_fonts_enabled());
    assert!(
        session.lanes[0].engine.fonts.source_stamp()
            != session.lanes[1].engine.fonts.source_stamp()
    );
    assert!(
        !session.lanes[0]
            .engine
            .fonts
            .shares_font_allocations(&session.lanes[1].engine.fonts)
    );
    assert_eq!(glyph_font_ids(&session, 1), before_ids);
    assert_eq!(
        session
            .request("interaction", "render_png", &[json!(options.as_str())])
            .unwrap()
            .bytes,
        before
    );

    let dir = platform_fallback_fixture();
    let spec = json!({"dirs": [dir], "families": ["Noto Sans SC"]}).to_string();
    assert_eq!(session.install_platform_fallbacks_json(&spec), 2);
    assert!(
        !session.lanes[0]
            .engine
            .fonts
            .shares_font_allocations(&session.lanes[1].engine.fonts)
    );
    assert_eq!(glyph_font_ids(&session, 1), before_ids);
    assert_eq!(
        session
            .request("interaction", "render_png", &[json!(options.as_str())])
            .unwrap()
            .bytes,
        before
    );
    let canvas = session
        .request("canvas", "host_platform_fonts_v1", &[])
        .unwrap();
    let interaction = session
        .request("interaction", "host_platform_fonts_v1", &[])
        .unwrap();
    assert_eq!(canvas.bytes, interaction.bytes);
    assert_eq!(canvas.metadata["fontPayload"]["faces"], 1);
    assert_eq!(interaction.metadata["fontPayload"]["faces"], 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn shared_raster_page_switch_renders_current_page_without_stale_revision() {
    let doc = json!({
        "schemaVersion": 15, "id": "shared-raster-pages", "name": "shared raster pages",
        "pages": [
            {"id": "cover", "name": "Cover", "children": ["cover-root"], "background": "#ffffff"},
            {"id": "typography", "name": "Typography", "children": ["type-root"], "background": "#eeeeee"}
        ],
        "designSystem": {"rasterAssets": {"fd-raster:00000000-0000-4000-8000-000000000001": "data:image/png;base64,iVBORw0KGgo="}},
        "nodes": {
            "cover-root": {"id":"cover-root","kind":"rectangle","width":32,"height":32,
                "transform":[1,0,0,1,4,4],"fills":[{"kind":"solid","color":"#ff0000"}]},
            "type-root": {"id":"type-root","kind":"rectangle","width":32,"height":32,
                "transform":[1,0,0,1,8,8],"fills":[{"kind":"solid","color":"#0000ff"}]}
        }
    });
    let mut session = Preparation {
        lanes: [Lane::default(), Lane::default()],
        owner: session_owner(),
        sequence: 0,
        operation: 0,
    };
    session
        .request("canvas", "load_document", &[json!(doc.to_string())])
        .unwrap();
    let pixel = |bytes: &[u8], x: usize, y: usize| -> [u8; 4] {
        let offset = (y * 64 + x) * 4;
        bytes[offset..offset + 4].try_into().unwrap()
    };
    let expected = |page: &str| -> [u8; 4] {
        if page == "cover" {
            [255, 0, 0, 255]
        } else {
            [0, 0, 255, 255]
        }
    };
    let mut first = std::collections::BTreeMap::new();
    for profile in ["analytic", "figmaSubpixel", "figma"] {
        for page in ["cover", "typography", "cover", "typography"] {
            let opts = json!({"pageId":page,"width":64,"height":64,
                "view":{"x":0,"y":0,"zoom":1},"rasterProfile":profile});
            let reply = session
                .request(
                    "canvas",
                    "render_cpu_frame",
                    &[json!(opts.to_string()), Value::Null],
                )
                .unwrap_or_else(|error| panic!("profile {profile} page {page}: {error}"));
            assert_eq!(reply.bytes.len(), 64 * 64 * 4);
            assert_eq!(
                pixel(&reply.bytes, 20, 20),
                expected(page),
                "profile {profile} page {page} draws its own layer"
            );
            assert_eq!(
                pixel(&reply.bytes, 0, 0),
                if page == "cover" {
                    [255, 255, 255, 255]
                } else {
                    [238, 238, 238, 255]
                },
                "profile {profile} page {page} draws its own background"
            );
            let key = (profile, page);
            if let Some(previous) = first.get(&key) {
                assert_eq!(
                    &reply.bytes, previous,
                    "profile {profile} page {page} stays stable on revisit"
                );
            } else {
                first.insert(key, reply.bytes);
            }
        }
    }
}

/// A source snapshot adds an identity pass-through stage around its one
/// material root. Its CPU pixels must match the same authored content without
/// the synthetic stage, including the real 117 high-zoom backdrop cases.
#[cfg(not(target_arch = "wasm32"))]
#[test]
fn native_analytic_neutral_source_stage_preserves_117_pixels() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let source = std::fs::read(root.join("testing/fixtures/user-regression-20261109/117.sketch")).unwrap();
    let font = std::fs::read(root.join("frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap();
    let ordinary = crate::interop::import_sketch_report(&source).unwrap().document;
    assert_eq!(ordinary.pages[0].children.len(), 1);
    let mut wrapped = ordinary.clone();
    let id = "20261224-0000-4000-8000-000000005798";
    let mut stage = crate::facet::sample_node(id, "frame");
    stage.transform = crate::math::Transform::default();
    stage.width = 2178.; stage.height = 1336.;
    stage.fills.clear(); stage.strokes.clear(); stage.effects.clear();
    stage.clip = false; stage.blend = "pass-through".into();
    stage.children = wrapped.pages[0].children.clone();
    assert!(wrapped.nodes.insert(id.into(), stage).is_none());
    wrapped.pages[0].children = vec![id.into()];
    let render = |doc: &crate::scene::Document| {
        let mut native = Preparation::new(&font).unwrap();
        native.request("canvas", "load_document", &[json!(serde_json::to_string(doc).unwrap())]).unwrap();
        [46.7, 93.4].map(|z| {
            let options = json!({"pageId":doc.pages[0].id,"width":934,"height":640,"transparent":false,
                "grid":false,"rasterProfile":"analytic","view":{"x":467.-715.*z+0.375,"y":320.-623.*z,"zoom":z}});
            let out = frame(&mut native, &options, Value::Null);
            assert_eq!(out.bytes.len(), 934 * 640 * 4);
            out.bytes
        })
    };
    assert_eq!(render(&ordinary), render(&wrapped));
}
