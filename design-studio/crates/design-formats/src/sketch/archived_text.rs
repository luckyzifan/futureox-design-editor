//! Project old Sketch keyed text archives onto the same attributes as modern
//! Sketch JSON. Resolve known data fields without instantiating archive classes.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use plist::{
    Dictionary, Value as Plist,
    stream::{BinaryReader, Event},
};
use serde_json::{Map, Value, json};
use std::io::Cursor;
use unicode_segmentation::UnicodeSegmentation;

const MAX_BYTES: usize = 1024 * 1024;
const MAX_EVENTS: usize = 32_768;
const MAX_DEPTH: usize = 32;
const MAX_RUNS: usize = 4_096;
const INVALID: &str = "invalid archived Sketch attributed string";

pub fn legacy_archive(value: &Value) -> Option<Result<&str, &'static str>> {
    if value.get("string").and_then(Value::as_str).is_some() {
        return None;
    }
    value.get("archivedAttributedString").map(|archive| {
        archive
            .get("_archive")
            .and_then(Value::as_str)
            .ok_or("missing archived Sketch text data")
    })
}

fn read_archive_bytes(bytes: &[u8]) -> Result<Plist, &'static str> {
    if bytes.len() > MAX_BYTES || !bytes.starts_with(b"bplist00") {
        return Err(INVALID);
    }
    // The same binary object may be referenced many times. Count expanded
    // events and scalar bytes before constructing the owned plist tree.
    let mut events = Vec::new();
    let mut depth = 0_usize;
    let mut scalar_bytes = 0_usize;
    for item in BinaryReader::new(Cursor::new(bytes)) {
        let event = item.map_err(|_| INVALID)?;
        match &event {
            Event::StartArray(_) | Event::StartDictionary(_) => depth += 1,
            Event::EndCollection => depth = depth.checked_sub(1).ok_or(INVALID)?,
            Event::String(value) => scalar_bytes += value.len(),
            Event::Data(value) => scalar_bytes += value.len(),
            _ => {}
        }
        if depth > MAX_DEPTH || events.len() >= MAX_EVENTS || scalar_bytes > MAX_BYTES {
            return Err("archived Sketch attributed string exceeds its expansion limit");
        }
        events.push(Ok(event));
    }
    Plist::from_events(events).map_err(|_| INVALID)
}

fn decode_archive_base64(encoded: &str) -> Result<Vec<u8>, &'static str> {
    if let Some(bytes) =
        futureox_design_runtime::native_accel::canonical_base64_decode(encoded.as_bytes())
    {
        return Ok(bytes);
    }
    STANDARD.decode(encoded).map_err(|_| INVALID)
}

fn read_archive(encoded: &str) -> Result<Plist, &'static str> {
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("archived Sketch attributed string exceeds its byte limit");
    }
    let bytes = decode_archive_base64(encoded)?;
    read_archive_bytes(&bytes)
}

struct Archive<'a> {
    objects: &'a [Plist],
}

impl<'a> Archive<'a> {
    fn get(&self, value: &'a Plist) -> Option<&'a Plist> {
        match value {
            Plist::Uid(uid) => {
                let index = usize::try_from(uid.get()).ok()?;
                (index > 0).then(|| self.objects.get(index)).flatten()
            }
            _ => Some(value),
        }
    }

    fn class(&self, dictionary: &'a Dictionary) -> Option<&'a str> {
        self.get(dictionary.get("$class")?)?
            .as_dictionary()?
            .get("$classname")?
            .as_string()
    }

    fn string(&self, value: &'a Plist) -> Option<&'a str> {
        let value = self.get(value)?;
        if let Some(text) = value.as_string() {
            return Some(text);
        }
        let object = value.as_dictionary()?;
        if matches!(self.class(object)?, "NSString" | "NSMutableString") {
            if let Some(s) = object
                .get("NS.string")
                .and_then(|v| self.get(v))
                .and_then(Plist::as_string)
            {
                return Some(s);
            }
            if let Some(bytes) = object.get("NS.bytes").and_then(|v| self.data(v)) {
                return std::str::from_utf8(bytes).ok();
            }
        }
        None
    }

    fn data(&self, value: &'a Plist) -> Option<&'a [u8]> {
        let value = self.get(value)?;
        if let Some(data) = value.as_data() {
            return Some(data);
        }
        let object = value.as_dictionary()?;
        if matches!(self.class(object)?, "NSData" | "NSMutableData") {
            if let Some(d) = object
                .get("NS.data")
                .and_then(|v| self.get(v))
                .and_then(Plist::as_data)
            {
                return Some(d);
            }
            if let Some(d) = object
                .get("NS.bytes")
                .and_then(|v| self.get(v))
                .and_then(Plist::as_data)
            {
                return Some(d);
            }
        }
        None
    }

    fn entries(&self, value: &'a Plist) -> Option<Vec<(&'a str, &'a Plist)>> {
        let dictionary = self.get(value)?.as_dictionary()?;
        if !matches!(
            self.class(dictionary)?,
            "NSDictionary" | "NSMutableDictionary"
        ) {
            return None;
        }
        if let (Some(keys), Some(values)) = (
            dictionary.get("NS.keys").and_then(Plist::as_array),
            dictionary.get("NS.objects").and_then(Plist::as_array),
        ) {
            if keys.len() != values.len() || keys.len() > 256 {
                return None;
            }
            return keys
                .iter()
                .zip(values)
                .map(|(key, value)| Some((self.string(key)?, self.get(value)?)))
                .collect();
        }
        let mut out = Vec::new();
        for i in 0..256 {
            let k_name = format!("NS.key.{i}");
            let v_name = format!("NS.object.{i}");
            let Some(k) = dictionary.get(&k_name) else {
                break;
            };
            let v = dictionary.get(&v_name)?;
            out.push((self.string(k)?, self.get(v)?));
        }
        Some(out)
    }

    fn font(&self, value: &'a Plist) -> Option<Value> {
        let descriptor = value.as_dictionary()?;
        let (name, size) = match self.class(descriptor)? {
            "NSFont" => (
                self.string(descriptor.get("NSName")?)?,
                number(self.get(descriptor.get("NSSize")?)?)?,
            ),
            "NSFontDescriptor" => {
                let fields = self.entries(descriptor.get("NSFontDescriptorAttributes")?)?;
                let find = |name| {
                    fields
                        .iter()
                        .find(|(key, _)| *key == name)
                        .map(|(_, value)| *value)
                };
                (
                    self.string(find("NSFontNameAttribute")?)?,
                    number(find("NSFontSizeAttribute")?)?,
                )
            }
            _ => return None,
        };
        ((1. ..=4096.).contains(&size) && !name.is_empty() && name.len() <= 128)
            .then(|| json!({"_class":"fontDescriptor","attributes":{"name":name,"size":size}}))
    }

    fn color(&self, value: &'a Plist, keyed: bool) -> Option<Value> {
        if keyed {
            let fields = self.entries(value)?;
            let channel = |name| {
                let value = fields.iter().find(|(key, _)| *key == name)?.1;
                number(value).filter(|v| (0. ..=1.).contains(v))
            };
            return Some(json!({"red":channel("red")?,"green":channel("green")?,
                "blue":channel("blue")?,"alpha":channel("alpha")?}));
        }
        let color = value.as_dictionary()?;
        if self.class(color)? != "NSColor" {
            return None;
        }
        #[derive(Clone, Copy)]
        enum ColorMode {
            Srgb,
            DisplayP3,
            Gray,
            GenericRgb,
            AutoComponents,
        }
        let (components, mode) = if let Some(raw) = color.get("NSComponents") {
            let nsid = color
                .get("NSCustomColorSpace")
                .and_then(|v| self.get(v))
                .and_then(Plist::as_dictionary)
                .filter(|space| self.class(space) == Some("NSColorSpace"))
                .and_then(|space| space.get("NSID"))
                .and_then(|v| self.get(v))
                .and_then(Plist::as_signed_integer);
            match nsid {
                Some(7 | 12) => (raw, ColorMode::Srgb),
                Some(11) => (raw, ColorMode::DisplayP3),
                Some(3 | 8 | 9) => (raw, ColorMode::Gray),
                _ => match (color.get("NSRGB"), color.get("NSWhite")) {
                    (Some(rgb), _) => (rgb, ColorMode::GenericRgb),
                    (None, Some(white)) => (white, ColorMode::Gray),
                    _ => (raw, ColorMode::AutoComponents),
                },
            }
        } else {
            match (color.get("NSRGB"), color.get("NSWhite")) {
                (Some(rgb), _) => (rgb, ColorMode::GenericRgb),
                (None, Some(white)) => (white, ColorMode::Gray),
                _ => return None,
            }
        };
        let raw = self.data(components)?;
        if raw.len() > 256 {
            return None;
        }
        let raw = std::str::from_utf8(raw).ok()?.trim_end_matches('\0');
        let nums: Vec<f64> = raw
            .split_ascii_whitespace()
            .map(|s| s.parse::<f64>().ok().filter(|v| v.is_finite()))
            .collect::<Option<Vec<_>>>()?;
        let allow_extended = matches!(mode, ColorMode::Srgb | ColorMode::DisplayP3);
        let bounded = |v: f64| allow_extended || (0. ..=1.).contains(&v);
        let (red, green, blue, alpha) = match mode {
            ColorMode::Gray => match nums.as_slice() {
                [w] if bounded(*w) => (*w, *w, *w, 1.),
                [w, a] if bounded(*w) && (0. ..=1.).contains(a) => (*w, *w, *w, *a),
                _ => return None,
            },
            ColorMode::AutoComponents => match nums.as_slice() {
                [w] if (0. ..=1.).contains(w) => (*w, *w, *w, 1.),
                [w, a] if (0. ..=1.).contains(w) && (0. ..=1.).contains(a) => (*w, *w, *w, *a),
                [r, g, b] if [r, g, b].iter().all(|v| v.abs() <= 65504.) => {
                    (r.clamp(0., 1.), g.clamp(0., 1.), b.clamp(0., 1.), 1.)
                }
                [r, g, b, a]
                    if [r, g, b].iter().all(|v| v.abs() <= 65504.) && (0. ..=1.).contains(a) =>
                {
                    (r.clamp(0., 1.), g.clamp(0., 1.), b.clamp(0., 1.), *a)
                }
                _ => return None,
            },
            ColorMode::Srgb | ColorMode::DisplayP3 | ColorMode::GenericRgb => match nums.as_slice()
            {
                [r, g, b] if bounded(*r) && bounded(*g) && bounded(*b) => (*r, *g, *b, 1.),
                [r, g, b, a]
                    if bounded(*r) && bounded(*g) && bounded(*b) && (0. ..=1.).contains(a) =>
                {
                    (*r, *g, *b, *a)
                }
                _ => return None,
            },
        };
        let mut rgba = json!({"red":red,"green":green,"blue":blue,"alpha":alpha});
        match mode {
            ColorMode::Srgb => {
                let value = format!("color(srgb {red} {green} {blue} / {alpha})");
                crate::color::parse(&value, Default::default()).ok()?;
                rgba["archiveSrgb"] = json!(value);
            }
            ColorMode::DisplayP3 => {
                let value = format!("color(display-p3 {red} {green} {blue} / {alpha})");
                crate::color::parse(&value, Default::default()).ok()?;
                rgba["archiveColor"] = json!(value);
            }
            _ => {}
        }
        Some(rgba)
    }

    fn paragraph(&self, value: &'a Plist) -> Option<Value> {
        let paragraph = value.as_dictionary()?;
        if !matches!(
            self.class(paragraph)?,
            "NSParagraphStyle" | "NSMutableParagraphStyle"
        ) {
            return None;
        }
        let mut modern = Map::new();
        if let Some(alignment) = paragraph.get("NSAlignment") {
            let raw = self.get(alignment)?.as_signed_integer()?;
            // NSTextAlignment's natural (4) follows the default flow.
            modern.insert(
                "alignment".into(),
                json!(if (0..=3).contains(&raw) { raw } else { 0 }),
            );
        }
        for (source, target) in [
            ("NSMinLineHeight", "minimumLineHeight"),
            ("NSMaxLineHeight", "maximumLineHeight"),
            ("NSLineHeightMultiple", "lineHeightMultiple"),
            ("NSParagraphSpacing", "paragraphSpacing"),
            ("NSFirstLineHeadIndent", "firstLineHeadIndent"),
        ] {
            if let Some(raw) = paragraph.get(source) {
                modern.insert(target.into(), json!(number(self.get(raw)?)?));
            }
        }
        Some(Value::Object(modern))
    }

    fn attributes(&self, value: &'a Plist) -> Option<(Map<String, Value>, bool)> {
        let mut attributes = Map::new();
        let mut unsupported = false;
        for (name, value) in self.entries(value)? {
            let converted = match name {
                "MSAttributedStringFontAttribute" | "NSFont" => self
                    .font(value)
                    .map(|v| ("MSAttributedStringFontAttribute", v)),
                "NSColor" | "MSAttributedStringColorDictionaryAttribute" => self
                    .color(value, name != "NSColor")
                    .map(|v| ("MSAttributedStringColorAttribute", v)),
                "NSParagraphStyle" => self.paragraph(value).map(|v| ("paragraphStyle", v)),
                "NSKern" => number(value)
                    .filter(|v| v.abs() <= 1_000.)
                    .map(|v| ("kerning", json!(v))),
                "NSUnderline" => value
                    .as_signed_integer()
                    .map(|v| ("underlineStyle", json!(v))),
                "NSStrikethrough" => value
                    .as_signed_integer()
                    .map(|v| ("strikethroughStyle", json!(v))),
                "MSAttributedStringTextTransformAttribute" => value
                    .as_signed_integer()
                    .or_else(|| {
                        value
                            .as_unsigned_integer()
                            .and_then(|u| i64::try_from(u).ok())
                    })
                    .map(|v| ("MSAttributedStringTextTransformAttribute", json!(v))),
                _ => None,
            };
            if let Some((key, value)) = converted {
                attributes.insert(key.into(), value);
            } else {
                unsupported = true;
            }
        }
        Some((attributes, unsupported))
    }

    fn ranges(&self, text: &str, sets: &'a Plist, info: &'a Plist) -> Option<(Vec<Value>, bool)> {
        let sets_dict = self.get(sets)?.as_dictionary()?;
        if !matches!(self.class(sets_dict)?, "NSArray" | "NSMutableArray") {
            return None;
        }
        let sets: Vec<&'a Plist> =
            if let Some(arr) = sets_dict.get("NS.objects").and_then(Plist::as_array) {
                arr.iter().collect()
            } else {
                let mut out = Vec::new();
                for i in 0..=MAX_RUNS {
                    let Some(item) = sets_dict.get(&format!("NS.object.{i}")) else {
                        break;
                    };
                    out.push(item);
                }
                out
            };
        if sets.len() > MAX_RUNS {
            return None;
        }
        let mut cached = vec![None; sets.len()];
        let mut bytes = self.data(info)?;
        let mut raw_start = 0_usize;
        let mut prev_end = 0_usize;
        let mut ranges = Vec::new();
        let mut unsupported = false;
        let mut char_boundaries = vec![0_usize];
        let mut utf16 = 0_usize;
        for ch in text.chars() {
            utf16 += ch.len_utf16();
            char_boundaries.push(utf16);
        }
        let mut grapheme_boundaries = vec![0_usize];
        let mut g_utf16 = 0_usize;
        for grapheme in text.graphemes(true) {
            g_utf16 += grapheme.encode_utf16().count();
            grapheme_boundaries.push(g_utf16);
        }
        let snap_start = |pos: usize| -> usize {
            match grapheme_boundaries.binary_search(&pos) {
                Ok(i) => grapheme_boundaries[i],
                Err(i) => grapheme_boundaries[i.saturating_sub(1)],
            }
        };
        let snap_end = |pos: usize| -> usize {
            match grapheme_boundaries.binary_search(&pos) {
                Ok(i) => grapheme_boundaries[i],
                Err(i) => grapheme_boundaries[i.min(grapheme_boundaries.len() - 1)],
            }
        };
        while !bytes.is_empty() {
            if ranges.len() >= MAX_RUNS {
                return None;
            }
            let length = archive_index(&mut bytes)?;
            let index = archive_index(&mut bytes)?;
            let raw_end = raw_start.checked_add(length)?;
            // Reject bisecting UTF-16 surrogate pairs (invalid scalar boundary),
            // while snapping valid scalar boundaries inside multi-codepoint
            // grapheme clusters (such as CRLF `\r\n`) onto grapheme boundaries.
            if length == 0 || char_boundaries.binary_search(&raw_end).is_err() {
                return None;
            }
            let slot = cached.get_mut(index)?;
            if slot.is_none() {
                *slot = Some(self.attributes(*sets.get(index)?)?);
            }
            let (attributes, partial) = slot.as_ref()?;
            unsupported |= partial;
            let s = snap_start(raw_start).max(prev_end);
            let e = snap_end(raw_end);
            if s < e {
                ranges.push(json!({"location":s,"length":e - s,"attributes":attributes}));
                prev_end = e;
            }
            raw_start = raw_end;
        }
        (raw_start == utf16).then_some((ranges, unsupported))
    }
}

// NSAttributeInfo holds unsigned base-128 (length, attribute index) pairs.
// Four groups cover every position in the bounded plist.
fn archive_index(bytes: &mut &[u8]) -> Option<usize> {
    let mut value = 0;
    for shift in [0, 7, 14, 21] {
        let (&byte, remaining) = bytes.split_first()?;
        *bytes = remaining;
        value |= usize::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

fn number(value: &Plist) -> Option<f64> {
    value
        .as_real()
        .or_else(|| value.as_signed_integer().map(|v| v as f64))
        .filter(|v| v.is_finite())
}

/// Decode an in-memory `NSAttributedString` / `NSTextStorage` object inside an
/// already-opened Sketch `<v43` `NSKeyedArchiver` `$objects` table.
pub(crate) fn decode_in_objects(objects: &[Plist], root: &Dictionary) -> Option<Value> {
    let archive = Archive { objects };
    if !matches!(
        archive.class(root),
        Some("NSAttributedString" | "NSMutableAttributedString" | "NSTextStorage")
    ) {
        return None;
    }
    let text = archive.string(root.get("NSString")?)?;
    let (attributes, unsupported) = match (root.get("NSAttributes"), root.get("NSAttributeInfo")) {
        (Some(sets), Some(info)) => archive.ranges(text, sets, info).unwrap_or((vec![], true)),
        (Some(value), None) => {
            let Some((attributes, partial)) = archive.attributes(value) else {
                return Some(
                    json!({"_class":"attributedString","string":text,"attributes":[],"unsupportedArchiveAttributes":true}),
                );
            };
            let ranges = if text.is_empty() || attributes.is_empty() {
                vec![]
            } else {
                vec![
                    json!({"_class":"stringAttribute","location":0,"length":text.encode_utf16().count(),"attributes":attributes}),
                ]
            };
            (ranges, partial)
        }
        (None, info) => (vec![], info.is_some()),
    };
    Some(
        json!({"_class":"attributedString","string":text,"attributes":attributes,"unsupportedArchiveAttributes":unsupported}),
    )
}

/// Project an archived `NSDictionary` of AppKit text attributes onto Sketch's
/// `textStyle.encodedAttributes` map.
pub(crate) fn decode_style_attributes(
    objects: &[Plist],
    value: &Plist,
) -> Option<Map<String, Value>> {
    let archive = Archive { objects };
    archive.attributes(value).map(|(attrs, _)| attrs)
}

/// Decode raw `bplist00` `NSKeyedArchiver` attributed-string bytes (used by
/// both base64-encoded Sketch 43–52 archives and nested `NSData` in Sketch `<43`
/// SQLite documents).
pub fn decode_bytes(bytes: &[u8]) -> Result<Value, &'static str> {
    let plist = read_archive_bytes(bytes)?;
    decode_plist(&plist)
}

fn decode_plist(plist: &Plist) -> Result<Value, &'static str> {
    let dictionary = plist.as_dictionary().ok_or(INVALID)?;
    if dictionary.get("$archiver").and_then(Plist::as_string) != Some("NSKeyedArchiver") {
        return Err(INVALID);
    }
    let objects = dictionary
        .get("$objects")
        .and_then(Plist::as_array)
        .ok_or(INVALID)?;
    let archive = Archive { objects };
    let top = dictionary
        .get("$top")
        .and_then(Plist::as_dictionary)
        .ok_or(INVALID)?;
    let root = archive
        .get(top.get("root").ok_or(INVALID)?)
        .and_then(Plist::as_dictionary)
        .ok_or(INVALID)?;
    decode_in_objects(objects, root).ok_or(INVALID)
}

/// Return modern-shaped attributes for keyed text archives. Unknown layouts
/// preserve the string and are diagnosed by callers.
pub fn decode(encoded: &str) -> Result<Value, &'static str> {
    let plist = read_archive(encoded)?;
    decode_plist(&plist)
}

#[cfg(test)]
mod base64_decode_tests {
    use super::decode_archive_base64;
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    #[test]
    fn archive_base64_fast_path_matches_standard_engine_on_all_shapes() {
        let samples = [
            "",
            "YQ==",
            "YWI=",
            "YWJj",
            "YWJjZA==",
            "YQ=",
            "YQ",
            "YQ=",
            "Y====",
            "YQ==\n",
            " YQ==",
            "YQ== ",
            "YWJjZA",
            "YWJjZA=",
            "YWJj!A==",
            "====",
            "A===",
            "8J+YgA==",
            "AAAA",
            "AAA=",
            "AA==",
            "AB==",
            "AAB=",
            "中文",
            "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=",
        ];
        for sample in samples {
            let reference = STANDARD.decode(sample).map_err(|_| super::INVALID);
            let actual = decode_archive_base64(sample);
            assert_eq!(
                actual.as_deref().ok(),
                reference.as_deref().ok(),
                "sample {sample:?}"
            );
            assert_eq!(actual.is_ok(), reference.is_ok(), "sample {sample:?}");
        }
        let large = format!("{}ZA==", "YWJj".repeat(500));
        assert_eq!(
            decode_archive_base64(&large).unwrap(),
            STANDARD.decode(&large).unwrap()
        );
    }
}
