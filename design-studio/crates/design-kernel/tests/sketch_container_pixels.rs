//! Synthetic Sketch 2026.4.1 archives. The optional macOS checks export the
//! input and the rewritten file independently with the same sketchtool.
use futureox_design_kernel::{
    Engine, RenderOptions, binfmt,
    editing::{DocumentEditor, DocumentPatch},
    interop::{export_sketch, import_sketch_report},
    scene::Document,
};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn id(n: u32) -> String {
    format!("10000000-0000-4000-8000-{n:012X}")
}

fn archive(layers: Vec<Value>) -> Vec<u8> {
    let page_id = id(2);
    let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, val) in [
        (
            "meta.json",
            json!({"version":197, "compatibilityVersion":99, "appVersion":"2026.4.1","build":238420}),
        ),
        (
            "document.json",
            json!({"_class":"document","do_objectID":id(1),"colorSpace":1,"pages":[
            {"_class":"MSJSONFileReference","_ref":format!("pages/{page_id}"),"_ref_class":"MSImmutablePage"}]}),
        ),
        ("user.json", json!({})),
        (
            &format!("pages/{page_id}.json"),
            json!({"_class":"page","do_objectID":page_id,"name":"Control","layers":layers}),
        ),
    ] {
        out.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        out.write_all(&serde_json::to_vec(&val).unwrap()).unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn black() -> Value {
    json!({"_class":"color","red":0,"green":0,"blue":0,"alpha":1})
}
fn rectangle(index: u32, x: i32, y: i32) -> Value {
    json!({"_class":"rectangle","do_objectID":id(index),"name":format!("Rectangle{index}"),
    "frame":{"_class":"rect","x":x,"y":y,"width":48,"height":48},
    "style":{"_class":"style","fills":[{"_class":"fill","isEnabled":true,"fillType":0,"color":black()}]},
    "points":(["{0, 0}","{1, 0}","{1, 1}","{0, 1}"].map(|p|json!({
        "_class":"curvePoint","point":p,"curveMode":1,"cornerRadius":0
    })))})
}
fn rounded_frames() -> Vec<u8> {
    let layers = [vec![16, 0, 12, 6], vec![12], vec![16, 0], vec![16, 0, 0]]
        .into_iter()
        .enumerate()
        .map(|(i, radii)| {
            let mut layer = rectangle(i as u32 + 10, 8 + i as i32 * 64, 8);
            layer.as_object_mut().unwrap().remove("points");
            layer["_class"] = json!("group");
            layer["groupBehavior"] = json!(if i % 2 == 0 { 1 } else { 2 });
            layer["clippingBehavior"] = json!(1);
            layer["layers"] = json!([]);
            if i == 0 {
                // The silhouette here comes exclusively from clipping an
                // overflowing child, not from the parent's own fill.
                let mut child = rectangle(20, -4, -4);
                child["frame"]["width"] = json!(56);
                child["frame"]["height"] = json!(56);
                layer["layers"] = json!([child]);
                layer["style"]["fills"] = json!([]);
            }
            layer["style"]["corners"] = json!({"_class":"MSImmutableStyleCorners",
                "style":0,"radii":radii,"smoothing":0.6,"prefersConcentric":false});
            layer
        })
        .collect();
    archive(layers)
}

fn pixels(doc: &Document, scale: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let opts: RenderOptions = serde_json::from_value(json!({"pageId":doc.pages[0].id,
        "width":256*scale,"height":64*scale,"view":{"x":0,"y":0,"zoom":scale},
        "transparent":true,"rasterProfile":"analytic"}))
    .unwrap();
    engine.render(&opts).unwrap()
}
fn projected(bytes: &[u8]) -> Document {
    use futureox_design_kernel::sketch::{
        Document as NativeDocument, Session, preview::display_snapshot,
    };
    let session = Session::new(NativeDocument::from_sketch(bytes).unwrap(), id(1), 1).unwrap();
    display_snapshot(&session, &id(2)).unwrap().document
}
fn compare_bytes(expected: &[u8], actual: &[u8]) {
    assert_eq!(expected.len(), actual.len());
    assert_eq!(
        expected.iter().zip(actual).position(|(a, b)| a != b),
        None,
        "first differing RGBA byte"
    );
}
fn editing_roundtrip(doc: Document, change: impl FnOnce(&mut Document)) {
    let mut edited = doc.clone();
    change(&mut edited);
    let mut editor = DocumentEditor::new(doc.clone()).unwrap();
    editor
        .apply(0, DocumentPatch::between(&doc, &edited).unwrap())
        .unwrap();
    let new = pixels(editor.document(), 1);
    let old = pixels(&doc, 1);
    assert!(new != old, "edit must change pixels");
    editor.undo().unwrap();
    compare_bytes(&old, &pixels(editor.document(), 1));
    editor.redo().unwrap();
    compare_bytes(&new, &pixels(editor.document(), 1));
    for d in [&doc, editor.document()] {
        let fd = binfmt::decode(&binfmt::encode(d)).unwrap();
        let sketch = import_sketch_report(&export_sketch(&fd).unwrap())
            .unwrap()
            .document;
        compare_bytes(&pixels(d, 1), &pixels(&fd, 1));
        compare_bytes(&pixels(d, 1), &pixels(&sketch, 1));
    }
}

#[test]
fn frame_and_graphic_corner_radii_repeat_and_clip_children() {
    let doc = import_sketch_report(&rounded_frames()).unwrap().document;
    for (index, radii) in [
        [16., 0., 12., 6.],
        [12.; 4],
        [16., 0., 16., 0.],
        [16., 0., 0., 16.],
    ]
    .into_iter()
    .enumerate()
    {
        let n = &doc.nodes[&id(10 + index as u32)];
        assert_eq!(n.kind, "frame");
        assert_eq!(n.graphic, index % 2 == 1);
        assert_eq!(n.radii, radii);
        assert_eq!(n.smoothing, 0., "dormant smoothing on rounded corners");
    }
    let rgba = pixels(&doc, 1);
    compare_bytes(&rgba, &pixels(&projected(&rounded_frames()), 1));
    for (x, y, alpha) in [
        (5, 32, 0),
        (8, 8, 0),
        (55, 8, 255),
        (55, 55, 0),
        (8, 55, 0),
        (32, 32, 255),
    ] {
        assert_eq!(rgba[(y * 256 + x) * 4 + 3], alpha, "at ({x},{y})");
    }
    editing_roundtrip(doc, |d| {
        let n = d.nodes.get_mut(&id(10)).unwrap();
        n.radii = [2., 14., 8., 0.];
        n.smoothing = 0.6;
    });
}

#[cfg(target_os = "macos")]
fn native_pixels(case: &str, bytes: &[u8], straight_edges: bool) {
    use std::{fs, path::PathBuf, process::Command};
    let tool =
        std::env::var_os("SKETCHTOOL").expect("set SKETCHTOOL to the Sketch 2026.4.1 executable");
    let version = Command::new(&tool).arg("--version").output().unwrap();
    assert!(
        version.status.success()
            && String::from_utf8_lossy(&version.stdout).contains("2026.4.1 (238420)")
    );
    struct Owned(PathBuf);
    impl Drop for Owned {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let dir = std::env::temp_dir().join(format!("futureox-sketch-{case}-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let owned = Owned(dir);
    let doc = import_sketch_report(bytes).unwrap().document;
    let rewritten = export_sketch(&doc).unwrap();
    let render = |archive: &[u8], label: &str| {
        let folder = owned.0.join(label);
        fs::create_dir(&folder).unwrap();
        let file = folder.join("input.sketch");
        fs::write(&file, archive).unwrap();
        let out = Command::new(&tool)
            .args(["export", "pages"])
            .arg(file)
            .args(["--bounds=0,0,256,64", "--scales=1,2", "--formats=png"])
            .arg(format!("--output={}", folder.display()))
            .output()
            .unwrap();
        assert!(out.status.success() && out.stderr.is_empty(), "{out:?}");
        ["Control.png", "Control@2x.png"].map(|f| image::open(folder.join(f)).unwrap().to_rgba8())
    };
    let original = render(bytes, "source");
    let reopened = render(&rewritten, "reopened");
    for (i, (expected, restored)) in original.iter().zip(reopened.iter()).enumerate() {
        let scale = i as u32 + 1;
        assert_eq!(expected.dimensions(), (256 * scale, 64 * scale));
        let actual = pixels(&doc, scale);
        assert_eq!(expected.len(), actual.len());
        let mut gt16 = 0;
        let mut max = 0;
        let mut sum = 0usize;
        for (a, b) in actual
            .chunks_exact(4)
            .zip(expected.as_raw().chunks_exact(4))
        {
            let delta = (0..4).map(|i| a[i].abs_diff(b[i])).max().unwrap();
            max = max.max(delta);
            gt16 += usize::from(delta > 16);
            sum += usize::from(delta);
        }
        let count = actual.len() / 4;
        eprintln!("{case} {scale}x CPU vs Sketch gt16={gt16}/{count} max={max} sum={sum}");
        if straight_edges {
            assert_eq!(max, 0);
        } else {
            assert!(gt16 * 100 < count && sum < count);
        }
        assert_eq!(expected.dimensions(), restored.dimensions());
        compare_bytes(expected.as_raw(), restored.as_raw());
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_frame_pixels() {
    native_pixels("frames", &rounded_frames(), false);
}

fn border(position: u32, thickness: u32, insets: Option<[u32; 4]>) -> Value {
    let mut part = json!({"_class":"border","isEnabled":true,"fillType":0,"position":position,"thickness":thickness,"color":black()});
    if let Some([top, right, bottom, left]) = insets {
        part["sides"] = json!({"_class":"MSImmutableStyleBorderSides",
            "topInset":top,"rightInset":right,"bottomInset":bottom,"leftInset":left});
    }
    part
}
fn individual_borders() -> Vec<u8> {
    // Include two differently sized stacked borders as well as a regular
    // uniform stroke next to a per-side stroke. Each row owns its geometry.
    let layers = [
        vec![border(1, 8, Some([0, 2, 4, 6]))],
        vec![border(0, 6, Some([6, 6, 0, 6]))],
        vec![
            border(2, 6, Some([6, 0, 6, 6])),
            border(1, 4, Some([0, 4, 4, 4])),
        ],
        vec![border(1, 6, Some([6, 6, 6, 0])), border(2, 2, None)],
    ]
    .into_iter()
    .enumerate()
    .map(|(i, borders)| {
        let mut n = rectangle(i as u32 + 10, 8 + i as i32 * 64, 8);
        n["style"]["fills"] = json!([]);
        n["style"]["borders"] = json!(borders);
        n
    })
    .collect();
    archive(layers)
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_individual_border_pixels() {
    native_pixels("borders", &individual_borders(), true);
}

#[test]
fn each_sketch_border_owns_its_sides_and_edits_independently() {
    let bytes = individual_borders();
    let doc = import_sketch_report(&bytes).unwrap().document;
    assert_eq!(doc.schema_version, 38);
    let weights = |index, row: usize| {
        doc.nodes[&id(index)].strokes[row]
            .side_weights
            .as_deref()
            .copied()
    };
    assert_eq!(weights(10, 0), Some([8., 6., 4., 2.]));
    assert_eq!(weights(11, 0), Some([0., 0., 6., 0.]));
    assert_eq!(weights(12, 0), Some([0., 6., 0., 0.]));
    assert_eq!(weights(12, 1), Some([4., 0., 0., 0.]));
    assert_eq!(weights(13, 1), None);
    let baseline = pixels(&doc, 1);
    compare_bytes(&baseline, &pixels(&projected(&bytes), 1));
    for (x, y, a) in [
        (8, 32, 255),
        (10, 32, 0),
        (32, 15, 255),
        (32, 16, 0),
        (49, 32, 0),
        (50, 32, 255),
        (96, 8, 0),
        (96, 55, 255),
        (185, 32, 255),
        (159, 9, 255),
        (159, 55, 0),
    ] {
        assert_eq!(baseline[(256 * y + x) * 4 + 3], a, "at ({x},{y})");
    }
    let mut bad = doc.clone();
    bad.schema_version = 37;
    assert!(bad.validate().is_err());
    bad.schema_version = 38;
    for bad_weight in [f64::NAN, -1., 10001.] {
        bad.nodes.get_mut(&id(12)).unwrap().strokes[0]
            .side_weights
            .as_mut()
            .unwrap()[0] = bad_weight;
        assert!(bad.validate().is_err());
    }
    editing_roundtrip(doc, |d| {
        d.nodes.get_mut(&id(12)).unwrap().strokes[1].side_weights =
            Some(Box::new([0., 0., 0., 4.]));
    });
}

fn cut_corners(frames: bool) -> Vec<u8> {
    let layers = [2, 3, 4, 0]
        .into_iter()
        .enumerate()
        .map(|(i, style)| {
            let mut n = rectangle(i as u32 + 10, i as i32 * 64 + 8, 8);
            n["style"]["corners"] =
                json!({"_class":"MSImmutableStyleCorners","radii":[16],"style":style});
            if frames {
                n["_class"] = json!("group");
                n["groupBehavior"] = json!(2);
                n["layers"] = json!([]);
                n.as_object_mut().unwrap().remove("points");
            } else {
                for p in n["points"].as_array_mut().unwrap() {
                    p["cornerRadius"] = json!(16);
                    p["cornerStyle"] = json!(if style == 4 { 1 } else { style });
                }
            }
            n
        })
        .collect();
    archive(layers)
}
#[test]
fn rectangle_and_container_corner_shape_codes_differ_for_inside_arc() {
    use futureox_design_kernel::scene::CornerStyle::*;
    for frames in [false, true] {
        let bytes = cut_corners(frames);
        let doc = import_sketch_report(&bytes).unwrap().document;
        let px = pixels(&doc, 1);
        compare_bytes(&px, &pixels(&projected(&bytes), 1));
        for (i, (mode, expected)) in [
            (Some(Angled), [0, 255, 255]),
            (Some(InsideSquare), [0, 0, 0]),
            (Some(InsideArc), [0, 0, 255]),
            (None, [255, 255, 255]),
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(doc.nodes[&id(i as u32 + 10)].corner_style, mode);
            assert_eq!(
                [6, 9, 12].map(|d| px[((d + 8) * 256 + 64 * i + d + 8) * 4 + 3]),
                expected
            );
        }
        editing_roundtrip(doc, |d| {
            d.nodes.get_mut(&id(10)).unwrap().corner_style = Some(InsideArc)
        });
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_cut_corner_pixels() {
    native_pixels("cut-rectangle", &cut_corners(false), false);
    native_pixels("cut-graphic", &cut_corners(true), false);
}

fn auto_corners() -> Vec<u8> {
    let mut child = rectangle(20, 4, 4);
    child["frame"]["width"] = json!(40);
    child["frame"]["height"] = json!(40);
    for point in child["points"].as_array_mut().unwrap() {
        point["cornerRadius"] = json!(12);
    }
    child["style"]["corners"] = json!({"_class":"MSImmutableStyleCorners",
        "style":0,"radii":[12],"prefersConcentric":true});
    archive(vec![
        json!({"_class":"group","name":"Parent","do_objectID":id(10),"groupBehavior":1,
        "frame":{"_class":"rect","x":8,"y":8,"width":48,"height":48},
        "style":{"_class":"style","corners":{"_class":"MSImmutableStyleCorners","style":0,"radii":[16]}},
        "clippingBehavior":2,"layers":[child]}),
    ])
}

#[test]
fn concentric_reflows_after_placement_and_exports_the_resolved_corner() {
    let doc = import_sketch_report(&auto_corners()).unwrap().document;
    assert!(doc.nodes[&id(20)].auto_corners);
    editing_roundtrip(doc.clone(), |d| {
        d.nodes.get_mut(&id(10)).unwrap().radii = [20.; 4];
    });
    let mut moved = doc;
    moved.nodes.get_mut(&id(20)).unwrap().transform.0[4] = 2.;
    moved.nodes.get_mut(&id(10)).unwrap().corner_style =
        Some(futureox_design_kernel::scene::CornerStyle::Angled);
    let export = export_sketch(&moved).unwrap();
    assert_eq!(
        moved.nodes[&id(20)].radii,
        [12.; 4],
        "export must not mutate source"
    );
    let reopened = import_sketch_report(&export).unwrap().document;
    assert!(reopened.nodes[&id(20)].auto_corners);
    assert_eq!(reopened.nodes[&id(20)].radii, [14.; 4]);
    assert_eq!(
        reopened.nodes[&id(20)].corner_style,
        reopened.nodes[&id(10)].corner_style
    );
    compare_bytes(&pixels(&moved, 1), &pixels(&reopened, 1));
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_auto_corner_pixels() {
    native_pixels("concentric", &auto_corners(), false);
}

fn rounded_individual_borders() -> Vec<u8> {
    // The last rectangle is a uniform control in the same Ghent archive.
    let layers = [(0, true), (1, true), (2, true), (1, false)]
        .into_iter()
        .enumerate()
        .map(|(index, (position, individual))| {
            let mut n = rectangle(10 + index as u32, 8 + index as i32 * 64, 8);
            n["style"]["fills"] = json!([]);
            n["style"]["borders"] =
                json!([border(position, 8, individual.then_some([0, 2, 4, 6]))]);
            n["style"]["corners"] =
                json!({"_class":"MSImmutableStyleCorners","radii":[16],"style":0});
            for p in n["points"].as_array_mut().unwrap() {
                p["cornerRadius"] = json!(16);
            }
            n
        })
        .collect();
    archive(layers)
}

#[test]
fn rounded_individual_borders_export_both_point_and_style_radii() {
    use futureox_design_kernel::interop::read_zip_public;
    let doc = import_sketch_report(&rounded_individual_borders())
        .unwrap()
        .document;
    let files = read_zip_public(&export_sketch(&doc).unwrap()).unwrap();
    let page: Value = serde_json::from_slice(&files[&format!("pages/{}.json", id(2))]).unwrap();
    for i in 0..3 {
        let n = &page["layers"][i];
        assert_eq!(n["points"][0]["cornerRadius"].as_f64(), Some(16.));
        assert_eq!(n["style"]["corners"]["_class"], "MSImmutableStyleCorners");
        assert_eq!(n["style"]["corners"]["style"], 0);
        assert_eq!(n["style"]["corners"]["radii"][0].as_f64(), Some(16.));
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_rounded_individual_border_pixels() {
    native_pixels("rounded-borders", &rounded_individual_borders(), false);
}

fn mixed_corner_layers() -> Vec<u8> {
    let layers = [[0, 1, 2, 3], [1, 2, 3, 0], [2, 3, 0, 1], [3, 0, 1, 2]]
        .into_iter()
        .enumerate()
        .map(|(i, styles)| {
            let mut rectangle = rectangle(10 + i as u32, 8 + i as i32 * 64, 8);
            let radii = if i == 3 { [9, 13, 0, 14] } else { [16; 4] };
            for ((point, style), radius) in rectangle["points"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .zip(styles)
                .zip(radii)
            {
                point["cornerRadius"] = json!(radius);
                point["cornerStyle"] = json!(style);
            }
            rectangle
        })
        .collect();
    archive(layers)
}

#[test]
fn mixed_rectangle_styles_apply_to_the_next_corner_and_radii_to_the_current() {
    use futureox_design_kernel::scene::CornerStyle::*;
    let bytes = mixed_corner_layers();
    let doc = import_sketch_report(&bytes).unwrap().document;
    assert_eq!(doc.schema_version, 38);
    assert_eq!(
        doc.nodes[&id(10)].corner_styles.as_deref().copied(),
        Some([Some(InsideSquare), None, Some(InsideArc), Some(Angled)])
    );
    assert_eq!(doc.nodes[&id(13)].radii, [9., 13., 0., 14.]);
    let rgba = pixels(&doc, 1);
    compare_bytes(&rgba, &pixels(&projected(&bytes), 1));
    for (d, expected) in [
        (6, [0, 255, 0, 0]),
        (9, [0, 255, 0, 255]),
        (12, [0, 255, 255, 255]),
    ] {
        let values = [
            (8 + d, 8 + d),
            (55 - d, 8 + d),
            (55 - d, 55 - d),
            (8 + d, 55 - d),
        ]
        .map(|(x, y)| rgba[4 * (256 * y + x) + 3]);
        assert_eq!(values, expected);
    }
    editing_roundtrip(doc, |d| {
        d.nodes.get_mut(&id(10)).unwrap().radii[3] = 3.;
    });
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL from Sketch 2026.4.1"]
fn native_mixed_rectangle_corners() {
    native_pixels("mixed-corners", &mixed_corner_layers(), false);
}

// Saved after editing the sole parent's BR radius from 20 to 26 in the
// macOS Sketch 2026.4.1 (238420) Inspector. sketchtool alone does not
// recompute pending Auto values, so the individual expected radii matter.
#[test]
fn native_auto_corners_use_composed_rotations_flips_and_the_largest_authored_radius() {
    use futureox_design_kernel::{font::Fonts, layout, math::Transform};
    let mut children = Vec::new();
    let child = |id, x, y, angle, flip| {
        let mut n = rectangle(id, x, y);
        n["frame"]["width"] = json!(40);
        n["frame"]["height"] = json!(40);
        n["rotation"] = json!(angle);
        n["isFlippedHorizontal"] = json!(flip);
        n["style"]["corners"] = json!({"_class":"MSImmutableStyleCorners","style":0,
             "prefersConcentric":true,"radii":[4]});
        n
    };
    for (i, (angle, flip, y)) in [
        (0., false, 12),
        (90., false, 12),
        (45., false, 12),
        (22.5, false, 12),
        (0., true, 12),
        (0., false, -4),
        (0., false, 110),
        (45., false, 1),
    ]
    .into_iter()
    .enumerate()
    {
        children.push(child(10 + i as u32, 40 + 65 * i as i32, y, angle, flip));
    }
    for (i, (angle, group)) in [(0., 0.), (22.5, 22.5), (0., 45.), (45., 0.)]
        .into_iter()
        .enumerate()
    {
        let mut parent = json!({"_class":"group","name":format!("Group{i}"),"do_objectID":id(65+i as u32),
            "groupBehavior":if i==3{2}else{0},"clippingBehavior":2,"rotation":group,
            "frame":{"_class":"rect","x":42+135*i,"y":172,"width":64,"height":64},"style":{"_class":"style","fills":[]},
            "layers":[child(44+i as u32,12,12,angle,false)]});
        if i == 3 {
            parent["style"]["corners"] =
                json!({"_class":"MSImmutableStyleCorners","style":0,"radii":[24]});
        }
        children.push(parent);
    }
    let bytes = archive(vec![
        json!({"_class":"group","name":"Case frame","do_objectID":id(3),
        "groupBehavior":1,"clippingBehavior":2,"frame":{"_class":"rect","x":0,"y":0,"width":620,"height":240},
        "style":{"_class":"style","corners":{"_class":"MSImmutableStyleCorners","style":0,"radii":[20]}},
        "layers":children}),
    ]);
    let mut doc = import_sketch_report(&bytes).unwrap().document;
    doc.nodes.get_mut(&id(3)).unwrap().radii[2] = 26.;
    layout::resolve(&mut doc, &Fonts::default()).unwrap();
    for (index, radius) in [
        (10, 14.),
        (11, 14.),
        (12, 22.2842712474619),
        (13, 20.13125929752753),
        (14, 14.),
        (15, 26.),
        (16, 0.),
        (17, 26.),
        (44, 10.),
        (45, 18.28427124746187),
        (46, 18.2842712474619),
        (47, 20.28427124746193),
    ] {
        let actual = doc.nodes[&id(index)].radii;
        assert!(
            actual.iter().all(|r| (r - radius).abs() < 1e-9),
            "subject {index}: {actual:?} vs {radius}"
        );
    }
    doc.nodes.get_mut(&id(3)).unwrap().radii[2] = 300.;
    layout::resolve(&mut doc, &Fonts::default()).unwrap();
    assert_eq!(doc.nodes[&id(10)].radii, [288.; 4]);
    // Only the local storage unit changes under uniform scaling.
    doc.nodes.get_mut(&id(10)).unwrap().transform = Transform([2., 0., 0., 2., 40., 12.]);
    layout::resolve(&mut doc, &Fonts::default()).unwrap();
    assert_eq!(doc.nodes[&id(10)].radii, [144.; 4]);
    doc.nodes.get_mut(&id(10)).unwrap().transform = Transform([1., 0., 0.5, 1., 40., 12.]);
    layout::resolve(&mut doc, &Fonts::default()).unwrap();
    assert_eq!(
        doc.nodes[&id(10)].radii,
        [144.; 4],
        "shear preserves the authored value"
    );
}

#[test]
fn native_max_radius_is_reversible_and_propagates_without_overflow() {
    use futureox_design_kernel::interop::read_zip_public;
    let mut doc = import_sketch_report(&auto_corners()).unwrap().document;
    doc.nodes.get_mut(&id(10)).unwrap().radii = [20., 20., 1e7, 20.];
    let bytes = export_sketch(&doc).unwrap();
    let json = read_zip_public(&bytes).unwrap();
    let page: Value = serde_json::from_slice(&json[&format!("pages/{}.json", id(2))]).unwrap();
    let frame = &page["layers"][0];
    assert_eq!(
        frame["style"]["corners"]["radii"][2].as_f64(),
        Some(f64::from(f32::MAX))
    );
    assert_eq!(
        frame["layers"][0]["points"][0]["cornerRadius"].as_f64(),
        Some(f64::from(f32::MAX))
    );
    let back = import_sketch_report(&bytes).unwrap().document;
    assert_eq!(back.nodes[&id(10)].radii, [20., 20., 1e7, 20.]);
    assert_eq!(back.nodes[&id(20)].radii, [1e7; 4]);
    // Sketch's writer rounds the sentinel to 16 significant digits.
    let mut rounded = rectangle(10, 0, 0);
    rounded["points"][0]["cornerRadius"] = json!(3.402823466385289e38);
    let native = archive(vec![rounded]);
    assert_eq!(projected(&native).nodes[&id(10)].radii[0], 1e7);
    assert_eq!(
        import_sketch_report(&native).unwrap().document.nodes[&id(10)].radii[0],
        1e7
    );
}

// Identify the native AA operator independently. A byte-exact CoreGraphics
// reference calibrates only the device fill for an aligned Sketch rectangle.
// Include antialiased edges and compare against the actual archive on disk.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires SKETCHTOOL 238420, swift and scripts/run-test.mjs"]
fn rounded_rectangle_quartz_and_kernel_alpha_comparison() {
    use std::{fs, path::PathBuf, process::Command};
    let tool = std::env::var_os("SKETCHTOOL").unwrap();
    let version = Command::new(&tool).arg("--version").output().unwrap();
    assert!(
        version.status.success() && String::from_utf8_lossy(&version.stdout).contains("238420")
    );
    let dir = PathBuf::from(std::env::var_os("FUTUREOX_TEST_RUN_DIR").unwrap()).join("corner-aa");
    fs::create_dir(&dir).unwrap();
    let bytes = archive(
        [4, 6, 8, 12, 16, 20, 24, 32]
            .into_iter()
            .enumerate()
            .map(|(i, r)| {
                let mut layer = rectangle(10 + i as u32, 4 + 72 * i as i32, 4);
                layer["frame"]["width"] = json!(64);
                layer["frame"]["height"] = json!(64);
                layer["style"]["corners"] =
                    json!({"_class":"MSImmutableStyleCorners","radii":[r],"style":0});
                for point in layer["points"].as_array_mut().unwrap() {
                    point["cornerRadius"] = json!(r);
                }
                layer
            })
            .collect(),
    );
    let file = dir.join("round.sketch");
    fs::write(&file, &bytes).unwrap();
    let result = Command::new(tool)
        .args(["export", "pages"])
        .arg(file)
        .args(["--bounds=0,0,576,72", "--scales=1,2", "--formats=png"])
        .arg(format!("--output={}", dir.display()))
        .status()
        .unwrap();
    assert!(result.success());
    let swift =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/sketch_corner_aa.swift");
    assert!(
        Command::new("/usr/bin/swift")
            .arg(swift)
            .arg(&dir)
            .status()
            .unwrap()
            .success()
    );
    let mut engine = Engine::new();
    let doc = import_sketch_report(&bytes).unwrap().document;
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    for (scale, name) in [(1, "Control.png"), (2, "Control@2x.png")] {
        let native = image::open(dir.join(name)).unwrap().into_rgba8();
        assert_eq!(native.dimensions(), (576 * scale, 72 * scale));
        compare_bytes(
            native.as_raw(),
            &fs::read(dir.join(format!("quartz{scale}.rgba"))).unwrap(),
        );
        let png = engine
            .render_region_png(
                &serde_json::from_value(json!({
                    "pageId":id(2),"scale":scale,"bounds":{"x":0,"y":0,"width":576,"height":72}
                }))
                .unwrap(),
            )
            .unwrap();
        let cpu = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(cpu.dimensions(), native.dimensions());
        let mut counts = [0usize; 2];
        let mut max = 0;
        for (a, b) in native.pixels().zip(cpu.pixels()) {
            let delta = a[3].abs_diff(b[3]);
            counts[0] += usize::from(delta > 0);
            counts[1] += usize::from(delta > 16);
            max = max.max(delta);
        }
        eprintln!(
            "Sketch vs Quartz byte-equal {scale}x. CPU alpha different={} gt16={} max={max}",
            counts[0], counts[1]
        );
        assert_eq!(counts[1], 0);
        assert!(max <= 2);
    }
}

#[test]
fn automatic_instance_corners_reflow_on_export_without_editing_the_master() {
    use futureox_design_kernel::interop::read_zip_public;
    let box_at = |x, width| json!({"_class":"rect","x":x,"y":12,"width":width,"height":40});
    let style = |r,auto| json!({"_class":"style","corners":{
        "_class":"MSImmutableStyleCorners","style":0,"prefersConcentric":auto,"radii":[r]}});
    let master=json!({"_class":"symbolMaster","name":"Badge","do_objectID":id(3),
        "symbolID":id(100),"frame":box_at(80,40),"style":style(3,true),"layers":[]});
    let instance=|n,x|json!({"_class":"symbolInstance","do_objectID":id(n),"name":"Instance",
        "frame":box_at(x,40),"style":style(20-x,true),"symbolID":id(100),"overrideValues":[]});
    let frame=json!({"_class":"group","do_objectID":id(4),"name":"Parent","groupBehavior":1,
        "frame":{"_class":"rect","x":0,"y":0,"width":64,"height":64},"style":style(20,false),
        "layers":[instance(5,4),instance(6,10)]});
    let mut doc=import_sketch_report(&archive(vec![master,frame])).unwrap().document;
    doc.nodes.get_mut(&id(5)).unwrap().transform.0[4]=3.;
    let before=doc.nodes[&id(5)].radii;
    let out=export_sketch(&doc).unwrap();
    assert_eq!(doc.nodes[&id(5)].radii,before);
    assert_eq!(doc.nodes[&id(3)].radii,[3.;4]);
    let files=read_zip_public(&out).unwrap();
    let page:Value=serde_json::from_slice(&files[&format!("pages/{}.json",id(2))]).unwrap();
    for (index,radius) in [(0,17.),(1,10.)] {
        let n=&page["layers"][1]["layers"][index];
        assert_eq!(n["symbolID"],id(100));
        assert_eq!(n["style"]["corners"]["prefersConcentric"],true);
        assert_eq!(n["style"]["corners"]["radii"][0].as_f64(),Some(radius));
    }
}
