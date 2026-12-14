//! Lossless sRGB PNG export with bounded raster working surfaces.
use crate::{
    Engine, RenderOptions, fidelity::RasterProfile, math::Rect, measurement, renderer::Stats,
};
use std::io::Write;
mod backdrop_demand;
mod trim;

#[derive(Clone, Copy)]
pub(crate) enum ExportPadding {
    Extra(i32),
    Required(Rect),
}

pub const MAX_SIDE: u32 = 16384;
pub const MAX_PIXELS: u64 = 64_000_000;

pub(crate) fn analytic_png_tile_shape(output_width: u32) -> (u32, u32) {
    // One full-width row band shares the filter input and vector preparation
    // across the width: a 1920 px board drops from ten tiles to five. The
    // band stays inside the same eight MiB budget and the per-tile row height
    // is unchanged, so renderer working memory does not grow with the wider
    // tile. Tiles above 2048 px would multiply per-effect layer surfaces on
    // very wide pages, so the width is capped there.
    let width = output_width.clamp(1, 2048);
    let rows = (8 * 1024 * 1024 / (output_width.max(1) * 4)).clamp(1, 256);
    (width, rows)
}

/// Document-space raster region. The origin is never snapped to a device grid.
/// The right/bottom extent rounds outwards to whole output pixels; this does not
/// stretch the content. DPR, editor pan/zoom and page padding are not inputs.
#[derive(Clone, Copy, Debug, serde::Deserialize, serde::Serialize)]
pub struct ExportBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegionRequest {
    pub page_id: String,
    pub bounds: ExportBounds,
    pub scale: f64,
    /// None exports the page region. A selection isolates its top-level selected
    /// subtrees, retaining world transforms and their internal clips/effects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raster_profile: Option<RasterProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_output: Option<crate::color::ColorOutput>,
}

#[derive(serde::Serialize)]
pub struct RegionPlan {
    pub width: u32,
    pub height: u32,
    pub view: crate::View,
}

pub fn region_plan(bounds: ExportBounds, scale: f64) -> Result<RegionPlan, String> {
    if ![bounds.x, bounds.y, bounds.width, bounds.height, scale]
        .into_iter()
        .all(f64::is_finite)
        || bounds.width <= 0.
        || bounds.height <= 0.
        || !(0.001..=128.).contains(&scale)
        || bounds.x.abs().max(bounds.y.abs()) > 1e9
    {
        return Err("Invalid export region or scale (0.001–128)".into());
    }
    let pixels = |length: f64| {
        let value = length * scale;
        // Cancel only arithmetic round-off at an integer, not authored fractions.
        let integer = value.round();
        if integer >= 1. && (value - integer).abs() <= 8. * f64::EPSILON * value.abs().max(1.) {
            integer
        } else {
            value.ceil()
        }
    };
    let (width, height) = (pixels(bounds.width), pixels(bounds.height));
    if width > f64::from(MAX_SIDE) || height > f64::from(MAX_SIDE) {
        return Err("PNG export exceeds 16384 pixels per side or 64 million pixels".into());
    }
    let (width, height) = (width as u32, height as u32);
    validate_size(width, height)?;
    Ok(RegionPlan {
        width,
        height,
        view: crate::View {
            x: -bounds.x * scale,
            y: -bounds.y * scale,
            zoom: scale,
        },
    })
}

fn is_figma_export_document(doc: &crate::scene::Document, request: &RegionRequest) -> bool {
    let is_fig = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|v| v.get("source"))
        .and_then(serde_json::Value::as_str)
        == Some("figma");
    if !is_fig {
        return false;
    }
    let metadata = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("nodeMetadata"))
        .and_then(serde_json::Value::as_object);
    let has_sketch_binding = |id: &str| {
        doc.nodes
            .get(id)
            .is_some_and(|n| n.bindings.keys().any(|k| k.starts_with("sketch")))
            || metadata
                .and_then(|m| m.get(id))
                .and_then(|v| v.get("bindings"))
                .and_then(serde_json::Value::as_object)
                .is_some_and(|b| b.keys().any(|k| k.starts_with("sketch")))
    };
    fn subtree_has_sketch(
        doc: &crate::scene::Document,
        id: &str,
        check: &dyn Fn(&str) -> bool,
    ) -> bool {
        check(id)
            || doc
                .nodes
                .get(id)
                .is_some_and(|n| n.children.iter().any(|c| subtree_has_sketch(doc, c, check)))
    }
    if let Some(ids) = &request.node_ids {
        !ids.iter()
            .any(|id| subtree_has_sketch(doc, id, &has_sketch_binding))
    } else if let Some(page) = doc.pages.iter().find(|p| p.id == request.page_id) {
        !page
            .children
            .iter()
            .any(|id| subtree_has_sketch(doc, id, &has_sketch_binding))
    } else {
        true
    }
}

// Encoding options are orthogonal to raster planning and scene projection.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImageRegion {
    #[serde(default)]
    trim_transparent_pixels: bool,
    #[serde(default)]
    fit_trimmed: Option<trim::Fit>,
    /// 8 or 16. Absent keeps the encoder's current depth: unmanaged PNG stays
    /// 8-bit and a color-managed document stays 16-bit, byte for byte.
    #[serde(default)]
    bit_depth: Option<u8>,
    /// When true, paint the page's authored background behind the region
    /// (visible page fill paints opaque/semi-transparent; hidden alpha-0 fill
    /// stays transparent). Used for Figma slice exports (#2770).
    #[serde(default)]
    include_page_background: bool,
    #[serde(flatten)]
    region: RegionRequest,
}

/// Physical pixel density (`pHYs`, pixels per meter) for high-DPI PNG exports.
/// Matches Figma Desktop's 72 DPI baseline (`Math.round(scale * 72 / 0.0254)`,
/// e.g. `5669` px/m for 2x = 144 DPI). Omitted at <= 1x so baseline exports
/// stay unchanged and downscaled bitmaps are never enlarged on re-import.
pub(crate) fn png_pixel_dims(scale: f64) -> Option<png::PixelDimensions> {
    if !scale.is_finite() || scale <= 1. + 1e-9 {
        return None;
    }
    let ppu = (scale * (72.0 / 0.0254)).round();
    if !ppu.is_finite() || ppu < 1. || ppu > u32::MAX as f64 {
        return None;
    }
    let ppu = ppu as u32;
    Some(png::PixelDimensions {
        xppu: ppu,
        yppu: ppu,
        unit: png::Unit::Meter,
    })
}

fn png_ihdr_depth(bytes: &[u8]) -> Option<u8> {
    if bytes.len() >= 25 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") && &bytes[12..16] == b"IHDR" {
        Some(bytes[24])
    } else {
        None
    }
}

/// Change PNG channel depth only when the caller asked for the other one.
/// A matching request returns the original bytes, including compression.
fn rewrite_png_depth(bytes: Vec<u8>, requested: Option<u8>) -> Result<Vec<u8>, String> {
    let Some(depth) = requested else {
        return Ok(bytes);
    };
    if depth != 8 && depth != 16 {
        return Err("PNG color depth must be 8 or 16".into());
    }
    let current = png_ihdr_depth(&bytes).ok_or("PNG export is missing an IHDR bit depth")?;
    if current == depth {
        return Ok(bytes);
    }
    transcode_png_depth(&bytes, depth)
}

fn transcode_png_depth(bytes: &[u8], depth: u8) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let mut info = reader.info().clone();
    if info.color_type != png::ColorType::Rgba || info.interlaced {
        return Err("PNG depth conversion requires non-interlaced RGBA".into());
    }
    let wide = depth == 16;
    let (source_depth, target_depth) = if wide {
        (png::BitDepth::Eight, png::BitDepth::Sixteen)
    } else {
        (png::BitDepth::Sixteen, png::BitDepth::Eight)
    };
    if info.bit_depth != source_depth {
        return Err("Unexpected input channel depth".into());
    }
    let height = info.height;
    let mut converted = Vec::with_capacity(info.width as usize * if wide { 8 } else { 4 });
    info.bit_depth = target_depth;
    // PNG 3rd ed §11.3.3.5: sRGB and iCCP are mutually exclusive.
    if info.srgb.is_some() {
        info.icc_profile = None;
    }
    let cicp = info.coding_independent_code_points.take();
    let mut output = Vec::new();
    let mut encoder = png::Encoder::with_info(&mut output, info).map_err(|e| e.to_string())?;
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    if let Some(tag) = cicp {
        writer
            .write_chunk(
                png::chunk::ChunkType(*b"cICP"),
                &[
                    tag.color_primaries,
                    tag.transfer_function,
                    tag.matrix_coefficients,
                    u8::from(tag.is_video_full_range_image),
                ],
            )
            .map_err(|e| e.to_string())?;
    }
    let mut rows = writer.stream_writer().map_err(|e| e.to_string())?;
    for _ in 0..height {
        let row = reader
            .next_row()
            .map_err(|e| e.to_string())?
            .ok_or("Incomplete export row")?;
        converted.clear();
        if wide {
            // The byte-based renderer supplies the authoritative samples for
            // unmanaged documents. Expand their storage without recoloring.
            for &channel in row.data() {
                converted.extend_from_slice(&(u16::from(channel) * 257).to_be_bytes());
            }
        } else {
            converted.extend(row.data().chunks_exact(2).map(|pair| {
                ((u32::from(u16::from_be_bytes([pair[0], pair[1]])) * 255 + 32767) / 65535) as u8
            }));
        }
        rows.write_all(&converted).map_err(|e| e.to_string())?;
    }
    rows.finish().map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(output)
}

impl Engine {
    /// Shared wire entry point for the browser and native preparation worker.
    pub fn render_region_png_json(&mut self, request: &str) -> Result<Vec<u8>, String> {
        let request: ImageRegion = serde_json::from_str(request).map_err(|e| e.to_string())?;
        if request.bit_depth.is_some_and(|depth| depth != 8 && depth != 16) {
            return Err("PNG color depth must be 8 or 16".into());
        }
        let bytes = if request.trim_transparent_pixels && let Some(fit) = request.fit_trimmed {
            trim::fit(self, request.region, fit, request.bit_depth)?
        } else {
            let bytes = self.render_region_png_with_options(
                &request.region,
                request.bit_depth,
                request.include_page_background,
            )?;
            if request.trim_transparent_pixels {
                trim::transparent_edges(bytes)?
            } else {
                bytes
            }
        };
        rewrite_png_depth(bytes, request.bit_depth)
    }

    /// Standalone CPU PNG export, without editor, browser or platform state.
    /// Selection changes are temporary and restored even on a rendering error.
    pub fn render_region_png(&mut self, request: &RegionRequest) -> Result<Vec<u8>, String> {
        self.render_region_png_with_options(request, None, false)
    }

    pub(crate) fn render_region_png_with_depth(
        &mut self,
        request: &RegionRequest,
        bit_depth: Option<u8>,
    ) -> Result<Vec<u8>, String> {
        self.render_region_png_with_options(request, bit_depth, false)
    }

    pub(crate) fn render_region_png_with_options(
        &mut self,
        request: &RegionRequest,
        bit_depth: Option<u8>,
        include_page_background: bool,
    ) -> Result<Vec<u8>, String> {
        let plan = region_plan(request.bounds, request.scale)?;
        let pixel_dims = png_pixel_dims(request.scale);
        let mut value = serde_json::json!({
            "pageId": request.page_id, "width": plan.width, "height": plan.height,
            "view": plan.view, "transparent": !include_page_background, "grid": false,
        });
        if let Some(profile) = request.raster_profile {
            value["rasterProfile"] = serde_json::to_value(profile).map_err(|e| e.to_string())?;
        } else if self.color_settings().is_none()
            && bit_depth != Some(16)
            && request.scale <= 64.
            && plan.width <= 8192
            && plan.height <= 8192
            && u64::from(plan.width) * u64::from(plan.height) <= 8_388_608
            && self.doc.as_ref().is_some_and(|doc| {
                doc.raster_profile.unwrap_or(RasterProfile::Analytic) == RasterProfile::Analytic
                    && is_figma_export_document(doc, request)
            })
        {
            value["rasterProfile"] = serde_json::json!("figma");
        }
        let options = self.parse_options(value)?;
        let managed = self.color_settings().is_some();
        if (managed || options.raster_profile.is_export())
            && (plan.width > 8192
                || plan.height > 8192
                || u64::from(plan.width) * u64::from(plan.height) > 8_388_608)
        {
            return Err("Figma/managed export exceeds 8192 per side or 8388608 pixels".into());
        }
        if options.raster_profile.is_export() && request.scale > 64. {
            return Err("Figma export scale exceeds its 64x supersampling budget".into());
        }
        self.prepare_frame(&options)?;
        self.resolve_layout()?;
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before exporting")?;
        let page_index = doc
            .pages
            .iter()
            .position(|p| p.id == request.page_id)
            .ok_or("Page not found")?;
        let roots = if let Some(ids) = &request.node_ids {
            use std::collections::BTreeSet;
            let selected: BTreeSet<_> = ids.iter().map(String::as_str).collect();
            if selected.is_empty() || selected.len() > 1000 {
                return Err("Export selection requires 1–1000 nodes".into());
            }
            let page_roots: std::collections::HashSet<&str> = self
                .authored_document()
                .and_then(|source| source.pages.iter().find(|p| p.id == request.page_id))
                .into_iter()
                .flat_map(|page| page.children.iter().map(String::as_str))
                .collect();
            let mut mask_groups = std::collections::HashSet::new();
            if let Some(source) = self.authored_document() {
                for node in source
                    .nodes
                    .values()
                    .filter(|n| crate::sketch_masks::starts(n))
                {
                    let id = node.id.as_str();
                    let faded_shape = node.mask_type.as_deref() == Some("shape")
                        && crate::sketch_fade::active(node);
                    // Independent siblings keep the shape's geometric clip,
                    // even on the page. Only a selected shape contributes
                    // the shared opacity ramp over the selected paint.
                    if !page_roots.contains(id) || faded_shape {
                        mask_groups.insert(crate::repeat::derived_id(&format!(
                            "sketch-mask-chain/{id}"
                        )));
                    }
                    if faded_shape && selected.contains(id) {
                        mask_groups.insert(crate::sketch_fade::interval_id(id));
                    }
                }
            }
            let mut selection = RegionSelection {
                doc,
                selected,
                selected_subtrees: Default::default(),
                mask_groups,
                found: BTreeSet::new(),
                group_children: Vec::new(),
                local_transforms: Vec::new(),
            };
            let mut roots = Vec::new();
            for id in &doc.pages[page_index].children {
                selection.visit(id, crate::math::Transform::default(), false, &mut roots);
            }
            if selection.found.len() != selection.selected.len() {
                return Err(
                    "Export selection contains hidden nodes or nodes outside this page".into(),
                );
            }
            Some((roots, selection.group_children, selection.local_transforms))
        } else {
            None
        };
        let mut restore = None;
        if let Some((roots, groups, local_transforms)) = roots {
            let doc = self.doc.as_mut().expect("document checked");
            let children = std::mem::replace(
                &mut doc.pages[page_index].children,
                roots.iter().map(|(id, _)| id.clone()).collect(),
            );
            let transforms: Vec<_> = roots
                .into_iter()
                .chain(local_transforms)
                .map(|(id, matrix)| {
                    let node = doc.nodes.get_mut(&id).expect("selected node checked");
                    (id, std::mem::replace(&mut node.transform, matrix))
                })
                .collect();
            let groups: Vec<_> = groups
                .into_iter()
                .map(|(id, children)| {
                    let node = doc.nodes.get_mut(&id).expect("mask wrapper checked");
                    (id, std::mem::replace(&mut node.children, children))
                })
                .collect();
            restore = Some((children, transforms, groups));
        }
        let omitted_fills = {
            let doc = self.doc.as_mut().expect("document checked");
            let ids = doc.pages[page_index]
                .children
                .iter()
                .filter_map(|id| {
                    let root = &doc.nodes[id];
                    let node = if root.kind == "group"
                        && root.children.len() == 2
                        && root.children[1] == crate::sketch_fade::content_id(id)
                    {
                        &doc.nodes[&root.children[1]]
                    } else {
                        root
                    };
                    (node.kind == "frame"
                        && !node.fills.is_empty()
                        && crate::interop::sketch_binding(doc, node, "sketchOmitFrameFillInExport")
                            == Some("true"))
                    .then(|| node.id.clone())
                })
                .collect::<Vec<_>>();
            ids.into_iter()
                .map(|id| {
                    let node = doc.nodes.get_mut(&id).expect("export root exists");
                    (id, std::mem::take(&mut node.fills))
                })
                .collect::<Vec<_>>()
        };
        let projected = restore.is_some() || !omitted_fills.is_empty();
        if projected {
            self.invalidate_page_projection();
        }
        let result = if managed {
            self.render_color_png_with_density(
                &options,
                request.color_output.unwrap_or_default(),
                pixel_dims,
            )
        } else {
            match unmanaged_byte_space(request.color_output) {
                // One page-wide resolve policy and halo-aware tile path for every
                // region, including small crops. Viewport-dependent coverage or a
                // small-image fast path can otherwise change bytes at slice seams.
                // Display P3 converts those sRGB samples and tags the file. It does
                // not switch the document to linear-light compositing.
                Ok(space) => {
                    let doc = self.doc.as_ref().expect("document checked");
                    let coherent = options.raster_profile != RasterProfile::Analytic
                        && region_correlated_samples(
                            doc,
                            page_index,
                            options.raster_profile,
                            request.bounds,
                            plan.view.zoom,
                        );
                    let (tile_width, rows) = if options.raster_profile == RasterProfile::Analytic {
                        analytic_png_tile_shape(options.width)
                    } else if options.raster_profile.is_device_export()
                        && options.width <= 1024
                        && options.height <= 1024
                        && crate::renderer::clipped_opaque_frame(
                            doc,
                            &doc.pages[page_index].children,
                        )
                        .is_some_and(|frame| {
                            frame.children.iter().any(|id| {
                                doc.nodes[id]
                                    .effects
                                    .iter()
                                    .any(|effect| effect.visible && effect.gradient_blur.is_some())
                            }) && frame
                                .children
                                .iter()
                                .any(|id| doc.nodes[id].backdrop_effect().is_some())
                        })
                    {
                        // The root clip bounds all target planes. Render a
                        // small board once instead of filtering it per band.
                        // The byte band is at most 4 MiB; pressure still splits it.
                        (options.width, options.height)
                    } else {
                        (512, 128)
                    };
                    let reduced = request.scale < 1.
                        && options.raster_profile == RasterProfile::Analytic
                        && space == crate::color::ColorSpace::Srgb;
                    // Shadow source bounds, tile viewports and this frame all
                    // meet in the painter's device-sample coordinates.
                    let density = if options.raster_profile.is_export() {
                        2
                    } else {
                        1
                    };
                    let frame = Rect::new(0, 0, options.width * density, options.height * density);
                    self.with_png_region(reduced, frame, |engine| {
                        if bit_depth == Some(16) {
                            render_tiles_16_with_density(
                                engine,
                                &options,
                                tile_width,
                                rows,
                                coherent,
                                space,
                                pixel_dims,
                            )
                        } else {
                            render_tiles_with_density(
                                engine,
                                &options,
                                tile_width,
                                rows,
                                coherent,
                                space,
                                pixel_dims,
                            )
                        }
                    })
                }
                Err(error) => Err(error),
            }
        };
        // Restore the authored page and its cache boundary on errors too.
        if projected {
            self.invalidate_page_projection();
        }
        if !omitted_fills.is_empty() {
            let doc = self.doc.as_mut().expect("render preserves document");
            for (id, fills) in omitted_fills {
                doc.nodes
                    .get_mut(&id)
                    .expect("render preserves nodes")
                    .fills = fills;
            }
        }
        if let Some((children, transforms, groups)) = restore {
            let doc = self.doc.as_mut().expect("render preserves document");
            doc.pages[page_index].children = children;
            for (id, children) in groups {
                doc.nodes
                    .get_mut(&id)
                    .expect("render preserves nodes")
                    .children = children;
            }
            for (id, transform) in transforms {
                doc.nodes
                    .get_mut(&id)
                    .expect("render preserves nodes")
                    .transform = transform;
            }
        }
        result
    }
}

type ExportPlacement = (String, crate::math::Transform);

struct RegionSelection<'a, 'id> {
    doc: &'a crate::scene::Document,
    selected: std::collections::BTreeSet<&'id str>,
    selected_subtrees: std::collections::HashMap<&'a str, bool>,
    mask_groups: std::collections::HashSet<String>,
    found: std::collections::BTreeSet<String>,
    group_children: Vec<(String, Vec<String>)>,
    local_transforms: Vec<ExportPlacement>,
}

impl<'a> RegionSelection<'a, '_> {
    fn contains_selected(&mut self, id: &'a str) -> bool {
        if let Some(&contains) = self.selected_subtrees.get(id) {
            return contains;
        }
        let doc = self.doc;
        let node = &doc.nodes[id];
        let contains = self
            .selected
            .contains(node.repeat_origin.as_deref().unwrap_or(id))
            || node
                .children
                .iter()
                .any(|child| self.contains_selected(child));
        self.selected_subtrees.insert(id, contains);
        contains
    }

    fn visit(
        &mut self,
        id: &str,
        parent: crate::math::Transform,
        inside: bool,
        roots: &mut Vec<ExportPlacement>,
    ) {
        let doc = self.doc;
        let node = &doc.nodes[id];
        if !node.visible {
            return;
        }
        let matrix = parent.concat(node.transform);
        let source_id = node.repeat_origin.as_deref().unwrap_or(id);
        let chosen = self.selected.contains(source_id);
        if chosen {
            self.found.insert(source_id.to_owned());
            if !inside {
                roots.push((id.to_owned(), matrix));
            }
        }
        if !inside
            && !chosen
            && self.mask_groups.contains(id)
            && let Some((mask, children)) = node.children.split_first()
            && doc.nodes[mask].mask
            && !self.contains_selected(mask)
        {
            // The resolved Sketch group supplies coverage without displaying
            // the mask as paint. Keep only selected branches in that group.
            // Descendant placement stays relative to its original mask scope.
            let mut clipped = Vec::new();
            for child in children {
                self.visit(
                    child,
                    crate::math::Transform::default(),
                    false,
                    &mut clipped,
                );
            }
            if !clipped.is_empty() {
                let children = std::iter::once(mask.clone())
                    .chain(clipped.iter().map(|(id, _)| id.clone()))
                    .collect();
                self.group_children.push((id.to_owned(), children));
                self.local_transforms.extend(clipped);
                roots.push((id.to_owned(), matrix));
            }
            return;
        }
        for child in &node.children {
            self.visit(child, matrix, inside || chosen, roots);
        }
    }
}

/// An effect with no primitive hull stays inclusive. Unknown geometry must
/// not enable a sample graph that filter has not been admitted on.
fn effect_can_change_export(
    doc: &crate::scene::Document,
    id: &str,
    matrix: crate::math::Transform,
    export: ExportBounds,
    camera_scale: f64,
) -> bool {
    let node = &doc.nodes[id];
    if !camera_scale.is_finite() || camera_scale <= 0. {
        return true;
    }
    let Some(bounds) = painted_bounds(doc, id, matrix) else {
        return true;
    };
    let halo = node.effect_outset(matrix.max_scale() * camera_scale);
    let stroke = node
        .strokes
        .iter()
        .filter(|stroke| stroke.visible)
        .map(|stroke| crate::individual_stroke::node_max_stroke_width(node, stroke))
        .fold(0., f64::max)
        * matrix.max_scale();
    if !halo.is_finite() || !stroke.is_finite() {
        return true;
    }
    let margin = halo / camera_scale + stroke;
    if !margin.is_finite() || margin < 0. || margin > i32::MAX as f64 {
        return true;
    }
    let pad = margin.ceil() as i32;
    let Some(x0) = bounds.x.checked_sub(pad) else {
        return true;
    };
    let Some(y0) = bounds.y.checked_sub(pad) else {
        return true;
    };
    let Some(x1) = bounds
        .checked_right()
        .and_then(|edge| edge.checked_add(pad))
    else {
        return true;
    };
    let Some(y1) = bounds
        .checked_bottom()
        .and_then(|edge| edge.checked_add(pad))
    else {
        return true;
    };
    let (ex0, ey0) = (export.x.floor(), export.y.floor());
    let (ex1, ey1) = (
        (export.x + export.width).ceil(),
        (export.y + export.height).ceil(),
    );
    if ![ex0, ey0, ex1, ey1].into_iter().all(f64::is_finite) {
        return true;
    }
    f64::from(x1) >= ex0 && f64::from(y1) >= ey0 && ex1 >= f64::from(x0) && ey1 >= f64::from(y0)
}

fn painted_bounds(
    doc: &crate::scene::Document,
    id: &str,
    matrix: crate::math::Transform,
) -> Option<crate::math::Rect> {
    let node = &doc.nodes[id];
    if !node.visible || node.opacity <= 0. {
        return Some(crate::math::Rect::default());
    }
    let own = crate::geometry_support::leaf_control_bounds(node, matrix);
    if node.children.is_empty() {
        return own;
    }
    if own.is_none()
        && (node
            .fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.)
            || crate::individual_stroke::node_has_visible_stroke(node))
    {
        return None;
    }
    let mut bounds = own.unwrap_or_default();
    for child in &node.children {
        bounds = bounds.union(painted_bounds(
            doc,
            child,
            matrix.concat(doc.nodes[child].transform),
        )?);
    }
    Some(bounds)
}

fn region_correlated_samples(
    doc: &crate::scene::Document,
    page_index: usize,
    profile: RasterProfile,
    export: ExportBounds,
    scale: f64,
) -> bool {
    fn visit(
        doc: &crate::scene::Document,
        id: &str,
        count: &mut usize,
        backdrop: &mut bool,
        progressive_backdrop: &mut bool,
        parent: crate::math::Transform,
        export: ExportBounds,
        scale: f64,
    ) -> bool {
        let node = &doc.nodes[id];
        if !node.visible || node.opacity <= 0. {
            return true;
        }
        *count += node
            .fills
            .iter()
            .filter(|p| p.visible && p.opacity > 0.)
            .count()
            + node
                .strokes
                .iter()
                .filter(|s| crate::individual_stroke::stroke_has_ink(node, s))
                .count()
            + usize::from(node.clip && !node.children.is_empty());
        let effect = node.backdrop_effect();
        *backdrop |= effect.is_some();
        *progressive_backdrop |= effect.is_some_and(|effect| effect.gradient_blur.is_some());
        let matrix = parent.concat(node.transform);
        // Spatial filters keep single-plane export when they can paint into
        // this region. A filter whose conservative hull misses the export
        // must not switch the sample graph of unrelated geometry.
        let blocks = node.effects.iter().any(|effect| {
            effect.visible
                && !matches!(
                    effect.kind.as_str(),
                    "blur"
                        | "shadow"
                        | "inner-shadow"
                        | "background-blur"
                        | "glass"
                        | "texture"
                        | "noise"
                )
        }) && effect_can_change_export(doc, id, matrix, export, scale);
        let mut supported = !blocks;
        for child in &node.children {
            supported &= visit(
                doc,
                child,
                count,
                backdrop,
                progressive_backdrop,
                matrix,
                export,
                scale,
            );
        }
        supported
    }
    let (mut count, mut backdrop, mut progressive_backdrop) = (0, false, false);
    let roots = &doc.pages[page_index].children;
    let supported = roots.iter().fold(true, |supported, id| {
        visit(
            doc,
            id,
            &mut count,
            &mut backdrop,
            &mut progressive_backdrop,
            crate::math::Transform::default(),
            export,
            scale,
        ) && supported
    });
    // A transparent circular corner uses the same ordered byte accumulation
    // in the software region renderer as in a full PNG. Other software
    // single-paint exports keep their existing resolve.
    let correlated_single = count == 1
        && (profile.is_device_export()
            || profile == RasterProfile::FigmaSoftware
                && single_opaque_rounded_rectangle(doc, roots));
    progressive_backdrop || supported && (backdrop || count > 1 || correlated_single)
}

fn single_opaque_rounded_rectangle(doc: &crate::scene::Document, ids: &[String]) -> bool {
    let mut found = None;
    for id in ids {
        let Some(node) = doc.nodes.get(id) else {
            return false;
        };
        if !node.visible || node.opacity <= 0. {
            continue;
        }
        if found.is_some() {
            return false;
        }
        found = Some(node);
    }
    let Some(node) = found else {
        return false;
    };
    if opaque_rounded_rectangle(node) {
        return true;
    }
    // Unclipped transparent container (such as a FIG `SYMBOL` component,
    // `INSTANCE`, `GROUP`, or `SECTION` with `PASS_THROUGH` / `NORMAL` blend)
    // wrapping one opaque rounded rectangle.
    matches!(node.kind.as_str(), "frame" | "group" | "section")
        && !node.clip
        && !node.mask
        && node.mask_chain.is_none()
        && node.opacity == 1.
        && matches!(node.blend.as_str(), "normal" | "pass-through")
        && node.effects.iter().all(|effect| !effect.visible)
        && node
            .fills
            .iter()
            .all(|fill| !fill.visible || fill.opacity <= 0.)
        && node
            .strokes
            .iter()
            .all(|stroke| !stroke.visible || stroke.width <= 0.)
        && single_opaque_rounded_rectangle(doc, &node.children)
}

fn opaque_rounded_rectangle(node: &crate::scene::Node) -> bool {
    if !matches!(node.kind.as_str(), "rectangle" | "frame")
        || node.mask
        || node.mask_chain.is_some()
        || !node.children.is_empty()
        || node.opacity != 1.
        || !matches!(node.blend.as_str(), "normal" | "pass-through")
        || node.smoothing != 0.
        || !node.radii.iter().any(|&radius| radius > 0.)
        || node.effects.iter().any(|effect| effect.visible)
        || crate::individual_stroke::node_has_visible_stroke(node)
    {
        return false;
    }
    node.fills
        .iter()
        .find(|fill| fill.visible && fill.opacity > 0.)
        .is_some_and(|fill| {
            fill.kind == "solid"
                && fill.opacity == 1.
                && matches!(fill.blend.as_str(), "normal" | "pass-through")
                && crate::color::unmanaged_straight(&fill.color).is_ok_and(|rgba| rgba[3] == 1.)
        })
}

#[derive(serde::Serialize)]
pub struct SvgBrushLayer {
    pub fill: String,
    pub stroke: String,
    pub color: String,
    pub opacity: f32,
}
#[derive(serde::Serialize)]
pub struct SvgPaths {
    pub fill: String,
    pub stroke: String,
    /// Present only for compound brushes; the serializer paints these layers
    /// instead of the flattened outline with the node's first fill.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layers: Option<Vec<SvgBrushLayer>>,
}
pub fn svg_paths(
    node: &crate::scene::Node,
    fonts: &crate::font::Fonts,
) -> Result<SvgPaths, String> {
    let paths = if node.kind == "text" {
        crate::path::LocalPaths::Text(fonts.node_path_shared(node)?)
    } else {
        crate::path::LocalPaths::Owned(node.paths()?)
    };
    let (fill, stroke) = paths.pair();
    let mut layers = None;
    if let Some(brush) = node.vector_brush.as_deref()
        && !brush.layers.is_empty()
    {
        let guide = node
            .network
            .as_ref()
            .ok_or("Vector brush requires a guide network")?;
        let sampled = crate::vector_brush::layer_paths(
            guide,
            brush,
            node.brush_width_profile(),
            node.dynamic_stroke.as_deref(),
            node.dynamic_base_width(),
        )?;
        layers = Some(
            sampled
                .into_iter()
                .map(|(path, color, opacity)| {
                    SvgBrushLayer {
                        fill: path.svg_data(),
                        stroke: path.svg_data(),
                        color,
                        opacity,
                    }
                })
                .collect(),
        );
    }
    Ok(SvgPaths {
        fill: fill.svg_data(),
        stroke: stroke.svg_data(),
        layers,
    })
}

/// Calculate measurements for a target node (hover distance display).
///
/// Returns measurements to the nearest parent edges and sibling nodes,
/// sorted by distance (closest first), limited to 8 measurements.
pub fn calculate_node_measurements(
    engine: &mut Engine,
    target_id: &str,
) -> Result<Vec<measurement::Measurement>, String> {
    let doc = engine.doc.as_ref().ok_or("No document loaded")?;
    measurement::calculate_measurements(doc, target_id)
}

/// A single backdrop stage over local solid paints has no transitive spatial
/// dependency. Certify its actual ray/filter inputs inside the root's existing
/// halo before omitting the export-only duplicate padding. General graphs keep
/// the old padding guard, including multiple consumers, masks and sample planes.
fn single_backdrop_covered_by_root_halo(
    doc: &crate::scene::Document,
    page: &crate::scene::Page,
    camera: crate::math::Transform,
    tile: crate::math::Rect,
) -> bool {
    use crate::{
        math::{Rect, Transform},
        scene::{Effect, Node},
    };
    fn visit<'a>(
        doc: &'a crate::scene::Document,
        id: &str,
        parent: Transform,
        consumer: &mut Option<(&'a Node, &'a Effect, Transform)>,
    ) -> bool {
        let n = &doc.nodes[id];
        if !n.visible || n.opacity <= 0. {
            return true;
        }
        let matrix = parent.concat(n.transform);
        if matrix.inverse().is_err()
            || n.mask
            || doc.mask_child(n).is_some()
            || n.fills
                .iter()
                .chain(n.strokes.iter().map(|s| &s.paint))
                .any(|p| p.visible && p.kind != "solid")
        {
            return false;
        }
        let backdrop = n.backdrop_effect();
        if n.effects
            .iter()
            .filter(|e| e.visible)
            .any(|e| !backdrop.is_some_and(|b| std::ptr::eq(e, b)))
        {
            return false;
        }
        if let Some(effect) = backdrop {
            if consumer.is_some()
                || (effect.kind == "glass"
                    && (effect.glass.is_none()
                        || crate::optics::GlassShape::from_node(n).is_none()))
            {
                return false;
            }
            *consumer = Some((n, effect, matrix));
        }
        n.render_children()
            .iter()
            .all(|child| visit(doc, child, matrix, consumer))
    }
    let mut consumer = None;
    if !page
        .children
        .iter()
        .all(|id| visit(doc, id, camera, &mut consumer))
    {
        return false;
    }
    let Some((node, effect, matrix)) = consumer else {
        return false;
    };
    if effect.sketch_backdrop {
        // Sketch clamps to the entire captured shape, so the portable
        // Gaussian proof for a cropped single consumer does not apply.
        return false;
    }
    let halo = crate::geometry_snapshot::effect_halo(node, matrix);
    if !(0..=2048).contains(&halo) {
        return false;
    }
    let sigma = effect.backdrop_radius() * matrix.max_scale() / 2.;
    let Ok(radii) = crate::effects::gaussian_box_radii(sigma) else {
        return false;
    };
    let source = if let Some((shape, glass)) =
        crate::optics::GlassShape::from_node(node).zip(effect.glass.as_ref())
    {
        // Ordinary inverses were certified above, so changing this validation
        // rectangle cannot change inverse selection or coordinate phase.
        let Ok(samples) =
            crate::optics::input_region(tile.expand(2048), tile, shape, matrix, glass, None)
        else {
            return false;
        };
        samples
    } else {
        tile
    };
    let support = radii.into_iter().sum::<u32>() as i32;
    let required = source.expand(support);
    let retained: Rect = tile.expand(halo);
    required.intersect(retained) == required
}

/// Enumerate in painter order. Both the one-tile path and the frame index use
/// the same transformed bounds and unrounded support contribution.
pub(crate) fn visit_backdrops(
    doc: &crate::scene::Document,
    roots: &[String],
    camera: crate::math::Transform,
    projected_color_capture: bool,
    mut emit: impl FnMut(crate::math::Rect, f64),
) -> Result<(), String> {
    fn visit(
        doc: &crate::scene::Document,
        id: &str,
        parent: crate::math::Transform,
        projected_color_capture: bool,
        emit: &mut impl FnMut(crate::math::Rect, f64),
    ) -> Result<(), String> {
        let n = &doc.nodes[id];
        if !n.visible || n.opacity <= 0. {
            return Ok(());
        }
        let matrix = parent.concat(n.transform);
        if let Some(fx) = n.backdrop_effect() {
            let (path, _) = n.paths()?;
            let mut support = fx.backdrop_outset(matrix.max_scale());
            if let Some(rotated) = projected_color_capture
                .then(|| {
                    crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, n, fx, matrix)
                })
                .flatten()
            {
                support = support.max(rotated.world_outset(fx));
            } else if projected_color_capture
                && crate::sketch_progressive_blur::RotatedBackdrop::for_color_only(
                    doc, n, fx, matrix,
                )
                .is_some()
            {
                // Bound the capture and output bilinear samples in device pixels,
                // including rotation and raster coverage across the lens edge.
                support = support.max(5.);
            }
            emit(path.control_bounds(matrix), support);
        }
        // Boolean operands contribute geometry to their parent, not separate paints.
        for child in n.render_children() {
            visit(doc, child, matrix, projected_color_capture, emit)?;
        }
        Ok(())
    }
    for (i, id) in roots.iter().enumerate() {
        if i % 64 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        visit(doc, id, camera, projected_color_capture, &mut emit)?;
    }
    Ok(())
}

pub(crate) fn backdrop_padding(
    engine: &Engine,
    options: &RenderOptions,
    tile: crate::math::Rect,
) -> Result<i32, String> {
    use crate::math::Transform;
    let mut total = 0.;
    let density = if options.raster_profile.is_export() {
        2.
    } else {
        1.
    };
    if let Some(doc) = &engine.doc {
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        let v = options.view;
        let camera = Transform([v.zoom, 0., 0., v.zoom, v.x, v.y]);
        if options.raster_profile == crate::fidelity::RasterProfile::Analytic
            && doc.color_management.is_none()
            && single_backdrop_covered_by_root_halo(doc, page, camera, tile)
        {
            return Ok(0);
        }
        // The 2048-pixel support limit is in source coordinates. Export budget
        // accounting keeps that window so a page of separated readers is still
        // rejected instead of being cropped.
        let region = tile.expand((2048. / density) as i32);
        let projected_color_capture =
            options.raster_profile == RasterProfile::Analytic && doc.color_management.is_none();
        visit_backdrops(
            doc,
            &page.children,
            camera,
            projected_color_capture,
            |bounds, support| {
                if !bounds.intersect(region).empty() {
                    total += support;
                }
            },
        )?;
    }
    checked_backdrop_padding(total, density)
}

/// Certify a smaller physical extent for a Figma viewport rejected by the
/// summed admission rule. A uniform Sketch backdrop samples the complete
/// shape capture, never an unbounded region outside that capture.
pub(crate) fn sketch_viewport_backdrop_extent(
    engine: &Engine,
    options: &RenderOptions,
    viewport: crate::math::Rect,
) -> Result<crate::math::Rect, String> {
    use crate::{
        math::{Rect, Transform},
        scene::Document,
    };

    fn collect(
        doc: &Document,
        id: &str,
        parent: Transform,
        captures: &mut Vec<Rect>,
    ) -> Result<i32, String> {
        let node = &doc.nodes[id];
        if !node.visible || node.opacity <= 0. {
            return Ok(0);
        }
        let matrix = parent.concat(node.transform);
        if node
            .effects
            .iter()
            .any(|effect| effect.visible && effect.kind == "zoom-blur")
        {
            return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
        }
        if let Some(effect) = node.backdrop_effect() {
            if !effect.sketch_backdrop
                || effect.gradient_blur.is_some()
                || !matches!(node.kind.as_str(), "rectangle" | "ellipse" | "vector")
            {
                return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
            }
            let (path, _) = node.paths()?;
            let bounds = path.control_bounds(matrix);
            if bounds.empty()
                || bounds.checked_right().is_none()
                || bounds.checked_bottom().is_none()
            {
                return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
            }
            captures.push(bounds);
        }
        let mut children_halo = 0;
        // Boolean operand geometry is folded into its parent. The painter
        // does not render the operands' effects as separate layers.
        for child in node.render_children() {
            children_halo = children_halo.max(collect(doc, child, matrix, captures)?);
        }
        Ok(crate::geometry_snapshot::effect_halo(node, matrix).saturating_add(children_halo))
    }

    let doc = engine
        .doc
        .as_ref()
        .ok_or("Load a document before rendering")?;
    let page = doc
        .pages
        .iter()
        .find(|page| page.id == options.page_id)
        .ok_or("Page not found")?;
    let v = options.view;
    let camera = Transform([v.zoom * 2., 0., 0., v.zoom * 2., v.x * 2., v.y * 2.]);
    let mut captures = Vec::new();
    let mut halo = 0;
    for (i, id) in page.children.iter().enumerate() {
        if i % 64 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        halo = halo.max(collect(doc, id, camera, &mut captures)?);
    }
    if captures.is_empty() {
        return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
    }
    checked_backdrop_padding(f64::from(halo), 1.)?;
    let mut required = viewport.expand(halo);
    loop {
        crate::render_cancellation::checkpoint()?;
        let before = required;
        for &capture in &captures {
            // Include the capture's rounded edge and bilinear neighbours.
            if capture.intersect(required.expand(2)).empty() {
                continue;
            }
            let margin = [
                i64::from(viewport.x) - i64::from(capture.x),
                i64::from(viewport.y) - i64::from(capture.y),
                i64::from(capture.right()) - i64::from(viewport.right()),
                i64::from(capture.bottom()) - i64::from(viewport.bottom()),
            ]
            .into_iter()
            .max()
            .unwrap_or_default();
            checked_backdrop_padding((margin + i64::from(halo) + 2) as f64, 1.)?;
            required = required.union(capture.expand(halo + 2));
        }
        if before == required {
            return Ok(required);
        }
    }
}

/// Reduce the working extent of an unmanaged analytic display tile. Keep
/// the existing budget check and allow later backdrop readers to grow the
/// region needed from earlier paints.
pub(crate) fn tile_backdrop_padding(
    engine: &Engine,
    options: &RenderOptions,
    tile: crate::math::Rect,
) -> Result<i32, String> {
    use crate::math::Transform;

    let Some(doc) = &engine.doc else { return Ok(0) };
    let page = doc
        .pages
        .iter()
        .find(|p| p.id == options.page_id)
        .ok_or("Page not found")?;
    let v = options.view;
    let camera = Transform([v.zoom, 0., 0., v.zoom, v.x, v.y]);
    if single_backdrop_covered_by_root_halo(doc, page, camera, tile) {
        return Ok(0);
    }

    let search = tile.expand(2048);
    let mut backdrops = Vec::new();
    let mut original_total = 0.;
    let mut unknown_bounds = false;
    visit_backdrops(doc, &page.children, camera, false, |bounds, support| {
        unknown_bounds |= bounds.empty();
        if !bounds.intersect(search).empty() {
            original_total += support;
            backdrops.push((bounds, support));
        }
    })?;
    let original_padding = checked_backdrop_padding(original_total, 1.)?;
    if original_padding == 0
        || unknown_bounds
        || doc.nodes.values().any(|node| {
            node.visible
                && node.effects.iter().any(|effect| {
                    effect.visible && matches!(effect.kind.as_str(), "glass" | "zoom-blur")
                })
        })
    {
        return Ok(original_padding);
    }

    // Ancestor filters can make a backdrop outside the tile visible. The
    // existing page halo bounds that reach. Growing it in reverse paint
    // order also keeps chains of earlier sibling reads.
    let page_halo =
        crate::cpu_frame_plan::PageHalo::build(doc, &page.children, camera, false)?.pixels;
    let mut needed = tile.expand(page_halo);
    let mut total: f64 = 0.;
    for (bounds, support) in backdrops.into_iter().rev() {
        if !bounds
            .expand(support.ceil() as i32 + 2)
            .intersect(needed)
            .empty()
        {
            total += support;
            needed = tile.expand(page_halo + total.ceil() as i32);
        }
    }
    Ok(original_padding.min(total.ceil() as i32))
}

pub(crate) const BACKDROP_PADDING_BUDGET_ERROR: &str =
    "PNG backdrop dependency padding exceeds its 1024-pixel budget";

pub(crate) fn checked_backdrop_padding(total: f64, density: f64) -> Result<i32, String> {
    // Backdrop reads depend on earlier siblings' filter inputs as well as
    // ancestor filters. Reserve their source support before cropping a tile.
    if !total.is_finite() || total * density > 1024. {
        return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
    }
    Ok(total.ceil() as i32)
}

pub fn validate_size(width: u32, height: u32) -> Result<(), String> {
    if width == 0
        || height == 0
        || width > MAX_SIDE
        || height > MAX_SIDE
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("PNG export exceeds 16384 pixels per side or 64 million pixels".into());
    }
    Ok(())
}

#[cfg(test)]
mod backdrop_budget_tests {
    use super::*;
    use crate::{View, math::Rect};
    use serde_json::json;
    fn document(far: bool) -> String {
        let mut nodes = serde_json::Map::new();
        let mut children = vec!["base".to_string()];
        nodes.insert("base".into(), json!({"id":"base","kind":"rectangle","width":64,"height":64,"fills":[{"kind":"solid","color":"#4488cc"}]}));
        for i in 0..4 {
            let id = format!("blur{i}");
            children.push(id.clone());
            nodes.insert(id.clone(), json!({"id":id,"kind":"rectangle","width":128,"height":128,
                "transform":[1,0,0,1,if far {1500} else {0},0],
                "effects":[{"kind":"background-blur","visible":true,"radius":200,"color":"#000000","opacity":1,"x":0,"y":0,"spread":0,"amount":0}]}));
        }
        json!({"schemaVersion":1,"id":"d","name":"budget","pages":[{"id":"p","name":"page","children":children,"background":"#ffffff"}],"nodes":nodes}).to_string()
    }
    fn options() -> RenderOptions {
        RenderOptions {
            page_id: "p".into(),
            width: 64,
            height: 64,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: false,
            grid: false,
            checkerboard: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Figma,
            interactive_effects: false,
        }
    }
    #[test]
    fn doubled_export_ignores_backdrops_outside_admissible_source_support() {
        let mut engine = Engine::new();
        engine.load_document(&document(true)).unwrap();
        assert_eq!(
            backdrop_padding(&engine, &options(), Rect::new(0, 0, 64, 64)).unwrap(),
            0
        );
        let pixels = engine.render(&options()).unwrap();
        let mut plain: serde_json::Value = serde_json::from_str(&document(true)).unwrap();
        plain["pages"][0]["children"] = json!(["base"]);
        plain["nodes"]
            .as_object_mut()
            .unwrap()
            .retain(|id, _| id == "base");
        engine.load_document(&plain.to_string()).unwrap();
        assert_eq!(pixels, engine.render(&options()).unwrap());
    }
    #[test]
    fn tile_padding_skips_distant_backdrops_within_the_existing_budget() {
        let mut engine = Engine::new();
        let mut far: serde_json::Value = serde_json::from_str(&document(true)).unwrap();
        for (id, node) in far["nodes"].as_object_mut().unwrap() {
            if id != "base" {
                node["effects"][0]["radius"] = json!(50);
            }
        }
        engine.load_document(&far.to_string()).unwrap();
        let analytic = RenderOptions {
            raster_profile: RasterProfile::Analytic,
            ..options()
        };
        let tile = Rect::new(0, 0, 64, 64);
        assert_eq!(backdrop_padding(&engine, &analytic, tile).unwrap(), 400);
        assert_eq!(tile_backdrop_padding(&engine, &analytic, tile).unwrap(), 0);
        for far in [true, false] {
            engine.load_document(&document(far)).unwrap();
            assert!(
                tile_backdrop_padding(&engine, &analytic, tile)
                    .unwrap_err()
                    .contains("1024")
            );
        }
    }

    #[test]
    fn tile_padding_keeps_earlier_reads_in_a_backdrop_chain() {
        let mut roots = Vec::new();
        let mut nodes = serde_json::Map::new();
        for (i, x) in (256..600).step_by(16).enumerate() {
            let id = format!("ink{i}");
            nodes.insert(
                id.clone(),
                json!({
                    "id":id,"kind":"rectangle","width":16,"height":80,"transform":[1,0,0,1,x,0],
                    "fills":[{"kind":"solid","color":if i % 2 == 0 {"#f84260"} else {"#3268cc"}}]
                }),
            );
            roots.push(id);
        }
        for (i, x) in [280, 332, 384, 436, 488].into_iter().enumerate() {
            let id = format!("blur{i}");
            nodes.insert(id.clone(), json!({
                "id":id,"kind":"rectangle","width":65,"height":80,"transform":[1,0,0,1,x,0],
                "effects":[{"kind":"background-blur","visible":true,"radius":24,"color":"#000000"}]
            }));
            roots.push(id);
        }
        let doc = json!({"schemaVersion":1,"id":"d","name":"chain",
            "pages":[{"id":"p","name":"page","children":roots,"background":"#ffffff"}],"nodes":nodes});
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = RenderOptions {
            width: 672,
            height: 80,
            raster_profile: RasterProfile::Analytic,
            ..options()
        };
        let tile = Rect::new(512, 0, 64, 80);
        assert_eq!(tile_backdrop_padding(&engine, &options, tile).unwrap(), 240);
        let full = engine.render(&options).unwrap();
        let expected: Vec<_> = full
            .chunks_exact(options.width as usize * 4)
            .flat_map(|row| &row[tile.x as usize * 4..tile.right() as usize * 4])
            .copied()
            .collect();
        let actual = engine.render_device_rect(&options, 512, 0, 64, 80).unwrap();
        assert_eq!(actual, expected);
    }

    #[test]
    fn world_tile_update_rejects_over_budget_backdrops_before_residency() {
        let mut engine = Engine::new();
        engine.load_document(&document(false)).unwrap();
        let analytic = RenderOptions {
            raster_profile: RasterProfile::Analytic,
            ..options()
        };
        let error = match engine.update_tiled_frame(&analytic, None) {
            Err(error) => error,
            Ok(_) => panic!("over-budget backdrop tiles must be rejected"),
        };
        assert!(error.contains("1024"), "{error}");
        assert_eq!(
            engine
                .tiled_renderer()
                .map(|renderer| renderer.resident_tile_count())
                .unwrap_or(1),
            0
        );
    }

    #[test]
    fn genuinely_local_over_budget_chain_remains_rejected() {
        let mut engine = Engine::new();
        engine.load_document(&document(false)).unwrap();
        assert!(
            backdrop_padding(&engine, &options(), Rect::new(0, 0, 64, 64))
                .unwrap_err()
                .contains("1024")
        );
    }

    #[test]
    fn analytic_png_uses_actual_backdrop_dependencies_across_output_bands() {
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        for i in 0..28 {
            let group = format!("group{i}");
            let ink = format!("ink{i}");
            let first = format!("first{i}");
            let last = format!("last{i}");
            roots.push(group.clone());
            nodes.insert(
                group.clone(),
                json!({"id":group,"kind":"frame","width":56,"height":54,
                "transform":[1,0,0,1,(i%4)*64,(i/4)*61],"clip":true,"children":[ink,first,last],
                "fills":[{"kind":"solid","color":"#d1dfeb"}]}),
            );
            nodes.insert(
                ink.clone(),
                json!({"id":ink,"kind":"rectangle","width":25,"height":28,
                "transform":[1,0,0,1,4,4],"fills":[{"kind":"solid","color":"#1256aa"}],
                "effects":[{"kind":"shadow","radius":4,"x":3,"y":2,"color":"#573731"}]}),
            );
            for (name, x, y) in [(first, 8, 9), (last, 13, 19)] {
                nodes.insert(
                    name.clone(),
                    json!({"id":name,"kind":"ellipse","width":35,"height":33,
                    "transform":[1,0,0,1,x,y],"opacity":0.8,
                    "effects":[{"kind":"background-blur","radius":12,"color":"#000000"}]}),
                );
            }
        }
        nodes.insert(
            "board".into(),
            json!({"id":"board","kind":"frame","width":256,"height":428,
            "clip":true,"children":roots}),
        );
        let doc = json!({"schemaVersion":20,"id":"isolated","name":"Isolated backdrops",
            "pages":[{"id":"p","name":"page","children":["board"],"background":"#ffffff"}],"nodes":nodes});
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options = RenderOptions {
            width: 256,
            height: 428,
            transparent: true,
            raster_profile: RasterProfile::Analytic,
            ..options()
        };
        let tile = Rect::new(0, 0, 256, 256);
        assert!(
            backdrop_padding(&engine, &options, tile)
                .unwrap_err()
                .contains("1024")
        );
        let whole = engine.render(&options).unwrap();
        let request = RegionRequest {
            page_id: options.page_id.clone(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 256.,
                height: 428.,
            },
            scale: 1.,
            raster_profile: Some(RasterProfile::Analytic),
            node_ids: None,
            color_output: None,
        };
        let png = engine.render_region_png(&request).unwrap();
        assert_eq!(
            image::load_from_memory(&png).unwrap().into_rgba8().as_raw(),
            &whole
        );
    }

    #[test]
    fn analytic_png_only_charges_the_painted_boolean_backdrop_at_two_x() {
        let backdrop = json!({"kind":"background-blur","radius":18.4,
            "sketchBackdrop":true,"color":"#000000"});
        let mut nodes = serde_json::Map::from_iter([
            (
                "ink".into(),
                json!({"id":"ink","kind":"rectangle","width":30,"height":64,
                "fills":[{"kind":"solid","color":"#4488cc"}]}),
            ),
            (
                "lens".into(),
                json!({"id":"lens","kind":"vector","width":64,"height":64,
                "booleanOperation":"union","effects":[backdrop.clone()],"children":[]}),
            ),
        ]);
        let operands = (0..6)
            .map(|index| {
                let id = format!("operand{index}");
                nodes.insert(
                    id.clone(),
                    json!({"id":id,"kind":"rectangle","width":48,"height":48,
                "transform":[1,0,0,1,index,8],"effects":[backdrop.clone()]}),
                );
                id
            })
            .collect::<Vec<_>>();
        nodes.get_mut("lens").unwrap()["children"] = json!(operands);
        let mut doc = json!({"schemaVersion":20,"id":"d","name":"Boolean lens",
            "pages":[{"id":"p","name":"page","children":["ink","lens"],"background":"#ffffff"}],
            "nodes":nodes});
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 64.,
                height: 64.,
            },
            scale: 2.,
            raster_profile: Some(RasterProfile::Analytic),
            node_ids: None,
            color_output: None,
        };
        let mut engine = Engine::new();
        let render = |engine: &mut Engine, doc: &serde_json::Value| {
            engine.load_document(&doc.to_string()).unwrap();
            engine.render_region_png(&request).unwrap()
        };
        let actual = render(&mut engine, &doc);
        for id in operands {
            doc["nodes"][id]["effects"] = json!([]);
        }
        let reference = render(&mut engine, &doc);
        assert_eq!(actual, reference);
        doc["nodes"]["lens"]["effects"] = json!([]);
        assert_ne!(
            actual,
            render(&mut engine, &doc),
            "the boolean result must still sample its backdrop"
        );
    }

    #[test]
    fn analytic_png_still_rejects_a_chain_that_reads_past_the_budget() {
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        for i in 0..5 {
            let id = format!("blur{i}");
            roots.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"rectangle","width":5000,"height":5000,
                "effects":[{"kind":"background-blur","radius":250,"color":"#000000"}]}),
            );
        }
        let mut engine = Engine::new();
        engine.load_document(&json!({"schemaVersion":20,"id":"chain","name":"Chain",
            "pages":[{"id":"p","name":"page","children":roots,"background":"#ffffff"}],"nodes":nodes}).to_string()).unwrap();
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 2000.,
                y: 2000.,
                width: 64.,
                height: 64.,
            },
            scale: 1.,
            raster_profile: Some(RasterProfile::Analytic),
            node_ids: None,
            color_output: None,
        };
        assert!(
            engine
                .render_region_png(&request)
                .unwrap_err()
                .contains("1024")
        );
    }
}
fn begin_tagged_png<'a>(
    output: &'a mut Vec<u8>,
    width: u32,
    height: u32,
    space: crate::color::ColorSpace,
    compact_backdrop: bool,
) -> Result<png::Writer<&'a mut Vec<u8>>, String> {
    begin_tagged_png_with_depth(
        output,
        width,
        height,
        space,
        compact_backdrop,
        png::BitDepth::Eight,
        None,
    )
}
fn begin_tagged_png_with_depth<'a>(
    output: &'a mut Vec<u8>,
    width: u32,
    height: u32,
    space: crate::color::ColorSpace,
    compact_backdrop: bool,
    bit_depth: png::BitDepth,
    pixel_dims: Option<png::PixelDimensions>,
) -> Result<png::Writer<&'a mut Vec<u8>>, String> {
    use crate::color::ColorSpace;
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = bit_depth;
    info.pixel_dims = pixel_dims;
    // PNG 3rd ed §11.3.3.5: sRGB and iCCP chunks are mutually exclusive.
    // Encoded sRGB writes only the sRGB chunk; Display P3 writes iCCP + cICP.
    let cicp = match space {
        ColorSpace::Srgb => {
            info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
            None
        }
        ColorSpace::DisplayP3 => {
            info.icc_profile = Some(std::borrow::Cow::Owned(display_p3_icc_profile()?));
            Some([12_u8, 13, 0, 1])
        }
        _ => return Err("8-bit export tags sRGB or Display P3".into()),
    };
    let mut encoder = png::Encoder::with_info(output, info).map_err(|e| e.to_string())?;
    if compact_backdrop {
        // Repeated straight RGBA codes in a dithered backdrop compress well
        // with LZ matches. Row differencing makes those codes less regular.
        encoder.set_deflate_compression(png::DeflateCompression::Level(3));
        encoder.set_filter(png::Filter::NoFilter);
    } else {
        encoder.set_compression(png::Compression::Fast);
    }
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    if let Some(codes) = cicp {
        writer
            .write_chunk(png::chunk::ChunkType(*b"cICP"), &codes)
            .map_err(|e| e.to_string())?;
    }
    Ok(writer)
}
pub fn encode_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    encode_tagged_rgba(width, height, rgba, crate::color::ColorSpace::Srgb)
}
pub fn encode_tagged_rgba(
    width: u32,
    height: u32,
    rgba: &[u8],
    space: crate::color::ColorSpace,
) -> Result<Vec<u8>, String> {
    use crate::color::ColorSpace;
    validate_size(width, height)?;
    if rgba.len() as u64 != u64::from(width) * u64::from(height) * 4 {
        return Err("PNG RGBA buffer length differs from dimensions".into());
    }
    let samples: std::borrow::Cow<'_, [u8]> = if space == ColorSpace::DisplayP3 {
        let mut owned = rgba.to_vec();
        convert_srgb_straight_to_display_p3(&mut owned);
        std::borrow::Cow::Owned(owned)
    } else {
        std::borrow::Cow::Borrowed(rgba)
    };
    let mut output = Vec::new();
    let mut writer = begin_tagged_png(&mut output, width, height, space, false)?;
    writer
        .write_image_data(&samples)
        .map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(output)
}
/// Serialize a generated profile definition without machine-clock metadata.
pub fn canonical_icc(profile: &moxcms::ColorProfile) -> Result<Vec<u8>, String> {
    let mut bytes = profile.encode().map_err(|e| e.to_string())?;
    if bytes.len() < 128 || &bytes[36..40] != b"acsp" {
        return Err("Unexpected generated ICC header".into());
    }
    // moxcms 0.8.1's writer constructs a fresh header with now(), ignoring
    // profile.creation_date_time. Normalize the generated definition *after*
    // serialization; imported image profiles are never rewritten.
    for (i, value) in [2000_u16, 1, 1, 0, 0, 0].iter().enumerate() {
        bytes[24 + i * 2..26 + i * 2].copy_from_slice(&value.to_be_bytes());
    }
    // The profile ID is optional. Do not retain a digest of a pre-normalized
    // header if a future encoder starts computing it.
    bytes[84..100].fill(0);
    Ok(bytes)
}

/// Canonical sRGB IEC 61966-2-1 profile. The timestamp and profile id are
/// fixed so exports do not depend on the machine clock.
pub fn srgb_icc_profile() -> Result<Vec<u8>, String> {
    canonical_icc(&moxcms::ColorProfile::new_srgb())
}

/// Full-range Display P3 RGB uses H.273 codes 12/13/0/1. The moxcms
/// 0.8.1 default instead tags cinema P3 and a limited-range YCC matrix.
/// ColorSync honors that tag even inside an ICCBased PDF transparency group.
/// Keep ICC and PNG cICP consistent. See ICC.1:2022 §10.3 and
/// <https://www.w3.org/TR/png-3/#11cICP>, example 4.
fn display_p3_profile() -> moxcms::ColorProfile {
    let mut profile = moxcms::ColorProfile::new_display_p3();
    profile.cicp = Some(moxcms::CicpProfile {
        color_primaries: moxcms::CicpColorPrimaries::Smpte432,
        transfer_characteristics: moxcms::TransferCharacteristics::Srgb,
        matrix_coefficients: moxcms::MatrixCoefficients::Identity,
        full_range: true,
    });
    profile
}

/// Canonical Display P3 profile. Same fixed timestamp as the sRGB profile.
pub fn display_p3_icc_profile() -> Result<Vec<u8>, String> {
    canonical_icc(&display_p3_profile())
}

/// 8-bit unmanaged export. Anything else still needs a managed document.
pub(crate) fn unmanaged_byte_space(
    output: Option<crate::color::ColorOutput>,
) -> Result<crate::color::ColorSpace, String> {
    use crate::color::{ColorSpace, ToneMap};
    match output {
        None => Ok(ColorSpace::Srgb),
        Some(output)
            if output.space == ColorSpace::Srgb && output.tone_map == ToneMap::Clip =>
        {
            Ok(ColorSpace::Srgb)
        }
        Some(output)
            if output.space == ColorSpace::DisplayP3 && output.tone_map == ToneMap::Clip =>
        {
            Ok(ColorSpace::DisplayP3)
        }
        Some(_) => Err(
            "Unmanaged export tags sRGB or Display P3. Other color outputs need document color management."
                .into(),
        ),
    }
}

fn convert_srgb_straight_to_display_p3(rgba: &mut [u8]) {
    for pixel in rgba.chunks_exact_mut(4) {
        let encoded = crate::color::encoded_srgb_to_display_p3(
            [pixel[0], pixel[1], pixel[2]].map(|c| f64::from(c) / 255.),
        );
        for (channel, value) in encoded.into_iter().enumerate() {
            pixel[channel] = (value.clamp(0., 1.) * 255.).round_ties_even() as u8;
        }
    }
}

/// PDF object body for an RGB ICCBased color space. Callers choose the
/// object number; `/N 3` matches the RGB samples this exporter writes.
pub fn pdf_icc_based_object(profile: &[u8]) -> Result<Vec<u8>, String> {
    if profile.len() < 128 || &profile[36..40] != b"acsp" || profile.len() > 4 * 1024 * 1024 {
        return Err("PDF ICC profile is missing, not RGB-capable, or too large".into());
    }
    if &profile[16..20] != b"RGB " {
        return Err("PDF ICC profile is not an RGB color space".into());
    }
    let data = miniz_oxide::deflate::compress_to_vec_zlib(profile, 6);
    let mut object = format!(
        "<< /N 3 /Alternate /DeviceRGB /Filter /FlateDecode /Length {} >>\nstream\n",
        data.len()
    )
    .into_bytes();
    object.extend(data);
    object.extend_from_slice(b"\nendstream");
    Ok(object)
}

/// Tagged 16-bit RGB PNG; CICP follows PNG 3 / H.273 and SDR also carries ICC.
pub fn encode_color_png(
    width: u32,
    height: u32,
    pixels: &[crate::blend::Pixel],
    settings: crate::color::ColorSettings,
    output: crate::color::ColorOutput,
) -> Result<Vec<u8>, String> {
    encode_color_png_with_density(width, height, pixels, settings, output, None)
}

pub(crate) fn encode_color_png_with_density(
    width: u32,
    height: u32,
    pixels: &[crate::blend::Pixel],
    settings: crate::color::ColorSettings,
    output: crate::color::ColorOutput,
    pixel_dims: Option<png::PixelDimensions>,
) -> Result<Vec<u8>, String> {
    use crate::color::ColorSpace;
    validate_size(width, height)?;
    settings.validate()?;
    if pixels.len() != width as usize * height as usize
        || pixels.iter().flat_map(|p| p.0).any(|v| !v.is_finite())
    {
        return Err("Invalid floating-point export buffer".into());
    }
    let codes = match output.space {
        ColorSpace::Srgb => Some([1, 13, 0, 1]),
        ColorSpace::LinearSrgb => Some([1, 8, 0, 1]),
        ColorSpace::DisplayP3 => Some([12, 13, 0, 1]),
        ColorSpace::LinearP3 => Some([12, 8, 0, 1]),
        ColorSpace::Rec2020 => Some([9, 14, 0, 1]),
        ColorSpace::LinearRec2020 => Some([9, 8, 0, 1]),
        ColorSpace::Pq => Some([9, 16, 0, 1]),
        ColorSpace::Hlg => Some([9, 18, 0, 1]),
        ColorSpace::A98 | ColorSpace::ProPhoto => None,
        _ => return Err("PNG output requires an RGB color space".into()),
    };
    let mut bytes = Vec::with_capacity(pixels.len() * 8);
    let transform = settings.prepare_output(output);
    for pixel in pixels {
        let mut rgba = [0u8; 8];
        for (channel, pair) in transform
            .apply(*pixel)
            .into_iter()
            .zip(rgba.chunks_exact_mut(2))
        {
            let value = (channel.clamp(0., 1.) * 65535.).round_ties_even() as u16;
            pair.copy_from_slice(&value.to_be_bytes());
        }
        bytes.extend_from_slice(&rgba);
    }
    let mut png = Vec::new();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Sixteen;
    info.pixel_dims = pixel_dims;
    // Keep ordinary ICC-aware viewers color-correct for non-sRGB SDR/wide-gamut
    // exports while obeying PNG 3rd ed §11.3.3.5 (sRGB and iCCP are mutually
    // exclusive). HDR is described by cICP; a relative SDR ICC would misstate
    // luminance.
    let profile = match output.space {
        ColorSpace::Srgb => {
            info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
            None
        }
        ColorSpace::LinearSrgb => Some(moxcms::ColorProfile::new_srgb()),
        ColorSpace::DisplayP3 | ColorSpace::LinearP3 => Some(display_p3_profile()),
        ColorSpace::Rec2020 | ColorSpace::LinearRec2020 => Some(moxcms::ColorProfile::new_bt2020()),
        ColorSpace::A98 => Some(moxcms::ColorProfile::new_adobe_rgb()),
        ColorSpace::ProPhoto => Some(moxcms::ColorProfile::new_pro_photo_rgb()),
        _ => None,
    };
    if let Some(mut profile) = profile {
        if matches!(
            output.space,
            ColorSpace::LinearSrgb | ColorSpace::LinearP3 | ColorSpace::LinearRec2020
        ) {
            let curve = Some(moxcms::ToneReprCurve::Parametric(vec![1.]));
            profile.red_trc = curve.clone();
            profile.green_trc = curve.clone();
            profile.blue_trc = curve;
            profile.cicp = None;
        }
        // A generated profile definition has a fixed timestamp, independently
        // of machine clock, replica and native/WASM constructor defaults.
        profile.creation_date_time = moxcms::ColorDateTime {
            year: 2000,
            month: 1,
            day_of_the_month: 1,
            hours: 0,
            minutes: 0,
            seconds: 0,
        };
        info.icc_profile = Some(std::borrow::Cow::Owned(canonical_icc(&profile)?));
    }
    let mut encoder = png::Encoder::with_info(&mut png, info).map_err(|e| e.to_string())?;
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    if let Some(codes) = codes {
        writer
            .write_chunk(png::chunk::ChunkType(*b"cICP"), &codes)
            .map_err(|e| e.to_string())?;
    }
    writer.write_image_data(&bytes).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(png)
}
pub(crate) fn render_png(engine: &mut Engine, options: &RenderOptions) -> Result<Vec<u8>, String> {
    validate_size(options.width, options.height)?;
    if let Some(settings) = engine.doc.as_ref().and_then(|d| d.color_management) {
        let pixels = engine.render_linear(options)?;
        return encode_color_png(
            options.width,
            options.height,
            &pixels,
            settings,
            crate::color::ColorOutput::default(),
        );
    }
    if options.pixel_preview.is_some() || (options.width <= 512 && options.height <= 512) {
        let bytes = engine.render_exact(options)?;
        return encode_rgba(options.width, options.height, &bytes);
    }
    let (tile_width, rows) = if options.raster_profile == RasterProfile::Analytic {
        analytic_png_tile_shape(options.width)
    } else {
        (512, 128)
    };
    render_tiled(engine, options, tile_width, rows)
}
fn render_tiled(
    engine: &mut Engine,
    options: &RenderOptions,
    tile_width: u32,
    rows: u32,
) -> Result<Vec<u8>, String> {
    validate_size(options.width, options.height)?;
    engine.resolve_layout()?;
    // Decide sample correlation for the entire export, not independently per
    // tile. Changing it at a tile boundary can alter overlapping edge coverage.
    let coherent = options.raster_profile != RasterProfile::Analytic
        && engine
            .doc
            .as_ref()
            .is_some_and(|doc| crate::fidelity::coherent_samples(doc, options));
    render_tiles(
        engine,
        options,
        tile_width,
        rows,
        coherent,
        crate::color::ColorSpace::Srgb,
    )
}
fn render_tiles(
    engine: &mut Engine,
    options: &RenderOptions,
    tile_width: u32,
    rows: u32,
    coherent: bool,
    space: crate::color::ColorSpace,
) -> Result<Vec<u8>, String> {
    render_tiles_with_density(engine, options, tile_width, rows, coherent, space, None)
}

fn render_tiles_with_density(
    engine: &mut Engine,
    options: &RenderOptions,
    tile_width: u32,
    rows: u32,
    coherent: bool,
    space: crate::color::ColorSpace,
    pixel_dims: Option<png::PixelDimensions>,
) -> Result<Vec<u8>, String> {
    validate_size(options.width, options.height)?;
    let mut padding = backdrop_demand::BackdropDemand::new(engine, options)?;
    // The dependency plan bounds each tile independently. A wider large-page
    // strip avoids re-rasterizing the same layer halos at each horizontal edge.
    let tile_width = if padding.is_some() && options.width > 4096 {
        2048
    } else {
        tile_width
    };
    let mut output = Vec::new();
    let compact_backdrop = options.raster_profile.is_device_export()
        && space == crate::color::ColorSpace::Srgb
        && engine
            .doc
            .as_ref()
            .is_some_and(|doc| crate::fidelity::has_full_frame_vector_backdrop(doc, options));
    let mut writer = begin_tagged_png_with_depth(
        &mut output,
        options.width,
        options.height,
        space,
        compact_backdrop,
        png::BitDepth::Eight,
        pixel_dims,
    )?;
    let mut stats = Stats::default();
    {
        let mut stream = writer
            .stream_writer_with_size(64 * 1024)
            .map_err(|e| e.to_string())?;
        for y in (0..options.height).step_by(rows as usize) {
            let h = rows.min(options.height - y);
            // At the maximum output width this row band occupies only 8 MiB;
            // no full-size RGBA framebuffer or full-size GPU texture is needed.
            let mut band = vec![0; options.width as usize * h as usize * 4];
            for x in (0..options.width).step_by(tile_width as usize) {
                let w = tile_width.min(options.width - x);
                write_export_tile(
                    engine,
                    options,
                    coherent,
                    Rect::new(x as i32, y as i32, w, h),
                    y,
                    &mut band,
                    &mut stats,
                    &mut padding,
                )?;
            }
            if space == crate::color::ColorSpace::DisplayP3 {
                convert_srgb_straight_to_display_p3(&mut band);
            }
            stream.write_all(&band).map_err(|e| e.to_string())?;
        }
        stream.finish().map_err(|e| e.to_string())?;
    }
    writer.finish().map_err(|e| e.to_string())?;
    engine.stats = stats;
    Ok(output)
}

fn render_tiles_16_with_density(
    engine: &mut Engine,
    options: &RenderOptions,
    tile_width: u32,
    rows: u32,
    coherent: bool,
    space: crate::color::ColorSpace,
    pixel_dims: Option<png::PixelDimensions>,
) -> Result<Vec<u8>, String> {
    validate_size(options.width, options.height)?;
    let mut padding = backdrop_demand::BackdropDemand::new(engine, options)?;
    let tile_width = if padding.is_some() && options.width > 4096 {
        2048
    } else {
        tile_width
    };
    let mut output = Vec::new();
    let mut writer = begin_tagged_png_with_depth(
        &mut output,
        options.width,
        options.height,
        space,
        false,
        png::BitDepth::Sixteen,
        pixel_dims,
    )?;
    let mut stats = Stats::default();
    {
        let mut stream = writer
            .stream_writer_with_size(64 * 1024)
            .map_err(|e| e.to_string())?;
        for y in (0..options.height).step_by(rows as usize) {
            let h = rows.min(options.height - y);
            let mut band = vec![0u8; options.width as usize * h as usize * 8];
            for x in (0..options.width).step_by(tile_width as usize) {
                let w = tile_width.min(options.width - x);
                write_export_tile_16(
                    engine,
                    options,
                    coherent,
                    Rect::new(x as i32, y as i32, w, h),
                    y,
                    space,
                    &mut band,
                    &mut stats,
                    &mut padding,
                )?;
            }
            stream.write_all(&band).map_err(|e| e.to_string())?;
        }
        stream.finish().map_err(|e| e.to_string())?;
    }
    writer.finish().map_err(|e| e.to_string())?;
    engine.stats = stats;
    Ok(output)
}

#[allow(clippy::too_many_arguments)]
fn write_export_tile_16(
    engine: &mut Engine,
    options: &RenderOptions,
    coherent: bool,
    tile: Rect,
    band_y: u32,
    space: crate::color::ColorSpace,
    band: &mut [u8],
    stats: &mut Stats,
    padding: &mut Option<backdrop_demand::BackdropDemand>,
) -> Result<(), String> {
    crate::render_cancellation::checkpoint()?;
    let result = match padding.as_mut() {
        Some(plan) => plan.padding(engine, options, tile).and_then(|halo| {
            engine.export_tile_rgba16_with_padding(options, coherent, tile, halo, space)
        }),
        None => backdrop_padding(engine, options, tile).and_then(|halo| {
            engine.export_tile_rgba16_with_padding(
                options,
                coherent,
                tile,
                ExportPadding::Extra(halo),
                space,
            )
        }),
    };
    stats.accumulate(engine.stats());
    if stats.allocated_layer_pixels > 2_000_000_000 {
        return Err("PNG export compositing work budget exceeded".into());
    }
    match result {
        Ok(pixels) => {
            for (row, source) in pixels.chunks_exact(tile.w as usize * 8).enumerate() {
                let offset = ((tile.y as usize - band_y as usize + row) * options.width as usize
                    + tile.x as usize)
                    * 8;
                band[offset..offset + source.len()].copy_from_slice(source);
            }
        }
        Err(error) if error == "Compositing memory budget exceeded" && tile.w.max(tile.h) > 32 => {
            let [a, b] = if tile.w >= tile.h {
                let w = tile.w / 2;
                [
                    Rect::new(tile.x, tile.y, w, tile.h),
                    Rect::new(tile.x + w as i32, tile.y, tile.w - w, tile.h),
                ]
            } else {
                let h = tile.h / 2;
                [
                    Rect::new(tile.x, tile.y, tile.w, h),
                    Rect::new(tile.x, tile.y + h as i32, tile.w, tile.h - h),
                ]
            };
            write_export_tile_16(
                engine, options, coherent, a, band_y, space, band, stats, padding,
            )?;
            write_export_tile_16(
                engine, options, coherent, b, band_y, space, band, stats, padding,
            )?;
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

fn write_export_tile(
    engine: &mut Engine,
    options: &RenderOptions,
    coherent: bool,
    tile: Rect,
    band_y: u32,
    band: &mut [u8],
    stats: &mut Stats,
    padding: &mut Option<backdrop_demand::BackdropDemand>,
) -> Result<(), String> {
    crate::render_cancellation::checkpoint()?;
    let result = match padding.as_mut() {
        Some(plan) => plan
            .padding(engine, options, tile)
            .and_then(|halo| engine.export_tile_with_padding(options, coherent, tile, halo)),
        None => engine.export_tile(
            options,
            coherent,
            tile.x as u32,
            tile.y as u32,
            tile.w,
            tile.h,
        ),
    };
    stats.accumulate(engine.stats());
    if stats.allocated_layer_pixels > 2_000_000_000 {
        return Err("PNG export compositing work budget exceeded".into());
    }
    match result {
        Ok(pixels) => {
            for (row, source) in pixels.chunks_exact(tile.w as usize * 4).enumerate() {
                let offset = ((tile.y as usize - band_y as usize + row) * options.width as usize
                    + tile.x as usize)
                    * 4;
                band[offset..offset + source.len()].copy_from_slice(source);
            }
        }
        Err(error) if error == "Compositing memory budget exceeded" && tile.w.max(tile.h) > 32 => {
            // Retry only the failed output rectangle. The global sample phase,
            // filter support, and per-attempt compositor budget still apply.
            let [a, b] = if tile.w >= tile.h {
                let w = tile.w / 2;
                [
                    Rect::new(tile.x, tile.y, w, tile.h),
                    Rect::new(tile.x + w as i32, tile.y, tile.w - w, tile.h),
                ]
            } else {
                let h = tile.h / 2;
                [
                    Rect::new(tile.x, tile.y, tile.w, h),
                    Rect::new(tile.x, tile.y + h as i32, tile.w, tile.h - h),
                ]
            };
            write_export_tile(engine, options, coherent, a, band_y, band, stats, padding)?;
            write_export_tile(engine, options, coherent, b, band_y, band, stats, padding)?;
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reduced_sketch_group_preserves_its_rectangle_edge_in_a_crop() {
        let mut doc = json!({
            "schemaVersion":19,"id":"d","name":"Reduced rectangle",
            "pages":[{"id":"p","name":"Page","children":["group"],"background":"#ffffff"}],
            "nodes":{
                "group":{"id":"group","kind":"group","width":321,"height":60,"children":["rect"]},
                "rect":{"id":"rect","kind":"rectangle","width":321,"height":60,
                    "fills":[{"kind":"solid","color":"#d8d8d8"}]}
            },
            "designSystem":{"sketchContainers":{"nodeMetadata":{
                "group":{"bindings":{"sketchSourceGroup":"true"},"styleRefs":{}}
            }}}
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let png = |engine: &mut Engine, x, width| {
            let bytes = engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    scale: 0.2,
                    node_ids: Some(vec!["group".into()]),
                    bounds: ExportBounds {
                        x,
                        y: 0.,
                        width,
                        height: 60.,
                    },
                    color_output: None,
                    raster_profile: Some(RasterProfile::Analytic),
                })
                .unwrap();
            image::load_from_memory(&bytes).unwrap().into_rgba8()
        };
        let full = png(&mut engine, 0., 325.);
        assert_eq!(full.get_pixel(63, 5)[3], 255);
        // The last column covers one fifth of a destination pixel at 0.2×.
        assert_eq!(full.get_pixel(64, 5)[3], 20);
        assert_eq!(
            png(&mut engine, 320., 5.),
            image::imageops::crop_imm(&full, 64, 0, 1, 12).to_image()
        );

        doc["designSystem"]["sketchContainers"]["nodeMetadata"] = json!({});
        engine.load_document(&doc.to_string()).unwrap();
        assert_eq!(png(&mut engine, 0., 325.).get_pixel(64, 5)[3], 51);
    }

    #[test]
    fn native_sketch_gaussian_cutoff_is_in_authored_points() {
        let mut source = json!({
            "schemaVersion":19,"id":"d","name":"Native small Gaussian",
            "pages":[{"id":"p","name":"Page","children":["ink"],"background":"#ffffff"}],
            "nodes":{"ink":{"id":"ink","kind":"rectangle","width":8,"height":8,
                "transform":[1,0,0,1,4.25,4.375],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "effects":[{"kind":"gaussian-blur","radius":0,"color":"#000000"}]}},
            "designSystem":{"sketchContainers":{"nodeMetadata":{
                "ink":{"bindings":{"sketchSourceBlur":"{}"},"styleRefs":{}}
            }}}
        });
        let png = |document: &serde_json::Value, scale, profile| {
            let mut e = Engine::new();
            e.load_document(&document.to_string()).unwrap();
            e.render_region_png(&RegionRequest {
                page_id: "p".into(),
                scale,
                node_ids: None,
                color_output: None,
                raster_profile: Some(profile),
                bounds: ExportBounds {
                    x: 0.,
                    y: 0.,
                    width: 16.,
                    height: 16.,
                },
            })
            .unwrap()
        };
        for (scale, profile) in [
            (1., RasterProfile::Analytic),
            (4., RasterProfile::Analytic),
            (2., RasterProfile::Figma),
        ] {
            source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.);
            let sharp = png(&source, scale, profile);
            source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.4999999);
            assert_eq!(png(&source, scale, profile), sharp, "scale {scale}");
            source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.5);
            assert_ne!(png(&source, scale, profile), sharp, "scale {scale}");
        }
        source["nodes"]["ink"]["effects"][0]["radius"] = json!(0.4999999);
        let marked = png(&source, 2., RasterProfile::Analytic);
        source["designSystem"]["sketchContainers"]["nodeMetadata"] = json!({});
        assert_ne!(png(&source, 2., RasterProfile::Analytic), marked);
    }

    #[test]
    fn figma_flush_vector_blur_preserves_partial_backing_at_a_png_edge() {
        let doc = json!({
            "schemaVersion":19,"id":"d","name":"Flush backdrop",
            "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
            "nodes":{
                "frame":{"id":"frame","kind":"frame","width":64,"height":48,"children":["stripe","lens"],
                    "fills":[{"kind":"solid","color":"#242424"}]},
                "stripe":{"id":"stripe","kind":"rectangle","width":12,"height":48,"transform":[1,0,0,1,24,0],
                    "fills":[{"kind":"solid","color":"#dddddd"}]},
                "lens":{"id":"lens","kind":"vector","width":64,"height":48,
                    "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0,8]},
                        {"cubic":[0,3,3,0,8,0]},{"line":[56,0]},{"cubic":[61,0,64,3,64,8]},
                        {"line":[64,40]},{"cubic":[64,45,61,48,56,48]},{"line":[8,48]},
                        {"cubic":[3,48,0,45,0,40]},"close"]},
                    "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                    "effects":[{"kind":"background-blur","radius":4,"color":"#000000"}]}
            }
        });
        for radius in [4, 12] {
            let mut doc = doc.clone();
            doc["nodes"]["lens"]["effects"][0]["radius"] = json!(radius);
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let export = |engine: &mut Engine, x, y, width, height, scale| {
                let data = engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        scale,
                        node_ids: None,
                        color_output: None,
                        bounds: ExportBounds {
                            x,
                            y,
                            width,
                            height,
                        },
                        raster_profile: Some(RasterProfile::Figma),
                    })
                    .unwrap();
                image::load_from_memory(&data).unwrap().into_rgba8()
            };
            for scale in [1, 2] {
                let frame = export(&mut engine, 0., 0., 64., 48., f64::from(scale));
                assert_eq!(frame.get_pixel(32 * scale, 24 * scale)[3], 255);
                let right_alpha = frame.get_pixel(64 * scale - 1, 24 * scale)[3];
                assert!(right_alpha < if scale == 1 { 253 } else { 255 });
                assert!(frame.get_pixel(32 * scale, 48 * scale - 1)[3] < 255);
                for (x, y, w, h) in [(48, 0, 16, 48), (25, 28, 39, 20)] {
                    let crop = export(
                        &mut engine,
                        f64::from(x),
                        f64::from(y),
                        f64::from(w),
                        f64::from(h),
                        f64::from(scale),
                    );
                    assert_eq!(
                        crop,
                        image::imageops::crop_imm(
                            &frame,
                            x * scale,
                            y * scale,
                            w * scale,
                            h * scale
                        )
                        .to_image()
                    );
                }
            }
            // An extended frame provides opaque backing beyond both lens edges.
            doc["nodes"]["frame"]["width"] = json!(72);
            doc["nodes"]["frame"]["height"] = json!(56);
            engine.load_document(&doc.to_string()).unwrap();
            let inset = export(&mut engine, 0., 0., 64., 48., 1.);
            assert_eq!(inset.get_pixel(63, 24)[3], 255);
            assert_eq!(inset.get_pixel(32, 47)[3], 255);
        }
    }

    #[test]
    fn figma_profile_keeps_flush_frame_edge_alpha() {
        // Clamping replaces every outside tap with the opaque edge, so byte
        // quantization stays at 255. Counting those taps as transparent drops
        // the edge far below the official 242/249. Neither is this sample.
        let mut field = crate::blend::Surface::new(crate::math::Rect::new(0, 0, 16, 1)).unwrap();
        field.pixels.fill(crate::blend::Pixel::rgba(
            36. / 255.,
            36. / 255.,
            36. / 255.,
            1.,
        ));
        let edge_alpha = |radius, clamp| {
            let blurred = crate::effects::portable_tent_blur_edge(&field, radius, clamp).unwrap();
            (blurred.pixels[15].0[3] * 255.).round() as u8
        };
        for radius in [4., 8., 12., 24.] {
            assert_eq!(edge_alpha(radius, true), 255, "clamped radius {radius}");
            assert!(edge_alpha(radius, false) < 80, "unclamped radius {radius}");
        }

        // 548×409 #242424 frame, same-size rounded vector, 10% white fill, and
        // one light bar. Official 1× alpha at (547, 62) is 242 and 249. The
        // Figma profile used to return 255 there because only PNG export read
        // the outside capture tap. The bar's horizontal row stays opaque and
        // is independent of that edge.
        let rounded = |w: f64, h: f64| {
            let (r, k) = (8., 3.);
            json!({"fillRule":"nonzero","fill":[
                {"move":[0., r]}, {"cubic":[0., r - k, k, 0., r, 0.]}, {"line":[w - r, 0.]},
                {"cubic":[w - k, 0., w, k, w, r]}, {"line":[w, h - r]},
                {"cubic":[w, h - k, w - k, h, w - r, h]}, {"line":[r, h]},
                {"cubic":[k, h, 0., h - k, 0., h - r]}, "close"
            ]})
        };
        for (blur, alpha) in [(4, 242u8), (12, 249u8)] {
            let doc = json!({
                "schemaVersion":19,"id":"d","name":"Flush edge",
                "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
                "nodes":{
                    "frame":{"id":"frame","kind":"frame","width":548,"height":409,"children":["stripe","lens"],
                        "fills":[{"kind":"solid","color":"#242424"}]},
                    "stripe":{"id":"stripe","kind":"rectangle","width":12,"height":409,"transform":[1,0,0,1,24,0],
                        "fills":[{"kind":"solid","color":"#dddddd"}]},
                    "lens":{"id":"lens","kind":"vector","width":548,"height":409,"vectorGeometry":rounded(548., 409.),
                        "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                        "effects":[{"kind":"background-blur","radius":blur,"color":"#000000"}]}
                }
            });
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let options = engine
                .parse_options(json!({"pageId":"p","width":548,"height":409,
                "view":{"x":0,"y":0,"zoom":1},"transparent":true,"rasterProfile":"figma"}))
                .unwrap();
            let rendered = engine.render(&options).unwrap();
            let png = image::load_from_memory(
                &engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        scale: 1.,
                        node_ids: None,
                        color_output: None,
                        bounds: ExportBounds {
                            x: 0.,
                            y: 0.,
                            width: 548.,
                            height: 409.,
                        },
                        raster_profile: Some(RasterProfile::Figma),
                    })
                    .unwrap(),
            )
            .unwrap()
            .into_rgba8();
            assert_eq!(
                png.as_raw(),
                &rendered,
                "radius {blur} profile render matches its PNG"
            );
            assert!(
                png.pixels().all(|pixel| pixel[3] >= alpha),
                "radius {blur} alpha floor {alpha}"
            );
            assert_eq!(png.get_pixel(547, 62)[3], alpha, "radius {blur}");
            assert_eq!(
                png.get_pixel(80, 62)[3],
                255,
                "radius {blur} interior of the brightness row"
            );
            assert!(
                png.get_pixel(30, 62)[0] > png.get_pixel(80, 62)[0],
                "radius {blur} light bar"
            );
        }
    }

    #[test]
    fn rotated_sketch_backdrop_clamps_capture_and_replaces_revealed_alpha() {
        let doc = json!({
            "schemaVersion":19,"id":"d","name":"Rotated Sketch capture",
            "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
            "nodes":{
                "frame":{"id":"frame","kind":"frame","width":192,"height":144,"clip":true,
                    "children":["back","lens"]},
                "back":{"id":"back","kind":"rectangle","width":192,"height":144,
                    "fills":[{"kind":"solid","color":"#2985db"}]},
                "lens":{"id":"lens","kind":"rectangle","width":160,"height":120,
                    "transform":[0.981627183447664,-0.1908089953765448,0.1908089953765448,
                        0.981627183447664,6.021285601594197,28.36708862326374],
                    "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                    "effects":[{"kind":"background-blur","radius":12,"color":"#000000","sketch_backdrop":true,
                        "gradientBlur":{"start":[80,60],"end":[80,120],"startCount":1,"endCount":1,
                            "sketch":{"shape":"radial","ellipse":0.6,"stops":[
                                {"offset":0,"strength":0},{"offset":0.35,"strength":1},
                                {"offset":0.7,"strength":0.05},{"offset":1,"strength":0.6}]}}}]}
            }
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        for scale in [1, 2] {
            let mut render = |x, width, height| {
                let png = engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        bounds: ExportBounds {
                            x,
                            y: 0.,
                            width,
                            height,
                        },
                        scale: scale as f64,
                        node_ids: None,
                        raster_profile: Some(RasterProfile::Analytic),
                        color_output: None,
                    })
                    .unwrap();
                image::load_from_memory(&png).unwrap().into_rgba8()
            };
            let full = render(0., 192., 144.);
            assert_eq!(
                full.get_pixel(113 * scale, 12 * scale)[3],
                255,
                "no artificial alpha on the rotated side"
            );
            assert!(
                full.get_pixel(161 * scale, 0)[3] < 230,
                "the lens samples past the artboard"
            );
            assert_eq!(
                full.get_pixel(170 * scale, 0).0,
                [41, 133, 219, 255],
                "untouched backdrop outside the lens"
            );
            let crop = render(144., 48., 32.);
            assert_eq!(
                crop,
                image::imageops::crop_imm(&full, 144 * scale, 0, 48 * scale, 32 * scale).to_image()
            );
        }

        // Sketch 2026.3.1 preserves the board's own color under the optical
        // edge. A board with no fill retains the revealed alpha tested above.
        for color in ["#ffffff", "#ff0000"] {
            let mut filled = doc.clone();
            filled["nodes"]["frame"]["fills"] = json!([{"kind":"solid","color":color}]);
            let mut colored = Engine::new();
            colored.load_document(&filled.to_string()).unwrap();
            for scale in [1u32, 2] {
                let request = RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x: 0.,
                        y: 0.,
                        width: 192.,
                        height: 144.,
                    },
                    scale: f64::from(scale),
                    node_ids: None,
                    raster_profile: Some(RasterProfile::Analytic),
                    color_output: None,
                };
                let original =
                    image::load_from_memory(&engine.render_region_png(&request).unwrap())
                        .unwrap()
                        .into_rgba8();
                let result = image::load_from_memory(&colored.render_region_png(&request).unwrap())
                    .unwrap()
                    .into_rgba8();
                let point = original.get_pixel(161 * scale, 0).0;
                let actual = result.get_pixel(161 * scale, 0).0;
                assert_eq!(actual[3], 255);
                for c in 0..3 {
                    let base = if color == "#ffffff" || c == 0 { 255 } else { 0 };
                    let expected = (u32::from(point[c]) * u32::from(point[3])
                        + base * (255 - u32::from(point[3]))
                        + 127)
                        / 255;
                    assert!(
                        actual[c].abs_diff(expected as u8) <= 2,
                        "{color} {scale}x: {point:?} -> {actual:?}"
                    );
                }
            }
        }

        let mut doc = doc;
        let effect = &mut doc["nodes"]["lens"]["effects"][0];
        effect["radius"] = json!(0);
        effect["colorControls"] = json!({
            "space":"srgb","brightness":0,"contrast":1,"saturation":0.4,"hue":0
        });
        engine.load_document(&doc.to_string()).unwrap();
        for scale in [1, 2] {
            let mut render = |x, y, width, height| {
                let png = engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        bounds: ExportBounds {
                            x,
                            y,
                            width,
                            height,
                        },
                        scale: f64::from(scale),
                        node_ids: None,
                        raster_profile: Some(RasterProfile::Analytic),
                        color_output: None,
                    })
                    .unwrap();
                image::load_from_memory(&png).unwrap().into_rgba8()
            };
            let full = render(0., 0., 192., 144.);
            assert!(full.get_pixel(32 * scale, 144 * scale - 1)[3] < 255);
            let crop = render(17., 120., 150., 24.);
            // At 2x the crop crosses the full export's 256-row tile boundary.
            assert_eq!(
                crop,
                image::imageops::crop_imm(&full, 17 * scale, 120 * scale, 150 * scale, 24 * scale)
                    .to_image()
            );
        }
    }

    #[test]
    fn progressive_backdrop_filters_background_before_paint_and_preserves_fd() {
        let scene = json!({
            "schemaVersion":19,"id":"d","name":"Progressive backdrop","rasterProfile":"figma",
            "pages":[{"id":"p","name":"Page","children":["left","stripe","lens","foreground"],"background":"#ffffff"}],
            "nodes":{
                "left":{"id":"left","kind":"rectangle","width":96,"height":64,"fills":[{"kind":"solid","color":"#db286c"}]},
                "stripe":{"id":"stripe","kind":"rectangle","width":44,"height":64,"transform":[1,0,0,1,52,0],
                    "fills":[{"kind":"solid","color":"#236ac4"}]},
                "lens":{"id":"lens","kind":"rectangle","width":72,"height":48,"transform":[1,0,0,1,12,8],
                    "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                    "effects":[{"kind":"background-blur","radius":4,"color":"#000000",
                        "gradientBlur":{"start":[24,24],"end":[40,24],"startCount":0,"endCount":4,"smooth":true}}]},
                "foreground":{"id":"foreground","kind":"rectangle","width":6,"height":8,"transform":[1,0,0,1,62,28],
                    "fills":[{"kind":"solid","color":"#22bb44"}]}
            }
        });
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 96.,
                height: 64.,
            },
            scale: 1.,
            node_ids: None,
            raster_profile: None,
            color_output: None,
        };
        let bytes = crate::binfmt::encode_value(&scene).unwrap();
        assert_eq!(crate::binfmt::decode_value(&bytes).unwrap(), scene);
        let render = |document: &serde_json::Value| {
            let mut engine = Engine::new();
            engine.load_document(&document.to_string()).unwrap();
            image::load_from_memory(&engine.render_region_png(&request).unwrap())
                .unwrap()
                .into_rgba8()
        };
        let actual = render(&scene);
        let mut plain = scene.clone();
        plain["nodes"]["lens"]["effects"] = json!([]);
        let sharp = render(&plain);
        assert_eq!(actual.get_pixel(24, 32), sharp.get_pixel(24, 32));
        assert_ne!(actual.get_pixel(54, 32), sharp.get_pixel(54, 32));
        assert_eq!(actual.get_pixel(64, 32), sharp.get_pixel(64, 32));
        let mut mixed = scene.clone();
        mixed["nodes"]["foreground"]["effects"] = json!([{
            "kind":"zoom-blur","radius":0,"color":"#000000","zoomBlur":{"amount":4,"center":[0.5,0.5]}
        }]);
        let actual_mixed = render(&mixed);
        let mut engine = Engine::new();
        engine.load_document(&mixed.to_string()).unwrap();
        let options = engine
            .parse_options(json!({"pageId":"p","width":96,"height":64,
            "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
            .unwrap();
        let reference = render_tiles(
            &mut engine,
            &options,
            96,
            64,
            true,
            crate::color::ColorSpace::Srgb,
        )
        .unwrap();
        assert_eq!(
            actual_mixed,
            image::load_from_memory(&reference).unwrap().into_rgba8()
        );
        let mut desaturated = scene;
        desaturated["nodes"]["lens"]["effects"][0]["colorControls"] = json!({
            "space":"srgb","brightness":0,"contrast":1,"saturation":0,"hue":0
        });
        assert_ne!(
            render(&desaturated).get_pixel(54, 32),
            actual.get_pixel(54, 32)
        );
    }

    #[test]
    fn progressive_background_blur_matches_its_png_and_stays_inside_shape_and_clip() {
        let mut nodes = serde_json::Map::new();
        let mut stripe_ids = Vec::new();
        for index in 0..10 {
            let id = format!("stripe{index}");
            stripe_ids.push(id.clone());
            let color = if index % 2 == 0 { "#111111" } else { "#eeeeee" };
            nodes.insert(id.clone(), json!({
                "id": id, "kind": "rectangle", "width": 8, "height": 48, "transform": [1,0,0,1,index * 8,0],
                "fills": [{"kind":"solid","color":color}]
            }));
        }
        stripe_ids.push("lens".into());
        nodes.insert("frame".into(), json!({
            "id":"frame","kind":"frame","width":80,"height":48,"clip":true,"transform":[1,0,0,1,8,8],
            "children": stripe_ids
        }));
        let children = vec!["frame".to_string(), "ink".to_string()];
        nodes.insert("lens".into(), json!({
            "id":"lens","kind":"rectangle","width":64,"height":32,"transform":[1,0,0,1,0,8],
            "radii":[8,8,8,8],
            "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
            "effects":[{"kind":"background-blur","radius":1,"color":"#000000",
                "gradientBlur":{"start":[0,16],"end":[64,16],"startCount":0,"endCount":8,"smooth":true}}]
        }));
        nodes.insert(
            "ink".into(),
            json!({
                "id":"ink","kind":"rectangle","width":6,"height":8,"transform":[1,0,0,1,70,36],
                "fills":[{"kind":"solid","color":"#00aa00"}]
            }),
        );
        let scene = json!({
            "schemaVersion":19,"id":"d","name":"Progressive backdrop edges","rasterProfile":"figma",
            "pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],
            "nodes": nodes
        });
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 96.,
                height: 64.,
            },
            scale: 1.,
            node_ids: None,
            raster_profile: None,
            color_output: None,
        };
        let mut engine = Engine::new();
        engine.load_document(&scene.to_string()).unwrap();
        let png = image::load_from_memory(&engine.render_region_png(&request).unwrap())
            .unwrap()
            .into_rgba8();
        let options = engine
            .parse_options(json!({"pageId":"p","width":96,"height":64,
            "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
            .unwrap();
        let tiled = image::load_from_memory(
            &render_tiles(
                &mut engine,
                &options,
                96,
                64,
                true,
                crate::color::ColorSpace::Srgb,
            )
            .unwrap(),
        )
        .unwrap()
        .into_rgba8();
        assert_eq!(png, tiled);
        let again = image::load_from_memory(&engine.render_region_png(&request).unwrap())
            .unwrap()
            .into_rgba8();
        assert_eq!(png, again);
        let contrast =
            |x: u32| (png.get_pixel(x, 32)[0] as i16 - png.get_pixel(x + 4, 32)[0] as i16).abs();
        assert!(
            contrast(20) > contrast(60),
            "start {} end {}",
            contrast(20),
            contrast(60)
        );
        assert_eq!(png.get_pixel(72, 40)[1], 170);
        let mut sharp = scene.clone();
        sharp["nodes"]["lens"]["effects"] = json!([]);
        let mut sharp_engine = Engine::new();
        sharp_engine.load_document(&sharp.to_string()).unwrap();
        let sharp = image::load_from_memory(&sharp_engine.render_region_png(&request).unwrap())
            .unwrap()
            .into_rgba8();
        assert_eq!(
            png.get_pixel(72, 40),
            sharp.get_pixel(72, 40),
            "opaque foreground stacks above the blur"
        );
        assert_eq!(
            png.get_pixel(4, 32),
            sharp.get_pixel(4, 32),
            "clipped progressive blur does not paint outside the frame"
        );
        assert_ne!(png.get_pixel(24, 32), sharp.get_pixel(24, 32));

        let angle = 40_f64.to_radians();
        let (cos, sin) = (angle.cos(), angle.sin());
        let (w, h) = (40_f64, 24_f64);
        let (tx, ty) = (
            32. - cos * w / 2. + sin * h / 2.,
            32. - sin * w / 2. - cos * h / 2.,
        );
        let mut turned = json!({
            "schemaVersion":19,"id":"d","name":"Rotated progressive lens","rasterProfile":"figma",
            "pages":[{"id":"p","name":"Page","children":["stripe","lens"],"background":"#ffffff"}],
            "nodes":{
                "stripe":{"id":"stripe","kind":"rectangle","width":64,"height":64,"fills":[{"kind":"solid","color":"#2244aa"}]},
                "lens":{"id":"lens","kind":"rectangle","width":40,"height":24,"radii":[6,6,6,6],
                    "transform":[cos, sin, -sin, cos, tx, ty],
                    "fills":[{"kind":"solid","color":"#ffffff","opacity":0.1}],
                    "effects":[{"kind":"background-blur","radius":1,"color":"#000000",
                        "gradientBlur":{"start":[0,12],"end":[40,12],"startCount":0,"endCount":6,"smooth":true}}]}
            }
        });
        let mut mask = turned.clone();
        mask["nodes"]["lens"]["effects"] = json!([]);
        mask["nodes"]["lens"]["fills"] = json!([{"kind":"solid","color":"#ffffff","opacity":1}]);
        let small = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 64.,
                height: 64.,
            },
            scale: 1.,
            node_ids: None,
            raster_profile: None,
            color_output: None,
        };
        let decode = |document: &serde_json::Value| {
            let mut engine = Engine::new();
            engine.load_document(&document.to_string()).unwrap();
            image::load_from_memory(&engine.render_region_png(&small).unwrap())
                .unwrap()
                .into_rgba8()
        };
        let blurred = decode(&turned);
        let covered = decode(&mask);
        turned["nodes"]["lens"]["effects"] = json!([]);
        turned["nodes"]["lens"]["fills"] = json!([]);
        let bare = decode(&turned);
        let mut saw_outside = false;
        let mut leaked = false;
        let mut inside = false;
        for y in 0..64u32 {
            for x in 0..64u32 {
                if covered.get_pixel(x, y) == bare.get_pixel(x, y) {
                    saw_outside = true;
                    leaked |= blurred.get_pixel(x, y) != bare.get_pixel(x, y);
                } else {
                    inside |= blurred.get_pixel(x, y) != bare.get_pixel(x, y);
                }
            }
        }
        assert!(
            saw_outside && inside,
            "the rotated rounded lens has pixels both inside and outside its shape"
        );
        assert!(
            !leaked,
            "the rotated lens does not filter pixels outside its rounded shape"
        );
    }

    #[test]
    fn overlapping_blur_support_exports_with_bounded_surfaces() {
        let lens = |id, y, radius| {
            json!({
                "id": id, "kind": "rectangle", "width": 192, "height": 104,
                "transform": [1,0,0,1,257,y], "radii": [16,16,16,16],
                "fills": [{"kind":"solid", "color":"#ffffff", "opacity":0.1}],
                "effects": [{"kind":"glass", "radius":radius, "color":"#172033", "opacity":0.5, "amount":14,
                    "glass":{"depth":8, "refraction":0.5, "dispersion":0.3, "lightAngle":45, "lightIntensity":0.5}}]
            })
        };
        let document = json!({
            "schemaVersion":19, "id":"d", "name":"Effect overlap", "rasterProfile":"figma",
            "pages":[{"id":"p","name":"Page","children":["frame"],"background":"#ffffff"}],
            "nodes":{
                "frame":{"id":"frame","kind":"frame","width":480,"height":320,"clip":true,
                    "children":["glass1","blur","glass2"],"fills":[{"kind":"solid","color":"#151f32"}]},
                "glass1":lens("glass1",34,8),
                "blur":{"id":"blur","kind":"rectangle","width":192,"height":104,"transform":[1,0,0,1,32,182],
                    "radii":[16,16,16,16],"fills":[{"kind":"solid","color":"#f7faff"}],
                    "effects":[{"kind":"blur","radius":8,"color":"#172033","gradientBlur":{"start":[0,0],"end":[192,0],
                        "startCount":0,"endCount":12,"smooth":true}}]},
                "glass2":lens("glass2",182,12)
            }
        });
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let request = RegionRequest {
            page_id: "p".into(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 480.,
                height: 320.,
            },
            scale: 1.,
            node_ids: Some(vec!["frame".into()]),
            raster_profile: None,
            color_output: None,
        };
        let png = engine.render_region_png(&request).unwrap();
        assert!(engine.compositing_ledger().scene_peak_bytes <= crate::memory::COMPOSITING_BYTES);
        let options = engine
            .parse_options(json!({"pageId":"p","width":480,"height":320,
            "view":{"x":0,"y":0,"zoom":1},"transparent":true}))
            .unwrap();
        let reference = render_tiles(
            &mut engine,
            &options,
            120,
            80,
            true,
            crate::color::ColorSpace::Srgb,
        )
        .unwrap();
        let decode = |bytes: &[u8]| image::load_from_memory(bytes).unwrap().into_rgba8();
        let actual = decode(&png);
        assert_eq!(actual.dimensions(), (480, 320));
        assert_eq!(actual, decode(&reference));
    }
    #[test]
    fn svg_keeps_arcs_and_beziers_instead_of_fixed_polygon_samples() {
        use crate::{
            math::Point,
            path::{Command, Path},
        };
        let circle = Path::ellipse(64., 48.).svg_data();
        assert_eq!(circle.matches('A').count(), 2);
        assert_eq!(circle.matches('L').count(), 0);
        let curve = Path {
            commands: vec![
                Command::Move(Point::new(0., 0.)),
                Command::Cubic(
                    Point::new(0., 40.),
                    Point::new(60., 40.),
                    Point::new(60., 0.),
                ),
                Command::Quad(Point::new(30., -20.), Point::new(0., 0.)),
                Command::Close,
            ],
            ..Path::default()
        }
        .svg_data();
        assert!(curve.contains('C') && curve.contains('Q') && curve.ends_with("Z "));
    }
    #[test]
    fn png_records_srgb_and_preserves_every_byte_of_a_ramp() {
        let rgba: Vec<u8> = (0..=255_u8).flat_map(|v| [v, 255 - v, v, 255]).collect();
        let bytes = encode_rgba(256, 1, &rgba).unwrap();
        assert!(bytes.windows(4).any(|s| s == b"sRGB"));
        assert!(!bytes.windows(4).any(|s| s == b"iCCP"));
        assert!(
            bytes
                .windows(8)
                .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
        );
        assert_eq!(
            image::load_from_memory(&bytes)
                .unwrap()
                .into_rgba8()
                .as_raw(),
            &rgba
        );
        assert!(encode_rgba(256, 2, &rgba).is_err());
        let managed = encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput::default(),
        )
        .unwrap();
        assert!(managed.windows(4).any(|s| s == b"cICP"));
        assert!(
            managed
                .windows(8)
                .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
        );
        let wide = encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput {
                space: crate::color::ColorSpace::DisplayP3,
                tone_map: crate::color::ToneMap::Clip,
            },
        )
        .unwrap();
        assert!(wide.windows(4).any(|s| s == b"cICP"));
        assert!(
            !wide
                .windows(8)
                .any(|s| s == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
        );
        assert!(validate_size(16385, 1).is_err());
        assert!(validate_size(8192, 8192).is_err());
    }
    fn rgba_at(bytes: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        let i = (y * width + x) * 4;
        [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
    }

    #[test]
    fn layer_fill_color_and_shadow_opacity_multiply() {
        let doc = json!({"schemaVersion":1,"id":"d","name":"opacity","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{
            "n":{"id":"n","kind":"rectangle","width":8,"height":8,"opacity":0.5,
                "fills":[{"kind":"solid","color":"color(srgb 1 0 0 / 0.5)","opacity":0.5}],
                "effects":[{"kind":"shadow","visible":true,"radius":0,"x":12,"y":0,"spread":0,"color":"color(srgb 0 0 0 / 0.5)","opacity":0.5,"amount":0}]}
        }});
        for profile in ["analytic", "figma"] {
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let options = engine
                .parse_options(json!({
                    "pageId":"p","width":24,"height":8,
                    "view":{"x":0.0,"y":0.0,"zoom":1.0},
                    "transparent":true,"grid":false,"checkerboard":false,
                    "rasterProfile": profile
                }))
                .unwrap();
            let bytes = engine.render(&options).unwrap();
            let fill = rgba_at(&bytes, 24, 4, 4);
            let shadow = rgba_at(&bytes, 24, 16, 4);
            assert!(
                (30..=34).contains(&fill[3]) && fill[0] == 255 && fill[1] == 0 && fill[2] == 0,
                "{profile} fill {fill:?}"
            );
            assert!(
                (6..=12).contains(&shadow[3]) && shadow[0] <= 2 && shadow[1] <= 2 && shadow[2] <= 2,
                "{profile} shadow {shadow:?}"
            );
        }
    }

    #[test]
    fn unmanaged_display_p3_export_converts_and_tags() {
        let doc = json!({"schemaVersion":1,"id":"d","name":"p3","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{
            "n":{"id":"n","kind":"rectangle","width":2,"height":2,"fills":[{"kind":"solid","color":"#ff0000"}]}
        }});
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let bounds = ExportBounds {
            x: 0.,
            y: 0.,
            width: 2.,
            height: 2.,
        };
        let srgb = engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                bounds,
                scale: 1.,
                node_ids: None,
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            })
            .unwrap();
        let p3 = engine
            .render_region_png(&RegionRequest {
                page_id: "p".into(),
                bounds,
                scale: 1.,
                node_ids: None,
                raster_profile: Some(RasterProfile::Analytic),
                color_output: Some(crate::color::ColorOutput {
                    space: crate::color::ColorSpace::DisplayP3,
                    tone_map: crate::color::ToneMap::Clip,
                }),
            })
            .unwrap();
        assert!(srgb.windows(4).any(|window| window == b"sRGB"));
        assert!(!srgb.windows(4).any(|window| window == b"iCCP"));
        assert!(p3.windows(4).any(|window| window == b"cICP"));
        assert!(p3.windows(4).any(|window| window == b"iCCP"));
        assert!(
            !p3.windows(8)
                .any(|window| window == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
        );
        let decode = |png: &[u8]| {
            let decoder = png::Decoder::new(std::io::Cursor::new(png));
            let mut reader = decoder.read_info().unwrap();
            let mut buffer = vec![0; reader.output_buffer_size().expect("png size")];
            let frame = reader.next_frame(&mut buffer).unwrap();
            buffer.truncate(frame.buffer_size());
            buffer
        };
        let srgb_px = decode(&srgb);
        let p3_px = decode(&p3);
        assert_eq!(&srgb_px[0..4], &[255, 0, 0, 255]);
        assert_ne!(&p3_px[0..3], &[255, 0, 0]);
        assert_eq!(p3_px[3], 255);
        assert!(p3_px[0] < 255 && p3_px[1] > 0 && p3_px[2] > 0, "{p3_px:?}");
        let jpeg = crate::export_formats::transcode(&p3, "jpeg", 1.).unwrap();
        let profile = display_p3_icc_profile().unwrap();
        let tag = moxcms::ColorProfile::new_from_slice(&profile)
            .unwrap()
            .cicp
            .unwrap();
        let codes = [
            tag.color_primaries as u8,
            tag.transfer_characteristics as u8,
            tag.matrix_coefficients as u8,
            u8::from(tag.full_range),
        ];
        assert_eq!(codes, [12, 13, 0, 1]);
        assert!(p3.windows(8).any(|w| &w[..4] == b"cICP" && w[4..] == codes));
        assert!(
            jpeg.windows(profile.len())
                .any(|window| window == profile.as_slice())
        );
        let srgb_jpeg = crate::export_formats::transcode(&srgb, "jpeg", 1.).unwrap();
        let srgb_profile = srgb_icc_profile().unwrap();
        assert!(
            srgb_jpeg
                .windows(srgb_profile.len())
                .any(|window| window == srgb_profile.as_slice())
        );
        assert!(
            engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds,
                    scale: 1.,
                    node_ids: None,
                    raster_profile: Some(RasterProfile::Analytic),
                    color_output: Some(crate::color::ColorOutput {
                        space: crate::color::ColorSpace::Rec2020,
                        tone_map: crate::color::ToneMap::Clip,
                    }),
                })
                .unwrap_err()
                .contains("Display P3")
        );
        let neutral = crate::color::encoded_srgb_to_display_p3([0., 0., 0.]);
        assert!(neutral.iter().all(|v| v.abs() < 1e-9));
        let white = crate::color::encoded_srgb_to_display_p3([1., 1., 1.]);
        assert!(white.iter().all(|v| (v - 1.).abs() < 1e-9));
    }

    #[test]
    fn tiled_filters_and_nested_clips_match_a_single_render() {
        let doc = json!({"schemaVersion":1,"id":"d","name":"tile seam","pages":[{"id":"p","name":"p","children":["bg","g"],"background":"#ffffff"}],"nodes":{
            "bg":{"id":"bg","kind":"rectangle","width":256,"height":192,"fills":[{"kind":"linear","color":"#ffffff","stops":[{"offset":0,"color":"#114477"},{"offset":1,"color":"#eecc88"}]}]},
            "g":{"id":"g","kind":"frame","width":190,"height":140,"transform":[1,0.1,-0.1,1,20.125,16.125],"radii":[16,16,16,16],"clip":true,"blend":"pass-through","children":["a","b"]},
            "a":{"id":"a","kind":"ellipse","width":130,"height":96,"transform":[1,0,0,1,8.125,12.125],"fills":[{"kind":"solid","color":"#3366cc"}],"effects":[{"kind":"blur","radius":4,"color":"#000000"}]},
            "b":{"id":"b","kind":"rectangle","width":112,"height":98,"transform":[1,0,0,1,60.125,40.125],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.12}],"effects":[{"kind":"background-blur","radius":4,"color":"#000000"}]}
        }});
        for smooth in [false, true] {
            let mut doc = doc.clone();
            if smooth {
                for id in ["g", "a", "b"] {
                    doc["nodes"][id]["smoothing"] = json!(1.);
                    doc["nodes"][id]["radii"] = json!([20., 20., 20., 20.]);
                }
                doc["nodes"]["a"]["kind"] = json!("rectangle");
            }
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            for profile in ["analytic", "figma"] {
                let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":256,"height":192,"view":{"x":0,"y":0,"zoom":1},"transparent":true,"rasterProfile":profile})).unwrap();
                let expected = engine.render(&options).unwrap();
                let bytes = render_tiled(&mut engine, &options, 64, 48).unwrap();
                let actual = image::load_from_memory(&bytes)
                    .unwrap()
                    .into_rgba8()
                    .into_raw();
                let changed: Vec<_> = expected
                    .chunks_exact(4)
                    .zip(actual.chunks_exact(4))
                    .enumerate()
                    .filter(|(_, (a, b))| a != b)
                    .take(12)
                    .collect();
                let max = expected
                    .iter()
                    .zip(&actual)
                    .map(|(a, b)| a.abs_diff(*b))
                    .max()
                    .unwrap();
                assert!(
                    expected == actual,
                    "tile seam changed pixels in {profile}: max {max}, first {changed:?}"
                );
            }
        }
    }

    #[test]
    fn clipped_blurred_rectangle_tiff_matches_the_cpu_png_at_two_scales() {
        let doc = json!({
            "schemaVersion": 1,
            "id": "d",
            "name": "tiff-scene",
            "pages": [{"id": "p", "name": "p", "children": ["frame"], "background": "#ffffff"}],
            "nodes": {
                "frame": {"id": "frame", "kind": "frame", "width": 60, "height": 40, "transform": [1, 0, 0, 1, 30, 20], "clip": true, "children": ["ink", "spill"]},
                "ink": {"id": "ink", "kind": "rectangle", "width": 36, "height": 24, "transform": [1, 0, 0, 1, 8, 8],
                    "fills": [{"kind": "solid", "color": "color(srgb 0.15 0.45 0.9 / 0.45)"}],
                    "effects": [{"kind": "blur", "radius": 3, "color": "#000000"}]},
                "spill": {"id": "spill", "kind": "rectangle", "width": 40, "height": 30, "transform": [1, 0, 0, 1, -20, -10],
                    "fills": [{"kind": "solid", "color": "#cc2200"}],
                    "effects": [{"kind": "blur", "radius": 4, "color": "#000000"}]}
            }
        });
        let saved = doc.to_string();
        let mut unclipped = doc.clone();
        unclipped["nodes"]["frame"]["clip"] = json!(false);
        let mut clipped = Engine::new();
        let mut open = Engine::new();
        clipped.load_document(&saved).unwrap();
        open.load_document(&unclipped.to_string()).unwrap();
        let decode = |png: &[u8]| {
            let decoder = png::Decoder::new(std::io::Cursor::new(png));
            let mut reader = decoder.read_info().unwrap();
            let mut buffer = vec![0; reader.output_buffer_size().expect("png size")];
            let frame = reader.next_frame(&mut buffer).unwrap();
            buffer.truncate(frame.buffer_size());
            buffer
        };
        for scale in [1., 2.] {
            let request = RegionRequest {
                page_id: "p".into(),
                bounds: ExportBounds {
                    x: 0.,
                    y: 0.,
                    width: 120.,
                    height: 90.,
                },
                scale,
                node_ids: Some(vec!["frame".into()]),
                raster_profile: Some(RasterProfile::Analytic),
                color_output: None,
            };
            let png = clipped.render_region_png(&request).unwrap();
            let without_clip = open.render_region_png(&request).unwrap();
            assert!(png.windows(4).any(|window| window == b"sRGB"));
            assert!(!png.windows(4).any(|window| window == b"iCCP"));
            let png_pixels = decode(&png);
            assert_ne!(
                png_pixels,
                decode(&without_clip),
                "clip changes the CPU export"
            );
            assert!(
                png_pixels
                    .chunks_exact(4)
                    .any(|pixel| (1..255).contains(&pixel[3]))
            );
            let tiff = crate::export_formats::transcode(&png, "tiff", scale).unwrap();
            assert_eq!(&tiff[..4], b"MM\x00\x2A");
            assert!(!tiff.starts_with(b"\x89PNG"));
            let mut decoder = tiff::decoder::Decoder::new(std::io::Cursor::new(&tiff)).unwrap();
            let (width, height) = decoder.dimensions().unwrap();
            assert_eq!(
                (width, height),
                ((120. * scale) as u32, (90. * scale) as u32)
            );
            let samples = match decoder.read_image().unwrap() {
                tiff::decoder::DecodingResult::U8(samples) => samples,
                _ => panic!("expected 8-bit TIFF samples"),
            };
            assert_eq!(samples, png_pixels);
            let profile = srgb_icc_profile().unwrap();
            assert!(
                tiff.windows(profile.len())
                    .any(|window| window == profile.as_slice())
            );
            #[cfg(feature = "heic-export")]
            {
                let heic = crate::export_formats::transcode(&png, "heic", scale).unwrap();
                assert_eq!(&heic[4..12], b"ftypheic");
                crate::heic_export::assert_heic_rgba(
                    &heic,
                    (120. * scale) as u32,
                    (90. * scale) as u32,
                    &png_pixels,
                );
            }
        }
        assert_eq!(doc.to_string(), saved);
    }

    #[test]
    fn figma_software_region_matches_the_figma_rounded_rectangle_export() {
        use sha2::{Digest, Sha256};

        fn decode(png: &[u8]) -> image::RgbaImage {
            image::load_from_memory(png).unwrap().into_rgba8()
        }
        fn digest(bytes: &[u8]) -> String {
            Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        }
        fn rounded(width: f64, height: f64, radius: f64) -> serde_json::Value {
            json!({
                "schemaVersion": 7, "id": "d", "name": "Rounded rectangle",
                "pages": [{"id": "p", "name": "Page", "background": "#F5F5F5", "children": ["r", "outside"]}],
                "nodes": {
                    "r": {"id": "r", "kind": "rectangle", "width": width, "height": height,
                        "transform": [1, 0, 0, 1, 100, 80], "radii": [radius, radius, radius, radius],
                        "fills": [{"kind": "solid", "color": "#D9D9D9"}]},
                    "outside": {"id": "outside", "kind": "rectangle", "width": width, "height": height,
                        "transform": [1, 0, 0, 1, 100, 80],
                        "fills": [{"kind": "solid", "color": "#FFFFFF"}]}
                }
            })
        }
        fn region(
            engine: &mut Engine,
            scale: f64,
            width: f64,
            height: f64,
            profile: RasterProfile,
        ) -> image::RgbaImage {
            decode(
                &engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        scale,
                        node_ids: Some(vec!["r".into()]),
                        color_output: None,
                        raster_profile: Some(profile),
                        bounds: ExportBounds {
                            x: 100.,
                            y: 80.,
                            width,
                            height,
                        },
                    })
                    .unwrap(),
            )
        }

        // Issue #1331: the layer inspector's software sampling of this
        // 184×96 radius-12 #D9D9D9 rectangle differed from the ordered Figma
        // sum on 39 pixels at 1× (37 on white, max alpha 1) and 89 at 2×
        // (85 on white, max alpha 1). The old 1× digest was 5df57cd3….
        let mut engine = Engine::new();
        engine
            .load_document(&rounded(184., 96., 12.).to_string())
            .unwrap();
        for (scale, hash) in [
            (
                1.,
                "8305cbc36227c585200d899cde37a155123968b85c4540bdbda76fa31009f8d6",
            ),
            (
                2.,
                "ebee5dd6bc1468317a66182d1260ba00b7e123e21af736335dfd59b8d04a49d1",
            ),
        ] {
            let figma = region(&mut engine, scale, 184., 96., RasterProfile::Figma);
            let software = region(&mut engine, scale, 184., 96., RasterProfile::FigmaSoftware);
            assert_eq!(
                figma.dimensions(),
                ((184. * scale) as u32, (96. * scale) as u32)
            );
            assert_eq!(software.as_raw(), figma.as_raw(), "scale {scale}");
            assert_eq!(digest(software.as_raw()), hash, "scale {scale}");
            let width = figma.width() as usize;
            let mid = figma.height() as usize / 2;
            assert_eq!(
                &software.as_raw()[(width / 2 + width * mid) * 4..][..4],
                &[217, 217, 217, 255]
            );
        }
        assert_eq!(
            &region(&mut engine, 1., 184., 96., RasterProfile::FigmaSoftware).as_raw()
                [(184 + 6) * 4..][..4],
            &[218, 218, 218, 191]
        );
        let doubled = {
            let mut engine = Engine::new();
            engine
                .load_document(&rounded(368., 192., 24.).to_string())
                .unwrap();
            region(&mut engine, 1., 368., 192., RasterProfile::Figma)
        };
        let scaled = region(&mut engine, 2., 184., 96., RasterProfile::Figma);
        assert_eq!(
            scaled.as_raw(),
            doubled.as_raw(),
            "2x export must match the doubled 1x shape"
        );
    }

    #[test]
    fn selection_export_ignores_unselected_page_root_mask_chain_for_cjk_text() {
        let font = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .expect("bundled NotoSansSC.ttf");
        let doc = json!({
            "schemaVersion": 4,
            "id": "doc-1460",
            "name": "工程.未命名设计",
            "pages": [{
                "id": "p",
                "name": "页面 1",
                "background": "#f5f5f5",
                "children": ["green-comp", "page-mask-union", "masked-ellipse", "cjk-text"]
            }],
            "nodes": {
                "green-comp": {
                    "id": "green-comp",
                    "kind": "frame",
                    "name": "文字",
                    "transform": [1, 0, 0, 1, 10, 10],
                    "width": 240,
                    "height": 32,
                    "fills": [{"kind": "solid", "color": "#22c55e"}],
                    "children": ["comp-text"]
                },
                "comp-text": {
                    "id": "comp-text",
                    "kind": "text",
                    "name": "文字",
                    "transform": [1, 0, 0, 1, 0, 0],
                    "width": 240,
                    "height": 32,
                    "text": "Hello 中文",
                    "fontSize": 28,
                    "fills": [{"kind": "solid", "color": "#818cf8"}]
                },
                "page-mask-union": {
                    "id": "page-mask-union",
                    "kind": "vector",
                    "name": "联集",
                    "booleanOperation": "union",
                    "transform": [1, 0, 0, 1, 200, 150],
                    "width": 120,
                    "height": 90,
                    "mask": true,
                    "maskType": "alpha",
                    "maskChain": "start",
                    "fills": [{"kind": "solid", "color": "#e85d4c"}],
                    "children": ["op-a", "op-b"]
                },
                "op-a": {
                    "id": "op-a",
                    "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 0, 0],
                    "width": 80,
                    "height": 70,
                    "fills": [{"kind": "solid", "color": "#e85d4c"}]
                },
                "op-b": {
                    "id": "op-b",
                    "kind": "ellipse",
                    "transform": [1, 0, 0, 1, 40, 20],
                    "width": 80,
                    "height": 70,
                    "fills": [{"kind": "solid", "color": "#d9d9d9"}]
                },
                "masked-ellipse": {
                    "id": "masked-ellipse",
                    "kind": "ellipse",
                    "transform": [1, 0, 0, 1, 220, 160],
                    "width": 80,
                    "height": 80,
                    "fills": [{"kind": "solid", "color": "#d9d9d9"}]
                },
                "cjk-text": {
                    "id": "cjk-text",
                    "kind": "text",
                    "name": "文字",
                    "transform": [1, 0, 0, 1, 10, 10],
                    "width": 240,
                    "height": 32,
                    "text": "Hello 中文",
                    "fontSize": 28,
                    "fills": [{"kind": "solid", "color": "#818cf8"}]
                }
            }
        });

        let mut engine = Engine::new();
        engine.load_font(&font).unwrap();
        engine.load_document(&doc.to_string()).unwrap();

        let page_options = engine
            .parse_options(json!({
                "pageId": "p",
                "width": 360,
                "height": 260,
                "view": {"x": 0, "y": 0, "zoom": 1},
                "transparent": true,
                "rasterProfile": "analytic"
            }))
            .unwrap();
        let before_page = engine.render(&page_options).unwrap();

        for (scale, expected_w, expected_h) in [(1., 240_u32, 32_u32), (2., 480, 64), (3., 720, 96)]
        {
            let bytes = engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x: 10.,
                        y: 10.,
                        width: 240.,
                        height: 32.,
                    },
                    scale,
                    node_ids: Some(vec!["cjk-text".into()]),
                    raster_profile: Some(RasterProfile::Analytic),
                    color_output: None,
                })
                .unwrap();
            let png = image::load_from_memory(&bytes).unwrap().into_rgba8();
            assert_eq!(png.dimensions(), (expected_w, expected_h));

            let split_x = (78. * scale) as u32;
            let (mut total_ink, mut latin_ink, mut cjk_ink, mut exact_fill) =
                (0usize, 0usize, 0usize, 0usize);
            for (x, _y, px) in png.enumerate_pixels() {
                if px[3] > 0 {
                    total_ink += 1;
                    if x < split_x {
                        latin_ink += 1;
                    } else {
                        cjk_ink += 1;
                    }
                    if px.0 == [0x81, 0x8c, 0xf8, 0xff] {
                        exact_fill += 1;
                    }
                }
            }
            assert!(
                total_ink > 0,
                "scale {scale}x exported an all-transparent PNG"
            );
            assert!(
                latin_ink > 0,
                "scale {scale}x missing Latin 'Hello' glyph pixels"
            );
            assert!(
                cjk_ink > 0,
                "scale {scale}x missing CJK '中文' glyph pixels"
            );
            assert!(
                exact_fill > 0,
                "scale {scale}x missing #818cf8 interior glyph fill"
            );
        }

        // Whole-page rendering (including the active page-root mask on `masked-ellipse`) and node state stay intact.
        assert_eq!(engine.render(&page_options).unwrap(), before_page);
    }

    #[test]
    fn figma_texture_and_noise_region_png_preserve_correlated_samples_and_match_full_render() {
        let texture_doc = json!({
            "schemaVersion": 5,
            "id": "texture-44-50",
            "name": "texture",
            "rasterProfile": "figma",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
            "nodes": {
                "frame": {
                    "id": "frame",
                    "kind": "frame",
                    "width": 128,
                    "height": 128,
                    "clip": true,
                    "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 1}],
                    "children": ["a"]
                },
                "a": {
                    "id": "a",
                    "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 20, 20],
                    "width": 88,
                    "height": 88,
                    "fills": [{
                        "kind": "linear",
                        "color": "#4477dd",
                        "angle": 45,
                        "opacity": 1,
                        "stops": [
                            {"offset": 0, "color": "#4477dd"},
                            {"offset": 1, "color": "#dd7744"}
                        ]
                    }],
                    "effects": [{
                        "kind": "texture",
                        "radius": 2,
                        "amount": 0,
                        "opacity": 1,
                        "color": "#000000",
                        "texture": {"noiseSize": [8, 8], "clipToShape": true}
                    }],
                    "opacity": 1
                }
            }
        });
        let mut engine = Engine::new();
        engine.load_document(&texture_doc.to_string()).unwrap();
        for scale in [1., 2.] {
            let side = (128. * scale) as u32;
            let expected = engine
                .render(
                    &engine
                        .parse_options(json!({
                            "pageId": "p",
                            "width": side,
                            "height": side,
                            "view": {"x": 0, "y": 0, "zoom": scale},
                            "transparent": true,
                            "grid": false,
                            "rasterProfile": "figma"
                        }))
                        .unwrap(),
                )
                .unwrap();
            let region = image::load_from_memory(
                &engine
                    .render_region_png(&RegionRequest {
                        page_id: "p".into(),
                        bounds: ExportBounds {
                            x: 0.,
                            y: 0.,
                            width: 128.,
                            height: 128.,
                        },
                        scale,
                        node_ids: Some(vec!["frame".into()]),
                        raster_profile: None,
                        color_output: None,
                    })
                    .unwrap(),
            )
            .unwrap()
            .into_rgba8();
            assert_eq!(
                region.as_raw(),
                &expected,
                "texture 44:50 region PNG scale {scale}x"
            );
        }

        let mut noise_doc = texture_doc;
        noise_doc["nodes"]["a"]["effects"] = json!([{
            "kind": "noise",
            "radius": 0,
            "amount": 0,
            "opacity": 0.5,
            "color": "#000000",
            "noise": {"mode": "monotone", "density": 0.4, "noiseSize": [2, 2], "seed": 7}
        }]);
        engine.load_document(&noise_doc.to_string()).unwrap();
        let expected_noise = engine
            .render(
                &engine
                    .parse_options(json!({
                        "pageId": "p",
                        "width": 128,
                        "height": 128,
                        "view": {"x": 0, "y": 0, "zoom": 1},
                        "transparent": true,
                        "grid": false,
                        "rasterProfile": "figma"
                    }))
                    .unwrap(),
            )
            .unwrap();
        let region_noise = image::load_from_memory(
            &engine
                .render_region_png(&RegionRequest {
                    page_id: "p".into(),
                    bounds: ExportBounds {
                        x: 0.,
                        y: 0.,
                        width: 128.,
                        height: 128.,
                    },
                    scale: 1.,
                    node_ids: Some(vec!["frame".into()]),
                    raster_profile: None,
                    color_output: None,
                })
                .unwrap(),
        )
        .unwrap()
        .into_rgba8();
        assert_eq!(
            region_noise.as_raw(),
            &expected_noise,
            "noise region PNG 1x"
        );
    }
}

#[cfg(test)]
mod png_depth {
    use super::{encode_rgba, rewrite_png_depth};

    #[test]
    fn matching_depth_keeps_the_original_bytes() {
        let png = encode_rgba(1, 1, &[10, 20, 30, 255]).unwrap();
        assert_eq!(rewrite_png_depth(png.clone(), None).unwrap(), png);
        assert_eq!(rewrite_png_depth(png.clone(), Some(8)).unwrap(), png);
        let wide = rewrite_png_depth(png, Some(16)).unwrap();
        assert_ne!(wide, encode_rgba(1, 1, &[10, 20, 30, 255]).unwrap());
        assert_eq!(wide[24], 16);
        let mut reader = png::Decoder::new(std::io::Cursor::new(&wide)).read_info().unwrap();
        let mut pixels = [0; 8];
        assert_eq!(reader.next_frame(&mut pixels).unwrap().bit_depth, png::BitDepth::Sixteen);
        assert_eq!(u16::from_be_bytes([pixels[0], pixels[1]]), 10 * 257);
        assert_eq!(u16::from_be_bytes([pixels[6], pixels[7]]), 255 * 257);
        let back = rewrite_png_depth(wide, Some(8)).unwrap();
        assert_eq!(back[24], 8);
        let mut narrow = png::Decoder::new(std::io::Cursor::new(&back)).read_info().unwrap();
        let mut restored = [0; 4];
        narrow.next_frame(&mut restored).unwrap();
        assert_eq!(restored, [10, 20, 30, 255]);
    }

    #[test]
    fn unmanaged_16bit_png_renders_true_float_precision_not_257_multiples_2660() {
        let doc = serde_json::json!({
            "schemaVersion": 19,
            "id": "grad16",
            "name": "grad16",
            "pages": [{"id": "p", "name": "Page", "background": "#000000", "children": ["r"]}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 256, "height": 8,
                    "fills": [{
                        "kind": "linear", "color": "#000000", "angle": 90.0,
                        "stops": [
                            {"offset": 0.0, "color": "#000000"},
                            {"offset": 1.0, "color": "#040404"}
                        ]
                    }]
                }
            }
        });
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let req16 = serde_json::json!({
            "pageId": "p",
            "bounds": {"x": 0, "y": 0, "width": 256, "height": 8},
            "scale": 1.0,
            "bitDepth": 16
        });
        let png16 = engine.render_region_png_json(&req16.to_string()).unwrap();
        let mut decoder = png::Decoder::new(std::io::Cursor::new(&png16));
        decoder.set_transformations(png::Transformations::IDENTITY);
        let mut reader = decoder.read_info().unwrap();
        assert_eq!(reader.info().bit_depth, png::BitDepth::Sixteen);
        let mut buf = vec![0u8; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut buf).unwrap();
        buf.truncate(frame.buffer_size());
        let non_257_red = buf
            .chunks_exact(8)
            .map(|px| u16::from_be_bytes([px[0], px[1]]))
            .filter(|&v| v > 0 && v < 65535 && v % 257 != 0)
            .count();
        assert!(
            non_257_red > 100,
            "16-bit unmanaged PNG must have genuine >8-bit gradient codes, got only {non_257_red} non-257 samples"
        );
        // 8-bit default still outputs 8-bit PNG.
        let req8 = serde_json::json!({
            "pageId": "p",
            "bounds": {"x": 0, "y": 0, "width": 256, "height": 8},
            "scale": 1.0
        });
        let png8 = engine.render_region_png_json(&req8.to_string()).unwrap();
        assert_eq!(png8[24], 8);
    }

    #[test]
    fn high_dpi_png_export_writes_phys_chunk_matching_figma_density_2769() {
        let doc = serde_json::json!({
            "schemaVersion": 19,
            "id": "phys",
            "name": "phys",
            "pages": [{"id": "p", "name": "Page", "background": "#f2f2f2", "children": ["r"]}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 139, "height": 110,
                    "fills": [{"kind": "solid", "color": "#ff3344"}]
                }
            }
        });
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let read_phys = |bytes: &[u8]| {
            let reader = png::Decoder::new(std::io::Cursor::new(bytes))
                .read_info()
                .unwrap();
            (
                reader.info().width,
                reader.info().height,
                reader
                    .info()
                    .pixel_dims
                    .map(|d| (d.xppu, d.yppu, d.unit)),
            )
        };
        let req = |engine: &mut crate::Engine, scale: f64, bit_depth: Option<u8>| {
            let mut value = serde_json::json!({
                "pageId": "p",
                "bounds": {"x": 0, "y": 0, "width": 139, "height": 110},
                "scale": scale
            });
            if let Some(depth) = bit_depth {
                value["bitDepth"] = serde_json::json!(depth);
            }
            engine.render_region_png_json(&value.to_string()).unwrap()
        };
        assert_eq!(read_phys(&req(&mut engine, 1.0, None)), (139, 110, None));
        assert_eq!(read_phys(&req(&mut engine, 0.5, None)), (70, 55, None));
        assert_eq!(
            read_phys(&req(&mut engine, 2.0, None)),
            (278, 220, Some((5669, 5669, png::Unit::Meter)))
        );
        assert_eq!(
            read_phys(&req(&mut engine, 3.0, None)),
            (417, 330, Some((8504, 8504, png::Unit::Meter)))
        );
        // 16-bit and managed color PNGs also retain pHYs at 2x.
        assert_eq!(
            read_phys(&req(&mut engine, 2.0, Some(16))).2,
            Some((5669, 5669, png::Unit::Meter))
        );
        let mut managed = doc.clone();
        managed["colorManagement"] = serde_json::json!({
            "documentSpace": "srgb",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000
        });
        engine.load_document(&managed.to_string()).unwrap();
        let managed_2x = req(&mut engine, 2.0, None);
        assert_eq!(
            read_phys(&managed_2x).2,
            Some((5669, 5669, png::Unit::Meter))
        );
        let managed_2x_8bit = req(&mut engine, 2.0, Some(8));
        assert_eq!(
            read_phys(&managed_2x_8bit).2,
            Some((5669, 5669, png::Unit::Meter))
        );
        // Transparent-edge trimming also preserves pHYs at 2x.
        engine.load_document(&doc.to_string()).unwrap();
        let trimmed_2x = engine
            .render_region_png_json(
                &serde_json::json!({
                    "pageId": "p",
                    "bounds": {"x": -10, "y": -10, "width": 159, "height": 130},
                    "scale": 2.0,
                    "trimTransparentPixels": true
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(
            read_phys(&trimmed_2x),
            (278, 220, Some((5669, 5669, png::Unit::Meter)))
        );
    }

    #[test]
    fn slice_png_export_honors_visible_and_hidden_page_background_2770() {
        let make_doc = |background: &str| {
            serde_json::json!({
                "schemaVersion": 19,
                "id": "slice-bg",
                "name": "slice-bg",
                "pages": [{"id": "p", "name": "Page", "background": background, "children": ["red", "blue"]}],
                "nodes": {
                    "red": {
                        "id": "red", "kind": "rectangle", "width": 50, "height": 40,
                        "transform": [1, 0, 0, 1, 20, 20],
                        "fills": [{"kind": "solid", "color": "#ff0000"}]
                    },
                    "blue": {
                        "id": "blue", "kind": "rectangle", "width": 50, "height": 40,
                        "transform": [1, 0, 0, 1, 60, 45],
                        "fills": [{"kind": "solid", "color": "color(srgb 0 0 1 / 0.5)"}]
                    }
                }
            })
        };
        let mut engine = crate::Engine::new();
        engine
            .load_document(&make_doc("#f2f2f2").to_string())
            .unwrap();
        let render = |engine: &mut crate::Engine, include_page_background: bool| {
            let req = serde_json::json!({
                "pageId": "p",
                "bounds": {"x": 0, "y": 0, "width": 139, "height": 110},
                "scale": 1.0,
                "includePageBackground": include_page_background
            });
            image::load_from_memory(&engine.render_region_png_json(&req.to_string()).unwrap())
                .unwrap()
                .into_rgba8()
        };

        // Visible #F2F2F2 page fill + includePageBackground: corners are RGBA(242,242,242,255) and whole output opaque.
        let visible = render(&mut engine, true);
        assert_eq!(visible.dimensions(), (139, 110));
        assert_eq!(visible.get_pixel(0, 0).0, [242, 242, 242, 255]);
        assert_eq!(visible.get_pixel(138, 109).0, [242, 242, 242, 255]);
        assert_eq!(visible.get_pixel(30, 30).0, [255, 0, 0, 255]);
        assert_eq!(visible.get_pixel(90, 65).0[3], 255);
        assert!(visible.pixels().all(|px| px[3] == 255));

        // Default (includePageBackground omitted/false) stays transparent.
        let transparent_default = render(&mut engine, false);
        assert_eq!(transparent_default.get_pixel(0, 0).0, [0, 0, 0, 0]);

        // Hidden page background (alpha 0) with includePageBackground: true still exports transparent margins.
        engine
            .load_document(&make_doc("color(srgb 0.9490196 0.9490196 0.9490196 / 0)").to_string())
            .unwrap();
        let hidden = render(&mut engine, true);
        assert_eq!(hidden.dimensions(), (139, 110));
        assert_eq!(hidden.get_pixel(0, 0).0, [0, 0, 0, 0]);
        assert_eq!(hidden.get_pixel(138, 109).0, [0, 0, 0, 0]);
        assert_eq!(hidden.get_pixel(30, 30).0, [255, 0, 0, 255]);
        assert!(hidden.get_pixel(90, 65).0[3] > 0 && hidden.get_pixel(90, 65).0[3] < 255);
    }
}

#[cfg(test)]
mod analytic_tiling_tests {
    use super::analytic_png_tile_shape;
    fn tiles(width: u32, height: u32) -> u64 {
        let (tile_w, rows) = analytic_png_tile_shape(width);
        u64::from(width.div_ceil(tile_w)) * u64::from(height.div_ceil(rows))
    }
    #[test]
    fn a_1080p_analytic_export_uses_five_full_width_bands() {
        // The previous 1024x256 shape needed ten tiles for 1920x1080.
        assert_eq!(analytic_png_tile_shape(1920), (1920, 256));
        assert_eq!(tiles(1920, 1080), 5);
    }
    #[test]
    fn every_full_width_band_stays_inside_eight_mebibytes() {
        for width in [1, 375, 1024, 1920, 2048, 3000, 4096, 16384] {
            let (_, rows) = analytic_png_tile_shape(width);
            assert!(u64::from(width) * u64::from(rows) * 4 <= 8 * 1024 * 1024);
        }
    }
    #[test]
    fn very_wide_documents_keep_the_per_tile_width_cap() {
        assert_eq!(analytic_png_tile_shape(16_384), (2048, 128));
        assert_eq!(analytic_png_tile_shape(3000), (2048, 256));
    }
}
