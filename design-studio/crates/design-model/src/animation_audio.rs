use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

const MAX_ASSET_CHARS: usize = 8 * 1024 * 1024;
const MAX_CLIP_CHARS: usize = 24 * 1024 * 1024;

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
            || !literal
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'/' || byte == b'+')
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
