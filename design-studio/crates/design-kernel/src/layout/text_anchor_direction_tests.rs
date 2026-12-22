use super::{Node, text_anchor_factor};

#[test]
fn anchor_direction_uses_the_same_first_bidi_paragraph_rule_as_font_layout() {
    for (align, direction, text, expected) in [
        ("center", "auto", "中文 AB", 0.5),
        ("start", "ltr", "אב", 0.),
        ("end", "ltr", "中文 AB", 1.),
        ("start", "rtl", "中文 AB", 1.),
        ("end", "rtl", "中文 AB", 0.),
        ("start", "auto", "123 אב", 1.),
        ("end", "auto", "123 אב", 0.),
        ("start", "auto", "123 中文", 0.),
        ("end", "auto", "123 中文", 1.),
        ("start", "auto", "אב\nAB", 1.),
        ("start", "auto", "AB\nאב", 0.),
        ("start", "auto", "", 0.),
    ] {
        let node: Node = serde_json::from_value(serde_json::json!({
            "id":"text", "kind":"text", "text":text,"width":100,"height":40,
            "textStyle":{"align":align,"direction":direction}
        }))
        .unwrap();
        assert_eq!(
            text_anchor_factor(&node),
            expected,
            "{align}/{direction}/{text}"
        );
    }
}
