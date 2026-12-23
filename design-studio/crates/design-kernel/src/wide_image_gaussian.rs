#![cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
//! A wide three-box Gaussian on a fully covered, separable image. The
//! device lattice stays intact: only the two axes of the bilinear source
//! basis are convolved instead of allocating the Cartesian source surface.
use crate::{
    math::{Point, Rect, Transform},
    path::Command,
    scene::{Document, Node, Paint},
};
use serde::{Deserialize, Serialize};

// Each GPU output stripe and each source-texel batch have their own
// allocation. The footprint and the radius do not size either allocation.
const MAX_OUTPUT_PIXELS: usize = 524_288;
const SOURCE_TEXEL_BATCH: usize = 96;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub output: Rect,
    pub radii: [u32; 3],
}

fn simple_paint(paint: &Paint) -> bool {
    paint.visible
        && paint.kind == "image"
        && paint.opacity == 1.
        && paint.blend == "normal"
        && matches!(paint.fit.as_str(), "cover" | "stretch")
        && paint.transform.is_none()
        && paint.adjust.is_none()
        && !paint.tile.as_ref().is_some_and(|tile| tile.is_active())
}

fn rectangle(n: &Node) -> bool {
    let Ok((path, _)) = n.paths() else {
        return false;
    };
    let mut corners = Vec::with_capacity(4);
    let mut closed = false;
    for command in path.commands {
        match command {
            Command::Move(p) if corners.is_empty() && !closed => corners.push(p),
            Command::Line(p) if !corners.is_empty() && !closed => {
                if corners.last() != Some(&p) {
                    corners.push(p);
                }
                if corners.len() > 5 {
                    return false;
                }
            }
            Command::Close if !corners.is_empty() && !closed => closed = true,
            _ => return false,
        }
    }
    if corners.len() == 5 && corners.first() == corners.last() {
        corners.pop();
    }
    if !closed || corners.len() != 4 {
        return false;
    }
    (0..4).all(|i| {
        let p = corners[i];
        let next = corners[(i + 1) % 4];
        (p.x == 0. || p.x == n.width)
            && (p.y == 0. || p.y == n.height)
            && ((p.x == next.x) != (p.y == next.y))
            && !corners[..i].contains(&p)
    })
}

pub(crate) fn plan(doc: &Document, n: &Node, matrix: Transform, output: Rect) -> Option<Plan> {
    let [paint] = n.fills.as_slice() else {
        return None;
    };
    if n.mask
        || n.clip
        || n.passes_backdrop()
        || n.blend != "normal"
        || !n.render_children().is_empty()
        || n.strokes.iter().any(|s| s.visible)
        || !matches!(n.kind.as_str(), "rectangle" | "vector")
        || !simple_paint(paint)
        || !paint
            .image
            .as_deref()
            .is_some_and(|uri| uri.starts_with("data:"))
        || crate::interop::sketch_binding(doc, n, "sketchSourceBitmap") == Some("true")
        || output.empty()
        || output.pixels() > 4_194_304
        || n.width <= 0.
        || n.height <= 0.
    {
        return None;
    }
    let mut effects = n.effects.iter().filter(|e| e.visible);
    let effect = effects.next()?;
    if effects.next().is_some() || effect.kind != "gaussian-blur" || effect.gradient_blur.is_some()
    {
        return None;
    }
    let sigma = effect.radius * matrix.max_scale();
    if sigma <= 256. || !rectangle(n) {
        return None;
    }
    let radii = crate::effects::gaussian_box_radii_for_lattice(sigma).ok()?;
    let support = output_support(radii) + 2;
    let inv = matrix.inverse_composed(output).ok()?;
    // Tiny sine/cosine residues from cardinal imported transforms are allowed
    // only when the ignored cross term is below 2^-28 of a source texel.
    // The evaluator checks this against the actual decoded dimensions.
    if !separable(inv, output, support, [n.width, n.height], [4096, 4096]) {
        return None;
    }
    // Prove that all samples are within the rectangle. This is a read
    // footprint rather than an allocated device surface.
    let margin = support as f64;
    let x = f64::from(output.x);
    let y = f64::from(output.y);
    for x in [x - margin, x + f64::from(output.w) + margin] {
        for y in [y - margin, y + f64::from(output.h) + margin] {
            let p = inv.point(Point::new(x, y));
            if !(p.x > 0. && p.x < n.width && p.y > 0. && p.y < n.height) {
                return None;
            }
        }
    }
    Some(Plan { output, radii })
}

fn output_support(radii: [u32; 3]) -> i64 {
    radii.into_iter().map(i64::from).sum()
}

fn separable(inv: Transform, output: Rect, support: i64, size: [f64; 2], image: [u32; 2]) -> bool {
    let width = f64::from(output.w) + 2. * support as f64;
    let height = f64::from(output.h) + 2. * support as f64;
    let error_x = inv.0[2].abs() * height * f64::from(image[0]) / size[0];
    let error_y = inv.0[1].abs() * width * f64::from(image[1]) / size[1];
    error_x.max(error_y) <= 2f64.powi(-28)
}

struct BoxLattice {
    support: i64,
    normalization: f64,
    terms: [(i64, f64); 8],
}

impl BoxLattice {
    fn new(radii: [u32; 3]) -> Self {
        let widths = radii.map(|radius| 2 * i64::from(radius) + 1);
        let terms = std::array::from_fn(|mask: usize| {
            let shift = widths
                .into_iter()
                .enumerate()
                .filter_map(|(index, width)| (mask & (1 << index) != 0).then_some(width))
                .sum();
            (
                shift,
                if mask.count_ones().is_multiple_of(2) {
                    1.
                } else {
                    -1.
                },
            )
        });
        Self {
            support: output_support(radii),
            normalization: widths.into_iter().map(|width| width as f64).product(),
            terms,
        }
    }

    // The sum of the three integer box positions has a piecewise quadratic
    // count. Its cumulative mass and first moment follow from inclusion-exclusion.
    // Like the shader, the interval here includes each discrete device sample once.
    fn before(&self, offset: i64) -> [f64; 2] {
        if offset <= -self.support {
            return [0., 0.];
        }
        if offset > self.support {
            return [1., 0.];
        }
        if offset > 0 {
            let [tail, moment] = self.before(1 - offset);
            return [1. - tail, moment];
        }
        let mut mass = 0.;
        let mut moment = 0.;
        for (shift, sign) in self.terms {
            let t = offset - 1 + self.support - shift;
            if t < 0 {
                continue;
            }
            let t = t as f64;
            let count = sign * (t + 1.) * (t + 2.) * (t + 3.) / (6. * self.normalization);
            mass += count;
            moment += count * ((shift - self.support) as f64 + 0.75 * t);
        }
        [mass, moment]
    }
}

struct Projection {
    origin: f64,
    step: f64,
    output_count: usize,
    texels: usize,
}

impl Projection {
    fn range(&self, support: i64) -> std::ops::Range<usize> {
        let end = self.origin + self.step * (self.output_count - 1) as f64;
        let reach = self.step.abs() * support as f64;
        let first = (self.origin.min(end) - reach).clamp(0., (self.texels - 1) as f64);
        let last = (self.origin.max(end) + reach).clamp(0., (self.texels - 1) as f64);
        first.floor() as usize..(last.ceil() as usize + 1).min(self.texels)
    }

    fn basis(&self, taps: &BoxLattice, band: std::ops::Range<usize>) -> Result<Vec<f64>, String> {
        let mut basis = Vec::with_capacity(self.output_count * band.len());
        let step = self.step.abs();
        for index in 0..self.output_count {
            crate::render_cancellation::checkpoint()?;
            let center = self.origin + self.step * index as f64;
            if self.texels == 1 {
                for _ in band.clone() {
                    basis.push(1.);
                }
                continue;
            }
            if step == 0. {
                let clamped = center.clamp(0., (self.texels - 1) as f64);
                for texel in band.clone() {
                    basis.push((1. - (clamped - texel as f64).abs()).clamp(0., 1.));
                }
                continue;
            }
            if band.is_empty() {
                continue;
            }
            // Adjacent texels share the interval boundary before `at` and
            // `at + 1`, so carry the inclusion-exclusion pair instead of
            // querying the lattice three times per texel.
            let boundary = |coordinate: f64| {
                ((coordinate - center) / step)
                    .ceil()
                    .clamp(-taps.support as f64, (taps.support + 1) as f64)
                    as i64
            };
            let first = band.start as f64;
            let mut middle = taps.before(boundary(first));
            let mut lo = if band.start == 0 {
                middle
            } else {
                taps.before(boundary(first - 1.))
            };
            for texel in band.clone() {
                let at = texel as f64;
                let last = texel + 1 == self.texels;
                let left = if texel == 0 {
                    middle[0]
                } else {
                    (center - at + 1.) * (middle[0] - lo[0]) + step * (middle[1] - lo[1])
                };
                if last {
                    let right = 1. - middle[0];
                    basis.push((left + right).clamp(0., 1.));
                    continue;
                }
                let hi = taps.before(boundary(at + 1.));
                let right = (at + 1. - center) * (hi[0] - middle[0]) - step * (hi[1] - middle[1]);
                basis.push((left + right).clamp(0., 1.));
                lo = middle;
                middle = hi;
            }
        }
        Ok(basis)
    }
}

fn projection(
    plan: Plan,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
) -> Result<(BoxLattice, [Projection; 2]), String> {
    let output = plan.output;
    let input_len = (image[0] as usize)
        .checked_mul(image[1] as usize)
        .and_then(|n| n.checked_mul(4));
    // The renderer supplies bounded output stripes. The image itself is
    // already resident, and each source axis is processed in texel batches.
    if image.contains(&0)
        || input_len.is_none()
        || !size.iter().all(|v| v.is_finite() && *v > 0.)
        || !simple_paint(paint)
        || output.empty()
        || output.w.max(output.h) > 1024
        || output.pixels() > MAX_OUTPUT_PIXELS
        || plan.radii.contains(&0)
    {
        return Err("Invalid bounded image Gaussian parameters".into());
    }
    let taps = BoxLattice::new(plan.radii);
    if !separable(
        matrix.inverse_composed(output)?,
        output,
        taps.support,
        size,
        image,
    ) {
        return Err("Image Gaussian requires separable bounded sampling".into());
    }
    let axes = crate::paint::image_gaussian_lattice(output, matrix, size, image, paint)?;
    let [w, h] = [output.w as usize, output.h as usize];
    let axes = std::array::from_fn(|index| Projection {
        origin: axes[index][0],
        step: axes[index][1],
        output_count: [w, h][index],
        texels: image[index] as usize,
    });
    if axes.iter().any(|axis: &Projection| {
        let end = axis.origin + axis.step * (axis.output_count - 1) as f64;
        let reach = axis.step.abs() * taps.support as f64;
        !end.is_finite() || !reach.is_finite()
    }) {
        return Err("Invalid Gaussian image sample".into());
    }
    Ok((taps, axes))
}

/// The decoded texels needed by the same projection that produces the pixels.
pub(crate) fn source_window(
    plan: Plan,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
) -> Result<[u32; 4], String> {
    let (taps, [x, y]) = projection(plan, matrix, size, image, paint)?;
    let [xs, ys] = [x.range(taps.support), y.range(taps.support)];
    Ok([
        xs.start as u32,
        ys.start as u32,
        xs.len() as u32,
        ys.len() as u32,
    ])
}

pub(crate) fn pixels(
    plan: Plan,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    pixels: &[f32],
    window: Option<[u32; 4]>,
) -> Result<Vec<f32>, String> {
    let (taps, [x, y]) = projection(plan, matrix, size, image, paint)?;
    let xs = x.range(taps.support);
    let ys = y.range(taps.support);
    let [left, top, width, height] = window
        .unwrap_or([0, 0, image[0], image[1]])
        .map(|value| value as usize);
    if left > xs.start
        || top > ys.start
        || width > image[0] as usize - left
        || height > image[1] as usize - top
        || left + width < xs.end
        || top + height < ys.end
        || width * height * 4 != pixels.len()
    {
        return Err("Invalid image Gaussian source window".into());
    }
    let [w, h] = [x.output_count, y.output_count];
    let mut result = vec![[0.; 4]; w * h];
    // The x projection does not depend on the y band; keep its weights across
    // multiple y batches when the bounded cache is small enough.
    const X_BASIS_CACHE_BYTES: usize = 4 * 1024 * 1024;
    let cache_x = ys.len() > SOURCE_TEXEL_BATCH
        && w.checked_mul(xs.len())
            .and_then(|count| count.checked_mul(std::mem::size_of::<f64>()))
            .is_some_and(|bytes| bytes <= X_BASIS_CACHE_BYTES);
    let mut x_cache = Vec::new();
    if cache_x {
        let mut x_start = xs.start;
        while x_start < xs.end {
            let x_band = x_start..(x_start + SOURCE_TEXEL_BATCH).min(xs.end);
            x_cache.push(x.basis(&taps, x_band)?);
            x_start += SOURCE_TEXEL_BATCH;
        }
    }
    for y_start in ys.clone().step_by(SOURCE_TEXEL_BATCH) {
        let y_band = y_start..(y_start + SOURCE_TEXEL_BATCH).min(ys.end);
        let mut horizontal = vec![[0.; 4]; w * y_band.len()];
        let mut x_start = xs.start;
        let mut cached_index = 0;
        while x_start < xs.end {
            let x_band = x_start..(x_start + SOURCE_TEXEL_BATCH).min(xs.end);
            let mut computed = Vec::new();
            let weights: &[f64] = if cache_x {
                let weights = &x_cache[cached_index];
                cached_index += 1;
                weights
            } else {
                computed = x.basis(&taps, x_band.clone())?;
                &computed
            };
            for (row, result_row) in y_band.clone().zip(horizontal.chunks_exact_mut(w)) {
                crate::render_cancellation::checkpoint()?;
                let base = ((row - top) * width + x_start - left) * 4;
                let texels = &pixels[base..base + 4 * x_band.len()];
                if texels.chunks_exact(4).any(|p| {
                    !p.iter().all(|x| (0. ..=1.).contains(x)) || p[..3].iter().any(|c| *c > p[3])
                }) {
                    return Err("Image Gaussian requires bounded premultiplied SDR texels".into());
                }
                for (pixel, weights) in result_row
                    .iter_mut()
                    .zip(weights.chunks_exact(x_band.len()))
                {
                    for (&weight, texel) in weights.iter().zip(texels.chunks_exact(4)) {
                        for channel in 0..4 {
                            pixel[channel] += f64::from(texel[channel]) * weight;
                        }
                    }
                }
            }
            x_start += SOURCE_TEXEL_BATCH;
        }
        let weights = y.basis(&taps, y_band.clone())?;
        for (row, weights) in result
            .chunks_exact_mut(w)
            .zip(weights.chunks_exact(y_band.len()))
        {
            crate::render_cancellation::checkpoint()?;
            for (&weight, stripe) in weights.iter().zip(horizontal.chunks_exact(w)) {
                for (pixel, texel) in row.iter_mut().zip(stripe) {
                    for channel in 0..4 {
                        pixel[channel] += texel[channel] * weight;
                    }
                }
            }
        }
    }
    Ok(result
        .into_iter()
        .flatten()
        .map(|channel| channel.clamp(0., 1.) as f32)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        blend::{Pixel, Surface},
        paint::image_sampling_grid,
        sampling,
    };
    use serde_json::json;

    #[test]
    fn projected_basis_matches_six_real_device_passes_with_fractional_mirrored_paint() {
        let image = [13, 9];
        let texture: Vec<f32> = (0..117u32)
            .flat_map(|i| {
                let a = (i * 17 % 100) as f32 / 100.;
                [a, a * (i % 9) as f32 / 8., a * (i % 13) as f32 / 12., a]
            })
            .collect();
        let plan = Plan {
            output: Rect::new(-17, -9, 17, 16),
            radii: [2, 3, 4],
        };
        let matrix = Transform([-2.3, 0., 0., 1.6, 8.7, -18.9]);
        let size = [21., 19.];
        for fit in ["stretch", "cover"] {
            let paint: Paint =
                serde_json::from_value(json!({"kind":"image","color":"#000000","fit":fit}))
                    .unwrap();
            let source = plan.output.expand(9);
            let grid = image_sampling_grid(source, matrix, size, image, &paint, None).unwrap();
            let mut reference = Surface::new(source).unwrap();
            for (out, p) in reference.pixels.iter_mut().zip(grid.chunks_exact(4)) {
                let (x, y) = (p[0] as usize, p[1] as usize);
                let at = |dx: usize, dy: usize, ch: usize| {
                    let col = (x + dx).min(12);
                    let row = (y + dy).min(8);
                    texture[(row * 13 + col) * 4 + ch]
                };
                *out = Pixel(std::array::from_fn(|ch| {
                    sampling::bilinear(
                        [at(0, 0, ch), at(1, 0, ch), at(0, 1, ch), at(1, 1, ch)],
                        p[2],
                        p[3],
                    )
                }));
            }
            // Deliberately convolve a full 2D source with the six ordinary
            // device passes; this reference does not use separable weights.
            for radius in plan.radii {
                let r = radius as i32;
                for horizontal in [true, false] {
                    let mut next = Surface::new(source).unwrap();
                    for y in source.y..source.bottom() {
                        for x in source.x..source.right() {
                            let mut rgba = [0f64; 4];
                            for d in -r..=r {
                                let p = reference.at(
                                    x + if horizontal { d } else { 0 },
                                    y + if horizontal { 0 } else { d },
                                );
                                for c in 0..4 {
                                    rgba[c] += f64::from(p.0[c]);
                                }
                            }
                            next.pixels[source.index(x, y).unwrap()] =
                                Pixel(rgba.map(|v| (v / f64::from(2 * r + 1)) as f32));
                        }
                    }
                    reference = next;
                }
            }
            let actual = pixels(plan, matrix, size, image, &paint, &texture, None).unwrap();
            let window @ [left, top, width, height] =
                source_window(plan, matrix, size, image, &paint).unwrap();
            let compact: Vec<_> = (top..top + height)
                .flat_map(|row| {
                    let first = ((row * image[0] + left) * 4) as usize;
                    texture[first..first + (width * 4) as usize].iter().copied()
                })
                .collect();
            assert_eq!(
                pixels(plan, matrix, size, image, &paint, &compact, Some(window)).unwrap(),
                actual
            );
            assert!(
                pixels(
                    plan,
                    matrix,
                    size,
                    image,
                    &paint,
                    &compact[..compact.len() - 4],
                    Some(window)
                )
                .is_err()
            );
            assert!(
                pixels(
                    plan,
                    matrix,
                    size,
                    image,
                    &paint,
                    &compact,
                    Some([left + 1, top, width, height])
                )
                .is_err()
            );
            for y in plan.output.y..plan.output.bottom() {
                for x in plan.output.x..plan.output.right() {
                    let ref_pixel = reference.at(x, y);
                    let at = plan.output.index(x, y).unwrap() * 4;
                    for c in 0..4 {
                        assert!(
                            (actual[at + c] - ref_pixel.0[c]).abs() < 0.000_002,
                            "{fit}, {x},{y} ch{c}: {:?} != {:?}",
                            &actual[at..at + 4],
                            ref_pixel
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn maximum_canvas_zoom_keeps_bitmap_gaussian_on_the_native_lattice() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 18, "id": "d", "name": "d",
            "pages": [{"id":"p", "name":"p", "background":"#ffffff", "children":["bitmap"]}],
            "nodes": {"bitmap": {
                "id":"bitmap", "kind":"rectangle", "width":1920, "height":1080, "blend":"normal",
                "fills":[{"kind":"image", "color":"#000000", "image":"data:image/png;base64,AA==", "fit":"cover"}],
                "effects":[{"kind":"gaussian-blur", "color":"#000000", "radius":9.564871788024902}]
            }}
        })).unwrap();
        let node = &doc.nodes["bitmap"];
        let camera = Transform([-512., 0., 0., 512., 983040., 0.]);
        let output = Rect::new(282239, 451583, 17, 13);
        let plan = plan(&doc, node, camera, output).unwrap();
        assert_eq!(plan.output, output);
        assert_eq!(
            plan.radii,
            crate::effects::gaussian_box_radii_bounded(4897.21435546875, 5000.).unwrap()
        );
        assert!(plan.radii.iter().all(|r| *r > 4096));
        let color = [0.125, 0.25, 0.375, 0.5];
        let actual = pixels(
            plan,
            camera,
            [1920., 1080.],
            [4, 3],
            &node.fills[0],
            &color.repeat(12),
            None,
        )
        .unwrap();
        assert!(actual.chunks_exact(4).all(|pixel| pixel == color));
        let mut deeper = doc.clone();
        deeper.nodes.get_mut("bitmap").unwrap().effects[0].radius = 16000. / 512.;
        let node = &deeper.nodes["bitmap"];
        let wider = super::plan(&deeper, node, camera, output).unwrap();
        assert!(
            wider
                .radii
                .iter()
                .all(|&radius| (15999..=16000).contains(&radius))
        );
        let wide_pixels = pixels(
            wider,
            camera,
            [1920., 1080.],
            [4, 3],
            &node.fills[0],
            &color.repeat(12),
            None,
        )
        .unwrap();
        assert_eq!(wide_pixels, actual);
    }

    #[test]
    fn projection_accumulates_all_texel_batches() {
        let plan = Plan {
            output: Rect::new(510, 509, 4, 3),
            radii: [160, 160, 160],
        };
        let paint: Paint =
            serde_json::from_value(json!({"kind":"image","color":"#000000","fit":"stretch"}))
                .unwrap();
        let matrix = Transform([2., 0., 0., 2., 0., 0.]);
        let color = [0.125, 0.25, 0.375, 0.5];
        let actual = pixels(
            plan,
            matrix,
            [512., 512.],
            [128, 128],
            &paint,
            &color.repeat(128 * 128),
            None,
        )
        .unwrap();
        assert!(actual.chunks_exact(4).all(|pixel| pixel == color));
    }

    #[test]
    fn wide_device_crop_with_alpha_keeps_constant_rgba_without_a_full_surface() {
        let plan = Plan {
            output: Rect::new(-191, -231, 23, 19),
            radii: [2880, 2880, 2881],
        };
        let paint: Paint =
            serde_json::from_value(json!({"kind":"image","color":"#000000","fit":"stretch"}))
                .unwrap();
        let color = [0.0625, 0.125, 0.25, 0.5];
        let actual = pixels(
            plan,
            Transform([150.6, 0., 0., -150.6, -10_000., 10_000.]),
            [140., 140.],
            [32, 31],
            &paint,
            &color.repeat(32 * 31),
            None,
        )
        .unwrap();
        assert!(actual.chunks_exact(4).all(|pixel| pixel == color));
    }
    #[test]
    fn streamed_basis_matches_direct_reference_bit_for_bit() {
        fn reference(
            projection: &Projection,
            taps: &BoxLattice,
            band: std::ops::Range<usize>,
        ) -> Vec<f64> {
            let mut basis = Vec::new();
            for index in 0..projection.output_count {
                let center = projection.origin + projection.step * index as f64;
                let step = projection.step.abs();
                for texel in band.clone() {
                    let weight = if projection.texels == 1 {
                        1.
                    } else if step == 0. {
                        1. - (center.clamp(0., (projection.texels - 1) as f64) - texel as f64).abs()
                    } else {
                        let at = texel as f64;
                        let boundary = |coordinate: f64| {
                            ((coordinate - center) / step)
                                .ceil()
                                .clamp(-taps.support as f64, (taps.support + 1) as f64)
                                as i64
                        };
                        let middle = taps.before(boundary(at));
                        let last = texel + 1 == projection.texels;
                        let left = if texel == 0 {
                            middle[0]
                        } else {
                            let lo = taps.before(boundary(at - 1.));
                            (center - at + 1.) * (middle[0] - lo[0])
                                + step * (middle[1] - lo[1])
                        };
                        let right = if last {
                            1. - middle[0]
                        } else {
                            let hi = taps.before(boundary(at + 1.));
                            (at + 1. - center) * (hi[0] - middle[0])
                                - step * (hi[1] - middle[1])
                        };
                        left + right
                    };
                    basis.push(weight.clamp(0., 1.));
                }
            }
            basis
        }
        let taps = BoxLattice::new([2, 3, 4]);
        for (origin, step, output_count, texels) in [
            (-7.25, 1.37, 9, 13),
            (3.5, -0.73, 7, 13),
            (2.0, 0.0, 4, 9),
            (1.0, 1.0, 3, 1),
            (0.0, 4.0, 6, 13),
        ] {
            let projection = Projection {
                origin,
                step,
                output_count,
                texels,
            };
            for band in [
                0..texels,
                0..1,
                texels.saturating_sub(1)..texels,
                1..texels.min(5),
                texels.min(2)..texels.min(9),
            ] {
                let expected = reference(&projection, &taps, band.clone());
                let actual = projection.basis(&taps, band).unwrap();
                assert_eq!(
                    actual.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                    expected.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
                );
            }
        }
    }
}
