//! An authored opacity ramp. Rendering lowers it only after layout, into
//! the existing private alpha-mask scene. The source node keeps its identity.
use crate::{
    font::Fonts,
    interop,
    math::Transform,
    scene::{Node, Paint},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Stop {
    pub position: f64,
    pub alpha: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Fade {
    pub enabled: bool,
    pub radial: bool,
    pub from: [f64; 2],
    pub to: [f64; 2],
    pub ellipse: f64,
    pub stops: Vec<Stop>,
}

impl Fade {
    pub(crate) fn valid(&self) -> bool {
        self.from.iter().chain(&self.to).all(|v| v.abs() <= 1000.)
            && (self.to[0] - self.from[0]).hypot(self.to[1] - self.from[1]) > 1e-6
            && (self.ellipse == 0. || (1e-4..=1e4).contains(&self.ellipse))
            && (2..=crate::scene::MAX_GRADIENT_STOPS).contains(&self.stops.len())
            && self
                .stops
                .iter()
                .all(|s| (0. ..=1.).contains(&s.position) && (0. ..=1.).contains(&s.alpha))
            && self
                .stops
                .windows(2)
                .all(|p| p[0].position <= p[1].position)
    }

    pub(crate) fn read(context: &Value) -> Option<Box<Self>> {
        let g = &context["gradient"];
        let stops = g["stops"].as_array()?;
        if !(2..=crate::scene::MAX_GRADIENT_STOPS).contains(&stops.len()) {
            return None;
        }
        let fade = Self {
            enabled: context["isProgressive"]
                .as_bool()
                .unwrap_or(context["isProgressive"].as_u64() == Some(1)),
            radial: match g["gradientType"].as_u64()? {
                0 => false,
                1 => true,
                _ => return None,
            },
            from: interop::sketch_point(&g["from"])?,
            to: interop::sketch_point(&g["to"])?,
            ellipse: g["elipseLength"].as_f64().unwrap_or(0.),
            stops: stops
                .iter()
                .map(|s| {
                    Some(Stop {
                        position: s["position"].as_f64()?,
                        alpha: s["color"]["alpha"].as_f64()?,
                    })
                })
                .collect::<Option<_>>()?,
        };
        fade.valid().then(|| Box::new(fade))
    }

    fn gradient(&self) -> Value {
        let point = |[x, y]: [f64; 2]| format!("{{{x}, {y}}}");
        let stops: Vec<_> = self
            .stops
            .iter()
            .map(|s| {
                json!({
                    "_class":"gradientStop","position":s.position,"color":{
                        "_class":"color","red":1,"green":1,"blue":1,"alpha":s.alpha
                    }
                })
            })
            .collect();
        json!({"_class":"gradient","colorInterpolation":0,"elipseLength":self.ellipse,
            "from":point(self.from),"to":point(self.to),"gradientType":u8::from(self.radial),"stops":stops})
    }

    pub(crate) fn write(&self, context: &mut Value) {
        context["isProgressive"] = json!(self.enabled);
        if Self::read(context).as_deref() != Some(self) {
            context["gradient"] = self.gradient();
        }
    }

    pub(crate) fn paint(&self, n: &Node) -> Paint {
        let mut paint = interop::gradient_paint(
            &self.gradient(),
            1,
            [n.width, n.height],
            crate::color::ColorSpace::Srgb,
        )
        .expect("validated linear or radial gradient");
        if !self.radial {
            // The gradient's perpendicular lives in layer points, not in the
            // normalized unit square. A diagonal fade on a wide layer would
            // otherwise change direction, especially after expanding the mask.
            let [x, y] = self.from;
            let dx = self.to[0] - x;
            let dy = self.to[1] - y;
            let u = -dy * n.height / n.width;
            let v = dx * n.width / n.height;
            paint.transform = Some(Transform([dx, dy, u, v, x - u * 0.5, y - v * 0.5]));
        }
        paint
    }

    /// A fade affects the completed source, including outside borders, text
    /// overhang, blurs, shadows and overflowing children. Expand only the
    /// private coverage rectangle; keep the paint anchored to the layer.
    pub(crate) fn apply_to_mask(
        &self,
        doc: &crate::scene::Document,
        content: &Node,
        mask: &mut Node,
        fonts: &Fonts,
        slanted_interval: bool,
    ) -> Result<(), String> {
        let mut paint = self.paint(content);
        mask.width = content.width;
        mask.height = content.height;
        // A second rectangle on the same slanted edge would multiply
        // the shape's fractional coverage by itself. Extend the opacity
        // surface to the conservative render bounds and keep its original
        // endpoints. The shape and sibling silhouette still own clipping.
        if slanted_interval || content.transform.0[1] != 0. || content.transform.0[2] != 0.
            || content.effects.iter().any(|e| e.visible)
            || content
                .strokes
                .iter()
                .any(|s| s.visible && s.align != "inside")
            || !content.clip && !content.render_children().is_empty()
            || matches!(content.kind.as_str(), "text" | "path" | "vector")
            || content.network.is_some()
            || content.vector_geometry.is_some()
        {
            let [left, top, right, bottom] =
                crate::dirty_region::local_render_bounds(doc, content, fonts)?;
            let (width, height) = (right - left, bottom - top);
            if !width.is_finite() || !height.is_finite() || width <= 0. || height <= 0. {
                return Err("Unable to bound Sketch Fade".into());
            }
            let rebase = Transform([
                content.width / width,
                0.,
                0.,
                content.height / height,
                -left / width,
                -top / height,
            ]);
            let transform = rebase.concat(paint.transform.ok_or("Missing Sketch Fade geometry")?);
            transform.inverse()?;
            paint.transform = Some(transform);
            mask.transform = Transform([1., 0., 0., 1., left, top]);
            mask.width = width;
            mask.height = height;
        }
        mask.fills.push(paint);
        Ok(())
    }
}

pub(crate) fn supported(n: &Node) -> bool {
    (!n.mask || matches!(n.mask_type.as_deref(), Some("alpha" | "shape")))
        && n.spatial.is_none()
        && n.repeat.is_none()
        && n.vector_brush.is_none()
        && n.width > 0.
        && n.height > 0.
        && matches!(
            n.kind.as_str(),
            "rectangle"
                | "rect"
                | "image"
                | "ellipse"
                | "polygon"
                | "star"
                | "text"
                | "path"
                | "vector"
                | "group"
                | "frame"
                | "line"
        )
}

pub(crate) fn active(n: &Node) -> bool {
    n.sketch_fade.as_ref().is_some_and(|f| f.enabled) && supported(n)
}

pub(crate) fn content_id(id: &str) -> String {
    crate::repeat::derived_id(&format!("sketch-fade-content/{id}"))
}

pub(crate) fn mask_id(id: &str) -> String {
    crate::repeat::derived_id(&format!("sketch-fade-mask/{id}"))
}

pub(crate) fn interval_id(id: &str) -> String {
    crate::repeat::derived_id(&format!("sketch-fade-interval/{id}"))
}
