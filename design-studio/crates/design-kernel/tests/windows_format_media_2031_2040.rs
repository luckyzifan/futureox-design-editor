use futureox_design_kernel::{fig, interop, sketch};
use std::io::Write;

fn encode_uvarint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let mut byte = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if v == 0 {
            break;
        }
    }
}

#[test]
fn issue_2032_fig_huge_schema_type_count_fails_closed_without_abort() {
    // Craft a minimal <50-byte .fig header + raw deflate schema claiming 2^40 types.
    let mut schema = Vec::new();
    encode_uvarint(1u64 << 40, &mut schema);
    let schema_deflated = miniz_oxide::deflate::compress_to_vec(&schema, 6);
    let data_deflated = miniz_oxide::deflate::compress_to_vec(&[0u8], 6);

    let mut payload = Vec::new();
    payload.extend_from_slice(b"fig-kiwi");
    payload.extend_from_slice(&20u32.to_le_bytes());
    payload.extend_from_slice(&(schema_deflated.len() as u32).to_le_bytes());
    payload.extend_from_slice(&schema_deflated);
    payload.extend_from_slice(&(data_deflated.len() as u32).to_le_bytes());
    payload.extend_from_slice(&data_deflated);

    let err = fig::read_fig(&payload).expect_err("huge schema type count must return Malformed");
    let text = format!("{err:?}");
    assert!(
        text.contains("Malformed") && text.contains("limit"),
        "expected bounded Malformed error, got {text}"
    );
}

#[test]
fn issue_2038_sketch_archive_deflates_large_json_and_classifies_zip64_distinctly() {
    // 1. A 200 KiB JSON page entry should compress sharply with Deflate and still
    // round-trip through sketch archive admission without hitting MAX_RATIO.
    let mut page_json = String::from(r#"{"_class":"page","do_objectID":"P1","name":"Page","layers":["#);
    for i in 0..1200 {
        if i > 0 {
            page_json.push(',');
        }
        page_json.push_str(&format!(
            r#"{{"_class":"rectangle","do_objectID":"R{i:04}","name":"Item {i}","frame":{{"x":{i},"y":{},"width":120,"height":80}}}}"#,
            (i * 37) % 1000
        ));
    }
    page_json.push_str("]}");
    assert!(page_json.len() > 100_000);

    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        z.start_file("document.json", opts).unwrap();
        z.write_all(br#"{"_class":"document","do_objectID":"D1","pages":[{"_ref":"pages/P1"}]}"#)
            .unwrap();
        z.start_file("meta.json", opts).unwrap();
        z.write_all(br#"{"appVersion":"100","commit":"test"}"#).unwrap();
        z.start_file("user.json", opts).unwrap();
        z.write_all(br#"{}"#).unwrap();
        z.start_file("pages/P1.json", opts).unwrap();
        z.write_all(page_json.as_bytes()).unwrap();
        z.finish().unwrap();
    }
    let initial = cursor.into_inner();
    let doc = sketch::Document::from_sketch(&initial).expect("read initial deflated sketch");
    let resaved = doc.to_sketch().expect("resave sketch with deflated JSON");
    assert!(
        resaved.len() < page_json.len() / 2,
        "resaved sketch JSON should be deflated ({} bytes vs {} uncompressed)",
        resaved.len(),
        page_json.len()
    );
    let roundtripped = sketch::Document::from_sketch(&resaved).expect("re-open resaved sketch");
    assert_eq!(roundtripped.pages().len(), 1);

    // 2. Malformed ZIP64 EOCD / locator (20 bytes before EOCD) must report Unsupported instead of NotAZip.
    let mut zip64 = vec![0u8; 64];
    zip64[0..4].copy_from_slice(b"PK\x06\x06");
    zip64[22..26].copy_from_slice(b"PK\x06\x07");
    zip64[42..46].copy_from_slice(b"PK\x05\x06");
    let sketch_err = sketch::Document::from_sketch(&zip64).expect_err("ZIP64 sketch must fail");
    assert!(
        format!("{sketch_err:?}").contains("Unsupported") && format!("{sketch_err:?}").contains("ZIP64"),
        "expected Unsupported ZIP64 in sketch::Document, got {sketch_err:?}"
    );
    let interop_err = interop::import_sketch(&zip64).expect_err("ZIP64 interop sketch must fail");
    assert!(
        format!("{interop_err:?}").contains("Unsupported") && format!("{interop_err:?}").contains("ZIP64"),
        "expected Unsupported ZIP64 in interop::import_sketch, got {interop_err:?}"
    );
    let zip_err = interop::read_zip_public(&zip64).expect_err("ZIP64 read_zip_public must fail");
    assert!(
        zip_err.contains("ZIP64"),
        "expected ZIP64 error in read_zip_public, got {zip_err}"
    );
}
