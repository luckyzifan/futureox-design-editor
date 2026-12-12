use crate::{animation::Easing, font::TextLine};
use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TextUnit {
    Character,
    Word,
    Line,
    Paragraph,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TextProperty {
    Opacity,
    X,
    Y,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextEffect {
    pub property: TextProperty,
    pub unit: TextUnit,
    pub amount: f64,
    pub duration_ms: f64,
    pub stagger_ms: f64,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub exit: bool,
    #[serde(default)]
    pub easing: Easing,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextAnimation {
    pub node_id: String,
    pub effects: Vec<TextEffect>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedStyle {
    pub name: String,
    pub effects: Vec<TextEffect>,
}

pub(crate) fn validate_effects(effects: &[TextEffect]) -> Result<(), String> {
    if effects.is_empty() || effects.len() > 8 {
        return Err("A text animation needs one to eight basic effects".into());
    }
    for effect in effects {
        let value = match effect.property {
            TextProperty::Opacity => 0. ..=1.,
            TextProperty::X | TextProperty::Y => -4096. ..=4096.,
        };
        if !value.contains(&effect.amount)
            || !(1. ..=600000.).contains(&effect.duration_ms)
            || !(0. ..=600000.).contains(&effect.stagger_ms)
        {
            return Err("Invalid text animation effect".into());
        }
        effect.easing.validate()?;
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Sample {
    pub time_ms: f64,
    pub clip_ms: f64,
    pub effects: Vec<TextEffect>,
}

impl Sample {
    pub(crate) fn neutral_endpoint(&self) -> bool {
        self.effects.iter().all(|effect| {
            (effect.exit && self.time_ms <= 0.) || (!effect.exit && self.time_ms >= self.clip_ms)
        })
    }

    pub(crate) fn group_placements(&self, text: &str, lines: &[TextLine]) -> Vec<GroupEffect<'_>> {
        self.effects.iter().map(|effect| {
            let starts = groups(text, lines, effect.unit);
            let duration = effect.duration_ms.min(self.clip_ms);
            let count = starts.len().saturating_sub(1);
            let step = if count == 0 { 0. } else { effect.stagger_ms.min((self.clip_ms - duration) / count as f64) };
            let values = (0..starts.len()).map(|index| {
                let index = if effect.reverse { count - index } else { index };
                let progress = effect.easing.sample((self.time_ms - step * index as f64) / duration, duration);
                let distance = if effect.exit { progress } else { 1. - progress };
                match effect.property {
                    TextProperty::Opacity => (1. + (effect.amount - 1.) * distance).clamp(0., 1.),
                    _ => effect.amount * distance,
                }
            }).collect();
            GroupEffect { starts, values, property: &effect.property }
        }).collect()
    }
}

pub(crate) struct GroupEffect<'a> {
    starts: Vec<usize>,
    values: Vec<f64>,
    property: &'a TextProperty,
}

pub(crate) fn placement(effects: &[GroupEffect<'_>], cluster: usize) -> [f64; 3] {
    let mut pose = [1., 0., 0.];
    for effect in effects {
        let index = effect.starts.partition_point(|start| *start <= cluster).saturating_sub(1);
        let value = effect.values[index];
        match effect.property {
            TextProperty::Opacity => pose[0] *= value,
            TextProperty::X => pose[1] += value,
            TextProperty::Y => pose[2] += value,
        }
    }
    pose
}

fn groups(text: &str, lines: &[TextLine], unit: TextUnit) -> Vec<usize> {
    let mut starts = vec![0];
    let mut utf16 = 0;
    match unit {
        TextUnit::Character => {
            for cluster in text.graphemes(true) {
                if utf16 != 0 { starts.push(utf16); }
                utf16 += cluster.encode_utf16().count();
            }
        }
        TextUnit::Word => {
            let mut first = true;
            for part in text.split_word_bounds() {
                if part.chars().any(char::is_alphanumeric) {
                    if !first { starts.push(utf16); }
                    first = false;
                }
                utf16 += part.encode_utf16().count();
            }
        }
        TextUnit::Line => {
            for line in lines {
                if line.start > *starts.last().unwrap() { starts.push(line.start); }
            }
        }
        TextUnit::Paragraph => {
            let units = text.encode_utf16().count();
            for paragraph in text.split_inclusive(['\n', '\u{2029}']) {
                utf16 += paragraph.encode_utf16().count();
                if utf16 < units { starts.push(utf16); }
            }
        }
    }
    starts
}
