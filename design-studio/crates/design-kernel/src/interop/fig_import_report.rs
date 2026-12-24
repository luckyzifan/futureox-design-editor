use super::{Document, Error, FigImportReport, Result, import_fig_via_converter};
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) fn finish_fig_report(
    bytes: &[u8],
    native: std::result::Result<Document, crate::fig::Error>,
) -> Result<FigImportReport> {
    match native {
        Ok(document) => {
            let mut warnings = Vec::new();
            if let Some(metadata) = document
                .design_system
                .as_ref()
                .and_then(|s| s.sketch_containers.get("nodeMetadata"))
                .and_then(Value::as_object)
            {
                for (id, source) in metadata {
                    if let Some(notes) = source
                        .pointer("/bindings/figUntranslated")
                        .and_then(Value::as_str)
                    {
                        warnings.push(format!("FIG {id}: {notes}"));
                    }
                    if source.pointer("/bindings/prototypeFlow").is_some() {
                        warnings.push(format!("FIG {id}: prototype interactions retained as source metadata, not executable"));
                    }
                }
            }
            if let Some(notes) = document
                .design_system
                .as_ref()
                .and_then(|s| s.sketch_containers.get("figDocument"))
                .and_then(|v| v.get("notes"))
                .and_then(Value::as_array)
            {
                for note in notes.iter().filter_map(Value::as_str) {
                    warnings.push(format!("FIG document: {note}"));
                }
            }
            Ok(FigImportReport {
                document,
                backend: "rust-native-fig",
                warnings,
                native_error: None,
            })
        }
        Err(native) => {
            let converted = import_fig_via_converter(bytes).map_err(|converter| {
                Error::Unsupported(format!(
                    "FIG native import failed: {native}; fig2sketch fallback failed: {converter}"
                ))
            })?;
            let mut warnings = converted.warnings;
            warnings.insert(
                0,
                format!(
                    "FIG used fig2sketch compatibility conversion; native import failed: {native}"
                ),
            );
            Ok(FigImportReport {
                document: converted.document,
                backend: "fig2sketch",
                warnings,
                native_error: Some(native.to_string()),
            })
        }
    }
}

pub(crate) fn import_fig_report_files(
    bytes: &[u8],
    files: BTreeMap<String, Vec<u8>>,
) -> Result<FigImportReport> {
    finish_fig_report(bytes, crate::fig::import_fig_native_files(files))
}
