//! Raw graph JSON and Sketch field comparisons distinguish an absent field
//! from a default value. Keep those projections explicit without materializing
//! a second copy of the document. The scope is synchronous and thread-local.
use super::{Node, Transform};
use std::cell::Cell;

thread_local! {
    static EXPLICIT: Cell<bool> = const { Cell::new(false) };
}

fn explicit<T>(serialize: impl FnOnce() -> T) -> T {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            EXPLICIT.set(self.0);
        }
    }
    let _restore = Restore(EXPLICIT.replace(true));
    serialize()
}

/// A compiled paint is consumed directly by GPU backends, without the
/// authored-document hydration step. Keep its required fields on both
/// the binary frame and JSON paths, including replay and filter paints.
pub(crate) fn gpu_paint<S: serde::Serializer>(
    paint: &super::Paint,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    explicit(|| serde::Serialize::serialize(paint, serializer))
}

pub(super) fn paint_blend(mode: &str) -> bool {
    compact() && super::is_normal_blend(mode)
}

pub(crate) fn graph_json(doc: &super::Document) -> serde_json::Result<String> {
    explicit(|| serde_json::to_string(doc))
}

pub(crate) fn materialized(node: &Node) -> serde_json::Result<serde_json::Value> {
    explicit(|| serde_json::to_value(node))
}

pub(super) fn identity(t: &Transform) -> bool {
    !EXPLICIT.get()
        && t.0
            .iter()
            .zip(Transform::default().0)
            .all(|(x, y)| x.to_bits() == y.to_bits())
}

pub(super) fn visible(value: &bool) -> bool {
    *value && !EXPLICIT.get()
}

pub(super) fn opaque(value: &f64) -> bool {
    *value == 1. && !EXPLICIT.get()
}

pub(super) fn empty<T>(values: &[T]) -> bool {
    values.is_empty() && compact()
}

pub(super) fn empty_text(text: &str) -> bool {
    text.is_empty() && compact()
}

pub(super) fn compact() -> bool {
    !EXPLICIT.get()
}

/// A node always has id and kind. A present transform therefore costs its
/// leading comma, key, colon, and exact JSON array. An omitted one costs zero.
pub(crate) fn transform_bytes(t: &Transform) -> serde_json::Result<usize> {
    if identity(t) {
        return Ok(0);
    }
    Ok(r#","transform":"#.len() + crate::editing::serialized_size(t)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_serialization_is_nested_and_restores_compaction_on_unwind() {
        let unwind = std::panic::catch_unwind(|| {
            explicit(|| {
                explicit(|| assert!(!compact()));
                assert!(!compact());
                panic!("interrupted projection");
            })
        });
        assert!(unwind.is_err());
        assert!(compact());
    }

    #[test]
    fn compact_pose_delta_counts_identity_and_signed_zero_exactly() {
        let mut n: Node =
            serde_json::from_str(r#"{"id":"a","kind":"frame","width":10,"height":20}"#).unwrap();
        let base = crate::editing::serialized_size(&n).unwrap();
        assert!(materialized(&n).unwrap().get("transform").is_some());
        assert_eq!(transform_bytes(&n.transform).unwrap(), 0);
        for x in [-0., 0., 1., 0.125, -500.] {
            n.transform.0[4] = x;
            assert_eq!(
                crate::editing::serialized_size(&n).unwrap(),
                base + transform_bytes(&n.transform).unwrap()
            );
        }
    }
}
