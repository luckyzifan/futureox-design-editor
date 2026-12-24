//! Stack-layout `groupBehavior` export, split out of `sketch_export.rs` to
//! stay inside that file's recorded line budget (#5843).

/// The `groupBehavior` a stacked layer carries in the exported archive.
///
/// The key's presence still marks a modern stack for readers that predate
/// `groupLayout.stackingOrder`, so every stacked layer writes one value:
/// a post-Athens Frame class (artboard, canvas frame, symbol master) writes 1,
/// an already-authored Graphic container keeps the 2 written by the node
/// branch instead of being downgraded to a plain group (#5843), and every
/// other class writes 0 so it still reopens as an ordinary group.
pub(super) fn group_behavior(class: &str, existing: Option<&serde_json::Value>) -> u8 {
    match existing.and_then(serde_json::Value::as_u64) {
        Some(2) => 2,
        _ if matches!(class, "artboard" | "canvasFrame" | "symbolMaster") => 1,
        _ => 0,
    }
}
