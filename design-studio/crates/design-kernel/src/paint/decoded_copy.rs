//! Per-band copies of a decoded-bitmap sampler.
use super::{SampleImage, Sampler};
use std::sync::Arc;

impl Sampler {
    /// Whether every texel of this paint is decoded and read-only.
    pub(crate) fn decoded_bitmap(&self) -> bool {
        matches!(self.image, Some(SampleImage::Surface(_)))
    }

    /// An equal sampler for one scanline helper band. A decoded bitmap never
    /// changes while it is sampled, so each band owns a copy instead of
    /// sharing one. Streamed source rows keep their cache on the calling
    /// thread and return `None`.
    pub(crate) fn decoded_copy(&self) -> Option<Self> {
        let image = match &self.image {
            Some(SampleImage::Surface(surface)) => SampleImage::Surface(Arc::clone(surface)),
            _ => return None,
        };
        Some(Self {
            linear_sampling: self.linear_sampling,
            sketch_cover_fill_footprint: self.sketch_cover_fill_footprint,
            sketch_png_footprint: self.sketch_png_footprint,
            sketch_png_raster_size: self.sketch_png_raster_size,
            encoded_texels: self.encoded_texels,
            image_coordinates: self.image_coordinates.clone(),
            kind: self.kind.clone(),
            base: self.base,
            stops: self.stops.clone(),
            byte_stops: self.byte_stops.clone(),
            image: Some(image),
            opacity: self.opacity,
            gradient_coordinates: self.gradient_coordinates.clone(),
            color_ramp: self.color_ramp.clone(),
            mesh_sampler: self.mesh_sampler.clone(),
            shader: self.shader.clone(),
            shader_inverse: self.shader_inverse,
            shader_size: self.shader_size,
            adjust: self.adjust,
            rotated_windows: self.rotated_windows.clone(),
        })
    }
}
