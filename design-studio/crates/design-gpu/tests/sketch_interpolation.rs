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
