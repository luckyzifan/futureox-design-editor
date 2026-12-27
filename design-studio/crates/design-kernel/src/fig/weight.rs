//! Only the positions of explicit variable weights are preserved. Values
//! come from the editable styles. A named Bold face alone is not an axis.
use crate::scene::Node;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(crate) use crate::text_model::SOURCE_WEIGHT_AXES_BINDING as KEY;
type Span = (usize, usize, String, bool);

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WeightSlots {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer: Option<usize>,
    pub ranges: Vec<[usize; 3]>,
    // Font names share the existing text/face binding. Old receipts
    // without names are unchanged, including Sketch-only documents.
    #[serde(default, skip_serializing_if = "super::face::Names::empty")]
    pub names: super::face::Names,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Bound {
    slots: WeightSlots,
    face: [u8; 32],
    spans: [u8; 32],
}

fn fingerprints(text: &str, base: &str, runs: impl Iterator<Item = Span>) -> ([u8; 32], [u8; 32]) {
    let face: [u8; 32] = Sha256::digest(base.as_bytes()).into();
    let mut hash = Sha256::new();
    hash.update(face);
    hash.update((text.len() as u64).to_be_bytes());
    hash.update(text.as_bytes());
    for (start, end, font, explicit) in runs {
        hash.update((start as u64).to_be_bytes());
        hash.update((end as u64).to_be_bytes());
        hash.update((font.len() as u64).to_be_bytes());
        hash.update(font.as_bytes());
        hash.update([u8::from(explicit)]);
    }
    (face, hash.finalize().into())
}

fn display_name(name: &super::face::Name) -> String {
    if name.postscript.is_empty() {
        format!("{} {}", name.family, name.style)
    } else {
        name.postscript.clone()
    }
}

impl WeightSlots {
    fn bind(self, (face, spans): ([u8; 32], [u8; 32])) -> String {
        serde_json::to_string(&Bound {
            slots: self,
            face,
            spans,
        })
        .expect("weight positions")
    }

    // The browser FIG adapter and native readers share the exact hash.
    #[cfg(target_arch = "wasm32")]
    pub fn bind_json(input: &str) -> Result<String, String> {
        if input.len() > 4 * 1024 * 1024 {
            return Err("Oversized variable font source".into());
        }
        let (slots, text, base, runs): (Self, String, String, Vec<Span>) =
            serde_json::from_str(input).map_err(|_| "Invalid variable font source")?;
        if !slots.valid() || runs.len() > 4096 || text.len() > 400_000 {
            return Err("Invalid variable weight ranges".into());
        }
        Ok(slots.bind(fingerprints(&text, &base, runs.into_iter())))
    }

    pub fn store(self, node: &mut Node) {
        self.store_with_postscripts(None, node);
    }

    /// Retained FIG source face names in the weight binding, for documents
    /// without a host `fontSources` table (native FIG import).
    pub(crate) fn retained_source_names(node: &Node) -> Option<crate::font::SketchSourceNames> {
        let raw = node.bindings.get(KEY)?;
        let bound: Bound = serde_json::from_str(raw).ok()?;
        if !bound.slots.valid() {
            return None;
        }
        let style = bound.slots.names.layer.as_ref().map(display_name);
        let runs: std::collections::BTreeMap<String, String> = node
            .text_runs
            .iter()
            .enumerate()
            .filter_map(|(index, run)| {
                bound
                    .slots
                    .names
                    .range(run)
                    .map(|name| (index.to_string(), display_name(name)))
            })
            .collect();
        (style.is_some() || !runs.is_empty()).then_some(crate::font::SketchSourceNames {
            style,
            runs,
            fallbacks: Vec::new(),
        })
    }

    pub fn store_with_postscripts(
        self,
        postscripts: Option<&std::collections::BTreeMap<String, String>>,
        node: &mut Node,
    ) {
        if self.layer.is_none() && self.ranges.is_empty() && self.names.empty() {
            return;
        }
        let resolve = |id: &str| -> String {
            if id == "default" {
                return id.to_owned();
            }
            postscripts
                .and_then(|map| map.get(id))
                .map(String::as_str)
                .filter(|ps| !ps.is_empty())
                .unwrap_or(id)
                .to_owned()
        };
        let base_id = node
            .text_style
            .as_ref()
            .map_or("default", |s| s.font_id.as_str());
        let base = resolve(base_id);
        let runs = node.text_runs.iter().map(|r| {
            (
                r.start,
                r.end,
                resolve(r.font_id.as_deref().unwrap_or(base_id)),
                r.variations.is_some(),
            )
        });
        let raw = self.bind(fingerprints(&node.text, &base, runs));
        node.bindings.insert(KEY.into(), raw);
    }

    fn valid(&self) -> bool {
        self.layer.is_none_or(|index| index <= 16)
            && self.names.valid()
            && self.ranges.len() <= 4096
            && self
                .ranges
                .iter()
                .all(|&[start, end, slot]| start < end && end <= 100_000 && slot <= 16)
            && self.ranges.windows(2).all(|pair| pair[0][1] <= pair[1][0])
    }

    pub fn from_receipt(receipt: &serde_json::Value) -> Option<Self> {
        let raw = receipt.get("weightSlots")?;
        let ranges = raw.get("ranges")?.as_array()?;
        if ranges.len() > 4096
            || raw["names"]["ranges"]
                .as_array()
                .is_some_and(|r| r.len() > 4096)
        {
            return None;
        }
        Self::deserialize(raw).ok().filter(Self::valid)
    }

    #[cfg(any(feature = "document-interop", target_arch = "wasm32", test))]
    pub fn read(doc: &crate::scene::Document, node: &Node) -> Self {
        use crate::design_system::FontSource;
        let Some(Bound {
            mut slots,
            face,
            spans,
        }) = crate::interop::sketch_binding(doc, node, KEY)
            .filter(|raw| raw.len() <= 160 * 1024)
            .and_then(|raw| serde_json::from_str::<Bound>(raw).ok())
            .filter(|bound| bound.slots.valid())
        else {
            return Self::default();
        };
        let retained = crate::interop::sketch_binding(doc, node, "sketchSourceFonts")
            .and_then(|s| serde_json::from_str::<FontSource>(s).ok());
        let source = doc
            .design_system
            .as_ref()
            .and_then(|s| s.font_sources.get(&node.id))
            .or(retained.as_ref());
        // A native FIG import mirrors the retained binding names into
        // `font_sources` (and Sketch fallback wraps them in `sketchSourceFonts`).
        // Those equal names are not user replacements, so they must not
        // invalidate the binding's stored fingerprints.
        let retained_layer = slots.names.layer.as_ref().map(display_name);
        let retained_runs: Vec<Option<String>> = node
            .text_runs
            .iter()
            .map(|run| slots.names.range(run).map(display_name))
            .collect();
        let source_matches_retained = source.is_some_and(|s| {
            let style_matches = match s.style.as_deref() {
                Some(name) => retained_layer.as_deref() == Some(name),
                None => retained_layer.is_none(),
            };
            if !style_matches {
                return false;
            }
            for (index, name) in retained_runs.iter().enumerate() {
                if let Some(name) = name
                    && s.runs.get(&index.to_string()).map(String::as_str) != Some(name.as_str())
                {
                    return false;
                }
            }
            s.runs.iter().all(|(key, value)| {
                let Ok(index) = key.parse::<usize>() else {
                    return false;
                };
                retained_runs
                    .get(index)
                    .and_then(Option::as_deref)
                    .is_some_and(|name| name == value)
                    || retained_layer.as_deref() == Some(value.as_str())
            })
        });
        // A fallback keeps the source face until the user replaces it.
        // When a resource has been matched, compare its PostScript name.
        let current = |id: &str, original: Option<&str>| {
            // Resolving an exact built-in face did not replace the native
            // FIG family. Still require the original face and span receipts.
            let original = original.filter(|n| {
                source.is_none_or(|s| !s.resolved.contains(*n))
                    || (id == "default"
                        && *n == "Noto Sans SC Black"
                        && source_matches_retained
                        && source.is_some_and(|s| s.digest.is_none() && s.run_digests.is_empty())
                        && node.text_style.as_ref().is_some_and(|style| {
                            style.weight == 900.
                                && !style.italic
                                && style.line_box_baseline == "figma-pixel-leading"
                        }))
            });
            if id == "default" {
                return original.unwrap_or(id).to_owned();
            }
            let matched = doc
                .fonts
                .get(id)
                .and_then(|f| f.postscript.as_deref())
                .filter(|ps| !ps.is_empty())
                .unwrap_or(id);
            let compact = |value: &str| -> String {
                value
                    .chars()
                    .filter(|c| !matches!(c, ' ' | '-' | '_'))
                    .map(|c| c.to_ascii_lowercase())
                    .collect()
            };
            // Figma sometimes writes a family and style without a PostScript
            // name (e.g. "Poppins Semi Bold" vs "Poppins-SemiBold"), or a
            // variable font's PostScript name omits the style token.
            if let Some(name) = original {
                let matched_compact = compact(matched);
                let name_compact = compact(name);
                if matched == name || matched_compact == name_compact {
                    return name.to_owned();
                }
                if let Some(resource) = doc.fonts.get(id) {
                    let family_compact = compact(&resource.family);
                    if !family_compact.is_empty()
                        && name_compact.starts_with(&family_compact)
                        && super::style_weight(&name_compact[family_compact.len()..]).is_some()
                    {
                        return name.to_owned();
                    }
                }
            }
            matched.to_owned()
        };
        let base_id = node
            .text_style
            .as_ref()
            .map_or("default", |s| s.font_id.as_str());
        let fingerprint_with = |filter_retained: bool| -> ([u8; 32], [u8; 32]) {
            let source_style = source
                .and_then(|s| s.style.as_deref())
                .filter(|name| !filter_retained || retained_layer.as_deref() != Some(*name));
            let base = current(base_id, source_style);
            let runs = node.text_runs.iter().enumerate().map(|(idx, r)| {
                let retained_run = retained_runs.get(idx).and_then(Option::as_deref);
                let original = source
                    .and_then(|s| s.runs.get(&idx.to_string()))
                    .map(String::as_str)
                    .filter(|name| {
                        !filter_retained
                            || (retained_run != Some(*name)
                                && retained_layer.as_deref() != Some(*name))
                    });
                let name = match r.font_id.as_deref() {
                    None if original.is_none() => base.clone(),
                    id => current(id.unwrap_or("default"), original),
                };
                (r.start, r.end, name, r.variations.is_some())
            });
            fingerprints(&node.text, &base, runs)
        };
        let (filtered_face, filtered_spans) = fingerprint_with(true);
        let (full_face, full_spans) = fingerprint_with(false);
        let (layer_valid, ranges_valid) = if source_matches_retained {
            (
                filtered_face == face || full_face == face,
                filtered_spans == spans || full_spans == spans,
            )
        } else {
            (full_face == face, full_spans == spans)
        };
        if !layer_valid {
            slots.layer = None;
            slots.names.layer = None;
        }
        if !ranges_valid {
            slots.ranges.clear();
            slots.names.ranges.clear();
        }
        slots
    }

    pub fn position(&self, run: &crate::font::TextRun) -> Option<usize> {
        let i = self
            .ranges
            .binary_search_by_key(&run.start, |r| r[0])
            .ok()?;
        (run.end == self.ranges[i][1]).then_some(self.ranges[i][2])
    }
}
