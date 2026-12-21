use super::{MAX_REVISION, Result, invalid};

pub(super) fn validate_id(id: &str) -> Result<()> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err(invalid("Document ID must be a UUID"));
    }
    Ok(())
}
pub(super) fn validate_node_id(id: &str) -> Result<()> {
    if !crate::valid_document_node_id(id) {
        return Err(invalid(
            "Node ID must be 1–128 bounded identifier characters",
        ));
    }
    Ok(())
}
pub(super) fn validate_mutation(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(invalid(
            "mutationId must contain 1–128 ASCII letters, digits, hyphens or underscores",
        ));
    }
    Ok(())
}
pub(super) fn validate_revision(revision: i64) -> Result<()> {
    if !(1..=MAX_REVISION).contains(&revision) {
        return Err(invalid(
            "Revision must be a positive JavaScript-safe integer",
        ));
    }
    Ok(())
}
