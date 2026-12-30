use super::*;

// #8067: observe the validation tree through one of its owned raster
// strings. A rejected output must no longer have the validation copy live.
#[test]
fn fd_output_limits_run_after_releasing_validated_media() {
    use base64::Engine as _;
    let asset = "fd-raster:00000000-0000-4000-8000-000000000001";
    let png = crate::export::encode_rgba(1, 1, &[5, 11, 17, 255]).unwrap();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    let value = serde_json::json!({
        "schemaVersion": 7, "id": "d", "name": "Media",
        "pages": [{"id":"p","name":"P","children":[],"background":"#ffffff"}],
        "nodes": {},
        "designSystem": {"rasterAssets": {(asset): uri}},
        // Short decimal literals expand into eight-byte binary floats.
        "extension": vec![0.1; 128],
    });
    let json = value.to_string();
    let fd = encode_value(&value).unwrap();
    assert!(fd.len() > json.len());
    assert_eq!(encode_authored_json(&json).unwrap(), fd);
    assert_eq!(decode_authored_json(&fd).unwrap(), json);

    // Deliberately out-of-order final keys exercise the fallback after
    // it has written the image into the streaming output.
    let mut writer = Writer::new();
    writer.u8(TAG_OBJECT);
    writer.varuint(value.as_object().unwrap().len() as u64);
    for key in [
        "designSystem",
        "extension",
        "id",
        "name",
        "nodes",
        "schemaVersion",
        "pages",
    ] {
        writer.str_ref(key);
        write_value(&mut writer, &value[key]).unwrap();
    }
    let unsorted = writer.finish();
    assert_eq!(decode_authored_json(&unsorted).unwrap(), json);

    for input in [None, Some(&fd), Some(&unsorted)] {
        let raster = std::cell::OnceCell::new();
        let validate = |doc: &Document| {
            doc.validate().unwrap();
            let media = &doc.design_system.as_ref().unwrap().raster_assets[asset];
            raster.set(std::sync::Arc::downgrade(media)).unwrap();
            Ok(())
        };
        let over_limit = || {
            let weak = raster.get().expect("validation must precede output");
            assert!(weak.upgrade().is_none(), "live validation media");
            "output limit"
        };
        let result = match input {
            Some(bytes) => decode_to_validated_json_bytes(
                bytes,
                json.len() - 1,
                true,
                validate,
                |_| "invalid",
                over_limit,
            ),
            None => {
                encode_json_str_validated(&json, json.len(), validate, |_| "invalid", over_limit)
            }
        };
        assert_eq!(result.unwrap_err(), "output limit");
    }
}

#[test]
fn large_fd_repeated_strings_use_an_exact_output_and_charge_every_reference() {
    let raw = "r".repeat(8 * 1024 * 1024);
    let value = serde_json::json!({
        "schemaVersion": 25, "id": "d", "name": "回读",
        "pages": [{"id":"p","name":"P","children":[],"background":"#ffffff"}],
        "nodes": {}, "extra": [&raw,"\n\t\"\\", &raw, null],
    });
    let fd = encode_value(&value).unwrap();
    drop(raw);
    let mut canonical = value;
    canonical["schemaVersion"] = Value::from(23);
    let expected = serde_json::to_vec(&canonical).unwrap();
    let decode = |limit| {
        decode_to_validated_json_bytes(
            &fd,
            limit,
            true,
            |doc| doc.validate().map_err(|_| "invalid"),
            |_| "binary",
            || "limit",
        )
    };
    // A string reused twice must not fit under a one-copy budget.
    assert_eq!(decode(fd.len() + 1024).unwrap_err(), "limit");
    assert_eq!(decode(expected.len() - 1).unwrap_err(), "limit");
    let out = decode(expected.len() * 2).unwrap();
    assert_eq!(out.len(), expected.len());
    assert!(out == expected);
    assert_eq!(out.capacity(), out.len());
}

#[test]
fn deferred_output_resumes_direct_writes_at_the_metadata_bound() {
    let raw = "x".repeat(2 * 1024 * 1024);
    let escaped = format!("{}\"\n文字", &raw[..BORROW_STRING_BYTES]);
    let mut out = LimitedJsonVec::new(0, 11 * 1024 * 1024);
    out.direct_capacity = 10 * 1024 * 1024;
    // Repeated references can already fill the normal reservation when
    // the metadata reaches its bound. The next byte must not double it.
    for _ in 0..3 {
        assert!(out.write_json_str(&raw).is_ok());
        out.push_byte(b',').unwrap();
    }
    assert!(out.write_json_str(&escaped).is_ok());
    assert_eq!(out.deferred.len(), 3);
    let prefix = format!(
        "\"{raw}\",\"{raw}\",\"{raw}\",{}",
        serde_json::to_string(&escaped).unwrap()
    );
    let padding = vec![b' '; INLINE_JSON_BYTES - out.bytes.len()];
    out.push_slice(&padding).unwrap();
    assert_eq!(out.deferred.len(), 3);
    out.push_byte(b',').unwrap();
    assert!(out.deferred.is_empty());
    assert_eq!(out.limit, 11 * 1024 * 1024);
    assert!(out.bytes.capacity() <= out.limit);
    assert_eq!(out.direct_capacity, 0);
    let tail = &raw[..BORROW_STRING_BYTES];
    assert!(out.write_json_str(tail).is_ok());
    assert!(out.bytes.capacity() <= out.limit);
    assert!(out.bytes.starts_with(prefix.as_bytes()));
    assert!(out.bytes.ends_with(format!(",\"{tail}\"").as_bytes()));
    assert_eq!(
        out.bytes.len(),
        prefix.len() + padding.len() + 3 + tail.len()
    );
}
