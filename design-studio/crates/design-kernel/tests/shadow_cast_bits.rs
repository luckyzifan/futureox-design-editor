use futureox_design_kernel::renderer::{Engine, RenderOptions};
use sha2::{Digest, Sha256};

fn render(zoom: f64, opacity: f64, width: usize, height: usize, padding: usize) -> Vec<u8> {
    let mut engine = Engine::new();
    let doc = format!(
        r###"{{
            "schemaVersion":5,"id":"d","name":"shadow",
            "pages":[{{"id":"p","name":"p","children":["a"],"background":"#ffffff"}}],
            "nodes":{{
              "a":{{"id":"a","kind":"rectangle","name":"card","transform":[1,0,0,1,8,6],
                "width":180,"height":120,"radii":[18,18,18,18],
                "fills":[{{"kind":"solid","color":"#808080","opacity":{opacity}}}],
                "effects":[{{"kind":"shadow","radius":8,"x":2,"y":3,"spread":0,"color":"#204060","opacity":0.85}}]}}
            }}
        }}"###
    );
    engine.load_document(&doc).unwrap();
    let options: RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId":"p","width":width,"height":height,"transparent":true,
        "rasterProfile":"analytic","view":{"zoom":zoom,"x":4 + padding,"y":3 + padding}
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

#[test]
fn direct_box_cast_matches_the_certified_shadow_frames() {
    const WIDTH: usize = 160;
    const HEIGHT: usize = 120;
    const FULL_WIDTH: usize = 928;
    const FULL_HEIGHT: usize = 704;
    const PADDING: usize = 128;

    // Replayed at 000933c79 on a canvas containing the complete shadow.
    // Crop that output at the same device-pixel phase, then apply the #1483
    // rule for transparent RGB. The small render must retain offscreen taps.
    for (zoom, opacity, expected) in [
        (
            1.0,
            1.0,
            "5a6e2a940f392f06caad864f51ccd9ba57ecf65a623ac3d8232918c4063fe483",
        ),
        (
            3.2,
            1.0,
            "6b63dc28d60a6e04c7f2252c9152f5c7d457d0c5148475bf73a652ced978d349",
        ),
        (
            1.0,
            0.35,
            "b8c84f998b5ab1df5e3005bf8c512b9d5253b4b463a27f135f58f68f0c28d9d2",
        ),
        (
            3.2,
            0.35,
            "57e0a22f9bb20a244a3d68ba158133dc5b34c56ecbf7ed3a8e7802547d3b41eb",
        ),
        (
            1.0,
            0.08,
            "3d81f88ebc1d3b6fcba2cdb062c74a20a0dec46064f0568d2bbf279a6dc130a6",
        ),
        (
            3.2,
            0.08,
            "16bc4939a58dc78e52d30209bccdffc582a0fcae4c82f422059b84922d9a9d41",
        ),
    ] {
        let actual = render(zoom, opacity, WIDTH, HEIGHT, 0);
        let full = render(zoom, opacity, FULL_WIDTH, FULL_HEIGHT, PADDING);
        let mut cropped = Vec::with_capacity(WIDTH * HEIGHT * 4);
        for row in full.chunks_exact(FULL_WIDTH * 4).skip(PADDING).take(HEIGHT) {
            cropped.extend_from_slice(&row[PADDING * 4..(PADDING + WIDTH) * 4]);
        }
        assert!(
            actual == cropped,
            "zoom {zoom}, opacity {opacity}: clipped shadow differs from the full image"
        );
        let digest = Sha256::digest(&cropped);
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, expected, "zoom {zoom}, opacity {opacity}");
    }
}
