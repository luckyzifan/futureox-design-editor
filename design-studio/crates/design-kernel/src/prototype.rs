//! Persisted interaction contracts; runtime navigation is local to the preview.
use crate::scene::Document;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Overflow {
    None,
    Horizontal,
    Vertical,
    Both,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Prototype {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_node: Option<String>,
    pub interactions: BTreeMap<String, Vec<Interaction>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flows: Option<Vec<Flow>>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Flow {
    pub id: String,
    pub name: String,
    pub start_node: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}
impl Prototype {
    pub fn default_start(&self) -> Option<&str> {
        self.start_node.as_deref().or_else(|| {
            self.flows
                .as_ref()?
                .first()
                .map(|flow| flow.start_node.as_str())
        })
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Interaction {
    pub trigger: String,
    pub actions: Vec<Action>,
    pub delay_ms: u32,
    pub condition: Option<Condition>,
    /// KeyboardEvent.key, or `Gamepad:<button>` for a gamepad button.
    /// Present only when `trigger` is `key`.
    pub key: Option<String>,
    /// Actions that run when a maintained hover or press ends. Independent of
    /// the one-shot `leave` and `mouse-up` triggers.
    pub end_actions: Option<Vec<Action>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InteractionWire {
    trigger: String,
    actions: Vec<Action>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    delay_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    media_hit_time_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    condition: Option<Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    end_actions: Option<Vec<Action>>,
}

impl Serialize for Interaction {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let is_media_hit = self.trigger == "on-media-hit";
        let wire = InteractionWire {
            trigger: self.trigger.clone(),
            actions: self.actions.clone(),
            delay_ms: (!is_media_hit && self.delay_ms != 0).then_some(f64::from(self.delay_ms)),
            media_hit_time_ms: is_media_hit.then_some(self.delay_ms),
            condition: self.condition.clone(),
            key: self.key.clone(),
            end_actions: self.end_actions.clone(),
        };
        wire.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Interaction {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = InteractionWire::deserialize(deserializer)?;
        if wire.delay_ms.is_some() && wire.media_hit_time_ms.is_some() {
            return Err(serde::de::Error::custom(
                "Interaction cannot specify both delayMs and mediaHitTimeMs",
            ));
        }
        if wire.media_hit_time_ms.is_some() && wire.trigger != "on-media-hit" {
            return Err(serde::de::Error::custom(
                "mediaHitTimeMs requires on-media-hit trigger",
            ));
        }
        let parsed_delay = match wire.delay_ms {
            None => None,
            Some(ms) => {
                if !ms.is_finite() || ms < 0.0 {
                    return Err(serde::de::Error::custom("Invalid prototype delayMs"));
                }
                let rounded = ms.round();
                Some(if rounded > f64::from(u32::MAX) {
                    u32::MAX
                } else {
                    rounded as u32
                })
            }
        };
        let delay_ms = if wire.trigger == "on-media-hit" {
            wire.media_hit_time_ms.or(parsed_delay).unwrap_or(0)
        } else {
            parsed_delay.unwrap_or(0)
        };
        Ok(Interaction {
            trigger: wire.trigger,
            actions: wire.actions,
            delay_ms,
            condition: wire.condition,
            key: wire.key,
            end_actions: wire.end_actions,
        })
    }
}

/// Canonical typed trigger variants matching `Interaction.trigger`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PrototypeTrigger {
    Click,
    Hover,
    Leave,
    AfterDelay,
    Drag,
    Key,
    MouseDown,
    MouseUp,
    TouchDown,
    TouchUp,
    WhileHovering,
    WhilePressing,
    OnMediaHit,
    OnMediaEnd,
}

impl PrototypeTrigger {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::Hover => "hover",
            Self::Leave => "leave",
            Self::AfterDelay => "after-delay",
            Self::Drag => "drag",
            Self::Key => "key",
            Self::MouseDown => "mouse-down",
            Self::MouseUp => "mouse-up",
            Self::TouchDown => "touch-down",
            Self::TouchUp => "touch-up",
            Self::WhileHovering => "while-hovering",
            Self::WhilePressing => "while-pressing",
            Self::OnMediaHit => "on-media-hit",
            Self::OnMediaEnd => "on-media-end",
        }
    }

    pub fn parse(trigger: &str) -> Option<Self> {
        Some(match trigger {
            "click" => Self::Click,
            "hover" => Self::Hover,
            "leave" => Self::Leave,
            "after-delay" => Self::AfterDelay,
            "drag" => Self::Drag,
            "key" => Self::Key,
            "mouse-down" => Self::MouseDown,
            "mouse-up" => Self::MouseUp,
            "touch-down" => Self::TouchDown,
            "touch-up" => Self::TouchUp,
            "while-hovering" => Self::WhileHovering,
            "while-pressing" => Self::WhilePressing,
            "on-media-hit" => Self::OnMediaHit,
            "on-media-end" => Self::OnMediaEnd,
            _ => return None,
        })
    }
}

pub fn extended_trigger(trigger: &str) -> bool {
    matches!(
        trigger,
        "drag"
            | "key"
            | "mouse-down"
            | "mouse-up"
            | "touch-down"
            | "touch-up"
            | "while-hovering"
            | "while-pressing"
            | "on-media-hit"
            | "on-media-end"
    )
}
fn valid_trigger(trigger: &str) -> bool {
    matches!(trigger, "click" | "hover" | "leave" | "after-delay") || extended_trigger(trigger)
}
pub fn valid_prototype_key(key: &str) -> bool {
    matches!(
        key,
        "Enter"
            | "Space"
            | "Escape"
            | "Tab"
            | "Backspace"
            | "ArrowLeft"
            | "ArrowRight"
            | "ArrowUp"
            | "ArrowDown"
    ) || (key.len() == 1
        && key
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_uppercase() || c.is_ascii_digit()))
        || key.strip_prefix("Gamepad:").is_some_and(|suffix| {
            suffix
                .parse::<u8>()
                .ok()
                .is_some_and(|button| button <= 16 && suffix == button.to_string())
        })
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScrollOffset {
    pub x: f64,
    pub y: f64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ScrollAlign {
    Start,
    Center,
    End,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpringParams {
    pub mass: f64,
    pub stiffness: f64,
    pub damping: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_velocity: Option<f64>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Action {
    /// Explicit directional transition; absent retains existing smart animation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_style: Option<String>,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expression: Option<crate::prototype_logic::Expr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub then_actions: Option<Vec<Action>>,
    /// Chained `else if` branches for `kind == "if"` conditionals.
    #[serde(default, rename = "elseIf", skip_serializing_if = "Vec::is_empty")]
    pub else_if_branches: Vec<crate::prototype_logic::ConditionalBranch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub else_actions: Option<Vec<Action>>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(default)]
    pub duration_ms: u32,
    /// Transition easing shared with the animation module's curve set:
    /// "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub easing_curve: Option<String>,
    /// Named spring preset ("gentle" | "quick" | "bouncy" | "slow" | "custom").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spring_preset: Option<String>,
    /// Custom spring physics parameters (mass, stiffness, damping, optional initialVelocity).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spring_params: Option<SpringParams>,
    /// Overlay placement for `overlay` and `swap-overlay` actions (kiwi
    /// `OverlayPositionType`: nine-grid + MANUAL with a relative offset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_position: Option<OverlayPosition>,
    /// Safe external destination URL (`https:`, `http:`, `mailto:`) for
    /// `open-link` actions (`ConnectionType::URL` / `OPEN_URL`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Dynamic string expression supplying the destination URL for `open-link`
    /// actions (`PrototypeAction.linkParam`, ordinal 34). Evaluated fail-closed
    /// against safe URL protocols (`https:`, `http:`, `mailto:`).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "urlExpr"
    )]
    pub link_param: Option<crate::prototype_logic::Expr>,
    /// Whether `open-link` opens in a new tab/window upon user confirmation.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "openUrlInNewTab"
    )]
    pub open_in_new_tab: Option<bool>,
    /// Optional local container/frame/instance node ID for scoped
    /// `SetVariableMode` (`set-variable` mode switching). Absent retains
    /// global collection-level mode switching.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_node_id: Option<String>,
    // --- Figma action-schema fields. ---
    /// `targetVariable`: id of the variable an action binds. Schema
    /// passthrough only — `set-variable` still reads `target`/`value`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_variable: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "targetVariableModeID"
    )]
    pub target_variable_mode_id: Option<String>,
    /// `targetVariableSetID`: variable-set membership. The design system
    /// does not model variable sets, so this is shape-validated only.
    /// Schema passthrough only.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "targetVariableSetID"
    )]
    pub target_variable_set_id: Option<String>,
    /// `targetVariableSetKey`: stable key of a variable set. Schema
    /// passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_variable_set_key: Option<String>,
    /// `targetVariableData`: Figma VariableData alias (`{id, modeId}`)
    /// carried inline. Object shape-validated, unknown keys tolerated.
    /// Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_variable_data: Option<Value>,
    /// `mediaAction`: media command enum. The closed set follows the public
    /// fig-kiwi action schema (see `valid_media_action`). No media action
    /// `kind` exists yet. Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_action: Option<String>,
    /// `mediaSkipByAmount`: seconds to seek by. Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_skip_by_amount: Option<f64>,
    /// `mediaSkipToTime`: absolute seek target in seconds. Schema
    /// passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_skip_to_time: Option<f64>,
    /// `transitionShouldSmartAnimate`: opt the transition into smart
    /// animate. Schema passthrough only — branching to the smart-animate
    /// plan belongs to the planner (animation_plan.rs), not this struct.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_should_smart_animate: Option<bool>,
    /// `transitionOverridesEnabled`: per-action transition overrides gate.
    /// Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_overrides_enabled: Option<bool>,
    /// `transitionPreserveScroll`: keep scroll position across the
    /// transition. Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_preserve_scroll: Option<bool>,
    /// `transitionResetScrollPosition`: reset scroll on transition. Schema
    /// passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_reset_scroll_position: Option<bool>,
    /// `transitionResetInteractiveComponents`: reset interactive component
    /// state on transition. Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_reset_interactive_components: Option<bool>,
    /// `transitionResetVideoPosition`: reset destination videos to 00:00.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_reset_video_position: Option<bool>,
    /// `extraScrollOffset`: X/Y offset used by `scroll-to` actions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scroll_offset: Option<ScrollOffset>,
    /// Horizontal viewport alignment for `scroll-to` actions ("start" | "center" | "end").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align_x: Option<ScrollAlign>,
    /// Vertical viewport alignment for `scroll-to` actions ("start" | "center" | "end").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align_y: Option<ScrollAlign>,
    /// `transitionDurationVar`: number variable supplying the duration
    /// (Figma binds durations to number variables only). Schema
    /// passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_duration_var: Option<String>,
    /// `transitionEasingVar`: variable supplying the easing curve (Figma
    /// has a dedicated EASING variable kind this design system does not
    /// model, so no kind gate). Schema passthrough only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_easing_var: Option<String>,
    /// Target animation clip ID for `play-animation` / `pause-animation` / `stop-animation`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_id: Option<String>,
}
impl Action {
    pub fn has_schema_extras(&self) -> bool {
        self.target_variable.is_some()
            || self.target_variable_mode_id.is_some()
            || self.target_variable_set_id.is_some()
            || self.target_variable_set_key.is_some()
            || self.target_variable_data.is_some()
            || self.media_action.is_some()
            || self.media_skip_by_amount.is_some()
            || self.media_skip_to_time.is_some()
            || self.transition_should_smart_animate.is_some()
            || self.transition_overrides_enabled.is_some()
            || self.transition_preserve_scroll.is_some()
            || self.transition_reset_scroll_position.is_some()
            || self.transition_reset_interactive_components.is_some()
            || self.transition_reset_video_position.is_some()
            || self.scroll_offset.is_some()
            || self.transition_duration_var.is_some()
            || self.transition_easing_var.is_some()
    }
    /// `transitionShouldSmartAnimate` resolved to a bool. Read accessor
    /// only: no planner or preview branches on it yet.
    pub fn smart_animate(&self) -> bool {
        self.transition_should_smart_animate.unwrap_or(false)
    }
    /// `transitionDurationVar` as a variable id. Read accessor only.
    pub fn duration_var(&self) -> Option<&str> {
        self.transition_duration_var.as_deref()
    }
    /// `transitionEasingVar` as a variable id. Read accessor only.
    pub fn easing_var(&self) -> Option<&str> {
        self.transition_easing_var.as_deref()
    }
    /// `targetVariable` as a variable id. Read accessor only.
    pub fn target_variable_id(&self) -> Option<&str> {
        self.target_variable.as_deref()
    }
    /// `mediaAction` as a command name. Read accessor only.
    pub fn media_command(&self) -> Option<&str> {
        self.media_action.as_deref()
    }
}
/// Placement of an overlay relative to the base frame. `origin` follows the
/// fig kiwi `OverlayPositionType` names (kebab-case); manual placement adds
/// a frame-space offset.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OverlayPosition {
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default)]
    pub padding: f64,
    #[serde(default)]
    pub background: bool,
    /// `#rrggbb` dim color. Absent keeps the historical `#0005` scrim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
    /// Scrim opacity in `0..=1`. Absent with no color keeps `#0005`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_opacity: Option<f64>,
    /// Figma "close when clicking outside". Absent stays closed-only from an action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub close_on_outside_click: Option<bool>,
}
fn valid_overlay_color(color: &str) -> bool {
    let bytes = color.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}
fn valid_bezier_easing(curve: &str) -> bool {
    let Some(parts) = curve
        .strip_prefix("cubic-bezier(")
        .and_then(|s| s.strip_suffix(')'))
    else {
        return false;
    };
    let mut components = parts.split(',');
    for axis in 0..4 {
        let Some(value) = components
            .next()
            .and_then(|part| part.trim().parse::<f64>().ok())
        else {
            return false;
        };
        if axis % 2 == 0 {
            if !(0. ..=1.).contains(&value) {
                return false;
            }
        } else if !(-10. ..=10.).contains(&value) {
            return false;
        }
    }
    components.next().is_none()
}
pub fn valid_variable_easing(curve: &str) -> bool {
    valid_easing(curve) && curve != "custom-cubic"
}
pub fn valid_easing(curve: &str) -> bool {
    matches!(
        curve,
        "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring"
            | "ease-in-sine" | "ease-out-sine" | "ease-in-out-sine"
            | "ease-in-quad" | "ease-out-quad" | "ease-in-out-quad"
            | "ease-in-cubic" | "ease-out-cubic" | "ease-in-out-cubic"
            | "ease-in-quart" | "ease-out-quart" | "ease-in-out-quart"
            | "ease-in-quint" | "ease-out-quint" | "ease-in-out-quint"
            | "ease-in-expo" | "ease-out-expo" | "ease-in-out-expo"
            | "ease-in-circ" | "ease-out-circ" | "ease-in-out-circ"
            // Spring presets from its JS schema.
            | "gentle-spring" | "quick-spring" | "bouncy-spring" | "slow-spring" | "custom-spring" | "custom-cubic"
    ) || valid_bezier_easing(curve)
}
pub fn valid_overlay_origin(origin: &str) -> bool {
    matches!(
        origin,
        "center"
            | "top-left"
            | "top-center"
            | "top-right"
            | "bottom-left"
            | "bottom-center"
            | "bottom-right"
            | "middle-left"
            | "middle-right"
            | "manual"
    )
}
/// `mediaAction` value set. The field name comes from the fig-kiwi action
/// schema, whose membership is not public; this closed set follows the
/// publicly known values. Conservative by design — if a wider value set is
/// confirmed, widen here and nowhere else.
pub fn valid_media_action(action: &str) -> bool {
    matches!(
        action,
        "play"
            | "pause"
            | "toggle"
            | "stop"
            | "previous"
            | "next"
            | "forward"
            | "rewind"
            | "seek"
            | "mute"
            | "unmute"
            | "toggle-mute"
    )
}
fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{061C}'
            | '\u{200E}'
            | '\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2066}'..='\u{2069}'
    )
}

fn is_forbidden_url_char(c: char) -> bool {
    c.is_control() || is_bidi_control(c)
}

fn valid_http_authority(authority: &str) -> bool {
    // Reject empty authority, credentials/userinfo (`@`), and backslashes.
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return false;
    }
    let (host, port) = if let Some(rest) = authority.strip_prefix('[') {
        let Some(end) = rest.find(']') else {
            return false;
        };
        let ipv6 = &rest[..end];
        if ipv6.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        let tail = &rest[end + 1..];
        if tail.is_empty() {
            return true;
        }
        let Some(p) = tail.strip_prefix(':') else {
            return false;
        };
        return !p.is_empty()
            && p.len() <= 5
            && p.bytes().all(|b| b.is_ascii_digit())
            && p.parse::<u16>().is_ok();
    } else if let Some((h, p)) = authority.split_once(':') {
        if p.is_empty() || p.contains(':') {
            return false;
        }
        (h, Some(p))
    } else {
        (authority, None)
    };
    if let Some(p) = port {
        if p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u16>().is_err() {
            return false;
        }
    }
    if host.is_empty()
        || host.starts_with('.')
        || host.contains("..")
        || host.chars().all(|c| c == '.')
    {
        return false;
    }
    if host.chars().any(|c| {
        is_forbidden_url_char(c)
            || c.is_ascii_whitespace()
            || matches!(
                c,
                '!' | '"'
                    | '#'
                    | '$'
                    | '%'
                    | '&'
                    | '\''
                    | '('
                    | ')'
                    | '*'
                    | '+'
                    | ','
                    | '/'
                    | ':'
                    | ';'
                    | '<'
                    | '='
                    | '>'
                    | '?'
                    | '@'
                    | '['
                    | '\\'
                    | ']'
                    | '^'
                    | '`'
                    | '{'
                    | '|'
                    | '}'
                    | '~'
            )
    }) {
        return false;
    }
    let trimmed_host = host.strip_suffix('.').unwrap_or(host);
    if trimmed_host.is_empty() {
        return false;
    }
    let labels: Vec<&str> = trimmed_host.split('.').collect();
    if labels.iter().any(|label| {
        label.is_empty() || label.len() > 63 || label.starts_with('-') || label.ends_with('-')
    }) {
        return false;
    }
    // If the final label is all ASCII digits (IPv4-like host), require strict IPv4.
    if labels
        .last()
        .is_some_and(|l| l.bytes().all(|b| b.is_ascii_digit()))
        && trimmed_host.parse::<std::net::Ipv4Addr>().is_err()
    {
        return false;
    }
    true
}

/// Normalize and validate an external prototype URL. Only `https://`, `http://`,
/// and `mailto:` are admitted; executable/local schemes (`javascript:`, `data:`,
/// `file:`, `blob:`, `vbscript:`, custom OS handlers), malformed host/port/userinfo,
/// and BiDi/control characters are rejected fail-closed.
pub fn normalize_safe_prototype_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim_matches(|c: char| c.is_ascii_whitespace());
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(is_forbidden_url_char) {
        return None;
    }
    let encoded = if trimmed.contains(' ') {
        trimmed.replace(' ', "%20")
    } else {
        trimmed.to_string()
    };
    if encoded.len() > 2048
        || encoded
            .chars()
            .any(|c| is_forbidden_url_char(c) || c.is_ascii_whitespace())
    {
        return None;
    }
    let colon = encoded.find(':')?;
    let scheme = encoded[..colon].to_ascii_lowercase();
    let rest = &encoded[colon + 1..];
    match scheme.as_str() {
        "https" | "http" => {
            let after_slashes = rest.strip_prefix("//")?;
            let authority_end = after_slashes
                .find(['/', '?', '#'])
                .unwrap_or(after_slashes.len());
            let authority = &after_slashes[..authority_end];
            if !valid_http_authority(authority) {
                return None;
            }
            Some(format!("{scheme}://{after_slashes}"))
        }
        "mailto" => {
            if rest.is_empty() || rest.starts_with("//") {
                return None;
            }
            let recipient_end = rest.find(['?', '#']).unwrap_or(rest.len());
            if rest[..recipient_end].is_empty() {
                return None;
            }
            Some(format!("mailto:{rest}"))
        }
        _ => None,
    }
}
pub fn valid_prototype_link_url(url: &str) -> bool {
    !url.is_empty()
        && url.len() <= 2048
        && !url
            .chars()
            .any(|c| is_forbidden_url_char(c) || c.is_ascii_whitespace())
        && normalize_safe_prototype_url(url).is_some()
}
/// Validate a persisted text-run link. Stored links use canonical lowercase
/// schemes, carry no surrounding whitespace, and obey the same safe-URL policy
/// as runtime opens.
pub fn valid_text_link_url(url: &str) -> bool {
    !url.is_empty()
        && url.len() <= 2048
        && url.trim() == url
        && !url.chars().any(is_forbidden_url_char)
        && (url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("mailto:"))
        && normalize_safe_prototype_url(url).is_some()
}
fn resolved_variable<'a>(
    doc: &'a Document,
    id: &str,
) -> Option<&'a crate::design_system::Variable> {
    doc.design_system.as_ref()?.variables.get(id)
}
fn valid_variable_mode_for_collection(
    system: &crate::design_system::DesignSystem,
    variable_collection: &str,
    requested_collection: Option<&str>,
    mode: &str,
    strict_collection: bool,
) -> bool {
    if let Some(target_col) = requested_collection {
        if let Some(col) = system.collections.get(target_col) {
            return crate::design_system::collection_inheritance_chain(system, target_col)
                .is_ok_and(|chain| chain.contains(&variable_collection))
                && col.modes.iter().any(|m| m == mode);
        }
        if strict_collection {
            return false;
        }
    }
    system
        .collections
        .get(variable_collection)
        .is_some_and(|c| c.modes.iter().any(|m| m == mode))
}
fn validate_schema_extras(doc: &Document, a: &Action) -> Result<(), String> {
    if !a.has_schema_extras() {
        return Ok(());
    }
    if doc.schema_version < 12 {
        return Err("Prototype action fields need schema 12".into());
    }
    for id in [
        a.target_variable.as_deref(),
        a.target_variable_mode_id.as_deref(),
        a.target_variable_set_id.as_deref(),
        a.target_variable_set_key.as_deref(),
        a.transition_duration_var.as_deref(),
        a.transition_easing_var.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if id.is_empty() {
            return Err("Empty prototype variable reference".into());
        }
    }
    // References must resolve exactly like `condition` and `set-variable`.
    if let Some(id) = &a.target_variable
        && resolved_variable(doc, id).is_none()
    {
        return Err("Missing prototype target variable".into());
    }
    if let Some(id) = &a.transition_duration_var {
        let v = resolved_variable(doc, id).ok_or("Missing prototype duration variable")?;
        if !matches!(v.kind.as_str(), "number" | "timing") {
            return Err("Prototype duration variable not a number".into());
        }
    }
    if let Some(id) = &a.transition_easing_var
        && resolved_variable(doc, id).is_none()
    {
        return Err("Missing prototype easing variable".into());
    }
    // Mode may only be cross-checked when the variable it qualifies is
    // present and resolvable (Figma modes live on the collection or an
    // extended collection inheriting from it).
    if let (Some(var), Some(mode)) = (&a.target_variable, &a.target_variable_mode_id)
        && let Some(v) = resolved_variable(doc, var)
        && !doc.design_system.as_ref().is_some_and(|s| {
            valid_variable_mode_for_collection(
                s,
                &v.collection,
                a.target_variable_set_id
                    .as_deref()
                    .or(a.target_variable_set_key.as_deref()),
                mode,
                a.kind == "set-variable",
            )
        })
    {
        return Err("Unknown prototype variable mode".into());
    }
    if let Some(data) = &a.target_variable_data {
        let str_field = |k: &str| {
            data.get(k)
                .map_or(true, |v| v.as_str().is_some_and(|s| !s.is_empty()))
        };
        if !data.is_object() || !str_field("id") || !str_field("modeId") {
            return Err("Invalid prototype variable data".into());
        }
    }
    if let Some(m) = &a.media_action
        && !valid_media_action(m)
    {
        return Err("Invalid prototype media action".into());
    }
    for t in [a.media_skip_by_amount, a.media_skip_to_time]
        .into_iter()
        .flatten()
    {
        if !t.is_finite() || !(0. ..=1e6).contains(&t) {
            return Err("Invalid prototype media time".into());
        }
    }
    Ok(())
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    pub variable: String,
    pub equals: Value,
}
fn node_on_any_page(doc: &Document, node_id: &str) -> bool {
    if node_id.is_empty() || !doc.nodes.contains_key(node_id) {
        return false;
    }
    let mut visited = BTreeSet::new();
    let mut stack: Vec<&str> = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter().map(String::as_str))
        .collect();
    while let Some(id) = stack.pop() {
        if id == node_id {
            return true;
        }
        if visited.insert(id)
            && let Some(node) = doc.nodes.get(id)
        {
            stack.extend(node.children.iter().map(String::as_str));
        }
    }
    false
}
pub fn validate(doc: &Document) -> Result<(), String> {
    let Some(p) = &doc.prototype else {
        return Ok(());
    };
    if p.start_node
        .as_ref()
        .is_some_and(|id| !doc.nodes.contains_key(id))
        || p.interactions.len() > 20000
    {
        return Err("Invalid prototype start or budget".into());
    }
    if let Some(flows) = &p.flows {
        if doc.schema_version < 35 {
            return Err("Prototype flows require document schema 35".into());
        }
        let mut ids = BTreeSet::new();
        let mut starts = BTreeSet::new();
        for flow in flows {
            if flow.id.trim().is_empty()
                || flow.id.len() > 128
                || !ids.insert(&flow.id)
                || flow.name.trim().is_empty()
                || flow.name.chars().count() > 200
                || flow
                    .description
                    .as_ref()
                    .is_some_and(|description| description.len() > 2000)
                || !starts.insert(&flow.start_node)
                || !doc
                    .nodes
                    .get(&flow.start_node)
                    .is_some_and(|node| node.kind == "frame" && node.instance_origin.is_none())
            {
                return Err("Invalid or duplicate prototype flow".into());
            }
        }
    }
    for (id, events) in &p.interactions {
        if !doc.nodes.contains_key(id) || events.len() > 32 {
            return Err("Invalid prototype event target".into());
        }
        for e in events {
            if !valid_trigger(&e.trigger)
                || e.delay_ms > 3600000
                || e.actions.len() > 32
                || e.end_actions
                    .as_ref()
                    .is_some_and(|actions| actions.len() > 32)
            {
                return Err("Invalid prototype trigger".into());
            }
            if (extended_trigger(&e.trigger) || e.key.is_some() || e.end_actions.is_some())
                && doc.schema_version < 37
            {
                return Err("Extended prototype triggers require document schema 37".into());
            }
            if matches!(e.trigger.as_str(), "on-media-hit" | "on-media-end") {
                if doc.schema_version < 38 {
                    return Err("Media prototype triggers require document schema 38".into());
                }
                if e.trigger == "on-media-end" && e.delay_ms != 0 {
                    return Err("Prototype on-media-end trigger cannot carry a hit time".into());
                }
            }
            if e.trigger == "key" {
                if !e.key.as_deref().is_some_and(valid_prototype_key) {
                    return Err("Invalid prototype key".into());
                }
            } else if e.key.is_some() {
                return Err("Prototype key requires a key trigger".into());
            }
            if e.end_actions.is_some()
                && !matches!(e.trigger.as_str(), "while-hovering" | "while-pressing")
            {
                return Err("Prototype end actions require a maintained trigger".into());
            }
            if let Some(c) = &e.condition
                && !doc
                    .design_system
                    .as_ref()
                    .is_some_and(|s| s.variables.contains_key(&c.variable))
            {
                return Err("Missing condition variable".into());
            }
            crate::prototype_logic::validate_actions(doc, &e.actions, 0, &mut 0)?;
            if let Some(end) = &e.end_actions {
                crate::prototype_logic::validate_actions(doc, end, 0, &mut 0)?;
            }
            let mut pending: Vec<&Action> = e
                .actions
                .iter()
                .chain(e.end_actions.iter().flatten())
                .collect();
            while let Some(a) = pending.pop() {
                if let Some(branch) = &a.then_actions {
                    pending.extend(branch);
                }
                for branch in &a.else_if_branches {
                    pending.extend(&branch.actions);
                }
                if let Some(branch) = &a.else_actions {
                    pending.extend(branch);
                }
                if let Some(v) = a.transition_style.as_deref() {
                    let valid_for_kind = match a.kind.as_str() {
                        "navigate" | "swap-with" | "back" | "overlay" | "swap-overlay" => [
                            "none",
                            "dissolve",
                            "slide-left",
                            "slide-right",
                            "slide-top",
                            "slide-bottom",
                            "slide-out-left",
                            "slide-out-right",
                            "slide-out-top",
                            "slide-out-bottom",
                            "move-in-left",
                            "move-in-right",
                            "move-in-top",
                            "move-in-bottom",
                            "move-out-left",
                            "move-out-right",
                            "move-out-top",
                            "move-out-bottom",
                            "push-left",
                            "push-right",
                            "push-top",
                            "push-bottom",
                        ]
                        .contains(&v),
                        "change-to" => ["none", "dissolve"].contains(&v),
                        _ => false,
                    };
                    if doc.schema_version < 20 || !valid_for_kind {
                        return Err("Invalid directional prototype transition".into());
                    }
                }
                if let Some(preset) = a.spring_preset.as_deref()
                    && !matches!(preset, "gentle" | "quick" | "bouncy" | "slow" | "custom")
                {
                    return Err("Invalid prototype spring preset".into());
                }
                if let Some(sp) = &a.spring_params
                    && (!sp.mass.is_finite()
                        || !(0.01..=100.).contains(&sp.mass)
                        || !sp.stiffness.is_finite()
                        || !(1. ..=10_000.).contains(&sp.stiffness)
                        || !sp.damping.is_finite()
                        || !(0.1..=1000.).contains(&sp.damping)
                        || sp
                            .initial_velocity
                            .is_some_and(|v| !v.is_finite() || v.abs() > 1e6))
                {
                    return Err("Invalid prototype spring parameters".into());
                }
                if a.duration_ms > 10000 {
                    return Err("Prototype transition too long".into());
                }
                if a.easing_curve
                    .as_deref()
                    .is_some_and(|c| doc.schema_version < 12 || !valid_easing(c))
                {
                    return Err("Invalid prototype easing curve".into());
                }
                if let Some(p) = &a.overlay_position {
                    let extras = p.background_color.is_some()
                        || p.background_opacity.is_some()
                        || p.close_on_outside_click.is_some();
                    if doc.schema_version < 12
                        || !matches!(a.kind.as_str(), "overlay" | "swap-overlay")
                        || !valid_overlay_origin(&p.origin)
                        || !p.padding.is_finite()
                        || !(0. ..=1e7).contains(&p.padding)
                        || [p.x, p.y]
                            .into_iter()
                            .flatten()
                            .any(|v| !v.is_finite() || v.abs() > 1e7)
                        || (p.origin == "manual" && (p.x.is_none() || p.y.is_none()))
                        || p.background_color
                            .as_deref()
                            .is_some_and(|c| !valid_overlay_color(c))
                        || p.background_opacity
                            .is_some_and(|v| !v.is_finite() || !(0. ..=1.).contains(&v))
                        || (extras && doc.schema_version < 39)
                    {
                        return Err(if extras && doc.schema_version < 39 {
                            "Overlay backdrop settings require document schema 39".into()
                        } else {
                            "Invalid prototype overlay position".into()
                        });
                    }
                }
                if let Some(offset) = &a.scroll_offset
                    && (a.kind != "scroll-to"
                        || !offset.x.is_finite()
                        || !offset.y.is_finite()
                        || offset.x.abs() > 1e7
                        || offset.y.abs() > 1e7)
                {
                    return Err("Invalid prototype scroll offset".into());
                }
                if (a.align_x.is_some() || a.align_y.is_some()) && a.kind != "scroll-to" {
                    return Err("Prototype scroll alignment requires scroll-to action".into());
                }
                if a.kind != "open-link"
                    && (a.url.is_some() || a.link_param.is_some() || a.open_in_new_tab.is_some())
                {
                    return Err("Prototype link fields require open-link action".into());
                }
                if a.kind != "set-variable" && a.target_node_id.is_some() {
                    return Err(
                        "Prototype targetNodeId requires a set-variable mode action".into(),
                    );
                }
                let is_animation_bridge = matches!(
                    a.kind.as_str(),
                    "play-animation" | "pause-animation" | "stop-animation"
                );
                if !is_animation_bridge && a.clip_id.is_some() {
                    return Err("Prototype clipId requires an animation bridge action".into());
                }
                validate_schema_extras(doc, a)?;
                match a.kind.as_str() {
                    "navigate" | "overlay" | "swap-overlay" | "scroll-to" => {
                        if a.kind == "navigate" && a.target.is_none() {
                            // Figma's "None" destination is an explicit no-op navigate.
                        } else if !a.target.as_ref().is_some_and(|t| doc.nodes.contains_key(t)) {
                            return Err("Missing prototype destination".into());
                        }
                    }
                    "swap-with" => {
                        if doc.schema_version < 38 {
                            return Err(
                                "Prototype swap-with action requires document schema 38".into()
                            );
                        }
                        if !a.target.as_ref().is_some_and(|t| doc.nodes.contains_key(t)) {
                            return Err("Missing prototype destination".into());
                        }
                    }
                    "play-animation" | "pause-animation" | "stop-animation" => {
                        if doc.schema_version < 38 {
                            return Err(
                                "Prototype animation bridge action requires document schema 38"
                                    .into(),
                            );
                        }
                        if a.target.is_some() {
                            return Err("Prototype animation action cannot target a node".into());
                        }
                        let Some(clip_id) = a.clip_id.as_deref() else {
                            return Err("Missing prototype animation clipId".into());
                        };
                        if clip_id.is_empty()
                            || clip_id.len() > 128
                            || !doc.animations.iter().any(|c| c.id == clip_id)
                        {
                            return Err("Missing or invalid prototype animation clipId".into());
                        }
                    }
                    "change-to" => {
                        let Some(target) = a.target.as_deref().and_then(|t| doc.nodes.get(t))
                        else {
                            return Err("Missing prototype destination".into());
                        };
                        if target.component.is_none() {
                            return Err(
                                "Prototype change-to destination must be a component".into()
                            );
                        }
                    }
                    "open-link" => {
                        if a.target.is_some() {
                            return Err("Prototype open-link action cannot target a node".into());
                        }
                        if a.url.is_none() && a.link_param.is_none() {
                            return Err("Invalid or unsafe prototype link URL".into());
                        }
                        if let Some(url) = a.url.as_deref()
                            && !valid_prototype_link_url(url)
                        {
                            return Err("Invalid or unsafe prototype link URL".into());
                        }
                    }
                    "back" | "close-overlay" | "if" => {}
                    "media" => {
                        if doc.schema_version < 38 {
                            return Err("Prototype media action requires document schema 38".into());
                        }
                        if let Some(target) = &a.target
                            && !doc.nodes.contains_key(target)
                        {
                            return Err("Missing prototype media target".into());
                        }
                        if a.media_action.is_none()
                            && a.media_skip_by_amount.is_none()
                            && a.media_skip_to_time.is_none()
                        {
                            return Err(
                                "Prototype media action requires media command or seek time".into(),
                            );
                        }
                    }
                    "set-visibility" => {
                        if doc.schema_version < 38 {
                            return Err(
                                "Prototype visibility action requires document schema 38".into()
                            );
                        }
                        if !a.target.as_ref().is_some_and(|t| doc.nodes.contains_key(t)) {
                            return Err("Missing prototype visibility target".into());
                        }
                        if let Some(val) = &a.value
                            && !val.is_boolean()
                            && !val
                                .as_str()
                                .is_some_and(|s| matches!(s, "show" | "hide" | "toggle"))
                        {
                            return Err("Invalid prototype visibility mode".into());
                        }
                    }
                    "set-variable" => {
                        let var_id = a
                            .target_variable
                            .as_deref()
                            .or_else(|| a.target_variable_data.as_ref()?.get("id")?.as_str())
                            .or(a.target.as_deref());
                        if var_id.is_none()
                            && a.value.is_none()
                            && a.expression.is_none()
                            && let Some(mode) = a.target_variable_mode_id.as_deref().or_else(|| {
                                a.target_variable_data.as_ref()?.get("modeId")?.as_str()
                            })
                        {
                            let col_id = a
                                .target_variable_set_id
                                .as_deref()
                                .or(a.target_variable_set_key.as_deref())
                                .ok_or("Missing prototype variable collection")?;
                            let collection = doc
                                .design_system
                                .as_ref()
                                .and_then(|s| s.collections.get(col_id))
                                .ok_or("Missing prototype variable collection")?;
                            if !collection.modes.iter().any(|m| m == mode) {
                                return Err("Unknown prototype variable mode".into());
                            }
                            if let Some(node_id) = a.target_node_id.as_deref()
                                && !node_on_any_page(doc, node_id)
                            {
                                return Err("Missing prototype target node".into());
                            }
                            continue;
                        }
                        if a.target_node_id.is_some() {
                            return Err(
                                "Prototype targetNodeId requires a set-variable mode action".into(),
                            );
                        }
                        let system = doc
                            .design_system
                            .as_ref()
                            .ok_or("Missing prototype variable")?;
                        let v = var_id
                            .and_then(|id| system.variables.get(id))
                            .ok_or("Missing prototype variable")?;
                        if let Some(mode) = a.target_variable_mode_id.as_deref().or_else(|| {
                            a.target_variable_data.as_ref()?.get("modeId")?.as_str()
                        }) && !valid_variable_mode_for_collection(
                            system,
                            &v.collection,
                            a.target_variable_set_id
                                .as_deref()
                                .or(a.target_variable_set_key.as_deref()),
                            mode,
                            true,
                        ) {
                            return Err("Unknown prototype variable mode".into());
                        }
                        if a.expression.is_some() {
                            continue;
                        }
                        let x = a.value.as_ref().ok_or("Missing prototype value")?;
                        if !match v.kind.as_str() {
                            "number" => x.as_f64().is_some_and(f64::is_finite),
                            "timing" => {
                                x.as_f64().is_some_and(|value| (0. ..=1e7).contains(&value))
                            }
                            "easing" => x.as_str().is_some_and(valid_variable_easing),
                            "boolean" => x.is_boolean(),
                            "color" => x.as_str().is_some_and(|c| {
                                crate::color::pixel(doc.color_management, c, 1.).is_ok()
                            }),
                            _ => x.is_string(),
                        } {
                            return Err("Prototype value type mismatch".into());
                        }
                    }
                    _ => return Err("Unknown prototype action".into()),
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc(version: u32) -> Document {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": version, "id": "d", "name": "P",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff",
                        "children": ["a", "o"]}],
            "nodes": {
                "a": {"id": "a", "kind": "frame", "width": 10., "height": 10.},
                "o": {"id": "o", "kind": "frame", "width": 10., "height": 10.}
            },
            "prototype": {"interactions": {"a": [
                {"trigger": "click", "actions": [
                    {"kind": "overlay", "target": "o", "durationMs": 200,
                     "easingCurve": "ease-in-out",
                     "overlayPosition": {"origin": "top-left", "padding": 12.,
                                          "background": true}}
                ]}
            ]}}
        }))
        .unwrap();
        doc
    }

    #[test]
    fn sticky_scroll_and_overlay_backdrop_require_schema_39() {
        let mut d = doc(38);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .easing_curve = None;
        d.nodes.get_mut("a").unwrap().sticky_scroll = Some(true);
        assert_eq!(
            d.validate().unwrap_err(),
            "Sticky scrolling requires document schema 39"
        );
        d.schema_version = 39;
        assert!(d.validate().is_ok(), "{:?}", d.validate().err());
        d.nodes.get_mut("a").unwrap().fixed_to_viewport = Some(true);
        assert_eq!(
            d.validate().unwrap_err(),
            "Sticky scrolling cannot also be fixed"
        );
        d.nodes.get_mut("a").unwrap().fixed_to_viewport = None;
        d.nodes.get_mut("a").unwrap().sticky_scroll = None;
        {
            let position = d
                .prototype
                .as_mut()
                .unwrap()
                .interactions
                .get_mut("a")
                .unwrap()[0]
                .actions[0]
                .overlay_position
                .as_mut()
                .unwrap();
            position.background_color = Some("#112233".into());
            position.background_opacity = Some(0.5);
            position.close_on_outside_click = Some(true);
        }
        d.schema_version = 38;
        assert_eq!(
            validate(&d).unwrap_err(),
            "Overlay backdrop settings require document schema 39"
        );
        d.schema_version = 39;
        assert!(validate(&d).is_ok(), "{:?}", validate(&d).err());
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .overlay_position
            .as_mut()
            .unwrap()
            .background_color = Some("red".into());
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid prototype overlay position"
        );
    }

    #[test]
    fn overlay_position_and_easing_validate_on_schema_12() {
        let mut d = doc(12);
        d.prototype.as_mut().unwrap().start_node = Some("a".into());
        assert!(validate(&d).is_ok(), "{:?}", validate(&d).err());
    }

    #[test]
    fn named_flows_require_schema_35_and_keep_distinct_starts() {
        let mut d = doc(34);
        d.prototype.as_mut().unwrap().flows = Some(vec![
            Flow {
                id: "one".into(),
                name: "Onboarding".into(),
                start_node: "a".into(),
                description: None,
            },
            Flow {
                id: "two".into(),
                name: "Checkout".into(),
                start_node: "o".into(),
                description: None,
            },
        ]);
        assert!(validate(&d).unwrap_err().contains("schema 35"));
        d.schema_version = 35;
        let round_trip = crate::binfmt::decode(
            &crate::binfmt::encode_authored_json(&serde_json::to_string(&d).unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(round_trip.prototype, d.prototype);
        assert!(d.validate().is_ok(), "{:?}", d.validate());
        assert_eq!(d.prototype.as_ref().unwrap().default_start(), Some("a"));
        let flows = d.prototype.as_mut().unwrap().flows.as_mut().unwrap();
        flows[1].start_node = "a".into();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid or duplicate prototype flow"
        );
        d.prototype.as_mut().unwrap().flows.as_mut().unwrap()[1].start_node = "deleted".into();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid or duplicate prototype flow"
        );
    }

    #[test]
    fn overlay_position_and_easing_require_schema_12() {
        assert_eq!(
            validate(&doc(11)).unwrap_err(),
            "Invalid prototype easing curve"
        );
        let mut d = doc(12);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .easing_curve = None;
        assert!(validate(&d).is_ok());
        let mut d = doc(11);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .easing_curve = None;
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid prototype overlay position"
        );
    }

    #[test]
    fn overlay_origins_and_curves_are_closed_sets() {
        let mut d = doc(12);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .overlay_position
            .as_mut()
            .unwrap()
            .origin = "diagonal".into();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid prototype overlay position"
        );
        let mut d = doc(12);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .easing_curve = Some("bounce".into());
        assert_eq!(validate(&d).unwrap_err(), "Invalid prototype easing curve");
        // manual placement requires an explicit offset
        let mut d = doc(12);
        let action = &mut d
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0];
        action.overlay_position.as_mut().unwrap().origin = "manual".into();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid prototype overlay position"
        );
        let action = &mut d
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0];
        action.overlay_position.as_mut().unwrap().x = Some(4.);
        action.overlay_position.as_mut().unwrap().y = Some(-2.);
        assert!(validate(&d).is_ok());
        // overlay placement only exists on overlay actions
        let mut d = doc(12);
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .kind = "navigate".into();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Invalid prototype overlay position"
        );
    }

    #[test]
    fn maintained_triggers_keep_end_actions_apart_from_one_shot_pointer_events() {
        let mut d = doc(36);
        let events = &mut d
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0];
        events.trigger = "while-hovering".into();
        events.end_actions = Some(vec![Action {
            kind: "back".into(),
            ..Action::default()
        }]);
        assert!(validate(&d).unwrap_err().contains("schema 37"));
        d.schema_version = 37;
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()
            .push(Interaction {
                trigger: "leave".into(),
                actions: vec![Action {
                    kind: "close-overlay".into(),
                    ..Action::default()
                }],
                delay_ms: 0,
                condition: None,
                key: None,
                end_actions: None,
            });
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()
            .push(Interaction {
                trigger: "key".into(),
                actions: vec![Action {
                    kind: "navigate".into(),
                    target: Some("o".into()),
                    transition_style: Some("none".into()),
                    ..Action::default()
                }],
                delay_ms: 0,
                condition: None,
                key: Some("Enter".into()),
                end_actions: None,
            });
        assert!(validate(&d).is_ok(), "{:?}", validate(&d));
        let events = &d.prototype.as_ref().unwrap().interactions["a"];
        assert_eq!(events[0].trigger, "while-hovering");
        assert_eq!(events[0].end_actions.as_ref().unwrap()[0].kind, "back");
        assert_eq!(events[1].trigger, "leave");
        assert!(events[1].end_actions.is_none());
        assert_eq!(events[2].key.as_deref(), Some("Enter"));
        events_must_reject_key_on_click(&mut d);
    }

    fn events_must_reject_key_on_click(d: &mut Document) {
        let click = &mut d
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[1];
        click.key = Some("Enter".into());
        assert_eq!(
            validate(d).unwrap_err(),
            "Prototype key requires a key trigger"
        );
    }

    #[test]
    fn change_to_swap_overlay_open_link_and_mode_switch_validate_and_round_trip() {
        let d: Document = serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "d",
            "name": "Interactive",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["screen", "modal-1", "modal-2", "set"]}],
            "nodes": {
                "screen": {"id": "screen", "kind": "frame", "width": 320., "height": 240., "children": ["btn"]},
                "btn": {"id": "btn", "kind": "frame", "width": 80., "height": 32., "instance": {"componentId": "v1"}},
                "modal-1": {"id": "modal-1", "kind": "frame", "width": 160., "height": 120.},
                "modal-2": {"id": "modal-2", "kind": "frame", "width": 160., "height": 120.},
                "set": {"id": "set", "kind": "frame", "width": 200., "height": 80., "componentSet": true, "children": ["v1", "v2"]},
                "v1": {"id": "v1", "kind": "frame", "width": 80., "height": 32., "component": {"variants": {"State": "Off"}, "properties": {}}},
                "v2": {"id": "v2", "kind": "frame", "width": 80., "height": 32., "component": {"variants": {"State": "On"}, "properties": {}}}
            },
            "designSystem": {
                "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
                "variables": {"flag": {"name": "Flag", "collection": "theme", "kind": "boolean", "values": {"Light": false, "Dark": true}}}
            },
            "prototype": {
                "startNode": "screen",
                "interactions": {
                    "v1": [{
                        "trigger": "click",
                        "actions": [
                            {"kind": "change-to", "target": "v2", "transitionStyle": "dissolve", "durationMs": 180, "easingCurve": "ease-out"},
                            {"kind": "set-variable", "targetVariableSetId": "theme", "targetVariableModeId": "Dark"}
                        ]
                    }],
                    "modal-1": [{
                        "trigger": "click",
                        "actions": [
                            {"kind": "swap-overlay", "target": "modal-2", "transitionStyle": "none", "overlayPosition": {"origin": "center", "padding": 0., "background": true}},
                            {"kind": "open-link", "url": "https://figma.com/proto/example", "openInNewTab": true}
                        ]
                    }]
                }
            }
        }))
        .unwrap();
        assert!(d.validate().is_ok(), "{:?}", d.validate());
        let encoded =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&d).unwrap()).unwrap();
        let reopened = crate::binfmt::decode(&encoded).unwrap();
        assert_eq!(reopened.prototype, d.prototype);

        // Unsafe URL schemes are rejected
        for unsafe_url in [
            "javascript:alert(1)",
            "JAVASCRIPT:void(0)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "vbscript:msgbox(1)",
            "blob:https://example.com/123",
            "https://",
            "mailto:",
            "//evil.example/path",
        ] {
            let mut bad = d.clone();
            bad.prototype
                .as_mut()
                .unwrap()
                .interactions
                .get_mut("modal-1")
                .unwrap()[0]
                .actions[1]
                .url = Some(unsafe_url.into());
            assert_eq!(
                validate(&bad).unwrap_err(),
                "Invalid or unsafe prototype link URL",
                "expected rejection for {unsafe_url}"
            );
        }

        // Safe schemes pass
        for safe_url in [
            "https://example.com/docs?tab=1#top",
            "http://localhost:3000/preview",
            "mailto:design@example.com?subject=Review",
        ] {
            let mut good = d.clone();
            good.prototype
                .as_mut()
                .unwrap()
                .interactions
                .get_mut("modal-1")
                .unwrap()[0]
                .actions[1]
                .url = Some(safe_url.into());
            assert!(validate(&good).is_ok(), "expected {safe_url} to validate");
        }

        // change-to target must be a main component, not an ordinary frame
        let mut non_component = d.clone();
        non_component
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("v1")
            .unwrap()[0]
            .actions[0]
            .target = Some("modal-1".into());
        assert_eq!(
            validate(&non_component).unwrap_err(),
            "Prototype change-to destination must be a component"
        );

        // change-to rejects slide transitions
        let mut slide_change = d.clone();
        slide_change
            .prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("v1")
            .unwrap()[0]
            .actions[0]
            .transition_style = Some("slide-left".into());
        assert_eq!(
            validate(&slide_change).unwrap_err(),
            "Invalid directional prototype transition"
        );
    }

    #[test]
    fn open_link_url_validation_rejects_malformed_hosts_userinfo_oversized_ports_and_bidi() {
        for valid in [
            "https://example.com/docs",
            "http://localhost:3000/path?q=1#top",
            "https://[::1]:8443/api",
            "mailto:team@example.com",
        ] {
            assert!(valid_prototype_link_url(valid), "expected valid: {valid}");
        }
        for invalid in [
            "https://@@@@/evil",
            "https://user@evil.com/phish",
            "https://user:pass@evil.com/",
            "https://evil.com:999999/phish",
            "https://evil.com:65536/",
            "https://evil.com:/",
            "https://example.com/\u{202E}fdp.exe",
            "https://example.com/\u{202D}spoof",
            "https://example.com/\u{2066}isolate",
            "https://example.com/\u{200E}mark",
            "https://example.com/\u{061C}alm",
            "javascript:alert(1)",
            "file:///etc/passwd",
        ] {
            assert!(
                !valid_prototype_link_url(invalid),
                "expected invalid: {invalid:?}"
            );
        }
    }

    #[test]
    fn extended_transitions_and_spring_params_validate_2115() {
        let mut d = doc(39);
        let mut act: Action = serde_json::from_value(json!({
            "kind": "navigate",
            "target": "o",
            "transitionStyle": "push-left",
            "durationMs": 320,
            "easingCurve": "bouncy-spring",
            "springPreset": "bouncy",
            "springParams": { "mass": 1.0, "stiffness": 600.0, "damping": 15.0 }
        }))
        .unwrap();
        d.prototype = Some(Prototype {
            start_node: Some("a".into()),
            interactions: [(
                "a".into(),
                vec![Interaction {
                    trigger: "click".into(),
                    actions: vec![act.clone()],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                }],
            )]
            .into(),
            flows: None,
        });
        assert!(validate(&d).is_ok());

        for style in [
            "move-in-right",
            "move-out-top",
            "slide-out-bottom",
            "push-top",
        ] {
            act.transition_style = Some(style.into());
            d.prototype
                .as_mut()
                .unwrap()
                .interactions
                .get_mut("a")
                .unwrap()[0]
                .actions[0] = act.clone();
            assert!(validate(&d).is_ok(), "style {style} should validate");
        }

        // Reject out-of-bounds spring params (fail closed)
        act.spring_params = Some(SpringParams {
            mass: 0.0,
            stiffness: 600.0,
            damping: 15.0,
            initial_velocity: None,
        });
        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0] = act;
        assert!(validate(&d).is_err());
    }

    #[test]
    fn valid_variable_easing_accepts_gentle_and_custom_spring_6665() {
        for curve in [
            "linear",
            "spring",
            "gentle-spring",
            "quick-spring",
            "bouncy-spring",
            "slow-spring",
            "custom-spring",
            "cubic-bezier(0.2, 0, 0.8, 1)",
        ] {
            assert!(
                valid_variable_easing(curve),
                "expected valid easing variable value: {curve}"
            );
        }
        assert!(!valid_variable_easing("custom-cubic"));
        assert!(!valid_variable_easing("unknown-curve"));

        let mut d = doc(39);
        d.design_system = Some(
            serde_json::from_value(json!({
                "collections": {
                    "motion": { "name": "Motion", "modes": ["Default"], "defaultMode": "Default" }
                },
                "variables": {
                    "curve": {
                        "name": "Curve",
                        "collection": "motion",
                        "kind": "easing",
                        "values": { "Default": "gentle-spring" }
                    }
                },
                "activeModes": { "motion": "Default" },
                "styles": {},
                "libraries": {}
            }))
            .unwrap(),
        );
        d.prototype = Some(Prototype {
            start_node: Some("a".into()),
            interactions: [(
                "a".into(),
                vec![Interaction {
                    trigger: "click".into(),
                    actions: vec![
                        serde_json::from_value(json!({
                            "kind": "set-variable",
                            "target": "curve",
                            "value": "gentle-spring"
                        }))
                        .unwrap(),
                        serde_json::from_value(json!({
                            "kind": "set-variable",
                            "target": "curve",
                            "value": "custom-spring"
                        }))
                        .unwrap(),
                    ],
                    delay_ms: 0,
                    condition: None,
                    key: None,
                    end_actions: None,
                }],
            )]
            .into(),
            flows: None,
        });
        assert!(validate(&d).is_ok());

        d.prototype
            .as_mut()
            .unwrap()
            .interactions
            .get_mut("a")
            .unwrap()[0]
            .actions[0]
            .value = Some(json!("custom-cubic"));
        assert!(validate(&d).is_err());
    }

    #[test]
    fn extended_collection_set_variable_modes_validate_and_reject_fail_closed_7270() {
        let base_doc = |actions: Value| -> Document {
            serde_json::from_value(json!({
                "schemaVersion": 39,
                "id": "d",
                "name": "ExtendedModes",
                "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["a"]}],
                "nodes": {
                    "a": {"id": "a", "kind": "frame", "width": 100., "height": 100.}
                },
                "designSystem": {
                    "collections": {
                        "base": {
                            "name": "Base",
                            "modes": ["Value", "Dark"],
                            "defaultMode": "Value"
                        },
                        "brand": {
                            "name": "Brand",
                            "modes": ["Value", "Dark", "BrandHighContrast"],
                            "defaultMode": "Value",
                            "extendsCollectionId": "base"
                        },
                        "sub": {
                            "name": "SubBrand",
                            "modes": ["Value", "SubOnly"],
                            "defaultMode": "Value",
                            "extendsCollectionId": "brand"
                        },
                        "other": {
                            "name": "Other",
                            "modes": ["Value", "OtherOnly"],
                            "defaultMode": "Value"
                        }
                    },
                    "variables": {
                        "accent": {
                            "name": "Accent",
                            "collection": "base",
                            "kind": "color",
                            "values": {"Value": "#112233", "Dark": "#223344"}
                        },
                        "count": {
                            "name": "Count",
                            "collection": "base",
                            "kind": "number",
                            "values": {"Value": 1, "Dark": 2}
                        },
                        "brandOnly": {
                            "name": "BrandOnly",
                            "collection": "brand",
                            "kind": "color",
                            "values": {"Value": "#abcdef", "Dark": "#123456", "BrandHighContrast": "#ffffff"}
                        }
                    },
                    "activeModes": {
                        "base": "Value",
                        "brand": "Value",
                        "sub": "Value",
                        "other": "Value"
                    },
                    "styles": {},
                    "libraries": {}
                },
                "prototype": {
                    "startNode": "a",
                    "interactions": {
                        "a": [{"trigger": "click", "actions": actions}]
                    }
                }
            }))
            .unwrap()
        };

        // Valid: extended-collection-exclusive modes via targetVariableSetId,
        // targetVariableSetKey, target + targetVariableData.modeId, multi-level
        // inheritance, and expression assignment.
        let valid = base_doc(json!([
            {
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "brand",
                "targetVariableModeId": "BrandHighContrast",
                "value": "#ff0000"
            },
            {
                "kind": "set-variable",
                "target": "accent",
                "targetVariableSetKey": "brand",
                "targetVariableData": {"modeId": "BrandHighContrast"},
                "value": "#00ff00"
            },
            {
                "kind": "set-variable",
                "targetVariable": "count",
                "targetVariableSetId": "sub",
                "targetVariableModeId": "SubOnly",
                "expression": {"kind": "literal", "value": 42}
            },
            {
                "kind": "set-variable",
                "targetVariableSetId": "brand",
                "targetVariableModeId": "BrandHighContrast"
            }
        ]));
        assert!(valid.validate().is_ok(), "{:?}", valid.validate());
        let encoded =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&valid).unwrap()).unwrap();
        let reopened = crate::binfmt::decode(&encoded).unwrap();
        assert_eq!(reopened.prototype, valid.prototype);
        assert!(reopened.validate().is_ok(), "{:?}", reopened.validate());

        // Invalid fail-closed cases must all be rejected with Unknown prototype variable mode.
        let invalid_cases = [
            // Extended-only mode without targetVariableSetId
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableModeId": "BrandHighContrast",
                "value": "#ff0000"
            }),
            // Nonexistent mode on valid extended collection
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "brand",
                "targetVariableModeId": "NonExistent",
                "value": "#ff0000"
            }),
            // Mode present on base but absent from extended collection `sub`
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "sub",
                "targetVariableModeId": "Dark",
                "value": "#ff0000"
            }),
            // Unrelated collection with its own exclusive mode
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "other",
                "targetVariableModeId": "OtherOnly",
                "value": "#ff0000"
            }),
            // Unrelated collection sharing the mode name "Value"
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "other",
                "targetVariableModeId": "Value",
                "value": "#ff0000"
            }),
            // Nonexistent targetVariableSetId
            json!({
                "kind": "set-variable",
                "targetVariable": "accent",
                "targetVariableSetId": "missing-col",
                "targetVariableModeId": "Value",
                "value": "#ff0000"
            }),
            // Parent collection targeted for a child-owned variable
            json!({
                "kind": "set-variable",
                "targetVariable": "brandOnly",
                "targetVariableSetId": "base",
                "targetVariableModeId": "Value",
                "value": "#ff0000"
            }),
            // Expression assignment targeting an unrelated collection via `target`
            json!({
                "kind": "set-variable",
                "target": "count",
                "targetVariableSetId": "other",
                "targetVariableModeId": "Value",
                "expression": {"kind": "literal", "value": 7}
            }),
        ];
        for (idx, action) in invalid_cases.into_iter().enumerate() {
            let doc = base_doc(json!([action]));
            assert_eq!(
                validate(&doc).unwrap_err(),
                "Unknown prototype variable mode",
                "case {idx} should fail closed"
            );
        }
    }

    #[test]
    fn issue_6673_touch_triggers_hover_delay_spring_velocity_scroll_align_and_scoped_mode() {
        assert_eq!(PrototypeTrigger::TouchDown.as_str(), "touch-down");
        assert_eq!(PrototypeTrigger::TouchUp.as_str(), "touch-up");
        assert_eq!(PrototypeTrigger::parse("touch-down"), Some(PrototypeTrigger::TouchDown));
        assert_eq!(PrototypeTrigger::parse("touch-up"), Some(PrototypeTrigger::TouchUp));

        let mut d: Document = serde_json::from_value(json!({
            "schemaVersion": 39,
            "id": "d-6673",
            "name": "Issue 6673 Schema",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["a", "o"]}],
            "nodes": {
                "a": {"id": "a", "kind": "frame", "width": 100., "height": 100.},
                "o": {"id": "o", "kind": "frame", "width": 100., "height": 100.}
            },
            "designSystem": {
                "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
                "variables": {"flag": {"name": "Flag", "collection": "theme", "kind": "boolean", "values": {"Light": false, "Dark": true}}}
            },
            "prototype": {
                "startNode": "a",
                "interactions": {
                    "a": [
                        {
                            "trigger": "touch-down",
                            "actions": [{
                                "kind": "navigate",
                                "target": "o",
                                "durationMs": 300,
                                "easingCurve": "custom-spring",
                                "springPreset": "custom",
                                "springParams": {"mass": 1.0, "stiffness": 200.0, "damping": 18.0, "initialVelocity": 15.0}
                            }]
                        },
                        {
                            "trigger": "touch-up",
                            "actions": [{
                                "kind": "scroll-to",
                                "target": "o",
                                "alignX": "center",
                                "alignY": "end"
                            }]
                        },
                        {
                            "trigger": "hover",
                            "delayMs": 250.0,
                            "actions": [{
                                "kind": "set-variable",
                                "targetVariableSetId": "theme",
                                "targetVariableModeId": "Dark",
                                "targetNodeId": "o"
                            }]
                        },
                        {
                            "trigger": "leave",
                            "delayMs": 120,
                            "actions": [{
                                "kind": "set-variable",
                                "targetVariableSetId": "theme",
                                "targetVariableModeId": "Light"
                            }]
                        }
                    ]
                }
            }
        }))
        .unwrap();
        assert!(validate(&d).is_ok(), "{:?}", validate(&d));
        let roundtrip: Document = serde_json::from_str(&serde_json::to_string(&d).unwrap()).unwrap();
        assert_eq!(roundtrip.prototype, d.prototype);
        assert_eq!(roundtrip.prototype.as_ref().unwrap().interactions["a"][2].delay_ms, 250);
        assert_eq!(
            roundtrip.prototype.as_ref().unwrap().interactions["a"][1].actions[0].align_x,
            Some(ScrollAlign::Center)
        );
        assert_eq!(
            roundtrip.prototype.as_ref().unwrap().interactions["a"][1].actions[0].align_y,
            Some(ScrollAlign::End)
        );

        // Touch triggers require schema 37
        let mut old_schema = d.clone();
        old_schema.schema_version = 36;
        assert!(validate(&old_schema).unwrap_err().contains("schema 37"));

        // Negative delayMs fails closed on deserialization
        assert!(serde_json::from_value::<Interaction>(json!({
            "trigger": "hover",
            "delayMs": -10,
            "actions": [{"kind": "back"}]
        })).is_err());

        // Non-finite or out-of-range initialVelocity fails closed
        let mut bad_vel = d.clone();
        bad_vel.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[0].actions[0]
            .spring_params.as_mut().unwrap().initial_velocity = Some(f64::NAN);
        assert_eq!(validate(&bad_vel).unwrap_err(), "Invalid prototype spring parameters");

        // alignX on non-scroll-to fails closed
        let mut bad_align = d.clone();
        bad_align.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[0].actions[0]
            .align_x = Some(ScrollAlign::Start);
        assert_eq!(
            validate(&bad_align).unwrap_err(),
            "Prototype scroll alignment requires scroll-to action"
        );

        // Missing targetNodeId on SetVariableMode fails closed
        let mut bad_node = d.clone();
        bad_node.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[2].actions[0]
            .target_node_id = Some("missing-node".into());
        assert_eq!(validate(&bad_node).unwrap_err(), "Missing prototype target node");

        // targetNodeId on ordinary variable assignment fails closed
        d.prototype.as_mut().unwrap().interactions.get_mut("a").unwrap()[3].actions[0] =
            serde_json::from_value(json!({
                "kind": "set-variable",
                "target": "flag",
                "value": true,
                "targetNodeId": "o"
            }))
            .unwrap();
        assert_eq!(
            validate(&d).unwrap_err(),
            "Prototype targetNodeId requires a set-variable mode action"
        );
    }
}
