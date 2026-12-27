use super::{ExportSchemaFeatures, SKETCH_SEMANTIC_HINTS, build_export_schema, encode_snapshot};
use std::collections::HashSet;

fn all_features(spatial_3d: bool) -> ExportSchemaFeatures {
    ExportSchemaFeatures {
        extended_text: true,
        text_typography: true,
        text_direction: true,
        text_checklist: true,
        open_type: true,
        export_bounds: true,
        export_options: true,
        export_svg_simplify_stroke: true,
        internal_pages: true,
        spatial_3d,
        progressive_blur: true,
        dynamic_stroke: true,
        variable_width: true,
        slots: true,
        borders_take_space: true,
        annotations: true,
        gradient_interpolation: true,
        stroke_data: true,
        dash_offset: true,
        cut_corners: true,
        handle_mirroring: true,
        futureox_effect_kind: true,
        effect_material_bindings: true,
        boolean_stroke_operands: true,
        futureox_stroke_cap: true,
        sketch_semantics: true,
        frame_overlay: true,
        target_aspect_ratio: true,
        draw_features: true,
        grid_track_flex: true,
        shader_code_layer: true,
        prototype_transition_vars: true,
        prototype_background_color: true,
        prototype_link_param: true,
    }
}

fn ordinal(type_name: &str, field: &str) -> u64 {
    let types = build_export_schema(all_features(false));
    types
        .iter()
        .find(|ty| ty.name == type_name)
        .unwrap()
        .fields
        .iter()
        .find(|item| item.name == field)
        .unwrap()
        .ordinal
}

#[test]
fn checklist_line_type_is_feature_gated_at_figma_ordinal_5() {
    let line_field = |features: ExportSchemaFeatures| {
        build_export_schema(features)
            .into_iter()
            .find(|ty| ty.name == "LineType")
            .unwrap()
            .fields
            .into_iter()
            .find(|field| field.name == "CHECKLIST")
    };
    assert!(line_field(ExportSchemaFeatures::default()).is_none());
    let field = line_field(ExportSchemaFeatures {
        text_checklist: true,
        ..ExportSchemaFeatures::default()
    })
    .expect("LineType::CHECKLIST enum member");
    assert_eq!(field.ordinal, 5);

    let encoded = encode_snapshot(
        vec![serde_json::json!({
            "name": "Checklist",
            "textData": {
                "characters": "Done\nTodo",
                "lines": [
                    {"lineType": "CHECKLIST", "indentationLevel": 0, "isFirstLineOfList": true, "listStartOffset": 0, "isLineChecked": true},
                    {"lineType": "CHECKLIST", "indentationLevel": 1, "isFirstLineOfList": false, "listStartOffset": 0, "isLineChecked": false}
                ]
            }
        })],
        &[],
        false,
    )
    .expect("snapshot with checklist lines");
    let decoded = super::super::decode_canvas(&encoded).expect("decode checklist snapshot");
    let lines = decoded["nodeChanges"][0]["textData"]["lines"]
        .as_array()
        .expect("decoded lines");
    assert_eq!(lines[0]["lineType"], "CHECKLIST");
    assert_eq!(lines[0]["isLineChecked"], true);
    assert_eq!(lines[1]["lineType"], "CHECKLIST");
    assert_eq!(lines[1]["isLineChecked"], false);
}

#[test]
fn target_aspect_ratio_field_is_feature_gated_at_figma_ordinal_423() {
    let node_field = |features: ExportSchemaFeatures| {
        build_export_schema(features)
            .into_iter()
            .find(|ty| ty.name == "NodeChange")
            .unwrap()
            .fields
            .into_iter()
            .find(|field| field.name == "targetAspectRatio")
    };
    assert!(node_field(ExportSchemaFeatures::default()).is_none());
    let field = node_field(ExportSchemaFeatures {
        target_aspect_ratio: true,
        ..ExportSchemaFeatures::default()
    })
    .expect("targetAspectRatio schema field");
    assert_eq!(field.ordinal, 423);
    assert!(!field.array);

    let without = encode_snapshot(vec![serde_json::json!({"name": "Plain"})], &[], false)
        .expect("snapshot without aspect ratio");
    let with = encode_snapshot(
        vec![serde_json::json!({
            "name": "Locked",
            "targetAspectRatio": {"value": {"x": 100.0, "y": 50.0}},
        })],
        &[],
        false,
    )
    .expect("snapshot with aspect ratio");
    assert!(!without.is_empty());
    assert!(!with.is_empty());
    let repeated = encode_snapshot(vec![serde_json::json!({"name": "Plain"})], &[], false)
        .expect("cached schema snapshot");
    assert_eq!(without, repeated);
}

#[test]
fn any_sketch_semantics_hint_alone_selects_the_hint_fields() {
    for (name, ty) in SKETCH_SEMANTIC_HINTS {
        let sample = match ty {
            "bool" => serde_json::json!(true),
            "float" => serde_json::json!(400.5),
            _ => serde_json::json!("24"),
        };
        let node = serde_json::json!({ name: sample });
        let encoded = encode_snapshot(vec![node], &[], false);
        assert!(
            encoded.is_ok(),
            "{name} alone must be encodable: {encoded:?}"
        );
    }
}

#[test]
fn local_variables_and_styles_use_figma_desktop_field_ids() {
    assert_eq!(ordinal("NodeType", "RECTANGLE"), 10);
    assert_eq!(ordinal("NodeType", "SECTION"), 25);
    assert_eq!(ordinal("NodeType", "VARIABLE"), 28);
    assert_eq!(ordinal("NodeType", "VARIABLE_SET"), 31);
    assert_eq!(ordinal("VariableResolvedDataType", "COLOR"), 4);
    assert_eq!(ordinal("VariableDataType", "ALIAS"), 3);
    assert_eq!(ordinal("VariableDataType", "COLOR"), 4);
    assert_eq!(ordinal("StyleType", "FILL"), 1);
    assert_eq!(ordinal("DocumentColorProfile", "LEGACY"), 0);
    assert_eq!(ordinal("DocumentColorProfile", "SRGB"), 1);
    assert_eq!(ordinal("DocumentColorProfile", "DISPLAY_P3"), 2);
    assert_eq!(ordinal("PaintFilterMessage", "exposure"), 5);
    assert_eq!(ordinal("PaintFilterMessage", "detail"), 4);
    assert_eq!(ordinal("PaintFilterMessage", "vignette"), 6);
    assert_eq!(ordinal("PaintFilterMessage", "brightness"), 10);
    assert_eq!(ordinal("PrototypeEvent", "keyTrigger"), 4);
    assert_eq!(ordinal("KeyTrigger", "keyCodes"), 1);
    assert_eq!(ordinal("TriggerDevice", "KEYBOARD"), 0);
    assert_eq!(ordinal("BlendMode", "PLUS_DARKER"), 20);
    assert_eq!(ordinal("BlendMode", "PLUS_LIGHTER"), 21);
    assert_eq!(ordinal("StrokeCap", "CIRCLE_FILLED"), 14);
    assert_eq!(ordinal("StrokeCap", "SQUARE_FILLED"), 21);
    assert_eq!(ordinal("StrokeCap", "BAR"), 22);
    assert_eq!(ordinal("EasingType", "CUSTOM_CUBIC"), 7);
    assert_eq!(ordinal("EasingType", "GENTLE_SPRING"), 9);
    assert_eq!(ordinal("VariableDataType", "TIMING"), 23);
    assert_eq!(ordinal("VariableResolvedDataType", "EASING"), 15);
    assert_eq!(ordinal("VariableResolvedDataType", "TIMING"), 16);
    assert_eq!(ordinal("VariableAnyValue", "easingValue"), 21);
    assert_eq!(ordinal("TransitionEasingAnyValue", "bezierEasing"), 2);
    assert_eq!(ordinal("NodeChange", "devStatus"), 711);
    assert_eq!(ordinal("Paint", "imageScaleMode"), 10);
    assert_eq!(ordinal("Paint", "rotation"), 11);
    assert_eq!(ordinal("Paint", "scale"), 12);
    assert_eq!(ordinal("Paint", "paintFilter"), 14);
    assert_eq!(ordinal("Paint", "colorVar"), 21);
    assert_eq!(ordinal("Message", "blobs"), 6);
    assert_eq!(ordinal("PrototypeAction", "targetVariable"), 19);
    assert_eq!(ordinal("PrototypeAction", "linkParam"), 34);
    assert_eq!(ordinal("PrototypeAction", "transitionDurationVar"), 701);
    assert_eq!(ordinal("PrototypeAction", "transitionEasingVar"), 702);
    let types = build_export_schema(all_features(false));
    let trigger_device = types.iter().find(|ty| ty.name == "TriggerDevice").unwrap();
    assert!(!trigger_device.fields.iter().any(|f| f.name == "GAMEPAD"));
    assert_eq!(trigger_device.fields.len(), 5);
    let media_action = types.iter().find(|ty| ty.name == "MediaAction").unwrap();
    assert!(!media_action.fields.iter().any(|f| f.name == "STOP"));
    assert_eq!(media_action.fields.len(), 10);
    assert_eq!(ordinal("NodeChange", "internalOnly"), 142);
    assert_eq!(ordinal("NodeChange", "isFillStyle"), 157);
    assert_eq!(ordinal("NodeChange", "inheritFillStyleID"), 158);
    assert_eq!(ordinal("NodeChange", "isStrokeStyle"), 161);
    assert_eq!(ordinal("NodeChange", "inheritStrokeStyleID"), 162);
    assert_eq!(ordinal("NodeChange", "prototypeStartNodeID"), 140);
    assert_eq!(ordinal("NodeChange", "prototypeBackgroundColor"), 141);
    assert_eq!(ordinal("NodeChange", "prototypeDevice"), 184);
    assert_eq!(ordinal("DeviceRotation", "NONE"), 0);
    assert_eq!(ordinal("DeviceRotation", "CCW_90"), 1);
    assert_eq!(ordinal("NodeChange", "prototypeInteractions"), 226);
    assert_eq!(ordinal("NodeChange", "prototypeStartingPoint"), 249);
    assert_eq!(ordinal("TransitionType", "MOVE_FROM_LEFT"), 11);
    assert_eq!(ordinal("TransitionType", "SLIDE_OUT_TO_TOP"), 17);
    assert_eq!(ordinal("TransitionType", "MAGIC_MOVE"), 23);
    assert_eq!(ordinal("TransitionType", "SCROLL_ANIMATE"), 25);
    assert_eq!(ordinal("EasingType", "GENTLE_SPRING"), 9);
    assert_eq!(ordinal("EasingType", "SPRING_PRESET_THREE"), 13);
    assert_eq!(ordinal("NodeChange", "overlayPositionType"), 198);
    assert_eq!(ordinal("NodeChange", "overlayBackgroundInteraction"), 200);
    assert_eq!(ordinal("NodeChange", "overlayBackgroundAppearance"), 201);
    assert_eq!(ordinal("OverlayPositionType", "BOTTOM_RIGHT"), 6);
    assert_eq!(ordinal("OverlayBackgroundAppearance", "backgroundColor"), 2);
    assert_eq!(ordinal("NodeChange", "styleType"), 163);
    assert_eq!(ordinal("NodeChange", "version"), 171);
    assert_eq!(ordinal("NodeChange", "sharedStyleMasterData"), 172);
    assert_eq!(ordinal("NodeChange", "isPublishable"), 174);
    assert_eq!(ordinal("NodeChange", "variableConsumptionMap"), 307);
    assert_eq!(ordinal("NodeChange", "variableSetModes"), 312);
    assert_eq!(ordinal("NodeChange", "variableSetID"), 313);
    assert_eq!(ordinal("NodeChange", "variableResolvedType"), 314);
    assert_eq!(ordinal("NodeChange", "variableDataValues"), 315);
    assert_eq!(ordinal("NodeChange", "variableModeBySetMap"), 316);
    assert_eq!(ordinal("NodeChange", "key"), 319);
    assert_eq!(ordinal("NodeChange", "sortPosition"), 320);
    assert_eq!(ordinal("NodeChange", "styleIdForFill"), 332);
    assert_eq!(ordinal("NodeChange", "styleIdForStrokeFill"), 333);
    assert_eq!(ordinal("NodeChange", "styleIdForText"), 334);
    assert_eq!(ordinal("NodeChange", "styleIdForEffect"), 335);
    assert_eq!(ordinal("NodeChange", "isCollectionExtendable"), 385);
    assert_eq!(ordinal("NodeChange", "userFacingVersion"), 399);
    assert_eq!(ordinal("VariableDataMapEntry", "nodeField"), 1);
    assert_eq!(ordinal("VariableDataMapEntry", "variableData"), 2);
    assert_eq!(ordinal("VariableDataMapEntry", "variableField"), 3);
    assert_eq!(ordinal("VariableField", "OPACITY"), 31);
    assert_eq!(ordinal("VariableField", "LETTER_SPACING"), 34);
    assert_eq!(ordinal("VariableField", "LINE_HEIGHT"), 36);
    assert_eq!(ordinal("VariableScope", "STROKE"), 9);
    assert_eq!(ordinal("VariableScope", "COLOR_OPACITY"), 23);

    assert_eq!(ordinal("NodeChange", "targetAspectRatio"), 423);
    assert_eq!(ordinal("NodeType", "TEXT_PATH"), 41);
    assert_eq!(ordinal("NodeType", "BRUSH"), 46);
    assert_eq!(ordinal("NodeType", "TRANSFORM"), 48);
    assert_eq!(ordinal("NodeChange", "textPathStart"), 432);
    assert_eq!(ordinal("NodeChange", "strokeBrushGuid"), 446);
    assert_eq!(ordinal("NodeChange", "scatterStrokeSettings"), 449);
    assert_eq!(ordinal("NodeChange", "stretchStrokeSettings"), 450);
    assert_eq!(ordinal("NodeChange", "brushType"), 452);
    assert_eq!(ordinal("NodeChange", "transformModifiers"), 455);
    assert_eq!(ordinal("NodeChange", "variableWidthPoints"), 447);
    assert_eq!(ordinal("NodeChange", "dynamicStrokeSettings"), 448);
    assert_eq!(ordinal("NodeChange", "strokeSeed"), 482);
    assert_eq!(ordinal("ComponentPropType", "COLOR"), 2);
    assert_eq!(ordinal("ComponentPropType", "INSTANCE_SWAP"), 3);
    assert_eq!(ordinal("ComponentPropType", "VARIANT"), 4);
    assert_eq!(ordinal("ComponentPropType", "SLOT"), 7);
    assert_eq!(ordinal("ComponentPropDef", "type"), 6);
    assert_eq!(ordinal("ComponentPropRef", "defID"), 2);
    assert_eq!(ordinal("ComponentPropNodeField", "SLOT_CONTENT_ID"), 4);
    assert_eq!(ordinal("ComponentPropRef", "componentPropNodeField"), 4);
    assert_eq!(ordinal("NodeChange", "isSlot"), 463);
    assert_eq!(ordinal("NodeChange", "isSlotContent"), 495);
    assert_eq!(ordinal("ExportSettings", "svgIDMode"), 5);
    assert_eq!(ordinal("ExportSettings", "svgOutlineText"), 6);
    assert_eq!(ordinal("ExportSettings", "contentsOnly"), 7);
    assert_eq!(ordinal("ExportSettings", "useAbsoluteBounds"), 9);
    assert_eq!(ordinal("ExportSettings", "colorProfile"), 10);
    assert_eq!(ordinal("ExportSettings", "svgSimplifyStroke"), 701);
    assert_eq!(ordinal("ExportSVGIDMode", "IF_NEEDED"), 0);
    assert_eq!(ordinal("ExportSVGIDMode", "ALWAYS"), 1);
    assert_eq!(ordinal("ExportColorProfile", "DOCUMENT"), 0);
    assert_eq!(ordinal("ExportColorProfile", "SRGB"), 1);
    assert_eq!(ordinal("ExportColorProfile", "DISPLAY_P3_V4"), 2);
    assert_eq!(ordinal("NodeChange", "leadingTrim"), 322);
    assert_eq!(ordinal("NodeChange", "hangingPunctuation"), 337);
    assert_eq!(ordinal("NodeChange", "hangingList"), 339);
    assert_eq!(ordinal("NodeChange", "strokeData"), 571);
    assert_eq!(ordinal("NodeChange", "futureoxCutCorners"), 701);
    assert_eq!(ordinal("NodeChange", "dashOffset"), 702);
    assert_eq!(ordinal("NodeChange", "futureoxCompoundNonzero"), 705);
    assert_eq!(ordinal("NodeChange", "futureoxScaleSymbol"), 706);
    assert_eq!(ordinal("NodeChange", "futureoxFallbackWeight"), 707);
    assert_eq!(ordinal("NodeChange", "futureoxAutoLineHeight"), 708);
    assert_eq!(ordinal("NodeChange", "futureoxCompoundEvenodd"), 709);
    assert_eq!(ordinal("NodeChange", "futureoxStrokeCap"), 710);
    assert_eq!(ordinal("NodeChange", "futureoxBooleanStrokeOperands"), 713);
    assert_eq!(ordinal("NodeChange", "textWritingMode"), 703);
    assert_eq!(ordinal("Paint", "interpolationColorSpace"), 41);
    assert_eq!(ordinal("TextLineData", "sourceDirectionality"), 9);
    assert_eq!(ordinal("LineType", "CHECKLIST"), 5);
    assert_eq!(ordinal("Stroke", "strokeJoin"), 9);
    assert_eq!(ordinal("Stroke", "miterLimit"), 10);
    assert_eq!(ordinal("Stroke", "dashPattern"), 11);
    assert_eq!(ordinal("Stroke", "isDeleted"), 14);
    assert_eq!(ordinal("Stroke", "dashOffset"), 20);

    for ty in build_export_schema(all_features(true)) {
        let mut seen_ordinals = HashSet::new();
        let mut seen_names = HashSet::new();
        for field in &ty.fields {
            assert!(
                seen_names.insert(field.name.clone()),
                "duplicate field name {}.{}",
                ty.name,
                field.name
            );
            assert!(
                seen_ordinals.insert(field.ordinal),
                "duplicate ordinal {} on {}.{}",
                field.ordinal,
                ty.name,
                field.name
            );
        }
    }
}
