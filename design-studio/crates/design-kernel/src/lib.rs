#![forbid(unsafe_code)]
// Native 32-bit builds are supported only for the explicit
// i686-pc-windows-msvc target (Win32 x86 MSVC has the matching ABI, CRT, C
// feature detection and 32-bit rkyv pointer width). WASM stays 32-bit; other
// native 32-bit targets fail before compiling unsupported combinations.
#[cfg(all(
    not(target_arch = "wasm32"),
    target_pointer_width = "32",
    not(all(windows, target_arch = "x86", target_env = "msvc"))
))]
compile_error!(
    "Futureox Design native 32-bit builds support only i686-pc-windows-msvc; build x86_64 or aarch64 otherwise"
);
pub mod repeat;
#[cfg(any(target_arch = "wasm32", test))]
mod viewport_rectangles;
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
pub mod code_blocks;
pub use futureox_design_color::{color, color_controls};
pub mod component_updates;
pub mod components;
pub mod connectors;
pub mod constraint_projection;
mod data_uri;
pub use futureox_design_raster::coverage;
pub mod curve_boolean;
mod curve_boolean_cache;
pub mod design_system;
pub mod dirty_region;
pub use futureox_design_raster::drag_profile;
pub mod editing;
pub mod effects;
pub mod shader;
pub mod shader_bake;
pub mod shader_eval;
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
mod sketch_keys;
pub mod svg_gradient;
mod zoom_support;
pub use futureox_design_runtime::compute_budget;
#[cfg(all(not(target_arch = "wasm32"), feature = "video-export"))]
pub use futureox_design_runtime::ffmpeg_encode;
#[cfg(not(target_arch = "wasm32"))]
pub use futureox_design_runtime::worker_pool;
pub mod facet;
pub mod fidelity;
#[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
pub mod fig;
// Render-only hosts still need the retained font names to make the same
// line-breaking decisions as the editor. Keep the file codecs disabled.
#[cfg(not(any(feature = "document-interop", target_arch = "wasm32", test)))]
mod fig {
    pub(crate) mod face;
    pub(crate) mod weight;
}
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
pub(crate) mod component_refs;
mod derived_invalidation;
mod display_cull;
mod geometry_support;
pub mod glass_capture;
mod glass_shadow;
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
pub use futureox_design_color::image_color::{encode_srgb_rgba8_f32, encode_srgb_rgba8_pixels};
pub use futureox_design_geometry::handles;
pub use futureox_design_model::image_rows;
pub use futureox_design_model::raster_import;
#[cfg(not(target_arch = "wasm32"))]
pub use futureox_design_model::source_bitmap_pixels;
#[cfg(all(test, not(target_arch = "wasm32")))]
pub(crate) mod source_bitmap_pixels_tests;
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
pub(crate) mod pdf_subset;
pub mod preparation;
#[cfg(not(target_arch = "wasm32"))]
pub mod prepare_bin;
pub mod preview;
pub use futureox_design_foundation::render_cancellation;
pub mod protocol;
pub mod prototype;
pub mod prototype_logic;
pub mod spring_physics;
pub use futureox_design_color::rational_filter;
pub use futureox_design_geometry::raster_surface;
pub use futureox_design_raster::raster;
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

#[inline]
pub(crate) fn parse_json_str_fast<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, String> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        crate::scene_store::parse_json_str(text).map_err(|e| e.to_string())
    }
    #[cfg(target_arch = "wasm32")]
    {
        serde_json::from_str(text).map_err(|e| e.to_string())
    }
}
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
pub use futureox_design_geometry::texture_capture_plan;
pub use futureox_design_model::texture_capture;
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
            let on_side = if s.align == "inside" { inside } else { !inside };
            if on_side || (tolerance > 0. && near_contours(point, &fill, tolerance)) {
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
        let on_side = if s.align == "inside" { inside } else { !inside };
        if !closed_lines.is_empty()
            && (on_side || (tolerance > 0. && near_contours(point, &fill, tolerance)))
        {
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
    if ["slice", "section", "text"].contains(&node.kind.as_str()) {
        return Ok(box_hit_device(node.width, node.height, point, matrix));
    }
    // A frame is selected by its painted geometry, not a solid rectangle:
    // transparent frames let clicks and deep picks reach layers underneath,
    // and rounded frames keep their true fill/stroke contour.
    if node.kind == "frame"
        && !node.fills.iter().any(|paint| paint.visible)
        && !individual_stroke::node_has_visible_stroke(node)
    {
        return Ok(false);
    }
    node.validate_strokes()?;
    let (fill_path, stroke_path) = node.paths()?;
    let has_aligned_stroke = tolerance > 0.
        && node
            .strokes
            .iter()
            .any(|s| individual_stroke::stroke_has_ink(node, s) && s.align != "center");
    let fill = fill_path.flatten_for_point_with_guard(
        matrix,
        ERROR,
        point,
        if has_aligned_stroke {
            ERROR.max(tolerance)
        } else {
            ERROR
        },
    )?;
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
            let on_side = if stroke.align == "inside" {
                inside
            } else {
                !inside
            };
            if on_side || (tolerance > 0. && near_contours(point, &fill, tolerance)) {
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
        let on_side = if stroke.align == "inside" {
            inside
        } else {
            !inside
        };
        if !closed_lines.is_empty()
            && (on_side || (tolerance > 0. && near_contours(point, &fill, tolerance)))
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
    let color_management = source.color_management;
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
    crate::text_model::validate_node_with_color(&node, color_management)?;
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
    cached: Option<&world_support::WorldSupport>,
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
    let built;
    let support = match cached {
        Some(index) => Some(index),
        None => {
            built = world_support::WorldSupport::build(
                doc,
                &page.children,
                fonts,
                world_support::DEFAULT_SPATIAL_BUDGET,
            )?;
            built.as_ref()
        }
    };

    // Limit initial allocation to this page, even when the document holds
    // thousands of other pages. Descendants grow the table on demand.
    let mut interner = NodeInterner::with_capacity(
        page.children
            .len()
            .saturating_mul(4)
            .min(65536)
            .min(doc.nodes.len()),
    );
    let mut clusters = Vec::with_capacity(page.children.len());
    let mut painter_rank = 0_u32;
    let mut child_ids = Vec::new();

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
            if painter_rank % 1024 == 0 {
                crate::render_cancellation::checkpoint()?;
            }
            let Some(n) = doc.nodes.get(raw_id) else {
                continue;
            };
            let nid = interner.intern(raw_id)?;
            let world_m = parent_m.concat(n.transform);
            let children = n.render_children();
            child_ids.clear();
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
                match support.and_then(|ws| ws.paint_bounds(raw_id, math::Transform::default())) {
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
        return build_page_two_level_lbvh_from_document(doc, page_id, &projection.fonts, None);
    }
    engine.resolve_layout()?;
    let doc = engine
        .doc
        .as_deref()
        .ok_or_else(|| "Load document before building spatial index".to_string())?;
    build_page_two_level_lbvh_from_document(doc, page_id, &engine.fonts, None)
}

/// Query painter-ordered node IDs intersecting world rectangle `[min_x, min_y, max_x, max_y]`
/// via the Two-Level Morton `SceneHotSoA` LBVH.
pub fn query_page_viewport_nodes(
    engine: &mut Engine,
    page_id: &str,
    world_rect: [f64; 4],
) -> Result<Vec<String>, String> {
    // The existing WASM viewport API and native engine share the same
    // per-revision TLAS. Keep the owned builder for independent snapshots.
    engine.query_visible_nodes(page_id, world_rect)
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
    let result = n
        .strokes
        .iter()
        .map(|s| {
            let expanded = match individual_stroke::expand_node_stroke(&n, s, 0.01, 0.)? {
                Some(band) => band,
                None => stroke::expand_path(&path, s, 0.01, 0.01, 0.)?,
            };
            Ok(expanded.into_iter().map(|c| c.points).collect::<Vec<_>>())
        })
        .collect::<Result<Vec<_>, String>>()?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}

pub mod spatial_pick;

#[cfg(target_arch = "wasm32")]
mod wasm;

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
mod portable_wasm;

#[cfg(test)]
mod open_path_stroke_regression_2684;
