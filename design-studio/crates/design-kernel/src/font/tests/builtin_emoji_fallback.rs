fn bundled_font_bytes(rel: &str) -> Vec<u8> {
    let full = format!(
        "{}/../../../frontend/design-client/public/fonts/{rel}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&full).expect(&full)
}

fn text_document(text: &str, transform: [f64; 6]) -> String {
    serde_json::json!({
        "schemaVersion": 16,
        "id": "builtin-emoji",
        "name": "builtin emoji",
        "pages": [{"id": "p", "name": "p", "children": ["label"], "background": "#ffffff"}],
        "nodes": {
            "label": {
                "id": "label", "kind": "text", "name": "v3.8.0",
                "text": text,
                "fontSize": 24,
                "width": 220, "height": 40,
                "transform": transform,
                "textStyle": {"fontId": "default"},
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "fonts": {}
    })
    .to_string()
}

fn load_document(text: &str, transform: [f64; 6]) -> crate::Engine {
    let mut engine = crate::Engine::new();
    engine
        .load_font(&bundled_font_bytes("NotoSansSC.ttf"))
        .unwrap();
    engine
        .load_document(&text_document(text, transform))
        .unwrap();
    engine
}

fn ink_pixels(engine: &mut crate::Engine) -> usize {
    let options = engine
        .parse_options(serde_json::json!({
            "pageId": "p",
            "width": 400,
            "height": 300,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
    let rgba = engine.render(&options).unwrap();
    rgba.chunks_exact(4)
        .filter(|pixel| pixel[0] < 220 || pixel[1] < 220 || pixel[2] < 220)
        .count()
}

#[test]
fn issue_5181_bundled_emoji_fallback_keeps_celebration_text_visible_in_cpu_and_rotated_text() {
    // Linux CPU hosts without Noto Color Emoji previously painted .notdef boxes
    // for the celebration grapheme while preserving the authored text.
    let mut engine = load_document("v3.8.0 🎉", [1., 0., 0., 1., 16., 24.]);
    let node = engine.doc.as_ref().unwrap().nodes.get("label").unwrap();
    assert_eq!(node.text, "v3.8.0 🎉", "authored text must be preserved");
    let layout = engine.fonts.node_layout(node, Some(node.width)).unwrap();
    let emoji_offset = "v3.8.0 ".encode_utf16().count();
    let emoji = layout
        .glyphs
        .iter()
        .find(|glyph| glyph.cluster == emoji_offset)
        .expect("celebration glyph");
    assert_eq!(
        emoji.font_id,
        super::super::builtin_fallback::BUILTIN_EMOJI_ID
    );
    assert_ne!(emoji.id, 0, "must not paint .notdef");
    let outline = engine
        .fonts
        .outline_for_id(&emoji.font_id, emoji.id, emoji.weight, &emoji.vars)
        .unwrap();
    assert!(
        outline.commands.len() > 4,
        "bundled emoji glyph must carry real outline geometry"
    );
    let latin = layout
        .glyphs
        .iter()
        .find(|glyph| glyph.cluster == 0)
        .expect("Latin glyph");
    assert_eq!(
        latin.font_id, "default",
        "Latin text stays on the authored face"
    );
    let base_ink = ink_pixels(&mut load_document("v3.8.0 ", [1., 0., 0., 1., 16., 24.]));
    assert!(
        ink_pixels(&mut engine) > base_ink + 20,
        "celebration emoji must add visible CPU ink"
    );

    // Rotated FIG text uses the same outline fallback; the emoji rotates with
    // the text path instead of disappearing or painting a missing-glyph box.
    let angle = 30f64.to_radians();
    let rotated = [
        angle.cos(),
        angle.sin(),
        -angle.sin(),
        angle.cos(),
        60.,
        120.,
    ];
    let mut rotated_base = load_document("v3.8.0 ", rotated);
    let mut rotated_emoji = load_document("v3.8.0 🎉", rotated);
    let rotated_base_ink = ink_pixels(&mut rotated_base);
    assert!(
        ink_pixels(&mut rotated_emoji) > rotated_base_ink + 20,
        "rotated celebration emoji must add visible CPU ink"
    );
    let rotated_node = rotated_emoji
        .doc
        .as_ref()
        .unwrap()
        .nodes
        .get("label")
        .unwrap();
    let rotated_layout = rotated_emoji
        .fonts
        .node_layout(rotated_node, Some(rotated_node.width))
        .unwrap();
    let rotated_emoji_glyph = rotated_layout
        .glyphs
        .iter()
        .find(|glyph| glyph.cluster == emoji_offset)
        .expect("rotated celebration glyph");
    assert_eq!(
        rotated_emoji_glyph.font_id,
        super::super::builtin_fallback::BUILTIN_EMOJI_ID
    );

    // A variation-selector emoji cluster is also kept intact by the fallback.
    let heart = load_document("❤\u{fe0f}", [1., 0., 0., 1., 16., 24.]);
    let heart_node = heart.doc.as_ref().unwrap().nodes.get("label").unwrap();
    let heart_layout = heart
        .fonts
        .node_layout(heart_node, Some(heart_node.width))
        .unwrap();
    assert!(heart_layout.glyphs.iter().any(|glyph| {
        glyph.font_id == super::super::builtin_fallback::BUILTIN_EMOJI_ID && glyph.id != 0
    }));
}
