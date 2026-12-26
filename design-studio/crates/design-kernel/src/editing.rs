use crate::math::Point;
pub fn snap_pixel(p: Point) -> Result<Point, String> {
    if !p.finite() || p.x.abs() > 1e7 || p.y.abs() > 1e7 {
        return Err("Invalid pixel snap coordinates".into());
    }
    Ok(Point::new((p.x + 0.5).floor(), (p.y + 0.5).floor()))
}

use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
mod page_shape;
pub(crate) use page_shape::independent_shape;

/// A versioned, serializable atomic edit. Graph edits include all affected
/// parent lists; validation rejects partial reparent/delete operations.
#[derive(Clone, Default, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentPatch {
    #[serde(default)]
    pub nodes: BTreeMap<String, Option<Node>>,
    #[serde(default)]
    pub fields: BTreeMap<String, serde_json::Value>,
}
/// A successful patch and the exact serialized size checked for that same
/// document. Fields stay private; consuming the result transfers the document
/// and its receipt together. It certifies no later mutation of the document.
pub(crate) struct AppliedDocument {
    document: Document,
    serialized_bytes: usize,
    local_nodes: Option<Vec<String>>,
    stable_images: bool,
}
impl AppliedDocument {
    pub(crate) fn into_install_parts(self) -> (Document, usize, Option<Vec<String>>, bool) {
        (
            self.document,
            self.serialized_bytes,
            self.local_nodes,
            self.stable_images,
        )
    }
    pub(crate) fn document(&self) -> &Document {
        &self.document
    }
    pub(crate) fn into_parts(self) -> (Document, usize) {
        (self.document, self.serialized_bytes)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditError {
    pub code: &'static str,
    pub message: String,
}
impl std::fmt::Display for EditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for EditError {}
fn error(code: &'static str, message: impl Into<String>) -> EditError {
    EditError {
        code,
        message: message.into(),
    }
}
#[cfg(test)]
std::thread_local! {
    static DOCUMENT_SIZE_COUNT_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
#[cfg(test)]
pub(crate) fn document_size_count_calls() -> usize {
    DOCUMENT_SIZE_COUNT_CALLS.with(std::cell::Cell::get)
}
pub(crate) fn serialized_document_size(document: &Document) -> Result<usize, EditError> {
    #[cfg(test)]
    DOCUMENT_SIZE_COUNT_CALLS.with(|calls| calls.set(calls.get() + 1));
    let limit = crate::capacity::document_byte_limit();
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(bytes) = crate::components::wire_budget::document(document, limit) {
        return Ok(bytes);
    }
    count_json_bytes(document, limit)
        .map_err(|e| error("document_budget", e.to_string()))
}
fn shared_payload<T>(left: &Option<std::sync::Arc<T>>, right: &Option<std::sync::Arc<T>>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(a), Some(b)) => std::sync::Arc::ptr_eq(a, b),
        _ => false,
    }
}

/// Compile-time exhaustive check that two nodes differ ONLY in `transform`.
/// Because `Node` is destructured without `..`, adding any field to `Node`
/// forces updating this predicate so byte-delta accounting can never drift.
fn only_transform_changed(old: &Node, new: &Node) -> bool {
    let Node {
        sketch_data,
        spatial,
        repeat,
        repeat_origin: _,
        projected_inset_stroke: _,
        paint_projection: _,
        vector_brush,
        dynamic_stroke,
        guides,
        text_path,
        path_offset,
        connector,
        board,
        layout_grid,
        layout_grids,
        prototype_overflow,
        fixed_to_viewport,
        sticky_scroll,
        export_settings,
        arc,
        corner_radius,
        constrain_proportions,
        target_aspect_ratio,
        graphic,
        sketch_template,
        sketch_fade,
        derived_path: _,
        motion_sample: _,
        derived_text_paint: _,
        boolean_operation,
        boolean_operand_operation,
        bindings,
        variable_modes,
        style_refs,
        sketch_layer_style_overridden,
        sketch_text_style_overridden,
        mask_type,
        mask_chain,
        id,
        kind,
        name,
        transform: _,
        width,
        height,
        children,
        visible,
        locked,
        opacity,
        blend,
        fills,
        strokes,
        stroke_weights,
        effects,
        radii,
        corner_style,
        corner_styles,
        auto_corners,
        smoothing,
        clip,
        mask,
        points,
        inner_radius,
        network,
        vector_geometry,
        text,
        font_size,
        text_style,
        text_runs,
        layout,
        sizing,
        constraints,
        component,
        component_set,
        component_set_properties,
        component_key,
        instance,
        instance_origin,
        code_layer,
        dev_status,
    } = old;
    // Nested float PartialEq equates +0 and -0 even though they serialize
    // to different lengths. Only fast-path records whose float bits we
    // explicitly compare or whose immutable payload is pointer-identical.
    // Uncommon effects, layout and overrides use the full wire counter.
    if spatial.is_some()
        || repeat.is_some()
        || vector_brush.is_some()
        || dynamic_stroke.is_some()
        || !guides.is_empty()
        || text_path.is_some()
        || connector.is_some()
        || board.is_some()
        || layout_grid.is_some()
        || !layout_grids.is_empty()
        || !export_settings.is_empty()
        || arc.is_some()
        || target_aspect_ratio.is_some()
        || sketch_fade.is_some()
        || !strokes.is_empty()
        || stroke_weights.is_some()
        || !effects.is_empty()
        || text_style.is_some()
        || !text_runs.is_empty()
        || layout.is_some()
        || sizing.is_some()
        || constraints.is_some()
        || component.is_some()
        || !component_set_properties.is_empty()
        || instance.is_some()
        || instance_origin.is_some()
        || code_layer.is_some()
        || !shared_payload(network, &new.network)
        || !shared_payload(vector_geometry, &new.vector_geometry)
        || !fills.iter().zip(&new.fills).all(|(a, b)| {
            a.transform.is_none()
                && a.adjust.is_none()
                && a.tile.is_none()
                && a.mesh.is_none()
                && a.shader.is_none()
                && a.video_settings.is_none()
                && a.angle.to_bits() == b.angle.to_bits()
                && a.opacity.to_bits() == b.opacity.to_bits()
                && a.stops
                    .iter()
                    .zip(&b.stops)
                    .all(|(l, r)| l.offset.to_bits() == r.offset.to_bits())
        })
    {
        return false;
    }
    id == &new.id
        && kind == &new.kind
        && name == &new.name
        && width.to_bits() == new.width.to_bits()
        && height.to_bits() == new.height.to_bits()
        && visible == &new.visible
        && locked == &new.locked
        && opacity.to_bits() == new.opacity.to_bits()
        && blend == &new.blend
        && clip == &new.clip
        && mask == &new.mask
        && points == &new.points
        && inner_radius.to_bits() == new.inner_radius.to_bits()
        && path_offset.to_bits() == new.path_offset.to_bits()
        && corner_radius.to_bits() == new.corner_radius.to_bits()
        && smoothing.to_bits() == new.smoothing.to_bits()
        && radii
            .iter()
            .zip(new.radii.iter())
            .all(|(a, b)| a.to_bits() == b.to_bits())
        && font_size.to_bits() == new.font_size.to_bits()
        && constrain_proportions == &new.constrain_proportions
        && graphic == &new.graphic
        && sketch_template == &new.sketch_template
        && auto_corners == &new.auto_corners
        && component_set == &new.component_set
        && sketch_layer_style_overridden == &new.sketch_layer_style_overridden
        && sketch_text_style_overridden == &new.sketch_text_style_overridden
        && children == &new.children
        && text == &new.text
        && fills == &new.fills
        && strokes == &new.strokes
        && effects == &new.effects
        && stroke_weights == &new.stroke_weights
        && corner_style == &new.corner_style
        && corner_styles == &new.corner_styles
        && text_style == &new.text_style
        && text_runs == &new.text_runs
        && layout == &new.layout
        && sizing == &new.sizing
        && constraints == &new.constraints
        && component == &new.component
        && component_set_properties == &new.component_set_properties
        && component_key == &new.component_key
        && instance == &new.instance
        && instance_origin == &new.instance_origin
        && code_layer == &new.code_layer
        && dev_status == &new.dev_status
        && sketch_data == &new.sketch_data
        && spatial == &new.spatial
        && repeat == &new.repeat
        && vector_brush == &new.vector_brush
        && dynamic_stroke == &new.dynamic_stroke
        && guides == &new.guides
        && text_path == &new.text_path
        && connector == &new.connector
        && board == &new.board
        && layout_grid == &new.layout_grid
        && layout_grids == &new.layout_grids
        && prototype_overflow == &new.prototype_overflow
        && fixed_to_viewport == &new.fixed_to_viewport
        && sticky_scroll == &new.sticky_scroll
        && export_settings == &new.export_settings
        && arc == &new.arc
        && target_aspect_ratio == &new.target_aspect_ratio
        && sketch_fade == &new.sketch_fade
        && boolean_operation == &new.boolean_operation
        && boolean_operand_operation == &new.boolean_operand_operation
        && bindings == &new.bindings
        && variable_modes == &new.variable_modes
        && style_refs == &new.style_refs
        && mask_type == &new.mask_type
        && mask_chain == &new.mask_chain
}

/// Exact serialized byte delta when only `transform` changed, avoiding full
/// `serde_json::to_writer` traversal of heavy vector/image payloads.
fn exact_transform_size_delta(old: &Node, new: &Node) -> Result<Option<isize>, serde_json::Error> {
    if !only_transform_changed(old, new) {
        return Ok(None);
    }
    let old_bytes = crate::scene::wire_defaults::transform_bytes(&old.transform)?;
    let new_bytes = crate::scene::wire_defaults::transform_bytes(&new.transform)?;
    Ok(Some(new_bytes as isize - old_bytes as isize))
}

/// Exact JSON serialized byte length of a `DocumentPatch` with empty `fields`
/// (`{"nodes":{...},"fields":{}}`), given the exact byte length of each node value.
fn exact_local_patch_bytes(entries: &[(&str, usize)]) -> Result<usize, serde_json::Error> {
    // `{"nodes":{` (10) + `},"fields":{}}` (14) = 24 fixed bytes.
    let mut total = 24usize;
    for (idx, &(id, node_bytes)) in entries.iter().enumerate() {
        if idx > 0 {
            total = total.saturating_add(1); // ','
        }
        total = total
            .saturating_add(serialized_size(&id)?)
            .saturating_add(1) // ':'
            .saturating_add(node_bytes);
    }
    Ok(total)
}

/// Exact wire size without allocating a discarded JSON byte buffer.
pub(crate) fn serialized_size(value: &impl Serialize) -> Result<usize, serde_json::Error> {
    count_json_bytes(value, usize::MAX)
}
pub(crate) fn count_json_bytes(
    value: &impl Serialize,
    limit: usize,
) -> Result<usize, serde_json::Error> {
    struct Counter<'a>(&'a mut usize, usize);
    impl std::io::Write for Counter<'_> {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            *self.0 = self.0.saturating_add(bytes.len());
            if *self.0 > self.1 {
                return Err(std::io::Error::other(
                    "DOCUMENT_RESOURCE_LIMIT: serialized document exceeds this session's resource allowance",
                ));
            }
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut bytes = 0;
    let mut counter = Counter(&mut bytes, limit);
    serde_json::to_writer(&mut counter, value)?;
    Ok(bytes)
}

#[cfg(test)]
mod byte_budget_tests {
    use super::*;
    #[test]
    fn counter_preserves_utf8_escaping_float_and_limit_accounting() {
        let value = serde_json::json!({"text":"中文\n\t\"\\😀", "values":[-0.0,1e-20,123456.75],"children":[]});
        let expected = serde_json::to_vec(&value).unwrap();
        assert_eq!(serialized_size(&value).unwrap(), expected.len());
        assert_eq!(
            count_json_bytes(&value, expected.len()).unwrap(),
            expected.len()
        );
        assert!(count_json_bytes(&value, expected.len() - 1).is_err());
    }
}
impl DocumentPatch {
    pub(crate) fn is_local_properties(&self, doc: &Document) -> bool {
        self.fields.is_empty()
            && !doc
                .animations
                .iter()
                .flat_map(|c| c.tracks.iter())
                .any(|t| self.nodes.contains_key(&t.node_id))
            && self.nodes.iter().all(|(id, n)| {
                let (Some(old), Some(n)) = (doc.nodes.get(id), n.as_ref()) else {
                    return false;
                };
                old.id == n.id
                    && old.kind == n.kind
                    && old.children == n.children
                    && old.component == n.component
                    && old.component_set == n.component_set
                    && old.component_set_properties == n.component_set_properties
                    && old.component_key == n.component_key
                    && old.instance == n.instance
                    && old.instance_origin == n.instance_origin
                    && old.bindings == n.bindings
                    && old.variable_modes == n.variable_modes
                    && old.style_refs == n.style_refs
                    && old.boolean_operation == n.boolean_operation
                    && old.boolean_operand_operation == n.boolean_operand_operation
                    && old.text == n.text
            })
    }
    pub fn between(before: &Document, after: &Document) -> Result<Self, EditError> {
        if before.id != after.id {
            return Err(error(
                "document_identity",
                "An edit cannot replace the document identity",
            ));
        }
        let nodes = before.nodes.diff_between(&after.nodes);
        let mut fields = BTreeMap::new();
        macro_rules! field {
            ($field:ident, $key:literal) => {
                if before.$field != after.$field {
                    fields.insert(
                        $key.into(),
                        serde_json::to_value(&after.$field)
                            .map_err(|e| error("serialization", e.to_string()))?,
                    );
                }
            };
        }
        field!(fd_compatibility, "fdCompatibility");
        field!(schema_version, "schemaVersion");
        field!(name, "name");
        field!(pages, "pages");
        field!(fonts, "fonts");
        field!(animations, "animations");
        field!(raster_profile, "rasterProfile");
        field!(color_management, "colorManagement");
        field!(design_system, "designSystem");
        field!(prototype, "prototype");
        field!(reviews, "reviews");
        Ok(Self { nodes, fields })
    }
    pub(crate) fn apply(&self, before: &Document) -> Result<Document, EditError> {
        self.apply_with_size(before)
            .map(|applied| applied.into_parts().0)
    }
    /// The caller owns a validated baseline and its exact serialization size.
    /// The existing local-property gate excludes graph and document changes.
    pub(crate) fn apply_local_with_size(
        &self,
        before: &Document,
        baseline_bytes: usize,
    ) -> Result<Option<AppliedDocument>, EditError> {
        if let Some(applied) = self.apply_page_shape(before, baseline_bytes)? {
            return Ok(Some(applied));
        }
        if let Some(reordered) = self.apply_local_reorder_with_size(before, baseline_bytes)? {
            return Ok(Some(reordered));
        }
        if let Some(appended) = self.apply_local_leaf_append_with_size(before, baseline_bytes)? {
            return Ok(Some(appended));
        }
        if !self.is_local_properties(before) {
            return Ok(None);
        }
        fn images(node: &Node) -> impl Iterator<Item = &std::sync::Arc<str>> {
            node.fills
                .iter()
                .chain(node.strokes.iter().map(|s| &s.paint))
                .filter_map(|p| p.image.as_ref())
        }
        let mut bytes = baseline_bytes;
        let mut stable_images = true;
        for (id, node) in &self.nodes {
            let node = node.as_ref().unwrap();
            let before_node = &before.nodes[id];
            if let Some(delta) = exact_transform_size_delta(before_node, node)
                .map_err(|e| error("serialization", e.to_string()))?
            {
                bytes = bytes
                    .checked_add_signed(delta)
                    .ok_or_else(|| error("document_budget", "Invalid incremental document size"))?;
            } else {
                let old = serialized_size(before_node)
                    .map_err(|e| error("serialization", e.to_string()))?;
                let next =
                    serialized_size(node).map_err(|e| error("serialization", e.to_string()))?;
                bytes = bytes
                    .checked_sub(old)
                    .and_then(|size| size.checked_add(next))
                    .ok_or_else(|| error("document_budget", "Invalid incremental document size"))?;
                stable_images &= images(before_node).eq(images(node));
            }
        }
        // Only an actual image change needs a pass over the old owners. Read
        // them immutably; normalizing a replacement must not detach siblings.
        let mut owners = std::collections::HashSet::new();
        if !stable_images {
            owners.extend(before.nodes.values().flat_map(images).cloned());
        }
        // Installed editable scenes share their topology and immutable node
        // slots. Only the replacements below detach from the old snapshot.
        let mut document = before.clone();
        for (id, next) in &self.nodes {
            let mut node = next.as_ref().unwrap().clone();
            node.compact_storage();
            let new_images = node
                .fills
                .iter_mut()
                .chain(node.strokes.iter_mut().map(|s| &mut s.paint))
                .filter_map(|paint| paint.image.as_mut());
            if stable_images {
                for (uri, old) in new_images.zip(images(&before.nodes[id])) {
                    *uri = old.clone();
                }
            } else {
                for uri in new_images {
                    if let Some(old) = owners.get(uri) {
                        *uri = old.clone();
                    } else {
                        owners.insert(uri.clone());
                    }
                }
            }
            document.nodes.set(id, node);
        }
        let changed = self.nodes.keys().cloned().collect();
        document
            .validate_local_property_edit(before, &changed)
            .map_err(|e| error("invalid_document", e))?;
        crate::capacity::check_document_bytes(bytes).map_err(|e| error("document_budget", e))?;
        Ok(Some(AppliedDocument {
            document,
            serialized_bytes: bytes,
            local_nodes: Some(self.nodes.keys().cloned().collect()),
            stable_images,
        }))
    }
    /// A single new childless stroke leaf appended to an existing parent.
    /// Keeps the exact serialized-size receipt by measuring only the new leaf
    /// and replaced parent, while focused admission still validates node rules,
    /// schema gates, counts and the unchanged baseline document.
    fn apply_local_leaf_append_with_size(
        &self,
        before: &Document,
        baseline_bytes: usize,
    ) -> Result<Option<AppliedDocument>, EditError> {
        if !self.fields.is_empty() || self.nodes.len() != 2 || !before.animations.is_empty() {
            return Ok(None);
        }
        let mut added: Option<(&String, &Node)> = None;
        let mut replaced: Option<(&String, &Node)> = None;
        for (id, next) in &self.nodes {
            let Some(next) = next.as_ref() else {
                return Ok(None);
            };
            if before.nodes.contains_key(id) {
                if replaced.is_some() {
                    return Ok(None);
                }
                replaced = Some((id, next));
            } else {
                if added.is_some() {
                    return Ok(None);
                }
                added = Some((id, next));
            }
        }
        let (Some((new_id, new_node)), Some((parent_id, next_parent))) = (added, replaced) else {
            return Ok(None);
        };
        if new_node.id != *new_id || !new_node.children.is_empty() {
            return Ok(None);
        }
        if !matches!(new_node.kind.as_str(), "vector" | "ellipse") || new_node.mask {
            return Ok(None);
        }
        if new_node.connector.is_some()
            || new_node.component.is_some()
            || new_node.component_set
            || new_node.component_key.is_some()
            || new_node.instance.is_some()
            || new_node.instance_origin.is_some()
            || new_node.boolean_operation.is_some()
            || new_node.boolean_operand_operation.is_some()
            || new_node.repeat.is_some()
            || new_node.spatial.is_some()
            || new_node.text_path.is_some()
            || new_node.text_style.is_some()
            || new_node.board.is_some()
            || new_node.layout.is_some()
            || new_node.sizing.is_some()
            || new_node.constraints.is_some()
            || new_node.sketch_data.is_some()
            || new_node.sketch_fade.is_some()
            || !new_node.bindings.is_empty()
            || !new_node.variable_modes.is_empty()
            || !new_node.style_refs.is_empty()
            || new_node.mask_type.is_some()
            || new_node.mask_chain.is_some()
            || !new_node.guides.is_empty()
            || !new_node.export_settings.is_empty()
            || new_node.path_offset != 0.
            || new_node.auto_corners
            || new_node.corner_style.is_some()
            || new_node.corner_styles.is_some()
            || new_node.stroke_weights.is_some()
            || new_node.sketch_layer_style_overridden
            || new_node.sketch_text_style_overridden
            || new_node.graphic
            || new_node.sketch_template
            || new_node.fixed_to_viewport.is_some()
            || new_node.sticky_scroll.is_some()
            || new_node.arc.is_some()
            || new_node.prototype_overflow.is_some()
            || new_node.layout_grid.is_some()
            || !new_node.layout_grids.is_empty()
        {
            return Ok(None);
        }
        if new_node
            .fills
            .iter()
            .chain(new_node.strokes.iter().map(|stroke| &stroke.paint))
            .any(|paint| paint.image.is_some())
        {
            return Ok(None);
        }
        let Some(old_parent) = before.nodes.get(parent_id) else {
            return Ok(None);
        };
        if before.pages.iter().any(|page| page.id == *new_id)
            || !before
                .pages
                .iter()
                .any(|page| page.children.iter().any(|child| child == parent_id))
            || !matches!(old_parent.kind.as_str(), "frame" | "section" | "group")
            || old_parent.component.is_some()
            || old_parent.component_set
            || old_parent.component_key.is_some()
            || old_parent.instance.is_some()
            || old_parent.instance_origin.is_some()
            || old_parent.boolean_operation.is_some()
            || old_parent.mask
            || old_parent.mask_type.is_some()
            || old_parent.mask_chain.is_some()
            || old_parent.repeat.is_some()
            || old_parent.spatial.is_some()
            || before.nodes.values().any(|node| {
                node.component.is_some()
                    || node.component_set
                    || node.component_key.is_some()
                    || node.instance.is_some()
                    || node.instance_origin.is_some()
            })
            || old_parent.id != *parent_id
            || next_parent.id != *parent_id
            || next_parent.children.len() != old_parent.children.len() + 1
            || next_parent.children.last() != Some(new_id)
            || !old_parent
                .children
                .iter()
                .zip(&next_parent.children)
                .all(|(old, next)| old == next)
        {
            return Ok(None);
        }
        let mut parent = old_parent.clone();
        parent.children = next_parent.children.clone();
        if &parent != next_parent {
            return Ok(None);
        }
        let mut node = new_node.clone();
        node.compact_storage();
        let old_parent_size =
            serialized_size(old_parent).map_err(|e| error("serialization", e.to_string()))?;
        let new_parent_size =
            serialized_size(&parent).map_err(|e| error("serialization", e.to_string()))?;
        let node_size =
            serialized_size(&node).map_err(|e| error("serialization", e.to_string()))?;
        let key_size = serde_json::to_string(new_id.as_str())
            .map_err(|e| error("serialization", e.to_string()))?
            .len();
        // BTreeMap adds one entry: comma + quoted key + colon + node JSON.
        let bytes = baseline_bytes
            .checked_sub(old_parent_size)
            .and_then(|size| size.checked_add(new_parent_size))
            .and_then(|size| size.checked_add(node_size))
            .and_then(|size| size.checked_add(key_size + 2))
            .ok_or_else(|| error("document_budget", "Invalid incremental document size"))?;
        crate::capacity::check_document_bytes(bytes).map_err(|e| error("document_budget", e))?;
        let mut changes = BTreeMap::new();
        changes.insert(parent_id.clone(), Some(parent));
        changes.insert(new_id.clone(), Some(node));
        let document = if let Some(nodes) = before.nodes.structural_patch(&changes) {
            let mut document = before.clone();
            document.nodes = nodes;
            document
        } else {
            let mut document = before.clone();
            for (id, node) in changes {
                document.nodes.set(id.as_str(), node.unwrap());
            }
            document
        };
        let new_node = document
            .nodes
            .get(new_id.as_str())
            .ok_or_else(|| error("invalid_document", "Missing appended node"))?;
        document
            .validate_appended_leaf_edit(before, new_id, new_node, parent_id)
            .map_err(|e| error("invalid_document", e))?;
        Ok(Some(AppliedDocument {
            document,
            serialized_bytes: bytes,
            local_nodes: Some(vec![new_id.clone()]),
            stable_images: true,
        }))
    }
    fn apply_local_reorder_with_size(
        &self,
        before: &Document,
        baseline_bytes: usize,
    ) -> Result<Option<AppliedDocument>, EditError> {
        if self.fields.len() == 1 && self.fields.contains_key("pages") && self.nodes.is_empty() {
            let pages: Vec<crate::scene::Page> =
                serde::Deserialize::deserialize(&self.fields["pages"])
                    .map_err(|e| error("invalid_field", e.to_string()))?;
            if pages.len() != before.pages.len() {
                return Ok(None);
            }
            let mut changed = false;
            for (bp, ap) in before.pages.iter().zip(&pages) {
                if bp.id != ap.id
                    || bp.name != ap.name
                    || bp.background != ap.background
                    || bp.guides != ap.guides
                {
                    return Ok(None);
                }
                if bp.children == ap.children {
                    continue;
                }
                if crate::dirty_region::displaced_child_permutation_ids(&bp.children, &ap.children)
                    .is_none()
                {
                    return Ok(None);
                }
                changed = true;
            }
            if !changed {
                return Ok(None);
            }
            let mut document = before.clone();
            document.pages = pages;
            return Ok(Some(AppliedDocument {
                document,
                serialized_bytes: baseline_bytes,
                local_nodes: None,
                stable_images: true,
            }));
        }
        if !self.fields.is_empty() || self.nodes.len() != 1 {
            return Ok(None);
        }
        let Some((id, Some(next))) = self.nodes.first_key_value() else {
            return Ok(None);
        };
        let Some(old) = before.nodes.get(id) else {
            return Ok(None);
        };
        if old.children == next.children
            || crate::dirty_region::displaced_child_permutation_ids(&old.children, &next.children)
                .is_none()
        {
            return Ok(None);
        }
        let mut probe = old.clone();
        probe.children = next.children.clone();
        if &probe != next {
            return Ok(None);
        }
        let mut document = before.clone();
        let mut node = old.clone();
        node.children = next.children.clone();
        document.nodes.set(id, node);
        Ok(Some(AppliedDocument {
            document,
            serialized_bytes: baseline_bytes,
            local_nodes: Some(vec![id.clone()]),
            stable_images: true,
        }))
    }
    pub(crate) fn apply_with_size(&self, before: &Document) -> Result<AppliedDocument, EditError> {
        let mut result = before.clone();
        for (id, node) in &self.nodes {
            if let Some(node) = node {
                result.nodes.set(id, node.clone());
            } else {
                result.nodes.remove(id);
            }
        }
        self.apply_fields_and_validate(result)
    }
    fn apply_fields_and_validate(
        &self,
        mut result: Document,
    ) -> Result<AppliedDocument, EditError> {
        for (key, value) in &self.fields {
            macro_rules! set {
                ($field:ident) => {
                    result.$field = serde::Deserialize::deserialize(value)
                        .map_err(|e| error("invalid_field", e.to_string()))?
                };
            }
            match key.as_str() {
                "fdCompatibility" => set!(fd_compatibility),
                "schemaVersion" => set!(schema_version),
                "reviews" => {
                    if value.is_null() {
                        result.reviews.clear();
                    } else {
                        set!(reviews);
                    }
                }
                "name" => set!(name),
                "pages" => set!(pages),
                "fonts" => {
                    if value.is_null() {
                        result.fonts.clear();
                    } else {
                        set!(fonts);
                    }
                }
                "animations" => {
                    if value.is_null() {
                        result.animations.clear();
                    } else {
                        set!(animations);
                    }
                }
                "rasterProfile" => set!(raster_profile),
                "colorManagement" => set!(color_management),
                "designSystem" => set!(design_system),
                "prototype" => set!(prototype),
                _ => {
                    return Err(error(
                        "invalid_field",
                        format!("Unsupported document field {key}"),
                    ));
                }
            }
        }
        result
            .validate()
            .map_err(|e| error("invalid_document", e))?;
        let serialized_bytes = serialized_document_size(&result)?;
        if self.fields.contains_key("fonts") {
            crate::font::Fonts::new()
                .with_resources(&result.fonts)
                .map_err(|e| error("invalid_font", e))?;
        }
        Ok(AppliedDocument {
            document: result,
            serialized_bytes,
            local_nodes: None,
            stable_images: false,
        })
    }
    fn empty(&self) -> bool {
        self.nodes.is_empty() && self.fields.is_empty()
    }
}
struct Entry {
    forward: DocumentPatch,
    inverse: DocumentPatch,
    bytes: usize,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditResult {
    pub revision: u64,
    pub patch: DocumentPatch,
    pub undo_depth: usize,
    pub redo_depth: usize,
}
/// Native/WASM history owns reversible patches, bounded by count AND bytes.
/// The current document remains authoritative; no past full-document snapshot
/// is retained for each undo step. A failed edit never changes it or the history.
pub struct DocumentEditor {
    document: Document,
    revision: u64,
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    transaction: Option<(Document, usize)>,
    retained_bytes: usize,
    document_bytes: usize,
    /// Per-node exact serialized byte cache for the active `document` snapshot.
    /// Avoids re-serializing multi-MB image/vector nodes during continuous
    /// transform drags; cleared whenever `document` changes outside `publish_local`.
    node_size_cache: std::collections::HashMap<String, usize>,
}
impl DocumentEditor {
    pub fn new(mut document: Document) -> Result<Self, EditError> {
        document
            .validate()
            .map_err(|e| error("invalid_document", e))?;
        let document_bytes = serialized_document_size(&document)?;
        crate::font::Fonts::new()
            .with_resources(&document.fonts)
            .map_err(|e| error("invalid_font", e))?;
        document.nodes.share();
        Ok(Self {
            document_bytes,
            document,
            revision: 0,
            undo: vec![],
            redo: vec![],
            transaction: None,
            retained_bytes: 0,
            node_size_cache: std::collections::HashMap::new(),
        })
    }
    pub fn document(&self) -> &Document {
        &self.document
    }
    pub fn revision(&self) -> u64 {
        self.revision
    }
    fn result(&self, patch: DocumentPatch) -> EditResult {
        EditResult {
            revision: self.revision,
            patch,
            undo_depth: self.undo.len(),
            redo_depth: self.redo.len(),
        }
    }
    fn check_revision(&self, revision: u64) -> Result<(), EditError> {
        if revision != self.revision {
            Err(error("stale_revision", "The document has changed"))
        } else {
            Ok(())
        }
    }
    fn apply_shared(
        base: &Document,
        base_bytes: usize,
        patch: &DocumentPatch,
    ) -> Result<(Document, usize), EditError> {
        if let Some(applied) = patch.apply_local_with_size(base, base_bytes)? {
            let (mut doc, bytes) = applied.into_parts();
            doc.nodes.share();
            return Ok((doc, bytes));
        }
        if let Some(nodes) = base.nodes.structural_patch(&patch.nodes) {
            let mut candidate = base.clone();
            candidate.nodes = nodes;
            return patch
                .apply_fields_and_validate(candidate)
                .map(AppliedDocument::into_parts);
        }
        let (mut doc, bytes) = patch.apply_with_size(base)?.into_parts();
        doc.nodes.share();
        Ok((doc, bytes))
    }
    fn inverse_for(before: &Document, forward: &DocumentPatch) -> Result<DocumentPatch, EditError> {
        let nodes = forward
            .nodes
            .keys()
            .map(|id| (id.clone(), before.nodes.get(id).cloned()))
            .collect();
        let mut fields = BTreeMap::new();
        for key in forward.fields.keys() {
            let val = match key.as_str() {
                "fdCompatibility" => serde_json::to_value(&before.fd_compatibility),
                "schemaVersion" => serde_json::to_value(&before.schema_version),
                "name" => serde_json::to_value(&before.name),
                "pages" => serde_json::to_value(&before.pages),
                "fonts" => serde_json::to_value(&before.fonts),
                "animations" => serde_json::to_value(&before.animations),
                "rasterProfile" => serde_json::to_value(&before.raster_profile),
                "colorManagement" => serde_json::to_value(&before.color_management),
                "designSystem" => serde_json::to_value(&before.design_system),
                "prototype" => serde_json::to_value(&before.prototype),
                "reviews" => serde_json::to_value(&before.reviews),
                _ => continue,
            }
            .map_err(|e| error("serialization", e.to_string()))?;
            fields.insert(key.clone(), val);
        }
        Ok(DocumentPatch { nodes, fields })
    }
    pub fn apply(&mut self, revision: u64, patch: DocumentPatch) -> Result<EditResult, EditError> {
        self.check_revision(revision)?;
        if self.transaction.is_some() {
            return Err(error(
                "active_transaction",
                "Commit or cancel the current transaction first",
            ));
        }
        if patch.is_local_properties(&self.document) {
            return self.publish_local(patch);
        }
        let (candidate, candidate_bytes) =
            Self::apply_shared(&self.document, self.document_bytes, &patch)?;
        self.publish_with_size(candidate, candidate_bytes)
    }
    fn publish_local(&mut self, mut forward: DocumentPatch) -> Result<EditResult, EditError> {
        forward
            .nodes
            .retain(|id, n| self.document.nodes.get(id) != n.as_ref());
        if forward.empty() {
            return Ok(self.result(forward));
        }
        let inverse = DocumentPatch {
            nodes: forward
                .nodes
                .keys()
                .map(|id| (id.clone(), self.document.nodes.get(id).cloned()))
                .collect(),
            fields: Default::default(),
        };
        let mut size = self.document_bytes;
        let mut forward_sizes: Vec<(&str, usize)> = Vec::with_capacity(forward.nodes.len());
        let mut inverse_sizes: Vec<(&str, usize)> = Vec::with_capacity(forward.nodes.len());
        for (id, n) in &forward.nodes {
            let old_node = &self.document.nodes[id];
            let new_node = n.as_ref().unwrap();
            let old = match self.node_size_cache.get(id).copied() {
                Some(cached) => cached,
                None => {
                    serialized_size(old_node).map_err(|e| error("serialization", e.to_string()))?
                }
            };
            let new = if let Some(delta) = exact_transform_size_delta(old_node, new_node)
                .map_err(|e| error("serialization", e.to_string()))?
            {
                old.checked_add_signed(delta)
                    .ok_or_else(|| error("document_budget", "Invalid incremental document size"))?
            } else {
                serialized_size(new_node).map_err(|e| error("serialization", e.to_string()))?
            };
            size = size
                .checked_sub(old)
                .and_then(|s| s.checked_add(new))
                .ok_or_else(|| error("document_budget", "Invalid incremental document size"))?;
            inverse_sizes.push((id.as_str(), old));
            forward_sizes.push((id.as_str(), new));
        }
        crate::capacity::check_document_bytes(size).map_err(|e| error("document_budget", e))?;
        let bytes = exact_local_patch_bytes(&forward_sizes)
            .map_err(|e| error("serialization", e.to_string()))?
            + exact_local_patch_bytes(&inverse_sizes)
                .map_err(|e| error("serialization", e.to_string()))?;
        if bytes > crate::capacity::expanded_value_limit() {
            return Err(error("history_budget", "Edit exceeds undo budget"));
        }
        let mut candidate = self.document.clone();
        for (id, n) in &forward.nodes {
            let mut next = n.clone().unwrap();
            next.compact_storage();
            candidate.nodes.set(id, next);
        }
        let changed: std::collections::BTreeSet<String> = forward.nodes.keys().cloned().collect();
        candidate
            .validate_local_property_edit(&self.document, &changed)
            .map_err(|e| error("invalid_document", e))?;
        candidate.nodes.share();
        self.document = candidate;
        for (id, new_len) in forward_sizes {
            if self.node_size_cache.len() >= 1024 && !self.node_size_cache.contains_key(id) {
                self.node_size_cache.clear();
            }
            self.node_size_cache.insert(id.to_owned(), new_len);
        }
        self.retained_bytes -= self.redo.iter().map(|e| e.bytes).sum::<usize>();
        self.redo.clear();
        while self.undo.len() >= 80
            || self.retained_bytes + bytes > crate::capacity::expanded_value_limit()
        {
            self.retained_bytes -= self.undo.remove(0).bytes;
        }
        self.undo.push(Entry {
            forward: forward.clone(),
            inverse,
            bytes,
        });
        self.retained_bytes += bytes;
        self.document_bytes = size;
        self.revision += 1;
        Ok(self.result(forward))
    }
    fn publish_with_size(
        &mut self,
        mut candidate: Document,
        candidate_bytes: usize,
    ) -> Result<EditResult, EditError> {
        let forward = DocumentPatch::between(&self.document, &candidate)?;
        if forward.empty() {
            return Ok(self.result(forward));
        }
        let inverse = Self::inverse_for(&self.document, &forward)?;
        let bytes = serialized_size(&forward).map_err(|e| error("serialization", e.to_string()))?
            + serialized_size(&inverse).map_err(|e| error("serialization", e.to_string()))?;
        let budget = crate::capacity::expanded_value_limit();
        if bytes > budget {
            return Err(error(
                "history_budget",
                "This edit exceeds this session's working-memory undo budget",
            ));
        }
        self.retained_bytes -= self.redo.iter().map(|e| e.bytes).sum::<usize>();
        self.redo.clear();
        while self.undo.len() >= 80 || self.retained_bytes + bytes > budget {
            self.retained_bytes -= self.undo.remove(0).bytes;
        }
        self.undo.push(Entry {
            forward: forward.clone(),
            inverse,
            bytes,
        });
        self.retained_bytes += bytes;
        candidate.nodes.share();
        self.node_size_cache.clear();
        self.document_bytes = candidate_bytes;
        self.document = candidate;
        self.revision += 1;
        Ok(self.result(forward))
    }
    pub fn undo(&mut self) -> Result<EditResult, EditError> {
        if self.transaction.is_some() {
            return Err(error(
                "active_transaction",
                "Cancel the preview before undo",
            ));
        }
        let Some(entry) = self.undo.last() else {
            return Ok(self.result(DocumentPatch::default()));
        };
        let (next, next_bytes) =
            Self::apply_shared(&self.document, self.document_bytes, &entry.inverse)?;
        let patch = entry.inverse.clone();
        let entry = self.undo.pop().expect("checked undo entry");
        self.redo.push(entry);
        self.node_size_cache.clear();
        self.document_bytes = next_bytes;
        self.document = next;
        self.revision += 1;
        Ok(self.result(patch))
    }
    pub fn redo(&mut self) -> Result<EditResult, EditError> {
        if self.transaction.is_some() {
            return Err(error(
                "active_transaction",
                "Cancel the preview before redo",
            ));
        }
        let Some(entry) = self.redo.last() else {
            return Ok(self.result(DocumentPatch::default()));
        };
        let (next, next_bytes) =
            Self::apply_shared(&self.document, self.document_bytes, &entry.forward)?;
        let patch = entry.forward.clone();
        let entry = self.redo.pop().expect("checked redo entry");
        self.undo.push(entry);
        self.node_size_cache.clear();
        self.document_bytes = next_bytes;
        self.document = next;
        self.revision += 1;
        Ok(self.result(patch))
    }
    pub fn begin(&mut self, revision: u64) -> Result<(), EditError> {
        self.check_revision(revision)?;
        if self.transaction.is_some() {
            return Err(error("active_transaction", "A transaction is already open"));
        }
        self.transaction = Some((self.document.clone(), self.document_bytes));
        Ok(())
    }
    pub fn preview(&mut self, patch: DocumentPatch) -> Result<EditResult, EditError> {
        let (base, base_bytes) = self
            .transaction
            .as_ref()
            .ok_or_else(|| error("no_transaction", "Begin a transaction first"))?;
        let (next, next_bytes) = Self::apply_shared(base, *base_bytes, &patch)?;
        let changes = DocumentPatch::between(&self.document, &next)?;
        self.node_size_cache.clear();
        self.document_bytes = next_bytes;
        self.document = next;
        Ok(self.result(changes))
    }
    pub fn cancel(&mut self) -> Result<EditResult, EditError> {
        let Some((base, base_bytes)) = self.transaction.take() else {
            return Ok(self.result(DocumentPatch::default()));
        };
        let patch = DocumentPatch::between(&self.document, &base)?;
        self.node_size_cache.clear();
        self.document_bytes = base_bytes;
        self.document = base;
        Ok(self.result(patch))
    }
    pub fn commit(&mut self) -> Result<EditResult, EditError> {
        let (base, base_bytes) = self
            .transaction
            .take()
            .ok_or_else(|| error("no_transaction", "Begin a transaction first"))?;
        let candidate = std::mem::replace(&mut self.document, base);
        let candidate_bytes = std::mem::replace(&mut self.document_bytes, base_bytes);
        self.publish_with_size(candidate, candidate_bytes)
    }
}

#[cfg(test)]
mod applied_document_size_tests {
    use super::*;
    use serde_json::json;

    fn source() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "size-receipt", "name": "size",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n"]}],
            "nodes": {"n": {"id": "n", "kind": "rectangle", "width": 16, "height": 20}}
        }))
        .unwrap()
    }

    fn check(before: &Document, patch: &DocumentPatch) -> Document {
        let original = serde_json::to_vec(before).unwrap();
        let (document, bytes) = patch.apply_with_size(before).unwrap().into_parts();
        assert_eq!(bytes, serde_json::to_vec(&document).unwrap().len());
        assert!(
            bytes > 0,
            "an unchanged document is not a zero-byte receipt"
        );
        assert_eq!(
            patch.apply(before).unwrap(),
            document,
            "the existing wrapper stays identical"
        );
        assert_eq!(
            serde_json::to_vec(before).unwrap(),
            original,
            "application does not mutate the base"
        );
        document
    }

    #[test]
    fn checked_receipt_covers_noop_escaping_schema_and_numeric_lengths() {
        let before = source();
        assert_eq!(check(&before, &DocumentPatch::default()), before);
        let mut next = before.clone();
        next.name = "引号\"\n反斜杠\\🦀".into();
        next.schema_version = 16;
        for x in [0.0, -0.0, -123456.875, 0.000000125, 9999999.25] {
            next.nodes.get_mut("n").unwrap().transform.0[4] = x;
            // Explicitly include the node: f64 PartialEq considers +0 and -0
            // equal, so `between` alone is not evidence that -0 was applied.
            let mut patch = DocumentPatch::between(&before, &next).unwrap();
            patch
                .nodes
                .insert("n".into(), Some(next.nodes["n"].clone()));
            let actual = check(&before, &patch);
            assert_eq!(actual.nodes["n"].transform.0[4].to_bits(), x.to_bits());
            assert_eq!(
                serde_json::to_vec(&actual).unwrap(),
                serde_json::to_vec(&next).unwrap()
            );
        }
    }

    #[test]
    fn checked_receipt_matches_actual_document_after_removal() {
        let before = source();
        let mut next = before.clone();
        next.nodes.remove("n");
        next.pages[0].children.clear();
        assert_eq!(
            check(&before, &DocumentPatch::between(&before, &next).unwrap()),
            next
        );
    }

    #[test]
    fn checked_receipt_errors_match_wrapper_and_leave_base_unchanged() {
        let before = source();
        let original = serde_json::to_vec(&before).unwrap();
        let mut invalid_node = before.nodes["n"].clone();
        invalid_node.transform.0[4] = f64::NAN;
        let patches = [
            DocumentPatch {
                nodes: [("n".into(), Some(invalid_node))].into(),
                fields: BTreeMap::new(),
            },
            DocumentPatch {
                nodes: BTreeMap::new(),
                fields: [("schemaVersion".into(), json!(0))].into(),
            },
            DocumentPatch {
                nodes: BTreeMap::new(),
                fields: [("unknownReceiptField".into(), json!(1))].into(),
            },
            DocumentPatch {
                nodes: [("n".into(), None)].into(),
                fields: BTreeMap::new(),
            },
        ];
        for patch in patches {
            let checked = patch
                .apply_with_size(&before)
                .err()
                .expect("must not issue a receipt");
            assert_eq!(checked, patch.apply(&before).unwrap_err());
            assert_eq!(serde_json::to_vec(&before).unwrap(), original);
        }
    }

    #[test]
    fn exact_counter_preserves_inclusive_byte_budget_boundary() {
        let document = source();
        let bytes = serde_json::to_vec(&document).unwrap().len();
        assert_eq!(count_json_bytes(&document, bytes).unwrap(), bytes);
        assert!(count_json_bytes(&document, bytes - 1).is_err());
    }

    #[test]
    fn wrapper_history_undo_redo_keeps_exact_document_accounting() {
        let before = source();
        let mut next = before.clone();
        next.name = "renamed \"文档\"".into();
        next.nodes.get_mut("n").unwrap().transform.0[4] = -1234.875;
        let mut editor = DocumentEditor::new(before.clone()).unwrap();
        editor
            .apply(0, DocumentPatch::between(&before, &next).unwrap())
            .unwrap();
        assert_eq!(editor.document(), &next);
        assert_eq!(
            editor.document_bytes,
            serde_json::to_vec(editor.document()).unwrap().len()
        );
        editor.undo().unwrap();
        assert_eq!(editor.document(), &before);
        assert_eq!(
            editor.document_bytes,
            serde_json::to_vec(editor.document()).unwrap().len()
        );
        editor.redo().unwrap();
        assert_eq!(editor.document(), &next);
        assert_eq!(
            editor.document_bytes,
            serde_json::to_vec(editor.document()).unwrap().len()
        );
    }

    #[test]
    fn signed_zero_in_a_nested_paint_cannot_reuse_the_transform_receipt() {
        let old: Node = serde_json::from_value(json!({
            "id":"shape","kind":"rectangle","width":4,"height":8,
            "fills":[{"kind":"solid","color":"#abcdef","angle":0.0}]
        }))
        .unwrap();
        let mut moved = old.clone();
        moved.transform.0[4] = 128.;
        let delta = exact_transform_size_delta(&old, &moved).unwrap().unwrap();
        assert_eq!(
            serialized_size(&old).unwrap().checked_add_signed(delta),
            Some(serialized_size(&moved).unwrap())
        );
        moved.fills[0].angle = -0.0;
        assert_eq!(exact_transform_size_delta(&old, &moved).unwrap(), None);
        assert_ne!(
            serialized_size(&old).unwrap().checked_add_signed(delta),
            Some(serialized_size(&moved).unwrap())
        );
    }

    #[test]
    fn transform_delta_and_local_patch_bytes_match_exact_json_wire_size() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 38,
            "id": "transform-delta-test",
            "name": "Transform Delta",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n1", "n\"2\\中文"]}],
            "nodes": {
                "n1": {
                    "id": "n1",
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 80.0,
                    "fills": [{"kind": "solid", "color": "#224466"}]
                },
                "n\"2\\中文": {
                    "id": "n\"2\\中文",
                    "kind": "rectangle",
                    "width": 64.0,
                    "height": 64.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 12.5, -3.25],
                    "fills": [{"kind": "solid", "color": "#cc3300"}]
                }
            }
        }))
        .unwrap();
        let mut editor = DocumentEditor::new(doc).unwrap();
        let steps = [
            (
                [1.0, 0.0, 0.0, 1.0, 100.25, -40.5],
                [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            ),
            (
                [
                    0.70710678,
                    0.70710678,
                    -0.70710678,
                    0.70710678,
                    12345.125,
                    -0.0,
                ],
                [1.0, 0.0, 0.0, 1.0, 50.0, 75.0],
            ),
            (
                [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                [1.0, 0.0, 0.0, 1.0, 12.5, -3.25],
            ),
        ];
        for (idx, (t1, t2)) in steps.into_iter().enumerate() {
            let mut n1 = editor.document().nodes["n1"].clone();
            n1.transform.0 = t1;
            let mut n2 = editor.document().nodes["n\"2\\中文"].clone();
            n2.transform.0 = t2;
            let patch = DocumentPatch {
                nodes: BTreeMap::from([
                    ("n1".to_owned(), Some(n1)),
                    ("n\"2\\中文".to_owned(), Some(n2)),
                ]),
                fields: BTreeMap::new(),
            };
            let res = editor.apply(idx as u64, patch).unwrap();
            assert_eq!(
                editor.document_bytes,
                serde_json::to_vec(editor.document()).unwrap().len(),
                "step {idx}: incremental document byte accounting must be exact"
            );
            let entry = editor.undo.last().unwrap();
            let exact_entry_bytes = serde_json::to_vec(&entry.forward).unwrap().len()
                + serde_json::to_vec(&entry.inverse).unwrap().len();
            assert_eq!(
                entry.bytes, exact_entry_bytes,
                "step {idx}: analytical local patch byte accounting must match exact JSON"
            );
            assert_eq!(res.revision, idx as u64 + 1);
        }
        // Non-transform property edit + undo/redo must keep exact cache coherence.
        let mut n1 = editor.document().nodes["n1"].clone();
        n1.opacity = 0.5;
        editor
            .apply(
                editor.revision(),
                DocumentPatch {
                    nodes: BTreeMap::from([("n1".to_owned(), Some(n1))]),
                    fields: BTreeMap::new(),
                },
            )
            .unwrap();
        assert_eq!(
            editor.document_bytes,
            serde_json::to_vec(editor.document()).unwrap().len()
        );
        editor.undo().unwrap();
        assert!(editor.node_size_cache.is_empty());
        assert_eq!(
            editor.document_bytes,
            serde_json::to_vec(editor.document()).unwrap().len()
        );
    }
}

#[cfg(test)]
mod receipt_failure_boundary_tests {
    use super::*;
    use serde_json::json;

    fn source() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "receipt-failures", "name": "before",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n"]}],
            "nodes": {"n": {"id": "n", "kind": "rectangle", "width": 16, "height": 20}}
        }))
        .unwrap()
    }

    #[test]
    fn invalid_font_never_issues_a_receipt_and_keeps_error_order() {
        let before = source();
        let serialized = serde_json::to_vec(&before).unwrap();
        let patch = DocumentPatch {
            nodes: Default::default(),
            fields: [(
                "fonts".into(),
                json!({"bad": {"family": "Broken", "data": "!"}}),
            )]
            .into(),
        };
        let error = patch.apply_with_size(&before).err().unwrap();
        assert_eq!(error.code, "invalid_font");
        assert_eq!(error, patch.apply(&before).unwrap_err());
        assert_eq!(serde_json::to_vec(&before).unwrap(), serialized);
        let mut invalid = patch;
        invalid.fields.insert("schemaVersion".into(), json!(0));
        assert_eq!(
            invalid.apply_with_size(&before).err().unwrap().code,
            "invalid_document"
        );
    }

    // This test changes the pinned process capacity. Run ALONE in a fresh
    // process with the exact filter documented in TEST-PLAN.md, never in the
    // ordinary parallel suite or alongside another ignored capacity test.
    #[test]
    #[ignore = "isolated process only: pins exact document capacity"]
    fn full_apply_receipt_preserves_exact_budget_boundary() {
        let mut before = source();
        // Leave room for the independent 4 KiB node allowance when pinning
        // the JSON limit. Page metadata is identical on both sides of the edit.
        before.pages[0].name = "页".repeat(180);
        let mut at_limit = before.clone();
        at_limit.name = "x".repeat(100);
        let exact = serde_json::to_vec(&at_limit).unwrap().len();
        crate::capacity::configure(exact as u64 * crate::capacity::REPRESENTATION_RESERVE).unwrap();
        assert_eq!(crate::capacity::document_byte_limit(), exact);
        crate::capacity::check_document_counts(before.nodes.len(), before.pages.len()).unwrap();
        let patch = DocumentPatch::between(&before, &at_limit).unwrap();
        let (actual, bytes) = patch.apply_with_size(&before).unwrap().into_parts();
        assert_eq!(bytes, exact);
        assert_eq!(actual, at_limit);
        let mut over = at_limit.clone();
        over.name.push('x');
        assert_eq!(serde_json::to_vec(&over).unwrap().len(), exact + 1);
        let rejected = DocumentPatch::between(&before, &over).unwrap();
        let error = rejected.apply_with_size(&before).err().unwrap();
        assert_eq!(error.code, "document_budget");
        assert_eq!(error, rejected.apply(&before).unwrap_err());
        assert_eq!(before.name, "before");
        let mut both = rejected;
        both.fields.insert(
            "fonts".into(),
            json!({"bad": {"family": "Broken", "data": "!"}}),
        );
        assert_eq!(
            both.apply_with_size(&before).err().unwrap().code,
            "document_budget",
            "the original byte-budget-before-font failure ordering is retained"
        );
    }
}

#[cfg(test)]
mod local_leaf_append_tests {
    use super::*;
    use serde_json::json;

    fn source() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 2, "id": "append-doc", "name": "append",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["board"]}],
            "nodes": {
                "board": {"id": "board", "kind": "frame", "width": 760., "height": 560.,
                    "clip": true, "transform": [1., 0., 0., 1., 820., 0.],
                    "fills": [{"kind": "solid", "color": "#ffffff"}], "children": []}
            }
        }))
        .unwrap()
    }

    fn stroke(id: &str) -> Node {
        serde_json::from_value(json!({
            "id": id, "kind": "vector", "width": 120., "height": 60.,
            "transform": [1., 0., 0., 1., 40., 50.],
            "network": {"vertices": [{"id": "s", "x": 0., "y": 0.}, {"id": "e", "x": 120., "y": 60.}],
                "edges": [{"id": "edge", "from": "s", "to": "e"}]},
            "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 4.,
                "cap": "round", "align": "center", "join": "round"}],
            "fills": []
        })).unwrap()
    }

    fn append_patch(before: &Document, id: &str, node: Node) -> (Document, DocumentPatch) {
        let mut after = before.clone();
        after.nodes.insert(id.into(), node);
        after
            .nodes
            .get_mut("board")
            .unwrap()
            .children
            .push(id.into());
        let patch = DocumentPatch::between(before, &after).unwrap();
        (after, patch)
    }

    #[test]
    fn local_leaf_append_matches_full_apply_and_exact_size_receipt() {
        for id in ["ink", "ink\"quoted\\slash"] {
            let before = source();
            let mut shared = before.clone();
            shared.nodes.share();
            let (after, patch) = append_patch(&before, id, stroke(id));
            let baseline = serialized_document_size(&before).unwrap();
            let local = patch
                .apply_local_with_size(&shared, baseline)
                .unwrap()
                .expect("local leaf append");
            let (local_doc, bytes) = local.into_parts();
            let (full_doc, full_bytes) = patch.apply_with_size(&before).unwrap().into_parts();
            assert_eq!(local_doc, after);
            assert_eq!(full_doc, after);
            assert_eq!(bytes, full_bytes);
            assert_eq!(bytes, serialized_document_size(&local_doc).unwrap());
            local_doc.validate().unwrap();
        }
    }

    #[test]
    fn local_leaf_append_rejects_or_falls_back_for_malformed_insertions() {
        let before = source();
        let mut shared = before.clone();
        shared.nodes.share();
        let baseline = serialized_document_size(&before).unwrap();
        let canonical = serde_json::to_vec(&before).unwrap();

        // Invalid opacity: local validation must reject before publication.
        let mut bad_opacity = stroke("ink");
        bad_opacity.opacity = 2.;
        let (_, patch) = append_patch(&before, "ink", bad_opacity);
        let local = patch.apply_local_with_size(&shared, baseline);
        assert_eq!(local.err().unwrap().code, "invalid_document");
        assert_eq!(
            patch.apply_with_size(&before).err().unwrap().code,
            "invalid_document"
        );

        // Invalid network reference: node validation must reject it.
        let mut bad_network = stroke("ink");
        std::sync::Arc::make_mut(bad_network.network.as_mut().unwrap()).edges[0].to =
            "missing".into();
        let (_, patch) = append_patch(&before, "ink", bad_network);
        assert_eq!(
            patch
                .apply_local_with_size(&shared, baseline)
                .err()
                .unwrap()
                .code,
            "invalid_document"
        );
        assert_eq!(
            patch.apply_with_size(&before).err().unwrap().code,
            "invalid_document"
        );

        // Node id colliding with a page id declines the local path and keeps
        // the existing full-apply behaviour.
        let (_, patch) = append_patch(&before, "p", stroke("p"));
        assert!(
            patch
                .apply_local_with_size(&shared, baseline)
                .unwrap()
                .is_none()
        );
        assert!(patch.apply_with_size(&before).is_ok());

        // A malformed parent child append falls back to the full path.
        let mut changed = stroke("ink");
        changed.children.push("x".into());
        let (_, patch) = append_patch(&before, "ink", changed);
        assert!(
            patch
                .apply_local_with_size(&shared, baseline)
                .unwrap()
                .is_none()
        );
        assert!(patch.apply_with_size(&before).is_err());

        assert_eq!(serde_json::to_vec(&before).unwrap(), canonical);
    }
}
