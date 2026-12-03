//! An authored opacity ramp. Rendering lowers it only after layout, into
//! the existing private alpha-mask scene. The source node keeps its identity.
use crate::{
    interop,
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
            enabled: context["isProgressive"].as_bool().unwrap_or(false),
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
        interop::gradient_paint(
            &self.gradient(),
            1,
            [n.width, n.height],
            crate::color::ColorSpace::Srgb,
        )
        .expect("validated linear or radial gradient")
    }
}

// Limit projection to bounded contents. A rectangle mask must never
// silently crop a layer's outer effects or unbounded descendants.
pub(crate) fn supported(n: &Node) -> bool {
    !n.mask
        && n.boolean_operation.is_none()
        && n.component.is_none()
        && n.instance.is_none()
        && n.spatial.is_none()
        && n.repeat.is_none()
        && n.vector_brush.is_none()
        && n.blend == "normal"
        && !n.effects.iter().any(|e| e.visible)
        && !n
            .strokes
            .iter()
            .any(|s| s.visible && s.paint.visible && s.align != "inside")
        && (matches!(
            n.kind.as_str(),
            "rectangle" | "rect" | "image" | "ellipse" | "polygon" | "star"
        ) && n.children.is_empty()
            || n.kind == "frame" && n.clip)
}

pub(crate) fn active(n: &Node) -> bool {
    n.sketch_fade.as_ref().is_some_and(|f| f.enabled) && supported(n)
}

pub(crate) fn content_id(id: &str) -> String {
    crate::repeat::derived_id(&format!("sketch-fade-content/{id}"))
}
