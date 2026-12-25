//! Resolve opaque faces in a shared 3D space before their ordinary paint
//! passes. Depth is affine in screen x/y after the homogeneous divide when
//! expressed as projected z/w. That makes an intersection a half-plane.
use crate::{
    boolean::{Operation, boolean_with_rules},
    math::{Point, Transform},
    path::Contour,
    scene::{Document, Node},
    spatial::{
        Camera, PivotPlane, Pose, Projection, corners, outline_geometry, pivot_plane, sin_cos,
        supports_projected_outline,
    },
    spatial_curve::PAGE_TOLERANCE,
    spatial_material::{self, INTERSECTION_BUDGET, Material, MaterialPlane},
};
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
struct SpatialMatrix([[f64; 4]; 4]);

impl SpatialMatrix {
    fn embed(transform: Transform) -> Self {
        let [a, b, c, d, x, y] = transform.0;
        Self([
            [a, c, 0., x],
            [b, d, 0., y],
            [0., 0., 1., 0.],
            [0., 0., 0., 1.],
        ])
    }

    fn offset(x: f64, y: f64, z: f64) -> Self {
        Self([
            [1., 0., 0., x],
            [0., 1., 0., y],
            [0., 0., 1., z],
            [0., 0., 0., 1.],
        ])
    }

    fn pose(node: &Node, pose: Option<&Pose>) -> Self {
        let Some(pose) = pose else {
            return Self::offset(0., 0., 0.);
        };
        let (sx, cx) = sin_cos(pose.rotate_x);
        let (sy, cy) = sin_cos(pose.rotate_y);
        let (sz, cz) = sin_cos(pose.rotate_z);
        let x = node.width * pose.origin[0];
        let y = node.height * pose.origin[1];
        Self::offset(x, y, pose.depth)
            .concat(Self([
                [1., 0., 0., 0.],
                [0., cx, -sx, 0.],
                [0., sx, cx, 0.],
                [0., 0., 0., 1.],
            ]))
            .concat(Self([
                [cy, 0., sy, 0.],
                [0., 1., 0., 0.],
                [-sy, 0., cy, 0.],
                [0., 0., 0., 1.],
            ]))
            .concat(Self([
                [cz, -sz, 0., 0.],
                [sz, cz, 0., 0.],
                [0., 0., 1., 0.],
                [0., 0., 0., 1.],
            ]))
            .concat(Self::offset(-x, -y, 0.))
    }

    fn perspective(distance: f64, center: Point) -> Self {
        Self([
            [1., 0., -center.x / distance, 0.],
            [0., 1., -center.y / distance, 0.],
            [0., 0., 1., 0.],
            [0., 0., -1. / distance, 1.],
        ])
    }

    fn concat(self, rhs: Self) -> Self {
        Self(std::array::from_fn(|row| {
            std::array::from_fn(|col| (0..4).map(|i| self.0[row][i] * rhs.0[i][col]).sum())
        }))
    }

    fn flatten(self) -> Self {
        self.concat(Self([
            [1., 0., 0., 0.],
            [0., 1., 0., 0.],
            [0., 0., 0., 0.],
            [0., 0., 0., 1.],
        ]))
    }

    fn point(self, p: Point) -> Result<(Point, f64, f64), String> {
        let [x, y, z, w] = self.0.map(|row| row[0] * p.x + row[1] * p.y + row[3]);
        if !w.is_finite() || w < 1. / 32. {
            return Err("The layer crosses the perspective camera's near plane".into());
        }
        let projected = Point::new(x / w, y / w);
        let depth = z / w;
        if !projected.finite()
            || !depth.is_finite()
            || projected.x.abs().max(projected.y.abs()) > 1e7
        {
            return Err("Perspective output exceeds the scene coordinate budget".into());
        }
        Ok((projected, w, depth))
    }
}

#[derive(Clone, Copy)]
pub(crate) struct PlaneDepth(pub(crate) [f64; 3]);

impl PlaneDepth {
    pub(crate) fn at(self, p: Point) -> f64 {
        self.0[0] * p.x + self.0[1] * p.y + self.0[2]
    }

    pub(crate) fn finite(self) -> bool {
        self.0.iter().all(|value| value.is_finite())
    }

    pub(crate) fn from_projected(samples: &[(Point, f64)]) -> Option<Self> {
        if samples.len() < 3 {
            return None;
        }
        for i in 0..samples.len() {
            for j in i + 1..samples.len() {
                for k in j + 1..samples.len() {
                    let (a, za) = samples[i];
                    let (b, zb) = samples[j];
                    let (c, zc) = samples[k];
                    if (b - a).cross(c - a).abs() > 1e-12 {
                        let depth = depth_plane(a, b, c, za, zb, zc);
                        if depth.finite() {
                            return Some(depth);
                        }
                    }
                }
            }
        }
        None
    }

    pub(crate) fn difference(self, other: Self) -> Self {
        Self(std::array::from_fn(|i| self.0[i] - other.0[i]))
    }
}

// z/w is affine in the divided x and y for a projected plane. This
// remains true after composing several local lenses and rigid poses.
fn depth_plane(a: Point, b: Point, c: Point, za: f64, zb: f64, zc: f64) -> PlaneDepth {
    let x = b - a;
    let y = c - a;
    let area = x.cross(y);
    if area != 0. && area.is_finite() {
        let zx = ((zb - za) * y.y - (zc - za) * x.y) / area;
        let zy = (x.x * (zc - za) - y.x * (zb - za)) / area;
        let depth = PlaneDepth([zx, zy, za - zx * a.x - zy * a.y]);
        if depth.finite() {
            return depth;
        }
    }
    let scale = x.x.abs().max(x.y.abs()).max(y.x.abs()).max(y.y.abs());
    if scale > 0. && scale.is_finite() {
        let xn = Point::new(x.x / scale, x.y / scale);
        let yn = Point::new(y.x / scale, y.y / scale);
        let normalized_area = xn.cross(yn);
        if normalized_area != 0. && normalized_area.is_finite() {
            let zx = ((zb - za) * yn.y - (zc - za) * xn.y) / normalized_area / scale;
            let zy = (xn.x * (zc - za) - yn.x * (zb - za)) / normalized_area / scale;
            let depth = PlaneDepth([zx, zy, za - zx * a.x - zy * a.y]);
            if depth.finite() {
                return depth;
            }
        }
    }
    PlaneDepth([f64::NAN; 3])
}

#[derive(Clone, Copy)]
struct Box2 {
    min: Point,
    max: Point,
}

impl Box2 {
    fn of(contours: &[Contour]) -> Option<Self> {
        let mut points = contours
            .iter()
            .flat_map(|contour| contour.points.iter().copied());
        let first = points.next()?;
        Some(points.fold(
            Self {
                min: first,
                max: first,
            },
            |bounds, p| Self {
                min: Point::new(bounds.min.x.min(p.x), bounds.min.y.min(p.y)),
                max: Point::new(bounds.max.x.max(p.x), bounds.max.y.max(p.y)),
            },
        ))
    }

    fn overlaps(self, other: Self) -> bool {
        self.min.x < other.max.x
            && self.max.x > other.min.x
            && self.min.y < other.max.y
            && self.max.y > other.min.y
    }

    fn corners(self) -> [Point; 4] {
        [
            self.min,
            Point::new(self.max.x, self.min.y),
            self.max,
            Point::new(self.min.x, self.max.y),
        ]
    }
}

struct Face<'a> {
    node: &'a Node,
    scene_to_local: Transform,
    outline: Vec<Contour>,
    bounds: Box2,
    depth: PlaneDepth,
    even_odd: bool,
    paints: Vec<Material>,
    paint_projection: Option<crate::spatial::PaintProjection>,
    pivot_plane: Option<PivotPlane>,
    selection_corners: Option<[Point; 4]>,
    extrusion: Vec<Contour>,
}

struct ExtrusionPlane {
    paints: Vec<Material>,
    depth: PlaneDepth,
    opacity: f64,
}

fn bounded_boolean(
    inputs: &[Vec<Contour>],
    operation: Operation,
    rules: &[bool],
    remaining: &mut usize,
) -> Result<Vec<Contour>, String> {
    let edges = inputs
        .iter()
        .flatten()
        .map(|c| c.points.len())
        .sum::<usize>();
    // The shared arrangement engine bounds one operation. A 3D scene also
    // has to bound the sum across all of its overlapping faces.
    let possible_pairs = edges.saturating_mul(edges.saturating_sub(1)) / 2;
    *remaining = remaining
        .checked_sub(possible_pairs)
        .ok_or("Shared 3D intersection budget exceeded")?;
    boolean_with_rules(inputs, operation, rules)
}

fn above(face: &Face<'_>, other: &Face<'_>, remaining: &mut usize) -> Result<Vec<Contour>, String> {
    if !face.bounds.overlaps(other.bounds) {
        return Ok(Vec::new());
    }
    let delta = face.depth.difference(other.depth);
    let corners = face.bounds.corners();
    // Ties keep authored painter order.
    let values = corners.map(|p| delta.at(p) - 1e-12);
    if values.iter().all(|v| *v <= 0.) {
        return Ok(Vec::new());
    }
    if values.iter().all(|v| *v > 0.) {
        return Ok(face.outline.clone());
    }
    let mut points = Vec::new();
    for i in 0..4 {
        let j = (i + 1) % 4;
        if values[i] > 0. {
            points.push(corners[i]);
        }
        if (values[i] > 0.) != (values[j] > 0.) {
            points.push(corners[i].lerp(corners[j], values[i] / (values[i] - values[j])));
        }
    }
    let clip = Contour {
        points,
        closed: true,
    };
    bounded_boolean(
        &[face.outline.clone(), vec![clip]],
        Operation::Intersect,
        &[face.even_odd, true],
        remaining,
    )
}

fn accepts_flat_style(node: &Node) -> bool {
    matches!(node.blend.as_str(), "normal" | "pass-through")
        && !node.mask
        && node.mask_chain.is_none()
        && node.repeat.is_none()
        && node.boolean_operation.is_none()
        && node.vector_brush.is_none()
        && node.path_offset == 0.
        && node.instance.is_none()
        && !node
            .effects
            .iter()
            .any(|effect| effect.visible && effect.kind != "shadow")
}

fn accepts_container(node: &Node) -> bool {
    accepts_flat_style(node) && node.opacity == 1. && !spatial_material::has_strokes(node)
}

struct Collector<'a> {
    doc: &'a Document,
    fonts: Option<&'a dyn crate::text_model::TextMetrics>,
    defer_text: bool,
    page_from_frame: Transform,
    tolerance: f64,
    faces: Vec<Face<'a>>,
    extrusion_planes: Vec<ExtrusionPlane>,
    points: usize,
    remaining: usize,
    patches: BTreeMap<String, Projection>,
}

impl<'a> Collector<'a> {
    fn visit(
        &mut self,
        id: &str,
        parent: SpatialMatrix,
        parent_orientation: SpatialMatrix,
        placement: Transform,
        ancestor_backface_hidden: bool,
        ancestor_3d: bool,
    ) -> Result<(), String> {
        let node = &self.doc.nodes[id];
        if !node.visible || node.opacity <= 0. {
            return Ok(());
        }
        let pose = node
            .spatial
            .as_ref()
            .and_then(|effects| effects.pose.as_ref().filter(|pose| pose.visible));
        let node_basis = parent.concat(SpatialMatrix::embed(node.transform));
        let pose_matrix = SpatialMatrix::pose(node, pose);
        let world = node_basis.concat(pose_matrix);
        let orientation = parent_orientation
            .concat(SpatialMatrix::embed(node.transform))
            .concat(pose_matrix);
        let own_lens = node
            .spatial
            .as_ref()
            .and_then(|effects| effects.perspective)
            .is_some_and(|lens| lens.visible);
        let in_3d = ancestor_3d || pose.is_some() || own_lens;
        let pivot =
            pose.and_then(|pose| projected_pivot(node, self.page_from_frame, node_basis, pose));
        let selection_corners = in_3d
            .then(|| projected_selection(node, self.page_from_frame, world))
            .flatten();
        let placement = placement.concat(node.transform);
        // A preserve3d container's backfaceVisible=false applies to every layer
        // in its shared space; a child pose may override it explicitly.
        let backface_hidden = pose.map_or(ancestor_backface_hidden, |pose| !pose.backface_visible);
        if !node.children.is_empty() {
            let keep_depth = node
                .spatial
                .as_ref()
                .is_some_and(|effects| effects.preserve3d);
            if !matches!(node.kind.as_str(), "frame" | "group")
                || node.clip
                || !accepts_container(node)
                || !keep_depth
                    && node
                        .fills
                        .iter()
                        .any(|paint| paint.visible && paint.opacity > 0.)
            {
                return Err(
                    "Shared 3D space requires transparent nested containers without clipping"
                        .into(),
                );
            }
            let mut child_space = if keep_depth { world } else { world.flatten() };
            if let Some(lens) = node
                .spatial
                .as_ref()
                .and_then(|s| s.perspective)
                .filter(|lens| lens.visible)
            {
                let [ox, oy] = lens.effective_origin();
                child_space = child_space.concat(SpatialMatrix::perspective(
                    lens.distance,
                    Point::new(node.width * ox, node.height * oy),
                ));
            }
            if node.spatial.is_some() || in_3d {
                let mut patch = Projection::new(node.transform, true);
                patch.hide_fills = keep_depth && node.spatial.is_some();
                patch.pivot_plane = pivot;
                patch.selection_corners = selection_corners;
                self.patches.insert(id.into(), patch);
            }
            for child in &node.children {
                self.visit(
                    child,
                    child_space,
                    orientation,
                    placement,
                    backface_hidden,
                    in_3d,
                )?;
            }
            return Ok(());
        }
        if !node
            .fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.)
            && !spatial_material::has_strokes(node)
        {
            if !accepts_flat_style(node) {
                return Err(
                    "Shared 3D space requires normal solid vector faces without other effects"
                        .into(),
                );
            }
            // Prevent a second pass processing a 3D setting on an empty face.
            if node.spatial.is_some() || in_3d {
                let mut patch = Projection::new(node.transform, node.visible);
                patch.pivot_plane = pivot;
                patch.selection_corners = selection_corners;
                self.patches.insert(id.into(), patch);
            }
            return Ok(());
        }
        if self.faces.len() >= 128 {
            return Err("Shared 3D space exceeds 128 visible faces".into());
        }
        let deferred_text = node.kind == "text" && self.fonts.is_none() && self.defer_text;
        let is_text = node.kind == "text"
            && (deferred_text || self.fonts.is_some())
            && !spatial_material::has_strokes(node);
        if !(supports_projected_outline(node) || is_text)
            || !accepts_flat_style(node)
            || node.blend != "normal"
        {
            return Err(
                "Shared 3D space requires normal solid vector faces without other effects".into(),
            );
        }
        let project = |point| world.point(point).map(|(p, w, _)| (p, w));
        let (a, _, za) = world.point(Point::default())?;
        let (b, _, zb) = world.point(Point::new(node.width, 0.))?;
        let (br, _, _) = world.point(Point::new(node.width, node.height))?;
        let (c, _, zc) = world.point(Point::new(0., node.height))?;
        let [ma, mb, mc, md, _, _] = placement.0;
        let placement_det = ma * md - mb * mc;
        let raw_facing = (b - a).cross(c - a) / (placement_det * node.width * node.height);
        let facing = if raw_facing.is_finite() && raw_facing.abs() >= 1e-12 {
            raw_facing
        } else {
            let vx = (b.x - a.x) / node.width;
            let vy = (b.y - a.y) / node.width;
            let ux = (c.x - a.x) / node.height;
            let uy = (c.y - a.y) / node.height;
            let robust = (vx * uy - vy * ux) / placement_det;
            if robust.is_finite() {
                robust
            } else {
                raw_facing
            }
        };
        if !facing.is_finite() || facing.abs() < 1e-12 || facing < 0. && backface_hidden {
            let mut patch = Projection::new(node.transform, false);
            patch.pivot_plane = pivot;
            self.patches.insert(id.into(), patch);
            return Ok(());
        }
        if deferred_text {
            let mut patch = Projection::new(node.transform, true);
            patch.pivot_plane = pivot;
            patch.selection_corners = selection_corners;
            self.patches.insert(id.into(), patch);
            return Ok(());
        }
        let depth = depth_plane(a, b, c, za, zb, zc);
        if !depth.finite() {
            let mut patch = Projection::new(node.transform, false);
            patch.pivot_plane = pivot;
            self.patches.insert(id.into(), patch);
            return Ok(());
        }
        let sampled_fill = node.fills.iter().any(|paint| {
            paint.visible
                && matches!(
                    paint.kind.as_str(),
                    "linear" | "radial" | "angular" | "diamond" | "image" | "mesh"
                )
        });
        let scene_to_local = placement.inverse()?;
        let (outline, even_odd, paints, paint_projection) = if is_text {
            let text_path = self
                .fonts
                .expect("text projection has resident fonts")
                .text_outline(node)?;
            let contours =
                crate::spatial_curve::project_contours(&text_path, self.tolerance, project)?;
            let pp = if sampled_fill {
                Some(crate::spatial::PaintProjection::new(
                    [node.width, node.height],
                    [a, b, br, c].map(|pt| scene_to_local.point(pt)),
                )?)
            } else {
                None
            };
            (contours, node.fill_even_odd(), Vec::new(), pp)
        } else if sampled_fill && !spatial_material::needs_cells(node) {
            let (fill_path, _) = node.paths()?;
            let contours =
                crate::spatial_curve::project_contours(&fill_path, self.tolerance, project)?;
            let pp = Some(crate::spatial::PaintProjection::new(
                [node.width, node.height],
                [a, b, br, c].map(|pt| scene_to_local.point(pt)),
            )?);
            (contours, node.fill_even_odd(), Vec::new(), pp)
        } else {
            let (shape, paints) =
                spatial_material::materials(node, self.tolerance, project, &mut self.remaining)?;
            (shape.contours, shape.even_odd, paints, None)
        };
        let mut extrusion = Vec::new();
        if let Some(ext) = pose
            .and_then(|pose| pose.extrusion.as_ref())
            .filter(|ext| ext.depth > 0.)
        {
            let path = if is_text {
                self.fonts
                    .expect("text projection has resident fonts")
                    .text_outline(node)?
            } else {
                std::sync::Arc::new(node.paths()?.0)
            };
            let transform_sign = (ma * md - mb * mc).signum();
            let columns = std::array::from_fn(|column| {
                [
                    orientation.0[0][column],
                    orientation.0[1][column],
                    orientation.0[2][column],
                ]
            });
            let faces = spatial_material::extrude_faces(
                node,
                &path,
                ext.depth,
                ext.color.as_deref(),
                ext.lighting.unwrap_or(0.5),
                self.tolerance,
                columns,
                transform_sign,
                facing >= 0.,
                self.doc.color_management.as_ref(),
                |point, z| world.concat(SpatialMatrix::offset(0., 0., z)).point(point),
            )?;
            for face in faces {
                if let Some(depth) = PlaneDepth::from_projected(&face.depths) {
                    let material = face.material();
                    self.extrusion_planes.push(ExtrusionPlane {
                        paints: vec![material],
                        depth,
                        opacity: 1.,
                    });
                }
                extrusion.extend(face.contours);
            }
        }
        self.points += outline.iter().map(|c| c.points.len()).sum::<usize>()
            + extrusion.iter().map(|c| c.points.len()).sum::<usize>();
        if self.points > 24_000 {
            return Err("Shared 3D outline budget exceeded".into());
        }
        if let Some(bounds) = Box2::of(&outline) {
            self.faces.push(Face {
                node,
                scene_to_local,
                outline,
                bounds,
                depth,
                even_odd,
                paints,
                paint_projection,
                pivot_plane: pivot,
                selection_corners,
                extrusion,
            });
        } else {
            let mut patch = Projection::new(node.transform, false);
            patch.pivot_plane = pivot;
            self.patches.insert(id.into(), patch);
        }
        Ok(())
    }
}

fn projected_pivot(
    node: &Node,
    page_from_frame: Transform,
    basis: SpatialMatrix,
    pose: &Pose,
) -> Option<PivotPlane> {
    let at_depth = basis.concat(SpatialMatrix::offset(0., 0., pose.depth));
    pivot_plane(node, page_from_frame, |point| {
        at_depth.point(point).map(|(p, w, _)| (p, w))
    })
}

fn projected_selection(
    node: &Node,
    page_from_frame: Transform,
    world: SpatialMatrix,
) -> Option<[Point; 4]> {
    let mut result = corners(node);
    for point in &mut result {
        let (projected, _, _) = world.point(*point).ok()?;
        *point = page_from_frame.point(projected);
    }
    Some(result)
}

pub(crate) fn project_scene(
    doc: &Document,
    frame: &Node,
    camera: Option<Camera>,
    page_from_frame: Transform,
    pose: Option<&Pose>,
    fonts: Option<&dyn crate::text_model::TextMetrics>,
    defer_text: bool,
) -> Result<BTreeMap<String, Projection>, String> {
    if !accepts_container(frame) {
        return Err(
            "Shared 3D frames require opaque normal compositing without enabled strokes or effects"
                .into(),
        );
    }
    let mut local = SpatialMatrix::pose(frame, pose);
    let frame_orientation = SpatialMatrix::pose(frame, pose);
    let frame_basis = if let Some(camera) = camera {
        let basis = SpatialMatrix::embed(camera.parent_to_scene.inverse()?)
            .concat(SpatialMatrix::perspective(camera.distance, camera.center))
            .concat(SpatialMatrix::embed(camera.parent_to_scene));
        local = basis.concat(local);
        basis
    } else {
        SpatialMatrix::embed(Transform::default())
    };
    let mut collector = Collector {
        doc,
        fonts,
        defer_text,
        page_from_frame,
        tolerance: PAGE_TOLERANCE / page_from_frame.max_scale().max(1.),
        faces: Vec::new(),
        extrusion_planes: Vec::new(),
        points: 0,
        remaining: INTERSECTION_BUDGET,
        patches: BTreeMap::new(),
    };
    let mut frame_patch = Projection::new(frame.transform, frame.visible);
    frame_patch.hide_fills = true;
    frame_patch.pivot_plane =
        pose.and_then(|pose| projected_pivot(frame, page_from_frame, frame_basis, pose));
    frame_patch.selection_corners =
        pose.and_then(|_| projected_selection(frame, page_from_frame, local));
    let frame_backface_hidden = pose.is_some_and(|pose| !pose.backface_visible);
    let frame_3d = pose.is_some() || camera.is_some();
    for child in &frame.children {
        collector.visit(
            child,
            local,
            frame_orientation,
            Transform::default(),
            frame_backface_hidden,
            frame_3d,
        )?;
    }
    let mut remaining = collector.remaining;
    let has_extrusion = !collector.extrusion_planes.is_empty();
    let all_material = collector.faces.iter().all(|face| !face.paints.is_empty());
    if has_extrusion && !all_material {
        return Err("Shared 3D extrusion requires solid vector faces without other effects".into());
    }
    if (collector
        .faces
        .iter()
        .any(|face| spatial_material::needs_cells(face.node))
        || has_extrusion)
        && all_material
    {
        if doc.color_management.is_some() {
            return Err(
                "Shared 3D translucent, stroked or extruded faces require SDR color".into(),
            );
        }
        let mut planes = collector
            .faces
            .iter()
            .map(|face| MaterialPlane {
                paints: &face.paints,
                depth: face.depth,
                opacity: face.node.opacity,
            })
            .collect::<Vec<_>>();
        planes.extend(
            collector
                .extrusion_planes
                .iter()
                .map(|plane| MaterialPlane {
                    paints: &plane.paints,
                    depth: plane.depth,
                    opacity: plane.opacity,
                }),
        );
        frame_patch.composed = true;
        frame_patch.extruded |= has_extrusion;
        frame_patch.hide_fills = true;
        frame_patch.appearances =
            spatial_material::appearances(&planes, Transform::default(), &mut remaining)?;
        if let [face] = collector.faces.as_slice()
            && !has_extrusion
        {
            frame_patch.inset = spatial_material::inset_appearance(
                face.node,
                &frame_patch.appearances,
                &face.paints,
                Transform::default(),
            )?;
        }
    }
    collector.patches.insert(frame.id.clone(), frame_patch);
    // For opaque rendering and for picking, cut a later face only where
    // the preceding face is closer. Leave authored IDs and hierarchy intact.
    for (i, face) in collector.faces.iter().enumerate() {
        let mut inputs = vec![face.outline.clone()];
        let mut rules = vec![face.even_odd];
        for previous in &collector.faces[..i] {
            if !face.bounds.overlaps(previous.bounds) {
                continue;
            }
            // Cutting a translucent face into the layer behind it punches an
            // opaque hole instead of compositing (text, image and gradient
            // faces carry no material paints). Only opaque authored faces may
            // occlude geometry.
            let opaque = previous.node.opacity >= 1.
                && !previous.paints.is_empty()
                && previous
                    .node
                    .fills
                    .iter()
                    .filter(|paint| paint.visible)
                    .all(|paint| paint.opacity >= 1.);
            if !opaque {
                continue;
            }
            let behind = above(previous, face, &mut remaining)?;
            if !behind.is_empty() {
                inputs.push(behind);
                rules.push(previous.even_odd);
            }
        }
        let front_even_odd = inputs.len() > 1 || face.even_odd;
        let visible = if inputs.len() == 1 {
            inputs.pop().unwrap()
        } else {
            bounded_boolean(&inputs, Operation::Subtract, &rules, &mut remaining)?
        };
        let geometry = (!visible.is_empty())
            .then(|| outline_geometry(&visible, face.scene_to_local, front_even_odd))
            .transpose()?;
        let mut patch = Projection::new(
            face.node.transform,
            geometry.is_some() || !face.extrusion.is_empty(),
        );
        patch.vector_geometry = geometry;
        if !face.extrusion.is_empty() {
            let mut parts = Vec::new();
            if !visible.is_empty() {
                parts.push((visible.clone(), front_even_odd));
            }
            parts.push((face.extrusion.clone(), true));
            let (merged, even_odd) = crate::spatial::merge_shape_contours(&parts);
            patch.viewport_geometry = outline_geometry(&merged, face.scene_to_local, even_odd).ok();
            patch.extruded = true;
        }
        patch.paint_projected = face.paint_projection.is_some();
        patch.paint_projection = face.paint_projection;
        patch.hide_strokes = spatial_material::has_strokes(face.node);
        patch.pivot_plane = face.pivot_plane;
        patch.selection_corners = face.selection_corners;
        collector.patches.insert(face.node.id.clone(), patch);
    }
    Ok(collector.patches)
}
