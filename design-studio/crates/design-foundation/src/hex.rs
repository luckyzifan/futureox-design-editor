//! Lowercase hexadecimal encoding shared by every Rust crate.
//!
//! Digests appear in native metadata, FIG/Sketch interchange and host font
//! payloads. Keeping one encoder avoids per-crate `format!` loops and fixes the
//! output contract (lowercase ASCII, two digits per byte) in one place.

const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// Encode bytes as lowercase hexadecimal, two characters per byte.
pub fn encode_lower(bytes: &[u8]) -> String {
    let mut out = Vec::with_capacity(bytes.len().saturating_mul(2));
    for &byte in bytes {
        out.push(DIGITS[usize::from(byte >> 4)]);
        out.push(DIGITS[usize::from(byte & 0x0f)]);
    }
    String::from_utf8(out).expect("hexadecimal digits are valid ASCII")
}

/// True when every byte is an ASCII lowercase hexadecimal digit.
pub fn is_lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn decode_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decode exactly `2 * N` hexadecimal digits (either case) into `N` bytes.
pub fn decode_exact<const N: usize>(value: &str) -> Option<[u8; N]> {
    let bytes = value.as_bytes();
    if bytes.len() != N.saturating_mul(2) {
        return None;
    }
    let mut out = [0u8; N];
    for (index, pair) in bytes.chunks_exact(2).enumerate() {
        out[index] = (decode_nibble(pair[0])? << 4) | decode_nibble(pair[1])?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_empty_and_arbitrary_bytes_in_lowercase() {
        assert_eq!(encode_lower(&[]), "");
        assert_eq!(
            encode_lower(&[0, 1, 0x0f, 0x10, 0xab, 0xff]),
            "00010f10abff"
        );
    }

    #[test]
    fn decodes_exact_digests_and_validates_lower_hex() {
        assert_eq!(decode_exact::<4>("00010f10"), Some([0, 1, 0x0f, 0x10]));
        assert_eq!(decode_exact::<2>("00ff"), Some([0, 0xff]));
        assert_eq!(decode_exact::<2>("00FF"), Some([0, 0xff]));
        assert_eq!(decode_exact::<2>("00f"), None);
        assert_eq!(decode_exact::<2>("00fg"), None);
        assert!(is_lower_hex("0123456789abcdef"));
        assert!(!is_lower_hex("0123456789ABCDEF"));
    }
}
