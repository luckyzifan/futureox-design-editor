//! File codecs shared by native and WebAssembly builds. Scene conversion lives
//! in the kernel. Sketch admission uses the same host-owned runtime budget.
#![forbid(unsafe_code)]

#[cfg(feature = "sketch-legacy-plist")]
use futureox_design_color::color;
use futureox_design_runtime::capacity;

#[cfg(feature = "fig")]
pub mod fig;
#[cfg(feature = "fig")]
pub mod fig_typed;
#[cfg(feature = "heic")]
pub mod heic;
pub mod jpeg;
#[cfg(feature = "pdf-interop")]
pub mod pdf;
pub mod sketch;

/// PNG includes the four-byte chunk name but excludes the length prefix.
pub fn png_crc32(name: &[u8; 4], data: &[u8]) -> u32 {
    let mut crc = crc32fast::Hasher::new();
    crc.update(name);
    crc.update(data);
    crc.finalize()
}

#[test]
fn png_crc_covers_name_and_payload_in_order() {
    assert_eq!(png_crc32(b"IEND", &[]), 0xae42_6082);
    for len in [1, 7, 8, 31, 32, 255, 65536] {
        let data: Vec<u8> = (0..len).map(|i| (i * 37) as u8).collect();
        let mut crc = !0u32;
        for &byte in b"IDAT".iter().chain(&data) {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                crc = (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
            }
        }
        assert_eq!(png_crc32(b"IDAT", &data), !crc);
    }
}
