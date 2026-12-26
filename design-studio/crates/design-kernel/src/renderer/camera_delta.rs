//! Keep unrelated roots across a single, fully resolved subtree cut (or its
//! inverse). This runs *after* layout and expansion. It grants no damage,
//! sampling, CPU-frame, index or document-validation shortcut.
use super::{Document, Node};
use crate::gpu::CameraPrepare;
use crate::render_index::Parents;
use std::collections::HashSet;

fn same_row(a: &Node, b: &Node) -> bool {
    std::ptr::eq(a, b)
        || a == b
            && a.transform
                .0
                .iter()
                .zip(b.transform.0)
                .all(|(x, y)| x.to_bits() == y.to_bits())
}

fn cut_root<'a>(wide: &'a Document, small: &Document) -> Option<&'a str> {
    let delta = wide.nodes.len().checked_sub(small.nodes.len())?;
    if !(1..=4096).contains(&delta) || wide.pages != small.pages {
        return None;
    }
    let mut cut = None;
    for (id, old) in &wide.nodes {
        let Some(next) = small.nodes.get(id) else {
            continue;
        };
        if same_row(old, next) {
            continue;
        }
        if cut.is_some()
            || old.children.len() != next.children.len() + 1
            || old.render_children() != old.children
            || next.render_children() != next.children
        {
            return None;
        }
        let i = old
            .children
            .iter()
            .zip(&next.children)
            .position(|(a, b)| a != b)
            .unwrap_or(next.children.len());
        let mut expected = old.clone();
        expected.children.remove(i);
        if !same_row(&expected, next) {
            return None;
        }
        cut = Some((id, old.children[i].as_str()));
    }
    let (parent, removed) = cut?;
    let mut remaining = vec![removed];
    let mut gone = HashSet::new();
    while let Some(id) = remaining.pop() {
        if !gone.insert(id) || small.nodes.contains_key(id) || gone.len() > delta {
            return None;
        }
        let row = wide.nodes.get(id)?;
        if row.render_children() != row.children
            || remaining.len() + row.children.len() > delta - gone.len()
        {
            return None;
        }
        remaining.extend(row.children.iter().map(String::as_str));
    }
    // Every extra row belongs to the cut. Count both directions, so an
    // unrelated insertion cannot be hidden behind a larger removal.
    if gone.len() != delta || small.nodes.keys().any(|id| !wide.nodes.contains_key(id)) {
        return None;
    }
    Some(parent)
}

pub(super) fn after_cut(
    mut cache: CameraPrepare,
    before: &Document,
    after: &Document,
    revision: u64,
) -> Option<CameraPrepare> {
    let (wide, small) = if before.nodes.len() > after.nodes.len() {
        (before, after)
    } else {
        (after, before)
    };
    let parent = cut_root(wide, small)?;
    let parents = Parents::new(wide);
    let root = parents.ancestors(parent).last().unwrap_or(parent);
    if !wide
        .pages
        .iter()
        .any(|page| page.children.iter().any(|id| id == root))
    {
        return None;
    }
    // Use the larger tree so removed programs and crop fragments are evicted
    // too. A mask can affect siblings, so discard the whole affected root.
    // A hidden render edge on the way to the cut invalidates this proof.
    for id in std::iter::once(parent).chain(parents.ancestors(parent)) {
        let row = wide.nodes.get(id)?;
        if row.render_children() != row.children {
            return None;
        }
    }
    cache.geometry_patched(
        wide,
        std::iter::empty(),
        std::iter::once(root.to_owned()),
        revision,
        &parents,
        true,
    );
    Some(cache)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::renderer::{Engine, RenderOptions};
    use serde_json::json;

    fn pair() -> (Document, Document) {
        let a: Document = serde_json::from_value(json!({
            "schemaVersion":21, "id":"d","name":"camera",
            "pages":[{"id":"p","name":"p","children":["board","other"],"background":"#ffffff"}],
            "nodes":{
                "board":{"id":"board","kind":"frame","clip":true,"width":100,"height":80,"children":["group","last"]},
                "group":{"id":"group","kind":"group","width":30,"height":30,"children":["leaf"]},
                "leaf":{"id":"leaf","kind":"rectangle","width":13,"height":22,"fills":[{"kind":"solid","color":"#F13322"}]},
                "last":{"id":"last","kind":"rectangle","width":4,"height":4,"fills":[{"kind":"solid","color":"#00ff33"}]},
                "other":{"id":"other","kind":"ellipse","width":21,"height":18,"transform":[1,0,0,1,115,10],"fills":[{"kind":"solid","color":"#aaaa00"}]}
            }
        })).unwrap();
        let mut b = a.clone();
        b.nodes.get_mut("board").unwrap().children.remove(0);
        b.nodes.remove("group");
        b.nodes.remove("leaf");
        (a, b)
    }

    #[test]
    fn nested_removal_and_restoration_match_fresh_compile() {
        let (a, b) = pair();
        assert_eq!(cut_root(&a, &b), Some("board"));
        for profile in ["analytic", "figma", "figmaSubpixel"] {
            let opts: RenderOptions=serde_json::from_value(json!({"pageId":"p","width":160,"height":100,
                "view":{"x":0,"y":0,"zoom":1},"transparent":false,"grid":false,"rasterProfile":profile})).unwrap();
            let mut engine = Engine::new();
            engine.install_document(a.clone()).unwrap();
            engine.compile_gpu(&opts).unwrap();
            for doc in [&b, &a, &b] {
                let patch = crate::editing::DocumentPatch::between(
                    engine.source_doc.as_ref().unwrap(),
                    doc,
                )
                .unwrap();
                engine.apply_document_patch_with_damage(&patch).unwrap();
                engine.resolve_layout_for_page("p").unwrap();
                let cache = engine.camera_prepare.as_ref().expect("retained camera");
                assert!(cache.prepared.contains_key("other"));
                assert!(!cache.prepared.contains_key("leaf"));
                let mut oracle = Engine::new();
                oracle.install_document(doc.clone()).unwrap();
                assert_eq!(
                    engine.compile_gpu(&opts).unwrap().into_packet().unwrap(),
                    oracle.compile_gpu(&opts).unwrap().into_packet().unwrap()
                );
            }
        }
    }

    #[test]
    fn mixed_mutation_and_incomplete_cut_are_not_refreshable() {
        let (a, mut b) = pair();
        b.nodes.get_mut("other").unwrap().transform.0[1] = -0.0;
        assert!(cut_root(&a, &b).is_none());
        let (a, mut b) = pair();
        b.nodes.insert("leaf".into(), a.nodes["leaf"].clone());
        assert!(cut_root(&a, &b).is_none());
    }
}
