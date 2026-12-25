//! End-to-end FIG & Sketch archive round-trip and export fidelity tests
//! covering issues #3129, #3130, #3131, #3132, #3133, #3134, #3148, and #3149.
use futureox_design_kernel::{
    Engine, RenderOptions, View,
    facet::sample_node,
    fidelity::RasterProfile,
    fig, interop,
    scene::{CornerStyle, Document, GradientInterpolation, Node, Paint, Stop, Stroke},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn base_doc(nodes: Vec<Node>, schema_version: u32) -> Document {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": schema_version,
        "id": "archive-fidelity-3129-3149",
        "name": "Archive Fidelity 3129-3149",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": []
        }],
        "nodes": {}
    }))
    .unwrap();
    for node in nodes {
        doc.pages[0].children.push(node.id.clone());
        doc.nodes.insert(node.id.clone(), node);
    }
    doc.validate().expect("source document must validate");
    doc
}

fn find_by_name<'a>(doc: &'a Document, name: &str) -> &'a Node {
    doc.nodes
        .values()
        .find(|n| n.name == name)
        .unwrap_or_else(|| panic!("expected layer named `{name}`"))
}

fn solid_stroke(color: &str, width: f64) -> Stroke {
    serde_json::from_value(json!({
        "id": "",
        "width": width,
        "align": "center",
        "cap": "butt",
        "join": "miter",
        "miterLimit": 4.0,
        "dash": "",
        "dashOffset": 0.0,
        "visible": true,
        "paint": { "id": "", "kind": "solid", "color": color, "opacity": 1.0, "visible": true, "blend": "normal" }
    }))
    .unwrap()
}

fn lossy_notes_for(doc: &Document, node: &Node) -> Vec<String> {
    node.bindings
        .get("sketchExportLossy")
        .map(String::as_str)
        .or_else(|| {
            doc.design_system
                .as_ref()?
                .sketch_containers
                .get("nodeMetadata")?
                .get(&node.id)?
                .get("bindings")?
                .get("sketchExportLossy")?
                .as_str()
        })
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default()
}

fn mutate_sketch_first_page(bytes: &[u8], mutate: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut files = interop::read_zip_public(bytes).unwrap();
    let page_key = files
        .keys()
        .find(|k| k.starts_with("pages/") && k.ends_with(".json"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_key]).unwrap();
    mutate(&mut page);
    files.insert(page_key, serde_json::to_vec(&page).unwrap());
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, data) in files {
        zip.start_file(name, opts).unwrap();
        std::io::Write::write_all(&mut zip, &data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn issue_3129_constrain_proportions_fig_roundtrip_and_target_aspect_ratio() {
    let mut rect = sample_node("rect", "rectangle");
    rect.name = "LockedRect".into();
    rect.width = 112.;
    rect.height = 67.;
    rect.constrain_proportions = true;

    let mut frame = sample_node("frame", "frame");
    frame.name = "LockedFrame".into();
    frame.width = 112.;
    frame.height = 67.;
    frame.constrain_proportions = true;

    let mut unlocked = sample_node("unlocked", "rectangle");
    unlocked.name = "UnlockedRect".into();
    unlocked.width = 112.;
    unlocked.height = 67.;

    let doc = base_doc(vec![rect, frame, unlocked], 7);
    let archive = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    assert!(reopened.schema_version >= 7);
    assert!(find_by_name(&reopened, "LockedRect").constrain_proportions);
    assert!(find_by_name(&reopened, "LockedFrame").constrain_proportions);
    assert!(!find_by_name(&reopened, "UnlockedRect").constrain_proportions);

    // Native Figma v106 targetAspectRatio fallback when proportionsConstrained is omitted.
    let canvas = json!({
        "nodeChanges": [
            {"guid": {"sessionID": 0, "localID": 0}, "type": "DOCUMENT", "name": "Aspect"},
            {"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": {"sessionID": 0, "localID": 0}, "position": "!"}},
            {"guid": {"sessionID": 1, "localID": 2}, "type": "RECTANGLE", "name": "AspectRect",
             "parentIndex": {"guid": {"sessionID": 0, "localID": 1}, "position": "!"},
             "size": {"x": 112.0, "y": 67.0},
             "targetAspectRatio": {"value": {"x": 112.0, "y": 67.0}}}
        ]
    });
    let aspect_doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    aspect_doc.validate().unwrap();
    assert!(aspect_doc.schema_version >= 7);
    assert!(find_by_name(&aspect_doc, "AspectRect").constrain_proportions);
}

#[test]
fn issue_3130_text_leading_trim_cap_height_fig_roundtrip() {
    let mut trimmed = sample_node("t1", "text");
    trimmed.name = "CapHeightText".into();
    trimmed.text = "Line one\nLine two".into();
    trimmed.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            leading_trim: "cap-height".into(),
            ..Default::default()
        }
        .into(),
    );

    let mut standard = sample_node("t2", "text");
    standard.name = "StandardText".into();
    standard.text = "Line one\nLine two".into();
    standard.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            leading_trim: "standard".into(),
            ..Default::default()
        }
        .into(),
    );

    let doc = base_doc(vec![trimmed, standard], 20);
    let archive = fig::export_fig(&doc).unwrap();
    let files = interop::read_zip_public(&archive).unwrap();
    let decoded = fig::decode_canvas(&files["canvas.fig"]).unwrap();
    let raw_trimmed = decoded["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "CapHeightText")
        .unwrap();
    assert_eq!(raw_trimmed["leadingTrim"], "CAP_HEIGHT");

    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    let re_trimmed = find_by_name(&reopened, "CapHeightText");
    let re_standard = find_by_name(&reopened, "StandardText");
    assert_eq!(re_trimmed.text, "Line one\nLine two");
    assert_eq!(
        re_trimmed.text_style.as_ref().unwrap().leading_trim,
        "cap-height"
    );
    assert!(matches!(
        re_standard
            .text_style
            .as_ref()
            .unwrap()
            .leading_trim
            .as_str(),
        "" | "standard"
    ));
}

#[test]
fn issue_3131_hanging_punctuation_and_hanging_list_fig_roundtrip() {
    let mut punct = sample_node("t-punct", "text");
    punct.name = "HangingPunct".into();
    punct.text = "“Quoted line”".into();
    punct.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            hanging_punctuation: true,
            ..Default::default()
        }
        .into(),
    );

    let mut list = sample_node("t-list", "text");
    list.name = "HangingList".into();
    list.text = "Item one\nItem two".into();
    list.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            list: "bullet".into(),
            hanging_list: true,
            ..Default::default()
        }
        .into(),
    );

    let doc = base_doc(vec![punct, list], 33);
    let archive = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();

    let re_punct = find_by_name(&reopened, "HangingPunct");
    assert_eq!(re_punct.text, "“Quoted line”");
    assert!(re_punct.text_style.as_ref().unwrap().hanging_punctuation);
    assert!(!re_punct.text_style.as_ref().unwrap().hanging_list);

    let re_list = find_by_name(&reopened, "HangingList");
    assert_eq!(re_list.text, "Item one\nItem two");
    assert_eq!(re_list.text_style.as_ref().unwrap().list, "bullet");
    assert!(re_list.text_style.as_ref().unwrap().hanging_list);
    assert!(!re_list.text_style.as_ref().unwrap().hanging_punctuation);
}

#[test]
fn issue_3132_vertical_writing_mode_and_explicit_rtl_ltr_fig_roundtrip() {
    let mut vertical = sample_node("t-vert", "text");
    vertical.name = "VerticalText".into();
    vertical.text = "竖排第一行\n竖排第二行".into();
    vertical.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            writing_mode: "vertical".into(),
            ..Default::default()
        }
        .into(),
    );

    let mut rtl = sample_node("t-rtl", "text");
    rtl.name = "RtlText".into();
    rtl.text = "لغة عربية 123".into();
    rtl.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            direction: "rtl".into(),
            ..Default::default()
        }
        .into(),
    );

    let mut ltr = sample_node("t-ltr", "text");
    ltr.name = "LtrText".into();
    ltr.text = "Explicit LTR 123".into();
    ltr.text_style = Some(
        futureox_design_kernel::font::TextStyle {
            direction: "ltr".into(),
            ..Default::default()
        }
        .into(),
    );

    let mut plain = sample_node("t-plain", "text");
    plain.name = "PlainText".into();
    plain.text = "Default".into();

    let doc = base_doc(vec![vertical, rtl, ltr, plain], 20);
    let archive = fig::export_fig(&doc).unwrap();
    let files = interop::read_zip_public(&archive).unwrap();
    let decoded = fig::decode_canvas(&files["canvas.fig"]).unwrap();
    let raw_rtl = decoded["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "RtlText")
        .unwrap();
    assert_eq!(raw_rtl["textData"]["lines"][0]["directionality"], "RTL");
    assert_eq!(
        raw_rtl["textData"]["lines"][0]["sourceDirectionality"],
        "RTL"
    );

    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    assert_eq!(
        find_by_name(&reopened, "VerticalText")
            .text_style
            .as_ref()
            .unwrap()
            .writing_mode,
        "vertical"
    );
    assert_eq!(
        find_by_name(&reopened, "VerticalText").text,
        "竖排第一行\n竖排第二行"
    );
    assert_eq!(
        find_by_name(&reopened, "RtlText")
            .text_style
            .as_ref()
            .unwrap()
            .direction,
        "rtl"
    );
    assert_eq!(find_by_name(&reopened, "RtlText").text, "لغة عربية 123");
    assert_eq!(
        find_by_name(&reopened, "LtrText")
            .text_style
            .as_ref()
            .unwrap()
            .direction,
        "ltr"
    );
    assert_eq!(
        find_by_name(&reopened, "PlainText")
            .text_style
            .as_ref()
            .unwrap()
            .writing_mode,
        "horizontal"
    );
    assert_eq!(
        find_by_name(&reopened, "PlainText")
            .text_style
            .as_ref()
            .unwrap()
            .direction,
        "auto"
    );
}

#[test]
fn issue_3133_dash_offset_fig_and_sketch_roundtrip_and_native_edit_supersedes() {
    let mut rect = sample_node("dashed", "rectangle");
    rect.name = "DashedRect".into();
    rect.width = 112.;
    rect.height = 67.;
    let mut st = solid_stroke("#112233", 4.);
    st.dash = "9 3".into();
    st.dash_offset = 4.;
    rect.strokes = vec![st];

    let doc = base_doc(vec![rect], 38);

    // FIG round-trip
    let fig_archive = fig::export_fig(&doc).unwrap();
    let fig_reopened = fig::import_fig_native(&fig_archive).unwrap();
    fig_reopened.validate().unwrap();
    let fig_rect = find_by_name(&fig_reopened, "DashedRect");
    assert_eq!(fig_rect.strokes.len(), 1);
    assert_eq!(fig_rect.strokes[0].dash, "9 3");
    assert_eq!(fig_rect.strokes[0].dash_offset, 4.);

    // Sketch round-trip
    let sketch_archive = interop::export_sketch(&doc).unwrap();
    let sketch_report = interop::import_sketch_report(&sketch_archive).unwrap();
    sketch_report.document.validate().unwrap();
    let sketch_rect = find_by_name(&sketch_report.document, "DashedRect");
    assert_eq!(sketch_rect.strokes.len(), 1);
    assert_eq!(sketch_rect.strokes[0].dash_offset, 4.);
    let notes = lossy_notes_for(&sketch_report.document, sketch_rect);
    assert!(
        !notes.iter().any(|n| n == "border-dash-offset-omitted"),
        "restored strokeModel must not leave stale dash-offset warning: {notes:?}"
    );

    // Native Sketch edit invalidates strokeModel receipt cleanly.
    let edited = mutate_sketch_first_page(&sketch_archive, |page| {
        page["layers"][0]["style"]["borders"][0]["thickness"] = json!(7.0);
    });
    let edited_report = interop::import_sketch_report(&edited).unwrap();
    let edited_rect = find_by_name(&edited_report.document, "DashedRect");
    assert_eq!(edited_rect.strokes[0].width, 7.0);
    assert_eq!(edited_rect.strokes[0].dash_offset, 0.0);
}

#[test]
fn issue_3134_oklab_and_oklch_gradient_fig_export_roundtrip_and_rgb_fail_closed() {
    let gradient_paint = |interp: GradientInterpolation| Paint {
        id: String::new(),
        kind: "linear".into(),
        color: "#ff0000".into(),
        opacity: 1.,
        visible: true,
        angle: 0.,
        stops: vec![
            Stop {
                offset: 0.,
                color: "#ff0000".into(),
            },
            Stop {
                offset: 1.,
                color: "#0000ff".into(),
            },
        ],
        image: None,
        video: None,
        video_settings: None,
        fit: "cover".into(),
        blend: "normal".into(),
        adjust: None,
        tile: None,
        source_node_id: None,
        transform: None,
        color_interpolation: Some(interp),
        spread_method: None,
        mesh: None,
        shader: None,
    };

    let mut oklab = sample_node("oklab", "rectangle");
    oklab.name = "OklabRect".into();
    oklab.width = 112.;
    oklab.height = 67.;
    oklab.fills = vec![gradient_paint(GradientInterpolation::Oklab)];

    let mut oklch = sample_node("oklch", "rectangle");
    oklch.name = "OklchRect".into();
    oklch.width = 112.;
    oklch.height = 67.;
    oklch.fills = vec![gradient_paint(GradientInterpolation::Oklch)];

    let doc = base_doc(vec![oklab, oklch], 38);
    let archive = fig::export_fig(&doc).unwrap();
    let files = interop::read_zip_public(&archive).unwrap();
    let decoded = fig::decode_canvas(&files["canvas.fig"]).unwrap();
    let raw_oklab = decoded["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "OklabRect")
        .unwrap();
    assert_eq!(
        raw_oklab["fillPaints"][0]["interpolationColorSpace"],
        "OKLAB"
    );

    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    assert!(reopened.schema_version >= 38);
    assert_eq!(
        find_by_name(&reopened, "OklabRect").fills[0].color_interpolation,
        Some(GradientInterpolation::Oklab)
    );
    assert_eq!(
        find_by_name(&reopened, "OklchRect").fills[0].color_interpolation,
        Some(GradientInterpolation::Oklch)
    );

    // Explicit Sketch straight-RGB interpolation stays fail-closed.
    let mut rgb = sample_node("rgb", "rectangle");
    rgb.name = "StraightRgb".into();
    rgb.fills = vec![gradient_paint(GradientInterpolation::Rgb)];
    let rgb_doc = base_doc(vec![rgb], 38);
    let err = fig::export_fig(&rgb_doc).unwrap_err().to_string();
    assert!(err.contains("gradient interpolation"), "{err}");
}

#[test]
fn issue_3148_cut_corner_styles_fig_export_roundtrip_and_external_vector_fidelity() {
    let mut sample_a = sample_node("cut-a", "rectangle");
    sample_a.name = "CutSampleA".into();
    sample_a.width = 112.;
    sample_a.height = 67.;
    sample_a.radii = [0., 14., 0., 0.];
    sample_a.corner_styles = Some(Box::new([
        None,
        Some(CornerStyle::InsideSquare),
        None,
        None,
    ]));

    let mut sample_b = sample_node("cut-b", "rectangle");
    sample_b.name = "CutSampleB".into();
    sample_b.width = 112.;
    sample_b.height = 67.;
    sample_b.radii = [8., 9., 10., 11.];
    sample_b.corner_styles = Some(Box::new([
        Some(CornerStyle::Angled),
        Some(CornerStyle::InsideSquare),
        Some(CornerStyle::InsideArc),
        None,
    ]));

    let mut sample_c = sample_node("cut-c", "rectangle");
    sample_c.name = "CutUniform".into();
    sample_c.width = 112.;
    sample_c.height = 67.;
    sample_c.radii = [10., 10., 10., 10.];
    sample_c.corner_style = Some(CornerStyle::Angled);

    let doc = base_doc(vec![sample_a, sample_b, sample_c], 38);
    let archive = fig::export_fig(&doc).unwrap();
    let files = interop::read_zip_public(&archive).unwrap();
    let mut decoded = fig::decode_canvas(&files["canvas.fig"]).unwrap();

    // External Figma sees exact VECTOR geometry + fillGeometry, never silently rounded corners.
    for name in ["CutSampleA", "CutSampleB", "CutUniform"] {
        let raw = decoded["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == name)
            .unwrap();
        assert_eq!(raw["type"], "VECTOR", "{name}");
        assert!(raw["vectorData"]["vectorNetworkBlob"].is_u64(), "{name}");
        assert!(
            raw["fillGeometry"]
                .as_array()
                .is_some_and(|a| !a.is_empty()),
            "{name}"
        );
    }

    // Futureox round-trip restores exact editable rectangles with cut corner styles.
    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    assert!(reopened.schema_version >= 38);
    let re_a = find_by_name(&reopened, "CutSampleA");
    assert_eq!(re_a.kind, "rectangle");
    assert_eq!(re_a.radii, [0., 14., 0., 0.]);
    assert_eq!(
        re_a.corner_styles.as_deref().copied(),
        Some([None, Some(CornerStyle::InsideSquare), None, None])
    );
    let re_b = find_by_name(&reopened, "CutSampleB");
    assert_eq!(re_b.kind, "rectangle");
    assert_eq!(re_b.radii, [8., 9., 10., 11.]);
    assert_eq!(
        re_b.corner_styles.as_deref().copied(),
        Some([
            Some(CornerStyle::Angled),
            Some(CornerStyle::InsideSquare),
            Some(CornerStyle::InsideArc),
            None,
        ])
    );
    let re_c = find_by_name(&reopened, "CutUniform");
    assert_eq!(re_c.kind, "rectangle");
    assert_eq!(re_c.corner_style, Some(CornerStyle::Angled));
    assert!(re_c.corner_styles.is_none());

    // Simulating external Figma dropping unknown futureoxCutCorners:
    // the fallback VECTOR still renders the exact cut-corner silhouette!
    let mut single_b = doc.clone();
    single_b.pages[0].children = vec!["cut-b".into()];
    single_b.nodes.retain(|k, _| k == "cut-b");
    let single_archive = fig::export_fig(&single_b).unwrap();
    let (mut stripped_tree, _, blobs) = fig::read_fig(&single_archive).unwrap();
    for change in stripped_tree["nodeChanges"].as_array_mut().unwrap() {
        change.as_object_mut().unwrap().remove("futureoxCutCorners");
    }
    let vector_doc = fig::document_from_canvas(&stripped_tree, BTreeMap::new(), blobs).unwrap();
    vector_doc.validate().unwrap();
    assert_eq!(find_by_name(&vector_doc, "CutSampleB").kind, "vector");
    let render = |d: &Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(d).unwrap())
            .unwrap();
        engine
            .render(&RenderOptions {
                page_id: d.pages[0].id.clone(),
                width: 112,
                height: 67,
                view: View {
                    x: 0.,
                    y: 0.,
                    zoom: 1.,
                },
                transparent: true,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap()
    };
    let expected_px = render(&single_b);
    let vector_px = render(&vector_doc);
    assert_eq!(
        expected_px, vector_px,
        "exported vector silhouette must match cut-corner rectangle pixel-for-pixel"
    );

    // Negative controls: auto_corners and cut-corner frames stay fail-closed.
    let mut frame_cut = sample_node("f-cut", "frame");
    frame_cut.corner_style = Some(CornerStyle::Angled);
    frame_cut.radii = [10.; 4];
    assert!(
        fig::export_fig(&base_doc(vec![frame_cut], 38))
            .unwrap_err()
            .to_string()
            .contains("cut corner styles")
    );
    let mut auto_rect = sample_node("r-auto", "rectangle");
    auto_rect.auto_corners = true;
    assert!(
        fig::export_fig(&base_doc(vec![auto_rect], 38))
            .unwrap_err()
            .to_string()
            .contains("cut corner styles")
    );
    let _ = &mut decoded;
}

#[test]
fn issue_3149_multi_stroke_mixed_align_width_join_miter_fig_and_sketch_roundtrip() {
    let mut sample_a = sample_node("stroke-a", "rectangle");
    sample_a.name = "MixedAlignWidth".into();
    sample_a.width = 112.;
    sample_a.height = 67.;
    let mut s1 = solid_stroke("#ff0000", 3.);
    s1.align = "inside".into();
    let mut s2 = solid_stroke("#0000ff", 8.);
    s2.align = "outside".into();
    sample_a.strokes = vec![s1, s2];

    let mut sample_b = sample_node("stroke-b", "rectangle");
    sample_b.name = "MixedJoinMiter".into();
    sample_b.width = 112.;
    sample_b.height = 67.;
    let mut j1 = solid_stroke("#ff0000", 4.);
    j1.join = "miter".into();
    j1.miter_limit = 12.;
    let mut j2 = solid_stroke("#0000ff", 4.);
    j2.join = "bevel".into();
    sample_b.strokes = vec![j1, j2];

    let doc = base_doc(vec![sample_a, sample_b], 38);

    // FIG round-trip via native Figma v106 StrokeData
    let fig_archive = fig::export_fig(&doc).unwrap();
    let files = interop::read_zip_public(&fig_archive).unwrap();
    let decoded = fig::decode_canvas(&files["canvas.fig"]).unwrap();
    let raw_a = decoded["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "MixedAlignWidth")
        .unwrap();
    assert_eq!(raw_a["strokeData"]["strokes"].as_array().unwrap().len(), 2);

    let fig_reopened = fig::import_fig_native(&fig_archive).unwrap();
    fig_reopened.validate().unwrap();
    let fig_a = find_by_name(&fig_reopened, "MixedAlignWidth");
    assert_eq!(fig_a.strokes.len(), 2);
    assert_eq!(fig_a.strokes[0].width, 3.);
    assert_eq!(fig_a.strokes[0].align, "inside");
    assert_eq!(fig_a.strokes[1].width, 8.);
    assert_eq!(fig_a.strokes[1].align, "outside");

    let fig_b = find_by_name(&fig_reopened, "MixedJoinMiter");
    assert_eq!(fig_b.strokes.len(), 2);
    assert_eq!(fig_b.strokes[0].join, "miter");
    assert_eq!(fig_b.strokes[0].miter_limit, 12.);
    assert_eq!(fig_b.strokes[1].join, "bevel");

    // Sketch round-trip via fingerprint-guarded strokeModel
    let sketch_archive = interop::export_sketch(&doc).unwrap();
    let sketch_report = interop::import_sketch_report(&sketch_archive).unwrap();
    sketch_report.document.validate().unwrap();
    let sketch_a = find_by_name(&sketch_report.document, "MixedAlignWidth");
    assert_eq!(sketch_a.strokes.len(), 2);
    assert_eq!(sketch_a.strokes[0].width, 3.);
    assert_eq!(sketch_a.strokes[0].align, "inside");
    assert_eq!(sketch_a.strokes[1].width, 8.);
    assert_eq!(sketch_a.strokes[1].align, "outside");

    let sketch_b = find_by_name(&sketch_report.document, "MixedJoinMiter");
    assert_eq!(sketch_b.strokes.len(), 2);
    assert_eq!(sketch_b.strokes[0].join, "miter");
    assert_eq!(sketch_b.strokes[0].miter_limit, 12.);
    assert_eq!(sketch_b.strokes[1].join, "bevel");
    let notes_b = lossy_notes_for(&sketch_report.document, sketch_b);
    assert!(
        !notes_b.iter().any(|n| {
            matches!(
                n.as_str(),
                "border-options-mixed-per-stroke" | "border-miter-limit-mixed-per-stroke"
            )
        }),
        "restored strokeModel must clear resolved mixed-stroke lossy notes: {notes_b:?}"
    );

    // Native Sketch edit to borderOptions invalidates strokeModel receipt cleanly.
    let edited = mutate_sketch_first_page(&sketch_archive, |page| {
        page["layers"][1]["style"]["borderOptions"]["lineJoinStyle"] = json!(1);
    });
    let edited_report = interop::import_sketch_report(&edited).unwrap();
    let edited_b = find_by_name(&edited_report.document, "MixedJoinMiter");
    assert_eq!(edited_b.strokes[0].join, "round");
    assert_eq!(edited_b.strokes[1].join, "round");
}
