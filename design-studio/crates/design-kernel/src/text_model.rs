//! Document-level text model: re-exports authored text value types from
//! `futureox-design-model` and binds scene-level validation and `TextMetrics`.
pub use futureox_design_model::text_types::*;

use crate::path::Path;
use crate::scene::{Document, Node};
use std::collections::BTreeMap;
use std::str::FromStr as _;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

/// Source font-axis positions shared by format adapters and render metadata.
pub(crate) const SOURCE_WEIGHT_AXES_BINDING: &str = "sourceWeightAxes";

pub fn sketch_source_names_by_node(document: &Document) -> BTreeMap<String, SketchSourceNames> {
    let mut names = BTreeMap::new();
    if let Some(system) = &document.design_system {
        if let Some(metadata) = system
            .sketch_containers
            .get("nodeMetadata")
            .and_then(serde_json::Value::as_object)
        {
            for (id, entry) in metadata {
                let raw = entry
                    .get("bindings")
                    .and_then(|bindings| bindings.get("sketchSourceFonts"))
                    .and_then(serde_json::Value::as_str);
                if let Some(source) = raw.and_then(|raw| serde_json::from_str(raw).ok()) {
                    names.insert(id.clone(), source);
                }
            }
        }
        for (id, source) in &system.font_sources {
            if names.contains_key(id) {
                continue;
            }
            let style = source
                .style
                .as_ref()
                .filter(|name| !source.resolved.contains(name.as_str()))
                .cloned();
            let runs: BTreeMap<String, String> = source
                .runs
                .iter()
                .filter(|(_, name)| !source.resolved.contains(name.as_str()))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            if style.is_none() && runs.is_empty() {
                continue;
            }
            names.insert(
                id.clone(),
                SketchSourceNames {
                    style,
                    runs,
                    fallbacks: Vec::new(),
                },
            );
        }
    }
    for node in document.nodes.values() {
        if node.kind != "text" || names.contains_key(&node.id) {
            continue;
        }
        if let Some(source) = SketchSourceNames::from_bindings(&node.bindings) {
            names.insert(node.id.clone(), source);
        }
    }
    names
}

enum GraphemeBoundaries<'a> {
    Ascii(&'a str),
    Unicode {
        graphemes: unicode_segmentation::Graphemes<'a>,
        boundary: usize,
    },
}

impl<'a> GraphemeBoundaries<'a> {
    fn new(text: &'a str) -> Self {
        if text.is_ascii() {
            Self::Ascii(text)
        } else {
            Self::Unicode {
                graphemes: text.graphemes(true),
                boundary: 0,
            }
        }
    }

    /// Monotonic membership check for cumulative UTF-16 grapheme boundaries.
    fn contains(&mut self, target: usize) -> bool {
        match self {
            Self::Ascii(text) => {
                let bytes = text.as_bytes();
                if target > bytes.len() {
                    return false;
                }
                target == 0
                    || target == bytes.len()
                    || !(bytes[target - 1] == b'\r' && bytes[target] == b'\n')
            }
            Self::Unicode {
                graphemes,
                boundary,
            } => {
                if target < *boundary {
                    return false;
                }
                while *boundary < target {
                    let Some(cluster) = graphemes.next() else {
                        return false;
                    };
                    *boundary += cluster.encode_utf16().count();
                }
                *boundary == target
            }
        }
    }
}

#[derive(Clone, Copy)]
enum RunColorValidation {
    Policy(Option<crate::color::ColorSettings>),
    SyntaxOnly,
}

/// Sync underline and strikethrough decorations across the full text extent,
/// inserting gap runs when an instance overrides a text style onto a layer
/// whose master has empty or partial `text_runs`.
pub(crate) fn sync_text_run_decorations(
    runs: &mut crate::scene::ColdNodeVec<TextRun>,
    utf16_len: usize,
    underline: bool,
    strikethrough: bool,
) {
    for run in runs.iter_mut() {
        run.underline = underline;
        run.strikethrough = strikethrough;
    }
    if (!underline && !strikethrough) || utf16_len == 0 {
        return;
    }
    if runs.is_empty() {
        runs.push(TextRun {
            start: 0,
            end: utf16_len,
            underline,
            strikethrough,
            ..Default::default()
        });
        return;
    }
    let mut cursor = 0usize;
    let mut gaps = Vec::new();
    for run in runs.iter() {
        if run.start > cursor {
            gaps.push((cursor, run.start.min(utf16_len)));
        }
        cursor = cursor.max(run.end);
    }
    if cursor < utf16_len {
        gaps.push((cursor, utf16_len));
    }
    if !gaps.is_empty() {
        for (start, end) in gaps {
            if start < end {
                runs.push(TextRun {
                    start,
                    end,
                    underline,
                    strikethrough,
                    ..Default::default()
                });
            }
        }
        runs.sort_by_key(|run| run.start);
    }
}

pub fn validate_node(node: &Node) -> Result<(), String> {
    validate_node_with_color(node, None)
}

pub(crate) fn validate_node_with_color(
    node: &Node,
    color_management: Option<crate::color::ColorSettings>,
) -> Result<(), String> {
    validate_node_inner(node, RunColorValidation::Policy(color_management))
}

pub(crate) fn validate_node_for_layout(node: &Node) -> Result<(), String> {
    validate_node_inner(node, RunColorValidation::SyntaxOnly)
}

fn validate_node_inner(node: &Node, color_validation: RunColorValidation) -> Result<(), String> {
    if let Some(style) = &node.text_style {
        style.validate()?;
    }
    let text_units = if node.text.is_ascii() { node.text.len() } else { node.text.encode_utf16().count() };
    if text_units > crate::capacity::text_code_units_limit() || node.text_runs.len() > 4096 {
        return Err("Text budget exceeded".into());
    }
    if node.text_runs.is_empty() {
        return Ok(());
    }
    let mut boundaries = GraphemeBoundaries::new(&node.text);
    let mut end = 0;
    for run in &node.text_runs {
        if let Some(p) = &run.paragraph {
            p.validate()?;
        }
        if run
            .baseline_offset
            .is_some_and(|v| !v.is_finite() || v.abs() > 4096.)
        {
            return Err("Invalid text baseline offset".into());
        }
        if run.start < end
            || run
                .variations
                .as_deref()
                .is_some_and(|axes| !valid_run_variations(axes))
            || run.features.as_deref().is_some_and(|fs| {
                fs.len() > 16
                    || fs
                        .iter()
                        .any(|f| futureox_design_text::Feature::from_str(f).is_err())
            })
            || run
                .link
                .as_ref()
                .is_some_and(|s| !crate::prototype::valid_text_link_url(s))
            || run.start >= run.end
            || !boundaries.contains(run.start)
            || !boundaries.contains(run.end)
            || run.font_id.as_ref().is_some_and(|id| !valid_font_id(id))
            || run
                .font_size
                .is_some_and(|v| !v.is_finite() || !(1. ..=4096.).contains(&v))
            || run
                .weight
                .is_some_and(|v| !v.is_finite() || !(1. ..=1000.).contains(&v))
            || run
                .letter_spacing
                .is_some_and(|v| !v.is_finite() || v.abs() > 1000.)
            || run
                .line_height
                .is_some_and(|v| !v.is_finite() || !(0.1..=10.).contains(&v))
        {
            return Err("Invalid text style range or grapheme boundary".into());
        }
        if let Some(color) = &run.color {
            match color_validation {
                RunColorValidation::Policy(color_management) => {
                    crate::color::pixel(color_management, color, 1.)
                        .map_err(|err| format!("Invalid text run color: {err}"))?;
                }
                RunColorValidation::SyntaxOnly => {
                    crate::color::parse(color, crate::color::ColorSpace::Srgb)
                        .map_err(|err| format!("Invalid text run color: {err}"))?;
                }
            }
        }
        end = run.end;
    }
    Ok(())
}

/// Text-measurement seam implemented by the font engine's `Fonts`.
pub trait TextMetrics {
    fn measure_text(&self, node: &Node, width: Option<f64>) -> Result<TextSize, String>;
    fn first_text_baseline(&self, node: &Node) -> Result<Option<f64>, String>;
    fn text_outline(&self, node: &Node) -> Result<Arc<Path>, String>;
    fn with_resources(&self, resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
    fn from_resources(resources: &BTreeMap<String, FontResource>) -> Result<Self, String>
    where
        Self: Sized;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node_with_runs(text: &str, runs: serde_json::Value) -> Node {
        serde_json::from_value(json!({
            "id": "t",
            "kind": "text",
            "width": 100.,
            "height": 20.,
            "text": text,
            "textRuns": runs
        }))
        .unwrap()
    }

    fn run(start: usize, end: usize) -> serde_json::Value {
        json!({"start": start, "end": end})
    }

    #[test]
    fn grapheme_boundary_cursor_matches_unicode_segmentation() {
        for text in [
            "",
            "abc",
            "\r\n",
            "a\r\nb",
            "\r\n\x00\r\n",
            "e\u{301}",
            "a\u{1F469}\u{200D}\u{1F4BB}b",
            "\u{1F1FA}\u{1F1F8}",
            "e\u{301}\r\n\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}x",
            "\u{0915}\u{094D}\u{0937}",
        ] {
            let mut boundaries = std::collections::BTreeSet::from([0]);
            let mut at = 0;
            for cluster in text.graphemes(true) {
                at += cluster.encode_utf16().count();
                boundaries.insert(at);
            }
            let mut cursor = GraphemeBoundaries::new(text);
            let total = text.encode_utf16().count();
            for pos in 0..=total + 2 {
                assert_eq!(
                    cursor.contains(pos),
                    boundaries.contains(&pos),
                    "text {text:?} boundary at {pos}"
                );
            }
        }
    }

    #[test]
    fn validates_crlf_as_one_grapheme_cluster() {
        assert!(
            validate_node(&node_with_runs(
                "a\r\nb",
                json!([run(0, 1), run(1, 3), run(3, 4)])
            ))
            .is_ok()
        );
        for invalid in [json!([run(0, 2)]), json!([run(1, 2)]), json!([run(2, 4)])] {
            assert_eq!(
                validate_node(&node_with_runs("a\r\nb", invalid)).unwrap_err(),
                "Invalid text style range or grapheme boundary"
            );
        }
        assert!(validate_node(&node_with_runs("\r\n", json!([run(0, 2)]))).is_ok());
        assert!(validate_node(&node_with_runs("\r\n", json!([run(0, 1)]))).is_err());
        assert!(validate_node(&node_with_runs("\r\n", json!([run(1, 2)]))).is_err());
    }

    #[test]
    fn validates_combining_and_zwj_clusters_as_atomic_boundaries() {
        let combining = "e\u{301}x";
        assert!(validate_node(&node_with_runs(combining, json!([run(0, 1)]))).is_err());
        assert!(validate_node(&node_with_runs(combining, json!([run(1, 3)]))).is_err());
        assert!(validate_node(&node_with_runs(combining, json!([run(0, 2), run(2, 3)]))).is_ok());

        let zwj = "a\u{1F469}\u{200D}\u{1F4BB}b";
        assert!(validate_node(&node_with_runs(zwj, json!([run(0, 2)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(1, 3)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(1, 5)]))).is_err());
        assert!(validate_node(&node_with_runs(zwj, json!([run(2, 6)]))).is_err());
        assert!(
            validate_node(&node_with_runs(
                zwj,
                json!([run(0, 1), run(1, 6), run(6, 7)])
            ))
            .is_ok()
        );
    }

    #[test]
    fn rejects_overlong_out_of_range_and_non_monotonic_runs() {
        for invalid in [
            json!([run(0, 4)]),
            json!([run(2, 4)]),
            json!([run(3, 4)]),
            json!([run(4, 5)]),
            json!([run(1, 3), run(2, 3)]),
            json!([run(1, 2), run(0, 1)]),
            json!([run(0, 2), run(0, 2)]),
            json!([run(2, 2)]),
            json!([run(2, 1)]),
        ] {
            assert_eq!(
                validate_node(&node_with_runs("abc", invalid)).unwrap_err(),
                "Invalid text style range or grapheme boundary"
            );
        }
        assert!(validate_node(&node_with_runs("abc", json!([run(0, 3)]))).is_ok());
        assert!(validate_node(&node_with_runs("abc", json!([run(0, 1), run(1, 2)]))).is_ok());
    }

    #[test]
    fn paragraph_validation_error_precedes_range_checks_in_run_order() {
        let invalid_paragraph = json!({"align": "middle"});
        let node = node_with_runs(
            "abc",
            json!([{"start": 0, "end": 9, "paragraph": invalid_paragraph}]),
        );
        assert_eq!(validate_node(&node).unwrap_err(), "Invalid paragraph style");

        let node = node_with_runs(
            "abc",
            json!([
                {"start": 0, "end": 9},
                {"start": 0, "end": 1, "paragraph": invalid_paragraph}
            ]),
        );
        assert_eq!(
            validate_node(&node).unwrap_err(),
            "Invalid text style range or grapheme boundary"
        );

        let node = node_with_runs(
            "abc",
            json!([{"start": 0, "end": 3, "paragraph": {"align": "center"}}]),
        );
        assert!(validate_node(&node).is_ok());
    }

    fn p3_managed_document(encoded_p3: bool) -> serde_json::Value {
        let mut doc = json!({
            "schemaVersion": 39,
            "id": "issue-6784-p3-richtext",
            "name": "P3 Rich Text",
            "colorManagement": if encoded_p3 {
                json!({
                    "documentSpace": "display-p3",
                    "compositingSpace": "display-p3",
                    "referenceWhiteNits": 203,
                    "peakLuminanceNits": 203
                })
            } else {
                json!({
                    "documentSpace": "display-p3",
                    "referenceWhiteNits": 203,
                    "peakLuminanceNits": 1000
                })
            },
            "pages": [{
                "id": "p",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["r", "t"]
            }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 40.0,
                    "height": 20.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 80.0],
                    "fills": [{"kind": "solid", "color": "color(display-p3 0.2 0.7 0.3)"}]
                },
                "t": {
                    "id": "t",
                    "kind": "text",
                    "width": 280.0,
                    "height": 48.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 12.0],
                    "text": "Hello World!",
                    "fontSize": 24.0,
                    "fills": [{"kind": "solid", "color": "#111111"}],
                    "textStyle": {"fontId": "default", "wrap": false},
                    "textRuns": [
                        {
                            "start": 0,
                            "end": 5,
                            "color": "color(display-p3 0.91748756 0.20028681 0.13856059)"
                        },
                        {
                            "start": 6,
                            "end": 11,
                            "color": "color(srgb 0.1 0.45 0.95 / 0.85)"
                        }
                    ]
                }
            }
        });
        if !encoded_p3 {
            doc["rasterProfile"] = json!("figma");
        }
        doc
    }

    #[test]
    fn display_p3_and_srgb_rich_text_passes_all_seven_kernel_paths() {
        const P3_RED: &str = "color(display-p3 0.91748756 0.20028681 0.13856059)";
        const SRGB_BLUE: &str = "color(srgb 0.1 0.45 0.95 / 0.85)";
        let font_bytes = include_bytes!("../tests/RobotoMono-Regular.ttf");

        for encoded_p3 in [false, true] {
            let doc_json = p3_managed_document(encoded_p3).to_string();
            let mut engine = crate::Engine::new();
            engine.load_font(font_bytes).unwrap();
            engine
                .load_document(&doc_json)
                .expect("managed Display P3 doc with rich-text runs must load");

            let opts_json = json!({
                "pageId": "p",
                "width": 320,
                "height": 120,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}
            });
            let opts: crate::RenderOptions = serde_json::from_value(opts_json.clone()).unwrap();
            let text_node = engine.source_doc.as_ref().unwrap().nodes["t"].clone();

            // 1. render_rgba (`render_exact`)
            let rgba = engine
                .render_exact(&opts)
                .expect("render_rgba must succeed on Display P3 rich text");
            assert_eq!(rgba.len(), 320 * 120 * 4);
            let mut has_p3_red_ink = false;
            let mut has_srgb_blue_ink = false;
            for y in 12..60 {
                for x in 10..260 {
                    let i = (y * 320 + x) * 4;
                    let (r, g, b) = (rgba[i], rgba[i + 1], rgba[i + 2]);
                    if r > 150 && r > b.saturating_add(40) && r > g.saturating_add(40) {
                        has_p3_red_ink = true;
                    }
                    if b > 150 && b > r.saturating_add(40) {
                        has_srgb_blue_ink = true;
                    }
                }
            }
            assert!(
                has_p3_red_ink,
                "expected painted Display P3 red rich-text glyphs (encoded_p3={encoded_p3})"
            );
            assert!(
                has_srgb_blue_ink,
                "expected painted sRGB blue rich-text glyphs (encoded_p3={encoded_p3})"
            );

            // 2. compile_gpu & compile_gpu_packet_request
            let compiled = engine
                .compile_gpu(&opts)
                .expect("compile_gpu must succeed on Display P3 rich text");
            let packet = compiled
                .into_packet()
                .expect("compile_gpu packet encoding must succeed");
            assert!(!packet.is_empty());
            let request_packet = engine
                .compile_gpu_packet_request(&opts_json.to_string())
                .expect("compile_gpu_packet_request must succeed");
            assert!(!request_packet.is_empty());

            // 3. render_png (default sRGB + explicit Display P3 output)
            let png = engine
                .render_png(&opts)
                .expect("render_png must succeed on Display P3 rich text");
            assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
            let p3_png_opts: crate::RenderOptions = serde_json::from_value(json!({
                "pageId": "p",
                "width": 320,
                "height": 120,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                "colorOutput": {"space": "display-p3", "toneMap": "clip"}
            }))
            .unwrap();
            let p3_png = engine
                .render_png(&p3_png_opts)
                .expect("render_png with Display P3 output must succeed");
            assert!(p3_png.starts_with(b"\x89PNG\r\n\x1a\n"));

            // 4. svg_paths (both via engine fonts and standalone Fonts)
            let svg = crate::export::svg_paths(&text_node, &engine.fonts)
                .expect("svg_paths must succeed on Display P3 rich text");
            assert!(!svg.fill.is_empty());
            let mut standalone_fonts = crate::font::Fonts::new();
            standalone_fonts.load(font_bytes).unwrap();
            let standalone_svg = crate::export::svg_paths(&text_node, &standalone_fonts)
                .expect("standalone svg_paths must succeed on Display P3 rich text");
            assert_eq!(standalone_svg.fill, svg.fill);

            // 5. text_layout (+ editing_layout, node_measure, measurement, caret_at, hit_caret)
            let layout = engine
                .fonts
                .node_layout(&text_node, crate::font::node_wrap_limit(&text_node))
                .expect("text_layout must succeed on Display P3 rich text");
            assert!(!layout.glyphs.is_empty());
            assert!(
                layout.spans.iter().any(|s| s.color.as_deref() == Some(P3_RED)),
                "text_layout spans must preserve Display P3 run color"
            );
            assert!(
                layout
                    .spans
                    .iter()
                    .any(|s| s.color.as_deref() == Some(SRGB_BLUE)),
                "text_layout spans must preserve CSS Color 4 sRGB run color"
            );
            let editing = engine
                .fonts
                .editing_layout(&text_node)
                .expect("editing_layout must succeed on Display P3 rich text");
            assert_eq!(editing.lines.len(), layout.lines.len());
            let measured = engine
                .fonts
                .node_measure(&text_node, None)
                .expect("node_measure must succeed on Display P3 rich text");
            assert!(measured.width > 0.0 && measured.height > 0.0);
            assert!(
                engine
                    .fonts
                    .node_text_measurement(&text_node)
                    .expect("node_text_measurement must succeed")
                    .is_some()
            );
            let caret = engine
                .fonts
                .caret_at(&text_node, 5)
                .expect("caret_at must succeed on Display P3 rich text");
            let hit = engine
                .fonts
                .hit_caret(&text_node, caret.x, caret.y + caret.height * 0.5)
                .expect("hit_caret must succeed on Display P3 rich text");
            assert_eq!(hit, 5);

            // 6. export_pdf_vector
            let pdf = engine
                .export_pdf_vector(&opts)
                .expect("export_pdf_vector must succeed on Display P3 rich text");
            assert!(pdf.starts_with(b"%PDF-1.7"));
            assert!(
                pdf.windows(b"/ICCBased".len()).any(|w| w == b"/ICCBased"),
                "Display P3 PDF vector export should embed an ICCBased profile"
            );

            // 7. patch_node_text_utf8 (`patch_text_node_utf8`) + post-splice re-render/export
            crate::patch_text_node_utf8(&mut engine, "t", 5, 5, " P3")
                .expect("patch_text_node_utf8 must succeed on Display P3 rich text");
            let patched = &engine.source_doc.as_ref().unwrap().nodes["t"];
            assert_eq!(patched.text, "Hello P3 World!");
            assert_eq!(patched.text_runs.len(), 2);
            assert_eq!((patched.text_runs[0].start, patched.text_runs[0].end), (0, 8));
            assert_eq!(patched.text_runs[0].color.as_deref(), Some(P3_RED));
            assert_eq!(
                (patched.text_runs[1].start, patched.text_runs[1].end),
                (9, 14)
            );
            assert_eq!(patched.text_runs[1].color.as_deref(), Some(SRGB_BLUE));
            assert!(engine.render_exact(&opts).is_ok());
            assert!(engine.compile_gpu(&opts).is_ok());
            assert!(engine.render_png(&opts).is_ok());
            assert!(engine.export_pdf_vector(&opts).is_ok());

            // Standalone layout::resolve on a Display P3 auto-layout hug text node
            let mut hug_doc: Document = serde_json::from_value(p3_managed_document(encoded_p3))
                .unwrap();
            hug_doc.nodes.get_mut("t").unwrap().sizing = Some(
                serde_json::from_value(json!({"width": "hug", "height": "hug"})).unwrap(),
            );
            crate::layout::resolve(&mut hug_doc, &standalone_fonts)
                .expect("layout::resolve must succeed on Display P3 rich text");
        }
    }

    #[test]
    fn unmanaged_document_and_invalid_colors_fail_closed_with_distinct_color_error() {
        let p3_settings = crate::color::ColorSettings {
            document_space: crate::color::ColorSpace::DisplayP3,
            ..crate::color::ColorSettings::default()
        };
        let font_bytes = include_bytes!("../tests/RobotoMono-Regular.ttf");
        let mut fonts = crate::font::Fonts::new();
        fonts.load(font_bytes).unwrap();

        // Unmanaged document (`colorManagement: None`) rejects Display P3 and extended sRGB run colors
        // with an explicit color error, NOT the misleading grapheme-boundary error.
        for wide_color in [
            "color(display-p3 1 0 0)",
            "color(display-p3 0.91748756 0.20028681 0.13856059)",
            "color(srgb 1.5 0 0)",
        ] {
            let p3_node = node_with_runs("Hello", json!([{"start": 0, "end": 5, "color": wide_color}]));
            let err = validate_node(&p3_node).unwrap_err();
            assert!(
                err.starts_with("Invalid text run color:") && err.contains("Unmanaged color"),
                "unexpected error for {wide_color}: {err}"
            );
            assert_ne!(err, "Invalid text style range or grapheme boundary");
            assert!(validate_node_with_color(&p3_node, Some(p3_settings)).is_ok());

            let mut unmanaged_doc = p3_managed_document(false);
            unmanaged_doc.as_object_mut().unwrap().remove("colorManagement");
            unmanaged_doc.as_object_mut().unwrap().remove("rasterProfile");
            unmanaged_doc["nodes"]["r"]["fills"][0]["color"] = json!("#336699");
            unmanaged_doc["nodes"]["t"]["textRuns"] =
                json!([{"start": 0, "end": 5, "color": wide_color}]);
            let mut parsed: Document = serde_json::from_value(unmanaged_doc.clone()).unwrap();
            let doc_err = parsed.validate().unwrap_err();
            assert!(
                doc_err.starts_with("Invalid text run color:")
                    && doc_err.contains("Unmanaged color"),
                "unexpected doc.validate error for {wide_color}: {doc_err}"
            );
            let mut engine = crate::Engine::new();
            engine.load_font(font_bytes).unwrap();
            let load_err = engine.load_document(&unmanaged_doc.to_string()).unwrap_err();
            assert!(
                load_err.starts_with("Invalid text run color:")
                    && load_err.contains("Unmanaged color"),
                "unexpected load_document error for {wide_color}: {load_err}"
            );
            let expand_err = crate::font::expand_rich_text(&mut parsed, &fonts).unwrap_err();
            assert!(
                expand_err.starts_with("Invalid text run color:")
                    && expand_err.contains("Unmanaged color"),
                "expand_rich_text must fail closed on unmanaged wide-gamut run color: {expand_err}"
            );
        }

        // Applying a patch that adds a P3 run color to a loaded unmanaged document must fail closed.
        let mut base_unmanaged = p3_managed_document(false);
        base_unmanaged
            .as_object_mut()
            .unwrap()
            .remove("colorManagement");
        base_unmanaged
            .as_object_mut()
            .unwrap()
            .remove("rasterProfile");
        base_unmanaged["nodes"]["r"]["fills"][0]["color"] = json!("#336699");
        base_unmanaged["nodes"]["t"]["textRuns"] =
            json!([{"start": 0, "end": 5, "color": "color(srgb 0.2 0.4 0.8 / 0.5)"}]);
        let mut engine = crate::Engine::new();
        engine.load_font(font_bytes).unwrap();
        engine
            .load_document(&base_unmanaged.to_string())
            .expect("bounded sRGB color() run must remain valid in unmanaged docs");
        let mut patched_node = engine.source_doc.as_ref().unwrap().nodes["t"].clone();
        patched_node.text_runs[0].color = Some("color(display-p3 1 0 0)".into());
        let mut patch = crate::editing::DocumentPatch::default();
        patch.nodes.insert("t".into(), Some(patched_node));
        let patch_err = engine.apply_document_patch(&patch).unwrap_err();
        assert!(
            patch_err.contains("Invalid text run color:")
                && patch_err.contains("Unmanaged color"),
            "patch adding P3 run color to unmanaged doc must fail closed: {patch_err}"
        );
        assert_eq!(
            engine.source_doc.as_ref().unwrap().nodes["t"].text_runs[0]
                .color
                .as_deref(),
            Some("color(srgb 0.2 0.4 0.8 / 0.5)"),
            "rejected unmanaged P3 patch must leave loaded document untouched"
        );

        // Malformed CSS colors must fail closed everywhere, even on managed Display P3 documents
        // and pure layout/geometry entrypoints.
        for bad_color in [
            "not-a-color",
            "#12345",
            "color(bogus 1 0 0)",
            "color(display-p3 1 0 0 / 2)",
            "color(display-p3 NaN 0 0)",
        ] {
            let bad_node = node_with_runs("Hello", json!([{"start": 0, "end": 5, "color": bad_color}]));
            for err in [
                validate_node(&bad_node).unwrap_err(),
                validate_node_with_color(&bad_node, Some(p3_settings)).unwrap_err(),
                validate_node_for_layout(&bad_node).unwrap_err(),
                fonts.node_layout(&bad_node, None).err().expect("node_layout must reject invalid color"),
                fonts.node_measure(&bad_node, None).err().expect("node_measure must reject invalid color"),
                fonts.node_path(&bad_node).unwrap_err(),
                fonts.caret_at(&bad_node, 0).unwrap_err(),
                fonts.hit_caret(&bad_node, 0.0, 0.0).unwrap_err(),
                crate::export::svg_paths(&bad_node, &fonts)
                    .err()
                    .expect("svg_paths must reject invalid color"),
            ] {
                assert!(
                    err.starts_with("Invalid text run color:"),
                    "expected distinct color error for {bad_color}, got: {err}"
                );
                assert_ne!(err, "Invalid text style range or grapheme boundary");
            }
        }

        // Genuine grapheme/range boundary violations still fail closed with the range/grapheme error
        // even when carrying a valid Display P3 run color.
        let bad_grapheme = node_with_runs(
            "e\u{301}x",
            json!([{"start": 0, "end": 1, "color": "color(display-p3 1 0 0)"}]),
        );
        assert_eq!(
            validate_node_with_color(&bad_grapheme, Some(p3_settings)).unwrap_err(),
            "Invalid text style range or grapheme boundary"
        );
        assert_eq!(
            fonts
                .node_layout(&bad_grapheme, None)
                .err()
                .expect("node_layout must reject invalid grapheme boundary"),
            "Invalid text style range or grapheme boundary"
        );
        assert_eq!(
            crate::export::svg_paths(&bad_grapheme, &fonts)
                .err()
                .expect("svg_paths must reject invalid grapheme boundary"),
            "Invalid text style range or grapheme boundary"
        );

        // Splicing into a managed P3 text node in a way that leaves a run ending
        // inside a CRLF grapheme cluster must fail closed with the grapheme error.
        let mut crlf_doc = p3_managed_document(false);
        crlf_doc["nodes"]["t"]["text"] = json!("\rx");
        crlf_doc["nodes"]["t"]["textRuns"] = json!([
            {"start": 0, "end": 1, "color": "color(display-p3 1 0 0)"},
            {"start": 1, "end": 2, "color": "color(srgb 0 0 1)"}
        ]);
        let mut p3_engine = crate::Engine::new();
        p3_engine.load_font(font_bytes).unwrap();
        p3_engine.load_document(&crlf_doc.to_string()).unwrap();
        let splice_err = crate::patch_text_node_utf8(&mut p3_engine, "t", 1, 2, "\n").unwrap_err();
        assert_eq!(splice_err, "Invalid text style range or grapheme boundary");
    }
}
