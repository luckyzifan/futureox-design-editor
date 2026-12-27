//! Display casing preserves authored text and UTF-16 edit identities. Work and
//! temporary storage are linear in text length plus the number of style runs.
use crate::text_types::{TextCase, TextRun};
use std::collections::BinaryHeap;
use unicode_segmentation::UnicodeSegmentation;

pub struct DisplayText {
    pub text: String,
    pub runs: Vec<TextRun>,
    pub starts: Vec<usize>,
    pub ends: Vec<usize>,
}

/// Append the Unicode Standard `Titlecase_Mapping` (`UnicodeData.txt` +
/// `SpecialCasing.txt`) of `c` into `output` and return the UTF-16 code unit
/// length appended. Differs from `char::to_uppercase` for the 135 code points
/// whose titlecase form is distinct (digraphs, ligatures, Georgian Mkhedruli,
/// and Greek polytonic ypogegrammeni/prosgegrammeni).
fn push_titlecase(c: char, output: &mut String) -> usize {
    let mapped: Option<&str> = match c {
        '\u{00DF}' => Some("Ss"),
        '\u{01C4}'..='\u{01C6}' => Some("\u{01C5}"),
        '\u{01C7}'..='\u{01C9}' => Some("\u{01C8}"),
        '\u{01CA}'..='\u{01CC}' => Some("\u{01CB}"),
        '\u{01F1}'..='\u{01F3}' => Some("\u{01F2}"),
        '\u{0587}' => Some("\u{0535}\u{0582}"),
        '\u{10D0}'..='\u{10FA}'
        | '\u{10FD}'..='\u{10FF}'
        | '\u{1F88}'..='\u{1F8F}'
        | '\u{1F98}'..='\u{1F9F}'
        | '\u{1FA8}'..='\u{1FAF}' => {
            output.push(c);
            return c.len_utf16();
        }
        '\u{1F80}'..='\u{1F87}' | '\u{1F90}'..='\u{1F97}' | '\u{1FA0}'..='\u{1FA7}' => {
            let titled = char::from_u32(c as u32 + 8).unwrap_or(c);
            output.push(titled);
            return titled.len_utf16();
        }
        '\u{1FB2}' => Some("\u{1FBA}\u{0345}"),
        '\u{1FB3}' | '\u{1FBC}' => Some("\u{1FBC}"),
        '\u{1FB4}' => Some("\u{0386}\u{0345}"),
        '\u{1FB7}' => Some("\u{0391}\u{0342}\u{0345}"),
        '\u{1FC2}' => Some("\u{1FCA}\u{0345}"),
        '\u{1FC3}' | '\u{1FCC}' => Some("\u{1FCC}"),
        '\u{1FC4}' => Some("\u{0389}\u{0345}"),
        '\u{1FC7}' => Some("\u{0397}\u{0342}\u{0345}"),
        '\u{1FF2}' => Some("\u{1FFA}\u{0345}"),
        '\u{1FF3}' | '\u{1FFC}' => Some("\u{1FFC}"),
        '\u{1FF4}' => Some("\u{038F}\u{0345}"),
        '\u{1FF7}' => Some("\u{03A9}\u{0342}\u{0345}"),
        '\u{FB00}' => Some("Ff"),
        '\u{FB01}' => Some("Fi"),
        '\u{FB02}' => Some("Fl"),
        '\u{FB03}' => Some("Ffi"),
        '\u{FB04}' => Some("Ffl"),
        '\u{FB05}' | '\u{FB06}' => Some("St"),
        '\u{FB13}' => Some("\u{0544}\u{0576}"),
        '\u{FB14}' => Some("\u{0544}\u{0565}"),
        '\u{FB15}' => Some("\u{0544}\u{056B}"),
        '\u{FB16}' => Some("\u{054E}\u{0576}"),
        '\u{FB17}' => Some("\u{0544}\u{056D}"),
        _ => None,
    };
    if let Some(s) = mapped {
        output.push_str(s);
        return s.encode_utf16().count();
    }
    let mut length = 0usize;
    for upper in c.to_uppercase() {
        output.push(upper);
        length += upper.len_utf16();
    }
    length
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
    // Collect runs that actually specify a `text_case`, preserving original
    // index so later overlapping runs override earlier ones even when unsorted
    // or mixed with runs whose `text_case` is `None`.
    let mut case_runs: Vec<(usize, usize, usize, TextCase)> = runs
        .iter()
        .enumerate()
        .filter_map(|(order, r)| {
            let tc = r.text_case?;
            (r.start < r.end && r.start < utf16_len).then_some((
                r.start,
                r.end.min(utf16_len),
                order,
                tc,
            ))
        })
        .collect();
    case_runs.sort_by_key(|&(start, _, order, _)| (start, order));
    let mut next_case = 0usize;
    let mut active: BinaryHeap<(usize, usize)> = BinaryHeap::new();
    // Whole-string lowercase retains context-sensitive Greek final sigma. Only
    // build it when a Lower/Title run can actually consume its characters.
    let needs_lower = matches!(case, TextCase::Lower | TextCase::Title)
        || case_runs
            .iter()
            .any(|&(_, _, _, tc)| matches!(tc, TextCase::Lower | TextCase::Title));
    let lower = needs_lower.then(|| text.to_lowercase());
    let mut lowered = lower.as_deref().into_iter().flat_map(str::chars);
    // Title casing follows UAX #29 word boundaries across runs: contractions
    // ("don't", "don’t") and combining marks ("e\u{0301}cole") stay inside one
    // word, and a style switch mid-word never mints a fresh capital. No other
    // case consults word boundaries, so avoid Unicode segmentation unless a
    // Title case can actually be selected.
    let title = case == TextCase::Title
        || case_runs.iter().any(|&(_, _, _, tc)| tc == TextCase::Title);
    {
        let mut process_word = |word: &str| {
            let mut seen_alnum = false;
            for c in word.chars() {
                while next_case < case_runs.len() && case_runs[next_case].0 <= source {
                    active.push((case_runs[next_case].2, next_case));
                    next_case += 1;
                }
                while let Some(&(_, idx)) = active.peek() {
                    if case_runs[idx].1 <= source {
                        active.pop();
                    } else {
                        break;
                    }
                }
                let case = active
                    .peek()
                    .map(|&(_, idx)| case_runs[idx].3)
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
                        length = push_titlecase(c, &mut output);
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
                let display_start = starts.len();
                let char_utf16 = c.len_utf16();
                for _ in 0..length {
                    starts.push(source);
                    ends.push(source + char_utf16);
                }
                let next_source = source + char_utf16;
                let display_end = starts.len();
                if remap_runs {
                    positions[source] = display_start;
                    for slot in &mut positions[source + 1..=next_source] {
                        *slot = display_end;
                    }
                }
                source = next_source;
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
                let start = positions[r.start.min(utf16_len)];
                let end = positions[r.end.min(utf16_len)].max(start);
                r.start = start;
                r.end = end;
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
        let utf16_len = text.encode_utf16().count();
        let mut output = String::new();
        let mut positions = vec![0; utf16_len + 1];
        let (mut starts, mut ends) = (Vec::new(), vec![0]);
        let mut source = 0;
        let lower = text.to_lowercase();
        let mut lowered = lower.chars();
        for (_, word) in text.split_word_bound_indices() {
            let mut seen_alnum = false;
            for c in word.chars() {
                let case = runs
                    .iter()
                    .rev()
                    .find(|r| r.start <= source && source < r.end && r.text_case.is_some())
                    .and_then(|r| r.text_case)
                    .unwrap_or(case);
                let lower_piece: String = lowered.by_ref().take(c.to_lowercase().count()).collect();
                let displayed: String = match case {
                    TextCase::Original => c.to_string(),
                    TextCase::Upper => c.to_uppercase().collect(),
                    TextCase::Lower => lower_piece,
                    TextCase::Title if seen_alnum => lower_piece,
                    TextCase::Title if c.is_alphanumeric() => {
                        let mut s = String::new();
                        push_titlecase(c, &mut s);
                        s
                    }
                    TextCase::Title => c.to_string(),
                    TextCase::SmallCaps | TextCase::SmallCapsForced => c.to_string(),
                };
                if c.is_alphanumeric() {
                    seen_alnum = true;
                }
                let length = displayed.encode_utf16().count();
                let display_start = starts.len();
                let char_utf16 = c.len_utf16();
                for _ in 0..length {
                    starts.push(source);
                    ends.push(source + char_utf16);
                }
                output.push_str(&displayed);
                let next_source = source + char_utf16;
                let display_end = starts.len();
                positions[source] = display_start;
                for slot in &mut positions[source + 1..=next_source] {
                    *slot = display_end;
                }
                source = next_source;
            }
        }
        starts.push(source);
        let runs = runs
            .iter()
            .map(|r| {
                let mut r = r.clone();
                let start = positions[r.start.min(utf16_len)];
                let end = positions[r.end.min(utf16_len)].max(start);
                r.start = start;
                r.end = end;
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

    #[test]
    fn issue_8016_out_of_bounds_surrogate_and_overlapping_unsorted_runs() {
        // 1. Out-of-bounds and inverted TextRuns never panic and clamp cleanly.
        let oob = display_text(
            "abc",
            TextCase::Original,
            &[
                TextRun {
                    start: 1,
                    end: 10,
                    text_case: Some(TextCase::Upper),
                    ..Default::default()
                },
                TextRun {
                    start: 10,
                    end: 20,
                    ..Default::default()
                },
                TextRun {
                    start: 3,
                    end: 1,
                    ..Default::default()
                },
            ],
        );
        assert_eq!(oob.text, "aBC");
        assert_eq!((oob.runs[0].start, oob.runs[0].end), (1, 3));
        assert_eq!((oob.runs[1].start, oob.runs[1].end), (3, 3));
        assert_eq!((oob.runs[2].start, oob.runs[2].end), (3, 3));

        let empty = display_text(
            "",
            TextCase::Upper,
            &[TextRun {
                start: 0,
                end: 5,
                ..Default::default()
            }],
        );
        assert_eq!(empty.text, "");
        assert_eq!((empty.runs[0].start, empty.runs[0].end), (0, 0));

        // 2. Surrogate-pair interior offset (offset 2 in "a😀b") aligns to char boundary, never 0.
        let surrogate = display_text(
            "a😀b",
            TextCase::Original,
            &[
                TextRun {
                    start: 2,
                    end: 4,
                    text_case: Some(TextCase::Upper),
                    ..Default::default()
                },
                TextRun {
                    start: 0,
                    end: 2,
                    ..Default::default()
                },
            ],
        );
        assert_eq!(surrogate.text, "a😀B");
        assert_eq!((surrogate.runs[0].start, surrogate.runs[0].end), (3, 4));
        assert_eq!((surrogate.runs[1].start, surrogate.runs[1].end), (0, 3));

        // 3. Outer style-only run (text_case: None) must not shadow inner text_case run.
        let nested = display_text(
            "hello",
            TextCase::Original,
            &[
                TextRun {
                    start: 0,
                    end: 5,
                    font_size: Some(24.0),
                    text_case: None,
                    ..Default::default()
                },
                TextRun {
                    start: 1,
                    end: 4,
                    text_case: Some(TextCase::Upper),
                    ..Default::default()
                },
            ],
        );
        assert_eq!(nested.text, "hELLo");

        // 4. Overlapping text_case runs let the later run win, and unsorted runs still apply.
        let layered = display_text(
            "AbCdE",
            TextCase::Original,
            &[
                TextRun {
                    start: 0,
                    end: 5,
                    text_case: Some(TextCase::Lower),
                    ..Default::default()
                },
                TextRun {
                    start: 1,
                    end: 4,
                    text_case: Some(TextCase::Upper),
                    ..Default::default()
                },
            ],
        );
        assert_eq!(layered.text, "aBCDe");

        let unsorted = display_text(
            "AbCdE",
            TextCase::Original,
            &[
                TextRun {
                    start: 2,
                    end: 5,
                    text_case: Some(TextCase::Upper),
                    ..Default::default()
                },
                TextRun {
                    start: 0,
                    end: 2,
                    text_case: Some(TextCase::Lower),
                    ..Default::default()
                },
            ],
        );
        assert_eq!(unsorted.text, "abCDE");
    }

    #[test]
    fn issue_8211_unicode_titlecase_digraphs_ligatures_and_scripts() {
        // Digraphs, German sharp-s, Latin ligatures, Armenian ligature, Greek ypogegrammeni, Georgian.
        assert_eq!(display_text("ǆungla", TextCase::Title, &[]).text, "ǅungla");
        assert_eq!(display_text("Ǆungla", TextCase::Title, &[]).text, "ǅungla");
        assert_eq!(display_text("ǉubav", TextCase::Title, &[]).text, "ǈubav");
        assert_eq!(display_text("ǌiva", TextCase::Title, &[]).text, "ǋiva");
        assert_eq!(display_text("ǳ", TextCase::Title, &[]).text, "ǲ");
        assert_eq!(display_text("ßa", TextCase::Title, &[]).text, "Ssa");
        assert_eq!(display_text("ﬃce", TextCase::Title, &[]).text, "Ffice");
        assert_eq!(display_text("ﬁle", TextCase::Title, &[]).text, "File");
        assert_eq!(display_text("ﬅop", TextCase::Title, &[]).text, "Stop");
        assert_eq!(display_text("և", TextCase::Title, &[]).text, "\u{0535}\u{0582}");
        assert_eq!(display_text("ᾀ", TextCase::Title, &[]).text, "ᾈ");
        assert_eq!(display_text("ა", TextCase::Title, &[]).text, "ა");

        // Negative control: TextCase::Upper still produces full uppercase.
        assert_eq!(display_text("ǆungla", TextCase::Upper, &[]).text, "ǄUNGLA");
        assert_eq!(display_text("ßa", TextCase::Upper, &[]).text, "SSA");
        assert_eq!(display_text("ﬃce", TextCase::Upper, &[]).text, "FFICE");

        // UTF-16 offset mapping stays exact across expanding titlecase ligatures.
        let ffi = display_text("ﬃce", TextCase::Title, &[]);
        assert_eq!(ffi.text, "Ffice");
        assert_eq!(ffi.starts, vec![0, 0, 0, 1, 2, 3]);
        assert_eq!(ffi.ends, vec![0, 1, 1, 1, 2, 3]);
    }
}
