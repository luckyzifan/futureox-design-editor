use super::Engine;

impl Engine {
    /// Rendering-side glyph-origin quantisation (Sketch's
    /// `allowFontSubpixelQuantization` counterpart). Default off; toggling
    /// does not bump the content revision because layout and caret geometry
    /// keep the shaped fractional grid — hosts opt in per presentation.
    pub fn set_text_quantization(&mut self, on: bool) {
        if self.fonts.glyph_origin_quantization() != on {
            // Rich runs have already materialized their styled glyph paths
            // as derived vector children. Clearing path caches alone cannot
            // regenerate those children. Restart only the static derived
            // document from its immutable authored source; normal layout and
            // caret geometry use the same unchanged authored metrics.
            if self.animation_sample.is_none() && self.text_base.is_some()
                && let Some(source) = self.source_doc.clone()
            {
                self.doc = Some(source);
                self.text_base = None;
                self.layout_dirty = true;
                self.layout_noop_verified = false;
                self.resolved_asset_page = None;
                self.pending_layout = None;
                self.evict_document_caches();
            }
            self.pose_prefix = None;
            self.clear_settled_cuts();
            // Quantisation changes glyph pixels without bumping the content
            // revision, so older paths and frames cannot be recalled.
            self.exact_viewports.clear();
            self.pan_tiles.clear();
            self.settled_off_bucket_exact = None;
            self.tiled = None;
            self.paths.clear();
            self.line_basis.clear();
            self.camera_prepare = None;
            self.pending_camera = None;
            self.cpu_geometry.clear();
            self.pending_cpu_geometry = None;
            self.world_support = None;
            self.page_support = None;
            self.page_projection.clear();
        }
        self.fonts.set_glyph_origin_quantization(on);
    }
}
