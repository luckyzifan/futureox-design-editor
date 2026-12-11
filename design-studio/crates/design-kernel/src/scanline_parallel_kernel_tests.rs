#[cfg(test)]
mod scanline_parallel_kernel_tests {
    use crate::blend::{Pixel, Surface};
    use crate::math::Rect;
    use crate::scanline_parallel::ForceSerial;

    #[test]
    fn parallel_box_blur_matches_serial_scanlines() {
        let rect = Rect::new(-4, 7, 640, 420);
        let mut surface = Surface::new(rect).unwrap();
        for (index, pixel) in surface.pixels.iter_mut().enumerate() {
            let value = ((index * 17) % 251) as f32 / 255.;
            *pixel = Pixel([value, 1. - value, 0.25, if index % 11 == 0 { 0. } else { 1. }]);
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
}
