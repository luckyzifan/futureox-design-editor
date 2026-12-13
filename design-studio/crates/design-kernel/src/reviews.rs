//! Local review pins are document metadata, never painted into exported artwork.
pub use futureox_design_model::reviews::{
    AnnotationCategory, Message, Review, valid_category, validate_categories,
};

use crate::scene::Document;

pub fn validate(doc: &Document) -> Result<(), String> {
    if doc.reviews.is_empty() {
        return Ok(());
    }
    if doc.schema_version < 10 || doc.reviews.len() > 2000 {
        return Err("Local reviews require schema 10; maximum 2000 threads".into());
    }
    let mut ids = std::collections::HashSet::new();
    for review in &doc.reviews {
        if review.id.is_empty()
            || review.id.len() > 128
            || !ids.insert(review.id.as_str())
            || !review.position.finite()
            || review.position.x.abs() > 1e7
            || review.position.y.abs() > 1e7
            || !doc.pages.iter().any(|p| p.id == review.page_id)
            || review
                .node_id
                .as_ref()
                .is_some_and(|id| !doc.nodes.contains_key(id))
            || !matches!(review.kind.as_str(), "comment" | "annotation")
            || review.messages.is_empty()
            || review.messages.len() > 1000
            || review.category.as_ref().is_some_and(|c| !valid_category(c))
            || review.properties.len() > 64
            || review
                .properties
                .iter()
                .any(|p| p.trim().is_empty() || p.len() > 128)
        {
            return Err("Invalid local review".into());
        }
        for m in &review.messages {
            if m.id.is_empty()
                || m.id.len() > 128
                || !ids.insert(m.id.as_str())
                || m.author.is_empty()
                || m.author.encode_utf16().count() > 200
                || m.text.trim().is_empty()
                || m.text.encode_utf16().count() > 10000
            {
                return Err("Invalid local review message".into());
            }
        }
    }
    Ok(())
}
