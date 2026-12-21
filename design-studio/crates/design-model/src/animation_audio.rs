use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

const MAX_ASSET_CHARS: usize = 8 * 1024 * 1024;
const MAX_CLIP_CHARS: usize = 24 * 1024 * 1024;

/// Decode just enough leading base64 to verify the source container signature.
/// The TypeScript importer and the document validator must agree: a `format`
/// label alone must never admit arbitrary embedded text.
fn header_matches(format: AudioFormat, data: &str) -> bool {
    let units = data.len().min(24) / 4 * 4;
    if units == 0 {
        return false;
    }
    let Some(bytes) = futureox_design_native_accel::canonical_base64_decode(&data.as_bytes()[..units])
    else {
        return false;
    };
    let signature = |offset: usize, text: &[u8]| {
        bytes
            .get(offset..offset + text.len())
            .is_some_and(|window| window == text)
    };
    match format {
        AudioFormat::Wav => {
            (signature(0, b"RIFF") || signature(0, b"RF64") || signature(0, b"BW64"))
                && signature(8, b"WAVE")
        }
        AudioFormat::Aac => {
            signature(0, b"ADIF")
                || signature(0, b"ID3")
                || bytes
                    .first()
                    .is_some_and(|byte| *byte == 0xff && bytes.get(1).is_some_and(|next| next & 0xf6 == 0xf0))
        }
        AudioFormat::Mpa | AudioFormat::Mp3 => {
            signature(0, b"ID3")
                || {
                    let zero_padding = bytes.iter().take(4).take_while(|byte| **byte == 0).count();
                    bytes.get(zero_padding).is_some_and(|byte| *byte == 0xff)
                        && bytes
                            .get(zero_padding + 1)
                            .is_some_and(|next| next & 0xe0 == 0xe0)
                }
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    Aac,
    Mpa,
    Mp3,
    Wav,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioAsset {
    pub format: AudioFormat,
    pub data: String,
    pub duration_ms: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioTrack {
    pub id: String,
    pub asset_id: String,
    pub name: String,
    pub start_ms: f64,
    pub offset_ms: f64,
    pub duration_ms: f64,
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
}

#[inline]
fn base64_data_byte(byte: u8) -> bool {
    (byte.wrapping_sub(b'A') < 26)
        | (byte.wrapping_sub(b'a') < 26)
        | (byte.wrapping_sub(b'0') < 10)
        | (byte == b'+')
        | (byte == b'/')
}

/// Branchless standard-base64 alphabet check; LLVM folds the boolean bytes
/// across each 16-byte block instead of short-circuiting per character.
fn valid_base64_data(bytes: &[u8]) -> bool {
    let (chunks, remainder) = bytes.as_chunks::<16>();
    let whole = chunks.iter().fold(true, |ok, chunk| {
        ok & chunk
            .iter()
            .fold(true, |block, &byte| block & base64_data_byte(byte))
    });
    whole & remainder.iter().fold(true, |ok, &byte| ok & base64_data_byte(byte))
}

pub fn validate(
    assets: &BTreeMap<String, AudioAsset>,
    tracks: &[AudioTrack],
    clip_ms: f64,
) -> Result<usize, String> {
    if tracks.len() > 32 || assets.len() > 32 {
        return Err("Motion audio track budget exceeded".into());
    }
    let mut chars = 0;
    for (id, asset) in assets {
        chars += asset.data.len();
        if chars > MAX_CLIP_CHARS
            || id.is_empty()
            || id.len() > 128
            || asset.data.len() < 16
            || asset.data.len() > MAX_ASSET_CHARS
            || !asset.data.len().is_multiple_of(4)
            || !(1. ..=600000.).contains(&asset.duration_ms)
        {
            return Err("Invalid or over-budget embedded motion audio".into());
        }
        let literal = asset.data.trim_end_matches('=');
        if asset.data.len() - literal.len() > 2
            || !valid_base64_data(literal.as_bytes())
            || !header_matches(asset.format, &asset.data)
        {
            return Err("Motion audio must be embedded base64".into());
        }
    }
    let mut ids = HashSet::new();
    let mut referenced = HashSet::new();
    for track in tracks {
        let asset = assets
            .get(&track.asset_id)
            .ok_or("Motion audio asset is missing")?;
        if track.id.is_empty()
            || track.id.len() > 128
            || !ids.insert(&track.id)
            || track.name.trim().is_empty()
            || track.name.len() > 255
            || !track.start_ms.is_finite()
            || !track.offset_ms.is_finite()
            || track.start_ms < 0.
            || track.offset_ms < 0.
            || !(1. ..=600000.).contains(&track.duration_ms)
            || track.start_ms + track.duration_ms > clip_ms + 1e-6
            || track.offset_ms + track.duration_ms > asset.duration_ms + 1e-6
            || !(0. ..=1.).contains(&track.volume)
        {
            return Err("Invalid motion audio track".into());
        }
        referenced.insert(&track.asset_id);
    }
    if referenced.len() != assets.len() {
        return Err("Motion audio catalog contains an unreferenced asset".into());
    }
    Ok(chars)
}

#[cfg(test)]
mod base64_validation_tests {
    use super::*;

    #[test]
    fn branchless_base64_predicate_matches_scalar_alphabet_for_all_bytes() {
        for byte in 0..=255u8 {
            let expected = byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/';
            assert_eq!(base64_data_byte(byte), expected, "byte={byte:#x}");
        }
        let alphabet: Vec<u8> = (b'A'..=b'Z')
            .chain(b'a'..=b'z')
            .chain(b'0'..=b'9')
            .chain([b'+', b'/'])
            .collect();
        for len in 0..=80 {
            let good: Vec<u8> = alphabet.iter().cycle().take(len).copied().collect();
            assert!(valid_base64_data(&good), "len={len}");
            for index in 0..len {
                let mut bad = good.clone();
                bad[index] = b'=';
                assert!(!valid_base64_data(&bad), "len={len} index={index}");
            }
        }
    }
}
