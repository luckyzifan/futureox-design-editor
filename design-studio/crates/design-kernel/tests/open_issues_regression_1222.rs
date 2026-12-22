use futureox_design_kernel::{
    fig,
    font::Fonts,
    layout::{self, Flow, GridTrack, GridTrackBase},
    math::{Point, Transform},
    scene::Document,
};
use serde_json::json;

fn doc_from(value: serde_json::Value) -> Document {
    serde_json::from_value(value).unwrap()
}

#[test]
fn issue_4939_4945_4949_rotated_fill_and_aspect_lock_converge_accurately() {
    let fonts = Fonts::default();

    // 90° rotated 50x100 with aspect lock 1:2, width=fill in 200x200 -> 100x200
    let mut d90 = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 200, "height": 200,
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]},
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 50, "height": 100,
                "transform": [0, 1, -1, 0, 0, 0],
                "constrainProportions": true, "targetAspectRatio": [1, 2],
                "sizing": {"width": "fill", "height": "fixed"}
            }
        }
    }));
    layout::resolve(&mut d90, &fonts).unwrap();
    assert!((d90.nodes["c"].width - 100.).abs() < 1e-4, "w={}", d90.nodes["c"].width);
    assert!((d90.nodes["c"].height - 200.).abs() < 1e-4, "h={}", d90.nodes["c"].height);

    // 45° rotated 50x50 aspect-locked 1:1, width=fill -> converges in 1 pass to ~141.421
    let s45 = std::f64::consts::FRAC_1_SQRT_2;
    let mut d45 = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 200, "height": 200,
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]},
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 50, "height": 50,
                "transform": [s45, s45, -s45, s45, 0, 0],
                "constrainProportions": true, "targetAspectRatio": [1, 1],
                "sizing": {"width": "fill", "height": "fixed"}
            }
        }
    }));
    layout::resolve(&mut d45, &fonts).unwrap();
    let expected45 = 200. / std::f64::consts::SQRT_2;
    assert!((d45.nodes["c"].width - expected45).abs() < 1e-3);
    assert!((d45.nodes["c"].height - expected45).abs() < 1e-3);

    // 89° rotated 40x40 width=fill in 300px horizontal AL (height: hug) must not explode to 14,898px
    let rad89 = 89.0_f64.to_radians();
    let (c89, s89) = (rad89.cos(), rad89.sin());
    let mut d89 = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 300, "height": 100,
                "sizing": {"width": "fixed", "height": "hug"},
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]},
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 40, "height": 40,
                "transform": [c89, s89, -s89, c89, 0, 0],
                "sizing": {"width": "fill", "height": "fixed"}
            }
        }
    }));
    layout::resolve(&mut d89, &fonts).unwrap();
    assert!(d89.nodes["c"].height < 305. && d89.nodes["c"].width < 50.);
    assert!(d89.nodes["f"].height < 60., "parent h={}", d89.nodes["f"].height);

    // 60° Fill x Fill in 200x200 must converge cleanly instead of collapsing to 399.98x0.01
    let rad60 = 60.0_f64.to_radians();
    let (c60, s60) = (rad60.cos(), rad60.sin());
    let mut d60 = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 200, "height": 200,
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]},
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 50, "height": 50,
                "transform": [c60, s60, -s60, c60, 0, 0],
                "sizing": {"width": "fill", "height": "fill"}
            }
        }
    }));
    layout::resolve(&mut d60, &fonts).unwrap();
    let expected60 = 200. / (c60 + s60);
    assert!((d60.nodes["c"].width - expected60).abs() < 1e-3);
    assert!((d60.nodes["c"].height - expected60).abs() < 1e-3);

    // #4949 3b: aspect-locked 160x90 width=fill maxHeight=200 in 800px AL -> 355.56 x 200
    let mut d_aspect_max = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 800, "height": 500,
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]},
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 160, "height": 90,
                "constrainProportions": true, "targetAspectRatio": [160, 90],
                "sizing": {"width": "fill", "height": "fixed", "maxHeight": 200}
            }
        }
    }));
    layout::resolve(&mut d_aspect_max, &fonts).unwrap();
    assert!((d_aspect_max.nodes["c"].height - 200.).abs() < 1e-3);
    assert!((d_aspect_max.nodes["c"].width - (200. * 160. / 90.)).abs() < 1e-2);
}

#[test]
fn issue_4939_4945_space_evenly_wrapped_cross_fill_and_negative_gap() {
    let fonts = Fonts::default();

    // SpaceEvenly ignores stale gap=60
    let mut se = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 300, "height": 100,
                "layout": {"mode": "horizontal", "gap": 60, "padding": [0,0,0,0], "justify": "space-evenly"},
                "children": ["a", "b", "c"]
            },
            "a": {"id": "a", "kind": "rectangle", "width": 80, "height": 40},
            "b": {"id": "b", "kind": "rectangle", "width": 80, "height": 40},
            "c": {"id": "c", "kind": "rectangle", "width": 80, "height": 40}
        }
    }));
    layout::resolve(&mut se, &fonts).unwrap();
    assert!((se.nodes["a"].transform.0[4] - 15.).abs() < 1e-6);
    assert!((se.nodes["b"].transform.0[4] - 110.).abs() < 1e-6);
    assert!((se.nodes["c"].transform.0[4] - 205.).abs() < 1e-6);

    // Wrapped cross-axis Fill water-fill (minHeight=80 vs 0.01 -> both 100px) & alignContent space-between ignores lineGap=80
    let mut wf = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 150, "height": 200,
                "sizing": {"width": "fixed", "height": "hug"},
                "layout": {
                    "mode": "horizontal", "wrap": true, "gap": 0, "lineGap": 80,
                    "padding": [0,0,0,0], "alignContent": "space-between"
                },
                "children": ["b1", "b2"]
            },
            "b1": {
                "id": "b1", "kind": "rectangle", "width": 100, "height": 20,
                "sizing": {"width": "fixed", "height": "fill", "minHeight": 80}
            },
            "b2": {
                "id": "b2", "kind": "rectangle", "width": 100, "height": 20,
                "sizing": {"width": "fixed", "height": "fill", "minHeight": 0.01}
            }
        }
    }));
    layout::resolve(&mut wf, &fonts).unwrap();
    assert!((wf.nodes["b1"].height - 100.).abs() < 1e-6, "b1={}", wf.nodes["b1"].height);
    assert!((wf.nodes["b2"].height - 100.).abs() < 1e-6, "b2={}", wf.nodes["b2"].height);

    // Negative gap < -child_width: 5 x 50px gap=-60 -> Hug width = 90px; 3 x 50px justify=end in 100px -> E0 at [50..100]
    let mut nhug = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 100, "height": 40,
                "sizing": {"width": "hug", "height": "fixed"},
                "layout": {"mode": "horizontal", "gap": -60, "padding": [0,0,0,0]},
                "children": ["r0", "r1", "r2", "r3", "r4"]
            },
            "r0": {"id": "r0", "kind": "rectangle", "width": 50, "height": 40},
            "r1": {"id": "r1", "kind": "rectangle", "width": 50, "height": 40},
            "r2": {"id": "r2", "kind": "rectangle", "width": 50, "height": 40},
            "r3": {"id": "r3", "kind": "rectangle", "width": 50, "height": 40},
            "r4": {"id": "r4", "kind": "rectangle", "width": 50, "height": 40}
        }
    }));
    layout::resolve(&mut nhug, &fonts).unwrap();
    assert!((nhug.nodes["f"].width - 90.).abs() < 1e-6, "hug w={}", nhug.nodes["f"].width);

    let mut nend = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 100, "height": 60,
                "layout": {"mode": "horizontal", "gap": -60, "padding": [0,0,0,0], "justify": "end"},
                "children": ["e0", "e1", "e2"]
            },
            "e0": {"id": "e0", "kind": "rectangle", "width": 50, "height": 40},
            "e1": {"id": "e1", "kind": "rectangle", "width": 50, "height": 40},
            "e2": {"id": "e2", "kind": "rectangle", "width": 50, "height": 40}
        }
    }));
    layout::resolve(&mut nend, &fonts).unwrap();
    assert!((nend.nodes["e0"].transform.0[4] - 50.).abs() < 1e-6, "e0.x={}", nend.nodes["e0"].transform.0[4]);
    assert!(nend.nodes["e0"].transform.0[4] + 50. <= 100. + 1e-6);
}

#[test]
fn issue_4940_4946_grid_flex_hug_uniform_ratchet_and_fig_roundtrip() {
    let fonts = Fonts::default();

    // Signed-violation flex distribution: [1fr max:50, 1fr min:120, 1fr] in 300 -> [50, 125, 125]
    let mut g1 = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "width": 300, "height": 80,
                "layout": {
                    "mode": "grid", "columns": 3, "gap": 0, "lineGap": 0, "padding": [0,0,0,0],
                    "gridColumns": [
                        {"mode": "flex", "value": 1, "max": 50},
                        {"mode": "flex", "value": 1, "min": 120},
                        {"mode": "flex", "value": 1}
                    ]
                },
                "children": []
            }
        }
    }));
    let (cols1, _) = layout::grid_tracks(&g1, "g").unwrap();
    assert_eq!(cols1, vec![50., 125., 125.]);

    // Deficit case: [1fr min:120, 1fr max:10, 1fr] in 100 -> [120, 0, 0]
    g1.nodes.get_mut("g").unwrap().width = 100.;
    g1.nodes.get_mut("g").unwrap().layout.as_mut().unwrap().grid_columns = vec![
        GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: Some(120.), max: None },
        GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: None, max: Some(10.) },
        GridTrack::Flex { value: 1. },
    ];
    let (cols2, _) = layout::grid_tracks(&g1, "g").unwrap();
    assert_eq!(cols2, vec![120., 0., 0.]);

    // [1fr min:250, 1fr max:90, 1fr max:90] in 300 -> [250, 25, 25]
    g1.nodes.get_mut("g").unwrap().width = 300.;
    g1.nodes.get_mut("g").unwrap().layout.as_mut().unwrap().grid_columns = vec![
        GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: Some(250.), max: None },
        GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: None, max: Some(90.) },
        GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: None, max: Some(90.) },
    ];
    let (cols3, _) = layout::grid_tracks(&g1, "g").unwrap();
    assert_eq!(cols3, vec![250., 25., 25.]);

    // Hug height with 1fr row tracks and fixed children -> height hugs to 160 (2 x 80)
    let mut ghug = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "width": 400, "height": 100,
                "sizing": {"width": "hug", "height": "hug"},
                "layout": {
                    "mode": "grid", "columns": 2, "gap": 0, "lineGap": 0, "padding": [0,0,0,0],
                    "gridColumns": [{"mode": "flex", "value": 1}, {"mode": "flex", "value": 1}],
                    "gridRows": [{"mode": "flex", "value": 1}, {"mode": "flex", "value": 1}]
                },
                "children": ["a", "b", "c", "d"]
            },
            "a": {"id": "a", "kind": "rectangle", "width": 80, "height": 80},
            "b": {"id": "b", "kind": "rectangle", "width": 80, "height": 80},
            "c": {"id": "c", "kind": "rectangle", "width": 80, "height": 80},
            "d": {"id": "d", "kind": "rectangle", "width": 80, "height": 80}
        }
    }));
    layout::resolve(&mut ghug, &fonts).unwrap();
    assert!((ghug.nodes["g"].width - 160.).abs() < 1e-6);
    assert!((ghug.nodes["g"].height - 160.).abs() < 1e-6, "h={}", ghug.nodes["g"].height);

    // Uniform grid rowSpan=2 + Fill must not ratchet +40px
    let mut gr = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "width": 200, "height": 200,
                "layout": {"mode": "grid", "columns": 2, "gap": 0, "lineGap": 0, "padding": [0,0,0,0]},
                "children": ["d0", "d1", "d2"]
            },
            "d0": {"id": "d0", "kind": "rectangle", "width": 50, "height": 100},
            "d1": {"id": "d1", "kind": "rectangle", "width": 50, "height": 20, "sizing": {"height": "fill", "rowSpan": 2}},
            "d2": {"id": "d2", "kind": "rectangle", "width": 50, "height": 40}
        }
    }));
    layout::resolve(&mut gr, &fonts).unwrap();
    assert!((gr.nodes["d1"].height - 140.).abs() < 1e-6, "d1.h={}", gr.nodes["d1"].height);
    assert!((gr.nodes["d2"].transform.0[5] - 100.).abs() < 1e-6, "d2.y={}", gr.nodes["d2"].transform.0[5]);

    // .fig Grid roundtrip for Flex+max, Flex+min+max, empty 1fr rows, and rowStart
    let fig_doc = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "name": "MyGrid", "kind": "frame", "width": 300, "height": 300,
                "layout": {
                    "mode": "grid", "columns": 3, "gap": 0, "lineGap": 0, "padding": [0,0,0,0],
                    "gridColumns": [
                        {"mode": "flex", "value": 1, "max": 80},
                        {"mode": "flex", "value": 2, "min": 40, "max": 160},
                        {"mode": "flex", "value": 1}
                    ],
                    "gridRows": [
                        {"mode": "flex", "value": 1},
                        {"mode": "flex", "value": 1},
                        {"mode": "flex", "value": 1}
                    ]
                },
                "children": ["c0"]
            },
            "c0": {"id": "c0", "name": "Cell0", "kind": "rectangle", "width": 50, "height": 40}
        }
    }));
    let bytes = fig::export_fig(&fig_doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let rg = reopened.nodes.values().find(|n| n.name == "MyGrid").unwrap();
    let rl = rg.layout.as_ref().expect("grid layout preserved");
    assert_eq!(rl.mode, Flow::Grid);
    assert_eq!(rl.grid_columns[0], GridTrack::MinMax { base: GridTrackBase::Flex(1.), min: None, max: Some(80.) });
    assert_eq!(rl.grid_columns[1], GridTrack::MinMax { base: GridTrackBase::Flex(2.), min: Some(40.), max: Some(160.) });
    assert_eq!(rl.grid_rows.len(), 3, "empty 1fr rows must survive .fig roundtrip");
}

#[test]
fn issue_4941_4947_constraints_clamp_recovery_scaled_stretch_and_sketch_locked_aspect() {
    let fonts = Fonts::default();

    // Stretch shrink to 20x20 then restore to 400x300 recovers exact 320x240
    let mut ds = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 400, "height": 300, "children": ["c"]},
            "c": {
                "id": "c", "kind": "rectangle", "width": 320, "height": 240,
                "transform": [1,0,0,1,40,30],
                "constraints": {"horizontal": "stretch", "vertical": "stretch", "referenceWidth": 400, "referenceHeight": 300}
            }
        }
    }));
    ds.nodes.get_mut("f").unwrap().width = 20.;
    ds.nodes.get_mut("f").unwrap().height = 20.;
    layout::resolve(&mut ds, &fonts).unwrap();
    assert!((ds.nodes["c"].width - 0.01).abs() < 1e-6);
    ds.nodes.get_mut("f").unwrap().width = 400.;
    ds.nodes.get_mut("f").unwrap().height = 300.;
    layout::resolve(&mut ds, &fonts).unwrap();
    assert!((ds.nodes["c"].width - 320.).abs() < 1e-6, "w={}", ds.nodes["c"].width);
    assert!((ds.nodes["c"].height - 240.).abs() < 1e-6, "h={}", ds.nodes["c"].height);

    // Scale shrink to 0.1x0.1 then restore to 200x100 recovers exact 10x10
    let mut dsc = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 200, "height": 100, "children": ["c"]},
            "c": {
                "id": "c", "kind": "rectangle", "width": 10, "height": 10,
                "transform": [1,0,0,1,20,20],
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 200, "referenceHeight": 100}
            }
        }
    }));
    dsc.nodes.get_mut("f").unwrap().width = 0.1;
    dsc.nodes.get_mut("f").unwrap().height = 0.1;
    layout::resolve(&mut dsc, &fonts).unwrap();
    dsc.nodes.get_mut("f").unwrap().width = 200.;
    dsc.nodes.get_mut("f").unwrap().height = 100.;
    layout::resolve(&mut dsc, &fonts).unwrap();
    assert!((dsc.nodes["c"].width - 10.).abs() < 1e-5, "w={}", dsc.nodes["c"].width);
    assert!((dsc.nodes["c"].transform.0[4] - 20.).abs() < 1e-5, "x={}", dsc.nodes["c"].transform.0[4]);

    // 2x scaled matrix child under Stretch must grow visually by +100 (local +50 -> 100), not +200
    let mut dmat = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 300, "height": 100, "children": ["c"]},
            "c": {
                "id": "c", "kind": "rectangle", "width": 50, "height": 25,
                "transform": [2,0,0,2,50,25],
                "constraints": {"horizontal": "stretch", "vertical": "start", "referenceWidth": 200, "referenceHeight": 100}
            }
        }
    }));
    layout::resolve(&mut dmat, &fonts).unwrap();
    assert!((dmat.nodes["c"].width - 100.).abs() < 1e-6, "local w={}", dmat.nodes["c"].width);

    // #4947 #1: constrainProportions=true must still honor sketchFixedUnpinnedAxes
    let mut dpin = doc_from(json!({
        "schemaVersion": 39, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {"id": "f", "kind": "frame", "width": 800, "height": 200, "children": ["c"]},
            "c": {
                "id": "c", "kind": "rectangle", "width": 40, "height": 40,
                "transform": [1,0,0,1,180,80],
                "constrainProportions": true,
                "bindings": {"sketchFixedUnpinnedAxes": "[true,true]"},
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 400, "referenceHeight": 200}
            }
        }
    }));
    layout::resolve(&mut dpin, &fonts).unwrap();
    assert!((dpin.nodes["c"].width - 40.).abs() < 1e-6, "fixed w={}", dpin.nodes["c"].width);
    assert!((dpin.nodes["c"].height - 40.).abs() < 1e-6, "fixed h={}", dpin.nodes["c"].height);
}

#[test]
fn issue_4951_inside_outside_stroke_hit_test_tolerance_and_zero_area_outside_stroke() {
    let rect_inside: futureox_design_kernel::scene::Node = serde_json::from_value(json!({
        "id": "r", "kind": "rectangle", "width": 100, "height": 100,
        "fills": [],
        "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 4, "align": "inside"}]
    })).unwrap();
    // Clicking 0.5px outside left edge with 5px tolerance must hit the inside stroke
    assert!(futureox_design_kernel::hit_test_device(&rect_inside, Point::new(-0.5, 50.), Transform::default(), 5.).unwrap());
    // Clicking 6px outside left edge with 5px tolerance must miss
    assert!(!futureox_design_kernel::hit_test_device(&rect_inside, Point::new(-6.0, 50.), Transform::default(), 5.).unwrap());

    let rect_outside: futureox_design_kernel::scene::Node = serde_json::from_value(json!({
        "id": "r", "kind": "rectangle", "width": 100, "height": 100,
        "fills": [],
        "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 4, "align": "outside"}]
    })).unwrap();
    assert!(futureox_design_kernel::hit_test_device(&rect_outside, Point::new(0.5, 50.), Transform::default(), 5.).unwrap());
    assert!(!futureox_design_kernel::hit_test_device(&rect_outside, Point::new(6.0, 50.), Transform::default(), 5.).unwrap());

    // Zero-area closed 2-vertex path with 10px outside stroke must outline to ~10px thickness, not 20px
    let zero_area: futureox_design_kernel::scene::Node = serde_json::from_value(json!({
        "id": "z", "kind": "vector", "width": 100, "height": 1,
        "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 10, "align": "outside"}],
        "network": {
            "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 100, "y": 0}],
            "edges": [
                {"id": "e1", "from": "a", "to": "b"},
                {"id": "e2", "from": "b", "to": "a"}
            ]
        }
    })).unwrap();
    let outlined_json = futureox_design_kernel::stroke_geometry(&serde_json::to_string(&zero_area).unwrap()).unwrap();
    let outlined: Vec<Vec<Vec<serde_json::Value>>> = serde_json::from_str(&outlined_json).unwrap();
    let max_y = outlined
        .iter()
        .flatten()
        .flatten()
        .filter_map(|p| p.get("y").and_then(|v| v.as_f64()))
        .map(f64::abs)
        .fold(0.0_f64, f64::max);
    assert!((max_y - 5.).abs() < 0.6, "zero-area closed outside stroke half-width should be ~5 (10px total), got {max_y}");
}
