use super::*;
use serde_json::json;

fn document(nodes: serde_json::Value, children: &[&str]) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "pdf export",
        "pages": [{"id": "p", "name": "page", "children": children, "background": "#ffffff"}],
        "nodes": nodes
    }))
    .unwrap()
}

/// The importer runs in other processes; validate the file structurally:
/// every xref entry must point at its own "N 0 obj" header.
fn assert_xref_offsets(pdf: &[u8]) {
    let marker = b"startxref\n";
    let at = pdf
        .windows(marker.len())
        .rposition(|window| window == marker)
        .expect("startxref")
        + marker.len();
    let newline = pdf[at..]
        .iter()
        .position(|b| *b == b'\n')
        .expect("startxref newline");
    let xref: usize = std::str::from_utf8(&pdf[at..at + newline])
        .expect("ascii")
        .parse()
        .expect("xref offset");
    assert_eq!(&pdf[xref..xref + 5], b"xref\n");
    let mut lines = pdf[xref..].split(|b| *b == b'\n');
    lines.next().expect("xref keyword");
    let header = std::str::from_utf8(lines.next().expect("subsection")).expect("ascii");
    let count: usize = header
        .split_whitespace()
        .nth(1)
        .expect("entry count")
        .parse()
        .expect("count");
    assert_eq!(header.split_whitespace().next().unwrap(), "0");
    assert_eq!(lines.next().expect("free entry"), b"0000000000 65535 f ");
    for (index, line) in lines.take(count - 1).enumerate() {
        let offset: usize = std::str::from_utf8(&line[..10])
            .expect("ascii")
            .parse()
            .expect("offset");
        let object = format!("{} 0 obj", index + 1);
        assert!(
            pdf[offset..].starts_with(object.as_bytes()),
            "xref entry {object} points at {:?}",
            &pdf[offset..(offset + 16).min(pdf.len())]
        );
    }
}

fn content_stream(pdf: &[u8]) -> String {
    let text = String::from_utf8_lossy(pdf);
    let start = text.find("stream\n").expect("stream") + "stream\n".len();
    let end = start + text[start..].find("\nendstream").expect("endstream");
    text[start..end].to_string()
}

#[test]
fn empty_page_writes_a_parseable_pdf_skeleton() {
    let doc = document(json!({}), &[]);
    let pdf = encode_pdf_vector(&doc, "p", 640., 480., None).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Type /Catalog"));
    assert!(text.contains("/Type /Page"));
    assert!(text.contains("/MediaBox [0 0 640 480]"));
    assert!(text.contains("xref") && text.contains("trailer"));
    assert!(pdf.ends_with(b"%%EOF\n"));
    assert_xref_offsets(&pdf);
    let content = content_stream(&pdf);
    assert_eq!(content, "q 1 0 0 -1 0 480 cm\nQ\n");
    assert_eq!(content.matches('q').count(), content.matches('Q').count());
    assert!(encode_pdf_vector(&doc, "missing", 10., 10., None).is_err());
    assert!(encode_pdf_vector(&doc, "p", f64::NAN, 10., None).is_err());
    assert!(encode_pdf_vector(&doc, "p", 0., 10., None).is_err());
    assert!(encode_pdf_vector(&doc, "p", 20000., 10., None).is_err());
}

#[test]
fn rounded_transparent_and_gradient_nodes_emit_matching_operators() {
    let doc = document(
        json!({
            "solid": {"id":"solid","kind":"rectangle","width":120.,"height":80.,
                      "radii":[16.,16.,16.,16.],"transform":[1.,0.,0.,1.,8.,12.],
                      "fills":[{"kind":"solid","color":"#3366cc","opacity":0.5}]},
            "ramp": {"id":"ramp","kind":"rectangle","width":200.,"height":140.,
                     "fills":[{"kind":"linear","color":"#000000","angle":90.,
                               "stops":[{"offset":0.,"color":"#ff0000"},{"offset":1.,"color":"#0000ff"}]}],
                     "strokes":[{"paint":{"kind":"solid","color":"#101010"},"width":2.,"cap":"butt","join":"miter"}]}
        }),
        &["solid", "ramp"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 400., 300., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Shading << /Sh0"));
    assert!(text.contains("/ShadingType 2"));
    assert!(text.contains("/FunctionType 2"));
    let content = content_stream(&pdf);
    assert!(content.contains("0.2 0.4 0.8 rg"), "{content}");
    assert!(content.contains("/GS0 gs"));
    assert!(text.contains("/ca 0.5"));
    assert!(
        content.contains(" c "),
        "rounded corners keep curve operators"
    );
    // Plain shapes fill even-odd, so the gradient clips with W* and applies
    // its box matrix via cm before sh (never illegal /Matrix in /Shading).
    assert!(
        content.contains("W* n 200 0 0 140 0 0 cm\n/Sh0 sh"),
        "{content}"
    );
    assert!(
        !text.contains("/Matrix ["),
        "ISO 32000-1 forbids /Matrix on /Shading"
    );
    assert!(content.contains("/Sh0 sh"));
    assert!(content.contains("0.0627 0.0627 0.0627 RG"), "{content}");
    assert!(content.contains("2 w"));
    assert!(content.contains("0 J"));
    assert!(content.contains("0 j"));
    assert!(content.contains("S\n"));
    assert_eq!(content.matches('q').count(), content.matches('Q').count());
}

#[test]
fn layer_fill_and_ancestor_opacity_include_color_alpha() {
    let doc = document(
        json!({
            "g": {"id":"g","kind":"group","width":20.,"height":20.,"opacity":0.5,"children":["c"]},
            "c": {"id":"c","kind":"rectangle","width":20.,"height":20.,
                  "fills":[{"kind":"solid","color":"color(srgb 1 0 0 / 0.5)","opacity":0.5}],
                  "strokes":[{"paint":{"kind":"solid","color":"color(srgb 0 0 1 / 0.5)","opacity":0.5},"width":2.}]}
        }),
        &["g"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 40., 40., None).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    // The group's 0.5 ancestor opacity wraps one transparency Form XObject;
    // inside it the child paint's 0.5 × 0.5 color alpha stays 0.25.
    assert!(text.contains("/ca 0.5 /CA 0.5 /BM /Normal"), "{text}");
    assert!(text.contains("/ca 0.25 /CA 0.25 /BM /Normal"), "{text}");
    assert!(!text.contains("/ca 0.125"), "{text}");
    assert!(text.contains("/Subtype /Form"), "{text}");
    assert_eq!(content_stream(&pdf).matches("/Layer0 Do").count(), 1);
}

#[test]
fn plain_group_opacity_isolates_overlapping_children_once_3325() {
    let group_doc = |opacity: f64| {
        document(
            json!({
                "bg": {"id":"bg","kind":"rectangle","width":84.,"height":80.,
                       "fills":[{"kind":"solid","color":"#f0f0f0"}]},
                "g": {"id":"g","kind":"group","width":84.,"height":80.,"opacity":opacity,
                      "children":["a","b"]},
                "a": {"id":"a","kind":"rectangle","width":32.,"height":29.,
                      "transform":[1.,0.,0.,1.,10.,12.],"opacity":0.75,
                      "fills":[{"kind":"solid","color":"#eb1f32"}]},
                "b": {"id":"b","kind":"rectangle","width":34.,"height":31.,
                      "transform":[1.,0.,0.,1.,25.,23.],"opacity":0.65,
                      "fills":[{"kind":"solid","color":"#2051e1","opacity":0.8}]}
            }),
            &["bg", "g"],
        )
    };
    let pdf = encode_pdf_vector(&group_doc(0.5), "p", 84., 80., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/ca 0.44 /CA 0.44"), "{text}");
    assert!(content_stream(&pdf).contains("25 23 17 18 re f"));
    assert!(!text.contains("/Subtype /Image"));

    // A curve cannot be subdivided like axis-aligned rectangles.
    let mut curved = group_doc(0.5);
    curved.nodes.get_mut("b").unwrap().kind = "ellipse".into();
    let pdf = encode_pdf_vector(&curved, "p", 84., 80., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    let content = content_stream(&pdf);
    // The group is one isolated transparency Form XObject composited once
    // at 50%; children keep their own opacities instead of receiving the
    // group's 50% a second time in overlapping regions.
    assert!(text.contains("/Subtype /Form"), "{text}");
    assert!(
        text.contains("/Group << /S /Transparency /CS [/ICCBased"),
        "{text}"
    );
    assert!(text.contains("/ca 0.5 /CA 0.5 /BM /Normal"), "{text}");
    assert!(text.contains("/ca 0.75 /CA 0.75 /BM /Normal"), "{text}");
    assert!(text.contains("/ca 0.52 /CA 0.52 /BM /Normal"), "{text}");
    assert!(!text.contains("/ca 0.375"), "{text}");
    assert!(!text.contains("/ca 0.26"), "{text}");
    assert!(content.contains(" gs /Layer0 Do"), "{content}");
    assert_eq!(content.matches("/Layer0 Do").count(), 1);
    assert_eq!(content.matches('q').count(), content.matches('Q').count());

    // 100% opacity keeps the plain non-grouped output.
    let opaque_pdf = encode_pdf_vector(&group_doc(1.), "p", 84., 80., None).unwrap();
    let opaque = String::from_utf8_lossy(&opaque_pdf);
    assert!(!opaque.contains("/Subtype /Form"), "{opaque}");
    assert!(!opaque.contains("/ca 0.5 /CA 0.5 /BM /Normal"), "{opaque}");
    assert!(opaque.contains("/ca 0.75 /CA 0.75 /BM /Normal"), "{opaque}");
    assert!(opaque.contains("/ca 0.52 /CA 0.52 /BM /Normal"), "{opaque}");

    // 0% group opacity paints neither child nor any transparency group.
    let hidden_pdf = encode_pdf_vector(&group_doc(0.), "p", 84., 80., None).unwrap();
    let hidden = String::from_utf8_lossy(&hidden_pdf);
    assert!(!hidden.contains("0.9216 0.1216 0.1961 rg"), "{hidden}");
    assert!(!hidden.contains("0.1255 0.3176 0.8824 rg"), "{hidden}");
    assert!(!hidden.contains("/Subtype /Form"), "{hidden}");
}

/// A sibling that shares no area with the others must not cut lines into
/// them and must not switch the group to another compositing strategy,
/// otherwise its own coverage repaints pixels far away from it (#3509).
#[test]
fn disjoint_sibling_leaves_other_clusters_byte_identical_3509() {
    let group_doc = |with_sibling: bool| {
        let mut nodes = json!({
            "bg": {"id":"bg","kind":"rectangle","width":84.,"height":80.,
                   "fills":[{"kind":"solid","color":"#f0f0f0"}]},
            "g": {"id":"g","kind":"group","width":84.,"height":80.,"opacity":0.5,
                  "children":["a","b"]},
            "a": {"id":"a","kind":"rectangle","width":32.,"height":29.,
                  "transform":[1.,0.,0.,1.,10.,12.],"opacity":0.75,
                  "fills":[{"kind":"solid","color":"#eb1f32"}]},
            "b": {"id":"b","kind":"rectangle","width":34.,"height":31.,
                  "transform":[1.,0.,0.,1.,25.,23.],"opacity":0.65,
                  "fills":[{"kind":"solid","color":"#2051e1","opacity":0.8}]}
        });
        if with_sibling {
            nodes["g"]["children"] = json!(["a", "b", "c"]);
            nodes["c"] = json!({"id":"c","kind":"rectangle","width":4.,"height":4.,
                                "transform":[1.,0.,0.,1.,13.5,60.],"opacity":0.78,
                                "fills":[{"kind":"solid","color":"#0b9c4c"}]});
        }
        document(nodes, &["bg", "g"])
    };
    let cells = |pdf: &[u8]| -> Vec<String> {
        content_stream(pdf)
            .lines()
            .filter(|line| line.contains(" re f"))
            .map(str::to_owned)
            .collect()
    };
    let alone = encode_pdf_vector(&group_doc(false), "p", 84., 80., None).unwrap();
    let sibling = encode_pdf_vector(&group_doc(true), "p", 84., 80., None).unwrap();
    assert_xref_offsets(&alone);
    assert_xref_offsets(&sibling);
    let (alone_text, sibling_text) = (
        String::from_utf8_lossy(&alone).into_owned(),
        String::from_utf8_lossy(&sibling).into_owned(),
    );
    // The fractional sibling must not push the group onto the isolated
    // Form path: every other pixel would be recomposited.
    assert!(!alone_text.contains("/Subtype /Form"), "{alone_text}");
    assert!(!sibling_text.contains("/Subtype /Form"), "{sibling_text}");
    // Its own cell is the only addition, and it is painted unsplit.
    let (a, b) = (cells(&alone), cells(&sibling));
    assert_eq!(b.len(), a.len() + 1, "{b:?}");
    assert_eq!(&b[..a.len()], &a[..], "sibling changed unrelated cells");
    assert!(b.last().unwrap().contains("13.5 60 4 4 re f"), "{b:?}");
    // Everything the two documents share is emitted byte for byte, so no
    // reader can see a moved cut line outside the new coverage: the only
    // difference is one cell inserted before the group closes.
    let (alone_stream, sibling_stream) = (content_stream(&alone), content_stream(&sibling));
    let marker = " re f\nQ\n";
    let cut = alone_stream.rfind(marker).expect("cell") + marker.len();
    let (alone_cells, alone_tail) = alone_stream.split_at(cut);
    assert!(sibling_stream.starts_with(alone_cells), "{sibling_stream}");
    assert!(sibling_stream.ends_with(alone_tail), "{sibling_stream}");
    let inserted = &sibling_stream[alone_cells.len()..sibling_stream.len() - alone_tail.len()];
    assert_eq!(inserted.matches(" re f\n").count(), 1, "{inserted}");
    assert!(inserted.contains("13.5 60 4 4 re f"), "{inserted}");
}

#[test]
fn nested_transforms_nest_their_graphics_state() {
    let doc = document(
        json!({
            "g": {"id":"g","kind":"group","width":100.,"height":100.,
                  "transform":[1.,0.,0.,1.,10.,20.],"children":["c"]},
            "c": {"id":"c","kind":"rectangle","width":20.,"height":20.,
                  "transform":[2.,0.,0.,2.,5.,5.],
                  "fills":[{"kind":"solid","color":"#ff0000"}]}
        }),
        &["g"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 200., 200., None).unwrap();
    let content = content_stream(&pdf);
    assert!(content.contains("1 0 0 1 10 20 cm"));
    assert!(content.contains("2 0 0 2 5 5 cm"));
    let first = content.find("q\n").expect("open");
    let second = content[first + 2..]
        .find("q\n")
        .map(|at| at + first + 2)
        .expect("inner open");
    let close = content.find("Q\n").expect("close");
    let inner_close = content[close + 2..]
        .find("Q\n")
        .map(|at| at + close + 2)
        .expect("inner close");
    assert!(first < second && second < close && close < inner_close);
    assert_eq!(content.matches('q').count(), content.matches('Q').count());
}

#[test]
fn radial_shades_while_angular_and_diamond_fail_closed() {
    let stops = json!([{"offset":0.,"color":"#ff0000"},{"offset":1.,"color":"#0000ff"}]);
    let radial = document(
        json!({
            "r": {"id":"r","kind":"ellipse","width":90.,"height":70.,
                  "fills":[{"kind":"radial","color":"#000000","stops":stops}]}
        }),
        &["r"],
    );
    let pdf = encode_pdf_vector(&radial, "p", 200., 200., None).unwrap();
    assert!(String::from_utf8_lossy(&pdf).contains("/ShadingType 3"));
    assert!(!String::from_utf8_lossy(&pdf).contains("/Matrix ["));
    let content = content_stream(&pdf);
    assert_eq!(content.matches(" sh\n").count(), 1);
    assert!(content.contains("90 0 0 70 0 0 cm\n/Sh0 sh\n"), "{content}");
    for kind in ["angular", "diamond"] {
        let doc = document(
            json!({
                "g": {"id":"g","kind":"rectangle","width":40.,"height":30.,
                      "fills":[{"kind":kind,"color":"#000000","stops":stops}]}
            }),
            &["g"],
        );
        let err = encode_pdf_vector(&doc, "p", 200., 200., None).unwrap_err();
        assert!(err.contains("angular") || err.contains("diamond"), "{err}");
    }
}

#[test]
fn engine_export_honors_transparency_and_page_background() {
    let doc = document(
        json!({
            "r": {"id":"r","kind":"rectangle","width":50.,"height":40.,
                  "fills":[{"kind":"solid","color":"#3366cc"}]}
        }),
        &["r"],
    );
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 320, "height": 200,
        "view": {"x": 0., "y": 0., "zoom": 1.}, "transparent": false
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&options).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert_xref_offsets(&pdf);
    let content = content_stream(&pdf);
    assert!(
        content.starts_with("q 1 0 0 -1 0 200 cm\n1 1 1 rg 0 0 320 200 re f\n"),
        "{content}"
    );
    let transparent: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 320, "height": 200,
        "view": {"x": 0., "y": 0., "zoom": 1.}, "transparent": true
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&transparent).unwrap();
    assert!(!content_stream(&pdf).contains(" re f"));
    let missing: RenderOptions = serde_json::from_value(json!({
        "pageId": "z", "width": 320, "height": 200,
        "view": {"x": 0., "y": 0., "zoom": 1.}
    }))
    .unwrap();
    assert!(engine.export_pdf_vector(&missing).is_err());
}

#[test]
fn page_background_alpha_is_painted_and_does_not_tint_later_shapes() {
    let mark = json!({
        "mark": {"id":"mark","kind":"rectangle","width":8.,"height":8.,
                 "fills":[{"kind":"solid","color":"#0000ff"}]}
    });
    let mut half = document(mark.clone(), &["mark"]);
    half.pages[0].background = "color(srgb 1 0 0 / 0.25)".into();
    let pdf = encode_pdf_vector(&half, "p", 64., 64., Some(&half.pages[0].background)).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    let content = content_stream(&pdf);
    assert_eq!(text.matches("/ca 0.25").count(), 1, "{text}");
    let state = content.find("/GS0 gs").expect(&content);
    let restore = content[state..].find("Q\n").expect(&content) + state;
    let blue = content.find("0 0 1 rg").expect(&content);
    assert!(content.contains("1 0 0 rg"), "{content}");
    assert!(
        blue > restore,
        "page alpha leaked onto the opaque shape:\n{content}"
    );

    let mut off = document(mark, &["mark"]);
    off.pages[0].background = "color(srgb 0 1 0 / 0)".into();
    let pdf = encode_pdf_vector(&off, "p", 64., 64., Some(&off.pages[0].background)).unwrap();
    assert_xref_offsets(&pdf);
    let content = content_stream(&pdf);
    assert!(!content.contains("0 1 0 rg"), "{content}");
    assert!(content.contains("0 0 1 rg"), "{content}");
    assert!(!content.contains("/ca "), "{content}");
}

#[test]
fn image_fills_embed_png_pixels_and_pass_jpeg_through() {
    use base64::Engine as _;
    use image::ImageEncoder as _;
    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(
            &[
                255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 255, 255, 255, 255,
            ],
            2,
            2,
            image::ExtendedColorType::Rgba8,
        )
        .unwrap();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode(
            &[255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255],
            2,
            2,
            image::ExtendedColorType::Rgb8,
        )
        .unwrap();
    let uri = |bytes: &[u8], mime: &str| {
        format!(
            "data:image/{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    };
    let doc = document(
        json!({
            "png": {"id":"png","kind":"rectangle","width":60.,"height":40.,
                    "fills":[{"kind":"image","color":"#000000","fit":"stretch","image":uri(&png, "png")}]},
            "jpeg": {"id":"jpeg","kind":"rectangle","width":60.,"height":40.,
                     "transform":[1.,0.,0.,1.,0.,50.],
                     "fills":[{"kind":"image","color":"#000000","image":uri(&jpeg, "jpeg")}]}
        }),
        &["png", "jpeg"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 100., 100., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype /Image"));
    assert!(text.contains("/SMask"));
    assert!(text.contains("/Filter /FlateDecode"));
    assert!(text.contains("/Filter /DCTDecode"));
    assert!(text.contains("/ICCBased"));
    assert!(text.contains("/DefaultRGB"));
    assert!(!text.contains("/ColorSpace /DeviceRGB"));
    let content = content_stream(&pdf);
    assert!(content.contains("60 0 0 -40 0 40 cm\n/Im0 Do"), "{content}");
    assert!(content.contains("60 0 0 -60 0 50 cm\n/Im1 Do"), "{content}");
    assert_eq!(content.matches('q').count(), content.matches('Q').count());
}

fn kernel_font_bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap()
}

fn text_node(text: &str, extra: serde_json::Value) -> serde_json::Value {
    let mut node = json!({
        "id":"t", "kind":"text", "text":text, "fontSize":20,
        "width":500, "height":100,
        "fills":[{"kind":"solid","color":"#3366cc"}]
    });
    if let (Some(value), Some(target)) = (extra.as_object(), node.as_object_mut()) {
        for (key, value) in value {
            target.insert(key.clone(), value.clone());
        }
    }
    node
}

fn export_text(node: serde_json::Value) -> Vec<u8> {
    export_text_with_schema(node, 4)
}

fn export_text_with_schema(node: serde_json::Value, schema_version: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    // Text runs require schema 4, so this builder does not share the
    // schema-1 `document` helper.
    let doc = json!({
        "schemaVersion": schema_version,
        "id": "d",
        "name": "pdf text",
        "pages": [{"id": "p", "name": "page", "children": ["t"], "background": "#ffffff"}],
        "nodes": {"t": node}
    });
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 500, "height": 120, "transparent": true,
        "view": {"x": 0., "y": 0., "zoom": 1.}
    }))
    .unwrap();
    engine.export_pdf_vector(&options).unwrap()
}

/// Parses the descendant CIDFont's /W array: `gid [w ...]` runs become a
/// glyph-id -> width map in glyph-space units.
fn width_table(pdf: &[u8]) -> std::collections::BTreeMap<u16, f64> {
    let text = String::from_utf8_lossy(pdf);
    let marker = "/DW 1000 /W [";
    let start = text.find(marker).expect("W array") + marker.len();
    // The array closes at the last bracket before the dictionary ends.
    let stop = start + text[start..].find(" >>").expect("dictionary end");
    let body = &text[start..stop];
    let end = body.rfind(']').expect("W terminator");
    let mut tokens = body[..end].split_whitespace();
    let mut widths = std::collections::BTreeMap::new();
    while let (Some(gid), bracket) = (tokens.next(), tokens.next()) {
        assert_eq!(bracket, Some("["), "width run opens a list");
        let gid: u16 = gid.parse().expect("glyph id");
        let list: Vec<&str> = tokens.by_ref().take_while(|t| *t != "]").collect();
        for (offset, value) in list.iter().enumerate() {
            widths.insert(
                gid + offset as u16,
                value.parse::<f64>().expect("width number"),
            );
        }
    }
    widths
}

#[test]
fn chinese_text_exports_cid_font_text_operators() {
    let pdf = export_text(text_node("测试AV设计", json!({})));
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype/Type0"), "{text:.400}");
    assert!(text.contains("/Encoding/Identity-H"));
    assert!(text.contains("/FontFile2"), "TrueType glyph outlines embed");
    assert!(text.contains("/CIDFontType2"));
    assert!(text.contains("/CIDToGIDMap/Identity"));
    assert!(
        text.contains("+NotoSansSC") && text.contains("/FontName/"),
        "TrueType font embeds with deterministic 6-letter PDF subset tag"
    );
    assert!(
        pdf.len() < 100_000,
        "subsetted PDF must shrink from ~11 MB to < 100 KB, got {} bytes",
        pdf.len()
    );
    assert!(text.contains("/Font << /F0"), "page carries font resources");
    let content = content_stream(&pdf);
    assert!(content.contains("BT\n"), "{content:.300}");
    assert!(content.contains("ET\n"));
    assert!(content.contains("/F0 20 Tf"));
    assert!(content.contains(" Tm <"), "per-glyph text matrices");
    assert!(content.contains("> Tj"));
    assert_eq!(content.matches("BT\n").count(), 1, "one block per fill");
    // The /W width of the first CJK glyph matches the shaped advance.
    let mut with_font = Fonts::new();
    with_font.load(&kernel_font_bytes()).unwrap();
    let node: Node = serde_json::from_value(text_node("测试AV设计", json!({}))).unwrap();
    let layout = with_font.node_layout(&node, Some(500.)).unwrap();
    let glyph = &layout.glyphs[0];
    let width = *width_table(&pdf).get(&glyph.id).expect("width entry");
    let resolved = width / 1000. * glyph.size;
    assert!(
        (resolved - glyph.advance).abs() < 0.02,
        "width {resolved} matches shaped advance {}",
        glyph.advance
    );
    let id = format!("<{:04x}> Tj", glyph.id);
    assert!(content.contains(&id), "glyph id {id} appears in content");
}

#[test]
fn text_fallbacks_keep_the_outline_path() {
    // Underline runs expand into outline groups before export.
    let underlined = export_text(text_node(
        "测试",
        json!({"textRuns":[{"start":0,"end":2,"underline":true}]}),
    ));
    assert!(!content_stream(&underlined).contains("BT\n"));
    // Rotated Latin in vertical writing has path transforms.
    let rotated = export_text(text_node(
        "测试AV设计",
        json!({"textStyle":{"writingMode":"vertical"}}),
    ));
    assert!(
        !content_stream(&rotated).contains("BT\n"),
        "rotated runs export as outlines"
    );
    // Upright-only vertical text still uses operators.
    let upright = export_text(text_node(
        "测试设计",
        json!({"textStyle":{"writingMode":"vertical"}}),
    ));
    assert!(content_stream(&upright).contains("BT\n"));
    // Non-solid fills and strokes on text keep the outline geometry.
    let gradient = export_text(text_node(
        "测试",
        json!({"fills":[{"kind":"linear","color":"#000000","angle":90.,
                 "stops":[{"offset":0.,"color":"#ff0000"},
                          {"offset":1.,"color":"#0000ff"}]}]}),
    ));
    assert!(!content_stream(&gradient).contains("BT\n"));
    let stroked = export_text(text_node(
        "测试",
        json!({"strokes":[{"paint":{"kind":"solid","color":"#101010"},
                   "width":2.,"cap":"butt","join":"miter"}]}),
    ));
    assert!(!content_stream(&stroked).contains("BT\n"));
    assert!(
        String::from_utf8_lossy(&stroked).contains("/Shading")
            || content_stream(&stroked).contains(" c ")
            || content_stream(&stroked).contains(" l ")
    );
}

#[test]
fn translucent_text_sets_graphics_state_around_operators() {
    let pdf = export_text(text_node(
        "测试",
        json!({"fills":[{"kind":"solid","color":"#3366cc","opacity":0.5}]}),
    ));
    assert_xref_offsets(&pdf);
    let content = content_stream(&pdf);
    assert!(
        content.contains("/GS0 gs\n0.2 0.4 0.8 rg\nBT\n"),
        "state precedes the text object: {content:.300}"
    );
    assert!(String::from_utf8_lossy(&pdf).contains("/ca 0.5"));
    assert_eq!(content.matches('q').count(), content.matches('Q').count());
}

#[test]
fn multi_frame_pdf_book_emits_distinct_mediaboxes_shared_fonts_and_valid_xref() {
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    let doc = json!({
        "schemaVersion": 4,
        "id": "book",
        "name": "Deck",
        "pages": [{"id": "p", "name": "Slide Deck", "children": ["f1", "f2"], "background": "#f5f5f5"}],
        "nodes": {
            "f1": {
                "id": "f1", "kind": "frame", "name": "Cover",
                "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 80.0],
                "width": 320.0, "height": 200.0, "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "children": ["t1"]
            },
            "t1": {
                "id": "t1", "kind": "text", "text": "封面Cover", "fontSize": 24,
                "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 30.0],
                "width": 240.0, "height": 48.0,
                "fills": [{"kind": "solid", "color": "#112233"}]
            },
            "f2": {
                "id": "f2", "kind": "frame", "name": "Detail",
                "transform": [1.0, 0.0, 0.0, 1.0, 420.0, 80.0],
                "width": 480.0, "height": 300.0, "clip": true,
                "fills": [{"kind": "solid", "color": "#eef4ff"}],
                "children": ["t2"]
            },
            "t2": {
                "id": "t2", "kind": "text", "text": "详情Detail", "fontSize": 18,
                "transform": [1.0, 0.0, 0.0, 1.0, 24.0, 36.0],
                "width": 300.0, "height": 40.0,
                "fills": [{"kind": "solid", "color": "#224488"}]
            }
        }
    });
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let specs = vec![
        PdfBookPageSpec {
            page_id: "p".into(),
            node_ids: vec!["f1".into()],
            origin_x: 40.0,
            origin_y: 80.0,
            width: 320.0,
            height: 200.0,
            background: None,
            raster_png_data_uri: None,
            world_to_page: None,
            ..Default::default()
        },
        PdfBookPageSpec {
            page_id: "p".into(),
            node_ids: vec!["f2".into()],
            origin_x: 420.0,
            origin_y: 80.0,
            width: 480.0,
            height: 300.0,
            background: Some("#ffffff".into()),
            raster_png_data_uri: None,
            world_to_page: None,
            ..Default::default()
        },
    ];
    let pdf = engine.export_pdf_vector_pages(&specs).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Kids [3 0 R 5 0 R] /Count 2"), "{text:.400}");
    assert!(text.contains("/MediaBox [0 0 320 200]"));
    assert!(text.contains("/MediaBox [0 0 480 300]"));
    assert_eq!(
        text.matches("/Subtype/Type0").count(),
        1,
        "shared font embeds once"
    );
    assert!(engine.export_pdf_vector_pages(&[]).is_err());
    let mut invalid = specs.clone();
    invalid[0].width = 20000.0;
    assert!(engine.export_pdf_vector_pages(&invalid).is_err());
}

#[test]
fn section_nested_frame_pdf_book_lands_inside_mediabox() {
    let mut engine = Engine::new();
    let doc = json!({
        "schemaVersion": 4,
        "id": "sec-book",
        "name": "Sections",
        "pages": [{"id": "p", "name": "Page 1", "children": ["sec"], "background": "#ffffff"}],
        "nodes": {
            "sec": {
                "id": "sec", "kind": "section", "name": "Section A",
                "transform": [1.0, 0.0, 0.0, 1.0, 500.0, 400.0],
                "width": 400.0, "height": 300.0,
                "children": ["f1"]
            },
            "f1": {
                "id": "f1", "kind": "frame", "name": "Red Slide",
                "transform": [1.0, 0.0, 0.0, 1.0, 50.0, 60.0],
                "width": 200.0, "height": 100.0, "clip": true,
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "children": []
            }
        }
    });
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let specs = vec![PdfBookPageSpec {
        page_id: "p".into(),
        node_ids: vec!["f1".into()],
        origin_x: 550.0,
        origin_y: 460.0,
        width: 200.0,
        height: 100.0,
        background: None,
        raster_png_data_uri: None,
        world_to_page: None,
        ..Default::default()
    }];
    let pdf = engine.export_pdf_vector_pages(&specs).unwrap();
    assert_xref_offsets(&pdf);
    let imported = crate::pdf_import::import_pdf(&pdf).unwrap();
    let page_frame = &imported.nodes[&imported.pages[0].children[0]];
    assert_eq!((page_frame.width, page_frame.height), (200.0, 100.0));
    let red = page_frame
        .children
        .iter()
        .map(|id| &imported.nodes[id])
        .find(|n| n.fills.first().is_some_and(|p| p.color == "#ff0000"))
        .expect("red frame fill must land inside MediaBox");
    assert!((red.width - 200.0).abs() < 1e-3, "width={}", red.width);
    assert!((red.height - 100.0).abs() < 1e-3, "height={}", red.height);
    assert!(red.transform.0[4].abs() < 1e-3, "tx={}", red.transform.0[4]);
    assert!(red.transform.0[5].abs() < 1e-3, "ty={}", red.transform.0[5]);
}

#[test]
fn pdf_vector_clips_inside_outside_strokes_emits_miter_and_center_dashes_2684() {
    let export_node = |node: serde_json::Value| -> Vec<u8> {
        let doc = serde_json::json!({
            "schemaVersion": 33,
            "id": "pdf-strokes",
            "name": "pdf-strokes",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
            "nodes": { "n": node }
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 200, "height": 200, "transparent": true,
            "view": {"x": 0., "y": 0., "zoom": 1.}
        }))
        .unwrap();
        engine.export_pdf_vector(&options).unwrap()
    };
    // 1. Inside stroke on closed rectangle must clip to fill with W n.
    let inside_pdf = export_node(json!({
        "id": "n", "kind": "rectangle", "width": 100, "height": 80,
        "fills": [],
        "strokes": [{
            "visible": true, "width": 20, "align": "inside",
            "cap": "butt", "join": "miter", "miterLimit": 4,
            "paint": {"kind": "solid", "color": "#ff0000"}
        }]
    }));
    assert_xref_offsets(&inside_pdf);
    let inside_stream = content_stream(&inside_pdf);
    assert!(
        inside_stream.contains("W n\n") || inside_stream.contains("W* n\n"),
        "inside stroke must clip to fill: {inside_stream}"
    );
    assert!(
        !inside_stream.contains("40 w\n"),
        "inside stroke must not emit unclipped 2x stroke"
    );

    // 2. Outside stroke on closed rectangle must clip to inverted fill with W* n.
    let outside_pdf = export_node(json!({
        "id": "n", "kind": "rectangle", "width": 100, "height": 80,
        "fills": [],
        "strokes": [{
            "visible": true, "width": 20, "align": "outside",
            "cap": "butt", "join": "miter", "miterLimit": 4,
            "paint": {"kind": "solid", "color": "#00ff00"}
        }]
    }));
    assert_xref_offsets(&outside_pdf);
    let outside_stream = content_stream(&outside_pdf);
    assert!(
        outside_stream.contains("W* n\n"),
        "outside stroke must clip outside fill: {outside_stream}"
    );
    assert!(
        !outside_stream.contains("40 w\n"),
        "outside stroke must not emit unclipped 2x stroke"
    );

    // 3. Center stroke with miterLimit=4 must emit explicit `4 M` (PDF default is 10).
    let miter_pdf = export_node(json!({
        "id": "n", "kind": "rectangle", "width": 100, "height": 80,
        "fills": [],
        "strokes": [{
            "visible": true, "width": 8, "align": "center",
            "cap": "butt", "join": "miter", "miterLimit": 4,
            "paint": {"kind": "solid", "color": "#0000ff"}
        }]
    }));
    assert_xref_offsets(&miter_pdf);
    let miter_stream = content_stream(&miter_pdf);
    assert!(
        miter_stream.contains("4 M\n"),
        "expected explicit `4 M`: {miter_stream}"
    );

    // 4. centerDashes must expand dashes rather than emitting raw PDF `d` operator.
    let dash_pdf = export_node(json!({
        "id": "n", "kind": "rectangle", "width": 100, "height": 80,
        "fills": [],
        "strokes": [{
            "visible": true, "width": 6, "align": "center",
            "cap": "butt", "join": "miter", "dash": "12, 6", "centerDashes": true,
            "paint": {"kind": "solid", "color": "#111111"}
        }]
    }));
    assert_xref_offsets(&dash_pdf);
    let dash_stream = content_stream(&dash_pdf);
    assert!(
        !dash_stream.contains(" d\n"),
        "centerDashes must not use raw PDF dash: {dash_stream}"
    );
    assert!(
        dash_stream.contains("f\n"),
        "centerDashes must emit expanded dash fills: {dash_stream}"
    );

    // 5. Open path with inside/outside stroke must emit unclipped 1x width (never clipped away or 2x).
    for align in ["inside", "outside"] {
        let open_pdf = export_node(json!({
            "id": "n", "kind": "line", "width": 100, "height": 1,
            "transform": [1, 0, 0, 1, 10, 40],
            "strokes": [{
                "visible": true, "width": 10, "align": align,
                "cap": "butt", "join": "miter",
                "paint": {"kind": "solid", "color": "#ff0000"}
            }]
        }));
        assert_xref_offsets(&open_pdf);
        let open_stream = content_stream(&open_pdf);
        assert!(
            open_stream.contains("10 w\n"),
            "open path {align} must emit 1x width: {open_stream}"
        );
        assert!(
            !open_stream.contains("20 w\n"),
            "open path {align} must not double width: {open_stream}"
        );
        assert!(
            !open_stream.contains("W n\n") && !open_stream.contains("W* n\n"),
            "open path {align} must not clip to empty fill: {open_stream}"
        );
    }
}

#[test]
fn pdf_vector_preserves_bullet_and_numbered_list_markers_2660() {
    let export_v33 = |node: serde_json::Value| -> Vec<u8> {
        let mut engine = Engine::new();
        engine.load_font(&kernel_font_bytes()).unwrap();
        let doc = json!({
            "schemaVersion": 33,
            "id": "list-pdf",
            "name": "list-pdf",
            "pages": [{"id": "p", "name": "page", "children": ["t"], "background": "#ffffff"}],
            "nodes": {"t": node}
        });
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 500, "height": 120, "transparent": true,
            "view": {"x": 0., "y": 0., "zoom": 1.}
        }))
        .unwrap();
        engine.export_pdf_vector(&options).unwrap()
    };

    let plain = export_v33(text_node("Alpha\nBeta", json!({})));
    let plain_tj = content_stream(&plain).matches("> Tj").count();
    assert_eq!(plain_tj, 9, "plain Alpha+Beta has 9 body glyphs");

    let bullet = export_v33(text_node(
        "Alpha\nBeta",
        json!({ "textStyle": { "list": "bullet" } }),
    ));
    assert_xref_offsets(&bullet);
    let bullet_stream = content_stream(&bullet);
    let bullet_tj = bullet_stream.matches("> Tj").count();
    assert!(
        bullet_tj >= plain_tj + 2,
        "bullet list must emit marker glyphs (got {bullet_tj} <= {plain_tj}): {bullet_stream}"
    );

    let ordered = export_v33(text_node(
        "Alpha\nBeta",
        json!({ "textStyle": { "list": "ordered" } }),
    ));
    assert_xref_offsets(&ordered);
    let ordered_stream = content_stream(&ordered);
    let ordered_tj = ordered_stream.matches("> Tj").count();
    assert!(
        ordered_tj >= plain_tj + 4,
        "ordered list must emit `1.` and `2.` marker glyphs (got {ordered_tj}): {ordered_stream}"
    );
}

#[test]
fn pdf_vector_handles_unsorted_gradient_stops_without_error_2684() {
    let mut engine = Engine::new();
    for interpolation in ["rgb", "oklab", "oklch"] {
        let doc = json!({
            "schemaVersion": 38,
            "id": "unsorted-grad",
            "name": "unsorted-grad",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["r"]}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 120, "height": 80,
                    "fills": [{
                        "kind": "linear", "color": "#000000", "angle": 90.0,
                        "colorInterpolation": interpolation,
                        "stops": [
                            {"offset": 0.85, "color": "color(srgb 1 0 0 / 0.8)"},
                            {"offset": 0.15, "color": "color(srgb 0 0 1 / 0.4)"},
                            {"offset": 0.5, "color": "color(srgb 0 1 0 / 0.6)"}
                        ]
                    }]
                }
            }
        });
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 120, "height": 80, "transparent": true,
            "view": {"x": 0., "y": 0., "zoom": 1.}
        }))
        .unwrap();
        let pdf = engine
            .export_pdf_vector(&options)
            .unwrap_or_else(|e| panic!("unsorted stops failed for {interpolation}: {e}"));
        assert_xref_offsets(&pdf);
        assert!(
            String::from_utf8_lossy(&pdf).contains("/Shading"),
            "expected shading object for {interpolation}"
        );
    }
    // Also verify default premultiplied unsorted stops (opaque + single-hue alpha fade).
    for stops in [
        json!([
            {"offset": 0.85, "color": "#ff0000"},
            {"offset": 0.15, "color": "#0000ff"},
            {"offset": 0.5, "color": "#00ff00"}
        ]),
        json!([
            {"offset": 0.85, "color": "color(srgb 1 0 0 / 0.8)"},
            {"offset": 0.15, "color": "color(srgb 1 0 0 / 0.2)"},
            {"offset": 0.5, "color": "color(srgb 1 0 0 / 0.5)"}
        ]),
    ] {
        let doc = json!({
            "schemaVersion": 33,
            "id": "unsorted-premul",
            "name": "unsorted-premul",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["r"]}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 120, "height": 80,
                    "fills": [{"kind": "linear", "color": "#000000", "angle": 90.0, "stops": stops}]
                }
            }
        });
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 120, "height": 80, "transparent": true,
            "view": {"x": 0., "y": 0., "zoom": 1.}
        }))
        .unwrap();
        let pdf = engine.export_pdf_vector(&options).unwrap();
        assert_xref_offsets(&pdf);
        assert!(String::from_utf8_lossy(&pdf).contains("/Shading"));
    }
}

#[test]
fn angle_45_linear_gradient_avoids_compression_and_matrix_in_shading() {
    let doc = document(
        json!({
            "r": {"id":"r","kind":"rectangle","width":200.,"height":100.,
                  "fills":[{"kind":"linear","color":"#000000","angle":45.,
                            "stops":[{"offset":0.,"color":"#ff0000"},{"offset":1.,"color":"#0000ff"}]}]}
        }),
        &["r"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 200., 100., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Coords [0 0 1 1]"), "{text}");
    assert!(!text.contains("/Coords [0.25 0.25 0.75 0.75]"), "{text}");
    assert!(
        !text.contains("/Matrix ["),
        "ISO 32000-1 forbids /Matrix on /Shading"
    );
    let content = content_stream(&pdf);
    assert!(
        content.contains("200 0 0 100 0 0 cm\n/Sh0 sh\n"),
        "{content}"
    );
}

#[test]
fn vector_pdf_hard_stop_stitches_two_constant_sides_3911() {
    fn source(kind: &str, stops: serde_json::Value) -> Document {
        document(
            json!({"r": {"id":"r","kind":"rectangle","width":40.,"height":8.,
                   "fills":[{"kind":kind,"color":"#000000","angle":0.,"stops":stops}]}}),
            &["r"],
        )
    }
    let stops = json!([
      {"offset":0.,"color":"#000000"}, {"offset":0.5,"color":"#000000"},
      {"offset":0.5,"color":"#ffffff"}, {"offset":1.,"color":"#ffffff"}
    ]);
    for (kind, shading) in [("linear", "/ShadingType 2"), ("radial", "/ShadingType 3")] {
        for input in [
            stops.clone(),
            json!([stops[1].clone(), stops[2].clone()]),
            json!([
                stops[1].clone(),
                stops[3].clone(),
                stops[0].clone(),
                stops[2].clone()
            ]),
        ] {
            let bytes = encode_pdf_vector(&source(kind, input), "p", 40., 8., None).unwrap();
            assert_xref_offsets(&bytes);
            let pdf = String::from_utf8_lossy(&bytes);
            assert!(
                pdf.contains(shading) && pdf.contains("/Bounds [0.5]"),
                "{pdf}"
            );
            assert!(pdf.contains("/C0 [0 0 0] /C1 [0 0 0]"), "{pdf}");
            assert!(pdf.contains("/C0 [1 1 1] /C1 [1 1 1]"), "{pdf}");
            assert!(!pdf.contains("/Subtype /Image"), "{pdf}");
        }
    }
    let three = source(
        "linear",
        json!([
            {"offset":0.3,"color":"#000000"}, {"offset":0.3,"color":"#ff0000"},
            {"offset":0.7,"color":"#ff0000"}, {"offset":0.7,"color":"#ffffff"}
        ]),
    );
    let pdf = encode_pdf_vector(&three, "p", 40., 8., None).unwrap();
    let pdf = String::from_utf8_lossy(&pdf);
    assert!(pdf.contains("/Bounds [0.3 0.7]"), "{pdf}");
    let endpoint = source(
        "linear",
        json!([
          {"offset":0.,"color":"#000000"}, {"offset":0.,"color":"#ffffff"},
          {"offset":1.,"color":"#ffffff"}
        ]),
    );
    // Offset 0/1 is outside this repair: keep the existing admitted path.
    assert!(encode_pdf_vector(&endpoint, "p", 40., 8., None).is_ok());

    // The existing opacity route still owns a varying-alpha step, even
    // where the old single-offset solid fallback used to short-circuit it.
    let fade = source(
        "linear",
        json!([
            {"offset":0.5,"color":"color(srgb 1 0 0 / 0.25)"},
            {"offset":0.5,"color":"color(srgb 1 0 0 / 0.75)"}
        ]),
    );
    let pdf = encode_pdf_vector(&fade, "p", 40., 8., None).unwrap();
    let pdf = String::from_utf8_lossy(&pdf);
    assert!(pdf.contains("/SMask << /S /Luminosity"), "{pdf}");
    assert!(pdf.contains("/Bounds [0.5]"), "{pdf}");
}

#[test]
fn vector_pdf_zero_offset_explicit_rgb_keeps_terminal_alpha_4087() {
    for transform in [
        json!([0.5, 0., 0., 1., 0.25, 0.]),
        json!([-0.5, 0., 0., 1., 0.75, 0.]),
    ] {
        for (color, alpha) in [
            ("color(srgb 0 0 0 / 0.25)", Some("0.25")),
            ("color(srgb 1 0 0 / 0)", Some("0")),
            ("color(srgb 1 0 0 / 1)", None),
        ] {
            let doc = document(
                json!({"r": {"id":"r","kind":"rectangle","width":40.,"height":16.,
                "fills":[{"kind":"linear","color":"#000000","colorInterpolation":"rgb",
                          "transform":transform,"stops":[
                              {"offset":0.,"color":"#000000"},
                              {"offset":0.,"color":color}
                          ]}]}}),
                &["r"],
            );
            let bytes = encode_pdf_vector(&doc, "p", 40., 16., None).unwrap();
            assert_xref_offsets(&bytes);
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains("/ShadingType"), "{text}");
            assert!(!text.contains("/Subtype /Image"), "{text}");
            match alpha {
                Some(value) => assert!(text.contains(&format!("/ca {value}")), "{text}"),
                None => assert!(!text.contains("/ca "), "{text}"),
            }
        }
    }
}

#[test]
fn vector_pdf_single_sided_coincident_endpoint_3916() {
    for stops in [
        json!([{"offset":0.,"color":"#000000"},{"offset":0.,"color":"#ff0000"},{"offset":1.,"color":"#ff0000"}]),
        json!([{"offset":0.,"color":"#000000"},{"offset":1.,"color":"#000000"},{"offset":1.,"color":"#ff0000"}]),
    ] {
        let source = document(
            json!({
                "r": {"id":"r","kind":"rectangle","width":40.,"height":16.,
                    "fills":[{"kind":"linear","color":"#000000","transform":[0.5,0.,0.,1.,0.25,0.],"stops":stops}]}
            }),
            &["r"],
        );
        let data = encode_pdf_vector(&source, "p", 40., 16., None).unwrap();
        assert_xref_offsets(&data);
        let text = String::from_utf8_lossy(&data);
        assert!(text.contains("/ShadingType 2"));
        assert!(text.contains("/Domain [-1 2]"));
        assert!(!text.contains("/Subtype /Image"));
    }
}

#[test]
fn vector_pdf_ordinary_axial_endpoint_padding_3916() {
    let make = |transform: serde_json::Value, stops: serde_json::Value, explicit| {
        document(
            json!({
                "r": {"id":"r","kind":"rectangle","width":40.,"height":16.,"opacity":0.5,
                    "fills":[{"kind":"linear","color":"#000000","transform":transform,
                              "colorInterpolation":explicit,"stops":stops}]}
            }),
            &["r"],
        )
    };
    let both = json!([
        {"offset":0.,"color":"#000000"},{"offset":0.,"color":"#ff0000"},
        {"offset":0.5,"color":"#ff0000"},{"offset":0.5,"color":"#000000"},
        {"offset":1.,"color":"#000000"},{"offset":1.,"color":"#ffffff"}
    ]);
    let default_interpolation = serde_json::Value::Null;
    for matrix in [
        json!([0.5, 0., 0., 1., 0.25, 0.]),
        json!([-0.5, 0.15, 0.1, 1., 0.7, 0.]),
    ] {
        let data = encode_pdf_vector(
            &make(matrix.clone(), both.clone(), default_interpolation.clone()),
            "p",
            40.,
            16.,
            None,
        )
        .unwrap();
        assert_xref_offsets(&data);
        let text = String::from_utf8_lossy(&data);
        assert!(text.contains("/Coords [-1 0 2 0] /Domain [-1 2]"), "{text}");
        assert!(text.contains("/Bounds [0 0.5 1]"), "{text}");
        assert!(text.contains("/ca 0.5"), "{text}");
        assert!(
            !text.contains("/SMask") && !text.contains("/Subtype /Image"),
            "{text}"
        );
        let explicit = encode_pdf_vector(
            &make(matrix, both.clone(), json!("rgb")),
            "p",
            40.,
            16.,
            None,
        )
        .unwrap();
        let explicit = String::from_utf8_lossy(&explicit);
        assert!(!explicit.contains("/Domain [-1 2]"), "{explicit}");
        assert!(explicit.contains("/SMask << /S /Luminosity"), "{explicit}");
    }
    for stops in [
        json!([{"offset":0.,"color":"#000000"},{"offset":1.,"color":"#ffffff"}]),
        json!([{"offset":0.,"color":"#ff0000"},{"offset":0.,"color":"#ff0000"}]),
    ] {
        let data = encode_pdf_vector(
            &make(
                json!([0.5, 0., 0., 1., 0.25, 0.]),
                stops,
                default_interpolation.clone(),
            ),
            "p",
            40.,
            16.,
            None,
        )
        .unwrap();
        assert!(!String::from_utf8_lossy(&data).contains("/Domain [-1 2]"));
    }
}

#[test]
fn varying_alpha_srgb_gradient_uses_smask_and_mixed_premultiplied_fails_closed() {
    let fade = document(
        json!({
            "r": {"id":"r","kind":"rectangle","width":100.,"height":50.,
                  "fills":[{"kind":"linear","color":"#000000","angle":0.,
                            "stops":[
                                {"offset":0.,"color":"#ff0000"},
                                {"offset":1.,"color":"color(srgb 0 0 1 / 0)"}
                            ]}]}
        }),
        &["r"],
    );
    let pdf = encode_pdf_vector(&fade, "p", 100., 50., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/SMask << /S /Luminosity"), "{text}");
    // Zero-alpha endpoint must retain red color instead of darkening to black [0 0 0].
    assert!(text.contains("/C0 [1 0 0] /C1 [1 0 0]"), "{text}");
    assert!(!text.contains("/C1 [0 0 0]"), "{text}");

    let mixed = document(
        json!({
            "r": {"id":"r","kind":"rectangle","width":100.,"height":50.,
                  "fills":[{"kind":"linear","color":"#000000","angle":0.,
                            "stops":[
                                {"offset":0.,"color":"#ff0000"},
                                {"offset":1.,"color":"color(srgb 0 0 1 / 0.5)"}
                            ]}]}
        }),
        &["r"],
    );
    let err = encode_pdf_vector(&mixed, "p", 100., 50., None).unwrap_err();
    assert!(
        err.contains("premultiplied") || err.contains("raster PDF"),
        "{err}"
    );
}

#[test]
fn opacity_and_blend_state_do_not_leak_and_emit_iso_blend_modes() {
    let doc = document(
        json!({
            "frame": {
                "id":"frame","kind":"frame","width":100.,"height":100.,
                "fills":[{"kind":"solid","color":"#ff0000","opacity":0.25}],
                "children":["child"]
            },
            "child": {
                "id":"child","kind":"rectangle","width":50.,"height":50.,
                "fills":[{"kind":"solid","color":"#0000ff"}]
            },
            "b1": {
                "id":"b1","kind":"rectangle","width":40.,"height":40.,"blend":"multiply",
                "fills":[{"kind":"solid","color":"#00ff00","blend":"screen"}]
            },
            "b2": {
                "id":"b2","kind":"rectangle","width":40.,"height":40.,"blend":"color-dodge",
                "fills":[{"kind":"solid","color":"#ff00ff"}]
            }
        }),
        &["frame", "b1", "b2"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 120., 120., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    let content = content_stream(&pdf);
    // Frame's /GS0 (/ca 0.25) must be closed by Q before child's opaque blue fill.
    let gs_at = content.find("/GS0 gs").expect(&content);
    let close_at = content[gs_at..].find("Q\n").expect(&content) + gs_at;
    let blue_at = content.find("0 0 1 rg").expect(&content);
    assert!(
        blue_at > close_at,
        "parent fill /ca leaked to child:\n{content}"
    );
    // ISO 32000-1 PascalCase blend names + page transparency group + dual node/fill blend.
    assert!(text.contains("/BM /Multiply"), "{text}");
    assert!(text.contains("/BM /Screen"), "{text}");
    assert!(text.contains("/BM /ColorDodge"), "{text}");
    assert!(
        !text.contains("/BM /multiply") && !text.contains("/BM /color-dodge"),
        "{text}"
    );
    assert!(text.contains("/Group << /S /Transparency"), "{text}");
    assert_eq!(content.matches('q').count(), content.matches('Q').count());

    let unsupported = document(
        json!({
            "u": {"id":"u","kind":"rectangle","width":20.,"height":20.,"blend":"linear-burn",
                  "fills":[{"kind":"solid","color":"#ff0000"}]}
        }),
        &["u"],
    );
    assert!(encode_pdf_vector(&unsupported, "p", 40., 40., None).is_err());
}

/// Minimal uniform Adobe APP14 CMYK JPEG (4×2) with an optional EXIF
/// Orientation tag. Raw samples are the inverted values Adobe stores:
/// `[255, 0, 0, 255]` is red ink (C=0, M=255, Y=255, K=0).
fn adobe_cmyk_jpeg(channels: [u8; 4], orientation: u16) -> Vec<u8> {
    #[rustfmt::skip]
    let exif: [u8; 32] = [
        b'E', b'x', b'i', b'f', 0, 0, // header
        b'I', b'I', 0x2a, 0x00, 8, 0, 0, 0, // TIFF header, IFD0 at offset 8
        1, 0, // 1 entry
        0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation as u8, 0, 0, 0,
        0, 0, 0, 0, // next IFD = 0
    ];
    let mut jpg = vec![0xFF, 0xD8];
    jpg.extend_from_slice(&[0xFF, 0xE1]);
    jpg.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    jpg.extend_from_slice(&exif);
    // APP14 "Adobe", transform=0 (CMYK).
    jpg.extend_from_slice(&[
        0xFF, 0xEE, 0x00, 0x0E, b'A', b'd', b'o', b'b', b'e', 0, 100, 0, 0, 0, 0, 0,
    ]);
    jpg.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x43, 0x00, 8]);
    jpg.extend(std::iter::repeat_n(1u8, 63));
    // SOF0: 8-bit, height=2, width=4, 4 components.
    jpg.extend_from_slice(&[
        0xFF, 0xC0, 0x00, 20, 8, 0, 2, 0, 4, 4, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 4, 0x11, 0,
    ]);
    let dc_bits = [0u8, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    let dc_vals = [0u8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    jpg.extend_from_slice(&[0xFF, 0xC4, 0x00, 31, 0x00]);
    jpg.extend_from_slice(&dc_bits);
    jpg.extend_from_slice(&dc_vals);
    let ac_bits = [1u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    jpg.extend_from_slice(&[0xFF, 0xC4, 0x00, 20, 0x10]);
    jpg.extend_from_slice(&ac_bits);
    jpg.push(0x00);
    jpg.extend_from_slice(&[0xFF, 0xDA, 0x00, 14, 4, 1, 0, 2, 0, 3, 0, 4, 0, 0, 63, 0]);
    const DC_CODES: [(u16, u8); 9] = [
        (0b00, 2),
        (0b010, 3),
        (0b011, 3),
        (0b100, 3),
        (0b101, 3),
        (0b110, 3),
        (0b1110, 4),
        (0b11110, 5),
        (0b111110, 6),
    ];
    let mut bit_buf = 0u32;
    let mut bit_len = 0u8;
    for ch in channels {
        let diff = i32::from(ch) - 128;
        let abs = diff.unsigned_abs();
        let cat = if abs == 0 {
            0
        } else {
            (32 - abs.leading_zeros()) as usize
        };
        let (code, clen) = DC_CODES[cat];
        bit_buf = (bit_buf << clen) | u32::from(code);
        bit_len += clen;
        if cat > 0 {
            let bits = if diff >= 0 {
                diff as u16
            } else {
                (((1i32 << cat) - 1) + diff) as u16
            };
            bit_buf = (bit_buf << cat) | u32::from(bits);
            bit_len += cat as u8;
        }
        bit_buf <<= 1; // AC EOB
        bit_len += 1;
        while bit_len >= 8 {
            bit_len -= 8;
            let byte = ((bit_buf >> bit_len) & 0xFF) as u8;
            jpg.push(byte);
            if byte == 0xFF {
                jpg.push(0x00);
            }
        }
    }
    if bit_len > 0 {
        let pad = 8 - bit_len;
        let byte = (((bit_buf << pad) | u32::from((1u16 << pad) - 1)) & 0xFF) as u8;
        jpg.push(byte);
        if byte == 0xFF {
            jpg.push(0x00);
        }
    }
    jpg.extend_from_slice(&[0xFF, 0xD9]);
    jpg
}

#[test]
fn oriented_jpeg_normalizes_pixels_and_adobe_cmyk_jpeg_emits_inverted_decode() {
    use base64::Engine as _;
    // Encode a 40x20 JPEG (left half red, right half blue) and splice an APP1 EXIF Orientation=6 tag.
    let mut rgb = vec![0u8; 40 * 20 * 3];
    for y in 0..20 {
        for x in 0..40 {
            let i = (y * 40 + x) * 3;
            if x < 20 {
                rgb[i] = 255;
            } else {
                rgb[i + 2] = 255;
            }
        }
    }
    let mut base_jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut base_jpeg, 95)
        .encode(&rgb, 40, 20, image::ExtendedColorType::Rgb8)
        .unwrap();
    // Minimal little-endian EXIF with 1 IFD entry: tag 0x0112 (Orientation), type 3 (SHORT), count 1, value 6.
    let exif: [u8; 32] = [
        b'E', b'x', b'i', b'f', 0, 0, // header
        b'I', b'I', 0x2a, 0x00, 8, 0, 0, 0, // TIFF header, IFD0 at offset 8
        1, 0, // 1 entry
        0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, // Orientation = 6
        0, 0, 0, 0, // next IFD = 0
    ];
    let mut oriented = Vec::new();
    oriented.extend_from_slice(&base_jpeg[..2]); // SOI
    oriented.extend_from_slice(&[0xFF, 0xE1]);
    oriented.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    oriented.extend_from_slice(&exif);
    oriented.extend_from_slice(&base_jpeg[2..]);

    let info = jpeg_header_info(&oriented).unwrap();
    assert_eq!((info.width, info.height, info.components), (40, 20, 3));
    assert_eq!(info.orientation, image::metadata::Orientation::Rotate90);

    let uri = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&oriented)
    );
    let doc = document(
        json!({
            "img": {"id":"img","kind":"rectangle","width":20.,"height":40.,
                    "fills":[{"kind":"image","color":"#000000","fit":"stretch","image":uri}]}
        }),
        &["img"],
    );
    let pdf = encode_pdf_vector(&doc, "p", 40., 40., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    // Orientation=6 swaps 40x20 -> 20x40 and decodes via FlateDecode instead of raw rotated DCTDecode.
    assert!(text.contains("/Width 20 /Height 40"), "{text}");
    assert!(text.contains("/Filter /FlateDecode"), "{text}");
    assert!(!text.contains("/Filter /DCTDecode"), "{text}");

    // Real 4-component Adobe APP14 CMYK JPEG: inverted ink samples decode
    // through the same pixel decoder as oriented JPEGs, so the PDF uses the
    // ICCBased sRGB image strategy instead of reader-specific DeviceCMYK.
    let cmyk_jpeg = adobe_cmyk_jpeg([255, 0, 0, 255], 1);
    let cmyk_info = jpeg_header_info(&cmyk_jpeg).unwrap();
    assert_eq!(
        (cmyk_info.width, cmyk_info.height, cmyk_info.components),
        (4, 2, 4)
    );
    assert_eq!(
        cmyk_info.orientation,
        image::metadata::Orientation::NoTransforms
    );
    let decoded = decode_image_srgb(&cmyk_jpeg).unwrap();
    assert_eq!(decoded.dimensions(), (4, 2));
    assert!(
        decoded
            .pixels()
            .all(|p| p.0[0] > 240 && p.0[1] < 10 && p.0[2] < 10 && p.0[3] == 255),
        "Adobe CMYK inversion must decode red ink, got {:?}",
        decoded.get_pixel(0, 0)
    );
    let cmyk_uri = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&cmyk_jpeg)
    );
    let cmyk_doc = document(
        json!({
            "img": {"id":"img","kind":"rectangle","width":40.,"height":20.,
                    "fills":[{"kind":"image","color":"#000000","fit":"stretch","image":cmyk_uri}]}
        }),
        &["img"],
    );
    let cmyk_pdf = encode_pdf_vector(&cmyk_doc, "p", 40., 40., None).unwrap();
    assert_xref_offsets(&cmyk_pdf);
    let cmyk_text = String::from_utf8_lossy(&cmyk_pdf);
    assert!(cmyk_text.contains("/ICCBased"), "{cmyk_text}");
    assert!(cmyk_text.contains("/Filter /FlateDecode"), "{cmyk_text}");
    assert!(
        !cmyk_text.contains("/ColorSpace /DeviceCMYK"),
        "{cmyk_text}"
    );
    assert!(
        !cmyk_text.contains("/Decode [1 0 1 0 1 0 1 0]"),
        "{cmyk_text}"
    );
    assert!(!cmyk_text.contains("/Filter /DCTDecode"), "{cmyk_text}");
}

#[test]
fn cmyk_jpeg_keeps_one_color_strategy_across_exif_orientations_3326() {
    use base64::Engine as _;
    let encode = |jpeg: &[u8], width: f64, height: f64| {
        let uri = format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(jpeg)
        );
        let doc = document(
            json!({
                "img": {"id":"img","kind":"rectangle","width":width,"height":height,
                        "fills":[{"kind":"image","color":"#000000","fit":"stretch","image":uri}]}
            }),
            &["img"],
        );
        encode_pdf_vector(&doc, "p", 40., 40., None).unwrap()
    };
    let mut reference: Option<Vec<u8>> = None;
    for orientation in 1_u16..=8 {
        let jpeg = adobe_cmyk_jpeg([255, 0, 0, 255], orientation);
        let info = jpeg_header_info(&jpeg).unwrap();
        assert_eq!(info.components, 4);
        let decoded = decode_image_srgb(&jpeg).unwrap();
        let (width, height) = decoded.dimensions();
        let expected = if orientation >= 5 { (2, 4) } else { (4, 2) };
        assert_eq!((width, height), expected, "orientation {orientation}");
        assert!(
            decoded
                .pixels()
                .all(|p| p.0[0] > 240 && p.0[1] < 10 && p.0[2] < 10 && p.0[3] == 255),
            "orientation {orientation} shifted the CMYK sample {:?}",
            decoded.get_pixel(0, 0)
        );
        let pdf = encode(&jpeg, f64::from(width), f64::from(height));
        assert_xref_offsets(&pdf);
        let text = String::from_utf8_lossy(&pdf);
        assert!(
            text.contains("/ICCBased"),
            "orientation {orientation}: {text}"
        );
        assert!(
            text.contains("/Filter /FlateDecode"),
            "orientation {orientation}: {text}"
        );
        assert!(
            !text.contains("/ColorSpace /DeviceCMYK"),
            "orientation {orientation}: {text}"
        );
        assert!(
            !text.contains("/Filter /DCTDecode"),
            "orientation {orientation}: {text}"
        );
        assert!(
            !text.contains("/Decode [1 0 1 0 1 0 1 0]"),
            "orientation {orientation}: {text}"
        );
        if orientation <= 4 {
            // Same pixel size and uniform samples: only the EXIF direction
            // changed, so the generated PDF must match byte for byte.
            match &reference {
                Some(first) => {
                    assert_eq!(&pdf, first, "orientation {orientation} changed PDF bytes")
                }
                None => reference = Some(pdf),
            }
        }
    }
}

#[test]
fn extgstate_emits_iso_pascal_case_blend_modes_never_lowercase_normal_2771() {
    let doc = document(
        json!({
            "opaque": {
                "id": "opaque", "kind": "rectangle", "width": 60., "height": 50.,
                "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            },
            "translucent": {
                "id": "translucent", "kind": "rectangle", "width": 60., "height": 50.,
                "transform": [1., 0., 0., 1., 40., 30.],
                "opacity": 0.55,
                "blend": "normal",
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            },
            "multiplied": {
                "id": "multiplied", "kind": "rectangle", "width": 20., "height": 20.,
                "transform": [1., 0., 0., 1., 10., 70.],
                "blend": "multiply",
                "fills": [{"kind": "solid", "color": "#00aa00"}]
            },
            "hardlight": {
                "id": "hardlight", "kind": "rectangle", "width": 20., "height": 20.,
                "transform": [1., 0., 0., 1., 35., 70.],
                "blend": "hard-light",
                "fills": [{"kind": "solid", "color": "#aa00aa", "opacity": 0.8}]
            },
            "colordodge": {
                "id": "colordodge", "kind": "rectangle", "width": 20., "height": 20.,
                "transform": [1., 0., 0., 1., 60., 70.],
                "blend": "color-dodge",
                "fills": [{"kind": "solid", "color": "#00aaaa"}]
            }
        }),
        &[
            "opaque",
            "translucent",
            "multiplied",
            "hardlight",
            "colordodge",
        ],
    );
    let pdf = encode_pdf_vector(&doc, "p", 139., 110., None).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/MediaBox [0 0 139 110]"), "{text}");
    assert!(text.contains("/ca 0.55 /CA 0.55 /BM /Normal"), "{text}");
    assert!(text.contains("/BM /Multiply"), "{text}");
    assert!(text.contains("/BM /HardLight"), "{text}");
    assert!(text.contains("/BM /ColorDodge"), "{text}");
    assert!(
        !text.contains("/BM /normal"),
        "must never emit lowercase /BM /normal"
    );
    assert!(
        !text.contains("/BM /multiply"),
        "must never emit lowercase /BM /multiply"
    );
    assert!(
        !text.contains("/BM /hard-light"),
        "must never emit kebab-case /BM /hard-light"
    );
    assert!(
        !text.contains("/BM /color-dodge"),
        "must never emit kebab-case /BM /color-dodge"
    );
}

#[test]
fn explicit_rgb_right_pad_keeps_interior_and_exterior_even_when_all_stops_are_at_one() {
    for last in [
        "#ff0000",
        "color(srgb 0 0 0 / 0.25)",
        "color(srgb 1 0 0 / 0)",
    ] {
        let source = document(
            json!({"r": {"id":"r", "kind":"rectangle", "width":40., "height":16.,
                "fills":[{"kind":"linear","color":"#000000", "colorInterpolation":"rgb",
                    "transform":[0.5,0.,0.,1.,0.25,0.],
                    "stops":[{"offset":1., "color":"#000000"}, {"offset":1., "color":last}]}]}}),
            &["r"],
        );
        let bytes = encode_pdf_vector(&source, "p", 40., 16., None).unwrap();
        assert_xref_offsets(&bytes);
        let pdf = String::from_utf8_lossy(&bytes);
        assert_eq!(pdf.matches("/Coords [0 0 2 0] /Domain [0 2]").count(), 2);
        assert_eq!(pdf.matches("/Bounds [1]").count(), 2);
        assert!(!pdf.contains("/Subtype /Image"));
    }
}

#[test]
fn aliased_cjk_glyph_keeps_each_authored_scalar() {
    // Noto Sans SC has a single glyph for CJK Unified Ideograph U+6587 and Kangxi Radical U+2F42.
    // The CMap chooses the radical; only the unified ideograph needs a span.
    for text in ["文⽂", "⽂文", "A文 B⽂ C文"] {
        let pdf = export_text(text_node(text, json!({})));
        let content = content_stream(&pdf);
        assert_eq!(
            content
                .matches("/Span << /ActualText <FEFF6587> >> BDC")
                .count(),
            text.matches('文').count()
        );
        assert_eq!(content.matches("EMC\n").count(), text.matches('文').count());
        assert!(!content.contains("/ActualText <FEFF2F42>"));
    }
    let pdf = export_text(text_node("Plain Latin text", json!({})));
    assert!(!content_stream(&pdf).contains("/ActualText"));
}

#[test]
fn pdf_export_reflects_leading_trim_hanging_punctuation_and_hanging_list() {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();

    // Negative control: default vs explicit standard/false produces identical PDF bytes.
    let plain_n = text_node("“Hello”", json!({}));
    let false_n = text_node(
        "“Hello”",
        json!({"textStyle": {"leadingTrim": "standard", "hangingPunctuation": false, "hangingList": false}}),
    );
    assert_eq!(export_text(plain_n.clone()), export_text(false_n));

    // leadingTrim: cap-height + hangingPunctuation shift PDF Tm X/Y to exact layout glyph coords.
    let trimmed_n = text_node(
        "“Hello”",
        json!({"textStyle": {"leadingTrim": "cap-height", "hangingPunctuation": true}}),
    );
    let plain_node: Node = serde_json::from_value(plain_n.clone()).unwrap();
    let trimmed_node: Node = serde_json::from_value(trimmed_n.clone()).unwrap();
    let plain_layout = fonts
        .node_layout(&plain_node, Some(plain_node.width))
        .unwrap();
    let trimmed_layout = fonts
        .node_layout(&trimmed_node, Some(trimmed_node.width))
        .unwrap();
    assert!(trimmed_layout.glyphs[0].y < plain_layout.glyphs[0].y - 0.5);
    assert!(trimmed_layout.glyphs[0].x < -1.0);
    let trimmed_pdf = export_text(trimmed_n);
    assert_xref_offsets(&trimmed_pdf);
    let trimmed_stream = content_stream(&trimmed_pdf);
    let expected_tm = format!(
        "1 0 0 -1 {} {} Tm",
        num(trimmed_layout.glyphs[0].x + trimmed_layout.glyphs[0].ink_offset.x).unwrap(),
        num(trimmed_layout.glyphs[0].y + trimmed_layout.glyphs[0].ink_offset.y).unwrap()
    );
    assert!(
        trimmed_stream.contains(&expected_tm),
        "expected {expected_tm} in PDF stream:\n{trimmed_stream}"
    );

    // hangingList emits negative-X list marker Tm and flush x=0 first body glyph Tm.
    let list_n = text_node(
        "Item",
        json!({"textStyle": {"list": "bullet", "hangingList": true}}),
    );
    let list_node: Node = serde_json::from_value(list_n.clone()).unwrap();
    let list_layout = fonts
        .node_layout(&list_node, Some(list_node.width))
        .unwrap();
    assert!(list_layout.list_markers[0].x < -1.0);
    assert!(list_layout.glyphs[0].x.abs() < 1e-6);
    let mut list_engine = Engine::new();
    list_engine.load_font(&kernel_font_bytes()).unwrap();
    let list_doc = json!({
        "schemaVersion": 33,
        "id": "d",
        "name": "pdf list",
        "pages": [{"id": "p", "name": "page", "children": ["t"], "background": "#ffffff"}],
        "nodes": {"t": list_n}
    });
    list_engine.load_document(&list_doc.to_string()).unwrap();
    let list_opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 500, "height": 120, "transparent": true,
        "view": {"x": 0., "y": 0., "zoom": 1.}
    }))
    .unwrap();
    let list_pdf = list_engine.export_pdf_vector(&list_opts).unwrap();
    assert_xref_offsets(&list_pdf);
    let list_stream = content_stream(&list_pdf);
    let marker_glyph = &list_layout.list_marker_glyphs[0];
    let marker_tm = format!(
        "1 0 0 -1 {} {} Tm",
        num(marker_glyph.x + marker_glyph.ink_offset.x).unwrap(),
        num(marker_glyph.y + marker_glyph.ink_offset.y).unwrap()
    );
    assert!(
        list_stream.contains(&marker_tm),
        "expected hanging marker {marker_tm} in PDF stream:\n{list_stream}"
    );
}

#[test]
fn pdf_respects_sketch_include_fill_in_exports_false_for_page_and_book() {
    let mut doc = document(
        json!({
            "frame": {
                "id": "frame", "name": "Artboard", "kind": "frame",
                "width": 100., "height": 80., "transform": [1., 0., 0., 1., 0., 0.],
                "clip": true, "children": ["shape"],
                "fills": [{"id": "fill", "kind": "solid", "color": "#ff0000", "opacity": 1.}]
            },
            "shape": {
                "id": "shape", "name": "Ink", "kind": "rectangle",
                "width": 20., "height": 20., "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"id": "ink", "kind": "solid", "color": "#0000ff", "opacity": 1.}]
            }
        }),
        &["frame"],
    );
    doc.schema_version = 10;
    doc.design_system = Some(crate::design_system::DesignSystem {
        sketch_containers: BTreeMap::from([(
            "nodeMetadata".into(),
            json!({"frame": {"bindings": {"sketchOmitFrameFillInExport": "true"}}}),
        )]),
        ..Default::default()
    });
    let page_pdf = encode_pdf_vector(&doc, "p", 100., 80., None).unwrap();
    let page_content = content_stream(&page_pdf);
    assert!(!page_content.contains("1 0 0 rg"), "{page_content}");
    assert!(page_content.contains("0 0 1 rg"), "{page_content}");

    let book_doc = json!({
        "schemaVersion": 10, "id": "d", "name": "book",
        "designSystem": {
            "collections": {}, "variables": {}, "activeModes": {}, "styles": {}, "libraries": {},
            "sketchContainers": {"nodeMetadata": {"frame": {"bindings": {"sketchOmitFrameFillInExport": "true"}}}}
        },
        "pages": [{"id": "p", "name": "page", "children": ["frame"], "background": "#ffffff"}],
        "nodes": {
            "frame": {
                "id": "frame", "name": "Artboard", "kind": "frame",
                "width": 100., "height": 80., "transform": [1., 0., 0., 1., 0., 0.],
                "clip": true, "children": ["shape"],
                "fills": [{"id": "fill", "kind": "solid", "color": "#ff0000", "opacity": 1.}]
            },
            "shape": {
                "id": "shape", "name": "Ink", "kind": "rectangle",
                "width": 20., "height": 20., "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"id": "ink", "kind": "solid", "color": "#0000ff", "opacity": 1.}]
            }
        }
    });
    let mut engine = Engine::new();
    engine.load_document(&book_doc.to_string()).unwrap();
    let book = engine
        .export_pdf_vector_pages(&[PdfBookPageSpec {
            page_id: "p".into(),
            node_ids: vec!["frame".into()],
            origin_x: 0.,
            origin_y: 0.,
            width: 100.,
            height: 80.,
            background: None,
            raster_png_data_uri: None,
            world_to_page: None,
            ..Default::default()
        }])
        .unwrap();
    let book_content = content_stream(&book);
    assert!(!book_content.contains("1 0 0 rg"), "{book_content}");
    assert!(book_content.contains("0 0 1 rg"), "{book_content}");
}

#[test]
fn r5_4574_pdf_export_fill_rule_isolation_sibling_strokes_and_p3_image() {
    // 1. vector_geometry nonzero fill_rule emits `f` instead of `f*`.
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    let doc = json!({
        "schemaVersion": 40,
        "id": "r5-4574",
        "name": "r5-4574",
        "pages": [{"id": "p", "name": "page", "children": ["vec_nz", "grp_iso", "grp_pt"], "background": "#ffffff"}],
        "nodes": {
            "vec_nz": {
                "id": "vec_nz", "name": "nonzero", "kind": "vector",
                "width": 100, "height": 100, "transform": [1,0,0,1,0,0],
                "opacity": 1, "blend": "normal", "visible": true, "locked": false,
                "clip": false, "mask": false, "radii": [0,0,0,0], "children": [],
                "fills": [{"id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1, "blend": "normal", "visible": true, "angle": 0, "stops": []}],
                "strokes": [], "effects": [],
                "vectorGeometry": {
                    "fillRule": "nonzero",
                    "fill": [
                        {"move": [0, 0]}, {"line": [80, 0]}, {"line": [80, 80]}, {"line": [0, 80]}, "close",
                        {"move": [20, 20]}, {"line": [60, 20]}, {"line": [60, 60]}, {"line": [20, 60]}, "close"
                    ]
                }
            },
            "grp_iso": {
                "id": "grp_iso", "name": "isolated-normal", "kind": "group",
                "width": 100, "height": 100, "transform": [1,0,0,1,120,0],
                "opacity": 1, "blend": "normal", "visible": true, "locked": false,
                "clip": false, "mask": false, "radii": [0,0,0,0], "children": ["child_mul"],
                "fills": [], "strokes": [], "effects": []
            },
            "child_mul": {
                "id": "child_mul", "name": "mul", "kind": "rectangle",
                "width": 50, "height": 50, "transform": [1,0,0,1,0,0],
                "opacity": 1, "blend": "multiply", "visible": true, "locked": false,
                "clip": false, "mask": false, "radii": [0,0,0,0], "children": [],
                "fills": [{"id": "f2", "kind": "solid", "color": "#00ff00", "opacity": 1, "blend": "normal", "visible": true, "angle": 0, "stops": []}],
                "strokes": [], "effects": []
            },
            "grp_pt": {
                "id": "grp_pt", "name": "passthrough-half", "kind": "group",
                "width": 100, "height": 100, "transform": [1,0,0,1,240,0],
                "opacity": 0.5, "blend": "pass-through", "visible": true, "locked": false,
                "clip": false, "mask": false, "radii": [0,0,0,0], "children": ["pt_child"],
                "fills": [], "strokes": [], "effects": []
            },
            "pt_child": {
                "id": "pt_child", "name": "pt_c", "kind": "rectangle",
                "width": 50, "height": 50, "transform": [1,0,0,1,0,0],
                "opacity": 1, "blend": "normal", "visible": true, "locked": false,
                "clip": false, "mask": false, "radii": [0,0,0,0], "children": [],
                "fills": [{"id": "f3", "kind": "solid", "color": "#0000ff", "opacity": 1, "blend": "normal", "visible": true, "angle": 0, "stops": []}],
                "strokes": [], "effects": []
            }
        }
    });
    engine.load_document(&doc.to_string()).unwrap();
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 400, "height": 120, "transparent": true,
        "view": {"x": 0., "y": 0., "zoom": 1.}
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&opts).unwrap();
    assert_xref_offsets(&pdf);
    let pdf_str = String::from_utf8_lossy(&pdf);
    let stream = content_stream(&pdf);
    assert!(
        stream.contains("1 0 0 rg\n") && !stream.contains("f*\n"),
        "vector_geometry fillRule=nonzero must emit `f`, not `f*`:\n{stream}"
    );
    assert!(
        pdf_str.contains("/I true /K false"),
        "normal group with multiply child must emit isolated /I true transparency group"
    );
    assert!(
        pdf_str.contains("/I false /K false"),
        "pass-through group with opacity 0.5 must emit non-isolated /I false transparency group"
    );

    // 2. Sibling solid stroke alongside a perceptual gradient stroke is preserved.
    let mut stroke_engine = Engine::new();
    stroke_engine.load_font(&kernel_font_bytes()).unwrap();
    let solid_stroke = json!({
        "id": "s-solid", "width": 2, "align": "center", "cap": "butt", "join": "miter", "visible": true,
        "paint": {"id": "ps1", "kind": "solid", "color": "#112233", "opacity": 1, "blend": "normal", "visible": true, "angle": 0, "stops": []}
    });
    let grad_stroke = json!({
        "id": "s-grad", "width": 4, "align": "center", "cap": "butt", "join": "miter", "visible": true,
        "paint": {
            "id": "ps2", "kind": "linear", "color": "#ff0000", "opacity": 1, "blend": "normal", "visible": true, "angle": 0,
            "colorInterpolation": "oklab",
            "stops": [{"offset": 0, "color": "#ff0000"}, {"offset": 1, "color": "#0000ff"}]
        }
    });
    let stroke_box = json!({
        "id": "box", "name": "box", "kind": "rectangle",
        "width": 100, "height": 60, "transform": [1,0,0,1,10,10],
        "opacity": 1, "blend": "normal", "visible": true, "locked": false,
        "clip": false, "mask": false, "radii": [0,0,0,0], "children": [],
        "fills": [],
        "strokes": [solid_stroke, grad_stroke],
        "effects": []
    });
    let stroke_doc = json!({
        "schemaVersion": 40,
        "id": "r5-4574-strokes",
        "name": "r5-4574-strokes",
        "pages": [{"id": "p", "name": "page", "children": ["box"], "background": "#ffffff"}],
        "nodes": { "box": stroke_box }
    });
    stroke_engine
        .load_document(&stroke_doc.to_string())
        .unwrap();
    let stroke_pdf = stroke_engine.export_pdf_vector(&opts).unwrap();
    assert_xref_offsets(&stroke_pdf);
    let stroke_stream = content_stream(&stroke_pdf);
    assert!(
        stroke_stream.contains("2 w\n") && stroke_stream.contains("S\n"),
        "solid sibling stroke next to gradient border must not be dropped:\n{stroke_stream}"
    );
    assert!(
        stroke_stream.contains("Do\n"),
        "gradient border form must still be emitted alongside sibling stroke:\n{stroke_stream}"
    );
}

#[test]
fn issue_4680_multipage_pdf_book_subsets_truetype_font_with_tounicode_and_widths() {
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    let frame = |id: &str, x: f64, children: Vec<&str>| {
        json!({
            "id": id,
            "kind": "frame",
            "name": id,
            "width": 200.0,
            "height": 120.0,
            "transform": [1, 0, 0, 1, x, 0],
            "fills": [{"kind": "solid", "color": "#ffffff"}],
            "children": children
        })
    };
    let label = |id: &str, text: &str| {
        json!({
            "id": id,
            "kind": "text",
            "text": text,
            "fontSize": 16.0,
            "width": 180.0,
            "height": 28.0,
            "transform": [1, 0, 0, 1, 10, 20],
            "fills": [{"kind": "solid", "color": "#111111"}]
        })
    };
    let doc = json!({
        "schemaVersion": 20,
        "id": "pdf-book-4680",
        "name": "pdf-book-4680",
        "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["f1", "f2", "f3", "f4"]}],
        "nodes": {
            "f1": frame("f1", 0.0, vec!["t1"]),
            "f2": frame("f2", 240.0, vec!["t2"]),
            "f3": frame("f3", 480.0, vec![]),
            "f4": frame("f4", 720.0, vec![]),
            "t1": label("t1", "Scale Me"),
            "t2": label("t2", "Low Contrast")
        }
    });
    engine.load_document(&doc.to_string()).unwrap();
    let pages: Vec<crate::pdf_export::PdfBookPageSpec> =
        [("f1", 0.0), ("f2", 240.0), ("f3", 480.0), ("f4", 720.0)]
            .into_iter()
            .map(|(id, origin_x)| crate::pdf_export::PdfBookPageSpec {
                page_id: "p1".into(),
                node_ids: vec![id.into()],
                origin_x,
                origin_y: 0.0,
                width: 200.0,
                height: 120.0,
                background: Some("#ffffff".into()),
                raster_png_data_uri: None,
                world_to_page: None,
                ..Default::default()
            })
            .collect();
    let pdf = engine.export_pdf_vector_pages(&pages).unwrap();
    let pdf_again = engine.export_pdf_vector_pages(&pages).unwrap();
    assert_eq!(
        pdf, pdf_again,
        "subsetted PDF book output must be deterministic"
    );
    assert_xref_offsets(&pdf);
    assert!(
        pdf.len() < 100_000,
        "4-page 2-word NotoSansSC PDF must shrink from ~11.27 MB to < 100 KB, got {} bytes",
        pdf.len()
    );

    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Count 4"));
    assert!(text.contains("/FontFile2"));
    assert!(text.contains("+NotoSansSC"));

    // Decompress the embedded FontFile2 stream and verify it parses as a valid
    // TrueType font containing every glyph from BOTH page 1 and page 2.
    let font_ref_marker = "/FontFile2 ";
    let ref_pos = text.find(font_ref_marker).expect("FontFile2 ref");
    let obj_num: usize = text[ref_pos + font_ref_marker.len()..]
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let obj_header = format!("{obj_num} 0 obj\n");
    let obj_start = pdf
        .windows(obj_header.len())
        .position(|w| w == obj_header.as_bytes())
        .expect("font file obj");
    let stream_marker = b"stream\n";
    let stream_start = obj_start
        + pdf[obj_start..]
            .windows(stream_marker.len())
            .position(|w| w == stream_marker)
            .expect("font stream")
        + stream_marker.len();
    let endstream_marker = b"\nendstream";
    let stream_end = stream_start
        + pdf[stream_start..]
            .windows(endstream_marker.len())
            .position(|w| w == endstream_marker)
            .expect("font endstream");
    let font_raw = miniz_oxide::inflate::decompress_to_vec_zlib(&pdf[stream_start..stream_end])
        .expect("valid zlib FontFile2 stream");
    let subset_face = ttf_parser::Face::parse(&font_raw, 0).expect("valid subsetted TrueType font");
    let orig_bytes = kernel_font_bytes();
    let orig_face = ttf_parser::Face::parse(&orig_bytes, 0).unwrap();
    let widths = width_table(&pdf);
    for ch in "ScaleMeLowContrast".chars() {
        let gid = orig_face.glyph_index(ch).expect("orig glyph");
        assert!(
            widths.contains_key(&gid.0),
            "multi-page /W table must include gid {} for '{ch}'",
            gid.0
        );
        assert_eq!(
            subset_face.glyph_hor_advance(gid),
            orig_face.glyph_hor_advance(gid),
            "subset advance must match original for '{ch}'"
        );
        assert_eq!(
            subset_face.glyph_bounding_box(gid),
            orig_face.glyph_bounding_box(gid),
            "subset bbox must match original for '{ch}'"
        );
    }

    // Round-trip via pdf_import to confirm text remains selectable/extractable.
    let imported = crate::pdf_import::import_pdf(&pdf).expect("subsetted PDF imports cleanly");
    let extracted_text: String = imported
        .nodes
        .values()
        .filter(|n| n.kind == "text")
        .map(|n| n.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    assert!(
        extracted_text.contains("Scale Me") && extracted_text.contains("Low Contrast"),
        "ToUnicode CMap must preserve selectable/copyable text, got: {extracted_text:?}"
    );
}

#[test]
fn pdf_book_titles_add_bottom_band_and_comments_emit_text_annotations_6040() {
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    let doc = document(
        json!({
            "f": {
                "id": "f", "name": "Screen", "kind": "frame",
                "width": 120., "height": 80., "transform": [1., 0., 0., 1., 0., 0.],
                "clip": true, "children": [],
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            }
        }),
        &["f"],
    );
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let specs: Vec<PdfBookPageSpec> = serde_json::from_value(json!([{
        "pageId": "p", "nodeIds": ["f"], "width": 120., "height": 80.,
        "title": "Screen", "comments": [
            {"text": "Review note", "author": "Alice"},
            {"text": "第二条评论", "author": "Bob"}
        ]
    }]))
    .unwrap();
    let pdf = engine.export_pdf_vector_pages(&specs).unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/MediaBox [0 0 120 108]"), "{text:.500}");
    assert!(text.contains("/Subtype /Text"));
    assert!(text.contains("/Contents (Review note)"));
    assert!(text.contains("/T (Alice)"));
    assert!(text.contains("<FEFF7B2C4E8C67618BC48BBA>"));
    let stream = content_stream(&pdf);
    assert!(stream.matches("> Tj").count() >= 6, "{stream}");
}

#[test]
fn pdf_book_omits_graphic_fill_by_default_and_honors_explicit_include_6040() {
    let mut doc = document(
        json!({
            "g": {
                "id": "g", "name": "Graphic", "kind": "frame", "graphic": true,
                "width": 100., "height": 80., "transform": [1., 0., 0., 1., 0., 0.],
                "clip": true, "children": ["ink"],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            },
            "ink": {
                "id": "ink", "kind": "rectangle", "width": 20., "height": 20.,
                "transform": [1., 0., 0., 1., 10., 10.],
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            }
        }),
        &["g"],
    );
    doc.schema_version = 23;
    let omitted = encode_pdf_vector(&doc, "p", 100., 80., None).unwrap();
    let omitted_content = content_stream(&omitted);
    assert!(!omitted_content.contains("1 0 0 rg"), "{omitted_content}");
    assert!(omitted_content.contains("0 0 1 rg"), "{omitted_content}");

    doc.nodes
        .get_mut("g")
        .unwrap()
        .bindings
        .insert("sketchOmitFrameFillInExport".into(), "false".into());
    let included = encode_pdf_vector(&doc, "p", 100., 80., None).unwrap();
    let included_content = content_stream(&included);
    assert!(included_content.contains("1 0 0 rg"), "{included_content}");

    doc.nodes
        .get_mut("g")
        .unwrap()
        .bindings
        .insert("sketchOmitFrameFillInExport".into(), "true".into());
    let explicit_omit = encode_pdf_vector(&doc, "p", 100., 80., None).unwrap();
    assert!(!content_stream(&explicit_omit).contains("1 0 0 rg"));
}

#[test]
fn styled_text_runs_keep_link_annotations_5982() {
    for extra in [
        json!({"textRuns":[{"start":0,"end":10,"link":"https://styled-link.example.com","underline":true}]}),
        json!({"textRuns":[{"start":0,"end":10,"link":"https://styled-link.example.com","color":"#ff0000"}]}),
    ] {
        let pdf = export_text(text_node("StyledLink", extra));
        assert_xref_offsets(&pdf);
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.contains("/Subtype /Link"), "{text}");
        assert!(
            text.contains("/URI (https://styled-link.example.com)"),
            "{text}"
        );
    }
}

#[test]
fn translucent_frame_links_inherit_container_transform_5982() {
    let mut engine = Engine::new();
    engine.load_font(&kernel_font_bytes()).unwrap();
    let doc = json!({
        "schemaVersion": 4,
        "id": "translucent-links",
        "name": "translucent-links",
        "pages": [{"id": "p", "name": "page", "children": ["frame"], "background": "#ffffff"}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "name": "Frame",
                "width": 300., "height": 200.,
                "transform": [1., 0., 0., 1., 400., 300.],
                "opacity": 0.9, "clip": true,
                "fills": [{"kind": "solid", "color": "#3366cc"}],
                "children": ["link"]
            },
            "link": {
                "id": "link", "kind": "text", "text": "Visit", "fontSize": 20.,
                "width": 120., "height": 40.,
                "transform": [1., 0., 0., 1., 20., 20.],
                "fills": [{"kind": "solid", "color": "#112233"}],
                "textRuns": [{"start": 0, "end": 5, "link": "https://translucent.example.com"}]
            }
        }
    });
    engine.load_document(&doc.to_string()).unwrap();
    let pdf = engine
        .export_pdf_vector_pages(&[PdfBookPageSpec {
            page_id: "p".into(),
            node_ids: vec!["frame".into()],
            origin_x: 400.,
            origin_y: 300.,
            width: 300.,
            height: 200.,
            background: None,
            raster_png_data_uri: None,
            world_to_page: None,
            title: None,
            comments: Vec::new(),
        }])
        .unwrap();
    assert_xref_offsets(&pdf);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype /Link"), "{text}");
    assert!(
        text.contains("/URI (https://translucent.example.com)"),
        "{text}"
    );
    let rect = text
        .split("/Rect [")
        .nth(1)
        .and_then(|rest| rest.split(']').next())
        .expect("link rect");
    let values: Vec<f64> = rect
        .split_whitespace()
        .map(|value| value.parse().unwrap())
        .collect();
    assert_eq!(values.len(), 4);
    assert!(
        values[0] > 19. && values[0] < 25. && values[2] > values[0],
        "link rect must stay inside the local MediaBox: {values:?}"
    );
    assert!(
        values.iter().all(|v| *v >= 0. && *v <= 300.),
        "link rect must not drift off page: {values:?}"
    );
}

#[test]
fn utf16_cluster_slices_keep_cjk_and_surrogate_pairs_5982() {
    use super::text_source::utf16_slice;
    let text = "中文😀fi";
    assert_eq!(utf16_slice(text, 0, 1), Some("中"));
    assert_eq!(utf16_slice(text, 1, 2), Some("文"));
    assert_eq!(utf16_slice(text, 2, 4), Some("😀"));
    assert_eq!(utf16_slice(text, 4, 6), Some("fi"));
    assert_eq!(utf16_slice(text, 0, 6), Some(text));
    assert_eq!(utf16_slice("中文", 0, 2), Some("中文"));
    assert_eq!(utf16_slice("中文", 1, 1), None);
    assert_eq!(utf16_slice("中文", 1, 5), None);
}

#[test]
fn linear_display_p3_document_embeds_display_p3_profile_5977() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 20,
        "id": "linear-p3",
        "name": "linear-p3",
        "colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203.,
            "peakLuminanceNits": 1000.
        },
        "pages": [{"id": "p", "name": "page", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 100., "height": 50.,
                "fills": [{"kind": "solid", "color": "color(display-p3 1 0 0)"}]
            }
        }
    }))
    .unwrap();
    let pdf = encode_pdf_vector(&doc, "p", 100., 50., None).unwrap();
    assert_xref_offsets(&pdf);
    let p3 = crate::export::pdf_icc_based_object(&crate::export::display_p3_icc_profile().unwrap())
        .unwrap();
    assert!(
        pdf.windows(p3.len()).any(|window| window == p3.as_slice()),
        "linear Display P3 document must embed the Display P3 ICC profile"
    );
    let srgb =
        crate::export::pdf_icc_based_object(&crate::export::srgb_icc_profile().unwrap()).unwrap();
    assert!(
        !pdf.windows(srgb.len())
            .any(|window| window == srgb.as_slice()),
        "must not silently tag Display P3 content as sRGB"
    );
    assert!(content_stream(&pdf).contains("1 0 0 rg"));
    let mut hdr = doc;
    hdr.nodes.get_mut("r").unwrap().fills[0].color = "color(rec2020 1 0 0)".into();
    let error = encode_pdf_vector(&hdr, "p", 100., 50., None).unwrap_err();
    assert!(error.contains("HDR"), "{error}");
}

#[test]
fn pdf_image_decode_accepts_pages_above_8192_side_limit_5977() {
    let width = 9000_u32;
    let rgba = vec![255_u8; width as usize * 4];
    let png = crate::export::encode_rgba(width, 1, &rgba).unwrap();
    let decoded = decode_image_srgb(&png).unwrap();
    assert_eq!(decoded.dimensions(), (width, 1));
}

#[test]
fn node_style_synthetic_italic_exports_sheared_outline_fallback_6180() {
    let plain = export_text_with_schema(text_node("Italic Test", json!({})), 27);
    assert!(content_stream(&plain).contains("BT\n"));
    let styled = export_text_with_schema(
        text_node("Italic Test", json!({"textStyle":{"italic":true}})),
        27,
    );
    let styled_content = content_stream(&styled);
    assert!(
        !styled_content.contains("BT\n"),
        "node-level italic must not silently emit upright text operators:\n{styled_content}"
    );
    assert_ne!(styled_content, content_stream(&plain));
    let runs = export_text_with_schema(
        text_node(
            "Italic Test",
            json!({"textRuns":[{"start":0,"end":11,"italic":true}]}),
        ),
        27,
    );
    let runs_content = content_stream(&runs);
    assert!(!runs_content.contains("BT\n"));
    assert_eq!(
        styled_content, runs_content,
        "node-level synthetic italic must match the run-level sheared outline geometry"
    );
}

fn patch_sfnt_tables(font: &[u8], extra_tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
    let num_tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
    let mut tables = std::collections::BTreeMap::<[u8; 4], Vec<u8>>::new();
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        let tag: [u8; 4] = font[rec..rec + 4].try_into().unwrap();
        let off = u32::from_be_bytes(font[rec + 8..rec + 12].try_into().unwrap()) as usize;
        let len = u32::from_be_bytes(font[rec + 12..rec + 16].try_into().unwrap()) as usize;
        tables.insert(tag, font[off..off + len].to_vec());
    }
    for (tag, data) in extra_tables {
        tables.insert(*tag, data.clone());
    }
    let count = tables.len() as u16;
    let selector = count.ilog2() as u16;
    let search_range = (1u16 << selector) * 16;
    let range_shift = count * 16 - search_range;
    let mut out = Vec::new();
    out.extend_from_slice(&font[0..4]);
    out.extend_from_slice(&count.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());
    let dir_end = 12 + usize::from(count) * 16;
    out.resize(dir_end, 0);
    for (idx, (tag, data)) in tables.iter().enumerate() {
        while out.len() % 4 != 0 {
            out.push(0);
        }
        let offset = out.len() as u32;
        let length = data.len() as u32;
        out.extend_from_slice(data);
        let rec = 12 + idx * 16;
        out[rec..rec + 4].copy_from_slice(tag);
        out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
        out[rec + 12..rec + 16].copy_from_slice(&length.to_be_bytes());
    }
    out
}

#[test]
fn outline_memo_keeps_glyph_id_for_colr_fallback_after_monochrome_6180() {
    let dejavu = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/dejavu/DejaVuSans.ttf"
    ))
    .unwrap();
    let face = ttf_parser::Face::parse(&dejavu, 0).unwrap();
    let gid_a = face.glyph_index('A').unwrap().0;
    let gid_b = face.glyph_index('B').unwrap().0;
    assert_ne!(gid_a, gid_b);

    // COLRv0: B is a one-layer color glyph painting A's outline with CPAL
    // palette 0. A stays a plain monochrome glyph in the same face.
    let mut colr = Vec::new();
    colr.extend_from_slice(&0u16.to_be_bytes()); // version
    colr.extend_from_slice(&1u16.to_be_bytes()); // base glyph records
    colr.extend_from_slice(&14u32.to_be_bytes()); // base records offset
    colr.extend_from_slice(&20u32.to_be_bytes()); // layer records offset
    colr.extend_from_slice(&1u16.to_be_bytes()); // layer records
    colr.extend_from_slice(&gid_b.to_be_bytes());
    colr.extend_from_slice(&0u16.to_be_bytes()); // first layer
    colr.extend_from_slice(&1u16.to_be_bytes()); // layer count
    colr.extend_from_slice(&gid_a.to_be_bytes());
    colr.extend_from_slice(&0u16.to_be_bytes()); // palette index
    let mut cpal = Vec::new();
    cpal.extend_from_slice(&0u16.to_be_bytes()); // version
    cpal.extend_from_slice(&1u16.to_be_bytes()); // palette entries
    cpal.extend_from_slice(&1u16.to_be_bytes()); // palettes
    cpal.extend_from_slice(&1u16.to_be_bytes()); // color records
    cpal.extend_from_slice(&14u32.to_be_bytes()); // first color record offset
    cpal.extend_from_slice(&0u16.to_be_bytes()); // palette 0 start
    cpal.extend_from_slice(&[0x00, 0x00, 0xff, 0xff]); // BGRA red
    let patched = patch_sfnt_tables(&dejavu, &[(*b"COLR", colr), (*b"CPAL", cpal)]);
    let patched_face = ttf_parser::Face::parse(&patched, 0).unwrap();
    assert!(!patched_face.is_color_glyph(ttf_parser::GlyphId(gid_a)));
    assert!(patched_face.is_color_glyph(ttf_parser::GlyphId(gid_b)));

    let mut engine = Engine::new();
    engine.load_font(&patched).unwrap();
    let doc = json!({
        "schemaVersion": 4,
        "id": "d",
        "name": "pdf colr memo",
        "pages": [{"id": "p", "name": "page", "children": ["t"], "background": "#ffffff"}],
        "nodes": {"t": text_node("AB", json!({"textStyle":{"fontId":"default"}}))}
    });
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 500, "height": 120, "transparent": true,
        "view": {"x": 0., "y": 0., "zoom": 1.}
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&options).unwrap();
    let content = content_stream(&pdf);
    assert!(
        !content.contains("BT\n"),
        "leading monochrome glyph must not cache away the later COLR glyph outline fallback:\n{content}"
    );
    assert!(
        content.contains("f\n"),
        "COLR glyph must export as vector outlines"
    );
}
