//! Native input-only SIMD JSON decoder selection (`sonic-rs` default on 64-bit
//! native targets with explicit `CORE_NATIVE_JSON_DECODER=serde` negative
//! control). Canonical output, receipts and hashes always use `serde_json`.
use serde::de::DeserializeOwned;
use std::io;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Decoder {
    Serde,
    #[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
    Sonic,
}

#[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
fn find_minus_from(bytes: &[u8], mut offset: usize) -> Option<usize> {
    // SWAR 8-byte scan for ASCII '-' (0x2d) — Hacker's Delight zero-byte test.
    const REPEAT_MINUS: u64 = 0x2d2d_2d2d_2d2d_2d2d;
    const LO_ONES: u64 = 0x0101_0101_0101_0101;
    const HI_BITS: u64 = 0x8080_8080_8080_8080;
    while offset + 8 <= bytes.len() {
        let word = u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap());
        let xor = word ^ REPEAT_MINUS;
        let has_zero = xor.wrapping_sub(LO_ONES) & !xor & HI_BITS;
        if has_zero != 0 {
            return Some(offset + (has_zero.trailing_zeros() as usize >> 3));
        }
        offset += 8;
    }
    bytes[offset..]
        .iter()
        .position(|&b| b == b'-')
        .map(|i| offset + i)
}

#[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
fn may_contain_negative_zero(bytes: &[u8]) -> bool {
    let mut cursor = 0;
    while let Some(pos) = find_minus_from(bytes, cursor) {
        cursor = pos + 1;
        let Some(&first) = bytes.get(pos + 1) else {
            continue;
        };
        if !first.is_ascii_digit() {
            continue;
        }
        // Only JSON number tokens can precede `-` with a structural/whitespace byte
        // (ignores hyphens inside UUIDs/identifiers like `"layer-0"`).
        if pos > 0
            && !matches!(
                bytes[pos - 1],
                b':' | b',' | b'[' | b' ' | b'\t' | b'\n' | b'\r'
            )
        {
            continue;
        }
        let mut i = pos + 1;
        let mut any_nonzero = false;
        while let Some(&b) = bytes.get(i) {
            if b.is_ascii_digit() {
                if b != b'0' {
                    any_nonzero = true;
                }
                i += 1;
            } else if b == b'.' {
                i += 1;
            } else {
                break;
            }
        }
        if !any_nonzero {
            return true;
        }
        // Negative non-zero mantissa can still underflow IEEE-754 f64 to -0.0
        // when paired with a large negative decimal exponent (e.g. `-1e-325`).
        if matches!(bytes.get(i), Some(b'e' | b'E')) && bytes.get(i + 1) == Some(&b'-') {
            let mut exp: u32 = 0;
            let mut j = i + 2;
            while let Some(&d) = bytes.get(j) {
                if !d.is_ascii_digit() {
                    break;
                }
                exp = exp.saturating_mul(10).saturating_add(u32::from(d - b'0'));
                j += 1;
            }
            if exp >= 300 {
                return true;
            }
        }
    }
    false
}

impl Decoder {
    pub(crate) fn from_env_value(value: Option<&str>) -> io::Result<Self> {
        match value {
            #[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
            None | Some("sonic") => Ok(Self::Sonic),
            #[cfg(any(not(feature = "native-sonic-json"), target_arch = "x86"))]
            None => Ok(Self::Serde),
            Some("serde") => Ok(Self::Serde),
            #[cfg(any(not(feature = "native-sonic-json"), target_arch = "x86"))]
            Some("sonic") => Err(io::Error::other(
                "Native sonic JSON decoder was not compiled",
            )),
            Some(_) => Err(io::Error::other(
                "Invalid CORE_NATIVE_JSON_DECODER; expected serde or sonic",
            )),
        }
    }

    pub(crate) fn configured() -> io::Result<Self> {
        match std::env::var("CORE_NATIVE_JSON_DECODER") {
            Ok(val) => Self::from_env_value(Some(val.as_str())),
            Err(std::env::VarError::NotPresent) => Self::from_env_value(None),
            Err(std::env::VarError::NotUnicode(_)) => Err(io::Error::other(
                "Invalid CORE_NATIVE_JSON_DECODER; expected serde or sonic",
            )),
        }
    }

    #[inline]
    pub(crate) fn parse<T: DeserializeOwned>(self, bytes: &[u8]) -> io::Result<T> {
        match self {
            Self::Serde => serde_json::from_slice(bytes).map_err(io::Error::other),
            #[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
            Self::Sonic => {
                // `sonic-rs` normalizes `-0.0` to `+0.0`; route inputs containing a
                // negative-zero/underflow token to `serde_json` to keep 100% bit-exact parity.
                if may_contain_negative_zero(bytes) {
                    return serde_json::from_slice(bytes).map_err(io::Error::other);
                }
                match sonic_rs::from_slice(bytes) {
                    Ok(value) => Ok(value),
                    // Compatibility fallback preserves exact serde attributes and error text.
                    Err(_) => serde_json::from_slice(bytes).map_err(io::Error::other),
                }
            }
        }
    }
}

/// Parse UTF-8 JSON bytes using the host-configured native decoder (`sonic-rs`
/// by default on 64-bit native targets, falling back to `serde_json` on any
/// edge case, or strictly `serde_json` when `CORE_NATIVE_JSON_DECODER=serde`).
#[inline]
pub fn parse_json_slice<T: DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    Decoder::configured()?.parse(bytes)
}

/// Parse a UTF-8 JSON string using the host-configured native decoder.
#[inline]
pub fn parse_json_str<T: DeserializeOwned>(text: &str) -> io::Result<T> {
    parse_json_slice(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Document;

    #[test]
    fn env_value_defaults_to_sonic_on_supported_targets_and_supports_serde_opt_out() {
        #[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
        {
            assert_eq!(Decoder::from_env_value(None).unwrap(), Decoder::Sonic);
            assert_eq!(
                Decoder::from_env_value(Some("sonic")).unwrap(),
                Decoder::Sonic
            );
        }
        #[cfg(any(not(feature = "native-sonic-json"), target_arch = "x86"))]
        {
            assert_eq!(Decoder::from_env_value(None).unwrap(), Decoder::Serde);
            assert!(Decoder::from_env_value(Some("sonic")).is_err());
        }
        assert_eq!(
            Decoder::from_env_value(Some("serde")).unwrap(),
            Decoder::Serde
        );
        assert!(Decoder::from_env_value(Some("invalid")).is_err());
    }

    #[test]
    fn sonic_and_serde_parse_document_and_borderline_f64_bits_identically() {
        let json = r##"{
            "schemaVersion": 38,
            "id": "doc-sonic-parity",
            "name": "Parity",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["n1"]}],
            "nodes": {
                "n1": {
                    "id": "n1",
                    "kind": "rectangle",
                    "name": "Rect",
                    "width": 123.45678901234568,
                    "height": 0.0000000000000002220446049250313,
                    "transform": [1.0, 0.7071067811865476, -0.7071067811865476, 1.0, -0.0, 1e-308],
                    "opacity": 0.3333333333333333
                }
            }
        }"##;
        let from_serde: Document = Decoder::Serde.parse(json.as_bytes()).unwrap();
        #[cfg(all(feature = "native-sonic-json", not(target_arch = "x86")))]
        {
            let from_sonic: Document = Decoder::Sonic.parse(json.as_bytes()).unwrap();
            assert_eq!(from_sonic, from_serde);
            let n_serde = &from_serde.nodes["n1"];
            let n_sonic = &from_sonic.nodes["n1"];
            assert_eq!(n_sonic.width.to_bits(), n_serde.width.to_bits());
            assert_eq!(n_sonic.height.to_bits(), n_serde.height.to_bits());
            // Every float including `-0.0` and subnormal `1e-308` matches bit-for-bit.
            assert_eq!(
                n_sonic.transform.0.map(f64::to_bits),
                n_serde.transform.0.map(f64::to_bits)
            );
            assert_eq!(n_sonic.opacity.to_bits(), n_serde.opacity.to_bits());
            // Ordinary negative numbers without `-0.0` stay on the sonic-rs fast path.
            assert!(!may_contain_negative_zero(
                br#"{"id":"layer-0","x":-0.7071067811865476,"y":-12.5}"#
            ));
            assert!(may_contain_negative_zero(br#"{"x":-0.0}"#));
            assert!(may_contain_negative_zero(br#"{"x":-1e-400}"#));
        }
    }
}
