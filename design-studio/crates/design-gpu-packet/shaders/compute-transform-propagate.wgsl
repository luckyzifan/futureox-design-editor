// GPU hierarchical affine transform & world-AABB propagation pass.
// Dispatched once per hierarchy depth level (0..max_depth) over persistent
// GPU-resident scene buffers so interactive drags/rotations update only the
// changed local transforms without CPU re-flattening or vertex rebuilds.

struct LevelUniform {
    node_offset: u32,
    node_count: u32,
    total_nodes: u32,
    _pad: u32,
}

// 2D affine matrix `[a, b, c, d, tx, ty]` packed into two vec4<f32>:
//   row0 = (a, c, tx, 0.0)   -> x' = a*x + c*y + tx
//   row1 = (b, d, ty, 0.0)   -> y' = b*x + d*y + ty
struct Affine2D {
    row0: vec4<f32>,
    row1: vec4<f32>,
}

@group(0) @binding(0) var<uniform> level: LevelUniform;
@group(0) @binding(1) var<storage, read> level_nodes: array<u32>;
@group(0) @binding(2) var<storage, read> parent_indices: array<u32>;
@group(0) @binding(3) var<storage, read> local_transforms: array<Affine2D>;
@group(0) @binding(4) var<storage, read> local_bounds: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> world_transforms: array<Affine2D>;
@group(0) @binding(6) var<storage, read_write> world_bounds: array<vec4<f32>>;

const ROOT_PARENT: u32 = 0xffffffffu;

fn concat_affine(p: Affine2D, l: Affine2D) -> Affine2D {
    let pa = p.row0.x;
    let pc = p.row0.y;
    let ptx = p.row0.z;
    let pb = p.row1.x;
    let pd = p.row1.y;
    let pty = p.row1.z;

    let la = l.row0.x;
    let lc = l.row0.y;
    let ltx = l.row0.z;
    let lb = l.row1.x;
    let ld = l.row1.y;
    let lty = l.row1.z;

    return Affine2D(
        vec4<f32>(pa * la + pc * lb, pa * lc + pc * ld, pa * ltx + pc * lty + ptx, 0.0),
        vec4<f32>(pb * la + pd * lb, pb * lc + pd * ld, pb * ltx + pd * lty + pty, 0.0),
    );
}

fn transform_aabb(m: Affine2D, b: vec4<f32>) -> vec4<f32> {
    let x0 = b.x;
    let y0 = b.y;
    let x1 = b.z;
    let y1 = b.w;

    let a = m.row0.x;
    let c = m.row0.y;
    let tx = m.row0.z;
    let bb = m.row1.x;
    let d = m.row1.y;
    let ty = m.row1.z;

    let p00 = vec2<f32>(a * x0 + c * y0 + tx, bb * x0 + d * y0 + ty);
    let p10 = vec2<f32>(a * x1 + c * y0 + tx, bb * x1 + d * y0 + ty);
    let p01 = vec2<f32>(a * x0 + c * y1 + tx, bb * x0 + d * y1 + ty);
    let p11 = vec2<f32>(a * x1 + c * y1 + tx, bb * x1 + d * y1 + ty);

    let lo = min(min(p00, p10), min(p01, p11));
    let hi = max(max(p00, p10), max(p01, p11));
    return vec4<f32>(lo.x, lo.y, hi.x, hi.y);
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let idx = gid.x;
    if (idx >= level.node_count) {
        return;
    }
    let node_id = level_nodes[level.node_offset + idx];
    if (node_id >= level.total_nodes) {
        return;
    }
    let local_m = local_transforms[node_id];
    let parent = parent_indices[node_id];
    var world_m = local_m;
    if (parent != ROOT_PARENT && parent < level.total_nodes) {
        world_m = concat_affine(world_transforms[parent], local_m);
    }
    world_transforms[node_id] = world_m;
    world_bounds[node_id] = transform_aabb(world_m, local_bounds[node_id]);
}
