//! Preserve an embedded variable font's exact named instance on interchange.
//! A global name ID 6 (often "Thin") is not the name of every weight.
use super::{FontResource, face_name_value};
use std::collections::BTreeMap;
use ttf_parser::{Face, Tag};

#[derive(Default)]
pub(crate) struct WeightNames {
    pub(crate) variable: bool,
    names: BTreeMap<i32, String>,
}

impl WeightNames {
    pub(crate) fn read(resource: Option<&FontResource>) -> Self {
        let Some(font) = resource else {
            return Self::default();
        };
        let data = font
            .data
            .split_once(',')
            .map_or(font.data.as_ref(), |(_, data)| data);
        let Ok(bytes) = crate::data_uri::decode_base64_exact(data) else {
            return Self::default();
        };
        let Ok(face) = Face::parse(&bytes, font.index) else {
            return Self::default();
        };
        let axes = face.variation_axes();
        let single = axes.len() == 1;
        let variable = axes
            .into_iter()
            .any(|axis| axis.tag == Tag::from_bytes(b"wght"));
        // Other coordinates can select different faces at the same weight.
        // Preserve the original descriptor when weight alone is insufficient.
        let names = if variable && single {
            named_weights(&face).unwrap_or_default()
        } else {
            BTreeMap::new()
        };
        Self { variable, names }
    }

    pub(crate) fn postscript(&self, weight: f32) -> Option<&str> {
        let fixed = f64::from(weight) * 65536.;
        if !(1.0..=1000.0).contains(&weight) || fixed.fract() != 0. {
            return None;
        }
        self.names.get(&(fixed as i32)).map(String::as_str)
    }
}

fn named_weights(face: &Face<'_>) -> Option<BTreeMap<i32, String>> {
    let data = face.raw_face().table(Tag::from_bytes(b"fvar"))?;
    let word = |at: usize| Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?));
    // OpenType fvar 1.0. The optional PostScript name ID is present only
    // in 10-byte single-axis instance records. Never synthesize a name.
    if word(0)? != 1 || word(2)? != 0 || word(8)? != 1 || word(10)? != 20 || word(14)? != 10 {
        return None;
    }
    let first = usize::from(word(4)?);
    let count = usize::from(word(12)?);
    if first < 16 || count > 64 || data.get(first..first + 4)? != b"wght" {
        return None;
    }
    let start = first + 20;
    let records = data.get(start..start + count * 10)?;
    let mut names = BTreeMap::new();
    for entry in records.chunks_exact(10) {
        let id = u16::from_be_bytes([entry[8], entry[9]]);
        if id != 6 && !(256..=32767).contains(&id) {
            continue;
        }
        let weight = i32::from_be_bytes(entry[4..8].try_into().ok()?);
        let Some(name) = face_name_value(face, &[id]) else {
            continue;
        };
        if name.is_empty()
            || name.len() > 63
            || !name
                .bytes()
                .all(|c| c.is_ascii_graphic() && !b"[](){}<>/%".contains(&c))
        {
            continue;
        }
        if let Some(old) = names.insert(weight, name.clone())
            && old != name
        {
            return None;
        }
    }
    Some(names)
}
