//! Opt-in affine/vector baking helpers for `export_sketch_baked_report`.
//! Kept in a sibling module so `sketch_export.rs` remains within the repo's
//! file-line budget while the compatibility pre-pass stays unchanged.
use super::sketch_export::sketch_placement;
/// Approximate a parametric arc with cubic segments (standard k = 4/3·tan(Δ/4)),
/// used only by the opt-in `export_sketch_baked` pre-pass so arc-authored
/// leaves can become explicit vector geometry. The default exporter keeps
/// refusing parametric arcs instead of approximating silently.
pub(super) fn baked_arc_commands(
    center: [f64; 2],
    radius: [f64; 2],
    start: f64,
    sweep: f64,
) -> Vec<crate::path::Command> {
    let segments = ((sweep.abs() / std::f64::consts::FRAC_PI_2).ceil() as usize).clamp(1, 32);
    let delta = sweep / segments as f64;
    let k = (4. / 3.) * (delta / 4.).tan();
    let direction = delta.signum();
    let point = |angle: f64| {
        crate::math::Point::new(
            center[0] + angle.cos() * radius[0],
            center[1] + angle.sin() * radius[1],
        )
    };
    let tangent = |angle: f64| {
        crate::math::Point::new(
            -angle.sin() * radius[0] * direction,
            angle.cos() * radius[1] * direction,
        )
    };
    let mut commands = Vec::with_capacity(segments);
    for index in 0..segments {
        let a0 = start + delta * index as f64;
        let a1 = a0 + delta;
        let p0 = point(a0);
        let p3 = point(a1);
        let t0 = tangent(a0);
        let t1 = tangent(a1);
        commands.push(crate::path::Command::Cubic(
            crate::math::Point::new(p0.x + t0.x * k, p0.y + t0.y * k),
            crate::math::Point::new(p3.x - t1.x * k, p3.y - t1.y * k),
            p3,
        ));
    }
    commands
}

pub(super) fn baked_explicit_path(path: &crate::path::Path) -> crate::path::Path {
    let mut commands = Vec::with_capacity(path.commands.len() * 2);
    for command in &path.commands {
        match command {
            crate::path::Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => commands.extend(baked_arc_commands(
                [center.x, center.y],
                [radius.x, radius.y],
                *start,
                *sweep,
            )),
            other => commands.push(other.clone()),
        }
    }
    crate::path::Path {
        commands,
        ..Default::default()
    }
}

/// Run the opt-in Sketch compatibility baking pre-pass over `doc` in place:
/// - normalize Figma outline masks so Sketch does not render their own paints;
/// - bake affine transforms and parametric shapes across page roots and
///   detached forests, preserving text, lines, images and pen networks without
///   ever falling back to empty paths (unbakeable leaves stay non-rigid so the
///   exporter fails closed).
pub(super) fn bake_document(doc: &mut crate::scene::Document) -> usize {
    let mut baked = 0usize;
    for node in doc.nodes.values_mut() {
        // Figma OUTLINE masks and Sketch outline masks (clippingMaskMode 0)
        // clip to the path the same way. The remap is exact only when the
        // mask shape itself paints nothing: Sketch renders a mask layer's own
        // style while Figma ignores it. Painted outline masks and luminance
        // masks keep the default refusal.
        if node.mask && node.mask_type.as_deref() == Some("outline") {
            for paint in node.fills.iter_mut() {
                paint.visible = false;
            }
            for stroke in node.strokes.iter_mut() {
                stroke.visible = false;
            }
            node.mask_type = Some("shape".into());
            baked += 1;
        }
    }
    let roots: Vec<String> = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter().cloned())
        .collect();
    let node_metadata = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("nodeMetadata"))
        .cloned();
    let mut visited = std::collections::BTreeSet::new();
    let mut fonts: Option<crate::font::Fonts> = None;
    for root in roots {
        baked += baked_subtree(
            &mut doc.nodes,
            root.as_str(),
            None,
            &mut visited,
            &doc.fonts,
            &mut fonts,
            node_metadata.as_ref(),
        );
    }
    // The exporter's refusal walk covers every node, including ones detached
    // from the page tree; bake those forests as extra roots.
    loop {
        let orphan = doc.nodes.keys().find(|id| !visited.contains(*id)).cloned();
        let Some(orphan) = orphan else { break };
        baked += baked_subtree(
            &mut doc.nodes,
            orphan.as_str(),
            None,
            &mut visited,
            &doc.fonts,
            &mut fonts,
            node_metadata.as_ref(),
        );
    }
    baked
}

fn valid_coord(value: f64) -> bool {
    value.is_finite() && value.abs() <= 1e7
}

fn valid_extent(value: f64) -> bool {
    value.is_finite() && value > 0. && value <= 1e7
}

fn mapped_box_bounds(width: f64, height: f64, a: f64, b: f64, c: f64, d: f64) -> Option<[f64; 4]> {
    let corners = [
        (c * height, d * height),
        (a * width, b * width),
        (a * width + c * height, b * width + d * height),
        (0., 0.),
    ];
    let min_x = corners.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let min_y = corners.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let max_x = corners.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
    let new_w = max_x - min_x;
    let new_h = max_y - min_y;
    (valid_coord(min_x) && valid_coord(min_y) && valid_extent(new_w) && valid_extent(new_h))
        .then_some([min_x, min_y, new_w, new_h])
}

fn scale_network(network: &crate::scene::Network, sx: f64, sy: f64) -> Option<crate::scene::Network> {
    let mut scaled = network.clone();
    for vertex in &mut scaled.vertices {
        vertex.x *= sx;
        vertex.y *= sy;
        if !valid_coord(vertex.x) || !valid_coord(vertex.y) {
            return None;
        }
    }
    for edge in &mut scaled.edges {
        for handle in [&mut edge.c1, &mut edge.c2].into_iter().flatten() {
            handle.x *= sx;
            handle.y *= sy;
            if !valid_coord(handle.x) || !valid_coord(handle.y) {
                return None;
            }
        }
    }
    Some(scaled)
}

fn bake_network_affine(
    network: &crate::scene::Network,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    min_x: f64,
    min_y: f64,
) -> Option<crate::scene::Network> {
    let mut baked = network.clone();
    let map_xy = |px: f64, py: f64| -> Option<(f64, f64)> {
        let nx = a * px + c * py - min_x;
        let ny = b * px + d * py - min_y;
        (valid_coord(nx) && valid_coord(ny)).then_some((nx, ny))
    };
    for vertex in &mut baked.vertices {
        let (nx, ny) = map_xy(vertex.x, vertex.y)?;
        vertex.x = nx;
        vertex.y = ny;
    }
    for edge in &mut baked.edges {
        for handle in [&mut edge.c1, &mut edge.c2].into_iter().flatten() {
            let (nx, ny) = map_xy(handle.x, handle.y)?;
            handle.x = nx;
            handle.y = ny;
        }
    }
    Some(baked)
}

fn scale_point_corner_radii(
    node: &crate::scene::Node,
    scale: f64,
    allow_scale: bool,
) -> Option<Option<String>> {
    let Some(raw) = node.bindings.get(crate::sketch_keys::POINT_CORNER_RADII) else {
        return Some(None);
    };
    let radii: Vec<f64> = serde_json::from_str(raw).ok()?;
    if !radii.iter().any(|r| *r > 0.) {
        return Some(None);
    }
    if !allow_scale {
        return None;
    }
    let scaled: Vec<f64> = radii
        .into_iter()
        .map(|r| (r * scale).clamp(0., 1e7))
        .collect();
    if scaled.iter().any(|r| !r.is_finite()) {
        return None;
    }
    serde_json::to_string(&scaled).ok().map(Some)
}

fn bake_uniform_scaled_text(
    node: &mut crate::scene::Node,
    scale: f64,
    rotation: crate::math::Transform,
) -> bool {
    let new_width = node.width * scale;
    let new_height = node.height * scale;
    let new_font_size = node.font_size * scale;
    if !valid_extent(new_width)
        || !valid_extent(new_height)
        || !new_font_size.is_finite()
        || !(1. ..=4096.).contains(&new_font_size)
    {
        return false;
    }
    let mut candidate = node.clone();
    candidate.transform = rotation;
    candidate.width = new_width;
    candidate.height = new_height;
    candidate.font_size = new_font_size;
    if let Some(style) = candidate.text_style.as_mut() {
        style.letter_spacing *= scale;
        style.paragraph_spacing *= scale;
        style.paragraph_indent *= scale;
        if let Some(px) = style.line_height_pixels.as_mut() {
            *px *= scale;
        }
        if let Some(ls) = style.list_spacing.as_mut() {
            *ls *= scale;
        }
    }
    for run in candidate.text_runs.iter_mut() {
        if let Some(size) = run.font_size.as_mut() {
            *size *= scale;
        }
        if let Some(spacing) = run.letter_spacing.as_mut() {
            *spacing *= scale;
        }
        if let Some(offset) = run.baseline_offset.as_mut() {
            *offset *= scale;
        }
        if let Some(paragraph) = run.paragraph.as_mut() {
            paragraph.minimum_line_height *= scale;
            paragraph.maximum_line_height *= scale;
            paragraph.spacing *= scale;
            paragraph.indent *= scale;
        }
    }
    for stroke in candidate.strokes.iter_mut() {
        stroke.width *= scale;
    }
    if let Some(raw) = candidate
        .bindings
        .get(crate::sketch_keys::PARAGRAPH_LINE_SPACING)
        .cloned()
    {
        if let Ok(mut map) = serde_json::from_str::<std::collections::BTreeMap<String, f64>>(&raw) {
            for value in map.values_mut() {
                *value *= scale;
            }
            if map.values().all(|v| v.is_finite() && *v > 0. && *v <= 10000.)
                && let Ok(encoded) = serde_json::to_string(&map)
            {
                candidate
                    .bindings
                    .insert(crate::sketch_keys::PARAGRAPH_LINE_SPACING.into(), encoded);
            } else {
                candidate
                    .bindings
                    .remove(crate::sketch_keys::PARAGRAPH_LINE_SPACING);
            }
        } else {
            candidate
                .bindings
                .remove(crate::sketch_keys::PARAGRAPH_LINE_SPACING);
        }
    }
    if crate::text_model::validate_node(&candidate).is_err() || candidate.validate_strokes().is_err()
    {
        return false;
    }
    *node = candidate;
    true
}

fn bake_outlined_text(
    node: &mut crate::scene::Node,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    x: f64,
    y: f64,
    font_resources: &std::collections::BTreeMap<String, crate::font::FontResource>,
    fonts_cache: &mut Option<crate::font::Fonts>,
) -> bool {
    if node.text.trim().is_empty() {
        return false;
    }
    let primary_fill = node
        .fills
        .iter()
        .find(|p| p.visible && p.kind == "solid" && !p.color.is_empty())
        .map(|p| p.color.as_str());
    if node.text_runs.iter().any(|run| {
        run.color
            .as_deref()
            .is_some_and(|color| Some(color) != primary_fill)
    }) {
        return false;
    }
    let fonts = match fonts_cache.as_ref() {
        Some(existing) => existing,
        None => {
            let Ok(built) = crate::font::Fonts::new().with_resources(font_resources) else {
                return false;
            };
            fonts_cache.insert(built)
        }
    };
    let Ok(outline) = fonts.node_path_shared(node) else {
        return false;
    };
    if outline.commands.is_empty() {
        return false;
    }
    let Ok(mut fill) = crate::vector_geometry::encode(&baked_explicit_path(&outline)) else {
        return false;
    };
    if fill.is_empty() {
        return false;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut visit_pt = |px: f64, py: f64| -> bool {
        let mx = a * px + c * py;
        let my = b * px + d * py;
        if !valid_coord(mx) || !valid_coord(my) {
            return false;
        }
        min_x = min_x.min(mx);
        min_y = min_y.min(my);
        max_x = max_x.max(mx);
        max_y = max_y.max(my);
        true
    };
    for curve in &fill {
        let ok = match curve {
            crate::vector_geometry::Curve::Move(p) | crate::vector_geometry::Curve::Line(p) => {
                visit_pt(p[0], p[1])
            }
            crate::vector_geometry::Curve::Quad(p) => {
                visit_pt(p[0], p[1]) && visit_pt(p[2], p[3])
            }
            crate::vector_geometry::Curve::Cubic(p) => {
                visit_pt(p[0], p[1]) && visit_pt(p[2], p[3]) && visit_pt(p[4], p[5])
            }
            crate::vector_geometry::Curve::Close => true,
        };
        if !ok {
            return false;
        }
    }
    let new_w = max_x - min_x;
    let new_h = max_y - min_y;
    let tx = x + min_x;
    let ty = y + min_y;
    if !valid_extent(new_w) || !valid_extent(new_h) || !valid_coord(tx) || !valid_coord(ty) {
        return false;
    }
    let mut coords_ok = true;
    baked_curves(&mut fill, &mut |values, offset| {
        let (px, py) = (values[offset], values[offset + 1]);
        values[offset] = a * px + c * py - min_x;
        values[offset + 1] = b * px + d * py - min_y;
        if !valid_coord(values[offset]) || !valid_coord(values[offset + 1]) {
            coords_ok = false;
        }
    });
    if !coords_ok {
        return false;
    }
    let geometry = crate::vector_geometry::VectorGeometry {
        fill_rule: "nonzero".into(),
        fill,
        stroke: None,
        corner_source: None,
    };
    if geometry
        .shared_network(crate::vector_geometry::MAX_COMMANDS)
        .ok()
        .flatten()
        .is_none()
    {
        return false;
    }
    node.kind = "vector".into();
    node.vector_geometry = Some(std::sync::Arc::new(geometry));
    node.network = None;
    node.text.clear();
    node.text_runs.clear();
    node.text_style = None;
    node.text_path = None;
    for key in [
        crate::sketch_keys::SOURCE_FONTS,
        crate::sketch_keys::TEXT_VERTICAL_ALIGNMENT,
        crate::sketch_keys::TEXT_TRANSFORM,
        crate::sketch_keys::TEXT_ALLOWS_TIGHTENING,
        crate::sketch_keys::UNDERLINE_STYLES,
        crate::sketch_keys::PARAGRAPH_LINE_SPACING,
        crate::sketch_keys::TEXT_KERNING,
    ] {
        node.bindings.remove(key);
    }
    node.transform = crate::math::Transform([1., 0., 0., 1., tx, ty]);
    node.width = new_w;
    node.height = new_h;
    node.corner_radius = 0.;
    true
}

fn primitive_shape_path(node: &crate::scene::Node) -> Option<crate::path::Path> {
    let corners = [
        crate::math::Point::new(0., 0.),
        crate::math::Point::new(node.width, 0.),
        crate::math::Point::new(node.width, node.height),
        crate::math::Point::new(0., node.height),
    ];
    match node.kind.as_str() {
        "rect" | "rectangle" if node.radii.iter().any(|r| *r > 0.) => Some(
            crate::authoring_shapes::rounded_polygon_radii_smoothed(
                &corners,
                &node.radii,
                node.smoothing,
            )
            .unwrap_or_else(|_| crate::path::Path::polygon(&corners, true)),
        ),
        "rect" | "rectangle" => Some(crate::path::Path::polygon(&corners, true)),
        "ellipse" => Some(crate::authoring_shapes::rounded_ellipse_arc(
            node.width,
            node.height,
            node.arc.unwrap_or(crate::scene::EllipseArc {
                start_angle: 0.,
                sweep_angle: std::f64::consts::TAU,
                inner_radius: 0.,
            }),
            node.corner_radius,
        )),
        "star" | "polygon" => {
            let count = node.points.clamp(3, 128) * if node.kind == "star" { 2 } else { 1 };
            let star = node.kind == "star";
            let ring: Vec<crate::math::Point> = (0..count)
                .map(|i| {
                    let angle = i as f64 * std::f64::consts::TAU / count as f64
                        - std::f64::consts::FRAC_PI_2;
                    let radius = if star && i % 2 != 0 {
                        node.inner_radius
                    } else {
                        1.
                    };
                    crate::math::Point::new(
                        node.width / 2. + node.width / 2. * radius * angle.cos(),
                        node.height / 2. + node.height / 2. * radius * angle.sin(),
                    )
                })
                .collect();
            Some(if node.corner_radius > 0. {
                crate::authoring_shapes::rounded_polygon(&ring, node.corner_radius)
            } else {
                crate::path::Path {
                    commands: std::iter::once(crate::path::Command::Move(ring[0]))
                        .chain(ring[1..].iter().map(|p| crate::path::Command::Line(*p)))
                        .chain(std::iter::once(crate::path::Command::Close))
                        .collect(),
                    ..Default::default()
                }
            })
        }
        _ => None,
    }
}

/// One node of the opt-in baked pre-pass. `pending` premultiplies the node's
/// transform with the un-applied linear part of an ancestor so world geometry
/// stays exact while containers become Sketch-representable:
/// - a shear-free placement (rotation ∘ scale) keeps its rotation, rescales
///   the box and propagates the pure scale to children;
/// - a sheared placement without its own box paints flattens to the mapped
///   axis-aligned bounds and propagates the full linear part;
/// - a sheared placement with visible fills/strokes keeps the default
///   refusal because Sketch cannot represent a sheared box losslessly;
/// - leaves bake vector curves/networks, lines, text (uniform live scaling or
///   glyph outlining), and shear-free images; unbakeable leaves stay untouched
///   so the exporter fails closed rather than dropping geometry.
pub(super) fn baked_subtree(
    doc: &mut crate::scene::DocumentNodes,
    id: &str,
    pending: Option<crate::math::Transform>,
    visited: &mut std::collections::BTreeSet<String>,
    font_resources: &std::collections::BTreeMap<String, crate::font::FontResource>,
    fonts_cache: &mut Option<crate::font::Fonts>,
    node_metadata: Option<&serde_json::Value>,
) -> usize {
    if !visited.insert(id.to_owned()) {
        return 0;
    }
    let Some(node) = doc.get_mut(id) else {
        return 0;
    };
    if let Some(pending) = pending {
        node.transform = pending.concat(node.transform);
    }
    let children: Vec<String> = node.children.clone();
    let rigid = sketch_placement(node).is_some();
    let parametric = matches!(node.kind.as_str(), "ellipse" | "star" | "polygon")
        && (node.arc.is_some() || node.corner_radius != 0.);
    // Independent stroke topology collapses onto the fill outline (the
    // vector-network encoder walks stroke-preferred curves but compares the
    // fill); an empty stroke geometry with active stroke paints keeps
    // refusing instead of inventing a stroke.
    let mut collapsed_stroke = 0usize;
    if let Some(geometry) = node.vector_geometry.as_ref()
        && geometry
            .stroke
            .as_ref()
            .is_some_and(|stroke| *stroke != geometry.fill)
    {
        let stroke_was_empty = geometry.stroke.as_ref().unwrap().is_empty();
        if !stroke_was_empty || node.strokes.is_empty() {
            let shared = std::sync::Arc::make_mut(node.vector_geometry.as_mut().unwrap());
            shared.stroke = None;
            collapsed_stroke = 1;
            if rigid && !parametric {
                return 1 + children
                    .into_iter()
                    .map(|child| {
                        baked_subtree(
                            doc,
                            child.as_str(),
                            None,
                            visited,
                            font_resources,
                            fonts_cache,
                            node_metadata,
                        )
                    })
                    .sum::<usize>();
            }
        } else {
            return children
                .into_iter()
                .map(|child| {
                    baked_subtree(
                        doc,
                        child.as_str(),
                        None,
                        visited,
                        font_resources,
                        fonts_cache,
                        node_metadata,
                    )
                })
                .sum::<usize>();
        }
    }
    if rigid && !parametric {
        return children
            .into_iter()
            .map(|child| {
                baked_subtree(
                    doc,
                    child.as_str(),
                    None,
                    visited,
                    font_resources,
                    fonts_cache,
                    node_metadata,
                )
            })
            .sum::<usize>()
            + usize::from(pending.is_some())
            + collapsed_stroke;
    }
    let [a, b, c, d, x, y] = node.transform.0;
    let determinant = a * d - b * c;
    let recurse_plain = |doc: &mut crate::scene::DocumentNodes,
                         children: &[String],
                         visited: &mut std::collections::BTreeSet<String>,
                         fonts_cache: &mut Option<crate::font::Fonts>| {
        children
            .iter()
            .map(|child| {
                baked_subtree(
                    doc,
                    child,
                    None,
                    visited,
                    font_resources,
                    fonts_cache,
                    node_metadata,
                )
            })
            .sum::<usize>()
    };
    if !determinant.is_finite() || determinant.abs() < 1e-12 {
        return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
    }
    let scale_x = (a * a + b * b).sqrt();
    let scale_y = (c * c + d * d).sqrt();
    let shear_free = (a * c + b * d).abs() < 1e-9 * (scale_x * scale_y).max(1.);
    let uniform_scale = shear_free
        && scale_x.is_finite()
        && scale_y.is_finite()
        && scale_x > 1e-12
        && scale_y > 1e-12
        && (scale_x - scale_y).abs() <= 1e-9 * scale_x.max(scale_y);
    let has_radii = node.radii.iter().any(|radius| *radius != 0.);
    let paints_box = node.fills.iter().any(|paint| paint.visible)
        || node.strokes.iter().any(|stroke| stroke.visible);
    let rotation = (shear_free
        && scale_x.is_finite()
        && scale_y.is_finite()
        && scale_x > 1e-12
        && scale_y > 1e-12)
        .then(|| {
            crate::math::Transform([a / scale_x, b / scale_x, c / scale_y, d / scale_y, x, y])
        });
    if !children.is_empty() {
        if let Some(rotation) = rotation {
            if has_radii && !uniform_scale {
                // A non-uniform scale turns circular corner radii into
                // elliptical arcs Sketch cannot encode as scalar radii.
                return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
            }
            let new_w = node.width * scale_x;
            let new_h = node.height * scale_y;
            if !valid_extent(new_w) || !valid_extent(new_h) {
                return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
            }
            let scaled_net = match node.network.as_deref() {
                Some(net) => match scale_network(net, scale_x, scale_y) {
                    Some(scaled) => Some(scaled),
                    None => {
                        return collapsed_stroke
                            + recurse_plain(doc, &children, visited, fonts_cache);
                    }
                },
                None => None,
            };
            // Keep the rotation on the container, rescale the box, and hand
            // the pure scale to the children: R∘S∘K = R∘(S∘K).
            let scale = crate::math::Transform([scale_x, 0., 0., scale_y, 0., 0.]);
            if let Some(geometry) = node.vector_geometry.as_mut() {
                let shared = std::sync::Arc::make_mut(geometry);
                shared.scale(scale_x.max(1e-12), scale_y.max(1e-12));
            }
            if let Some(net) = scaled_net {
                node.network = Some(std::sync::Arc::new(net));
            }
            node.transform = rotation;
            node.width = new_w;
            node.height = new_h;
            if has_radii {
                node.radii = node.radii.map(|radius| {
                    if radius >= 1e7 {
                        1e7
                    } else {
                        (radius * scale_x).clamp(0., 1e7)
                    }
                });
            }
            node.corner_radius = 0.;
            return 1 + children
                .into_iter()
                .map(|child| {
                    baked_subtree(
                        doc,
                        child.as_str(),
                        Some(scale),
                        visited,
                        font_resources,
                        fonts_cache,
                        node_metadata,
                    )
                })
                .sum::<usize>();
        }
        if paints_box {
            // A sheared box with its own paint cannot be represented
            // losslessly; keep the default refusal for this node.
            return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
        }
        let Some([min_x, min_y, new_w, new_h]) = mapped_box_bounds(node.width, node.height, a, b, c, d)
        else {
            return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
        };
        let tx = x + min_x;
        let ty = y + min_y;
        if !valid_coord(tx) || !valid_coord(ty) {
            return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
        }
        let baked_net = match node.network.as_deref() {
            Some(net) => match bake_network_affine(net, a, b, c, d, min_x, min_y) {
                Some(baked) => Some(baked),
                None => {
                    return collapsed_stroke + recurse_plain(doc, &children, visited, fonts_cache);
                }
            },
            None => None,
        };
        if let Some(geometry) = node.vector_geometry.take() {
            let mut geometry = (*geometry).clone();
            let mut bake = |values: &mut [f64], offset: usize| {
                let (px, py) = (values[offset], values[offset + 1]);
                values[offset] = a * px + c * py - min_x;
                values[offset + 1] = b * px + d * py - min_y;
            };
            let mut fills = std::mem::take(&mut geometry.fill);
            baked_curves(&mut fills, &mut bake);
            geometry.fill = fills;
            if let Some(strokes) = geometry.stroke.as_mut() {
                let mut moved = std::mem::take(strokes);
                baked_curves(&mut moved, &mut bake);
                geometry.stroke = Some(moved);
            }
            node.vector_geometry = Some(std::sync::Arc::new(geometry));
        }
        if let Some(net) = baked_net {
            node.network = Some(std::sync::Arc::new(net));
        }
        node.transform = crate::math::Transform([1., 0., 0., 1., tx, ty]);
        node.width = new_w;
        node.height = new_h;
        node.corner_radius = 0.;
        let child_pending = crate::math::Transform([a, b, c, d, -min_x, -min_y]);
        return 1 + children
            .into_iter()
            .map(|child| {
                baked_subtree(
                    doc,
                    child.as_str(),
                    Some(child_pending),
                    visited,
                    font_resources,
                    fonts_cache,
                    node_metadata,
                )
            })
            .sum::<usize>();
    }

    // Leaf nodes (`children.is_empty()`). Never fall back to `Path::default()`;
    // every unbakeable leaf returns without clearing its non-rigid transform so
    // `required_sketch_placement` fails closed.
    if node.instance.is_some() {
        return collapsed_stroke;
    }

    // 1. Text leaf: preserve editable live text under uniform shear-free scale;
    //    outline sheared/non-uniform text into explicit glyph curves.
    if node.kind == "text" {
        if uniform_scale
            && node.text_path.is_none()
            && let Some(rotation) = rotation
            && bake_uniform_scaled_text(node, scale_x, rotation)
        {
            return 1;
        }
        if bake_outlined_text(node, a, b, c, d, x, y, font_resources, fonts_cache) {
            return 1;
        }
        return collapsed_stroke;
    }

    // 2. Image leaf (or image-filled rectangle, including imported Sketch
    //    bitmaps) under shear-free scale: resize box and keep bitmap/image
    //    identity; fail closed on shear or aspect-changing non-uniform crops.
    let has_visible_image_fill = node
        .fills
        .iter()
        .any(|paint| paint.visible && paint.kind == "image");
    if node.kind == "image"
        || (matches!(node.kind.as_str(), "rect" | "rectangle")
            && has_visible_image_fill
            && node.vector_geometry.is_none()
            && node.network.is_none())
    {
        if let Some(rotation) = rotation {
            let new_w = node.width * scale_x;
            let new_h = node.height * scale_y;
            let has_tile = node.fills.iter().any(|p| p.visible && p.tile.is_some());
            let stretch_only = node
                .fills
                .iter()
                .filter(|p| p.visible && p.kind == "image")
                .all(|p| p.fit == "stretch" && p.transform.is_none());
            if valid_extent(new_w)
                && valid_extent(new_h)
                && !has_tile
                && (uniform_scale || (!has_radii && stretch_only))
            {
                node.transform = rotation;
                node.width = new_w;
                node.height = new_h;
                if has_radii {
                    node.radii = node.radii.map(|radius| {
                        if radius >= 1e7 {
                            1e7
                        } else {
                            (radius * scale_x).clamp(0., 1e7)
                        }
                    });
                }
                node.corner_radius = 0.;
                return 1;
            }
        }
        return collapsed_stroke;
    }

    // 3. Hotspot or empty box container (`frame`, `group`, `section`, `slice`):
    //    preserve layer identity under shear-free scale; fail closed on shear.
    let has_hotspot_binding = node.bindings.contains_key(super::SKETCH_SOURCE_HOTSPOT)
        || node_metadata
            .and_then(|meta| meta.get(&node.id))
            .and_then(|entry| entry.get("bindings"))
            .and_then(|bindings| bindings.get(super::SKETCH_SOURCE_HOTSPOT))
            .is_some();
    let is_hotspot = node.kind == "rectangle"
        && has_hotspot_binding
        && node.fills.is_empty()
        && node.strokes.is_empty()
        && node.effects.is_empty()
        && node.vector_geometry.is_none()
        && node.network.is_none();
    if is_hotspot || matches!(node.kind.as_str(), "frame" | "group" | "section" | "slice") {
        if let Some(rotation) = rotation
            && (!has_radii || uniform_scale)
        {
            let new_w = node.width * scale_x;
            let new_h = node.height * scale_y;
            if valid_extent(new_w) && valid_extent(new_h) {
                node.transform = rotation;
                node.width = new_w;
                node.height = new_h;
                if has_radii {
                    node.radii = node.radii.map(|radius| {
                        if radius >= 1e7 {
                            1e7
                        } else {
                            (radius * scale_x).clamp(0., 1e7)
                        }
                    });
                }
                node.corner_radius = 0.;
                return 1;
            }
        }
        return collapsed_stroke;
    }

    let Some([min_x, min_y, new_w, new_h]) = mapped_box_bounds(node.width, node.height, a, b, c, d)
    else {
        return collapsed_stroke;
    };
    let tx = x + min_x;
    let ty = y + min_y;
    if !valid_coord(tx) || !valid_coord(ty) {
        return collapsed_stroke;
    }

    // 4. Explicit `vector_geometry` leaf (including parametric shapes).
    if node.vector_geometry.is_some() {
        let mut geometry = (**node.vector_geometry.as_ref().unwrap()).clone();
        let mut coords_ok = true;
        let mut bake = |values: &mut [f64], offset: usize| {
            let (px, py) = (values[offset], values[offset + 1]);
            values[offset] = a * px + c * py - min_x;
            values[offset + 1] = b * px + d * py - min_y;
            if !valid_coord(values[offset]) || !valid_coord(values[offset + 1]) {
                coords_ok = false;
            }
        };
        let mut fills = std::mem::take(&mut geometry.fill);
        baked_curves(&mut fills, &mut bake);
        geometry.fill = fills;
        if let Some(strokes) = geometry.stroke.as_mut() {
            let mut moved = std::mem::take(strokes);
            baked_curves(&mut moved, &mut bake);
            geometry.stroke = Some(moved);
        }
        if !coords_ok {
            return collapsed_stroke;
        }
        node.vector_geometry = Some(std::sync::Arc::new(geometry));
        node.network = None;
        if parametric {
            node.kind = "vector".into();
            node.arc = None;
        }
        node.transform = crate::math::Transform([1., 0., 0., 1., tx, ty]);
        node.width = new_w;
        node.height = new_h;
        node.corner_radius = 0.;
        return 1;
    }

    // 5. Line leaf and explicit pen-vector `network` leaf.
    if node.kind == "line" || node.network.is_some() {
        let source_network = if let Some(net) = node.network.as_deref() {
            if net.vertices.is_empty() {
                return collapsed_stroke;
            }
            std::borrow::Cow::Borrowed(net)
        } else {
            std::borrow::Cow::Owned(crate::scene::Network {
                filled_faces: None,
                curve_modes: None,
                vertices: vec![
                    crate::scene::Vertex {
                        id: "a".into(),
                        x: 0.,
                        y: 0.,
                    },
                    crate::scene::Vertex {
                        id: "b".into(),
                        x: node.width,
                        y: node.height,
                    },
                ],
                edges: vec![crate::scene::Edge {
                    id: "ab".into(),
                    from: "a".into(),
                    to: "b".into(),
                    c1: None,
                    c2: None,
                }],
                fill_rule: "nonzero".into(),
            })
        };
        let Some(scaled_radii) = scale_point_corner_radii(node, scale_x, uniform_scale) else {
            return collapsed_stroke;
        };
        let Some(baked_net) = bake_network_affine(&source_network, a, b, c, d, min_x, min_y) else {
            return collapsed_stroke;
        };
        let was_line = node.kind == "line";
        node.kind = "vector".into();
        node.network = Some(std::sync::Arc::new(baked_net));
        if was_line {
            node.bindings
                .insert(crate::sketch_keys::OPEN_PATH.into(), "true".into());
            node.bindings
                .remove(crate::sketch_keys::SOURCE_ZERO_EXTENT);
        }
        node.bindings
            .remove(crate::sketch_keys::SOURCE_ROUNDED_PATH);
        if let Some(radii) = scaled_radii {
            node.bindings
                .insert(crate::sketch_keys::POINT_CORNER_RADII.into(), radii);
        }
        node.transform = crate::math::Transform([1., 0., 0., 1., tx, ty]);
        node.width = new_w;
        node.height = new_h;
        node.corner_radius = 0.;
        return 1;
    }

    // 6. Primitive vectorizable shapes (`rect`/`rectangle`, `ellipse`, `star`,
    //    `polygon`). All other unknown leaves fail closed without mutation.
    let Some(path) = primitive_shape_path(node) else {
        return collapsed_stroke;
    };
    let Ok(mut fill) = crate::vector_geometry::encode(&baked_explicit_path(&path)) else {
        return collapsed_stroke;
    };
    if fill.is_empty() {
        return collapsed_stroke;
    }
    let mut coords_ok = true;
    baked_curves(&mut fill, &mut |values, offset| {
        let (px, py) = (values[offset], values[offset + 1]);
        values[offset] = a * px + c * py - min_x;
        values[offset + 1] = b * px + d * py - min_y;
        if !valid_coord(values[offset]) || !valid_coord(values[offset + 1]) {
            coords_ok = false;
        }
    });
    if !coords_ok {
        return collapsed_stroke;
    }
    node.kind = "vector".into();
    node.arc = None;
    node.vector_geometry = Some(std::sync::Arc::new(
        crate::vector_geometry::VectorGeometry {
            fill_rule: "nonzero".into(),
            fill,
            stroke: None,
            corner_source: None,
        },
    ));
    node.transform = crate::math::Transform([1., 0., 0., 1., tx, ty]);
    node.width = new_w;
    node.height = new_h;
    node.corner_radius = 0.;
    1
}

pub(super) fn baked_curves(
    curves: &mut [crate::vector_geometry::Curve],
    bake: &mut impl FnMut(&mut [f64], usize),
) {
    for curve in curves.iter_mut() {
        match curve {
            crate::vector_geometry::Curve::Move(p) | crate::vector_geometry::Curve::Line(p) => {
                bake(p, 0)
            }
            crate::vector_geometry::Curve::Quad(p) => {
                bake(p, 0);
                bake(p, 2);
            }
            crate::vector_geometry::Curve::Cubic(p) => {
                bake(p, 0);
                bake(p, 2);
                bake(p, 4);
            }
            crate::vector_geometry::Curve::Close => {}
        }
    }
}

pub(super) const COMPONENT_SLOT_EXPANDED_NOTE: &str = "component-slot-instances-expanded";

/// Compatibility-only expansion: instances with populated Figma-style slots
/// cannot stay live Sketch symbol instances because Sketch cannot attach an
/// authored subtree to a symbol instance. Resolve and detach those instances
/// into ordinary groups/layers that render the same content. Returns the
/// number of expanded instances; on any failure the source stays untouched.
pub(super) fn expand_populated_slot_instances(doc: &mut crate::scene::Document) -> usize {
    if !doc.nodes.values().any(|node| {
        node.instance
            .as_ref()
            .is_some_and(|instance| !instance.slot_contents.is_empty())
    }) {
        return 0;
    }
    let mut resolved = doc.clone();
    if crate::components::resolve(&mut resolved).is_err() {
        return 0;
    }
    let targets: std::collections::BTreeSet<String> = resolved
        .nodes
        .values()
        .filter(|node| {
            node.instance
                .as_ref()
                .is_some_and(|instance| !instance.slot_contents.is_empty())
        })
        .map(|node| node.id.clone())
        .collect();
    if targets.is_empty() {
        return 0;
    }
    for id in &targets {
        if let Some(node) = resolved.nodes.get_mut(id) {
            node.instance = None;
            node.component_key = None;
        }
    }
    for node in resolved.nodes.values_mut() {
        if node
            .instance_origin
            .as_ref()
            .is_some_and(|origin| targets.contains(&origin.owner))
        {
            node.instance_origin = None;
        }
    }
    *doc = resolved;
    targets.len()
}

#[cfg(test)]
mod tests {
    use super::super::{
        SketchExportOptions, export_sketch, export_sketch_baked, export_sketch_baked_report,
        import_sketch_report, read_zip_public,
    };
    use crate::scene::Document;
    use serde_json::{Value, json};

    const ONE_PX_PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

    fn page_json(bytes: &[u8]) -> Value {
        let files = read_zip_public(bytes).expect("valid zip");
        let (_, data) = files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .expect("page json");
        serde_json::from_slice(data).expect("parse page json")
    }

    fn find_layer<'a>(layer: &'a Value, name: &str) -> Option<&'a Value> {
        if layer.get("name").and_then(Value::as_str) == Some(name) {
            return Some(layer);
        }
        for child in layer.get("layers").and_then(Value::as_array)? {
            if let Some(found) = find_layer(child, name) {
                return Some(found);
            }
        }
        None
    }

    fn count_shape_points(layer: &Value) -> usize {
        let own = layer
            .get("points")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let children: usize = layer
            .get("layers")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(count_shape_points).sum())
            .unwrap_or(0);
        own + children
    }

    #[test]
    fn issue_6619_scaled_group_preserves_text_pen_network_line_and_image_children() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-scaled-group",
            "name": "Issue 6619 Scaled Group",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["grp"]}],
            "nodes": {
                "grp": {
                    "id": "grp", "name": "ScaledGroup2x", "kind": "group",
                    "width": 200, "height": 150,
                    "transform": [2.0, 0.0, 0.0, 2.0, 20.0, 20.0],
                    "children": ["title", "pen", "line", "img"]
                },
                "title": {
                    "id": "title", "name": "TitleInGroup", "kind": "text",
                    "width": 120, "height": 24,
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 15.0],
                    "text": "Important Heading",
                    "fontSize": 16,
                    "textStyle": { "letterSpacing": 1.5, "paragraphSpacing": 6.0 },
                    "textRuns": [{ "start": 0, "end": 9, "fontSize": 18.0 }],
                    "fills": [{ "kind": "solid", "color": "#111111" }]
                },
                "pen": {
                    "id": "pen", "name": "PenPathInGroup", "kind": "vector",
                    "width": 50, "height": 40,
                    "transform": [1.0, 0.0, 0.0, 1.0, 5.0, 10.0],
                    "network": {
                        "vertices": [
                            {"id": "v0", "x": 0.0, "y": 40.0},
                            {"id": "v1", "x": 25.0, "y": 0.0},
                            {"id": "v2", "x": 50.0, "y": 40.0}
                        ],
                        "edges": [
                            {"id": "e0", "from": "v0", "to": "v1", "c1": {"x": 8.0, "y": 12.0}, "c2": {"x": 16.0, "y": 4.0}},
                            {"id": "e1", "from": "v1", "to": "v2"},
                            {"id": "e2", "from": "v2", "to": "v0"}
                        ],
                        "fillRule": "nonzero"
                    },
                    "fills": [{ "kind": "solid", "color": "#00aa00" }]
                },
                "line": {
                    "id": "line", "name": "LineInGroup", "kind": "line",
                    "width": 80, "height": 1,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 30.0],
                    "strokes": [{ "width": 2.0, "paint": { "kind": "solid", "color": "#0000ff" } }]
                },
                "img": {
                    "id": "img", "name": "ImageInGroup", "kind": "image",
                    "width": 60, "height": 40,
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 40.0],
                    "fills": [{ "kind": "image", "color": "#000000", "image": ONE_PX_PNG, "fit": "cover" }]
                }
            }
        }))
        .expect("parse fixture");
        doc.validate().expect("valid fixture");
        assert!(
            export_sketch(&doc).is_err(),
            "strict export must keep refusing scaled group"
        );

        let (bytes, baked, _) =
            export_sketch_baked_report(&doc, SketchExportOptions::default()).expect("baked export");
        assert!(baked >= 5, "group + all 4 children baked: {baked}");

        let page = page_json(&bytes);
        let title_layer = find_layer(&page, "TitleInGroup").expect("title exported");
        assert_eq!(title_layer["_class"], "text", "uniformly scaled text stays editable text");
        assert_eq!(title_layer["attributedString"]["string"], "Important Heading");
        assert!((title_layer["frame"]["width"].as_f64().unwrap() - 240.0).abs() < 1e-6);
        assert!((title_layer["frame"]["height"].as_f64().unwrap() - 48.0).abs() < 1e-6);

        let pen_layer = find_layer(&page, "PenPathInGroup").expect("pen path exported");
        assert_eq!(pen_layer["_class"], "shapePath");
        assert_eq!(
            pen_layer["points"].as_array().unwrap().len(),
            3,
            "3-vertex pen path must not be wiped to 0 points"
        );
        assert!((pen_layer["frame"]["width"].as_f64().unwrap() - 100.0).abs() < 1e-6);
        assert!((pen_layer["frame"]["height"].as_f64().unwrap() - 80.0).abs() < 1e-6);

        let line_layer = find_layer(&page, "LineInGroup").expect("line exported");
        assert_eq!(line_layer["_class"], "shapePath");
        assert_eq!(line_layer["isClosed"], false);
        assert_eq!(line_layer["points"].as_array().unwrap().len(), 2);
        assert!((line_layer["frame"]["width"].as_f64().unwrap() - 160.0).abs() < 1e-6);

        let img_layer = find_layer(&page, "ImageInGroup").expect("image exported");
        assert_ne!(img_layer["_class"], "shapePath", "image must not become an empty shapePath");
        assert!((img_layer["frame"]["width"].as_f64().unwrap() - 120.0).abs() < 1e-6);
        assert!((img_layer["frame"]["height"].as_f64().unwrap() - 80.0).abs() < 1e-6);

        let reopened = import_sketch_report(&bytes).expect("reimport baked").document;
        reopened.validate().expect("reimported document validates");
        let title = reopened
            .nodes
            .values()
            .find(|n| n.name == "TitleInGroup")
            .expect("reimported title");
        assert_eq!(title.kind, "text");
        assert_eq!(title.text, "Important Heading");
        assert!((title.font_size - 32.0).abs() < 1e-6, "font_size {}", title.font_size);
        assert!(
            (title.text_style.as_ref().unwrap().letter_spacing - 3.0).abs() < 1e-6,
            "letter_spacing"
        );
        assert_eq!(title.text_runs[0].font_size, Some(36.0));

        let pen = reopened
            .nodes
            .values()
            .find(|n| n.name == "PenPathInGroup")
            .expect("reimported pen");
        let net = pen.network.as_ref().expect("reimported pen network");
        assert_eq!(net.vertices.len(), 3);
        assert!(
            net.edges.iter().any(|e| e.c1.is_some() || e.c2.is_some()),
            "bezier handles must survive baking"
        );
        assert!((net.vertices[1].x - 50.0).abs() < 1e-4);
        assert!((net.vertices[2].x - 100.0).abs() < 1e-4);
        assert!((net.vertices[2].y - 80.0).abs() < 1e-4);

        let line = reopened
            .nodes
            .values()
            .find(|n| n.name == "LineInGroup")
            .expect("reimported line");
        let line_net = line.network.as_ref().expect("reimported line network");
        assert_eq!(line_net.vertices.len(), 2);
        assert!((line.width - 160.0).abs() < 1e-4);

        let img = reopened
            .nodes
            .values()
            .find(|n| n.name == "ImageInGroup")
            .expect("reimported image");
        assert!(img.fills.iter().any(|f| f.kind == "image" && f.image.is_some()));
        assert!((img.width - 120.0).abs() < 1e-4);
        assert!((img.height - 80.0).abs() < 1e-4);
    }

    #[test]
    fn issue_6619_sheared_text_outlines_to_nonempty_contours_and_scaled_line_bakes_exact_endpoints() {
        use base64::Engine as _;
        let font_b64 = base64::engine::general_purpose::STANDARD
            .encode(include_bytes!("../../tests/RobotoMono-Regular.ttf"));
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-direct-leaves",
            "name": "Issue 6619 Direct Leaves",
            "fonts": {
                "roboto-mono": {
                    "family": "Roboto Mono",
                    "data": font_b64,
                    "index": 0
                }
            },
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["sheared_text", "scaled_line"]}],
            "nodes": {
                "sheared_text": {
                    "id": "sheared_text", "name": "ShearedText", "kind": "text",
                    "width": 200, "height": 40,
                    "transform": [1.0, 0.0, 0.35, 1.0, 10.0, 20.0],
                    "text": "Hello World",
                    "fontSize": 24,
                    "textStyle": { "fontId": "roboto-mono" },
                    "fills": [{ "kind": "solid", "color": "#222222" }]
                },
                "scaled_line": {
                    "id": "scaled_line", "name": "ScaledLine", "kind": "line",
                    "width": 100, "height": 10,
                    "transform": [2.0, 0.5, 0.0, 1.0, 15.0, 25.0],
                    "strokes": [{ "width": 2.0, "paint": { "kind": "solid", "color": "#ff0000" } }]
                }
            }
        }))
        .expect("parse fixture");
        doc.validate().expect("valid fixture");

        let (bytes, baked) = export_sketch_baked(&doc).expect("baked export succeeds");
        assert_eq!(baked, 2);

        let page = page_json(&bytes);
        let text_layer = find_layer(&page, "ShearedText").expect("sheared text exported");
        let glyph_points = count_shape_points(text_layer);
        assert!(
            glyph_points >= 20,
            "sheared text must outline into real glyph points, got {glyph_points}"
        );

        let line_layer = find_layer(&page, "ScaledLine").expect("scaled line exported");
        assert_eq!(line_layer["_class"], "shapePath");
        assert_eq!(line_layer["isClosed"], false);
        assert_eq!(line_layer["points"].as_array().unwrap().len(), 2);

        let reopened = import_sketch_report(&bytes).expect("reimport baked").document;
        reopened.validate().expect("reimported document validates");
        let line = reopened
            .nodes
            .values()
            .find(|n| n.name == "ScaledLine")
            .expect("reimported line");
        let net = line.network.as_ref().expect("reimported line network");
        assert_eq!(net.vertices.len(), 2);
        let tx = line.transform.0[4];
        let ty = line.transform.0[5];
        let world_pts: Vec<(f64, f64)> = net
            .vertices
            .iter()
            .map(|v| (tx + v.x, ty + v.y))
            .collect();
        assert!((world_pts[0].0 - 15.0).abs() < 1e-4 && (world_pts[0].1 - 25.0).abs() < 1e-4);
        assert!((world_pts[1].0 - 215.0).abs() < 1e-4 && (world_pts[1].1 - 85.0).abs() < 1e-4);

        // Without embedded font data, sheared text cannot be outlined accurately
        // and must fail closed instead of silently becoming a 0-point shapePath.
        let mut no_font = doc.clone();
        no_font.fonts.clear();
        no_font.nodes.get_mut("sheared_text").unwrap().text_style = None;
        let err = export_sketch_baked(&no_font)
            .expect_err("sheared text without font must fail closed");
        assert!(err.to_string().contains("scaled-sheared-placement"), "{err}");
    }

    #[test]
    fn issue_6619_unbakeable_leaves_fail_closed_instead_of_emitting_empty_shape_paths() {
        let sheared_image: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-sheared-img",
            "name": "Sheared Image",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["img"]}],
            "nodes": {
                "img": {
                    "id": "img", "name": "ShearedImage", "kind": "image",
                    "width": 60, "height": 40,
                    "transform": [1.0, 0.0, 0.5, 1.0, 0.0, 0.0],
                    "fills": [{ "kind": "image", "color": "#000000", "image": ONE_PX_PNG, "fit": "cover" }]
                }
            }
        }))
        .expect("parse sheared image");
        let err = export_sketch_baked(&sheared_image)
            .expect_err("sheared image must fail closed, never become an empty shapePath");
        assert!(err.to_string().contains("scaled-sheared-placement"), "{err}");

        let nonuniform_cover_image: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-nonuniform-cover",
            "name": "Non-uniform Cover",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["img"]}],
            "nodes": {
                "img": {
                    "id": "img", "name": "CoverImage", "kind": "image",
                    "width": 60, "height": 40,
                    "transform": [2.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": [{ "kind": "image", "color": "#000000", "image": ONE_PX_PNG, "fit": "cover" }]
                }
            }
        }))
        .expect("parse cover image");
        assert!(
            export_sketch_baked(&nonuniform_cover_image).is_err(),
            "non-uniform aspect-cover image must fail closed"
        );

        let nonuniform_stretch_image: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-nonuniform-stretch",
            "name": "Non-uniform Stretch",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["img"]}],
            "nodes": {
                "img": {
                    "id": "img", "name": "StretchImage", "kind": "image",
                    "width": 60, "height": 40,
                    "transform": [2.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": [{ "kind": "image", "color": "#000000", "image": ONE_PX_PNG, "fit": "stretch" }]
                }
            }
        }))
        .expect("parse stretch image");
        let (stretch_bytes, baked) =
            export_sketch_baked(&nonuniform_stretch_image).expect("stretch image bakes");
        assert_eq!(baked, 1);
        let stretch_re = import_sketch_report(&stretch_bytes).unwrap().document;
        let stretch_node = stretch_re.nodes.values().find(|n| n.name == "StretchImage").unwrap();
        assert!((stretch_node.width - 120.0).abs() < 1e-4);
        assert!((stretch_node.height - 40.0).abs() < 1e-4);

        let blank_sheared_text: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-blank-text",
            "name": "Blank Sheared Text",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["t"]}],
            "nodes": {
                "t": {
                    "id": "t", "name": "BlankText", "kind": "text",
                    "width": 100, "height": 30,
                    "transform": [1.0, 0.0, 0.5, 1.0, 0.0, 0.0],
                    "text": "   ",
                    "fontSize": 16,
                    "fills": [{ "kind": "solid", "color": "#000000" }]
                }
            }
        }))
        .expect("parse blank text");
        assert!(
            export_sketch_baked(&blank_sheared_text).is_err(),
            "sheared whitespace-only text must fail closed"
        );

        let empty_scaled_vector: Document = serde_json::from_value(json!({
            "schemaVersion": 43,
            "id": "issue-6619-empty-vec",
            "name": "Empty Scaled Vector",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["v"]}],
            "nodes": {
                "v": {
                    "id": "v", "name": "EmptyVector", "kind": "vector",
                    "width": 50, "height": 50,
                    "transform": [2.0, 0.0, 0.0, 2.0, 0.0, 0.0]
                }
            }
        }))
        .expect("parse empty vector");
        assert!(
            export_sketch_baked(&empty_scaled_vector).is_err(),
            "scaled vector without network or geometry must fail closed"
        );
    }
}
