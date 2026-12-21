use crate::{RenderOptions, View};
use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    pub width: u32,
    pub height: u32,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale: f64,
    /// Kernel proof for mode 24. Ordinary preview plans never set it.
    #[serde(skip_serializing_if = "crate::components::is_false")]
    pub software_color_coverage: bool,
}
pub struct Plan {
    pub source: RenderOptions,
    pub presentation: Presentation,
}

pub(crate) const SOURCE_PIXEL_BUDGET: u64 = 8_388_608;
pub(crate) const SOURCE_SIDE_LIMIT: u32 = 8192;
// Keep each tiled source buffer well below the source budget; adding the
// fractional-edge margin still leaves ample headroom for both dimensions.
const TILE_SOURCE_SIDE: f64 = 2048.0;

/// One output tile and the exact integer source-pixel sub-rectangle needed to
/// resample it. Source views stay on the full plan's document-pixel lattice.
pub(crate) struct Tile {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub source_x: u32,
    pub source_y: u32,
    pub source: RenderOptions,
}

impl Plan {
    pub(crate) fn fits_single_source(&self) -> bool {
        let width = u64::from(self.source.width);
        let height = u64::from(self.source.height);
        self.source.width <= SOURCE_SIDE_LIMIT
            && self.source.height <= SOURCE_SIDE_LIMIT
            && width * height <= SOURCE_PIXEL_BUDGET
    }

    /// Split an oversized preview source into exact output tiles. Minification
    /// footprints can cross tile boundaries only at integer source pixels;
    /// each tile renders that complete source sub-rectangle with the same
    /// document-pixel alignment as a single full render.
    pub(crate) fn tiles(&self) -> Vec<Tile> {
        let p = &self.presentation;
        let output_side = if p.scale < 1.0 {
            (TILE_SOURCE_SIDE * p.scale).floor().clamp(1.0, TILE_SOURCE_SIDE) as u32
        } else {
            TILE_SOURCE_SIDE as u32
        };
        let mut tiles = Vec::new();
        let mut y = 0;
        while y < p.height {
            let height = (p.height - y).min(output_side);
            let mut x = 0;
            while x < p.width {
                let width = (p.width - x).min(output_side);
                let (sx, sy, sw, sh) = source_tile_rect(
                    p,
                    x,
                    y,
                    width,
                    height,
                    self.source.width,
                    self.source.height,
                );
                let mut source = self.source.clone();
                source.width = sw;
                source.height = sh;
                source.view = View {
                    x: self.source.view.x - f64::from(sx),
                    y: self.source.view.y - f64::from(sy),
                    zoom: self.source.view.zoom,
                };
                tiles.push(Tile {
                    x,
                    y,
                    width,
                    height,
                    source_x: sx,
                    source_y: sy,
                    source,
                });
                x += width;
            }
            y += height;
        }
        tiles
    }
}

fn source_tile_rect(
    p: &Presentation,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    source_width: u32,
    source_height: u32,
) -> (u32, u32, u32, u32) {
    let lo = |value: f64, limit: u32| value.max(0.).min(f64::from(limit)).floor() as u32;
    let hi = |value: f64, limit: u32| value.max(0.).min(f64::from(limit)).ceil() as u32;
    // A one-pixel margin on each side absorbs float/rounding at the boundary
    // while staying bounded by TILE_SOURCE_SIDE.
    let (sx0, sx1, sy0, sy1) = if p.scale >= 1.0 {
        (
            ((f64::from(x) + 0.5 - p.offset_x) / p.scale).floor() - 1.0,
            ((f64::from(x + width - 1) + 0.5 - p.offset_x) / p.scale).floor() + 2.0,
            ((f64::from(y) + 0.5 - p.offset_y) / p.scale).floor() - 1.0,
            ((f64::from(y + height - 1) + 0.5 - p.offset_y) / p.scale).floor() + 2.0,
        )
    } else {
        (
            ((f64::from(x) - p.offset_x) / p.scale).floor() - 2.0,
            ((f64::from(x + width) - p.offset_x) / p.scale).ceil() + 2.0,
            ((f64::from(y) - p.offset_y) / p.scale).floor() - 2.0,
            ((f64::from(y + height) - p.offset_y) / p.scale).ceil() + 2.0,
        )
    };
    let mut left = lo(sx0, source_width);
    let mut right = hi(sx1, source_width);
    let mut top = lo(sy0, source_height);
    let mut bottom = hi(sy1, source_height);
    if left >= right {
        left = lo(
            ((f64::from(x) + 0.5 - p.offset_x) / p.scale).floor(),
            source_width.saturating_sub(1),
        );
        right = left + 1;
    }
    if top >= bottom {
        top = lo(
            ((f64::from(y) + 0.5 - p.offset_y) / p.scale).floor(),
            source_height.saturating_sub(1),
        );
        bottom = top + 1;
    }
    (left, top, right - left, bottom - top)
}

pub fn plan(options: &RenderOptions) -> Result<Plan, String> {
    let density = options
        .pixel_preview
        .ok_or("Missing pixel preview density")?;
    if ![1, 2].contains(&density)
        || ![options.view.x, options.view.y, options.view.zoom]
            .iter()
            .all(|v| v.is_finite())
        || !(0.001..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&options.view.zoom)
        || options.width == 0
        || options.height == 0
        || options.width > SOURCE_SIDE_LIMIT
        || options.height > SOURCE_SIDE_LIMIT
        || u64::from(options.width) * u64::from(options.height) > SOURCE_PIXEL_BUDGET
    {
        return Err("Invalid pixel preview options".into());
    }
    let density = f64::from(density);
    let scale = options.view.zoom / density;
    if scale < 1. / 64. {
        return Err("像素预览缩小范围过大，请放大画布".into());
    }
    let left = (-options.view.x / scale).floor();
    let top = (-options.view.y / scale).floor();
    let right = ((f64::from(options.width) - options.view.x) / scale).ceil();
    let bottom = ((f64::from(options.height) - options.view.y) / scale).ceil();
    let width = right - left;
    let height = bottom - top;
    // Per-side limits keep the plan expressible on every backend. Oversized
    // total source areas are rendered in bounded source tiles instead of
    // rejecting common zoom levels such as a 2x preview at 50%.
    if width < 1.
        || height < 1.
        || width > f64::from(SOURCE_SIDE_LIMIT)
        || height > f64::from(SOURCE_SIDE_LIMIT)
        || left.abs() > 1e9
        || top.abs() > 1e9
    {
        return Err("像素预览范围超过当前像素预算，请放大画布".into());
    }
    Ok(Plan {
        source: RenderOptions {
            page_id: options.page_id.clone(),
            width: width as u32,
            height: height as u32,
            view: View {
                x: -left,
                y: -top,
                zoom: density,
            },
            transparent: options.transparent,
            grid: options.grid,
            pixel_preview: None,
            animation: options.animation.clone(),
            interactive_effects: options.interactive_effects,
            checkerboard: options.checkerboard,
            raster_profile: options.raster_profile,
        },
        presentation: Presentation {
            width: options.width,
            height: options.height,
            offset_x: options.view.x + left * scale,
            offset_y: options.view.y + top * scale,
            scale,
            software_color_coverage: false,
        },
    })
}


/// Render an exact pixel preview, chunking only when the single source
/// allocation would exceed the kernel's source-pixel budget.
pub(crate) fn render_unretained(
    engine: &mut crate::renderer::Engine,
    options: &RenderOptions,
    plan: &Plan,
) -> Result<Vec<u8>, String> {
    if plan.fits_single_source() {
        let source = engine.render_unretained(&plan.source)?;
        return Ok(resample(&source, plan));
    }
    let row_bytes = options.width as usize * 4;
    let mut out = vec![0_u8; row_bytes * options.height as usize];
    for tile in plan.tiles() {
        let source = engine.render_unretained(&tile.source)?;
        let bytes = resample_tile(&source, plan, &tile);
        let tile_row = tile.width as usize * 4;
        for row in 0..tile.height as usize {
            let dst = (tile.y as usize + row) * row_bytes + tile.x as usize * 4;
            let src = row * tile_row;
            out[dst..dst + tile_row].copy_from_slice(&bytes[src..src + tile_row]);
        }
    }
    Ok(out)
}

pub(crate) fn render_linear(
    engine: &mut crate::renderer::Engine,
    options: &RenderOptions,
    plan: &Plan,
) -> Result<Vec<crate::blend::Pixel>, String> {
    use crate::blend::Pixel;
    if plan.fits_single_source() {
        let source = engine.render_linear(&plan.source)?;
        return Ok(resample_linear(&source, plan));
    }
    let mut out = vec![Pixel::default(); options.width as usize * options.height as usize];
    for tile in plan.tiles() {
        let source = engine.render_linear(&tile.source)?;
        let pixels = resample_linear_tile(&source, plan, &tile);
        for row in 0..tile.height as usize {
            let dst = (tile.y as usize + row) * options.width as usize + tile.x as usize;
            let src = row * tile.width as usize;
            out[dst..dst + tile.width as usize]
                .copy_from_slice(&pixels[src..src + tile.width as usize]);
        }
    }
    Ok(out)
}

struct Region {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    source_x: u32,
    source_y: u32,
    buffer_width: u32,
    buffer_height: u32,
}

fn full_region(plan: &Plan) -> Region {
    Region {
        x: 0,
        y: 0,
        width: plan.presentation.width,
        height: plan.presentation.height,
        source_x: 0,
        source_y: 0,
        buffer_width: plan.source.width,
        buffer_height: plan.source.height,
    }
}

fn tile_region(tile: &Tile) -> Region {
    Region {
        x: tile.x,
        y: tile.y,
        width: tile.width,
        height: tile.height,
        source_x: tile.source_x,
        source_y: tile.source_y,
        buffer_width: tile.source.width,
        buffer_height: tile.source.height,
    }
}

/// Source pixels are fixed to document coordinates. Magnification uses nearest
/// sampling; minification integrates premultiplied pixels to avoid dropping fine
/// lines. The source and output budgets are validated by plan/render.
pub fn resample(bytes: &[u8], plan: &Plan) -> Vec<u8> {
    let region = full_region(plan);
    resample_region(bytes, plan, &region)
}

pub(crate) fn resample_tile(bytes: &[u8], plan: &Plan, tile: &Tile) -> Vec<u8> {
    let region = tile_region(tile);
    resample_region(bytes, plan, &region)
}

fn resample_region(bytes: &[u8], plan: &Plan, region: &Region) -> Vec<u8> {
    let p = &plan.presentation;
    let mut out = vec![0; region.width as usize * region.height as usize * 4];
    let width = plan.source.width as i32;
    let height = plan.source.height as i32;
    let tile_width = region.buffer_width as i32;
    let tile_height = region.buffer_height as i32;
    for local_y in 0..region.height {
        let y = region.y + local_y;
        for local_x in 0..region.width {
            let x = region.x + local_x;
            let dst = (local_y as usize * region.width as usize + local_x as usize) * 4;
            if p.scale >= 1. {
                let sx = ((f64::from(x) + 0.5 - p.offset_x) / p.scale).floor() as i32;
                let sy = ((f64::from(y) + 0.5 - p.offset_y) / p.scale).floor() as i32;
                let tx = sx - region.source_x as i32;
                let ty = sy - region.source_y as i32;
                if sx >= 0
                    && sy >= 0
                    && sx < width
                    && sy < height
                    && tx >= 0
                    && ty >= 0
                    && tx < tile_width
                    && ty < tile_height
                {
                    let src = (ty as usize * tile_width as usize + tx as usize) * 4;
                    out[dst..dst + 4].copy_from_slice(&bytes[src..src + 4]);
                }
            } else {
                // Match the portable RGBA8 presentation surface: integrate
                // premultiplied bytes, quantize once, then unpremultiply. Doing
                // division before attachment quantization changes edge colors
                // and leaves invisible RGB under zero alpha.
                let scale = p.scale as f32;
                let x0 = (x as f32 - p.offset_x as f32) / scale;
                let y0 = (y as f32 - p.offset_y as f32) / scale;
                let x1 = (x as f32 + 1. - p.offset_x as f32) / scale;
                let y1 = (y as f32 + 1. - p.offset_y as f32) / scale;
                let mut sum = [0_u32; 4];
                // Difference of quantized CDF endpoints makes axis weights
                // telescope to exactly 4096. The 2D byte sum fits u32:
                // 255 * 4096² = 4_278_190_080 < u32::MAX.
                let cdf = |edge: f32, lo: f32| {
                    ((edge - lo) * scale)
                        .clamp(0., 1.)
                        .mul_add(4096., 0.)
                        .round_ties_even() as u32
                };
                for sy in (y0.floor() as i32).max(0)..(y1.ceil() as i32).min(height) {
                    let ty = sy - region.source_y as i32;
                    if ty < 0 || ty >= tile_height {
                        continue;
                    }
                    for sx in (x0.floor() as i32).max(0)..(x1.ceil() as i32).min(width) {
                        let tx = sx - region.source_x as i32;
                        if tx < 0 || tx >= tile_width {
                            continue;
                        }
                        let weight = (cdf(sx as f32 + 1., x0) - cdf(sx as f32, x0))
                            * (cdf(sy as f32 + 1., y0) - cdf(sy as f32, y0));
                        let src = (ty as usize * tile_width as usize + tx as usize) * 4;
                        let alpha = u32::from(bytes[src + 3]);
                        for c in 0..3 {
                            let premultiplied = (u32::from(bytes[src + c]) * alpha + 127) / 255;
                            sum[c] += premultiplied * weight;
                        }
                        sum[3] += alpha * weight;
                    }
                }
                let channels = sum.map(|v| {
                    let q = v >> 24;
                    let r = v & 0x00ff_ffff;
                    q + u32::from(r > 0x0080_0000 || (r == 0x0080_0000 && q % 2 == 1))
                });
                if channels[3] > 0 {
                    for c in 0..3 {
                        out[dst + c] = ((channels[c] * 255 * 2 + channels[3]) / (channels[3] * 2))
                            .min(255) as u8;
                    }
                }
                out[dst + 3] = channels[3] as u8;
            }
        }
    }
    out
}

/// Pixel preview in the same premultiplied linear working space as the scene.
/// Quantization/display encoding happens only after this resolve.
pub fn resample_linear(pixels: &[crate::blend::Pixel], plan: &Plan) -> Vec<crate::blend::Pixel> {
    let region = full_region(plan);
    resample_linear_region(pixels, plan, &region)
}

pub(crate) fn resample_linear_tile(
    pixels: &[crate::blend::Pixel],
    plan: &Plan,
    tile: &Tile,
) -> Vec<crate::blend::Pixel> {
    let region = tile_region(tile);
    resample_linear_region(pixels, plan, &region)
}

fn resample_linear_region(
    pixels: &[crate::blend::Pixel],
    plan: &Plan,
    region: &Region,
) -> Vec<crate::blend::Pixel> {
    use crate::blend::Pixel;
    let p = &plan.presentation;
    let source_width = plan.source.width as i32;
    let source_height = plan.source.height as i32;
    let tile_width = region.buffer_width as i32;
    let tile_height = region.buffer_height as i32;
    let at = |x: i32, y: i32| -> Pixel {
        let tx = x - region.source_x as i32;
        let ty = y - region.source_y as i32;
        if x < 0
            || y < 0
            || x >= source_width
            || y >= source_height
            || tx < 0
            || ty < 0
            || tx >= tile_width
            || ty >= tile_height
        {
            Pixel::default()
        } else {
            pixels[ty as usize * tile_width as usize + tx as usize]
        }
    };
    let mut out = Vec::with_capacity(region.width as usize * region.height as usize);
    for local_y in 0..region.height {
        let y = region.y + local_y;
        for local_x in 0..region.width {
            let x = region.x + local_x;
            if p.scale >= 1. {
                out.push(at(
                    ((f64::from(x) + 0.5 - p.offset_x) / p.scale).floor() as i32,
                    ((f64::from(y) + 0.5 - p.offset_y) / p.scale).floor() as i32,
                ));
                continue;
            }
            let lo = [
                (f64::from(x) - p.offset_x) / p.scale,
                (f64::from(y) - p.offset_y) / p.scale,
            ];
            let hi = [
                (f64::from(x + 1) - p.offset_x) / p.scale,
                (f64::from(y + 1) - p.offset_y) / p.scale,
            ];
            let mut value = [0.; 4];
            for sy in lo[1].floor() as i32..hi[1].ceil() as i32 {
                for sx in lo[0].floor() as i32..hi[0].ceil() as i32 {
                    let w = ((hi[0].min(f64::from(sx + 1)) - lo[0].max(f64::from(sx))).max(0.)
                        * (hi[1].min(f64::from(sy + 1)) - lo[1].max(f64::from(sy))).max(0.)
                        * p.scale
                        * p.scale) as f32;
                    let sample = at(sx, sy);
                    for (c, value) in value.iter_mut().enumerate() {
                        *value += sample.0[c] * w;
                    }
                }
            }
            out.push(Pixel(value));
        }
    }
    out
}

#[cfg(test)]
mod tile_tests {
    use super::*;

    fn preview_options(width: u32, height: u32, zoom: f64, density: u8) -> RenderOptions {
        RenderOptions {
            page_id: "p".into(),
            width,
            height,
            view: View { x: 0., y: 0., zoom },
            transparent: true,
            grid: false,
            pixel_preview: Some(density),
            animation: None,
            raster_profile: crate::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        }
    }

    fn synthetic(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = vec![0_u8; width as usize * height as usize * 4];
        for y in 0..height {
            for x in 0..width {
                let o = (y as usize * width as usize + x as usize) * 4;
                bytes[o] = (x % 251) as u8;
                bytes[o + 1] = (y % 241) as u8;
                bytes[o + 2] = ((x * 3 + y * 7) % 253) as u8;
                bytes[o + 3] = if (x + y) % 5 == 0 { 96 } else { 255 };
            }
        }
        bytes
    }

    fn assert_tiles_match(bytes: &[u8], plan: &Plan) {
        let full = resample(bytes, plan);
        let tiles = plan.tiles();
        assert!(tiles.len() > 1, "expected a tiled plan");
        let mut assembled = vec![0_u8; full.len()];
        for tile in &tiles {
            let source_x = tile.source_x as usize;
            let source_y = tile.source_y as usize;
            let tw = tile.source.width as usize;
            let th = tile.source.height as usize;
            let mut source = Vec::with_capacity(tw * th * 4);
            for row in 0..th {
                let start = ((source_y + row) * plan.source.width as usize + source_x) * 4;
                source.extend_from_slice(&bytes[start..start + tw * 4]);
            }
            let out = resample_tile(&source, plan, tile);
            let full_row = plan.presentation.width as usize * 4;
            let tile_row = tile.width as usize * 4;
            for row in 0..tile.height as usize {
                let dst = (tile.y as usize + row) * full_row + tile.x as usize * 4;
                let src = row * tile_row;
                assembled[dst..dst + tile_row].copy_from_slice(&out[src..src + tile_row]);
            }
        }
        assert_eq!(assembled, full);
    }

    #[test]
    fn minified_and_magnified_preview_tiles_match_full_resample() {
        for (width, height, density, zoom) in
            [(600, 20, 2, 0.5), (600, 20, 1, 0.25), (2200, 4, 2, 4.0), (2200, 4, 1, 4.0)]
        {
            let mut options = preview_options(width, height, zoom, density);
            options.view.x = 17.25;
            options.view.y = -3.5;
            let plan = plan(&options).unwrap();
            let bytes = synthetic(plan.source.width, plan.source.height);
            assert_tiles_match(&bytes, &plan);
        }
    }

    #[test]
    fn linear_preview_tiles_match_full_resample() {
        use crate::blend::Pixel;
        let mut options = preview_options(600, 12, 0.5, 2);
        options.view.x = 9.5;
        options.view.y = 2.25;
        let plan = plan(&options).unwrap();
        let bytes = synthetic(plan.source.width, plan.source.height);
        let pixels: Vec<Pixel> = bytes
            .chunks_exact(4)
            .map(|p| Pixel([
                f32::from(p[0]) / 255.,
                f32::from(p[1]) / 255.,
                f32::from(p[2]) / 255.,
                f32::from(p[3]) / 255.,
            ]))
            .collect();
        let full = resample_linear(&pixels, &plan);
        let tiles = plan.tiles();
        assert!(tiles.len() > 1);
        let mut assembled = vec![Pixel::default(); full.len()];
        for tile in &tiles {
            let sx = tile.source_x as usize;
            let sy = tile.source_y as usize;
            let tw = tile.source.width as usize;
            let th = tile.source.height as usize;
            let mut source = Vec::with_capacity(tw * th);
            for row in 0..th {
                let start = (sy + row) * plan.source.width as usize + sx;
                source.extend_from_slice(&pixels[start..start + tw]);
            }
            let out = resample_linear_tile(&source, &plan, tile);
            for row in 0..tile.height as usize {
                let dst = (tile.y as usize + row) * plan.presentation.width as usize + tile.x as usize;
                let src = row * tile.width as usize;
                assembled[dst..dst + tile.width as usize]
                    .copy_from_slice(&out[src..src + tile.width as usize]);
            }
        }
        assert_eq!(assembled, full);
    }
}
