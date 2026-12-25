//! Shared prototype wire helpers split from export.rs to keep that file bounded.

use crate::prototype::Interaction;

/// Import synthesizes maintained Hover/Press end actions. Re-export must accept
/// those exact defaults without rejecting the whole document.
pub(super) fn synthesized_end_actions(inter: &Interaction) -> bool {
    let Some(end) = inter.end_actions.as_ref().filter(|end| !end.is_empty()) else {
        return true;
    };
    if !matches!(inter.trigger.as_str(), "while-hovering" | "while-pressing") || end.len() != 1 {
        return false;
    }
    let kind = end[0].kind.as_str();
    if inter.actions.iter().any(|action| action.kind == "overlay") {
        kind == "close-overlay"
    } else if inter.actions.iter().any(|action| action.kind == "navigate") {
        kind == "back"
    } else if inter
        .actions
        .iter()
        .any(|action| action.kind == "change-to")
    {
        kind == "change-to"
    } else {
        false
    }
}

/// Figma stores the media-hit timestamp in seconds on the trigger event.
pub(super) fn media_hit_time(inter: &Interaction) -> Option<f64> {
    (inter.trigger == "on-media-hit").then(|| inter.delay_ms as f64 / 1000.0)
}
