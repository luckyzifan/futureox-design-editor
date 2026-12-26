//! The UI may yield between phases, but only the final phase can publish
//! the model, byte ledger, topology or receipt. One candidate per engine.
use super::{Fonts, State, certify_resolved, resolve_definitions, resolve_geometry};
use crate::error_codes::DERIVED_STATE_STALE;
use crate::scene::{Document, DocumentNodes};

pub(super) struct Pending {
    base: u32,
    document: Document,
    original: DocumentNodes,
    stamp: crate::font::FontSourceStamp,
    fonts: Fonts,
    phase: u8,
}

impl State {
    pub(crate) fn start_warmup(&mut self, json: &str, fonts: &Fonts) -> Result<u32, String> {
        self.warmup = None;
        let serial = self
            .warmup_serial
            .checked_add(1)
            .ok_or("DERIVED_STATE_EXHAUSTED")?;
        crate::capacity::check_document_bytes(json.len())?;
        let mut document: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
        document.validate()?;
        document.nodes.share();
        self.warmup = Some(Box::new(Pending {
            base: self.receipt,
            original: document.nodes.clone(),
            stamp: fonts.source_stamp(),
            fonts: fonts.with_resources(&document.fonts)?,
            document,
            phase: 0,
        }));
        self.warmup_serial = serial;
        Ok(serial)
    }

    pub(crate) fn cancel_warmup(&mut self, serial: u32) {
        if serial == self.warmup_serial {
            self.warmup = None;
        }
    }

    pub(crate) fn advance_warmup(
        &mut self,
        serial: u32,
        fonts: &Fonts,
    ) -> Result<Option<String>, String> {
        if self.warmup_serial != serial {
            return Err(DERIVED_STATE_STALE.into());
        }
        let mut pending = self.warmup.take().ok_or(DERIVED_STATE_STALE)?;
        if pending.base != self.receipt || pending.stamp != fonts.source_stamp() {
            return Err(DERIVED_STATE_STALE.into());
        }
        match pending.phase {
            0 => resolve_definitions(&mut pending.document)?,
            1 => resolve_geometry(&mut pending.document, &pending.fonts)?,
            _ => {
                let ledger = certify_resolved(&mut pending.document)?;
                let reply = self.finish(&pending.original, pending.document, None, ledger)?;
                self.font_stamp = Some(pending.stamp);
                return Ok(Some(reply));
            }
        }
        pending.phase += 1;
        self.warmup = Some(pending);
        Ok(None)
    }
}
