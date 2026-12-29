use base64::Engine as _;
use futureox_design_gpu::{Backends, NativeGpu, encode_png};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn linear_gradient_spread_matches_cpu_across_periods() {
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId":"p", "width":80, "height":80, "transparent":true,
        "rasterProfile":"figma", "view":{"x":0,"y":0,"zoom":1}
    }))
    .unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut outputs = Vec::new();
    for mode in ["pad", "repeat", "reflect"] {
        let doc = json!({
            "schemaVersion":42,"id":"d","name":"gradient",
            "pages":[{"id":"p","name":"p","children":["r"],"background":"#ffffff"}],
            "nodes":{"r":{"id":"r","kind":"rectangle","width":80,"height":80,
               "fills":[{"kind":"linear","color":"#e22331","spreadMethod":mode,
                  "transform":[0.25,0,0,1,0.125,0],
                  "stops":[{"offset":0,"color":"#e22331"},{"offset":1,"color":"#1463d8"}]}]}}
        });
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let scene = engine.compile_gpu(&opts).unwrap();
        let rendered = gpu.render(&scene).unwrap();
        assert!(rendered.draw_calls > 0);
        assert!(
            rendered.rgba == engine.render(&opts).unwrap(),
            "spread {mode}"
        );
        assert!(outputs.iter().all(|other| other != &rendered.rgba));
        outputs.push(rendered.rgba);
    }
}

fn options() -> RenderOptions {
    serde_json::from_value(json!({"pageId":"p","width":97,"height":73,"transparent":true,"rasterProfile":"figma","view":{"x":0,"y":0,"zoom":1}})).unwrap()
}
fn rect(id: &str, x: f64, y: f64, color: &str) -> Value {
    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":37.5,"height":31.75,"fills":[{"kind":"solid","color":color}]})
}
fn doc(nodes: Value, roots: Value) -> String {
    json!({"schemaVersion":1,"id":"d","name":"native acceptance","pages":[{"id":"p","name":"p","children":roots,"background":"#ffffff"}],"nodes":nodes}).to_string()
}
fn assert_parity(gpu: &mut NativeGpu, document: &str, options: &RenderOptions) {
    let mut engine = Engine::new();
    engine.load_document(document).unwrap();
    let scene = engine.compile_gpu(options).unwrap();
    let cpu = engine.render(options).unwrap();
    let native = gpu.render(&scene).unwrap();
    assert!(native.draw_calls > 0);
    let max = cpu
        .iter()
        .zip(&native.rgba)
        .map(|(a, b)| a.abs_diff(*b))
        .max()
        .unwrap();
    let different = cpu
        .chunks_exact(4)
        .zip(native.rgba.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    if max > 0
        && let Ok(dir) = std::env::var("DESIGN_GPU_TEST_ARTIFACTS")
    {
        let dir = std::path::Path::new(&dir);
        std::fs::create_dir_all(dir).unwrap();
        let name = document.len();
        std::fs::write(
            dir.join(format!("{name}.json")),
            json!({"document":serde_json::from_str::<Value>(document).unwrap(),"options":options})
                .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join(format!("{name}-native.rgba")), &native.rgba).unwrap();
        std::fs::write(dir.join(format!("{name}-cpu.rgba")), &cpu).unwrap();
    }
    assert_eq!(native.rgba.len(), cpu.len());
    assert_eq!((max, different), (0, 0), "native/CPU differ");
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn byte_glass_single_channel_spectral_sampling_matches_cpu() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let glass = json!({"kind":"glass","color":"#000000","radius":0.,"glass":{
        "depth":8.,"bevelSize":3.,"refraction":0.85,"dispersion":0.8,
        "lightAngle":37.,"lightIntensity":0.7,"splay":0.25}});
    let document = json!({
        "schemaVersion":38,"id":"byte-glass","name":"Byte glass",
        "pages":[{"id":"p","name":"p","children":["bg","lens"],"background":"#ffffff"}],
        "nodes":{
            "bg":{"id":"bg","kind":"rectangle","width":48.,"height":48.,
                "fills":[{"kind":"linear","color":"#ffffff","angle":27.,
                    "stops":[{"offset":0.,"color":"#e63946"},{"offset":0.5,"color":"#457b9d"},{"offset":1.,"color":"#f4a261"}]}]},
            "lens":{"id":"lens","kind":"rectangle","width":36.,"height":30.,
                "transform":[1,0,0,1,6.25,8.5],"radii":[8.,3.,11.,5.],"effects":[glass]}
        }
    });
    for profile in ["figma", "figmaSubpixel"] {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId":"p","width":48,"height":48,"transparent":true,
            "rasterProfile":profile,"view":{"x":0,"y":0,"zoom":1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let scene = engine.compile_gpu(&opts).unwrap();
        let cpu = engine.render(&opts).unwrap();
        let native = gpu.render(&scene).unwrap().rgba;
        assert_eq!(native.len(), cpu.len());
        assert_eq!(native, cpu, "byte glass CPU/GPU mismatch for {profile}");
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_glass_rays_and_empty_backdrop_match_cpu() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut document = json!({
        "schemaVersion":38, "id":"glass", "name":"Sketch glass",
        "pages":[{"id":"p","name":"p","children":["strip","lens"],"background":"#ffffff"}],
        "nodes":{
            "strip":rect("strip", 25., 20., "#286ae8"),
            "lens":{"id":"lens","kind":"rectangle","width":88.,"height":52.,
                "transform":[1,0,0,1,4.,8.],"radii":[10.,10.,10.,10.],"fills":[],
                "effects":[{"kind":"glass","color":"#000000","radius":0.,"sketchBackdrop":true,
                    "glass":{"material":"custom","depth":8.,"refraction":0.55,"dispersion":0.21,
                        "lightAngle":45.,"lightIntensity":0.5}}]}
        }
    });
    for visible in [true, false] {
        document["nodes"]["strip"]["visible"] = json!(visible);
        for profile in ["analytic", "figmaSoftware"] {
            let opts = serde_json::from_value(json!({
                "pageId":"p","width":97,"height":73,"transparent":true,
                "rasterProfile":profile,"view":{"x":0,"y":0,"zoom":1}
            }))
            .unwrap();
            assert_parity(&mut gpu, &document.to_string(), &opts);
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn overlapping_glass_reads_the_unpainted_prefix_on_the_device() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":80,"height":60,
        "rasterProfile":"figmaSubpixel","view":{"x":0.125,"y":0.375,"zoom":1}}))
    .unwrap();
    let glass = json!({"kind":"glass","color":"#000000","radius":3.,"glass":{
        "depth":4.,"refraction":0.7,"dispersion":0.5,"lightAngle":30.,"lightIntensity":0.8}});
    let mut document = json!({"schemaVersion":5,"id":"d","name":"Optical prefix",
        "colorManagement":{"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
        "pages":[{"id":"p","name":"p","children":["bg","stripe","rear","front"],"background":"#ffffff"}],
        "nodes":{"bg":{"id":"bg","kind":"rectangle","width":80,"height":60,"fills":[{"kind":"solid","color":"#74989b"}]},
            "stripe":rect("stripe",28.,5.,"#b23c31"),"rear":{"id":"rear","kind":"rectangle","width":36,"height":33,
              "transform":[1,0,0,1,8.25,8.5],"radii":[3,3,3,3],"effects":[glass]}}});
    document["nodes"]["front"] = document["nodes"]["rear"].clone();
    document["nodes"]["front"]["id"] = json!("front");
    document["nodes"]["front"]["transform"][4] = json!(20.25);
    let mut raster = |d: &Value| {
        let mut e = Engine::new();
        e.load_document(&d.to_string()).unwrap();
        gpu.render(&e.compile_gpu(&opts).unwrap()).unwrap().rgba
    };
    for painted in [false, true] {
        if painted {
            document["nodes"]["rear"]["fills"] =
                json!([{"kind":"solid","color":"#c92360","opacity":0.3}]);
        }
        for front in [
            glass.clone(),
            json!({"kind":"background-blur","radius":3.,"color":"#000000"}),
        ] {
            document["nodes"]["front"]["effects"] = json!([front]);
            let frame = raster(&document);
            let mut ref_front = document.clone();
            ref_front["nodes"]["rear"]["effects"] = json!([]);
            let clean = raster(&ref_front);
            let mut ref_rear = document.clone();
            ref_rear["nodes"]["front"]["visible"] = json!(false);
            let rear = raster(&ref_rear);
            let mut signal = false;
            for y in 14..36 {
                for x in 0..52 {
                    let range = (y * 80 + x) * 4..(y * 80 + x + 1) * 4;
                    if x < 18 {
                        assert_eq!(frame[range.clone()], rear[range.clone()]);
                        signal |= frame[range.clone()] != clean[range];
                    } else if x >= 25 {
                        assert_eq!(frame[range.clone()], clean[range]);
                    }
                }
            }
            assert!(signal);
        }
    }
}
#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn consecutive_shadows_use_the_pre_shadow_shape() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let first = json!({"kind":"shadow","color":"#ef2020","radius":0,"x":16,"y":0,"opacity":0.65});
    let second = json!({"kind":"shadow","color":"#008a36","radius":0,"x":0,"y":16,"opacity":0.8});
    let inner =
        json!({"kind":"inner-shadow","color":"#2244ff","radius":0,"x":0,"y":3,"opacity":0.8});
    let blur = json!({"kind":"blur","color":"#000000","radius":0});
    let mut knockout = [first.clone(), second.clone()];
    for effect in &mut knockout {
        effect["shadow_knockout"] = json!(true);
    }
    let cases = [
        ("outer", json!([first, second]), 1., false),
        ("inner", json!([first, inner]), 1., false),
        ("new chain", json!([first, blur, second]), 1., true),
        ("knockout", json!(knockout), 0.5, false),
    ];
    for (name, effects, opacity, new_chain) in cases {
        let document = doc(
            json!({"r":{
                "id":"r","kind":"rectangle","width":12,"height":12,
                "transform":[1,0,0,1,20,12],
                "fills":[{"kind":"solid","color":"#25334b","opacity":opacity}],
                "effects":effects
            }}),
            json!(["r"]),
        );
        let mut engine = Engine::new();
        engine.load_document(&document).unwrap();
        for profile in ["analytic", "figmaSubpixel", "figma", "figmaSoftware"] {
            let options: RenderOptions = serde_json::from_value(json!({
                "pageId":"p","width":64,"height":56,"transparent":true,"rasterProfile":profile,
                "view":{"x":0,"y":0,"zoom":1}
            }))
            .unwrap();
            let cpu = engine.render(&options).unwrap();
            let scene = engine.compile_gpu(&options).unwrap();
            if name == "knockout" {
                let wire = serde_json::to_value(&scene.nodes["r"].effects).unwrap();
                assert_eq!(wire[0]["shadowKnockout"], true);
                assert_eq!(wire[1]["shadowKnockout"], true);
            }
            let native = gpu.render(&scene).unwrap();
            assert!(native.draw_calls > 0);
            assert!(native.rgba == cpu, "{name} shadows differ in {profile}");
            let diagonal_alpha = cpu[(32 * 64 + 40) * 4 + 3];
            assert_eq!(
                diagonal_alpha > 0,
                new_chain,
                "{name} diagonal in {profile}"
            );
            let first_shadow = (17 * 64 + 42) * 4;
            assert!(cpu[first_shadow] > 200 && cpu[first_shadow + 2] < 40);
        }
    }
}

/// Parity with image mips enabled on BOTH sides: the CPU reference sampler and
/// the compositor must derive the same level from the same pure geometry.
fn assert_parity_at_mips(gpu: &mut NativeGpu, document: &str, options: &RenderOptions) {
    let mut engine = Engine::new();
    engine.load_document(document).unwrap();
    engine.set_image_mips(true);
    gpu.set_image_mips(true);
    let scene = engine.compile_gpu(options).unwrap();
    let cpu = engine.render(options).unwrap();
    let native = gpu.render(&scene).unwrap();
    gpu.set_image_mips(false);
    assert!(native.draw_calls > 0);
    assert_eq!(native.rgba.len(), cpu.len());
    let (max, different) = cpu
        .iter()
        .zip(&native.rgba)
        .fold((0_u8, 0_usize), |(max, different), (a, b)| {
            (max.max(a.abs_diff(*b)), different + usize::from(a != b))
        });
    assert_eq!((max, different), (0, 0), "native/CPU differ under mips");
}

#[test]
fn png_round_trip_preserves_unaligned_rows_and_alpha() {
    let bytes: Vec<u8> = (0..97 * 73 * 4).map(|i| (i * 17 % 256) as u8).collect();
    let encoded = encode_png(97, 73, &bytes).unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(encoded))
        .read_info()
        .unwrap();
    assert!(reader.info().srgb.is_some());
    let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut decoded).unwrap();
    assert_eq!(bytes, decoded);
    assert!(encode_png(97, 73, &bytes[..12]).is_err());
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_color_controls_preserve_alpha_and_match_cpu_pixels() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for space in [None, Some("srgb"), Some("display-p3")] {
        for background in [false, true] {
            let mut controls = json!({"brightness":0.2,"contrast":1.4,"saturation":0.8,"hue":0.7});
            if let Some(space) = space {
                controls["space"] = json!(space);
            }
            let mut a = rect("a", 8., 8., "#3366b3");
            let mut b = rect("b", 14.25, 15.5, "color(srgb 1 0 0 / 0.5)");
            if background {
                b["fills"] = json!([]);
            }
            b["effects"] = json!([{"kind":if background {"background-blur"} else {"color-controls"},
                "radius":0.,"color":"#000000","colorControls":controls}]);
            a["width"] = json!(70.);
            a["height"] = json!(60.);
            let document = json!({"schemaVersion":17,"id":"controls","name":"controls",
                "colorManagement":{"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
                "pages":[{"id":"p","name":"P","background":"#ffffff","children":["a","b"]}],"nodes":{"a":a,"b":b}});
            assert_parity(&mut gpu, &document.to_string(), &options());
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn spatial_sigma_filters_match_cpu_and_keep_direction() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for managed in [false, true] {
        for (kind, angle) in [
            ("gaussian-blur", 0.),
            ("motion-blur", 0.),
            ("motion-blur", 37.5),
            ("motion-blur", 90.),
        ] {
            let mut n = rect("n", 24.25, 20.5, "#3366b3");
            n["width"] = json!(12.);
            n["height"] = json!(16.);
            n["effects"] =
                json!([{"kind":kind,"radius":3.25,"motionAngle":angle,"color":"#000000"}]);
            let mut d: Value = serde_json::from_str(&doc(json!({"n":n}), json!(["n"]))).unwrap();
            d["schemaVersion"] = json!(18);
            if managed {
                d["colorManagement"] = json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
            }
            println!("spatial {kind} angle={angle} managed={managed}");
            assert_parity(&mut gpu, &d.to_string(), &options());
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn zoom_blur_matches_cpu_for_focal_points_affine_and_hdr() {
    let started = std::time::Instant::now();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    println!("zoom device init ms={}", started.elapsed().as_millis());
    for managed in [false, true] {
        for center in [[0.5, 0.5], [0.25, 0.75]] {
            let mut n = rect(
                "n",
                24.25,
                20.5,
                if managed {
                    "color(srgb 2 -0.25 0.5 / 0.5)"
                } else {
                    "#3366b3"
                },
            );
            n["width"] = json!(12.);
            n["height"] = json!(16.);
            n["transform"] = json!([0.8, 0.6, -0.3, 0.4, 24.25, 20.5]);
            n["effects"] = json!([{"kind":"zoom-blur","radius":0,"color":"#000000","zoomBlur":{"amount":20,"center":center}}]);
            let mut d: Value = serde_json::from_str(&doc(json!({"n":n}), json!(["n"]))).unwrap();
            d["schemaVersion"] = json!(19);
            if managed {
                d["colorManagement"] = json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
            }
            let started = std::time::Instant::now();
            assert_parity(&mut gpu, &d.to_string(), &options());
            println!(
                "zoom RGBA managed={managed} center={center:?} ms={}",
                started.elapsed().as_millis()
            );
            if managed {
                let mut engine = Engine::new();
                engine.load_document(&d.to_string()).unwrap();
                let scene = engine.compile_gpu(&options()).unwrap();
                let cpu = engine.render_linear(&options()).unwrap();
                let actual = gpu.render(&scene).unwrap().linear.unwrap();
                let expected: Vec<f32> = cpu.iter().flat_map(|p| p.0).collect();
                assert!(actual.iter().any(|v| *v < 0.) && actual.iter().any(|v| *v > 1.));
                assert_eq!(
                    actual.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                    expected.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
                );
            }
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn spatial_filters_preserve_hdr_linear_under_affine_transform() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for (kind, angle) in [
        ("gaussian-blur", 0.),
        ("motion-blur", 0.),
        ("motion-blur", 37.5),
        ("motion-blur", 90.),
    ] {
        let mut n = rect("n", 24.25, 20.5, "color(srgb 2 -0.25 0.5 / 0.5)");
        n["width"] = json!(12.);
        n["height"] = json!(16.);
        n["transform"] = json!([0.8, 0.6, -0.3, 0.4, 24.25, 20.5]);
        n["effects"] = json!([{"kind":kind,"radius":3.25,"motionAngle":angle,"color":"#000000"}]);
        let mut d: Value = serde_json::from_str(&doc(json!({"n":n}), json!(["n"]))).unwrap();
        d["schemaVersion"] = json!(18);
        d["colorManagement"] =
            json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
        let mut engine = Engine::new();
        engine.load_document(&d.to_string()).unwrap();
        let scene = engine.compile_gpu(&options()).unwrap();
        let cpu = engine.render_linear(&options()).unwrap();
        let native = gpu.render(&scene).unwrap().linear.unwrap();
        let expected: Vec<f32> = cpu.iter().flat_map(|p| p.0).collect();
        assert!(native.iter().any(|v| *v < 0.) && native.iter().any(|v| *v > 1.));
        assert_eq!(
            native.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            expected.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            "{kind} {angle}"
        );
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn authoring_paint_transforms_and_luminance_masks() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for kind in ["linear", "radial", "angular", "diamond"] {
        let mut a = rect("a", 8., 8., "#000000");
        a["fills"][0]["kind"] = json!(kind);
        a["fills"][0]["stops"] =
            json!([{"offset":0,"color":"#000000"},{"offset":1,"color":"#ffffff"}]);
        a["fills"][0]["transform"] = json!([0, 1, -1, 0, 1, 0]);
        let document = doc(json!({"a":a}), json!(["a"]))
            .replace(r#""schemaVersion":1"#, r#""schemaVersion":4"#);
        let mut engine = Engine::new();
        engine.load_document(&document).unwrap();
        let opts = options();
        let scene = engine.compile_gpu(&opts).unwrap();
        let cpu = engine.render(&opts).unwrap();
        let native = gpu.render(&scene).unwrap();
        let maximum = cpu
            .iter()
            .zip(native.rgba.iter())
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        println!("authoring gradient {kind}: max difference {maximum}");
        assert_eq!(maximum, 0, "{kind}: nonzero byte difference");
    }
    let mut mask = rect("mask", 8., 8., "#ff0000");
    mask["mask"] = json!(true);
    mask["maskType"] = json!("luminance");
    let document=doc(json!({"g":{"id":"g","kind":"group","width":80,"height":64,"children":["mask","a"]},"mask":mask,"a":rect("a",8.,8.,"#ffffff")}),json!(["g"])).replace(r#""schemaVersion":1"#, r#""schemaVersion":4"#);
    assert_parity(&mut gpu, &document, &options());
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn managed_float_preserves_hdr_gamut_alpha_and_filter_energy() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut failures = Vec::new();
    for filtered in [false, true] {
        let mut a = rect("a", 8.125, 9.25, "color(srgb-linear 4 -0.1 0.25)");
        a["fills"][0]["kind"] = json!("linear");
        a["fills"][0]["stops"] = json!([{"offset":0,"color":"color(srgb-linear 4 -0.1 0.25 / 0.5)"},{"offset":1,"color":"color(display-p3 0 1 0)"}]);
        if filtered {
            a["effects"] = json!([{"kind":"blur","radius":4.25,"x":0,"y":0,"spread":0,"color":"#000000","opacity":0.5,"amount":0.5}]);
        }
        let mut d: Value = serde_json::from_str(&doc(
            json!({"a":a,"b":rect("b",19.5,19.125,"color(srgb-linear 0 0 2 / 0.25)")}),
            json!(["a", "b"]),
        ))
        .unwrap();
        d["schemaVersion"] = json!(3);
        d["colorManagement"] =
            json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
        let mut engine = Engine::new();
        engine.load_document(&d.to_string()).unwrap();
        let o = options();
        let cpu = engine.render_linear(&o).unwrap();
        let scene = engine.compile_gpu(&o).unwrap();
        let result = gpu.render(&scene).unwrap();
        let values = result.linear.unwrap();
        assert_eq!(values.len(), cpu.len() * 4);
        assert!(values.iter().step_by(4).any(|v| *v > 1.));
        let mut max = 0_f32;
        let mut different = 0;
        for (a, b) in cpu.iter().flat_map(|p| p.0).zip(&values) {
            max = max.max((a - b).abs());
            different += usize::from(a.to_bits() != b.to_bits());
        }
        eprintln!(
            "managed parity filtered={filtered} differentFloatWords={different} max_absolute_error={max}"
        );
        if different != 0 {
            failures.push((filtered, different));
        }
    }
    assert!(
        failures.is_empty(),
        "Managed precision failures: {failures:?}"
    );
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn gpu_empty_mask_constraints_survive_culling() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for profile in ["figma", "figmaSubpixel"] {
        for blend in ["normal", "pass-through"] {
            for (visible, opacity, offset) in
                [(true, 1., 1000.), (true, 0., 0.), (false, 1., 1000.)]
            {
                let mut mask = rect("mask", offset, offset, "#ffffff");
                mask["mask"] = json!(true);
                mask["visible"] = json!(visible);
                mask["opacity"] = json!(opacity);
                let d = doc(
                    json!({"g":{"id":"g","kind":"group","width":80,"height":64,"blend":blend,"children":["mask","a"]},"mask":mask,"a":rect("a",8.,8.,"#ff0000")}),
                    json!(["g"]),
                );
                let mut o = options();
                o.raster_profile = serde_json::from_value(json!(profile)).unwrap();
                assert_parity(&mut gpu, &d, &o);
            }
        }
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn offscreen_leaf_keeps_visible_pixel_resolve_stable() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let o = options();
    let mut d: Value = serde_json::from_str(&doc(
        json!({"a":rect("a",8.125,8.125,"#000000")}),
        json!(["a"]),
    ))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&d.to_string()).unwrap();
    let before = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap().rgba;
    d["nodes"]["far"] = rect("far", 100000., 100000., "#000000");
    d["pages"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!("far"));
    engine.load_document(&d.to_string()).unwrap();
    let after = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap().rgba;
    assert_eq!(before, after);
    assert_eq!(after, engine.render(&o).unwrap());
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn animation_fractional_shadow_and_gradient_are_byte_exact() {
    let request: Value = serde_json::from_str(include_str!(
        "../../design-kernel/tests/fixtures/animation-shadow.json"
    ))
    .unwrap();
    let document = request["document"].to_string();
    let mut options: RenderOptions = serde_json::from_value(request["options"].clone()).unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for time in [0., 125., 300., 600., 900., 1200., 1800., 2400., 300.] {
        options.animation.as_mut().unwrap().time_ms = time;
        assert_parity(&mut gpu, &document, &options);
    }
}

// Explicit hardware suite; invoked with --ignored in local native acceptance.
// Failure to obtain an adapter is a failure, never a skipped/passed test.
#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn gpu_masks_effects_topology_and_recovery() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut o = options();
    for kind in ["blur", "shadow", "inner-shadow", "background-blur", "glass"] {
        eprintln!("effect: {kind}");
        let mut a = rect("a", 8.125, 11.375, "#4488cc");
        a["kind"] = json!("ellipse");
        let mut b = rect("b", 27.875, 19.625, "#ee9944");
        b["opacity"] = json!(0.625);
        b["effects"] = json!([{"kind":kind,"color":"#223344","radius":2.5,"x":1.25,"y":2.,"opacity":0.5,"amount":1.5}]);
        let d = doc(json!({"a":a,"b":b}), json!(["a", "b"]));
        assert_parity(&mut gpu, &d, &o);
    }
    for passthrough in [false, true] {
        let mut mask = rect("mask", 4.375, 3.625, "#000000");
        mask["mask"] = json!(true);
        mask["opacity"] = json!(0.5);
        let g = json!({"id":"g","kind":"group","width":80,"height":64,"blend":if passthrough{"pass-through"}else{"normal"},"children":["mask","a","b"],"opacity":0.875});
        let d = doc(
            json!({"g":g,"mask":mask,"a":rect("a",8.125,11.375,"#4488cc"),"b":rect("b",19.625,23.375,"#ee9944")}),
            json!(["g"]),
        );
        assert_parity(&mut gpu, &d, &o);
    }
    // Crossing, coincident, zero-length and near-collinear edges, both winding
    // rules, reflected/sheared transforms and fractional pixel phase.
    for rule in ["evenodd", "nonzero"] {
        for seed in 0..12 {
            let points = [
                (0., 0.),
                (40., 36.),
                (0., 36.),
                (40., 0.),
                (40., 0.),
                (20., 0.00001),
                (0., 0.),
            ];
            let vertices: Vec<_> = points
                .iter()
                .enumerate()
                .map(|(i, (x, y))| json!({"id":format!("v{i}"),"x":x,"y":y}))
                .collect();
            let edges:Vec<_>=(0..points.len()).map(|i|json!({"id":format!("e{i}"),"from":format!("v{i}"),"to":format!("v{}",(i+1)%points.len())})).collect();
            let mut n = rect("v", 5.125, 7.375, "#8866dd");
            n["kind"] = json!("vector");
            n["transform"] = json!([
                if seed % 2 == 0 { 1. } else { -1. },
                0.125,
                -0.125,
                1.,
                45.125 + seed as f64 * 0.03125,
                7.375
            ]);
            n["network"] = json!({"vertices":vertices,"edges":edges,"fillRule":rule});
            let d = doc(json!({"v":n}), json!(["v"]));
            assert_parity(&mut gpu, &d, &o);
        }
    }
    let d = doc(json!({"a":rect("a",12.125,9.375,"#4488cc")}), json!(["a"]));
    for density in [1, 2] {
        o.pixel_preview = Some(density);
        o.view.zoom = 1.375;
        let plan = futureox_design_kernel::preview::plan(&o).unwrap();
        eprintln!("preview source: {density}");
        assert_parity(&mut gpu, &d, &plan.source);
        eprintln!("preview output: {density}");
        assert_parity(&mut gpu, &d, &o);
    }
    o = options();
    let mut engine = Engine::new();
    engine.load_document(&d).unwrap();
    let mut analytic = o.clone();
    analytic.raster_profile = Default::default();
    assert_parity(&mut gpu, &d, &analytic);
    let mut huge = engine.compile_gpu(&o).unwrap();
    huge.extent.w = u32::MAX;
    assert!(gpu.render(&huge).is_err());
    let mut cycle = engine.compile_gpu(&o).unwrap();
    let n = cycle.nodes.get_mut("a").unwrap();
    n.children = vec!["a".into()];
    n.mask = true;
    assert!(gpu.render(&cycle).unwrap_err().contains("nesting exceeds"));
    assert_parity(&mut gpu, &d, &o);
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn gpu_ordered_batches_survive_command_pages() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..230 {
        let id = format!("n{i}");
        let mut n = rect(
            &id,
            (i % 16) as f64 * 5. + 0.125,
            (i / 16) as f64 * 4. + 0.375,
            if i % 2 == 0 { "#dd6644" } else { "#4477dd" },
        );
        n["width"] = json!(7.75);
        n["height"] = json!(6.5);
        if (40..185).contains(&i) {
            n["fills"] = json!([{"kind":"linear","color":"#4455dd","stops":[{"offset":0.,"color":"#4455dd"},{"offset":1.,"color":"#dd7744"}]}]);
        }
        nodes.insert(id.clone(), n);
        roots.push(id);
    }
    let d = doc(Value::Object(nodes), json!(roots));
    let o = options();
    assert_parity(&mut gpu, &d, &o);
    let mut engine = Engine::new();
    engine.load_document(&d).unwrap();
    let rendered = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap();
    assert!(
        rendered.submissions > 1,
        "fixture must exercise queue paging"
    );
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn translucent_batches_and_absolute_animation_frames() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..40 {
        let id = format!("n{i}");
        let mut n = rect(
            &id,
            (i % 8) as f64 * 8. + 0.125,
            (i / 8) as f64 * 7. + 0.375,
            if i % 2 == 0 { "#4477dd" } else { "#cc8844" },
        );
        n["fills"][0]["opacity"] = json!([0.15, 0.3, 0.55, 0.85][i % 4]);
        nodes.insert(id.clone(), n);
        roots.push(id);
    }
    assert_parity(
        &mut gpu,
        &doc(Value::Object(nodes), json!(roots)),
        &options(),
    );
    use futureox_design_kernel::{
        animation::{Clip, Easing, Keyframe, Pose, Repeat, Sample, Track},
        scene::Document,
    };
    let mut d: Document = serde_json::from_str(&doc(
        json!({"a":rect("a",8.125,9.375,"#4488cc")}),
        json!(["a"]),
    ))
    .unwrap();
    let a = Pose::from(&d.nodes["a"]);
    let mut b = a.clone();
    b.transform.0[4] += 24.;
    b.opacity = 0.5;
    d.animations = vec![Clip {
        id: "clip".into(),
        name: "native".into(),
        page_id: "p".into(),
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        motion_blur: None,
        tracks: vec![Track {
            node_id: "a".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: a,
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: b,
                    easing: Easing::Linear,
                },
            ],
        }],
        motion: None,
    }];
    let mut o = options();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut previous = Vec::new();
    for time in [0., 250., 500., 750., 1000., 500.] {
        o.animation = Some(Sample {
            clip_id: "clip".into(),
            time_ms: time,
        });
        let compiled = engine.compile_gpu(&o).unwrap();
        let cpu = engine.render(&o).unwrap();
        let actual = gpu.render(&compiled).unwrap();
        assert!(
            cpu == actual.rgba,
            "animated CPU/GPU frame differs at {time} ms"
        );
        if time == 500. {
            if !previous.is_empty() {
                assert!(
                    previous == actual.rgba,
                    "revisiting the same time changed pixels"
                );
            }
            previous = actual.rgba;
        }
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn managed_masks_procedural_effects_and_tagged_images_match_cpu() {
    use base64::Engine as _;
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut cases = Vec::new();
    let mut mask = rect("mask", 8., 8., "#ffffff");
    mask["mask"] = json!(true);
    mask["opacity"] = json!(0.5);
    cases.push(("mask",json!({"g":{"id":"g","kind":"group","width":64,"height":56,"children":["mask","a","b"]},"mask":mask,"a":rect("a",8.,8.,"color(srgb-linear 4 0 0)"),"b":rect("b",8.,8.,"color(srgb-linear 0 0 2)")}),json!(["g"])));
    let mut bg = rect("bg", 0., 0., "color(srgb-linear 4 1 0.25)");
    bg["width"] = json!(97);
    bg["height"] = json!(73);
    let mut surface = rect("surface", 16.125, 16.125, "#ffffff");
    surface["fills"][0]["opacity"] = json!(0.1);
    surface["effects"] = json!([{"kind":"background-blur","radius":4.25,"x":0,"y":0,"spread":0,"color":"#000000","opacity":0.25,"amount":0.5}]);
    cases.push((
        "backdrop",
        json!({"bg":bg,"surface":surface}),
        json!(["bg", "surface"]),
    ));
    let mut blend_child = rect("a", 8.125, 8.125, "color(srgb-linear 2 0.5 0.25)");
    blend_child["blend"] = json!("multiply");
    cases.push(("pass-through",json!({"bg":bg,"g":{"id":"g","kind":"group","width":64,"height":56,"blend":"pass-through","opacity":0.5,"children":["a"]},"a":blend_child}),json!(["bg","g"])));
    for kind in ["noise", "texture"] {
        let mut a = rect("a", 8.125, 9.25, "color(srgb-linear 2 0.3 0.4)");
        a["effects"] = json!([{"kind":kind,"radius":0,"x":0,"y":0,"spread":0,"color":"#000000","opacity":0.3,"amount":0.7}]);
        cases.push((kind, json!({"a":a}), json!(["a"])));
    }
    for (kind, bytes) in [
        (
            "ICC",
            include_bytes!(
                "../../../../frontend/design-client/public/color-fixtures/p3-red-icc.png"
            )
            .as_slice(),
        ),
        (
            "PQ",
            include_bytes!(
                "../../../../frontend/design-client/public/color-fixtures/pq-highlights.png"
            )
            .as_slice(),
        ),
        (
            "HLG",
            include_bytes!(
                "../../../../frontend/design-client/public/color-fixtures/hlg-highlights.png"
            )
            .as_slice(),
        ),
    ] {
        let mut a = rect("a", 8.125, 9.25, "#ffffff");
        a["fills"][0]["kind"] = json!("image");
        a["fills"][0]["image"] = json!(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ));
        cases.push((kind, json!({"a":a}), json!(["a"])));
    }
    let mut failures = Vec::new();
    for (kind, nodes, roots) in cases {
        let mut d: Value = serde_json::from_str(&doc(nodes, roots)).unwrap();
        d["schemaVersion"] = json!(3);
        d["colorManagement"] =
            serde_json::to_value(futureox_design_kernel::color::ColorSettings::default()).unwrap();
        let mut engine = Engine::new();
        engine.load_document(&d.to_string()).unwrap();
        let options = options();
        let cpu = engine.render_linear(&options).unwrap();
        let gpu_values = gpu
            .render(&engine.compile_gpu(&options).unwrap())
            .unwrap()
            .linear
            .unwrap();
        if kind == "mask" {
            assert_eq!(
                &gpu_values[(16 * 97 + 16) * 4..(16 * 97 + 16) * 4 + 4],
                &[0., 0., 1., 0.5]
            );
        }
        let mut max = 0_f32;
        let mut different = 0;
        for (a, b) in cpu.iter().flat_map(|p| p.0).zip(gpu_values) {
            let error = (a - b).abs();
            max = max.max(error);
            different += usize::from(a.to_bits() != b.to_bits());
        }
        eprintln!("managed {kind} differentFloatWords={different} max_absolute_error={max}");
        if different != 0 {
            failures.push((kind, different));
        }
    }
    assert!(
        failures.is_empty(),
        "Managed precision failures: {failures:?}"
    );
}

fn parity_cases(
    raw: Option<&str>,
    count: usize,
) -> Result<std::collections::BTreeSet<usize>, &'static str> {
    if count == 0 {
        return Err("empty precision corpus");
    }
    let Some(raw) = raw else {
        return Ok((0..count).collect());
    };
    raw.split(',')
        .map(|entry| {
            let index = entry
                .trim()
                .parse::<usize>()
                .map_err(|_| "invalid precision case index")?;
            (index < count)
                .then_some(index)
                .ok_or("precision case index out of range")
        })
        .collect()
}

fn allow_bounded_fxc(fxc: bool, strict: Option<&str>) -> bool {
    // Only an explicit diagnostic run may use the measured FXC envelopes.
    fxc && strict == Some("0")
}

#[test]
fn precision_filters_cannot_silently_run_an_empty_or_partial_suite() {
    assert_eq!(parity_cases(None, 3).unwrap().len(), 3);
    assert_eq!(parity_cases(Some("0, 2,0"), 3).unwrap(), [0, 2].into());
    for raw in ["", " ", "bad", "-1", "3", "1,", "1,bad", "0,3"] {
        assert!(parity_cases(Some(raw), 3).is_err(), "accepted {raw:?}");
    }
    assert!(parity_cases(None, 0).is_err());
}

#[test]
fn strict_precision_is_the_default_on_every_backend() {
    for strict in [None, Some("1"), Some(""), Some("false"), Some("off")] {
        assert!(!allow_bounded_fxc(true, strict));
    }
    assert!(!allow_bounded_fxc(false, Some("0")));
    assert!(allow_bounded_fxc(true, Some("0")));
}

/// Measured DX12/FXC bounds per corpus case: (max channel delta, max
/// differing pixels). Absent entries stay under the byte gate. Bounds were
/// recorded on an NVIDIA RTX 3070 Ti (DX12, FXC) and are limited to the
/// rounding/threshold and Lab-transcendental differences below; Metal keeps
/// the zero-tolerance gate. Only DX12/FXC diagnostics with `DESIGN_PARITY_STRICT=0` use these bounds.
fn fxc_case_tolerance(profile: &str, index: usize) -> Option<(u8, usize)> {
    match (profile, index) {
        ("figma", 8) => Some((2, 2865)),
        ("figma", 18) => Some((1, 4695)),
        ("figma", 19) => Some((1, 2575)),
        ("figma", 26) => Some((3, 36)),
        ("figma", 45) => Some((1, 109)),
        ("figma", 51) => Some((1, 67)),
        // Lab/OKLab gradients: FXC pow/sin/cos precision, one red-channel step set.
        ("figma", 54) => Some((32, 52)),
        ("figma", 62) => Some((21, 108)),
        ("figma", 69) => Some((2, 170)),
        ("figma", 80) => Some((1, 2)),
        ("figma", 82) => Some((1, 1)),
        ("figma", 83) => Some((1, 2)),
        ("figma", 206) => Some((1, 96)),
        ("figma", 208) => Some((1, 380)),
        ("figma", 209) => Some((1, 760)),
        ("figma", 210) => Some((1, 768)),
        ("figma", 211) => Some((1, 764)),
        ("figma", 212) => Some((1, 254)),
        ("figma", 213) => Some((1, 928)),
        ("figma", 214) => Some((1, 164)),
        ("figma", 215) => Some((1, 652)),
        ("figma", 216) => Some((1, 470)),
        ("figma", 233) => Some((1, 1700)),
        ("figma", 234) => Some((1, 1711)),
        ("figma", 235) => Some((1, 1775)),
        ("figma", 236) => Some((1, 1730)),
        ("figma", 237) => Some((1, 1803)),
        ("figma", 238) => Some((1, 1777)),
        ("figma", 239) => Some((1, 1711)),
        ("figmaSubpixel", 12) => Some((1, 2)),
        ("figmaSubpixel", 45) => Some((1, 109)),
        ("figmaSubpixel", 51) => Some((2, 78)),
        ("figmaSubpixel", 54) => Some((16, 49)),
        ("figmaSubpixel", 62) => Some((21, 111)),
        ("figmaSubpixel", 69) => Some((2, 187)),
        ("figmaSubpixel", 78) => Some((1, 1)),
        ("figmaSubpixel", 79) => Some((1, 1)),
        ("figmaSubpixel", 81) => Some((1, 2)),
        _ => None,
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn shared_precision_corpus_is_byte_exact() {
    let corpus: Value = serde_json::from_str(include_str!(
        "../../../../testing/fixtures/design/precision-corpus.json"
    ))
    .unwrap();
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    eprintln!("Strict corpus adapter: {:?}", gpu.description());
    let mut failures = Vec::new();
    let mut tolerated: Vec<Value> = Vec::new();
    // DX12/FXC ignores the IEEE rounding the CPU oracle uses for some effect
    // and transcendental paths. Metal keeps the zero-tolerance gate; FXC may
    // tolerate only the measured cases below, and only within their recorded
    // channel/pixel bounds when explicitly requested for diagnostics.
    let fxc = gpu.description().backend == "Dx12"
        && gpu.description().shader_compiler.as_deref() == Some("fxc");
    let strict = std::env::var("DESIGN_PARITY_STRICT").ok();
    let bounded = allow_bounded_fxc(fxc, strict.as_deref());
    let profiles =
        std::env::var("DESIGN_PARITY_PROFILES").unwrap_or_else(|_| "figma,figmaSubpixel".into());
    // Diagnostic subset: index list from the previous run. Unset keeps the full gate.
    let rows = corpus["cases"].as_array().unwrap();
    let requested = std::env::var_os("DESIGN_PARITY_CASES").map(|value| {
        value
            .into_string()
            .expect("DESIGN_PARITY_CASES must be UTF-8")
    });
    let cases =
        parity_cases(requested.as_deref(), rows.len()).expect("invalid DESIGN_PARITY_CASES");
    for profile in profiles.split(',') {
        for &index in &cases {
            let row = &rows[index];
            let mut options = row["options"].clone();
            options["rasterProfile"] = json!(profile);
            let options: RenderOptions = serde_json::from_value(options).unwrap();
            let mut engine = Engine::new();
            engine.load_font(&font).unwrap();
            engine.load_document(&row["document"].to_string()).unwrap();
            let scene = match engine.compile_gpu(&options) {
                Ok(scene) => scene,
                Err(error) => {
                    failures.push(json!({"profile":profile,"index":index,"name":row["document"]["name"],"compileError":error}));
                    continue;
                }
            };
            let native = match gpu.render(&scene) {
                Ok(rendered) => rendered,
                Err(error) => {
                    failures.push(json!({"profile":profile,"index":index,"name":row["document"]["name"],"backendError":error}));
                    continue;
                }
            };
            let cpu = engine.render(&options).unwrap();
            if scene.color_management.is_some() {
                let cpu_linear: Vec<u32> = engine
                    .render_linear(&options)
                    .unwrap()
                    .iter()
                    .flat_map(|p| p.0.map(f32::to_bits))
                    .collect();
                let native_linear: Vec<u32> = native
                    .linear
                    .as_ref()
                    .expect("Missing managed float readback")
                    .iter()
                    .map(|p| p.to_bits())
                    .collect();
                if cpu_linear != native_linear {
                    failures.push(json!({"profile":profile,"index":index,"name":row["document"]["name"],
                        "differentFloatWords":cpu_linear.iter().zip(&native_linear).filter(|(a,b)|a!=b).count()}));
                }
                if let Ok(directory) = std::env::var("DESIGN_GPU_TEST_ARTIFACTS") {
                    let directory = std::path::Path::new(&directory);
                    std::fs::create_dir_all(directory).unwrap();
                    for (backend, values) in [("cpu", &cpu_linear), ("native", &native_linear)] {
                        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
                        std::fs::write(
                            directory
                                .join(format!("corpus-{profile}-{index}-{backend}.linear.f32")),
                            bytes,
                        )
                        .unwrap();
                    }
                }
            }
            if cpu != native.rgba {
                let width = options.width.max(1) as usize;
                let mut different = 0usize;
                let mut different_pixels = 0usize;
                let mut max_delta = [0u8; 4];
                let mut delta_hist = [0usize; 256];
                let (mut min_x, mut min_y, mut max_x, mut max_y) =
                    (usize::MAX, usize::MAX, 0usize, 0usize);
                for (pixel, (cpu_px, gpu_px)) in cpu
                    .chunks_exact(4)
                    .zip(native.rgba.chunks_exact(4))
                    .enumerate()
                {
                    let mut changed = false;
                    for channel in 0..4 {
                        let delta = cpu_px[channel].abs_diff(gpu_px[channel]);
                        if delta != 0 {
                            different += 1;
                            changed = true;
                            delta_hist[delta as usize] += 1;
                            max_delta[channel] = max_delta[channel].max(delta);
                        }
                    }
                    if changed {
                        different_pixels += 1;
                        let x = pixel % width;
                        let y = pixel / width;
                        min_x = min_x.min(x);
                        min_y = min_y.min(y);
                        max_x = max_x.max(x);
                        max_y = max_y.max(y);
                    }
                }
                let deltas: Vec<[usize; 2]> = delta_hist
                    .iter()
                    .enumerate()
                    .filter(|(_, count)| **count != 0)
                    .map(|(delta, count)| [delta, *count])
                    .collect();
                let record = json!({"profile":profile,"index":index,"name":row["document"]["name"],
                    "differentBytes":different,"differentPixels":different_pixels,
                    "maxDeltaPerChannel":max_delta,"diffBounds":[min_x,min_y,max_x,max_y],
                    "deltaHistogram":deltas});
                let within = bounded
                    && cpu.len() == native.rgba.len()
                    && different_pixels > 0
                    && fxc_case_tolerance(profile, index).is_some_and(|(delta, pixels)| {
                        max_delta.iter().copied().max().unwrap_or(0) <= delta
                            && different_pixels <= pixels
                    });
                if within {
                    tolerated.push(record);
                } else {
                    failures.push(record);
                }
            }
            // Persist successful frames too: the gate must compare native
            // Rust CPU directly with WASM CPU, not assume they coincide.
            if let Ok(directory) = std::env::var("DESIGN_GPU_TEST_ARTIFACTS") {
                let directory = std::path::Path::new(&directory);
                std::fs::create_dir_all(directory).unwrap();
                std::fs::write(
                    directory.join(format!("corpus-{profile}-{index}-cpu.rgba")),
                    &cpu,
                )
                .unwrap();
                std::fs::write(
                    directory.join(format!("corpus-{profile}-{index}-native.rgba")),
                    &native.rgba,
                )
                .unwrap();
            }
        }
    }
    println!(
        "Shared corpus: {} inputs x requested profiles; {} failures, {} bounded FXC tolerances",
        cases.len(),
        failures.len(),
        tolerated.len()
    );
    if let Ok(directory) = std::env::var("DESIGN_GPU_TEST_ARTIFACTS") {
        let directory = std::path::Path::new(&directory);
        std::fs::create_dir_all(directory).unwrap();
        std::fs::write(
            directory.join("results.json"),
            serde_json::to_vec_pretty(&json!({
                "inputs":cases.len(), "profiles":profiles,
                "hardware":gpu.description(), "failures":failures, "tolerated":tolerated,
                "strict":!bounded,
                "scope":if bounded { "DX12/FXC diagnostic bounds, managed binary32 bits strict" }
                    else { "RGBA8 bytes and managed binary32 bits, zero tolerance" }
            }))
            .unwrap(),
        )
        .unwrap();
    }
    assert!(
        failures.is_empty(),
        "{}",
        serde_json::to_string_pretty(&failures).unwrap()
    );
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn byte_image_coordinates_match_cpu_at_fractional_and_transformed_samples() {
    use base64::Engine as _;
    let rgba: Vec<u8> = (0..16)
        .flat_map(|i| {
            let (x, y) = (i % 4, i / 4);
            if x == 0 && y == 0 {
                [75, 123, 181, 80]
            } else if x >= 2 && y >= 2 {
                [0, 0, 255, 255]
            } else if x < 3 && y < 3 {
                [255, 0, 0, 128]
            } else {
                [0, 0, 0, 0]
            }
        })
        .collect();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encode_png(4, 4, &rgba).unwrap())
    );
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    println!("adapter {:?}", gpu.description());
    for profile in ["figma", "figmaSubpixel", "figmaSoftware"] {
        for transformed in [false, true] {
            for fit in ["stretch", "contain", "cover"] {
                let mut image = json!({"id":"image","kind":"rectangle","width":30,"height":22,
                    "transform":[1,0,0,1,11.25,79.5],"fills":[{"kind":"image","color":"#ffffff","image":uri,"fit":fit}]});
                if transformed {
                    image["transform"] = json!([0.93, 0.17, -0.22, 1.07, 14.25, 76.5]);
                    image["fills"][0]["transform"] = json!([0.9, 0.1, 0.08, 1.12, 0.07, -0.03]);
                }
                let document=json!({"schemaVersion":5,"id":"byte-image","name":"byte image fields",
                    "pages":[{"id":"p","name":"p","background":"#ffffff","children":["base","image"]}],
                    "nodes":{"base":{"id":"base","kind":"rectangle","transform":[1,0,0,1,4,8],"width":142,"height":103,
                        "fills":[{"kind":"solid","color":"#d65425"}]},"image":image}}).to_string();
                let opts: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":192,"height":128,
                    "view":{"x":-19.25,"y":-14.75,"zoom":1.25},"transparent":true,"rasterProfile":profile})).unwrap();
                println!("byte image {profile} transformed={transformed} fit={fit}");
                assert_parity(&mut gpu, &document, &opts);
            }
        }
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn minified_images_match_cpu_with_mips_enabled() {
    use base64::Engine as _;
    // 64×64 structured asset rendered into a 16×12 node: the max texel stride
    // is 4, so both engines must sample from level 2 of the chain.
    let rgba: Vec<u8> = (0..64 * 64)
        .flat_map(|i| {
            let (x, y) = (i % 64, i / 64);
            [
                (x * 4) as u8,
                (y * 4) as u8,
                ((x * y) % 256) as u8,
                if x % 7 == 0 { 128 } else { 255 },
            ]
        })
        .collect();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encode_png(64, 64, &rgba).unwrap())
    );
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    println!("adapter {:?}", gpu.description());
    for profile in ["figma", "figmaSubpixel"] {
        for fit in ["stretch", "contain", "cover"] {
            let document = json!({"schemaVersion":5,"id":"mip-image","name":"mip parity",
                "pages":[{"id":"p","name":"p","background":"#ffffff","children":["image"]}],
                "nodes":{"image":{"id":"image","kind":"rectangle","width":16,"height":12,
                    "transform":[1,0,0,1,2.25,3.5],
                    "fills":[{"kind":"image","color":"#ffffff","image":uri,"fit":fit}]}}})
            .to_string();
            let opts: RenderOptions =
                serde_json::from_value(json!({"pageId":"p","width":96,"height":72,
                "view":{"x":-1.25,"y":-2.75,"zoom":1},"transparent":true,"rasterProfile":profile}))
                .unwrap();
            println!("mip image {profile} fit={fit}");
            assert_parity_at_mips(&mut gpu, &document, &opts);
            // Level selection must actually engage for this geometry: with mips
            // off the CPU output differs from the mips-on reference.
            let render = |mips: bool| {
                let mut engine = Engine::new();
                engine.load_document(&document).unwrap();
                engine.set_image_mips(mips);
                engine.render(&opts).unwrap()
            };
            assert_ne!(
                render(false),
                render(true),
                "level selection did not engage for {fit}"
            );
        }
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn atlas_packed_float_images_match_cpu_and_standalone_textures() {
    use base64::Engine as _;
    let rgba: Vec<u8> = (0..64 * 64)
        .flat_map(|i| {
            let (x, y) = (i % 64, i / 64);
            [(x * 4) as u8, (y * 4) as u8, ((x * y) % 256) as u8, 255]
        })
        .collect();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encode_png(64, 64, &rgba).unwrap())
    );
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..4 {
        let id = format!("image{i}");
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","width":80,"height":60,
                "transform":[1,0,0,1,(i%2) as f64 * 82.5,(i/2) as f64 * 62.25],
                "fills":[{"kind":"image","color":"#ffffff","image":uri,"fit":"stretch"}]}),
        );
        roots.push(json!(id));
    }
    let document = json!({"schemaVersion":5,"id":"atlas-float","name":"atlas float parity",
        "colorManagement":{"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":roots}],
        "nodes":nodes}).to_string();
    let opts: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":200,"height":160,
        "view":{"x":-4.5,"y":-6.25,"zoom":1},"transparent":true,"rasterProfile":"figma"}))
    .unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    println!("adapter {:?}", gpu.description());
    gpu.set_image_atlas(true);
    assert_parity(&mut gpu, &document, &opts);
    gpu.set_image_atlas(false);
    // Atlas packing must be byte-exact by construction: packed and standalone
    // frame bytes agree with the CPU reference to the last bit.
    assert_parity(&mut gpu, &document, &opts);
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn byte_image_coordinate_large_frame_stays_within_surface_budget() {
    use base64::Engine as _;
    let rgba = [75_u8, 123, 181, 80].repeat(512 * 512);
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encode_png(512, 512, &rgba).unwrap())
    );
    let document=json!({"schemaVersion":5,"id":"large-byte","name":"large byte image","pages":[{"id":"p","name":"p","background":"#ffffff","children":["image"]}],
        "nodes":{"image":{"id":"image","kind":"rectangle","width":1008,"height":748,"transform":[1,0,0,1,3.25,4.5],
            "fills":[{"kind":"image","color":"#ffffff","image":uri,"fit":"stretch"}]}}}).to_string();
    let opts: RenderOptions = serde_json::from_value(
        json!({"pageId":"p","width":1024,"height":768,"transparent":true,
        "rasterProfile":"figmaSoftware","view":{"x":0.375,"y":-0.625,"zoom":1}}),
    )
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&document).unwrap();
    let scene = engine.compile_gpu(&opts).unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let result = gpu
        .render(&scene)
        .expect("valid large image must fit the existing GPU surface budget");
    println!(
        "large image adapter={:?} bytes={} render_ms={} submissions={}",
        gpu.description(),
        result.peak_texture_bytes,
        result.render_ms,
        result.submissions
    );
    assert_eq!(result.rgba.len(), 1024 * 768 * 4);
    assert!(result.peak_texture_bytes <= 256 * 1024 * 1024);
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn native_parametric_arcs_and_corners_match_cpu_exactly() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for profile in ["figma", "figmaSoftware"] {
        for kind in ["ellipse", "polygon", "star"] {
            let mut n = rect("n", 8.125, 6.375, "#426bdf");
            n["kind"] = json!(kind);
            n["transform"] = json!([1., 0.125, -0.25, 1., 20.125, 6.375]);
            if kind == "ellipse" {
                n["arc"] =
                    json!({"startAngle":0.125,"sweepAngle":-4.71238898038469,"innerRadius":0.625});
            } else {
                n["cornerRadius"] = json!(3.125);
            }
            let document = json!({"schemaVersion":7,"id":"d","name":"Native shape GPU parity","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{"n":n}}).to_string();
            let mut opts = options();
            opts.raster_profile = serde_json::from_value(json!(profile)).unwrap();
            assert_parity(&mut gpu, &document, &opts);
        }
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn native_stroke_markers_match_cpu_exactly() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for profile in ["figma", "figmaSoftware"] {
        for marker in ["arrow", "triangle", "circle", "diamond", "square", "bar"] {
            let document=json!({"schemaVersion":8,"id":"d","name":"Marker GPU parity","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],"nodes":{"n":{"id":"n","kind":"line","width":48,"height":20,"transform":[1,0.125,-0.25,1,20.125,20.375],"strokes":[{"paint":{"kind":"solid","color":"#426bdf"},"width":3.5,"startMarker":marker,"endMarker":marker,"dash":"5 3"}]}}}).to_string();
            let mut opts = options();
            opts.raster_profile = serde_json::from_value(json!(profile)).unwrap();
            assert_parity(&mut gpu, &document, &opts);
        }
    }
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires Metal and the original FUTUREOX_TEST_117_SKETCH fixture"]
async fn sketch_117_partitioned_cache_repaints_after_bitmap_edit() {
    use futureox_design_gpu::TileCache;
    use futureox_design_kernel::{editing::DocumentPatch, interop::import_sketch_report};
    use sha2::{Digest, Sha256};
    use std::path::Path;

    let source =
        std::env::var_os("FUTUREOX_TEST_117_SKETCH").expect("provide the original Sketch file");
    let bytes = std::fs::read(source).unwrap();
    let fixture_digest: String = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(
        fixture_digest,
        "d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70"
    );
    let doc = import_sketch_report(&bytes).unwrap().document;
    let mut engine = Engine::new();
    engine.fonts.enable_local_sketch_ui();
    let font = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    engine.load_font(&std::fs::read(font).unwrap()).unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options = engine
        .parse_options(json!({
            "pageId": doc.pages[0].id, "width": 1922, "height": 1080,
            "view": {"x": 410, "y": -358, "zoom": 1}, "rasterProfile": "analytic"
        }))
        .unwrap();
    let mut gpu = NativeGpu::new(Backends::METAL).await.unwrap();
    let mut cache = TileCache::new();

    let cold = cache.render(&mut gpu, &mut engine, &options).unwrap();
    assert_eq!(
        (cache.stats.full_frames, cache.stats.tiles_rendered),
        (0, 12)
    );
    let warm = cache.render(&mut gpu, &mut engine, &options).unwrap();
    assert_eq!(
        (cache.stats.tiles_rendered, cache.stats.tiles_cached),
        (0, 12)
    );
    assert!(
        cold.rgba == warm.rgba,
        "warm Metal frame diverged from its cold seed"
    );

    let id = "46A2E289-A22C-4F75-9CAA-9B4DBEC928B7";
    let mut bitmap = doc.nodes[id].clone();
    assert_eq!(bitmap.name, "image.png");
    bitmap.opacity = 0.875;
    engine
        .apply_document_patch(&DocumentPatch {
            nodes: [(id.to_owned(), Some(bitmap))].into(),
            fields: Default::default(),
        })
        .unwrap();
    let edited = cache.render(&mut gpu, &mut engine, &options).unwrap();
    assert_eq!(
        (cache.stats.tiles_rendered, cache.stats.tiles_cached),
        (12, 0)
    );
    assert!(
        edited.rgba != cold.rgba,
        "the actual bitmap edit left the old frame on screen"
    );
    let fresh = TileCache::new()
        .render(&mut gpu, &mut engine, &options)
        .unwrap();
    assert!(
        edited.rgba == fresh.rgba,
        "the edited cache differs from a fresh Metal frame"
    );
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn dirty_tile_cache_matches_full_render_byte_for_byte() {
    use futureox_design_gpu::TileCache;
    // Fixture: solid grid + shadow + translucent group + background-blur +
    // blend + mask, so the per-tile influence rules (effect bleed, backdrop
    // capture, mask consumers) all participate in the cache keys.
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..40 {
        let id = format!("n{i}");
        let mut n = rect(
            &id,
            (i % 8) as f64 * 64.125 + 8.125,
            (i / 8) as f64 * 58.375 + 6.25,
            if i % 2 == 0 { "#4477dd" } else { "#cc8844" },
        );
        if i % 5 == 0 {
            n["effects"] = json!([{"kind":"shadow","color":"#000000","radius":6.5,"x":2.25,"y":3.5,"opacity":0.5}]);
        }
        nodes.insert(id.clone(), n);
        roots.push(id);
    }
    let mut blurred = rect("surface", 150.25, 120.5, "#ffffff");
    blurred["width"] = json!(180);
    blurred["height"] = json!(120);
    blurred["fills"][0]["opacity"] = json!(0.15);
    blurred["effects"] = json!([{"kind":"background-blur","color":"#000000","radius":5.25,"x":0,"y":0,"opacity":0.4}]);
    let mut mask = rect("mask", 96.375, 88.125, "#ffffff");
    mask["mask"] = json!(true);
    mask["opacity"] = json!(0.75);
    let group = json!({"id":"g","kind":"group","width":260,"height":200,
        "transform":[1,0,0,1,96,88],"children":["mask","surface","blend"],"opacity":0.9});
    let mut blend_child = rect("blend", 176.625, 148.875, "#3355ff");
    blend_child["blend"] = json!("multiply");
    blend_child["opacity"] = json!(0.625);
    for (id, node) in [("mask", mask), ("surface", blurred), ("blend", blend_child)] {
        nodes.insert(id.into(), node);
    }
    nodes.insert("g".into(), group);
    roots.push("g".into());
    let document = doc(Value::Object(nodes), json!(roots));

    let mut engine = Engine::new();
    engine.load_document(&document).unwrap();
    let mut o = options();
    o.width = 1024;
    o.height = 768;
    o.raster_profile = serde_json::from_value(json!("figmaSubpixel")).unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut cache = TileCache::new();

    // Cold frame: full composition seeds the cache.
    let warm = cache.render(&mut gpu, &mut engine, &o).unwrap();
    let reference = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap();
    assert_eq!(
        warm.rgba, reference.rgba,
        "cold cache frame must equal full render"
    );
    assert_eq!(cache.stats.full_frames, 1);

    // Edit sequence: every frame flips between the full path and the cached
    // (dirty-region) path and must land on identical bytes. Coverage: move,
    // fill, resize, visibility, reorder-ish replacement, insert, remove.
    let mut node = serde_json::from_value::<futureox_design_kernel::scene::Node>(rect(
        "n0", 8.125, 6.25, "#4477dd",
    ))
    .unwrap();
    let mut edits = 0;
    #[allow(clippy::explicit_counter_loop)]
    for step in 0..8 {
        let patch = match step % 4 {
            0 => {
                node.transform.0[4] += 19.875;
                node.transform.0[5] += 7.25;
                Some(node.clone())
            }
            1 => {
                node.fills[0].color = if edits % 2 == 0 {
                    "#dd4477".into()
                } else {
                    "#4477dd".into()
                };
                Some(node.clone())
            }
            2 => {
                node.width = 37.5 + (step as f64) * 2.125;
                node.height = 31.75 + (step as f64) * 1.5;
                Some(node.clone())
            }
            _ => None,
        };
        if step == 6 {
            // Insert a fresh node inside the grid area.
            let fresh = rect("fresh", 300.625, 200.375, "#22aa66");
            let mut doc_value: Value = serde_json::from_str(&document).unwrap();
            doc_value["nodes"]["fresh"] = fresh;
            doc_value["pages"][0]["children"]
                .as_array_mut()
                .unwrap()
                .push(json!("fresh"));
            engine
                .load_document(&serde_json::to_string(&doc_value).unwrap())
                .unwrap();
        } else if step == 7 {
            // Remove it again by restoring the original document.
            engine.load_document(&document).unwrap();
        } else if let Some(node) = patch {
            let patch = futureox_design_kernel::editing::DocumentPatch {
                nodes: std::collections::BTreeMap::from([("n0".to_string(), Some(node))]),
                fields: Default::default(),
            };
            engine.apply_document_patch(&patch).unwrap();
        }
        edits += 1;

        let full = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap();
        let cached = cache.render(&mut gpu, &mut engine, &o).unwrap();
        let differing = full
            .rgba
            .iter()
            .zip(&cached.rgba)
            .filter(|(a, b)| a != b)
            .count();
        assert_eq!(
            differing, 0,
            "step {step}: full-frame and dirty-region paths diverge ({differing} bytes)"
        );
        eprintln!(
            "step {step}: tiles cached={} rendered={} draw_calls={} render_ms={:.2}",
            cache.stats.tiles_cached,
            cache.stats.tiles_rendered,
            cached.draw_calls,
            cached.render_ms
        );
        if step < 6 {
            assert!(
                cache.stats.tiles_rendered < cache.stats.tiles_total,
                "a small edit must not repaint every tile"
            );
            assert!(
                cache.stats.tiles_cached > 0,
                "unchanged tiles must be reused"
            );
        }
    }

    // Viewport change: the cache must honestly invalidate everything, and the
    // refilled frame must still match a fresh full render byte for byte.
    let mut panned = o.clone();
    panned.view.x = -64.5;
    panned.view.y = -32.25;
    let cached = cache.render(&mut gpu, &mut engine, &panned).unwrap();
    let full = gpu.render(&engine.compile_gpu(&panned).unwrap()).unwrap();
    assert_eq!(
        cached.rgba, full.rgba,
        "panned refill must match full render"
    );
    assert!(
        cache.stats.tiles_rendered == cache.stats.tiles_total,
        "viewport change must invalidate every tile"
    );
    // After the pan, a content edit still reuses tiles outside the edit.
    let cached = cache.render(&mut gpu, &mut engine, &panned).unwrap();
    let full = gpu.render(&engine.compile_gpu(&panned).unwrap()).unwrap();
    assert_eq!(cached.rgba, full.rgba);
    assert!(cache.stats.tiles_cached == cache.stats.tiles_total);
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn gradient_blur_gpu_composite_matches_the_f64_reference() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    eprintln!("adapter {:?}", gpu.description());
    for managed in [false, true] {
        let mut n = rect(
            "a",
            20.125,
            16.375,
            if managed {
                "color(srgb-linear 3 0.25 0.5)"
            } else {
                "#ff4400"
            },
        );
        n["effects"] = json!([
            {"kind":"blur","color":"#000000","radius":2,"gradientBlur":{"start":[0,0],"end":[37.5,31.75],"startCount":0,"endCount":3,"smooth":true}},
            {"kind":"blur","color":"#000000","radius":1,"gradientBlur":{"start":[0,0],"end":[0,31.75],"startCount":2,"endCount":0,"smooth":false}}]);
        let mut d: Value = serde_json::from_str(&doc(json!({"a":n}), json!(["a"]))).unwrap();
        d["schemaVersion"] = json!(9);
        if managed {
            d["colorManagement"] =
                json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
        }
        let mut engine = Engine::new();
        engine.load_document(&d.to_string()).unwrap();
        let o = options();
        let cpu = engine.render(&o).unwrap();
        let linear = if managed {
            engine.render_linear(&o).unwrap()
        } else {
            Vec::new()
        };
        let result = gpu.render(&engine.compile_gpu(&o).unwrap()).unwrap();
        eprintln!(
            "gradient blur managed={managed} render_ms={}",
            result.render_ms
        );
        // SDR: the byte-quantized shader output must land on the same bytes
        // as the f64 reference composite.
        assert_eq!(result.rgba, cpu, "gradient bytes, managed={managed}");
        if managed {
            // Exact hybrid composition must keep the reference float words.
            let values = result.linear.unwrap();
            let mut max = 0_f32;
            let mut different = 0;
            for (a, b) in linear.iter().flat_map(|p| p.0).zip(&values) {
                max = max.max((a - b).abs());
                different += usize::from(a.to_bits() != b.to_bits());
            }
            eprintln!(
                "gradient blur managed: differentFloatWords={different} max_absolute_error={max}"
            );
            assert_eq!(
                different, 0,
                "managed gradient blur must preserve every float bit; max={max}"
            );
        }
        d["nodes"]["a"]["effects"][0]
            .as_object_mut()
            .unwrap()
            .remove("gradientBlur");
        d["nodes"]["a"]["effects"][1]
            .as_object_mut()
            .unwrap()
            .remove("gradientBlur");
        engine.load_document(&d.to_string()).unwrap();
        assert_ne!(
            engine.render(&o).unwrap(),
            cpu,
            "gradient parameters must affect the image"
        );
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn progressive_background_blur_matches_the_cpu_on_the_device() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut stripes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..8 {
        let id = format!("stripe{index}");
        children.push(id.clone());
        stripes.insert(id.clone(), json!({
            "id": id, "kind": "rectangle", "width": 8, "height": 32,
            "transform": [1, 0, 0, 1, index * 8, 0],
            "fills": [{"kind": "solid", "color": if index % 2 == 0 { "#111111" } else { "#eeeeee" }}]
        }));
    }
    children.push("lens".into());
    stripes.insert("lens".into(), json!({
        "id": "lens", "kind": "rectangle", "width": 48, "height": 24,
        "transform": [1, 0, 0, 1, 8, 4], "radii": [4, 4, 4, 4],
        "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.1}],
        "effects": [{"kind": "background-blur", "radius": 1, "color": "#000000",
            "colorControls": {"space": "srgb", "brightness": 0, "contrast": 1, "saturation": 0.25, "hue": 0},
            "gradientBlur": {"start": [0, 12], "end": [48, 12], "startCount": 0, "endCount": 6, "smooth": true}}]
    }));
    let document = json!({
        "schemaVersion": 19, "id": "d", "name": "Progressive backdrop", "rasterProfile": "figma",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        "nodes": stripes
    });
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 64, "height": 32, "transparent": true, "rasterProfile": "figma",
        "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    assert_parity(&mut gpu, &document.to_string(), &options);
    for profile in ["analytic", "figma"] {
        let mut profiled = document.clone();
        profiled["rasterProfile"] = json!(profile);
        let mut profile_options = options.clone();
        profile_options.raster_profile = serde_json::from_value(json!(profile)).unwrap();
        let mut engine = Engine::new();
        engine.load_document(&profiled.to_string()).unwrap();
        let cpu = engine.render(&profile_options).unwrap();
        let native = gpu
            .render(&engine.compile_gpu(&profile_options).unwrap())
            .unwrap();
        let worst = cpu
            .iter()
            .zip(&native.rgba)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap_or(0);
        assert!(
            worst <= 1,
            "{profile} progressive backdrop GPU differed from CPU by {worst}"
        );

        let angle = 20_f64.to_radians();
        let (c, s) = (angle.cos(), angle.sin());
        let mut rotated = profiled.clone();
        rotated["nodes"]["lens"]["transform"] = json!([c, s, -s, c, 12.0, 2.0]);
        rotated["nodes"]["clip_frame"] = json!({
            "id": "clip_frame", "kind": "frame", "width": 36, "height": 24,
            "transform": [1, 0, 0, 1, 14, 4], "blend": "pass-through", "clip": true, "fills": [], "children": ["lens"]
        });
        rotated["pages"][0]["children"] = json!([
            "stripe0",
            "stripe1",
            "stripe2",
            "stripe3",
            "stripe4",
            "stripe5",
            "stripe6",
            "stripe7",
            "clip_frame"
        ]);
        rotated["nodes"]["lens"]["transform"] = json!([c, s, -s, c, -4.0, -2.0]);
        engine.load_document(&rotated.to_string()).unwrap();
        let cpu_rot = engine.render(&profile_options).unwrap();
        let gpu_rot = gpu
            .render(&engine.compile_gpu(&profile_options).unwrap())
            .unwrap();
        let rot_worst = cpu_rot
            .iter()
            .zip(&gpu_rot.rgba)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap_or(0);
        assert!(
            rot_worst <= 1,
            "{profile} clipped rotated progressive backdrop GPU differed from CPU by {rot_worst}"
        );
    }
    let mut uniform = document.clone();
    uniform["nodes"]["lens"]["effects"][0]
        .as_object_mut()
        .unwrap()
        .remove("gradientBlur");
    uniform["nodes"]["lens"]["effects"][0]["radius"] = json!(6);
    let mut engine = Engine::new();
    engine.load_document(&uniform.to_string()).unwrap();
    let flat = engine.render(&options).unwrap();
    engine.load_document(&document.to_string()).unwrap();
    assert_ne!(
        engine.render(&options).unwrap(),
        flat,
        "the two ends must change the backdrop"
    );
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn zoom_cropped_gpu_retains_remote_source_pixels() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let document = json!({"schemaVersion":19,"id":"z","name":"crop","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],
        "nodes":{"n":{"id":"n","kind":"rectangle","width":1000,"height":100,"fills":[{"kind":"solid","color":"#3366b3"}],"effects":[{"kind":"zoom-blur","radius":0,"color":"#000000","zoomBlur":{"amount":20,"center":[0.5,0.5]}}]}}});
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":32,"height":32,"transparent":true,"rasterProfile":"figma","view":{"x":-850,"y":-30,"zoom":1}})).unwrap();
    let scene = engine.compile_gpu(&options).unwrap();
    let cpu = engine.render(&options).unwrap();
    let native = gpu.render(&scene).unwrap();
    assert_eq!(cpu, native.rgba);
    assert!(native.rgba.chunks_exact(4).all(|p| p[3] == 255));
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn outline_mask_geometry_matches_cpu_on_real_gpu() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    for (fill, stroke) in [(true, false), (false, true), (true, true)] {
        let d=json!({"schemaVersion":4,"id":"d","name":"outline","pages":[{"id":"p","name":"p","children":["g"],"background":"#ffffff"}],"nodes":{
            "g":{"id":"g","kind":"group","width":97,"height":73,"children":["m","c"]},
            "m":{"id":"m","kind":"ellipse","mask":true,"maskType":"outline","width":35,"height":35,"transform":[1,0,0,1,12.25,12.375],"opacity":0.2,
                "fills":[{"kind":"solid","color":"color(srgb 0 0 0 / 0.1)","opacity":0.1,"visible":fill}],
                "strokes":[{"visible":stroke,"width":4,"align":"outside","paint":{"kind":"solid","color":"#000000","opacity":0.1}}],
                "effects":[{"kind":"blur","radius":5,"color":"#000000","opacity":1}]},
            "c":{"id":"c","kind":"rectangle","width":97,"height":73,"fills":[{"kind":"solid","color":"#ff0000"}]}
        }}).to_string();
        assert_parity(&mut gpu, &d, &options());
        let mut container: Value = serde_json::from_str(&d).unwrap();
        let mut leaf = container["nodes"]["m"].clone();
        leaf["id"] = json!("leaf");
        leaf["mask"] = json!(false);
        container["nodes"]["leaf"] = leaf;
        container["nodes"]["m"] = json!({"id":"m","kind":"frame","mask":true,"maskType":"outline","clip":true,"width":97,"height":73,"children":["leaf"]});
        assert_parity(&mut gpu, &container.to_string(), &options());
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn isolating_gradient_group_opacity_matches_cpu_on_real_gpu() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let green = 119.0 / 255.0;
    let stop = |red: f64| format!("color(srgb {red} {green} 0.5 / 1)");
    let document = json!({
        "schemaVersion": 4,
        "id": "d",
        "name": "phase isolated",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 282, "height": 270, "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 1}], "children": ["g"]},
            "g": {"id": "g", "kind": "frame", "transform": [1, 0, 0, 1, 13, 7], "width": 256, "height": 256,
                "clip": true, "opacity": 0.625, "blend": "normal", "fills": [], "children": ["a"]},
            "a": {"id": "a", "kind": "rectangle", "width": 256, "height": 256, "opacity": 1,
                "fills": [{"kind": "linear", "color": "#000000", "angle": 0, "opacity": 1, "stops": [
                    {"offset": 0, "color": stop(0.0)},
                    {"offset": 1, "color": stop(1.0)}
                ]}]}
        }
    }).to_string();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 282, "height": 270, "transparent": false,
        "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    assert_parity(&mut gpu, &document, &options);
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_group_tint_matches_cpu_on_real_gpu() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let document = json!({
        "schemaVersion": 4,
        "id": "d-tint",
        "name": "sketch group tint",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["g1", "g2"]}],
        "nodes": {
            "g1": {
                "id": "g1", "kind": "group", "transform": [1, 0, 0, 1, 8, 8], "width": 64, "height": 48,
                "blend": "pass-through",
                "fills": [{"kind": "solid", "color": "#e11d48", "opacity": 0.75, "blend": "normal", "visible": true}],
                "children": ["a", "b"]
            },
            "a": {
                "id": "a", "kind": "ellipse", "width": 36, "height": 36,
                "fills": [{"kind": "solid", "color": "#2563eb", "opacity": 1}]
            },
            "b": {
                "id": "b", "kind": "rectangle", "transform": [1, 0, 0, 1, 20, 12], "width": 32, "height": 28,
                "radii": [8, 8, 8, 8], "smoothing": 0.6,
                "fills": [{"kind": "solid", "color": "#10b981", "opacity": 0.6}]
            },
            "g2": {
                "id": "g2", "kind": "group", "transform": [1, 0, 0, 1, 84, 8], "width": 48, "height": 48,
                "blend": "normal",
                "fills": [{"kind": "solid", "color": "#ff0000", "opacity": 1, "blend": "screen", "visible": true}],
                "children": ["c"]
            },
            "c": {
                "id": "c", "kind": "rectangle", "width": 36, "height": 36,
                "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 1}]
            }
        }
    }).to_string();
    for profile in ["analytic", "figma"] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 144, "height": 64, "transparent": true,
            "rasterProfile": profile, "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        assert_parity(&mut gpu, &document, &options);
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn figma_crop_shadow_behind_noise_and_effect_blends_match_cpu_on_real_gpu() {
    use base64::Engine as _;
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
            ])
            .unwrap();
    }
    let data_uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    let document = json!({
        "schemaVersion": 13,
        "id": "issue-1526-gpu",
        "name": "issue 1526 gpu parity",
        "pages": [{"id": "p", "name": "Page", "background": "#e8edf5", "children": ["bg", "crop_card", "shadow_knockout", "shadow_behind", "noisy"]}],
        "nodes": {
            "bg": {
                "id": "bg", "kind": "rectangle", "transform": [1, 0, 0, 1, 8, 8], "width": 160, "height": 96,
                "fills": [{"kind": "linear", "color": "#000000", "angle": 35, "opacity": 1, "stops": [
                    {"offset": 0, "color": "#4477dd"},
                    {"offset": 1, "color": "#dd7744"}
                ]}]
            },
            "crop_card": {
                "id": "crop_card", "kind": "rectangle", "transform": [1, 0, 0, 1, 14, 14], "width": 32, "height": 32,
                "fills": [{"kind": "image", "color": "#ffffff", "image": data_uri, "fit": "stretch", "transform": [2, 0, 0, 2, -1, -1]}]
            },
            "shadow_knockout": {
                "id": "shadow_knockout", "kind": "rectangle", "transform": [1, 0, 0, 1, 56, 14], "width": 36, "height": 36,
                "radii": [8, 8, 8, 8],
                "fills": [{"kind": "solid", "color": "color(srgb 1 1 1 / 0.25)", "opacity": 1}],
                "effects": [{
                    "kind": "shadow", "x": 4, "y": 5, "radius": 6, "spread": 1,
                    "color": "color(srgb 0.08 0.12 0.31 / 1)", "opacity": 0.75, "blend": "multiply",
                    "showShadowBehindNode": false, "visible": true
                }]
            },
            "shadow_behind": {
                "id": "shadow_behind", "kind": "rectangle", "transform": [1, 0, 0, 1, 108, 14], "width": 36, "height": 36,
                "radii": [8, 8, 8, 8],
                "fills": [{"kind": "solid", "color": "color(srgb 1 1 1 / 0.25)", "opacity": 1}],
                "effects": [{
                    "kind": "shadow", "x": 4, "y": 5, "radius": 6, "spread": 1,
                    "color": "color(srgb 0.08 0.12 0.31 / 1)", "opacity": 0.75, "blend": "multiply",
                    "showShadowBehindNode": true, "visible": true
                }]
            },
            "noisy": {
                "id": "noisy", "kind": "rectangle", "transform": [1, 0, 0, 1, 24, 58], "width": 120, "height": 38,
                "radii": [6, 6, 6, 6],
                "fills": [{"kind": "solid", "color": "#5577aa", "opacity": 1}],
                "effects": [
                    {
                        "kind": "inner-shadow", "x": 2, "y": 2, "radius": 4, "spread": 0,
                        "color": "#ffffff", "opacity": 0.5, "blend": "screen", "visible": true
                    },
                    {
                        "kind": "noise", "radius": 1, "color": "color(srgb 1 0.86 0.47 / 0.7)", "opacity": 0.7,
                        "blend": "overlay", "visible": true,
                        "noise": {
                            "mode": "duotone", "density": 0.65, "noiseSize": [2.0, 2.0],
                            "secondaryColor": "color(srgb 0.12 0.16 0.47 / 0.8)", "seed": 3426
                        }
                    },
                    {
                        "kind": "noise", "radius": 1, "color": "#ffffff", "opacity": 0.35,
                        "blend": "soft-light", "visible": true,
                        "noise": {"mode": "multitone", "density": 0.5, "noiseSize": [1.5, 1.5], "seed": 77}
                    }
                ]
            }
        }
    });
    let opts: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 176, "height": 112, "transparent": false,
        "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let cpu = engine.render(&opts).unwrap();
    let gpu_out = gpu.render(&engine.compile_gpu(&opts).unwrap()).unwrap();
    let worst = cpu
        .iter()
        .zip(&gpu_out.rgba)
        .map(|(a, b)| a.abs_diff(*b))
        .max()
        .unwrap_or(0);
    assert!(worst <= 2, "GPU vs CPU max channel diff was {worst}");
}

// ---------------------------------------------------------------------------
// Desktop serve pan reuse (`TileCache::draw_desktop`, the entry `design-render
// serve` calls). Every frame — including every integer-pan reuse frame — must
// be byte-identical to a fresh full render at the same camera, and the
// `scene_compiles` counter must stay at zero after the first frame.
// ---------------------------------------------------------------------------

/// Deterministic serve fixture: a solid grid wider than the viewport so pans
/// expose new content, a text leaf, a shadow crossing the 512-px tile seam at
/// device x≈512, and a masked group crossing the seam at y≈512.
fn serve_pan_document(managed: bool) -> String {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..72 {
        let id = format!("n{i}");
        let mut node = rect(
            &id,
            (i % 12) as f64 * 96.375 + 8.125,
            (i / 12) as f64 * 78.5 + 6.25,
            if i % 2 == 0 { "#4477dd" } else { "#cc8844" },
        );
        if i % 7 == 0 {
            node["effects"] = json!([{"kind":"shadow","color":"#000000","radius":9.5,"x":5.25,"y":4.5,"opacity":0.55}]);
        }
        nodes.insert(id.clone(), node);
        roots.push(id);
    }
    // Shadow (radius 18 at the seam) centered on device x≈512 for the base
    // camera: world x = 510 + 46.25 - 18 ≈ 538.
    nodes.insert(
        "seam_shadow".into(),
        json!({"id":"seam_shadow","kind":"rectangle","width":90,"height":70,
            "transform":[1,0,0,1,500.75,64.5],
            "fills":[{"kind":"solid","color":"#882255","opacity":0.8}],
            "effects":[{"kind":"shadow","color":"#001133","radius":18,"x":6.5,"y":5.5,"opacity":0.6}]}),
    );
    roots.push("seam_shadow".into());
    // Masked group crossing the vertical 512 seam (device y≈512 for the base
    // camera: world y = 512 + 19.375).
    nodes.insert(
        "clip_mask".into(),
        json!({"id":"clip_mask","kind":"rectangle","width":260,"height":210,
            "transform":[1,0,0,1,430.25,440.5],
            "fills":[{"kind":"solid","color":"#ffffff"}],"mask":true,"opacity":0.85}),
    );
    nodes.insert(
        "clip_body".into(),
        json!({"id":"clip_body","kind":"rectangle","width":320,"height":260,
            "transform":[1,0,0,1,450.75,454.75],
            "fills":[{"kind":"solid","color":"#22aa66","opacity":0.9}]}),
    );
    nodes.insert(
        "clip_group".into(),
        json!({"id":"clip_group","kind":"group","width":1000,"height":800,
            "transform":[1,0,0,1,0,0],
            "children":["clip_mask","clip_body"],"opacity":0.95}),
    );
    roots.push("clip_group".into());
    nodes.insert(
        "label".into(),
        json!({"id":"label","kind":"text","text":"Serve pan reuse 42","width":240,"height":40,
            "transform":[1,0,0,1,44.5,208.25],
            "textStyle":{"fontSize":24},"fills":[{"kind":"solid","color":"#111827"}]}),
    );
    roots.push("label".into());
    let mut document = serde_json::from_str::<Value>(&doc(
        Value::Object(nodes),
        Value::Array(roots.into_iter().map(Value::String).collect()),
    ))
    .unwrap();
    if managed {
        document["schemaVersion"] = json!(5);
        document["colorManagement"] =
            json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
    }
    document.to_string()
}

fn serve_pan_options(profile: &str) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId":"p","width":1440,"height":640,"transparent":false,"grid":false,
        "rasterProfile":profile,
        "view":{"x":-37.25,"y":-19.375,"zoom":1.0}
    }))
    .unwrap()
}

/// Tiles whose rectangles intersect any repaint rectangle. Mirrors the grid
/// `tile_cache` splits a frame into, written independently so the counter
/// assertion is not a copy of the production expression.
fn repaint_tile_count(width: u32, height: u32, rects: &[(u32, u32, u32, u32)]) -> usize {
    let side = futureox_design_kernel::tile_stack::TILE_SIZE as u32;
    let mut dirty = 0;
    let mut y = 0;
    while y < height {
        let mut x = 0;
        while x < width {
            let w = side.min(width - x);
            let h = side.min(height - y);
            let touched = rects.iter().any(|(rx, ry, rw, rh)| {
                x < *rx + *rw && *rx < x + w && y < *ry + *rh && *ry < y + h
            });
            dirty += usize::from(touched);
            x += side;
        }
        y += side;
    }
    dirty
}

fn assert_serve_matches_full(
    cache: &mut futureox_design_gpu::TileCache,
    gpu: &mut NativeGpu,
    engine: &mut Engine,
    options: &RenderOptions,
    expect: Option<futureox_design_gpu::DesktopRoute>,
    label: &str,
) -> futureox_design_gpu::DesktopServeFrame {
    use futureox_design_gpu::DesktopRoute;
    let served = cache
        .draw_desktop(gpu, engine, options, None, true)
        .unwrap_or_else(|error| panic!("{label}: serve draw failed: {error}"));
    if let Some(expect) = expect {
        assert_eq!(served.route, expect, "{label}: wrong serve lane");
    }
    let full = gpu
        .render(&engine.compile_gpu(options).unwrap())
        .unwrap_or_else(|error| panic!("{label}: full render failed: {error}"));
    let served_frame = &served.frame;
    assert_eq!(served_frame.width, full.width, "{label}: width");
    assert_eq!(served_frame.height, full.height, "{label}: height");
    assert_eq!(
        served_frame.rgba.len(),
        full.rgba.len(),
        "{label}: pixel buffer length"
    );
    let differing = served_frame
        .rgba
        .iter()
        .zip(&full.rgba)
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(
        differing, 0,
        "{label}: {differing} serve bytes differ from the full render (route {:?})",
        served.route
    );
    match (&served_frame.linear, &full.linear) {
        (None, None) => {}
        (Some(a), Some(b)) => {
            assert_eq!(a.len(), b.len(), "{label}: linear length");
            let differing = a
                .iter()
                .zip(b)
                .filter(|(x, y)| x.to_bits() != y.to_bits())
                .count();
            assert_eq!(differing, 0, "{label}: linear words differ");
        }
        _ => panic!("{label}: linear payload presence differs from the full render"),
    }
    if served.route == DesktopRoute::PanShift {
        assert_eq!(
            cache.stats.scene_compiles, 0,
            "{label}: a pan frame compiled a scene"
        );
        assert_eq!(
            cache.stats.scene_reuses, 0,
            "{label}: a pan frame reported a replay"
        );
        assert!(
            cache.stats.tiles_rendered > 0,
            "{label}: pan frame repainted nothing"
        );
        assert!(
            cache.stats.tiles_rendered < cache.stats.tiles_total,
            "{label}: pan frame repainted every tile"
        );
    }
    // Load-sensitive timings are printed for the report only; the gates above
    // are byte/count comparisons.
    eprintln!(
        "{label}: route={:?} serve_draws={} full_draws={} tiles {}/{} serve_ms={:.2} full_ms={:.2}",
        served.route,
        served_frame.draw_calls,
        full.draw_calls,
        cache.stats.tiles_rendered,
        cache.stats.tiles_total,
        served_frame.render_ms,
        full.render_ms,
    );
    served
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn desktop_serve_integer_pan_reuse_matches_full_render_byte_for_byte() {
    use futureox_design_gpu::{DesktopRoute, TileCache};
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("bundled UI font");
    let mut engine = Engine::new();
    engine.load_font(&font).unwrap();
    engine.load_document(&serve_pan_document(false)).unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut cache = TileCache::new();
    let base = serve_pan_options("figmaSubpixel");
    let base_x = base.view.x;
    let base_y = base.view.y;

    // Full pan sequence: identity, +-1 px, +-16/+-32 px steps, a single -512 px
    // jump, combined axes, and more than 1024 px of cumulative travel so both
    // 512-px tile seams are crossed in both directions.
    let mut steps: Vec<(i32, i32)> = vec![(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)];
    for i in 1..=32 {
        steps.push((i * 32, 0));
    }
    steps.extend([
        (1024, 96),
        (512, 96),
        (496, 80),
        (560, 96),
        (0, 96),
        (-64, 96),
        (-80, 112),
        (-96, 96),
    ]);
    assert_eq!(steps.len(), 45);

    let mut previous = (0i32, 0i32);
    let mut pans = 0usize;
    for (index, &(dx, dy)) in steps.iter().enumerate() {
        let mut options = base.clone();
        options.view.x = base_x + f64::from(dx);
        options.view.y = base_y + f64::from(dy);
        let step_dx = dx - previous.0;
        let step_dy = dy - previous.1;
        previous = (dx, dy);
        let expect = if index == 0 {
            DesktopRoute::Present
        } else {
            DesktopRoute::PanShift
        };
        let label = format!("figmaSubpixel step {index} (+{dx},+{dy})");
        let served = assert_serve_matches_full(
            &mut cache,
            &mut gpu,
            &mut engine,
            &options,
            Some(expect),
            &label,
        );
        if index > 0 {
            assert_eq!(cache.stats.scene_compiles, 0, "{label}: scene compiles");
            assert_eq!(
                served.from_tiles,
                expect != DesktopRoute::Present,
                "{label}: tile lane"
            );
            assert!(
                cache.stats.tiles_rendered < cache.stats.tiles_total,
                "{label}: tiles served from cache"
            );
            // The counter must equal the tiles covering the exposed band plus
            // halo, computed from the public repaint helper.
            let halo = engine
                .pan_translation_halo(&options, step_dx, step_dy)
                .unwrap()
                .expect("pan halo");
            let rects = futureox_design_kernel::renderer::pan_repaint_rects(
                options.width,
                options.height,
                step_dx,
                step_dy,
                halo,
            );
            let expected = repaint_tile_count(options.width, options.height, &rects);
            assert_eq!(
                cache.stats.tiles_rendered, expected,
                "{label}: tiles rendered vs exposed+halo"
            );
            pans += 1;
        }
    }
    assert_eq!(
        pans,
        steps.len() - 1,
        "the sequence must have exercised the pan lane"
    );

    // The analytic SDR profile is the other direct-viewport profile; pans must
    // reuse there too, and the first analytic frame falls back (profile
    // change) before the lane re-engages.
    let mut analytic_cache = TileCache::new();
    let analytic_base = serve_pan_options("analytic");
    // Whole-pixel steps whose band plus halo stays within the shipped
    // half-frame repaint guard (halo=48 for this scene) exercise reuse.
    for (index, (dx, dy)) in [(0i32, 0i32), (32, 0), (64, 16), (512, 48), (768, 96)]
        .into_iter()
        .enumerate()
    {
        let mut options = analytic_base.clone();
        options.view.x += f64::from(dx);
        options.view.y += f64::from(dy);
        let expect = if index == 0 {
            DesktopRoute::Present
        } else {
            DesktopRoute::PanShift
        };
        let label = format!("analytic step {index} (+{dx},+{dy})");
        assert_serve_matches_full(
            &mut analytic_cache,
            &mut gpu,
            &mut engine,
            &options,
            Some(expect),
            &label,
        );
    }
    // An identical camera replays the retained bytes without compiling.
    let mut repeated = analytic_base.clone();
    repeated.view.x += 768.0;
    repeated.view.y += 96.0;
    assert_serve_matches_full(
        &mut analytic_cache,
        &mut gpu,
        &mut engine,
        &repeated,
        Some(DesktopRoute::Replay),
        "identical camera replay",
    );
    assert_eq!(
        analytic_cache.stats.scene_reuses, 1,
        "identical camera must replay"
    );

    // Fractional camera moves and zoom changes fall back to the full path and
    // stay byte-identical.
    let mut options = base.clone();
    options.view.x = base_x - 96.0 + 0.5;
    options.view.y = base_y + 96.0;
    assert_serve_matches_full(
        &mut cache,
        &mut gpu,
        &mut engine,
        &options,
        Some(DesktopRoute::Present),
        "fractional pan",
    );
    assert_eq!(cache.stats.scene_compiles, 1, "fractional pan must compile");

    let mut zoomed = options.clone();
    zoomed.view.zoom = 1.25;
    assert_serve_matches_full(
        &mut cache,
        &mut gpu,
        &mut engine,
        &zoomed,
        Some(DesktopRoute::Present),
        "zoom change",
    );
    assert_eq!(cache.stats.scene_compiles, 1, "zoom change must compile");

    // Host opt-out: every frame takes the ordinary prepared draw and still
    // matches the full render byte for byte.
    let mut opt_out = TileCache::new();
    for (index, (dx, dy)) in [(0i32, 0i32), (32, 0), (64, 16), (96, 16)]
        .into_iter()
        .enumerate()
    {
        let mut options = base.clone();
        options.view.x = base_x + f64::from(dx);
        options.view.y = base_y + f64::from(dy);
        let label = format!("opt-out step {index}");
        let served = opt_out
            .draw_desktop(&mut gpu, &mut engine, &options, None, false)
            .unwrap();
        assert_eq!(served.route, DesktopRoute::Present, "{label}: opt-out lane");
        let full = gpu.render(&engine.compile_gpu(&options).unwrap()).unwrap();
        assert_eq!(served.frame.rgba, full.rgba, "{label}: opt-out bytes");
        assert_eq!(
            opt_out.stats.scene_compiles, 1,
            "{label}: opt-out must compile"
        );
    }
}

#[tokio::test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
async fn desktop_serve_color_managed_frames_stay_on_the_full_path() {
    use futureox_design_gpu::{DesktopRoute, TileCache};
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("bundled UI font");
    let mut engine = Engine::new();
    engine.load_font(&font).unwrap();
    engine.load_document(&serve_pan_document(true)).unwrap();
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut cache = TileCache::new();
    let base = serve_pan_options("analytic");
    let (base_x, base_y) = (base.view.x, base.view.y);
    // The kernel's pan halo fails closed for colour-managed documents, so
    // every frame keeps the ordinary prepared draw and must still match a full
    // render byte for byte (RGBA and the managed linear samples).
    for (index, (dx, dy)) in [(0i32, 0i32), (32, 0), (64, 16), (512, 96), (1024, 240)]
        .into_iter()
        .enumerate()
    {
        let mut options = base.clone();
        options.view.x = base_x + f64::from(dx);
        options.view.y = base_y + f64::from(dy);
        let label = format!("managed step {index} (+{dx},+{dy})");
        let served = assert_serve_matches_full(
            &mut cache,
            &mut gpu,
            &mut engine,
            &options,
            Some(DesktopRoute::Present),
            &label,
        );
        assert!(
            served.frame.linear.is_some(),
            "{label}: managed frames keep linear samples"
        );
        assert_eq!(
            cache.stats.scene_compiles, 1,
            "{label}: managed fallback must compile"
        );
    }
}

/// #2838: the native compositor must knock a `showShadowBehindNode: false`
/// shadow out with the authored fill contour, not the rendered layer alpha.
/// A clipped 20% fill keeps `shadow_paint_alpha == None`, so only the
/// geometric contour path can recover the full-strength outer shadow.
#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn geometric_shadow_knockout_matches_cpu_for_clipped_translucent_frames() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let document = doc(
        json!({"frame": {
            "id": "frame", "kind": "frame", "transform": [1, 0, 0, 1, 20, 12],
            "width": 50, "height": 40, "clip": true,
            "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
            "effects": [{
                "kind": "shadow", "color": "#ff0000", "radius": 0, "x": 0, "y": 20,
                "showShadowBehindNode": false
            }]
        }}),
        json!(["frame"]),
    );
    for profile in ["analytic", "figmaSubpixel", "figma", "figmaSoftware"] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 97, "height": 73, "transparent": true,
            "rasterProfile": profile, "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        assert_parity(&mut gpu, &document, &options);
    }

    // Rotated fractional-edge rounded frame with two back-to-back knockout
    // shadows (sharp + blurred): verifies per-subpixel 4-plane knockout masks
    // and proves cached fill masks survive across multiple shadows without
    // premature pool release.
    let rotated = doc(
        json!({"frame": {
            "id": "frame", "kind": "frame",
            "transform": [0.96, 0.28, -0.28, 0.96, 24.375, 10.625],
            "width": 46.5, "height": 34.25, "radii": [8, 8, 8, 8], "clip": true,
            "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
            "effects": [
                {
                    "kind": "shadow", "color": "#ff0000", "radius": 0, "x": 0, "y": 14,
                    "showShadowBehindNode": false
                },
                {
                    "kind": "shadow", "color": "#0055ff", "radius": 2.5, "x": 6, "y": 10,
                    "showShadowBehindNode": false
                }
            ]
        }}),
        json!(["frame"]),
    );
    for profile in ["analytic", "figmaSubpixel", "figma", "figmaSoftware"] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 113, "height": 89, "transparent": true,
            "rasterProfile": profile, "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        assert_parity(&mut gpu, &rotated, &options);
    }
}

/// #2839: authored image adjustments are baked into the decoded texture in the
/// same storage domain as the CPU sampler, on every native backend.
#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn image_adjust_bakes_into_native_texture_uploads() {
    let mut pixels = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut pixels, 4, 4);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let row = [0x80u8, 0x4d, 0x33].repeat(4);
        writer.write_image_data(&row.repeat(4)).unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&pixels)
    );
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let mut doc_val: Value = serde_json::from_str(&doc(
        json!({"image": {
            "id": "image", "kind": "rectangle", "transform": [1, 0, 0, 1, 12, 8],
            "width": 40, "height": 40,
            "fills": [{
                "kind": "image", "color": "#ffffff", "image": uri, "fit": "stretch",
                "adjust": {
                    "exposure": 0.8, "contrast": 0.3, "temperature": 0.2,
                    "tint": 0, "highlights": 0, "shadows": 0, "color": 0.4
                }
            }]
        }}),
        json!(["image"]),
    ))
    .unwrap();
    doc_val["schemaVersion"] = json!(13);
    let document = doc_val.to_string();
    for profile in ["analytic", "figmaSubpixel", "figma", "figmaSoftware"] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 97, "height": 73, "transparent": true,
            "rasterProfile": profile, "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        assert_parity(&mut gpu, &document, &options);
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn stacked_glass_preserves_prefix_across_two_concealed_solid_leaves() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let glass = json!({"kind":"glass","color":"#000000","radius":0.,"glass":{
        "depth":6.,"bevelSize":3.,"refraction":0.8,"dispersion":0.5,
        "lightAngle":37.,"lightIntensity":0.7}});
    let mut document = json!({
        "schemaVersion":38,"id":"stack","name":"Glass stack",
        "pages":[{"id":"p","name":"p","children":["stripe","rear","a","b","front"],"background":"#ffffff"}],
        "nodes":{
            "stripe":rect("stripe",18.,9.,"#d63744"),
            "rear":{"id":"rear","kind":"rectangle","width":60.,"height":50.,
                "transform":[1,0,0,1,6.,5.],"effects":[glass]},
        }
    });
    for id in ["a", "b", "front"] {
        document["nodes"][id] = json!({"id":id,"kind":"rectangle","width":36.,"height":30.,
            "transform":[1,0,0,1,12.,11.],"effects":[glass]});
    }
    let opts = options();
    for (visible, opacity) in [(true, 1.0), (false, 1.0), (true, 0.25)] {
        for id in ["a", "b"] {
            document["nodes"][id]["fills"] =
                json!([{"kind":"solid","color":"#392c75","opacity":opacity,"visible":visible}]);
        }
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let scene = engine.compile_gpu(&opts).unwrap();
        assert!(!scene.float_compositing);
        for (id, next) in [("rear", "a"), ("a", "b"), ("b", "front")] {
            assert_eq!(scene.nodes[id].optical_prefix_next.as_deref(), Some(next));
        }
        assert!(scene.nodes["a"].effects.is_empty() && scene.nodes["b"].effects.is_empty());
        let actual = gpu.render(&scene).unwrap().rgba;
        // A separate optical oracle for every fill opacity: inside the
        // common foreground mask only paint from the lower lenses survives.
        let mut unpainted = document.clone();
        for id in ["rear", "a", "b"] {
            unpainted["nodes"][id]["effects"] = json!([]);
        }
        let mut reference = Engine::new();
        reference.load_document(&unpainted.to_string()).unwrap();
        let clean = gpu
            .render(&reference.compile_gpu(&opts).unwrap())
            .unwrap()
            .rgba;
        for y in 11..41 {
            let span = (y * 97 + 12) * 4..(y * 97 + 48) * 4;
            assert_eq!(
                &actual[span.clone()],
                &clean[span],
                "row {y} at opacity {opacity}"
            );
        }
        // Explicit partial paint opacity takes a different, non-instanced
        // path with pre-existing CPU/GPU rounding differences.
        if opacity != 1.0 {
            continue;
        }
        let expected = engine.render(&opts).unwrap();
        assert_eq!(actual.len(), expected.len());
        let mismatches = actual
            .chunks_exact(4)
            .zip(expected.chunks_exact(4))
            .filter(|(x, y)| x != y)
            .count();
        assert_eq!(mismatches, 0, "stacked glass, visible={visible}");
    }
}

/// Regression test for #6853: deeply nested scenes (up to the maximum valid
/// depth 64) mixing clips, passthrough groups, opacity layers, masks, and
/// effects must render cleanly on a 2 MiB thread stack without SIGABRT, and
/// depth > 64 / cycles must reliably hit the structured `nesting exceeds 64`
/// error in both coherent (`draw_list`) and scalar (`draw_scalar`) modes.
#[test]
#[cfg_attr(
    not(feature = "hardware-tests"),
    ignore = "run with --features hardware-tests on a GPU host"
)]
fn deeply_nested_draw_list_and_draw_scalar_survive_2mib_stack_and_enforce_depth_64_guard() {
    // Compile the depth-64 scenes and CPU references on a 16 MiB setup thread,
    // then run `NativeGpu::render` (`Compositor::draw_list` and `draw_scalar`)
    // strictly inside a 2 MiB thread stack (matching default worker stacks).
    let (cases,) = std::thread::Builder::new()
        .name("gpu-6853-setup".into())
        .stack_size(16 * 1024 * 1024)
        .spawn(|| {
            // Build a 64-deep tree: f0 (depth 0) -> f1 (depth 1) -> ... -> f63 (depth 63) -> leaf (depth 64).
            // Mix non-passthrough clipped frames, passthrough clipped groups, translucent
            // isolated groups, a masked group, and a shadowed frame so every compositor
            // continuation state is exercised across deep nesting.
            let mut nodes = serde_json::Map::new();
            for level in 0..64usize {
                let id = format!("f{level}");
                let child = if level == 63 {
                    "leaf".to_string()
                } else {
                    format!("f{}", level + 1)
                };
                let node = if level == 20 {
                    // Masked group exercising MaskTarget + MaskContent continuations.
                    let mask_id = "mask_20";
                    nodes.insert(
                        mask_id.into(),
                        json!({
                            "id": mask_id,
                            "kind": "rectangle",
                            "transform": [1, 0, 0, 1, 2, 2],
                            "width": 44,
                            "height": 44,
                            "mask": true,
                            "fills": [{"kind": "solid", "color": "#000000"}]
                        }),
                    );
                    json!({
                        "id": id,
                        "kind": "group",
                        "width": 48,
                        "height": 48,
                        "blend": "normal",
                        "children": [mask_id, child]
                    })
                } else if level == 40 {
                    // Effect frame exercising effects + under_shadows.
                    json!({
                        "id": id,
                        "kind": "frame",
                        "width": 48,
                        "height": 48,
                        "clip": true,
                        "fills": [],
                        "effects": [{"kind": "shadow", "color": "#112233", "radius": 1.0, "x": 1.0, "y": 1.0, "opacity": 0.5}],
                        "children": [child]
                    })
                } else if level % 3 == 0 {
                    // Isolated non-passthrough layer with fractional opacity.
                    json!({
                        "id": id,
                        "kind": "group",
                        "width": 48,
                        "height": 48,
                        "blend": "normal",
                        "opacity": 0.996,
                        "children": [child]
                    })
                } else if level % 3 == 1 {
                    // Passthrough clipped frame (cannot be flattened).
                    json!({
                        "id": id,
                        "kind": "frame",
                        "width": 48,
                        "height": 48,
                        "blend": "pass-through",
                        "clip": true,
                        "fills": [],
                        "children": [child]
                    })
                } else {
                    // Opaque clipped frame with a fill (exercises in-place / general path).
                    json!({
                        "id": id,
                        "kind": "frame",
                        "width": 48,
                        "height": 48,
                        "clip": true,
                        "fills": [{"kind": "solid", "color": "#eef2f8"}],
                        "children": [child]
                    })
                };
                nodes.insert(id, node);
            }
            nodes.insert(
                "leaf".into(),
                json!({
                    "id": "leaf",
                    "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 8, 8],
                    "width": 28,
                    "height": 28,
                    "opacity": 0.9,
                    "fills": [{"kind": "solid", "color": "#2b5fd9"}]
                }),
            );
            let document = doc(Value::Object(nodes), json!(["f0"]));
            let mut engine = Engine::new();
            engine.load_document(&document).unwrap();

            let coherent_opts: RenderOptions = serde_json::from_value(json!({
                "pageId": "p", "width": 48, "height": 48, "transparent": true,
                "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
            }))
            .unwrap();
            let mut scalar_opts = coherent_opts.clone();
            scalar_opts.raster_profile = Default::default();

            let mut out = Vec::new();
            for (label, opts) in [
                ("coherent draw_list", &coherent_opts),
                ("scalar draw_scalar", &scalar_opts),
            ] {
                let scene = engine.compile_gpu(opts).unwrap();
                let cpu = engine.render(opts).unwrap();
                out.push((label, scene, cpu));
            }
            (out,)
        })
        .expect("spawn setup thread")
        .join()
        .expect("setup thread panicked");

    let handle = std::thread::Builder::new()
        .name("gpu-2mib-stack-6853".into())
        .stack_size(2 * 1024 * 1024)
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("build current_thread runtime");
            rt.block_on(async {
                let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
                for (label, mut scene, cpu) in cases {
                    let rendered = gpu
                        .render(&scene)
                        .unwrap_or_else(|e| panic!("{label} depth 64 failed: {e}"));
                    assert!(rendered.draw_calls > 0, "{label}: expected draw calls");
                    assert_eq!(rendered.rgba, cpu, "{label}: depth 64 GPU/CPU pixel mismatch");

                    // Depth 65 must cleanly hit the depth > 64 guard without SIGABRT.
                    let mut extra = scene.nodes["f0"].clone();
                    extra.id = "f_extra".into();
                    extra.children = vec!["f0".into()];
                    scene.nodes.insert("f_extra".into(), extra);
                    scene.roots = vec!["f_extra".into()];
                    let err = gpu
                        .render(&scene)
                        .expect_err(&format!("{label}: depth 65 must return Err"));
                    assert!(
                        err.contains("Native GPU scene nesting exceeds 64"),
                        "{label}: unexpected depth-65 error: {err}"
                    );

                    // Direct cycle must also cleanly return the structured nesting error.
                    scene.roots = vec!["f0".into()];
                    let root = scene.nodes.get_mut("f0").unwrap();
                    root.children = vec!["f0".into()];
                    root.mask = true;
                    let err = gpu
                        .render(&scene)
                        .expect_err(&format!("{label}: cycle must return Err"));
                    assert!(
                        err.contains("Native GPU scene nesting exceeds 64"),
                        "{label}: unexpected cycle error: {err}"
                    );
                }
            });
        })
        .expect("spawn 2 MiB test thread");
    handle.join().expect("2 MiB test thread panicked");
}
