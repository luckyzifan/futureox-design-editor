use super::{EditScope, Error, GraphApi};
use std::{collections::HashSet, sync::Arc};

/// Remove one complete tree from a projected page or an ordinary parent.
/// The caller names the full deleted set, but the resident store determines
/// both the root and the traversal. No mutation occurs until the sets agree.
impl GraphApi {
    pub fn remove_subtree_scoped(
        &mut self,
        parent: &str,
        index: usize,
        deleted_json: &str,
        scope: EditScope,
    ) -> Result<(), Error> {
        let scope = self.authorize_write(self.scope_for_commit(Some(scope))?)?;
        let invalid = || Error::Protocol("Stale or incomplete subtree removal".into());
        if deleted_json.len() > 512 * 1024 || parent.is_empty() {
            return Err(invalid());
        }
        let ids: Vec<String> =
            serde_json::from_str(deleted_json).map_err(|e| Error::Json(e.to_string()))?;
        if ids.is_empty() || ids.len() > 4096 {
            return Err(invalid());
        }
        let mut remaining: HashSet<&str> = ids.iter().map(String::as_str).collect();
        if remaining.len() != ids.len()
            || remaining.contains(parent)
            || remaining.contains("")
            || self
                .base
                .pages
                .iter()
                .any(|p| remaining.contains(p.id.as_str()))
        {
            return Err(invalid());
        }
        let owner = self.store.get(parent).ok_or_else(invalid)?;
        // GraphApi can also be opened directly on a malformed projection.
        // Cross-check external edges once, not once per removed descendant.
        if self.store.ids().any(|key| {
            key != parent
                && !remaining.contains(key.as_str())
                && self.store.get(key).is_some_and(|row| {
                    row.children
                        .iter()
                        .any(|child| remaining.contains(child.as_str()))
                })
        }) {
            return Err(invalid());
        }
        let root = owner.children.get(index).ok_or_else(invalid)?;
        if owner.id != parent
            || !remaining.contains(root.as_str())
            || owner
                .children
                .iter()
                .enumerate()
                .any(|(i, id)| i != index && remaining.contains(id.as_str()))
        {
            return Err(invalid());
        }
        let page = self.base.pages.iter().position(|p| p.id == parent);
        if (owner.kind == "page") != page.is_some()
            || page.is_some_and(|i| self.base.pages[i].children != owner.children)
            || self.base.pages.iter().enumerate().any(|(i, p)| {
                Some(i) != page && p.children.iter().any(|id| remaining.contains(id.as_str()))
            })
        {
            return Err(invalid());
        }
        let mut pending = vec![root.as_str()];
        while let Some(id) = pending.pop() {
            if !remaining.remove(id) {
                return Err(invalid());
            }
            let node = self.store.get(id).ok_or_else(invalid)?;
            if node.id != id
                || node.kind == "page"
                || pending.len() + node.children.len() > remaining.len()
            {
                return Err(invalid());
            }
            pending.extend(node.children.iter().map(String::as_str));
        }
        if !remaining.is_empty() {
            return Err(invalid());
        }
        let mut next = self.snapshot(scope.source);
        // Match cleanupDeletedNodeMetadata exactly. Only copy the metadata
        // owner when this closure actually removes entries from either table.
        for key in ["nodeMetadata", "textSourceLayouts"] {
            let affected = next
                .base
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get(key))
                .and_then(serde_json::Value::as_object)
                .is_some_and(|rows| ids.iter().any(|id| rows.contains_key(id)));
            if affected {
                let rows = Arc::make_mut(&mut next.base)
                    .design_system
                    .as_mut()
                    .and_then(|system| system.sketch_containers.get_mut(key))
                    .and_then(serde_json::Value::as_object_mut)
                    .ok_or_else(invalid)?;
                for id in &ids {
                    rows.remove(id);
                }
            }
        }
        if let Some(i) = page {
            Arc::make_mut(&mut next.base).pages[i]
                .children
                .remove(index);
        }
        next.store
            .update(parent, |node| {
                node.children.remove(index);
            })
            .ok_or_else(invalid)?;
        for id in &ids {
            next.store.remove(id).ok_or_else(invalid)?;
        }
        next.derived = None;
        self.commit_scoped(next, scope);
        self.retire_missing_handles();
        Ok(())
    }
}
