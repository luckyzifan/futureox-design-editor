use super::{Error, Result, sketch_id};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn native_id(layer: &Value) -> Option<&str> {
    layer.get("do_objectID").and_then(Value::as_str)
}

pub(super) fn original_id(layer: &Value) -> Option<&str> {
    layer
        .pointer("/userInfo/com.futureox.design-kernel/originalId")
        .and_then(Value::as_str)
}

/// Sketch preserves userInfo when duplicating a layer. The archive assigns
/// object IDs and originalId is a hint for restoring editor IDs.
#[derive(Default)]
pub(super) struct SketchIdentities<'a> {
    native_ids: BTreeSet<String>,
    unique_aliases: BTreeMap<&'a str, bool>,
}

impl<'a> SketchIdentities<'a> {
    pub(super) fn new(pages: &[(&'a str, &'a Value)]) -> Result<Self> {
        let mut ids = Self::default();
        let mut layers = Vec::new();
        for &(file_id, page) in pages {
            ids.record(page, Some(file_id))?;
            if let Some(native) = native_id(page).filter(|id| !id.eq_ignore_ascii_case(file_id)) {
                ids.reserve_native(native)?;
            }
            layers.extend(page["layers"].as_array().into_iter().flatten());
        }
        while let Some(layer) = layers.pop() {
            ids.record(layer, native_id(layer))?;
            layers.extend(layer["layers"].as_array().into_iter().flatten());
        }
        Ok(ids)
    }

    fn reserve_native(&mut self, id: &str) -> Result<()> {
        if !self.native_ids.insert(id.to_ascii_uppercase()) {
            return Err(Error::InvalidDocument(
                "Repeated native Sketch object ID".into(),
            ));
        }
        Ok(())
    }

    fn record(&mut self, item: &'a Value, native: Option<&str>) -> Result<()> {
        if let Some(native) = native {
            self.reserve_native(native)?;
        }
        if let Some(alias) = original_id(item) {
            self.unique_aliases
                .entry(alias)
                .and_modify(|unique| *unique = false)
                .or_insert(true);
        }
        Ok(())
    }

    pub(super) fn resolve<'b>(&self, item: &'b Value, native: Option<&'b str>) -> Option<&'b str> {
        let Some(alias) = original_id(item) else {
            return native;
        };
        if self.native_ids.contains(&alias.to_ascii_uppercase())
            && !native.is_some_and(|id| id.eq_ignore_ascii_case(alias))
        {
            return native;
        }
        // Only a matching export ID can establish the original owner of an
        // alias shared by copies. The result is independent of layer order.
        if self.unique_aliases.get(alias) == Some(&true)
            || native.is_some_and(|id| id.eq_ignore_ascii_case(&sketch_id(alias)))
        {
            Some(alias)
        } else {
            native
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{interop, scene::Document};
    use serde_json::json;

    const COPY: &str = "A1000000-0000-4000-8000-000000000001";
    const OTHER: &str = "A1000000-0000-4000-8000-000000000002";

    fn rect(wire: &str, alias: &str, name: &str) -> Value {
        json!({
            "_class": "rectangle", "do_objectID": wire, "name": name, "isVisible": true,
            "frame": {"x": 16, "y": 22, "width": 208, "height": 190},
            "userInfo": {"com.futureox.design-kernel": {"originalId": alias}}
        })
    }

    fn import(layers: Vec<Value>) -> Result<Document> {
        let pages = BTreeMap::from([(
            "p".into(),
            json!({
                "_class": "page", "do_objectID": "p", "name": "Page", "layers": layers
            }),
        )]);
        let decoded = super::super::import_sketch_parts(
            &BTreeMap::new(),
            &json!({"app": "com.bohemiancoding.sketch3", "version": 197}),
            &json!({"pages": [{"_ref": "pages/p"}]}),
            &pages,
            None,
            &Default::default(),
            false,
        )?;
        Ok(super::super::finish_sketch_report(decoded)?.document)
    }

    #[test]
    fn native_duplicates_keep_original_identity_in_either_draw_order() {
        let native = sketch_id("panel");
        let original = rect(&native, "panel", "Panel");
        let copy = rect(COPY, "panel", "Panel copy");
        for reverse in [false, true] {
            let mut layers = vec![original.clone(), copy.clone()];
            let mut expected = vec!["panel", COPY];
            if reverse {
                layers.reverse();
                expected.reverse();
            }
            let control = import(
                layers
                    .iter()
                    .filter(|layer| layer["name"] == "Panel")
                    .cloned()
                    .collect(),
            )
            .unwrap();
            let imported = import(layers).unwrap();
            imported.validate().unwrap();
            assert_eq!(imported.pages[0].children, expected);
            assert_eq!(imported.nodes["panel"], control.nodes["panel"]);
            let copied = &imported.nodes[COPY];
            assert_eq!(copied.name, "Panel copy");
            assert_eq!([copied.width, copied.height], [208., 190.]);
            assert_eq!(copied.transform, imported.nodes["panel"].transform);

            let encoded = interop::export_sketch(&imported).unwrap();
            let reopened = interop::import_sketch_report(&encoded).unwrap().document;
            assert_eq!(reopened.pages[0].children, expected);
            assert_eq!(reopened.nodes[COPY].name, "Panel copy");
        }
    }

    #[test]
    fn aliased_layers_without_a_proven_owner_keep_their_native_ids() {
        let imported = import(vec![
            rect(COPY, "old-id", "Left"),
            rect(OTHER, "old-id", "Right"),
        ])
        .unwrap();
        assert_eq!(imported.pages[0].children, [COPY, OTHER]);
        assert_eq!(imported.nodes[COPY].name, "Left");
        assert_eq!(imported.nodes[OTHER].name, "Right");
    }

    #[test]
    fn native_flow_destinations_follow_their_own_wire_ids_after_duplication() {
        let native = sketch_id("screen");
        let mut original = rect(&native, "screen", "Screen");
        let mut copy = rect(COPY, "screen", "Screen copy");
        original["_class"] = json!("artboard");
        copy["_class"] = json!("artboard");
        let mut button = rect(OTHER, "button", "Go to copy");
        button["flow"] = json!({"destinationArtboardID": COPY});
        let imported = import(vec![original, copy, button]).unwrap();
        imported.validate().unwrap();
        let action = &imported.prototype.unwrap().interactions["button"][0].actions[0];
        assert_eq!(action.kind, "navigate");
        assert_eq!(action.target.as_deref(), Some(COPY));
    }

    #[test]
    fn an_alias_cannot_claim_another_native_object_id() {
        let mut right = rect(OTHER, "", "Right");
        right.as_object_mut().unwrap().remove("userInfo");
        let imported =
            import(vec![rect(COPY, &OTHER.to_ascii_lowercase(), "Left"), right]).unwrap();
        assert_eq!(imported.pages[0].children, [COPY, OTHER]);
    }

    #[test]
    fn duplicate_native_ids_are_rejected_even_with_distinct_aliases() {
        let result = import(vec![
            rect(COPY, "left", "Left"),
            rect(&COPY.to_ascii_lowercase(), "right", "Right"),
        ]);
        assert!(
            matches!(result, Err(Error::InvalidDocument(ref reason)) if reason == "Repeated native Sketch object ID")
        );
    }
}
