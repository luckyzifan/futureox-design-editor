use crate::scene::{Effect, Node};

/// A visible Glass effect keeps its body silhouette for outer shadows even
/// when its hidden fill leaves the rendered interior alpha transparent.
pub(crate) fn casts_silhouette(node: &Node) -> bool {
    node.effects
        .iter()
        .any(|effect| effect.visible && effect.kind == "glass")
}

pub(crate) fn shadow_casts_silhouette(node: &Node, effect: &Effect) -> bool {
    effect.kind == "shadow" && casts_silhouette(node)
}

/// Resolve the outer-shadow geometry gate and the glass-only cast fallback.
/// Returns `(geometric_knockout, glass_cast)`.
pub(crate) fn shadow_cast(
    node: &Node,
    effect: &Effect,
    inner: bool,
    knock_out: bool,
    silhouette_blurred: bool,
    paint_alpha: f32,
) -> (bool, bool) {
    let glass = shadow_casts_silhouette(node, effect);
    let geometric = knock_out
        && !inner
        && !silhouette_blurred
        && paint_alpha == 1.
        && ((effect.show_shadow_behind_node == Some(false) && node.has_visible_fill())
            || (glass && effect.show_shadow_behind_node != Some(true)));
    (geometric, glass && (geometric || !knock_out))
}
