//! Canonical machine-readable kernel and desktop transport error codes shared
//! across Rust, WASM, and TypeScript boundaries (`kernel/error-codes.ts`) so
//! callers never depend on ad-hoc prose matching.

pub const DERIVED_STATE_STALE: &str = "DERIVED_STATE_STALE";
pub const DERIVE_UNSUPPORTED_STATE: &str = "DERIVE_UNSUPPORTED_STATE";
pub const DOCUMENT_RESOURCE_LIMIT: &str = "DOCUMENT_RESOURCE_LIMIT";
pub const DOCUMENT_TOO_LARGE: &str = "DOCUMENT_TOO_LARGE";
pub const FRAME_TOO_LARGE: &str = "FRAME_TOO_LARGE";
pub const GPU_DEVICE_LOST: &str = "GPU_DEVICE_LOST";
pub const NATIVE_RENDER_TOO_LARGE: &str = "NATIVE_RENDER_TOO_LARGE";
pub const POSE_LEAF_UNAVAILABLE: &str = "POSE_LEAF_UNAVAILABLE";
pub const PREPARATION_SESSION_EXHAUSTED: &str = "PREPARATION_SESSION_EXHAUSTED";
pub const PREVIEW_CANCELLED: &str = "PREVIEW_CANCELLED";
pub const PRODUCT_EXPORT_REJECTED: &str = "PRODUCT_EXPORT_REJECTED";
pub const SEQUENTIAL_DISPLAY_UNSUPPORTED: &str = "SEQUENTIAL_DISPLAY_UNSUPPORTED";

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn canonical_error_codes_are_unique_upper_snake_case() {
        let codes = [
            DERIVED_STATE_STALE,
            DERIVE_UNSUPPORTED_STATE,
            DOCUMENT_RESOURCE_LIMIT,
            DOCUMENT_TOO_LARGE,
            FRAME_TOO_LARGE,
            GPU_DEVICE_LOST,
            NATIVE_RENDER_TOO_LARGE,
            POSE_LEAF_UNAVAILABLE,
            PREPARATION_SESSION_EXHAUSTED,
            PREVIEW_CANCELLED,
            PRODUCT_EXPORT_REJECTED,
            SEQUENTIAL_DISPLAY_UNSUPPORTED,
        ];
        let unique: BTreeSet<&str> = codes.into_iter().collect();
        assert_eq!(unique.len(), codes.len());
        for code in codes {
            assert!(!code.is_empty());
            assert!(
                code.bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_'),
                "invalid error code format: {code}"
            );
        }
    }
}
