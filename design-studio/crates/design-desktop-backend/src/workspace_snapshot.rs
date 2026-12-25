//! Private SQLite encoding. References live in a versioned envelope and are
//! interpreted only at schema-known asset leaves, never in arbitrary user text.
use crate::digest_hex;
use crate::{BackendError, Result, bounded_json, document_byte_limit, exact_json_value_len};
use futureox_design_kernel::native_accel::Sha256Stream;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqliteConnection};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;

pub fn snapshot_byte_limit() -> usize {
    document_byte_limit().saturating_add(64 * 1024)
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Font,
    Image,
}
impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Font => "font",
            Self::Image => "image",
        }
    }
}
pub struct Asset {
    pub hash: String,
    pub kind: Kind,
    pub value: String,
}
pub struct Encoded {
    pub bytes: Vec<u8>,
    pub assets: BTreeMap<String, Asset>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    pointer: String,
    hash: String,
    kind: Kind,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    format: String,
    version: u32,
    document: Value,
    resources: Vec<Reference>,
}
#[derive(Serialize)]
struct EnvelopeRef<'a> {
    format: &'static str,
    version: u32,
    document: &'a Value,
    resources: &'a [Reference],
}
fn corrupt(message: &str) -> BackendError {
    BackendError::new("WORKSPACE_CORRUPT", message)
}
fn db(error: sqlx::Error) -> BackendError {
    BackendError::new(
        "WORKSPACE_ERROR",
        format!("Workspace resource query failed: {error}"),
    )
}
pub(crate) fn segment(value: &str) -> Cow<'_, str> {
    if !value.bytes().any(|b| b == b'~' || b == b'/') {
        Cow::Borrowed(value)
    } else {
        Cow::Owned(value.replace('~', "~0").replace('/', "~1"))
    }
}
pub fn asset_hash(kind: Kind, value: &[u8]) -> String {
    let mut digest = futureox_design_kernel::native_accel::Sha256Stream::new();
    digest.update(kind.label().as_bytes());
    digest.update([0]);
    digest.update(value);
    digest_hex(&digest.finalize()[..])
}
fn base64(value: &str) -> bool {
    futureox_design_kernel::native_accel::canonical_base64_decoded_len(value.as_bytes()).is_some()
}
fn valid_resource(kind: Kind, value: &str) -> bool {
    match kind {
        Kind::Font => base64(value),
        Kind::Image => futureox_design_kernel::raster_import::EMBEDDED_IMAGE_PREFIXES
            .into_iter()
            .any(|prefix| value.strip_prefix(prefix).is_some_and(base64)),
    }
}
fn has_image_paints(value: &Value) -> bool {
    value.as_array().is_some_and(|arr| {
        arr.iter()
            .any(|p| p.as_object().is_some_and(|o| o.contains_key("image")))
    })
}
fn has_pose_images(value: &Value) -> bool {
    value.get("fills").is_some_and(has_image_paints)
        || value
            .get("strokes")
            .and_then(Value::as_array)
            .is_some_and(|strokes| {
                strokes.iter().any(|s| {
                    s.get("paint")
                        .and_then(Value::as_object)
                        .is_some_and(|p| p.contains_key("image"))
                })
            })
}
fn paints(value: &Value, pointer: &str, paths: &mut BTreeMap<String, Kind>) {
    if let Some(paints) = value.as_array() {
        for (index, paint) in paints.iter().enumerate() {
            if paint.as_object().is_some_and(|p| p.contains_key("image")) {
                paths.insert(format!("{pointer}/{index}/image"), Kind::Image);
            }
        }
    }
}
fn pose(value: &Value, pointer: &str, paths: &mut BTreeMap<String, Kind>) {
    if let Some(fills) = value.get("fills")
        && has_image_paints(fills)
    {
        paints(fills, &format!("{pointer}/fills"), paths);
    }
    if let Some(strokes) = value.get("strokes").and_then(Value::as_array) {
        for (index, stroke) in strokes.iter().enumerate() {
            if stroke
                .get("paint")
                .and_then(Value::as_object)
                .is_some_and(|p| p.contains_key("image"))
            {
                paths.insert(
                    format!("{pointer}/strokes/{index}/paint/image"),
                    Kind::Image,
                );
            }
        }
    }
}
pub(crate) fn resource_paths(document: &Value) -> BTreeMap<String, Kind> {
    let mut paths = BTreeMap::new();
    if let Some(fonts) = document.get("fonts").and_then(Value::as_object) {
        for (id, font) in fonts {
            if font.as_object().is_some_and(|f| f.contains_key("data")) {
                paths.insert(format!("/fonts/{}/data", segment(id)), Kind::Font);
            }
        }
    }
    if let Some(nodes) = document.get("nodes").and_then(Value::as_object) {
        for (id, node) in nodes {
            let pose_hit = has_pose_images(node);
            let overrides = node
                .get("instance")
                .and_then(|inst| inst.get("overrides"))
                .and_then(Value::as_object);
            let overrides_hit = overrides.is_some_and(|ov| ov.values().any(has_pose_images));
            if !pose_hit && !overrides_hit {
                continue;
            }
            let pointer = format!("/nodes/{}", segment(id));
            if pose_hit {
                pose(node, &pointer, &mut paths);
            }
            if overrides_hit && let Some(overrides) = overrides {
                for (key, fields) in overrides {
                    if has_pose_images(fields) {
                        pose(
                            fields,
                            &format!("{pointer}/instance/overrides/{}", segment(key)),
                            &mut paths,
                        );
                    }
                }
            }
        }
    }
    if let Some(clips) = document.get("animations").and_then(Value::as_array) {
        for (clip_index, clip) in clips.iter().enumerate() {
            if let Some(tracks) = clip.get("tracks").and_then(Value::as_array) {
                for (track_index, track) in tracks.iter().enumerate() {
                    if let Some(keys) = track.get("keyframes").and_then(Value::as_array) {
                        for (key_index, key) in keys.iter().enumerate() {
                            if let Some(value) = key.get("value")
                                && has_pose_images(value)
                            {
                                pose(
                                    value,
                                    &format!(
                                        "/animations/{clip_index}/tracks/{track_index}/keyframes/{key_index}/value"
                                    ),
                                    &mut paths,
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(styles) = document
        .pointer("/designSystem/styles")
        .and_then(Value::as_object)
    {
        for (id, style) in styles {
            if style.get("kind").and_then(Value::as_str) == Some("paint")
                && let Some(value) = style.get("value")
                && has_image_paints(value)
            {
                paints(
                    value,
                    &format!("/designSystem/styles/{}/value", segment(id)),
                    &mut paths,
                );
            }
        }
    }
    paths
}
pub fn encode(document: &Value) -> Result<Encoded> {
    let paths = resource_paths(document);
    let mut extracted = Vec::new();
    let mut assets = BTreeMap::new();
    for (pointer, kind) in paths {
        let Some(value) = document.pointer(&pointer).and_then(Value::as_str) else {
            continue;
        };
        // Tiny values remain inline: a SHA/path reference would increase both
        // storage and work. Every extracted leaf saves more than its envelope.
        if value.len() < pointer.len() + 512 || !valid_resource(kind, value) {
            continue;
        }
        let digest = asset_hash(kind, value.as_bytes());
        assets.entry(digest.clone()).or_insert_with(|| Asset {
            hash: digest.clone(),
            kind,
            value: value.to_owned(),
        });
        extracted.push(Reference {
            pointer,
            hash: digest,
            kind,
        });
    }
    if extracted.is_empty() {
        let envelope = EnvelopeRef {
            format: "forma-workspace-snapshot",
            version: 2,
            document,
            resources: &[],
        };
        let bytes = bounded_json(
            &envelope,
            snapshot_byte_limit(),
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
        )?;
        return Ok(Encoded { bytes, assets });
    }
    let mut cloned_doc = document.clone();
    for reference in &extracted {
        *cloned_doc
            .pointer_mut(&reference.pointer)
            .ok_or_else(|| corrupt("Resource path disappeared during encoding"))? = Value::Null;
    }
    let envelope = Envelope {
        format: "forma-workspace-snapshot".into(),
        version: 2,
        document: cloned_doc,
        resources: extracted,
    };
    let bytes = bounded_json(
        &envelope,
        snapshot_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    Ok(Encoded { bytes, assets })
}
pub fn encode_owned_with_known(
    document: Value,
    known_pointers: &BTreeMap<String, (String, Kind)>,
    can_reuse_pointer: impl Fn(&str) -> bool,
) -> Result<Encoded> {
    let paths = resource_paths(&document);
    let mut envelope = Envelope {
        format: "forma-workspace-snapshot".into(),
        version: 2,
        document,
        resources: Vec::new(),
    };
    let mut assets = BTreeMap::new();
    for (pointer, kind) in paths {
        if can_reuse_pointer(&pointer)
            && let Some((known_hash, known_kind)) = known_pointers.get(&pointer)
            && *known_kind == kind
        {
            let slot = envelope
                .document
                .pointer_mut(&pointer)
                .ok_or_else(|| corrupt("Resource path disappeared during encoding"))?;
            let Value::String(value) = std::mem::take(slot) else {
                return Err(corrupt("Resource target changed during encoding"));
            };
            assets.entry(known_hash.clone()).or_insert_with(|| Asset {
                hash: known_hash.clone(),
                kind,
                value,
            });
            envelope.resources.push(Reference {
                pointer,
                hash: known_hash.clone(),
                kind,
            });
            continue;
        }
        let Some(value) = envelope.document.pointer(&pointer).and_then(Value::as_str) else {
            continue;
        };
        if value.len() < pointer.len() + 512 || !valid_resource(kind, value) {
            continue;
        }
        let digest = asset_hash(kind, value.as_bytes());
        let slot = envelope
            .document
            .pointer_mut(&pointer)
            .ok_or_else(|| corrupt("Resource path disappeared during encoding"))?;
        let Value::String(value) = std::mem::take(slot) else {
            return Err(corrupt("Resource target changed during encoding"));
        };
        assets.entry(digest.clone()).or_insert_with(|| Asset {
            hash: digest.clone(),
            kind,
            value,
        });
        envelope.resources.push(Reference {
            pointer,
            hash: digest,
            kind,
        });
    }
    let bytes = bounded_json(
        &envelope,
        snapshot_byte_limit(),
        futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
    )?;
    Ok(Encoded { bytes, assets })
}

pub(crate) const CHECKPOINT_STRIDE: usize = 256 * 1024;
pub(crate) type Checkpoints = Vec<Sha256Stream>;

/// Digest bytes and retain the prefix hashing states at every complete
/// checkpoint stride, matching Cache::refresh's page boundaries.
pub(crate) fn hash_with_checkpoints(bytes: &[u8]) -> (String, Checkpoints) {
    let mut hasher = Sha256Stream::new();
    let mut checkpoints = Vec::with_capacity(bytes.len() / CHECKPOINT_STRIDE);
    for chunk in bytes.chunks(CHECKPOINT_STRIDE) {
        hasher.update(chunk);
        if chunk.len() == CHECKPOINT_STRIDE {
            checkpoints.push(hasher.clone());
        }
    }
    (digest_hex(&hasher.finalize()[..]), checkpoints)
}

struct PlainFrameWriter {
    bytes: Vec<u8>,
    limit: usize,
    embedded_limit: usize,
    embedded_start: usize,
    exceeded: bool,
    hasher: Sha256Stream,
    hashed: usize,
    checkpoints: Checkpoints,
}
impl Write for PlainFrameWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.len() > self.limit.saturating_sub(self.bytes.len())
            || buf.len()
                > self
                    .embedded_limit
                    .saturating_sub(self.bytes.len() - self.embedded_start)
        {
            self.exceeded = true;
            return Err(std::io::Error::other("JSON byte limit exceeded"));
        }
        if self.bytes.capacity().saturating_sub(self.bytes.len()) < buf.len() {
            let target_extra = self.bytes.len().max(16 * 1024).max(buf.len());
            let clamped_extra = target_extra.min(self.limit.saturating_sub(self.bytes.len()));
            self.bytes
                .try_reserve(clamped_extra)
                .map_err(|_| std::io::Error::other("Document allocation failed"))?;
        }
        self.bytes.extend_from_slice(buf);
        let mut remaining = buf;
        while !remaining.is_empty() {
            let room = CHECKPOINT_STRIDE - (self.hashed % CHECKPOINT_STRIDE);
            let take = room.min(remaining.len());
            self.hasher.update(&remaining[..take]);
            self.hashed += take;
            if self.hashed % CHECKPOINT_STRIDE == 0 {
                self.checkpoints.push(self.hasher.clone());
            }
            remaining = &remaining[take..];
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// One-pass snapshot encoding for documents without extractable resources:
/// the canonical document JSON is written exactly once inside the envelope,
/// and its digest plus checkpoint states are computed from those same embedded
/// bytes.
pub(crate) fn encode_plain_with_digest(
    document: &Value,
) -> Result<(Encoded, String, usize, Checkpoints)> {
    let prefix = b"{\"format\":\"forma-workspace-snapshot\",\"version\":2,\"document\":";
    let suffix = b",\"resources\":[]}";
    let limit = snapshot_byte_limit();
    let embedded_limit = document_byte_limit();
    let code = futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE;
    if prefix.len() > limit {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    let mut bytes = Vec::with_capacity(prefix.len().min(limit));
    bytes.extend_from_slice(prefix);
    let embedded_start = bytes.len();
    let mut writer = PlainFrameWriter {
        bytes,
        limit,
        embedded_limit,
        embedded_start,
        exceeded: false,
        hasher: Sha256Stream::new(),
        hashed: 0,
        checkpoints: Vec::new(),
    };
    let ser_res = {
        let mut buffered = std::io::BufWriter::with_capacity(16 * 1024, &mut writer);
        serde_json::to_writer(&mut buffered, document)
            .map_err(std::io::Error::other)
            .and_then(|()| buffered.flush())
    };
    if let Err(error) = ser_res {
        return Err(BackendError::new(
            if writer.exceeded {
                code
            } else {
                "INVALID_DOCUMENT"
            },
            error.to_string(),
        ));
    }
    let embedded_len = writer.bytes.len() - embedded_start;
    if embedded_len > embedded_limit {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    if suffix.len() > limit.saturating_sub(writer.bytes.len()) {
        return Err(BackendError::new(code, "JSON byte limit exceeded"));
    }
    writer.bytes.extend_from_slice(suffix);
    let PlainFrameWriter {
        bytes,
        hasher,
        checkpoints,
        ..
    } = writer;
    let digest = digest_hex(&hasher.finalize()[..]);
    crate::validate_document(document)?;
    Ok((
        Encoded {
            bytes,
            assets: BTreeMap::new(),
        },
        digest,
        embedded_len,
        checkpoints,
    ))
}

/// Encode an envelope in place without cloning or re-hashing unchanged assets.
/// Temporarily replaces extracted asset leaves with `Value::Null` while writing
/// the envelope JSON, then restores every leaf before returning so the caller
/// can retain `document` directly as its next delta cache base.
pub fn encode_in_place_with_known(
    document: &mut Value,
    known_pointers: &BTreeMap<String, (String, Kind)>,
    verified_assets: &BTreeSet<(String, Kind)>,
    can_reuse_pointer: impl Fn(&str) -> bool,
) -> Result<(Encoded, BTreeMap<String, (String, Kind)>)> {
    let paths = resource_paths(document);
    encode_in_place_with_known_paths(
        document,
        paths,
        known_pointers,
        verified_assets,
        can_reuse_pointer,
    )
}

/// Encode in place using resource paths already collected from `document`.
/// Callers must not mutate resource-bearing slots between the scan and encoding.
pub(crate) fn encode_in_place_with_known_paths(
    document: &mut Value,
    paths: BTreeMap<String, Kind>,
    known_pointers: &BTreeMap<String, (String, Kind)>,
    verified_assets: &BTreeSet<(String, Kind)>,
    can_reuse_pointer: impl Fn(&str) -> bool,
) -> Result<(Encoded, BTreeMap<String, (String, Kind)>)> {
    let mut resources = Vec::new();
    let mut assets = BTreeMap::new();
    let mut next_pointers = BTreeMap::new();
    let mut restorations: Vec<(String, Value)> = Vec::new();
    let mut error: Option<BackendError> = None;

    for (pointer, kind) in paths {
        if can_reuse_pointer(&pointer)
            && let Some((known_hash, known_kind)) = known_pointers.get(&pointer)
            && *known_kind == kind
        {
            let Some(slot) = document.pointer_mut(&pointer) else {
                error = Some(corrupt("Resource path disappeared during encoding"));
                break;
            };
            if !slot.is_string() {
                error = Some(corrupt("Resource target changed during encoding"));
                break;
            }
            let taken = std::mem::take(slot);
            if !assets.contains_key(known_hash) {
                let value = if verified_assets.contains(&(known_hash.clone(), kind)) {
                    String::new()
                } else {
                    taken.as_str().unwrap_or_default().to_owned()
                };
                assets.insert(
                    known_hash.clone(),
                    Asset {
                        hash: known_hash.clone(),
                        kind,
                        value,
                    },
                );
            }
            restorations.push((pointer.clone(), taken));
            next_pointers.insert(pointer.clone(), (known_hash.clone(), kind));
            resources.push(Reference {
                pointer,
                hash: known_hash.clone(),
                kind,
            });
            continue;
        }
        let Some(value_str) = document.pointer(&pointer).and_then(Value::as_str) else {
            continue;
        };
        if value_str.len() < pointer.len() + 512 || !valid_resource(kind, value_str) {
            continue;
        }
        let digest = asset_hash(kind, value_str.as_bytes());
        let Some(slot) = document.pointer_mut(&pointer) else {
            error = Some(corrupt("Resource path disappeared during encoding"));
            break;
        };
        let taken = std::mem::take(slot);
        if !assets.contains_key(&digest) {
            let value = if verified_assets.contains(&(digest.clone(), kind)) {
                String::new()
            } else {
                taken.as_str().unwrap_or_default().to_owned()
            };
            assets.insert(
                digest.clone(),
                Asset {
                    hash: digest.clone(),
                    kind,
                    value,
                },
            );
        }
        restorations.push((pointer.clone(), taken));
        next_pointers.insert(pointer.clone(), (digest.clone(), kind));
        resources.push(Reference {
            pointer,
            hash: digest,
            kind,
        });
    }

    let bytes = if let Some(err) = error {
        Err(err)
    } else {
        let envelope = EnvelopeRef {
            format: "forma-workspace-snapshot",
            version: 2,
            document: &*document,
            resources: &resources,
        };
        bounded_json(
            &envelope,
            snapshot_byte_limit(),
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
        )
    };

    for (pointer, original) in restorations.into_iter().rev() {
        if let Some(slot) = document.pointer_mut(&pointer) {
            *slot = original;
        }
    }

    let bytes = bytes?;
    Ok((Encoded { bytes, assets }, next_pointers))
}
pub async fn checked_asset(
    connection: &mut SqliteConnection,
    digest: &str,
    kind: Kind,
) -> Result<String> {
    // A corrupt length must not materialize an unbounded BLOB before checking it.
    let row = sqlx::query("SELECT kind,byte_length,CASE WHEN length(value)<=? THEN value ELSE NULL END AS value FROM assets WHERE hash=?")
        .bind(document_byte_limit() as i64).bind(digest).fetch_optional(connection).await.map_err(db)?.ok_or_else(||corrupt("Workspace resource is missing; snapshot retained"))?;
    let stored_kind: String = row.try_get("kind").map_err(db)?;
    let declared: i64 = row.try_get("byte_length").map_err(db)?;
    let bytes: Option<Vec<u8>> = row.try_get("value").map_err(db)?;
    let bytes = bytes.ok_or_else(|| BackendError::new(futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT, "Workspace resource exceeds this session's working-memory allowance; stored bytes retained"))?;
    if stored_kind != kind.label()
        || declared != bytes.len() as i64
        || asset_hash(kind, &bytes) != digest
    {
        return Err(corrupt(
            "Workspace resource hash/metadata mismatch; stored bytes retained",
        ));
    }
    let value = String::from_utf8(bytes).map_err(|_| corrupt("Workspace resource is not UTF-8"))?;
    if !valid_resource(kind, &value) {
        return Err(corrupt("Workspace resource encoding is invalid"));
    }
    Ok(value)
}
pub async fn decode_with_verified_assets(
    connection: &mut SqliteConnection,
    bytes: &[u8],
    encoding: i64,
    id: &str,
    revision: i64,
) -> Result<(Value, BTreeSet<(String, Kind)>)> {
    decode_inner(connection, bytes, encoding, id, revision, false)
        .await
        .map(|(doc, verified, _)| (doc, verified))
}

pub async fn decode_with_pointer_assets(
    connection: &mut SqliteConnection,
    bytes: &[u8],
    encoding: i64,
    id: &str,
    revision: i64,
) -> Result<(
    Value,
    BTreeSet<(String, Kind)>,
    BTreeMap<String, (String, Kind)>,
)> {
    decode_inner(connection, bytes, encoding, id, revision, true).await
}

async fn decode_inner(
    connection: &mut SqliteConnection,
    bytes: &[u8],
    encoding: i64,
    id: &str,
    revision: i64,
    include_pointer_assets: bool,
) -> Result<(
    Value,
    BTreeSet<(String, Kind)>,
    BTreeMap<String, (String, Kind)>,
)> {
    let marker = crate::workspace::snapshot_refs::marker_source(bytes)?;
    let (resolved_bytes, encoding, revision) = match marker {
        Some(source) => {
            let (resolved, encoding, revision) =
                crate::workspace::snapshot_refs::resolve_marker(connection, id, revision, source)
                    .await?;
            (Some(resolved), encoding, revision)
        }
        None => (None, encoding, revision),
    };
    let bytes = resolved_bytes.as_deref().unwrap_or(bytes);
    if bytes.len() > snapshot_byte_limit() {
        return Err(corrupt("Encoded snapshot exceeds its byte budget"));
    }
    if encoding == 1 {
        if bytes.len() > document_byte_limit() {
            return Err(corrupt("Legacy snapshot exceeds its byte budget"));
        }
        let doc = futureox_design_kernel::scene_store::parse_json_slice(bytes)
            .map_err(|_| corrupt("Legacy snapshot is invalid JSON"))?;
        return Ok((doc, BTreeSet::new(), BTreeMap::new()));
    }
    if encoding != 2 {
        return Err(corrupt("Unknown workspace snapshot encoding"));
    }
    let mut envelope: Envelope =
        match crate::workspace::blocks::decode(connection, bytes, id, revision).await? {
            Some(decoded) => decoded,
            None => futureox_design_kernel::scene_store::parse_json_slice(bytes)
                .map_err(|_| corrupt("Workspace snapshot envelope is invalid"))?,
        };
    if envelope.format != "forma-workspace-snapshot" || envelope.version != 2 {
        return Err(corrupt("Workspace snapshot envelope version is invalid"));
    }
    let allowed = (!envelope.resources.is_empty()).then(|| resource_paths(&envelope.document));
    let mut pointers = BTreeSet::new();
    let mut expected_assets: BTreeMap<String, (Kind, usize)> = BTreeMap::new();
    let mut expanded = exact_json_value_len(
        &envelope.document,
        document_byte_limit(),
        "WORKSPACE_CORRUPT",
    )?;
    for reference in &envelope.resources {
        if allowed
            .as_ref()
            .and_then(|allowed| allowed.get(&reference.pointer))
            != Some(&reference.kind)
            || !pointers.insert(&reference.pointer)
            || envelope.document.pointer(&reference.pointer) != Some(&Value::Null)
            || reference.hash.len() != 64
            || !reference.hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(corrupt(
                "Workspace reference is not a unique schema-known resource placeholder",
            ));
        }
        if let Some((kind, count)) = expected_assets.get_mut(&reference.hash) {
            if *kind != reference.kind {
                return Err(corrupt("Workspace reference kind mismatch"));
            }
            *count += 1;
        } else {
            expected_assets.insert(reference.hash.clone(), (reference.kind, 1));
        }
    }
    let mut resources: BTreeMap<String, (Kind, String, usize)> = BTreeMap::new();
    if !expected_assets.is_empty() {
        let byte_limit = document_byte_limit();
        let all_hashes: Vec<&str> = expected_assets.keys().map(String::as_str).collect();
        // Stage 1: batch-fetch compact asset metadata (zero BLOBs) to verify existence,
        // kind, single-resource allowance, and cumulative expanded budget fail-closed.
        let mut declared_lengths: BTreeMap<&str, usize> = BTreeMap::new();
        for chunk in all_hashes.chunks(128) {
            let mut qb = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "SELECT hash,kind,byte_length FROM assets WHERE hash IN (",
            );
            let mut sep = qb.separated(",");
            for digest in chunk {
                sep.push_bind(*digest);
            }
            qb.push(")");
            let rows = qb.build().fetch_all(&mut *connection).await.map_err(db)?;
            for row in rows {
                let digest: String = row.try_get("hash").map_err(db)?;
                let stored_kind: String = row.try_get("kind").map_err(db)?;
                let declared: i64 = row.try_get("byte_length").map_err(db)?;
                let Some((key, (expected_kind, use_count))) =
                    expected_assets.get_key_value(&digest)
                else {
                    continue;
                };
                if stored_kind != expected_kind.label() || declared < 0 {
                    return Err(corrupt(
                        "Workspace resource hash/metadata mismatch; stored bytes retained",
                    ));
                }
                let declared_len = usize::try_from(declared).unwrap_or(usize::MAX);
                if declared_len > byte_limit {
                    return Err(BackendError::new(
                        futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
                        "Workspace resource exceeds this session's working-memory allowance; stored bytes retained",
                    ));
                }
                // Resource syntax is ASCII with no JSON escapes: replacing null (4 bytes)
                // with a quoted string adds exactly value.len()-2 bytes per reference.
                let delta = declared_len.saturating_sub(2).checked_mul(*use_count);
                expanded = delta
                    .and_then(|d| expanded.checked_add(d))
                    .filter(|n| *n <= byte_limit)
                    .ok_or_else(|| corrupt("Expanded snapshot exceeds the document budget"))?;
                declared_lengths.insert(key.as_str(), declared_len);
            }
        }
        if declared_lengths.len() != expected_assets.len() {
            return Err(corrupt("Workspace resource is missing; snapshot retained"));
        }
        // Stage 2: partition hashes into byte-bounded batches (<= 16 MiB and <= 32 assets)
        // to eliminate N+1 SQLite round-trips while keeping peak per-query memory bounded.
        const PAYLOAD_BATCH_MAX_COUNT: usize = 32;
        const PAYLOAD_BATCH_MAX_BYTES: usize = 16 * 1024 * 1024;
        let mut batches: Vec<Vec<&str>> = Vec::new();
        let mut current_batch: Vec<&str> = Vec::new();
        let mut current_bytes = 0usize;
        for (&digest, &len) in &declared_lengths {
            if !current_batch.is_empty()
                && (current_batch.len() >= PAYLOAD_BATCH_MAX_COUNT
                    || current_bytes.saturating_add(len) > PAYLOAD_BATCH_MAX_BYTES)
            {
                batches.push(std::mem::take(&mut current_batch));
                current_bytes = 0;
            }
            current_batch.push(digest);
            current_bytes = current_bytes.saturating_add(len);
        }
        if !current_batch.is_empty() {
            batches.push(current_batch);
        }
        for batch in batches {
            let mut qb =
                sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT hash,CASE WHEN length(value)<=");
            qb.push_bind(byte_limit as i64);
            qb.push(" THEN value ELSE NULL END AS value FROM assets WHERE hash IN (");
            let mut sep = qb.separated(",");
            for digest in &batch {
                sep.push_bind(*digest);
            }
            qb.push(")");
            let rows = qb.build().fetch_all(&mut *connection).await.map_err(db)?;
            if rows.len() != batch.len() {
                return Err(corrupt("Workspace resource is missing; snapshot retained"));
            }
            for row in rows {
                let digest: String = row.try_get("hash").map_err(db)?;
                let bytes: Option<Vec<u8>> = row.try_get("value").map_err(db)?;
                let bytes = bytes.ok_or_else(|| {
                    BackendError::new(
                        futureox_design_foundation::error_codes::DOCUMENT_RESOURCE_LIMIT,
                        "Workspace resource exceeds this session's working-memory allowance; stored bytes retained",
                    )
                })?;
                let Some(&(expected_kind, use_count)) = expected_assets.get(&digest) else {
                    continue;
                };
                let Some(&declared_len) = declared_lengths.get(digest.as_str()) else {
                    return Err(corrupt("Workspace resource is missing; snapshot retained"));
                };
                if bytes.len() != declared_len || asset_hash(expected_kind, &bytes) != digest {
                    return Err(corrupt(
                        "Workspace resource hash/metadata mismatch; stored bytes retained",
                    ));
                }
                let value = String::from_utf8(bytes)
                    .map_err(|_| corrupt("Workspace resource is not UTF-8"))?;
                if !valid_resource(expected_kind, &value) {
                    return Err(corrupt("Workspace resource encoding is invalid"));
                }
                resources.insert(digest, (expected_kind, value, use_count));
            }
        }
        if resources.len() != expected_assets.len() {
            return Err(corrupt("Workspace resource is missing; snapshot retained"));
        }
    }
    let references = sqlx::query_scalar::<_, String>(
        "SELECT asset_hash FROM revision_assets WHERE document_id=? AND revision=?",
    )
    .bind(id)
    .bind(revision)
    .fetch_all(&mut *connection)
    .await
    .map_err(db)?
    .into_iter()
    .collect::<BTreeSet<_>>();
    if references.len() != resources.len()
        || resources.keys().any(|hash| !references.contains(hash))
    {
        return Err(corrupt("Workspace revision resource index is inconsistent"));
    }
    let verified = resources
        .iter()
        .map(|(hash, (kind, _, _))| (hash.clone(), *kind))
        .collect::<BTreeSet<_>>();
    let pointer_assets = if include_pointer_assets {
        envelope
            .resources
            .iter()
            .map(|r| (r.pointer.clone(), (r.hash.clone(), r.kind)))
            .collect::<BTreeMap<_, _>>()
    } else {
        BTreeMap::new()
    };
    for reference in envelope.resources {
        let slot = envelope
            .document
            .pointer_mut(&reference.pointer)
            .ok_or_else(|| corrupt("Workspace resource target disappeared"))?;
        let use_count = resources.get(&reference.hash).map_or(0, |e| e.2);
        let value = if use_count <= 1 {
            resources.remove(&reference.hash).unwrap().1
        } else {
            let entry = resources.get_mut(&reference.hash).unwrap();
            entry.2 -= 1;
            entry.1.clone()
        };
        *slot = Value::String(value);
    }
    Ok((envelope.document, verified, pointer_assets))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_pass_plain_snapshot_matches_general_encoding_and_digest() {
        let documents = [
            serde_json::json!({
                "schemaVersion": 6,
                "id": "20000000-0000-0000-0000-000000000001",
                "name": "雪 \\\" line\\n",
                "pages": [{
                    "id": "20000000-0000-0000-0000-000000000002",
                    "name": "Page",
                    "background": "#ffffff",
                    "children": []
                }],
                "nodes": {},
                "unknown": [1.25, -0.0, true, null, "text"]
            }),
            serde_json::json!({
                "schemaVersion": 6,
                "id": "30000000-0000-0000-0000-000000000001",
                "name": "unicode \u{1f600}",
                "pages": [{
                    "id": "30000000-0000-0000-0000-000000000002",
                    "name": "P",
                    "background": "#ffffff",
                    "children": ["30000000-0000-0000-0000-000000000003"]
                }],
                "nodes": {
                    "30000000-0000-0000-0000-000000000003": {
                        "id": "30000000-0000-0000-0000-000000000003",
                        "kind": "rectangle",
                        "name": "Node",
                        "width": 42.5,
                        "height": 12,
                        "fills": [{"kind": "solid", "color": "#123456"}]
                    }
                }
            }),
        ];
        for document in documents {
            assert!(resource_paths(&document).is_empty());
            let mut general_document = document.clone();
            let expected = encode_in_place_with_known(
                &mut general_document,
                &BTreeMap::new(),
                &BTreeSet::new(),
                |_| false,
            )
            .unwrap()
            .0;
            let (encoded, digest, embedded_len, checkpoints) =
                encode_plain_with_digest(&document).unwrap();
            assert_eq!(encoded.bytes, expected.bytes);
            assert!(encoded.assets.is_empty());
            let (expected_len, expected_digest) =
                crate::document_digest_and_bytes(&document).unwrap();
            assert_eq!(embedded_len, expected_len);
            assert_eq!(digest, expected_digest);
            assert_eq!(checkpoints.len(), embedded_len / CHECKPOINT_STRIDE);
            let prefix = b"{\"format\":\"forma-workspace-snapshot\",\"version\":2,\"document\":";
            let body = &encoded.bytes[prefix.len()..prefix.len() + embedded_len];
            let (streamed_digest, streamed_checkpoints) = hash_with_checkpoints(body);
            assert_eq!(streamed_digest, digest);
            assert_eq!(streamed_checkpoints.len(), checkpoints.len());
        }
        let with_image = serde_json::json!({
            "nodes": {"a": {"fills": [{"image": "data:image/png;base64,AAAA"}]}}
        });
        assert!(!resource_paths(&with_image).is_empty());
    }

    #[test]
    fn streaming_plain_frame_matches_legacy_helper_and_prefix_checkpoints() {
        let document = serde_json::json!({
            "schemaVersion": 6,
            "id": "20000000-0000-0000-0000-000000000001",
            "name": "checkpointed",
            "pages": [{
                "id": "20000000-0000-0000-0000-000000000002",
                "name": "Page",
                "background": "#ffffff",
                "children": []
            }],
            "nodes": {},
            "extensions": {"unknown": "x".repeat(2 * CHECKPOINT_STRIDE + 33)}
        });
        assert!(resource_paths(&document).is_empty());
        let (encoded, digest, embedded_len, checkpoints) =
            encode_plain_with_digest(&document).unwrap();
        let prefix = b"{\"format\":\"forma-workspace-snapshot\",\"version\":2,\"document\":";
        let suffix = b",\"resources\":[]}";
        let (legacy_bytes, legacy_digest, legacy_len) = crate::bounded_json_framed_with_hash(
            prefix,
            &document,
            suffix,
            document_byte_limit(),
            snapshot_byte_limit(),
            futureox_design_foundation::error_codes::DOCUMENT_TOO_LARGE,
        )
        .unwrap();
        assert_eq!(encoded.bytes, legacy_bytes);
        assert_eq!(digest, legacy_digest);
        assert_eq!(embedded_len, legacy_len);
        assert_eq!(checkpoints.len(), embedded_len / CHECKPOINT_STRIDE);
        assert!(checkpoints.len() >= 2);
        let body = &encoded.bytes[prefix.len()..prefix.len() + embedded_len];
        assert_eq!(hash_with_checkpoints(body).0, digest);
        for (index, checkpoint) in checkpoints.iter().enumerate() {
            let end = (index + 1) * CHECKPOINT_STRIDE;
            assert_eq!(
                digest_hex(&checkpoint.clone().finalize()[..]),
                crate::hash(&body[..end])
            );
        }
    }

    #[test]
    fn precomputed_resource_paths_encode_identically_with_reused_and_verified_assets() {
        let payload = "A".repeat(1024);
        let image = format!("data:image/png;base64,{payload}");
        let document = serde_json::json!({
            "fonts": {"a/b~c": {"family": "Embedded", "data": payload}},
            "nodes": {
                "node/id~x": {
                    "fills": [{"image": image}, {"image": image}],
                    "strokes": [{"paint": {"image": image}}],
                    "instance": {"overrides": {"$root": {"fills": [{"image": image}]}}}
                }
            },
            "animations": [{"tracks": [{"keyframes": [
                {"value": {"fills": [{"image": image}]}}
            ]}]}],
            "designSystem": {"styles": {
                "a/b~c": {"kind": "paint", "value": [{"image": image}]}
            }}
        });
        let paths = resource_paths(&document);
        assert_eq!(paths.len(), 7);

        let mut general = document.clone();
        let expected =
            encode_in_place_with_known(&mut general, &BTreeMap::new(), &BTreeSet::new(), |_| false)
                .unwrap();
        let mut precomputed = document.clone();
        let actual = encode_in_place_with_known_paths(
            &mut precomputed,
            paths.clone(),
            &BTreeMap::new(),
            &BTreeSet::new(),
            |_| false,
        )
        .unwrap();
        assert_eq!(actual.0.bytes, expected.0.bytes);
        assert_eq!(actual.1, expected.1);
        assert_eq!(actual.0.assets.len(), expected.0.assets.len());
        for (hash, asset) in &expected.0.assets {
            let actual_asset = &actual.0.assets[hash];
            assert_eq!(
                (&actual_asset.hash, actual_asset.kind, &actual_asset.value),
                (hash, asset.kind, &asset.value)
            );
        }
        assert_eq!(general, document);
        assert_eq!(precomputed, document);

        let pointer = paths.keys().next().unwrap().clone();
        let kind = paths[&pointer];
        let hash = asset_hash(
            kind,
            document
                .pointer(&pointer)
                .unwrap()
                .as_str()
                .unwrap()
                .as_bytes(),
        );
        let known_pointers = BTreeMap::from([(pointer.clone(), (hash.clone(), kind))]);
        let verified_assets = BTreeSet::from([(hash.clone(), kind)]);
        let mut general_known = document.clone();
        let expected_known = encode_in_place_with_known(
            &mut general_known,
            &known_pointers,
            &verified_assets,
            |candidate| candidate == pointer.as_str(),
        )
        .unwrap();
        let mut precomputed_known = document.clone();
        let actual_known = encode_in_place_with_known_paths(
            &mut precomputed_known,
            paths,
            &known_pointers,
            &verified_assets,
            |candidate| candidate == pointer.as_str(),
        )
        .unwrap();
        assert_eq!(actual_known.0.bytes, expected_known.0.bytes);
        assert_eq!(actual_known.1, expected_known.1);
        assert_eq!(actual_known.1[&pointer], (hash.clone(), kind));
        assert_eq!(actual_known.0.assets[&hash].value, "");
        assert_eq!(general_known, document);
        assert_eq!(precomputed_known, document);
    }
}
