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

/// One node of the opt-in baked pre-pass. `pending` premultiplies the node's
/// transform with the un-applied linear part of an ancestor so world geometry
/// stays exact while containers become Sketch-representable:
/// - a shear-free placement (rotation ∘ scale) keeps its rotation, rescales
///   the box and propagates the pure scale to children;
/// - a sheared placement without its own box paints flattens to the mapped
///   axis-aligned bounds and propagates the full linear part;
/// - a sheared placement with visible fills/strokes keeps the default
///   refusal because Sketch cannot represent a sheared box losslessly;
/// - leaves bake the linear part into curve points exactly as before.
pub(super) fn baked_subtree(
    doc: &mut crate::scene::DocumentNodes,
    id: &str,
    pending: Option<crate::math::Transform>,
    visited: &mut std::collections::BTreeSet<String>,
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
    // Independent stroke topology collapses onto the fill outline (the
    // vector-network encoder walks stroke-preferred curves but compares the
    // fill); an empty stroke geometry with active stroke paints keeps
    // refusing instead of inventing a stroke.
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
            let children: Vec<String> = node.children.clone();
            return 1 + children
                .into_iter()
                .map(|child| baked_subtree(doc, child.as_str(), None, visited))
                .sum::<usize>();
        } else {
            let children: Vec<String> = node.children.clone();
            return children
                .into_iter()
                .map(|child| baked_subtree(doc, child.as_str(), None, visited))
                .sum::<usize>();
        }
    }
    let children: Vec<String> = node.children.clone();
    let rigid = sketch_placement(node).is_some();
    let parametric = matches!(node.kind.as_str(), "ellipse" | "star" | "polygon")
        && (node.arc.is_some() || node.corner_radius != 0.);
    if !node.vector_geometry.is_none() || (!rigid && children.is_empty()) || parametric {
        // Parametric leaves and non-rigid leaves become explicit vector
        // geometry first (kappa arc approximation, exporter point math).
        if node.vector_geometry.is_none() && (children.is_empty() || parametric) {
            let corners = [
                crate::math::Point::new(0., 0.),
                crate::math::Point::new(node.width, 0.),
                crate::math::Point::new(node.width, node.height),
                crate::math::Point::new(0., node.height),
            ];
            let path = match node.kind.as_str() {
                "rect" | "rectangle" if node.radii.iter().any(|r| *r > 0.) => {
                    crate::authoring_shapes::rounded_polygon_radii_smoothed(
                        &corners,
                        &node.radii,
                        node.smoothing,
                    )
                    .unwrap_or_else(|_| crate::path::Path::polygon(&corners, true))
                }
                "rect" | "rectangle" => crate::path::Path::polygon(&corners, true),
                "ellipse" => crate::authoring_shapes::rounded_ellipse_arc(
                    node.width,
                    node.height,
                    node.arc.unwrap_or(crate::scene::EllipseArc {
                        start_angle: 0.,
                        sweep_angle: std::f64::consts::TAU,
                        inner_radius: 0.,
                    }),
                    node.corner_radius,
                ),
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
                    if node.corner_radius > 0. {
                        crate::authoring_shapes::rounded_polygon(&ring, node.corner_radius)
                    } else {
                        crate::path::Path {
                            commands: std::iter::once(crate::path::Command::Move(ring[0]))
                                .chain(ring[1..].iter().map(|p| crate::path::Command::Line(*p)))
                                .chain(std::iter::once(crate::path::Command::Close))
                                .collect(),
                            ..Default::default()
                        }
                    }
                }
                _ => crate::path::Path::default(),
            };
            if let Ok(fill) = crate::vector_geometry::encode(&baked_explicit_path(&path)) {
                node.kind = "vector".into();
                node.vector_geometry = Some(std::sync::Arc::new(
                    crate::vector_geometry::VectorGeometry {
                        fill_rule: "nonzero".into(),
                        fill,
                        stroke: None,
                        corner_source: None,
                    },
                ));
            }
        }
    }
    if parametric {
        node.kind = "vector".into();
        node.arc = None;
    }
    if rigid && !parametric {
        return children
            .into_iter()
            .map(|child| baked_subtree(doc, child.as_str(), None, visited))
            .sum::<usize>()
            + usize::from(pending.is_some());
    }
    let [a, b, c, d, x, y] = node.transform.0;
    let determinant = a * d - b * c;
    let recurse_plain = |doc: &mut crate::scene::DocumentNodes,
                         children: &[String],
                         visited: &mut std::collections::BTreeSet<String>| {
        children
            .iter()
            .map(|child| baked_subtree(doc, child, None, visited))
            .sum::<usize>()
    };
    if !determinant.is_finite() || determinant.abs() < 1e-12 {
        return recurse_plain(doc, &children, visited); // singular: keep the explicit refusal
    }
    let scale_x = (a * a + b * b).sqrt();
    let scale_y = (c * c + d * d).sqrt();
    let shear_free = (a * c + b * d).abs() < 1e-9 * (scale_x * scale_y).max(1.);
    let paints_box = node.fills.iter().any(|paint| paint.visible)
        || node.strokes.iter().any(|stroke| stroke.visible);
    if !children.is_empty() {
        if shear_free
            && scale_x.is_finite()
            && scale_y.is_finite()
            && scale_x > 1e-12
            && scale_y > 1e-12
        {
            // Keep the rotation on the container, rescale the box, and hand
            // the pure scale to the children: R∘S∘K = R∘(S∘K).
            let scale = crate::math::Transform([scale_x, 0., 0., scale_y, 0., 0.]);
            let rotation =
                crate::math::Transform([a / scale_x, b / scale_x, c / scale_y, d / scale_y, x, y]);
            let uniform_scale = (scale_x - scale_y).abs() <= 1e-9 * scale_x.max(scale_y);
            let has_radii = node.radii.iter().any(|radius| *radius != 0.);
            if has_radii && !uniform_scale {
                // A non-uniform scale turns circular corner radii into
                // elliptical arcs Sketch cannot encode as scalar radii.
                return recurse_plain(doc, &children, visited);
            }
            if let Some(geometry) = node.vector_geometry.as_mut() {
                let shared = std::sync::Arc::make_mut(geometry);
                let sx = scale_x;
                let sy = scale_y;
                shared.scale(sx.max(1e-12), sy.max(1e-12));
            }
            node.transform = rotation;
            node.width *= scale_x;
            node.height *= scale_y;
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
                .map(|child| baked_subtree(doc, child.as_str(), Some(scale), visited))
                .sum::<usize>();
        }
        if paints_box {
            // A sheared box with its own paint cannot be represented
            // losslessly; keep the default refusal for this node.
            return recurse_plain(doc, &children, visited);
        }
    }
    // Flatten to the mapped axis-aligned bounds (leaf curves or a paint-free
    // container): every curve point is mapped exactly, the frame becomes the
    // mapped unit-box bounds, and children carry [L | -min].
    let corners = [
        (c * node.height, d * node.height),
        (a * node.width, b * node.width),
        (
            a * node.width + c * node.height,
            b * node.width + d * node.height,
        ),
        (0., 0.),
    ];
    let min_x = corners.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let min_y = corners.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let max_x = corners
        .iter()
        .map(|p| p.0)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners
        .iter()
        .map(|p| p.1)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut baked = usize::from(pending.is_some());
    if let Some(geometry) = node.vector_geometry.take() {
        let mut geometry = (*geometry).clone();
        let bake = |values: &mut [f64], offset: usize| {
            let (px, py) = (values[offset], values[offset + 1]);
            values[offset] = a * px + c * py - min_x;
            values[offset + 1] = b * px + d * py - min_y;
        };
        let mut fills = std::mem::take(&mut geometry.fill);
        baked_curves(&mut fills, &bake);
        geometry.fill = fills;
        if let Some(strokes) = geometry.stroke.as_mut() {
            let mut moved = std::mem::take(strokes);
            baked_curves(&mut moved, &bake);
            geometry.stroke = Some(moved);
        }
        node.vector_geometry = Some(std::sync::Arc::new(geometry));
        baked = 1;
    }
    node.transform = crate::math::Transform([1., 0., 0., 1., x + min_x, y + min_y]);
    node.width = max_x - min_x;
    node.height = max_y - min_y;
    node.corner_radius = 0.;
    if children.is_empty() {
        return baked.max(1);
    }
    let child_pending = crate::math::Transform([a, b, c, d, -min_x, -min_y]);
    baked
        + children
            .into_iter()
            .map(|child| baked_subtree(doc, child.as_str(), Some(child_pending), visited))
            .sum::<usize>()
}

pub(super) fn baked_curves(
    curves: &mut [crate::vector_geometry::Curve],
    bake: &impl Fn(&mut [f64], usize),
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
