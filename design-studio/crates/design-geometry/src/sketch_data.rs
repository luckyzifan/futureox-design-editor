//! Document-owned, offline population resources. Nodes carry only a small
//! binding. Dataset payloads are shared when documents are cloned for layout.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub type Catalog = BTreeMap<String, Arc<Dataset>>;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    dataset_id: String,
    order: Order,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    field: Option<String>,
    cursor: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Order {
    Sequential,
    Random,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Text,
    Json,
    Images,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Payload {
    id: String,
    name: String,
    kind: Kind,
    items: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    records: Vec<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    fields: Vec<String>,
}

// Validate the immutable resource once when decoding it. Subsequent document
// edits and render preparation need only the resource ID and its byte charge.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Dataset {
    payload: Payload,
    #[serde(skip)]
    bytes: usize,
}
impl<'de> Deserialize<'de> for Dataset {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let payload = Payload::deserialize(deserializer)?;
        let bytes = resource_bytes(&payload).map_err(serde::de::Error::custom)?;
        Ok(Self { payload, bytes })
    }
}

fn valid_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && !matches!(s, "__proto__" | "prototype" | "constructor")
}

impl Binding {
    /// Identifier for resolving the dataset in a page-scoped export.
    pub fn dataset_id(&self) -> &str {
        &self.dataset_id
    }

    pub fn is_builtin(&self) -> bool {
        matches!(
            self.dataset_id.as_str(),
            "builtin-names"
                | "builtin-roles"
                | "builtin-cities"
                | "builtin-avatars"
                | "builtin-tile-patterns"
                | "builtin-team-json"
        )
    }

    pub fn validate(&self, schema: u32, catalog: Option<&Catalog>) -> Result<(), String> {
        let builtin = self.is_builtin();
        if schema < 38
            || !valid_key(&self.dataset_id)
            || self.cursor > 5000
            || self.field.as_deref().is_some_and(|f| !valid_key(f))
            || !(builtin || catalog.is_some_and(|c| c.contains_key(&self.dataset_id)))
        {
            return Err("Invalid Sketch Data binding or missing dataset".into());
        }
        Ok(())
    }
}

const MAX_CATALOG_BYTES: usize = 64 * 1024 * 1024;

fn resource_bytes(ds: &Payload) -> Result<usize, String> {
    let mut bytes = 0usize;
    if !valid_key(&ds.id)
        || ds.id.starts_with("builtin-")
        || ds.name.is_empty()
        || ds.name.len() > 1024
        || ds.items.is_empty()
        || ds.items.len() > 5000
        || ds.fields.len() > 5000
        || ds.fields.iter().any(|f| !valid_key(f))
        || (!ds.records.is_empty() && (ds.kind != Kind::Json || ds.records.len() != ds.items.len()))
        || ds.fields.is_empty() != ds.records.is_empty()
    {
        return Err("Invalid Sketch Data dataset".into());
    }
    if ds.kind == Kind::Images
        && (ds.items.len() > 128
            || ds.items.iter().any(|s| {
                let payload = [
                    "data:image/png;base64,",
                    "data:image/jpeg;base64,",
                    "data:image/webp;base64,",
                    "data:image/gif;base64,",
                    "data:image/tiff;base64,",
                ]
                .iter()
                .find_map(|prefix| s.strip_prefix(prefix));
                payload.is_none_or(|b| {
                    b.is_empty()
                        || b.len() > (8 * 1024 * 1024_usize).div_ceil(3) * 4
                        || !b.bytes().all(|ch| {
                            ch.is_ascii_alphanumeric() || matches!(ch, b'+' | b'/' | b'=')
                        })
                })
            }))
    {
        return Err("Invalid local Sketch Data image".into());
    }
    let fields: BTreeSet<_> = ds.fields.iter().collect();
    if fields.len() != ds.fields.len()
        || ds
            .records
            .iter()
            .any(|row| row.is_empty() || row.keys().any(|k| !fields.contains(k)))
    {
        return Err("Invalid Sketch Data record fields".into());
    }
    let strings = ds.items.iter().chain(&ds.fields).chain(
        ds.records
            .iter()
            .flat_map(|r| r.iter().flat_map(|(k, v)| [k, v])),
    );
    for s in strings {
        bytes = bytes.saturating_add(s.len() + 16);
        if bytes > MAX_CATALOG_BYTES {
            return Err("Sketch Data catalog exceeds 64 MiB".into());
        }
    }
    Ok(bytes)
}

pub fn validate_catalog(schema: u32, catalog: &Catalog) -> Result<(), String> {
    if catalog.is_empty() {
        return Ok(());
    }
    if schema < 38 || catalog.len() > 128 {
        return Err("Sketch Data catalog exceeds limits".into());
    }
    let mut total = 0usize;
    for (id, dataset) in catalog {
        if id != &dataset.payload.id {
            return Err("Sketch Data catalog ID mismatch".into());
        }
        total = total.saturating_add(dataset.bytes);
        if total > MAX_CATALOG_BYTES {
            return Err("Sketch Data catalog exceeds 64 MiB".into());
        }
    }
    Ok(())
}
