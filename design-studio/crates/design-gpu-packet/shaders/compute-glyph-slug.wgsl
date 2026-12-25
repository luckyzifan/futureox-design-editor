// GPU-driven 16x16 tile shading & analytical quadratic Bezier (Slug) glyph/vector
// compute pass. Each workgroup owns one 16x16 screen tile (`@workgroup_size(16, 16)`):
//   1. Thread 0 copies & sorts the tile's binned primitive IDs into shared memory
//      so compositing executes in strict deterministic painter order with zero
//      warp/wavefront divergence across the 256 tile pixels.
//   2. Solid rounded rectangles use exact SDF coverage; quadratic Bezier glyphs/
//      paths evaluate exact analytical ray-quadratic winding (Lengyel 0x2E74 mask)
//      in local glyph coordinates via the inverse GPU-propagated world transform.

struct ShadeUniform {
    cam_x: f32,
    cam_y: f32,
    zoom: f32,
    _pad0: f32,
    width: u32,
    height: u32,
    tiles_x: u32,
    tiles_y: u32,
    prim_count: u32,
    max_per_tile: u32,
    bg_rgba_packed: u32,
    _pad2: u32,
}

struct Affine2D {
    row0: vec4<f32>,
    row1: vec4<f32>,
}

struct ScenePrimitive {
    header: vec4<u32>,
    color: vec4<f32>,
    style: vec4<f32>,
}

struct QuadCurve {
    p01: vec4<f32>,
    p2_pad: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u_shade: ShadeUniform;
@group(0) @binding(1) var<storage, read> primitives: array<ScenePrimitive>;
@group(0) @binding(2) var<storage, read> world_transforms: array<Affine2D>;
@group(0) @binding(3) var<storage, read> local_bounds: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> quad_curves: array<QuadCurve>;
@group(0) @binding(5) var<storage, read> tile_counts: array<u32>;
@group(0) @binding(6) var<storage, read> tile_entries: array<u32>;
@group(0) @binding(7) var out_rgba: texture_storage_2d<rgba8unorm, write>;

const MAX_SHARED_PRIMS: u32 = 64u;
const SLUG_ROOT_MASK: u32 = 0x2e74u;

var<workgroup> wg_count: u32;
var<workgroup> wg_prims: array<u32, 64>;

fn unpack_rgba8(packed: u32) -> vec4<f32> {
    return vec4<f32>(
        f32(packed & 0xffu) / 255.0,
        f32((packed >> 8u) & 0xffu) / 255.0,
        f32((packed >> 16u) & 0xffu) / 255.0,
        f32((packed >> 24u) & 0xffu) / 255.0,
    );
}

fn pack_rgba8(c: vec4<f32>) -> u32 {
    let r = u32(clamp(round(c.x * 255.0), 0.0, 255.0));
    let g = u32(clamp(round(c.y * 255.0), 0.0, 255.0));
    let b = u32(clamp(round(c.z * 255.0), 0.0, 255.0));
    let a = u32(clamp(round(c.w * 255.0), 0.0, 255.0));
    return r | (g << 8u) | (b << 16u) | (a << 24u);
}

fn world_to_local(m: Affine2D, w: vec2<f32>) -> vec3<f32> {
    let a = m.row0.x;
    let c = m.row0.y;
    let tx = m.row0.z;
    let b = m.row1.x;
    let d = m.row1.y;
    let ty = m.row1.z;
    let det = a * d - b * c;
    if (abs(det) < 1e-8) {
        return vec3<f32>(0.0, 0.0, 0.0);
    }
    let inv_det = 1.0 / det;
    let dx = w.x - tx;
    let dy = w.y - ty;
    let lx = (d * dx - c * dy) * inv_det;
    let ly = (-b * dx + a * dy) * inv_det;
    // Approximate local-to-screen scale for 1px AA feathering.
    let scale = sqrt(max(abs(det), 1e-8)) * u_shade.zoom;
    return vec3<f32>(lx, ly, scale);
}

fn eval_rounded_rect_coverage(local_p: vec2<f32>, bounds: vec4<f32>, radius: f32, px_scale: f32) -> f32 {
    let half_size = 0.5 * (bounds.zw - bounds.xy);
    let center = 0.5 * (bounds.xy + bounds.zw);
    let r = clamp(radius, 0.0, min(half_size.x, half_size.y));
    let q = abs(local_p - center) - (half_size - vec2<f32>(r, r));
    let dist_local = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
    let dist_px = dist_local * px_scale;
    return clamp(0.5 - dist_px, 0.0, 1.0);
}

// Analytical quadratic Bezier winding coverage using Lengyel's exact root
// eligibility mask (`0x2E74`) with anti-aliased horizontal transition.
fn eval_slug_winding_coverage(local_p: vec2<f32>, curve_offset: u32, curve_count: u32, px_scale: f32) -> f32 {
    var winding: f32 = 0.0;
    for (var i: u32 = 0u; i < curve_count; i = i + 1u) {
        let q = quad_curves[curve_offset + i];
        let p0 = q.p01.xy - local_p;
        let p1 = q.p01.zw - local_p;
        let p2 = q.p2_pad.xy - local_p;

        let c0 = select(0u, 1u, p0.y > 0.0);
        let c1 = select(0u, 2u, p1.y > 0.0);
        let c2 = select(0u, 4u, p2.y > 0.0);
        let code = c0 | c1 | c2;
        if (code == 0u || code == 7u) {
            continue;
        }
        let mask = (SLUG_ROOT_MASK >> (code * 2u)) & 3u;
        let a = p0.y - 2.0 * p1.y + p2.y;
        let b = p0.y - p1.y;
        let c = p0.y;

        var t1: f32 = 0.0;
        var t2: f32 = 0.0;
        if (abs(a) < 1e-6) {
            let denom = 2.0 * b;
            let t = select(0.0, c / denom, abs(denom) > 1e-6);
            t1 = t;
            t2 = t;
        } else {
            let disc = sqrt(max(b * b - a * c, 0.0));
            let inv_a = 1.0 / a;
            t1 = (b - disc) * inv_a;
            t2 = (b + disc) * inv_a;
        }

        let ax = p0.x - 2.0 * p1.x + p2.x;
        let bx = p0.x - p1.x;
        if ((mask & 1u) != 0u) {
            let x1 = (ax * t1 - 2.0 * bx) * t1 + p0.x;
            winding = winding + clamp(x1 * px_scale + 0.5, 0.0, 1.0);
        }
        if ((mask & 2u) != 0u) {
            let x2 = (ax * t2 - 2.0 * bx) * t2 + p0.x;
            winding = winding - clamp(x2 * px_scale + 0.5, 0.0, 1.0);
        }
    }
    return clamp(abs(winding), 0.0, 1.0);
}

@compute @workgroup_size(16, 16, 1)
fn main(
    @builtin(workgroup_id) wid: vec3<u32>,
    @builtin(local_invocation_id) lid: vec3<u32>,
    @builtin(local_invocation_index) lidx: u32,
) {
    let tile_id = wid.y * u_shade.tiles_x + wid.x;
    if (lidx == 0u) {
        let raw_count = tile_counts[tile_id];
        let clamped = min(raw_count, min(u_shade.max_per_tile, MAX_SHARED_PRIMS));
        wg_count = clamped;
        let base = tile_id * u_shade.max_per_tile;
        for (var i: u32 = 0u; i < clamped; i = i + 1u) {
            wg_prims[i] = tile_entries[base + i];
        }
        // Insertion sort ensures strict ascending painter order regardless of atomic order.
        for (var i: u32 = 1u; i < clamped; i = i + 1u) {
            let key = wg_prims[i];
            var j: u32 = i;
            while (j > 0u && wg_prims[j - 1u] > key) {
                wg_prims[j] = wg_prims[j - 1u];
                j = j - 1u;
            }
            wg_prims[j] = key;
        }
    }
    workgroupBarrier();

    let px = wid.x * 16u + lid.x;
    let py = wid.y * 16u + lid.y;
    // No partial image is produced, even for tiles that themselves fit.
    // Read the overflow word after the workgroup barrier (storage reads
    // cannot control whether a lane enters a barrier).
    if (px >= u_shade.width || py >= u_shade.height ||
        tile_counts[u_shade.tiles_x * u_shade.tiles_y] != 0u) {
        return;
    }

    let bg = unpack_rgba8(u_shade.bg_rgba_packed);
    var acc = vec4<f32>(bg.xyz * bg.w, bg.w);

    let world_p = vec2<f32>(
        (f32(px) + 0.5) / u_shade.zoom + u_shade.cam_x,
        (f32(py) + 0.5) / u_shade.zoom + u_shade.cam_y,
    );

    let count = wg_count;
    for (var i: u32 = 0u; i < count; i = i + 1u) {
        let prim = primitives[wg_prims[i]];
        let node_id = prim.header.x;
        let kind = prim.header.y;
        let linfo = world_to_local(world_transforms[node_id], world_p);
        if (linfo.z <= 0.0) {
            continue;
        }
        var cov: f32 = 0.0;
        if (kind == 0u) {
            cov = eval_rounded_rect_coverage(linfo.xy, local_bounds[node_id], prim.style.x, linfo.z);
        } else if (kind == 1u) {
            cov = eval_slug_winding_coverage(linfo.xy, prim.header.z, prim.header.w, linfo.z);
        }
        let src_a = clamp(prim.color.w * prim.style.y * cov, 0.0, 1.0);
        if (src_a > 0.0) {
            let src_pm = vec4<f32>(prim.color.xyz * src_a, src_a);
            acc = src_pm + acc * (1.0 - src_a);
        }
    }

    var out_c = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    if (acc.w > 1e-6) {
        out_c = vec4<f32>(clamp(acc.xyz / acc.w, vec3<f32>(0.0), vec3<f32>(1.0)), clamp(acc.w, 0.0, 1.0));
    }
    // Preserve the packed-byte path's rounding, including ties.
    textureStore(out_rgba, vec2<u32>(px, py), unpack_rgba8(pack_rgba8(out_c)));
}
