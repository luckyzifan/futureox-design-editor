use futureox_design_kernel::{gpu::GpuNode, scene::Effect};

/// A visible Glass effect keeps its body silhouette for outer shadows even
/// when its hidden fill leaves the rendered interior alpha transparent.
pub(crate) fn casts_glass_shadow_silhouette(n: &GpuNode) -> bool {
    n.effects
        .iter()
        .any(|effect| effect.visible && effect.kind == "glass")
}

/// True when the outer shadow may be knocked out by authored fill geometry
/// instead of the rendered layer alpha. Mirrors the CPU `geometric_knockout`
/// gate in `renderer.rs`, including its "no layer filter first" restriction.
pub(crate) fn geometric_shadow(
    n: &GpuNode,
    fx: &Effect,
    inner: bool,
    silhouette_blurred: bool,
) -> bool {
    geometric_shadow_gate(
        inner,
        &fx.kind,
        fx.shadow_knockout,
        fx.show_shadow_behind_node,
        silhouette_blurred,
        n.shadow_paint_alpha.is_some(),
        n.fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.),
        casts_glass_shadow_silhouette(n),
    )
}
pub(crate) fn geometric_shadow_gate(
    inner: bool,
    kind: &str,
    shadow_knockout: bool,
    show_shadow_behind_node: Option<bool>,
    silhouette_blurred: bool,
    paint_alpha_recovered: bool,
    has_visible_fill: bool,
    glass_silhouette: bool,
) -> bool {
    !inner
        && kind == "shadow"
        && shadow_knockout
        && !silhouette_blurred
        && !paint_alpha_recovered
        && ((show_shadow_behind_node == Some(false) && has_visible_fill)
            || (glass_silhouette && show_shadow_behind_node != Some(true)))
}
