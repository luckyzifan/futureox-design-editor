//! The first native scene and its component expansion must both fit the
//! *exact* JSON budget. Split only the entries of the map, never raw JSON.
//! The normal serializer owns the header, escaping, defaults and floats.
use super::{Document, ResolvedDocument, encoded_len};

pub(super) fn check(doc: &Document, limit: usize) -> Result<usize, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(bytes) = document(doc, limit) {
        return Ok(bytes);
    }
    encoded_len(doc, limit)
}

pub(super) fn resolved(doc: &ResolvedDocument<'_, '_>, limit: usize) -> Result<usize, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(bytes) = parallel(
        doc.document,
        doc.nodes.len(),
        doc.nodes.iter().map(|(key, node)| (key, node.as_ref())),
        limit,
    ) {
        return Ok(bytes);
    }
    encoded_len(doc, limit)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn document(doc: &Document, limit: usize) -> Option<usize> {
    parallel(doc, doc.nodes.len(), doc.nodes.iter(), limit)
}

#[cfg(not(target_arch = "wasm32"))]
fn parallel<'a>(
    doc: &Document,
    count: usize,
    rows: impl Iterator<Item = (&'a String, &'a super::Node)>,
    limit: usize,
) -> Option<usize> {
    // The maximal borrowed directory costs 2 MiB on 64-bit hosts. An
    // explicit-graph serializer is thread-local and cannot use helpers.
    if !(2048..=131_072).contains(&count) || !crate::scene::wire_defaults::compact() {
        return None;
    }
    let workers = crate::scanline_parallel::workers().min(4);
    if workers < 2 {
        return None;
    }
    let budget = crate::compute_budget::global().enter(workers);
    if budget.helpers() == 0 {
        return None;
    }
    let mut entries = Vec::new();
    entries.try_reserve_exact(count).ok()?;
    entries.extend(rows.take(count + 1));
    if entries.len() != count {
        return None;
    }
    count_entries(doc, &entries, budget.workers(), limit)
}

#[cfg(not(target_arch = "wasm32"))]
fn count_entries(
    doc: &Document,
    entries: &[(&String, &super::Node)],
    workers: usize,
    limit: usize,
) -> Option<usize> {
    use serde::Serialize;
    struct Block<'a>(&'a [(&'a String, &'a super::Node)]);
    impl Serialize for Block<'_> {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            serializer.collect_map(self.0.iter().copied())
        }
    }
    let header = super::header_size(doc).ok()?;
    let bound = limit.checked_sub(header)?.checked_add(2)?;
    let width = entries.len().div_ceil(workers);
    let mut sizes = vec![0; entries.len().div_ceil(width)];
    let blocks = entries.chunks(width).zip(&mut sizes).collect();
    crate::scanline_parallel::run_bands(blocks, workers > 1, |_, (block, count), _| {
        *count = crate::editing::count_json_bytes(&Block(block), bound)
            .map_err(|_| ())?
            .checked_sub(2)
            .ok_or(())?;
        Ok::<(), ()>(())
    })
    .ok()?;
    // The header already includes the empty map. Each block omits its own
    // braces. Only the separators between blocks have yet to be counted.
    // On any error re-run the bounded serial path for the original error.
    let initial = header.checked_add(sizes.len() - 1)?;
    sizes
        .into_iter()
        .try_fold(initial, usize::checked_add)
        .filter(|&size| size <= limit)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use serde_json::json;
    use std::borrow::Cow;
    use std::collections::BTreeMap;

    #[test]
    fn every_partition_preserves_wire_bytes_and_the_exact_limit() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 15, "id":"d","name":"escaped\n中文",
            "pages":[{"id":"p","name":"p","children":[],"background":"#ffffff"}],"nodes":{}
        }))
        .unwrap();
        for i in 0..2051 {
            let id = format!("a\t\"\\😄{i}");
            let node = serde_json::from_value(json!({
                "id":id,"kind":"rectangle","width":10.125,"height":5,
                "transform":[1.0,-0.0,0.0,1.0,i,1.1e-15]
            }))
            .unwrap();
            doc.pages[0].children.push(id.clone());
            doc.nodes.insert(id, node);
        }
        doc.nodes.share();
        let limit = serde_json::to_vec(&doc).unwrap().len();
        let rows = doc.nodes.iter().collect::<Vec<_>>();
        for workers in 1..=4 {
            assert_eq!(count_entries(&doc, &rows, workers, limit), Some(limit));
            assert_eq!(count_entries(&doc, &rows, workers, limit - 1), None);
        }
        assert_eq!(check(&doc, limit), Ok(limit));
        assert_eq!(check(&doc, limit - 1), encoded_len(&doc, limit - 1));
        let mut mapped = doc
            .nodes
            .iter()
            .map(|(k, v)| (k.clone(), Cow::Borrowed(v)))
            .collect::<BTreeMap<_, _>>();
        mapped.pop_first();
        mapped.last_entry().unwrap().get_mut().to_mut().width = 0.125;
        let changed = ResolvedDocument {
            document: &doc,
            nodes: &mapped,
        };
        let size = serde_json::to_vec(&changed).unwrap().len();
        assert_ne!(size, limit);
        assert_eq!(resolved(&changed, size), Ok(size));
        assert_eq!(
            resolved(&changed, size - 1),
            encoded_len(&changed, size - 1)
        );
    }
}
