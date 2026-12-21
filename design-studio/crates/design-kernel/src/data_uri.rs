//! Shared base64 data-URI parsing/encoding for interchange and export paths.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use futureox_design_native_accel::{
    base64_encode_slice, base64_encoded_len, canonical_base64_decode,
};

/// Decode a `data:<mime>[,;...],<base64>` URI, trimming surrounding payload
/// whitespace. Missing `data:`/comma or invalid base64 returns `None`.
pub(crate) fn decode_base64(uri: &str) -> Option<(String, Vec<u8>)> {
    let payload = uri.strip_prefix("data:")?;
    let (meta, data64) = payload.split_once(',')?;
    let mime = meta.split(';').next().unwrap_or("image/png").to_string();
    let bytes = decode_base64_payload(data64).ok()?;
    Some((mime, bytes))
}

/// Decode a base64 payload without trimming whitespace. Canonical padded
/// payloads take the existing SIMD decoder; every other input keeps the
/// base64 crate's exact acceptance and error type.
pub(crate) fn decode_base64_exact(payload: &str) -> Result<Vec<u8>, base64::DecodeError> {
    if !payload.is_empty()
        && let Some(bytes) = canonical_base64_decode(payload.as_bytes())
    {
        return Ok(bytes);
    }
    STANDARD.decode(payload)
}

/// Decode a base64 payload already split from its data-URI prefix.
pub(crate) fn decode_base64_payload(payload: &str) -> Result<Vec<u8>, base64::DecodeError> {
    let trimmed = payload.trim();
    if trimmed.is_empty() {
        return STANDARD.decode(trimmed);
    }
    // Every canonical padded payload decodes identically in one SIMD pass.
    // Invalid or padded-edge inputs keep the base64 crate's exact error type.
    decode_base64_exact(trimmed)
}

/// Build a canonical base64 data URI for `bytes`.
pub(crate) fn encode_base64(mime: &str, bytes: &[u8]) -> String {
    const MARKER: &str = ";base64,";
    if let Some(encoded_len) = base64_encoded_len(bytes.len()) {
        let prefix_len = 5 + mime.len() + MARKER.len();
        if let Some(total) = prefix_len.checked_add(encoded_len) {
            let mut out = Vec::with_capacity(total);
            out.extend_from_slice(b"data:");
            out.extend_from_slice(mime.as_bytes());
            out.extend_from_slice(MARKER.as_bytes());
            let start = out.len();
            out.resize(total, 0);
            if let Some(written) = base64_encode_slice(bytes, &mut out[start..])
                && written == encoded_len
                && let Ok(text) = String::from_utf8(out)
            {
                return text;
            }
        }
    }
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference_encode(mime: &str, bytes: &[u8]) -> String {
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }

    #[test]
    fn encode_matches_scalar_data_uri_for_all_padding_classes() {
        let bytes: Vec<u8> = (0..=255u8).collect();
        for len in [0, 1, 2, 3, 4, 15, 16, 17, 23, 24, 25, 63, 64, 65, 128, 256] {
            for mime in ["image/png", "image/svg+xml", "application/octet-stream", ""] {
                let expected = reference_encode(mime, &bytes[..len]);
                let actual = encode_base64(mime, &bytes[..len]);
                assert_eq!(actual, expected, "len={len} mime={mime:?}");
            }
        }
        assert_eq!(
            encode_base64("图/片", &bytes[..7]),
            reference_encode("图/片", &bytes[..7])
        );
    }

    #[test]
    fn decode_matches_scalar_oracle_for_valid_and_invalid_inputs() {
        let bytes: Vec<u8> = (0..=255u8).collect();
        for len in [0, 1, 2, 3, 4, 15, 16, 17, 23, 24, 25, 63, 64, 65] {
            let encoded = STANDARD.encode(&bytes[..len]);
            assert_eq!(
                decode_base64_payload(&encoded).unwrap(),
                STANDARD.decode(&encoded).unwrap()
            );
            let padded = format!("  {encoded}\n");
            assert_eq!(decode_base64_payload(&padded).unwrap(), &bytes[..len]);
        }
        for invalid in [
            "A",
            "AAA",
            "A===",
            "AA=A",
            "AB==",
            "ABC=",
            "##==",
            "éééé",
            "AAAA AAAA",
        ] {
            let expected = STANDARD.decode(invalid);
            let actual = decode_base64_payload(invalid);
            match (expected, actual) {
                (Ok(a), Ok(b)) => assert_eq!(a, b, "input={invalid:?}"),
                (Err(_), Err(_)) => {}
                (a, b) => panic!("invalid input mismatch for {invalid:?}: {a:?} vs {b:?}"),
            }
        }
        assert_eq!(
            decode_base64("data:image/png;base64,AQID").unwrap(),
            ("image/png".into(), vec![1, 2, 3])
        );
        assert_eq!(
            decode_base64("data:image/svg+xml;charset=utf-8, AQID ")
                .unwrap()
                .0,
            "image/svg+xml"
        );
        assert!(decode_base64("image/png;base64,AQID").is_none());
        assert!(decode_base64("data:image/png;base64,!").is_none());
        // The untrimmed helper preserves whitespace rejection exactly.
        for input in [
            "",
            "AQID",
            "AQID\n",
            " AQID",
            "AB==",
            "AAA",
            "##==",
            "AAAA AAAA",
        ] {
            let expected = STANDARD.decode(input);
            let actual = decode_base64_exact(input);
            match (expected, actual) {
                (Ok(a), Ok(b)) => assert_eq!(a, b, "input={input:?}"),
                (Err(_), Err(_)) => {}
                (a, b) => panic!("exact mismatch for {input:?}: {a:?} vs {b:?}"),
            }
        }
    }
}
