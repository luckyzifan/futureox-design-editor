//! Derive flat 3D planes in the ordinary render scene. The editor, history,
//! and FD keep the original 2D geometry and the authored effect parameters.
use crate::{
    math::{Point, Transform},
    path::Contour,
    scene::{Document, Node},
    spatial_curve::{PAGE_TOLERANCE, project_contours},
    spatial_material::{self, Appearance, INTERSECTION_BUDGET, MaterialPlane},
    vector_geometry::{Curve, VectorGeometry},
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Extrusion {
    pub depth: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lighting: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pose {
    pub rotate_x: f64,
    pub rotate_y: f64,
    pub rotate_z: f64,
    pub depth: f64,
    pub origin: [f64; 2],
    pub backface_visible: bool,
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extrusion: Option<Extrusion>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Perspective {
    pub distance: f64,
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<[f64; 2]>,
}

impl Perspective {
    pub const DEFAULT_ORIGIN: [f64; 2] = [0.5, 0.5];

    pub fn effective_origin(self) -> [f64; 2] {
        self.origin.unwrap_or(Self::DEFAULT_ORIGIN)
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpatialEffects {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pose: Option<Pose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub perspective: Option<Perspective>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub preserve3d: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl SpatialEffects {
    pub(crate) fn validate(
        &self,
        node: &Node,
        schema: u32,
        management: Option<&crate::color::ColorSettings>,
    ) -> Result<(), String> {
        if schema < 24 {
            return Err("Spatial effects require document schema 24".into());
        }
        if self.pose.is_none() && self.perspective.is_none() && !self.preserve3d {
            return Err(
                "Spatial effects require a transform, perspective, or shared 3D space".into(),
            );
        }
        if self.preserve3d && (schema < 25 || node.kind != "frame" || node.graphic) {
            return Err("Shared 3D space requires a frame and document schema 25".into());
        }
        if let Some(pose) = &self.pose {
            if matches!(node.kind.as_str(), "slice" | "section")
                || [pose.rotate_x, pose.rotate_y, pose.rotate_z]
                    .iter()
                    .any(|angle| !(-36_000. ..=36_000.).contains(angle))
                || !(-1e6..=1e6).contains(&pose.depth)
                || pose.origin.iter().any(|axis| !(0. ..=1.).contains(axis))
            {
                return Err("Invalid 3D transform parameters or layer type".into());
            }
            if let Some(extrusion) = &pose.extrusion {
                if !extrusion.depth.is_finite()
                    || !(0. ..=2000.).contains(&extrusion.depth)
                    || extrusion
                        .lighting
                        .is_some_and(|l| !l.is_finite() || !(0. ..=1.).contains(&l))
                    || extrusion.color.as_deref().is_some_and(|c| match management {
                        Some(settings) => settings.parse_straight(c).is_err(),
                        None => crate::color::unmanaged_straight(c).is_err(),
                    })
                {
                    return Err("Invalid 3D extrusion parameters".into());
                }
            }
        }
        if let Some(view) = self.perspective {
            if node.kind != "frame" || node.graphic || !(1. ..=1e7).contains(&view.distance) {
                return Err("Perspective requires a frame and a distance of 1–10000000".into());
            }
            if view
                .origin
                .is_some_and(|origin| origin.iter().any(|axis| !axis.is_finite() || !(-2. ..=3.).contains(axis)))
            {
                return Err("Perspective origin coordinates must be finite within -2..3".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Camera {
    pub(crate) distance: f64,
    pub(crate) center: Point,
    pub(crate) parent_to_scene: Transform,
}

impl Camera {
    pub(crate) fn from_perspective(node: &Node, perspective: Perspective) -> Self {
        let [ox, oy] = perspective.effective_origin();
        Self {
            distance: perspective.distance,
            center: Point::new(node.width * ox, node.height * oy),
            parent_to_scene: Transform::default(),
        }
    }
}

/// Coefficients of the 3D plane before the homogeneous divide. The local Z
/// rotation runs first, then Y, then X. Depth is along the parent's Z axis.
struct Plane {
    pivot: Point,
    xy: Transform,
    zx: f64,
    zy: f64,
    z_axis: [f64; 3],
    depth: f64,
}

pub(crate) fn sin_cos(degrees: f64) -> (f64, f64) {
    match degrees.rem_euclid(360.) {
        0. => (0., 1.),
        90. => (1., 0.),
        180. => (0., -1.),
        270. => (-1., 0.),
        angle => angle.to_radians().sin_cos(),
    }
}

impl Plane {
    fn new(node: &Node, pose: &Pose) -> Self {
        let (sx, cx) = sin_cos(pose.rotate_x);
        let (sy, cy) = sin_cos(pose.rotate_y);
        let (sz, cz) = sin_cos(pose.rotate_z);
        let x = node.width * pose.origin[0];
        let y = node.height * pose.origin[1];
        let a = cy * cz;
        let b = cx * sz + sx * sy * cz;
        let c = -cy * sz;
        let d = cx * cz - sx * sy * sz;
        Self {
            pivot: Point::new(x, y),
            xy: Transform([a, b, c, d, x - a * x - c * y, y - b * x - d * y]),
            zx: sx * sz - cx * sy * cz,
            zy: sx * cz + cx * sy * sz,
            z_axis: [sy, -sx * cy, cx * cy],
            depth: pose.depth,
        }
    }

    fn rotation_columns(&self) -> [[f64; 3]; 3] {
        let [a, b, c, d, _, _] = self.xy.0;
        [
            [a, b, self.zx],
            [c, d, self.zy],
            self.z_axis,
        ]
    }
}

/// Inverse homography from the projected node-local quad back to authored
/// paint coordinates. Ordinary affine fills never carry one, so their sample
/// phase and four-phase export accumulation stay on the existing path.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintProjection {
    pub inverse: [f64; 9],
    pub size: [f64; 2],
}

impl PaintProjection {
    pub(crate) fn new(size: [f64; 2], quad: [Point; 4]) -> Result<Self, String> {
        let [a, b, c, d] = quad;
        let dx1 = b.x - c.x;
        let dx2 = d.x - c.x;
        let dx3 = a.x - b.x + c.x - d.x;
        let dy1 = b.y - c.y;
        let dy2 = d.y - c.y;
        let dy3 = a.y - b.y + c.y - d.y;
        let determinant = dx1 * dy2 - dx2 * dy1;
        if determinant == 0. || !determinant.is_finite() {
            return Err("Projected paint requires a nondegenerate plane".into());
        }
        let g = (dx3 * dy2 - dx2 * dy3) / determinant;
        let h = (dx1 * dy3 - dx3 * dy1) / determinant;
        let forward = [
            b.x - a.x + g * b.x,
            d.x - a.x + h * d.x,
            a.x,
            b.y - a.y + g * b.y,
            d.y - a.y + h * d.y,
            a.y,
            g,
            h,
            1.,
        ];
        let m = forward;
        let determinant = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6])
            + m[2] * (m[3] * m[7] - m[4] * m[6]);
        if determinant == 0. || !determinant.is_finite() {
            return Err("Projected paint requires an invertible plane".into());
        }
        let inverse = [
            m[4] * m[8] - m[5] * m[7],
            m[2] * m[7] - m[1] * m[8],
            m[1] * m[5] - m[2] * m[4],
            m[5] * m[6] - m[3] * m[8],
            m[0] * m[8] - m[2] * m[6],
            m[2] * m[3] - m[0] * m[5],
            m[3] * m[7] - m[4] * m[6],
            m[1] * m[6] - m[0] * m[7],
            m[0] * m[4] - m[1] * m[3],
        ]
        .map(|value| value / determinant);
        let projection = Self { inverse, size };
        if inverse.iter().any(|value| !value.is_finite()) {
            return Err("Invalid projected paint mapping".into());
        }
        for (source, divided) in [(0., 0.), (1., 0.), (1., 1.), (0., 1.)]
            .into_iter()
            .zip(quad)
        {
            let point = projection.point(divided);
            if !point.finite()
                || (point.x / size[0] - source.0).abs() > 1e-8
                || (point.y / size[1] - source.1).abs() > 1e-8
            {
                return Err("Projected paint mapping failed its corner check".into());
            }
        }
        Ok(projection)
    }

    pub(crate) fn point(self, point: Point) -> Point {
        let m = self.inverse;
        let w = m[6] * point.x + m[7] * point.y + m[8];
        Point::new(
            (m[0] * point.x + m[1] * point.y + m[2]) / w * self.size[0],
            (m[3] * point.x + m[4] * point.y + m[5]) / w * self.size[1],
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Projection {
    pub(crate) transform: Transform,
    pub(crate) visible: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) hide_fills: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) vector_geometry: Option<VectorGeometry>,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) hide_strokes: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) composed: bool,
    #[serde(rename = "paintProjected", skip_serializing_if = "is_false")]
    pub(crate) paint_projected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) pivot_plane: Option<PivotPlane>,
    // Page-space corners of the layer's rotated plane, in contour order.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) selection_corners: Option<[Point; 4]>,
    // Full projection bounds including extruded walls, serialized for picking/export views.
    #[serde(rename = "viewportGeometry", skip_serializing_if = "Option::is_none")]
    pub(crate) viewport_geometry: Option<VectorGeometry>,
    #[serde(rename = "extrusion", skip_serializing_if = "is_false")]
    pub(crate) extruded: bool,
    #[serde(skip)]
    pub(crate) appearances: Vec<Appearance>,
    #[serde(skip)]
    pub(crate) extrusion_faces: Vec<Appearance>,
    #[serde(skip)]
    pub(crate) extrusion_in_front: bool,
    #[serde(skip)]
    pub(crate) inset: Option<spatial_material::InsetAppearance>,
    #[serde(skip)]
    pub(crate) paint_projection: Option<PaintProjection>,
}

impl Projection {
    pub(crate) fn new(transform: Transform, visible: bool) -> Self {
        Self {
            transform,
            visible,
            hide_fills: false,
            vector_geometry: None,
            hide_strokes: false,
            composed: false,
            paint_projected: false,
            pivot_plane: None,
            selection_corners: None,
            viewport_geometry: None,
            extruded: false,
            appearances: Vec::new(),
            extrusion_faces: Vec::new(),
            extrusion_in_front: false,
            inset: None,
            paint_projection: None,
        }
    }
}

/// Page-space homogeneous samples of possible origins (0,0), (1,0) and
/// (0,1). An origin lies on the unrotated plane at the authored depth.
pub(crate) type PivotPlane = [[f64; 3]; 3];

pub(crate) fn pivot_plane(
    node: &Node,
    page_from_local: Transform,
    point: impl Fn(Point) -> Result<(Point, f64), String>,
) -> Option<PivotPlane> {
    let [tl, tr, _, bl] = corners(node);
    let mut result = [[0.; 3]; 3];
    for (sample, local) in result.iter_mut().zip([tl, tr, bl]) {
        let (projected, w) = point(local).ok()?;
        let page = page_from_local.point(projected);
        *sample = [page.x * w, page.y * w, w];
        if !sample.iter().all(|value| value.is_finite()) {
            return None;
        }
    }
    Some(result)
}

pub(crate) fn corners(node: &Node) -> [Point; 4] {
    [
        Point::new(0., 0.),
        Point::new(node.width, 0.),
        Point::new(node.width, node.height),
        Point::new(0., node.height),
    ]
}

pub(crate) fn supports_projected_outline(node: &Node) -> bool {
    matches!(
        node.kind.as_str(),
        "rectangle" | "ellipse" | "vector" | "polygon" | "star"
    ) || node.kind == "frame" && node.children.is_empty() && !node.graphic
}

fn project(
    node: &Node,
    pose: &Pose,
    camera: Option<Camera>,
    page_parent: Transform,
    color_managed: bool,
    management: Option<&crate::color::ColorSettings>,
    fonts: Option<&dyn crate::text_model::TextMetrics>,
    defer_text: bool,
) -> Result<Projection, String> {
    let plane = Plane::new(node, pose);
    let affine = node.transform.concat(plane.xy);
    let mut fallback = Projection::new(node.transform, false);
    if !node.visible {
        return Ok(fallback);
    }
    let basis = camera.map(|c| c.parent_to_scene.inverse()).transpose()?;
    let project_depth = |local: Point, depth: f64| -> Result<(Point, f64), String> {
        let Some(c) = camera else {
            return Ok((local, 1.));
        };
        let original = c.parent_to_scene.point(local);
        let w = 1. - depth / c.distance;
        if !w.is_finite() || w < 1. / 32. {
            return Err("The layer crosses the perspective camera's near plane".into());
        }
        let projected = Point::new(
            c.center.x + (original.x - c.center.x) / w,
            c.center.y + (original.y - c.center.y) / w,
        );
        let p = basis.unwrap().point(projected);
        if !p.x.is_finite() || !p.y.is_finite() || p.x.abs().max(p.y.abs()) > 1e7 {
            return Err("Perspective output exceeds the scene coordinate budget".into());
        }
        Ok((p, w))
    };
    let project3 = |p: Point, z_local: f64| -> Result<(Point, f64, f64), String> {
        let local_xy = plane.xy.point(p)
            + Point::new(plane.z_axis[0] * z_local, plane.z_axis[1] * z_local);
        let z_parent = plane.depth
            + plane.zx * (p.x - plane.pivot.x)
            + plane.zy * (p.y - plane.pivot.y)
            + plane.z_axis[2] * z_local;
        let (projected, w) = project_depth(node.transform.point(local_xy), z_parent)?;
        Ok((projected, w, z_parent / w))
    };
    let point = |p: Point| {
        project_depth(
            affine.point(p),
            plane.depth + plane.zx * (p.x - plane.pivot.x) + plane.zy * (p.y - plane.pivot.y),
        )
    };
    fallback.pivot_plane = pivot_plane(node, page_parent, |p| {
        project_depth(node.transform.point(p), pose.depth)
    });
    let extrusion = pose.extrusion.as_ref().filter(|e| e.depth > 0.);
    let projective = camera.is_some() && (plane.zx != 0. || plane.zy != 0.);
    let [tl, tr, br, bl] = corners(node);
    let [tl, tr, br, bl] = [point(tl)?.0, point(tr)?.0, point(br)?.0, point(bl)?.0];
    let area = (tr.x - tl.x) * (bl.y - tl.y) - (tr.y - tl.y) * (bl.x - tl.x);
    let [a, b, c, d, _, _] = node.transform.0;
    let transform_det = a * d - b * c;
    let raw_normal = area / (transform_det * node.width * node.height);
    let normal = if raw_normal.is_finite() && raw_normal.abs() >= 1e-12 {
        raw_normal
    } else {
        // Width and height can be tiny valid positive values whose product
        // underflows, turning the ratio into 0/0. Normalize each projected
        // edge by its local extent before testing the plane orientation.
        let normalized = ((tr.x - tl.x) / node.width) * ((bl.y - tl.y) / node.height)
            - ((tr.y - tl.y) / node.width) * ((bl.x - tl.x) / node.height);
        let robust = normalized / transform_det;
        if robust.is_finite() { robust } else { raw_normal }
    };
    if !normal.is_finite()
        || normal.abs() < 1e-12
        || (!pose.backface_visible && normal < 0.)
    {
        return Ok(fallback);
    }
    let selection_corners = Some([tl, tr, br, bl].map(|point| page_parent.point(point)));
    if !projective && extrusion.is_none() {
        let transform = if camera.is_none() {
            affine
        } else {
            Transform([
                (tr.x - tl.x) / node.width,
                (tr.y - tl.y) / node.width,
                (bl.x - tl.x) / node.height,
                (bl.y - tl.y) / node.height,
                tl.x,
                tl.y,
            ])
        };
        if transform.0.iter().any(|v| !v.is_finite() || v.abs() > 1e7)
            || transform.inverse().is_err()
        {
            return Ok(fallback);
        }
        let mut patch = Projection::new(transform, true);
        patch.pivot_plane = fallback.pivot_plane;
        patch.selection_corners = selection_corners;
        return Ok(patch);
    }

    // Solid outlines keep the exact projected contour. Gradient, image, and
    // mesh paints sample that same contour through an inverse homography, so a
    // same-color gradient stays on the solid silhouette. Text, shadows and
    // empty frames follow the plane; masks, offsets, repeats and brushes still
    // need a separate projective coverage pass and stay rejected.
    let sampled_fill = node.fills.iter().any(|paint| {
        paint.visible
            && matches!(
                paint.kind.as_str(),
                "linear" | "radial" | "angular" | "diamond" | "image" | "mesh"
            )
    });
    let deferred_text = node.kind == "text" && fonts.is_none() && defer_text;
    let text = node.kind == "text"
        && (deferred_text || fonts.is_some())
        && !spatial_material::has_strokes(node);
    if !(supports_projected_outline(node) || text)
        || node.mask
        || node.clip && node.kind != "frame"
        || node.path_offset != 0.
        || node.vector_brush.is_some()
        || node.repeat.is_some()
        || node.fills.iter().any(|paint| {
            paint.visible
                && !matches!(
                    paint.kind.as_str(),
                    "solid" | "linear" | "radial" | "angular" | "diamond" | "image" | "mesh"
                )
        })
        || node.effects.iter().any(|effect| {
            effect.visible
                && !matches!(
                    effect.kind.as_str(),
                    "shadow"
                        | "inner-shadow"
                        | "blur"
                        | "gaussian-blur"
                        | "background-blur"
                        | "glass"
                )
        })
        || spatial_material::has_strokes(node)
            && (sampled_fill || node.effects.iter().any(|effect| effect.visible))
    {
        return Err(
            "Tilt with perspective requires solid vector layers without other enabled effects"
                .into(),
        );
    }
    let inverse = node.transform.inverse()?;
    let tolerance = PAGE_TOLERANCE / page_parent.max_scale().max(1.);
    let mut patch = Projection::new(node.transform, true);
    patch.pivot_plane = fallback.pivot_plane;
    patch.selection_corners = selection_corners;
    if sampled_fill {
        patch.paint_projection = Some(PaintProjection::new(
            [node.width, node.height],
            [tl, tr, br, bl].map(|point| inverse.point(point)),
        )?);
        patch.paint_projected = true;
    }
    patch.extruded = extrusion.is_some();
    if deferred_text {
        return Ok(patch);
    }
    let extrusion_path = if extrusion.is_some() {
        Some(if node.kind == "text" {
            fonts
                .expect("text projection has resident fonts")
                .text_outline(node)?
        } else {
            std::sync::Arc::new(node.paths()?.0)
        })
    } else {
        None
    };
    if let (Some(ext), Some(ext_path)) = (extrusion, extrusion_path.as_ref()) {
        patch.extrusion_faces = spatial_material::extrude_appearances(
            node,
            ext_path,
            ext.depth,
            ext.color.as_deref(),
            ext.lighting.unwrap_or(0.5),
            tolerance,
            plane.rotation_columns(),
            transform_det.signum(),
            normal >= 0.,
            management,
            inverse,
            &project3,
        )?;
        patch.extrusion_in_front = normal < 0.;
    }
    if spatial_material::has_strokes(node) {
        if color_managed || node.blend != "normal" {
            return Err("Projected strokes require normal SDR compositing".into());
        }
        let mut remaining = INTERSECTION_BUDGET;
        let (outline, paints) =
            spatial_material::materials(node, tolerance, point, &mut remaining)?;
        let planes = [MaterialPlane {
            paints: &paints,
            depth: crate::spatial_depth::PlaneDepth([0.; 3]),
            opacity: node.opacity,
        }];
        patch.vector_geometry = Some(outline_geometry(
            &outline.contours,
            inverse,
            outline.even_odd,
        )?);
        patch.appearances = spatial_material::appearances(&planes, inverse, &mut remaining)?;
        patch.inset =
            spatial_material::inset_appearance(node, &patch.appearances, &paints, inverse)?;
        patch.composed = true;
        patch.hide_strokes = true;
        patch.visible = !patch.appearances.is_empty() || !patch.extrusion_faces.is_empty();
        if !patch.extrusion_faces.is_empty()
            && let Some(front) = patch.vector_geometry.as_ref()
        {
            patch.viewport_geometry = Some(extrusion_viewport_geometry(front, &patch.extrusion_faces));
        }
    } else {
        let owned;
        let path = if let Some(ext_path) = extrusion_path.as_ref() {
            ext_path
        } else if node.kind == "text" {
            owned = fonts
                .expect("text projection has resident fonts")
                .text_outline(node)?;
            &owned
        } else {
            owned = std::sync::Arc::new(node.paths()?.0);
            &owned
        };
        let contours = project_contours(path, tolerance, point)?;
        let front = outline_geometry(&contours, inverse, node.fill_even_odd())?;
        if !patch.extrusion_faces.is_empty() {
            patch.viewport_geometry = Some(extrusion_viewport_geometry(&front, &patch.extrusion_faces));
        }
        patch.vector_geometry = Some(front);
    }
    Ok(patch)
}

pub(crate) fn outline_geometry(
    contours: &[Contour],
    transform: Transform,
    even_odd: bool,
) -> Result<VectorGeometry, String> {
    let coords = |p| {
        let p = transform.point(p);
        [p.x, p.y]
    };
    let mut fill = Vec::new();
    for contour in contours {
        if let Some((first, rest)) = contour.points.split_first() {
            fill.push(Curve::Move(coords(*first)));
            fill.extend(rest.iter().map(|p| Curve::Line(coords(*p))));
            if contour.closed {
                fill.push(Curve::Close);
            }
        }
    }
    let geometry = VectorGeometry {
        fill_rule: if even_odd { "evenodd" } else { "nonzero" }.into(),
        fill,
        stroke: None,
        corner_source: None,
    };
    geometry.validate()?;
    Ok(geometry)
}

fn geometry_contours(geometry: &VectorGeometry) -> Option<Vec<Contour>> {
    let mut contours = Vec::new();
    let mut current: Option<Contour> = None;
    for curve in &geometry.fill {
        match curve {
            Curve::Move([x, y]) => {
                if let Some(contour) = current.take()
                    && contour.closed
                    && contour.points.len() >= 3
                {
                    contours.push(contour);
                }
                current = Some(Contour {
                    points: vec![Point::new(*x, *y)],
                    closed: false,
                });
            }
            Curve::Line([x, y]) => {
                current.as_mut()?.points.push(Point::new(*x, *y));
            }
            Curve::Close => {
                let mut contour = current.take()?;
                contour.closed = true;
                if contour.points.len() >= 3 {
                    contours.push(contour);
                }
            }
            _ => return None,
        }
    }
    if let Some(contour) = current
        && contour.closed
        && contour.points.len() >= 3
    {
        contours.push(contour);
    }
    Some(contours)
}

pub(crate) fn merge_shape_contours(parts: &[(Vec<Contour>, bool)]) -> (Vec<Contour>, bool) {
    match parts {
        [] => (Vec::new(), false),
        [(contours, even_odd)] => (contours.clone(), *even_odd),
        _ => {
            let edges = parts
                .iter()
                .flat_map(|(contours, _)| contours.iter())
                .map(|contour| contour.points.len())
                .sum::<usize>();
            let inputs: Vec<Vec<Contour>> =
                parts.iter().map(|(contours, _)| contours.clone()).collect();
            let rules: Vec<bool> = parts.iter().map(|(_, even_odd)| *even_odd).collect();
            if edges <= 12_000
                && let Ok(merged) = crate::boolean::boolean_with_rules(
                    &inputs,
                    crate::boolean::Operation::Union,
                    &rules,
                )
            {
                return (merged, true);
            }
            (
                parts
                    .iter()
                    .flat_map(|(contours, _)| contours.iter().cloned())
                    .collect(),
                false,
            )
        }
    }
}

fn extrusion_viewport_geometry(front: &VectorGeometry, faces: &[Appearance]) -> VectorGeometry {
    let Some(front_contours) = geometry_contours(front) else {
        return front.clone();
    };
    let mut parts = vec![(front_contours, front.fill_rule == "evenodd")];
    let mut complete = true;
    for face in faces {
        if let Some(contours) = geometry_contours(&face.geometry) {
            parts.push((contours, face.geometry.fill_rule == "evenodd"));
        } else {
            complete = false;
            break;
        }
    }
    if !complete {
        return front.clone();
    }
    let (merged, even_odd) = merge_shape_contours(&parts);
    outline_geometry(&merged, Transform::default(), even_odd).unwrap_or_else(|_| front.clone())
}

pub(crate) fn has_spatial(doc: &Document) -> bool {
    doc.schema_version >= 24 && doc.nodes.values().any(|n| n.spatial.is_some())
}
pub(crate) fn has_animated_spatial(doc: &Document) -> bool {
    doc.animations.iter().any(|clip| {
        clip.tracks.iter().any(|track| {
            track
                .keyframes
                .iter()
                .any(|key| key.value.spatial.is_some())
        })
    })
}

#[cfg(test)]
pub(crate) fn projections(doc: &Document) -> Result<BTreeMap<String, Projection>, String> {
    projections_with_text(doc, None, false)
}

/// Projection view with the caller's resident fonts. Text layers are outlined
/// from the same font faces the renderer uses, so PNG/SVG/PDF export and hit
/// testing see the tilted glyph geometry instead of a flat 2D fallback.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub(crate) fn projections_with_fonts(
    doc: &Document,
    fonts: &dyn crate::text_model::TextMetrics,
) -> Result<BTreeMap<String, Projection>, String> {
    projections_with_text(doc, Some(fonts), false)
}

/// Projection view for callers without resident fonts (picking/export
/// admission). Text follows the same deferred-text contract as
/// `Document::validate`, so an admitted perspective text layer cannot crash a
/// later scene query before the renderer resolves its outline.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub(crate) fn projections_deferred_text(
    doc: &Document,
) -> Result<BTreeMap<String, Projection>, String> {
    projections_with_text(doc, None, true)
}

/// Admission without resident fonts. Text is accepted here and outlined when
/// the renderer resolves with the document's font set.
pub(crate) fn validate_projections(doc: &Document) -> Result<(), String> {
    projections_with_text(doc, None, true).map(|_| ())
}

fn has_design_system_refs(doc: &Document) -> bool {
    doc.nodes
        .values()
        .any(|n| !n.bindings.is_empty() || !n.style_refs.is_empty())
}

fn projections_with_text(
    doc: &Document,
    fonts: Option<&dyn crate::text_model::TextMetrics>,
    defer_text: bool,
) -> Result<BTreeMap<String, Projection>, String> {
    if !has_spatial(doc) {
        return Ok(BTreeMap::new());
    }
    if has_design_system_refs(doc) {
        let mut resolved = doc.clone();
        crate::design_system::resolve_authored(&mut resolved)?;
        return projections_resolved(&resolved, fonts, defer_text);
    }
    projections_resolved(doc, fonts, defer_text)
}

fn projections_resolved(
    doc: &Document,
    fonts: Option<&dyn crate::text_model::TextMetrics>,
    defer_text: bool,
) -> Result<BTreeMap<String, Projection>, String> {
    let mut result = BTreeMap::new();
    if !has_spatial(doc) {
        return Ok(result);
    }
    fn visit(
        doc: &Document,
        id: &str,
        camera: Option<Camera>,
        page_parent: Transform,
        fonts: Option<&dyn crate::text_model::TextMetrics>,
        defer_text: bool,
        result: &mut BTreeMap<String, Projection>,
    ) -> Result<(), String> {
        let node = &doc.nodes[id];
        let mut next = camera.map(|mut camera| {
            camera.parent_to_scene = camera.parent_to_scene.concat(node.transform);
            camera
        });
        if let Some(effects) = &node.spatial {
            let pose = effects.pose.as_ref().filter(|pose| pose.visible);
            let own_camera = effects
                .perspective
                .filter(|camera| camera.visible)
                .map(|camera| Camera::from_perspective(node, camera));
            if effects.preserve3d {
                let mut patch = Projection::new(node.transform, node.visible);
                patch.hide_fills = true;
                result.insert(id.to_owned(), patch);
                if node.visible {
                    result.extend(crate::spatial_depth::project_scene(
                        doc,
                        node,
                        own_camera.or(next),
                        page_parent.concat(node.transform),
                        pose,
                        fonts,
                        defer_text,
                    )?);
                }
                return Ok(());
            }
            let projection = match pose {
                Some(pose) => project(
                    node,
                    pose,
                    camera,
                    page_parent,
                    doc.color_management.is_some(),
                    doc.color_management.as_ref(),
                    fonts,
                    defer_text,
                )?,
                None => Projection::new(node.transform, node.visible),
            };
            result.insert(id.to_owned(), projection);
            if pose.is_some() {
                next = None;
            }
            if own_camera.is_some() {
                next = own_camera;
            }
        }
        // A flat container is its own plane. Its child poses no longer see a
        // perspective above that plane unless it explicitly keeps them in 3D.
        if matches!(node.kind.as_str(), "frame" | "group")
            && !node
                .spatial
                .as_ref()
                .and_then(|spatial| spatial.perspective)
                .is_some_and(|view| view.visible)
        {
            next = None;
        }
        let transform = result
            .get(id)
            .map_or(node.transform, |patch| patch.transform);
        for child in &node.children {
            visit(
                doc,
                child,
                next,
                page_parent.concat(transform),
                fonts,
                defer_text,
                result,
            )?;
        }
        Ok(())
    }
    for page in &doc.pages {
        for id in &page.children {
            visit(
                doc,
                id,
                None,
                Transform::default(),
                fonts,
                defer_text,
                &mut result,
            )?;
        }
    }
    Ok(result)
}

pub(crate) fn resolve_with_fonts(
    doc: &mut Document,
    fonts: &dyn crate::text_model::TextMetrics,
) -> Result<(), String> {
    if !has_spatial(doc) {
        return Ok(());
    }
    if has_design_system_refs(doc) {
        crate::design_system::resolve_authored(doc)?;
    }
    let patches = projections_resolved(doc, Some(fonts), false)?;
    apply_projection(doc, patches)
}

fn apply_projection(
    doc: &mut Document,
    patches: BTreeMap<String, Projection>,
) -> Result<(), String> {
    if patches.is_empty() {
        return Ok(());
    }
    let mut assembled = Vec::new();
    let mut extruded = Vec::new();
    for (id, projection) in patches {
        let has_extrusion = !projection.extrusion_faces.is_empty();
        if projection.composed {
            assembled.push((
                id.clone(),
                projection.appearances,
                projection.extrusion_faces,
                projection.extrusion_in_front,
                projection.inset,
            ));
        } else if has_extrusion {
            extruded.push((
                id.clone(),
                projection.extrusion_faces,
                projection.extrusion_in_front,
            ));
        }
        let node = doc.nodes.get_mut(&id).unwrap();
        node.spatial = None;
        node.transform = projection.transform;
        node.visible = projection.visible;
        node.paint_projection = projection.paint_projection.map(Box::new);
        if projection.hide_fills {
            for paint in &mut node.fills {
                paint.visible = false;
            }
        }
        if projection.hide_strokes {
            node.strokes.clear();
        }
        if let Some(geometry) = projection.vector_geometry {
            // An empty frame lends its own outline only. Its authored clip
            // controls children, so it is inert in the projected appearance.
            if node.kind == "frame" && node.children.is_empty() {
                node.clip = false;
            }
            node.kind = "vector".into();
            node.network = None;
            node.vector_geometry = Some(Arc::new(geometry));
        }
    }
    let extra = assembled
        .iter()
        .map(|(_, cells, ext, _, _)| cells.len() + ext.len())
        .sum::<usize>()
        + extruded
            .iter()
            .map(|(_, ext, _)| ext.len() + 1)
            .sum::<usize>();
    crate::capacity::check_document_counts(
        doc.nodes
            .len()
            .checked_add(extra)
            .ok_or("Projected node count overflow")?,
        doc.pages.len(),
    )?;
    let mut serial = 0usize;
    let next_cell_id = |doc: &Document, serial: &mut usize| loop {
        *serial += 1;
        let candidate = format!("spatial-cell-{}", *serial);
        if !doc.nodes.contains_key(&candidate) {
            break candidate;
        }
    };
    let make_face_node = |cell_id: &str, cell: Appearance, blend: &str| {
        let mut node = crate::facet::sample_node(cell_id, "vector");
        node.blend = blend.into();
        node.locked = true;
        node.vector_geometry = Some(Arc::new(cell.geometry));
        let (color, opacity) = match cell.color {
            Some(color) => (color, 1.),
            None => (
                format!("#{:02x}{:02x}{:02x}", cell.rgb[0], cell.rgb[1], cell.rgb[2]),
                f64::from(cell.alpha) / 255.,
            ),
        };
        node.fills.push(crate::scene::Paint {
            color,
            opacity,
            ..crate::scene::Paint::blank("solid")
        });
        node
    };
    for (id, cells, ext_faces, ext_in_front, mut inset) in assembled {
        let old_children = doc.nodes[&id].children.clone();
        for child in old_children {
            doc.nodes.get_mut(&child).unwrap().visible = false;
        }
        let mut ext_children = Vec::with_capacity(ext_faces.len());
        for face in ext_faces {
            let cell_id = next_cell_id(doc, &mut serial);
            let node = make_face_node(&cell_id, face, "normal");
            ext_children.push(cell_id.clone());
            doc.nodes.insert(cell_id, node);
        }
        let mut front_children = Vec::with_capacity(cells.len());
        let mut inset_stroke = None;
        for cell in cells {
            let cell_id = next_cell_id(doc, &mut serial);
            if inset
                .as_ref()
                .is_some_and(|appearance| appearance.fill == cell.rgb)
            {
                inset_stroke = Some(Box::new(spatial_material::InsetStroke {
                    interior: cell_id.clone(),
                    appearance: inset.take().expect("matching inset appearance"),
                }));
            }
            let node = make_face_node(&cell_id, cell, "plus-lighter");
            front_children.push(cell_id.clone());
            doc.nodes.insert(cell_id, node);
        }
        let parent = doc.nodes.get_mut(&id).unwrap();
        if parent.kind != "frame" {
            parent.kind = "group".into();
        }
        parent.vector_geometry = None;
        parent.network = None;
        parent.fills.clear();
        parent.strokes.clear();
        parent.opacity = 1.;
        parent.blend = "normal".into();
        parent.projected_inset_stroke = inset_stroke;
        if ext_in_front {
            parent.children.extend(front_children);
            parent.children.extend(ext_children);
        } else {
            parent.children.extend(ext_children);
            parent.children.extend(front_children);
        }
    }
    for (id, ext_faces, ext_in_front) in extruded {
        let mut ext_children = Vec::with_capacity(ext_faces.len());
        for face in ext_faces {
            let cell_id = next_cell_id(doc, &mut serial);
            let node = make_face_node(&cell_id, face, "normal");
            ext_children.push(cell_id.clone());
            doc.nodes.insert(cell_id, node);
        }
        let front_id = next_cell_id(doc, &mut serial);
        let mut front = doc.nodes[&id].clone();
        front.id = front_id.clone();
        front.transform = Transform::default();
        front.opacity = 1.;
        front.blend = "normal".into();
        front.effects.clear();
        front.children.clear();
        front.locked = true;
        doc.nodes.insert(front_id.clone(), front);
        let parent = doc.nodes.get_mut(&id).unwrap();
        if parent.kind != "frame" {
            parent.kind = "group".into();
        }
        parent.clip = false;
        parent.vector_geometry = None;
        parent.network = None;
        parent.paint_projection = None;
        parent.fills.clear();
        parent.strokes.clear();
        if ext_in_front {
            parent.children.push(front_id);
            parent.children.extend(ext_children);
        } else {
            parent.children.extend(ext_children);
            parent.children.push(front_id);
        }
    }
    // Hidden descendants do not need geometry patches. Their authoring
    // settings do not belong in the disposable render snapshot either.
    for node in doc.nodes.values_mut() {
        if node.spatial.is_some() {
            node.spatial = None;
        }
    }
    Ok(())
}

/// Selection exports retain the spatial ancestors but compose only the
/// selected paint. Filtering the resolved cells by source ID would discard
/// the selected face when it is represented by its parent's coverage cells.
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn export_view(
    doc: &mut Document,
    selected: &[String],
    refine_inset_stroke: bool,
    fonts: Option<&dyn crate::text_model::TextMetrics>,
) -> Result<serde_json::Value, String> {
    if !selected.is_empty() {
        let selected = selected
            .iter()
            .map(String::as_str)
            .collect::<std::collections::HashSet<_>>();
        fn visit(
            doc: &mut Document,
            id: &str,
            selected: &std::collections::HashSet<&str>,
            within: bool,
        ) -> bool {
            let within = within || selected.contains(id);
            let children = doc.nodes[id].children.clone();
            let mut keep = within;
            for child in children {
                keep |= visit(doc, &child, selected, within);
            }
            let n = doc.nodes.get_mut(id).unwrap();
            if !keep {
                n.visible = false;
            }
            if keep && !within {
                n.fills.clear();
                n.strokes.clear();
                n.effects.clear();
                n.clip = false;
                n.opacity = 1.;
            }
            keep
        }
        let roots = doc
            .pages
            .iter()
            .flat_map(|p| p.children.iter().cloned())
            .collect::<Vec<_>>();
        for root in roots {
            visit(doc, &root, &selected, false);
        }
    }
    if has_spatial(doc) && has_design_system_refs(doc) {
        crate::design_system::resolve_authored(doc)?;
    }
    let patches = match fonts {
        Some(fonts) => projections_resolved(doc, Some(fonts), false)?,
        // Without resident fonts the export must not silently flatten a tilted
        // text layer; keep the admission error.
        None => projections_resolved(doc, None, false)?,
    };
    let outlines = serde_json::to_value(&patches).map_err(|e| e.to_string())?;
    // The PNG renderer regenerates the ephemeral coverage data at export
    // time. Keep its scoped source geometry across the worker's JSON boundary.
    if (!refine_inset_stroke || !patches.values().any(|patch| patch.inset.is_some()))
        && !patches
            .values()
            .any(|patch| patch.paint_projection.is_some())
    {
        apply_projection(doc, patches)?;
    }
    // The caller has already resolved layout. Generated material nodes are
    // positioned in the same frame, so layout must not arrange them again.
    for n in doc.nodes.values_mut() {
        n.layout = None;
        n.sizing = None;
        n.constraints = None;
        n.component = None;
        n.component_set = false;
        n.component_key = None;
        n.instance = None;
        n.instance_origin = None;
    }
    Ok(outlines)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod parity_tests {
    use super::*;
    use serde_json::json;

    fn render_opts(w: u32, h: u32) -> crate::renderer::RenderOptions {
        serde_json::from_value(json!({
            "pageId": "p",
            "width": w,
            "height": h,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap()
    }

    fn base_scene() -> serde_json::Value {
        json!({
            "id": "spatial-parity",
            "name": "Spatial Parity",
            "schemaVersion": 42,
            "pages": [{"id": "p", "name": "P", "children": ["stage"], "background": "#ffffff"}],
            "nodes": {
                "stage": {
                    "id": "stage", "kind": "frame", "width": 320, "height": 220,
                    "children": ["shape"],
                    "spatial": {"perspective": {"distance": 600, "visible": true}}
                },
                "shape": {
                    "id": "shape", "kind": "rectangle", "width": 100, "height": 80,
                    "transform": [1, 0, 0, 1, 110, 70],
                    "fills": [{"kind": "solid", "color": "#2563eb", "opacity": 1, "visible": true}],
                    "spatial": {"pose": {
                        "rotateX": 18, "rotateY": 28, "rotateZ": 0, "depth": 0,
                        "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
                    }}
                }
            }
        })
    }

    #[test]
    fn custom_perspective_vanishing_point_shifts_projection_and_validates_bounds() {
        let centered = base_scene();
        let mut shifted = base_scene();
        shifted["nodes"]["stage"]["spatial"]["perspective"]["origin"] = json!([0.1, 0.2]);

        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&centered.to_string()).unwrap();
        let img_center = engine.render(&render_opts(320, 220)).unwrap();

        engine.load_document(&shifted.to_string()).unwrap();
        let img_shifted = engine.render(&render_opts(320, 220)).unwrap();
        assert_ne!(img_center, img_shifted, "custom vanishing point must shift perspective projection");

        // Off-frame vanishing point within [-2, 3] is admitted.
        let mut off_frame = base_scene();
        off_frame["nodes"]["stage"]["spatial"]["perspective"]["origin"] = json!([-0.5, 1.5]);
        engine.load_document(&off_frame.to_string()).unwrap();

        // Out-of-range vanishing point fails closed.
        let mut invalid = base_scene();
        invalid["nodes"]["stage"]["spatial"]["perspective"]["origin"] = json!([3.5, 0.5]);
        assert!(engine.load_document(&invalid.to_string()).is_err());
    }

    #[test]
    fn spatial_extrusion_renders_shaded_side_walls_in_isometric_and_perspective_modes() {
        // 1. Orthographic isometric top with extrusion (no perspective camera).
        let iso_flat = json!({
            "id": "iso-extrusion",
            "name": "Iso Extrusion",
            "schemaVersion": 42,
            "pages": [{"id": "p", "name": "P", "children": ["card"], "background": "#ffffff"}],
            "nodes": {
                "card": {
                    "id": "card", "kind": "rectangle", "width": 100, "height": 80,
                    "transform": [1, 0, 0, 1, 90, 70],
                    "fills": [{"kind": "solid", "color": "#3b82f6", "opacity": 1, "visible": true}],
                    "spatial": {"pose": {
                        "rotateX": 54.74, "rotateY": 0, "rotateZ": 45, "depth": 0,
                        "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
                    }}
                }
            }
        });
        let mut iso_extruded = iso_flat.clone();
        iso_extruded["nodes"]["card"]["spatial"]["pose"]["extrusion"] = json!({
            "depth": 28,
            "color": "#1d4ed8",
            "lighting": 0.75
        });

        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&iso_flat.to_string()).unwrap();
        let flat_px = engine.render(&render_opts(300, 240)).unwrap();

        engine.load_document(&iso_extruded.to_string()).unwrap();
        let ext_px = engine.render(&render_opts(300, 240)).unwrap();
        assert_ne!(flat_px, ext_px, "isometric extrusion must paint visible side walls");

        // Verify side walls sit behind the front face and carry distinct directional shades.
        let mut doc: Document = serde_json::from_value(iso_extruded).unwrap();
        let fonts = crate::font::Fonts::new();
        resolve_with_fonts(&mut doc, &fonts).unwrap();
        let group = &doc.nodes["card"];
        assert_eq!(group.kind, "group");
        assert!(group.children.len() >= 3, "expected side faces + front face, got {}", group.children.len());
        let front = &doc.nodes[group.children.last().unwrap()];
        assert_eq!(front.fills[0].color, "#3b82f6", "front face must be drawn last (on top)");
        let side_colors: std::collections::BTreeSet<_> = group.children[..group.children.len() - 1]
            .iter()
            .map(|id| doc.nodes[id].fills[0].color.clone())
            .collect();
        assert!(side_colors.len() >= 2, "directional lighting must shade distinct side faces differently: {side_colors:?}");

        // 2. Perspective tilt with extrusion.
        let mut persp = base_scene();
        persp["nodes"]["shape"]["spatial"]["pose"]["extrusion"] = json!({"depth": 24, "lighting": 0.6});
        engine.load_document(&persp.to_string()).unwrap();
        let persp_ext_px = engine.render(&render_opts(320, 220)).unwrap();
        engine.load_document(&base_scene().to_string()).unwrap();
        let persp_flat_px = engine.render(&render_opts(320, 220)).unwrap();
        assert_ne!(persp_ext_px, persp_flat_px);

        // 3. Invalid extrusion bounds fail closed.
        let mut bad_depth = base_scene();
        bad_depth["nodes"]["shape"]["spatial"]["pose"]["extrusion"] = json!({"depth": 2500});
        assert!(engine.load_document(&bad_depth.to_string()).is_err());

        let mut bad_lighting = base_scene();
        bad_lighting["nodes"]["shape"]["spatial"]["pose"]["extrusion"] = json!({"depth": 10, "lighting": 1.5});
        assert!(engine.load_document(&bad_lighting.to_string()).is_err());

        let mut bad_color = base_scene();
        bad_color["nodes"]["shape"]["spatial"]["pose"]["extrusion"] = json!({"depth": 10, "color": "not-a-color"});
        assert!(engine.load_document(&bad_color.to_string()).is_err());
    }

    #[test]
    fn variable_bindings_and_style_refs_resolve_before_25d_projection() {
        let mut doc = base_scene();
        doc["designSystem"] = json!({
            "collections": {
                "col1": {
                    "name": "Tokens",
                    "modes": ["Light"],
                    "defaultMode": "Light"
                }
            },
            "variables": {
                "var-accent": {
                    "collection": "col1",
                    "name": "accent",
                    "kind": "color",
                    "values": {"Light": "#ef4444"}
                }
            },
            "styles": {
                "style-green": {
                    "name": "GreenFill",
                    "kind": "paint",
                    "value": [{"kind": "solid", "color": "#10b981", "opacity": 1, "visible": true}]
                }
            }
        });
        // Variable-bound fill color on a perspective-tilted shape.
        doc["nodes"]["shape"]["bindings"] = json!({"fills.0.color": "var-accent"});
        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let px_var = engine.render(&render_opts(320, 220)).unwrap();
        assert!(
            px_var.chunks_exact(4).any(|p| p[3] > 200 && p[0] > 200 && p[2] < 100),
            "variable-bound red fill must render on 2.5D tilted layer"
        );

        // Shared paint style on a perspective-tilted shape.
        doc["nodes"]["shape"]["bindings"] = json!({});
        doc["nodes"]["shape"]["styleRefs"] = json!({"fills": "style-green"});
        engine.load_document(&doc.to_string()).unwrap();
        let px_style = engine.render(&render_opts(320, 220)).unwrap();
        assert!(
            px_style.chunks_exact(4).any(|p| p[3] > 200 && p[1] > 150 && p[0] < 60),
            "shared style green fill must render on 2.5D tilted layer"
        );
    }

    #[test]
    fn preserve3d_admits_up_to_128_faces_and_rejects_129() {
        let make_scene = |count: usize| {
            let mut nodes = serde_json::Map::new();
            let mut children = Vec::with_capacity(count);
            for i in 0..count {
                let id = format!("f{i}");
                let x = (i % 16) as f64 * 12.0;
                let y = (i / 16) as f64 * 12.0;
                children.push(json!(id));
                nodes.insert(
                    id.clone(),
                    json!({
                        "id": id, "kind": "rectangle", "width": 8, "height": 8,
                        "transform": [1, 0, 0, 1, x, y],
                        "fills": [{"kind": "solid", "color": "#2563eb", "opacity": 1, "visible": true}],
                        "spatial": {"pose": {
                            "rotateX": 0, "rotateY": 20, "rotateZ": 0, "depth": (i as f64) * 0.5,
                            "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
                        }}
                    }),
                );
            }
            nodes.insert(
                "stage".into(),
                json!({
                    "id": "stage", "kind": "frame", "width": 240, "height": 160,
                    "children": children,
                    "spatial": {
                        "perspective": {"distance": 800, "visible": true, "origin": [0.25, 0.75]},
                        "preserve3d": true
                    }
                }),
            );
            json!({
                "id": "preserve3d-cap",
                "name": "Preserve3D Cap",
                "schemaVersion": 42,
                "pages": [{"id": "p", "name": "P", "children": ["stage"], "background": "#ffffff"}],
                "nodes": nodes
            })
        };

        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&make_scene(64).to_string()).unwrap();
        engine.load_document(&make_scene(128).to_string()).unwrap();
        let err = engine.load_document(&make_scene(129).to_string()).unwrap_err();
        assert!(err.contains("128"), "expected 128 face cap error, got: {err}");
    }
}

#[cfg(test)]
mod extrusion_preserve3d_tests {
    use super::*;
    use crate::renderer::{Engine, RenderOptions};
    use serde_json::json;

    fn iso_doc(preserve3d: bool, with_extrusion: bool) -> serde_json::Value {
        let mut card = json!({
            "id": "card", "kind": "rectangle", "width": 100, "height": 80,
            "transform": [1, 0, 0, 1, 90, 70],
            "fills": [{"kind": "solid", "color": "#3b82f6", "opacity": 1, "visible": true}],
            "spatial": {"pose": {
                "rotateX": 54.74, "rotateY": 0, "rotateZ": 45, "depth": 0,
                "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
            }}
        });
        if with_extrusion {
            card["spatial"]["pose"]["extrusion"] = json!({
                "depth": 28,
                "color": "#1d4ed8",
                "lighting": 0.75
            });
        }
        let mut stage = json!({
            "id": "stage", "kind": "frame", "width": 300, "height": 240,
            "children": ["card"],
            "fills": []
        });
        if preserve3d {
            stage["spatial"] = json!({"preserve3d": true});
        }
        json!({
            "id": "extrusion-4447",
            "name": "Extrusion 4447",
            "schemaVersion": 42,
            "pages": [{"id": "p", "name": "P", "children": ["stage"], "background": "#ffffff"}],
            "nodes": {"stage": stage, "card": card}
        })
    }

    fn render(doc: &serde_json::Value) -> Vec<u8> {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": 300,
            "height": 240,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.render(&options).unwrap()
    }

    #[test]
    fn extrusion_patch_marks_raster_requirement_and_materializes_export_sides() {
        let extruded = iso_doc(false, true);
        let document: Document = serde_json::from_value(extruded.clone()).unwrap();
        let patches = super::projections(&document).unwrap();
        let patch = &patches["card"];
        assert!(patch.extruded, "extrusion must gate the spatial raster path");
        assert!(
            patch.viewport_geometry.is_some(),
            "picking/export bounds must include the extruded walls"
        );
        let serialized = serde_json::to_value(&patches).unwrap();
        assert_eq!(serialized["card"]["extrusion"], json!(true));
        assert!(serialized["card"]["viewportGeometry"].is_object());

        let mut selected: Document = serde_json::from_value(extruded).unwrap();
        selected.validate().unwrap();
        let outlines = super::export_view(&mut selected, &["card".into()], false, None).unwrap();
        assert_eq!(outlines["card"]["extrusion"], json!(true));
        assert_eq!(selected.nodes["card"].kind, "group");
        assert!(selected.nodes["card"].children.len() >= 3);
        let side_nodes = selected.nodes["card"]
            .children
            .iter()
            .filter(|id| selected.nodes[*id].kind == "vector")
            .count();
        assert!(side_nodes >= 3, "expected side faces plus front face");
    }

    #[test]
    fn preserve3d_frame_renders_extruded_sides_and_child_selection_corners() {
        let flat = render(&iso_doc(false, true));
        let shared = render(&iso_doc(true, true));
        let plain = render(&iso_doc(true, false));
        assert!(
            flat.chunks_exact(4).any(|p| p[3] > 0),
            "flat extrusion render must not be empty"
        );
        let mut differing = 0usize;
        let mut max_delta = 0u8;
        let mut large = 0usize;
        for (left, right) in flat.chunks_exact(4).zip(shared.chunks_exact(4)) {
            let delta = left.iter().zip(right).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
            if delta > 0 {
                differing += 1;
            }
            if delta > 8 {
                large += 1;
            }
            max_delta = max_delta.max(delta);
        }
        assert!(differing > 0 && large * 50 < flat.len() / 4,
            "Preserve 3D extrusion diverged: differing={differing} large={large} max={max_delta}");
        assert_ne!(shared, plain, "Preserve 3D frame must not drop extrusion sides");

        let mut camera = iso_doc(true, true);
        camera["nodes"]["stage"]["spatial"]["perspective"] = json!({
            "distance": 540, "visible": true
        });
        let mut without_extrusion = camera.clone();
        without_extrusion["nodes"]["card"]["spatial"]["pose"]
            .as_object_mut()
            .unwrap()
            .remove("extrusion");
        assert_ne!(
            render(&camera),
            render(&without_extrusion),
            "perspective Preserve 3D frame must keep extruded sides"
        );

        let mut tilted = iso_doc(true, false);
        tilted["nodes"]["stage"]["spatial"] = json!({
            "preserve3d": true,
            "pose": {
                "rotateX": 30, "rotateY": 25, "rotateZ": 10, "depth": 0,
                "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
            }
        });
        let document: Document = serde_json::from_value(tilted).unwrap();
        document.validate().unwrap();
        let patches = super::projections(&document).unwrap();
        let corners = patches["card"]
            .selection_corners
            .expect("ordinary child inside a 3D frame needs projected selection corners");
        assert!((corners[1].y - corners[0].y).abs() > 1.0);
        assert!((corners[1].x - corners[0].x).abs() > 1.0);

        let mut perspective_only = iso_doc(true, false);
        perspective_only["nodes"]["stage"]["spatial"] = json!({
            "preserve3d": true,
            "perspective": {"distance": 540, "visible": true}
        });
        let perspective_doc: Document = serde_json::from_value(perspective_only).unwrap();
        perspective_doc.validate().unwrap();
        let patches = super::projections(&perspective_doc).unwrap();
        assert!(
            patches["card"].selection_corners.is_some(),
            "children in a perspective Preserve 3D frame keep projected selection corners"
        );
    }

    #[test]
    fn managed_display_p3_extrusion_colors_are_admitted_only_in_managed_docs() {
        let mut managed = iso_doc(false, true);
        managed["colorManagement"] = json!({
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203,
            "peakLuminanceNits": 1000
        });
        managed["nodes"]["card"]["spatial"]["pose"]["extrusion"]["color"] =
            json!("color(display-p3 1 0 0 / 0.8)");
        let mut engine = Engine::new();
        engine.load_document(&managed.to_string()).unwrap();
        let image = render(&managed);
        assert!(image.chunks_exact(4).any(|pixel| pixel[3] > 0));

        let mut unmanaged = iso_doc(false, true);
        unmanaged["nodes"]["card"]["spatial"]["pose"]["extrusion"]["color"] =
            json!("color(display-p3 1 0 0 / 0.8)");
        assert!(Engine::new().load_document(&unmanaged.to_string()).is_err());
    }
}
