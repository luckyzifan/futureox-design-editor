//! Optional per-page frame titles and comment annotations for PDF books.
use super::{Pdf, visit_node};
use crate::{
    color::ColorSettings,
    font::Fonts,
    math::Transform,
    scene::{Document, Paint},
};
use std::fmt::Write as _;

const TITLE_BAND: f64 = 28.;

#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookComment {
    pub text: String,
    #[serde(default)]
    pub author: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct PdfCommentAnnot {
    rect: [f64; 4],
    text: String,
    author: Option<String>,
}

fn title_text(spec: &super::PdfBookPageSpec) -> Option<&str> {
    spec.title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

pub(super) fn page_height(spec: &super::PdfBookPageSpec) -> Result<f64, String> {
    let height = spec.height
        + if title_text(spec).is_some() {
            TITLE_BAND
        } else {
            0.
        };
    if !height.is_finite() || height <= 0. || height > super::MAX_SIDE_POINTS {
        return Err("PDF page with frame title exceeds 14400 points".into());
    }
    Ok(height)
}

pub(super) fn emit_title(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    spec: &super::PdfBookPageSpec,
) -> Result<(), String> {
    let Some(text) = title_text(spec) else {
        return Ok(());
    };
    let fonts = fonts.ok_or("PDF frame titles require installed fonts")?;
    let mut node = crate::facet::sample_node("__pdf-frame-title", "text");
    node.name = text.to_owned();
    node.text = text.to_owned();
    node.width = spec.width.max(1.);
    node.height = 16.;
    node.font_size = 12.;
    let mut style = crate::font::TextStyle::default();
    style.wrap = false;
    node.text_style = Some(Box::new(style));
    node.fills = vec![Paint::blank("solid")];
    node.transform = Transform([1., 0., 0., 1., 12., spec.height + 7.]);
    visit_node(pdf, settings, Some(fonts), doc, &node, 1.)
}

pub(super) fn comment_annots(
    comments: &[BookComment],
    width: f64,
    height: f64,
) -> Result<Vec<PdfCommentAnnot>, String> {
    if comments.len() > 512 {
        return Err("PDF frame has too many comments".into());
    }
    let mut out = Vec::new();
    for comment in comments {
        let text = comment.text.trim();
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > 10000 {
            return Err("PDF frame comment exceeds 10000 characters".into());
        }
        let author = comment
            .author
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if author.is_some_and(|value| value.chars().count() > 512) {
            return Err("PDF frame comment author exceeds 512 characters".into());
        }
        out.push(PdfCommentAnnot {
            text: text.to_owned(),
            author: author.map(str::to_owned),
            rect: [0., 0., 0., 0.],
        });
    }
    for (index, annot) in out.iter_mut().enumerate() {
        let top = (height - 8. - index as f64 * 18.).max(24.);
        let bottom = (top - 14.).max(8.);
        annot.rect = [(width - 24.).max(8.), bottom, (width - 8.).max(16.), top];
    }
    Ok(out)
}

fn pdf_string(value: &str) -> String {
    if value
        .chars()
        .all(|ch| ch == ' ' || ('!'..='~').contains(&ch))
    {
        let mut out = String::with_capacity(value.len() + 2);
        out.push('(');
        for ch in value.chars() {
            match ch {
                '\\' | '(' | ')' => {
                    out.push('\\');
                    out.push(ch);
                }
                _ => out.push(ch),
            }
        }
        out.push(')');
        return out;
    }
    let mut out = String::from("<FEFF");
    for unit in value.encode_utf16() {
        let _ = write!(out, "{unit:04X}");
    }
    out.push('>');
    out
}

pub(super) fn format_comment_object(annot: &PdfCommentAnnot) -> Result<Vec<u8>, String> {
    let [x0, y0, x1, y1] = annot.rect;
    let contents = pdf_string(&annot.text);
    let title = annot
        .author
        .as_deref()
        .map(|author| format!(" /T {}", pdf_string(author)))
        .unwrap_or_default();
    Ok(format!(
        "<< /Type /Annot /Subtype /Text /Rect [{} {} {} {}] /Border [0 0 0] /Name /Comment{title} /Contents {contents} >>",
        super::num::num(x0)?,
        super::num::num(y0)?,
        super::num::num(x1)?,
        super::num::num(y1)?,
    )
    .into_bytes())
}
