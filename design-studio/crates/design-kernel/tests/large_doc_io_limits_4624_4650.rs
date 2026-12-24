//! Regression coverage for #4624 (large Sketch repeated-bitmap deduplication and
//! descriptive entry-byte limit error) and #4650 (large Figma Draw round-trip
//! fidelity, VARIABLE_SET merging/disambiguation, COMPONENT_SET missing-axis
//! normalization, vectorGeometry instance override encoding, and Stored images).
use base64::Engine;
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

fn guid(s: u64, l: u64) -> Value {
    json!({"sessionID": s, "localID": l})
}

fn canvas_tree(mut extra: Vec<Value>) -> Value {
    let mut changes = vec![
        json!({"guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"}),
        json!({"guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(0, 0), "position": "a"}}),
    ];
    changes.append(&mut extra);
    json!({"nodeChanges": changes})
}

fn large_deterministic_png(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, width, height);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header().expect("png header");
        let mut pixels = vec![0u8; (width * height * 3) as usize];
        let mut state: u32 = 0x1234_5678;
        for byte in &mut pixels {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *byte = (state >> 24) as u8;
        }
        writer.write_image_data(&pixels).expect("png pixels");
    }
    out
}

fn build_sketch_zip(files: Vec<(&str, Vec<u8>)>) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in files {
            zip.start_file(name, opts).expect("start zip entry");
            zip.write_all(&bytes).expect("write zip entry");
        }
        zip.finish().expect("finish zip");
    }
    buf
}

fn encode_simple_line_blob(x0: f32, y0: f32, x1: f32, y1: f32) -> Vec<u8> {
    // Figma vectorNetworkBlob binary format:
    // u32 vertexCount, u32 segmentCount, u32 regionCount,
    // vertices: (u32 styleID, f32 x, f32 y) * vertexCount,
    // segments: (u32 styleID, u32 startVertex, f32 startDx, f32 startDy,
    //            u32 endVertex, f32 endDx, f32 endDy) * segmentCount
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&2u32.to_le_bytes());
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    // v0
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&x0.to_le_bytes());
    bytes.extend_from_slice(&y0.to_le_bytes());
    // v1
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&x1.to_le_bytes());
    bytes.extend_from_slice(&y1.to_le_bytes());
    // seg0
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&0f32.to_le_bytes());
    bytes.extend_from_slice(&0f32.to_le_bytes());
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&0f32.to_le_bytes());
    bytes.extend_from_slice(&0f32.to_le_bytes());
    bytes
}

#[test]
fn issue_4624_sketch_repeated_bitmap_deduplication_keeps_json_compact_and_roundtrips() {
    let png = large_deterministic_png(512, 512);
    assert!(
        png.len() > 700_000,
        "synthetic PNG must exceed 700 KiB to trigger >8 MiB repeated-raster threshold"
    );
    let mut layers = Vec::new();
    for idx in 0..14 {
        layers.push(json!({
            "_class": "bitmap",
            "do_objectID": format!("BMP-{idx:02}"),
            "name": format!("Photo {idx}"),
            "isVisible": true,
            "booleanOperation": -1,
            "frame": {"_class": "rect", "x": (idx * 20) as f64, "y": 0.0, "width": 100.0, "height": 100.0},
            "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/shared.png"},
            "style": {"_class": "style", "fills": [], "borders": []}
        }));
    }
    let page_json = serde_json::to_vec(&json!({
        "_class": "page",
        "do_objectID": "PAGE-1",
        "name": "Page 1",
        "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 800.0, "height": 600.0},
        "layers": layers
    }))
    .unwrap();
    let doc_json = serde_json::to_vec(&json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}]
    }))
    .unwrap();
    let meta_json = serde_json::to_vec(&json!({"appVersion": "101", "version": 150})).unwrap();
    let archive = build_sketch_zip(vec![
        ("document.json", doc_json),
        ("meta.json", meta_json),
        ("pages/PAGE-1.json", page_json),
        ("images/shared.png", png.clone()),
    ]);

    let report = interop::import_sketch_report(&archive).expect("import repeated bitmap sketch");
    let doc = report.document;
    let assets = &doc
        .design_system
        .as_ref()
        .expect("design_system present")
        .raster_assets;
    assert_eq!(
        assets.len(),
        1,
        "all 14 bitmap fills must share one raster asset"
    );
    for idx in 0..14 {
        let node = &doc.nodes[&format!("BMP-{idx:02}")];
        assert!(
            node.fills[0]
                .image
                .as_deref()
                .is_some_and(|uri| uri.starts_with("fd-raster:")),
            "layer BMP-{idx:02} must reference shared fd-raster asset"
        );
    }

    let serialized_len = serde_json::to_vec(&doc).unwrap().len();
    let naive_base64_len = (png.len() * 4 / 3) * 14;
    assert!(
        serialized_len < naive_base64_len / 4,
        "deduplicated JSON ({serialized_len} B) must be far smaller than naive inline copies ({naive_base64_len} B)"
    );

    doc.validate().expect("deduplicated doc validates");
    let exported = interop::export_sketch(&doc).expect("export_sketch with fd-raster assets");
    let reopened = interop::import_sketch_report(&exported).expect("reimport exported sketch");
    assert_eq!(reopened.document.nodes.len(), doc.nodes.len());
}

#[test]
fn issue_4624_fd_raster_in_instance_overrides_and_paint_styles_exports_cleanly() {
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
    let data_uri = format!("data:image/png;base64,{png_b64}");
    let asset_ref = "fd-raster:00000000-0000-4000-8000-000000000001";
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "materialize-test",
        "name": "Materialize",
        "pages": [{"id": "p1", "name": "P1", "background": "#ffffff", "children": ["master", "inst"]}],
        "designSystem": {
            "rasterAssets": { (asset_ref): data_uri },
            "styles": {
                "st-fill": {
                    "name": "Img Fill",
                    "kind": "paint",
                    "value": [{"kind": "image", "color": "#ffffff", "image": asset_ref}]
                }
            }
        },
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "width": 40, "height": 40,
                "component": {"properties": {}},
                "children": ["child"]
            },
            "child": {
                "id": "child", "kind": "rectangle", "width": 20, "height": 20,
                "componentKey": "k-child",
                "fills": [{"kind": "solid", "color": "#cccccc"}]
            },
            "inst": {
                "id": "inst", "kind": "frame", "width": 40, "height": 40,
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "k-child": {
                            "fills": [{"kind": "image", "color": "#ffffff", "image": asset_ref}]
                        }
                    }
                }
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid before export");
    let fig_bytes =
        fig::export_fig(&doc).expect("export_fig resolves fd-raster in overrides & styles");
    let reopened = fig::import_fig_native(&fig_bytes).expect("reopen exported .fig");
    reopened.validate().expect("reopened .fig validates");
    let style = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|s| s.name == "Img Fill")
        .expect("paint style survives roundtrip");
    assert!(
        style.value[0]["image"]
            .as_str()
            .is_some_and(|u| u.starts_with("data:image/png;base64,")),
        "resolved style image must survive export: {:?}",
        style.value
    );
}

#[test]
fn issue_4624_sketch_entry_bytes_limit_message_preserves_prefix_and_reports_hint() {
    // A fixed 325 MiB entry can be inside the host budget and trigger the
    // independent ratio check instead. Cross the actual entry limit by the
    // smallest whole MiB, streaming one reusable chunk into the real codec.
    let limit = futureox_design_formats::sketch::archive::max_entry_bytes();
    let mib = 1024 * 1024;
    assert!(limit <= 1024 * mib);
    let entry_mib = limit / mib + 1;
    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(1));
        zip.start_file("document.json", opts).unwrap();
        zip.write_all(b"{}").unwrap();
        zip.start_file("pages/HUGE.json", opts).unwrap();
        let chunk = vec![b' '; mib as usize];
        for _ in 0..entry_mib {
            zip.write_all(&chunk).unwrap();
        }
        zip.finish().unwrap();
    }
    let err = interop::import_sketch(&buf)
        .expect_err("oversize page must fail entry-bytes limit")
        .to_string();
    assert!(
        err.contains(r#"Sketch archive: Limit("entry bytes")"#),
        "must preserve App.tsx routing prefix, got: {err}"
    );
    assert!(
        err.contains(&format!("expands to {entry_mib}.0 MiB"))
            && err.contains("Open large JSON / Sketch"),
        "must explain expanded MiB and large-document open hint, got: {err}"
    );
}

#[test]
fn issue_4650_fig_duplicate_variable_sets_merge_and_disambiguate_names() {
    let canvas = canvas_tree(vec![
        // Same external library collection key seen twice: first older snapshot with 1 mode,
        // second newer snapshot with 2 modes — should merge without emitting duplicate notes.
        json!({
            "guid": guid(1, 10), "type": "VARIABLE_SET", "name": "Typography",
            "parentIndex": {"guid": guid(0, 0), "position": "b"},
            "key": "lib-typo-key-1",
            "sourceLibraryKey": "ext-lib-a",
            "version": "1:1",
            "variableSetModes": [{"id": guid(1, 1), "name": "Compact"}]
        }),
        json!({
            "guid": guid(1, 11), "type": "VARIABLE_SET", "name": "Typography",
            "parentIndex": {"guid": guid(0, 0), "position": "c"},
            "key": "lib-typo-key-1",
            "sourceLibraryKey": "ext-lib-a",
            "version": "1:5",
            "variableSetModes": [
                {"id": guid(1, 1), "name": "Compact"},
                {"id": guid(1, 2), "name": "Spacious"}
            ]
        }),
        // Distinct external library collection that happens to share the display name "Typography".
        json!({
            "guid": guid(1, 12), "type": "VARIABLE_SET", "name": "Typography",
            "parentIndex": {"guid": guid(0, 0), "position": "d"},
            "key": "lib-typo-key-2",
            "sourceLibraryKey": "ext-lib-b",
            "variableSetModes": [{"id": guid(2, 1), "name": "Mode 1"}]
        }),
    ]);
    let doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let system = doc.design_system.as_ref().unwrap();
    assert_eq!(system.collections.len(), 2);
    let mut names: Vec<&str> = system
        .collections
        .values()
        .map(|c| c.name.as_str())
        .collect();
    names.sort();
    assert_eq!(names, vec!["Typography", "Typography (2)"]);
    let merged = system
        .collections
        .values()
        .find(|c| c.name == "Typography")
        .unwrap();
    assert_eq!(merged.modes.len(), 2);
    let notes = system
        .sketch_containers
        .get("figDocument")
        .and_then(|v| v.get("notes"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    assert!(
        !notes.iter().any(|n| n
            .as_str()
            .is_some_and(|s| s.contains("duplicate VARIABLE_SET"))),
        "duplicate VARIABLE_SET snapshots must merge quietly without spam notes: {notes:?}"
    );
}

#[test]
fn issue_4650_fig_component_set_missing_axis_defaults_instead_of_downgrade() {
    let canvas = canvas_tree(vec![
        json!({
            "guid": guid(1, 10), "type": "FRAME", "name": "Icons", "isStateGroup": true,
            "parentIndex": {"guid": guid(0, 1), "position": "a"},
            "size": {"x": 120, "y": 60}
        }),
        json!({
            "guid": guid(1, 11), "type": "SYMBOL", "name": "Size=Small",
            "parentIndex": {"guid": guid(1, 10), "position": "a"},
            "size": {"x": 24, "y": 24}
        }),
        json!({
            "guid": guid(1, 12), "type": "SYMBOL", "name": "Size=Large, Style=Filled",
            "parentIndex": {"guid": guid(1, 10), "position": "b"},
            "size": {"x": 32, "y": 32}
        }),
    ]);
    let doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let set = &doc.nodes["fig-1-10"];
    assert!(set.component_set, "Icons component set must not downgrade");
    let small = &doc.nodes["fig-1-11"].component.as_ref().unwrap().variants;
    assert_eq!(small.get("Size").map(String::as_str), Some("Small"));
    assert_eq!(small.get("Style").map(String::as_str), Some("Default"));
    let large = &doc.nodes["fig-1-12"].component.as_ref().unwrap().variants;
    assert_eq!(large.get("Size").map(String::as_str), Some("Large"));
    assert_eq!(large.get("Style").map(String::as_str), Some("Filled"));
}

fn encode_closed_square_blob(size: f32) -> Vec<u8> {
    let mut bytes = Vec::new();
    // 4 vertices, 4 segments, 1 region
    bytes.extend_from_slice(&4u32.to_le_bytes());
    bytes.extend_from_slice(&4u32.to_le_bytes());
    bytes.extend_from_slice(&1u32.to_le_bytes());
    for (x, y) in [(0.0f32, 0.0f32), (size, 0.0), (size, size), (0.0, size)] {
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&x.to_le_bytes());
        bytes.extend_from_slice(&y.to_le_bytes());
    }
    for (a, b) in [(0u32, 1u32), (1, 2), (2, 3), (3, 0)] {
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&a.to_le_bytes());
        bytes.extend_from_slice(&0f32.to_le_bytes());
        bytes.extend_from_slice(&0f32.to_le_bytes());
        bytes.extend_from_slice(&b.to_le_bytes());
        bytes.extend_from_slice(&0f32.to_le_bytes());
        bytes.extend_from_slice(&0f32.to_le_bytes());
    }
    // region 0: styleID=0, loopCount=1, loop0 segCount=4, segs=[0,1,2,3]
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&4u32.to_le_bytes());
    for s in 0u32..4 {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    bytes
}

#[test]
fn issue_4650_fig_draw_features_and_vector_geometry_override_strict_roundtrip() {
    let line_blob = encode_simple_line_blob(0.0, 10.0, 120.0, 10.0);
    let override_blob = encode_simple_line_blob(0.0, 0.0, 40.0, 40.0);
    let brush_blob = encode_closed_square_blob(12.0);
    let canvas = canvas_tree(vec![
        // Internal canvas hosting a BRUSH master.
        json!({
            "guid": guid(0, 2), "phase": "CREATED", "type": "CANVAS",
            "name": "Internal Only Canvas", "internalOnly": true,
            "parentIndex": {"guid": guid(0, 0), "position": "b"}
        }),
        json!({
            "guid": guid(2, 1), "type": "BRUSH", "name": "Dot Brush",
            "brushType": "SCATTER",
            "parentIndex": {"guid": guid(0, 2), "position": "a"},
            "size": {"x": 12, "y": 12},
            "vectorData": {"vectorNetworkBlob": 2}
        }),
        // 1) TEXT_PATH with vectorData + textPathStart
        json!({
            "guid": guid(1, 20), "type": "TEXT_PATH", "name": "Curved Label",
            "parentIndex": {"guid": guid(0, 1), "position": "a"},
            "size": {"x": 120, "y": 30},
            "fontSize": 16,
            "textData": {"characters": "Draw Path"},
            "textPathStart": {"segment": 0, "tValue": 0.25, "forward": true},
            "vectorData": {"vectorNetworkBlob": 0}
        }),
        // 2) Vector with parametric scatter brush stroke
        json!({
            "guid": guid(1, 21), "type": "VECTOR", "name": "Brushed Stroke",
            "parentIndex": {"guid": guid(0, 1), "position": "b"},
            "size": {"x": 120, "y": 20},
            "strokeWeight": 6.0,
            "strokePaints": [{"type": "SOLID", "color": {"r": 0.1, "g": 0.2, "b": 0.9, "a": 1.0}}],
            "strokeBrushGuid": guid(2, 1),
            "scatterStrokeSettings": {
                "gap": 0.4, "wiggle": 0.1, "sizeJitter": 0.15,
                "angularJitter": 0.2, "rotation": 0.0
            },
            "vectorData": {"vectorNetworkBlob": 0}
        }),
        // 3) TRANSFORM repeat wrapper
        json!({
            "guid": guid(1, 22), "type": "TRANSFORM", "name": "Repeated Group",
            "parentIndex": {"guid": guid(0, 1), "position": "c"},
            "size": {"x": 120, "y": 40},
            "transformModifiers": [{
                "type": "REPEAT",
                "visible": true,
                "repeatType": "LINEAR",
                "axis": "X",
                "count": 4,
                "offset": {"value": 24.0, "units": "RAW"}
            }]
        }),
        json!({
            "guid": guid(1, 23), "type": "RECTANGLE", "name": "Tile",
            "parentIndex": {"guid": guid(1, 22), "position": "a"},
            "size": {"x": 16, "y": 16},
            "fillPaints": [{"type": "SOLID", "color": {"r": 0.9, "g": 0.3, "b": 0.1, "a": 1.0}}]
        }),
        // 4) Component + Instance with vector override
        json!({
            "guid": guid(1, 30), "type": "SYMBOL", "name": "IconMaster",
            "parentIndex": {"guid": guid(0, 1), "position": "d"},
            "size": {"x": 40, "y": 40}
        }),
        json!({
            "guid": guid(1, 31), "type": "VECTOR", "name": "Glyph",
            "parentIndex": {"guid": guid(1, 30), "position": "a"},
            "size": {"x": 40, "y": 40},
            "strokeWeight": 2.0,
            "strokePaints": [{"type": "SOLID", "color": {"r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0}}],
            "vectorData": {"vectorNetworkBlob": 0}
        }),
        json!({
            "guid": guid(1, 32), "type": "INSTANCE", "name": "IconInstance",
            "parentIndex": {"guid": guid(0, 1), "position": "e"},
            "symbolData": {
                "symbolID": guid(1, 30),
                "symbolOverrides": [{
                    "guidPath": {"guids": [guid(1, 31)]},
                    "vectorData": {"vectorNetworkBlob": 1}
                }]
            },
            "size": {"x": 40, "y": 40}
        }),
    ]);

    let doc = fig::document_from_canvas(
        &canvas,
        BTreeMap::new(),
        vec![line_blob, override_blob, brush_blob],
    )
    .expect("import Draw canvas");
    doc.validate().expect("imported Draw doc validates");
    assert!(doc.nodes["fig-1-20"].text_path.is_some());
    assert!(doc.nodes["fig-1-21"].vector_brush.is_some());
    assert!(doc.nodes["fig-1-23"].repeat.is_some());

    // Strict export must succeed with zero refusals and round-trip cleanly.
    let bytes = fig::export_fig(&doc).expect("strict export_fig must preserve .fig Draw features");
    let reopened = fig::import_fig_native(&bytes).expect("reopen strict Draw .fig");
    reopened.validate().expect("reopened Draw .fig validates");
    assert!(
        reopened
            .nodes
            .values()
            .any(|n| n.name == "Curved Label" && n.text_path.is_some()),
        "TEXT_PATH must survive strict .fig roundtrip"
    );
    assert!(
        reopened
            .nodes
            .values()
            .any(|n| n.name == "Brushed Stroke" && n.vector_brush.is_some()),
        "BRUSH parametric stroke must survive strict .fig roundtrip"
    );
    assert!(
        reopened.nodes.values().any(|n| n.name == "Tile"
            && n.repeat
                .as_ref()
                .is_some_and(|r| r.translation.x == 24. && r.translation.y == 0.)),
        "TRANSFORM repeat must survive strict .fig roundtrip"
    );

    // Relaxed export must report zero discarded features for .fig-source Draw nodes.
    let (_relaxed_bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("relaxed export_fig");
    assert!(
        discarded.is_empty(),
        "expected no discards, got: {discarded:?}"
    );

    // Conversely, newly authored Futureox repeat (without .fig provenance) must STILL
    // fail closed under strict export_fig (preserving #4404 contract).
    let authored_repeat: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "authored-repeat",
        "name": "Authored Repeat",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["tile"]}],
        "nodes": {
            "tile": {
                "id": "tile", "kind": "rectangle", "name": "Tile", "width": 20, "height": 20,
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "repeat": {"count": 3, "translation": {"x": 24, "y": 0}, "pivot": {"x": 0, "y": 0}, "rotation": 0, "scale": {"x": 1, "y": 1}}
            }
        }
    }))
    .unwrap();
    authored_repeat.validate().unwrap();
    assert!(
        fig::export_fig(&authored_repeat).is_err(),
        "newly authored Futureox repeat must remain strict-refused"
    );
    let (_out, authored_discarded) = fig::export_fig_relaxed(&authored_repeat, None).unwrap();
    assert!(!authored_discarded.is_empty());
}

#[test]
fn issue_4650_fig_export_stores_images_uncompressed() {
    let png = base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==")
        .unwrap();
    let data_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    );
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "stored-img",
        "name": "Stored Img",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 20, "height": 20,
                "fills": [{"kind": "image", "color": "#ffffff", "fit": "cover", "image": data_url}]
            }
        }
    }))
    .unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut found_image = false;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).unwrap();
        if entry.name().ok().is_some_and(|n| n.starts_with("images/")) {
            found_image = true;
            assert_eq!(
                entry.compression(),
                zip::CompressionMethod::Stored,
                "images/* entries must use CompressionMethod::Stored to avoid wasting CPU on pre-compressed rasters"
            );
        }
    }
    assert!(
        found_image,
        "expected at least one images/* entry in exported .fig"
    );
}
