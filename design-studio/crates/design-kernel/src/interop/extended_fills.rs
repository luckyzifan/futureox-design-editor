//! Sketch may archive straight, extended RGB in sRGB and Display P3.
//! Keep it separate from preview-only clipping and editable opacity.
use super::*;

const PREFIX: &str = "sketchExtendedFill.";
pub(super) const NOTICE: &str = "Sketch extended RGB fills are retained in the original profile. The sRGB preview and visual exports use bounded channels. Other SDR displays may clip highlights.";

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    space: ColorSpace,
    channels: [f64; 3],
}

impl Source {
    fn valid(&self) -> bool {
        matches!(self.space, ColorSpace::Srgb | ColorSpace::DisplayP3)
            && self
                .channels
                .iter()
                .all(|c| c.is_finite() && c.abs() <= 65504.)
            && self.channels.iter().any(|c| !(0. ..=1.).contains(c))
    }

    fn model(&self) -> String {
        let (profile, [r, g, b]) = if self.space == ColorSpace::DisplayP3 {
            ("display-p3", self.channels)
        } else {
            // The unmanaged compositor accepts bounded sRGB. Do not move
            // every other layer in an imported file to linear-light blending.
            ("srgb", self.channels.map(|c| c.clamp(0., 1.)))
        };
        format!("color({profile} {r} {g} {b} / 1)")
    }
}

pub(super) fn capture(node: &mut Node, fills: &mut [(&Value, Paint)], space: ColorSpace) {
    for (i, (native, paint)) in fills.iter_mut().enumerate() {
        if paint.kind != "solid" {
            continue;
        }
        let c = adaptable_resolved(&native["color"]);
        let source = Source {
            space,
            channels: ["red", "green", "blue"].map(|k| f64_at(c, k)),
        };
        if !source.valid() {
            continue;
        }
        let raw = json!(source).to_string();
        paint.id = sketch_id(&format!("{PREFIX}{}/{i}/{raw}", node.id));
        paint.color = source.model();
        node.bindings.insert(format!("{PREFIX}{}", paint.id), raw);
    }
}

/// A different RGB edit invalidates this source record. Matching by paint
/// identity also preserves the right color if fills are reordered.
pub(super) fn restore(
    node: &Node,
    paint: &Paint,
    settings: ColorSettings,
) -> Result<Option<Value>> {
    if paint.kind != "solid" || paint.id.is_empty() {
        return Ok(None);
    }
    let Some(raw) = node.bindings.get(&format!("{PREFIX}{}", paint.id)) else {
        return Ok(None);
    };
    let invalid = || Error::Unsupported("Invalid original Sketch extended RGB fill".into());
    let source: Source = serde_json::from_str(raw).map_err(|_| invalid())?;
    if !source.valid() {
        return Err(invalid());
    }
    if source.model() != paint.color {
        return Ok(None);
    }
    if source.space != settings.document_space {
        return Err(Error::Unsupported("Sketch extended RGB must use the original document profile. Keep the FD file or explicitly convert the color.".into()));
    }
    let [red, green, blue] = source.channels;
    Ok(Some(
        json!({"_class":"color","red":red,"green":green,"blue":blue,"alpha":paint.opacity}),
    ))
}
