use super::{
    Error, FigExporter, Map, Node, Value, color_json, guid_json, parse_color_rgba,
    unresolved_single_face_sketch_style,
};
use crate::layout::SizeMode;
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use futureox_design_formats::fig::OPEN_TYPE_FEATURES;
use serde_json::json;

fn fig_style_name(weight: f32, italic: bool) -> &'static str {
    let w = if weight.is_finite() { weight } else { 400. };
    match (w, italic) {
        (w, false) if w < 150. => "Thin",
        (w, true) if w < 150. => "Thin Italic",
        (w, false) if w < 250. => "Extra Light",
        (w, true) if w < 250. => "Extra Light Italic",
        (w, false) if w < 350. => "Light",
        (w, true) if w < 350. => "Light Italic",
        (w, false) if w < 450. => "Regular",
        (w, true) if w < 450. => "Italic",
        (w, false) if w < 550. => "Medium",
        (w, true) if w < 550. => "Medium Italic",
        (w, false) if w < 650. => "Semi Bold",
        (w, true) if w < 650. => "Semi Bold Italic",
        (w, false) if w < 750. => "Bold",
        (w, true) if w < 750. => "Bold Italic",
        (w, false) if w < 850. => "Extra Bold",
        (w, true) if w < 850. => "Extra Bold Italic",
        (_, false) => "Black",
        (_, true) => "Black Italic",
    }
}
// Layer defaults and TextData.styleOverrideTable entries are both
// NodeChange messages, with the same FontVariation[] field.
fn font_variations(
    axes: &[crate::font::TextVariation],
    weight: Option<(usize, f32)>,
) -> Result<Value, Error> {
    let mut values = Vec::with_capacity(axes.len());
    for axis in axes {
        let bytes = axis
            .tag
            .as_bytes()
            .try_into()
            .map_err(|_| Error::Malformed("invalid OpenType axis tag".into()))?;
        values.push(json!({"axisTag": u32::from_be_bytes(bytes),
                           "axisName": axis.tag, "value": axis.value}));
    }
    if let Some((slot, value)) = weight {
        values.insert(
            slot.min(values.len()),
            json!({
                "axisTag": u32::from_be_bytes(*b"wght"), "axisName":"wght", "value":value
            }),
        );
    }
    Ok(Value::Array(values))
}

fn encode_open_type(features: &[String], node: &mut Map<String, Value>) {
    // Use the shaper's own parser for -liga, liga=0, +kern, etc. Exclude
    // a tag with a scoped, non-boolean or conflicting value rather than
    // promoting a range to a whole-layer setting. Tags absent from Kiwi's
    // OpenTypeFeature enum (tnum/pnum/lnum/onum/frac/smcp/c2sc/sups/subs)
    // ride Figma's native fontVariant* fields.
    let parsed: Vec<futureox_design_text::Feature> =
        features.iter().filter_map(|s| s.parse().ok()).collect();
    let (mut on, mut off) = (Vec::new(), Vec::new());
    let (mut smcp, mut c2sc) = (false, false);
    for (i, feature) in parsed.iter().enumerate() {
        if parsed[..i].iter().any(|f| f.tag == feature.tag)
            || parsed[i..].iter().any(|f| {
                f.tag == feature.tag
                    && (f.start != 0
                        || f.end != u32::MAX
                        || f.value > 1
                        || f.value != feature.value)
            })
        {
            continue;
        }
        let mut tag = feature.tag.to_be_bytes();
        // Feature tags are case-sensitive. FIG imports use lowercase.
        if tag.iter().any(u8::is_ascii_uppercase) {
            continue;
        }
        if feature.value == 1 {
            match &tag {
                b"lnum" => {
                    node.insert("fontVariantNumericFigure".into(), json!("LINING"));
                    continue;
                }
                b"onum" => {
                    node.insert("fontVariantNumericFigure".into(), json!("OLDSTYLE"));
                    continue;
                }
                b"pnum" => {
                    node.insert("fontVariantNumericSpacing".into(), json!("PROPORTIONAL"));
                    continue;
                }
                b"tnum" => {
                    node.insert("fontVariantNumericSpacing".into(), json!("TABULAR"));
                    continue;
                }
                b"frac" => {
                    node.insert("fontVariantNumericFraction".into(), json!("DIAGONAL"));
                    continue;
                }
                b"smcp" => {
                    smcp = true;
                    continue;
                }
                b"c2sc" => {
                    c2sc = true;
                    continue;
                }
                b"subs" => {
                    node.insert("fontVariantPosition".into(), json!("SUB"));
                    continue;
                }
                b"sups" => {
                    node.insert("fontVariantPosition".into(), json!("SUPER"));
                    continue;
                }
                _ => {}
            }
        }
        tag.make_ascii_uppercase();
        if let Some(name) = OPEN_TYPE_FEATURES
            .iter()
            .find(|name| name.as_bytes() == tag)
        {
            let switches = if feature.value == 1 {
                &mut on
            } else {
                &mut off
            };
            switches.push(json!(name));
        }
    }
    if c2sc {
        node.insert("fontVariantCaps".into(), json!("ALL_SMALL"));
    } else if smcp {
        node.insert("fontVariantCaps".into(), json!("SMALL"));
    }
    if !on.is_empty() {
        node.insert("toggledOnOTFeatures".into(), Value::Array(on));
    }
    if !off.is_empty() {
        node.insert("toggledOffOTFeatures".into(), Value::Array(off));
    }
}
fn fig_wrap_style(style: &str) -> Option<&'static str> {
    match style {
        "balance" => Some("BALANCE"),
        "pretty" => Some("PRETTY"),
        _ => None,
    }
}

pub(super) fn unrepresentable_text_style(style: &crate::font::TextStyle) -> Option<&'static str> {
    if !style.fallbacks.is_empty() {
        return Some("font fallbacks");
    }
    if matches!(
        style.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) {
        return Some("a Sketch text line box");
    }
    if !style.list.is_empty() && style.list != "none" {
        return Some("a text list");
    }
    if !matches!(
        style.wrap_style.as_str(),
        "" | "auto" | "balance" | "pretty"
    ) {
        return Some("this text wrap");
    }
    if !matches!(style.truncation.as_str(), "" | "none" | "ending") {
        return Some("this text truncation");
    }
    None
}
fn write_text_typography_fields(style: &crate::font::TextStyle, target: &mut Map<String, Value>) {
    if style.leading_trim == "cap-height" {
        target.insert("leadingTrim".into(), json!("CAP_HEIGHT"));
    }
    if style.hanging_punctuation {
        target.insert("hangingPunctuation".into(), json!(true));
    }
    if style.hanging_list {
        target.insert("hangingList".into(), json!(true));
    }
    if style.writing_mode == "vertical" {
        target.insert("textWritingMode".into(), json!("VERTICAL"));
    }
}

pub(super) fn write_line_direction(direction: &str, line: &mut Map<String, Value>) {
    match direction {
        "rtl" => {
            line.insert("directionality".into(), json!("RTL"));
            line.insert("directionalityIntent".into(), json!("EXPLICIT"));
            line.insert("sourceDirectionality".into(), json!("RTL"));
        }
        "ltr" => {
            line.insert("directionality".into(), json!("LTR"));
            line.insert("directionalityIntent".into(), json!("EXPLICIT"));
            line.insert("sourceDirectionality".into(), json!("LTR"));
        }
        _ => {}
    }
}
// Figma Desktop writes user-entered percentages as RAW em multiples.
// PERCENT is relative to the font's intrinsic line height; 100 is Auto.
fn fig_line_height(style: &crate::font::TextStyle) -> Value {
    if style.line_height_auto {
        json!({ "units": "PERCENT", "value": 100. })
    } else if let Some(px) = style.line_height_pixels {
        json!({ "units": "PIXELS", "value": px })
    } else {
        json!({ "units": "RAW", "value": style.line_height })
    }
}
fn write_text_alignment(style: &crate::font::TextStyle, record: &mut Map<String, Value>) {
    let horizontal = match style.align.as_str() {
        "center" => "CENTER",
        "end" | "right" => "RIGHT",
        "justify" => "JUSTIFIED",
        _ => "LEFT",
    };
    let vertical = match style.vertical_align.as_str() {
        "middle" | "center" => "CENTER",
        "bottom" => "BOTTOM",
        _ => "TOP",
    };
    record.insert("textAlignHorizontal".into(), json!(horizontal));
    record.insert("textAlignVertical".into(), json!(vertical));
}

fn fig_paragraph_align(align: &str) -> &'static str {
    match align {
        "center" => "CENTER",
        "end" => "RIGHT",
        "justify" => "JUSTIFIED",
        _ => "LEFT",
    }
}

impl FigExporter<'_> {
    pub(super) fn write_text_style(
        &mut self,
        style: &crate::font::TextStyle,
        style_id: &str,
        node: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let font_source = self
            .doc
            .design_system
            .as_ref()
            .and_then(|s| s.font_sources.get(style_id));
        let original_resolved = font_source.is_some_and(|s| {
            s.style
                .as_deref()
                .is_some_and(|name| s.resolved.contains(name))
        });
        let retained_face = if original_resolved {
            None
        } else {
            let containers = self
                .doc
                .design_system
                .as_ref()
                .map(|s| &s.sketch_containers);
            containers
                .and_then(|c| c.get("figStyleFontFaces"))
                .and_then(|map| map.get(style_id))
                .and_then(|entry| {
                    let parsed = super::super::face::Name::parse(entry)?;
                    let stored_weight = entry.get("weight").and_then(Value::as_f64);
                    let stored_italic = entry.get("italic").and_then(Value::as_bool);
                    let unchanged = match (stored_weight, stored_italic) {
                        (Some(w), Some(it)) => {
                            (w - f64::from(style.weight)).abs() <= 0.5 && it == style.italic
                        }
                        _ => {
                            let parsed_weight =
                                super::super::style_weight(&parsed.style).unwrap_or(400.);
                            let parsed_italic = super::super::style_italic(&parsed.style);
                            (parsed_weight - style.weight).abs() <= 0.5
                                && parsed_italic == style.italic
                        }
                    };
                    if unchanged {
                        Some(parsed)
                    } else {
                        let adapted = super::super::face::Name {
                            family: parsed.family,
                            style: fig_style_name(style.weight, style.italic).into(),
                            postscript: String::new(),
                        };
                        adapted.valid().then_some(adapted)
                    }
                })
                .or_else(|| {
                    let family = containers?
                        .get("figStyleFontFamilies")?
                        .get(style_id)?
                        .as_str()?;
                    let candidate = super::super::face::Name {
                        family: family.to_owned(),
                        style: fig_style_name(style.weight, style.italic).into(),
                        postscript: String::new(),
                    };
                    candidate.valid().then_some(candidate)
                })
        };
        let style_hint = font_source
            .and_then(|s| s.style.as_deref())
            .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
        let face = self.selected_face(
            &style.font_id,
            retained_face.as_ref(),
            style_hint,
            style.weight,
            style.italic,
        );
        let source_identity_present = retained_face.is_some()
            || style_hint.is_some()
            || font_source.is_some_and(|s| {
                s.style
                    .as_deref()
                    .is_some_and(|st| !st.trim().is_empty())
                    || s.digest.is_some()
            });
        if !(style.font_id == "default"
            && !source_identity_present
            && face.family == "Inter"
            && face.style == "Regular"
            && face.postscript.is_empty())
        {
            node.insert("fontName".into(), json!(face));
        }
        node.insert("fontSize".into(), json!(16.0));
        let mut td = Map::new();
        td.insert("characters".into(), json!(""));
        if matches!(style.direction.as_str(), "rtl" | "ltr") {
            let mut line = Map::new();
            line.insert("lineType".into(), json!("PLAIN"));
            line.insert("indentationLevel".into(), json!(0));
            write_line_direction(&style.direction, &mut line);
            td.insert("lines".into(), Value::Array(vec![Value::Object(line)]));
        }
        node.insert("textData".into(), Value::Object(td));
        write_text_alignment(style, node);
        write_text_typography_fields(style, node);
        node.insert("lineHeight".into(), fig_line_height(style));
        node.insert(
            "letterSpacing".into(),
            json!({ "units": "PIXELS", "value": style.letter_spacing }),
        );
        if style.paragraph_spacing > 0. {
            node.insert("paragraphSpacing".into(), json!(style.paragraph_spacing));
        }
        if style.paragraph_indent != 0. {
            node.insert("paragraphIndent".into(), json!(style.paragraph_indent));
        }
        if style.text_case != crate::font::TextCase::Original {
            let case = match style.text_case {
                crate::font::TextCase::Upper => "UPPER",
                crate::font::TextCase::Lower => "LOWER",
                crate::font::TextCase::Title => "TITLE",
                crate::font::TextCase::SmallCaps => "SMALL_CAPS",
                crate::font::TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                crate::font::TextCase::Original => "ORIGINAL",
            };
            node.insert("textCase".into(), json!(case));
        }
        if let Some(wrap) = fig_wrap_style(&style.wrap_style) {
            node.insert("textWrapStyle".into(), json!(wrap));
        }
        if style.truncation == "ending" {
            node.insert("textTruncation".into(), json!("ENDING"));
            if let Some(max_lines) = style.max_lines {
                node.insert("maxLines".into(), json!(max_lines as i64));
            }
        }
        if let Some(spacing) = style.list_spacing {
            node.insert("listSpacing".into(), json!(spacing));
        }
        encode_open_type(&style.features, node);
        let has_weight = style
            .variations
            .iter()
            .any(|axis| axis.tag.eq_ignore_ascii_case("wght"));
        let weight = (!has_weight
            && (style.weight - 400.).abs() > 0.01
            && (style.weight - 700.).abs() > 0.01)
            .then_some((0usize, style.weight));
        if !style.variations.is_empty() || weight.is_some() {
            node.insert(
                "fontVariations".into(),
                font_variations(&style.variations, weight)?,
            );
        }
        Ok(())
    }

    pub(super) fn font_has_wght(&mut self, id: &str) -> bool {
        if let Some(&cached) = self.font_has_wght.get(id) {
            return cached;
        }
        let has_wght = self
            .doc
            .fonts
            .get(id)
            .and_then(|resource| {
                let b64 = resource.data.rsplit(',').next()?;
                let bytes = BASE64.decode(b64).ok()?;
                let face = ttf_parser::Face::parse(&bytes, resource.index).ok()?;
                Some(
                    face.variation_axes()
                        .into_iter()
                        .any(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght")),
                )
            })
            .unwrap_or(false);
        self.font_has_wght.insert(id.to_owned(), has_wght);
        has_wght
    }

    pub(super) fn selected_face(
        &mut self,
        id: &str,
        source: Option<&super::super::face::Name>,
        source_hint: Option<&str>,
        weight: f32,
        italic: bool,
    ) -> super::super::face::Name {
        use super::super::face::Name;
        let fallback_style = fig_style_name(weight, italic);
        if let Some(resource) = self.doc.fonts.get(id) {
            let has_wght = self.font_has_wght(id);
            let face = self
                .font_names
                .entry(id.to_owned())
                .or_insert_with(|| Name::resource(resource));
            if let Some(face) = face {
                // A named instance and the variable font's default instance
                // can share a PostScript name. Keep the attested source
                // style only for the same family and physical face.
                if let Some(original) = source.filter(|n| {
                    n.family == face.family
                        && ((!n.postscript.is_empty() && n.postscript == face.postscript)
                            || (n.postscript.is_empty() && n.style == face.style))
                }) {
                    return original.clone();
                }
                let mut resolved = face.clone();
                if has_wght {
                    let is_italic = italic || super::super::style_italic(&resolved.style);
                    resolved.style = fig_style_name(weight, is_italic).into();
                }
                return resolved;
            }
        }
        if id == "default" {
            if let Some(name) = source {
                return name.clone();
            }
            if let Some(hint) = source_hint.filter(|s| {
                !s.trim().is_empty() && s.len() <= 200 && !s.chars().any(char::is_control)
            }) {
                let hint_italic = italic || super::super::style_italic(hint);
                let hint_weight = if (weight - 400.).abs() <= 0.5 {
                    hint.rsplit_once('-')
                        .and_then(|(_, suffix)| super::super::style_weight(suffix))
                        .unwrap_or(weight)
                } else {
                    weight
                };
                let hint_style = fig_style_name(hint_weight, hint_italic);
                let family = hint
                    .split('-')
                    .next()
                    .filter(|f| !f.trim().is_empty())
                    .unwrap_or(hint);
                let candidate = Name {
                    family: family.trim().to_owned(),
                    style: hint_style.into(),
                    postscript: if hint.contains(' ') {
                        String::new()
                    } else {
                        hint.to_owned()
                    },
                };
                if candidate.valid() {
                    return candidate;
                }
            }
        }
        Name::fallback(fallback_style)
    }

    pub(super) fn encode_text_fields(
        &mut self,
        n: &Node,
        m: &mut Map<String, Value>,
    ) -> Result<(), Error> {
        let style = n.text_style.as_deref().cloned().unwrap_or_default();
        let node_key = self
            .node_guids
            .get(&n.id)
            .map(|&(session, local)| format!("{session}:{local}"));
        let weights = super::super::weight::WeightSlots::read(self.doc, n);
        let retained_source = crate::interop::sketch_binding(self.doc, n, "sketchSourceFonts")
            .and_then(|s| serde_json::from_str::<crate::design_system::FontSource>(s).ok());
        let font_source = self
            .doc
            .design_system
            .as_ref()
            .and_then(|s| s.font_sources.get(&n.id))
            .or(retained_source.as_ref());
        if retained_source.is_some() && unresolved_single_face_sketch_style(&style, n) {
            m.insert("futureoxFallbackWeight".into(), json!(style.weight));
            // The shortest decimal survives the archive without binary32
            // rounding moving a baseline across a half-pixel boundary.
            m.insert(
                "futureoxAutoLineHeight".into(),
                json!(style.line_height.to_string()),
            );
        }
        let layer_hint = font_source
            .and_then(|s| s.style.as_deref())
            .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
        let base = self.selected_face(
            &style.font_id,
            weights.names.layer.as_ref(),
            layer_hint,
            style.weight,
            style.italic,
        );
        let source_identity_present = font_source.is_some_and(|source| {
            source
                .style
                .as_deref()
                .is_some_and(|style| !style.trim().is_empty())
                || !source.runs.is_empty()
                || source.digest.is_some()
                || !source.run_digests.is_empty()
        });
        let default_inter_regular = style.font_id == "default"
            && !source_identity_present
            && weights.names.layer.is_none()
            && base.family == "Inter"
            && base.style == "Regular"
            && base.postscript.is_empty();
        if !default_inter_regular {
            m.insert("fontName".into(), json!(base));
        }
        m.insert("fontSize".into(), json!(n.font_size.max(1.)));
        write_text_alignment(&style, m);
        write_text_typography_fields(&style, m);

        let s = n.sizing_value();
        let auto_resize = match (s.width, s.height) {
            (SizeMode::Hug, SizeMode::Hug) => "WIDTH_AND_HEIGHT",
            (_, SizeMode::Hug) => "HEIGHT",
            _ => "NONE",
        };
        m.insert("textAutoResize".into(), json!(auto_resize));
        // FIG has no Sketch line box. Retain the source metric next to the
        // archive so our own reader restores the first baseline instead of
        // re-deriving a Figma pixel line box from the same numbers.
        let local_baseline = style.line_box_baseline.is_empty()
            && !style.line_height_auto
            && (style.vertical_align == "bottom" || self.retention.sketch_analytic_png);
        let retained_baseline = if local_baseline {
            Some("futureox-default")
        } else if matches!(
            style.line_box_baseline.as_str(),
            "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
        ) {
            Some(style.line_box_baseline.as_str())
        } else {
            None
        };
        if let Some(baseline) = retained_baseline
            && let Some(&(session, local)) = self.node_guids.get(&n.id)
        {
            if self.retained_line_box_baselines.len() >= 512 {
                self.note_fidelity("text-line-box-retention-truncated", "textStyle", Some(&n.id));
            } else {
                self.retained_line_box_baselines
                    .insert(format!("{session}:{local}"), baseline.to_owned());
                if local_baseline {
                    self.note_fidelity("text-default-baseline-retained-for-futureox", "textStyle", Some(&n.id));
                }
            }
        }
        // FIG fixed-size text re-imports wrapping; report the layout loss.
        if !style.wrap && auto_resize != "WIDTH_AND_HEIGHT" {
            self.note_fidelity("text-fixed-width-without-wrap-not-expressible-in-fig", "textStyle", Some(&n.id));
        }
        m.insert("lineHeight".into(), fig_line_height(&style));
        m.insert(
            "letterSpacing".into(),
            json!({ "units": "PIXELS", "value": style.letter_spacing }),
        );
        self.retain_local_auto_line_height(n, &style);
        if style.paragraph_spacing > 0. {
            m.insert("paragraphSpacing".into(), json!(style.paragraph_spacing));
        }
        if style.paragraph_indent != 0. {
            m.insert("paragraphIndent".into(), json!(style.paragraph_indent));
        }
        {
            use crate::font::TextCase;
            if style.text_case != TextCase::Original {
                let fcase = match style.text_case {
                    TextCase::Upper => "UPPER",
                    TextCase::Lower => "LOWER",
                    TextCase::Title => "TITLE",
                    TextCase::SmallCaps => "SMALL_CAPS",
                    TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                    TextCase::Original => "ORIGINAL",
                };
                m.insert("textCase".into(), json!(fcase));
            }
        }
        // Ending truncation also applies to a fixed height without a cap.
        if style.truncation == "ending" {
            if let Some(max_lines) = style.max_lines {
                m.insert("maxLines".into(), json!(max_lines as i64));
            }
            m.insert("textTruncation".into(), json!("ENDING"));
        }
        if let Some(wrap) = fig_wrap_style(&style.wrap_style) {
            m.insert("textWrapStyle".into(), json!(wrap));
        }
        if let Some(spacing) = style.list_spacing {
            m.insert("listSpacing".into(), json!(spacing));
        }
        encode_open_type(&style.features, m);
        let base_has_wght = self.font_has_wght(&style.font_id);
        let weight = weights
            .layer
            .filter(|_| n.text_style.is_some())
            .map(|i| (i, style.weight))
            .or_else(|| {
                (n.text_style.is_some() && base_has_wght)
                    .then_some((style.variations.len(), style.weight))
            });
        if weight.is_some() || !style.variations.is_empty() {
            m.insert(
                "fontVariations".into(),
                font_variations(&style.variations, weight)?,
            );
        }

        let mut td = Map::new();
        td.insert("characters".into(), json!(n.text));
        let utf16_len = n.text.encode_utf16().count();
        let mut predicted_run_weights = vec![None; n.text_runs.len()];
        let mut emitted_run_indices: Vec<usize> = Vec::new();
        if !n.text_runs.is_empty() && utf16_len > 0 {
            let mut char_ids = vec![0u64; utf16_len];
            let mut table = Vec::new();
            for (ri, run) in n.text_runs.iter().enumerate() {
                let style_id = (ri + 1) as u64;
                let start = run.start.min(utf16_len);
                let end = run.end.min(utf16_len);
                if start >= end {
                    continue;
                }
                emitted_run_indices.push(ri);
                for slot in &mut char_ids[start..end] {
                    *slot = style_id;
                }
                let mut entry = Map::new();
                entry.insert("styleID".into(), json!(style_id));
                let id = run.font_id.as_deref().unwrap_or(&style.font_id);
                let run_has_wght = self.font_has_wght(id);
                let weight = weights.position(run).zip(run.weight).or_else(|| {
                    run.weight.filter(|_| run_has_wght).map(|w| {
                        (
                            run.variations.as_deref().unwrap_or(&style.variations).len(),
                            w,
                        )
                    })
                });
                if weight.is_some() || run.variations.is_some() {
                    let axes = run.variations.as_deref().unwrap_or(&style.variations);
                    entry.insert("fontVariations".into(), font_variations(axes, weight)?);
                }
                if let Some(sz) = run.font_size {
                    entry.insert("fontSize".into(), json!(sz));
                }
                let original = weights.names.range(run);
                let run_hint = font_source
                    .and_then(|s| s.runs.get(&ri.to_string()))
                    .map(String::as_str)
                    .filter(|name| font_source.is_none_or(|s| !s.resolved.contains(*name)));
                // With an attested base, a clear or an explicit numeric axis
                // needs no new FontName. Keep an absent override inherited.
                let run_italic = run.italic.unwrap_or(style.italic);
                let italic_override = run.italic.is_some_and(|v| v != style.italic);
                let inherits = original.is_none()
                    && weights.names.layer.is_some()
                    && id == style.font_id
                    && !italic_override
                    && (weight.is_some()
                        || run.weight.is_none()
                        || run.weight == super::super::style_weight(&base.style));
                if !inherits
                    && (original.is_some()
                        || run.font_id.is_some()
                        || run.weight.is_some()
                        || italic_override)
                {
                    let run_weight = run.weight.unwrap_or(style.weight);
                    let fstyle = fig_style_name(run_weight, run_italic);
                    let name = if original.is_none()
                        && id == style.font_id
                        && weights.names.layer.is_some()
                    {
                        super::super::face::Name {
                            family: base.family.clone(),
                            style: fstyle.into(),
                            postscript: String::new(),
                        }
                    } else {
                        self.selected_face(id, original, run_hint, run_weight, run_italic)
                    };
                    let default_run = id == "default"
                        && original.is_none()
                        && run_hint.is_none()
                        && !source_identity_present
                        && weights.names.layer.is_none()
                        && !italic_override
                        && name.family == "Inter"
                        && name.style == "Regular"
                        && name.postscript.is_empty();
                    if !default_run {
                        entry.insert("fontName".into(), json!(name));
                    }
                }
                let run_color_var = n
                    .bindings
                    .get(&format!("textRuns.{ri}.color"))
                    .and_then(|id| self.var_guids.get(id).copied());
                if let Some(col) = &run.color {
                    let mut rgba = parse_color_rgba(self.doc, col)?;
                    let op = rgba[3];
                    rgba[3] = 1.0;
                    let mut paint = json!({
                        "type": "SOLID",
                        "color": color_json(rgba),
                        "opacity": op,
                        "visible": true,
                        "blendMode": "NORMAL",
                    });
                    if let Some(vgid) = run_color_var {
                        paint.as_object_mut().unwrap().insert(
                            "colorVar".into(),
                            json!({
                                "dataType": "ALIAS",
                                "resolvedDataType": "COLOR",
                                "value": { "alias": { "guid": guid_json(vgid) } },
                            }),
                        );
                    }
                    entry.insert("fillPaints".into(), json!([paint]));
                } else if let Some(vgid) = run_color_var {
                    entry.insert(
                        "fillPaints".into(),
                        json!([{
                            "type": "SOLID",
                            "color": color_json([0., 0., 0., 1.]),
                            "opacity": 1.0,
                            "visible": true,
                            "blendMode": "NORMAL",
                            "colorVar": {
                                "dataType": "ALIAS",
                                "resolvedDataType": "COLOR",
                                "value": { "alias": { "guid": guid_json(vgid) } },
                            },
                        }]),
                    );
                }
                if run.underline {
                    entry.insert("textDecoration".into(), json!("UNDERLINE"));
                } else if run.strikethrough {
                    entry.insert("textDecoration".into(), json!("STRIKETHROUGH"));
                }
                if let Some(ls) = run.letter_spacing {
                    entry.insert(
                        "letterSpacing".into(),
                        json!({ "units": "PIXELS", "value": ls }),
                    );
                }
                if let Some(lh) = run.line_height {
                    entry.insert("lineHeight".into(), json!({ "units": "RAW", "value": lh }));
                }
                if let Some(paragraph) = run.paragraph.as_ref() {
                    // FIG keeps paragraph formatting on the same per-segment
                    // override record. A fixed paragraph line height becomes an
                    // explicit pixel line box; a min/max range has no
                    // single-number form and must not be flattened silently.
                    match paragraph.fixed_line_height() {
                        Some(pixels) => {
                            if run.line_height.is_some() {
                                self.note_fidelity(
                                    "text-segment-and-paragraph-line-height-not-both-expressible-in-fig",
                                    "textRuns",
                                    Some(&n.id),
                                );
                            }
                            entry.insert(
                                "lineHeight".into(),
                                json!({ "units": "PIXELS", "value": pixels }),
                            );
                            self.note_fidelity(
                                "text-paragraph-line-height-reexpressed-as-segment-line-height",
                                "textRuns",
                                Some(&n.id),
                            );
                        }
                        None if paragraph.minimum_line_height > 0.
                            || paragraph.maximum_line_height > 0. =>
                        {
                            self.note_fidelity(
                                "text-paragraph-line-height-range-not-expressible-in-fig",
                                "textRuns",
                                Some(&n.id),
                            );
                        }
                        None => {}
                    }
                    self.retain_paragraph(node_key.as_deref(), n, ri, paragraph, run.line_height);
                    // An omitted metric inherits the layer value. Keep an explicit
                    // zero when a paragraph resets a nonzero layer default.
                    if paragraph.spacing != 0. || style.paragraph_spacing != 0. {
                        entry.insert("paragraphSpacing".into(), json!(paragraph.spacing));
                    }
                    if paragraph.indent != 0. || style.paragraph_indent != 0. {
                        entry.insert("paragraphIndent".into(), json!(paragraph.indent));
                    }
                    // Written only when the paragraph differs from the layer
                    // alignment: an identical value carries no information and
                    // must not change an otherwise byte-identical archive.
                    if fig_paragraph_align(&paragraph.align)
                        != fig_paragraph_align(style.align.as_str())
                    {
                        entry.insert(
                            "textAlignHorizontal".into(),
                            json!(fig_paragraph_align(&paragraph.align)),
                        );
                    }
                }
                if let Some(tc) = &run.text_case {
                    use crate::font::TextCase;
                    let fcase = match tc {
                        TextCase::Upper => "UPPER",
                        TextCase::Lower => "LOWER",
                        TextCase::Title => "TITLE",
                        TextCase::SmallCaps => "SMALL_CAPS",
                        TextCase::SmallCapsForced => "SMALL_CAPS_FORCED",
                        TextCase::Original => "ORIGINAL",
                    };
                    entry.insert("textCase".into(), json!(fcase));
                }
                if let Some(url) = &run.link {
                    entry.insert(
                        "hyperlink".into(),
                        json!({ "url": url, "openInNewTab": true }),
                    );
                }
                if let Some(run_feats) = run.features.as_deref() {
                    if !run_feats.is_empty() {
                        encode_open_type(run_feats, &mut entry);
                    } else if !style.features.is_empty() {
                        // Explicit empty run features clear inherited layer features.
                        for key in [
                            "fontVariantNumericFigure",
                            "fontVariantNumericSpacing",
                            "fontVariantNumericFraction",
                            "fontVariantCaps",
                            "fontVariantPosition",
                        ] {
                            if m.contains_key(key) {
                                entry.insert(key.into(), json!("NORMAL"));
                            }
                        }
                        if let Some(base_on) = m.get("toggledOnOTFeatures").cloned() {
                            entry.insert("toggledOffOTFeatures".into(), base_on);
                        }
                    }
                }
                let entry_value = Value::Object(entry);
                predicted_run_weights[ri] = super::retention::predicted_entry_weight(&entry_value);
                table.push(entry_value);
            }
            if !table.is_empty() {
                td.insert(
                    "characterStyleIDs".into(),
                    super::super::text_indices::native_ids(&n.text, &char_ids),
                );
                td.insert("styleOverrideTable".into(), Value::Array(table));
            }
        }
        if let Some(key) = node_key.as_deref()
            && let Some(source) = font_source
        {
            let valid_digest = |digest: &str| {
                digest.len() == 40 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
            };
            let valid_name = |name: &str| {
                !name.trim().is_empty() && name.len() <= 200 && !name.chars().any(char::is_control)
            };
            let mut retained = Map::new();
            let retained_style = source.style.as_deref().filter(|s| valid_name(s));
            if let Some(style_name) = retained_style {
                retained.insert("style".into(), json!(style_name));
            }
            let has_digest = retained_style.is_some()
                && source
                    .digest
                    .as_deref()
                    .filter(|digest| valid_digest(digest))
                    .map(|digest| {
                        retained.insert("digest".into(), json!(digest));
                    })
                    .is_some();
            let mut runs = Map::new();
            let mut run_digests = Map::new();
            for (emitted_idx, &orig_ri) in emitted_run_indices.iter().enumerate() {
                let orig_key = orig_ri.to_string();
                let Some(name) = source.runs.get(&orig_key).filter(|name| valid_name(name)) else {
                    continue;
                };
                let emitted_key = emitted_idx.to_string();
                runs.insert(emitted_key.clone(), json!(name));
                if let Some(digest) = source
                    .run_digests
                    .get(&orig_key)
                    .filter(|digest| valid_digest(digest))
                {
                    run_digests.insert(emitted_key, json!(digest));
                }
            }
            if !runs.is_empty() {
                retained.insert("runs".into(), Value::Object(runs));
            }
            let has_run_digests = !run_digests.is_empty();
            if has_run_digests {
                retained.insert("runDigests".into(), Value::Object(run_digests));
            }
            if (has_digest || has_run_digests)
                && self.retained_font_sources.len() < 512
                && !self.retained_font_sources.contains_key(key)
            {
                self.retained_font_sources
                    .insert(key.to_owned(), Value::Object(retained));
            }
        }
        self.retain_text_fields_meta(
            node_key.as_deref(),
            n,
            &style,
            &base,
            m,
            &predicted_run_weights,
        );
        if let Some(lines) = super::overlay::encode_text_lines(n, &style) {
            td.insert("lines".into(), Value::Array(lines));
        }
        m.insert("textData".into(), Value::Object(td));
        Ok(())
    }
}
