//! Integration tests for the vector PDF importer. Every fixture is built
//! in-test: minimal classic-xref PDFs plus a stored-block zlib encoder, so
//! the tests never depend on external files or the export side.
use futureox_design_kernel::pdf_import::{import_pdf, import_pdf_report, is_pdf_file};
use futureox_design_kernel::scene::{Document, Node};
use std::collections::BTreeMap;

mod pdf_import {
    use super::*;

    // ---------------------------------------------------------------------------
    // fixture helpers
    // ---------------------------------------------------------------------------

    /// zlib stream with stored (uncompressed) deflate blocks — valid
    /// FlateDecode data without any deflate implementation.
    fn zlib_stored(data: &[u8]) -> Vec<u8> {
        let mut out = vec![0x78, 0x01];
        if data.is_empty() {
            out.extend_from_slice(&[0x01, 0x00, 0x00, 0xff, 0xff]);
        } else {
            let mut chunks = data.chunks(65535).peekable();
            while let Some(chunk) = chunks.next() {
                out.push(if chunks.peek().is_none() { 1 } else { 0 });
                let length = chunk.len() as u16;
                out.extend_from_slice(&length.to_le_bytes());
                out.extend_from_slice(&(!length).to_le_bytes());
                out.extend_from_slice(chunk);
            }
        }
        // Adler-32 trailer.
        let (mut a, mut b) = (1u32, 0u32);
        for &byte in data {
            a = (a + u32::from(byte)) % 65521;
            b = (b + a) % 65521;
        }
        out.extend_from_slice(&((b << 16) | a).to_be_bytes());
        out
    }

    /// Assemble a classic-xref single- (or multi-) page PDF from object bodies.
    fn build_pdf(objects: &[(u32, Vec<u8>)], root: u32) -> Vec<u8> {
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = BTreeMap::new();
        let mut max = root;
        for (num, body) in objects {
            max = max.max(*num);
            offsets.insert(*num, out.len());
            out.extend_from_slice(format!("{num} 0 obj\n").as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n", max + 1).as_bytes());
        out.extend_from_slice(b"0000000000 65535 f \n");
        for num in 1..=max {
            match offsets.get(&num) {
                Some(off) => out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes()),
                None => out.extend_from_slice(b"0000000000 00000 f \n"),
            }
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {root} 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                max + 1
            )
            .as_bytes(),
        );
        out
    }

    /// Stream objects hold binary payloads (zlib, pixels) — build as raw bytes.
    fn stream_object(dict: &str, data: &[u8]) -> Vec<u8> {
        let mut body = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        body
    }

    fn text_object(text: &str) -> Vec<u8> {
        text.as_bytes().to_vec()
    }

    fn content_stream(content: &str) -> Vec<u8> {
        stream_object("", content.as_bytes())
    }

    fn flate_content_stream(content: &str) -> Vec<u8> {
        stream_object("/Filter /FlateDecode", &zlib_stored(content.as_bytes()))
    }

    /// One-page PDF (MediaBox 0 0 612 792) with the given content and resources.
    fn single_page(content: &str, resources: &str, flate: bool) -> Vec<u8> {
        let contents = if flate {
            flate_content_stream(content)
        } else {
            content_stream(content)
        };
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(&format!(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << {resources} >> >>"
                )),
            ),
            (4, contents),
        ];
        build_pdf(&objects, 1)
    }

    fn page_children(doc: &Document) -> &[String] {
        let page = &doc.pages[0];
        assert_eq!(page.children.len(), 1);
        let frame = &doc.nodes[&page.children[0]];
        assert_eq!(frame.kind, "frame");
        assert!(frame.clip);
        &frame.children
    }

    fn only_node(doc: &Document) -> &Node {
        let children = page_children(doc);
        assert_eq!(children.len(), 1, "expected one imported node");
        &doc.nodes[&children[0]]
    }

    fn assert_close(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 1e-9,
            "got {actual}, want {expected}"
        );
    }

    fn assert_transform(node: &Node, expected: [f64; 6]) {
        for (actual, want) in node.transform.0.iter().zip(expected) {
            assert_close(*actual, want);
        }
    }

    // ---------------------------------------------------------------------------
    // tests
    // ---------------------------------------------------------------------------

    #[test]
    fn detects_header_within_first_kilobyte() {
        assert!(is_pdf_file(b"%PDF-1.7\nrest"));
        let mut padded = vec![b'x'; 500];
        padded.extend_from_slice(b"%PDF-1.4\n");
        assert!(is_pdf_file(&padded));
        assert!(!is_pdf_file(b"%PD-1.4"));
        assert!(!is_pdf_file(b""));
        assert!(!is_pdf_file(b"plain text file"));
        let mut far = vec![b'x'; 1100];
        far.extend_from_slice(b"%PDF-1.4\n");
        assert!(!is_pdf_file(&far));
    }

    #[test]
    fn rectangle_fill_maps_with_y_flip_and_color() {
        let bytes = single_page("0 0 1 rg 100 200 50 40 re f", "", false);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.id, "imported-pdf");
        assert_eq!(doc.name, "Imported from PDF 1.4");
        let node = only_node(&doc);
        assert_eq!(node.kind, "vector");
        // Design page space is y-down: the PDF rect (100,200)-(150,240) maps to
        // a node at x=100 whose transform carries the vertical flip (d = -1) and
        // the y position of the PDF bottom edge: 792 - 200 = 592.
        assert_transform(node, [1., 0., 0., -1., 100., 592.]);
        assert_close(node.width, 50.);
        assert_close(node.height, 40.);
        assert_eq!(node.fills.len(), 1);
        assert_eq!(node.fills[0].kind, "solid");
        assert_eq!(node.fills[0].color, "#0000ff");
        assert!(node.strokes.is_empty());
        assert_eq!(node.network.as_ref().unwrap().fill_rule, "nonzero");
        let network = node.network.as_ref().unwrap();
        let expected = [(0., 0.), (50., 0.), (50., 40.), (0., 40.)];
        for (vertex, want) in network.vertices.iter().zip(expected) {
            assert_close(vertex.x, want.0);
            assert_close(vertex.y, want.1);
        }
        // Three rectangle edges plus the implicit closing edge.
        assert_eq!(network.edges.len(), 4);
        assert!(
            network
                .edges
                .iter()
                .all(|e| e.c1.is_none() && e.c2.is_none())
        );
        assert_close(node.opacity, 1.);
    }

    #[test]
    fn cm_transform_lands_on_node_transform() {
        let bytes = single_page("q 2 0 0 2 10 20 cm 1 0 0 rg 0 0 50 40 re f Q", "", false);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        // Local path units stay untransformed; the CTM lands in the transform:
        // scale 2 with the page flip on y: [2, 0, 0, -2, 10, 792 - 20].
        assert_transform(node, [2., 0., 0., -2., 10., 772.]);
        assert_close(node.width, 50.);
        assert_close(node.height, 40.);
        assert_eq!(node.fills[0].color, "#ff0000");
    }

    #[test]
    fn flate_content_stream_roundtrips() {
        let bytes = single_page("0 1 0 rg 100 200 50 40 re f", "", true);
        assert!(bytes.windows(12).any(|w| w == b"/FlateDecode"));
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        assert_eq!(node.fills[0].color, "#00ff00");
        assert_transform(node, [1., 0., 0., -1., 100., 592.]);
    }

    #[test]
    fn text_operators_are_safely_skipped() {
        let bytes = single_page(
            "BT /F1 12 Tf 72 720 Td [(H) 120 (i)] TJ (x) Tj 0 0 1 rg 10 20 30 40 re f ET 5 5 Td (lost) Tj",
            "/Font << /F1 9 0 R >>",
            false,
        );
        let report = import_pdf_report(&bytes).unwrap();
        assert!(
            report
                .warnings
                .iter()
                .any(|warning| warning.contains("文字未转换"))
        );
        let doc = report.document;
        doc.validate().unwrap();
        let children = page_children(&doc);
        assert_eq!(children.len(), 1);
        assert!(doc.nodes.values().all(|n| n.kind != "text"));
        assert!(doc.nodes.values().all(|n| n.text.is_empty()));
    }

    #[test]
    fn curve_operators_map_to_network_control_points() {
        // m, c, v (ISO 32000-1: first control = current point), y (second control = endpoint), h.
        let bytes = single_page(
            "10 10 m 20 10 30 40 40 40 c 55 45 70 30 v 65 20 80 25 y h f",
            "",
            false,
        );
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        let network = node.network.as_ref().unwrap();
        // Local origin is the bbox minimum (10,10), max (80,45).
        assert_close(node.width, 70.);
        assert_close(node.height, 35.);
        assert_eq!(network.vertices.len(), 4);
        assert_eq!(network.edges.len(), 4); // three curves plus the close edge
        let edge = &network.edges[0];
        let (c1, c2) = (edge.c1.unwrap(), edge.c2.unwrap());
        assert_close(c1.x, 10.);
        assert_close(c1.y, 0.);
        assert_close(c2.x, 20.);
        assert_close(c2.y, 30.);
        // v uses the current pen (40,40) as its first control → local (30,30).
        let edge = &network.edges[1];
        let (c1, c2) = (edge.c1.unwrap(), edge.c2.unwrap());
        assert_close(c1.x, 30.);
        assert_close(c1.y, 30.);
        assert_close(c2.x, 45.);
        assert_close(c2.y, 35.);
        // y uses the endpoint as its second control.
        let edge = &network.edges[2];
        let (c1, c2) = (edge.c1.unwrap(), edge.c2.unwrap());
        assert_close(c1.x, 55.);
        assert_close(c1.y, 10.);
        assert_close(c2.x, 70.);
        assert_close(c2.y, 15.);
    }

    #[test]
    fn stroke_uses_line_width_and_current_stroke_color() {
        let bytes = single_page("1 0 0 RG 2 w 0 0 60 20 re S", "", false);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        assert!(node.fills.is_empty());
        assert_eq!(node.strokes.len(), 1);
        assert_close(node.strokes[0].width, 2.);
        assert_eq!(node.strokes[0].paint.color, "#ff0000");
    }

    #[test]
    fn push_pop_restores_graphics_state() {
        let bytes = single_page("q 1 0 0 rg Q 0 0 1 rg 0 0 10 10 re f", "", false);
        let doc = import_pdf(&bytes).unwrap();
        let node = only_node(&doc);
        assert_eq!(node.fills[0].color, "#0000ff");
    }

    #[test]
    fn evenodd_and_multi_subpath_single_node() {
        let bytes = single_page("0 0 10 10 re 20 20 5 5 re f*", "", false);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        let network = node.network.as_ref().unwrap();
        assert_eq!(network.vertices.len(), 8);
        assert_eq!(network.edges.len(), 8);
        assert_eq!(network.fill_rule, "evenodd");
        // Default (unset) fill color is black.
        assert_eq!(node.fills[0].color, "#000000");
    }

    #[test]
    fn filled_cubic_ring_closes_at_its_existing_start_vertex() {
        use futureox_design_kernel::path::Command;
        let bytes = single_page(
            "0.1 0.2 0.8 rg 90 50 m \
             90 63.80712 78.80712 75 65 75 c 51.19288 75 40 63.80712 40 50 c \
             40 36.19288 51.19288 25 65 25 c 78.80712 25 90 36.19288 90 50 c f*",
            "",
            false,
        );
        let doc = import_pdf(&bytes).unwrap();
        let node = only_node(&doc);
        let network = node.network.as_ref().unwrap();
        assert_eq!((network.vertices.len(), network.edges.len()), (4, 4));
        assert_eq!(network.edges[3].to, network.edges[0].from);
        let (fill, _) = node.paths().unwrap();
        assert_eq!(
            fill.commands
                .iter()
                .filter(|c| matches!(c, Command::Cubic(..)))
                .count(),
            4
        );
        assert_eq!(fill.commands.last(), Some(&Command::Close));
    }

    #[test]
    fn extgstate_ca_and_ca_map_into_opacity() {
        let content = "q /Half gs 0 0 10 10 re f Q /Both gs 0 20 10 10 re B";
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /ExtGState << /Half 7 0 R /Both 8 0 R >> >> >>",
                ),
            ),
            (4, content_stream(content)),
            (7, text_object("<< /Type /ExtGState /ca 0.5 >>")),
            (8, text_object("<< /Type /ExtGState /ca 0.5 /CA 0.25 >>")),
        ];
        let bytes = build_pdf(&objects, 1);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let children = page_children(&doc);
        assert_eq!(children.len(), 2);
        let fill_only = &doc.nodes[&children[0]];
        assert_close(fill_only.opacity, 0.5);
        assert_close(fill_only.fills[0].opacity, 1.);
        let fill_and_stroke = &doc.nodes[&children[1]];
        // Distinct ca/CA preserve exact per-paint opacities on fill and stroke.
        assert_close(fill_and_stroke.opacity, 1.);
        assert_close(fill_and_stroke.fills[0].opacity, 0.5);
        assert_close(fill_and_stroke.strokes[0].paint.opacity, 0.25);
    }

    #[test]
    fn multiple_pages_each_become_a_design_page() {
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (
                2,
                text_object("<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>"),
            ),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << >> >>",
                ),
            ),
            (4, content_stream("0 0 1 rg 0 0 30 30 re f")),
            (
                5,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 6 0 R /Resources << >> >>",
                ),
            ),
            (6, content_stream("10 20 30 40 re f")),
        ];
        let bytes = build_pdf(&objects, 1);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.pages.len(), 2);
        assert_eq!(doc.pages[0].name, "Page 1");
        assert_eq!(doc.pages[1].name, "Page 2");
        let first_frame = &doc.nodes[&doc.pages[0].children[0]];
        assert_eq!((first_frame.width, first_frame.height), (300., 400.));
        let first = &doc.nodes[&first_frame.children[0]];
        assert_eq!(first.fills[0].color, "#0000ff");
        // Second page: height 100 → y flip puts user y=20 at 100 - 20 = 80.
        let second_frame = &doc.nodes[&doc.pages[1].children[0]];
        assert_eq!((second_frame.width, second_frame.height), (200., 100.));
        let second = &doc.nodes[&second_frame.children[0]];
        assert_transform(second, [1., 0., 0., -1., 10., 80.]);
        assert_close(second.width, 30.);
        assert_close(second.height, 40.);
    }

    #[test]
    fn text_and_rotated_crop_keep_the_page_and_baseline() {
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (
                2,
                text_object(
                    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 /MediaBox [10 15 170 135] /CropBox [20 25 150 115] /Rotate 90 >>",
                ),
            ),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream(
                    "BT /F1 12 Tf 1 0 0 1 30 90 Tm (PAGE_A_TEXT) Tj ET 1 0 0 rg 20 25 20 40 re f",
                ),
            ),
            (
                5,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /CropBox [10 15 170 135] /Rotate 0 /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
                ),
            ),
            (
                6,
                content_stream("BT /F1 12 Tf 30 90 Td (PAGE_B_TEXT) Tj ET"),
            ),
            (
                7,
                text_object(
                    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
                ),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        let doc = &report.document;
        assert_eq!(report.warnings.len(), 1);
        assert!(report.warnings[0].contains("替代字体"));
        let frame = &doc.nodes[&doc.pages[0].children[0]];
        assert_eq!((frame.width, frame.height), (90., 130.));
        assert!(frame.clip);
        let text = &doc.nodes[&frame.children[0]];
        assert_eq!(text.kind, "text");
        assert_eq!(text.text, "PAGE_A_TEXT");
        let layout = futureox_design_kernel::font::Fonts::new()
            .with_resources(&doc.fonts)
            .unwrap()
            .node_measure(text, None)
            .unwrap();
        let baseline = text
            .transform
            .point(futureox_design_kernel::math::Point::new(
                0.,
                layout.glyphs[0].y,
            ));
        assert_close(baseline.x, 65.);
        assert_close(baseline.y, 10.);
        let path = &doc.nodes[&frame.children[1]];
        assert_transform(path, [0., 1., 1., 0., 0., 0.]);
        let meta = &doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]
            [&frame.id]["bindings"]["pdfPageBoxes"];
        let boxes: serde_json::Value = serde_json::from_str(meta.as_str().unwrap()).unwrap();
        assert_eq!(boxes["rotate"], 90);
        assert_eq!(boxes["mediaBox"], serde_json::json!([10., 15., 170., 135.]));
        assert_eq!(boxes["cropBox"], serde_json::json!([20., 25., 150., 115.]));
        let second = &doc.nodes[&doc.pages[1].children[0]];
        assert_eq!((second.width, second.height), (160., 120.));
        assert_eq!(doc.nodes[&second.children[0]].text, "PAGE_B_TEXT");
    }

    #[test]
    fn image_xobjects_become_image_nodes() {
        let rgb = [255u8, 0, 0, 0, 255, 0];
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R /J0 6 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream("q 100 0 0 50 10 20 cm /Im0 Do Q q 60 0 0 30 200 100 cm /J0 Do Q"),
            ),
            (
                5,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode",
                    &zlib_stored(&rgb),
                ),
            ),
            (
                6,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
                    &{
                        let mut jpeg = Vec::new();
                        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
                            .encode(&rgb, 2, 1, image::ExtendedColorType::Rgb8)
                            .unwrap();
                        jpeg
                    },
                ),
            ),
        ];
        let bytes = build_pdf(&objects, 1);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let children = page_children(&doc);
        assert_eq!(children.len(), 2);
        let flate_node = &doc.nodes[&children[0]];
        assert_eq!(flate_node.kind, "rectangle");
        assert_close(flate_node.width, 100.);
        assert_close(flate_node.height, 50.);
        // Unit square under cm (100x50 at 10,20) → design y 792-20-50 = 722.
        assert_transform(flate_node, [1., 0., 0., 1., 10., 722.]);
        let paint = &flate_node.fills[0];
        assert_eq!(paint.kind, "image");
        assert_eq!(paint.fit, "stretch");
        assert!(
            paint
                .image
                .as_deref()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        let jpeg_node = &doc.nodes[&children[1]];
        assert_eq!(jpeg_node.kind, "rectangle");
        assert!(
            jpeg_node.fills[0]
                .image
                .as_deref()
                .unwrap()
                .starts_with("data:image/jpeg;base64,")
        );
    }

    #[test]
    fn unsupported_image_filters_are_skipped_without_error() {
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream("q 100 0 0 50 0 0 cm /Im0 Do Q 0 0 1 rg 1 1 8 8 re f"),
            ),
            (
                5,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /RunLengthDecode",
                    &[1, 2, 3],
                ),
            ),
        ];
        let bytes = build_pdf(&objects, 1);
        let doc = import_pdf(&bytes).unwrap();
        // Only the rectangle survives; the run-length image is skipped.
        let node = only_node(&doc);
        assert_eq!(node.kind, "vector");
    }

    #[test]
    fn corrupt_inputs_error_without_panicking() {
        assert!(import_pdf(b"%PDF-1.4\n").is_err());
        assert!(import_pdf(b"not a pdf at all").is_err());
        assert!(import_pdf(b"").is_err());
        // Valid header, broken startxref offset.
        let mut bad = single_page("0 0 1 rg 0 0 10 10 re f", "", false);
        let at = bad.windows(9).rposition(|w| w == b"startxref").unwrap() + 9;
        bad[at..at + 3].copy_from_slice(b"999");
        assert!(import_pdf(&bad).is_err());
        // Truncated file keeps its startxref but loses the xref table.
        let mut truncated = single_page("0 0 1 rg 0 0 10 10 re f", "", false);
        truncated.truncate(truncated.len() - 60);
        assert!(import_pdf(&truncated).is_err());
        // Broken flate data must error, not panic.
        let mut corrupted = single_page("0 0 1 rg 0 0 10 10 re f", "", true);
        let len = corrupted.len();
        corrupted[len - 30..len - 20].fill(0xff);
        assert!(import_pdf(&corrupted).is_err());
        // Random junk after a valid header.
        let mut junk = b"%PDF-1.4\n".to_vec();
        junk.extend(std::iter::repeat_n(0x5a, 512));
        assert!(import_pdf(&junk).is_err());
    }

    #[test]
    fn node_budget_is_enforced() {
        // The admission ceiling scales with the trusted host memory budget, so
        // the boundary of the budget this process pinned is asserted instead
        // of one stale tier's constant. Each painted rectangle allocates one
        // node id and each page frame allocates one more, so a one-page
        // document with `limit - 1` rectangles consumes exactly the allowance
        // and imports, while one rectangle more fails closed on every host.
        let limit =
            u64::try_from(futureox_design_kernel::capacity::pdf_import_node_limit()).unwrap();
        let content = |rectangles: u64| {
            let mut content = String::new();
            for _ in 0..rectangles {
                content.push_str("0 0 1 1 re f ");
            }
            content
        };
        let exact = import_pdf(&single_page(&content(limit - 1), "", false))
            .expect("exactly the pdf node allowance imports");
        assert_eq!(exact.nodes.len() as u64, limit);
        let bytes = single_page(&content(limit), "", false);
        let error = import_pdf(&bytes).unwrap_err();
        assert!(error.contains("node budget"), "{error}");
    }

    #[test]
    fn path_command_budget_is_enforced() {
        let mut content = String::from("0 0 m ");
        for _ in 0..2_000_000 {
            content.push_str("1 1 l ");
        }
        let bytes = single_page(&content, "", false);
        let error = import_pdf(&bytes).unwrap_err();
        assert!(error.contains("path command budget"), "{error}");
    }

    #[test]
    fn xref_stream_and_object_stream_are_resolved() {
        // Object layout: 1 = ObjStm holding object 6 (catalog), 2 = pages,
        // 3 = page, 4 = content stream, 5 = xref stream (also covers itself).
        let header = b"6 0 ";
        let member = b"<< /Type /Catalog /Pages 2 0 R >>";
        let mut objstm_data = header.to_vec();
        objstm_data.extend_from_slice(member);
        let objstm = stream_object(
            &format!("/Type /ObjStm /N 1 /First {}", header.len()),
            &objstm_data,
        );
        let content = content_stream("0 1 0 rg 10 20 30 40 re f");

        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets: Vec<(u32, usize)> = Vec::new();
        let bodies = [
            (1u32, objstm),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << >> >>",
                ),
            ),
            (4, content),
        ];
        for (num, body) in &bodies {
            offsets.push((*num, out.len()));
            out.extend_from_slice(format!("{num} 0 obj\n").as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
        let xref_offset = out.len();
        // Xref stream rows: type (1B), offset (4B), generation (2B).
        let mut rows: Vec<u8> = Vec::new();
        rows.extend_from_slice(&[0, 0, 0, 0, 0, 0xff, 0xff]); // 0: free
        for (_, off) in &offsets {
            rows.push(1);
            rows.extend_from_slice(&(*off as u32).to_be_bytes());
            rows.extend_from_slice(&[0, 0]);
        }
        rows.push(1); // 5: the xref stream itself
        rows.extend_from_slice(&(xref_offset as u32).to_be_bytes());
        rows.extend_from_slice(&[0, 0]);
        rows.push(2); // 6: compressed in object stream 1, index 0
        rows.extend_from_slice(&1u32.to_be_bytes());
        rows.extend_from_slice(&0u16.to_be_bytes());
        let data = zlib_stored(&rows);
        out.extend_from_slice(format!("5 0 obj\n<< /Type /XRef /Size 7 /W [1 4 2] /Index [0 7] /Root 6 0 R /Filter /FlateDecode /Length {} >>\nstream\n", data.len()).as_bytes());
        out.extend_from_slice(&data);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        out.extend_from_slice(format!("startxref\n{xref_offset}\n%%EOF\n").as_bytes());

        let doc = import_pdf(&out).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        assert_eq!(node.fills[0].color, "#00ff00");
        assert_transform(node, [1., 0., 0., -1., 10., 80.]);
    }

    #[test]
    fn interop_import_any_picks_up_the_pdf_branch() {
        let bytes = single_page("0 0 1 rg 100 200 50 40 re f", "", false);
        assert!(!futureox_design_kernel::interop::is_sketch_file(&bytes));
        let doc = futureox_design_kernel::interop::import_any(&bytes).unwrap();
        assert_eq!(doc.id, "imported-pdf");
        assert_eq!(page_children(&doc).len(), 1);
        // Non-pdf, non-zip bytes still report the sniff error.
        assert!(futureox_design_kernel::interop::import_any(b"junk").is_err());
    }

    #[test]
    fn iso_32000_v_operator_uses_current_point_without_doubling_height() {
        let bytes = single_page("0 0 m 10 100 90 100 100 0 c 150 50 200 0 v S", "", false);
        let doc = import_pdf(&bytes).unwrap();
        doc.validate().unwrap();
        let node = only_node(&doc);
        assert_close(node.width, 200.);
        assert_close(node.height, 100.);
    }

    #[test]
    fn roundtrips_self_exported_linear_and_radial_gradient_vector_pdf() {
        use futureox_design_kernel::pdf_export::{PdfBookPageSpec, encode_pdf_vector_pages};
        let source: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 4,
            "id": "grad-rt",
            "name": "Gradients",
            "pages": [{"id": "p", "name": "Page 1", "children": ["f"], "background": "#ffffff"}],
            "nodes": {
                "f": {
                    "id": "f", "kind": "frame", "name": "Frame",
                    "width": 200.0, "height": 120.0, "clip": true,
                    "children": ["lin", "rad"]
                },
                "lin": {
                    "id": "lin", "kind": "rectangle", "name": "Linear",
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                    "width": 180.0, "height": 40.0,
                    "fills": [{
                        "kind": "linear", "color": "#ff0000", "angle": 0.0,
                        "stops": [
                            {"offset": 0.0, "color": "#ff0000"},
                            {"offset": 0.5, "color": "#00ff00"},
                            {"offset": 1.0, "color": "#0000ff"}
                        ]
                    }]
                },
                "rad": {
                    "id": "rad", "kind": "rectangle", "name": "Radial",
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 65.0],
                    "width": 180.0, "height": 40.0,
                    "fills": [{
                        "kind": "radial", "color": "#ffff00",
                        "stops": [
                            {"offset": 0.0, "color": "#ffff00"},
                            {"offset": 1.0, "color": "#00ffff"}
                        ]
                    }]
                }
            }
        }))
        .unwrap();
        let pdf = encode_pdf_vector_pages(
            &source,
            &[PdfBookPageSpec {
                page_id: "p".into(),
                node_ids: vec!["f".into()],
                origin_x: 0.0,
                origin_y: 0.0,
                width: 200.0,
                height: 120.0,
                background: None,
                raster_png_data_uri: None,
                world_to_page: None,
                title: None,
                comments: Vec::new(),
            }],
        )
        .unwrap();
        let report = import_pdf_report(&pdf).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);
        let children = page_children(&report.document);
        assert_eq!(
            children.len(),
            2,
            "both gradient shapes must survive roundtrip"
        );
        let nodes: Vec<&Node> = children
            .iter()
            .map(|id| &report.document.nodes[id])
            .collect();
        let lin = nodes
            .iter()
            .find(|n| n.fills.first().is_some_and(|p| p.kind == "linear"))
            .expect("linear gradient node");
        assert_eq!(lin.fills[0].stops.len(), 3);
        assert_eq!(lin.fills[0].stops[0].color, "#ff0000");
        assert_eq!(lin.fills[0].stops[1].color, "#00ff00");
        assert_eq!(lin.fills[0].stops[2].color, "#0000ff");
        let rad = nodes
            .iter()
            .find(|n| n.fills.first().is_some_and(|p| p.kind == "radial"))
            .expect("radial gradient node");
        assert_eq!(rad.fills[0].stops.len(), 2);
        assert_eq!(rad.fills[0].stops[0].color, "#ffff00");
        assert_eq!(rad.fills[0].stops[1].color, "#00ffff");
    }

    #[test]
    fn roundtrips_self_exported_text_strokes_and_smask_transparency_without_warnings() {
        use base64::Engine as _;
        use futureox_design_kernel::{Engine, RenderOptions};

        let inter_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
        ))
        .unwrap();
        let inter_b64 = base64::engine::general_purpose::STANDARD.encode(&inter_bytes);

        // 4x4 RGBA PNG: left half semi-transparent red (a=128), right half fully transparent (a=0).
        let mut rgba = Vec::with_capacity(4 * 4 * 4);
        for _y in 0..4 {
            for x in 0..4 {
                if x < 2 {
                    rgba.extend_from_slice(&[255, 0, 0, 128]);
                } else {
                    rgba.extend_from_slice(&[0, 0, 255, 0]);
                }
            }
        }
        let png = futureox_design_kernel::export::encode_rgba(4, 4, &rgba).unwrap();
        let png_uri = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&png)
        );

        let source = serde_json::json!({
            "schemaVersion": 4,
            "id": "self-rt",
            "name": "Self Roundtrip",
            "fonts": {
                "inter": {
                    "family": "Inter",
                    "postscript": "Inter-Regular",
                    "data": inter_b64,
                    "index": 0
                }
            },
            "pages": [{"id": "p", "name": "Page 1", "children": ["txt", "dashed", "img"], "background": "#ffffff"}],
            "nodes": {
                "txt": {
                    "id": "txt",
                    "kind": "text",
                    "name": "Headline",
                    "text": "Hello Futureox",
                    "fontSize": 16.0,
                    "textStyle": { "fontId": "inter" },
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                    "width": 180.0,
                    "height": 28.0,
                    "fills": [{"kind": "solid", "color": "#112233"}]
                },
                "dashed": {
                    "id": "dashed",
                    "kind": "rectangle",
                    "name": "Dashed Box",
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 45.0],
                    "width": 80.0,
                    "height": 30.0,
                    "fills": [],
                    "strokes": [{
                        "paint": {"kind": "solid", "color": "#cc2200"},
                        "width": 3.0,
                        "align": "center",
                        "cap": "round",
                        "join": "round",
                        "miterLimit": 6.0,
                        "dash": "8, 4",
                        "dashOffset": 2.0
                    }]
                },
                "img": {
                    "id": "img",
                    "kind": "rectangle",
                    "name": "Transparent Image",
                    "transform": [1.0, 0.0, 0.0, 1.0, 110.0, 45.0],
                    "width": 40.0,
                    "height": 40.0,
                    "opacity": 0.6,
                    "fills": [{"kind": "image", "color": "#000000", "fit": "stretch", "image": png_uri}]
                }
            }
        });

        let mut export_engine = Engine::new();
        export_engine.load_document(&source.to_string()).unwrap();
        let export_opts: RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 200,
            "height": 120,
            "transparent": true,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}
        }))
        .unwrap();
        let pdf = export_engine.export_pdf_vector(&export_opts).unwrap();
        assert!(String::from_utf8_lossy(&pdf).contains("/SMask"));
        assert!(String::from_utf8_lossy(&pdf).contains("/ToUnicode"));

        let report = import_pdf_report(&pdf).unwrap();
        report.document.validate().unwrap();
        assert!(
            report.warnings.is_empty(),
            "self-exported roundtrip should produce zero warnings, got {:?}",
            report.warnings
        );

        let all_nodes: Vec<&Node> = report.document.nodes.values().collect();
        // 1. Text survives 100% coalesced with embedded Inter font!
        let text_nodes: Vec<&&Node> = all_nodes.iter().filter(|n| n.kind == "text").collect();
        assert_eq!(
            text_nodes.len(),
            1,
            "expected 1 coalesced text node, got {text_nodes:?}"
        );
        assert_eq!(text_nodes[0].text, "Hello Futureox");
        assert_close(text_nodes[0].font_size, 16.0);
        assert_eq!(text_nodes[0].fills[0].color, "#112233");

        // 2. Round cap, round join, dash, dashOffset survive!
        let stroke_node = all_nodes
            .iter()
            .find(|n| !n.strokes.is_empty())
            .expect("dashed stroke node must survive");
        let st = &stroke_node.strokes[0];
        assert_eq!(st.cap, "round");
        assert_eq!(st.join, "round");
        assert_eq!(st.dash, "8, 4");
        assert_close(st.dash_offset, 2.0);
        assert_close(st.width, 3.0);

        // 3. Transparent /SMask image survives with opacity 0.6 and real alpha pixels!
        let img_node = all_nodes
            .iter()
            .find(|n| n.fills.first().is_some_and(|p| p.kind == "image"))
            .expect("image node must survive");
        assert!(
            (img_node.opacity - 0.6).abs() < 1e-3,
            "opacity={}",
            img_node.opacity
        );
        let imported_uri = img_node.fills[0].image.as_deref().unwrap();
        assert!(imported_uri.starts_with("data:image/png;base64,"));

        // Verify imported image actually retained /SMask alpha (left half a≈128, right half a=0).
        let mut import_engine = Engine::new();
        import_engine
            .load_document(&serde_json::to_string(&report.document).unwrap())
            .unwrap();
        let decoded_img = import_engine.image_data(imported_uri).unwrap();
        assert_eq!((decoded_img.rect.w, decoded_img.rect.h), (4, 4));
        let left_alpha = decoded_img.pixels[0].0[3];
        let right_alpha = decoded_img.pixels[3].0[3];
        assert!(
            (left_alpha - 128.0 / 255.0).abs() < 0.02,
            "left pixel must keep /SMask alpha≈0.5, got {left_alpha}"
        );
        assert!(
            right_alpha < 0.01,
            "right pixel must keep /SMask transparent alpha=0, got {right_alpha}"
        );

        // Render the entire roundtripped document cleanly with zero errors.
        let render_opts: RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": report.document.pages[0].id,
            "width": 200,
            "height": 120,
            "transparent": false,
            "grid": false,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let rendered = import_engine.render(&render_opts).unwrap();
        assert_eq!(rendered.len(), 200 * 120 * 4);
    }

    #[test]
    fn non_gradient_clipping_path_is_preserved_as_outline_mask_and_clips_rendered_pixels() {
        use futureox_design_kernel::{Engine, RenderOptions};
        // 100x100 page: clip to (10,10)-(30,30) in PDF y-up (= y 70..90 in y-down),
        // then fill entire 100x100 page with red.
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> >>",
                ),
            ),
            (
                4,
                content_stream("10 10 20 20 re W n 1 0 0 rg 0 0 100 100 re f"),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);

        let children = page_children(&report.document);
        assert_eq!(children.len(), 1);
        let clip_group = &report.document.nodes[&children[0]];
        assert_eq!(
            clip_group.kind, "group",
            "clipped path must be wrapped in a clip group"
        );
        assert_eq!(clip_group.children.len(), 2);
        let mask_node = &report.document.nodes[&clip_group.children[0]];
        assert!(mask_node.mask);
        assert_eq!(mask_node.mask_type.as_deref(), Some("outline"));

        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&report.document).unwrap())
            .unwrap();
        let opts: RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": report.document.pages[0].id,
            "width": 100,
            "height": 100,
            "transparent": false,
            "grid": false,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let pixels = engine.render(&opts).unwrap();
        let pixel_at = |x: usize, y: usize| -> [u8; 4] {
            let off = (y * 100 + x) * 4;
            [
                pixels[off],
                pixels[off + 1],
                pixels[off + 2],
                pixels[off + 3],
            ]
        };
        // Inside clip box (x=15, y=80 in y-down) -> red!
        assert_eq!(pixel_at(15, 80), [255, 0, 0, 255]);
        // Outside clip box (x=5, y=5 and x=80, y=80) -> white page background!
        assert_eq!(pixel_at(5, 5), [255, 255, 255, 255]);
        assert_eq!(pixel_at(80, 80), [255, 255, 255, 255]);
    }

    #[test]
    fn image_xobject_honors_ca_opacity_uncompressed_rgb_and_predictor_15() {
        // 2x1 RGB: pixel0=(255,0,0), pixel1=(0,255,0).
        let raw_rgb = [255u8, 0, 0, 0, 255, 0];
        // PNG Sub filter (filter byte = 1) on 1 row of 6 bytes (bpp=3):
        // row = [1, 255, 0, 0, (0-255)=1, (255-0)=255, (0-0)=0]
        let pred_row = [1u8, 255, 0, 0, 1, 255, 0];
        let flate_pred = miniz_oxide::deflate::compress_to_vec_zlib(&pred_row, 6);

        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /ExtGState << /GS0 5 0 R >> /XObject << /Raw 6 0 R /Pred 7 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream(
                    "q /GS0 gs 20 0 0 10 0 0 cm /Raw Do Q q 20 0 0 10 30 0 cm /Pred Do Q",
                ),
            ),
            (5, text_object("<< /Type /ExtGState /ca 0.3 >>")),
            (
                6,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8",
                    &raw_rgb,
                ),
            ),
            (
                7,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter 8 0 R /DecodeParms 9 0 R",
                    &flate_pred,
                ),
            ),
            (8, text_object("/FlateDecode")),
            (
                9,
                text_object("<< /Predictor 15 /Columns 2 /Colors 3 /BitsPerComponent 8 >>"),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);
        let children = page_children(&report.document);
        assert_eq!(children.len(), 2);
        let raw_node = &report.document.nodes[&children[0]];
        assert!(
            (raw_node.opacity - 0.3).abs() < 1e-6,
            "opacity={}",
            raw_node.opacity
        );
        let pred_node = &report.document.nodes[&children[1]];
        assert_close(pred_node.opacity, 1.0);

        // Decode both PNGs via Engine to confirm exact RGB pixels survived Predictor 15.
        let mut engine = futureox_design_kernel::Engine::new();
        let pred_img = engine
            .image_data(pred_node.fills[0].image.as_deref().unwrap())
            .unwrap();
        assert_eq!((pred_img.rect.w, pred_img.rect.h), (2, 1));
        assert!(pred_img.pixels[0].0[0] > 0.99 && pred_img.pixels[0].0[1] < 0.01);
        assert!(pred_img.pixels[1].0[1] > 0.99 && pred_img.pixels[1].0[0] < 0.01);
    }

    #[test]
    fn form_xobject_executes_matrix_bbox_and_scoped_resources_with_cycle_guard() {
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /XObject << /Fm0 5 0 R /Loop 6 0 R >> >> >>",
                ),
            ),
            (4, content_stream("/Fm0 Do /Loop Do")),
            (
                5,
                stream_object(
                    "/Type /XObject /Subtype /Form /BBox [0 0 50 50] /Matrix [1 0 0 1 10 20] /Resources << >>",
                    b"0 0 1 rg 5 5 20 10 re f",
                ),
            ),
            (
                6,
                stream_object(
                    "/Type /XObject /Subtype /Form /BBox [0 0 50 50] /Resources << /XObject << /Loop 6 0 R >> >>",
                    b"/Loop Do",
                ),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        // Cyclic Form XObject warns without infinite recursion; valid Form's vector survives!
        assert!(!report.warnings.is_empty());
        let has_blue_path =
            report.document.nodes.values().any(|n| {
                n.kind == "vector" && n.fills.first().is_some_and(|p| p.color == "#0000ff")
            });
        assert!(
            has_blue_path,
            "Form XObject vector content must be imported"
        );
    }

    #[test]
    fn external_type0_tounicode_cmap_decodes_bfchar_and_bfrange_text() {
        let cmap = b"/CIDInit /ProcSet findresource begin\n\
            12 dict begin\n\
            begincmap\n\
            1 begincodespacerange\n\
            <0000> <FFFF>\n\
            endcodespacerange\n\
            1 beginbfchar\n\
            <0001> <0048>\n\
            endbfchar\n\
            1 beginbfrange\n\
            <0002> <0004> [<0069> <0021> <0041>]\n\
            endbfrange\n\
            1 beginbfrange\n\
            <0010> <0011> <0042>\n\
            endbfrange\n\
            endcmap\n";
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F0 5 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream("BT /F0 14 Tf 10 50 Td <000100020003000400100011> Tj ET"),
            ),
            (
                5,
                text_object(
                    "<< /Type /Font /Subtype /Type0 /BaseFont /CustomFont /Encoding /Identity-H /ToUnicode 6 0 R /DescendantFonts [7 0 R] >>",
                ),
            ),
            (6, stream_object("", cmap)),
            (
                7,
                text_object("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /CustomFont >>"),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        let text_node = report
            .document
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .expect("ToUnicode Type0 text must import");
        assert_eq!(text_node.text, "Hi!ABC");
    }

    #[test]
    fn corrupt_dctdecode_stream_is_rejected_at_import_so_rendering_never_crashes() {
        use futureox_design_kernel::{Engine, RenderOptions};
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /XObject << /BadJpg 5 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream("q 50 0 0 50 10 10 cm /BadJpg Do Q 0 1 0 rg 0 0 10 10 re f"),
            ),
            (
                5,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
                    b"not a jpeg at all",
                ),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        // Must emit an explicit warning and NOT embed the corrupt JPEG!
        assert!(
            !report.warnings.is_empty(),
            "corrupt DCTDecode must produce a warning"
        );
        assert!(
            report
                .document
                .nodes
                .values()
                .all(|n| n.fills.iter().all(|p| p.kind != "image")),
            "corrupt DCTDecode must not produce a poison image node"
        );
        // Rendering the imported document must succeed cleanly!
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&report.document).unwrap())
            .unwrap();
        let opts: RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": report.document.pages[0].id,
            "width": 100,
            "height": 100,
            "transparent": false,
            "grid": false,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
        assert_eq!(engine.render(&opts).unwrap().len(), 100 * 100 * 4);
    }

    #[test]
    fn nonzero_header_offset_and_indirect_kids_and_contents_array_import_cleanly() {
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids 4 0 R /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R /Resources << >> >>",
                ),
            ),
            (4, text_object("[3 0 R]")),
            (5, text_object("[6 0 R]")),
            (6, content_stream("1 0 0 rg 10 20 30 40 re f")),
        ];
        let mut bytes = b"PREAMBLE123".to_vec(); // 11-byte legal leading offset
        bytes.extend_from_slice(&build_pdf(&objects, 1));
        let report = import_pdf_report(&bytes).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);
        let node = only_node(&report.document);
        assert_eq!(node.fills[0].color, "#ff0000");
    }

    #[test]
    fn type0_without_tounicode_recovers_text_from_embedded_fontfile2_and_dct_smask_composites_alpha()
     {
        let inter_bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/inter/Inter-Regular.ttf"
        ))
        .unwrap();
        let face = ttf_parser::Face::parse(&inter_bytes, 0).unwrap();
        let mut hex = String::new();
        for ch in "OK".chars() {
            let gid = face.glyph_index(ch).unwrap().0;
            hex.push_str(&format!("{gid:04X}"));
        }
        let font_compressed = miniz_oxide::deflate::compress_to_vec_zlib(&inter_bytes, 6);

        let rgb = [255u8, 0, 0, 0, 255, 0];
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95)
            .encode(&rgb, 2, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        let smask_alpha = [64u8, 255];

        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F0 5 0 R >> /XObject << /Im0 9 0 R >> >> >>",
                ),
            ),
            (
                4,
                content_stream(&format!(
                    "BT /F0 18 Tf 10 60 Td <{hex}> Tj ET q 40 0 0 20 10 10 cm /Im0 Do Q"
                )),
            ),
            (
                5,
                text_object(
                    "<< /Type /Font /Subtype /Type0 /BaseFont /Inter-Regular /Encoding /Identity-H /DescendantFonts [6 0 R] >>",
                ),
            ),
            (
                6,
                text_object(
                    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Inter-Regular /FontDescriptor 7 0 R /CIDToGIDMap /Identity >>",
                ),
            ),
            (
                7,
                text_object(
                    "<< /Type /FontDescriptor /FontName /Inter-Regular /FontFile2 8 0 R >>",
                ),
            ),
            (8, stream_object("/Filter /FlateDecode", &font_compressed)),
            (
                9,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /SMask 10 0 R",
                    &jpeg,
                ),
            ),
            (
                10,
                stream_object(
                    "/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8",
                    &smask_alpha,
                ),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);

        let text_node = report
            .document
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .expect("Type0 text recovered from embedded FontFile2");
        assert_eq!(text_node.text, "OK");

        let img_node = report
            .document
            .nodes
            .values()
            .find(|n| n.fills.first().is_some_and(|p| p.kind == "image"))
            .expect("DCTDecode + SMask image");
        let uri = img_node.fills[0].image.as_deref().unwrap();
        assert!(uri.starts_with("data:image/png;base64,"));
        let mut engine = futureox_design_kernel::Engine::new();
        let img = engine.image_data(uri).unwrap();
        assert!((img.pixels[0].0[3] - 64.0 / 255.0).abs() < 0.02);
        assert!(img.pixels[1].0[3] > 0.99);
    }

    fn render_page_rgba(doc: &Document, width: u32, height: u32) -> Vec<u8> {
        use futureox_design_kernel::{Engine, RenderOptions};
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        let opts: RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": doc.pages[0].id,
            "width": width,
            "height": height,
            "transparent": false,
            "grid": false,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
        engine.render(&opts).unwrap()
    }

    fn pixel_rgb(rgba: &[u8], width: u32, x: u32, y: u32) -> [u8; 3] {
        let i = ((y * width + x) * 4) as usize;
        [rgba[i], rgba[i + 1], rgba[i + 2]]
    }

    #[test]
    fn issue_3121_unclipped_sh_linear_and_radial_shading_uses_default_page_clip() {
        // Linear gradient from red (x=0) to blue (x=100) with NO explicit W/W* clip.
        let linear_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Shading << /Sh0 5 0 R >> >> >>",
                ),
            ),
            (4, content_stream("/Sh0 sh")),
            (
                5,
                text_object(
                    "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>",
                ),
            ),
        ];
        let linear_report = import_pdf_report(&build_pdf(&linear_objects, 1)).unwrap();
        linear_report.document.validate().unwrap();
        assert!(
            linear_report.warnings.is_empty(),
            "unclipped linear sh must not warn: {:?}",
            linear_report.warnings
        );
        let linear_rgba = render_page_rgba(&linear_report.document, 100, 100);
        let p10 = pixel_rgb(&linear_rgba, 100, 10, 50);
        let p50 = pixel_rgb(&linear_rgba, 100, 50, 50);
        let p90 = pixel_rgb(&linear_rgba, 100, 90, 50);
        assert!(
            (p10[0] as i16 - 230).abs() <= 4 && p10[1] <= 2 && (p10[2] as i16 - 25).abs() <= 4,
            "at (10,50) got {p10:?}"
        );
        assert!(
            (p50[0] as i16 - 127).abs() <= 4 && p50[1] <= 2 && (p50[2] as i16 - 128).abs() <= 4,
            "at (50,50) got {p50:?}"
        );
        assert!(
            (p90[0] as i16 - 25).abs() <= 4 && p90[1] <= 2 && (p90[2] as i16 - 230).abs() <= 4,
            "at (90,50) got {p90:?}"
        );

        // Radial gradient (50,50,0) -> (50,50,40) from red to blue with NO explicit clip.
        let radial_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Shading << /Sh0 5 0 R >> >> >>",
                ),
            ),
            (4, content_stream("/Sh0 sh")),
            (
                5,
                text_object(
                    "<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [50 50 0 50 50 40] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>",
                ),
            ),
        ];
        let radial_report = import_pdf_report(&build_pdf(&radial_objects, 1)).unwrap();
        radial_report.document.validate().unwrap();
        assert!(
            radial_report.warnings.is_empty(),
            "unclipped radial sh must not warn: {:?}",
            radial_report.warnings
        );
        let radial_rgba = render_page_rgba(&radial_report.document, 100, 100);
        let center = pixel_rgb(&radial_rgba, 100, 50, 50);
        let mid = pixel_rgb(&radial_rgba, 100, 70, 50);
        let outer = pixel_rgb(&radial_rgba, 100, 95, 50);
        assert!(center[0] > 245 && center[2] < 10, "center={center:?}");
        assert!(
            (mid[0] as i16 - 128).abs() <= 8 && (mid[2] as i16 - 128).abs() <= 8,
            "mid={mid:?}"
        );
        assert!(outer[0] < 10 && outer[2] > 245, "outer={outer:?}");
    }

    #[test]
    fn issue_3122_extgstate_blend_modes_multiply_screen_and_unsupported_warning() {
        let make_blend_pdf = |bm_expr: &str, clipped: bool| {
            let blue_draw = if clipped {
                "q 0 0 95 95 re W n /GS1 gs 0 0 1 rg 40 20 50 50 re f Q"
            } else {
                "q /GS1 gs 0 0 1 rg 40 20 50 50 re f Q"
            };
            let content = format!("1 0 0 rg 10 30 50 50 re f {blue_draw}");
            let objects = vec![
                (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
                (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
                (
                    3,
                    text_object(
                        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /ExtGState << /GS1 5 0 R >> >> >>",
                    ),
                ),
                (4, content_stream(&content)),
                (
                    5,
                    text_object(&format!("<< /Type /ExtGState /BM {bm_expr} >>")),
                ),
            ];
            build_pdf(&objects, 1)
        };

        // Multiply: red (255,0,0) × blue (0,0,255) = black (0,0,0) at overlap (48,53).
        let mul_report = import_pdf_report(&make_blend_pdf("/Multiply", false)).unwrap();
        mul_report.document.validate().unwrap();
        assert!(
            mul_report.warnings.is_empty(),
            "warnings={:?}",
            mul_report.warnings
        );
        let mul_rgba = render_page_rgba(&mul_report.document, 100, 100);
        assert_eq!(pixel_rgb(&mul_rgba, 100, 48, 53), [0, 0, 0]);
        assert_eq!(pixel_rgb(&mul_rgba, 100, 20, 45), [255, 0, 0]);
        assert_eq!(pixel_rgb(&mul_rgba, 100, 80, 60), [0, 0, 255]);

        // Clipped Multiply still blends through pass-through clip group!
        let mul_clip_report = import_pdf_report(&make_blend_pdf("/Multiply", true)).unwrap();
        mul_clip_report.document.validate().unwrap();
        assert!(mul_clip_report.warnings.is_empty());
        let mul_clip_rgba = render_page_rgba(&mul_clip_report.document, 100, 100);
        assert_eq!(pixel_rgb(&mul_clip_rgba, 100, 48, 53), [0, 0, 0]);

        // Screen: red + blue = magenta (255,0,255) at overlap (48,53).
        let scr_report = import_pdf_report(&make_blend_pdf("/Screen", false)).unwrap();
        scr_report.document.validate().unwrap();
        assert!(
            scr_report.warnings.is_empty(),
            "warnings={:?}",
            scr_report.warnings
        );
        let scr_rgba = render_page_rgba(&scr_report.document, 100, 100);
        assert_eq!(pixel_rgb(&scr_rgba, 100, 48, 53), [255, 0, 255]);

        // Normal control: blue (0,0,255) covers red.
        let norm_report = import_pdf_report(&make_blend_pdf("/Normal", false)).unwrap();
        norm_report.document.validate().unwrap();
        assert!(norm_report.warnings.is_empty());
        assert_eq!(
            pixel_rgb(
                &render_page_rgba(&norm_report.document, 100, 100),
                100,
                48,
                53
            ),
            [0, 0, 255]
        );

        // ISO 32000-1 fallback array selects first recognized blend mode.
        let arr_report =
            import_pdf_report(&make_blend_pdf("[/CustomUnknown /Multiply]", false)).unwrap();
        assert!(arr_report.warnings.is_empty());
        assert_eq!(
            pixel_rgb(
                &render_page_rgba(&arr_report.document, 100, 100),
                100,
                48,
                53
            ),
            [0, 0, 0]
        );

        // Truly unsupported blend mode emits explicit blend-mode warning and falls back to normal.
        let bad_report = import_pdf_report(&make_blend_pdf("/UnsupportedMode", false)).unwrap();
        assert!(
            bad_report.warnings.iter().any(|w| w.contains("混合模式")),
            "warnings={:?}",
            bad_report.warnings
        );
    }

    #[test]
    fn issue_3123_visible_highlight_annotation_and_unsupported_annot_warning() {
        // Exact repro: red rect (20,20,40,40) + yellow Highlight annotation with Z-order QuadPoints.
        let objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> /Annots [5 0 R] >>",
                ),
            ),
            (4, content_stream("1 0 0 rg 20 20 40 40 re f")),
            (
                5,
                text_object(
                    "<< /Type /Annot /Subtype /Highlight /Rect [64 35 89 60] /QuadPoints [64 60 89 60 64 35 89 35] /C [1 1 0] /Contents (sample highlight) >>",
                ),
            ),
        ];
        let report = import_pdf_report(&build_pdf(&objects, 1)).unwrap();
        report.document.validate().unwrap();
        assert!(report.warnings.is_empty(), "warnings={:?}", report.warnings);
        let rgba = render_page_rgba(&report.document, 100, 100);
        assert_eq!(pixel_rgb(&rgba, 100, 30, 60), [255, 0, 0]);
        assert_eq!(pixel_rgb(&rgba, 100, 70, 45), [255, 255, 0]);
        assert_eq!(pixel_rgb(&rgba, 100, 80, 50), [255, 255, 0]);
        assert_eq!(pixel_rgb(&rgba, 100, 10, 10), [255, 255, 255]);

        // Highlight blends with Multiply so black content underneath stays visible (not covered).
        let overlap_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> /Annots [5 0 R] >>",
                ),
            ),
            (4, content_stream("0 0 0 rg 70 40 8 10 re f")),
            (
                5,
                text_object(
                    "<< /Type /Annot /Subtype /Highlight /Rect [64 35 89 60] /QuadPoints [64 60 89 60 64 35 89 35] /C [1 1 0] >>",
                ),
            ),
        ];
        let overlap_doc = import_pdf_report(&build_pdf(&overlap_objects, 1))
            .unwrap()
            .document;
        let overlap_rgba = render_page_rgba(&overlap_doc, 100, 100);
        assert_eq!(pixel_rgb(&overlap_rgba, 100, 74, 55), [0, 0, 0]);
        assert_eq!(pixel_rgb(&overlap_rgba, 100, 84, 55), [255, 255, 0]);

        // Annotation with explicit /AP /N appearance stream renders mapped into /Rect.
        let ap_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> /Annots [5 0 R] >>",
                ),
            ),
            (4, content_stream("")),
            (
                5,
                text_object(
                    "<< /Type /Annot /Subtype /Stamp /Rect [20 20 60 60] /AP << /N 6 0 R >> >>",
                ),
            ),
            (
                6,
                stream_object(
                    "/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << >>",
                    b"0 1 0 rg 0 0 10 10 re f",
                ),
            ),
        ];
        let ap_report = import_pdf_report(&build_pdf(&ap_objects, 1)).unwrap();
        assert!(
            ap_report.warnings.is_empty(),
            "warnings={:?}",
            ap_report.warnings
        );
        let ap_rgba = render_page_rgba(&ap_report.document, 100, 100);
        assert_eq!(pixel_rgb(&ap_rgba, 100, 40, 60), [0, 255, 0]);

        // Visible unsupported annotation without /AP emits explicit annotation warning (never silent).
        let unsupported_annot = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> /Annots [5 0 R 6 0 R] >>",
                ),
            ),
            (4, content_stream("")),
            (
                5,
                text_object("<< /Type /Annot /Subtype /Stamp /Rect [10 10 40 40] >>"),
            ),
            // Hidden annotation (/F 2) must not trigger warning or render.
            (
                6,
                text_object(
                    "<< /Type /Annot /Subtype /Highlight /F 2 /Rect [50 50 80 80] /C [1 1 0] >>",
                ),
            ),
        ];
        let unsup_report = import_pdf_report(&build_pdf(&unsupported_annot, 1)).unwrap();
        assert!(
            unsup_report.warnings.iter().any(|w| w.contains("批注")),
            "warnings={:?}",
            unsup_report.warnings
        );
    }

    #[test]
    fn issue_3157_tiling_pattern_type_1_colored_and_uncolored() {
        // 1. Colored tiling pattern (/PaintType 1)
        let colored_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
                ),
            ),
            (4, content_stream("/Pattern cs /P1 scn 10 10 80 80 re f")),
            (
                5,
                stream_object(
                    "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 20 20] /XStep 20 /YStep 20 /Resources << >>",
                    b"1 0 0 rg 0 0 10 20 re f",
                ),
            ),
        ];
        let colored_report = import_pdf_report(&build_pdf(&colored_objects, 1)).unwrap();
        colored_report.document.validate().unwrap();
        assert!(
            colored_report.warnings.is_empty(),
            "warnings={:?}",
            colored_report.warnings
        );
        let colored_rgba = render_page_rgba(&colored_report.document, 100, 100);
        assert_eq!(pixel_rgb(&colored_rgba, 100, 25, 40), [255, 0, 0]);
        assert_eq!(pixel_rgb(&colored_rgba, 100, 35, 40), [255, 255, 255]);
        assert_eq!(pixel_rgb(&colored_rgba, 100, 45, 40), [255, 0, 0]);
        assert_eq!(pixel_rgb(&colored_rgba, 100, 5, 40), [255, 255, 255]);

        // 2. Uncolored tiling pattern (/PaintType 2) with [/Pattern /DeviceRGB]
        let uncolored_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /ColorSpace << /Cs1 [/Pattern /DeviceRGB] >> /Pattern << /P1 5 0 R >> >> >>",
                ),
            ),
            (4, content_stream("/Cs1 cs 1 0 0 /P1 scn 10 10 80 80 re f")),
            (
                5,
                stream_object(
                    "/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 20 20] /XStep 20 /YStep 20 /Resources << >>",
                    b"0 0 10 20 re f",
                ),
            ),
        ];
        let uncolored_report = import_pdf_report(&build_pdf(&uncolored_objects, 1)).unwrap();
        uncolored_report.document.validate().unwrap();
        assert!(
            uncolored_report.warnings.is_empty(),
            "warnings={:?}",
            uncolored_report.warnings
        );
        let uncolored_rgba = render_page_rgba(&uncolored_report.document, 100, 100);
        assert_eq!(pixel_rgb(&uncolored_rgba, 100, 25, 40), [255, 0, 0]);
        assert_eq!(pixel_rgb(&uncolored_rgba, 100, 35, 40), [255, 255, 255]);
        assert_eq!(pixel_rgb(&uncolored_rgba, 100, 45, 40), [255, 0, 0]);

        // 3. Missing/unsupported pattern must warn explicitly and never silently fill solid black!
        let missing_pat_objects = vec![
            (1, text_object("<< /Type /Catalog /Pages 2 0 R >>")),
            (2, text_object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")),
            (
                3,
                text_object(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << >> >>",
                ),
            ),
            (
                4,
                content_stream("/Pattern cs /Missing scn 10 10 80 80 re f"),
            ),
        ];
        let missing_report = import_pdf_report(&build_pdf(&missing_pat_objects, 1)).unwrap();
        assert!(
            missing_report.warnings.iter().any(|w| w.contains("图案")),
            "warnings={:?}",
            missing_report.warnings
        );
        let missing_rgba = render_page_rgba(&missing_report.document, 100, 100);
        assert_eq!(pixel_rgb(&missing_rgba, 100, 25, 40), [255, 255, 255]);
    }
}
