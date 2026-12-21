//! Material regions for projected solid planes. Resolve depth per geometric
//! cell so an intersecting translucent layer never loses the layer behind it.
use crate::{
    boolean::{Operation, boolean_with_rules},
    math::{Point, Transform},
    path::Contour,
    scene::{Node, Paint},
    software_raster::{encode_unorm8, over, straight_rgba8},
    spatial::outline_geometry,
    spatial_curve::project_contours,
    spatial_depth::PlaneDepth,
    vector_geometry::VectorGeometry,
};

pub(crate) const INTERSECTION_BUDGET: usize = 20_000_000;

pub(crate) struct Appearance {
    pub geometry: VectorGeometry,
    pub rgb: [u8; 3],
    pub alpha: u8,
    /// Exact managed CSS color for faces that bypass SDR coverage cells.
    pub color: Option<String>,
}

const MAX_EXTRUSION_SIDE_FACES: usize = 512;

struct ExtrusionBase {
    rgb: [f32; 3],
    alpha: f32,
    working_space: Option<&'static str>,
}

fn extrusion_base(
    node: &Node,
    color: Option<&str>,
    management: Option<&crate::color::ColorSettings>,
) -> Result<ExtrusionBase, String> {
    let parse = |raw: &str| -> Result<([f32; 3], f32, Option<&'static str>), String> {
        match management {
            Some(settings) => {
                let [r, g, b, a] = settings.parse_straight(raw)?;
                let space = if settings.uses_encoded_p3() {
                    "display-p3"
                } else {
                    "srgb-linear"
                };
                Ok(([r, g, b], a, Some(space)))
            }
            None => {
                let [r, g, b, a] = crate::color::unmanaged_straight(raw)?;
                Ok(([r, g, b], a, None))
            }
        }
    };
    if let Some(hex) = color {
        let (rgb, alpha, working_space) =
            parse(hex).map_err(|_| "Extrusion color must be a valid color".to_owned())?;
        return Ok(ExtrusionBase {
            rgb,
            alpha,
            working_space,
        });
    }
    for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
        let source_color = if paint.kind == "solid" {
            Some(paint.color.as_str())
        } else {
            paint.stops.first().map(|stop| stop.color.as_str())
        };
        if let Some(raw) = source_color
            && let Ok((rgb, alpha, working_space)) = parse(raw)
        {
            // Slightly darken derived side walls so extrusion reads crisply against the front face.
            return Ok(ExtrusionBase {
                rgb: [rgb[0] * 0.78, rgb[1] * 0.78, rgb[2] * 0.78],
                alpha: (alpha * paint.opacity as f32).clamp(0., 1.),
                working_space,
            });
        }
    }
    if management.is_some() {
        let (rgb, alpha, working_space) = parse("#64748b")?;
        Ok(ExtrusionBase {
            rgb,
            alpha,
            working_space,
        })
    } else {
        Ok(ExtrusionBase {
            rgb: [0.392, 0.455, 0.545],
            alpha: 1.0,
            working_space: None,
        })
    }
}

fn contour_signed_area(points: &[Point]) -> f64 {
    let mut area = 0.;
    for i in 0..points.len() {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        area += a.x * b.y - b.x * a.y;
    }
    area * 0.5
}

fn format_component(value: f32) -> String {
    let text = format!("{value:.10}");
    let trimmed = text.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "-0" {
        "0".into()
    } else {
        trimmed.into()
    }
}

fn shade_rgba(
    base: &ExtrusionBase,
    normal: [f64; 3],
    lighting: f64,
) -> ([u8; 3], u8, Option<String>) {
    // Top-left-front directional light in screen/parent coordinates (+X right, +Y down, +Z viewer).
    let light = [-0.45_f64, -0.65_f64, 0.6123724357_f64];
    let len = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
    let ndotl = if len > 1e-12 {
        (normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2]) / len
    } else {
        0.
    };
    let factor = if lighting <= 0. {
        1.0_f32
    } else {
        (1.0 + lighting * (0.35 * ndotl - 0.15)).clamp(0.35, 1.35) as f32
    };
    let alpha = base.alpha.clamp(0., 1.);
    let alpha8 = encode_unorm8(alpha);
    let rgb8 = [
        encode_unorm8((base.rgb[0] * factor).clamp(0., 1.)),
        encode_unorm8((base.rgb[1] * factor).clamp(0., 1.)),
        encode_unorm8((base.rgb[2] * factor).clamp(0., 1.)),
    ];
    let color = base.working_space.map(|space| {
        format!(
            "color({space} {} {} {} / {})",
            format_component(base.rgb[0] * factor),
            format_component(base.rgb[1] * factor),
            format_component(base.rgb[2] * factor),
            format_component(alpha),
        )
    });
    (rgb8, alpha8, color)
}

#[derive(Clone)]
pub(crate) struct ExtrusionFace {
    pub contours: Vec<Contour>,
    pub even_odd: bool,
    /// Projected points and their z/w depths on the first contour, for PlaneDepth.
    pub depths: Vec<(Point, f64)>,
    pub rgb: [u8; 3],
    pub alpha: u8,
    pub color: Option<String>,
    pub sort_z: f64,
    pub order: usize,
}

impl ExtrusionFace {
    pub(crate) fn material(&self) -> Material {
        let alpha = f32::from(self.alpha) / 255.;
        let channel = |value: u8| (f32::from(value) / 255.) * alpha;
        Material {
            shape: Shape {
                contours: self.contours.clone(),
                even_odd: self.even_odd,
            },
            color: [
                channel(self.rgb[0]),
                channel(self.rgb[1]),
                channel(self.rgb[2]),
                alpha,
            ],
        }
    }
}

/// Generate back-to-front ordered 2.5D extruded side walls (and back cap when
/// visible) for a projected planar shape. Coordinates are supplied by `project3`.
pub(crate) fn extrude_faces(
    node: &Node,
    path: &crate::path::Path,
    depth: f64,
    color: Option<&str>,
    lighting: f64,
    tolerance: f64,
    rotation_columns: [[f64; 3]; 3],
    transform_sign: f64,
    front_facing: bool,
    management: Option<&crate::color::ColorSettings>,
    project3: impl Fn(Point, f64) -> Result<(Point, f64, f64), String>,
) -> Result<Vec<ExtrusionFace>, String> {
    if !(depth > 0.) {
        return Ok(Vec::new());
    }
    let base = extrusion_base(node, color, management)?;
    if base.alpha <= 0. {
        return Ok(Vec::new());
    }
    let flat_tolerance = tolerance.max(0.5);
    let mut contours = path.flatten(Transform::default(), flat_tolerance)?;
    let total_edges: usize = contours
        .iter()
        .filter(|c| c.closed && c.points.len() >= 3)
        .map(|c| c.points.len())
        .sum();
    if total_edges > MAX_EXTRUSION_SIDE_FACES {
        let coarser = flat_tolerance * (total_edges as f64 / MAX_EXTRUSION_SIDE_FACES as f64).max(1.5);
        contours = path.flatten(Transform::default(), coarser)?;
    }

    let mut quads: Vec<ExtrusionFace> = Vec::new();
    let mut order = 0usize;

    let front_opaque = node.opacity >= 1.
        && node
            .fills
            .iter()
            .any(|p| p.visible && p.opacity >= 1. && p.kind == "solid");
    if !front_facing || !front_opaque {
        let mut back_contours = Vec::new();
        let mut depths = Vec::new();
        let mut z_sum = 0.;
        let mut z_count = 0usize;
        for contour in &contours {
            if !contour.closed || contour.points.len() < 3 {
                continue;
            }
            let first_contour = back_contours.is_empty();
            let mut projected = Vec::with_capacity(contour.points.len());
            for &pt in &contour.points {
                let (p, _, z) = project3(pt, -depth)?;
                if first_contour {
                    depths.push((p, z));
                }
                projected.push(p);
                z_sum += z;
                z_count += 1;
            }
            back_contours.push(Contour {
                points: projected,
                closed: true,
            });
        }
        if !back_contours.is_empty() && z_count > 0 {
            let back_normal = [
                -rotation_columns[2][0],
                -rotation_columns[2][1],
                -rotation_columns[2][2],
            ];
            let (rgb, alpha, shade_color) = shade_rgba(&base, back_normal, lighting);
            if alpha > 0 {
                quads.push(ExtrusionFace {
                    contours: back_contours,
                    even_odd: node.fill_even_odd(),
                    depths,
                    rgb,
                    alpha,
                    color: shade_color,
                    sort_z: z_sum / z_count as f64,
                    order,
                });
                order += 1;
            }
        }
    }

    let mut side_count = 0usize;
    for contour in &contours {
        if !contour.closed || contour.points.len() < 3 {
            continue;
        }
        let area = contour_signed_area(&contour.points);
        if area.abs() < 1e-9 {
            continue;
        }
        let contour_sign = area.signum();
        let count = contour.points.len();
        let mut front_pts = Vec::with_capacity(count);
        let mut back_pts = Vec::with_capacity(count);
        for &pt in &contour.points {
            front_pts.push(project3(pt, 0.)?);
            back_pts.push(project3(pt, -depth)?);
        }
        for i in 0..count {
            let j = (i + 1) % count;
            let p0 = contour.points[i];
            let p1 = contour.points[j];
            let edge = p1 - p0;
            let edge_len = edge.length();
            if edge_len < 1e-9 {
                continue;
            }
            let (f0, _, zf0) = front_pts[i];
            let (f1, _, zf1) = front_pts[j];
            let (b0, _, zb0) = back_pts[i];
            let (b1, _, zb1) = back_pts[j];
            let visibility = (b0 - f0).cross(f1 - f0) * contour_sign * transform_sign;
            if visibility <= 1e-6 {
                continue;
            }
            side_count += 1;
            if side_count > MAX_EXTRUSION_SIDE_FACES {
                return Err("2.5D extrusion exceeds 512 visible side faces".into());
            }
            let nx = contour_sign * edge.y / edge_len;
            let ny = -contour_sign * edge.x / edge_len;
            let world_normal = [
                rotation_columns[0][0] * nx + rotation_columns[1][0] * ny,
                rotation_columns[0][1] * nx + rotation_columns[1][1] * ny,
                rotation_columns[0][2] * nx + rotation_columns[1][2] * ny,
            ];
            let (rgb, alpha, shade_color) = shade_rgba(&base, world_normal, lighting);
            if alpha == 0 {
                continue;
            }
            let quad = Contour {
                points: vec![f0, f1, b1, b0],
                closed: true,
            };
            let avg_z = (zf0 + zf1 + zb0 + zb1) * 0.25;
            quads.push(ExtrusionFace {
                contours: vec![quad],
                even_odd: false,
                depths: vec![(f0, zf0), (f1, zf1), (b1, zb1), (b0, zb0)],
                rgb,
                alpha,
                color: shade_color,
                sort_z: avg_z,
                order,
            });
            order += 1;
        }
    }

    Ok(quads)
}

/// Generate shaded extruded faces converted to local geometry appearances.
pub(crate) fn extrude_appearances(
    node: &Node,
    path: &crate::path::Path,
    depth: f64,
    color: Option<&str>,
    lighting: f64,
    tolerance: f64,
    rotation_columns: [[f64; 3]; 3],
    transform_sign: f64,
    front_facing: bool,
    management: Option<&crate::color::ColorSettings>,
    to_local: Transform,
    project3: impl Fn(Point, f64) -> Result<(Point, f64, f64), String>,
) -> Result<Vec<Appearance>, String> {
    let mut faces = extrude_faces(
        node,
        path,
        depth,
        color,
        lighting,
        tolerance,
        rotation_columns,
        transform_sign,
        front_facing,
        management,
        project3,
    )?;
    // Painter order: smaller projected z is farther from the viewer, drawn first.
    faces.sort_by(|a, b| a.sort_z.total_cmp(&b.sort_z).then(a.order.cmp(&b.order)));
    faces
        .into_iter()
        .map(|face| {
            Ok(Appearance {
                geometry: outline_geometry(&face.contours, to_local, face.even_odd)?,
                rgb: face.rgb,
                alpha: face.alpha,
                color: face.color,
            })
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct InsetStroke {
    pub interior: String,
    pub appearance: InsetAppearance,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct InsetAppearance {
    pub outline: VectorGeometry,
    pub fill: [u8; 3],
    pub stroke: [u8; 3],
}

pub(crate) fn inset_appearance(
    node: &Node,
    cells: &[Appearance],
    paints: &[Material],
    to_local: Transform,
) -> Result<Option<InsetAppearance>, String> {
    let Some((fill, stroke)) = inset_colors(node, cells) else {
        return Ok(None);
    };
    let [body, _inside_stroke] = paints else {
        return Ok(None);
    };
    // An inside stroke fits inside the original fill outline. Use that
    // projected path directly so boolean partitions cannot introduce
    // collinear points that round to different parts of the device grid.
    Ok(Some(InsetAppearance {
        outline: outline_geometry(&body.shape.contours, to_local, body.shape.even_odd)?,
        fill,
        stroke,
    }))
}

/// Device quantization belongs to export coverage, after the full projection
/// and viewport transform. Authored paths and their picking geometry stay f64.
pub(crate) fn snap_inset_contours(contours: &mut [Contour]) {
    use crate::figma_sampling::snap_device_coordinate;
    for p in contours.iter_mut().flat_map(|c| &mut c.points) {
        p.x = snap_device_coordinate(p.x);
        p.y = snap_device_coordinate(p.y);
    }
}

/// Only a single opaque fill and inside stroke can be refined without
/// changing another projected face's coverage or assuming a paint order.
fn inset_colors(node: &Node, cells: &[Appearance]) -> Option<([u8; 3], [u8; 3])> {
    if node.opacity != 1. || cells.len() != 2 || cells.iter().any(|cell| cell.alpha != 255) {
        return None;
    }
    let mut fills = node.fills.iter().filter(|paint| paint.visible && paint.opacity > 0.);
    let mut strokes = node.strokes.iter().filter(|stroke| {
        stroke.visible && stroke.width > 0. && stroke.paint.visible && stroke.paint.opacity > 0.
    });
    let (fill, stroke) = (fills.next()?, strokes.next()?);
    if fills.next().is_some() || strokes.next().is_some() || stroke.align != "inside"
        || fill.opacity != 1. || stroke.paint.opacity != 1.
    {
        return None;
    }
    let color = |paint: &Paint| {
        let [r, g, b, _] = rgb(paint).ok()?.map(encode_unorm8);
        Some([r, g, b])
    };
    let fill = color(fill)?;
    let stroke = color(&stroke.paint)?;
    (fill != stroke && cells.iter().any(|cell| cell.rgb == fill)
        && cells.iter().any(|cell| cell.rgb == stroke)).then_some((fill, stroke))
}

const MAX_CONVEX_INSET_EDGES: usize = 16;

struct InsetEdge {
    origin: Point,
    normal: Point,
    radius: f64,
}

/// Exact area for straight convex insets. Curved or larger paths use the
/// existing scanline area renderer.
pub(crate) struct ConvexInset(Vec<InsetEdge>);

impl ConvexInset {
    pub(crate) fn new(contours: &[Contour]) -> Option<Self> {
        let [contour] = contours else { return None };
        let points = &contour.points;
        if !contour.closed || !(3..=MAX_CONVEX_INSET_EDGES).contains(&points.len()) {
            return None;
        }
        let pairs = points.iter().copied().zip(points.iter().copied().cycle().skip(1));
        let start = points[0];
        let area = pairs.clone().map(|(a, b)| (a - start).cross(b - start)).sum::<f64>();
        if area.abs() < 1e-10 {
            return None;
        }
        let mut edges = Vec::with_capacity(points.len());
        for (a, b) in pairs {
            let direction = b - a;
            let length = direction.length();
            if length < 1e-10 {
                continue;
            }
            let normal = Point::new(-direction.y, direction.x) * (area.signum() / length);
            if points.iter().any(|point| (*point - a).dot(normal) < -1e-8) {
                return None;
            }
            edges.push(InsetEdge {
                origin: a,
                normal,
                radius: (normal.x.abs() + normal.y.abs()) * 0.5,
            });
        }
        Some(Self(edges))
    }

    pub(crate) fn coverage(&self, center: Point) -> f32 {
        let mut mixed = false;
        for edge in &self.0 {
            let signed = (center - edge.origin).dot(edge.normal);
            if signed <= -edge.radius {
                return 0.;
            }
            mixed |= signed < edge.radius;
        }
        if !mixed {
            return 1.;
        }
        // Clipping a convex polygon by one line adds at most one vertex.
        let mut polygon = [Point::default(); 4 + MAX_CONVEX_INSET_EDGES];
        let mut clipped = [Point::default(); 4 + MAX_CONVEX_INSET_EDGES];
        polygon[..4].copy_from_slice(&[
            Point::new(-0.5, -0.5), Point::new(0.5, -0.5),
            Point::new(0.5, 0.5), Point::new(-0.5, 0.5),
        ]);
        let mut count = 4;
        for edge in &self.0 {
            let signed = (center - edge.origin).dot(edge.normal);
            if signed >= edge.radius {
                continue;
            }
            let mut next = 0;
            for i in 0..count {
                let a = polygon[i];
                let b = polygon[(i + 1) % count];
                let da = a.dot(edge.normal) + signed;
                let db = b.dot(edge.normal) + signed;
                if da >= 0. {
                    clipped[next] = a;
                    next += 1;
                }
                if da * db < 0. {
                    clipped[next] = a.lerp(b, da / (da - db));
                    next += 1;
                }
            }
            if next < 3 {
                return 0.;
            }
            count = next;
            std::mem::swap(&mut polygon, &mut clipped);
        }
        let mut area = 0.;
        for i in 0..count {
            area += polygon[i].cross(polygon[(i + 1) % count]);
        }
        (area * 0.5).clamp(0., 1.) as f32
    }
}

#[derive(Clone)]
pub(crate) struct Shape {
    pub contours: Vec<Contour>,
    pub even_odd: bool,
}

impl Shape {
    fn bounds(&self) -> Option<[f64; 4]> {
        let mut points = self.contours.iter().flat_map(|c| &c.points);
        let p = points.next()?;
        Some(points.fold([p.x, p.y, p.x, p.y], |[l, t, r, b], p| {
            [l.min(p.x), t.min(p.y), r.max(p.x), b.max(p.y)]
        }))
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.bounds()
            .zip(other.bounds())
            .is_some_and(|([l, t, r, b], [x, y, z, w])| l < z && x < r && t < w && y < b)
    }
}

pub(crate) fn combine(
    a: &Shape,
    b: &Shape,
    op: Operation,
    remaining: &mut usize,
) -> Result<Shape, String> {
    let edges = a
        .contours
        .iter()
        .chain(&b.contours)
        .map(|c| c.points.len())
        .sum::<usize>();
    let pairs = edges.saturating_mul(edges.saturating_sub(1)) / 2;
    *remaining = remaining
        .checked_sub(pairs)
        .ok_or("Projected material intersection budget exceeded")?;
    let contours = boolean_with_rules(
        &[a.contours.clone(), b.contours.clone()],
        op,
        &[a.even_odd, b.even_odd],
    )?;
    Ok(Shape {
        contours,
        even_odd: true,
    })
}

pub(crate) struct Material {
    pub shape: Shape,
    color: [f32; 4],
}

fn rgb(paint: &Paint) -> Result<[f32; 4], String> {
    if paint.kind != "solid" || paint.blend != "normal" {
        return Err("Projected materials require normal sRGB solid paint".into());
    }
    let [r, g, b, ca] = crate::color::unmanaged_straight(&paint.color)
        .map_err(|_| "Projected materials require normal sRGB solid paint".to_owned())?;
    let a = (paint.opacity as f32) * ca;
    Ok([r * a, g * a, b * a, a])
}

pub(crate) fn has_strokes(node: &Node) -> bool {
    node.strokes
        .iter()
        .any(|s| s.visible && s.paint.visible && s.width > 0. && s.paint.opacity > 0.)
}

pub(crate) fn needs_cells(node: &Node) -> bool {
    node.opacity < 1. || has_strokes(node) || node.fills.iter().any(|p| p.visible && p.opacity < 1.)
}

pub(crate) fn materials(
    node: &Node,
    tolerance: f64,
    project: impl Fn(Point) -> Result<(Point, f64), String>,
    remaining: &mut usize,
) -> Result<(Shape, Vec<Material>), String> {
    let (fill, stroke) = node.paths()?;
    let body = Shape {
        contours: project_contours(&fill, tolerance, &project)?,
        even_odd: node.fill_even_odd(),
    };
    let mut paints = Vec::new();
    if !body.contours.is_empty() {
        for paint in node.fills.iter().filter(|p| p.visible && p.opacity > 0.) {
            paints.push(Material {
                shape: body.clone(),
                color: rgb(paint)?,
            });
        }
    }
    if has_strokes(node) {
        // Expand in the authored plane before applying perspective. Expanding
        // the projected centerline would leave the stroke uniformly wide.
        let density = [
            Point::default(),
            Point::new(node.width, 0.),
            Point::new(0., node.height),
            Point::new(node.width, node.height),
        ]
        .into_iter()
        .try_fold(1_f64, |largest, p| {
            let center = project(p)?.0;
            let x = (project(p + Point::new(0.01, 0.))?.0 - center).length() * 100.;
            let y = (project(p + Point::new(0., 0.01))?.0 - center).length() * 100.;
            Ok::<_, String>(largest.max(x + y))
        })?;
        let local_tolerance = tolerance / density.max(1.);
        let centerline = stroke.flatten(Transform::default(), local_tolerance)?;
        for stroke in node
            .strokes
            .iter()
            .filter(|s| s.visible && s.paint.visible && s.width > 0. && s.paint.opacity > 0.)
        {
            let mut contours = crate::stroke::expand(&centerline, stroke, local_tolerance, 0.)?;
            for contour in &mut contours {
                for p in &mut contour.points {
                    *p = project(*p)?.0;
                }
            }
            let region = Shape {
                contours,
                even_odd: false,
            };
            let region = match stroke.align.as_str() {
                "inside" => combine(&region, &body, Operation::Intersect, remaining)?,
                "outside" => combine(&region, &body, Operation::Subtract, remaining)?,
                _ => region,
            };
            if !region.contours.is_empty() {
                paints.push(Material {
                    shape: region,
                    color: rgb(&stroke.paint)?,
                });
            }
        }
    }
    let mut outline = if let Some(p) = paints.first() {
        p.shape.clone()
    } else {
        Shape {
            contours: Vec::new(),
            even_odd: true,
        }
    };
    if has_strokes(node) {
        for paint in paints.iter().skip(1) {
            outline = combine(&outline, &paint.shape, Operation::Union, remaining)?;
        }
    }
    Ok((outline, paints))
}

pub(crate) struct MaterialPlane<'a> {
    pub paints: &'a [Material],
    pub depth: PlaneDepth,
    pub opacity: f64,
}

#[derive(Clone)]
struct Cell {
    shape: Shape,
    paints: Vec<(usize, usize)>,
}

fn clip_side(
    cell: &Shape,
    depth: PlaneDepth,
    remaining: &mut usize,
) -> Result<Option<(Shape, Shape)>, String> {
    let Some([l, t, r, b]) = cell.bounds() else {
        return Ok(None);
    };
    let corners = [
        Point::new(l, t),
        Point::new(r, t),
        Point::new(r, b),
        Point::new(l, b),
    ];
    let values = corners.map(|p| depth.at(p));
    if values.iter().all(|v| *v <= 1e-12) || values.iter().all(|v| *v >= -1e-12) {
        return Ok(None);
    }
    let mut points = Vec::new();
    for i in 0..4 {
        let j = (i + 1) % 4;
        if values[i] >= 0. {
            points.push(corners[i]);
        }
        if (values[i] >= 0.) != (values[j] >= 0.) {
            points.push(corners[i].lerp(corners[j], values[i] / (values[i] - values[j])));
        }
    }
    let plane = Shape {
        contours: vec![Contour {
            points,
            closed: true,
        }],
        even_odd: true,
    };
    Ok(Some((
        combine(cell, &plane, Operation::Intersect, remaining)?,
        combine(cell, &plane, Operation::Subtract, remaining)?,
    )))
}

pub(crate) fn appearances(
    planes: &[MaterialPlane<'_>],
    to_local: Transform,
    remaining: &mut usize,
) -> Result<Vec<Appearance>, String> {
    let mut cells: Vec<Cell> = Vec::new();
    for (face, plane) in planes.iter().enumerate() {
        for (index, material) in plane.paints.iter().enumerate() {
            let mut remainder = material.shape.clone();
            let mut next = Vec::new();
            for mut cell in cells.drain(..) {
                if !cell.shape.overlaps(&material.shape) {
                    next.push(cell);
                    continue;
                }
                let intersection = combine(
                    &cell.shape,
                    &material.shape,
                    Operation::Intersect,
                    remaining,
                )?;
                if intersection.contours.is_empty() {
                    next.push(cell);
                    continue;
                }
                if !remainder.contours.is_empty() {
                    remainder = combine(&remainder, &cell.shape, Operation::Subtract, remaining)?;
                }
                let mut paints = cell.paints.clone();
                paints.push((face, index));
                cell.shape = combine(&cell.shape, &material.shape, Operation::Subtract, remaining)?;
                if !cell.shape.contours.is_empty() {
                    next.push(cell);
                }
                next.push(Cell {
                    shape: intersection,
                    paints,
                });
            }
            if !remainder.contours.is_empty() {
                next.push(Cell {
                    shape: remainder,
                    paints: vec![(face, index)],
                });
            }
            if next.len() > 128 {
                return Err("Projected material exceeds 128 coverage cells".into());
            }
            cells = next;
        }
    }
    let mut rendered = Vec::new();
    for cell in cells {
        let faces = cell
            .paints
            .iter()
            .map(|&(face, _)| face)
            .fold(Vec::new(), |mut ids, face| {
                if ids.last() != Some(&face) {
                    ids.push(face);
                }
                ids
            });
        let mut partitions = vec![cell.shape];
        for (i, &a) in faces.iter().enumerate() {
            for &b in &faces[..i] {
                let depth = planes[a].depth.difference(planes[b].depth);
                let mut next = Vec::new();
                for shape in partitions.drain(..) {
                    if let Some((first, second)) = clip_side(&shape, depth, remaining)? {
                        next.extend(
                            [first, second]
                                .into_iter()
                                .filter(|s| !s.contours.is_empty()),
                        );
                    } else {
                        next.push(shape);
                    }
                }
                if next.len() + rendered.len() > 128 {
                    return Err("Projected 3D depth exceeds 128 material cells".into());
                }
                partitions = next;
            }
        }
        for shape in partitions {
            // The vertex mean stays in every depth half-plane of the cell,
            // including concave or multi-contour cells.
            let (sum, n) = shape
                .contours
                .iter()
                .flat_map(|c| &c.points)
                .fold((Point::default(), 0u32), |(sum, n), p| (sum + *p, n + 1));
            if n == 0 {
                continue;
            }
            let sample = sum * (1. / f64::from(n));
            let mut ordered = faces.clone();
            ordered.sort_by(|&a, &b| {
                planes[a]
                    .depth
                    .at(sample)
                    .total_cmp(&planes[b].depth.at(sample))
                    .then(a.cmp(&b))
            });
            let pixel = ordered.into_iter().fold([0.; 4], |dst, face| {
                let src = cell
                    .paints
                    .iter()
                    .filter(|&&(slot, _)| slot == face)
                    .fold([0.; 4], |src, &(_, index)| {
                        over(src, planes[face].paints[index].color)
                    });
                over(dst, src.map(|v| v * planes[face].opacity as f32))
            });
            let [r, g, b, a] = straight_rgba8(pixel.map(encode_unorm8));
            if a != 0 {
                rendered.push(Appearance {
                    geometry: outline_geometry(&shape.contours, to_local, shape.even_odd)?,
                    rgb: [r, g, b],
                    alpha: a,
                    color: None,
                });
            }
        }
    }
    Ok(rendered)
}
