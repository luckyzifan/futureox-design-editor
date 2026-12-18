use super::*;

#[test]
fn kind_gates_facet_set() {
    let text = sample_node("n1", "text");
    let kinds: Vec<_> = facet_set(&text).iter().map(|(k, _)| *k).collect();
    assert!(kinds.contains(&FacetKind::Text));
    assert!(!kinds.contains(&FacetKind::Frame));

    let frame = sample_node("n2", "frame");
    let kinds: Vec<_> = facet_set(&frame).iter().map(|(k, _)| *k).collect();
    assert!(kinds.contains(&FacetKind::Frame));
    assert!(kinds.contains(&FacetKind::Transform));
    assert!(kinds.contains(&FacetKind::Blend));
}

#[test]
fn transform_facet_round_trips() {
    let mut n = sample_node("n1", "frame");
    let matrix = [2., 0., 0., 2., 10., -4.];
    apply_facet(&mut n, FacetKind::Transform, &Facet::Transform { matrix }).unwrap();
    assert_eq!(
        facet_view(&n, FacetKind::Transform),
        Some(Facet::Transform { matrix })
    );
}

#[test]
fn stack_facet_writes_layout() {
    let mut n = sample_node("n1", "frame");
    let facet = Facet::Stack {
        horizontal: true,
        grid: false,
        gap: 8.,
        padding: [4.; 4],
    };
    apply_facet(&mut n, FacetKind::Stack, &facet).unwrap();
    let layout = n.layout.as_ref().unwrap();
    assert!(matches!(layout.mode, Flow::Horizontal));
    assert_eq!(layout.gap, 8.);
    assert_eq!(facet_view(&n, FacetKind::Stack), Some(facet));
}

#[test]
fn constraints_facet_round_trips() {
    let mut n = sample_node("n1", "frame");
    let facet = Facet::Constraints {
        horizontal: ConstraintAxis::Scale,
        vertical: ConstraintAxis::Center,
    };
    apply_facet(&mut n, FacetKind::Constraints, &facet).unwrap();
    assert_eq!(facet_view(&n, FacetKind::Constraints), Some(facet));
}

#[test]
fn frame_facet_resize_keeps_extent() {
    let mut n = sample_node("n1", "frame");
    apply_facet(
        &mut n,
        FacetKind::Frame,
        &Facet::Frame {
            width: 200.,
            height: 120.,
            corner_radius: 8.,
        },
    )
    .unwrap();
    assert_eq!((n.width, n.height, n.corner_radius), (200., 120., 8.));
}

#[test]
fn reject_foreign_facet() {
    let mut n = sample_node("n1", "text");
    assert!(
        apply_facet(
            &mut n,
            FacetKind::Frame,
            &Facet::Frame {
                width: 1.,
                height: 1.,
                corner_radius: 0.
            }
        )
        .is_err()
    );
}

#[test]
fn direct_reads_respect_the_same_kind_gate_as_discovery() {
    let node = sample_node("n1", "text");
    assert_eq!(facet_view(&node, FacetKind::Frame), None);
    let capabilities = facet_capabilities(&node);
    assert!(
        capabilities
            .iter()
            .any(|c| c.kind == FacetKind::Text && c.access == FacetAccess::ReadOnly && c.present)
    );
    assert!(
        capabilities
            .iter()
            .any(|c| c.kind == FacetKind::Clip && c.access == FacetAccess::ReadWrite && !c.present)
    );
    assert!(!capabilities.iter().any(|c| c.kind == FacetKind::Frame));
}

#[test]
fn json_contract_uses_frontend_camel_case_fields() {
    for payload in [
        serde_json::json!({"kind":"frame","width":10.,"height":20.,"cornerRadius":3.}),
        serde_json::json!({"kind":"mask","on":true,"maskType":"alpha"}),
        serde_json::json!({"kind":"vector","pointCount":4}),
        serde_json::json!({"kind":"instance","componentId":"c1"}),
        serde_json::json!({"kind":"componentish","componentKey":"key"}),
    ] {
        let facet: Facet = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(serde_json::to_value(facet).unwrap(), payload);
    }
    let legacy: Facet = serde_json::from_str(r#"{"kind":"instance","component_id":"c1"}"#).unwrap();
    assert_eq!(
        serde_json::to_value(legacy).unwrap(),
        serde_json::json!({"kind":"instance","componentId":"c1"})
    );
}

#[test]
fn summary_writes_and_mismatched_payloads_fail_without_mutation() {
    for (node_kind, kind, payload) in [
        ("text", FacetKind::Text, Facet::Text { characters: 5 }),
        ("frame", FacetKind::Effects, Facet::Effects { count: 5 }),
        ("frame", FacetKind::Export, Facet::Export { settings: 5 }),
        ("path", FacetKind::Vector, Facet::Vector { point_count: 5 }),
    ] {
        let mut node = sample_node("n1", node_kind);
        let before = serde_json::to_value(&node).unwrap();
        assert!(
            apply_facet(&mut node, kind, &payload)
                .unwrap_err()
                .contains("read-only")
        );
        assert_eq!(serde_json::to_value(&node).unwrap(), before);
        let mismatch = Facet::Annotation { visible: false };
        assert!(
            apply_facet(&mut node, kind, &mismatch)
                .unwrap_err()
                .contains("does not match")
        );
        assert_eq!(serde_json::to_value(&node).unwrap(), before);
    }
}

#[test]
fn invalid_payload_fails_before_dependent_fields_change() {
    let mut node = sample_node("n1", "frame");
    let before = serde_json::to_value(&node).unwrap();
    for payload in [
        Facet::Frame {
            width: 200.,
            height: -1.,
            corner_radius: 4.,
        },
        Facet::Frame {
            width: f64::NAN,
            height: 60.,
            corner_radius: 4.,
        },
        Facet::Transform {
            matrix: [1., 0., 0., 1., f64::INFINITY, 0.],
        },
        Facet::Blend {
            mode: "normal".into(),
            opacity: 2.,
        },
        Facet::Stack {
            horizontal: true,
            grid: true,
            gap: 0.,
            padding: [0.; 4],
        },
    ] {
        assert!(apply_facet(&mut node, payload.kind(), &payload).is_err());
        assert_eq!(serde_json::to_value(&node).unwrap(), before);
    }
}

#[test]
fn instance_facet_creates_component_link() {
    let mut n = sample_node("n1", "instance");
    apply_facet(
        &mut n,
        FacetKind::Instance,
        &Facet::Instance {
            component_id: "c9".into(),
        },
    )
    .unwrap();
    assert_eq!(n.instance.as_ref().unwrap().component_id, "c9");
}
