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

#[test]
fn fig_and_sketch_export_refuse_text_on_a_path_explicitly() {
    let mut doc = base_doc();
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
    doc.pages[0].children.push("path-text".into());
    doc.nodes.insert("path-text".into(), n);
    let err = fig::export_fig(&doc).unwrap_err();
    assert!(err.to_string().contains("path text"), "{err}");
    let err = interop::export_sketch(&doc).unwrap_err();
    assert!(err.to_string().contains("text on a path"), "{err}");
}
