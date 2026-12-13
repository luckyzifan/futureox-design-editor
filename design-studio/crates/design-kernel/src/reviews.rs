//! Local review pins are document metadata, never painted into exported artwork.
pub use futureox_design_model::reviews::{
    AnnotationCategory, Message, Review, ReviewCategory, valid_category, valid_review_category,
    validate_categories,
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
            || review
                .category
                .as_ref()
                .is_some_and(|c| !valid_review_category(c))
            || review.properties.len() > 64
            || review
                .properties
                .iter()
                .any(|p| p.trim().is_empty() || p.len() > 128)
            || review.pinned_properties.len() > 16
            || review
                .pinned_properties
                .iter()
                .any(|p| p.is_empty() || p.len() > 64 || p.chars().any(char::is_control))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Point;

    #[test]
    fn annotation_category_and_pinned_properties_validate_2115() {
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 39,
            "id": "d",
            "name": "P",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["r1"]}],
            "nodes": {"r1": {"id": "r1", "kind": "rectangle", "width": 100., "height": 40.}}
        }))
        .unwrap();
        doc.reviews.push(Review {
            id: "rev-1".into(),
            page_id: doc.pages[0].id.clone(),
            position: Point { x: 10., y: 20. },
            node_id: Some("r1".into()),
            kind: "annotation".into(),
            category: Some(ReviewCategory::Id("development".into())),
            properties: vec![],
            pinned_properties: vec!["width".into(), "cornerRadius".into()],
            resolved: false,
            messages: vec![Message {
                id: "m1".into(),
                author: "Tester".into(),
                text: "Check border radius".into(),
                created_at: 1,
            }],
        });
        assert!(validate(&doc).is_ok());

        doc.reviews[0].category = Some(ReviewCategory::Id("invalid-cat".into()));
        assert!(validate(&doc).is_err());
    }
}
