//! Shared classic TIFF/EXIF orientation-entry validation.
//!
//! Callers keep their own directory-walking and decoding rules; this module
//! only binds the identical SHORT/single-entry/value-range/conflict contract.

/// Failure of one orientation tag entry in a classic TIFF/EXIF directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrientationError {
    InvalidTypeOrCount,
    InvalidValue,
    Conflicting,
}

impl OrientationError {
    /// Format the legacy EXIF/TIFF error phrase for the given container label.
    pub fn message(self, label: &str) -> String {
        match self {
            Self::InvalidTypeOrCount => format!("Invalid {label} orientation type or count"),
            Self::InvalidValue => {
                format!("Invalid {label} orientation value (expected 1 through 8)")
            }
            Self::Conflicting => format!("Conflicting {label} orientation values"),
        }
    }
}

/// Validate the type/count fields before reading the value word, preserving
/// short-circuit truncation behavior of the directory readers.
pub fn validate_orientation_type(tag_type: u16, count: u32) -> Result<(), OrientationError> {
    if tag_type == 3 && count == 1 {
        Ok(())
    } else {
        Err(OrientationError::InvalidTypeOrCount)
    }
}

/// Validate one EXIF/TIFF orientation value (1 through 8) and record it,
/// rejecting conflicting duplicate tags.
pub fn record_orientation_value(value: u16, seen: &mut Option<u8>) -> Result<(), OrientationError> {
    let current = u8::try_from(value)
        .ok()
        .filter(|value| (1..=8).contains(value))
        .ok_or(OrientationError::InvalidValue)?;
    if seen.is_some_and(|previous| previous != current) {
        return Err(OrientationError::Conflicting);
    }
    *seen = Some(current);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_type_value_range_and_conflicts() {
        assert_eq!(validate_orientation_type(3, 1), Ok(()));
        assert_eq!(
            validate_orientation_type(4, 1),
            Err(OrientationError::InvalidTypeOrCount)
        );
        assert_eq!(
            validate_orientation_type(3, 2),
            Err(OrientationError::InvalidTypeOrCount)
        );

        let mut seen = None;
        assert_eq!(record_orientation_value(6, &mut seen), Ok(()));
        assert_eq!(seen, Some(6));
        assert_eq!(record_orientation_value(6, &mut seen), Ok(()));
        assert_eq!(
            record_orientation_value(8, &mut seen),
            Err(OrientationError::Conflicting)
        );
        assert_eq!(seen, Some(6));

        let mut fresh = None;
        for invalid in [0, 9, 255, 256, 65535] {
            assert_eq!(
                record_orientation_value(invalid, &mut fresh),
                Err(OrientationError::InvalidValue)
            );
            assert_eq!(fresh, None);
        }
        assert_eq!(
            OrientationError::InvalidTypeOrCount.message("EXIF"),
            "Invalid EXIF orientation type or count"
        );
        assert_eq!(
            OrientationError::InvalidValue.message("TIFF"),
            "Invalid TIFF orientation value (expected 1 through 8)"
        );
        assert_eq!(
            OrientationError::Conflicting.message("EXIF"),
            "Conflicting EXIF orientation values"
        );
    }
}
