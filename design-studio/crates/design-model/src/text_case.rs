//! Display casing preserves authored text and UTF-16 edit identities. Work and
//! temporary storage are linear in text length plus the number of style runs.
use crate::text_types::{TextCase, TextRun};
use unicode_segmentation::UnicodeSegmentation;

pub struct DisplayText {
    pub text: String,
    pub runs: Vec<TextRun>,
    pub starts: Vec<usize>,
    pub ends: Vec<usize>,
}

pub fn display_text(text: &str, case: TextCase, runs: &[TextRun]) -> DisplayText {
    let utf16_len = text.encode_utf16().count();
    let mut output = String::new();
    output.reserve(text.len());
    let remap_runs = !runs.is_empty();
    let mut positions = if remap_runs {
        vec![0; utf16_len + 1]
    } else {
        Vec::new()
    };
    let (mut starts, mut ends) = (Vec::new(), vec![0]);
    starts.reserve(utf16_len);
    ends.reserve(utf16_len + 1);
    let mut source = 0;
    let mut run = 0;
    // Whole-string lowercase retains context-sensitive Greek final sigma. Only
    // build it when a Lower/Title run can actually consume its characters.
    let needs_lower = matches!(case, TextCase::Lower | TextCase::Title)
        || runs
            .iter()
            .any(|r| matches!(r.text_case, Some(TextCase::Lower | TextCase::Title)));
    let lower = needs_lower.then(|| text.to_lowercase());
    let mut lowered = lower.as_deref().into_iter().flat_map(str::chars);
    // Title casing follows UAX #29 word boundaries across runs: contractions
    // ("don't", "don’t") and combining marks ("e\u{0301}cole") stay inside one
    // word, and a style switch mid-word never mints a fresh capital. No other
    // case consults word boundaries, so avoid Unicode segmentation unless a
    // Title case can actually be selected.
    let title = case == TextCase::Title
        || runs.iter().any(|r| r.text_case == Some(TextCase::Title));
    {
        let mut process_word = |word: &str| {
            let mut seen_alnum = false;
            for c in word.chars() {
                while run < runs.len() && runs[run].end <= source {
                    run += 1;
                }
                let case = runs
                    .get(run)
                    .filter(|r| r.start <= source)
                    .and_then(|r| r.text_case)
                    .unwrap_or(case);
                // The per-character lowercase count is the number of characters the
                // original per-character lowering consumed from the whole-string
                // lowercase mapping, including context-sensitive final sigma.
                let lower_count = if needs_lower {
                    if c.is_ascii() {
                        1
                    } else {
                        c.to_lowercase().count()
                    }
                } else {
                    0
                };
                let mut length = 0usize;
                match case {
                    TextCase::Original | TextCase::SmallCaps | TextCase::SmallCapsForced => {
                        output.push(c);
                        length = c.len_utf16();
                        for _ in 0..lower_count {
                            lowered.next();
                        }
                    }
                    TextCase::Upper => {
                        for upper in c.to_uppercase() {
                            output.push(upper);
                            length += upper.len_utf16();
                        }
                        for _ in 0..lower_count {
                            lowered.next();
                        }
                    }
                    TextCase::Title if seen_alnum => {
                        for _ in 0..lower_count {
                            if let Some(lower) = lowered.next() {
                                output.push(lower);
                                length += lower.len_utf16();
                            }
                        }
                    }
                    TextCase::Lower => {
                        for _ in 0..lower_count {
                            if let Some(lower) = lowered.next() {
                                output.push(lower);
                                length += lower.len_utf16();
                            }
                        }
                    }
                    TextCase::Title if c.is_alphanumeric() => {
                        for upper in c.to_uppercase() {
                            output.push(upper);
                            length += upper.len_utf16();
                        }
                        for _ in 0..lower_count {
                            lowered.next();
                        }
                    }
                    TextCase::Title => {
                        output.push(c);
                        length = c.len_utf16();
                        for _ in 0..lower_count {
                            lowered.next();
                        }
                    }
                }
                if c.is_alphanumeric() {
                    seen_alnum = true;
                }
                if remap_runs {
                    positions[source] = starts.len();
                }
                for _ in 0..length {
                    starts.push(source);
                    ends.push(source + c.len_utf16());
                }
                source += c.len_utf16();
                if remap_runs {
                    positions[source] = starts.len();
                }
            }
        };
        if title {
            for (_, word) in text.split_word_bound_indices() {
                process_word(word);
            }
        } else {
            process_word(text);
        }
    }
    starts.push(source);
    let runs = if remap_runs {
        runs.iter()
            .map(|r| {
                let mut r = r.clone();
                r.start = positions[r.start];
                r.end = positions[r.end];
                r
            })
            .collect()
    } else {
        Vec::new()
    };
    DisplayText {
        text: output,
        runs,
        starts,
        ends,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn reference(
        text: &str,
        case: TextCase,
        runs: &[TextRun],
    ) -> (String, Vec<TextRun>, Vec<usize>, Vec<usize>) {
        let mut output = String::new();
        let mut positions = vec![0; text.encode_utf16().count() + 1];
        let (mut starts, mut ends) = (Vec::new(), vec![0]);
        let (mut source, mut run) = (0, 0);
        let lower = text.to_lowercase();
        let mut lowered = lower.chars();
        for (_, word) in text.split_word_bound_indices() {
            let mut seen_alnum = false;
            for c in word.chars() {
                while run < runs.len() && runs[run].end <= source {
                    run += 1;
                }
                let case = runs
                    .get(run)
                    .filter(|r| r.start <= source)
                    .and_then(|r| r.text_case)
                    .unwrap_or(case);
                let lower_piece: String = lowered.by_ref().take(c.to_lowercase().count()).collect();
                let displayed: String = match case {
                    TextCase::Original => c.to_string(),
                    TextCase::Upper => c.to_uppercase().collect(),
                    TextCase::Lower => lower_piece,
                    TextCase::Title if seen_alnum => lower_piece,
                    TextCase::Title if c.is_alphanumeric() => c.to_uppercase().collect(),
                    TextCase::Title => c.to_string(),
                    TextCase::SmallCaps | TextCase::SmallCapsForced => c.to_string(),
                };
                if c.is_alphanumeric() {
                    seen_alnum = true;
                }
                let length = displayed.encode_utf16().count();
                positions[source] = starts.len();
                for _ in 0..length {
                    starts.push(source);
                    ends.push(source + c.len_utf16());
                }
                output.push_str(&displayed);
                source += c.len_utf16();
                positions[source] = starts.len();
            }
        }
        starts.push(source);
        let runs = runs
            .iter()
            .map(|r| {
                let mut r = r.clone();
                r.start = positions[r.start];
                r.end = positions[r.end];
                r
            })
            .collect();
        (output, runs, starts, ends)
    }
    #[test]
    fn expansion_and_context_keep_authored_offsets() {
        let upper = display_text("aß😀", TextCase::Upper, &[]);
        assert_eq!(upper.text, "ASS😀");
        assert_eq!(upper.starts, vec![0, 1, 1, 2, 2, 4]);
        assert_eq!(upper.ends, vec![0, 1, 2, 2, 4, 4]);
        assert_eq!(display_text("ΟΣ", TextCase::Lower, &[]).text, "ος");
        let mixed = display_text(
            "aßZ",
            TextCase::Upper,
            &[TextRun {
                start: 1,
                end: 2,
                text_case: Some(TextCase::Original),
                ..Default::default()
            }],
        );
        assert_eq!(mixed.text, "AßZ");
        assert_eq!(mixed.runs[0].end, 2);
    }
    #[test]
    fn title_casing_capitalizes_each_word_and_lowers_the_rest() {
        let t = display_text("hello wORLD-42ö", TextCase::Title, &[]);
        assert_eq!(t.text, "Hello World-42ö");
        assert_eq!(t.starts, (0..16).collect::<Vec<_>>());
        let split = display_text(
            "he|llo",
            TextCase::Title,
            &[TextRun {
                start: 2,
                end: 5,
                text_case: Some(TextCase::Lower),
                ..Default::default()
            }],
        );
        assert_eq!(split.text, "He|llo");
    }
    #[test]
    fn small_caps_keep_authored_code_points_until_shaping() {
        let sc = display_text("Small Caps", TextCase::SmallCaps, &[]);
        assert_eq!(sc.text, "Small Caps");
        assert_eq!(sc.starts, (0..11).collect::<Vec<_>>());
        let mixed = display_text(
            "aßZ",
            TextCase::Upper,
            &[TextRun {
                start: 2,
                end: 3,
                text_case: Some(TextCase::SmallCapsForced),
                ..Default::default()
            }],
        );
        assert_eq!(mixed.text, "ASSZ");
        assert_eq!(mixed.runs[0].start, 3);
        assert_eq!(mixed.runs[0].text_case, Some(TextCase::SmallCapsForced));
        assert_eq!(
            display_text("Aa", TextCase::SmallCapsForced, &[]).text,
            "Aa"
        );
    }

    #[test]
    fn issue_2657_title_case_respects_apostrophes_and_combining_marks() {
        assert_eq!(
            display_text("don't stop e\u{0301}cole", TextCase::Title, &[]).text,
            "Don't Stop E\u{0301}cole"
        );
        assert_eq!(
            display_text("don\u{2019}t stop", TextCase::Title, &[]).text,
            "Don\u{2019}t Stop"
        );
    }

    #[test]
    fn optimized_display_matches_reference_across_cases_runs_and_unicode() {
        let texts = [
            "",
            "aß😀 ΟΣ İstanbul e\u{0301}cole don't stop 42—Ω",
            "ǅungla ﬃ ẞ ΌΣ",
            "line\nbreak\tand  multiple   spaces",
        ];
        let cases = [
            TextCase::Original,
            TextCase::Upper,
            TextCase::Lower,
            TextCase::Title,
            TextCase::SmallCaps,
            TextCase::SmallCapsForced,
        ];
        for text in texts {
            let len = text.encode_utf16().count();
            let mut runs = vec![
                vec![],
                vec![TextRun {
                    start: 0,
                    end: 3.min(len),
                    text_case: Some(TextCase::Lower),
                    ..Default::default()
                }],
                vec![
                    TextRun {
                        start: 0,
                        end: 1.min(len),
                        text_case: Some(TextCase::Upper),
                        ..Default::default()
                    },
                    TextRun {
                        start: 1.min(len),
                        end: len,
                        text_case: Some(TextCase::Original),
                        ..Default::default()
                    },
                ],
            ];
            if len >= 2 {
                runs.push(vec![TextRun {
                    start: 2.min(len),
                    end: 8.min(len),
                    text_case: Some(TextCase::Title),
                    ..Default::default()
                }]);
            }
            for case in cases {
                for run_list in &runs {
                    let actual = display_text(text, case, run_list);
                    let (expected_text, expected_runs, starts, ends) =
                        reference(text, case, run_list);
                    assert_eq!(actual.text, expected_text, "{text:?} {case:?}");
                    assert_eq!(actual.runs, expected_runs, "{text:?} {case:?}");
                    assert_eq!(actual.starts, starts, "{text:?} {case:?}");
                    assert_eq!(actual.ends, ends, "{text:?} {case:?}");
                }
            }
        }
    }
}
