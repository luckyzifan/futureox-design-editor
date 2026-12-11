//! Hardware SIMD byte scanners (C11 NEON/SSE2) and in-process macOS CoreText
//! C ABI glyph outline bridge. All `unsafe` FFI boundaries are confined to
//! this crate and verified against pure-Rust scalar reference implementations.
#![deny(unsafe_op_in_unsafe_fn)]

/// Convert complete SIMD groups only. The caller handles the remainder with
/// the exact portable encoder, including on unsupported architectures.
#[cfg(all(feature = "rgba8", not(target_arch = "wasm32")))]
pub fn straight_rgba8_blocks(pixels: &[[f32; 4]], dest: &mut [u8]) -> usize {
    unsafe extern "C" {
        fn futureox_rgba8_blocks(src: *const f32, dest: *mut u8, count: usize) -> usize;
    }
    assert_eq!(dest.len(), std::mem::size_of_val(pixels) / size_of::<f32>());
    let count = pixels.len() & !3;
    if count == 0 {
        return 0;
    }
    // SAFETY: the non-aliasing slices contain four consecutive floats and
    // four writable bytes per pixel. C consumes neither pointer after return.
    let used = unsafe { futureox_rgba8_blocks(pixels.as_ptr().cast(), dest.as_mut_ptr(), count) };
    assert!(used == 0 || used == count);
    used
}

/// Scalar reference scanner for plain unescaped JSON ASCII bytes (`0x20..0x80`
/// excluding `"` and `\`). Used on `wasm32` and as the differential oracle in tests.
#[inline]
pub fn scalar_json_plain_ascii_prefix(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .position(|b| *b < 0x20 || *b >= 0x80 || matches!(*b, b'"' | b'\\'))
        .unwrap_or(bytes.len())
}

#[inline]
fn scalar_base64_sextet(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Scalar reference validator for canonical padded Base64 strings.
pub fn scalar_canonical_base64_decoded_len(bytes: &[u8]) -> Option<usize> {
    let len = bytes.len();
    if len < 4 || len % 4 != 0 {
        return None;
    }
    let pad = if bytes[len - 1] == b'=' {
        if bytes[len - 2] == b'=' { 2 } else { 1 }
    } else {
        0
    };
    let body = len - pad;
    for &b in &bytes[..body] {
        scalar_base64_sextet(b)?;
    }
    if pad == 1 && (scalar_base64_sextet(bytes[len - 2])? & 0b11) != 0 {
        return None;
    }
    if pad == 2 && (scalar_base64_sextet(bytes[len - 3])? & 0b1111) != 0 {
        return None;
    }
    Some((len / 4) * 3 - pad)
}

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_simd_json_plain_ascii_prefix(buf: *const u8, len: usize) -> usize;
    fn futureox_simd_base64_decoded_len(buf: *const u8, len: usize) -> i64;
}

/// Returns the length of the leading plain JSON ASCII run (`0x20..0x80` without
/// `"` or `\`). Accelerated by 16-byte NEON/SSE2 SIMD on native hosts.
#[inline]
pub fn json_plain_ascii_prefix(bytes: &[u8]) -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if bytes.len() >= 16 {
            // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and the C
            // function does not retain the pointer or read past `len`.
            let count =
                unsafe { futureox_simd_json_plain_ascii_prefix(bytes.as_ptr(), bytes.len()) };
            return count.min(bytes.len());
        }
    }
    scalar_json_plain_ascii_prefix(bytes)
}

/// Validates canonical Base64 bytes (including non-zero pad bit rejection) and
/// returns the exact decoded byte length.
#[inline]
pub fn canonical_base64_decoded_len(bytes: &[u8]) -> Option<usize> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if bytes.len() >= 16 {
            // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads.
            let decoded = unsafe { futureox_simd_base64_decoded_len(bytes.as_ptr(), bytes.len()) };
            return usize::try_from(decoded).ok();
        }
    }
    scalar_canonical_base64_decoded_len(bytes)
}

/// Normalized CoreText glyph outline segment in font design units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OutlineSegment {
    Move(f32, f32),
    Line(f32, f32),
    Quad(f32, f32, f32, f32),
    Cubic(f32, f32, f32, f32, f32, f32),
    Close,
}

#[cfg(target_os = "macos")]
mod macos_coretext {
    use super::OutlineSegment;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct RawOutlineCmd {
        opcode: u8,
        _pad: [u8; 3],
        coords: [f32; 6],
    }

    unsafe extern "C" {
        fn futureox_macos_pingfang_available() -> i32;
        fn futureox_macos_pingfang_outline(
            display: i32,
            glyph: u16,
            expected_units: i32,
            out_cmds: *mut RawOutlineCmd,
            capacity: usize,
            out_advance: *mut f64,
        ) -> i32;
    }

    pub fn available() -> bool {
        // SAFETY: Thread-safe `pthread_once` CoreText probe with no pointer arguments.
        unsafe { futureox_macos_pingfang_available() != 0 }
    }

    pub fn outline(
        display: bool,
        glyph: u16,
        expected_units: i32,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        const MAX_CMDS: usize = 4096;
        let mut raw = vec![RawOutlineCmd::default(); MAX_CMDS];
        let mut advance = 0.0_f64;
        // SAFETY: `raw` has capacity `MAX_CMDS` and `advance` is a valid stack `f64`.
        let count = unsafe {
            futureox_macos_pingfang_outline(
                i32::from(display),
                glyph,
                expected_units,
                raw.as_mut_ptr(),
                raw.len(),
                &mut advance,
            )
        };
        if count <= 0 || (count as usize) > MAX_CMDS {
            return None;
        }
        if !advance.is_finite() || !(0.0..65536.0).contains(&advance) {
            return None;
        }
        let mut segments = Vec::with_capacity(count as usize);
        for item in &raw[..(count as usize)] {
            let c = item.coords;
            let seg = match item.opcode {
                0 if c[0].is_finite() && c[1].is_finite() => OutlineSegment::Move(c[0], c[1]),
                1 if c[0].is_finite() && c[1].is_finite() => OutlineSegment::Line(c[0], c[1]),
                2 if c[..4].iter().all(|v| v.is_finite()) => {
                    OutlineSegment::Quad(c[0], c[1], c[2], c[3])
                }
                3 if c.iter().all(|v| v.is_finite()) => {
                    OutlineSegment::Cubic(c[0], c[1], c[2], c[3], c[4], c[5])
                }
                4 => OutlineSegment::Close,
                _ => return None,
            };
            segments.push(seg);
        }
        Some((segments, advance))
    }
}

#[cfg(target_os = "macos")]
pub fn macos_pingfang_available() -> bool {
    macos_coretext::available()
}

#[cfg(not(target_os = "macos"))]
pub fn macos_pingfang_available() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn macos_pingfang_outline(
    display: bool,
    glyph: u16,
    expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    macos_coretext::outline(display, glyph, expected_units)
}

#[cfg(not(target_os = "macos"))]
pub fn macos_pingfang_outline(
    _display: bool,
    _glyph: u16,
    _expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simd_json_plain_ascii_matches_scalar_across_all_bytes_and_alignments() {
        let mut arena = vec![b'a'; 256];
        for align in 0..19 {
            for len in 0..96 {
                let slice = &arena[align..align + len];
                assert_eq!(
                    json_plain_ascii_prefix(slice),
                    scalar_json_plain_ascii_prefix(slice)
                );
            }
            for byte in 0_u8..=255 {
                for pos in [0, 1, 7, 15, 16, 17, 31, 32, 47, 63] {
                    arena.fill(b'x');
                    arena[align + pos] = byte;
                    let slice = &arena[align..align + 80];
                    assert_eq!(
                        json_plain_ascii_prefix(slice),
                        scalar_json_plain_ascii_prefix(slice),
                        "mismatch at align={align}, pos={pos}, byte={byte:#04x}"
                    );
                }
            }
        }
    }

    #[test]
    fn simd_base64_matches_scalar_and_rejects_non_canonical_padding() {
        let valid_cases: &[&[u8]] = &[
            b"AAAA",
            b"AAA=",
            b"AA==",
            b"TWFuTWFuTWFuTWFuTWFuTWFuTWFuTWFu",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQ0VM",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQ0U=",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQw==",
        ];
        for case in valid_cases {
            assert_eq!(
                canonical_base64_decoded_len(case),
                scalar_canonical_base64_decoded_len(case),
                "valid case failed: {:?}",
                std::str::from_utf8(case)
            );
            assert!(canonical_base64_decoded_len(case).is_some());
        }

        let invalid_cases: &[&[u8]] = &[
            b"",
            b"ABC",
            b"AAB=",                             // non-zero trailing 2 bits in pad=1
            b"AB==",                             // non-zero trailing 4 bits in pad=2
            b"TWFuTWFuTWFuTWFuTWFuTWFuTWFuTWF=", // non-zero pad bit after 16-byte SIMD loop
            b"TWFuTWFuTWFuTWFuTWFu\nWFuTWFuTWFu",
            b"TWFuTWFuTWFuTWFuTWFu-WFuTWFuTWFu",
        ];
        for case in invalid_cases {
            assert_eq!(
                canonical_base64_decoded_len(case),
                scalar_canonical_base64_decoded_len(case)
            );
            assert_eq!(canonical_base64_decoded_len(case), None);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn in_process_coretext_pingfang_extracts_valid_outlines_and_rejects_bad_units() {
        if !macos_pingfang_available() {
            return;
        }
        // PingFang UI Text SC has 1028 upem on macOS; glyph 217 ("系") has a multi-contour outline.
        let found = [1028, 1000, 2048].into_iter().find_map(|upem| {
            (1_u16..512)
                .find_map(|gid| macos_pingfang_outline(false, gid, upem).map(|res| (upem, res)))
        });
        let (upem, (segments, advance)) =
            found.expect("PingFang UI Text should yield a valid glyph outline");
        assert!(!segments.is_empty());
        assert!(advance > 0.0 && advance < 4096.0);
        // Wrong units must fail closed.
        assert!(macos_pingfang_outline(false, 217, upem + 1).is_none());
        // Glyph 0 (.notdef) must return None.
        assert!(macos_pingfang_outline(false, 0, upem).is_none());
    }
}
