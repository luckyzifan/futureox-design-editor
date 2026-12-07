//! Local variables, variable collections, and shared styles must be encoded on
//! the hidden `internalOnly` canvas with Figma Desktop 126 schema ordinals,
//! never directly under `DOCUMENT (0, 0)` where Figma's VM enumerates pages.
use futureox_design_kernel::{
    components::Component,
    facet::sample_node,
    fig,
    font::FontResource,
    scene::{Document, Page, Paint},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn base_doc() -> Document {
    Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: 38,
        color_management: None,
        raster_profile: None,
        id: "orbit-doc".into(),
        name: "Orbit".into(),
        pages: vec![Page {
            guides: Vec::new(),
            id: "page-1".into(),
            name: "Page 1".into(),
            children: Vec::new(),
            background: "#ffffff".into(),
        }],
        nodes: Default::default(),
        fonts: BTreeMap::<String, FontResource>::new(),
        animations: Vec::new(),
    }
}

fn solid(color: &str) -> Paint {
    serde_json::from_value(json!({"kind": "solid", "color": color})).unwrap()
}

fn orbit_doc() -> Document {
    let mut doc = base_doc();
    doc.design_system = Some(
        serde_json::from_value(json!({
            "collections": {"palette": {"name": "Orbit palette", "modes": ["Day", "Night"], "defaultMode": "Day"}},
            "activeModes": {"palette": "Day"},
            "variables": {"accent": {
                "name": "Orbit/Accent", "kind": "color", "collection": "palette",
                "values": {"Day": "#14ACC3", "Night": "#B99AF0"}
            }},
            "styles": {"violet": {
                "name": "Orbit/Violet surface", "kind": "paint",
                "value": [{"kind": "solid", "color": "#7C5CD6"}]
            }}
        }))
        .unwrap(),
    );
    let mut accent = sample_node("accent", "rectangle");
    accent.name = "Accent".into();
    accent.fills = vec![solid("#14ACC3")];
    accent
        .bindings
        .insert("fills.0.color".into(), "accent".into());
    let mut master = sample_node("master", "frame");
    master.name = "Surface".into();
    master.fills = vec![solid("#7C5CD6")];
    master.component = Some(Box::new(Component {
        slots: BTreeMap::new(),
        variants: BTreeMap::new(),
        properties: BTreeMap::new(),
    }));
    master.style_refs.insert("fills".into(), "violet".into());
    master
        .variable_modes
        .insert("palette".into(), "Night".into());
    for node in [accent, master] {
        doc.pages[0].children.push(node.id.clone());
        doc.nodes.insert(node.id.clone(), node);
    }
    doc
}

fn records(tree: &Value) -> &[Value] {
    tree["nodeChanges"].as_array().unwrap()
}

fn by_type<'a>(nodes: &'a [Value], kind: &str) -> Vec<&'a Value> {
    nodes.iter().filter(|node| node["type"] == kind).collect()
}

fn hex_key(value: &Value) -> bool {
    value.as_str().is_some_and(|key| {
        key.len() == 40
            && key
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    })
}

fn same_srgb(color: &str, rgb: [u8; 3]) {
    let lower = color.to_ascii_lowercase();
    if let Some(hex) = lower.strip_prefix('#') {
        assert_eq!(hex, format!("{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]));
        return;
    }
    let rest = lower
        .strip_prefix("color(srgb ")
        .unwrap_or_else(|| panic!("{color}"));
    let channels: Vec<f64> = rest
        .split(|c: char| c == ' ' || c == '/')
        .filter_map(|part| part.parse().ok())
        .collect();
    assert!(channels.len() >= 3, "{color}");
    for (channel, byte) in channels.iter().take(3).zip(rgb) {
        assert!((*channel * 255.).round() as u8 == byte, "{color}");
    }
}

#[test]
fn orbit_export_writes_internal_canvas_variables_styles_and_dual_style_bindings() {
    let bytes = fig::export_fig(&orbit_doc()).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let nodes = records(&tree);

    // Every direct child of DOCUMENT (0, 0) must be a CANVAS so Figma's root
    // page enumeration never hits `unsupported type in createVMObject: VARIABLE`.
    for child in nodes
        .iter()
        .filter(|node| node["parentIndex"]["guid"] == json!({"sessionID": 0, "localID": 0}))
    {
        assert_eq!(
            child["type"], "CANVAS",
            "DOCUMENT child must be CANVAS, got: {child}"
        );
    }

    let internal_canvas = nodes
        .iter()
        .find(|node| node["type"] == "CANVAS" && node["internalOnly"] == json!(true))
        .expect("internalOnly carrier canvas");
    assert_eq!(internal_canvas["visible"], false);

    let sets = by_type(nodes, "VARIABLE_SET");
    let variables = by_type(nodes, "VARIABLE");
    assert_eq!(sets.len(), 1);
    assert_eq!(variables.len(), 1);
    let set = sets[0];
    let variable = variables[0];
    assert_eq!(set["name"], "Orbit palette");
    assert_eq!(variable["name"], "Orbit/Accent");
    assert_eq!(variable["variableResolvedType"], "COLOR");
    assert!(hex_key(&set["key"]));
    assert!(hex_key(&variable["key"]));
    assert_ne!(set["key"], variable["key"]);
    assert_eq!(set["parentIndex"]["guid"], internal_canvas["guid"]);
    assert_eq!(variable["parentIndex"]["guid"], set["guid"]);
    for record in [set, variable] {
        assert!(record["sortPosition"].as_str().is_some());
        assert_eq!(record["version"], "1:1");
        assert_eq!(record["userFacingVersion"], "1:1");
        assert_eq!(record["isPublishable"], true);
    }

    let modes = set["variableSetModes"].as_array().unwrap();
    assert_eq!(modes.len(), 2);
    assert_eq!(modes[0]["name"], "Day");
    assert_eq!(modes[1]["name"], "Night");
    let entries = variable["variableDataValues"]["entries"]
        .as_array()
        .unwrap();
    assert_eq!(entries.len(), 2);
    let color = |mode: &str| {
        let id = modes.iter().find(|item| item["name"] == mode).unwrap()["id"].clone();
        let entry = entries.iter().find(|item| item["modeID"] == id).unwrap();
        entry["variableData"]["value"]["colorValue"].clone()
    };
    let channel = |value: &Value, name: &str| value[name].as_f64().unwrap();
    let day = color("Day");
    let night = color("Night");
    assert!((channel(&day, "r") - 20. / 255.).abs() < 1e-5);
    assert!((channel(&day, "g") - 172. / 255.).abs() < 1e-5);
    assert!((channel(&day, "b") - 195. / 255.).abs() < 1e-5);
    assert!((channel(&night, "r") - 185. / 255.).abs() < 1e-5);
    assert!((channel(&night, "g") - 154. / 255.).abs() < 1e-5);
    assert!((channel(&night, "b") - 240. / 255.).abs() < 1e-5);
    assert_eq!(variable["variableSetID"]["guid"], set["guid"]);

    let accent = nodes.iter().find(|node| node["name"] == "Accent").unwrap();
    let paint = &accent["fillPaints"][0];
    assert!((channel(&paint["color"], "r") - 20. / 255.).abs() < 1e-5);
    assert_eq!(paint["colorVar"]["dataType"], "ALIAS");
    assert_eq!(
        paint["colorVar"]["value"]["alias"]["guid"],
        variable["guid"]
    );

    let styles: Vec<&Value> = nodes
        .iter()
        .filter(|node| node["styleType"] == "FILL")
        .collect();
    assert_eq!(styles.len(), 1);
    let style = styles[0];
    assert_eq!(style["name"], "Orbit/Violet surface");
    assert_eq!(style["type"], "RECTANGLE");
    assert_eq!(style["isFillStyle"], true);
    assert_eq!(style["visible"], false);
    assert!(hex_key(&style["key"]));
    assert_eq!(style["sharedStyleMasterData"]["styleKey"], style["key"]);
    assert_eq!(style["parentIndex"]["guid"], internal_canvas["guid"]);
    assert!((channel(&style["fillPaints"][0]["color"], "r") - 124. / 255.).abs() < 1e-5);

    let master = nodes.iter().find(|node| node["name"] == "Surface").unwrap();
    assert_eq!(master["type"], "SYMBOL");
    assert_eq!(master["inheritFillStyleID"], style["guid"]);
    assert_eq!(master["styleIdForFill"]["guid"], style["guid"]);
    assert_eq!(
        master["variableModeBySetMap"]["entries"][0]["variableSetID"]["guid"],
        set["guid"]
    );
    assert_eq!(
        master["variableModeBySetMap"]["entries"][0]["variableModeID"],
        modes[1]["id"]
    );

    let reopened = fig::import_fig_native(&bytes).unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    let (collection_id, collection) = system
        .collections
        .iter()
        .find(|(_, item)| item.name == "Orbit palette")
        .unwrap();
    assert_eq!(collection.modes, ["Day".to_string(), "Night".to_string()]);
    assert_eq!(collection.default_mode, "Day");
    let (variable_id, variable) = system
        .variables
        .iter()
        .find(|(_, item)| item.name == "Orbit/Accent")
        .unwrap();
    assert_eq!(variable.kind, "color");
    same_srgb(variable.values["Day"].as_str().unwrap(), [0x14, 0xac, 0xc3]);
    same_srgb(
        variable.values["Night"].as_str().unwrap(),
        [0xb9, 0x9a, 0xf0],
    );
    let accent = reopened
        .nodes
        .values()
        .find(|node| node.name == "Accent")
        .unwrap();
    assert_eq!(accent.bindings["fills.0.color"], *variable_id);
    same_srgb(&accent.fills[0].color, [0x14, 0xac, 0xc3]);
    let (style_id, style) = system
        .styles
        .iter()
        .find(|(_, item)| item.name == "Orbit/Violet surface")
        .unwrap();
    assert_eq!(style.kind, "paint");
    same_srgb(
        style.value[0]["color"].as_str().unwrap(),
        [0x7c, 0x5c, 0xd6],
    );
    let master = reopened
        .nodes
        .values()
        .find(|node| node.component.is_some())
        .unwrap();
    assert_eq!(master.style_refs["fills"], *style_id);
    assert_eq!(master.variable_modes[collection_id], "Night");
    // Internal style definition must not leak into the visual scene layer tree.
    assert!(
        reopened
            .nodes
            .values()
            .all(|node| node.name != "Orbit/Violet surface")
    );
}

#[test]
fn fig_export_rejects_variable_scopes_and_style_corners_it_cannot_preserve() {
    let mut scoped = base_doc();
    scoped.design_system = Some(
        serde_json::from_value(json!({
            "collections": {"c": {"name": "Type", "modes": ["Day"], "defaultMode": "Day"}},
            "variables": {"weight": {
                "name": "Weight", "kind": "number", "collection": "c",
                "values": {"Day": 400}, "scopes": ["FONT_WEIGHT"]
            }}
        }))
        .unwrap(),
    );
    let message = fig::export_fig(&scoped).unwrap_err().to_string();
    assert!(message.contains("FONT_WEIGHT"), "{message}");

    let mut corners = orbit_doc();
    corners
        .design_system
        .as_mut()
        .unwrap()
        .styles
        .get_mut("violet")
        .unwrap()
        .sketch_corners = Some(
        serde_json::from_value(json!({
            "enabled": false, "radii": [4.0, 4.0, 4.0, 4.0], "style": 0, "smoothing": 0.0, "prefersConcentric": false
        }))
        .unwrap(),
    );
    let message = fig::export_fig(&corners).unwrap_err().to_string();
    assert!(message.contains("Sketch corner"), "{message}");
}
