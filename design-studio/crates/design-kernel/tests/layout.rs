use futureox_design_kernel::{
    Engine, RenderOptions, View,
    font::Fonts,
    layout::{self, SizeMode},
    scene::Document,
};
use serde_json::{Value, json};
fn shape(id: &str, w: f64, h: f64) -> Value {
    json!({"id":id,"kind":"rectangle","width":w,"height":h,"fills":[{"kind":"solid","color":"#7788cc"}]})
}
fn doc(mut parent: Value, children: Vec<Value>) -> Document {
    parent["id"] = json!("p");
    parent["kind"] = json!("frame");
    parent["children"] = json!(
        children
            .iter()
            .map(|n| n["id"].as_str().unwrap())
            .collect::<Vec<_>>()
    );
    let mut nodes = serde_json::Map::new();
    nodes.insert("p".into(), parent);
    for n in children {
        nodes.insert(n["id"].as_str().unwrap().into(), n);
    }
    serde_json::from_value(json!({"schemaVersion":1,"id":"d","name":"layout","pages":[{"id":"page","name":"page","background":"#ffffff","children":["p"]}],"nodes":nodes})).unwrap()
}
fn parent(w: f64, h: f64, mode: &str) -> Value {
    json!({"id":"p","kind":"frame","width":w,"height":h,"layout":{"mode":mode,"padding":[10,10,10,10],"gap":10,"lineGap":5}})
}
fn solve(d: &mut Document) {
    d.validate().unwrap();
    layout::resolve(d, &Fonts::new()).unwrap();
    d.validate().unwrap();
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-6, "{a} != {b}")
}
#[test]
fn horizontal_padding_alignment() {
    let mut p = parent(300., 100., "horizontal");
    p["layout"]["padding"] = json!([5, 15, 7, 10]);
    p["layout"]["align"] = json!("center");
    let mut d = doc(p, vec![shape("a", 30., 20.), shape("b", 40., 25.)]);
    solve(&mut d);
    close(d.nodes["a"].transform.0[4], 10.);
    close(d.nodes["b"].transform.0[4], 50.);
    close(d.nodes["a"].transform.0[5], 39.);
    close(d.nodes["b"].transform.0[5], 36.5);
}
#[test]
fn fill_redistributes_at_max_and_shrinks() {
    let mut a = shape("a", 20., 20.);
    a["sizing"] = json!({"width":"fill","height":"fill","minWidth":20,"maxWidth":60});
    let mut b = shape("b", 30., 20.);
    b["sizing"] = json!({"width":"fill","height":"fill","minWidth":30});
    let mut d = doc(
        parent(300., 100., "horizontal"),
        vec![shape("fixed", 50., 20.), a, b],
    );
    solve(&mut d);
    close(d.nodes["a"].width, 60.);
    close(d.nodes["b"].width, 150.);
    close(d.nodes["a"].height, 80.);
    d.nodes.get_mut("p").unwrap().width = 150.;
    d.nodes.get_mut("p").unwrap().height = 70.;
    solve(&mut d);
    close(d.nodes["a"].width, 30.);
    close(d.nodes["b"].width, 30.);
    close(d.nodes["a"].height, 50.);
}
#[test]
fn fill_splits_free_space_equally_until_a_minimum_or_maximum_binds() {
    for (flow, axis, min, max) in [
        ("horizontal", "width", "minWidth", "maxWidth"),
        ("vertical", "height", "minHeight", "maxHeight"),
    ] {
        let mut frame = parent(300., 300., flow);
        frame["layout"]["padding"] = json!([0, 0, 0, 0]);
        frame["layout"]["gap"] = json!(0);
        let mut a = shape("a", 10., 10.);
        let mut b = shape("b", 10., 10.);
        a["sizing"] = json!({(axis):"fill",(min):20});
        b["sizing"] = json!({(axis):"fill",(min):100});
        let mut d = doc(frame, vec![a, b]);
        let extent = |d: &Document, id: &str| {
            if flow == "horizontal" {
                d.nodes[id].width
            } else {
                d.nodes[id].height
            }
        };
        solve(&mut d);
        close(extent(&d, "a"), 150.);
        close(extent(&d, "b"), 150.);
        let before = d.clone();
        solve(&mut d);
        assert_eq!(d, before);

        // For 150 units of space the second child reaches its minimum.
        let frame = d.nodes.get_mut("p").unwrap();
        if flow == "horizontal" {
            frame.width = 150.;
        } else {
            frame.height = 150.;
        }
        solve(&mut d);
        close(extent(&d, "a"), 50.);
        close(extent(&d, "b"), 100.);

        // A capped third child can coexist with a minimum on the same line.
        let mut c = shape("c", 10., 10.);
        c["sizing"] = json!({(axis):"fill",(max):10});
        d.nodes
            .insert("c".into(), serde_json::from_value(c).unwrap());
        d.nodes.get_mut("p").unwrap().children.push("c".into());
        solve(&mut d);
        close(extent(&d, "a"), 40.);
        close(extent(&d, "b"), 100.);
        close(extent(&d, "c"), 10.);
    }
}
#[test]
fn hidden_and_absolute_children_do_not_expand_hug() {
    let mut p = parent(100., 100., "horizontal");
    p["sizing"] = json!({"width":"hug","height":"hug"});
    let mut hidden = shape("hidden", 500., 500.);
    hidden["visible"] = json!(false);
    let mut absolute = shape("absolute", 10., 10.);
    absolute["transform"] = json!([1, 0, 0, 1, 85, 0]);
    absolute["sizing"] = json!({"absolute":true});
    absolute["constraints"] = json!({"horizontal":"end"});
    let mut d = doc(p, vec![shape("a", 30., 20.), hidden, absolute]);
    solve(&mut d);
    close(d.nodes["p"].width, 50.);
    close(d.nodes["p"].height, 40.);
    // Hug shrinks p from 100 to 50 without including hidden/absolute children;
    // absolute child honors its end constraint (85 + (50 - 100) = 35).
    close(d.nodes["absolute"].transform.0[4], 35.);
}
#[test]
fn absolute_stack_child_follows_parent_resize_constraints() {
    let mut end_badge = shape("badge", 20., 20.);
    end_badge["transform"] = json!([1, 0, 0, 1, 270, 10]);
    end_badge["sizing"] = json!({"absolute":true});
    end_badge["constraints"] =
        json!({"horizontal":"end","vertical":"start","referenceWidth":300,"referenceHeight":100});

    let mut scaled = shape("scaled", 60., 20.);
    scaled["transform"] = json!([1, 0, 0, 1, 30, 10]);
    scaled["sizing"] = json!({"absolute":true});
    scaled["constraints"] = json!({"horizontal":"scale","vertical":"center","referenceWidth":300,"referenceHeight":100});

    let mut stretched = shape("stretched", 260., 20.);
    stretched["transform"] = json!([1, 0, 0, 1, 20, 10]);
    stretched["sizing"] = json!({"absolute":true});
    stretched["constraints"] =
        json!({"horizontal":"stretch","vertical":"end","referenceWidth":300,"referenceHeight":100});

    let mut d = doc(
        parent(300., 100., "horizontal"),
        vec![shape("flow", 40., 20.), end_badge, scaled, stretched],
    );
    solve(&mut d);
    close(d.nodes["badge"].transform.0[4], 270.);

    d.nodes.get_mut("p").unwrap().width = 500.;
    d.nodes.get_mut("p").unwrap().height = 200.;
    solve(&mut d);
    close(d.nodes["badge"].transform.0[4], 470.);
    close(d.nodes["badge"].width, 20.);
    close(d.nodes["scaled"].transform.0[4], 50.);
    close(d.nodes["scaled"].width, 100.);
    close(d.nodes["scaled"].transform.0[5], 60.);
    close(d.nodes["stretched"].transform.0[4], 20.);
    close(d.nodes["stretched"].width, 460.);
    close(d.nodes["stretched"].transform.0[5], 110.);
    for id in ["badge", "scaled", "stretched"] {
        let constraints = d.nodes[id].constraints.as_ref().unwrap();
        assert_eq!(constraints.reference_width, Some(500.));
        assert_eq!(constraints.reference_height, Some(200.));
    }
}

#[test]
fn absolute_non_stack_child_still_follows_end_pin() {
    let mut absolute = shape("absolute", 50., 20.);
    absolute["transform"] = json!([1, 0, 0, 1, 20, 0]);
    absolute["sizing"] = json!({"absolute":true});
    absolute["constraints"] = json!({"horizontal":"end","referenceWidth":400});
    let mut p = parent(400., 100., "none");
    p.as_object_mut().unwrap().remove("layout");
    let mut d = doc(p, vec![absolute]);
    solve(&mut d);
    d.nodes.get_mut("p").unwrap().width = 200.;
    solve(&mut d);
    close(d.nodes["absolute"].transform.0[4], -180.);
    close(d.nodes["absolute"].width, 50.);
    assert_eq!(
        d.nodes["absolute"]
            .constraints
            .as_ref()
            .unwrap()
            .reference_width,
        Some(200.)
    );
}

#[test]
fn hug_fill_cycle_keeps_the_authored_hug_and_resolves_as_fixed() {
    let mut p = parent(120., 80., "horizontal");
    p["sizing"] = json!({"width":"hug","height":"hug"});
    let mut a = shape("a", 30., 20.);
    a["sizing"] = json!({"width":"fill"});
    let mut d = doc(p, vec![a]);
    solve(&mut d);
    // The authored Hug survives for the inspector and Sketch sizing export;
    // this solve still resolves the cyclic axis against the authored width.
    assert_eq!(d.nodes["p"].sizing.as_ref().unwrap().width, SizeMode::Hug);
    close(d.nodes["p"].width, 120.);
    close(d.nodes["a"].width, 100.);
    close(d.nodes["p"].height, 40.);
}
#[test]
fn hug_fill_cycle_grows_to_content_and_padding_without_collapsing_fill_child() {
    let w = 33.44486618041992;
    let h = 19.43405914306641;
    let mut p = parent(100., h, "horizontal");
    p["layout"]["padding"] = json!([16., 16., 16., 16.]);
    p["layout"]["gap"] = json!(12.);
    p["sizing"] = json!({"width": "hug", "height": "hug"});
    let mut fill = shape("fill", w, h);
    fill["sizing"] = json!({"width": "fixed", "height": "fill", "minHeight": 0.01});
    fill["transform"] = json!([-1, 0, 0, 1, 100., 0.]);
    let mut d = doc(p, vec![shape("fixed", w, h), fill]);
    solve(&mut d);
    close(d.nodes["p"].width, 2. * w + 12. + 32.);
    close(d.nodes["p"].height, h + 32.);
    close(d.nodes["fill"].height, h);
    close(d.nodes["fill"].transform.0[4], 16. + w + 12. + w);
    close(d.nodes["fixed"].transform.0[5], 16.);
    close(d.nodes["fill"].transform.0[5], 16.);

    // Switching the same Hug frame to vertical keeps both heights and grows
    // the main (height) axis over both children, gap and padding.
    d.nodes.get_mut("p").unwrap().layout.as_mut().unwrap().mode = layout::Flow::Vertical;
    solve(&mut d);
    close(d.nodes["p"].width, w + 32.);
    close(d.nodes["p"].height, 2. * h + 12. + 32.);
    close(d.nodes["fill"].height, h);
    close(d.nodes["fixed"].transform.0[5], 16.);
    close(d.nodes["fill"].transform.0[5], 16. + h + 12.);
    let settled = d.clone();
    solve(&mut d);
    assert_eq!(d, settled, "hug/fill cycle remains idempotent");
}

#[test]
fn horizontal_wrap_and_vertical_wrap() {
    for vertical in [false, true] {
        let mut p = parent(
            if vertical { 100. } else { 130. },
            if vertical { 130. } else { 100. },
            if vertical { "vertical" } else { "horizontal" },
        );
        p["layout"]["wrap"] = json!(true);
        p["sizing"] = if vertical {
            json!({"width":"hug"})
        } else {
            json!({"height":"hug"})
        };
        let mut d = doc(
            p,
            ["a", "b", "c"]
                .iter()
                .map(|id| {
                    shape(
                        id,
                        if vertical { 20. } else { 50. },
                        if vertical { 50. } else { 20. },
                    )
                })
                .collect(),
        );
        solve(&mut d);
        let c = &d.nodes["c"];
        close(c.transform.0[if vertical { 4 } else { 5 }], 35.);
        close(
            if vertical {
                d.nodes["p"].width
            } else {
                d.nodes["p"].height
            },
            65.,
        );
    }
}
#[test]
fn grid_spans_and_hug_rows() {
    let mut p = parent(320., 200., "grid");
    p["layout"]["columns"] = json!(3);
    p["layout"]["lineGap"] = json!(8);
    p["sizing"] = json!({"height":"hug"});
    let mut a = shape("a", 40., 90.);
    a["sizing"] = json!({"width":"fill","columnSpan":2,"rowSpan":2});
    let mut d = doc(p, vec![a, shape("b", 30., 30.), shape("c", 25., 20.)]);
    solve(&mut d);
    close(d.nodes["a"].width, 196.6666666667);
    close(d.nodes["c"].transform.0[4], 216.6666666667);
    close(d.nodes["c"].transform.0[5], 59.);
    close(d.nodes["p"].height, 110.);
}
// A spanning item raises each spanned Hug row to its equal share
// `(intrinsic - gaps) / span` as a floor, never as an additive deficit
// (#5813): redistributing the deficit onto rows that single-row siblings
// already sized pushed the second-row child down and inflated the taller
// sibling's row. Shares are floors, so a taller single-row sibling keeps
// its own row height.
#[test]
fn grid_span_hug_rows_share_floor_keeps_taller_single_row_sibling() {
    let mut p = parent(320., 200., "grid");
    p["layout"]["columns"] = json!(3);
    p["layout"]["lineGap"] = json!(8);
    p["sizing"] = json!({"height":"hug"});
    let mut a = shape("a", 40., 90.);
    a["sizing"] = json!({"width":"fill","columnSpan":2,"rowSpan":2});
    let mut d = doc(p, vec![a, shape("b", 30., 60.), shape("c", 25., 20.)]);
    solve(&mut d);
    close(d.nodes["a"].height, 90.);
    close(d.nodes["a"].width, 196.6666666667);
    close(d.nodes["b"].transform.0[5], 10.);
    close(d.nodes["c"].transform.0[5], 78.);
    close(d.nodes["p"].height, 129.);
}
#[test]
fn nested_fill_reflows_child_hug_height() {
    let mut inner = parent(40., 10., "horizontal");
    inner["id"] = json!("inner");
    inner["children"] = json!(["a", "b", "c"]);
    inner["layout"]["wrap"] = json!(true);
    inner["sizing"] = json!({"width":"fill","height":"hug"});
    let mut p = parent(200., 100., "vertical");
    p["sizing"] = json!({"height":"hug"});
    let mut d = doc(p, vec![inner]);
    for id in ["a", "b", "c"] {
        d.nodes.insert(
            id.into(),
            serde_json::from_value(shape(id, 60., 20.)).unwrap(),
        );
    }
    solve(&mut d);
    close(d.nodes["inner"].width, 180.);
    close(d.nodes["inner"].height, 65.);
    close(d.nodes["p"].height, 85.);
    d.nodes.get_mut("p").unwrap().width = 300.;
    solve(&mut d);
    close(d.nodes["inner"].height, 40.);
    close(d.nodes["p"].height, 60.);
}
#[test]
fn constraint_anchors_and_idempotence() {
    let mut cs = Vec::new();
    for mode in ["start", "center", "end", "stretch", "scale"] {
        let mut n = shape(mode, 20., 10.);
        n["transform"] = json!([1, 0, 0, 1, 10, 5]);
        n["constraints"] =
            json!({"horizontal":mode,"vertical":mode,"referenceWidth":100,"referenceHeight":80});
        cs.push(n);
    }
    let mut p = parent(200., 160., "none");
    p.as_object_mut().unwrap().remove("layout");
    let mut d = doc(p, cs);
    solve(&mut d);
    for (mode, x, w) in [
        ("start", 10., 20.),
        ("center", 60., 20.),
        ("end", 110., 20.),
        ("stretch", 10., 120.),
        ("scale", 20., 40.),
    ] {
        close(d.nodes[mode].transform.0[4], x);
        close(d.nodes[mode].width, w);
    }
    let before = d.clone();
    solve(&mut d);
    assert_eq!(d, before);
    assert_eq!(
        layout::changes(&serde_json::to_string(&d).unwrap(), &Fonts::new()).unwrap(),
        "{}"
    );
}
#[test]
fn native_cpu_and_gpu_compiler_resolve_same_layout() {
    let mut d = doc(parent(100., 80., "horizontal"), vec![shape("a", 20., 20.)]);
    let mut e = Engine::new();
    e.load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let options = RenderOptions {
        page_id: "page".into(),
        width: 120,
        height: 100,
        view: View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        transparent: true,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    };
    let plan = e.compile_gpu(&options).unwrap();
    close(plan.nodes["a"].matrix.0[4], 10.);
    let actual = e.render(&options).unwrap();
    solve(&mut d);
    let mut reference = Engine::new();
    reference
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    assert_eq!(actual, reference.render(&options).unwrap());
}
#[test]
fn text_advance_drives_hug_width() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let mut fonts = Fonts::new();
    fonts.load(&std::fs::read(path).unwrap()).unwrap();
    let mut p = parent(100., 80., "horizontal");
    p["sizing"] = json!({"width":"hug","height":"hug"});
    let mut text = shape("label", 100., 40.);
    text["kind"] = json!("text");
    text["text"] = json!("设计");
    text["fontSize"] = json!(20);
    text["sizing"] = json!({"width":"hug","height":"hug"});
    let mut d = doc(p, vec![text]);
    layout::resolve(&mut d, &fonts).unwrap();
    let old = d.nodes["p"].width;
    d.nodes.get_mut("label").unwrap().text = "让想法自由生长".into();
    layout::resolve(&mut d, &fonts).unwrap();
    assert!(d.nodes["p"].width > old);
    close(d.nodes["p"].width, d.nodes["label"].width + 20.);
}
#[test]
fn invalid_layout_values_are_rejected() {
    for patch in [
        json!({"width":"fill","minWidth":200,"maxWidth":100}),
        json!({"rowSpan":1000}),
    ] {
        let mut child = shape("a", 10., 10.);
        child["sizing"] = patch;
        assert!(
            doc(parent(100., 80., "horizontal"), vec![child])
                .validate()
                .is_err()
        );
    }
}

#[test]
fn fractional_grid_is_stable_across_json_roundtrips() {
    let mut p = parent(360., 220., "grid");
    p["layout"]["padding"] = json!([16, 16, 16, 16]);
    p["layout"]["gap"] = json!(12);
    p["layout"]["lineGap"] = json!(12);
    p["layout"]["fillRows"] = json!(true);
    let children=(0..5).map(|i|{let mut n=shape(&format!("n{i}"),40.,35.);n["sizing"]=json!({"width":"fill","height":"fill","columnSpan":if i==0{2}else{1},"rowSpan":if i==0{2}else{1}});n}).collect();
    let mut d = doc(p, children);
    solve(&mut d);
    assert_eq!(
        layout::changes(&serde_json::to_string(&d).unwrap(), &Fonts::new()).unwrap(),
        "{}"
    );
}

#[test]
fn rotated_hug_frame_keeps_local_width_without_locking_to_height() {
    let mut p = parent(60., 200., "horizontal");
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(0);
    p["sizing"] = json!({"width":"hug","height":"fixed"});
    p["transform"] = json!([0, 1, -1, 0, 200, 0]);
    let mut d = doc(p, vec![shape("a", 60., 40.)]);
    solve(&mut d);
    close(d.nodes["p"].width, 60.);
    close(d.nodes["p"].height, 200.);
}

#[test]
fn explicit_grid_tracks_honor_stretch_preserve_hug_and_include_borders() {
    let mut p = parent(400., 300., "grid");
    p["layout"]["columns"] = json!(2);
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(10);
    p["layout"]["align"] = json!("stretch");
    p["layout"]["gridColumns"] = json!([{"mode":"flex","value":1},{"mode":"flex","value":1}]);
    let mut d = doc(p, vec![shape("g1", 60., 40.), shape("g2", 60., 40.)]);
    d.schema_version = 38;
    solve(&mut d);
    close(d.nodes["g1"].width, 195.);
    close(d.nodes["g2"].width, 195.);
    close(d.nodes["g2"].transform.0[4], 205.);

    // Authored Hug must not be permanently overwritten to Fixed
    d.nodes.get_mut("p").unwrap().sizing = Some(layout::Sizing {
        width: SizeMode::Hug,
        height: SizeMode::Hug,
        ..Default::default()
    });
    d.nodes.get_mut("g1").unwrap().sizing = Some(layout::Sizing {
        width: SizeMode::Fill,
        height: SizeMode::Fill,
        ..Default::default()
    });
    solve(&mut d);
    assert_eq!(d.nodes["p"].sizing.as_ref().unwrap().width, SizeMode::Hug);
    assert_eq!(d.nodes["p"].sizing.as_ref().unwrap().height, SizeMode::Hug);

    // bordersAffectLayout in explicit grid accounts for container inside stroke
    let mut gp = parent(400., 300., "grid");
    gp["layout"]["columns"] = json!(2);
    gp["layout"]["padding"] = json!([0, 0, 0, 0]);
    gp["layout"]["gap"] = json!(10);
    gp["layout"]["align"] = json!("stretch");
    gp["layout"]["bordersAffectLayout"] = json!(true);
    gp["layout"]["gridColumns"] = json!([{"mode":"flex","value":1},{"mode":"flex","value":1}]);
    gp["strokes"] =
        json!([{"width":12,"align":"inside","paint":{"kind":"solid","color":"#000000"}}]);
    let mut gd = doc(gp, vec![shape("g1", 60., 40.), shape("g2", 60., 40.)]);
    gd.schema_version = 38;
    solve(&mut gd);
    close(gd.nodes["g1"].transform.0[4], 12.);
    close(gd.nodes["g1"].transform.0[5], 12.);
    // (400 - 24 - 10) / 2 = 183
    close(gd.nodes["g1"].width, 183.);
    close(gd.nodes["g2"].width, 183.);
}

#[test]
fn borders_affect_layout_accounts_for_container_inner_stroke_and_per_side_child_stroke() {
    // Container 12px inside stroke -> child placed at (12, 12), Hug adds 24
    let mut p = parent(200., 100., "horizontal");
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(0);
    p["layout"]["bordersAffectLayout"] = json!(true);
    p["strokes"] =
        json!([{"width":12,"align":"inside","paint":{"kind":"solid","color":"#000000"}}]);
    let mut d = doc(p, vec![shape("a", 50., 40.)]);
    d.schema_version = 30;
    solve(&mut d);
    close(d.nodes["a"].transform.0[4], 12.);
    close(d.nodes["a"].transform.0[5], 12.);

    // Container 12px center stroke -> child placed at (6, 6)
    d.nodes.get_mut("p").unwrap().strokes[0].align = "center".into();
    solve(&mut d);
    close(d.nodes["a"].transform.0[4], 6.);
    close(d.nodes["a"].transform.0[5], 6.);

    // Child with bottom-only 10px outside stroke does NOT inflate left/right/top
    let mut p2 = parent(200., 100., "horizontal");
    p2["layout"]["padding"] = json!([0, 0, 0, 0]);
    p2["layout"]["gap"] = json!(10);
    p2["layout"]["bordersAffectLayout"] = json!(true);
    p2["sizing"] = json!({"width":"hug","height":"hug"});
    let mut bottom_only = shape("b1", 50., 40.);
    bottom_only["strokes"] =
        json!([{"width":10,"align":"outside","paint":{"kind":"solid","color":"#000000"}}]);
    bottom_only["strokeWeights"] = json!([0, 0, 10, 0]);
    let mut d2 = doc(p2, vec![bottom_only, shape("b2", 50., 40.)]);
    d2.schema_version = 38;
    solve(&mut d2);
    close(d2.nodes["b1"].transform.0[4], 0.);
    close(d2.nodes["b1"].transform.0[5], 0.);
    // Next sibling in horizontal row is at 50 + 10 = 60 (NOT 50 + 20 + 10 = 80!)
    close(d2.nodes["b2"].transform.0[4], 60.);
    // Hug width = 50 + 10 + 50 = 110; Hug height = 40 + 10 (bottom stroke) = 50!
    close(d2.nodes["p"].width, 110.);
    close(d2.nodes["p"].height, 50.);
}

#[test]
fn rotated_aspect_locked_child_stretches_along_parent_axis_not_perpendicular() {
    let mut p = parent(200., 200., "none");
    p.as_object_mut().unwrap().remove("layout");
    let mut child = shape("r", 40., 20.);
    // 90° CW rotation: local X points +Y (height 40), local Y points -X (width 20).
    // Visual box is x: [90, 110] (width 20), y: [80, 120] (height 40).
    child["transform"] = json!([0, 1, -1, 0, 110, 80]);
    child["constrainProportions"] = json!(true);
    child["constraints"] = json!({
        "horizontal": "stretch",
        "vertical": "start",
        "referenceWidth": 200,
        "referenceHeight": 200
    });
    let mut d = doc(p, vec![child]);
    d.schema_version = 7;
    solve(&mut d);
    d.nodes.get_mut("p").unwrap().width = 300.;
    solve(&mut d);
    // Horizontal stretch (+100) grows visual horizontal span (local height: 20 -> 120),
    // keeping visual vertical span (local width: 40) unchanged!
    close(d.nodes["r"].width, 40.);
    close(d.nodes["r"].height, 120.);
    close(d.nodes["r"].transform.0[4], 210.);
    close(d.nodes["r"].transform.0[5], 80.);
    // Idempotent on re-solve
    assert_eq!(
        layout::changes(&serde_json::to_string(&d).unwrap(), &Fonts::new()).unwrap(),
        "{}"
    );
}

#[test]
fn uniform_grid_justify_borders_and_authored_hug_stay_stable_across_solves() {
    let mut p = parent(400., 300., "grid");
    p["layout"]["columns"] = json!(2);
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(10);
    p["layout"]["justify"] = json!("end");
    p["layout"]["align"] = json!("start");
    p["layout"]["bordersAffectLayout"] = json!(true);
    p["sizing"] = json!({"width":"fixed","height":"hug"});
    let mut bottom_only = shape("b1", 50., 40.);
    bottom_only["strokes"] =
        json!([{"width":10,"align":"outside","paint":{"kind":"solid","color":"#000000"}}]);
    bottom_only["strokeWeights"] = json!([0, 0, 10, 0]);
    let mut d = doc(p, vec![bottom_only, shape("b2", 50., 40.)]);
    d.schema_version = 38;
    solve(&mut d);
    // `justify:end` positions each child inside its 195-wide cell; the
    // bottom-only outside stroke must not shift the child's own origin.
    close(d.nodes["b1"].width, 50.);
    close(d.nodes["b1"].height, 40.);
    close(d.nodes["b1"].transform.0[4], 145.);
    close(d.nodes["b1"].transform.0[5], 0.);
    close(d.nodes["b2"].transform.0[4], 350.);
    close(d.nodes["b2"].transform.0[5], 0.);
    // Hug height = 40 + the bottom-only outside stroke outset.
    close(d.nodes["p"].width, 400.);
    close(d.nodes["p"].height, 50.);
    // The authored Hug mode is not rewritten to Fixed by the solve.
    assert_eq!(d.nodes["p"].sizing.as_ref().unwrap().width, SizeMode::Fixed);
    assert_eq!(d.nodes["p"].sizing.as_ref().unwrap().height, SizeMode::Hug);
    solve(&mut d);
    close(d.nodes["b1"].transform.0[4], 145.);
    close(d.nodes["b1"].transform.0[5], 0.);
    close(d.nodes["p"].height, 50.);
    close(d.nodes["p"].width, 400.);
}

#[test]
fn legacy_group_local_constraints_stay_relative_to_the_group() {
    // A pre-#3169 document pinned a member to the group's own box. Opening and
    // solving it must not reinterpret the same constraint against the frame.
    let mut d: Document = serde_json::from_value(json!({
        "schemaVersion": 10,
        "id": "d",
        "name": "legacy-group-constraints",
        "pages": [{"id": "page", "name": "page", "background": "#ffffff", "children": ["p"]}],
        "nodes": {
            "p": {"id": "p", "kind": "frame", "width": 400.0, "height": 200.0, "children": ["g"]},
            "g": {"id": "g", "kind": "group", "width": 100.0, "height": 100.0,
                "transform": [1, 0, 0, 1, 20.0, 20.0], "children": ["c"]},
            "c": {"id": "c", "kind": "rectangle", "width": 40.0, "height": 30.0,
                "transform": [1, 0, 0, 1, 60.0, 20.0],
                "constraints": {"horizontal": "end", "vertical": "start",
                    "referenceWidth": 100.0, "referenceHeight": 100.0}}
        }
    }))
    .unwrap();
    solve(&mut d);
    close(d.nodes["c"].transform.0[4], 60.0);
    close(d.nodes["c"].transform.0[5], 20.0);
    close(d.nodes["c"].width, 40.0);
}

#[test]
fn frame_scoped_group_members_scale_against_the_enclosing_frame() {
    let mut d: Document = serde_json::from_value(json!({
        "schemaVersion": 10,
        "id": "d",
        "name": "frame-scoped-group-constraints",
        "pages": [{"id": "page", "name": "page", "background": "#ffffff", "children": ["p"]}],
        "nodes": {
            "p": {"id": "p", "kind": "frame", "width": 300.0, "height": 200.0, "children": ["g"]},
            "g": {"id": "g", "kind": "group", "width": 300.0, "height": 40.0,
                "transform": [1, 0, 0, 1, 0.0, 0.0], "children": ["l", "r"]},
            "l": {"id": "l", "kind": "rectangle", "width": 100.0, "height": 40.0,
                "constraints": {"horizontal": "scale", "vertical": "start",
                    "referenceWidth": 300.0, "referenceHeight": 200.0, "frameScoped": true}},
            "r": {"id": "r", "kind": "rectangle", "width": 100.0, "height": 40.0,
                "transform": [1, 0, 0, 1, 200.0, 0.0],
                "constraints": {"horizontal": "scale", "vertical": "start",
                    "referenceWidth": 300.0, "referenceHeight": 200.0, "frameScoped": true}}
        }
    }))
    .unwrap();
    solve(&mut d);
    close(d.nodes["l"].width, 100.0);
    close(d.nodes["r"].transform.0[4], 200.0);
    d.nodes.get_mut("p").unwrap().width = 600.0;
    solve(&mut d);
    close(d.nodes["l"].width, 200.0);
    close(d.nodes["r"].width, 200.0);
    close(d.nodes["r"].transform.0[4], 400.0);
}

#[test]
fn aspect_locked_fill_child_reflows_its_cross_axis_and_parent_hug_height() {
    let mut p = parent(240., 124., "vertical");
    p["layout"]["padding"] = json!([10, 16, 10, 16]);
    p["layout"]["gap"] = json!(0);
    p["sizing"] = json!({"width": "fixed", "height": "hug"});
    let mut child = shape("r", 208., 104.);
    child["sizing"] = json!({"width": "fill", "height": "fixed"});
    child["constrainProportions"] = json!(true);
    child["targetAspectRatio"] = json!([100., 50.]);
    let mut d = doc(p, vec![child]);
    d.schema_version = 7;
    solve(&mut d);
    close(d.nodes["r"].width, 208.);
    close(d.nodes["r"].height, 104.);
    close(d.nodes["p"].height, 124.);

    d.nodes.get_mut("p").unwrap().width = 320.;
    solve(&mut d);
    close(d.nodes["r"].width, 288.);
    close(d.nodes["r"].height, 144.);
    close(d.nodes["p"].height, 164.);
    let settled = d.clone();
    solve(&mut d);
    assert_eq!(d, settled);
}

#[test]
fn aspect_locked_grid_fill_child_preserves_ratio_and_fill_siblings_do_not_lock() {
    let mut p = parent(210., 300., "grid");
    p["layout"]["columns"] = json!(1);
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(0);
    p["layout"]["lineGap"] = json!(0);
    let mut child = shape("r", 105., 50.);
    child["sizing"] = json!({"width": "fill", "height": "fixed"});
    child["constrainProportions"] = json!(true);
    child["targetAspectRatio"] = json!([200., 100.]);
    let mut d = doc(p, vec![child]);
    d.schema_version = 7;
    solve(&mut d);
    close(d.nodes["r"].width, 210.);
    close(d.nodes["r"].height, 105.);

    // Both axes Fill stay independent; the solver owns both dimensions.
    let mut p = parent(210., 300., "grid");
    p["layout"]["columns"] = json!(1);
    p["layout"]["padding"] = json!([0, 0, 0, 0]);
    p["layout"]["gap"] = json!(0);
    p["layout"]["lineGap"] = json!(0);
    p["layout"]["fillRows"] = json!(true);
    let mut child = shape("r", 105., 50.);
    child["sizing"] = json!({"width": "fill", "height": "fill"});
    child["constrainProportions"] = json!(true);
    child["targetAspectRatio"] = json!([200., 100.]);
    let mut d = doc(p, vec![child]);
    d.schema_version = 7;
    solve(&mut d);
    close(d.nodes["r"].width, 210.);
    close(d.nodes["r"].height, 300.);
}

#[test]
fn quarter_turned_fill_child_resizes_the_local_axis_contributing_to_the_parent_axis() {
    for transform in [[0., -1., 1., 0., 40., 100.], [0., 1., -1., 0., 40., 100.]] {
        let mut p = parent(300., 120., "horizontal");
        p["layout"]["padding"] = json!([20, 40, 20, 40]);
        p["layout"]["gap"] = json!(80);
        p["layout"]["align"] = json!("center");
        p["sizing"] = json!({"width": "fixed", "height": "hug"});
        let mut rotated = shape("r", 80., 40.);
        rotated["transform"] = json!(transform);
        rotated["sizing"] = json!({"width": "fill"});
        let sibling = shape("s", 60., 60.);
        let mut d = doc(p, vec![rotated, sibling]);
        solve(&mut d);
        close(d.nodes["r"].width, 80.);
        close(d.nodes["r"].height, 80.);
        close(d.nodes["s"].transform.0[4], 200.);

        d.nodes.get_mut("p").unwrap().width = 360.;
        solve(&mut d);
        close(d.nodes["r"].width, 80.);
        close(d.nodes["r"].height, 140.);
        close(d.nodes["s"].transform.0[4], 260.);
        let settled = d.clone();
        solve(&mut d);
        assert_eq!(d, settled);
    }
}

#[test]
fn empty_hug_auto_layout_frame_keeps_implicit_size_until_flow_children_exist() {
    for mode in ["horizontal", "vertical", "grid"] {
        let mut p = parent(240., 140., mode);
        p["layout"]["padding"] = json!([10, 10, 10, 10]);
        p["sizing"] = json!({"width": "hug", "height": "hug"});
        let mut hidden = shape("hidden", 30., 20.);
        hidden["visible"] = json!(false);
        let mut absolute = shape("absolute", 30., 20.);
        absolute["sizing"] = json!({"absolute": true});
        let mut d = doc(p, vec![hidden, absolute]);
        solve(&mut d);
        close(d.nodes["p"].width, 240.);
        close(d.nodes["p"].height, 140.);

        // A participating flow child resumes ordinary Hug measurement.
        let mut visible = shape("visible", 30., 20.);
        visible["transform"] = json!([1, 0, 0, 1, 0, 0]);
        let serialized: Value = serde_json::to_value(&visible).unwrap();
        d.nodes
            .insert("visible".into(), serde_json::from_value(serialized).unwrap());
        d.nodes.get_mut("p").unwrap().children.push("visible".into());
        solve(&mut d);
        assert!(d.nodes["p"].width < 240. || d.nodes["p"].height < 140.);
    }
}

#[test]
fn wrap_multiline_safe_center_and_end_align_the_whole_line_group() {
    for (align, first_line, second_line) in [
        ("center", 50., 120.),
        ("end", 90., 160.),
    ] {
        let mut p = parent(240., 220., "horizontal");
        p["layout"]["padding"] = json!([10, 10, 10, 10]);
        p["layout"]["gap"] = json!(12);
        p["layout"]["lineGap"] = json!(10);
        p["layout"]["wrap"] = json!(true);
        p["layout"]["align"] = json!(align);
        let children = vec![
            shape("a", 100., 40.),
            shape("b", 100., 60.),
            shape("c", 100., 50.),
        ];
        let mut d = doc(p, children);
        solve(&mut d);
        close(d.nodes["b"].transform.0[5], first_line);
        close(d.nodes["c"].transform.0[5], second_line);
        if align == "center" {
            // Center alignment still centers the shorter child inside its line.
            close(d.nodes["a"].transform.0[5], first_line + 10.);
        }
    }
}
