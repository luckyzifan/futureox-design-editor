use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn oklab_and_oklch_match_cpu_across_the_ramp() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for interpolation in ["oklab", "oklch"] {
        for kind in ["linear", "radial", "angular"] {
            let mut engine = Engine::new();
            let doc = json!({"schemaVersion":38,"id":"doc","name":"Colors",
                "pages":[{"id":"p","name":"P","background":"#ffffff","children":["r"]}],
                "nodes":{"r":{"id":"r","kind":"rectangle","width":48,"height":48,
                    "fills":[{"kind":kind,"color":"#ff0000","colorInterpolation":interpolation,
                        "stops":[{"offset":0,"color":"#ff0000"},{"offset":1,"color":"#0000ff"}]}]}}
            });
            engine.load_document(&doc.to_string()).unwrap();
            let options: RenderOptions = serde_json::from_value(json!({
                "pageId":"p","width":48,"height":48,"view":{"x":0,"y":0,"zoom":1},
                "rasterProfile":"analytic", "transparent":true
            }))
            .unwrap();
            let scene = engine.compile_gpu(&options).unwrap();
            let cpu = engine.render(&options).unwrap();
            let rendered = gpu.render(&scene).unwrap();
            assert_eq!(rendered.rgba.len(), cpu.len());
            let max = cpu
                .iter()
                .zip(&rendered.rgba)
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            eprintln!("{kind} {interpolation} CPU/GPU maximum absolute RGBA difference: {max}");
            assert!(max <= 1, "{kind} {interpolation} CPU/GPU mismatch");
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn progressive_alpha_masks_match_cpu_for_shapes_and_clipped_frames() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for radial in [false, true] {
        let mut engine = Engine::new();
        let mut doc = json!({"schemaVersion":38,"id":"doc","name":"Fade",
          "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["root"]}],
          "nodes":{"root":{"id":"root","kind":"frame","width":48,"height":48,"clip":true,"children":["child"],
              "sketchFade":{"enabled":true,"radial":radial,"from":[if radial {0.5}else{0.},0.5],"to":[1,0.5],
                  "ellipse":1,"stops":[{"position":0,"alpha":1},{"position":1,"alpha":0}]}},
            "child":{"id":"child","kind":"rectangle","width":48,"height":48,"fills":[{"kind":"solid","color":"#ff0000"}]}}});
        for target in ["root", "child"] {
            if target == "child" {
                let fade = doc["nodes"]["root"]
                    .as_object_mut()
                    .unwrap()
                    .remove("sketchFade")
                    .unwrap();
                doc["nodes"]["child"]["sketchFade"] = fade;
            }
            engine.load_document(&doc.to_string()).unwrap();
            let options = serde_json::from_value(json!({"pageId":"p","width":48,"height":48,
                "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic","transparent":true}))
            .unwrap();
            let scene = engine.compile_gpu(&options).unwrap();
            let cpu = engine.render(&options).unwrap();
            let pixels = gpu.render(&scene).unwrap().rgba;
            assert_eq!(pixels.len(), cpu.len());
            let max = cpu
                .iter()
                .zip(&pixels)
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            eprintln!("Fade {target} radial={radial} CPU/GPU maximum RGBA difference: {max}");
            assert!(pixels[(24 * 48 + 47) * 4 + 3] < 16);
            assert!(max <= 1);
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn fade_preserves_shadow_and_backdrop_dependencies() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut engine = Engine::new();
    let doc = json!({"schemaVersion":38,"id":"doc","name":"Fade on blur",
    "pages":[{"id":"p","name":"P","background":"#ffffff","children":["left","right","r"]}],
    "nodes":{
        "left":{"id":"left","kind":"rectangle","width":32,"height":64,"fills":[{"kind":"solid","color":"#ff0000"}]},
        "right":{"id":"right","kind":"rectangle","width":32,"height":64,"transform":[1,0,0,1,32,0],
            "fills":[{"kind":"solid","color":"#0000ff"}]},
        "r":{"id":"r","kind":"rectangle","width":48,"height":36,"transform":[1,0,0,1,8,8],
            "sketchFade":{"enabled":true,"radial":false,"from":[0,0.5],"to":[1,0.5],"ellipse":0,
                "stops":[{"position":0,"alpha":1},{"position":1,"alpha":0}]}}
    }});
    let options: RenderOptions =
        serde_json::from_value(json!({"pageId":"p","width":64,"height":64,
        "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic","transparent":true}))
        .unwrap();
    for backdrop in [false, true] {
        let mut subject = doc.clone();
        if backdrop {
            subject["nodes"]["r"]["effects"] = json!([{"kind":"background-blur","sketchBackdrop":true,"radius":4,"color":"#000000"}]);
        } else {
            subject["nodes"]["r"]["fills"] = json!([{"kind":"solid","color":"#ffffff"}]);
            subject["nodes"]["r"]["effects"] =
                json!([{"kind":"shadow","radius":0,"x":-6,"y":8,"opacity":1,"color":"#000000"}]);
        }
        engine.load_document(&subject.to_string()).unwrap();
        let scene = engine.compile_gpu(&options).unwrap();
        let cpu = engine.render(&options).unwrap();
        let actual = gpu.render(&scene).unwrap().rgba;
        let max = cpu
            .iter()
            .zip(&actual)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        eprintln!("Fade backdrop={backdrop} CPU vs GPU maxChannel={max}");
        assert!(max <= 1);
        if backdrop {
            assert!(
                (8..110).contains(&actual[(24 * 64 + 32) * 4]),
                "red spreads onto blue under the fade"
            );
        } else {
            assert!(actual[(24 * 64 + 4) * 4] < 8, "outer shadow is not clipped");
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn managed_multistop_gradients_retain_hdr_and_transparent_color() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut engine = Engine::new();
    for mode in ["rgb", "oklab", "oklch"] {
        let doc = json!({"schemaVersion":38,"id":"doc","name":"Colors",
        "colorManagement":{"documentSpace":"display-p3","compositingSpace":"display-p3",
            "referenceWhiteNits":203,"peakLuminanceNits":1000},
        "pages":[{"id":"p","name":"P","background":"#ffffff","children":["r"]}],
        "nodes":{"r":{"id":"r","kind":"rectangle","width":64,"height":48,
            "fills":[{"kind":"linear","color":"#000000","colorInterpolation":mode,
                "transform":[1,0,0,1,0,0],"stops":[
                  {"offset":0,"color":"color(display-p3 0.5 1 0 / 0)"},
                  {"offset":0.5,"color":"color(display-p3 1.75 -0.125 0.25 / 1)"},
                  {"offset":1,"color":"color(display-p3 0.15 0 1 / 0.5)"}
              ]}]}}});
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":64,"height":48,
            "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic","transparent":true}))
            .unwrap();
        let cpu = engine.render_linear(&options).unwrap();
        let scene = engine.compile_gpu(&options).unwrap();
        let rgba = gpu.render(&scene).unwrap().linear.unwrap();
        assert_eq!(cpu.len() * 4, rgba.len());
        let at = (24 * 64 + 32) * 4;
        assert!(
            rgba[at] > 1.5 && rgba[at + 1] < 0. && rgba[at + 3] > 0.9,
            "{mode}: {:?}",
            &rgba[at..at + 4]
        );
        let mut max = 0f32;
        let mut different = 0;
        for (a, b) in cpu.iter().flat_map(|p| p.0).zip(rgba) {
            assert!(a.is_finite() && b.is_finite());
            different += usize::from(a.to_bits() != b.to_bits());
            max = max.max((a - b).abs());
        }
        eprintln!("P3/HDR {mode}: different float words {different}, max delta {max}");
        // This tests colors and extended range with the existing shader
        // operator. It is not a bit-equality or HDR display certificate.
        assert!(max < 0.00003);
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn nested_alpha_and_shape_mask_fades_match_on_metal() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut engine = Engine::new();
    let mut doc = json!({"schemaVersion":38,"id":"d","name":"Alpha",
        "pages":[{"id":"p","name":"P","background":"#ffffff","children":["mask","ink"]}],
        "nodes":{"mask":{"id":"mask","kind":"rectangle","width":48,"height":48,
            "mask":true,"maskType":"alpha","maskChain":"start","fills":[{"kind":"solid","color":"#ff0000"}],
            "sketchFade":{"enabled":true,"radial":false,"from":[0,0.5],"to":[1,0.5],"ellipse":0,
                "stops":[{"position":0,"alpha":1},{"position":1,"alpha":0}]}},
            "ink":{"id":"ink","kind":"rectangle","width":40,"height":40,"transform":[1,0,0,1,4,4],
            "fills":[{"kind":"solid","color":"#0000ff"}]}}});
    engine.load_document(&doc.to_string()).unwrap();
    let options = serde_json::from_value(json!({"pageId":"p","width":48,"height":48,
        "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic","transparent":true}))
    .unwrap();
    let expected = engine.render(&options).unwrap();
    let rendered = gpu
        .render(&engine.compile_gpu(&options).unwrap())
        .unwrap()
        .rgba;
    assert_eq!(rendered[3], 0);
    assert!(rendered[(24 * 48 + 24) * 4 + 3].abs_diff(125) <= 2);
    assert_eq!(rendered, expected);

    doc["nodes"]["mask"]["maskType"] = json!("shape");
    doc["nodes"]["mask"]["opacity"] = json!(0.6);
    doc["nodes"]["ink"]["opacity"] = json!(0.5);
    engine.load_document(&doc.to_string()).unwrap();
    let expected = engine.render(&options).unwrap();
    let rendered = gpu
        .render(&engine.compile_gpu(&options).unwrap())
        .unwrap()
        .rgba;
    // #5887: uniform layer opacity (0.6) multiplies the progressive Fade ramp
    // once across the completed mask interval, matching CPU bit-for-bit.
    assert!(
        rendered[3].abs_diff(153) <= 2,
        "shape underpaint with 0.6 uniform opacity: got {}",
        rendered[3]
    );
    assert!(
        rendered[(24 * 48 + 24) * 4 + 3].abs_diff(76) <= 2,
        "mask applied once with 0.6 uniform opacity: got {}",
        rendered[(24 * 48 + 24) * 4 + 3]
    );
    assert_eq!(rendered, expected);

    doc["pages"][0]["children"] = json!(["paper","mask","ink"]);
    doc["nodes"]["paper"] = json!({"id":"paper","kind":"rectangle","width":48,"height":48,
        "opacity":0.8,"fills":[{"kind":"solid","color":"#3dba5e"}]});
    for (kind, blend, sibling) in [("shape", "multiply", "normal"),
        ("alpha", "overlay", "normal"), ("shape", "normal", "screen")] {
        doc["nodes"]["mask"]["maskType"] = json!(kind);
        doc["nodes"]["mask"]["blend"] = json!(blend);
        doc["nodes"]["ink"]["blend"] = json!(sibling);
        engine.load_document(&doc.to_string()).unwrap();
        let expected = engine.render(&options).unwrap();
        let rendered = gpu.render(&engine.compile_gpu(&options).unwrap()).unwrap().rgba;
        let max = expected.iter().zip(rendered).map(|(a,b)| a.abs_diff(b)).max().unwrap();
        eprintln!("{kind} mask {blend}/{sibling} Metal vs CPU max RGBA {max}");
        assert!(max <= 2);
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a GPU host")]
async fn metal_preserves_the_single_coverage_of_rotated_mask_edges() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut engine = Engine::new();
    let (s, c) = (-21f64).to_radians().sin_cos();
    let doc = json!({"schemaVersion":38,"id":"d","name":"Rotated",
        "pages":[{"id":"p","name":"P","background":"#ffffff","children":["mask","ink"]}],
        "nodes":{"mask":{"id":"mask","kind":"rectangle","width":48,"height":48,"radii":[6,6,6,6],
            "transform":[c,s,-s,c,32.-24.*c+24.*s,32.-24.*c-24.*s],
            "mask":true,"maskType":"shape","maskChain":"start","fills":[{"kind":"solid","color":"#ff0000"}],
            "sketchFade":{"enabled":true,"radial":false,"from":[0,0.5],"to":[1,0.5],"ellipse":0,
                "stops":[{"position":0,"alpha":1},{"position":1,"alpha":0}]}},
            "ink":{"id":"ink","kind":"rectangle","width":64,"height":24,"transform":[1,0,0,1,0,12],
            "fills":[{"kind":"solid","color":"#0000ff"}]}}});
    engine.load_document(&doc.to_string()).unwrap();
    for scale in [1, 2, 4] {
        let options =
            serde_json::from_value(json!({"pageId":"p","width":64*scale,"height":64*scale,
            "view":{"x":0,"y":0,"zoom":scale},"rasterProfile":"analytic","transparent":true}))
            .unwrap();
        let expected = engine.render(&options).unwrap();
        let actual = gpu
            .render(&engine.compile_gpu(&options).unwrap())
            .unwrap()
            .rgba;
        let max = expected
            .iter()
            .zip(&actual)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        eprintln!("rotated mask {scale}x Metal vs CPU max RGBA {max}");
        assert!(max <= 2);
        if scale == 1 {
            let edge = 4 * (27 * 64 + 4);
            assert!(actual[edge] == 0 && actual[edge + 3].abs_diff(110) <= 2);
        }
    }
}
