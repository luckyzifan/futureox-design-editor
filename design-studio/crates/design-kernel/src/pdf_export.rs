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
//!   (/FontFile2 deterministically subsetted TrueType or /FontFile3 OpenType-CFF).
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
use std::{collections::BTreeMap, fmt::Write as _, io::Write as _};

#[path = "pdf_fade.rs"]
mod fade;
#[path = "pdf_links.rs"]
mod links;
mod num;
mod text_source;
use fade::coverage_alpha;
use num::{join_nums, num};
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
    links: Vec<links::PdfLinkAnnot>,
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
    pdf.page_height = height;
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
        pdf.ctm = Transform::default();
        pdf.page_height = spec.height;
        pdf.links.clear();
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
                let prev_ctm = pdf.ctm;
                if let Some(transform) = transform {
                    pdf.content.push_str("q\n");
                    write_transform(&mut pdf.content, transform)?;
                    pdf.ctm = prev_ctm.concat(transform);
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
                    pdf.ctm = prev_ctm;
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
                        let prev_ctm = pdf.ctm;
                        pdf.content.push_str("q\n");
                        write_transform(&mut pdf.content, combined)?;
                        pdf.ctm = prev_ctm.concat(combined);
                        visit_siblings(&mut pdf, doc.color_management, fonts, doc, slice, 1.)?;
                        pdf.content.push_str("Q\n");
                        pdf.ctm = prev_ctm;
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
            links: std::mem::take(&mut pdf.links),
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
                if num(width)?.as_str() == "0" || num(height)?.as_str() == "0" {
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
    // An isolated `normal` container with any non-normal blended descendant
    // needs a PDF transparency group (/I true) so child blends cannot leak
    // onto the backdrop behind the container.
    if !pdf.in_mask
        && node.blend == "normal"
        && layer_opacity == 1.
        && !node.children.is_empty()
        && subtree_has_non_normal_blend(doc, node, 0)
    {
        return fade::write_isolated(pdf, settings, fonts, doc, node, 1.);
    }
    // A plain layer's opacity applies once to its completed composite. Fading
    // each child or paint separately darkens overlapping regions inside the
    // node; keep the group's source-over composition in a transparency group
    // Form XObject and apply the opacity to that Form once.
    if (pdf.in_mask || node_blend == "normal")
        && layer_opacity < 1.
        && (!node.children.is_empty() || node.fills.len() + node.strokes.len() > 1)
    {
        if !pdf.in_mask
            && settings.is_none()
            && node.blend != "pass-through"
            && write_rect_group(pdf, doc, node, layer_opacity)?
        {
            return Ok(());
        }
        return fade::write_isolated(pdf, settings, fonts, doc, node, layer_opacity);
    }
    let prev_ctm = pdf.ctm;
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, node.transform)?;
    pdf.ctm = prev_ctm.concat(node.transform);
    visit_body(pdf, settings, fonts, doc, node, layer_opacity, node_blend)?;
    pdf.content.push_str("Q\n");
    pdf.ctm = prev_ctm;
    Ok(())
}

fn subtree_has_non_normal_blend(doc: &Document, node: &Node, depth: usize) -> bool {
    if depth >= 64 {
        return false;
    }
    for child_id in node.render_children() {
        let Some(child) = doc.nodes.get(child_id) else {
            continue;
        };
        if !child.visible || child.opacity <= 0. {
            continue;
        }
        if !matches!(child.blend.as_str(), "normal" | "pass-through") {
            return true;
        }
        if child
            .fills
            .iter()
            .any(|p| p.visible && p.opacity > 0. && p.blend != "normal")
            || child.strokes.iter().any(|s| {
                crate::individual_stroke::stroke_has_ink(child, s) && s.paint.blend != "normal"
            })
        {
            return true;
        }
        if child.blend == "pass-through" && subtree_has_non_normal_blend(doc, child, depth + 1) {
            return true;
        }
    }
    false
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
    let mut gradient_borders: Vec<Option<Path>> = Vec::with_capacity(node.strokes.len());
    for stroke in &node.strokes {
        let p = &stroke.paint;
        if stroke.visible
            && p.visible
            && matches!(p.kind.as_str(), "linear" | "radial" | "angular" | "diamond")
            && (p.color_interpolation.is_some() || pdf.in_mask || pdf.encoded_p3)
        {
            if pdf.in_mask || layer_opacity != 1. {
                return Err("Use a raster PDF for this gradient stroke".into());
            }
            let path = gradient::border_path(node, stroke)
                .ok_or("Use a raster PDF for this gradient stroke")?;
            gradient_borders.push(Some(path));
        } else {
            gradient_borders.push(None);
        }
    }
    // Plain horizontal text paints through native text operators with an
    // embedded Type0 font; everything else keeps the outline path below.
    let mut text = false;
    if node.kind == "text" {
        if !pdf.in_mask {
            links::collect_text_links(node, fonts, pdf.ctm, pdf.page_height, &mut pdf.links);
        }
        if let Some(fonts) = fonts
            && text_operators_apply(node)
        {
            text = write_text_operators(pdf, settings, node, fonts, layer_opacity, node_blend)?;
        }
    }
    let (fill, stroke) = if text {
        (Path::default(), Path::default())
    } else {
        node_geometry(fonts, node)?
    };
    // The CPU sampler treats plain shapes as even-odd and text/brush outlines as
    // nonzero; vector_geometry and vector networks declare their fill_rule explicitly.
    let evenodd = node.kind != "text"
        && node.vector_brush.is_none()
        && node
            .vector_geometry
            .as_ref()
            .map(|g| g.fill_rule.as_str())
            .or_else(|| node.network.as_ref().map(|g| g.fill_rule.as_str()))
            .is_none_or(|rule| rule == "evenodd");
    if !fill.commands.is_empty() {
        for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
            if matches!(paint.kind.as_str(), "linear" | "radial")
                && !paint.stops.is_empty()
                && fade::requires_gradient_fill(pdf, settings, paint)?
            {
                fade::write_gradient(
                    pdf,
                    doc,
                    fonts,
                    node,
                    paint,
                    layer_opacity,
                    paint.effective_blend(node_blend),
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
    for (s, border_band) in node.strokes.iter().zip(gradient_borders.iter()) {
        if let Some(band) = border_band {
            fade::write_gradient(
                pdf,
                doc,
                fonts,
                node,
                &s.paint,
                layer_opacity,
                s.paint.effective_blend(node_blend),
                fade::GradientClip::Border(band, s.width),
            )?;
        } else if !stroke.commands.is_empty() && crate::individual_stroke::stroke_has_ink(node, s) {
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
    // and must not become embedded commercial fonts. Check the caller's resolved
    // layout first so text styled with a resolved host system font falls back to
    // outlines using that real face instead of silently substituting Noto Sans SC.
    if fonts.local_source_fonts_enabled() {
        let resolved = fonts.node_layout(node, crate::font::node_wrap_limit(node))?;
        if resolved
            .glyphs
            .iter()
            .chain(resolved.list_marker_glyphs.iter())
            .any(|g| fonts.is_host_face(&g.font_id))
        {
            return Ok(false);
        }
    }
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
    let replacements = text_source::aliased_glyph_sources(pdf, fonts, node, &layout.glyphs);
    for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
        let (rgb, _) = color(settings, &paint.color, 1.)?;
        let alpha = coverage_alpha(settings, layer_opacity, paint)?;
        let gs = pdf.gstate(alpha, paint.effective_blend(node_blend))?;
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
        for (index, glyph) in all_glyphs().enumerate() {
            let Some(name) = names.get(glyph.font_id.as_str()) else {
                continue;
            };
            let replacement = replacements.get(&index).copied();
            if let Some(source) = replacement {
                text_source::begin_actual_text(&mut pdf.content, source);
            }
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
            if replacement.is_some() {
                pdf.content.push_str("EMC\n");
            }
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
    let blend = paint.effective_blend(node_blend);
    let endpoint_pad = allow_endpoint_pad
        && settings.is_none()
        && !node.mask
        && !pdf.in_mask
        && blend == "normal"
        && has_ordinary_axial_endpoint_pad(paint)?;
    let alpha = fade::fill_coverage_alpha(
        pdf,
        settings,
        layer_opacity,
        paint,
        allow_endpoint_pad && !node.mask && blend == "normal",
    )?;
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
    let gs = pdf.gstate(alpha, s.paint.effective_blend(node_blend))?;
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
        let pattern = join_nums(&values)?;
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
                s.paint.effective_blend(node_blend),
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
    for (index, value) in m.0.iter().enumerate() {
        if index > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{}", num(*value)?);
    }
    let _ = writeln!(out, " cm");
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

/// Hand-written object table: objects 1-2 are catalog and pages, followed by
/// `(page, content)` pairs for each exported page; shared resource objects
/// follow starting at `first_resource_object` (`3 + 2 * page_count`).
struct Pdf {
    first_resource_object: usize,
    encoded_p3: bool,
    blend_in_document_space: bool,
    in_mask: bool,
    ctm: Transform,
    page_height: f64,
    links: Vec<links::PdfLinkAnnot>,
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
    raw_bytes: Vec<u8>,
    bbox: [i64; 4],
    italic: f64,
    flags: u32,
    ascender: i64,
    descender: i64,
    cap_height: i64,
    file_number: usize,
    descriptor_number: usize,
    descendant_number: usize,
    to_unicode_number: usize,
    type0_number: usize,
    widths: BTreeMap<u16, u32>,
    reverse_cmap: BTreeMap<u16, char>,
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
            ctm: Transform::default(),
            page_height: 0.,
            links: Vec::new(),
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
                let offsets: Vec<f64> = stops[1..stops.len() - 1]
                    .iter()
                    .map(|(offset, _)| *offset)
                    .collect();
                let bounds = join_nums(&offsets)?;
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
                    bounds,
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
    /// its resource name. TrueType faces are deterministically subsetted to
    /// the document's used glyph IDs (preserving original GIDs for
    /// `/CIDToGIDMap/Identity`, `/W` widths and `ToUnicode` CMaps) when
    /// `Pdf::finish_pages` serializes the font objects; OpenType-CFF faces
    /// embed whole as `/FontFile3 /Subtype/OpenType` with `CIDFontType0`.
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
                        .map(|ch| ch.to_string())
                        .or_else(|| fallback_unicode.and_then(|m| m.get(&gid)).cloned())
                        .unwrap_or_default()
                });
            }
            return Ok(record.name.clone());
        }
        let face =
            ttf_parser::Face::parse(bytes, 0).map_err(|_| format!("Corrupt font resource {id}"))?;
        let mut reverse_cmap: BTreeMap<u16, char> = BTreeMap::new();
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
                        reverse_cmap.entry(gid.0).or_insert(ch);
                    }
                });
            }
        }
        let mut to_unicode: BTreeMap<u16, String> = BTreeMap::new();
        for &gid in widths.keys() {
            if let Some(text) = reverse_cmap
                .get(&gid)
                .map(|ch| ch.to_string())
                .or_else(|| fallback_unicode.and_then(|m| m.get(&gid)).cloned())
                && !text.is_empty()
            {
                to_unicode.insert(gid, text);
            }
        }
        let upem = f64::from(face.units_per_em().max(1));
        let glyph_units = |value: f64| (value * 1000. / upem).round() as i64;
        let base = postscript_name(&face, id);
        let cff = face.tables().cff.is_some();
        let bbox = face.global_bounding_box();
        let italic = face
            .tables()
            .post
            .map_or(0., |post| f64::from(post.italic_angle));
        let flags = 4 | (u32::from(face.is_italic() || face.is_oblique()) * 64);
        let cap = face
            .tables()
            .os2
            .and_then(|os2| os2.capital_height())
            .unwrap_or_else(|| face.ascender());
        // Reserve all five font objects; `Pdf::finish_pages` subsets TrueType
        // faces across every page's merged glyph set before serializing them.
        let file_number = self.add_object(Vec::new());
        let descriptor_number = self.add_object(Vec::new());
        let descendant_number = self.add_object(Vec::new());
        let to_unicode_number = self.add_object(Vec::new());
        let type0_number = self.add_object(Vec::new());
        let name = format!("/F{}", self.font_list.len());
        let record_index = self.font_records.len();
        self.font_records.push(PdfFontRecord {
            name: name.clone(),
            base,
            cff,
            upem,
            raw_bytes: bytes.to_vec(),
            bbox: [
                glyph_units(f64::from(bbox.x_min)),
                glyph_units(f64::from(bbox.y_min)),
                glyph_units(f64::from(bbox.x_max)),
                glyph_units(f64::from(bbox.y_max)),
            ],
            italic,
            flags,
            ascender: glyph_units(f64::from(face.ascender())),
            descender: glyph_units(f64::from(face.descender())),
            cap_height: glyph_units(f64::from(cap)),
            file_number,
            descriptor_number,
            descendant_number,
            to_unicode_number,
            type0_number,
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
        let links = std::mem::take(&mut self.links);
        self.finish_pages(vec![FinishedPdfPage {
            width,
            height,
            content,
            blend_in_document_space: blend,
            links,
        }])
    }

    fn finish_pages(mut self, pages: Vec<FinishedPdfPage>) -> Result<Vec<u8>, String> {
        if pages.is_empty() {
            return Err("PDF book requires at least one page".into());
        }
        debug_assert_eq!(self.first_resource_object, 3 + 2 * pages.len());
        for record in &self.font_records {
            let used_gids: std::collections::BTreeSet<u16> =
                record.widths.keys().copied().collect();
            let subset = (!record.cff)
                .then(|| {
                    crate::pdf_subset::subset_truetype(
                        &record.raw_bytes,
                        &used_gids,
                        &record.to_unicode,
                    )
                })
                .flatten();
            let (embed_bytes, font_name): (&[u8], String) = match subset.as_ref() {
                Some(sub) => (
                    sub.bytes.as_slice(),
                    format!("{}+{}", sub.tag_str(), record.base),
                ),
                None => (record.raw_bytes.as_slice(), record.base.clone()),
            };
            let compressed = miniz_oxide::deflate::compress_to_vec_zlib(embed_bytes, 6);
            let file_dictionary = if record.cff {
                format!(
                    "/Subtype/OpenType/Filter/FlateDecode/Length1 {}/Length {}",
                    embed_bytes.len(),
                    compressed.len()
                )
            } else {
                format!(
                    "/Filter/FlateDecode/Length1 {}/Length {}",
                    embed_bytes.len(),
                    compressed.len()
                )
            };
            let mut file = format!("<< {file_dictionary} >>\nstream\n").into_bytes();
            file.extend_from_slice(&compressed);
            file.extend_from_slice(b"\nendstream");
            self.objects[record.file_number - self.first_resource_object] = file;
            let descriptor = format!(
                "<< /Type/FontDescriptor/FontName/{font_name}/Flags {}/FontBBox [{} {} {} {}]/ItalicAngle {}/Ascent {}/Descent {}/CapHeight {}/StemV 80/FontFile{} {} 0 R >>",
                record.flags,
                record.bbox[0],
                record.bbox[1],
                record.bbox[2],
                record.bbox[3],
                num(record.italic)?,
                record.ascender,
                record.descender,
                record.cap_height,
                if record.cff { 3 } else { 2 },
                record.file_number,
            );
            self.objects[record.descriptor_number - self.first_resource_object] =
                descriptor.into_bytes();
            let type0 = format!(
                "<< /Type/Font/Subtype/Type0/BaseFont/{font_name}/Encoding/Identity-H/DescendantFonts [{} 0 R]/ToUnicode {} 0 R >>",
                record.descendant_number, record.to_unicode_number,
            );
            self.objects[record.type0_number - self.first_resource_object] = type0.into_bytes();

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
                "<< /Type/Font/Subtype/CIDFontType{}/BaseFont/{font_name}/CIDSystemInfo <</Registry (Adobe)/Ordering (Identity)/Supplement 0>>/FontDescriptor {} 0 R/DW 1000 {w}{} >>",
                if record.cff { 0 } else { 2 },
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
        let mut page_annot_refs: Vec<Vec<usize>> = Vec::with_capacity(pages.len());
        for page_spec in &pages {
            let mut refs = Vec::with_capacity(page_spec.links.len());
            for annot in &page_spec.links {
                refs.push(self.add_object(links::format_annot_object(annot)?));
            }
            page_annot_refs.push(refs);
        }
        let kids: Vec<String> = (0..pages.len())
            .map(|index| format!("{} 0 R", 3 + 2 * index))
            .collect();
        let pages_root = format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        );
        let object_count = 2 + 2 * pages.len() + self.objects.len();
        let estimated = 64usize
            .saturating_add(
                pages
                    .iter()
                    .map(|page| page.content.len().saturating_add(256))
                    .sum::<usize>(),
            )
            .saturating_add(
                self.objects
                    .iter()
                    .map(|object| object.len().saturating_add(48))
                    .sum::<usize>(),
            )
            .saturating_add(object_count.saturating_mul(24));
        let mut output = Vec::with_capacity(estimated);
        output.extend_from_slice(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
        let mut offsets = Vec::with_capacity(object_count + 1);
        offsets.push(0);
        let catalog = b"<< /Type /Catalog /Pages 2 0 R >>";
        offsets.push(output.len());
        let _ = write!(output, "1 0 obj\n");
        output.extend_from_slice(catalog);
        output.extend_from_slice(b"\nendobj\n");
        offsets.push(output.len());
        let _ = write!(output, "2 0 obj\n");
        output.extend_from_slice(pages_root.as_bytes());
        output.extend_from_slice(b"\nendobj\n");
        for (index, page_spec) in pages.into_iter().enumerate() {
            let page_number = 3 + 2 * index;
            let content_number = page_number + 1;
            // Calculate blend functions before the reader converts to the
            // display profile. Otherwise the same PDF changes appearance on
            // P3 and sRGB screens despite the color tags on its sources.
            let group = if self.encoded_p3 || page_spec.blend_in_document_space {
                format!("/Group << /S /Transparency /CS {space} /I true /K false >> ")
            } else {
                String::new()
            };
            let annots = if page_annot_refs[index].is_empty() {
                String::new()
            } else {
                let list: Vec<String> = page_annot_refs[index].iter().map(|n| format!("{n} 0 R")).collect();
                format!(" /Annots [{}]", list.join(" "))
            };
            let page = format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] {group}/Resources <<{resources}>> /Contents {content_number} 0 R{annots} >>",
                num(page_spec.width)?,
                num(page_spec.height)?
            );
            offsets.push(output.len());
            let _ = write!(output, "{page_number} 0 obj\n");
            output.extend_from_slice(page.as_bytes());
            output.extend_from_slice(b"\nendobj\n");
            let content_prefix = format!("q 1 0 0 -1 0 {} cm\n", num(page_spec.height)?);
            let content_length = content_prefix.len() + page_spec.content.len() + 2;
            offsets.push(output.len());
            let _ = write!(output, "{content_number} 0 obj\n");
            let _ = write!(output, "<<  /Length {content_length} >>\nstream\n");
            output.extend_from_slice(content_prefix.as_bytes());
            output.extend_from_slice(page_spec.content.as_bytes());
            output.extend_from_slice(b"Q\n\nendstream\nendobj\n");
        }
        for (index, object) in self.objects.iter().enumerate() {
            offsets.push(output.len());
            let _ = write!(output, "{} 0 obj\n", self.first_resource_object + index);
            output.extend_from_slice(object);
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
    let last = sorted[sorted.len() - 1];
    // Pad clamps t before sampling. At a repeated endpoint the CPU selects
    // the final authored stop; when approaching from inside, keep the
    // first stop at 1 as the left-hand limit of the gradient.
    let left = if first.offset == 0. {
        sorted[sorted.partition_point(|s| s.offset <= 0.) - 1]
    } else {
        first
    };
    let right_index = sorted.partition_point(|s| s.offset < 1.);
    let right_inside = sorted.get(right_index).copied().unwrap_or(last);
    let lower = color(None, &left.color, 1.)?.0;
    let upper = color(None, &last.color, 1.)?.0;
    stops.push((-1., lower));
    // Keep the whole exterior interval constant, even when the authored
    // first stop at zero is not the endpoint's winner.
    stops.push((0., lower));
    for stop in sorted.into_iter().take(right_index) {
        stops.push((stop.offset + 0.0, color(None, &stop.color, 1.)?.0));
    }
    stops.extend([
        (1., color(None, &right_inside.color, 1.)?.0),
        (1., upper),
        (2., upper),
    ]);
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

/// Sorted stop list with the final color retained at duplicate offsets.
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
    let (_, encoded) = uri.split_once(',').ok_or("Invalid image URI")?;
    let bytes = crate::data_uri::decode_base64_exact(encoded).map_err(|_| "Invalid image data")?;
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
    let (rgba, is_display_p3) = decode_image_for_pdf(&bytes)?;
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
    let space = if is_display_p3 {
        pdf.icc_color_space(&crate::export::display_p3_icc_profile()?)?
    } else {
        pdf.srgb_color_space()?
    };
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

mod jpeg_profile;
use jpeg_profile::jpeg_icc;

/// Untagged samples stay byte-for-byte and are declared sRGB. Explicit Display
/// P3 PNGs preserve their P3 primaries & code values with a Display P3 ICCBased
/// color space instead of being squashed to sRGB; other cICP/ICC inputs convert
/// to sRGB before tagging.
fn decode_image_for_pdf(bytes: &[u8]) -> Result<(image::RgbaImage, bool), String> {
    let container = crate::raster_import::inspect_container(bytes)?;
    if container.heic {
        let heic = crate::heic_decode::decode_ipcm(bytes)?;
        let rgba_img = image::RgbaImage::from_raw(heic.width, heic.height, heic.rgba)
            .ok_or("HEIC decoded dimensions mismatch")?;
        if heic.icc.is_none() {
            return Ok((rgba_img, false));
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
        return Ok((out, false));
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
        return Ok((out, false));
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
    if space == Some(crate::color::ColorSpace::DisplayP3) {
        return Ok((decoded.into_rgba8(), true));
    }
    let convert = match space {
        Some(crate::color::ColorSpace::Srgb) | None if profile.is_none() => false,
        None => true,
        Some(_) => true,
    };
    if !convert {
        return Ok((decoded.into_rgba8(), false));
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
    Ok((out, false))
}

#[cfg(test)]
fn decode_image_srgb(bytes: &[u8]) -> Result<image::RgbaImage, String> {
    Ok(decode_image_for_pdf(bytes)?.0)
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
mod tests;
