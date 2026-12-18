//! Bounds-checked integer reads from independent TIFF/EXIF byte order.
//!
//! Both the desktop-capable kernel and the wasm-safe color/model leaf crates
//! decode embedded raster metadata; keeping one checked endian reader ensures
//! overflow and truncation behavior stays identical everywhere.

/// Byte order declared by a container header (`II` little, `MM` big).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Endian {
    Little,
    Big,
}

impl Endian {
    /// Read a 16-bit integer at `offset`, returning `None` when truncated or
    /// when the offset overflows.
    pub fn u16(self, bytes: &[u8], offset: usize) -> Option<u16> {
        let raw: [u8; 2] = bytes.get(offset..offset.checked_add(2)?)?.try_into().ok()?;
        Some(match self {
            Self::Little => u16::from_le_bytes(raw),
            Self::Big => u16::from_be_bytes(raw),
        })
    }

    /// Read a 32-bit integer at `offset`, returning `None` when truncated or
    /// when the offset overflows.
    pub fn u32(self, bytes: &[u8], offset: usize) -> Option<u32> {
        let raw: [u8; 4] = bytes.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
        Some(match self {
            Self::Little => u32::from_le_bytes(raw),
            Self::Big => u32::from_be_bytes(raw),
        })
    }

    /// Read a 64-bit integer at `offset`, returning `None` when truncated or
    /// when the offset overflows.
    pub fn u64(self, bytes: &[u8], offset: usize) -> Option<u64> {
        let raw: [u8; 8] = bytes.get(offset..offset.checked_add(8)?)?.try_into().ok()?;
        Some(match self {
            Self::Little => u64::from_le_bytes(raw),
            Self::Big => u64::from_be_bytes(raw),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_both_byte_orders_and_rejects_overflow_and_truncation() {
        let bytes = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0];
        assert_eq!(Endian::Big.u16(&bytes, 0), Some(0x1234));
        assert_eq!(Endian::Little.u16(&bytes, 0), Some(0x3412));
        assert_eq!(Endian::Big.u32(&bytes, 0), Some(0x1234_5678));
        assert_eq!(Endian::Little.u32(&bytes, 0), Some(0x7856_3412));
        assert_eq!(Endian::Big.u64(&bytes, 0), Some(0x1234_5678_9abc_def0));
        assert_eq!(Endian::Little.u64(&bytes, 0), Some(0xf0de_bc9a_7856_3412));
        assert_eq!(Endian::Big.u32(&bytes, 5), None);
        assert_eq!(Endian::Big.u32(&bytes, usize::MAX), None);
    }
}
