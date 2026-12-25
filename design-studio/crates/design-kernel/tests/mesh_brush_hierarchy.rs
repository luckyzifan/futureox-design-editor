use futureox_design_kernel::{
    Engine, RenderOptions, binfmt,
    facet::sample_node,
    inferred_layout::{InferredDirection, InferredNode, infer_hierarchy},
    interop,
    math::Transform,
    mesh_gradient::{MeshGradient, MeshPoint},
    pdf_export,
    scene::{Document, Edge, Network, Page, Paint, Vertex},
    svg_export,
    vector_brush::{BrushTiltSample, VectorBrush, VectorBrushLayer},
};
use std::collections::BTreeMap;

fn empty_doc(schema_version: u32) -> Document {
    Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version,
        color_management: None,
        raster_profile: None,
        id: "doc-iter2".into(),
        name: "Remaining Gaps Iteration".into(),
        pages: vec![Page {
            guides: Vec::new(),
            id: "page-1".into(),
            name: "Page 1".into(),
            children: Vec::new(),
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    }
}

fn rect_network(x0: f64, y0: f64, x1: f64, y1: f64, prefix: &str) -> Network {
    Network {
        vertices: vec![
            Vertex {
                id: format!("{prefix}_v0"),
                x: x0,
                y: y0,
            },
            Vertex {
                id: format!("{prefix}_v1"),
                x: x1,
                y: y0,
            },
            Vertex {
                id: format!("{prefix}_v2"),
                x: x1,
                y: y1,
            },
            Vertex {
                id: format!("{prefix}_v3"),
                x: x0,
                y: y1,
            },
        ],
        edges: vec![
            Edge {
                id: format!("{prefix}_e0"),
                from: format!("{prefix}_v0"),
                to: format!("{prefix}_v1"),
                c1: None,
                c2: None,
            },
            Edge {
                id: format!("{prefix}_e1"),
                from: format!("{prefix}_v1"),
                to: format!("{prefix}_v2"),
                c1: None,
                c2: None,
            },
            Edge {
                id: format!("{prefix}_e2"),
                from: format!("{prefix}_v2"),
                to: format!("{prefix}_v3"),
                c1: None,
                c2: None,
            },
            Edge {
                id: format!("{prefix}_e3"),
                from: format!("{prefix}_v3"),
                to: format!("{prefix}_v0"),
                c1: None,
                c2: None,
            },
        ],
        fill_rule: "evenodd".into(),
        filled_faces: None,
        curve_modes: None,
    }
}

fn holed_square_network(x0: f64, y0: f64, x1: f64, y1: f64, inset: f64, prefix: &str) -> Network {
    let outer = rect_network(x0, y0, x1, y1, &format!("{prefix}_out"));
    let inner = rect_network(
        x0 + inset,
        y0 + inset,
        x1 - inset,
        y1 - inset,
        &format!("{prefix}_in"),
    );
    let mut vertices = outer.vertices;
    vertices.extend(inner.vertices);
    let mut edges = outer.edges;
    edges.extend(inner.edges);
    Network {
        vertices,
        edges,
        fill_rule: "evenodd".into(),
        filled_faces: None,
        curve_modes: None,
    }
}

#[test]
fn mesh_gradient_validates_renders_cpu_gpu_and_exports_all_formats() {
    let mut doc = empty_doc(37);
    let mut rect = sample_node("mesh-card", "rectangle");
    rect.width = 100.0;
    rect.height = 100.0;
    rect.fills = vec![Paint {
        transform: None,
        id: "mp1".into(),
        kind: "mesh".into(),
        color: "#ff0000".into(),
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
        color_interpolation: None,
        spread_method: None,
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
                    x: 0.8,
                    y: 0.15,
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
    }];
    doc.pages[0].children.push("mesh-card".into());
    doc.nodes.insert("mesh-card".into(), rect);

    // Schema 37 must reject mesh gradients; Schema 38 must admit and roundtrip in .fd binary.
    assert!(doc.validate().is_err());
    doc.schema_version = 38;
    doc.validate().expect("schema 38 admits mesh gradient");
    let fd_bytes = binfmt::encode(&doc);
    let reopened = binfmt::decode(&fd_bytes).expect("binfmt decode");
    assert_eq!(reopened, doc);

    // CPU render checks warped vertex colors.
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .expect("load mesh doc");
    let options: RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "page-1",
        "width": 100,
        "height": 100,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": true
    }))
    .unwrap();
    let pixels = engine.render(&options).expect("render mesh");
    let px = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 100 + x) * 4;
        [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    };
    let top_left = px(1, 1);
    assert!(
        top_left[0] > 240 && top_left[1] < 20 && top_left[3] == 255,
        "tl={top_left:?}"
    );
    let warped_green = px(80, 15);
    assert!(
        warped_green[1] > 235 && warped_green[0] < 30,
        "warped_green={warped_green:?}"
    );
    let bot_left = px(1, 98);
    assert!(bot_left[2] > 240 && bot_left[0] < 20, "bl={bot_left:?}");

    // GPU scene compilation succeeds and embeds the baked mesh PNG resource.
    let gpu_scene = engine.compile_gpu(&options).expect("gpu compile");
    assert!(!gpu_scene.nodes.is_empty());

    // Sketch export & re-import succeeds with baked stretch image fill.
    let sketch_bytes = interop::export_sketch(&doc).expect("sketch export mesh");
    let reimported_sketch = interop::import_sketch(&sketch_bytes).expect("sketch reimport mesh");
    assert!(reimported_sketch.nodes.values().any(|n| {
        n.fills
            .iter()
            .any(|f| f.kind == "image" && f.image.is_some())
    }));

    // SVG and PDF export succeed.
    let svg = svg_export::export_svg(&doc, "page-1").expect("svg export mesh");
    assert!(svg.contains("<pattern ") && svg.contains("data:image/png;base64,"));
    let pdf =
        pdf_export::encode_pdf_vector(&doc, "page-1", 100.0, 100.0, None).expect("pdf export mesh");
    assert!(pdf.starts_with(b"%PDF-"));

    // Managed working pixels must use the PNG's transfer function in both export
    // and the GPU's image material. Half of linear reference white is sRGB 188.
    use base64::Engine as _;
    let set_mesh_color = |doc: &mut Document, color: &str| {
        for point in &mut doc.nodes.get_mut("mesh-card").unwrap().fills[0]
            .mesh
            .as_mut()
            .unwrap()
            .points
        {
            point.color = color.into();
        }
    };
    doc.color_management = Some(Default::default());
    set_mesh_color(&mut doc, "color(srgb-linear 0.5 0.5 0.5)");
    let svg = svg_export::export_svg(&doc, "page-1").unwrap();
    let png = svg
        .split_once("data:image/png;base64,")
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png)
        .unwrap();
    assert_eq!(
        image::load_from_memory(&bytes)
            .unwrap()
            .to_rgba8()
            .get_pixel(10, 10)
            .0,
        [188, 188, 188, 255]
    );
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let gpu = engine.compile_gpu(&options).unwrap();
    assert_eq!(gpu.nodes["mesh-card"].fills[0].kind, "image");
    set_mesh_color(&mut doc, "color(srgb-linear 1.5 1.5 1.5)");
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let gpu = engine.compile_gpu(&options).unwrap();
    let uri = gpu.nodes["mesh-card"].fills[0].image.as_deref().unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(uri.split_once(',').unwrap().1)
        .unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .unwrap();
    let cicp = reader.info().coding_independent_code_points.unwrap();
    assert_eq!((cicp.color_primaries, cicp.transfer_function), (9, 16));
    assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
}

#[test]
fn multi_color_holed_vector_brush_and_stylus_tilt_render_accurately() {
    let mut doc = empty_doc(38);
    let guide = Network {
        vertices: vec![
            Vertex {
                id: "gv0".into(),
                x: 10.0,
                y: 50.0,
            },
            Vertex {
                id: "gv1".into(),
                x: 110.0,
                y: 50.0,
            },
        ],
        edges: vec![Edge {
            id: "ge0".into(),
            from: "gv0".into(),
            to: "gv1".into(),
            c1: None,
            c2: None,
        }],
        fill_rule: "nonzero".into(),
        filled_faces: None,
        curve_modes: None,
    };

    // Layer 0 (Red): [0, 0]..[50, 40] with an evenodd hole [15, 10]..[35, 30]
    let red_holed = holed_square_network(0.0, 0.0, 50.0, 40.0, 12.0, "red");
    // Layer 1 (Blue): [50, 0]..[100, 40] solid
    let blue_solid = rect_network(50.0, 0.0, 100.0, 40.0, "blue");

    let mut brush_node = sample_node("compound-brush", "vector");
    brush_node.width = 120.0;
    brush_node.height = 100.0;
    brush_node.network = Some(guide.into());
    brush_node.fills = vec![Paint {
        transform: None,
        id: "bf0".into(),
        kind: "solid".into(),
        color: "#ff0000".into(),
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
        color_interpolation: None,
        spread_method: None,
        source_node_id: None,
        mesh: None,
        shader: None,
    }];
    brush_node.vector_brush = Some(Box::new(VectorBrush {
        source: red_holed.clone(),
        mode: "stretch".into(),
        direction: None,
        width: 40.0,
        spacing: 24.0,
        seed: 1,
        rotation: 0.0,
        rotation_variance: 0.0,
        scale_variance: 0.0,
        scatter: 0.0,
        follow_tangent: true,
        source_bounds: Some([0.0, 0.0, 100.0, 40.0]),
        layers: vec![
            VectorBrushLayer {
                source: red_holed,
                color: "#ff0000".into(),
                opacity: 1.0,
            },
            VectorBrushLayer {
                source: blue_solid,
                color: "#0000ff".into(),
                opacity: 1.0,
            },
        ],
        tilt_angle: 0.0,
        tilt_scale: 0.0,
        tilt_samples: Vec::new(),
    }));

    doc.pages[0].children.push("compound-brush".into());
    doc.nodes.insert("compound-brush".into(), brush_node);
    doc.validate().expect("validate compound brush");

    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .expect("load compound brush");
    let options: RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "page-1",
        "width": 120,
        "height": 100,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": true
    }))
    .unwrap();
    let pixels = engine.render(&options).expect("render compound brush");
    let px = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 120 + x) * 4;
        [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    };
    // Left outer border (x=15, y=50) => RED
    let red_rim = px(15, 50);
    assert!(
        red_rim[0] > 240 && red_rim[2] < 20 && red_rim[3] == 255,
        "red_rim={red_rim:?}"
    );
    // Left center hole (x=35, y=50) => TRANSPARENT
    let hole_center = px(35, 50);
    assert_eq!(
        hole_center[3], 0,
        "hole_center should be transparent: {hole_center:?}"
    );
    // Right half (x=85, y=50) => BLUE
    let blue_half = px(85, 50);
    assert!(
        blue_half[2] > 240 && blue_half[0] < 20 && blue_half[3] == 255,
        "blue_half={blue_half:?}"
    );

    // Now apply stylus tilt modulation (`tilt_scale = 1.0`, tilting from 0 deg at start to 80 deg at end)
    {
        let b = doc
            .nodes
            .get_mut("compound-brush")
            .unwrap()
            .vector_brush
            .as_mut()
            .unwrap();
        b.tilt_scale = 1.0;
        b.tilt_angle = 0.5;
        b.tilt_samples = vec![
            BrushTiltSample {
                position: 0.0,
                tilt_x: 0.0,
                tilt_y: 0.0,
            },
            BrushTiltSample {
                position: 1.0,
                tilt_x: 81.0,
                tilt_y: 0.0,
            },
        ];
    }
    doc.validate().expect("validate tilted brush");
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .expect("reload tilted brush");
    let tilted = engine.render(&options).expect("render tilted brush");
    let tpx = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 120 + x) * 4;
        [tilted[i], tilted[i + 1], tilted[i + 2], tilted[i + 3]]
    };
    // At x=100 (near end where tilt_x=81 => scale ~ 1.9x => half-height ~38 around y=50, reaching y=16!), blue ink appears whereas untilt had 0 alpha at y=16!
    assert_eq!(px(100, 18)[3], 0);
    assert!(
        tpx(100, 18)[2] > 200 && tpx(100, 18)[3] > 200,
        "tilted end widened: {:?}",
        tpx(100, 18)
    );
}

#[test]
fn infer_hierarchy_synthesizes_nested_stacks_for_scattered_siblings() {
    let mut doc = empty_doc(38);
    // Scattered siblings:
    // Header at (20, 20, 300, 40)
    // Middle row: Icon at (20, 80, 48, 48), Title at (84, 80, 200, 20), Subtitle at (84, 108, 180, 20)
    // Footer row: Cancel at (20, 152, 140, 36), Confirm at (180, 152, 140, 36)
    let specs = [
        ("header", 20.0, 20.0, 300.0, 40.0),
        ("icon", 20.0, 80.0, 48.0, 48.0),
        ("title", 84.0, 80.0, 200.0, 20.0),
        ("subtitle", 84.0, 108.0, 180.0, 20.0),
        ("cancel", 20.0, 152.0, 140.0, 36.0),
        ("confirm", 180.0, 152.0, 140.0, 36.0),
    ];
    let mut ids = Vec::new();
    for (id, x, y, w, h) in specs {
        let mut n = sample_node(id, "rectangle");
        n.transform = Transform([1.0, 0.0, 0.0, 1.0, x, y]);
        n.width = w;
        n.height = h;
        doc.pages[0].children.push(id.into());
        doc.nodes.insert(id.into(), n);
        ids.push(id.to_string());
    }

    let tree = infer_hierarchy(&doc, &ids, None).expect("infer 3-level nested hierarchy");
    let InferredNode::Stack {
        direction,
        gap,
        children,
        ..
    } = tree
    else {
        panic!("expected outer Stack");
    };
    assert_eq!(direction, InferredDirection::Vertical);
    assert_eq!(gap, 22.0); // (20 + 24) / 2 = 22
    assert_eq!(children.len(), 3);
    assert_eq!(
        children[0],
        InferredNode::Leaf {
            id: "header".into()
        }
    );

    // Middle band: Horizontal [Leaf(icon), Vertical [Leaf(title), Leaf(subtitle)]]
    let InferredNode::Stack {
        direction: mid_dir,
        gap: mid_gap,
        children: mid_children,
        ..
    } = &children[1]
    else {
        panic!("expected middle Horizontal stack");
    };
    assert_eq!(*mid_dir, InferredDirection::Horizontal);
    assert_eq!(*mid_gap, 16.0);
    assert_eq!(mid_children[0], InferredNode::Leaf { id: "icon".into() });
    let InferredNode::Stack {
        direction: text_dir,
        gap: text_gap,
        children: text_children,
        ..
    } = &mid_children[1]
    else {
        panic!("expected inner Vertical title/subtitle stack");
    };
    assert_eq!(*text_dir, InferredDirection::Vertical);
    assert_eq!(*text_gap, 8.0);
    assert_eq!(
        *text_children,
        vec![
            InferredNode::Leaf { id: "title".into() },
            InferredNode::Leaf {
                id: "subtitle".into()
            },
        ]
    );

    // Footer band: Horizontal [Leaf(cancel), Leaf(confirm)]
    let InferredNode::Stack {
        direction: foot_dir,
        gap: foot_gap,
        children: foot_children,
        ..
    } = &children[2]
    else {
        panic!("expected footer Horizontal stack");
    };
    assert_eq!(*foot_dir, InferredDirection::Horizontal);
    assert_eq!(*foot_gap, 20.0);
    assert_eq!(
        *foot_children,
        vec![
            InferredNode::Leaf {
                id: "cancel".into()
            },
            InferredNode::Leaf {
                id: "confirm".into()
            },
        ]
    );
}

#[test]
fn resized_mesh_samples_use_picker_compatible_display_colors() {
    use futureox_design_kernel::color::{ColorSettings, ColorSpace};
    let mesh = |color: &str| MeshGradient {
        rows: 3,
        columns: 3,
        points: (0..9)
            .map(|index| MeshPoint {
                x: (index % 3) as f64 / 2.,
                y: (index / 3) as f64 / 2.,
                color: color.into(),
                opacity: 1.,
            })
            .collect(),
    };
    let srgb = ColorSettings::default();
    let resized = mesh("#4f46e5").resized(4, 3, Some(srgb)).unwrap();
    assert_eq!(resized.points.len(), 12);
    // Original 3×3 grid resampled to 4×3 inserts rows 1 and 2.
    let inserted = |resized: &MeshGradient, rows: usize, columns: usize| -> Vec<usize> {
        (0..resized.points.len())
            .filter(|index| {
                let row = index / columns;
                let col = index % columns;
                (row == 1 || row == 2) && col < columns && rows == 4 && columns == 3
            })
            .collect()
    };
    let new_indices = inserted(&resized, 4, 3);
    assert_eq!(new_indices.len(), 6);
    for index in new_indices {
        let color = &resized.points[index].color;
        assert!(!color.contains("srgb-linear"), "stayed linear: {color}");
        assert!(color.starts_with("color(srgb "), "picker color: {color}");
    }

    let p3 = ColorSettings {
        document_space: ColorSpace::DisplayP3,
        ..srgb
    };
    let resized_p3 = mesh("color(display-p3 0.2 0.1 0.9)")
        .resized(4, 3, Some(p3))
        .unwrap();
    for index in inserted(&resized_p3, 4, 3) {
        assert!(
            resized_p3.points[index]
                .color
                .starts_with("color(display-p3 ")
        );
    }
}
