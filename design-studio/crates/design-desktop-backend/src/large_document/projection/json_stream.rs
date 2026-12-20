//! The old inline size is now a transport choice for JSON projections.
//! Sketch conversion and the generic property inspector retain their bounds.
use super::{
    AtomicBool, Changes, Document, MAX_FRAGMENT_BYTES, Projection, Request, Result, Session, Span,
    Value, check_cancel, digest, issue, json,
};

const INLINE: usize = 2 * 1024 * 1024;
const CHUNK: usize = 512 * 1024;

pub(super) fn limit() -> usize {
    let memory = futureox_design_kernel::capacity::memory_budget_bytes();
    crate::document_byte_limit().min((memory / 8) as usize)
}

pub(super) fn canvas_limit(s: &Session) -> usize {
    if s.format == "json" { limit() } else { INLINE }
}

#[cfg_attr(test, derive(Clone, Debug, PartialEq))]
pub(super) struct Transfer {
    bytes: Vec<u8>,
    hash: String,
    next: usize,
}

pub(super) fn publish(
    s: &mut Session,
    request: Request,
    document: Document,
    warnings: Vec<String>,
    cancel: &AtomicBool,
) -> Result<Value> {
    check_cancel(cancel).map_err(issue)?;
    let bytes = crate::bounded_json(
        &document,
        canvas_limit(s),
        futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
    )?;
    let encoded_bytes = bytes.len();
    let key = request
        .key
        .ok_or_else(|| issue("Missing source projection key"))?;
    let mut receipt = json!({"owner":s.owner,"revision":s.revision,"key":key,"warnings":warnings,"nodes":document.nodes.len()});
    let transfer = if encoded_bytes > INLINE {
        let hash = digest(&bytes);
        receipt["hash"] = json!(hash);
        receipt["bytes"] = json!(encoded_bytes);
        receipt["workingDocumentId"] = json!(document.id);
        Some(Transfer {
            bytes,
            hash,
            next: 0,
        })
    } else {
        receipt["json"] = Value::String(String::from_utf8(bytes).map_err(issue)?);
        None
    };
    check_cancel(cancel).map_err(issue)?;
    s.projection = Some(Projection {
        key,
        document,
        encoded_bytes,
        revision: s.revision,
        transfer,
    });
    Ok(receipt)
}

// The caller already verified owner and revision under the session lock.
// A new projection of the same row must not complete an older transfer.
pub(in crate::large_document) fn read_chunk(s: &mut Session, request: Request) -> Result<Value> {
    let projection = s
        .projection
        .as_mut()
        .filter(|p| {
            p.revision == s.revision
                && Some(p.key.as_str()) == request.key.as_deref()
                && Some(p.document.id.as_str()) == request.working_document_id.as_deref()
        })
        .ok_or_else(|| issue("Stale source projection"))?;
    let offset = request.offset;
    let transfer = projection
        .transfer
        .as_mut()
        .filter(|t| t.next == offset && Some(t.hash.as_str()) == request.expected_hash.as_deref())
        .ok_or_else(|| issue("Invalid source projection transfer"))?;
    let bytes = transfer.bytes.len();
    let end = bytes.min(offset + CHUNK);
    let data = futureox_design_runtime::native_accel::base64_encode(&transfer.bytes[offset..end]);
    let receipt = json!({"owner":s.owner,"revision":s.revision,"key":projection.key,"workingDocumentId":projection.document.id,
        "offset":offset,"bytes":bytes,"hash":transfer.hash,"data":data});
    transfer.next = end;
    if end == bytes {
        projection.transfer = None;
    }
    Ok(receipt)
}

// Only the structural path calls this, followed by full index validation
// before publication. Split from the end to keep source offsets stable.
pub(super) fn splice(
    changes: &mut Changes,
    span: Span,
    bytes: Vec<u8>,
    base: u64,
    cancel: &AtomicBool,
) -> Result<()> {
    let max = MAX_FRAGMENT_BYTES as usize;
    if bytes.len() <= max {
        return changes.splice(span, bytes, base).map_err(issue);
    }
    if bytes.len() > limit() {
        return Err(issue("Splice exceeds the session allowance"));
    }
    let text = String::from_utf8(bytes).map_err(issue)?;
    let mut target = span;
    let mut end = text.len();
    while end > 0 {
        check_cancel(cancel).map_err(issue)?;
        let mut start = end.saturating_sub(max);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        changes
            .splice(target, text.as_bytes()[start..end].to_vec(), base)
            .map_err(issue)?;
        target.end = target.start;
        end = start;
    }
    Ok(())
}
