//! Deterministic greedy/pretty/balanced line breaking shared by text layout.
use std::ops::Range;

/// Coalesce per-glyph `(byte, advance)` pairs into cluster-sorted `(byte, sum)`
/// entries in `O(N)` when clusters are monotonic (99%+ of paragraphs), falling
/// back to a stable sort + adjacent merge on BiDi reorders so floating-point
/// addition order matches `BTreeMap` accumulation bit-for-bit.
pub fn coalesce_cluster_advances(
    glyphs: impl Iterator<Item = (usize, f64)>,
    cap_hint: usize,
) -> Vec<(usize, f64)> {
    let mut entries: Vec<(usize, f64)> = Vec::with_capacity(cap_hint);
    let mut monotonic = true;
    for (byte, advance) in glyphs {
        // Once order decreases, even adjacent glyphs may belong to an
        // earlier partial sum. Keep them separate until the stable sort.
        if monotonic && let Some(last) = entries.last_mut() {
            if last.0 == byte {
                last.1 += advance;
                continue;
            }
            if byte < last.0 {
                monotonic = false;
            }
        }
        entries.push((byte, 0.0 + advance));
    }
    if !monotonic && entries.len() > 1 {
        entries.sort_by_key(|e| e.0);
        let mut write = 0usize;
        for read in 1..entries.len() {
            if entries[read].0 == entries[write].0 {
                entries[write].1 += entries[read].1;
            } else {
                write += 1;
                entries[write] = entries[read];
            }
        }
        entries.truncate(write + 1);
    }
    entries
}

/// Pack sorted legal break byte offsets into a `u64` bitset indexed by cluster
/// position `0..=entries.len()` in `O(entries.len() + breaks.len())` time via
/// two-pointer merge, eliminating per-cluster binary searches during wrapping.
pub fn build_break_bitset(entries: &[(usize, f64)], end_byte: usize, breaks: &[usize]) -> Vec<u64> {
    let total = entries.len() + 1;
    let mut bits = vec![0u64; total.div_ceil(64)];
    if breaks.is_empty() {
        return bits;
    }
    let first_byte = entries.first().map_or(end_byte, |e| e.0);
    let mut b_idx = breaks.partition_point(|&b| b < first_byte);
    for (idx, &(byte, _)) in entries.iter().enumerate() {
        while b_idx < breaks.len() && breaks[b_idx] < byte {
            b_idx += 1;
        }
        if b_idx < breaks.len() && breaks[b_idx] == byte {
            bits[idx >> 6] |= 1u64 << (idx & 63);
        }
    }
    while b_idx < breaks.len() && breaks[b_idx] < end_byte {
        b_idx += 1;
    }
    if b_idx < breaks.len() && breaks[b_idx] == end_byte {
        let idx = entries.len();
        bits[idx >> 6] |= 1u64 << (idx & 63);
    }
    bits
}

/// Test cluster index `index` in a bitset created by [`build_break_bitset`].
#[inline(always)]
pub fn break_bitset_contains(bits: &[u64], index: usize) -> bool {
    bits.get(index >> 6)
        .is_some_and(|&word| (word >> (index & 63)) & 1 != 0)
}

/// Shared scanner for range construction and allocation-free Balance probes.
/// The latter can stop early without materializing a potentially long tail.
#[inline]
fn scan_lines(
    entries: &[(usize, f64)],
    maximum: f64,
    [list_indent, first_indent]: [f64; 2],
    overflow_unbroken: bool,
    measure: impl Fn(usize) -> (bool, f64),
    can_break: impl Fn(usize) -> bool,
    mut emit: impl FnMut(usize, usize) -> bool,
) {
    let mut begin = 0;
    while begin < entries.len() {
        let mut end = begin;
        let mut advance = 0.;
        let mut legal = None;
        let line_first_indent = if begin == 0 { first_indent } else { 0. };
        while end < entries.len() {
            // Compare occupied width directly: subtracting the inset from an
            // exact-fit Hug width can round down. A space that itself
            // overflows hangs on this line. Breaking there rewinds to the
            // previous legal break and drops the word that already fit.
            let (hanging, tracking) = measure(end);
            if end > begin
                && !hanging
                && advance + entries[end].1 - tracking + list_indent + line_first_indent > maximum
            {
                break;
            }
            advance += entries[end].1;
            end += 1;
            if can_break(end) {
                legal = Some(end);
            }
        }
        if end < entries.len() {
            let fitting = legal.filter(|index| *index > begin);
            if let Some(index) = fitting {
                end = index;
            } else if overflow_unbroken {
                // No legal break fits. Keep an unbreakable run whole so an
                // overflowing token (such as fallback-font text in an authored
                // box) overflows on one line instead of splitting mid-token,
                // then resume at the next legal break after the overflow.
                while end < entries.len() {
                    end += 1;
                    if end == entries.len() || can_break(end) {
                        break;
                    }
                }
            }
        }
        if !emit(begin, end) {
            return;
        }
        begin = end;
    }
}

pub fn greedy_wrap_ranges(
    entries: &[(usize, f64)],
    paragraph: std::ops::Range<usize>,
    maximum: f64,
    insets: [f64; 2],
    overflow_unbroken: bool,
    measure: impl Fn(usize) -> (bool, f64),
    can_break: impl Fn(usize) -> bool,
) -> Vec<std::ops::Range<usize>> {
    let mut ranges = Vec::new();
    scan_lines(
        entries,
        maximum,
        insets,
        overflow_unbroken,
        measure,
        can_break,
        |begin, end| {
            let from = if begin == 0 {
                paragraph.start
            } else {
                entries[begin].0
            };
            let to = entries.get(end).map_or(paragraph.end, |entry| entry.0);
            ranges.push(from..to);
            true
        },
    );
    ranges
}

/// Allocation-free line counter matching [`greedy_wrap_ranges`] bit-for-bit,
/// stopping as soon as the count exceeds `stop_above`. Used by balanced-width
/// binary search so width probes perform zero heap allocations and abort early.
pub fn greedy_wrap_line_count(
    entries: &[(usize, f64)],
    maximum: f64,
    insets: [f64; 2],
    overflow_unbroken: bool,
    stop_above: usize,
    measure: impl Fn(usize) -> (bool, f64),
    can_break: impl Fn(usize) -> bool,
) -> usize {
    let mut lines = 0;
    scan_lines(
        entries,
        maximum,
        insets,
        overflow_unbroken,
        measure,
        can_break,
        |_, _| {
            lines += 1;
            lines <= stop_above
        },
    );
    lines
}

/// Smallest width that still wraps into the greedy line count. That is the
/// Figma Balance result: the same number of lines, with the longest one as
/// short as the legal breaks allow.
pub fn balanced_wrap_width(
    entries: &[(usize, f64)],
    maximum: f64,
    target_lines: usize,
    lines_at: impl Fn(f64) -> usize,
) -> f64 {
    if target_lines < 2 || entries.is_empty() {
        return maximum;
    }
    let widest = entries
        .iter()
        .map(|(_, advance)| *advance)
        .fold(0., f64::max);
    let mut low = widest.min(maximum);
    let mut high = maximum;
    if low >= high - 1e-4 {
        return maximum;
    }
    if lines_at(low) <= target_lines {
        return low;
    }
    for _ in 0..32 {
        if high - low <= 0.01 {
            break;
        }
        let mid = (low + high) * 0.5;
        if lines_at(mid) <= target_lines {
            high = mid;
        } else {
            low = mid;
        }
    }
    high
}

fn is_breakable_space(c: char) -> bool {
    c.is_whitespace() && !matches!(c, '\u{00a0}' | '\u{2007}' | '\u{202f}')
}

/// True iff `slice` contains exactly one contiguous non-whitespace token
/// (allocation-free replacement for `break_tokens(slice, base).len() == 1`).
fn has_exactly_one_token(slice: &str) -> bool {
    let mut count = 0usize;
    let mut in_token = false;
    for ch in slice.chars() {
        if is_breakable_space(ch) {
            in_token = false;
        } else if !in_token {
            count += 1;
            if count > 1 {
                return false;
            }
            in_token = true;
        }
    }
    count == 1
}

/// Locate the final two non-whitespace tokens in `slice` without allocating a
/// `Vec<Range<usize>>`. Matches `break_tokens` token boundaries identically.
fn last_two_tokens(slice: &str, base: usize) -> Option<(Range<usize>, Range<usize>)> {
    let mut prev: Option<Range<usize>> = None;
    let mut curr: Option<Range<usize>> = None;
    let mut start: Option<usize> = None;
    for (byte, ch) in slice.char_indices() {
        if is_breakable_space(ch) {
            if let Some(s) = start.take() {
                prev = curr;
                curr = Some((base + s)..(base + byte));
            }
        } else if start.is_none() {
            start = Some(byte);
        }
    }
    if let Some(s) = start {
        prev = curr;
        curr = Some((base + s)..(base + slice.len()));
    }
    Some((prev?, curr?))
}

/// Keep the greedy prefix and try the same line breaker on at most the last
/// four lines, treating the final pair of whole tokens as inseparable. Accept
/// only legal cluster breaks that preserve the line count and keep both whole
/// tokens (including hyphenated words and trailing emoji) intact on the last line.
pub fn avoid_orphan(
    text: &str,
    entries: &[(usize, f64)],
    lines: &mut [Range<usize>],
    width: f64,
    [list_indent, first_indent]: [f64; 2],
    overflow_unbroken: bool,
    measure: impl Fn(usize) -> (bool, f64),
    breaks: &[usize],
) {
    let Some(last) = lines.last() else { return };
    if lines.len() < 2 || !has_exactly_one_token(&text[last.clone()]) {
        return;
    }
    let first_line = lines.len().saturating_sub(4);
    let start = lines[first_line].start;
    let end = last.end;
    let Some((prior_token, final_token)) = last_two_tokens(&text[start..end], start) else {
        return;
    };
    let (prior_word, final_word) = (prior_token.start, final_token.start);
    // An emergency break inside one long token (or hyphenated compound already
    // split across the boundary) cannot create a legal pair without tearing it.
    if final_word < last.start || prior_word >= last.start || prior_token.end > last.start {
        return;
    }
    let offset = entries.partition_point(|(byte, _)| *byte < start);
    let tail = &entries[offset..];
    let insets = [list_indent, if first_line == 0 { first_indent } else { 0. }];
    let break_bits = build_break_bitset(tail, end, breaks);
    let candidate = greedy_wrap_ranges(
        tail,
        start..end,
        width,
        insets,
        overflow_unbroken,
        |i| measure(i + offset),
        |i| {
            let byte = tail.get(i).map_or(end, |entry| entry.0);
            (byte <= prior_word || byte > final_word) && break_bitset_contains(&break_bits, i)
        },
    );
    if candidate.len() == lines.len() - first_line
        && candidate
            .last()
            .is_some_and(|line| line.start <= prior_word)
        && candidate
            .iter()
            .skip(1)
            .all(|line| breaks.binary_search(&line.start).is_ok())
    {
        lines[first_line..].clone_from_slice(&candidate);
    }
}

/// Knuth-Plass (1981, *Digital Typography*) optimal-raggedness dynamic
/// programming line breaker over cluster entries and legal UAX#14 breaks.
///
/// Minimize emergency breaks first, then squared non-final slack. This
/// optional algorithm is not the editor's default greedy/Balance policy.
/// A long token is split locally or kept intact per `overflow_unbroken`.
pub fn knuth_plass_wrap_ranges(
    entries: &[(usize, f64)],
    paragraph: Range<usize>,
    maximum: f64,
    [list_indent, first_indent]: [f64; 2],
    overflow_unbroken: bool,
    measure: impl Fn(usize) -> (bool, f64),
    can_break: impl Fn(usize) -> bool,
) -> Vec<Range<usize>> {
    let n = entries.len();
    if n == 0 || !maximum.is_finite() || maximum <= 0. {
        return greedy_wrap_ranges(
            entries,
            paragraph,
            maximum,
            [list_indent, first_indent],
            overflow_unbroken,
            measure,
            can_break,
        );
    }
    // Accumulate from each reachable start in glyph order. Subtracting
    // paragraph-wide prefix sums can move an exact-fit boundary by an ULP.
    let mut max_tracking = 0.0_f64;
    let mut nonnegative = true;
    let measures: Vec<_> = (0..n)
        .map(|i| {
            let (hang, tracking) = measure(i);
            nonnegative &= entries[i].1 >= 0.0;
            max_tracking = max_tracking.max(tracking);
            (hang, tracking, i + 1 == n || can_break(i + 1))
        })
        .collect();
    let mut score = vec![(usize::MAX, f64::INFINITY); n + 1];
    let mut prev = vec![usize::MAX; n + 1];
    score[0] = (0, 0.0);
    for begin in 0..n {
        let (forced, cost) = score[begin];
        if forced == usize::MAX {
            continue;
        }
        let indent = if begin == 0 { first_indent } else { 0.0 };
        let mut advance = 0.0;
        let mut width = 0.0;
        let mut fit = None;
        let mut legal = false;
        let mut first_break = None;
        for i in begin..n {
            let (hang, tracking, at_break) = measures[i];
            advance += entries[i].1;
            if !hang {
                width = advance - tracking + list_indent + indent;
            }
            let end = i + 1;
            if at_break && first_break.is_none() {
                first_break = Some(end);
            }
            if width <= maximum {
                fit = Some(end);
                if at_break {
                    legal = true;
                    let slack = maximum - width;
                    let badness = if end < n {
                        slack * slack
                    } else if end == begin + 1 && begin > 0 {
                        slack * slack * 0.05
                    } else {
                        0.0
                    };
                    let candidate = (forced, cost + badness);
                    // Equal costs prefer the latest start as in the reverse scan.
                    if candidate <= score[end] {
                        score[end] = candidate;
                        prev[end] = begin;
                    }
                }
            } else if nonnegative && advance - max_tracking + list_indent + indent > maximum {
                // Safe even with negative first-line insets. Negative advances
                // can make a later break fit again, so those runs never prune.
                break;
            }
        }
        if !legal {
            let end = if overflow_unbroken {
                first_break.unwrap_or_else(|| {
                    begin
                        + 1
                        + measures[begin..]
                            .iter()
                            .position(|m| m.2)
                            .unwrap_or(n - begin - 1)
                })
            } else {
                fit.unwrap_or(begin + 1)
            };
            let candidate = (forced + 1, cost);
            if candidate <= score[end] {
                score[end] = candidate;
                prev[end] = begin;
            }
        }
    }
    let mut ranges = Vec::new();
    let mut end = n;
    while end > 0 {
        let begin = prev[end];
        if begin >= end {
            return greedy_wrap_ranges(
                entries,
                paragraph,
                maximum,
                [list_indent, first_indent],
                overflow_unbroken,
                |i| (measures[i].0, measures[i].1),
                can_break,
            );
        }
        let from = if begin == 0 {
            paragraph.start
        } else {
            entries[begin].0
        };
        ranges.push(from..entries.get(end).map_or(paragraph.end, |e| e.0));
        end = begin;
    }
    ranges.reverse();
    ranges
}

/// Pretty wrap keeps the greedy line count and orphan-avoiding final line,
/// switching to the Knuth-Plass optimal-break solution only when both hold.
pub fn pretty_wrap_ranges(
    text: &str,
    entries: &[(usize, f64)],
    mut greedy: Vec<Range<usize>>,
    maximum: f64,
    insets: [f64; 2],
    overflow_unbroken: bool,
    measure: &impl Fn(usize) -> (bool, f64),
    can_break: &impl Fn(usize) -> bool,
    breaks: &[usize],
) -> Vec<Range<usize>> {
    if greedy.len() < 2 {
        return greedy;
    }
    let paragraph = greedy[0].start..greedy[greedy.len() - 1].end;
    avoid_orphan(
        text,
        entries,
        &mut greedy,
        maximum,
        insets,
        overflow_unbroken,
        measure,
        breaks,
    );
    // Bound the quadratic optimal pass during editing. Long paragraphs
    // keep the existing greedy result with orphan protection.
    if entries.is_empty() || entries.len() > 1024 {
        return greedy;
    }
    let kp = knuth_plass_wrap_ranges(
        entries,
        paragraph,
        maximum,
        insets,
        overflow_unbroken,
        measure,
        can_break,
    );
    let kp_orphan = kp
        .last()
        .is_some_and(|line| has_exactly_one_token(&text[line.clone()]));
    let greedy_orphan = greedy
        .last()
        .is_some_and(|line| has_exactly_one_token(&text[line.clone()]));
    if kp.len() == greedy.len() && !(kp_orphan && !greedy_orphan) {
        kp
    } else {
        greedy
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
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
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
            |i| {
                breaks
                    .binary_search(&entries.get(i).map_or(text.len(), |entry| entry.0))
                    .is_ok()
            },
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
    fn reordered_clusters_preserve_addition_order_and_signed_zero() {
        let input = [(10, 0.1), (20, -0.0), (10, 0.2), (10, 0.3)];
        let entries = coalesce_cluster_advances(input.into_iter(), input.len());
        assert_eq!(entries[0].1.to_bits(), 0.6000000000000001_f64.to_bits());
        assert_eq!(entries[1].1.to_bits(), 0.0_f64.to_bits());
    }

    #[test]
    fn optimal_breaks_handle_insets_negative_advance_and_exact_fit() {
        let wrap = |widths: &[f64], max, first| {
            let entries: Vec<_> = widths.iter().copied().enumerate().collect();
            knuth_plass_wrap_ranges(
                &entries,
                0..entries.len(),
                max,
                [0., first],
                false,
                |_| (false, 0.),
                |_| true,
            )
        };
        assert_eq!(wrap(&[4., 5., 4.], 8., -5.), vec![0..3]);
        assert_eq!(wrap(&[4., 9., -6.], 8., 0.), vec![0..3]);
        // (1.0 + 0.1) - 1.0 is wider than the exact 0.1 budget.
        assert_eq!(wrap(&[1., 0.1], 0.1, 0.), vec![0..1, 1..2]);
        assert_eq!(wrap(&[1., 0.1, 0.2], 0.1 + 0.2, 0.), vec![0..1, 1..3]);
    }

    #[test]
    fn emergency_splits_and_large_slack_do_not_discard_optimal_tail() {
        for (scale, prefix) in [(1., 13usize), (2_000_000., 0)] {
            let text = format!("{}aaa bb cc ddddd", "x".repeat(prefix));
            let entries: Vec<_> = (0..text.len()).map(|i| (i, scale)).collect();
            let lines = knuth_plass_wrap_ranges(
                &entries,
                0..entries.len(),
                6. * scale,
                [0.; 2],
                false,
                |i| (text.as_bytes()[i] == b' ', 0.),
                |i| i == prefix || text.as_bytes()[i - 1] == b' ',
            );
            assert_eq!(lines.last().unwrap().end, text.len());
            assert_eq!(&text[lines[lines.len() - 2].clone()], "bb cc ");
            assert!(lines.windows(2).all(|p| p[0].end == p[1].start));
        }
        let entries: Vec<_> = (0..14).map(|i| (i, 1.)).collect();
        let lines = knuth_plass_wrap_ranges(
            &entries,
            0..14,
            5.,
            [0.; 2],
            true,
            |_| (false, 0.),
            |i| i == 11,
        );
        assert_eq!(lines, vec![0..11, 11..14]);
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

    #[test]
    fn greedy_wrap_line_count_and_break_bitset_match_greedy_wrap_ranges() {
        let text = "one two three four five six seven eight nine ten eleven twelve.";
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let bits = build_break_bitset(&entries, text.len(), &breaks);
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        for width in [6.0, 9.0, 14.0, 22.0, 40.0] {
            let ranges = greedy_wrap_ranges(
                &entries,
                0..text.len(),
                width,
                [0.; 2],
                false,
                measure,
                |i| break_bitset_contains(&bits, i),
            );
            assert_eq!(
                greedy_wrap_line_count(&entries, width, [0.; 2], false, usize::MAX, measure, |i| {
                    break_bitset_contains(&bits, i)
                }),
                ranges.len()
            );
            if ranges.len() > 2 {
                assert_eq!(
                    greedy_wrap_line_count(&entries, width, [0.; 2], false, 2, measure, |i| {
                        break_bitset_contains(&bits, i)
                    }),
                    3
                );
            }
        }
    }

    #[test]
    fn repeated_hanging_breaks_reuse_the_last_visible_cluster() {
        let entries: Vec<_> = (0..136).map(|i| (i, 1.)).collect();
        let breaks = |i| matches!(i, 4 | 65 | 132 | 136);
        let measure = |i| ((4..132).contains(&i), 0.25);
        let lines = knuth_plass_wrap_ranges(&entries, 0..136, 5., [0., 1.], true, measure, breaks);
        // The last visible advance includes the first-line indent and omits
        // trailing tracking. All 128 spaces still belong to the first line.
        assert_eq!(lines, vec![0..132, 132..136]);
    }

    #[test]
    fn knuth_plass_reduces_raggedness_compared_to_greedy() {
        let text = "aaa bb cc ddddd";
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let bits = build_break_bitset(&entries, text.len(), &breaks);
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let width = 6.0;
        let greedy = greedy_wrap_ranges(
            &entries,
            0..text.len(),
            width,
            [0.; 2],
            false,
            measure,
            |i| break_bitset_contains(&bits, i),
        );
        let kp = knuth_plass_wrap_ranges(
            &entries,
            0..text.len(),
            width,
            [0.; 2],
            false,
            measure,
            |i| break_bitset_contains(&bits, i),
        );
        assert_eq!(
            kp.iter().map(|r| &text[r.clone()]).collect::<String>(),
            text
        );
        let badness = |lines: &[Range<usize>]| -> f64 {
            lines[..lines.len().saturating_sub(1)]
                .iter()
                .map(|r| {
                    let s = width - text[r.clone()].trim_end().chars().count() as f64;
                    s * s
                })
                .sum()
        };
        assert!(
            badness(&kp) <= badness(&greedy),
            "kp={kp:?} greedy={greedy:?}"
        );
        assert_eq!(
            kp.iter().map(|r| text_slice(text, r)).collect::<Vec<_>>(),
            vec!["aaa", "bb cc", "ddddd"]
        );
    }

    fn sequential_line_width(
        entries: &[(usize, f64)],
        measurements: &[(bool, f64)],
        begin: usize,
        end: usize,
        list_indent: f64,
        first_indent: f64,
    ) -> f64 {
        let mut visible_end = end;
        while visible_end > begin && measurements[visible_end - 1].0 {
            visible_end -= 1;
        }
        if visible_end <= begin {
            return 0.0;
        }
        let mut advance = 0.0_f64;
        for &(_, value) in &entries[begin..visible_end] {
            advance += value;
        }
        advance - measurements[visible_end - 1].1
            + list_indent
            + if begin == 0 { first_indent } else { 0.0 }
    }

    #[test]
    fn pretty_wrap_ranges_uses_the_knuth_plass_solution_when_its_contract_holds() {
        let text = "aaa bb cc ddddd";
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let bits = build_break_bitset(&entries, text.len(), &breaks);
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let can_break = |i: usize| break_bitset_contains(&bits, i);
        let greedy = greedy_wrap_ranges(
            &entries,
            0..text.len(),
            6.,
            [0.; 2],
            false,
            measure,
            can_break,
        );
        let pretty = pretty_wrap_ranges(
            text,
            &entries,
            greedy.clone(),
            6.,
            [0.; 2],
            false,
            &measure,
            &can_break,
            &breaks,
        );
        let kp = knuth_plass_wrap_ranges(
            &entries,
            0..text.len(),
            6.,
            [0.; 2],
            false,
            measure,
            can_break,
        );
        assert_ne!(pretty, greedy);
        assert_eq!(pretty, kp);
        assert_eq!(
            pretty
                .iter()
                .map(|r| text_slice(text, r))
                .collect::<Vec<_>>(),
            vec!["aaa", "bb cc", "ddddd"]
        );
    }

    #[test]
    fn coalesce_cluster_advances_matches_btreemap_bits_for_bidi_reorders() {
        use std::collections::BTreeMap;
        let cases: &[&[(usize, f64)]] = &[
            &[(10, 0.1), (20, 1.0), (10, 0.2), (10, 0.3)],
            &[(10, -0.0)],
            &[(20, -0.0), (10, -0.0), (20, -0.0), (10, 0.0)],
            &[(5, 0.1), (5, 0.2), (5, 0.3), (5, 0.4)],
            &[(10, 0.6), (20, -0.0), (10, 0.1), (10, -0.3)],
        ];
        for &case in cases {
            let mut map = BTreeMap::new();
            for &(byte, advance) in case {
                *map.entry(byte).or_insert(0.0) += advance;
            }
            let expected: Vec<_> = map.into_iter().collect();
            let actual = coalesce_cluster_advances(case.iter().copied(), case.len());
            assert_eq!(actual.len(), expected.len(), "{case:?}");
            for (actual, expected) in actual.iter().zip(&expected) {
                assert_eq!(actual.0, expected.0, "{case:?}");
                assert_eq!(actual.1.to_bits(), expected.1.to_bits(), "{case:?}");
            }
        }
        let repro =
            coalesce_cluster_advances([(10, 0.1), (20, 1.0), (10, 0.2), (10, 0.3)].into_iter(), 4);
        assert_eq!(
            repro[0].1.to_bits(),
            0.6000000000000001_f64.to_bits(),
            "BiDi merge must keep BTreeMap accumulation order"
        );
        let negative_zero = coalesce_cluster_advances([(10, -0.0)].into_iter(), 1);
        assert_eq!(negative_zero[0].1.to_bits(), 0.0_f64.to_bits());
    }

    #[test]
    fn knuth_plass_keeps_the_whole_line_with_a_hanging_negative_indent() {
        let text = "aaa bbbb cccc";
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let can_break = |i: usize| {
            breaks
                .binary_search(&entries.get(i).map_or(text.len(), |entry| entry.0))
                .is_ok()
        };
        let lines = knuth_plass_wrap_ranges(
            &entries,
            0..text.len(),
            8.,
            [0., -5.],
            false,
            measure,
            can_break,
        );
        assert_eq!(lines, vec![0..text.len()]);
    }

    #[test]
    fn knuth_plass_does_not_treat_wide_but_valid_slack_as_overflow() {
        let text = "aaa bb cc ddddd";
        let entries: Vec<_> = text
            .grapheme_indices(true)
            .map(|(i, _)| (i, 1_000_000.0))
            .collect();
        let breaks: Vec<usize> = unicode_linebreak::linebreaks(text)
            .map(|(i, _)| i)
            .collect();
        let bits = build_break_bitset(&entries, text.len(), &breaks);
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let width = 6_000_000.0;
        let greedy = greedy_wrap_ranges(
            &entries,
            0..text.len(),
            width,
            [0.; 2],
            false,
            measure,
            |i| break_bitset_contains(&bits, i),
        );
        let kp = knuth_plass_wrap_ranges(
            &entries,
            0..text.len(),
            width,
            [0.; 2],
            false,
            measure,
            |i| break_bitset_contains(&bits, i),
        );
        assert_ne!(kp, greedy);
        assert_eq!(
            kp.iter().map(|r| text_slice(text, r)).collect::<Vec<_>>(),
            vec!["aaa", "bb cc", "ddddd"]
        );
    }

    #[test]
    fn knuth_plass_line_width_matches_greedy_accumulation_not_prefix_difference() {
        let entries: Vec<_> = (0..5).map(|i| (i, 0.1)).collect();
        let measurements = vec![(false, 0.0); entries.len()];
        let width = sequential_line_width(&entries, &measurements, 1, 3, 0.0, 0.0);
        assert_eq!(width.to_bits(), 0.2_f64.to_bits());
        let mut prefix = 0.0_f64;
        for _ in 0..3 {
            prefix += 0.1;
        }
        let prefix_difference = prefix - 0.1;
        assert_ne!(prefix_difference.to_bits(), width.to_bits());
        let breaks = |i: usize| matches!(i, 1 | 3 | 5);
        let measure = |_: usize| (false, 0.0);
        let lines = knuth_plass_wrap_ranges(&entries, 0..5, 0.2, [0.; 2], false, measure, breaks);
        assert_eq!(lines, vec![0..1, 1..3, 3..5]);
    }

    #[test]
    fn knuth_plass_handles_an_overlong_word_without_abandoning_the_paragraph() {
        let text = "aaa bb cc dddddddddddddddd";
        let entries: Vec<_> = text.grapheme_indices(true).map(|(i, _)| (i, 1.0)).collect();
        let breaks = |i: usize| matches!(i, 4 | 7 | 10 | 26);
        let measure = |i: usize| (text[entries[i].0..].starts_with(' '), 0.0);
        let greedy =
            greedy_wrap_ranges(&entries, 0..text.len(), 6., [0.; 2], false, measure, breaks);
        let split =
            knuth_plass_wrap_ranges(&entries, 0..text.len(), 6., [0.; 2], false, measure, breaks);
        assert_ne!(
            split, greedy,
            "whole-paragraph greedy fallback would miss DP"
        );
        assert_eq!(split.first().unwrap().start, 0);
        assert_eq!(split.last().unwrap().end, text.len());
        assert!(split.windows(2).all(|pair| pair[0].end == pair[1].start));
        for line in &split {
            let width = sequential_line_width(
                &entries,
                &(0..entries.len()).map(|i| measure(i)).collect::<Vec<_>>(),
                entries.partition_point(|e| e.0 < line.start),
                entries.partition_point(|e| e.0 < line.end),
                0.0,
                0.0,
            );
            assert!(width <= 6., "{line:?} width {width}");
        }
        let whole =
            knuth_plass_wrap_ranges(&entries, 0..text.len(), 6., [0.; 2], true, measure, breaks);
        assert!(
            whole.iter().any(|line| line.start <= 10 && line.end >= 26),
            "overflow_unbroken keeps the whole word: {whole:?}"
        );
    }
}
