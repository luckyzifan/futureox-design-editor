//! Sketch's Markdown-like text override syntax: `*bold*` / `**bold**`,
//! `_italic_` / `__italic__` and `[underline]`. Markers are parsed into the
//! plain displayed string plus local text runs; export reconstructs markup so a
//! native Sketch round trip keeps the formatting.

use crate::font::TextRun;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Style {
    bold: bool,
    italic: bool,
    underline: bool,
}

pub(crate) struct ParsedSketchTextOverride {
    pub text: String,
    pub runs: Vec<TextRun>,
}

fn is_markup_char(ch: char) -> bool {
    matches!(ch, '*' | '_' | '[' | ']' | '\\')
}

fn is_alnum(ch: Option<char>) -> bool {
    ch.is_some_and(char::is_alphanumeric)
}

struct Parser<'a> {
    chars: &'a [char],
    escaped: Vec<bool>,
    next_star: Vec<usize>,
    next_under: Vec<usize>,
    next_close: Vec<usize>,
    next_double_star: Vec<usize>,
    next_double_under: Vec<usize>,
    segments: Vec<(String, Style)>,
}

impl<'a> Parser<'a> {
    fn new(chars: &'a [char]) -> Self {
        let length = chars.len();
        let mut escaped = vec![false; length];
        let mut i = 0;
        while i < length {
            if chars[i] == '\\' && i + 1 < length && is_markup_char(chars[i + 1]) {
                escaped[i + 1] = true;
                i += 2;
            } else {
                i += 1;
            }
        }
        let mut next_star = vec![length; length + 1];
        let mut next_under = vec![length; length + 1];
        let mut next_close = vec![length; length + 1];
        let mut next_double_star = vec![length; length + 1];
        let mut next_double_under = vec![length; length + 1];
        for i in (0..length).rev() {
            next_star[i] = if !escaped[i] && chars[i] == '*' {
                i
            } else {
                next_star[i + 1]
            };
            next_under[i] = if !escaped[i] && chars[i] == '_' {
                i
            } else {
                next_under[i + 1]
            };
            next_close[i] = if !escaped[i] && chars[i] == ']' {
                i
            } else {
                next_close[i + 1]
            };
            next_double_star[i] = if !escaped[i]
                && chars[i] == '*'
                && i + 1 < length
                && !escaped[i + 1]
                && chars[i + 1] == '*'
            {
                i
            } else {
                next_double_star[i + 1]
            };
            next_double_under[i] = if !escaped[i]
                && chars[i] == '_'
                && i + 1 < length
                && !escaped[i + 1]
                && chars[i + 1] == '_'
            {
                i
            } else {
                next_double_under[i + 1]
            };
        }
        Self {
            chars,
            escaped,
            next_star,
            next_under,
            next_close,
            next_double_star,
            next_double_under,
            segments: Vec::new(),
        }
    }

    fn emit_char(&mut self, ch: char, style: Style) {
        if let Some((previous, previous_style)) = self.segments.last_mut()
            && *previous_style == style
        {
            previous.push(ch);
        } else {
            let mut value = String::new();
            value.push(ch);
            self.segments.push((value, style));
        }
    }

    fn can_open(&self, marker: usize, token_length: usize, end: usize) -> bool {
        let content_start = marker + token_length;
        if content_start >= end || self.chars[content_start].is_whitespace() {
            return false;
        }
        let before = marker.checked_sub(1).map(|i| self.chars[i]);
        !(is_alnum(before) && is_alnum(Some(self.chars[content_start])))
    }

    fn can_close(
        &self,
        content_start: usize,
        marker: usize,
        token_length: usize,
        end: usize,
    ) -> bool {
        if marker <= content_start {
            return false;
        }
        let before = self.chars[marker - 1];
        if before.is_whitespace() {
            return false;
        }
        let after = if marker + token_length < end {
            Some(self.chars[marker + token_length])
        } else {
            None
        };
        !(is_alnum(Some(before)) && is_alnum(after))
    }

    fn find_close(
        &self,
        ch: char,
        token_length: usize,
        content_start: usize,
        end: usize,
    ) -> Option<usize> {
        let table = match (ch, token_length) {
            ('*', 2) => &self.next_double_star,
            ('*', _) => &self.next_star,
            (_, 2) => &self.next_double_under,
            _ => &self.next_under,
        };
        let mut marker = table[content_start];
        while marker < end {
            if self.can_close(content_start, marker, token_length, end) {
                return Some(marker);
            }
            marker = table[marker + 1];
        }
        None
    }

    fn parse_range(&mut self, start: usize, end: usize, style: Style, depth: usize) {
        let mut i = start;
        while i < end {
            let ch = self.chars[i];
            if ch == '\\' && i + 1 < end && is_markup_char(self.chars[i + 1]) && self.escaped[i + 1]
            {
                self.emit_char(self.chars[i + 1], style);
                i += 2;
                continue;
            }
            if (ch == '*' || ch == '_') && !self.escaped[i] && depth < 32 {
                let double = i + 1 < end && self.chars[i + 1] == ch && !self.escaped[i + 1];
                let lengths: &[usize] = if double { &[2, 1] } else { &[1] };
                let mut matched = false;
                for &token_length in lengths {
                    if !self.can_open(i, token_length, end) {
                        continue;
                    }
                    let content_start = i + token_length;
                    let Some(close) = self.find_close(ch, token_length, content_start, end) else {
                        continue;
                    };
                    let mut next_style = style;
                    if ch == '*' {
                        next_style.bold = true;
                    } else {
                        next_style.italic = true;
                    }
                    self.parse_range(content_start, close, next_style, depth + 1);
                    i = close + token_length;
                    matched = true;
                    break;
                }
                if matched {
                    continue;
                }
                self.emit_char(ch, style);
                i += 1;
                continue;
            }
            if ch == '[' && !self.escaped[i] && depth < 32 && self.can_open(i, 1, end) {
                let content_start = i + 1;
                let mut close = self.next_close[content_start];
                while close < end && !self.can_close(content_start, close, 1, end) {
                    close = self.next_close[close + 1];
                }
                if close < end {
                    let mut next_style = style;
                    next_style.underline = true;
                    self.parse_range(content_start, close, next_style, depth + 1);
                    i = close + 1;
                    continue;
                }
            }
            self.emit_char(ch, style);
            i += 1;
        }
    }

    fn finish(self) -> ParsedSketchTextOverride {
        let mut text = String::new();
        let mut runs: Vec<TextRun> = Vec::new();
        let mut offset = 0usize;
        for (segment, style) in self.segments {
            let start = offset;
            let length = segment.encode_utf16().count();
            text.push_str(&segment);
            offset += length;
            if !style.bold && !style.italic && !style.underline {
                continue;
            }
            let weight = style.bold.then_some(700.0);
            let underline = style.underline;
            let italic = style.italic.then_some(true);
            if let Some(previous) = runs.last_mut()
                && previous.end == start
                && previous.weight == weight
                && previous.italic == italic
                && previous.underline == underline
            {
                previous.end = offset;
                continue;
            }
            runs.push(TextRun {
                start,
                end: offset,
                weight,
                italic,
                underline,
                ..TextRun::default()
            });
        }
        ParsedSketchTextOverride { text, runs }
    }
}

pub(crate) fn parse(input: &str) -> ParsedSketchTextOverride {
    if input.is_empty() {
        return ParsedSketchTextOverride {
            text: String::new(),
            runs: Vec::new(),
        };
    }
    let chars: Vec<char> = input.chars().collect();
    let mut parser = Parser::new(&chars);
    parser.parse_range(0, chars.len(), Style::default(), 0);
    parser.finish()
}

fn escape_content(value: &str, output: &mut String) {
    for ch in value.chars() {
        if is_markup_char(ch) {
            output.push('\\');
        }
        output.push(ch);
    }
}

fn flush_segment(output: &mut String, buffer: &mut String, style: Style) {
    if buffer.is_empty() {
        return;
    }
    if !style.bold && !style.italic && !style.underline {
        escape_content(buffer, output);
        buffer.clear();
        return;
    }
    if style.bold {
        output.push('*');
    }
    if style.italic {
        output.push('_');
    }
    if style.underline {
        output.push('[');
    }
    escape_content(buffer, output);
    if style.underline {
        output.push(']');
    }
    if style.italic {
        output.push('_');
    }
    if style.bold {
        output.push('*');
    }
    buffer.clear();
}

/// Encode plain text and local runs into Sketch's override markup. Returns the
/// markup and whether unsupported run attributes had to be omitted.
pub(crate) fn encode_markup(text: &str, runs: &[TextRun]) -> (String, bool) {
    let mut lossy = false;
    let mut ordered: Vec<&TextRun> = runs.iter().collect();
    ordered.sort_by_key(|run| run.start);
    for run in &ordered {
        if run.paragraph.is_some()
            || run.text_case.is_some()
            || run.color.is_some()
            || run.strikethrough
            || run.link.is_some()
            || run.font_id.is_some()
            || run.font_size.is_some()
            || run.letter_spacing.is_some()
            || run.line_height.is_some()
            || run.baseline_offset.is_some()
            || run.features.is_some()
            || run.variations.is_some()
            || run.weight.is_some_and(|weight| weight < 600.)
        {
            lossy = true;
        }
    }
    let mut output = String::new();
    let mut buffer = String::new();
    let mut buffer_style = Style::default();
    let mut active = 0usize;
    let mut offset = 0usize;
    for ch in text.chars() {
        let next = offset + ch.len_utf16();
        while active < ordered.len() && ordered[active].end <= offset {
            active += 1;
        }
        let mut style = Style::default();
        for run in ordered.iter().skip(active) {
            if run.start >= next {
                break;
            }
            if run.start <= offset && offset < run.end {
                if run.weight.is_some_and(|weight| weight >= 600.) {
                    style.bold = true;
                }
                style.italic |= run.italic == Some(true);
                style.underline |= run.underline;
            }
        }
        if style != buffer_style {
            flush_segment(&mut output, &mut buffer, buffer_style);
            buffer_style = style;
        }
        buffer.push(ch);
        offset = next;
    }
    flush_segment(&mut output, &mut buffer, buffer_style);
    (output, lossy)
}

/// Convert one instance override field to its native Sketch value. Text fields
/// encode `text`/`textRuns` into Sketch's Markdown-like override string.
pub(crate) fn override_native_value(
    field: &str,
    value: &Value,
    fields: &BTreeMap<String, Value>,
    lossy: &mut Vec<String>,
) -> Value {
    if field != "text" {
        return value.clone();
    }
    let text = value.as_str().unwrap_or_default();
    let (runs, parse_lossy) = match fields.get("textRuns") {
        Some(raw) => match serde_json::from_value::<Vec<TextRun>>(raw.clone()) {
            Ok(runs) => (runs, false),
            Err(_) => (Vec::new(), true),
        },
        None => (Vec::new(), false),
    };
    let (markup, run_lossy) = encode_markup(text, &runs);
    if (parse_lossy || run_lossy) && !lossy.iter().any(|n| n == "component-overrides-in-userInfo") {
        lossy.push("component-overrides-in-userInfo".into());
    }
    Value::String(markup)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shape(runs: &[TextRun]) -> Vec<(usize, usize, Option<f32>, bool, bool)> {
        runs.iter()
            .map(|run| (run.start, run.end, run.weight, run.italic == Some(true), run.underline))
            .collect()
    }

    #[test]
    fn parses_single_and_double_sketch_markers_and_escapes() {
        let parsed = parse("*BOLD* _italic_ [under]");
        assert_eq!(parsed.text, "BOLD italic under");
        assert_eq!(
            shape(&parsed.runs),
            vec![
                (0, 4, Some(700.), false, false),
                (5, 11, None, true, false),
                (12, 17, None, false, true),
            ]
        );

        let doubled = parse("**BOLD** __italic__ [under]");
        assert_eq!(doubled.text, "BOLD italic under");
        assert_eq!(shape(&doubled.runs), shape(&parsed.runs));

        let escaped = parse("\\*BOLD\\* \\_italic\\_ \\[under\\]");
        assert_eq!(escaped.text, "*BOLD* _italic_ [under]");
        assert!(escaped.runs.is_empty());
    }

    #[test]
    fn leaves_ordinary_symbol_text_literal_and_round_trips_markup() {
        for literal in [
            "2 * 3 + 4",
            "snake_case_name",
            "a_b_c",
            "arr[0]",
            "plain [draft",
        ] {
            let parsed = parse(literal);
            assert_eq!(parsed.text, literal);
            assert!(parsed.runs.is_empty(), "{literal}");
        }
        let parsed = parse("x *BOLD* _italic_ [under] y");
        let (encoded, lossy) = encode_markup(&parsed.text, &parsed.runs);
        assert!(!lossy);
        let again = parse(&encoded);
        assert_eq!(again.text, parsed.text);
        assert_eq!(shape(&again.runs), shape(&parsed.runs));
        let (escaped, lossy) = encode_markup("literal * _ [ ] \\", &[]);
        assert!(!lossy);
        assert_eq!(parse(&escaped).text, "literal * _ [ ] \\");
        assert!(parse(&escaped).runs.is_empty());
    }
}
