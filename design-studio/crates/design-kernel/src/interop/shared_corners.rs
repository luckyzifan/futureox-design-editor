// Layer styles carry a single corner profile and up to four radii in
// clockwise order. Unlike a rectangle's points, the style owns an opt-in.
use super::{sketch_bool, sketch_container_radii, sketch_corner_list};
use crate::design_system::SharedCorners;
use serde_json::{Map, Value, json};

const RECEIPT: &str = "nativeCornerSettings";

fn parse(value: &Value) -> Option<SharedCorners> {
    let c = value.get("corners")?;
    if c["_class"] != "MSImmutableStyleCorners" {
        return None;
    }
    let settings = SharedCorners {
        // Archives that predate the switch never controlled layer geometry.
        enabled: if let Some(skip) = value.get("skipCorners") {
            !sketch_bool(Some(skip))?
        } else {
            false
        },
        style: u8::try_from(c.get("style")?.as_u64()?).ok()?,
        radii: if c["radii"].as_array()?.is_empty() {
            [0.; 4]
        } else {
            sketch_container_radii(c)?
        },
        smoothing: if let Some(v) = c.get("smoothing") {
            v.as_f64()?
        } else {
            0.6
        },
        prefers_concentric: if let Some(v) = c.get("prefersConcentric") {
            sketch_bool(Some(v))?
        } else {
            false
        },
    };
    settings.valid().then_some(settings)
}

pub(super) fn read(value: &Value, fidelity: &mut Map<String, Value>) -> Option<SharedCorners> {
    let mut stored = Map::new();
    for key in ["corners", "skipCorners"] {
        if let Some(raw) = value.get(key) {
            stored.insert(key.into(), raw.clone());
        }
    }
    if !stored.is_empty() {
        fidelity.insert(RECEIPT.into(), Value::Object(stored));
    }
    parse(value)
}

pub(super) fn write(value: &mut Value, settings: Option<&SharedCorners>, fidelity: Option<&Value>) {
    let original = fidelity.and_then(|f| f.get(RECEIPT));
    let previous = original.and_then(parse);
    if let Some(source) = original {
        for key in ["corners", "skipCorners"] {
            if let Some(raw) = source.get(key) {
                value[key] = raw.clone();
            }
        }
    }
    // Preserve unrecognized profiles without trying to render them, and
    // don't replace a compact list or an absent legacy field on re-export.
    if previous.as_ref() == settings {
        return;
    }
    let Some(s) = settings else {
        value["skipCorners"] = json!(true);
        return;
    };
    value["skipCorners"] = json!(!s.enabled);
    let c = &mut value["corners"];
    if !c.is_object() {
        *c = json!({});
    }
    c["_class"] = json!("MSImmutableStyleCorners");
    if previous.as_ref().is_none_or(|p| p.radii != s.radii) {
        c["radii"] = json!(sketch_corner_list(s.radii));
    }
    c["style"] = json!(s.style);
    c["smoothing"] = json!(s.smoothing);
    c["prefersConcentric"] = json!(s.prefers_concentric);
}

pub(super) fn local_override(definition: &Value, layer_style: &Value) -> bool {
    let Some(shared) = parse(definition).filter(|s| s.enabled) else {
        return false;
    };
    let Some(local) = parse(layer_style) else {
        return false;
    };
    // An Auto layer can have a different resolved radius at each placement.
    shared.prefers_concentric != local.prefers_concentric
        || (!local.prefers_concentric
            && (shared.radii != local.radii
                || shared.style != local.style
                || (local.style == 1 && shared.smoothing != local.smoothing)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_and_dormant_styles_round_trip_verbatim() {
        for value in [
            json!({"skipCorners":true}),
            json!({"corners":{"_class":"MSImmutableStyleCorners","radii":[8,16],"style":2}}),
            json!({"skipCorners":false,"corners":{"_class":"MSImmutableStyleCorners","radii":[20],"style":99,"future":1}}),
            json!({"skipCorners":true,"corners":{"_class":"MSImmutableStyleCorners","radii":[8,16],"style":1,"smoothing":0.7}}),
        ] {
            let mut receipt = Map::new();
            let settings = read(&value, &mut receipt);
            assert!(settings.as_ref().is_none_or(|c| !c.enabled));
            let mut written = json!({});
            write(
                &mut written,
                settings.as_ref(),
                Some(&Value::Object(receipt)),
            );
            assert_eq!(written, value);
        }
    }
}
