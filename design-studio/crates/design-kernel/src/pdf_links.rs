//! PDF link annotations (`/Subtype /Link` with `/URI` actions) extracted from
//! shaped text runs carrying safe external or mailto hyperlinks (#5012).
use super::num::num;
use crate::{
    font::Fonts,
    math::{Point, Transform},
    scene::Node,
};

#[derive(Clone, Debug)]
pub(super) struct PdfLinkAnnot {
    pub rect: [f64; 4],
    pub uri: String,
}

fn is_safe_link_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.chars().any(char::is_control) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")
}

pub(super) fn collect_text_links(
    node: &Node,
    fonts: Option<&Fonts>,
    page_ctm: Transform,
    page_height: f64,
    out: &mut Vec<PdfLinkAnnot>,
) {
    if !(node.kind == "text" || node.derived_text_paint)
        || !node
            .text_runs
            .iter()
            .any(|run| run.link.as_deref().is_some_and(is_safe_link_uri))
    {
        return;
    }
    let fallback;
    let fonts = if let Some(fonts) = fonts {
        fonts
    } else {
        fallback = Fonts::default();
        &fallback
    };
    let Ok(layout) = fonts.node_layout(node, crate::font::node_wrap_limit(node)) else {
        return;
    };
    for run in &node.text_runs {
        let Some(uri) = run
            .link
            .as_deref()
            .map(str::trim)
            .filter(|u| is_safe_link_uri(u))
        else {
            continue;
        };
        // Group glyphs belonging to this run by baseline row so multi-line links
        // emit clean per-line clickable rectangles.
        let mut line_boxes: Vec<(f64, [f64; 4])> = Vec::new();
        for glyph in &layout.glyphs {
            if glyph.cluster < run.start || glyph.cluster >= run.end {
                continue;
            }
            let x0 = glyph.x;
            let x1 = (glyph.x + glyph.advance).max(glyph.x + 1.);
            let y0 = glyph.y - glyph.size * 0.85;
            let y1 = glyph.y + glyph.size * 0.25;
            if let Some((_, rect)) = line_boxes
                .iter_mut()
                .find(|(baseline, _)| (*baseline - glyph.y).abs() <= 1.5)
            {
                rect[0] = rect[0].min(x0);
                rect[1] = rect[1].min(y0);
                rect[2] = rect[2].max(x1);
                rect[3] = rect[3].max(y1);
            } else {
                line_boxes.push((glyph.y, [x0, y0, x1, y1]));
            }
        }
        for (_, [lx0, ly0, lx1, ly1]) in line_boxes {
            let corners = [
                page_ctm.point(Point::new(lx0, ly0)),
                page_ctm.point(Point::new(lx1, ly0)),
                page_ctm.point(Point::new(lx0, ly1)),
                page_ctm.point(Point::new(lx1, ly1)),
            ];
            if !corners.iter().all(|p| p.finite()) {
                continue;
            }
            let min_x = corners.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let max_x = corners
                .iter()
                .map(|p| p.x)
                .fold(f64::NEG_INFINITY, f64::max);
            let min_y = corners.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let max_y = corners
                .iter()
                .map(|p| p.y)
                .fold(f64::NEG_INFINITY, f64::max);
            if max_x <= min_x || max_y <= min_y {
                continue;
            }
            // Convert design-space top-down Y to PDF bottom-up user space.
            let pdf_y0 = page_height - max_y;
            let pdf_y1 = page_height - min_y;
            out.push(PdfLinkAnnot {
                rect: [min_x, pdf_y0, max_x, pdf_y1],
                uri: uri.to_owned(),
            });
        }
    }
}

fn pdf_escape_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            c => {
                // Percent-encode non-ASCII bytes in URIs per RFC 3986 / ISO 32000.
                let mut buf = [0u8; 4];
                for byte in c.encode_utf8(&mut buf).as_bytes() {
                    let _ = std::fmt::Write::write_fmt(&mut out, format_args!("%{:02X}", byte));
                }
            }
        }
    }
    out
}

pub(super) fn format_annot_object(annot: &PdfLinkAnnot) -> Result<Vec<u8>, String> {
    let [x0, y0, x1, y1] = annot.rect;
    let escaped = pdf_escape_literal(&annot.uri);
    Ok(format!(
        "<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] /Border [0 0 0] /A << /Type /Action /S /URI /URI ({escaped}) >> >>",
        num(x0)?,
        num(y0)?,
        num(x1)?,
        num(y1)?,
    )
    .into_bytes())
}
