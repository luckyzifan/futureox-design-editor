//! Issue #2454: a script-written Sketch rectangle can carry `fixedRadius` and
//! point radii without a `style.corners` object. Native Sketch still paints the
//! classic Quartz rounded fill; the importer must retain that native receipt so
//! the CPU export uses measured device coverage instead of a generic flatten.
//!
//! The golden file is a 1x PNG exported by Sketch 2026.4.2 (238559) from the
//! exact 280x260 sample in the issue. Native PNG is RGB; both sides decode to
//! RGBA with alpha 255 inside the opaque artboard. The remaining one-level
//! channel residual is Quartz's 8-bit coverage quantization, not a geometry
//! difference: it stays on 28 anti-aliased corner pixels with no channel gap
//! above one. The pre-fix metric was 72 pixels, 64 above one, maximum 9.
use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest},
    fidelity::RasterProfile,
    interop::import_sketch_report,
};
use image::{ImageFormat, RgbaImage};
use serde_json::{Value, json};
use std::io::Write;

const NATIVE: &[u8] = include_bytes!("fixtures/issue-2454/native-1x.png");
const WIDTH: u32 = 280;
const HEIGHT: u32 = 260;

fn id(n: u32) -> String {
    format!("10000000-0000-4000-8000-{n:012X}")
}

fn color(r: f64, g: f64, b: f64) -> Value {
    json!({"_class":"color","red":r,"green":g,"blue":b,"alpha":1})
}

fn points(radius: f64) -> Value {
    Value::Array(
        ["{0, 0}", "{1, 0}", "{1, 1}", "{0, 1}"]
            .map(|point| {
                json!({
                    "_class":"curvePoint","cornerRadius":radius,"curveFrom":point,"curveMode":1,
                    "curveTo":point,"hasCurveFrom":false,"hasCurveTo":false,"point":point,
                    "pointRadiusBehaviour":1
                })
            })
            .to_vec(),
    )
}

fn rectangle(
    index: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    fill: Value,
) -> Value {
    json!({
        "_class":"rectangle",
        "do_objectID":id(index),
        "name":format!("Rectangle{index}"),
        "isVisible":true,
        "isClosed":true,
        "booleanOperation":-1,
        "fixedRadius":radius,
        "frame":{"_class":"rect","x":x,"y":y,"width":width,"height":height},
        "points":points(radius),
        "style":{
            "_class":"style",
            "fills":[{"_class":"fill","isEnabled":true,"fillType":0,"color":fill,
                "contextSettings":{"_class":"graphicsContextSettings","blendMode":0,"opacity":1}}],
            "borders":[],
            "contextSettings":{"_class":"graphicsContextSettings","blendMode":0,"opacity":1}
        }
    })
}

/// The issue sample. `style.corners` is absent when `corner_style` is false,
/// matching archives written by scripts rather than Sketch's own serializer.
fn archive(corner_style: bool, fixed_radius: bool) -> Vec<u8> {
    let page_id = id(2);
    let mut rounded = rectangle(
        10,
        16.,
        22.,
        208.,
        190.,
        12.,
        color(98. / 255., 90. / 255., 1.),
    );
    let object = rounded.as_object_mut().unwrap();
    if !fixed_radius {
        object.remove("fixedRadius");
    }
    if corner_style {
        object["style"]["corners"] = json!({
            "_class":"MSImmutableStyleCorners","radii":[12],"style":0,
            "prefersConcentric":false,"smoothing":0.6
        });
    }
    let inner = rectangle(
        11,
        60.,
        75.,
        100.,
        80.,
        0.,
        color(1., 158. / 255., 104. / 255.),
    );
    let artboard = json!({
        "_class":"artboard",
        "do_objectID":id(3),
        "name":"Art",
        "isVisible":true,
        "hasBackgroundColor":true,
        "includeBackgroundColorInExport":true,
        "backgroundColor":color(1., 1., 1.),
        "frame":{"_class":"rect","x":0,"y":0,"width":WIDTH,"height":HEIGHT},
        "layers":[rounded, inner]
    });
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, value) in [
        (
            "meta.json",
            json!({"version":197,"compatibilityVersion":99,"appVersion":"2026.4.2","build":238559}),
        ),
        (
            "document.json",
            json!({"_class":"document","do_objectID":id(1),"colorSpace":1,"pages":[
                {"_class":"MSJSONFileReference","_ref":format!("pages/{page_id}"),
                 "_ref_class":"MSImmutablePage"}]}),
        ),
        ("user.json", json!({})),
        (
            &format!("pages/{page_id}.json"),
            json!({"_class":"page","do_objectID":page_id,"name":"Page 1","layers":[artboard]}),
        ),
    ] {
        out.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        out.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn render(bytes: &[u8]) -> (RgbaImage, Vec<u8>) {
    let document = import_sketch_report(bytes).unwrap().document;
    let page_id = document.pages[0].id.clone();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&document).unwrap())
        .unwrap();
    let png = engine
        .render_region_png(&RegionRequest {
            page_id,
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: f64::from(WIDTH),
                height: f64::from(HEIGHT),
            },
            scale: 1.,
            node_ids: None,
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .unwrap();
    let image = image::load_from_memory(&png).unwrap().into_rgba8();
    (image, png)
}

fn pixel(image: &RgbaImage, x: u32, y: u32) -> [u8; 4] {
    image.get_pixel(x, y).0
}

/// The issue's per-pixel sRGB metric: maximum channel gap over RGB.
fn difference(native: &RgbaImage, actual: &RgbaImage) -> (usize, usize, u8) {
    assert_eq!(native.dimensions(), actual.dimensions());
    let (mut nonzero, mut above_one, mut max) = (0, 0, 0u8);
    for (a, b) in native.pixels().zip(actual.pixels()) {
        let delta = (0..3)
            .map(|channel| a[channel].abs_diff(b[channel]))
            .max()
            .unwrap();
        if delta > 0 {
            nonzero += 1;
            max = max.max(delta);
        }
        if delta > 1 {
            above_one += 1;
        }
    }
    (nonzero, above_one, max)
}

#[test]
fn missing_style_corners_keeps_native_rounded_fill_coverage() {
    let without_style = render(&archive(false, true)).0;
    let with_style = render(&archive(true, true)).0;
    assert_eq!(
        without_style.as_raw(),
        with_style.as_raw(),
        "the two native encodings of the same rounded fill must export equal pixels"
    );
    assert_eq!(without_style.dimensions(), (WIDTH, HEIGHT));
    // Exact origin, straight edges, interior colors and opaque artboard.
    assert_eq!(pixel(&without_style, 0, 0), [255, 255, 255, 255]);
    assert_eq!(
        pixel(&without_style, WIDTH - 1, HEIGHT - 1),
        [255, 255, 255, 255]
    );
    assert_eq!(pixel(&without_style, 16, 100), [98, 90, 255, 255]);
    assert_eq!(pixel(&without_style, 15, 100), [255, 255, 255, 255]);
    assert_eq!(pixel(&without_style, 223, 100), [98, 90, 255, 255]);
    assert_eq!(pixel(&without_style, 224, 100), [255, 255, 255, 255]);
    assert_eq!(pixel(&without_style, 100, 22), [98, 90, 255, 255]);
    assert_eq!(pixel(&without_style, 100, 21), [255, 255, 255, 255]);
    assert_eq!(pixel(&without_style, 100, 211), [98, 90, 255, 255]);
    assert_eq!(pixel(&without_style, 100, 212), [255, 255, 255, 255]);
    assert_eq!(pixel(&without_style, 180, 100), [98, 90, 255, 255]);
    assert_eq!(pixel(&without_style, 100, 100), [255, 158, 104, 255]);
    assert!(
        without_style.pixels().all(|pixel| pixel[3] == 255),
        "the opaque artboard must stay opaque"
    );
    // Native Sketch 2026.4.2 golden. Keep the measured bounds explicit.
    let native = image::load_from_memory(NATIVE).unwrap().into_rgba8();
    let (nonzero, above_one, max) = difference(&native, &without_style);
    assert_eq!(above_one, 0, "corner pixels above one channel level");
    assert!(
        max <= 1,
        "maximum corner channel difference {max} exceeds 1"
    );
    assert!(
        nonzero <= 28,
        "corner difference grew to {nonzero} pixels: {nonzero}/{above_one}/{max}"
    );
    // Both point radii without fixedRadius are the same native shape.
    assert_eq!(
        render(&archive(false, false)).0.as_raw(),
        with_style.as_raw()
    );
}

#[test]
fn lossless_tiff_and_webp_keep_the_fixed_corner_pixels() {
    let (kernel, png) = render(&archive(false, true));
    for (format, image_format) in [("tiff", ImageFormat::Tiff), ("webp", ImageFormat::WebP)] {
        let encoded = futureox_design_kernel::export_formats::transcode(&png, format, 1.).unwrap();
        let decoded = image::load_from_memory_with_format(&encoded, image_format)
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded.dimensions(), (WIDTH, HEIGHT));
        assert_eq!(
            decoded.as_raw(),
            kernel.as_raw(),
            "{format} changed export pixels"
        );
        let native = image::load_from_memory(NATIVE).unwrap().into_rgba8();
        let (nonzero, above_one, max) = difference(&native, &decoded);
        assert_eq!(
            above_one, 0,
            "{format} corner pixels above one channel level"
        );
        assert!(max <= 1, "{format} maximum corner channel difference {max}");
        assert!(
            nonzero <= 28,
            "{format} corner difference grew to {nonzero} pixels"
        );
    }
}
