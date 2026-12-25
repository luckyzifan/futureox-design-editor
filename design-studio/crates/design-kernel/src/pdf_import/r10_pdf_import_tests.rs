use super::*;

fn assemble_pdf(objects: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = vec![0usize];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for off in &offsets[1..] {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    out
}

#[test]
fn indirect_extgstate_and_xobject_resource_dicts_import_opacity_and_image() {
    let content = b"/GS0 gs 1 0 0 rg 10 10 30 30 re f q 20 0 0 20 50 50 cm /Im0 Do Q\n";
    let raw_rgb = vec![255u8, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
    let flate_rgb = miniz_oxide::deflate::compress_to_vec_zlib(&raw_rgb, 6);
    let mut img_obj = format!(
        "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n",
        flate_rgb.len()
    )
    .into_bytes();
    img_obj.extend_from_slice(&flate_rgb);
    img_obj.extend_from_slice(b"\nendstream");

    let pdf = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources 4 0 R /Contents 5 0 R >>"
            .to_vec(),
        b"<< /ExtGState 6 0 R /XObject 7 0 R >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
        b"<< /GS0 8 0 R >>".to_vec(),
        b"<< /Im0 9 0 R >>".to_vec(),
        b"<< /ca 0.5 >>".to_vec(),
        img_obj,
    ]);
    let doc = import_pdf(&pdf).unwrap();
    let page = &doc.nodes[&doc.pages[0].children[0]];
    assert_eq!(
        page.children.len(),
        2,
        "expected both vector path and image XObject"
    );
    let path_node = &doc.nodes[&page.children[0]];
    assert!(
        (path_node.opacity - 0.5).abs() < 1e-6,
        "opacity={}",
        path_node.opacity
    );
    let img_node = &doc.nodes[&page.children[1]];
    assert_eq!(img_node.fills[0].kind, "image");
    assert!(
        img_node.fills[0]
            .image
            .as_deref()
            .unwrap_or("")
            .starts_with("data:image/png;base64,")
    );
}

#[test]
fn deep_graphics_state_stack_fails_closed() {
    let mut content = String::new();
    for _ in 0..300 {
        content.push_str("q ");
    }
    let pdf = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        )
        .into_bytes(),
    ]);
    let err = import_pdf(&pdf).unwrap_err();
    assert!(err.contains("graphics state stack too deep"), "{err}");
}

#[test]
fn r5_4575_combined_fill_stroke_preserves_independent_ca_and_ca_opacities() {
    let content = b"/GS1 gs 1 0 0 rg 0 0 1 RG 4 w 0 0 100 100 re B\n";
    let pdf = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>"
            .to_vec(),
        b"<< /ExtGState << /GS1 6 0 R >> >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
        b"<< /Type /ExtGState /ca 0.2 /CA 1.0 >>".to_vec(),
    ]);
    let doc = import_pdf(&pdf).unwrap();
    let page = &doc.nodes[&doc.pages[0].children[0]];
    assert_eq!(page.children.len(), 1);
    let vec = &doc.nodes[&page.children[0]];
    assert!(
        (vec.opacity - 1.0).abs() < 1e-6,
        "node opacity={}",
        vec.opacity
    );
    assert!(
        (vec.fills[0].opacity - 0.2).abs() < 1e-6,
        "fill opacity={}",
        vec.fills[0].opacity
    );
    assert!(
        (vec.strokes[0].paint.opacity - 1.0).abs() < 1e-6,
        "stroke opacity={}",
        vec.strokes[0].paint.opacity
    );
}

#[test]
fn r5_4575_tj_array_preserves_word_space_between_words() {
    let content = b"BT /F1 12 Tf 10 150 Td [(Hello) -280 (World)] TJ ET\n";
    let pdf = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>"
            .to_vec(),
        b"<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
    ]);
    let doc = import_pdf(&pdf).unwrap();
    let page = &doc.nodes[&doc.pages[0].children[0]];
    let text_node = &doc.nodes[&page.children[0]];
    assert_eq!(text_node.text, "Hello World");
}

#[test]
fn r5_4575_indexed_image_and_separation_devicen_colors_import_accurately() {
    // Separation spot color (green) + DeviceN Type 4 PS tintTransform (blue) + Indexed 2x1 image (red, yellow).
    let content = b"/CS1 cs 1 scn 0 0 40 40 re f /CS2 cs 0.5 1.0 scn 50 0 40 40 re f q 20 0 0 20 100 0 cm /ImIdx Do Q\n";
    let ps_fn = b"{ exch pop 0 0 3 -1 roll }";
    let img_data = vec![0u8, 1u8];
    let mut img_obj = format!(
        "<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace [/Indexed /DeviceRGB 1 <FF0000FFFF00>] /BitsPerComponent 8 /Length {} >>\nstream\n",
        img_data.len()
    )
    .into_bytes();
    img_obj.extend_from_slice(&img_data);
    img_obj.extend_from_slice(b"\nendstream");

    let pdf = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 4 0 R /Contents 5 0 R >>".to_vec(),
        b"<< /ColorSpace << /CS1 6 0 R /CS2 7 0 R >> /XObject << /ImIdx 9 0 R >> >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
        b"[/Separation /SpotGreen /DeviceRGB << /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0 1 0] /N 1 >>]".to_vec(),
        b"[/DeviceN [/Cyan /SpotBlue] /DeviceRGB 8 0 R]".to_vec(),
        format!(
            "<< /FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1] /Length {} >>\nstream\n{}\nendstream",
            ps_fn.len(),
            std::str::from_utf8(ps_fn).unwrap()
        )
        .into_bytes(),
        img_obj,
    ]);
    let doc = import_pdf(&pdf).unwrap();
    let page = &doc.nodes[&doc.pages[0].children[0]];
    assert_eq!(
        page.children.len(),
        3,
        "expected separation rect, devicen rect, and indexed image"
    );
    assert_eq!(doc.nodes[&page.children[0]].fills[0].color, "#00ff00");
    assert_eq!(doc.nodes[&page.children[1]].fills[0].color, "#0000ff");
    let img = &doc.nodes[&page.children[2]];
    assert_eq!(img.fills[0].kind, "image");
    assert!(
        img.fills[0]
            .image
            .as_deref()
            .unwrap_or("")
            .starts_with("data:image/png;base64,")
    );
}

#[test]
fn form_xobject_zero_area_bbox_clips_hidden_graphics_6180() {
    let import_with_bbox = |bbox: &str| {
        let content = b"/Fm0 Do\n";
        let form = b"1 0 0 rg 10 10 80 80 re f";
        let pdf = assemble_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Fm0 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
            format!(
                "<< /Length {} >>\nstream\n{}\nendstream",
                content.len(),
                std::str::from_utf8(content).unwrap()
            )
            .into_bytes(),
            format!(
                "<< /Type /XObject /Subtype /Form /BBox {bbox} /Resources << >> /Length {} >>\nstream\n{}\nendstream",
                form.len(),
                std::str::from_utf8(form).unwrap()
            )
            .into_bytes(),
        ]);
        import_pdf_report(&pdf).unwrap()
    };

    for bbox in ["[0 0 0 100]", "[0 0 100 0]", "[50 50 50 50]"] {
        let report = import_with_bbox(bbox);
        report.document.validate().unwrap();
        let page = &report.document.nodes[&report.document.pages[0].children[0]];
        assert_eq!(page.kind, "frame");
        assert!(
            page.children.is_empty(),
            "zero-area Form /BBox {bbox} must clip all content, got {:?}",
            page.children
        );
        assert!(
            report.warnings.is_empty(),
            "zero-area Form /BBox {bbox} is valid clipping, got {:?}",
            report.warnings
        );
    }

    // Non-degenerate BBox keeps the control case visible.
    let control = import_with_bbox("[0 0 100 100]");
    let page = &control.document.nodes[&control.document.pages[0].children[0]];
    assert_eq!(page.children.len(), 1);
    assert_eq!(
        control.document.nodes[&page.children[0]].fills[0].color,
        "#ff0000"
    );
}

fn jpeg_with_exif_orientation(width: u32, height: u32, orientation_tag: u16) -> Vec<u8> {
    let mut img = image::RgbImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let rgb = if x < width / 2 {
                [255u8, 0, 0]
            } else {
                [0u8, 0, 255]
            };
            img.put_pixel(x, y, image::Rgb(rgb));
        }
    }
    let mut raw = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut raw, 100);
    enc.encode_image(&img).unwrap();
    assert_eq!(&raw[0..2], &[0xFF, 0xD8]);
    let mut app1 = vec![
        0xFF, 0xE1, 0x00, 0x22, // APP1, length 34
        b'E', b'x', b'i', b'f', 0x00, 0x00, // Exif\0\0
        b'I', b'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, // TIFF LE header
        0x01, 0x00, // 1 IFD entry
        0x12, 0x01, // Tag 0x0112 Orientation
        0x03, 0x00, // SHORT
        0x01, 0x00, 0x00, 0x00, // count 1
        (orientation_tag & 0xFF) as u8,
        (orientation_tag >> 8) as u8,
        0x00, 0x00, // value
        0x00, 0x00, 0x00, 0x00, // next IFD = 0
    ];
    let mut out = Vec::with_capacity(raw.len() + app1.len());
    out.extend_from_slice(&raw[0..2]);
    out.append(&mut app1);
    out.extend_from_slice(&raw[2..]);
    out
}

#[test]
fn issue_6626_pdf_dct_jpeg_ignores_exif_orientation_and_preserves_smask_and_reversed_mediabox() {
    let jpeg = jpeg_with_exif_orientation(40, 20, 6);
    let content = b"q 40 0 0 20 0 0 cm /Im0 Do Q\n";

    // Case 1: /DCTDecode JPEG with EXIF Orientation=6 and NO /SMask must ignore EXIF
    // (ISO 32000-1) so left half renders red and right half renders blue without rotation.
    let mut img_obj = format!(
        "<< /Type /XObject /Subtype /Image /Width 40 /Height 20 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
        jpeg.len()
    )
    .into_bytes();
    img_obj.extend_from_slice(&jpeg);
    img_obj.extend_from_slice(b"\nendstream");

    let pdf_no_smask = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        // Also exercise ISO 32000-1 reversed /MediaBox [40 20 0 0]!
        b"<< /Type /Page /Parent 2 0 R /MediaBox [40 20 0 0] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
        img_obj,
    ]);
    let report = import_pdf_report(&pdf_no_smask).unwrap();
    report.document.validate().unwrap();
    let page_node = &report.document.nodes[&report.document.pages[0].children[0]];
    assert_eq!((page_node.width, page_node.height), (40., 20.));
    let render_doc = |doc: &crate::scene::Document| -> (crate::renderer::Engine, Vec<u8>) {
        let mut engine = crate::renderer::Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        let opts: crate::renderer::RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": doc.pages[0].id,
            "width": 40,
            "height": 20,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        (engine, rgba)
    };
    let (_engine_no_smask, rendered) = render_doc(&report.document);
    let px = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 40 + x) * 4;
        [rendered[i], rendered[i + 1], rendered[i + 2], rendered[i + 3]]
    };
    let left_top = px(5, 3);
    let left_bot = px(5, 16);
    let right_top = px(35, 3);
    let right_bot = px(35, 16);
    assert!(left_top[0] > 220 && left_top[2] < 35 && left_top[3] == 255, "left_top={left_top:?}");
    assert!(left_bot[0] > 220 && left_bot[2] < 35 && left_bot[3] == 255, "left_bot={left_bot:?}");
    assert!(right_top[2] > 220 && right_top[0] < 35 && right_top[3] == 255, "right_top={right_top:?}");
    assert!(right_bot[2] > 220 && right_bot[0] < 35 && right_bot[3] == 255, "right_bot={right_bot:?}");

    // Case 2: Same 40x20 EXIF Orientation=6 JPEG WITH 40x20 alpha=128 /SMask must keep
    // 40x20 dimensions AND apply the alpha=128 soft mask without dropping it.
    let smask_bytes = vec![128u8; 40 * 20];
    let mut smask_obj = format!(
        "<< /Type /XObject /Subtype /Image /Width 40 /Height 20 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length {} >>\nstream\n",
        smask_bytes.len()
    )
    .into_bytes();
    smask_obj.extend_from_slice(&smask_bytes);
    smask_obj.extend_from_slice(b"\nendstream");

    let mut img_with_smask = format!(
        "<< /Type /XObject /Subtype /Image /Width 40 /Height 20 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /SMask 6 0 R /Length {} >>\nstream\n",
        jpeg.len()
    )
    .into_bytes();
    img_with_smask.extend_from_slice(&jpeg);
    img_with_smask.extend_from_slice(b"\nendstream");

    let pdf_smask = assemble_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 20] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
        img_with_smask,
        smask_obj,
    ]);
    let smask_report = import_pdf_report(&pdf_smask).unwrap();
    smask_report.document.validate().unwrap();
    let img_node = smask_report
        .document
        .nodes
        .values()
        .find(|n| n.fills.iter().any(|f| f.kind == "image"))
        .expect("image node");
    let uri = img_node.fills[0].image.as_deref().expect("image uri");
    let (mut engine_smask, rendered_smask) = render_doc(&smask_report.document);
    let img_data = engine_smask.image_data(uri).unwrap();
    assert_eq!((img_data.rect.w, img_data.rect.h), (40, 20));
    let px_s = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 40 + x) * 4;
        [
            rendered_smask[i],
            rendered_smask[i + 1],
            rendered_smask[i + 2],
            rendered_smask[i + 3],
        ]
    };
    let s_left = px_s(5, 10);
    let s_right = px_s(35, 10);
    // Over the opaque white PDF page frame, 50% red blends to ~(255, 127, 127, 255)
    // and 50% blue blends to ~(127, 127, 255, 255).
    assert!(
        s_left[0] > 230
            && (s_left[1] as i16 - 127).abs() <= 10
            && (s_left[2] as i16 - 127).abs() <= 10
            && s_left[3] == 255,
        "expected 50% red over white page ~(255,127,127,255), got {s_left:?}"
    );
    assert!(
        s_right[2] > 230
            && (s_right[0] as i16 - 127).abs() <= 10
            && (s_right[1] as i16 - 127).abs() <= 10
            && s_right[3] == 255,
        "expected 50% blue over white page ~(127,127,255,255), got {s_right:?}"
    );
    // Also verify raw premultiplied/straight alpha directly without the white page background.
    let mut transparent_doc = smask_report.document.clone();
    transparent_doc
        .nodes
        .get_mut(&transparent_doc.pages[0].children[0])
        .unwrap()
        .fills
        .clear();
    let (_, rendered_alpha) = render_doc(&transparent_doc);
    let a_left = rendered_alpha[(10 * 40 + 5) * 4 + 3];
    let a_right = rendered_alpha[(10 * 40 + 35) * 4 + 3];
    assert!((a_left as i16 - 128).abs() <= 2, "expected alpha~128 on left, got {a_left}");
    assert!((a_right as i16 - 128).abs() <= 2, "expected alpha~128 on right, got {a_right}");
}
