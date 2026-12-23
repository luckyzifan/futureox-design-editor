use super::*;
use crate::animation::Pose;
use crate::fig::export::{export_fig_owned, export_fig_relaxed_owned};
use serde_json::{Value, json};

fn color_controls_effect(id: &str) -> Value {
    json!({
        "id": id,
        "kind": "color-controls",
        "color": "#000000",
        "visible": true,
        "colorControls": {
            "brightness": 0.2,
            "contrast": 1.5,
            "saturation": 0.5,
            "hue": 0.0
        }
    })
}

fn shadow_effect(id: &str) -> Value {
    json!({
        "id": id,
        "kind": "shadow",
        "color": "#000000",
        "x": 2,
        "y": 2,
        "radius": 4,
        "visible": true
    })
}

fn color_controls_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "issues-5432-controls",
        "name": "FIG color controls discard",
        "pages": [{
            "id": "p",
            "name": "Page",
            "background": "#ffffff",
            "children": ["master", "instance", "layer", "styled"]
        }],
        "designSystem": {
            "collections": {
                "theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}
            },
            "activeModes": {"theme": "Light"},
            "variables": {
                "brand-color": {
                    "name": "Brand",
                    "collection": "theme",
                    "kind": "color",
                    "values": {"Light": "#112233", "Dark": "#ffffff"}
                },
                "shadow-radius": {
                    "name": "Radius",
                    "collection": "theme",
                    "kind": "number",
                    "values": {"Light": 4, "Dark": 8}
                }
            },
            "styles": {
                "effect-style": {
                    "name": "ExposureEffectStyle",
                    "kind": "effect",
                    "value": [
                        color_controls_effect("style-controls"),
                        shadow_effect("style-shadow")
                    ],
                    "bindings": {
                        "effects.0.color": "brand-color",
                        "effects.1.radius": "shadow-radius"
                    }
                },
                "controls-only-style": {
                    "name": "ControlsOnlyStyle",
                    "kind": "effect",
                    "value": [color_controls_effect("style-only-controls")],
                    "bindings": {
                        "effects.0.color": "brand-color"
                    }
                }
            }
        },
        "nodes": {
            "master": {
                "id": "master",
                "kind": "frame",
                "name": "Master",
                "width": 100,
                "height": 100,
                "children": ["child", "plain-child"],
                "component": {}
            },
            "child": {
                "id": "child",
                "kind": "rectangle",
                "name": "Child",
                "width": 40,
                "height": 40,
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            },
            "plain-child": {
                "id": "plain-child",
                "kind": "rectangle",
                "name": "Plain child",
                "width": 40,
                "height": 40,
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            },
            "instance": {
                "id": "instance",
                "kind": "frame",
                "name": "Controls instance",
                "width": 100,
                "height": 100,
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "child": {
                            "effects": [
                                color_controls_effect("override-controls"),
                                shadow_effect("override-shadow")
                            ],
                            "bindings": {
                                "effects.0.color": "brand-color",
                                "effects.1.radius": "shadow-radius"
                            }
                        },
                        "plain-child": {
                            "effects": [color_controls_effect("override-only-controls")],
                            "bindings": {
                                "effects.0.color": "brand-color"
                            }
                        }
                    }
                }
            },
            "layer": {
                "id": "layer",
                "kind": "rectangle",
                "name": "Controls layer",
                "width": 40,
                "height": 40,
                "effects": [
                    color_controls_effect("layer-controls"),
                    shadow_effect("layer-shadow")
                ],
                "bindings": {
                    "effects.0.color": "brand-color",
                    "effects.1.radius": "shadow-radius"
                }
            },
            "styled": {
                "id": "styled",
                "kind": "rectangle",
                "name": "Styled layer",
                "width": 40,
                "height": 40,
                "styleRefs": {"effects": "effect-style"},
                "effects": []
            }
        }
    }))
    .expect("controls fixture");
    doc.validate().expect("controls fixture validates");
    doc
}

#[test]
fn issue_5432_relaxed_export_discards_shared_instance_and_node_color_controls_and_reindexes_bindings()
 {
    let doc = color_controls_document();
    let before = serde_json::to_value(&doc).unwrap();
    let error = export_fig(&doc).expect_err("strict export must refuse color-controls");
    assert!(
        error.to_string().contains("color-controls effect"),
        "{error}"
    );
    let (bytes, _, notes, discarded) =
        export_fig_relaxed_owned(doc.clone(), None, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-color-controls-effect"),
        "{discarded:?}"
    );
    assert!(
        discarded
            .iter()
            .all(|note| note == "discarded-color-controls-effect"),
        "only color controls are discarded: {discarded:?}"
    );
    assert!(!bytes.is_empty());
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
    let reopened = import_fig_native(&bytes).expect("compatibility archive reopens");
    reopened.validate().expect("reopened document validates");
    assert!(
        notes.is_empty(),
        "discarding the incompatible effect must not leave a loss warning: {notes:?}"
    );

    let layer = reopened
        .nodes
        .values()
        .find(|node| node.name == "Controls layer")
        .expect("layer survives");
    assert_eq!(layer.effects.len(), 1);
    assert_eq!(layer.effects[0].kind, "shadow");
    assert!(
        layer.bindings.contains_key("effects.0.radius"),
        "shadow binding must reindex from 1 to 0: {:?}",
        layer.bindings
    );
    assert!(!layer.bindings.contains_key("effects.1.radius"));
    assert!(!layer.bindings.contains_key("effects.0.color"));

    let style = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "ExposureEffectStyle")
        .expect("effect style survives");
    let style_effects = style.value.as_array().expect("effect style value");
    assert_eq!(style_effects.len(), 1, "{style_effects:?}");
    assert_eq!(style_effects[0]["kind"], json!("shadow"));
    assert!(
        style.bindings.contains_key("effects.0.radius"),
        "style shadow binding must reindex: {:?}",
        style.bindings
    );
    assert!(!style.bindings.contains_key("effects.1.radius"));
    assert!(!style.bindings.contains_key("effects.0.color"));
    let controls_only = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "ControlsOnlyStyle")
        .expect("controls-only style survives");
    assert_eq!(controls_only.value, json!([]));
    assert!(controls_only.bindings.is_empty());

    let instance = reopened
        .nodes
        .values()
        .find(|node| node.name == "Controls instance")
        .expect("instance survives");
    let fields = instance
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .find(|fields| fields.contains_key("effects"))
        .expect("instance effects override survives");
    let override_effects = fields["effects"].as_array().expect("override effects");
    assert_eq!(override_effects.len(), 1, "{override_effects:?}");
    assert_eq!(override_effects[0]["kind"], json!("shadow"));
    let bindings = fields["bindings"].as_object().expect("override bindings");
    assert!(bindings.contains_key("effects.0.radius"), "{bindings:?}");
    assert!(!bindings.contains_key("effects.1.radius"));
    assert!(!bindings.contains_key("effects.0.color"));
    let empty_override = instance
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .find(|fields| {
            fields
                .get("effects")
                .and_then(Value::as_array)
                .is_some_and(Vec::is_empty)
        })
        .expect("controls-only override survives as an empty effect list");
    assert!(
        !empty_override.contains_key("bindings"),
        "{empty_override:?}"
    );
}

#[test]
fn issue_5432_export_warns_for_lossy_glass_texture_extended_collections_and_animations() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "issues-5432-lossy",
        "name": "FIG lossy features",
        "pages": [{
            "id": "p",
            "name": "Page",
            "background": "#ffffff",
            "children": ["glass", "grain", "blur"]
        }],
        "designSystem": {
            "collections": {
                "base": {
                    "name": "Base",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light"
                },
                "brand": {
                    "name": "Brand",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light",
                    "extendsCollectionId": "base",
                    "overrides": {"base-color": {"Dark": "#ff00aa"}}
                }
            },
            "activeModes": {"base": "Light", "brand": "Light"},
            "variables": {
                "base-color": {
                    "name": "Base Color",
                    "collection": "base",
                    "kind": "color",
                    "values": {"Light": "#112233", "Dark": "#445566"}
                }
            }
        },
        "nodes": {
            "glass": {
                "id": "glass",
                "kind": "rectangle",
                "name": "Liquid Glass",
                "width": 60,
                "height": 60,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "effects": [{
                    "id": "glass-fx",
                    "kind": "glass",
                    "color": "#000000",
                    "visible": true,
                    "sketchBackdrop": true,
                    "glass": {
                        "material": "tinted",
                        "tintColor": "#ff00aa",
                        "depth": 8,
                        "refraction": 0.5,
                        "dispersion": 0.2,
                        "lightAngle": 45,
                        "lightIntensity": 0.5
                    },
                    "colorControls": {
                        "brightness": 0.2,
                        "contrast": 1.5,
                        "saturation": 0.5,
                        "hue": 0.0
                    }
                }]
            },
            "grain": {
                "id": "grain",
                "kind": "rectangle",
                "name": "Grain",
                "width": 60,
                "height": 60,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "effects": [{
                    "id": "grain-fx",
                    "kind": "texture",
                    "color": "#000000",
                    "radius": 2,
                    "visible": true,
                    "texture": {
                        "noiseSize": [8, 8],
                        "clipToShape": true,
                        "noise": "gabor"
                    }
                }]
            },
            "blur": {
                "id": "blur",
                "kind": "rectangle",
                "name": "Blur with controls",
                "width": 60,
                "height": 60,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "effects": [{
                    "id": "blur-fx",
                    "kind": "background-blur",
                    "color": "#000000",
                    "radius": 8,
                    "visible": true,
                    "sketchBackdrop": true,
                    "colorControls": {
                        "brightness": 0.0,
                        "contrast": 1.0,
                        "saturation": 0.5,
                        "hue": 0.0
                    }
                }]
            }
        }
    }))
    .expect("lossy fixture");
    let pose = Pose::from(&doc.nodes["glass"]);
    doc.animations = serde_json::from_value(json!([{
        "id": "intro",
        "name": "Intro",
        "pageId": "p",
        "durationMs": 1000,
        "delayMs": 0,
        "repeat": "once",
        "tracks": [{
            "nodeId": "glass",
            "keyframes": [
                {"timeMs": 0, "value": pose},
                {"timeMs": 1000, "value": pose}
            ]
        }]
    }]))
    .expect("animation fixture");
    doc.validate().expect("lossy fixture validates");

    let expected = [
        "glass-material-not-expressible-in-fig",
        "glass-tint-not-expressible-in-fig",
        "color-controls-not-expressible-in-fig",
        "texture-noise-not-expressible-in-fig",
        "extended-variable-collection-not-expressible-in-fig",
        "variable-collection-overrides-not-expressible-in-fig",
        "document-animation-tracks-not-expressible-in-fig",
    ];
    let (strict_bytes, _, strict_notes) =
        export_fig_owned(doc.clone(), None, None).expect("strict export still writes");
    assert!(!strict_bytes.is_empty());
    for note in expected {
        assert!(
            strict_notes.contains(note),
            "missing {note}: {strict_notes:?}"
        );
    }
    let (_, _, relaxed_notes, discarded) =
        export_fig_relaxed_owned(doc, None, None).expect("relaxed export");
    assert!(discarded.is_empty(), "{discarded:?}");
    for note in expected {
        assert!(
            relaxed_notes.contains(note),
            "missing relaxed {note}: {relaxed_notes:?}"
        );
    }
}
