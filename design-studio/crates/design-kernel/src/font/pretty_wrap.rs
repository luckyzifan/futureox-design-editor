use super::greedy_wrap_ranges;
use std::collections::BTreeSet;
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

/// Keep the greedy prefix and try the same line breaker on at most the last
/// four lines, treating the final pair of words as inseparable. Accept only
/// legal cluster breaks that preserve the line count and fit both words.
pub(super) fn avoid_orphan(
    text: &str,
    entries: &[(usize, f64)],
    lines: &mut [Range<usize>],
    width: f64,
    [list_indent, first_indent]: [f64; 2],
    measure: impl Fn(usize) -> (bool, f64),
    breaks: &BTreeSet<usize>,
) {
    let Some(last) = lines.last() else { return };
    if lines.len() < 2 || text[last.clone()].unicode_words().take(2).count() != 1 {
        return;
    }
    let first_line = lines.len().saturating_sub(4);
    let start = lines[first_line].start;
    let end = last.end;
    let mut words = text[start..end].unicode_word_indices().rev();
    let (Some((final_word, _)), Some((prior_word, _))) = (words.next(), words.next()) else {
        return;
    };
    let (prior_word, final_word) = (start + prior_word, start + final_word);
    // An emergency break inside one long word cannot create a legal pair.
    if final_word < last.start || prior_word >= last.start {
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

    fn wrapped(text: &str, width: f64) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: BTreeSet<_> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let greedy = greedy_wrap_ranges(&entries, 0..text.len(), width, [0.; 2], measure, |i| {
            breaks.contains(&entries.get(i).map_or(text.len(), |entry| entry.0))
        });
        let mut pretty = greedy.clone();
        avoid_orphan(
            text,
            &entries,
            &mut pretty,
            width,
            [0.; 2],
            measure,
            &breaks,
        );
        (greedy, pretty)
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
}
