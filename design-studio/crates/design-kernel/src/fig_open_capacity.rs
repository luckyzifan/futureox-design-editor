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
    let path = std::env::var("GOLD_PREVIEW_FIG")
        .unwrap_or_else(|_| "/tmp/fig-fixtures/gold-preview.fig".into());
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
    eprintln!("gold-preview imported={imported} authored_bytes={authored} limit={limit} resolve={resolved:?} expanded_nodes={expanded_nodes} expanded_bytes={expanded_bytes:?}");
    assert_eq!(imported, 3_194, "imported node count");
    resolved.expect("component expansion on a 1 GiB working budget");
    let expanded_bytes = expanded_bytes.expect("expanded json");
    assert_eq!(expanded_nodes, 38_323, "expanded editable nodes");
    assert!(
        expanded_bytes > 90_000_000,
        "expected the measured heavy expansion, got {expanded_bytes}"
    );
    assert!(
        expanded_bytes <= limit,
        "expanded JSON is {expanded_bytes} bytes and the 1 GiB session allowance is {limit}"
    );
}

/// The settled open camera fits the page's root into a 1280×820 window, which
/// is the desktop open-only harness. `figma` is the imported profile and
/// compiles at the export scale. Tiles are the production gutter size and the
/// subdivision floor. Neither may report the aggregate interval budget.
#[test]
fn gold_preview_default_frame_stays_inside_the_interval_budget() {
    const CHILD: &str = "FIG_GOLD_FRAME_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "fig_open_capacity::gold_preview_default_frame_stays_inside_the_interval_budget",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env(
                "CORE_DOCUMENT_MEMORY_BYTES",
                (1024u64 * 1024 * 1024).to_string(),
            )
            .env(
                "GOLD_PREVIEW_FIG",
                std::env::var("GOLD_PREVIEW_FIG").unwrap_or_else(|_| {
                    "/cursor/stores/bot/compare-fixtures/gold-preview.fig".into()
                }),
            )
            .output()
            .unwrap();
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        eprintln!("{text}");
        assert!(output.status.success(), "{text}");
        assert!(text.contains("GOLD_FRAME summary"), "{text}");
        for label in [
            "fit-64",
            "fit-514",
            "fit-514-prepared",
            "fit-whole",
            "zoom1-514",
        ] {
            assert!(text.contains(&format!("GOLD_FRAME ok {label} ")), "{text}");
        }
        assert!(
            !text
                .lines()
                .any(|line| line.contains("GOLD_FRAME err")
                    && line.contains("interval program budget")),
            "{text}"
        );
        return;
    }
    let path = std::env::var("GOLD_PREVIEW_FIG")
        .unwrap_or_else(|_| "/cursor/stores/bot/compare-fixtures/gold-preview.fig".into());
    let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("read {path}: {error}"));
    let digest = Sha256::digest(&bytes);
    let digest = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    assert_eq!(
        digest,
        "8e54efe5f1e11a1bf3cce669a4de8e3fa42047f4325472da2d8cd3b152c2da33"
    );
    let mut expanded =
        crate::fig::import_fig_native(&bytes).unwrap_or_else(|error| panic!("import: {error}"));
    crate::components::resolve(&mut expanded).expect("component expansion");
    let mut kinds = std::collections::BTreeMap::<String, usize>::new();
    let mut networks = 0usize;
    for node in expanded.nodes.values() {
        *kinds.entry(node.kind.clone()).or_insert(0) += 1;
        if node.network.is_some() || node.vector_geometry.is_some() {
            networks += 1;
        }
    }
    let page_id = expanded.pages[0].id.clone();
    let root = expanded.pages[0]
        .children
        .first()
        .cloned()
        .unwrap_or_default();
    let (root_w, root_h) = expanded
        .nodes
        .get(&root)
        .map(|node| (node.width, node.height))
        .unwrap_or((0., 0.));
    eprintln!(
        "GOLD_FRAME summary nodes={} networks={} page={} root={} size={root_w}x{root_h} kinds={}",
        expanded.nodes.len(),
        networks,
        page_id,
        root,
        kinds
            .iter()
            .map(|(kind, count)| format!("{kind}:{count}"))
            .collect::<Vec<_>>()
            .join(",")
    );
    let mut engine = crate::renderer::Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .expect("font");
    engine
        .load_source_document(expanded)
        .unwrap_or_else(|error| panic!("load: {error}"));
    let (width, height) = (root_w.max(1.), root_h.max(1.));
    let fit = |viewport_w: f64, viewport_h: f64| {
        let zoom = ((viewport_w - 80.) / width)
            .min((viewport_h - 80.) / height)
            .clamp(0.02, 1.);
        let x = viewport_w / 2. - (width / 2.) * zoom;
        let y = viewport_h / 2. - (height / 2.) * zoom;
        (zoom, x, y)
    };
    let probe = |engine: &mut crate::renderer::Engine,
                 label: &str,
                 viewport_w: u32,
                 viewport_h: u32,
                 zoom: f64,
                 x: f64,
                 y: f64,
                 region: Option<(i32, i32, u32, u32)>,
                 prepare: Option<(i32, i32, u32, u32)>| {
        let mut options = serde_json::json!({
            "pageId": page_id, "width": viewport_w, "height": viewport_h,
            "view": {"x": x, "y": y, "zoom": zoom},
            "rasterProfile": "figma", "transparent": false, "grid": false
        });
        if let Some((rx, ry, rw, rh)) = region {
            options["gpuViewport"] = serde_json::json!({"x": rx, "y": ry, "w": rw, "h": rh});
        }
        if let Some((px, py, pw, ph)) = prepare {
            options["prepareViewport"] = serde_json::json!({"x": px, "y": py, "w": pw, "h": ph});
        }
        let started = std::time::Instant::now();
        match engine.compile_gpu_request(&options.to_string()) {
            Ok(scene) => eprintln!(
                "GOLD_FRAME ok {label} curves={} nodes={} ms={}",
                scene.curves.len(),
                scene.nodes.len(),
                started.elapsed().as_millis()
            ),
            Err(error) => eprintln!(
                "GOLD_FRAME err {label} ms={} {error}",
                started.elapsed().as_millis()
            ),
        }
    };
    let (zoom, x, y) = fit(1280., 820.);
    eprintln!("GOLD_FRAME camera zoom={zoom} x={x} y={y}");
    probe(
        &mut engine,
        "fit-64",
        1280,
        820,
        zoom,
        x,
        y,
        Some((0, 0, 64, 64)),
        None,
    );
    probe(
        &mut engine,
        "fit-514",
        1280,
        820,
        zoom,
        x,
        y,
        Some((0, 0, 514, 514)),
        None,
    );
    probe(
        &mut engine,
        "fit-514-prepared",
        1280,
        820,
        zoom,
        x,
        y,
        Some((0, 0, 514, 514)),
        Some((0, 0, 1280, 820)),
    );
    probe(&mut engine, "fit-whole", 1280, 820, zoom, x, y, None, None);
    probe(
        &mut engine,
        "zoom1-514",
        1280,
        820,
        1.,
        40.,
        40.,
        Some((0, 0, 514, 514)),
        None,
    );
}

fn vector_page(name: &str, leaves: usize, columns: usize) -> (serde_json::Value, Vec<String>) {
    let rows = leaves.div_ceil(columns);
    let mut nodes = serde_json::Map::new();
    let mut groups = Vec::new();
    let mut cursor = 0usize;
    for row in 0..rows {
        let id = format!("{name}-g{row}");
        let mut children = Vec::new();
        let count = columns.min(leaves - cursor);
        for column in 0..count {
            let leaf = format!("{name}-n{cursor}");
            let x = (column * 24) as f64;
            let kind = match cursor % 3 {
                0 => "rectangle",
                1 => "ellipse",
                _ => "vector",
            };
            let mut node = serde_json::json!({
                "id": leaf, "name": leaf, "kind": kind, "width": 8, "height": 8,
                "transform": [1, 0, 0, 1, x, 0],
                "fills": [{"kind": "solid", "color": "#336699"}]
            });
            if kind == "vector" {
                node["network"] = serde_json::json!({
                    "vertices": [{"id":"0","x":0,"y":0},{"id":"1","x":8,"y":0},{"id":"2","x":4,"y":8}],
                    "edges": [{"id":"0","from":"0","to":"1"},{"id":"1","from":"1","to":"2"},{"id":"2","from":"2","to":"0"}],
                    "fillRule": "nonzero"
                });
            }
            nodes.insert(leaf, node);
            children.push(format!("{name}-n{cursor}"));
            cursor += 1;
        }
        nodes.insert(
            id.clone(),
            serde_json::json!({
                "id": id, "name": id, "kind": "group", "width": columns * 24, "height": 16,
                "transform": [1, 0, 0, 1, 0, row * 24],
                "children": children
            }),
        );
        groups.push(id);
    }
    let frame = format!("{name}-frame");
    nodes.insert(
        frame.clone(),
        serde_json::json!({
            "id": frame, "name": frame, "kind": "frame", "width": 4800, "height": 3000,
            "transform": [1, 0, 0, 1, 0, 0], "children": groups
        }),
    );
    (serde_json::Value::Object(nodes), vec![frame])
}

/// Issue #1339: one file holds a 3,000-leaf page and a 20,000-leaf page of
/// rectangles, ellipses, paths and groups. Admission, an edit, undo, and a
/// save/reopen must keep both pages. This is the synthetic shape, not the
/// owner's private FIG bytes.
#[test]
fn twenty_thousand_mixed_vectors_edit_undo_and_reopen() {
    let (small_nodes, small_roots) = vector_page("v3", 3_000, 125);
    let (large_nodes, large_roots) = vector_page("v20", 20_000, 160);
    let mut nodes = small_nodes.as_object().unwrap().clone();
    for (key, value) in large_nodes.as_object().unwrap() {
        nodes.insert(key.clone(), value.clone());
    }
    let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 5, "id": "vectors", "name": "vectors", "rasterProfile": "figma",
        "pages": [
            {"id": "p3", "name": "V3000", "background": "#ffffff", "children": small_roots},
            {"id": "p20", "name": "V20000", "background": "#ffffff", "children": large_roots}
        ],
        "nodes": nodes
    }))
    .unwrap();
    doc.validate().expect("20,000 mixed leaves plus groups");
    assert!(doc.nodes.len() > 23_000, "nodes {}", doc.nodes.len());
    let mut editor = crate::editing::DocumentEditor::new(doc).unwrap();
    let mut node = editor.document().nodes["v20-n0"].clone();
    assert_eq!(node.width, 8.);
    node.width = 12.;
    let patch = crate::editing::DocumentPatch {
        nodes: [("v20-n0".into(), Some(node))].into_iter().collect(),
        ..Default::default()
    };
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["v20-n0"].width, 12.);
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["v20-n0"].width, 8.);
    let encoded = crate::binfmt::encode(editor.document());
    let opened = crate::binfmt::decode(&encoded).unwrap();
    opened.validate().unwrap();
    assert_eq!(
        opened
            .pages
            .iter()
            .map(|page| page.name.as_str())
            .collect::<Vec<_>>(),
        ["V3000", "V20000"]
    );
    assert_eq!(opened.nodes["v20-n0"].width, 8.);
    assert_eq!(opened.nodes["v3-n1"].kind, "ellipse");
    assert!(opened.nodes["v20-n2"].network.is_some());
    let mut engine = crate::renderer::Engine::new();
    engine.load_source_document(opened).unwrap();
    let options = serde_json::json!({
        "pageId": "p20", "width": 1280, "height": 820,
        "view": {"x": 40, "y": 40, "zoom": 0.25},
        "rasterProfile": "figma", "transparent": false, "grid": false,
        "gpuViewport": {"x": 0, "y": 0, "w": 514, "h": 514}
    });
    engine
        .compile_gpu_request(&options.to_string())
        .expect("V20000 tile inside the interval budget");
    let small = serde_json::json!({
        "pageId": "p3", "width": 800, "height": 600,
        "view": {"x": 40, "y": 40, "zoom": 0.5},
        "rasterProfile": "figma", "transparent": false, "grid": false,
        "gpuViewport": {"x": 0, "y": 0, "w": 64, "h": 64}
    });
    engine
        .compile_gpu_request(&small.to_string())
        .expect("V3000 tile");
}
