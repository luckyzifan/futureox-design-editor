use futureox_design_kernel::{
    math::Transform,
    scene::Node,
};

#[test]
fn separated_cubic_segments_with_coincident_endpoints_keep_open_offset_contours() {
    let mut n: Node = serde_json::from_str(include_str!("fixtures/offset-cut-curve.json")).unwrap();
    for offset in [0.01, 0.1, 0.34895833333337123, 0.5, 1., 2., 5., 10., 20.] {
        n.path_offset = offset;
        let (fill, stroke) = n.paths().unwrap_or_else(|e| panic!("offset={offset}: {e}"));
        assert!(fill.commands.is_empty(), "open offset must stay open (no fill)");
        let contours = stroke.flatten(Transform::default(), 0.005).unwrap();
        assert_eq!(contours.len(), 2);
        assert!(contours.iter().all(|c| !c.closed && c.points.len() >= 2));
        assert!(contours.iter().all(|c| c.points.iter().all(|p| p.finite())));
    }
}
#[test]
fn dragging_a_cut_cubic_vertex_keeps_a_tiny_positive_offset_valid() {
    let mut n: Node = serde_json::from_str(include_str!("fixtures/offset-cut-curve.json")).unwrap();
    let p = &mut std::sync::Arc::make_mut(n.network.as_mut().unwrap()).vertices[0];
    p.x -= 30.;
    p.y -= 0.1;
    n.path_offset = 0.001;
    let (fill, stroke) = n.paths().unwrap();
    assert!(fill.commands.is_empty());
    assert!(!stroke.commands.is_empty());
    let contours = stroke.flatten(Transform::default(), 0.0001).unwrap();
    assert!(!contours.is_empty());
    assert!(contours.iter().all(|c| !c.closed && c.points.iter().all(|pt| pt.finite())));
}
