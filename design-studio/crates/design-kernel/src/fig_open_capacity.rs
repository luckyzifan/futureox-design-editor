//! Capacity probes for real FIG files. The desktop picker is TypeScript; the
//! expanded editable model is admitted here.
use sha2::{Digest, Sha256};

fn rectangles(count: usize) -> crate::scene::Document {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::with_capacity(count);
    for index in 0..count {
        let id = format!("n{index}");
        children.push(id.clone());
        nodes.insert(id.clone(), serde_json::json!({
            "id": id, "name": id, "kind": "rectangle", "width": 8, "height": 8,
            "transform": [1, 0, 0, 1, 0, 0]
        }));
    }
    serde_json::from_value(serde_json::json!({
        "schemaVersion": 1, "id": "d", "name": "vectors",
        "pages": [{"id": "page", "name": "V20000", "background": "#ffffff", "children": children}],
        "nodes": nodes
    })).unwrap()
}

#[test]
fn twenty_thousand_vector_leaves_are_not_a_fixed_product_quota() {
    // Issue #1339 counts 20,000 vector leaves plus groups, the other page and
    // containers. A flat 20,001-node page is the lower bound of that file.
    let doc = rectangles(20_001);
    doc.validate().expect("session node allowance must admit 20,001 rectangles");
    assert_eq!(doc.nodes.len(), 20_001);
}

#[test]
fn node_allowance_still_rejects_one_past_the_session_limit() {
    const CHILD: &str = "FIG_NODE_LIMIT_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "fig_open_capacity::node_allowance_still_rejects_one_past_the_session_limit", "--nocapture"])
            .env(CHILD, "1")
            .env("CORE_DOCUMENT_MEMORY_BYTES", (1000u64 * 4096).to_string())
            .output()
            .unwrap();
        let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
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
        let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert!(output.status.success(), "{text}");
        assert!(text.contains("gold-preview imported=") || text.contains("gold-preview fixture absent"), "{text}");
        eprintln!("{text}");
        return;
    }
    let path = std::env::var("GOLD_PREVIEW_FIG").unwrap_or_else(|_| "/tmp/fig-fixtures/gold-preview.fig".into());
    if !std::path::Path::new(&path).exists() {
        eprintln!("gold-preview fixture absent");
        return;
    }
    let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("read {path}: {error}"));
    assert_eq!(bytes.len(), 550_091);
    let digest = Sha256::digest(&bytes);
    let digest = digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    assert_eq!(digest, "8e54efe5f1e11a1bf3cce669a4de8e3fa42047f4325472da2d8cd3b152c2da33");
    let measured = crate::fig::import_fig_native(&bytes).unwrap_or_else(|error| panic!("import: {error}"));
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
    assert!(expanded_bytes > 90_000_000, "expected the measured heavy expansion, got {expanded_bytes}");
    assert!(expanded_bytes <= limit, "expanded JSON is {expanded_bytes} bytes and the 1 GiB session allowance is {limit}");
}
