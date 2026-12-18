//! True-vector single-page PDF 1.7 export. Paths, axial and radial gradients,
//! and image fills become native PDF objects; the bitmap PDF in
//! `export_formats::transcode` remains the fallback for unsupported content.
//!
//! Coordinates: design space has its origin at the top-left with y growing
//! downward, while PDF user space starts at the bottom-left. One page-level
//! `1 0 0 -1 0 height cm` flip converts between them, so every `Node.transform`
//! composes unchanged inside `q ... cm ... Q` pairs.
//!
//! v1 scope (declared fallbacks):
//! - Plain text exports as native text operators (BT/Tf/Tm/Tj) through a
//!   Type0 CID font (Identity-H) with the whole font file embedded
//!   (/FontFile2 TrueType or /FontFile3 OpenType-CFF), never subsetted.
//!   Path text, rotated Latin runs inside vertical writing and
//!   underline/strikethrough runs fall back to glyph outlines, as do text
//!   nodes with non-solid fills, strokes or clip usage. Embedded variable
//!   fonts render at their default instance (PDF carries no variation
//!   state), while /W widths and glyph positions follow the shaped
//!   instance. Without resident fonts (`encode_pdf_vector`) the free
//!   function only sees text the caller already expanded to outlines.
//! - Angular and diamond gradients have no PDF shading equivalent; they fall
//!   back to a solid fill of the first stop color.
//! - Layer opacity multiplies ancestor opacity, paint opacity and the color's
//!   own alpha. Effects are still ignored here; the raster export multiplies
//!   shadow opacity with the shadow color alpha and the layer opacity.
//! - Sketch mask intervals use isolated transparency groups. Page-level and
//!   ordered sibling masks clip only the layers above them; Luminance masks
//!   emit `/S /Luminosity`. Other effects are ignored here; the raster export
//!   multiplies shadow opacity with the shadow color alpha and the layer
//!   opacity.
//! - Strokes with inside/outside alignment, width profiles, markers, or
//!   non-solid paint export as the kernel's expanded outline geometry instead
//!   of the `S` operator.
//! - `RenderOptions.view` is ignored; width/height become MediaBox points.

use crate::{
    Engine, RenderOptions,
    color::ColorSettings,
    font::Fonts,
    math::{Point, Transform},
    path::{Command, Path},
    scene::{Document, Node, Paint, Stroke},
};
use std::{collections::BTreeMap, fmt::Write as _};

#[path = "pdf_fade.rs"]
mod fade;
#[path = "pdf_gradient.rs"]
mod gradient;

/// Acrobat's 14400-unit default user-space bound still applies to pages.
const MAX_SIDE_POINTS: f64 = 14400.;
/// Bounded multi-frame PDF book page count per export call.
const MAX_BOOK_PAGES: usize = 512;

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfBookPageSpec {
    pub page_id: String,
    #[serde(default)]
    pub node_ids: Vec<String>,
    #[serde(default)]
    pub origin_x: f64,
    #[serde(default)]
    pub origin_y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub raster_png_data_uri: Option<String>,
    #[serde(default)]
    pub world_to_page: Option<Transform>,
}

struct FinishedPdfPage {
    width: f64,
    height: f64,
    content: String,
    blend_in_document_space: bool,
}
/// Kernel images admit PNG, JPEG, WebP, GIF (first frame) and single-page TIFF.

pub fn encode_pdf_vector(
    doc: &Document,
    page_id: &str,
    width: f64,
    height: f64,
    background: Option<&str>,
) -> Result<Vec<u8>, String> {
    // Engine already supplies the resolved graph. The free writer can
    // also receive an authored document with ordered Sketch masks.
    if crate::sketch_masks::document_needs_resolve(doc) {
        doc.validate()?;
        let mut scene = doc.clone();
        crate::sketch_masks::resolve(&mut scene, &Fonts::default())?;
        return encode(&scene, page_id, width, height, background, None);
    }
    encode(doc, page_id, width, height, background, None)
}

fn encode(
    doc: &Document,
    page_id: &str,
    width: f64,
    height: f64,
    background: Option<&str>,
    fonts: Option<&Fonts>,
) -> Result<Vec<u8>, String> {
    if ![width, height].iter().all(|v| v.is_finite())
        || width <= 0.
        || height <= 0.
        || width > MAX_SIDE_POINTS
        || height > MAX_SIDE_POINTS
    {
        return Err("PDF page requires finite dimensions of up to 14400 points".into());
    }
    let page = doc
        .pages
        .iter()
        .find(|p| p.id == page_id)
        .ok_or("Page not found")?;
    let mut pdf = Pdf::new();
    pdf.encoded_p3 = doc.color_management.is_some_and(|s| s.uses_encoded_p3());
    if let Some(background) = background {
        let (rgb, alpha) = color(doc.color_management, background, 1.)?;
        let alpha = f64::from(alpha);
        // Alpha 1 keeps the historical one-line fill, with no ExtGState.
        // A switched-off page is alpha 0 and must not paint its RGB. Any
        // other alpha is isolated: later opaque paints omit /ca and would
        // otherwise inherit this one.
        if alpha > 0. {
            let isolated = alpha != 1.;
            if isolated {
                let gs = pdf.gstate(alpha, "normal")?;
                pdf.content.push_str("q\n");
                emit_gs(&mut pdf.content, &gs);
            }
            let _ = writeln!(
                pdf.content,
                "{} {} {} rg 0 0 {} {} re f",
                num(f64::from(rgb[0]))?,
                num(f64::from(rgb[1]))?,
                num(f64::from(rgb[2]))?,
                num(width)?,
                num(height)?
            );
            if isolated {
                pdf.content.push_str("Q\n");
            }
        }
    }
    visit_siblings(
        &mut pdf,
        doc.color_management,
        fonts,
        doc,
        &page.children,
        1.,
    )?;
    pdf.finish(width, height)
}

pub fn encode_pdf_vector_pages(
    doc: &Document,
    pages: &[PdfBookPageSpec],
) -> Result<Vec<u8>, String> {
    if crate::sketch_masks::document_needs_resolve(doc) {
        doc.validate()?;
        let mut scene = doc.clone();
        crate::sketch_masks::resolve(&mut scene, &Fonts::default())?;
        return encode_pages(&scene, pages, None);
    }
    encode_pages(doc, pages, None)
}

fn validate_page_dimensions(width: f64, height: f64) -> Result<(), String> {
    if ![width, height].iter().all(|v| v.is_finite())
        || width <= 0.
        || height <= 0.
        || width > MAX_SIDE_POINTS
        || height > MAX_SIDE_POINTS
    {
        return Err("PDF page requires finite dimensions of up to 14400 points".into());
    }
    Ok(())
}

fn collect_ancestor_transforms(
    doc: &Document,
    children: &[String],
    prefix: Transform,
    depth: usize,
    selected: &mut BTreeMap<&str, Option<Transform>>,
    remaining: &mut usize,
) {
    if depth > 256 {
        return;
    }
    for id in children {
        if let Some(transform) = selected.get_mut(id.as_str())
            && transform.is_none()
        {
            *transform = Some(prefix);
            *remaining -= 1;
        }
        if *remaining == 0 {
            break;
        }
        if let Some(node) = doc.nodes.get(id)
            && !node.children.is_empty()
        {
            collect_ancestor_transforms(
                doc,
                &node.children,
                prefix.concat(node.transform),
                depth + 1,
                selected,
                remaining,
            );
        }
    }
}

fn encode_pages(
    doc: &Document,
    pages: &[PdfBookPageSpec],
    fonts: Option<&Fonts>,
) -> Result<Vec<u8>, String> {
    if pages.is_empty() || pages.len() > MAX_BOOK_PAGES {
        return Err(format!("PDF book requires 1 to {MAX_BOOK_PAGES} frames"));
    }
    for spec in pages {
        validate_page_dimensions(spec.width, spec.height)?;
        if !spec.origin_x.is_finite() || !spec.origin_y.is_finite() {
            return Err("PDF page origin must be finite".into());
        }
        if let Some(transform) = spec.world_to_page {
            if spec.raster_png_data_uri.is_some()
                || spec.origin_x != 0.
                || spec.origin_y != 0.
                || transform.0.iter().any(|coord| !coord.is_finite())
                || transform.inverse().is_err()
            {
                return Err("Invalid PDF vector page transform".into());
            }
        }
    }
    let mut pdf = Pdf::with_page_count(pages.len());
    pdf.encoded_p3 = doc.color_management.is_some_and(|s| s.uses_encoded_p3());
    let mut selected_by_page = BTreeMap::<&str, BTreeMap<&str, Option<Transform>>>::new();
    for spec in pages
        .iter()
        .filter(|spec| spec.raster_png_data_uri.is_none() && !spec.node_ids.is_empty())
    {
        selected_by_page
            .entry(spec.page_id.as_str())
            .or_default()
            .extend(spec.node_ids.iter().map(|id| (id.as_str(), None)));
    }
    let mut resolved_pages = BTreeMap::new();
    let mut finished = Vec::with_capacity(pages.len());
    for spec in pages {
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == spec.page_id)
            .ok_or("Page not found")?;
        pdf.content.clear();
        pdf.blend_in_document_space = false;
        pdf.in_mask = false;
        if let Some(background) = spec.background.as_deref() {
            let (rgb, alpha) = color(doc.color_management, background, 1.)?;
            let alpha = f64::from(alpha);
            if alpha > 0. {
                let isolated = alpha != 1.;
                if isolated {
                    let gs = pdf.gstate(alpha, "normal")?;
                    pdf.content.push_str("q\n");
                    emit_gs(&mut pdf.content, &gs);
                }
                let _ = writeln!(
                    pdf.content,
                    "{} {} {} rg 0 0 {} {} re f",
                    num(f64::from(rgb[0]))?,
                    num(f64::from(rgb[1]))?,
                    num(f64::from(rgb[2]))?,
                    num(spec.width)?,
                    num(spec.height)?
                );
                if isolated {
                    pdf.content.push_str("Q\n");
                }
            }
        }
        if let Some(uri) = spec.raster_png_data_uri.as_deref() {
            let (img_name, _, _) = pdf.image(uri)?;
            let _ = writeln!(
                pdf.content,
                "q\n{} 0 0 {} 0 {} cm\n{img_name} Do\nQ",
                num(spec.width)?,
                num(-spec.height)?,
                num(spec.height)?,
            );
        } else {
            let transform = spec.world_to_page.or_else(|| {
                (spec.origin_x != 0. || spec.origin_y != 0.).then_some(Transform([
                    1.,
                    0.,
                    0.,
                    1.,
                    -spec.origin_x,
                    -spec.origin_y,
                ]))
            });
            if spec.node_ids.is_empty() {
                if let Some(transform) = transform {
                    pdf.content.push_str("q\n");
                    write_transform(&mut pdf.content, transform)?;
                }
                visit_siblings(
                    &mut pdf,
                    doc.color_management,
                    fonts,
                    doc,
                    &page.children,
                    1.,
                )?;
                if transform.is_some() {
                    pdf.content.push_str("Q\n");
                }
            } else {
                // A book commonly places many frames from one design page on
                // separate sheets. Resolve the requested ancestry once per design page.
                let parents = resolved_pages
                    .entry(spec.page_id.as_str())
                    .or_insert_with(|| {
                        let mut selected = selected_by_page
                            .remove(spec.page_id.as_str())
                            .unwrap_or_default();
                        let mut remaining = selected.len();
                        // Top-level selections all share the identity parent transform.
                        for id in &page.children {
                            if let Some(transform) = selected.get_mut(id.as_str())
                                && transform.is_none()
                            {
                                *transform = Some(Transform::default());
                                remaining -= 1;
                                if remaining == 0 {
                                    break;
                                }
                            }
                        }
                        if remaining > 0 {
                            collect_ancestor_transforms(
                                doc,
                                &page.children,
                                Transform::default(),
                                0,
                                &mut selected,
                                &mut remaining,
                            );
                        }
                        selected
                    });
                let mut resolved = Vec::with_capacity(spec.node_ids.len());
                for id in &spec.node_ids {
                    if !doc.nodes.contains_key(id) {
                        return Err(format!("Missing node {id}"));
                    }
                    let anc = parents
                        .get(id.as_str())
                        .copied()
                        .flatten()
                        .ok_or_else(|| format!("Node {id} is not on page {}", page.id))?;
                    resolved.push(anc);
                }
                let page_transform = transform.unwrap_or_default();
                let mut start = 0;
                while start < resolved.len() {
                    let anc = resolved[start];
                    let mut end = start + 1;
                    while end < resolved.len() && resolved[end] == anc {
                        end += 1;
                    }
                    let slice = &spec.node_ids[start..end];
                    let combined = page_transform.concat(anc);
                    if combined != Transform::default() {
                        pdf.content.push_str("q\n");
                        write_transform(&mut pdf.content, combined)?;
                        visit_siblings(&mut pdf, doc.color_management, fonts, doc, slice, 1.)?;
                        pdf.content.push_str("Q\n");
                    } else {
                        visit_siblings(&mut pdf, doc.color_management, fonts, doc, slice, 1.)?;
                    }
                    start = end;
                }
            }
        }
        finished.push(FinishedPdfPage {
            width: spec.width,
            height: spec.height,
            content: std::mem::take(&mut pdf.content),
            blend_in_document_space: pdf.blend_in_document_space,
        });
    }
    pdf.finish_pages(finished)
}

impl Engine {
    /// True-vector PDF of one page. Mirrors the PNG path's document preparation
    /// (layout, boolean and text resolution) so exported geometry matches the
    /// raster; `width`/`height` become MediaBox points and `transparent` drops
    /// the page background fill. Text exports as outlines via resident fonts.
    pub fn export_pdf_vector(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        self.export_pdf_vector_with_media(options, None, None)
    }

    /// True-vector PDF of one page with optional fractional MediaBox point dimensions
    /// (e.g. a 100.4×0.4pt artboard whose raster width/height are integral).
    pub fn export_pdf_vector_with_media(
        &mut self,
        options: &RenderOptions,
        pdf_media_width: Option<f64>,
        pdf_media_height: Option<f64>,
    ) -> Result<Vec<u8>, String> {
        self.prepare_frame(options)?;
        self.resolve_layout()?;
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before exporting")?;
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        let background = (!options.transparent).then_some(page.background.as_str());
        encode(
            doc,
            &options.page_id,
            pdf_media_width
                .filter(|value| value.is_finite() && *value > 0.)
                .unwrap_or_else(|| f64::from(options.width)),
            pdf_media_height
                .filter(|value| value.is_finite() && *value > 0.)
                .unwrap_or_else(|| f64::from(options.height)),
            background,
            Some(&self.fonts),
        )
    }

    /// True-vector multi-page PDF book across one or more frames/pages, sharing
    /// embedded Type0 CID fonts, ICC color profiles, and deduplicated resources.
    pub fn export_pdf_vector_pages(
        &mut self,
        pages: &[PdfBookPageSpec],
    ) -> Result<Vec<u8>, String> {
        self.prepare_animation(None)?;
        self.resolve_layout()?;
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before exporting")?;
        encode_pages(doc, pages, Some(&self.fonts))
    }
}

/// The solid paint of a rotated Sketch mask can live inside its clip.
/// Verify the private group ID before interpreting an authored child.
fn shared_mask_paint(node: &Node) -> Option<&String> {
    node.children
        .get(1)
        .filter(|id| node.id == crate::sketch_masks::group_id(id))
}

/// Scene traversal in authored order: fills paint below children, strokes on
/// top, exactly like the CPU renderer's node bundle.
fn visit_siblings(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    children: &[String],
    opacity: f64,
) -> Result<(), String> {
    let mut index = 0usize;
    while index < children.len() {
        let id = &children[index];
        let node = doc
            .nodes
            .get(id)
            .ok_or_else(|| format!("Missing node {id}"))?;
        if !node.visible {
            index += 1;
            continue;
        }
        if node.mask {
            // Page-level and raw authored masks clip only the siblings above
            // them, through the next mask or `Ignore Underlying Mask`.
            let end = children
                .iter()
                .enumerate()
                .skip(index + 1)
                .find(|(_, child)| {
                    doc.nodes.get(*child).is_some_and(|next| {
                        next.mask_chain == Some(crate::scene::MaskChain::Break)
                            || crate::sketch_masks::active(next)
                    })
                })
                .map_or(children.len(), |(at, _)| at);
            let masked = &children[index + 1..end];
            if !masked.is_empty() {
                let mut union: Option<[f64; 4]> = None;
                for child in masked.iter().chain(std::iter::once(id)) {
                    let Some(source) = doc.nodes.get(child) else {
                        continue;
                    };
                    let local = fade::local_box(doc, source, fonts)?;
                    let corners = [
                        (local[0], local[1]),
                        (local[2], local[1]),
                        (local[0], local[3]),
                        (local[2], local[3]),
                    ]
                    .map(|(x, y)| source.transform.point(Point::new(x, y)));
                    for point in corners {
                        if !point.finite() {
                            return Err("Invalid PDF mask bounds".into());
                        }
                        union = Some(match union {
                            Some(area) => [
                                area[0].min(point.x),
                                area[1].min(point.y),
                                area[2].max(point.x),
                                area[3].max(point.y),
                            ],
                            None => [point.x, point.y, point.x, point.y],
                        });
                    }
                }
                if let Some([x0, y0, x1, y1]) =
                    union.filter(|area| area[2] > area[0] && area[3] > area[1])
                {
                    let bounds = format!("{} {} {} {}", num(x0)?, num(y0)?, num(x1)?, num(y1)?);
                    let alpha = fade::capture(pdf, &bounds, |pdf| {
                        if node.mask_type.as_deref() == Some("outline") && node.children.is_empty()
                        {
                            visit_node(pdf, settings, fonts, doc, &node.mask_geometry(false), 1.)
                        } else {
                            visit_node(pdf, settings, fonts, doc, node, 1.)
                        }
                    })?;
                    let source = fade::capture(pdf, &bounds, |pdf| {
                        visit_siblings(pdf, settings, fonts, doc, masked, 1.)
                    })?;
                    let mode = if node.mask_type.as_deref() == Some("luminance") {
                        "Luminosity"
                    } else {
                        "Alpha"
                    };
                    fade::write_masked(
                        pdf,
                        Transform::default(),
                        "normal",
                        opacity,
                        source,
                        alpha,
                        mode,
                        false,
                    )?;
                }
            }
            index = end;
            continue;
        }
        if node.kind == "group"
            && let Some(mask) = node.children.first().and_then(|id| doc.nodes.get(id))
            && mask.mask
            && mask.visible
        {
            // Recognize only kernel-owned intervals. An alpha mask is
            // their first child. A shape's own paint precedes its clip.
            let previous = children[..index].last();
            if *id == crate::sketch_masks::group_id(&mask.id)
                || previous.is_some_and(|paint| *id == crate::sketch_masks::group_id(paint))
                || shared_mask_paint(node).is_some()
            {
                fade::write_chain(pdf, settings, fonts, doc, node, opacity, mask)?;
                index += 1;
                continue;
            }
        }
        visit_node(pdf, settings, fonts, doc, node, opacity)?;
        index += 1;
    }
    Ok(())
}

/// A transparency Form can add a row and column at the far edges of
/// pixel-aligned rectangles in Splash. Split a small stack of plain rects at
/// their actual edges and paint each disjoint vector cell once. This keeps
/// group alpha off the individual layers and never moves a path by epsilon.
/// Limit the quadratic partition to small groups. All other content uses the
/// general isolated Form, including masks and color-managed compositions.
///
/// The partition is per overlap-connected cluster: a rectangle that shares no
/// area with the others contributes no cut lines to them, so adding a disjoint
/// sibling cannot move pixels outside its own coverage (#3509). Fractional
/// edges stay admissible for the same reason — rejecting them only because a
/// sibling sits at a fractional offset used to switch the whole group to the
/// isolated Form and repaint every pixel of the other clusters.
fn write_rect_group(
    pdf: &mut Pdf,
    doc: &Document,
    group: &Node,
    opacity: f64,
) -> Result<bool, String> {
    fn simple(node: &Node) -> bool {
        node.transform.0[..4] == [1., 0., 0., 1.]
            && node.transform.0[4..].iter().all(|v| v.is_finite())
            && node.strokes.is_empty()
            && node.effects.is_empty()
            && node.sketch_fade.is_none()
            && !node.mask
            && !node.clip
            && node.boolean_operation.is_none()
            && node.network.is_none()
            && node.composite_blend() == "normal"
    }
    if group.kind != "group"
        || !simple(group)
        || !group.fills.is_empty()
        || !(2..=8).contains(&group.children.len())
    {
        return Ok(false);
    }
    let mut rects: Vec<(f64, f64, f64, f64, [f32; 3], f64)> = Vec::new();
    for id in group.render_children() {
        let Some(node) = doc.nodes.get(id) else {
            return Ok(false);
        };
        let [paint] = node.fills.as_slice() else {
            return Ok(false);
        };
        if node.kind != "rectangle"
            || !simple(node)
            || !node.children.is_empty()
            || !node.visible
            || node.radii != [0.; 4]
            || node.corner_radius != 0.
            || !node.width.is_finite()
            || !node.height.is_finite()
            || node.width <= 0.
            || node.height <= 0.
            || paint.kind != "solid"
            || !paint.visible
            || paint.blend != "normal"
        {
            return Ok(false);
        }
        let [_, _, _, _, x, y] = node.transform.0;
        let (right, bottom) = (x + node.width, y + node.height);
        if ![x, y, right, bottom].iter().all(|v| v.is_finite()) {
            return Ok(false);
        }
        let alpha = coverage_alpha(None, node.opacity, paint)?;
        let (rgb, _) = color(None, &paint.color, 1.)?;
        rects.push((x, y, right, bottom, rgb, alpha));
    }
    // Union-find over shared area. Rectangles that only touch along an edge
    // share no coverage, so they stay in separate clusters and keep their
    // single unsplit cell.
    let mut parent: Vec<usize> = (0..rects.len()).collect();
    fn root(parent: &mut [usize], mut at: usize) -> usize {
        while parent[at] != at {
            parent[at] = parent[parent[at]];
            at = parent[at];
        }
        at
    }
    for i in 0..rects.len() {
        for j in (i + 1)..rects.len() {
            let (a, b) = (rects[i], rects[j]);
            if a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3 {
                let (ri, rj) = (root(&mut parent, i), root(&mut parent, j));
                if ri != rj {
                    parent[ri] = rj;
                }
            }
        }
    }
    let owners: Vec<usize> = (0..rects.len())
        .map(|index| root(&mut parent, index))
        .collect();
    let mut clusters: Vec<Vec<usize>> = Vec::new();
    for (index, owner) in owners.iter().enumerate() {
        match clusters
            .iter_mut()
            .find(|cluster| owners[cluster[0]] == *owner)
        {
            Some(cluster) => cluster.push(index),
            None => clusters.push(vec![index]),
        }
    }
    // Plan every cell before touching the content stream so a cell that the
    // 1e-4 writer precision would collapse falls back to the isolated Form
    // instead of dropping coverage.
    let mut cells: Vec<(f64, f64, f64, f64, [f32; 3], f64)> = Vec::new();
    for cluster in &clusters {
        let mut xs = Vec::with_capacity(cluster.len() * 2);
        let mut ys = Vec::with_capacity(cluster.len() * 2);
        for &index in cluster {
            let (left, top, right, bottom, _, _) = rects[index];
            xs.extend([left, right]);
            ys.extend([top, bottom]);
        }
        for edges in [&mut xs, &mut ys] {
            edges.sort_by(f64::total_cmp);
            edges.dedup();
        }
        for row in ys.windows(2) {
            for col in xs.windows(2) {
                let mut premul = [0_f64; 3];
                let mut alpha = 0.;
                for &index in cluster {
                    let (left, top, right, bottom, rgb, a) = rects[index];
                    if col[0] < left || col[1] > right || row[0] < top || row[1] > bottom {
                        continue;
                    }
                    for i in 0..3 {
                        premul[i] = f64::from(rgb[i]) * a + premul[i] * (1. - a);
                    }
                    alpha = a + alpha * (1. - a);
                }
                if alpha == 0. {
                    continue;
                }
                let (width, height) = (col[1] - col[0], row[1] - row[0]);
                if num(width)? == "0" || num(height)? == "0" {
                    return Ok(false);
                }
                cells.push((
                    col[0],
                    row[0],
                    width,
                    height,
                    premul.map(|c| (c / alpha) as f32),
                    alpha,
                ));
            }
        }
    }
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, group.transform)?;
    for (x, y, width, height, rgb, alpha) in cells {
        let gs = pdf.gstate(opacity * alpha, "normal")?;
        solid(pdf, &gs, rgb, false, |out| {
            let _ = write!(
                out,
                "{} {} {} {} re ",
                num(x)?,
                num(y)?,
                num(width)?,
                num(height)?
            );
            Ok(())
        })?;
    }
    pdf.content.push_str("Q\n");
    Ok(true)
}

fn visit_node(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    inherited_opacity: f64,
) -> Result<(), String> {
    let progressive = node.sketch_fade.as_ref().is_some_and(|f| f.enabled);
    let opacity = if progressive { 1. } else { node.opacity };
    let layer_opacity = (inherited_opacity * opacity).clamp(0., 1.);
    if !node.visible || layer_opacity <= 0. {
        return Ok(());
    }
    // The opacity belongs to the completed underpaint plus clipped
    // interval, in their common parent coordinates.
    if let [mask, source, ..] = node.children.as_slice()
        && node.kind == "group"
        && doc.nodes.get(mask).is_some_and(|n| n.mask)
    {
        let paint = doc
            .nodes
            .get(source)
            .and_then(shared_mask_paint)
            .unwrap_or(source);
        if node.id == crate::sketch_fade::interval_id(paint)
            && *mask == crate::sketch_fade::mask_id(paint)
        {
            return fade::write(
                pdf,
                settings,
                fonts,
                doc,
                node,
                layer_opacity,
                &doc.nodes[mask],
                node,
            );
        }
    }
    // An isolated Fade can also supply coverage for a parent alpha mask.
    if let [mask, content] = node.children.as_slice()
        && node.kind == "group"
        && *content == crate::sketch_fade::content_id(&node.id)
        && *mask == crate::sketch_fade::mask_id(&node.id)
        && let (Some(mask), Some(content)) = (doc.nodes.get(mask), doc.nodes.get(content))
        && mask.mask
    {
        return fade::write(
            pdf,
            settings,
            fonts,
            doc,
            node,
            layer_opacity,
            mask,
            content,
        );
    }
    if let Some(f) = node.sketch_fade.as_deref().filter(|f| f.enabled) {
        if !f.valid() || !crate::sketch_fade::supported(node) {
            return Err("Unsupported PDF Fade geometry".into());
        }
        let mut mask = crate::facet::sample_node("mask", "rectangle");
        let defaults;
        let metrics = if let Some(fonts) = fonts {
            fonts
        } else {
            defaults = Fonts::default();
            &defaults
        };
        f.apply_to_mask(doc, node, &mut mask, metrics, false)?;
        return fade::write(pdf, settings, fonts, doc, node, layer_opacity, &mask, node);
    }
    let node_blend = node.composite_blend();
    if !pdf.in_mask && node_blend != "normal" {
        let visible_fills = node
            .fills
            .iter()
            .filter(|p| p.visible && p.opacity > 0.)
            .count();
        let visible_strokes = node
            .strokes
            .iter()
            .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
            .count();
        let paint_blends = node
            .fills
            .iter()
            .filter(|p| p.visible && p.opacity > 0.)
            .any(|p| p.blend != "normal")
            || node
                .strokes
                .iter()
                .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
                .any(|s| s.paint.blend != "normal");
        if !node.children.is_empty() || visible_fills + visible_strokes > 1 || paint_blends {
            return fade::write_isolated_blend(
                pdf,
                settings,
                fonts,
                doc,
                node,
                layer_opacity,
                node_blend,
            );
        }
    }
    // A plain layer's opacity applies once to its completed composite. Fading
    // each child or paint separately darkens overlapping regions inside the
    // node; keep the group's source-over composition in a transparency group
    // Form XObject and apply the opacity to that Form once.
    if (pdf.in_mask || node_blend == "normal")
        && layer_opacity < 1.
        && (!node.children.is_empty() || node.fills.len() + node.strokes.len() > 1)
    {
        if !pdf.in_mask && settings.is_none() && write_rect_group(pdf, doc, node, layer_opacity)? {
            return Ok(());
        }
        return fade::write_isolated(pdf, settings, fonts, doc, node, layer_opacity);
    }
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, node.transform)?;
    visit_body(pdf, settings, fonts, doc, node, layer_opacity, node_blend)?;
    pdf.content.push_str("Q\n");
    Ok(())
}

fn visit_body(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    layer_opacity: f64,
    node_blend: &str,
) -> Result<(), String> {
    // Vector PDF has no effect vocabulary. Silently returning a document
    // without its visible shadows/glows violates the fail-closed export
    // contract, so direct vector export must ask for a raster PDF instead.
    if node.effects.iter().any(|e| e.visible) {
        return Err("Use a raster PDF to preserve visible layer effects".into());
    }
    if pdf.in_mask {
        if settings.is_some_and(|s| !s.uses_encoded_p3()) {
            return Err(
                "Use an explicitly color-managed raster export for Sketch mask compositing".into(),
            );
        }
        if node.effects.iter().any(|e| e.visible)
            || !matches!(node.blend.as_str(), "normal" | "pass-through")
        {
            return Err(
                "Use a raster PDF to preserve this combination of effects and masking".into(),
            );
        }
        for paint in node
            .fills
            .iter()
            .chain(node.strokes.iter().filter(|s| s.visible).map(|s| &s.paint))
            .filter(|p| p.visible)
        {
            if paint.blend != "normal"
                || matches!(paint.kind.as_str(), "mesh" | "angular" | "diamond")
            {
                return Err("Use a raster PDF to preserve this masked paint".into());
            }
        }
    }
    for paint in node.fills.iter().filter(|p| p.visible) {
        if matches!(paint.kind.as_str(), "angular" | "diamond")
            && paint.color_interpolation.is_some()
        {
            return Err("Use a raster PDF to preserve Sketch gradient interpolation".into());
        }
    }
    let mut border = None;
    for stroke in node.strokes.iter().filter(|s| s.visible && s.paint.visible) {
        let p = &stroke.paint;
        if matches!(p.kind.as_str(), "linear" | "radial" | "angular" | "diamond")
            && (p.color_interpolation.is_some() || pdf.in_mask || pdf.encoded_p3)
        {
            if pdf.in_mask || layer_opacity != 1. {
                return Err("Use a raster PDF for this gradient stroke".into());
            }
            let path = gradient::border_path(node, stroke)
                .ok_or("Use a raster PDF for this gradient stroke")?;
            border = Some((stroke, path));
        }
    }
    // Plain horizontal text paints through native text operators with an
    // embedded Type0 font; everything else keeps the outline path below.
    let mut text = false;
    if node.kind == "text"
        && let Some(fonts) = fonts
        && text_operators_apply(node)
    {
        text = write_text_operators(pdf, settings, node, fonts, layer_opacity, node_blend)?;
    }
    let (fill, stroke) = if text {
        (Path::default(), Path::default())
    } else {
        node_geometry(fonts, node)?
    };
    // The CPU sampler treats plain shapes as even-odd and text outlines as
    // nonzero; vector networks opt into nonzero explicitly.
    let evenodd = node.kind != "text"
        && node
            .network
            .as_ref()
            .is_none_or(|g| g.fill_rule == "evenodd");
    if !fill.commands.is_empty() {
        for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
            if matches!(paint.kind.as_str(), "linear" | "radial")
                && !paint.stops.is_empty()
                && gradient_solid(settings, paint)?.is_none()
                && (paint.color_interpolation.is_some()
                    || pdf.in_mask
                    || pdf.encoded_p3
                    || paint_has_varying_alpha(settings, paint)?)
            {
                fade::write_gradient(
                    pdf,
                    doc,
                    fonts,
                    node,
                    paint,
                    layer_opacity,
                    effective_blend(node_blend, paint),
                    fade::GradientClip::Fill(&fill, evenodd),
                )?;
                continue;
            }
            write_fill(
                pdf,
                settings,
                node,
                paint,
                layer_opacity,
                node_blend,
                evenodd,
                true,
                |ops| write_path(ops, &fill),
            )?;
        }
    }
    let clipped = node.clip && !node.children.is_empty() && !fill.commands.is_empty();
    if clipped {
        pdf.content.push_str("q\n");
        write_path(&mut pdf.content, &fill)?;
        pdf.content
            .push_str(if evenodd { "W* n\n" } else { "W n\n" });
    }
    visit_siblings(
        pdf,
        settings,
        fonts,
        doc,
        node.render_children(),
        layer_opacity,
    )?;
    if clipped {
        pdf.content.push_str("Q\n");
    }
    if let Some((s, band)) = border {
        fade::write_gradient(
            pdf,
            doc,
            fonts,
            node,
            &s.paint,
            layer_opacity,
            effective_blend(node_blend, &s.paint),
            fade::GradientClip::Border(&band, s.width),
        )?;
    } else if !stroke.commands.is_empty() {
        for s in node
            .strokes
            .iter()
            .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
        {
            write_stroke(
                pdf,
                settings,
                fonts,
                doc,
                node,
                s,
                &fill,
                evenodd,
                &stroke,
                layer_opacity,
                node_blend,
            )?;
        }
    }
    Ok(())
}

fn node_geometry(fonts: Option<&Fonts>, node: &Node) -> Result<(Path, Path), String> {
    if node.kind == "text"
        && let Some(fonts) = fonts
    {
        let path = fonts.node_path(node)?;
        return Ok((path.clone(), path));
    }
    node.paths()
}

/// Text runs through BT/Tj only for the plain case: no path text, no clip,
/// no stroke, solid fills only and no underline/strikethrough runs (nodes
/// with colored or decorated runs usually arrive already expanded into
/// outline groups by `font::expand_rich_text`). Everything else falls back
/// to the outline geometry the CPU renderer draws.
fn text_operators_apply(node: &Node) -> bool {
    node.text_path.is_none()
        && !node.clip
        && node.strokes.iter().all(|s| !s.visible || s.width <= 0.)
        && node
            .fills
            .iter()
            .all(|p| !p.visible || p.opacity <= 0. || p.kind == "solid")
        && node
            .text_runs
            .iter()
            .all(|r| !r.underline && !r.strikethrough && !r.italic)
}

/// Emits one BT/ET block per visible solid fill, placing every glyph with
/// its own text matrix: shaping already positioned x/y in node-local design
/// space, so per-glyph Tm is exact and advances never accumulate error.
/// The negative d term undoes the page-level y-flip so glyphs paint
/// upright. Each used font is embedded whole (see `Pdf::font`). Returns
/// false when shaping produced rotated/path glyphs and the caller must
/// fall back to outlines.
fn write_text_operators(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    node: &Node,
    fonts: &Fonts,
    layer_opacity: f64,
    node_blend: &str,
) -> Result<bool, String> {
    // Text operators embed whole font files. Host faces are runtime substitutes
    // and must not become embedded commercial fonts. Outline fallback still
    // uses the caller's resolved faces.
    let portable = fonts.portable_text();
    let fonts = &portable;
    let layout = fonts.node_layout(node, crate::font::node_wrap_limit(node))?;
    let all_glyphs = || layout.glyphs.iter().chain(layout.list_marker_glyphs.iter());
    let mut outline_memo: std::collections::HashMap<(&str, u32, u64, bool), bool> =
        std::collections::HashMap::new();
    if all_glyphs().any(|g| {
        if g.path_transform.is_some() {
            return true;
        }
        let key = (
            g.font_id.as_str(),
            g.weight.to_bits(),
            g.size.to_bits(),
            Fonts::glyph_has_variations(g),
        );
        *outline_memo
            .entry(key)
            .or_insert_with(|| fonts.glyph_needs_outline_for_pdf(g))
    }) {
        return Ok(false);
    }
    // Glyph ids, per-instance advances, and fallback Unicode slices (for
    // ligatures/substitutions not directly in cmap) grouped per font resource.
    let mut tables: BTreeMap<&str, BTreeMap<u16, u32>> = BTreeMap::new();
    let mut fallback_unicode: BTreeMap<&str, BTreeMap<u16, String>> = BTreeMap::new();
    let mut upems: BTreeMap<&str, u16> = BTreeMap::new();
    for glyph in all_glyphs() {
        let bytes = fonts.bytes(&glyph.font_id)?;
        let upem = *upems.entry(glyph.font_id.as_str()).or_insert_with(|| {
            ttf_parser::Face::parse(bytes, 0)
                .ok()
                .map(|face| face.units_per_em())
                .unwrap_or(1000)
                .max(1)
        });
        // Prefer the face's own horizontal metric on the shaped variation
        // instance; faces without hmtx (bare CFF) fall back to the shaped
        // advance rescaled into font units.
        let units = u32::from(fonts.glyph_advance_units(glyph).unwrap_or_else(|| {
            ((glyph.advance / glyph.size) * f64::from(upem))
                .round()
                .clamp(0., 65535.) as u16
        }));
        tables
            .entry(glyph.font_id.as_str())
            .or_default()
            .entry(glyph.id)
            .or_insert(units);
    }
    for glyph in &layout.glyphs {
        if glyph.cluster < glyph.cluster_end
            && let Some(slice) = node.text.get(glyph.cluster..glyph.cluster_end)
            && !slice.is_empty()
        {
            fallback_unicode
                .entry(glyph.font_id.as_str())
                .or_default()
                .entry(glyph.id)
                .or_insert_with(|| slice.to_owned());
        }
    }
    let mut names: BTreeMap<&str, String> = BTreeMap::new();
    for (id, widths) in tables {
        let fallback = fallback_unicode.get(id);
        let name = pdf.font(fonts.bytes(id)?, id, &widths, fallback)?;
        names.insert(id, name);
    }
    for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
        let (rgb, _) = color(settings, &paint.color, 1.)?;
        let alpha = coverage_alpha(settings, layer_opacity, paint)?;
        let gs = pdf.gstate(alpha, effective_blend(node_blend, paint))?;
        let isolated = !gs.is_empty();
        if isolated {
            pdf.content.push_str("q\n");
        }
        emit_gs(&mut pdf.content, &gs);
        let _ = writeln!(
            pdf.content,
            "{} {} {} rg",
            num(f64::from(rgb[0]))?,
            num(f64::from(rgb[1]))?,
            num(f64::from(rgb[2]))?
        );
        pdf.content.push_str("BT\n");
        for glyph in all_glyphs() {
            let Some(name) = names.get(glyph.font_id.as_str()) else {
                continue;
            };
            let _ = writeln!(pdf.content, "{name} {} Tf", num(glyph.size)?);
            let _ = writeln!(
                pdf.content,
                "{} 0 0 {} {} {} Tm <{:04x}> Tj",
                num(glyph.width_scale)?,
                num(-glyph.height_scale)?,
                num(glyph.x + glyph.ink_offset.x)?,
                num(glyph.y + glyph.ink_offset.y)?,
                glyph.id
            );
        }
        pdf.content.push_str("ET\n");
        if isolated {
            pdf.content.push_str("Q\n");
        }
    }
    Ok(true)
}

fn paint_has_varying_alpha(settings: Option<ColorSettings>, paint: &Paint) -> Result<bool, String> {
    if paint.stops.len() < 2 {
        return Ok(false);
    }
    let mut first: Option<f32> = None;
    for stop in &paint.stops {
        let alpha = if settings.is_none() {
            crate::color::unmanaged_straight(&stop.color)?[3]
        } else {
            color(settings, &stop.color, 1.)?.1
        };
        if first.is_some_and(|previous| (previous - alpha).abs() > 1e-5) {
            return Ok(true);
        }
        first = Some(alpha);
    }
    Ok(false)
}

/// Layer opacity × paint opacity × color alpha. Gradient stops that do not
/// share one alpha keep that coverage out of the single ExtGState; their RGB
/// shading is unchanged.
fn paint_color_alpha(settings: Option<ColorSettings>, paint: &Paint) -> Result<f32, String> {
    if paint.kind == "solid" || paint.stops.is_empty() {
        return Ok(color(settings, &paint.color, 1.)?.1);
    }
    if let Some(constant) = paint.constant_color() {
        return Ok(color(settings, constant, 1.)?.1);
    }
    let mut shared = None;
    for stop in &paint.stops {
        let alpha = color(settings, &stop.color, 1.)?.1;
        if shared.is_some_and(|previous: f32| (previous - alpha).abs() > 1e-5) {
            return Ok(1.);
        }
        shared = Some(alpha);
    }
    Ok(shared.unwrap_or(1.))
}

fn coverage_alpha(
    settings: Option<ColorSettings>,
    layer_opacity: f64,
    paint: &Paint,
) -> Result<f64, String> {
    Ok(
        (layer_opacity * paint.opacity * f64::from(paint_color_alpha(settings, paint)?))
            .clamp(0., 1.),
    )
}

fn effective_blend<'a>(node_blend: &'a str, paint: &'a Paint) -> &'a str {
    if paint.blend != "normal" {
        &paint.blend
    } else {
        node_blend
    }
}

/// ISO 32000-1 Table 136/137 standard PDF blend mode names (PascalCase).
/// Unsupported blend modes return `None` so vector PDF export fails closed.
pub(super) fn pdf_blend_mode(blend: &str) -> Option<&'static str> {
    match blend {
        "normal" | "pass-through" => Some("Normal"),
        "color-dodge" => Some("ColorDodge"),
        "color-burn" => Some("ColorBurn"),
        "soft-light" => Some("SoftLight"),
        other => crate::sketch_masks::interval_blend(other),
    }
}

/// Fills with a paint. `ops` emits the path construction operators inside the
/// caller's current coordinate system; the paint decides between direct color,
/// a clipped shading, or a clipped image XObject.
fn write_fill(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    node: &Node,
    paint: &Paint,
    layer_opacity: f64,
    node_blend: &str,
    evenodd: bool,
    allow_endpoint_pad: bool,
    ops: impl FnOnce(&mut String) -> Result<(), String>,
) -> Result<(), String> {
    if paint
        .spread_method
        .is_some_and(|spread| spread != crate::scene::GradientSpread::Pad)
    {
        return Err("Use a raster PDF to preserve gradient spreadMethod".into());
    }
    let blend = effective_blend(node_blend, paint);
    let endpoint_pad = allow_endpoint_pad
        && settings.is_none()
        && !node.mask
        && !pdf.in_mask
        && blend == "normal"
        && has_ordinary_axial_endpoint_pad(paint)?;
    let alpha = coverage_alpha(settings, layer_opacity, paint)?;
    let gs = pdf.gstate(alpha, blend)?;
    let clip = if evenodd { "W* n " } else { "W n " };
    match paint.kind.as_str() {
        "solid" => {
            let (rgb, _) = color(settings, &paint.color, 1.)?;
            solid(pdf, &gs, rgb, evenodd, ops)
        }
        "linear" | "radial" => match if endpoint_pad {
            None
        } else {
            gradient_solid(settings, paint)?
        } {
            Some(rgb) => solid(pdf, &gs, rgb, evenodd, ops),
            None => {
                let (name, matrix) = pdf.shading(settings, paint, node, endpoint_pad)?;
                pdf.content.push_str("q\n");
                emit_gs(&mut pdf.content, &gs);
                ops(&mut pdf.content)?;
                let _ = write!(pdf.content, "{clip}");
                write_transform(&mut pdf.content, matrix)?;
                let _ = write!(pdf.content, "{name} sh\nQ\n");
                Ok(())
            }
        },
        "angular" | "diamond" => match gradient_solid(settings, paint)? {
            Some(rgb) => solid(pdf, &gs, rgb, evenodd, ops),
            None => Err("Use a raster PDF to preserve angular or diamond gradients".into()),
        },
        "mesh" => {
            let uri = crate::mesh_gradient::rasterize_mesh_png_data_uri(paint, settings, 192, 192)?;
            let mut baked = paint.clone();
            baked.kind = "image".into();
            baked.fit = "stretch".into();
            baked.transform = None;
            baked.image = Some(uri.into());
            baked.mesh = None;
            let (name, width, height) = pdf.image(baked.image.as_deref().unwrap())?;
            let place = image_placement(&baked, node.width, node.height, width, height)
                .concat(Transform([1., 0., 0., -1., 0., 1.]));
            pdf.content.push_str("q\n");
            emit_gs(&mut pdf.content, &gs);
            ops(&mut pdf.content)?;
            let _ = write!(pdf.content, "{clip}");
            write_transform(&mut pdf.content, place)?;
            let _ = write!(pdf.content, "{name} Do\nQ\n");
            Ok(())
        }
        "image" => {
            let Some(uri) = paint.image.as_deref() else {
                return Ok(());
            };
            let (name, width, height) = pdf.image(uri)?;
            // Map the image unit square with its first (top) row at v=1, so
            // the top lands on the smaller design-space y.
            let place = image_placement(paint, node.width, node.height, width, height)
                .concat(Transform([1., 0., 0., -1., 0., 1.]));
            pdf.content.push_str("q\n");
            emit_gs(&mut pdf.content, &gs);
            ops(&mut pdf.content)?;
            let _ = write!(pdf.content, "{clip}");
            write_transform(&mut pdf.content, place)?;
            let _ = write!(pdf.content, "{name} Do\nQ\n");
            Ok(())
        }
        _ => Err(format!("Unsupported paint kind {}", paint.kind)),
    }
}

fn solid(
    pdf: &mut Pdf,
    gs: &str,
    rgb: [f32; 3],
    evenodd: bool,
    ops: impl FnOnce(&mut String) -> Result<(), String>,
) -> Result<(), String> {
    let isolated = !gs.is_empty();
    if isolated {
        pdf.content.push_str("q\n");
    }
    emit_gs(&mut pdf.content, gs);
    let _ = writeln!(
        pdf.content,
        "{} {} {} rg",
        num(f64::from(rgb[0]))?,
        num(f64::from(rgb[1]))?,
        num(f64::from(rgb[2]))?
    );
    ops(&mut pdf.content)?;
    pdf.content.push_str(if evenodd { "f*\n" } else { "f\n" });
    if isolated {
        pdf.content.push_str("Q\n");
    }
    Ok(())
}

fn split_closed_and_open(path: &Path) -> (Path, Path) {
    let mut closed = Path::default();
    let mut open = Path::default();
    for contour in path
        .commands
        .chunk_by(|_, next| !matches!(next, Command::Move(_)))
    {
        if contour.is_empty() {
            continue;
        }
        if matches!(contour.last(), Some(Command::Close)) {
            closed.commands.extend(contour.iter().cloned());
        } else {
            open.commands.extend(contour.iter().cloned());
        }
    }
    (closed, open)
}

fn write_native_center_stroke(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    s: &Stroke,
    rgb: [f32; 3],
    path: &Path,
    layer_opacity: f64,
    node_blend: &str,
) -> Result<(), String> {
    let alpha = coverage_alpha(settings, layer_opacity, &s.paint)?;
    let gs = pdf.gstate(alpha, effective_blend(node_blend, &s.paint))?;
    let dash_pattern = dash(s)?;
    let emit_miter = s.join == "miter" && (s.miter_limit - 10.).abs() > 1e-6;
    let isolated = !gs.is_empty() || dash_pattern.is_some() || emit_miter;
    if isolated {
        pdf.content.push_str("q\n");
    }
    emit_gs(&mut pdf.content, &gs);
    let _ = write!(
        pdf.content,
        "{} {} {} RG\n{} w\n",
        num(f64::from(rgb[0]))?,
        num(f64::from(rgb[1]))?,
        num(f64::from(rgb[2]))?,
        num(s.width)?
    );
    let cap = match s.cap.as_str() {
        "butt" => "0 J\n",
        "round" => "1 J\n",
        _ => "2 J\n",
    };
    let join = match s.join.as_str() {
        "miter" => "0 j\n",
        "round" => "1 j\n",
        _ => "2 j\n",
    };
    pdf.content.push_str(cap);
    pdf.content.push_str(join);
    // ISO 32000 default miter limit is 10; always emit explicit M when authored
    // miter_limit differs from 10 (including editor default 4).
    if emit_miter {
        pdf.content
            .push_str(&format!("{} M\n", num(s.miter_limit)?));
    }
    if let Some((values, phase)) = dash_pattern {
        let pattern = values
            .iter()
            .map(|v| num(*v))
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        let _ = writeln!(pdf.content, "[{pattern}] {} d", num(phase)?);
    }
    write_path(&mut pdf.content, path)?;
    pdf.content.push_str("S\n");
    if isolated {
        pdf.content.push_str("Q\n");
    }
    Ok(())
}

/// Center-aligned solid strokes stay true vector strokes; everything else
/// (alignment, width profiles, markers, center-dashes, gradient/image paint)
/// exports the kernel's own expanded outline geometry as a clipped fill.
#[allow(clippy::too_many_arguments)]
fn write_stroke(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    s: &Stroke,
    fill: &Path,
    evenodd: bool,
    path: &Path,
    layer_opacity: f64,
    node_blend: &str,
) -> Result<(), String> {
    let fill_outlines = |pdf: &mut Pdf, outlines: &[crate::path::Contour]| -> Result<(), String> {
        if outlines.is_empty() {
            return Ok(());
        }
        if matches!(s.paint.kind.as_str(), "linear" | "radial")
            && !s.paint.stops.is_empty()
            && gradient_solid(settings, &s.paint)?.is_none()
            && paint_has_varying_alpha(settings, &s.paint)?
        {
            return fade::write_gradient(
                pdf,
                doc,
                fonts,
                node,
                &s.paint,
                layer_opacity,
                effective_blend(node_blend, &s.paint),
                fade::GradientClip::Contours(outlines),
            );
        }
        write_fill(
            pdf,
            settings,
            node,
            &s.paint,
            layer_opacity,
            node_blend,
            false,
            false,
            |ops| write_contours(ops, outlines),
        )
    };
    if let Some(outlines) = crate::individual_stroke::expand_node_stroke(node, s, 0.01, 0.)? {
        return fill_outlines(pdf, &outlines);
    }
    let solid = if s.paint.kind == "solid" {
        Some(color(settings, &s.paint.color, 1.)?.0)
    } else {
        gradient_solid(settings, &s.paint)?
    };
    let has_dash = dash(s)?.is_some();
    let can_native_center = s.width_profile.is_empty()
        && crate::stroke::Marker::is_none(&s.start_marker)
        && crate::stroke::Marker::is_none(&s.end_marker)
        && !(s.center_dashes && has_dash)
        && solid.is_some();
    if s.align == "center" {
        if let Some(rgb) = solid.filter(|_| can_native_center) {
            return write_native_center_stroke(
                pdf,
                settings,
                s,
                rgb,
                path,
                layer_opacity,
                node_blend,
            );
        }
        let lines = path.flatten(Transform::default(), 0.01)?;
        let outlines = crate::stroke::expand(&lines, s, 0.01, 0.)?;
        return fill_outlines(pdf, &outlines);
    }
    // Inside/outside alignment applies only to closed contours clipped against
    // the node's fill region (or explicit separate vectorGeometry strokes whose
    // fill is non-empty); open subpaths otherwise stroke centered at 1x width.
    let (closed_path, open_path) =
        if node.clips_separate_stroke_to_fill() && !fill.commands.is_empty() {
            (path.clone(), Path::default())
        } else {
            split_closed_and_open(path)
        };
    if !closed_path.commands.is_empty() {
        let closed_lines = closed_path.flatten(Transform::default(), 0.01)?;
        let outlines = if node.clips_separate_stroke_to_fill() {
            crate::stroke::expand_clipped_to_fill(&closed_lines, s, 0.01, 0.)?
        } else {
            crate::stroke::expand(&closed_lines, s, 0.01, 0.)?
        };
        if !outlines.is_empty() {
            if s.align == "inside" {
                if !fill.commands.is_empty() {
                    pdf.content.push_str("q\n");
                    write_path(&mut pdf.content, fill)?;
                    pdf.content
                        .push_str(if evenodd { "W* n\n" } else { "W n\n" });
                    fill_outlines(pdf, &outlines)?;
                    pdf.content.push_str("Q\n");
                }
            } else if fill.commands.is_empty() {
                fill_outlines(pdf, &outlines)?;
            } else {
                let simple_primitive = matches!(
                    node.kind.as_str(),
                    "rectangle" | "ellipse" | "frame" | "section"
                ) && node.network.is_none()
                    && node.vector_geometry.is_none()
                    && node.boolean_operation.is_none()
                    && node.path_offset == 0.
                    && node.derived_path.is_none();
                let normalized_fill = if !evenodd && !simple_primitive {
                    let flat = fill.flatten(Transform::default(), 0.01)?;
                    Some(crate::boolean::boolean_with_rules(
                        &[flat],
                        crate::boolean::Operation::Union,
                        &[false],
                    )?)
                } else {
                    None
                };
                if normalized_fill.as_ref().is_some_and(Vec::is_empty) {
                    fill_outlines(pdf, &outlines)?;
                } else {
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for c in &outlines {
                        for p in &c.points {
                            min_x = min_x.min(p.x);
                            min_y = min_y.min(p.y);
                            max_x = max_x.max(p.x);
                            max_y = max_y.max(p.y);
                        }
                    }
                    if let Some(ref nf) = normalized_fill {
                        for c in nf {
                            for p in &c.points {
                                min_x = min_x.min(p.x);
                                min_y = min_y.min(p.y);
                                max_x = max_x.max(p.x);
                                max_y = max_y.max(p.y);
                            }
                        }
                    } else if let Some(b) = crate::bounds::path_bounds(fill, Transform::default()) {
                        min_x = min_x.min(b.x);
                        min_y = min_y.min(b.y);
                        max_x = max_x.max(b.x + b.width);
                        max_y = max_y.max(b.y + b.height);
                    }
                    let pad = 10.;
                    pdf.content.push_str("q\n");
                    let _ = writeln!(
                        pdf.content,
                        "{} {} {} {} re",
                        num(min_x - pad)?,
                        num(min_y - pad)?,
                        num((max_x - min_x) + pad * 2.)?,
                        num((max_y - min_y) + pad * 2.)?
                    );
                    if let Some(ref nf) = normalized_fill {
                        write_contours(&mut pdf.content, nf)?;
                    } else {
                        write_path(&mut pdf.content, fill)?;
                    }
                    pdf.content.push_str("W* n\n");
                    fill_outlines(pdf, &outlines)?;
                    pdf.content.push_str("Q\n");
                }
            }
        }
    }
    if !open_path.commands.is_empty() {
        if let Some(rgb) = solid.filter(|_| can_native_center) {
            write_native_center_stroke(
                pdf,
                settings,
                s,
                rgb,
                &open_path,
                layer_opacity,
                node_blend,
            )?;
        } else {
            let open_lines = open_path.flatten(Transform::default(), 0.01)?;
            let outlines = crate::stroke::expand(&open_lines, s, 0.01, 0.)?;
            fill_outlines(pdf, &outlines)?;
        }
    }
    Ok(())
}

/// Kernel dash strings are validated comma/space lists at document admission;
/// an all-zero pattern means "solid" exactly like `stroke::pattern`.
fn dash(s: &Stroke) -> Result<Option<(Vec<f64>, f64)>, String> {
    let mut values: Vec<f64> = s
        .dash
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|v| !v.is_empty())
        .map(|v| {
            v.parse::<f64>()
                .map_err(|_| "Invalid dash pattern".to_owned())
        })
        .collect::<Result<_, _>>()?;
    if values.iter().all(|v| *v == 0.) {
        return Ok(None);
    }
    if values.len() % 2 == 1 {
        let repeated = values.clone();
        values.extend(repeated);
    }
    Ok(Some((values, s.dash_offset)))
}

/// A gradient that carries no spatial variation exports as its constant color.
fn gradient_solid(
    settings: Option<ColorSettings>,
    paint: &Paint,
) -> Result<Option<[f32; 3]>, String> {
    if let Some(constant) = paint.constant_color() {
        return Ok(Some(color(settings, constant, 1.)?.0));
    }
    if paint.stops.is_empty() {
        return Ok(Some(color(settings, &paint.color, 1.)?.0));
    }
    let offset = paint.stops[0].offset;
    if paint.stops.iter().all(|stop| stop.offset == offset) && !has_interior_hard_stop(paint) {
        // Outside the scoped interior-step representation, retain the old fallback.
        let last = paint.stops.last().expect("stops checked");
        return Ok(Some(color(settings, &last.color, 1.)?.0));
    }
    Ok(None)
}

/// Place the PDF image unit square in node-local design space before the
/// top-row flip. The asset dimensions determine the aspect ratio for fit.
fn image_placement(
    paint: &Paint,
    width: f64,
    height: f64,
    image_width: u32,
    image_height: u32,
) -> Transform {
    let (iw, ih) = (f64::from(image_width), f64::from(image_height));
    if let Some(transform) = paint.transform {
        return Transform([width, 0., 0., height, 0., 0.]).concat(transform);
    }
    if paint.fit == "stretch" {
        return Transform([width, 0., 0., height, 0., 0.]);
    }
    let ratio = if paint.fit == "contain" {
        (width / iw).min(height / ih)
    } else {
        (width / iw).max(height / ih)
    };
    Transform([
        iw * ratio,
        0.,
        0.,
        ih * ratio,
        (width - iw * ratio) / 2.,
        (height - ih * ratio) / 2.,
    ])
}

fn emit_gs(content: &mut String, gs: &str) {
    if !gs.is_empty() {
        let _ = writeln!(content, "{gs} gs");
    }
}

fn write_transform(out: &mut String, m: Transform) -> Result<(), String> {
    let values = m.0.iter().map(|v| num(*v)).collect::<Result<Vec<_>, _>>()?;
    let _ = writeln!(out, "{} cm", values.join(" "));
    Ok(())
}

fn move_op(out: &mut String, p: Point) -> Result<(), String> {
    let _ = write!(out, "{} {} m ", num(p.x)?, num(p.y)?);
    Ok(())
}

fn write_path(out: &mut String, path: &Path) -> Result<(), String> {
    let (mut pen, mut first, mut open) = (Point::default(), Point::default(), false);
    for command in &path.commands {
        match *command {
            Command::Move(p) => {
                move_op(out, p)?;
                (pen, first, open) = (p, p, true);
            }
            Command::Line(p) => {
                if open {
                    let _ = write!(out, "{} {} l ", num(p.x)?, num(p.y)?);
                } else {
                    move_op(out, p)?;
                    (first, open) = (p, true);
                }
                pen = p;
            }
            Command::Quad(control, p) => {
                if !open {
                    move_op(out, pen)?;
                    (first, open) = (pen, true);
                }
                // Exact degree elevation, not a two-segment approximation.
                let a = pen.lerp(control, 2. / 3.);
                let b = p.lerp(control, 2. / 3.);
                let _ = write!(
                    out,
                    "{} {} {} {} {} {} c ",
                    num(a.x)?,
                    num(a.y)?,
                    num(b.x)?,
                    num(b.y)?,
                    num(p.x)?,
                    num(p.y)?
                );
                pen = p;
            }
            Command::Cubic(a, b, p) => {
                if !open {
                    move_op(out, pen)?;
                    (first, open) = (pen, true);
                }
                let _ = write!(
                    out,
                    "{} {} {} {} {} {} c ",
                    num(a.x)?,
                    num(a.y)?,
                    num(b.x)?,
                    num(b.y)?,
                    num(p.x)?,
                    num(p.y)?
                );
                pen = p;
            }
            Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => {
                // PDF has no arc operator; the kernel's rational pieces
                // downgrade to cubics at its documented error bound.
                for (from, piece) in crate::path::rational_arc(
                    center,
                    radius,
                    start,
                    sweep,
                    std::f64::consts::FRAC_PI_2,
                )? {
                    if !open {
                        move_op(out, from)?;
                        (first, open) = (from, true);
                    }
                    let (a, b, end) = piece.to_cubic(from);
                    let _ = write!(
                        out,
                        "{} {} {} {} {} {} c ",
                        num(a.x)?,
                        num(a.y)?,
                        num(b.x)?,
                        num(b.y)?,
                        num(end.x)?,
                        num(end.y)?
                    );
                    pen = end;
                }
            }
            Command::SmoothCorner(corner) => {
                if !open {
                    move_op(out, corner.point(0.))?;
                    (first, open) = (corner.point(0.), true);
                }
                // SVG exchange keeps the legacy 64-chord superellipse.
                for p in corner.legacy_points() {
                    let _ = write!(out, "{} {} l ", num(p.x)?, num(p.y)?);
                }
                pen = corner.point(std::f64::consts::FRAC_PI_2);
            }
            Command::Close => {
                if open {
                    out.push_str("h ");
                    pen = first;
                }
            }
        }
    }
    out.push('\n');
    Ok(())
}

fn write_contours(out: &mut String, contours: &[crate::path::Contour]) -> Result<(), String> {
    for contour in contours {
        if let Some((first, rest)) = contour.points.split_first() {
            move_op(out, *first)?;
            for p in rest {
                let _ = write!(out, "{} {} l ", num(p.x)?, num(p.y)?);
            }
            if contour.closed {
                out.push_str("h ");
            }
        }
    }
    out.push('\n');
    Ok(())
}

/// Straight sRGB components in [0, 1], applying the managed-document
/// conversion the CPU renderer uses; unmanaged hex is already sRGB.
fn color(
    settings: Option<ColorSettings>,
    value: &str,
    opacity: f32,
) -> Result<([f32; 3], f32), String> {
    if let Some(s) = settings.filter(|s| s.uses_encoded_p3()) {
        use crate::color::ColorSpace;
        let (space, rgb, alpha) = crate::color::parse(value, s.document_space)?;
        if !matches!(space, ColorSpace::DisplayP3 | ColorSpace::Srgb)
            || rgb.iter().any(|v| !(0. ..=1.).contains(v))
        {
            return Err("HDR or extended-range colors require an explicit raster encoding".into());
        }
        // Convert only tagged sRGB inputs. Untagged hex channels in a
        // Sketch P3 document already belong to the P3 working space.
        let working = s.to_working(rgb, space);
        return Ok((working.map(|v| v as f32), alpha as f32 * opacity));
    }
    let pixel = crate::color::pixel(settings, value, opacity)?;
    let straight = settings.map_or_else(
        || {
            let rgb = pixel.rgb();
            [rgb[0], rgb[1], rgb[2], pixel.0[3]]
        },
        |s| s.output(pixel, crate::color::ColorOutput::default()),
    );
    Ok((
        [straight[0], straight[1], straight[2]].map(|v| v.clamp(0., 1.)),
        straight[3].clamp(0., 1.),
    ))
}

/// Compact fixed-precision token; every exported number passes through here,
/// which doubles as the finite-value gate for the whole file.
fn num(v: f64) -> Result<String, String> {
    if !v.is_finite() {
        return Err("PDF export encountered a non-finite number".into());
    }
    let mut token = format!("{v:.4}");
    if token.contains('.') {
        token = token.trim_end_matches('0').trim_end_matches('.').to_owned();
    }
    if token == "-0" {
        token = "0".into();
    }
    Ok(token)
}

/// Hand-written object table: objects 1-2 are catalog and pages, followed by
/// `(page, content)` pairs for each exported page; shared resource objects
/// follow starting at `first_resource_object` (`3 + 2 * page_count`).
struct Pdf {
    first_resource_object: usize,
    encoded_p3: bool,
    blend_in_document_space: bool,
    in_mask: bool,
    content: String,
    objects: Vec<Vec<u8>>,
    gstates: BTreeMap<(u64, String), String>,
    gstate_list: Vec<(String, usize)>,
    shadings: BTreeMap<String, String>,
    shading_list: Vec<(String, usize)>,
    images: BTreeMap<String, (String, u32, u32)>,
    image_list: Vec<(String, usize)>,
    fonts: BTreeMap<String, usize>,
    font_records: Vec<PdfFontRecord>,
    font_list: Vec<(String, usize)>,
    icc_spaces: BTreeMap<Vec<u8>, usize>,
}

struct PdfFontRecord {
    name: String,
    base: String,
    cff: bool,
    upem: f64,
    descriptor_number: usize,
    descendant_number: usize,
    to_unicode_number: usize,
    widths: BTreeMap<u16, u32>,
    reverse_cmap: BTreeMap<u16, String>,
    to_unicode: BTreeMap<u16, String>,
}

impl Pdf {
    fn new() -> Self {
        Self::with_page_count(1)
    }

    fn with_page_count(page_count: usize) -> Self {
        Self {
            first_resource_object: 3 + 2 * page_count.max(1),
            encoded_p3: false,
            blend_in_document_space: false,
            in_mask: false,
            content: String::new(),
            objects: Vec::new(),
            gstates: BTreeMap::new(),
            gstate_list: Vec::new(),
            shadings: BTreeMap::new(),
            shading_list: Vec::new(),
            images: BTreeMap::new(),
            image_list: Vec::new(),
            fonts: BTreeMap::new(),
            font_records: Vec::new(),
            font_list: Vec::new(),
            icc_spaces: BTreeMap::new(),
        }
    }

    /// RGB samples are sRGB unless the caller passes the profile that actually
    /// describes them. DeviceRGB is not used for those samples.
    fn icc_color_space(&mut self, profile: &[u8]) -> Result<String, String> {
        if let Some(number) = self.icc_spaces.get(profile) {
            return Ok(format!("[/ICCBased {number} 0 R]"));
        }
        let body = crate::export::pdf_icc_based_object(profile)?;
        let number = self.add_object(body);
        self.icc_spaces.insert(profile.to_vec(), number);
        Ok(format!("[/ICCBased {number} 0 R]"))
    }

    fn srgb_color_space(&mut self) -> Result<String, String> {
        let profile = crate::export::srgb_icc_profile()?;
        self.icc_color_space(&profile)
    }

    fn working_color_space(&mut self) -> Result<String, String> {
        if self.encoded_p3 {
            self.icc_color_space(&crate::export::display_p3_icc_profile()?)
        } else {
            self.srgb_color_space()
        }
    }

    fn add_object(&mut self, body: Vec<u8>) -> usize {
        let number = self.first_resource_object + self.objects.len();
        self.objects.push(body);
        number
    }

    /// Empty when the state is the default (opaque normal), so ordinary
    /// opaque content never allocates an ExtGState object.
    fn gstate(&mut self, alpha: f64, blend: &str) -> Result<String, String> {
        let pdf_mode = pdf_blend_mode(blend)
            .ok_or_else(|| format!("Use a raster PDF for unsupported PDF blend mode {blend}"))?;
        if alpha == 1. && pdf_mode == "Normal" {
            return Ok(String::new());
        }
        self.blend_in_document_space = true;
        let key = (alpha.to_bits(), pdf_mode.to_owned());
        if let Some(name) = self.gstates.get(&key) {
            return Ok(name.clone());
        }
        let name = format!("/GS{}", self.gstate_list.len());
        let body = format!(
            "<< /Type /ExtGState /ca {} /CA {} /BM /{pdf_mode} >>",
            num(alpha)?,
            num(alpha)?,
        );
        let number = self.add_object(body.into_bytes());
        self.gstates.insert(key, name.clone());
        self.gstate_list.push((name.clone(), number));
        Ok(name)
    }

    /// Axial/radial shading object for one paint, deduplicated by parameters.
    /// Per ISO 32000-1 Table 78, `/Shading` dictionaries invoked with `sh` do
    /// not carry `/Matrix`; the returned transform is applied via `cm` right
    /// before `{name} sh` inside a `q ... Q` pair.
    fn shading(
        &mut self,
        settings: Option<ColorSettings>,
        paint: &Paint,
        node: &Node,
        endpoint_pad: bool,
    ) -> Result<(String, Transform), String> {
        let angle = paint.angle.to_radians();
        let scale = Transform([node.width, 0., 0., node.height, 0., 0.]);
        let (shading_type, coords, matrix) = if paint.kind == "linear" {
            match paint.transform {
                None => {
                    // The authored angle axis passes through the normalized
                    // center; multiplying by `length = |cos| + |sin|` ensures
                    // PDF's projection `dot(p - p0, u) / |u|^2` equals
                    // `((u - 0.5) * cos + (v - 0.5) * sin) / length + 0.5`.
                    let (s, c) = angle.sin_cos();
                    let length = (c.abs() + s.abs()).max(1e-12);
                    let (ux, uy) = (c * length, s * length);
                    (
                        2,
                        format!(
                            "{} {} {} {}",
                            num(0.5 - 0.5 * ux)?,
                            num(0.5 - 0.5 * uy)?,
                            num(0.5 + 0.5 * ux)?,
                            num(0.5 + 0.5 * uy)?
                        ),
                        scale,
                    )
                }
                Some(transform) => {
                    let coords = if endpoint_pad { "-1 0 2 0" } else { "0 0 1 0" };
                    (2, coords.into(), scale.concat(transform))
                }
            }
        } else {
            (
                3,
                "0.5 0.5 0 0.5 0.5 0.5".into(),
                paint
                    .transform
                    .map_or(scale, |transform| scale.concat(transform)),
            )
        };
        matrix.inverse()?;
        let key = format!(
            "{}|{coords}|{}|{}",
            paint.kind,
            self.encoded_p3,
            paint
                .stops
                .iter()
                .map(|s| format!("{}:{:?}", s.offset, s.color))
                .collect::<String>()
        );
        if let Some(name) = self.shadings.get(&key) {
            return Ok((name.clone(), matrix));
        }
        let function = if endpoint_pad {
            ordinary_axial_endpoint_function(paint)?
        } else if has_interior_hard_stop(paint) {
            plain_hard_stop_function(settings, paint)?
        } else {
            let stops = unique_stops(settings, paint)?;
            let component = |c: f32| num(f64::from(c));
            let first = &stops[0];
            let last = &stops[stops.len() - 1];
            // The function domain clamps to the stop span, matching the sampler's
            // partition behavior outside the authored offsets.
            if stops.len() == 2 {
                format!(
                    "<< /FunctionType 2 /Domain [{} {}] /C0 [{} {} {}] /C1 [{} {} {}] /N 1 >>",
                    num(first.0)?,
                    num(last.0)?,
                    component(first.1[0])?,
                    component(first.1[1])?,
                    component(first.1[2])?,
                    component(last.1[0])?,
                    component(last.1[1])?,
                    component(last.1[2])?
                )
            } else {
                let bounds = stops[1..stops.len() - 1]
                    .iter()
                    .map(|(offset, _)| num(*offset))
                    .collect::<Result<Vec<_>, _>>()?;
                let mut functions = Vec::with_capacity(stops.len() - 1);
                for pair in stops.windows(2) {
                    functions.push(format!(
                        "<< /FunctionType 2 /Domain [0 1] /C0 [{} {} {}] /C1 [{} {} {}] /N 1 >>",
                        component(pair[0].1[0])?,
                        component(pair[0].1[1])?,
                        component(pair[0].1[2])?,
                        component(pair[1].1[0])?,
                        component(pair[1].1[1])?,
                        component(pair[1].1[2])?
                    ));
                }
                let encode = "0 1 ".repeat(stops.len() - 1);
                format!(
                    "<< /FunctionType 3 /Domain [{} {}] /Functions [{}] /Bounds [{}] /Encode [{}] >>",
                    num(first.0)?,
                    num(last.0)?,
                    functions.join(" "),
                    bounds.join(" "),
                    encode.trim_end()
                )
            }
        };
        let space = self.working_color_space()?;
        let domain = if endpoint_pad { " /Domain [-1 2]" } else { "" };
        let body = format!(
            "<< /ShadingType {shading_type} /ColorSpace {space} /Coords [{coords}]{domain} /Function {function} /Extend [true true] >>"
        );
        let number = self.add_object(body.into_bytes());
        let name = format!("/Sh{}", self.shading_list.len());
        self.shadings.insert(key, name.clone());
        self.shading_list.push((name.clone(), number));
        Ok((name, matrix))
    }

    fn image(&mut self, uri: &str) -> Result<(String, u32, u32), String> {
        if let Some(hit) = self.images.get(uri) {
            return Ok(hit.clone());
        }
        let name = format!("/Im{}", self.image_list.len());
        let (number, width, height) = embed_image(self, uri)?;
        self.images
            .insert(uri.to_owned(), (name.clone(), width, height));
        self.image_list.push((name.clone(), number));
        Ok((name, width, height))
    }

    /// Embeds one font resource as a Type0 (Identity-H) CID font and returns
    /// its resource name. The whole font file is embedded, never subsetted
    /// (declared trade-off): document font resources already carry a 24 MB
    /// decoded budget in `Fonts::with_resources`, and whole-file embedding
    /// keeps cmap recovery and future re-use exact. TrueType outlines embed
    /// as /FontFile2 with a CIDFontType2 descendant; OpenType-CFF as
    /// /FontFile3 /Subtype/OpenType with CIDFontType0. /W lists the used
    /// glyphs' advances in 1000-unit glyph space, matching the shaped
    /// variation instance.
    fn font(
        &mut self,
        bytes: &[u8],
        id: &str,
        widths: &BTreeMap<u16, u32>,
        fallback_unicode: Option<&BTreeMap<u16, String>>,
    ) -> Result<String, String> {
        if let Some(&record_index) = self.fonts.get(id) {
            let record = &mut self.font_records[record_index];
            for (&gid, &advance) in widths {
                record.widths.entry(gid).or_insert(advance);
                record.to_unicode.entry(gid).or_insert_with(|| {
                    record
                        .reverse_cmap
                        .get(&gid)
                        .cloned()
                        .or_else(|| fallback_unicode.and_then(|m| m.get(&gid)).cloned())
                        .unwrap_or_default()
                });
            }
            return Ok(record.name.clone());
        }
        let face =
            ttf_parser::Face::parse(bytes, 0).map_err(|_| format!("Corrupt font resource {id}"))?;
        let mut reverse_cmap: BTreeMap<u16, String> = BTreeMap::new();
        if let Some(cmap) = face.tables().cmap {
            for subtable in cmap.subtables {
                if !subtable.is_unicode() {
                    continue;
                }
                subtable.codepoints(|cp| {
                    if let Some(ch) = char::from_u32(cp)
                        && !ch.is_control()
                        && let Some(gid) = subtable.glyph_index(cp)
                        && gid.0 != 0
                    {
                        reverse_cmap.entry(gid.0).or_insert_with(|| ch.to_string());
                    }
                });
            }
        }
        let mut to_unicode: BTreeMap<u16, String> = BTreeMap::new();
        for &gid in widths.keys() {
            if let Some(text) = reverse_cmap
                .get(&gid)
                .cloned()
                .or_else(|| fallback_unicode.and_then(|m| m.get(&gid)).cloned())
                && !text.is_empty()
            {
                to_unicode.insert(gid, text);
            }
        }
        let upem = f64::from(face.units_per_em().max(1));
        // Font-unit metrics rescale into glyph space (1000 units per em).
        let glyph_units = |value: f64| (value * 1000. / upem).round() as i64;
        let base = postscript_name(&face, id);
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(bytes, 6);
        let cff = face.tables().cff.is_some();
        let file_dictionary = if cff {
            format!(
                "/Subtype/OpenType/Filter/FlateDecode/Length1 {}/Length {}",
                bytes.len(),
                compressed.len()
            )
        } else {
            format!(
                "/Filter/FlateDecode/Length1 {}/Length {}",
                bytes.len(),
                compressed.len()
            )
        };
        let mut file = format!("<< {file_dictionary} >>\nstream\n").into_bytes();
        file.extend_from_slice(&compressed);
        file.extend_from_slice(b"\nendstream");
        let file_number = self.add_object(file);
        let bbox = face.global_bounding_box();
        let italic = face
            .tables()
            .post
            .map_or(0., |post| f64::from(post.italic_angle));
        // Symbolic (4) plus italic (64) when the face says so (italic or oblique).
        let flags = 4 | (u32::from(face.is_italic() || face.is_oblique()) * 64);
        let cap = face
            .tables()
            .os2
            .and_then(|os2| os2.capital_height())
            .unwrap_or_else(|| face.ascender());
        let descriptor = format!(
            "<< /Type/FontDescriptor/FontName/{base}/Flags {flags}/FontBBox [{} {} {} {}]/ItalicAngle {}/Ascent {}/Descent {}/CapHeight {}/StemV 80/FontFile{} {file_number} 0 R >>",
            glyph_units(f64::from(bbox.x_min)),
            glyph_units(f64::from(bbox.y_min)),
            glyph_units(f64::from(bbox.x_max)),
            glyph_units(f64::from(bbox.y_max)),
            num(italic)?,
            glyph_units(f64::from(face.ascender())),
            glyph_units(f64::from(face.descender())),
            glyph_units(f64::from(cap)),
            if cff { 3 } else { 2 },
        );
        let descriptor_number = self.add_object(descriptor.into_bytes());
        // Reserve the CIDFont descendant and ToUnicode CMap objects now; both
        // are serialized in `Pdf::finish_pages` after every text node has
        // merged its glyph advances and Unicode mappings.
        let descendant_number = self.add_object(Vec::new());
        let to_unicode_number = self.add_object(Vec::new());
        let type0 = format!(
            "<< /Type/Font/Subtype/Type0/BaseFont/{base}/Encoding/Identity-H/DescendantFonts [{descendant_number} 0 R]/ToUnicode {to_unicode_number} 0 R >>"
        );
        let type0_number = self.add_object(type0.into_bytes());
        let name = format!("/F{}", self.font_list.len());
        let record_index = self.font_records.len();
        self.font_records.push(PdfFontRecord {
            name: name.clone(),
            base,
            cff,
            upem,
            descriptor_number,
            descendant_number,
            to_unicode_number,
            widths: widths.clone(),
            reverse_cmap,
            to_unicode,
        });
        self.fonts.insert(id.to_owned(), record_index);
        self.font_list.push((name.clone(), type0_number));
        Ok(name)
    }

    fn resource_dictionary(
        &self,
        srgb: &str,
        used: Option<&std::collections::BTreeSet<&str>>,
    ) -> String {
        let mut resources = format!("/ColorSpace << /DefaultRGB {srgb} >> ");
        for (tag, list) in [
            ("/ExtGState", &self.gstate_list),
            ("/Shading", &self.shading_list),
            ("/XObject", &self.image_list),
            ("/Font", &self.font_list),
        ] {
            if list.is_empty() {
                continue;
            }
            resources.push_str(&format!("{tag} <<"));
            for (name, number) in list {
                if used.is_none_or(|used| used.contains(name.as_str())) {
                    let _ = write!(resources, " {name} {number} 0 R");
                }
            }
            resources.push_str(" >> ");
        }
        resources
    }

    fn finish(mut self, width: f64, height: f64) -> Result<Vec<u8>, String> {
        let content = std::mem::take(&mut self.content);
        let blend = self.blend_in_document_space;
        self.finish_pages(vec![FinishedPdfPage {
            width,
            height,
            content,
            blend_in_document_space: blend,
        }])
    }

    fn finish_pages(mut self, pages: Vec<FinishedPdfPage>) -> Result<Vec<u8>, String> {
        if pages.is_empty() {
            return Err("PDF book requires at least one page".into());
        }
        debug_assert_eq!(self.first_resource_object, 3 + 2 * pages.len());
        for record in &self.font_records {
            let glyph_units = |value: f64| (value * 1000. / record.upem).round() as i64;
            let gids: Vec<u16> = record.widths.keys().copied().collect();
            let mut w = String::from("/W [");
            let mut index = 0;
            while index < gids.len() {
                let mut end = index;
                while end + 1 < gids.len() && gids[end + 1] == gids[end] + 1 {
                    end += 1;
                }
                let _ = write!(w, " {} [", gids[index]);
                for gid in &gids[index..=end] {
                    let _ = write!(w, " {}", glyph_units(f64::from(record.widths[gid])));
                }
                w.push_str(" ]");
                index = end + 1;
            }
            w.push(']');
            let descendant = format!(
                "<< /Type/Font/Subtype/CIDFontType{}/BaseFont/{}/CIDSystemInfo <</Registry (Adobe)/Ordering (Identity)/Supplement 0>>/FontDescriptor {} 0 R/DW 1000 {w}{} >>",
                if record.cff { 0 } else { 2 },
                record.base,
                record.descriptor_number,
                if record.cff {
                    ""
                } else {
                    "/CIDToGIDMap/Identity"
                },
            );
            self.objects[record.descendant_number - self.first_resource_object] =
                descendant.into_bytes();
            let cmap_raw = encode_to_unicode_cmap(&record.to_unicode);
            let cmap_compressed = miniz_oxide::deflate::compress_to_vec_zlib(&cmap_raw, 6);
            let mut cmap_obj = format!(
                "<< /Filter/FlateDecode/Length {} >>\nstream\n",
                cmap_compressed.len()
            )
            .into_bytes();
            cmap_obj.extend_from_slice(&cmap_compressed);
            cmap_obj.extend_from_slice(b"\nendstream");
            self.objects[record.to_unicode_number - self.first_resource_object] = cmap_obj;
        }
        let space = self.working_color_space()?;
        let resources = self.resource_dictionary(&space, None);
        let stream = |dictionary: String, data: Vec<u8>| {
            let mut object =
                format!("<< {dictionary} /Length {} >>\nstream\n", data.len()).into_bytes();
            object.extend(data);
            object.extend_from_slice(b"\nendstream");
            object
        };
        let kids: Vec<String> = (0..pages.len())
            .map(|index| format!("{} 0 R", 3 + 2 * index))
            .collect();
        let pages_root = format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        );
        let mut objects = Vec::with_capacity(2 + 2 * pages.len() + self.objects.len());
        objects.push(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
        objects.push(pages_root.into_bytes());
        for (index, page_spec) in pages.into_iter().enumerate() {
            let content_number = 4 + 2 * index;
            // Calculate blend functions before the reader converts to the
            // display profile. Otherwise the same PDF changes appearance on
            // P3 and sRGB screens despite the color tags on its sources.
            let group = if self.encoded_p3 || page_spec.blend_in_document_space {
                format!("/Group << /S /Transparency /CS {space} /I true /K false >> ")
            } else {
                String::new()
            };
            let content = format!(
                "q 1 0 0 -1 0 {} cm\n{}Q\n",
                num(page_spec.height)?,
                page_spec.content
            );
            let page = format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] {group}/Resources <<{resources}>> /Contents {content_number} 0 R >>",
                num(page_spec.width)?,
                num(page_spec.height)?
            );
            objects.push(page.into_bytes());
            objects.push(stream(String::new(), content.into_bytes()));
        }
        objects.append(&mut self.objects);
        let mut output = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec();
        let mut offsets = vec![0];
        for (index, object) in objects.into_iter().enumerate() {
            offsets.push(output.len());
            output.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
            output.extend(object);
            output.extend_from_slice(b"\nendobj\n");
        }
        let xref = output.len();
        output.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for offset in offsets.iter().skip(1) {
            output.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        output.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );
        Ok(output)
    }
}

/// Emit a standard Adobe ToUnicode CMap mapping 2-byte big-endian glyph IDs
/// to UTF-16BE Unicode sequences (chunked at 100 entries per `beginbfchar`).
fn encode_to_unicode_cmap(entries: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut out = String::from(
        "/CIDInit /ProcSet findresource begin\n\
         12 dict begin\n\
         begincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n\
         /CMapType 2 def\n\
         1 begincodespacerange\n\
         <0000> <FFFF>\n\
         endcodespacerange\n",
    );
    let pairs: Vec<(u16, &str)> = entries
        .iter()
        .filter(|(_, s)| !s.is_empty())
        .map(|(&gid, s)| (gid, s.as_str()))
        .collect();
    for chunk in pairs.chunks(100) {
        let _ = writeln!(out, "{} beginbfchar", chunk.len());
        for &(gid, text) in chunk {
            let _ = write!(out, "<{:04X}> <", gid);
            for unit in text.encode_utf16() {
                let _ = write!(out, "{:04X}", unit);
            }
            out.push_str(">\n");
        }
        out.push_str("endbfchar\n");
    }
    out.push_str(
        "endcmap\n\
         CMapName currentdict /CMap defineresource pop\n\
         end\n\
         end\n",
    );
    out.into_bytes()
}

/// PostScript name of a face sanitized into a PDF name token; falls back to
/// a stable name derived from the font resource id.
fn postscript_name(face: &ttf_parser::Face, id: &str) -> String {
    let raw = crate::font::face_name_value(face, &[ttf_parser::name::name_id::POST_SCRIPT_NAME])
        .unwrap_or_else(|| format!("Font{id}"));
    let sanitized: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
        .collect();
    if sanitized.is_empty() {
        format!(
            "Font{}",
            id.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
        )
    } else {
        sanitized
    }
}

/// Scope the sided-limit repair to interior coincident stops. Preserve the
/// prior path if a 0/1 run has unequal colors: PDF Extend and the CPU pad
/// endpoint may cover a nonzero exterior area, not merely an exact sample.
fn has_interior_hard_stop(paint: &Paint) -> bool {
    if !matches!(paint.kind.as_str(), "linear" | "radial") {
        return false;
    }
    for boundary in [0., 1.] {
        let mut stops = paint.stops.iter().filter(|s| s.offset == boundary);
        if let Some(first) = stops.next()
            && stops.any(|s| s.color != first.color)
        {
            return false;
        }
    }
    let is_step = |a: &crate::scene::Stop, b: &crate::scene::Stop| {
        a.offset > 0. && a.offset < 1. && a.offset == b.offset && a.color != b.color
    };
    // Normal ordered ramps take an allocation-free linear scan. For authored
    // unsorted stops, preserve source order within each run as the CPU does.
    if paint.stops.is_sorted_by(|a, b| a.offset <= b.offset) {
        paint
            .stops
            .windows(2)
            .any(|pair| is_step(&pair[0], &pair[1]))
    } else {
        crate::gradient_color::sorted_stops(&paint.stops)
            .windows(2)
            .any(|pair| is_step(pair[0], pair[1]))
    }
}

// Only this ordinary transformed linear fill path is known to share its
// axial t=local x with the CPU sampler. Other callers keep existing admission.
fn has_ordinary_axial_endpoint_pad(paint: &Paint) -> Result<bool, String> {
    if paint.kind != "linear" || paint.transform.is_none() || paint.color_interpolation.is_some() {
        return Ok(false);
    }
    let changing_endpoint = [0., 1.].into_iter().any(|offset| {
        let mut run = paint.stops.iter().filter(|s| s.offset == offset);
        run.next()
            .is_some_and(|first| run.any(|s| s.color != first.color))
    });
    if !changing_endpoint {
        return Ok(false);
    }
    let Some(first) = paint.stops.first() else {
        return Ok(false);
    };
    let alpha = crate::color::unmanaged_straight(&first.color)?[3];
    for stop in &paint.stops[1..] {
        if crate::color::unmanaged_straight(&stop.color)?[3] != alpha {
            return Ok(false);
        }
    }
    Ok(true)
}

fn ordinary_axial_endpoint_function(paint: &Paint) -> Result<String, String> {
    let sorted = crate::gradient_color::sorted_stops(&paint.stops);
    let mut stops = Vec::with_capacity(sorted.len() + 4);
    let first = sorted[0];
    let last = sorted
        .iter()
        .find(|s| s.offset == 1.)
        .copied()
        .unwrap_or(sorted[sorted.len() - 1]);
    let lower = color(None, &first.color, 1.)?.0;
    let upper = color(None, &last.color, 1.)?.0;
    // Outside the authored range the CPU clamps its parameter, then selects
    // the first stop at an exact endpoint (not the final authored 1 stop).
    stops.push((-1., lower));
    if first.offset > 0. {
        stops.push((0., lower));
    }
    for stop in sorted.into_iter().take_while(|s| s.offset < 1.) {
        stops.push((stop.offset + 0.0, color(None, &stop.color, 1.)?.0));
    }
    stops.extend([(1., upper), (2., upper)]);
    fade::segmented_domain(stops, [-1., 2.], plain_rgb_segment)
}

fn plain_rgb_segment(lo: [f32; 3], hi: [f32; 3]) -> Result<String, String> {
    let component = |c: f32| num(f64::from(c));
    Ok(format!(
        "<< /FunctionType 2 /Domain [0 1] /C0 [{} {} {}] /C1 [{} {} {}] /N 1 >>",
        component(lo[0])?,
        component(lo[1])?,
        component(lo[2])?,
        component(hi[0])?,
        component(hi[1])?,
        component(hi[2])?
    ))
}

/// A repeated offset changes sided limits: keep both bordering colors.
fn plain_hard_stop_function(
    settings: Option<ColorSettings>,
    paint: &Paint,
) -> Result<String, String> {
    let stops = paint
        .stops
        .iter()
        .map(|s| Ok::<_, String>((s.offset + 0.0, color(settings, &s.color, 1.)?.0)))
        .collect::<Result<Vec<_>, _>>()?;
    fade::segmented(stops, plain_rgb_segment)
}

/// Sorted stop list with the final color retained at duplicate offsets; the
/// This legacy fallback keeps PDF output stable outside the extended axial
/// endpoint and interior hard-stop paths.
fn unique_stops(
    settings: Option<ColorSettings>,
    paint: &Paint,
) -> Result<Vec<(f64, [f32; 3])>, String> {
    let mut stops: Vec<(f64, [f32; 3])> = paint
        .stops
        .iter()
        .map(|s| Ok::<_, String>((s.offset, color(settings, &s.color, 1.)?.0)))
        .collect::<Result<_, _>>()?;
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut unique: Vec<(f64, [f32; 3])> = Vec::with_capacity(stops.len());
    for (offset, rgb) in stops {
        if unique.last().is_some_and(|(last, _)| *last == offset) {
            unique.last_mut().expect("checked").1 = rgb;
        } else {
            unique.push((offset, rgb));
        }
    }
    Ok(unique)
}

fn embed_image(pdf: &mut Pdf, uri: &str) -> Result<(usize, u32, u32), String> {
    if uri.len() > crate::scene::embedded_image_uri_limit(uri) {
        return Err("Image exceeds 12 MB encoded limit".into());
    }
    if !crate::raster_import::has_embedded_image_prefix(uri) {
        return Err("Unsupported image URI".into());
    }
    use base64::Engine as _;
    let (_, encoded) = uri.split_once(',').ok_or("Invalid image URI")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid image data")?;
    let stream = |dictionary: String, data: Vec<u8>| {
        let header = format!("<< {dictionary} /Length {} >>\nstream\n", data.len());
        let mut object = Vec::with_capacity(header.len() + data.len() + b"\nendstream".len());
        object.extend_from_slice(header.as_bytes());
        object.extend_from_slice(&data);
        object.extend_from_slice(b"\nendstream");
        object
    };
    if bytes.starts_with(&[0xFF, 0xD8]) {
        // JPEG bytes pass through untouched when EXIF orientation is identity
        // and the stored components already have a direct PDF color space;
        // DCTDecode is PDF-native and avoids lossy re-encoding. Oriented JPEGs
        // fall through to the orientation-normalized pixel decoder below so
        // viewers that ignore EXIF inside DCTDecode match the CPU renderer.
        // CMYK/YCCK JPEGs also decode to sRGB pixels: Adobe's inverted ink
        // samples are normalized by that decoder, and every orientation then
        // shares the same ICCBased sRGB strategy instead of reader-specific
        // DeviceCMYK conversion. The old no-EXIF passthrough emitted unscaled
        // DeviceCMYK while oriented exports decoded to sRGB.
        let info = jpeg_header_info(&bytes)?;
        if info.orientation == image::metadata::Orientation::NoTransforms
            && matches!(info.components, 1 | 3)
        {
            let (width, height, components) = (info.width, info.height, info.components);
            let colorspace = match components {
                1 => "/DeviceGray".to_string(),
                3 => {
                    let profile = jpeg_icc(&bytes)?.unwrap_or(crate::export::srgb_icc_profile()?);
                    pdf.icc_color_space(&profile)?
                }
                _ => return Err("Unsupported JPEG component count".into()),
            };
            let body = stream(
                format!(
                    "/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace {colorspace} /BitsPerComponent 8 /Filter /DCTDecode"
                ),
                bytes,
            );
            return Ok((pdf.add_object(body), width, height));
        }
    }
    let rgba = decode_image_srgb(&bytes)?;
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 {
        return Err("Image has no pixels".into());
    }
    let opaque = rgba.pixels().all(|pixel| pixel.0[3] == 255);
    let pixel_count = (width as usize).saturating_mul(height as usize);
    let mut rgb = Vec::with_capacity(pixel_count * 3);
    let mut alpha = if opaque {
        Vec::new()
    } else {
        Vec::with_capacity(pixel_count)
    };
    for pixel in rgba.pixels() {
        rgb.extend_from_slice(&pixel.0[..3]);
        if !opaque {
            alpha.push(pixel.0[3]);
        }
    }
    drop(rgba);
    let smask = (!opaque).then(|| {
        let compressed_alpha = miniz_oxide::deflate::compress_to_vec_zlib(&alpha, 6);
        drop(alpha);
        pdf.add_object(stream(
            format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode"),
            compressed_alpha,
        ))
    });
    let space = pdf.srgb_color_space()?;
    let mut dictionary = format!(
        "/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace {space} /BitsPerComponent 8 /Filter /FlateDecode"
    );
    if let Some(mask) = smask {
        dictionary.push_str(&format!(" /SMask {mask} 0 R"));
    }
    let compressed_rgb = miniz_oxide::deflate::compress_to_vec_zlib(&rgb, 6);
    drop(rgb);
    let body = stream(dictionary, compressed_rgb);
    Ok((pdf.add_object(body), width, height))
}

/// Walk JPEG marker segments to the first SOF: (width, height, components).
/// DCTDecode passthrough must state the true component count, which no other
/// header field carries.
fn jpeg_icc(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let mut at = 2;
    let mut parts: Vec<Option<Vec<u8>>> = Vec::new();
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            return Err("Malformed JPEG marker stream".into());
        }
        let marker = bytes[at + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        if marker == 0xFF {
            at += 1;
            continue;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if length < 2 || at + 2 + length > bytes.len() {
            return Err("Truncated JPEG marker".into());
        }
        if marker == 0xE2 {
            let payload = &bytes[at + 4..at + 2 + length];
            if let Some(rest) = payload.strip_prefix(b"ICC_PROFILE\0") {
                if rest.len() < 2 {
                    return Err("Truncated JPEG ICC chunk".into());
                }
                let seq = rest[0] as usize;
                let count = rest[1] as usize;
                if count == 0 || count > 16 || seq == 0 || seq > count {
                    return Err("Invalid JPEG ICC chunk index".into());
                }
                if parts.is_empty() {
                    parts.resize(count, None);
                }
                if parts.len() != count || parts[seq - 1].is_some() {
                    return Err("Inconsistent JPEG ICC profile".into());
                }
                parts[seq - 1] = Some(rest[2..].to_vec());
            }
        }
        at += 2 + length;
    }
    if parts.is_empty() {
        return Ok(None);
    }
    if parts.iter().any(Option::is_none) {
        return Err("Incomplete JPEG ICC profile".into());
    }
    let mut profile = Vec::new();
    for part in parts.into_iter().flatten() {
        profile.extend(part);
    }
    if profile.len() < 128 || &profile[36..40] != b"acsp" || &profile[16..20] != b"RGB " {
        return Err("JPEG ICC profile is not a usable RGB profile".into());
    }
    Ok(Some(profile))
}

/// Untagged samples stay byte-for-byte and are declared sRGB. A cICP space
/// other than sRGB, or an ICC profile, is converted before that declaration.
fn decode_image_srgb(bytes: &[u8]) -> Result<image::RgbaImage, String> {
    let container = crate::raster_import::inspect_container(bytes)?;
    if container.heic {
        let heic = crate::heic_decode::decode_ipcm(bytes)?;
        let rgba_img = image::RgbaImage::from_raw(heic.width, heic.height, heic.rgba)
            .ok_or("HEIC decoded dimensions mismatch")?;
        if heic.icc.is_none() {
            return Ok(rgba_img);
        }
        let mut image = image::DynamicImage::ImageRgba8(rgba_img).into_rgba32f();
        crate::image_color::to_sdr(&mut image, None, heic.icc.as_deref())?;
        let mut out = image::RgbaImage::new(image.width(), image.height());
        for (dst, src) in out.pixels_mut().zip(image.pixels()) {
            for channel in 0..4 {
                let value = f64::from(if channel == 3 {
                    src[channel]
                } else {
                    src[channel].clamp(0., 1.)
                });
                dst[channel] = (value * 255. + 0.5).clamp(0., 255.) as u8;
            }
        }
        return Ok(out);
    }
    let space = crate::image_color::png_space(bytes)?;
    if space.is_none()
        && let Some(linear) = crate::image_color::decode_cmyk_icc_jpeg(
            bytes,
            ColorSettings::default(),
            8192,
            8192,
            128 * 1024 * 1024,
            |_, _| Ok(()),
        )?
    {
        let settings = ColorSettings::default();
        let transform = settings.prepare_from_working(crate::color::ColorSpace::Srgb);
        let mut out = image::RgbaImage::new(linear.width(), linear.height());
        for (dst, src) in out.pixels_mut().zip(linear.pixels()) {
            let rgb = transform.apply([f64::from(src[0]), f64::from(src[1]), f64::from(src[2])]);
            for channel in 0..3 {
                dst[channel] = (rgb[channel].clamp(0., 1.) * 255.).round_ties_even() as u8;
            }
            dst[3] = (f64::from(src[3]).clamp(0., 1.) * 255.).round_ties_even() as u8;
        }
        return Ok(out);
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let profile = if space.is_none() {
        crate::image_color::icc(&mut decoder)?
    } else {
        None
    };
    let orientation = if let Some(orientation) = container.tiff_orientation {
        orientation
    } else {
        crate::image_color::orientation(&mut decoder)?
    };
    let mut decoded = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    decoded.apply_orientation(orientation);
    let convert = match space {
        Some(crate::color::ColorSpace::Srgb) | None if profile.is_none() => false,
        None => true,
        Some(_) => true,
    };
    if !convert {
        return Ok(decoded.into_rgba8());
    }
    let mut image = decoded.into_rgba32f();
    crate::image_color::to_sdr(&mut image, space, profile.as_deref())?;
    let mut out = image::RgbaImage::new(image.width(), image.height());
    for (dst, src) in out.pixels_mut().zip(image.pixels()) {
        for channel in 0..4 {
            let value = f64::from(if channel == 3 {
                src[channel]
            } else {
                src[channel].clamp(0., 1.)
            });
            dst[channel] = (value * 255.).round_ties_even() as u8;
        }
    }
    Ok(out)
}

struct JpegHeaderInfo {
    width: u32,
    height: u32,
    components: u8,
    orientation: image::metadata::Orientation,
}

fn jpeg_header_info(bytes: &[u8]) -> Result<JpegHeaderInfo, String> {
    use image::metadata::Orientation;
    let mut at = 2;
    let mut sof: Option<(u32, u32, u8)> = None;
    let mut orientation = Orientation::NoTransforms;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            return Err("Malformed JPEG marker stream".into());
        }
        let marker = bytes[at + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        if marker == 0xFF {
            // Fill byte before the real marker.
            at += 1;
            continue;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if length < 2 || at + 2 + length > bytes.len() {
            return Err("Truncated JPEG marker".into());
        }
        let payload = &bytes[at + 4..at + 2 + length];
        if marker == 0xE1 && payload.starts_with(b"Exif\0\0") {
            let parsed = crate::image_color::exif_orientation(payload)?;
            if parsed != Orientation::NoTransforms {
                orientation = parsed;
            }
        } else if sof.is_none()
            && (0xC0..=0xCF).contains(&marker)
            && !matches!(marker, 0xC4 | 0xC8 | 0xCC)
            && payload.len() >= 6
        {
            let height = u16::from_be_bytes([payload[1], payload[2]]);
            let width = u16::from_be_bytes([payload[3], payload[4]]);
            let components = payload[5];
            sof = Some((u32::from(width), u32::from(height), components));
        }
        at += 2 + length;
    }
    let (width, height, components) = sof.ok_or("JPEG SOF marker not found")?;
    Ok(JpegHeaderInfo {
        width,
        height,
        components,
        orientation,
    })
}

#[cfg(test)]
mod tests {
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
        let mut engine = Engine::new();
        engine.load_font(&kernel_font_bytes()).unwrap();
        // Text runs require schema 4, so this builder does not share the
        // schema-1 `document` helper.
        let doc = json!({
            "schemaVersion": 4,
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
        assert!(text.contains("/FontName/NotoSansSC"));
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
}
