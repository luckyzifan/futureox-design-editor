use futureox_design_kernel::{Engine, RenderOptions, View, fidelity::RasterProfile, math::{Point,Transform}, path::Command, scene::{Document,Network,Node}, vector_brush::{VectorBrush,paths}};
use serde_json::json;
fn network(points:&[(f64,f64)],closed:bool)->Network{
    serde_json::from_value(json!({"vertices":points.iter().enumerate().map(|(i,(x,y))|json!({"id":i.to_string(),"x":x,"y":y})).collect::<Vec<_>>(),"edges":(0..points.len()-usize::from(!closed)).map(|i|json!({"id":format!("e{i}"),"from":i.to_string(),"to":((i+1)%points.len()).to_string()})).collect::<Vec<_>>(),"fillRule":"nonzero"})).unwrap()
}
fn brush() -> VectorBrush {
    VectorBrush {
        source: network(&[(-2., -1.), (2., -1.), (2., 1.), (-2., 1.)], true),
        mode: "scatter".into(),
        direction: None,
        width: 4.,
        spacing: 10.,
        seed: 0,
        rotation: 0.,
        rotation_variance: 0.,
        scale_variance: 0.,
        scatter: 0.,
        follow_tangent: true,
        source_bounds: None,
        layers: vec![],
        tilt_angle: 0.,
        tilt_scale: 0.,
        tilt_samples: vec![],
    }
}
fn fixture(b:VectorBrush,g:Network)->Document{serde_json::from_value(json!({"schemaVersion":15,"id":"d","name":"Brush","pages":[{"id":"p","name":"P","background":"#ffffff","children":["n"]}],"nodes":{"n":{"id":"n","kind":"vector","width":40,"height":20,"transform":[1,0,0,1,16,24],"fills":[{"kind":"solid","color":"#426bdf"}],"network":g,"vectorBrush":b}}})).unwrap()}
#[test]
fn straight_stretch_is_affine_and_preserves_source_cubics(){
    let mut b=brush();b.mode="stretch".into();b.source.edges[0].c1=Some(Point::new(-1.,-1.));b.source.edges[0].c2=Some(Point::new(1.,-1.));
    let p=paths(&network(&[(-10.,5.),(30.,5.)],false),&b).unwrap();
    assert!(p.commands.iter().any(|c|matches!(c,Command::Cubic(..))));
    let c=p.flatten(Transform::default(),0.001).unwrap();assert!(c.iter().flat_map(|c|&c.points).all(|p|p.x>=-10.&&p.x<=30.&&p.y>=3.&&p.y<=7.));
}
#[test]
fn scatter_is_seeded_and_closed_guides_do_not_duplicate_seam(){
    let g=network(&[(0.,0.),(10.,0.),(10.,10.),(0.,10.)],true);let mut b=brush();
    let p=paths(&g,&b).unwrap();assert_eq!(p.commands.iter().filter(|c|matches!(c,Command::Move(_))).count(),4);
    b.rotation_variance=1.;b.scale_variance=0.4;b.scatter=3.;let p=paths(&g,&b).unwrap();assert_eq!(p,paths(&g,&b).unwrap());b.seed=1;assert_ne!(p,paths(&g,&b).unwrap());
}
fn distance_to_contour(path:&futureox_design_kernel::path::Path,point:Point)->f64{
    let flat=path.flatten(Transform::default(),1e-7).unwrap();
    let mut best=f64::MAX;
    for contour in flat{
        for window in contour.points.windows(2){
            let (a,b)=(window[0],window[1]);
            let chord=b-a;let denom=chord.dot(chord).max(1e-30);
            let t=((point-a).dot(chord)/denom).clamp(0.,1.);
            best=best.min((point-a.lerp(b,t)).length());
        }
    }
    best
}
#[test]
fn ordinary_tight_freehand_curve_accepts_stretch_at_brush_width() {
    let points = [
        (0., 139.91392705680448),
        (15.18987341772152, 204.2155475480214),
        (48.10126582278481, 279.66492820627514),
        (75.9493670886076, 235.91273836890232),
        (118.9873417721519, 61.2683070918966),
        (154.43037974683546, 1.267801750654229),
        (184.81012658227849, 75.61230656558757),
        (200., 139.91392705680445),
    ];
    let controls = [
        ((4.887441484154995, 161.38736177833155), (9.72310468327689, 182.8800974733091)),
        ((18.66548578423579, 217.780005407304), (32.22583752549734, 275.5067618855794)),
        ((62.04895641646677, 283.318172464765), (73.31066015201237, 244.35133408680954)),
        ((93.84966636629822, 178.66750710086114), (103.08808619021956, 119.05952905816474)),
        ((121.34717394606005, 52.690698897432156), (136.60751199916672, -9.596085104156629)),
        ((169.64249083010156, 10.540308059468288), (180.6575883182446, 59.405973881820245)),
        ((190.2768953167231, 96.94775664029981), (195.11255851584497, 118.44049233527744)),
    ];
    let mut guide = network(&points, false);
    for (edge, ((x1, y1), (x2, y2))) in guide.edges.iter_mut().zip(controls) {
        edge.c1 = Some(Point::new(x1, y1));
        edge.c2 = Some(Point::new(x2, y2));
    }
    let heist = network(
        &[
            (0., 0.),
            (4., -2.),
            (16., -8.),
            (28., -5.),
            (40., -1.),
            (40., 1.),
            (28., 5.),
            (16., 8.),
            (4., 2.),
        ],
        true,
    );
    for width in [12., 24.] {
        let mut art = brush();
        art.mode = "stretch".into();
        art.width = width;
        art.source = heist.clone();
        let mapped = paths(&guide, &art).unwrap_or_else(|error| panic!("width {width}: {error}"));
        assert!(mapped.commands.len() > 2, "{}", mapped.commands.len());
    }
}
#[test]
fn curved_scatter_preserves_beziers_and_curved_stretch_follows_the_frame(){
    let mut g=network(&[(0.,0.),(40.,0.)],false);g.edges[0].c1=Some(Point::new(0.,40.));g.edges[0].c2=Some(Point::new(40.,40.));
    let mut b=brush();b.source.edges[0].c1=Some(Point::new(-1.,-1.));b.source.edges[0].c2=Some(Point::new(1.,-1.));
    let scatter=paths(&g,&b).unwrap();
    assert!(scatter.commands.iter().any(|c|matches!(c,Command::Cubic(..))));
    assert_eq!(scatter,paths(&g,&b).unwrap());
    b.mode="stretch".into();
    let stretched=paths(&g,&b).unwrap();
    assert!(stretched.commands.iter().any(|c|matches!(c,Command::Cubic(..))),"curved stretch keeps cubic commands");
    assert!(stretched.commands.len()<100_000);
    assert_eq!(stretched.commands,paths(&g,&b).unwrap().commands);
    // Symmetric analytic cubic: length 200, arc midpoint (30,75), tangent +x.
    let mut analytic=network(&[(-20.,0.),(80.,0.)],false);
    analytic.edges[0].c1=Some(Point::new(-20.,100.));analytic.edges[0].c2=Some(Point::new(80.,100.));
    let mut width=b.clone();width.width=2.;
    let mapped=paths(&analytic,&width).unwrap();
    let gap=distance_to_contour(&mapped,Point::new(30.,76.));
    assert!(gap*32.<0.00064,"curved stretch left the 3200% position budget, gap {gap}");
    let cusp_guide=network(&[(0.,0.),(10.,0.),(0.,0.)],false);
    let cusp=paths(&cusp_guide,&width).unwrap();
    assert!(cusp.commands.iter().any(|c|matches!(c,Command::Arc{sweep,..} if (sweep.abs()-std::f64::consts::PI).abs()<1e-6)),"a reversal sweeps +pi");
    assert!(distance_to_contour(&cusp,Point::new(9.,0.))<1e-6,"cusp arc missed the deterministic semicircle");
    assert_eq!(cusp.commands,paths(&cusp_guide,&width).unwrap().commands);
    let corner=paths(&network(&[(0.,0.),(10.,0.),(10.,10.)],false),&width).unwrap();
    for point in [Point::new(0.,1.),Point::new(10.,1.),Point::new(9.,0.),Point::new(9.,10.)]{
        assert!(distance_to_contour(&corner,point)<1e-6,"corner stretch missed {point:?}");
    }
    let closed=paths(&network(&[(0.,0.),(30.,0.),(30.,20.),(0.,20.)],true),&width).unwrap();
    let contours=closed.flatten(Transform::default(),1e-6).unwrap();
    assert!(contours.iter().any(|c|c.closed));
    assert!(closed.commands.iter().filter(|c|matches!(c,Command::Arc{..})).count()>=3);
}
#[test]
fn curved_stretch_render_pick_export_and_gpu_scene_share_one_derived_path(){
    let mut g=network(&[(-20.,0.),(80.,0.)],false);
    g.edges[0].c1=Some(Point::new(-20.,100.));g.edges[0].c2=Some(Point::new(80.,100.));
    let mut b=brush();b.mode="stretch".into();b.width=2.;
    let d=fixture(b,g);d.validate().unwrap();
    let json=serde_json::to_string(&d).unwrap();
    let reopened:Document=serde_json::from_str(&json).unwrap();
    assert_eq!(reopened.nodes["n"].vector_brush,d.nodes["n"].vector_brush);
    let options=RenderOptions{page_id:"p".into(),width:120,height:140,view:View{x:0.,y:0.,zoom:1.},transparent:true,grid:false,pixel_preview:None,animation:None,raster_profile:RasterProfile::FigmaSoftware,interactive_effects:false,checkerboard:false};
    let mut engine=Engine::new();engine.load_document(&json).unwrap();
    let rgba=engine.render(&options).unwrap();
    assert!(rgba.chunks_exact(4).any(|p|p[3]>0),"CPU render of curved stretch is empty");
    let scene=engine.compile_gpu(&options).unwrap();
    assert!(!scene.curves.is_empty(),"official WebGPU scene did not receive curved-stretch crossings");
    let node=&d.nodes["n"];
    let svg=futureox_design_kernel::export::svg_paths(node,&futureox_design_kernel::font::Fonts::new()).unwrap();
    assert!(svg.fill.contains('C')||svg.fill.contains('A'),"SVG dropped the curved stretch outline");
    let pdf=engine.export_pdf_vector(&options).unwrap();
    let pdf=String::from_utf8_lossy(&pdf);
    assert!(pdf.contains(" c ")||pdf.contains("\nc "),"vector PDF dropped the curved stretch cubics");
    assert!(futureox_design_kernel::hit_test_fill_device(node,Point::new(30.,75.),Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(node,Point::new(30.,120.),Transform::default()).unwrap());
    assert!(futureox_design_kernel::interop::export_sketch(&d).is_err());
}
#[test]
fn invalid_input_and_budgets_are_errors(){let g=network(&[(0.,0.),(100.,0.)],false);let mut b=brush();b.spacing=0.001;assert!(paths(&g,&b).unwrap_err().contains("budget"));b.spacing=10.;b.width=f64::NAN;assert!(paths(&g,&b).is_err());b.width=4.;b.source.vertices[0].x=f64::INFINITY;assert!(paths(&g,&b).is_err());assert!(paths(&network(&[(0.,0.),(0.,0.)],false),&brush()).is_err());}
#[test]
fn source_guide_seed_survive_roundtrip_and_cpu_pixels_and_hit_use_derived_geometry(){
    let d=fixture(brush(),network(&[(0.,0.),(40.,0.)],false));d.validate().unwrap();let json=serde_json::to_string(&d).unwrap();let reopened:Document=serde_json::from_str(&json).unwrap();assert_eq!(d,reopened);
    let options=RenderOptions{page_id:"p".into(),width:80,height:48,view:View{x:0.,y:0.,zoom:1.},transparent:true,grid:false,pixel_preview:None,animation:None,raster_profile:RasterProfile::FigmaSoftware,interactive_effects:false,checkerboard:false};
    let mut e=Engine::new();e.load_document(&json).unwrap();let rgba=e.render(&options).unwrap();assert!(rgba.chunks_exact(4).any(|p|p[3]>0));
    let mut e2=Engine::new();e2.load_document(&serde_json::to_string(&reopened).unwrap()).unwrap();assert_eq!(rgba,e2.render(&options).unwrap());
    let n=&d.nodes["n"];
    let svg=futureox_design_kernel::export::svg_paths(n,&futureox_design_kernel::font::Fonts::new()).unwrap();assert!(svg.fill.matches('M').count()>=5);
    let mut zoom=options.clone();zoom.view.zoom=32.;zoom.view.x=-14.*32.;zoom.view.y=-22.*32.;let pixels=e.render(&zoom).unwrap();assert!(pixels.chunks_exact(4).any(|p|p[3]>0));
assert!(futureox_design_kernel::hit_test_fill_device(n,Point::new(0.,1.),Transform::default()).unwrap());assert!(!futureox_design_kernel::hit_test_fill_device(n,Point::new(5.,1.),Transform::default()).unwrap());
}
#[test]
fn closed_cubic_seam_count_is_certified_or_explicitly_rejected(){
    let mut g=network(&[(0.,0.),(100.,0.)],true);g.edges[0].c1=Some(Point::new(0.,100.));g.edges[0].c2=Some(Point::new(100.,100.));let mut b=brush();b.spacing=100.;
    match paths(&g,&b){Ok(p)=>assert_eq!(p.commands.iter().filter(|c|matches!(c,Command::Move(_))).count(),3),Err(e)=>assert!(e.contains("seam count is ambiguous"))}
    b.spacing=97.;let p=paths(&g,&b).unwrap();assert_eq!(p.commands.iter().filter(|c|matches!(c,Command::Move(_))).count(),4);
}
#[test]
fn embedded_source_identifiers_and_faces_are_validated_at_native_boundary(){
    let g=network(&[(0.,0.),(40.,0.)],false);
    let mut b=brush();b.source.edges[1].id=b.source.edges[0].id.clone();assert!(paths(&g,&b).unwrap_err().contains("identifiers"));
    let mut b=brush();b.source.vertices[0].id=String::new();assert!(paths(&g,&b).is_err());
    let mut b=brush();b.source.filled_faces=Some(vec![vec!["missing".into()]]);assert!(paths(&g,&b).unwrap_err().contains("fill faces"));
    let mut b=brush();b.source.filled_faces=Some(vec![vec![];4097]);assert!(paths(&g,&b).is_err());
    let mut value=serde_json::to_value(brush()).unwrap();for seed in [json!(-1),json!(0.5),json!(4294967296u64)]{value["seed"]=seed;assert!(serde_json::from_value::<VectorBrush>(value.clone()).is_err())}
}
#[test]
fn sketch_export_rejects_brush_instead_of_serializing_only_guide(){
    let d=fixture(brush(),network(&[(0.,0.),(40.,0.)],false));
    let error=futureox_design_kernel::interop::export_sketch(&d).unwrap_err().to_string();
    assert!(error.contains("vector brush"));assert!(error.contains("native FD"));assert!(error.contains("bake"));
    let restored:Document=serde_json::from_slice(&serde_json::to_vec(&d).unwrap()).unwrap();
    assert_eq!(restored,d);assert!(futureox_design_kernel::interop::export_sketch(&restored).is_err());
}
#[test]
fn scatter_midpoint_matches_analytic_cubic_position_at_3200_percent(){
    let mut g=network(&[(0.,0.),(100.,0.)],false);g.edges[0].c1=Some(Point::new(0.,100.));g.edges[0].c2=Some(Point::new(100.,100.));
    let mut b=brush();b.spacing=100.;let p=paths(&g,&b).unwrap();
    let starts:Vec<_>=p.commands.iter().filter_map(|c|if let Command::Move(p)=c{Some(*p)}else{None}).collect();
    assert!(starts.len()>=2);let midpoint=starts[1];
    // The artwork's first corner is (-4,-2) relative to the station center.
    assert!((midpoint.x-46.).hypot(midpoint.y-73.)*32.<0.001);
}

#[test]
fn direction_backward_reverses_asymmetric_stretch_and_scatter_brushes() {
    // Asymmetric wedge: narrow on left (x=0, y in [-1, 1]), wide on right (x=20, y in [-8, 8]).
    let wedge = network(&[(0., -1.), (20., -8.), (20., 8.), (0., 1.)], true);
    let guide = network(&[(0., 20.), (100., 20.)], false);
    let mut fwd = brush();
    fwd.mode = "stretch".into();
    fwd.width = 16.;
    fwd.source = wedge.clone();
    fwd.direction = Some("forward".into());
    let mut bwd = fwd.clone();
    bwd.direction = Some("backward".into());

    let doc_fwd = fixture(fwd.clone(), guide.clone());
    let doc_bwd = fixture(bwd.clone(), guide.clone());
    doc_fwd.validate().unwrap();
    doc_bwd.validate().unwrap();
    let n_fwd = &doc_fwd.nodes["n"];
    let n_bwd = &doc_bwd.nodes["n"];
    // At x=90, y=26 (offset +6 from guide y=20): forward is inside wide tail, backward is outside narrow tip.
    assert!(futureox_design_kernel::hit_test_fill_device(n_fwd, Point::new(90., 26.), Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(n_bwd, Point::new(90., 26.), Transform::default()).unwrap());
    // At x=10, y=26: backward is inside wide head, forward is outside narrow tail.
    assert!(futureox_design_kernel::hit_test_fill_device(n_bwd, Point::new(10., 26.), Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(n_fwd, Point::new(10., 26.), Transform::default()).unwrap());

    // Scatter backward flips stamp orientation as well.
    let mut sfwd = brush();
    sfwd.source = wedge;
    sfwd.width = 16.;
    sfwd.spacing = 40.;
    sfwd.direction = Some("forward".into());
    let mut sbwd = sfwd.clone();
    sbwd.direction = Some("backward".into());
    assert_ne!(paths(&guide, &sfwd).unwrap(), paths(&guide, &sbwd).unwrap());
}

#[test]
fn width_profile_modulates_stretch_and_scatter_brush_width_along_guide() {
    let guide = network(&[(0., 30.), (100., 30.)], false);
    let mut stretch_brush = brush();
    stretch_brush.mode = "stretch".into();
    stretch_brush.width = 10.;
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 15,
        "id": "d",
        "name": "PressuredBrush",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["s", "c"]}],
        "nodes": {
            "s": {
                "id": "s", "kind": "vector", "width": 100, "height": 60,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{"kind": "solid", "color": "#2244aa"}],
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#2244aa"},
                    "width": 10, "align": "center", "cap": "butt", "join": "miter", "miterLimit": 4,
                    "visible": false,
                    "widthProfile": [
                        {"position": 0.0, "left": 0.3, "right": 0.3},
                        {"position": 0.5, "left": 2.0, "right": 2.0},
                        {"position": 1.0, "left": 0.4, "right": 0.4}
                    ]
                }],
                "network": guide,
                "vectorBrush": stretch_brush
            },
            "c": {
                "id": "c", "kind": "vector", "width": 100, "height": 60,
                "transform": [1, 0, 0, 1, 0, 80],
                "fills": [{"kind": "solid", "color": "#aa2244"}],
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#aa2244"},
                    "width": 10, "align": "center", "cap": "butt", "join": "miter", "miterLimit": 4,
                    "visible": false,
                    "widthProfile": [
                        {"position": 0.0, "left": 0.25, "right": 0.25},
                        {"position": 0.5, "left": 2.0, "right": 2.0},
                        {"position": 1.0, "left": 0.25, "right": 0.25}
                    ]
                }],
                "network": network(&[(0., 30.), (100., 30.)], false),
                "vectorBrush": {
                    "source": network(&[(-2., -2.), (2., -2.), (2., 2.), (-2., 2.)], true),
                    "mode": "scatter",
                    "width": 10.0,
                    "spacing": 50.0,
                    "seed": 3,
                    "rotation": 0.0,
                    "rotationVariance": 0.0,
                    "scaleVariance": 0.0,
                    "scatter": 0.0,
                    "followTangent": true
                }
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let s_node = &doc.nodes["s"];
    // Half-width at x=50 is 0.5 * 10 * 2.0 = 10 -> y=38 hits; at x=5 half-width is ~1.8 -> y=34 misses.
    assert!(futureox_design_kernel::hit_test_fill_device(s_node, Point::new(50., 38.), Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(s_node, Point::new(5., 34.), Transform::default()).unwrap());

    let c_node = &doc.nodes["c"];
    // Middle scatter stamp at x=50 has scale 2.0 (half-width 10), start stamp at x=0 has scale 0.25 (half-width 1.25).
    assert!(futureox_design_kernel::hit_test_fill_device(c_node, Point::new(50., 38.), Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(c_node, Point::new(0., 34.), Transform::default()).unwrap());
}

#[test]
fn multi_contour_evenodd_hole_brush_and_multi_subpath_guides_preserve_holes() {
    // Same clockwise winding on outer [-10,-8..10,8] and inner [-4,-3..4,3] with fillRule="evenodd"
    // must punch a transparent hole even after normalization to nonzero fill output.
    let source: Network = serde_json::from_value(json!({
        "fillRule": "evenodd",
        "vertices": [
            {"id": "o0", "x": -10.0, "y": -8.0}, {"id": "o1", "x": 10.0, "y": -8.0},
            {"id": "o2", "x": 10.0, "y": 8.0}, {"id": "o3", "x": -10.0, "y": 8.0},
            {"id": "i0", "x": -4.0, "y": -3.0}, {"id": "i1", "x": 4.0, "y": -3.0},
            {"id": "i2", "x": 4.0, "y": 3.0}, {"id": "i3", "x": -4.0, "y": 3.0}
        ],
        "edges": [
            {"id": "oe0", "from": "o0", "to": "o1"}, {"id": "oe1", "from": "o1", "to": "o2"},
            {"id": "oe2", "from": "o2", "to": "o3"}, {"id": "oe3", "from": "o3", "to": "o0"},
            {"id": "ie0", "from": "i0", "to": "i1"}, {"id": "ie1", "from": "i1", "to": "i2"},
            {"id": "ie2", "from": "i2", "to": "i3"}, {"id": "ie3", "from": "i3", "to": "i0"}
        ]
    }))
    .unwrap();
    // Multi-subpath guide: two parallel horizontal segments at y=20 and y=60.
    let guide: Network = serde_json::from_value(json!({
        "fillRule": "nonzero",
        "vertices": [
            {"id": "g0", "x": 10.0, "y": 20.0}, {"id": "g1", "x": 90.0, "y": 20.0},
            {"id": "g2", "x": 10.0, "y": 60.0}, {"id": "g3", "x": 90.0, "y": 60.0}
        ],
        "edges": [
            {"id": "ge0", "from": "g0", "to": "g1"},
            {"id": "ge1", "from": "g2", "to": "g3"}
        ]
    }))
    .unwrap();
    let mut b = brush();
    b.mode = "stretch".into();
    b.width = 16.;
    b.source = source;
    let doc = fixture(b, guide);
    doc.validate().unwrap();
    let node = &doc.nodes["n"];
    // Center of hole at (50, 20) and (50, 60) must be empty; outer ring at (50, 14) and (50, 54) must hit!
    assert!(!futureox_design_kernel::hit_test_fill_device(node, Point::new(50., 20.), Transform::default()).unwrap());
    assert!(!futureox_design_kernel::hit_test_fill_device(node, Point::new(50., 60.), Transform::default()).unwrap());
    assert!(futureox_design_kernel::hit_test_fill_device(node, Point::new(50., 14.), Transform::default()).unwrap());
    assert!(futureox_design_kernel::hit_test_fill_device(node, Point::new(50., 54.), Transform::default()).unwrap());
}

#[test]
fn dynamic_stroke_perturbs_and_smooths_guides_deterministically() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 15,
        "id": "d",
        "name": "Dynamic",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["plain", "wiggled"]}],
        "nodes": {
            "plain": {
                "id": "plain", "kind": "vector", "width": 120, "height": 40,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [],
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 4, "align": "center", "cap": "round", "join": "round", "miterLimit": 4, "visible": true}],
                "network": network(&[(10., 20.), (110., 20.)], false)
            },
            "wiggled": {
                "id": "wiggled", "kind": "vector", "width": 120, "height": 40,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [],
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 4, "align": "center", "cap": "round", "join": "round", "miterLimit": 4, "visible": true}],
                "network": network(&[(10., 20.), (110., 20.)], false),
                "dynamicStroke": {"frequency": 2.0, "wiggle": 1.5, "smoothen": 0.6, "seed": 42}
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let plain_stroke = doc.nodes["plain"].paths().unwrap().1;
    let wiggled_stroke = doc.nodes["wiggled"].paths().unwrap().1;
    assert_ne!(plain_stroke, wiggled_stroke);
    assert_eq!(wiggled_stroke, doc.nodes["wiggled"].paths().unwrap().1, "dynamicStroke must be deterministic");
    let reopened: Document = serde_json::from_str(&serde_json::to_string(&doc).unwrap()).unwrap();
    assert_eq!(reopened.nodes["wiggled"].dynamic_stroke, doc.nodes["wiggled"].dynamic_stroke);
}

#[test]
fn hidden_guided_pressure_profile_expands_along_the_open_guide_not_the_closed_brush_outline() {
    // #3306: Heist keeps the pressure profile on a hidden helper stroke whose
    // widths differ at the open guide's two ends (0.4 vs 1.84). Expanding that
    // hidden stroke used to project the profile onto the generated closed
    // brush outline and fail the closed seam check.
    let guide = network(&[(12., 22.), (50., 42.), (82., 30.), (120., 68.)], false);
    let mut stretch_brush = brush();
    stretch_brush.mode = "stretch".into();
    stretch_brush.width = 12.;
    let node: Node = serde_json::from_value(json!({
        "id": "heist", "kind": "vector", "width": 120, "height": 80,
        "transform": [1, 0, 0, 1, 0, 0],
        "fills": [{"kind": "solid", "color": "#2668b0"}],
        "strokes": [{
            "paint": {"kind": "solid", "color": "#2668b0"},
            "width": 12, "align": "center", "cap": "butt", "join": "miter", "miterLimit": 4,
            "visible": false,
            "widthProfile": [
                {"position": 0.0, "left": 0.4, "right": 0.4},
                {"position": 0.5, "left": 2.0, "right": 2.0},
                {"position": 1.0, "left": 1.84, "right": 1.84}
            ]
        }],
        "network": guide,
        "vectorBrush": stretch_brush
    }))
    .unwrap();
    node.validate_strokes().unwrap();
    let fill = node.paths().unwrap().0;
    assert!(!fill.commands.is_empty(), "generated brush fill stays available");
    let expanded: Vec<Vec<Vec<Point>>> = serde_json::from_str(
        &futureox_design_kernel::stroke_geometry(&serde_json::to_string(&node).unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(expanded.len(), 1);
    let points: Vec<Point> = expanded[0].iter().flatten().copied().collect();
    assert!(!points.is_empty(), "hidden guide profile expands along the open guide");
    assert!(points.iter().any(|point| point.x < 40.), "contour spans the guide start");
    assert!(points.iter().any(|point| point.x > 80.), "contour spans the guide tail");
}
