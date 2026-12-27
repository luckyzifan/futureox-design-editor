//! Freeform 2D Mesh Gradient authoring, validation, analytic CPU patch sampling,
//! and color-managed PNG baking for GPU packets and cross-format exports.

use crate::{
    blend::Pixel,
    color::{ColorOutput, ColorSettings, ColorSpace, ToneMap},
    math::{Point, Rect, Transform},
    scene::{Document, Paint},
};
use base64::{Engine, engine::general_purpose::STANDARD};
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
        if let Some(settings) = settings {
            settings.validate()?;
        }
        let axis = crate::capacity::mesh_axis_limit();
        if !(MIN_MESH_AXIS..=axis).contains(&self.rows)
            || !(MIN_MESH_AXIS..=axis).contains(&self.columns)
            || self.points.len() != self.rows * self.columns
        {
            return Err(format!(
                "Mesh gradient requires 2–{axis} rows/columns and rows*columns points (got {}x{}, {} points)",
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
                let (c00, c10, c01, c11) = (colors[i00], colors[i10], colors[i01], colors[i11]);
                let xs = [p00.x, p10.x, p01.x, p11.x];
                let ys = [p00.y, p10.y, p01.y, p11.y];
                let e = p10 - p00;
                let f = p01 - p00;
                let df_bot = p11 - p01;
                let g = p00 - p10 + p11 - p01;
                let quad_a = -f.cross(g);
                let cross_fe = f.cross(e);
                let quad_a_s = -e.cross(g);
                let cross_ef = e.cross(f);
                let dc_top = std::array::from_fn(|i| c10.0[i] - c00.0[i]);
                let dc_bot = std::array::from_fn(|i| c11.0[i] - c01.0[i]);
                let edge = |a: Point, b: Point| {
                    let d = b - a;
                    (a, d, d.dot(d))
                };
                let edges = [
                    edge(p00, p10),
                    edge(p01, p11),
                    edge(p00, p01),
                    edge(p10, p11),
                ];
                patches.push(Patch {
                    p00,
                    p10,
                    p01,
                    p11,
                    c00,
                    c01,
                    min_x: xs.into_iter().fold(f64::INFINITY, f64::min),
                    max_x: xs.into_iter().fold(f64::NEG_INFINITY, f64::max),
                    min_y: ys.into_iter().fold(f64::INFINITY, f64::min),
                    max_y: ys.into_iter().fold(f64::NEG_INFINITY, f64::max),
                    e,
                    f,
                    df_bot,
                    g,
                    dc_top,
                    dc_bot,
                    edges,
                    quad_a,
                    cross_fe,
                    quad_a_s,
                    cross_ef,
                });
            }
        }
        Ok(patches)
    }

    pub fn resized(
        &self,
        rows: usize,
        columns: usize,
        settings: Option<ColorSettings>,
    ) -> Result<Self, String> {
        if let Some(settings) = settings {
            settings.validate()?;
        }
        self.validate(settings)?;
        let axis = crate::capacity::mesh_axis_limit();
        if !(MIN_MESH_AXIS..=axis).contains(&rows)
            || !(MIN_MESH_AXIS..=axis).contains(&columns)
        {
            return Err(format!("Mesh gradient requires 2–{axis} rows and columns"));
        }
        let patches = self.patches(settings)?;
        // Resampled control points interpolate straight RGB and alpha
        // separately, matching gradient_color.rs. Premultiplied interpolation
        // would erase the authored RGB of transparent vertices to black.
        let straight = self
            .points
            .iter()
            .map(|pt| {
                let [r, g, b, alpha] = match settings {
                    Some(settings) => settings.parse_straight(&pt.color)?,
                    None => crate::color::unmanaged_straight(&pt.color)?,
                };
                Ok([r, g, b, alpha * pt.opacity.clamp(0.0, 1.0) as f32])
            })
            .collect::<Result<Vec<[f32; 4]>, String>>()?;
        // Sampled colours are stored in the document's picker-supported
        // display space (encoded sRGB or Display P3) whenever the converted
        // values remain inside that space. This keeps newly inserted mesh
        // vertices editable; genuinely out-of-range HDR/wide-gamut values keep
        // their exact extended linear sRGB representation instead of clamping.
        let display_target = match settings {
            Some(settings) if settings.document_space == ColorSpace::DisplayP3 => {
                Some((ColorSpace::DisplayP3, "display-p3"))
            }
            Some(_) => Some((ColorSpace::Srgb, "srgb")),
            None => None,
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
                let i00 = patch_row * self.columns + patch_col;
                let i10 = i00 + 1;
                let i01 = i00 + self.columns;
                let i11 = i01 + 1;
                let (c00, c10, c01, c11) =
                    (straight[i00], straight[i10], straight[i01], straight[i11]);
                let hs = smoothstep(s);
                let ht = smoothstep(t);
                let interpolated: [f32; 4] = std::array::from_fn(|i| {
                    let dc_top = c10[i] - c00[i];
                    let dc_bot = c11[i] - c01[i];
                    let top = c00[i] + dc_top * hs;
                    let bot = c01[i] + dc_bot * hs;
                    top + (bot - top) * ht
                });
                let [r, g, b, alpha] = interpolated;
                let (color_space, channels) = match (settings, display_target) {
                    (Some(settings), Some((space, label))) => {
                        let encoded_p3 =
                            settings.uses_encoded_p3() && space == ColorSpace::DisplayP3;
                        let working = [f64::from(r), f64::from(g), f64::from(b)];
                        let converted = if encoded_p3 {
                            working
                        } else {
                            settings.from_working(working, space)
                        };
                        if converted
                            .iter()
                            .all(|value| value.is_finite() && (0. ..=1.).contains(value))
                        {
                            (label, converted.map(|value| value as f32))
                        } else if encoded_p3 {
                            let linear = settings.from_working(working, ColorSpace::LinearSrgb);
                            ("srgb-linear", linear.map(|value| value as f32))
                        } else {
                            ("srgb-linear", [r, g, b])
                        }
                    }
                    _ => ("srgb", [r, g, b]),
                };
                let [r, g, b] = channels;
                points.push(MeshPoint {
                    x: pos.x,
                    y: pos.y,
                    color: format!("color({color_space} {r} {g} {b})"),
                    opacity: f64::from(alpha),
                });
            }
        }
        Ok(Self {
            rows,
            columns,
            points,
        })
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
                        || ov
                            .get("strokes")
                            .and_then(|v| v.as_array())
                            .is_some_and(|strokes| {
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
                || style.value.get("kind").and_then(|v| v.as_str()) == Some("mesh")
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
    c01: Pixel,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
    /// Geometry and color differences are pure functions of the corners;
    /// caching them avoids recomputing the same subtractions per sample.
    e: Point,
    f: Point,
    df_bot: Point,
    g: Point,
    dc_top: [f32; 4],
    dc_bot: [f32; 4],
    edges: [(Point, Point, f64); 4],
    quad_a: f64,
    cross_fe: f64,
    quad_a_s: f64,
    cross_ef: f64,
}

#[inline]
fn smoothstep(t: f64) -> f32 {
    let t = t.clamp(0.0, 1.0);
    (t * t * (3.0 - 2.0 * t)) as f32
}

impl Patch {
    #[inline]
    fn eval_pos(&self, s: f64, t: f64) -> Point {
        let a = self.p00 + self.e * s;
        let b = self.p01 + self.df_bot * s;
        a + (b - a) * t
    }

    #[inline]
    fn eval_color(&self, s: f64, t: f64) -> Pixel {
        let hs = smoothstep(s);
        let ht = smoothstep(t);
        let out = std::array::from_fn(|i| {
            let top = self.c00.0[i] + self.dc_top[i] * hs;
            let bot = self.c01.0[i] + self.dc_bot[i] * hs;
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
        let e = self.e;
        let f = self.f;
        let g = self.g;
        let h = q - self.p00;

        // Solve cross(h - t * f, e + t * g) == 0 => a * t^2 + b * t + c == 0
        let a = self.quad_a;
        let b = h.cross(g) - self.cross_fe;
        let c = h.cross(e);

        let mut candidates = [f64::NAN; 2];
        let mut count = 0usize;
        if a.abs() < 1e-10 {
            if b.abs() > 1e-12 {
                candidates[0] = -c / b;
                count = 1;
            } else {
                // Degenerate row height; try solving along s first:
                let a_s = self.quad_a_s;
                let b_s = h.cross(g) - self.cross_ef;
                let c_s = h.cross(f);
                if a_s.abs() < 1e-10 && b_s.abs() > 1e-12 {
                    let s = -c_s / b_s;
                    let col = f + g * s;
                    let denom = col.dot(col);
                    if denom > 1e-12 {
                        let t = (q - (self.p00 + e * s)).dot(col) / denom;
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
                if root == 0.0 {
                    count = 1;
                } else {
                    candidates[1] = (-b + root) / (2.0 * a);
                    count = 2;
                }
            }
        }

        let mut best: Option<(f64, f64, f64)> = None;
        for &t in &candidates[..count] {
            if !(-1e-3..=1.001).contains(&t) {
                continue;
            }
            let row_vec = e + g * t;
            let denom = row_vec.dot(row_vec);
            let s = if denom > 1e-12 {
                (q - (self.p00 + f * t)).dot(row_vec) / denom
            } else {
                0.5
            };
            if !(-1e-3..=1.001).contains(&s) {
                continue;
            }
            let sc = s.clamp(0.0, 1.0);
            let tc = t.clamp(0.0, 1.0);
            let diff = self.eval_pos(sc, tc) - q;
            let err = diff.dot(diff);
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
            let det = ds.cross(dt);
            if det.abs() > 1e-10 {
                let step_s = r.cross(dt) / det;
                let step_t = ds.cross(r) / det;
                s = (s + step_s).clamp(0.0, 1.0);
                t = (t + step_t).clamp(0.0, 1.0);
            } else {
                break;
            }
        }
        let mut best_s = s;
        let mut best_t = t;
        let d0 = self.eval_pos(s, t) - q;
        let mut best_d2 = d0.dot(d0);

        let check_seg = |(a, ab, denom): (Point, Point, f64),
                         map: fn(f64) -> (f64, f64),
                         best_s: &mut f64,
                         best_t: &mut f64,
                         best_d2: &mut f64| {
            let u = if denom > 1e-12 {
                ((q - a).dot(ab) / denom).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let (cs, ct) = map(u);
            let diff = a + ab * u - q;
            let d2 = diff.dot(diff);
            if d2 < *best_d2 {
                *best_s = cs;
                *best_t = ct;
                *best_d2 = d2;
            }
        };
        check_seg(
            self.edges[0],
            |u| (u, 0.0),
            &mut best_s,
            &mut best_t,
            &mut best_d2,
        );
        check_seg(
            self.edges[1],
            |u| (u, 1.0),
            &mut best_s,
            &mut best_t,
            &mut best_d2,
        );
        check_seg(
            self.edges[2],
            |u| (0.0, u),
            &mut best_s,
            &mut best_t,
            &mut best_d2,
        );
        check_seg(
            self.edges[3],
            |u| (1.0, u),
            &mut best_s,
            &mut best_t,
            &mut best_d2,
        );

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
        validate_paint_mesh(paint, settings)?;
        let mesh = paint
            .mesh
            .as_deref()
            .ok_or_else(|| "Mesh paint requires mesh control points".to_string())?;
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

pub(crate) const EXTENDED_HDR_CHUNK_TYPE: [u8; 4] = *b"foXf";
const EXTENDED_HDR_MAGIC: [u8; 4] = *b"FXF1";
use futureox_design_formats::png_crc32;

pub(crate) fn insert_png_chunk_before_iend(
    png: &[u8],
    chunk_type: [u8; 4],
    data: &[u8],
) -> Result<Vec<u8>, String> {
    if png.len() < 8 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Invalid PNG header".into());
    }
    let mut cursor = 8usize;
    let mut iend_offset = None;
    while cursor + 12 <= png.len() {
        let len = u32::from_be_bytes(png[cursor..cursor + 4].try_into().unwrap()) as usize;
        let kind = &png[cursor + 4..cursor + 8];
        let next = cursor
            .checked_add(12)
            .and_then(|v| v.checked_add(len))
            .ok_or("Corrupt PNG chunk length")?;
        if next > png.len() {
            return Err("Truncated PNG chunk".into());
        }
        if kind == b"IEND" {
            iend_offset = Some(cursor);
            break;
        }
        cursor = next;
    }
    let insert_at = iend_offset.ok_or("PNG missing IEND chunk")?;
    let chunk_len = u32::try_from(data.len()).map_err(|_| "PNG chunk exceeds u32 length")?;
    let mut out = Vec::with_capacity(png.len() + 12 + data.len());
    out.extend_from_slice(&png[..insert_at]);
    out.extend_from_slice(&chunk_len.to_be_bytes());
    out.extend_from_slice(&chunk_type);
    out.extend_from_slice(data);
    out.extend_from_slice(&png_crc32(&chunk_type, data).to_be_bytes());
    out.extend_from_slice(&png[insert_at..]);
    Ok(out)
}

pub(crate) fn encode_extended_hdr_chunk(
    w: u32,
    h: u32,
    pixels: &[Pixel],
    settings: ColorSettings,
) -> Vec<u8> {
    let mut raw = Vec::with_capacity(pixels.len() * 16);
    for p in pixels {
        for c in p.0 {
            raw.extend_from_slice(&c.to_le_bytes());
        }
    }
    let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&raw, 6);
    let mut payload = Vec::with_capacity(13 + compressed.len());
    payload.extend_from_slice(&EXTENDED_HDR_MAGIC);
    payload.push(u8::from(settings.uses_encoded_p3()));
    payload.extend_from_slice(&w.to_be_bytes());
    payload.extend_from_slice(&h.to_be_bytes());
    payload.extend_from_slice(&compressed);
    payload
}

/// Decode our lossless working-space float32 ancillary PNG chunk (`foXf`) for
/// extended-range HDR meshes whose colors exceed PQ's 10,000-nit ceiling or
/// contain negative wide-gamut channels. Returns `Ok(None)` for ordinary PNGs.
pub(crate) fn decode_extended_hdr_png_chunk(
    bytes: &[u8],
    settings: ColorSettings,
    admit: impl FnOnce(u32, u32) -> Result<(), String>,
) -> Result<Option<(crate::blend::Surface, usize)>, String> {
    if bytes.len() < 33 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(None);
    }
    let mut cursor = 8usize;
    let mut ihdr: Option<(u32, u32)> = None;
    let mut found: Option<&[u8]> = None;
    while cursor + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
        let kind = &bytes[cursor + 4..cursor + 8];
        let data_start = cursor + 8;
        let Some(data_end) = data_start.checked_add(len) else {
            return Ok(None);
        };
        let Some(next) = data_end.checked_add(4) else {
            return Ok(None);
        };
        if next > bytes.len() {
            return Ok(None);
        }
        if kind == b"IHDR" && len >= 8 {
            let w = u32::from_be_bytes(bytes[data_start..data_start + 4].try_into().unwrap());
            let h = u32::from_be_bytes(bytes[data_start + 4..data_start + 8].try_into().unwrap());
            ihdr = Some((w, h));
        } else if kind == &EXTENDED_HDR_CHUNK_TYPE {
            let stored_crc = u32::from_be_bytes(bytes[data_end..next].try_into().unwrap());
            if stored_crc != png_crc32(&EXTENDED_HDR_CHUNK_TYPE, &bytes[data_start..data_end]) {
                return Err("Corrupt extended HDR PNG chunk CRC".into());
            }
            found = Some(&bytes[data_start..data_end]);
            break;
        } else if kind == b"IEND" {
            break;
        }
        cursor = next;
    }
    let Some(payload) = found else {
        return Ok(None);
    };
    let Some((ihdr_w, ihdr_h)) = ihdr else {
        return Err("Extended HDR PNG missing IHDR".into());
    };
    if payload.len() < 13 || payload[..4] != EXTENDED_HDR_MAGIC {
        return Err("Invalid extended HDR PNG header".into());
    }
    if payload[4] != u8::from(settings.uses_encoded_p3()) {
        return Err("Extended HDR PNG working space mismatch".into());
    }
    let w = u32::from_be_bytes(payload[5..9].try_into().unwrap());
    let h = u32::from_be_bytes(payload[9..13].try_into().unwrap());
    let max_dim = crate::capacity::fig_image_dimension_limit();
    if w == 0 || h == 0 || w > max_dim || h > max_dim || (w, h) != (ihdr_w, ihdr_h) {
        return Err("Extended HDR PNG dimensions do not match IHDR".into());
    }
    admit(w, h)?;
    let pixel_count = (w as usize)
        .checked_mul(h as usize)
        .ok_or("Extended HDR PNG size overflow")?;
    let expected_bytes = pixel_count
        .checked_mul(16)
        .ok_or("Extended HDR PNG byte size overflow")?;
    let raw =
        miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&payload[13..], expected_bytes)
            .map_err(|_| "Corrupt extended HDR PNG float payload".to_string())?;
    if raw.len() != expected_bytes {
        return Err("Truncated extended HDR PNG float payload".into());
    }
    let mut surface = crate::blend::Surface::new(Rect::new(0, 0, w, h))?;
    for (out, chunk) in surface.pixels.iter_mut().zip(raw.chunks_exact(16)) {
        let r = f32::from_le_bytes(chunk[0..4].try_into().unwrap());
        let g = f32::from_le_bytes(chunk[4..8].try_into().unwrap());
        let b = f32::from_le_bytes(chunk[8..12].try_into().unwrap());
        let a = f32::from_le_bytes(chunk[12..16].try_into().unwrap());
        if ![r, g, b, a].iter().all(|v| v.is_finite())
            || !(0. ..=1.).contains(&a)
            || [r, g, b].iter().any(|v| v.abs() > 65504.)
        {
            return Err("Extended HDR PNG exceeds finite float16 working range".into());
        }
        *out = Pixel([r, g, b, a]);
    }
    Ok(Some((surface, pixel_count)))
}

/// Choose a tagged PNG space that contains the mesh without tone mapping. The
/// interpolator mixes the premultiplied corner colors with nonnegative weights.
/// Returns `Ok(None)` when valid working-space HDR/wide-gamut colors exceed
/// standard PNG/PQ ranges and need the lossless float chunk alongside a PQ PNG.
fn managed_png_output(
    mesh: &MeshGradient,
    settings: ColorSettings,
) -> Result<Option<ColorOutput>, String> {
    let colors = mesh
        .points
        .iter()
        .map(|point| {
            let [r, g, b, _] = settings.parse_straight(&point.color)?;
            Ok([r as f64, g as f64, b as f64])
        })
        .collect::<Result<Vec<_>, String>>()?;
    let spaces = [
        (ColorSpace::Srgb, ColorSpace::LinearSrgb, 1.0),
        (ColorSpace::DisplayP3, ColorSpace::LinearP3, 1.0),
        (
            ColorSpace::Pq,
            ColorSpace::LinearRec2020,
            10_000.0 / settings.reference_white_nits,
        ),
    ];
    for (space, linear, ceiling) in spaces {
        // For encoded-P3 compositing the interpolation takes place in P3.
        if settings.uses_encoded_p3() && space == ColorSpace::Srgb {
            continue;
        }
        let transform = settings.prepare_from_working(linear);
        let tolerance = 1e-6 * ceiling;
        if colors.iter().all(|color| {
            transform
                .apply(*color)
                .into_iter()
                .all(|value| value >= -tolerance && value <= ceiling + tolerance)
        }) {
            return Ok(Some(ColorOutput {
                space,
                tone_map: ToneMap::None,
            }));
        }
    }
    Ok(None)
}

/// Deterministically rasterize a `mesh` paint to a PNG data URI (`paint.opacity`
/// stays separate on the outer paint so blending/opacity semantics match `SamplePaint`).
pub fn rasterize_mesh_png_data_uri(
    paint: &Paint,
    settings: Option<ColorSettings>,
    width: u32,
    height: u32,
) -> Result<String, String> {
    if width == 0 || height == 0 {
        return Err("Mesh gradient raster dimensions must be positive".into());
    }
    validate_paint_mesh(paint, settings)?;
    if paint.kind != "mesh" {
        return Err("Mesh rasterization requires a mesh paint".into());
    }
    let max_dim = crate::capacity::mesh_bake_dimension_limit();
    let mut w = width.clamp(8, max_dim);
    let mut h = height.clamp(8, max_dim);
    loop {
        let sampler = MeshSampler::new(
            paint,
            settings,
            [f64::from(w), f64::from(h)],
            Transform::default(),
            Rect::new(0, 0, w, h),
            None,
        )?;
        let pixels = (0..h)
            .flat_map(|y| (0..w).map(move |x| (x, y)))
            .map(|(x, y)| {
                sampler.sample_uv(Point::new(
                    (f64::from(x) + 0.5) / f64::from(w),
                    (f64::from(y) + 0.5) / f64::from(h),
                ))
            });
        let encoded = if let Some(settings) = settings {
            let mesh = paint.mesh.as_deref().ok_or("Missing mesh points")?;
            let buffer: Vec<Pixel> = pixels.collect();
            if let Some(output) = managed_png_output(mesh, settings)? {
                crate::export::encode_color_png(w, h, &buffer, settings, output)?
            } else {
                let fallback = crate::export::encode_color_png(
                    w,
                    h,
                    &buffer,
                    settings,
                    ColorOutput {
                        space: ColorSpace::Pq,
                        tone_map: ToneMap::Clip,
                    },
                )?;
                let chunk = encode_extended_hdr_chunk(w, h, &buffer, settings);
                insert_png_chunk_before_iend(&fallback, EXTENDED_HDR_CHUNK_TYPE, &chunk)?
            }
        } else {
            let rgba: Vec<u8> = pixels
                .flat_map(|p| {
                    let [r, g, b] = p.rgb();
                    [r, g, b, p.0[3]].map(|c| (c.clamp(0., 1.) * 255.).round() as u8)
                })
                .collect();
            let mut encoded = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut encoded, w, h);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
                writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
            }
            encoded
        };
        let uri = format!("data:image/png;base64,{}", STANDARD.encode(&encoded));
        if uri.len() <= crate::capacity::mesh_data_uri_limit() || (w <= 64 && h <= 64) {
            return Ok(uri);
        }
        w = (w / 2).max(64);
        h = (h / 2).max(64);
    }
}

#[cfg(test)]
mod tests;
