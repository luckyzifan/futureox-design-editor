//! CPU gate for the five #1265 root references.
//!
//! `group-blur`'s flat interior must match the Figma PNG. The blur halo and the
//! other four roots keep the measured channel ceilings. Missing PNGs fail.
//! `rectangle`, `pass-through` and `rotated-curve` stay exact. This does not
//! close #282, #284 or #179.
#![cfg(test)]

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use serde_json::{Value, json};

use crate::Engine;

fn solid(color: &str) -> Value {
    json!({"kind":"solid","color":color,"opacity":1,"visible":true,"blend":"normal"})
}

fn document(width: u32, height: u32, nodes: Vec<Value>) -> Value {
    let mut referenced = std::collections::HashSet::new();
    for node in &nodes {
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            for child in children {
                if let Some(id) = child.as_str() {
                    referenced.insert(id.to_owned());
                }
            }
        }
    }
    let children = nodes
        .iter()
        .filter_map(|node| node["id"].as_str())
        .filter(|id| !referenced.contains(*id))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let mut map = serde_json::Map::new();
    for node in nodes {
        map.insert(node["id"].as_str().unwrap().to_owned(), node);
    }
    map.insert(
        "frame".into(),
        json!({
            "id":"frame","kind":"frame","transform":[1,0,0,1,0,0],
            "width":width,"height":height,"clip":true,"children":children,
            "fills":[solid("#ffffff")],
        }),
    );
    json!({
        "schemaVersion":2,"id":"doc","name":"root-reference",
        "rasterProfile":"analytic",
        "pages":[{"id":"page","name":"page","background":"#f5f5f5","children":["frame"]}],
        "nodes":map,
    })
}

fn rect(id: &str, x: f64, y: f64, width: f64, height: f64, color: &str) -> Value {
    json!({
        "id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],
        "width":width,"height":height,"fills":[solid(color)],
    })
}

fn blur_effect(kind: &str, radius: f64, y: f64, color: &str) -> Value {
    json!({
        "kind":kind,"visible":true,"radius":radius,"x":0,"y":y,"spread":0,
        "color":color,"opacity":0.25,
    })
}

fn reference(name: &str) -> (u32, u32, Vec<u8>) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../../../frontend/design-client/public/fidelity/{name}.png"
    ));
    let bytes = fs::read(&path)
        .unwrap_or_else(|error| panic!("missing Figma root reference {}: {error}", path.display()));
    let image = image::load_from_memory(&bytes)
        .unwrap_or_else(|error| panic!("invalid Figma root reference {}: {error}", path.display()))
        .to_rgba8();
    let (width, height) = image.dimensions();
    (width, height, image.into_raw())
}

fn render(document: &Value, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    let options = engine
        .parse_options(json!({
            "pageId":"page","width":width,"height":height,
            "view":{"x":0,"y":0,"zoom":1},
            "transparent":false,"grid":false,"rasterProfile":"figma",
        }))
        .unwrap();
    engine.render(&options).unwrap()
}

fn gap(actual: &[u8], expected: &[u8]) -> (u32, u8) {
    assert_eq!(
        actual.len(),
        expected.len(),
        "RGBA length differs from the root PNG"
    );
    let mut pixels = 0u32;
    let mut max = 0u8;
    for (got, want) in actual.chunks_exact(4).zip(expected.chunks_exact(4)) {
        let delta = (0..4)
            .map(|channel| got[channel].abs_diff(want[channel]))
            .max()
            .unwrap();
        if delta > 0 {
            pixels += 1;
            max = max.max(delta);
        }
    }
    (pixels, max)
}

fn group_case(kind: &str) -> Value {
    let effect_kind = match kind {
        "group-blur" => "blur",
        "group-shadow" => "shadow",
        _ => "inner-shadow",
    };
    document(
        128,
        128,
        vec![
            json!({
                "id":"group","kind":"group","clip":false,
                "transform":[1,0,0,1,8.125,8.125],"width":60.4,"height":60.6,
                "children":["black","blue"],
                "effects":[blur_effect(effect_kind, 4.0, 4.0, "#000000")],
            }),
            rect("black", 0.0, 0.0, 60.4, 60.6, "#000000"),
            rect("blue", 0.0, 0.0, 60.4, 60.6, "#4477dd"),
        ],
    )
}

fn multiply(a: [f64; 6], b: [f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

fn rotated_curve() -> Value {
    let angle = (-17.0_f64).to_radians();
    let (sin, cos) = angle.sin_cos();
    let rotation = [cos, sin, -sin, cos, 0.0, 0.0];
    let shift = |x: f64, y: f64| [1.0, 0.0, 0.0, 1.0, x, y];
    let transform = multiply(shift(58.0, 45.5), multiply(rotation, shift(-58.0, -45.5)));
    document(
        128,
        128,
        vec![json!({
            "id":"curve","kind":"vector","transform":transform,"width":128,"height":128,
            "fills":[solid("#000000")],
            "network":{
                "fillRule":"nonzero",
                "vertices":[{"id":"a","x":8,"y":8},{"id":"b","x":108,"y":8}],
                "edges":[
                    {"id":"ab","from":"a","to":"b","c1":{"x":8,"y":108},"c2":{"x":108,"y":108}},
                    {"id":"ba","from":"b","to":"a"},
                ],
            },
        })],
    )
}

fn pass_through(blur: bool) -> Value {
    let mut group = json!({
        "id":"group","kind":"group","clip":false,"blend":"pass-through","opacity": if blur { 0.5 } else { 1.0 },
        "transform":[1,0,0,1,16,16],"width":96,"height":96,"children":["a","b"],
    });
    if blur {
        group["effects"] = json!([blur_effect("blur", 4.0, 0.0, "#172033")]);
    }
    let mut a = rect("a", 0.0, 0.0, 64.0, 64.0, "#cc8040");
    let mut b = rect("b", 32.0, 32.0, 64.0, 64.0, "#4080cc");
    a["blend"] = json!("multiply");
    b["blend"] = json!("screen");
    document(
        128,
        128,
        vec![rect("bg", 0.0, 0.0, 128.0, 128.0, "#80a0c0"), group, a, b],
    )
}

fn layer_case(kind: &str) -> Value {
    let mut shape = rect("shape", 32.0, 32.0, 64.0, 48.0, "#4477dd");
    shape["effects"] = json!([blur_effect(
        if kind == "layer-blur" {
            "blur"
        } else {
            "shadow"
        },
        4.0,
        4.0,
        "#000000",
    )]);
    document(128, 128, vec![shape])
}

fn blur_radii() -> Value {
    let shapes = [1.0, 2.0, 8.0, 16.0]
        .into_iter()
        .enumerate()
        .map(|(index, radius)| {
            let mut shape = rect(
                &format!("r{index}"),
                32.0 + 128.0 * index as f64,
                32.0,
                64.0,
                48.0,
                "#000000",
            );
            shape["effects"] = json!([blur_effect("blur", radius, 0.0, "#172033")]);
            shape
        })
        .collect();
    document(512, 128, shapes)
}

fn backdrop() -> Value {
    let mut nodes = Vec::new();
    for (index, x) in [0.0, 32.0, 64.0, 96.0].into_iter().enumerate() {
        nodes.push(rect(&format!("bar{index}"), x, 0.0, 16.0, 128.0, "#000000"));
    }
    let mut lens = rect("lens", 16.125, 16.125, 96.0, 96.0, "#ffffff");
    lens["fills"][0]["opacity"] = json!(0.1);
    lens["effects"] = json!([{
        "kind":"background-blur","visible":true,"radius":4,"x":0,"y":0,"spread":0,
        "color":"#172033","opacity":0.25,
    }]);
    nodes.push(lens);
    nodes.push(rect("spot", 52.0, 52.0, 24.0, 24.0, "#dd4477"));
    document(128, 128, nodes)
}

fn curve_network(ellipse: bool, width: f64, height: f64, radius: f64) -> Value {
    let k = 0.55;
    let points: Vec<[f64; 2]> = if ellipse {
        vec![
            [width, height / 2.0],
            [width / 2.0, height],
            [0.0, height / 2.0],
            [width / 2.0, 0.0],
        ]
    } else {
        vec![
            [radius, 0.0],
            [width - radius, 0.0],
            [width, radius],
            [width, height - radius],
            [width - radius, height],
            [radius, height],
            [0.0, height - radius],
            [0.0, radius],
        ]
    };
    let controls: Vec<Option<[[f64; 2]; 2]>> = if ellipse {
        vec![
            Some([
                [width, height / 2.0 + k * height / 2.0],
                [width / 2.0 + k * width / 2.0, height],
            ]),
            Some([
                [width / 2.0 - k * width / 2.0, height],
                [0.0, height / 2.0 + k * height / 2.0],
            ]),
            Some([
                [0.0, height / 2.0 - k * height / 2.0],
                [width / 2.0 - k * width / 2.0, 0.0],
            ]),
            Some([
                [width / 2.0 + k * width / 2.0, 0.0],
                [width, height / 2.0 - k * height / 2.0],
            ]),
        ]
    } else {
        let mut controls = vec![None; 8];
        controls[1] = Some([
            [width - radius + k * radius, 0.0],
            [width, radius - k * radius],
        ]);
        controls[3] = Some([
            [width, height - radius + k * radius],
            [width - radius + k * radius, height],
        ]);
        controls[5] = Some([
            [radius - k * radius, height],
            [0.0, height - radius + k * radius],
        ]);
        controls[7] = Some([[0.0, radius - k * radius], [radius - k * radius, 0.0]]);
        controls
    };
    let vertices = points
        .iter()
        .enumerate()
        .map(|(index, point)| json!({"id":format!("v{index}"),"x":point[0],"y":point[1]}))
        .collect::<Vec<_>>();
    let edges = points
        .iter()
        .enumerate()
        .map(|(index, _)| {
            let mut edge = json!({
                "id":format!("e{index}"),
                "from":format!("v{index}"),
                "to":format!("v{}", (index + 1) % points.len()),
            });
            if let Some([c1, c2]) = controls[index] {
                edge["c1"] = json!({"x":c1[0],"y":c1[1]});
                edge["c2"] = json!({"x":c2[0],"y":c2[1]});
            }
            edge
        })
        .collect::<Vec<_>>();
    json!({"fillRule":"evenodd","vertices":vertices,"edges":edges})
}

fn vector_at(
    id: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    color: &str,
    ellipse: bool,
    radius: f64,
) -> Value {
    json!({
        "id":id,"kind":"vector","transform":[1,0,0,1,x,y],"width":width,"height":height,
        "fills":[solid(color)],
        "network":curve_network(ellipse, width, height, radius),
    })
}

fn large_nested() -> Value {
    let mut nodes = Vec::new();
    for index in 0..280 {
        let x = 16.0 + (index % 20) as f64 * 48.0;
        let y = 16.0 + (index / 20) as f64 * 48.0;
        let opacity = if index % 7 == 0 { 0.875 } else { 1.0 };
        let color = match index % 3 {
            0 => "#4477cc",
            1 => "#cc7744",
            _ => "#559977",
        };
        let group_id = format!("g{index}");
        let round_id = format!("a{index}");
        let dot_id = format!("b{index}");
        nodes.push(json!({
            "id":group_id,"kind":"group","blend":"pass-through","opacity":opacity,"clip":false,
            "transform":[1,0,0,1,x,y],"width":40,"height":40,
            "children":[round_id, dot_id],
        }));
        nodes.push(vector_at(
            &round_id, 0.0, 0.0, 36.0, 32.0, color, false, 6.0,
        ));
        let mut dot = vector_at(&dot_id, 12.125, 16.125, 24.0, 20.0, "#eecc77", true, 0.0);
        dot["fills"][0]["opacity"] = json!(0.55);
        nodes.push(dot);
    }
    let mut parent: Option<String> = None;
    for index in 0..36 {
        let x = if index == 0 { 820.0 } else { 0.125 };
        let y = if index == 0 { 680.0 } else { 0.125 };
        let id = format!("depth{index}");
        if let Some(parent_id) = &parent {
            let owner = nodes
                .iter_mut()
                .find(|node| node["id"] == *parent_id)
                .unwrap();
            owner["children"].as_array_mut().unwrap().push(json!(id));
        }
        nodes.push(json!({
            "id":id,"kind":"group","blend":"pass-through","clip":false,
            "transform":[1,0,0,1,x,y],"width":160,"height":64,"children":[],
        }));
        parent = Some(id);
    }
    let ellipse = vector_at("nest-a", 0.0, 0.0, 60.0, 48.0, "#4477dd", true, 0.0);
    let mut rounded = vector_at("nest-b", 32.125, 12.125, 88.0, 40.0, "#dd4477", false, 8.0);
    rounded["fills"][0]["opacity"] = json!(0.625);
    let parent_id = parent.expect("nested group");
    let owner = nodes
        .iter_mut()
        .find(|node| node["id"] == parent_id)
        .unwrap();
    owner["children"] = json!(["nest-a", "nest-b"]);
    nodes.push(ellipse);
    nodes.push(rounded);
    document(1024, 768, nodes)
}

fn check(
    name: &str,
    document: &Value,
    width: u32,
    height: u32,
    pixel_ceiling: u32,
    max_ceiling: u8,
) -> Vec<u8> {
    let (png_w, png_h, png) = reference(name);
    assert_eq!(
        (png_w, png_h),
        (width, height),
        "{name} reference dimensions"
    );
    let started = Instant::now();
    let actual = render(document, width, height);
    let (pixels, max) = gap(&actual, &png);
    println!(
        "{name}: different={pixels} max={max} ceiling={pixel_ceiling}/{max_ceiling} render={:?}",
        started.elapsed()
    );
    assert!(
        pixels <= pixel_ceiling && max <= max_ceiling,
        "{name} residual grew to {pixels} pixels, max channel {max}"
    );
    actual
}

#[test]
fn issue_1265_root_references_stay_within_measured_ceilings() {
    let rectangle = document(
        128,
        128,
        vec![rect("shape", 8.125, 8.125, 20.4, 12.6, "#000000")],
    );
    let rectangle_pixels = check("rectangle", &rectangle, 128, 128, 0, 0);
    assert!(
        rectangle_pixels
            .chunks_exact(4)
            .zip(reference("rectangle").2.chunks_exact(4))
            .all(|(a, b)| a == b)
    );

    check("rotated-curve", &rotated_curve(), 128, 128, 0, 0);
    check("pass-through", &pass_through(false), 128, 128, 0, 0);

    let blur = check("group-blur", &group_case("group-blur"), 128, 128, 1602, 2);
    let png = reference("group-blur").2;
    for y in 20..64 {
        for x in 16..60 {
            let index = (y * 128 + x) * 4;
            assert_eq!(
                &blur[index..index + 4],
                &png[index..index + 4],
                "group-blur flat interior {x},{y}"
            );
        }
    }
    check(
        "group-shadow",
        &group_case("group-shadow"),
        128,
        128,
        509,
        3,
    );
    check(
        "group-inner-shadow",
        &group_case("group-inner-shadow"),
        128,
        128,
        646,
        1,
    );
    check("pass-through-blur", &pass_through(true), 128, 128, 3535, 2);
    check("large-nested", &large_nested(), 1024, 768, 34683, 2);

    // Side effects of the same flat-interior dither. Ceilings are the measured
    // counts after the change. They do not mark #282, #284 or #179 fixed.
    check("layer-blur", &layer_case("layer-blur"), 128, 128, 1084, 1);
    check("shadow", &layer_case("shadow"), 128, 128, 307, 1);
    check("blur-radii", &blur_radii(), 512, 128, 11314, 2);
    check("backdrop-blur", &backdrop(), 128, 128, 3795, 4);
}

#[test]
fn flat_color_dither_does_not_double_tent_cost() {
    use crate::blend::{Pixel, Surface};
    use crate::effects::{portable_tent_blur_dithered, portable_tent_blur_edge};
    use crate::math::Rect;
    let mut source = Surface::new(Rect::new(0, 0, 192, 192)).unwrap();
    for pixel in &mut source.pixels {
        *pixel = Pixel::rgba(68.0 / 255.0, 119.0 / 255.0, 221.0 / 255.0, 1.0);
    }
    let once = |dither: bool| {
        let started = Instant::now();
        let surface = if dither {
            portable_tent_blur_dithered(&source, 8.0).unwrap()
        } else {
            portable_tent_blur_edge(&source, 8.0, false).unwrap()
        };
        assert_eq!(surface.pixels.len(), source.pixels.len());
        started.elapsed()
    };
    let _ = once(false);
    let _ = once(true);
    let plain = (0..3).map(|_| once(false)).collect::<Vec<_>>();
    let dithered = (0..3).map(|_| once(true)).collect::<Vec<_>>();
    let mean = |samples: &[std::time::Duration]| {
        samples
            .iter()
            .map(|sample| sample.as_secs_f64())
            .sum::<f64>()
            / samples.len() as f64
    };
    let plain_mean = mean(&plain);
    let dither_mean = mean(&dithered);
    println!(
        "tent plain={plain_mean:.4}s dither={dither_mean:.4}s samples plain={plain:?} dithered={dithered:?}"
    );
    assert!(
        dither_mean < plain_mean.mul_add(2.0, 0.02),
        "flat dither tent {dither_mean:.4}s vs plain tent {plain_mean:.4}s"
    );
}
