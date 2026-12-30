//! Lossless sRGB PNG export with bounded raster working surfaces.
use crate::{Engine, RenderOptions, fidelity::RasterProfile, math::Rect, renderer::Stats};
use std::io::Write;
mod backdrop_demand;
mod trim;

#[derive(Clone, Copy)]
pub(crate) enum ExportPadding {
    Extra(i32),
    Required(Rect),
}

pub fn max_side() -> u32 {
    crate::capacity::export_max_side()
}
pub fn max_pixels() -> u64 {
    crate::capacity::export_max_pixels()
}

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
    if width > f64::from(max_side()) || height > f64::from(max_side()) {
        return Err(format!(
            "PNG export exceeds {} pixels per side or {} pixels",
            max_side(),
            max_pixels()
        ));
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

pub(crate) const SKETCH_ANALYTIC_PNG_KEY: &str = "sketchAnalyticPng";

// Importing a FIG adds a Figma receipt even when its source was a Sketch
// document. In that case preserve the original automatic PNG sampling only.
// Explicit profiles, color management and selection clipping stay independent.
fn retained_sketch_png(doc: &crate::scene::Document) -> bool {
    doc.design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("figDocument"))
        .and_then(|receipt| receipt.get(SKETCH_ANALYTIC_PNG_KEY))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub(crate) fn retain_sketch_png(doc: &crate::scene::Document) -> bool {
    is_sketch_export_document(doc)
        || (retained_sketch_png(doc)
            && doc.color_management.is_none()
            && doc.raster_profile.unwrap_or(RasterProfile::Analytic) == RasterProfile::Analytic)
}

fn is_figma_export_document(doc: &crate::scene::Document, request: &RegionRequest) -> bool {
    let is_fig = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|v| v.get("source"))
        .and_then(serde_json::Value::as_str)
        == Some("figma");
    if !is_fig || retained_sketch_png(doc) {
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

fn is_sketch_export_document(doc: &crate::scene::Document) -> bool {
    if doc.color_management.is_some()
        || doc.raster_profile.unwrap_or(RasterProfile::Analytic) != RasterProfile::Analytic
    {
        return false;
    }
    let Some(system) = doc.design_system.as_ref() else {
        return false;
    };
    if system
        .sketch_containers
        .get("figDocument")
        .and_then(|v| v.get("source"))
        .and_then(serde_json::Value::as_str)
        == Some("figma")
    {
        return false;
    }
    system
        .sketch_containers
        .keys()
        .any(|key| key != "nodeMetadata" && key != "figDocument")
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
    /// When Some(true), preserve clipping ancestor frames as clip-only shells
    /// during selection isolation (#6732). When None, Sketch archives preserve
    /// ancestor clips while plain/Figma documents keep unclipped isolation.
    #[serde(default)]
    clip_ancestors: Option<bool>,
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
            converted.resize(row.data().len() * 2, 0);
            futureox_design_native_accel::rgba8_to_rgba16be(row.data(), &mut converted);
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
        if request
            .bit_depth
            .is_some_and(|depth| depth != 8 && depth != 16)
        {
            return Err("PNG color depth must be 8 or 16".into());
        }
        let bytes = if request.trim_transparent_pixels
            && let Some(fit) = request.fit_trimmed
        {
            trim::fit(self, request.region, fit, request.bit_depth)?
        } else {
            let bytes = self.render_region_png_with_options(
                &request.region,
                request.bit_depth,
                request.include_page_background,
                request.clip_ancestors,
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
        self.render_region_png_with_options(request, None, false, None)
    }

    pub(crate) fn render_region_png_with_depth(
        &mut self,
        request: &RegionRequest,
        bit_depth: Option<u8>,
    ) -> Result<Vec<u8>, String> {
        self.render_region_png_with_options(request, bit_depth, false, None)
    }

    pub(crate) fn render_region_png_with_options(
        &mut self,
        request: &RegionRequest,
        bit_depth: Option<u8>,
        include_page_background: bool,
        clip_ancestors: Option<bool>,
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
        self.resolve_layout_for_page(&options.page_id)?;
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
                    .filter(|n| crate::sketch_masks::active(n))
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
            let clip_ancestors = clip_ancestors.unwrap_or_else(|| {
                self.authored_document()
                    .unwrap_or(doc)
                    .pipe_sketch_export_document()
            });
            let mut selection = RegionSelection {
                doc,
                selected,
                selected_subtrees: Default::default(),
                mask_groups,
                clip_ancestors,
                found: BTreeSet::new(),
                group_children: Vec::new(),
                local_transforms: Vec::new(),
                clip_shells: Vec::new(),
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
            Some((
                roots,
                selection.group_children,
                selection.local_transforms,
                selection.clip_shells,
            ))
        } else {
            None
        };
        let mut restore = None;
        if let Some((roots, groups, local_transforms, clip_shells)) = roots {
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
            let shells: Vec<_> = clip_shells
                .into_iter()
                .map(|id| {
                    let node = doc.nodes.get_mut(&id).expect("clip shell checked");
                    ClipShellRestore {
                        id,
                        fills: std::mem::take(&mut node.fills),
                        strokes: std::mem::take(&mut node.strokes),
                        effects: std::mem::take(&mut node.effects),
                        opacity: std::mem::replace(&mut node.opacity, 1.),
                        blend: std::mem::replace(&mut node.blend, "pass-through".into()),
                        sketch_fade: node.sketch_fade.take(),
                    }
                })
                .collect();
            restore = Some((children, transforms, groups, shells));
        }
        let omitted_fills = {
            let doc = self.doc.as_mut().expect("document checked");
            let mut ids = Vec::new();
            let mut stack: Vec<String> = doc.pages[page_index].children.clone();
            let mut visited = std::collections::HashSet::new();
            while let Some(id) = stack.pop() {
                if !visited.insert(id.clone()) {
                    continue;
                }
                let Some(node) = doc.nodes.get(&id) else {
                    continue;
                };
                if node.kind == "frame"
                    && !node.fills.is_empty()
                    && !crate::interop::sketch_frame_fill_included(doc, node)
                {
                    ids.push(node.id.clone());
                }
                // A frame owns its descendants' appearance. Their independent
                // export flags apply only when they become export roots. Follow
                // structural groups (including projected mask/fade wrappers).
                if matches!(node.kind.as_str(), "group" | "section") {
                    stack.extend(node.children.iter().cloned());
                }
            }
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
                if bit_depth == Some(8) { 8 } else { 16 },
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
                                engine, &options, tile_width, rows, coherent, space, pixel_dims,
                            )
                        } else {
                            render_tiles_with_density(
                                engine, &options, tile_width, rows, coherent, space, pixel_dims,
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
        if let Some((children, transforms, groups, shells)) = restore {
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
            for shell in shells {
                let node = doc
                    .nodes
                    .get_mut(&shell.id)
                    .expect("render preserves clip shell");
                node.fills = shell.fills;
                node.strokes = shell.strokes;
                node.effects = shell.effects;
                node.opacity = shell.opacity;
                node.blend = shell.blend;
                node.sketch_fade = shell.sketch_fade;
            }
        }
        result
    }
}

trait SketchExportDocExt {
    fn pipe_sketch_export_document(&self) -> bool;
}

impl SketchExportDocExt for crate::scene::Document {
    fn pipe_sketch_export_document(&self) -> bool {
        is_sketch_export_document(self)
    }
}

struct ClipShellRestore {
    id: String,
    fills: Vec<crate::scene::Paint>,
    strokes: Vec<crate::scene::Stroke>,
    effects: Vec<crate::scene::Effect>,
    opacity: f64,
    blend: String,
    sketch_fade: Option<Box<crate::sketch_fade::Fade>>,
}

type ExportPlacement = (String, crate::math::Transform);

struct RegionSelection<'a, 'id> {
    doc: &'a crate::scene::Document,
    selected: std::collections::BTreeSet<&'id str>,
    selected_subtrees: std::collections::HashMap<&'a str, bool>,
    mask_groups: std::collections::HashSet<String>,
    clip_ancestors: bool,
    found: std::collections::BTreeSet<String>,
    group_children: Vec<(String, Vec<String>)>,
    local_transforms: Vec<ExportPlacement>,
    clip_shells: Vec<String>,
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
        id: &'a str,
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
        if !inside
            && !chosen
            && self.clip_ancestors
            && node.clip
            && !node.mask
            && matches!(node.kind.as_str(), "frame" | "section")
            && self.contains_selected(id)
        {
            // Keep clipping ancestor frames as clip-only shells so standalone
            // Sketch layer exports do not leak content clipped by the parent.
            let mut clipped = Vec::new();
            for child in &node.children {
                self.visit(
                    child,
                    crate::math::Transform::default(),
                    false,
                    &mut clipped,
                );
            }
            if !clipped.is_empty() {
                let children = clipped.iter().map(|(cid, _)| cid.clone()).collect();
                self.group_children.push((id.to_owned(), children));
                self.local_transforms.extend(clipped);
                self.clip_shells.push(id.to_owned());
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
        node.local_paths()?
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
                    let data = path.svg_data();
                    SvgBrushLayer {
                        fill: data.clone(),
                        stroke: data,
                        color,
                        opacity,
                    }
                })
                .collect(),
        );
    }
    let fill_data = fill.svg_data();
    let stroke_data = if std::ptr::eq(fill, stroke) {
        fill_data.clone()
    } else {
        stroke.svg_data()
    };
    Ok(SvgPaths {
        fill: fill_data,
        stroke: stroke_data,
        layers,
    })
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
            if let Some(rotated) =
                crate::sketch_progressive_blur::RotatedBackdrop::for_node(doc, n, fx, matrix)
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

/// Foreground filter halo excluding uniform Sketch backdrop blur outset: a
/// Sketch backdrop clamps strictly to its own shape capture, so its blur
/// radius does not smear adjacent pixels outside that capture box.
fn foreground_effect_halo(node: &crate::scene::Node, matrix: crate::math::Transform) -> i32 {
    let scale = matrix.max_scale();
    let sketch_backdrop_outset: f64 = node
        .effects
        .iter()
        .filter(|effect| effect.visible && effect.sketch_backdrop)
        .map(|effect| effect.backdrop_outset(scale))
        .sum();
    ((node.effect_outset(scale) - sketch_backdrop_outset).max(0.)
        + crate::sketch_shadow_optics::rotated_spread_extra_outset(node, matrix, scale))
    .ceil() as i32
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

    #[derive(Clone, Copy)]
    struct SketchCapture {
        bounds: Rect,
        /// Foreground filter halo on the lens itself plus all ancestor containers.
        fg_halo: i32,
    }

    fn collect(
        doc: &Document,
        id: &str,
        parent: Transform,
        ancestor_fg_halo: i32,
        captures: &mut Vec<SketchCapture>,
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
        let own_fg_halo = foreground_effect_halo(node, matrix);
        let lens_fg_halo = ancestor_fg_halo.saturating_add(own_fg_halo);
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
            captures.push(SketchCapture {
                bounds,
                fg_halo: lens_fg_halo,
            });
        }
        let mut children_halo = 0;
        // Boolean operand geometry is folded into its parent. The painter
        // does not render the operands' effects as separate layers.
        for child in node.render_children() {
            children_halo =
                children_halo.max(collect(doc, child, matrix, lens_fg_halo, captures)?);
        }
        Ok(own_fg_halo.saturating_add(children_halo))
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
    let mut fg_halo = 0;
    for (i, id) in page.children.iter().enumerate() {
        if i % 64 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        fg_halo = fg_halo.max(collect(doc, id, camera, 0, &mut captures)?);
    }
    if captures.is_empty() {
        return Err(BACKDROP_PADDING_BUDGET_ERROR.into());
    }
    checked_backdrop_padding(f64::from(fg_halo), 1.)?;
    // Only lenses whose own output (capture bounds expanded by self+ancestor
    // foreground effects) can reach `demand` contribute to `viewport`. Unrelated
    // sibling foreground effects cannot smear an offscreen lens into `viewport`.
    let mut demand = viewport;
    loop {
        crate::render_cancellation::checkpoint()?;
        let before = demand;
        for capture in &captures {
            // Include the capture's rounded edge, bilinear neighbours, and any
            // foreground filter on the lens or its ancestors.
            let reach = capture.fg_halo.saturating_add(2);
            if capture.bounds.expand(reach).intersect(demand).empty() {
                continue;
            }
            let margin = [
                i64::from(viewport.x) - i64::from(capture.bounds.x),
                i64::from(viewport.y) - i64::from(capture.bounds.y),
                i64::from(capture.bounds.right()) - i64::from(viewport.right()),
                i64::from(capture.bounds.bottom()) - i64::from(viewport.bottom()),
            ]
            .into_iter()
            .max()
            .unwrap_or_default();
            checked_backdrop_padding(
                (margin + i64::from(capture.fg_halo) + i64::from(fg_halo) + 2) as f64,
                1.,
            )?;
            demand = demand.union(capture.bounds.expand(reach));
        }
        if before == demand {
            return Ok(demand.expand(fg_halo));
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
        || width > max_side()
        || height > max_side()
        || u64::from(width) * u64::from(height) > max_pixels()
    {
        return Err(format!(
            "PNG export exceeds {} pixels per side or {} pixels",
            max_side(),
            max_pixels()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod backdrop_budget_tests;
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

pub(crate) fn convert_srgb8_to_display_p3(rgb: [u8; 3]) -> [u8; 3] {
    let encoded = crate::color::encoded_srgb_to_display_p3(rgb.map(|c| f64::from(c) / 255.));
    encoded.map(|value| (value.clamp(0., 1.) * 255.).round_ties_even() as u8)
}

fn convert_srgb_straight_to_display_p3(rgba: &mut [u8]) {
    for pixel in rgba.chunks_exact_mut(4) {
        let converted = convert_srgb8_to_display_p3([pixel[0], pixel[1], pixel[2]]);
        pixel[..3].copy_from_slice(&converted);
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
    encode_color_png_with_density(width, height, pixels, settings, output, None, 16)
}

pub(crate) fn encode_color_png_with_density(
    width: u32,
    height: u32,
    pixels: &[crate::blend::Pixel],
    settings: crate::color::ColorSettings,
    output: crate::color::ColorOutput,
    pixel_dims: Option<png::PixelDimensions>,
    bit_depth: u8,
) -> Result<Vec<u8>, String> {
    use crate::color::ColorSpace;
    validate_size(width, height)?;
    settings.validate()?;
    if bit_depth != 8 && bit_depth != 16 {
        return Err("PNG color bit depth must be 8 or 16".into());
    }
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
    let narrow = bit_depth == 8;
    let mut bytes = Vec::with_capacity(pixels.len() * if narrow { 4 } else { 8 });
    let transform = settings.prepare_output(output);
    if narrow {
        for pixel in pixels {
            for channel in transform.apply(*pixel) {
                // Exact 16-bit-to-8-bit reduction used by rewrite_png_depth.
                let wide = (channel.clamp(0., 1.) * 65535.).round_ties_even() as u16;
                bytes.push(((u32::from(wide) * 255 + 32767) / 65535) as u8);
            }
        }
    } else {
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
    }
    let mut png = Vec::new();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = if narrow {
        png::BitDepth::Eight
    } else {
        png::BitDepth::Sixteen
    };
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
    if narrow {
        let mut rows = writer.stream_writer().map_err(|e| e.to_string())?;
        for row in bytes.chunks_exact(width as usize * 4) {
            rows.write_all(row).map_err(|e| e.to_string())?;
        }
        rows.finish().map_err(|e| e.to_string())?;
    } else {
        writer.write_image_data(&bytes).map_err(|e| e.to_string())?;
    }
    writer.finish().map_err(|e| e.to_string())?;
    Ok(png)
}
pub(crate) fn render_png(engine: &mut Engine, options: &RenderOptions) -> Result<Vec<u8>, String> {
    validate_size(options.width, options.height)?;
    if let Some(settings) = engine.doc.as_ref().and_then(|d| d.color_management) {
        let pixels = engine.render_linear_frame(options, true)?;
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
    engine.resolve_layout_for_page(&options.page_id)?;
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

pub(crate) fn check_png_work(stats: &Stats) -> Result<(), String> {
    if stats.allocated_layer_pixels > 2_000_000_000 {
        return Err("PNG export compositing work budget exceeded".into());
    }
    Ok(())
}

// Retry only the failed output rectangle, preserving the sample phase and
// odd edge pixels. Cancellation and cumulative work failures are terminal.
pub(crate) fn split_png_tile(tile: Rect, error: String) -> Result<[Rect; 2], String> {
    if error != "Compositing memory budget exceeded" || tile.w.max(tile.h) <= 32 {
        return Err(error);
    }
    Ok(if tile.w >= tile.h {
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
    })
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
    check_png_work(stats)?;
    match result {
        Ok(pixels) => {
            for (row, source) in pixels.chunks_exact(tile.w as usize * 8).enumerate() {
                let offset = ((tile.y as usize - band_y as usize + row) * options.width as usize
                    + tile.x as usize)
                    * 8;
                band[offset..offset + source.len()].copy_from_slice(source);
            }
        }
        Err(error) => {
            let [a, b] = split_png_tile(tile, error)?;
            write_export_tile_16(
                engine, options, coherent, a, band_y, space, band, stats, padding,
            )?;
            write_export_tile_16(
                engine, options, coherent, b, band_y, space, band, stats, padding,
            )?;
        }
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
    check_png_work(stats)?;
    match result {
        Ok(pixels) => {
            for (row, source) in pixels.chunks_exact(tile.w as usize * 4).enumerate() {
                let offset = ((tile.y as usize - band_y as usize + row) * options.width as usize
                    + tile.x as usize)
                    * 4;
                band[offset..offset + source.len()].copy_from_slice(source);
            }
        }
        Err(error) => {
            let [a, b] = split_png_tile(tile, error)?;
            write_export_tile(engine, options, coherent, a, band_y, band, stats, padding)?;
            write_export_tile(engine, options, coherent, b, band_y, band, stats, padding)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod sketch_clip_and_stroke_tests;

#[cfg(test)]
mod png_depth;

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
