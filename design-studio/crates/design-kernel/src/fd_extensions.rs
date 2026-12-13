//! Opaque, inert FD metadata re-exported from `futureox-design-model`.
pub use futureox_design_model::fd_extensions::*;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn envelope(payload: Value) -> FdCompatibility {
        serde_json::from_value(json!({
            "contractVersion": 1,
            "requiredCapabilities": [],
            "extensions": { "org.example/metadata": payload }
        }))
        .unwrap()
    }
    #[test]
    fn optional_payload_roundtrips_without_interpretation() {
        let original = envelope(json!({
            "array": [null, true, 1.25, "文字"],
            "url": "file:///inert",
            "permission": "never grants access"
        }));
        original.validate().unwrap();
        let value = serde_json::to_value(&original).unwrap();
        let bytes = crate::binfmt::encode_value(&value).unwrap();
        let restored: FdCompatibility =
            serde_json::from_value(crate::binfmt::decode_value(&bytes).unwrap()).unwrap();
        assert_eq!(original, restored);
    }
}
