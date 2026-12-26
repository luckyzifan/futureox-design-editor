use super::{AppliedDocument, DocumentPatch, EditError, error, serialized_size};
use crate::scene::{Document, Node};
use serde::Deserialize;

/// Plain geometry without external resources or size/paint dependencies.
/// The damage path separately proves the layer's position in the stack.
pub(crate) fn independent_shape(node: &Node) -> bool {
    matches!(node.kind.as_str(), "rectangle" | "ellipse")
        && node.children.is_empty()
        && !node.mask
        && node.mask_type.is_none()
        && node.mask_chain.is_none()
        && node.sketch_fade.is_none()
        && node.effects.is_empty()
        && node.spatial.is_none()
        && node.repeat.is_none()
        && node.instance.is_none()
        && node.instance_origin.is_none()
        && node.component.is_none()
        && !node.component_set
        && node.component_key.is_none()
        && node.boolean_operation.is_none()
        && node.boolean_operand_operation.is_none()
        && node.connector.is_none()
        && node.vector_brush.is_none()
        && node.dynamic_stroke.is_none()
        && node.sketch_data.is_none()
        && node.layout.is_none()
        && node.sizing.is_none()
        && node.constraints.is_none()
        && node.bindings.is_empty()
        && node.variable_modes.is_empty()
        && node.style_refs.is_empty()
        && node.text_path.is_none()
        && node.board.is_none()
        && !node.graphic
        && !node.auto_corners
        && node.path_offset == 0.
        && node
            .fills
            .iter()
            .chain(node.strokes.iter().map(|s| &s.paint))
            .all(|p| {
                p.kind == "solid"
                    && p.source_node_id.is_none()
                    && p.image.is_none()
                    && p.video.is_none()
            })
}

impl DocumentPatch {
    /// Keep all cold payloads shared. The counter is derived only from the
    /// trusted installed length, original records and decoded replacement pages.
    /// Full structural validation still runs, including references on other pages.
    pub(super) fn apply_page_shape(
        &self,
        before: &Document,
        baseline_bytes: usize,
    ) -> Result<Option<AppliedDocument>, EditError> {
        if self.nodes.len() != 1 || self.fields.len() != 1 || !before.animations.is_empty() {
            return Ok(None);
        }
        let Some(raw) = self.fields.get("pages") else {
            return Ok(None);
        };
        let Some((id, next)) = self.nodes.first_key_value() else {
            return Ok(None);
        };
        let shape = match (before.nodes.get(id), next) {
            (Some(old), None) => old,
            (None, Some(new)) => new,
            _ => return Ok(None),
        };
        if shape.id != *id || !independent_shape(shape) {
            return Ok(None);
        }
        let Some(nodes) = before.nodes.structural_patch(&self.nodes) else {
            return Ok(None);
        };
        let mut document = before.clone();
        document.nodes = nodes;
        document.pages =
            Deserialize::deserialize(raw).map_err(|e| error("invalid_field", e.to_string()))?;
        if !crate::dirty_region::isolated_page_stroke(before, &document, self) {
            return Ok(None);
        }
        if let Some(row) = document.nodes.get_mut(id) {
            row.compact_storage();
        }
        document
            .validate()
            .map_err(|e| error("invalid_document", e))?;
        let count = |value: &Vec<crate::scene::Page>| {
            serialized_size(value).map_err(|e| error("serialization", e.to_string()))
        };
        let old_pages = count(&before.pages)?;
        let new_pages = count(&document.pages)?;
        let key = serialized_size(id).map_err(|e| error("serialization", e.to_string()))?;
        let value = serialized_size(shape).map_err(|e| error("serialization", e.to_string()))?;
        let comma = usize::from(before.nodes.len().min(document.nodes.len()) > 0);
        let invalid = || error("document_budget", "Invalid incremental document size");
        let entry = key
            .checked_add(1 + comma)
            .and_then(|n| n.checked_add(value))
            .ok_or_else(invalid)?;
        let bytes = baseline_bytes
            .checked_sub(old_pages)
            .and_then(|n| n.checked_add(new_pages))
            .and_then(|n| {
                if next.is_some() {
                    n.checked_add(entry)
                } else {
                    n.checked_sub(entry)
                }
            })
            .ok_or_else(invalid)?;
        crate::capacity::check_document_bytes(bytes).map_err(|e| error("document_budget", e))?;
        Ok(Some(AppliedDocument {
            document,
            serialized_bytes: bytes,
            local_nodes: Some(vec![id.clone()]),
            stable_images: true,
        }))
    }
}
