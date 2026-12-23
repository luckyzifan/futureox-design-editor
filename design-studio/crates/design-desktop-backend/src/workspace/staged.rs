#[cfg(test)]
use super::lifetime_tests;
use super::{AssetKind, BTreeMap, BTreeSet, Result, Value, blocks, invalid};
use crate::workspace_snapshot::Checkpoints;

pub(super) struct StagedRevision {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) digest: String,
    pub(super) snapshot: blocks::Snapshot,
    pub(super) checkpoints: Checkpoints,
}
impl StagedRevision {
    pub(super) fn new(schema: i64, document: &Value, digest: String) -> Result<Self> {
        #[cfg(test)]
        lifetime_tests::before_encode(document);
        Ok(Self {
            id: document["id"]
                .as_str()
                .ok_or_else(|| invalid("Missing document ID"))?
                .into(),
            name: document["name"]
                .as_str()
                .ok_or_else(|| invalid("Missing document name"))?
                .into(),
            digest,
            snapshot: blocks::Snapshot::encode(
                schema,
                crate::workspace_snapshot::encode(document)?,
            ),
            checkpoints: Checkpoints::new(),
        })
    }
    pub(super) fn from_owned(schema: i64, document: Value, digest: String) -> Result<Self> {
        #[cfg(test)]
        lifetime_tests::before_encode(&document);
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?
            .into();
        let name = document["name"]
            .as_str()
            .ok_or_else(|| invalid("Missing document name"))?
            .into();
        Ok(Self {
            id,
            name,
            digest,
            snapshot: blocks::Snapshot::encode(
                schema,
                crate::workspace_snapshot::encode_owned_with_known(
                    document,
                    &BTreeMap::new(),
                    |_| false,
                )?,
            ),
            checkpoints: Checkpoints::new(),
        })
    }
    pub(super) fn from_in_place_with_known(
        schema: i64,
        document: &mut Value,
        digest: String,
        paths: Option<BTreeMap<String, AssetKind>>,
        known_pointers: &BTreeMap<String, (String, AssetKind)>,
        verified_assets: &BTreeSet<(String, AssetKind)>,
        can_reuse_pointer: impl Fn(&str) -> bool,
    ) -> Result<(Self, BTreeMap<String, (String, AssetKind)>)> {
        let id = document["id"]
            .as_str()
            .ok_or_else(|| invalid("Missing document ID"))?
            .into();
        let name = document["name"]
            .as_str()
            .ok_or_else(|| invalid("Missing document name"))?
            .into();
        let (snapshot, next_pointers) = match paths {
            Some(paths) => crate::workspace_snapshot::encode_in_place_with_known_paths(
                document,
                paths,
                known_pointers,
                verified_assets,
                can_reuse_pointer,
            )?,
            None => crate::workspace_snapshot::encode_in_place_with_known(
                document,
                known_pointers,
                verified_assets,
                can_reuse_pointer,
            )?,
        };
        Ok((
            Self {
                id,
                name,
                digest,
                snapshot: blocks::Snapshot::encode(schema, snapshot),
                checkpoints: Checkpoints::new(),
            },
            next_pointers,
        ))
    }
}
