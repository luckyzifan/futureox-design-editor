use super::greedy_wrap_ranges;
use std::collections::BTreeSet;
use std::ops::Range;

fn is_breakable_space(c: char) -> bool {
    c.is_whitespace() && !matches!(c, '\u{00a0}' | '\u{2007}' | '\u{202f}')
}

/// Contiguous non-whitespace tokens in `slice`, preserving hyphenated compounds
/// (e.g. "well-known"), NBSP-joined terms, and standalone emoji/symbols.
fn break_tokens(slice: &str, base: usize) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (byte, ch) in slice.char_indices() {
        if is_breakable_space(ch) {
            if let Some(s) = start.take() {
                out.push((base + s)..(base + byte));
            }
        } else if start.is_none() {
            start = Some(byte);
        }
    }
    if let Some(s) = start {
        out.push((base + s)..(base + slice.len()));
    }
    out
}

/// Keep the greedy prefix and try the same line breaker on at most the last
/// four lines, treating the final pair of whole tokens as inseparable. Accept
/// only legal cluster breaks that preserve the line count and keep both whole
/// tokens (including hyphenated words and trailing emoji) intact on the last line.
pub(super) fn avoid_orphan(
    text: &str,
    entries: &[(usize, f64)],
    lines: &mut [Range<usize>],
    width: f64,
    [list_indent, first_indent]: [f64; 2],
    overflow_unbroken: bool,
    measure: impl Fn(usize) -> (bool, f64),
    breaks: &BTreeSet<usize>,
) {
    let Some(last) = lines.last() else { return };
    if lines.len() < 2 || break_tokens(&text[last.clone()], last.start).len() != 1 {
        return;
    }
    let first_line = lines.len().saturating_sub(4);
    let start = lines[first_line].start;
    let end = last.end;
    let tokens = break_tokens(&text[start..end], start);
    if tokens.len() < 2 {
        return;
    }
    let final_token = &tokens[tokens.len() - 1];
    let prior_token = &tokens[tokens.len() - 2];
    let (prior_word, final_word) = (prior_token.start, final_token.start);
    // An emergency break inside one long token (or hyphenated compound already
    // split across the boundary) cannot create a legal pair without tearing it.
    if final_word < last.start || prior_word >= last.start || prior_token.end > last.start {
        return;
    }
    let offset = entries.partition_point(|(byte, _)| *byte < start);
    let tail = &entries[offset..];
    let insets = [list_indent, if first_line == 0 { first_indent } else { 0. }];
    let candidate = greedy_wrap_ranges(
        tail,
        start..end,
        width,
        insets,
        overflow_unbroken,
        |i| measure(i + offset),
        |i| {
            let byte = tail.get(i).map_or(end, |entry| entry.0);
            (byte <= prior_word || byte > final_word) && breaks.contains(&byte)
        },
    );
    if candidate.len() == lines.len() - first_line
        && candidate
            .last()
            .is_some_and(|line| line.start <= prior_word)
        && candidate
            .iter()
            .skip(1)
            .all(|line| breaks.contains(&line.start))
    {
        lines[first_line..].clone_from_slice(&candidate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use unicode_segmentation::UnicodeSegmentation;

    fn wrapped_with(
        text: &str,
        width: f64,
        overflow_unbroken: bool,
    ) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: BTreeSet<_> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let greedy = greedy_wrap_ranges(
            &entries,
            0..text.len(),
            width,
            [0.; 2],
            overflow_unbroken,
            measure,
            |i| breaks.contains(&entries.get(i).map_or(text.len(), |entry| entry.0)),
        );
        let mut pretty = greedy.clone();
        avoid_orphan(
            text,
            &entries,
            &mut pretty,
            width,
            [0.; 2],
            overflow_unbroken,
            measure,
            &breaks,
        );
        (greedy, pretty)
    }

    fn wrapped(text: &str, width: f64) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
        wrapped_with(text, width, false)
    }

    #[test]
    fn keeps_full_prefix_and_moves_a_complete_word_to_the_final_line() {
        let text = "one two three four five six seven eight nine ten end.";
        let (greedy, pretty) = wrapped(text, 9.);
        assert!(greedy.len() > 4);
        assert_eq!(text[greedy.last().unwrap().clone()].trim(), "end.");
        assert_eq!(&pretty[..greedy.len() - 4], &greedy[..greedy.len() - 4]);
        assert_eq!(text[pretty.last().unwrap().clone()].trim(), "ten end.");
        assert_eq!(pretty.len(), greedy.len());
        assert_eq!(
            pretty.iter().map(|r| &text[r.clone()]).collect::<String>(),
            text
        );
    }

    #[test]
    fn preserves_greedy_breaks_when_the_pair_cannot_fit_or_no_orphan_exists() {
        for (text, width) in [
            ("single", 20.),
            ("abcdefghij z", 8.),
            ("abcdef ghijkl", 7.),
            ("one two three four", 10.),
            ("one extraordinarilylongword", 6.),
            ("e\u{301}cole\u{a0}bleue", 6.),
        ] {
            let (greedy, pretty) = wrapped(text, width);
            assert_eq!(greedy, pretty, "{text}");
        }
    }

    #[test]
    fn fallback_overflow_keeps_an_unbreakable_token_whole() {
        let text = "GRADIENTS";
        let (broken, _) = wrapped_with(text, 6.5, false);
        assert!(broken.len() > 1, "control keeps the legacy emergency break");
        let (greedy, pretty) = wrapped_with(text, 6.5, true);
        assert_eq!(greedy, vec![0..text.len()]);
        assert_eq!(pretty, greedy);
    }

    #[test]
    fn issue_2657_pretty_wrap_keeps_hyphenated_word_and_avoids_emoji_orphan() {
        let hyphen = "one two three well-known end.";
        let (_greedy, pretty) = wrapped(hyphen, 25.);
        let lines: Vec<&str> = pretty.iter().map(|r| text_slice(hyphen, r)).collect();
        assert!(
            lines.iter().all(|line| !line.ends_with("well-")),
            "must not split hyphenated word across line break: {lines:?}"
        );
        assert!(
            lines.iter().any(|line| line.contains("well-known")),
            "hyphenated word must stay intact: {lines:?}"
        );

        let emoji = "one two three four 🚀";
        let (greedy_e, pretty_e) = wrapped(emoji, 19.);
        assert_eq!(greedy_e.len(), 2);
        assert_eq!(text_slice(emoji, greedy_e.last().unwrap()), "🚀");
        assert_eq!(pretty_e.len(), 2);
        assert_eq!(text_slice(emoji, pretty_e.last().unwrap()), "four 🚀");
    }

    fn text_slice<'a>(text: &'a str, range: &Range<usize>) -> &'a str {
        text[range.clone()].trim()
    }
}
