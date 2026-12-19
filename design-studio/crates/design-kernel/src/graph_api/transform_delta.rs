//! In-process transform batch, little endian: FTD1, u32 count, u64 base
//! revision, then u16 UTF-8 length, ID and six f64s per operation.
//! Scope is supplied by the owner outside the frame. No permission bits.
use super::{EditScope, EditSource, Error, GraphApi, Op};

const MAX_BYTES: usize = 512 * 1024;
const MAX_COUNT: usize = 4096;

fn invalid() -> Error {
    Error::Protocol("Invalid transform delta".into())
}

fn take<const N: usize>(bytes: &mut &[u8]) -> Result<[u8; N], Error> {
    let (head, rest) = bytes.split_at_checked(N).ok_or_else(invalid)?;
    *bytes = rest;
    head.try_into().map_err(|_| invalid())
}

impl GraphApi {
    /// Stage a bounded projection from the exact history destination before
    /// either journal moves. Never synthesize values from a renderer hint.
    pub fn history_transforms(
        &self,
        revision: u64,
        redo: bool,
        json: &str,
    ) -> Result<Vec<f64>, Error> {
        if revision != self.revision() || json.len() > MAX_BYTES {
            return Err(invalid());
        }
        let ids: Vec<String> = serde_json::from_str(json).map_err(|_| invalid())?;
        if !(1..=MAX_COUNT).contains(&ids.len()) {
            return Err(invalid());
        }
        let target = if redo {
            self.redo.last()
        } else {
            self.undo.last()
        }
        .ok_or_else(invalid)?;
        let mut seen = std::collections::HashSet::with_capacity(ids.len());
        let mut result = Vec::with_capacity(ids.len() * 6);
        for id in &ids {
            if id.is_empty() || id.len() > 1024 || !seen.insert(id) {
                return Err(invalid());
            }
            let node = target.store.get(id).ok_or_else(invalid)?;
            result.extend_from_slice(&node.transform.0);
        }
        Ok(result)
    }

    pub fn apply_transform_delta(
        &mut self,
        mut bytes: &[u8],
        source: EditSource,
    ) -> Result<(), Error> {
        if bytes.len() > MAX_BYTES || take::<4>(&mut bytes)? != *b"FTD1" {
            return Err(invalid());
        }
        let count = u32::from_le_bytes(take(&mut bytes)?) as usize;
        if !(1..=MAX_COUNT).contains(&count) || count * 51 > bytes.len().saturating_sub(8) {
            return Err(invalid());
        }
        if u64::from_le_bytes(take(&mut bytes)?) != self.revision() {
            return Err(Error::Protocol("Stale transform delta".into()));
        }
        let mut ops = Vec::with_capacity(count);
        for _ in 0..count {
            let size = usize::from(u16::from_le_bytes(take(&mut bytes)?));
            if !(1..=1024).contains(&size) {
                return Err(invalid());
            }
            let (id, rest) = bytes.split_at_checked(size).ok_or_else(invalid)?;
            bytes = rest;
            let id = std::str::from_utf8(id).map_err(|_| invalid())?.to_owned();
            let mut matrix = [0.0; 6];
            for component in &mut matrix {
                *component = f64::from_le_bytes(take(&mut bytes)?);
                if !component.is_finite() {
                    return Err(invalid());
                }
            }
            ops.push(Op::SetTransform { id, matrix });
        }
        if !bytes.is_empty() {
            return Err(invalid());
        }
        self.apply_ops_scoped(ops, EditScope::from_source(source))
    }
}

#[cfg(test)]
mod tests {
    use super::{EditSource, GraphApi, Op};
    use crate::ops::EditScope;
    fn encode(revision: u64, ids: &[&str]) -> Vec<u8> {
        let mut bytes = b"FTD1".to_vec();
        bytes.extend((ids.len() as u32).to_le_bytes());
        bytes.extend(revision.to_le_bytes());
        for id in ids {
            bytes.extend((id.len() as u16).to_le_bytes());
            bytes.extend(id.as_bytes());
            for x in [1.0_f64, 0., 0., 1., 2.5, -3.5] {
                bytes.extend(x.to_le_bytes());
            }
        }
        bytes
    }
    #[test]
    fn projection_is_fenced_and_never_advances_either_stack() {
        let mut graph = GraphApi::new(&crate::graph_api::tests::document_json()).unwrap();
        let rev = graph.revision();
        let old = graph.store.get("f1").unwrap().transform.0;
        graph
            .apply_transform_delta(&encode(rev, &["f1"]), EditSource::User)
            .unwrap();
        let head = graph.revision();
        assert!(graph.history_transforms(rev, false, r#"["f1"]"#).is_err());
        for bad in [r#"["f1","missing"]"#, r#"["f1","f1"]"#, "[]"] {
            assert!(graph.history_transforms(head, false, bad).is_err());
        }
        assert_eq!(
            graph.history_transforms(head, false, r#"["f1"]"#).unwrap(),
            old
        );
        assert_eq!(
            (graph.revision(), graph.undo_depth(), graph.redo_depth()),
            (head, 1, 0)
        );
        graph.undo().unwrap();
        assert_eq!(
            graph
                .history_transforms(graph.revision(), true, r#"["f1"]"#)
                .unwrap(),
            [1., 0., 0., 1., 2.5, -3.5]
        );
    }

    #[test]
    fn complete_transform_batch_matches_typed_history_and_rejects_replay() {
        let input = crate::graph_api::tests::document_json();
        let mut graph = GraphApi::new(&input).unwrap();
        let mut reference = GraphApi::new(&input).unwrap();
        let before = graph.document_json();
        let frame = encode(graph.revision(), &["f1"]);
        let bad_id = encode(graph.revision(), &["f1", "missing"]);
        let mut nan = frame.clone();
        let last = nan.len() - 8;
        nan[last..].copy_from_slice(&f64::NAN.to_le_bytes());
        let mut extra = frame.clone();
        extra.push(0);
        for bad in [&bad_id[..], &frame[..frame.len() - 1], &nan, &extra] {
            assert!(graph.apply_transform_delta(bad, EditSource::Ai).is_err());
            assert_eq!(graph.document_json(), before);
            assert_eq!(graph.undo_depth(), 0);
        }
        graph.set_document_readonly(true);
        assert!(graph.apply_transform_delta(&frame, EditSource::Ai).is_err());
        graph.set_document_readonly(false);
        graph.apply_transform_delta(&frame, EditSource::Ai).unwrap();
        reference
            .apply_ops_scoped(
                vec![Op::SetTransform {
                    id: "f1".into(),
                    matrix: [1., 0., 0., 1., 2.5, -3.5],
                }],
                EditScope::from_source(EditSource::Ai),
            )
            .unwrap();
        assert_eq!(graph.document_json(), reference.document_json());
        assert!(graph.apply_transform_delta(&frame, EditSource::Ai).is_err());
        assert_eq!(graph.undo_depth(), 1);
        graph.undo().unwrap();
        assert_eq!(graph.document_json(), before);
    }
}
