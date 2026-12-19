use super::*;

fn import_path(app: &str, legacy_pixels: bool, alias: bool) -> Node {
    let width = 98.;
    let height = 52.;
    let point = |x, y| {
        let (x, y) = if legacy_pixels {
            (x * width, y * height)
        } else {
            (x, y)
        };
        format!("{{{x},{y}}}")
    };
    let mut layer = json!({
        "_class": "shapePath", "do_objectID": "wire", "isClosed": false, "isVisible": true,
        "frame": {"x": 20, "y": 40, "width": width, "height": height},
        "points": [
            {"point": point(0., 1.), "hasCurveFrom": true, "curveFrom": point(0.25, 0.75)},
            {"point": point(0.5, 0.), "hasCurveTo": true, "curveTo": point(0.375, 0.25)},
            {"point": point(1., 1.)}
        ],
    });
    if alias {
        layer["userInfo"] = json!({"com.futureox.design-kernel": {"originalId": "historical-id"}});
    }
    let pages = BTreeMap::from([("p".to_owned(), json!({"layers": [layer]}))]);
    let raw = import_sketch_parts(
        &BTreeMap::new(),
        &json!({"app": app, "version": 197}),
        &json!({"pages": [{"_ref": "pages/p"}]}),
        &pages,
        None,
        &Default::default(),
        false,
    )
    .unwrap();
    let doc = finish_sketch_report(raw).unwrap().document;
    doc.nodes[if alias { "historical-id" } else { "wire" }].clone()
}

#[test]
fn native_path_anchors_and_handles_scale_even_when_a_historical_id_survives() {
    let native = import_path("com.bohemiancoding.sketch3", false, true);
    let control = import_path("com.bohemiancoding.sketch3", false, false);
    let tool = import_path("com.bohemiancoding.sketchtool", false, true);
    let legacy = import_path("com.futureox.design-kernel", true, true);
    let net = native.network.unwrap();
    assert_eq!(Some(&net), control.network.as_ref());
    assert_eq!(Some(&net), tool.network.as_ref());
    assert_eq!(Some(&net), legacy.network.as_ref());
    assert_eq!(
        net.vertices.iter().map(|v| [v.x, v.y]).collect::<Vec<_>>(),
        [[0., 52.], [49., 0.], [98., 52.]]
    );
    assert_eq!(net.edges.len(), 2);
    assert_eq!(net.edges[0].c1, Some(crate::math::Point::new(24.5, 39.)));
    assert_eq!(net.edges[0].c2, Some(crate::math::Point::new(36.75, 13.)));
}
