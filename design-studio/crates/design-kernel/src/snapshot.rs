//! Structurally shared node snapshots.
//!
//! Snapshots share unchanged nodes through `Arc`, so cloning a store costs one
//! persistent map clone instead of a deep copy. Undo/redo journals live in the
//! editing layers (`GraphApi`, `DocumentEditor`, desktop large documents).
use crate::scene::{Document, Node};
use im::{HashMap as ImHashMap, OrdMap};
use std::sync::Arc;

/// Structurally shared node store: nodes are `Arc`d in both a persistent
/// ordered B-tree (`nodes`, preserving deterministic lexicographical `ids()`
/// and ordered linear merges) and a persistent HAMT (`by_id`, accelerating
/// point lookups `get` / `arc_ptr` from `O(log N)` string comparisons to `O(1)`
/// hashed lookup while keeping `O(1)` structural snapshot clones).
#[derive(Clone, Default)]
pub struct NodeStore {
    nodes: OrdMap<String, Arc<Node>>,
    by_id: ImHashMap<String, Arc<Node>>,
    // Clones keep this witness while they contain the same node IDs. Values
    // and sibling order may change without invalidating graph handles.
    node_ids: Arc<()>,
    // PartialEq collapses signed zero. Reuse is allowed only for projections
    // proven free of negative-zero f32/f64 values by their original JSON.
    // Arbitrary typed writes invalidate this proof; Clone/undo retain it.
    exact_float_equality_safe: bool,
}

impl NodeStore {
    pub fn new() -> Self {
        NodeStore::default()
    }

    pub fn from_document(document: &Document) -> Self {
        let mut nodes = OrdMap::new();
        let mut by_id = ImHashMap::new();
        for (id, node) in &document.nodes {
            let shared = Arc::new(node.clone());
            nodes.insert(id.clone(), Arc::clone(&shared));
            by_id.insert(id.clone(), shared);
        }
        NodeStore {
            node_ids: Arc::default(),
            nodes,
            by_id,
            exact_float_equality_safe: false,
        }
    }

    /// Adopt a freshly parsed node map without cloning each owned node.
    pub(crate) fn from_owned_json_nodes(nodes: crate::scene::DocumentNodes, json: &str) -> Self {
        let mut ordered = OrdMap::new();
        let mut by_id = ImHashMap::new();
        for (id, node) in nodes {
            let shared = Arc::new(node);
            by_id.insert(id.clone(), Arc::clone(&shared));
            ordered.insert(id, shared);
        }
        Self {
            node_ids: Arc::default(),
            nodes: ordered,
            by_id,
            exact_float_equality_safe: json_supports_exact_float_equality(json),
        }
    }

    /// Replace a same-document projection, retaining equal immutable allocations.
    /// Ordered merge visits each old/new ID once and compares each matching Node
    /// once; only changed/inserted/deleted entries update the persistent maps.
    /// Cost is O(old + new + compared payload + changes * log N), not all-pairs.
    /// The caller owns document-identity checks; no process-global interning occurs.
    pub(crate) fn replacing_nodes(&self, nodes: crate::scene::DocumentNodes, json: &str) -> Self {
        let exact_float_equality_safe = json_supports_exact_float_equality(json);
        if !self.exact_float_equality_safe {
            let mut ordered = OrdMap::new();
            let mut by_id = ImHashMap::new();
            for (id, node) in nodes {
                let shared = Arc::new(node);
                by_id.insert(id.clone(), Arc::clone(&shared));
                ordered.insert(id, shared);
            }
            return Self {
                node_ids: Arc::default(),
                nodes: ordered,
                by_id,
                exact_float_equality_safe,
            };
        }
        let mut result = self.nodes.clone();
        let mut result_by_id = self.by_id.clone();
        let mut previous = self.nodes.iter().peekable();
        for (id, node) in nodes {
            while previous
                .peek()
                .is_some_and(|(old_id, _)| old_id.as_str() < id.as_str())
            {
                let (removed, _) = previous.next().expect("peeked previous node");
                result.remove(removed);
                result_by_id.remove(removed);
            }
            let unchanged = if previous.peek().is_some_and(|(old_id, _)| *old_id == &id) {
                let (_, old_node) = previous.next().expect("peeked matching node");
                old_node.as_ref() == &node
                    && (exact_float_equality_safe || !node_contains_negative_zero(&node))
            } else {
                false
            };
            if !unchanged {
                let shared = Arc::new(node);
                result_by_id.insert(id.clone(), Arc::clone(&shared));
                result.insert(id, shared);
            }
        }
        for (removed, _) in previous {
            result.remove(removed);
            result_by_id.remove(removed);
        }
        Self {
            nodes: result,
            by_id: result_by_id,
            node_ids: Arc::default(),
            exact_float_equality_safe,
        }
    }

    #[inline]
    pub fn get(&self, id: &str) -> Option<&Node> {
        self.by_id.get(id).map(|arc| arc.as_ref())
    }

    /// Copy-on-write: mutates the stored Node in place when this handle is
    /// exclusive, cloning only when shared with another snapshot.
    pub fn update<F, T>(&mut self, id: &str, f: F) -> Option<T>
    where
        F: FnOnce(&mut Node) -> T,
    {
        // Drop the secondary map's extra strong count for `id` first so an
        // exclusively-owned snapshot keeps `Arc::strong_count == 1` in-place!
        let _ = self.by_id.remove(id)?;
        let arc = self.nodes.get_mut(id)?;
        self.exact_float_equality_safe = false;
        let out = f(Arc::make_mut(arc));
        let updated = Arc::clone(arc);
        self.by_id.insert(id.to_owned(), updated);
        Some(out)
    }

    pub fn insert(&mut self, node: Node) {
        self.exact_float_equality_safe = false;
        let id = node.id.clone();
        let shared = Arc::new(node);
        self.by_id.insert(id.clone(), Arc::clone(&shared));
        if self.nodes.insert(id, shared).is_none() {
            Arc::make_mut(&mut self.node_ids);
        }
    }

    pub fn remove(&mut self, id: &str) -> Option<Arc<Node>> {
        let _ = self.by_id.remove(id);
        let removed = self.nodes.remove(id)?;
        Arc::make_mut(&mut self.node_ids);
        Some(removed)
    }

    pub(crate) fn shares_node_ids(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.node_ids, &other.node_ids)
    }

    pub fn ids(&self) -> impl Iterator<Item = &String> {
        self.nodes.keys()
    }

    /// Allocation address of a stored node, for structural-sharing tests.
    #[inline]
    pub fn arc_ptr(&self, id: &str) -> Option<*const Node> {
        self.by_id.get(id).map(Arc::as_ptr)
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn to_document(&self, base: &Document) -> Document {
        let mut document = base.clone();
        document.nodes = self
            .nodes
            .iter()
            .map(|(id, node)| (id.clone(), (**node).clone()))
            .collect();
        document
    }
}

/// Inspect an already successfully parsed document JSON buffer, without cloning
/// strings or serializing nodes. Signed-zero numeric values (including exponent
/// underflow) conservatively disable sharing for the complete projection. Text,
/// escaped strings and base64 payloads do not act as numeric tokens.
fn json_supports_exact_float_equality(json: &str) -> bool {
    let bytes = json.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                at += 1;
                loop {
                    // Only invoke the SIMD FFI scan when the current byte is plain
                    // ASCII; terminators, escapes and non-ASCII bytes are handled
                    // inline without a zero-result FFI call per byte.
                    if bytes
                        .get(at)
                        .is_some_and(|&b| b >= 0x20 && b < 0x80 && b != b'"' && b != b'\\')
                    {
                        at += crate::native_accel::json_plain_ascii_prefix(&bytes[at..]);
                    }
                    match bytes.get(at) {
                        Some(b'\\') => {
                            if at + 2 > bytes.len() {
                                return false;
                            }
                            at += 2;
                        }
                        Some(b'"') => {
                            at += 1;
                            break;
                        }
                        Some(_) => at += 1,
                        None => return false,
                    }
                }
            }
            b'-' | b'0'..=b'9' => {
                let start = at;
                let mut has_exp = false;
                at += 1;
                while at < bytes.len() {
                    match bytes[at] {
                        b'0'..=b'9' | b'.' | b'+' | b'-' => at += 1,
                        b'e' | b'E' => {
                            has_exp = true;
                            at += 1;
                        }
                        _ => break,
                    }
                }
                if bytes[start] != b'-' {
                    continue;
                }
                let token = &bytes[start..at];
                // Fast path: `-` followed by `1..=9` without exponent has magnitude >= 1.0
                // and can never underflow to `-0.0` in f32 or f64.
                if !has_exp && matches!(token.get(1), Some(b'1'..=b'9')) {
                    continue;
                }
                // Use serde_json's own numeric conversion, including f32 fields:
                // -1e-999 can become -0 even though it does not begin with -0.
                let Ok(wide) = serde_json::from_slice::<f64>(token) else {
                    return false;
                };
                let Ok(narrow) = serde_json::from_slice::<f32>(token) else {
                    return false;
                };
                if (wide == 0.0 && wide.is_sign_negative())
                    || (narrow == 0.0 && narrow.is_sign_negative())
                {
                    return false;
                }
            }
            _ => at += 1,
        }
    }
    true
}

/// Zero-allocation serde serializer that detects whether any nested `f32`/`f64`
/// inside a `Node` is negative zero (`-0.0`). Used only when the incoming JSON
/// contains `-0.0` somewhere so all unaffected sibling nodes retain `Arc`
/// sharing without risking signed-zero collapse.
#[derive(Debug)]
struct FoundNegZero;

impl std::fmt::Display for FoundNegZero {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("neg-zero")
    }
}

impl std::error::Error for FoundNegZero {}

impl serde::ser::Error for FoundNegZero {
    fn custom<T: std::fmt::Display>(_msg: T) -> Self {
        FoundNegZero
    }
}

struct NegZeroDetector;

impl serde::Serializer for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    fn serialize_bool(self, _v: bool) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_i8(self, _v: i8) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_i16(self, _v: i16) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_i32(self, _v: i32) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_i64(self, _v: i64) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_u8(self, _v: u8) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_u16(self, _v: u16) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_u32(self, _v: u32) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_u64(self, _v: u64) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_f32(self, v: f32) -> Result<(), FoundNegZero> {
        if v == 0.0 && v.is_sign_negative() { Err(FoundNegZero) } else { Ok(()) }
    }
    fn serialize_f64(self, v: f64) -> Result<(), FoundNegZero> {
        if v == 0.0 && v.is_sign_negative() { Err(FoundNegZero) } else { Ok(()) }
    }
    fn serialize_char(self, _v: char) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_str(self, _v: &str) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_bytes(self, _v: &[u8]) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_none(self) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_some<T: ?Sized + serde::Serialize>(self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_unit_variant(self, _name: &'static str, _i: u32, _v: &'static str) -> Result<(), FoundNegZero> { Ok(()) }
    fn serialize_newtype_struct<T: ?Sized + serde::Serialize>(self, _name: &'static str, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + serde::Serialize>(self, _name: &'static str, _i: u32, _v: &'static str, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(self)
    }
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_tuple(self, _len: usize) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_tuple_struct(self, _name: &'static str, _len: usize) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_tuple_variant(self, _name: &'static str, _i: u32, _v: &'static str, _len: usize) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_map(self, _len: Option<usize>) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_struct(self, _name: &'static str, _len: usize) -> Result<Self, FoundNegZero> { Ok(self) }
    fn serialize_struct_variant(self, _name: &'static str, _i: u32, _v: &'static str, _len: usize) -> Result<Self, FoundNegZero> { Ok(self) }
}

impl serde::ser::SerializeSeq for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_element<T: ?Sized + serde::Serialize>(&mut self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeTuple for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_element<T: ?Sized + serde::Serialize>(&mut self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeTupleStruct for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_field<T: ?Sized + serde::Serialize>(&mut self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeTupleVariant for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_field<T: ?Sized + serde::Serialize>(&mut self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeMap for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_key<T: ?Sized + serde::Serialize>(&mut self, key: &T) -> Result<(), FoundNegZero> {
        key.serialize(NegZeroDetector)
    }
    fn serialize_value<T: ?Sized + serde::Serialize>(&mut self, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeStruct for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_field<T: ?Sized + serde::Serialize>(&mut self, _key: &'static str, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}
impl serde::ser::SerializeStructVariant for NegZeroDetector {
    type Ok = ();
    type Error = FoundNegZero;
    fn serialize_field<T: ?Sized + serde::Serialize>(&mut self, _key: &'static str, value: &T) -> Result<(), FoundNegZero> {
        value.serialize(NegZeroDetector)
    }
    fn end(self) -> Result<(), FoundNegZero> { Ok(()) }
}

fn node_contains_negative_zero(node: &Node) -> bool {
    serde::Serialize::serialize(node, NegZeroDetector).is_err()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facet::sample_node;

    fn document_with(node_count: usize) -> Document {
        let mut document = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 1,
            color_management: None,
            raster_profile: None,
            id: "d1".into(),
            name: "Doc".into(),
            pages: vec![crate::scene::Page {
                guides: vec![],
                variable_modes: Default::default(),
                id: "p1".into(),
                name: "Page 1".into(),
                children: (0..node_count).map(|i| format!("n{i}")).collect(),
                background: "#ffffff".into(),
            }],
            nodes: (0..node_count)
                .map(|i| {
                    let mut node = sample_node(&format!("n{i}"), "frame");
                    node.name = format!("Node {i}");
                    node
                })
                .map(|node| (node.id.clone(), node))
                .collect(),
            fonts: Default::default(),
            animations: Vec::new(),
        };
        document.nodes.insert("p1".into(), {
            let mut page = sample_node("p1", "page");
            page.children = (0..node_count).map(|i| format!("n{i}")).collect();
            page
        });
        document
    }

    #[test]
    fn exact_float_json_scan_handles_escaped_strings_nested_values_and_underflow() {
        for json in [
            r#"{"x":-0}"#,
            r#"{"x":-0.0}"#,
            r#"{"nested":{"x":[-0e4]}}"#,
            r#"{"x":-1e-999}"#,
            r#"{"x":-1e-99}"#,
        ] {
            assert!(
                !json_supports_exact_float_equality(json),
                "unsafe numeric token: {json}"
            );
        }
        for json in [
            r#"{"x":0.0,"negative":-1.0,"fraction":-0.25}"#,
            r#"{"text":"-0 -1e-999","nested":[1e-999,0]}"#,
            r#"{"text":"escaped\" -0 \\","next":-1.0}"#,
            "{\"text\":\"中文😀\\\" -0\",\"next\":-1.0}",
        ] {
            assert!(
                serde_json::from_str::<serde_json::Value>(json).is_ok(),
                "test JSON must be valid"
            );
            assert!(
                json_supports_exact_float_equality(json),
                "safe numeric projection: {json}"
            );
        }
    }

    #[test]
    fn typed_store_insert_and_update_invalidate_exact_float_reuse_proof() {
        let document = document_with(2);
        let json = serde_json::to_string(&document).unwrap();
        let initial = NodeStore::from_owned_json_nodes(document.nodes.clone(), &json);
        assert!(initial.exact_float_equality_safe);
        let cloned = initial.clone();
        assert!(cloned.exact_float_equality_safe);
        let mut updated = initial.clone();
        updated.update("n0", |node| node.opacity = -0.0).unwrap();
        assert!(!updated.exact_float_equality_safe);
        let old_sibling = updated.arc_ptr("n1").unwrap();
        let replaced = updated.replacing_nodes(document.nodes.clone(), &json);
        assert!(replaced.exact_float_equality_safe);
        assert_ne!(
            replaced.arc_ptr("n1").unwrap(),
            old_sibling,
            "unknown typed state conservatively gets a fresh projection"
        );
        let mut inserted = cloned;
        let mut node = sample_node("n0", "frame");
        node.opacity = -0.0;
        inserted.insert(node);
        assert!(!inserted.exact_float_equality_safe);
        let replaced = inserted.replacing_nodes(document.nodes.clone(), &json);
        assert_eq!(
            replaced.get("n0").unwrap().opacity.to_bits(),
            document.nodes["n0"].opacity.to_bits()
        );
        assert!(
            initial.exact_float_equality_safe,
            "writes cannot invalidate an immutable old snapshot"
        );
    }

    #[test]
    fn replacing_nodes_preserves_sibling_arc_sharing_when_one_node_contains_negative_zero() {
        let mut document = document_with(64);
        let clean_json = serde_json::to_string(&document).unwrap();
        let initial = NodeStore::from_owned_json_nodes(document.nodes.clone(), &clean_json);
        assert!(initial.exact_float_equality_safe);

        // Mutate a single node to contain -0.0 in the incoming projection.
        document.nodes.get_mut("n0").unwrap().opacity = -0.0;
        let neg_zero_json = serde_json::to_string(&document).unwrap();
        assert!(!json_supports_exact_float_equality(&neg_zero_json));

        let next = initial.replacing_nodes(document.nodes.clone(), &neg_zero_json);
        assert!(!next.exact_float_equality_safe);
        // The -0.0 node MUST NOT share the old +0.0 Arc and MUST keep -0.0 bits.
        assert_ne!(next.arc_ptr("n0").unwrap(), initial.arc_ptr("n0").unwrap());
        assert_eq!(next.get("n0").unwrap().opacity.to_bits(), (-0.0_f64).to_bits());
        // All 63 unaffected sibling nodes MUST preserve Arc pointer sharing!
        for i in 1..64 {
            let id = format!("n{i}");
            assert_eq!(
                next.arc_ptr(&id).unwrap(),
                initial.arc_ptr(&id).unwrap(),
                "unaffected sibling {id} must keep Arc sharing despite -0.0 on n0"
            );
        }
    }
}
