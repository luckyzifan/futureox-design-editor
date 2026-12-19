use super::*;
use std::sync::Arc;
#[test]
fn shared_network_detaches_only_for_a_real_geometry_write() {
    let mut source = crate::facet::sample_node("n", "vector");
    source.width = 10.;
    source.height = 10.;
    source.network=Some(serde_json::from_value(serde_json::json!({"vertices":[{"id":"a","x":-0.0,"y":1.25},{"id":"b","x":10,"y":10}],"edges":[{"id":"e","from":"a","to":"b","c1":{"x":1,"y":2}}],"fillRule":"nonzero"})).unwrap());
    let encoded = serde_json::to_vec(&source).unwrap();
    let mut copy = source.clone();
    assert!(Arc::ptr_eq(
        source.network.as_ref().unwrap(),
        copy.network.as_ref().unwrap()
    ));
    crate::mutation::resize(&mut copy, 10., 10.);
    assert!(Arc::ptr_eq(
        source.network.as_ref().unwrap(),
        copy.network.as_ref().unwrap()
    ));
    crate::mutation::resize(&mut copy, 20., 30.);
    assert!(!Arc::ptr_eq(
        source.network.as_ref().unwrap(),
        copy.network.as_ref().unwrap()
    ));
    assert_eq!(serde_json::to_vec(&source).unwrap(), encoded);
    assert_eq!(copy.network.as_ref().unwrap().vertices[1].x, 20.);
    assert_eq!(copy.network.as_ref().unwrap().vertices[1].y, 30.);
    assert_eq!(
        copy.network.as_ref().unwrap().vertices[0].x.to_bits(),
        (-0_f64).to_bits()
    );
}
#[test]
fn frozen_vector_capacity_keeps_wire_values_and_cold_payloads_are_indirect() {
    let mut n = crate::facet::sample_node("n", "rectangle");
    n.fills.reserve(30);
    n.effects.reserve(10);
    n.strokes.reserve(10);
    let encoded = serde_json::to_vec(&n).unwrap();
    n.compact_storage();
    assert_eq!(serde_json::to_vec(&n).unwrap(), encoded);
    assert_eq!(n.fills.capacity(), n.fills.len());
    assert_eq!(n.effects.capacity(), 0);
    assert_eq!(n.strokes.capacity(), 0);
    assert!(
        std::mem::size_of::<Node>() <= 1024,
        "hot Node slots must not regain inline cold payloads: {}",
        std::mem::size_of::<Node>()
    );
}
#[test]
fn stored_top_left_radius_rounds_the_fill_ahead_of_a_sharp_outline() {
    use crate::math::Point;
    use crate::path::Command;
    let mut node = crate::facet::sample_node("n", "rectangle");
    node.width = 100.;
    node.height = 80.;
    node.radii = [24., 0., 0., 0.];
    let sharp = crate::path::Path::polygon(
        &[
            Point::new(0., 0.),
            Point::new(100., 0.),
            Point::new(100., 80.),
            Point::new(0., 80.),
        ],
        true,
    );
    node.vector_geometry = Some(Arc::new(
        crate::vector_geometry::VectorGeometry::from_paths(&sharp, &sharp, "nonzero").unwrap(),
    ));
    let (fill, stroke) = node.paths().unwrap();
    assert!(
        fill.commands
            .iter()
            .any(|command| matches!(command, Command::Arc { .. }))
    );
    assert!(
        stroke
            .commands
            .iter()
            .any(|command| matches!(command, Command::Arc { .. }))
    );
    let flat = fill
        .flatten(crate::math::Transform::default(), 0.5)
        .unwrap();
    let points = &flat[0].points;
    assert!(points.iter().any(|point| point.x < 8. && point.y < 8.));
    assert!(points.iter().all(|point| point.x > 1. || point.y > 1.));
}

#[test]
fn validate_video_fill_checks_full_canonical_base64_payload() {
    let make_paint = |video: &str| -> Paint {
        serde_json::from_value(serde_json::json!({
            "id": "p1",
            "kind": "image",
            "color": "#000000",
            "opacity": 1.0,
            "visible": true,
            "blend": "normal",
            "stops": [],
            "angle": 0.0,
            "image": "data:image/png;base64,iVBORw0KGgo=",
            "video": video,
            "fit": "cover"
        }))
        .unwrap()
    };
    // Valid MP4 header + valid canonical base64 body
    assert!(
        make_paint("data:video/mp4;base64,AAAAGGZ0eXBpc29tAAAA")
            .validate_media_fill(34)
            .is_ok()
    );
    // Valid 12-char header followed by corrupt base64 characters must fail closed
    assert!(
        make_paint("data:video/mp4;base64,AAAAGGZ0eXBp!!!!")
            .validate_media_fill(34)
            .is_err()
    );
    // Non-canonical trailing padding bits before '==' must fail closed
    assert!(
        make_paint("data:video/mp4;base64,AAAAGGZ0eXBpAB==")
            .validate_media_fill(34)
            .is_err()
    );
}
