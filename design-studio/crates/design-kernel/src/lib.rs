#![forbid(unsafe_code)]
// The kernel ships for 64-bit Windows only (x86_64 and aarch64). A 32-bit
// Windows target has never been built or measured, so it fails at compile time
// instead of producing a binary this project cannot support.
#[cfg(all(windows, target_pointer_width = "32"))]
compile_error!(
    "Futureox Design supports 64-bit Windows only; build x86_64-pc-windows-msvc or aarch64-pc-windows-msvc"
);
pub mod repeat;
pub use futureox_design_foundation::error_codes;
pub use futureox_design_native_accel as native_accel;
pub mod individual_stroke;
pub use futureox_design_geometry::analytic;
pub mod animation;
pub use futureox_design_model::animation_audio;
pub use futureox_design_model::scene_hot_soa;
pub mod animation_bake;
pub mod animation_path_trim;
pub mod animation_plan;
pub mod animation_text;
pub use futureox_design_raster::area_program;
pub mod authoring_shapes;
pub mod binfmt;
pub mod vector_brush;
pub use futureox_design_color::blend;
pub use futureox_design_geometry::{boolean, bounds, capture_plan};
mod certified_filter;
pub mod code_blocks;
pub use futureox_design_color::{color, color_controls};
pub mod component_updates;
pub mod components;
pub mod connectors;
pub mod constraint_projection;
pub use futureox_design_raster::coverage;
pub mod curve_boolean;
mod curve_boolean_cache;
pub mod design_system;
pub mod dirty_region;
pub use futureox_design_raster::drag_profile;
pub mod editing;
pub mod effects;
pub mod shape_builder;
pub mod spatial_blur;
mod wide_image_gaussian;
pub mod zoom_blur;
pub use futureox_design_geometry::zoom_refine_schedule;
pub mod export;
pub mod export_formats;
mod gradient_color;
mod heic_decode;
#[cfg(feature = "heic-export")]
pub mod heic_export;
pub mod noise_fill;
pub mod sketch_fade;
pub mod svg_gradient;
mod zoom_support;
#[cfg(all(not(target_arch = "wasm32"), feature = "video-export"))]
pub use futureox_design_runtime::ffmpeg_encode;
#[cfg(not(target_arch = "wasm32"))]
pub use futureox_design_runtime::worker_pool;
pub mod facet;
pub mod fidelity;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub mod fig;
#[cfg(test)]
mod fig_open_capacity;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub mod fig_prototype;
pub mod figma_gradient;
#[cfg(any(test, feature = "frame-split-profile"))]
pub mod frame_split_profile;
pub use futureox_design_foundation::figma_sampling;
pub use futureox_design_geometry::{figma_rotation, figma_snap, rotation_preview, ruler_units};
pub mod fixed_gradient;
pub mod font;
#[cfg(not(target_arch = "wasm32"))]
mod font_splash;
#[cfg(feature = "svg-export")]
pub mod svg_export;
#[cfg(not(target_arch = "wasm32"))]
pub mod text_drag_profile;
pub mod text_model;
#[cfg(target_arch = "wasm32")]
mod font_splash {
    pub(crate) fn sketch_device_mask(
        _node: &crate::scene::Node,
        _fonts: &crate::font::Fonts,
        _matrix: crate::math::Transform,
    ) -> Option<Vec<crate::path::Contour>> {
        None
    }
}
pub mod abeezee_font;
mod cpu_frame_plan;
mod font_glyph_cache;
pub mod freehand;
mod geometry_snapshot;
mod pose_geometry;
mod read_cache;
mod text_path_cache;
pub use futureox_design_color::scanline_parallel;
mod derived_invalidation;
mod display_cull;
mod geometry_support;
pub mod glass_capture;
pub mod gpu;
pub mod gradient_blur;
pub mod graph_api;
mod margin_index;
mod page_projection;
mod page_scope;
mod render_index;
mod resident_strokes;
#[cfg(test)]
mod scanline_parallel_kernel_tests;
pub mod sketch_gradient;
pub mod sketch_layer_gaussian;
mod sketch_masks;
pub mod sketch_progressive_blur;
mod sketch_round;
pub mod sketch_shadow_optics;
pub(crate) use futureox_design_model::text_case;
mod world_support;
pub(crate) use futureox_design_color::image_color;
pub use futureox_design_geometry::handles;
pub mod image_rows;
pub use futureox_design_model::raster_import;
#[cfg(not(target_arch = "wasm32"))]
pub mod source_bitmap_pixels;
pub use futureox_design_color::image_mipmap;
pub use futureox_design_geometry::image_adjust;
pub mod inferred_layout;
pub mod interop;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
mod interop_resources;
pub mod sketch;
pub use futureox_design_geometry::sketch_data;
pub mod layout;
mod sketch_smart_layout;
pub use futureox_design_geometry::layout_grid;
pub mod material;
pub mod measurement;
pub mod mesh_gradient;
pub use futureox_design_foundation::math;
/// CPU/GPU memory accounting. Public for the native wgpu compositor
/// (`futureox-design-gpu`), which feeds the four-bucket GPU memory ledger at
/// its resource construction/destruction points.
pub use futureox_design_foundation::memory;
pub use futureox_design_runtime::{capacity, large_json};
pub mod fig_geometry;
mod mutation;
pub mod ops;
pub mod optics;
pub mod paint;
pub mod vector_geometry;
pub(crate) use futureox_design_color::image_plane;
pub use futureox_design_geometry::{path, pattern_fill};
#[cfg(not(target_arch = "wasm32"))]
pub mod navigation_image;
#[cfg(target_arch = "wasm32")]
mod navigation_image;
#[cfg(feature = "pdf-interop")]
pub mod pdf_export;
#[cfg(feature = "pdf-interop")]
pub mod pdf_import;
pub mod preparation;
#[cfg(not(target_arch = "wasm32"))]
pub mod prepare_bin;
pub mod preview;
pub use futureox_design_foundation::render_cancellation;
pub mod protocol;
pub mod prototype;
pub mod prototype_logic;
pub use futureox_design_geometry::raster_surface;
pub use futureox_design_raster::raster;
pub mod rational_filter;
pub mod render_instruction;
pub use futureox_design_runtime::render_telemetry;
pub mod renderer;
pub mod reviews;
pub(crate) use futureox_design_geometry::rounded;
pub use futureox_design_geometry::sampling;
pub mod fd_extensions;
pub mod scene;
#[cfg(not(target_arch = "wasm32"))]
pub mod scene_demand;
#[cfg(not(target_arch = "wasm32"))]
pub mod scene_store;
#[cfg(not(target_arch = "wasm32"))]
mod source_compile;
pub mod spatial;
mod spatial_curve;
mod spatial_depth;
mod spatial_material;
pub use futureox_design_geometry::{shortcuts, smart_guides};
pub mod snapshot;
pub use futureox_design_geometry::software_raster;
pub mod stroke;
pub mod text_path;
pub mod texture_capture;
pub use futureox_design_geometry::texture_capture_plan;
pub use futureox_design_noise as texture_noise;
pub mod texture_replay;
pub mod tile_level;
pub use futureox_design_geometry::tile_stack;
pub mod tiled_renderer;
mod vector_offset_edit;
pub mod vector_tools;
pub use futureox_design_geometry::zoom_in_preview;
pub use renderer::{Engine, LoadedDocumentSummary, RenderOptions, View};

/// Stateless authored-document admission. No renderer, font or history state is created.
pub fn validate_document_json(json: &str) -> Result<(), String> {
    capacity::check_document_bytes(json.len())?;
    let document: scene::Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
    document.validate()
}

const HIT_DEVICE_ERROR: f64 = 0.015625;

fn validate_hit_device(point: math::Point, matrix: math::Transform) -> Result<f64, String> {
    if !point.finite() || matrix.0.iter().any(|v| !v.is_finite() || v.abs() > 1e12) {
        return Err("Invalid device hit-test point or transform".into());
    }
    let scale = matrix.max_scale();
    if !scale.is_finite() || scale <= 0. {
        return Err("Invalid device hit-test scale".into());
    }
    Ok(scale)
}

fn near_contours(point: math::Point, contours: &[path::Contour], distance: f64) -> bool {
    contours.iter().any(|c| {
        let count = if c.closed {
            c.points.len()
        } else {
            c.points.len().saturating_sub(1)
        };
        (0..count).any(|i| {
            let a = c.points[i];
            let b = c.points[(i + 1) % c.points.len()];
            let d = b - a;
            let length = d.dot(d);
            let t = if length > 0. {
                ((point - a).dot(d) / length).clamp(0., 1.)
            } else {
                0.
            };
            (point - a.lerp(b, t)).length() <= distance
        })
    })
}

/// Geometric fill containment for ancestor clip/shape-mask constraints. Unlike
/// object selection this respects rounded frame paths, ignores paint visibility,
/// and never adds the pointer halo. This is not composited mask-alpha sampling.
pub fn hit_test_fill_device(
    node: &scene::Node,
    point: math::Point,
    matrix: math::Transform,
) -> Result<bool, String> {
    validate_hit_device(point, matrix)?;
    if matches!(
        node.kind.as_str(),
        "slice" | "frame" | "section" | "rectangle"
    ) && node.width.is_finite()
        && node.height.is_finite()
        && node.width > 0.
        && node.height > 0.
        && node.path_offset == 0.
        && node.derived_path.is_none()
        && node.network.is_none()
        && node.vector_geometry.is_none()
        && node.vector_brush.is_none()
        && node.radii.iter().all(|radius| *radius == 0.)
        && node.smoothing == 0.
    {
        return Ok(box_hit_device(node.width, node.height, point, matrix));
    }
    let (fill, _) = node.paths()?;
    // Offscreen masks still constrain children, but need not exhaust curve
    // subdivision merely to reject a distant pointer. Keep bounds in f64:
    // render control rectangles clamp to an integer viewport range.
    let Some(bounds) = bounds::path_bounds(&fill, matrix) else {
        return Ok(false);
    };
    let right = bounds.x + bounds.width;
    let bottom = bounds.y + bounds.height;
    let magnitude = bounds
        .x
        .abs()
        .max(bounds.y.abs())
        .max(right.abs())
        .max(bottom.abs());
    let margin = HIT_DEVICE_ERROR + magnitude * f64::EPSILON * 16.;
    if point.x < bounds.x - margin
        || point.x > right + margin
        || point.y < bounds.y - margin
        || point.y > bottom + margin
    {
        return Ok(false);
    }
    let contours = fill.flatten_for_point(matrix, HIT_DEVICE_ERROR, point)?;
    let winding = path::winding(point, &contours);
    let inside = if node.fill_even_odd() {
        winding.abs() % 2 != 0
    } else {
        winding != 0
    };
    // Keep inclusive exact edges (not a pointer halo), including a rectangular
    // clip's bottom/right edges formerly tested by <= in the frontend.
    Ok(inside || near_contours(point, &contours, 1e-9))
}

pub fn hit_test(node: &scene::Node, point: math::Point, tolerance: f64) -> Result<bool, String> {
    if !point.finite() || !tolerance.is_finite() || !(0. ..=1000.).contains(&tolerance) {
        return Err("Invalid hit-test point".into());
    }
    if ["slice", "frame", "section", "text"].contains(&node.kind.as_str()) {
        return Ok(point.x >= 0.
            && point.y >= 0.
            && point.x <= node.width
            && point.y <= node.height);
    }
    node.validate_strokes()?;
    let (fill, stroke) = node.paths()?;
    let fill = fill.flatten(math::Transform::default(), 0.02)?;
    let winding = path::winding(point, &fill);
    let inside = if node.fill_even_odd() {
        winding.abs() % 2 != 0
    } else {
        winding != 0
    };
    if inside && node.fills.iter().any(|p| p.visible) {
        return Ok(true);
    }
    let lines = stroke.flatten(math::Transform::default(), 0.02)?;
    for s in node
        .strokes
        .iter()
        .filter(|s| individual_stroke::stroke_has_ink(node, s))
    {
        if let Some(outline) = individual_stroke::expand_node_stroke(node, s, 0.02, tolerance)? {
            if path::winding(point, &outline) != 0 {
                return Ok(true);
            }
            continue;
        }
        if node.clips_separate_stroke_to_fill() && !fill.is_empty() && s.align != "center" {
            if if s.align == "inside" { inside } else { !inside } {
                let outline = stroke::expand_clipped_to_fill(&lines, s, 0.02, tolerance)?;
                if path::winding(point, &outline) != 0 {
                    return Ok(true);
                }
            }
            continue;
        }
        if s.align == "center" || fill.is_empty() {
            let outline = stroke::expand(&lines, s, 0.02, tolerance)?;
            if path::winding(point, &outline) != 0 {
                return Ok(true);
            }
            continue;
        }
        let (closed_lines, open_lines): (Vec<_>, Vec<_>) =
            lines.iter().cloned().partition(|c| c.closed);
        if !open_lines.is_empty() {
            let open_outline = stroke::expand(&open_lines, s, 0.02, tolerance)?;
            if path::winding(point, &open_outline) != 0 {
                return Ok(true);
            }
        }
        if !closed_lines.is_empty() && if s.align == "inside" { inside } else { !inside } {
            let closed_outline = stroke::expand(&closed_lines, s, 0.02, tolerance)?;
            if path::winding(point, &closed_outline) != 0 {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Axis-aligned box hit test without allocating a temporary rounded-path
/// rectangle and flattened contour list. The four transformed corners are
/// evaluated with the same winding and 1e-9 edge tolerance as
/// `Path::rectangle(..., [0; 4], 0).flatten(matrix, ERROR)`.
#[inline]
fn box_hit_device(width: f64, height: f64, point: math::Point, matrix: math::Transform) -> bool {
    let points = [
        matrix.point(math::Point::new(0., 0.)),
        matrix.point(math::Point::new(width, 0.)),
        matrix.point(math::Point::new(width, height)),
        matrix.point(math::Point::new(0., height)),
    ];
    // `flatten_impl` drops the final duplicate when Close meets the first point.
    let mut count = points.len();
    if (points[points.len() - 1] - points[0]).length() < 1e-12 {
        count -= 1;
    }
    let mut winding = 0i32;
    for i in 0..count {
        let a = points[i];
        let b = points[(i + 1) % count];
        let cross = (b - a).cross(point - a);
        if a.y <= point.y && b.y > point.y && cross > 0. {
            winding += 1;
        } else if a.y > point.y && b.y <= point.y && cross < 0. {
            winding -= 1;
        }
    }
    if winding != 0 {
        return true;
    }
    for i in 0..count {
        let a = points[i];
        let b = points[(i + 1) % count];
        let d = b - a;
        let length = d.dot(d);
        let t = if length > 0. {
            ((point - a).dot(d) / length).clamp(0., 1.)
        } else {
            0.
        };
        if (point - a.lerp(b, t)).length() <= 1e-9 {
            return true;
        }
    }
    false
}

/// Hit testing in CSS/device space keeps curve error and the pointer halo
/// independent of zoom, nonuniform scale, reflection and shear. The caller may
/// rebase the transform around the pointer to avoid large camera cancellation.
pub fn hit_test_device(
    node: &scene::Node,
    point: math::Point,
    matrix: math::Transform,
    tolerance: f64,
) -> Result<bool, String> {
    if !tolerance.is_finite() || !(0. ..=1000.).contains(&tolerance) {
        return Err("Invalid device hit-test point or transform".into());
    }
    let scale = validate_hit_device(point, matrix)?;
    const ERROR: f64 = HIT_DEVICE_ERROR;
    if ["slice", "frame", "section", "text"].contains(&node.kind.as_str()) {
        return Ok(box_hit_device(node.width, node.height, point, matrix));
    }
    node.validate_strokes()?;
    let (fill_path, stroke_path) = node.paths()?;
    let fill = fill_path.flatten_for_point(matrix, ERROR, point)?;
    let winding = path::winding(point, &fill);
    let inside = if node.fill_even_odd() {
        winding.abs() % 2 != 0
    } else {
        winding != 0
    };
    if inside && node.fills.iter().any(|p| p.visible) {
        return Ok(true);
    }
    if !individual_stroke::node_has_visible_stroke(node) {
        return Ok(false);
    }
    let local_error = (ERROR / scale).min(1.);
    let lines = stroke_path.flatten(math::Transform::default(), local_error)?;
    for stroke in node
        .strokes
        .iter()
        .filter(|s| individual_stroke::stroke_has_ink(node, s))
    {
        if let Some(mut outline) =
            individual_stroke::expand_node_stroke(node, stroke, local_error, 0.)?
        {
            for contour in &mut outline {
                for p in &mut contour.points {
                    *p = matrix.point(*p);
                }
            }
            if path::winding(point, &outline) != 0
                || (tolerance > 0. && near_contours(point, &outline, tolerance))
            {
                return Ok(true);
            }
            continue;
        }
        if node.clips_separate_stroke_to_fill() && !fill.is_empty() && stroke.align != "center" {
            if if stroke.align == "inside" {
                inside
            } else {
                !inside
            } {
                let mut outline = stroke::expand_clipped_to_fill(&lines, stroke, local_error, 0.)?;
                for contour in &mut outline {
                    for p in &mut contour.points {
                        *p = matrix.point(*p);
                    }
                }
                if path::winding(point, &outline) != 0
                    || (tolerance > 0. && near_contours(point, &outline, tolerance))
                {
                    return Ok(true);
                }
            }
            continue;
        }
        if stroke.align == "center" || fill.is_empty() {
            let mut outline = stroke::expand(&lines, stroke, local_error, 0.)?;
            for contour in &mut outline {
                for p in &mut contour.points {
                    *p = matrix.point(*p);
                }
            }
            if path::winding(point, &outline) != 0
                || (tolerance > 0. && near_contours(point, &outline, tolerance))
            {
                return Ok(true);
            }
            continue;
        }
        let (closed_lines, open_lines): (Vec<_>, Vec<_>) =
            lines.iter().cloned().partition(|c| c.closed);
        if !open_lines.is_empty() {
            let mut open_outline = stroke::expand(&open_lines, stroke, local_error, 0.)?;
            for contour in &mut open_outline {
                for p in &mut contour.points {
                    *p = matrix.point(*p);
                }
            }
            if path::winding(point, &open_outline) != 0
                || (tolerance > 0. && near_contours(point, &open_outline, tolerance))
            {
                return Ok(true);
            }
        }
        if !closed_lines.is_empty()
            && if stroke.align == "inside" {
                inside
            } else {
                !inside
            }
        {
            let mut closed_outline = stroke::expand(&closed_lines, stroke, local_error, 0.)?;
            for contour in &mut closed_outline {
                for p in &mut contour.points {
                    *p = matrix.point(*p);
                }
            }
            if path::winding(point, &closed_outline) != 0
                || (tolerance > 0. && near_contours(point, &closed_outline, tolerance))
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Zero-JSON resident hit-test against a node already loaded inside `engine`,
/// handling curved `text_path` outlines as well as standard primitives/vectors.
pub fn hit_test_resident_device(
    engine: &Engine,
    node_id: &str,
    point: math::Point,
    matrix: math::Transform,
    tolerance: f64,
) -> Result<bool, String> {
    let doc = engine
        .doc
        .as_deref()
        .or(engine.source_doc.as_deref())
        .ok_or_else(|| "Load document before resident hit-test".to_string())?;
    let node = doc
        .nodes
        .get(node_id)
        .ok_or_else(|| "Unknown node id for resident hit-test".to_string())?;
    if node.text_path.is_some() {
        validate_hit_device(point, matrix)?;
        if !tolerance.is_finite() || !(0. ..=1000.).contains(&tolerance) {
            return Err("Invalid text hit tolerance".into());
        }
        let path = engine.fonts.node_path_shared(node)?;
        let cs = path.flatten_for_point(matrix, HIT_DEVICE_ERROR, point)?;
        return Ok(path::winding(point, &cs) != 0 || near_contours(point, &cs, tolerance));
    }
    hit_test_device(node, point, matrix, tolerance)
}

/// Incremental UTF-8 byte-range splice on a resident `"text"` node, shifting
/// UTF-16 `text_runs` offsets atomically and applying a single-node patch
/// without re-uploading the full document JSON across the WASM boundary.
pub fn patch_text_node_utf8(
    engine: &mut Engine,
    node_id: &str,
    start_byte: usize,
    end_byte: usize,
    inserted: &str,
) -> Result<crate::dirty_region::PatchDamage, String> {
    let source = engine
        .source_doc
        .as_deref()
        .ok_or_else(|| "Load document before text patch".to_string())?;
    let mut node = source
        .nodes
        .get(node_id)
        .ok_or_else(|| "Unknown text node id".to_string())?
        .clone();
    if node.kind != "text" {
        return Err("Target node is not a text node".into());
    }
    if start_byte > end_byte
        || end_byte > node.text.len()
        || !node.text.is_char_boundary(start_byte)
        || !node.text.is_char_boundary(end_byte)
    {
        return Err("Invalid UTF-8 byte range for text patch".into());
    }
    if !node.text_runs.is_empty() {
        let old_u16_start = node.text[..start_byte].encode_utf16().count();
        let old_u16_removed = node.text[start_byte..end_byte].encode_utf16().count();
        let old_u16_end = old_u16_start + old_u16_removed;
        let ins_u16 = inserted.encode_utf16().count();
        let mut adjusted = crate::scene::ColdNodeVec::new();
        let run_count = node.text_runs.len();
        for (idx, mut run) in node.text_runs.into_iter().enumerate() {
            if run.end < old_u16_start {
                adjusted.push(run);
            } else if run.end == old_u16_start {
                if old_u16_removed == 0 && (idx + 1 == run_count || run.start < run.end) {
                    run.end += ins_u16;
                }
                if run.start < run.end {
                    adjusted.push(run);
                }
            } else if run.start >= old_u16_end {
                run.start = run.start - old_u16_removed + ins_u16;
                run.end = run.end - old_u16_removed + ins_u16;
                if run.start < run.end {
                    adjusted.push(run);
                }
            } else {
                let new_start = run.start.min(old_u16_start);
                let tail_kept = run.end.saturating_sub(old_u16_end);
                let new_end = old_u16_start + ins_u16 + tail_kept;
                if new_start < new_end {
                    run.start = new_start;
                    run.end = new_end;
                    adjusted.push(run);
                }
            }
        }
        node.text_runs = adjusted;
    }
    node.text.replace_range(start_byte..end_byte, inserted);
    node.derived_path = None;
    crate::text_model::validate_node(&node)?;
    let mut patch = editing::DocumentPatch::default();
    patch.nodes.insert(node_id.to_owned(), Some(node));
    engine.apply_document_patch_with_damage(&patch)
}

/// Zero-JSON batch interaction pose update consuming newline-delimited node IDs
/// and a flat `[a, b, c, d, tx, ty, ...]` `f64` matrix slice.
pub fn apply_interaction_transforms_slice(
    engine: &mut Engine,
    node_ids_newline: &str,
    matrices: &[f64],
) -> Result<bool, String> {
    if matrices.len() % 6 != 0 {
        return Err("Interaction matrix buffer length must be a multiple of 6".into());
    }
    let count = matrices.len() / 6;
    if count > 4096 {
        return Err("Interaction transforms exceed budget".into());
    }
    let ids: Vec<&str> = if node_ids_newline.is_empty() {
        Vec::new()
    } else {
        node_ids_newline.split('\n').collect()
    };
    if ids.len() != count {
        return Err("Interaction node id count does not match matrix count".into());
    }
    let mut map = std::collections::BTreeMap::new();
    for (idx, id) in ids.into_iter().enumerate() {
        if id.is_empty() || id.len() > 256 {
            return Err("Invalid interaction node id".into());
        }
        let base = idx * 6;
        let m = [
            matrices[base],
            matrices[base + 1],
            matrices[base + 2],
            matrices[base + 3],
            matrices[base + 4],
            matrices[base + 5],
        ];
        if m.iter().any(|v| !v.is_finite()) {
            return Err("Non-finite interaction transform value".into());
        }
        map.insert(id.to_owned(), math::Transform(m));
    }
    engine.apply_interaction_transforms(&map)
}

/// Build a Two-Level Morton Z-Order `TwoLevelLbvh` (`NodeId(u32)` interned IDs +
/// 64-byte-aligned `SceneHotSoA` columns + SIMD leaf culling) for `page_id`
/// using certified conservative `WorldSupport` optical bounds.
fn build_page_two_level_lbvh_from_document(
    doc: &crate::scene::Document,
    page_id: &str,
    fonts: &crate::font::Fonts,
) -> Result<scene_hot_soa::TwoLevelLbvh, String> {
    use scene_hot_soa::{
        ArtboardClusterBlas, FlatLbvh, HotNodeInput, NodeId, NodeInterner, SceneHotSoA,
        TwoLevelLbvh, node_hot_flags,
    };

    let page = doc
        .pages
        .iter()
        .find(|p| p.id == page_id)
        .ok_or_else(|| "Unknown page id for spatial index".to_string())?;
    let support = world_support::WorldSupport::build(doc, &page.children, fonts, 64 * 1024 * 1024)?;

    let mut interner = NodeInterner::with_capacity(doc.nodes.len().min(65536));
    let mut clusters = Vec::with_capacity(page.children.len());
    let mut painter_rank = 0_u32;

    for root_raw in &page.children {
        crate::render_cancellation::checkpoint()?;
        let Some(root_node) = doc.nodes.get(root_raw) else {
            continue;
        };
        let root_id = interner.intern(root_raw)?;
        let mut soa = SceneHotSoA::with_capacity(root_node.render_children().len() + 1);
        let mut env = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        let mut has_unknown = false;
        let mut has_finite = false;

        // Pre-order painter walk over this top-level root cluster.
        let mut stack: Vec<(&str, NodeId, NodeId, math::Transform)> = vec![(
            root_raw.as_str(),
            NodeId::NONE,
            NodeId::NONE,
            math::Transform::default(),
        )];
        while let Some((raw_id, parent_id, next_sib, parent_m)) = stack.pop() {
            let Some(n) = doc.nodes.get(raw_id) else {
                continue;
            };
            let nid = interner.intern(raw_id)?;
            let world_m = parent_m.concat(n.transform);
            let children = n.render_children();
            let mut child_ids = Vec::with_capacity(children.len());
            for c in children {
                child_ids.push(interner.intern(c)?);
            }
            let first_child = child_ids.first().copied().unwrap_or(NodeId::NONE);

            let mut flags = 0_u32;
            if n.visible {
                flags |= node_hot_flags::VISIBLE;
            }
            if n.clip {
                flags |= node_hot_flags::CLIP;
            }
            if n.mask {
                flags |= node_hot_flags::MASK;
            }
            if n.effects.iter().any(|e| e.visible) {
                flags |= node_hot_flags::HAS_EFFECTS;
            }

            let world_bounds = if !n.visible {
                Some([0.0, 0.0, 0.0, 0.0])
            } else {
                match support
                    .as_ref()
                    .and_then(|ws| ws.paint_bounds(raw_id, math::Transform::default()))
                {
                    Some(Some(b)) => {
                        has_finite = true;
                        env[0] = env[0].min(b[0]);
                        env[1] = env[1].min(b[1]);
                        env[2] = env[2].max(b[2]);
                        env[3] = env[3].max(b[3]);
                        Some(b)
                    }
                    Some(None) => {
                        // Certified empty container/subtree: mark non-emitting for leaf queries.
                        flags &= !node_hot_flags::VISIBLE;
                        Some([0.0, 0.0, 0.0, 0.0])
                    }
                    None => {
                        has_unknown = true;
                        None
                    }
                }
            };

            let rank = painter_rank;
            painter_rank = painter_rank.saturating_add(1);
            soa.push(HotNodeInput {
                id: nid,
                parent: parent_id,
                first_child,
                next_sibling: next_sib,
                painter_rank: rank,
                flags_kind: flags,
                optical_halo: 0.0,
                world_bounds,
                world_affine: world_m.0,
            });

            if n.visible {
                for idx in (0..children.len()).rev() {
                    let sib = child_ids.get(idx + 1).copied().unwrap_or(NodeId::NONE);
                    stack.push((children[idx].as_str(), nid, sib, world_m));
                }
            }
        }

        let blas = FlatLbvh::build(&soa);
        clusters.push(ArtboardClusterBlas {
            root_id,
            translation: [0.0, 0.0],
            local_envelope: (!has_unknown && has_finite).then_some(env),
            soa,
            blas,
        });
    }

    Ok(TwoLevelLbvh::new(interner, clusters))
}

pub fn build_page_two_level_lbvh(
    engine: &mut Engine,
    page_id: &str,
) -> Result<scene_hot_soa::TwoLevelLbvh, String> {
    if engine.page_projection_scope_allowed() && !engine.source_has_page(page_id) {
        return Err("Unknown page id for spatial index".into());
    }
    if engine.ensure_page_projection(page_id)? {
        let projection = engine
            .projected_engine()
            .ok_or_else(|| "Load document before building spatial index".to_string())?;
        let doc = projection
            .doc
            .as_deref()
            .ok_or_else(|| "Load document before building spatial index".to_string())?;
        return build_page_two_level_lbvh_from_document(doc, page_id, &projection.fonts);
    }
    engine.resolve_layout()?;
    let doc = engine
        .doc
        .as_deref()
        .ok_or_else(|| "Load document before building spatial index".to_string())?;
    build_page_two_level_lbvh_from_document(doc, page_id, &engine.fonts)
}

/// Query painter-ordered node IDs intersecting world rectangle `[min_x, min_y, max_x, max_y]`
/// via the Two-Level Morton `SceneHotSoA` LBVH.
pub fn query_page_viewport_nodes(
    engine: &mut Engine,
    page_id: &str,
    world_rect: [f64; 4],
) -> Result<Vec<String>, String> {
    if world_rect.iter().any(|v| !v.is_finite())
        || world_rect[0] > world_rect[2]
        || world_rect[1] > world_rect[3]
    {
        return Err("Invalid spatial query rectangle".into());
    }
    let lbvh = build_page_two_level_lbvh(engine, page_id)?;
    let hits = lbvh.query_painter_ordered(world_rect);
    Ok(hits
        .into_iter()
        .filter_map(|id| lbvh.interner.resolve(id).map(str::to_owned))
        .collect())
}

pub fn geometry(json: &str) -> Result<String, String> {
    #[derive(serde::Deserialize)]
    struct OperationPeek<'a> {
        #[serde(default)]
        operation: std::borrow::Cow<'a, str>,
    }
    if serde_json::from_str::<OperationPeek<'_>>(json)
        .is_ok_and(|peek| peek.operation == "shape-builder")
    {
        return shape_builder::json(json);
    }
    use math::{Point, Transform};
    use path::Contour;
    #[derive(serde::Deserialize)]
    struct Request {
        operation: String,
        nodes: Vec<scene::Node>,
    }
    let request: Request = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if request.nodes.is_empty() || request.nodes.len() > 64 {
        return Err("Select 1–64 nodes".into());
    }
    let mut inputs = Vec::new();
    for n in &request.nodes {
        n.validate_strokes()?;
        let (fill, _) = n.paths()?;
        let contours = fill.flatten(n.transform, 0.01)?;
        inputs.push(if !n.fill_even_odd() {
            boolean::boolean_with_rules(&[contours], boolean::Operation::Union, &[false])?
        } else {
            contours
        });
    }
    let results: Vec<Vec<Contour>> = if request.operation == "outline" {
        let mut results = Vec::new();
        for n in &request.nodes {
            let (fill, stroke) = n.paths()?;
            let fill = fill.flatten(Transform::default(), 0.01)?;
            let paths = stroke.flatten(Transform::default(), 0.01)?;
            for s in n
                .strokes
                .iter()
                .filter(|s| individual_stroke::stroke_has_ink(n, s))
            {
                let mut result =
                    if let Some(band) = individual_stroke::expand_node_stroke(n, s, 0.01, 0.)? {
                        boolean::boolean_with_rules(&[band], boolean::Operation::Union, &[false])?
                    } else if n.clips_separate_stroke_to_fill()
                        && !fill.is_empty()
                        && s.align != "center"
                    {
                        let outlines = stroke::expand_clipped_to_fill(&paths, s, 0.01, 0.)?;
                        let unioned = boolean::boolean(
                            &outlines.iter().map(|c| vec![c.clone()]).collect::<Vec<_>>(),
                            boolean::Operation::Union,
                        )?;
                        boolean::boolean_with_rules(
                            &[unioned, fill.clone()],
                            if s.align == "inside" {
                                boolean::Operation::Intersect
                            } else {
                                boolean::Operation::Subtract
                            },
                            &[false, n.fill_even_odd()],
                        )?
                    } else if s.align == "center" || fill.is_empty() {
                        let outlines = stroke::expand(&paths, s, 0.01, 0.)?;
                        // Each primitive has positive winding: normalize their union before classifying holes.
                        boolean::boolean(
                            &outlines.iter().map(|c| vec![c.clone()]).collect::<Vec<_>>(),
                            boolean::Operation::Union,
                        )?
                    } else {
                        let (closed_paths, open_paths): (Vec<_>, Vec<_>) =
                            paths.iter().cloned().partition(|c| c.closed);
                        let closed_result = if closed_paths.is_empty() {
                            Vec::new()
                        } else {
                            let outlines = stroke::expand(&closed_paths, s, 0.01, 0.)?;
                            let unioned = boolean::boolean(
                                &outlines.iter().map(|c| vec![c.clone()]).collect::<Vec<_>>(),
                                boolean::Operation::Union,
                            )?;
                            boolean::boolean_with_rules(
                                &[unioned, fill.clone()],
                                if s.align == "inside" {
                                    boolean::Operation::Intersect
                                } else {
                                    boolean::Operation::Subtract
                                },
                                &[false, n.fill_even_odd()],
                            )?
                        };
                        let open_result = if open_paths.is_empty() {
                            Vec::new()
                        } else {
                            let outlines = stroke::expand(&open_paths, s, 0.01, 0.)?;
                            boolean::boolean(
                                &outlines.iter().map(|c| vec![c.clone()]).collect::<Vec<_>>(),
                                boolean::Operation::Union,
                            )?
                        };
                        match (closed_result.is_empty(), open_result.is_empty()) {
                            (true, _) => open_result,
                            (_, true) => closed_result,
                            (false, false) => boolean::boolean(
                                &[closed_result, open_result],
                                boolean::Operation::Union,
                            )?,
                        }
                    };
                for c in &mut result {
                    for p in &mut c.points {
                        *p = n.transform.point(*p);
                    }
                }
                results.push(result);
            }
        }
        results
    } else if request.operation == "divide" {
        if inputs.len() > 16 {
            return Err("Shape builder supports up to 16 inputs per operation".into());
        }
        let mut regions: Vec<Vec<Contour>> = Vec::new();
        let mut previous = Vec::new();
        for input in inputs {
            let mut next = Vec::new();
            for region in regions {
                for op in [boolean::Operation::Intersect, boolean::Operation::Subtract] {
                    let result = boolean::boolean(&[region.clone(), input.clone()], op)?;
                    if !result.is_empty() {
                        next.push(result);
                    }
                }
            }
            let extra = if previous.is_empty() {
                input.clone()
            } else {
                let mut args = vec![input.clone()];
                args.extend(previous.iter().cloned());
                boolean::boolean(&args, boolean::Operation::Subtract)?
            };
            if !extra.is_empty() {
                next.push(extra);
            }
            previous.push(input);
            regions = next;
        }
        regions
    } else {
        let op: boolean::Operation =
            serde_json::from_value(serde_json::Value::String(request.operation))
                .map_err(|_| "Unknown geometry operation")?;
        vec![boolean::boolean(&inputs, op)?]
    };
    let output: Vec<Vec<Vec<Point>>> = results
        .into_iter()
        .map(|cs| cs.into_iter().map(|c| c.points).collect())
        .collect();
    serde_json::to_string(&output).map_err(|e| e.to_string())
}

pub fn stroke_geometry(json: &str) -> Result<String, String> {
    let n: scene::Node = serde_json::from_str(json).map_err(|e| e.to_string())?;
    n.validate_strokes()?;
    let path = n.stroke_profile_path()?;
    let cs = path.flatten(math::Transform::default(), 0.01)?;
    let result = n
        .strokes
        .iter()
        .map(|s| {
            let expanded = match individual_stroke::expand_node_stroke(&n, s, 0.01, 0.)? {
                Some(band) => band,
                None => stroke::expand(&cs, s, 0.01, 0.)?,
            };
            Ok(expanded.into_iter().map(|c| c.points).collect::<Vec<_>>())
        })
        .collect::<Result<Vec<_>, String>>()?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use js_sys::{Array, Uint8Array};
    use wasm_bindgen::JsCast;
    use wasm_bindgen::prelude::*;

    /// Undo the optional native IPC encoding before interpreting any FGSC
    /// fields. The expanded pose retains the existing 32 MiB capture limit.
    #[wasm_bindgen]
    pub fn unpack_native_pose_packet(
        bytes: &[u8],
        size: usize,
        split: Option<usize>,
    ) -> Result<Vec<u8>, JsValue> {
        if !(262_144..=33_554_432).contains(&size) || bytes.len() >= size {
            return Err(JsValue::from_str("Invalid native pose packet size"));
        }
        if split.is_some_and(|at| at == 0 || at >= bytes.len()) {
            return Err(JsValue::from_str("Invalid native pose block boundary"));
        }
        let mut packet = vec![0; size];
        let decode = |block: &[u8], output: &mut [u8]| -> Result<(), JsValue> {
            let written = lz4_flex::block::decompress_into(block, output)
                .map_err(|_| JsValue::from_str("Invalid packed native pose packet"))?;
            if written != output.len() {
                return Err(JsValue::from_str("Packed native pose length changed"));
            }
            Ok(())
        };
        if let Some(at) = split {
            let (first, second) = packet.split_at_mut(size / 2);
            decode(&bytes[..at], first)?;
            decode(&bytes[at..], second)?;
        } else {
            decode(bytes, &mut packet)?;
        }
        Ok(packet)
    }

    /// Trusted bootstrap only. No document field or operation argument routes here.
    #[wasm_bindgen]
    pub fn color_fully_opaque(color: &str, opacity: f64) -> bool {
        rotation_preview::color_fully_opaque(color, opacity)
    }
    #[wasm_bindgen]
    pub fn screenshot_rotation_supplies(
        source_x: f64,
        source_y: f64,
        source_w: f64,
        source_h: f64,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        center_x: f64,
        center_y: f64,
        degrees: f64,
        view_x: f64,
        view_y: f64,
        view_w: f64,
        view_h: f64,
    ) -> bool {
        rotation_preview::screenshot_rotation_supplies(
            (source_x, source_y, source_w, source_h),
            (crop_x, crop_y, crop_w, crop_h),
            (center_x, center_y),
            degrees,
            (view_x, view_y, view_w, view_h),
        )
    }
    #[wasm_bindgen]
    pub fn rotation_screenshot_admitted(
        color: &str,
        opacity: f64,
        source_x: f64,
        source_y: f64,
        source_w: f64,
        source_h: f64,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        center_x: f64,
        center_y: f64,
        degrees: f64,
        view_x: f64,
        view_y: f64,
        view_w: f64,
        view_h: f64,
    ) -> bool {
        rotation_preview::rotation_screenshot_admitted(
            color,
            opacity,
            (source_x, source_y, source_w, source_h),
            (crop_x, crop_y, crop_w, crop_h),
            (center_x, center_y),
            degrees,
            (view_x, view_y, view_w, view_h),
        )
    }
    #[wasm_bindgen]
    pub fn rotation_source_preview_allowed(
        color: &str,
        opacity: f64,
        image: bool,
        backdrop: bool,
        effects: bool,
        strokes: bool,
        source_x: f64,
        source_y: f64,
        source_w: f64,
        source_h: f64,
        center_x: f64,
        center_y: f64,
        degrees: f64,
        others: &[f64],
    ) -> bool {
        if others.len() % 4 != 0 {
            return false;
        }
        rotation_preview::rotation_source_preview_allowed_iter(
            color,
            opacity,
            image,
            backdrop,
            effects,
            strokes,
            (source_x, source_y, source_w, source_h),
            (center_x, center_y),
            degrees,
            others.chunks_exact(4).map(|c| (c[0], c[1], c[2], c[3])),
        )
    }
    #[wasm_bindgen]
    pub fn configure_document_capacity(memory_bytes: f64) -> Result<(), JsValue> {
        if !memory_bytes.is_finite()
            || memory_bytes.fract() != 0.
            || memory_bytes < 16.
            || memory_bytes > capacity::WASM_ADDRESS_BYTES as f64
        {
            return Err(JsValue::from_str("Invalid trusted document memory budget"));
        }
        capacity::configure(memory_bytes as u64).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn document_capacity_bytes() -> f64 {
        capacity::document_byte_limit() as f64
    }
    /// FIG progressive background blur, shared with the editor importer.
    /// Non-finite width or height means the layer box is absent.
    #[wasm_bindgen]
    pub fn fig_progressive_background_json(
        effect_json: &str,
        width: f64,
        height: f64,
        kind: &str,
    ) -> Result<String, JsValue> {
        let effect: serde_json::Value =
            serde_json::from_str(effect_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let size = (width.is_finite() && height.is_finite()).then_some([width, height]);
        serde_json::to_string(&fig::progressive_background_import(&effect, size, kind))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
    /// Native FIG scene3d / transform3d fields, shared with the editor importer.
    #[wasm_bindgen]
    pub fn fig_spatial_json(query: &str) -> Result<String, JsValue> {
        if query.len() > 262_144 {
            return Err(JsValue::from_str("FIG 3D record is too large"));
        }
        let value: serde_json::Value =
            serde_json::from_str(query).map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&fig::fig_spatial_from_json(&value))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
    /// Shared admission for a singular FIG container. `null` keeps the source matrix.
    #[wasm_bindgen]
    pub fn fig_singular_container_json(query: &str) -> Result<String, JsValue> {
        if query.len() > 2_000_000 {
            return Err(JsValue::from_str(
                "FIG singular container query is too large",
            ));
        }
        let request: fig::SingularRequest =
            serde_json::from_str(query).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let decision = fig::singular_container_decision(&request);
        serde_json::to_string(&decision).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn decode_fig_network_json(bytes: &[u8], sx: f64, sy: f64) -> Result<String, JsValue> {
        let decoded =
            fig_geometry::decode_network(bytes, sx, sy).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&decoded).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn decode_fig_network_stroke_json(
        bytes: &[u8],
        sx: f64,
        sy: f64,
    ) -> Result<String, JsValue> {
        let decoded = fig_geometry::decode_network_stroke(bytes, sx, sy)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&decoded).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn fig_stroke_caps_json() -> String {
        serde_json::to_string(fig::STROKE_CAPS).expect("static FIG stroke caps serialize")
    }
    #[wasm_bindgen]
    pub fn fig_mask_suffixes(flags: &[u8]) -> Result<Vec<u32>, JsValue> {
        fig_geometry::mask_suffixes(flags).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn decode_fig_rounded_network_json(
        bytes: &[u8],
        sx: f64,
        sy: f64,
        radius: f64,
        smoothing: f64,
        styles: &str,
    ) -> Result<String, JsValue> {
        let error = |e: String| JsValue::from_str(&e);
        let mut decoded = fig_geometry::decode_network(bytes, sx, sy).map_err(error)?;
        let styles: serde_json::Value =
            serde_json::from_str(styles).map_err(|e| error(e.to_string()))?;
        let applied =
            fig_geometry::round_network(&mut decoded, radius, smoothing, &styles).map_err(error)?;
        let mut result = serde_json::to_value(&decoded).map_err(|e| error(e.to_string()))?;
        result["cornersApplied"] = serde_json::Value::Bool(applied);
        serde_json::to_string(&result).map_err(|e| error(e.to_string()))
    }
    #[wasm_bindgen]
    pub fn edit_vector_corners_json(
        geometry: &str,
        radii: &[f64],
        smoothing: f64,
    ) -> Result<String, JsValue> {
        let error = |e: String| JsValue::from_str(&e);
        let geometry: vector_geometry::VectorGeometry =
            serde_json::from_str(geometry).map_err(|e| error(e.to_string()))?;
        let edited = geometry.edit_corners(radii, smoothing).map_err(error)?;
        serde_json::to_string(&edited).map_err(|e| error(e.to_string()))
    }
    #[wasm_bindgen]
    pub fn edit_vector_corners_per_point_json(
        geometry: &str,
        radii: &[f64],
        smoothings: &[f64],
    ) -> Result<String, JsValue> {
        let error = |e: String| JsValue::from_str(&e);
        let geometry: vector_geometry::VectorGeometry =
            serde_json::from_str(geometry).map_err(|e| error(e.to_string()))?;
        let edited = geometry
            .edit_corners_per_point(radii, smoothings)
            .map_err(error)?;
        serde_json::to_string(&edited).map_err(|e| error(e.to_string()))
    }
    #[wasm_bindgen]
    pub fn decode_fig_commands_json(bytes: &[u8]) -> Result<String, JsValue> {
        let path = fig_geometry::decode_commands(bytes).map_err(|e| JsValue::from_str(&e))?;
        let commands = vector_geometry::encode(&path).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&commands).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn decode_fig_fill_commands_json(bytes: &[u8]) -> Result<String, JsValue> {
        let path = fig_geometry::decode_fill_commands(bytes).map_err(|e| JsValue::from_str(&e))?;
        let commands = vector_geometry::encode(&path).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&commands).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn network_geometry_json(json: &str) -> Result<String, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let network: scene::Network =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if network.vertices.len() > 10000 || network.edges.len() > 20000 {
            return Err(JsValue::from_str(
                "Editable network exceeds its working allowance",
            ));
        }
        let (fill, stroke) = network.paths().map_err(|e| JsValue::from_str(&e))?;
        let geometry =
            vector_geometry::VectorGeometry::from_paths(&fill, &stroke, &network.fill_rule)
                .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&geometry).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn vector_geometry_network_json(json: &str) -> Result<String, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let geometry: vector_geometry::VectorGeometry =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let network = geometry.network(10000).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&network).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn vector_geometry_scale_json(json: &str, sx: f64, sy: f64) -> Result<String, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        if !sx.is_finite() || !sy.is_finite() || sx <= 0. || sy <= 0. {
            return Err(JsValue::from_str("Invalid geometry scale"));
        }
        let mut geometry: vector_geometry::VectorGeometry =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        geometry.validate().map_err(|e| JsValue::from_str(&e))?;
        geometry.scale(sx, sy);
        geometry.validate().map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&geometry).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    /// Share the exact native Sketch PNG header and color admission path
    /// with the editor before publishing imported document state.
    #[wasm_bindgen]
    pub fn validate_sketch_srgb_png(bytes: &[u8]) -> Result<(), JsValue> {
        let mime = scene::validate_embedded_image_bytes_with_limit(
            bytes,
            false,
            true,
            scene::embedded_image_uri_limit("data:image/png;base64,"),
        )
        .map_err(|e| JsValue::from_str(&e))?;
        if mime != "image/png" {
            return Err(JsValue::from_str("Expected a Sketch PNG"));
        }
        Ok(())
    }
    #[wasm_bindgen]
    pub fn validate_document_json(json: &str) -> Result<(), JsValue> {
        super::validate_document_json(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn spatial_projections_json(
        json: &str,
        allow_flat_pose: Option<bool>,
    ) -> Result<String, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let doc: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        doc.validate().map_err(|e| JsValue::from_str(&e))?;
        // Rust callers without resident fonts keep text on the deferred-text
        // path admitted by `Document::validate`; the renderer resolves the
        // same layers with its loaded font set.
        let projections =
            crate::spatial::projections_deferred_text(&doc).map_err(|e| JsValue::from_str(&e))?;
        // An immutable picking source can ask for the remaining wire bytes
        // instead of an empty map. Exclude transform-dependent validation:
        // projection, repeated/instanced geometry and animated transforms.
        // A local affine edit still has to pass the node transform contract.
        if allow_flat_pose == Some(true) && projections.is_empty() && doc.animations.is_empty() {
            let remaining = capacity::document_byte_limit().saturating_sub(json.len());
            if !crate::repeat::has_repeats(&doc) {
                return Ok(remaining.to_string());
            }
            // A negative byte allowance certifies a flat (zero-spatial)
            // document that contains repeats elsewhere: a pose edit disjoint
            // from every repeat subtree keeps repeat validation and empty
            // projections unchanged without re-serializing the full document.
            if remaining > 0 {
                return Ok(format!("-{remaining}"));
            }
        }
        serde_json::to_string(&projections).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn spatial_export_document_json(
        json: &str,
        selection_json: &str,
        refine_inset_stroke: Option<bool>,
    ) -> Result<String, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let mut doc: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let selection: Vec<String> =
            serde_json::from_str(selection_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if selection.len() > 1000 || selection.iter().any(|id| !doc.nodes.contains_key(id)) {
            return Err(JsValue::from_str("Invalid spatial export roots"));
        }
        doc.validate().map_err(|e| JsValue::from_str(&e))?;
        let outlines = crate::spatial::export_view(
            &mut doc,
            &selection,
            refine_inset_stroke.unwrap_or(false),
            None,
        )
        .map_err(|e| JsValue::from_str(&e))?;
        #[derive(serde::Serialize)]
        struct ExportView<'a> {
            document: &'a scene::Document,
            outlines: serde_json::Value,
        }
        let output = serde_json::to_string(&ExportView {
            document: &doc,
            outlines,
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
        capacity::check_document_bytes(output.len()).map_err(|e| JsValue::from_str(&e))?;
        Ok(output)
    }
    /// SVG consumes the same ordered draw plan as the raster backends. The
    /// input contains topology only, with no image, font, path or paint bytes.
    #[wasm_bindgen]
    pub fn sketch_mask_draw_plan(json: &str) -> Result<String, JsValue> {
        crate::capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let mut doc: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        // This entry point is callable with untrusted topology. Bound the tree
        // and reject cycles, repeated IDs and missing children before walking.
        doc.validate().map_err(|e| JsValue::from_str(&e))?;
        let mut ops = Vec::new();
        crate::sketch_masks::resolve_with(&mut doc, &mut |op| ops.push(serde_json::json!(op)))
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&ops).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn snap_pixel_json(json: &str) -> Result<String, JsValue> {
        let point = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let result = editing::snap_pixel(point).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    /// Zero-JSON binary `Float64Array` fast path for `snap_pixel_json`.
    #[wasm_bindgen]
    pub fn snap_pixel_f64(x: f64, y: f64) -> Result<Vec<f64>, JsValue> {
        let result =
            editing::snap_pixel(math::Point::new(x, y)).map_err(|e| JsValue::from_str(&e))?;
        Ok(vec![result.x, result.y])
    }
    #[wasm_bindgen]
    pub fn geometry_bounds_json(node: &str, matrix: &str) -> Result<String, JsValue> {
        let n: scene::Node =
            serde_json::from_str(node).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let m: math::Transform =
            serde_json::from_str(matrix).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if m.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
            return Err(JsValue::from_str("Invalid bounds transform"));
        }
        let (fill, stroke) = n.paths().map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&bounds::paths_bounds(&fill, &stroke, m))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn vector_translate_json(
        network: &str,
        ids: &str,
        x: f64,
        y: f64,
    ) -> Result<String, JsValue> {
        let network =
            serde_json::from_str(network).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let ids: Vec<String> =
            serde_json::from_str(ids).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let result = vector_tools::translate_vertices(network, &ids, math::Point::new(x, y))
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    #[wasm_bindgen]
    pub fn vector_fill_region_json(
        network: &str,
        x: f64,
        y: f64,
        filled: bool,
    ) -> Result<String, JsValue> {
        let network =
            serde_json::from_str(network).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let result = vector_tools::fill_region(network, math::Point::new(x, y), filled)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    #[wasm_bindgen]
    pub fn vector_tool_json(json: &str) -> Result<String, JsValue> {
        let request = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let result = vector_tools::apply(request).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    #[wasm_bindgen]
    pub fn vector_offset_edit_json(
        node: &str,
        amount: f64,
        square: bool,
    ) -> Result<String, JsValue> {
        crate::capacity::check_document_bytes(node.len()).map_err(|e| JsValue::from_str(&e))?;
        let node: scene::Node = serde_json::from_str(node)
            .map_err(|_| JsValue::from_str("Invalid offset source geometry"))?;
        let result = crate::vector_offset_edit::prepare(&node, amount, square)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result)
            .map_err(|_| JsValue::from_str("Invalid offset result geometry"))
    }
    #[wasm_bindgen]
    pub fn freehand_json(json: &str) -> Result<String, JsValue> {
        freehand::fit_json(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn freehand_packed(
        triples: &[f64],
        tolerance: f64,
        pressure_tolerance: f64,
    ) -> Result<Vec<f64>, JsValue> {
        freehand::fit_packed(triples, tolerance, pressure_tolerance)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn stroke_geometry_json(json: &str) -> Result<String, JsValue> {
        stroke_geometry(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn stroke_handles_json(json: &str, index: usize) -> Result<String, JsValue> {
        let n = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let result = stroke::handles(&n, index).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    #[wasm_bindgen]
    pub fn figma_unpremultiply_rgba8(bytes: &mut [u8]) -> Result<(), JsValue> {
        crate::figma_sampling::unpremultiply_rgba8_in_place(bytes).map_err(JsValue::from_str)
    }
    #[wasm_bindgen]
    pub fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, JsValue> {
        crate::export::encode_rgba(width, height, rgba).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn encode_float_rgba8(values: &[f32]) -> Result<Vec<u8>, JsValue> {
        if values.len() > 8_388_608 * 4
            || !values.len().is_multiple_of(4)
            || values.iter().any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("Invalid floating sRGB buffer"));
        }
        Ok(values
            .chunks_exact(4)
            .flat_map(|p| blend::Pixel([p[0], p[1], p[2], p[3]]).straight_rgba8())
            .collect())
    }
    #[wasm_bindgen]
    pub fn export_region_plan_json(bounds: &str, scale: f64) -> Result<String, JsValue> {
        let bounds =
            serde_json::from_str(bounds).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let plan = export::region_plan(bounds, scale).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&plan).map_err(|e| JsValue::from_str(&format!("{e}")))
    }
    #[wasm_bindgen]
    pub fn quantized_tent_kernel_rgba(radius: f64) -> Result<Vec<u8>, JsValue> {
        let weights = effects::quantized_tent_kernel(radius).map_err(|e| JsValue::from_str(&e))?;
        Ok(weights.into_iter().flat_map(u32::to_le_bytes).collect())
    }
    #[wasm_bindgen]
    pub fn rational_tent_kernel_rgba(radius: f64) -> Result<Vec<u8>, JsValue> {
        crate::rational_filter::RationalKernel::tent(radius)
            .map(|kernel| kernel.encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn rational_large_tent_kernel_rgba(radius: f64) -> Result<Vec<u8>, JsValue> {
        let bytes = crate::rational_filter::RationalKernel::large_tent(radius)
            .map(|kernel| kernel.encoded())
            .map_err(|e| JsValue::from_str(&e))?;
        if bytes.len() > 65536 {
            return Err(JsValue::from_str(
                "Large exact filter packet exceeds 64 KiB",
            ));
        }
        Ok(bytes)
    }
    #[wasm_bindgen]
    pub fn certified_tent_kernel_rgba(radius: f64) -> Result<Vec<u8>, JsValue> {
        crate::rational_filter::RationalKernel::tent(radius)
            .map(|kernel| kernel.certified_encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn certified_tent_prefix_plan(radius: f64, bytes: &[u8]) -> Result<Vec<u32>, JsValue> {
        if !radius.is_finite() || !(8. ..=512.).contains(&radius) {
            return Ok(Vec::new());
        }
        let kernel = crate::rational_filter::RationalKernel::tent(radius)
            .map_err(|e| JsValue::from_str(&e))?;
        let interior = radius.floor() as usize - 1;
        Ok(kernel
            .certified_prefix_plan(interior, bytes)
            .map(|bits| vec![bits, interior as u32, kernel.reach() as u32])
            .unwrap_or_default())
    }
    #[wasm_bindgen]
    pub fn certified_box_kernel_rgba(radius: u32) -> Result<Vec<u8>, JsValue> {
        crate::rational_filter::RationalKernel::uniform_box(radius)
            .map(|kernel| kernel.certified_encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn color_controls_uniforms(
        value: &str,
        managed: bool,
        encoded_p3: Option<bool>,
        sketch_glass: Option<bool>,
    ) -> Result<Vec<f32>, JsValue> {
        let controls: crate::color_controls::ColorControls =
            serde_json::from_str(value).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if !controls.validate() {
            return Err(JsValue::from_str("Invalid color controls"));
        }
        Ok(controls
            .backdrop_uniforms(
                managed,
                encoded_p3.unwrap_or(false),
                sketch_glass.unwrap_or(false),
            )
            .to_vec())
    }
    #[wasm_bindgen]
    pub fn color_controls_matrix(value: &str) -> Result<Vec<f32>, JsValue> {
        let controls: crate::color_controls::ColorControls =
            serde_json::from_str(value).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if !controls.validate() {
            return Err(JsValue::from_str("Invalid color controls"));
        }
        Ok(controls.matrix().to_vec())
    }
    #[wasm_bindgen]
    pub fn motion_blur_kernel(
        radius: f64,
        angle: f64,
        matrix: Vec<f64>,
    ) -> Result<Vec<f32>, JsValue> {
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Motion blur requires an affine transform"))?;
        crate::spatial_blur::MotionKernel::new(radius, angle, crate::math::Transform(matrix))
            .map(|k| k.encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn sketch_motion_blur_passes(
        radius: f64,
        angle: f64,
        matrix: Vec<f64>,
    ) -> Result<Vec<f32>, JsValue> {
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Motion blur requires an affine transform"))?;
        let plan =
            crate::spatial_blur::SketchMotion::new(radius, angle, crate::math::Transform(matrix))
                .map_err(|error| JsValue::from_str(&error))?;
        Ok(plan.uniforms().flatten().collect())
    }
    #[wasm_bindgen]
    pub fn motion_blur_cascade_passes(
        radius: f64,
        angle: f64,
        matrix: Vec<f64>,
    ) -> Result<Vec<f32>, JsValue> {
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Motion blur requires an affine transform"))?;
        let plan =
            crate::spatial_blur::CascadeMotion::new(radius, angle, crate::math::Transform(matrix))
                .map_err(|error| JsValue::from_str(&error))?;
        Ok(plan.uniforms().flatten().collect())
    }

    fn sketch_gaussian_plan(
        plan: &str,
    ) -> Result<crate::sketch_layer_gaussian::SketchLayerGaussian, JsValue> {
        serde_json::from_str::<crate::sketch_layer_gaussian::SketchLayerGaussian>(plan)
            .ok()
            .and_then(|plan| plan.validated())
            .ok_or_else(|| JsValue::from_str("Invalid Sketch Gaussian plan"))
    }

    #[wasm_bindgen]
    pub fn sketch_gaussian_parameters(
        plan: &str,
        width: u32,
        height: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let size = ((width, height) != (0, 0)).then_some([width, height]);
        sketch_gaussian_plan(plan)?
            .parameters(size)
            .map_err(|e| JsValue::from_str(&e))
    }

    #[wasm_bindgen]
    pub fn sketch_gaussian_regions(plan: &str, rect: &str) -> Result<Vec<i32>, JsValue> {
        let plan = sketch_gaussian_plan(plan)?;
        let target = serde_json::from_str::<crate::math::Rect>(rect)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        if target.checked_right().is_none() || target.checked_bottom().is_none() {
            return Err(JsValue::from_str("Invalid Sketch Gaussian target"));
        }
        let projection = plan.projection_bounds();
        Ok(plan
            .capture_origin()
            .into_iter()
            .chain(plan.capture_step())
            .chain(plan.translation_taps().into_iter().flatten())
            .chain([
                projection.x,
                projection.bottom(),
                projection.w as i32,
                projection.h as i32,
            ])
            .chain(plan.rotation_source_size().map(|v| v as i32))
            .chain(
                plan.gpu_bands(target)
                    .into_iter()
                    .flatten()
                    .flat_map(|r| [r.x, r.y, r.w as i32, r.h as i32]),
            )
            .collect())
    }
    #[wasm_bindgen]
    pub fn noise_fill_preset_json() -> Result<String, JsValue> {
        crate::noise_fill::preset()
            .and_then(|p| serde_json::to_string(&p).map_err(|e| e.to_string()))
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn zoom_blur_coordinates(
        value: &str,
        matrix: Vec<f64>,
        size: Vec<f64>,
        rect: &str,
        sketch: Option<bool>,
    ) -> Result<Vec<f32>, JsValue> {
        let p = serde_json::from_str(value)
            .map_err(|e| JsValue::from_str(&format!("Invalid zoom parameters: {e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid zoom transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid zoom size"))?;
        let rect = serde_json::from_str(rect)
            .map_err(|e| JsValue::from_str(&format!("Invalid zoom extent: {e}")))?;
        crate::zoom_blur::coordinates_sampled(
            p,
            crate::math::Transform(matrix),
            size,
            rect,
            sketch.unwrap_or(false),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn gaussian_box_radii(sigma: f64) -> Result<Vec<u32>, JsValue> {
        effects::gaussian_box_radii(sigma)
            .map(|r| r.to_vec())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn small_gaussian_kernel_rgba(sigma: f64, byte: bool) -> Option<Vec<u8>> {
        effects::small_gaussian_kernel(sigma, byte)
    }
    #[wasm_bindgen]
    pub fn gaussian_region_box_radii(sigma: f64) -> Result<Vec<u32>, JsValue> {
        effects::gaussian_box_radii_region(sigma)
            .map(|r| r.to_vec())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn rational_region_box_kernel_rgba(radius: u32) -> Result<Vec<u8>, JsValue> {
        crate::rational_filter::RationalKernel::regional_box(radius)
            .map(|kernel| kernel.encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn rational_box_kernel_rgba(radius: u32) -> Result<Vec<u8>, JsValue> {
        crate::rational_filter::RationalKernel::uniform_box(radius)
            .map(|k| k.encoded())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn gradient_sampling_grid(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid gradient transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid gradient node dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid gradient sample index"));
        }
        crate::paint::gradient_sampling_grid(
            rect,
            math::Transform(matrix),
            size,
            &paint,
            (sample < 4).then_some(sample as usize),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn gradient_sampling_axes(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let compute = || -> Result<Vec<f32>, String> {
            if sample > 4 {
                return Err("Invalid gradient sample index".into());
            }
            let (paint, _projection) = crate::paint::parse_sampling_paint(paint)?;
            crate::paint::gradient_sampling_axes(
                serde_json::from_str(rect).map_err(|e| format!("{e}"))?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid gradient transform")?,
                ),
                size.try_into().map_err(|_| "Invalid gradient dimensions")?,
                &paint,
                (sample < 4).then_some(sample as usize),
            )
        };
        compute().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn source_linear_parameters(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let compute = || -> Result<Vec<f32>, String> {
            let (paint, _projection) = crate::paint::parse_sampling_paint(paint)?;
            crate::paint::source_linear_parameters(
                serde_json::from_str(rect).map_err(|e| format!("{e}"))?,
                crate::math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid gradient transform")?,
                ),
                size.try_into().map_err(|_| "Invalid gradient dimensions")?,
                &paint,
                sample as usize,
            )
        };
        compute().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn source_linear_phase_parameters(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
    ) -> Result<Vec<f32>, JsValue> {
        let compute = || -> Result<Vec<f32>, String> {
            let (paint, _projection) = crate::paint::parse_sampling_paint(paint)?;
            crate::paint::source_linear_phase_parameters(
                serde_json::from_str(rect).map_err(|e| format!("{e}"))?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid gradient transform")?,
                ),
                size.try_into().map_err(|_| "Invalid gradient dimensions")?,
                &paint,
            )
        };
        compute().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub struct GradientPhaseFieldBuilder {
        inner: crate::paint::phase_field::Builder,
    }
    #[wasm_bindgen]
    impl GradientPhaseFieldBuilder {
        #[wasm_bindgen(constructor)]
        pub fn new(rect: &str, matrix: &[f64], size: &[f64], paint: &str) -> Result<Self, JsValue> {
            let build = || -> Result<Self, String> {
                let (paint, _projection) = crate::paint::parse_sampling_paint(paint)?;
                Ok(Self {
                    inner: crate::paint::phase_field::Builder::new(
                        serde_json::from_str(rect).map_err(|e| format!("{e}"))?,
                        math::Transform(
                            matrix
                                .try_into()
                                .map_err(|_| "Invalid gradient transform")?,
                        ),
                        size.try_into().map_err(|_| "Invalid gradient dimensions")?,
                        &paint,
                    )?,
                })
            };
            build().map_err(|e| JsValue::from_str(&e))
        }
        pub fn advance(&mut self) -> Result<bool, JsValue> {
            self.inner.advance().map_err(|e| JsValue::from_str(&e))
        }
        pub fn finish(&mut self) -> Result<Vec<u32>, JsValue> {
            self.inner.finish().map_err(|e| JsValue::from_str(&e))
        }
    }
    #[wasm_bindgen]
    pub fn gradient_sampling_grid_region(
        original: &str,
        region: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let parse = || -> Result<Vec<f32>, String> {
            if sample > 4 {
                return Err("Invalid gradient sample index".into());
            }
            let (paint, _projection) = crate::paint::parse_sampling_paint(paint)?;
            crate::paint::gradient_sampling_grid_region(
                serde_json::from_str(original).map_err(|e| format!("{e}"))?,
                serde_json::from_str(region).map_err(|e| format!("{e}"))?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid gradient transform")?,
                ),
                size.try_into()
                    .map_err(|_| "Invalid gradient node dimensions")?,
                &paint,
                (sample < 4).then_some(sample as usize),
            )
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_sampling_grid(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_sampling_grid(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn wide_image_gaussian_source_window(
        plan: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
    ) -> Result<Vec<u32>, JsValue> {
        let window = || -> Result<[u32; 4], String> {
            crate::wide_image_gaussian::source_window(
                serde_json::from_str(plan).map_err(|e| e.to_string())?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid Gaussian image transform")?,
                ),
                size.try_into()
                    .map_err(|_| "Invalid Gaussian node dimensions")?,
                image
                    .try_into()
                    .map_err(|_| "Invalid Gaussian image dimensions")?,
                &serde_json::from_str(paint).map_err(|e| e.to_string())?,
            )
        };
        window()
            .map(Vec::from)
            .map_err(|error| JsValue::from_str(&error))
    }
    #[wasm_bindgen]
    pub fn wide_image_gaussian_pixels(
        plan: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        pixels: &[f32],
        window: Option<Vec<u32>>,
    ) -> Result<Vec<f32>, JsValue> {
        let render = || -> Result<Vec<f32>, String> {
            crate::wide_image_gaussian::pixels(
                serde_json::from_str(plan).map_err(|e| e.to_string())?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Invalid Gaussian image transform")?,
                ),
                size.try_into()
                    .map_err(|_| "Invalid Gaussian node dimensions")?,
                image
                    .try_into()
                    .map_err(|_| "Invalid Gaussian image dimensions")?,
                &serde_json::from_str(paint).map_err(|e| e.to_string())?,
                pixels,
                window
                    .as_deref()
                    .map(|rect| {
                        rect.try_into()
                            .map_err(|_| "Invalid Gaussian source window")
                    })
                    .transpose()?,
            )
        };
        render().map_err(|error| JsValue::from_str(&error))
    }
    #[wasm_bindgen]
    pub fn image_byte_sampling_grid(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_byte_sampling_grid(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_byte_sampling_field(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_byte_sampling_field(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_mip_level(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sketch_bitmap: Option<bool>,
    ) -> Result<u32, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        let select = if sketch_bitmap == Some(true) {
            crate::paint::sketch_bitmap_mip_level
        } else {
            crate::paint::image_mip_level
        };
        select(rect, math::Transform(matrix), size, image, &paint)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_sampling_grid_at_level(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_sampling_grid_at_level(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_sampling_grid_placed(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
        origin: &[i32],
        sketch_bitmap: Option<bool>,
        motion_axis: Option<u8>,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let origin: [i32; 2] = origin
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image atlas origin"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_sampling_grid_with_sketch_sampling(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
            origin,
            sketch_bitmap == Some(true),
            motion_axis,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_sampling_axes_placed(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
        origin: &[i32],
        sketch_bitmap: Option<bool>,
        motion_axis: Option<u8>,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let origin: [i32; 2] = origin
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image atlas origin"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_sampling_axes_with_sketch_sampling(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
            origin,
            sketch_bitmap == Some(true),
            motion_axis,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_byte_sampling_grid_at_level(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_byte_sampling_grid_at_level(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_byte_sampling_field_at_level(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_byte_sampling_field_at_level(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn image_byte_sampling_field_placed(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        image: &[u32],
        paint: &str,
        sample: u32,
        level: u32,
        origin: &[i32],
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image transform"))?;
        let size: [f64; 2] = size
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image node dimensions"))?;
        let image: [u32; 2] = image
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image dimensions"))?;
        let origin: [i32; 2] = origin
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid image atlas origin"))?;
        let (paint, _projection) =
            crate::paint::parse_sampling_paint(paint).map_err(|e| JsValue::from_str(&e))?;
        if sample > 4 {
            return Err(JsValue::from_str("Invalid image sample index"));
        }
        crate::paint::image_byte_sampling_field_placed(
            rect,
            math::Transform(matrix),
            size,
            image,
            &paint,
            (sample < 4).then_some(sample as usize),
            level,
            origin,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn texture_sampling_grid(
        rect: &str,
        matrix: &[f64],
        amount: f64,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Texture matrix requires six values"))?;
        effects::texture_sampling_grid(rect, amount, math::Transform(matrix))
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn glass_material_uniforms(effect: &str, scale: f64) -> Result<Vec<f32>, JsValue> {
        let fx: scene::Effect =
            serde_json::from_str(effect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        fx.validate_material().map_err(|e| JsValue::from_str(&e))?;
        if !scale.is_finite() || scale <= 0. {
            return Err(JsValue::from_str("Invalid glass scale"));
        }
        Ok(crate::material::GlassMaterial::new(&fx, scale)
            .uniforms()
            .to_vec())
    }
    #[wasm_bindgen]
    pub fn figma_gradient_lookup(paint: &str) -> Result<Vec<u8>, JsValue> {
        let paint: scene::Paint =
            serde_json::from_str(paint).map_err(|e| JsValue::from_str(&e.to_string()))?;
        crate::figma_gradient::from_paint(&paint)
            .map(|g| g.lookup_bytes().to_vec())
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn figma_gradient_field(
        rect: &str,
        matrix: &[f64],
        size: &[f64],
        paint: &str,
        sample: usize,
        software: Option<bool>,
    ) -> Result<Vec<f32>, JsValue> {
        let parse = || -> Result<Vec<f32>, String> {
            let rect = serde_json::from_str(rect).map_err(|e| format!("{e}"))?;
            let paint = serde_json::from_str(paint).map_err(|e| format!("{e}"))?;
            let matrix = matrix
                .try_into()
                .map_err(|_| "Gradient matrix requires six values")?;
            let size = size
                .try_into()
                .map_err(|_| "Gradient size requires two values")?;
            crate::figma_gradient::field_with_raster(
                rect,
                math::Transform(matrix),
                size,
                &paint,
                sample,
                software.unwrap_or(false),
            )
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn glass_capture_tiles(replay: &str, rect: &str, sample: usize) -> Result<String, JsValue> {
        let parse = || -> Result<String, String> {
            let replay: crate::glass_capture::Replay =
                serde_json::from_str(replay).map_err(|e| e.to_string())?;
            let rect: math::Rect = serde_json::from_str(rect).map_err(|e| e.to_string())?;
            replay.validate()?;
            if sample >= 4
                || rect.w > 8192 + 2 * 2048
                || rect.h > 8192 + 2 * 2048
                || u64::from(rect.w) * u64::from(rect.h) > 16_777_216
                || rect.x.abs_diff(0) > 16_777_216
                || rect.y.abs_diff(0) > 16_777_216
            {
                return Err("Invalid capture tile request".into());
            }
            let mut tiles = Vec::new();
            for (origin, region) in replay.tiles(rect) {
                let plan = replay.tile(origin, sample)?;
                let filter = plan.filter_plan()?;
                tiles.push(serde_json::json!({ "region": region, "plan": plan, "filter": filter }));
            }
            serde_json::to_string(&tiles).map_err(|e| e.to_string())
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn texture_replay_tiles(
        replay: &str,
        viewport: &str,
        sample: usize,
    ) -> Result<String, JsValue> {
        let parse = || -> Result<String, String> {
            let (replay, viewport) = parse_texture_replay(replay, viewport, sample)?;
            let mut tiles = Vec::new();
            for (origin, region) in replay.tiles(viewport)? {
                use crate::texture_replay::TileOutcome;
                let outcome = match replay.tile(origin, sample, viewport)? {
                    TileOutcome::Empty => serde_json::json!({"kind": "empty"}),
                    TileOutcome::Passthrough => serde_json::json!({"kind": "passthrough"}),
                    TileOutcome::Unsupported => serde_json::json!({"kind": "unsupported"}),
                    TileOutcome::Capture(plan) => {
                        serde_json::json!({"kind": "capture", "plan": plan})
                    }
                };
                tiles.push(
                    serde_json::json!({"origin": origin, "region": region, "outcome": outcome}),
                );
            }
            serde_json::to_string(&tiles).map_err(|e| e.to_string())
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    fn parse_texture_replay(
        replay: &str,
        viewport: &str,
        sample: usize,
    ) -> Result<(crate::texture_replay::Replay, math::Rect), String> {
        let replay: crate::texture_replay::Replay =
            serde_json::from_str(replay).map_err(|e| e.to_string())?;
        let viewport: math::Rect = serde_json::from_str(viewport).map_err(|e| e.to_string())?;
        replay.validate()?;
        // Match compile_gpu_scene's existing viewport + effect-halo admission.
        // This helper allocates only per-tile fields; it must not reject a
        // legal narrow scene merely because its full parent is wider than 4096.
        if sample >= 4
            || viewport.w > 8192 + 2 * 2048
            || viewport.h > 8192 + 2 * 2048
            || u64::from(viewport.w) * u64::from(viewport.h) > 16_777_216
            || viewport.x.abs_diff(0) > 16_777_216
            || viewport.y.abs_diff(0) > 16_777_216
        {
            return Err("Invalid texture replay request".into());
        }
        Ok((replay, viewport))
    }
    #[wasm_bindgen]
    pub fn texture_replay_field(
        replay: &str,
        viewport: &str,
        origin: &[i32],
        sample: usize,
        kind: u32,
    ) -> Result<Vec<f32>, JsValue> {
        let parse = || -> Result<Vec<f32>, String> {
            let (replay, viewport) = parse_texture_replay(replay, viewport, sample)?;
            let origin = origin
                .try_into()
                .map_err(|_| "Texture origin requires two values")?;
            let crate::texture_replay::TileOutcome::Capture(plan) =
                replay.tile(origin, sample, viewport)?
            else {
                return Err("Texture field requires a capture tile".into());
            };
            let template = crate::texture_replay::parameter_template()?;
            let grid = match kind {
                0 => plan.expanded.sampling_grid(&template)?,
                1 => plan
                    .original
                    .as_ref()
                    .ok_or("Missing original texture source")?
                    .sampling_grid(&template)?,
                2 => plan.effect_sampling_grid(&template)?,
                3 => plan.copyback_sampling_grid(&template)?,
                _ => return Err("Invalid texture field kind".into()),
            };
            Ok(grid.values)
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn texture_clip_math_atlas() -> Result<Vec<u8>, JsValue> {
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(1024 * 1024 * 4)
            .map_err(|_| JsValue::from_str("Could not allocate texture clip atlas"))?;
        bytes.extend_from_slice(crate::texture_noise::clip_weight::baseline_root_bytes());
        bytes.extend_from_slice(crate::texture_noise::clip_weight::residual_bytes());
        bytes.resize(1024 * 1024 * 4, 0);
        Ok(bytes)
    }
    #[wasm_bindgen]
    pub fn glass_geometry_field(
        rect: &str,
        matrix: &[f64],
        shape: &str,
        effect: &str,
        sample: i32,
        software: Option<bool>,
        basis: Option<String>,
    ) -> Result<Vec<f32>, JsValue> {
        let parse = || -> Result<Vec<f32>, String> {
            let rect = serde_json::from_str(rect).map_err(|e| format!("{e}"))?;
            let shape = serde_json::from_str(shape).map_err(|e| format!("{e}"))?;
            let matrix: [f64; 6] = matrix
                .try_into()
                .map_err(|_| "Glass matrix requires six values")?;
            let effect: scene::Effect = serde_json::from_str(effect).map_err(|e| format!("{e}"))?;
            effect.validate_material()?;
            let glass = effect.glass.as_ref().ok_or("Missing glass parameters")?;
            if !(-1..=3).contains(&sample) {
                return Err("Invalid glass sample index".into());
            }
            let basis = basis
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|e| format!("{e}"))?
                .unwrap_or(rect);
            crate::optics::field_region_with_raster(
                basis,
                rect,
                shape,
                math::Transform(matrix),
                glass,
                (sample >= 0).then_some(sample as usize),
                software.unwrap_or(false),
            )
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub struct GlassFieldProgram(crate::optics::GlassFieldProgram);

    #[wasm_bindgen]
    impl GlassFieldProgram {
        pub fn layout(&self) -> Vec<u32> {
            self.0.layout()
        }
        pub fn field(&self) -> Result<Vec<f32>, JsValue> {
            self.0.field().map_err(|e| JsValue::from_str(&e))
        }
    }

    #[wasm_bindgen]
    pub fn glass_field_program(
        basis: &str,
        region: &str,
        matrix: &[f64],
        shape: &str,
        effect: &str,
        sample: i32,
    ) -> Result<Option<GlassFieldProgram>, JsValue> {
        let parse = || -> Result<Option<GlassFieldProgram>, String> {
            let effect: scene::Effect = serde_json::from_str(effect).map_err(|e| e.to_string())?;
            effect.validate_material()?;
            if !(-1..=3).contains(&sample) {
                return Err("Invalid glass sample index".into());
            }
            Ok(crate::optics::GlassFieldProgram::new(
                serde_json::from_str(basis).map_err(|e| e.to_string())?,
                serde_json::from_str(region).map_err(|e| e.to_string())?,
                serde_json::from_str(shape).map_err(|e| e.to_string())?,
                math::Transform(
                    matrix
                        .try_into()
                        .map_err(|_| "Glass matrix requires six values")?,
                ),
                effect.glass.ok_or("Missing glass parameters")?,
                (sample >= 0).then_some(sample as usize),
            )?
            .map(GlassFieldProgram))
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn glass_geometry_interior(
        basis: &str,
        region: &str,
        matrix: &[f64],
        shape: &str,
        effect: &str,
        sample: i32,
    ) -> Result<String, JsValue> {
        let parse = || -> Result<String, String> {
            let basis = serde_json::from_str(basis).map_err(|e| format!("{e}"))?;
            let region = serde_json::from_str(region).map_err(|e| format!("{e}"))?;
            let shape = serde_json::from_str(shape).map_err(|e| format!("{e}"))?;
            let matrix: [f64; 6] = matrix
                .try_into()
                .map_err(|_| "Glass matrix requires six values")?;
            let effect: scene::Effect = serde_json::from_str(effect).map_err(|e| format!("{e}"))?;
            effect.validate_material()?;
            let glass = effect.glass.as_ref().ok_or("Missing glass parameters")?;
            if !(-1..=3).contains(&sample) {
                return Err("Invalid glass sample index".into());
            }
            let plan = crate::optics::field_interior(
                basis,
                region,
                shape,
                math::Transform(matrix),
                glass,
                (sample >= 0).then_some(sample as usize),
                false,
            )?;
            serde_json::to_string(&plan).map_err(|e| e.to_string())
        };
        parse().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn texture_material_field(
        rect: &str,
        matrix: &[f64],
        effect: &str,
        center_x: f64,
        center_y: f64,
    ) -> Result<Vec<f32>, JsValue> {
        let rect = serde_json::from_str(rect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Texture matrix requires six values"))?;
        let effect: scene::Effect =
            serde_json::from_str(effect).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        effect
            .validate_material()
            .map_err(|e| JsValue::from_str(&e))?;
        let params = effect
            .texture
            .as_ref()
            .ok_or_else(|| JsValue::from_str("Missing texture parameters"))?;
        if !center_x.is_finite() || !center_y.is_finite() {
            return Err(JsValue::from_str("Invalid texture node center"));
        }
        crate::material::texture_field_at(
            rect,
            effect.texture_amount(),
            params,
            math::Transform(matrix),
            [center_x, center_y],
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn float16_encode(values: &[f32]) -> Vec<u16> {
        values
            .iter()
            .map(|v| half::f16::from_f32(*v).to_bits())
            .collect()
    }
    #[wasm_bindgen]
    pub fn float16_decode(values: &[u16]) -> Vec<f32> {
        values
            .iter()
            .map(|v| half::f16::from_bits(*v).to_f32())
            .collect()
    }
    fn validate_linear_pixels(values: &[f32]) -> Result<(), JsValue> {
        if values.len() > 8_388_608 * 4
            || !values.len().is_multiple_of(4)
            || values.iter().any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("Invalid float color buffer"));
        }
        Ok(())
    }
    fn linear_pixels(values: &[f32]) -> Result<Vec<blend::Pixel>, JsValue> {
        validate_linear_pixels(values)?;
        Ok(values
            .chunks_exact(4)
            .map(|p| blend::Pixel([p[0], p[1], p[2], p[3]]))
            .collect())
    }
    #[wasm_bindgen]
    pub fn color_encode_rgba8(values: &[f32], settings: &str) -> Result<Vec<u8>, JsValue> {
        let settings: color::ColorSettings =
            serde_json::from_str(settings).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        settings.validate().map_err(|e| JsValue::from_str(&e))?;
        validate_linear_pixels(values)?;
        let transform = settings.prepare_output(Default::default());
        let mut out = Vec::with_capacity(values.len());
        for p in values.chunks_exact(4) {
            out.extend(
                transform
                    .apply(blend::Pixel([p[0], p[1], p[2], p[3]]))
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8),
            );
        }
        Ok(out)
    }
    fn display_color_transform(
        settings: &str,
        space: &str,
    ) -> Result<color::OutputTransform, JsValue> {
        let settings: color::ColorSettings =
            serde_json::from_str(settings).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let space: color::ColorSpace =
            serde_json::from_value(serde_json::Value::String(space.into()))
                .map_err(|e| JsValue::from_str(&format!("{e}")))?;
        settings.validate().map_err(|e| JsValue::from_str(&e))?;
        Ok(settings.prepare_output(color::ColorOutput {
            space,
            tone_map: color::ToneMap::None,
        }))
    }
    #[inline]
    fn premultiplied_display(transform: &color::OutputTransform, pixel: blend::Pixel) -> [f32; 4] {
        let [r, g, b, a] = transform.apply(pixel);
        [r * a, g * a, b * a, a]
    }
    #[wasm_bindgen]
    pub fn color_encode_display(
        values: &[f32],
        settings: &str,
        space: &str,
    ) -> Result<Vec<f32>, JsValue> {
        let transform = display_color_transform(settings, space)?;
        Ok(linear_pixels(values)?
            .into_iter()
            .flat_map(|pixel| premultiplied_display(&transform, pixel))
            .collect())
    }
    #[wasm_bindgen]
    pub fn color_encode_display_f16(
        values: &[f32],
        settings: &str,
        space: &str,
    ) -> Result<Vec<u16>, JsValue> {
        let transform = display_color_transform(settings, space)?;
        validate_linear_pixels(values)?;
        let encode = |pixel| {
            premultiplied_display(&transform, blend::Pixel(pixel))
                .map(|channel| half::f16::from_f32(channel).to_bits())
        };
        // Pixel::rgb treats a positive-zero alpha as black regardless of the
        // stored RGB. Bitwise comparison preserves signed zeros in other pixels.
        let clear = encode([0.; 4]);
        let mut previous = [0_u32; 4];
        let mut packed = clear;
        let mut output = Vec::with_capacity(values.len());
        for &pixel in values.as_chunks::<4>().0 {
            let bits = pixel.map(f32::to_bits);
            if bits != previous {
                previous = bits;
                packed = if bits[3] == 0 { clear } else { encode(pixel) };
            }
            output.extend_from_slice(&packed);
        }
        Ok(output)
    }
    #[wasm_bindgen]
    pub fn color_encode_png(
        width: u32,
        height: u32,
        values: &[f32],
        settings: &str,
        output: &str,
    ) -> Result<Vec<u8>, JsValue> {
        let settings =
            serde_json::from_str(settings).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let output =
            serde_json::from_str(output).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        export::encode_color_png(width, height, &linear_pixels(values)?, settings, output)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub struct VectorEngine {
        inner: Engine,
        /// Staged tile bytes from the last `update_tiled_frame` call; the
        /// meta JSON carries offsets into this buffer, and `take_tiled_bytes`
        /// transfers it once per frame.
        staged_tiled_bytes: Vec<u8>,
        component_updates: crate::component_updates::State,
    }
    #[wasm_bindgen]
    pub struct ImageRowDecoder {
        inner: crate::image_rows::Decoder,
    }
    #[wasm_bindgen]
    impl ImageRowDecoder {
        #[wasm_bindgen(constructor)]
        pub fn new(uri: &str, settings: &str) -> Result<ImageRowDecoder, JsValue> {
            Ok(Self {
                inner: crate::image_rows::Decoder::from_settings_json(uri, settings)
                    .map_err(|e| JsValue::from_str(&e))?,
            })
        }
        pub fn width(&self) -> u32 {
            self.inner.width()
        }
        pub fn height(&self) -> u32 {
            self.inner.height()
        }
        pub fn next_rows(&mut self) -> Result<Vec<f32>, JsValue> {
            self.inner.next_rows().map_err(|e| JsValue::from_str(&e))
        }
        pub fn window(&mut self, x: u32, y: u32, w: u32, h: u32) -> Result<Vec<f32>, JsValue> {
            self.inner
                .window(x, y, w, h)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn straight_srgb8(&mut self) -> Result<Vec<u8>, JsValue> {
            self.inner
                .straight_srgb8()
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn straight_srgb8_band(&mut self, y: u32, h: u32) -> Result<Vec<u8>, JsValue> {
            self.inner
                .straight_srgb8_band(y, h)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn linear_grid(&mut self, xs: &[u32], ys: &[u32]) -> Result<Vec<f32>, JsValue> {
            self.inner
                .linear_grid(xs, ys)
                .map_err(|e| JsValue::from_str(&e))
        }
    }
    #[wasm_bindgen]
    pub fn source_jpeg_srgb8(uri: &str) -> Result<Vec<u8>, JsValue> {
        crate::image_rows::source_jpeg_srgb8(uri).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn straight_srgb8_table() -> Result<Vec<u8>, JsValue> {
        crate::image_rows::straight_srgb8_table().map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn srgb8_band_window(
        band: &[u8],
        band_width: u32,
        band_height: u32,
        x: u32,
        y_rel: u32,
        w: u32,
        h: u32,
        settings: &str,
    ) -> Result<Vec<f32>, JsValue> {
        crate::image_rows::srgb8_band_window(
            band,
            band_width,
            band_height,
            x,
            y_rel,
            w,
            h,
            settings,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub struct DocumentHistory {
        inner: crate::editing::DocumentEditor,
    }
    #[wasm_bindgen]
    impl DocumentHistory {
        #[wasm_bindgen(constructor)]
        pub fn new(document: &str) -> Result<DocumentHistory, JsValue> {
            let doc =
                serde_json::from_str(document).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let inner = crate::editing::DocumentEditor::new(doc)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Self { inner })
        }
        pub fn apply(&mut self, revision: f64, patch: &str) -> Result<String, JsValue> {
            if !revision.is_finite()
                || revision < 0.
                || revision.fract() != 0.
                || revision > 9_007_199_254_740_991.
            {
                return Err(JsValue::from_str("Invalid revision"));
            }
            let patch =
                serde_json::from_str(patch).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let result = self
                .inner
                .apply(revision as u64, patch)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn undo(&mut self) -> Result<String, JsValue> {
            let result = self
                .inner
                .undo()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn redo(&mut self) -> Result<String, JsValue> {
            let result = self
                .inner
                .redo()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&result).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
    }
    #[wasm_bindgen]
    impl VectorEngine {
        pub fn load_document_fonts(&mut self, resources: &str) -> Result<(), JsValue> {
            let resources =
                serde_json::from_str(resources).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            self.inner.fonts = self
                .inner
                .fonts
                .with_resources(&resources)
                .map_err(|e| JsValue::from_str(&e))?;
            self.component_updates.clear();
            Ok(())
        }
        pub fn text_geometry(
            &self,
            node: &str,
            matrix: &str,
            x: f64,
            y: f64,
            tolerance: f64,
        ) -> Result<String, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let matrix: math::Transform =
                serde_json::from_str(matrix).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let point = math::Point::new(x, y);
            validate_hit_device(point, matrix).map_err(|e| JsValue::from_str(&e))?;
            if !tolerance.is_finite() || !(0. ..=1000.).contains(&tolerance) {
                return Err(JsValue::from_str("Invalid text hit tolerance"));
            }
            let path = self
                .inner
                .fonts
                .node_path_shared(&node)
                .map_err(|e| JsValue::from_str(&e))?;
            let bounds = bounds::path_bounds(&path, matrix);
            let cs = path
                .flatten_for_point(matrix, HIT_DEVICE_ERROR, point)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&serde_json::json!({"bounds":bounds,"hit":path::winding(point,&cs)!=0||near_contours(point,&cs,tolerance)})).map_err(|e|JsValue::from_str(&format!("{e}")))
        }
        pub fn text_hit_device_f64(
            &self,
            node: &str,
            m0: f64,
            m1: f64,
            m2: f64,
            m3: f64,
            m4: f64,
            m5: f64,
            x: f64,
            y: f64,
            tolerance: f64,
        ) -> Result<bool, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let matrix = math::Transform([m0, m1, m2, m3, m4, m5]);
            let point = math::Point::new(x, y);
            validate_hit_device(point, matrix).map_err(|e| JsValue::from_str(&e))?;
            if !tolerance.is_finite() || !(0. ..=1000.).contains(&tolerance) {
                return Err(JsValue::from_str("Invalid text hit tolerance"));
            }
            let path = self
                .inner
                .fonts
                .node_path_shared(&node)
                .map_err(|e| JsValue::from_str(&e))?;
            let cs = path
                .flatten_for_point(matrix, HIT_DEVICE_ERROR, point)
                .map_err(|e| JsValue::from_str(&e))?;
            Ok(path::winding(point, &cs) != 0 || near_contours(point, &cs, tolerance))
        }
        pub fn hit_test_resident_f64(
            &self,
            node_id: &str,
            m0: f64,
            m1: f64,
            m2: f64,
            m3: f64,
            m4: f64,
            m5: f64,
            x: f64,
            y: f64,
            tolerance: f64,
        ) -> Result<bool, JsValue> {
            hit_test_resident_device(
                &self.inner,
                node_id,
                math::Point::new(x, y),
                math::Transform([m0, m1, m2, m3, m4, m5]),
                tolerance,
            )
            .map_err(|e| JsValue::from_str(&e))
        }
        pub fn patch_node_text_utf8(
            &mut self,
            node_id: &str,
            start_byte: usize,
            end_byte: usize,
            inserted: &str,
        ) -> Result<String, JsValue> {
            let damage =
                patch_text_node_utf8(&mut self.inner, node_id, start_byte, end_byte, inserted)
                    .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&damage).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn apply_interaction_transforms_f64(
            &mut self,
            node_ids_newline: &str,
            matrices: &[f64],
        ) -> Result<bool, JsValue> {
            apply_interaction_transforms_slice(&mut self.inner, node_ids_newline, matrices)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn query_page_viewport_ids(
            &mut self,
            page_id: &str,
            min_x: f64,
            min_y: f64,
            max_x: f64,
            max_y: f64,
        ) -> Result<String, JsValue> {
            let ids =
                query_page_viewport_nodes(&mut self.inner, page_id, [min_x, min_y, max_x, max_y])
                    .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&ids).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn text_layout(&self, node: &str) -> Result<String, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let layout = self
                .inner
                .fonts
                .node_layout(&node, font::node_wrap_limit(&node))
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&layout).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn text_vertical_measurement(&self, node: &str) -> Result<String, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let measurement = self
                .inner
                .fonts
                .node_text_measurement(&node)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&measurement).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        /// Caret geometry (node-local space) for one UTF-16 offset; compose
        /// with the node transform for page coordinates.
        pub fn caret_at(&self, node: &str, utf16_offset: usize) -> Result<String, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let caret = self
                .inner
                .fonts
                .caret_at(&node, utf16_offset)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&caret).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        /// UTF-16 offset whose caret is nearest to a node-local point.
        pub fn hit_caret(&self, node: &str, x: f64, y: f64) -> Result<usize, JsValue> {
            let node: scene::Node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            self.inner
                .fonts
                .hit_caret(&node, x, y)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn svg_paths(&self, node: &str) -> Result<String, JsValue> {
            let node =
                serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let paths = crate::export::svg_paths(&node, &self.inner.fonts)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&paths).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        /// Spatial projections with the resident fonts, so a perspective text
        /// layer is outlined instead of deferred/flattened.
        pub fn spatial_projections_with_fonts_json(
            &self,
            json: &str,
            allow_flat_pose: Option<bool>,
        ) -> Result<String, JsValue> {
            capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
            let doc: scene::Document =
                serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            doc.validate().map_err(|e| JsValue::from_str(&e))?;
            let projections = crate::spatial::projections_with_fonts(&doc, &self.inner.fonts)
                .map_err(|e| JsValue::from_str(&e))?;
            if allow_flat_pose == Some(true) && projections.is_empty() && doc.animations.is_empty()
            {
                let remaining = capacity::document_byte_limit().saturating_sub(json.len());
                if !crate::repeat::has_repeats(&doc) {
                    return Ok(remaining.to_string());
                }
                if remaining > 0 {
                    return Ok(format!("-{remaining}"));
                }
            }
            serde_json::to_string(&projections).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        /// Raster/selection export snapshot where text is projected from the
        /// resident fonts. Without this entry the fontless path rejects every
        /// perspective text layer.
        pub fn spatial_export_document_with_fonts_json(
            &self,
            json: &str,
            selection_json: &str,
            refine_inset_stroke: Option<bool>,
        ) -> Result<String, JsValue> {
            capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
            let mut doc: scene::Document =
                serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let selection: Vec<String> = serde_json::from_str(selection_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            if selection.len() > 1000 || selection.iter().any(|id| !doc.nodes.contains_key(id)) {
                return Err(JsValue::from_str("Invalid spatial export roots"));
            }
            doc.validate().map_err(|e| JsValue::from_str(&e))?;
            let outlines = crate::spatial::export_view(
                &mut doc,
                &selection,
                refine_inset_stroke.unwrap_or(false),
                Some(&self.inner.fonts),
            )
            .map_err(|e| JsValue::from_str(&e))?;
            #[derive(serde::Serialize)]
            struct ExportView<'a> {
                document: &'a scene::Document,
                outlines: serde_json::Value,
            }
            let output = serde_json::to_string(&ExportView {
                document: &doc,
                outlines,
            })
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
            capacity::check_document_bytes(output.len()).map_err(|e| JsValue::from_str(&e))?;
            Ok(output)
        }
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            Self {
                inner: Engine::new(),
                staged_tiled_bytes: Vec::new(),
                component_updates: Default::default(),
            }
        }
        /// Sketch-parity tiled frame update (`updateWithInstruction:`): the
        /// worker derives the render instruction from the frame options plus
        /// optional patch damage, rasterises only missing/dirty tiles and
        /// returns JSON metadata. Tile bytes are staged and transferred once
        /// via `take_tiled_bytes` (offsets in the JSON index it). An
        /// unchanged instruction returns zero tiles — nothing rasterised.
        pub fn update_tiled_frame(
            &mut self,
            options: &str,
            damage: Option<String>,
        ) -> Result<String, JsValue> {
            let parse = || -> Result<String, String> {
                let options = self
                    .inner
                    .parse_options(serde_json::from_str(options).map_err(|e| e.to_string())?)?;
                let damage = damage
                    .map(|json| serde_json::from_str::<Option<Vec<[f64; 4]>>>(&json))
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .flatten();
                let mut frame = self.inner.update_tiled_frame(&options, damage.as_deref())?;
                let meta = serde_json::to_string(&frame).map_err(|e| e.to_string())?;
                self.staged_tiled_bytes = std::mem::take(&mut frame.bytes);
                Ok(meta)
            };
            parse().map_err(|e| JsValue::from_str(&e))
        }
        /// Transfer the staged tile bytes of the last `update_tiled_frame`.
        pub fn take_tiled_bytes(&mut self) -> Vec<u8> {
            std::mem::take(&mut self.staged_tiled_bytes)
        }
        /// Full residency of the composited level — the upload set for a
        /// canvas rebuild after resize or worker revival.
        pub fn tiled_visible_tiles(&mut self, options: &str) -> Result<String, JsValue> {
            let mut parse = || -> Result<String, String> {
                let options = self
                    .inner
                    .parse_options(serde_json::from_str(options).map_err(|e| e.to_string())?)?;
                let mut frame = self.inner.tiled_visible_tiles(&options)?;
                let meta = serde_json::to_string(&frame).map_err(|e| e.to_string())?;
                self.staged_tiled_bytes = std::mem::take(&mut frame.bytes);
                Ok(meta)
            };
            parse().map_err(|e| JsValue::from_str(&e))
        }
        /// Assemble a settled device frame. Callers can explicitly request a
        /// resampled bucket preview during motion. Pixel-preview documents use
        /// the ordinary render path.
        pub fn assemble_tiled_rgba(
            &mut self,
            options: &str,
            damage: Option<String>,
            bucket_preview: Option<bool>,
        ) -> Result<Vec<u8>, JsValue> {
            let parse = || -> Result<Vec<u8>, String> {
                let options = self
                    .inner
                    .parse_options(serde_json::from_str(options).map_err(|e| e.to_string())?)?;
                let damage = damage
                    .map(|json| serde_json::from_str::<Option<Vec<[f64; 4]>>>(&json))
                    .transpose()
                    .map_err(|e| e.to_string())?
                    .flatten();
                let frame = if bucket_preview == Some(true) {
                    self.inner
                        .render_tiled_preview_frame(&options, damage.as_deref())?
                } else {
                    self.inner.render_tiled_frame(&options, damage.as_deref())?
                };
                Ok(frame.rgba)
            };
            parse().map_err(|e| JsValue::from_str(&e))
        }
        /// The Figma-shape compositing ledger: scene-compositing peak +
        /// tile residency summed,
        /// `>> 20` for MB, f32 tile ratio, OOM-style pressure events from
        /// budget rejections. Diagnostic only — admission stays the
        /// reserve/Drop contract.
        pub fn compositing_ledger(&self) -> String {
            serde_json::to_string(&self.inner.compositing_ledger()).unwrap_or_else(|_| "{}".into())
        }
        pub fn gpu_memory_breakdown(&self) -> String {
            serde_json::to_string(&self.inner.gpu_memory_breakdown())
                .unwrap_or_else(|_| "{}".into())
        }
        /// Toggle rendering-side glyph-origin quantisation (the
        /// `allowFontSubpixelQuantization` counterpart): painted glyph
        /// outlines snap to whole local units — device pixels at zoom 1 —
        /// while layout, wrapping and caret geometry stay on the shaped
        /// fractional grid. Default off.
        pub fn set_text_quantization(&mut self, on: bool) {
            self.inner.set_text_quantization(on);
        }
        pub fn load_font(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
            self.inner
                .load_font(bytes)
                .map_err(|e| JsValue::from_str(&e))?;
            self.component_updates.clear();
            Ok(())
        }
        /// Replace the runtime host faces used for retained `sketchSourceFonts`
        /// names. The payload is this document's complete set. An empty array
        /// drops the previous document's faces. The authored font table is
        /// unchanged, so save and Sketch export keep the source names.
        pub fn load_local_fonts(&mut self, resources: &str) -> Result<u32, JsValue> {
            let count = self
                .inner
                .install_local_fonts(resources)
                .map(|count| count as u32)
                .map_err(|error| JsValue::from_str(&error))?;
            self.component_updates.clear();
            Ok(count)
        }
        pub fn load_document(&mut self, json: &str) -> Result<(), JsValue> {
            self.inner
                .load_document(json)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn apply_document_patch(&mut self, json: &str) -> Result<(), JsValue> {
            capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
            let patch = crate::preparation::parse_document_patch_or_transforms(&self.inner, json)
                .map_err(|e| JsValue::from_str(&e))?;
            self.inner
                .apply_document_patch(&patch)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn apply_document_patch_with_damage(&mut self, json: &str) -> Result<String, JsValue> {
            capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
            let patch = crate::preparation::parse_document_patch_or_transforms(&self.inner, json)
                .map_err(|e| JsValue::from_str(&e))?;
            let damage = self
                .inner
                .apply_document_patch_with_damage(&patch)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&damage).map_err(|e| JsValue::from_str(&format!("{e}")))
        }
        pub fn interaction_pose_damage(&self, json: &str) -> Result<String, JsValue> {
            if json.len() > 65536 {
                return Err(JsValue::from_str("Interaction transforms exceed budget"));
            }
            let transforms = serde_json::from_str(json)
                .map_err(|e| JsValue::from_str(&format!("Invalid transforms: {e}")))?;
            let damage = self
                .inner
                .interaction_pose_damage(&transforms)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&damage).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        pub fn apply_interaction_transforms(&mut self, json: &str) -> Result<bool, JsValue> {
            if json.len() > 65536 {
                return Err(JsValue::from_str("Interaction transforms exceed budget"));
            }
            let transforms = serde_json::from_str(json)
                .map_err(|e| JsValue::from_str(&format!("Invalid transforms: {e}")))?;
            self.inner
                .apply_interaction_transforms(&transforms)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn validate_animations(&self, json: &str) -> Result<(), JsValue> {
            let doc: scene::Document =
                serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            animation::validate(&doc).map_err(|e| JsValue::from_str(&e))
        }
        pub fn animation_document(&self, document: &str, request: &str) -> Result<String, JsValue> {
            let doc: scene::Document =
                serde_json::from_str(document).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let request: animation::Sample =
                serde_json::from_str(request).map_err(|e| JsValue::from_str(&e.to_string()))?;
            doc.validate().map_err(|e| JsValue::from_str(&e))?;
            let fonts = self
                .inner
                .fonts
                .with_resources(&doc.fonts)
                .map_err(|e| JsValue::from_str(&e))?;
            let (sampled, _) = animation::sample_validated(&doc, &request, Some(&fonts))
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&sampled).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        pub fn render_rgba(&mut self, options: &str) -> Result<Vec<u8>, JsValue> {
            self.render_rgba_with(options, None)
        }
        pub fn render_rgba_cancellable(
            &mut self,
            options: &str,
            probe: js_sys::Function,
        ) -> Result<Vec<u8>, JsValue> {
            self.render_rgba_with(options, Some(probe))
        }
        fn render_rgba_with(
            &mut self,
            options: &str,
            probe: Option<js_sys::Function>,
        ) -> Result<Vec<u8>, JsValue> {
            let mut render = || -> Result<Vec<u8>, String> {
                let value = serde_json::from_str(options).map_err(|e| e.to_string())?;
                let options = self.inner.parse_options(value)?;
                self.inner.render_exact(&options)
            };
            let result = match probe {
                Some(probe) => {
                    crate::render_cancellation::with_probe(throttled_js_probe(probe), render)
                }
                None => render(),
            };
            result.map_err(|e| JsValue::from_str(&e))
        }
        pub fn color_settings(&self) -> String {
            serde_json::to_string(&self.inner.color_settings()).expect("validated color settings")
        }
        pub fn encoded_srgb_declaration(&self) -> bool {
            self.inner.encoded_srgb_declaration()
        }
        pub fn glyph_cache_stats(&self) -> String {
            self.inner.fonts.glyph_cache_stats().to_string()
        }
        pub fn image_info(&mut self, uri: &str) -> Result<String, JsValue> {
            let image = self
                .inner
                .image_data(uri)
                .map_err(|e| JsValue::from_str(&e))?;
            Ok(format!("[{},{}]", image.rect.w, image.rect.h))
        }
        pub fn image_linear(&mut self, uri: &str) -> Result<Vec<f32>, JsValue> {
            let image = self
                .inner
                .image_data(uri)
                .map_err(|e| JsValue::from_str(&e))?;
            let pixels = crate::native_accel::pixels_as_f32(&image.pixels);
            let mut out = Vec::with_capacity(pixels.len());
            out.extend_from_slice(pixels);
            Ok(out)
        }
        /// Premultiplied source-asset bytes, after the same Rust orientation and
        /// colour decoding used by CPU rendering. This does not render a scene.
        pub fn image_rgba8(&mut self, uri: &str) -> Result<Vec<u8>, JsValue> {
            if self.inner.color_settings().is_some() {
                return Err(JsValue::from_str(
                    "Managed image assets require image_linear",
                ));
            }
            let image = self
                .inner
                .image_data(uri)
                .map_err(|e| JsValue::from_str(&e))?;
            Ok(image
                .pixels
                .iter()
                .flat_map(|p| {
                    p.rgba8_quantized()
                        .0
                        .map(|c| (c * 255.).round_ties_even() as u8)
                })
                .collect())
        }
        /// Toggle mip-chain materialization for this engine's asset cache and
        /// the CPU reference sampler inside `render*`.
        pub fn set_image_mips(&mut self, mips: bool) {
            self.inner.set_image_mips(mips);
        }
        pub fn image_mips(&self) -> bool {
            self.inner.image_mips()
        }
        /// Level dimensions of a resident asset without materializing the chain.
        pub fn image_info_at_level(&mut self, uri: &str, level: u32) -> Result<String, JsValue> {
            let base = self
                .inner
                .image_data(uri)
                .map_err(|e| JsValue::from_str(&e))?;
            let level = level.min(crate::image_mipmap::mip_levels([base.rect.w, base.rect.h]) - 1);
            let dims = crate::image_mipmap::level_dimensions([base.rect.w, base.rect.h], level);
            Ok(format!("[{},{}]", dims[0], dims[1]))
        }
        pub fn image_linear_at_level(
            &mut self,
            uri: &str,
            level: u32,
        ) -> Result<Vec<f32>, JsValue> {
            let image = self
                .inner
                .image_at_selected_level(uri, level)
                .map_err(|e| JsValue::from_str(&e))?;
            let pixels = crate::native_accel::pixels_as_f32(&image.pixels);
            let mut out = Vec::with_capacity(pixels.len());
            out.extend_from_slice(pixels);
            Ok(out)
        }
        pub fn image_rgba8_at_level(&mut self, uri: &str, level: u32) -> Result<Vec<u8>, JsValue> {
            if self.inner.color_settings().is_some() {
                return Err(JsValue::from_str(
                    "Managed image assets require image_linear",
                ));
            }
            let image = self
                .inner
                .image_at_selected_level(uri, level)
                .map_err(|e| JsValue::from_str(&e))?;
            Ok(image
                .pixels
                .iter()
                .flat_map(|p| {
                    p.rgba8_quantized()
                        .0
                        .map(|c| (c * 255.).round_ties_even() as u8)
                })
                .collect())
        }
        pub fn render_linear(&mut self, options: &str) -> Result<Vec<f32>, JsValue> {
            let value =
                serde_json::from_str(options).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let opts = self
                .inner
                .parse_options(value)
                .map_err(|e| JsValue::from_str(&e))?;
            Ok(crate::native_accel::pixels_into_f32_vec(
                self.inner
                    .render_linear(&opts)
                    .map_err(|e| JsValue::from_str(&e))?,
            ))
        }
        pub fn render_color_png(
            &mut self,
            options: &str,
            output: &str,
        ) -> Result<Vec<u8>, JsValue> {
            let value =
                serde_json::from_str(options).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let opts = self
                .inner
                .parse_options(value)
                .map_err(|e| JsValue::from_str(&e))?;
            let out =
                serde_json::from_str(output).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            self.inner
                .render_color_png(&opts, out)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn render_png(&mut self, options: &str) -> Result<Vec<u8>, JsValue> {
            let value =
                serde_json::from_str(options).map_err(|e| JsValue::from_str(&format!("{e}")))?;
            let options = self
                .inner
                .parse_options(value)
                .map_err(|e| JsValue::from_str(&e))?;
            self.inner
                .render_png(&options)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn render_region_png(&mut self, request: &str) -> Result<Vec<u8>, JsValue> {
            self.inner
                .render_region_png_json(request)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn export_pdf_vector(&mut self, options: &str) -> Result<Vec<u8>, JsValue> {
            #[cfg(feature = "pdf-interop")]
            {
                let value: serde_json::Value = serde_json::from_str(options)
                    .map_err(|e| JsValue::from_str(&format!("{e}")))?;
                let pdf_media_width = value
                    .get("pdfMediaWidth")
                    .and_then(serde_json::Value::as_f64);
                let pdf_media_height = value
                    .get("pdfMediaHeight")
                    .and_then(serde_json::Value::as_f64);
                let options = self
                    .inner
                    .parse_options(value)
                    .map_err(|e| JsValue::from_str(&e))?;
                self.inner
                    .export_pdf_vector_with_media(&options, pdf_media_width, pdf_media_height)
                    .map_err(|e| JsValue::from_str(&e))
            }
            #[cfg(not(feature = "pdf-interop"))]
            {
                let _ = options;
                Err(JsValue::from_str(
                    "PDF export is disabled in this kernel build",
                ))
            }
        }
        pub fn export_pdf_vector_pages(&mut self, pages_json: &str) -> Result<Vec<u8>, JsValue> {
            #[cfg(feature = "pdf-interop")]
            {
                let pages: Vec<pdf_export::PdfBookPageSpec> = serde_json::from_str(pages_json)
                    .map_err(|e| JsValue::from_str(&format!("{e}")))?;
                self.inner
                    .export_pdf_vector_pages(&pages)
                    .map_err(|e| JsValue::from_str(&e))
            }
            #[cfg(not(feature = "pdf-interop"))]
            {
                let _ = pages_json;
                Err(JsValue::from_str(
                    "PDF export is disabled in this kernel build",
                ))
            }
        }
        pub fn stats(&self) -> String {
            serde_json::to_string(self.inner.stats()).expect("finite stats")
        }
        pub fn resolve_layout(&self, document: &str) -> Result<String, JsValue> {
            layout::changes(document, &self.inner.fonts).map_err(|e| JsValue::from_str(&e))
        }
        pub fn resolve_components_page(
            &mut self,
            document: &str,
            page: &str,
        ) -> Result<String, JsValue> {
            self.component_updates
                .full_for_page(document, &self.inner.fonts, Some(page))
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn resolve_components_full(&mut self, document: &str) -> Result<String, JsValue> {
            self.component_updates
                .full(document, &self.inner.fonts)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn resolve_components_patch(
            &mut self,
            patch: &str,
            receipt: u32,
        ) -> Result<String, JsValue> {
            self.component_updates
                .patch(patch, receipt, &self.inner.fonts)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn resolve_components_pose_patch(
            &mut self,
            patch: &str,
            receipt: u32,
        ) -> Result<Option<String>, JsValue> {
            self.component_updates
                .try_pose(patch, receipt, &self.inner.fonts)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn resolve_components(&self, document: &str) -> Result<String, JsValue> {
            components::changes(document, &self.inner.fonts).map_err(|e| JsValue::from_str(&e))
        }
        /// One isolated edit solve. The document and rendering engines carry no pause preference.
        pub fn resolve_with_smart_layout_paused(&self, document: &str) -> Result<String, JsValue> {
            components::changes_with_smart_layout(document, &self.inner.fonts, false)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn compile_gpu(&mut self, options: &str) -> Result<String, JsValue> {
            let scene = self
                .inner
                .compile_gpu_request(options)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&scene).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        pub fn gpu_compile_cache_stats(&self) -> String {
            self.inner.gpu_compile_cache_stats().to_string()
        }
        pub fn fork_static_render_engine(&self) -> Option<VectorEngine> {
            self.inner
                .snapshot_static_worker()
                .map(|inner| VectorEngine {
                    inner,
                    staged_tiled_bytes: Vec::new(),
                    component_updates: Default::default(),
                })
        }
        pub fn bind_frame_scene_scope(&mut self, scope: &str) -> Result<(), JsValue> {
            self.inner
                .bind_frame_scene_scope(scope)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn compile_gpu_packet(&mut self, options: &str) -> Result<Vec<u8>, JsValue> {
            self.inner
                .compile_gpu_packet_request(options)
                .map_err(|e| JsValue::from_str(&e))
        }
        pub fn compile_gpu_packet_cancellable(
            &mut self,
            options: &str,
            probe: js_sys::Function,
        ) -> Result<Vec<u8>, JsValue> {
            crate::render_cancellation::with_probe(throttled_js_probe(probe), || {
                self.inner.compile_gpu_packet_request(options)
            })
            .map_err(|e| JsValue::from_str(&e))
        }
    }
    fn throttled_js_probe(probe: js_sys::Function) -> impl Fn() -> bool {
        let calls = std::cell::Cell::new(0u32);
        let cancelled = std::cell::Cell::new(false);
        move || {
            if cancelled.get() {
                return true;
            }
            let current = calls.get();
            calls.set(current.wrapping_add(1));
            if (current & 63) == 0 {
                let hit = probe
                    .call0(&JsValue::NULL)
                    .ok()
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                cancelled.set(hit);
            }
            cancelled.get()
        }
    }
    #[wasm_bindgen]
    pub fn compiled_scene_source_key(json: &str) -> Result<Vec<u8>, JsValue> {
        gpu::scene_plan::source_key_json(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn compiled_scene_plan_json(json: &str) -> Result<String, JsValue> {
        gpu::scene_plan::from_json(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn geometry_json(json: &str) -> Result<String, JsValue> {
        geometry(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn font_faces_json(bytes: &[u8]) -> Result<String, JsValue> {
        font::faces_json(bytes).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn hit_test_device_json(
        json: &str,
        matrix: &str,
        x: f64,
        y: f64,
        tolerance: f64,
    ) -> Result<bool, JsValue> {
        let node = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix =
            serde_json::from_str(matrix).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        hit_test_device(&node, math::Point::new(x, y), matrix, tolerance)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn hit_test_fill_device_json(
        json: &str,
        matrix: &str,
        x: f64,
        y: f64,
    ) -> Result<bool, JsValue> {
        let node = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let matrix =
            serde_json::from_str(matrix).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        hit_test_fill_device(&node, math::Point::new(x, y), matrix)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn hit_test_device_f64(
        json: &str,
        m0: f64,
        m1: f64,
        m2: f64,
        m3: f64,
        m4: f64,
        m5: f64,
        x: f64,
        y: f64,
        tolerance: f64,
    ) -> Result<bool, JsValue> {
        let node = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        hit_test_device(
            &node,
            math::Point::new(x, y),
            math::Transform([m0, m1, m2, m3, m4, m5]),
            tolerance,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn hit_test_fill_device_f64(
        json: &str,
        m0: f64,
        m1: f64,
        m2: f64,
        m3: f64,
        m4: f64,
        m5: f64,
        x: f64,
        y: f64,
    ) -> Result<bool, JsValue> {
        let node = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        hit_test_fill_device(
            &node,
            math::Point::new(x, y),
            math::Transform([m0, m1, m2, m3, m4, m5]),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn hit_test_json(json: &str, x: f64, y: f64, tolerance: f64) -> Result<bool, JsValue> {
        let node = serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        hit_test(&node, math::Point::new(x, y), tolerance).map_err(|e| JsValue::from_str(&e))
    }
    /// Encode a validated document as the versioned binary format.
    /// The authored JSON value is retained, including ignored fields, explicit
    /// nulls and extension payloads. No GraphApi session is involved.
    #[wasm_bindgen]
    pub fn binfmt_encode(document_json: &str) -> Result<Vec<u8>, JsValue> {
        crate::binfmt::encode_authored_json(document_json).map_err(|e| JsValue::from_str(&e))
    }
    /// Decode binary document bytes back to the authored JSON value. Checksum,
    /// format and document-validation errors surface instead of partial files.
    #[wasm_bindgen]
    pub fn binfmt_decode(bytes: &[u8]) -> Result<String, JsValue> {
        crate::binfmt::decode_authored_json(bytes).map_err(|e| JsValue::from_str(&e))
    }

    /// Handle-based editing surface: nodes, facets, ops, undo and tiles
    /// without per-call JSON shuttling.
    #[wasm_bindgen]
    pub struct GraphApi {
        inner: graph_api::GraphApi,
    }

    #[wasm_bindgen]
    impl GraphApi {
        #[wasm_bindgen(constructor)]
        pub fn new(document_json: &str) -> Result<GraphApi, JsValue> {
            graph_api::GraphApi::new(document_json)
                .map(|inner| GraphApi { inner })
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        pub fn document_json(&self) -> String {
            self.inner.document_json()
        }

        pub fn replace_document(&mut self, document_json: &str) -> Result<u32, JsValue> {
            self.inner
                .replace_document(document_json)
                .map(|r| r as u32)
                .map_err(err)
        }

        pub fn replace_document_scoped(
            &mut self,
            document_json: &str,
            scope_json: &str,
        ) -> Result<u32, JsValue> {
            let scope =
                serde_json::from_str(scope_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            self.inner
                .replace_document_scoped(document_json, scope)
                .map(|r| r as u32)
                .map_err(err)
        }

        pub fn append_page_leaf_scoped(
            &mut self,
            page_id: &str,
            index: u32,
            node_json: &str,
            scope_json: &str,
        ) -> Result<(), JsValue> {
            let scope =
                serde_json::from_str(scope_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            self.inner
                .append_page_leaf_scoped(page_id, index as usize, node_json, scope)
                .map_err(err)
        }

        pub fn set_edit_scope_strict(&mut self, strict: bool) {
            self.inner.set_edit_scope_strict(strict);
        }

        pub fn set_document_readonly(&mut self, readonly: bool) {
            self.inner.set_document_readonly(readonly);
        }

        pub fn document_readonly(&self) -> bool {
            self.inner.document_readonly()
        }

        pub fn last_edit_scope_json(&self) -> Result<String, JsValue> {
            serde_json::to_string(&self.inner.last_commit_scope())
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        pub fn node_handle(&mut self, id: &str) -> u32 {
            self.inner.node_handle(id)
        }

        pub fn node_exists(&self, handle: u32) -> bool {
            self.inner.node_exists(handle)
        }

        pub fn node_id(&self, handle: u32) -> Result<String, JsValue> {
            self.inner.node_id_string(handle).map_err(err)
        }

        pub fn node_kind(&self, handle: u32) -> Result<String, JsValue> {
            self.inner.node_kind(handle).map_err(err)
        }

        pub fn node_name(&self, handle: u32) -> Result<String, JsValue> {
            self.inner.node_name(handle).map_err(err)
        }

        pub fn node_children(&mut self, handle: u32) -> Result<Vec<u32>, JsValue> {
            self.inner.node_children(handle).map_err(err)
        }

        pub fn node_parent(&mut self, handle: u32) -> Result<u32, JsValue> {
            self.inner.node_parent(handle).map_err(err)
        }

        pub fn find_containing_page(&mut self, handle: u32) -> Result<u32, JsValue> {
            self.inner.find_containing_page(handle).map_err(err)
        }

        pub fn node_transform(&self, handle: u32) -> Result<Vec<f64>, JsValue> {
            Ok(self.inner.node_transform(handle).map_err(err)?.to_vec())
        }

        pub fn node_visible(&self, handle: u32) -> Result<bool, JsValue> {
            self.inner.node_visible(handle).map_err(err)
        }

        pub fn node_opacity(&self, handle: u32) -> Result<f64, JsValue> {
            self.inner.node_opacity(handle).map_err(err)
        }

        pub fn set_name(&mut self, handle: u32, name: &str) -> Result<(), JsValue> {
            self.inner.set_name(handle, name).map_err(err)
        }

        pub fn set_visible(&mut self, handle: u32, visible: bool) -> Result<(), JsValue> {
            self.inner.set_visible(handle, visible).map_err(err)
        }

        pub fn set_opacity(&mut self, handle: u32, opacity: f64) -> Result<(), JsValue> {
            self.inner.set_opacity(handle, opacity).map_err(err)
        }

        pub fn set_transform(
            &mut self,
            handle: u32,
            a: f64,
            b: f64,
            c: f64,
            d: f64,
            tx: f64,
            ty: f64,
        ) -> Result<(), JsValue> {
            self.inner
                .set_transform(handle, [a, b, c, d, tx, ty])
                .map_err(err)
        }

        pub fn resize(&mut self, handle: u32, width: f64, height: f64) -> Result<(), JsValue> {
            self.inner.resize(handle, width, height).map_err(err)
        }

        pub fn apply_scale_transform(&mut self, handle: u32, factor: f64) -> Result<(), JsValue> {
            self.inner
                .apply_scale_transform(handle, factor)
                .map_err(err)
        }

        pub fn apply_scale_transform_scoped(
            &mut self,
            handle: u32,
            factor: f64,
            scope_json: &str,
        ) -> Result<(), JsValue> {
            let scope =
                serde_json::from_str(scope_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let token = self.inner.open_edit_scope(scope);
            let result = self.inner.apply_scale_transform(handle, factor);
            self.inner.close_edit_scope(token).map_err(err)?;
            result.map_err(err)
        }

        pub fn facet_kinds(&self, handle: u32) -> Result<Vec<String>, JsValue> {
            self.inner.facet_kinds(handle).map_err(err)
        }

        pub fn facet_json(&self, handle: u32, kind: &str) -> Result<Option<String>, JsValue> {
            self.inner.facet_json(handle, kind).map_err(err)
        }

        pub fn facet_capabilities_json(&self, handle: u32) -> Result<String, JsValue> {
            self.inner.facet_capabilities_json(handle).map_err(err)
        }

        pub fn apply_facet_json(
            &mut self,
            handle: u32,
            kind: &str,
            json: &str,
        ) -> Result<(), JsValue> {
            self.inner.apply_facet_json(handle, kind, json).map_err(err)
        }

        pub fn undo(&mut self) -> Result<bool, JsValue> {
            self.inner.undo().map_err(err)
        }

        pub fn redo(&mut self) -> Result<bool, JsValue> {
            self.inner.redo().map_err(err)
        }

        pub fn undo_depth(&self) -> u32 {
            self.inner.undo_depth() as u32
        }

        pub fn redo_depth(&self) -> u32 {
            self.inner.redo_depth() as u32
        }

        pub fn apply_ops_json(&mut self, json: &str) -> Result<(), JsValue> {
            self.inner.apply_ops_json(json).map_err(err)
        }

        pub fn ops_frame(&self, json: &str, revision: u32, lz4: bool) -> Result<Vec<u8>, JsValue> {
            self.inner
                .ops_frame(json, revision as u64, lz4)
                .map_err(err)
        }

        pub fn decode_ops_frame(&self, bytes: &[u8], lz4: bool) -> Result<Vec<String>, JsValue> {
            let (revision, json) = self.inner.decode_ops_frame(bytes, lz4).map_err(err)?;
            Ok(vec![revision.to_string(), json])
        }

        pub fn export_binary(&self) -> Vec<u8> {
            self.inner.export_binary()
        }

        pub fn import_binary(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
            self.inner.import_binary(bytes).map_err(err)
        }

        pub fn import_binary_scoped(
            &mut self,
            bytes: &[u8],
            scope_json: &str,
        ) -> Result<(), JsValue> {
            let scope =
                serde_json::from_str(scope_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let token = self.inner.open_edit_scope(scope);
            let result = self.inner.import_binary(bytes);
            self.inner.close_edit_scope(token).map_err(err)?;
            result.map_err(err)
        }

        pub fn level_for_zoom(zoom: f64) -> i32 {
            graph_api::GraphApi::level_for_zoom(zoom)
        }

        pub fn tile_handle(&mut self, level: i32, x: i32, y: i32) -> u32 {
            self.inner.tile_handle(level, x, y)
        }

        pub fn tile_viewport(&self, handle: u32) -> Result<Vec<i32>, JsValue> {
            let r = self.inner.tile_viewport(handle).map_err(err)?;
            Ok(vec![r.x, r.y, r.w, r.h])
        }

        pub fn tile_scissor_for_clear(&self, handle: u32) -> Result<Vec<i32>, JsValue> {
            let r = self.inner.tile_scissor_for_clear(handle).map_err(err)?;
            Ok(vec![r.x, r.y, r.w, r.h])
        }

        pub fn tile_uv_rect(&self, handle: u32) -> Result<Vec<f64>, JsValue> {
            Ok(self.inner.tile_uv_rect(handle).map_err(err)?.to_vec())
        }

        pub fn tile_needs_color_clear(&self, handle: u32) -> Result<bool, JsValue> {
            self.inner.tile_needs_color_clear(handle).map_err(err)
        }

        pub fn tile_to_node(&self, level: i32, x: i32, y: i32) -> Vec<f64> {
            self.inner.tile_to_node(level, x, y).to_vec()
        }

        pub fn tile_release(&mut self, handle: u32) -> bool {
            self.inner.tile_release(handle)
        }

        pub fn tiles_for_rect(
            &mut self,
            level: i32,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            pad: i32,
        ) -> Vec<u32> {
            self.inner.tiles_for_rect(level, x, y, w, h, pad)
        }
    }

    #[wasm_bindgen]
    pub fn raster_tile_addresses_json(
        bounds: &[f64],
        zoom: f64,
        limit: usize,
        phase: &[f64],
    ) -> Result<String, JsValue> {
        let bounds: [f64; 4] = bounds
            .try_into()
            .map_err(|_| JsValue::from_str("Expected four bounds values"))?;
        let phase: [f64; 2] = phase
            .try_into()
            .map_err(|_| JsValue::from_str("Expected two phase values"))?;
        let plan = tile_stack::raster_addresses(bounds, zoom, limit, phase)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&plan).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// One packed zoom/pan refine decision. Callers pass facts; this does not
    /// parse JSON and does not release a texture a presented frame still samples.
    #[wasm_bindgen]
    pub fn zoom_refine_select(
        flags: u32,
        exact_missing: f64,
        overview_candidates: u32,
        prefetch_missing: u32,
        optional_delay_ms: f64,
        raster_scale: f64,
        shown_count: u32,
        tile_count: u32,
        cold_budget: u32,
        source_nodes: u32,
        source_width: f64,
        source_height: f64,
    ) -> u32 {
        zoom_refine_schedule::select_packed(
            flags,
            exact_missing,
            overview_candidates,
            prefetch_missing,
            optional_delay_ms,
            raster_scale,
            shown_count,
            tile_count,
            cold_budget,
            source_nodes,
            source_width,
            source_height,
        )
    }

    /// Packed preview admission. Bit 4 and bit 5 stay clear: cancellation does
    /// not release a resource the presenter still samples.
    #[wasm_bindgen]
    pub fn zoom_refine_admit(flags: u32) -> u32 {
        zoom_refine_schedule::admit_packed(flags)
    }

    /// Offline sRGB SVG approximation, requested explicitly by the caller.
    #[wasm_bindgen]
    pub fn svg_perceptual_stops_json(paint: &str) -> Result<String, JsValue> {
        if paint.len() > 65536 {
            return Err(JsValue::from_str("Oversized SVG ramp"));
        }
        let paint: scene::Paint =
            serde_json::from_str(paint).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let stops = crate::svg_gradient::stops(&paint).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&stops).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// A full Sketch import can be larger than the browser's maximum
    /// string. Transfer one node at a time and release its Rust allocation
    /// immediately. The JS document is published only after the last node.
    #[wasm_bindgen]
    pub fn import_sketch_document(bytes: &[u8]) -> Result<JsValue, JsValue> {
        let mut report =
            interop::import_sketch_report(bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let nodes = std::mem::take(&mut report.document.nodes);
        let parse = |json: Result<String, serde_json::Error>| {
            js_sys::JSON::parse(&json.map_err(|e| JsValue::from_str(&e.to_string()))?)
        };
        let result = parse(serde_json::to_string(&report))?;
        let document = js_sys::Reflect::get(&result, &"document".into())?;
        let entries = Array::new();
        for (id, node) in nodes {
            let value = parse(serde_json::to_string(&node))?;
            entries.push(&Array::of2(&JsValue::from_str(&id), &value));
        }
        let table = js_sys::Object::from_entries(&entries)?;
        if !js_sys::Reflect::set(&document, &"nodes".into(), &table)? {
            return Err(JsValue::from_str(
                "Sketch layer table could not be installed",
            ));
        }
        Ok(result)
    }

    #[wasm_bindgen]
    pub fn import_sketch_json(bytes: &[u8]) -> Result<String, JsValue> {
        let report =
            interop::import_sketch_report(bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn import_sketch_library_json(bytes: &[u8]) -> Result<String, JsValue> {
        let report = interop::import_sketch_library_report(bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Attach local .sketch libraries by symbol/style ID, then admit. Each
    /// library is a Uint8Array. Missing IDs stay blocked; names are not guessed.
    #[wasm_bindgen]
    pub fn import_sketch_with_libraries_json(
        bytes: &[u8],
        libraries: Array,
    ) -> Result<String, JsValue> {
        if libraries.length() == 0 || libraries.length() > 8 {
            return Err(JsValue::from_str("打开前请附上 1 到 8 个本地 .sketch 库"));
        }
        let mut owned = Vec::with_capacity(libraries.length() as usize);
        for value in libraries.iter() {
            if !value.is_instance_of::<Uint8Array>() {
                return Err(JsValue::from_str("Sketch 库必须是未解码的文件字节"));
            }
            owned.push(Uint8Array::new(&value).to_vec());
        }
        let refs: Vec<&[u8]> = owned.iter().map(Vec::as_slice).collect();
        let report = interop::import_sketch_report_with_libraries(bytes, &refs)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Compatibility export uses the same document admission and codec on both hosts.
    #[wasm_bindgen]
    pub fn export_sketch_json(json: &str) -> Result<Vec<u8>, JsValue> {
        crate::validate_document_json(json).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        interop::export_sketch(&document).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Export the archive together with the bounded per-layer lossy notices
    /// (`Sketch: <note>`) the encoder recorded, matching re-import warnings.
    #[wasm_bindgen]
    pub fn export_sketch_report_json(json: &str) -> Result<js_sys::Array, JsValue> {
        crate::validate_document_json(json).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (bytes, notes) = interop::export_sketch_report(&document)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let bytes = js_sys::Uint8Array::from(bytes.as_slice());
        let warnings: js_sys::Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
        Ok(js_sys::Array::of2(bytes.as_ref(), warnings.as_ref()))
    }

    /// Explicit vector-baking Sketch export: converts parametric arcs, rounded
    /// ovals and scaled/sheared/fill-plus-stroke topology to editable vectors.
    /// The default export keeps refusing; the caller chooses this path.
    #[wasm_bindgen]
    pub fn export_sketch_baked_json(json: &str) -> Result<js_sys::Array, JsValue> {
        crate::validate_document_json(json).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (bytes, baked) = interop::export_sketch_baked(&document)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let bytes = js_sys::Uint8Array::from(bytes.as_slice());
        let count = JsValue::from_f64(baked as f64);
        Ok(js_sys::Array::of2(bytes.as_ref(), count.as_ref()))
    }

    /// Explicit appearance-preserving export with per-layer rasterization diagnostics.
    #[wasm_bindgen]
    pub fn export_sketch_image_appearance_json(json: &str) -> Result<js_sys::Array, JsValue> {
        crate::validate_document_json(json).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (bytes, diagnostics) = interop::export_sketch_preserve_image_appearance(&document)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let diagnostics =
            serde_json::to_string(&diagnostics).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let bytes = js_sys::Uint8Array::from(bytes.as_slice());
        Ok(js_sys::Array::of2(
            bytes.as_ref(),
            JsValue::from_str(&diagnostics).as_ref(),
        ))
    }

    /// Bind the known FIG variable-weight slots to the imported faces and ranges.
    #[wasm_bindgen]
    pub fn fig_weight_slots_json(input: &str) -> Result<String, JsValue> {
        fig::weight::WeightSlots::bind_json(input).map_err(|e| JsValue::from_str(&e))
    }

    /// Native `.fig` archive export from an authored Futureox document.
    #[wasm_bindgen]
    pub fn export_fig_json(
        json: &str,
        page_id: Option<String>,
        preview_font: Option<Vec<u8>>,
    ) -> Result<Vec<u8>, JsValue> {
        encode_fig_json(json, page_id.as_deref(), preview_font.as_deref())
            .map(|(bytes, _, _)| bytes)
    }

    /// Pair the archive with the export-preset formats omitted by its encoder
    /// and the names of authored settings the archive cannot carry.
    #[wasm_bindgen]
    pub fn export_fig_report_json(
        json: &str,
        page_id: Option<String>,
        preview_font: Option<Vec<u8>>,
    ) -> Result<js_sys::Array, JsValue> {
        export_fig_report_array(json, page_id.as_deref(), preview_font.as_deref())
    }

    /// Same report with cooperative cancellation through a JS probe.
    #[wasm_bindgen]
    pub fn export_fig_report_json_cancellable(
        json: &str,
        page_id: Option<String>,
        preview_font: Option<Vec<u8>>,
        probe: js_sys::Function,
    ) -> Result<js_sys::Array, JsValue> {
        crate::render_cancellation::with_probe(throttled_js_probe(probe), || {
            export_fig_report_array(json, page_id.as_deref(), preview_font.as_deref())
        })
    }

    fn export_fig_report_array(
        json: &str,
        page_id: Option<&str>,
        preview_font: Option<&[u8]>,
    ) -> Result<js_sys::Array, JsValue> {
        let (bytes, omitted, notes) = encode_fig_json(json, page_id, preview_font)?;
        let formats: js_sys::Array = omitted
            .iter()
            .map(|format| JsValue::from_str(format))
            .collect();
        let fidelity: js_sys::Array = notes.iter().map(|note| JsValue::from_str(note)).collect();
        let bytes = js_sys::Uint8Array::from(bytes.as_slice());
        Ok(js_sys::Array::of3(
            bytes.as_ref(),
            formats.as_ref(),
            fidelity.as_ref(),
        ))
    }

    /// Explicit compatibility `.fig` export. Returns the archive, omitted
    /// preset formats, fidelity notes and the discarded-feature notes.
    #[wasm_bindgen]
    pub fn export_fig_relaxed_report_json(
        json: &str,
        page_id: Option<String>,
        preview_font: Option<Vec<u8>>,
    ) -> Result<js_sys::Array, JsValue> {
        export_fig_relaxed_report_array(json, page_id.as_deref(), preview_font.as_deref())
    }

    /// Same compatibility report with cooperative cancellation through a JS probe.
    #[wasm_bindgen]
    pub fn export_fig_relaxed_report_json_cancellable(
        json: &str,
        page_id: Option<String>,
        preview_font: Option<Vec<u8>>,
        probe: js_sys::Function,
    ) -> Result<js_sys::Array, JsValue> {
        crate::render_cancellation::with_probe(throttled_js_probe(probe), || {
            export_fig_relaxed_report_array(json, page_id.as_deref(), preview_font.as_deref())
        })
    }

    fn export_fig_relaxed_report_array(
        json: &str,
        page_id: Option<&str>,
        preview_font: Option<&[u8]>,
    ) -> Result<js_sys::Array, JsValue> {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let limit = 32 * 1024 * 1024;
        let font = preview_font.filter(|font| json.len() <= limit && font.len() <= limit);
        let (bytes, omitted, notes, discarded) =
            fig::export_fig_relaxed_owned(document, page_id, font)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let bytes = js_sys::Uint8Array::from(bytes.as_slice());
        let formats = js_sys::Array::new();
        for format in &omitted {
            formats.push(&JsValue::from_str(format));
        }
        let fidelity = js_sys::Array::new();
        for note in &notes {
            fidelity.push(&JsValue::from_str(note));
        }
        let discarded_array = js_sys::Array::new();
        for note in &discarded {
            discarded_array.push(&JsValue::from_str(note));
        }
        let result = js_sys::Array::new();
        result.push(bytes.as_ref());
        result.push(formats.as_ref());
        result.push(fidelity.as_ref());
        result.push(discarded_array.as_ref());
        Ok(result)
    }

    fn encode_fig_json(
        json: &str,
        page_id: Option<&str>,
        preview_font: Option<&[u8]>,
    ) -> Result<
        (
            Vec<u8>,
            std::collections::BTreeSet<String>,
            std::collections::BTreeSet<String>,
        ),
        JsValue,
    > {
        capacity::check_document_bytes(json.len()).map_err(|e| JsValue::from_str(&e))?;
        let document: scene::Document =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        // The archive can contain a small navigation preview. Its budget
        // is separate from the existing limits on the actual document.
        let limit = 32 * 1024 * 1024;
        let font = preview_font.filter(|font| json.len() <= limit && font.len() <= limit);
        fig::export_fig_owned(document, page_id, font)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn import_pdf_json(bytes: &[u8]) -> Result<String, JsValue> {
        #[cfg(feature = "pdf-interop")]
        {
            crate::pdf_import::import_pdf(bytes)
                .map(|doc| serde_json::to_string(&doc).expect("validated document"))
                .map_err(|e| JsValue::from_str(&e))
        }
        #[cfg(not(feature = "pdf-interop"))]
        {
            let _ = bytes;
            Err(JsValue::from_str(
                "PDF import is disabled in this kernel build",
            ))
        }
    }

    #[wasm_bindgen]
    pub fn import_pdf_report_json(bytes: &[u8]) -> Result<String, JsValue> {
        #[cfg(feature = "pdf-interop")]
        {
            let report =
                crate::pdf_import::import_pdf_report(bytes).map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&report).map_err(|e| JsValue::from_str(&e.to_string()))
        }
        #[cfg(not(feature = "pdf-interop"))]
        {
            let _ = bytes;
            Err(JsValue::from_str(
                "PDF import is disabled in this kernel build",
            ))
        }
    }

    #[wasm_bindgen]
    pub fn font_variation_axes_json(bytes: &[u8]) -> Result<String, JsValue> {
        let value = crate::font::font_variation_axes(bytes).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&value).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn lod_bucket_scale(scale: f64) -> f64 {
        tile_stack::lod_bucket_scale(scale)
    }

    #[wasm_bindgen]
    pub fn exact_bucket_scale(scale: f64) -> f64 {
        tile_stack::exact_bucket_scale(scale)
    }

    /// Smart-guide snapping for the canvas move gesture. Rectangles arrive as
    /// flat [x,y,w,h] world f64 arrays; `parent` is the immediate container and
    /// `siblings` every other snap target, concatenated 4-by-4. Ruler guides participate
    /// as zero-width/zero-height rectangles. Returns
    /// {"dx":f64,"dy":f64,"guides":[null|{"axis":"x"|"y","position":f64,
    /// "start":f64,"end":f64},…]} and fails closed on malformed input.
    #[wasm_bindgen]
    pub fn smart_guides_snap(
        moving: &[f64],
        parent: Option<Vec<f64>>,
        siblings: &[f64],
        threshold: f64,
    ) -> String {
        let fail_closed = serde_json::json!({"dx": 0., "dy": 0., "guides": [null, null]});
        let Some(moving) = guide_rect(moving) else {
            return fail_closed.to_string();
        };
        let parent = parent.as_deref().and_then(guide_rect);
        let targets: Vec<_> = siblings.chunks(4).filter_map(guide_rect).collect();
        let snap = smart_guides::snap_world(moving, parent, &targets, threshold);
        guide_json(snap, None)
    }

    /// Zero-JSON binary 30-`f64` packet fast path for `smart_guides_snap`.
    #[wasm_bindgen]
    pub fn smart_guides_snap_f64(
        moving: &[f64],
        parent: Option<Vec<f64>>,
        siblings: &[f64],
        threshold: f64,
    ) -> Vec<f64> {
        let Some(moving) = guide_rect(moving) else {
            return vec![0.0; 30];
        };
        let parent = parent.as_deref().and_then(guide_rect);
        let targets: Vec<_> = siblings.chunks(4).filter_map(guide_rect).collect();
        let snap = smart_guides::snap_world(moving, parent, &targets, threshold);
        smart_guides::encode_snap_packet30(&snap, None).to_vec()
    }

    fn guide_rect(flat: &[f64]) -> Option<smart_guides::WorldRect> {
        let v: [f64; 4] = flat.try_into().ok()?;
        if !v.iter().all(|n| n.is_finite()) || v[2] < 0. || v[3] < 0. {
            return None;
        }
        Some(smart_guides::WorldRect {
            x: v[0],
            y: v[1],
            w: v[2],
            h: v[3],
        })
    }

    fn guide_json(
        snap: smart_guides::Snap,
        gaps: Option<[Option<smart_guides::GapPair>; 2]>,
    ) -> String {
        let guide = |g: Option<smart_guides::Guide>| match g {
            Some(g) => serde_json::json!({
                "axis": if matches!(g.axis, smart_guides::Axis::X) { "x" } else { "y" },
                "position": g.position,
                "start": g.start,
                "end": g.end,
            }),
            None => serde_json::Value::Null,
        };
        let mut result = serde_json::json!({
            "dx": snap.dx,
            "dy": snap.dy,
            "guides": [guide(snap.guides[0]), guide(snap.guides[1])],
            "targetSpans": snap.target_spans,
        });
        if let Some(lines) = gaps.filter(|lines| lines.iter().any(Option::is_some)) {
            result["gaps"] = serde_json::json!(lines);
        }
        result.to_string()
    }

    #[wasm_bindgen]
    pub struct SmartGuidesIndex {
        inner: smart_guides::Index,
        spacing: Option<smart_guides::SpacingIndex>,
    }
    #[wasm_bindgen]
    impl SmartGuidesIndex {
        #[wasm_bindgen(constructor)]
        pub fn new(
            parent: Option<Vec<f64>>,
            siblings: &[f64],
            spacing_targets: Option<Vec<f64>>,
        ) -> SmartGuidesIndex {
            let parent = parent.as_deref().and_then(guide_rect);
            let targets: Vec<_> = siblings.chunks(4).filter_map(guide_rect).collect();
            Self {
                inner: smart_guides::Index::new_world(parent, &targets),
                spacing: spacing_targets.map(|flat| {
                    let rects: Vec<_> = flat.chunks(4).filter_map(guide_rect).collect();
                    smart_guides::SpacingIndex::new(&rects)
                }),
            }
        }
        pub fn snap(&self, moving: &[f64], threshold: f64) -> String {
            let Some(moving) = guide_rect(moving) else {
                return guide_json(smart_guides::Snap::default(), None);
            };
            let edges = self.inner.snap(moving, threshold);
            if let Some(spacing) = &self.spacing {
                let (result, gaps) = spacing.snap(moving, threshold, edges);
                return guide_json(result, Some(gaps));
            }
            guide_json(edges, None)
        }
        /// Zero-JSON binary 30-`f64` packet fast path for 120Hz/240Hz drag snapping.
        pub fn snap_f64(&self, moving: &[f64], threshold: f64) -> Vec<f64> {
            let Some(moving) = guide_rect(moving) else {
                return vec![0.0; 30];
            };
            let edges = self.inner.snap(moving, threshold);
            if let Some(spacing) = &self.spacing {
                let (result, gaps) = spacing.snap(moving, threshold, edges);
                return smart_guides::encode_snap_packet30(&result, Some(gaps)).to_vec();
            }
            smart_guides::encode_snap_packet30(&edges, None).to_vec()
        }
    }

    #[wasm_bindgen]
    pub struct ShortcutApi {
        inner: shortcuts::ShortcutTable,
    }
    #[wasm_bindgen]
    impl ShortcutApi {
        #[wasm_bindgen(constructor)]
        pub fn new(json: &str) -> Result<ShortcutApi, JsValue> {
            Ok(Self {
                inner: shortcuts::ShortcutTable::parse(json)
                    .map_err(|e| JsValue::from_str(&e.to_string()))?,
            })
        }
        pub fn actions(&self, combo: &str, os: &str) -> Vec<String> {
            self.inner.actions_for_combo(combo, os)
        }
        pub fn display(&self, action: &str, os: &str, layout: Option<String>) -> Option<String> {
            self.inner.display(action, os, layout.as_deref())
        }
    }

    #[wasm_bindgen]
    pub fn inferred_layout_json(document_json: &str, frame_id: &str) -> Result<String, JsValue> {
        let doc: scene::Document =
            serde_json::from_str(document_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&animation_plan_wrap(&doc, frame_id))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn resize_mesh_gradient_json(
        mesh: &str,
        rows: usize,
        columns: usize,
        color_settings: Option<String>,
    ) -> Result<String, JsValue> {
        let parse_error = |error: serde_json::Error| JsValue::from_str(&error.to_string());
        let mesh: crate::mesh_gradient::MeshGradient =
            serde_json::from_str(mesh).map_err(parse_error)?;
        let settings = color_settings
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(parse_error)?;
        let resized = mesh
            .resized(rows, columns, settings)
            .map_err(|error| JsValue::from_str(&error))?;
        serde_json::to_string(&resized).map_err(parse_error)
    }

    #[wasm_bindgen]
    pub fn inferred_hierarchy_json(
        document_json: &str,
        ids_json: &str,
        container_json: Option<String>,
    ) -> Result<String, JsValue> {
        let doc: scene::Document =
            serde_json::from_str(document_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let ids: Vec<String> =
            serde_json::from_str(ids_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let container: Option<[f64; 2]> = match container_json {
            Some(raw) if !raw.trim().is_empty() => {
                Some(serde_json::from_str(&raw).map_err(|e| JsValue::from_str(&e.to_string()))?)
            }
            _ => None,
        };
        serde_json::to_string(&inferred_layout::infer_hierarchy(&doc, &ids, container))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    fn animation_plan_wrap(
        doc: &scene::Document,
        frame_id: &str,
    ) -> inferred_layout::InferredLayout {
        inferred_layout::infer(doc, frame_id)
    }

    /// Layout-grid track packing: row/column sizes -> axis payload and lit
    /// spans (the shader's section predicate, evaluated on the CPU side).
    #[wasm_bindgen]
    pub fn layout_grid_frame_json(document: &str, frame: &str) -> Result<String, JsValue> {
        let doc: scene::Document =
            serde_json::from_str(document).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (cols, rows) = layout::grid_tracks(&doc, frame).map_err(|e| JsValue::from_str(&e))?;
        let l = doc.nodes[frame].layout.as_ref().unwrap();
        pack_grid_frame(cols, rows, l)
    }

    #[wasm_bindgen]
    pub fn layout_grid_projection_json(boxes: &str, frame: &str) -> Result<String, JsValue> {
        capacity::check_document_bytes(boxes.len()).map_err(|e| JsValue::from_str(&e))?;
        let nodes = serde_json::from_str(boxes).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (cols, rows, layout) =
            layout::projected_grid_tracks(nodes, frame).map_err(|e| JsValue::from_str(&e))?;
        pack_grid_frame(cols, rows, &layout)
    }

    fn pack_grid_frame(
        cols: Vec<f64>,
        rows: Vec<f64>,
        l: &layout::Layout,
    ) -> Result<String, JsValue> {
        let pack = |sizes: Vec<f64>, gap: f64| {
            let mut tracks = Vec::new();
            for (i, size) in sizes.into_iter().enumerate() {
                if i > 0 {
                    tracks.push(gap);
                }
                tracks.push(size);
            }
            layout_grid::tracks_to_spans(&tracks).1
        };
        serde_json::to_string(&serde_json::json!({ "cols": pack(cols, l.gap), "rows": pack(rows, l.line_gap), "padding": l.padding }))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn layout_grid_tracks_json(tracks_json: &str) -> Result<String, JsValue> {
        let tracks: Vec<f64> =
            serde_json::from_str(tracks_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let (axis, spans) = layout_grid::tracks_to_spans(&tracks);
        serde_json::to_string(&(axis, spans)).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn fig_boolean_outline_key_json(
        node: &str,
        children: &str,
    ) -> Result<Option<String>, JsValue> {
        let node = serde_json::from_str(node).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        let children: Vec<scene::Node> =
            serde_json::from_str(children).map_err(|e| JsValue::from_str(&format!("{e}")))?;
        Ok(curve_boolean::fig_outline_key(
            &node,
            &children.iter().collect::<Vec<_>>(),
        ))
    }

    #[wasm_bindgen]
    pub fn authored_grid_spans_json(grid_json: &str, extent: f64) -> Result<String, JsValue> {
        let grid: scene::LayoutGrid =
            serde_json::from_str(grid_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        if !extent.is_finite() || !(0. ..=1e7).contains(&extent) {
            return Err(JsValue::from_str("Invalid layout grid extent"));
        }
        grid.validate(Some(&color::ColorSettings::default()))
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&grid.spans(extent)).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Uniform pack for the one-pass GPU gradient-blur composite (shared
    /// WGSL mode 46): affine strength-field coefficients derived in f64,
    /// followed by the counts and the smooth-tier flag.
    /// `[a, b, c, smooth, startCount, endCount]`.
    #[wasm_bindgen]
    pub fn gradient_blur_composite_uniforms(
        rect_json: &str,
        matrix: &[f64],
        params_json: &str,
    ) -> Result<Vec<f32>, JsValue> {
        let r: math::Rect =
            serde_json::from_str(rect_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid gradient matrix"))?;
        let params: scene::GradientBlurParameters =
            serde_json::from_str(params_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let effect: scene::Effect = serde_json::from_value(
            serde_json::json!({"kind":"blur","color":"#000000","gradientBlur":params}),
        )
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
        effect
            .validate_material()
            .map_err(|e| JsValue::from_str(&e))?;
        let inverse = math::Transform(matrix)
            .inverse_composed(r)
            .map_err(|e| JsValue::from_str(&e))?;
        let field = gradient_blur::CompositeField::new(&inverse, &params);
        Ok(vec![
            field.a,
            field.b,
            field.c,
            f32::from(field.smooth),
            field.start_count,
            field.end_count,
        ])
    }

    #[wasm_bindgen]
    pub fn sketch_blur_ramp_uniforms(
        rect_json: &str,
        matrix: &[f64],
        params_json: &str,
    ) -> Result<Vec<f32>, JsValue> {
        let rect =
            serde_json::from_str(rect_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let matrix = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid gradient matrix"))?;
        let params: scene::GradientBlurParameters =
            serde_json::from_str(params_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let effect: scene::Effect = serde_json::from_value(serde_json::json!({
            "kind": "gaussian-blur", "color": "#000000", "gradientBlur": params
        }))
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
        effect
            .validate_material()
            .map_err(|error| JsValue::from_str(&error))?;
        let gradient = effect
            .gradient_blur
            .as_ref()
            .ok_or_else(|| JsValue::from_str("Missing blur ramp"))?;
        sketch_progressive_blur::uniforms(gradient, math::Transform(matrix), rect)
            .map_err(|error| JsValue::from_str(&error))
    }

    #[wasm_bindgen]
    pub fn sketch_blur_plate_filter(level: f32, backdrop: bool) -> Vec<f32> {
        sketch_progressive_blur::plate_filter(level, backdrop)
    }

    /// Schedule fixed optical plates for Sketch progressive
    /// blurs on WebGPU (`[sharp_start, sharp_end, 0.0, ...levels]`), or an
    /// empty vector when single-chain box passes suffice.
    #[wasm_bindgen]
    pub fn sketch_blur_radial_plate_schedule(
        field: &[f32],
        sigma: f32,
        clamp_edges: bool,
        preserves_sharp: bool,
    ) -> Vec<f32> {
        match sketch_shadow_optics::gpu_radial_plate_schedule(
            field,
            sigma,
            clamp_edges,
            preserves_sharp,
        ) {
            Some((levels, [sharp_start, sharp_end])) => {
                let mut out = Vec::with_capacity(2 + levels.len());
                out.push(sharp_start);
                out.push(sharp_end);
                out.extend(levels);
                out
            }
            None => Vec::new(),
        }
    }

    /// Gradient-blur single-pixel evaluation: strength + blend weights +
    /// composite of blurred/sharp samples at one point.
    #[wasm_bindgen]
    pub fn gradient_blur_composite_rgba(
        rect_json: &str,
        matrix: &[f64],
        params_json: &str,
        sharp: &[f32],
        blurred: &[f32],
        byte_surface: bool,
    ) -> Result<Vec<f32>, JsValue> {
        let r: math::Rect =
            serde_json::from_str(rect_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let matrix: [f64; 6] = matrix
            .try_into()
            .map_err(|_| JsValue::from_str("Invalid gradient matrix"))?;
        let params: scene::GradientBlurParameters =
            serde_json::from_str(params_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let effect: scene::Effect = serde_json::from_value(
            serde_json::json!({"kind":"blur","color":"#000000","gradientBlur":params}),
        )
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
        effect
            .validate_material()
            .map_err(|e| JsValue::from_str(&e))?;
        if r.w as u64 * r.h as u64 > 8_388_608
            || sharp.len() != r.w as usize * r.h as usize * 4
            || blurred.len() != sharp.len()
            || sharp.iter().chain(blurred).any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("Invalid gradient surfaces"));
        }
        let mut a = blend::Surface::new(r).map_err(|e| JsValue::from_str(&e))?;
        let mut b = blend::Surface::new(r).map_err(|e| JsValue::from_str(&e))?;
        for (p, v) in a.pixels.iter_mut().zip(sharp.chunks_exact(4)) {
            p.0.copy_from_slice(v);
        }
        for (p, v) in b.pixels.iter_mut().zip(blurred.chunks_exact(4)) {
            p.0.copy_from_slice(v);
        }
        let inverse = math::Transform(matrix)
            .inverse_composed(r)
            .map_err(|e| JsValue::from_str(&e))?;
        effects::gradient_blur_composite(&mut a, &b, &inverse, &params);
        if byte_surface {
            a.quantize_rgba8();
        }
        Ok(a.pixels.into_iter().flat_map(|p| p.0).collect())
    }

    #[wasm_bindgen]
    pub fn gradient_blur_sample(
        x: f64,
        y: f64,
        sx: f64,
        sy: f64,
        ex: f64,
        ey: f64,
        start_count: f64,
        end_count: f64,
        smooth: bool,
        blurred: &[f64],
        sharp: &[f64],
    ) -> Vec<f64> {
        let g = gradient_blur::GradientBlur {
            start: [sx, sy],
            end: [ex, ey],
            start_count,
            end_count,
            tier: if smooth {
                gradient_blur::Tier::Smooth
            } else {
                gradient_blur::Tier::Tight
            },
        };
        let b = g.intensity(x, y);
        let (wb, ws) = g.weights(b);
        let sample = |v: &[f64]| {
            [
                v.first().copied().unwrap_or(0.),
                v.get(1).copied().unwrap_or(0.),
                v.get(2).copied().unwrap_or(0.),
                v.get(3).copied().unwrap_or(0.),
            ]
        };
        let out = g.composite(sample(blurred), sample(sharp), b);
        vec![g.t_at(x, y), b, wb, ws, out[0], out[1], out[2], out[3]]
    }

    #[wasm_bindgen]
    pub fn animation_plan_sample_json(
        document: &str,
        from: &str,
        to: &str,
        progress: f64,
    ) -> Result<String, JsValue> {
        let doc: scene::Document =
            serde_json::from_str(document).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let sampled = animation_plan::PlanTree::sample_document(&doc, from, to, progress)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&sampled).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Animation plan between two scene snapshots (prototype transition):
    /// matched tweens, dissolve sides, magic-move pairs, frame delta.
    #[wasm_bindgen]
    pub fn animation_plan_json(
        old_json: &str,
        new_json: &str,
        old_root: &str,
        new_root: &str,
    ) -> Result<String, JsValue> {
        let old_doc: scene::Document =
            serde_json::from_str(old_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let new_doc: scene::Document =
            serde_json::from_str(new_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let tree = animation_plan::PlanTree::build(&old_doc, &new_doc, old_root, new_root);
        let magic: Vec<(String, [f64; 6], [f64; 6])> = tree
            .get_magic_move_plan()
            .into_iter()
            .map(|(n, a, b)| (n.scene_node_id.clone().unwrap_or_default(), a, b))
            .collect();
        let dissolve_start: Vec<String> = tree
            .for_dissolve_start()
            .iter()
            .map(|n| n.scene_node_id.clone().unwrap_or_default())
            .collect();
        let dissolve_end: Vec<String> = tree
            .for_dissolve_end()
            .iter()
            .map(|n| n.scene_node_id.clone().unwrap_or_default())
            .collect();
        serde_json::to_string(&serde_json::json!({
            "framePairDragTranslationDelta": tree.frame_pair_drag_translation_delta,
            "magicMove": magic,
            "dissolveStart": dissolve_start,
            "dissolveEnd": dissolve_end,
        }))
        .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Stateful Smart-Animate bake session: the wasm entry to the bake
    /// track's cache + in-flight mutex (`SaBakeContext`, native-only until
    /// now). One `bake` per transition, then any number of `sample_json`
    /// ticks served from the held plan without a rebuild — the loop the
    /// stateless `animation_plan_sample_json` cannot express. `.free()` (or
    /// GC finalization) drops the session, releasing the in-flight pair.
    ///
    /// All sessions share one global context — the engine's in-flight list is
    /// likewise instance-global — so replays hit the plan cache across
    /// sessions and overlapping live pairs conflict across preview surfaces.
    /// Wasm is single-threaded; the `Arc<Mutex<_>>` internals stay sound.
    #[wasm_bindgen]
    pub struct AnimationBakeSession {
        inner: animation_bake::SaBakeSession,
    }

    thread_local! {
        static SHARED_BAKE_CONTEXT: animation_bake::SaBakeContext =
            animation_bake::SaBakeContext::new();
    }

    fn bake_conflict_error(conflict: animation_bake::BakeConflict) -> JsValue {
        let error = js_sys::Error::new(conflict.message);
        let set = |key: &str, value: JsValue| {
            let _ = js_sys::Reflect::set(&error, &JsValue::from_str(key), &value);
        };
        let frame_ref = |r: &animation_bake::SaFrameRef| {
            let entry = js_sys::Object::new();
            let _ = js_sys::Reflect::set(
                &entry,
                &JsValue::from_str("frameId"),
                &JsValue::from_str(&r.frame_id),
            );
            let _ = js_sys::Reflect::set(
                &entry,
                &JsValue::from_str("generation"),
                &JsValue::from_f64(r.generation as f64),
            );
            entry
        };
        let pair = |p: &(animation_bake::SaFrameRef, animation_bake::SaFrameRef)| {
            let entry = js_sys::Array::new();
            entry.push(&frame_ref(&p.0));
            entry.push(&frame_ref(&p.1));
            entry
        };
        set("kind", JsValue::from_f64(conflict.kind as f64));
        set("tag", JsValue::from_str(conflict.tag));
        set(
            "source",
            JsValue::from_str(&format!("{}:{}", conflict.source_file, conflict.line)),
        );
        set("requested", pair(&conflict.requested).into());
        set("inFlight", pair(&conflict.in_flight).into());
        error.into()
    }

    #[wasm_bindgen]
    impl AnimationBakeSession {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            Self {
                inner: SHARED_BAKE_CONTEXT
                    .with(|context| animation_bake::SaBakeSession::with_context(context.clone())),
            }
        }

        /// Bake the transition `(old_root, revision) -> (new_root, revision)`
        /// once per playback. Replaces any previous bake (dropping its guard
        /// releases the old pair). `revision` is the document revision — the
        /// cache's version triple — validated like `DocumentHistory.apply`.
        pub fn bake(
            &mut self,
            old_json: &str,
            new_json: &str,
            old_root: &str,
            new_root: &str,
            revision: f64,
        ) -> Result<(), JsValue> {
            if !revision.is_finite()
                || revision < 0.
                || revision.fract() != 0.
                || revision > 9_007_199_254_740_991.
            {
                return Err(JsValue::from_str("Invalid revision"));
            }
            let old_doc: scene::Document =
                serde_json::from_str(old_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            let new_doc: scene::Document =
                serde_json::from_str(new_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
            self.inner
                .bake(&old_doc, &new_doc, old_root, new_root, revision as u64)
                .map_err(bake_conflict_error)
        }

        /// Per-frame sample of the held plan; same JSON shape as
        /// `animation_plan_sample_json` so callers swap transparently.
        pub fn sample_json(&self, progress: f64) -> Result<String, JsValue> {
            let sampled = self
                .inner
                .sample(progress)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&sampled).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        /// Bake-cache telemetry (`{hits, lookups, misses}`) — the wiring's
        /// observability hook.
        pub fn stats_json(&self) -> String {
            serde_json::to_string(&self.inner.stats()).unwrap_or_else(|_| "{}".into())
        }
    }

    fn err(error: graph_api::Error) -> JsValue {
        JsValue::from_str(&error.to_string())
    }
}

pub use futureox_design_geometry::ruler_units::RulerUnit;

pub fn parse_ruler_unit(unit: &str) -> Option<RulerUnit> {
    match unit.trim().to_ascii_lowercase().as_str() {
        "px" | "pixel" | "pixels" => Some(RulerUnit::Pixels),
        "pt" | "point" | "points" => Some(RulerUnit::Points),
        "pc" | "pica" | "picas" => Some(RulerUnit::Picas),
        "mm" | "millimeter" | "millimeters" => Some(RulerUnit::Millimeters),
        "cm" | "centimeter" | "centimeters" => Some(RulerUnit::Centimeters),
        "in" | "inch" | "inches" => Some(RulerUnit::Inches),
        _ => None,
    }
}

pub fn convert_ruler_unit(value: f64, from: RulerUnit, to: RulerUnit) -> f64 {
    to.from_px(from.to_px(value))
}

#[cfg(target_arch = "wasm32")]
mod portable_wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    #[wasm_bindgen]
    pub fn ruler_unit_px_per_unit(unit: &str) -> Result<f64, JsValue> {
        parse_ruler_unit(unit)
            .map(RulerUnit::px_per_unit)
            .ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))
    }
    #[wasm_bindgen]
    pub fn convert_ruler_unit_js(value: f64, from: &str, to: &str) -> Result<f64, JsValue> {
        if !value.is_finite() {
            return Err(JsValue::from_str("Non-finite ruler value"));
        }
        let source =
            parse_ruler_unit(from).ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))?;
        let target =
            parse_ruler_unit(to).ok_or_else(|| JsValue::from_str("Unsupported ruler unit"))?;
        Ok(convert_ruler_unit(value, source, target))
    }
    #[wasm_bindgen]
    pub fn transcode_export_png(png: &[u8], format: &str, scale: f64) -> Result<Vec<u8>, JsValue> {
        export_formats::transcode(png, format, scale).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn transcode_export_png_with_quality(
        png: &[u8],
        format: &str,
        scale: f64,
        quality: u8,
    ) -> Result<Vec<u8>, JsValue> {
        export_formats::transcode_with_quality(png, format, scale, Some(quality))
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn transcode_export_png_with_options(
        png: &[u8],
        format: &str,
        scale: f64,
        quality: u8,
        matte_r: u8,
        matte_g: u8,
        matte_b: u8,
    ) -> Result<Vec<u8>, JsValue> {
        export_formats::transcode_with_options(
            png,
            format,
            scale,
            Some(quality),
            Some([matte_r, matte_g, matte_b]),
        )
        .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn transcode_export_png_full(
        png: &[u8],
        format: &str,
        scale: f64,
        options_json: &str,
    ) -> Result<Vec<u8>, JsValue> {
        let options: export_formats::TranscodeExtraOptions =
            serde_json::from_str(options_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        export_formats::transcode_with_full_options(png, format, scale, options)
            .map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn inspect_tiff_pages_json(data: &str) -> Result<String, JsValue> {
        let pages = paint::inspect_tiff_data_uri(data).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&pages).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    #[wasm_bindgen]
    pub fn extract_tiff_page_json(
        data: &str,
        page_index: u32,
        color_management_json: Option<String>,
    ) -> Result<String, JsValue> {
        let settings = match color_management_json {
            Some(raw) if !raw.trim().is_empty() => Some(
                serde_json::from_str::<color::ColorSettings>(&raw)
                    .map_err(|e| JsValue::from_str(&e.to_string()))?,
            ),
            _ => None,
        };
        let extracted = paint::extract_tiff_page_data_uri(data, page_index as usize, settings)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&extracted).map_err(|e| JsValue::from_str(&e.to_string()))
    }
    /// Portable Forma files retain authored JSON, including extension fields.
    #[wasm_bindgen]
    pub fn forma_encode_json(json: &str) -> Result<Vec<u8>, JsValue> {
        binfmt::encode_authored_json(json).map_err(|e| JsValue::from_str(&e))
    }
    #[wasm_bindgen]
    pub fn forma_decode_json(bytes: &[u8]) -> Result<String, JsValue> {
        binfmt::decode_authored_json(bytes).map_err(|e| JsValue::from_str(&e))
    }
}

#[cfg(test)]
mod open_path_stroke_regression_2684 {
    use super::*;
    use serde_json::json;

    #[test]
    fn open_path_inside_and_outside_stroke_renders_hits_and_outlines_at_1x() {
        for align in ["inside", "outside", "center"] {
            let node_json = json!({
                "id": "l", "kind": "vector",
                "transform": [1, 0, 0, 1, 20, 50],
                "width": 100, "height": 10,
                "network": {
                    "fillRule": "nonzero",
                    "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 100, "y": 0}],
                    "edges": [{"id": "e", "from": "a", "to": "b"}]
                },
                "strokes": [{
                    "visible": true, "width": 10, "align": align,
                    "cap": "butt", "join": "miter",
                    "paint": {"kind": "solid", "color": "#ff0000"}
                }]
            });
            let doc = json!({
                "schemaVersion": 19,
                "id": "open-align",
                "name": "open-align",
                "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["l"]}],
                "nodes": { "l": node_json }
            });
            let node: scene::Node = serde_json::from_value(node_json.clone()).unwrap();

            // 1. Hit testing must find the line at 1x stroke width for inside, outside, and center.
            assert!(
                hit_test(&node, math::Point::new(50., 0.), 0.).unwrap(),
                "{align} hit_test center"
            );
            assert!(
                hit_test(&node, math::Point::new(50., 4.), 0.).unwrap(),
                "{align} hit_test 1x edge"
            );
            assert!(
                !hit_test(&node, math::Point::new(50., 8.), 0.).unwrap(),
                "{align} must not hit at 2x"
            );
            assert!(
                hit_test_device(
                    &node,
                    math::Point::new(70., 50.),
                    math::Transform([1., 0., 0., 1., 20., 50.]),
                    0.
                )
                .unwrap(),
                "{align} hit_test_device"
            );
            assert!(
                !hit_test_device(
                    &node,
                    math::Point::new(70., 40.),
                    math::Transform([1., 0., 0., 1., 20., 50.]),
                    0.
                )
                .unwrap(),
                "{align} hit_test_device must not hit at 2x"
            );

            // 2. Software render must paint 10px centered stroke (y=46..54 red, y=42 & 58 transparent).
            let mut engine = Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let opts = engine
                .parse_options(json!({
                    "pageId": "p", "width": 140, "height": 100,
                    "view": {"x": 0, "y": 0, "zoom": 1},
                    "transparent": true, "grid": false
                }))
                .unwrap();
            let pixels = engine.render(&opts).unwrap();
            let px = |x: usize, y: usize| -> [u8; 4] {
                let i = (y * 140 + x) * 4;
                [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
            };
            assert_eq!(
                px(70, 50),
                [255, 0, 0, 255],
                "{align} center pixel must be red"
            );
            assert_eq!(
                px(70, 46),
                [255, 0, 0, 255],
                "{align} upper 1x pixel must be red"
            );
            assert_eq!(
                px(70, 54),
                [255, 0, 0, 255],
                "{align} lower 1x pixel must be red"
            );
            assert_eq!(
                px(70, 42)[3],
                0,
                "{align} y=42 must be transparent (not 2x)"
            );
            assert_eq!(
                px(70, 58)[3],
                0,
                "{align} y=58 must be transparent (not 2x)"
            );

            // 3. Outline geometry must produce non-empty 10px-tall outline.
            let outlined_json =
                geometry(&json!({ "operation": "outline", "nodes": [node_json] }).to_string())
                    .unwrap();
            let outlined: Vec<Vec<Vec<math::Point>>> =
                serde_json::from_str(&outlined_json).unwrap();
            let pts: Vec<math::Point> = outlined.into_iter().flatten().flatten().collect();
            assert!(!pts.is_empty(), "{align} outline must not be empty");
            let min_x = pts.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let max_x = pts.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
            let min_y = pts.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let max_y = pts.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
            assert!(
                ((max_x - min_x) - 100.).abs() < 0.5,
                "{align} outline width={}",
                max_x - min_x
            );
            assert!(
                ((max_y - min_y) - 10.).abs() < 0.5,
                "{align} outline height={}",
                max_y - min_y
            );
        }
    }

    #[test]
    fn binary_hit_test_resident_and_incremental_text_patch_utf8_preserve_runs_and_fail_closed() {
        let doc = json!({
            "schemaVersion": 28,
            "id": "phase1-abi",
            "name": "phase1-abi",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["rect", "txt"]}],
            "nodes": {
                "rect": {
                    "id": "rect",
                    "kind": "rectangle",
                    "width": 40,
                    "height": 30,
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 20.0],
                    "fills": [{"kind": "solid", "color": "#3366ff"}]
                },
                "txt": {
                    "id": "txt",
                    "kind": "text",
                    "width": 120,
                    "height": 40,
                    "text": "Hello 世界",
                    "textRuns": [
                        {"start": 0, "end": 6, "fontWeight": 700},
                        {"start": 6, "end": 8, "italic": true}
                    ],
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            }
        });
        let mut engine = Engine::new();
        engine
            .load_font(include_bytes!("../tests/RobotoMono-Regular.ttf"))
            .unwrap();
        engine.load_document(&doc.to_string()).unwrap();
        engine.resolve_layout().unwrap();

        // Resident hit-test hits inside [10..50, 20..50] and misses outside without JSON node roundtrip.
        let m = math::Transform([1.0, 0.0, 0.0, 1.0, 10.0, 20.0]);
        assert!(
            hit_test_resident_device(&engine, "rect", math::Point::new(25.0, 35.0), m, 2.0)
                .unwrap()
        );
        assert!(
            !hit_test_resident_device(&engine, "rect", math::Point::new(80.0, 35.0), m, 2.0)
                .unwrap()
        );

        // Batch f64 slice pose update moves "rect" to (100, 200) without JSON serialization.
        assert!(
            apply_interaction_transforms_slice(
                &mut engine,
                "rect",
                &[1.0, 0.0, 0.0, 1.0, 100.0, 200.0],
            )
            .unwrap()
        );
        assert_eq!(
            engine.source_doc.as_ref().unwrap().nodes["rect"]
                .transform
                .0[4],
            100.0
        );
        assert!(apply_interaction_transforms_slice(&mut engine, "rect", &[1.0, 2.0]).is_err());

        // Incremental UTF-8 text splice ("Hello " -> "Hi 🚀 ", 6 bytes replaced by "Hi 🚀 " = 8 UTF-8 bytes, 6 UTF-16 units -> 6 UTF-16 units).
        // Let's also test changing UTF-16 length ("Hi 🚀✨ " = 7 UTF-16 code units, +1 UTF-16 shift on trailing CJK run!).
        patch_text_node_utf8(&mut engine, "txt", 0, 6, "Hi 🚀✨ ").unwrap();
        let updated = &engine.source_doc.as_ref().unwrap().nodes["txt"];
        assert_eq!(updated.text, "Hi 🚀✨ 世界");
        assert_eq!(updated.text_runs.len(), 2);
        assert_eq!(
            (updated.text_runs[0].start, updated.text_runs[0].end),
            (0, 7)
        );
        assert_eq!(
            (updated.text_runs[1].start, updated.text_runs[1].end),
            (7, 9)
        );

        // Mid-codepoint invalid UTF-8 byte boundary fails closed without mutating text.
        let emoji_mid = "Hi ".len() + 1;
        assert!(patch_text_node_utf8(&mut engine, "txt", emoji_mid, emoji_mid + 1, "x").is_err());
        assert_eq!(
            engine.source_doc.as_ref().unwrap().nodes["txt"].text,
            "Hi 🚀✨ 世界"
        );
    }
}
