use super::*;

#[test]
fn repeated_archive_image_references_share_exact_encoded_bytes() {
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
        2,
        2,
        image::Rgba([16, 128, 240, 255]),
    ))
    .write_to(&mut image, image::ImageFormat::Png)
    .unwrap();
    let bytes = image.into_inner();
    let files = BTreeMap::from([("images/asset".into(), bytes.clone())]);
    let page = json!({"_class":"page","do_objectID":"p","name":"p","layers":[
        {"_class":"bitmap","do_objectID":"a","name":"a","frame":{"x":0,"y":0,"width":2,"height":2},"image":{"_ref":"asset"}},
        {"_class":"bitmap","do_objectID":"b","name":"b","frame":{"x":4,"y":0,"width":2,"height":2},"image":{"_ref":"images/asset"}}
    ]});
    let result = import_sketch_source_parts(
        &files,
        &json!({"version":136}),
        &json!({"pages":[{"_ref":"pages/p"}]}),
        &BTreeMap::from([("p".into(), page)]),
    )
    .unwrap();
    let a = result
        .document
        .nodes
        .values()
        .find(|n| n.name == "a")
        .unwrap()
        .fills[0]
        .image
        .as_ref()
        .unwrap();
    let b = result
        .document
        .nodes
        .values()
        .find(|n| n.name == "b")
        .unwrap()
        .fills[0]
        .image
        .as_ref()
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(a, b));
    assert_eq!(a.as_ref(), image_data_uri(&bytes));
}

#[test]
fn classic_tiff_bitmap_bytes_keep_a_tiff_data_uri() {
    let bytes = b"II*\x00\x08\x00\x00\x00".to_vec();
    assert!(image_data_uri(&bytes).starts_with("data:image/tiff;base64,"));
    assert_eq!(sniff_image_mime(b"MM\x00*"), "image/tiff");
    assert_eq!(sniff_image_mime(b"GIF89a"), "image/gif");
}

#[test]
fn parsed_source_size_bound_falls_back_without_changing_escaped_entry_limit() {
    let pages = BTreeMap::from([(
        "p".into(),
        json!({"_class":"page","do_objectID":"p","name":"p","layers":[]}),
    )]);
    let mut document =
        json!({"pages":[{"_ref":"pages/p"}],"unknownSourceSizeProbe":"x".repeat(12*1024*1024)});
    assert!(source_size::upper_bound(&document, 64 * 1024 * 1024).is_some());
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_ok()
    );
    // Eleven MiB of controls serialize beyond the unchanged64MiBentry cap.
    document["unknownSourceSizeProbe"] = json!("\0".repeat(11 * 1024 * 1024));
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_err()
    );
    // The numeric bound can still overestimate an otherwise valid entry.
    // Keep the original exact-count fallback at the real admission boundary.
    document["unknownSourceSizeProbe"] = json!("");
    document["numberProbe"] = json!(0.5);
    let overhead = serde_json::to_vec(&document).unwrap().len();
    document["unknownSourceSizeProbe"] = json!("x".repeat(64 * 1024 * 1024 - overhead - 1));
    assert!(source_size::upper_bound(&document, 64 * 1024 * 1024).is_none());
    assert!(
        import_sketch_source_parts(&BTreeMap::new(), &json!({"version":136}), &document, &pages)
            .is_ok()
    );
}
