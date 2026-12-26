//! Regression tests for Rust `.fig` text-list export (#7421) and native
//! `.sketch` `NSTextList` bidirectional interop (#7422).
use futureox_design_kernel::{
    fig,
    interop::{self, SketchExportOptions},
    scene::Document,
};
use serde_json::{Value, json};
use std::io::Write;

fn decode_fig_nodes(bytes: &[u8]) -> Vec<Value> {
    let files = interop::read_zip_public(bytes).expect("fig zip");
    let message = fig::decode_canvas(&files["canvas.fig"]).expect("decode canvas");
    message["nodeChanges"].as_array().unwrap().clone()
}

fn pack_sketch_archive(document: Value, page: Value) -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("document.json", opts).unwrap();
        zip.write_all(&serde_json::to_vec(&document).unwrap())
            .unwrap();
        zip.start_file("pages/PAGE.json", opts).unwrap();
        zip.write_all(&serde_json::to_vec(&page).unwrap()).unwrap();
        zip.start_file("meta.json", opts).unwrap();
        zip.write_all(
            br#"{"commit":"test","pagesAndArtboards":{"PAGE":{"name":"Page"}},"version":146,"appVersion":"2026.4"}"#,
        )
        .unwrap();
        zip.start_file("user.json", opts).unwrap();
        zip.write_all(br#"{"document":{"pageListHeight":85}}"#)
            .unwrap();
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

fn replace_sketch_part(bytes: &[u8], target: &str, replacement: &Value) -> Vec<u8> {
    let files = interop::read_zip_public(bytes).expect("sketch zip");
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in files {
            zip.start_file(&name, opts).unwrap();
            if name == target {
                zip.write_all(&serde_json::to_vec(replacement).unwrap())
                    .unwrap();
            } else {
                zip.write_all(&data).unwrap();
            }
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn issue_7421_checklist_exports_strict_and_relaxed_fig_and_roundtrips() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "checklist-7421",
        "name": "Checklist Fig Export",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["t-layer", "t-mixed"]}],
        "nodes": {
            "t-layer": {
                "id": "t-layer",
                "kind": "text",
                "name": "Uniform Checklist",
                "width": 220.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Done A\nDone B",
                "textStyle": {
                    "list": "checklist",
                    "checklistChecked": true,
                    "wrap": true
                }
            },
            "t-mixed": {
                "id": "t-mixed",
                "kind": "text",
                "name": "Mixed Checklist",
                "width": 220.0,
                "height": 120.0,
                "fontSize": 16.0,
                "text": "待办一\n已完成\n普通段",
                "textStyle": {
                    "wrap": true
                },
                "textRuns": [
                    {
                        "start": 0,
                        "end": 3,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "checklist",
                            "checklistChecked": false
                        }
                    },
                    {
                        "start": 4,
                        "end": 7,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "checklist",
                            "listLevel": 1,
                            "checklistChecked": true
                        }
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid checklist doc");

    let strict_bytes =
        fig::export_fig(&doc).expect("strict fig export must not crash on checklist");
    let (relaxed_bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("relaxed fig export must not crash on checklist");
    assert!(discarded.is_empty(), "unexpected discarded: {discarded:?}");

    for bytes in [&strict_bytes, &relaxed_bytes] {
        let changes = decode_fig_nodes(bytes);
        let layer = changes
            .iter()
            .find(|n| n["name"] == "Uniform Checklist")
            .expect("layer node");
        let lines = layer["textData"]["lines"].as_array().expect("lines");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["lineType"], "CHECKLIST");
        assert_eq!(lines[0]["isLineChecked"], true);
        assert_eq!(lines[1]["lineType"], "CHECKLIST");
        assert_eq!(lines[1]["isLineChecked"], true);

        let mixed = changes
            .iter()
            .find(|n| n["name"] == "Mixed Checklist")
            .expect("mixed node");
        let mixed_lines = mixed["textData"]["lines"].as_array().expect("mixed lines");
        assert_eq!(mixed_lines.len(), 3);
        assert_eq!(mixed_lines[0]["lineType"], "CHECKLIST");
        assert_eq!(mixed_lines[0]["isLineChecked"], false);
        assert_eq!(mixed_lines[1]["lineType"], "CHECKLIST");
        assert_eq!(mixed_lines[1]["indentationLevel"], 1);
        assert_eq!(mixed_lines[1]["isLineChecked"], true);
        assert_eq!(mixed_lines[2]["lineType"], "PLAIN");

        let reopened = fig::import_fig_native(bytes).expect("reimport checklist fig");
        reopened.validate().expect("reimported doc valid");
        let reopened_layer = reopened
            .nodes
            .values()
            .find(|n| n.name == "Uniform Checklist")
            .unwrap();
        let style = reopened_layer.text_style.as_ref().unwrap();
        assert_eq!(style.list, "checklist");
        assert_eq!(style.checklist_checked, Some(true));

        let reopened_mixed = reopened
            .nodes
            .values()
            .find(|n| n.name == "Mixed Checklist")
            .unwrap();
        assert!(reopened_mixed.text_style.as_ref().unwrap().list.is_empty());
        assert_eq!(reopened_mixed.text_runs.len(), 2);
        assert_eq!(reopened_mixed.text_runs[0].start, 0);
        assert_eq!(reopened_mixed.text_runs[0].end, 3);
        assert_eq!(
            reopened_mixed.text_runs[0].paragraph.as_ref().unwrap().list,
            "checklist"
        );
        assert_eq!(
            reopened_mixed.text_runs[0]
                .paragraph
                .as_ref()
                .unwrap()
                .checklist_checked,
            Some(false)
        );
        assert_eq!(reopened_mixed.text_runs[1].start, 4);
        assert_eq!(reopened_mixed.text_runs[1].end, 7);
        assert_eq!(
            reopened_mixed.text_runs[1]
                .paragraph
                .as_ref()
                .unwrap()
                .list_level,
            Some(1)
        );
        assert_eq!(
            reopened_mixed.text_runs[1]
                .paragraph
                .as_ref()
                .unwrap()
                .checklist_checked,
            Some(true)
        );
    }

    // Component instance override toggling checklist state also exports and roundtrips cleanly.
    let override_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "checklist-override-7421",
        "name": "Checklist Override",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["comp", "inst"]}],
        "nodes": {
            "comp": {
                "id": "comp",
                "kind": "frame",
                "name": "Row",
                "width": 200.0,
                "height": 60.0,
                "component": {"variants": {}, "properties": {}},
                "children": ["lbl"]
            },
            "lbl": {
                "id": "lbl",
                "kind": "text",
                "name": "Label",
                "componentKey": "lbl",
                "width": 180.0,
                "height": 40.0,
                "fontSize": 16.0,
                "text": "待办事项",
                "textStyle": {
                    "list": "checklist",
                    "checklistChecked": false,
                    "wrap": true
                }
            },
            "inst": {
                "id": "inst",
                "kind": "frame",
                "name": "Row Instance",
                "width": 200.0,
                "height": 60.0,
                "instance": {
                    "componentId": "comp",
                    "overrides": {
                        "lbl": {
                            "text": "已完成事项",
                            "textStyle": {
                                "list": "checklist",
                                "checklistChecked": true,
                                "wrap": true
                            }
                        }
                    }
                }
            }
        }
    }))
    .unwrap();
    override_doc.validate().expect("valid checklist override doc");
    let ov_bytes = fig::export_fig(&override_doc).expect("export checklist override");
    let ov_reopened = fig::import_fig_native(&ov_bytes).expect("reimport checklist override");
    ov_reopened.validate().expect("valid reimported override doc");
    let inst = ov_reopened
        .nodes
        .values()
        .find(|n| n.name == "Row Instance")
        .expect("reopened instance");
    let ov_fields = inst
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .next()
        .expect("override fields");
    assert_eq!(ov_fields["textStyle"]["list"], "checklist");
    assert_eq!(ov_fields["textStyle"]["checklistChecked"], true);
}

#[test]
fn issue_7421_cjk_and_emoji_multiline_lists_keep_exact_utf16_alignment() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "utf16-lists-7421",
        "name": "CJK and Emoji Lists",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["cjk-3", "cjk-2", "emoji-4", "empty-mid"]}],
        "nodes": {
            "cjk-3": {
                "id": "cjk-3",
                "kind": "text",
                "name": "CJK3",
                "width": 240.0,
                "height": 120.0,
                "fontSize": 16.0,
                "text": "第一项\n第二项\n第三项",
                "textStyle": {"wrap": true},
                "textRuns": [
                    {
                        "start": 4,
                        "end": 7,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "ordered",
                            "listLevel": 1,
                            "listStartOffset": 5,
                            "isFirstLineOfList": true
                        }
                    },
                    {
                        "start": 8,
                        "end": 11,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "bullet",
                            "listLevel": 2
                        }
                    }
                ]
            },
            "cjk-2": {
                "id": "cjk-2",
                "kind": "text",
                "name": "CJK2",
                "width": 200.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "苹果\n香蕉",
                "textStyle": {"wrap": true},
                "textRuns": [
                    {
                        "start": 3,
                        "end": 5,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "bullet",
                            "listLevel": 1
                        }
                    }
                ]
            },
            "emoji-4": {
                "id": "emoji-4",
                "kind": "text",
                "name": "Emoji4",
                "width": 240.0,
                "height": 140.0,
                "fontSize": 16.0,
                "text": "🎉第一\n🚀第二\n✅第三\n普通",
                "textStyle": {"wrap": true},
                "textRuns": [
                    {
                        "start": 5,
                        "end": 9,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "ordered",
                            "listLevel": 1,
                            "listStartOffset": 9
                        }
                    },
                    {
                        "start": 10,
                        "end": 13,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "checklist",
                            "checklistChecked": true
                        }
                    }
                ]
            },
            "empty-mid": {
                "id": "empty-mid",
                "kind": "text",
                "name": "EmptyMid",
                "width": 200.0,
                "height": 100.0,
                "fontSize": 16.0,
                "text": "甲\n\n乙",
                "textStyle": {"wrap": true},
                "textRuns": [
                    {
                        "start": 3,
                        "end": 4,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "bullet",
                            "listLevel": 1
                        }
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid multilingual list doc");

    let bytes = fig::export_fig(&doc).expect("export multilingual lists");
    let changes = decode_fig_nodes(&bytes);
    let lines_of = |name: &str| {
        changes
            .iter()
            .find(|n| n["name"] == name)
            .unwrap()["textData"]["lines"]
            .as_array()
            .unwrap()
            .clone()
    };

    let cjk3_lines = lines_of("CJK3");
    assert_eq!(cjk3_lines[0]["lineType"], "PLAIN");
    assert_eq!(cjk3_lines[1]["lineType"], "ORDERED_LIST");
    assert_eq!(cjk3_lines[1]["indentationLevel"], 1);
    assert_eq!(cjk3_lines[1]["listStartOffset"], 5);
    assert_eq!(cjk3_lines[2]["lineType"], "UNORDERED_LIST");
    assert_eq!(cjk3_lines[2]["indentationLevel"], 2);

    let cjk2_lines = lines_of("CJK2");
    assert_eq!(cjk2_lines[0]["lineType"], "PLAIN");
    assert_eq!(cjk2_lines[1]["lineType"], "UNORDERED_LIST");
    assert_eq!(cjk2_lines[1]["indentationLevel"], 1);

    let emoji_lines = lines_of("Emoji4");
    assert_eq!(emoji_lines[0]["lineType"], "PLAIN");
    assert_eq!(emoji_lines[1]["lineType"], "ORDERED_LIST");
    assert_eq!(emoji_lines[1]["listStartOffset"], 9);
    assert_eq!(emoji_lines[2]["lineType"], "CHECKLIST");
    assert_eq!(emoji_lines[2]["isLineChecked"], true);
    assert_eq!(emoji_lines[3]["lineType"], "PLAIN");

    let empty_mid_lines = lines_of("EmptyMid");
    assert_eq!(empty_mid_lines[0]["lineType"], "PLAIN");
    assert_eq!(empty_mid_lines[1]["lineType"], "PLAIN");
    assert_eq!(empty_mid_lines[2]["lineType"], "UNORDERED_LIST");

    let reopened = fig::import_fig_native(&bytes).expect("reimport multilingual lists");
    reopened.validate().expect("reimported valid");
    let by_name = |name: &str| reopened.nodes.values().find(|n| n.name == name).unwrap();

    let cjk3 = by_name("CJK3");
    assert_eq!(cjk3.text_runs.len(), 2);
    assert_eq!((cjk3.text_runs[0].start, cjk3.text_runs[0].end), (4, 7));
    assert_eq!(cjk3.text_runs[0].paragraph.as_ref().unwrap().list, "ordered");
    assert_eq!(
        cjk3.text_runs[0].paragraph.as_ref().unwrap().list_start_offset,
        Some(5)
    );
    assert_eq!((cjk3.text_runs[1].start, cjk3.text_runs[1].end), (8, 11));
    assert_eq!(cjk3.text_runs[1].paragraph.as_ref().unwrap().list, "bullet");
    assert_eq!(cjk3.text_runs[1].paragraph.as_ref().unwrap().list_level, Some(2));

    let cjk2 = by_name("CJK2");
    assert_eq!(cjk2.text_runs.len(), 1);
    assert_eq!((cjk2.text_runs[0].start, cjk2.text_runs[0].end), (3, 5));
    assert_eq!(cjk2.text_runs[0].paragraph.as_ref().unwrap().list, "bullet");

    let emoji = by_name("Emoji4");
    assert_eq!(emoji.text_runs.len(), 2);
    assert_eq!((emoji.text_runs[0].start, emoji.text_runs[0].end), (5, 9));
    assert_eq!(
        emoji.text_runs[0]
            .paragraph
            .as_ref()
            .unwrap()
            .list_start_offset,
        Some(9)
    );
    assert_eq!((emoji.text_runs[1].start, emoji.text_runs[1].end), (10, 13));
    assert_eq!(
        emoji.text_runs[1].paragraph.as_ref().unwrap().list,
        "checklist"
    );
    assert_eq!(
        emoji.text_runs[1]
            .paragraph
            .as_ref()
            .unwrap()
            .checklist_checked,
        Some(true)
    );
}

#[test]
fn issue_7421_sketch_list_start_and_shared_style_relaxation_roundtrip_cleanly() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "list-start-7421",
        "name": "Sketch ListStart to Fig",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["t-start", "t-default"]}],
        "designSystem": {
            "styles": {
                "s-list": {
                    "name": "Ordered Style",
                    "kind": "text",
                    "value": {
                        "fontSize": 16.0,
                        "list": "ordered",
                        "listNumberStyle": "alpha-upper",
                        "listPrefix": "(",
                        "listSuffix": ")",
                        "listStart": 4
                    }
                }
            }
        },
        "nodes": {
            "t-start": {
                "id": "t-start",
                "kind": "text",
                "name": "StartAt7",
                "width": 200.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Seventh\nEighth",
                "textStyle": {
                    "list": "ordered",
                    "listStart": 7,
                    "wrap": true
                }
            },
            "t-default": {
                "id": "t-default",
                "kind": "text",
                "name": "StartAt1",
                "width": 200.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "First\nSecond",
                "textStyle": {
                    "list": "ordered",
                    "listStart": 1,
                    "wrap": true
                }
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid listStart doc");

    // Relaxed export drops the shared text style list cleanly without leaving dangling listStart/listPrefix.
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("relaxed export");
    assert!(discarded.contains("discarded-text-style-list"));

    let changes = decode_fig_nodes(&bytes);
    let start7 = changes.iter().find(|n| n["name"] == "StartAt7").unwrap();
    let lines = start7["textData"]["lines"].as_array().unwrap();
    assert_eq!(lines[0]["lineType"], "ORDERED_LIST");
    assert_eq!(lines[0]["isFirstLineOfList"], true);
    assert_eq!(lines[0]["listStartOffset"], 7);
    assert_eq!(lines[1]["isFirstLineOfList"], false);
    assert_eq!(lines[1]["listStartOffset"], 0);

    let start1 = changes.iter().find(|n| n["name"] == "StartAt1").unwrap();
    assert_eq!(start1["textData"]["lines"][0]["listStartOffset"], 0);

    let reopened = fig::import_fig_native(&bytes).expect("reimport listStart fig");
    reopened.validate().expect("valid reimported listStart doc");
    let node7 = reopened
        .nodes
        .values()
        .find(|n| n.name == "StartAt7")
        .unwrap();
    let style7 = node7.text_style.as_ref().unwrap();
    assert_eq!(style7.list, "ordered");
    assert_eq!(style7.list_start_offset, Some(7));

    let node1 = reopened
        .nodes
        .values()
        .find(|n| n.name == "StartAt1")
        .unwrap();
    assert_eq!(node1.text_style.as_ref().unwrap().list_start_offset, None);
}

#[test]
fn issue_7422_sketch_export_writes_native_nstextlist_and_warns_on_checklist() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "sketch-lists-7422",
        "name": "Sketch List Export",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["ordered", "roman", "bullet", "custom-bullet", "check-layer", "check-mixed"]}],
        "designSystem": {
            "styles": {
                "shared-ord": {
                    "name": "Shared Ordered",
                    "kind": "text",
                    "value": {
                        "fontSize": 16.0,
                        "list": "ordered",
                        "listNumberStyle": "alpha-lower",
                        "listPrefix": "[",
                        "listSuffix": "]",
                        "listStart": 5
                    }
                },
                "shared-chk": {
                    "name": "Shared Checklist",
                    "kind": "text",
                    "value": {
                        "fontSize": 16.0,
                        "list": "checklist",
                        "checklistChecked": true
                    }
                }
            }
        },
        "nodes": {
            "ordered": {
                "id": "ordered",
                "kind": "text",
                "name": "OrderedCustom",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Item C\nItem D",
                "textStyle": {
                    "list": "ordered",
                    "listLevel": 1,
                    "listNumberStyle": "alpha-upper",
                    "listPrefix": "(",
                    "listSuffix": ")",
                    "listStart": 3,
                    "wrap": true
                }
            },
            "roman": {
                "id": "roman",
                "kind": "text",
                "name": "RomanLower",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "First\nSecond",
                "textStyle": {
                    "list": "ordered",
                    "listNumberStyle": "roman-lower",
                    "wrap": true
                }
            },
            "bullet": {
                "id": "bullet",
                "kind": "text",
                "name": "BulletSquare",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Alpha\nBeta",
                "textStyle": {
                    "list": "bullet",
                    "listBullet": "▪",
                    "listPrefix": "[",
                    "listSuffix": "]",
                    "wrap": true
                }
            },
            "custom-bullet": {
                "id": "custom-bullet",
                "kind": "text",
                "name": "BulletStar",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Star A\nStar B",
                "textStyle": {
                    "list": "bullet",
                    "listBullet": "*",
                    "listPrefix": "<",
                    "listSuffix": ">",
                    "wrap": true
                }
            },
            "check-layer": {
                "id": "check-layer",
                "kind": "text",
                "name": "ChecklistLayer",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Ship\nVerify",
                "textStyle": {
                    "list": "checklist",
                    "checklistChecked": true,
                    "wrap": true
                }
            },
            "check-mixed": {
                "id": "check-mixed",
                "kind": "text",
                "name": "ChecklistMixed",
                "width": 240.0,
                "height": 80.0,
                "fontSize": 16.0,
                "text": "Open\nClosed",
                "textStyle": {"wrap": true},
                "textRuns": [
                    {
                        "start": 0,
                        "end": 5,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "checklist",
                            "checklistChecked": false
                        }
                    },
                    {
                        "start": 5,
                        "end": 11,
                        "paragraph": {
                            "align": "start",
                            "minimumLineHeight": 0.0,
                            "maximumLineHeight": 0.0,
                            "spacing": 0.0,
                            "indent": 0.0,
                            "list": "checklist",
                            "checklistChecked": true
                        }
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid sketch lists doc");

    let (exported, notices, affected) =
        interop::export_sketch_report_attributed(&doc, SketchExportOptions::default())
            .expect("export sketch");
    assert!(
        notices
            .iter()
            .any(|n| n.contains("text-checklist-approximated-as-bullet-list")),
        "missing checklist lossy notice: {notices:?}"
    );
    assert!(
        affected.iter().any(|entry| {
            entry.property == "textStyle"
                && entry
                    .note_code
                    .contains("text-checklist-approximated-as-bullet-list")
        }),
        "checklist lossy notice must attribute to textStyle: {affected:?}"
    );

    let files = interop::read_zip_public(&exported).expect("sketch zip");
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    let layer_lists = |page: &Value, name: &str| {
        let layer = page["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == name)
            .unwrap();
        layer["attributedString"]["attributes"][0]["attributes"]["paragraphStyle"]["textLists"]
            .as_array()
            .expect("native textLists")
            .clone()
    };

    let ordered_lists = layer_lists(&page, "OrderedCustom");
    assert_eq!(ordered_lists.len(), 2);
    assert_eq!(ordered_lists[1]["markerFormat"], "({upper-alpha})");
    assert_eq!(ordered_lists[1]["startingItemNumber"], 3);

    let roman_lists = layer_lists(&page, "RomanLower");
    assert_eq!(roman_lists.len(), 1);
    assert_eq!(roman_lists[0]["markerFormat"], "{lower-roman}.");
    assert!(roman_lists[0].get("startingItemNumber").is_none());

    let bullet_lists = layer_lists(&page, "BulletSquare");
    assert_eq!(bullet_lists[0]["markerFormat"], "[{square}]");

    let star_lists = layer_lists(&page, "BulletStar");
    assert_eq!(star_lists[0]["markerFormat"], "<*>");

    let check_lists = layer_lists(&page, "ChecklistLayer");
    assert_eq!(check_lists[0]["markerFormat"], "\u{2611}");

    // Strip all layer userInfo to test pure native Sketch archive re-import.
    for layer in page["layers"].as_array_mut().unwrap() {
        layer.as_object_mut().unwrap().remove("userInfo");
    }
    let stripped = replace_sketch_part(&exported, &page_name, &page);
    let mut document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    if let Some(styles) = document.pointer_mut("/layerTextStyles/objects").and_then(Value::as_array_mut) {
        for s in styles {
            s.as_object_mut().unwrap().remove("userInfo");
        }
    }
    let stripped = replace_sketch_part(&stripped, "document.json", &document);

    let reopened = interop::import_sketch_report(&stripped)
        .expect("reimport stripped sketch")
        .document;
    reopened.validate().expect("reimported sketch doc valid");
    let by_name = |name: &str| reopened.nodes.values().find(|n| n.name == name).unwrap();

    let ord = by_name("OrderedCustom");
    let ord_style = ord.text_style.as_ref().unwrap();
    assert_eq!(ord_style.list, "ordered");
    assert_eq!(ord_style.list_level, Some(1));
    assert_eq!(ord_style.list_number_style, "alpha-upper");
    assert_eq!(ord_style.list_prefix, "(");
    assert_eq!(ord_style.list_suffix, ")");
    assert_eq!(ord_style.list_start, Some(3));
    assert!(ord.text_runs.iter().all(|r| r.paragraph.is_none()));

    let rom = by_name("RomanLower").text_style.as_ref().unwrap();
    assert_eq!(rom.list, "ordered");
    assert_eq!(rom.list_number_style, "roman-lower");
    assert_eq!(rom.list_prefix, "");
    assert_eq!(rom.list_suffix, "");
    assert_eq!(rom.list_start, None);

    let bul = by_name("BulletSquare").text_style.as_ref().unwrap();
    assert_eq!(bul.list, "bullet");
    assert_eq!(bul.list_bullet, "▪");
    assert_eq!(bul.list_prefix, "[");
    assert_eq!(bul.list_suffix, "]");

    let star = by_name("BulletStar").text_style.as_ref().unwrap();
    assert_eq!(star.list, "bullet");
    assert_eq!(star.list_bullet, "<*>");

    let chk = by_name("ChecklistLayer").text_style.as_ref().unwrap();
    assert_eq!(chk.list, "checklist");
    assert_eq!(chk.checklist_checked, Some(true));

    let mixed = by_name("ChecklistMixed");
    assert_eq!(mixed.text_runs.len(), 2);
    assert_eq!(
        mixed.text_runs[0].paragraph.as_ref().unwrap().checklist_checked,
        Some(false)
    );
    assert_eq!(
        mixed.text_runs[1].paragraph.as_ref().unwrap().checklist_checked,
        Some(true)
    );

    // Shared text style without userInfo also retains full NSTextList options.
    let shared_style = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|s| s.name == "Shared Ordered")
        .expect("shared text style");
    assert_eq!(shared_style.value["list"], "ordered");
    assert_eq!(shared_style.value["listNumberStyle"], "alpha-lower");
    assert_eq!(shared_style.value["listPrefix"], "[");
    assert_eq!(shared_style.value["listSuffix"], "]");
    assert_eq!(shared_style.value["listStart"], 5);
}

#[test]
fn issue_7422_imports_real_macos_sketch_nstextlist_archive_without_userinfo() {
    let text_layer = |id: &str, name: &str, text: &str, text_lists: Value| {
        json!({
            "_class": "text",
            "do_objectID": id,
            "name": name,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 240, "height": 80},
            "attributedString": {
                "_class": "attributedString",
                "string": text,
                "attributes": [{
                    "_class": "stringAttribute",
                    "location": 0,
                    "length": text.encode_utf16().count(),
                    "attributes": {
                        "MSAttributedStringFontAttribute": {
                            "_class": "fontDescriptor",
                            "attributes": {"name": "Helvetica", "size": 16}
                        },
                        "paragraphStyle": {
                            "_class": "paragraphStyle",
                            "alignment": 0,
                            "textLists": text_lists
                        }
                    }
                }]
            }
        })
    };

    let empty_text_layer = json!({
        "_class": "text",
        "do_objectID": "EMPTY-ROMAN",
        "name": "EmptyRoman",
        "frame": {"_class": "rect", "x": 0, "y": 100, "width": 240, "height": 40},
        "attributedString": {"_class": "attributedString", "string": "", "attributes": []},
        "style": {
            "_class": "style",
            "textStyle": {
                "_class": "textStyle",
                "encodedAttributes": {
                    "MSAttributedStringFontAttribute": {
                        "_class": "fontDescriptor",
                        "attributes": {"name": "Helvetica", "size": 16}
                    },
                    "paragraphStyle": {
                        "_class": "paragraphStyle",
                        "alignment": 0,
                        "textLists": [{
                            "_class": "textList",
                            "markerFormat": "({upper-roman})",
                            "startingItemNumber": 6,
                            "listOptions": 0
                        }]
                    }
                }
            }
        }
    });

    let page = json!({
        "_class": "page",
        "do_objectID": "PAGE",
        "name": "Page",
        "layers": [
            text_layer(
                "UPPER-ALPHA",
                "UpperAlpha",
                "One\nTwo",
                json!([{"_class": "textList", "markerFormat": "({upper-alpha})", "startingItemNumber": 3, "listOptions": 0}])
            ),
            text_layer(
                "HYPHEN-BULLET",
                "HyphenBullet",
                "One\nTwo",
                json!([{"_class": "textList", "markerFormat": "[{hyphen}]", "listOptions": 0}])
            ),
            text_layer(
                "CIRCLE-BULLET",
                "CircleBullet",
                "One",
                json!([
                    {"_class": "textList", "markerFormat": "{disc}", "listOptions": 0},
                    {"_class": "textList", "markerFormat": "{circle}", "listOptions": 0}
                ])
            ),
            text_layer(
                "BOX-BULLET",
                "BoxBullet",
                "One",
                json!([{"_class": "textList", "markerFormat": "{box}", "listOptions": 0}])
            ),
            text_layer(
                "CHECK-BULLET",
                "CheckBullet",
                "One",
                json!([{"_class": "textList", "markerFormat": "{check}", "listOptions": 0}])
            ),
            text_layer(
                "DIAMOND-BULLET",
                "DiamondBullet",
                "One",
                json!([{"_class": "textList", "markerFormat": "{diamond}", "listOptions": 0}])
            ),
            empty_text_layer
        ]
    });
    let document = json!({
        "_class": "document",
        "do_objectID": "DOC",
        "layerTextStyles": {
            "_class": "sharedTextStyleContainer",
            "objects": [{
                "_class": "sharedStyle",
                "do_objectID": "SHARED-ALPHA",
                "name": "MacOS Ordered Style",
                "value": {
                    "_class": "style",
                    "do_objectID": "SHARED-ALPHA-VAL",
                    "textStyle": {
                        "_class": "textStyle",
                        "encodedAttributes": {
                            "MSAttributedStringFontAttribute": {
                                "_class": "fontDescriptor",
                                "attributes": {"name": "Helvetica", "size": 16}
                            },
                            "paragraphStyle": {
                                "_class": "paragraphStyle",
                                "alignment": 0,
                                "textLists": [{
                                    "_class": "textList",
                                    "markerFormat": "[{lower-alpha}]",
                                    "startingItemNumber": 2,
                                    "listOptions": 0
                                }]
                            }
                        }
                    }
                }
            }]
        },
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE"}]
    });

    let bytes = pack_sketch_archive(document, page);
    let doc = interop::import_sketch_report(&bytes)
        .expect("import native macOS Sketch archive")
        .document;
    doc.validate().expect("imported macOS Sketch archive valid");
    let style_of = |name: &str| {
        doc.nodes
            .values()
            .find(|n| n.name == name)
            .unwrap()
            .text_style
            .as_ref()
            .unwrap()
    };

    let upper_alpha = style_of("UpperAlpha");
    assert_eq!(upper_alpha.list, "ordered");
    assert_eq!(upper_alpha.list_number_style, "alpha-upper");
    assert_eq!(upper_alpha.list_prefix, "(");
    assert_eq!(upper_alpha.list_suffix, ")");
    assert_eq!(upper_alpha.list_start, Some(3));

    let hyphen = style_of("HyphenBullet");
    assert_eq!(hyphen.list, "bullet");
    assert_eq!(hyphen.list_bullet, "-");
    assert_eq!(hyphen.list_prefix, "[");
    assert_eq!(hyphen.list_suffix, "]");

    let circle = style_of("CircleBullet");
    assert_eq!(circle.list, "bullet");
    assert_eq!(circle.list_level, Some(1));
    assert_eq!(circle.list_bullet, "\u{25E6}");

    assert_eq!(style_of("BoxBullet").list_bullet, "\u{25AB}");
    assert_eq!(style_of("CheckBullet").list_bullet, "\u{2713}");
    assert_eq!(style_of("DiamondBullet").list_bullet, "\u{25C6}");

    let empty_roman = style_of("EmptyRoman");
    assert_eq!(empty_roman.list, "ordered");
    assert_eq!(empty_roman.list_number_style, "roman-upper");
    assert_eq!(empty_roman.list_prefix, "(");
    assert_eq!(empty_roman.list_suffix, ")");
    assert_eq!(empty_roman.list_start, Some(6));

    let shared_alpha = doc
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|s| s.name == "MacOS Ordered Style")
        .expect("macos shared text style");
    assert_eq!(shared_alpha.value["list"], "ordered");
    assert_eq!(shared_alpha.value["listNumberStyle"], "alpha-lower");
    assert_eq!(shared_alpha.value["listPrefix"], "[");
    assert_eq!(shared_alpha.value["listSuffix"], "]");
    assert_eq!(shared_alpha.value["listStart"], 2);
}
