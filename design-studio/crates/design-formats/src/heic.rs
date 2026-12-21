//! Lossless HEVC I_PCM still-image framing shared by the HEIC reader and the
//! kernel's HEIC writer. Fails closed on compressed or inter-predicted HEVC
//! payloads rather than silently misinterpreting pixels.

#[cfg(feature = "heic-export")]
pub mod encode;
pub mod ipcm;

#[cfg(feature = "heic-export")]
pub use encode::encode;

pub use ipcm::decode_ipcm;

pub struct DecodedHeic {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub icc: Option<Vec<u8>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pad_block_rounds_to_coding_blocks_and_rejects_overflow() {
        assert_eq!(ipcm::pad_block(0).unwrap(), 0);
        assert_eq!(ipcm::pad_block(1).unwrap(), 32);
        assert_eq!(ipcm::pad_block(32).unwrap(), 32);
        assert_eq!(ipcm::pad_block(33).unwrap(), 64);
        assert!(ipcm::pad_block(u32::MAX).is_err());
    }

    #[test]
    fn decode_ipcm_rejects_empty_foreign_and_truncated_containers() {
        assert!(decode_ipcm(b"").is_err());
        assert!(decode_ipcm(b"not-a-heic-file").is_err());
        assert!(decode_ipcm(b"\0\0\0\x08ftyp").is_err());
    }
}
