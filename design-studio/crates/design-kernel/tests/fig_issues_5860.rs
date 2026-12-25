//! Regression coverage for #5860: Futureox `.fig` archives retain animation
//! tracks with remapped node/page references, and authored editable vector
//! brushes/path text use the same native wire that FIG import already accepts.
use futureox_design_kernel::{fig, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};

fn zip_entries(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut entries = BTreeMap::new();
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).unwrap();
        let name = file.name().unwrap().into_owned();
        let mut data = Vec::new();
        file.read_to_end(&mut data).unwrap();
        entries.insert(name, data);
    }
    entries
}

fn zip_from(entries: &BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in entries {
        zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn rewrite_meta(bytes: &[u8], edit: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut entries = zip_entries(bytes);
    let mut meta: Value = serde_json::from_slice(entries["meta.json"].as_slice()).unwrap();
    edit(&mut meta);
    entries.insert(
        "meta.json".into(),
        serde_json::to_vec(&meta).unwrap(),
    );
    zip_from(&entries)
}

fn animation_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "issues-5860",
        "name": "Motion retention",
        "pages": [{
            "id": "p",
            "name": "Page",
            "background": "#ffffff",
            "children": ["box", "line"]
        }],
        "nodes": {
            "box": {
                "id": "box", "kind": "rectangle", "name": "Box",
                "width": 100, "height": 60,
                "transform": [1, 0, 0, 1, 10, 20],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            },
            "line": {
                "id": "line", "kind": "vector", "name": "Line",
                "width": 120, "height": 20,
                "network": {
                    "vertices": [{"id": "a", "x": 0, "y": 10}, {"id": "b", "x": 120, "y": 10}],
                    "edges": [{"id": "ab", "from": "a", "to": "b"}],
                    "fillRule": "nonzero"
                },
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#111111"},
                    "width": 4, "align": "center", "cap": "round"
                }]
            }
        },
        "animations": [{
            "id": "intro",
            "name": "Intro",
            "pageId": "p",
            "durationMs": 1200,
            "delayMs": 100,
            "repeat": "loop",
            "tracks": [{
                "nodeId": "box",
                "rotationTurns": 0,
                "keyframes": [
                    {
                        "timeMs": 0,
                        "value": {
                            "kind": "rectangle",
                            "transform": [1, 0, 0, 1, 10, 20],
                            "width": 100, "height": 60, "opacity": 1,
                            "radii": [0, 0, 0, 0], "smoothing": 0,
                            "fills": [{"kind": "solid", "color": "#ff0000"}],
                            "strokes": [], "effects": []
                        },
                        "easing": {"kind": "cubic", "x1": 0.42, "y1": 0, "x2": 0.58, "y2": 1}
                    },
                    {
                        "timeMs": 1200,
                        "value": {
                            "kind": "rectangle",
                            "transform": [1, 0, 0, 1, 50, 20],
                            "width": 100, "height": 60, "opacity": 0.5,
                            "radii": [0, 0, 0, 0], "smoothing": 0,
                            "fills": [{"kind": "solid", "color": "#ff0000"}],
                            "strokes": [], "effects": []
                        },
                        "easing": {"kind": "linear"}
                    }
                ]
            }],
            "motion": {
                "pathTrims": [{
                    "nodeId": "line",
                    "start": [
                        {"timeMs": 0, "value": 0, "easing": {"kind": "linear"}},
                        {"timeMs": 1200, "value": 1, "easing": {"kind": "linear"}}
                    ]
                }]
            },
            "motionBlur": {"enabled": true, "shutterAngle": 180, "samples": 4}
        }]
    }))
    .expect("animation fixture");
    doc.validate().expect("animation fixture validates");
    doc
}

#[test]
fn issue_5860_fig_export_retains_animation_tracks_with_remapped_references() {
    let doc = animation_document();
    let bytes = fig::export_fig(&doc).expect("strict export with animations");
    let entries = zip_entries(&bytes);
    let meta: Value = serde_json::from_slice(entries["meta.json"].as_slice()).unwrap();
    assert_eq!(meta["generator"], "futureox-design");
    let retained = &meta["futureox_animations"];
    assert_eq!(retained["version"], 1);
    let clips = retained["clips"].as_array().unwrap();
    assert_eq!(clips.len(), 1);
    assert!(clips[0]["pageId"].as_str().is_some_and(|key| key.contains(':')));
    assert!(clips[0]["tracks"][0]["nodeId"].as_str().is_some_and(|key| key.contains(':')));
    assert!(clips[0]["motion"]["pathTrims"][0]["nodeId"].as_str().is_some_and(|key| key.contains(':')));

    let reopened = fig::import_fig_native(&bytes).expect("reimport retained animations");
    reopened.validate().expect("reopened animations validate");
    assert_eq!(reopened.animations.len(), 1);
    let clip = &reopened.animations[0];
    assert_eq!(clip.id, "intro");
    assert_eq!(clip.name, "Intro");
    assert_eq!(clip.duration_ms, 1200.);
    assert_eq!(clip.delay_ms, 100.);
    assert_eq!(clip.repeat, futureox_design_kernel::animation::Repeat::Loop);
    assert_eq!(clip.tracks.len(), 1);
    let track = &clip.tracks[0];
    let target = &reopened.nodes[&track.node_id];
    assert_eq!(target.name, "Box");
    assert_eq!(track.keyframes.len(), 2);
    assert_eq!(
        serde_json::to_value(&track.keyframes[0].easing).unwrap(),
        json!({"kind":"cubic","x1":0.42,"y1":0.0,"x2":0.58,"y2":1.0})
    );
    assert_eq!(track.keyframes[1].value.transform.0, [1., 0., 0., 1., 50., 20.]);
    assert_eq!(track.keyframes[1].value.opacity, 0.5);
    let motion = clip.motion.as_ref().expect("motion tracks retained");
    assert_eq!(motion.path_trims.len(), 1);
    assert_eq!(reopened.nodes[&motion.path_trims[0].node_id].name, "Line");
    assert_eq!(clip.motion_blur.as_ref().unwrap().samples, 4);

    let (_relaxed, discarded) = fig::export_fig_relaxed(&reopened, None).unwrap();
    assert!(discarded.is_empty(), "{discarded:?}");
}

#[test]
fn issue_5860_malformed_or_foreign_animation_retention_is_ignored_fail_closed() {
    let doc = animation_document();
    let bytes = fig::export_fig(&doc).unwrap();

    let foreign = rewrite_meta(&bytes, |meta| {
        meta["generator"] = json!("external");
    });
    let reopen = fig::import_fig_native(&foreign).unwrap();
    reopen.validate().unwrap();
    assert!(reopen.animations.is_empty());

    let wrong_version = rewrite_meta(&bytes, |meta| {
        meta["futureox_animations"]["version"] = json!(999);
    });
    let reopen = fig::import_fig_native(&wrong_version).unwrap();
    reopen.validate().unwrap();
    assert!(reopen.animations.is_empty());

    let stale_node = rewrite_meta(&bytes, |meta| {
        meta["futureox_animations"]["clips"][0]["tracks"][0]["nodeId"] = json!("999:999");
    });
    let reopen = fig::import_fig_native(&stale_node).unwrap();
    reopen.validate().unwrap();
    assert!(reopen.animations.is_empty());
}

fn authored_draw_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "issues-5860-draw",
        "name": "Draw roundtrip",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["label", "brush"]}],
        "nodes": {
            "label": {
                "id": "label", "kind": "text", "name": "Path label", "width": 100, "height": 20,
                "text": "Hello",
                "textPath": {
                    "network": {
                        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 100, "y": 0}],
                        "edges": [{"id": "e", "from": "a", "to": "b"}],
                        "fillRule": "nonzero"
                    },
                    "offset": 0, "normal": 0, "reverse": false
                }
            },
            "brush": {
                "id": "brush", "kind": "vector", "name": "Brush", "width": 80, "height": 20,
                "fills": [{"kind": "solid", "color": "#2244aa"}],
                "network": {
                    "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 80, "y": 0}],
                    "edges": [{"id": "e", "from": "a", "to": "b"}],
                    "fillRule": "nonzero"
                },
                "vectorBrush": {
                    "source": {
                        "vertices": [
                            {"id": "a", "x": -2, "y": -2}, {"id": "b", "x": 2, "y": -2},
                            {"id": "c", "x": 2, "y": 2}, {"id": "d", "x": -2, "y": 2}
                        ],
                        "edges": [
                            {"id": "e0", "from": "a", "to": "b"}, {"id": "e1", "from": "b", "to": "c"},
                            {"id": "e2", "from": "c", "to": "d"}, {"id": "e3", "from": "d", "to": "a"}
                        ],
                        "fillRule": "nonzero"
                    },
                    "mode": "stretch", "direction": "backward",
                    "width": 6.0, "spacing": 24.0, "seed": 7,
                    "rotation": 0.0, "rotationVariance": 0.0, "scaleVariance": 0.0, "scatter": 0.0,
                    "followTangent": true
                }
            }
        }
    }))
    .expect("draw fixture");
    doc.validate().expect("draw fixture validates");
    doc
}

#[test]
fn issue_5860_authored_vector_brush_and_path_text_strict_roundtrip() {
    let doc = authored_draw_document();
    let bytes = fig::export_fig(&doc).expect("strict export accepts importable draw features");
    let reopened = fig::import_fig_native(&bytes).expect("reopen draw features");
    reopened.validate().unwrap();
    let label = reopened.nodes.values().find(|node| node.name == "Path label").unwrap();
    assert_eq!(label.text_path.as_ref().unwrap().normal, 0.);
    let brush = reopened.nodes.values().find(|node| node.name == "Brush").unwrap();
    let vector_brush = brush.vector_brush.as_ref().expect("vector brush roundtrips");
    assert_eq!(vector_brush.mode, "stretch");
    assert_eq!(vector_brush.direction.as_deref(), Some("backward"));
    assert_eq!(vector_brush.width, 6.0);
    assert_eq!(vector_brush.seed, 7);
    let (_bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("relaxed draw export");
    assert!(discarded.is_empty(), "{discarded:?}");
}
