//! Deterministic, absolute-time animation sampling shared by native and Wasm.
//! Cubic timing: https://www.w3.org/TR/css-easing-1/
//! Transform decomposition: https://www.w3.org/TR/css-transforms-1/#interpolation-of-2d-matrices
//! Springs solve m*x'' + c*x' + k*(x-1) = 0 analytically; no frame-step drift.
use crate::{
    math::Transform,
    scene::{Document, Effect, Network, Node, Paint, Stroke},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const MOTION_TRACKS_SCHEMA: u32 = 40;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum MotionNodeSample {
    PathTrim([f64; 2]),
    Text(crate::animation_text::Sample),
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Default)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Easing {
    #[default]
    Linear,
    Named {
        name: String,
    },
    Hold,
    Cubic {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Spring {
        mass: f64,
        stiffness: f64,
        damping: f64,
        #[serde(default)]
        velocity: f64,
    },
}
impl Easing {
    pub fn validate(&self) -> Result<(), String> {
        let valid = match *self {
            Easing::Named { ref name } => Self::named_curve(name, 0.5).is_some(),
            Self::Linear | Self::Hold => true,
            Self::Cubic { x1, y1, x2, y2 } => {
                [x1, x2]
                    .iter()
                    .all(|v| v.is_finite() && (0. ..=1.).contains(v))
                    && [y1, y2].iter().all(|v| v.is_finite() && v.abs() <= 10.)
            }
            Self::Spring {
                mass,
                stiffness,
                damping,
                velocity,
            } => {
                mass.is_finite()
                    && (0.0001..=1000.).contains(&mass)
                    && stiffness.is_finite()
                    && (0.01..=1e6).contains(&stiffness)
                    && damping.is_finite()
                    && (0. ..=1e5).contains(&damping)
                    && velocity.is_finite()
                    && velocity.abs() <= 10000.
            }
        };
        if valid {
            Ok(())
        } else {
            Err("Invalid animation easing".into())
        }
    }
    pub fn named_curve(curve: &str, t: f64) -> Option<f64> {
        let result = match curve {
            "ease-in-sine" => 1. - (t * std::f64::consts::PI / 2.).cos(),
            "ease-out-sine" => (t * std::f64::consts::PI / 2.).sin(),
            "ease-in-out-sine" => -((t * std::f64::consts::PI).cos() - 1.) / 2.,
            "ease-in-quad" => t * t,
            "ease-out-quad" => 1. - (1. - t) * (1. - t),
            "ease-in-out-quad" => {
                if t < 0.5 {
                    2. * t * t
                } else {
                    1. - (-2. * t + 2.).powi(2) / 2.
                }
            }
            "ease-in-cubic" => t * t * t,
            "ease-out-cubic" => 1. - (1. - t).powi(3),
            "ease-in-out-cubic" => {
                if t < 0.5 {
                    4. * t * t * t
                } else {
                    1. - (-2. * t + 2.).powi(3) / 2.
                }
            }
            "ease-in-quart" => t.powi(4),
            "ease-out-quart" => 1. - (1. - t).powi(4),
            "ease-in-out-quart" => {
                if t < 0.5 {
                    8. * t.powi(4)
                } else {
                    1. - (-2. * t + 2.).powi(4) / 2.
                }
            }
            "ease-in-quint" => t.powi(5),
            "ease-out-quint" => 1. - (1. - t).powi(5),
            "ease-in-out-quint" => {
                if t < 0.5 {
                    16. * t.powi(5)
                } else {
                    1. - (-2. * t + 2.).powi(5) / 2.
                }
            }
            "ease-in-expo" => {
                if t == 0. {
                    0.
                } else {
                    (2.0f64).powf(10. * t - 10.)
                }
            }
            "ease-out-expo" => {
                if t == 1. {
                    1.
                } else {
                    1. - (2.0f64).powf(-10. * t)
                }
            }
            "ease-in-out-expo" => {
                if t == 0. {
                    0.
                } else if t == 1. {
                    1.
                } else if t < 0.5 {
                    (2.0f64).powf(20. * t - 10.) / 2.
                } else {
                    (2. - (2.0f64).powf(-20. * t + 10.)) / 2.
                }
            }
            "ease-in-circ" => 1. - (1. - t * t).sqrt(),
            "ease-out-circ" => (1. - (t - 1.).powi(2)).sqrt(),
            "ease-in-out-circ" => {
                if t < 0.5 {
                    (1. - (1. - 4. * t * t).sqrt()) / 2.
                } else {
                    ((1. - (-2. * t + 2.).powi(2)).sqrt() + 1.) / 2.
                }
            }
            _ => return None,
        };
        Some(result)
    }

    pub fn sample(&self, progress: f64, duration_ms: f64) -> f64 {
        if progress <= 0. {
            return 0.;
        }
        if progress >= 1. {
            return 1.;
        }
        // Named preset curves route through the Penner equation library.
        if let Easing::Named { ref name } = *self {
            if let Some(v) = Self::named_curve(name, progress) {
                return v;
            }
        }
        match *self {
            Self::Named { .. } => progress,
            Self::Linear => progress,
            Self::Hold => 0.,
            Self::Cubic { x1, y1, x2, y2 } => {
                let curve = |a: f64, b: f64, t: f64| {
                    let q = 1. - t;
                    3. * q * q * t * a + 3. * q * t * t * b + t * t * t
                };
                let (mut lo, mut hi) = (0., 1.);
                for _ in 0..48 {
                    let t = (lo + hi) * 0.5;
                    if curve(x1, x2, t) < progress {
                        lo = t
                    } else {
                        hi = t
                    }
                }
                curve(y1, y2, (lo + hi) * 0.5)
            }
            Self::Spring {
                mass,
                stiffness,
                damping,
                velocity,
            } => {
                let seconds = duration_ms / 1000.;
                if !(seconds.is_finite() && seconds > 0.) {
                    return 1.;
                }
                let omega = (stiffness / mass).sqrt();
                let zeta = damping / (2. * (stiffness * mass).sqrt());
                let curve = |t: f64| {
                    let displacement = if (zeta - 1.).abs() < 1e-7 {
                        (-1. + (velocity - omega) * t) * (-omega * t).exp()
                    } else if zeta < 1. {
                        let wd = omega * (1. - zeta * zeta).sqrt();
                        (-omega * zeta * t).exp()
                            * (-(wd * t).cos() + (velocity - zeta * omega) / wd * (wd * t).sin())
                    } else {
                        let q = (zeta * zeta - 1.).sqrt();
                        let r1 = -omega / (zeta + q);
                        let r2 = -omega * (zeta + q);
                        let a = (velocity + r2) / (r1 - r2);
                        a * (r1 * t).exp() + (-1. - a) * (r2 * t).exp()
                    };
                    1. + displacement
                };
                // Spring physics has not necessarily settled when the fixed
                // segment duration ends; forcing 1.0 at progress==1 teleported
                // the layer (Figma Slow jumped +30px on the last frame). Add
                // the missing end offset linearly so the curve stays continuous
                // through the final sample and still lands exactly on the target.
                let end = curve(seconds);
                curve(progress * seconds) + progress * (1. - end)
            }
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pose {
    pub kind: String,
    pub transform: Transform,
    pub width: f64,
    pub height: f64,
    pub opacity: f64,
    pub radii: [f64; 4],
    pub smoothing: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arc: Option<crate::scene::EllipseArc>,
    #[serde(default, skip_serializing_if = "crate::authoring_shapes::is_zero")]
    pub corner_radius: f64,
    pub fills: Vec<Paint>,
    pub strokes: Vec<Stroke>,
    pub effects: Vec<Effect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network: Option<std::sync::Arc<Network>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector_geometry: Option<std::sync::Arc<crate::vector_geometry::VectorGeometry>>,
    /// Main-axis auto-layout spacing. Absent keeps the node's static gap and
    /// does not reflow children; other layout fields stay on the node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_gap: Option<f64>,
}
impl From<&Node> for Pose {
    fn from(n: &Node) -> Self {
        Self {
            kind: n.kind.clone(),
            transform: n.transform,
            width: n.width,
            height: n.height,
            opacity: n.opacity,
            radii: n.radii,
            smoothing: n.smoothing,
            arc: n.arc,
            corner_radius: n.corner_radius,
            fills: n.fills.clone(),
            strokes: n.strokes.clone(),
            effects: n.effects.clone(),
            network: n.network.clone(),
            vector_geometry: n.vector_geometry.clone(),
            layout_gap: n
                .layout
                .as_ref()
                .filter(|layout| layout.mode != crate::layout::Flow::None)
                .map(|layout| layout.gap),
        }
    }
}
impl Pose {
    pub fn apply(&self, n: &mut Node) {
        n.transform = self.transform;
        n.width = self.width;
        n.height = self.height;
        n.opacity = self.opacity;
        n.radii = self.radii;
        n.smoothing = self.smoothing;
        n.arc = self.arc;
        n.corner_radius = self.corner_radius;
        n.fills = self.fills.clone();
        n.strokes = self.strokes.clone();
        n.effects = self.effects.clone();
        n.network = self.network.clone();
        n.vector_geometry = self.vector_geometry.clone();
        if let Some(gap) = self.layout_gap
            && let Some(layout) = n.layout.as_mut()
            && layout.mode != crate::layout::Flow::None
        {
            layout.gap = gap;
        }
    }
    fn validate(
        &self,
        base: &Node,
        color: Option<crate::color::ColorSettings>,
        schema_version: u32,
    ) -> Result<(), String> {
        crate::authoring_shapes::validate(
            &self.kind,
            self.arc,
            self.corner_radius,
            self.network.is_some(),
        )?;
        if self.kind != base.kind {
            return Err("Animation target kind changed; re-record its keyframes".into());
        }
        if let Some(gap) = self.layout_gap {
            let active = base
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None);
            if schema_version < 37 || !active || !gap.is_finite() || !(-1e5..=1e5).contains(&gap) {
                return Err(if schema_version < 37 {
                    "Animated auto-layout spacing requires schema 37".into()
                } else {
                    "Invalid animated layout spacing".into()
                });
            }
        }
        if self.transform.inverse().is_err()
            || self
                .transform
                .0
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1e7)
            || [self.width, self.height]
                .iter()
                .any(|v| !v.is_finite() || *v < 0.01 || *v > 1e7)
            || !self.opacity.is_finite()
            || !(0. ..=1.).contains(&self.opacity)
            || !self.smoothing.is_finite()
            || !(0. ..=1.).contains(&self.smoothing)
            || self
                .radii
                .iter()
                .any(|v| !v.is_finite() || *v < 0. || *v > 1e7)
            || self.fills.len() > 16
            || self.strokes.len() > 16
            || self.effects.len() > 16
        {
            return Err("Invalid animation pose".into());
        }
        for p in self
            .fills
            .iter()
            .chain(self.strokes.iter().map(|s| &s.paint))
        {
            p.validate_media_fill(schema_version)?;
            crate::color::pixel(color, &p.color, 1.)?;
            if !p.opacity.is_finite()
                || !(0. ..=1.).contains(&p.opacity)
                || !p.angle.is_finite()
                || p.angle.abs() > 1e7
                || !crate::blend::valid_mode(&p.blend)
                || !matches!(
                    p.kind.as_str(),
                    "solid"
                        | "linear"
                        | "radial"
                        | "angular"
                        | "diamond"
                        | "image"
                        | "mesh"
                        | "pattern"
                )
                || p.stops.len() > crate::scene::MAX_GRADIENT_STOPS
                || !matches!(p.fit.as_str(), "cover" | "contain" | "stretch")
            {
                return Err("Invalid animated paint".into());
            }
            crate::mesh_gradient::validate_paint_mesh(p, color)?;
            if p.kind == "image"
                && !p.image.as_ref().is_some_and(|uri| {
                    uri.len() <= 12 * 1024 * 1024
                        && crate::raster_import::has_embedded_image_prefix(uri)
                })
            {
                return Err(
                    "Animation images must use embedded PNG, JPEG, WebP, GIF, or TIFF data".into(),
                );
            }
            for stop in &p.stops {
                crate::color::pixel(color, &stop.color, 1.)?;
                if !stop.offset.is_finite() || !(0. ..=1.).contains(&stop.offset) {
                    return Err("Invalid animated gradient".into());
                }
            }
        }
        for e in &self.effects {
            e.validate_material()?;
            crate::color::pixel(color, &e.color, 1.)?;
            if !matches!(
                e.kind.as_str(),
                "blur"
                    | "background-blur"
                    | "glass"
                    | "shadow"
                    | "inner-shadow"
                    | "noise"
                    | "texture"
                    | "color-controls"
                    | "gaussian-blur"
                    | "motion-blur"
                    | "zoom-blur"
            ) || [e.radius, e.x, e.y, e.spread, e.amount, e.opacity]
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1e7)
                || !(0. ..=1000.).contains(&e.radius)
                || !(0. ..=1.).contains(&e.opacity)
            {
                return Err("Invalid animated effect".into());
            }
        }
        let mut probe = base.clone();
        self.apply(&mut probe);
        probe.validate_strokes()?;
        if let Some(geometry) = &self.vector_geometry {
            if self.kind != "vector" || self.network.is_some() {
                return Err("Invalid animated vector representation".into());
            }
            geometry.validate()?;
        }
        if let Some(n) = &self.network {
            if n.vertices.len() > 20000
                || n.edges.len() > 40000
                || n.vertices.iter().any(|v| {
                    !v.x.is_finite() || !v.y.is_finite() || v.x.abs() > 1e7 || v.y.abs() > 1e7
                })
                || n.edges.iter().any(|e| {
                    [e.c1, e.c2]
                        .into_iter()
                        .flatten()
                        .any(|p| !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7)
                })
            {
                return Err("Invalid animated vector".into());
            }
            n.paths()?;
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Keyframe {
    pub time_ms: f64,
    pub value: Pose,
    #[serde(default)]
    pub easing: Easing,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub node_id: String,
    pub keyframes: Vec<Keyframe>,
    #[serde(default)]
    pub rotation_turns: i32,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Once,
    Loop,
    Alternate,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub name: String,
    pub page_id: String,
    pub duration_ms: f64,
    #[serde(default)]
    pub delay_ms: f64,
    #[serde(default)]
    pub repeat: Repeat,
    pub tracks: Vec<Track>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion: Option<MotionTracks>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MotionTracks {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub path_trims: Vec<crate::animation_path_trim::PathTrimTrack>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub text_animations: Vec<crate::animation_text::TextAnimation>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub audio_assets: BTreeMap<String, crate::animation_audio::AudioAsset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio: Vec<crate::animation_audio::AudioTrack>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub clip_id: String,
    pub time_ms: f64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleState {
    pub local_ms: f64,
    pub iteration: u64,
    pub finished: bool,
    pub changed_nodes: usize,
}

pub(crate) fn compatible(a: &Pose, b: &Pose) -> bool {
    let paints = |a: &[Paint], b: &[Paint]| {
        a.len() == b.len()
            && a.iter().zip(b).all(|(a, b)| {
                // A keyframe may toggle a fill's visibility. The sampled value
                // is a step at the next keyframe, not an incompatible pose.
                a.kind == b.kind
                    && a.blend == b.blend
                    && a.fit == b.fit
                    && a.image == b.image
                    && a.stops.len() == b.stops.len()
                    && a.mesh.as_ref().map(|m| (m.rows, m.columns, m.points.len()))
                        == b.mesh.as_ref().map(|m| (m.rows, m.columns, m.points.len()))
            })
    };
    let networks = match (&a.network, &b.network) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.fill_rule == b.fill_rule
                && a.vertices.len() == b.vertices.len()
                && a.edges.len() == b.edges.len()
                && a.vertices
                    .iter()
                    .zip(&b.vertices)
                    .all(|(a, b)| a.id == b.id)
                && a.edges.iter().zip(&b.edges).all(|(a, b)| {
                    a.id == b.id
                        && a.from == b.from
                        && a.to == b.to
                        && a.c1.is_some() == b.c1.is_some()
                        && a.c2.is_some() == b.c2.is_some()
                })
        }
        _ => false,
    };
    // A reflection keyframe is a continuous flip through a collapsed axis, so
    // the determinant sign may change inside one track. Paint/effect visibility
    // is likewise a sampled step instead of an incompatible topology.
    paints(&a.fills, &b.fills)
        && a.strokes.len() == b.strokes.len()
        && a.strokes.iter().zip(&b.strokes).all(|(a, b)| {
            a.align == b.align
                && a.start_marker == b.start_marker
                && a.end_marker == b.end_marker
                && a.cap == b.cap
                && a.join == b.join
                && a.dash == b.dash
                && a.width_profile == b.width_profile
                && paints(
                    std::slice::from_ref(&a.paint),
                    std::slice::from_ref(&b.paint),
                )
        })
        && a.effects.len() == b.effects.len()
        && a.effects.iter().zip(&b.effects).all(|(a, b)| {
            a.kind == b.kind
                && a.glass.is_some() == b.glass.is_some()
                && a.gradient_blur.as_ref().map(|g| g.smooth)
                    == b.gradient_blur.as_ref().map(|g| g.smooth)
                && a.texture.as_ref().map(|t| t.clip_to_shape)
                    == b.texture.as_ref().map(|t| t.clip_to_shape)
        })
        && networks
        && a.vector_geometry == b.vector_geometry
}
pub fn validate(doc: &Document) -> Result<(), String> {
    if let Some(system) = &doc.design_system {
        if !system.motion_text_styles.is_empty()
            && (doc.schema_version < MOTION_TRACKS_SCHEMA || system.motion_text_styles.len() > 64)
        {
            return Err("Text animation style budget or schema exceeded".into());
        }
        for (id, style) in &system.motion_text_styles {
            if id.is_empty()
                || id.len() > 128
                || style.name.trim().is_empty()
                || style.name.len() > 200
            {
                return Err("Invalid text animation style identity".into());
            }
            crate::animation_text::validate_effects(&style.effects)?;
        }
    }
    if doc.schema_version < 8 && crate::stroke::has_markers(doc) {
        return Err("Stroke markers require schema 8".into());
    }
    if doc.schema_version < 7
        && doc
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .any(|k| k.value.arc.is_some() || k.value.corner_radius != 0.)
    {
        return Err("Native shape authoring requires schema 7".into());
    }
    if doc.schema_version < 5
        && doc
            .animations
            .iter()
            .flat_map(|c| &c.tracks)
            .flat_map(|t| &t.keyframes)
            .flat_map(|k| &k.value.effects)
            .any(|e| e.glass.is_some() || e.texture.is_some())
    {
        return Err("Material parameters require schema 5".into());
    }
    if doc.animations.len() > 64 {
        return Err("Animation clip budget exceeded".into());
    }
    let mut ids = HashSet::new();
    let mut total = 0usize;
    let mut vertices = 0usize;
    let mut audio_chars = 0usize;
    for clip in &doc.animations {
        let has_motion = clip.motion.as_ref().is_some_and(|motion| {
            !motion.path_trims.is_empty()
                || !motion.text_animations.is_empty()
                || !motion.audio.is_empty()
        });
        if clip.id.is_empty()
            || clip.id.len() > 128
            || !ids.insert(&clip.id)
            || clip.name.len() > 200
            || !clip.duration_ms.is_finite()
            || !(1. ..=600000.).contains(&clip.duration_ms)
            || !clip.delay_ms.is_finite()
            || !(0. ..=600000.).contains(&clip.delay_ms)
            || (clip.tracks.is_empty() && !has_motion)
            || clip.tracks.len() > 1024
        {
            return Err("Invalid animation clip or work budget".into());
        }
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == clip.page_id)
            .ok_or("Animation page is missing")?;
        let mut descendants = HashSet::new();
        let mut pending = page.children.clone();
        while let Some(id) = pending.pop() {
            if descendants.insert(id.clone()) {
                let node = doc.nodes.get(&id).ok_or("Animation layer is missing")?;
                pending.extend(node.children.clone());
            }
        }
        if let Some(motion) = &clip.motion {
            if doc.schema_version < MOTION_TRACKS_SCHEMA
                || motion.path_trims.len() + motion.text_animations.len() > 1024
            {
                return Err("Motion tracks require schema 40 and a bounded track count".into());
            }
            audio_chars += crate::animation_audio::validate(
                &motion.audio_assets,
                &motion.audio,
                clip.duration_ms,
            )?;
            if audio_chars > 32 * 1024 * 1024 {
                return Err("Document motion audio budget exceeded".into());
            }
            let mut trimmed = HashSet::new();
            for track in &motion.path_trims {
                if !descendants.contains(&track.node_id) || !trimmed.insert(&track.node_id) {
                    return Err("Invalid or duplicate path trim target".into());
                }
                total += track.validate(
                    &doc.nodes[&track.node_id],
                    clip.tracks
                        .iter()
                        .find(|candidate| candidate.node_id == track.node_id),
                    clip.duration_ms,
                )?;
                if total > 16384 {
                    return Err("Animation keyframe budget exceeded".into());
                }
            }
            let mut styled = HashSet::new();
            for track in &motion.text_animations {
                if !descendants.contains(&track.node_id)
                    || doc.nodes[&track.node_id].kind != "text"
                    || !styled.insert(&track.node_id)
                {
                    return Err("Invalid or duplicate text animation target".into());
                }
                crate::animation_text::validate_effects(&track.effects)?;
                total += track.effects.len();
                if total > 16384 {
                    return Err("Animation keyframe budget exceeded".into());
                }
            }
        }
        let mut targets = HashSet::new();
        for track in &clip.tracks {
            let base = doc
                .nodes
                .get(&track.node_id)
                .ok_or("Animation target is missing")?;
            if !descendants.contains(&track.node_id)
                || !targets.insert(&track.node_id)
                || track.rotation_turns.unsigned_abs() > 16
                || track.keyframes.is_empty()
                || track.keyframes.len() > 256
            {
                return Err("Invalid animation track".into());
            }
            total += track.keyframes.len();
            if total > 16384 {
                return Err("Animation keyframe budget exceeded".into());
            }
            let mut previous = None;
            for key in &track.keyframes {
                if !key.time_ms.is_finite()
                    || key.time_ms < 0.
                    || key.time_ms > clip.duration_ms
                    || previous.is_some_and(|time| time >= key.time_ms)
                {
                    return Err("Animation keyframes must have unique increasing times".into());
                }
                previous = Some(key.time_ms);
                key.easing.validate()?;
                key.value
                    .validate(base, doc.color_management, doc.schema_version)?;
                if key.value.vector_geometry.is_some() && doc.schema_version < 16 {
                    return Err("Animated vector render geometry requires schema 16".into());
                }
                if let Some(n) = &key.value.network {
                    vertices += n.vertices.len() + n.edges.len();
                    if vertices > 1_000_000 {
                        return Err("Animated vector budget exceeded".into());
                    }
                }
                if !compatible(&track.keyframes[0].value, &key.value) {
                    return Err("Keyframes require matching paint, effect and vector topology; reflection changes need separate layers".into());
                }
            }
        }
    }
    Ok(())
}
fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}
fn clamp_finite(value: f64, lo: f64, hi: f64) -> f64 {
    if value.is_finite() {
        value.clamp(lo, hi)
    } else if value.is_sign_negative() {
        lo
    } else {
        hi
    }
}
fn color(a: &str, b: &str, t: f64, settings: Option<crate::color::ColorSettings>) -> String {
    if let Some(settings) = settings {
        let a = settings.parse(a, 1.).expect("validated animated color");
        let b = settings.parse(b, 1.).expect("validated animated color");
        let p = crate::blend::Pixel(std::array::from_fn(|i| {
            mix(f64::from(a.0[i]), f64::from(b.0[i]), t) as f32
        }));
        let rgb = p.rgb().map(|v| {
            if v.is_finite() {
                v.clamp(-65504., 65504.)
            } else {
                0.
            }
        });
        let alpha = if p.0[3].is_finite() {
            p.0[3].clamp(0., 1.)
        } else {
            0.
        };
        let space = if settings.uses_encoded_p3() {
            "display-p3"
        } else {
            "srgb-linear"
        };
        return format!(
            "color({space} {} {} {} / {})",
            rgb[0], rgb[1], rgb[2], alpha
        );
    }
    if a.starts_with("color(") || b.starts_with("color(") {
        let a = crate::color::pixel(None, a, 1.).expect("validated animated SDR color");
        let b = crate::color::pixel(None, b, 1.).expect("validated animated SDR color");
        let pixel = crate::blend::Pixel(std::array::from_fn(|i| {
            mix(f64::from(a.0[i]), f64::from(b.0[i]), t) as f32
        }));
        let rgb = pixel
            .rgb()
            .map(|v| if v.is_finite() { v.clamp(0., 1.) } else { 0. });
        let alpha = if pixel.0[3].is_finite() {
            pixel.0[3].clamp(0., 1.)
        } else {
            0.
        };
        return format!("color(srgb {} {} {} / {})", rgb[0], rgb[1], rgb[2], alpha);
    }
    let a = u32::from_str_radix(&a[1..], 16).expect("validated color");
    let b = u32::from_str_radix(&b[1..], 16).expect("validated color");
    let channels = [16, 8, 0].map(|shift| {
        mix(((a >> shift) & 255) as f64, ((b >> shift) & 255) as f64, t)
            .round()
            .clamp(0., 255.) as u32
    });
    format!("#{:02x}{:02x}{:02x}", channels[0], channels[1], channels[2])
}
fn transform_around_pivot(
    a: Transform,
    b: Transform,
    t: f64,
    turns: f64,
    pivot_a: [f64; 2],
    pivot_b: [f64; 2],
    pivot_out: [f64; 2],
) -> Transform {
    // Keep the vertical scale positive and carry a reflection in the signed
    // horizontal scale. A 1 → -1 flip then interpolates continuously through
    // a collapsed (but still invertible) x axis instead of snapping only at
    // the final sample. The canonical form reproduces the same endpoint
    // matrices: R(θ+π)·diag(-sx,-sy) = R(θ)·diag(sx,sy).
    let decompose = |m: Transform| {
        let [a, b, c, d, x, y] = m.0;
        let mut sx = a.hypot(b);
        let mut sy = (a * d - b * c) / sx;
        let mut angle = b.atan2(a);
        if sy < 0. {
            angle += std::f64::consts::PI;
            sx = -sx;
            sy = -sy;
        }
        [x, y, angle, sx, sy, (a * c + b * d) / (sx * sy)]
    };
    let da = decompose(a);
    let db = decompose(b);
    let tau = std::f64::consts::TAU;
    let mut delta = (db[2] - da[2] + std::f64::consts::PI).rem_euclid(tau) - std::f64::consts::PI;
    if delta == -std::f64::consts::PI {
        delta = std::f64::consts::PI;
    }
    let angle = da[2] + (delta + turns * tau) * t;
    let (s, c) = angle.sin_cos();
    let mut sx = clamp_finite(mix(da[3], db[3], t), -1e6, 1e6);
    if sx.abs() < 0.0001 {
        // A reflection passes through a singular axis exactly at the midpoint.
        // Keep the sampled pose invertible while preserving the flip direction.
        sx = if da[3] + db[3] >= 0. { 0.0001 } else { -0.0001 };
    }
    let sy = clamp_finite(mix(da[4], db[4], t), 0.0001, 1e6);
    let shear = clamp_finite(mix(da[5], db[5], t), -1e4, 1e4);
    let m0 = clamp_finite(c * sx, -1e7, 1e7);
    let m1 = clamp_finite(s * sx, -1e7, 1e7);
    let m2 = clamp_finite((c * shear - s) * sy, -1e7, 1e7);
    let m3 = clamp_finite((s * shear + c) * sy, -1e7, 1e7);
    let wa = a.point(crate::math::Point::new(pivot_a[0], pivot_a[1]));
    let wb = b.point(crate::math::Point::new(pivot_b[0], pivot_b[1]));
    let wo_x = mix(wa.x, wb.x, t);
    let wo_y = mix(wa.y, wb.y, t);
    let tx = clamp_finite(wo_x - (m0 * pivot_out[0] + m2 * pivot_out[1]), -1e7, 1e7);
    let ty = clamp_finite(wo_y - (m1 * pivot_out[0] + m3 * pivot_out[1]), -1e7, 1e7);
    Transform([m0, m1, m2, m3, tx, ty])
}
fn transform(a: Transform, b: Transform, t: f64, turns: f64) -> Transform {
    transform_around_pivot(a, b, t, turns, [0., 0.], [0., 0.], [0., 0.])
}
fn paint(a: &Paint, b: &Paint, t: f64, settings: Option<crate::color::ColorSettings>) -> Paint {
    let mut out = a.clone();
    out.color = color(&a.color, &b.color, t, settings);
    out.opacity = clamp_finite(mix(a.opacity, b.opacity, t), 0., 1.);
    // Gradient angles are circular: 350° → 10° must cross 0°, not sweep backwards,
    // while an authored +180° half-turn (e.g. 0° → 180°) sweeps positively (+90°).
    let mut angle_delta = (b.angle - a.angle + 180.).rem_euclid(360.) - 180.;
    if angle_delta == -180. && b.angle >= a.angle {
        angle_delta = 180.;
    }
    out.angle = clamp_finite(a.angle + angle_delta * t, -1e7, 1e7);
    out.transform = if a.transform.is_some() || b.transform.is_some() {
        Some(transform(
            a.transform.unwrap_or_default(),
            b.transform.unwrap_or_default(),
            t,
            0.0,
        ))
    } else {
        None
    };
    for ((s, a), b) in out.stops.iter_mut().zip(&a.stops).zip(&b.stops) {
        s.offset = clamp_finite(mix(a.offset, b.offset, t), 0., 1.);
        s.color = color(&a.color, &b.color, t, settings);
    }
    if let (Some(out_mesh), Some(a_mesh), Some(b_mesh)) = (
        out.mesh.as_deref_mut(),
        a.mesh.as_deref(),
        b.mesh.as_deref(),
    ) {
        for ((pt, pa), pb) in out_mesh
            .points
            .iter_mut()
            .zip(&a_mesh.points)
            .zip(&b_mesh.points)
        {
            pt.x = clamp_finite(mix(pa.x, pb.x, t), -2., 3.);
            pt.y = clamp_finite(mix(pa.y, pb.y, t), -2., 3.);
            pt.color = color(&pa.color, &pb.color, t, settings);
            pt.opacity = clamp_finite(mix(pa.opacity, pb.opacity, t), 0., 1.);
        }
    }
    out
}
pub(crate) fn interpolate(
    a: &Pose,
    b: &Pose,
    t: f64,
    turns: f64,
    settings: Option<crate::color::ColorSettings>,
) -> Pose {
    if t == 0. {
        return a.clone();
    }
    if t == 1. {
        return b.clone();
    }
    let mut out = a.clone();
    out.width = clamp_finite(mix(a.width, b.width, t), 0.01, 1e7);
    out.height = clamp_finite(mix(a.height, b.height, t), 0.01, 1e7);
    out.transform = transform_around_pivot(
        a.transform,
        b.transform,
        t,
        turns,
        [a.width * 0.5, a.height * 0.5],
        [b.width * 0.5, b.height * 0.5],
        [out.width * 0.5, out.height * 0.5],
    );
    out.opacity = clamp_finite(mix(a.opacity, b.opacity, t), 0., 1.);
    out.smoothing = clamp_finite(mix(a.smoothing, b.smoothing, t), 0., 1.);
    out.corner_radius = clamp_finite(mix(a.corner_radius, b.corner_radius, t), 0., 1e7);
    if a.arc.is_some() || b.arc.is_some() {
        let full = crate::scene::EllipseArc {
            start_angle: 0.,
            sweep_angle: std::f64::consts::TAU,
            inner_radius: 0.,
        };
        let aa = a.arc.unwrap_or(full);
        let bb = b.arc.unwrap_or(full);
        out.arc = Some(crate::scene::EllipseArc {
            start_angle: clamp_finite(mix(aa.start_angle, bb.start_angle, t), -1e7, 1e7),
            sweep_angle: clamp_finite(
                mix(aa.sweep_angle, bb.sweep_angle, t),
                -std::f64::consts::TAU,
                std::f64::consts::TAU,
            ),
            inner_radius: clamp_finite(mix(aa.inner_radius, bb.inner_radius, t), 0., 1.),
        });
    }
    out.radii = std::array::from_fn(|i| clamp_finite(mix(a.radii[i], b.radii[i], t), 0., 1e7));
    out.fills = a
        .fills
        .iter()
        .zip(&b.fills)
        .map(|(a, b)| paint(a, b, t, settings))
        .collect();
    for ((s, a), b) in out.strokes.iter_mut().zip(&a.strokes).zip(&b.strokes) {
        s.width = clamp_finite(mix(a.width, b.width, t), 0., 4096.);
        s.dash_offset = clamp_finite(mix(a.dash_offset, b.dash_offset, t), -1e7, 1e7);
        // A corner-centering switch has no intermediate state.
        s.center_dashes = a.center_dashes;
        if let (Some(out_sides), Some(left), Some(right)) =
            (&mut s.side_weights, &a.side_weights, &b.side_weights)
        {
            *out_sides = Box::new(std::array::from_fn(|i| {
                clamp_finite(mix(left[i], right[i], t), 0., 1e4)
            }));
        }
        s.paint = paint(&a.paint, &b.paint, t, settings);
    }
    for ((e, a), b) in out.effects.iter_mut().zip(&a.effects).zip(&b.effects) {
        e.color = color(&a.color, &b.color, t, settings);
        e.radius = clamp_finite(mix(a.radius, b.radius, t), 0., 1000.);
        e.x = clamp_finite(mix(a.x, b.x, t), -1e7, 1e7);
        e.y = clamp_finite(mix(a.y, b.y, t), -1e7, 1e7);
        e.spread = clamp_finite(mix(a.spread, b.spread, t), -1e7, 1e7);
        e.opacity = clamp_finite(mix(a.opacity, b.opacity, t), 0., 1.);
        e.amount = clamp_finite(mix(a.amount, b.amount, t), -1e7, 1e7);
        e.motion_angle = clamp_finite(mix(a.motion_angle, b.motion_angle, t), -1e7, 1e7);
        if let (Some(out_controls), Some(left), Some(right)) =
            (&mut e.color_controls, a.color_controls, b.color_controls)
        {
            out_controls.brightness =
                clamp_finite(mix(left.brightness, right.brightness, t), -1., 1.);
            out_controls.contrast = clamp_finite(mix(left.contrast, right.contrast, t), 0., 4.);
            out_controls.saturation =
                clamp_finite(mix(left.saturation, right.saturation, t), 0., 4.);
            out_controls.hue = clamp_finite(
                left.hue
                    + ((right.hue - left.hue + std::f64::consts::PI)
                        .rem_euclid(std::f64::consts::TAU)
                        - std::f64::consts::PI)
                        * t,
                -1e7,
                1e7,
            );
        }
        if let (Some(out_noise), Some(left), Some(right)) =
            (&mut e.noise, a.noise.as_ref(), b.noise.as_ref())
        {
            out_noise.density = clamp_finite(mix(left.density, right.density, t), 0., 1.);
            out_noise.noise_size = std::array::from_fn(|i| {
                clamp_finite(
                    mix(left.noise_size[i], right.noise_size[i], t),
                    0.001,
                    10000.,
                )
            });
        }
        if let (Some(o), Some(a), Some(b)) = (&mut e.zoom_blur, a.zoom_blur, b.zoom_blur) {
            o.amount = clamp_finite(mix(a.amount, b.amount, t), 0., 1000.);
            o.center =
                std::array::from_fn(|i| clamp_finite(mix(a.center[i], b.center[i], t), -1e6, 1e6));
        }
        if let (Some(o), Some(a), Some(b)) = (&mut e.glass, &a.glass, &b.glass) {
            o.depth = clamp_finite(mix(a.depth, b.depth, t), 0., 1000.);
            o.refraction = clamp_finite(mix(a.refraction, b.refraction, t), 0., 1.);
            o.dispersion = clamp_finite(mix(a.dispersion, b.dispersion, t), 0., 1.);
            o.light_intensity = clamp_finite(mix(a.light_intensity, b.light_intensity, t), 0., 1.);
            if a.bevel_size.is_some() || b.bevel_size.is_some() {
                o.bevel_size = Some(clamp_finite(
                    mix(a.bevel_size(), b.bevel_size(), t),
                    0.001,
                    1000.,
                ));
            }
            if a.splay.is_some() || b.splay.is_some() {
                o.splay = Some(clamp_finite(
                    mix(a.splay.unwrap_or(0.), b.splay.unwrap_or(0.), t),
                    0.,
                    1.,
                ));
            }
            o.light_angle = clamp_finite(
                a.light_angle
                    + ((b.light_angle - a.light_angle + 180.).rem_euclid(360.) - 180.) * t,
                -1e7,
                1e7,
            );
        }
        if let (Some(o), Some(a), Some(b)) =
            (&mut e.gradient_blur, &a.gradient_blur, &b.gradient_blur)
        {
            o.start =
                std::array::from_fn(|i| clamp_finite(mix(a.start[i], b.start[i], t), -1e7, 1e7));
            o.end = std::array::from_fn(|i| clamp_finite(mix(a.end[i], b.end[i], t), -1e7, 1e7));
            o.start_count = clamp_finite(mix(a.start_count, b.start_count, t), 0., 64.);
            o.end_count = clamp_finite(mix(a.end_count, b.end_count, t), 0., 64.);
        }
        if let (Some(o), Some(a), Some(b)) = (&mut e.texture, &a.texture, &b.texture) {
            o.noise_size = std::array::from_fn(|i| {
                clamp_finite(mix(a.noise_size[i], b.noise_size[i], t), 0.001, 10000.)
            });
        }
    }
    if let (Some(left), Some(right)) = (a.layout_gap, b.layout_gap) {
        out.layout_gap = Some(clamp_finite(mix(left, right, t), -1e5, 1e5));
    }
    if let (Some(out), Some(a), Some(b)) = (&mut out.network, &a.network, &b.network) {
        let out = std::sync::Arc::make_mut(out);
        for ((v, a), b) in out.vertices.iter_mut().zip(&a.vertices).zip(&b.vertices) {
            v.x = clamp_finite(mix(a.x, b.x, t), -1e7, 1e7);
            v.y = clamp_finite(mix(a.y, b.y, t), -1e7, 1e7);
        }
        for ((e, a), b) in out.edges.iter_mut().zip(&a.edges).zip(&b.edges) {
            e.c1 = a.c1.zip(b.c1).map(|(a, b)| {
                let p = a.lerp(b, t);
                crate::math::Point::new(clamp_finite(p.x, -1e7, 1e7), clamp_finite(p.y, -1e7, 1e7))
            });
            e.c2 = a.c2.zip(b.c2).map(|(a, b)| {
                let p = a.lerp(b, t);
                crate::math::Point::new(clamp_finite(p.x, -1e7, 1e7), clamp_finite(p.y, -1e7, 1e7))
            });
        }
    }
    out
}
pub fn sample(doc: &Document, request: &Sample) -> Result<(Document, SampleState), String> {
    doc.validate()?;
    sample_validated(doc, request, None)
}
pub(crate) fn sample_validated(
    doc: &Document,
    request: &Sample,
    fonts: Option<&crate::font::Fonts>,
) -> Result<(Document, SampleState), String> {
    if !request.time_ms.is_finite() || !(0. ..=1e12).contains(&request.time_ms) {
        return Err("Invalid animation time".into());
    }
    let clip = doc
        .animations
        .iter()
        .find(|c| c.id == request.clip_id)
        .ok_or("Animation clip not found")?;
    let elapsed = (request.time_ms - clip.delay_ms).max(0.);
    let iteration = (elapsed / clip.duration_ms).floor() as u64;
    let local_ms = match clip.repeat {
        Repeat::Once => elapsed.min(clip.duration_ms),
        Repeat::Loop => elapsed % clip.duration_ms,
        Repeat::Alternate => {
            let phase = elapsed % clip.duration_ms;
            if iteration.is_multiple_of(2) {
                phase
            } else {
                clip.duration_ms - phase
            }
        }
    };
    let mut result = doc.clone();
    let mut spacing_ids = Vec::new();
    for track in &clip.tracks {
        let index = track.keyframes.partition_point(|k| k.time_ms <= local_ms);
        let value = if index == 0 {
            track.keyframes[0].value.clone()
        } else if index == track.keyframes.len() {
            track.keyframes[index - 1].value.clone()
        } else {
            let a = &track.keyframes[index - 1];
            let b = &track.keyframes[index];
            let span = b.time_ms - a.time_ms;
            // `rotationTurns` is the total for the whole track. Passing it to
            // every adjacent segment rotated N-1 full turns (3 keyframes = 720°).
            let segments = track.keyframes.len().saturating_sub(1).max(1) as f64;
            interpolate(
                &a.value,
                &b.value,
                a.easing.sample((local_ms - a.time_ms) / span, span),
                f64::from(track.rotation_turns) / segments,
                doc.color_management,
            )
        };
        if value.layout_gap.is_some() {
            spacing_ids.push(track.node_id.clone());
        }
        let node = result
            .nodes
            .get_mut(&track.node_id)
            .ok_or("Animation target disappeared")?;
        value.validate(node, doc.color_management, doc.schema_version)?;
        value.apply(node);
    }
    // Item spacing is part of the frame pose. Reflow only those stacks, then
    // put tracked nodes back so position tracks keep the sampled pose. Padding
    // and the other layout fields stay on the static node.
    if !spacing_ids.is_empty() {
        let saved: BTreeMap<String, crate::scene::Node> = clip
            .tracks
            .iter()
            .map(|track| (track.node_id.clone(), result.nodes[&track.node_id].clone()))
            .collect();
        crate::layout::reflow_animated_stacks(&mut result, &spacing_ids, fonts)?;
        for (id, node) in saved {
            result.nodes.insert(id, node);
        }
    }
    if let Some(motion) = &clip.motion {
        for track in &motion.path_trims {
            let node = result
                .nodes
                .get_mut(&track.node_id)
                .ok_or("Path trim target disappeared")?;
            let interval = track.sample(local_ms);
            if interval.is_some()
                && crate::animation_path_trim::has_non_centered_visible_stroke(&node.strokes)
            {
                return Err(
                    "An animated path trim needs a centered stroke in the sampled pose".into(),
                );
            }
            node.motion_sample = interval
                .filter(|_| crate::animation_path_trim::centered_stroke(node))
                .map(|value| Box::new(MotionNodeSample::PathTrim(value)));
        }
        for track in &motion.text_animations {
            let node = result
                .nodes
                .get_mut(&track.node_id)
                .ok_or("Text animation target disappeared")?;
            let sample = crate::animation_text::Sample {
                time_ms: local_ms,
                clip_ms: clip.duration_ms,
                effects: track.effects.clone(),
            };
            if !sample.neutral_endpoint() {
                node.motion_sample = Some(Box::new(MotionNodeSample::Text(sample)));
            }
        }
    }
    Ok((
        result,
        SampleState {
            local_ms,
            iteration,
            finished: clip.repeat == Repeat::Once && elapsed >= clip.duration_ms,
            changed_nodes: clip.tracks.len(),
        },
    ))
}

#[cfg(test)]
mod issue_2636_tests {
    use super::*;
    use crate::{Engine, RenderOptions};
    use serde_json::json;

    #[test]
    fn angular_and_diamond_gradients_validate_and_interpolate_including_hidden_fills() {
        let fills_start = json!([
            {
                "id": "f1",
                "kind": "angular",
                "color": "#ff0000",
                "opacity": 1.0,
                "visible": true,
                "angle": 0.0,
                "stops": [
                    { "offset": 0.0, "color": "#ff0000" },
                    { "offset": 1.0, "color": "#0000ff" }
                ]
            },
            {
                "id": "f2",
                "kind": "diamond",
                "color": "#00ff00",
                "opacity": 0.5,
                "visible": false,
                "angle": 0.0,
                "stops": [
                    { "offset": 0.0, "color": "#00ff00" },
                    { "offset": 1.0, "color": "#ffffff" }
                ]
            }
        ]);
        let fills_end = json!([
            {
                "id": "f1",
                "kind": "angular",
                "color": "#ff0000",
                "opacity": 1.0,
                "visible": true,
                "angle": 180.0,
                "stops": [
                    { "offset": 0.0, "color": "#00ff00" },
                    { "offset": 1.0, "color": "#ffff00" }
                ]
            },
            {
                "id": "f2",
                "kind": "diamond",
                "color": "#00ff00",
                "opacity": 0.5,
                "visible": false,
                "angle": 90.0,
                "stops": [
                    { "offset": 0.0, "color": "#00ff00" },
                    { "offset": 1.0, "color": "#000000" }
                ]
            }
        ]);
        let pose_start = json!({
            "kind": "rectangle",
            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "width": 100.0,
            "height": 100.0,
            "opacity": 1.0,
            "radii": [0.0, 0.0, 0.0, 0.0],
            "smoothing": 0.0,
            "fills": fills_start,
            "strokes": [],
            "effects": []
        });
        let pose_end = json!({
            "kind": "rectangle",
            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "width": 100.0,
            "height": 100.0,
            "opacity": 1.0,
            "radii": [0.0, 0.0, 0.0, 0.0],
            "smoothing": 0.0,
            "fills": fills_end,
            "strokes": [],
            "effects": []
        });
        let doc_json = json!({
            "schemaVersion": 25,
            "id": "anim-grad-2636",
            "name": "anim-grad-2636",
            "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": fills_start
                }
            },
            "animations": [{
                "id": "c1",
                "name": "Grad",
                "pageId": "p",
                "durationMs": 1000.0,
                "delayMs": 0.0,
                "repeat": "once",
                "tracks": [{
                    "nodeId": "r",
                    "keyframes": [
                        { "timeMs": 0.0, "easing": { "kind": "linear" }, "value": pose_start },
                        { "timeMs": 1000.0, "easing": { "kind": "linear" }, "value": pose_end }
                    ]
                }]
            }]
        })
        .to_string();
        let doc: Document = serde_json::from_str(&doc_json).unwrap();
        doc.validate()
            .expect("angular + hidden diamond animation must validate");
        let (mid, _) = sample_validated(
            &doc,
            &Sample {
                clip_id: "c1".into(),
                time_ms: 500.0,
            },
            None,
        )
        .expect("mid-frame angular + diamond sample must succeed");
        assert_eq!(mid.nodes["r"].fills[0].kind, "angular");
        assert!((mid.nodes["r"].fills[0].angle - 90.0).abs() < 1e-6);
        assert_eq!(mid.nodes["r"].fills[1].kind, "diamond");
        assert!((mid.nodes["r"].fills[1].angle - 45.0).abs() < 1e-6);
    }

    #[test]
    fn spring_and_overshoot_easing_clamps_glass_effects_and_unmanaged_colors() {
        let start_pose = json!({
            "kind": "rectangle",
            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "width": 100.0,
            "height": 100.0,
            "opacity": 1.0,
            "radii": [0.0, 0.0, 0.0, 0.0],
            "smoothing": 0.0,
            "strokes": [],
            "fills": [{ "id": "f1", "kind": "solid", "color": "#000000", "opacity": 1.0, "visible": true }],
            "effects": [
                {
                    "id": "g1",
                    "kind": "glass",
                    "visible": true,
                    "radius": 2.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "glass": {
                        "depth": 0.0,
                        "refraction": 0.0,
                        "dispersion": 0.0,
                        "lightAngle": 0.0,
                        "lightIntensity": 0.0,
                        "bevelSize": 0.001,
                        "splay": 0.0
                    }
                },
                {
                    "id": "t1",
                    "kind": "texture",
                    "visible": true,
                    "radius": 0.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "texture": { "noiseSize": [0.1, 0.1], "clipToShape": true }
                },
                {
                    "id": "z1",
                    "kind": "zoom-blur",
                    "visible": true,
                    "radius": 0.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "zoomBlur": { "amount": 0.0, "center": [0.5, 0.5] }
                },
                {
                    "id": "b1",
                    "kind": "blur",
                    "visible": true,
                    "radius": 4.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "gradientBlur": { "start": [0.0, 0.0], "end": [1.0, 1.0], "startCount": 0.0, "endCount": 1.0 }
                }
            ]
        });
        let end_pose = json!({
            "kind": "rectangle",
            "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 0.0],
            "width": 100.0,
            "height": 100.0,
            "opacity": 1.0,
            "radii": [0.0, 0.0, 0.0, 0.0],
            "smoothing": 0.0,
            "strokes": [],
            "fills": [{ "id": "f1", "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": true }],
            "effects": [
                {
                    "id": "g1",
                    "kind": "glass",
                    "visible": true,
                    "radius": 6.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "glass": {
                        "depth": 20.0,
                        "refraction": 1.0,
                        "dispersion": 1.0,
                        "lightAngle": 360.0,
                        "lightIntensity": 1.0,
                        "bevelSize": 16.0,
                        "splay": 1.0
                    }
                },
                {
                    "id": "t1",
                    "kind": "texture",
                    "visible": true,
                    "radius": 0.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "texture": { "noiseSize": [500.0, 500.0], "clipToShape": true }
                },
                {
                    "id": "z1",
                    "kind": "zoom-blur",
                    "visible": true,
                    "radius": 0.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "zoomBlur": { "amount": 1000.0, "center": [0.5, 0.5] }
                },
                {
                    "id": "b1",
                    "kind": "blur",
                    "visible": true,
                    "radius": 8.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                    "gradientBlur": { "start": [0.0, 0.0], "end": [1.0, 1.0], "startCount": 0.0, "endCount": 6.0 }
                }
            ]
        });
        let doc_json = json!({
            "schemaVersion": 25,
            "id": "anim-spring-2636",
            "name": "anim-spring-2636",
            "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": start_pose["fills"],
                    "effects": start_pose["effects"]
                }
            },
            "animations": [{
                "id": "c1",
                "name": "Spring",
                "pageId": "p",
                "durationMs": 1000.0,
                "delayMs": 0.0,
                "repeat": "once",
                "tracks": [{
                    "nodeId": "r",
                    "keyframes": [
                        {
                            "timeMs": 0.0,
                            "easing": { "kind": "spring", "mass": 1.0, "stiffness": 180.0, "damping": 8.0, "velocity": 0.0 },
                            "value": start_pose
                        },
                        {
                            "timeMs": 500.0,
                            "easing": { "kind": "cubic", "x1": 0.34, "y1": -0.6, "x2": 0.64, "y2": 1.8 },
                            "value": end_pose
                        },
                        {
                            "timeMs": 1000.0,
                            "easing": { "kind": "linear" },
                            "value": start_pose
                        }
                    ]
                }]
            }]
        })
        .to_string();
        let mut engine = Engine::new();
        engine.load_document(&doc_json).unwrap();
        for t in [150.0, 300.0, 650.0, 850.0] {
            let opts: RenderOptions = serde_json::from_value(json!({
                "pageId": "p",
                "width": 64,
                "height": 64,
                "transparent": false,
                "grid": false,
                "rasterProfile": "analytic",
                "view": { "x": 0.0, "y": 0.0, "zoom": 0.5 },
                "animation": { "clipId": "c1", "timeMs": t }
            }))
            .unwrap();
            let rgba = engine
                .render(&opts)
                .unwrap_or_else(|e| panic!("overshoot frame at {t}ms failed: {e}"));
            assert_eq!(rgba.len(), 64 * 64 * 4);
        }
    }

    #[test]
    fn sketch_display_p3_mid_frame_preserves_static_color_without_brightening() {
        let doc_json = json!({
            "schemaVersion": 25,
            "id": "anim-p3-2636",
            "name": "anim-p3-2636",
            "colorManagement": {
                "documentSpace": "display-p3",
                "referenceWhiteNits": 203.0,
                "peakLuminanceNits": 1000.0,
                "compositingSpace": "display-p3"
            },
            "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 40.0,
                    "height": 40.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }]
                }
            },
            "animations": [{
                "id": "c1",
                "name": "P3",
                "pageId": "p",
                "durationMs": 1000.0,
                "delayMs": 0.0,
                "repeat": "once",
                "tracks": [{
                    "nodeId": "r",
                    "keyframes": [
                        {
                            "timeMs": 0.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                                "width": 40.0,
                                "height": 40.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }],
                                "strokes": [],
                                "effects": []
                            }
                        },
                        {
                            "timeMs": 1000.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                                "width": 40.0,
                                "height": 40.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [{ "id": "f1", "kind": "solid", "color": "#808080", "opacity": 1.0, "visible": true }],
                                "strokes": [],
                                "effects": []
                            }
                        }
                    ]
                }]
            }]
        })
        .to_string();
        let mut engine = Engine::new();
        engine.load_document(&doc_json).unwrap();
        let render_at = |engine: &mut Engine, t: f64| {
            let opts: RenderOptions = serde_json::from_value(json!({
                "pageId": "p",
                "width": 40,
                "height": 40,
                "transparent": false,
                "grid": false,
                "rasterProfile": "analytic",
                "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                "animation": { "clipId": "c1", "timeMs": t }
            }))
            .unwrap();
            let rgba = engine.render(&opts).unwrap();
            let idx = (20 * 40 + 20) * 4;
            [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
        };
        let px0 = render_at(&mut engine, 0.0);
        let px500 = render_at(&mut engine, 500.0);
        let px1000 = render_at(&mut engine, 1000.0);
        assert_eq!(px0, [128, 128, 128, 255]);
        assert_eq!(px500, px0, "Display P3 mid-frame must not brighten");
        assert_eq!(px1000, px0);
    }

    #[test]
    fn in_place_180_rotation_rotates_around_layer_center_without_orbital_drift() {
        // 100x100 square centered at (50, 50): 0 deg is [1,0,0,1,0,0],
        // 180 deg around center (50, 50) is [-1,0,0,-1,100,100].
        let doc_json = json!({
            "schemaVersion": 25,
            "id": "anim-rot-2636",
            "name": "anim-rot-2636",
            "pages": [{ "id": "p", "name": "P", "children": ["r"], "background": "#ffffff" }],
            "nodes": {
                "r": {
                    "id": "r",
                    "kind": "rectangle",
                    "width": 100.0,
                    "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "fills": [{ "id": "f1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true }]
                }
            },
            "animations": [{
                "id": "c1",
                "name": "Spin",
                "pageId": "p",
                "durationMs": 1000.0,
                "delayMs": 0.0,
                "repeat": "once",
                "tracks": [{
                    "nodeId": "r",
                    "keyframes": [
                        {
                            "timeMs": 0.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                                "width": 100.0,
                                "height": 100.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [],
                                "strokes": [],
                                "effects": []
                            }
                        },
                        {
                            "timeMs": 1000.0,
                            "easing": { "kind": "linear" },
                            "value": {
                                "kind": "rectangle",
                                "transform": [-1.0, 0.0, 0.0, -1.0, 100.0, 100.0],
                                "width": 100.0,
                                "height": 100.0,
                                "opacity": 1.0,
                                "radii": [0.0, 0.0, 0.0, 0.0],
                                "smoothing": 0.0,
                                "fills": [],
                                "strokes": [],
                                "effects": []
                            }
                        }
                    ]
                }]
            }]
        })
        .to_string();
        let doc: Document = serde_json::from_str(&doc_json).unwrap();
        let (mid, _) = sample_validated(
            &doc,
            &Sample {
                clip_id: "c1".into(),
                time_ms: 500.0,
            },
            None,
        )
        .unwrap();
        let m = mid.nodes["r"].transform;
        let center = m.point(crate::math::Point::new(50.0, 50.0));
        assert!(
            (center.x - 50.0).abs() < 1e-6 && (center.y - 50.0).abs() < 1e-6,
            "layer center drifted to ({}, {}), transform={:?}",
            center.x,
            center.y,
            m.0
        );
    }
}
