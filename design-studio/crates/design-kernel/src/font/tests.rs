#[cfg(test)]
#[path = "tests/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "tests/builtin_emoji_fallback.rs"]
mod builtin_emoji_fallback;

#[cfg(test)]
mod glyph_quantization_tests {
    use super::super::*;

    fn text_node(spacing: f64) -> Node {
        serde_json::from_value(serde_json::json!({
            "id":"t", "kind":"text", "text":"iii",
            "width":300, "height":40,
            "fontSize":32, "letterSpacing":spacing,
            "fills":[{"kind":"solid","color":"#112233"}]
        }))
        .unwrap()
    }

    fn move_x_fracts(fonts: &Fonts, node: &Node) -> Vec<f64> {
        let path = fonts.node_path(node).expect("text path");
        path.commands
            .iter()
            .filter_map(|c| match c {
                crate::path::Command::Move(p) => Some(p.x.fract().abs()),
                _ => None,
            })
            .collect()
    }

    fn font_bytes() -> Vec<u8> {
        std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap()
    }

    #[test]
    fn quantization_snaps_painted_origins_but_not_layout() {
        let mut fonts = Fonts::new();
        fonts.load(&font_bytes()).expect("font");
        let node = text_node(0.33);
        let default_fracts = move_x_fracts(&fonts, &node);
        let default_layout: Vec<f64> = fonts
            .node_layout(&node, Some(node.width))
            .expect("layout")
            .glyphs
            .iter()
            .map(|g| g.x)
            .collect();
        assert!(
            default_layout.iter().any(|x| x.fract().abs() > 1e-9),
            "fractional letter spacing must produce fractional pen origins"
        );
        assert!(
            default_fracts.len() > 2 && default_fracts.iter().filter(|f| **f > 1e-9).count() >= 2,
            "default painted origins carry the fractional pen"
        );
        fonts.set_glyph_origin_quantization(true);
        let quantized_fracts = move_x_fracts(&fonts, &node);
        let distinct = |fracts: &[f64]| -> usize {
            let mut sorted = fracts.to_vec();
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
            sorted.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
            sorted.len()
        };
        // "i" paints two contours per glyph: with snapped origins only the
        // two per-contour offsets survive as fractional parts.
        assert!(
            distinct(&quantized_fracts) <= 2,
            "quantised contour starts must cluster on the per-contour offsets"
        );
        // Layout never moves: the shaped pen is untouched by the flag.
        let quantized_layout: Vec<f64> = fonts
            .node_layout(&node, Some(node.width))
            .expect("layout")
            .glyphs
            .iter()
            .map(|g| g.x)
            .collect();
        assert_eq!(quantized_layout, default_layout);
        // Toggling off restores the exact default painted path.
        fonts.set_glyph_origin_quantization(false);
        assert_eq!(move_x_fracts(&fonts, &node), default_fracts);
    }
}

#[cfg(test)]
mod shared_path_tests {
    use super::super::*;
    #[test]
    fn text_outline_hits_share_owners_and_font_reload_invalidates_them() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&bytes).unwrap();
        let mut node:Node=serde_json::from_value(serde_json::json!({"id":"text","kind":"text","text":"Cache 中文 ffi","fontSize":24,"width":300,"height":50})).unwrap();
        let a = fonts.node_path_shared(&node).unwrap();
        let b = fonts.node_path_shared(&node).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        assert_eq!(*a, fonts.node_path(&node).unwrap());
        node.id = "moved".into();
        node.transform.0[4] = 17.375;
        node.opacity = 0.5;
        assert!(Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
        node.font_size = 25.;
        assert!(!Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
        node.font_size = 24.;
        fonts.load(&bytes).unwrap();
        assert!(!Arc::ptr_eq(&a, &fonts.node_path_shared(&node).unwrap()));
    }
    #[test]
    fn preloaded_font_engines_share_font_bytes_but_keep_request_state_isolated() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        let mut fonts = Fonts::new();
        fonts.load(&bytes).unwrap();
        let mut a = crate::Engine::with_fonts(fonts.clone());
        let mut b = crate::Engine::with_fonts(fonts.clone());
        let document = |color: &str| {
            serde_json::json!({"schemaVersion":1,"id":"request","name":"request","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],"nodes":{"r":{"id":"r","kind":"rectangle","width":8,"height":8,"fills":[{"kind":"solid","color":color}]}}}).to_string()
        };
        a.load_document(&document("#ff0000")).unwrap();
        b.load_document(&document("#00ff00")).unwrap();
        assert!(Arc::ptr_eq(&a.fonts.data, &b.fonts.data));
        assert!(Arc::ptr_eq(&fonts.data, &a.fonts.data));
        let options: crate::RenderOptions = serde_json::from_value(
            serde_json::json!({"pageId":"p","width":8,"height":8,"view":{"x":0,"y":0,"zoom":1}}),
        )
        .unwrap();
        assert_eq!(&a.render(&options).unwrap()[..4], &[255, 0, 0, 255]);
        assert_eq!(&b.render(&options).unwrap()[..4], &[0, 255, 0, 255]);
        a.load_font(&bytes).unwrap();
        assert!(!Arc::ptr_eq(&a.fonts.data, &b.fonts.data));
        assert!(Arc::ptr_eq(&fonts.data, &b.fonts.data));
    }
}

#[cfg(test)]
#[path = "tests/persistent_font_cache_tests.rs"]
mod persistent_font_cache_tests;

#[cfg(test)]
#[path = "tests/figma_typography_fidelity.rs"]
mod figma_typography_fidelity;

#[cfg(test)]
#[path = "tests/list_tests.rs"]
mod list_tests;

#[cfg(test)]
#[path = "tests/fig_text_flow_tests.rs"]
mod fig_text_flow_tests;

#[cfg(test)]
#[path = "tests/wave_b1_regressions.rs"]
mod wave_b1_regressions;

#[cfg(test)]
#[path = "tests/issues_2150_2223_regressions.rs"]
mod issues_2150_2223_regressions;

#[cfg(test)]
#[path = "tests/ending_truncation_tests.rs"]
mod ending_truncation_tests;

#[cfg(test)]
#[path = "tests/typography_boundary_tests.rs"]
mod typography_boundary_tests;

#[cfg(test)]
#[path = "tests/typography_advanced_tests.rs"]
mod typography_advanced_tests;

#[cfg(test)]
#[path = "tests/fallback_1263_tests.rs"]
mod fallback_1263_tests;
