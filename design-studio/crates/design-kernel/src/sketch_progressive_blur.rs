//! Sketch progressive filters sample a spatial mask in layer coordinates.
//! The source stays immutable while each output pixel interpolates stationary
//! Gaussian images in log-radius space. Bounded box stages cover plates wider
//! than the shared FIR coefficient buffer. The low-level separable controls
//! retain the original per-pass variance and working-set checks.

use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::{BlurRampShape, GradientBlurParameters},
};

/// A hard rectangular source has no curved, textured, or stroked coverage
/// to rephase when the very smallest foreground filters retain its edge.
pub(crate) fn sharp_linear_layer(node: &crate::scene::Node) -> bool {
    if node.kind != "rectangle"
        || node.mask
        || node.blend != "normal"
        || !node.children.is_empty()
        || node.radii.iter().any(|&radius| radius != 0.)
        || node.strokes.iter().any(|stroke| stroke.visible)
        || node
            .fills
            .iter()
            .any(|fill| fill.visible && (fill.kind != "solid" || fill.blend != "normal"))
    {
        return false;
    }
    let mut effects = node.effects.iter().filter(|effect| effect.visible);
    effects.next().is_some_and(|effect| {
        effect.kind == "gaussian-blur"
            && effect
                .sketch_ramp()
                .and_then(|ramp| ramp.sketch.as_ref())
                .is_some_and(|ramp| ramp.shape == BlurRampShape::Linear)
    }) && effects.next().is_none()
}

pub fn layer_edges_on_pixels([width, height]: [f64; 2], matrix: Transform) -> bool {
    let [a, b, c, d, x, y] = matrix.0;
    b == 0.
        && c == 0.
        && a > 0.
        && d > 0.
        && [x, y, x + a * width, y + d * height]
            .iter()
            .all(|value| value.is_finite() && value.fract() == 0.)
}

/// A rotated rectangular lens samples the backdrop inside its own capture
/// rectangle. Extend its edge texels into the screen-aligned allocation so
/// separable screen-space filters do not see unrelated pixels in its corners.
#[derive(Clone, Copy)]
pub(crate) struct RotatedBackdrop {
    inverse: Transform,
    world: Transform,
    inset: [f64; 2],
    size: [f64; 2],
    density: [f64; 2],
}

impl RotatedBackdrop {
    pub(crate) fn for_node(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        (effect.radius > 0.)
            .then(|| Self::for_capture(doc, node, effect, world))
            .flatten()
    }

    pub(crate) fn for_color_only(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        (effect.radius == 0.
            && effect
                .color_controls
                .as_ref()
                .is_some_and(|controls| !controls.is_identity()))
        .then(|| Self::for_capture(doc, node, effect, world))
        .flatten()
    }

    fn for_capture(
        doc: &crate::scene::Document,
        node: &crate::scene::Node,
        effect: &crate::scene::Effect,
        world: Transform,
    ) -> Option<Self> {
        if node.kind != "rectangle"
            || node.mask
            || node.passes_backdrop()
            || effect.kind != "background-blur"
            || effect.sketch_ramp().is_none()
            || node.effects.iter().any(|e| {
                e.visible
                    && matches!(
                        e.kind.as_str(),
                        "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                    )
            })
        {
            return None;
        }
        let [a, b, c, d, _, _] = world.0;
        let [sx, sy] = [a.hypot(b), c.hypot(d)];
        if !(sx.is_finite() && sy.is_finite() && sx > 0. && sy > 0.) {
            return None;
        }
        let axis = [a / sx, b / sx, c / sy, d / sy];
        let size = [node.width, node.height];
        // Right-angle rotations use the same screen capture; sheared lenses
        // have no orthogonal edge texels to extend.
        if axis.iter().any(|v| v.abs() <= 1e-8)
            || (axis[0] * axis[2] + axis[1] * axis[3]).abs() > 1e-6
            || size.iter().any(|v| !v.is_finite() || *v <= 0.)
        {
            return None;
        }
        // An opaque normal fill already hides the backdrop. Keep the
        // established antialiasing for that paint's outside edge.
        if node.fills.iter().any(|p| {
            p.visible
                && p.kind == "solid"
                && p.blend == "normal"
                && p.opacity == 1.
                && crate::color::pixel(doc.color_management, &p.color, 1.)
                    .is_ok_and(|c| c.0[3] == 1.)
        }) {
            return None;
        }
        let inverse = world.inverse().ok()?;
        Some(Self {
            inverse,
            world,
            size,
            density: [sx, sy],
            inset: [(0.5 / sx).min(size[0] / 2.), (0.5 / sy).min(size[1] / 2.)],
        })
    }

    // The color-only effect reads the rotated capture at its own texel phase.
    // Reconstruct that sample directly to avoid a second full-sized surface.
    pub(crate) fn sample_color_only(self, point: Point, backdrop: &Surface) -> Pixel {
        let local = self.inverse.point(point);
        let grid = [
            local.x * self.density[0] - 0.5,
            local.y * self.density[1] - 0.5,
        ];
        let cell = grid.map(f64::floor);
        let phase = [grid[0] - cell[0], grid[1] - cell[1]];
        let sample = |x: f64, y: f64| {
            let local_x = ((cell[0] + x + 0.5) / self.density[0])
                .clamp(self.inset[0], self.size[0] - self.inset[0]);
            let local_y = ((cell[1] + y + 0.5) / self.density[1])
                .clamp(self.inset[1], self.size[1] - self.inset[1]);
            let world = self.world.point(Point::new(local_x, local_y));
            backdrop.sample_linear(world.x, world.y)
        };
        let top = sample(0., 0.).interpolate(sample(1., 0.), phase[0] as f32, false);
        let bottom = sample(0., 1.).interpolate(sample(1., 1.), phase[0] as f32, false);
        top.interpolate(bottom, phase[1] as f32, false)
    }

    pub(crate) fn local_matrix(self) -> Transform {
        Transform([self.density[0], 0., 0., self.density[1], 0., 0.])
    }

    pub(crate) fn local_capture_rect(self, output: Rect, reach: i32) -> Option<Rect> {
        rotated_local_capture_rect(self.world, self.inverse, self.size, output, reach)
    }

    #[inline]
    pub(crate) fn sample_world(self, ix: i32, iy: i32, backdrop: &Surface) -> Pixel {
        let local_x = ((f64::from(ix) + 0.5) / self.density[0])
            .clamp(self.inset[0], self.size[0] - self.inset[0]);
        let local_y = ((f64::from(iy) + 0.5) / self.density[1])
            .clamp(self.inset[1], self.size[1] - self.inset[1]);
        let at = self.world.point(Point::new(local_x, local_y));
        backdrop.sample_linear(at.x, at.y)
    }

    #[inline]
    pub(crate) fn sample_local(self, point: Point, filtered: &Surface) -> Pixel {
        let local = self.inverse.point(point);
        let gx = local.x.clamp(self.inset[0], self.size[0] - self.inset[0]) * self.density[0];
        let gy = local.y.clamp(self.inset[1], self.size[1] - self.inset[1]) * self.density[1];
        let sx = gx.clamp(
            f64::from(filtered.rect.x) + 0.5,
            f64::from(filtered.rect.right()) - 0.5,
        );
        let sy = gy.clamp(
            f64::from(filtered.rect.y) + 0.5,
            f64::from(filtered.rect.bottom()) - 0.5,
        );
        filtered.sample_linear(sx, sy)
    }

    #[inline]
    pub(crate) fn sample_local_cg(self, point: Point, filtered: &Surface) -> Pixel {
        let local = self.inverse.point(point);
        let gx = local.x.clamp(self.inset[0], self.size[0] - self.inset[0]) * self.density[0];
        let gy = local.y.clamp(self.inset[1], self.size[1] - self.inset[1]) * self.density[1];
        let sx = gx.clamp(
            f64::from(filtered.rect.x) + 0.5,
            f64::from(filtered.rect.right()) - 0.5,
        ) - 0.5;
        let sy = gy.clamp(
            f64::from(filtered.rect.y) + 0.5,
            f64::from(filtered.rect.bottom()) - 0.5,
        ) - 0.5;
        let (nx, fx, wx) = cg_taps(sx);
        let (ny, fy, wy) = cg_taps(sy);
        let read = |x: i32, y: i32| -> [u8; 4] {
            filtered
                .at(x, y)
                .0
                .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
        };
        let vertical = |x: i32| cg_blend(read(x, ny), read(x, fy), wy);
        let out = cg_blend(vertical(nx), vertical(fx), wx);
        Pixel(out.map(|v| f32::from(v) / 255.))
    }

    pub(crate) fn world_outset(self, effect: &crate::scene::Effect) -> f64 {
        let Some(ramp) = effect.sketch_ramp() else {
            return 5.;
        };
        let scale = self.density[0].max(self.density[1]);
        let sigma = effect.sketch_backdrop_sigma(scale);
        let reach = f64::from(plate_read_reach(ramp, sigma, true)) + 2.;
        let [a, b, c, d, _, _] = self.world.0;
        let l1 = ((a / self.density[0]).abs() + (c / self.density[1]).abs())
            .max((b / self.density[0]).abs() + (d / self.density[1]).abs());
        reach * l1 + 3.
    }

    pub(crate) fn limits(self) -> [f64; 4] {
        [
            self.inset[0],
            self.inset[1],
            self.size[0] - self.inset[0],
            self.size[1] - self.inset[1],
        ]
    }

    #[inline]
    pub(crate) fn sample(self, point: Point) -> Point {
        let p = self.inverse.point(point);
        let x = p.x.clamp(self.inset[0], self.size[0] - self.inset[0]);
        let y = p.y.clamp(self.inset[1], self.size[1] - self.inset[1]);
        let [a, b, c, d, _, _] = self.world.0;
        Point::new(
            point.x + (a * (x - p.x) + c * (y - p.y)),
            point.y + (b * (x - p.x) + d * (y - p.y)),
        )
    }
}

#[inline]
fn cg_taps(coord: f64) -> (i32, i32, u32) {
    let base = coord.floor();
    let i = base as i32;
    let frac = coord - base;
    let (near, far, dist) = if frac < 0.5 {
        (i, i + 1, frac)
    } else {
        (i + 1, i, 1. - frac)
    };
    let bin = ((8. * dist + 0.5).floor() as usize).min(4);
    (near, far, [0, 0, 2, 4, 8][bin])
}

#[inline]
fn cg_blend(near: [u8; 4], far: [u8; 4], weight: u32) -> [u8; 4] {
    std::array::from_fn(|c| {
        let a = u32::from(near[c]);
        let b = u32::from(far[c]);
        (a + b * weight / 16 - a * weight / 16) as u8
    })
}

fn find_ancestor_path(
    doc: &crate::scene::Document,
    current_id: &str,
    target_id: &str,
    path: &mut Vec<(String, usize)>,
    seen: &mut std::collections::HashSet<String>,
) -> bool {
    if !seen.insert(current_id.to_owned()) {
        return false;
    }
    let Some(node) = doc.nodes.get(current_id) else {
        return false;
    };
    if !node.visible {
        return false;
    }
    for (idx, child_id) in node.children.iter().enumerate() {
        if child_id == target_id {
            path.push((current_id.to_owned(), idx));
            return true;
        }
        path.push((current_id.to_owned(), idx));
        if find_ancestor_path(doc, child_id, target_id, path, seen) {
            return true;
        }
        path.pop();
    }
    false
}

fn sanitize_local_capture_node(node: &mut crate::scene::Node) {
    node.sketch_data = None;
    node.layout = None;
    node.sizing = None;
    node.constraints = None;
    node.component = None;
    node.component_set = false;
    node.component_key = None;
    node.instance = None;
    node.instance_origin = None;
    node.repeat = None;
    node.bindings.clear();
    node.variable_modes.clear();
    node.style_refs.clear();
    node.sketch_layer_style_overridden = false;
    node.sketch_text_style_overridden = false;
    node.export_settings.clear();
    node.guides.clear();
    node.layout_grid = None;
    node.layout_grids.clear();
    node.prototype_overflow = None;
    node.fixed_to_viewport = None;
    node.dev_status = None;
    node.mask_chain = None;
}

/// Sketch's `createCGContextForRect:contextInfo:` rasterizes preceding sibling
/// and ancestor layers directly into the rotated lens's 8-bit premultiplied
/// local `CGBitmapContext` in painter's order before running `CIMaskedVariableBlur`.
pub(crate) fn capture_rotated_local_scene(
    doc: &crate::scene::Document,
    lens: &crate::scene::Node,
    rot: RotatedBackdrop,
    local_rect: Rect,
    transparent: bool,
    out: &mut Surface,
) -> bool {
    if local_rect.empty() || out.rect != local_rect || doc.color_management.is_some() {
        return false;
    }
    let extent = |length: f64| -> Option<i32> {
        if !(length.is_finite() && length > 0.) {
            return None;
        }
        let integer = length.round();
        let value = if integer >= 1. && (length - integer).abs() <= 1e-6 * length.abs().max(1.) {
            integer
        } else {
            length.ceil()
        };
        (value >= 1. && value <= 16384.).then_some(value as i32)
    };
    let (Some(full_w), Some(full_h)) = (
        extent(rot.size[0] * rot.density[0]),
        extent(rot.size[1] * rot.density[1]),
    ) else {
        return false;
    };

    let mut found = None;
    for page in &doc.pages {
        if let Some(root_idx) = page.children.iter().position(|id| id == &lens.id) {
            found = Some((page, root_idx, Vec::new()));
            break;
        }
        let mut seen = std::collections::HashSet::new();
        for (root_idx, root_id) in page.children.iter().enumerate() {
            let mut path = Vec::new();
            if find_ancestor_path(doc, root_id, &lens.id, &mut path, &mut seen) {
                found = Some((page, root_idx, path));
                break;
            }
        }
        if found.is_some() {
            break;
        }
    }
    let Some((page, root_idx, ancestor_path)) = found else {
        return false;
    };

    let mut lens_to_page = Transform::default();
    let mut ancestor_overrides = std::collections::HashMap::with_capacity(ancestor_path.len());
    let mut child_rect_clips: std::collections::HashMap<String, (f64, f64, f64, f64)> =
        std::collections::HashMap::new();
    for (depth, (anc_id, child_idx)) in ancestor_path.iter().enumerate() {
        let Some(anc) = doc.nodes.get(anc_id) else {
            return false;
        };
        if anc.opacity != 1.
            || !matches!(anc.blend.as_str(), "normal" | "pass-through")
            || anc.mask
            || doc.mask_child(anc).is_some()
            || anc.tint_paint().is_some()
            || anc.boolean_operation.is_some()
            || anc.effects.iter().any(|e| e.visible)
            || anc.derived_path.is_some()
            || anc.projected_inset_stroke.is_some()
            || anc.paint_projection.is_some()
        {
            return false;
        }
        lens_to_page = lens_to_page.concat(anc.transform);
        let mut truncated = anc.clone();
        truncated.strokes.clear();
        truncated.stroke_weights = None;
        let keep = if depth + 1 < ancestor_path.len() {
            *child_idx + 1
        } else {
            *child_idx
        };
        truncated.children.truncate(keep);
        // CoreGraphics clips artboards in vector space (`CGContextClipToRect`)
        // before rasterization rather than multiplying child edge AA by a second
        // rasterized frame mask (`c * c`).
        if truncated.clip
            && truncated.radii == [0.; 4]
            && truncated.children.iter().all(|cid| {
                ancestor_path
                    .get(depth + 1)
                    .is_some_and(|(next_anc, _)| next_anc == cid)
                    || doc.nodes.get(cid).is_some_and(|ch| {
                        !ch.visible
                            || (ch.kind == "rectangle"
                                && ch.radii == [0.; 4]
                                && ch.children.is_empty()
                                && !ch.mask
                                && ch.boolean_operation.is_none()
                                && !crate::individual_stroke::node_has_visible_stroke(ch)
                                && !ch.effects.iter().any(|e| e.visible)
                                && ch.transform.0[1] == 0.
                                && ch.transform.0[2] == 0.
                                && ch.transform.0[0] > 0.
                                && ch.transform.0[3] > 0.
                                && ch.fills.iter().all(|p| !p.visible || p.kind == "solid"))
                    })
            })
            && depth + 1 == ancestor_path.len()
        {
            truncated.clip = false;
            for cid in &truncated.children {
                if let Some(ch) = doc.nodes.get(cid).filter(|ch| ch.visible) {
                    let [sx_c, _, _, sy_c, tx_c, ty_c] = ch.transform.0;
                    let x0 = tx_c.max(0.);
                    let y0 = ty_c.max(0.);
                    let x1 = (tx_c + sx_c * ch.width).min(truncated.width);
                    let y1 = (ty_c + sy_c * ch.height).min(truncated.height);
                    child_rect_clips.insert(cid.clone(), (x0, y0, x1, y1));
                }
            }
        }
        sanitize_local_capture_node(&mut truncated);
        ancestor_overrides.insert(anc_id.clone(), truncated);
    }
    lens_to_page = lens_to_page.concat(lens.transform);
    let Ok(page_to_lens) = lens_to_page.inverse() else {
        return false;
    };
    let wrapper_transform = rot.local_matrix().concat(page_to_lens);
    if wrapper_transform
        .0
        .iter()
        .any(|v| !v.is_finite() || v.abs() > 1e7)
    {
        return false;
    }

    let root_end = if ancestor_path.is_empty() {
        root_idx
    } else {
        root_idx + 1
    };
    let truncated_roots: Vec<String> = page.children[..root_end].to_vec();

    let mut nodes_map = std::collections::BTreeMap::new();
    let mut stack = truncated_roots.clone();
    while let Some(id) = stack.pop() {
        if nodes_map.contains_key(&id) {
            continue;
        }
        if nodes_map.len() >= 2048 {
            return false;
        }
        if let Some(overridden) = ancestor_overrides.remove(&id) {
            for child in &overridden.children {
                stack.push(child.clone());
            }
            nodes_map.insert(id, overridden);
            continue;
        }
        let Some(orig) = doc.nodes.get(&id) else {
            return false;
        };
        let mut node = orig.clone();
        sanitize_local_capture_node(&mut node);
        if let Some(&(x0, y0, x1, y1)) = child_rect_clips.get(&id) {
            if x1 <= x0 || y1 <= y0 {
                node.visible = false;
            } else {
                node.width = (x1 - x0) / node.transform.0[0];
                node.height = (y1 - y0) / node.transform.0[3];
                node.transform.0[4] = x0;
                node.transform.0[5] = y0;
            }
        }
        if !node.visible {
            node.children.clear();
            nodes_map.insert(id, node);
            continue;
        }
        if (node.kind == "text" && doc.fonts.is_empty())
            || node.derived_path.is_some()
            || node.projected_inset_stroke.is_some()
            || node.paint_projection.is_some()
            || node.spatial.is_some()
            || node.vector_brush.is_some()
            || node.dynamic_stroke.is_some()
            || node.text_path.is_some()
            || node.connector.is_some()
            || node
                .effects
                .iter()
                .any(|e| e.visible && matches!(e.kind.as_str(), "background-blur" | "glass"))
            || node
                .fills
                .iter()
                .chain(node.strokes.iter().map(|s| &s.paint))
                .any(|p| {
                    p.visible
                        && p.kind == "image"
                        && p.image.as_deref().is_none_or(|u| !u.starts_with("data:"))
                })
        {
            return false;
        }
        for child in &node.children {
            stack.push(child.clone());
        }
        nodes_map.insert(id, node);
    }

    let mut render_metadata = serde_json::Map::new();
    let mut has_sketch_gradient = false;
    for id in nodes_map.keys() {
        let Some(source_node) = doc.nodes.get(id) else {
            continue;
        };
        let mut bindings = serde_json::Map::new();
        for key in [
            "sketchSourceBitmap",
            "sketchSourceCoverImageFill",
            crate::sketch_round::RECEIPT,
            crate::sketch_round::IMPLICIT_RECEIPT,
        ] {
            if crate::interop::sketch_binding(doc, source_node, key) == Some("true") {
                bindings.insert(key.into(), serde_json::json!("true"));
            }
        }
        if source_node
            .fills
            .first()
            .is_some_and(|paint| paint.kind == "linear")
            && let Some(binding) = crate::sketch_gradient::render_paint_binding(doc, source_node)
        {
            has_sketch_gradient = true;
            bindings.insert(crate::sketch_keys::SOURCE_GRADIENTS.into(), binding);
        }
        if !bindings.is_empty() {
            render_metadata.insert(id.clone(), serde_json::json!({ "bindings": bindings }));
        }
    }
    let design_system = (!render_metadata.is_empty()).then(|| {
        let mut sketch_containers =
            std::collections::BTreeMap::from([("nodeMetadata".into(), render_metadata.into())]);
        if has_sketch_gradient {
            sketch_containers.insert(
                crate::sketch_keys::DOCUMENT_COLOR_SPACE.into(),
                serde_json::json!(1),
            );
        }
        crate::design_system::DesignSystem {
            sketch_containers,
            ..Default::default()
        }
    });

    let mut wrapper_id = String::from("__sketch_rot_backdrop_root");
    let mut suffix = 0u32;
    while nodes_map.contains_key(&wrapper_id) {
        suffix += 1;
        wrapper_id = format!("__sketch_rot_backdrop_root_{suffix}");
    }
    let Ok(wrapper_node) = serde_json::from_value::<crate::scene::Node>(serde_json::json!({
        "id": wrapper_id,
        "kind": "group",
        "name": "rot-backdrop",
        "width": 1.0,
        "height": 1.0,
        "blend": "pass-through",
        "transform": wrapper_transform.0,
        "children": truncated_roots,
    })) else {
        return false;
    };
    nodes_map.insert(wrapper_id.clone(), wrapper_node);
    let Ok(nodes) = serde_json::to_value(&nodes_map)
        .and_then(serde_json::from_value::<crate::scene::DocumentNodes>)
    else {
        return false;
    };

    let mini_doc = crate::scene::Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system,
        prototype: None,
        schema_version: doc.schema_version.max(19),
        color_management: None,
        raster_profile: Some(crate::fidelity::RasterProfile::Analytic),
        id: doc.id.clone(),
        name: doc.name.clone(),
        pages: vec![crate::scene::Page {
            guides: Vec::new(),
            variable_modes: Default::default(),
            id: page.id.clone(),
            name: page.name.clone(),
            children: vec![wrapper_id],
            background: page.background.clone(),
        }],
        nodes,
        fonts: doc.fonts.clone(),
        animations: Vec::new(),
    };
    let Ok(json) = serde_json::to_string(&mini_doc) else {
        return false;
    };
    let mut engine = crate::Engine::new();
    if engine.load_document(&json).is_err() {
        return false;
    }

    let render_full =
        full_w <= 2048 && full_h <= 2048 && (full_w as u64) * (full_h as u64) <= 4_194_304;
    let (render_w, render_h, view_x, view_y) = if render_full {
        (full_w as u32, full_h as u32, 0., 0.)
    } else if local_rect.w <= 8192
        && local_rect.h <= 8192
        && u64::from(local_rect.w) * u64::from(local_rect.h) <= 8_388_608
    {
        (
            local_rect.w,
            local_rect.h,
            -f64::from(local_rect.x),
            -f64::from(local_rect.y),
        )
    } else {
        return false;
    };

    let options = crate::RenderOptions {
        page_id: page.id.clone(),
        width: render_w,
        height: render_h,
        view: crate::View {
            x: view_x,
            y: view_y,
            zoom: 1.,
        },
        transparent,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: crate::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    };
    let Ok(rgba) = engine.render_unretained(&options) else {
        return false;
    };

    let stride = render_w as usize;
    for row in 0..local_rect.h as usize {
        let src_y = if render_full {
            (local_rect.y as usize) + row
        } else {
            row
        };
        for col in 0..local_rect.w as usize {
            let src_x = if render_full {
                (local_rect.x as usize) + col
            } else {
                col
            };
            let base = (src_y * stride + src_x) * 4;
            let px = &rgba[base..base + 4];
            out.pixels[row * local_rect.w as usize + col] = Pixel::rgba(
                f32::from(px[0]) / 255.,
                f32::from(px[1]) / 255.,
                f32::from(px[2]) / 255.,
                f32::from(px[3]) / 255.,
            )
            .rgba8_quantized();
        }
    }
    true
}

/// Local device-pixel window of a rotated rectangular Sketch backdrop needed
/// to filter `output` with multi-stage support `reach` while matching a full
/// lens capture bit-for-bit at every clamped edge.
pub fn rotated_local_capture_rect(
    matrix: Transform,
    inverse: Transform,
    size: [f64; 2],
    output: Rect,
    reach: i32,
) -> Option<Rect> {
    if output.empty() {
        return None;
    }
    let [a, b, c, d, _, _] = matrix.0;
    let [sx, sy] = [a.hypot(b), c.hypot(d)];
    if !(sx.is_finite() && sy.is_finite() && sx > 0. && sy > 0.) {
        return None;
    }
    let extent = |length: f64| -> Option<i32> {
        if !(length.is_finite() && length > 0.) {
            return None;
        }
        let integer = length.round();
        let value = if integer >= 1. && (length - integer).abs() <= 1e-6 * length.abs().max(1.) {
            integer
        } else {
            length.ceil()
        };
        (value >= 1. && value <= 16384.).then_some(value as i32)
    };
    let full_w = extent(size[0] * sx)?;
    let full_h = extent(size[1] * sy)?;
    let corners = [
        Point::new(f64::from(output.x), f64::from(output.y)),
        Point::new(f64::from(output.right()), f64::from(output.y)),
        Point::new(f64::from(output.x), f64::from(output.bottom())),
        Point::new(f64::from(output.right()), f64::from(output.bottom())),
    ];
    let (mut min_gx, mut max_gx) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_gy, mut max_gy) = (f64::INFINITY, f64::NEG_INFINITY);
    for corner in corners {
        let p = inverse.point(corner);
        let gx = p.x * sx - 0.5;
        let gy = p.y * sy - 0.5;
        if !(gx.is_finite() && gy.is_finite()) {
            return None;
        }
        min_gx = min_gx.min(gx);
        max_gx = max_gx.max(gx);
        min_gy = min_gy.min(gy);
        max_gy = max_gy.max(gy);
    }
    let pad = reach.saturating_add(1).max(1);
    let ox0 = (min_gx.floor() as i32).clamp(0, full_w - 1);
    let ox1 = (max_gx.floor() as i32 + 1).clamp(0, full_w - 1);
    let oy0 = (min_gy.floor() as i32).clamp(0, full_h - 1);
    let oy1 = (max_gy.floor() as i32 + 1).clamp(0, full_h - 1);
    let ix0 = (ox0 - pad).max(0);
    let ix1 = (ox1 + pad).min(full_w - 1);
    let iy0 = (oy0 - pad).max(0);
    let iy1 = (oy1 + pad).min(full_h - 1);
    Some(Rect::new(
        ix0,
        iy0,
        (ix1 - ix0 + 1) as u32,
        (iy1 - iy0 + 1) as u32,
    ))
}

/// An opaque clipped board remains underneath a rotated progressive capture
/// that reaches outside it. Sample the authored solid; transparent boards
/// must still reveal a transparent edge. Coordinates here are parent-local.
pub(crate) fn clipped_backdrop_base(
    doc: &crate::scene::Document,
    parent: &crate::scene::Node,
    lens: &crate::scene::Node,
) -> Option<Pixel> {
    let fx = lens
        .backdrop_effect()
        .filter(|fx| fx.radius > 0. && fx.sketch_ramp().is_some())?;
    if doc.color_management.is_some()
        || parent.kind != "frame"
        || !parent.clip
        || parent.mask
        || parent.radii != [0.; 4]
        || lens.transform.0[1] == 0.
        || lens.transform.0[2] == 0.
    {
        return None;
    }
    let mut backgrounds = parent.background_fills();
    let paint = backgrounds.next()?;
    if backgrounds.next().is_some()
        || !paint.visible
        || paint.kind != "solid"
        || paint.blend != "normal"
        || paint.opacity != 1.
    {
        return None;
    }
    let crosses = [
        [0., 0.],
        [lens.width, 0.],
        [0., lens.height],
        [lens.width, lens.height],
    ]
    .into_iter()
    .map(|[x, y]| lens.transform.point(Point::new(x, y)))
    .any(|p| p.x < 0. || p.y < 0. || p.x > parent.width || p.y > parent.height);
    if !crosses {
        return None;
    }
    let mut color = crate::color::pixel(None, &paint.color, 1.).ok()?;
    if color.0[3] != 1. {
        return None;
    }
    if let Some(controls) = fx.color_controls.as_ref().filter(|c| !c.is_identity()) {
        color = crate::color_controls::apply_matrix(color, &controls.matrix());
        color = Pixel([
            color.0[0].clamp(0., 1.),
            color.0[1].clamp(0., 1.),
            color.0[2].clamp(0., 1.),
            1.,
        ]);
    }
    Some(color)
}

struct Field {
    along: [f32; 3],
    across: [f32; 3],
    radial: bool,
    stops: Vec<[f32; 2]>,
}

impl Field {
    fn new(
        params: &GradientBlurParameters,
        matrix: Transform,
        bounds: Rect,
    ) -> Result<Self, String> {
        let ramp = params.sketch.as_ref().ok_or("Missing Sketch blur ramp")?;
        let inverse = matrix.inverse_composed(bounds)?.0;
        let axis = [
            params.end[0] - params.start[0],
            params.end[1] - params.start[1],
        ];
        let first = ramp.stops.first().ok_or("Missing Sketch blur stop")?.offset;
        let last = ramp.stops.last().ok_or("Missing Sketch blur stop")?.offset;
        // Sketch draws between the first and last handles along the authored
        // axis, and retains the original stop offsets within that span.
        let x = params.start[0] + axis[0] * first;
        let y = params.start[1] + axis[1] * first;
        let dx = axis[0] * (last - first);
        let dy = axis[1] * (last - first);
        let length_squared = dx * dx + dy * dy;
        let ratio = if ramp.ellipse == 0. { 1. } else { ramp.ellipse };
        let row = |a: f64, b: f64| {
            [
                (a * inverse[0] + b * inverse[1]) as f32,
                (a * inverse[2] + b * inverse[3]) as f32,
                (a * (inverse[4] - x) + b * (inverse[5] - y)) as f32,
            ]
        };
        let (along, across) = if length_squared > 0. {
            (
                row(dx / length_squared, dy / length_squared),
                row(-dy / length_squared / ratio, dx / length_squared / ratio),
            )
        } else {
            ([0.; 3], [0.; 3])
        };
        if !along.iter().chain(&across).all(|value| value.is_finite()) {
            return Err("Sketch blur ramp transform exceeds the precision limit".into());
        }
        Ok(Self {
            along,
            across,
            radial: ramp.shape == BlurRampShape::Radial,
            stops: ramp
                .stops
                .iter()
                .map(|stop| [stop.offset as f32, stop.strength as f32])
                .collect(),
        })
    }

    #[inline]
    fn row_bases(&self, y: f32) -> [f32; 2] {
        [
            self.along[1].mul_add(y, self.along[2]),
            if self.radial {
                self.across[1].mul_add(y, self.across[2])
            } else {
                0.
            },
        ]
    }

    #[inline]
    fn strength_with_bases(&self, x: f32, [along_base, across_base]: [f32; 2]) -> f32 {
        let along = self.along[0].mul_add(x, along_base);
        let position = if self.radial {
            let across = self.across[0].mul_add(x, across_base);
            (along * along + across * across).sqrt()
        } else {
            along
        }
        .clamp(0., 1.);
        let after = self.stops.partition_point(|stop| stop[0] <= position);
        if after == 0 {
            return self.stops[0][1];
        }
        let [low, strength] = self.stops[after - 1];
        let Some(&[high, end]) = self.stops.get(after) else {
            return strength;
        };
        strength + (end - strength) * ((position - low) / (high - low))
    }

    fn strength(&self, x: f32, y: f32) -> f32 {
        self.strength_with_bases(x, self.row_bases(y))
    }
}

/// Values for the matching GPU box pass. Keep the coordinates in physical
/// pixels, including any fractional origin of a backdrop capture.
pub fn uniforms(
    params: &GradientBlurParameters,
    matrix: Transform,
    bounds: Rect,
) -> Result<Vec<f32>, String> {
    let field = Field::new(params, matrix, bounds)?;
    let mut values = Vec::with_capacity(8 + field.stops.len() * 2);
    values.extend_from_slice(&field.along);
    values.push(f32::from(field.radial));
    values.extend_from_slice(&field.across);
    values.push(field.stops.len() as f32);
    values.extend(field.stops.into_iter().flatten());
    Ok(values)
}

fn box_radius(sigma: f32, boxes: usize) -> (usize, f32) {
    let boxes = boxes.max(1) as f32;
    let variance = sigma * sigma / boxes;
    // The integer box [-r,r] has variance r(r+1)/3. Include the two
    // neighbouring taps fractionally, solving for this pass's variance.
    let radius = (((12. * variance + 1.).sqrt() - 1.) * 0.5).floor();
    let weight = 2. * radius + 1.;
    let edge = radius + 1.;
    let fraction = if edge * edge == variance {
        0.
    } else {
        weight * (variance - radius * edge / 3.) / (2. * (edge * edge - variance))
    };
    (radius as usize, fraction.clamp(0., 1.))
}

fn variable_ramp(radial: bool, stops: usize) -> bool {
    radial || stops > 2
}

/// Local box count. A zero stop must not force the strong end of the same
/// ramp back onto three boxes: the kernel width follows the radius at the
/// sample, and a fourth box is identity wherever that radius is still small.
fn local_box_count(variable: bool, local_sigma: f32) -> usize {
    if variable && local_sigma >= 4. { 4 } else { 3 }
}

/// Whole-image passes. Four boxes run when any sample on this ramp reaches
/// four device pixels; the sharp samples skip that extra pair.
pub fn scheduled_boxes(params: &GradientBlurParameters, sigma: f64) -> usize {
    let Some(ramp) = params.sketch.as_ref() else {
        return 3;
    };
    if !(sigma.is_finite() && sigma > 0.) {
        return 3;
    }
    // f32 matches the sample used by each device pixel and by the WGSL pair.
    let sigma = sigma as f32;
    let max_strength = ramp
        .stops
        .iter()
        .map(|stop| stop.strength as f32)
        .fold(0., f32::max);
    if variable_ramp(ramp.shape == BlurRampShape::Radial, ramp.stops.len())
        && sigma * max_strength >= 4.
    {
        4
    } else {
        3
    }
}

// The existing admission unit is one layer sigma or a backdrop radius times
// 0.75 × sqrt(2). In native controls the backdrop uses 1.5 × authored radius.
fn optical_scale(backdrop: bool) -> f32 {
    if backdrop {
        std::f32::consts::SQRT_2
    } else {
        1.
    }
}

fn optical_levels(backdrop: bool) -> impl Iterator<Item = f32> {
    std::iter::successors(Some(1.5 / optical_scale(backdrop)), |level| {
        (*level < 512.).then(|| (level * 2.).min(512.))
    })
}

/// The native sharp image is the lower half-octave of its 1.5px plate.
/// A fractional maximum still needs both neighboring fixed plates.
pub(crate) fn plate_sigmas(maximum: f32, backdrop: bool) -> Vec<f32> {
    let mut levels = vec![0.];
    if maximum.is_finite() && maximum * optical_scale(backdrop) > 0.75 {
        for level in optical_levels(backdrop) {
            levels.push(level);
            if level >= maximum {
                break;
            }
        }
    }
    levels
}

/// The same plate and GPU uniform contract is used by native, WebGPU and
/// WebGL. The two header words are the per-stage sigma and box-pair count;
/// subsequent words, if present, are center and positive Gaussian weights.
pub fn plate_filter(level: f32, backdrop: bool) -> Vec<f32> {
    if !level.is_finite() || !(0. ..=512.).contains(&level) || level == 0. {
        return Vec::new();
    }
    let sigma = level * optical_scale(backdrop);
    let radius = (4. * sigma).round() as usize;
    if radius <= 192 {
        let sigma = f64::from(sigma);
        let mut weights = vec![sigma as f32, 0.];
        let norm = (1..=radius)
            .map(|k| (-0.5 * (k as f64 / sigma).powi(2)).exp())
            .sum::<f64>()
            * 2.
            + 1.;
        weights.extend(
            (0..=radius).map(|k| ((-0.5 * (k as f64 / sigma).powi(2)).exp() / norm) as f32),
        );
        weights
    } else if sigma > 512. {
        // Two half-variance stages keep each physical operator within its
        // original bound even at the maximum previously admitted backdrop.
        vec![sigma / std::f32::consts::SQRT_2, 8.]
    } else {
        vec![sigma, 4.]
    }
}

pub(crate) fn plate_read_reach(params: &GradientBlurParameters, sigma: f64, backdrop: bool) -> i32 {
    let strongest = params
        .sketch
        .as_ref()
        .map(|ramp| {
            ramp.stops
                .iter()
                .map(|s| s.strength as f32)
                .fold(0., f32::max)
        })
        .unwrap_or(1.);
    let max = (sigma as f32) * strongest;
    if !max.is_finite() || max * optical_scale(backdrop) <= 0.75 {
        return 0;
    }
    let level = optical_levels(backdrop).find(|&l| l >= max).unwrap_or(512.);
    let physical = level * optical_scale(backdrop);
    let taps = (4. * physical).round() as i32;
    if taps <= 192 {
        return taps;
    }
    let stages = if physical > 512. { 2 } else { 1 };
    let sigma = if stages == 2 {
        physical / std::f32::consts::SQRT_2
    } else {
        physical
    };
    let (radius, edge) = box_radius(sigma, 4);
    4 * stages * (radius as i32 + i32::from(edge > 0.))
}

/// Conservative reach for callers that do not distinguish layer and backdrop.
pub fn read_reach(params: &GradientBlurParameters, sigma: f64) -> i32 {
    plate_read_reach(params, sigma, true).max(plate_read_reach(params, sigma, false))
}

// The separable control path is retained for the independent filter checks.
const SHARP_BACKDROP_SIGMA: f32 = 0.7 * std::f32::consts::SQRT_2 * 0.75;
const FULL_BACKDROP_SIGMA: f32 = 1.5 * std::f32::consts::SQRT_2 * 0.75;

struct PlateScratch {
    prefix: Vec<[f64; 4]>,
    original: Vec<[f32; 4]>,
}

fn blur_uniform_plate(
    source: &Surface,
    out: &mut Surface,
    scratch: &mut PlateScratch,
    sigma: f32,
    clamp_edges: bool,
    byte: bool,
) -> Result<(), String> {
    out.pixels.copy_from_slice(&source.pixels);
    if !(sigma > 0.) || out.rect.empty() {
        return Ok(());
    }
    let filter = plate_filter(sigma, clamp_edges);
    let weights = &filter[2..];
    if !weights.is_empty() {
        let [w, h] = [out.rect.w as usize, out.rect.h as usize];
        for horizontal in [true, false] {
            let (lines, len, stride) = if horizontal { (h, w, 1) } else { (w, h, w) };
            for k in 0..lines {
                crate::render_cancellation::checkpoint()?;
                let start = if horizontal { k * w } else { k };
                let line = &mut scratch.original[..len];
                // The scratch line is immutable during each convolution. It
                // doubles as the exact key for the previous output line.
                let mut repeated = k > 0;
                let mut uniform = clamp_edges;
                let first = out.pixels[start].0.map(f32::to_bits);
                for (i, px) in line.iter_mut().enumerate() {
                    let input = out.pixels[start + i * stride].0;
                    if repeated || uniform {
                        let bits = input.map(f32::to_bits);
                        repeated = repeated && bits == px.map(f32::to_bits);
                        uniform = uniform && bits == first;
                    }
                    *px = input;
                }
                if repeated {
                    if horizontal {
                        out.pixels.copy_within(start - w..start, start);
                    } else {
                        for row in out.pixels.chunks_exact_mut(w) {
                            row[k] = row[k - 1];
                        }
                    }
                    continue;
                }
                // For replicated edges every tap of a constant line is the
                // same. Still evaluate the weighted sum once: a normalized
                // f32 kernel need not sum to exactly one in this order.
                let count = if uniform { 1 } else { len };
                for i in 0..count {
                    let mut sum = line[i].map(|v| v * weights[0]);
                    for (d, &weight) in weights.iter().enumerate().skip(1) {
                        let left = if d <= i {
                            line[i - d]
                        } else if clamp_edges {
                            line[0]
                        } else {
                            [0.; 4]
                        };
                        let right = if i + d < len {
                            line[i + d]
                        } else if clamp_edges {
                            line[len - 1]
                        } else {
                            [0.; 4]
                        };
                        for c in 0..4 {
                            sum[c] += (left[c] + right[c]) * weight;
                        }
                    }
                    out.pixels[start + i * stride] = Pixel(sum);
                }
                if uniform {
                    let pixel = out.pixels[start];
                    for i in 1..len {
                        out.pixels[start + i * stride] = pixel;
                    }
                }
            }
            if byte {
                out.quantize_rgba8();
            }
        }
        return Ok(());
    }
    let boxes = filter[1] as usize;
    let (r, edge) = box_radius(filter[0], 4);
    let f = f64::from(edge);
    let divisor = (2 * r + 1) as f64 + 2. * f;
    let [w, h] = [out.rect.w as usize, out.rect.h as usize];
    let prefix = &mut scratch.prefix;
    let original = &mut scratch.original;
    for pass in 0..2 * boxes {
        let horizontal = pass % 2 == 0;
        let (lines, length) = if horizontal { (h, w) } else { (w, h) };
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            if horizontal {
                let row = &out.pixels[line * w..(line + 1) * w];
                for i in 0..w {
                    let pixel = row[i].0;
                    original[i] = pixel;
                    prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
                }
            } else {
                for i in 0..h {
                    let pixel = out.pixels[i * w + line].0;
                    original[i] = pixel;
                    prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
                }
            }
            let sample = |i: i64| -> [f32; 4] {
                if clamp_edges || (0..length as i64).contains(&i) {
                    original[i.clamp(0, length as i64 - 1) as usize]
                } else {
                    [0.; 4]
                }
            };
            let interior_start = (r + 1).min(length);
            let interior_end = length.saturating_sub(r + 1).max(interior_start);
            let edge_pixel = |i: usize| -> Pixel {
                let left = i as i64 - r as i64;
                let right = (i + r) as i64;
                let a = prefix[left.max(0) as usize];
                let b = prefix[(right + 1).min(length as i64) as usize];
                let l = sample(left - 1);
                let hi = sample(right + 1);
                let left_pad = if clamp_edges {
                    (-left).max(0) as f64
                } else {
                    0.
                };
                let right_pad = if clamp_edges {
                    (right + 1 - length as i64).max(0) as f64
                } else {
                    0.
                };
                Pixel(std::array::from_fn(|c| {
                    ((b[c] - a[c]
                        + (left_pad + f) * f64::from(l[c])
                        + (right_pad + f) * f64::from(hi[c]))
                        / divisor) as f32
                }))
            };
            for i in 0..interior_start {
                let offset = if horizontal {
                    line * w + i
                } else {
                    i * w + line
                };
                out.pixels[offset] = edge_pixel(i);
            }
            if horizontal {
                let row = &mut out.pixels[line * w..(line + 1) * w];
                for (i, dst) in row
                    .iter_mut()
                    .enumerate()
                    .take(interior_end)
                    .skip(interior_start)
                {
                    let a = prefix[i - r];
                    let b = prefix[i + r + 1];
                    let l = original[i - r - 1];
                    let hi = original[i + r + 1];
                    *dst = Pixel(std::array::from_fn(|c| {
                        ((b[c] - a[c] + f * f64::from(l[c]) + f * f64::from(hi[c])) / divisor)
                            as f32
                    }));
                }
            } else {
                for i in interior_start..interior_end {
                    let a = prefix[i - r];
                    let b = prefix[i + r + 1];
                    let l = original[i - r - 1];
                    let hi = original[i + r + 1];
                    out.pixels[i * w + line] = Pixel(std::array::from_fn(|c| {
                        ((b[c] - a[c] + f * f64::from(l[c]) + f * f64::from(hi[c])) / divisor)
                            as f32
                    }));
                }
            }
            for i in interior_end..length {
                let offset = if horizontal {
                    line * w + i
                } else {
                    i * w + line
                };
                out.pixels[offset] = edge_pixel(i);
            }
        }
        if byte {
            out.quantize_rgba8();
        }
    }
    Ok(())
}

fn lerp4(left: [f32; 4], right: [f32; 4], t: f32) -> [f32; 4] {
    std::array::from_fn(|channel| left[channel] * (1. - t) + right[channel] * t)
}

#[allow(clippy::too_many_arguments)]
fn apply_optical_plates(
    mut output: Surface,
    original: &Surface,
    origin: Point,
    sigma: f32,
    clamp_edges: bool,
    byte: bool,
    field: &Field,
) -> Result<Surface, String> {
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let levels = plate_sigmas(sigma * strongest, clamp_edges);
    let (w, h) = (output.rect.w as usize, output.rect.h as usize);
    let max_line = w.max(h);
    let _prefix = output.reserve_scratch::<[f64; 4]>(max_line + 1)?;
    let _line = output.reserve_scratch::<[f32; 4]>(max_line)?;
    let mut scratch = PlateScratch {
        prefix: vec![[0.; 4]; max_line + 1],
        original: vec![[0.; 4]; max_line],
    };
    let mut current = original.new_like(original.rect)?;
    let filter_words = levels
        .iter()
        .map(|level| {
            let radius = (4. * level * optical_scale(clamp_edges)).round() as usize;
            if radius <= 192 { 3 + radius } else { 2 }
        })
        .max()
        .unwrap_or(0);
    let _weights = output.reserve_scratch::<f32>(filter_words)?;
    // The local field strength is level-independent. Cache it once when the
    // scratch ledger admits the allocation; otherwise keep the per-level loop.
    let mut _cache_allocation = None;
    let mut locals = Vec::new();
    let mut max_local = f32::NEG_INFINITY;
    let mut cached = false;
    let can_cache = levels.len() > 1 && w > 0 && h > 0;
    #[cfg(not(target_arch = "wasm32"))]
    let cache_admitted = can_cache && output.admits_scratch(w * h * std::mem::size_of::<f32>());
    #[cfg(target_arch = "wasm32")]
    let cache_admitted = can_cache;
    if cache_admitted {
        if let Ok(allocation) = output.reserve_scratch::<f32>(w * h) {
            _cache_allocation = allocation;
            locals.reserve_exact(w * h);
            let (rect_x, rect_y) = (output.rect.x as f32, output.rect.y as f32);
            let (origin_x, origin_y) = (origin.x as f32, origin.y as f32);
            for y in 0..h {
                let wy = rect_y + y as f32 + 0.5 + origin_y;
                let bases = field.row_bases(wy);
                for x in 0..w {
                    let wx = rect_x + x as f32 + 0.5 + origin_x;
                    let local = sigma * field.strength_with_bases(wx, bases);
                    max_local = max_local.max(local);
                    locals.push(local);
                }
            }
            cached = true;
        }
    }
    let mut prev_sigma = 0f32;
    if cached {
        for &level in levels.iter().skip(1) {
            let lo = if prev_sigma > 0. {
                prev_sigma
            } else {
                level * (0.7 / 1.5)
            };
            // The plate at this level is only read by pixels whose local
            // radius reaches past the previous plate boundary.
            if max_local <= lo {
                crate::render_cancellation::checkpoint()?;
                prev_sigma = level;
                continue;
            }
            blur_uniform_plate(
                original,
                &mut current,
                &mut scratch,
                level,
                clamp_edges,
                byte,
            )?;
            let interval = if prev_sigma > 0. {
                (level / lo).log2()
            } else {
                level - lo
            };
            for y in 0..h {
                crate::render_cancellation::checkpoint()?;
                let row = &locals[y * w..(y + 1) * w];
                for x in 0..w {
                    let local = row[x];
                    if local > lo {
                        let index = y * w + x;
                        if local >= level {
                            output.pixels[index] = current.pixels[index];
                        } else {
                            let t = if prev_sigma > 0. {
                                ((local / lo).log2() / interval).clamp(0., 1.)
                            } else {
                                ((local - lo) / interval).clamp(0., 1.)
                            };
                            output.pixels[index] =
                                Pixel(lerp4(output.pixels[index].0, current.pixels[index].0, t));
                        }
                    }
                }
            }
            prev_sigma = level;
        }
    } else {
        for &level in levels.iter().skip(1) {
            blur_uniform_plate(
                original,
                &mut current,
                &mut scratch,
                level,
                clamp_edges,
                byte,
            )?;
            let lo = if prev_sigma > 0. {
                prev_sigma
            } else {
                level * (0.7 / 1.5)
            };
            let interval = if prev_sigma > 0. {
                (level / lo).log2()
            } else {
                level - lo
            };
            for y in 0..h {
                crate::render_cancellation::checkpoint()?;
                for x in 0..w {
                    let wx = output.rect.x as f32 + x as f32 + 0.5 + origin.x as f32;
                    let wy = output.rect.y as f32 + y as f32 + 0.5 + origin.y as f32;
                    let local = sigma * field.strength(wx, wy);
                    if local > lo {
                        let index = y * w + x;
                        if local >= level {
                            output.pixels[index] = current.pixels[index];
                        } else {
                            let t = if prev_sigma > 0. {
                                ((local / lo).log2() / interval).clamp(0., 1.)
                            } else {
                                ((local - lo) / interval).clamp(0., 1.)
                            };
                            output.pixels[index] =
                                Pixel(lerp4(output.pixels[index].0, current.pixels[index].0, t));
                        }
                    }
                }
            }
            prev_sigma = level;
        }
    }
    if byte {
        output.quantize_rgba8();
    }
    Ok(output)
}

pub(crate) fn apply(
    source: Surface,
    params: &GradientBlurParameters,
    matrix: Transform,
    origin: Point,
    sigma: f64,
    clamp_edges: bool,
    byte: bool,
    sharp_layer: bool,
) -> Result<Surface, String> {
    apply_with_boxes(
        source,
        params,
        matrix,
        origin,
        sigma,
        clamp_edges,
        byte,
        sharp_layer,
        None,
        None,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
fn apply_with_boxes(
    mut source: Surface,
    params: &GradientBlurParameters,
    matrix: Transform,
    origin: Point,
    sigma: f64,
    clamp_edges: bool,
    byte: bool,
    sharp_layer: bool,
    boxes_override: Option<usize>,
    uniform_sigma: Option<f32>,
    suppress_sharp: bool,
) -> Result<Surface, String> {
    if !sigma.is_finite() || sigma < 0. || sigma > 8192. {
        return Err("Sketch progressive blur sigma must be in [0,512]".into());
    }
    if source.rect.empty() || sigma == 0. {
        return Ok(source);
    }
    if sigma > 512. && uniform_sigma.is_none() && boxes_override.is_none() {
        let mut factor = 1.0_f64;
        let mut down = source.try_clone()?;
        while sigma / factor > 512. && down.rect.w > 1 && down.rect.h > 1 {
            down = crate::image_mipmap::downsample_linear(&down)?;
            factor *= 2.;
        }
        let scaled_sigma = (sigma / factor).min(512.);
        let scaled_matrix = Transform([
            1. / factor,
            0.,
            0.,
            1. / factor,
            (-f64::from(source.rect.x) - origin.x) / factor,
            (-f64::from(source.rect.y) - origin.y) / factor,
        ])
        .concat(matrix);
        let filtered = apply_with_boxes(
            down,
            params,
            scaled_matrix,
            Point::default(),
            scaled_sigma,
            clamp_edges,
            byte,
            sharp_layer,
            None,
            None,
            suppress_sharp,
        )?;
        let mut upsampled = source.new_like(source.rect)?;
        let dst_w = source.rect.w as usize;
        let dst_h = source.rect.h as usize;
        let src_w = f64::from(filtered.rect.w);
        let src_h = f64::from(filtered.rect.h);
        for y in 0..dst_h {
            crate::render_cancellation::checkpoint()?;
            let sy = ((y as f64 + 0.5) / factor).clamp(0.5, (src_h - 0.5).max(0.5));
            for x in 0..dst_w {
                let sx = ((x as f64 + 0.5) / factor).clamp(0.5, (src_w - 0.5).max(0.5));
                let px = filtered.sample_linear(sx, sy);
                upsampled.pixels[y * dst_w + x] = if byte { px.rgba8_quantized() } else { px };
            }
        }
        return Ok(upsampled);
    }
    if sigma > 512. {
        return Err("Sketch progressive blur sigma must be in [0,512]".into());
    }
    let guard = Rect::new(
        source.rect.x + origin.x.floor() as i32,
        source.rect.y + origin.y.floor() as i32,
        source.rect.w + 1,
        source.rect.h + 1,
    );
    let field = Field::new(params, matrix, guard)?;
    let sigma = sigma as f32;
    // Radial and multi-stop ramps change the radius inside one kernel.
    // Three fractional boxes leave a flat-top residual wherever the local
    // radius is at least four device pixels. A fourth box removes that
    // residual. A sharp stop on the same ramp used to pin every sample to
    // three boxes, including the strong end. The extra pair is now scheduled
    // from the strongest stop and is an identity tap where the local radius
    // is still below four. Two-end linear ramps keep three boxes.
    let variable = variable_ramp(field.radial, field.stops.len());
    let forced = boxes_override.is_some();
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let boxes = boxes_override
        .unwrap_or_else(|| {
            let level = uniform_sigma.unwrap_or(sigma * strongest);
            if variable && level >= 4. { 4 } else { 3 }
        })
        .max(1);
    // Rotated and sheared captures require a separate sharp sampling phase.
    let axis_aligned_backdrop = clamp_edges && matrix.0[1] == 0. && matrix.0[2] == 0.;
    let (sharp_start, sharp_end) = if suppress_sharp {
        (0., 0.)
    } else if axis_aligned_backdrop {
        (SHARP_BACKDROP_SIGMA, FULL_BACKDROP_SIGMA)
    } else if sharp_layer && !clamp_edges && !field.radial {
        // The layer blur sigma is already in authored device-pixel units.
        (0.7, 1.5)
    } else {
        (0., 0.)
    };
    // Native step controls interpolate stationary Gaussian plates in log
    // radius. A prescribed mask changes the output kernel at the sample,
    // not the radii of its neighboring input pixels.
    if uniform_sigma.is_none() && !forced {
        if sigma * strongest * optical_scale(clamp_edges) <= 0.75 {
            return Ok(source);
        }
        let original = source.try_clone()?;
        return apply_optical_plates(source, &original, origin, sigma, clamp_edges, byte, &field);
    }
    let sharp = field
        .stops
        .iter()
        .any(|stop| sigma * stop[1] < sharp_end)
        .then(|| source.try_clone())
        .transpose()?;
    let [w, h] = [source.rect.w as usize, source.rect.h as usize];
    let max_line = w.max(h);
    let _prefix = source.reserve_scratch::<[f64; 4]>(max_line + 1)?;
    let _line = source.reserve_scratch::<[f32; 4]>(max_line)?;
    let mut prefix = vec![[0.; 4]; max_line + 1];
    let mut original = vec![[0.; 4]; max_line];
    for pass in 0..2 * boxes {
        let horizontal = pass % 2 == 0;
        let sharp = if pass + 1 == 2 * boxes {
            sharp.as_ref()
        } else {
            None
        };
        let (lines, length) = if horizontal { (h, w) } else { (w, h) };
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let index = |i: usize| {
                if horizontal {
                    line * w + i
                } else {
                    i * w + line
                }
            };
            // An axis pass only reads this line. Keep its fractional taps
            // before overwriting it so the sharp capture can occupy the
            // second surface without adding a third full-size allocation.
            for i in 0..length {
                let pixel = source.pixels[index(i)].0;
                original[i] = pixel;
                prefix[i + 1] = std::array::from_fn(|c| prefix[i][c] + f64::from(pixel[c]));
            }
            let sample = |i: i64| -> [f32; 4] {
                if clamp_edges || (0..length as i64).contains(&i) {
                    original[i.clamp(0, length as i64 - 1) as usize]
                } else {
                    [0.; 4]
                }
            };
            let box_index = pass / 2;
            for i in 0..length {
                let (x, y) = if horizontal { (i, line) } else { (line, i) };
                let x = (source.rect.x as f32 + x as f32 + 0.5) + origin.x as f32;
                let y = (source.rect.y as f32 + y as f32 + 0.5) + origin.y as f32;
                let local_sigma = uniform_sigma.unwrap_or_else(|| sigma * field.strength(x, y));
                let pixel_boxes = if forced {
                    boxes
                } else {
                    local_box_count(variable, local_sigma)
                };
                // The fourth pair is scheduled for the strong end. Samples
                // whose own radius is still on the three-box calibration
                // copy through, so a sharp stop does not pick up that pair.
                let mut filtered = if box_index >= pixel_boxes {
                    original[i]
                } else {
                    let (r, edge) = box_radius(local_sigma, pixel_boxes);
                    let left = i as i64 - r as i64;
                    let right = (i + r) as i64;
                    let a = prefix[left.max(0) as usize];
                    let b = prefix[(right + 1).min(length as i64) as usize];
                    let l = sample(left - 1);
                    let h = sample(right + 1);
                    let left_pad = if clamp_edges {
                        (-left).max(0) as f64
                    } else {
                        0.
                    };
                    let right_pad = if clamp_edges {
                        (right + 1 - length as i64).max(0) as f64
                    } else {
                        0.
                    };
                    let f = f64::from(edge);
                    let divisor = (2 * r + 1) as f64 + 2. * f;
                    std::array::from_fn(|c| {
                        ((b[c] - a[c]
                            + (left_pad + f) * f64::from(l[c])
                            + (right_pad + f) * f64::from(h[c]))
                            / divisor) as f32
                    })
                };
                let offset = index(i);
                if let Some(sharp) = sharp.filter(|_| local_sigma < sharp_end) {
                    let weight = ((local_sigma - sharp_start) / (sharp_end - sharp_start)).max(0.);
                    filtered = std::array::from_fn(|c| {
                        sharp.pixels[offset].0[c] * (1. - weight) + filtered[c] * weight
                    });
                }
                source.pixels[offset] = Pixel(filtered);
            }
        }
        if byte {
            source.quantize_rgba8();
        }
    }
    Ok(source)
}

#[cfg(test)]
mod tests;
