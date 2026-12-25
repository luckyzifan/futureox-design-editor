use super::*;

/// Per-segment runs recovered from a kiwi `textData` payload
/// (`characterStyleIDs` + `styleOverrideTable`), shared by TEXT/TABLE_CELL
/// nodes and STICKY boards: whiteboard stickies carry the same per-segment
/// style fields on their textData. Runs merge adjacent characters that share
/// one style id; entries are NodeChange partials keyed by `styleID`. Keys
/// with no kernel home are reported instead of vanishing.
pub(crate) fn styled_text_runs(
    td: &Value,
    characters: &str,
    display_p3: bool,
    font_size: f64,
    base_decoration: Option<&str>,
    base_italic: bool,
    untranslated: &mut Vec<String>,
    weights: &mut weight::WeightSlots,
) -> Vec<crate::font::TextRun> {
    let style_ids = text_indices::utf16_ids(
        characters,
        td.get("characterStyleIDs")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice),
    );
    let empty_table = Vec::new();
    let table = td
        .get("styleOverrideTable")
        .and_then(Value::as_array)
        .unwrap_or(&empty_table);
    if table.is_empty() || style_ids.is_empty() {
        return Vec::new();
    }
    let table_map: Option<std::collections::HashMap<u64, &Value>> = if table.len() > 4 {
        let mut map = std::collections::HashMap::with_capacity(table.len());
        for e in table {
            if let Some(id) = e.get("styleID").and_then(Value::as_u64) {
                map.entry(id).or_insert(e);
            }
        }
        Some(map)
    } else {
        None
    };
    let entry_of = |id: &Value| -> Option<&Value> {
        let id = id.as_u64()?;
        if id == 0 {
            return None;
        }
        if let Some(map) = &table_map {
            map.get(&id).copied()
        } else {
            table
                .iter()
                .find(|e| e.get("styleID").and_then(Value::as_u64) == Some(id))
        }
    };
    let mut runs = Vec::new();
    let mut dropped: Vec<String> = Vec::new();
    let mut utf16 = 0usize;
    use unicode_segmentation::UnicodeSegmentation;
    let mut graphemes = characters.graphemes(true).peekable();
    while let Some(g) = graphemes.next() {
        let len: usize = g.encode_utf16().count();
        let entry = style_ids.get(utf16).and_then(entry_of);
        if entry.is_none() {
            utf16 += len;
            continue;
        }
        let start = utf16;
        let mut end = utf16 + len;
        // extend the run while subsequent graphemes share the same style id
        while let Some(next) = graphemes.peek() {
            let next_len: usize = next.encode_utf16().count();
            let next_id = style_ids.get(end);
            let cur_id = style_ids.get(start);
            if next_id.is_some() && next_id == cur_id {
                end += next_len;
                graphemes.next();
            } else {
                break;
            }
        }
        utf16 = end;
        let entry = entry.expect("checked");
        if let Some(name) = face::Name::parse(&entry["fontName"])
            && style_ids
                .get(start..end)
                .is_some_and(|ids| ids.iter().all(|v| v == &ids[0]))
        {
            weights.names.ranges.push((start, end, name));
        }
        let variations = entry.get("fontVariations").and_then(|items| {
            // A UTF-16 style change inside a grapheme cannot become a
            // whole-grapheme axis override.
            let axes = style_ids
                .get(start..end)
                .filter(|ids| ids.iter().all(|v| v == &ids[0]))
                .and_then(|_| range_font_variations(items));
            if axes.is_none() {
                dropped.push("fontVariations".into());
            }
            axes
        });
        let (axes, axis_weight) = match variations {
            Some((axes, weight)) => (Some(axes), weight),
            None => (None, None),
        };
        let run_style = entry.get("fontName").and_then(|f| str_of(f, "style"));
        let mut run = crate::font::TextRun {
            variations: axes,
            features: None,
            paragraph: None,
            text_case: text_case_of(str_of(entry, "textCase")),
            color: None,
            underline: false,
            italic: run_style.map(style_italic).filter(|&it| it || base_italic),
            strikethrough: false,
            link: None,
            start,
            end,
            font_id: None,
            font_size: None,
            weight: None,
            letter_spacing: None,
            line_height: None,
            baseline_offset: None,
        };
        if let Some(size) = entry.get("fontSize").and_then(Value::as_f64) {
            run.font_size = Some(size.max(1.));
        }
        if let Some(weight) = run_style.and_then(style_weight) {
            run.weight = Some(weight);
        }
        if let Some((slot, value)) = axis_weight {
            run.weight = Some(value);
            weights.ranges.push([start, end, slot]);
        }
        if let Some(paint) = entry
            .get("fillPaints")
            .and_then(Value::as_array)
            .and_then(|ps| {
                ps.iter()
                    .find(|p| p.get("visible").and_then(Value::as_bool).unwrap_or(true))
            })
            && let Some(color) = paint.get("color")
        {
            let product =
                alpha_of(Some(color)) * paint.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
            let alpha = if product.is_finite() {
                product.clamp(0., 1.)
            } else {
                1.
            };
            run.color = Some(fig_color(color, display_p3, alpha));
        }
        if let Some(link) = entry.get("hyperlink").filter(|v| !v.is_null()) {
            if let Some(url) = str_of(link, "url").filter(|u| !u.is_empty()) {
                if valid_text_link(url) {
                    run.link = Some(url.to_owned());
                } else {
                    dropped.push(format!("hyperlink.url={url}"));
                }
            }
        }
        match str_of(entry, "textDecoration").or(base_decoration) {
            Some("UNDERLINE") => run.underline = true,
            Some("STRIKETHROUGH") => run.strikethrough = true,
            _ => {}
        }
        if let Some(dec_style) =
            str_of(entry, "textDecorationStyle").filter(|s| !matches!(*s, "SOLID" | "NONE"))
        {
            dropped.push(format!("textDecorationStyle={dec_style}"));
        }
        if bool_of(entry, "textDecorationSkipInk") == Some(false) {
            dropped.push("textDecorationSkipInk=false".into());
        }
        if entry
            .get("textDecorationThickness")
            .is_some_and(|v| !v.is_null())
        {
            dropped.push("textDecorationThickness".into());
        }
        if entry
            .get("textDecorationOffset")
            .is_some_and(|v| !v.is_null())
        {
            dropped.push("textDecorationOffset".into());
        }
        let metric_size = run.font_size.unwrap_or(font_size).max(1.);
        if let Some(v) = entry.get("lineHeight").filter(|v| !v.is_null()) {
            match line_height_multiplier(v, metric_size) {
                Some(multiplier) if (0.1..=10.).contains(&multiplier) => {
                    run.line_height = Some(multiplier)
                }
                _ => dropped.push(format!("lineHeight={v}")),
            }
        }
        if let Some(v) = entry.get("letterSpacing").filter(|v| !v.is_null()) {
            match letter_spacing_px(v, metric_size) {
                Some(pixels) if pixels.is_finite() && pixels.abs() <= 1000. => {
                    run.letter_spacing = Some(pixels)
                }
                _ => dropped.push(format!("letterSpacing={v}")),
            }
        }
        // Paragraph formatting rides the same per-segment override record.
        // Keeping it on the run preserves the authored paragraph instead of
        // collapsing every segment onto the layer's uniform paragraph.
        let paragraph_spacing = entry
            .get("paragraphSpacing")
            .filter(|v| !v.is_null())
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && v.abs() <= 1e5);
        let paragraph_indent = entry
            .get("paragraphIndent")
            .filter(|v| !v.is_null())
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && v.abs() <= 1e5);
        let paragraph_align = match str_of(entry, "textAlignHorizontal") {
            None => None,
            Some("LEFT") => Some("start"),
            Some("CENTER") => Some("center"),
            Some("RIGHT") => Some("end"),
            Some("JUSTIFIED") => Some("justify"),
            Some(other) => {
                dropped.push(format!("textAlignHorizontal={other}"));
                None
            }
        };
        if paragraph_spacing.is_some() || paragraph_indent.is_some() || paragraph_align.is_some() {
            run.paragraph = Some(crate::font::TextParagraph {
                align: paragraph_align.unwrap_or("start").to_owned(),
                spacing: paragraph_spacing.unwrap_or(0.),
                indent: paragraph_indent.unwrap_or(0.),
                ..crate::font::TextParagraph::default()
            });
        }
        if entry.get("paragraphSpacing").is_some_and(|v| !v.is_null())
            && paragraph_spacing.is_none()
        {
            dropped.push(format!("paragraphSpacing={}", entry["paragraphSpacing"]));
        }
        if entry.get("paragraphIndent").is_some_and(|v| !v.is_null()) && paragraph_indent.is_none()
        {
            dropped.push(format!("paragraphIndent={}", entry["paragraphIndent"]));
        }
        if let Some(case) = str_of(entry, "textCase").filter(|c| !TEXT_CASES.contains(c)) {
            dropped.push(format!("textCase={case}"));
        }
        let has_run_ot = entry.get("toggledOnOTFeatures").is_some()
            || entry.get("toggledOffOTFeatures").is_some()
            || entry.get("fontVariantCommonLigatures").is_some()
            || entry.get("fontVariantContextualLigatures").is_some()
            || entry.get("fontVariantDiscretionaryLigatures").is_some()
            || entry.get("fontVariantHistoricalLigatures").is_some()
            || entry.get("fontVariantOrdinal").is_some()
            || entry.get("fontVariantSlashedZero").is_some()
            || entry.get("fontVariantNumericFigure").is_some()
            || entry.get("fontVariantNumericSpacing").is_some()
            || entry.get("fontVariantNumericFraction").is_some()
            || entry.get("fontVariantCaps").is_some()
            || entry.get("fontVariantPosition").is_some();
        if has_run_ot {
            if style_ids
                .get(start..end)
                .is_some_and(|ids| ids.iter().all(|v| v == &ids[0]))
            {
                let mut run_features: Vec<String> = Vec::new();
                let mut explicit_clear = false;
                let mut valid_ot = true;
                let mut add_run_feat = |tag: &str, on: bool, valid: &mut bool| {
                    let off = format!("-{tag}");
                    run_features.retain(|f| f != tag && f != &off);
                    let feat = if on { tag.to_owned() } else { off };
                    if feat.parse::<futureox_design_text::Feature>().is_ok() {
                        run_features.push(feat);
                    } else {
                        *valid = false;
                    }
                };
                for (field, tags) in [
                    ("fontVariantCommonLigatures", &["liga", "clig"][..]),
                    ("fontVariantContextualLigatures", &["calt"][..]),
                    ("fontVariantDiscretionaryLigatures", &["dlig"][..]),
                    ("fontVariantHistoricalLigatures", &["hlig"][..]),
                    ("fontVariantOrdinal", &["ordn"][..]),
                    ("fontVariantSlashedZero", &["zero"][..]),
                ] {
                    if let Some(v) = entry.get(field) {
                        if let Some(enabled) = v.as_bool() {
                            for &tag in tags {
                                add_run_feat(tag, enabled, &mut valid_ot);
                            }
                        } else if !v.is_null() {
                            valid_ot = false;
                        }
                    }
                }
                match str_of(entry, "fontVariantNumericFigure") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("LINING") => add_run_feat("lnum", true, &mut valid_ot),
                    Some("OLDSTYLE") => add_run_feat("onum", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantNumericSpacing") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("PROPORTIONAL") => add_run_feat("pnum", true, &mut valid_ot),
                    Some("TABULAR") => add_run_feat("tnum", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantNumericFraction") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("DIAGONAL") => add_run_feat("frac", true, &mut valid_ot),
                    Some("STACKED") => add_run_feat("afrc", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantCaps") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("SMALL") => add_run_feat("smcp", true, &mut valid_ot),
                    Some("ALL_SMALL") => {
                        add_run_feat("smcp", true, &mut valid_ot);
                        add_run_feat("c2sc", true, &mut valid_ot);
                    }
                    Some("PETITE") => add_run_feat("pcap", true, &mut valid_ot),
                    Some("ALL_PETITE") => {
                        add_run_feat("pcap", true, &mut valid_ot);
                        add_run_feat("c2pc", true, &mut valid_ot);
                    }
                    Some("UNICASE") => add_run_feat("unic", true, &mut valid_ot),
                    Some("TITLING") => add_run_feat("titl", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                match str_of(entry, "fontVariantPosition") {
                    Some("NORMAL") => explicit_clear = true,
                    Some("SUB") => add_run_feat("subs", true, &mut valid_ot),
                    Some("SUPER") => add_run_feat("sups", true, &mut valid_ot),
                    Some(_) => valid_ot = false,
                    None => {}
                }
                for (field, on) in [
                    ("toggledOnOTFeatures", true),
                    ("toggledOffOTFeatures", false),
                ] {
                    if let Some(tags) = entry.get(field) {
                        if let Some(arr) = tags.as_array() {
                            for tag in arr {
                                if let Some(s) = tag.as_str() {
                                    let low = s.to_ascii_lowercase();
                                    add_run_feat(&low, on, &mut valid_ot);
                                } else {
                                    valid_ot = false;
                                }
                            }
                        } else {
                            valid_ot = false;
                        }
                    }
                }
                if valid_ot && run_features.len() <= 16 {
                    if !run_features.is_empty() || explicit_clear {
                        run.features = Some(run_features);
                    }
                } else {
                    dropped.push("openTypeFeatures".into());
                }
            } else {
                dropped.push("openTypeFeatures".into());
            }
        }
        runs.push(run);
    }
    if !runs.is_empty() && matches!(base_decoration, Some("UNDERLINE" | "STRIKETHROUGH")) {
        let underline = base_decoration == Some("UNDERLINE");
        let total_utf16 = utf16;
        let mut with_gaps = Vec::with_capacity(runs.len() * 2 + 1);
        let mut cursor = 0usize;
        for run in runs {
            if cursor < run.start {
                with_gaps.push(crate::font::TextRun {
                    underline,
                    strikethrough: !underline,
                    start: cursor,
                    end: run.start,
                    ..crate::font::TextRun::default()
                });
            }
            cursor = run.end;
            with_gaps.push(run);
        }
        if cursor < total_utf16 {
            with_gaps.push(crate::font::TextRun {
                underline,
                strikethrough: !underline,
                start: cursor,
                end: total_utf16,
                ..crate::font::TextRun::default()
            });
        }
        runs = with_gaps;
    }
    if !dropped.is_empty() {
        let mut seen: Vec<&String> = Vec::new();
        for d in &dropped {
            if !seen.contains(&d) {
                seen.push(d);
            }
        }
        untranslated.push(format!(
            "textSegments[{}]",
            seen.into_iter().cloned().collect::<Vec<_>>().join(",")
        ));
    }
    runs
}

/// A range may replace all inherited axes, including with an empty list.
/// Keep malformed records out of the replacement path.
pub(super) fn range_font_variations(
    items: &Value,
) -> Option<(Vec<crate::font::TextVariation>, Option<(usize, f32)>)> {
    let items = items.as_array().filter(|v| v.len() <= 17)?;
    let mut axes: Vec<_> = items
        .iter()
        .map(|item| {
            let tag = if let Some(raw) = item.get("axisTag") {
                let bytes = u32::try_from(raw.as_u64()?).ok()?.to_be_bytes();
                std::str::from_utf8(&bytes).ok()?.to_owned()
            } else {
                item.get("axisName")?
                    .as_str()
                    .filter(|v| v.len() == 4)?
                    .to_owned()
            };
            Some(crate::font::TextVariation {
                tag,
                value: item.get("value")?.as_f64()?,
            })
        })
        .collect::<Option<_>>()?;
    let weight = if let Some(slot) = axes.iter().position(|axis| axis.tag == "wght") {
        let value = axes.remove(slot).value;
        if !(1. ..=1000.).contains(&value) {
            return None;
        }
        Some((slot, value as f32))
    } else {
        None
    };
    crate::font::valid_run_variations(&axes).then_some((axes, weight))
}

pub(super) fn push_note(notes: &mut Vec<String>, message: &str) {
    if notes.iter().all(|note| note != message) {
        notes.push(message.to_owned());
    }
}

pub(super) fn paragraph_byte_ranges(text: &str) -> Vec<std::ops::Range<usize>> {
    let mut paragraphs = Vec::new();
    let mut start = 0usize;
    for (byte, character) in text.char_indices() {
        if matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            if character == '\n' && byte > 0 && text.as_bytes()[byte - 1] == b'\r' {
                start = byte + 1;
                continue;
            }
            paragraphs.push(start..byte);
            start = byte + character.len_utf8();
        }
    }
    paragraphs.push(start..text.len());
    paragraphs
}

pub(super) fn indentation_level(value: &Value, notes: &mut Vec<String>) -> u8 {
    let Some(level) = value.get("indentationLevel").and_then(Value::as_i64) else {
        if value.get("indentationLevel").is_some() {
            push_note(notes, "indentationLevel is not an integer and was ignored");
        }
        return 0;
    };
    if (0..=4).contains(&level) {
        return level as u8;
    }
    push_note(
        notes,
        &format!(
            "indentationLevel={level} is outside 0..=4; the list uses the nearest supported level"
        ),
    );
    level.clamp(0, 4) as u8
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum FigListKind {
    Plain,
    Bullet,
    Ordered,
    Checklist,
}

pub(super) fn line_list_kind(line_type: &str, notes: &mut Vec<String>) -> FigListKind {
    match line_type {
        "PLAIN" => FigListKind::Plain,
        "ORDERED_LIST" => FigListKind::Ordered,
        "UNORDERED_LIST" => FigListKind::Bullet,
        "CHECKLIST" => FigListKind::Checklist,
        other => {
            push_note(notes, &format!("lineType={other} is not applied"));
            FigListKind::Plain
        }
    }
}

pub(super) fn listed_paragraph(
    style: &crate::font::TextStyle,
    list: &str,
    level: u8,
    list_start_offset: Option<u32>,
    is_first_line_of_list: bool,
    checklist_checked: Option<bool>,
) -> crate::font::TextParagraph {
    crate::font::TextParagraph {
        align: style.align.clone(),
        spacing: style.paragraph_spacing,
        indent: style.paragraph_indent,
        list: list.into(),
        list_level: (level > 0).then_some(level),
        list_start_offset,
        is_first_line_of_list: is_first_line_of_list.then_some(true),
        checklist_checked: (list == "checklist").then_some(checklist_checked.unwrap_or(false)),
        ..crate::font::TextParagraph::default()
    }
}

#[derive(Clone, Copy)]
struct FigListItem {
    kind: FigListKind,
    level: u8,
    list_start_offset: Option<u32>,
    is_first_line_of_list: bool,
    checklist_checked: bool,
}

fn merge_list_paragraph(
    existing: Option<&crate::font::TextParagraph>,
    incoming: crate::font::TextParagraph,
) -> crate::font::TextParagraph {
    let Some(existing) = existing else {
        return incoming;
    };
    let mut merged = existing.clone();
    merged.list = incoming.list;
    merged.list_level = incoming.list_level;
    merged.list_start_offset = incoming.list_start_offset;
    merged.is_first_line_of_list = incoming.is_first_line_of_list;
    merged.checklist_checked = incoming.checklist_checked;
    merged
}

pub(super) fn attach_paragraph(
    runs: &mut Vec<crate::font::TextRun>,
    start: usize,
    end: usize,
    paragraph: crate::font::TextParagraph,
    next_paragraph_start: Option<usize>,
) {
    if start >= end {
        return;
    }
    runs.sort_by_key(|run| run.start);
    if let Some(index) = runs
        .iter()
        .position(|run| run.start <= start && start < run.end)
    {
        if runs[index].start == start {
            if let Some(next_start) = next_paragraph_start
                && runs[index].end > next_start
            {
                let mut tail = runs[index].clone();
                tail.start = next_start;
                runs[index].end = next_start;
                runs.insert(index + 1, tail);
            }
            let merged = merge_list_paragraph(runs[index].paragraph.as_ref(), paragraph);
            runs[index].paragraph = Some(merged);
            return;
        }
        let mut right = runs[index].clone();
        let tail = next_paragraph_start
            .filter(|&next_start| right.end > next_start)
            .map(|next_start| {
                let mut t = runs[index].clone();
                t.start = next_start;
                t.end = right.end;
                right.end = next_start;
                t
            });
        runs[index].end = start;
        right.start = start;
        right.paragraph = Some(merge_list_paragraph(right.paragraph.as_ref(), paragraph));
        runs.insert(index + 1, right);
        if let Some(tail) = tail {
            runs.insert(index + 2, tail);
        }
        return;
    }
    let next = runs
        .iter()
        .find(|run| run.start > start)
        .map(|run| run.start)
        .unwrap_or(end);
    let run_end = next.min(end);
    if run_end > start {
        runs.push(crate::font::TextRun {
            paragraph: Some(paragraph),
            start,
            end: run_end,
            ..crate::font::TextRun::default()
        });
        runs.sort_by_key(|run| run.start);
    }
}

pub(super) fn apply_line_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    let lines = text_data.get("lines").and_then(Value::as_array);
    if text_data.get("lines").is_some() && lines.is_none() {
        push_note(notes, "textData.lines is not an array and was not applied");
    }
    if let Some(lines) = lines.filter(|lines| !lines.is_empty()) {
        // Detect explicit RTL/LTR directionality from Figma 2025 `lines[].directionality` or `sourceDirectionality`.
        let mut rtl_count = 0usize;
        let mut ltr_count = 0usize;
        let mut explicit_ltr = false;
        for line in lines {
            let source_dir = str_of(line, "sourceDirectionality");
            let resolved_dir = str_of(line, "directionality");
            let explicit = str_of(line, "directionalityIntent") == Some("EXPLICIT");
            match resolved_dir.or(source_dir) {
                Some("RTL") => rtl_count += 1,
                Some("LTR") => {
                    ltr_count += 1;
                    if source_dir == Some("LTR") || (resolved_dir == Some("LTR") && explicit) {
                        explicit_ltr = true;
                    }
                }
                _ => {
                    if source_dir == Some("RTL") {
                        rtl_count += 1;
                    } else if source_dir == Some("LTR") {
                        ltr_count += 1;
                        explicit_ltr = true;
                    }
                }
            }
        }
        if rtl_count > 0 {
            style.direction = "rtl".into();
            if ltr_count > 0 {
                push_note(
                    notes,
                    "textData.lines contains mixed LTR/RTL paragraphs; applied rtl direction to layer",
                );
            }
        } else if explicit_ltr {
            style.direction = "ltr".into();
        }
        let paragraphs = paragraph_byte_ranges(characters);
        let apply_count = lines.len().min(paragraphs.len());
        if lines.len() != paragraphs.len() {
            push_note(
                notes,
                &format!(
                    "textData.lines ({}) does not match paragraphs ({}); applied list styles to {apply_count} overlapping paragraphs",
                    lines.len(),
                    paragraphs.len()
                ),
            );
        }
        let mut items = Vec::with_capacity(apply_count);
        for line in lines.iter().take(apply_count) {
            let kind = line_list_kind(str_of(line, "lineType").unwrap_or("PLAIN"), notes);
            let list_start_offset = match line.get("listStartOffset") {
                None | Some(Value::Null) => None,
                Some(value) => match value.as_i64() {
                    Some(offset) if offset == 0 => None,
                    Some(offset) if (1..=100_000).contains(&offset) => Some(offset as u32),
                    _ => {
                        push_note(notes, &format!("listStartOffset={value} was ignored"));
                        None
                    }
                },
            };
            let is_first_line_of_list = bool_of(line, "isFirstLineOfList") == Some(true);
            let checklist_checked = bool_of(line, "isLineChecked") == Some(true)
                || bool_of(line, "checked") == Some(true);
            items.push(FigListItem {
                kind,
                level: indentation_level(line, notes),
                list_start_offset,
                is_first_line_of_list,
                checklist_checked,
            });
        }
        let executable: Vec<Option<(&str, FigListItem)>> = items
            .iter()
            .map(|item| match item.kind {
                FigListKind::Bullet => Some(("bullet", *item)),
                FigListKind::Ordered => Some(("ordered", *item)),
                FigListKind::Checklist => Some(("checklist", *item)),
                FigListKind::Plain => None,
            })
            .collect();
        let listed: Vec<(&str, FigListItem)> = executable
            .iter()
            .flatten()
            .map(|(kind, item)| (*kind, *item))
            .collect();
        let uniform_metadata = !listed.is_empty()
            && listed.iter().enumerate().all(|(index, (kind, item))| {
                if index == 0 {
                    return true;
                }
                let first = listed[0].1;
                match *kind {
                    "ordered" => item.list_start_offset.is_none() && !item.is_first_line_of_list,
                    "checklist" => item.checklist_checked == first.checklist_checked,
                    _ => true,
                }
            });
        if !listed.is_empty()
            && apply_count == paragraphs.len()
            && executable.iter().all(Option::is_some)
            && listed
                .iter()
                .all(|(kind, item)| *kind == listed[0].0 && item.level == listed[0].1.level)
            && uniform_metadata
        {
            let (kind, item) = listed[0];
            style.list = kind.into();
            style.list_level = (item.level > 0).then_some(item.level);
            style.list_start_offset = (kind == "ordered")
                .then_some(item.list_start_offset)
                .flatten();
            style.checklist_checked = (kind == "checklist").then_some(item.checklist_checked);
            style.is_first_line_of_list = None;
            return;
        }
        style.list.clear();
        style.list_level = None;
        style.list_start_offset = None;
        style.is_first_line_of_list = None;
        style.checklist_checked = None;
        if listed.is_empty() {
            return;
        }
        let mut byte_cursor = 0usize;
        let mut utf16_cursor = 0usize;
        for (para_idx, (paragraph, item)) in paragraphs.iter().zip(&executable).enumerate() {
            let Some((kind, item)) = item else { continue };
            if paragraph.start > byte_cursor {
                utf16_cursor += characters[byte_cursor..paragraph.start]
                    .encode_utf16()
                    .count();
                byte_cursor = paragraph.start;
            }
            let start = utf16_cursor;
            let end = if paragraph.end > paragraph.start {
                utf16_cursor += characters[paragraph.start..paragraph.end]
                    .encode_utf16()
                    .count();
                byte_cursor = paragraph.end;
                utf16_cursor
            } else if let Some(next) = characters
                .get(paragraph.start..)
                .and_then(|s| s.chars().next())
            {
                start + next.len_utf16()
            } else {
                start
            };
            if end <= start {
                push_note(notes, "an empty trailing list item was not styled");
                continue;
            }
            let next_paragraph_start = paragraphs.get(para_idx + 1).map(|next_para| {
                utf16_cursor
                    + characters[byte_cursor..next_para.start]
                        .encode_utf16()
                        .count()
            });
            attach_paragraph(
                runs,
                start,
                end,
                listed_paragraph(
                    style,
                    kind,
                    item.level,
                    item.list_start_offset,
                    item.is_first_line_of_list,
                    Some(item.checklist_checked),
                ),
                next_paragraph_start,
            );
        }
        return;
    }
    let Some(data) = change.get("textListData") else {
        return;
    };
    let level = indentation_level(data, notes);
    match str_of(data, "bulletType") {
        Some("ORDERED") => {
            style.list = "ordered".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("UNORDERED") => {
            style.list = "bullet".into();
            style.list_level = (level > 0).then_some(level);
        }
        Some("CHECKLIST") => {
            style.list = "checklist".into();
            style.list_level = (level > 0).then_some(level);
            style.checklist_checked = bool_of(data, "isLineChecked")
                .or_else(|| bool_of(data, "checked"))
                .or(Some(false));
        }
        Some("INDENT") => push_note(
            notes,
            "textListData.bulletType=INDENT is not drawn as a list marker",
        ),
        Some("NO_LIST") | None => {}
        Some(other) => push_note(
            notes,
            &format!("textListData.bulletType={other} is not applied"),
        ),
    }
    if let Some(number) = data.get("lineNumber").and_then(Value::as_i64) {
        if (2..=100_000).contains(&number) && style.list == "ordered" {
            style.list_start_offset = Some(number as u32);
        } else if number != 0 && number != 1 {
            push_note(
                notes,
                &format!(
                    "textListData.lineNumber={number} is not applied; ordered items start at 1"
                ),
            );
        }
    }
}

pub(super) fn valid_text_link(url: &str) -> bool {
    crate::prototype::valid_text_link_url(url)
}

pub(super) fn attach_link(runs: &mut Vec<crate::font::TextRun>, characters: &str, url: &str) {
    let end = characters.encode_utf16().count();
    if end == 0 {
        return;
    }
    runs.sort_by_key(|run| run.start);
    let mut cursor = 0usize;
    let mut index = 0usize;
    let mut extra = Vec::new();
    while cursor < end {
        if index < runs.len() && runs[index].start <= cursor && cursor < runs[index].end {
            if runs[index].link.is_none() {
                runs[index].link = Some(url.to_owned());
            }
            cursor = runs[index].end;
            index += 1;
            continue;
        }
        if index < runs.len() && runs[index].start < cursor {
            index += 1;
            continue;
        }
        let next = if index < runs.len() {
            runs[index].start
        } else {
            end
        };
        if next <= cursor {
            break;
        }
        extra.push(crate::font::TextRun {
            link: Some(url.to_owned()),
            start: cursor,
            end: next.min(end),
            ..crate::font::TextRun::default()
        });
        cursor = next.min(end);
    }
    runs.extend(extra);
    runs.sort_by_key(|run| run.start);
}

pub(super) fn apply_hyperlink(
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    change: &Value,
    notes: &mut Vec<String>,
) {
    let Some(link) = change.get("hyperlink") else {
        return;
    };
    if bool_of(link, "openInNewTab") == Some(true) {
        push_note(notes, "hyperlink.openInNewTab is not applied");
    }
    if link.get("guid").is_some() || link.get("cmsTarget").is_some() {
        push_note(notes, "hyperlink target other than a URL was not applied");
    }
    let Some(url) = str_of(link, "url").filter(|url| !url.is_empty()) else {
        if link.get("url").is_some() {
            push_note(notes, "hyperlink.url is empty and was not applied");
        }
        return;
    };
    if !valid_text_link(url) {
        push_note(notes, &format!("hyperlink.url={url} was not applied"));
        return;
    }
    if characters.is_empty() {
        push_note(
            notes,
            &format!("hyperlink.url={url} was not applied to empty text"),
        );
        return;
    }
    attach_link(runs, characters, url);
}

/// FIG schema 106 list lines, layer hyperlinks, maxLines and hangingList.
/// Ordered and unordered lines use the existing list layout. Checklist,
/// maxLines and hanging markers stay explicit compatibility notes.
pub(crate) fn apply_fig_text_lists(
    style: &mut crate::font::TextStyle,
    runs: &mut Vec<crate::font::TextRun>,
    characters: &str,
    text_data: &Value,
    change: &Value,
    notes: &mut Vec<String>,
) {
    apply_line_lists(style, runs, characters, text_data, change, notes);
    apply_hyperlink(runs, characters, change, notes);
    if let Some(value) = change.get("maxLines") {
        match value.as_i64() {
            Some(lines) if (1..=10_000).contains(&lines) && style.truncation == "ending" => {
                style.max_lines = Some(lines as u32);
            }
            Some(lines) if lines > 0 => push_note(
                notes,
                &format!("maxLines={lines} is not applied; the full string stays editable"),
            ),
            Some(lines) if lines < 0 => {
                push_note(notes, &format!("maxLines={lines} is not applied"))
            }
            Some(_) => {
                style.max_lines = None;
            }
            None => push_note(notes, &format!("maxLines={value} is not applied")),
        }
    }
    match bool_of(change, "hangingPunctuation") {
        Some(true) => {
            style.hanging_punctuation = true;
        }
        Some(false) | None if change.get("hangingPunctuation").is_none() => {}
        Some(false) => {
            style.hanging_punctuation = false;
        }
        None => push_note(
            notes,
            "hangingPunctuation is not a boolean and was not applied",
        ),
    }
    match bool_of(change, "hangingList") {
        Some(true) => {
            style.hanging_list = true;
        }
        Some(false) | None if change.get("hangingList").is_none() => {}
        Some(false) => {
            style.hanging_list = false;
        }
        None => push_note(notes, "hangingList is not a boolean and was not applied"),
    }
}

pub(super) struct ParsedFigGridTracks {
    pub(super) columns: usize,
    pub(super) fill_rows: bool,
    pub(super) has_flex_row: bool,
    pub(super) grid_columns: Vec<GridTrack>,
    pub(super) grid_rows: Vec<GridTrack>,
    pub(super) col_ids: Vec<(u64, u64)>,
    pub(super) row_ids: Vec<(u64, u64)>,
}

pub(super) fn guid_pair_of(v: Option<&Value>) -> Option<(u64, u64)> {
    let v = v?;
    Some((v.get("sessionID")?.as_u64()?, v.get("localID")?.as_u64()?))
}

pub(super) fn sorted_fig_entries(entries: &[Value]) -> Vec<&Value> {
    let mut ordered: Vec<(usize, &Value)> = entries.iter().enumerate().collect();
    ordered.sort_by(|(ia, a), (ib, b)| {
        let pa = str_of(a, "position").unwrap_or("");
        let pb = str_of(b, "position").unwrap_or("");
        pa.cmp(pb).then_with(|| ia.cmp(ib))
    });
    ordered.into_iter().map(|(_, v)| v).collect()
}

pub(super) fn parse_fig_grid_tracks(record: &Value) -> Result<Option<ParsedFigGridTracks>, Error> {
    let col_entries = record
        .get("gridColumns")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_entries = record
        .get("gridRows")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let col_sizing = record
        .get("gridColumnsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let row_sizing = record
        .get("gridRowsSizing")
        .and_then(|v| v.get("entries"))
        .and_then(Value::as_array);
    let (Some(cols), Some(rows), Some(col_sz), Some(row_sz)) =
        (col_entries, row_entries, col_sizing, row_sizing)
    else {
        return Err(layout_unsupported("stackMode", "GRID"));
    };
    if !(1..=64).contains(&cols.len())
        || !(1..=64).contains(&rows.len())
        || col_sz.len() != cols.len()
        || row_sz.len() != rows.len()
    {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let valid_bound = |bound: Option<&Value>| -> bool {
        let Some(bound) = bound else {
            return false;
        };
        match str_of(bound, "type") {
            Some("HUG") => true,
            Some("FLEX") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0.01..=1e5).contains(&v)),
            Some("FIXED") => bound
                .get("value")
                .and_then(Value::as_f64)
                .is_some_and(|v| v.is_finite() && (0. ..=1e5).contains(&v)),
            _ => false,
        }
    };
    let valid_tracks = |entries: &[Value]| -> bool {
        entries.iter().all(|entry| {
            let min_s = entry.get("trackSize").and_then(|t| t.get("minSizing"));
            let max_s = entry.get("trackSize").and_then(|t| t.get("maxSizing"));
            valid_bound(min_s) && valid_bound(max_s)
        })
    };
    if !valid_tracks(col_sz) || !valid_tracks(row_sz) {
        return Err(layout_unsupported("stackMode", "GRID"));
    }
    let decode_axis =
        |entries: &[Value], sizing: &[Value]| -> Option<(Vec<GridTrack>, Vec<(u64, u64)>)> {
            let ordered = sorted_fig_entries(entries);
            let mut tracks = Vec::with_capacity(ordered.len());
            let mut ids = Vec::with_capacity(ordered.len());
            for (idx, entry) in ordered.into_iter().enumerate() {
                let gid = guid_pair_of(entry.get("id"));
                ids.push(gid.unwrap_or((u64::MAX, idx as u64)));
                let sz_entry = gid
                    .and_then(|target| {
                        sizing
                            .iter()
                            .find(|s| guid_pair_of(s.get("id")) == Some(target))
                    })
                    .or_else(|| sizing.get(idx))?;
                let min_s = sz_entry.get("trackSize")?.get("minSizing")?;
                let max_s = sz_entry.get("trackSize")?.get("maxSizing")?;
                let min_t = str_of(min_s, "type")?;
                let max_t = str_of(max_s, "type")?;
                let min_v = min_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
                let max_v = max_s.get("value").and_then(Value::as_f64).unwrap_or(0.);
                let futureox_flex = sz_entry
                    .get("trackSize")
                    .and_then(|t| t.get("futureoxFlexWeight"))
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && (0.01..=1e5).contains(v));
                let track = match (min_t, max_t) {
                    ("HUG", "HUG") => GridTrack::Hug,
                    ("FIXED", "FIXED") if futureox_flex.is_some() => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Flex(futureox_flex.unwrap()),
                        min: Some(min_v),
                        max: Some(max_v),
                    },
                    ("FIXED", "FIXED") if (min_v - max_v).abs() <= 1e-4 => {
                        GridTrack::Fixed { value: max_v }
                    }
                    ("FLEX", "FLEX") if (min_v - max_v).abs() <= 1e-4 => {
                        GridTrack::Flex { value: max_v }
                    }
                    ("FLEX", "FIXED") => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Flex(min_v),
                        min: None,
                        max: Some(max_v),
                    },
                    ("HUG", "FLEX") => GridTrack::Flex { value: max_v },
                    ("FIXED", "FLEX") if min_v == 0. => GridTrack::Flex { value: max_v },
                    ("FIXED", "FLEX") => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Flex(max_v),
                        min: Some(min_v),
                        max: None,
                    },
                    ("FIXED", "FIXED") => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Hug,
                        min: Some(min_v),
                        max: Some(max_v),
                    },
                    ("FIXED", "HUG") => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Hug,
                        min: Some(min_v),
                        max: None,
                    },
                    ("HUG", "FIXED") => GridTrack::MinMax {
                        base: crate::layout::GridTrackBase::Hug,
                        min: None,
                        max: Some(max_v),
                    },
                    _ => return None,
                };
                if !track.is_valid() {
                    return None;
                }
                tracks.push(track);
            }
            Some((tracks, ids))
        };
    let Some((col_tracks, col_ids)) = decode_axis(cols, col_sz) else {
        return Ok(None);
    };
    let Some((row_tracks, row_ids)) = decode_axis(rows, row_sz) else {
        return Ok(None);
    };
    let is_uniform_flex = |tracks: &[GridTrack]| -> bool {
        let Some(GridTrack::Flex { value: first }) = tracks.first().copied() else {
            return false;
        };
        tracks
            .iter()
            .all(|t| matches!(t, GridTrack::Flex { value } if (*value - first).abs() <= 1e-6))
    };
    let cols_uniform_flex = is_uniform_flex(&col_tracks);
    let rows_uniform_flex = is_uniform_flex(&row_tracks);
    let rows_uniform_hug = row_tracks.iter().all(|t| matches!(t, GridTrack::Hug));
    let has_flex_row = row_tracks.iter().any(|t| t.is_flex());
    Ok(Some(ParsedFigGridTracks {
        columns: col_tracks.len(),
        fill_rows: rows_uniform_flex,
        has_flex_row,
        grid_columns: if cols_uniform_flex {
            Vec::new()
        } else {
            col_tracks
        },
        grid_rows: if (rows_uniform_flex && row_tracks.len() <= 1) || rows_uniform_hug {
            Vec::new()
        } else {
            row_tracks
        },
        col_ids,
        row_ids,
    }))
}

/// Import independent horizontal/vertical grid-cell alignment. STRETCH fills
/// that axis; non-stretch values stay separate on justify_self/align_self.
pub(super) fn apply_fig_grid_child_alignment(
    record: &Value,
    sizing: &mut Sizing,
) -> Result<bool, Error> {
    let grid_align = |field: &str| -> Result<(Align, bool), Error> {
        match enum_str(record, field) {
            None | Some("AUTO") => Ok((Align::Start, false)),
            Some("MIN") => Ok((Align::Start, true)),
            Some("CENTER") => Ok((Align::Center, true)),
            Some("MAX") => Ok((Align::End, true)),
            Some("STRETCH") => Ok((Align::Stretch, true)),
            Some(other) => Err(layout_unsupported(field, other)),
        }
    };
    let (h_align, h_explicit) = grid_align("gridChildHorizontalAlign")?;
    let (v_align, v_explicit) = grid_align("gridChildVerticalAlign")?;
    let mut has_sizing = false;
    if h_explicit && h_align == Align::Stretch {
        sizing.width = SizeMode::Fill;
        has_sizing = true;
    } else if h_explicit {
        sizing.justify_self = Some(h_align);
        has_sizing = true;
    }
    if v_explicit && v_align == Align::Stretch {
        sizing.height = SizeMode::Fill;
        has_sizing = true;
    } else if v_explicit {
        sizing.align_self = Some(v_align);
        has_sizing = true;
    }
    Ok(has_sizing)
}
