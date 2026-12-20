//! Decode the kernel's lossless HEVC I_PCM still-image subset.
//! The GPU sidecar can include this decoder without the HEIC writer.

#[cfg(feature = "heic-decode")]
pub(crate) use futureox_design_formats::heic::{decode_ipcm, ipcm};

#[cfg(not(feature = "heic-decode"))]
pub(crate) struct DecodedHeic {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub icc: Option<Vec<u8>>,
}

#[cfg(not(feature = "heic-decode"))]
pub(crate) const DISABLED: &str = "HEIC decoding is disabled in this kernel build";

#[cfg(not(feature = "heic-decode"))]
pub(crate) fn require_decoder_for_uri(uri: Option<&str>) -> Result<(), String> {
    use crate::raster_import::{RasterKind, declared_kind};
    if uri.and_then(declared_kind) == Some(RasterKind::Heic) {
        return Err(DISABLED.into());
    }
    Ok(())
}

#[cfg(not(feature = "heic-decode"))]
pub(crate) fn decode_ipcm(_bytes: &[u8]) -> Result<DecodedHeic, String> {
    Err(DISABLED.into())
}
