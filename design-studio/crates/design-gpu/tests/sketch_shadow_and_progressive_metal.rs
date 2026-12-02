//! Hardware Apple Metal / WebGPU parity suite for the 18-class Sketch shadow
//! matrix, analytical rounded/rotated shadow spread, and steep radial
//! progressive blur constant-radius GPU plates (Issues #177 and #473).

use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::import_sketch_report;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{json, Value};

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn stored_zip(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let crc = crc32_ieee(data);
        let len = data.len() as u32;
        let nlen = name.len() as u16;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&nlen.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&nlen.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    let count = entries.len() as u16;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn make_sketch(color_space: u32, artboards: Vec<Value>) -> Vec<u8> {
    let doc = json!({
        "_class": "document",
        "do_objectID": "doc-metal",
        "colorSpace": color_space,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/p1"}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": "p1",
        "name": "MetalParity",
        "layers": artboards
    });
    let meta = json!({"version": 168});
    stored_zip(&[
        ("meta.json", serde_json::to_vec(&meta).unwrap()),
        ("document.json", serde_json::to_vec(&doc).unwrap()),
        ("pages/p1.json", serde_json::to_vec(&page).unwrap()),
    ])
}

fn scolor(r: f64, g: f64, b: f64, a: f64) -> Value {
    json!({"_class": "color", "red": r, "green": g, "blue": b, "alpha": a})
}

fn sshadow(class: &str, r: f64, x: f64, y: f64, spread: f64, rgba: [f64; 4]) -> Value {
    json!({
        "_class": class,
        "isEnabled": true,
        "blurRadius": r,
        "offsetX": x,
        "offsetY": y,
        "spread": spread,
        "color": scolor(rgba[0], rgba[1], rgba[2], rgba[3]),
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
    })
}

fn rpoints(cr: f64) -> Value {
    let pt = |s: &str| {
        json!({
            "_class": "curvePoint",
            "cornerRadius": cr,
            "curveFrom": s,
            "curveMode": 1,
            "curveTo": s,
            "hasCurveFrom": false,
            "hasCurveTo": false,
            "point": s,
            "pointRadiusBehaviour": 1
        })
    };
    json!([pt("{0, 0}"), pt("{1, 0}"), pt("{1, 1}"), pt("{0, 1}")])
}

#[allow(clippy::too_many_arguments)]
fn srect(
    id: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    cr: f64,
    rot: f64,
    opacity: f64,
    fill: Option<[f64; 4]>,
    border: Option<f64>,
    shadows: Vec<Value>,
    inner: Vec<Value>,
) -> Value {
    let fills = match fill {
        Some(c) => json!([{
            "_class": "fill",
            "isEnabled": true,
            "fillType": 0,
            "color": scolor(c[0], c[1], c[2], c[3]),
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
        }]),
        None => json!([]),
    };
    let borders = match border {
        Some(bw) => json!([{
            "_class": "border",
            "isEnabled": true,
            "fillType": 0,
            "position": 0,
            "thickness": bw,
            "color": scolor(0.2, 0.4, 0.6, 1.0),
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1}
        }]),
        None => json!([]),
    };
    json!({
        "_class": "rectangle",
        "do_objectID": id,
        "name": id,
        "isVisible": true,
        "rotation": rot,
        "fixedRadius": cr,
        "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
        "points": rpoints(cr),
        "isClosed": true,
        "booleanOperation": -1,
        "style": {
            "_class": "style",
            "borderOptions": {"_class": "borderOptions", "isEnabled": true, "lineCapStyle": 0, "lineJoinStyle": 0, "dashPattern": []},
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": opacity},
            "fills": fills,
            "borders": borders,
            "shadows": shadows,
            "innerShadows": inner
        }
    })
}

fn artboard(id: &str, x: f64, w: f64, h: f64, layers: Vec<Value>) -> Value {
    json!({
        "_class": "artboard",
        "do_objectID": id,
        "name": id,
        "isVisible": true,
        "hasBackgroundColor": true,
        "includeBackgroundColorInExport": true,
        "backgroundColor": scolor(1., 1., 1., 1.),
        "frame": {"_class": "rect", "x": x, "y": 0, "width": w, "height": h},
        "layers": layers
    })
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_18_class_shadow_matrix_and_spread_metal_cpu_parity() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let fill = Some([0.2, 0.4, 0.6, 1.0]);
    let b50 = [0., 0., 0., 0.5];
    let blue55 = [37. / 255., 99. / 255., 235. / 255., 0.55];

    let cells: Vec<(&str, Vec<Value>)> = vec![
        ("control", vec![srect("c0", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![])]),
        ("drop-hard", vec![srect("c1", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 0., 8., 12., 0., b50)], vec![])]),
        ("drop-blur4", vec![srect("c2", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 4., 8., 12., 0., b50)], vec![])]),
        ("drop-blur16", vec![srect("c3", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 16., 8., 12., 0., b50)], vec![])]),
        ("drop-fractional", vec![srect("c4", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 5.5, 3.25, 6.75, 0., b50)], vec![])]),
        ("drop-spread-positive", vec![srect("c5", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 8., 6., 10., 6., b50)], vec![])]),
        ("drop-spread-negative", vec![srect("c6", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 8., 6., 10., -4., b50)], vec![])]),
        ("inner-hard", vec![srect("c7", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![sshadow("innerShadow", 0., 6., 8., 0., b50)])]),
        ("inner-blur12", vec![srect("c8", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![sshadow("innerShadow", 12., 6., 8., 0., b50)])]),
        ("inner-spread-positive", vec![srect("c9", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![sshadow("innerShadow", 8., 4., 6., 5., b50)])]),
        ("inner-spread-negative", vec![srect("c10", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![], vec![sshadow("innerShadow", 8., 4., 6., -3., b50)])]),
        ("drop-multiple", vec![srect("c11", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![
            sshadow("shadow", 0., 10., 10., 0., [225. / 255., 29. / 255., 72. / 255., 0.8]),
            sshadow("shadow", 0., 18., 18., 0., [37. / 255., 99. / 255., 235. / 255., 0.8]),
        ], vec![])]),
        ("group-opacity", vec![srect("c12", 40., 48., 96., 64., 0., 0., 0.5, fill, None, vec![sshadow("shadow", 8., 8., 12., 0., b50)], vec![])]),
        ("drop-rotated37", vec![srect("c13", 80., 88., 96., 64., 0., -37., 1., fill, None, vec![sshadow("shadow", 8., 8., 12., 0., b50)], vec![])]),
        ("stroke-only-shadow", vec![srect("c14", 40., 48., 96., 64., 0., 0., 1., None, Some(8.), vec![sshadow("shadow", 8., 4., 6., 0., b50)], vec![])]),
        ("drop-colored", vec![srect("c15", 40., 48., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 10., 8., 12., 0., blue55)], vec![])]),
        ("drop-wide64", vec![srect("c16", 80., 88., 96., 64., 0., 0., 1., fill, None, vec![sshadow("shadow", 64., 0., 24., 0., b50)], vec![])]),
        ("proper-group-opacity", vec![json!({
            "_class": "group",
            "do_objectID": "c17-g",
            "name": "IsoGroup",
            "isVisible": true,
            "frame": {"_class": "rect", "x": 40, "y": 48, "width": 100, "height": 84},
            "style": {"_class": "style", "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 0.5}},
            "layers": [
                srect("c17-a", 0., 0., 64., 64., 0., 0., 1., Some([225. / 255., 29. / 255., 72. / 255., 1.]), None, vec![], vec![]),
                srect("c17-b", 32., 20., 64., 64., 0., 0., 1., Some([37. / 255., 99. / 255., 235. / 255., 1.]), None, vec![], vec![]),
            ]
        })]),
        ("circ12-spread-pos", vec![srect("c18", 80., 96., 96., 64., 12., 0., 1., fill, None, vec![sshadow("shadow", 4., 6., 8., 8., b50)], vec![])]),
        ("circ12-spread-neg", vec![srect("c19", 80., 96., 96., 64., 12., 0., 1., fill, None, vec![sshadow("shadow", 4., 6., 8., -6., b50)], vec![])]),
        ("inner-circ12-spread-pos", vec![srect("c20", 80., 96., 96., 64., 12., 0., 1., fill, None, vec![], vec![sshadow("innerShadow", 4., 4., 6., 8., b50)])]),
        ("rot37-spread-pos", vec![srect("c21", 80., 88., 96., 64., 0., -37., 1., fill, None, vec![sshadow("shadow", 4., 6., 8., 8., b50)], vec![])]),
        ("oval-spread-pos", vec![{
            let k = 0.2761423749153966;
            json!({
                "_class": "oval", "do_objectID": "c22", "name": "c22", "isVisible": true, "rotation": 0.0,
                "frame": {"_class": "rect", "x": 80, "y": 80, "width": 96, "height": 96},
                "points": [
                    {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.5, 0}", "curveFrom": format!("{{{}, 0}}", 0.5 + k), "curveTo": format!("{{{}, 0}}", 0.5 - k), "pointRadiusBehaviour": 1},
                    {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{1, 0.5}", "curveFrom": format!("{{1, {}}}", 0.5 + k), "curveTo": format!("{{1, {}}}", 0.5 - k), "pointRadiusBehaviour": 1},
                    {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.5, 1}", "curveFrom": format!("{{{}, 1}}", 0.5 - k), "curveTo": format!("{{{}, 1}}", 0.5 + k), "pointRadiusBehaviour": 1},
                    {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 2, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0, 0.5}", "curveFrom": format!("{{0, {}}}", 0.5 - k), "curveTo": format!("{{0, {}}}", 0.5 + k), "pointRadiusBehaviour": 1}
                ],
                "isClosed": true, "booleanOperation": -1,
                "style": {
                    "_class": "style",
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": scolor(0.2, 0.4, 0.6, 1.0)}],
                    "shadows": [sshadow("shadow", 4., 6., 8., 12., b50)]
                }
            })
        }]),
        ("tri-miter-spread-pos", vec![json!({
            "_class": "shapePath", "do_objectID": "c23", "name": "c23", "isVisible": true, "rotation": 0.0,
            "frame": {"_class": "rect", "x": 80, "y": 80, "width": 96, "height": 96},
            "points": [
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{0.5, 0}", "curveFrom": "{0.5, 0}", "curveTo": "{0.5, 0}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{1, 1}", "curveFrom": "{1, 1}", "curveTo": "{1, 1}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false, "point": "{0, 1}", "curveFrom": "{0, 1}", "curveTo": "{0, 1}", "pointRadiusBehaviour": 1}
            ],
            "isClosed": true, "booleanOperation": -1,
            "style": {
                "_class": "style",
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": scolor(0.2, 0.4, 0.6, 1.0)}],
                "shadows": [sshadow("shadow", 4., 0., 0., 12., b50)]
            }
        })]),
        ("bezier-blob-spread-pos", vec![json!({
            "_class": "shapePath", "do_objectID": "c24", "name": "c24", "isVisible": true, "rotation": 0.0,
            "frame": {"_class": "rect", "x": 76, "y": 76, "width": 104, "height": 104},
            "points": [
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.45, 0.05}", "curveFrom": "{0.82, 0.02}", "curveTo": "{0.12, 0.08}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.95, 0.48}", "curveFrom": "{0.98, 0.85}", "curveTo": "{0.92, 0.18}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.52, 0.94}", "curveFrom": "{0.18, 0.96}", "curveTo": "{0.86, 0.92}", "pointRadiusBehaviour": 1},
                {"_class": "curvePoint", "cornerRadius": 0, "curveMode": 4, "hasCurveFrom": true, "hasCurveTo": true, "point": "{0.08, 0.55}", "curveFrom": "{0.04, 0.22}", "curveTo": "{0.12, 0.88}", "pointRadiusBehaviour": 1}
            ],
            "isClosed": true, "booleanOperation": -1,
            "style": {
                "_class": "style",
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": scolor(0.2, 0.4, 0.6, 1.0)}],
                "shadows": [sshadow("shadow", 6., 4., 6., 10., b50)]
            }
        })]),
    ];

    for cs in [1u32, 2u32] {
        let artboards: Vec<Value> = cells
            .iter()
            .enumerate()
            .map(|(i, (name, layers))| artboard(name, (i as f64) * 300., 256., 256., layers.clone()))
            .collect();
        let bytes = make_sketch(cs, artboards);
        let report = import_sketch_report(&bytes).expect("import sketch");
        let doc_json = serde_json::to_string(&report.document).unwrap();
        let page_id = report.document.pages[0].id.clone();

        let mut engine = Engine::new();
        engine.load_document(&doc_json).unwrap();

        for (i, (name, _)) in cells.iter().enumerate() {
            let scales: &[f64] = if *name == "drop-wide64" {
                &[1.0, 2.0, 3.0]
            } else {
                &[1.0, 2.0]
            };
            for &scale in scales {
                let px = (256. * scale).round() as u32;
                let opts = RenderOptions {
                    page_id: page_id.clone(),
                    width: px,
                    height: px,
                    view: View {
                        x: -(i as f64) * 300. * scale,
                        y: 0.,
                        zoom: scale,
                    },
                    transparent: false,
                    grid: false,
                    pixel_preview: None,
                    animation: None,
                    raster_profile: RasterProfile::Analytic,
                    interactive_effects: false,
                    checkerboard: false,
                };
                let scene = engine.compile_gpu(&opts).expect("compile_gpu");
                let cpu = engine.render(&opts).expect("cpu render");
                let metal = gpu.render(&scene).expect("metal render");
                assert!(
                    metal.peak_texture_bytes <= 256 * 1024 * 1024,
                    "{name} cs={cs} {scale}x exceeded 256 MiB: {}",
                    metal.peak_texture_bytes
                );
                let max_diff = cpu
                    .iter()
                    .zip(&metal.rgba)
                    .map(|(&a, &b)| a.abs_diff(b))
                    .max()
                    .unwrap_or(0);
                assert!(
                    max_diff <= 1,
                    "{name} cs={cs} {scale}x CPU vs Metal max_diff={max_diff}"
                );
            }
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_progressive_radial_plates_metal_optical_accuracy() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();

    // Backdrop with high-contrast vertical stripes + dark top bar (y = 0..16) to verify
    // zero out-of-bounds bilinear downsampling bleed and radial elliptical plate accuracy!
    let mut backdrop_layers = vec![
        srect("bg-base", 0., 0., 192., 144., 0., 0., 1., Some([0.96, 0.96, 0.98, 1.]), None, vec![], vec![]),
        srect("bg-topbar", 0., 0., 192., 16., 0., 0., 1., Some([0.05, 0.08, 0.14, 1.]), None, vec![], vec![]),
    ];
    let palette = [
        [0.91, 0.16, 0.29, 1.],
        [0.14, 0.39, 0.92, 1.],
        [0.09, 0.64, 0.36, 1.],
        [0.95, 0.62, 0.08, 1.],
    ];
    for i in 0..8 {
        backdrop_layers.push(srect(
            &format!("stripe-{i}"),
            (i * 24) as f64,
            16.,
            12.,
            128.,
            0.,
            0.,
            1.,
            Some(palette[i % 4]),
            None,
            vec![],
            vec![],
        ));
    }

    let radial_blur = |blur_type: u32, aspect: f64, sat: f64| {
        json!({
            "_class": "blur",
            "isEnabled": true,
            "type": blur_type,
            "radius": 12.0,
            "saturation": sat,
            "isProgressive": true,
            "gradient": {
                "_class": "gradient",
                "gradientType": 1,
                "elipseLength": aspect,
                "from": "{0.5, 0.5}",
                "to": "{0.85, 0.5}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": scolor(0., 0., 0., 0.)},
                    {"_class": "gradientStop", "position": 0.45, "color": scolor(0., 0., 0., 0.35)},
                    {"_class": "gradientStop", "position": 1.0, "color": scolor(0., 0., 0., 1.0)}
                ]
            }
        })
    };

    let mut ab_ellipse_layers = backdrop_layers.clone();
    ab_ellipse_layers.push(json!({
        "_class": "rectangle",
        "do_objectID": "lens-ellipse",
        "name": "LensEllipse",
        "isVisible": true,
        "rotation": 0.0,
        "fixedRadius": 0.0,
        "frame": {"_class": "rect", "x": 16, "y": 12, "width": 160, "height": 120},
        "points": rpoints(0.),
        "isClosed": true,
        "booleanOperation": -1,
        "style": {
            "_class": "style",
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": scolor(1., 1., 1., 0.02)}],
            "blur": radial_blur(3, 0.5, 1.0)
        }
    }));

    let mut ab_layer_radial = vec![srect(
        "layer-bg",
        0.,
        0.,
        192.,
        144.,
        0.,
        0.,
        1.,
        Some([1., 1., 1., 1.]),
        None,
        vec![],
        vec![],
    )];
    ab_layer_radial.push(json!({
        "_class": "group",
        "do_objectID": "layer-rad-grp",
        "name": "LayerRadialGrp",
        "isVisible": true,
        "frame": {"_class": "rect", "x": 24, "y": 18, "width": 144, "height": 108},
        "style": {
            "_class": "style",
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
            "blur": radial_blur(0, 0.6, 1.0)
        },
        "layers": [
            srect("lr-a", 0., 0., 72., 108., 0., 0., 1., Some([0.9, 0.15, 0.25, 1.]), None, vec![], vec![]),
            srect("lr-b", 72., 0., 72., 108., 0., 0., 1., Some([0.15, 0.4, 0.92, 1.]), None, vec![], vec![]),
        ]
    }));

    let archive = make_sketch(
        1,
        vec![
            artboard("radial-ellipse-05", 0., 192., 144., ab_ellipse_layers),
            artboard("layer-radial", 240., 192., 144., ab_layer_radial),
        ],
    );
    let report = import_sketch_report(&archive).expect("import progressive");
    let page_id = report.document.pages[0].id.clone();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&report.document).unwrap())
        .unwrap();

    for (idx, name) in [(0usize, "radial-ellipse-05"), (1usize, "layer-radial")] {
        for scale in [1.0, 2.0] {
            let w = (192. * scale) as u32;
            let h = (144. * scale) as u32;
            let opts = RenderOptions {
                page_id: page_id.clone(),
                width: w,
                height: h,
                view: View {
                    x: -(idx as f64) * 240. * scale,
                    y: 0.,
                    zoom: scale,
                },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            };
            let scene = engine.compile_gpu(&opts).unwrap();
            let cpu = engine.render(&opts).unwrap();
            let metal = gpu.render(&scene).unwrap();
            assert!(
                metal.draw_calls >= 15,
                "{name} {scale}x expected multi-plate GPU passes, got {}",
                metal.draw_calls
            );

            // Full-frame AND interior comparison now that PR #1534 + #1539 are merged on main!
            let (mut full_changed, mut full_gt1, mut full_gt16, mut full_max) = (0usize, 0usize, 0usize, 0u8);
            for (a, b) in cpu.chunks_exact(4).zip(metal.rgba.chunks_exact(4)) {
                let d = (0..4).map(|c| a[c].abs_diff(b[c])).max().unwrap_or(0);
                full_max = full_max.max(d);
                if d > 0 { full_changed += 1; }
                if d > 1 { full_gt1 += 1; }
                if d > 16 { full_gt16 += 1; }
            }
            let mut over16 = 0usize;
            let mut max_interior = 0u8;
            let margin = (6. * scale) as u32;
            for y in (12 * scale as u32 + margin)..(132 * scale as u32 - margin) {
                for x in (16 * scale as u32 + margin)..(176 * scale as u32 - margin) {
                    let off = ((y * w + x) * 4) as usize;
                    let d = (0..3)
                        .map(|c| cpu[off + c].abs_diff(metal.rgba[off + c]))
                        .max()
                        .unwrap();
                    max_interior = max_interior.max(d);
                    if d > 16 {
                        over16 += 1;
                    }
                }
            }
            eprintln!(
                "PROGRESSIVE_CPU_METAL {name} {scale}x full_changed={full_changed} full_gt1={full_gt1} full_gt16={full_gt16} full_max={full_max} interior_gt16={over16} interior_max={max_interior} draw_calls={} peak_tex_bytes={}",
                metal.draw_calls, metal.peak_texture_bytes
            );
            assert_eq!(
                full_gt16, 0,
                "{name} {scale}x full-frame full_gt16={full_gt16} full_max={full_max} (PR #1534 + #1539 combined must have 0 boundary >16 drift!)"
            );
            assert_eq!(
                over16, 0,
                "{name} {scale}x interior over16={over16} max_interior={max_interior}"
            );
            assert!(
                max_interior <= 8,
                "{name} {scale}x interior max_interior={max_interior}"
            );
        }
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_rotated_and_saturated_progressive_backdrop_metal_cpu_parity() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();

    let backdrop_layers_for = |prefix: &str| -> Vec<Value> {
        let mut layers = vec![
            srect(&format!("{prefix}-bg-base"), 0., 0., 192., 144., 0., 0., 1., Some([0.96, 0.96, 0.98, 1.]), None, vec![], vec![]),
            srect(&format!("{prefix}-bg-topbar"), 0., 0., 192., 16., 0., 0., 1., Some([0.05, 0.08, 0.14, 1.]), None, vec![], vec![]),
        ];
        let palette = [
            [0.91, 0.16, 0.29, 1.],
            [0.14, 0.39, 0.92, 1.],
            [0.09, 0.64, 0.36, 1.],
            [0.96, 0.62, 0.04, 1.],
        ];
        for i in 0..8 {
            layers.push(srect(
                &format!("{prefix}-stripe-{i}"),
                (i * 24) as f64,
                16.,
                16.,
                128.,
                0.,
                0.,
                1.,
                Some(palette[i % 4]),
                None,
                vec![],
                vec![],
            ));
        }
        layers
    };

    let lens = |id: &str, rot: f64, x: f64, y: f64, w: f64, h: f64, blur: Value, fill_alpha: f64| {
        json!({
            "_class": "rectangle",
            "do_objectID": id,
            "name": id,
            "isVisible": true,
            "rotation": rot,
            "fixedRadius": 0.0,
            "frame": {"_class": "rect", "x": x, "y": y, "width": w, "height": h},
            "points": rpoints(0.),
            "isClosed": true,
            "booleanOperation": -1,
            "style": {
                "_class": "style",
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1},
                "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": scolor(1., 1., 1., fill_alpha)}],
                "blur": blur
            }
        })
    };

    let mut rot_lin = backdrop_layers_for("lin");
    rot_lin.push(lens(
        "lens-rot-lin",
        22.0,
        24.,
        10.,
        144.,
        92.,
        json!({
            "_class": "blur", "isEnabled": true, "type": 3, "radius": 14.0, "saturation": 0.3, "isProgressive": true,
            "gradient": {
                "_class": "gradient", "gradientType": 0, "elipseLength": 0.0, "from": "{0, 0.5}", "to": "{1, 0.5}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": scolor(0., 0., 0., 0.)},
                    {"_class": "gradientStop", "position": 0.45, "color": scolor(0., 0., 0., 0.35)},
                    {"_class": "gradientStop", "position": 1.0, "color": scolor(0., 0., 0., 1.0)}
                ]
            }
        }),
        0.06,
    ));

    let mut rot_rad = backdrop_layers_for("rad");
    rot_rad.push(lens(
        "lens-rot-rad",
        -17.0,
        24.,
        26.,
        144.,
        92.,
        json!({
            "_class": "blur", "isEnabled": true, "type": 3, "radius": 14.0, "saturation": 1.15, "isProgressive": true,
            "gradient": {
                "_class": "gradient", "gradientType": 1, "elipseLength": 0.65, "from": "{0.5, 0.5}", "to": "{0.88, 0.5}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": scolor(0., 0., 0., 0.)},
                    {"_class": "gradientStop", "position": 0.4, "color": scolor(0., 0., 0., 0.9)},
                    {"_class": "gradientStop", "position": 1.0, "color": scolor(0., 0., 0., 0.2)}
                ]
            }
        }),
        0.04,
    ));

    let mut sat_piecewise = backdrop_layers_for("sat");
    sat_piecewise.push(lens(
        "lens-sat-piecewise",
        0.0,
        16.,
        16.,
        160.,
        112.,
        json!({
            "_class": "blur", "isEnabled": true, "type": 3, "radius": 16.0, "saturation": 1.35, "isProgressive": true,
            "gradient": {
                "_class": "gradient", "gradientType": 0, "elipseLength": 0.0, "from": "{0, 0.5}", "to": "{1, 0.5}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": scolor(0., 0., 0., 0.)},
                    {"_class": "gradientStop", "position": 0.3, "color": scolor(0., 0., 0., 0.85)},
                    {"_class": "gradientStop", "position": 0.65, "color": scolor(0., 0., 0., 0.2)},
                    {"_class": "gradientStop", "position": 1.0, "color": scolor(0., 0., 0., 1.0)}
                ]
            }
        }),
        0.06,
    ));

    let archive = make_sketch(
        0,
        vec![
            artboard("rot-linear-desat", 0., 192., 144., rot_lin),
            artboard("rot-radial-sat", 240., 192., 144., rot_rad),
            artboard("piecewise-supersat", 480., 192., 144., sat_piecewise),
        ],
    );
    let report = import_sketch_report(&archive).expect("import rotated progressive");
    let page_id = report.document.pages[0].id.clone();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&report.document).unwrap())
        .unwrap();

    for (idx, name) in [
        (0usize, "rot-linear-desat"),
        (1usize, "rot-radial-sat"),
        (2usize, "piecewise-supersat"),
    ] {
        for scale in [1.0, 2.0] {
            let w = (192. * scale) as u32;
            let h = (144. * scale) as u32;
            let opts = RenderOptions {
                page_id: page_id.clone(),
                width: w,
                height: h,
                view: View {
                    x: -(idx as f64) * 240. * scale,
                    y: 0.,
                    zoom: scale,
                },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            };
            let scene = engine.compile_gpu(&opts).unwrap();
            let cpu = engine.render(&opts).unwrap();
            let metal = gpu.render(&scene).unwrap();
            let max_delta = cpu
                .iter()
                .zip(&metal.rgba)
                .map(|(&a, &b)| a.abs_diff(b))
                .max()
                .unwrap_or(0);
            assert!(
                max_delta <= 1,
                "{name} {scale}x CPU vs Metal max_delta={max_delta}"
            );
        }
    }
}
