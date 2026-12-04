//! FontName is a Kiwi struct, not a portable editor resource ID. Retain
//! only the three wire strings, with the same range/face checks as wght.
use crate::{
    design_system::FontSource,
    font::{FontResource, TextRun},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Name {
    pub family: String,
    pub style: String,
    pub postscript: String,
}

fn plain(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 200 && !value.chars().any(char::is_control)
}

impl Name {
    pub fn valid(&self) -> bool {
        plain(&self.family)
            && plain(&self.style)
            && (self.postscript.is_empty() || plain(&self.postscript))
    }

    pub fn parse(value: &Value) -> Option<Self> {
        let fields = value.as_object()?;
        let name = Self {
            family: fields.get("family")?.as_str()?.to_string(),
            style: fields.get("style")?.as_str()?.to_string(),
            postscript: fields.get("postscript")?.as_str()?.to_string(),
        };
        name.valid().then_some(name)
    }

    pub fn fallback(style: &str) -> Self {
        Self {
            family: "Inter".into(),
            style: style.into(),
            postscript: String::new(),
        }
    }

    pub fn resource(resource: &FontResource) -> Option<Self> {
        // Use the selected face of a collection. The identifier in the
        // document font map is opaque, and may be a content hash.
        use ttf_parser::name_id as id;
        let bytes = STANDARD.decode(resource.data.rsplit(',').next()?).ok()?;
        let face = ttf_parser::Face::parse(&bytes, resource.index).ok()?;
        let name = |key| {
            face.names()
                .into_iter()
                .filter(|n| n.name_id == key)
                .filter_map(|n| n.to_string())
                .find(|s| plain(s))
        };
        let family = name(id::TYPOGRAPHIC_FAMILY)
            .or_else(|| name(id::FAMILY))
            .unwrap_or_else(|| resource.family.clone());
        let style = name(id::TYPOGRAPHIC_SUBFAMILY).or_else(|| name(id::SUBFAMILY))?;
        let postscript = name(id::POST_SCRIPT_NAME)
            .or_else(|| resource.postscript.clone())
            .unwrap_or_default();
        let selected = Self {
            family,
            style,
            postscript,
        };
        selected.valid().then_some(selected)
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Names {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer: Option<Name>,
    pub ranges: Vec<(usize, usize, Name)>,
}

impl Names {
    pub fn empty(&self) -> bool {
        self.layer.is_none() && self.ranges.is_empty()
    }
    pub fn valid(&self) -> bool {
        self.layer.as_ref().is_none_or(Name::valid)
            && self.ranges.len() <= 4096
            && self
                .ranges
                .iter()
                .all(|(a, b, name)| a < b && *b <= 100000 && name.valid())
            && self.ranges.windows(2).all(|r| r[0].1 <= r[1].0)
    }

    pub fn range(&self, run: &TextRun) -> Option<&Name> {
        let i = self.ranges.binary_search_by_key(&run.start, |r| r.0).ok()?;
        (run.end == self.ranges[i].1).then_some(&self.ranges[i].2)
    }

    // The Rust FIG reader can lack installed fonts or a host FontSource
    // table. Only an actual PostScript name may supply a Sketch descriptor.
    pub fn source(&self, runs: &[TextRun]) -> FontSource {
        let ps = |name: &Name| (!name.postscript.is_empty()).then(|| name.postscript.clone());
        FontSource {
            style: self.layer.as_ref().and_then(ps),
            runs: runs
                .iter()
                .enumerate()
                .filter_map(|(i, r)| self.range(r).and_then(ps).map(|ps| (i.to_string(), ps)))
                .collect(),
            ..Default::default()
        }
    }
}
