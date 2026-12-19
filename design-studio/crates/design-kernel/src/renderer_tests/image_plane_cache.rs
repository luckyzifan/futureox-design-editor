use super::*;
use base64::Engine as _;

const WIDTH: u32 = 256;
const HEIGHT: u32 = 192;

fn image_document() -> String {
    let (image_width, image_height) = (192u32, 144u32);
    let mut data = Vec::with_capacity((image_width * image_height * 4) as usize);
    for y in 0..image_height {
        for x in 0..image_width {
            data.extend_from_slice(&[(x * 3 + y) as u8, (y * 5 ^ x) as u8, (x ^ y) as u8, 255]);
        }
    }
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, image_width, image_height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&data)
            .unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_bytes)
    );
    serde_json::json!({
        "schemaVersion": 5, "id": "plane-cache", "name": "plane-cache",
        "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
        "nodes": { "a": {
            "id": "a", "kind": "rectangle", "width": 384.0, "height": 288.0,
            "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": "cover", "opacity": 1 }]
        } }
    })
    .to_string()
}

fn options(x: f64, y: f64) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: WIDTH,
        height: HEIGHT,
        view: View { x, y, zoom: 1. },
        transparent: false,
        checkerboard: false,
        interactive_effects: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: crate::fidelity::RasterProfile::Analytic,
    }
}

fn camera(options: &RenderOptions) -> Transform {
    Transform([
        options.view.zoom,
        0.,
        0.,
        options.view.zoom,
        options.view.x,
        options.view.y,
    ])
}

fn plain_frame(
    engine: &mut Engine,
    node: &Node,
    paint: &Paint,
    matrix: Transform,
    bounds: Rect,
) -> (crate::image_plane::PlaneKey, crate::paint::PlainLinearImage) {
    let mut sampler = Sampler::new(paint, node, matrix, bounds, &mut engine.images).unwrap();
    sampler.prepare_sampled(paint, bounds, true).unwrap();
    let plain = sampler.plain_linear_image().expect("separable bitmap");
    let phase_x = crate::image_plane::translation_phase(matrix.0[4])
        .unwrap()
        .1;
    let phase_y = crate::image_plane::translation_phase(matrix.0[5])
        .unwrap()
        .1;
    let key = plain.plane_key(phase_x, phase_y);
    (key, plain)
}

#[test]
fn cached_bitmap_plane_integer_pan_reuses_and_matches_uncached_fallback() {
    let document = image_document();
    let first = options(-0.25, -0.375);
    let panned = options(-1.25, -1.375);
    let mut engine = Engine::new();
    engine.load_document(&document).unwrap();
    engine.render_unretained(&first).unwrap();

    let node = engine.doc.as_ref().unwrap().nodes["a"].clone();
    let paint = node.fills[0].clone();
    let bounds = Rect::new(0, 0, WIDTH, HEIGHT);
    let (first_key, first_plain) = plain_frame(&mut engine, &node, &paint, camera(&first), bounds);
    assert!(engine.image_planes.has(first_plain.surface(), &first_key));

    let (panned_key, panned_plain) =
        plain_frame(&mut engine, &node, &paint, camera(&panned), bounds);
    assert!(
        panned_key == first_key,
        "integer translation keeps the plane key"
    );
    let floor_x = crate::image_plane::translation_phase(panned.view.x)
        .unwrap()
        .0;
    let floor_y = crate::image_plane::translation_phase(panned.view.y)
        .unwrap()
        .0;
    let hits = {
        let lookup = engine
            .image_planes
            .lookup(panned_plain.surface(), &panned_key)
            .expect("cached plane for the panned phase");
        let mut hits = 0usize;
        for y in 0..HEIGHT as i32 {
            let iy = y.checked_sub(floor_y).unwrap();
            let row_bits = panned_plain.y_sample(y as f64 + 0.5).q_bits;
            let Some(row) = lookup.row(iy, row_bits) else {
                continue;
            };
            for x in 0..WIDTH as i32 {
                let ix = x.checked_sub(floor_x).unwrap();
                let column_bits = panned_plain.x_sample(x as f64 + 0.5).q_bits;
                if row.pixel(ix, column_bits).is_some() {
                    hits += 1;
                }
            }
        }
        hits
    };
    assert_eq!(
        hits,
        (WIDTH as usize - 1) * (HEIGHT as usize - 1),
        "the integer pan reuses the cached interior and leaves only the trailing edge"
    );

    let reused = engine.render_unretained(&panned).unwrap();
    engine.image_planes = crate::image_plane::ImagePlaneCache::default();
    let fallback = engine.render_unretained(&panned).unwrap();
    assert_eq!(
        reused, fallback,
        "cache-reused pixels must match plain fallback byte for byte"
    );
}
