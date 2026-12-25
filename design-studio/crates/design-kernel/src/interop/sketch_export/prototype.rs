pub(super) fn normalize_export_action_duration(action: &mut crate::prototype::Action) {
    let animated = match action.transition_style.as_deref() {
        Some("none") => false,
        Some(_) => matches!(
            action.kind.as_str(),
            "navigate" | "back" | "overlay" | "swap-overlay"
        ),
        None => match action.kind.as_str() {
            "navigate" => action.transition_should_smart_animate != Some(false),
            "overlay" => true,
            "back" => {
                action.transition_should_smart_animate == Some(true)
                    || (action.transition_should_smart_animate != Some(false)
                        && (action.duration_ms > 0 || action.easing_curve.is_some()))
            }
            _ => false,
        },
    };
    if animated && action.duration_ms == 0 {
        action.duration_ms = 300;
    }
    if let Some(children) = action.then_actions.as_mut() {
        for child in children {
            normalize_export_action_duration(child);
        }
    }
    if let Some(children) = action.else_actions.as_mut() {
        for child in children {
            normalize_export_action_duration(child);
        }
    }
}
