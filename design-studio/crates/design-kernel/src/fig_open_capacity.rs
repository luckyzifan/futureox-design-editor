//! Capacity probes for real FIG files. The desktop picker is TypeScript; the
//! expanded editable model is admitted here.
use sha2::{Digest, Sha256};

fn rectangles(count: usize) -> crate::scene::Document {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::with_capacity(count);
    for index in 0..count {
        let id = format!("n{index}");
        children.push(id.clone());
        nodes.insert(
            id.clone(),
            serde_json::json!({
                "id": id, "name": id, "kind": "rectangle", "width": 8, "height": 8,
                "transform": [1, 0, 0, 1, 0, 0]
            }),
        );
    }
    serde_json::from_value(serde_json::json!({
        "schemaVersion": 1, "id": "d", "name": "vectors",
        "pages": [{"id": "page", "name": "V20000", "background": "#ffffff", "children": children}],
        "nodes": nodes
    }))
    .unwrap()
}

#[test]
fn twenty_thousand_vector_leaves_are_not_a_fixed_product_quota() {
    // Issue #1339 counts 20,000 vector leaves plus groups, the other page and
    // containers. A flat 20,001-node page is the lower bound of that file.
    let doc = rectangles(20_001);
    doc.validate()
        .expect("session node allowance must admit 20,001 rectangles");
    assert_eq!(doc.nodes.len(), 20_001);
}

#[test]
fn node_allowance_still_rejects_one_past_the_session_limit() {
    const CHILD: &str = "FIG_NODE_LIMIT_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fig_open_capacity::node_allowance_still_rejects_one_past_the_session_limit",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (1000u64 * 4096).to_string())
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(text.contains("node allowance child"), "{text}");
        return;
    }
    eprintln!("node allowance child");
    assert_eq!(crate::capacity::node_limit(), 1000);
    let doc = rectangles(1001);
    let error = doc.validate().unwrap_err();
    assert!(error.contains("DOCUMENT_RESOURCE_LIMIT"), "{error}");
}

#[test]
fn gold_preview_expansion_is_measured_against_the_desktop_allowance() {
    const CHILD: &str = "FIG_GOLD_PREVIEW_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "fig_open_capacity::gold_preview_expansion_is_measured_against_the_desktop_allowance", "--nocapture"])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (1024u64 * 1024 * 1024).to_string())
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(
            text.contains("gold-preview imported=") || text.contains("gold-preview fixture absent"),
            "{text}"
        );
        eprintln!("{text}");
        return;
    }
    let path = std::env::var("GOLD_PREVIEW_FIG").unwrap_or_else(|_| {
        let candidates = [
            "/tmp/fig-fixtures/gold-preview.fig",
            "/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/gold-preview.fig",
        ];
        candidates
            .into_iter()
            .find(|candidate| std::path::Path::new(candidate).exists())
            .unwrap_or(candidates[0])
            .into()
    });
    if !std::path::Path::new(&path).exists() {
        eprintln!("gold-preview fixture absent");
        return;
    }
    let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("read {path}: {error}"));
    assert_eq!(bytes.len(), 550_091);
    let digest = Sha256::digest(&bytes);
    let digest = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    assert_eq!(
        digest,
        "8e54efe5f1e11a1bf3cce669a4de8e3fa42047f4325472da2d8cd3b152c2da33"
    );
    let measured =
        crate::fig::import_fig_native(&bytes).unwrap_or_else(|error| panic!("import: {error}"));
    let imported = measured.nodes.len();
    let authored = serde_json::to_vec(&measured).unwrap().len();
    let limit = crate::capacity::document_byte_limit();
    let mut expanded = measured.clone();
    let resolved = crate::components::resolve(&mut expanded);
    let expanded_nodes = expanded.nodes.len();
    let expanded_bytes = serde_json::to_vec(&expanded).map(|bytes| bytes.len());
    eprintln!(
        "gold-preview imported={imported} authored_bytes={authored} limit={limit} resolve={resolved:?} expanded_nodes={expanded_nodes} expanded_bytes={expanded_bytes:?}"
    );
    // gold-preview.fig stores 33 shared style definitions (19 FILL/EFFECT
    // ROUNDED_RECTANGLE + 14 TEXT) on its 0:2 Internal Only Canvas. Since
    // `include_in_scene` keeps internalOnly shared styles in
    // `design_system.styles` without duplicating them as scene nodes, the
    // scene holds 3,161 imported nodes (3,194 - 33) and 38,290 expanded nodes
    // (38,323 - 33), while all 33 shared styles remain in `design_system.styles`.
    assert_eq!(imported, 3_161, "imported node count");
    assert_eq!(
        measured
            .design_system
            .as_ref()
            .map(|system| system.styles.len())
            .unwrap_or(0),
        33,
        "internalOnly shared styles stay imported in design_system.styles"
    );
    resolved.expect("component expansion on a 1 GiB working budget");
    let expanded_bytes = expanded_bytes.expect("expanded json");
    assert_eq!(expanded_nodes, 38_290, "expanded editable nodes");
    // Compact default-omitting authored JSON measures the same 38,290-node
    // expansion below the former full-default wire size, still far above a
    // small synthetic document.
    assert!(
        expanded_bytes > 80_000_000,
        "expected the measured heavy expansion, got {expanded_bytes}"
    );
    assert!(
        expanded_bytes <= limit,
        "expanded JSON is {expanded_bytes} bytes and the 1 GiB session allowance is {limit}"
    );

    // Issue #1367: verify instance editing, undo, and .fd round-trip on the expanded document.
    let mut editor =
        crate::editing::DocumentEditor::new(expanded).expect("editor admits gold-preview");
    let inst_id = editor
        .document()
        .nodes
        .values()
        .find(|n| n.instance.is_some() && n.instance_origin.is_none())
        .expect("top-level instance")
        .id
        .clone();
    let original_opacity = editor.document().nodes[&inst_id].opacity;
    let mut edited = editor.document().clone();
    edited.nodes.get_mut(&inst_id).unwrap().opacity = 0.5;
    let patch = crate::editing::DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes[&inst_id].opacity, 0.5);
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes[&inst_id].opacity, original_opacity);
    let fd = crate::binfmt::encode(editor.document());
    let reopened = crate::binfmt::decode(&fd).expect("reopen .fd");
    assert_eq!(reopened.nodes.len(), 38_290);
}

#[test]
fn internal_only_shared_styles_stay_library_entries_while_masters_expand() {
    let tree = serde_json::json!({
        "nodeChanges": [
            {"guid": {"sessionID": 0, "localID": 0}, "type": "DOCUMENT", "name": "Document"},
            {"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS", "name": "Page 1",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 0}, "position": "a"}},
            {"guid": {"sessionID": 0, "localID": 2}, "type": "CANVAS", "name": "Internal Only Canvas",
                "internalOnly": true,
                "parentIndex": {"guid": {"sessionID": 0, "localID": 0}, "position": "b"}},
            {"guid": {"sessionID": 1, "localID": 10}, "type": "ROUNDED_RECTANGLE",
                "name": "Surface/Primary", "styleType": "FILL",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 2}, "position": "a"},
                "size": {"x": 10.0, "y": 10.0},
                "fillPaints": [{"type": "SOLID", "visible": true, "opacity": 1.0, "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0}}]},
            {"guid": {"sessionID": 1, "localID": 11}, "type": "SYMBOL", "name": "Badge",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 2}, "position": "b"},
                "size": {"x": 40.0, "y": 20.0}},
            {"guid": {"sessionID": 1, "localID": 12}, "type": "RECTANGLE", "name": "Bg",
                "parentIndex": {"guid": {"sessionID": 1, "localID": 11}, "position": "a"},
                "size": {"x": 40.0, "y": 20.0}},
            {"guid": {"sessionID": 1, "localID": 20}, "type": "INSTANCE", "name": "Badge Instance",
                "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": "a"},
                "size": {"x": 40.0, "y": 20.0},
                "symbolData": {"symbolID": {"sessionID": 1, "localID": 11}}}
        ]
    });
    let mut doc =
        crate::fig::document_from_canvas(&tree, std::collections::BTreeMap::new(), Vec::new())
            .expect("import document with internalOnly shared style and master");
    assert!(
        !doc.nodes.contains_key("fig-1-10"),
        "internalOnly shared style must not duplicate as a scene node"
    );
    assert_eq!(
        doc.nodes.len(),
        3,
        "only master, master child, and instance enter scene"
    );
    assert_eq!(
        doc.design_system
            .as_ref()
            .map(|s| s.styles.len())
            .unwrap_or(0),
        1,
        "internalOnly shared style must still be imported into design_system.styles"
    );
    crate::components::resolve(&mut doc).expect("resolve instance backed by internalOnly master");
    assert_eq!(
        doc.nodes.len(),
        4,
        "instance expands the master child cleanly"
    );
}

#[test]
fn synthetic_over_64_mib_embedded_image_fig_archive_imports_on_4_gib_session() {
    const CHILD: &str = "FIG_OVER_64_MIB_ARCHIVE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fig_open_capacity::synthetic_over_64_mib_embedded_image_fig_archive_imports_on_4_gib_session",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (4096u64 * 1024 * 1024).to_string())
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(text.contains("over-64-mib archive imported"), "{text}");
        return;
    }
    let template =
        include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let template_files = crate::interop::read_zip_public(template).unwrap();
    let template_canvas = &template_files["canvas.fig"];
    // Exercise the archive allowance independently of the per-image data
    // URI limit. Nine distinct PNGs have >68 MiB of *referenced* payload.
    use serde_json::json;
    use std::io::Write;
    let mut changes = vec![
        json!({"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Document"}),
        json!({"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page 1",
               "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}}),
    ];
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for index in 0..9u8 {
        let hash = [index + 1; 20];
        changes.push(json!({
            "guid":{"sessionID":1,"localID":index+3},"type":"RECTANGLE","name":format!("Hero {index}"),
            "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":char::from(b'a'+index).to_string()},
            "size":{"x":400.0,"y":300.0},
            "fillPaints":[{"type":"IMAGE","opacity":1.0,"visible":true,"image":{"hash":hash.to_vec()}}]
        }));
        let png = crate::export::encode_rgba(1, 1, &[index, 17, 45, 255]).unwrap();
        let end = png.len() - 12;
        let padding = vec![index; 8 * 1024 * 1024];
        let hex = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
        zip.start_file(format!("images/{hex}"), stored).unwrap();
        zip.write_all(&png[..end]).unwrap();
        zip.write_all(&(padding.len() as u32).to_be_bytes())
            .unwrap();
        zip.write_all(b"fuOx").unwrap();
        zip.write_all(&padding).unwrap();
        zip.write_all(&futureox_design_formats::png_crc32(b"fuOx", &padding).to_be_bytes())
            .unwrap();
        zip.write_all(&png[end..]).unwrap();
    }
    let tree = json!({"blobs": [], "nodeChanges": changes});
    let canvas_bytes = crate::fig::rewrite_canvas(template_canvas, &tree).unwrap();
    zip.start_file("canvas.fig", stored).unwrap();
    zip.write_all(&canvas_bytes).unwrap();
    zip.start_file("meta.json", stored).unwrap();
    zip.write_all(br#"{"file_name":"Synthetic 68MiB Playground"}"#)
        .unwrap();
    let archive_bytes = zip.finish().unwrap().into_inner();
    assert!(archive_bytes.len() > 68 * 1024 * 1024);
    let doc = crate::fig::import_fig_native(&archive_bytes).expect("import >64 MiB .fig archive");
    assert_eq!(doc.name, "Synthetic 68MiB Playground");
    doc.validate().unwrap();
    assert_eq!(doc.nodes.len(), 9);
    assert!(
        doc.nodes
            .values()
            .all(|n| n.fills.len() == 1 && n.fills[0].kind == "image")
    );
    // At this pinned 4 GiB session the per-image data URI allowance sits at
    // its 64 MiB ceiling (it no longer rests on the 512 MiB floor tier's
    // smaller constant). The largest encoded image the session admits still
    // imports, and one encoded byte past the ceiling fails closed.
    let limit = crate::capacity::fig_image_data_uri_limit();
    const DATA_URI_OVERHEAD: usize = "data:image/png;base64,".len();
    let mut admitted = crate::export::encode_rgba(1, 1, &[0, 0, 0, 255]).unwrap();
    admitted.resize((limit - DATA_URI_OVERHEAD) / 4 * 3, 0);
    assert!(
        crate::scene::validate_embedded_image_bytes(&admitted, false, false).is_ok(),
        "an image at the {limit}-byte encoded allowance must import"
    );
    admitted.push(0);
    assert!(
        crate::scene::validate_embedded_image_bytes(&admitted, false, false)
            .unwrap_err()
            .contains("encoded limit")
    );
    eprintln!("over-64-mib archive imported bytes={}", archive_bytes.len());
}

#[test]
fn synthetic_two_page_twenty_three_thousand_vector_fig_imports_edits_and_roundtrips_fd() {
    const CHILD: &str = "FIG_23K_VECTORS_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fig_open_capacity::synthetic_two_page_twenty_three_thousand_vector_fig_imports_edits_and_roundtrips_fd",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (2048u64 * 1024 * 1024).to_string())
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(text.contains("23k vectors imported"), "{text}");
        return;
    }
    let mut changes = Vec::with_capacity(23_150);
    changes.push(serde_json::json!({"guid": {"sessionID": 1, "localID": 1}, "type": "DOCUMENT", "name": "Vectors 23k"}));
    changes.push(serde_json::json!({"guid": {"sessionID": 1, "localID": 2}, "type": "CANVAS", "name": "V3000", "parentIndex": {"guid": {"sessionID": 1, "localID": 1}, "position": "a"}}));
    changes.push(serde_json::json!({"guid": {"sessionID": 1, "localID": 3}, "type": "CANVAS", "name": "V20000", "parentIndex": {"guid": {"sessionID": 1, "localID": 1}, "position": "b"}}));
    changes.push(serde_json::json!({"guid": {"sessionID": 1, "localID": 10}, "type": "FRAME", "name": "Board 3000",
        "parentIndex": {"guid": {"sessionID": 1, "localID": 2}, "position": "a"}, "size": {"x": 2400.0, "y": 1500.0}}));
    changes.push(serde_json::json!({"guid": {"sessionID": 1, "localID": 11}, "type": "FRAME", "name": "Board 20000",
        "parentIndex": {"guid": {"sessionID": 1, "localID": 3}, "position": "a"}, "size": {"x": 4800.0, "y": 3000.0}}));

    let mut next_id = 100u32;
    for i in 0..3_000u32 {
        changes.push(serde_json::json!({
            "guid": {"sessionID": 1, "localID": next_id},
            "type": "VECTOR", "name": format!("v3k-{i}"),
            "parentIndex": {"guid": {"sessionID": 1, "localID": 10}, "position": format!("p{i:05}")},
            "size": {"x": 12.0, "y": 12.0}
        }));
        next_id += 1;
    }
    for row in 0..125u32 {
        let row_id = next_id;
        next_id += 1;
        changes.push(serde_json::json!({
            "guid": {"sessionID": 1, "localID": row_id},
            "type": "FRAME", "resizeToFit": true, "name": format!("Row {row}"),
            "parentIndex": {"guid": {"sessionID": 1, "localID": 11}, "position": format!("r{row:04}")},
            "size": {"x": 4800.0, "y": 24.0}
        }));
        for col in 0..160u32 {
            changes.push(serde_json::json!({
                "guid": {"sessionID": 1, "localID": next_id},
                "type": "VECTOR", "name": format!("v20k-{row}-{col}"),
                "parentIndex": {"guid": {"sessionID": 1, "localID": row_id}, "position": format!("c{col:04}")},
                "size": {"x": 12.0, "y": 12.0}
            }));
            next_id += 1;
        }
    }
    let tree = serde_json::json!({"nodeChanges": changes});
    let doc =
        crate::fig::document_from_canvas(&tree, std::collections::BTreeMap::new(), Vec::new())
            .expect("import 23,127-node 2-page vector document");
    doc.validate().unwrap();
    assert_eq!(doc.pages.len(), 2);
    assert_eq!(doc.nodes.len(), 23_127);

    let mut editor = crate::editing::DocumentEditor::new(doc).unwrap();
    let mut edited = editor.document().clone();
    edited.nodes.get_mut("fig-1-11").unwrap().opacity = 0.75;
    let patch = crate::editing::DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["fig-1-11"].opacity, 0.75);
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-11"].opacity, 1.0);

    let reopened = crate::binfmt::decode(&crate::binfmt::encode(editor.document())).unwrap();
    assert_eq!(reopened.nodes.len(), 23_127);
    eprintln!("23k vectors imported={}", reopened.nodes.len());
}

#[test]
fn figma_draw_playground_real_fixture_opens_when_present() {
    const CHILD: &str = "FIG_DRAW_PLAYGROUND_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fig_open_capacity::figma_draw_playground_real_fixture_opens_when_present",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env(
                "CORE_DOCUMENT_MEMORY_BYTES",
                (3072u64 * 1024 * 1024).to_string(),
            )
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{text}");
        assert!(
            text.contains("draw-playground imported=")
                || text.contains("draw-playground fixture absent"),
            "{text}"
        );
        return;
    }
    let path = std::env::var("DRAW_PLAYGROUND_FIG")
        .unwrap_or_else(|_| "/Users/Apple/Downloads/Figma Draw Playground (Community).fig".into());
    if !std::path::Path::new(&path).exists() {
        eprintln!("draw-playground fixture absent");
        return;
    }
    let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("read {path}: {error}"));
    assert_eq!(bytes.len(), 79_541_074);
    let digest = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    assert_eq!(
        digest,
        "cae93e80a516c494dc866a1f092c29bdbef3427ec92044651cdeb0be8e48da90"
    );
    let mut doc =
        crate::fig::import_fig_native(&bytes).expect("native import of Figma Draw Playground");
    let imported = doc.nodes.len();
    crate::components::resolve(&mut doc).expect("expand Figma Draw Playground components");
    crate::design_system::resolve(&mut doc).expect("resolve Figma Draw Playground variables");
    doc.validate()
        .expect("validate expanded Figma Draw Playground");
    eprintln!(
        "draw-playground imported={imported} expanded={}",
        doc.nodes.len()
    );
}
