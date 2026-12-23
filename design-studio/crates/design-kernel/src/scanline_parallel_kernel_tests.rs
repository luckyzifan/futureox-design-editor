#[cfg(test)]
mod scanline_parallel_kernel_tests {
    use crate::blend::{Pixel, Surface};
    use crate::math::Rect;
    use crate::scanline_parallel::ForceSerial;
    use base64::Engine as _;

    #[test]
    fn parallel_box_blur_matches_serial_scanlines() {
        let rect = Rect::new(-4, 7, 640, 420);
        let mut surface = Surface::new(rect).unwrap();
        for (index, pixel) in surface.pixels.iter_mut().enumerate() {
            let value = ((index * 17) % 251) as f32 / 255.;
            *pixel = Pixel([
                value,
                1. - value,
                0.25,
                if index % 11 == 0 { 0. } else { 1. },
            ]);
        }
        let parallel = crate::effects::blur(&surface, 6.5).unwrap();
        let _serial = ForceSerial::new();
        let serial = crate::effects::blur(&surface, 6.5).unwrap();
        assert_eq!(parallel.pixels, serial.pixels);
    }

    #[test]
    fn parallel_present_matches_serial_pixels() {
        let document = r##"{"schemaVersion":1,"id":"scan","name":"scan","pages":[{"id":"p","name":"p","children":["grad","solid","blur"],"background":"#efeae2"}],"nodes":{"grad":{"id":"grad","kind":"rectangle","width":700,"height":460,"transform":[1,0,0,1,-30,-20],"opacity":0.9,"fills":[{"kind":"linear","color":"#ffffff","angle":28,"stops":[{"offset":0,"color":"#14325c"},{"offset":0.45,"color":"#e8d7a2"},{"offset":1,"color":"#9c2f2f"}]}]},"solid":{"id":"solid","kind":"ellipse","width":520,"height":340,"transform":[1,0,0,1,60,40],"fills":[{"kind":"solid","color":"#2f9d72","opacity":0.55}]},"blur":{"id":"blur","kind":"rectangle","width":360,"height":240,"transform":[1,0,0,1,90,70],"fills":[{"kind":"solid","color":"#ffffff","opacity":0.8}],"effects":[{"kind":"background-blur","radius":7,"color":"#000000"}]}}}"##;
        let mut engine = crate::Engine::new();
        engine.load_document(document).expect("document");
        let options: crate::RenderOptions = serde_json::from_str(
            r#"{"pageId":"p","width":640,"height":420,"view":{"x":0,"y":0,"zoom":1},"transparent":false,"grid":false,"rasterProfile":"analytic"}"#,
        )
        .unwrap();
        let parallel = engine.render_unretained(&options).expect("parallel");
        let _serial = ForceSerial::new();
        let serial = engine.render_unretained(&options).expect("serial");
        assert_eq!(parallel, serial);
    }

    fn bitmap_uri(width: u32, height: u32) -> String {
        let mut buffer = Vec::new();
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_fn(width, height, |x, y| {
            image::Rgba([
                (x * 7 + y * 3) as u8,
                (x * 5 + 255 - (y * 11 % 256)) as u8,
                ((x ^ y) * 3) as u8,
                if (x / 5 + y / 5) % 2 == 0 { 255 } else { 96 },
            ])
        }))
        .write_to(
            &mut std::io::Cursor::new(&mut buffer),
            image::ImageFormat::Png,
        )
        .unwrap();
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(buffer)
        )
    }

    /// Three decoded bitmaps in a 1200×700 viewport. Each is 1200×420 and
    /// starts 140 rows lower than the one before it, so every paint area clears
    /// the helper-band threshold and no bitmap hides the one below it: a 2×
    /// footprint, a rotated magnification with a blend mode, and an adjusted
    /// half-scale fill. None qualifies for the separable plain-image path.
    fn bitmap_bands_document() -> String {
        let half = bitmap_uri(2400, 840);
        let magnified = bitmap_uri(96, 64);
        let adjusted = bitmap_uri(2400, 840);
        serde_json::json!({
            "schemaVersion": 13, "id": "bands", "name": "bands",
            "pages": [{
                "id": "p", "name": "p", "background": "#203040",
                "children": ["back", "half", "rotated", "adjusted"]
            }],
            "nodes": {
                "back": {
                    "id": "back", "kind": "rectangle", "width": 1200, "height": 700,
                    "fills": [{"kind": "linear", "color": "#ffffff", "angle": 30, "stops": [
                        {"offset": 0, "color": "#e6d2a8"}, {"offset": 1, "color": "#2c5f8a"}
                    ]}]
                },
                "half": {
                    "id": "half", "kind": "rectangle", "width": 1200, "height": 420,
                    "fills": [{"kind": "image", "color": "#000000", "image": half, "fit": "stretch"}]
                },
                "rotated": {
                    "id": "rotated", "kind": "rectangle", "width": 1200, "height": 420,
                    "transform": [0.997564, 0.069756, -0.069756, 0.997564, 6.5, 140.25],
                    "fills": [{
                        "kind": "image", "color": "#000000", "image": magnified,
                        "fit": "stretch", "opacity": 0.6, "blend": "multiply"
                    }]
                },
                "adjusted": {
                    "id": "adjusted", "kind": "rectangle", "width": 1200, "height": 420,
                    "transform": [1, 0, 0, 1, 1.5, 280.75],
                    "fills": [{
                        "kind": "image", "color": "#000000", "image": adjusted,
                        "fit": "cover", "adjust": {"exposure": 0.2, "contrast": -0.15, "color": 0.3}
                    }]
                }
            }
        })
        .to_string()
    }

    #[test]
    fn parallel_decoded_bitmap_bands_match_serial_pixels() {
        let document = bitmap_bands_document();
        // One host without helpers compares the per-pixel loop with itself.
        let banded = crate::scanline_parallel::worth(1200 * 420, 420);
        for profile in ["analytic", "figma", "figmaSoftware"] {
            let options: crate::RenderOptions = serde_json::from_str(&format!(
                r#"{{"pageId":"p","width":1200,"height":700,"view":{{"x":0,"y":0,"zoom":1}},"transparent":false,"grid":false,"rasterProfile":"{profile}"}}"#
            ))
            .unwrap();
            let mut engine = crate::Engine::new();
            engine.load_document(&document).expect("document");
            let parallel = engine.render_unretained(&options).expect("parallel");
            let _serial = ForceSerial::new();
            let serial = engine.render_unretained(&options).expect("serial");
            assert_eq!(parallel, serial, "{profile}");
            assert_eq!(parallel.len(), 1200 * 700 * 4);
            assert!(
                parallel
                    .chunks(4)
                    .any(|pixel| pixel != [32u8, 48, 64, 255].as_slice()),
                "{profile}: the bitmaps did not paint"
            );
        }
        if !banded {
            eprintln!("scanline helpers are unavailable on this host");
        }
    }
}
