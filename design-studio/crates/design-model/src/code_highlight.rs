//! Bounded lexical highlighting; code is plain authored text and is never executed.
use crate::text_types::TextRun;

fn run(start: usize, end: usize, color: &str) -> TextRun {
    TextRun {
        start,
        end,
        color: Some(color.to_owned()),
        ..TextRun::default()
    }
}

fn is_keyword(word: &str) -> bool {
    matches!(
        word,
        "fn" | "let"
            | "mut"
            | "pub"
            | "use"
            | "struct"
            | "enum"
            | "impl"
            | "match"
            | "if"
            | "else"
            | "for"
            | "while"
            | "return"
            | "async"
            | "await"
            | "const"
            | "function"
            | "class"
            | "import"
            | "export"
            | "from"
            | "def"
            | "in"
            | "try"
            | "except"
            | "true"
            | "false"
            | "null"
            | "None"
            | "True"
            | "False"
            | "type"
            | "interface"
    )
}

fn chars_are_keyword(chars: &[char]) -> bool {
    // The longest keyword is `interface` (9 bytes).
    let mut bytes = [0u8; 9];
    if chars.len() > bytes.len() {
        return false;
    }
    for (slot, &c) in bytes.iter_mut().zip(chars) {
        if !c.is_ascii() {
            return false;
        }
        *slot = c as u8;
    }
    std::str::from_utf8(&bytes[..chars.len()]).is_ok_and(is_keyword)
}

fn bytes_are_keyword(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok_and(is_keyword)
}

fn highlight_ascii(text: &str, language: &str, out: &mut Vec<TextRun>) {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        let start = i;
        let mut color = None;
        if (language == "python" && bytes[i] == b'#')
            || (bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/'))
        {
            while i < len && bytes[i] != b'\n' {
                i += 1
            }
            color = Some("#8b949e")
        } else if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i += 2;
            while i < len {
                if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    i += 2;
                    break;
                }
                i += 1
            }
            color = Some("#8b949e")
        } else if language == "rust" && bytes[i] == b'\'' {
            if bytes.get(i + 1) == Some(&b'\\') {
                let mut j = i + 2;
                let limit = (i + 16).min(len);
                let mut closed = false;
                while j < limit && bytes[j] != b'\n' {
                    if bytes[j] == b'\'' {
                        j += 1;
                        closed = true;
                        break;
                    }
                    j += 1;
                }
                if closed {
                    i = j;
                    color = Some("#a5d6ff");
                } else {
                    i += 1;
                }
            } else if bytes.get(i + 1).is_some_and(|c| *c != b'\'' && *c != b'\n')
                && bytes.get(i + 2) == Some(&b'\'')
            {
                i += 3;
                color = Some("#a5d6ff");
            } else if bytes
                .get(i + 1)
                .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
            {
                i += 2;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                color = Some("#d2a8ff");
            } else {
                i += 1;
            }
        } else if matches!(bytes[i], b'\'' | b'"' | b'`') {
            let quote = bytes[i];
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(len);
                    continue;
                }
                let c = bytes[i];
                i += 1;
                if c == quote {
                    break;
                }
            }
            color = Some("#a5d6ff")
        } else if bytes[i].is_ascii_digit() {
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'.' | b'_')) {
                i += 1
            }
            color = Some("#79c0ff")
        } else if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            i += 1;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1
            }
            if bytes_are_keyword(&bytes[start..i]) {
                color = Some("#ff7b72")
            }
        } else {
            i += 1
        }
        if let Some(color) = color {
            if out.len() >= 4096 {
                break;
            }
            out.push(run(start, i, color));
        }
    }
}

fn ascii_boundaries(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    let mut boundaries = Vec::with_capacity(bytes.len() + 1);
    boundaries.push(0);
    let mut at = 0;
    while at < bytes.len() {
        at += if bytes[at] == b'\r' && bytes.get(at + 1) == Some(&b'\n') {
            2
        } else {
            1
        };
        boundaries.push(at);
    }
    boundaries
}

fn normalize(out: Vec<TextRun>, boundaries: &[usize]) -> Vec<TextRun> {
    let mut normalized: Vec<TextRun> = Vec::new();
    for mut r in out {
        r.start = boundaries[boundaries
            .partition_point(|b| *b <= r.start)
            .saturating_sub(1)];
        r.end = boundaries
            .get(boundaries.partition_point(|b| *b < r.end))
            .copied()
            .unwrap_or(*boundaries.last().unwrap());
        if let Some(last) = normalized.last_mut()
            && last.end > r.start
        {
            last.end = last.end.max(r.end);
            continue;
        }
        normalized.push(r);
    }
    normalized
}

pub fn highlight(text: &str, language: &str) -> Result<Vec<TextRun>, String> {
    if !matches!(
        language,
        "plain" | "javascript" | "typescript" | "rust" | "python" | "json"
    ) {
        return Err("Unsupported code language".into());
    }
    if text.len() > 400000 {
        return Err("Code text budget exceeded".into());
    }
    if language == "plain" {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    let ascii = text.is_ascii();
    if ascii {
        highlight_ascii(text, language, &mut out);
    } else {
        let chars: Vec<char> = text.chars().collect();
        let mut offsets = Vec::with_capacity(chars.len() + 1);
        offsets.push(0);
        let mut offset = 0;
        for c in &chars {
            offset += c.len_utf16();
            offsets.push(offset);
        }
        let mut i = 0;
        while i < chars.len() {
            let start = i;
            let mut color = None;
            if (language == "python" && chars[i] == '#')
                || (chars[i] == '/' && chars.get(i + 1) == Some(&'/'))
            {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1
                }
                color = Some("#8b949e")
            } else if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                i += 2;
                while i < chars.len() {
                    if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                        i += 2;
                        break;
                    }
                    i += 1
                }
                color = Some("#8b949e")
            } else if language == "rust" && chars[i] == '\'' {
                if chars.get(i + 1) == Some(&'\\') {
                    let mut j = i + 2;
                    let limit = (i + 16).min(chars.len());
                    let mut closed = false;
                    while j < limit && chars[j] != '\n' {
                        if chars[j] == '\'' {
                            j += 1;
                            closed = true;
                            break;
                        }
                        j += 1;
                    }
                    if closed {
                        i = j;
                        color = Some("#a5d6ff");
                    } else {
                        i += 1;
                    }
                } else if chars.get(i + 1).is_some_and(|c| *c != '\'' && *c != '\n')
                    && chars.get(i + 2) == Some(&'\'')
                {
                    i += 3;
                    color = Some("#a5d6ff");
                } else if chars
                    .get(i + 1)
                    .is_some_and(|c| c.is_alphabetic() || *c == '_')
                {
                    i += 2;
                    while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                        i += 1;
                    }
                    color = Some("#d2a8ff");
                } else {
                    i += 1;
                }
            } else if matches!(chars[i], '\'' | '"' | '`') {
                let quote = chars[i];
                i += 1;
                while i < chars.len() {
                    if chars[i] == '\\' {
                        i = (i + 2).min(chars.len());
                        continue;
                    }
                    let c = chars[i];
                    i += 1;
                    if c == quote {
                        break;
                    }
                }
                color = Some("#a5d6ff")
            } else if chars[i].is_ascii_digit() {
                i += 1;
                while i < chars.len()
                    && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '.' | '_'))
                {
                    i += 1
                }
                color = Some("#79c0ff")
            } else if chars[i].is_alphabetic() || chars[i] == '_' {
                i += 1;
                while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                    i += 1
                }
                if chars_are_keyword(&chars[start..i]) {
                    color = Some("#ff7b72")
                }
            } else {
                i += 1
            }
            if let Some(color) = color {
                if out.len() >= 4096 {
                    break;
                }
                out.push(run(offsets[start], offsets[i], color));
            }
        }
    }
    if out.is_empty() {
        return Ok(out);
    }
    if ascii {
        if !text.contains("\r\n") {
            return Ok(out);
        }
        let boundaries = ascii_boundaries(text);
        Ok(normalize(out, &boundaries))
    } else {
        use unicode_segmentation::UnicodeSegmentation;
        let mut boundaries = vec![0];
        for g in text.graphemes(true) {
            boundaries.push(boundaries.last().unwrap() + g.encode_utf16().count())
        }
        Ok(normalize(out, &boundaries))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn reference_highlight(text: &str, language: &str) -> Result<Vec<TextRun>, String> {
        if !matches!(
            language,
            "plain" | "javascript" | "typescript" | "rust" | "python" | "json"
        ) {
            return Err("Unsupported code language".into());
        }
        if text.len() > 400000 {
            return Err("Code text budget exceeded".into());
        }
        if language == "plain" {
            return Ok(vec![]);
        }
        let chars: Vec<char> = text.chars().collect();
        let mut offsets = vec![0];
        for c in &chars {
            offsets.push(offsets.last().unwrap() + c.len_utf16())
        }
        let mut out = Vec::new();
        let mut i = 0;
        while i < chars.len() {
            let start = i;
            let mut color = None;
            if (language == "python" && chars[i] == '#')
                || (chars[i] == '/' && chars.get(i + 1) == Some(&'/'))
            {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1
                }
                color = Some("#8b949e")
            } else if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                i += 2;
                while i < chars.len() {
                    if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                        i += 2;
                        break;
                    }
                    i += 1
                }
                color = Some("#8b949e")
            } else if language == "rust" && chars[i] == '\'' {
                if chars.get(i + 1) == Some(&'\\') {
                    let mut j = i + 2;
                    let limit = (i + 16).min(chars.len());
                    let mut closed = false;
                    while j < limit && chars[j] != '\n' {
                        if chars[j] == '\'' {
                            j += 1;
                            closed = true;
                            break;
                        }
                        j += 1;
                    }
                    if closed {
                        i = j;
                        color = Some("#a5d6ff");
                    } else {
                        i += 1;
                    }
                } else if chars.get(i + 1).is_some_and(|c| *c != '\'' && *c != '\n')
                    && chars.get(i + 2) == Some(&'\'')
                {
                    i += 3;
                    color = Some("#a5d6ff");
                } else if chars
                    .get(i + 1)
                    .is_some_and(|c| c.is_alphabetic() || *c == '_')
                {
                    i += 2;
                    while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                        i += 1;
                    }
                    color = Some("#d2a8ff");
                } else {
                    i += 1;
                }
            } else if matches!(chars[i], '\'' | '"' | '`') {
                let quote = chars[i];
                i += 1;
                while i < chars.len() {
                    if chars[i] == '\\' {
                        i = (i + 2).min(chars.len());
                        continue;
                    }
                    let c = chars[i];
                    i += 1;
                    if c == quote {
                        break;
                    }
                }
                color = Some("#a5d6ff")
            } else if chars[i].is_ascii_digit() {
                i += 1;
                while i < chars.len()
                    && (chars[i].is_ascii_alphanumeric() || matches!(chars[i], '.' | '_'))
                {
                    i += 1
                }
                color = Some("#79c0ff")
            } else if chars[i].is_alphabetic() || chars[i] == '_' {
                i += 1;
                while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                    i += 1
                }
                let word: String = chars[start..i].iter().collect();
                if matches!(
                    word.as_str(),
                    "fn" | "let"
                        | "mut"
                        | "pub"
                        | "use"
                        | "struct"
                        | "enum"
                        | "impl"
                        | "match"
                        | "if"
                        | "else"
                        | "for"
                        | "while"
                        | "return"
                        | "async"
                        | "await"
                        | "const"
                        | "function"
                        | "class"
                        | "import"
                        | "export"
                        | "from"
                        | "def"
                        | "in"
                        | "try"
                        | "except"
                        | "true"
                        | "false"
                        | "null"
                        | "None"
                        | "True"
                        | "False"
                        | "type"
                        | "interface"
                ) {
                    color = Some("#ff7b72")
                }
            } else {
                i += 1
            }
            if let Some(color) = color {
                if out.len() >= 4096 {
                    break;
                }
                out.push(run(offsets[start], offsets[i], color));
            }
        }
        use unicode_segmentation::UnicodeSegmentation;
        let mut boundaries = vec![0];
        for g in text.graphemes(true) {
            boundaries.push(boundaries.last().unwrap() + g.encode_utf16().count())
        }
        let mut normalized: Vec<TextRun> = Vec::new();
        for mut r in out {
            r.start = boundaries[boundaries
                .partition_point(|b| *b <= r.start)
                .saturating_sub(1)];
            r.end = boundaries
                .get(boundaries.partition_point(|b| *b < r.end))
                .copied()
                .unwrap_or(*boundaries.last().unwrap());
            if let Some(last) = normalized.last_mut()
                && last.end > r.start
            {
                last.end = last.end.max(r.end);
                continue;
            }
            normalized.push(r);
        }
        Ok(normalized)
    }

    #[test]
    fn optimized_highlight_matches_reference_for_ascii_and_unicode() {
        let texts = [
            "",
            "plain text without tokens",
            "// comment 中文\nfn main<'a>(x: &'a str) -> &'static str { let y = '\\n'; x }\r\n",
            "/* multi\nline 中文 */ const s = \"escaped \\\" quote\";\n",
            "python # comment\n\ndef f(v): return v_1 + 0x2F + 1.5e3 # tail",
            "rust 'a 'x' '\\n' '\\u{1234}' 'unclosed\nfn let interface",
            "a\r\nb\rc\n\u{00e9}clair \u{1f600} 'x' // tail",
            "json {\"k\": [1, 2, true, false, null]} // rest",
        ];
        for language in ["javascript", "typescript", "rust", "python", "json"] {
            for text in texts {
                assert_eq!(
                    highlight(text, language).unwrap(),
                    reference_highlight(text, language).unwrap(),
                    "{language}: {text:?}"
                );
            }
        }
        assert_eq!(highlight("x", "plain").unwrap(), vec![]);
        assert_eq!(
            highlight("x", "shell").unwrap_err(),
            "Unsupported code language"
        );
        assert_eq!(
            highlight(&"a".repeat(400_001), "rust").unwrap_err(),
            "Code text budget exceeded"
        );
    }

    #[test]
    fn code_is_preserved_and_ranges_use_utf16() {
        let source = "// 中文😀\nfn main() { let x = 42; }";
        let runs = highlight(source, "rust").unwrap();
        assert_eq!(runs[0].start, 0);
        assert_eq!(runs[0].end, 7);
        assert!(runs.iter().any(|r| r.start == 8 && r.end == 10));
        assert!(highlight(source, "plain").unwrap().is_empty());
        assert!(highlight(source, "shell-execute").is_err())
    }

    #[test]
    fn rust_lifetimes_do_not_swallow_following_code_while_char_literals_highlight() {
        let source = "const NAME: &'static str = \"ok\";\nlet ch = 'x';\nlet esc = '\\n';\nfn main<'a>(_: &'a str) { let x = 42; return x; }";
        let runs = highlight(source, "rust").unwrap();
        let lifetime_start = source.find("'static").unwrap();
        let lifetime_end = lifetime_start + "'static".len();
        assert!(
            runs.iter().any(|r| r.start == lifetime_start
                && r.end == lifetime_end
                && r.color.as_deref() == Some("#d2a8ff")),
            "expected 'static lifetime token: {runs:?}"
        );
        let fn_start = source.find("fn main").unwrap();
        assert!(
            runs.iter().any(|r| r.start == fn_start
                && r.end == fn_start + 2
                && r.color.as_deref() == Some("#ff7b72")),
            "fn keyword after 'static must still be highlighted: {runs:?}"
        );
        let ch_start = source.find("'x'").unwrap();
        assert!(
            runs.iter().any(|r| r.start == ch_start
                && r.end == ch_start + 3
                && r.color.as_deref() == Some("#a5d6ff")),
            "char literal 'x' must highlight as string/char: {runs:?}"
        );
        let esc_start = source.find("'\\n'").unwrap();
        assert!(
            runs.iter().any(|r| r.start == esc_start
                && r.end == esc_start + 4
                && r.color.as_deref() == Some("#a5d6ff")),
            "escaped char literal '\\n' must highlight: {runs:?}"
        );
    }

    #[test]
    fn direct_run_construction_matches_serialized_shape() {
        let run = run(2, 5, "#ff7b72");
        assert_eq!(
            serde_json::to_value(&run).unwrap(),
            serde_json::json!({"start": 2, "end": 5, "color": "#ff7b72"})
        );
        let source = "const e\u{0301}x = 1;\nconst y = 2;";
        let runs = highlight(source, "javascript").unwrap();
        let len = source.encode_utf16().count();
        assert!(runs.iter().all(|r| r.start <= r.end && r.end <= len));
    }

    #[test]
    fn long_snippet_caps_highlight_runs_at_4096_without_error() {
        let mut snippet = String::new();
        for i in 0..500 {
            snippet.push_str(&format!(
                "const v{i} = {i}; function f{i}(a) {{ return a + {i} + \"s{i}\"; }}\n"
            ));
        }
        let runs =
            highlight(&snippet, "javascript").expect("420+ line snippet must not hard-reject");
        assert!(
            runs.len() <= 4096,
            "runs capped at 4096, got {}",
            runs.len()
        );
        assert!(!runs.is_empty());
    }
}
