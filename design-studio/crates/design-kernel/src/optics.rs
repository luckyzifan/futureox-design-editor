//! Continuous rounded-rectangle glass geometry. The shared field contains
//! displacement and scalar illumination, never sampled or rendered colours.
//! Each backend still reads and composites its own backdrop. Uniform corners
//! keep the single-radius field. Independent corners use the same rounded-box
//! evaluation with the fitted radius of that quadrant. Smoothing and arbitrary
//! paths retain the distance-field path, which follows the authored outline.
use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::{GlassParameters, Node},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GlassShape {
    pub size: [f64; 2],
    /// Uniform corner radius, or the largest fitted corner when `radii` is set.
    /// The interior shortcut uses this value so a mixed shape stays inside
    /// every corner's optical ramp.
    pub radius: f64,
    /// Fitted TL, TR, BR, BL radii. Absent means every corner uses `radius`
    /// and the uniform field stays bit-identical, including its JSON form.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radii: Option<[f64; 4]>,
}
impl GlassShape {
    pub fn from_node(node: &Node) -> Option<Self> {
        if node.network.is_some()
            || node.derived_path.is_some()
            || node.smoothing != 0.
            || node.corner_style.is_some()
            || node
                .corner_styles
                .as_deref()
                .is_some_and(|styles| styles.iter().any(Option::is_some))
        {
            return None;
        }
        let radii = if node.kind == "vector" {
            if node.path_offset != 0. {
                return None;
            }
            node.vector_geometry
                .as_ref()?
                .corner_source
                .as_ref()?
                .rectangle_radii(node.width, node.height)?
        } else if matches!(node.kind.as_str(), "rectangle" | "frame" | "section") {
            node.radii
        } else {
            return None;
        };
        let uniform = radii.iter().all(|r| *r == radii[0]);
        if uniform {
            return Some(Self {
                size: [node.width, node.height],
                radius: radii[0].min(node.width.min(node.height) * 0.5),
                radii: None,
            });
        }
        let fitted = crate::rounded::fitted_radii(node.width, node.height, radii);
        if fitted.iter().any(|r| !r.is_finite()) {
            return None;
        }
        Some(Self {
            size: [node.width, node.height],
            radius: fitted.iter().copied().fold(0., f64::max),
            radii: Some(fitted),
        })
    }
    pub fn validate(self) -> Result<(), String> {
        if self.size.iter().any(|v| !v.is_finite() || *v <= 0.)
            || !self.radius.is_finite()
            || self.radius < 0.
        {
            return Err("Invalid analytic glass shape".into());
        }
        let side = self.size[0].min(self.size[1]);
        if self.radii.is_none() {
            if self.radius > side * 0.5 {
                return Err("Invalid analytic glass shape".into());
            }
            return Ok(());
        }
        let radii = self.radii.unwrap();
        if self.radius > side
            || radii.iter().any(|r| !r.is_finite() || *r < 0. || *r > side)
            || radii.iter().copied().fold(0., f64::max) > self.radius
        {
            return Err("Invalid analytic glass shape".into());
        }
        Ok(())
    }
    /// Exact C¹-continuous signed distance and outward normal for a rounded
    /// rectangle with independent fitted corner radii `[tl, tr, br, bl]`.
    /// Each corner arc owns its true geometric quadrant (rather than the box
    /// midline), preventing seam discontinuities when any `r_i > min(w, h) / 2`.
    fn mixed_rounded(self, point: [f64; 2], radii: [f64; 4], bevel: f64) -> (f64, [f64; 2]) {
        let hw = self.size[0] * 0.5;
        let hh = self.size[1] * 0.5;
        let [x, y] = point;
        let edges = [
            (-hw - x, [-1., 0.]),
            (x - hw, [1., 0.]),
            (-hh - y, [0., -1.]),
            (y - hh, [0., 1.]),
        ];
        let mut best_d = f64::NEG_INFINITY;
        let mut best_n = [0., 0.];
        let mut edge_tie = false;
        let mut in_corner = false;
        for (d, n) in edges {
            if d > best_d {
                best_d = d;
                best_n = n;
                edge_tie = false;
            } else if d == best_d {
                edge_tie = true;
            }
        }
        let corners = [
            (
                radii[0],
                -hw + radii[0],
                -hh + radii[0],
                x < -hw + radii[0] && y < -hh + radii[0],
            ),
            (
                radii[1],
                hw - radii[1],
                -hh + radii[1],
                x > hw - radii[1] && y < -hh + radii[1],
            ),
            (
                radii[2],
                hw - radii[2],
                hh - radii[2],
                x > hw - radii[2] && y > hh - radii[2],
            ),
            (
                radii[3],
                -hw + radii[3],
                hh - radii[3],
                x < -hw + radii[3] && y > hh - radii[3],
            ),
        ];
        for (r, cx, cy, active) in corners {
            if r <= 0. || !active {
                continue;
            }
            let dx = x - cx;
            let dy = y - cy;
            let len = dx.hypot(dy);
            let d = len - r;
            if d > best_d || (d == best_d && !in_corner) {
                best_d = d;
                best_n = if len > 0. {
                    [dx / len, dy / len]
                } else {
                    [0., 0.]
                };
                edge_tie = false;
                in_corner = true;
            }
        }
        if !in_corner && (edge_tie || best_d <= -bevel) {
            best_n = [0., 0.];
        }
        (best_d, best_n)
    }
    fn geometry(self, point: [f64; 2], radius: f64, bevel: f64) -> (f64, [f64; 2]) {
        self.rounded(point, radius, bevel, true)
    }
    fn rounded(
        self,
        point: [f64; 2],
        radius: f64,
        bevel: f64,
        clamp_half: bool,
    ) -> (f64, [f64; 2]) {
        let radius = if clamp_half {
            radius.min(self.size[0].min(self.size[1]) * 0.5)
        } else {
            radius.max(0.)
        };
        let q = std::array::from_fn::<_, 2, _>(|i| point[i].abs() - self.size[i] * 0.5 + radius);
        let outside = q.map(|v| v.max(0.));
        let length = outside[0].hypot(outside[1]);
        let distance = length + q[0].max(q[1]).min(0.) - radius;
        // Straight edges and the circular arc meet continuously. Deep inside
        // the centre rectangle there is no bevel normal to illuminate.
        let normal = if length > 0. {
            std::array::from_fn(|i| outside[i] / length * point[i].signum())
        } else if radius <= bevel && q[0].max(q[1]) > -bevel && q[0] != q[1] {
            if q[0] > q[1] {
                [point[0].signum(), 0.]
            } else {
                [0., point[1].signum()]
            }
        } else {
            [0.; 2]
        };
        (distance, normal)
    }
}

/// A fully coincident foreground backdrop replaces every covered sample.
/// Its read must include the rear lens's ordinary paints and strokes, while
/// excluding the optical effect. Outside this common mask the rear lens
/// contributes no optics. Other stack arrangements need a separate prefix.
pub(crate) fn next_glass_consumer<'a>(
    doc: &'a crate::scene::Document,
    lower: &Node,
    next: Option<&String>,
) -> Option<&'a Node> {
    if lower.effects.is_empty()
        || lower.mask
        || !lower.visible
        || lower.opacity != 1.
        || lower.blend != "normal"
        || !lower.render_children().is_empty()
        || !lower
            .backdrop_effect()
            .is_some_and(|e| e.evaluated_glass().is_some())
        || lower.effects.iter().filter(|e| e.visible).count() != 1
        || crate::interop::sketch_binding(doc, lower, "sketchSourceBlur").is_some()
    {
        return None;
    }
    let upper = doc.nodes.get(next?)?;
    (!upper.mask
        && upper.visible
        && upper.opacity == 1.
        && upper.blend == "normal"
        && upper.render_children().is_empty()
        && upper
            .backdrop_effect()
            .is_some_and(|e| e.kind == "background-blur" || e.evaluated_glass().is_some())
        && crate::interop::sketch_binding(doc, upper, "sketchSourceBlur").is_none()
        && upper.effects.iter().filter(|e| e.visible).count() == 1
        && GlassShape::from_node(lower).is_some()
        && GlassShape::from_node(upper).is_some())
    .then_some(upper)
}

pub(crate) fn same_glass_coverage(lower: &Node, upper: &Node) -> bool {
    lower.same_geometry(upper)
        && lower.transform.0.map(f64::to_bits) == upper.transform.0.map(f64::to_bits)
}

pub(crate) fn unpainted_lens(n: &Node) -> bool {
    !n.fills.iter().any(|p| p.visible && p.opacity > 0.)
        && !n
            .strokes
            .iter()
            .any(|s| s.visible && s.width > 0. && s.paint.visible && s.paint.opacity > 0.)
}

fn ramp(start: f64, end: f64, value: f64) -> f64 {
    if start == end {
        return if value <= end { 0. } else { 1. };
    }
    ((value - start) / (end - start)).clamp(0., 1.)
}
fn smooth(start: f64, end: f64, value: f64) -> f64 {
    let t = ramp(start, end, value);
    t * t * (3. - 2. * t)
}

pub fn sample_offset(sample: Option<usize>) -> Result<[f32; 2], String> {
    match sample {
        None => Ok([0.; 2]),
        Some(index) => crate::fidelity::SAMPLE_OFFSETS
            .get(index)
            .map(|&(x, y)| [(x - 0.5) as f32, (y - 0.5) as f32])
            .ok_or_else(|| "Invalid glass sample index".into()),
    }
}

struct Geometry {
    shape: GlassShape,
    inverse: Transform,
    matrix: Transform,
    light: [f64; 2],
    offset: [f32; 2],
    // Shape/material constants derived once at construction. Every field is a
    // pure function of the validated shape and GlassParameters, so evaluating
    // the same expressions per pixel only recomputes identical binary64 bits.
    depth: f64,
    bevel: f64,
    margin: f64,
    sketch: bool,
    light_start: f64,
    bend_radii: Option<[f64; 4]>,
    bend_radius: f64,
}
#[derive(Serialize)]
pub struct GlassFieldInterior {
    pub interior: Rect,
    pub value: [f32; 4],
}

/// A straight part of an axis-aligned rounded rectangle has the same geometry
/// along the tangent. Keep a representative on each side of zero so the
/// original normal and displacement retain even the sign of zero.
#[derive(Clone, Copy, Default)]
struct AxisFold {
    start: u32,
    split: u32,
    end: u32,
    removed: u32,
}

impl AxisFold {
    fn source(self, index: u32) -> u32 {
        if index <= self.start {
            index
        } else if index == self.start + 1 && self.split < self.end {
            self.split
        } else {
            index + self.removed
        }
    }
}

pub struct GlassFieldProgram {
    geometry: Geometry,
    glass: GlassParameters,
    rect: Rect,
    axes: [AxisFold; 2],
}

impl GlassFieldProgram {
    pub fn new(
        basis: Rect,
        rect: Rect,
        shape: GlassShape,
        matrix: Transform,
        glass: GlassParameters,
        sample: Option<usize>,
    ) -> Result<Option<Self>, String> {
        let geometry = Geometry::new(basis, shape, matrix, &glass, sample)?;
        if rect.checked_intersect(basis) != Some(rect)
            || rect.empty()
            || matrix.0[1] != 0.
            || matrix.0[2] != 0.
            || u64::from(rect.w) * u64::from(rect.h) > 4_194_304
            || rect.w.max(rect.h) > 16_384
            || shape.size.iter().any(|v| *v > 1_048_576.)
        {
            return Ok(None);
        }
        // In this range the other coordinate either takes the exact interior
        // shortcut, or dominates both rounded-box distances by at least one
        // local unit. Its normal, ramps, and light then depend on it alone.
        let margin = shape.radius.max(glass.depth).max(glass.bevel_size())
            + glass.depth
            + glass.bevel_size()
            + 3.;
        let axes = std::array::from_fn(|axis| {
            let size = shape.size[axis];
            let (origin, count) = if axis == 0 {
                (rect.x, rect.w)
            } else {
                (rect.y, rect.h)
            };
            let coordinate = |i: u32| {
                let p = f64::from(origin) + f64::from(i) + 0.5 + f64::from(geometry.offset[axis]);
                let m = geometry.inverse.0;
                (m[axis * 3] * p + m[4 + axis]) - size * 0.5
            };
            let sign = geometry.inverse.0[axis * 3].signum();
            let bound = size * 0.5 - margin;
            if bound <= 0. {
                return AxisFold::default();
            }
            // The signed coordinate is monotone even on mirrored axes.
            let first = |predicate: &dyn Fn(f64) -> bool| {
                let (mut lo, mut hi) = (0, count);
                while lo < hi {
                    let mid = lo + (hi - lo) / 2;
                    if predicate(coordinate(mid) * sign) {
                        hi = mid;
                    } else {
                        lo = mid + 1;
                    }
                }
                lo
            };
            let start = first(&|x| x > -bound);
            let end = first(&|x| x >= bound);
            if end.saturating_sub(start) < 3 {
                return AxisFold::default();
            }
            // A zero centred coordinate uses signum(+0) in the full kernel.
            let middle = if sign > 0. {
                first(&|x| x >= 0.)
            } else {
                first(&|x| x > 0.)
            };
            let split = if middle > start && middle < end {
                middle
            } else {
                end
            };
            let removed = end - start - 1 - u32::from(split < end);
            AxisFold {
                start,
                split,
                end,
                removed,
            }
        });
        let packed = u64::from(rect.w - axes[0].removed) * u64::from(rect.h - axes[1].removed);
        Ok(
            (packed * 2 <= u64::from(rect.w) * u64::from(rect.h)).then_some(Self {
                geometry,
                glass,
                rect,
                axes,
            }),
        )
    }

    pub fn layout(&self) -> Vec<u32> {
        self.axes
            .iter()
            .flat_map(|a| [a.start, a.split, a.end, a.removed])
            .collect()
    }

    pub fn field(&self) -> Result<Vec<f32>, String> {
        let [x, y] = self.axes;
        let packed = Rect::new(0, 0, self.rect.w - x.removed, self.rect.h - y.removed);
        crate::sampling::parameter_grid(packed, |col, row| {
            Ok(self.geometry.at(
                self.rect.x + x.source(col as u32) as i32,
                self.rect.y + y.source(row as u32) as i32,
                &self.glass,
            ))
        })
    }
}

/// Exact constant interior in device coordinates. Only this proved
/// region may omit per-pixel evaluation; the border still uses the original
/// binary64 geometry, sample phase, and inverse validation domain.
pub fn field_interior(
    basis: Rect,
    region: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    software: bool,
) -> Result<Option<GlassFieldInterior>, String> {
    if region.x < basis.x
        || region.y < basis.y
        || i64::from(region.x) + i64::from(region.w) > i64::from(basis.x) + i64::from(basis.w)
        || i64::from(region.y) + i64::from(region.h) > i64::from(basis.y) + i64::from(basis.h)
    {
        return Err("Glass field region exceeds original geometry domain".into());
    }
    let g = Geometry::with_raster(basis, shape, matrix, glass, sample, software)?;
    if region.empty() {
        return Ok(None);
    }
    let margin = shape.radius.max(glass.depth).max(glass.bevel_size())
        + glass.depth
        + glass.bevel_size()
        + 2.;
    if shape.size.iter().any(|v| *v <= margin * 2.) {
        return Ok(None);
    }
    let corners = if matrix.0[1] == 0. && matrix.0[2] == 0. {
        [
            Point::new(margin, margin),
            Point::new(shape.size[0] - margin, shape.size[1] - margin),
        ]
        .map(|p| matrix.point(p))
    } else {
        // Inscribe a device-axis rectangle in the transformed centre. The
        // inverse maps each axis into both local axes. Check its four actual
        // sample centres below before certifying even a single pixel.
        let half = shape.size.map(|s| s * 0.5 - margin);
        let m = matrix.0;
        let center = matrix.point(Point::new(shape.size[0] * 0.5, shape.size[1] * 0.5));
        let x = m[0].abs() * half[0] + m[2].abs() * half[1];
        let y = m[1].abs() * half[0] + m[3].abs() * half[1];
        let inv = g.inverse.0;
        let k = (half[0] / (inv[0].abs() * x + inv[2].abs() * y))
            .min(half[1] / (inv[1].abs() * x + inv[3].abs() * y));
        if !k.is_finite() || k <= 0. {
            return Ok(None);
        }
        [
            Point::new(center.x - k * x, center.y - k * y),
            Point::new(center.x + k * x, center.y + k * y),
        ]
    };
    let interior = Rect::from_points(corners.into_iter())
        .expand(-2)
        .intersect(region);
    if interior.empty() {
        return Ok(None);
    }
    for (x, y) in [
        (interior.x, interior.y),
        (interior.right() - 1, interior.y),
        (interior.x, interior.bottom() - 1),
        (interior.right() - 1, interior.bottom() - 1),
    ] {
        let p = g.inverse.point(Point::new(
            f64::from(x) + 0.5 + f64::from(g.offset[0]),
            f64::from(y) + 0.5 + f64::from(g.offset[1]),
        ));
        let m = margin - 1.;
        if (p.x - shape.size[0] * 0.5).abs() + m >= shape.size[0] * 0.5
            || (p.y - shape.size[1] * 0.5).abs() + m >= shape.size[1] * 0.5
        {
            return Ok(None);
        }
    }
    Ok(Some(GlassFieldInterior {
        interior,
        value: g.at(interior.x, interior.y, glass),
    }))
}
impl Geometry {
    fn new(
        rect: Rect,
        shape: GlassShape,
        matrix: Transform,
        glass: &GlassParameters,
        sample: Option<usize>,
    ) -> Result<Self, String> {
        Self::with_raster(rect, shape, matrix, glass, sample, false)
    }
    fn with_raster(
        rect: Rect,
        shape: GlassShape,
        matrix: Transform,
        glass: &GlassParameters,
        sample: Option<usize>,
        software: bool,
    ) -> Result<Self, String> {
        shape.validate()?;
        let inverse = matrix.inverse_composed(rect)?;
        let authored = (f64::from(glass.light_angle.rem_euclid(360.) as f32) * std::f64::consts::PI
            / 180.) as f32;
        let det = matrix.0[0] * matrix.0[3] - matrix.0[1] * matrix.0[2];
        let light = if det < 0. {
            // Reflections flip orientation; map the world light direction back
            // into local space via `M^{-1}` so `dot(n_local, L_local)` matches
            // `dot(M^{-T} n_local, L_world)` instead of rotating 180°.
            let world_angle = authored + std::f32::consts::FRAC_PI_2;
            let (ws, wc) = if software {
                crate::software_raster::trigonometry::sin_cos(world_angle)
            } else {
                world_angle.sin_cos()
            };
            let (wx, wy) = (f64::from(wc), f64::from(ws));
            let lx = inverse.0[0] * wx + inverse.0[2] * wy;
            let ly = inverse.0[1] * wx + inverse.0[3] * wy;
            let len = lx.hypot(ly);
            if len > 1e-12 {
                [lx / len, ly / len]
            } else {
                [wx, wy]
            }
        } else {
            let rotation = (matrix.0[1] as f32).atan2(matrix.0[0] as f32);
            // Read the hexadecimal binary64 constant, not a shortened decimal:
            // it is standard binary64 pi.
            let angle = authored - rotation + std::f32::consts::FRAC_PI_2;
            let (sin, cos) = if software {
                crate::software_raster::trigonometry::sin_cos(angle)
            } else {
                angle.sin_cos()
            };
            [f64::from(cos), f64::from(sin)]
        };
        let bevel = glass.bevel_size();
        let depth = glass.depth;
        let margin = shape.radius.max(depth).max(bevel) + depth + bevel + 1.;
        let sketch = glass.material.is_some();
        let light_start = 0.35 * (1. - glass.splay.unwrap_or(0.));
        let bend_radii = shape.radii.map(|radii| {
            let min_bend = depth.max(bevel);
            crate::rounded::fitted_radii(
                shape.size[0],
                shape.size[1],
                radii.map(|r| r.max(min_bend)),
            )
        });
        let bend_radius = shape.radius.max(depth).max(bevel);
        Ok(Self {
            shape,
            inverse,
            matrix,
            light,
            offset: sample_offset(sample)?,
            depth,
            bevel,
            margin,
            sketch,
            light_start,
            bend_radii,
            bend_radius,
        })
    }
    fn at(&self, x: i32, y: i32, glass: &GlassParameters) -> [f32; 4] {
        self.at_impl(x, y, glass, true)
    }
    fn at_impl(
        &self,
        x: i32,
        y: i32,
        glass: &GlassParameters,
        interior_shortcut: bool,
    ) -> [f32; 4] {
        let local = self.inverse.point(Point::new(
            f64::from(x) + 0.5 + f64::from(self.offset[0]),
            f64::from(y) + 0.5 + f64::from(self.offset[1]),
        ));
        let centered = [
            local.x - self.shape.size[0] * 0.5,
            local.y - self.shape.size[1] * 0.5,
        ];
        // Strictly inside both rounded-rectangle centre regions and beyond
        // every optical ramp, both normals and all ramps are exactly zero.
        // Preserve the signed-zero matrix arithmetic of the full expression.
        let margin = self.margin;
        if interior_shortcut
            && centered[0].abs() + margin < self.shape.size[0] * 0.5
            && centered[1].abs() + margin < self.shape.size[1] * 0.5
        {
            let m = self.matrix.0;
            let z = -0.0_f64;
            return [
                (m[0] * z + m[2] * z) as f32,
                (m[1] * z + m[3] * z) as f32,
                (glass.light_intensity * 0.) as f32,
                0.,
            ];
        }
        let (distance, normal, bend_normal) = if let Some(radii) = self.shape.radii {
            let bevel = self.bevel;
            let (distance, normal) = self.shape.mixed_rounded(centered, radii, bevel);
            let bend_radii = self.bend_radii.expect("mixed radii bend");
            let (_, bend_normal) = self.shape.mixed_rounded(centered, bend_radii, bevel);
            (distance, normal, bend_normal)
        } else {
            let bevel = self.bevel;
            let (distance, normal) = self.shape.geometry(centered, self.shape.radius, bevel);
            let (_, bend_normal) = self.shape.geometry(centered, self.bend_radius, bevel);
            (distance, normal, bend_normal)
        };
        let depth = self.depth;
        let bevel = self.bevel;
        let sketch = self.sketch;
        let (magnitude, light) = if sketch {
            // Native Sketch custom glass: the refraction band is wider than the
            // authored depth and the deflection peaks at the edge, then decays
            // smoothly. Coefficients are calibrated against Sketch 2026.4.1
            // 1x exports (104x62 rounded lens, depth 4/8/12, refraction
            // 0.25/0.55/1.0). The rim highlight is a one-pixel uniform lift.
            let inside = (-distance - 0.5).max(0.);
            let width = depth * 1.5 + 1.;
            let u = inside / width;
            let magnitude = if u >= 1. {
                0.
            } else {
                glass.refraction
                    * 58.17
                    * (-(2.0815 * u + 5.1511 * u * u - 0.1975 * u * u * u)).exp()
            };
            let light = if distance > -1. {
                glass.light_intensity * (32. / 255.)
            } else {
                0.
            };
            (magnitude, light)
        } else {
            let t = ramp(-depth - bevel, -bevel, distance);
            // t^3.5 expressed without a platform pow implementation.
            let curve = depth * ((t * t * t) * t.sqrt()) * glass.refraction;
            let limit = depth * 0.999;
            let body = curve.clamp(-limit, limit);
            let rim = glass.refraction * 0.2 * limit;
            let transition = ramp(-bevel - 0.0001, -bevel * 0.3, distance);
            let magnitude = body + (rim - body) * transition;
            let dot = |n: [f64; 2]| n[0] * self.light[0] + n[1] * self.light[1];
            let alignment = dot(normal);
            let edge = smooth(-bevel - 0.001, -bevel * 0.2, distance);
            let broad = ramp(-depth, -bevel + 0.0001, distance);
            let light_start = self.light_start;
            let light = glass.light_intensity
                * (edge
                    * (smooth(light_start, 1., -alignment)
                        + 0.6 * smooth(light_start, 1., alignment))
                    + (dot(bend_normal) * broad * broad) * 0.05);
            (magnitude, light)
        };
        let displacement = if sketch {
            // Native Sketch bends rays toward the lens centre; straight edges
            // coincide with the boundary normal, corners stay radial.
            let length = centered[0].hypot(centered[1]);
            if length > 0. && magnitude != 0. {
                [
                    -centered[0] / length * magnitude,
                    -centered[1] / length * magnitude,
                ]
            } else {
                [0.; 2]
            }
        } else {
            bend_normal.map(|v| -v * magnitude)
        };
        let m = self.matrix.0;
        [
            (m[0] * displacement[0] + m[2] * displacement[1]) as f32,
            (m[1] * displacement[0] + m[3] * displacement[1]) as f32,
            light as f32,
            0.,
        ]
    }
}

pub fn field(
    rect: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
) -> Result<Vec<f32>, String> {
    let geometry = Geometry::new(rect, shape, matrix, glass, sample)?;
    crate::sampling::parameter_grid(rect, |x, y| Ok(geometry.at(x, y, glass)))
}

pub fn field_with_raster(
    rect: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    software: bool,
) -> Result<Vec<f32>, String> {
    field_region_with_raster(rect, rect, shape, matrix, glass, sample, software)
}

/// Crop parameter evaluation, retaining the original inverse validation domain
/// and absolute pixel centres. Cropping must not rebase floating-point math.
pub fn field_region_with_raster(
    basis: Rect,
    rect: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    software: bool,
) -> Result<Vec<f32>, String> {
    if rect.x < basis.x
        || rect.y < basis.y
        || i64::from(rect.x) + i64::from(rect.w) > i64::from(basis.x) + i64::from(basis.w)
        || i64::from(rect.y) + i64::from(rect.h) > i64::from(basis.y) + i64::from(basis.h)
    {
        return Err("Glass field region exceeds original geometry domain".into());
    }
    let geometry = Geometry::with_raster(basis, shape, matrix, glass, sample, software)?;
    crate::sampling::parameter_grid(rect, |x, y| Ok(geometry.at(x, y, glass)))
}

fn edge_factors_share_center(offset: [f32; 2], params: [f32; 4], dispersion: f32) -> bool {
    let span = if dispersion < 0.001 { 0. } else { dispersion };
    (0..2).all(|i| {
        let at = |factor: f32| offset[i] + params[i] * factor;
        let center = at(1.);
        at(1. - span).to_bits() == center.to_bits() && at(1. + span).to_bits() == center.to_bits()
    })
}

#[inline]
fn dispersion_phase(tap: usize, captured_sdr: bool) -> f32 {
    if captured_sdr {
        // The last phase is one float above .5, so its measured weight is
        // slightly negative. Clamping it changes the mean.
        (tap as f32).mul_add(1_f32 / 7., -0.5)
    } else {
        tap as f32 * (1_f32 / 7.) - 0.5
    }
}

#[inline]
fn dispersion_factors(phase: f32, dispersion: f32) -> [f32; 3] {
    [
        1. + (phase + 0.5) * dispersion,
        1. + phase * dispersion,
        1. + (phase - 0.5) * dispersion,
    ]
}

#[inline]
fn dispersion_tap(tap: usize, dispersion: f32, captured_sdr: bool) -> (f32, [f32; 3]) {
    let phase = dispersion_phase(tap, captured_sdr);
    (
        1. - (phase * 2.).abs(),
        dispersion_factors(phase, dispersion),
    )
}

// A spectral ray contributes one color channel and alpha. Keep the
// original tap order and the two existing accumulation/normalization rules.
fn disperse(
    tap_parameters: impl Fn(usize) -> (f32, [f32; 3]),
    captured_sdr: bool,
    ray: impl Fn(f32, usize) -> [f32; 2],
) -> Pixel {
    let mut sum = [0_f32; 4];
    let mut weight_sum = 0_f32;
    for tap in 0..8 {
        let (weight, factors) = tap_parameters(tap);
        let [r, ar] = ray(factors[0], 0);
        let [g, ag] = ray(factors[1], 1);
        let [b, ab] = ray(factors[2], 2);
        let value = [r, g, b, ar.max(ag).max(ab)];
        for c in 0..4 {
            sum[c] = if captured_sdr {
                value[c].mul_add(weight, sum[c])
            } else {
                sum[c] + value[c] * weight
            };
        }
        weight_sum += weight;
    }
    Pixel(if captured_sdr {
        let reciprocal = 1_f32 / weight_sum;
        sum.map(|v| v * reciprocal)
    } else {
        sum.map(|v| v / weight_sum)
    })
}

#[inline]
fn illuminate(mut pixel: Pixel, light: f32) -> Pixel {
    let lift = light.clamp(0., 1.);
    let alpha_lift = if lift > 0. && pixel.0[3] < 1. {
        (1. - pixel.0[3]) * lift
    } else {
        0.
    };
    for channel in &mut pixel.0[..3] {
        *channel += light;
    }
    if alpha_lift > 0. {
        pixel.0[3] = (pixel.0[3] + alpha_lift).min(1.);
    }
    pixel
}

fn shade(
    params: [f32; 4],
    dispersion: f32,
    captured_sdr: bool,
    ray: impl Fn(f32) -> Pixel,
) -> Pixel {
    let pixel = if dispersion < 0.001 {
        ray(1.)
    } else {
        disperse(
            |tap| dispersion_tap(tap, dispersion, captured_sdr),
            captured_sdr,
            |factor, channel| {
                let pixel = ray(factor).0;
                [pixel[channel], pixel[3]]
            },
        )
    };
    illuminate(pixel, params[2])
}

#[inline]
fn ray_delta(offset: [f32; 2], params: [f32; 4], factor: f32) -> [f32; 2] {
    std::array::from_fn(|i| offset[i] + params[i] * factor)
}

#[inline]
fn interpolate_spectral_component(p: [f32; 4], u: f32, v: f32) -> f32 {
    if !p.iter().all(|value| value.is_finite()) {
        return f32::NAN;
    }
    // A zero or unit fraction selects one row or column. The same
    // reduction applies when the two rows or columns repeat exactly.
    if v == 0. || (p[0] == p[2] && p[1] == p[3]) {
        crate::sampling::lerp_finite(p[0], p[1], u)
    } else if v == 1. {
        crate::sampling::lerp_finite(p[2], p[3], u)
    } else if u == 0. || (p[0] == p[1] && p[2] == p[3]) {
        crate::sampling::lerp_finite(p[0], p[2], v)
    } else if u == 1. {
        crate::sampling::lerp_finite(p[1], p[3], v)
    } else {
        crate::sampling::bilinear_finite(p, u, v)
    }
}

#[inline]
fn interpolate_spectral_taps(color: [f32; 4], alpha: [f32; 4], u: f32, v: f32) -> [f32; 2] {
    if !(0. ..=1.).contains(&u) || !(0. ..=1.).contains(&v) {
        return [f32::NAN; 2];
    }
    let sampled_color = interpolate_spectral_component(color, u, v);
    // Grayscale coverage plates can give the color channel and alpha the
    // same taps. They then have the same single-round interpolation.
    let sampled_alpha = if color == alpha {
        sampled_color
    } else {
        interpolate_spectral_component(alpha, u, v)
    };
    [sampled_color, sampled_alpha]
}

// Read a fully contained 2x2 footprint using one bounds check. At the
// capture boundary each missing neighbor still contributes transparent black.
#[inline]
fn sample_linear_spectral_ray(
    backdrop: &Surface,
    x: i32,
    y: i32,
    delta: [f32; 2],
    channel: usize,
    opaque: bool,
) -> [f32; 2] {
    let [dx, dy] = delta.map(f32::floor);
    let [u, v] = [delta[0] - dx, delta[1] - dy];
    let [ix, iy] = [x + dx as i32, y + dy as i32];
    let rect = backdrop.rect;
    if let Some(top) = rect.index(ix, iy)
        && ix + 1 < rect.right()
        && iy + 1 < rect.bottom()
    {
        let bottom = top + rect.w as usize;
        if opaque {
            if !(0. ..=1.).contains(&u) || !(0. ..=1.).contains(&v) {
                return [f32::NAN; 2];
            }
            let color = [
                backdrop.pixels[top].0[channel],
                backdrop.pixels[top + 1].0[channel],
                backdrop.pixels[bottom].0[channel],
                backdrop.pixels[bottom + 1].0[channel],
            ];
            return [interpolate_spectral_component(color, u, v), 1.];
        }
        let taps = [
            backdrop.pixels[top],
            backdrop.pixels[top + 1],
            backdrop.pixels[bottom],
            backdrop.pixels[bottom + 1],
        ];
        return interpolate_spectral_taps(taps.map(|p| p.0[channel]), taps.map(|p| p.0[3]), u, v);
    }
    let taps = [
        backdrop.at(ix, iy),
        backdrop.at(ix + 1, iy),
        backdrop.at(ix, iy + 1),
        backdrop.at(ix + 1, iy + 1),
    ];
    interpolate_spectral_taps(taps.map(|p| p.0[channel]), taps.map(|p| p.0[3]), u, v)
}

fn q8_byte(value: f32) -> u8 {
    (value * 255.).round_ties_even() as u8
}

fn sample_q8_channel(
    pixels: [[u8; 4]; 4],
    wx: u32,
    wy: u32,
    channel: usize,
    software: bool,
) -> f32 {
    if software {
        let top = crate::software_raster::lerp_byte(pixels[0][channel], pixels[1][channel], wx);
        let bottom = crate::software_raster::lerp_byte(pixels[2][channel], pixels[3][channel], wx);
        return crate::software_raster::normalize_byte(crate::software_raster::lerp_byte(
            top, bottom, wy,
        ));
    }
    let weights = [
        (256 - wx) * (256 - wy),
        wx * (256 - wy),
        (256 - wx) * wy,
        wx * wy,
    ];
    let numerator: u32 = (0..4)
        .map(|i| u32::from(pixels[i][channel]) * weights[i])
        .sum();
    crate::figma_sampling::normalize_q4((numerator + 2048) >> 12)
}

// Byte-surface counterpart of the linear spectral ray: only the requested
// channel and alpha are filtered, rather than normalizing both discarded
// colour channels. Contained footprints of an opaque backdrop keep alpha 1.
#[inline]
fn sample_q8_spectral_ray(
    backdrop: &Surface,
    x: i32,
    y: i32,
    delta: [f32; 2],
    channel: usize,
    software: bool,
    opaque: bool,
) -> [f32; 2] {
    let ix = x + delta[0].floor() as i32;
    let iy = y + delta[1].floor() as i32;
    let weights = delta.map(|v| crate::figma_sampling::fraction_q8(v - v.floor()));
    let rect = backdrop.rect;
    if let Some(top) = rect.index(ix, iy)
        && ix + 1 < rect.right()
        && iy + 1 < rect.bottom()
    {
        let bottom = top + rect.w as usize;
        let a = q8_byte(backdrop.pixels[top].0[channel]);
        let b = q8_byte(backdrop.pixels[top + 1].0[channel]);
        let c = q8_byte(backdrop.pixels[bottom].0[channel]);
        let d = q8_byte(backdrop.pixels[bottom + 1].0[channel]);
        let pixel = [[a, 0, 0, 0], [b, 0, 0, 0], [c, 0, 0, 0], [d, 0, 0, 0]];
        let sampled = sample_q8_channel(pixel, weights[0], weights[1], 0, software);
        if opaque {
            return [sampled, 1.];
        }
        let a = q8_byte(backdrop.pixels[top].0[3]);
        let b = q8_byte(backdrop.pixels[top + 1].0[3]);
        let c = q8_byte(backdrop.pixels[bottom].0[3]);
        let d = q8_byte(backdrop.pixels[bottom + 1].0[3]);
        let alpha = [[a, 0, 0, 0], [b, 0, 0, 0], [c, 0, 0, 0], [d, 0, 0, 0]];
        let sampled_alpha = sample_q8_channel(alpha, weights[0], weights[1], 0, software);
        return [sampled, sampled_alpha];
    }
    let pixels = [
        backdrop.at(ix, iy),
        backdrop.at(ix + 1, iy),
        backdrop.at(ix, iy + 1),
        backdrop.at(ix + 1, iy + 1),
    ];
    let values = pixels.map(|p| p.0.map(q8_byte));
    [
        sample_q8_channel(values, weights[0], weights[1], channel, software),
        sample_q8_channel(values, weights[0], weights[1], 3, software),
    ]
}

fn encode(pixel: Pixel) -> Pixel {
    Pixel(
        pixel
            .0
            .map(|v| f32::from(crate::figma_sampling::encode_unorm8(v.clamp(0., 1.))) / 255.),
    )
}

fn encode_with_raster(pixel: Pixel, software: bool) -> Pixel {
    if software {
        Pixel(pixel.0.map(|v| {
            crate::software_raster::normalize_byte(crate::software_raster::encode_unorm8(
                v.clamp(0., 1.),
            ))
        }))
    } else {
        encode(pixel)
    }
}

pub fn render(
    backdrop: &Surface,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    linear: bool,
) -> Result<Surface, String> {
    render_with_raster(backdrop, shape, matrix, glass, sample, linear, false)
}

pub fn render_with_raster(
    backdrop: &Surface,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    linear: bool,
    software: bool,
) -> Result<Surface, String> {
    render_region_with_raster(
        backdrop,
        backdrop.rect,
        backdrop.rect,
        shape,
        matrix,
        glass,
        sample,
        linear,
        software,
    )
}

/// Evaluate only requested output, keeping the uncropped geometry domain.
/// `backdrop` may contain only the rays' certified input region.
pub(crate) fn render_region_with_raster(
    backdrop: &Surface,
    basis: Rect,
    output: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
    linear: bool,
    software: bool,
) -> Result<Surface, String> {
    let software = software && !linear;
    let geometry = Geometry::with_raster(basis, shape, matrix, glass, sample, software)?;
    let mut result = backdrop.new_like(output)?;
    let dispersion = glass.chromatic_aberration();
    // A fully opaque backdrop makes every contained bilinear alpha exactly 1;
    // the spectral loop then skips the duplicate alpha interpolation. Boundary
    // footprints still consult the full sampler for transparent-black clears.
    let opaque_backdrop = backdrop.pixels.iter().all(|pixel| pixel.0[3] == 1.);
    // The phases and weights depend on the layer, not the destination pixel.
    let spectral_taps: Option<[(f32, [f32; 3]); 8]> = (dispersion >= 0.001)
        .then(|| std::array::from_fn(|tap| dispersion_tap(tap, dispersion, false)));
    // The certified interior displacement is constant. When every dispersion
    // factor produces that same sample offset, one backdrop read replaces the
    // 24-tap gather and the original weighted sum still runs on that pixel.
    let certified = field_interior(basis, output, shape, matrix, glass, sample, software)?;
    let reuse_interior = certified.as_ref().is_some_and(|field| {
        let params = field.value;
        let span = if dispersion < 0.001 { 0. } else { dispersion };
        (0..2).all(|i| {
            let at = |factor: f32| geometry.offset[i] + params[i] * factor;
            let center = at(1.);
            at(1. - span).to_bits() == center.to_bits()
                && at(1. + span).to_bits() == center.to_bits()
        })
    });
    for y in output.y..output.bottom() {
        for x in output.x..output.right() {
            let inside = reuse_interior
                && certified
                    .as_ref()
                    .is_some_and(|field| field.interior.index(x, y).is_some());
            let params = if inside {
                certified.as_ref().expect("certified interior").value
            } else {
                geometry.at(x, y, glass)
            };
            let ray = |factor: f32| {
                let delta = ray_delta(geometry.offset, params, factor);
                if linear {
                    return if opaque_backdrop {
                        crate::material::sample_linear_opaque(backdrop, x, y, delta)
                    } else {
                        crate::material::sample(backdrop, x, y, delta, true)
                    };
                }
                let ix = x + delta[0].floor() as i32;
                let iy = y + delta[1].floor() as i32;
                let pixels = [
                    backdrop.at(ix, iy),
                    backdrop.at(ix + 1, iy),
                    backdrop.at(ix, iy + 1),
                    backdrop.at(ix + 1, iy + 1),
                ];
                let weights = delta.map(|v| crate::figma_sampling::fraction_q8(v - v.floor()));
                let sampler = if software {
                    crate::software_raster::sample_q8
                } else {
                    crate::figma_sampling::sample_q8
                };
                Pixel(sampler(
                    pixels.map(|p| p.0.map(|v| (v * 255.).round_ties_even() as u8)),
                    weights[0],
                    weights[1],
                ))
            };
            let pixel = if inside {
                let once = ray(1.);
                shade(params, dispersion, false, |_| once)
            } else if edge_factors_share_center(geometry.offset, params, dispersion) {
                // Same certificate as the interior: the extreme dispersion
                // factors land on the center sample's bits, so one backdrop
                // read feeds the original weighted sum. The border geometry
                // is still evaluated per pixel.
                let once = ray(1.);
                shade(params, dispersion, false, |_| once)
            } else if let Some(taps) = &spectral_taps {
                let pixel = disperse(
                    |tap| taps[tap],
                    false,
                    |factor, channel| {
                        let delta = ray_delta(geometry.offset, params, factor);
                        if linear {
                            sample_linear_spectral_ray(
                                backdrop,
                                x,
                                y,
                                delta,
                                channel,
                                opaque_backdrop,
                            )
                        } else {
                            sample_q8_spectral_ray(
                                backdrop,
                                x,
                                y,
                                delta,
                                channel,
                                software,
                                opaque_backdrop,
                            )
                        }
                    },
                );
                illuminate(pixel, params[2])
            } else {
                shade(params, dispersion, false, ray)
            };
            result.pixels[output.index(x, y).expect("glass output")] = if linear {
                pixel
            } else {
                encode_with_raster(pixel, software)
            };
        }
    }
    Ok(result)
}

// Each integer ray origin is monotone in the factor on each axis. If
// both extreme footprints intersect the capture domain, their clipped
// union contains every intermediate footprint and attains all four sides.
// When an endpoint misses the domain, the intermediate intersections are
// required because clipping a diagonal's full bounds can invent pixels.
#[inline]
fn dispersion_input_bounds(factors: &[[f32; 3]; 8], ray_bounds: impl Fn(f32) -> Rect) -> Rect {
    let first = ray_bounds(factors[0][2]);
    let last = ray_bounds(factors[7][0]);
    if !first.empty() && !last.empty() {
        return first.union(last);
    }
    factors
        .iter()
        .flatten()
        .fold(Rect::default(), |bounds, factor| {
            bounds.union(ray_bounds(*factor))
        })
}

/// Exact integer sample coverage, including every dispersion ray and all four
/// bilinear neighbours. Reuse shading's factor sequence, not a halo estimate.
pub(crate) fn input_region(
    basis: Rect,
    output: Rect,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: Option<usize>,
) -> Result<Rect, String> {
    let geometry = Geometry::with_raster(basis, shape, matrix, glass, sample, false)?;
    let mut bounds = Rect::default();
    let dispersion = glass.chromatic_aberration();
    let factors =
        std::array::from_fn(|tap| dispersion_factors(dispersion_phase(tap, false), dispersion));
    for y in output.y..output.bottom() {
        for x in output.x..output.right() {
            let params = geometry.at(x, y, glass);
            let ray_bounds = |factor| {
                let [dx, dy] = ray_delta(geometry.offset, params, factor);
                let ix = x + dx.floor() as i32;
                let iy = y + dy.floor() as i32;
                Rect::new(ix, iy, 2, 2).intersect(basis)
            };
            let pixel_bounds = if dispersion < 0.001 || (params[0] == 0. && params[1] == 0.) {
                ray_bounds(1.)
            } else {
                dispersion_input_bounds(&factors, ray_bounds)
            };
            bounds = bounds.union(pixel_bounds);
        }
    }
    Ok(bounds)
}

#[cfg(test)]
mod spectral_ray_tests {
    use super::*;

    #[test]
    fn clipped_dispersion_bounds_match_all_rays() {
        let basis = Rect::new(-11, -7, 23, 18);
        let mut crossed_domain = false;
        for dispersion in [0.001, 0.058, 0.2] {
            let factors = std::array::from_fn(|tap| {
                dispersion_factors(dispersion_phase(tap, false), dispersion)
            });
            for [dx, dy] in [
                [0., 0.],
                [8.25, -3.5],
                [-15.7, 8.9],
                [29.1, -16.6],
                [-25.2, -36.],
            ] {
                for y in -40..35 {
                    for x in -42..36 {
                        let ray_bounds = |factor| {
                            let [dx, dy] = ray_delta([0.125, -0.375], [dx, dy, 0., 0.], factor);
                            Rect::new(x + dx.floor() as i32, y + dy.floor() as i32, 2, 2)
                                .intersect(basis)
                        };
                        let reference = factors
                            .iter()
                            .flatten()
                            .fold(Rect::default(), |bounds, factor| {
                                bounds.union(ray_bounds(*factor))
                            });
                        if ray_bounds(factors[0][2]).empty()
                            && ray_bounds(factors[7][0]).empty()
                            && !reference.empty()
                        {
                            crossed_domain = true;
                        }
                        assert_eq!(
                            dispersion_input_bounds(&factors, ray_bounds),
                            reference,
                            "({x},{y}) displacement {dx},{dy} dispersion {dispersion}",
                        );
                    }
                }
            }
        }
        assert!(
            crossed_domain,
            "an intermediate ray must be able to enter the capture"
        );
    }

    #[test]
    fn spectral_interpolation_matches_checked_bilinear_bits() {
        let subnormal = f32::from_bits(1);
        let pairs = [
            [0., -0.],
            [1., 1.],
            [0.125, 0.875],
            [-subnormal, 0.],
            [-subnormal, subnormal],
            [f32::MAX, -f32::MAX],
            [1., f32::from_bits(1_f32.to_bits() + 1)],
            [f32::NAN, 0.75],
            [f32::INFINITY, 0.25],
        ];
        let fractions = [0., -0., subnormal, 0.0625, 0.5, 0.875, 1., f32::NAN];
        for [a, b] in pairs {
            for color in [[a, b, a, b], [a, a, b, b], [a, b, b, a]] {
                for alpha in [color, [0., 0.5, 0.75, 1.], [1.; 4]] {
                    for u in fractions {
                        for v in fractions {
                            let expected = [color, alpha]
                                .map(|samples| crate::sampling::bilinear(samples, u, v).to_bits());
                            let actual =
                                interpolate_spectral_taps(color, alpha, u, v).map(f32::to_bits);
                            assert_eq!(actual, expected, "{color:?} {alpha:?} at {u},{v}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn linear_spectral_ray_matches_the_full_color_sampler_bits() {
        let rect = Rect::new(-6, 12, 11, 9);
        let mut backdrop = Surface::new(rect).unwrap();
        for (i, p) in backdrop.pixels.iter_mut().enumerate() {
            p.0 = std::array::from_fn(|c| ((i * 93 + c * 19) % 512) as f32 / 257. - 0.375);
        }
        backdrop.pixels[2] = Pixel([-0., 0., 0.625, 1.]);
        backdrop.pixels[3] = backdrop.pixels[2];
        for y in rect.y - 1..=rect.bottom() {
            for x in rect.x - 1..=rect.right() {
                for delta in [
                    [0., -0.],
                    [0.125, 0.75],
                    [-0.375, 1.],
                    [4.5, -2.25],
                    [f32::NAN, 0.],
                ] {
                    let reference = crate::material::sample(&backdrop, x, y, delta, true).0;
                    for channel in 0..3 {
                        let actual =
                            sample_linear_spectral_ray(&backdrop, x, y, delta, channel, false);
                        assert_eq!(
                            actual.map(f32::to_bits),
                            [reference[channel], reference[3]].map(f32::to_bits)
                        );
                    }
                }
            }
        }
    }
}

/// Colour remains local to each backend. This entry replays the verified
/// rectangle source recipe separately for each export camera and tile.
pub fn render_captured(
    template: &Surface,
    replay: &crate::glass_capture::Replay,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: usize,
    output: Rect,
) -> Result<Surface, String> {
    render_captured_with_raster(
        template, replay, shape, matrix, glass, sample, output, false,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn render_captured_with_raster(
    template: &Surface,
    replay: &crate::glass_capture::Replay,
    shape: GlassShape,
    matrix: Transform,
    glass: &GlassParameters,
    sample: usize,
    output: Rect,
    software: bool,
) -> Result<Surface, String> {
    let geometry =
        Geometry::with_raster(template.rect, shape, matrix, glass, Some(sample), software)?;
    let mut result = template.new_like(template.rect)?;
    // The checked replay recipe is the terminal child of the only plain root
    // frame. There is no later backdrop reader or spatial effect that needs
    // its output halo. Source captures remain complete; only unused output
    // tiles are omitted when the CPU renders a portion of the final frame.
    for (origin, region) in replay.tiles(template.rect.intersect(output)) {
        let plan = replay.tile(origin, sample)?;
        let source = crate::glass_capture::render_with_raster(template, &plan, software)?;
        for y in region.y..region.bottom() {
            for x in region.x..region.right() {
                let params = geometry.at(x, y, glass);
                let ray = |factor: f32| {
                    // Capture already uses this camera's jitter. Only optical
                    // displacement is added here; adding the sample offset a
                    // second time would move the captured background twice.
                    let p = [
                        x as f32 + 0.5 + params[0] * factor,
                        y as f32 + 0.5 + params[1] * factor,
                    ];
                    crate::glass_capture::sample_with_raster(&source, plan.coordinate(p), software)
                };
                let raw = ray(1.);
                let pixel = shade(params, glass.chromatic_aberration(), true, ray);
                let encoded = encode_with_raster(pixel, software);
                if std::env::var_os("DESIGN_GLASS_DEBUG").is_some() {
                    eprintln!(
                        "glass-debug sample={sample} x={x} y={y} params={:08x?} ray={:08x?} shaded={:08x?} byte={:08x?}",
                        params.map(f32::to_bits),
                        raw.0.map(f32::to_bits),
                        pixel.0.map(f32::to_bits),
                        encoded.0.map(f32::to_bits),
                    );
                }
                result.pixels[template.rect.index(x, y).expect("captured glass")] = encoded;
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod spectral_tests {
    use super::{Pixel, shade};

    #[test]
    fn folded_glass_shader_addresses_reproduce_dense_field_words() {
        use super::*;
        let shape = GlassShape {
            size: [135., 89.],
            radius: 8.,
            radii: None,
        };
        let basis = Rect::new(-250, -190, 530, 390);
        let glass: GlassParameters = serde_json::from_value(serde_json::json!({
            "depth":5., "bevelSize":2., "refraction":0.9, "dispersion":1., "lightAngle":11., "lightIntensity":0.8
        })).unwrap();
        for matrix in [
            Transform([1., 0., 0., 1., -32.375, 2.125]),
            Transform([-0.75, 0., 0., 1.5, 84.5, -21.]),
            Transform([1., 0., 0., -1., -3., 68.]),
        ] {
            for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                for region in [Rect::new(-20, -10, 104, 71), Rect::new(6, 8, 37, 29)] {
                    let p =
                        GlassFieldProgram::new(basis, region, shape, matrix, glass.clone(), sample)
                            .unwrap()
                            .unwrap();
                    let field = p.field().unwrap();
                    let [ax, ay] = p.axes;
                    let address = |i: u32, a: AxisFold| {
                        if i < a.start {
                            i
                        } else if i < a.split {
                            a.start
                        } else if i < a.end {
                            a.start + 1
                        } else {
                            i - a.removed
                        }
                    };
                    let dense = field_region_with_raster(
                        basis, region, shape, matrix, &glass, sample, false,
                    )
                    .unwrap();
                    for y in 0..region.h {
                        for x in 0..region.w {
                            let slot = ((region.w - ax.removed) * address(y, ay) + address(x, ax))
                                as usize
                                * 4;
                            let original = (y * region.w + x) as usize * 4;
                            for c in 0..4 {
                                assert_eq!(
                                    field[slot + c].to_bits(),
                                    dense[original + c].to_bits()
                                );
                            }
                        }
                    }
                }
            }
        }
        assert!(
            GlassFieldProgram::new(
                basis,
                basis,
                shape,
                Transform([1., 0.1, 0., 1., 0., 0.]),
                glass,
                None
            )
            .unwrap()
            .is_none()
        );
    }

    #[test]
    fn constant_interior_is_bit_exact_for_every_proved_pixel_and_sample() {
        use super::*;
        let shape = GlassShape {
            size: [120., 96.],
            radius: 7.,
            radii: None,
        };
        let mut glass:GlassParameters=serde_json::from_value(serde_json::json!({"depth":3.,"bevelSize":2.,"refraction":0.5,"dispersion":0.3,"lightAngle":225.,"lightIntensity":0.5})).unwrap();
        let mut proved = 0;
        for sx in [0.6, 1., 1.2, -1.2] {
            for tx in [-20.375, 0.125, 51.75] {
                for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                    let matrix = Transform([sx, 0., 0., 1.2, tx, -13.375]);
                    let basis = Rect::new(-200, -100, 512, 512);
                    let geometry =
                        Geometry::with_raster(basis, shape, matrix, &glass, sample, false).unwrap();
                    let plan = field_interior(basis, basis, shape, matrix, &glass, sample, false)
                        .unwrap()
                        .unwrap();
                    for y in plan.interior.y..plan.interior.bottom() {
                        for x in plan.interior.x..plan.interior.right() {
                            assert_eq!(
                                plan.value.map(f32::to_bits),
                                geometry.at_impl(x, y, &glass, false).map(f32::to_bits)
                            );
                            proved += 1;
                        }
                    }
                }
            }
        }
        assert!(proved > 100000);
        glass.light_intensity = -0.;
        let basis = Rect::new(-100, -100, 300, 300);
        let plan = field_interior(
            basis,
            basis,
            shape,
            Transform::default(),
            &glass,
            None,
            false,
        )
        .unwrap()
        .unwrap();
        assert_eq!(plan.value[2].to_bits(), (-0_f32).to_bits());
        for matrix in [
            Transform([1., 0.1, 0., 1., 0., 0.]),
            Transform([-0.71, 0.71, 0.71, 0.71, 46.25, -17.375]),
        ] {
            for sample in 0..4 {
                let plan = field_interior(basis, basis, shape, matrix, &glass, Some(sample), false)
                    .unwrap()
                    .unwrap();
                let g = Geometry::new(basis, shape, matrix, &glass, Some(sample)).unwrap();
                for y in plan.interior.y..plan.interior.bottom() {
                    for x in plan.interior.x..plan.interior.right() {
                        assert_eq!(
                            plan.value.map(f32::to_bits),
                            g.at_impl(x, y, &glass, false).map(f32::to_bits)
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn optical_interior_shortcut_matches_full_arithmetic_including_zero_signs() {
        use super::*;
        let rect = Rect {
            x: -80,
            y: -70,
            w: 180,
            h: 160,
        };
        let shape = GlassShape {
            size: [140., 120.],
            radius: 8.,
            radii: None,
        };
        let glass: GlassParameters = serde_json::from_value(serde_json::json!({
            "depth":8.,"refraction":0.5,"dispersion":0.3,"lightAngle":225.,"lightIntensity":0.5
        }))
        .unwrap();
        let mut signed = glass.clone();
        signed.light_intensity = -0.;
        let g = Geometry::with_raster(
            rect,
            shape,
            Transform([1., 0., 0., 1., -60.125, -50.375]),
            &signed,
            None,
            false,
        )
        .unwrap();
        assert_eq!(
            g.at_impl(10, 10, &signed, true).map(f32::to_bits),
            g.at_impl(10, 10, &signed, false).map(f32::to_bits)
        );
        for m in [
            Transform([1., 0., 0., 1., -60.125, -50.375]),
            Transform([-1., 0.125, 0.25, -0.95, 70.25, 60.125]),
        ] {
            for software in [false, true] {
                for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                    let g =
                        Geometry::with_raster(rect, shape, m, &glass, sample, software).unwrap();
                    for y in rect.y..rect.y + rect.h as i32 {
                        for x in rect.x..rect.x + rect.w as i32 {
                            assert_eq!(
                                g.at_impl(x, y, &glass, true).map(f32::to_bits),
                                g.at_impl(x, y, &glass, false).map(f32::to_bits)
                            );
                        }
                    }
                }
            }
        }
    }
    #[test]
    fn cropped_fields_preserve_every_bit_of_the_original_sampling_domain() {
        use super::*;
        let basis = Rect {
            x: -37,
            y: 19,
            w: 83,
            h: 71,
        };
        let crop = Rect {
            x: -21,
            y: 28,
            w: 27,
            h: 39,
        };
        let shape = GlassShape {
            size: [58., 47.],
            radius: 6.,
            radii: None,
        };
        let glass: GlassParameters = serde_json::from_value(serde_json::json!({
            "depth":12.,"refraction":1.2,"dispersion":0.3,"lightAngle":37.,"lightIntensity":0.6,
            "bevelSize":4.
        }))
        .unwrap();
        for software in [false, true] {
            for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                let m = Transform([1.2, 0.125, -0.25, 0.95, -30.375, 24.125]);
                let all = field_with_raster(basis, shape, m, &glass, sample, software).unwrap();
                let part =
                    field_region_with_raster(basis, crop, shape, m, &glass, sample, software)
                        .unwrap();
                for y in 0..crop.h as usize {
                    for x in 0..crop.w as usize {
                        for c in 0..4 {
                            let old = (((y + (crop.y - basis.y) as usize) * basis.w as usize)
                                + x
                                + (crop.x - basis.x) as usize)
                                * 4
                                + c;
                            assert_eq!(
                                all[old].to_bits(),
                                part[(y * crop.w as usize + x) * 4 + c].to_bits()
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn captured_spectrum_matches_every_independent_q4_dawn_mean() {
        let oracle: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../testing/fixtures/design/spectral-q4-natural-vectors.json"
        ))
        .unwrap();
        let inputs = oracle["inputBits"].as_array().unwrap();
        let means = oracle["expectedMeanBits"].as_array().unwrap();
        assert_eq!(inputs.len(), 4081);
        assert_eq!(means.len(), inputs.len());
        for (q, (input, expected)) in inputs.iter().zip(means).enumerate() {
            let input = f32::from_bits(input.as_u64().unwrap() as u32);
            assert_eq!(
                input.to_bits(),
                crate::figma_sampling::normalize_q4(q as u32).to_bits()
            );
            let result = shade([0.; 4], 0.2, true, |_| Pixel([input, input, input, 1.]));
            let expected = expected.as_u64().unwrap() as u32;
            assert_eq!(
                result.0.map(f32::to_bits),
                [expected, expected, expected, 1_f32.to_bits()]
            );
        }
    }

    #[test]
    fn issue_2638_liquid_glass_transparent_png_preserves_specular_highlights() {
        // Specular highlight on fully transparent pixel must lift alpha while keeping
        // fully opaque pixels bit-identical.
        let on_transparent = super::illuminate(Pixel([0., 0., 0., 0.]), 0.5);
        assert!(
            on_transparent.0[3] > 0.49 && on_transparent.0[0] > 0.49,
            "transparent pixel specular highlight must lift alpha: {on_transparent:?}"
        );
        let on_opaque = super::illuminate(Pixel([0.2, 0.3, 0.4, 1.0]), 0.5);
        assert_eq!(on_opaque.0[3], 1.0);

        let doc_json = serde_json::json!({
            "schemaVersion": 25,
            "id": "glass-transparent-2638",
            "name": "glass-transparent-2638",
            "pages": [{ "id": "p", "name": "p", "children": ["g"], "background": "#ffffff" }],
            "nodes": {
                "g": {
                    "id": "g",
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 120.0,
                    "radii": [24.0, 24.0, 24.0, 24.0],
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "fills": [{ "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": false }],
                    "effects": [{
                        "kind": "glass",
                        "visible": true,
                        "color": "#ffffff",
                        "radius": 4.0,
                        "glass": {
                            "depth": 20.0,
                            "refraction": 0.8,
                            "dispersion": 0.2,
                            "lightAngle": 45.0,
                            "lightIntensity": 0.9,
                            "bevelSize": 16.0
                        }
                    }]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc_json).unwrap();
        let opts: crate::RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 160,
            "height": 160,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": true,
            "grid": false,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        let png = engine.render_png(&opts).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().into_rgba8();
        let nonzero_alpha_pixels = decoded.pixels().filter(|p| p.0[3] > 0).count();
        assert!(
            nonzero_alpha_pixels > 50,
            "transparent PNG liquid glass must preserve bevel specular highlights, got {nonzero_alpha_pixels} visible pixels"
        );
    }

    #[test]
    fn styled_corners_route_to_contour_optics_mixed_radii_stay_smooth_and_mirrored_light_preserves_direction()
     {
        use super::*;
        // 1. corner_style and corner_styles must bypass analytic rounded-rect GlassShape.
        let styled: Node = serde_json::from_value(serde_json::json!({
            "id": "g1", "kind": "rectangle", "width": 100., "height": 100.,
            "radii": [30., 30., 30., 30.], "cornerStyle": "inside-square"
        }))
        .unwrap();
        assert!(GlassShape::from_node(&styled).is_none());
        let per_corner: Node = serde_json::from_value(serde_json::json!({
            "id": "g2", "kind": "rectangle", "width": 100., "height": 100.,
            "radii": [30., 30., 30., 30.], "cornerStyles": [null, "angled", null, null]
        }))
        .unwrap();
        assert!(GlassShape::from_node(&per_corner).is_none());

        // 2. Mixed radii [60, 0, 0, 0] on 100x60 must have no midline discontinuity at x=49..50.
        let mixed: Node = serde_json::from_value(serde_json::json!({
            "id": "m", "kind": "rectangle", "width": 100., "height": 60.,
            "radii": [60., 0., 0., 0.]
        }))
        .unwrap();
        let shape = GlassShape::from_node(&mixed).expect("mixed rounded shape");
        let glass: GlassParameters = serde_json::from_value(serde_json::json!({
            "depth": 8., "bevelSize": 4., "refraction": 0.5, "dispersion": 0.3,
            "lightAngle": 45., "lightIntensity": 0.8
        }))
        .unwrap();
        let rect = Rect::new(0, 0, 100, 60);
        let g = Geometry::new(rect, shape, Transform::default(), &glass, None).unwrap();
        let left = g.at(49, 8, &glass);
        let right = g.at(50, 8, &glass);
        assert!(
            (left[0] - right[0]).abs() < 0.75
                && (left[1] - right[1]).abs() < 0.75
                && (left[2] - right[2]).abs() < 0.12,
            "midline discontinuity across x=49..50: left={left:?} right={right:?}"
        );

        // 3. Horizontally mirrored glass (scaleX = -1) must keep specular highlight at screen top-right.
        let sq = GlassShape {
            size: [100., 100.],
            radius: 20.,
            radii: None,
        };
        let rect_sq = Rect::new(0, 0, 100, 100);
        let normal_g = Geometry::new(rect_sq, sq, Transform::default(), &glass, None).unwrap();
        let mirrored_g = Geometry::new(
            rect_sq,
            sq,
            Transform([-1., 0., 0., 1., 100., 0.]),
            &glass,
            None,
        )
        .unwrap();
        // Compare screen top-right (93, 6) vs screen bottom-right (93, 93) light channel.
        let normal_tr = normal_g.at(93, 6, &glass)[2];
        let normal_br = normal_g.at(93, 93, &glass)[2];
        let mirror_tr = mirrored_g.at(93, 6, &glass)[2];
        let mirror_br = mirrored_g.at(93, 93, &glass)[2];
        assert!(
            (mirror_tr - normal_tr).abs() < 1e-4 && (mirror_br - normal_br).abs() < 1e-4,
            "mirrored light flipped: normal=(TR:{normal_tr}, BR:{normal_br}) mirror=(TR:{mirror_tr}, BR:{mirror_br})"
        );
    }
}

#[cfg(test)]
mod opaque_spectral_tests {
    use super::*;

    #[test]
    fn single_channel_q8_filter_matches_the_full_vector_sampler_bits() {
        let mut seed = 0x9e3779b1_u32;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        for case in 0..64 {
            let pixels: [[u8; 4]; 4] = std::array::from_fn(|_| {
                let value = next();
                [
                    value as u8,
                    (value >> 8) as u8,
                    (value >> 16) as u8,
                    if case % 3 == 0 {
                        255
                    } else {
                        (value >> 24) as u8
                    },
                ]
            });
            let wx = next() % 257;
            let wy = next() % 257;
            for software in [false, true] {
                let full = if software {
                    crate::software_raster::sample_q8(pixels, wx, wy)
                } else {
                    crate::figma_sampling::sample_q8(pixels, wx, wy)
                };
                for channel in 0..4 {
                    let actual = sample_q8_channel(pixels, wx, wy, channel, software);
                    assert_eq!(
                        actual.to_bits(),
                        full[channel].to_bits(),
                        "case {case} software={software} channel={channel}"
                    );
                }
            }
        }
    }

    #[test]
    fn opaque_linear_spectral_ray_matches_full_alpha_and_colour_sampling_bits() {
        let mut backdrop = Surface::new(Rect::new(-2, 3, 11, 9)).unwrap();
        for (i, p) in backdrop.pixels.iter_mut().enumerate() {
            p.0 = [
                (i * 37 % 251) as f32 / 251.,
                (i * 71 % 239) as f32 / 239.,
                (i * 13 % 257) as f32 / 257.,
                1.,
            ];
        }
        for y in 2..=12 {
            for x in -3..=10 {
                for delta in [
                    [0., 0.],
                    [0.125, 0.75],
                    [-0.375, 1.],
                    [1.5, -2.25],
                    [-3.2, 4.9],
                ] {
                    for channel in 0..3 {
                        let opaques =
                            sample_linear_spectral_ray(&backdrop, x, y, delta, channel, true);
                        let full =
                            sample_linear_spectral_ray(&backdrop, x, y, delta, channel, false);
                        assert_eq!(
                            opaques.map(f32::to_bits),
                            full.map(f32::to_bits),
                            "({x},{y}) delta={delta:?} channel={channel}"
                        );
                    }
                    let opaque = crate::material::sample_linear_opaque(&backdrop, x, y, delta);
                    let full = crate::material::sample(&backdrop, x, y, delta, true);
                    assert_eq!(
                        opaque.0.map(f32::to_bits),
                        full.0.map(f32::to_bits),
                        "material ({x},{y}) delta={delta:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn opaque_q8_spectral_ray_matches_full_alpha_and_colour_sampling_bits() {
        let mut backdrop = Surface::new(Rect::new(-2, 3, 11, 9)).unwrap();
        for (i, p) in backdrop.pixels.iter_mut().enumerate() {
            p.0 = [
                ((i * 37) % 101) as f32 / 100.,
                ((i * 71) % 97) as f32 / 96.,
                ((i * 13) % 89) as f32 / 88.,
                1.,
            ];
        }
        for y in 2..=12 {
            for x in -3..=10 {
                for delta in [
                    [0., 0.],
                    [0.125, 0.75],
                    [-0.375, 1.],
                    [1.5, -2.25],
                    [-3.2, 4.9],
                ] {
                    for software in [false, true] {
                        for channel in 0..3 {
                            let opaque = sample_q8_spectral_ray(
                                &backdrop, x, y, delta, channel, software, true,
                            );
                            let full = sample_q8_spectral_ray(
                                &backdrop, x, y, delta, channel, software, false,
                            );
                            assert_eq!(
                                opaque.map(f32::to_bits),
                                full.map(f32::to_bits),
                                "({x},{y}) delta={delta:?} software={software} channel={channel}"
                            );
                        }
                    }
                }
            }
        }
    }
}
