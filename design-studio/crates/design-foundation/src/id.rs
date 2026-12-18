//! Shared identifier-shape checks used across import, export and storage.

/// True for the canonical `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` form:
/// length 36, ASCII hex digits and hyphens at the four group boundaries.
pub fn is_uuid_shaped(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ascii_uuid_shapes_and_rejects_other_forms() {
        assert!(is_uuid_shaped("12345678-1234-1234-1234-1234567890ab"));
        assert!(is_uuid_shaped("ABCDEF01-2345-6789-ABCD-EF0123456789"));
        assert!(!is_uuid_shaped("1234567-1234-1234-1234-1234567890ab"));
        assert!(!is_uuid_shaped("123456781234-1234-1234-1234567890ab"));
        assert!(!is_uuid_shaped("12345678-1234-1234-1234-1234567890ag"));
        assert!(!is_uuid_shaped("12345678-1234-1234-1234-1234567890é"));
    }
}
