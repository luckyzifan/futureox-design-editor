//! Map a native FIG `scene3d` / `transform3d` record onto authored spatial effects.
//!
//! Figma Desktop writes `FixedOrderTransform3d.rotateX/Y/Z` as radians in the
//! kiwi file. The plugin API exposes those same rotations in degrees. Depth
//! (`translateZ`) and perspective stay in pixels. The fixed order matches the
//! editor: local Z, then Y, then X, with depth along the parent Z axis.
use crate::spatial::{Perspective, Pose, SpatialEffects};
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FigSpatialDecision {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spatial: Option<SpatialEffects>,
    pub notes: Vec<String>,
}

pub struct FigSpatialInput<'a> {
    pub kind: &'a str,
    pub graphic: bool,
    pub width: f64,
    pub height: f64,
    pub scene3d: Option<&'a Value>,
    pub transform3d: Option<&'a Value>,
    pub transform_origin: Option<&'a Value>,
}

pub fn decide_fig_spatial(input: &FigSpatialInput<'_>) -> FigSpatialDecision {
    let mut notes = Vec::new();
    let frame = input.kind == "frame" && !input.graphic;
    let (perspective, preserve3d) =
        scene(input.scene3d, frame, input.width, input.height, &mut notes);
    let pose = pose(input, &mut notes);
    if perspective.is_none() && pose.is_none() && !preserve3d {
        return FigSpatialDecision {
            spatial: None,
            notes,
        };
    }
    FigSpatialDecision {
        spatial: Some(SpatialEffects {
            pose,
            perspective,
            preserve3d,
        }),
        notes,
    }
}

pub fn fig_spatial_from_json(value: &Value) -> FigSpatialDecision {
    let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("");
    decide_fig_spatial(&FigSpatialInput {
        kind: text("kind"),
        graphic: value
            .get("graphic")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        width: finite(value.get("width")).unwrap_or(0.),
        height: finite(value.get("height")).unwrap_or(0.),
        scene3d: object(value.get("scene3d")),
        transform3d: object(value.get("transform3d")),
        transform_origin: object(value.get("transformOrigin")),
    })
}

fn object(value: Option<&Value>) -> Option<&Value> {
    value.filter(|item| item.is_object())
}

fn finite(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    number.is_finite().then_some(number)
}

fn flag(value: &Value, key: &str) -> Result<Option<bool>, ()> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(bit)) => Ok(Some(*bit)),
        _ => Err(()),
    }
}

fn num_text(value: f64) -> String {
    if value == 0. {
        return "0".into();
    }
    let text = format!("{value:.8}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn field(name: &str, detail: &str) -> String {
    format!("FIG 字段 {name} {detail}")
}

/// Kiwi stores the f32 radian. A degree that round-trips through that f32 is
/// the value shown in Figma's rotation fields.
fn degrees_from_fig_radians(radians: f64) -> Option<f64> {
    if !radians.is_finite() {
        return None;
    }
    let stored = radians as f32;
    if stored == 0. {
        return Some(0.);
    }
    let degrees = f64::from(stored) * 180. / std::f64::consts::PI;
    if !degrees.is_finite() {
        return None;
    }
    for places in 0..=6 {
        let scale = 10f64.powi(places);
        let rounded = (degrees * scale).round() / scale;
        if (rounded as f32).to_radians().to_bits() == stored.to_bits() {
            return Some(rounded);
        }
    }
    Some(degrees)
}

fn fraction_in_range(number: &Value, size: f64, lo: f64, hi: f64) -> Option<f64> {
    let value = finite(number.get("value"))?;
    let axis = match number
        .get("units")
        .and_then(Value::as_str)
        .unwrap_or("PERCENT")
    {
        "PERCENT" => value / 100.,
        "PIXELS" if size > 0. => value / size,
        "RAW" => value,
        _ => return None,
    };
    (lo..=hi).contains(&axis).then_some(axis)
}

fn origin_pair(value: &Value, width: f64, height: f64) -> Option<[f64; 2]> {
    Some([
        fraction_in_range(value.get("x")?, width, 0., 1.)?,
        fraction_in_range(value.get("y")?, height, 0., 1.)?,
    ])
}

fn perspective_origin_pair(value: &Value, width: f64, height: f64) -> Option<[f64; 2]> {
    Some([
        fraction_in_range(value.get("x")?, width, -2., 3.)?,
        fraction_in_range(value.get("y")?, height, -2., 3.)?,
    ])
}

fn is_center(origin: [f64; 2]) -> bool {
    (origin[0] - 0.5).abs() <= 1e-4 && (origin[1] - 0.5).abs() <= 1e-4
}

fn scene(
    value: Option<&Value>,
    frame: bool,
    width: f64,
    height: f64,
    notes: &mut Vec<String>,
) -> (Option<Perspective>, bool) {
    let Some(scene) = value else {
        return (None, false);
    };
    let visible = match flag(scene, "visible") {
        Ok(bit) => bit.unwrap_or(true),
        Err(()) => {
            notes.push(field("scene3d.visible", "不是布尔值，未写入透视"));
            return (None, false);
        }
    };
    let preserve = match flag(scene, "preserve3d") {
        Ok(bit) => bit.unwrap_or(false),
        Err(()) => {
            notes.push(field(
                "scene3d.preserve3d",
                "不是布尔值，未写入共享 3D 空间",
            ));
            return (None, false);
        }
    };
    if preserve && !frame {
        notes.push(field("scene3d.preserve3d", "需要画框，未写入共享 3D 空间"));
    }
    let mut perspective = perspective(scene, frame, visible, notes);
    if let Some(origin) = scene.get("perspectiveOrigin") {
        match perspective_origin_pair(origin, width, height) {
            Some(pair) if is_center(pair) => {}
            Some(pair) => {
                if let Some(view) = perspective.as_mut() {
                    view.origin = Some(pair);
                } else {
                    notes.push(field(
                        "scene3d.perspectiveOrigin",
                        "不能作为透视中心导入，仍使用画框中心",
                    ));
                }
            }
            None => notes.push(field(
                "scene3d.perspectiveOrigin",
                "不能作为透视中心导入，仍使用画框中心",
            )),
        }
    }
    (perspective, preserve && frame)
}

fn perspective(
    scene: &Value,
    frame: bool,
    visible: bool,
    notes: &mut Vec<String>,
) -> Option<Perspective> {
    let Some(raw) = scene.get("perspective") else {
        return None;
    };
    let Some(distance) = finite(Some(raw)) else {
        notes.push(field("scene3d.perspective", "不是有限透视距离，未写入透视"));
        return None;
    };
    if !frame {
        notes.push(field("scene3d.perspective", "需要画框，未写入透视"));
        return None;
    }
    // Negative distances disable perspective. -1 is the file's default off switch.
    if distance < 0. {
        if distance != -1. {
            notes.push(field(
                &format!("scene3d.perspective={}", num_text(distance)),
                "已关闭透视，原数值不能写入透视距离",
            ));
        }
        return None;
    }
    let stored = if distance < 1. {
        notes.push(field(
            &format!("scene3d.perspective={}", num_text(distance)),
            "小于 1，透视距离按 1 导入",
        ));
        1.
    } else if distance > 1e7 {
        notes.push(field(
            &format!("scene3d.perspective={}", num_text(distance)),
            "超出 1..10000000，未写入透视",
        ));
        return None;
    } else {
        distance
    };
    Some(Perspective {
        distance: stored,
        visible,
        origin: None,
    })
}

fn pose(input: &FigSpatialInput<'_>, notes: &mut Vec<String>) -> Option<Pose> {
    let Some(transform) = input.transform3d else {
        if let Some(origin) = input.transform_origin {
            if origin_pair(origin, input.width, input.height).is_none_or(|pair| !is_center(pair)) {
                notes.push(field("transformOrigin", "没有 3D 变换可挂接，未写入原点"));
            }
        }
        return None;
    };
    if !supports_pose(input.kind) {
        notes.push(field("transform3d", "不能用于此图层，未写入 3D 变换"));
        return None;
    }
    let visible = match flag(transform, "visible") {
        Ok(bit) => bit.unwrap_or(true),
        Err(()) => {
            notes.push(field("transform3d.visible", "不是布尔值，未写入 3D 变换"));
            return None;
        }
    };
    let backface_visible = match flag(transform, "backfaceHidden") {
        Ok(bit) => !bit.unwrap_or(false),
        Err(()) => {
            notes.push(field(
                "transform3d.backfaceHidden",
                "不是布尔值，未写入 3D 变换",
            ));
            return None;
        }
    };
    let kind = transform.get("type").and_then(Value::as_str);
    let Some(kind) = kind else {
        notes.push(field("transform3d.type", "缺失，未写入 3D 变换"));
        return None;
    };
    if kind == "NONE" {
        return None;
    }
    let fixed = if kind == "FIXED_ORDER" {
        fixed_order(transform, notes)
    } else if kind == "FREEFORM" {
        freeform(transform, notes)
    } else {
        notes.push(field(
            &format!("transform3d.type={kind}"),
            "不能导入为可编辑 3D 变换",
        ));
        return None;
    };
    let Some((rotate_x, rotate_y, rotate_z, depth)) = fixed else {
        return None;
    };
    if let Some(local) = transform
        .pointer("/value/fixedOrderTransform3d/perspective")
        .and_then(|v| finite(Some(v)))
    {
        if local != 0. && local != -1. {
            notes.push(field(
                &format!("transform3d.perspective={}", num_text(local)),
                "不能作为图层透视导入",
            ));
        }
    }
    let origin = match input.transform_origin {
        None => [0.5, 0.5],
        Some(value) => match origin_pair(value, input.width, input.height) {
            Some(pair) => pair,
            None => {
                notes.push(field("transformOrigin", "不能作为 3D 原点导入，已使用中心"));
                [0.5, 0.5]
            }
        },
    };
    Some(Pose {
        rotate_x,
        rotate_y,
        rotate_z,
        depth,
        origin,
        backface_visible,
        visible,
        extrusion: None,
    })
}

fn supports_pose(kind: &str) -> bool {
    !matches!(kind, "slice" | "section" | "")
}

fn angle(raw: Option<&Value>, field_name: &str, notes: &mut Vec<String>) -> Option<f64> {
    let Some(value) = raw else {
        return Some(0.);
    };
    let Some(radians) = finite(Some(value)) else {
        notes.push(field(field_name, "不是有限弧度，未写入 3D 变换"));
        return None;
    };
    let Some(degrees) = degrees_from_fig_radians(radians) else {
        notes.push(field(field_name, "不是有限弧度，未写入 3D 变换"));
        return None;
    };
    if !(-36_000. ..=36_000.).contains(&degrees) {
        notes.push(field(
            &format!("{field_name}={}", num_text(degrees)),
            "超出 -36000..36000，未写入 3D 变换",
        ));
        return None;
    }
    Some(degrees)
}

fn depth_of(raw: Option<&Value>, notes: &mut Vec<String>) -> Option<f64> {
    let Some(value) = raw else {
        return Some(0.);
    };
    let Some(depth) = finite(Some(value)) else {
        notes.push(field(
            "transform3d.translateZ",
            "不是有限深度，未写入 3D 变换",
        ));
        return None;
    };
    if !(-1e6..=1e6).contains(&depth) {
        notes.push(field(
            &format!("transform3d.translateZ={}", num_text(depth)),
            "超出 -1000000..1000000，未写入 3D 变换",
        ));
        return None;
    }
    Some(depth)
}

fn fixed_order(transform: &Value, notes: &mut Vec<String>) -> Option<(f64, f64, f64, f64)> {
    let Some(order) = transform
        .pointer("/value/fixedOrderTransform3d")
        .filter(|v| v.is_object())
    else {
        notes.push(field(
            "transform3d.value.fixedOrderTransform3d",
            "缺失，未写入 3D 变换",
        ));
        return None;
    };
    Some((
        angle(order.get("rotateX"), "transform3d.rotateX", notes)?,
        angle(order.get("rotateY"), "transform3d.rotateY", notes)?,
        angle(order.get("rotateZ"), "transform3d.rotateZ", notes)?,
        depth_of(order.get("translateZ"), notes)?,
    ))
}

/// A freeform list imports only when it is the fixed CSS order
/// `translateZ rotateX rotateY rotateZ`, with any step omitted.
fn freeform(transform: &Value, notes: &mut Vec<String>) -> Option<(f64, f64, f64, f64)> {
    let Some(functions) = transform
        .pointer("/value/transformFunctions")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
    else {
        notes.push(field(
            "transform3d.type=FREEFORM",
            "不能导入为可编辑 3D 变换",
        ));
        return None;
    };
    let order = ["TRANSLATE_Z", "ROTATE_X", "ROTATE_Y", "ROTATE_Z"];
    let mut cursor = 0usize;
    let mut rotate = [0.; 3];
    let mut depth = 0.;
    let mut matrix = false;
    for function in functions {
        let kind = function.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "MATRIX_3D" {
            matrix = true;
            break;
        }
        if kind == "PERSPECTIVE" || kind.is_empty() || kind == "NONE" {
            notes.push(field(
                "transform3d.type=FREEFORM",
                "不能导入为可编辑 3D 变换",
            ));
            return None;
        }
        let Some(slot) = order.iter().skip(cursor).position(|name| *name == kind) else {
            notes.push(field(
                "transform3d.type=FREEFORM",
                "不能导入为可编辑 3D 变换",
            ));
            return None;
        };
        cursor += slot + 1;
        let value = function.get("value");
        match kind {
            "TRANSLATE_Z" => depth = depth_of(value.and_then(|v| v.get("translateValue")), notes)?,
            "ROTATE_X" => {
                rotate[0] = angle(
                    value.and_then(|v| v.get("rotateAngle")),
                    "transform3d.rotateX",
                    notes,
                )?
            }
            "ROTATE_Y" => {
                rotate[1] = angle(
                    value.and_then(|v| v.get("rotateAngle")),
                    "transform3d.rotateY",
                    notes,
                )?
            }
            "ROTATE_Z" => {
                rotate[2] = angle(
                    value.and_then(|v| v.get("rotateAngle")),
                    "transform3d.rotateZ",
                    notes,
                )?
            }
            _ => unreachable!("kind was matched against the fixed order"),
        }
    }
    if matrix {
        notes.push(field("transform3d.matrix3d", "不能导入为可编辑 3D 变换"));
        notes.push(field(
            "transform3d.type=FREEFORM",
            "不能导入为可编辑 3D 变换",
        ));
        return None;
    }
    Some((rotate[0], rotate[1], rotate[2], depth))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn radians(degrees: f32) -> f64 {
        f64::from(degrees.to_radians())
    }

    fn orbit() -> Value {
        json!({
            "kind": "rectangle",
            "graphic": false,
            "width": 168,
            "height": 106,
            "transform3d": {
                "type": "FIXED_ORDER",
                "backfaceHidden": false,
                "visible": true,
                "value": {"fixedOrderTransform3d": {
                    "translateZ": 42,
                    "rotateX": radians(14.),
                    "rotateY": radians(29.),
                    "rotateZ": radians(8.)
                }}
            },
            "transformOrigin": {
                "x": {"value": 50, "units": "PERCENT"},
                "y": {"value": 50, "units": "PERCENT"}
            }
        })
    }

    #[test]
    fn fixed_order_radians_become_the_authored_degree_pose() {
        let decision = fig_spatial_from_json(&orbit());
        assert!(decision.notes.is_empty(), "{:?}", decision.notes);
        let pose = decision.spatial.unwrap().pose.unwrap();
        assert_eq!(pose.rotate_x, 14.);
        assert_eq!(pose.rotate_y, 29.);
        assert_eq!(pose.rotate_z, 8.);
        assert_eq!(pose.depth, 42.);
        assert_eq!(pose.origin, [0.5, 0.5]);
        assert!(pose.backface_visible && pose.visible);
    }

    #[test]
    fn hidden_pose_and_back_face_stay_editable() {
        let mut record = orbit();
        record["transform3d"]["visible"] = json!(false);
        record["transform3d"]["backfaceHidden"] = json!(true);
        let pose = fig_spatial_from_json(&record)
            .spatial
            .unwrap()
            .pose
            .unwrap();
        assert!(!pose.visible);
        assert!(!pose.backface_visible);
    }

    #[test]
    fn parent_perspective_and_shared_space_use_the_frame() {
        let record = json!({
            "kind": "frame", "width": 360, "height": 250,
            "scene3d": {"perspective": 720, "preserve3d": true, "visible": true,
                "perspectiveOrigin": {"x": {"value": 50, "units": "PERCENT"}, "y": {"value": 50, "units": "PERCENT"}}}
        });
        let decision = fig_spatial_from_json(&record);
        assert!(decision.notes.is_empty(), "{:?}", decision.notes);
        let spatial = decision.spatial.unwrap();
        assert_eq!(spatial.perspective.unwrap().distance, 720.);
        assert!(spatial.perspective.unwrap().visible && spatial.preserve3d);
    }

    #[test]
    fn disabled_perspective_and_subpixel_distance_are_named() {
        let off = json!({"kind":"frame","width":10,"height":10,"scene3d":{"perspective":-1,"preserve3d":false}});
        let decision = fig_spatial_from_json(&off);
        assert!(decision.spatial.is_none() && decision.notes.is_empty());
        let tiny = json!({"kind":"frame","width":10,"height":10,"scene3d":{"perspective":0.25,"visible":false}});
        let decision = fig_spatial_from_json(&tiny);
        let perspective = decision.spatial.unwrap().perspective.unwrap();
        assert_eq!(perspective.distance, 1.);
        assert!(!perspective.visible);
        assert!(decision
            .notes
            .iter()
            .any(|note| note.contains("scene3d.perspective=0.25")));
        let odd = json!({"kind":"frame","width":10,"height":10,"scene3d":{"perspective":-4}});
        let decision = fig_spatial_from_json(&odd);
        assert!(decision.spatial.is_none());
        assert!(decision
            .notes
            .iter()
            .any(|note| note.contains("scene3d.perspective=-4")));
    }

    #[test]
    fn freeform_matrix_names_the_field_and_does_not_invent_a_pose() {
        let record = json!({
            "kind": "rectangle", "width": 10, "height": 10,
            "transform3d": {"type": "FREEFORM", "value": {"transformFunctions": [
                {"type": "MATRIX_3D", "value": {"matrix3d": {}}}
            ]}}
        });
        let decision = fig_spatial_from_json(&record);
        assert!(decision.spatial.is_none());
        assert!(decision
            .notes
            .iter()
            .any(|note| note.contains("transform3d.matrix3d")));
        assert!(decision
            .notes
            .iter()
            .any(|note| note.contains("transform3d.type=FREEFORM")));
    }

    #[test]
    fn a_slice_cannot_carry_a_pose() {
        let mut record = orbit();
        record["kind"] = json!("slice");
        let decision = fig_spatial_from_json(&record);
        assert!(decision.spatial.is_none());
        assert!(decision
            .notes
            .iter()
            .any(|note| note.contains("transform3d")));
    }

    #[test]
    fn native_scene_import_keeps_perspective_pose_and_a_different_picture() {
        let tree = json!({"nodeChanges":[
            {"guid":{"sessionID":1,"localID":1},"type":"CANVAS","name":"Page"},
            {"guid":{"sessionID":1,"localID":2},"type":"FRAME","name":"scene3d",
                "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"},
                "size":{"x":360,"y":250},"frameMaskDisabled":true,
                "fillPaints":[{"type":"SOLID","color":{"r":1,"g":1,"b":1,"a":1},"visible":true}],
                "scene3d":{"perspective":720,"preserve3d":false,"visible":true}},
            {"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","name":"transform3d",
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
                "size":{"x":168,"y":106},
                "transform":{"m00":1,"m01":0,"m02":96,"m10":0,"m11":1,"m12":72},
                "fillPaints":[{"type":"SOLID","color":{"r":0.2,"g":0.45,"b":0.9,"a":1},"visible":true}],
                "transform3d":{"type":"FIXED_ORDER","backfaceHidden":false,"visible":true,
                    "value":{"fixedOrderTransform3d":{
                        "translateZ":42,"rotateX":radians(14.),"rotateY":radians(29.),"rotateZ":radians(8.)
                    }}}}
        ]});
        let doc = crate::fig::document_from_canvas(&tree, Default::default(), Vec::new()).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.schema_version, 24);
        let frame = &doc.nodes["fig-1-2"];
        let shape = &doc.nodes["fig-1-3"];
        assert_eq!(
            frame
                .spatial
                .as_ref()
                .unwrap()
                .perspective
                .unwrap()
                .distance,
            720.
        );
        assert!(frame.spatial.as_ref().unwrap().perspective.unwrap().visible);
        assert!(!frame.spatial.as_ref().unwrap().preserve3d);
        let pose = shape.spatial.as_ref().unwrap().pose.as_ref().unwrap();
        assert_eq!(
            (pose.rotate_x, pose.rotate_y, pose.rotate_z, pose.depth),
            (14., 29., 8., 42.)
        );
        assert!(pose.backface_visible && pose.visible);
        let mut flat = doc.clone();
        for node in flat.nodes.values_mut() {
            node.spatial = None;
        }
        flat.schema_version = 4;
        let options = serde_json::from_value::<crate::renderer::RenderOptions>(json!({
            "pageId":"fig-1-1","width":360,"height":250,"transparent":true,
            "view":{"x":0,"y":0,"zoom":1}
        }))
        .unwrap();
        let mut engine = crate::renderer::Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let tilted = engine.render(&options).unwrap();
        engine
            .load_document(&serde_json::to_string(&flat).unwrap())
            .unwrap();
        let plane = engine.render(&options).unwrap();
        assert_ne!(tilted, plane);
    }

    #[test]
    fn custom_perspective_origin_imports_and_roundtrips_without_warning() {
        let record = json!({
            "kind": "frame", "width": 400, "height": 200,
            "scene3d": {
                "perspective": 800, "preserve3d": false, "visible": true,
                "perspectiveOrigin": {
                    "x": {"value": 25, "units": "PERCENT"},
                    "y": {"value": 150, "units": "PIXELS"}
                }
            }
        });
        let decision = fig_spatial_from_json(&record);
        assert!(decision.notes.is_empty(), "unexpected warnings: {:?}", decision.notes);
        let p = decision.spatial.unwrap().perspective.unwrap();
        assert_eq!(p.distance, 800.);
        assert_eq!(p.origin, Some([0.25, 0.75]));

        // Full FIG document import -> export -> reimport roundtrip preserves origin.
        let tree = json!({"nodeChanges":[
            {"guid":{"sessionID":1,"localID":1},"type":"CANVAS","name":"Page"},
            {"guid":{"sessionID":1,"localID":2},"type":"FRAME","name":"scene3d",
                "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"},
                "size":{"x":400,"y":200},"frameMaskDisabled":true,
                "scene3d":{
                    "perspective":800,"preserve3d":false,"visible":true,
                    "perspectiveOrigin":{
                        "x":{"value":20,"units":"PERCENT"},
                        "y":{"value":80,"units":"PERCENT"}
                    }
                }}
        ]});
        let doc = crate::fig::document_from_canvas(&tree, Default::default(), Vec::new()).unwrap();
        doc.validate().unwrap();
        let origin = doc.nodes["fig-1-2"].spatial.as_ref().unwrap().perspective.unwrap().origin;
        assert_eq!(origin, Some([0.2, 0.8]));
        let exported = crate::fig::export_fig(&doc).unwrap();
        let reimported = crate::fig::import_fig_native(&exported).unwrap();
        let frame = reimported.nodes.values().find(|n| n.name == "scene3d").unwrap();
        let roundtripped = frame.spatial.as_ref().unwrap().perspective.unwrap().origin.unwrap();
        assert!((roundtripped[0] - 0.2).abs() < 1e-4 && (roundtripped[1] - 0.8).abs() < 1e-4);

        // Out-of-range perspectiveOrigin still warns and falls back to frame center.
        let out_of_range = json!({
            "kind": "frame", "width": 400, "height": 200,
            "scene3d": {
                "perspective": 800, "visible": true,
                "perspectiveOrigin": {
                    "x": {"value": 500, "units": "PERCENT"},
                    "y": {"value": 50, "units": "PERCENT"}
                }
            }
        });
        let bad = fig_spatial_from_json(&out_of_range);
        assert!(bad.notes.iter().any(|n| n.contains("perspectiveOrigin")));
        assert_eq!(bad.spatial.unwrap().perspective.unwrap().origin, None);
    }
}
