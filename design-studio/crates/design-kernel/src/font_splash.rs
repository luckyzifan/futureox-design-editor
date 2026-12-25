//! Device-pixel text masks for Sketch line boxes.
//!
//! Poppler 24.02 rasterizes the Quartz text-preview PDF with FreeType's
//! grayscale rasterizer (`FT_LOAD_NO_HINTING`), snaps each glyph's horizontal
//! device origin to a quarter pixel by truncation, and drops the vertical
//! fraction. The analytic area program then covers those masks, so CPU and
//! WebGPU stay on the same coverage formula. Layout positions are unchanged.
use crate::math::{Point, Transform};
use crate::path::Contour;
use crate::scene::{Document, Node};
use std::sync::Arc;

const MAX_MASK_PIXELS: usize = 2_000_000;

struct Stamp {
    left: i32,
    top: i32,
    width: i32,
    rows: i32,
    coverage: Arc<[u8]>,
}

fn rasterize_glyph(
    bytes: &Arc<Vec<u8>>,
    digest: [u8; 32],
    index: u32,
    glyph: u32,
    size_px: f64,
    x_frac: i32,
) -> Option<Stamp> {
    let bitmap = splash_glyph::rasterize(bytes, digest, index, glyph, size_px, x_frac)?;
    Some(Stamp {
        left: bitmap.left,
        top: bitmap.top,
        width: bitmap.width,
        rows: bitmap.rows,
        coverage: bitmap.coverage,
    })
}

fn axis_scale(matrix: Transform) -> Option<f64> {
    let [a, b, c, d, _, _] = matrix.0;
    if b.abs() > 1e-9 || c.abs() > 1e-9 || a <= 1e-4 || d <= 1e-4 {
        return None;
    }
    if (a - d).abs() > 1e-4 * a.max(d) || a > 128. {
        return None;
    }
    Some(a)
}

fn sketch_line_box(node: &Node) -> bool {
    node.kind == "text" && sketch_mask_metrics(node)
}

/// Line-box metrics that Quartz previewed with a FreeType grayscale mask.
/// Derived paint turns the text layer into a group, so this does not require
/// `kind == "text"`.
fn sketch_mask_metrics(node: &Node) -> bool {
    let Some(style) = node.text_style.as_ref() else {
        return false;
    };
    node.text_path.is_none()
        && style.writing_mode != "vertical"
        && (matches!(
            style.line_box_baseline.as_str(),
            "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
        ) || (style.line_height_auto && (style.line_height - 1.35).abs() <= 1e-9))
}

fn sketch_authored_text(doc: &Document, source: &Node) -> bool {
    crate::interop::sketch_binding(doc, source, "sketchLineSpacingBehaviour").is_some()
        || crate::interop::sketch_binding(doc, source, "sketchSourceStyleFontDescriptor").is_some()
        || source.text_style.as_ref().is_some_and(|style| {
            matches!(
                style.line_box_baseline.as_str(),
                "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
            )
        })
}

/// A full-range native text color becomes one derived vector span. Keep that
/// span's existing paint and let its analytic geometry use the source glyphs.
/// Unspecified Sketch line boxes store no spacing binding; the plain style
/// font receipt is what still marks them as the native text that Quartz drew.
pub(crate) fn derived_span_source<'a>(doc: &Document, source: &'a Node) -> Option<&'a Node> {
    let [span_id] = source.children.as_slice() else {
        return None;
    };
    // Same-color runs paint as one span. A bold marker plus a regular column
    // is still one mask; a second color is a different span and stays outlined.
    let color = source
        .text_runs
        .first()
        .and_then(|run| run.color.as_ref())?;
    let base_italic = source.text_style.as_deref().is_some_and(|s| s.italic);
    let mut covered = 0usize;
    for run in &source.text_runs {
        if run.start != covered
            || run.end <= run.start
            || run.underline
            || run.strikethrough
            || run.italic.unwrap_or(base_italic)
            || run.color.as_ref() != Some(color)
        {
            return None;
        }
        covered = run.end;
    }
    if covered != source.text.encode_utf16().count() {
        return None;
    }
    let span = doc.nodes.get(span_id)?;
    let [fill] = span.fills.as_slice() else {
        return None;
    };
    // Sketch can explicitly enable its default color controls on a text layer.
    // The adjustment is authored, but its identity matrix does not change coverage.
    let neutral_adjustments = source.effects.iter().all(|effect| {
        effect.kind == "color-controls"
            && effect.blend == "normal"
            && effect.opacity == 1.
            && effect
                .color_controls
                .is_some_and(|controls| controls.is_identity())
    });
    (source.derived_text_paint
        && source.kind == "group"
        && !source.clip
        && !source.mask
        && neutral_adjustments
        && source.opacity == 1.
        && source.blend == "normal"
        && sketch_mask_metrics(source)
        && sketch_authored_text(doc, source)
        && doc.color_management.is_none()
        && span.kind == "vector"
        && span.derived_path.is_some()
        && span.children.is_empty()
        && span.transform == Transform::default()
        && span.strokes.is_empty()
        && span.effects.is_empty()
        && fill.visible
        && fill.kind == "solid"
        && fill.opacity == 1.
        && fill.blend == "normal"
        && fill.color == *color
        && crate::color::pixel(None, color, 1.).is_ok_and(|pixel| pixel.0[3] == 1.))
    .then_some(source)
}

fn coverage_rects(
    mask: &[u8],
    origin_x: i32,
    origin_y: i32,
    width: i32,
    height: i32,
) -> Vec<Contour> {
    // The analytic area program integrates eight horizontal spans per pixel.
    // A full-width rectangle of height coverage/255 only hits a subset of
    // those spans, so the reconstructed coverage is a multiple of 1/8 and
    // can sit more than 16/255 away from the FreeType mask. A rectangle of
    // width coverage/255 and height 1 contributes that fraction on every
    // span, which is the mask byte on both the CPU and GPU area programs.
    let mut rects = Vec::new();
    for y in 0..height {
        for x in 0..width {
            let coverage = mask[(y * width + x) as usize];
            if coverage == 0 {
                continue;
            }
            let x0 = f64::from(origin_x + x);
            let y0 = f64::from(origin_y + y);
            let x1 = x0 + f64::from(coverage) / 255.0;
            rects.push(Contour {
                closed: true,
                points: vec![
                    Point::new(x0, y0),
                    Point::new(x1, y0),
                    Point::new(x1, y0 + 1.0),
                    Point::new(x0, y0 + 1.0),
                ],
            });
        }
    }
    rects
}

/// Replace a Sketch text fill with device rectangles whose area equals the
/// FreeType grayscale mask. `None` keeps the authored outlines.
pub(crate) fn sketch_device_mask(
    node: &Node,
    fonts: &crate::font::Fonts,
    matrix: Transform,
) -> Option<Vec<Contour>> {
    let base_italic = node.text_style.as_deref().is_some_and(|s| s.italic);
    if !sketch_line_box(node)
        || base_italic
        || node.text_runs.iter().any(|run| {
            run.color.is_some()
                || run.italic == Some(true)
                || run.weight.is_some_and(|weight| (weight - 400.).abs() > 0.5)
        })
    {
        return None;
    }
    device_mask_from_layout(node, fonts, matrix)
}

pub(crate) fn device_mask_from_layout(
    node: &Node,
    fonts: &crate::font::Fonts,
    matrix: Transform,
) -> Option<Vec<Contour>> {
    if node.text_style.as_deref().is_some_and(|s| s.italic)
        || node.text_runs.iter().any(|run| run.italic == Some(true))
    {
        return None;
    }
    let scale = axis_scale(matrix)?;
    let layout = fonts
        .node_measure(node, crate::font::node_wrap_limit(node))
        .ok()?;
    if layout.glyphs.is_empty()
        || !layout.list_markers.is_empty()
        || layout.glyphs.iter().any(|glyph| {
            glyph.path_transform.is_some()
                || glyph.has_variations()
                || glyph.width_scale != 1.0
                || glyph.height_scale != 1.0
                || glyph.ink_offset != Point::default()
                // The FreeType stamp uses the face's default instance. A
                // heavier run has to keep the variable/synthetic outline or
                // partial bold disappears on the analytic CPU path.
                || (glyph.weight - 400.).abs() > 0.5
        })
    {
        return None;
    }
    let align = node
        .text_style
        .as_ref()
        .map(|style| style.vertical_align.as_str())
        .unwrap_or("top");
    let offset = (node.height - layout.height).max(0.)
        * match align {
            "center" => 0.5,
            "bottom" => 1.0,
            _ => 0.0,
        };
    let mut stamps = Vec::with_capacity(layout.glyphs.len());
    let mut stamp_pixels = 0usize;
    for glyph in &layout.glyphs {
        let device = matrix.point(Point::new(glyph.x, glyph.y + offset));
        if !device.finite() {
            return None;
        }
        // Recover a quarter boundary displaced by arithmetic on exact font
        // units before truncating to FreeType's device subpixel phase.
        let boundary = (device.x * 4.).round() * 0.25;
        let x = if boundary.is_finite()
            && device.x < boundary
            && device.x.next_up().next_up() >= boundary
        {
            boundary
        } else {
            device.x
        };
        let x0 = x.floor();
        let y0 = device.y.floor();
        let frac = ((x - x0) * 4.0).floor();
        if !(0.0..4.0).contains(&frac) {
            return None;
        }
        let (bytes, index, digest) = fonts.owned_face_bytes(&glyph.font_id)?;
        let stamp = rasterize_glyph(
            &bytes,
            digest,
            index,
            u32::from(glyph.id),
            glyph.size * scale,
            frac as i32,
        )?;
        stamp_pixels = stamp_pixels.checked_add(stamp.coverage.len())?;
        if stamp_pixels > MAX_MASK_PIXELS {
            return None;
        }
        let left = (x0 as i32).saturating_add(stamp.left);
        let top = (y0 as i32).saturating_sub(stamp.top);
        stamps.push(Stamp { left, top, ..stamp });
    }
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    for stamp in &stamps {
        if stamp.width == 0 || stamp.rows == 0 {
            continue;
        }
        min_x = min_x.min(stamp.left);
        min_y = min_y.min(stamp.top);
        max_x = max_x.max(stamp.left.saturating_add(stamp.width));
        max_y = max_y.max(stamp.top.saturating_add(stamp.rows));
    }
    if min_x >= max_x || min_y >= max_y {
        return Some(Vec::new());
    }
    let width = max_x.saturating_sub(min_x);
    let height = max_y.saturating_sub(min_y);
    if width <= 0 || height <= 0 || i64::from(width) * i64::from(height) > MAX_MASK_PIXELS as i64 {
        return None;
    }
    let mut mask = vec![0u8; (width as usize) * (height as usize)];
    for stamp in &stamps {
        for row in 0..stamp.rows {
            for col in 0..stamp.width {
                let src = stamp.coverage[(row * stamp.width + col) as usize];
                if src == 0 {
                    continue;
                }
                let x = stamp.left + col - min_x;
                let y = stamp.top + row - min_y;
                if x < 0 || y < 0 || x >= width || y >= height {
                    continue;
                }
                let i = (y * width + x) as usize;
                let dst = u32::from(mask[i]);
                let add = (u32::from(src) * (255 - dst) + 127) / 255;
                mask[i] = dst.saturating_add(add).min(255) as u8;
            }
        }
    }
    if mask.iter().filter(|&&coverage| coverage != 0).count() > 65_536 {
        return None;
    }
    Some(coverage_rects(&mask, min_x, min_y, width, height))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use crate::font::{Fonts, TextCase, TextRun, TextStyle};
    use crate::scene::Document;

    fn test_fonts() -> Fonts {
        let mut fonts = Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/dejavu/DejaVuSans.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        fonts
    }

    fn sketch_text_node(text: &str) -> Node {
        let mut node: Node = serde_json::from_value(serde_json::json!({
            "id": "t",
            "kind": "text",
            "name": "t",
            "width": 240.0,
            "height": 60.0,
            "text": text,
            "fontSize": 24.0
        }))
        .unwrap();
        node.text_style = Some(Box::new(TextStyle {
            line_box_baseline: "sketch-font-leading".into(),
            ..TextStyle::default()
        }));
        node
    }

    #[test]
    fn issue_2654_font_splash_falls_back_for_small_caps_list_markers_and_italic_runs() {
        let fonts = test_fonts();
        let identity = Transform::default();

        // Positive control: plain Sketch text uses the FreeType device mask.
        let plain = sketch_text_node("Hello");
        assert!(
            sketch_device_mask(&plain, &fonts, identity).is_some(),
            "plain Sketch text should still use FreeType device mask"
        );

        // Synthetic small caps (width_scale != 1.0) must fall back to outlines.
        let mut small_caps = sketch_text_node("Hello");
        small_caps.text_style.as_mut().unwrap().text_case = TextCase::SmallCaps;
        assert!(
            device_mask_from_layout(&small_caps, &fonts, identity).is_none(),
            "synthetic small caps must not use unscaled FreeType mask"
        );

        // List markers must fall back to outlines so markers are not dropped.
        let mut list_node = sketch_text_node("Item one\nItem two");
        list_node.text_style.as_mut().unwrap().list = "bullet".into();
        assert!(
            device_mask_from_layout(&list_node, &fonts, identity).is_none(),
            "list markers must fall back to outlines"
        );

        // Italic runs must fall back to outlines in both device_mask_from_layout and derived_span_source.
        let mut italic_node = sketch_text_node("Hello");
        italic_node.text_runs = vec![TextRun {
            start: 0,
            end: 5,
            italic: Some(true),
            color: Some("#111111".into()),
            ..TextRun::default()
        }]
        .into();
        assert!(
            device_mask_from_layout(&italic_node, &fonts, identity).is_none(),
            "italic run must not use upright FreeType mask"
        );

        // Verify derived_span_source rejects monochrome italic Sketch derived spans.
        let mut source = italic_node.clone();
        source.kind = "group".into();
        source.derived_text_paint = true;
        source.children = vec!["span".into()];
        let mut span: Node = serde_json::from_value(serde_json::json!({
            "id": "span",
            "kind": "vector",
            "name": "span",
            "width": 240.0,
            "height": 60.0,
            "fills": [{"kind": "solid", "color": "#111111", "visible": true, "opacity": 1.0, "blend": "normal"}]
        }))
        .unwrap();
        span.derived_path = Some(Arc::new(crate::path::Path::default()));
        let doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 21,
            "id": "d",
            "name": "splash-italic",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["t"]}],
            "nodes": {"t": source, "span": span}
        }))
        .unwrap();
        assert!(
            derived_span_source(&doc, &doc.nodes["t"]).is_none(),
            "derived_span_source must reject monochrome italic runs"
        );
    }
}
