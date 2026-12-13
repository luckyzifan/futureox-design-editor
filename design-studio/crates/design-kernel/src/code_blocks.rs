//! Bounded lexical highlighting; code is plain authored text and is never executed.
use crate::{font::TextRun, scene::Document};
fn run(start: usize, end: usize, color: &str) -> TextRun {
    serde_json::from_value(serde_json::json!({"start":start,"end":end,"color":color}))
        .expect("fixed text run")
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
            // Distinguish Rust character literals ('a', '\n', '\u{1F600}') from
            // lifetimes / loop labels ('static, 'a, '_) so lifetimes never eat
            // the remainder of the file as an unterminated string literal.
            if chars.get(i + 1) == Some(&'\\') {
                // Escaped character literal on the same line (bounded scan).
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
        r.end = *boundaries
            .iter()
            .find(|b| **b >= r.end)
            .unwrap_or(boundaries.last().unwrap());
        if let Some(last) = normalized.last_mut()
            && last.end > r.start
        {
            last.end = last.end.max(r.end);
            continue;
        }
        normalized.push(r)
    }
    Ok(normalized)
}
pub fn resolve(doc: &mut Document) -> Result<(), String> {
    let blocks: Vec<_> = doc
        .nodes
        .values()
        .filter_map(|n| {
            n.board
                .as_ref()
                .filter(|b| b.kind == "code-block")
                .and_then(|b| b.language.as_ref())
                .map(|language| (language.clone(), n.children.clone()))
        })
        .collect();
    for (language, children) in blocks {
        for id in children {
            let child = doc.nodes.get_mut(&id).ok_or("Missing code content")?;
            if child.kind == "text" {
                child.text_runs = highlight(&child.text, &language)?.into()
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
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
            runs.iter()
                .any(|r| r.start == lifetime_start && r.end == lifetime_end && r.color.as_deref() == Some("#d2a8ff")),
            "expected 'static lifetime token: {runs:?}"
        );
        let fn_start = source.find("fn main").unwrap();
        assert!(
            runs.iter()
                .any(|r| r.start == fn_start && r.end == fn_start + 2 && r.color.as_deref() == Some("#ff7b72")),
            "fn keyword after 'static must still be highlighted: {runs:?}"
        );
        let ch_start = source.find("'x'").unwrap();
        assert!(
            runs.iter()
                .any(|r| r.start == ch_start && r.end == ch_start + 3 && r.color.as_deref() == Some("#a5d6ff")),
            "char literal 'x' must highlight as string/char: {runs:?}"
        );
        let esc_start = source.find("'\\n'").unwrap();
        assert!(
            runs.iter()
                .any(|r| r.start == esc_start && r.end == esc_start + 4 && r.color.as_deref() == Some("#a5d6ff")),
            "escaped char literal '\\n' must highlight: {runs:?}"
        );
    }

    #[test]
    fn long_snippet_caps_highlight_runs_at_4096_without_error() {
        let mut snippet = String::new();
        for i in 0..500 {
            snippet.push_str(&format!(
                "const v{i} = {i}; function f{i}(a) {{ return a + {i} + \"s{i}\"; }}\n"
            ));
        }
        let runs = highlight(&snippet, "javascript").expect("420+ line snippet must not hard-reject");
        assert!(runs.len() <= 4096, "runs capped at 4096, got {}", runs.len());
        assert!(!runs.is_empty());
    }
}
