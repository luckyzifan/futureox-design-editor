//! Bounded lexical highlighting; code is plain authored text and is never executed.
pub use futureox_design_model::code_highlight::highlight;

use crate::scene::Document;
use std::collections::BTreeSet;

pub fn resolve(doc: &mut Document) -> Result<(), String> {
    resolve_inner(doc, None)
}

pub(crate) fn resolve_selected(
    doc: &mut Document,
    selected: &BTreeSet<String>,
) -> Result<(), String> {
    resolve_inner(doc, Some(selected))
}

fn resolve_inner(doc: &mut Document, selected: Option<&BTreeSet<String>>) -> Result<(), String> {
    let blocks: Vec<_> = doc
        .nodes
        .values()
        .filter(|n| selected.is_none_or(|ids| ids.contains(&n.id)))
        .filter_map(|n| {
            n.board
                .as_ref()
                .filter(|b| b.kind == "code-block")
                .and_then(|b| b.language.as_ref())
                .map(|language| (language.clone(), n.children.clone()))
        })
        .collect();
    for (language, children) in blocks {
        for id in children {
            let child = doc.nodes.get_mut(&id).ok_or("Missing code content")?;
            if child.kind == "text" {
                child.text_runs = highlight(&child.text, &language)?.into()
            }
        }
    }
    Ok(())
}
