use futureox_design_kernel::{
    facet::sample_node,
    fig, interop,
    mesh_gradient::{MeshGradient, MeshPoint},
    scene::{Document, Edge, Network, Page, Paint, Vertex},
    text_path::TextPath,
};
use std::collections::BTreeMap;

fn base_doc() -> Document {
    Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: 38,
        color_management: None,
        raster_profile: None,
        id: "doc-mesh-text-path".into(),
        name: "Mesh and text path export".into(),
        pages: vec![Page {
            guides: Vec::new(),
            variable_modes: BTreeMap::new(),
            id: "page-1".into(),
            name: "Main Page".into(),
            children: Vec::new(),
            background: "#ffffff".into(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    }
}

fn mesh_paint() -> Paint {
    Paint {
        color_interpolation: None,
        spread_method: None,
        transform: None,
        id: "mesh-fill".into(),
        kind: "mesh".into(),
        color: "#ffffff".into(),
        opacity: 1.0,
        visible: true,
        angle: 0.0,
        stops: Vec::new(),
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        source_node_id: None,
        mesh: Some(Box::new(MeshGradient {
            rows: 2,
            columns: 2,
            points: vec![
                MeshPoint {
                    x: 0.0,
                    y: 0.0,
                    color: "#ff0000".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 1.0,
                    y: 0.0,
                    color: "#00ff00".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 0.0,
                    y: 1.0,
                    color: "#0000ff".into(),
                    opacity: 1.0,
                },
                MeshPoint {
                    x: 1.0,
                    y: 1.0,
                    color: "#ffff00".into(),
                    opacity: 1.0,
                },
            ],
        })),
        shader: None,
    }
}

#[test]
fn fig_export_preserves_the_editable_mesh_boundary() {
    let mut doc = base_doc();
    let mut n = sample_node("mesh-rect", "rectangle");
    n.name = "mesh-rect".into();
    n.fills = vec![mesh_paint()];
    doc.pages[0].children.push("mesh-rect".into());
    doc.nodes.insert("mesh-rect".into(), n);
    let err = fig::export_fig(&doc).unwrap_err();
    assert!(
        err.to_string().contains("cannot preserve mesh paint"),
        "{err}"
    );
}

fn path_text_node() -> futureox_design_kernel::scene::Node {
    let mut n = sample_node("path-text", "text");
    n.text = "Along the path".into();
    n.text_path = Some(Box::new(TextPath {
        network: Network {
            filled_faces: None,
            curve_modes: None,
            vertices: vec![
                Vertex {
                    id: "a".into(),
                    x: 0.0,
                    y: 0.0,
                },
                Vertex {
                    id: "b".into(),
                    x: 120.0,
                    y: 0.0,
                },
            ],
            edges: vec![Edge {
                id: "e".into(),
                from: "a".into(),
                to: "b".into(),
                c1: None,
                c2: None,
            }],
            fill_rule: "evenodd".into(),
        },
        offset: 0.0,
        normal: 0.0,
        reverse: false,
    }));
    n
}

#[test]
fn fig_export_preserves_editable_text_on_a_path_and_sketch_refuses_it() {
    let mut doc = base_doc();
    doc.pages[0].children.push("path-text".into());
    doc.nodes.insert("path-text".into(), path_text_node());
    let bytes = fig::export_fig(&doc).expect("strict FIG export writes TEXT_PATH");
    let reopened = fig::import_fig_native(&bytes).expect("reopen TEXT_PATH");
    reopened.validate().expect("reopened TEXT_PATH validates");
    let text = reopened
        .nodes
        .values()
        .find(|node| node.text == "Along the path")
        .expect("path text preserved");
    assert!(text.text_path.is_some());
    let err = interop::export_sketch(&doc).unwrap_err();
    assert!(err.to_string().contains("text on a path"), "{err}");
}

#[test]
fn fig_export_refuses_nonzero_text_path_normal_offsets() {
    let mut doc = base_doc();
    let mut n = path_text_node();
    if let Some(path) = n.text_path.as_mut() {
        path.normal = 6.0;
    }
    doc.pages[0].children.push("path-text".into());
    doc.nodes.insert("path-text".into(), n);
    doc.validate().expect("nonzero normal validates");
    let err = fig::export_fig(&doc).unwrap_err();
    assert!(err.to_string().contains("path text"), "{err}");
    let (_bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("relaxed copy");
    assert!(discarded.contains("discarded-text-path"), "{discarded:?}");
}
