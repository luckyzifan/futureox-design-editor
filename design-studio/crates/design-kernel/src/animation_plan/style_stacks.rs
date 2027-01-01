//! Smart Animate operates on matching layers. Fade unmatched styles on the
//! layer itself so its geometry and descendants keep their own animation.
use crate::{
    animation::{Pose, effects_compatible, paints_compatible, strokes_compatible},
    scene::Effect,
};

pub(super) fn align(from: &mut Pose, to: &mut Pose, t: f64) {
    align_stack(
        &mut from.fills,
        &mut to.fills,
        t,
        paints_compatible,
        |p, k| p.opacity *= k,
    );
    align_stack(
        &mut from.strokes,
        &mut to.strokes,
        t,
        strokes_compatible,
        |s, k| s.paint.opacity *= k,
    );
    align_stack(
        &mut from.effects,
        &mut to.effects,
        t,
        effects_compatible,
        fade_effect,
    );
}

fn align_stack<T: Clone>(
    from: &mut Vec<T>,
    to: &mut Vec<T>,
    t: f64,
    compatible: fn(&[T], &[T]) -> bool,
    fade: fn(&mut T, f64),
) {
    if from.len() == to.len() {
        // Preserve the existing discrete fallback for incompatible peers.
        if !compatible(from, to) {
            from.clone_from(to);
        }
        return;
    }
    // Springs can travel beyond either endpoint. Clamp only the changed
    // stack, leaving motion and the other sections free to overshoot.
    if t <= 0. {
        to.clone_from(from);
        return;
    }
    if t >= 1. {
        from.clone_from(to);
        return;
    }

    // Interpolate matching slots normally. Once the stacks diverge, keep
    // each remaining run in authored order and pair it with neutral copies.
    let common = (0..from.len().min(to.len()))
        .take_while(|&i| compatible(&from[i..=i], &to[i..=i]))
        .count();
    if from.len() + to.len() - common > crate::capacity::paint_stack_limit() {
        // Both documents fit individually. Fade through neutral at halfway
        // when their unmatched runs cannot coexist under the host limit.
        let (active, other) = if t < 0.5 { (from, to) } else { (to, from) };
        for item in &mut active[common..] {
            fade(item, (1. - 2. * t).abs());
        }
        other.truncate(common);
        other.extend_from_slice(&active[common..]);
        return;
    }
    let neutral = |item: &T| {
        let mut copy = item.clone();
        fade(&mut copy, 0.);
        copy
    };
    let incoming = to.split_off(common);
    to.extend(from[common..].iter().map(neutral));
    from.extend(incoming.iter().map(neutral));
    to.extend(incoming);
}

fn fade_effect(effect: &mut Effect, k: f64) {
    // Shadows, noise and shaders use opacity. Filters use their physical
    // strengths directly, so zero opacity alone still produces a full blur.
    effect.opacity *= k;
    match effect.kind.as_str() {
        "blur" | "gaussian-blur" | "motion-blur" | "background-blur" | "glass" => {
            effect.radius *= k
        }
        "texture" if effect.texture.is_some() => effect.radius *= k,
        _ => {}
    }
    if effect.kind == "glass" {
        effect.amount *= k;
    }
    if let Some(glass) = &mut effect.glass {
        glass.refraction *= k;
        glass.dispersion *= k;
        glass.light_intensity *= k;
    }
    if let Some(zoom) = &mut effect.zoom_blur {
        zoom.amount *= k;
    }
    if let Some(controls) = &mut effect.color_controls {
        controls.brightness *= k;
        controls.hue *= k;
        controls.contrast = 1. + (controls.contrast - 1.) * k;
        controls.saturation = 1. + (controls.saturation - 1.) * k;
    }
}
