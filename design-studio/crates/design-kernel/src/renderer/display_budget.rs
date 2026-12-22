use super::COMPOSITING_BYTES;

pub(super) fn display_pressure(error: &str) -> bool {
    error == "Compositing memory budget exceeded"
        || error == "Combined filter dependency halo exceeds 2048 device pixels"
        || error == "Combined zoom source dependency halo exceeds 2048 device pixels"
        || error == "Zoom source filter halo exceeds 2048 device pixels"
        || error == "Frame compositing work budget exceeded"
        || error.starts_with("Gaussian sigma must be in")
        || error == "Sketch progressive blur sigma must be in [0,512]"
        || error == "Progressive background blur sigma must be in [0, 512]"
        || error == "Layer surface exceeds 16 million pixels"
}

/// One live surface on the degraded display path. Eight of them have to fit
/// in the compositing ledger (target, layer, and filter scratch). A single
/// 16-million-pixel surface would consume the whole 256 MiB by itself.
pub(super) fn display_surface_pixel_cap() -> u64 {
    let slot = std::mem::size_of::<crate::blend::Pixel>().max(1);
    ((COMPOSITING_BYTES / (8 * slot)) as u64).min(16_000_000)
}
