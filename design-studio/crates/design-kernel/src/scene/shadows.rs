use super::{Effect, Node, Point, Transform, effect_paint_offset, has_blended_outer_shadow};

impl Node {
    pub(crate) fn knock_out_outer_shadow(&self, effect: &Effect) -> bool {
        // Sketch draws text's blurred coverage behind a second draw of the
        // glyphs. The glyph's source-over already covers the shadow at its
        // edge. Applying shape knockout there a second time thins the glow.
        if self.paints_text() || effect.kind != "shadow" {
            return false;
        }
        // Sketch renders an outer shadow on a translucent container/symbol
        // instance behind the translucent composite without knocking out the
        // shadow interior (#4657). Explicit Figma `showShadowBehindNode: false`
        // and non-Sketch shadows (`!effect.shadow_knockout`) stay unchanged.
        if self.opacity < 1.
            && !self.render_children().is_empty()
            && effect.shadow_knockout
            && effect.show_shadow_behind_node.is_none()
        {
            return false;
        }
        effect.shadow_knockout
            || (effect.show_shadow_behind_node == Some(false)
                && (self.has_visible_fill() || crate::glass_shadow::casts_silhouette(self)))
    }
    pub(crate) fn effect_paint_offset(&self, effect: &Effect, matrix: Transform) -> Point {
        effect_paint_offset(matrix, effect)
    }

    pub(crate) fn has_blended_outer_shadow(&self) -> bool {
        has_blended_outer_shadow(self.mask, &self.effects)
    }

    /// Sketch translucent containers/symbol instances with a Sketch outer shadow
    /// draw that shadow behind the translucent layer rather than compositing
    /// opaque children over the shadow before applying layer opacity (#4657).
    pub(crate) fn separates_translucent_container_shadow(&self) -> bool {
        if self.mask || self.opacity >= 1. || self.render_children().is_empty() {
            return false;
        }
        let mut saw_sketch_shadow = false;
        let mut saw_any = false;
        for fx in &self.effects {
            if !fx.visible {
                continue;
            }
            if fx.kind == "shadow" {
                saw_any = true;
                if fx.shadow_knockout && fx.show_shadow_behind_node.is_none() {
                    saw_sketch_shadow = true;
                }
            } else if saw_any
                && matches!(
                    fx.kind.as_str(),
                    "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                )
            {
                return false;
            }
        }
        saw_sketch_shadow
    }

    pub(crate) fn separates_outer_shadows(&self) -> bool {
        self.has_blended_outer_shadow() || self.separates_translucent_container_shadow()
    }

    fn paints_text(&self) -> bool {
        self.kind == "text" || self.derived_text_paint
    }

    pub(crate) fn text_shadow_radius(&self, effect: &Effect, scale: f64) -> f64 {
        let radius = effect.blur_radius() * scale;
        if self.paints_text()
            && effect.kind == "shadow"
            && effect.shadow_knockout
            && effect.spread == 0.
        {
            return Self::knockout_text_radius(radius);
        }
        radius
    }

    /// Native text has a tighter glow, easing in a shoulder as it widens.
    pub(crate) fn knockout_text_radius(radius: f64) -> f64 {
        if !(3. ..=96.).contains(&radius) {
            return radius;
        }
        radius * 0.88 + 0.9 * ((radius - 8.) / 7.).clamp(0., 1.)
    }

    /// Alpha of a simple, uniformly painted outline, for Sketch's shadow
    /// silhouette. Complex layers use their rendered alpha as before.
    pub(crate) fn shadow_paint_alpha(&self) -> f32 {
        if !self.render_children().is_empty()
            || self.mask
            || self.clip
            || crate::individual_stroke::node_has_visible_stroke(self)
            || self
                .effects
                .iter()
                .any(|effect| effect.visible && effect.kind != "shadow")
        {
            return 1.;
        }
        let mut fills = self
            .fills
            .iter()
            .filter(|paint| paint.visible && paint.opacity > 0.);
        let Some(paint) = fills.next() else {
            return 1.;
        };
        if paint.kind != "solid" || paint.blend != "normal" || fills.next().is_some() {
            return 1.;
        }
        crate::color::parse(&paint.color, crate::color::ColorSpace::Srgb)
            .ok()
            .map(|(_, _, alpha)| (alpha * paint.opacity) as f32)
            .filter(|alpha| *alpha >= 1. / 255.)
            .unwrap_or(1.)
    }
}
