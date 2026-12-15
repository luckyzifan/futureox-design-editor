//! Issue #2904: a Sketch archive that explicitly declares sRGB (`colorSpace`
//! 1) keeps its encoded-space compositing, so a 16-bit sRGB bitmap must stay
//! admitted as source bytes instead of aborting the whole import. A document
//! without that declaration still rejects genuinely unmanaged high-precision
//! bytes, and FIG's admission policy is unchanged.
use base64::Engine as _;
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::{data_uri_bytes_public, import_sketch_report};
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};
use std::io::{Read, Write};

fn png16(width: u32, height: u32, pixels: &[u16]) -> Vec<u8> {
    let image = image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(width, height, pixels.to_vec())
        .expect("16-bit RGBA source dimensions");
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba16(image)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

fn png16_with_cicp(
    width: u32,
    height: u32,
    pixels: &[u16],
    primaries: u8,
    transfer: u8,
) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Sixteen);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_chunk(
                png::chunk::ChunkType(*b"cICP"),
                &[primaries, transfer, 0, 1],
            )
            .unwrap();
        let raw: Vec<u8> = pixels
            .iter()
            .flat_map(|value| value.to_be_bytes())
            .collect();
        writer.write_image_data(&raw).unwrap();
    }
    bytes
}

fn tiff16(width: u32, height: u32, pixels: &[u16]) -> Vec<u8> {
    let image = image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(width, height, pixels.to_vec())
        .expect("16-bit RGBA source dimensions");
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba16(image)
        .write_to(&mut bytes, image::ImageFormat::Tiff)
        .unwrap();
    bytes.into_inner()
}

fn tiff32f(width: u32, height: u32, pixels: &[f32]) -> Vec<u8> {
    let image = image::ImageBuffer::<image::Rgba<f32>, _>::from_raw(width, height, pixels.to_vec())
        .expect("32-bit float RGBA source dimensions");
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba32F(image)
        .write_to(&mut bytes, image::ImageFormat::Tiff)
        .unwrap();
    bytes.into_inner()
}

fn bitmap_layer(width: f64, height: f64, reference: &str) -> Value {
    json!({"_class":"bitmap","do_objectID":"bitmap","name":"Bitmap",
        "frame":{"x":0,"y":0,"width":width,"height":height},
        "image":{"_class":"MSJSONFileReference","_ref_class":"MSImageData","_ref":reference}})
}

fn archive(color_space: i64, layers: Value, images: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let document = json!({
        "_class": "document",
        "colorSpace": color_space,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/p"}]
    });
    let page = json!({"_class": "page", "do_objectID": "p", "name": "Page", "layers": layers});
    for (name, bytes) in [
        (
            "meta.json",
            serde_json::to_vec(&json!({"version": 188})).unwrap(),
        ),
        ("document.json", serde_json::to_vec(&document).unwrap()),
        ("pages/p.json", serde_json::to_vec(&page).unwrap()),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    for (name, bytes) in images {
        zip.start_file(*name, options).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn image_uris(document: &Document) -> Vec<&str> {
    document
        .nodes
        .values()
        .flat_map(|node| {
            node.fills
                .iter()
                .chain(node.strokes.iter().map(|stroke| &stroke.paint))
        })
        .filter_map(|paint| paint.image.as_deref())
        .collect()
}

fn sixteen_bit_png(bytes: &[u8]) -> bool {
    bytes.len() >= 26
        && &bytes[..8] == b"\x89PNG\r\n\x1a\n"
        && &bytes[12..16] == b"IHDR"
        && bytes[24] == 16
        && matches!(bytes[25], 0 | 2 | 4 | 6)
}

fn render(document: &Document, width: u32, height: u32, zoom: f64) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: document.pages[0].id.clone(),
            width,
            height,
            view: View { x: 0., y: 0., zoom },
            transparent: false,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

#[test]
fn encoded_srgb_sketch_keeps_a_16_bit_bitmap_source() {
    let source = png16(
        4,
        1,
        &[
            0x8000, 0x4000, 0x2000, 0xffff, 0x8001, 0x4000, 0x2000, 0xffff, 0x8002, 0x4000, 0x2000,
            0xffff, 0x8003, 0x4000, 0x2000, 0xffff,
        ],
    );
    let bytes = archive(
        1,
        json!([bitmap_layer(4., 1., "images/precision.png")]),
        &[("images/precision.png", source.clone())],
    );
    let report = import_sketch_report(&bytes).expect("explicitly sRGB Sketch admits 16-bit PNG");
    let document = report.document;
    assert!(document.color_management.is_none());
    assert!(document.declared_encoded_srgb());
    document.validate().unwrap();

    let images: Vec<Vec<u8>> = image_uris(&document)
        .into_iter()
        .map(|uri| data_uri_bytes_public(uri).expect("embedded PNG data URI"))
        .collect();
    assert_eq!(images.len(), 1);
    assert_eq!(images[0], source, "16-bit source bytes must be retained");
    assert!(sixteen_bit_png(&images[0]));

    // The encoded-sRGB surface keeps adjacent source samples distinct even
    // though display sampling still quantizes at its byte boundary.
    let uri = image_uris(&document)[0].to_owned();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&document).unwrap())
        .unwrap();
    let surface = engine.image_data(&uri).unwrap();
    assert_ne!(
        surface.pixels[0].0[0], surface.pixels[1].0[0],
        "adjacent 16-bit samples must survive the encoded-sRGB decode"
    );

    // The encoded-sRGB surface must render the retained bitmap, not fail the
    // whole document at the image-admission boundary.
    let pixels = render(&document, 4, 1, 1.);
    assert_eq!(pixels.len(), 4 * 4);
    for pixel in pixels.chunks_exact(4) {
        assert_eq!(pixel[3], 255);
    }
}

#[test]
fn unmanaged_documents_still_reject_unmanaged_high_precision_bytes() {
    let source = png16(
        2,
        1,
        &[
            0x8000, 0x4000, 0x2000, 0xffff, 0x8001, 0x4000, 0x2000, 0xffff,
        ],
    );
    let bytes = archive(
        0,
        json!([bitmap_layer(2., 1., "images/precision.png")]),
        &[("images/precision.png", source.clone())],
    );
    let error = import_sketch_report(&bytes)
        .err()
        .expect("a Sketch archive without a color-space declaration stays unmanaged");
    let message = error.to_string();
    assert!(
        message.contains("High-precision bitmap requires a color-managed document"),
        "{message}"
    );

    // The same bytes in a directly authored unmanaged document (the `.fig`
    // admission shape) must also fail closed.
    let mut document = Document {
        fd_compatibility: None,
        reviews: vec![],
        design_system: None,
        prototype: None,
        schema_version: 3,
        color_management: None,
        raster_profile: None,
        id: "00000000-0000-4000-8000-000000000000".into(),
        name: "Unmanaged".into(),
        pages: vec![futureox_design_kernel::scene::Page {
            guides: vec![],
            variable_modes: Default::default(),
            id: "p".into(),
            name: "Page".into(),
            children: vec!["bitmap".into()],
            background: "#ffffff".into(),
        }],
        nodes: Default::default(),
        fonts: Default::default(),
        animations: vec![],
    };
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&source)
    );
    let node: futureox_design_kernel::scene::Node = serde_json::from_value(json!({
        "id":"bitmap","kind":"image","name":"Bitmap","width":2.,"height":1.,
        "fills":[{"kind":"image","opacity":1.,"color":"#000000","image":uri}]
    }))
    .unwrap();
    document.nodes.insert("bitmap".into(), node);
    let error = document
        .validate()
        .expect_err("no declaration means no high-precision admission");
    assert!(
        error.contains("High-precision bitmap requires a color-managed document"),
        "{error}"
    );
}

#[test]
fn display_p3_sketch_keeps_admitting_high_precision_bitmaps() {
    let source = png16(
        2,
        1,
        &[
            0x8000, 0x4000, 0x2000, 0xffff, 0x8001, 0x4000, 0x2000, 0xffff,
        ],
    );
    let bytes = archive(
        2,
        json!([bitmap_layer(2., 1., "images/precision.png")]),
        &[("images/precision.png", source.clone())],
    );
    let report = import_sketch_report(&bytes).expect("P3 remains color-managed");
    assert!(report.document.color_management.is_some());
    let images: Vec<Vec<u8>> = image_uris(&report.document)
        .into_iter()
        .map(|uri| data_uri_bytes_public(uri).unwrap())
        .collect();
    assert_eq!(images, vec![source]);
}

#[test]
fn hdr_tagged_16_bit_png_still_requires_a_color_managed_document() {
    // cICP: BT.2020 primaries, PQ transfer, identity matrix, full range.
    let source = png16_with_cicp(
        2,
        1,
        &[
            0x8000, 0x4000, 0x2000, 0xffff, 0x8001, 0x4000, 0x2000, 0xffff,
        ],
        9,
        16,
    );
    let bytes = archive(
        1,
        json!([bitmap_layer(2., 1., "images/hdr.png")]),
        &[("images/hdr.png", source)],
    );
    let error = import_sketch_report(&bytes)
        .err()
        .expect("PQ-tagged PNG must not be admitted as encoded sRGB")
        .to_string();
    assert!(
        error.contains("HDR bitmap requires a color-managed document"),
        "{error}"
    );
}

#[test]
fn encoded_srgb_admission_is_limited_to_integer_16_bit_pngs() {
    let pixels = [
        0x8000, 0x4000, 0x2000, 0xffff, 0x8001, 0x4000, 0x2000, 0xffff,
    ];
    for (name, source) in [
        ("images/precision16.tiff", tiff16(2, 1, &pixels)),
        (
            "images/precision32f.tiff",
            tiff32f(2, 1, &[2.0, 0.0, 0.0, 1.0, 2.0, 0.0, 0.0, 1.0]),
        ),
    ] {
        let bytes = archive(1, json!([bitmap_layer(2., 1., name)]), &[(name, source)]);
        let error = import_sketch_report(&bytes)
            .err()
            .expect("non-PNG or float sources must stay color-managed")
            .to_string();
        assert!(
            error.contains("High-precision bitmap requires a color-managed document"),
            "{name}: {error}"
        );
    }
}

/// The repository fixture from issue #2904 is a 239 MB archive. Only its
/// 16-bit member is isolated here: the full archive also carries an unrelated
/// 3840×19686 SDR bitmap that stays rejected by the existing embedded-image
/// dimension/pixel admission policy, and that image needs the native streaming
/// source session rather than an inline decode. Reading the exact fixture
/// member still proves the reported bytes are admitted and retained.
#[test]
fn repository_fixture_16_bit_member_imports_as_encoded_srgb_source() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../testing/fixtures/user-regression-20261109/test.sketch"
    );
    let Ok(bytes) = std::fs::read(path) else {
        eprintln!("repository fixture is not present; skipping issue #2904 fixture import");
        return;
    };
    let mut sketch_zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut source = Vec::new();
    sketch_zip
        .by_name("images/8218d46a282072ac648444afeb06eafa99bd479d.png")
        .expect("fixture 16-bit member")
        .read_to_end(&mut source)
        .unwrap();
    assert!(sixteen_bit_png(&source));

    let archive = archive(
        1,
        json!([bitmap_layer(1920., 1080., "images/precision.png")]),
        &[("images/precision.png", source.clone())],
    );
    let report = import_sketch_report(&archive).expect("fixture member imports as sRGB source");
    assert!(report.document.color_management.is_none());
    assert!(report.document.declared_encoded_srgb());
    let mut retained: Vec<Vec<u8>> = image_uris(&report.document)
        .into_iter()
        .filter_map(data_uri_bytes_public)
        .collect();
    retained.sort();
    retained.dedup();
    assert_eq!(retained, vec![source.clone()]);
    assert_eq!(retained[0][24], 16);
}
