use crate::{
    pdf_export::{PdfBookPageSpec, encode_pdf_vector, encode_pdf_vector_pages},
    scene::Document,
    shader::SHADER_CODE_LAYER_SCHEMA,
};
use serde_json::{Value, json};

const DEFAULT_GRADIENT_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let rgb = mix(vec3<f32>(1.0, 0.2, 0.2), vec3<f32>(0.2, 0.4, 1.0), uv.x);\n\
    return vec4<f32>(rgb, 1.0);\n\
}\n";

const SWITCH_WGSL: &str = "\
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n\
    let idx = i32(floor(uv.x * 2.0));\n\
    switch (idx) {\n\
        case 0: { return vec4<f32>(1.0, 0.2, 0.2, 1.0); }\n\
        default: { return vec4<f32>(0.2, 0.4, 1.0, 1.0); }\n\
    }\n\
}\n";

fn shader_def(id: &str, source: &str) -> Value {
    json!({
        "id": id,
        "name": "PDF Shader",
        "language": "wgsl",
        "entryPoint": "main",
        "source": source,
    })
}

fn parse_doc(value: Value) -> Document {
    let doc: Document = serde_json::from_value(value).expect("valid PDF shader document");
    doc.validate().expect("schema 44 validation");
    doc
}

#[test]
fn encode_pdf_vector_and_pages_bake_shader_fill_and_stroke_cleanly() {
    let doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "pdf-shader",
        "name": "PDF Shader Export",
        "pages": [{"id": "p", "name": "Page 1", "children": ["frame"], "background": "#ffffff"}],
        "nodes": {
            "frame": {
                "id": "frame", "name": "Artboard", "kind": "frame",
                "width": 240, "height": 180,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "children": ["fillRect", "strokeRect"]
            },
            "fillRect": {
                "id": "fillRect", "name": "Shader Fill", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 16, 16], "width": 100, "height": 80,
                "fills": [{"kind": "shader", "color": "#000000", "shader": shader_def("pdf-fill", DEFAULT_GRADIENT_WGSL)}]
            },
            "strokeRect": {
                "id": "strokeRect", "name": "Shader Stroke", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 132, 16], "width": 80, "height": 60,
                "fills": [],
                "strokes": [{"width": 4, "align": "center", "paint": {"kind": "shader", "color": "#000000", "shader": shader_def("pdf-stroke", DEFAULT_GRADIENT_WGSL)}}]
            }
        }
    }));

    let pdf = encode_pdf_vector(&doc, "p", 240., 180., Some("#ffffff"))
        .expect("vector PDF export must bake shader fill & stroke instead of throwing Unsupported paint kind shader");
    assert!(pdf.starts_with(b"%PDF-"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype /Image"), "baked shader fill must emit image XObject");

    let book = encode_pdf_vector_pages(
        &doc,
        &[PdfBookPageSpec {
            page_id: "p".into(),
            node_ids: vec!["frame".into()],
            origin_x: 0.,
            origin_y: 0.,
            width: 240.,
            height: 180.,
            background: Some("#ffffff".into()),
            ..PdfBookPageSpec::default()
        }],
    )
    .expect("booklet PDF export must succeed for frame containing shader fill");
    assert!(book.starts_with(b"%PDF-"));
    assert!(String::from_utf8_lossy(&book).contains("/Subtype /Image"));
}

#[test]
fn encode_pdf_vector_fails_closed_for_unevaluable_shader_and_shader_effects() {
    // 1. Unevaluable WGSL shader fill fails closed with raster-PDF guidance (never `Unsupported paint kind shader`).
    let switch_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "pdf-switch",
        "name": "Switch Shader",
        "pages": [{"id": "p", "name": "Page 1", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "name": "Switch Rect", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "shader", "color": "#000000", "shader": shader_def("sw", SWITCH_WGSL)}]
            }
        }
    }));
    let switch_err = encode_pdf_vector(&switch_doc, "p", 100., 80., None).unwrap_err();
    assert!(
        switch_err.contains("Use a raster PDF"),
        "expected raster PDF fallback error, got: {switch_err}"
    );
    assert!(!switch_err.contains("Unsupported paint kind"));

    // 2. Visible shader effect fails closed asking for raster PDF.
    let fx_doc = parse_doc(json!({
        "schemaVersion": SHADER_CODE_LAYER_SCHEMA,
        "id": "pdf-fx",
        "name": "FX Shader",
        "pages": [{"id": "p", "name": "Page 1", "children": ["r"], "background": "#ffffff"}],
        "nodes": {
            "r": {
                "id": "r", "name": "FX Rect", "kind": "rectangle",
                "width": 100, "height": 80,
                "fills": [{"kind": "solid", "color": "#2563eb"}],
                "effects": [{"kind": "shader", "visible": true, "opacity": 0.6, "color": "#000000", "shader": shader_def("fx", DEFAULT_GRADIENT_WGSL)}]
            }
        }
    }));
    let fx_err = encode_pdf_vector(&fx_doc, "p", 100., 80., None).unwrap_err();
    assert!(
        fx_err.contains("Use a raster PDF"),
        "expected raster PDF error for visible shader effect, got: {fx_err}"
    );
}
