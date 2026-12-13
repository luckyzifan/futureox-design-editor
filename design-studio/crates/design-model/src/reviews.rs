//! Local review pins are document metadata, never painted into exported artwork.
use futureox_design_geometry::Point;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Message {
    pub id: String,
    pub author: String,
    pub text: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationCategory {
    pub id: String,
    pub label: String,
    pub color: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub id: String,
    pub page_id: String,
    pub position: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    pub kind: String,
    pub resolved: bool,
    pub messages: Vec<Message>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<AnnotationCategory>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub properties: Vec<String>,
}

pub fn valid_category(cat: &AnnotationCategory) -> bool {
    !cat.id.is_empty()
        && cat.id.len() <= 128
        && !cat.label.trim().is_empty()
        && cat.label.encode_utf16().count() <= 200
        && !cat.color.trim().is_empty()
        && cat.color.len() <= 64
}

pub fn validate_categories(categories: &[AnnotationCategory]) -> Result<(), String> {
    if categories.len() > 200 {
        return Err("Too many annotation categories".into());
    }
    let mut ids = std::collections::HashSet::new();
    for cat in categories {
        if !valid_category(cat) || !ids.insert(cat.id.as_str()) {
            return Err("Invalid annotation category".into());
        }
    }
    Ok(())
}
