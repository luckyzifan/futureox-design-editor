//! Sketch 2026.4.1's fig2sketch aborts when a document child is `VARIABLE_SET`
//! or a canvas has `backgroundColor` without `backgroundOpacity`. These three
//! exports are the paths that converter must be able to finish: a plain file,
//! custom page backgrounds, and a file that still carries Figma variable records.
use futureox_design_kernel::{
    color::{self, ColorSpace},
    facet::sample_node,
    fig,
    scene::{Document, Page},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn page(id: &str, name: &str, background: &str) -> Page {
    Page {
        guides: Vec::new(),
        id: id.into(),
        name: name.into(),
        children: Vec::new(),
        background: background.into(),
     variable_modes: Default::default() }
}

fn document(name: &str, pages: Vec<Page>) -> Document {
    Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: 38,
        color_management: None,
        raster_profile: None,
        id: "orbit".into(),
        name: name.into(),
        pages,
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    }
}

fn rows(bytes: &[u8], name: &str) -> Vec<Value> {
    if let Ok(dir) = std::env::var("FIG_SKETCH_DUMP") {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(format!("{dir}/{name}.fig"), bytes).unwrap();
    }
    fig::read_fig(bytes).unwrap().0["nodeChanges"]
        .as_array()
        .unwrap()
        .clone()
}

fn guid(value: &Value) -> (u64, u64) {
    let guid = value.get("guid").unwrap_or(value);
    (
        guid["sessionID"].as_u64().unwrap(),
        guid["localID"].as_u64().unwrap(),
    )
}

fn parent(row: &Value) -> (u64, u64) {
    guid(&row["parentIndex"]["guid"])
}

fn canvases(rows: &[Value]) -> Vec<&Value> {
    rows.iter().filter(|row| row["type"] == "CANVAS").collect()
}

fn assert_page_background(row: &Value, rgb: [f64; 3], opacity: f64) {
    let color = &row["backgroundColor"];
    for (channel, expected) in [("r", rgb[0]), ("g", rgb[1]), ("b", rgb[2])] {
        let actual = color[channel].as_f64().unwrap();
        assert!(
            (actual - expected).abs() < 1e-6,
            "{channel} {actual} != {expected}"
        );
    }
    assert!((color["a"].as_f64().unwrap() - 1.).abs() < 1e-6);
    assert!((row["backgroundOpacity"].as_f64().unwrap() - opacity).abs() < 1e-6);
    assert_eq!(row["backgroundEnabled"], true);
}

#[test]
fn plain_fig_pages_carry_background_opacity_and_no_variable_pages() {
    let bytes = fig::export_fig(&document(
        "Orbit plain",
        vec![page("page-1", "Cover", "#ffffff")],
    ))
    .unwrap();
    let rows = rows(&bytes, "plain");
    assert!(rows.iter().all(|row| row["type"] != "VARIABLE_SET"));
    let pages = canvases(&rows);
    assert_eq!(pages.len(), 1);
    assert_eq!(parent(pages[0]), (0, 0));
    assert!(pages[0].get("internalOnly").is_none());
    assert_page_background(pages[0], [1., 1., 1.], 1.);
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(reopened.pages.len(), 1);
    assert_eq!(reopened.pages[0].background, "#ffffff");
}

#[test]
fn custom_page_backgrounds_keep_color_and_separate_opacity() {
    let bytes = fig::export_fig(&document(
        "Orbit background",
        vec![
            page("page-1", "Day", "#123456"),
            page("page-2", "Wash", "color(srgb 1 0 0 / 0.5)"),
            page("page-3", "Night", "color(srgb 0 0.25 0.5 / 0.25)"),
        ],
    ))
    .unwrap();
    let rows = rows(&bytes, "background");
    assert!(rows.iter().all(|row| row["type"] != "VARIABLE_SET"));
    let pages = canvases(&rows);
    assert_eq!(pages.len(), 3);
    assert_page_background(
        pages[0],
        [0x12 as f64 / 255., 0x34 as f64 / 255., 0x56 as f64 / 255.],
        1.,
    );
    assert_page_background(pages[1], [1., 0., 0.], 0.5);
    assert_page_background(pages[2], [0., 0.25, 0.5], 0.25);
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let parsed = |background: &str| color::parse(background, ColorSpace::Srgb).unwrap();
    let (space, rgb, alpha) = parsed(&reopened.pages[0].background);
    assert_eq!(space, ColorSpace::Srgb);
    assert!((alpha - 1.).abs() < 1e-5);
    for (actual, byte) in rgb.iter().zip([0x12, 0x34, 0x56]) {
        assert!((actual - f64::from(byte) / 255.).abs() < 1e-5);
    }
    let (_, rgb, alpha) = parsed(&reopened.pages[1].background);
    assert!((alpha - 0.5).abs() < 1e-6 && rgb == [1., 0., 0.]);
    let (_, rgb, alpha) = parsed(&reopened.pages[2].background);
    assert!((alpha - 0.25).abs() < 1e-6);
    assert!((rgb[1] - 0.25).abs() < 1e-6 && (rgb[2] - 0.5).abs() < 1e-6);
}

#[test]
fn variable_collections_stay_in_the_file_but_not_as_sketch_pages() {
    let mut doc = document(
        "Orbit variables",
        vec![
            page("page-1", "Cover", "#f4f1ea"),
            page("page-2", "Components", "#ffffff"),
            page("page-3", "Notes", "color(srgb 0.2 0.4 0.9 / 0.4)"),
        ],
    );
    let mut chip = sample_node("chip", "rectangle");
    chip.name = "Day Night".into();
    chip.fills = vec![serde_json::from_value(json!({"kind":"solid","color":"#112233"})).unwrap()];
    chip.bindings
        .insert("fills.0.color".into(), "accent".into());
    doc.pages[0].children.push(chip.id.clone());
    doc.nodes.insert(chip.id.clone(), chip);
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"theme": {"name": "Theme", "modes": ["Day", "Night"], "defaultMode": "Day"}},
        "variables": {"accent": {
            "name": "Accent", "kind": "color", "collection": "theme",
            "values": {"Day": "#112233", "Night": "#aabbcc"}
        }}
    })).unwrap());
    let bytes = fig::export_fig(&doc).unwrap();
    let rows = rows(&bytes, "variables");
    let sets: Vec<_> = rows
        .iter()
        .filter(|row| row["type"] == "VARIABLE_SET")
        .collect();
    let variables: Vec<_> = rows
        .iter()
        .filter(|row| row["type"] == "VARIABLE")
        .collect();
    assert_eq!(sets.len(), 1);
    assert_eq!(variables.len(), 1);
    assert_ne!(
        parent(sets[0]),
        (0, 0),
        "a variable collection must not be a document page"
    );
    assert_eq!(sets[0]["name"], "Theme");
    assert_eq!(sets[0]["variableSetModes"].as_array().unwrap().len(), 2);
    assert_eq!(variables[0]["variableResolvedType"], "COLOR");
    let carrier = canvases(&rows)
        .into_iter()
        .find(|row| row["name"] == "Internal Only Canvas")
        .unwrap();
    assert_eq!(guid(carrier), (0, 2));
    assert_eq!(carrier["internalOnly"], true);
    assert_eq!(carrier["visible"], false);
    assert_eq!(parent(sets[0]), guid(&carrier["guid"]));
    assert_eq!(parent(variables[0]), guid(&carrier["guid"]));
    assert!(carrier.get("backgroundColor").is_none());
    let user_pages: Vec<_> = canvases(&rows)
        .into_iter()
        .filter(|row| row.get("internalOnly") != Some(&json!(true)))
        .collect();
    assert_eq!(user_pages.len(), 3);
    assert_page_background(user_pages[2], [0.2, 0.4, 0.9], 0.4);
    let rect = rows.iter().find(|row| row["type"] == "RECTANGLE").unwrap();
    assert!(rect["fillPaints"][0].get("colorVar").is_some());

    let reopened = fig::import_fig_native(&bytes).unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    let collection = system.collections.values().next().unwrap();
    assert_eq!(collection.modes, ["Day", "Night"]);
    let variable = system.variables.values().next().unwrap();
    assert_eq!(variable.name, "Accent");
    assert_eq!(variable.values["Day"], "#112233");
    assert_eq!(variable.values["Night"], "#aabbcc");
    let hidden = system.sketch_containers["figDocument"]["internalPages"]
        .as_array()
        .unwrap();
    assert_eq!(hidden.len(), 1);
    assert!(
        reopened
            .pages
            .iter()
            .any(|page| page.name == "Internal Only Canvas" && hidden[0] == page.id)
    );
    assert_eq!(
        reopened
            .pages
            .iter()
            .filter(|page| page.name != "Internal Only Canvas")
            .count(),
        3
    );
    let chip = reopened
        .nodes
        .values()
        .find(|node| node.name == "Day Night")
        .unwrap();
    assert_eq!(
        chip.bindings.get("fills.0.color").map(String::as_str),
        Some(system.variables.keys().next().unwrap().as_str())
    );
}

#[test]
fn existing_internal_canvas_carries_variables_without_a_second_hidden_page() {
    let mut doc = document(
        "Orbit internal",
        vec![
            page("page-1", "Cover", "#ffffff"),
            page("components", "Internal Only Canvas", "#ffffff"),
        ],
    );
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"theme": {"name": "Theme", "modes": ["Day"], "defaultMode": "Day"}},
        "variables": {"gap": {"name": "Gap", "kind": "number", "collection": "theme", "values": {"Day": 8}}},
        "sketchContainers": {"figDocument": {"source": "figma", "internalPages": ["components"]}}
    })).unwrap());
    let rows = rows(&fig::export_fig(&doc).unwrap(), "internal");
    assert_eq!(
        canvases(&rows)
            .into_iter()
            .filter(|row| row.get("internalOnly") == Some(&json!(true)))
            .count(),
        1
    );
    let internal = canvases(&rows)
        .into_iter()
        .find(|row| row["name"] == "Internal Only Canvas")
        .unwrap();
    assert_eq!(guid(internal), (0, 2));
    assert_eq!(internal["internalOnly"], true);
    let set = rows
        .iter()
        .find(|row| row["type"] == "VARIABLE_SET")
        .unwrap();
    assert_eq!(parent(set), guid(&internal["guid"]));
    assert_ne!(parent(set), (0, 0));
}
