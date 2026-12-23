use super::{Node, SizeMode, Sizing, resize, text_anchor_factor, would_resize_noop};
use crate::font::TextStyle;
use crate::text_path::TextPath;
use std::hint::black_box;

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

// `text_anchor_factor`, `resize` and `would_resize_noop` as main had them at
// 50df0c585, verbatim apart from visibility. The differential test below
// compares them with the current implementations, which run the UAX#9 pass
// only when a start/end anchor reads it and the width delta is non-zero.
mod origin_main {
    use crate::layout::{Node, SizeMode};
    pub fn text_anchor_factor(n: &Node) -> f64 {
        let Some(style) = &n.text_style else {
            return 0.;
        };
        if style.writing_mode == "vertical" {
            return 0.;
        }
        let rtl = style.direction == "rtl"
            || (style.direction == "auto"
                && unicode_bidi::BidiInfo::new(&n.text, None)
                    .paragraphs
                    .first()
                    .is_some_and(|paragraph| paragraph.level.is_rtl()));
        match style.align.as_str() {
            "center" => 0.5,
            "end" if !rtl => 1.,
            "start" if rtl => 1.,
            _ => 0.,
        }
    }
    pub fn resize(n: &mut Node, width: f64, height: f64) {
        let s = n.sizing_value();
        let w = width.clamp(s.min_width, s.max_width);
        let h = height.clamp(s.min_height, s.max_height);
        let shift = if n.kind == "text" && n.text_path.is_none() && s.width == SizeMode::Hug {
            (n.width - w) * text_anchor_factor(n)
        } else {
            0.
        };
        crate::mutation::resize(n, w, h);
        if shift != 0. {
            n.transform.0[4] += n.transform.0[0] * shift;
            n.transform.0[5] += n.transform.0[1] * shift;
        }
    }
    pub fn would_resize_noop(n: &Node, width: f64, height: f64) -> bool {
        let s = n.sizing_value();
        let w = width.clamp(s.min_width, s.max_width);
        let h = height.clamp(s.min_height, s.max_height);
        let shift = if n.kind == "text" && n.text_path.is_none() && s.width == SizeMode::Hug {
            (n.width - w) * text_anchor_factor(n)
        } else {
            0.
        };
        shift == 0.
            && w.is_finite()
            && h.is_finite()
            && w > 0.
            && h > 0.
            && w.to_bits() == n.width.to_bits()
            && h.to_bits() == n.height.to_bits()
    }
}

const ALIGNS: [&str; 10] = [
    "start", "center", "end", "left", "right", "justify", "", "Start", "top", "end ",
];
const DIRECTIONS: [&str; 7] = ["auto", "ltr", "rtl", "", "RTL", "auto ", "Auto"];
const WRITING_MODES: [&str; 5] = ["horizontal", "vertical", "", "Vertical", "horizontal "];
const DEFAULT_TRANSFORM: [f64; 6] = [1.5, -0.25, 0.75, 2., 10., -3.];
const TRANSFORMS: [[f64; 6]; 6] = [
    [1., 0., 0., 1., 0., 0.],
    [1.5, -0.25, 0.75, 2., 10., -3.],
    [-1., 0., 0., -1., 5., 5.],
    [0., 0., 0., 0., -0., 0.],
    [1e300, 1e-300, -1e-300, 1., 1e-310, 3.],
    [
        0.7071067811865476,
        0.7071067811865476,
        -0.7071067811865476,
        0.7071067811865476,
        0.,
        0.,
    ],
];
const MIN: f64 = 0.01;
const MAX: f64 = 1e7;

// Empty, LTR, RTL, mixed with numbers and punctuation, CJK, emoji with
// combining marks, paragraph and line separators, bidi controls, unassigned
// code points, Arabic digits, and embeddings nested past the explicit depth.
fn texts() -> Vec<String> {
    let mut texts: Vec<String> = [
        "",
        " ",
        "Label",
        "Hello, world!",
        "אב",
        "مرحبا بالعالم",
        "123 אב",
        "123 中文",
        "אב\nAB",
        "AB\nאב",
        "מחיר 12.50 ₪ — לחץ כאן",
        "السعر 12.50 $ — اضغط هنا",
        "RTL text 123 and אב end",
        "中文 AB",
        "日本語のテキスト123",
        "한국어 텍스트",
        "👨‍👩‍👧‍👦 e\u{301}cla\u{301}ir 🇮🇱🇵🇸",
        "a\u{301}\u{302}\u{303}b",
        "P1\u{2029}P2",
        "P1\u{2028}P2",
        "A\u{2029}אב",
        "אב\u{2029}A",
        "\u{2029}",
        "x\u{2029}\u{2029}\u{2029}y",
        "\u{200F}abc",
        "\u{200E}אב",
        "\u{2067}abc\u{2069} אב",
        "\u{2068}אב\u{2069} abc",
        "\u{202B}abc\u{202C}",
        "\u{202A}אב\u{202C}",
        "(אב) [abc] {12}",
        "(abc) אב",
        "\t\n\u{000B}\u{000C}\u{000D}",
        "\u{00A0}\u{3000}",
        "\u{0378}\u{FFFF}\u{10FFFF}",
        "﷽ ﷺ ٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹ ٣٫١٤",
        "אA",
        "اA",
        "Aא",
        "א 123 A",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    texts.extend([
        format!("{}1{}", "\u{202A}".repeat(63), "\u{202C}".repeat(63)),
        format!("{}1", "\u{202B}".repeat(63)),
        format!("{}x{}", "\u{2066}".repeat(70), "\u{2069}".repeat(70)),
        format!("{}א", "\u{2069}".repeat(10)),
        format!("{}1", "\u{202C}".repeat(10)),
        "\u{202A}\u{202B}".repeat(200),
    ]);
    texts
}

// The texts that also run through resize / would_resize_noop sweeps.
fn shift_texts() -> Vec<String> {
    let mut texts: Vec<String> = [
        "",
        "Label",
        "123 אב",
        "123 中文",
        "אב\nAB",
        "A\u{2029}אב",
        "א 123 A",
        "(אב) [abc] {12}",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    texts.extend([
        format!("{}1{}", "\u{202A}".repeat(63), "\u{202C}".repeat(63)),
        "👨‍👩‍👧‍👦 e\u{301}cla\u{301}ir 🇮🇱🇵🇸".into(),
    ]);
    texts
}

fn gate_texts() -> Vec<String> {
    vec![
        "Label".into(),
        "123 אב".into(),
        "אב\nAB".into(),
        "\u{2069}".repeat(10) + "א",
    ]
}

fn mixed_bidi(chars: usize) -> String {
    let pattern = [
        "מחיר ",
        "12.50",
        " ₪ — ",
        "click here ",
        "اضغط ",
        "٣٫١٤",
        " (",
        "ok",
        ") ",
        "中文",
        "🌐",
        " ",
    ];
    let mut text = String::new();
    let mut count = 0;
    while count < chars {
        for part in pattern {
            text.push_str(part);
            count += part.chars().count();
        }
    }
    text.chars().take(chars).collect()
}

// The width requested of resize / would_resize_noop, before and after the
// node's own min/max clamp, and the height requested.
#[derive(Clone, Copy)]
struct Delta {
    width: f64,
    arg: f64,
    min: f64,
    max: f64,
    height: f64,
    arg_h: f64,
    min_h: f64,
    max_h: f64,
}

fn delta(width: f64, arg: f64, min: f64, max: f64) -> Delta {
    Delta {
        width,
        arg,
        min,
        max,
        height: 40.,
        arg_h: 40.,
        min_h: MIN,
        max_h: MAX,
    }
}

// Width deltas of +0, -0, ±1e-12, ±1, NaN and ±inf, with clamps that bite
// and clamps that do not. NaN min/max would make clamp panic, as before.
fn deltas() -> Vec<(&'static str, Delta)> {
    let inside = delta(100., 100., MIN, MAX);
    vec![
        ("inside +0", inside),
        ("node -0, w +0 (delta -0)", delta(-0., 0., 0., 100.)),
        ("node -0, w -0 (delta +0)", delta(-0., -0., 0., 100.)),
        ("node +0, w -0 (delta +0)", delta(0., -0., 0., 100.)),
        ("min bites", delta(100., 50., 80., MAX)),
        ("max bites", delta(100., 500., MIN, 300.)),
        ("min bites to 0", delta(0.5, -10., 0., MAX)),
        ("+1e-12", delta(100.000000000001, 100., MIN, MAX)),
        ("-1e-12", delta(99.999999999999, 100., MIN, MAX)),
        ("+1", delta(101., 100., MIN, MAX)),
        ("-1", delta(99., 100., MIN, MAX)),
        ("NaN width", delta(f64::NAN, 100., MIN, MAX)),
        ("NaN arg", delta(100., f64::NAN, MIN, MAX)),
        ("+inf width", delta(f64::INFINITY, 100., MIN, MAX)),
        ("-inf width", delta(f64::NEG_INFINITY, 100., MIN, MAX)),
        ("+inf arg, max bites", delta(100., f64::INFINITY, MIN, 300.)),
        (
            "-inf arg, min bites",
            delta(100., f64::NEG_INFINITY, 80., MAX),
        ),
        (
            "inf width, inf arg (delta NaN)",
            delta(f64::INFINITY, f64::INFINITY, MIN, f64::INFINITY),
        ),
        ("max is +0", delta(100., 100., -1., 0.)),
        ("huge, min bites", delta(1e300, 1e-300, MIN, MAX)),
        ("tiny, min bites", delta(1e-300, 5e-324, MIN, MAX)),
        (
            "height max bites",
            Delta {
                arg_h: 500.,
                max_h: 100.,
                ..inside
            },
        ),
        (
            "height NaN arg",
            Delta {
                arg_h: f64::NAN,
                ..inside
            },
        ),
    ]
}

fn style(align: &str, direction: &str, writing_mode: &str) -> TextStyle {
    TextStyle {
        align: align.into(),
        direction: direction.into(),
        writing_mode: writing_mode.into(),
        ..Default::default()
    }
}

fn path_binding() -> Box<TextPath> {
    serde_json::from_value(serde_json::json!({
        "offset": 0.0, "normal": 0.0, "reverse": false,
        "network": {
            "vertices": [{"id": "a", "x": 0.0, "y": 0.0}, {"id": "b", "x": 100.0, "y": 0.0}],
            "edges": [{"id": "e", "from": "a", "to": "b"}]
        }
    }))
    .unwrap()
}

fn bare(kind: &str, text: &str, style: Option<TextStyle>, on_path: bool) -> Node {
    let mut node = crate::facet::sample_node("t", kind);
    node.text = text.into();
    node.text_style = style.map(Box::new);
    node.text_path = on_path.then(|| path_binding());
    node
}

// The `shift` expression of resize / would_resize_noop at 50df0c585.
fn origin_main_shift(n: &Node, w: f64) -> f64 {
    if n.kind == "text" && n.text_path.is_none() && n.sizing_ref().width == SizeMode::Hug {
        (n.width - w) * origin_main::text_anchor_factor(n)
    } else {
        0.
    }
}

// The `shift` expression now.
fn current_shift(n: &Node, w: f64) -> f64 {
    if n.kind == "text" && n.text_path.is_none() && n.sizing_ref().width == SizeMode::Hug {
        let delta = n.width - w;
        if delta == 0. {
            0.
        } else {
            delta * text_anchor_factor(n)
        }
    } else {
        0.
    }
}

fn bits(value: f64) -> String {
    format!("{value} [{:#018x}]", value.to_bits())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Tally {
    cases: usize,
    comparisons: usize,
    signed_zero: usize,
}

// One case: the anchor factor, the shift expression, would_resize_noop, and
// the node after resize, origin/main against the current code.
fn check(
    base: &Node,
    delta: &Delta,
    width_mode: Option<SizeMode>,
    transform: [f64; 6],
    label: &str,
    tally: &mut Tally,
    failures: &mut Vec<String>,
) {
    let mut node = base.clone();
    node.width = delta.width;
    node.height = delta.height;
    node.transform.0 = transform;
    node.sizing = width_mode.map(|width| Sizing {
        width,
        min_width: delta.min,
        max_width: delta.max,
        min_height: delta.min_h,
        max_height: delta.max_h,
        ..Default::default()
    });
    let mut fail = |what: &str, old: String, new: String| {
        failures.push(format!("{label}: {what} origin/main {old}, current {new}"));
    };

    tally.comparisons += 1;
    let old_factor = origin_main::text_anchor_factor(&node);
    let new_factor = text_anchor_factor(&node);
    if old_factor.to_bits() != new_factor.to_bits() {
        fail("text_anchor_factor", bits(old_factor), bits(new_factor));
    }

    let s = node.sizing_value();
    let w = delta.arg.clamp(s.min_width, s.max_width);
    let old_shift = origin_main_shift(&node, w);
    let new_shift = current_shift(&node, w);
    // The delta can be -0.0 only when the node width is -0.0 and the clamped
    // width +0.0. Where the shift expression applies at all, origin/main then
    // shifts by -0.0 (-0.0 times any finite factor) and the current code by
    // +0.0; no consumer of shift tells the two apart.
    let signed_zero = node.kind == "text"
        && node.text_path.is_none()
        && s.width == SizeMode::Hug
        && node.width.to_bits() == (-0f64).to_bits()
        && w.to_bits() == (0f64).to_bits();
    tally.comparisons += 1;
    if old_shift.to_bits() == new_shift.to_bits() {
        if signed_zero {
            fail("expected a -0.0 shift", bits(old_shift), bits(new_shift));
        }
    } else if signed_zero && old_shift == 0. && new_shift == 0. {
        tally.signed_zero += 1;
    } else {
        fail("shift", bits(old_shift), bits(new_shift));
    }

    tally.comparisons += 1;
    let old_noop = origin_main::would_resize_noop(&node, delta.arg, delta.arg_h);
    let new_noop = would_resize_noop(&node, delta.arg, delta.arg_h);
    if old_noop != new_noop {
        fail(
            "would_resize_noop",
            old_noop.to_string(),
            new_noop.to_string(),
        );
    }

    let mut old = node.clone();
    origin_main::resize(&mut old, delta.arg, delta.arg_h);
    let mut new = node.clone();
    resize(&mut new, delta.arg, delta.arg_h);
    for (what, old, new) in [
        ("width", old.width, new.width),
        ("height", old.height, new.height),
        ("transform[0]", old.transform.0[0], new.transform.0[0]),
        ("transform[1]", old.transform.0[1], new.transform.0[1]),
        ("transform[2]", old.transform.0[2], new.transform.0[2]),
        ("transform[3]", old.transform.0[3], new.transform.0[3]),
        ("transform[4]", old.transform.0[4], new.transform.0[4]),
        ("transform[5]", old.transform.0[5], new.transform.0[5]),
    ] {
        tally.comparisons += 1;
        if old.to_bits() != new.to_bits() {
            fail(what, bits(old), bits(new));
        }
    }
    tally.cases += 1;
}

#[test]
fn anchor_factor_shift_resize_and_noop_match_origin_main_bits() {
    let texts = texts();
    let shift_texts = shift_texts();
    let gate_texts = gate_texts();
    let deltas = deltas();
    let width_modes = [
        None,
        Some(SizeMode::Fixed),
        Some(SizeMode::Hug),
        Some(SizeMode::Fill),
    ];
    let inside = delta(100., 100., MIN, MAX);
    let mut tally = Tally::default();
    let mut failures = Vec::new();

    // 1. Every text style over every text, as hug text on its own box.
    for (index, text) in texts.iter().enumerate() {
        let text_label = format!("text #{index} {:?}", text.escape_default());
        check(
            &bare("text", text, None, false),
            &inside,
            Some(SizeMode::Hug),
            DEFAULT_TRANSFORM,
            &format!("{text_label}, no text style"),
            &mut tally,
            &mut failures,
        );
        for align in ALIGNS {
            for direction in DIRECTIONS {
                for writing in WRITING_MODES {
                    let label = format!("{text_label}, {align:?}/{direction:?}/{writing:?}");
                    check(
                        &bare("text", text, Some(style(align, direction, writing)), false),
                        &inside,
                        Some(SizeMode::Hug),
                        DEFAULT_TRANSFORM,
                        &label,
                        &mut tally,
                        &mut failures,
                    );
                }
            }
        }
    }
    // Long mixed text, where one UAX#9 pass is itself the cost.
    for chars in [40usize, 400, 4000] {
        let text = mixed_bidi(chars);
        for align in ALIGNS {
            for direction in DIRECTIONS {
                for writing in WRITING_MODES {
                    let label = format!("{chars} chars, {align:?}/{direction:?}/{writing:?}");
                    check(
                        &bare("text", &text, Some(style(align, direction, writing)), false),
                        &inside,
                        Some(SizeMode::Hug),
                        DEFAULT_TRANSFORM,
                        &label,
                        &mut tally,
                        &mut failures,
                    );
                }
            }
        }
    }

    // 2. Every text style over every width delta, as hug text.
    for (index, text) in shift_texts.iter().enumerate() {
        for align in ALIGNS {
            for direction in DIRECTIONS {
                for writing in ["horizontal", "vertical"] {
                    for (delta_name, delta) in &deltas {
                        let label = format!(
                            "shift text #{index}, {align:?}/{direction:?}/{writing:?}, {delta_name}"
                        );
                        check(
                            &bare("text", text, Some(style(align, direction, writing)), false),
                            delta,
                            Some(SizeMode::Hug),
                            DEFAULT_TRANSFORM,
                            &label,
                            &mut tally,
                            &mut failures,
                        );
                    }
                }
            }
        }
    }

    // 3. The gates in front of the anchor: node kind, text path, width mode.
    for (index, text) in gate_texts.iter().enumerate() {
        for align in ["start", "center", "end"] {
            for direction in ["auto", "rtl"] {
                for kind in ["text", "rectangle"] {
                    for on_path in [false, true] {
                        for (mode_name, mode) in [
                            ("unsized", None),
                            ("fixed", Some(SizeMode::Fixed)),
                            ("hug", Some(SizeMode::Hug)),
                            ("fill", Some(SizeMode::Fill)),
                        ] {
                            for (delta_name, delta) in &deltas {
                                let label = format!(
                                    "gate text #{index}, {align:?}/{direction:?}, {kind:?}, path {on_path}, {mode_name}, {delta_name}"
                                );
                                check(
                                    &bare(
                                        kind,
                                        text,
                                        Some(style(align, direction, "horizontal")),
                                        on_path,
                                    ),
                                    delta,
                                    mode,
                                    DEFAULT_TRANSFORM,
                                    &label,
                                    &mut tally,
                                    &mut failures,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    // 4. Transforms the shift is applied to, including the identity, where
    // a non-zero shift lands bit-exact in the translation.
    for (index, text) in gate_texts.iter().enumerate() {
        for align in ["start", "center", "end"] {
            for direction in ["auto", "rtl", "ltr"] {
                for (transform_index, transform) in TRANSFORMS.into_iter().enumerate() {
                    for (delta_name, delta) in &deltas {
                        let label = format!(
                            "transform text #{index}, {align:?}/{direction:?}, transform #{transform_index}, {delta_name}"
                        );
                        check(
                            &bare(
                                "text",
                                text,
                                Some(style(align, direction, "horizontal")),
                                false,
                            ),
                            delta,
                            Some(SizeMode::Hug),
                            transform,
                            &label,
                            &mut tally,
                            &mut failures,
                        );
                    }
                }
            }
        }
    }

    let long_styles = 3 * ALIGNS.len() * DIRECTIONS.len() * WRITING_MODES.len();
    let expected_cases = texts.len() * (1 + ALIGNS.len() * DIRECTIONS.len() * WRITING_MODES.len())
        + long_styles
        + shift_texts.len() * ALIGNS.len() * DIRECTIONS.len() * 2 * deltas.len()
        + gate_texts.len() * 3 * 2 * 2 * 2 * width_modes.len() * deltas.len()
        + gate_texts.len() * 3 * 3 * TRANSFORMS.len() * deltas.len();
    assert_eq!(
        failures,
        Vec::<String>::new(),
        "{} comparisons differ across {} cases; first: {:?}",
        failures.len(),
        tally.cases,
        failures.first()
    );
    assert_eq!(tally.cases, expected_cases);
    // Eleven comparisons per case: the factor, the shift, the noop test, the
    // resized width, height and six transform components.
    assert_eq!(tally.comparisons, 11 * expected_cases);
    println!(
        "differential: {} cases, {} comparisons, {} signed-zero shifts (delta -0.0, origin/main -0.0 vs current +0.0)",
        tally.cases, tally.comparisons, tally.signed_zero
    );
}

fn hug_text(text: &str, align: &str, direction: &str) -> Node {
    let mut node = bare(
        "text",
        text,
        Some(style(align, direction, "horizontal")),
        false,
    );
    node.sizing = Some(Sizing {
        width: SizeMode::Hug,
        height: SizeMode::Hug,
        ..Default::default()
    });
    node
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(f64::total_cmp);
    let mid = values.len() / 2;
    if values.len() % 2 == 0 {
        (values[mid - 1] + values[mid]) / 2.
    } else {
        values[mid]
    }
}

// Times one call of each side per round, alternating which side goes first.
fn paired<R: Copy>(
    rounds: usize,
    inner: usize,
    mut origin: impl FnMut(usize) -> R,
    mut current: impl FnMut(usize) -> R,
) -> (Vec<f64>, Vec<f64>) {
    let time = |side: &mut dyn FnMut(usize) -> R| -> f64 {
        let start = std::time::Instant::now();
        black_box(side(inner));
        start.elapsed().as_nanos() as f64 / inner as f64
    };
    let mut old = Vec::with_capacity(rounds);
    let mut new = Vec::with_capacity(rounds);
    // Three untimed rounds warm both sides.
    for round in 0..rounds + 3 {
        let (old_ns, new_ns) = if round % 2 == 0 {
            let old_ns = time(&mut origin);
            (old_ns, time(&mut current))
        } else {
            let new_ns = time(&mut current);
            (time(&mut origin), new_ns)
        };
        if round >= 3 {
            old.push(old_ns);
            new.push(new_ns);
        }
    }
    (old, new)
}

fn report(name: &str, mut old: Vec<f64>, mut new: Vec<f64>) {
    // Round-paired, so count the wins before median() reorders the values.
    let wins = old.iter().zip(&new).filter(|(old, new)| new < old).count();
    let old_min = old.iter().copied().fold(f64::INFINITY, f64::min);
    let new_min = new.iter().copied().fold(f64::INFINITY, f64::min);
    let old_median = median(&mut old);
    let new_median = median(&mut new);
    let rounds = old.len();
    let median_ratio = old_median / new_median;
    let min_ratio = old_min / new_min;
    println!(
        "bench {name}: rounds {rounds} | origin/main min {old_min:.1} median {old_median:.1} | current min {new_min:.1} median {new_median:.1} ns/call | median ratio {median_ratio:.2}x min ratio {min_ratio:.2}x | current faster in {wins}/{rounds} rounds"
    );
}

fn label_text(index: usize) -> String {
    [
        "Button",
        "כפתור",
        "زر",
        "לחץ כאן 12",
        "Sign in →",
        "חדשות",
        "Settings",
    ][index % 7]
        .into()
}

fn resolve_doc(texts: &[String]) -> crate::scene::Document {
    use std::collections::BTreeMap;
    let mut doc = crate::scene::Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        // The newest gated feature, so no schema gate fires in changes().
        schema_version: crate::scene::TEXT_BASELINE_OFFSET_SCHEMA,
        color_management: None,
        raster_profile: None,
        id: "d".into(),
        name: "d".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let mut children = Vec::with_capacity(texts.len());
    for (index, text) in texts.iter().enumerate() {
        let id = format!("t{index}");
        let mut node = hug_text(text, "start", "auto");
        node.id = id.clone();
        doc.nodes.insert(id.clone(), node);
        children.push(id);
    }
    doc.pages.push(crate::scene::Page {
        guides: vec![],
        id: "p".into(),
        name: "P".into(),
        children,
        background: "#ffffff".into(),
        variable_modes: Default::default(),
    });
    doc
}

// Local measurement, not an acceptance number. Run explicitly:
//   cargo test -p futureox-design-kernel --lib \
//     layout::text_anchor_direction_tests::bench -- --ignored --nocapture
// The two halves answer different questions. (a) times the origin/main copies
// against the current functions in one process, alternating, so it is paired.
// (b) times a whole layout resolve with the real font engine, which only
// reaches the current functions; compare it across two builds of this test.
// A report of "resolve failed" or "changes failed" means the synthetic
// document was not accepted, and that number is missing, not zero.
#[test]
#[ignore = "local measurement, not an acceptance number"]
fn bench_zero_delta_anchor_shift() {
    let rounds = 24;
    // (a) The layout replay on its own box: would_resize_noop then resize,
    // both with a zero width delta.
    for chars in [40usize, 400, 4000] {
        let text = mixed_bidi(chars);
        let inner = (400_000 / chars).max(100);
        for (align, direction) in [("start", "auto"), ("center", "auto")] {
            let node = hug_text(&text, align, direction);
            let (old, new) = paired(
                rounds,
                inner,
                |inner| {
                    let mut node = node.clone();
                    for _ in 0..inner {
                        let (width, height) = (node.width, node.height);
                        if !origin_main::would_resize_noop(&node, width, height) {
                            unreachable!("zero delta is a noop");
                        }
                        origin_main::resize(&mut node, width, height);
                    }
                    node.width
                },
                |inner| {
                    let mut node = node.clone();
                    for _ in 0..inner {
                        let (width, height) = (node.width, node.height);
                        if !would_resize_noop(&node, width, height) {
                            unreachable!("zero delta is a noop");
                        }
                        resize(&mut node, width, height);
                    }
                    node.width
                },
            );
            report(&format!("(a) {chars} chars, {align}/{direction}"), old, new);
        }
    }

    // (b) A whole layout resolve over 2,000 hug text nodes, measured by the
    // real font engine with a bundled face, loaded as the font tests load it.
    let mut fonts = crate::font::Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/dejavu/DejaVuSans.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    let labels: Vec<String> = (0..2000).map(label_text).collect();
    let paragraphs: Vec<String> = (0..2000).map(|_| mixed_bidi(400)).collect();
    let mixed: Vec<String> = (0..2000)
        .map(|index| {
            if index % 2 == 0 {
                label_text(index)
            } else {
                mixed_bidi(400)
            }
        })
        .collect();
    let resolve_rounds = 10;
    for (name, texts) in [
        ("2,000 labels", &labels),
        ("2,000 x 400-char paragraphs", &paragraphs),
        ("1,000 labels + 1,000 x 400-char paragraphs", &mixed),
    ] {
        let doc = resolve_doc(texts);
        let json = serde_json::to_string(&doc).unwrap();
        let mut resolve_ms = Vec::with_capacity(resolve_rounds);
        let mut changes_ms = Vec::with_capacity(resolve_rounds);
        let mut changes_error = None;
        for round in 0..=resolve_rounds {
            let mut copy = doc.clone();
            let start = std::time::Instant::now();
            if let Err(error) = super::resolve(&mut copy, &fonts) {
                println!("bench (b) {name}: resolve failed: {error}");
                return;
            }
            let resolved = start.elapsed().as_secs_f64() * 1e3;
            black_box(&copy);
            let start = std::time::Instant::now();
            let changed = super::changes(&json, &fonts);
            let change = start.elapsed().as_secs_f64() * 1e3;
            match &changed {
                Ok(changed) => {
                    black_box(changed.len());
                }
                Err(error) => changes_error = Some(error.clone()),
            }
            // The first round also pays one-time font and allocator warm-up.
            if round > 0 {
                resolve_ms.push(resolved);
                if changed.is_ok() {
                    changes_ms.push(change);
                }
            }
        }
        let min = |values: &[f64]| values.iter().copied().fold(f64::INFINITY, f64::min);
        let mut sorted = resolve_ms.clone();
        let resolve_median = median(&mut sorted);
        let changes = if changes_ms.is_empty() {
            format!("changes failed: {changes_error:?}")
        } else {
            let mut sorted = changes_ms.clone();
            format!(
                "changes {} rounds min {:.3} median {:.3} ms",
                changes_ms.len(),
                min(&changes_ms),
                median(&mut sorted)
            )
        };
        println!(
            "bench (b) {name} (json {} bytes): resolve {} rounds min {:.3} median {:.3} ms | {changes} | per resolve round: [{}]",
            json.len(),
            resolve_ms.len(),
            min(&resolve_ms),
            resolve_median,
            resolve_ms
                .iter()
                .map(|ms| format!("{ms:.3}"))
                .collect::<Vec<_>>()
                .join(" ")
        );
    }
}
