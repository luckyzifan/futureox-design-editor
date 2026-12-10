//! Canonical machine-readable kernel error codes shared across Rust, WASM,
//! and TypeScript boundaries so callers never depend on ad-hoc prose matching.

pub const DERIVED_STATE_STALE: &str = "DERIVED_STATE_STALE";
pub const DERIVE_UNSUPPORTED_STATE: &str = "DERIVE_UNSUPPORTED_STATE";
pub const DOCUMENT_RESOURCE_LIMIT: &str = "DOCUMENT_RESOURCE_LIMIT";
