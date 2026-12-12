//! Canonical four-sample rotated-grid offsets shared by the CPU rasterizer,
//! analytic GPU coverage, and every export pass. Relocated to the foundation
//! leaf crate so raster/coverage code can compile independently of the kernel.

pub const SAMPLE_OFFSETS: [(f64, f64); 4] = [
    (0.375, 0.125),
    (0.875, 0.375),
    (0.125, 0.625),
    (0.625, 0.875),
];
