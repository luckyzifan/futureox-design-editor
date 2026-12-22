//! Frame export fill omission for the flat vector PDF writer.
use crate::scene::Document;

pub(super) fn strip_omitted_frame_fills(
    doc: &Document,
    pages: &[(&str, Option<&[String]>)],
) -> Option<Document> {
    let mut ids = std::collections::BTreeSet::new();
    for (page_id, selection) in pages {
        if let Some(selected) = selection {
            for id in *selected {
                if let Some(node) = doc.nodes.get(id)
                    && node.kind == "frame"
                    && !node.fills.is_empty()
                    && crate::interop::sketch_binding(doc, node, "sketchOmitFrameFillInExport")
                        == Some("true")
                {
                    ids.insert(id.clone());
                }
            }
            continue;
        }
        let Some(page) = doc.pages.iter().find(|page| page.id == *page_id) else {
            continue;
        };
        let mut seen = std::collections::HashSet::new();
        let mut stack: Vec<&String> = page.children.iter().rev().collect();
        while let Some(id) = stack.pop() {
            if !seen.insert(id.as_str()) {
                continue;
            }
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            if node.kind == "frame" {
                if !node.fills.is_empty()
                    && crate::interop::sketch_binding(doc, node, "sketchOmitFrameFillInExport")
                        == Some("true")
                {
                    ids.insert(id.clone());
                }
                continue;
            }
            if matches!(node.kind.as_str(), "group" | "section") {
                stack.extend(node.children.iter().rev());
            }
        }
    }
    if ids.is_empty() {
        return None;
    }
    let mut stripped = doc.clone();
    for id in ids {
        if let Some(node) = stripped.nodes.get_mut(&id) {
            node.fills.clear();
        }
    }
    Some(stripped)
}

