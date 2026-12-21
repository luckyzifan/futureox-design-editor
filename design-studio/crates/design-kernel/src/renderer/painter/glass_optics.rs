use super::{Painter, Pixel, Rect, Surface, Transform};

impl Painter<'_> {
    pub(super) fn glass_state(
        &self,
        fx: &crate::scene::Effect,
    ) -> Result<(Option<crate::scene::GlassParameters>, Option<Pixel>), String> {
        Ok((
            fx.evaluated_glass(),
            fx.glass_tint(self.doc.color_management)?,
        ))
    }

    pub(super) fn glass_fallback(
        &self,
        backdrop: &Surface,
        mask: &Surface,
        fx: &crate::scene::Effect,
        scale: f64,
        node: &crate::scene::Node,
        tint: Option<Pixel>,
    ) -> Result<Surface, String> {
        let matrix = self
            .prepared
            .get(&node.id)
            .map_or(Transform::default(), |p| p.matrix);
        let center = matrix.point(crate::math::Point::new(node.width * 0.5, node.height * 0.5));
        let material =
            crate::material::GlassMaterial::new(fx, scale).with_center([center.x, center.y]);
        if tint.is_none() {
            crate::effects::glass_unmasked(backdrop, mask, material, self.compatible)
        } else {
            crate::effects::glass_unmasked_tinted(backdrop, mask, material, self.compatible, tint)
        }
    }

    pub(super) fn glass_plane(
        &self,
        backdrop: &Surface,
        shape: crate::optics::GlassShape,
        matrix: Transform,
        glass: &crate::scene::GlassParameters,
        sample: Option<usize>,
        tint: Option<Pixel>,
    ) -> Result<Surface, String> {
        crate::optics::render_with_tint_and_raster(
            backdrop,
            shape,
            matrix,
            glass,
            crate::optics::GlassRenderOptions {
                sample,
                linear: !self.compatible,
                software: self.profile.is_software(),
                tint,
            },
        )
    }

    pub(super) fn glass_captured(
        &self,
        backdrop: &Surface,
        replay: &crate::glass_capture::Replay,
        shape: crate::optics::GlassShape,
        matrix: Transform,
        glass: &crate::scene::GlassParameters,
        sample_and_tint: (usize, Option<Pixel>),
    ) -> Result<Surface, String> {
        crate::optics::render_captured_tint_with_raster(
            backdrop,
            replay,
            shape,
            matrix,
            glass,
            self.viewport,
            crate::optics::GlassCaptureOptions {
                sample: sample_and_tint.0,
                software: self.profile.is_software(),
                tint: sample_and_tint.1,
            },
        )
    }

    pub(super) fn glass_region(
        &self,
        backdrop: &Surface,
        bounds: (Rect, Rect),
        shape: crate::optics::GlassShape,
        matrix: Transform,
        glass: &crate::scene::GlassParameters,
        tint: Option<Pixel>,
    ) -> Result<Surface, String> {
        if tint.is_none() {
            return crate::optics::render_region_with_raster(
                backdrop,
                bounds.0,
                bounds.1,
                shape,
                matrix,
                glass,
                None,
                !self.compatible,
                false,
            );
        }
        crate::optics::render_region_with_tint_and_raster(
            backdrop,
            bounds.0,
            bounds.1,
            shape,
            matrix,
            glass,
            crate::optics::GlassRenderOptions {
                sample: None,
                linear: !self.compatible,
                software: false,
                tint,
            },
        )
    }
}
