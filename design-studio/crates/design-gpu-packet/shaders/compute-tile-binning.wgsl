// GPU-driven 16x16 screen-space tile binning pass.
// Projects each visible primitive's GPU-propagated world AABB through the active
// camera and atomically bins intersecting primitive IDs into per-tile lists.
// Any tile exceeding `max_per_tile` sets the last count word (a sticky bit) so
// the host can fall back cleanly to the exact renderer rather than drop layers.

struct BinCamera {
    // screen = (world - cam_xy) * zoom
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

struct ScenePrimitive {
    // x = node_id, y = kind (0 = solid rounded rect, 1 = quadratic Bezier Slug glyph),
    // z = curve_offset, w = curve_count
    header: vec4<u32>,
    // Straight-alpha linear/sRGB fill color RGBA in [0, 1].
    color: vec4<f32>,
    // x = corner_radius (local units), y = opacity, z = flags (bit 0 = visible), w = unused
    style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> cam: BinCamera;
@group(0) @binding(1) var<storage, read> primitives: array<ScenePrimitive>;
@group(0) @binding(2) var<storage, read> world_bounds: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> tile_counts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> tile_entries: array<u32>;

const TILE_SIZE: f32 = 16.0;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let prim_idx = gid.x;
    if (prim_idx >= cam.prim_count) {
        return;
    }
    let prim = primitives[prim_idx];
    if ((u32(prim.style.z) & 1u) == 0u || prim.color.w <= 0.0 || prim.style.y <= 0.0) {
        return;
    }
    let wb = world_bounds[prim.header.x];
    // Expand by 1px for anti-aliasing coverage along edges.
    let sx0 = (wb.x - cam.cam_x) * cam.zoom - 1.0;
    let sy0 = (wb.y - cam.cam_y) * cam.zoom - 1.0;
    let sx1 = (wb.z - cam.cam_x) * cam.zoom + 1.0;
    let sy1 = (wb.w - cam.cam_y) * cam.zoom + 1.0;

    if (sx1 <= 0.0 || sy1 <= 0.0 || sx0 >= f32(cam.width) || sy0 >= f32(cam.height)) {
        return;
    }

    let tx0 = u32(clamp(floor(sx0 / TILE_SIZE), 0.0, f32(cam.tiles_x - 1u)));
    let ty0 = u32(clamp(floor(sy0 / TILE_SIZE), 0.0, f32(cam.tiles_y - 1u)));
    let tx1 = u32(clamp(floor(max(sx1 - 0.001, 0.0) / TILE_SIZE), 0.0, f32(cam.tiles_x - 1u)));
    let ty1 = u32(clamp(floor(max(sy1 - 0.001, 0.0) / TILE_SIZE), 0.0, f32(cam.tiles_y - 1u)));

    for (var ty: u32 = ty0; ty <= ty1; ty = ty + 1u) {
        for (var tx: u32 = tx0; tx <= tx1; tx = tx + 1u) {
            let tile_id = ty * cam.tiles_x + tx;
            let slot = atomicAdd(&tile_counts[tile_id], 1u);
            if (slot < cam.max_per_tile) {
                tile_entries[tile_id * cam.max_per_tile + slot] = prim_idx;
            } else {
                // A count of excess hits could wrap back to zero on dense scenes.
                atomicStore(&tile_counts[cam.tiles_x * cam.tiles_y], 1u);
            }
        }
    }
}
