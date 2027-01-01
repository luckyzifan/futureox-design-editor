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
    #[serde(default = "default_true")]
    pub visible: bool,
    pub radii: [f64; 4],
    pub smoothing: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arc: Option<crate::scene::EllipseArc>,
    #[serde(default, skip_serializing_if = "crate::authoring_shapes::is_zero")]
    pub corner_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inner_radius: Option<f64>,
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
    /// Optional 3D spatial pose keyframed on the target node (`spatial.pose`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spatial: Option<crate::spatial::Pose>,
}
fn default_true() -> bool {
    true
}
impl From<&Node> for Pose {
    fn from(n: &Node) -> Self {
        Self {
            kind: n.kind.clone(),
            transform: n.transform,
            width: n.width,
            height: n.height,
            opacity: n.opacity,
            visible: n.visible,
            radii: n.radii,
            smoothing: n.smoothing,
            arc: n.arc,
            corner_radius: n.corner_radius,
            inner_radius: (n.kind == "star").then_some(n.inner_radius),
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
            spatial: n.spatial.as_ref().and_then(|s| s.pose.clone()),
        }
    }
}
impl Pose {
    pub fn apply(&self, n: &mut Node) {
        n.transform = self.transform;
        n.width = self.width;
        n.height = self.height;
        n.opacity = self.opacity;
        n.visible = self.visible;
        n.radii = self.radii;
        n.smoothing = self.smoothing;
        n.arc = self.arc;
        n.corner_radius = self.corner_radius;
        if let Some(inner_radius) = self.inner_radius {
            n.inner_radius = inner_radius;
        }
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
        if let Some(ref sp) = self.spatial {
            match n.spatial.as_mut() {
                Some(existing) => existing.pose = Some(sp.clone()),
                None => {
                    n.spatial = Some(Box::new(crate::spatial::SpatialEffects {
                        pose: Some(sp.clone()),
                        perspective: None,
                        preserve3d: false,
                    }));
                }
            }
        }
    }
    /// Consume an owned sampled pose instead of cloning its paint/stroke/effect
    /// vectors into the target node (hot per-track path during animation).
    fn apply_owned(self, n: &mut Node) {
        n.transform = self.transform;
        n.width = self.width;
        n.height = self.height;
        n.opacity = self.opacity;
        n.visible = self.visible;
        n.radii = self.radii;
        n.smoothing = self.smoothing;
        n.arc = self.arc;
        n.corner_radius = self.corner_radius;
        if let Some(inner_radius) = self.inner_radius {
            n.inner_radius = inner_radius;
        }
        n.fills = self.fills;
        n.strokes = self.strokes;
        n.effects = self.effects;
        n.network = self.network;
        n.vector_geometry = self.vector_geometry;
        if let Some(gap) = self.layout_gap
            && let Some(layout) = n.layout.as_mut()
            && layout.mode != crate::layout::Flow::None
        {
            layout.gap = gap;
        }
        if let Some(sp) = self.spatial {
            match n.spatial.as_mut() {
                Some(existing) => existing.pose = Some(sp),
                None => {
                    n.spatial = Some(Box::new(crate::spatial::SpatialEffects {
                        pose: Some(sp),
                        perspective: None,
                        preserve3d: false,
                    }));
                }
            }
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
        if let Some(ref sp) = self.spatial {
            if schema_version < 24 {
                return Err("Animated 3D spatial pose requires schema 24".into());
            }
            if matches!(self.kind.as_str(), "slice" | "section")
                || [sp.rotate_x, sp.rotate_y, sp.rotate_z]
                    .iter()
                    .any(|angle| !angle.is_finite() || !(-36_000. ..=36_000.).contains(angle))
                || !sp.depth.is_finite()
                || !(-1e6..=1e6).contains(&sp.depth)
                || sp
                    .origin
                    .iter()
                    .any(|axis| !axis.is_finite() || !(0. ..=1.).contains(axis))
            {
                return Err("Invalid animated 3D spatial pose".into());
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
            || self.radii
                .iter()
                .any(|v| !v.is_finite() || *v < 0. || *v > 1e7)
            || self
                .inner_radius
                .is_some_and(|v| !v.is_finite() || !(0. ..=1.).contains(&v))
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
                        | "shader"
                )
                || p.stops.len() > crate::capacity::gradient_stops_limit()
                || !matches!(p.fit.as_str(), "cover" | "contain" | "stretch")
            {
                return Err("Invalid animated paint".into());
            }
            if (p.kind == "shader" || p.shader.is_some())
                && schema_version < crate::shader::SHADER_CODE_LAYER_SCHEMA
            {
                return Err("Custom shaders and Code Layers require schema 44".into());
            }
            if (p.kind == "shader") != p.shader.is_some()
                || p.shader.as_deref().is_some_and(|s| s.validate().is_err())
            {
                return Err("Invalid shader paint".into());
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
            if (e.kind == "shader" || e.shader.is_some())
                && schema_version < crate::shader::SHADER_CODE_LAYER_SCHEMA
            {
                return Err("Custom shaders and Code Layers require schema 44".into());
            }
            crate::color::pixel(color, &e.color, 1.)?;
            if let Some(sc) = e
                .noise
                .as_ref()
                .and_then(|np| np.secondary_color.as_deref())
            {
                crate::color::pixel(color, sc, 1.)?;
            }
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
                    | "shader"
            ) || [e.radius, e.x, e.y, e.spread, e.amount, e.opacity]
                .iter()
                .any(|v| !v.is_finite() || v.abs() > 1e7)
                || !(0. ..=1000.).contains(&e.radius)
                || !(0. ..=1.).contains(&e.opacity)
            {
                return Err("Invalid animated effect".into());
            }
        }
        if self.strokes.iter().any(|s| !s.width_profile.is_empty()) {
            let mut probe = base.clone();
            self.apply(&mut probe);
            probe.validate_strokes()?;
        } else {
            for stroke in &self.strokes {
                crate::stroke::validate(stroke)?;
            }
        }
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
fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MotionPathPoint {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_y: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MotionPath {
    pub points: Vec<MotionPathPoint>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub orient_to_path: bool,
}

impl MotionPath {
    pub fn validate(&self) -> Result<(), String> {
        if self.points.len() < 2 || self.points.len() > 256 {
            return Err("Motion path requires 2 to 256 control points".into());
        }
        let valid_coord = |v: f64| v.is_finite() && v.abs() <= 1e7;
        for pt in &self.points {
            if !valid_coord(pt.x)
                || !valid_coord(pt.y)
                || [pt.in_x, pt.in_y, pt.out_x, pt.out_y]
                    .into_iter()
                    .flatten()
                    .any(|v| !valid_coord(v))
            {
                return Err("Invalid motion path control point coordinates".into());
            }
        }
        Ok(())
    }

    /// Arc-length parameterized evaluation of the cubic bezier motion path at `u in [0, 1]`.
    /// Returns `(x, y, tangent_radians)`.
    pub fn sample(&self, u: f64) -> Option<(f64, f64, f64)> {
        if self.points.len() < 2 {
            return None;
        }
        let u = if u.is_finite() { u.clamp(0., 1.) } else { 0. };
        let seg_count = self.points.len() - 1;
        const STEPS_PER_SEG: usize = 32;

        let eval_cubic = |seg: usize, t: f64| -> (f64, f64, f64, f64) {
            let p0 = &self.points[seg];
            let p3 = &self.points[seg + 1];
            let x0 = p0.x;
            let y0 = p0.y;
            let x1 = p0.out_x.unwrap_or(x0);
            let y1 = p0.out_y.unwrap_or(y0);
            let x3 = p3.x;
            let y3 = p3.y;
            let x2 = p3.in_x.unwrap_or(x3);
            let y2 = p3.in_y.unwrap_or(y3);
            let mt = 1. - t;
            let mt2 = mt * mt;
            let t2 = t * t;
            let x = mt2 * mt * x0 + 3. * mt2 * t * x1 + 3. * mt * t2 * x2 + t2 * t * x3;
            let y = mt2 * mt * y0 + 3. * mt2 * t * y1 + 3. * mt * t2 * y2 + t2 * t * y3;
            let mut dx = 3. * mt2 * (x1 - x0) + 6. * mt * t * (x2 - x1) + 3. * t2 * (x3 - x2);
            let mut dy = 3. * mt2 * (y1 - y0) + 6. * mt * t * (y2 - y1) + 3. * t2 * (y3 - y2);
            if dx.hypot(dy) < 1e-8 {
                let eps = if t < 0.5 { 1e-4 } else { -1e-4 };
                let t_alt = (t + eps).clamp(0., 1.);
                let mt_a = 1. - t_alt;
                let x_a = mt_a.powi(3) * x0
                    + 3. * mt_a * mt_a * t_alt * x1
                    + 3. * mt_a * t_alt * t_alt * x2
                    + t_alt.powi(3) * x3;
                let y_a = mt_a.powi(3) * y0
                    + 3. * mt_a * mt_a * t_alt * y1
                    + 3. * mt_a * t_alt * t_alt * y2
                    + t_alt.powi(3) * y3;
                let sign = if eps > 0. { 1. } else { -1. };
                dx = (x_a - x) * sign;
                dy = (y_a - y) * sign;
                if dx.hypot(dy) < 1e-8 {
                    dx = x3 - x0;
                    dy = y3 - y0;
                }
            }
            (x, y, dx, dy)
        };

        if u <= 0. {
            let (x, y, dx, dy) = eval_cubic(0, 0.);
            return Some((
                clamp_finite(x, -1e7, 1e7),
                clamp_finite(y, -1e7, 1e7),
                dy.atan2(dx),
            ));
        }
        let total_samples = seg_count * STEPS_PER_SEG;
        // Typical motion paths fit inline; long paths spill directly to the exact heap capacity.
        let mut lengths = smallvec::SmallVec::<[f64; 256]>::with_capacity(total_samples + 1);
        lengths.push(0.0f64);
        let mut prev_x = self.points[0].x;
        let mut prev_y = self.points[0].y;
        let mut acc = 0.0f64;
        for seg in 0..seg_count {
            for step in 1..=STEPS_PER_SEG {
                let t = step as f64 / STEPS_PER_SEG as f64;
                let (x, y, _, _) = eval_cubic(seg, t);
                acc += (x - prev_x).hypot(y - prev_y);
                lengths.push(acc);
                prev_x = x;
                prev_y = y;
            }
        }
        if acc <= 1e-9 {
            let (x, y, dx, dy) = eval_cubic(0, 0.);
            return Some((x, y, dy.atan2(dx)));
        }
        let target = u * acc;
        let idx = lengths.partition_point(|&len| len < target);
        let (seg, local_t) = if idx == 0 {
            (0, 0.0)
        } else if idx >= lengths.len() {
            (seg_count - 1, 1.0)
        } else {
            let l0 = lengths[idx - 1];
            let l1 = lengths[idx];
            let frac = if l1 > l0 {
                (target - l0) / (l1 - l0)
            } else {
                0.0
            };
            let global_step = (idx - 1) as f64 + frac;
            let seg = ((global_step / STEPS_PER_SEG as f64).floor() as usize).min(seg_count - 1);
            let local_t =
                ((global_step - (seg * STEPS_PER_SEG) as f64) / STEPS_PER_SEG as f64).clamp(0., 1.);
            (seg, local_t)
        };
        let (x, y, dx, dy) = eval_cubic(seg, local_t);
        Some((
            clamp_finite(x, -1e7, 1e7),
            clamp_finite(y, -1e7, 1e7),
            dy.atan2(dx),
        ))
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MotionBlur {
    pub enabled: bool,
    pub shutter_angle: f64,
    pub samples: u8,
}

impl MotionBlur {
    pub fn validate(&self) -> Result<(), String> {
        if !self.shutter_angle.is_finite()
            || !(0. ..=360.).contains(&self.shutter_angle)
            || !(2..=8).contains(&self.samples)
        {
            return Err(
                "Invalid motion blur settings (shutterAngle 0..=360, samples 2..=8)".into(),
            );
        }
        Ok(())
    }

    /// Deterministic centered sub-frame time offsets in milliseconds for one output frame at `fps`.
    pub fn subframe_offsets_ms(&self, fps: f64) -> Vec<f64> {
        if !self.enabled
            || !self.shutter_angle.is_finite()
            || self.shutter_angle <= 0.
            || !fps.is_finite()
            || fps <= 0.
        {
            return vec![0.];
        }
        let n = usize::from(self.samples.clamp(2, 8));
        let frame_ms = 1000. / fps;
        let shutter_ms = frame_ms * (self.shutter_angle.clamp(0., 360.) / 360.);
        let half = shutter_ms * 0.5;
        (0..n)
            .map(|i| -half + shutter_ms * (i as f64 / (n - 1) as f64))
            .collect()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub node_id: String,
    pub keyframes: Vec<Keyframe>,
    #[serde(default)]
    pub rotation_turns: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_path: Option<MotionPath>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_blur: Option<MotionBlur>,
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

pub(crate) fn paints_compatible(a: &[Paint], b: &[Paint]) -> bool {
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
}
pub(crate) fn strokes_compatible(a: &[Stroke], b: &[Stroke]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(a, b)| {
            a.align == b.align
                && a.start_marker == b.start_marker
                && a.end_marker == b.end_marker
                && a.cap == b.cap
                && a.start_cap == b.start_cap
                && a.end_cap == b.end_cap
                && a.join == b.join
                && a.dash == b.dash
                && a.width_profile == b.width_profile
                && paints_compatible(
                    std::slice::from_ref(&a.paint),
                    std::slice::from_ref(&b.paint),
                )
        })
}
pub(crate) fn effects_compatible(a: &[Effect], b: &[Effect]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(a, b)| {
            a.kind == b.kind
                && a.glass.is_some() == b.glass.is_some()
                && a.gradient_blur.as_ref().map(|g| g.smooth)
                    == b.gradient_blur.as_ref().map(|g| g.smooth)
                && a.texture.as_ref().map(|t| t.clip_to_shape)
                    == b.texture.as_ref().map(|t| t.clip_to_shape)
        })
}
pub(crate) fn networks_compatible(
    a: Option<&crate::scene::Network>,
    b: Option<&crate::scene::Network>,
) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.fill_rule == b.fill_rule
                && a.vertices.len() == b.vertices.len()
                && a.edges.len() == b.edges.len()
                && a.vertices
                    .iter()
                    .zip(&b.vertices)
                    .all(|(a, b)| a.id == b.id)
                && a.edges
                    .iter()
                    .zip(&b.edges)
                    .all(|(a, b)| a.id == b.id && a.from == b.from && a.to == b.to)
        }
        _ => false,
    }
}
fn curves_compatible(
    a: &[crate::vector_geometry::Curve],
    b: &[crate::vector_geometry::Curve],
) -> bool {
    use crate::vector_geometry::Curve;
    a.len() == b.len()
        && a.iter().zip(b).all(|pair| {
            matches!(
                pair,
                (Curve::Move(_), Curve::Move(_))
                    | (Curve::Close, Curve::Close)
                    | (
                        Curve::Line(_) | Curve::Quad(_) | Curve::Cubic(_),
                        Curve::Line(_) | Curve::Quad(_) | Curve::Cubic(_),
                    )
            )
        })
}
pub(crate) fn vector_geometries_compatible(
    a: Option<&crate::vector_geometry::VectorGeometry>,
    b: Option<&crate::vector_geometry::VectorGeometry>,
) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.fill_rule == b.fill_rule
                && curves_compatible(&a.fill, &b.fill)
                && match (&a.stroke, &b.stroke) {
                    (None, None) => true,
                    (Some(sa), Some(sb)) => curves_compatible(sa, sb),
                    (None, Some(sb)) => curves_compatible(&a.fill, sb),
                    (Some(sa), None) => curves_compatible(sa, &b.fill),
                }
        }
        _ => false,
    }
}
fn elevate_curve_to_cubic(
    cur: crate::math::Point,
    curve: &crate::vector_geometry::Curve,
) -> (crate::math::Point, crate::math::Point, crate::math::Point) {
    use crate::math::Point;
    use crate::vector_geometry::Curve;
    match *curve {
        Curve::Line([x, y]) => {
            let end = Point::new(x, y);
            (cur.lerp(end, 1. / 3.), cur.lerp(end, 2. / 3.), end)
        }
        Curve::Quad([qx, qy, x, y]) => {
            let q = Point::new(qx, qy);
            let end = Point::new(x, y);
            (cur.lerp(q, 2. / 3.), end.lerp(q, 2. / 3.), end)
        }
        Curve::Cubic([x1, y1, x2, y2, x, y]) => {
            (Point::new(x1, y1), Point::new(x2, y2), Point::new(x, y))
        }
        Curve::Move([x, y]) => {
            let p = Point::new(x, y);
            (p, p, p)
        }
        Curve::Close => (cur, cur, cur),
    }
}
fn interpolate_curves(
    a: &[crate::vector_geometry::Curve],
    b: &[crate::vector_geometry::Curve],
    t: f64,
) -> Vec<crate::vector_geometry::Curve> {
    use crate::math::Point;
    use crate::vector_geometry::Curve;
    let mix_c = |u: f64, v: f64| clamp_finite(mix(u, v, t), -1e7, 1e7);
    let mut cur_a = Point::default();
    let mut start_a = Point::default();
    let mut cur_b = Point::default();
    let mut start_b = Point::default();
    let mut out = Vec::with_capacity(a.len());
    for (ca, cb) in a.iter().zip(b) {
        match (ca, cb) {
            (Curve::Move(pa), Curve::Move(pb)) => {
                cur_a = Point::new(pa[0], pa[1]);
                start_a = cur_a;
                cur_b = Point::new(pb[0], pb[1]);
                start_b = cur_b;
                out.push(Curve::Move([mix_c(pa[0], pb[0]), mix_c(pa[1], pb[1])]));
            }
            (Curve::Close, Curve::Close) => {
                cur_a = start_a;
                cur_b = start_b;
                out.push(Curve::Close);
            }
            (Curve::Line(pa), Curve::Line(pb)) => {
                cur_a = Point::new(pa[0], pa[1]);
                cur_b = Point::new(pb[0], pb[1]);
                out.push(Curve::Line([mix_c(pa[0], pb[0]), mix_c(pa[1], pb[1])]));
            }
            (Curve::Quad(qa), Curve::Quad(qb)) => {
                cur_a = Point::new(qa[2], qa[3]);
                cur_b = Point::new(qb[2], qb[3]);
                out.push(Curve::Quad([
                    mix_c(qa[0], qb[0]),
                    mix_c(qa[1], qb[1]),
                    mix_c(qa[2], qb[2]),
                    mix_c(qa[3], qb[3]),
                ]));
            }
            _ => {
                let (ac1, ac2, ae) = elevate_curve_to_cubic(cur_a, ca);
                let (bc1, bc2, be) = elevate_curve_to_cubic(cur_b, cb);
                cur_a = ae;
                cur_b = be;
                out.push(Curve::Cubic([
                    mix_c(ac1.x, bc1.x),
                    mix_c(ac1.y, bc1.y),
                    mix_c(ac2.x, bc2.x),
                    mix_c(ac2.y, bc2.y),
                    mix_c(ae.x, be.x),
                    mix_c(ae.y, be.y),
                ]));
            }
        }
    }
    out
}
pub(crate) fn compatible(a: &Pose, b: &Pose) -> bool {
    // A reflection keyframe is a continuous flip through a collapsed axis, so
    // the determinant sign may change inside one track. Paint/effect visibility
    // is likewise a sampled step instead of an incompatible topology.
    paints_compatible(&a.fills, &b.fills)
        && strokes_compatible(&a.strokes, &b.strokes)
        && effects_compatible(&a.effects, &b.effects)
        && networks_compatible(a.network.as_deref(), b.network.as_deref())
        && vector_geometries_compatible(a.vector_geometry.as_deref(), b.vector_geometry.as_deref())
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
        let mut descendants: HashSet<&str> = HashSet::new();
        let mut pending: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(id) = pending.pop() {
            if descendants.insert(id) {
                let node = doc.nodes.get(id).ok_or("Animation layer is missing")?;
                pending.extend(node.children.iter().map(String::as_str));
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
                if !descendants.contains(track.node_id.as_str())
                    || !trimmed.insert(track.node_id.as_str())
                {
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
                if !descendants.contains(track.node_id.as_str())
                    || doc.nodes[&track.node_id].kind != "text"
                    || !styled.insert(track.node_id.as_str())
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
        if let Some(motion_blur) = &clip.motion_blur {
            motion_blur.validate()?;
        }
        let mut targets = HashSet::new();
        for track in &clip.tracks {
            let base = doc
                .nodes
                .get(&track.node_id)
                .ok_or("Animation target is missing")?;
            if !descendants.contains(track.node_id.as_str())
                || !targets.insert(track.node_id.as_str())
                || track.rotation_turns.unsigned_abs() > 16
                || track.keyframes.is_empty()
                || track.keyframes.len() > 256
            {
                return Err("Invalid animation track".into());
            }
            if let Some(motion_path) = &track.motion_path {
                motion_path.validate()?;
            }
            total += track.keyframes.len();
            if total > 16384 {
                return Err("Animation keyframe budget exceeded".into());
            }
            let mut previous = None;
            for (key_index, key) in track.keyframes.iter().enumerate() {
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
                if key_index > 0 && !compatible(&track.keyframes[0].value, &key.value) {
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
fn mix_angle_deg(a: f64, b: f64, t: f64) -> f64 {
    // Circular degree angles: 350° → 10° must cross 0°/360°, not sweep
    // backwards through 180°, while an authored +180° half-turn sweeps +90°.
    let mut delta = (b - a + 180.).rem_euclid(360.) - 180.;
    if delta == -180. && b >= a {
        delta = 180.;
    }
    clamp_finite(a + delta * t, -1e7, 1e7)
}
fn glass_tint_color(
    a: &str,
    b: &str,
    t: f64,
    settings: Option<crate::color::ColorSettings>,
) -> String {
    if crate::color::pixel(settings, a, 1.).is_ok()
        && crate::color::pixel(settings, b, 1.).is_ok()
    {
        return color(a, b, t, settings);
    }
    if t >= 0.5 {
        b.to_owned()
    } else {
        a.to_owned()
    }
}
/// Strip live design-system variable bindings and shared style references from
/// a sampled animation node so subsequent rendering passes preserve interpolated
/// values instead of re-resolving static tokens or failing on stripped layouts.
pub(crate) fn clear_sampled_design_system_links(node: &mut Node) {
    let keep_component = node.instance.is_some();
    node.bindings.retain(|key, _| {
        !crate::design_system::valid_property(key)
            || (keep_component
                && (key.starts_with("componentOverrides.")
                    || key.starts_with("componentVariants.")))
    });
    node.style_refs.clear();
    node.sketch_layer_style_overridden = false;
    node.sketch_text_style_overridden = false;
}
pub(crate) fn color(
    a: &str,
    b: &str,
    t: f64,
    settings: Option<crate::color::ColorSettings>,
) -> String {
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
    // Decompose into R(θ) · shear · diag(sx, sy) with sx > 0 and sign(sy) = sign(det).
    // Both (θ, sx, sy, shear) and (θ + π, -sx, -sy, shear) reconstruct the exact same
    // endpoint matrix: R(θ+π)·diag(-sx,-sy) = R(θ)·diag(sx,sy). When determinant signs
    // differ (a reflection / flip), choose the target representation with smaller |Δθ|
    // so horizontal flips (scaleX: +1 → -1) fold along X and vertical flips
    // (scaleY: +1 → -1) fold along Y without a bogus 180° rotation.
    let decompose = |m: Transform| {
        let [a, b, c, d, x, y] = m.0;
        let sx = a.hypot(b);
        let sy = (a * d - b * c) / sx;
        let angle = b.atan2(a);
        [x, y, angle, sx, sy, (a * c + b * d) / (sx * sy)]
    };
    let da = decompose(a);
    let mut db = decompose(b);
    let tau = std::f64::consts::TAU;
    let wrap_delta = |from: f64, to: f64| {
        let mut d = (to - from + std::f64::consts::PI).rem_euclid(tau) - std::f64::consts::PI;
        if d == -std::f64::consts::PI {
            d = std::f64::consts::PI;
        }
        d
    };
    let mut delta = wrap_delta(da[2], db[2]);
    if (da[4] < 0.) != (db[4] < 0.) {
        let alt_angle = db[2] + std::f64::consts::PI;
        let alt_delta = wrap_delta(da[2], alt_angle);
        if alt_delta.abs() < delta.abs()
            || ((alt_delta.abs() - delta.abs()).abs() <= 1e-12 && db[4] < 0.)
        {
            db[2] = alt_angle;
            db[3] = -db[3];
            db[4] = -db[4];
            delta = alt_delta;
        }
    }
    let angle = da[2] + (delta + turns * tau) * t;
    let (s, c) = angle.sin_cos();
    let interp_scale = |a_val: f64, b_val: f64| {
        if a_val > 0. && b_val > 0. {
            clamp_finite(mix(a_val, b_val, t), 0.0001, 1e6)
        } else if a_val < 0. && b_val < 0. {
            clamp_finite(mix(a_val, b_val, t), -1e6, -0.0001)
        } else {
            let raw = clamp_finite(mix(a_val, b_val, t), -1e6, 1e6);
            if raw.abs() < 0.0001 {
                // A reflection passes through a singular axis exactly at the midpoint.
                // Keep the sampled pose invertible while preserving the flip direction.
                if raw < 0. || (raw == 0. && a_val + b_val < 0.) {
                    -0.0001
                } else {
                    0.0001
                }
            } else {
                raw
            }
        }
    };
    let sx = interp_scale(da[3], db[3]);
    let sy = interp_scale(da[4], db[4]);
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
    out.visible = if t >= 0.5 { b.visible } else { a.visible };
    out.color = color(&a.color, &b.color, t, settings);
    out.opacity = clamp_finite(mix(a.opacity, b.opacity, t), 0., 1.);
    out.angle = mix_angle_deg(a.angle, b.angle, t);
    if a.shader != b.shader && t >= 0.5 {
        out.shader = b.shader.clone();
    }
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
    let width = clamp_finite(mix(a.width, b.width, t), 0.01, 1e7);
    let height = clamp_finite(mix(a.height, b.height, t), 0.01, 1e7);
    let visible = a.visible || b.visible;
    let opacity = if a.visible && b.visible {
        mix(a.opacity, b.opacity, t)
    } else {
        let start = if a.visible { a.opacity } else { 0. };
        let end = if b.visible { b.opacity } else { 0. };
        mix(start, end, t)
    };
    let mut out = Pose {
        kind: a.kind.clone(),
        transform: transform_around_pivot(
            a.transform,
            b.transform,
            t,
            turns,
            [a.width * 0.5, a.height * 0.5],
            [b.width * 0.5, b.height * 0.5],
            [width * 0.5, height * 0.5],
        ),
        width,
        height,
        opacity: clamp_finite(opacity, 0., 1.),
        visible,
        radii: a.radii,
        smoothing: clamp_finite(mix(a.smoothing, b.smoothing, t), 0., 1.),
        arc: a.arc,
        corner_radius: clamp_finite(mix(a.corner_radius, b.corner_radius, t), 0., 1e7),
        inner_radius: match (a.inner_radius, b.inner_radius) {
            (Some(left), Some(right)) => Some(clamp_finite(mix(left, right, t), 0., 1.)),
            (Some(left), None) => Some(clamp_finite(mix(left, 0.45, t), 0., 1.)),
            (None, Some(right)) => Some(clamp_finite(mix(0.45, right, t), 0., 1.)),
            (None, None) => None,
        },
        fills: a
            .fills
            .iter()
            .zip(&b.fills)
            .map(|(a, b)| paint(a, b, t, settings))
            .collect(),
        strokes: a.strokes.clone(),
        effects: a.effects.clone(),
        network: a.network.clone(),
        vector_geometry: a.vector_geometry.clone(),
        layout_gap: a.layout_gap,
        spatial: a.spatial.clone(),
    };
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
    for ((s, a), b) in out.strokes.iter_mut().zip(&a.strokes).zip(&b.strokes) {
        s.visible = if t >= 0.5 { b.visible } else { a.visible };
        s.width = clamp_finite(mix(a.width, b.width, t), 0., 4096.);
        s.dash_offset = clamp_finite(mix(a.dash_offset, b.dash_offset, t), -1e7, 1e7);
        // A corner-centering switch has no intermediate state.
        s.center_dashes = a.center_dashes;
        if a.side_weights.is_some() || b.side_weights.is_some() {
            let left = a.side_weights.as_deref().copied().unwrap_or([a.width; 4]);
            let right = b.side_weights.as_deref().copied().unwrap_or([b.width; 4]);
            s.side_weights = Some(Box::new(std::array::from_fn(|i| {
                clamp_finite(mix(left[i], right[i], t), 0., 1e4)
            })));
            s.stroke_side = if t >= 0.5 {
                b.stroke_side
            } else {
                a.stroke_side
            };
        }
        s.paint = paint(&a.paint, &b.paint, t, settings);
    }
    for ((e, a), b) in out.effects.iter_mut().zip(&a.effects).zip(&b.effects) {
        e.visible = if t >= 0.5 { b.visible } else { a.visible };
        e.color = color(&a.color, &b.color, t, settings);
        e.radius = clamp_finite(mix(a.radius, b.radius, t), 0., 1000.);
        e.x = clamp_finite(mix(a.x, b.x, t), -1e7, 1e7);
        e.y = clamp_finite(mix(a.y, b.y, t), -1e7, 1e7);
        e.spread = clamp_finite(mix(a.spread, b.spread, t), -1e7, 1e7);
        e.opacity = clamp_finite(mix(a.opacity, b.opacity, t), 0., 1.);
        e.amount = if e.kind == "glass" {
            clamp_finite(mix(a.amount, b.amount, t), 0., 1000.)
        } else {
            clamp_finite(mix(a.amount, b.amount, t), -1e7, 1e7)
        };
        e.motion_angle = mix_angle_deg(a.motion_angle, b.motion_angle, t);
        if a.shader != b.shader && t >= 0.5 {
            e.shader = b.shader.clone();
        }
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
            if left.mode == right.mode {
                out_noise.secondary_color = match (
                    left.secondary_color.as_deref(),
                    right.secondary_color.as_deref(),
                ) {
                    (Some(ac), Some(bc)) => Some(color(ac, bc, t, settings)),
                    _ if t >= 0.5 => right.secondary_color.clone(),
                    _ => left.secondary_color.clone(),
                };
            } else if t >= 0.5 {
                out_noise.mode = right.mode.clone();
                out_noise.secondary_color = right.secondary_color.clone();
            }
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
            o.material = if t >= 0.5 {
                b.material.clone()
            } else {
                a.material.clone()
            };
            o.tint_color = match (a.tint_color.as_deref(), b.tint_color.as_deref()) {
                (Some(ac), Some(bc)) => Some(glass_tint_color(ac, bc, t, settings)),
                _ if t >= 0.5 => b.tint_color.clone(),
                _ => a.tint_color.clone(),
            };
            o.light_angle = mix_angle_deg(a.light_angle, b.light_angle, t);
        }
        if let (Some(o), Some(a), Some(b)) =
            (&mut e.gradient_blur, &a.gradient_blur, &b.gradient_blur)
        {
            o.start =
                std::array::from_fn(|i| clamp_finite(mix(a.start[i], b.start[i], t), -1e7, 1e7));
            o.end = std::array::from_fn(|i| clamp_finite(mix(a.end[i], b.end[i], t), -1e7, 1e7));
            o.start_count = clamp_finite(mix(a.start_count, b.start_count, t), 0., 64.);
            o.end_count = clamp_finite(mix(a.end_count, b.end_count, t), 0., 64.);
            match (&mut o.sketch, &a.sketch, &b.sketch) {
                (Some(os), Some(left), Some(right))
                    if left.shape == right.shape && left.stops.len() == right.stops.len() =>
                {
                    os.ellipse = clamp_finite(mix(left.ellipse, right.ellipse, t), 0., 1e6);
                    let mut prev_offset = 0.;
                    for ((out_stop, ls), rs) in
                        os.stops.iter_mut().zip(&left.stops).zip(&right.stops)
                    {
                        let offset = clamp_finite(mix(ls.offset, rs.offset, t), prev_offset, 1.);
                        prev_offset = offset;
                        out_stop.offset = offset;
                        out_stop.strength =
                            clamp_finite(mix(ls.strength, rs.strength, t), 0., 1.);
                    }
                }
                _ if t >= 0.5 => {
                    o.sketch = b.sketch.clone();
                }
                _ => {}
            }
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
    if a.spatial.is_some() || b.spatial.is_some() {
        let neutral = crate::spatial::Pose {
            rotate_x: 0.,
            rotate_y: 0.,
            rotate_z: 0.,
            depth: 0.,
            origin: [0.5, 0.5],
            backface_visible: true,
            visible: true,
            extrusion: None,
        };
        let sa = a.spatial.as_ref().unwrap_or(&neutral);
        let sb = b.spatial.as_ref().unwrap_or(&neutral);
        let step_pose = if t < 0.5 { sa } else { sb };
        out.spatial = Some(crate::spatial::Pose {
            rotate_x: clamp_finite(mix(sa.rotate_x, sb.rotate_x, t), -36_000., 36_000.),
            rotate_y: clamp_finite(mix(sa.rotate_y, sb.rotate_y, t), -36_000., 36_000.),
            rotate_z: clamp_finite(mix(sa.rotate_z, sb.rotate_z, t), -36_000., 36_000.),
            depth: clamp_finite(mix(sa.depth, sb.depth, t), -1e6, 1e6),
            origin: [
                clamp_finite(mix(sa.origin[0], sb.origin[0], t), 0., 1.),
                clamp_finite(mix(sa.origin[1], sb.origin[1], t), 0., 1.),
            ],
            backface_visible: step_pose.backface_visible,
            visible: step_pose.visible,
            extrusion: step_pose.extrusion.clone(),
        });
    }
    if let (Some(out), Some(a), Some(b)) = (&mut out.network, &a.network, &b.network) {
        let out = std::sync::Arc::make_mut(out);
        for ((v, a), b) in out.vertices.iter_mut().zip(&a.vertices).zip(&b.vertices) {
            v.x = clamp_finite(mix(a.x, b.x, t), -1e7, 1e7);
            v.y = clamp_finite(mix(a.y, b.y, t), -1e7, 1e7);
        }
        let has_mixed_handles = a.edges.iter().zip(&b.edges).any(|(ea, eb)| {
            ea.c1.is_some() != eb.c1.is_some()
                || ea.c2.is_some() != eb.c2.is_some()
                || (ea.c1.is_some() != ea.c2.is_some())
        });
        let a_pts: Option<std::collections::HashMap<&str, crate::math::Point>> = has_mixed_handles
            .then(|| a.vertices.iter().map(|v| (v.id.as_str(), v.point())).collect());
        let b_pts: Option<std::collections::HashMap<&str, crate::math::Point>> = has_mixed_handles
            .then(|| b.vertices.iter().map(|v| (v.id.as_str(), v.point())).collect());
        for ((e, ea), eb) in out.edges.iter_mut().zip(&a.edges).zip(&b.edges) {
            if ea.c1.is_none() && ea.c2.is_none() && eb.c1.is_none() && eb.c2.is_none() {
                e.c1 = None;
                e.c2 = None;
            } else if let (Some(ac1), Some(ac2), Some(bc1), Some(bc2)) =
                (ea.c1, ea.c2, eb.c1, eb.c2)
            {
                let p1 = ac1.lerp(bc1, t);
                let p2 = ac2.lerp(bc2, t);
                e.c1 = Some(crate::math::Point::new(
                    clamp_finite(p1.x, -1e7, 1e7),
                    clamp_finite(p1.y, -1e7, 1e7),
                ));
                e.c2 = Some(crate::math::Point::new(
                    clamp_finite(p2.x, -1e7, 1e7),
                    clamp_finite(p2.y, -1e7, 1e7),
                ));
            } else if let (Some(amap), Some(bmap)) = (&a_pts, &b_pts)
                && let (Some(&af), Some(&at), Some(&bf), Some(&bt)) = (
                    amap.get(ea.from.as_str()),
                    amap.get(ea.to.as_str()),
                    bmap.get(eb.from.as_str()),
                    bmap.get(eb.to.as_str()),
                )
            {
                let (ac1, ac2) =
                    crate::vector_geometry::edge_cubic_controls(af, at, ea.c1, ea.c2)
                        .unwrap_or_else(|| (af.lerp(at, 1. / 3.), af.lerp(at, 2. / 3.)));
                let (bc1, bc2) =
                    crate::vector_geometry::edge_cubic_controls(bf, bt, eb.c1, eb.c2)
                        .unwrap_or_else(|| (bf.lerp(bt, 1. / 3.), bf.lerp(bt, 2. / 3.)));
                let p1 = ac1.lerp(bc1, t);
                let p2 = ac2.lerp(bc2, t);
                e.c1 = Some(crate::math::Point::new(
                    clamp_finite(p1.x, -1e7, 1e7),
                    clamp_finite(p1.y, -1e7, 1e7),
                ));
                e.c2 = Some(crate::math::Point::new(
                    clamp_finite(p2.x, -1e7, 1e7),
                    clamp_finite(p2.y, -1e7, 1e7),
                ));
            } else {
                e.c1 = ea.c1.zip(eb.c1).map(|(a, b)| {
                    let p = a.lerp(b, t);
                    crate::math::Point::new(
                        clamp_finite(p.x, -1e7, 1e7),
                        clamp_finite(p.y, -1e7, 1e7),
                    )
                });
                e.c2 = ea.c2.zip(eb.c2).map(|(a, b)| {
                    let p = a.lerp(b, t);
                    crate::math::Point::new(
                        clamp_finite(p.x, -1e7, 1e7),
                        clamp_finite(p.y, -1e7, 1e7),
                    )
                });
            }
        }
    }
    if let (Some(a_vg), Some(b_vg)) = (&a.vector_geometry, &b.vector_geometry)
        && a_vg != b_vg
        && vector_geometries_compatible(Some(a_vg), Some(b_vg))
    {
        let fill = interpolate_curves(&a_vg.fill, &b_vg.fill, t);
        let stroke = match (&a_vg.stroke, &b_vg.stroke) {
            (None, None) => None,
            (Some(sa), Some(sb)) => Some(interpolate_curves(sa, sb, t)),
            (None, Some(sb)) => Some(interpolate_curves(&a_vg.fill, sb, t)),
            (Some(sa), None) => Some(interpolate_curves(sa, &b_vg.fill, t)),
        };
        out.vector_geometry = Some(std::sync::Arc::new(
            crate::vector_geometry::VectorGeometry {
                fill_rule: a_vg.fill_rule.clone(),
                fill,
                stroke,
                corner_source: None,
            },
        ));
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
    let needs_ds_resolve = doc.design_system.is_some()
        && clip.tracks.iter().any(|track| {
            result.nodes.get(&track.node_id).is_some_and(|n| {
                n.instance_origin.is_none()
                    && n.instance.is_none()
                    && (!n.bindings.is_empty() || !n.style_refs.is_empty())
            })
        });
    let default_modes = crate::design_system::Modes::default();
    let mode_contexts = if needs_ds_resolve && crate::design_system::has_mode_selections(doc) {
        Some(crate::design_system::node_mode_contexts(doc)?)
    } else {
        None
    };
    let mut style_cache = crate::design_system::ParsedStyleCache::default();
    for track in &clip.tracks {
        let index = track.keyframes.partition_point(|k| k.time_ms <= local_ms);
        let (mut value, path_progress) = if index == 0 {
            (track.keyframes[0].value.clone(), 0.0f64)
        } else if index == track.keyframes.len() {
            (track.keyframes[index - 1].value.clone(), 1.0f64)
        } else {
            let a = &track.keyframes[index - 1];
            let b = &track.keyframes[index];
            let span = b.time_ms - a.time_ms;
            let eased = a.easing.sample((local_ms - a.time_ms) / span, span);
            // `rotationTurns` is the total for the whole track. Passing it to
            // every adjacent segment rotated N-1 full turns (3 keyframes = 720°).
            let segments = track.keyframes.len().saturating_sub(1).max(1) as f64;
            let first_ms = track.keyframes[0].time_ms;
            let total_span = track.keyframes[track.keyframes.len() - 1].time_ms - first_ms;
            let u = if total_span > 0. {
                (((a.time_ms + eased * span) - first_ms) / total_span).clamp(0., 1.)
            } else {
                0.
            };
            let mut pose = interpolate(
                &a.value,
                &b.value,
                eased,
                f64::from(track.rotation_turns) / segments,
                doc.color_management,
            );
            // Smart Animate switches style visibility at the midpoint. A
            // timeline holds these discrete flags until the next keyframe,
            // even if the easing curve reaches or passes 1 early.
            for (fill, start) in pose.fills.iter_mut().zip(&a.value.fills) {
                fill.visible = start.visible;
            }
            for (stroke, start) in pose.strokes.iter_mut().zip(&a.value.strokes) {
                stroke.visible = start.visible;
                stroke.paint.visible = start.paint.visible;
            }
            for (effect, start) in pose.effects.iter_mut().zip(&a.value.effects) {
                effect.visible = start.visible;
            }
            (pose, u)
        };
        if let Some(motion_path) = &track.motion_path
            && let Some((px, py, tangent_rad)) = motion_path.sample(path_progress)
        {
            let [a, b, c, d, _, _] = value.transform.0;
            if motion_path.orient_to_path {
                let mut sx = a.hypot(b);
                if sx < 1e-6 {
                    sx = 1.;
                }
                let mut sy = (a * d - b * c) / sx;
                if sy.abs() < 1e-6 {
                    sy = 1.;
                }
                let shear = (a * c + b * d) / (sx * sy);
                let (sin, cos) = tangent_rad.sin_cos();
                let m0 = clamp_finite(cos * sx, -1e7, 1e7);
                let m1 = clamp_finite(sin * sx, -1e7, 1e7);
                let m2 = clamp_finite((cos * shear - sin) * sy, -1e7, 1e7);
                let m3 = clamp_finite((sin * shear + cos) * sy, -1e7, 1e7);
                value.transform = Transform([m0, m1, m2, m3, px, py]);
            } else {
                value.transform.0[4] = px;
                value.transform.0[5] = py;
            }
        }
        if value.layout_gap.is_some() {
            spacing_ids.push(track.node_id.clone());
        }
        let node = result
            .nodes
            .get_mut(&track.node_id)
            .ok_or("Animation target disappeared")?;
        if doc.design_system.is_some()
            && node.instance_origin.is_none()
            && node.instance.is_none()
            && (!node.bindings.is_empty() || !node.style_refs.is_empty())
        {
            let modes = mode_contexts
                .as_ref()
                .and_then(|ctxs| ctxs.get(&track.node_id))
                .map_or(&default_modes, |ctx| &ctx.effective);
            let has_layout_gap = value.layout_gap.is_some();
            crate::design_system::resolve_node_with_cache(
                doc.design_system.as_ref(),
                node,
                modes,
                |field| matches!(field, "fills" | "strokes" | "effects"),
                |path| {
                    matches!(
                        path,
                        "width" | "height" | "opacity" | "visible" | "cornerRadius"
                    ) || path.starts_with("radii.")
                        || path.starts_with("fills.")
                        || path.starts_with("strokes.")
                        || path.starts_with("effects.")
                        || path.starts_with("strokeWeights.")
                        || (has_layout_gap && path == "layout.gap")
                },
                &mut style_cache,
                false,
            )?;
        }
        value.validate(node, doc.color_management, doc.schema_version)?;
        value.apply_owned(node);
        clear_sampled_design_system_links(node);
    }
    // Item spacing is part of the frame pose. Reflow the animated stacks so
    // Hug sizing and flow children (including tracked nodes) follow the
    // sampled gap. Padding and the other layout fields stay on the static node.
    if !spacing_ids.is_empty() {
        crate::layout::reflow_animated_stacks(&mut result, &spacing_ids, fonts)?;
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
mod issue_2636_tests;
#[cfg(test)]
mod issues_6710_6712_tests;

#[cfg(test)]
mod ae_motion_tests {
    use super::*;
    use serde_json::json;

    fn base_doc() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 42,
            "id": "ae-doc",
            "name": "AE Motion",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["n1"]}],
            "nodes": {
                "n1": {
                    "id": "n1",
                    "kind": "rectangle",
                    "name": "Card",
                    "width": 100.0,
                    "height": 80.0,
                    "spatial": {
                        "pose": {
                            "rotateX": 0.0,
                            "rotateY": 0.0,
                            "rotateZ": 0.0,
                            "depth": 0.0,
                            "origin": [0.5, 0.5],
                            "backfaceVisible": true,
                            "visible": true
                        }
                    }
                }
            }
        }))
        .unwrap()
    }

    #[test]
    fn spatial_pose_keyframing_interpolates_and_applies_to_node() {
        let mut doc = base_doc();
        let start_pose = Pose::from(&doc.nodes["n1"]);
        let mut end_pose = start_pose.clone();
        end_pose.spatial = Some(crate::spatial::Pose {
            rotate_x: 40.0,
            rotate_y: -60.0,
            rotate_z: 90.0,
            depth: 120.0,
            origin: [0.2, 0.8],
            backface_visible: false,
            visible: true,
            extrusion: None,
        });
        doc.animations = vec![Clip {
            id: "c1".into(),
            name: "3D Flip".into(),
            page_id: "p1".into(),
            duration_ms: 1000.0,
            delay_ms: 0.0,
            repeat: Repeat::Once,
            tracks: vec![Track {
                node_id: "n1".into(),
                rotation_turns: 0,
                motion_path: None,
                keyframes: vec![
                    Keyframe {
                        time_ms: 0.0,
                        value: start_pose,
                        easing: Easing::Linear,
                    },
                    Keyframe {
                        time_ms: 1000.0,
                        value: end_pose,
                        easing: Easing::Linear,
                    },
                ],
            }],
            motion: None,
            motion_blur: None,
        }];

        let (mid, _) = sample(
            &doc,
            &Sample {
                clip_id: "c1".into(),
                time_ms: 500.0,
            },
        )
        .unwrap();
        let sp = mid.nodes["n1"]
            .spatial
            .as_ref()
            .unwrap()
            .pose
            .as_ref()
            .unwrap();
        assert!((sp.rotate_x - 20.0).abs() < 1e-6);
        assert!((sp.rotate_y - -30.0).abs() < 1e-6);
        assert!((sp.rotate_z - 45.0).abs() < 1e-6);
        assert!((sp.depth - 60.0).abs() < 1e-6);
        assert!((sp.origin[0] - 0.35).abs() < 1e-6);
        assert!((sp.origin[1] - 0.65).abs() < 1e-6);

        // Fail closed on out-of-bounds spatial angles.
        doc.animations[0].tracks[0].keyframes[1]
            .value
            .spatial
            .as_mut()
            .unwrap()
            .rotate_x = 99999.0;
        assert!(validate(&doc).is_err());
    }

    #[test]
    fn spatial_motion_path_evaluates_cubic_curve_and_orient_to_path() {
        let mut doc = base_doc();
        let p0 = Pose::from(&doc.nodes["n1"]);
        let p1 = p0.clone();
        doc.animations = vec![Clip {
            id: "c-path".into(),
            name: "Arc Move".into(),
            page_id: "p1".into(),
            duration_ms: 1000.0,
            delay_ms: 0.0,
            repeat: Repeat::Once,
            tracks: vec![Track {
                node_id: "n1".into(),
                rotation_turns: 0,
                motion_path: Some(MotionPath {
                    points: vec![
                        MotionPathPoint {
                            x: 0.0,
                            y: 0.0,
                            in_x: None,
                            in_y: None,
                            out_x: Some(0.0),
                            out_y: Some(200.0),
                        },
                        MotionPathPoint {
                            x: 200.0,
                            y: 0.0,
                            in_x: Some(200.0),
                            in_y: Some(200.0),
                            out_x: None,
                            out_y: None,
                        },
                    ],
                    orient_to_path: true,
                }),
                keyframes: vec![
                    Keyframe {
                        time_ms: 0.0,
                        value: p0,
                        easing: Easing::Linear,
                    },
                    Keyframe {
                        time_ms: 1000.0,
                        value: p1,
                        easing: Easing::Linear,
                    },
                ],
            }],
            motion: None,
            motion_blur: None,
        }];

        let (mid, _) = sample(
            &doc,
            &Sample {
                clip_id: "c-path".into(),
                time_ms: 500.0,
            },
        )
        .unwrap();
        let m = mid.nodes["n1"].transform.0;
        // Midpoint of symmetric arch (0,0)->(0,200)->(200,200)->(200,0) is (100, 150) with horizontal tangent (angle ~ 0).
        assert!((m[4] - 100.0).abs() < 0.5, "expected x ~ 100, got {}", m[4]);
        assert!((m[5] - 150.0).abs() < 0.5, "expected y ~ 150, got {}", m[5]);
        let angle_mid = m[1].atan2(m[0]).to_degrees();
        assert!(
            angle_mid.abs() < 2.0,
            "expected tangent ~ 0 deg, got {angle_mid}"
        );

        let (early, _) = sample(
            &doc,
            &Sample {
                clip_id: "c-path".into(),
                time_ms: 50.0,
            },
        )
        .unwrap();
        let em = early.nodes["n1"].transform.0;
        let angle_early = em[1].atan2(em[0]).to_degrees();
        assert!(
            angle_early > 45.0,
            "expected steep upward tangent early, got {angle_early}"
        );

        // Reject malformed path with fewer than 2 points.
        doc.animations[0].tracks[0]
            .motion_path
            .as_mut()
            .unwrap()
            .points
            .pop();
        assert!(validate(&doc).is_err());
    }

    #[test]
    fn motion_blur_bounds_and_subframe_offsets() {
        let mut doc = base_doc();
        let p0 = Pose::from(&doc.nodes["n1"]);
        doc.animations = vec![Clip {
            id: "c-blur".into(),
            name: "Blur".into(),
            page_id: "p1".into(),
            duration_ms: 1000.0,
            delay_ms: 0.0,
            repeat: Repeat::Once,
            tracks: vec![Track {
                node_id: "n1".into(),
                rotation_turns: 0,
                motion_path: None,
                keyframes: vec![Keyframe {
                    time_ms: 0.0,
                    value: p0,
                    easing: Easing::Linear,
                }],
            }],
            motion: None,
            motion_blur: Some(MotionBlur {
                enabled: true,
                shutter_angle: 180.0,
                samples: 5,
            }),
        }];
        assert!(validate(&doc).is_ok());
        let offsets = doc.animations[0]
            .motion_blur
            .unwrap()
            .subframe_offsets_ms(25.0);
        assert_eq!(offsets.len(), 5);
        // At 25fps (40ms frame) with 180deg shutter -> 20ms window centered [-10, -5, 0, +5, +10].
        assert!((offsets[0] - -10.0).abs() < 1e-6);
        assert!((offsets[2] - 0.0).abs() < 1e-6);
        assert!((offsets[4] - 10.0).abs() < 1e-6);

        // Reject out-of-bounds samples or shutterAngle.
        doc.animations[0].motion_blur = Some(MotionBlur {
            enabled: true,
            shutter_angle: 180.0,
            samples: 1,
        });
        assert!(validate(&doc).is_err());
        doc.animations[0].motion_blur = Some(MotionBlur {
            enabled: true,
            shutter_angle: 400.0,
            samples: 4,
        });
        assert!(validate(&doc).is_err());
    }

    #[test]
    fn line_to_cubic_network_and_vector_geometry_morph_smoothly() {
        use crate::math::Point;
        use crate::scene::{Edge, Network, Vertex};
        use crate::vector_geometry::{Curve, VectorGeometry};

        let straight = Network {
            filled_faces: None,
            curve_modes: None,
            fill_rule: "nonzero".into(),
            vertices: vec![
                Vertex { id: "v0".into(), x: 0.0, y: 0.0 },
                Vertex { id: "v1".into(), x: 90.0, y: 0.0 },
                Vertex { id: "v2".into(), x: 90.0, y: 90.0 },
            ],
            edges: vec![
                Edge { id: "e0".into(), from: "v0".into(), to: "v1".into(), c1: None, c2: None },
                Edge { id: "e1".into(), from: "v1".into(), to: "v2".into(), c1: None, c2: None },
                Edge { id: "e2".into(), from: "v2".into(), to: "v0".into(), c1: None, c2: None },
            ],
        };
        let mut curved = straight.clone();
        curved.edges[0].c1 = Some(Point::new(30.0, 60.0));
        curved.edges[0].c2 = Some(Point::new(60.0, 60.0));
        // Single-handle quadratic edge on e1 should also elevate cleanly.
        curved.edges[1].c1 = Some(Point::new(120.0, 45.0));
        assert!(networks_compatible(Some(&straight), Some(&curved)));

        let vg_line = VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Line([90.0, 0.0]),
                Curve::Line([90.0, 90.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        };
        let vg_curve = VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Cubic([30.0, 60.0, 60.0, 60.0, 90.0, 0.0]),
                Curve::Quad([120.0, 45.0, 90.0, 90.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        };
        let vg_mismatch = VectorGeometry {
            fill_rule: "nonzero".into(),
            fill: vec![
                Curve::Move([0.0, 0.0]),
                Curve::Line([90.0, 0.0]),
                Curve::Close,
            ],
            stroke: None,
            corner_source: None,
        };
        assert!(vector_geometries_compatible(Some(&vg_line), Some(&vg_curve)));
        assert!(!vector_geometries_compatible(
            Some(&vg_line),
            Some(&vg_mismatch)
        ));

        let mut base = base_doc();
        base.schema_version = 40;
        let n1 = base.nodes.get_mut("n1").unwrap();
        n1.kind = "vector".into();
        n1.network = Some(std::sync::Arc::new(straight.clone()));
        n1.vector_geometry = Some(std::sync::Arc::new(vg_line.clone()));

        let start = Pose::from(&base.nodes["n1"]);
        let mut end = start.clone();
        end.network = Some(std::sync::Arc::new(curved.clone()));
        end.vector_geometry = Some(std::sync::Arc::new(vg_curve.clone()));
        assert!(compatible(&start, &end));

        let mid = interpolate(&start, &end, 0.5, 0.0, None);
        let mid_net = mid.network.as_ref().expect("interpolated network");
        // Straight line (0,0)->(90,0) elevates to handles (30,0) and (60,0); halfway to (30,60)/(60,60) is (30,30)/(60,30).
        let e0_c1 = mid_net.edges[0].c1.expect("elevated c1");
        let e0_c2 = mid_net.edges[0].c2.expect("elevated c2");
        assert!((e0_c1.x - 30.0).abs() < 1e-6 && (e0_c1.y - 30.0).abs() < 1e-6);
        assert!((e0_c2.x - 60.0).abs() < 1e-6 && (e0_c2.y - 30.0).abs() < 1e-6);
        // Pure straight-to-straight edge e2 stays straight (no spurious handles).
        assert!(mid_net.edges[2].c1.is_none() && mid_net.edges[2].c2.is_none());

        let mid_vg = mid.vector_geometry.as_ref().expect("interpolated vg");
        mid_vg.validate().expect("morphed vector geometry must stay valid");
        match mid_vg.fill[1] {
            Curve::Cubic([x1, y1, x2, y2, ex, ey]) => {
                assert!((x1 - 30.0).abs() < 1e-6 && (y1 - 30.0).abs() < 1e-6);
                assert!((x2 - 60.0).abs() < 1e-6 && (y2 - 30.0).abs() < 1e-6);
                assert!((ex - 90.0).abs() < 1e-6 && ey.abs() < 1e-6);
            }
            ref other => panic!("expected elevated Cubic segment, got {other:?}"),
        }
        // Line->Quad on fill[2] elevates to Cubic midway between collinear (90,30)/(90,60) and quad-elevated (110,30)/(110,60).
        match mid_vg.fill[2] {
            Curve::Cubic([x1, y1, x2, y2, ex, ey]) => {
                assert!((x1 - 100.0).abs() < 1e-6 && (y1 - 30.0).abs() < 1e-6);
                assert!((x2 - 100.0).abs() < 1e-6 && (y2 - 60.0).abs() < 1e-6);
                assert!((ex - 90.0).abs() < 1e-6 && (ey - 90.0).abs() < 1e-6);
            }
            ref other => panic!("expected elevated Cubic for line->quad, got {other:?}"),
        }
    }
}
