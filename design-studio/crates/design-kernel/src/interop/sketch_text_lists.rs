//! Bidirectional native macOS Sketch `NSTextList` (`paragraphStyle.textLists`)
//! conversion for bullet, ordered, and checklist text styles (#7422).
use crate::font::{TextParagraph, TextStyle};
use crate::scene::Node;
use serde_json::{Map, Value, json};

/// Lossy notice emitted when Figma/Futureox checklist semantics are exported as
/// static ballot-box `NSTextList` markers in native `.sketch`.
pub(super) const CHECKLIST_LOSSY_NOTE: &str = "text-checklist-approximated-as-bullet-list";

const UNCHECKED_MARKER: &str = "\u{2610}";
const CHECKED_MARKER: &str = "\u{2611}";
const MAX_LIST_AFFIX_CHARS: usize = 32;
const MAX_LIST_BULLET_CHARS: usize = 8;
const MAX_SKETCH_LIST_START: u32 = 999_999;
const MAX_PARAGRAPH_LIST_START: u32 = 100_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ParsedSketchTextList {
    pub kind: &'static str,
    pub level: Option<u8>,
    pub number_style: &'static str,
    pub prefix: String,
    pub suffix: String,
    pub bullet: String,
    pub start: Option<u32>,
    pub paragraph_start: Option<u32>,
    pub checklist_checked: Option<bool>,
}

fn valid_affix(value: &str) -> bool {
    value.chars().count() <= MAX_LIST_AFFIX_CHARS && !value.chars().any(char::is_control)
}

fn valid_bullet(value: &str) -> bool {
    let count = value.chars().count();
    (1..=MAX_LIST_BULLET_CHARS).contains(&count) && !value.chars().any(char::is_control)
}

fn ordered_style_to_token(style: &str) -> &'static str {
    match style {
        "alpha-lower" => "{lower-alpha}",
        "alpha-upper" => "{upper-alpha}",
        "roman-lower" => "{lower-roman}",
        "roman-upper" => "{upper-roman}",
        _ => "{decimal}",
    }
}

fn bullet_to_token(bullet: &str) -> &str {
    match bullet {
        "" | "\u{2022}" => "{disc}",
        "\u{25E6}" => "{circle}",
        "\u{25AA}" => "{square}",
        "\u{25AB}" => "{box}",
        "\u{2713}" => "{check}",
        "\u{25C6}" => "{diamond}",
        "-" => "{hyphen}",
        other => other,
    }
}

enum MarkerToken {
    Ordered(&'static str),
    Bullet(&'static str),
}

fn classify_appkit_token(token: &str) -> Option<MarkerToken> {
    let lower = token.to_ascii_lowercase();
    match lower.as_str() {
        "decimal" => Some(MarkerToken::Ordered("decimal")),
        "lower-alpha" | "lower-latin" => Some(MarkerToken::Ordered("alpha-lower")),
        "upper-alpha" | "upper-latin" => Some(MarkerToken::Ordered("alpha-upper")),
        "lower-roman" => Some(MarkerToken::Ordered("roman-lower")),
        "upper-roman" => Some(MarkerToken::Ordered("roman-upper")),
        "decimal-leading-zero"
        | "lower-hexadecimal"
        | "upper-hexadecimal"
        | "octal"
        | "lower-greek"
        | "upper-greek"
        | "cjk-decimal"
        | "cjk-ideographic"
        | "hiragana"
        | "katakana"
        | "hiragana-iroha"
        | "katakana-iroha"
        | "currency"
        | "armenian"
        | "georgian"
        | "hebrew"
        | "arabic-indic" => Some(MarkerToken::Ordered("")),
        "disc" => Some(MarkerToken::Bullet("")),
        "circle" => Some(MarkerToken::Bullet("\u{25E6}")),
        "square" => Some(MarkerToken::Bullet("\u{25AA}")),
        "box" => Some(MarkerToken::Bullet("\u{25AB}")),
        "check" => Some(MarkerToken::Bullet("\u{2713}")),
        "diamond" => Some(MarkerToken::Bullet("\u{25C6}")),
        "hyphen" => Some(MarkerToken::Bullet("-")),
        other
            if other.contains("decimal")
                || other.contains("alpha")
                || other.contains("roman")
                || other.contains("cjk")
                || other.contains("ideograph")
                || other.contains("currency") =>
        {
            Some(MarkerToken::Ordered(""))
        }
        _ => None,
    }
}

fn find_recognized_token(marker: &str) -> Option<(usize, usize, MarkerToken)> {
    let mut scan = 0usize;
    while let Some(rel_open) = marker[scan..].find('{') {
        let open = scan + rel_open;
        let Some(rel_close) = marker[open + 1..].find('}') else {
            break;
        };
        let close = open + 1 + rel_close;
        if let Some(kind) = classify_appkit_token(&marker[open + 1..close]) {
            return Some((open, close + 1, kind));
        }
        scan = open + 1;
    }
    None
}

fn parse_starting_item_number(entry: &Value) -> (Option<u32>, Option<u32>) {
    let Some(raw) = entry.get("startingItemNumber").and_then(Value::as_i64) else {
        return (None, None);
    };
    let Ok(num) = u32::try_from(raw) else {
        return (None, None);
    };
    if !(2..=MAX_SKETCH_LIST_START).contains(&num) {
        return (None, None);
    }
    let paragraph_start = (num <= MAX_PARAGRAPH_LIST_START).then_some(num);
    (Some(num), paragraph_start)
}

/// Parse macOS Sketch `paragraphStyle.textLists` into kernel list semantics,
/// preserving numbering style, affixes, custom bullet, `startingItemNumber`,
/// and checklist markers.
pub(super) fn parse_native_text_list(paragraph: &Value) -> Option<ParsedSketchTextList> {
    let lists = paragraph.get("textLists")?.as_array()?;
    if lists.is_empty() {
        return None;
    }
    let level_raw = (lists.len().saturating_sub(1).min(4)) as u8;
    let level = (level_raw > 0).then_some(level_raw);
    let active = lists
        .iter()
        .rev()
        .find(|entry| entry.get("markerFormat").and_then(Value::as_str).is_some())
        .or_else(|| lists.last())?;
    let marker = active
        .get("markerFormat")
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut parsed = ParsedSketchTextList {
        kind: "bullet",
        level,
        number_style: "",
        prefix: String::new(),
        suffix: String::new(),
        bullet: String::new(),
        start: None,
        paragraph_start: None,
        checklist_checked: None,
    };

    if let Some((tok_start, tok_end, token)) = find_recognized_token(marker) {
        let raw_prefix = &marker[..tok_start];
        let raw_suffix = &marker[tok_end..];
        if !raw_prefix.is_empty() && valid_affix(raw_prefix) {
            parsed.prefix = raw_prefix.to_owned();
        }
        match token {
            MarkerToken::Ordered(number_style) => {
                parsed.kind = "ordered";
                parsed.number_style = number_style;
                if !raw_suffix.is_empty() && raw_suffix != "." && valid_affix(raw_suffix) {
                    parsed.suffix = raw_suffix.to_owned();
                }
                let (start, para_start) = parse_starting_item_number(active);
                parsed.start = start;
                parsed.paragraph_start = para_start;
            }
            MarkerToken::Bullet(bullet) => {
                parsed.kind = "bullet";
                parsed.bullet = bullet.to_owned();
                if !raw_suffix.is_empty() && valid_affix(raw_suffix) {
                    parsed.suffix = raw_suffix.to_owned();
                }
            }
        }
        return Some(parsed);
    }

    if marker == UNCHECKED_MARKER {
        parsed.kind = "checklist";
        parsed.checklist_checked = Some(false);
        return Some(parsed);
    }
    if marker == CHECKED_MARKER {
        parsed.kind = "checklist";
        parsed.checklist_checked = Some(true);
        return Some(parsed);
    }

    // Legacy / custom literal bullet marker without an AppKit `{token}`.
    if !marker.is_empty() && !marker.chars().any(char::is_control) {
        let char_count = marker.chars().count();
        if valid_bullet(marker) {
            parsed.bullet = marker.to_owned();
        } else if char_count <= MAX_LIST_BULLET_CHARS + MAX_LIST_AFFIX_CHARS {
            let split_byte = marker
                .char_indices()
                .nth(MAX_LIST_BULLET_CHARS)
                .map_or(marker.len(), |(idx, _)| idx);
            let head = &marker[..split_byte];
            let tail = &marker[split_byte..];
            if valid_bullet(head) && valid_affix(tail) {
                parsed.bullet = head.to_owned();
                parsed.suffix = tail.to_owned();
            }
        }
    }
    Some(parsed)
}

pub(super) fn apply_native_list_to_style(para: &Value, style: &mut TextStyle) {
    let Some(parsed) = parse_native_text_list(para) else {
        return;
    };
    style.list = parsed.kind.into();
    style.list_level = parsed.level;
    style.list_start_offset = None;
    style.is_first_line_of_list = None;
    style.list_start = if parsed.kind == "ordered" {
        parsed.start
    } else {
        None
    };
    style.list_number_style = if parsed.kind == "ordered" {
        parsed.number_style.into()
    } else {
        String::new()
    };
    style.list_bullet = if parsed.kind == "bullet" {
        parsed.bullet
    } else {
        String::new()
    };
    if matches!(parsed.kind, "bullet" | "ordered") {
        style.list_prefix = parsed.prefix;
        style.list_suffix = parsed.suffix;
    } else {
        style.list_prefix.clear();
        style.list_suffix.clear();
    }
    style.checklist_checked = if parsed.kind == "checklist" {
        parsed.checklist_checked
    } else {
        None
    };
}

pub(super) fn apply_native_list_to_paragraph(para: &Value, value: &mut TextParagraph) {
    let Some(parsed) = parse_native_text_list(para) else {
        return;
    };
    value.list = parsed.kind.into();
    value.list_level = parsed.level;
    value.list_start_offset = if parsed.kind == "ordered" {
        parsed.paragraph_start
    } else {
        None
    };
    value.checklist_checked = if parsed.kind == "checklist" {
        parsed.checklist_checked
    } else {
        None
    };
}

pub(super) fn apply_native_list_to_shared_style_json(para: &Value, style_json: &mut Value) {
    let Some(parsed) = parse_native_text_list(para) else {
        return;
    };
    style_json["list"] = json!(parsed.kind);
    if let Some(level) = parsed.level {
        style_json["listLevel"] = json!(level);
    }
    if parsed.kind == "ordered" {
        if !parsed.number_style.is_empty() {
            style_json["listNumberStyle"] = json!(parsed.number_style);
        }
        if let Some(start) = parsed.start {
            style_json["listStart"] = json!(start);
        }
    }
    if parsed.kind == "bullet" && !parsed.bullet.is_empty() {
        style_json["listBullet"] = json!(parsed.bullet);
    }
    if matches!(parsed.kind, "bullet" | "ordered") {
        if !parsed.prefix.is_empty() {
            style_json["listPrefix"] = json!(parsed.prefix);
        }
        if !parsed.suffix.is_empty() {
            style_json["listSuffix"] = json!(parsed.suffix);
        }
    }
    if parsed.kind == "checklist"
        && let Some(checked) = parsed.checklist_checked
    {
        style_json["checklistChecked"] = json!(checked);
    }
}

pub(super) fn paragraph_matches_style_list(p: &TextParagraph, style: &TextStyle) -> bool {
    let expected_start = style
        .list_start_offset
        .or(style.list_start)
        .filter(|&n| n <= MAX_PARAGRAPH_LIST_START);
    p.list == style.list
        && p.list_level == style.list_level
        && p.list_start_offset == expected_start
        && p.checklist_checked == style.checklist_checked
}

/// Write native macOS Sketch `paragraphStyle.textLists` from the layer's
/// `TextStyle` and optional per-run `TextParagraph`.
pub(super) fn apply_native_text_lists(
    para: &mut Map<String, Value>,
    style: Option<&TextStyle>,
    paragraph: Option<&TextParagraph>,
) {
    let style_level = style.and_then(|s| s.list_level);
    let (kind, level) = match paragraph {
        Some(p) if p.list == "none" => return,
        Some(p) if !p.list.is_empty() => (p.list.as_str(), p.list_level.or(style_level)),
        _ => (style.map(|s| s.list.as_str()).unwrap_or(""), style_level),
    };
    if !matches!(kind, "bullet" | "ordered" | "checklist") {
        return;
    }
    let same_kind = style.is_some_and(|s| s.list == kind);
    let (marker, starting_item_number) = match kind {
        "ordered" => {
            let token = if same_kind {
                style.map_or("{decimal}", |s| ordered_style_to_token(&s.list_number_style))
            } else {
                "{decimal}"
            };
            let prefix = if same_kind {
                style.map_or("", |s| s.list_prefix.as_str())
            } else {
                ""
            };
            let suffix = if same_kind {
                style
                    .map(|s| s.list_suffix.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(".")
            } else {
                "."
            };
            let explicit_para_start = paragraph.and_then(|p| p.list_start_offset);
            let start = if let Some(n) = explicit_para_start {
                let explicit_restart =
                    paragraph.and_then(|p| p.is_first_line_of_list) == Some(true);
                (n > 1 || (n == 1 && explicit_restart)).then_some(n)
            } else if same_kind {
                style
                    .and_then(|s| s.list_start_offset.or(s.list_start))
                    .filter(|&n| n > 1)
            } else {
                None
            };
            (format!("{prefix}{token}{suffix}"), start)
        }
        "bullet" => {
            let token = if same_kind {
                style.map_or("{disc}", |s| bullet_to_token(&s.list_bullet))
            } else {
                "{disc}"
            };
            let prefix = if same_kind {
                style.map_or("", |s| s.list_prefix.as_str())
            } else {
                ""
            };
            let suffix = if same_kind {
                style.map_or("", |s| s.list_suffix.as_str())
            } else {
                ""
            };
            (format!("{prefix}{token}{suffix}"), None)
        }
        "checklist" => {
            let checked = paragraph
                .and_then(|p| p.checklist_checked)
                .or_else(|| style.and_then(|s| s.checklist_checked))
                .unwrap_or(false);
            (
                if checked {
                    CHECKED_MARKER.to_owned()
                } else {
                    UNCHECKED_MARKER.to_owned()
                },
                None,
            )
        }
        _ => return,
    };

    let depth = usize::from(level.unwrap_or(0).min(4)) + 1;
    let lists: Vec<Value> = (0..depth)
        .map(|idx| {
            let mut entry = Map::new();
            entry.insert("_class".into(), json!("textList"));
            entry.insert("markerFormat".into(), json!(marker));
            entry.insert("listOptions".into(), json!(0));
            if idx + 1 == depth
                && let Some(start) = starting_item_number
            {
                entry.insert("startingItemNumber".into(), json!(start));
            }
            Value::Object(entry)
        })
        .collect();
    para.insert("textLists".into(), Value::Array(lists));
}

pub(super) fn note_style_list_lossy(style: &TextStyle, lossy: &mut Vec<String>) {
    if style.list == "checklist" {
        super::sketch_export::note_lossy(lossy, CHECKLIST_LOSSY_NOTE);
    }
}

pub(super) fn note_node_list_lossy(node: &Node, lossy: &mut Vec<String>) {
    let has_checklist = node
        .text_style
        .as_deref()
        .is_some_and(|s| s.list == "checklist")
        || node
            .text_runs
            .iter()
            .any(|run| run.paragraph.as_ref().is_some_and(|p| p.list == "checklist"));
    if has_checklist {
        super::sketch_export::note_lossy(lossy, CHECKLIST_LOSSY_NOTE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordered_nstextlist_roundtrips_all_styles_affixes_and_starts() {
        let cases = [
            ("decimal", "", "", Some(1), "{decimal}.", None),
            ("alpha-lower", "", ")", Some(2), "{lower-alpha})", Some(2)),
            ("alpha-upper", "(", ")", Some(3), "({upper-alpha})", Some(3)),
            ("roman-lower", "", "", Some(4), "{lower-roman}.", Some(4)),
            ("roman-upper", "[", "]", Some(10), "[{upper-roman}]", Some(10)),
        ];
        for (number_style, prefix, suffix, start, expected_format, expected_start) in cases {
            let mut style = TextStyle::default();
            style.list = "ordered".into();
            style.list_number_style = number_style.into();
            style.list_prefix = prefix.into();
            style.list_suffix = suffix.into();
            style.list_start = start;
            style.validate().expect("valid ordered style");

            let mut para = Map::new();
            apply_native_text_lists(&mut para, Some(&style), None);
            let lists = para["textLists"].as_array().expect("textLists");
            assert_eq!(lists.len(), 1);
            assert_eq!(lists[0]["markerFormat"], expected_format);
            assert_eq!(
                lists[0].get("startingItemNumber").and_then(Value::as_u64),
                expected_start.map(u64::from)
            );

            let mut imported = TextStyle::default();
            apply_native_list_to_style(&Value::Object(para), &mut imported);
            imported.validate().expect("valid imported ordered style");
            assert_eq!(imported.list, "ordered");
            assert_eq!(imported.list_number_style, number_style);
            assert_eq!(imported.list_prefix, prefix);
            assert_eq!(imported.list_suffix, suffix);
            assert_eq!(imported.list_start, expected_start);
        }
    }

    #[test]
    fn bullet_nstextlist_roundtrips_appkit_tokens_and_custom_literals() {
        let token_cases = [
            ("", "", "", "{disc}", ""),
            ("\u{25E6}", "", "", "{circle}", "\u{25E6}"),
            ("\u{25AA}", "[", "]", "[{square}]", "\u{25AA}"),
            ("\u{25AB}", "", "", "{box}", "\u{25AB}"),
            ("\u{2713}", "(", ")", "({check})", "\u{2713}"),
            ("\u{25C6}", "", ":", "{diamond}:", "\u{25C6}"),
            ("-", "[", "]", "[{hyphen}]", "-"),
        ];
        for (bullet, prefix, suffix, expected_format, expected_bullet) in token_cases {
            let mut style = TextStyle::default();
            style.list = "bullet".into();
            style.list_bullet = bullet.into();
            style.list_prefix = prefix.into();
            style.list_suffix = suffix.into();
            style.validate().expect("valid bullet style");

            let mut para = Map::new();
            apply_native_text_lists(&mut para, Some(&style), None);
            let lists = para["textLists"].as_array().expect("textLists");
            assert_eq!(lists[0]["markerFormat"], expected_format);

            let mut imported = TextStyle::default();
            apply_native_list_to_style(&Value::Object(para), &mut imported);
            imported.validate().expect("valid imported bullet style");
            assert_eq!(imported.list, "bullet");
            assert_eq!(imported.list_bullet, expected_bullet);
            assert_eq!(imported.list_prefix, prefix);
            assert_eq!(imported.list_suffix, suffix);
        }

        // Literal bullet with braces in prefix does not confuse token scan.
        let para_braces = json!({
            "textLists": [{"_class": "textList", "markerFormat": "{item} {decimal}.", "listOptions": 0}]
        });
        let parsed = parse_native_text_list(&para_braces).expect("parsed braces prefix");
        assert_eq!(parsed.kind, "ordered");
        assert_eq!(parsed.number_style, "decimal");
        assert_eq!(parsed.prefix, "{item} ");
        assert_eq!(parsed.suffix, "");

        // Overlong literal marker splits into bullet + suffix and validates cleanly.
        let para_long = json!({
            "textLists": [{"_class": "textList", "markerFormat": "IMPORTANT: ", "listOptions": 0}]
        });
        let mut imported_long = TextStyle::default();
        apply_native_list_to_style(&para_long, &mut imported_long);
        imported_long.validate().expect("valid overlong literal");
        assert_eq!(
            format!("{}{}", imported_long.list_bullet, imported_long.list_suffix),
            "IMPORTANT: "
        );
    }

    #[test]
    fn checklist_exports_ballot_markers_reports_lossy_and_sanitizes_bad_starts() {
        let mut style = TextStyle::default();
        style.list = "checklist".into();
        style.checklist_checked = Some(true);
        let mut para = Map::new();
        apply_native_text_lists(&mut para, Some(&style), None);
        assert_eq!(para["textLists"][0]["markerFormat"], "\u{2611}");

        let mut lossy = Vec::new();
        note_style_list_lossy(&style, &mut lossy);
        assert_eq!(lossy, vec![CHECKLIST_LOSSY_NOTE]);

        let mut imported = TextStyle::default();
        apply_native_list_to_style(&Value::Object(para), &mut imported);
        imported.validate().expect("valid imported checklist");
        assert_eq!(imported.list, "checklist");
        assert_eq!(imported.checklist_checked, Some(true));

        // Large Sketch start (200_000) fits TextStyle but stays out of TextParagraph (max 100_000).
        let big_start = json!({
            "textLists": [{"_class": "textList", "markerFormat": "{decimal}.", "startingItemNumber": 200_000, "listOptions": 0}]
        });
        let mut big_style = TextStyle::default();
        apply_native_list_to_style(&big_start, &mut big_style);
        big_style.validate().expect("valid big start style");
        assert_eq!(big_style.list_start, Some(200_000));

        let mut big_para = TextParagraph::default();
        apply_native_list_to_paragraph(&big_start, &mut big_para);
        big_para.validate().expect("valid big start paragraph");
        assert_eq!(big_para.list_start_offset, None);
        assert!(paragraph_matches_style_list(&big_para, &big_style));

        // Invalid / out-of-range startingItemNumber and control chars fail safely.
        let invalid = json!({
            "textLists": [{"_class": "textList", "markerFormat": "\x01{decimal}\x02", "startingItemNumber": -5, "listOptions": 0}]
        });
        let mut safe_style = TextStyle::default();
        apply_native_list_to_style(&invalid, &mut safe_style);
        safe_style.validate().expect("sanitized invalid marker");
        assert_eq!(safe_style.list, "ordered");
        assert_eq!(safe_style.list_start, None);
        assert!(safe_style.list_prefix.is_empty());
        assert!(safe_style.list_suffix.is_empty());
    }
}
