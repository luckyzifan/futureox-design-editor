//! Freeform 2D Mesh Gradient authoring, validation, analytic CPU patch sampling,
//! and color-managed PNG baking for GPU packets and cross-format exports.

use crate::{
    blend::Pixel,
    color::{ColorOutput, ColorSettings, ColorSpace, ToneMap},
    math::{Point, Rect, Transform},
    scene::{Document, Paint},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};

pub const MIN_MESH_AXIS: usize = 2;
pub const MAX_MESH_AXIS: usize = 8;

fn one() -> f64 {
    1.0
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshPoint {
    pub x: f64,
    pub y: f64,
    pub color: String,
    #[serde(default = "one")]
    pub opacity: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeshGradient {
    pub rows: usize,
    pub columns: usize,
    pub points: Vec<MeshPoint>,
}

impl MeshGradient {
    pub fn validate(&self, settings: Option<ColorSettings>) -> Result<(), String> {
        if !(MIN_MESH_AXIS..=MAX_MESH_AXIS).contains(&self.rows)
            || !(MIN_MESH_AXIS..=MAX_MESH_AXIS).contains(&self.columns)
            || self.points.len() != self.rows * self.columns
        {
            return Err(format!(
                "Mesh gradient requires 2–8 rows/columns and rows*columns points (got {}x{}, {} points)",
                self.rows,
                self.columns,
                self.points.len()
            ));
        }
        for pt in &self.points {
            if !pt.x.is_finite()
                || !(-2.0..=3.0).contains(&pt.x)
                || !pt.y.is_finite()
                || !(-2.0..=3.0).contains(&pt.y)
                || !pt.opacity.is_finite()
                || !(0.0..=1.0).contains(&pt.opacity)
            {
                return Err("Invalid mesh gradient point coordinates or opacity".into());
            }
            crate::color::pixel(settings, &pt.color, 1.)?;
        }
        Ok(())
    }
}

impl MeshGradient {
    // Grid dimensions and point payloads have been checked by validate().
    fn patches(&self, settings: Option<ColorSettings>) -> Result<Vec<Patch>, String> {
        let mut colors = Vec::with_capacity(self.points.len());
        for pt in &self.points {
            colors.push(crate::color::pixel(
                settings,
                &pt.color,
                pt.opacity.clamp(0.0, 1.0) as f32,
            )?);
        }
        let cols = self.columns;
        let mut patches = Vec::with_capacity((self.rows - 1) * (self.columns - 1));
        for r in 0..(self.rows - 1) {
            for c in 0..(self.columns - 1) {
                let i00 = r * cols + c;
                let i10 = r * cols + c + 1;
                let i01 = (r + 1) * cols + c;
                let i11 = (r + 1) * cols + c + 1;
                let p00 = Point::new(self.points[i00].x, self.points[i00].y);
                let p10 = Point::new(self.points[i10].x, self.points[i10].y);
                let p01 = Point::new(self.points[i01].x, self.points[i01].y);
                let p11 = Point::new(self.points[i11].x, self.points[i11].y);
                let xs = [p00.x, p10.x, p01.x, p11.x];
                let ys = [p00.y, p10.y, p01.y, p11.y];
                patches.push(Patch {
                    p00,
                    p10,
                    p01,
                    p11,
                    c00: colors[i00],
                    c10: colors[i10],
                    c01: colors[i01],
                    c11: colors[i11],
                    min_x: xs.into_iter().fold(f64::INFINITY, f64::min),
                    max_x: xs.into_iter().fold(f64::NEG_INFINITY, f64::max),
                    min_y: ys.into_iter().fold(f64::INFINITY, f64::min),
                    max_y: ys.into_iter().fold(f64::NEG_INFINITY, f64::max),
                });
            }
        }
        Ok(patches)
    }

    pub fn resized(&self, rows: usize, columns: usize, settings: Option<ColorSettings>) -> Result<Self, String> {
        if let Some(settings) = settings {
            settings.validate()?;
        }
        self.validate(settings)?;
        if !(MIN_MESH_AXIS..=MAX_MESH_AXIS).contains(&rows) || !(MIN_MESH_AXIS..=MAX_MESH_AXIS).contains(&columns) {
            return Err("Mesh gradient requires 2–8 rows and columns".into());
        }
        let patches = self.patches(settings)?;
        let color_space = match settings {
            Some(settings) if settings.uses_encoded_p3() => "display-p3",
            Some(_) => "srgb-linear",
            None => "srgb",
        };
        let mut points = Vec::with_capacity(rows * columns);
        for row in 0..rows {
            for col in 0..columns {
                let row_num = row * (self.rows - 1);
                let col_num = col * (self.columns - 1);
                let old_row = row_num / (rows - 1);
                let old_col = col_num / (columns - 1);
                if row_num % (rows - 1) == 0 && col_num % (columns - 1) == 0 {
                    points.push(self.points[old_row * self.columns + old_col].clone());
                    continue;
                }
                let patch_row = old_row.min(self.rows - 2);
                let patch_col = old_col.min(self.columns - 2);
                let patch = &patches[patch_row * (self.columns - 1) + patch_col];
                let s = col_num as f64 / (columns - 1) as f64 - patch_col as f64;
                let t = row_num as f64 / (rows - 1) as f64 - patch_row as f64;
                let pos = patch.eval_pos(s, t);
                let pixel = patch.eval_color(s, t);
                let [r, g, b] = pixel.rgb();
                points.push(MeshPoint {
                    x: pos.x, y: pos.y,
                    color: format!("color({color_space} {r} {g} {b})"),
                    opacity: f64::from(pixel.0[3]),
                });
            }
        }
        Ok(Self { rows, columns, points })
    }
}

pub fn validate_paint_mesh(paint: &Paint, settings: Option<ColorSettings>) -> Result<(), String> {
    if paint.kind == "mesh" {
        let Some(mesh) = paint.mesh.as_deref() else {
            return Err("Mesh paint requires mesh control points".into());
        };
        mesh.validate(settings)
    } else if paint.mesh.is_some() {
        Err("Mesh control points are only valid on mesh paints".into())
    } else {
        Ok(())
    }
}

fn json_paint_array_has_mesh(value: &serde_json::Value) -> bool {
    value.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            item.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                || item.get("mesh").is_some_and(|v| !v.is_null())
        })
    })
}

pub fn requires_schema38(doc: &Document) -> bool {
    let paint_is_mesh = |p: &Paint| p.kind == "mesh" || p.mesh.is_some();
    if doc.nodes.values().any(|n| {
        n.fills.iter().any(paint_is_mesh)
            || n.strokes.iter().any(|s| paint_is_mesh(&s.paint))
            || n.instance.as_ref().is_some_and(|inst| {
                inst.overrides.values().any(|ov| {
                    ov.get("fills").is_some_and(json_paint_array_has_mesh)
                        || ov.get("strokes").and_then(|v| v.as_array()).is_some_and(|strokes| {
                            strokes.iter().any(|s| {
                                s.get("paint").is_some_and(|p| {
                                    p.get("kind").and_then(|v| v.as_str()) == Some("mesh")
                                        || p.get("mesh").is_some_and(|v| !v.is_null())
                                })
                            })
                        })
                })
            })
    }) {
        return true;
    }
    if doc.design_system.as_ref().is_some_and(|ds| {
        ds.styles.values().any(|style| {
            style.strokes.iter().any(|s| paint_is_mesh(&s.paint))
                || json_paint_array_has_mesh(&style.value)
                || style
                    .value
                    .get("kind")
                    .and_then(|v| v.as_str())
                    == Some("mesh")
                || style.value.get("mesh").is_some_and(|v| !v.is_null())
        })
    }) {
        return true;
    }
    doc.animations
        .iter()
        .flat_map(|c| &c.tracks)
        .flat_map(|t| &t.keyframes)
        .any(|kf| {
            kf.value.fills.iter().any(paint_is_mesh)
                || kf.value.strokes.iter().any(|s| paint_is_mesh(&s.paint))
        })
}

#[derive(Clone)]
struct Patch {
    p00: Point,
    p10: Point,
    p01: Point,
    p11: Point,
    c00: Pixel,
    c10: Pixel,
    c01: Pixel,
    c11: Pixel,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
}

#[inline]
fn cross(a: Point, b: Point) -> f64 {
    a.x * b.y - a.y * b.x
}

#[inline]
fn dot(a: Point, b: Point) -> f64 {
    a.x * b.x + a.y * b.y
}

#[inline]
fn smoothstep(t: f64) -> f32 {
    let t = t.clamp(0.0, 1.0);
    (t * t * (3.0 - 2.0 * t)) as f32
}

impl Patch {
    #[inline]
    fn eval_pos(&self, s: f64, t: f64) -> Point {
        let a = self.p00.lerp(self.p10, s);
        let b = self.p01.lerp(self.p11, s);
        a.lerp(b, t)
    }

    #[inline]
    fn eval_color(&self, s: f64, t: f64) -> Pixel {
        let hs = smoothstep(s);
        let ht = smoothstep(t);
        let out = std::array::from_fn(|i| {
            let top = self.c00.0[i] + (self.c10.0[i] - self.c00.0[i]) * hs;
            let bot = self.c01.0[i] + (self.c11.0[i] - self.c01.0[i]) * hs;
            top + (bot - top) * ht
        });
        Pixel(out)
    }

    /// Exact analytic 2D inverse bilinear solver for `Q(s, t) == q` on `[0, 1]^2`.
    fn invert_inside(&self, q: Point) -> Option<(f64, f64)> {
        const EPS: f64 = 1e-4;
        if q.x < self.min_x - EPS
            || q.x > self.max_x + EPS
            || q.y < self.min_y - EPS
            || q.y > self.max_y + EPS
        {
            return None;
        }
        let e = self.p10 - self.p00;
        let f = self.p01 - self.p00;
        let g = self.p00 - self.p10 + self.p11 - self.p01;
        let h = q - self.p00;

        // Solve cross(h - t * f, e + t * g) == 0 => a * t^2 + b * t + c == 0
        let a = -cross(f, g);
        let b = cross(h, g) - cross(f, e);
        let c = cross(h, e);

        let mut candidates = [f64::NAN; 2];
        let mut count = 0usize;
        if a.abs() < 1e-10 {
            if b.abs() > 1e-12 {
                candidates[0] = -c / b;
                count = 1;
            } else {
                // Degenerate row height; try solving along s first:
                let a_s = -cross(e, g);
                let b_s = cross(h, g) - cross(e, f);
                let c_s = cross(h, f);
                if a_s.abs() < 1e-10 && b_s.abs() > 1e-12 {
                    let s = -c_s / b_s;
                    let col = f + g * s;
                    let denom = dot(col, col);
                    if denom > 1e-12 {
                        let t = dot(q - (self.p00 + e * s), col) / denom;
                        if (-EPS..=1.0 + EPS).contains(&s) && (-EPS..=1.0 + EPS).contains(&t) {
                            return Some((s.clamp(0.0, 1.0), t.clamp(0.0, 1.0)));
                        }
                    }
                }
            }
        } else {
            let disc = b * b - 4.0 * a * c;
            if disc >= -1e-10 {
                let root = disc.max(0.0).sqrt();
                candidates[0] = (-b - root) / (2.0 * a);
                candidates[1] = (-b + root) / (2.0 * a);
                count = 2;
            }
        }

        let mut best: Option<(f64, f64, f64)> = None;
        for &t in &candidates[..count] {
            if !(-1e-3..=1.001).contains(&t) {
                continue;
            }
            let row_vec = e + g * t;
            let denom = dot(row_vec, row_vec);
            let s = if denom > 1e-12 {
                dot(q - (self.p00 + f * t), row_vec) / denom
            } else {
                0.5
            };
            if !(-1e-3..=1.001).contains(&s) {
                continue;
            }
            let sc = s.clamp(0.0, 1.0);
            let tc = t.clamp(0.0, 1.0);
            let err = dot(self.eval_pos(sc, tc) - q, self.eval_pos(sc, tc) - q);
            if err <= 1e-6 && best.is_none_or(|b| err < b.2) {
                best = Some((sc, tc, err));
            }
        }
        best.map(|(s, t, _)| (s, t))
    }

    /// Projected Gauss-Newton + boundary segment projection for points outside
    /// a warped mesh perimeter, ensuring continuous edge clamping with zero cracks.
    fn project_clamped(&self, q: Point) -> (f64, f64, f64) {
        let mut s = 0.5_f64;
        let mut t = 0.5_f64;
        for _ in 0..4 {
            let pos = self.eval_pos(s, t);
            let r = q - pos;
            let ds = self.p00.lerp(self.p01, t) * -1.0 + self.p10.lerp(self.p11, t);
            let dt = self.p00.lerp(self.p10, s) * -1.0 + self.p01.lerp(self.p11, s);
            let det = cross(ds, dt);
            if det.abs() > 1e-10 {
                let step_s = cross(r, dt) / det;
                let step_t = cross(ds, r) / det;
                s = (s + step_s).clamp(0.0, 1.0);
                t = (t + step_t).clamp(0.0, 1.0);
            } else {
                break;
            }
        }
        let mut best_s = s;
        let mut best_t = t;
        let d0 = self.eval_pos(s, t) - q;
        let mut best_d2 = dot(d0, d0);

        let check_seg = |a: Point,
                         b: Point,
                         map: fn(f64) -> (f64, f64),
                         best_s: &mut f64,
                         best_t: &mut f64,
                         best_d2: &mut f64| {
            let ab = b - a;
            let denom = dot(ab, ab);
            let u = if denom > 1e-12 {
                (dot(q - a, ab) / denom).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let (cs, ct) = map(u);
            let diff = a.lerp(b, u) - q;
            let d2 = dot(diff, diff);
            if d2 < *best_d2 {
                *best_s = cs;
                *best_t = ct;
                *best_d2 = d2;
            }
        };
        check_seg(self.p00, self.p10, |u| (u, 0.0), &mut best_s, &mut best_t, &mut best_d2);
        check_seg(self.p01, self.p11, |u| (u, 1.0), &mut best_s, &mut best_t, &mut best_d2);
        check_seg(self.p00, self.p01, |u| (0.0, u), &mut best_s, &mut best_t, &mut best_d2);
        check_seg(self.p10, self.p11, |u| (1.0, u), &mut best_s, &mut best_t, &mut best_d2);

        (best_s, best_t, best_d2)
    }
}

#[derive(Clone)]
pub(crate) struct MeshSampler {
    inverse: Transform,
    projection: Option<crate::spatial::PaintProjection>,
    paint_inverse: Option<Transform>,
    w: f64,
    h: f64,
    patches: Vec<Patch>,
    fallback: Pixel,
}

impl MeshSampler {
    pub(crate) fn new(
        paint: &Paint,
        settings: Option<ColorSettings>,
        size: [f64; 2],
        matrix: Transform,
        bounds: Rect,
        projection: Option<crate::spatial::PaintProjection>,
    ) -> Result<Self, String> {
        let mesh = paint
            .mesh
            .as_deref()
            .ok_or_else(|| "Mesh paint requires mesh control points".to_string())?;
        mesh.validate(settings)?;
        let inverse = matrix.inverse_composed(bounds)?;
        let paint_inverse = paint.transform.map(|m| m.inverse()).transpose()?;
        let patches = mesh.patches(settings)?;
        let fallback = patches[0].c00;
        Ok(Self {
            inverse,
            projection,
            paint_inverse,
            w: size[0].max(1e-9),
            h: size[1].max(1e-9),
            patches,
            fallback,
        })
    }

    #[inline]
    pub(crate) fn sample_uv(&self, uv: Point) -> Pixel {
        if !uv.finite() || self.patches.is_empty() {
            return self.fallback;
        }
        let q = self.paint_inverse.map_or(uv, |m| m.point(uv));
        if !q.finite() {
            return self.fallback;
        }
        // Iterate patches in reverse so later patches win exact overlaps deterministically.
        for patch in self.patches.iter().rev() {
            if let Some((s, t)) = patch.invert_inside(q) {
                return patch.eval_color(s, t);
            }
        }
        let mut best: Option<(usize, f64, f64, f64)> = None;
        for (idx, patch) in self.patches.iter().enumerate() {
            let (s, t, d2) = patch.project_clamped(q);
            if best.is_none_or(|b| d2 < b.3) {
                best = Some((idx, s, t, d2));
            }
        }
        match best {
            Some((idx, s, t, _)) => self.patches[idx].eval_color(s, t),
            None => self.fallback,
        }
    }

    #[inline]
    pub(crate) fn at_device(&self, device: Point) -> Pixel {
        let point = self.inverse.point(device);
        let local = self
            .projection
            .map_or(point, |projection| projection.point(point));
        if !local.finite() {
            return self.fallback;
        }
        self.sample_uv(Point::new(local.x / self.w, local.y / self.h))
    }
}

/// Choose a tagged PNG space that contains the mesh without tone mapping. The
/// interpolator mixes the premultiplied corner colors with nonnegative weights.
fn managed_png_output(mesh: &MeshGradient, settings: ColorSettings) -> Result<ColorOutput, String> {
    let colors = mesh.points.iter().map(|point| {
        let [r, g, b, _] = settings.parse_straight(&point.color)?;
        Ok([r as f64, g as f64, b as f64])
    }).collect::<Result<Vec<_>, String>>()?;
    let spaces = [
        (ColorSpace::Srgb, ColorSpace::LinearSrgb, 1.0),
        (ColorSpace::DisplayP3, ColorSpace::LinearP3, 1.0),
        (ColorSpace::Pq, ColorSpace::LinearRec2020, 10_000.0 / settings.reference_white_nits),
    ];
    for (space, linear, ceiling) in spaces {
        // For encoded-P3 compositing the interpolation takes place in P3.
        if settings.uses_encoded_p3() && space == ColorSpace::Srgb {
            continue;
        }
        let transform = settings.prepare_from_working(linear);
        let tolerance = 1e-6 * ceiling;
        if colors.iter().all(|color| transform.apply(*color).into_iter()
            .all(|value| value >= -tolerance && value <= ceiling + tolerance)) {
            return Ok(ColorOutput { space, tone_map: ToneMap::None });
        }
    }
    Err("Mesh color exceeds the representable PNG gamut or HDR signal range".into())
}

/// Deterministically rasterize a `mesh` paint to a PNG data URI (`paint.opacity`
/// stays separate on the outer paint so blending/opacity semantics match `SamplePaint`).
pub fn rasterize_mesh_png_data_uri(
    paint: &Paint,
    settings: Option<ColorSettings>,
    width: u32,
    height: u32,
) -> Result<String, String> {
    let w = width.clamp(8, 512);
    let h = height.clamp(8, 512);
    let sampler = MeshSampler::new(
        paint,
        settings,
        [f64::from(w), f64::from(h)],
        Transform::default(),
        Rect::new(0, 0, w, h),
        None,
    )?;
    let pixels = (0..h).flat_map(|y| (0..w).map(move |x| (x, y))).map(|(x, y)| {
        sampler.sample_uv(Point::new((f64::from(x) + 0.5) / f64::from(w), (f64::from(y) + 0.5) / f64::from(h)))
    });
    if let Some(settings) = settings {
        let output = managed_png_output(paint.mesh.as_deref().ok_or("Missing mesh points")?, settings)?;
        let encoded = crate::export::encode_color_png(w, h, &pixels.collect::<Vec<_>>(), settings, output)?;
        return Ok(format!("data:image/png;base64,{}", STANDARD.encode(encoded)));
    }
    let rgba: Vec<u8> = pixels.flat_map(|p| {
        let [r, g, b] = p.rgb();
        [r, g, b, p.0[3]].map(|c| (c.clamp(0., 1.) * 255.).round() as u8)
    }).collect();
    let mut encoded = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut encoded, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(&encoded)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_mesh_paint() -> Paint {
        Paint {
            transform: None,
            id: "m1".into(),
            kind: "mesh".into(),
            color: "#ff0000".into(),
            opacity: 1.0,
            visible: true,
            angle: 0.0,
            stops: Vec::new(),
            image: None,
            video: None,
            video_settings: None,
            fit: "cover".into(),
            blend: "normal".into(),
            adjust: None,
            tile: None,
            color_interpolation: None,
            mesh: Some(Box::new(MeshGradient {
                rows: 2,
                columns: 2,
                points: vec![
                    MeshPoint { x: 0.0, y: 0.0, color: "#ff0000".into(), opacity: 1.0 },
                    MeshPoint { x: 1.0, y: 0.0, color: "#00ff00".into(), opacity: 1.0 },
                    MeshPoint { x: 0.0, y: 1.0, color: "#0000ff".into(), opacity: 1.0 },
                    MeshPoint { x: 1.0, y: 1.0, color: "#ffff00".into(), opacity: 1.0 },
                ],
            })),
        }
    }

    #[test]
    fn mesh_sampler_matches_corners_and_warped_interior() {
        let mut p = sample_mesh_paint();
        // Warp top-right corner inward to (0.7, 0.2)
        p.mesh.as_mut().unwrap().points[1].x = 0.7;
        p.mesh.as_mut().unwrap().points[1].y = 0.2;
        let sampler = MeshSampler::new(
            &p,
            None,
            [100.0, 100.0],
            Transform::default(),
            Rect::new(0, 0, 100, 100),
            None,
        )
        .unwrap();
        let tl = sampler.sample_uv(Point::new(0.0, 0.0));
        assert!((tl.0[0] - 1.0).abs() < 1e-4 && tl.0[1].abs() < 1e-4);
        let tr = sampler.sample_uv(Point::new(0.7, 0.2));
        assert!(tr.0[0].abs() < 1e-4 && (tr.0[1] - 1.0).abs() < 1e-4);
        let uri = rasterize_mesh_png_data_uri(&p, None, 64, 64).unwrap();
        assert!(uri.starts_with("data:image/png;base64,"));
    }
}
