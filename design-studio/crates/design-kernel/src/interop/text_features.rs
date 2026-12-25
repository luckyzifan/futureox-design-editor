//! Numeric Core Text selectors from Sketch 238420. Only independent,
//! reversible on/off pairs belong in the whole-layer shaping model.
use crate::{font::TextStyle, scene::Node};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub(super) const DOCUMENT_LIMIT: usize = 1024 * 1024;
const LAYER_LIMIT: usize = 64 * 1024;
const RECEIPT: &str = "sketchSourceOpenTypeRanges";
const SETTINGS: &str = "/attributes/MSAttributedStringFontAttribute/attributes/featureSettings";
const STYLE: &str =
    "/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/featureSettings";

// The off selector of these non-exclusive pairs is the on selector + 1.
// Several other AAT selectors have multiple OpenType aliases. Never infer
// their OpenType tag from a type identifier or a font name.
const PAIRS: &[(&str, u16, u16)] = &[
    ("rlig", 1, 0),
    ("liga", 1, 2),
    ("dlig", 1, 4),
    ("clig", 1, 18),
    ("hlig", 1, 20),
    ("zero", 14, 4),
    ("case", 33, 0),
    ("cpsp", 33, 2),
    ("calt", 36, 0),
    ("swsh", 36, 2),
    ("cswh", 36, 4),
    ("ss01", 35, 2),
    ("ss02", 35, 4),
    ("ss03", 35, 6),
    ("ss04", 35, 8),
    ("ss05", 35, 10),
    ("ss06", 35, 12),
    ("ss07", 35, 14),
    ("ss08", 35, 16),
    ("ss09", 35, 18),
    ("ss10", 35, 20),
    ("ss11", 35, 22),
    ("ss12", 35, 24),
    ("ss13", 35, 26),
    ("ss14", 35, 28),
    ("ss15", 35, 30),
    ("ss16", 35, 32),
    ("ss17", 35, 34),
    ("ss18", 35, 36),
    ("ss19", 35, 38),
    ("ss20", 35, 40),
];

// Exclusive Apple AAT feature types whose individual ON selectors map 1:1 to
// OpenType tags without aliases (verified against CoreText SFNTLayoutTypes.h
// and HarfBuzz aat_layout.rs).
const EXCLUSIVE: &[(&str, u16, u16)] = &[
    ("tnum", 6, 0),
    ("pnum", 6, 1),
    ("sups", 10, 1),
    ("subs", 10, 2),
    ("ordn", 10, 3),
    ("sinf", 10, 4),
    ("afrc", 11, 1),
    ("frac", 11, 2),
    ("onum", 21, 0),
    ("lnum", 21, 1),
    ("smcp", 37, 1),
    ("pcap", 37, 2),
    ("c2sc", 38, 1),
    ("c2pc", 38, 2),
];

fn is_exclusive_kind(kind: u16) -> bool {
    EXCLUSIVE.iter().any(|&(_, k, _)| k == kind)
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Selector {
    #[serde(rename = "CTFeatureTypeIdentifier")]
    kind: u16,
    #[serde(rename = "CTFeatureSelectorIdentifier")]
    value: u16,
}

fn settings(value: Option<&Value>) -> Option<Vec<Selector>> {
    let Some(value) = value else {
        return Some(vec![]);
    };
    let items = value.as_array()?;
    if items.len() > 256 {
        return None;
    }
    items
        .iter()
        .map(|v| {
            v.as_object()?;
            Selector::deserialize(v).ok()
        })
        .collect()
}

pub(super) fn sketch_baseline_offset(attributes: &Value) -> Option<f64> {
    attributes
        .get("NSBaselineOffset")
        .or_else(|| attributes.get("NSBaselineOffsetAttributeName"))
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && value.abs() <= 4096.)
}

pub(super) fn valid(value: &Value) -> bool {
    settings(Some(value)).is_some()
}

fn decode(values: &[Selector]) -> Option<Vec<String>> {
    if values.len() > 16 {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut seen_exclusive = BTreeSet::new();
    values
        .iter()
        .map(|s| {
            if let Some(&(tag, _, on)) = PAIRS
                .iter()
                .find(|&&(_, k, on)| k == s.kind && on == (s.value & !1))
            {
                if !seen.insert(tag) {
                    return None;
                }
                return Some(if s.value == on {
                    tag.into()
                } else {
                    format!("-{tag}")
                });
            }
            if let Some(&(tag, k, _)) = EXCLUSIVE
                .iter()
                .find(|&&(_, k, v)| k == s.kind && v == s.value)
            {
                if !seen_exclusive.insert(k) || !seen.insert(tag) {
                    return None;
                }
                return Some(tag.into());
            }
            None
        })
        .collect()
}

#[derive(Serialize, Deserialize)]
struct Ranges {
    digest: [u8; 32],
    style: Vec<Selector>,
    runs: Vec<(u64, u64, Vec<Selector>)>,
}

// Bind unknown selectors to the actual PostScript faces, not the editor's
// temporary fallback font IDs. Size changes do not change the face.
fn digest(text: &str, style: &Value, runs: &[Value]) -> [u8; 32] {
    let mut hash = Sha256::new();
    let mut add = |value: &str| {
        hash.update((value.len() as u64).to_be_bytes());
        hash.update(value.as_bytes());
    };
    add(text);
    add(style
        .pointer("/encodedAttributes/MSAttributedStringFontAttribute/attributes/name")
        .and_then(Value::as_str)
        .unwrap_or_default());
    for run in runs {
        add(run
            .pointer("/attributes/MSAttributedStringFontAttribute/attributes/name")
            .and_then(Value::as_str)
            .unwrap_or_default());
    }
    hash.finalize().into()
}

fn whole_layer(base: Option<&Value>, runs: &[Value], text: &str) -> Option<Vec<String>> {
    let first = runs.first()?.pointer(SETTINGS)?;
    if base.is_some_and(|value| value != first) {
        return None;
    }
    let tags = decode(&settings(Some(first))?)?;
    let mut end = 0_u64;
    for r in runs {
        let start = r["location"].as_u64()?;
        let len = r["length"].as_u64()?;
        if start != end || len == 0 || r.pointer(SETTINGS) != Some(first) {
            return None;
        }
        end = start.checked_add(len)?;
    }
    (end == text.encode_utf16().count() as u64).then_some(tags)
}

fn save_ranges(layer: &Value, runs: &[Value], text: &str, remaining: &mut usize) -> Option<String> {
    // Bound temporary vectors as well as the serialized receipt. Exceeding
    // either limit never changes the existing admission of the text layer.
    if runs.len() > 1024 || *remaining == 0 {
        return None;
    }
    let style = settings(layer.pointer(STYLE))?;
    let mut count = style.len();
    let mut ranges = Vec::new();
    for r in runs {
        let selectors = settings(r.pointer(SETTINGS))?;
        count += selectors.len();
        if count > 1024 {
            return None;
        }
        ranges.push((r["location"].as_u64()?, r["length"].as_u64()?, selectors));
    }
    let saved = Ranges {
        digest: digest(text, &layer["style"]["textStyle"], runs),
        style,
        runs: ranges,
    };
    let raw = serde_json::to_string(&saved).ok()?;
    if raw.len() > LAYER_LIMIT.min(*remaining) {
        return None;
    }
    *remaining -= raw.len();
    Some(raw)
}

pub(super) fn import(
    layer: &Value,
    runs: &[Value],
    node: &mut Node,
    style: &mut TextStyle,
    losses: &mut Vec<String>,
    remaining: &mut usize,
) {
    let base = layer.pointer(STYLE);
    if base.is_none() && !runs.iter().any(|r| r.pointer(SETTINGS).is_some()) {
        return;
    }
    if let Some(tags) = whole_layer(base, runs, &node.text) {
        style.features = tags;
    } else if let Some(raw) = save_ranges(layer, runs, &node.text, remaining) {
        node.bindings.insert(RECEIPT.into(), raw);
        losses.push("Some OpenType settings could not be applied. Keep the text, ranges and fonts unchanged to retain their native selectors.".into());
    } else {
        losses.push("OpenType settings are invalid or exceed the storage limit. Keep the original Sketch file.".into());
    }
}

fn encode_features(raw_features: &[String], losses: &mut Vec<String>) -> Vec<Selector> {
    let features: Vec<futureox_design_text::Feature> =
        raw_features.iter().filter_map(|f| f.parse().ok()).collect();
    let mut selected: Vec<Selector> = Vec::new();
    for f in &features {
        let consistent = f.value <= 1
            && features
                .iter()
                .filter(|other| other.tag == f.tag)
                .all(|other| other.start == 0 && other.end == u32::MAX && other.value == f.value);
        let pair = PAIRS.iter().find(|p| p.0.as_bytes() == f.tag.to_be_bytes());
        if let Some(&(_, kind, on)) = pair
            && consistent
        {
            let entry = Selector {
                kind,
                value: on + u16::from(f.value == 0),
            };
            if !selected.contains(&entry) {
                selected.push(entry);
            }
        } else if let Some(&(_, kind, value)) = EXCLUSIVE
            .iter()
            .find(|p| p.0.as_bytes() == f.tag.to_be_bytes())
            && consistent
            && f.value == 1
        {
            let entry = Selector { kind, value };
            selected.retain(|existing| existing.kind != kind);
            selected.push(entry);
        } else {
            super::note_lossy(losses, "text-opentype-in-userInfo");
        }
    }
    selected
}

fn encode(style: &TextStyle, losses: &mut Vec<String>) -> Vec<Selector> {
    encode_features(&style.features, losses)
}

pub(super) fn parse_style_features(value: Option<&Value>) -> Option<Vec<String>> {
    decode(&settings(Some(value?))?)
}

pub(super) fn style_settings(style: &TextStyle, losses: &mut Vec<String>) -> Option<Value> {
    let selectors = encode(style, losses);
    (!selectors.is_empty()).then(|| json!(selectors))
}

fn selectors_conflict(a: &Selector, b: &Selector) -> bool {
    a.kind == b.kind && (is_exclusive_kind(a.kind) || a.value / 2 == b.value / 2)
}

fn apply(descriptor: &mut Value, retained: &[Selector], whole: &[Selector]) {
    let Some(attributes) = descriptor["attributes"].as_object_mut() else {
        return;
    };
    let mut selectors: Vec<_> = retained
        .iter()
        .filter(|old| !whole.iter().any(|new| selectors_conflict(new, old)))
        .collect();
    selectors.extend(whole);
    if selectors.is_empty() {
        attributes.remove("featureSettings");
    } else {
        attributes.insert("featureSettings".into(), json!(selectors));
    }
}

pub(super) fn export(node: &Node, runs: &mut [Value], style: &mut Value, losses: &mut Vec<String>) {
    let whole = node
        .text_style
        .as_ref()
        .map(|style| encode(style, losses))
        .unwrap_or_default();
    let retained = node
        .bindings
        .get(RECEIPT)
        .filter(|raw| raw.len() <= LAYER_LIMIT)
        .and_then(|raw| serde_json::from_str::<Ranges>(raw).ok())
        .filter(|r| {
            r.digest == digest(&node.text, style, runs)
                && r.style.len() <= 256
                && r.runs.len() == runs.len()
                && runs.iter().zip(&r.runs).all(|(run, (start, len, s))| {
                    s.len() <= 256
                        && run["location"].as_u64() == Some(*start)
                        && run["length"].as_u64() == Some(*len)
                })
        });
    if retained.is_none() && node.bindings.contains_key(RECEIPT) {
        super::note_lossy(losses, "text-opentype-ranges-changed");
    }
    for (i, run) in runs.iter_mut().enumerate() {
        let previous = retained
            .as_ref()
            .map(|r| r.runs[i].2.as_slice())
            .unwrap_or_default();
        let loc = run["location"].as_u64().map(|v| v as usize);
        let len = run["length"].as_u64().map(|v| v as usize);
        let run_selectors = loc.zip(len).and_then(|(start, length)| {
            let end = start.checked_add(length)?;
            let matched = node
                .text_runs
                .iter()
                .find(|r| r.start <= start && end <= r.end && r.features.is_some())?;
            let raw = matched.features.as_deref()?;
            if raw.is_empty() {
                return Some(Vec::new());
            }
            let encoded = encode_features(raw, losses);
            if encoded.is_empty() {
                return None;
            }
            let mut merged: Vec<Selector> = whole
                .iter()
                .filter(|base| !encoded.iter().any(|ovr| selectors_conflict(ovr, base)))
                .cloned()
                .collect();
            merged.extend(encoded);
            Some(merged)
        });
        let effective = run_selectors.as_deref().unwrap_or(&whole);
        apply(
            &mut run["attributes"]["MSAttributedStringFontAttribute"],
            previous,
            effective,
        );
    }
    if let Some(descriptor) =
        style.pointer_mut("/encodedAttributes/MSAttributedStringFontAttribute")
    {
        let previous = retained
            .as_ref()
            .map(|r| r.style.as_slice())
            .unwrap_or_default();
        apply(descriptor, previous, &whole);
    }
}

/// Restore layer defaults together with the already validated sparse text
/// model. Native runs remain authoritative if the outer projection gate misses.
fn restore_text_defaults(
    native: &Node,
    receipt: &Value,
    style: Option<TextStyle>,
    authored: &[crate::font::TextRun],
) -> (f64, Option<Box<TextStyle>>) {
    let valid = |size: f64| (1. ..=4096.).contains(&size);
    let size = receipt
        .get("fontSize")
        .and_then(Value::as_f64)
        .filter(|size| valid(*size))
        .or_else(|| {
            // Legacy receipts omit the default. The exporter emitted native
            // intervals for the sparse runs AND the intervening default text.
            // Infer only when whole native intervals outside an explicit-size
            // authored range agree. Ambiguous or edited ranges keep the native
            // default; never approximate by taking the smallest size.
            if !authored.windows(2).all(|runs| runs[0].end <= runs[1].start) {
                return None;
            }
            let mut inferred = None;
            for range in &native.text_runs {
                let i = authored.partition_point(|run| run.end <= range.start);
                if let Some(run) = authored.get(i)
                    && run.start < range.end
                    && (run.start != range.start || run.end != range.end || run.font_size.is_some())
                {
                    continue;
                }
                let size = range.font_size.filter(|size| valid(*size))?;
                if inferred.is_some_and(|value| value != size) {
                    return None;
                }
                inferred = Some(size);
            }
            inferred
        })
        .unwrap_or(native.font_size);
    (size, style.map(Box::new))
}

/// Restore the sparse authored runs only after the caller verifies that
/// their native projection and font references still match this layer.
pub(super) fn restore_editable_text(
    node: &mut Node,
    receipt: &Value,
    saved_style: Option<TextStyle>,
    mut restored_runs: Vec<crate::font::TextRun>,
    faces: &Value,
    parsed_style_font: Option<String>,
) {
    for (index, run) in restored_runs.iter_mut().enumerate() {
        if run.font_id.as_deref().unwrap_or("default") != "default" {
            continue;
        }
        let parsed = node
            .text_runs
            .binary_search_by_key(&run.start, |parsed| parsed.start)
            .ok()
            .and_then(|position| node.text_runs.get(position))
            .filter(|parsed| parsed.end == run.end)
            .and_then(|parsed| parsed.font_id.as_ref());
        if let Some(name) = parsed.filter(|name| {
            faces["runs"][index.to_string()] == name.as_str()
                || crate::abeezee_font::absent_abeezee_diagnosis(name).is_some()
        }) {
            run.font_id = Some(name.clone());
        }
    }
    (node.font_size, node.text_style) =
        restore_text_defaults(node, receipt, saved_style, &restored_runs);
    node.text_runs = restored_runs.into();
    restore_fallback_paint(node, receipt);
    // The receipt can store the editable fallback while the
    // native descriptor still names the original source face.
    if let Some(style) = node.text_style.as_mut()
        && style.font_id == "default"
        && let Some(name) = parsed_style_font
            .filter(|name| crate::abeezee_font::absent_abeezee_diagnosis(name).is_some())
    {
        style.font_id = name;
    }
    if let Some(style) = node.text_style.as_mut()
        && style.font_id == "default"
        && let Some(name) = faces["style"]
            .as_str()
            .filter(|name| !name.is_empty() && name.len() <= 128)
    {
        style.font_id = name.to_owned();
    }
}

/// Normalize imported Sketch attributedString runs onto valid, non-overlapping
/// UTF-16 grapheme boundaries while keeping per-run native receipts aligned.
pub(super) fn normalize_sketch_text_runs(
    node: &mut Node,
    run_extras: Vec<(Option<i64>, Option<f64>, bool)>,
    default_kerning: bool,
) {
    if node.text_runs.is_empty() {
        if default_kerning {
            node.bindings.insert(
                crate::sketch_keys::TEXT_KERNING.into(),
                json!({"default": true}).to_string(),
            );
        }
        return;
    }
    use unicode_segmentation::UnicodeSegmentation;
    let mut boundaries = vec![0usize];
    let mut utf16 = 0usize;
    for g in node.text.graphemes(true) {
        utf16 += g.encode_utf16().count();
        boundaries.push(utf16);
    }
    let snap_start = |pos: usize| -> usize {
        match boundaries.binary_search(&pos) {
            Ok(i) => boundaries[i],
            Err(i) => boundaries[i.saturating_sub(1)],
        }
    };
    let snap_end = |pos: usize| -> usize {
        match boundaries.binary_search(&pos) {
            Ok(i) => boundaries[i],
            Err(i) => boundaries[i.min(boundaries.len() - 1)],
        }
    };
    let mut normalized = Vec::with_capacity(node.text_runs.len());
    let mut normalized_extras: Vec<(Option<i64>, Option<f64>, bool)> = Vec::new();
    let mut prev_end = 0usize;
    let pending_runs = std::mem::take(&mut node.text_runs);
    let mut indexed: Vec<_> = pending_runs
        .into_iter()
        .enumerate()
        .map(|(index, run)| {
            (
                run,
                run_extras
                    .get(index)
                    .copied()
                    .unwrap_or((None, None, false)),
            )
        })
        .collect();
    indexed.sort_by_key(|(run, _)| run.start);
    for (mut run, extra) in indexed {
        let s = snap_start(run.start.min(utf16)).max(prev_end);
        let e = snap_end(run.end.min(utf16));
        if s < e {
            run.start = s;
            run.end = e;
            prev_end = e;
            normalized.push(run);
            normalized_extras.push(extra);
        }
    }
    node.text_runs = normalized.into();
    let mut underline_styles = serde_json::Map::new();
    let mut run_line_spacings = serde_json::Map::new();
    let mut explicit_kerning = serde_json::Map::new();
    for (index, (underline, line_spacing, kerning)) in normalized_extras.into_iter().enumerate() {
        if let Some(code) = underline {
            underline_styles.insert(index.to_string(), json!(code));
        }
        if let Some(value) = line_spacing {
            run_line_spacings.insert(index.to_string(), json!(value));
        }
        if kerning {
            explicit_kerning.insert(index.to_string(), json!(true));
        }
    }
    if default_kerning {
        explicit_kerning.insert("default".into(), json!(true));
    }
    if !underline_styles.is_empty() {
        node.bindings.insert(
            "sketchUnderlineStyles".into(),
            Value::Object(underline_styles).to_string(),
        );
    }
    if !run_line_spacings.is_empty() {
        node.bindings.insert(
            "sketchParagraphLineSpacing".into(),
            Value::Object(run_line_spacings).to_string(),
        );
    }
    if !explicit_kerning.is_empty() {
        node.bindings.insert(
            crate::sketch_keys::TEXT_KERNING.into(),
            Value::Object(explicit_kerning).to_string(),
        );
    }
}

/// Sketch reads a simple text color from the attributed string. Preserve
/// the editable separation between a solid sRGB color and its paint alpha
/// without emitting a second enabled native fill.
pub(super) fn remember_fallback_paint(model: &mut Value, node: &Node) {
    if let [paint] = node.fills.as_slice()
        && paint.visible
        && paint.kind == "solid"
        && paint.blend == "normal"
        && paint.opacity < 1.0
        && paint.color.starts_with('#')
        && node.text_runs.iter().all(|run| run.color.is_none())
    {
        model["fallbackPaint"] = json!({"color": paint.color, "opacity": paint.opacity});
    }
}

/// Called only after the entire native text projection was matched.
/// Verify the actual native colors too, so stale or edited data cannot
/// replace a gradient, a blend paint or a changed attributed color.
fn restore_fallback_paint(node: &mut Node, receipt: &Value) {
    let Some(saved) = receipt.get("fallbackPaint") else {
        return;
    };
    let (Some(color), Some(opacity)) = (saved["color"].as_str(), saved["opacity"].as_f64()) else {
        return;
    };
    if !(0.0..1.0).contains(&opacity)
        || !color.starts_with('#')
        || color.len() != 7
        || node.text_runs.iter().any(|r| r.color.is_some())
    {
        return;
    }
    let Some(runs) = receipt
        .pointer("/native/attributedString/attributes")
        .and_then(Value::as_array)
    else {
        return;
    };
    let Ok(expected) = super::sketch_export::hex_to_rgba(color, opacity, Default::default()) else {
        return;
    };
    if runs.is_empty()
        || !runs.iter().all(|run| {
            run.pointer("/attributes/MSAttributedStringColorAttribute") == Some(&expected)
        })
    {
        return;
    }
    if let [paint] = node.fills.as_mut_slice()
        && paint.kind == "solid"
        && paint.blend == "normal"
        && paint.opacity == 1.0
    {
        paint.color = color.to_owned();
        paint.opacity = opacity;
    }
}
