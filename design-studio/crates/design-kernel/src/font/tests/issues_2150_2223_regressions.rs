use super::super::*;

fn bundled_font_bytes(rel: &str) -> Vec<u8> {
    let full = format!(
        "{}/../../../frontend/design-client/public/fonts/{rel}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&full).expect(&full)
}

fn build_windows_name_table(family: &str) -> Vec<u8> {
    let utf16: Vec<u8> = family.encode_utf16().flat_map(u16::to_be_bytes).collect();
    let len = utf16.len() as u16;
    let mut out = Vec::with_capacity(30 + utf16.len());
    out.extend_from_slice(&0u16.to_be_bytes()); // format 0
    out.extend_from_slice(&2u16.to_be_bytes()); // count 2
    out.extend_from_slice(&30u16.to_be_bytes()); // stringOffset
    for name_id in [1u16, 16u16] {
        out.extend_from_slice(&3u16.to_be_bytes()); // platform Windows
        out.extend_from_slice(&1u16.to_be_bytes()); // Unicode BMP
        out.extend_from_slice(&0x0409u16.to_be_bytes()); // en-US
        out.extend_from_slice(&name_id.to_be_bytes());
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(&0u16.to_be_bytes());
    }
    out.extend_from_slice(&utf16);
    out
}

fn patch_sfnt_font(
    font: &[u8],
    family_override: Option<&str>,
    weight_override: Option<u16>,
    extra_tables: &[([u8; 4], Vec<u8>)],
    zero_contour_gids: &[u16],
) -> Vec<u8> {
    let num_tables = usize::from(u16::from_be_bytes(font[4..6].try_into().unwrap()));
    let mut tables = std::collections::BTreeMap::<[u8; 4], Vec<u8>>::new();
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        let tag: [u8; 4] = font[rec..rec + 4].try_into().unwrap();
        let off = u32::from_be_bytes(font[rec + 8..rec + 12].try_into().unwrap()) as usize;
        let len = u32::from_be_bytes(font[rec + 12..rec + 16].try_into().unwrap()) as usize;
        tables.insert(tag, font[off..off + len].to_vec());
    }
    if let Some(family) = family_override {
        tables.insert(*b"name", build_windows_name_table(family));
    }
    if let Some(us_weight) = weight_override {
        let os2 = tables.get_mut(b"OS/2").expect("OS/2 table");
        os2[4..6].copy_from_slice(&us_weight.to_be_bytes());
    }
    if !zero_contour_gids.is_empty() {
        let index_to_loc_format = i16::from_be_bytes(tables[b"head"][50..52].try_into().unwrap());
        let loca = tables[b"loca"].clone();
        let glyf = tables.get_mut(b"glyf").expect("glyf table");
        for &gid in zero_contour_gids {
            let g = usize::from(gid);
            let (start, end) = if index_to_loc_format == 0 {
                let s = usize::from(u16::from_be_bytes(
                    loca[g * 2..g * 2 + 2].try_into().unwrap(),
                )) * 2;
                let e = usize::from(u16::from_be_bytes(
                    loca[g * 2 + 2..g * 2 + 4].try_into().unwrap(),
                )) * 2;
                (s, e)
            } else {
                let s = u32::from_be_bytes(loca[g * 4..g * 4 + 4].try_into().unwrap()) as usize;
                let e = u32::from_be_bytes(loca[g * 4 + 4..g * 4 + 8].try_into().unwrap()) as usize;
                (s, e)
            };
            assert!(end >= start + 10);
            glyf[start..start + 2].copy_from_slice(&0i16.to_be_bytes());
        }
    }
    for (tag, data) in extra_tables {
        tables.insert(*tag, data.clone());
    }
    let count = tables.len() as u16;
    let selector = count.ilog2() as u16;
    let search_range = (1u16 << selector) * 16;
    let range_shift = count * 16 - search_range;
    let mut out = Vec::new();
    out.extend_from_slice(&font[0..4]);
    out.extend_from_slice(&count.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());
    let dir_end = 12 + usize::from(count) * 16;
    out.resize(dir_end, 0);
    for (idx, (tag, data)) in tables.iter().enumerate() {
        while out.len() % 4 != 0 {
            out.push(0);
        }
        let offset = out.len() as u32;
        let length = data.len() as u32;
        out.extend_from_slice(data);
        let rec = 12 + idx * 16;
        out[rec..rec + 4].copy_from_slice(tag);
        out[rec + 8..rec + 12].copy_from_slice(&offset.to_be_bytes());
        out[rec + 12..rec + 16].copy_from_slice(&length.to_be_bytes());
    }
    out
}

const TEST_EMOJI_PNG: [u8; 75] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0,
    0, 0, 169, 241, 158, 126, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 175, 160, 240, 31,
    25, 51, 144, 46, 0, 0, 196, 64, 35, 225, 82, 142, 101, 116, 0, 0, 0, 0, 73, 69, 78, 68, 174,
    66, 96, 130,
];

fn build_cmap_format12_rocket(gid: u16) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&3u16.to_be_bytes());
    out.extend_from_slice(&10u16.to_be_bytes());
    out.extend_from_slice(&12u32.to_be_bytes());
    out.extend_from_slice(&12u16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&28u32.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&1u32.to_be_bytes());
    out.extend_from_slice(&0x1F680u32.to_be_bytes());
    out.extend_from_slice(&0x1F680u32.to_be_bytes());
    out.extend_from_slice(&u32::from(gid).to_be_bytes());
    out
}

fn build_test_cbdt_cblc(gid: u16, png: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut cbdt = Vec::new();
    cbdt.extend_from_slice(&[4, 4, 0, 4, 5]);
    cbdt.extend_from_slice(&(png.len() as u32).to_be_bytes());
    cbdt.extend_from_slice(png);
    let mut cblc = Vec::new();
    cblc.extend_from_slice(&0x0003_0000u32.to_be_bytes());
    cblc.extend_from_slice(&1u32.to_be_bytes());
    cblc.extend_from_slice(&56u32.to_be_bytes());
    cblc.extend_from_slice(&24u32.to_be_bytes());
    cblc.extend_from_slice(&1u32.to_be_bytes());
    cblc.extend_from_slice(&0u32.to_be_bytes());
    cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    cblc.extend_from_slice(&[16, (-4i8) as u8, 16, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    cblc.extend_from_slice(&gid.to_be_bytes());
    cblc.extend_from_slice(&gid.to_be_bytes());
    cblc.extend_from_slice(&[16, 16, 32, 1]);
    cblc.extend_from_slice(&gid.to_be_bytes());
    cblc.extend_from_slice(&gid.to_be_bytes());
    cblc.extend_from_slice(&8u32.to_be_bytes());
    cblc.extend_from_slice(&1u16.to_be_bytes());
    cblc.extend_from_slice(&17u16.to_be_bytes());
    cblc.extend_from_slice(&0u32.to_be_bytes());
    cblc.extend_from_slice(&0u32.to_be_bytes());
    cblc.extend_from_slice(&(cbdt.len() as u32).to_be_bytes());
    (cbdt, cblc)
}

fn make_text_node(text: &str, size: f64, width: f64, height: f64, style: TextStyle) -> Node {
    let mut node: Node = serde_json::from_value(serde_json::json!({
        "id": "t",
        "kind": "text",
        "name": "t",
        "text": text,
        "fontSize": size,
        "width": width,
        "height": height,
        "fills": [{"kind": "solid", "color": "#111111"}]
    }))
    .unwrap();
    node.text_style = Some(Box::new(style));
    node
}

#[test]
fn issue_2150_control_and_default_ignorable_chars_never_paint_notdef_and_break_on_ls_ps() {
    let mut fonts = Fonts::new();
    fonts.load(&bundled_font_bytes("NotoSansSC.ttf")).unwrap();

    let tracked = TextStyle {
        letter_spacing: 8.0,
        wrap: false,
        ..TextStyle::default()
    };
    let baseline = make_text_node(
        "Posted the Assigned task on: Tuesday",
        16.0,
        600.0,
        40.0,
        tracked.clone(),
    );
    let base_layout = fonts.node_measure(&baseline, None).unwrap();
    let base_cmds = fonts.node_path(&baseline).unwrap().commands.len();

    // Every Unicode Default_Ignorable_Code_Point and C0/C1 control before "Tuesday"
    // must produce zero .notdef ink commands and zero extra tracking/advance.
    for (label, ch) in [
        ("ZWSP", '\u{200B}'),
        ("ZWNJ", '\u{200C}'),
        ("ZWJ", '\u{200D}'),
        ("LRM", '\u{200E}'),
        ("RLM", '\u{200F}'),
        ("BOM", '\u{FEFF}'),
        ("WORD_JOINER", '\u{2060}'),
        ("SOFT_HYPHEN", '\u{00AD}'),
        ("CGJ", '\u{034F}'),
        ("LRE", '\u{202A}'),
        ("PDF", '\u{202C}'),
        ("LRI", '\u{2066}'),
        ("PDI", '\u{2069}'),
        ("VS1", '\u{FE00}'),
        ("VS16", '\u{FE0F}'),
        ("C0_BEL", '\u{0007}'),
        ("C0_US", '\u{001F}'),
        ("DEL", '\u{007F}'),
        ("C1_APC", '\u{009F}'),
    ] {
        let text = format!("Posted the Assigned task on: {ch}Tuesday");
        let node = make_text_node(&text, 16.0, 600.0, 40.0, tracked.clone());
        let layout = fonts.node_measure(&node, None).unwrap();
        let cmds = fonts.node_path(&node).unwrap().commands.len();
        assert_eq!(
            cmds, base_cmds,
            "{label} ({ch:?}) painted extra .notdef outline commands ({cmds} vs {base_cmds})"
        );
        assert!(
            (layout.width - base_layout.width).abs() < 0.05,
            "{label} ({ch:?}) altered advance/tracking width ({:.3} vs {:.3})",
            layout.width,
            base_layout.width
        );
    }

    // Tab (\t) is unmapped in NotoSansSC.ttf cmap; it must advance by ~4 spaces
    // and NEVER paint glyph 0 (.notdef).
    let ab = make_text_node("AB", 20.0, 400.0, 40.0, TextStyle::default());
    let a_space_b = make_text_node("A B", 20.0, 400.0, 40.0, TextStyle::default());
    let a_tab_b = make_text_node("A\tB", 20.0, 400.0, 40.0, TextStyle::default());
    let ab_cmds = fonts.node_path(&ab).unwrap().commands.len();
    let tab_cmds = fonts.node_path(&a_tab_b).unwrap().commands.len();
    assert_eq!(
        tab_cmds, ab_cmds,
        "Tab in NotoSansSC.ttf must never paint .notdef outline commands"
    );
    let ab_w = fonts.node_measure(&ab, None).unwrap().width;
    let space_w = fonts.node_measure(&a_space_b, None).unwrap().width - ab_w;
    let tab_w = fonts.node_measure(&a_tab_b, None).unwrap().width - ab_w;
    assert!(
        (tab_w - 4.0 * space_w).abs() < 0.25,
        "Tab advance ({tab_w:.2}) should equal 4x space advance ({:.2})",
        4.0 * space_w
    );

    // U+2028 (LS) is a soft line break: breaks the line without adding paragraphSpacing
    // or a second bullet marker, whereas U+2029 (PS) and \n are paragraph breaks.
    let para_style = TextStyle {
        paragraph_spacing: 24.0,
        list: "bullet".into(),
        wrap: true,
        ..TextStyle::default()
    };
    let soft_ls = make_text_node(
        "Average On Monthly Basis\u{2028}Assigned Tasks",
        16.0,
        400.0,
        120.0,
        para_style.clone(),
    );
    let hard_ps = make_text_node(
        "Average On Monthly Basis\u{2029}Assigned Tasks",
        16.0,
        400.0,
        120.0,
        para_style,
    );
    let ls_layout = fonts.node_measure(&soft_ls, Some(400.0)).unwrap();
    let ps_layout = fonts.node_measure(&hard_ps, Some(400.0)).unwrap();
    assert_eq!(ls_layout.lines.len(), 2);
    assert_eq!(ps_layout.lines.len(), 2);
    assert!(
        ps_layout.height - ls_layout.height >= 23.5,
        "U+2029 PS must add 24px paragraphSpacing while U+2028 LS soft break does not (LS {:.2} vs PS {:.2})",
        ls_layout.height,
        ps_layout.height
    );
    let ls_cmds = fonts.node_path(&soft_ls).unwrap().commands.len();
    let ps_cmds = fonts.node_path(&hard_ps).unwrap().commands.len();
    assert!(
        ls_cmds < ps_cmds,
        "U+2028 LS inside bullet list must not emit a duplicate bullet marker ({ls_cmds} vs {ps_cmds})"
    );
}

#[test]
fn issue_2223_colrv0_emoji_renders_multicolor_layers_and_empty_glyf_placeholders_fall_through() {
    use base64::Engine as _;
    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
    let base_face =
        futureox_design_text::ShapingFace::parse(Arc::new(dejavu.clone()), 0, &[]).unwrap();
    let gid_heart = base_face
        .glyph_index('\u{2764}')
        .expect("DejaVu U+2764 heart")
        .0;
    let gid_sun = base_face
        .glyph_index('\u{2600}')
        .expect("DejaVu U+2600 sun")
        .0;
    let gid_star = base_face
        .glyph_index('\u{2605}')
        .expect("DejaVu U+2605 star")
        .0;

    // Build COLRv0 + CPAL on synthetic "Segoe UI Emoji":
    // - U+2764 (heart) has 2 colored layers: red heart base + gold star overlay.
    // - U+2600 (sun) is NOT in COLR and has a 0-contour empty glyf record (exact
    //   match for Segoe UI Emoji's 62-byte empty placeholder boxes).
    let mut colr = Vec::new();
    colr.extend_from_slice(&0u16.to_be_bytes());
    colr.extend_from_slice(&1u16.to_be_bytes()); // 1 base glyph record
    colr.extend_from_slice(&14u32.to_be_bytes());
    colr.extend_from_slice(&20u32.to_be_bytes());
    colr.extend_from_slice(&2u16.to_be_bytes()); // 2 layer records
    colr.extend_from_slice(&gid_heart.to_be_bytes());
    colr.extend_from_slice(&0u16.to_be_bytes());
    colr.extend_from_slice(&2u16.to_be_bytes());
    colr.extend_from_slice(&gid_heart.to_be_bytes());
    colr.extend_from_slice(&0u16.to_be_bytes()); // palette[0] = red
    colr.extend_from_slice(&gid_star.to_be_bytes());
    colr.extend_from_slice(&1u16.to_be_bytes()); // palette[1] = gold

    let mut cpal = Vec::new();
    cpal.extend_from_slice(&0u16.to_be_bytes());
    cpal.extend_from_slice(&2u16.to_be_bytes());
    cpal.extend_from_slice(&1u16.to_be_bytes());
    cpal.extend_from_slice(&2u16.to_be_bytes());
    cpal.extend_from_slice(&14u32.to_be_bytes());
    cpal.extend_from_slice(&0u16.to_be_bytes());
    // BGRA for #e81224 (red) and #ffcc00 (gold)
    cpal.extend_from_slice(&[0x24, 0x12, 0xE8, 0xFF]);
    cpal.extend_from_slice(&[0x00, 0xCC, 0xFF, 0xFF]);

    let segoe_emoji = patch_sfnt_font(
        &dejavu,
        Some("Segoe UI Emoji"),
        None,
        &[(*b"COLR", colr), (*b"CPAL", cpal)],
        &[gid_sun],
    );
    let segoe_symbol = patch_sfnt_font(&dejavu, Some("Segoe UI Symbol"), None, &[], &[]);
    let yahei = patch_sfnt_font(&dejavu, Some("Microsoft YaHei UI"), None, &[], &[]);

    // Install Microsoft YaHei UI FIRST, Segoe UI Symbol SECOND, Segoe UI Emoji THIRD
    // to prove emoji codepoints prefer Segoe UI Emoji over CJK and Symbol!
    let payload = serde_json::json!([
        {
            "family": "Microsoft YaHei UI",
            "data": base64::engine::general_purpose::STANDARD.encode(&yahei),
            "index": 0,
            "platformFallback": true
        },
        {
            "family": "Segoe UI Symbol",
            "data": base64::engine::general_purpose::STANDARD.encode(&segoe_symbol),
            "index": 0,
            "platformFallback": true
        },
        {
            "family": "Segoe UI Emoji",
            "data": base64::engine::general_purpose::STANDARD.encode(&segoe_emoji),
            "index": 0,
            "platformFallback": true
        }
    ])
    .to_string();

    // 1) COLRv0 U+2764 + VS16 renders multi-color red + gold pixels through Engine!
    let mut engine = crate::Engine::new();
    engine.load_font(&abeezee).unwrap();
    let doc = serde_json::json!({
        "schemaVersion": 16,
        "id": "colr-test",
        "name": "colr",
        "pages": [{"id": "p", "name": "p", "children": ["heart", "sun"], "background": "#ffffff"}],
        "nodes": {
            "heart": {
                "id": "heart", "kind": "text", "text": "\u{2764}\u{FE0F}", "fontSize": 64,
                "width": 96, "height": 80, "transform": [1, 0, 0, 1, 8, 8],
                "textStyle": {"fontId": "default"},
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "sun": {
                "id": "sun", "kind": "text", "text": "\u{2600}\u{FE0F}", "fontSize": 48,
                "width": 80, "height": 72, "transform": [1, 0, 0, 1, 112, 8],
                "textStyle": {"fontId": "default"},
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "fonts": {}
    })
    .to_string();
    engine.load_document(&doc).unwrap();
    assert_eq!(engine.install_local_fonts(&payload).unwrap(), 3);

    let options = engine
        .parse_options(serde_json::json!({
            "pageId": "p",
            "width": 200,
            "height": 96,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
    let rgba = engine.render(&options).unwrap();
    let mut saw_red = false;
    let mut saw_gold = false;
    let mut sun_dark_ink = 0usize;
    for y in 0..96usize {
        for x in 0..200usize {
            let idx = (y * 200 + x) * 4;
            let (r, g, b) = (rgba[idx], rgba[idx + 1], rgba[idx + 2]);
            if x < 104 {
                if r > 200 && g < 60 && b < 80 {
                    saw_red = true;
                }
                if r > 210 && g > 160 && b < 50 {
                    saw_gold = true;
                }
            } else if r < 80 && g < 80 && b < 80 {
                sun_dark_ink += 1;
            }
        }
    }
    assert!(saw_red, "COLRv0 emoji must render CPAL red base layer");
    assert!(saw_gold, "COLRv0 emoji must render CPAL gold top layer");
    assert!(
        sun_dark_ink > 40,
        "0-contour placeholder in Segoe UI Emoji must fall through to Segoe UI Symbol instead of rendering blank (got {sun_dark_ink} ink pixels)"
    );
}

#[test]
fn issue_3801_bitmap_only_noto_color_emoji_fallback_materializes_rocket_image_span() {
    use base64::Engine as _;
    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
    let base_face =
        futureox_design_text::ShapingFace::parse(Arc::new(dejavu.clone()), 0, &[]).unwrap();
    let target = base_face.glyph_index('A').expect("DejaVu A glyph");
    let (cbdt, cblc) = build_test_cbdt_cblc(target.0, &TEST_EMOJI_PNG);
    let noto_emoji = patch_sfnt_font(
        &dejavu,
        Some("Noto Color Emoji"),
        None,
        &[
            (*b"cmap", build_cmap_format12_rocket(target.0)),
            (*b"CBDT", cbdt),
            (*b"CBLC", cblc),
        ],
        &[target.0],
    );
    let payload = serde_json::json!([{
        "family": "Noto Color Emoji",
        "data": base64::engine::general_purpose::STANDARD.encode(&noto_emoji),
        "index": 0,
        "platformFallback": true
    }])
    .to_string();

    let mut engine = crate::Engine::new();
    engine.load_font(&abeezee).unwrap();
    let doc = serde_json::json!({
        "schemaVersion": 16,
        "id": "bitmap-emoji-test",
        "name": "bitmap emoji",
        "pages": [{"id": "p", "name": "p", "children": ["title"], "background": "#ffffff"}],
        "nodes": {
            "title": {
                "id": "title", "kind": "text", "name": "title",
                "text": "Our Projects \u{1F680}", "fontSize": 24,
                "width": 240, "height": 40, "transform": [1, 0, 0, 1, 8, 8],
                "textStyle": {"fontId": "default"},
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "fonts": {}
    })
    .to_string();
    engine.load_document(&doc).unwrap();
    assert_eq!(engine.install_local_fonts(&payload).unwrap(), 1);

    let options = engine
        .parse_options(serde_json::json!({
            "pageId": "p",
            "width": 300,
            "height": 64,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();
    let rgba = engine.render(&options).unwrap();
    let mut colored_emoji = 0usize;
    let mut dark_text = 0usize;
    for y in 0..64usize {
        for x in 0..300usize {
            let index = (y * 300 + x) * 4;
            let (r, g, b) = (rgba[index], rgba[index + 1], rgba[index + 2]);
            if r > 180 && g < 120 && b < 120 {
                colored_emoji += 1;
            } else if r < 80 && g < 80 && b < 80 {
                dark_text += 1;
            }
        }
    }
    assert!(
        colored_emoji > 20,
        "CBDT Noto Color Emoji fallback must paint the rocket image (colored pixels: {colored_emoji})"
    );
    assert!(
        dark_text > 20,
        "Latin text must still render as vector ink (dark pixels: {dark_text})"
    );
    let resolved = engine.doc.as_ref().expect("resolved document");
    let image_spans: Vec<&Node> = resolved
        .nodes
        .values()
        .filter(|node| {
            node.derived_path.is_some()
                && node.fills.iter().any(|paint| {
                    paint.kind == "image"
                        && paint
                            .image
                            .as_deref()
                            .is_some_and(|uri| uri.starts_with("data:image/png;base64,"))
                })
        })
        .collect();
    assert!(
        image_spans.iter().any(|node| node.id.contains("text-span")),
        "bitmap emoji must materialize as a derived image-fill text span"
    );
}

#[test]
fn issue_2223_windows_platform_fallbacks_route_by_unicode_script_and_text_presentation() {
    use base64::Engine as _;
    use sha2::{Digest as _, Sha256};

    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
    let noto = bundled_font_bytes("NotoSansSC.ttf");
    let poppins = bundled_font_bytes("poppins/Poppins-Regular.ttf");

    let yahei = patch_sfnt_font(&noto, Some("Microsoft YaHei UI"), None, &[], &[]);
    let segoe_ui = patch_sfnt_font(&dejavu, Some("Segoe UI"), None, &[], &[]);
    let segoe_sym = patch_sfnt_font(&dejavu, Some("Segoe UI Symbol"), None, &[], &[]);
    let segoe_emo = patch_sfnt_font(&dejavu, Some("Segoe UI Emoji"), None, &[], &[]);
    let nirmala = patch_sfnt_font(&poppins, Some("Nirmala UI"), None, &[], &[]);
    let yu_gothic = patch_sfnt_font(&noto, Some("Yu Gothic UI"), None, &[], &[]);

    let id_of = |bytes: &[u8]| host_font_id(Sha256::digest(bytes).into(), 0);
    let yahei_id = id_of(&yahei);
    let segoe_ui_id = id_of(&segoe_ui);
    let segoe_sym_id = id_of(&segoe_sym);
    let segoe_emo_id = id_of(&segoe_emo);
    let nirmala_id = id_of(&nirmala);
    let yu_gothic_id = id_of(&yu_gothic);

    // Install Microsoft YaHei UI FIRST to verify non-Han scripts are NOT hijacked by CJK!
    let entries: Vec<serde_json::Value> = [
        ("Microsoft YaHei UI", &yahei),
        ("Segoe UI", &segoe_ui),
        ("Segoe UI Symbol", &segoe_sym),
        ("Segoe UI Emoji", &segoe_emo),
        ("Nirmala UI", &nirmala),
        ("Yu Gothic UI", &yu_gothic),
    ]
    .into_iter()
    .map(|(family, bytes)| {
        serde_json::json!({
            "family": family,
            "data": base64::engine::general_purpose::STANDARD.encode(bytes),
            "index": 0,
            "platformFallback": true
        })
    })
    .collect();

    let mut fonts = Fonts::new();
    fonts.load(&abeezee).unwrap();
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(entries).to_string())
            .unwrap(),
        6
    );

    let picked_font = |text: &str| -> String {
        let node = make_text_node(text, 24.0, 200.0, 48.0, TextStyle::default());
        let layout = fonts.node_measure(&node, None).unwrap();
        layout
            .glyphs
            .iter()
            .find(|g| !g.skip_ink)
            .expect("visible glyph")
            .font_id
            .clone()
    };

    // Cyrillic & Arabic pick Segoe UI ahead of Microsoft YaHei UI.
    assert_eq!(picked_font("Ж"), segoe_ui_id);
    assert_eq!(picked_font("ع"), segoe_ui_id);
    // Devanagari picks Nirmala UI.
    assert_eq!(picked_font("अ"), nirmala_id);
    // Hiragana picks Yu Gothic UI ahead of Microsoft YaHei UI.
    assert_eq!(picked_font("あ"), yu_gothic_id);
    // Han picks Microsoft YaHei UI (preserving host CJK priority).
    assert_eq!(picked_font("你"), yahei_id);
    // Emoji presentation picks Segoe UI Emoji; VS15 text presentation picks Segoe UI Symbol.
    assert_eq!(picked_font("\u{2764}\u{FE0F}"), segoe_emo_id);
    assert_eq!(picked_font("\u{2764}\u{FE0E}"), segoe_sym_id);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn issue_2223_platform_fallback_discovers_stem_mismatched_bold_and_emboldens_light_and_medium() {
    use base64::Engine as _;

    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let fira_light = bundled_font_bytes("firasans/FiraSans-Light.ttf");
    let fira_regular = bundled_font_bytes("firasans/FiraSans-Regular.ttf");
    let fira_medium = bundled_font_bytes("firasans/FiraSans-Medium.ttf");
    let fira_bold = bundled_font_bytes("firasans/FiraSans-Bold.ttf");

    // 1) Windows naming pattern: malgun.ttf (exact stem match for "Malgun") +
    // malgunbd.ttf (stem mismatch, only discoverable via name table).
    let malgun_reg = patch_sfnt_font(&fira_regular, Some("Malgun"), Some(400), &[], &[]);
    let malgun_bold = patch_sfnt_font(&fira_bold, Some("Malgun"), Some(700), &[], &[]);
    let dir = std::env::temp_dir().join(format!(
        "futureox-issue-2223-bold-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("malgun.ttf"), &malgun_reg).unwrap();
    std::fs::write(dir.join("malgunbd.ttf"), &malgun_bold).unwrap();

    let spec = serde_json::json!({
        "dirs": [dir],
        "families": ["Malgun"]
    })
    .to_string();
    let mut host_fonts = Fonts::new();
    host_fonts.load(&abeezee).unwrap();
    assert_eq!(
        host_fonts.install_platform_fallbacks_json(&spec),
        2,
        "both malgun.ttf (Regular) and malgunbd.ttf (Bold) must install"
    );
    let weights: Vec<u16> = host_fonts.local.platform_families[0]
        .faces
        .iter()
        .map(|(w, _)| *w)
        .collect();
    assert_eq!(weights, vec![400, 700]);
    let _ = std::fs::remove_dir_all(&dir);

    // 2) Synthetic bold from non-Regular fallback faces (Light 300 and Medium 500)
    // when no native Bold face exists, and zero synthetic bold when native Bold exists.
    let count_dark_pixels = |face_bytes: &[u8], requested_weight: f64| -> usize {
        let patched = patch_sfnt_font(face_bytes, Some("Segoe UI Historic"), None, &[], &[]);
        let payload = serde_json::json!([{
            "family": "Segoe UI Historic",
            "data": base64::engine::general_purpose::STANDARD.encode(&patched),
            "index": 0,
            "platformFallback": true
        }])
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_font(&abeezee).unwrap();
        let doc = serde_json::json!({
            "schemaVersion": 16,
            "id": "synth-bold",
            "name": "synth-bold",
            "pages": [{"id": "p", "name": "p", "children": ["t"], "background": "#ffffff"}],
            "nodes": {
                "t": {
                    "id": "t", "kind": "text", "text": "Ж", "fontSize": 64,
                    "width": 120, "height": 96, "transform": [1, 0, 0, 1, 12, 8],
                    "textStyle": {"fontId": "default", "weight": requested_weight},
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            },
            "fonts": {}
        })
        .to_string();
        engine.load_document(&doc).unwrap();
        engine.install_local_fonts(&payload).unwrap();
        let options = engine
            .parse_options(serde_json::json!({
                "pageId": "p",
                "width": 144,
                "height": 112,
                "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
                "rasterProfile": "analytic"
            }))
            .unwrap();
        let rgba = engine.render(&options).unwrap();
        rgba.chunks_exact(4)
            .filter(|px| px[0] < 128 && px[1] < 128 && px[2] < 128)
            .count()
    };

    let light_at_300 = count_dark_pixels(&fira_light, 300.0);
    let light_at_700 = count_dark_pixels(&fira_light, 700.0);
    assert!(
        light_at_700 > light_at_300 + 80,
        "Light (300) fallback face requested at Bold (700) must receive synthetic bold ({light_at_700} vs {light_at_300})"
    );

    let medium_at_500 = count_dark_pixels(&fira_medium, 500.0);
    let medium_at_700 = count_dark_pixels(&fira_medium, 700.0);
    assert!(
        medium_at_700 > medium_at_500 + 40,
        "Medium (500) fallback face requested at Bold (700) must receive synthetic bold ({medium_at_700} vs {medium_at_500})"
    );
}

#[test]
fn fallback_preferred_family_wins_over_a_later_covering_family() {
    use base64::Engine as _;
    use sha2::{Digest as _, Sha256};

    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
    let segoe_emoji = patch_sfnt_font(&dejavu, Some("Segoe UI Emoji"), None, &[], &[]);
    let color_emoji = patch_sfnt_font(&dejavu, Some("Noto Color Emoji"), None, &[], &[]);
    let entries: Vec<serde_json::Value> = [
        ("Noto Color Emoji", &color_emoji),
        ("Segoe UI Emoji", &segoe_emoji),
    ]
    .into_iter()
    .map(|(family, bytes)| {
        serde_json::json!({
            "family": family,
            "data": base64::engine::general_purpose::STANDARD.encode(bytes),
            "index": 0,
            "platformFallback": true
        })
    })
    .collect();
    let id = |bytes: &[u8]| host_font_id(Sha256::digest(bytes).into(), 0);
    let segoe_emoji_id = id(&segoe_emoji);
    let color_emoji_id = id(&color_emoji);
    assert_ne!(segoe_emoji_id, color_emoji_id);

    let mut fonts = Fonts::new();
    fonts.load(&abeezee).unwrap();
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(entries).to_string())
            .unwrap(),
        2
    );
    for face_id in [&segoe_emoji_id, &color_emoji_id] {
        let face = fonts.face(face_id, 400.).unwrap();
        assert!(Fonts::face_covers_char(face.borrow_face(), '😀'));
    }
    // Both script-preferred families cover U+1F600, and the later preference
    // family is installed first. The first preference entry must still win.
    let node = make_text_node("😀", 24.0, 120.0, 48.0, TextStyle::default());
    let layout = fonts.node_measure(&node, None).unwrap();
    let glyph = layout
        .glyphs
        .iter()
        .find(|glyph| !glyph.skip_ink)
        .expect("emoji glyph");
    assert_eq!(glyph.font_id, segoe_emoji_id);
    assert_ne!(glyph.font_id, color_emoji_id);
}

#[test]
fn fallback_style_duplicates_default_and_empty_candidates_stay_stable() {
    use base64::Engine as _;

    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let lato = bundled_font_bytes("lato/Lato-Regular.ttf");
    let noto = bundled_font_bytes("NotoSansSC.ttf");
    let encode = |bytes: &[u8]| -> Arc<str> {
        base64::engine::general_purpose::STANDARD
            .encode(bytes)
            .into()
    };
    let resources = BTreeMap::from([
        (
            "latin".to_string(),
            FontResource {
                family: "ABeeZee".into(),
                data: encode(&abeezee),
                index: 0,
                postscript: Some("ABeeZee-Regular".into()),
                style: None,
            },
        ),
        (
            "cyr".to_string(),
            FontResource {
                family: "Lato".into(),
                data: encode(&lato),
                index: 0,
                postscript: Some("Lato-Regular".into()),
                style: None,
            },
        ),
    ]);
    let mut fonts = Fonts::new();
    fonts.load(&noto).unwrap();
    let fonts = fonts.with_resources(&resources).unwrap();
    let picked = |font_id: &str, fallbacks: &[&str], text: &str| -> Vec<String> {
        let node = make_text_node(
            text,
            24.0,
            240.0,
            48.0,
            TextStyle {
                font_id: font_id.to_owned(),
                fallbacks: fallbacks.iter().map(|id| (*id).to_owned()).collect(),
                ..TextStyle::default()
            },
        );
        fonts
            .node_measure(&node, None)
            .unwrap()
            .glyphs
            .iter()
            .map(|glyph| glyph.font_id.clone())
            .collect()
    };
    let all = |id: &str, ids: &[String]| {
        assert!(!ids.is_empty(), "no glyphs resolved for {id}");
        assert!(ids.iter().all(|glyph| glyph == id), "{ids:?} != {id}");
    };

    // Repeated absent faces and repeated `default` entries must neither be
    // skipped nor trigger the separate default append.
    let duplicate_default = picked("latin", &["missing", "missing", "default", "default"], "你");
    all("default", &duplicate_default);
    // A repeated authored fallback beats the later default candidate.
    let duplicate_cyr = picked("latin", &["missing", "cyr", "cyr", "default"], "Ж");
    all("cyr", &duplicate_cyr);
    // No face covers the cluster: keep shaping on the primary id, never panic.
    let uncovered = picked("latin", &["missing"], "\u{e000}");
    all("latin", &uncovered);
    let empty = picked("latin", &[], "\u{e000}");
    all("latin", &empty);
}

/// The pre-lazy fallback chain, retained as an independent oracle for the
/// mixed-script parity test. Do not simplify it to use the production lazy path.
fn legacy_chain_for_fallback_test(
    fonts: &Fonts,
    font_id: &str,
    weight: f32,
    fallbacks: &[String],
    cluster: &str,
) -> Vec<String> {
    fn push_family_faces(family: &PlatformFamily, weight: f32, chain: &mut Vec<String>) {
        let mut nearest = 0usize;
        let mut nearest_distance = f32::INFINITY;
        for (index, (member_weight, _)) in family.faces.iter().enumerate() {
            let distance = (*member_weight as f32 - weight).abs();
            if distance < nearest_distance {
                nearest_distance = distance;
                nearest = index;
            }
        }
        if let Some((_, id)) = family.faces.get(nearest)
            && !chain.contains(id)
        {
            chain.push(id.clone());
        }
        for (index, (_, id)) in family.faces.iter().enumerate() {
            if index != nearest && !chain.contains(id) {
                chain.push(id.clone());
            }
        }
    }
    let mut chain = std::iter::once(font_id.to_owned())
        .chain(fallbacks.iter().cloned())
        .collect::<Vec<_>>();
    if fonts.local_source_fonts {
        match cluster_platform_script_preference(cluster) {
            PlatformScriptPreference::Ordered(keys) => {
                for &pref in keys {
                    if let Some(family) =
                        fonts.local.platform_families.iter().find(|f| f.key == pref)
                    {
                        push_family_faces(family, weight, &mut chain);
                    }
                }
            }
            PlatformScriptPreference::CjkHan => {
                for family in &fonts.local.platform_families {
                    if is_cjk_han_platform_family(&family.key) {
                        push_family_faces(family, weight, &mut chain);
                    }
                }
            }
            PlatformScriptPreference::None => {}
        }
        for family in &fonts.local.platform_families {
            push_family_faces(family, weight, &mut chain);
        }
    }
    if !fonts.data.is_empty() && !chain.iter().any(|id| id == "default") {
        chain.push("default".into());
    }
    chain
}

fn legacy_choice_for_fallback_test(
    fonts: &Fonts,
    font_id: &str,
    weight: f32,
    fallbacks: &[String],
    cluster: &str,
) -> String {
    for id in legacy_chain_for_fallback_test(fonts, font_id, weight, fallbacks, cluster) {
        if let Ok(face) = fonts.face(&id, weight)
            && cluster
                .chars()
                .all(|c| Fonts::face_covers_char(face.borrow_face(), c))
        {
            return id;
        }
    }
    font_id.to_owned()
}

#[test]
fn primary_miss_mixed_cjk_emoji_matches_legacy_chain_oracle() {
    use base64::Engine as _;
    use sha2::{Digest as _, Sha256};

    let abeezee = bundled_font_bytes("abeezee/ABeeZee-Regular.ttf");
    let lato = bundled_font_bytes("lato/Lato-Regular.ttf");
    let noto = bundled_font_bytes("NotoSansSC.ttf");
    let dejavu = bundled_font_bytes("dejavu/DejaVuSans.ttf");
    let entries: Vec<serde_json::Value> = [
        ("Lato", &lato),
        ("Noto Sans SC", &noto),
        ("DejaVu Sans", &dejavu),
    ]
    .into_iter()
    .map(|(family, bytes)| {
        serde_json::json!({
            "family": family,
            "data": base64::engine::general_purpose::STANDARD.encode(bytes),
            "index": 0,
            "platformFallback": true
        })
    })
    .collect();
    let noto_id = host_font_id(Sha256::digest(&noto).into(), 0);
    let dejavu_id = host_font_id(Sha256::digest(&dejavu).into(), 0);
    let mut fonts = Fonts::new();
    fonts.load(&abeezee).unwrap();
    assert_eq!(
        fonts
            .install_local_fonts_json(&serde_json::Value::Array(entries).to_string())
            .unwrap(),
        3
    );
    let style = TextStyle {
        fallbacks: vec!["missing".into(), "missing".into()],
        ..TextStyle::default()
    };
    let text = "A你😀Ж";
    let node = make_text_node(text, 24.0, 240.0, 48.0, style.clone());
    let layout = fonts.node_measure(&node, None).unwrap();
    let mut utf16 = 0usize;
    let mut expected = Vec::new();
    for ch in text.chars() {
        expected.push((
            utf16,
            legacy_choice_for_fallback_test(
                &fonts,
                &style.font_id,
                style.weight,
                &style.fallbacks,
                &ch.to_string(),
            ),
        ));
        utf16 += ch.len_utf16();
    }
    let mut seen = std::collections::BTreeSet::new();
    for glyph in &layout.glyphs {
        let (_, want) = expected
            .iter()
            .find(|(offset, _)| *offset == glyph.cluster)
            .expect("glyph belongs to a known test cluster");
        assert_eq!(
            &glyph.font_id, want,
            "cluster {} differs from the legacy chain oracle",
            glyph.cluster
        );
        seen.insert(glyph.cluster);
    }
    assert_eq!(seen.len(), expected.len(), "every cluster must have glyphs");
    let by_offset = |offset: usize| {
        expected
            .iter()
            .find(|(candidate, _)| *candidate == offset)
            .unwrap()
            .1
            .as_str()
    };
    assert_eq!(by_offset(0), "default");
    assert_eq!(by_offset(1), noto_id);
    assert_eq!(by_offset(2), dejavu_id);
    assert_eq!(by_offset(4), dejavu_id);
}
